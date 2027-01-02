/** ord10/11: candidate fabrics on a sourcing answer, one row per supplier offer, with jumps to the supplier, the fabric record and an inquiry to the chosen supplier. */
import React from 'react';
import { View } from '../../../../types';
import { Button, DataTable, Field, Pill, Select, TextInput, TextLink } from '../../../../components/mist';
import { uiText } from '../../../../services/interfaceLanguage';
import type { MistFabricCandidate, MistState } from '../../../../server/src/shared/mistWorkspace';
import { isServiceSupplier, supplierBusinessDay, supplierUnavailableReason } from '../../../../server/src/shared/mistSupplierStatus';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../server/src/shared/mistRelationHold';
import { businessNow } from '../runtime/businessClock';
import { useOptionalMistSession } from '../runtime/auth';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { useStableKeys } from './modules/useStableKeys';

export type FabricCandidateDraft = Omit<MistFabricCandidate, 'id' | 'supplier'>;
export const blankFabricCandidate = (): FabricCandidateDraft => ({ supplierId: '', article: '', price: '', currency: 'CNY', moq: '', leadDays: '', note: '' });
type Go = (view: string, id?: string, target?: Record<string, string | undefined>) => void;

const POSITIVE_DECIMAL_RE = /^\d{1,12}(?:\.\d{1,4})?$/;
const POSITIVE_MOQ_RE = /^\d{1,10}(?:\.\d{1,4})?$/;
const POSITIVE_LEAD_DAYS_RE = /^\d{1,4}$/;
const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

export function validateFabricCandidateRows(
  rows: readonly FabricCandidateDraft[],
  canEditPrice: boolean,
): string | null {
  for (const r of rows) {
    const price = (r.price ?? '').trim();
    if (canEditPrice && price) {
      if (!POSITIVE_DECIMAL_RE.test(price) || !(Number(price) > 0)) {
        return '候选价格须为大于零的有效数字（最多四位小数）';
      }
    }
    const currency = ((r.currency ?? '').trim() || 'CNY').toUpperCase();
    if (!CURRENCY_CODE_RE.test(currency)) {
      return '币种须为 3 位大写代码';
    }
    const moq = (r.moq ?? '').trim();
    if (moq) {
      if (!POSITIVE_MOQ_RE.test(moq) || !(Number(moq) > 0)) {
        return 'MOQ 须为大于零的有效数字（最多四位小数）';
      }
    }
    const leadDays = (r.leadDays ?? '').trim();
    if (leadDays) {
      const days = Number(leadDays);
      if (!POSITIVE_LEAD_DAYS_RE.test(leadDays) || !Number.isInteger(days) || days < 1 || days > 365) {
        return '交期须为 1–365 的正整数天数';
      }
    }
  }
  return null;
}

export function FabricCandidates({ state, rows, saved, chosen, confirmedId, readOnly, canEditSuppliers, canEditPrice, onChange, onChoose, go }: {
  state: MistState | null | undefined; rows: FabricCandidateDraft[]; saved: MistFabricCandidate[]; chosen: string; confirmedId?: string; readOnly: boolean;
  canEditSuppliers?: boolean; canEditPrice?: boolean;
  onChange: (rows: FabricCandidateDraft[]) => void; onChoose: (id: string) => void; go: Go;
}) {
  const rowKeys = useStableKeys(rows.length);
  const session = useOptionalMistSession();
  const canOpenView = (view: View) => !session?.canAccessView || session.canAccessView(view);
  const canOpenSuppliers = canOpenView(View.Suppliers);
  const canOpenProducts = canOpenView(View.Products);
  const canOpenRfq = canOpenView(View.Procurement) && (!session || session.hasPermission('procurement:write'));
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const effectiveCanEditSuppliers = canEditSuppliers ?? (!session || session.hasPermission('suppliers:read'));
  const effectiveCanEditPrice = canEditPrice ?? (!session || session.hasPermission('procurement:write') || session.hasPermission('reports:admin'));
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers: effectiveCanEditSuppliers }),
    [state, canReadCustomers, effectiveCanEditSuppliers],
  );
  const maskText = React.useCallback((raw?: string | null) => {
    if (!raw) return '';
    return hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames) : raw;
  }, [hiddenNames]);
  const hasMaskedSaved = saved.some(c => Boolean(c.priceMasked));
  const day = supplierBusinessDay(businessNow());
  const supplierBlocked = (s: NonNullable<MistState['market']>['suppliers'][number]) =>
    Boolean(
      isServiceSupplier(s)
      || (s.status ? supplierUnavailableReason(s, day) : '')
      || (state && relationHoldReason(state, { supplierId: s.id }, !effectiveCanEditSuppliers))
      || (state && supplierRelationArchivedReason(state, s.id, !effectiveCanEditSuppliers)),
    );
  const suppliersForRow = (currentSupplierId: string) => !effectiveCanEditSuppliers ? [] : (state?.market.suppliers || [])
    .filter(s => !supplierBlocked(s) || (Boolean(currentSupplierId) && s.id === currentSupplierId))
    .map(s => ({ value: s.id, label: supplierBlocked(s) ? `${s.name}（${uiText('当前不可用')}）` : s.name, preserveLabel: true }));
  const products = (state?.market.products || []).filter(p => p.category === 'fabric' && p.status === 'active').map(p => ({ value: p.id, label: `${p.sku} · ${maskText(p.name)}`, preserveLabel: true }));
  const patch = (i: number, value: Partial<FabricCandidateDraft>) => onChange(rows.map((r, n) => n === i ? { ...r, ...value } : r));
  const priceText = (c: Pick<MistFabricCandidate, 'price' | 'currency' | 'priceMasked'>) => (!effectiveCanEditPrice || c.priceMasked) ? uiText('已隐藏') : c.price ? `${c.price} ${c.currency}` : '—';
  const supplierText = (c: Pick<MistFabricCandidate, 'supplier' | 'supplierMasked'>) => (!effectiveCanEditSuppliers || c.supplierMasked) ? uiText('已隐藏') : c.supplier;
  const canRfqFor = (r: MistFabricCandidate) => {
    if (r.id !== confirmedId || !canOpenRfq || !effectiveCanEditSuppliers || r.supplierMasked || !r.supplierId) return false;
    const target = state?.market.suppliers.find(s => s.id === r.supplierId);
    return Boolean(target && !isServiceSupplier(target) && !supplierBlocked(target));
  };
  const candidateTable = saved.length ? <DataTable ariaLabel={uiText('候选面料')} rows={saved} rowKey={r => r.id} density="compact" minWidth={820} columns={[
    { key: 's', header: '供应商', render: r => canOpenSuppliers && effectiveCanEditSuppliers && !r.supplierMasked && Boolean(r.supplierId) ? <TextLink preserveLabel onClick={() => go('suppliers', r.supplierId)}>{r.supplier}</TextLink> : <span>{supplierText(r)}</span> },
    { key: 'a', header: '品号', render: r => r.productId && canOpenProducts ? <TextLink preserveLabel onClick={() => go('products', r.productId)}>{maskText(r.article)}</TextLink> : <span>{maskText(r.article)}</span> },
    { key: 'p', header: '价格', align: 'right', render: r => <span>{priceText(r)}</span> },
    { key: 'm', header: 'MOQ', render: r => <span>{r.moq || '—'}</span> },
    { key: 'l', header: '交期', render: r => <span>{r.leadDays || '—'}</span> },
    { key: 'c', header: '', render: r => r.id === confirmedId ? <Pill tone="ok">{uiText('已采用')}</Pill> : null },
    // 采购须挂订单条目，这里先发向该供应商的询价（索样 / 报价），中选后从订单发起采购。
    { key: 'go', header: '', render: r => canRfqFor(r) ? <Button size="sm" onClick={() => go('procurement', undefined, { section: 'rfq:' + r.supplierId })}>{uiText('向供应商询价')}</Button> : null },
  ]} /> : null;
  const chosenPicker = saved.length > 0 ? <div className="mist-row"><span className="mist-note">{uiText('确认采用')}</span><Select aria-label={uiText('确认采用的候选')} value={chosen} options={saved.map(c => ({ value: c.id, label: `${supplierText(c)} · ${maskText(c.article)}${!effectiveCanEditPrice || c.priceMasked ? ` · ${uiText('已隐藏')}` : c.price ? ` · ${c.price} ${c.currency}` : ''}`, preserveLabel: true }))} onChange={e => onChoose(e.target.value)} /></div> : null;
  if (readOnly) {
    return candidateTable;
  }
  if (!effectiveCanEditSuppliers || (!effectiveCanEditPrice && hasMaskedSaved)) {
    if (!saved.length) return null;
    return <div className="mist-col">{candidateTable}{chosenPicker}</div>;
  }
  return <div className="mist-col">
    <div className="mist-row"><b>{uiText('候选面料')}</b><span className="mist-spacer" /><Button size="sm" onClick={() => onChange([...rows, blankFabricCandidate()])}>{uiText('添加候选')}</Button></div>
    {rows.map((r, i) => <div key={rowKeys.keys[i]} data-fabric-candidate-row={i} style={{ display: 'grid', gap: 10, padding: 12, borderRadius: 'var(--mist-r-md)', background: 'var(--mist-fill)', minWidth: 0 }}>
      <div data-fabric-candidate-grid="primary" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8, alignItems: 'end', minWidth: 0 }}>
        <Field label={uiText('供应商')}><Select aria-label={uiText('候选供应商')} value={r.supplierId} placeholder={uiText('供应商')} options={suppliersForRow(r.supplierId)} onChange={e => patch(i, { supplierId: e.target.value })} /></Field>
        <Field label={uiText('品号')}><TextInput aria-label={uiText('品号')} placeholder={uiText('品号')} value={r.article} onChange={e => patch(i, { article: e.target.value })} /></Field>
        <Field label={uiText('面料档案')}><Select aria-label={uiText('面料档案')} value={r.productId || ''} options={[{ value: '', label: uiText('不关联档案') }, ...products]} onChange={e => patch(i, { productId: e.target.value || undefined })} /></Field>
      </div>
      <div data-fabric-candidate-grid="terms" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end', minWidth: 0 }}>
        <div style={{ display: 'grid', flex: '1 1 260px', gridTemplateColumns: 'repeat(auto-fit, minmax(84px, 1fr))', gap: 8, minWidth: 0 }}>
          <Field label={uiText('价格')}><TextInput aria-label={uiText('价格')} placeholder={uiText(effectiveCanEditPrice ? '价格' : '需采购价权限')} disabled={!effectiveCanEditPrice} value={effectiveCanEditPrice ? r.price : ''} onChange={e => patch(i, { price: e.target.value })} /></Field>
          <Field label={uiText('币种')}><TextInput aria-label={uiText('币种')} placeholder={uiText('币种')} maxLength={3} value={r.currency} onChange={e => patch(i, { currency: e.target.value.toUpperCase() })} /></Field>
          <Field label="MOQ"><TextInput aria-label={uiText('MOQ')} placeholder="MOQ" value={r.moq} onChange={e => patch(i, { moq: e.target.value })} /></Field>
          <Field label={uiText('交期')}><TextInput aria-label={uiText('交期')} placeholder={uiText('交期')} value={r.leadDays} onChange={e => patch(i, { leadDays: e.target.value })} /></Field>
        </div>
        <Button size="sm" variant="quiet" style={{ flexShrink: 0, marginLeft: 'auto' }} onClick={() => { rowKeys.removeAt(i); onChange(rows.filter((_, n) => n !== i)); }}>{uiText('删除')}</Button>
      </div>
    </div>)}
    {chosenPicker}
  </div>;
}
