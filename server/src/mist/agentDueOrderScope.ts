import { createHash } from 'node:crypto';
import { isCalendarDay } from '../shared/mistBusinessClock';
import type { MistOrder, MistState } from '../shared/mistWorkspace';

export const DUE_SOON_DAYS = 3;
const EXAMPLE_LIMIT = 6;
const ENDED_ORDER_STATES = new Set(['已出运', '履约完成', '已完成', '已取消', '已作废', '待收尾款', '内部交付完成', '已交接']);

export type DueOrderScope = { day: string; throughDay: string; orderIds: string[] };

// Older runtimes must fail closed because they cannot verify the scoped membership.
export function bindDueOrderScopeHash(sourceHash: string, scope?: DueOrderScope): string {
  return scope ? 'due-order-scope:' + createHash('sha256').update(JSON.stringify([sourceHash, scope])).digest('hex') : sourceHash;
}
type DueOrderCategory = 'overdue' | 'due_today' | 'upcoming' | 'changed';
export type DueOrderSummary = {
  day: string;
  throughDay: string;
  revision: number;
  total: number;
  overdueCount: number;
  dueTodayCount: number;
  upcomingCount: number;
  changedCount: number;
  byDay: Array<{ day: string; count: number }>;
  examples: Array<Pick<MistOrder, 'id' | 'code' | 'due' | 'state'> & { category: DueOrderCategory }>;
};

function eligibleDueDay(order: MistOrder): string | undefined {
  if (ENDED_ORDER_STATES.has(order.state) || typeof order.due !== 'string') return;
  const day = order.due.slice(0, 10);
  if (isCalendarDay(day)) return day;
}

const compareText = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

/** Freeze the selected membership at trigger time from the rule owner's projected workspace. */
export function selectDueOrderScope(state: MistState, day: string, throughDay: string): DueOrderScope {
  const selected = (state.orders ?? []).flatMap(order => {
    const due = eligibleDueDay(order);
    return due && due <= throughDay ? [{ id: order.id, due }] : [];
  });
  selected.sort((left, right) => compareText(left.due, right.due) || compareText(left.id, right.id));
  return { day, throughDay, orderIds: selected.map(order => order.id) };
}

/** Summarize the original membership against one current authorized workspace revision. */
export function summarizeDueOrderScope(scope: DueOrderScope, state: MistState, revision: number): DueOrderSummary | undefined {
  const byId = new Map((state.orders ?? []).map(order => [order.id, order]));
  const counts: Record<DueOrderCategory, number> = { overdue: 0, due_today: 0, upcoming: 0, changed: 0 };
  const dayCounts = new Map<string, number>();
  const examples: DueOrderSummary['examples'] = [];
  for (const id of scope.orderIds) {
    const order = byId.get(id);
    if (!order) return undefined;
    const due = eligibleDueDay(order);
    let category: DueOrderCategory = 'changed';
    if (due && due <= scope.throughDay) {
      category = due < scope.day ? 'overdue' : due === scope.day ? 'due_today' : 'upcoming';
      if (due >= scope.day) dayCounts.set(due, (dayCounts.get(due) ?? 0) + 1);
    }
    counts[category]++;
    if (examples.length < EXAMPLE_LIMIT) examples.push({ id, code: order.code, due: order.due, state: order.state, category });
  }
  const byDay = [...dayCounts].sort(([left], [right]) => compareText(left, right))
    .slice(0, DUE_SOON_DAYS + 1).map(([day, count]) => ({ day, count }));
  return {
    day: scope.day, throughDay: scope.throughDay, revision, total: scope.orderIds.length,
    overdueCount: counts.overdue, dueTodayCount: counts.due_today, upcomingCount: counts.upcoming, changedCount: counts.changed,
    byDay, examples,
  };
}
