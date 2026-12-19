import {expect,it} from 'vitest';
import {alignMistScenarioTime,mistBusinessInstant,parseStrictBusinessInstant} from './mistBusinessClock';
const fixed='2026-10-08T00:18:00.000Z';
it('strictly parses whitelisted business instants and enforces Shanghai 2000-01-01 lower bound',()=>{
 for(const bad of [null,undefined,12345,{},'','2026-02-31','2026-02-31T10:00:00Z','2026-2-31','2026/02/31','+002026-02-31','2026-10-12 10:00:00 GMT+9900','2026-10-12T24:00:00Z','2026-10-12T00:00:00+23:59','2026-10-12T00:00:00-12:01','2026-10-12T00:00:00+05:60','2026',' 2026-2-31',' 2026-10-12','1999-12-31T15:59:59Z','1999-12-31T15:59:59.999Z','1999-12-30','0001-01-01']){
  expect(parseStrictBusinessInstant(bad),String(bad)).toBeNull();
 }
 expect(new Date(parseStrictBusinessInstant('2026-10-12 08:30:00Z')!).toISOString()).toBe('2026-10-12T08:30:00.000Z');
 // 上海 2000-01-01 00:00:00+08:00 === 1999-12-31T16:00:00.000Z
 expect(new Date(parseStrictBusinessInstant('2000-01-01T00:00:00+08:00')!).toISOString()).toBe('1999-12-31T16:00:00.000Z');
 expect(new Date(parseStrictBusinessInstant('2026-10-12')!).toISOString()).toBe('2026-10-12T00:00:00.000Z');
 expect(new Date(parseStrictBusinessInstant('2026-10-12T00:00:00+14:00')!).toISOString()).toBe('2026-10-11T10:00:00.000Z');
 expect(new Date(parseStrictBusinessInstant('2026-10-12T00:00:00-12:00')!).toISOString()).toBe('2026-10-12T12:00:00.000Z');
});
it('uses a fixed instant only when supplied by valid internal metadata',()=>{
 const actual='2027-01-01T00:00:00.000Z';expect(mistBusinessInstant({settings:{}},actual)).toBe(actual);
 expect(mistBusinessInstant({settings:{businessClock:{mode:'fixed',at:fixed,timezone:'Asia/Shanghai'}}},actual)).toBe(fixed);
 expect(mistBusinessInstant({settings:{businessClock:{mode:'fixed',at:'2026-02-30T00:00:00.000Z',timezone:'Asia/Shanghai'}}},actual)).toBe(actual);
});
it('aligns current operations once while preserving closed history, identities, amounts and original evidence',()=>{
 const original={settings:{},orders:[{id:'SO-2026-0019',due:'2026-12-20',createdAt:'2026-10-19T04:00:00Z',amount:70000},{id:'old',due:'2026-09-25'}],tasks:[{due:'2026-10-20'}],events:[{at:'2026-10-19T13:00:00Z'}],files:[{id:'file',createdAt:'2026-10-19T13:00:00Z'}],email:{messages:[{sentAt:'2026-10-19T13:00:00Z'}]}};
 const next=alignMistScenarioTime(original,fixed);
 expect(next.orders[0]).toMatchObject({id:'SO-2026-0019',due:'2026-12-09',amount:70000});expect(next.orders[0].createdAt!<fixed).toBe(true);
 expect(next.orders[1]).toEqual(original.orders[1]);expect(next.tasks[0].due).toBe('2026-10-09');
 expect(next.events).toEqual(original.events);expect(next.files).toEqual(original.files);expect(next.email).toEqual(original.email);
 expect(alignMistScenarioTime(next,fixed)).toEqual(next);expect(original.tasks[0].due).toBe('2026-10-20');
 expect(()=>alignMistScenarioTime(next,'2026-10-09T00:18:00.000Z')).toThrow('shifted twice');
});
