/**
 * fin63 报表定时发送（2026-11-04）。
 * 本人订阅某张报表（客户销售额、应收账龄、订单进度、资金月报、订单毛利）按每周 / 每月发给指定收件人。
 * 到期时生成本人待办；本人从待办打开报表，一键生成 Excel 附件并带入智能邮箱草稿，确认后发送。
 * 对外发信始终由本人确认（不做无人自动外发）；发出后在订阅上登记本期已发。
 */
import { MistCommandError } from './mistWorkspacePure';
import type { MistContext, MistState } from './mistWorkspace';
import { mistBusinessDate as platformBusinessDate, shiftCalendarDay } from './mistBusinessClock';
import { safeSlice } from './mistEmailReview';

export const REPORT_SCHEDULE_KINDS = { sales: '客户销售额', aging: '应收账龄', orders: '订单进度', cash: '资金月报', margin: '订单毛利' } as const;
export type ReportScheduleKind = keyof typeof REPORT_SCHEDULE_KINDS;
/** 资金月报与订单毛利含成本与资金，只给报表管理者。 */
export const REPORT_SCHEDULE_ADMIN_KINDS: readonly ReportScheduleKind[] = ['cash', 'margin'];
export type MistReportSchedule = {
  id: string; ownerId: string; owner: string; kind: ReportScheduleKind; every: 'week' | 'month';
  /** 每周：1–7（周一到周日）；每月：1–28 号。 */
  day: number; to: string; note: string; active: boolean; createdAt: string;
  lastPeriod?: string; lastSentAt?: string;
};
export type ReportScheduleCommand =
  | { type: 'report.schedule.save'; payload: { id?: string; kind: ReportScheduleKind; every: 'week' | 'month'; day: number; to: string; note?: string } }
  | { type: 'report.schedule.stop'; payload: { id: string } }
  | { type: 'report.schedule.sent'; payload: { id: string; period: string } };
type Root = MistState & { reportSchedules?: MistReportSchedule[] };

const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };
const addDays = (day: string, n: number) => shiftCalendarDay(day, n);
const weekday = (day: string) => { const w = new Date(day + 'T00:00:00Z').getUTCDay(); return w === 0 ? 7 : w; };

export const readReportSchedules = (root: Pick<Root, 'reportSchedules'>) => root.reportSchedules || [];
export function reportSchedulePermission(command: ReportScheduleCommand, kind?: ReportScheduleKind): string {
  const k = kind ?? (command.type === 'report.schedule.save' ? command.payload?.kind : undefined);
  return k && REPORT_SCHEDULE_ADMIN_KINDS.includes(k) ? 'reports:admin' : 'reports:read';
}
/** 本期编号与到期日：每周按订阅的星期几，每月按订阅的日期；到期日不晚于今天时为“本期待发”。 */
export function reportSchedulePeriod(s: Pick<MistReportSchedule, 'every' | 'day'>, today: string): { period: string; due: string } {
  if (s.every === 'week') { const due = addDays(today, -((weekday(today) - s.day + 7) % 7)); return { period: due, due }; }
  const month = today.slice(0, 7), due = `${month}-${String(s.day).padStart(2, '0')}`;
  if (due <= today) return { period: month, due };
  const [y, m] = month.split('-').map(Number), prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  return { period: prev, due: `${prev}-${String(s.day).padStart(2, '0')}` };
}
/** 当前账号到期未发的订阅（供首页待办派生）。降级失去 reports:admin 时排除资金月报与订单毛利；无 sensitive:profit 时排除订单毛利。 */
export function dueReportSchedules(root: Root, me: string, today: string, canAdmin = true, canProfit = true) {
  return readReportSchedules(root)
    .filter(s => s.active && s.ownerId === me && (canAdmin || !REPORT_SCHEDULE_ADMIN_KINDS.includes(s.kind)) && (canProfit || s.kind !== 'margin'))
    .flatMap(s => { const p = reportSchedulePeriod(s, today); return s.lastPeriod === p.period || p.due < platformBusinessDate(s.createdAt) ? [] : [{ schedule: s, ...p }]; });
}
const recipients = (v: unknown) => {
  if (typeof v !== 'string') return fail('请填写收件人邮箱');
  if (v.length > 5200) return fail('收件人邮箱输入过长');
  if (/[\u0000-\u001f\u007f]/.test(v)) return fail('收件人邮箱包含非法控制字符');
  const list = v.split(/[,;，；\s]+/).map(x => x.trim()).filter(Boolean);
  if (!list.length) return fail('请填写收件人邮箱');
  if (list.length > 20) return fail('收件人最多 20 个');
  const seen = new Set<string>(), out: string[] = [];
  for (const x of list) {
    if (x.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)) return fail(`邮箱格式无效：${x}`);
    const key = x.toLowerCase();
    if (!seen.has(key)) { seen.add(key); out.push(x); }
  }
  return out.join(', ');
};

export const MAX_REPORT_SCHEDULES_PER_OWNER = 100;
export const MAX_REPORT_SCHEDULES_GLOBAL = 2000;

export function applyReportScheduleCommand(root: Root, command: ReportScheduleCommand, c: MistContext): { id: string } {
  if (!command || typeof command.type !== 'string' || !command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) fail('请求参数格式无效');
  if (!c.actorId) fail('无法确认当前账号', 'PRECONDITION');
  if (!['report.schedule.save', 'report.schedule.stop', 'report.schedule.sent'].includes(command.type)) return fail('未知报表订阅操作');
  const existingList = Array.isArray(root.reportSchedules) ? root.reportSchedules : [];
  const p = command.payload as Record<string, unknown>;
  const own = (id: unknown) => { const s = existingList.find(x => x.id === id) || fail('报表订阅不存在', 'NOT_FOUND'); if (s.ownerId !== c.actorId) fail('只能管理本人的报表订阅', 'FORBIDDEN'); return s; };
  switch (command.type) {
    case 'report.schedule.save': {
      const kind = p.kind as ReportScheduleKind;
      if (!Object.prototype.hasOwnProperty.call(REPORT_SCHEDULE_KINDS, kind)) fail('报表类型无效');
      if (REPORT_SCHEDULE_ADMIN_KINDS.includes(kind) && !c.can?.('reports:admin')) fail('资金月报与订单毛利订阅需要报表管理权限', 'FORBIDDEN');
      if (kind === 'margin' && !c.can?.('sensitive:profit')) fail('订单毛利订阅需要毛利敏感查看权限', 'FORBIDDEN');
      const every = p.every === 'month' ? 'month' : p.every === 'week' ? 'week' : fail('发送频率无效');
      const rawDay = p.day;
      if (typeof rawDay !== 'number' || !Number.isInteger(rawDay) || rawDay < 1 || rawDay > (every === 'week' ? 7 : 28)) return fail(every === 'week' ? '请选择星期一到星期日' : '每月日期须为 1–28 号');
      const day = rawDay;
      if (p.note !== undefined && typeof p.note !== 'string') return fail('备注格式无效');
      const note = safeSlice(((p.note as string | undefined) ?? '').trim(), 500).trim();
      const old = p.id ? own(p.id) : undefined;
      if (old && REPORT_SCHEDULE_ADMIN_KINDS.includes(old.kind) && !c.can?.('reports:admin')) fail('资金月报与订单毛利订阅需要报表管理权限', 'FORBIDDEN');
      if (old && old.kind === 'margin' && !c.can?.('sensitive:profit')) fail('订单毛利订阅需要毛利敏感查看权限', 'FORBIDDEN');
      if ((!old || !old.active) && existingList.filter(x => x.ownerId === c.actorId && x.active).length >= 20) fail('本人有效订阅最多 20 个');
      const to = recipients(p.to);
      let pruneCount = 0;
      let removable: MistReportSchedule[] = [];
      if (!old) {
        removable = existingList
          .filter(x => x.ownerId === c.actorId && !x.active)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
        const ownCount = existingList.filter(x => x.ownerId === c.actorId).length;
        const neededOwner = ownCount >= MAX_REPORT_SCHEDULES_PER_OWNER ? ownCount - MAX_REPORT_SCHEDULES_PER_OWNER + 1 : 0;
        if (neededOwner > removable.length) {
          fail(`本人报表订阅记录已达上限（${MAX_REPORT_SCHEDULES_PER_OWNER} 条），请复用现有订阅`, 'LIMIT_EXCEEDED');
        }
        const neededGlobal = existingList.length >= MAX_REPORT_SCHEDULES_GLOBAL ? existingList.length - MAX_REPORT_SCHEDULES_GLOBAL + 1 : 0;
        if (neededGlobal > removable.length) {
          fail(`全公司报表订阅记录已达上限（${MAX_REPORT_SCHEDULES_GLOBAL} 条），无法继续新建`, 'LIMIT_EXCEEDED');
        }
        pruneCount = Math.max(neededOwner, neededGlobal);
      }
      const row: MistReportSchedule = { id: old?.id || c.id(), ownerId: c.actorId!, owner: c.actorName, kind, every, day, to, note, active: true, createdAt: old?.createdAt || c.now, ...(old?.lastPeriod ? { lastPeriod: old.lastPeriod } : {}), ...(old?.lastSentAt ? { lastSentAt: old.lastSentAt } : {}) };
      const list = (root.reportSchedules ||= []);
      if (pruneCount > 0) {
        const drop = new Set(removable.slice(0, pruneCount));
        let write = 0;
        for (let read = 0; read < list.length; read++) {
          if (!drop.has(list[read])) list[write++] = list[read];
        }
        list.length = write;
      }
      if (old) Object.assign(old, row); else list.push(row);
      root.events.unshift({ id: c.id(), entityType: 'reportSchedule', entityId: row.id, actor: c.actorName, at: c.now, text: `${old ? '修改' : '新建'}报表订阅：${REPORT_SCHEDULE_KINDS[kind]} · ${every === 'week' ? '每周' : '每月'} → ${row.to}`, fileIds: [] });
      return { id: row.id };
    }
    case 'report.schedule.stop': {
      const s = own(p.id); s.active = false;
      root.events.unshift({ id: c.id(), entityType: 'reportSchedule', entityId: s.id, actor: c.actorName, at: c.now, text: `停用报表订阅：${REPORT_SCHEDULE_KINDS[s.kind]}`, fileIds: [] });
      return { id: s.id };
    }
    case 'report.schedule.sent': {
      const s = own(p.id);
      if (REPORT_SCHEDULE_ADMIN_KINDS.includes(s.kind) && !c.can?.('reports:admin')) fail('资金月报与订单毛利订阅需要报表管理权限', 'FORBIDDEN');
      if (s.kind === 'margin' && !c.can?.('sensitive:profit')) fail('订单毛利订阅需要毛利敏感查看权限', 'FORBIDDEN');
      if (!s.active) fail('该报表订阅已停用，不能登记已发送', 'PRECONDITION');
      const expected = reportSchedulePeriod(s, platformBusinessDate(c.now)).period;
      if (p.period !== expected) fail('报表期次已变化，请刷新后重试', 'CONFLICT');
      s.lastPeriod = expected; s.lastSentAt = c.now;
      root.events.unshift({ id: c.id(), entityType: 'reportSchedule', entityId: s.id, actor: c.actorName, at: c.now, text: `报表已发出：${REPORT_SCHEDULE_KINDS[s.kind]}（${expected}）→ ${s.to}`, fileIds: [] });
      return { id: s.id };
    }
  }
  return fail('未知报表订阅操作');
}
