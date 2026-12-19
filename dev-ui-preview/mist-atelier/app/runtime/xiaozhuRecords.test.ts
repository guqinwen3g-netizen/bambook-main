import {expect,it} from 'vitest';
import {linkRecords,recordIndex} from './xiaozhuRecords';
const state:any={orders:[{id:'o1',code:'SO-1001'},{id:'o2',code:'SO-1001-B'}],customers:[{id:'c1',code:'CUS-1',name:'Cedar & Crown'}],devs:[],fulfillment:{purchases:[],shipments:[]},invoices:[],market:{quotations:[],suppliers:[]}};
it('indexes codes and names longest first',()=>{const i=recordIndex(state);expect(i.map(r=>r.text)).toEqual(['Cedar & Crown','SO-1001-B','SO-1001','CUS-1']);expect(i[0]).toMatchObject({view:'crm',id:'c1'});});
it('links known numbers but not code spans, existing links or partial matches',()=>{const i=recordIndex(state),at=(t:string)=>i.findIndex(r=>r.text===t);const text=linkRecords('跟进 SO-1001 和 SO-1001-B，`SO-1001` 不改，[SO-1001](x) 不改，XSO-1001 不改，客户 Cedar & Crown。\n```\nSO-1001\n```',i);expect(text).toContain(`[SO-1001](bambook://r/${at('SO-1001')})`);expect(text).toContain(`[SO-1001-B](bambook://r/${at('SO-1001-B')})`);expect(text).toContain('`SO-1001` 不改');expect(text).toContain('[SO-1001](x) 不改');expect(text).toContain('XSO-1001 不改');expect(text).toContain(`[Cedar & Crown](bambook://r/${at('Cedar & Crown')})`);expect(text.split('```')[1]).toBe('\nSO-1001\n');});
it('does nothing without a state or records',()=>{expect(recordIndex(null)).toEqual([]);expect(linkRecords('SO-1',[])).toBe('SO-1');});
it('conservatively skips unclosed brackets, unclosed backticks, and bare URL segments while linking valid prose',()=>{
 const i=recordIndex(state),at=(t:string)=>i.findIndex(r=>r.text===t);
 expect(linkRecords('订单[加急] SO-1001',i)).toBe(`订单[加急] [SO-1001](bambook://r/${at('SO-1001')})`);
 expect(linkRecords('前缀 [SO-1001',i)).toBe('前缀 [SO-1001');
 expect(linkRecords('链接 [SO-1001](https://example.com/SO-1001',i)).toBe('链接 [SO-1001](https://example.com/SO-1001');
 expect(linkRecords('未闭合 `SO-1001',i)).toBe('未闭合 `SO-1001');
 expect(linkRecords('查看 https://example.com/SO-1001 结束 SO-1001',i)).toBe(`查看 https://example.com/SO-1001 结束 [SO-1001](bambook://r/${at('SO-1001')})`);
});
it('avoids catastrophic backtracking on repeated open brackets and stops bare URLs before Chinese punctuation',()=>{
 const extState:any={...state,orders:[...state.orders,{id:'o3',code:'SO-2026-001'}]};
 const i=recordIndex(extState),at=(t:string)=>i.findIndex(r=>r.text===t);
 const start=performance.now();
 const evil='['.repeat(50_000)+']';
 expect(linkRecords(evil,i)).toBe(evil);
 expect(performance.now()-start).toBeLessThan(100);
 expect(linkRecords('详见https://example.com/a，请核对SO-2026-001',i)).toBe(`详见https://example.com/a，请核对[SO-2026-001](bambook://r/${at('SO-2026-001')})`);
});
