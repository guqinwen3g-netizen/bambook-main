/**
 * 后端 AI 今日简报（按 公司 × 员工 × 北京业务日 × 权限作用域 缓存）：
 * - 单一事实源同时服务首页「今日简报」、悬浮小竹欢迎语与完整版小竹空对话页；
 * - 首访先 0ms 返回确定性规则要点，同时后台静默异步生成一份当日 AI 简报并缓存一整天；
 * - 复用 mistCommandReceipt 独立命名空间，不改业务状态、不递增工作区 revision、不发通知弹窗。
 */
import { createHash, randomUUID } from 'node:crypto';
import { createLlmCompleter, type LlmCompletionInput } from '../ai/llmProviders';
import { hasScope } from '../auth/permissionService';
import type { TokenPayload } from '../auth/service';
import { extractSingleJsonObject } from '../shared/jsonExtract';
import { mistBusinessDate, shiftCalendarDay } from '../shared/mistBusinessClock';
import { isRecognizedMistInvoice } from '../shared/mistWorkspacePure';
import { mistCommandPermission, type MistState, type MistWorkspaceEnvelope } from '../shared/mistWorkspace';
import type { MistDataScope } from '../shared/mistDataScope';
import { emailAccountAccessible, emailVisibleScope } from '../shared/mistEmail';
import { canReadFabricCost, canReadProcurementPrice, canReadSupplierBank, canReadTarget, collectCompanyBankMaskHints, collectPureCustomerRelationIds, collectPureSupplierRelationIds, collectSupplierBankMaskHints, filterSupplierBankHintsForHuman, isAgentPrincipalLike, isPureCustomerRisk, isPureSupplierRisk, maskExplicitFabricCostText, maskExplicitProcurementPriceText, maskExplicitQuotationCostText, maskExplicitSwiftLabels, maskExplicitTaxBaseText, maskInternalSupplyMarkupText, maskKnownBankHintsOnly, maskLabeledBankAccounts, maskQuotationProfitText, maskSharedMailProseForActor, maskSupplierBankSummary, maskTaxBaseText } from './access';
import { isAgentActor } from './agentDelegation';
import { readableCommand } from './agentAuditRead';
import { getMistAssistantStatus, resolveAssistantRoleFromActor, type MistAssistantDependencies, type MistAssistantRole } from './assistant';
import { redactCredentials } from './redactCredentials';
import { buildXiaozhuIdentityPrompt, resolveActorRoleLabels } from './xiaozhuPersona';

export const DAILY_BRIEF_PREFIX = 'mist-revision:daily-brief:';
export const DAILY_BRIEF_HASH = 'mist-daily-brief:v1';
export const DAILY_BRIEF_FIELD = '__dailyBrief';
export const DAILY_BRIEF_REFRESH_COOLDOWN_MS = 15 * 60 * 1000;
export const DAILY_BRIEF_FAILURE_BACKOFF_MS = 60_000;
export const DAILY_BRIEF_AUTO_REFRESH_THROTTLE_MS = 60_000;
const DAILY_BRIEF_LLM_TIMEOUT_MS = 20_000;
export const DAILY_BRIEF_MAX_GLOBAL_IN_FLIGHT = 12;
export const DAILY_BRIEF_MAX_TENANT_IN_FLIGHT = 2;
const DAILY_BRIEF_TRACKED_KEY_LIMIT = 500;

export type DailyBriefLocale = 'zh-CN' | 'en-US';
export type DailyBriefTarget = { view: string; id?: string; section?: string };
export type DailyBriefItem = {
  strong: string;
  text: string;
  urgency?: 'high' | 'normal' | 'info';
  target?: DailyBriefTarget;
};
export type DailyBriefView = {
  date: string;
  locale: DailyBriefLocale;
  source: 'ai' | 'rule';
  headline: string;
  items: DailyBriefItem[];
  followUp?: string;
  generatedAt: string;
  cooldownUntil?: string;
};
export type DailyBriefResponse = {
  brief: DailyBriefView;
  generating: boolean;
  canRefresh: boolean;
  suggestionsEnabled: boolean;
};

type StoredDailyBriefRecord = {
  schemaVersion: 1;
  workspaceId: string;
  ownerId: string;
  date: string;
  locale: DailyBriefLocale;
  scopeHash: string;
  factsHash?: string;
  version: number;
  brief: DailyBriefView;
  lastRefreshAt?: number;
};

type FactEntry = {
  ref: string;
  category: string;
  urgency: 'high' | 'normal' | 'info';
  title: string;
  detail: string;
  target: DailyBriefTarget;
};

type DailyBriefFacts = {
  today: string;
  locale: DailyBriefLocale;
  workspaceName: string;
  userName: string;
  primaryRole: string;
  roleNames: string[];
  counts: {
    pendingApprovals: number;
    pendingPurchaseApprovals: number;
    pendingProposals: number;
    overdueProductions: number;
    dueSoonProductions: number;
    weekShipments: number;
    pendingLogisticsShipments: number;
    pendingCustoms: number;
    qcPending: number;
    openClaims: number;
    highRisks: number;
    openReceivables: number;
    overdueReceivables: number;
    unmatchedReceipts: number;
    pendingPayments: number;
    pendingExportRebates: number;
    expiringQuotes: number;
    unreadEmails: number;
    openTasks: number;
    overdueTasks: number;
    activeDevs: number;
    activeOrders: number;
  };
  facts: FactEntry[];
  whitelist: Map<string, DailyBriefTarget>;
  redactOutput?: (raw: string) => string;
};

const inFlightByKey = new Map<string, Promise<void>>();
const inFlightTenantByKey = new Map<string, string>();
const inFlightFactsHashByKey = new Map<string, string | undefined>();
const inFlightCountByTenant = new Map<string, number>();
const pendingFollowUpByKey = new Map<string, { work: () => Promise<void>; tenantKey: string; factsHash?: string }>();
const failureBackoffUntilByKey = new Map<string, number>();
const autoRefreshThrottleUntilByKey = new Map<string, number>();
let dailyBriefShuttingDown = false;

function setBoundedDeadline(map: Map<string, number>, key: string, until: number, now: number) {
  if (map.has(key)) map.delete(key);
  else if (map.size >= DAILY_BRIEF_TRACKED_KEY_LIMIT) {
    for (const [k, exp] of map) {
      if (exp <= now) map.delete(k);
    }
    if (map.size >= DAILY_BRIEF_TRACKED_KEY_LIMIT) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }
  map.set(key, until);
}

export function isDailyBriefInFailureBackoff(key: string, now = Date.now()): boolean {
  const until = failureBackoffUntilByKey.get(key);
  if (until === undefined) return false;
  if (until > now) return true;
  failureBackoffUntilByKey.delete(key);
  return false;
}

export function recordDailyBriefFailure(key: string, now = Date.now()): void {
  setBoundedDeadline(failureBackoffUntilByKey, key, now + DAILY_BRIEF_FAILURE_BACKOFF_MS, now);
}

export function clearDailyBriefFailure(key: string): void {
  failureBackoffUntilByKey.delete(key);
}

export function isDailyBriefAutoRefreshThrottled(key: string, now = Date.now()): boolean {
  const until = autoRefreshThrottleUntilByKey.get(key);
  if (until === undefined) return false;
  if (until > now) return true;
  autoRefreshThrottleUntilByKey.delete(key);
  return false;
}

export function markDailyBriefAutoRefreshThrottled(key: string, now = Date.now()): void {
  setBoundedDeadline(autoRefreshThrottleUntilByKey, key, now + DAILY_BRIEF_AUTO_REFRESH_THROTTLE_MS, now);
}

export function clearDailyBriefAutoRefreshThrottle(key: string): void {
  autoRefreshThrottleUntilByKey.delete(key);
}

export function resetDailyBriefProcessStateForTests(): void {
  pendingFollowUpByKey.clear();
  failureBackoffUntilByKey.clear();
  autoRefreshThrottleUntilByKey.clear();
}

export function normalizeDailyBriefLocale(raw: unknown): DailyBriefLocale {
  return typeof raw === 'string' && raw.trim().toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN';
}

export function dailyBriefRequestId(ownerId: string, date: string, locale: DailyBriefLocale): string {
  return DAILY_BRIEF_PREFIX + createHash('sha256').update(`${ownerId}:${date}:${locale}`).digest('hex').slice(0, 32);
}

export function computeDailyBriefScopeHash(
  actor: TokenPayload,
  locale: DailyBriefLocale,
  scope?: MistDataScope,
): string {
  const rawActorKind = (actor as { actorKind?: unknown }).actorKind;
  const actorKind = typeof rawActorKind === 'string' && rawActorKind ? rawActorKind : 'human';
  const payload = [
    actor.userId,
    actorKind,
    actor.companyId ?? '',
    [...(actor.roleIds ?? [])].sort(),
    [...(actor.roles ?? [])].sort(),
    [...(actor.permissions ?? [])].sort(),
    actor.permissionCeiling ? [...actor.permissionCeiling].sort() : null,
    [...(actor.departmentIds ?? [])].sort(),
    [...(actor.businessAttributes ?? [])].sort(),
    Boolean(actor.globalBusinessScope),
    Boolean(actor.isDepartmentHead),
    scope
      ? {
          actorId: scope.actorId ?? null,
          userIds: [...scope.userIds].sort(),
          teamIds: [...scope.teamIds].sort(),
          lines: scope.lines ? [...scope.lines].sort() : null,
        }
      : null,
    locale,
  ];
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
}

export function computeDailyBriefFactsHash(facts: DailyBriefFacts): string {
  const payload = {
    today: facts.today,
    locale: facts.locale,
    workspaceName: facts.workspaceName,
    userName: facts.userName,
    primaryRole: facts.primaryRole,
    roleNames: facts.roleNames,
    counts: facts.counts,
    facts: facts.facts.map(f => ({
      category: f.category,
      urgency: f.urgency,
      title: f.title,
      detail: f.detail,
      target: f.target,
    })),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
}

const DAILY_BRIEF_PRIMARY_ROLE_LABEL: Record<DailyBriefLocale, Record<MistAssistantRole, string>> = {
  'zh-CN': {
    sales: '业务员',
    sales_manager: '部门主管',
    qc: '质检 QC',
    logistics: '后勤单证',
    finance: '财务',
    admin: '管理员',
  },
  'en-US': {
    sales: 'Sales & Merchandising',
    sales_manager: 'Department Manager',
    qc: 'Quality Control (QC)',
    logistics: 'Logistics & Documentation',
    finance: 'Finance',
    admin: 'Administrator',
  },
};

const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanText(raw: unknown, maxLen: number): string {
  return redactCredentials(String(raw ?? ''))
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function safeDay(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? mistBusinessDate(new Date(parsed)) : '';
}

const ROLE_FACT_WEIGHTS: Record<MistAssistantRole, Readonly<Partial<Record<string, number>>>> = {
  sales: {
    production_overdue: 100,
    quotations: 95,
    orders: 90,
    tasks_overdue: 88,
    production_due_soon: 85,
    emails: 82,
    purchase_approvals: 78,
    approvals: 75,
    shipments: 72,
    development: 70,
    claims: 68,
    risks: 65,
    proposals: 60,
  },
  sales_manager: {
    approvals: 112,
    purchase_approvals: 110,
    risks: 100,
    production_overdue: 95,
    claims: 90,
    receivables_overdue: 85,
    tasks_overdue: 80,
    quotations: 75,
    production_due_soon: 70,
    orders: 65,
  },
  qc: {
    qc: 115,
    production_overdue: 100,
    production_due_soon: 92,
    claims: 88,
    tasks_overdue: 82,
    development: 78,
    risks: 72,
  },
  logistics: {
    shipments_pending_accept: 115,
    customs_pending: 110,
    shipments: 105,
    production_due_soon: 85,
    production_overdue: 80,
    tasks_overdue: 78,
    risks: 72,
    export_rebates_pending: 65,
  },
  finance: {
    receivables_overdue: 115,
    unmatched_receipts: 110,
    payments_pending: 105,
    export_rebates_pending: 100,
    approvals: 92,
    claims: 80,
    tasks_overdue: 75,
    risks: 70,
  },
  admin: {
    approvals: 112,
    purchase_approvals: 108,
    risks: 100,
    receivables_overdue: 95,
    production_overdue: 90,
    claims: 88,
    payments_pending: 85,
    tasks_overdue: 80,
    proposals: 75,
    unmatched_receipts: 72,
    customs_pending: 70,
  },
};

const URGENCY_BONUS: Record<FactEntry['urgency'], number> = {
  high: 20,
  normal: 10,
  info: 0,
};

export function buildDailyBriefFacts(
  workspace: MistWorkspaceEnvelope,
  actor: TokenPayload,
  today: string,
  locale: DailyBriefLocale,
  options?: {
    extraHiddenNames?: readonly string[];
    supplierBankHints?: { accountNos: string[]; swifts: string[] };
    companyBankHints?: { accountNos?: readonly string[]; swifts?: readonly string[] };
  },
): DailyBriefFacts {
  const state: MistState = workspace.state;
  const dueSoonLimit = shiftCalendarDay(today, 3);
  const weekEnd = shiftCalendarDay(today, 6);
  const quoteSoonLimit = shiftCalendarDay(today, 7);
  type CandidateFact = Omit<FactEntry, 'ref'> & { order: number };
  const candidates: CandidateFact[] = [];
  let candidateSeq = 0;

  const addFact = (
    category: string,
    urgency: 'high' | 'normal' | 'info',
    title: string,
    detail: string,
    target: DailyBriefTarget,
  ) => {
    candidates.push({
      order: ++candidateSeq,
      category,
      urgency,
      title: cleanText(title, 48),
      detail: cleanText(detail, 120),
      target,
    });
  };

  const canReadRelations = hasScope(actor, 'relations:read');
  const customerNameById = canReadRelations ? new Map((state.customers ?? []).map(c => [c.id, c.name])) : new Map<string, string>();

  const isActionableApproval = (
    requesterId: string | undefined,
    reviewerIds: readonly string[] | undefined,
    hasApprovePerm: boolean,
  ): boolean => {
    if (requesterId && requesterId === actor.userId) return false;
    const reviewers = Array.isArray(reviewerIds) ? reviewerIds.filter(Boolean) : [];
    if (reviewers.length > 0) return reviewers.includes(actor.userId);
    return hasApprovePerm;
  };
  // 仅用于遗留演示数据（无显式 reviewerIds）的简报紧急度提示，不做审批强制门禁（遵守口径 B1）
  const canApproveOrders = (() => {
    const ceiling = actor.permissionCeiling
      ? actor.permissionCeiling.map(p => String(p ?? '').trim().toLowerCase()).filter(Boolean)
      : null;
    const allowed = (p: string) => !ceiling || ceiling.includes('*') || ceiling.includes(p);
    return (actor.permissions ?? []).some(raw => {
      const p = String(raw ?? '').trim().toLowerCase();
      return Boolean(p) && allowed(p) && (p === '*' || p === 'orders:approve' || p.startsWith('orders:approve:'));
    });
  })();
  const canApproveQuotes = hasScope(actor, 'quotations:approve');
  const canApprovePurchases = hasScope(actor, 'procurement:approve');
  const canReadSuppliers = hasScope(actor, 'suppliers:read');
  const canReadOrders = hasScope(actor, 'orders:read');
  const canReadQuotations = hasScope(actor, 'quotations:read');
  const canReadProcurement = hasScope(actor, 'procurement:read');
  const canReadAiChat = hasScope(actor, 'ai:chat');
  const canReadProduction = hasScope(actor, 'production:read');
  const canReadShipments = hasScope(actor, 'shipments:read');
  const canReadCustoms = hasScope(actor, 'customs:read');
  const canReadQc = hasScope(actor, 'qc:read');
  const canReadProducts = hasScope(actor, 'products:read');
  const canReadAftersales = hasScope(actor, 'aftersales:read');
  const canReadRisk = hasScope(actor, 'risk:read');
  const canReadInvoices = hasScope(actor, 'invoices:read');
  const canReadVouchers = hasScope(actor, 'vouchers:read');
  const canReadTaxBase = hasScope(actor, 'sensitive:tax_base');
  const canReadTax = hasScope(actor, 'tax:read');
  const canReadEmails = hasScope(actor, 'emails:read');
  const canReadProfit = hasScope(actor, 'sensitive:profit');
  const canReadProcPrice = canReadProcurementPrice(actor);
  const canReadQuotationCost = hasScope(actor, 'pricing:read') || hasScope(actor, 'reports:admin') || hasScope(actor, 'quotations:approve') || hasScope(actor, 'sensitive:cost');
  const canReadFabCost = canReadFabricCost(actor);
  const isAgentBrief = isAgentPrincipalLike(actor);
  const canReadBank = canReadSupplierBank(actor) && !isAgentBrief;
  const briefCompanyHints = !canReadBank
    ? (options?.companyBankHints ?? collectCompanyBankMaskHints(state))
    : null;
  const briefCompanySwifts = !isAgentBrief ? (briefCompanyHints?.swifts ?? []) : [];
  const briefCompanyAccountNos = !isAgentBrief ? (briefCompanyHints?.accountNos ?? []) : [];
  const briefBankHints = !canReadBank
    ? (() => {
        const localSup = collectSupplierBankMaskHints(state);
        const rawSup = {
          accountNos: [...new Set([...(options?.supplierBankHints?.accountNos ?? []), ...localSup.accountNos])],
          swifts: [...new Set([...(options?.supplierBankHints?.swifts ?? []), ...localSup.swifts])],
        };
        if (isAgentBrief) {
          return {
            accountNos: [...new Set([...rawSup.accountNos, ...(briefCompanyHints?.accountNos ?? [])])],
            swifts: [...new Set([...rawSup.swifts, ...(briefCompanyHints?.swifts ?? [])])],
          };
        }
        return filterSupplierBankHintsForHuman(rawSup, briefCompanyHints);
      })()
    : null;
  const activeCustNameSet = new Set(
    canReadRelations
      ? (state.customers ?? []).map(c => (typeof c?.name === 'string' ? c.name.trim().toLowerCase() : '')).filter(Boolean)
      : [],
  );
  const hiddenBriefNames = [
    ...new Set([
      ...(!canReadRelations
        ? [
            ...(state.customers ?? []).map(c => c?.name),
            ...(state.orders ?? []).filter(o => o?.governance?.contract?.kind !== 'internal').map(o => o?.customer),
            ...(state.invoices ?? []).map(i => i?.customer),
            ...(state.fulfillment?.shipments ?? []).map(s => s?.customer),
            ...(state.fulfillment?.shippingPlans ?? []).map(s => s?.customer),
            ...(state.devs ?? []).map(d => d?.customer),
            ...(state.platform?.credits ?? []).map(c => (c as any)?.customer),
            ...(state.customerStatements ?? []).map(st => (st as any)?.customer || st?.snapshot?.customer?.name),
            ...(state.fulfillment?.stock ?? [])
              .filter(st => st && (st.ownership === 'Transferred' || Boolean(st.ownerCustomerId)))
              .map(st => st.owner),
            ...(state.market?.relations ?? [])
              .filter(r => r && (r.customerId || r.category === 'Customer' || (!r.supplierId && r.category !== 'Supplier')))
              .flatMap(r => [r.name, ...(r.supplierRelationSource ? (r.supplierRelationSource.customerAliases ?? []) : (r.aliases ?? []))]),
          ]
        : []),
      ...(!canReadSuppliers
        ? [
            ...(state.market?.suppliers ?? []).map(s => s?.name),
            ...(state.market?.relations ?? [])
              .filter(r => r && (r.supplierId || r.category === 'Supplier') && !r.customerId)
              .flatMap(r => [r.name, ...(r.aliases ?? [])]),
            ...(state.market?.relations ?? [])
              .filter(r => r?.customerId && r.supplierRelationSource)
              .flatMap(r => [r.supplierRelationSource?.supplierName, ...(r.supplierRelationSource?.relation?.aliases ?? [])]),
            ...(state.productions ?? []).map(p => p?.factory),
            ...(state.fulfillment?.qcTasks ?? []).map(t => t?.factory),
            ...(state.fulfillment?.purchases ?? []).map(p => p?.supplier),
            ...[...(state.rfqs ?? []), ...(((state.fulfillment as any)?.rfqs ?? []) as Array<{ quotes?: Array<{ supplier?: string }> }>)].flatMap((r: any) => (r?.quotes ?? []).map((q: any) => q?.supplier)),
            ...((state as any).fabrics ?? []).map((f: any) => f?.supplier),
            ...(state.payables?.bills ?? []).map(b => b?.supplier),
            ...(state.payables?.settlements ?? []).map(s => s?.supplier),
            ...(state.payables?.requests ?? []).map(r => r?.supplier),
            ...(state.payables?.payments ?? []).map(p => p?.supplier),
            ...(state.payables?.plans ?? []).map(p => p?.supplier),
            ...(state.payables?.deductions ?? []).map(d => d?.supplier),
            ...(((state.payables as any)?.reversals ?? []) as Array<{ supplier?: string }>).map(r => r?.supplier),
            ...(state.fulfillment?.receipts ?? []).map(r => r.materialDelivery?.supplier),
            ...(state.fulfillment?.stockMovements ?? []).map(m => m.materialDelivery?.supplier),
            ...(state.platform?.claimGoods ?? []).flatMap(g => [
              ...(g.repairDispatches ?? []).map(d => d.supplierName),
              ...(g.repairs ?? []).map(rep => rep.supplierName),
            ]),
            ...(state.fulfillment?.customs ?? []).map(c => c?.broker),
            ...(state.fulfillment?.warehouses ?? [])
              .filter(w => w && (w.custodian === 'supplier' || Boolean(w.supplierId)))
              .map(w => w.name),
          ].filter(v => !(typeof v === 'string' && activeCustNameSet.has(v.trim().toLowerCase())))
        : []),
      ...(options?.extraHiddenNames ?? []),
    ].map(v => (typeof v === 'string' ? v.trim() : '')).filter(v => v.length >= 2 && v !== '已隐藏')),
  ].sort((a, b) => b.length - a.length);
  const BRIEF_ASCII_TOKEN_RE = /^[A-Za-z0-9_-]+$/;
  const briefTokenRegexes = hiddenBriefNames.map(token => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (BRIEF_ASCII_TOKEN_RE.test(token)) {
      return token.length < 4
        ? new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, 'gi')
        : new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'gi');
    }
    return new RegExp(escaped, 'gi');
  });
  const redactBriefText = (raw: string, opts?: { sharedMail?: boolean }): string => {
    if (!raw) return raw;
    let out = raw;
    for (const re of briefTokenRegexes) {
      out = out.replace(re, '已隐藏');
    }
    if (opts?.sharedMail) {
      out = maskSharedMailProseForActor(out, actor, { skipGenericBankNumberMask: !isAgentBrief });
    }
    if (!canReadProfit) out = maskInternalSupplyMarkupText(maskQuotationProfitText(out));
    if (!canReadQuotationCost) out = maskExplicitQuotationCostText(out);
    if (!canReadFabCost) out = maskExplicitFabricCostText(out);
    if (!canReadProcPrice) out = maskExplicitProcurementPriceText(out);
    if (!canReadTaxBase) out = maskExplicitTaxBaseText(out);
    if (!canReadBank) {
      out = isAgentBrief
        ? maskSupplierBankSummary(maskExplicitSwiftLabels(maskKnownBankHintsOnly(out, briefBankHints?.accountNos ?? [], briefBankHints?.swifts ?? [])))
        : maskLabeledBankAccounts(
          maskExplicitSwiftLabels(maskKnownBankHintsOnly(out, briefBankHints?.accountNos ?? [], briefBankHints?.swifts ?? []), briefCompanySwifts),
          briefCompanyAccountNos,
        );
    }
    return out;
  };

  // 汇总当前员工可见且待审批事项（订单主单/变更/取消/条目结案/超装审批、报价审批；付款申请单列 payments_pending，不再重复计入 approvals）
  const terminatedOrderStates = new Set(['已取消', '已作废', '已完成', '履约完成', '内部交付完成', '已交接']);
  const isTerminatedOrder = (o: NonNullable<MistState['orders']>[number]): boolean =>
    o.governance?.status === 'cancelled' || o.governance?.status === 'void' || terminatedOrderStates.has(o.state);
  const readableOrders = canReadOrders ? (state.orders ?? []) : [];
  const readableOrderLines = canReadOrders ? (state.orderLines ?? []) : [];
  const readableQuotations = canReadQuotations ? (state.market?.quotations ?? []) : [];
  const orderById = new Map(readableOrders.map(o => [o.id, o]));
  const pendingApprovalLabels: string[] = [];
  let hasActionableBusinessApproval = false;
  for (const o of readableOrders) {
    if (o.governance?.status === 'cancelled' || o.governance?.status === 'void') continue;
    const orderCustSuffix = canReadRelations && o.customer ? ` · ${redactBriefText(o.customer)}` : '';
    if (o.governance?.status === 'pending') {
      pendingApprovalLabels.push(cleanText(`${o.code}${orderCustSuffix}`, 60));
      const pendingRound = Array.isArray(o.governance.rounds)
        ? [...o.governance.rounds].reverse().find(r => r.status === 'pending')
        : undefined;
      const legacyGov = o.governance as { requesterId?: string; reviewerIds?: string[] };
      const requesterId = pendingRound?.requesterId ?? legacyGov.requesterId ?? o.ownerId;
      const reviewerIds = pendingRound?.reviewerIds ?? legacyGov.reviewerIds;
      if (isActionableApproval(requesterId, reviewerIds, canApproveOrders)) {
        hasActionableBusinessApproval = true;
      }
    }
    const changeDraft = o.governance?.changeDraft;
    if (changeDraft?.status === 'pending') {
      pendingApprovalLabels.push(cleanText(`${o.code} 变更${orderCustSuffix}`, 60));
      const pendingChangeRound = Array.isArray(o.governance?.rounds)
        ? [...o.governance.rounds].reverse().find(r => r.kind === 'change' && r.status === 'pending')
        : undefined;
      if (isActionableApproval(pendingChangeRound?.requesterId ?? o.ownerId, pendingChangeRound?.reviewerIds, canApproveOrders)) {
        hasActionableBusinessApproval = true;
      }
    }
    const cancellation = o.governance?.cancellation;
    if (cancellation?.status === 'pending') {
      pendingApprovalLabels.push(cleanText(`${o.code} 取消${orderCustSuffix}`, 60));
      if (isActionableApproval(cancellation.requesterId ?? o.ownerId, cancellation.reviewerIds, canApproveOrders)) {
        hasActionableBusinessApproval = true;
      }
    }
  }
  for (const rawLine of readableOrderLines) {
    const line = rawLine as typeof rawLine & {
      closure?: { status?: string; requesterId?: string; reviewerIds?: string[] };
      overShips?: Array<{ status?: string; requesterId?: string; reviewerIds?: string[] }>;
    };
    const parentOrder = orderById.get(line.orderId);
    if (parentOrder && (parentOrder.governance?.status === 'cancelled' || parentOrder.governance?.status === 'void' || parentOrder.state === '已取消' || parentOrder.state === '已作废')) continue;
    const orderPrefix = parentOrder?.code ? `${parentOrder.code} ` : '';
    const lineTitle = redactBriefText(line.style || line.name || '');
    if (line.closure?.status === 'pending') {
      pendingApprovalLabels.push(cleanText(`${orderPrefix}结案${lineTitle ? ` · ${lineTitle}` : ''}`, 60));
      if (isActionableApproval(line.closure.requesterId, line.closure.reviewerIds, canApproveOrders)) {
        hasActionableBusinessApproval = true;
      }
    }
    if (Array.isArray(line.overShips)) {
      for (const req of line.overShips) {
        if (req?.status !== 'pending') continue;
        pendingApprovalLabels.push(cleanText(`${orderPrefix}超装${lineTitle ? ` · ${lineTitle}` : ''}`, 60));
        if (isActionableApproval(req.requesterId, req.reviewerIds, canApproveOrders)) {
          hasActionableBusinessApproval = true;
        }
      }
    }
  }
  for (const q of readableQuotations) {
    if (q.approval?.status === 'pending') {
      const cust = redactBriefText(customerNameById.get(q.customerId) || '');
      pendingApprovalLabels.push(cleanText(`${q.code}${cust ? ` · ${cust}` : ''}`, 60));
      const reviewers = q.approval.reviewerIds?.length
        ? q.approval.reviewerIds
        : (q.approval.reviewerId ? [q.approval.reviewerId] : []);
      if (isActionableApproval(q.approval.requesterId, reviewers, canApproveQuotes)) {
        hasActionableBusinessApproval = true;
      }
    }
  }
  const pendingPayments = (canReadInvoices && canReadVouchers) ? (state.payables?.requests ?? []).filter(r => r.state === 'pending') : [];
  const pendingPurchases = canReadProcurement
    ? (state.fulfillment?.purchases ?? []).filter(
        p => p.state === 'pending' || (Array.isArray(p.amendments) && p.amendments.some(a => a.state === 'pending')),
      )
    : [];
  if (pendingApprovalLabels.length > 0) {
    addFact(
      'approvals',
      hasActionableBusinessApproval ? 'high' : 'normal',
      locale === 'en-US' ? `${pendingApprovalLabels.length} approval${pendingApprovalLabels.length > 1 ? 's' : ''} pending` : `${pendingApprovalLabels.length} 项业务审批待处理`,
      pendingApprovalLabels[0] || (locale === 'en-US' ? 'Open Approvals to review.' : '前往审批中心查看详情。'),
      { view: 'approvals' },
    );
  }
  if (pendingPurchases.length > 0) {
    const firstPurchase = pendingPurchases[0];
    const hasActionablePurchaseApproval = pendingPurchases.some(p => {
      const rec = p as {
        state?: string;
        requesterId?: string;
        reviewerIds?: string[];
        approval?: { requesterId?: string; reviewerIds?: string[] };
        amendments?: Array<{ state?: string; requesterId?: string; reviewerIds?: string[] }>;
      };
      if (rec.state === 'pending' && isActionableApproval(
        rec.approval?.requesterId ?? rec.requesterId,
        rec.approval?.reviewerIds ?? rec.reviewerIds,
        canApprovePurchases,
      )) {
        return true;
      }
      if (Array.isArray(rec.amendments)) {
        return rec.amendments.some(
          a => a.state === 'pending' && isActionableApproval(a.requesterId, a.reviewerIds, canApprovePurchases),
        );
      }
      return false;
    });
    addFact(
      'purchase_approvals',
      hasActionablePurchaseApproval ? 'high' : 'normal',
      locale === 'en-US' ? `${pendingPurchases.length} purchase contract${pendingPurchases.length > 1 ? 's' : ''} pending approval` : `${pendingPurchases.length} 份采购合同待审批`,
      `${cleanText(firstPurchase.code, 30)}${canReadSuppliers && firstPurchase.supplier ? ` · ${cleanText(redactBriefText(firstPurchase.supplier), 36)}` : ''}`,
      { view: 'approvals' },
    );
  }

  const pendingProposals = canReadAiChat
    ? (state.agentProposals ?? []).filter(
        p => p.state === 'pending'
          && !(p as { blocked?: unknown }).blocked
          && (!p.ownerId || p.ownerId === actor.userId)
          && readableCommand(p.command as any, actor, mistCommandPermission as any),
      )
    : [];
  if (pendingProposals.length > 0) {
    addFact(
      'proposals',
      'normal',
      locale === 'en-US' ? `${pendingProposals.length} AI draft${pendingProposals.length > 1 ? 's' : ''} ready` : `${pendingProposals.length} 项小竹提议待确认`,
      cleanText(redactBriefText(pendingProposals[0]?.summary?.[0] || ''), 80),
      { view: 'assistant' },
    );
  }

  const activeProductions = canReadProduction ? (state.productions ?? []).filter(p => !p.closed && p.col !== 'done') : [];
  const overdueProductions = activeProductions.filter(p => {
    const d = safeDay(p.due);
    return d && d < today;
  });
  const dueSoonProductions = activeProductions.filter(p => {
    const d = safeDay(p.due);
    return d && d >= today && d <= dueSoonLimit;
  });
  if (overdueProductions.length > 0) {
    const sample = overdueProductions[0];
    addFact(
      'production_overdue',
      'high',
      locale === 'en-US' ? `${overdueProductions.length} production item${overdueProductions.length > 1 ? 's' : ''} overdue` : `${overdueProductions.length} 项生产已过交期`,
      `${cleanText(redactBriefText(sample.code || sample.name), 40)} · ${canReadSuppliers ? cleanText(redactBriefText(sample.factory || ''), 30) : ''} (${safeDay(sample.due)})`.replace(/\s+·\s+\(/, ' ('),
      { view: 'production-board', id: sample.id },
    );
  } else if (dueSoonProductions.length > 0) {
    const sample = dueSoonProductions[0];
    addFact(
      'production_due_soon',
      'normal',
      locale === 'en-US' ? `${dueSoonProductions.length} production item${dueSoonProductions.length > 1 ? 's' : ''} due within 3 days` : `${dueSoonProductions.length} 项生产 3 天内到期`,
      `${cleanText(redactBriefText(sample.code || sample.name), 40)} (${safeDay(sample.due)})`,
      { view: 'production-board', id: sample.id },
    );
  }

  const shipments = canReadShipments ? (state.fulfillment?.shipments ?? []).filter(s => s.state !== 'cancelled') : [];
  const pendingLogisticsShipments = shipments.filter(s => s.state === 'preparing' && Boolean(s.handoff) && !s.accepted);
  if (pendingLogisticsShipments.length > 0) {
    const first = pendingLogisticsShipments[0];
    addFact(
      'shipments_pending_accept',
      'high',
      locale === 'en-US' ? `${pendingLogisticsShipments.length} shipment${pendingLogisticsShipments.length > 1 ? 's' : ''} awaiting logistics acceptance` : `${pendingLogisticsShipments.length} 票出运单待物流接手`,
      `${cleanText(first.code, 30)}${canReadRelations && first.customer ? ` · ${cleanText(redactBriefText(first.customer), 36)}` : ''}`,
      { view: 'shipments', id: first.id },
    );
  }
  const weekShipments = shipments.filter(s => {
    const d = safeDay(s.plannedDate) || safeDay(s.departedAt);
    return d && d >= today && d <= weekEnd;
  });
  if (weekShipments.length > 0) {
    const first = weekShipments[0];
    addFact(
      'shipments',
      'normal',
      locale === 'en-US' ? `${weekShipments.length} shipment${weekShipments.length > 1 ? 's' : ''} scheduled this week` : `本周 ${weekShipments.length} 票计划出运`,
      `${cleanText(first.code, 30)}${canReadRelations && first.customer ? ` · ${cleanText(redactBriefText(first.customer), 36)}` : ''} (${safeDay(first.plannedDate) || today})`,
      { view: 'shipments', id: first.id },
    );
  }

  const pendingCustoms = canReadCustoms ? (state.fulfillment?.customs ?? []).filter(c => c.status === 'draft' || c.status === 'submitted') : [];
  if (pendingCustoms.length > 0) {
    const first = pendingCustoms[0];
    addFact(
      'customs_pending',
      'normal',
      locale === 'en-US' ? `${pendingCustoms.length} customs declaration${pendingCustoms.length > 1 ? 's' : ''} pending` : `${pendingCustoms.length} 票报关单待申报/放行`,
      `${cleanText(first.code, 30)}${first.declarationNo ? ` · ${cleanText(redactBriefText(first.declarationNo), 36)}` : ''}`,
      { view: 'customs', id: first.id },
    );
  }

  const qcTasks = canReadQc ? (state.fulfillment?.qcTasks ?? []).filter(t => t.state === 'pending' || t.state === 'working') : [];
  const qcTaskVersionIds = new Set(
    qcTasks.flatMap(t => (t.source.kind === 'version' && t.source.versionId ? [t.source.versionId] : [])),
  );
  const closedDevIds = new Set((state.devs ?? []).filter(d => Boolean(d.closure)).map(d => d.id));
  const qcVersions = (canReadQc || canReadProducts)
    ? (state.versions ?? []).filter(
        v => v.returnedAt && !v.qc && !v.qcDecision && !v.taskEnd && !v.archivedAt && !closedDevIds.has(v.devId) && !qcTaskVersionIds.has(v.id),
      )
    : [];
  const qcPending = qcTasks.length + qcVersions.length;
  if (qcPending > 0) {
    const firstTask = qcTasks[0];
    addFact(
      'qc',
      'normal',
      locale === 'en-US' ? `${qcPending} QC review${qcPending > 1 ? 's' : ''} pending` : `${qcPending} 项 QC 待检验/评审`,
      firstTask
        ? `${cleanText(firstTask.code, 30)}${canReadSuppliers && firstTask.factory ? ` · ${cleanText(redactBriefText(firstTask.factory), 36)}` : ''}`
        : cleanText(redactBriefText(qcVersions[0]?.label || ''), 40),
      firstTask
        ? { view: 'qc-workbench', id: firstTask.id }
        : { view: 'development/detail', id: qcVersions[0]?.devId },
    );
  }

  const openClaims = canReadAftersales ? (state.platform?.claims ?? []).filter(c => c.state !== 'Closed' && c.state !== 'Cancelled') : [];
  if (openClaims.length > 0) {
    const first = openClaims[0];
    const safeProblem = first.problem ? redactBriefText(first.problem) : '';
    addFact(
      'claims',
      'high',
      locale === 'en-US' ? `${openClaims.length} open after-sales claim${openClaims.length > 1 ? 's' : ''}` : `${openClaims.length} 笔售后索赔跟进中`,
      `${cleanText(first.code, 30)}${safeProblem ? ` · ${cleanText(safeProblem, 48)}` : ''}`,
      { view: 'claims', id: first.id },
    );
  }

  const pureSupplierRelationIds = canReadSuppliers ? null : collectPureSupplierRelationIds(state);
  const pureCustomerRelationIds = canReadRelations ? null : collectPureCustomerRelationIds(state);
  const relationByIdForRisk = canReadRelations ? null : new Map((state.market?.relations ?? []).map(rel => [rel.id, rel]));
  const highRisks = canReadRisk
    ? (state.platform?.risks ?? []).filter(r => {
        if (r.state === 'Resolved' || (r.level !== 'warning' && r.level !== 'critical')) return false;
        if (!canReadSuppliers && isPureSupplierRisk(r, pureSupplierRelationIds)) return false;
        if (!canReadRelations) {
          if (isPureCustomerRisk(r, pureCustomerRelationIds)) return false;
          if (r.source?.kind === 'relation') {
            const rel = r.source?.id ? relationByIdForRisk?.get(r.source.id) : undefined;
            if (!rel || Boolean(rel.customerId)) return false;
          }
        }
        return true;
      })
    : [];
  if (highRisks.length > 0) {
    const first = highRisks[0];
    addFact(
      'risks',
      'high',
      locale === 'en-US' ? `${highRisks.length} priority risk${highRisks.length > 1 ? 's' : ''}` : `${highRisks.length} 项风险待跟进`,
      cleanText(redactBriefText(first.title || first.basis), 64),
      { view: 'risks', id: first.id },
    );
  }

  const openInvoices = canReadInvoices ? (state.invoices ?? []).filter(inv => isRecognizedMistInvoice(inv) && typeof inv.open === 'number' && inv.open > 0) : [];
  const overdueInvoices = openInvoices.filter(inv => {
    const d = safeDay(inv.due);
    return d && d < today;
  });
  if (overdueInvoices.length > 0) {
    const first = overdueInvoices[0];
    addFact(
      'receivables_overdue',
      'high',
      locale === 'en-US' ? `${overdueInvoices.length} overdue receivable${overdueInvoices.length > 1 ? 's' : ''}` : `${overdueInvoices.length} 张应收发票已逾期`,
      `${cleanText(first.code, 30)}${canReadRelations && first.customer ? ` · ${cleanText(redactBriefText(first.customer), 36)}` : ''}`,
      { view: 'payment-vouchers', id: first.id },
    );
  }
  const rebateReceiptIds = canReadTaxBase
    ? new Set<string>()
    : new Set(
        (state.exportRebate?.claims ?? [])
          .flatMap(claim => (claim.receipts ?? []).filter(rec => !rec.reversed).map(rec => rec.receiptId))
          .filter((rid): rid is string => typeof rid === 'string' && Boolean(rid)),
      );
  const unmatchedReceipts = (canReadInvoices && canReadVouchers)
    ? (state.receipts ?? []).filter(r => !rebateReceiptIds.has(r.id) && typeof r.remaining === 'number' && Number.isFinite(r.remaining) && r.remaining > 0)
    : [];
  const canReadReceiptAmount =
    (hasScope(actor, 'invoices:read') && (hasScope(actor, 'vouchers:read') || hasScope(actor, 'vouchers:write') || hasScope(actor, 'invoices:reconcile')))
    || hasScope(actor, 'reports:admin');
  if (unmatchedReceipts.length > 0) {
    const first = unmatchedReceipts[0];
    const amountSuffix = canReadReceiptAmount ? ` (${first.remaining} ${cleanText(first.currency, 8)})` : '';
    const canShowPayer = canReadRelations && canReadSuppliers;
    addFact(
      'unmatched_receipts',
      'normal',
      locale === 'en-US' ? `${unmatchedReceipts.length} unmatched bank receipt${unmatchedReceipts.length > 1 ? 's' : ''}` : `${unmatchedReceipts.length} 笔银行到账待核销`,
      `${cleanText(first.code, 30)}${canShowPayer && first.payer ? ` · ${cleanText(redactBriefText(first.payer), 36)}` : ''}${amountSuffix}`,
      { view: 'payment-vouchers', id: first.id },
    );
  }
  if (pendingPayments.length > 0) {
    addFact(
      'payments_pending',
      'normal',
      locale === 'en-US' ? `${pendingPayments.length} payment request${pendingPayments.length > 1 ? 's' : ''} pending` : `${pendingPayments.length} 笔付款申请待办`,
      cleanText(pendingPayments[0]?.code || '', 40),
      { view: 'payment-vouchers' },
    );
  }
  const pendingExportRebates = canReadTax ? (state.exportRebate?.claims ?? []).filter(c => c.state === 'filed' || c.state === 'approved') : [];
  if (pendingExportRebates.length > 0) {
    const first = pendingExportRebates[0];
    addFact(
      'export_rebates_pending',
      'normal',
      locale === 'en-US' ? `${pendingExportRebates.length} export rebate claim${pendingExportRebates.length > 1 ? 's' : ''} in progress` : `${pendingExportRebates.length} 笔出口退税待审核/待到账`,
      `${cleanText(first.code, 30)}${first.customsCode ? ` · ${cleanText(first.customsCode, 30)}` : ''}`,
      { view: 'customs', id: first.id, section: 'rebate' },
    );
  }

  const expiringQuotes = readableQuotations.filter(q => {
    if (q.status !== 'Sent') return false;
    const d = safeDay(q.validUntil);
    return d && d <= quoteSoonLimit;
  });
  if (expiringQuotes.length > 0) {
    const first = expiringQuotes[0];
    const cust = redactBriefText(customerNameById.get(first.customerId) || '');
    addFact(
      'quotations',
      'normal',
      locale === 'en-US' ? `${expiringQuotes.length} quotation${expiringQuotes.length > 1 ? 's' : ''} expiring soon` : `${expiringQuotes.length} 份已发报价临近到期`,
      `${cleanText(first.code, 30)}${cust ? ` · ${cleanText(cust, 36)}` : ''}`,
      { view: 'quotations', id: first.id },
    );
  }

  const configuredEmailAccounts = state.email?.accounts ?? [];
  const hasConfiguredEmailAccounts = configuredEmailAccounts.length > 0;
  const emailAccountById = new Map(configuredEmailAccounts.map(a => [a.id, a]));
  const emailScope = hasConfiguredEmailAccounts ? emailVisibleScope(state.email, actor.userId) : null;
  const unreadEmails = canReadEmails
    ? (state.email?.messages ?? []).filter(m => {
        if (m.folder !== 'inbox' || m.read || m.example === true) return false;
        const acc = m.accountId ? emailAccountById.get(m.accountId) : undefined;
        return acc ? emailAccountAccessible(acc, actor.userId) : !hasConfiguredEmailAccounts;
      })
    : [];
  if (unreadEmails.length > 0) {
    const first = unreadEmails[0];
    const firstAcc = first.accountId ? emailAccountById.get(first.accountId) : undefined;
    const isSharedMailbox = isAgentBrief || !firstAcc || firstAcc.kind !== 'personal' || !firstAcc.ownerId || firstAcc.ownerId !== actor.userId;
    const canFallbackSender = !isSharedMailbox || (canReadRelations && canReadSuppliers);
    const fallbackSender = canFallbackSender
      ? (first.from?.name || first.from?.address || '')
      : (locale === 'en-US' ? 'Unread email' : '未读邮件');
    addFact(
      'emails',
      'info',
      locale === 'en-US' ? `${unreadEmails.length} unread customer/factory email${unreadEmails.length > 1 ? 's' : ''}` : `${unreadEmails.length} 封未读业务邮件`,
      cleanText(redactBriefText(first.subject || fallbackSender, { sharedMail: isSharedMailbox }), 64),
      { view: 'emails', id: first.id },
    );
  }

  const isTaskRelevantToActor = (t: MistState['tasks'][number]): boolean => {
    if (t.target?.view === 'emails') {
      if (!canReadTarget(actor, t.target)) return false;
      if (t.target.id && emailScope && !emailScope.entityIds.has(t.target.id)) return false;
    }
    const duty = t.permission && !t.permission.endsWith(':read') ? t.permission : undefined;
    const holdsDuty = Boolean(duty && hasScope(actor, duty as any));
    if (t.target && t.target.view !== 'emails' && !holdsDuty && !canReadTarget(actor, t.target)) return false;
    const assignees = Array.isArray(t.assigneeIds) ? t.assigneeIds : [];
    const assignedDirect = assignees.includes(actor.userId);
    if (t.kind === 'personal' || t.kind === 'account-handover') return assignedDirect;
    if (t.kind === 'supervision') {
      return assignedDirect || (t as { nudge?: { byId?: string } }).nudge?.byId === actor.userId || hasScope(actor, 'relations:admin');
    }
    if (assignedDirect) return true;
    if (holdsDuty) return true;
    if (assignees.length > 0) return false;
    if (t.permission) return holdsDuty;
    return true;
  };
  const openTasks = (state.tasks ?? []).filter(t => !t.done && isTaskRelevantToActor(t));
  const overdueTasks = openTasks.filter(t => {
    const d = safeDay(t.due);
    return d && d < today;
  });
  if (overdueTasks.length > 0) {
    const first = overdueTasks[0];
    addFact(
      'tasks_overdue',
      'high',
      locale === 'en-US' ? `${overdueTasks.length} overdue to-do${overdueTasks.length > 1 ? 's' : ''}` : `${overdueTasks.length} 项待办已逾期`,
      cleanText(redactBriefText(first.title), 64),
      { view: first.target?.view || 'cockpit', id: first.target?.id },
    );
  }

  const activeDevs = canReadProducts ? (state.devs ?? []).filter(d => d.stage < 4 && !d.closure) : [];
  const activeOrders = readableOrders.filter(o => !isTerminatedOrder(o));
  if (activeDevs.length > 0) {
    const first = activeDevs[0];
    addFact(
      'development',
      'info',
      locale === 'en-US' ? `${activeDevs.length} active development${activeDevs.length > 1 ? 's' : ''}` : `${activeDevs.length} 个开发案推进中`,
      `${cleanText(first.code, 28)} · ${cleanText(redactBriefText(first.name), 40)}`,
      { view: 'development/detail', id: first.id },
    );
  }
  if (activeOrders.length > 0) {
    const first = activeOrders[0];
    addFact(
      'orders',
      'info',
      locale === 'en-US' ? `${activeOrders.length} active order${activeOrders.length > 1 ? 's' : ''} in progress` : `${activeOrders.length} 张在途订单履约中`,
      `${cleanText(first.code, 28)}${canReadRelations && first.customer ? ` · ${cleanText(redactBriefText(first.customer), 36)}` : ''}`,
      { view: 'orders/detail', id: first.id },
    );
  }

  const resolvedRole = resolveAssistantRoleFromActor(actor);
  const roleWeights = resolvedRole ? ROLE_FACT_WEIGHTS[resolvedRole] : undefined;
  const sortedCandidates = roleWeights
    ? candidates.slice().sort((a, b) => {
        const wa = (roleWeights[a.category] ?? 40) + URGENCY_BONUS[a.urgency];
        const wb = (roleWeights[b.category] ?? 40) + URGENCY_BONUS[b.urgency];
        return wb - wa || a.order - b.order;
      })
    : candidates;

  const facts: FactEntry[] = [];
  const whitelist = new Map<string, DailyBriefTarget>();
  let refSeq = 0;
  for (const item of sortedCandidates.slice(0, 16)) {
    const ref = `R${++refSeq}`;
    whitelist.set(ref, item.target);
    facts.push({
      ref,
      category: item.category,
      urgency: item.urgency,
      title: item.title,
      detail: item.detail,
      target: item.target,
    });
  }

  const roleNames = resolveActorRoleLabels(actor, locale);
  const primaryRole = resolvedRole
    ? DAILY_BRIEF_PRIMARY_ROLE_LABEL[locale][resolvedRole]
    : (roleNames[0] || '');
  const rawDisplayName = cleanText(actor.displayName || '', 60);
  const userName = rawDisplayName && !UUID_EXACT_RE.test(rawDisplayName) ? rawDisplayName : '';

  return {
    today,
    locale,
    workspaceName: cleanText(state.settings?.workspaceName || workspace.name || '', 60),
    userName,
    primaryRole,
    roleNames,
    counts: {
      pendingApprovals: pendingApprovalLabels.length + pendingPurchases.length,
      pendingPurchaseApprovals: pendingPurchases.length,
      pendingProposals: pendingProposals.length,
      overdueProductions: overdueProductions.length,
      dueSoonProductions: dueSoonProductions.length,
      weekShipments: weekShipments.length,
      pendingLogisticsShipments: pendingLogisticsShipments.length,
      pendingCustoms: pendingCustoms.length,
      qcPending,
      openClaims: openClaims.length,
      highRisks: highRisks.length,
      openReceivables: openInvoices.length,
      overdueReceivables: overdueInvoices.length,
      unmatchedReceipts: unmatchedReceipts.length,
      pendingPayments: pendingPayments.length,
      pendingExportRebates: pendingExportRebates.length,
      expiringQuotes: expiringQuotes.length,
      unreadEmails: unreadEmails.length,
      openTasks: openTasks.length,
      overdueTasks: overdueTasks.length,
      activeDevs: activeDevs.length,
      activeOrders: activeOrders.length,
    },
    facts,
    whitelist,
    redactOutput: (raw: string) => redactBriefText(raw),
  };
}

export function buildRuleDailyBrief(facts: DailyBriefFacts, nowIso: string, cooldownUntil?: string): DailyBriefView {
  const isEn = facts.locale === 'en-US';
  const urgentCount = facts.facts.filter(f => f.urgency === 'high').length;
  const topFacts = facts.facts.slice(0, 4);

  let headline: string;
  if (topFacts.length === 0) {
    headline = isEn
      ? 'No urgent blockers today — everything in your scope is on track.'
      : '今天暂无紧急积压，你负责的各项业务推进平稳。';
  } else if (urgentCount > 0) {
    const firstTitles = topFacts.slice(0, 2).map(f => f.title).join(isEn ? ' and ' : '、');
    headline = isEn
      ? `Prioritize ${firstTitles} today; the rest of your pipeline is moving smoothly.`
      : `今天建议优先关注${firstTitles}，其余在途事项推进正常。`;
  } else {
    const firstTitles = topFacts.slice(0, 2).map(f => f.title).join(isEn ? ' and ' : '、');
    headline = isEn
      ? `No overdue blockers today — focus on ${firstTitles}.`
      : `今天没有逾期阻塞，重点留意${firstTitles}即可。`;
  }

  const items: DailyBriefItem[] = topFacts.length > 0
    ? topFacts.map(f => ({
        strong: f.title,
        text: f.detail,
        urgency: f.urgency,
        target: f.target,
      }))
    : [
        {
          strong: isEn ? 'Steady day ahead' : '当前节奏平稳',
          text: isEn ? 'Ask Xiaozhu anytime to inspect orders, quotes, or schedules.' : '随时可以问小竹查订单进度、报价或安排下一步工作。',
          urgency: 'info',
        },
      ];

  const followUp = topFacts.length > 0
    ? (isEn ? `Walk me through today's top priorities and suggested next actions.` : '帮我梳理今天这几项重点的来龙去脉和优先处理顺序。')
    : (isEn ? 'What should I review first in my role today?' : '按我当前岗位，今天可以先核对哪些关键业务？');

  return {
    date: facts.today,
    locale: facts.locale,
    source: 'rule',
    headline,
    items,
    followUp,
    generatedAt: nowIso,
    ...(cooldownUntil ? { cooldownUntil } : {}),
  };
}

function parseAiDailyBriefJson(rawText: string, facts: DailyBriefFacts, nowIso: string): DailyBriefView | null {
  const extracted = extractSingleJsonObject(rawText);
  if (!extracted) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(extracted);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const redactAi = (raw: string) => (facts.redactOutput ? facts.redactOutput(raw) : raw);
  const headline = cleanText(redactAi(typeof parsed.headline === 'string' ? parsed.headline : ''), 140);
  if (!headline) return null;

  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  const items: DailyBriefItem[] = [];
  for (const entry of rawItems) {
    if (items.length >= 4) break;
    if (!entry || typeof entry !== 'object') continue;
    const strong = cleanText(redactAi(typeof entry.strong === 'string' ? entry.strong : ''), 48);
    const text = cleanText(redactAi(typeof entry.text === 'string' ? entry.text : ''), 120);
    if (!strong && !text) continue;
    const ref = typeof entry.ref === 'string' ? entry.ref.trim() : '';
    const target = ref ? facts.whitelist.get(ref) : undefined;
    const urgency: 'high' | 'normal' | 'info' =
      entry.urgency === 'high' || entry.urgency === 'normal' || entry.urgency === 'info'
        ? entry.urgency
        : 'normal';
    items.push({
      strong: strong || text.slice(0, 24),
      text: strong ? text : '',
      urgency,
      ...(target ? { target } : {}),
    });
  }
  if (!items.length) return null;

  const followUp = cleanText(redactAi(typeof parsed.followUp === 'string' ? parsed.followUp : ''), 100);
  return {
    date: facts.today,
    locale: facts.locale,
    source: 'ai',
    headline,
    items,
    ...(followUp ? { followUp } : {}),
    generatedAt: nowIso,
  };
}

export async function generateAiDailyBrief(
  facts: DailyBriefFacts,
  deps: MistAssistantDependencies = {},
): Promise<DailyBriefView | null> {
  const status = getMistAssistantStatus(deps);
  if (!status.configured && !deps.complete) return null;

  const isEn = facts.locale === 'en-US';
  const identityPrompt = buildXiaozhuIdentityPrompt('brief', facts.locale);
  const systemPrompt = isEn
    ? [
        identityPrompt,
        'Generate a concise daily briefing for this colleague based ONLY on the provided JSON facts.',
        'Tone: warm, direct, natural colleague — NEVER sound like an error log, robot, or raw activity feed.',
        'Rules:',
        '- Return STRICT JSON only: {"headline":"...","items":[{"ref":"R1","strong":"...","text":"...","urgency":"high|normal|info"}],"followUp":"..."}',
        '- headline: 1 crisp sentence (max 110 chars) summarizing what matters most today.',
        '- items: 2 to 4 prioritized actionable takeaways. Only cite "ref" IDs present in facts.facts; never invent IDs or numbers.',
        '- Never mention internal system terms, raw role codes, UUIDs, permission codes, APIs, or technical limits.',
      ].join('\n')
    : [
        identityPrompt,
        '请仅依据下方提供的 JSON 事实包，为当前员工生成一份自然、精炼的「今日简报」。',
        '语气要求：像熟悉业务的搭档在开工前口头同步重点——自然、有主次、不堆砌流水账、不出现系统报错腔或冷冰冰的统计播报。',
        '严格规则：',
        '- 仅输出一个合法 JSON 对象：{"headline":"...","items":[{"ref":"R1","strong":"...","text":"...","urgency":"high|normal|info"}],"followUp":"..."}',
        '- headline：1 句简明扼要的今日总览（不超过 65 字），既作为小竹开场白也交代今天最值得盯的重点。',
        '- items：2 到 4 条按轻重缓急排序的行动要点；strong 为简短标题（不超过 18 字），text 为 1 句人话说明或建议（不超过 45 字）；ref 只能填事实包中存在的编号（如 R1），严禁编造编号、数字或不存在的单据。',
        '- followUp：1 句自然的追问建议（不超过 32 字）。',
        '- 严禁提及内部角色码、UUID、权限码、接口、数据库、模型限额或技术实现术语。',
      ].join('\n');

  const userPayload = JSON.stringify({
    today: facts.today,
    workspace: facts.workspaceName,
    ...(facts.userName ? { userName: facts.userName } : {}),
    ...(facts.primaryRole ? { primaryRole: facts.primaryRole } : {}),
    roles: facts.roleNames,
    counts: facts.counts,
    facts: facts.facts.map(f => ({
      ref: f.ref,
      category: f.category,
      urgency: f.urgency,
      title: f.title,
      detail: f.detail,
    })),
  });

  const complete = deps.complete ?? createLlmCompleter({ platformProfile: 'summary' });
  const controller = new AbortController();
  const timeoutMs = Math.min(deps.timeoutMs ?? DAILY_BRIEF_LLM_TIMEOUT_MS, DAILY_BRIEF_LLM_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const input: LlmCompletionInput = {
      systemPrompt,
      messages: [{ role: 'user', content: userPayload }],
      temperature: 0.3,
      signal: controller.signal,
      jsonMode: true,
      disableThinking: true,
      deadlineAt: Date.now() + timeoutMs,
    };
    const raw = await complete(input);
    return parseAiDailyBriefJson(raw, facts, new Date().toISOString());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function readStoredDailyBrief(
  db: any,
  workspaceId: string,
  ownerId: string,
  date: string,
  locale: DailyBriefLocale,
): Promise<{ row: any; record: StoredDailyBriefRecord | null }> {
  const reqId = dailyBriefRequestId(ownerId, date, locale);
  const row = await db.mistCommandReceipt.findUnique({
    where: { workspaceId_requestId: { workspaceId, requestId: reqId } },
  });
  if (!row) return { row: null, record: null };
  const record = row.result?.[DAILY_BRIEF_FIELD] as StoredDailyBriefRecord | undefined;
  if (
    row.inputHash !== DAILY_BRIEF_HASH
    || !record
    || record.schemaVersion !== 1
    || record.workspaceId !== workspaceId
    || record.ownerId !== ownerId
    || record.date !== date
    || record.locale !== locale
  ) {
    return { row, record: null };
  }
  return { row, record };
}

export async function saveStoredDailyBrief(
  db: any,
  workspaceId: string,
  ownerId: string,
  date: string,
  locale: DailyBriefLocale,
  scopeHash: string,
  brief: DailyBriefView,
  lastRefreshAt?: number,
  factsHash?: string,
): Promise<void> {
  const reqId = dailyBriefRequestId(ownerId, date, locale);
  const existing = await readStoredDailyBrief(db, workspaceId, ownerId, date, locale);
  const nextVersion = (existing.record?.version ?? 0) + 1;
  const nextRecord: StoredDailyBriefRecord = {
    schemaVersion: 1,
    workspaceId,
    ownerId,
    date,
    locale,
    scopeHash,
    ...(factsHash ? { factsHash } : {}),
    version: nextVersion,
    brief,
    ...(lastRefreshAt !== undefined ? { lastRefreshAt } : existing.record?.lastRefreshAt ? { lastRefreshAt: existing.record.lastRefreshAt } : {}),
  };
  if (!existing.row) {
    // 事务内发生唯一键冲突（P2002）时严禁在 PG Serializable 事务内捕获续跑（会触发 25P02），
    // 直接上抛交由外层 connectionTransaction（已将 P2002 列为可重试事务码）在新事务重读后更新。
    await db.mistCommandReceipt.create({
      data: {
        id: randomUUID(),
        workspaceId,
        requestId: reqId,
        actorId: ownerId,
        inputHash: DAILY_BRIEF_HASH,
        expectedRevision: 0,
        result: { revision: 0, [DAILY_BRIEF_FIELD]: nextRecord },
      },
    });
  } else {
    await db.mistCommandReceipt.updateMany({
      where: {
        id: existing.row.id,
        workspaceId,
        inputHash: DAILY_BRIEF_HASH,
      },
      data: {
        result: { revision: 0, [DAILY_BRIEF_FIELD]: nextRecord },
      },
    });
  }
}

export function dailyBriefInFlightKey(workspaceId: string, ownerId: string, date: string, locale: DailyBriefLocale, scopeHash: string): string {
  return `${workspaceId}:${ownerId}:${date}:${locale}:${scopeHash}`;
}

export function isDailyBriefGenerating(key: string): boolean {
  return inFlightByKey.has(key);
}

export type ScheduleDailyBriefOptions = {
  /** 单租户（工作区）并发隔离键；缺省从 flightKey 前缀推导。 */
  tenantKey?: string;
  /** 命中同 key 运行中任务时，登记一次待补刷（用于手动强制刷新），当前任务完成后自动接力重算一次。 */
  enqueueIfRunning?: boolean;
  /** 本次触发对应的事实摘要；与在途任务一致时跳过重复接力，避免连点刷新触发二次 LLM 调用。 */
  factsHash?: string;
};

function releaseDailyBriefSlot(key: string): void {
  const tenantKey = inFlightTenantByKey.get(key);
  inFlightByKey.delete(key);
  inFlightTenantByKey.delete(key);
  inFlightFactsHashByKey.delete(key);
  if (tenantKey !== undefined) {
    const remaining = (inFlightCountByTenant.get(tenantKey) ?? 1) - 1;
    if (remaining <= 0) inFlightCountByTenant.delete(tenantKey);
    else inFlightCountByTenant.set(tenantKey, remaining);
  }
}

function runDailyBriefWithFollowUp(key: string, work: () => Promise<void>, factsHash?: string): void {
  inFlightFactsHashByKey.set(key, factsHash);
  const promise = Promise.resolve()
    .then(work)
    .catch(() => undefined)
    .finally(() => {
      if (inFlightByKey.get(key) !== promise) return;
      const followUp = dailyBriefShuttingDown ? undefined : pendingFollowUpByKey.get(key);
      if (followUp) {
        pendingFollowUpByKey.delete(key);
        runDailyBriefWithFollowUp(key, followUp.work, followUp.factsHash);
        return;
      }
      releaseDailyBriefSlot(key);
    });
  inFlightByKey.set(key, promise);
}

/** 去重后台静默生成，拆分全局并发上限（12）与单租户并发上限（2），支持 forceRefresh 命中运行中任务后接力补刷。 */
export function scheduleDailyBriefGeneration(
  key: string,
  work: () => Promise<void>,
  options?: ScheduleDailyBriefOptions,
): boolean {
  if (dailyBriefShuttingDown) return false;
  const tenantKey = options?.tenantKey ?? (key.includes(':') ? key.slice(0, key.indexOf(':')) : key);
  if (inFlightByKey.has(key)) {
    if (options?.enqueueIfRunning && (!options.factsHash || inFlightFactsHashByKey.get(key) !== options.factsHash)) {
      pendingFollowUpByKey.set(key, { work, tenantKey, factsHash: options.factsHash });
    }
    return true;
  }
  if (inFlightByKey.size >= DAILY_BRIEF_MAX_GLOBAL_IN_FLIGHT) return false;
  if ((inFlightCountByTenant.get(tenantKey) ?? 0) >= DAILY_BRIEF_MAX_TENANT_IN_FLIGHT) return false;
  inFlightTenantByKey.set(key, tenantKey);
  inFlightCountByTenant.set(tenantKey, (inFlightCountByTenant.get(tenantKey) ?? 0) + 1);
  runDailyBriefWithFollowUp(key, work, options?.factsHash);
  return true;
}

export async function stopDailyBriefs(timeoutMs = 3_000): Promise<void> {
  dailyBriefShuttingDown = true;
  pendingFollowUpByKey.clear();
  if (inFlightByKey.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled([...inFlightByKey.values()]),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, timeoutMs));
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function resetDailyBriefShutdownForTests(): void {
  dailyBriefShuttingDown = false;
}

export async function waitDailyBriefInFlightForTests(key?: string): Promise<void> {
  if (key) {
    while (inFlightByKey.has(key)) {
      await inFlightByKey.get(key);
    }
    return;
  }
  while (inFlightByKey.size > 0) {
    await Promise.all([...inFlightByKey.values()]);
  }
}
