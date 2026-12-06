import { describe, expect, it } from 'vitest';
import { composeTaskInstructions, TASK_HISTORY_TURNS } from '../shared/mistTaskHistoryText';
import { createMistState } from '../shared/mistWorkspace';
import { agentQuery } from './agentRead';
import type { TokenPayload } from '../auth/service';

const actor = (): TokenPayload => ({
  userId: 'u1',
  email: 'mia@test.cn',
  roles: ['role-sales'],
  permissions: ['orders:read', 'relations:read', 'procurement:read', 'production:read', 'emails:read'],
  departmentIds: [],
  authorizationLoaded: true,
} as TokenPayload);

describe('built-in AI conversation continuity & business overview query', () => {
  it('retains running, waiting_human, failed, and long succeeded turns in task history', () => {
    const longReply = '订单汇总：' + 'SO-F-2026-0001 面料大货生产中。'.repeat(25);
    const composed = composeTaskInstructions([
      { state: 'succeeded', instructions: '帮我查一下最近订单', result: longReply },
      { state: 'running', instructions: '顺便把四张采购单核对一下', result: '', checkpoint: '正在核对 PO-2026-00002 至 00005 交期' },
      { state: 'waiting_human', instructions: '发给华鹿确认', result: '', questions: [{ text: '是否按 11 月 30 日交期发出？' }] },
      { state: 'failed', instructions: '导出明细', result: '本次执行已达轮次上限' },
    ], '继续刚才那个，按 11 月 30 日发');

    expect(TASK_HISTORY_TURNS).toBeGreaterThanOrEqual(6);
    expect(composed).toContain('【此前对话】');
    expect(composed).toContain('SO-F-2026-0001');
    expect(composed.length).toBeGreaterThan(700);
    expect(composed).toContain('正在核对 PO-2026-00002 至 00005 交期');
    expect(composed).toContain('是否按 11 月 30 日交期发出');
    expect(composed).toContain('本次执行已达轮次上限');
    expect(composed).toContain('【本次请求】\n继续刚才那个，按 11 月 30 日发');
  });

  it('finds orders when queried with generic Chinese terms like 订单 or 业务, and prioritizes core business over emails in overview', () => {
    const state = createMistState({ id: () => 'id', now: '2026-12-06T03:00:00Z', actorName: 'MIA' }, 'empty');
    state.orders.push({ id: 'ord-1', code: 'SO-F-2026-0001', customerId: 'c1', customer: 'Nordic Loom', owner: 'MIA', type: 'fabric', state: '生产中', amount: 50000, currency: 'USD', due: '2026-12-20', progress: 0, tone: 'accent' } as any);
    state.customers.push({ id: 'c1', code: 'C-01', name: 'Nordic Loom', country: 'SE', city: '', industry: '', owner: 'MIA', grade: 'A', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-01-01' });
    // Add 15 emails so naive ordering would fill limit=10 with emails only
    for (let i = 0; i < 15; i++) {
      state.email.messages.push({ id: `m-${i}`, subject: `Mail ${i}`, from: 'a@b.c', to: ['x@y.z'], accountId: 'acc', folder: 'inbox', date: '2026-12-06T00:00:00Z', body: '' } as any);
    }

    const byOrderWord = agentQuery(state, actor(), { type: 'order', q: '订单' });
    expect(byOrderWord.total).toBe(1);
    expect(byOrderWord.results[0].id).toBe('ord-1');

    const byUntypedOrderWord = agentQuery(state, actor(), { q: '业务 订单' });
    expect(byUntypedOrderWord.total).toBe(1);
    expect(byUntypedOrderWord.results[0].id).toBe('ord-1');

    const byBusinessOverview = agentQuery(state, actor(), { q: '业务' }) as any;
    expect(byBusinessOverview.countsByType).toMatchObject({ order: 1, customer: 1, email: 15 });
    expect(byBusinessOverview.results[0].type).toBe('order');
    expect(byBusinessOverview.results[1].type).toBe('customer');
  });
});
