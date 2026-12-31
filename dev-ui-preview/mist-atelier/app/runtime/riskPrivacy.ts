import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { uiText } from '../../../../services/interfaceLanguage';

export type CounterpartyDisplayVisibility = {
  canReadCustomers: boolean;
  canReadSuppliers: boolean;
};

const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g;
const ASCII_SHORT_TOKEN_RE = /^[A-Za-z0-9._-]{2,3}$/;
const SUPPLIER_SIGNAL_RE = /^(?:cert-expired:|cert-expiring:|cert-missing:|over-loss:|supplier-paused:|supplier-blocked:|supplier-)/;
const CUSTOMER_SIGNAL_RE = /^(?:customer-|credit-over:|credit-overlimit:|credit-overdue:|customer-frozen:|customer-paused:)/;

/** 收集当前权限下需要从自由文本（搜索、待办、动态、风险标题等）中脱敏的客户与供应商名称（按长度降序，支持双身份双向豁免）。 */
export function collectHiddenCounterpartyNames(
  state: MistState | null | undefined,
  vis: CounterpartyDisplayVisibility,
): string[] {
  if (!state || (vis.canReadCustomers && vis.canReadSuppliers)) return [];
  const names = new Set<string>();
  const norm = (raw: unknown): string => (typeof raw === 'string' ? raw.trim() : '');
  const lower = (raw: string) => raw.toLocaleLowerCase();

  const visibleCustomerKeys = vis.canReadCustomers && !vis.canReadSuppliers
    ? new Set<string>(
        [
          ...(state.customers || []).map(c => norm(c?.name)),
          ...(state.market?.relations || [])
            .filter(r => Boolean(r.customerId) || r.category === 'Customer')
            .flatMap(r => [norm(r.name), ...(r.supplierRelationSource ? r.supplierRelationSource.customerAliases : (r.aliases || [])).map(norm)]),
        ]
          .filter(Boolean)
          .map(lower),
      )
    : null;

  const visibleSupplierKeys = !vis.canReadCustomers && vis.canReadSuppliers
    ? new Set<string>(
        [
          ...(state.market?.suppliers || []).map(s => norm(s?.name)),
          ...(state.market?.relations || [])
            .filter(r => Boolean(r.supplierId) || r.category === 'Supplier')
            .flatMap(r => [
              norm(r.name),
              ...(r.aliases || []).map(norm),
              ...(r.supplierRelationSource ? [norm(r.supplierRelationSource.supplierName), ...(r.supplierRelationSource.relation?.aliases || []).map(norm)] : []),
            ]),
        ]
          .filter(Boolean)
          .map(lower),
      )
    : null;

  const pushCust = (raw: unknown) => {
    const t = norm(raw);
    if (t.length >= 2 && (!visibleSupplierKeys || !visibleSupplierKeys.has(lower(t)))) names.add(t);
  };
  const pushSup = (raw: unknown) => {
    const t = norm(raw);
    if (t.length >= 2 && (!visibleCustomerKeys || !visibleCustomerKeys.has(lower(t)))) names.add(t);
  };

  if (!vis.canReadCustomers) {
    for (const c of state.customers || []) pushCust(c?.name);
    for (const r of state.market?.relations || []) {
      if (r.customerId || r.category === 'Customer') {
        pushCust(r.name);
        for (const a of (r.supplierRelationSource ? r.supplierRelationSource.customerAliases : (r.aliases || []))) pushCust(a);
      }
    }
    for (const o of state.orders || []) pushCust(o?.customer);
    for (const inv of state.invoices || []) pushCust(inv?.customer);
    for (const d of state.devs || []) pushCust(d?.customer);
    for (const sh of state.fulfillment?.shipments || []) {
      pushCust(sh?.customer);
      pushCust(sh?.consignee);
    }
    for (const sp of (state.fulfillment as { shippingPlans?: Array<{ customer?: string }> } | undefined)?.shippingPlans || []) {
      pushCust(sp?.customer);
    }
    for (const lc of state.letterOfCredits || []) pushCust(lc?.customer);
    for (const rc of state.receipts || []) pushCust(rc?.payer);
    for (const smp of state.fulfillment?.samples || []) {
      if (smp?.incoming && smp.incoming.providerKind !== 'internal') {
        pushCust(smp.incoming.providerName);
        pushCust(smp.incoming.contact);
      }
    }
    for (const lead of state.market?.leads || []) pushCust((lead as { company?: string; name?: string }).company || (lead as { name?: string }).name);
  }

  if (!vis.canReadSuppliers) {
    for (const s of state.market?.suppliers || []) pushSup(s?.name);
    for (const r of state.market?.relations || []) {
      if (r.supplierId || r.category === 'Supplier') {
        pushSup(r.name);
        for (const a of r.aliases || []) pushSup(a);
      }
      if (r.supplierRelationSource) {
        pushSup(r.supplierRelationSource.supplierName);
        for (const a of r.supplierRelationSource.relation?.aliases || []) pushSup(a);
      }
    }
    for (const po of state.fulfillment?.purchases || []) pushSup(po?.supplier);
    for (const p of state.productions || []) pushSup(p?.factory);
    for (const t of state.fulfillment?.qcTasks || []) pushSup(t?.factory);
    for (const d of state.devs || []) pushSup(d?.factory && d.factory !== '待定' ? d.factory : '');
    for (const f of state.fabrics || []) pushSup((f as { supplier?: string }).supplier);
    for (const v of state.versions || []) {
      pushSup(v?.factory);
      for (const st of v?.stages || []) pushSup(st?.factory);
    }
    for (const req of state.payables?.requests || []) pushSup(req?.supplier);
    for (const b of state.payables?.bills || []) pushSup(b?.supplier);
    for (const p of state.payables?.payments || []) pushSup(p?.supplier);
    for (const st of state.payables?.settlements || []) pushSup(st?.supplier);
    for (const pl of state.payables?.plans || []) pushSup(pl?.supplier);
    for (const dd of state.payables?.deductions || []) pushSup(dd?.supplier);
    for (const mv of state.payables?.prepaymentMoves || []) pushSup((mv as { supplier?: string }).supplier);
    for (const exp of state.orderCosts?.expenses || []) pushSup(exp?.vendor);
    for (const rfq of state.rfqs || []) {
      for (const q of rfq?.quotes || []) pushSup(q?.supplier);
    }
    for (const cl of state.platform?.claims || []) {
      for (const rec of cl?.coordination?.recoveries || []) {
        pushSup((rec as { supplier?: string; supplierName?: string }).supplier || (rec as { supplierName?: string }).supplierName);
      }
    }
  }

  return [...names].sort((a, b) => b.length - a.length);
}

export function replaceHiddenCounterpartyNames(
  raw: string,
  hiddenNames: readonly string[],
  placeholder = uiText('已隐藏'),
): string {
  if (!raw || !hiddenNames.length) return raw;
  const patterns = hiddenNames
    .map(name => name.trim())
    .filter(name => name.length >= 2)
    .map(name => {
      const escaped = name.replace(REGEX_META_RE, '\\$&');
      return ASCII_SHORT_TOKEN_RE.test(name) ? `(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])` : escaped;
    });
  if (!patterns.length) return raw;
  return raw.replace(new RegExp(patterns.join('|'), 'gi'), placeholder);
}

export function isRiskSourceHidden(
  state: MistState | null | undefined,
  source: { kind?: string; id?: string; label?: string } | undefined,
  vis: CounterpartyDisplayVisibility,
  signalKey?: string,
): boolean {
  if (typeof signalKey === 'string' && signalKey) {
    if (!vis.canReadSuppliers && SUPPLIER_SIGNAL_RE.test(signalKey)) return true;
    if (!vis.canReadCustomers && CUSTOMER_SIGNAL_RE.test(signalKey)) return true;
  }
  if (!source?.kind) return false;
  if (source.kind === 'customer') return !vis.canReadCustomers;
  if (source.kind === 'supplier') return !vis.canReadSuppliers;
  if (source.kind === 'relation') {
    if (!source.id) {
      if (source.label === '已隐藏' || source.label === uiText('已隐藏')) {
        return !vis.canReadCustomers || !vis.canReadSuppliers;
      }
      return !vis.canReadCustomers || !vis.canReadSuppliers;
    }
    const rel = (state?.market?.relations || []).find(r => r.id === source.id);
    if (!rel) return !vis.canReadCustomers || !vis.canReadSuppliers;
    const isSup = Boolean(rel.supplierId || rel.category === 'Supplier');
    const isCust = Boolean(rel.customerId || rel.category === 'Customer');
    if (isSup && !isCust) return !vis.canReadSuppliers;
    if (isCust && !isSup) return !vis.canReadCustomers;
    return !vis.canReadCustomers && !vis.canReadSuppliers;
  }
  return false;
}
