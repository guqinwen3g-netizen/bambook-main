import {describe,it,expect} from 'vitest';
import {applyMistCommand,createMistState,mistCommandPermission,type MistContext,type MistCommand,type MistState} from './mistWorkspace';
import { MistCommandError } from './mistWorkspacePure';
import {applyRfqCommand,readRfqs,rfqAwardFlags,rfqComparison,type RfqCommand} from './mistSourcing';

function fixture(){
  let id=0;const ctx={id:()=>`rfq-${++id}`,now:'2026-10-18T02:00:00Z',actorId:'demo-sales',actorName:'顾言',authority:{supplier:{'supplierCommitment.approvers.processing.garment':{version:1,userIds:['leader']}}}} as unknown as MistContext;
  let state=createMistState(ctx,'demo');
  const run=(command:MistCommand)=>{const result=applyMistCommand(state,command,ctx);state=result.state;return result.result as {id:string;purchaseId?:string;quoteId?:string};};
  const sup=(name:string)=>state.market.suppliers.find(s=>s.name===name)!.id;
  const as=<T,>(actorId:string,fn:()=>T)=>{const prev=ctx.actorId;ctx.actorId=actorId;try{return fn();}finally{ctx.actorId=prev;}};
  return {run,sup,as,ctx,get state(){return state as MistState;},get rfq(){return readRfqs(state)[0];}};
}
const input=(f:ReturnType<typeof fixture>,patch:Record<string,unknown>={})=>({orderId:'SO-G-2026-018',lineId:'SO-G-2026-018-line-0',kind:'processing',description:'双面羊毛大衣 CMT 加工',quantity:'1200',unit:'件',currency:'CNY',due:'2026-11-20',destination:'嘉兴成品仓',deadline:'2026-10-22',supplierIds:[f.sup('江南成衣'),f.sup('远山服装')],...patch});
const quote=(id:string,supplierId:string,patch:Record<string,unknown>={})=>({type:'rfq.quote',payload:{id,supplierId,price:'88',currency:'CNY',moq:'500',promisedDue:'2026-11-15',terms:'月结 30 天',validUntil:'2026-10-31',...patch}}) as MistCommand;

describe('供应商询价比价',()=>{
  it('retains refusal originals and rejects missing files without replacing the previous response',()=>{
    const f=fixture(),{id}=f.run({type:'rfq.save',payload:{input:input(f)}} as MistCommand);
    f.state.files.push({id:'refusal-file',name:'refusal.txt',mimeType:'text/plain',size:10,storageKey:'refusal',createdAt:'2026-10-18T02:00:00Z'});
    const declined=(fileIds:string[])=>({type:'rfq.quote',payload:{id,supplierId:f.sup('远山服装'),declined:true,declineReason:'No capacity',fileIds}} as MistCommand);
    f.run(declined(['refusal-file','refusal-file']));
    expect(f.rfq.quotes.at(-1)?.fileIds).toEqual(['refusal-file']);
    const before=JSON.stringify(f.state);
    expect(()=>f.run(declined(['missing-file']))).toThrow('附件不存在');
    expect(JSON.stringify(f.state)).toBe(before);
  });
  it('发起询价：至少两家可合作供应商，截止日在今天与需求交期之间',()=>{
    const f=fixture();
    expect(()=>f.run({type:'rfq.save',payload:{input:input(f,{supplierIds:[f.sup('江南成衣')]})}} as MistCommand)).toThrow('至少邀请两家');
    expect(()=>f.run({type:'rfq.save',payload:{input:input(f,{supplierIds:[f.sup('江南成衣'),f.sup('恒彩印花')]})}} as MistCommand)).toThrow('已暂停合作');
    expect(()=>f.run({type:'rfq.save',payload:{input:input(f,{deadline:'2026-10-17'})}} as MistCommand)).toThrow('不能早于今天');
    expect(()=>f.run({type:'rfq.save',payload:{input:input(f,{deadline:'2026-11-21'})}} as MistCommand)).toThrow('不能晚于需求交期');
    expect(()=>f.run({type:'rfq.save',payload:{input:input(f,{lineId:'SO-G-2026-017-line-0'})}} as MistCommand)).toThrow('订单条目不存在');
    const {id}=f.run({type:'rfq.save',payload:{input:input(f)}} as MistCommand);
    expect(f.rfq).toMatchObject({id,code:'RFQ-26-002',state:'open',quantity:1200,currency:'CNY',domain:'garment'});
    expect(f.state.events.some(e=>e.entityType==='procurement'&&e.entityId===id&&e.text.includes('邀请 江南成衣、远山服装'))).toBe(true);
    expect(()=>f.run({type:'rfq.invite',payload:{id,supplierIds:[f.sup('江南成衣')]}} as MistCommand)).toThrow('尚未邀请');
    expect(mistCommandPermission({type:'rfq.save',payload:{input:input(f)}} as MistCommand)).toBe('procurement:write');
  });
  it('报价：仅限受邀供应商；重新报价保留历史；谢绝须写原因；比价折人民币并标出交期与 MOQ',()=>{
    const f=fixture();const {id}=f.run({type:'rfq.save',payload:{input:input(f)}} as MistCommand);
    expect(()=>f.run(quote(id,f.sup('宝泰辅料')))).toThrow('不在本次询价邀请名单');
    expect(()=>f.run(quote(id,f.sup('江南成衣'),{validUntil:'2026-10-10'}))).toThrow('有效期不能早于今天');
    f.run(quote(id,f.sup('江南成衣'),{price:'92'}));
    f.run(quote(id,f.sup('江南成衣'),{price:'86',promisedDue:'2026-11-25'}));
    f.run(quote(id,f.sup('远山服装'),{price:'12.5',currency:'USD',moq:'1500'}));
    expect(f.rfq.quotes).toHaveLength(3);expect(f.rfq.quotes[0].supersededAt).toBeTruthy();
    const cmp=rfqComparison(f.state,f.rfq,'2026-10-18');
    expect(cmp.basis).toBe('cny');
    expect(cmp.rows.map(r=>[r.quote.supplier,r.rank,r.lowest,r.late,r.moqOver])).toEqual([['江南成衣',1,true,true,false],['远山服装',2,false,false,true]]);
    expect(cmp.rows[1].cnyUnit).toBeCloseTo(12.5*7.118,6);
    expect(cmp.rows[0].grade).toBe('A');
    expect(()=>f.run({type:'rfq.quote',payload:{id,supplierId:f.sup('远山服装'),declined:true}} as MistCommand)).toThrow('谢绝原因');
  });
  it('定标：非最低价、单一来源、晚交期或 MOQ 超出须写理由；定标生成采购草稿并锁定询价',()=>{
    const f=fixture();const {id}=f.run({type:'rfq.save',payload:{input:input(f)}} as MistCommand);
    const a=f.run(quote(id,f.sup('江南成衣'),{price:'86'})).quoteId!;
    expect(rfqAwardFlags(f.state,f.rfq,a,'2026-10-18')).toEqual(['有效可比报价不足两家（单一来源）']);
    expect(()=>f.run({type:'rfq.award',payload:{id,quoteId:a}} as MistCommand)).toThrow('单一来源');
    const b=f.run(quote(id,f.sup('远山服装'),{price:'90'})).quoteId!;
    expect(()=>f.run({type:'rfq.award',payload:{id,quoteId:b}} as MistCommand)).toThrow('非最低价（排名第 2）');
    const {purchaseId}=f.run({type:'rfq.award',payload:{id,quoteId:b,reason:'江南成衣产能已排满，远山可保交期'}} as MistCommand);
    const po=f.state.fulfillment.purchases.find(p=>p.id===purchaseId)!;
    expect(po).toMatchObject({state:'draft',kind:'processing',supplier:'远山服装',quantity:1200,price:90,currency:'CNY',due:'2026-11-15',terms:'月结 30 天',orderId:'SO-G-2026-018',lineId:'SO-G-2026-018-line-0'});
    expect(po.note).toContain('询价 RFQ-26-002 定标（2 家报价）：江南成衣产能已排满');
    expect(f.rfq).toMatchObject({state:'awarded',award:{supplier:'远山服装',purchaseCode:po.code,flags:['非最低价（排名第 2）']}});
    expect(()=>f.run(quote(id,f.sup('江南成衣')))).toThrow('已定标');
    expect(()=>f.run({type:'rfq.cancel',payload:{id,reason:'x'}} as MistCommand)).toThrow('已定标');
  });
  it('最低价且满足交期可直接定标；谢绝或过期报价不能定标；取消须写原因',()=>{
    const f=fixture();const {id}=f.run({type:'rfq.save',payload:{input:input(f)}} as MistCommand);
    const a=f.run(quote(id,f.sup('江南成衣'),{price:'86'})).quoteId!;
    const d=f.run({type:'rfq.quote',payload:{id,supplierId:f.sup('远山服装'),declined:true,declineReason:'旺季产能不足'}} as MistCommand).quoteId!;
    expect(()=>f.run({type:'rfq.award',payload:{id,quoteId:d,reason:'x'}} as MistCommand)).toThrow('谢绝');
    f.run(quote(id,f.sup('远山服装'),{price:'95'}));
    expect(rfqAwardFlags(f.state,f.rfq,a,'2026-10-18')).toEqual([]);
    expect(f.run({type:'rfq.award',payload:{id,quoteId:a}} as MistCommand).purchaseId).toBeTruthy();
    const g=fixture();const r2=g.run({type:'rfq.save',payload:{input:input(g)}} as MistCommand).id;
    expect(()=>g.run({type:'rfq.cancel',payload:{id:r2,reason:''}} as MistCommand)).toThrow('取消原因');
    g.run({type:'rfq.cancel',payload:{id:r2,reason:'客户取消该款'}} as MistCommand);
    expect(g.rfq.state).toBe('cancelled');
  });
  it.each(['同色批生产，缝线顺直；藏青S2/M4/L4/XL2，按确认分码交付。',''])('转供方保留原规格字段，转移原因独立留档：%s',requirements=>{
    const f=fixture(),source=f.state.fulfillment.purchases[2]!;
    source.note=requirements;
    f.run({type:'fulfillment.procurement.submit',payload:{id:source.id}} as MistCommand);
    f.as('leader',()=>f.run({type:'fulfillment.procurement.decide',payload:{id:source.id,decision:'approved',note:'批准原规格'}} as MistCommand));
    const reason='原供方排期调整，书面确认同意转交';
    const {id}=f.run({type:'sourcing.purchase.transfer',payload:{purchaseId:source.id,supplierId:f.sup('江南成衣'),price:88,currency:'CNY',due:'2026-11-18',reason}} as MistCommand);
    const next=f.state.fulfillment.purchases.find(p=>p.id===id)!;
    expect(next.note).toBe(requirements);
    expect(f.state.fulfillment.purchases.find(p=>p.id===source.id)!.note).toBe(requirements);
    expect(next.transferredFrom?.reason).toBe(reason);
    expect(f.state.events.some(e=>e.entityId===next.id&&e.text.includes(reason))).toBe(true);
  });
  it('在手合同转给其他供应商：已批准未收货整单转移，原合同取消、生产分支关闭，新供应商草稿重新审批',()=>{
    const f=fixture();const po=()=>f.state.fulfillment.purchases[2]!;
    const transfer=(patch:Record<string,unknown>={})=>({type:'sourcing.purchase.transfer',payload:{purchaseId:po().id,supplierId:f.sup('江南成衣'),price:'88',currency:'CNY',due:'2026-11-18',reason:'远山服装产能被抽调，无法保交期',...patch}}) as MistCommand;
    expect(()=>f.run(transfer())).toThrow('尚未批准');
    f.run({type:'fulfillment.procurement.submit',payload:{id:po().id}} as MistCommand);
    f.as('leader',()=>f.run({type:'fulfillment.procurement.decide',payload:{id:po().id,decision:'approved',note:'同意'}} as MistCommand));
    const branch=f.state.productions.find(j=>j.sourcePurchaseId===po().id)!;expect(branch.closed).toBeUndefined();
    expect(()=>f.run(transfer({supplierId:po().supplierId}))).toThrow('须与原供应商不同');
    expect(()=>f.run(transfer({supplierId:f.sup('恒彩印花')}))).toThrow('已暂停合作');
    expect(()=>f.run(transfer({reason:' '}))).toThrow('转移原因');
    const received=f.state.fulfillment.purchases[0]!;
    expect(()=>f.run(transfer({purchaseId:received.id}))).toThrow('已有收货，不能整单转移');
    const beforeCurrencyFailure=structuredClone(f.state);
    expect(()=>f.run(transfer({currency:'USD'}))).toThrow('人民币');
    expect(f.state).toEqual(beforeCurrencyFailure);
    const {id}=f.run(transfer());
    const next=f.state.fulfillment.purchases.find(p=>p.id===id)!, old=po();
    expect(old).toMatchObject({state:'cancelled',transferredTo:{purchaseId:id,purchaseCode:next.code,supplier:'江南成衣'}});
    expect(old.cancellation!.reason).toBe('转给 江南成衣：远山服装产能被抽调，无法保交期');
    expect(next).toMatchObject({state:'draft',supplier:'江南成衣',price:88,currency:'CNY',due:'2026-11-18',quantity:old.quantity,lineId:old.lineId,kind:'processing',terms:old.terms,transferredFrom:{purchaseCode:old.code,supplier:'远山服装'}});
    // 原合同交付地点是原加工厂本身（料送到厂里加工），换厂后改为新加工厂（fin81 走查）。
    expect(old.destination).toBe('远山服装');expect(next.destination).toBe('江南成衣');
    expect(f.state.productions.find(j=>j.id===branch.id)!.closed!.reason).toContain(`${old.code} 取消`);
    expect(()=>f.run({type:'fulfillment.production.plan',payload:{productionId:branch.id,lines:[]}} as MistCommand)).toThrow('已随合同取消关闭');
    f.run({type:'fulfillment.procurement.submit',payload:{id}} as MistCommand);
    f.as('leader',()=>f.run({type:'fulfillment.procurement.decide',payload:{id,decision:'approved',note:'同意转单'}} as MistCommand));
    expect(f.state.productions.filter(j=>j.lineId===old.lineId&&!j.closed).map(j=>j.factory)).toEqual(['江南成衣']);
    expect(()=>f.run(transfer())).toThrow('已取消');
    expect(f.state.events.some(e=>e.entityId===id&&e.text.includes(`由 ${old.code}（远山服装）转入 江南成衣`))).toBe(true);
  });
});

it('carries technical requirements and the winning quote notes into procurement and its approval',()=>{
 const f=fixture(),requirements='羊毛90% / 羊绒10%；480g/m²；门幅150cm；两色分缸交付。',quoteNote='Q-LQ-01：逐卷标识并留同批产前样用料。';
 const {id}=f.run({type:'rfq.save',payload:{input:input(f,{note:requirements})}} as MistCommand);
 const quoteId=f.run(quote(id,f.sup('江南成衣'),{note:quoteNote})).quoteId!;
 const original=JSON.stringify(f.rfq);
 const {purchaseId}=f.run({type:'rfq.award',payload:{id,quoteId,reason:'符合交期'}} as MistCommand);
 const po=f.state.fulfillment.purchases.find(p=>p.id===purchaseId)!;
 expect(po.note).toContain(requirements);expect(po.note).toContain(quoteNote);expect(po.note).toContain('符合交期');
 f.run({type:'fulfillment.procurement.submit',payload:{id:purchaseId}} as MistCommand);
 expect(po.orderId).toBe('SO-G-2026-018');
 expect(JSON.parse(original).note).toBe(f.rfq.note);expect(f.rfq.quotes[0].note).toBe(quoteNote);
 const submitted=f.state.fulfillment.purchases.find(p=>p.id===purchaseId)!;
 expect(submitted.revisionHistory!.at(-1)!.snapshot.note).toContain(requirements);
 expect(submitted.revisionHistory!.at(-1)!.snapshot.note).toContain(quoteNote);
});

describe('mar42 edit, un-award and reopen',()=>{
  it('edits an open RFQ with a reason, un-awards while the purchase is a draft, and reopens a cancelled one',()=>{
    const f=fixture();const {id}=f.run({type:'rfq.save',payload:{input:input(f)}} as MistCommand);
    expect(()=>f.run({type:'rfq.update',payload:{id,quantity:'1200',due:'2026-11-20',deadline:'2026-10-22',reason:'x'}} as MistCommand)).toThrow('没有变化');
    f.run({type:'rfq.update',payload:{id,quantity:'1500',due:'2026-11-25',deadline:'2026-10-24',reason:'客户追加 300 件'}} as MistCommand);
    expect(f.rfq).toMatchObject({quantity:1500,due:'2026-11-25',deadline:'2026-10-24'});
    const a=f.run(quote(id,f.sup('江南成衣'),{price:'86',promisedDue:'2026-11-20',moq:'500'})).quoteId!;f.run(quote(id,f.sup('远山服装'),{price:'95'}));
    const {purchaseId}=f.run({type:'rfq.award',payload:{id,quoteId:a}} as MistCommand);
    f.run({type:'rfq.unaward',payload:{id,reason:'江南成衣临时排不出产能'}} as MistCommand);
    expect(f.rfq.state).toBe('open');expect(f.state.fulfillment.purchases.find(p=>p.id===purchaseId)!.state).toBe('cancelled');
    f.run({type:'rfq.cancel',payload:{id,reason:'改到下季'}} as MistCommand);
    f.run({type:'rfq.reopen',payload:{id,reason:'客户恢复下单',deadline:'2026-10-25'}} as MistCommand);
    expect(f.rfq).toMatchObject({state:'open',deadline:'2026-10-25'});
    expect(f.rfq.changes!.map(c=>c.kind)).toEqual(['edit','unaward','reopen']);
  });
});

describe('mar41 开发阶段询价', () => {
  it('挂开发案发起询价，定标只记录选定供应商与价格，不生成采购单', () => {
    const f = fixture();
    const dev = { id: 'dev1', code: 'DV-1', name: '羊毛双面呢开发', values: { domain: 'fabric' }, closure: undefined } as any;
    (f.state.devs as any[]).push(dev);
    const before = f.state.fulfillment.purchases.length;
    f.run({ type: 'rfq.save', payload: { input: { devId: 'dev1', orderId: '', lineId: '', kind: 'material', materialKind: 'greige', description: '坯布打样询价', quantity: 50, unit: '米', currency: 'CNY', due: '2026-11-20', destination: '嘉兴', deadline: '2026-10-25', supplierIds: [f.sup('华盛毛纺'), f.sup('江南成衣')] } } } as MistCommand);
    const r = f.rfq;
    expect(r).toMatchObject({ devId: 'dev1', orderId: '', domain: 'fabric', materialKind: 'greige' });
    f.run(quote(r.id, f.sup('华盛毛纺'), { price: '20', moq: '10' }));f.run(quote(r.id, f.sup('江南成衣'), { price: '22', moq: '10' }));
    const low = readRfqs(f.state)[0].quotes.find(q => q.price === 20)!;
    f.run({ type: 'rfq.award', payload: { id: r.id, quoteId: low.id } } as MistCommand);
    expect(readRfqs(f.state)[0]).toMatchObject({ state: 'awarded', award: { supplierId: f.sup('华盛毛纺'), price: 20, currency: 'CNY', purchaseId: '' } });
    expect(f.state.fulfillment.purchases.length).toBe(before);
    expect(f.state.events.some(e => e.entityType === 'development' && e.entityId === 'dev1' && e.text.includes('定标'))).toBe(true);
  });
});

describe('S6: assertRfqSourceOpen & rfq.unaward audit trail', () => {
  it('blocks invite, quote, award, update and unaward when source order is cancelled or dev is closed', () => {
    const f = fixture();
    const { id } = f.run({ type: 'rfq.save', payload: { input: input(f) } } as MistCommand);
    const q1 = f.run(quote(id, f.sup('江南成衣'), { price: '86' })).quoteId!;
    f.run(quote(id, f.sup('远山服装'), { price: '95' }));
    const order = f.state.orders.find(o => o.id === 'SO-G-2026-018')!;
    order.governance = { ...(order.governance as any), status: 'cancelled', termination: { kind: 'cancelled', reason: '客户取消', at: '2026-10-18T03:00:00Z', byId: 'u1', byName: '主管' } } as any;
    expect(() => f.run({ type: 'rfq.invite', payload: { id, supplierIds: [f.sup('华盛毛纺')] } } as MistCommand)).toThrow('已取消');
    expect(() => f.run(quote(id, f.sup('江南成衣'), { price: '80' }))).toThrow('已取消');
    expect(() => f.run({ type: 'rfq.award', payload: { id, quoteId: q1 } } as MistCommand)).toThrow('已取消');
    expect(() => f.run({ type: 'rfq.update', payload: { id, quantity: '1500', due: '2026-11-25', deadline: '2026-10-24', reason: '变更' } } as MistCommand)).toThrow('已取消');

    const f2 = fixture();
    const dev = { id: 'dev-s6', code: 'DV-S6', name: '开发款', values: { domain: 'fabric' }, closure: undefined } as any;
    (f2.state.devs as any[]).push(dev);
    const devRfq = f2.run({ type: 'rfq.save', payload: { input: { devId: 'dev-s6', orderId: '', lineId: '', kind: 'material', materialKind: 'greige', description: '坯布', quantity: 50, unit: '米', currency: 'CNY', due: '2026-11-20', destination: '嘉兴', deadline: '2026-10-25', supplierIds: [f2.sup('华盛毛纺'), f2.sup('江南成衣')] } } } as MistCommand).id;
    const dq = f2.run(quote(devRfq, f2.sup('华盛毛纺'), { price: '20', moq: '10' })).quoteId!;
    f2.run(quote(devRfq, f2.sup('江南成衣'), { price: '22', moq: '10' }));
    f2.run({ type: 'rfq.award', payload: { id: devRfq, quoteId: dq } } as MistCommand);
    (f2.state.devs.find(d => d.id === 'dev-s6') as any).closure = { kind: 'dropped', reason: '停止开发', at: '2026-10-18T03:00:00Z', actor: '主管' };
    expect(() => f2.run({ type: 'rfq.unaward', payload: { id: devRfq, reason: '撤销' } } as MistCommand)).toThrow('已结案');
  });

  it('writes a procurement cancellation event for the voided draft PO on rfq.unaward', () => {
    const f = fixture();
    const { id } = f.run({ type: 'rfq.save', payload: { input: input(f) } } as MistCommand);
    const q1 = f.run(quote(id, f.sup('江南成衣'), { price: '86' })).quoteId!;
    f.run(quote(id, f.sup('远山服装'), { price: '95' }));
    const { purchaseId } = f.run({ type: 'rfq.award', payload: { id, quoteId: q1 } } as MistCommand);
    f.run({ type: 'rfq.unaward', payload: { id, reason: '交期重排' } } as MistCommand);
    const po = f.state.fulfillment.purchases.find(p => p.id === purchaseId)!;
    expect(po.state).toBe('cancelled');
    expect(po.cancellation?.reason).toContain('交期重排');
    expect(f.state.events.some(e => e.entityType === 'procurement' && e.entityId === purchaseId && e.text.includes('作废未生效采购单') && e.text.includes('交期重排'))).toBe(true);
  });

  it('SF-3: accepts a 1000-char unaward reason without overflowing payable.purchase.cancel', () => {
    const f = fixture();
    const { id } = f.run({ type: 'rfq.save', payload: { input: input(f) } } as MistCommand);
    const q1 = f.run(quote(id, f.sup('江南成衣'), { price: '86' })).quoteId!;
    f.run(quote(id, f.sup('远山服装'), { price: '95' }));
    const { purchaseId } = f.run({ type: 'rfq.award', payload: { id, quoteId: q1 } } as MistCommand);
    const longReason = '原'.repeat(1000);
    f.run({ type: 'rfq.unaward', payload: { id, reason: longReason } } as MistCommand);
    const po = f.state.fulfillment.purchases.find(p => p.id === purchaseId)!;
    expect(po.state).toBe('cancelled');
    expect(po.cancellation?.reason.length).toBe(1000);
    expect(f.rfq.state).toBe('open');
  });
});

describe('sourcing payload guards (W111)', () => {
  it('rejects non-record payload and non-record rfq.save input without mutating state', () => {
    const f = fixture();
    delete (f.state as any).rfqs;
    const before = structuredClone(f.state);
    for (const payload of [undefined, null, [], 'bad']) {
      try {
        applyRfqCommand(f.state, { type: 'rfq.save', payload } as unknown as RfqCommand, f.ctx);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(f.state).toEqual(before);
    }
    for (const input of [null, [], 'bad']) {
      try {
        applyRfqCommand(f.state, { type: 'rfq.save', payload: { input } } as unknown as RfqCommand, f.ctx);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(f.state).toEqual(before);
    }
  });
});

describe('W160 sourcing hardening', () => {
  it('rejects non-string or oversized supplierIds/fileIds arrays and preserves PO fileIds with surrogate-safe cancelReason on transfer', () => {
    const f = fixture();
    expect(() => f.run({ type: 'rfq.save', payload: { input: input(f, { supplierIds: [f.sup('江南成衣'), 123 as any] }) } } as MistCommand)).toThrow('无效项');
    expect(() => f.run({ type: 'rfq.save', payload: { input: input(f, { supplierIds: [f.sup('江南成衣'), '  '] }) } } as MistCommand)).toThrow('无效项');
    expect(() => f.run({ type: 'rfq.save', payload: { input: input(f, { supplierIds: 'bad' as any }) } } as MistCommand)).toThrow('须为数组');
    expect(() => f.run({ type: 'rfq.save', payload: { input: input(f, { supplierIds: Array.from({ length: 101 }, () => f.sup('江南成衣')) }) } } as MistCommand)).toThrow('最多 100 个');

    const { id } = f.run({ type: 'rfq.save', payload: { input: input(f) } } as MistCommand);
    expect(() => f.run({ type: 'rfq.invite', payload: { id, supplierIds: [{} as any] } } as MistCommand)).toThrow('无效项');
    expect(() => f.run(quote(id, f.sup('江南成衣'), { fileIds: [123 as any] }))).toThrow('无效项');
    expect(() => f.run(quote(id, f.sup('江南成衣'), { fileIds: Array.from({ length: 51 }, () => 'f') }))).toThrow('最多 50 个');

    // 转单透传现存有效原 PO 附件（自动过滤已清理的悬空附件与超量项），且拼接取消原因按代理对安全截断至 <= 1000 字符
    f.state.files.push({ id: 'po-spec-1', name: 'spec.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'spec-1', createdAt: '2026-10-18T02:00:00Z' });
    const source = f.state.fulfillment.purchases[2]!;
    source.fileIds = ['po-spec-1', 'deleted-legacy-file', 'po-spec-1'];
    f.run({ type: 'fulfillment.procurement.submit', payload: { id: source.id } } as MistCommand);
    f.as('leader', () => f.run({ type: 'fulfillment.procurement.decide', payload: { id: source.id, decision: 'approved', note: '批准' } } as MistCommand));
    const emojiReason = '😀'.repeat(500);
    expect(emojiReason.length).toBe(1000);
    const { id: nextId } = f.run({ type: 'sourcing.purchase.transfer', payload: { purchaseId: source.id, supplierId: f.sup('江南成衣'), price: 88, currency: 'CNY', due: '2026-11-18', reason: emojiReason } } as MistCommand);
    const next = f.state.fulfillment.purchases.find(p => p.id === nextId)!;
    expect(next.fileIds).toEqual(['po-spec-1']);
    const cancelReason = f.state.fulfillment.purchases.find(p => p.id === source.id)!.cancellation!.reason;
    expect(cancelReason.length).toBeLessThanOrEqual(1000);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(cancelReason)).toBe(false);
  });
});

