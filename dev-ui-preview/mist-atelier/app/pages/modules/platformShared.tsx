import React from 'react';
import { ArrowRight } from 'lucide-react';
import { interfaceLocale, uiText } from '../../../../../services/interfaceLanguage';
import { businessNow } from '../../runtime/businessClock';
import { Banner, Button, Pill, useToast } from '../../../../../components/mist';
import { platformBusinessDate, type PlatformCommand, type PlatformState } from '../../../../../server/src/shared/mistPlatform';
import type { ClaimInventoryCommand } from '../../../../../server/src/shared/mistClaimInventory';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { View } from '../../../../../types';
import { useRouteDraft, useRouteScope } from './useRouteDraft';
import type { ModuleField, ModuleValues } from './ModuleWorkbench';
import { FileName } from '../../runtime/files';
import { FailureNotice } from '../../runtime/FailureNotice';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';

export const platformMoney = (n: number, digits = 2) => (!Number.isFinite(n) ? '—' : new Intl.NumberFormat(interfaceLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n));

export const platformLabel = {
  Draft: '草稿', Issued: '已签发', Voided: '已作废', Confirmed: '已确认', Archived: '已归档',
  Open: '待处理', Acknowledged: '已确认', Resolved: '已解决', Registered: '已登记', Processing: '处理中',
  Closed: '已关闭', Cancelled: '已撤销', pending: '待审批', approved: '已批准', rejected: '已退回',
  Executed: '已执行', AwaitingReturn: '待退回', PartiallyReceived: '部分收货', Received: '已收货',
  Scrapped: '已报废', Repairing: '返修中', RepairReady: '待交还', Ready: '待发运', Dispatched: '已发出', HandedBack: '已交还',
};

export const platformStatus = (s: string) => (
  <Pill tone={['Closed', 'Resolved', 'Confirmed', 'approved', 'Executed', 'Dispatched', 'HandedBack'].includes(s) ? 'ok' : ['pending', 'Open', 'AwaitingReturn'].includes(s) ? 'warn' : ['rejected', 'Cancelled', 'Voided'].includes(s) ? 'bad' : 'neutral'}>
    {Object.hasOwn(platformLabel, s) ? platformLabel[s as keyof typeof platformLabel] : s}
  </Pill>
);

export const platformField = (key: string, label: string, type: ModuleField['type'] = 'text', extra: Partial<ModuleField> = {}): ModuleField => ({ key, label, type, required: true, ...extra });
export const platformNum = (v: ModuleValues, k: string) => Number(v[k]);
export const platformStr = (v: ModuleValues, k: string) => String(v[k] ?? '');
export const platformToday = () => platformBusinessDate(businessNow());
export const platformOrderOptions = (state: ReturnType<typeof useMistWorkspace>['state'], canReadCustomers = true) => (state?.orders ?? []).map(o => ({ value: o.id, label: canReadCustomers ? (o.code + ' · ' + o.customer) : o.code }));

export function usePlatform() {
  const workspace = useMistWorkspace(), session = useMistSession(), nav = useNav(), scope = useRouteScope();
  return {
    ...workspace,
    session,
    ...nav,
    go: ((...args: Parameters<typeof nav.go>) => { if (scope.isCurrent()) nav.go(...args); }),
    platform: workspace.state?.platform as PlatformState | undefined,
    isCurrent: scope.isCurrent,
    command: (c: PlatformCommand | ClaimInventoryCommand, options?: { expectedRevision?: number }) => scope.isCurrent() ? (options?.expectedRevision !== undefined ? workspace.run(c, { expectedRevision: options.expectedRevision }) : workspace.run(c)) : Promise.reject(new Error('页面目标已变更，请重新打开操作')),
  };
}

export function PlatformSourceOrder({ id }: { id: string }) {
  const { state, go, session } = usePlatform();
  const row = state?.orders.find(o => o.id === id);
  const label = row?.code || uiText('来源订单');
  const canOpenOrders = session.canAccessView ? session.canAccessView(View.Orders) : true;
  if (!canOpenOrders) return <span className="mist-muted">{label}</span>;
  return <Button variant="quiet" onClick={() => go('orders/detail', id)}>{label}<ArrowRight size={14} /></Button>;
}

export function PlatformSourceFiles({ ids }: { ids: string[] }) {
  const { state, session, downloadFile } = usePlatform();
  const [error, setError] = useRouteDraft('');
  const canReadCustomers = typeof session.hasPermission === 'function' ? session.hasPermission('relations:read') : true;
  const canReadSuppliers = typeof session.hasPermission === 'function' ? session.hasPermission('suppliers:read') : true;
  const hiddenTokens = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskName = React.useCallback(
    (raw: string) => (raw && hiddenTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenTokens) : raw),
    [hiddenTokens],
  );
  return <>
    {error && <FailureNotice title={"附件读取失败"} detail={error} />}
    {ids.map(id => {
      const file = state?.files.find(f => f.id === id);
      return file
        ? <div className="mist-file-row" key={id}><FileName file={file} files={ids.map(x => state?.files.find(f => f.id === x))} formatName={maskName} /><Button variant="quiet" size="sm" onClick={() => void downloadFile({ ...file, name: maskName(file.name) }).catch(e => setError(e.message))}>{uiText("下载")}</Button></div>
        : <span key={id}>{uiText("附件已不可见")}</span>;
    })}
  </>;
}

export function PlatformErrorNotice({ inlinePending = false }: { inlinePending?: boolean } = {}) {
  const w = useMistWorkspace(), toast = useToast();
  const mounted = React.useRef(true);
  const actionLock = React.useRef(false);
  const [acting, setActing] = React.useState(false);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; actionLock.current = false; };
  }, []);
  const report = (failure: unknown) => {
    if (mounted.current) toast(failure instanceof Error ? failure.message : '操作未完成，请重试', 'bad');
  };
  const runOnce = (fn: () => Promise<unknown>) => {
    if (actionLock.current || w.saving) return;
    actionLock.current = true;
    setActing(true);
    void fn().catch(report).finally(() => {
      actionLock.current = false;
      if (mounted.current) setActing(false);
    });
  };
  return <>
    {w.error && !inlinePending && <FailureNotice title={"读取失败"} detail={w.error} retry={() => runOnce(() => w.refresh())} />}
    {w.pending && !w.saving && !inlinePending && <Banner tone="warn" title={uiText("上次提交结果待核对")} actions={<Button disabled={acting || w.saving} loading={acting} onClick={() => runOnce(() => w.recover())}>{uiText("核对原请求")}</Button>}>{uiText("请先核对提交回执，输入和原请求均已保留。")}</Banner>}
    {!w.pending && w.pendingCreate && !w.saving && !inlinePending && <Banner tone="warn" title={uiText("上次创建公司结果待核对")} actions={<Button disabled={acting || w.saving} loading={acting} onClick={() => runOnce(() => w.createWorkspace(w.pendingCreate!.name, w.pendingCreate!.seed))}>{uiText("核对原请求")}</Button>}>{uiText("请先核对创建公司回执，确认后再继续其他操作。")}</Banner>}
  </>;
}
