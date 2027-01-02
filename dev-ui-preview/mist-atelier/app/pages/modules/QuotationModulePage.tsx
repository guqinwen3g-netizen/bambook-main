import React from 'react';
import { activeCustomers } from '../../runtime/activeCustomers';
import type { QuoteFeedbackRecord } from '../../../../../server/src/shared/mistQuotationFeedback';
import { quotationPendingLines } from '../../../../../server/src/shared/mistQuotationLineConversion';
import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { businessDate, businessNow } from '../../runtime/businessClock';
import { View as AppView } from '../../../../../types';
import { QuotationHistoryPage } from './QuotationHistoryPage';
import { QuotationFeedbackPage } from './QuotationFeedbackPage';
import { QuotationCostingPage } from './QuotationCostingPage';
import { useEditorStepFocus } from '../../runtime/editorFocus';
import { stableJson } from '../../../../../server/src/shared/stableJson';
import { useRouteDraft } from './useRouteDraft';
import { useStableKeys } from './useStableKeys';
import { useUnsavedGuard } from './useUnsavedGuard';
import { BackLink, Banner, Button, Card, CardBody, CardFooter, CardHeader, DataTable, EmptyState, Field, FormFooter, FormGrid, FormSection, KeyValue, MistPage, PageHeader, Pill, Select, TextArea, TextInput, VerticalSteps } from '../../../../../components/mist';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { marketBusinessDate, marketLineAmount, marketSum, quotationProductCost, legalQuoteUnit, quoteLineFamily, quoteUnitOptions, QUOTE_FAMILY_LABEL, type MarketProduct, type MarketQuotation, type MarketQuoteLine } from '../../../../../server/src/shared/mistMarket';
import { QUOTE_MOQ_LABEL, QUOTE_SPEC_FIELDS, quoteMoqStatus, quoteSpecDefaults, type QuoteLineSpecs } from '../../../../../server/src/shared/mistQuotationSpecs';
import { developmentDomain as devDomain } from '../../../../../server/src/shared/mistDevelopmentDomain';
import { QuotationWorkbench, isQuotationWriteOutOfScope } from './QuotationsPage';
import { isOrderWritableInScope } from './PricingPage';
import { formatDisplayAmount } from './pageKit';
import { productSpecSummary } from './ProductParts';
import { IncotermPlaceInput, OptionInput } from '../OptionInput';
import { CompositionInput, PresetTextInput, SizeRangeInput } from './SpecInputs';
import { CURRENCIES, CUSTOMER_PAYMENT_TERMS, FABRIC_WEIGHT_PRESETS, FABRIC_WIDTH_PRESETS, seasonOptions, splitIncoterm, withCurrent } from '../../runtime/tradeOptions';
import { relationHoldReason } from '../../../../../server/src/shared/mistRelationHold';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { FailureNotice } from '../../runtime/FailureNotice';

function quoteTextHasHidden(raw: string | null | undefined, hiddenNames: string[]): boolean {
  return Boolean(raw && hiddenNames.length && replaceHiddenCounterpartyNames(raw, hiddenNames, '__HIDDEN__') !== raw);
}

function quotationRecordHasHidden(q: MarketQuotation, hiddenNames: string[]): boolean {
  if (!hiddenNames.length) return false;
  if ([q.note, q.season, q.deliveryTerms, q.paymentTerms].some(v => quoteTextHasHidden(v, hiddenNames))) return true;
  return (q.lines || []).some(l => [
    l.name,
    l.style,
    l.specification,
    l.specs?.mainFabric,
    l.specs?.composition,
    l.specs?.sizeRange,
    l.specs?.weight,
    l.specs?.width,
  ].some(v => quoteTextHasHidden(v, hiddenNames)));
}
import { MarketAttachments, MarketHistory, preferredMarketCurrency, useMarket, useMarketOperation } from './marketShared';

import { quoteOriginStorageKey } from '../CustomerRelations';

type HistoryQuoteOrigin = { key?: string; depth?: number; scope?: string };
function validOriginScope(scope: string | null | undefined): string {
  if (typeof scope !== 'string') return '';
  const trimmed = scope.trim();
  const sep = trimmed.indexOf(':');
  if (sep <= 0 || sep >= trimmed.length - 1) return '';
  const userPart = trimmed.slice(0, sep).trim();
  const workspacePart = trimmed.slice(sep + 1).trim();
  return userPart && workspacePart ? `${userPart}:${workspacePart}` : '';
}
function currentHistoryDepth(): number {
  return typeof history !== 'undefined' ? (Number(history.state?.mistDepth) || 0) : 0;
}
function hasMatchingHistoryQuoteOrigin(routeOriginKey: string, scope: string): boolean {
  const valid = validOriginScope(scope);
  if (!valid || typeof history === 'undefined') return false;
  const saved = (history.state as { mistQuoteOrigin?: HistoryQuoteOrigin } | null)?.mistQuoteOrigin;
  return saved?.key === routeOriginKey && saved?.depth === currentHistoryDepth() && saved?.scope === valid;
}
function attachHistoryQuoteOrigin(routeOriginKey: string, scope: string) {
  const valid = validOriginScope(scope);
  if (!valid || typeof history === 'undefined') return;
  try {
    const base = history.state && typeof history.state === 'object' ? history.state : {};
    history.replaceState({ ...base, mistQuoteOrigin: { key: routeOriginKey, depth: currentHistoryDepth(), scope: valid } }, '');
  } catch { /* ignore history restrictions */ }
}
function parseVersionSection(section?: string): { versionId: string; explicitCrmOpportunity: boolean } | null {
  if (!section) return null;
  if (section.startsWith('crm-version:')) return { versionId: section.slice('crm-version:'.length), explicitCrmOpportunity: true };
  if (section.startsWith('version:')) return { versionId: section.slice('version:'.length), explicitCrmOpportunity: false };
  return null;
}
function readMatchingCrmOpportunityOrigin(storageKey: string | null, section?: string, customerId?: string): boolean {
  if (!storageKey || !section || !customerId || typeof sessionStorage === 'undefined') return false;
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { kind?: string; customerId?: string; section?: string } | null;
    return parsed?.kind === 'crm-opportunity' && parsed.customerId === customerId && parsed.section === section;
  } catch {
    return false;
  }
}

/** 选客户时带入档案里的默认贸易术语与付款条件；已填写的不覆盖。 */
const customerTerms = (h: { deliveryTerms: string; paymentTerms: string }, customer?: { incoterm?: string; terms?: string }) => ({
  ...(!h.deliveryTerms.trim() && customer?.incoterm ? { deliveryTerms: customer.incoterm } : {}),
  ...(!h.paymentTerms.trim() && customer?.terms ? { paymentTerms: customer.terms } : {}),
});

/** Explicit customer context wins. Product/development origins and unique customer codes are exact references; list order is not. */
const validQuoteRevision = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function writableQuotationCustomerIdSet(
  state: MistState | null | undefined,
  access: { manageableCustomerIds?: string[]; teamViews?: Record<string, Array<{ kind: string; id: string }>> } | null | undefined,
  meId: string,
): Set<string> | null {
  if (!Array.isArray(access?.manageableCustomerIds)) return null;
  const ids = new Set<string>(access.manageableCustomerIds);
  if (!state) return ids;
  const inTeamViews = (kind: string, id?: string) =>
    Boolean(id && Object.values(access.teamViews ?? {}).some(refs => refs?.some(r => r.kind === kind && r.id === id)));
  const collabOpps = (state.crm?.opportunities ?? []).filter(o => (Boolean(meId) && o.ownerId === meId) || inTeamViews('opportunity', o.id));
  for (const o of collabOpps) if (o.customerId) ids.add(o.customerId);
  for (const d of state.devs ?? []) {
    if (d.customerId && ((Boolean(meId) && d.ownerId === meId) || inTeamViews('development', d.id) || collabOpps.some(o => o.devIds?.includes(d.id)))) {
      ids.add(d.customerId);
    }
  }
  for (const ord of state.orders ?? []) {
    if ((!ord.governance || ord.governance.status === 'approved') && ord.customerId && isOrderWritableInScope(ord, state, access, meId)) {
      ids.add(ord.customerId);
    }
  }
  for (const q of state.market?.quotations ?? []) {
    if (q.approval?.status === 'approved' && q.customerId && !isQuotationWriteOutOfScope(q, state, access, meId)) {
      ids.add(q.customerId);
    }
  }
  return ids;
}

function quotationSourceCustomer(state: MistState | null, product: MarketProduct | undefined, requested?: string, allowedCustomerIds?: Set<string> | null, dev?: { customerId?: string }): string {
  const scopedCustomers = (state?.customers || []).filter(customer => !allowedCustomerIds || allowedCustomerIds.has(customer.id));
  const activeScopedCustomers = activeCustomers(state).filter(customer => !allowedCustomerIds || allowedCustomerIds.has(customer.id));
  const existsInScope = (id: string | undefined) => Boolean(id && scopedCustomers.some(customer => customer.id === id));
  const existsActive = (id: string | undefined) => Boolean(id && activeScopedCustomers.some(customer => customer.id === id));
  if (requested) return existsInScope(requested) ? requested : '';
  if (dev?.customerId && existsActive(dev.customerId)) return dev.customerId;
  if (product) {
    const source = state?.devs.find(dev => dev.id === product.sourceDevId)?.customerId;
    if (existsActive(source)) return source!;
    const ids = [...new Set((product.customerCodes || []).map(row => row.customerId).filter(existsActive))];
    return ids.length === 1 ? ids[0] : '';
  }
  return activeScopedCustomers.length === 1 ? activeScopedCustomers[0].id : '';
}

type QuoteDraftLine = Omit<MarketQuoteLine, 'id' | 'amount'> & { id?: string };
const blankLine = (): QuoteDraftLine => ({ productId: '', sourceDevId: '', sourceVersionId: '', name: '', style: '', specification: '', qty: '1', unit: '', price: '0', cost: '' });

function quotationVersionFields(dev: MistState['devs'][number], version: MistState['versions'][number], currentUnit?: string) {
  const family = devDomain(dev.values);
  const unit = legalQuoteUnit(family, currentUnit) || (family === 'fabric' ? '米' : '件');
  return {
    productId: '',
    sourceDevId: dev.id,
    sourceVersionId: version.id,
    name: dev.name,
    style: dev.style,
    specification: [version.size, version.fabric].map(x => (x || '').trim()).filter(Boolean).join(' / '),
    unit,
    specs: quoteSpecDefaults(family, { version, devFabricRequirements: dev.values.fabricRequirements }),
  };
}

function quotationProductFields(product: MarketProduct, currency: string, canReadCost = true) {
  const family = product.category === 'trimming' ? undefined : product.category;
  const sameCurrency = currency === product.currency;
  const costVisible = canReadCost && !product.costMasked;
  return {
    productId: product.id,
    sourceDevId: product.sourceDevId,
    sourceVersionId: product.sourceVersionId,
    name: product.name,
    style: product.specs?.style || product.sku,
    specification: product.specification || productSpecSummary(product),
    unit: legalQuoteUnit(family, product.unit),
    specs: quoteSpecDefaults(family, { product }),
    price: sameCurrency ? product.refPrice || (costVisible ? product.cost : '') : '',
    cost: costVisible && sameCurrency && Number(product.cost) > 0 ? product.cost : '',
  };
}

/** 新报价的商业条件默认：沿用该客户最近一张报价的贸易术语与付款条件，没有则取客户档案；业务员可改。 */
export function quoteTermDefaults(state: { customers: Array<{ id: string; incoterm?: string; terms?: string }> } | null | undefined, quotations: MarketQuotation[], customerId: string) {
  const last = quotations.filter(q => q.customerId === customerId).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))[0], customer = state?.customers.find(c => c.id === customerId);
  return { deliveryTerms: last?.deliveryTerms || customer?.incoterm || '', paymentTerms: last?.paymentTerms || customer?.terms || '' };
}

/** 报价有效期默认 30 天（外贸报价常用）。 */
export const defaultQuoteValidUntil = (day: string) => { const [y, m, d] = day.split('-').map(Number), at = new Date(Date.UTC(y, m - 1, d + 30)), pad = (n: number) => String(n).padStart(2, '0'); return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`; };

export function QuotationEditor({ existing, previous, counter, backLabel = '返回报价', onClose, onSaved }: { existing?: MarketQuotation; /** 基于此报价新建版本（不改写原报价） */ previous?: MarketQuotation; /** ord21：按此客户还价预填单价与数量 */ counter?: QuoteFeedbackRecord; backLabel?: string; onClose: () => void; onSaved?: (id: string) => void }) {
  const locale = useInterfaceLanguage();
  const w = useMarket();
  const canReadQuotationCost = w.session.hasPermission('pricing:read') || w.session.hasPermission('reports:admin') || w.session.hasPermission('quotations:approve') || w.session.hasPermission('sensitive:cost');
  const canReadSuppliers = w.session.hasPermission('suppliers:read');
  const canReadCustomers = w.session.hasPermission('relations:read');
  const hiddenQuoteNames = React.useMemo(
    () => collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskQuoteText = React.useCallback(
    (raw?: string | null) => (raw && hiddenQuoteNames.length ? replaceHiddenCounterpartyNames(raw, hiddenQuoteNames) : (raw || '')),
    [hiddenQuoteNames],
  );
  const liveWRef = React.useRef(w);
  liveWRef.current = w;
  const displayCustomer = (raw?: string) => (canReadCustomers ? (raw || '') : (raw ? uiText('已隐藏') : ''));
  const meId = w.session.user?.id || '';
  const manageableCustomers = w.workspace?.access?.manageableCustomerIds;
  const writableCustomerIds = React.useMemo(() => writableQuotationCustomerIdSet(w.state, w.workspace?.access, meId), [w.state, w.workspace?.access, meId]);
  const seedVersionRef = !existing && !previous ? parseVersionSection(w.route.section) : null, rawSeedProduct = !existing && !previous && w.route.section?.startsWith('product:') ? w.market.products.find(p => p.id === w.route.section!.slice('product:'.length) && p.status === 'active' && (!p.sourceDevId || w.state?.devs.find(d => d.id === p.sourceDevId)?.closure?.kind !== 'cancelled')) : undefined, seedProduct = rawSeedProduct && ![rawSeedProduct.name, rawSeedProduct.sku, rawSeedProduct.specification, rawSeedProduct.season].some(v => quoteTextHasHidden(v, hiddenQuoteNames)) ? rawSeedProduct : undefined, rawSeedVersion = seedVersionRef ? w.state?.versions.find(v => v.id === seedVersionRef.versionId) : undefined, rawSeedDev = rawSeedVersion ? w.state?.devs.find(d => d.id === rawSeedVersion.devId && d.closure?.kind !== 'cancelled') : undefined, seedVersion = rawSeedVersion && rawSeedDev && ![rawSeedDev.name, rawSeedDev.style, rawSeedDev.values?.season, rawSeedVersion.fabric].some(v => quoteTextHasHidden(v, hiddenQuoteNames)) ? rawSeedVersion : undefined, seedDev = seedVersion ? rawSeedDev : undefined, sourceCustomerId = quotationSourceCustomer(w.state, seedProduct, w.route.customerId, writableCustomerIds, seedDev), [step, setStep] = React.useState(0), [header, setHeader] = React.useState({ customerId: (existing || previous)?.customerId || sourceCustomerId, currency: (existing || previous)?.currency || seedProduct?.currency || preferredMarketCurrency(w.state, w.state?.customers.find(c => c.id === sourceCustomerId)?.currency), season: (existing || previous)?.season || seedProduct?.season || seedDev?.values.season || '', validUntil: existing?.validUntil || (previous ? '' : defaultQuoteValidUntil(marketBusinessDate(businessNow()))), deliveryTerms: (existing || previous)?.deliveryTerms || quoteTermDefaults(w.state, w.market.quotations, sourceCustomerId || '').deliveryTerms, paymentTerms: (existing || previous)?.paymentTerms || quoteTermDefaults(w.state, w.market.quotations, sourceCustomerId || '').paymentTerms, fxRate: (existing || previous)?.fxRate || '', note: existing?.note || (previous ? `基于 ${previous.code}${counter ? ` 客户还价（${counter.input.receivedOn}）` : ''} 调整：` : '') }), [lines, setLines] = React.useState<QuoteDraftLine[]>((existing ? existing.lines : previous ? quotationPendingLines(previous) : undefined)?.map(({ id, amount, conversion, skipped, costMasked, ...line }) => { const c = counter?.input.lines.find(x => x.lineId === id); const lineMasked = Boolean(costMasked); const base: QuoteDraftLine = { ...(canReadQuotationCost && !lineMasked ? line : { ...line, cost: '' }), ...(existing ? { id, ...(lineMasked ? { costMasked: true } : {}) } : {}) }; return c ? { ...base, ...(c.price ? { price: c.price } : {}), ...(c.quantity ? { qty: c.quantity } : {}) } : base; }) || [seedProduct ? { ...blankLine(), ...quotationProductFields(seedProduct, header.currency, canReadQuotationCost) } : seedVersion && seedDev ? { ...blankLine(), ...quotationVersionFields(seedDev, seedVersion) } : blankLine()]);
  const lineKeys = useStableKeys(lines.length);
  const op = useMarketOperation();
  const canWrite = w.session.hasPermission('quotations:write');
  const canWriteRef = React.useRef(canWrite);
  canWriteRef.current = canWrite;
  const editorScopeKey = `${w.session.sessionKey || ''}\0${w.session.user?.id || ''}\0${w.workspace?.id || ''}`;
  const activeScopeRef = React.useRef(editorScopeKey);
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  React.useLayoutEffect(() => {
    if (activeScopeRef.current !== editorScopeKey) {
      activeScopeRef.current = editorScopeKey;
      scopeEpochRef.current += 1;
    }
  }, [editorScopeKey]);
  const [currencyEdited, setCurrencyEdited] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);
  const hasPending = Boolean(w.pending || w.pendingCreate);
  const formLocked = op.busy || w.saving || hasPending || !canWrite;
  const unsaved = useUnsavedGuard({ dirty: canWrite && !hasPending && dirty });
  React.useEffect(() => {
    if (!canWrite && !op.busy && !w.saving) {
      unsaved.release();
      setDirty(false);
    }
  }, [canWrite, op.busy, w.saving, unsaved]);
  const allActiveCustomers = activeCustomers(w.state, header.customerId);
  const boundCustomerId = (existing || previous)?.customerId || '';
  const quoteCustomers = allActiveCustomers.filter(c => (canReadCustomers ? (!writableCustomerIds || writableCustomerIds.has(c.id)) : false) || (!!boundCustomerId && c.id === boundCustomerId));
  const noManageableCustomers = !existing && !previous && quoteCustomers.length === 0;
  const scopedNoCustomers = noManageableCustomers && !!manageableCustomers && allActiveCustomers.length > 0;
  const canCreateCustomer = w.session.hasPermission('relations:write') && (w.session.canAccessView ? w.session.canAccessView(AppView.CRM) : true);
  const update = (key: keyof typeof header, value: string) => {
    setDirty(true);
    if (key === 'currency') {
      setCurrencyEdited(true);
      setLines(old => old.map(line => {
        if (!canReadQuotationCost) return { ...line, cost: '', costMasked: undefined };
        const product = w.market.products.find(p => p.id === line.productId);
        return { ...line, costMasked: undefined, cost: product?.costMasked ? '' : (quotationProductCost(product, value, line.unit) ?? '') };
      }));
    }
    setHeader(h => {
      const nextCurrency = key === 'customerId' && !existing && !currencyEdited && !lines.some(line => line.productId || line.sourceVersionId || line.price !== '0') ? preferredMarketCurrency(w.state, w.state?.customers.find(c => c.id === value)?.currency) : undefined;
      const currencyChanged = (key === 'currency' && value !== h.currency) || (nextCurrency !== undefined && nextCurrency !== h.currency);
      const nextHeader = {
        ...h, [key]: value, ...(currencyChanged ? { fxRate: '' } : {}),
        ...(key === 'customerId' && !existing && !previous ? (() => { const was = quoteTermDefaults(w.state, w.market.quotations, h.customerId), next = quoteTermDefaults(w.state, w.market.quotations, value); return { ...(h.deliveryTerms === was.deliveryTerms ? { deliveryTerms: next.deliveryTerms } : {}), ...(h.paymentTerms === was.paymentTerms ? { paymentTerms: next.paymentTerms } : {}) }; })() : {}),
        ...(nextCurrency !== undefined ? { currency: nextCurrency } : {}),
      };
      return key === 'customerId'
        ? { ...nextHeader, ...customerTerms(nextHeader, w.state?.customers.find(c => c.id === value)) }
        : nextHeader;
    });
  };
  const patch = (i: number, changes: Partial<QuoteDraftLine>) => { setDirty(true); setLines(old => old.map((l, j) => i !== j ? l : { ...l, ...changes, ...(changes.unit !== undefined && changes.unit !== l.unit ? { costMasked: undefined, cost: (() => { if (!canReadQuotationCost) return ''; const p = w.market.products.find(p => p.id === (changes.productId ?? l.productId)); return p?.costMasked ? '' : (quotationProductCost(p, header.currency, changes.unit) ?? ''); })() } : {}) })); };
  const stepRef = useEditorStepFocus(step), stepName = step === 0 ? '商业条件' : step === 1 ? '报价条目' : '核对保存';
  // Keep the editor's source fixed while workspace synchronization preserves its local input.
  const source = React.useRef(existing || previous ? { id: (existing || previous)!.id, fingerprint: stableJson(existing || previous) } : null);
  const archiveCost = (line: QuoteDraftLine) => { if (!canReadQuotationCost) return null; const p = w.market.products.find(p => p.id === line.productId); return p?.costMasked ? null : quotationProductCost(p, header.currency, line.unit); };
  // 客户专属开发案（含由它建立的产品档案）只列给该客户，同时排除已取消开发案；与服务端 validateSource / quoteSourceCustomerProblem 同一口径。
  const devNotCancelled = (devId?: string) => { const d = devId ? w.state?.devs.find(x => x.id === devId) : undefined; return d?.closure?.kind !== 'cancelled'; };
  const fitsCustomer = (devId?: string) => { const d = devId ? w.state?.devs.find(x => x.id === devId) : undefined; return !d?.customerId || !header.customerId || d.customerId === header.customerId; };
  const sourceOptions = [{ value: '', label: '选择产品或准确开发版本' }, ...w.market.products.filter(p => p.status === 'active' && devNotCancelled(p.sourceDevId) && fitsCustomer(p.sourceDevId)).map(p => ({ value: 'p:' + p.id, label: p.sku + ' · ' + maskQuoteText(p.name), preserveLabel: true })), ...(w.state?.versions || []).filter(v => { const d = w.state?.devs.find(x => x.id === v.devId); return !!d && d.closure?.kind !== 'cancelled' && fitsCustomer(v.devId); }).map(v => ({ value: 'v:' + v.id, label: `${w.state?.devs.find(d => d.id === v.devId)?.code} / ${v.label}${canReadSuppliers && v.factory && v.factory !== '已隐藏' ? ` / ${maskQuoteText(v.factory)}` : ''}`, preserveLabel: true }))];
  const choose = (i: number, value: string) => {
    const [kind, id] = value.split(':');
    if (kind === 'p') {
      const p = w.market.products.find(p => p.id === id);
      if (p) {
        const fields = quotationProductFields(p, header.currency, canReadQuotationCost);
        patch(i, {
          ...fields,
          name: maskQuoteText(fields.name),
          style: maskQuoteText(fields.style),
          specification: maskQuoteText(fields.specification),
          id: undefined,
          costMasked: undefined,
        });
      }
    } else {
      const v = w.state?.versions.find(v => v.id === id), d = w.state?.devs.find(d => d.id === v?.devId);
      if (v && d) {
        const fields = quotationVersionFields(d, v, lines[i]?.unit);
        patch(i, {
          ...fields,
          name: maskQuoteText(fields.name),
          style: maskQuoteText(fields.style),
          specification: maskQuoteText(fields.specification),
          id: undefined,
          costMasked: undefined,
        });
      }
    }
  };
  const familyOf = (l: QuoteDraftLine) => w.state ? quoteLineFamily(w.state, w.market, l) : undefined;
  const unitIssue = (l: QuoteDraftLine) => { const family = familyOf(l), units = quoteUnitOptions(family); if (!l.unit.trim()) return units ? `请从 ${units.join(' / ')} 中选择` : '请填写计价单位'; return units && !units.includes(l.unit) ? `原单位“${l.unit}”不适用于${QUOTE_FAMILY_LABEL[family!]}，请从 ${units.join(' / ')} 中选择` : ''; };
  const moqHint = (l: QuoteDraftLine) => { const r = quoteMoqStatus(familyOf(l), l); return r.state === 'below' || r.state === 'unitMismatch' ? r.text : ''; };
  const amount = (l: QuoteDraftLine) => { try { return marketLineAmount(l.qty, l.price); } catch { return '—'; } };
  const total = () => { try { return marketSum(lines.map(l => marketLineAmount(l.qty, l.price))); } catch { return '—'; } };
  const customerChanged = !existing || existing.customerId !== header.customerId;
  const customerArchived = Boolean(customerChanged && w.state && header.customerId && (w.state.market?.relations || []).some(r => r.customerId === header.customerId && r.status === 'archived'));
  const held = customerChanged && w.state && header.customerId
    ? (customerArchived ? '客户已停用，请先恢复客户档案' : relationHoldReason(w.state, { customerId: header.customerId }) ? '客户往来已冻结' : '')
    : '';
  const validateManualLineCosts = () => {
    if (!canReadQuotationCost) return;
    lines.forEach((l, idx) => {
      if (l.costMasked || archiveCost(l) !== null) return;
      const raw = l.cost.trim();
      if (!raw) return;
      if (!/^\d{1,12}(?:\.\d{1,4})?$/.test(raw) || !Number.isFinite(Number(raw)) || Number(raw) < 0) {
        throw new Error(`第 ${idx + 1} 个条目成本依据单价须为非负有效数字（最多四位小数）`);
      }
    });
  };
  const validate = () => {
    if (held) throw new Error(held);
    if (step === 0 && (!header.customerId || !header.validUntil || !splitIncoterm(header.deliveryTerms).code || !header.paymentTerms.trim())) throw new Error('请填写客户、有效期、贸易术语与付款条件');
    if (step === 0 && !isCalendarDay(header.validUntil.trim())) throw new Error('有效期须为有效日期（YYYY-MM-DD）');
    if (step === 0 && header.currency.trim().toUpperCase() !== 'CNY' && header.fxRate.trim() && (!/^\d{1,6}(\.\d{1,6})?$/.test(header.fxRate.trim()) || !(Number(header.fxRate) > 0))) throw new Error('报价汇率须为正数，最多 6 位小数');
    if (step === 1) {
      if (!lines.length || lines.some(l => (!l.productId && !l.sourceVersionId) || !l.name.trim() || !l.style.trim())) throw new Error('每个条目须有准确来源、品名和款号');
      const badUnit = lines.findIndex(l => !!unitIssue(l));
      if (badUnit >= 0) throw new Error(`第 ${badUnit + 1} 个条目计价单位：${unitIssue(lines[badUnit])}`);
      lines.forEach(l => marketLineAmount(l.qty, l.price));
      validateManualLineCosts();
    }
  };
  const validateAllSteps = () => {
    if (held) throw new Error(held);
    if (!header.customerId || !header.validUntil || !splitIncoterm(header.deliveryTerms).code || !header.paymentTerms.trim()) throw new Error('请填写客户、有效期、贸易术语与付款条件');
    if (!isCalendarDay(header.validUntil.trim())) throw new Error('有效期须为有效日期（YYYY-MM-DD）');
    if (header.currency.trim().toUpperCase() !== 'CNY' && header.fxRate.trim() && (!/^\d{1,6}(\.\d{1,6})?$/.test(header.fxRate.trim()) || !(Number(header.fxRate) > 0))) throw new Error('报价汇率须为正数，最多 6 位小数');
    if (!lines.length || lines.some(l => (!l.productId && !l.sourceVersionId) || !l.name.trim() || !l.style.trim())) throw new Error('每个条目须有准确来源、品名和款号');
    const badUnit = lines.findIndex(l => !!unitIssue(l));
    if (badUnit >= 0) throw new Error(`第 ${badUnit + 1} 个条目计价单位：${unitIssue(lines[badUnit])}`);
    lines.forEach(l => marketLineAmount(l.qty, l.price));
    validateManualLineCosts();
  };
  const saveQuotation = async () => {
    const liveW = liveWRef.current;
    if (!canWriteRef.current || !liveW.session.hasPermission('quotations:write')) throw new Error('当前账号没有编辑报价的权限');
    validateAllSteps();
    const liveState = liveW.state;
    const liveCanReadCustomers = liveW.session.hasPermission('relations:read');
    const liveCanReadSuppliers = liveW.session.hasPermission('suppliers:read');
    const liveHidden = collectHiddenTextTokens(liveState, { canReadCustomers: liveCanReadCustomers, canReadSuppliers: liveCanReadSuppliers }, hiddenSideContactData(liveState, liveCanReadCustomers, liveCanReadSuppliers).hiddenTerms);
    const baseQuote = existing || previous;
    if (baseQuote) {
      const liveBase = liveW.market.quotations.find(q => q.id === baseQuote.id) ?? baseQuote;
      if (quotationRecordHasHidden(liveBase, liveHidden)) {
        throw new Error('当前账号无权查看该报价包含的保密信息，暂不可编辑或新建版本');
      }
    }
    if (liveState && header.customerId && (!existing || existing.customerId !== header.customerId)) {
      if ((liveState.market?.relations || []).some(r => r.customerId === header.customerId && r.status === 'archived')) {
        throw new Error('客户已停用，请先恢复客户档案');
      }
      const liveHold = relationHoldReason(liveState, { customerId: header.customerId }, !liveCanReadCustomers);
      if (liveHold) throw new Error(liveHold);
    }
    if (liveState) {
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (l.productId) {
          const liveProd = (liveState.market?.products || []).find(p => p.id === l.productId);
          if (!liveProd || liveProd.status !== 'active') throw new Error(`第 ${i + 1} 个条目所选产品已归档或不可用，请重新选择`);
          if (liveProd.sourceDevId) {
            const liveDev = (liveState.devs || []).find(d => d.id === liveProd.sourceDevId);
            if (liveDev?.closure?.kind === 'cancelled') throw new Error(`第 ${i + 1} 个条目关联开发案已取消，请重新选择`);
            if (liveDev?.customerId && header.customerId && liveDev.customerId !== header.customerId) {
              throw new Error(`第 ${i + 1} 个条目来源产品为其他客户专属开发，不能用于当前客户`);
            }
          }
        } else if (l.sourceVersionId) {
          const liveVer = (liveState.versions || []).find(v => v.id === l.sourceVersionId);
          const liveDev = liveVer ? (liveState.devs || []).find(d => d.id === liveVer.devId) : undefined;
          if (!liveVer || !liveDev || liveDev.closure?.kind === 'cancelled') {
            throw new Error(`第 ${i + 1} 个条目所选开发版本已取消或不可用，请重新选择`);
          }
          if (liveDev.customerId && header.customerId && liveDev.customerId !== header.customerId) {
            throw new Error(`第 ${i + 1} 个条目所选开发版本属于其他客户，不能用于当前客户`);
          }
        }
      }
    }
    const boundScope = activeScopeRef.current;
    const boundEpoch = scopeEpochRef.current;
    // Validate and submit against one rendered workspace snapshot, even if run() has synced again.
    const liveGetterRev = validQuoteRevision((liveW as { getLiveRevision?: () => number | undefined }).getLiveRevision?.());
    const propRev = validQuoteRevision(liveW.workspace?.revision);
    const expectedRevision = liveGetterRev !== undefined && propRev !== undefined ? Math.max(liveGetterRev, propRev) : (liveGetterRev ?? propRev);
    if (source.current) {
      const current = liveW.market.quotations.find(q => q.id === source.current!.id);
      if (!current || stableJson(current) !== source.current.fingerprint) throw new Error('报价已更新，请重新打开后核对');
    }
    const result = await liveW.command({ type: 'market.quotation.save', payload: { id: existing?.id, input: { ...header, lines: lines.map(({ id: lineId, costMasked, ...line }) => ({ ...line, ...(existing && lineId ? { id: lineId } : {}), cost: !canReadQuotationCost || costMasked ? '' : (archiveCost(line) ?? line.cost) })), fileIds: existing?.fileIds || [], ...(previous ? { previousId: previous.id } : {}) } } }, source.current && liveW.workspace ? { expectedRevision } : undefined);
    if (!mountedRef.current || activeScopeRef.current !== boundScope || scopeEpochRef.current !== boundEpoch) return;
    unsaved.release(); setDirty(false);
    const savedId = String(result.result.id);
    if (onSaved) onSaved(savedId);
    else { onClose(); w.go('quotations', savedId); }
  };
  const activeFabricPresets = w.market.products
    .filter(p => p.status === 'active' && p.category === 'fabric' && devNotCancelled(p.sourceDevId) && fitsCustomer(p.sourceDevId) && !quoteTextHasHidden(p.name, hiddenQuoteNames))
    .slice(0, 8)
    .map(p => ({ value: p.name, label: p.name }));
  return <MistPage><BackLink onClick={() => { if (!op.busy && !w.saving) unsaved.guard(onClose); }}>{uiText(backLabel)}</BackLink><PageHeader title={existing ? <span>{uiText('编辑报价')} {existing.code}</span> : previous ? <span>{ui`新建版本 V${(previous.revision || 1) + 1} · ${previous.code.replace(/-V\d+$/, '')}`}</span> : uiText('新建报价')} />{op.error && <FailureNotice title={"报价未保存"} detail={op.error} />}{noManageableCustomers && <Banner tone="warn" title={uiText(scopedNoCustomers ? '当前账号暂无可报价的管辖客户' : '当前暂无可报价的客户')} actions={canCreateCustomer ? <Button size="sm" onClick={() => unsaved.guard(() => w.go('crm'))}>{uiText('去建立客户')}</Button> : undefined}>{!canCreateCustomer ? uiText('请业务负责人先建立客户档案') : undefined}</Banner>}<div ref={stepRef} className="mist-wizard mist-quote-wizard" role="group" aria-label={uiText(stepName)} tabIndex={-1}><VerticalSteps current={String(step)} onSelect={id => { if (!formLocked && Number(id) <= step) setStep(Number(id)); }} steps={[{ id: '0', label: '商业条件' }, { id: '1', label: '报价条目' }, { id: '2', label: '核对保存' }]} /><Card><fieldset className="mist-form-lock" disabled={formLocked}>{step === 0 ? <FormSection title={uiText("客户与商业条件")}><FormGrid><Field label={uiText("客户")} required error={held ? uiText(held) : undefined}><Select aria-label={uiText("客户")} placeholder={uiText('选择客户')} options={quoteCustomers.map(c => ({ value: c.id, label: displayCustomer(c.name), preserveLabel: true }))} value={header.customerId} disabled={formLocked || !canReadCustomers || !!previous || !!existing?.previousId || noManageableCustomers} onChange={e => update('customerId', e.target.value)} /></Field><Field label={uiText("币种")} required><Select aria-label={uiText("币种")} disabled={formLocked} value={header.currency} options={withCurrent(CURRENCIES, header.currency)} onChange={e => update('currency', e.target.value)} /></Field><Field label={uiText("季节")}><OptionInput ariaLabel="季节" disabled={formLocked} options={seasonOptions(Number(businessDate(businessNow()).slice(0, 4)), w.market.seasons)} value={header.season} onChange={v => update('season', v)} /></Field><Field label={uiText("有效期")} required><TextInput aria-label={uiText("有效期")} disabled={formLocked} type="date" value={header.validUntil} onChange={e => update('validUntil', e.target.value)} /></Field><Field label={uiText("贸易术语")} required group><IncotermPlaceInput value={header.deliveryTerms} onChange={v => update('deliveryTerms', v)} /></Field><Field label={uiText("付款条件")} required><OptionInput ariaLabel="付款条件" disabled={formLocked} options={CUSTOMER_PAYMENT_TERMS} value={header.paymentTerms} onChange={v => update('paymentTerms', v)} /></Field>{header.currency.trim().toUpperCase() !== 'CNY' && <Field label={ui`汇率（CNY / ${header.currency.trim().toUpperCase()}）`}><TextInput aria-label={uiText("报价汇率")} disabled={formLocked} inputMode="decimal" placeholder={uiText("例如 7.10")} value={header.fxRate} onChange={e => update('fxRate', e.target.value)} /></Field>}<Field label={uiText("报价备注")} full><TextArea aria-label={uiText("报价备注")} disabled={formLocked} value={header.note} onChange={e => update('note', e.target.value)} /></Field></FormGrid></FormSection> : step === 1 ? <><CardHeader title={uiText("报价条目")} tools={<Button disabled={formLocked} onClick={() => { setLines(ls => [...ls, blankLine()]); setDirty(true); }}>{uiText("增加条目")}</Button>} />{sourceOptions.length === 1 && <Banner tone="warn" title={uiText('还没有可报价的产品或开发版本')} actions={<>{w.session.canAccessView(AppView.Products) && <Button size="sm" onClick={() => unsaved.guard(() => w.go('products'))}>{uiText('建立产品档案')}</Button>}{w.session.canAccessView(AppView.Development) && <Button size="sm" onClick={() => unsaved.guard(() => w.go('development'))}>{uiText('新建开发')}</Button>}</>} />}{lines.map((l, i) => <FormSection key={lineKeys.keys[i]} title={ui`第 ${i + 1} 个条目`}><FormGrid><Field label={uiText("产品或版本来源")} full required><Select aria-label={ui`条目${i + 1}来源`} disabled={formLocked} value={l.productId ? 'p:' + l.productId : l.sourceVersionId ? 'v:' + l.sourceVersionId : ''} options={sourceOptions} onChange={e => choose(i, e.target.value)} /></Field><Field label={uiText("品名")} required><TextInput aria-label={ui`条目${i + 1}品名`} disabled={formLocked} value={l.name} onChange={e => patch(i, { name: e.target.value })} /></Field><Field label={uiText("款号")} required><TextInput aria-label={ui`条目${i + 1}款号`} disabled={formLocked} value={l.style} onChange={e => patch(i, { style: e.target.value })} /></Field><Field label={uiText("数量")} required hint={uiText(moqHint(l) || undefined)}><TextInput aria-label={ui`条目${i + 1}数量`} disabled={formLocked} inputMode="decimal" value={l.qty} onChange={e => patch(i, { qty: e.target.value })} /></Field>{(() => { const family = familyOf(l), units = quoteUnitOptions(family), issue = l.unit ? unitIssue(l) : ''; return <Field label={uiText("单位")} required error={issue || undefined}>{units ? <Select aria-label={ui`条目${i + 1}单位`} disabled={formLocked} placeholder={uiText("请选择单位")} options={[...units]} value={units.includes(l.unit) ? l.unit : ''} onChange={e => patch(i, { unit: e.target.value })} /> : <TextInput aria-label={ui`条目${i + 1}单位`} disabled={formLocked} value={l.unit} onChange={e => patch(i, { unit: e.target.value })} />}</Field>; })()}<Field label={uiText("单价")} required><TextInput aria-label={ui`条目${i + 1}单价`} disabled={formLocked} inputMode="decimal" value={l.price} onChange={e => patch(i, { price: e.target.value })} /></Field>{canReadQuotationCost && <Field label={uiText("成本依据单价")}>{l.costMasked ? <TextInput aria-label={ui`条目${i + 1}成本`} disabled={formLocked} readOnly value={uiText('已隐藏')} /> : <TextInput aria-label={ui`条目${i + 1}成本`} disabled={formLocked} inputMode="decimal" readOnly={archiveCost(l) !== null} value={archiveCost(l) ?? l.cost} onChange={e => patch(i, { cost: e.target.value })} />}</Field>}<Field label={uiText("规格")} full><TextArea aria-label={ui`条目${i + 1}规格`} disabled={formLocked} value={l.specification} onChange={e => patch(i, { specification: e.target.value })} /></Field>{(() => { const family = familyOf(l), units = quoteUnitOptions(family); if (!family || !units) return null; const sp = l.specs || {}, set = (k: keyof QuoteLineSpecs, v: string) => patch(i, { specs: { ...sp, [k]: v } }); const moq = QUOTE_MOQ_LABEL[family]; return <>{QUOTE_SPEC_FIELDS[family].map(f => <Field key={f.key} full={f.key === 'composition'} label={uiText(f.unit ? `${f.label}（${f.unit}）` : f.label)}>{f.key === 'composition' ? <CompositionInput ariaLabel={ui`条目${i + 1}${uiText(f.label)}`} value={sp.composition || ''} onChange={v => set('composition', v)} /> : f.key === 'sizeRange' ? <SizeRangeInput ariaLabel={ui`条目${i + 1}${uiText(f.label)}`} placeholder="未填写" value={sp.sizeRange || ''} onChange={v => set('sizeRange', v)} /> : f.key === 'weight' ? <PresetTextInput ariaLabel={ui`条目${i + 1}${uiText(f.label)}`} presets={FABRIC_WEIGHT_PRESETS} suffix={f.unit} inputMode="decimal" placeholder="未填写" value={sp.weight || ''} onChange={v => set('weight', v)} /> : f.key === 'width' ? <PresetTextInput ariaLabel={ui`条目${i + 1}${uiText(f.label)}`} presets={FABRIC_WIDTH_PRESETS} suffix={f.unit} inputMode="decimal" placeholder="未填写" value={sp.width || ''} onChange={v => set('width', v)} /> : f.key === 'mainFabric' && activeFabricPresets.length ? <PresetTextInput ariaLabel={ui`条目${i + 1}${uiText(f.label)}`} presets={activeFabricPresets} placeholder="未填写" value={sp.mainFabric || ''} onChange={v => set('mainFabric', v)} /> : <TextInput aria-label={ui`条目${i + 1}${uiText(f.label)}`} disabled={formLocked} inputMode={f.unit ? 'decimal' : undefined} placeholder={uiText("未填写")} value={sp[f.key] || ''} onChange={e => set(f.key, e.target.value)} />}</Field>)}<Field label={ui`${moq} 数量`} ><TextInput aria-label={ui`条目${i + 1}${moq}数量`} disabled={formLocked} inputMode="decimal" placeholder={uiText("未填写")} value={sp.moqQty || ''} onChange={e => set('moqQty', e.target.value)} /></Field><Field label={ui`${moq} 单位`}><Select aria-label={ui`条目${i + 1}${moq}单位`} disabled={formLocked} placeholder={uiText("请选择单位")} options={[...units]} value={sp.moqUnit && units.includes(sp.moqUnit) ? sp.moqUnit : ''} onChange={e => set('moqUnit', e.target.value)} /></Field></>; })()}</FormGrid><CardFooter><span>{uiText("条目金额 ")}{header.currency} {formatDisplayAmount(amount(l))}</span><Button disabled={formLocked || lines.length === 1} onClick={() => { lineKeys.removeAt(i); setLines(ls => ls.filter((_, j) => j !== i)); setDirty(true); }}>{uiText("移除此条目")}</Button></CardFooter></FormSection>)}</> : <><CardHeader title={uiText("核对报价")} /><CardBody><KeyValue items={[{ label: '客户', value: header.customerId ? (canReadCustomers ? (w.state?.customers.find(c => c.id === header.customerId)?.name || uiText('未选择')) : uiText('已隐藏')) : uiText('未选择') }, { label: '有效期', value: header.validUntil }, { label: '贸易术语 / 付款条件', value: header.deliveryTerms + ' / ' + header.paymentTerms }, ...(header.currency.trim().toUpperCase() !== 'CNY' ? [{ label: '报价汇率', value: header.fxRate.trim() ? `1 ${header.currency.trim().toUpperCase()} = ${header.fxRate.trim()} CNY` : uiText('未填写') }] : []), { label: '条目数', value: lines.length }, { label: '报价总额', value: header.currency + ' ' + formatDisplayAmount(total()) }]} /></CardBody><DataTable ariaLabel={uiText("待保存报价条目")} rowKey={l => l.id} rows={lines.map((l, i) => ({ ...l, id: lineKeys.keys[i] }))} columns={[{ key: 'name', header: '品名', width: '1fr', render: l => <span>{l.name}</span> }, { key: 'qty', header: '数量', width: '90px', render: l => `${l.qty}${uiUnit(l.unit) ? ' ' + uiUnit(l.unit) : ''}` }, { key: 'moq', header: 'MOQ', width: '110px', render: l => { const r = quoteMoqStatus(familyOf(l), l); return r.state === 'below' ? <Pill tone="warn">{uiText("低于 MOQ")}</Pill> : l.specs?.moqQty ? `${l.specs.moqQty}${l.specs.moqUnit ? ' ' + uiUnit(l.specs.moqUnit) : ''}` : uiText('未填写'); } }, { key: 'price', header: '单价', width: '90px', render: l => l.price }, { key: 'amount', header: '金额', width: '100px', render: l => formatDisplayAmount(amount(l)) }]} /></>}</fieldset>
    <FormFooter><span className="mist-note">{locale === 'en-US' ? `Step ${step + 1} / 3` : `第 ${step + 1} / 3 步`}</span><span className="mist-spacer" />{step > 0 && <Button disabled={formLocked} onClick={() => setStep(s => s - 1)}>{uiText("上一步")}</Button>}{step < 2 ? <Button variant="primary" data-ai-guide="quotation-editor.next" data-ai-guide-label={uiText("下一步")} disabled={formLocked || !!held || noManageableCustomers} onClick={() => void op.execute(async () => { validate(); setStep(s => s + 1); })}>{uiText("下一步")}</Button> : <Button variant="primary" loading={op.busy} disabled={formLocked || !!held || noManageableCustomers} onClick={() => void op.execute(async () => { await saveQuotation(); })}>{uiText("保存报价草稿")}</Button>}</FormFooter></Card></div>{unsaved.dialog}</MistPage>;
}

type QuoteEditing = { mode: 'new' } | { mode: 'edit' | 'revise'; id: string };

export function QuotationPage() {
  const w = useMarket(), [editing, setEditing] = useRouteDraft<QuoteEditing | null>(null), canWrite = w.session.hasPermission('quotations:write');
  const wasDeepLinkOpenRef = React.useRef(false);
  const wasReviseOpenRef = React.useRef(false);
  React.useEffect(() => {
    if (!canWrite && !w.saving && editing) setEditing(null);
  }, [canWrite, w.saving, editing, setEditing]);
  const routeSection = w.route.section || '';
  const versionRef = parseVersionSection(routeSection);
  const originScope = `${w.session.user?.id || ''}:${w.workspace?.id || ''}`;
  const originStorageKey = quoteOriginStorageKey(w.session.user?.id, w.workspace?.id);
  const canUseCrmOrigin = !w.route.id && !!w.route.customerId && (routeSection === 'new-for-customer' || !!versionRef);
  const routeOriginKey = `${routeSection}\0${w.route.customerId || ''}`;
  const [matchedOriginKey, setMatchedOriginKey] = React.useState<string | null>(() =>
    canUseCrmOrigin && (hasMatchingHistoryQuoteOrigin(routeOriginKey, originScope) || readMatchingCrmOpportunityOrigin(originStorageKey, routeSection, w.route.customerId)) ? routeOriginKey : null,
  );
  React.useEffect(() => {
    if (canUseCrmOrigin && originStorageKey && readMatchingCrmOpportunityOrigin(originStorageKey, routeSection, w.route.customerId)) {
      attachHistoryQuoteOrigin(routeOriginKey, originScope);
      setMatchedOriginKey(routeOriginKey);
      try { sessionStorage.removeItem(originStorageKey); } catch { /* ignore */ }
    } else if (canUseCrmOrigin && hasMatchingHistoryQuoteOrigin(routeOriginKey, originScope)) {
      if (matchedOriginKey !== routeOriginKey) setMatchedOriginKey(routeOriginKey);
    } else if (matchedOriginKey) {
      setMatchedOriginKey(null);
    }
  }, [canUseCrmOrigin, originStorageKey, originScope, routeOriginKey, routeSection, w.route.customerId, matchedOriginKey]);
  const editorIdentity = `${w.session.sessionKey || ''}:${w.session.user?.id || ''}:${w.workspace?.id || ''}`;
  if (w.route.section?.startsWith('compare:')) return <QuotationHistoryPage key={`${editorIdentity}:${JSON.stringify(w.route)}`} />;
  if (w.route.section?.startsWith('feedback')) return <QuotationFeedbackPage key={`${editorIdentity}:${JSON.stringify(w.route)}`} />;
  if (w.route.section === 'cost-history' || w.route.section?.startsWith('costing:')) return <QuotationCostingPage key={`${editorIdentity}:${JSON.stringify(w.route)}`} />;
  const deepLinkCreate = !editing && !w.route.id && (routeSection.startsWith('product:') || !!versionRef || routeSection === 'new-for-customer');
  if (canWrite && deepLinkCreate) wasDeepLinkOpenRef.current = true;
  else if (!deepLinkCreate || (!canWrite && !w.saving)) wasDeepLinkOpenRef.current = false;
  if ((canWrite || (w.saving && wasDeepLinkOpenRef.current)) && deepLinkCreate) {
    const section = routeSection;
    const fromCrmOpportunity = canUseCrmOrigin && (
      !!versionRef?.explicitCrmOpportunity
      || matchedOriginKey === routeOriginKey
      || hasMatchingHistoryQuoteOrigin(routeOriginKey, originScope)
      || readMatchingCrmOpportunityOrigin(originStorageKey, section, w.route.customerId)
    );
    const canView = (view: AppView) => !w.session.canAccessView || w.session.canAccessView(view);
    const backToQuotes = () => w.go('quotations', undefined, w.route.customerId ? { customerId: w.route.customerId } : {});
    const deepLinkBack = (() => {
      if (fromCrmOpportunity && w.route.customerId && canView(AppView.CRM)) {
        return {
          label: '返回客户商机',
          goBack: () => w.go('crm', w.route.customerId, { customerId: w.route.customerId, section: 'opportunities' }),
        };
      }
      if (versionRef && canView(AppView.Development)) {
        const version = w.state?.versions.find(v => v.id === versionRef.versionId);
        return {
          label: '返回开发案',
          goBack: () => version
            ? w.go('development/detail', version.devId, { versionId: version.id, ...(w.route.customerId ? { customerId: w.route.customerId } : {}) })
            : w.go('development'),
        };
      }
      if (section.startsWith('product:') && canView(AppView.Products)) {
        const productId = section.slice('product:'.length);
        return {
          label: '返回产品档案',
          goBack: () => productId ? w.go('products', productId, { detail: 'full' }) : w.go('products'),
        };
      }
      if (section === 'new-for-customer' && w.route.customerId && canView(AppView.CRM)) {
        return {
          label: '返回客户档案',
          goBack: () => w.go('crm', w.route.customerId, { customerId: w.route.customerId }),
        };
      }
      return {
        label: '返回报价',
        goBack: backToQuotes,
      };
    })();
    if (!w.state) return <MistPage><BackLink onClick={deepLinkBack.goBack}>{uiText(deepLinkBack.label)}</BackLink><PageHeader title={uiText("新建报价")} />{w.error && <FailureNotice title="读取失败" detail={w.error} retry={w.refresh ? () => void w.refresh() : undefined} retryLabel="重试读取" />}<EmptyState title={uiText(w.loading ? '正在读取报价资料' : '报价资料未读取')} action={<Button onClick={deepLinkBack.goBack}>{uiText(deepLinkBack.label)}</Button>} /></MistPage>;
    return <QuotationEditor key={`${editorIdentity}:${w.route.section}:${w.route.customerId || ''}`} backLabel={deepLinkBack.label} onClose={deepLinkBack.goBack} onSaved={id => w.go('quotations', id)} />;
  }
  const reviseFromRoute = !editing && !!w.route.id && !!w.route.section?.startsWith('revise-from:');
  if (canWrite && reviseFromRoute) wasReviseOpenRef.current = true;
  else if (!reviseFromRoute || (!canWrite && !w.saving)) wasReviseOpenRef.current = false;
  if (w.state && (canWrite || (w.saving && wasReviseOpenRef.current)) && reviseFromRoute) { const source = w.market.quotations.find(q => q.id === w.route.id), feedback = source?.feedback?.find(f => f.id === w.route.section!.slice('revise-from:'.length)); if (source && !isQuotationWriteOutOfScope(source, w.state, w.workspace?.access, w.session.user?.id || '')) return <QuotationEditor key={`${editorIdentity}:${w.route.id}:${w.route.section}`} previous={source} counter={feedback} onClose={() => w.go('quotations', source.id, { detail: 'full' })} onSaved={id => w.go('quotations', id)} />; }
  const target = editing && editing.mode !== 'new' ? w.market.quotations.find(q => q.id === editing.id) : undefined;
  if (w.state && (canWrite || w.saving) && editing && (editing.mode === 'new' || target)) return <QuotationEditor key={`${editorIdentity}:${editing.mode}:${target?.id || ''}`} existing={editing.mode === 'edit' ? target : undefined} previous={editing.mode === 'revise' ? target : undefined} onClose={() => setEditing(null)} />;
  return <QuotationWorkbench onCreate={() => setEditing({ mode: 'new' })} onEdit={q => setEditing({ mode: 'edit', id: q.id })} onRevise={q => setEditing({ mode: 'revise', id: q.id })} attachments={(q, locked) => <MarketAttachments kind="quotation" row={q} locked={locked} bare />} history={id => <MarketHistory id={id} bare />} />;
}
