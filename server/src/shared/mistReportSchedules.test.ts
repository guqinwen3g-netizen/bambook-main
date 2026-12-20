import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { dueReportSchedules, readReportSchedules, reportSchedulePeriod } from './mistReportSchedules';

function fixture(now = '2026-11-04T02:00:00Z') {
  let n = 0; const ctx = (actorId = 'a', at = now): MistContext => ({ id: () => `rs-${++n}`, now: at, actorName: actorId === 'a' ? '林舒' : '顾言', actorId } as MistContext);
  let state: MistState = createMistState(ctx(), 'empty');
  const run = (command: { type: string; payload: unknown }, actorId = 'a', at = now) => { const r = applyMistCommand(state, command as MistCommand, ctx(actorId, at)); state = r.state; return r.result as any; };
  return { run, get state() { return state; } };
}

describe('fin63 报表定时发送', () => {
  it('按报表类型分权限；资金月报与毛利只给报表管理者', () => {
    expect(mistCommandPermission({ type: 'report.schedule.save', payload: { kind: 'aging' } } as any)).toBe('reports:read');
    expect(mistCommandPermission({ type: 'report.schedule.save', payload: { kind: 'cash' } } as any)).toBe('reports:admin');
    expect(mistCommandPermission({ type: 'report.schedule.save', payload: { kind: 'margin' } } as any)).toBe('reports:admin');
  });
  it('每周 / 每月的本期与到期日', () => {
    // 2026-11-04 是星期三
    expect(reportSchedulePeriod({ every: 'week', day: 1 }, '2026-11-04')).toEqual({ period: '2026-11-02', due: '2026-11-02' });
    expect(reportSchedulePeriod({ every: 'week', day: 3 }, '2026-11-04')).toEqual({ period: '2026-11-04', due: '2026-11-04' });
    expect(reportSchedulePeriod({ every: 'week', day: 5 }, '2026-11-04')).toEqual({ period: '2026-10-30', due: '2026-10-30' });
    expect(reportSchedulePeriod({ every: 'month', day: 1 }, '2026-11-04')).toEqual({ period: '2026-11', due: '2026-11-01' });
    expect(reportSchedulePeriod({ every: 'month', day: 20 }, '2026-01-04')).toEqual({ period: '2025-12', due: '2025-12-20' });
  });
  it('订阅后到期才列为待发，登记已发后本期消失，下期再出现；只能管本人的订阅', () => {
    const f = fixture('2026-11-02T02:00:00Z');
    expect(() => f.run({ type: 'report.schedule.save', payload: { kind: 'aging', every: 'week', day: 1, to: 'boss@example' } })).toThrow('邮箱格式');
    expect(() => f.run({ type: 'report.schedule.save', payload: { kind: 'aging', every: 'month', day: 30, to: 'boss@example.com' } })).toThrow('1–28');
    const id = f.run({ type: 'report.schedule.save', payload: { kind: 'aging', every: 'week', day: 1, to: 'boss@example.com；cfo@example.com', note: '周一早会用' } }, 'a', '2026-11-02T02:00:00Z').id;
    expect(readReportSchedules(f.state)[0]).toMatchObject({ ownerId: 'a', to: 'boss@example.com, cfo@example.com', active: true });
    expect(dueReportSchedules(f.state, 'a', '2026-11-02').map(x => x.period)).toEqual(['2026-11-02']);
    expect(dueReportSchedules(f.state, 'b', '2026-11-02')).toEqual([]);
    expect(() => f.run({ type: 'report.schedule.sent', payload: { id, period: '2026-11-02' } }, 'b', '2026-11-02T03:00:00Z')).toThrow('本人');
    expect(() => f.run({ type: 'report.schedule.sent', payload: { id, period: '2026-10-26' } }, 'a', '2026-11-02T03:00:00Z')).toThrow('期次');
    f.run({ type: 'report.schedule.sent', payload: { id, period: '2026-11-02' } }, 'a', '2026-11-02T03:00:00Z');
    expect(dueReportSchedules(f.state, 'a', '2026-11-05')).toEqual([]);
    expect(dueReportSchedules(f.state, 'a', '2026-11-09').map(x => x.period)).toEqual(['2026-11-09']);
    f.run({ type: 'report.schedule.stop', payload: { id } });
    expect(dueReportSchedules(f.state, 'a', '2026-11-09')).toEqual([]);
  });
  it('新建当天之前的期次不补发', () => {
    const f = fixture('2026-11-04T02:00:00Z');
    f.run({ type: 'report.schedule.save', payload: { kind: 'orders', every: 'week', day: 1, to: 'pm@example.com' } });
    expect(dueReportSchedules(f.state, 'a', '2026-11-04')).toEqual([]);
    expect(dueReportSchedules(f.state, 'a', '2026-11-09')).toHaveLength(1);
  });
  it('S4: createdAt 按上海业务日比较，消除 UTC 00:00–08:00 少算一天', () => {
    // 2026-11-03T18:00:00Z = 上海 2026-11-04 02:00（周三）；若用 UTC slice 会误判为 2026-11-03（周二）
    const f = fixture('2026-11-03T18:00:00Z');
    f.run({ type: 'report.schedule.save', payload: { kind: 'orders', every: 'week', day: 2, to: 'pm@example.com' } });
    expect(dueReportSchedules(f.state, 'a', '2026-11-04')).toEqual([]);
    expect(dueReportSchedules(f.state, 'a', '2026-11-10').map(x => x.due)).toEqual(['2026-11-10']);
  });
  it('S4: 重激活已停用旧订阅同样计入每人 20 条上限', () => {
    const f = fixture('2026-11-04T02:00:00Z');
    const stoppedId = f.run({ type: 'report.schedule.save', payload: { kind: 'sales', every: 'week', day: 1, to: 'a@example.com' } }).id;
    f.run({ type: 'report.schedule.stop', payload: { id: stoppedId } });
    for (let i = 0; i < 20; i++) {
      f.run({ type: 'report.schedule.save', payload: { kind: 'sales', every: 'week', day: 1, to: `u${i}@example.com` } });
    }
    expect(() => f.run({ type: 'report.schedule.save', payload: { id: stoppedId, kind: 'sales', every: 'week', day: 1, to: 'a@example.com' } })).toThrow('最多 20 个');
    // 修改已激活订阅自身仍允许
    const activeId = readReportSchedules(f.state).find(x => x.active)!.id;
    expect(() => f.run({ type: 'report.schedule.save', payload: { id: activeId, kind: 'aging', every: 'week', day: 2, to: 'updated@example.com' } })).not.toThrow();
  });
  it('S4: 降级失去 reports:admin 后拒绝改写或标记已发旧 cash/margin 订阅，仍允许停用', () => {
    let n = 0;
    const makeCtx = (canAdmin: boolean): MistContext => ({
      id: () => `rs-perm-${++n}`,
      now: '2026-11-02T02:00:00Z',
      actorName: '林舒',
      actorId: 'a',
      can: (scope: string) => scope === 'reports:read' || (canAdmin && scope === 'reports:admin'),
    } as MistContext);
    let state: MistState = createMistState(makeCtx(true), 'empty');
    const created = applyMistCommand(state, { type: 'report.schedule.save', payload: { kind: 'cash', every: 'week', day: 1, to: 'cfo@example.com' } } as MistCommand, makeCtx(true));
    state = created.state;
    const cashId = (created.result as { id: string }).id;
    // 降级后：新建 cash、把旧 cash 改为 sales、标记旧 cash 已发均被 FORBIDDEN 拦截
    expect(() => applyMistCommand(state, { type: 'report.schedule.save', payload: { kind: 'margin', every: 'week', day: 1, to: 'cfo@example.com' } } as MistCommand, makeCtx(false))).toThrow('报表管理权限');
    expect(() => applyMistCommand(state, { type: 'report.schedule.save', payload: { id: cashId, kind: 'sales', every: 'week', day: 1, to: 'cfo@example.com' } } as MistCommand, makeCtx(false))).toThrow('报表管理权限');
    expect(() => applyMistCommand(state, { type: 'report.schedule.sent', payload: { id: cashId, period: '2026-11-02' } } as MistCommand, makeCtx(false))).toThrow('报表管理权限');
    // 停用本人旧订阅仍允许，避免降级后残留到期提醒
    const stopped = applyMistCommand(state, { type: 'report.schedule.stop', payload: { id: cashId } } as MistCommand, makeCtx(false));
    expect(readReportSchedules(stopped.state)[0].active).toBe(false);
  });
  it('R2 S4: c.can 缺省失败关闭，dueReportSchedules(canAdmin=false) 排除 cash/margin', () => {
    let n = 0;
    const adminCtx = (): MistContext => ({ id: () => `rs-fc-${++n}`, now: '2026-11-02T02:00:00Z', actorName: '林舒', actorId: 'a', can: () => true } as MistContext);
    const noCanCtx = (): MistContext => ({ id: () => `rs-fc-${++n}`, now: '2026-11-02T02:00:00Z', actorName: '林舒', actorId: 'a' } as MistContext);
    let state: MistState = createMistState(adminCtx(), 'empty');
    // 缺省 c.can 时拒绝新建 cash/margin
    expect(() => applyMistCommand(state, { type: 'report.schedule.save', payload: { kind: 'cash', every: 'week', day: 1, to: 'cfo@example.com' } } as MistCommand, noCanCtx())).toThrow('报表管理权限');
    const c = applyMistCommand(state, { type: 'report.schedule.save', payload: { kind: 'cash', every: 'week', day: 1, to: 'cfo@example.com' } } as MistCommand, adminCtx());
    state = c.state;
    const cashId = (c.result as { id: string }).id;
    state = applyMistCommand(state, { type: 'report.schedule.save', payload: { kind: 'sales', every: 'week', day: 1, to: 'sales@example.com' } } as MistCommand, adminCtx()).state;
    // 缺省 c.can 时拒绝改写旧 cash 及标记 sent
    expect(() => applyMistCommand(state, { type: 'report.schedule.save', payload: { id: cashId, kind: 'sales', every: 'week', day: 1, to: 'sales@example.com' } } as MistCommand, noCanCtx())).toThrow('报表管理权限');
    expect(() => applyMistCommand(state, { type: 'report.schedule.sent', payload: { id: cashId, period: '2026-11-02' } } as MistCommand, noCanCtx())).toThrow('报表管理权限');
    // dueReportSchedules(canAdmin=false) 仅返回非管理报表
    expect(dueReportSchedules(state, 'a', '2026-11-02', true).map(x => x.schedule.kind)).toEqual(['cash', 'sales']);
    expect(dueReportSchedules(state, 'a', '2026-11-02', false).map(x => x.schedule.kind)).toEqual(['sales']);
  });
  it('W160: 停用订阅拒绝登记已发，收件人严禁非字符串/控制符/超长，note 安全截断不撕裂代理对', () => {
    const f = fixture('2026-11-02T02:00:00Z');
    expect(() => f.run({ type: 'report.schedule.save', payload: { kind: 'aging', every: 'week', day: 1, to: { toString: () => 'x@example.com' } } })).toThrow('收件人邮箱');
    expect(() => f.run({ type: 'report.schedule.save', payload: { kind: 'aging', every: 'week', day: 1, to: 'a@example.com\r\nbcc:b@example.com' } })).toThrow('控制字符');
    expect(() => f.run({ type: 'report.schedule.save', payload: { kind: 'aging', every: 'week', day: 1, to: `${'a'.repeat(245)}@example.com` } })).toThrow('邮箱格式无效');
    expect(() => f.run({ type: 'report.schedule.save', payload: { kind: 'aging', every: 'week', day: 1, to: 'a'.repeat(5201) } })).toThrow('输入过长');
    expect(() => f.run({ type: 'report.schedule.save', payload: { kind: 'aging', every: 'week', day: 1, to: 'ok@example.com', note: 123 } })).toThrow('备注格式无效');

    const dedupeId = f.run({ type: 'report.schedule.save', payload: { kind: 'aging', every: 'week', day: 1, to: 'Boss@Example.com, boss@example.com' } }).id;
    expect(readReportSchedules(f.state).find(x => x.id === dedupeId)!.to).toBe('Boss@Example.com');

    const emojiNote = 'a'.repeat(498) + ' ' + '😀';
    const id = f.run({ type: 'report.schedule.save', payload: { kind: 'aging', every: 'week', day: 1, to: 'ok@example.com', note: emojiNote } }).id;
    const saved = readReportSchedules(f.state).find(x => x.id === id)!;
    expect(saved.note).toBe('a'.repeat(498));

    f.run({ type: 'report.schedule.stop', payload: { id } });
    expect(() => f.run({ type: 'report.schedule.sent', payload: { id, period: '2026-11-02' } })).toThrow('已停用');
  });
});
