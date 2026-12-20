import { describe, expect, it } from 'vitest';
import { calendarVisibleTo, derivedCalendarEvents, expandRepeats, expandRepeatsWithMeta } from './derivedCalendar';
import { mistWorkQueue } from './workQueue';
import { createMistState, type MistCalendarEvent, type MistContext } from '../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';

const event = (over: Partial<MistCalendarEvent> = {}): MistCalendarEvent => ({ id: 'e1', title: '周例会', date: '2026-10-15', time: '09:00', note: '', ...over });

describe('mar60 repeat, participants, reminders', () => {
  it('expands weekly and monthly repeats up to the end date; month end clamps', () => {
    expect(expandRepeats([event({ repeat: { every: 'week', until: '2026-11-05' } })]).map(e => e.date)).toEqual(['2026-10-15', '2026-10-22', '2026-10-29', '2026-11-05']);
    expect(expandRepeats([event({ date: '2026-01-31', repeat: { every: 'month', until: '2026-04-30' } })]).map(e => e.date)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    expect(expandRepeats([event({ repeat: { every: 'week', until: '2026-10-22' } })])[1].id).toBe('e1@2026-10-22');
  });
  it('personal events are visible to the owner and participants only', () => {
    const e = event({ ownerId: 'a', participants: [{ id: 'b', name: '沈禾' }] });
    expect([calendarVisibleTo(e, 'a'), calendarVisibleTo(e, 'b'), calendarVisibleTo(e, 'c')]).toEqual([true, true, false]);
    expect(calendarVisibleTo(event(), 'c')).toBe(true);
  });
  it('lists a reminder inside its window on the day, including repeat occurrences', () => {
    const state = createMistState({ id: () => 'x', now: '2026-10-22T00:00:00Z', actorName: 'a' } as MistContext, 'empty');
    state.calendar = [event({ remindMinutes: 30, repeat: { every: 'week', until: '2026-11-30' } })];
    const at = (now: string) => mistWorkQueue(state, { canRead: () => true, me: 'a', today: '2026-10-22', now }).filter(i => i.source === 'calendar');
    expect(at('2026-10-22T00:20:00Z')).toEqual([]);
    expect(at('2026-10-22T00:40:00Z')).toEqual([expect.objectContaining({ id: 'calendar:e1@2026-10-22', title: '周例会', target: { view: 'calendar', section: '2026-10-22' } })]);
    expect(at('2026-10-22T01:10:00Z')).toEqual([]);
  });
  it('W122: expands past 60 occurrences, stops cleanly at rangeEnd, reports safety-cap truncation, and derives show titles via ui template', () => {
    const twoYearWeekly = event({ date: '2026-01-01', repeat: { every: 'week', until: '2027-12-31' } });
    const full = expandRepeatsWithMeta([twoYearWeekly]);
    expect(full.truncated).toBe(false);
    expect(full.events.length).toBeGreaterThan(100);
    expect(full.events.at(-1)?.date).toBe('2027-12-30');

    const windowed = expandRepeatsWithMeta([twoYearWeekly], { rangeEnd: '2026-01-31' });
    expect(windowed.truncated).toBe(false);
    expect(windowed.events.map(e => e.date)).toEqual(['2026-01-01', '2026-01-08', '2026-01-15', '2026-01-22', '2026-01-29']);

    const capped = expandRepeatsWithMeta([twoYearWeekly], { maxOccurrences: 10 });
    expect(capped.truncated).toBe(true);
    expect(capped.truncatedEventIds).toEqual(['e1']);
    expect(capped.events).toHaveLength(10);

    const state = createMistState({ id: () => 'x', now: '2026-10-22T00:00:00Z', actorName: 'a' } as MistContext, 'empty');
    state.market.shows = [{ id: 's1', name: 'Premiere Vision', startDate: '2027-02-09', endDate: '2027-02-11', location: 'Paris', status: 'Planned' } as any];
    const derived = derivedCalendarEvents(state);
    expect(derived[0]?.title).toBe('展会 · Premiere Vision（至 2027-02-11）');
  });
  it('W122-R2: reminds past 60 weeks in workQueue and safely ignores invalid dates or missing repeat.until without throwing', () => {
    const state = createMistState({ id: () => 'x', now: '2027-06-10T00:00:00Z', actorName: 'a' } as MistContext, 'empty');
    state.calendar = [event({ date: '2026-01-01', time: '09:00', remindMinutes: 30, repeat: { every: 'week', until: '2028-12-31' } })];
    // 2027-06-10 is 75 weeks after 2026-01-01 (> 60)
    const hit = mistWorkQueue(state, { canRead: () => true, me: 'a', today: '2027-06-10', now: '2027-06-10T00:40:00Z' }).filter(i => i.source === 'calendar');
    expect(hit).toEqual([expect.objectContaining({ id: 'calendar:e1@2027-06-10', title: '周例会' })]);

    const malformed = [
      event({ id: 'bad-date', date: '2026-02-30', repeat: { every: 'week', until: '2027-12-31' } }),
      event({ id: 'missing-until', date: '2026-01-01', repeat: { every: 'week', until: undefined as any } }),
      event({ id: 'bad-until', date: '2026-01-01', repeat: { every: 'month', until: 'not-a-date' } }),
    ];
    const res = expandRepeatsWithMeta(malformed, { rangeEnd: 'not-a-day' });
    expect(res.truncated).toBe(false);
    expect(res.truncatedEventIds).toEqual([]);
    expect(res.events).toHaveLength(3);
  });
  it('W122 LocalePack: formats derived show titles in en-US with zero Chinese remnants', async () => {
    const state = createMistState({ id: () => 'x', now: '2026-10-22T00:00:00Z', actorName: 'a' } as MistContext, 'empty');
    state.market.shows = [
      { id: 's1', name: 'Premiere Vision', startDate: '2027-02-09', endDate: '2027-02-11', location: 'Paris', status: 'Planned' } as any,
      { id: 's2', name: 'Texworld', startDate: '2027-03-01', endDate: '2027-03-01', location: 'Paris', status: 'Planned' } as any,
    ];
    try {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      const derived = derivedCalendarEvents(state);
      expect(derived[0]?.title).toBe('Trade show · Premiere Vision (until 2027-02-11)');
      expect(derived[1]?.title).toBe('Trade show · Texworld');
      expect(/[\u4e00-\u9fff]/.test(derived[0]?.title || '')).toBe(false);
      expect(/[\u4e00-\u9fff]/.test(derived[1]?.title || '')).toBe(false);
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});
