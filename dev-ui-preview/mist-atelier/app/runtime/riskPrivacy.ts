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
  const patterns = [...new Set(hiddenNames.map(name => name.trim()).filter(name => name.length >= 2))]
    .sort((a, b) => b.length - a.length)
    .map(name => {
      const escaped = name.replace(REGEX_META_RE, '\\$&');
      return ASCII_SHORT_TOKEN_RE.test(name) ? `(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])` : escaped;
    });
  if (!patterns.length) return raw;
  return raw.replace(new RegExp(patterns.join('|'), 'gi'), placeholder);
}

const HIDDEN_PLACEHOLDER_RE = /(?:已隐藏|\bHidden\b)/gi;

/** 仅用于构造搜索索引：将无权查看的往来方名称剥离为空，不注入「已隐藏」占位词（避免 Search Oracle）。 */
export function stripHiddenCounterpartyNames(
  raw: string | null | undefined,
  hiddenNames: readonly string[],
  opts?: { stripPlaceholders?: boolean },
): string {
  if (!raw) return '';
  let out = hiddenNames.length ? replaceHiddenCounterpartyNames(raw, hiddenNames, '') : raw;
  if (opts?.stripPlaceholders) {
    out = out.replace(HIDDEN_PLACEHOLDER_RE, '');
    const localized = uiText('已隐藏').trim();
    if (localized && localized !== '已隐藏' && localized.toLowerCase() !== 'hidden') {
      out = out.replace(new RegExp(localized.replace(REGEX_META_RE, '\\$&'), 'gi'), '');
    }
  }
  return out;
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

const INTERNAL_SAMPLE_SITE_RE = /(?:公司|内部)?(?:样品间|样衣间|展示厅|展厅|自有仓|公司仓|总仓|中转仓|sample\s*room|showroom)/i;
const EXTERNAL_FACTORY_SITE_KEYWORD_RE = /(?:工厂|加工厂|加工方|车间|外协|厂区|染厂|织厂|印染|针织|厂(?:内|区)?(?:样衣间|样品间|展示厅|展厅|总仓|仓库))/i;

/**
 * 脱敏可能泄露保密供应商名称、工厂地址或供应商托管仓的地点文本。
 * 公司自有仓、3PL 服务商仓及公司内部样品间/展示厅豁免保留；有 `suppliers:read` 权限直接原样返回。
 */
export function maskSupplierLocation(
  location: string | null | undefined,
  state: MistState | null | undefined,
  canReadSuppliers: boolean,
  opts?: { factory?: string | null; isFactorySite?: boolean },
): string {
  const raw = typeof location === 'string' ? location : '';
  if (canReadSuppliers || !raw.trim()) return raw;
  const trimmed = raw.trim();
  const lower = trimmed.toLocaleLowerCase();

  // 先放行精确/前缀命中公司自有仓或 3PL 服务商仓，避免 3PL 仓名包含 3PL 服务商名时被误杀
  const isCompanyOr3plWarehouse = (state?.fulfillment?.warehouses || []).some(w => {
    if (!w?.name || w.custodian === 'supplier' || Boolean(w.supplierId)) return false;
    const wn = w.name.trim().toLocaleLowerCase();
    return Boolean(wn) && (lower === wn || lower.startsWith(wn + ' ') || lower.startsWith(wn + '·') || lower.startsWith(wn + ' ·') || lower.startsWith(wn + '/'));
  });
  if (isCompanyOr3plWarehouse) {
    return raw;
  }

  const sensitiveTokens = new Set<string>(
    collectHiddenCounterpartyNames(state, { canReadCustomers: true, canReadSuppliers: false }),
  );
  for (const s of state?.market?.suppliers || []) {
    const addr = typeof s?.address === 'string' ? s.address.trim() : '';
    if (addr.length >= 4) sensitiveTokens.add(addr);
  }
  for (const w of state?.fulfillment?.warehouses || []) {
    if (!w?.name) continue;
    if (w.custodian === 'supplier' || Boolean(w.supplierId)) {
      const wn = w.name.trim();
      if (wn.length >= 2) sensitiveTokens.add(wn);
    }
  }
  const factoryName = typeof opts?.factory === 'string' ? opts.factory.trim() : '';
  if (factoryName.length >= 2 && factoryName !== '已隐藏' && factoryName !== uiText('已隐藏')) {
    sensitiveTokens.add(factoryName);
  }
  const tokenList = [...sensitiveTokens];
  if (tokenList.length && replaceHiddenCounterpartyNames(trimmed, tokenList, '__HIDDEN__') !== trimmed) {
    return uiText('已隐藏');
  }

  if (!EXTERNAL_FACTORY_SITE_KEYWORD_RE.test(trimmed) && INTERNAL_SAMPLE_SITE_RE.test(trimmed)) {
    return raw;
  }
  if (opts?.isFactorySite) {
    return uiText('已隐藏');
  }
  return raw;
}

/** 收集无权查看供应商时需脱敏的供应商地址与供应商托管仓名称（按长度降序）。 */
export function collectHiddenSupplierLocationTokens(
  state: MistState | null | undefined,
  canReadSuppliers: boolean,
): string[] {
  if (canReadSuppliers || !state) return [];
  const tokens = new Set<string>();
  for (const s of state.market?.suppliers || []) {
    const addr = typeof s?.address === 'string' ? s.address.trim() : '';
    if (addr.length >= 4) tokens.add(addr);
  }
  for (const w of state.fulfillment?.warehouses || []) {
    if (!w?.name) continue;
    if (w.custodian === 'supplier' || Boolean(w.supplierId)) {
      const wn = w.name.trim();
      if (wn.length >= 2) tokens.add(wn);
    }
  }
  return [...tokens].sort((a, b) => b.length - a.length);
}

/**
 * 合并隐藏往来方名称、供应商地址/托管仓与可选扩展敏感词（如联系人邮箱），按长度降序去重，
 * 供单趟正则脱敏使用，避免短公司名先替换破坏复合地址或邮箱匹配。
 */
export function collectHiddenTextTokens(
  state: MistState | null | undefined,
  vis: CounterpartyDisplayVisibility,
  extraTerms?: readonly string[],
): string[] {
  const tokens = new Set<string>(collectHiddenCounterpartyNames(state, vis));
  for (const loc of collectHiddenSupplierLocationTokens(state, vis.canReadSuppliers)) tokens.add(loc);
  if (extraTerms?.length) {
    for (const term of extraTerms) {
      const t = typeof term === 'string' ? term.trim() : '';
      if (t.length >= 2) tokens.add(t);
    }
  }
  return [...tokens].sort((a, b) => b.length - a.length);
}

/** 单趟脱敏自由文本中的隐藏往来方名称、供应商地址/托管仓与可选扩展敏感词。 */
export function maskHiddenText(
  raw: string | null | undefined,
  state: MistState | null | undefined,
  vis: CounterpartyDisplayVisibility,
  opts?: { extraTerms?: readonly string[]; placeholder?: string },
): string {
  if (!raw) return '';
  const tokens = collectHiddenTextTokens(state, vis, opts?.extraTerms);
  return tokens.length ? replaceHiddenCounterpartyNames(raw, tokens, opts?.placeholder ?? uiText('已隐藏')) : raw;
}

/** 单趟剥离搜索索引中的隐藏往来方名称、供应商地址/托管仓与可选扩展敏感词（不注入「已隐藏」占位词）。 */
export function stripHiddenTextForSearch(
  raw: string | null | undefined,
  state: MistState | null | undefined,
  vis: CounterpartyDisplayVisibility,
  opts?: { extraTerms?: readonly string[]; stripPlaceholders?: boolean },
): string {
  if (!raw) return '';
  const tokens = collectHiddenTextTokens(state, vis, opts?.extraTerms);
  return stripHiddenCounterpartyNames(raw, tokens, { stripPlaceholders: opts?.stripPlaceholders });
}

/** 自由文本中的供应商地址与供应商托管仓内联脱敏：保留句子其余可读内容，同时避免自有仓前缀绕过。 */
export function maskSupplierLocationsInText(
  raw: string,
  state: MistState | null | undefined,
  canReadSuppliers: boolean,
): string {
  if (canReadSuppliers || !raw || !state) return raw;
  const tokens = collectHiddenSupplierLocationTokens(state, canReadSuppliers);
  return tokens.length ? replaceHiddenCounterpartyNames(raw, tokens) : raw;
}

/** 共享 QC 检查地点脱敏：隐藏供应商地址/名/托管仓及外协工厂现场，豁免自有仓、3PL 服务商仓与内部样品间。 */
export function maskQcLocation(
  location: string | null | undefined,
  task: { kind?: string; factory?: string | null } | null | undefined,
  state: MistState | null | undefined,
  canReadSuppliers: boolean,
): string {
  const fac = typeof task?.factory === 'string' ? task.factory.trim() : '';
  // 服务端读投影将外协样检的 task.factory 置为 '已隐藏' 时同样视为外协现场，由 maskSupplierLocation 保留自有/3PL 仓与内部样品间豁免
  const isFactorySite = Boolean(
    task && (
      task.kind === 'production'
      || task.kind === 'patrol'
      || task.kind === 'incoming'
      || Boolean(fac)
    ),
  );
  return maskSupplierLocation(location, state, canReadSuppliers, { factory: fac, isFactorySite });
}
