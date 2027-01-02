import { ui } from '../../../../services/interfaceLanguage';
import { isCalendarDay, shiftCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import type { MistCalendarEvent, MistState, MistTarget } from '../../../../server/src/shared/mistWorkspace';
import type { View } from '../../../../types';
import { canOpenMistView } from '../routeAccess';
import { isRiskSourceHidden } from './riskPrivacy';
import { hiddenSideContactData, messageTouchesHiddenSide } from '../pages/ConfirmationEmailPicker';

export type CalendarTargetVisibilityContext = {
  state?: MistState | null;
  hiddenSections?: ReadonlySet<string>;
  canAccessView?: (view: View) => boolean;
  hasPermission?: (permission: string) => boolean;
  platformOperator?: boolean;
  platformCompany?: boolean;
  canReadCustomers?: boolean;
  canReadSuppliers?: boolean;
};

const CALENDAR_TARGET_SCOPE: Partial<Record<string, { perms?: readonly string[]; hiddenKey?: string }>> = {
  development: { perms: ['products:read'], hiddenKey: 'products' },
  products: { perms: ['products:read'], hiddenKey: 'products' },
  samples: { perms: ['products:read'], hiddenKey: 'products' },
  orders: { perms: ['orders:read'], hiddenKey: 'orders' },
  'production-board': { perms: ['production:read'], hiddenKey: 'production' },
  procurement: { perms: ['procurement:read'], hiddenKey: 'procurement' },
  'qc-workbench': { perms: ['qc:read'], hiddenKey: 'qc' },
  inventory: { perms: ['inventory:read'], hiddenKey: 'inventory' },
  shipments: { perms: ['shipments:read'], hiddenKey: 'shipments' },
  'document-center': { perms: ['customs:read'], hiddenKey: 'customs' },
  relations: { perms: ['relations:read'], hiddenKey: 'relations' },
  suppliers: { perms: ['suppliers:read'], hiddenKey: 'suppliers' },
  quotations: { perms: ['quotations:read'], hiddenKey: 'quotations' },
  marketing: { perms: ['marketing:read'], hiddenKey: 'marketing' },
  seasons: { perms: ['seasons:read'], hiddenKey: 'seasons' },
  invoices: { perms: ['invoices:read'], hiddenKey: 'receivables' },
  bom: { perms: ['bom:read'], hiddenKey: 'bom' },
  pricing: { perms: ['pricing:read'], hiddenKey: 'pricing' },
  claims: { perms: ['aftersales:read'], hiddenKey: 'claims' },
  risks: { perms: ['risk:read'], hiddenKey: 'risks' },
  emails: { perms: ['emails:read'], hiddenKey: 'email' },
  hr: { perms: ['hr:read'], hiddenKey: 'employees' },
  reports: { perms: ['reports:read'], hiddenKey: 'reportSchedules' },
  assistant: { perms: ['ai:chat'], hiddenKey: 'assistant' },
};

/** 统一判定首页与日历的业务目标是否对当前账号可见且可打开（对齐 MIST_READ_SECTIONS、hidden 分区与风险来源门禁）。 */
export function canOpenCalendarTarget(
  target: MistTarget | undefined,
  ctx: CalendarTargetVisibilityContext,
): boolean {
  if (!target) return true;
  const hasPerm = typeof ctx.hasPermission === 'function' ? ctx.hasPermission : () => true;
  if (
    !canOpenMistView(
      target,
      {
        canAccessView: view => !ctx.canAccessView || ctx.canAccessView(view),
        platformOperator: Boolean(ctx.platformOperator),
        platformCompany: Boolean(ctx.platformCompany),
        hasPermission: hasPerm,
        hiddenSections: ctx.hiddenSections,
      },
      false,
    )
  ) {
    return false;
  }
  const base = target.view.split('/')[0];
  const hiddenSections = ctx.hiddenSections;
  const canReadCustomers = ctx.canReadCustomers ?? hasPerm('relations:read');
  const canReadSuppliers = ctx.canReadSuppliers ?? hasPerm('suppliers:read');
  if (base === 'payment-vouchers') {
    if (target.section === 'accounts') {
      return !hiddenSections?.has('bankAccounts') && hasPerm('vouchers:write');
    }
    if (target.section === 'payables' || target.section?.startsWith('payables:')) {
      return !hiddenSections?.has('payables') && hasPerm('invoices:read') && hasPerm('vouchers:read');
    }
    return !hiddenSections?.has('receipts') && hasPerm('invoices:read') && hasPerm('vouchers:read');
  }
  if (base === 'customs') {
    if (target.section === 'rebate') {
      return !hiddenSections?.has('exportRebate') && hasPerm('tax:read');
    }
    return !hiddenSections?.has('customs') && hasPerm('customs:read');
  }
  if (base === 'crm') {
    if (hiddenSections?.has('relations') || !hasPerm('relations:read')) return false;
    if (target.section === 'opportunities' || target.section === 'followups') {
      return !hiddenSections?.has('crm') && hasPerm('crm:read');
    }
    return true;
  }
  if (base === 'relations' && target.id && ctx.state) {
    const rel = ctx.state.market?.relations?.find(r => r.id === target.id);
    if (rel) {
      const isSup = Boolean(rel.supplierId || rel.category === 'Supplier');
      const isCust = Boolean(rel.customerId || rel.category === 'Customer');
      if (isSup && !isCust) return canReadSuppliers && !hiddenSections?.has('suppliers');
      if (isCust && !isSup) return canReadCustomers && !hiddenSections?.has('relations');
      if (isSup && isCust) return (canReadCustomers && !hiddenSections?.has('relations')) || (canReadSuppliers && !hiddenSections?.has('suppliers'));
    } else if (!canReadCustomers || !canReadSuppliers || hiddenSections?.has('relations') || hiddenSections?.has('suppliers')) {
      return false;
    }
  }
  const rule = CALENDAR_TARGET_SCOPE[base];
  if (rule?.hiddenKey && hiddenSections?.has(rule.hiddenKey)) return false;
  if (rule?.perms?.some(perm => !hasPerm(perm))) return false;
  if (base === 'emails' && target.id && (!canReadCustomers || !canReadSuppliers) && ctx.state) {
    const hiddenSide = hiddenSideContactData(ctx.state, canReadCustomers, canReadSuppliers);
    const msg = ctx.state.email?.messages?.find(m => m.id === target.id);
    if (msg) {
      if (messageTouchesHiddenSide(ctx.state, msg, canReadCustomers, canReadSuppliers, hiddenSide)) return false;
    } else {
      const isAccountOrTemplate = Boolean(
        (ctx.state.email?.accounts || []).some(a => a.id === target.id)
        || (ctx.state.email?.templates || []).some(t => t.id === target.id),
      );
      if (!isAccountOrTemplate) return false;
    }
  }
  if (base === 'risks') {
    if (target.id) {
      const riskRow = ctx.state?.platform?.risks?.find(r => r.id === target.id);
      if (riskRow && isRiskSourceHidden(ctx.state, riskRow.source, { canReadCustomers, canReadSuppliers }, riskRow.signalKey)) return false;
      if (!riskRow && (isRiskSourceHidden(ctx.state, undefined, { canReadCustomers, canReadSuppliers }, target.id) || !canReadCustomers || !canReadSuppliers)) return false;
    }
  }
  return true;
}

export const MAX_REPEAT_OCCURRENCES = 2000;
export type ExpandRepeatsOptions = {
  /** Only expand occurrences up to this YYYY-MM-DD (inclusive). */
  rangeEnd?: string;
  /** Hard safety ceiling per repeating event to guard against runaway loops. */
  maxOccurrences?: number;
};
export type ExpandRepeatsResult = {
  events: MistCalendarEvent[];
  truncated: boolean;
  truncatedEventIds: string[];
};
export type DerivedCalendarOptions = {
  canReadSeasons?: boolean;
};

/**
 * mar45：季节里程碑与展会日期按读取时派生进日历与「今日安排」，不另存日程，季节或展会改期后自动同步。
 * 派生项 id 以 `derived:` 开头，只读，点开回到季节或展会。
 */
export function derivedCalendarEvents(
  state: MistState | null | undefined,
  options?: DerivedCalendarOptions,
): MistCalendarEvent[] {
  if (options?.canReadSeasons === false) return [];
  const m = state?.market; if (!m) return [];
  const out: MistCalendarEvent[] = [];
  for (const season of m.seasons || []) for (const [i, ms] of (season.milestones || []).entries()) if (ms.date) out.push({ id: `derived:season:${season.id}:${i}`, title: `${season.name} · ${ms.label}`, date: ms.date, time: '00:00', note: '', target: { view: 'seasons', id: season.id } } as MistCalendarEvent);
  for (const show of m.shows || []) if (show.status !== 'Cancelled' && show.startDate) out.push({
    id: `derived:show:${show.id}`,
    title: show.endDate && show.endDate !== show.startDate
      ? ui`展会 · ${show.name}（至 ${show.endDate}）`
      : ui`展会 · ${show.name}`,
    date: show.startDate,
    time: '00:00',
    note: show.location,
    target: { view: 'seasons', id: show.id, section: 'shows' },
  } as MistCalendarEvent);
  return out;
}
export const isDerivedCalendarEvent = (event: Pick<MistCalendarEvent, 'id' | 'sourceTaskId'>) => !!event.sourceTaskId || event.id.startsWith('derived:');
/** mar60：重复日程按读取时展开，后续各次 id 带 `@日期`，编辑时回到原日程。 */
export const addCalendarMonths = (day: string, n: number) => {
  if (!isCalendarDay(day) || !Number.isFinite(n)) return '';
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + Math.trunc(n), 1));
  if (!Number.isFinite(t.getTime())) return '';
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return Number.isFinite(t.getTime()) ? t.toISOString().slice(0, 10) : '';
};
export function expandRepeatsWithMeta(events: MistCalendarEvent[], options?: ExpandRepeatsOptions): ExpandRepeatsResult {
  const out: MistCalendarEvent[] = [];
  const truncatedEventIds: string[] = [];
  const limit = Math.max(1, options?.maxOccurrences ?? MAX_REPEAT_OCCURRENCES);
  const rangeEnd = options?.rangeEnd && isCalendarDay(options.rangeEnd) ? options.rangeEnd : undefined;
  for (const e of events) {
    out.push(e);
    if (!e.repeat) continue;
    if (!isCalendarDay(e.date) || !isCalendarDay(e.repeat.until)) continue;
    const effectiveEnd = rangeEnd && rangeEnd < e.repeat.until ? rangeEnd : e.repeat.until;
    if (effectiveEnd < e.date) continue;
    for (let i = 1; ; i++) {
      const day = e.repeat.every === 'week' ? shiftCalendarDay(e.date, i * 7) : addCalendarMonths(e.date, i);
      if (!day || day > effectiveEnd) break;
      if (i >= limit) {
        truncatedEventIds.push(e.id);
        break;
      }
      out.push({ ...e, id: `${e.id}@${day}`, date: day });
    }
  }
  return { events: out, truncated: truncatedEventIds.length > 0, truncatedEventIds };
}
export function expandRepeats(events: MistCalendarEvent[], options?: ExpandRepeatsOptions): MistCalendarEvent[] {
  return expandRepeatsWithMeta(events, options).events;
}
export const calendarSourceId = (id: string) => id.split('@')[0];
/** 个人日程只给本人与参与人。 */
export const calendarVisibleTo = (event: MistCalendarEvent, me: string) => !event.ownerId || event.ownerId === me || !!event.participants?.some(p => p.id === me);
export function calendarWithDerivedMeta(state: MistState | null | undefined, options?: ExpandRepeatsOptions & DerivedCalendarOptions): ExpandRepeatsResult {
  const expanded = expandRepeatsWithMeta(state?.calendar || [], options);
  return { events: [...expanded.events, ...derivedCalendarEvents(state, options)], truncated: expanded.truncated, truncatedEventIds: expanded.truncatedEventIds };
}
export const calendarWithDerived = (state: MistState | null | undefined, options?: ExpandRepeatsOptions & DerivedCalendarOptions) => calendarWithDerivedMeta(state, options).events;
