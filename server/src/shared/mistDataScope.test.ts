import { expect, it } from 'vitest';
import { applyDataScope, canGenerateScopedStatement, scopedWriteViolation } from './mistDataScope';
import { assertOrderDepositCovered, orderDepositCoverage, orderFundingCoveredAmount } from './mistOrderFunding';
import { projectState } from '../mist/access';
import { applyMistCommand, createMistState } from './mistWorkspace';
it('does not spread upstream incoming originals to a team that only reads a development through its own order',()=>{
 const state:any={customers:[{id:'c',ownerId:'another'}],crm:{opportunities:[],followUps:[]},devs:[{id:'dev',customerId:'c',ownerId:'another',values:{domain:'fabric'}}],versions:[{id:'v',devId:'dev'}],market:{quotations:[],suppliers:[]},orders:[{id:'o',customerId:'c',ownerId:'another',type:'fabric'}],orderLines:[{id:'l',orderId:'o',sourceDevId:'dev',sourceVersionId:'v'}],fulfillment:{samples:[{id:'incoming',source:{kind:'developmentIncoming',devId:'dev',receiptId:'r'},fileIds:[]},{id:'returned',source:{kind:'version',devId:'dev',versionId:'v'},fileIds:[]}]},platform:{},events:[],tasks:[],notifications:[],calendar:[],teamScopes:[{teamId:'team',conditions:[],picks:[{kind:'order',id:'o'}],exclusions:[]}]};
 const visible=applyDataScope(state,{userIds:['me'],teamIds:['team']});expect(visible.devs.some(d=>d.id==='dev')).toBe(true);expect(visible.fulfillment.samples.some(s=>s.id==='returned')).toBe(true);expect(visible.fulfillment.samples.some(s=>s.id==='incoming')).toBe(false);
});

it('limits a server-authorized main decision to its exact contract and line changes',()=>{
 const before:any={customers:[],crm:{opportunities:[],followUps:[]},devs:[],market:{quotations:[],suppliers:[]},orders:[{id:'reviewed',ownerId:'other',type:'fabric'},{id:'unrelated',ownerId:'other',type:'fabric'}],orderLines:[{id:'reviewed-line',orderId:'reviewed',qty:1},{id:'unrelated-line',orderId:'unrelated',qty:1}],fulfillment:{},platform:{},events:[],tasks:[],notifications:[],calendar:[]},scope={userIds:['reviewer'],teamIds:[]};
 const after=structuredClone(before);after.orders[0].governance={status:'approved'};after.orderLines[0].qty=2;expect(scopedWriteViolation(before,after,scope)).toMatchObject({path:'orders',id:'reviewed'});expect(scopedWriteViolation(before,after,scope,undefined,undefined,{orderId:'reviewed'})).toBeNull();
 const replaced=structuredClone(after);replaced.orderLines=replaced.orderLines.filter((l:any)=>l.id!=='reviewed-line');replaced.orderLines.push({id:'new-reviewed-line',orderId:'reviewed',qty:3});expect(scopedWriteViolation(before,replaced,scope,undefined,undefined,{orderId:'reviewed'})).toBeNull();
 const otherOrder=structuredClone(after);otherOrder.orders[1].due='2026-12-28';expect(scopedWriteViolation(before,otherOrder,scope,undefined,undefined,{orderId:'reviewed'})).toMatchObject({path:'orders',id:'unrelated'});
 const otherLine=structuredClone(after);otherLine.orderLines[1].qty=2;expect(scopedWriteViolation(before,otherLine,scope,undefined,undefined,{orderId:'reviewed'})).toMatchObject({path:'orderLines',id:'unrelated-line'});
 const reparented=structuredClone(after);reparented.orderLines[1].orderId='reviewed';expect(scopedWriteViolation(before,reparented,scope,undefined,undefined,{orderId:'reviewed'})).toMatchObject({path:'orderLines',id:'unrelated-line'});
});

it('keeps an upstream development read-only when a team only collaborates on its order', () => {
  const state: any = {
    customers: [{ id: 'customer', ownerId: 'another' }],
    crm: { opportunities: [], followUps: [] },
    devs: [{ id: 'upstream', customerId: 'customer', ownerId: 'another', values: {} }],
    market: { quotations: [], suppliers: [] },
    orders: [{ id: 'order', customerId: 'customer', ownerId: 'another', type: 'garment' }],
    orderLines: [{ id: 'line', orderId: 'order', sourceDevId: 'upstream' }],
    invoices: [{ id: 'dev-invoice', devId: 'upstream', orderId: '' }],
    teamScopes: [{ teamId: 'team', conditions: [], picks: [{ kind: 'order', id: 'order' }], exclusions: [] }],
    fulfillment: {}, platform: {}, events: [], tasks: [], notifications: [], calendar: [],
  };
  const scope = { userIds: ['member'], teamIds: ['team'] };
  expect(applyDataScope(state, scope, 'member').devs).toHaveLength(1);
  expect(applyDataScope(state, scope, 'member').invoices.map((row: any) => row.id)).toEqual(['dev-invoice']);
  const after = structuredClone(state); after.devs[0].name = 'changed';
  expect(scopedWriteViolation(state, after, scope)).toMatchObject({ path: 'devs', id: 'upstream' });
  const invoiceChanged = structuredClone(state); invoiceChanged.invoices[0].amount = 999;
  expect(scopedWriteViolation(state, invoiceChanged, scope)).toMatchObject({ path: 'invoices', id: 'dev-invoice' });
  const invoiceAdded = structuredClone(state); invoiceAdded.invoices.push({ id: 'new-invoice', devId: 'upstream', orderId: '' });
  expect(scopedWriteViolation(state, invoiceAdded, scope)).toMatchObject({ path: 'invoices', id: 'new-invoice' });
});

it('does not expose totals for receipts allocated to out-of-scope invoices', () => {
  const state: any = {
    customers: [{ id: 'mine', ownerId: 'member' }, { id: 'other', ownerId: 'another' }],
    crm: { opportunities: [], followUps: [] }, devs: [], market: { quotations: [], suppliers: [] },
    orders: [{ id: 'order-mine', customerId: 'mine', ownerId: 'member', type: 'garment' }, { id: 'order-other', customerId: 'other', ownerId: 'another', type: 'garment' }],
    orderLines: [], invoices: [{ id: 'invoice-mine', orderId: 'order-mine' }, { id: 'invoice-other', orderId: 'order-other' }],
    receipts: [{ id: 'receipt', code: 'RC-1', date: '2026-10-01', payer: 'Customer', amount: 1000, remaining: 0, currency: 'USD', ref: '', state: 'matched' }], allocations: [{ id: 'a', invoiceId: 'invoice-mine', receiptId: 'receipt', amount: 400, currency: 'USD' }, { id: 'b', invoiceId: 'invoice-other', receiptId: 'receipt', amount: 600, currency: 'USD' }],
    fulfillment: {}, platform: {}, events: [], tasks: [], notifications: [], calendar: [],
  };
  const projected: any = applyDataScope(state, { userIds: ['member'], teamIds: [] }, 'member');
  expect(projected.receipts.find((r: any) => r.id === 'receipt')).toBeUndefined();
  expect(projected.partialReceipts).toEqual([{ id: 'receipt', code: 'RC-1', date: '2026-10-01', payer: 'Customer', currency: 'USD', visibleAllocatedAmount: 400, hiddenCount: 1 }]);
  expect(orderFundingCoveredAmount(projected, 'order-mine')).toBe(400);
  const after = structuredClone(state); after.receipts[0].amount = 900;
  expect(scopedWriteViolation(state, after, { userIds: ['member'], teamIds: [] })).toMatchObject({ path: 'receipts', id: 'receipt' });
});

it.each(['owner', 'team', 'supervisor'] as const)('reads an uninvoiced order deposit through the %s scope without exposing shared receipt totals', mode => {
  const state: any = {
    customers: [{ id: 'customer', ownerId: 'another' }], crm: { opportunities: [], followUps: [] }, devs: [], market: { quotations: [], suppliers: [] },
    orders: [
      { id: 'mine', customerId: 'customer', ownerId: mode === 'owner' ? 'member' : 'another', type: 'fabric', amount: 1000, currency: 'USD', governance: { contract: { paymentMethod: 'TT', depositPercent: 30 } } },
      { id: 'other', customerId: 'customer', ownerId: 'another', type: 'garment', amount: 2000, currency: 'USD' },
    ],
    orderLines: [], invoices: [], allocations: [],
    receipts: [
      { id: 'shared', code: 'RC-1', date: '2026-10-29', payer: 'Customer', amount: 900, remaining: 900, currency: 'USD', ref: 'whole-bank-reference', state: 'unclaimed' },
      { id: 'unassigned', amount: 100, remaining: 100, currency: 'USD' },
      { id: 'released', amount: 80, remaining: 80, currency: 'USD' },
    ],
    orderFunding: { assignments: [
      { id: 'mine-deposit', receiptId: 'shared', orderId: 'mine', customerId: 'customer', amount: 300, currency: 'USD', state: 'active' },
      { id: 'other-deposit', receiptId: 'shared', orderId: 'other', customerId: 'customer', amount: 600, currency: 'USD', state: 'active' },
      { id: 'released-deposit', receiptId: 'released', orderId: 'mine', customerId: 'customer', amount: 80, currency: 'USD', state: 'released' },
    ] },
    teamScopes: [{ teamId: 'team', conditions: [], picks: [{ kind: 'order', id: 'mine' }], exclusions: [] }],
    fulfillment: {}, platform: {}, events: [], tasks: [], notifications: [], calendar: [], files: [], settings: {},
  };
  const scope = { userIds: ['member'], teamIds: mode === 'team' ? ['team'] : [], ...(mode === 'supervisor' ? { lines: ['fabric'] as Array<'fabric'> } : {}) };
  const original = structuredClone(state);
  const actor: any = { userId: 'member', roles: [], permissions: ['orders:read', 'finance:read', 'invoices:read', 'vouchers:read', 'relations:read'], authorizationLoaded: true };
  const projected = projectState(state, actor, () => ({}) as any, undefined, scope).state;
  expect(projected.receipts).toEqual([]);
  expect(projected.partialReceipts).toEqual([{ id: 'shared', code: 'RC-1', date: '2026-10-29', payer: 'Customer', currency: 'USD', visibleAllocatedAmount: 0, hiddenCount: 1 }]);
  const withoutRelationsRead = projectState(state, { ...actor, permissions: ['orders:read', 'finance:read', 'invoices:read', 'vouchers:read'] }, () => ({}) as any, undefined, scope).state;
  expect((withoutRelationsRead.partialReceipts as any)[0]?.payer).toBe('已隐藏');
  expect(projected.orderFunding.assignments.map(row => row.id)).toEqual(['mine-deposit', 'released-deposit']);
  expect(orderDepositCoverage(projected, 'mine')).toMatchObject({ status: 'covered', required: 300, received: 300 });
  expect(() => assertOrderDepositCovered(state, 'mine')).not.toThrow();
  expect(() => assertOrderDepositCovered(projected, 'mine')).toThrow('归属的到账来源不存在');
  expect(JSON.stringify(projected)).not.toContain('whole-bank-reference');
  expect(state).toEqual(original);
  const withoutFinancialRead = projectState(state, { ...actor, permissions: ['orders:read'] }, () => ({}) as any, undefined, scope).state;
  expect(withoutFinancialRead.partialReceipts).toEqual([]);
  expect(withoutFinancialRead.orderFunding).toEqual([]);
});

it('redacts full documents and hidden lines from a shared shipment', () => {
  const state: any = {
    customers: [{ id: 'mine', ownerId: 'member' }, { id: 'other', ownerId: 'another' }], crm: { opportunities: [], followUps: [] }, devs: [], market: { quotations: [], suppliers: [] },
    orders: [{ id: 'order-mine', customerId: 'mine', ownerId: 'member', type: 'garment' }, { id: 'order-other', customerId: 'other', ownerId: 'another', type: 'garment' }],
    orderLines: [{ id: 'line-mine', orderId: 'order-mine' }, { id: 'line-other', orderId: 'order-other' }],
    fulfillment: { shipments: [{ id: 'shipment', lines: [{ orderId: 'order-mine', lineId: 'line-mine', quantity: 5 }, { orderId: 'order-other', lineId: 'line-other', quantity: 10 }], note: 'hidden details', packingDetailEvidence: {evidence:'private packing text',documentIds:['private-document']}, fileIds: ['whole-file'], documentDispatches: [{ documentIds: ['document'] }] }], packing: [{ id: 'packing', lineId: 'line-mine', shipmentId: 'shipment' }], documents: [{ id: 'document', shipmentId: 'shipment', fileIds: ['whole-file'] }], customs: [{ id: 'customs', shipmentId: 'shipment', amount: 1000 }] },
    platform: {}, events: [], tasks: [], notifications: [], calendar: [],
  };
  const projected: any = applyDataScope(state, { userIds: ['member'], teamIds: [] }, 'member');
  expect(projected.fulfillment.shipments[0].lines.map((row: any) => row.orderId)).toEqual(['order-mine']);
  expect(projected.fulfillment.shipments[0]).toMatchObject({ hiddenCount: 1, note: '', fileIds: [], documentDispatches: [] });
  expect(projected.fulfillment.shipments[0].packingDetailEvidence).toBeUndefined();
  expect(projected.fulfillment.documents).toEqual([]);
  expect(projected.fulfillment.customs).toEqual([]);
  const after = structuredClone(state); after.fulfillment.shipments[0].note = 'changed';
  expect(scopedWriteViolation(state, after, {userIds:['member'],teamIds:[]})).toMatchObject({path:'fulfillment.shipments',id:'shipment'});
});

it('projects a shared frozen statement without exposing its totals or original file', () => {
  const state: any = {
    customers: [{ id: 'customer', ownerId: 'another' }], crm: { opportunities: [], followUps: [] }, devs: [], market: { quotations: [], suppliers: [] },
    orders: [{ id: 'mine', customerId: 'customer', ownerId: 'member', type: 'garment' }, { id: 'other', customerId: 'customer', ownerId: 'another', type: 'garment' }], orderLines: [],
    invoices: [{ id: 'i-mine', orderId: 'mine' }, { id: 'i-other', orderId: 'other' }], allocations: [], receipts: [],
    customerStatements: [{ id: 'statement', customerId: 'customer', statementNo: 'SOA-1', asOf: '2026-10-28', fileId: 'whole-statement', totals: [{ currency: 'USD', net: '1000.00' }], snapshot: { sections: [{ currency: 'USD', lines: [{ invoiceId: 'i-mine', open: '400.00' }, { invoiceId: 'i-other', open: '600.00' }], unapplied: [], net: '1000.00' }] } }],
    files: [{ id: 'whole-statement', uploadedBy: 'member' }], settings: { logoFileId: 'whole-statement' }, fulfillment: {}, platform: {}, events: [], tasks: [], notifications: [], calendar: [],
  };
  const projected: any = applyDataScope(state, { userIds: ['member'], teamIds: [] }, 'member');
  const actor: any = { userId: 'member', roles: [], permissions: ['invoices:read'], authorizationLoaded: true };
  expect(projectState(state, actor, () => ({}) as any, undefined, { userIds: ['member'], teamIds: [] }).state.files).toEqual([]);
  expect(projected.customerStatements).toEqual([]);
  expect(projected.partialStatements).toEqual([{ id: 'statement', customerId: 'customer', statementNo: 'SOA-1', asOf: '2026-10-28', hiddenCount: 1, sections: [{ currency: 'USD', lines: [{ invoiceId: 'i-mine', open: '400.00' }], hiddenCount: 1 }] }]);
  expect(JSON.stringify(projected.partialStatements)).not.toContain('1000.00');
  expect(JSON.stringify(projected.partialStatements)).not.toContain('whole-statement');
});

it('prevents generating a full customer statement when its customer has a hidden invoice', async () => {
  const { canGenerateScopedStatement } = await import('./mistDataScope');
  const state: any = { customers: [{ id: 'customer', name: 'Customer', ownerId: 'another' }], crm: { opportunities: [], followUps: [] }, devs: [], market: { quotations: [], suppliers: [] },
    orders: [{ id: 'mine', customerId: 'customer', ownerId: 'member', type: 'garment' }, { id: 'other', customerId: 'customer', ownerId: 'another', type: 'garment' }], orderLines: [],
    invoices: [{ id: 'i-mine', orderId: 'mine' }, { id: 'i-other', orderId: 'other' }], allocations: [], receipts: [], fulfillment: {}, platform: {}, events: [], tasks: [], notifications: [], calendar: [] };
  expect(canGenerateScopedStatement(state, { userIds: ['member'], teamIds: [] }, 'customer')).toBe(false);
  expect(canGenerateScopedStatement(state, { userIds: ['member', 'another'], teamIds: [] }, 'customer')).toBe(true);
});

it('does not expose financial facts belonging only to another order', () => {
  const state: any = { customers: [{id:'other',ownerId:'other'}], crm: {opportunities:[],followUps:[]}, devs:[], market:{quotations:[],suppliers:[]}, orders:[{id:'other-order',customerId:'other',ownerId:'other',type:'garment'}], orderLines:[], invoices:[],allocations:[],receipts:[],
    payments:[{id:'payment',amount:900}], financeReversals:[{id:'reversal',kind:'payment',targetId:'payment',amount:900}],
    payables:{bills:[{id:'bill',amount:900,lines:[{purchaseId:'purchase',amount:900}]}],payments:[{id:'supplier-payment',paymentId:'payment',purchaseId:'purchase',amount:900}],allocations:[],plans:[],requests:[],settlements:[],deductions:[],prepaymentMoves:[],reversals:[]},
    exportRebate:{rates:[],claims:[{id:'rebate',orderIds:['other-order'],expected:900}]}, fxRecords:[{id:'fx',amount:900}],
    fulfillment:{purchases:[{id:'purchase',orderId:'other-order'}]},platform:{},events:[],tasks:[],notifications:[],calendar:[] };
  const projected:any=applyDataScope(state,{userIds:['member'],teamIds:[]},'member');
  expect(projected.payments).toEqual([]);expect(projected.financeReversals).toEqual([]);expect(projected.payables.bills).toEqual([]);expect(projected.payables.payments).toEqual([]);expect(projected.exportRebate.claims).toEqual([]);expect(projected.fxRecords).toEqual([]);
});

it('retains provably linked payables for the visible purchase without exposing mixed bills', () => {
  const state: any = { customers: [{id:'mine',ownerId:'member'},{id:'other',ownerId:'other'}], crm: {opportunities:[],followUps:[]}, devs:[], market:{quotations:[],suppliers:[]}, orders:[{id:'mine-order',customerId:'mine',ownerId:'member',type:'garment'},{id:'other-order',customerId:'other',ownerId:'other',type:'garment'}], orderLines:[], invoices:[],allocations:[],receipts:[],payments:[{id:'payment-mine',amount:40},{id:'payment-other',amount:90}],
    payables:{bills:[{id:'bill-mine',amount:40,lines:[{purchaseId:'purchase-mine',amount:40}]},{id:'bill-mixed',amount:100,lines:[{purchaseId:'purchase-mine',amount:40},{purchaseId:'purchase-other',amount:60}]}],payments:[{id:'pay-mine',paymentId:'payment-mine',purchaseId:'purchase-mine',amount:40},{id:'pay-other',paymentId:'payment-other',purchaseId:'purchase-other',amount:90}],allocations:[],plans:[{id:'plan-mine',purchaseId:'purchase-mine'},{id:'plan-other',purchaseId:'purchase-other'}],requests:[],settlements:[],deductions:[],prepaymentMoves:[],reversals:[]},
    exportRebate:{rates:[],claims:[]},fulfillment:{purchases:[{id:'purchase-mine',orderId:'mine-order'},{id:'purchase-other',orderId:'other-order'}]},platform:{},events:[],tasks:[],notifications:[],calendar:[] };
  const projected:any=applyDataScope(state,{userIds:['member'],teamIds:[]},'member');
  expect(projected.payables.bills.map((x:any)=>x.id)).toEqual(['bill-mine']);expect(projected.partialPayableBills).toHaveLength(1);expect(projected.partialPayableBills[0].lines).toEqual([{purchaseId:'purchase-mine',amount:40}]);expect(projected.partialPayableBills[0].hiddenCount).toBe(1);expect(JSON.stringify(projected.partialPayableBills)).not.toContain('100');expect(projected.payables.payments.map((x:any)=>x.id)).toEqual(['pay-mine']);expect(projected.payables.plans.map((x:any)=>x.id)).toEqual(['plan-mine']);expect(projected.payments.map((x:any)=>x.id)).toEqual(['payment-mine']);
});

it('hides finance activity and notifications for an unrelated receipt', () => {
  const state: any = { customers: [],crm:{opportunities:[],followUps:[]},devs:[],market:{quotations:[],suppliers:[]},orders:[],orderLines:[],invoices:[],allocations:[],receipts:[{id:'hidden-receipt',amount:900,remaining:0}],fulfillment:{},platform:{},
    events:[{id:'event',entityType:'finance',entityId:'hidden-receipt',text:'900 USD'}],tasks:[],calendar:[],notifications:[{id:'notice',title:'900 USD',target:{view:'payment-vouchers',id:'hidden-receipt'}}] };
  const projected:any=applyDataScope(state,{userIds:['member'],teamIds:[]},'member');
  expect(projected.events).toEqual([]);expect(projected.notifications).toEqual([]);
});

it('does not reveal how many out-of-scope orders share a letter of credit', () => {
  const others=['o2','o3','o4'].map(id=>({id,customerId:'other',ownerId:'another',type:'garment'}));
  const state:any={customers:[{id:'mine',ownerId:'member'},{id:'other',ownerId:'another'}],crm:{opportunities:[],followUps:[]},devs:[],market:{quotations:[],suppliers:[]},orders:[{id:'mine-order',customerId:'mine',ownerId:'member',type:'garment'},...others],orderLines:[],invoices:[],allocations:[],receipts:[],
    letterOfCredits:[{id:'lc',code:'LC-1',lcNo:'LC-NO',customerId:'mine',customer:'Mine',currency:'USD',amount:1000,orderIds:['mine-order','o2','o3','o4'],fileIds:[],note:''}],files:[],fulfillment:{},platform:{},events:[],tasks:[],notifications:[],calendar:[]};
  const projected:any=applyDataScope(state,{userIds:['member'],teamIds:[]},'member');
  expect(projected.partialLettersOfCredit[0].hiddenCount).toBe(1);
});

it('hides the original amount and attachments of a letter of credit shared across scopes', () => {
  const state:any={customers:[{id:'mine',ownerId:'member'},{id:'other',ownerId:'another'}],crm:{opportunities:[],followUps:[]},devs:[],market:{quotations:[],suppliers:[]},orders:[{id:'mine-order',customerId:'mine',ownerId:'member',type:'garment'},{id:'other-order',customerId:'other',ownerId:'another',type:'garment'}],orderLines:[],invoices:[],allocations:[],receipts:[],
    letterOfCredits:[{id:'lc',code:'LC-1',lcNo:'LC-NO',customerId:'mine',customer:'Mine',currency:'USD',amount:1000,orderIds:['mine-order','other-order'],fileIds:['lc-file'],note:'whole bank amount'}],files:[{id:'lc-file',uploadedBy:'member'}],fulfillment:{},platform:{},events:[],tasks:[],notifications:[],calendar:[]};
  const projected:any=applyDataScope(state,{userIds:['member'],teamIds:[]},'member');
  expect(projected.letterOfCredits).toEqual([]);
  expect(projected.partialLettersOfCredit).toEqual([{id:'lc',code:'LC-1',lcNo:'LC-NO',customerId:'mine',customer:'Mine',currency:'USD',orderIds:['mine-order'],hiddenCount:1,cancelled:false}]);
  expect(JSON.stringify(projected.partialLettersOfCredit)).not.toContain('1000');
  const after=structuredClone(state);after.letterOfCredits[0].amount=900;
  expect(scopedWriteViolation(state, after, {userIds:['member'],teamIds:[]})).toMatchObject({path:'letterOfCredits',id:'lc'});
});

it('allows only verifiable replacement shipment synchronization on an unrelated claim', () => {
  const state:any={customers:[],crm:{opportunities:[],followUps:[]},devs:[],market:{quotations:[],suppliers:[]},orders:[{id:'replacement',ownerId:'another',type:'garment',replacementSource:{claimId:'claim',dispositionId:'disposition'}}],orderLines:[{id:'replacement-line',orderId:'replacement'}],invoices:[],allocations:[],receipts:[],fulfillment:{shipments:[]},platform:{claims:[{id:'claim',orderId:'hidden',problem:'private',dispositions:[{id:'disposition',replacementOrderId:'replacement'}]}]},events:[],tasks:[],notifications:[],calendar:[]};
  const scope={userIds:['member'],teamIds:[]}, after=structuredClone(state);after.platform.claims[0].dispositions[0].replacementShipments=[];
  expect(scopedWriteViolation(state,after,scope)).toBeNull();
  after.platform.claims[0].problem='tampered';expect(scopedWriteViolation(state,after,scope)).toMatchObject({path:'platform.claims',id:'claim'});
  after.platform.claims[0].problem='private';after.platform.claims[0].dispositions[0].replacementShipments=[{shipmentId:'forged',code:'x',quantity:2,departedAt:'today'}];expect(scopedWriteViolation(state,after,scope)).toMatchObject({path:'platform.claims',id:'claim'});
});

it('keeps a shared product attachment visible when an unrelated hidden order also references it',()=>{const state:any={customers:[{id:'mine',ownerId:'member'},{id:'other',ownerId:'other'}],crm:{opportunities:[],followUps:[]},devs:[],market:{quotations:[],suppliers:[],products:[{id:'product',fileIds:['shared-file']}]},orders:[{id:'mine-order',customerId:'mine',ownerId:'member',type:'garment'},{id:'hidden-order',customerId:'other',ownerId:'other',type:'garment',fileIds:['shared-file']}],orderLines:[],invoices:[],allocations:[],receipts:[],files:[{id:'shared-file'}],fulfillment:{},platform:{},events:[],tasks:[],notifications:[],calendar:[]};const actor:any={userId:'member',roles:[],permissions:['products:read','orders:read'],authorizationLoaded:true};const projected=projectState(state,actor,()=>({}) as any,undefined,{userIds:['member'],teamIds:[]});expect(projected.state.files.map(file=>file.id)).toContain('shared-file');});

it('scopes stock movements, sample movements and order expenses with their own source records',()=>{
 const state:any={customers:[{id:'mine',ownerId:'member'},{id:'other',ownerId:'other'}],crm:{opportunities:[],followUps:[]},devs:[],market:{quotations:[],suppliers:[]},orders:[{id:'mine-order',customerId:'mine',ownerId:'member',type:'garment'},{id:'other-order',customerId:'other',ownerId:'other',type:'garment'}],orderLines:[],invoices:[],allocations:[],receipts:[],
 fulfillment:{stock:[{id:'stock-mine',orderId:'mine-order'},{id:'stock-other',orderId:'other-order'}],stockMovements:[{id:'movement-mine',stockId:'stock-mine'},{id:'movement-other',stockId:'stock-other'}],samples:[{id:'sample-mine',source:{kind:'orderLine',orderId:'mine-order'}},{id:'sample-other',source:{kind:'orderLine',orderId:'other-order'}}],sampleMovements:[{id:'sample-movement-mine',sampleId:'sample-mine'},{id:'sample-movement-other',sampleId:'sample-other'}]},
 orderCosts:{expenses:[{id:'expense-mine',amount:100,shares:[{orderId:'mine-order',amount:100}]},{id:'expense-other',amount:500,shares:[{orderId:'other-order',amount:500}]},{id:'expense-shared',amount:600,shares:[{orderId:'mine-order',amount:100},{orderId:'other-order',amount:500}]}]},platform:{},events:[],tasks:[],notifications:[],calendar:[]};
 const view:any=applyDataScope(state,{userIds:['member'],teamIds:[]},'member');
 expect(view.fulfillment.stock.map((x:any)=>x.id)).toEqual(['stock-mine']);expect(view.fulfillment.stockMovements.map((x:any)=>x.id)).toEqual(['movement-mine']);expect(view.fulfillment.sampleMovements.map((x:any)=>x.id)).toEqual(['sample-movement-mine']);expect(view.orderCosts.expenses.map((x:any)=>x.id)).toEqual(['expense-mine']);expect(view.partialExpenses).toEqual([{id:'expense-shared',code:undefined,category:undefined,date:undefined,currency:undefined,shares:[{orderId:'mine-order',amount:100}],hiddenCount:1,voided:false}]);
});

it('does not leak a sensitive unscoped notification without a record target',()=>{
 const state:any={customers:[],crm:{opportunities:[],followUps:[]},devs:[],market:{quotations:[],suppliers:[]},orders:[],orderLines:[],invoices:[],allocations:[],receipts:[],fulfillment:{},platform:{},events:[],tasks:[],calendar:[],notifications:[{id:'n',title:'Other business amount',target:{view:'payment-vouchers'}}]};
 expect(applyDataScope(state,{userIds:['member'],teamIds:[]},'member').notifications).toEqual([]);
});

it('shows and permits only the actor’s attributed development drafts',()=>{
 const state:any={customers:[],crm:{opportunities:[],followUps:[]},devs:[],market:{quotations:[],suppliers:[]},orders:[],orderLines:[],invoices:[],allocations:[],receipts:[],drafts:[{id:'mine',ownerId:'member',values:{},fileIds:[]},{id:'other',ownerId:'other',values:{},fileIds:[]}],fulfillment:{},platform:{},events:[],tasks:[],notifications:[],calendar:[]};
 const scope={userIds:['member'],teamIds:[]};expect(applyDataScope(state,scope,'member').drafts.map(row=>row.id)).toEqual(['mine']);
 const other=structuredClone(state);other.drafts[1].values.name='changed';expect(scopedWriteViolation(state,other,scope)).toMatchObject({path:'drafts',id:'other'});
 const mine=structuredClone(state);mine.drafts[0].values.name='changed';expect(scopedWriteViolation(state,mine,scope)).toBeNull();
});

it('checks direct business targets before validation while leaving assigned decisions to the approval gate',async()=>{
 const {scopedTargetViolation}=await import('./mistDataScope');
 const state:any={customers:[],crm:{opportunities:[],followUps:[]},devs:[{id:'private-dev',ownerId:'other',values:{}}],drafts:[],market:{quotations:[],suppliers:[]},orders:[{id:'private-order',ownerId:'other',type:'garment'}],orderLines:[],invoices:[],allocations:[],receipts:[],fulfillment:{},platform:{},events:[],tasks:[],notifications:[],calendar:[]};
 const scope={userIds:['member'],teamIds:[]};
 expect(scopedTargetViolation(state,scope,{type:'order.governance.submit',payload:{orderId:'private-order'}})).toMatchObject({path:'orders'});
 expect(scopedTargetViolation(state,scope,{type:'development.notice.generate',payload:{devId:'private-dev'}})).toMatchObject({path:'devs'});
 expect(scopedTargetViolation(state,scope,{type:'order.governance.decide',payload:{id:'private-order'}})).toBeNull();
 expect(scopedTargetViolation(state,scope,{type:'development.saveDraft',payload:{}})).toBeNull();
 expect(scopedTargetViolation(state,scope,{type:'finance.account.save',payload:{name:'new'}})).toMatchObject({path:'bankAccounts'});
});

it('does not expand a supplier-scoped read-only order into unrelated downstream records',()=>{
 const state:any={customers:[{id:'c',ownerId:'other'}],crm:{opportunities:[],followUps:[]},devs:[],market:{quotations:[],suppliers:[{id:'supplier',name:'Selected'}]},orders:[{id:'o',customerId:'c',ownerId:'other',type:'garment'}],orderLines:[{id:'l',orderId:'o'}],invoices:[],allocations:[],receipts:[],
 fulfillment:{purchases:[{id:'p1',orderId:'o',supplierId:'supplier'},{id:'p2',orderId:'o',supplierId:'other-supplier'}],shipments:[{id:'s',lines:[{orderId:'o',lineId:'l'}],fileIds:[]}],packing:[]},orderCosts:{expenses:[{id:'expense',shares:[{orderId:'o',amount:100}]}]},platform:{},teamScopes:[{teamId:'team',conditions:[{supplierId:'supplier'}],picks:[],exclusions:[]}],events:[],tasks:[],notifications:[],calendar:[]};
 const view:any=applyDataScope(state,{userIds:['member'],teamIds:['team']},'member');
 expect(view.orders.map((r:any)=>r.id)).toEqual(['o']);expect(view.fulfillment.purchases.map((r:any)=>r.id)).toEqual(['p1']);
 expect(view.fulfillment.shipments).toEqual([]);expect(view.orderCosts.expenses).toEqual([]);
});

it('does not reveal another order follow-up merely because one order of the customer is visible',()=>{
 const state:any={customers:[{id:'c',ownerId:'other'}],crm:{opportunities:[],followUps:[{id:'own-note',customerId:'c',link:{kind:'order',id:'own'}},{id:'hidden-note',customerId:'c',link:{kind:'order',id:'hidden'}},{id:'customer-note',customerId:'c',link:null}]},devs:[],market:{quotations:[],suppliers:[]},orders:[{id:'own',customerId:'c',ownerId:'member',type:'garment'},{id:'hidden',customerId:'c',ownerId:'other',type:'garment'}],orderLines:[],invoices:[],allocations:[],receipts:[],fulfillment:{},platform:{},events:[],tasks:[],notifications:[],calendar:[]};
 const view:any=applyDataScope(state,{userIds:['member'],teamIds:[]},'member');
 expect(view.crm.followUps.map((r:any)=>r.id)).toEqual(['own-note']);
});

it('rejects references that would bring hidden source records into a new visible business chain',async()=>{
 const {scopedReferenceViolation}=await import('./mistDataScope');
 const state:any={customers:[],crm:{opportunities:[],followUps:[]},devs:[{id:'private-source',ownerId:'other',values:{}}],market:{quotations:[],suppliers:[]},orders:[],orderLines:[],invoices:[],allocations:[],receipts:[],fulfillment:{},platform:{},events:[],tasks:[],notifications:[],calendar:[]};
 expect(scopedReferenceViolation(state,{userIds:['member'],teamIds:[]},{input:{sourceDevId:'private-source'}})).toMatchObject({path:'devs',id:'private-source'});
});

it('permits only the exact lineage of a shared product in product-backed inputs',async()=>{
 const {scopedReferenceViolation}=await import('./mistDataScope');
 const state:any={customers:[],crm:{opportunities:[],followUps:[]},devs:[{id:'source',ownerId:'other',values:{}},{id:'other-source',ownerId:'other',values:{}}],versions:[{id:'version',devId:'source'}],market:{quotations:[],suppliers:[],products:[{id:'product',sourceDevId:'source',sourceVersionId:'version'}]},orders:[],orderLines:[],invoices:[],allocations:[],receipts:[],fulfillment:{},platform:{},events:[],tasks:[],notifications:[],calendar:[]};
 const payload={input:{lines:[{productId:'product',sourceDevId:'source',sourceVersionId:'version'}]}};
 expect(scopedReferenceViolation(state,{userIds:['member'],teamIds:[]},payload,true)).toBeNull();
 expect(scopedReferenceViolation(state,{userIds:['member'],teamIds:[]},payload)).toMatchObject({id:'source'});
 payload.input.lines[0].sourceDevId='other-source';expect(scopedReferenceViolation(state,{userIds:['member'],teamIds:[]},payload,true)).toMatchObject({id:'other-source'});
});

it('shows a fabric supplier its allocated metres without exposing or granting writes to the garment order',()=>{
 const state:any={customers:[],crm:{opportunities:[],followUps:[]},devs:[],market:{quotations:[],suppliers:[]},orders:[{id:'fabric',ownerId:'source-owner',type:'fabric'},{id:'garment',ownerId:'other-owner',type:'garment',customer:'private customer'}],orderLines:[{id:'fabric-line',orderId:'fabric',qty:200},{id:'garment-line',orderId:'garment'}],internalFabricAllocations:[{id:'allocation',orderId:'garment',lineId:'garment-line',fabricOrderId:'fabric',fabricLineId:'fabric-line',metres:'180',status:'active',revision:1,history:[]}],fulfillment:{},platform:{},events:[],tasks:[],notifications:[],calendar:[]};
 const scope={userIds:['source-owner'],teamIds:[]},projected=applyDataScope(state,scope,'source-owner');
 expect(projected.internalFabricAllocations.map(row=>row.id)).toEqual(['allocation']);
 expect(projected.orders.map(row=>row.id)).toEqual(['fabric']);expect(JSON.stringify(projected)).not.toContain('private customer');
 const after=structuredClone(state);after.internalFabricAllocations[0].metres='190';
 expect(scopedWriteViolation(state,after,scope)).toMatchObject({path:'internalFabricAllocations',id:'allocation'});
});

it('lets an ordinary actor create and read their unlinked assistant draft without admitting a coworker', () => {
  const ctx = { actorId: 'author', actorName: '业务员', now: '2026-11-19T01:00:00.000Z', id: () => 'authored-draft' };
  const before = createMistState(ctx, 'empty');
  const after = applyMistCommand(before, { type: 'platform.assistant.saveDraft',
    payload: { title: '业务备忘', content: '待复核', orderId: '' } }, ctx).state;
  const ownScope = { actorId: 'author', userIds: ['author'], teamIds: [] };
  const otherScope = { actorId: 'manager', userIds: ['manager', 'author'], teamIds: [] };
  expect(after.platform.assistantDrafts[0]?.ownerId).toBe('author');
  expect(scopedWriteViolation(before, after, ownScope)).toBeNull();
  expect(scopedWriteViolation(before, after, otherScope)).toMatchObject({ path: 'platform.assistantDrafts', id: 'authored-draft' });
  expect(applyDataScope(after, ownScope, 'author').platform.assistantDrafts).toHaveLength(1);
  expect(applyDataScope(after, otherScope, 'manager').platform.assistantDrafts).toEqual([]);
});

it('isolates personal tasks, fail-closes unknown/sensitive events, and filters actor-owned followUps', () => {
  const state: any = {
    customers: [{ id: 'c-mine', ownerId: 'member' }, { id: 'c-other', ownerId: 'other' }],
    crm: {
      opportunities: [],
      followUps: [
        { id: 'fu-actor', customerId: 'c-other', actorId: 'member', link: null, note: '我的邮件跟进' },
        { id: 'fu-other', customerId: 'c-other', actorId: 'other', link: null, note: '他人跟进' },
      ],
    },
    devs: [],
    market: { quotations: [], suppliers: [] },
    orders: [
      { id: 'o-mine', customerId: 'c-mine', ownerId: 'member', type: 'garment' },
      { id: 'o-other', customerId: 'c-other', ownerId: 'other', type: 'garment' },
    ],
    orderLines: [],
    invoices: [
      { id: 'inv-mine', customerId: 'c-mine', orderId: 'o-mine', amount: 100, open: 100, currency: 'USD' },
      { id: 'inv-other', customerId: 'c-other', orderId: 'o-other', amount: 100, open: 100, currency: 'USD' },
    ],
    allocations: [],
    receipts: [],
    fulfillment: {},
    letterOfCredits: [
      { id: 'lc-mine', code: 'LC-1', lcNo: 'LC-1', customerId: 'c-mine', orderIds: ['o-mine'] },
      { id: 'lc-shared', code: 'LC-2', lcNo: 'LC-2', customerId: 'c-mine', orderIds: ['o-mine', 'o-other'] },
      { id: 'lc-other', code: 'LC-3', lcNo: 'LC-3', customerId: 'c-other', orderIds: ['o-other'] },
    ],
    customerStatements: [
      { id: 'st-mine', customerId: 'c-mine', snapshot: { sections: [{ currency: 'USD', lines: [{ invoiceId: 'inv-mine' }], unapplied: [] }] } },
      { id: 'st-shared', customerId: 'c-mine', snapshot: { sections: [{ currency: 'USD', lines: [{ invoiceId: 'inv-mine' }, { invoiceId: 'inv-other' }], unapplied: [] }] } },
      { id: 'st-other', customerId: 'c-other', snapshot: { sections: [{ currency: 'USD', lines: [{ invoiceId: 'inv-other' }], unapplied: [] }] } },
    ],
    platform: {},
    tasks: [
      { id: 't-p-mine', kind: 'personal', assigneeIds: ['member'], title: '我的个人' },
      { id: 't-p-team', kind: 'personal', assigneeIds: ['teammate'], title: '组员个人' },
      { id: 't-biz-mine', kind: 'approval', assigneeIds: ['member'], target: { view: 'orders/detail', id: 'o-mine' }, title: '我的审批' },
      { id: 't-biz-other', kind: 'approval', assigneeIds: ['other'], target: { view: 'orders/detail', id: 'o-other' }, title: '他人审批' },
    ],
    events: [
      { id: 'e-ws', entityType: 'workspace', entityId: 'w', text: '系统初始化' },
      { id: 'e-unknown', entityType: 'mysteryEntity', entityId: 'x', text: '未知敏感事件' },
      { id: 'e-rel', entityType: 'market.relation', entityId: 'rel-1', text: '关系变动' },
      { id: 'e-ap-mine', entityType: 'approval', entityId: 'o-mine', text: '我的审批事件' },
      { id: 'e-ap-other', entityType: 'approval', entityId: 'o-other', text: '他人审批事件' },
      { id: 'e-t-mine', entityType: 'task', entityId: 't-p-mine', text: '我的待办事件' },
      { id: 'e-t-team', entityType: 'task', entityId: 't-p-team', text: '组员个人待办事件' },
      { id: 'e-lc-mine', entityType: 'letterOfCredit', entityId: 'lc-mine', text: '我的信用证' },
      { id: 'e-lc-shared', entityType: 'letterOfCredit', entityId: 'lc-shared', text: '跨组信用证' },
      { id: 'e-st-mine', entityType: 'customerStatement', entityId: 'st-mine', text: '我的对账单' },
      { id: 'e-st-shared', entityType: 'customerStatement', entityId: 'st-shared', text: '跨组对账单' },
    ],
    notifications: [],
    calendar: [],
  };
  const scope = { actorId: 'member', userIds: ['member', 'teammate'], teamIds: [] };
  const view: any = applyDataScope(state, scope, 'member');
  expect(view.tasks.map((t: any) => t.id)).toEqual(['t-p-mine', 't-biz-mine']);
  expect(view.events.map((e: any) => e.id)).toEqual(['e-ws', 'e-ap-mine', 'e-t-mine', 'e-lc-mine', 'e-st-mine']);
  expect(view.crm.followUps.map((f: any) => f.id)).toEqual(['fu-actor']);
});

it('marks receipts shared with hidden rebate claims or factory claim recoveries as partialReceipts and blocks writes', () => {
  const state: any = {
    customers: [{ id: 'c-mine', ownerId: 'member' }, { id: 'c-other', ownerId: 'other' }],
    crm: { opportunities: [], followUps: [] },
    devs: [],
    market: { quotations: [], suppliers: [] },
    orders: [
      { id: 'o-mine', customerId: 'c-mine', ownerId: 'member', type: 'garment' },
      { id: 'o-other', customerId: 'c-other', ownerId: 'other', type: 'garment' },
    ],
    orderLines: [],
    invoices: [{ id: 'inv-mine', customerId: 'c-mine', orderId: 'o-mine', amount: 100, open: 0, currency: 'USD' }],
    allocations: [
      { id: 'a-reb', invoiceId: 'inv-mine', receiptId: 'r-rebate', amount: 50 },
      { id: 'a-rec', invoiceId: 'inv-mine', receiptId: 'r-recovery', amount: 50 },
    ],
    receipts: [
      { id: 'r-rebate', code: 'BR-REB', amount: 150, remaining: 0, currency: 'USD', payer: 'P', date: '2026-10-10' },
      { id: 'r-recovery', code: 'BR-REC', amount: 150, remaining: 0, currency: 'USD', payer: 'F', date: '2026-10-10' },
    ],
    fulfillment: {
      shipments: [{ id: 's-other', lines: [{ orderId: 'o-other', qty: 10 }] }],
      customs: [{ id: 'cus-other', shipmentId: 's-other', orderId: 'o-other' }],
    },
    exportRebate: {
      rates: [],
      claims: [{
        id: 'reb-other', customsId: 'cus-other', status: 'received',
        receipts: [{ id: 'rr-1', receiptId: 'r-rebate', amount: 100, date: '2026-10-10' }],
      }],
    },
    platform: {
      claims: [{
        id: 'cl-other', orderId: 'o-other', customerId: 'c-other',
        coordination: {
          recoveries: [{
            id: 'rec-1',
            settlements: [{ id: 'set-1', kind: 'receipt', receiptId: 'r-recovery', amount: 100, date: '2026-10-10' }],
          }],
        },
      }],
    },
    events: [],
    tasks: [],
    notifications: [],
    calendar: [],
  };
  const scope = { actorId: 'member', userIds: ['member'], teamIds: [] };
  const view: any = applyDataScope(state, scope, 'member');
  expect(view.receipts).toEqual([]);
  expect(view.partialReceipts.map((r: any) => r.id).sort()).toEqual(['r-rebate', 'r-recovery']);
  const mutatedReb = structuredClone(state);
  mutatedReb.receipts[0].ref = 'tampered';
  expect(scopedWriteViolation(state, mutatedReb, scope)).toMatchObject({ path: 'receipts', id: 'r-rebate' });
  const mutatedRec = structuredClone(state);
  mutatedRec.receipts[1].ref = 'tampered';
  expect(scopedWriteViolation(state, mutatedRec, scope)).toMatchObject({ path: 'receipts', id: 'r-recovery' });
});

it('preserves all 8 sub-record/composite approval escalation events plus purchase/rfq/prepaymentMoves/quarantine payable events within scope while hiding cross-group ones', () => {
  const state: any = {
    customers: [{ id: 'c-mine', ownerId: 'member' }, { id: 'c-other', ownerId: 'other' }],
    crm: { opportunities: [], followUps: [] },
    devs: [],
    market: { quotations: [], suppliers: [] },
    orders: [
      { id: 'o-mine', customerId: 'c-mine', ownerId: 'member', type: 'garment', governance: { cancellation: { id: 'can-mine', status: 'pending' } } },
      { id: 'o-other', customerId: 'c-other', ownerId: 'other', type: 'garment', governance: { cancellation: { id: 'can-other', status: 'pending' } } },
    ],
    orderLines: [
      { id: 'l-mine', orderId: 'o-mine', closure: { id: 'cl-mine', status: 'pending' }, overShips: [{ id: 'os-mine', status: 'pending' }] },
      { id: 'l-other', orderId: 'o-other', closure: { id: 'cl-other', status: 'pending' }, overShips: [{ id: 'os-other', status: 'pending' }] },
    ],
    productions: [
      { id: 'pr-mine', orderId: 'o-mine', lineId: 'l-mine' },
      { id: 'pr-other', orderId: 'o-other', lineId: 'l-other' },
    ],
    invoices: [],
    allocations: [],
    receipts: [],
    rfqs: [
      { id: 'rfq-mine', orderId: 'o-mine', lineId: 'l-mine' },
      { id: 'rfq-other', orderId: 'o-other', lineId: 'l-other' },
    ],
    fulfillment: {
      purchases: [
        { id: 'po-mine', orderId: 'o-mine', lineId: 'l-mine', amendments: [{ id: 'am-mine', state: 'pending' }] },
        { id: 'po-other', orderId: 'o-other', lineId: 'l-other', amendments: [{ id: 'am-other', state: 'pending' }] },
      ],
      productionFacts: [
        { productionId: 'pr-mine', intakes: [{ id: 'in-mine', status: 'pending' }] },
        { productionId: 'pr-other', intakes: [{ id: 'in-other', status: 'pending' }] },
      ],
      qcTasks: [
        { id: 'qc-mine', source: { kind: 'orderLine', orderId: 'o-mine', lineId: 'l-mine', productionId: 'pr-mine' }, dispositions: [{ id: 'conc-mine', kind: 'concession', status: 'pending' }] },
        { id: 'qc-other', source: { kind: 'orderLine', orderId: 'o-other', lineId: 'l-other', productionId: 'pr-other' }, dispositions: [{ id: 'conc-other', kind: 'concession', status: 'pending' }] },
      ],
      stock: [
        { id: 'st-mine', orderId: 'o-mine', lineId: 'l-mine', purchaseId: 'po-mine' },
        { id: 'st-other', orderId: 'o-other', lineId: 'l-other', purchaseId: 'po-other' },
      ],
    },
    platform: {
      claims: [
        { id: 'claim-mine', orderId: 'o-mine', dispositions: [{ id: 'disp-mine', state: 'pending' }] },
        { id: 'claim-other', orderId: 'o-other', dispositions: [{ id: 'disp-other', state: 'pending' }] },
      ],
      risks: [
        { id: 'risk-mine', orderId: 'o-mine', escalations: [{ id: 'esc-mine', decision: 'pending' }] },
        { id: 'risk-other', orderId: 'o-other', escalations: [{ id: 'esc-other', decision: 'pending' }] },
      ],
    },
    payables: {
      bills: [],
      payments: [],
      allocations: [],
      plans: [],
      requests: [],
      reversals: [],
      settlements: [],
      deductions: [],
      prepaymentMoves: [
        { id: 'pm-mine', purchaseId: 'po-mine', kind: 'refund', amount: 100 },
        { id: 'pm-other', purchaseId: 'po-other', kind: 'refund', amount: 200 },
      ],
    },
    events: [
      { id: 'ap-amend-m', entityType: 'approval', entityId: 'am-mine', text: '我方采购变更提级' },
      { id: 'ap-amend-o', entityType: 'approval', entityId: 'am-other', text: '他方采购变更提级' },
      { id: 'ap-close-m', entityType: 'approval', entityId: 'o-mine#close:l-mine', text: '我方条目结案提级' },
      { id: 'ap-close-o', entityType: 'approval', entityId: 'o-other#close:l-other', text: '他方条目结案提级' },
      { id: 'ap-over-m', entityType: 'approval', entityId: 'o-mine#overship:os-mine', text: '我方超量出运提级' },
      { id: 'ap-over-o', entityType: 'approval', entityId: 'o-other#overship:os-other', text: '他方超量出运提级' },
      { id: 'ap-cancel-m', entityType: 'approval', entityId: 'o-mine#cancel:can-mine', text: '我方取消订单提级' },
      { id: 'ap-cancel-o', entityType: 'approval', entityId: 'o-other#cancel:can-other', text: '他方取消订单提级' },
      { id: 'ap-claim-m', entityType: 'approval', entityId: 'disp-mine', text: '我方索赔处置提级' },
      { id: 'ap-claim-o', entityType: 'approval', entityId: 'disp-other', text: '他方索赔处置提级' },
      { id: 'ap-intake-m', entityType: 'approval', entityId: 'in-mine', text: '我方在制承接提级' },
      { id: 'ap-intake-o', entityType: 'approval', entityId: 'in-other', text: '他方在制承接提级' },
      { id: 'ap-conc-m', entityType: 'approval', entityId: 'conc-mine', text: '我方让步接收提级' },
      { id: 'ap-conc-o', entityType: 'approval', entityId: 'conc-other', text: '他方让步接收提级' },
      { id: 'ap-risk-m', entityType: 'approval', entityId: 'esc-mine', text: '我方风险提级' },
      { id: 'ap-risk-o', entityType: 'approval', entityId: 'esc-other', text: '他方风险提级' },
      { id: 'ev-proc-rfq-m', entityType: 'procurement', entityId: 'rfq-mine', text: '我方询价动态' },
      { id: 'ev-proc-rfq-o', entityType: 'procurement', entityId: 'rfq-other', text: '他方询价动态' },
      { id: 'ev-rfq-m', entityType: 'rfq', entityId: 'rfq-mine', text: '我方rfq动态' },
      { id: 'ev-rfq-o', entityType: 'rfq', entityId: 'rfq-other', text: '他方rfq动态' },
      { id: 'ev-purch-m', entityType: 'purchase', entityId: 'po-mine', text: '我方purchase动态' },
      { id: 'ev-purch-o', entityType: 'purchase', entityId: 'po-other', text: '他方purchase动态' },
      { id: 'ev-pay-pm-m', entityType: 'payable', entityId: 'pm-mine', text: '我方预付退转动态' },
      { id: 'ev-pay-pm-o', entityType: 'payable', entityId: 'pm-other', text: '他方预付退转动态' },
      { id: 'ev-pay-po-m', entityType: 'payable', entityId: 'po-mine', text: '我方隔离料核对动态' },
      { id: 'ev-pay-po-o', entityType: 'payable', entityId: 'po-other', text: '他方隔离料核对动态' },
      { id: 'ev-pay-st-m', entityType: 'payable', entityId: 'st-mine', text: '我方撤回隔离料核对' },
      { id: 'ev-pay-st-o', entityType: 'payable', entityId: 'st-other', text: '他方撤回隔离料核对' },
    ],
    tasks: [],
    notifications: [],
    calendar: [],
  };
  const scope = { actorId: 'member', userIds: ['member'], teamIds: [] };
  const view: any = applyDataScope(state, scope, 'member');
  expect(view.events.map((e: any) => e.id)).toEqual([
    'ap-amend-m', 'ap-close-m', 'ap-over-m', 'ap-cancel-m',
    'ap-claim-m', 'ap-intake-m', 'ap-conc-m', 'ap-risk-m',
    'ev-proc-rfq-m', 'ev-rfq-m', 'ev-purch-m',
    'ev-pay-pm-m', 'ev-pay-po-m', 'ev-pay-st-m',
  ]);
});

it('scopes platform.fabricCostSnapshots by creator or visible pricing trial link and blocks cross-team reference/writes', async () => {
  const { scopedReferenceViolation } = await import('./mistDataScope');
  const state: any = {
    customers: [{ id: 'c-a', ownerId: 'rep-a' }, { id: 'c-b', ownerId: 'rep-b' }],
    crm: { opportunities: [], followUps: [] },
    devs: [],
    market: {
      quotations: [
        { id: 'q-a', customerId: 'c-a', code: 'QT-A' },
        { id: 'q-b', customerId: 'c-b', code: 'QT-B' },
      ],
      suppliers: [],
    },
    orders: [{ id: 'o-a', customerId: 'c-a', ownerId: 'rep-a', type: 'fabric' }],
    orderLines: [],
    invoices: [],
    allocations: [],
    receipts: [],
    fulfillment: {
      shippingPlans: [
        { id: 'sp-a', code: 'SPL-A', state: 'planned', lines: [{ orderId: 'o-a', lineId: 'l-a', quantity: 10 }] },
        { id: 'sp-b', code: 'SPL-B', state: 'planned', lines: [{ orderId: 'o-b', lineId: 'l-b', quantity: 10 }] },
      ],
    },
    platform: {
      pricing: [
        { id: 'pr-a', quotationId: 'q-a', fabricCostSnapshotId: 'snap-b-linked' },
        { id: 'pr-b', quotationId: 'q-b', fabricCostSnapshotId: 'snap-b-private' },
      ],
      fabricCostSnapshots: [
        { id: 'snap-a-own', code: 'FC-A1', createdById: 'rep-a', note: 'A组自建核价' },
        { id: 'snap-b-linked', code: 'FC-B1', createdById: 'rep-b', note: '已挂入A组可见报价试算的核价' },
        { id: 'snap-b-private', code: 'FC-B2', createdById: 'rep-b', note: 'B组私密供应商底价 38 CNY' },
        { id: 'snap-legacy-unowned', code: 'FC-L1', createdById: '', note: '无创建人快照' },
      ],
    },
    events: [
      { id: 'ev-snap-a', entityType: 'pricing', entityId: 'snap-a-own', text: '保存面料工艺核价 FC-A1' },
      { id: 'ev-snap-b-linked', entityType: 'pricing', entityId: 'snap-b-linked', text: '保存面料工艺核价 FC-B1' },
      { id: 'ev-snap-b-priv', entityType: 'pricing', entityId: 'snap-b-private', text: '保存面料工艺核价 FC-B2 38 CNY' },
    ],
    tasks: [
      { id: 't-sp-a', kind: 'order-change-due:o-a:shippingPlan:sp-a', assigneeIds: [], target: { view: 'shipments', section: 'plans', id: 'sp-a' }, title: 'A计划核对' },
      { id: 't-sp-b', kind: 'order-change-due:o-b:shippingPlan:sp-b', assigneeIds: [], target: { view: 'shipments', section: 'plans', id: 'sp-b' }, title: 'B计划核对' },
    ],
    notifications: [],
    calendar: [],
  };
  const scopeA = { actorId: 'rep-a', userIds: ['rep-a'], teamIds: [] };
  const viewA: any = applyDataScope(state, scopeA, 'rep-a');

  // 仅放行 A 组自建快照 + A 组可见定价试算关联快照，彻底隔离 B 组私密快照与无主快照
  expect(viewA.platform.fabricCostSnapshots.map((s: any) => s.id)).toEqual(['snap-a-own', 'snap-b-linked']);
  expect(JSON.stringify(viewA)).not.toContain('38 CNY');
  expect(viewA.events.map((e: any) => e.id)).toEqual(['ev-snap-a', 'ev-snap-b-linked']);
  // 出运计划待办按 fulfillment.shippingPlans 精确校验可见性
  expect(viewA.tasks.map((t: any) => t.id)).toEqual(['t-sp-a']);

  // 越权引用拦截：A 组试图在 platform.pricing.save 中引用 B 组私密快照 ID 时被拒
  expect(scopedReferenceViolation(state, scopeA, { orderId: 'o-a', fabricCostSnapshotId: 'snap-b-private' })).toEqual({
    path: 'platform.fabricCostSnapshots',
    id: 'snap-b-private',
  });
  expect(scopedReferenceViolation(state, scopeA, { orderId: 'o-a', fabricCostSnapshotId: 'snap-a-own' })).toBeNull();
  expect(scopedReferenceViolation(state, scopeA, { orderId: 'o-a', fabricCostSnapshotId: 'snap-b-linked' })).toBeNull();

  // 写入校验：新建本人快照放行，伪造他人快照拒绝
  const afterOwn = structuredClone(state);
  afterOwn.platform.fabricCostSnapshots.push({ id: 'snap-a-new', code: 'FC-A2', createdById: 'rep-a' });
  expect(scopedWriteViolation(state, afterOwn, scopeA)).toBeNull();
  const afterForge = structuredClone(state);
  afterForge.platform.fabricCostSnapshots.push({ id: 'snap-forged', code: 'FC-F', createdById: 'rep-b' });
  expect(scopedWriteViolation(state, afterForge, scopeA)).toEqual({ path: 'platform.fabricCostSnapshots', id: 'snap-forged' });
});

it('P1-4 fixes targetOk route/section mapping: blocks cross-group document-center/development/pricing/bom/shared-customs leaks and retains legitimate L/C, rebate, and returnReceipt/stockCount/stockTransfer targets', () => {
  const state: any = {
    customers: [{ id: 'c-a', ownerId: 'rep-a' }, { id: 'c-b', ownerId: 'rep-b' }],
    crm: { opportunities: [], followUps: [] },
    devs: [
      { id: 'dev-a', customerId: 'c-a', ownerId: 'rep-a', values: {} },
      { id: 'dev-b', customerId: 'c-b', ownerId: 'rep-b', values: {} },
    ],
    market: {
      quotations: [
        { id: 'q-a', customerId: 'c-a', code: 'QT-A' },
        { id: 'q-b', customerId: 'c-b', code: 'QT-B' },
      ],
      suppliers: [],
    },
    orders: [
      { id: 'o-a', customerId: 'c-a', ownerId: 'rep-a', type: 'garment' },
      { id: 'o-b', customerId: 'c-b', ownerId: 'rep-b', type: 'garment' },
    ],
    orderLines: [
      { id: 'l-a', orderId: 'o-a' },
      { id: 'l-b', orderId: 'o-b' },
    ],
    invoices: [],
    allocations: [],
    receipts: [],
    letterOfCredits: [
      { id: 'lc-a', code: 'LC-A', lcNo: 'LC-A', customerId: 'c-a', orderIds: ['o-a'] },
      { id: 'lc-shared', code: 'LC-S', lcNo: 'LC-S', customerId: 'c-a', orderIds: ['o-a', 'o-b'] },
      { id: 'lc-b', code: 'LC-B', lcNo: 'LC-B', customerId: 'c-b', orderIds: ['o-b'] },
    ],
    exportRebate: {
      rates: [],
      claims: [
        { id: 'reb-a', customsId: 'cus-a', orderIds: ['o-a'] },
        { id: 'reb-b', customsId: 'cus-b', orderIds: ['o-b'] },
      ],
    },
    fulfillment: {
      shipments: [
        { id: 'ship-a', lines: [{ orderId: 'o-a', lineId: 'l-a', quantity: 10 }] },
        { id: 'ship-shared', lines: [{ orderId: 'o-a', lineId: 'l-a', quantity: 5 }, { orderId: 'o-b', lineId: 'l-b', quantity: 5 }] },
        { id: 'ship-b', lines: [{ orderId: 'o-b', lineId: 'l-b', quantity: 10 }] },
      ],
      packing: [
        { id: 'pk-a', lineId: 'l-a', shipmentId: 'ship-a' },
        { id: 'pk-shared', lineId: 'l-a', shipmentId: 'ship-shared' },
        { id: 'pk-b', lineId: 'l-b', shipmentId: 'ship-b' },
      ],
      documents: [
        { id: 'doc-a', shipmentId: 'ship-a', orderId: 'o-a' },
        { id: 'doc-shared', shipmentId: 'ship-shared', orderId: 'o-a' },
        { id: 'doc-b', shipmentId: 'ship-b', orderId: 'o-b' },
      ],
      customs: [
        { id: 'cus-a', shipmentId: 'ship-a', orderId: 'o-a' },
        { id: 'cus-shared', shipmentId: 'ship-shared', orderId: 'o-a' },
        { id: 'cus-b', shipmentId: 'ship-b', orderId: 'o-b' },
      ],
      stock: [
        { id: 'st-a', orderId: 'o-a', lineId: 'l-a' },
        { id: 'st-b', orderId: 'o-b', lineId: 'l-b' },
      ],
      returnReceipts: [
        { id: 'rt-a', claimId: 'cl-a' },
        { id: 'rt-b', claimId: 'cl-b' },
      ],
      stockCounts: [
        { id: 'sc-a', lines: [{ stockId: 'st-a' }] },
        { id: 'sc-mixed', lines: [{ stockId: 'st-a' }, { stockId: 'st-b' }] },
        { id: 'sc-b', lines: [{ stockId: 'st-b' }] },
      ],
      stockTransfers: [
        { id: 'tr-a', stockId: 'st-a' },
        { id: 'tr-b', stockId: 'st-b' },
      ],
    },
    platform: {
      claims: [
        { id: 'cl-a', orderId: 'o-a' },
        { id: 'cl-b', orderId: 'o-b' },
      ],
      pricing: [
        { id: 'pr-a', quotationId: 'q-a' },
        { id: 'pr-b', quotationId: 'q-b' },
      ],
      fabricCostSnapshots: [
        { id: 'snap-a', createdById: 'rep-a' },
        { id: 'snap-b', createdById: 'rep-b' },
      ],
      boms: [
        { id: 'bom-a', orderId: 'o-a' },
        { id: 'bom-b', orderId: 'o-b' },
      ],
    },
    events: [],
    tasks: [
      // 合法待办应保留
      { id: 't-doc-a', assigneeIds: [], target: { view: 'document-center', id: 'doc-a' }, title: 'A单证' },
      { id: 't-dev-a', assigneeIds: [], target: { view: 'development', id: 'dev-a' }, title: 'A开发' },
      { id: 't-pr-a', assigneeIds: [], target: { view: 'pricing', id: 'pr-a' }, title: 'A定价' },
      { id: 't-snap-a', assigneeIds: [], target: { view: 'pricing', id: 'snap-a' }, title: 'A核价快照' },
      { id: 't-bom-a', assigneeIds: [], target: { view: 'bom', id: 'bom-a' }, title: 'ABOM' },
      { id: 't-cus-a', assigneeIds: [], target: { view: 'customs', id: 'cus-a' }, title: 'A报关' },
      { id: 't-lc-a', assigneeIds: [], target: { view: 'customs', section: 'lc', id: 'lc-a' }, title: 'A信用证' },
      { id: 't-reb-a', assigneeIds: [], target: { view: 'customs', section: 'rebate', id: 'reb-a' }, title: 'A退税申报' },
      { id: 't-reb-cus-a', assigneeIds: [], target: { view: 'customs', section: 'rebate', id: 'cus-a' }, title: 'A改单复核退税' },
      { id: 't-rt-a', assigneeIds: [], target: { view: 'inventory', id: 'rt-a', section: 'claim:cl-a' }, title: 'A售后退货' },
      { id: 't-sc-a', assigneeIds: [], target: { view: 'inventory', id: 'sc-a' }, title: 'A盘点' },
      { id: 't-tr-a', assigneeIds: [], target: { view: 'inventory', id: 'tr-a' }, title: 'A调拨' },
      // 跨组或共用拼箱/共享L/C待办应严格拦截
      { id: 't-doc-shared', assigneeIds: [], target: { view: 'document-center', id: 'doc-shared' }, title: '拼箱单证泄漏' },
      { id: 't-doc-legacy-shared', assigneeIds: [], target: { view: 'documents', id: 'doc-shared' }, title: '旧路由拼箱单证泄漏' },
      { id: 't-doc-b', assigneeIds: [], target: { view: 'document-center', id: 'doc-b' }, title: 'B单证泄漏' },
      { id: 't-doc-noid', assigneeIds: [], target: { view: 'document-center' }, title: '无ID单证泄漏' },
      { id: 't-dev-b', assigneeIds: [], target: { view: 'development', id: 'dev-b' }, title: 'B开发泄漏' },
      { id: 't-pr-b', assigneeIds: [], target: { view: 'pricing', id: 'pr-b' }, title: 'B定价泄漏' },
      { id: 't-snap-b', assigneeIds: [], target: { view: 'pricing', id: 'snap-b' }, title: 'B核价泄漏' },
      { id: 't-bom-b', assigneeIds: [], target: { view: 'bom', id: 'bom-b' }, title: 'BBOM泄漏' },
      { id: 't-cus-shared', assigneeIds: [], target: { view: 'customs', id: 'cus-shared' }, title: '拼箱报关泄漏' },
      { id: 't-cus-b', assigneeIds: [], target: { view: 'customs', id: 'cus-b' }, title: 'B报关泄漏' },
      { id: 't-lc-shared', assigneeIds: [], target: { view: 'customs', section: 'lc', id: 'lc-shared' }, title: '跨组L/C泄漏' },
      { id: 't-lc-b', assigneeIds: [], target: { view: 'customs', section: 'lc', id: 'lc-b' }, title: 'B信用证泄漏' },
      { id: 't-reb-b', assigneeIds: [], target: { view: 'customs', section: 'rebate', id: 'reb-b' }, title: 'B退税泄漏' },
      { id: 't-reb-cus-shared', assigneeIds: [], target: { view: 'customs', section: 'rebate', id: 'cus-shared' }, title: '拼箱改单退税泄漏' },
      { id: 't-rt-b', assigneeIds: [], target: { view: 'inventory', id: 'rt-b', section: 'claim:cl-b' }, title: 'B售后退货泄漏' },
      { id: 't-sc-mixed', assigneeIds: [], target: { view: 'inventory', id: 'sc-mixed' }, title: '跨组混合盘点泄漏' },
      { id: 't-sc-b', assigneeIds: [], target: { view: 'inventory', id: 'sc-b' }, title: 'B盘点泄漏' },
      { id: 't-tr-b', assigneeIds: [], target: { view: 'inventory', id: 'tr-b' }, title: 'B调拨泄漏' },
    ],
    notifications: [
      { id: 'n-lc-a', title: '信用证交单', target: { view: 'customs', section: 'lc', id: 'lc-a' } },
      { id: 'n-lc-shared', title: '跨组信用证', target: { view: 'customs', section: 'lc', id: 'lc-shared' } },
      { id: 'n-reb-a', title: '退税审批', target: { view: 'customs', section: 'rebate', id: 'reb-a' } },
      { id: 'n-reb-b', title: 'B退税审批', target: { view: 'customs', section: 'rebate', id: 'reb-b' } },
      { id: 'n-doc-shared', title: '拼箱单证', target: { view: 'document-center', id: 'doc-shared' } },
      { id: 'n-dev-b', title: 'B开发动态', target: { view: 'development', id: 'dev-b' } },
      { id: 'n-bom-b', title: 'BBOM动态', target: { view: 'bom', id: 'bom-b' } },
    ],
    calendar: [
      { id: 'cal-lc-a', title: 'L/C 装期', target: { view: 'customs', section: 'lc', id: 'lc-a' } },
      { id: 'cal-cus-shared', title: '拼箱报关日', target: { view: 'customs', id: 'cus-shared' } },
      { id: 'cal-pr-b', title: 'B组报价复核', target: { view: 'pricing', id: 'pr-b' } },
      { id: 'cal-rt-a', title: '退货到库', target: { view: 'inventory', id: 'rt-a' } },
      { id: 'cal-rt-b', title: 'B组退货到库', target: { view: 'inventory', id: 'rt-b' } },
    ],
  };

  const viewA: any = applyDataScope(state, { actorId: 'rep-a', userIds: ['rep-a'], teamIds: [] }, 'rep-a');
  expect(viewA.tasks.map((t: any) => t.id)).toEqual([
    't-doc-a', 't-dev-a', 't-pr-a', 't-snap-a', 't-bom-a',
    't-cus-a', 't-lc-a', 't-reb-a', 't-reb-cus-a',
    't-rt-a', 't-sc-a', 't-tr-a',
  ]);
  expect(viewA.notifications.map((n: any) => n.id)).toEqual(['n-lc-a', 'n-reb-a']);
  expect(viewA.calendar.map((c: any) => c.id)).toEqual(['cal-lc-a', 'cal-rt-a']);
});

it('P1-2 uses an explicit field allowlist for partial shipments so cross-team histories and evidence cannot leak', () => {
  const state: any = {
    customers: [{ id: 'mine', ownerId: 'member' }, { id: 'other', ownerId: 'another' }],
    crm: { opportunities: [], followUps: [] },
    devs: [],
    market: { quotations: [], suppliers: [] },
    orders: [
      { id: 'order-mine', customerId: 'mine', ownerId: 'member', type: 'garment' },
      { id: 'order-other', customerId: 'other', ownerId: 'another', type: 'garment' },
    ],
    orderLines: [
      { id: 'line-mine', orderId: 'order-mine' },
      { id: 'line-other', orderId: 'order-other' },
    ],
    fulfillment: {
      shipments: [{
        id: 'shp-shared',
        code: 'SHP-SHARED',
        customerId: 'mine',
        customer: 'Demo Buyer',
        domain: 'garment',
        tradeScope: 'export',
        consignee: 'Demo Consignee',
        mode: 'sea',
        portOfLoading: 'Shanghai',
        portOfDischarge: 'Rotterdam',
        incoterm: 'FOB',
        plannedDate: '2026-12-28',
        booking: 'BK-99',
        state: 'ready',
        requestedBy: 'Member',
        requesterId: 'member',
        createdAt: '2026-12-01T00:00:00Z',
        departedAt: '2026-12-29T00:00:00Z',
        shippingPlanId: 'secret-other-plan',
        lines: [
          { orderId: 'order-mine', lineId: 'line-mine', quantity: 5, factoryConfirmedAt: '2026-12-02' },
          { orderId: 'order-other', lineId: 'line-other', quantity: 10, factoryConfirmedAt: '2026-12-02' },
        ],
        note: 'private cross-team note',
        fileIds: ['secret-file'],
        documentDispatches: [{ id: 'd-1', evidence: 'secret-dispatch' }],
        returned: { at: '2026-12-03', actor: 'Logistics', reason: 'SECRET-RETURN-REASON' },
        returnHistory: [{ at: '2026-12-03', actor: 'Logistics', reason: 'SECRET-RETURN-HIST' }],
        factoryHandover: { at: '2026-12-04', actor: 'Logistics', evidence: 'SECRET-FACTORY-EV' },
        factoryHandoverHistory: [{ at: '2026-12-04', actor: 'Logistics', evidence: 'SECRET-FACTORY-HIST', reversed: { at: '2026-12-05', actor: 'L', evidence: 'REV' } }],
        warehouseIssues: [{ stockId: 'SECRET-OTHER-STOCK-ID', at: '2026-12-04', actor: 'W', actorId: 'w', evidence: 'SECRET-WH-EV' }],
        bookingChanges: [{ from: 'BK-0', to: 'BK-99', reason: 'SECRET-BOOKING-REASON', fee: { amount: 999, currency: 'USD' }, at: '2026-12-05', actor: 'L' }],
        arrival: { at: '2027-01-10', evidence: 'SECRET-ARRIVAL-EV', actor: 'L' },
        reversedArrivals: [{ at: '2027-01-09', evidence: 'SECRET-REV-ARRIVAL', actor: 'L', reversedAt: '2027-01-10', reversedBy: 'L', reason: 'typo' }],
        delivered: { at: '2027-01-12', receiver: 'SECRET-RECEIVER', evidence: 'SECRET-POD-EV', fileIds: ['secret-pod-file'], actor: 'L' },
        reversedDeliveries: [{ at: '2027-01-11', receiver: 'SECRET-REV-RECEIVER', evidence: 'SECRET-REV-POD', fileIds: ['secret-rev-pod'], actor: 'L', reversedAt: '2027-01-12', reversedBy: 'L', reason: 'fix' }],
        departureEvidence: 'SECRET-DEP-EV',
        cancelReason: 'SECRET-CANCEL',
        packingDetailEvidence: { at: '2026-12-02', actor: 'L', evidence: 'SECRET-PACK', documentIds: ['secret-pack-doc'] },
        handoff: { at: '2026-12-02', actor: 'OtherActor', scope: true, terms: true, payment: true },
        accepted: { at: '2026-12-02', actor: 'Logistics' },
        futureUnlistedField: 'SECRET-FUTURE-FIELD',
        transport: {
          vessel: 'MV Demo',
          voyage: 'V12',
          forwarder: 'Demo Forwarder',
          forwarderRelationId: 'secret-rel-id',
          etd: '2026-12-28',
          eta: '2027-01-10',
          cutoff: '2026-12-26',
          containers: [{ type: '40HQ', number: 'SECRET-CNTR', seal: 'SECRET-SEAL' }],
          mainMark: 'SECRET-OTHER-CUSTOMER-PO',
          sideMark: 'SECRET-SIDE-MARK',
        },
      }],
      documents: [{ id: 'doc-1', shipmentId: 'shp-shared', fileIds: ['secret-doc-file'] }],
      customs: [{ id: 'cus-1', shipmentId: 'shp-shared', fileIds: ['secret-cus-file'] }],
    },
    files: [{ id: 'secret-pod-file' }, { id: 'secret-doc-file' }],
    platform: {}, events: [], tasks: [], notifications: [], calendar: [],
  };
  const projected: any = applyDataScope(state, { userIds: ['member'], teamIds: [] }, 'member');
  const shp = projected.fulfillment.shipments[0];
  expect(shp).toMatchObject({
    id: 'shp-shared',
    code: 'SHP-SHARED',
    customerId: 'mine',
    customer: 'Demo Buyer',
    domain: 'garment',
    tradeScope: 'export',
    consignee: 'Demo Consignee',
    mode: 'sea',
    portOfLoading: 'Shanghai',
    portOfDischarge: 'Rotterdam',
    incoterm: 'FOB',
    plannedDate: '2026-12-28',
    booking: 'BK-99',
    state: 'ready',
    requestedBy: 'Member',
    requesterId: 'member',
    createdAt: '2026-12-01T00:00:00Z',
    departedAt: '2026-12-29T00:00:00Z',
    transport: { vessel: 'MV Demo', voyage: 'V12', forwarder: 'Demo Forwarder', etd: '2026-12-28', eta: '2027-01-10', cutoff: '2026-12-26' },
    hiddenCount: 1,
    note: '',
    fileIds: [],
    documentDispatches: [],
  });
  expect(shp.lines.map((l: any) => l.orderId)).toEqual(['order-mine']);
  for (const forbiddenKey of [
    'returned', 'returnHistory', 'factoryHandover', 'factoryHandoverHistory',
    'warehouseIssues', 'bookingChanges', 'arrival', 'reversedArrivals',
    'delivered', 'reversedDeliveries', 'departureEvidence', 'cancelReason',
    'packingDetailEvidence', 'shippingPlanId', 'handoff', 'accepted', 'futureUnlistedField',
  ]) {
    expect(shp, forbiddenKey).not.toHaveProperty(forbiddenKey);
  }
  const serialized = JSON.stringify(shp);
  expect(serialized).not.toMatch(/SECRET-/);
});

it('P2-8 maps missing target views and fails closed on unknown target.view values', () => {
  const state: any = {
    customers: [{ id: 'cust-a', ownerId: 'rep-a' }, { id: 'cust-b', ownerId: 'rep-b' }],
    crm: { opportunities: [], followUps: [] },
    devs: [],
    market: {
      quotations: [],
      suppliers: [],
      relations: [
        { id: 'rel-a', customerId: 'cust-a' },
        { id: 'rel-b', customerId: 'cust-b' },
      ],
    },
    orders: [
      { id: 'o-a', customerId: 'cust-a', ownerId: 'rep-a', type: 'garment' },
      { id: 'o-b', customerId: 'cust-b', ownerId: 'rep-b', type: 'garment' },
    ],
    orderLines: [{ id: 'l-a', orderId: 'o-a' }, { id: 'l-b', orderId: 'o-b' }],
    invoices: [],
    allocations: [],
    receipts: [
      { id: 'rc-a', payer: 'A', amount: 100, remaining: 0, currency: 'USD' },
      { id: 'rc-b', payer: 'B', amount: 100, remaining: 0, currency: 'USD' },
    ],
    orderFunding: {
      assignments: [
        { id: 'fund-a', receiptId: 'rc-a', orderId: 'o-a', state: 'active' },
        { id: 'fund-b', receiptId: 'rc-b', orderId: 'o-b', state: 'active' },
      ],
    },
    payables: {
      bills: [
        { id: 'bill-a', lines: [{ purchaseId: 'po-a' }] },
        { id: 'bill-b', lines: [{ purchaseId: 'po-b' }] },
      ],
    },
    fulfillment: {
      purchases: [
        { id: 'po-a', orderId: 'o-a' },
        { id: 'po-b', orderId: 'o-b' },
      ],
      shipments: [
        { id: 'shp-a', lines: [{ orderId: 'o-a', lineId: 'l-a', quantity: 1 }] },
        { id: 'shp-shared', lines: [{ orderId: 'o-a', lineId: 'l-a', quantity: 1 }, { orderId: 'o-b', lineId: 'l-b', quantity: 1 }] },
        { id: 'shp-b', lines: [{ orderId: 'o-b', lineId: 'l-b', quantity: 1 }] },
      ],
      packing: [
        { id: 'pk-a', shipmentId: 'shp-a', lineId: 'l-a' },
        { id: 'pk-b', shipmentId: 'shp-b', lineId: 'l-b' },
      ],
    },
    platform: {},
    events: [],
    tasks: [],
    calendar: [],
    notifications: [
      { id: 'ok-pay', title: 'A', target: { view: 'payables', id: 'bill-a' } },
      { id: 'no-pay', title: 'B', target: { view: 'payables', id: 'bill-b' } },
      { id: 'no-pay-noid', title: 'B', target: { view: 'payables' } },
      { id: 'ok-rc', title: 'A', target: { view: 'receipts', id: 'rc-a' } },
      { id: 'no-rc', title: 'B', target: { view: 'receipts', id: 'rc-b' } },
      { id: 'ok-fund', title: 'A', target: { view: 'funding', id: 'fund-a' } },
      { id: 'no-fund', title: 'B', target: { view: 'funding', id: 'fund-b' } },
      { id: 'ok-cust', title: 'A', target: { view: 'customers', id: 'cust-a' } },
      { id: 'no-cust', title: 'B', target: { view: 'customers', id: 'cust-b' } },
      { id: 'ok-rel', title: 'A', target: { view: 'relations', id: 'rel-a' } },
      { id: 'no-rel', title: 'B', target: { view: 'relations', id: 'rel-b' } },
      { id: 'ok-ship', title: 'A', target: { view: 'shipping', id: 'shp-a' } },
      { id: 'no-ship-shared', title: 'S', target: { view: 'shipping', id: 'shp-shared' } },
      { id: 'no-ship', title: 'B', target: { view: 'shipping', id: 'shp-b' } },
      { id: 'ok-pack', title: 'A', target: { view: 'packing', id: 'pk-a' } },
      { id: 'no-pack', title: 'B', target: { view: 'packing', id: 'pk-b' } },
      { id: 'ok-cockpit', title: 'C', target: { view: 'cockpit' } },
      { id: 'no-unknown', title: 'U', target: { view: 'synthetic-unmapped-view', id: 'any' } },
      { id: 'no-unknown-noid', title: 'U', target: { view: 'synthetic-unmapped-view' } },
    ],
  };
  // Set allocations linking receipts to visible/hidden invoices so rc-a is complete-visible.
  state.invoices = [{ id: 'inv-a', orderId: 'o-a' }, { id: 'inv-b', orderId: 'o-b' }];
  state.allocations = [{ id: 'al-a', receiptId: 'rc-a', invoiceId: 'inv-a', amount: 100 }, { id: 'al-b', receiptId: 'rc-b', invoiceId: 'inv-b', amount: 100 }];
  state.fulfillment.packing = [{ id: 'pk-a', shipmentId: 'shp-a', lineId: 'l-a' }, { id: 'pk-b', shipmentId: 'shp-b', lineId: 'l-b' }];
  // Explicitly mark packing visible via teamScope record or owned shipment — note teamScope graph derives fulfillment.packing via shipments/orders!
  const viewA: any = applyDataScope(state, { actorId: 'rep-a', userIds: ['rep-a'], teamIds: [] }, 'rep-a');
  expect(viewA.notifications.map((n: any) => n.id)).toEqual([
    'ok-pay', 'ok-rc', 'ok-fund', 'ok-cust', 'ok-rel', 'ok-ship', 'ok-pack', 'ok-cockpit',
  ]);
});

it('W73-Fix-E: blocks scoped statement generation for hidden receipts matched via payer abbreviation or relation alias', () => {
  const base: any = {
    customers: [{ id: 'c-a', name: 'Northstar Apparel Limited', ownerId: 'rep-a' }, { id: 'c-b', name: 'Other Buyer', ownerId: 'rep-b' }],
    crm: { opportunities: [], followUps: [] },
    devs: [],
    market: {
      quotations: [],
      suppliers: [],
      relations: [{ id: 'rel-a', customerId: 'c-a', name: 'Northstar Apparel Limited', aliases: ['NS Holdings Corp'] }],
    },
    orders: [{ id: 'o-a', customerId: 'c-a', ownerId: 'rep-a', type: 'garment' }, { id: 'o-b', customerId: 'c-b', ownerId: 'rep-b', type: 'garment' }],
    orderLines: [],
    invoices: [{ id: 'inv-a', customerId: 'c-a', orderId: 'o-a', amount: 100, open: 100, currency: 'USD' }],
    allocations: [],
    receipts: [{ id: 'rc-hidden-abbrev', code: 'RC-ABBR', date: '2026-10-01', payer: 'NORTHSTAR APPAREL LTD.', amount: 50, remaining: 50, currency: 'USD', ref: '', state: 'unclaimed' }],
    fulfillment: {},
    platform: {},
    events: [],
    tasks: [],
    notifications: [],
    calendar: [],
  };
  expect(canGenerateScopedStatement(base, { userIds: ['rep-a'], teamIds: [] }, 'c-a')).toBe(false);

  const aliasState = structuredClone(base);
  aliasState.receipts[0].payer = 'NS HOLDINGS CORPORATION';
  expect(canGenerateScopedStatement(aliasState, { userIds: ['rep-a'], teamIds: [] }, 'c-a')).toBe(false);

  const unrelatedState = structuredClone(base);
  unrelatedState.receipts[0].payer = 'Unrelated Company Ltd';
  expect(canGenerateScopedStatement(unrelatedState, { userIds: ['rep-a'], teamIds: [] }, 'c-a')).toBe(true);
});

it('W73-Fix-E: sums partialReceipts with exact mistMoneyMinor, skips malformed allocation rows, and includes payables.deductions in payablePaths', () => {
  const state: any = {
    customers: [{ id: 'mine', ownerId: 'member' }, { id: 'other', ownerId: 'another' }],
    crm: { opportunities: [], followUps: [] },
    devs: [],
    market: { quotations: [], suppliers: [] },
    orders: [
      { id: 'o-mine', customerId: 'mine', ownerId: 'member', type: 'garment' },
      { id: 'o-other', customerId: 'other', ownerId: 'another', type: 'garment' },
    ],
    orderLines: [],
    invoices: [
      { id: 'inv-mine', orderId: 'o-mine' },
      { id: 'inv-other', orderId: 'o-other' },
    ],
    receipts: [
      { id: 'rc-float', code: 'RC-F', date: '2026-10-01', payer: 'Buyer', amount: 10, remaining: 0, currency: 'USD', ref: '', state: 'matched' },
      { id: 'rc-bad', code: 'RC-BAD', date: '2026-10-01', payer: 'Buyer', amount: 10, remaining: 0, currency: 'USD', ref: '', state: 'matched' },
    ],
    allocations: [
      { id: 'al-1', receiptId: 'rc-float', invoiceId: 'inv-mine', amount: 0.1, currency: 'USD' },
      { id: 'al-2', receiptId: 'rc-float', invoiceId: 'inv-mine', amount: 0.2, currency: 'USD' },
      { id: 'al-3', receiptId: 'rc-float', invoiceId: 'inv-other', amount: 9.7, currency: 'USD' },
      { id: 'al-bad-1', receiptId: 'rc-bad', invoiceId: 'inv-mine', amount: Number.NaN, currency: 'USD' },
      { id: 'al-bad-2', receiptId: 'rc-bad', invoiceId: 'inv-other', amount: 5, currency: 'USD' },
    ],
    fulfillment: {
      purchases: [{ id: 'po-mine', orderId: 'o-mine' }, { id: 'po-other', orderId: 'o-other' }],
    },
    payables: {
      bills: [{ id: 'bill-mine', lines: [{ purchaseId: 'po-mine' }] }, { id: 'bill-other', lines: [{ purchaseId: 'po-other' }] }],
      deductions: [{ id: 'ded-mine', billId: 'bill-mine', claimId: 'cl-mine' }, { id: 'ded-other', billId: 'bill-other', claimId: 'cl-other' }],
    },
    platform: {
      claims: [{ id: 'cl-mine', orderId: 'o-mine' }, { id: 'cl-other', orderId: 'o-other' }],
    },
    events: [
      { id: 'ev-ded-mine', entityType: 'payable', entityId: 'ded-mine' },
      { id: 'ev-ded-other', entityType: 'payable', entityId: 'ded-other' },
    ],
    tasks: [],
    notifications: [
      { id: 'n-ded-mine', title: 'mine', target: { view: 'payables', id: 'ded-mine' } },
      { id: 'n-ded-other', title: 'other', target: { view: 'payables', id: 'ded-other' } },
    ],
    calendar: [],
  };
  const projected: any = applyDataScope(state, { actorId: 'member', userIds: ['member'], teamIds: [] }, 'member');
  expect(projected.partialReceipts).toEqual([
    { id: 'rc-float', code: 'RC-F', date: '2026-10-01', payer: 'Buyer', currency: 'USD', visibleAllocatedAmount: 0.3, hiddenCount: 1 },
  ]);
  expect(projected.notifications.map((n: any) => n.id)).toEqual(['n-ded-mine']);
  expect(projected.events.map((e: any) => e.id)).toEqual(['ev-ded-mine']);
});

it('W82-Fix-A P2-7: applyDataScope fails closed on Object.prototype lookup keys without throwing', () => {
  const state: any = {
    customers: [{ id: 'c1', ownerId: 'member' }],
    crm: {
      followUps: [
        { id: 'fu-proto', customerId: 'c1', link: { kind: 'constructor', id: 'x' } },
        { id: 'fu-ok', customerId: 'c1' },
      ],
    },
    events: [
      { id: 'ev-proto', entityType: 'toString', entityId: 'x' },
    ],
    tasks: [],
    notifications: [
      { id: 'n-proto', title: 'proto', target: { view: 'constructor', id: 'x' } },
    ],
    calendar: [],
  };
  const projected: any = applyDataScope(state, { actorId: 'member', userIds: ['member'], teamIds: [] }, 'member');
  expect(projected.crm.followUps.map((r: any) => r.id)).toEqual(['fu-ok']);
  expect(projected.events).toEqual([]);
  expect(projected.notifications).toEqual([]);
});
