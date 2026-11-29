import { expect, it } from 'vitest';
import type { MistOrder, MistState } from '../shared/mistWorkspace';
import { evaluateAutomation, type AutomationRecord } from './agentAutomations';
import { selectDueOrderScope, summarizeDueOrderScope } from './agentDueOrderScope';

const day = '2026-11-07', throughDay = '2026-11-10';
const now = Date.parse(day + 'T03:00:00Z');
const order = (id: string, due: string, state = '生产中') => ({ id, code: 'SIM-' + id, due, state }) as MistOrder;
const workspace = (orders: MistOrder[]) => ({ orders }) as MistState;

it('keeps every eligible order in one daily trigger without listing IDs in the task text', () => {
  const orders = Array.from({ length: 20 }, (_, index) => order(String(index).padStart(2, '0'), throughDay));
  const overdue = order('late', '2026-11-04');
  const visible = workspace([...orders, overdue, order('ended', day, '已完成')]);
  const rule: AutomationRecord = {
    schemaVersion: 1, id: 'due', workspaceId: 'demo', ownerId: 'u', ownerName: '模拟业务', version: 1,
    name: '交期核对', trigger: 'due_soon', time: '10:00', instructions: '核对授权订单交期', enabled: true,
    createdAt: '', updatedAt: '', seen: [], primed: false, runs: [],
  };
  const first = evaluateAutomation(rule, visible, now);
  expect(first.fire).toMatchObject({
    detail: '21 张订单交期临近', sources: [],
    dueOrderScope: { day, throughDay, orderIds: [overdue.id, ...orders.map(row => row.id)] },
  });
  expect(first.fire?.facts).toContain('21');
  expect(first.fire?.facts).not.toContain(overdue.code);
  expect(evaluateAutomation({ ...rule, ...first.next }, visible, now + 30000).fire).toBeUndefined();
  expect(summarizeDueOrderScope(first.fire!.dueOrderScope!, visible, 8)).toMatchObject({
    total: 21, overdueCount: 1, dueTodayCount: 0, upcomingCount: 20, changedCount: 0,
    byDay: [{ day: throughDay, count: 20 }],
    examples: [
      { id: 'late', code: 'SIM-late', due: '2026-11-04', state: '生产中', category: 'overdue' },
      ...orders.slice(0, 5).map(row => ({ id: row.id, category: 'upcoming' })),
    ],
  });
});

it('sorts by due day then ID and excludes the existing ended states, future dates and invalid dates', () => {
  const ended = ['已出运', '履约完成', '已完成', '已取消', '已作废', '待收尾款', '内部交付完成', '已交接'];
  const visible = workspace([
    order('z', day), order('a', day), order('late', '2026-11-06'), order('edge', throughDay),
    order('future', '2026-11-11'), order('invalid', '2026-02-31'),
    ...ended.map((state, index) => order('ended-' + index, '2026-11-04', state)),
  ]);
  expect(selectDueOrderScope(visible, day, throughDay)).toEqual({ day, throughDay, orderIds: ['late', 'a', 'z', 'edge'] });
});

it('reclassifies exact selected rows at the current revision without changing membership', () => {
  const scope = selectDueOrderScope(workspace([
    order('a', day), order('b', day), order('c', day),
    order('d', day), order('e', day), order('f', day),
  ]), day, throughDay);
  const current = workspace([
    order('a', '2026-11-02'), order('b', day), order('c', '2026-11-08'),
    order('d', day, '已出运'), order('e', '2026-11-12'), order('f', ''),
    order('new-visible', '2026-11-01'),
  ]);
  const summary = summarizeDueOrderScope(scope, current, 15);
  expect(summary).toEqual({
    day, throughDay, revision: 15, total: 6,
    overdueCount: 1, dueTodayCount: 1, upcomingCount: 1, changedCount: 3,
    byDay: [{ day, count: 1 }, { day: '2026-11-08', count: 1 }],
    examples: current.orders.slice(0, 6).map(({ id, code, due, state }, index) => ({
      id, code, due, state, category: ['overdue', 'due_today', 'upcoming', 'changed', 'changed', 'changed'][index],
    })),
  });
  expect(scope.orderIds).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
});

it('returns no summary when even a selected order beyond the example cap is no longer visible', () => {
  const orders = Array.from({ length: 7 }, (_, index) => order('selected-' + index, day));
  const scope = selectDueOrderScope(workspace(orders), day, throughDay);
  const current = workspace([...orders.slice(0, 6), { ...orders[6], id: 'other' }]);
  expect(summarizeDueOrderScope(scope, current, 20)).toBeUndefined();
});
