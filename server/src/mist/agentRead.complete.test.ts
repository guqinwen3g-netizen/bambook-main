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
it('indexes only the selected order lines with their styles and an explicit coverage limit',()=>{
 const s=state();
 s.orders=[{id:'order-a',code:'SO-A'},{id:'order-b',code:'SO-B'}] as typeof s.orders;
 s.orderLines=[
  ...Array.from({length:31},(_,i)=>({id:'a-'+i,orderId:'order-a',name:'同款名',style:'STYLE-'+i})),
  {id:'b',orderId:'order-b',name:'同款名',style:'STYLE-0'},
 ] as typeof s.orderLines;
 const result=agentRelated(s,actor,'order','order-a',{relatedType:'order_line'});
 expect(result).toMatchObject({id:'order-a',total:31,truncated:true});
 expect(result.related).toHaveLength(30);
 expect(result.related[0]).toMatchObject({id:'a-0',label:'同款名',style:'STYLE-0'});
 expect(result.related.every(row=>row.id.startsWith('a-'))).toBe(true);
 expect(()=>agentRelated(s,{...actor,permissionCeiling:[]},'order','order-a',{relatedType:'order_line'})).toThrow('无权读取');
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
 const permitted={...actor,permissions:['products:read']};
 expect(agentQuery(s,permitted,{type:'development_draft',q:'NW-31'}).results.map(r=>r.id)).toEqual(['draft']);
 expect(agentQuery(s,permitted,{type:'development_draft',q:'draft'}).results.map(r=>r.id)).toEqual(['draft']);
 const result=agentGet(s,permitted,'development_draft','draft');expect(result.link).toContain('view=development%2Fnew');expect(result.link).toContain('id=draft');expect(result.data).toEqual(s.drafts[0]);expect(result.label).toBe('羊毛大衣');expect(result.attachments?.[0].fileId).toBe('source');
 expect(()=>agentGet(s,{...actor,permissionCeiling:[]},'development_draft','draft')).toThrow('无权读取');
});

function legacyClosedDevelopment(){
 let next=0;const context={id:()=>`read-reopen-${++next}`,actorId:'owner',actorName:'原业务',now:'2026-11-18T04:00:00.000Z'};let s=withTestFactories(createMistState(context,'empty'));
 s.customers.push({id:'client',name:'客户',code:'C',country:'',city:'',industry:'',owner:'',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:''});
 const values:DevelopmentValues={name:'外套',customer:'client',style:'ST-1',season:'AW',category:'外套',kind:'new',fabric:'羊毛',color:'灰',target:'',sizeBase:'M',goal:'版型',factories:['A厂'],due:'2026-11-21',collaborators:[],sampleQuantity:1};
 const submitted=applyMistCommand(s,{type:'development.submit',payload:{values,fileIds:[]}},context),created=submitted.result as any;s=submitted.state;
 s=applyMistCommand(s,{type:'development.close',payload:{devId:created.devId,kind:'cancelled',reason:'客户暂缓',...retainFixtureFactoryTasks(s,created.devId)}},context).state;
 const dev=s.devs.find(d=>d.id===created.devId)!,event=s.events[0];delete dev.closure!.id;delete event.developmentLifecycle;
 return{s,dev,event,context,permitted:{...actor,permissions:['products:read']} as TokenPayload};
}
it('exposes a unique legacy closure source outside development data so the machine can use its exact reopen token',()=>{
 const {s,dev,event,context,permitted}=legacyClosedDevelopment(),before=structuredClone(s),result=agentGet(s,permitted,'development',dev.id);
 expect((result as any).reopenSource).toEqual({closureId:event.id,expectedVersionId:dev.currentVersionId});
 const {img:_image,...visible}=dev;expect(result.data).toEqual(visible);expect(result.data).not.toHaveProperty('reopenSource');expect(s).toEqual(before);expect(dev.closure!.id).toBeUndefined();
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
 expect(first).toMatchObject({truncated:true,orderConversion:{relation:'legacy_whole_quotation',matchingLineCount:80,convertedQuotationLineSubtotal:'1600.00',truncated:true}});
 const collected=first.orderConversion.lines.map(x=>x.quotationLineId);
 let offset=first.orderConversion.nextOffset;
 while(offset!==undefined){
   const page=read(offset,sourceHash);
   expect(page.orderConversion.sourceHash).toBe(sourceHash);
   expect(page.orderConversion.convertedQuotationLineSubtotal).toBe('1600.00');
   expect(JSON.stringify(page).length).toBeLessThan(16_000);
   collected.push(...page.orderConversion.lines.map(x=>x.quotationLineId));
   offset=page.orderConversion.nextOffset;
 }
 expect(collected).toEqual(lines.map(x=>x.id));
 expect(()=>read(80,sourceHash)).toThrow(/条目偏移超出/);
});


it('returns the exact converted quotation subtotal across pages, excluding lines for another order', () => {
 const s=state(), reader={...actor,permissions:['orders:read','quotations:read']} as TokenPayload;
 s.orders.push({id:'target',code:'SO-TARGET',amount:777,currency:'CNY'} as any,{id:'other',code:'SO-OTHER'} as any);
 const lines=Array.from({length:72},(_,i)=>({
   id:'matched-'+i,name:'long converted line name '.repeat(30),qty:'1',unit:'米',
   price:['0.10','0.20','0.03'][i%3],amount:['0.10','0.20','0.03'][i%3],conversion:{orderId:'target'},
 }));
 const elsewhere={id:'other-line',amount:'999.99',conversion:{orderId:'other'}};
 const pending={id:'pending-line',amount:'30.00'};
 s.market.quotations.push({
   id:'quote',code:'QT-ORIGINAL',currency:'EUR',total:'1037.91',convertedOrderId:'target',
   lines:[...lines.slice(0,33),elsewhere,pending,...lines.slice(33)],
 } as any);
 const read=(offset?:number,sourceHash?:string)=>agentGetQuotationForOrder(s,reader,'quote','target',offset,{workspaceId:'workspace-a',sourceHash});
 const first=read();
 const sourceHash=first.orderConversion.sourceHash;
 expect(first.orderConversion.nextOffset).toBeDefined();
 const matchedIds:string[]=[];
 for(let page=first;;page=read(page.orderConversion.nextOffset,sourceHash)){
   expect(page.data).toMatchObject({currency:'EUR',total:'1037.91'});
   expect(page.orderConversion).toMatchObject({
     relation:'recorded_line_conversion',matchingLineCount:72,convertedQuotationLineSubtotal:'7.92',sourceHash,
   });
   expect(JSON.stringify(page).length).toBeLessThan(16_000);
   matchedIds.push(...page.orderConversion.lines.map(line=>line.quotationLineId));
   if(page.orderConversion.nextOffset===undefined)break;
 }
 expect(matchedIds).toEqual(lines.map(line=>line.id));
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
