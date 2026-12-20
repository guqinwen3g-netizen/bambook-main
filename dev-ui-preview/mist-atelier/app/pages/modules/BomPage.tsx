import React from 'react';
import { ArrowRight } from 'lucide-react';
import { isEnglishCatalogueLoaded, uiText, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Banner, Button, DataTable, Dialog, KeyValue, Mono } from '../../../../../components/mist';
import { isBomOrderTerminated, type PlatformBom, type PlatformBomLine, type PlatformCommand } from '../../../../../server/src/shared/mistPlatform';
import { CostPage } from './CostPage';
import { useRouteDraft } from './useRouteDraft';
import { downloadModuleCsv, ModuleWorkbench, type ModuleEditorSpec, type ModuleValues } from './ModuleWorkbench';
import { sanitizeExportFilename } from '../../runtime/exportRequests';
import { CURRENCIES, withCurrent } from '../../runtime/tradeOptions';
import { PlatformErrorNotice, platformField, platformLabel, platformMoney, PlatformSourceOrder, platformStatus, platformStr, usePlatform } from './platformShared';

function costNumber(v: ModuleValues, key: string, label: string) {
  const value = String(v[key] ?? '').trim();
  if (!/^\d{1,9}(?:\.\d{1,4})?$/.test(value) || !Number.isFinite(Number(value))) throw Error(label + '须明确填写非负数字，整数最多九位、小数最多四位；零值请填写0');
  return Number(value);
}

export function parseBomLines(value: string): PlatformBomLine[] {
  return value.split('\n').filter(s => s.trim()).map((line, index) => {
    const [description, quantity, unit, wastagePercent, unitCost, ...extra] = line.split('|').map(s => s.trim());
    if (extra.length || !description || !unit || [quantity, wastagePercent, unitCost].some(v => !v)) throw new Error(`第${index + 1}行请按物料｜数量｜单位｜损耗%｜单价填写`);
    return {
      description,
      quantity: costNumber({ quantity }, 'quantity', `第${index + 1}行用量`),
      unit,
      wastagePercent: costNumber({ wastagePercent }, 'wastagePercent', `第${index + 1}行损耗`),
      unitCost: costNumber({ unitCost }, 'unitCost', `第${index + 1}行单价`),
    };
  });
}

function BomSourceAnchors({ row }: { row: PlatformBom }) {
  const { state, go } = usePlatform();
  const hasOrder = Boolean(row.orderId);
  const hasProduct = Boolean(row.productId);
  const hasVersion = Boolean(row.versionId);

  if (!hasOrder && !hasProduct && !hasVersion) {
    return <Banner tone="warn" title={uiText('来源已不可见')}>{uiText('保留原始参考记录，不猜配其他来源。')}</Banner>;
  }

  const links: React.ReactNode[] = [];
  const missing: React.ReactNode[] = [];

  if (hasOrder) {
    const order = state?.orders.find(o => o.id === row.orderId);
    const line = row.lineId ? state?.orderLines.find(l => l.id === row.lineId && l.orderId === row.orderId) : undefined;
    if (order) {
      links.push(
        row.lineId
          ? <Button key={'o:' + order.id} variant="quiet" onClick={() => go('orders/detail', order.id, { orderLineId: row.lineId })}>
              {order.code}{line ? ` · ${line.style || line.name}` : ''}<ArrowRight size={14} />
            </Button>
          : <PlatformSourceOrder key={'o:' + order.id} id={row.orderId} />,
      );
    } else {
      missing.push(
        <Banner key="missing-order" tone="warn" title={uiText('来源订单已不可见')}>{uiText('保留原始参考记录，不猜配其他订单。')}</Banner>,
      );
    }
  }

  if (hasProduct) {
    const product = state?.market.products.find(p => p.id === row.productId);
    if (product) {
      links.push(
        <Button key={'p:' + product.id} variant="quiet" onClick={() => go('products', product.id, { detail: 'full' })}>
          {uiText('产品')} {product.sku} · {product.name}{product.status === 'archived' ? uiText('（已归档）') : ''}<ArrowRight size={14} />
        </Button>,
      );
    } else {
      missing.push(
        <Banner key="missing-product" tone="warn" title={uiText('来源产品已不可见')}>{uiText('保留原始参考记录，不猜配其他产品。')}</Banner>,
      );
    }
  }

  if (hasVersion) {
    const version = state?.versions.find(v => v.id === row.versionId);
    const dev = version ? state?.devs.find(d => d.id === (row.devId || version.devId) && d.id === version.devId) : undefined;
    if (version && dev) {
      links.push(
        <Button key={'v:' + version.id} variant="quiet" onClick={() => go('development/detail', dev.id, { versionId: version.id })}>
          {uiText('开发')} {dev.code} · {version.label}<ArrowRight size={14} />
        </Button>,
      );
    } else {
      missing.push(
        <Banner key="missing-version" tone="warn" title={uiText('来源开发版本已不可见')}>{uiText('保留原始参考记录，不猜配其他开发版本。')}</Banner>,
      );
    }
  }

  return <>
    {links.length > 0 && <div className="mist-row" style={{ flexWrap: 'wrap' }}>{links}</div>}
    {missing}
  </>;
}

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

type BomLockState = { scopeKey: string; ack: number | undefined; consumed: number | undefined; epoch: number };

function ReferenceCostPage() {
  const w = usePlatform();
  const scopeKey = `${w.session.sessionKey ?? w.session.user?.id ?? ''}\0${w.workspace?.id ?? ''}`;
  const renderedRevision = validRevision(w.workspace?.revision);
  const [confirm, setConfirm] = useRouteDraft<{ id: string; state: 'Confirmed' | 'Archived'; expectedRevision: number | undefined; scope: string; epoch: number } | null>(null);
  const [error, setError] = useRouteDraft('');
  const [busy, setBusy] = useRouteDraft(false);
  const [lockState, setLockState] = React.useState<BomLockState>({ scopeKey, ack: undefined, consumed: undefined, epoch: 0 });
  const mountedRef = React.useRef(true);
  const activeScopeRef = React.useRef(scopeKey);
  const prevScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const lock = React.useRef(false);
  const lockOwner = React.useRef<symbol | null>(null);
  const resetConfirmRef = React.useRef<() => void>(() => {});

  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  React.useLayoutEffect(() => {
    resetConfirmRef.current = () => {
      lock.current = false;
      lockOwner.current = null;
      setBusy(false);
      setError('');
      setConfirm(null);
    };
  });
  React.useLayoutEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = renderedRevision;
      const nextEpoch = scopeEpochRef.current;
      setLockState({ scopeKey, ack: undefined, consumed: undefined, epoch: nextEpoch });
      resetConfirmRef.current();
      return;
    }
    renderedRevisionRef.current = renderedRevision;
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
      const nextAck = ackRevisionRef.current;
      const nextEpoch = scopeEpochRef.current;
      setLockState(prev => prev.scopeKey === scopeKey && prev.consumed === undefined ? prev : { scopeKey, ack: nextAck, consumed: undefined, epoch: nextEpoch });
    }
  }, [scopeKey, renderedRevision]);

  const isLockCurrent = (boundScope: string, boundEpoch: number) =>
    mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch;

  const resolveRevision = (liveInput: number | undefined): number | undefined => {
    const live = validRevision(liveInput);
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  };

  const captureRevision = () => ({
    scope: activeScopeRef.current,
    epoch: scopeEpochRef.current,
    expectedRevision: resolveRevision(renderedRevisionRef.current),
  });

  const recordReceipt = (sentRevision: number | undefined, receipt: unknown, boundScope: string, boundEpoch: number) => {
    if (!isLockCurrent(boundScope, boundEpoch)) return;
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    if (nextRev !== undefined) {
      const consumed = consumedRevisionRef.current;
      if (consumed !== undefined) {
        if (nextRev > consumed) {
          consumedRevisionRef.current = undefined;
        } else {
          return;
        }
      }
      const prevAck = ackRevisionRef.current;
      const effective = prevAck !== undefined && prevAck > nextRev ? prevAck : nextRev;
      ackRevisionRef.current = effective;
      const nextEpoch = scopeEpochRef.current;
      setLockState({ scopeKey: boundScope, ack: effective, consumed: consumedRevisionRef.current, epoch: nextEpoch });
    } else if (sentRevision !== undefined) {
      const nextConsumed = consumedRevisionRef.current !== undefined ? Math.max(consumedRevisionRef.current, sentRevision) : sentRevision;
      consumedRevisionRef.current = nextConsumed;
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= nextConsumed) {
        ackRevisionRef.current = undefined;
      }
      const nextEpoch = scopeEpochRef.current;
      setLockState({ scopeKey: boundScope, ack: ackRevisionRef.current, consumed: nextConsumed, epoch: nextEpoch });
    }
  };

  const scopeLock = lockState.scopeKey === scopeKey
    ? lockState
    : { scopeKey, ack: undefined, consumed: undefined, epoch: lockState.epoch + 1 };
  const activeRenderConsumed = scopeLock.consumed !== undefined && renderedRevision !== undefined && renderedRevision > scopeLock.consumed
    ? undefined
    : scopeLock.consumed;
  const renderCandidate = renderedRevision !== undefined && scopeLock.ack !== undefined
    ? Math.max(renderedRevision, scopeLock.ack)
    : (scopeLock.ack ?? renderedRevision);
  const currentExpectedRevision = activeRenderConsumed !== undefined && renderCandidate !== undefined && renderCandidate <= activeRenderConsumed
    ? undefined
    : renderCandidate;

  const transition = async () => {
    if (!confirm || busy || lock.current || w.saving || w.pending || !w.isCurrent() || !w.session.hasPermission('bom:admin')) return;
    if (!isLockCurrent(confirm.scope, confirm.epoch)) {
      setError('当前账号或公司已变化，请重新打开操作');
      return;
    }
    const token = Symbol('bom-transition');
    const target = confirm;
    lockOwner.current = token;
    lock.current = true; setBusy(true); setError('');
    try {
      const cmd: PlatformCommand = { type: 'platform.bom.transition', payload: { id: target.id, state: target.state } };
      const r = target.expectedRevision !== undefined
        ? await w.command(cmd, { expectedRevision: target.expectedRevision })
        : await w.command(cmd);
      recordReceipt(target.expectedRevision, r, target.scope, target.epoch);
      if (!r.result.id) throw Error('回执缺少准确参考记录，请核对原请求');
      if (w.isCurrent() && isLockCurrent(target.scope, target.epoch) && lockOwner.current === token) setConfirm(null);
    } catch (e) {
      if (w.isCurrent() && isLockCurrent(target.scope, target.epoch) && lockOwner.current === token) {
        setError(e instanceof Error ? e.message : '操作失败');
      }
    } finally {
      if (lockOwner.current === token) {
        lockOwner.current = null;
        lock.current = false;
        if (w.isCurrent() && isLockCurrent(target.scope, target.epoch)) setBusy(false);
      }
    }
  };
  const saveReference = async (c: PlatformCommand, openedRevision: number | undefined, boundScope: string, boundEpoch: number) => {
    if (!isLockCurrent(boundScope, boundEpoch)) throw new Error('当前账号或公司已变化，请重新打开操作');
    const result = openedRevision !== undefined
      ? await w.command(c, { expectedRevision: openedRevision })
      : await w.command(c);
    recordReceipt(openedRevision, result, boundScope, boundEpoch);
    if (!result.result.id) throw Error('回执缺少准确参考记录，请核对原请求');
    return result;
  };
  const rows = (w.platform?.boms ?? []).filter(r => !w.route.customerId || w.state?.orders.some(o => o.id === r.orderId && o.customerId === w.route.customerId));
  const encodeAnchor = (kind: 'o' | 'p', a: string) => `${kind}:${encodeURIComponent(a)}`;
  const encodePairAnchor = (kind: 'l' | 'v', a: string, b: string) => `${kind}:${encodeURIComponent(a)}:${encodeURIComponent(b)}`;
  const anchorEntriesFor = (r?: PlatformBom) => [
    ...(w.state?.orders ?? [])
      .filter(o => (!w.route.customerId || o.customerId === w.route.customerId) && (!isBomOrderTerminated(o) || o.id === r?.orderId))
      .flatMap(o => {
        const terminated = isBomOrderTerminated(o);
        const tag = terminated ? uiText(o.governance?.status === 'void' || o.state === '已作废' ? '（已作废）' : '（已取消）') : '';
        return [
          { value: encodeAnchor('o', o.id), label: `${uiText('订单')} ${o.code} · ${o.customer}${tag}`, payload: { orderId: o.id } },
          ...(w.state?.orderLines ?? [])
            .filter(l => l.orderId === o.id && (!terminated || l.id === r?.lineId))
            .map(l => ({ value: encodePairAnchor('l', o.id, l.id), label: `${uiText('订单')} ${o.code} · ${l.style || l.name}${tag}`, payload: { orderId: o.id, lineId: l.id } })),
        ];
      }),
    ...(w.state?.market.products ?? [])
      .filter(p => p.status !== 'archived' || p.id === r?.productId)
      .map(p => ({ value: encodeAnchor('p', p.id), label: `${uiText('产品')} ${p.sku} · ${p.name}${p.status === 'archived' ? uiText('（已归档）') : ''}`, payload: { productId: p.id } })),
    ...(w.state?.versions ?? [])
      .map(v => ({ value: encodePairAnchor('v', v.devId, v.id), label: `${uiText('开发')} ${w.state?.devs.find(d => d.id === v.devId)?.code || ''} · ${v.label}`, payload: { devId: v.devId, versionId: v.id } })),
  ];
  const anchorOf = (r?: PlatformBom) => {
    if (!r) return '';
    if (r.versionId) {
      const devId = r.devId || w.state?.versions.find(v => v.id === r.versionId)?.devId || '';
      return encodePairAnchor('v', devId, r.versionId);
    }
    return r.productId ? encodeAnchor('p', r.productId) : r.lineId ? encodePairAnchor('l', r.orderId, r.lineId) : r.orderId ? encodeAnchor('o', r.orderId) : '';
  };
  const defaultCurrency = w.state?.settings.companyProfile?.defaultCurrency || 'CNY';
  const form = (r?: PlatformBom): ModuleEditorSpec => {
    const entries = anchorEntriesFor(r);
    const anchorPayloadMap = new Map<string, { orderId?: string; lineId?: string; productId?: string; devId?: string; versionId?: string }>(entries.map(e => [e.value, e.payload]));
    const openedRevision = currentExpectedRevision;
    const boundScope = scopeLock.scopeKey;
    const boundEpoch = scopeLock.epoch;
    return {
    title: r ? '编辑参考成本草稿' : '新建参考成本表',
    fields: [
      platformField('anchor', '适用于', 'select', { options: [{ value: '', label: '请选择' }, ...entries.map(({ value, label }) => ({ value, label }))] }),
      platformField('description', '参考成本依据', 'textarea'),
      platformField('currency', '成本币种', 'select', { options: withCurrent(CURRENCIES, r?.currency || defaultCurrency) }),
      platformField('lines', '物料明细', 'textarea', { hint: '每行：物料 | 数量 | 单位 | 损耗% | 单价。单价、数量支持四位小数。' }),
      platformField('labor', '单位人工成本', 'text', { hint: '明确填0或非负数字，最多四位小数。' }),
      platformField('overhead', '单位其他费用', 'text', { hint: '明确填0或非负数字，最多四位小数。' }),
    ],
    initialValues: {
      anchor: anchorOf(r),
      description: r?.description ?? '',
      currency: r?.currency || defaultCurrency,
      lines: r?.lines.map(l => [l.description, l.quantity, l.unit, l.wastagePercent, l.unitCost].join(' | ')).join('\n') ?? '',
      labor: r?.labor ?? '',
      overhead: r?.overhead ?? '',
    },
    submit: v => saveReference({
      type: 'platform.bom.save',
      payload: {
        id: r?.id, ...(anchorPayloadMap.get(platformStr(v, 'anchor')) ?? {}), description: platformStr(v, 'description'), currency: platformStr(v, 'currency'),
        lines: parseBomLines(platformStr(v, 'lines')), labor: costNumber(v, 'labor', '单位人工成本'), overhead: costNumber(v, 'overhead', '单位其他费用'),
      },
    }, openedRevision, boundScope, boundEpoch),
    };
  };
  return <>
    <PlatformErrorNotice />
    <ModuleWorkbench
      title="参考成本"
      eyebrow={uiText("财务与成本 · 参考成本")}
      toolbar={<Button data-ai-guide="bom.back-orders" data-ai-guide-label={uiText("返回核算工作台")} onClick={() => w.go('bom', undefined, { section: 'orders' })}>{uiText("返回核算工作台")}</Button>}
      rows={rows}
      searchText={r => JSON.stringify([r.code, r.description, r.currency, platformLabel[r.state]])}
      columns={[
        { key: 'code', header: '参考记录', render: r => <Mono>{r.code}</Mono> },
        { key: 'description', header: '产品 / 说明', render: r => r.description },
        { key: 'cost', header: '单位参考成本', align: 'right', render: r => platformMoney(r.total, 4) + ' ' + r.currency },
        { key: 'state', header: '状态', render: r => platformStatus(r.state) },
      ]}
      create={w.session.hasPermission('bom:write') ? form() : undefined}
      edit={r => r.state === 'Draft' && w.session.hasPermission('bom:write') ? form(r) : undefined}
      rowActions={[
        { label: '确认成本版本', disabled: r => r.state !== 'Draft' || !w.session.hasPermission('bom:admin'), run: r => { const snap = captureRevision(); setError(''); setConfirm({ id: r.id, state: 'Confirmed', expectedRevision: snap.expectedRevision, scope: snap.scope, epoch: snap.epoch }); } },
        { label: '归档', disabled: r => r.state === 'Archived' || !w.session.hasPermission('bom:admin'), run: r => { const snap = captureRevision(); setError(''); setConfirm({ id: r.id, state: 'Archived', expectedRevision: snap.expectedRevision, scope: snap.scope, epoch: snap.epoch }); } },
      ]}
      exportRows={(filtered = rows) => downloadModuleCsv(sanitizeExportFilename(`${uiText('参考成本')}.csv`, '参考成本.csv'), ['参考记录', '依据', '币种', '单位参考成本', '状态'].map(uiText), filtered.map(r => [r.code, r.description, r.currency, r.total, uiText(platformLabel[r.state])]))}
      detail={r => <>
        <p>{r.description}</p>
        <BomSourceAnchors row={r} />
        <DataTable ariaLabel={uiText("物料明细")} rows={r.lines.map((l, i) => ({ ...l, id: String(i) }))} rowKey={r => r.id} columns={[{ key: 'name', header: '物料', render: l => l.description }, { key: 'qty', header: '用量', align: 'right', render: l => l.quantity + ' ' + l.unit }, { key: 'waste', header: '损耗', render: l => l.wastagePercent + '%' }, { key: 'price', header: '单价', align: 'right', render: l => platformMoney(l.unitCost, 4) }]} />
        <KeyValue items={[{ label: '人工成本', value: platformMoney(r.labor, 4) }, { label: '其他费用', value: platformMoney(r.overhead, 4) }, { label: '单位总成本', value: platformMoney(r.total, 4) + ' ' + r.currency }]} />
      </>}
    />
    <Dialog
      open={!!confirm}
      onClose={() => { if (!busy) setConfirm(null); }}
      title={uiText(confirm?.state === 'Confirmed' ? '确认单位参考成本' : '归档参考成本')}
      footer={<><Button disabled={busy} onClick={() => setConfirm(null)}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={busy || w.saving || !!w.pending} onClick={() => void transition()}>{uiText("确认处理")}</Button></>}
    >
      <p>{uiText(confirm?.state === 'Confirmed' ? '确认后本条参考不可编辑；不等于批准报价或确认整单实际成本。' : '归档保留原始依据与历史，不删除记录，也不自动替换报价引用。')}</p>
      {error && <Banner tone="bad" title={uiText("操作未完成")}>{uiText(error)}</Banner>}
    </Dialog>
  </>;
}

export function BomPage() {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const hostRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const root = hostRef.current;
    if (!root) return;
    const tag = (el: Element | null, key: string, label: string, kind?: string) => {
      if (!el) return;
      if (el.getAttribute('data-ai-guide') !== key) el.setAttribute('data-ai-guide', key);
      if (el.getAttribute('data-ai-guide-label') !== label) el.setAttribute('data-ai-guide-label', label);
      if (kind && el.getAttribute('data-ai-guide-kind') !== kind) el.setAttribute('data-ai-guide-kind', kind);
    };
    const sync = () => {
      if (root.querySelector('.mist-wizard')) return;
      const tabs = root.querySelectorAll('[role="tablist"] [role="tab"]');
      const hasCostTabs = tabs.length === 4;
      const isReferenceView = Boolean(root.querySelector('[data-ai-guide="bom.back-orders"]'));
      if (hasCostTabs) {
        tag(tabs[0], 'bom.tab.orders', uiText('订单核算'), 'tab');
        tag(tabs[1], 'bom.tab.period', uiText('经营汇总'), 'tab');
        tag(tabs[2], 'bom.tab.sources', uiText('成本明细'), 'tab');
        tag(tabs[3], 'bom.tab.reference', uiText('参考成本'), 'tab');
      }
      if (hasCostTabs || isReferenceView) {
        tag(root.querySelector('.mist-page-head-acts button[data-variant="primary"]'), 'bom.create', uiText('新建参考成本表'));
        tag(root.querySelector('.mist-page-head-acts button:not([data-variant="primary"])'), 'bom.export', uiText('导出核算证据'));
        tag(root.querySelector('.mist-toolbar .mist-search'), 'bom.search', uiText('搜索成本核算'), 'input');
      }
      if (hasCostTabs && tabs[1]?.getAttribute('aria-selected') === 'true') {
        tag(root.querySelector('.mist-module-actions button'), 'bom.open-reports', uiText('打开报表中心 · 订单核算'));
      }
    };
    sync();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(sync);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [locale, englishReady]);
  return <div ref={hostRef} style={{ display: 'contents' }}><CostPage reference={<ReferenceCostPage />} /></div>;
}
