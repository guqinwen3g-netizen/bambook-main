import React from 'react';
import { isEnglishCatalogueLoaded, uiText, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Banner, Button, DataTable, Dialog, KeyValue, Mono } from '../../../../../components/mist';
import type { PlatformBom, PlatformBomLine, PlatformCommand } from '../../../../../server/src/shared/mistPlatform';
import { CostPage } from './CostPage';
import { useRouteDraft } from './useRouteDraft';
import { downloadModuleCsv, ModuleWorkbench, type ModuleEditorSpec, type ModuleValues } from './ModuleWorkbench';
import { PlatformErrorNotice, platformField, platformLabel, platformMoney, PlatformSourceOrder, platformStatus, platformStr, usePlatform } from './platformShared';

function costNumber(v: ModuleValues, key: string, label: string) {
  const value = String(v[key] ?? '').trim();
  if (!/^\d+(?:\.\d{1,4})?$/.test(value) || !Number.isFinite(Number(value))) throw Error(label + '须明确填写非负数字，最多四位小数；零值请填写0');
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

function ReferenceCostPage() {
  const w = usePlatform(), [confirm, setConfirm] = useRouteDraft<{ id: string; state: 'Confirmed' | 'Archived' } | null>(null), [error, setError] = useRouteDraft(''), [busy, setBusy] = useRouteDraft(false);
  const lock = React.useRef(false);
  const transition = async () => {
    if (!confirm || busy || lock.current || w.saving || w.pending || !w.isCurrent() || !w.session.hasPermission('bom:admin')) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const r = await w.command({ type: 'platform.bom.transition', payload: confirm });
      if (!r.result.id) throw Error('回执缺少准确参考记录，请核对原请求');
      if (w.isCurrent()) setConfirm(null);
    } catch (e) { if (w.isCurrent()) setError(e instanceof Error ? e.message : '操作失败'); }
    finally { lock.current = false; if (w.isCurrent()) setBusy(false); }
  };
  const saveReference = async (c: PlatformCommand) => {
    const result = await w.command(c);
    if (!result.result.id) throw Error('回执缺少准确参考记录，请核对原请求');
    return result;
  };
  const rows = (w.platform?.boms ?? []).filter(r => !w.route.customerId || w.state?.orders.some(o => o.id === r.orderId && o.customerId === w.route.customerId));
  const anchorOptions = [
    ...(w.state?.orders ?? []).filter(o => !w.route.customerId || o.customerId === w.route.customerId).flatMap(o => [{ value: 'o:' + o.id, label: `订单 ${o.code} · ${o.customer}` }, ...(w.state?.orderLines ?? []).filter(l => l.orderId === o.id).map(l => ({ value: `l:${o.id}:${l.id}`, label: `订单 ${o.code} · ${l.style || l.name}` }))]),
    ...(w.state?.market.products ?? []).map(p => ({ value: 'p:' + p.id, label: `产品 ${p.sku} · ${p.name}` })),
    ...(w.state?.versions ?? []).map(v => ({ value: `v:${v.devId}:${v.id}`, label: `开发 ${w.state?.devs.find(d => d.id === v.devId)?.code || ''} · ${v.label}` })),
  ];
  const anchorOf = (r?: PlatformBom) => !r ? '' : r.versionId ? `v:${r.devId}:${r.versionId}` : r.productId ? 'p:' + r.productId : r.lineId ? `l:${r.orderId}:${r.lineId}` : r.orderId ? 'o:' + r.orderId : '';
  const anchorPayload = (value: string) => { const [k, a, b] = value.split(':'); return k === 'o' ? { orderId: a } : k === 'l' ? { orderId: a, lineId: b } : k === 'p' ? { productId: a } : k === 'v' ? { devId: a, versionId: b } : {}; };
  const form = (r?: PlatformBom): ModuleEditorSpec => ({
    title: r ? '编辑参考成本草稿' : '新建参考成本表',
    fields: [
      platformField('anchor', '适用于', 'select', { options: [{ value: '', label: '请选择' }, ...anchorOptions] }),
      platformField('description', '参考成本依据', 'textarea'),
      platformField('currency', '成本币种'),
      platformField('lines', '物料明细', 'textarea', { hint: '每行：物料 | 数量 | 单位 | 损耗% | 单价。单价、数量支持四位小数。' }),
      platformField('labor', '单位人工成本', 'text', { hint: '明确填0或非负数字，最多四位小数。' }),
      platformField('overhead', '单位其他费用', 'text', { hint: '明确填0或非负数字，最多四位小数。' }),
    ],
    initialValues: {
      anchor: anchorOf(r),
      description: r?.description ?? '',
      currency: r?.currency ?? 'CNY',
      lines: r?.lines.map(l => [l.description, l.quantity, l.unit, l.wastagePercent, l.unitCost].join(' | ')).join('\n') ?? '',
      labor: r?.labor ?? '',
      overhead: r?.overhead ?? '',
    },
    submit: v => saveReference({
      type: 'platform.bom.save',
      payload: {
        id: r?.id, ...anchorPayload(platformStr(v, 'anchor')), description: platformStr(v, 'description'), currency: platformStr(v, 'currency'),
        lines: parseBomLines(platformStr(v, 'lines')), labor: costNumber(v, 'labor', '单位人工成本'), overhead: costNumber(v, 'overhead', '单位其他费用'),
      },
    }),
  });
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
        { label: '确认成本版本', disabled: r => r.state !== 'Draft' || !w.session.hasPermission('bom:admin'), run: r => { setError(''); setConfirm({ id: r.id, state: 'Confirmed' }); } },
        { label: '归档', disabled: r => r.state === 'Archived' || !w.session.hasPermission('bom:admin'), run: r => { setError(''); setConfirm({ id: r.id, state: 'Archived' }); } },
      ]}
      exportRows={(filtered = rows) => downloadModuleCsv('参考成本.csv', ['参考记录', '依据', '币种', '单位参考成本', '状态'], filtered.map(r => [r.code, r.description, r.currency, r.total, r.state]))}
      detail={r => <>
        <p>{r.description}</p>
        {w.state?.orders.some(o => o.id === r.orderId) ? <PlatformSourceOrder id={r.orderId} /> : <Banner tone="warn" title={uiText("来源订单已不可见")}>{uiText("保留原始参考记录，不猜配其他订单。")}</Banner>}
        <DataTable rows={r.lines.map((l, i) => ({ ...l, id: String(i) }))} rowKey={r => r.id} columns={[{ key: 'name', header: '物料', render: l => l.description }, { key: 'qty', header: '用量', align: 'right', render: l => l.quantity + ' ' + l.unit }, { key: 'waste', header: '损耗', render: l => l.wastagePercent + '%' }, { key: 'price', header: '单价', align: 'right', render: l => platformMoney(l.unitCost, 4) }]} />
        <KeyValue items={[{ label: '人工成本', value: platformMoney(r.labor, 4) }, { label: '其他费用', value: platformMoney(r.overhead, 4) }, { label: '单位总成本', value: platformMoney(r.total, 4) + ' ' + r.currency }]} />
      </>}
    />
    <Dialog
      open={!!confirm}
      onClose={() => { if (!busy) setConfirm(null); }}
      title={uiText(confirm?.state === 'Confirmed' ? '确认单位参考成本' : '归档参考成本')}
      footer={<><Button disabled={busy} onClick={() => setConfirm(null)}>{uiText("取消")}</Button><Button variant="primary" disabled={busy || w.saving || !!w.pending} onClick={() => void transition()}>{uiText("确认处理")}</Button></>}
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
