import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { MIST_DEMO_ACCOUNTS } from './mistAccounts';
import { pendingWeeklyArchive, teamReports, teamMembers, teamOverview, teamRow, teamWeeklyReport, teamWeeklyText, weekStartOf, type TeamTask } from './mistTeam';

const today = '2026-10-18';
function fixture() {
  let i = 0; const ctx = { id: () => `tm-${++i}`, now: '2026-10-18T02:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', members: MIST_DEMO_ACCOUNTS } as unknown as MistContext;
  let state = createMistState(ctx, 'demo');
  const run = (payload: Record<string, unknown>, c: Partial<MistContext> = {}) => { const r = applyMistCommand(state, { type: 'team.nudge', payload } as MistCommand, { ...ctx, ...c }); state = r.state; return r.result as { id: string }; };
  return { run, get state() { return state as MistState; } };
}
const dir = [{ id: 'a', name: '甲', groups: ['garment' as const] }, { id: 'b', name: '乙', groups: ['fabric' as const] }, { id: 'boss', name: '主管', groups: ['garment' as const] }, { id: 'c', name: '丙', groups: [] }];

describe('主管团队视角', () => {
  it('团队范围：全部成员（P4 业务员不分线；本线范围由数据范围决定）', () => {
    expect(teamMembers(dir, { id: 'boss', owner: false }).map(m => m.id)).toEqual(['a', 'b', 'boss', 'c']);
    expect(teamMembers(dir, { id: 'boss', owner: true }).map(m => m.id)).toEqual(['a', 'b', 'boss', 'c']);
    expect(teamMembers(dir, { id: 'c', owner: false }, 'fabric').map(m => m.id)).toEqual(['a', 'b', 'boss', 'c']);
  });
  it('每人在手：逾期/临近订单、逾期待办、逾期应收按币种、久未跟进客户，并按关注程度排序', () => {
    const f = fixture(), s = f.state;
    const sales = teamRow(s, { id: 'demo-sales', name: '顾言' }, today);
    expect(sales.orders.map(o => o.code)).toEqual(['SO-G-2026-018', 'SO-F-26-001', 'SO-G-2026-015']);
    expect(sales.orders.every(o => o.status === 'ontrack')).toBe(true);
    // Two overdue order tasks plus the CRM follow-up carried over from the converted show lead.
    expect(sales.tasks.filter(t => t.overdue).length).toBe(3);
    expect(sales.receivables.length).toBeGreaterThan(0);
    expect(sales.overdueReceivable.every(r => r.amount > 0)).toBe(true);
    expect(sales.attention).not.toBe('ok');
    // 已结清的订单不算在手；终止订单不算
    const order = s.orders.find(o => o.code === 'SO-G-2026-018')!;
    (order as any).governance = { ...(order as any).governance, status: 'cancelled' };
    expect(teamRow(s, { id: 'demo-sales', name: '顾言' }, today).orders.map(o => o.code)).not.toContain('SO-G-2026-018');
    // 前成员名下仍有业务：单独列出、最需关注
    s.customers[0].ownerId = 'gone'; s.customers[0].owner = '离职同事';
    const rows = teamOverview(s, MIST_DEMO_ACCOUNTS.map(a => ({ ...a })), { id: 'demo-reviewer', owner: true }, today);
    const gone = rows.find(r => r.id === 'gone')!;
    expect(gone).toMatchObject({ former: true, attention: 'bad', name: '离职同事' });
    expect(gone.reasons[0]).toContain('待交接');
    expect(rows.findIndex(r => r.attention === 'bad')).toBe(0);
  });
  it('督办：主管权限、派给在用成员的带期限待办；不能督办自己、不能重复、期限不能早于今天', () => {
    expect(mistCommandPermission({ type: 'team.nudge', payload: {} } as unknown as MistCommand)).toBe('relations:admin');
    const f = fixture(), order = f.state.orders.find(o => o.code === 'SO-G-2026-018')!;
    const target = { view: 'orders/detail', id: order.id };
    expect(() => f.run({ assigneeId: 'demo-reviewer', title: '核对交期', due: '2026-10-20', target })).toThrow('不能督办自己');
    expect(() => f.run({ assigneeId: 'demo-sales', title: '核对交期', due: '2026-10-17', target })).toThrow('不能早于今天');
    expect(() => f.run({ assigneeId: 'demo-sales', title: '核', due: '2026-10-20', target })).toThrow('2–60');
    expect(() => f.run({ assigneeId: 'demo-sales', title: '核对交期', due: '2026-10-20', target: { view: 'shipments', id: 'x' } })).toThrow('只能是订单');
    expect(() => f.run({ assigneeId: 'nobody', title: '核对交期', due: '2026-10-20', target })).toThrow('成员账号');
    const { id } = f.run({ assigneeId: 'demo-sales', title: '和工厂核对交期', due: '2026-10-20', note: '客户在问', target });
    const task = f.state.tasks.find(t => t.id === id) as TeamTask;
    expect(task).toMatchObject({ title: '督办：和工厂核对交期', kind: 'supervision', assigneeIds: ['demo-sales'], due: '2026-10-20', target, nudge: { byId: 'demo-reviewer', by: '周敏', note: '客户在问' } });
    expect(f.state.events[0]).toMatchObject({ entityType: 'order', entityId: order.id, actor: '周敏' });
    expect(() => f.run({ assigneeId: 'demo-sales', title: '再催一次', due: '2026-10-21', target })).toThrow('督办过');
    expect(teamRow(f.state, { id: 'demo-sales', name: '顾言' }, today).nudges.map(n => n.id)).toEqual([id]);
    const done = applyMistCommand(f.state, { type: 'task.complete', payload: { id, done: true } } as MistCommand, { id: () => 'z', now: '2026-10-18T03:00:00Z', actorName: '顾言', actorId: 'demo-sales' } as unknown as MistContext).state;
    expect(teamRow(done, { id: 'demo-sales', name: '顾言' }, today).nudges).toEqual([]);
  });
  it('周报：按周一至周日统计新单、出运、回款（到账日）、跟进与督办完成；当前快照单列；可生成文字版', () => {
    expect(weekStartOf('2026-10-18')).toBe('2026-10-12'); expect(weekStartOf('2026-10-12')).toBe('2026-10-12'); expect(weekStartOf('2026-10-11')).toBe('2026-10-05');
    const f = fixture(), order = f.state.orders.find(o => o.code === 'SO-G-2026-018')!;
    const { id } = f.run({ assigneeId: 'demo-sales', title: '和工厂核对交期', due: '2026-10-20', target: { view: 'orders/detail', id: order.id } });
    const s = applyMistCommand(f.state, { type: 'task.complete', payload: { id, done: true } } as MistCommand, { id: () => 'z', now: '2026-10-18T03:00:00Z', actorName: '顾言', actorId: 'demo-sales' } as unknown as MistContext).state;
    expect(s.tasks.find(t => t.id === id)).toMatchObject({ done: true, doneAt: '2026-10-18T03:00:00Z', doneBy: '顾言' });
    order.createdAt = '2026-10-13T02:00:00Z';
    const inv = s.invoices.find(i => i.orderId === order.id)!;
    s.receipts.push({ id: 'rc-w', code: 'RC-W', date: '2026-10-14', payer: 'x', amount: 100, remaining: 0, currency: inv.currency, ref: '', state: 'matched' });
    s.allocations.push({ id: 'al-w', receiptId: 'rc-w', invoiceId: inv.id, amount: 100, currency: inv.currency, createdAt: '2026-10-19T02:00:00Z', actor: '财务' });
    const dir = MIST_DEMO_ACCOUNTS.map(a => ({ ...a }));
    const week = teamWeeklyReport(s, dir, { id: 'demo-reviewer', owner: true }, '2026-10-12', today);
    const sales = week.rows.find(r => r.id === 'demo-sales')!;
    expect(sales.newOrders).toBeGreaterThanOrEqual(1);
    expect(sales.collected.find(c => c.currency === inv.currency)!.amount).toBeGreaterThanOrEqual(100);
    expect(sales).toMatchObject({ nudgesIn: 1, nudgesDone: 1, nudgesOpenLate: 0 });
    expect(week.asOf).toBe(today);
    const prev = teamWeeklyReport(s, dir, { id: 'demo-reviewer', owner: true }, '2026-10-05', today);
    expect(prev.rows.find(r => r.id === 'demo-sales')).toMatchObject({ nudgesIn: 0, nudgesDone: 0 });
    expect(prev.asOf).toBe('2026-10-11');
    const text = teamWeeklyText(week);
    expect(text).toContain('团队周报（2026-10-12 至 2026-10-18）');
    expect(text).toContain('· 顾言');
    // 取消完成后完成时间清除
    const undone = applyMistCommand(s, { type: 'task.complete', payload: { id, done: false } } as MistCommand, { id: () => 'y', now: '2026-10-18T04:00:00Z', actorName: '顾言', actorId: 'demo-sales' } as unknown as MistContext).state;
    expect(undone.tasks.find(t => t.id === id)!.doneAt).toBeUndefined();
  });
  it('周报存档：只存已结束、周一开头的周；同一人同一周只存一次；存后“我的工作”提醒消失', () => {
    expect(mistCommandPermission({ type: 'team.weekly.archive', payload: {} } as unknown as MistCommand)).toBe('relations:admin');
    const f = fixture();
    const arc = (weekStart: string, c: Partial<MistContext> = {}) => { const r = applyMistCommand(f.state, { type: 'team.weekly.archive', payload: { weekStart } } as MistCommand, { id: () => 'wr-1', now: '2026-10-19T01:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', members: MIST_DEMO_ACCOUNTS, ...c } as unknown as MistContext); return r; };
    expect(pendingWeeklyArchive(f.state, 'demo-reviewer', '2026-10-19')).toBe('2026-10-12');
    // fin10：只有当周有业务动态才提醒；10-05 那周补一条动态。
    expect(pendingWeeklyArchive({ ...f.state, events: f.state.events.filter(e => e.at >= '2026-10-12') }, 'demo-reviewer', '2026-10-18')).toBeNull();
    f.state.events.unshift({ id: 'wk-1005', entityType: 'order', entityId: 'x', actor: '业务员', at: '2026-10-07T02:00:00Z', text: '动态', fileIds: [] });
    expect(pendingWeeklyArchive(f.state, 'demo-reviewer', '2026-10-18')).toBe('2026-10-05');
    expect(() => arc('2026-10-13')).toThrow('周一');
    expect(() => arc('2026-10-19')).toThrow('还没结束');
    expect(() => arc('2026-10-12', { members: undefined })).toThrow('成员');
    const r = arc('2026-10-12');
    const saved = teamReports(r.state);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ weekStart: '2026-10-12', weekEnd: '2026-10-18', generatedBy: '周敏', generatedById: 'demo-reviewer', scope: '全部成员（管理业务线：面料、成衣）' });
    expect(saved[0].text).toContain('团队周报 · 全部成员（管理业务线：面料、成衣）');
    expect(saved[0].report.rows.some(x => x.id === 'demo-sales')).toBe(true);
    expect(pendingWeeklyArchive(r.state, 'demo-reviewer', '2026-10-19')).toBeNull();
    expect(pendingWeeklyArchive(r.state, 'demo-buyer', '2026-10-19')).toBe('2026-10-12');
    expect(() => applyMistCommand(r.state, { type: 'team.weekly.archive', payload: { weekStart: '2026-10-12' } } as MistCommand, { id: () => 'wr-2', now: '2026-10-19T02:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', members: MIST_DEMO_ACCOUNTS } as unknown as MistContext)).toThrow('已于');
  });
  it('S6: 周报存档拒绝非法日历日，冲突提示用上海业务日，并按作者独立上限避免互挤删除他人存档', () => {
    const f = fixture();
    expect(() => applyMistCommand(f.state, { type: 'team.weekly.archive', payload: { weekStart: '2026-02-30' } } as MistCommand, { id: () => 'wr-bad', now: '2026-10-19T01:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', members: MIST_DEMO_ACCOUNTS } as unknown as MistContext)).toThrow('周一');
    // generatedAt = 2026-10-18T18:00:00Z -> 上海 2026-10-19
    const first = applyMistCommand(f.state, { type: 'team.weekly.archive', payload: { weekStart: '2026-10-12' } } as MistCommand, { id: () => 'wr-tz', now: '2026-10-18T18:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', members: MIST_DEMO_ACCOUNTS } as unknown as MistContext);
    expect(() => applyMistCommand(first.state, { type: 'team.weekly.archive', payload: { weekStart: '2026-10-12' } } as MistCommand, { id: () => 'wr-tz-2', now: '2026-10-19T02:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', members: MIST_DEMO_ACCOUNTS } as unknown as MistContext)).toThrow('已于 2026-10-19 存档');
    // 预置甲 520 条 + 乙 2 条：甲再存 1 条仅裁剪甲最早 1 条，乙的存档全部保留
    const seeded = {
      ...f.state,
      teamReports: [
        { id: 'other-1', weekStart: '2020-01-06', weekEnd: '2020-01-12', generatedAt: '2020-01-13T00:00:00Z', generatedById: 'demo-buyer', generatedBy: '沈禾', scope: '全部成员', report: {} as any, text: '' },
        ...Array.from({ length: 520 }, (_, i) => ({
          id: `mine-${i}`, weekStart: `2000-01-${String((i % 28) + 1).padStart(2, '0')}`, weekEnd: '2000-01-07',
          generatedAt: '2000-01-08T00:00:00Z', generatedById: 'demo-reviewer', generatedBy: '周敏', scope: '全部成员', report: {} as any, text: '',
        })),
        { id: 'other-2', weekStart: '2020-01-13', weekEnd: '2020-01-19', generatedAt: '2020-01-20T00:00:00Z', generatedById: 'demo-buyer', generatedBy: '沈禾', scope: '全部成员', report: {} as any, text: '' },
      ],
    } as MistState;
    const afterMine = applyMistCommand(seeded, { type: 'team.weekly.archive', payload: { weekStart: '2026-10-12' } } as MistCommand, { id: () => 'mine-new', now: '2026-10-19T02:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', members: MIST_DEMO_ACCOUNTS } as unknown as MistContext);
    const reports = teamReports(afterMine.state);
    expect(reports.filter(r => r.generatedById === 'demo-buyer').map(r => r.id)).toEqual(['other-1', 'other-2']);
    const mine = reports.filter(r => r.generatedById === 'demo-reviewer');
    expect(mine).toHaveLength(520);
    expect(mine.some(r => r.id === 'mine-0')).toBe(false);
    expect(mine.at(-1)?.id).toBe('mine-new');
  });
  it('R2 S6: 倒序补存按 weekStart 升序淘汰最旧周而不误删最新周，并强制全局 2000 条硬上限', () => {
    const f = fixture();
    const wk = (n: number) => new Date(Date.UTC(2015, 0, 5 + n * 7)).toISOString().slice(0, 10);
    // 数组头部是较新周（2026-10-05），尾部是最旧周（2015-...）
    const descMine = Array.from({ length: 520 }, (_, i) => ({
      id: `desc-${i}`, weekStart: i === 0 ? '2026-10-05' : wk(518 - i), weekEnd: '2026-10-11',
      generatedAt: '2026-10-06T00:00:00Z', generatedById: 'demo-reviewer', generatedBy: '周敏', scope: '全部成员', report: {} as any, text: '',
    }));
    const res1 = applyMistCommand(
      { ...f.state, teamReports: descMine } as MistState,
      { type: 'team.weekly.archive', payload: { weekStart: '2026-10-12' } } as MistCommand,
      { id: () => 'newest', now: '2026-10-19T02:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', members: MIST_DEMO_ACCOUNTS } as unknown as MistContext,
    );
    const mine1 = teamReports(res1.state);
    expect(mine1).toHaveLength(520);
    // 头部最新周 desc-0 (2026-10-05) 必须保留，最旧 weekStart desc-519 必须被淘汰
    expect(mine1.some(r => r.id === 'desc-0')).toBe(true);
    expect(mine1.some(r => r.id === 'desc-519')).toBe(false);
    expect(mine1.some(r => r.id === 'newest')).toBe(true);

    // 全局硬上限 2000（Wave AA2-08 隔离加固）：多作者共 2000 条时绝不跨作者淘汰他人周报；仅可淘汰当前作者自身最旧周，若无自身旧周则以 LIMIT_EXCEEDED 拒绝
    const globalOtherOnly = Array.from({ length: 2000 }, (_, i) => ({
      id: `g-${i}`, weekStart: i === 0 ? '2026-10-05' : wk(i % 400), weekEnd: '2026-10-11',
      generatedAt: '2020-01-01T00:00:00Z', generatedById: `author-${i % 10}`, generatedBy: `主管${i % 10}`, scope: '全部成员', report: {} as any, text: '',
    }));
    expect(() => applyMistCommand(
      { ...f.state, teamReports: globalOtherOnly } as MistState,
      { type: 'team.weekly.archive', payload: { weekStart: '2026-10-12' } } as MistCommand,
      { id: () => 'g-new', now: '2026-10-19T02:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', members: MIST_DEMO_ACCOUNTS } as unknown as MistContext,
    )).toThrow(/全公司上限/);

    const globalWithOwnOldest = globalOtherOnly.map((row, idx) => (
      idx === 1500
        ? { ...row, id: 'own-oldest', weekStart: '2000-01-03', generatedById: 'demo-reviewer', generatedBy: '周敏' }
        : row
    ));
    const res2 = applyMistCommand(
      { ...f.state, teamReports: globalWithOwnOldest } as MistState,
      { type: 'team.weekly.archive', payload: { weekStart: '2026-10-12' } } as MistCommand,
      { id: () => 'g-new', now: '2026-10-19T02:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', members: MIST_DEMO_ACCOUNTS } as unknown as MistContext,
    );
    const all2 = teamReports(res2.state);
    expect(all2).toHaveLength(2000);
    expect(all2.some(r => r.id === 'own-oldest')).toBe(false);
    expect(all2.some(r => r.id === 'g-0')).toBe(true);
    expect(all2.some(r => r.id === 'g-new')).toBe(true);
  });
});
