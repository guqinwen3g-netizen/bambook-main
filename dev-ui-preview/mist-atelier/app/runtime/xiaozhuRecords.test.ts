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

it('Track C P1-5: indexes products, productions, stock, shippingPlans, payables, boms, sampleRequests, and opportunities', () => {
  const fullState: any = {
    ...state,
    crm: { opportunities: [{ id: 'opp-1', customerId: 'c1', code: 'OPP-2026-01', title: '欧洲秋冬女装商机' }] },
    market: { ...state.market, products: [{ id: 'prd-1', sku: 'SKU-WOOL-450' }] },
    productions: [{ id: 'prod-1', code: 'PRD-2026-01' }],
    fulfillment: {
      ...state.fulfillment,
      stock: [{ id: 'stk-1', batchNumber: 'LOT-2026-A1' }],
      shippingPlans: [{ id: 'sp-1', code: 'SHP-PLAN-01' }],
    },
    payables: {
      requests: [{ id: 'pr-1', code: 'PR-2026-01' }],
      plans: [{ id: 'pp-1', code: 'PP-2026-01' }],
      prepaymentMoves: [{ id: 'pm-1', code: 'PM-2026-01', purchaseId: 'po-9' }],
    },
    platform: { boms: [{ id: 'bom-1', code: 'BOM-2026-01' }] },
    sampleRequests: [{ id: 'sr-1', code: 'SR-2026-01' }],
  };
  const idx = recordIndex(fullState);
  const byText = (t: string) => idx.find(r => r.text === t);
  expect(byText('SKU-WOOL-450')).toEqual({ text: 'SKU-WOOL-450', view: 'products', id: 'prd-1' });
  expect(byText('PRD-2026-01')).toEqual({ text: 'PRD-2026-01', view: 'production-board', id: 'prod-1' });
  expect(byText('LOT-2026-A1')).toEqual({ text: 'LOT-2026-A1', view: 'inventory', id: 'stk-1' });
  expect(byText('SHP-PLAN-01')).toEqual({ text: 'SHP-PLAN-01', view: 'shipments', id: 'sp-1', section: 'plans' });
  expect(byText('PR-2026-01')).toEqual({ text: 'PR-2026-01', view: 'payment-vouchers', id: 'pr-1', section: 'payables' });
  expect(byText('PP-2026-01')).toEqual({ text: 'PP-2026-01', view: 'payment-vouchers', id: 'pp-1', section: 'payables' });
  expect(byText('PM-2026-01')).toEqual({ text: 'PM-2026-01', view: 'procurement', id: 'po-9' });
  expect(byText('BOM-2026-01')).toEqual({ text: 'BOM-2026-01', view: 'bom', id: 'bom-1' });
  expect(byText('SR-2026-01')).toEqual({ text: 'SR-2026-01', view: 'samples', id: 'sr-1', section: 'requests' });
  expect(byText('OPP-2026-01')).toEqual({ text: 'OPP-2026-01', view: 'crm', id: 'c1', section: 'opportunities' });
  expect(byText('欧洲秋冬女装商机')).toEqual({ text: '欧洲秋冬女装商机', view: 'crm', id: 'c1', section: 'opportunities' });

  const linked = linkRecords('核对 SKU-WOOL-450、PRD-2026-01、LOT-2026-A1、SHP-PLAN-01、PR-2026-01、BOM-2026-01 和 SR-2026-01', idx);
  for (const token of ['SKU-WOOL-450', 'PRD-2026-01', 'LOT-2026-A1', 'SHP-PLAN-01', 'PR-2026-01', 'BOM-2026-01', 'SR-2026-01']) {
    expect(linked).toContain(`[${token}](bambook://r/${idx.findIndex(r => r.text === token)})`);
  }
});
