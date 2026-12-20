import {afterEach,expect,it} from 'vitest';
import {bindBusinessClock,businessNow,safeBusinessDate} from './businessClock';
afterEach(()=>bindBusinessClock(undefined));
it('uses the selected company clock without changing Date, and resets when leaving it',()=>{
 const real=Date.now();bindBusinessClock({mode:'fixed',at:'2026-10-08T00:18:00.000Z',timezone:'Asia/Shanghai'});
 expect(businessNow().toISOString()).toBe('2026-10-08T00:18:00.000Z');expect(Date.now()).toBeGreaterThanOrEqual(real);
 bindBusinessClock(undefined);expect(Math.abs(businessNow().getTime()-Date.now())).toBeLessThan(1000);
});
it('safeBusinessDate guards empty, invalid, pure calendar dates and UTC midnight crossings',()=>{
 expect(safeBusinessDate('')).toBe('');
 expect(safeBusinessDate(undefined)).toBe('');
 expect(safeBusinessDate(null)).toBe('');
 expect(safeBusinessDate('   ')).toBe('');
 expect(safeBusinessDate('2026-01-bad')).toBe('2026-01-ba');
 expect(safeBusinessDate('2026-13-01')).toBe('2026-13-01');
 expect(safeBusinessDate('2026-13-01T10:00:00Z')).toBe('2026-13-01');
 expect(safeBusinessDate('2026-12-20')).toBe('2026-12-20');
 expect(safeBusinessDate('2026-12-20T18:00:00Z')).toBe('2026-12-21');
 expect(safeBusinessDate('2026-12-20T15:59:59Z')).toBe('2026-12-20');
 expect(safeBusinessDate('2026-12-20T16:00:00Z')).toBe('2026-12-21');
 expect(safeBusinessDate('2026-12-20T00:00:00+08:00')).toBe('2026-12-20');
 expect(safeBusinessDate(new Date('2026-12-20T18:00:00Z'))).toBe('2026-12-21');
 expect(safeBusinessDate(new Date('invalid'))).toBe('');
});
