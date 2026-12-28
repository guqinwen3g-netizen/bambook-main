import { ui } from '../../../../services/interfaceLanguage';
import { isCalendarDay, shiftCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
import type { MistCalendarEvent, MistState } from '../../../../server/src/shared/mistWorkspace';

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
/**
 * mar45：季节里程碑与展会日期按读取时派生进日历与「今日安排」，不另存日程，季节或展会改期后自动同步。
 * 派生项 id 以 `derived:` 开头，只读，点开回到季节或展会。
 */
export function derivedCalendarEvents(state: MistState | null | undefined): MistCalendarEvent[] {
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
export function calendarWithDerivedMeta(state: MistState | null | undefined, options?: ExpandRepeatsOptions): ExpandRepeatsResult {
  const expanded = expandRepeatsWithMeta(state?.calendar || [], options);
  return { events: [...expanded.events, ...derivedCalendarEvents(state)], truncated: expanded.truncated, truncatedEventIds: expanded.truncatedEventIds };
}
export const calendarWithDerived = (state: MistState | null | undefined, options?: ExpandRepeatsOptions) => calendarWithDerivedMeta(state, options).events;
