import {retainFixtureFactoryTasks} from '../shared/__tests__/utils/devClose';
import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {applyMistCommand,createMistState,type DevelopmentValues} from '../shared/mistWorkspace';
import {withTestFactories} from '../shared/__tests__/utils/devFactories';
import type {TokenPayload} from '../auth/service';
import {agentGet,agentGetQuotationForOrder,agentQuery,agentRelated} from './agentRead';
import {collectTaskSources,taskReadHash,taskScopeHash,taskSourcesVisible} from './agentTaskVisibility';

const actor={userId:'owner',permissions:['emails:read','orders:read'],roles:[],departmentIds:[],authorizationLoaded:true} as TokenPayload;
const state=()=>createMistState({id:randomUUID,actorName:'Test',now:'2026-11-01T00:00:00Z'},'empty');
it('identifies the RFQ section in a supplier inquiry return link',()=>{
 const s=state();s.rfqs=[{id:'rfq-return',code:'RFQ-RETURN'} as any];const result=agentGet(s,{...actor,permissions:['procurement:read']},'rfq','rfq-return'),url=new URL(result.link!);
 expect(url.searchParams.get('view')).toBe('procurement');expect(url.searchParams.get('section')).toBe('rfq');expect(url.searchParams.get('id')).toBe('rfq-return');
});
it('returns a small deep review record in full rather than dropping it at an arbitrary nesting depth',()=>{
 const s=state(),mail={id:'mail',subject:'Production request',body:'Original message',submissions:[{items:[{source:{review:{details:[{result:'accepted',note:'Complete original fact'}]}}}]}]};s.email.messages.push(mail as any);
 const result=agentGet(s,actor,'email','mail');expect(result.truncated).toBe(false);expect(result.data).toEqual(mail);
});
it('retains every item and a longer body when the full business record still fits the response budget',()=>{
 const s=state(),mail={id:'mail',subject:'Order notes',body:'x'.repeat(11000),links:Array.from({length:40},(_,i)=>({kind:'order',id:'order-'+i}))};s.email.messages.push(mail as any);
 const result=agentGet(s,actor,'email','mail');expect(result.truncated).toBe(false);expect(result.data.body).toHaveLength(11000);expect(result.data.links).toHaveLength(40);expect(JSON.stringify(result).length).toBeLessThan(20000);
});
it('keeps the hard budget and explicit incompleteness for a record that does not fit',()=>{
 const s=state();s.orders.push({id:'order',code:'SO-1',note:'x'.repeat(30000)} as any);const result=agentGet(s,actor,'order','order');expect(result.truncated).toBe(true);expect(JSON.stringify(result).length).toBeLessThan(20000);expect(result.readHint).toContain('不完整');
});
it('does not expose embedded image bytes or revive internal mail send request and transport fields',()=>{
 const s=state();s.orders.push({id:'order',code:'SO-1',img:'data:image/png;base64,private-image',detail:{img:'private-nested-image',name:'Visible'}} as any);expect(JSON.stringify(agentGet(s,actor,'order','order'))).not.toContain('private-');
 s.email.sends.push({id:'send',subject:'Order',from:'staff@example.test',to:'buyer@example.test',body:'Text',status:'sent',requestId:'private-key',response:'private-transport'} as any);expect(JSON.stringify(agentGet(s,actor,'email_send','send'))).not.toContain('private-');
});
it('still gates the entire record with the caller current type permission',()=>{
 const s=state();s.orders.push({id:'order',code:'SO-1',detail:{nested:{secret:'not allowed'}}} as any);expect(()=>agentGet(s,{...actor,permissionCeiling:[]},'order','order')).toThrow('无权读取');
});

it('returns to the exact development version or order line rather than the current version',()=>{
 const s=state();s.versions.push({id:'old-version',devId:'development'} as any);s.orderLines.push({id:'line-2',orderId:'order'} as any);
 expect(agentGet(s,{...actor,permissions:['products:read','orders:read']},'dev_version','old-version').link).toContain('versionId=old-version');
 expect(agentGet(s,actor,'order_line','line-2').link).toContain('orderLineId=line-2');
});
it('finds a development draft by its business fields and reads the exact draft with attachment references',()=>{
 const s=state();s.drafts.push({id:'draft',values:{name:'羊毛大衣',style:'NW-31',customer:'Northwind',fabric:'80% wool'},fileIds:['source'],updatedAt:'2026-11-11',ownerId:'sales'} as any);s.files.push({id:'source',name:'RFQ.docx',mimeType:'application/octet-stream',size:100} as any);
 const permitted={...actor,permissions:['products:read','relations:read']};
 expect(agentQuery(s,permitted,{type:'development_draft',q:'NW-31'}).results.map(r=>r.id)).toEqual(['draft']);
 expect(agentQuery(s,permitted,{type:'development_draft',q:'draft'}).results.map(r=>r.id)).toEqual(['draft']);
 const result=agentGet(s,permitted,'development_draft','draft');expect(result.link).toContain('view=development%2Fnew');expect(result.link).toContain('id=draft');expect(result.data).toEqual(s.drafts[0]);expect(result.label).toBe('羊毛大衣');expect(result.attachments?.[0].fileId).toBe('source');
 const noCustResult=agentGet(s,{...actor,permissions:['products:read']},'development_draft','draft');expect((noCustResult.data as any).values.customer).toBe('已隐藏');
 expect(()=>agentGet(s,{...actor,permissionCeiling:[]},'development_draft','draft')).toThrow('无权读取');
});

function legacyClosedDevelopment(){
 let next=0;const context={id:()=>`read-reopen-${++next}`,actorId:'owner',actorName:'原业务',now:'2026-11-18T04:00:00.000Z'};let s=withTestFactories(createMistState(context,'empty'));
 s.customers.push({id:'client',name:'客户',code:'C',country:'',city:'',industry:'',owner:'',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:''});
 const values:DevelopmentValues={name:'外套',customer:'client',style:'ST-1',season:'AW',category:'外套',kind:'new',fabric:'羊毛',color:'灰',target:'',sizeBase:'M',goal:'版型',factories:['A厂'],due:'2026-11-21',collaborators:[],sampleQuantity:1};
 const submitted=applyMistCommand(s,{type:'development.submit',payload:{values,fileIds:[]}},context),created=submitted.result as any;s=submitted.state;
 s=applyMistCommand(s,{type:'development.close',payload:{devId:created.devId,kind:'cancelled',reason:'客户暂缓',...retainFixtureFactoryTasks(s,created.devId)}},context).state;
 const dev=s.devs.find(d=>d.id===created.devId)!,event=s.events[0];delete dev.closure!.id;delete event.developmentLifecycle;
 return{s,dev,event,context,permitted:{...actor,permissions:['products:read','suppliers:read','relations:read']} as TokenPayload};
}
it('exposes a unique legacy closure source outside development data so the machine can use its exact reopen token',()=>{
 const {s,dev,event,context,permitted}=legacyClosedDevelopment(),before=structuredClone(s),result=agentGet(s,permitted,'development',dev.id);
 expect((result as any).reopenSource).toEqual({closureId:event.id,expectedVersionId:dev.currentVersionId});
 const {img:_image,...visible}=dev;expect(result.data).toEqual(visible);expect(result.data).not.toHaveProperty('reopenSource');expect(s).toEqual(before);expect(dev.closure!.id).toBeUndefined();
 const noCustDev=agentGet(s,{...actor,permissions:['products:read','suppliers:read']} as TokenPayload,'development',dev.id);expect((noCustDev.data as any).customer).toBe('已隐藏');expect((noCustDev.data as any).customerId).toBe('');
 const tracked=collectTaskSources({workspace:{revision:12},object:result},s,[]).find(ref=>ref.path==='devs'&&ref.id===dev.id);
 expect(tracked?.fullReadHash).toBe(taskReadHash(visible));
 expect(agentQuery(s,permitted,{type:'development',q:dev.code}).results[0].summary).not.toHaveProperty('reopenSource');
 const source=(result as any).reopenSource,reopened=applyMistCommand(s,{type:'development.reopen',payload:{devId:dev.id,...source,reason:'继续开发'}},context).state;
 expect(reopened.devs.find(item=>item.id===dev.id)!.closure).toBeUndefined();expect(reopened.events.find(item=>item.id===event.id)).toEqual(before.events[0]);
});
it('keeps exact closure identifiers outside compacted data without exceeding the original data-plus-metadata budget',()=>{
 const {s,dev,event,permitted}=legacyClosedDevelopment();dev.values.goal='x'.repeat(25000);const before=structuredClone(s),result=agentGet(s,permitted,'development',dev.id);
 expect(result.truncated).toBe(true);expect((result as any).reopenSource).toEqual({closureId:event.id,expectedVersionId:dev.currentVersionId});
 expect(JSON.stringify({data:result.data,reopenSource:(result as any).reopenSource}).length).toBeLessThanOrEqual(16000);expect(s).toEqual(before);
});
it.each(['missing','ambiguous','another development'] as const)('does not invent a legacy reopen token from %s events',kind=>{
 const {s,dev,event,permitted}=legacyClosedDevelopment();if(kind==='missing')s.events=[];if(kind==='ambiguous')s.events.push({...structuredClone(event),id:'second-event'});if(kind==='another development')event.entityId='hidden-development';
 expect((agentGet(s,permitted,'development',dev.id) as any).reopenSource).toBeNull();
});
it('uses the trusted new closure ID directly and does not make events readable as another object type',()=>{
 const {s,dev,permitted}=legacyClosedDevelopment();dev.closure!.id='new-server-closure';s.events=[];
 expect((agentGet(s,permitted,'development',dev.id) as any).reopenSource).toEqual({closureId:'new-server-closure',expectedVersionId:dev.currentVersionId});
 expect(()=>agentGet(s,permitted,'event','event-id')).toThrow('不支持的对象类型');
});
it('does not derive metadata for an invisible development or a caller without current read authority',()=>{
 const {s,dev,permitted}=legacyClosedDevelopment();expect(()=>agentGet(s,{...permitted,permissionCeiling:[]},'development',dev.id)).toThrow('无权读取');
 s.devs=[];expect(()=>agentGet(s,permitted,'development',dev.id)).toThrow('不可见');
});
it('does not reuse a past token for an open development or truncate an oversized identity into another token',()=>{
 const {s,dev,permitted}=legacyClosedDevelopment();const closure=dev.closure;delete dev.closure;
 expect(agentGet(s,permitted,'development',dev.id).reopenSource).toBeNull();dev.closure={...closure!,id:'x'.repeat(201)};
 expect(agentGet(s,permitted,'development',dev.id).reopenSource).toBeNull();
});


it('relates every order produced by split quotation lines in both directions', () => {
 const s=state(), reader={...actor,permissions:['orders:read','quotations:read']} as TokenPayload;
 s.orders.push(...['first','second','unrelated'].map(id=>({id,code:`SO-${id}`} as any)));
 const conversion=(orderId:string)=>({conversion:{orderId,orderCode:`SO-${orderId}`}});
 s.market.quotations.push(
  {id:'split',code:'QT-SPLIT',customerId:'customer',total:'250.00',convertedOrderId:'first',lines:[conversion('first'),conversion('second')]} as any,
  {id:'same-value',code:'QT-SAME',customerId:'customer',total:'250.00',convertedOrderId:null,lines:[]} as any,
 );
 const quoteRefs=agentRelated(s,reader,'order','second').related.filter(row=>row.type==='quotation');
 expect(quoteRefs.map(({id,relation})=>({id,relation}))).toEqual([{id:'split',relation:'referenced_by'}]);
 const orderRefs=agentRelated(s,reader,'quotation','split').related.filter(row=>row.type==='order');
 expect(orderRefs.map(row=>row.id)).toEqual(['first','second']);
 expect(agentRelated(s,actor,'order','second').related.some(row=>row.type==='quotation')).toBe(false);
});

it('filters related types before applying the limit and reports only authorized matches', () => {
 const s=state(), reader={...actor,permissions:['orders:read','quotations:read']} as TokenPayload;
 s.orders.push({id:'target',code:'SO-TARGET'} as any);
 s.orderLines.push(...Array.from({length:31},(_,i)=>({id:`line-${i}`,orderId:'target'}) as any));
 s.market.quotations.push(
  {id:'original',code:'QT-ORIGINAL',convertedOrderId:'first',lines:[{conversion:{orderId:'target',orderCode:'SO-TARGET'}}]} as any,
  {id:'unrelated',code:'QT-UNRELATED',convertedOrderId:null,lines:[]} as any,
 );
 const unfiltered=agentRelated(s,reader,'order','target');
 expect(unfiltered).toMatchObject({total:32,truncated:true});
 expect(unfiltered.related).toHaveLength(30);
 expect(unfiltered.related.every(row=>row.type==='order_line')).toBe(true);
 expect(agentRelated(s,reader,'order','target',{relatedType:'quotation'})).toMatchObject({total:1,truncated:false,related:[{type:'quotation',id:'original',relation:'referenced_by'}]});
 expect(agentRelated(s,reader,'order','target',{relatedType:'order_line'})).toMatchObject({total:31,truncated:true});
 expect(agentRelated(s,reader,'order','target',{relatedType:'quotation',excludeTypes:['quotation']})).toMatchObject({total:0,truncated:false,related:[]});
 expect(()=>agentRelated(s,actor,'order','target',{relatedType:'quotation'})).toThrow(/无权读取报价/);
 expect(()=>agentRelated(s,{...reader,permissionCeiling:['orders:read']},'order','target',{relatedType:'quotation'})).toThrow(/无权读取报价/);
 expect(()=>agentRelated(s,reader,'order','target',{relatedType:'unknown'})).toThrow(/不支持的对象类型/);
});

it('requires both the quotation and order, and registers both as report sources without a full-read baseline', () => {
 const s=state(), reader={...actor,permissions:['orders:read','quotations:read']} as TokenPayload;
 s.orders.push({id:'target',code:'SO-TARGET'} as any,{id:'other',code:'SO-OTHER'} as any);
 s.market.quotations.push({
   id:'quote',code:'QT-ORIGINAL',currency:'EUR',total:'15.00',lines:[{id:'line',amount:'15.00',conversion:{orderId:'target'}}],convertedOrderId:'target',
 } as any);
 const result=agentGetQuotationForOrder(s,reader,'quote','SO-TARGET',undefined);
 const refs=collectTaskSources({revision:1,object:result},s,[]);
 expect(refs.map(x=>[x.path,x.id]).sort()).toEqual([['market.quotations','quote'],['orders','target']]);
 expect(refs.every(x=>!x.fullReadHash)).toBe(true);
 expect(taskSourcesVisible(refs,taskScopeHash(undefined,s),s,s)).toBe(true);

 const withoutOrder={...s,orders:s.orders.filter(row=>row.id!=='target')};
 const withoutQuotation={...s,market:{...s.market,quotations:[]}};
 expect(taskSourcesVisible(refs,taskScopeHash(undefined,s),withoutOrder,s)).toBe(false);
 expect(taskSourcesVisible(refs,taskScopeHash(undefined,s),withoutQuotation,s)).toBe(false);
 expect(()=>agentGetQuotationForOrder(withoutOrder,reader,'quote','target',undefined)).toThrow(/订单不存在或当前账号不可见/);
 expect(()=>agentGetQuotationForOrder(withoutQuotation,reader,'quote','target',undefined)).toThrow(/报价不存在或当前账号不可见/);
 expect(()=>agentGetQuotationForOrder(s,reader,'quote','other',undefined)).toThrow(/未找到该报价与订单的转单条目/);
 expect(()=>agentGetQuotationForOrder(s,{...reader,permissionCeiling:['quotations:read']},'quote','target',undefined)).toThrow(/无权读取订单/);
 expect(()=>agentGetQuotationForOrder(s,{...reader,permissionCeiling:['orders:read']},'quote','target',undefined)).toThrow(/无权读取报价/);
});

it('paginates only the authorized converted lines and retains the historical whole-quotation relation', () => {
 const s=state(), reader={...actor,permissions:['orders:read','quotations:read']} as TokenPayload;
 s.orders.push({id:'legacy-order',code:'SO-LEGACY'} as any);
 const lines=Array.from({length:80},(_,i)=>({
   id:'line-'+i,name:'long name '.repeat(55),qty:'1',unit:'米',price:'20.00',amount:'20.00',
 }));
 s.market.quotations.push({
   id:'legacy-quote',code:'QT-LEGACY',currency:'EUR',total:'1600.00',convertedOrderId:'legacy-order',lines,
 } as any);
 const read=(offset:number, sourceHash?:string)=>agentGetQuotationForOrder(s,reader,'legacy-quote','legacy-order',offset,{workspaceId:'workspace-a',sourceHash});
 const first=read(0);
 const sourceHash=first.orderConversion.sourceHash;
 expect(sourceHash).toMatch(/^[a-f0-9]{64}$/);
 expect(first).toMatchObject({truncated:true,orderConversion:{relation:'legacy_whole_quotation',matchingLineCount:80,truncated:true}});
 const collected=first.orderConversion.lines.map(x=>x.quotationLineId);
 let offset=first.orderConversion.nextOffset;
 while(offset!==undefined){
   const page=read(offset,sourceHash);
   expect(page.orderConversion.sourceHash).toBe(sourceHash);
   expect(JSON.stringify(page).length).toBeLessThan(16_000);
   collected.push(...page.orderConversion.lines.map(x=>x.quotationLineId));
   offset=page.orderConversion.nextOffset;
 }
 expect(collected).toEqual(lines.map(x=>x.id));
 expect(()=>read(80,sourceHash)).toThrow(/条目偏移超出/);
});


it('keeps continuations on the same visible quotation and order snapshot', () => {
 const s=state(), reader={...actor,permissions:['orders:read','quotations:read']} as TokenPayload;
 const target={id:'target',code:'SO-TARGET'};const other={...target,id:'other'};
 s.orders.push(target as any,other as any);
 const lines=Array.from({length:60},(_,i)=>({
   id:'line-'+i,name:'long name '.repeat(55),qty:'1',unit:'米',price:'20.00',amount:'20.00',
 }));
 const quote={id:'quote',code:'QT-ORIGINAL',currency:'EUR',total:'1200.00',paymentTerms:'T/T',convertedOrderId:target.id,lines} as any;
 const anotherQuote={...quote,id:'other-quote'};
 s.market.quotations.push(quote,anotherQuote);
 const read=(offset:unknown,sourceHash?:string,quoteId=quote.id,orderId=target.id,workspaceId='workspace-a')=>
   agentGetQuotationForOrder(s,reader,quoteId,orderId,offset,{workspaceId,sourceHash});
 const first=read(undefined).orderConversion;
 expect(first.nextOffset).toBeDefined();
 expect(()=>read(first.nextOffset)).toThrow(/重读首段/);
 expect(()=>read(first.nextOffset,first.sourceHash,anotherQuote.id)).toThrow(/已变化/);
 expect(()=>read(first.nextOffset,first.sourceHash,quote.id,target.id,'workspace-b')).toThrow(/已变化/);
 quote.convertedOrderId=other.id;
 expect(()=>read(first.nextOffset,first.sourceHash,quote.id,other.id)).toThrow(/已变化/);
 quote.convertedOrderId=target.id;

 s.orders.push({id:'unrelated',code:'SO-UNRELATED'} as any);
 const next=read(first.nextOffset,first.sourceHash).orderConversion;
 expect(next.lines[0].lineNumber).toBe(first.lines.length+1);
 expect(next.sourceHash).toBe(first.sourceHash);
 lines.at(-1)!.qty='2';
 expect(()=>read(first.nextOffset,first.sourceHash)).toThrow(/已变化/);
 expect(read(undefined).orderConversion.sourceHash).not.toBe(first.sourceHash);
});

it('derives accurate payable_bill balance (paid/deducted/open) without mutating data fingerprint and resolves allocation business codes', () => {
  const s = state();
  const reader = { ...actor, permissions: ['invoices:read', 'vouchers:read', 'suppliers:read', 'sensitive:tax_base', 'aftersales:read', 'qc:read', 'inventory:read', 'shipments:read', 'customs:read', 'crm:read', 'orders:read'] } as TokenPayload;
  const bill = {
    id: 'b-1', code: 'AP-2612-001', supplierId: 'sup-1', supplier: '杭州锦盛', invoiceType: 'vat-special',
    invoiceNo: 'INV-001', invoiceDate: '2026-12-10', currency: 'CNY', amount: 152000, taxAmount: 17486.73, taxRate: '13%',
    lines: [{ id: 'l-1', purchaseId: 'po-1', purchaseCode: 'CG-G-2612-001', description: '成衣加工', amount: 152000 }],
    terms: [], due: '2027-01-09', dueBasis: '票到30天', fileIds: [], note: '', state: 'open', registeredAt: '2026-12-10T00:00:00Z', registeredBy: '财务',
  } as any;
  s.payables!.bills.push(bill);
  s.payables!.payments.push({ id: 'pay-1', code: 'PAY-261210-01', supplierId: 'sup-1', supplier: '杭州锦盛', currency: 'CNY', amount: 60000, date: '2026-12-10', method: 'bank', reference: 'REF-1', note: '', at: '2026-12-10T00:00:00Z', actor: '财务' } as any);
  s.payables!.allocations.push({ id: 'pa-1', supplierPaymentId: 'pay-1', billId: 'b-1', amount: 60000, currency: 'CNY', at: '2026-12-10T00:00:00Z', actor: '财务' } as any);
  s.payables!.deductions!.push({ id: 'dd-1', code: 'DD-2612-001', supplierId: 'sup-1', supplier: '杭州锦盛', currency: 'CNY', amount: 1400, claimId: 'clm-1', claimCode: 'CLM-2026-0013', recoveryId: 'rec-1', billId: 'b-1', billCode: 'AP-2612-001', reference: '', note: '', at: '2026-12-10T00:00:00Z', actor: '财务' } as any);
  s.platform.claims.push({ id: 'clm-1', code: 'CLM-2026-0013', title: '瑕疵扣款' } as any);

  const queried = agentQuery(s, reader, { type: 'payable_bill', q: 'AP-2612-001' });
  expect(queried.results[0].summary).toMatchObject({ amount: 152000, paid: 60000, deducted: 1400, open: 90600, balanceStatus: 'partial' });
  const fetched = agentGet(s, reader, 'payable_bill', 'AP-2612-001');
  expect(fetched.balance).toMatchObject({ amount: 152000, paid: 60000, deducted: 1400, open: 90600, status: 'partial' });
  expect(fetched.data).toEqual(bill);
  expect(fetched.data).not.toHaveProperty('balance');

  expect(agentQuery(s, reader, { type: 'payment_allocation', q: 'AP-2612-001' }).results.map(r => r.id)).toEqual(['pa-1']);
  expect(agentQuery(s, reader, { type: 'payment_allocation', q: 'PAY-261210-01' }).results.map(r => r.id)).toEqual(['pa-1']);
  expect(agentQuery(s, reader, { type: 'payable_deduction', q: 'CLM-2026-0013' }).results.map(r => r.id)).toEqual(['dd-1']);
  const billRelated = agentRelated(s, reader, 'payable_bill', 'AP-2612-001').related;
  expect(billRelated.map(r => r.type).sort()).toEqual(['payable_deduction', 'payment_allocation']);

  s.receipts.push({ id: 'rc-1', code: 'BR-261210-01', amount: 17000, remaining: 0, currency: 'USD', customer: 'Nordic' } as any);
  s.invoices.push({ id: 'inv-1', code: 'CI-2612-001', amount: 17000, open: 0, currency: 'USD', customer: 'Nordic' } as any);
  s.allocations.push({ id: 'al-1', receiptId: 'rc-1', invoiceId: 'inv-1', amount: 17000, currency: 'USD' } as any);
  expect(agentQuery(s, reader, { type: 'receipt_allocation', q: 'BR-261210-01' }).results.map(r => r.id)).toEqual(['al-1']);
  expect(agentQuery(s, reader, { type: 'receipt_allocation', q: 'CI-2612-001' }).results.map(r => r.id)).toEqual(['al-1']);
  expect(agentGet(s, reader, 'receipt_record', 'BR-261210-01').balance).toMatchObject({ amount: 17000, allocated: 17000, remaining: 0 });
  expect(agentRelated(s, reader, 'receipt_record', 'BR-261210-01').related.map(r => r.id)).toEqual(['al-1']);

  s.orders.push({ id: 'ord-1', code: 'SO-G-26-001' } as any);
  s.fulfillment.qcTasks.push({ id: 'qc-1', code: 'QC-2612-001', domain: 'garment', kind: 'production', source: { kind: 'order', orderId: 'ord-1' } } as any);
  s.fulfillment.shipments.push({ id: 'shp-1', code: 'SHP-2612-001' } as any);
  s.fulfillment.customs.push({ id: 'cus-1', code: 'CUS-2612-001', shipmentId: 'shp-1', status: 'cleared' } as any);
  s.fulfillment.packing.push({ id: 'pkg-1', shipmentId: 'shp-1', carton: '1-10', quantity: 250 } as any);
  expect(agentRelated(s, reader, 'order', 'SO-G-26-001').related.some(r => r.type === 'qc_task' && r.id === 'qc-1')).toBe(true);
  expect(agentRelated(s, reader, 'shipment', 'SHP-2612-001').related.map(r => r.type).sort()).toEqual(['customs', 'packing']);
  expect(() => agentQuery(s, { ...actor, permissions: ['orders:read'] } as TokenPayload, { type: 'qc_task' })).toThrow(/无权读取/);
});

it('supports internal_delivery, fabric, and stock_movement queries, details, aliases, scopes, and nested relations', () => {
  const s = state();
  const reader = {
    ...actor,
    permissions: ['orders:read', 'products:read', 'inventory:read', 'suppliers:read', 'shipments:read', 'production:read'],
  } as TokenPayload;
  s.orders.push({ id: 'ord-f', code: 'SO-F-26-009' } as any);
  s.productions.push({ id: 'prod-1', code: 'PR-26-001', orderId: 'ord-f' } as any);
  s.market.suppliers.push({ id: 'sup-1', code: 'SUP-01', name: '织造厂' } as any);
  s.fulfillment.stock.push({ id: 'stk-1', code: 'LOT-001', name: '羊毛坯布' } as any);
  s.fulfillment.shipments.push({ id: 'shp-2', code: 'SHP-2612-009' } as any);
  s.fulfillment.stockMovements.push({
    id: 'mov-1', stockId: 'stk-1', kind: 'issue', quantity: 120, unit: '米', location: 'A仓', person: '张工', note: '发往加工厂', at: '2026-12-01T00:00:00Z', actor: '顾言',
    materialDelivery: { orderId: 'ord-f', lineId: 'line-1', productionId: 'prod-1', supplierId: 'sup-1', supplier: '织造厂', receiverId: 'u-1', receiver: '李敏' },
    shipmentLink: { shipmentId: 'shp-2', productionId: 'prod-1', evidence: '出库', actor: '顾言', at: '2026-12-01T00:00:00Z' },
  } as any);
  s.internalDeliveries = [{
    id: 'idlv-1', orderId: 'ord-f', lineId: 'line-1', productionId: 'prod-1', orderCode: 'SO-F-26-009', lineName: '双面羊毛呢', style: 'F-01', unit: '米',
    physicalKey: 'pk', productionCode: 'PR-26-001', source: { kind: 'stockIssue', id: 'mov-1' }, quantity: 120,
    receiverId: 'u-1', receiver: '李敏', intendedReceiver: '李敏', location: '加工厂', date: '2026-12-01',
    created: { at: '2026-12-01T00:00:00Z', actorId: 'owner', actor: '顾言', evidence: '送货单' }, checks: [], returns: [],
  } as any];
  s.fabrics.push({
    id: 'fab-1', code: 'FAB-26-001', name: '斜纹精纺羊毛', owner: '顾言', ownerId: 'owner', due: '2026-12-15',
    state: '寻样中', tone: 'accent', sub: '', request: '320g', answer: '', confirmed: false, fileIds: [],
    candidates: [{ id: 'cand-1', supplierId: 'sup-1', supplier: '织造厂', article: 'W-320', price: '85', currency: 'CNY', moq: '300', leadDays: '15', note: '' }],
  } as any);

  expect(agentQuery(s, reader, { q: '内部交付 SO-F-26-009' }).results.map(r => r.id)).toEqual(['idlv-1']);
  expect(agentQuery(s, reader, { q: '面料寻样 斜纹精纺羊毛' }).results.map(r => r.id)).toEqual(['fab-1']);
  expect(agentQuery(s, reader, { q: '库存流水 发往加工厂' }).results.map(r => r.id)).toEqual(['mov-1']);

  expect(agentGet(s, reader, 'internal_delivery', 'idlv-1')).toMatchObject({ type: 'internal_delivery', label: 'SO-F-26-009 · 双面羊毛呢' });
  expect(agentGet(s, reader, 'fabric_sourcing', 'FAB-26-001')).toMatchObject({ type: 'fabric_sourcing', id: 'fab-1' });
  expect(agentGet(s, reader, 'fabric', 'FAB-26-001')).toMatchObject({ type: 'fabric_sourcing', id: 'fab-1' });
  expect(agentGet(s, reader, 'stock_movement', 'mov-1')).toMatchObject({ type: 'stock_movement', label: 'issue 120米' });

  const idlvRel = agentRelated(s, reader, 'internal_delivery', 'idlv-1').related;
  expect(idlvRel.map(r => `${r.type}:${r.id}`)).toEqual(expect.arrayContaining(['order:ord-f', 'production:prod-1', 'stock_movement:mov-1']));
  const movRel = agentRelated(s, reader, 'stock_movement', 'mov-1').related;
  expect(movRel.map(r => `${r.type}:${r.id}`)).toEqual(expect.arrayContaining(['stock:stk-1', 'order:ord-f', 'production:prod-1', 'shipment:shp-2', 'internal_delivery:idlv-1']));
  const fabRel = agentRelated(s, reader, 'fabric_sourcing', 'fab-1').related;
  expect(fabRel.map(r => `${r.type}:${r.id}`)).toContain('supplier:sup-1');

  expect(() => agentGet(s, { ...actor, permissions: ['orders:read'] } as TokenPayload, 'stock_movement', 'mov-1')).toThrow(/无权读取/);
  expect(() => agentGet(s, { ...actor, permissions: ['orders:read'] } as TokenPayload, 'fabric_sourcing', 'fab-1')).toThrow(/无权读取/);
});
