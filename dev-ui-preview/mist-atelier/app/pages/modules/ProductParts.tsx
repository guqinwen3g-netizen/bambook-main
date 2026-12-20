import {GarmentMaterialRows} from '../GarmentMaterials';
import { uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import React from 'react';
import { FlaskConical, Plus, ShoppingCart, Trash2, FileText } from 'lucide-react';
import { Banner, Button, CardHeader, DataTable, Dialog, EmptyState, Field, KeyValue, Mono, Pill, Select, TextInput, type Column } from '../../../../../components/mist';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { usePrivateImageResource } from '../../runtime/usePrivateImage';
import { useNav } from '../../nav';
import { businessDate, businessNow } from '../../runtime/businessClock';
import { PRODUCT_SPEC_FIELDS, type MarketProduct, type MarketQuotation, type MarketState } from '../../../../../server/src/shared/mistMarket';
import type { MistCommand } from '../../../../../server/src/shared/mistWorkspace';
import { supplierBusinessDay, supplierStatusOn } from '../../../../../server/src/shared/mistSupplierStatus';
import { ModuleEditorDialog, moduleFileIds, type ModuleEditorSpec } from './ModuleWorkbench';
import { platformBusinessDate } from '../../../../../server/src/shared/mistPlatform';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { useUnsavedGuard } from './useUnsavedGuard';

import {TrimCatalogDetails} from './TrimCatalogDetails';
import {FileName} from '../../runtime/files';

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
type LockSnapshot = { scope: string; epoch: number; expectedRevision: number | undefined };
function useRevisionLock(scopeKey: string, renderedRevision: number | undefined, onScopeChange?: () => void) {
  const [, bump] = React.useState(0);
  const mountedRef = React.useRef(true);
  const activeScopeRef = React.useRef(scopeKey);
  const prevScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(validRevision(renderedRevision));
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const onScopeChangeRef = React.useRef(onScopeChange);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  React.useLayoutEffect(() => {
    onScopeChangeRef.current = onScopeChange;
  });
  React.useLayoutEffect(() => {
    const cleanRev = validRevision(renderedRevision);
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = cleanRev;
      onScopeChangeRef.current?.();
      return;
    }
    renderedRevisionRef.current = cleanRev;
    if (consumedRevisionRef.current !== undefined && cleanRev !== undefined && cleanRev > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision]);
  const isCurrent = React.useCallback(
    (boundScope: string, capturedEpoch: number) =>
      mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === capturedEpoch,
    [],
  );
  const resolveRevision = React.useCallback((liveInput: number | undefined): number | undefined => {
    const live = validRevision(liveInput);
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  }, []);
  const capture = React.useCallback((): LockSnapshot => ({
    scope: activeScopeRef.current,
    epoch: scopeEpochRef.current,
    expectedRevision: resolveRevision(renderedRevisionRef.current),
  }), [resolveRevision]);
  const recordReceipt = React.useCallback(
    (sentRevision: number | undefined, receipt: unknown, boundScope: string, capturedEpoch: number) => {
      if (!isCurrent(boundScope, capturedEpoch)) return;
      const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
      let changed = false;
      if (nextRev !== undefined) {
        const prevAck = ackRevisionRef.current;
        const effective = prevAck !== undefined && prevAck > nextRev ? prevAck : nextRev;
        if (ackRevisionRef.current !== effective) { ackRevisionRef.current = effective; changed = true; }
        if (consumedRevisionRef.current !== undefined && effective > consumedRevisionRef.current) { consumedRevisionRef.current = undefined; changed = true; }
      } else if (sentRevision !== undefined) {
        const nextConsumed = consumedRevisionRef.current !== undefined ? Math.max(consumedRevisionRef.current, sentRevision) : sentRevision;
        if (consumedRevisionRef.current !== nextConsumed) { consumedRevisionRef.current = nextConsumed; changed = true; }
        if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= nextConsumed) { ackRevisionRef.current = undefined; changed = true; }
      }
      if (changed) bump(n => n + 1);
    },
    [isCurrent],
  );
  return { capture, recordReceipt, isCurrent };
}

export const PRODUCT_CATEGORY_LABEL: Record<MarketProduct['category'], string> = { fabric: '面料', garment: '成衣', trimming: '辅料' };
export const PRODUCT_COMPACT_LABEL_EN: Record<MarketProduct['category'], string> = { fabric: 'FAB', garment: 'GMT', trimming: 'TRM' };
export function productThumbFallback(category: MarketProduct['category'], locale: string) {
  const compact = locale === 'en-US';
  return { compact, label: compact ? PRODUCT_COMPACT_LABEL_EN[category] : PRODUCT_CATEGORY_LABEL[category] };
}

/** 列表与卡片用的关键规格摘要；只拼接已登记的值，不推断。 */
export function productSpecSummary(p: MarketProduct): string {
  const parts = PRODUCT_SPEC_FIELDS[p.category].map(f => { const v = p.specs?.[f.key]; return v ? (f.unit ? `${v} ${f.unit}` : v) : ''; }).filter(Boolean).slice(0, 3);
  return parts.join(' · ') || p.specification || '规格未登记';
}
/** 参考价按产品自身币种与计价单位展示，从不跨行合计。 */
export function productPriceText(p: MarketProduct): string { return p.refPrice ? `${p.currency} ${p.refPrice} / ${uiText(p.unit)}` : ui`参考价未登记 · ${uiText(p.unit)}`; }

type Reference = { key: string; kind: '报价' | '订单'; code: string; date: string; status: string; basis: string; open: () => void };
const QUOTE_STATUS: Record<MarketQuotation['status'], string> = { Draft: '草稿', Sent: '已线下交付', Accepted: '客户已接受', Rejected: '客户未接受', Expired: '已过期', Voided: '已作废' };

export function productReferences(product: MarketProduct, market: MarketState, orders: Array<{ id: string; code: string; createdAt: string; state: string }>, orderLines: Array<{ orderId: string; style: string }>, go: (view: string, id?: string) => void): Reference[] {
  const refs: Reference[] = [];
  const quoted = market.quotations.filter(q => q.lines.some(l => l.productId === product.id));
  for (const q of quoted) refs.push({ key: 'q-' + q.id, kind: '报价', code: q.code, date: platformBusinessDate(q.updatedAt), status: QUOTE_STATUS[q.status], basis: '报价行引用本档案', open: () => go('quotations', q.id) });
  const seen = new Set<string>();
  for (const q of quoted) { const o = q.convertedOrderId ? orders.find(x => x.id === q.convertedOrderId) : undefined; if (o && !seen.has(o.id)) { seen.add(o.id); refs.push({ key: 'o-' + o.id, kind: '订单', code: o.code, date: o.createdAt.slice(0, 10), status: o.state, basis: '由引用报价转单', open: () => go('orders/detail', o.id) }); } }
  const sku = product.sku.trim().toLowerCase();
  for (const o of orders) if (!seen.has(o.id) && sku && orderLines.some(l => l.orderId === o.id && l.style.trim().toLowerCase() === sku)) { seen.add(o.id); refs.push({ key: 'o-' + o.id, kind: '订单', code: o.code, date: o.createdAt.slice(0, 10), status: o.state, basis: '按款号匹配，请核对', open: () => go('orders/detail', o.id) }); }
  return refs.sort((a, b) => b.date.localeCompare(a.date));
}

/** Preview resolution can run while the provider is switching identities; never fetch a stale URL or throw from render. */
/** Preview: the first image is the product's primary (cut-out) image; later images are supplementary. */
export function useProductImage(product: MarketProduct, mode: 'cutout-thumb' | 'cutout-display' = 'cutout-thumb', selectedId?: string) {
  const w = useMistWorkspace();
  const images = (product.fileIds ?? []).map(id => w.state?.files?.find(f => f.id === id && f.mimeType.startsWith('image/'))).filter((f): f is NonNullable<typeof f> => !!f);
  const file = images.find(f => f.id === selectedId) ?? images[0];
  let path: string | undefined;
  // 只有第一张图（主图）请求抠图；背面、细节等补充图使用同尺寸普通预览。
  const effective = file && file.id !== images[0]?.id ? (mode === 'cutout-thumb' ? 'thumb' : 'display') : mode;
  if (file && !w.loading) {
    try { path = w.fileUrl(file) + '?preview=' + effective; } catch { /* A changing workspace cannot expose its prior attachment. */ }
  }
  const image = usePrivateImageResource(path, w.workspace?.id ?? '');
  return { file, ...image, images };
}
/** 列表缩略图：只使用已上传的图片附件，没有图片时显示类别字样。 */
export function ProductThumb({ product }: { product: MarketProduct }) {
  const locale = useInterfaceLanguage();
  const { src } = useProductImage(product);
  const { compact, label } = productThumbFallback(product.category, locale);
  return <span className="mist-product-thumb" data-category={product.category} data-compact-label={!src && compact ? '' : undefined} title={uiText(PRODUCT_CATEGORY_LABEL[product.category])} aria-label={!src ? uiText(PRODUCT_CATEGORY_LABEL[product.category] + '暂无图片') : undefined}>{src ? <img src={src} alt="" /> : label}</span>;
}

function productSaveInput(row: MarketProduct) { const { id, createdAt, updatedAt, status, ...input } = row; return input; }

/** 数字档案详情：规格、客户编码表、来源链、引用记录与后续动作。放在同一张详情卡内。 */
export function ProductProfile({ product }: { product: MarketProduct }) {
  useInterfaceLanguage();
  const w = useMistWorkspace(), session = useMistSession(), { go } = useNav();
  const market = (w.state as (typeof w.state & { market?: MarketState }) | null)?.market;
  const canWrite = session.hasPermission('products:write') && product.status === 'active';
  const [editing, setEditing] = React.useState(false);
  const [editingSnap, setEditingSnap] = React.useState<LockSnapshot | null>(null);
  const scopeKey = `${w.workspace?.id ?? ''}\0${session.sessionKey || ''}\0${session.user?.id || ''}`;
  const revLock = useRevisionLock(scopeKey, w.workspace?.revision, () => {
    setEditing(false);
    setEditingSnap(null);
  });
  React.useLayoutEffect(() => {
    setEditing(false);
    setEditingSnap(null);
  }, [product.id]);
  const specFields = PRODUCT_SPEC_FIELDS[product.category];
  const dev = w.state?.devs.find(d => d.id === product.sourceDevId), version = w.state?.versions.find(v => v.id === product.sourceVersionId);
  const refs = market && w.state ? productReferences(product, market, w.state.orders, w.state.orderLines, go) : [];
  const canDevelop = session.hasPermission('products:write'), canOrder = session.hasPermission('orders:write'), canQuote = session.hasPermission('quotations:write'), canProcure = session.hasPermission('procurement:write');
  const archived = product.status === 'archived';
  const refColumns: Column<Reference>[] = [
    { key: 'kind', header: '类型', width: '64px', render: r => <Pill tone={r.kind === '订单' ? 'accent' : 'neutral'}>{r.kind}</Pill> },
    { key: 'code', header: '单号', width: 'minmax(120px,1fr)', render: r => <Mono>{r.code}</Mono> },
    { key: 'status', header: '状态', width: '96px', render: r => r.status },
    { key: 'basis', header: '依据', width: 'minmax(120px,1fr)', render: r => <span className="mist-product-basis">{r.basis}</span> },
    { key: 'date', header: '日期', width: '96px', render: r => r.date },
  ];
  return <div className="mist-col mist-product-profile">
    <section className="mist-product-section" aria-label={uiText("规格参数")}>
      <CardHeader title={ui`${uiText(PRODUCT_CATEGORY_LABEL[product.category])}规格`} />
      <KeyValue items={[...specFields.map(f => ({ label: f.label, value: product.specs?.[f.key] ? `${product.specs[f.key]}${f.unit ? ' ' + f.unit : ''}` : '未登记' })), { label: '计价单位 / 参考价', value: productPriceText(product) }]} />
      {product.category === 'fabric' && product.unit === '件' && <Banner tone="warn" title={uiText("面料计价单位为“件”")}>{uiText("请核对是否应按米、码或公斤计价。")}</Banner>}
    </section>
    {product.category==='garment'&&!!product.materialUses?.length&&<section className="mist-product-section"><CardHeader title={uiText('归档用料')}/><GarmentMaterialRows rows={product.materialUses}/></section>}
    {product.category==='trimming'&&<TrimCatalogDetails key={`trim:${product.id}`} product={product}/>}
    <section className="mist-product-section" aria-label={uiText("客户编码表")}>
      <CardHeader title={uiText("客户编码表")} tools={canWrite ? <Button size="sm" onClick={() => { setEditingSnap(revLock.capture()); setEditing(true); }}>{uiText("编辑")}</Button> : undefined} />
      {product.customerCodes?.length ? <KeyValue items={product.customerCodes.map(c => ({ label: w.state?.customers.find(x => x.id === c.customerId)?.name || '客户已不存在', value: c.code, mono: true }))} /> : <EmptyState compact title={uiText("未登记客户编码")} />}
    </section>
    <ProductSources key={`sources:${product.id}`} product={product} canWrite={canWrite} revLock={revLock} scopeKey={scopeKey} />
    <section className="mist-product-section" aria-label={uiText("来源链")}>
      <CardHeader title={uiText("来源链")} />
      {product.sourceVersionId ? <ol className="mist-product-chain">
        <li><span>{uiText("开发案")}</span><strong>{dev ? <Mono>{dev.code}</Mono> : '开发案已不存在'}</strong>{dev && <small>{dev.name}</small>}</li>
        <li><span>{uiText("准确版本")}</span><strong>{uiText(version ? version.label : '版本已不存在')}</strong>{version && <small>{version.factory}</small>}</li>
        <li><span>{uiText("QC 结论")}</span><strong>{uiText(version?.qc ? ({ pass: '通过', conditional: '有保留通过 · 需关注', reject: '不通过' } as const)[version.qc.result] : '无记录')}</strong>{version?.qc && <small>{version.qc.reviewer} · {version.qc.report}</small>}{version?.qc?.result === 'conditional' && <small>{uiText("QC 意见：")}{version.qc.opinion || '见 QC 报告'}</small>}</li>
        <li><span>{uiText("数字档案")}</span><strong><Mono>{product.sku}</Mono></strong><small>{businessDate(product.createdAt)}{uiText(" 建档")}</small></li>
      </ol> : <EmptyState compact title={uiText("手工建档")} />}
    </section>
    <section className="mist-product-section" aria-label={uiText("引用记录")}>
      <CardHeader title={uiText("引用记录")} sub={refs.length ? ui`${refs.length} 条` : undefined} />
      {refs.length ? <DataTable ariaLabel={uiText("产品引用记录")} rows={refs} rowKey={r => r.key} columns={refColumns} onRowClick={r => r.open()} density="compact" /> : <EmptyState compact title={uiText("暂无报价或订单引用")} />}
    </section>
    <div className="mist-row mist-product-actions">
      {product.category === 'trimming' && <>
        {/* ord12 / mar55：辅料按成衣订单采购（采购内容为辅料），打样向辅料供应商询价。 */}
        <Button icon={ShoppingCart} disabled={archived || !canProcure} title={uiText(!canProcure ? '需要采购编辑权限' : archived ? '归档产品须先恢复' : undefined)} onClick={() => go('procurement', undefined, { section: 'trim:' + product.id })}>{uiText('采购下单')}</Button>
        <Button icon={FlaskConical} disabled={archived || !canProcure || !product.supplierId} title={uiText(!canProcure ? '需要采购编辑权限' : !product.supplierId ? '请先指定供应商' : archived ? '归档产品须先恢复' : undefined)} onClick={() => go('procurement', undefined, { section: 'rfq:' + product.supplierId })}>{uiText('询价打样')}</Button>
      </>}
      {product.category !== 'trimming' && <Button icon={FlaskConical} disabled={archived || !canDevelop} title={uiText(!canDevelop ? '需要开发编辑权限' : archived ? '归档产品须先恢复' : undefined)} onClick={() => go('development/new', 'product:'+product.id, { section: product.category === 'fabric' ? 'fabric' : 'garment', ...(product.customerCodes?.length===1 ? { customerId: product.customerCodes[0].customerId } : {}) })}>{uiText("再次开发")}</Button>}
      {product.category !== 'trimming' && <Button icon={ShoppingCart} disabled={archived || !canOrder} title={uiText(!canOrder ? '需要订单编辑权限' : archived ? '归档产品须先恢复' : '以本档案为来源创建订单')} onClick={() => go('orders/new', 'product:' + product.id, { section: product.category, ...(product.customerCodes?.[0] ? { customerId: product.customerCodes[0].customerId } : {}) })}>{uiText("复购下单")}</Button>}
      <Button icon={FileText} disabled={archived || !canQuote} title={uiText(!canQuote ? '需要报价编辑权限' : archived ? '归档产品须先恢复' : '新建报价并带入本档案')} onClick={() => go('quotations', undefined, { section: 'product:' + product.id })}>{uiText("加入报价")}</Button>
    </div>
    {editing && <CustomerCodeDialog key={`codes:${product.id}`} product={product} snap={editingSnap} revLock={revLock} onClose={() => { setEditing(false); setEditingSnap(null); }} />}
  </div>;
}

type SharedRevLock = ReturnType<typeof useRevisionLock>;
function CustomerCodeDialog({ product, snap: propSnap, revLock, onClose }: { product: MarketProduct; snap: LockSnapshot | null; revLock: SharedRevLock; onClose: () => void }) {
  useInterfaceLanguage();
  const w = useMistWorkspace();
  const customers = w.state?.customers || [];
  const [rows, setRows] = React.useState(() => product.customerCodes?.map(c => ({ customerId: c.customerId, code: c.code })) || []);
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState('');
  const lockRef = React.useRef<symbol | null>(null);
  const liveRef = React.useRef(true);
  const openedSnapRef = React.useRef<LockSnapshot | null>(propSnap);
  React.useLayoutEffect(() => {
    if (openedSnapRef.current === null) {
      openedSnapRef.current = propSnap ?? revLock.capture();
    }
  }, [propSnap, revLock.capture]);
  React.useEffect(() => {
    liveRef.current = true;
    return () => { liveRef.current = false; };
  }, []);
  const currentSnapshot = React.useMemo(() => stableJson(rows.map(r => ({ customerId: r.customerId, code: r.code }))), [rows]);
  const [initialSnapshot] = React.useState(currentSnapshot);
  const dirty = currentSnapshot !== initialSnapshot;
  const unsaved = useUnsavedGuard({ dirty });
  const requestClose = () => {
    if (lockRef.current || busy) return;
    unsaved.guard(onClose);
  };
  const free = customers.filter(c => !rows.some(r => r.customerId === c.id));
  const save = async () => {
    if (lockRef.current) return;
    if (rows.some(r => !r.code.trim())) { setError('请填写每个客户的编码，或删除空行'); return; }
    const snap = propSnap ?? openedSnapRef.current ?? revLock.capture();
    if (!revLock.isCurrent(snap.scope, snap.epoch)) { onClose(); return; }
    const token = Symbol('customer-code-save');
    lockRef.current = token;
    setBusy(true); setError('');
    const wasDirty = dirty;
    if (wasDirty) unsaved.release();
    try {
      const command: MistCommand = { type: 'market.product.save', payload: { id: product.id, input: { ...productSaveInput(product), customerCodes: rows.map(r => ({ customerId: r.customerId, code: r.code.trim() })) } } };
      const receipt = snap.expectedRevision !== undefined
        ? await w.run(command, { expectedRevision: snap.expectedRevision })
        : await w.run(command);
      revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      if (liveRef.current && revLock.isCurrent(snap.scope, snap.epoch)) onClose();
    } catch (e) {
      if (wasDirty) unsaved.restore();
      if (liveRef.current && revLock.isCurrent(snap.scope, snap.epoch)) setError(e instanceof Error ? e.message : '保存未完成');
    } finally {
      if (lockRef.current === token) lockRef.current = null;
      if (liveRef.current && revLock.isCurrent(snap.scope, snap.epoch)) setBusy(false);
    }
  };
  return <>
    <Dialog open onClose={requestClose} title={uiText("客户编码表")} description={uiText(`${product.sku} · ${product.name}`)} footer={<><Button disabled={busy} onClick={requestClose}>{uiText("取消")}</Button><Button variant="primary" disabled={busy} onClick={save}>{uiText(busy ? '保存中…' : '保存')}</Button></>}>
      <div className="mist-col">
        {rows.map((r, i) => <div key={r.customerId} className="mist-row mist-product-code-row">
          <Field label={uiText(i === 0 ? '客户' : '')}><Select aria-label={uiText("客户")} disabled={busy} value={r.customerId} onChange={e => setRows(old => old.map((x, j) => j === i ? { ...x, customerId: e.target.value } : x))} options={customers.filter(c => c.id === r.customerId || !rows.some(x => x.customerId === c.id)).map(c => ({ value: c.id, label: c.name }))} /></Field>
          <Field label={uiText(i === 0 ? '客户编码' : '')}><TextInput aria-label={uiText("客户编码")} disabled={busy} value={r.code} maxLength={80} onChange={e => setRows(old => old.map((x, j) => j === i ? { ...x, code: e.target.value } : x))} /></Field>
          <Button icon={Trash2} aria-label={uiText("删除客户编码")} disabled={busy} onClick={() => setRows(old => old.filter((_, j) => j !== i))} />
        </div>)}
        {!rows.length && <EmptyState compact title={uiText("尚未登记")} />}
        <Button icon={Plus} disabled={busy || !free.length} title={uiText(free.length ? undefined : '所有客户均已登记')} onClick={() => setRows(old => [...old, { customerId: free[0].id, code: '' }])}>{uiText("添加客户编码")}</Button>
        {error && <Banner tone="bad" title={uiText("未保存")}>{uiText(error)}</Banner>}
      </div>
    </Dialog>
    {unsaved.dialog}
  </>;
}

/** mar56：一个档案可有多家供应工厂，各自登记报价、MOQ 与交期；价格变动留历史，采购与询价成交价另在各自记录中。 */
function ProductSources({ product, canWrite, revLock, scopeKey }: { product: MarketProduct; canWrite: boolean; revLock: SharedRevLock; scopeKey: string }) {
  useInterfaceLanguage();
  const w = useMistWorkspace(), { go } = useNav();
  const today = supplierBusinessDay(businessNow());
  const market = (w.state as (typeof w.state & { market?: MarketState }) | null)?.market;
  const [editing, setEditing] = React.useState<ModuleEditorSpec | null>(null);
  const name = (id: string) => market?.suppliers.find(s => s.id === id)?.name || '供应商已不存在';
  const [viewingTerms,setViewingTerms]=React.useState<string|null>(null);
  const currentOffer=product.sources?.find(s=>s.supplierId===viewingTerms),terms=currentOffer?.quoteTerms;
  const sources = product.sources || [];
  const isTrim=product.category==='trimming',session=useMistSession();
  React.useLayoutEffect(() => {
    setEditing(null);
    setViewingTerms(null);
  }, [product.id, scopeKey]);
  const runWithLock = async (command: MistCommand, snap: LockSnapshot) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('页面状态已切换，请重新打开后操作');
    const receipt = snap.expectedRevision !== undefined
      ? await w.run(command, { expectedRevision: snap.expectedRevision })
      : await w.run(command);
    revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
    return receipt;
  };
  const canQuote=canWrite&&(!isTrim||session.hasPermission('suppliers:read'));
  const purchases = (w.state?.fulfillment.purchases || []).filter(p => p.state === 'approved' && (sources.some(s => s.supplierId === p.supplierId) || p.supplierId === product.supplierId) && product.sku && p.description.toLowerCase().includes(product.sku.toLowerCase()));
  const spec = (src?: NonNullable<MarketProduct['sources']>[number]): ModuleEditorSpec => {
    const snap = revLock.capture();
    return { title: src ? `更新 ${name(src.supplierId)} 报价` : '添加供应来源', submitLabel: '保存',
      initialValues: { supplierId: src?.supplierId || '', supplierCode: src?.supplierCode || '', price: src?.price || '', currency: src?.currency || product.currency, moq: src?.moq || '', leadDays: src?.leadDays || '', note: '',quoteDate:src?.quoteTerms?.date||'',priceUnit:src?.quoteTerms?.unit||product.unit,moqUnit:src?.quoteTerms?.moqUnit||product.unit,conditions:src?.quoteTerms?.conditions||'',quoteFiles:(src?.quoteTerms?.fileIds||[]).join(',') },
      fields: [{ key: 'supplierId', label: '供应商', type: 'select', required: true, readonly: !!src, options: [{ value: '', label: '请选择' }, ...(market?.suppliers || []).filter(s => supplierStatusOn(s, today) === 'active' || s.id === src?.supplierId).filter(s => !!src || !sources.some(x => x.supplierId === s.id)).map(s => ({ value: s.id, label: s.name }))] },
        { key: 'supplierCode', label: '供应商编码' }, { key: 'price', label: isTrim?'供应报价':`报价（每${product.unit}）`, type: 'number', required: true, min: 0 }, { key: 'currency', label: '币种', required: true },
        { key: 'moq', label: isTrim?'起订量':`MOQ（${product.unit}）`, type: 'number', min: 0 }, { key: 'leadDays', label: '交期（天）', type: 'number', min: 0, step: 1 }, ...(isTrim?[
          {key:'quoteDate',label:'报价日期',type:'date' as const,required:true},{key:'priceUnit',label:'计价单位',required:true},
          {key:'moqUnit',label:'起订量单位',requiredIf:(v:Record<string,unknown>)=>!!String(v.moq||'')},
          {key:'conditions',label:'适用条件',type:'textarea' as const},{key:'quoteFiles',label:'报价依据附件',type:'files' as const}
        ]:[]),{ key: 'note', label: '说明', type: 'textarea' }],
      submit: v => runWithLock({ type: 'market.product.source.save', payload: { ...(isTrim?{quoteTerms:{date:String(v.quoteDate||''),unit:String(v.priceUnit||''),moqUnit:String(v.moqUnit||''),conditions:String(v.conditions||''),fileIds:moduleFileIds(v.quoteFiles)}}:{}), productId: product.id, supplierId: String(v.supplierId ?? ''), supplierCode: String(v.supplierCode ?? ''), price: String(v.price ?? ''), currency: String(v.currency ?? ''), moq: String(v.moq ?? ''), leadDays: Number(v.leadDays) || 0, note: String(v.note ?? '') } }, snap) };
  };
  const removeSpec = (src: NonNullable<MarketProduct['sources']>[number]): ModuleEditorSpec => {
    const snap = revLock.capture();
    return { title: `移除 ${name(src.supplierId)}`, submitLabel: '移除', submitVariant: 'danger', initialValues: { reason: '' }, fields: [{ key: 'reason', label: '移除原因', type: 'textarea', required: true }],
      submit: v => runWithLock({ type: 'market.product.source.remove', payload: { productId: product.id, supplierId: src.supplierId, reason: String(v.reason ?? '') } }, snap) };
  };
  return <section className="mist-product-section" aria-label={uiText('供应来源')}>
    <CardHeader title={uiText('供应来源')} tools={canQuote ? <Button size="sm" icon={Plus} onClick={() => setEditing(spec())}>{uiText('添加')}</Button> : undefined} />
    {sources.length ? <DataTable ariaLabel={uiText('供应来源')} rows={sources} rowKey={r => r.supplierId} density="compact" columns={[
      { key: 'supplier', header: '供应商', width: 'minmax(140px,1fr)', render: r => <span>{name(r.supplierId)}{r.supplierCode ? <small className="mist-cell-sub">{r.supplierCode}</small> : null}</span> },
      { key: 'price', header: '报价', width: '150px', align: 'right', render: r => r.priceMasked ? <span className="mist-muted">{uiText('已隐藏')}</span> : r.quoteTerms?<Button size="sm" variant="quiet" onClick={()=>setViewingTerms(r.supplierId)}>{r.currency} {r.price} / {r.quoteTerms.unit}</Button>:<span className="mist-num">{r.currency} {r.price}</span> },
      { key: 'terms', header: 'MOQ / 交期', width: '120px', render: r => [r.moq && `${r.moq} ${uiText(r.quoteTerms?.moqUnit||product.unit)}`, r.leadDays ? ui`${r.leadDays} 天` : ''].filter(Boolean).join(' · ') || '—' },
      { key: 'act', header: '', width: '140px', render: r => canQuote ? <span className="mist-row"><Button size="sm" variant="quiet" onClick={() => setEditing(spec(r))}>{uiText('更新报价')}</Button><Button size="sm" variant="quiet" onClick={() => setEditing(removeSpec(r))}>{uiText('移除')}</Button></span> : null },
    ]} /> : <EmptyState compact title={uiText('未登记其他供应来源')} />}
    {currentOffer&&terms&&<Dialog open title={name(currentOffer.supplierId)+' · '+uiText('供应报价')} onClose={()=>setViewingTerms(null)}>
      <KeyValue items={[{label:'报价日期',value:terms.date},{label:'供应报价',value:currentOffer.currency+' '+currentOffer.price+' / '+terms.unit},
        ...(currentOffer.moq?[{label:'起订量',value:currentOffer.moq+' '+(terms.moqUnit||'')}]:[]),...(terms.conditions?[{label:'适用条件',value:terms.conditions}]:[])]}/>
      {terms.fileIds.map(id=>{const file=w.state?.files.find(f=>f.id===id);return file?<FileName key={id} file={file}/>:null;})}
    </Dialog>}
    {!!product.priceHistory?.length && <KeyValue items={product.priceHistory.slice().reverse().slice(0, 8).map(h => ({ label: `${businessDate(h.at)} · ${name(h.supplierId)}`, value: h.from ? `${h.from} → ${h.to}` : h.to }))} />}
    {!!purchases.length && <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}>{purchases.slice(0, 6).map(p => <Button key={p.id} size="sm" variant="quiet" onClick={() => go('procurement', p.id)}>{p.code} · {p.supplier} · {p.price} {p.currency}</Button>)}</div>}
    <ModuleEditorDialog spec={editing} onClose={() => setEditing(null)} />
  </section>;
}

