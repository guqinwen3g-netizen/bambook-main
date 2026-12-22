import {describe,expect,it} from 'vitest';
import {applyMistCommand,createMistState,getMistReviewTasks,MistCommandError,mistCommandPermission,mistMoneyMinor,mistBankAccountBalances,mistFxLockUsage,mistFxRate,mistReceiptSettledMinor,type MistCommand,type MistContext} from './mistWorkspace';
import {canEscalateReview,resolveReviewQueueRole} from './mistReview';
const context=()=>{let id=0;return {now:'2026-10-13T08:00:00.000Z',actorName:'验证员',id:()=>`test-${++id}`} satisfies MistContext;};
function approvedOrderFixture(amount=100){
 const ctx:MistContext={...context(),actorId:'business',members:[{id:'business',name:'业务',active:true,groups:['fabric','garment']}],authority:{supplier:{},orderReviewerIds:{garment:['reviewer'],fabric:['reviewer']}}};let state=createMistState(ctx,'empty');
 state.customers.push({id:'customer',name:'客户公司',code:'C',country:'CN',city:'',industry:'',owner:'业务',ownerId:'business',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:''});
 state.files.push({id:'contract',name:'confirmed-contract.pdf',mimeType:'application/pdf',size:1,storageKey:'fixture/contract',createdAt:ctx.now});
 const run=(command:MistCommand,actor=ctx)=>{const result=applyMistCommand(state,command,actor);state=result.state;return result.result;};
 const orderId=run({type:'order.create',payload:{type:'garment',customerId:'customer',season:'AW',currency:'USD',due:'2026-12-01',ownerId:'business',governance:{kind:'external',poNumber:'TEST-PO',confirmationFileIds:['contract'],internalPurpose:'',receiver:'',paymentMethod:'TT',depositPercent:30,preShipmentPercent:30,paymentNote:'30%定金，余款按合同',incoterm:'FOB',deliveryPlace:'上海'},lines:[{fulfillmentMode:'cmt',cmtIncludedItems:[],name:'实际商品',style:'A',qty:1,unit:'件',price:amount,img:'coat'}]}}).orderId!;
 run({type:'order.governance.submit',payload:{orderId}});run({type:'order.governance.decide',payload:{id:orderId,decision:'approved',note:'核对已签合同主单'}},{...ctx,actorId:'reviewer'});
 return{ctx,orderId,run,get state(){return state;}};
}
describe('Mist workspace domain integrity',()=>{
  it.each([
    {label:'metres and yards',units:['米','码'],qty:[130.5,110],pct:[100,0],expected:56},
    {label:'equivalent all-metre representation',units:['米','米'],qty:[130.5,100.584],pct:[100,0],expected:56},
    {label:'length aliases',units:['M','yd'],qty:[130.5,110],pct:[100,0],expected:56},
    {label:'same-unit quantity weighting',units:['件','件'],qty:[197,3],pct:[100,0],expected:99},
    {label:'non-comparable units',units:['米','公斤'],qty:[100,1000],pct:[100,0],expected:50},
  ])('rolls order production progress without adding incompatible quantities: $label',row=>{
    const ctx=context(),s=createMistState(ctx,'empty');
    s.orders.push({id:'progress-order',code:'SO-P',type:'fabric',customerId:'c',customer:'客户',season:'AW',lines:2,qty:0,amount:0,currency:'EUR',due:'2026-12-01',progress:0,state:'',tone:'neutral',owner:'业务',img:'fabric',checklist:[],createdAt:ctx.now,updatedAt:ctx.now} as any);
    for(let i=0;i<2;i++){s.orderLines.push({id:'progress-line-'+i,orderId:'progress-order',name:'面料'+i,style:'P'+i,img:'fabric',qty:row.qty[i],unit:row.units[i],price:1,made:0,qc:0});s.productions.push({id:'progress-job-'+i,lineId:'progress-line-'+i,orderId:'progress-order',code:'FUL-P'+i,order:'SO-P',name:'面料'+i,factory:'供方',qty:row.qty[i],due:'2026-12-01',pct:row.pct[i],img:'fabric',col:'cut',risk:''});}
    const before=structuredClone(s.orderLines),result=applyMistCommand(s,{type:'settings.update',payload:{density:'compact'}},ctx).state;
    expect(result.orders[0].progress).toBe(row.expected);expect(result.orderLines.map(x=>({qty:x.qty,unit:x.unit,price:x.price}))).toEqual(before.map(x=>({qty:x.qty,unit:x.unit,price:x.price})));expect(s.orders[0].progress).toBe(0);
  });
  it('retains factory identity when a B version is revised',()=>{
    const ctx=context(),s=createMistState(ctx),v=s.versions.find(v=>v.label.includes('-B-'))!;
    const result=applyMistCommand(s,{type:'development.revise',payload:{devId:v.devId,versionId:v.id,note:'新一轮比样'}},ctx);
    const next=result.state.versions.find(v=>v.id===result.result.versionId)!;
    expect(next.factory).toBe(v.factory);expect(next.label).toMatch(/^R\d+-B-2$/);expect(next.returnedAt).toBeNull();expect(next.qc).toBeNull();expect(next.confirmations).toEqual([]);
  });
  it('locks archived physical and QC facts while allowing a new revision',()=>{
    const ctx=context(),s=createMistState(ctx),v=s.versions.find(v=>v.qc?.result==='pass')!;
    const {state}=applyMistCommand(s,{type:'development.archive',payload:{devId:v.devId,versionId:v.id}},ctx);
    const commands:MistCommand[]=[
      {type:'development.recordSample',payload:{devId:v.devId,versionId:v.id,sample:'replacement',quantity:1,returnedAt:ctx.now}},
      {type:'development.recordQc',payload:{devId:v.devId,versionId:v.id,qc:{result:'reject',reviewer:'QC',reviewedAt:ctx.now,report:'new',opinion:'changed'}}},
      {type:'development.confirm',payload:{devId:v.devId,versionId:v.id,result:'rejected',confirmer:'client',organization:'customer',confirmedAt:ctx.now,basis:'later',originalText:''}},
    ];
    for(const command of commands)expect(()=>applyMistCommand(state,command,ctx)).toThrow(MistCommandError);
    expect(state.versions.find(x=>x.id===v.id)?.qc?.result).toBe('pass');
    expect(applyMistCommand(state,{type:'development.revise',payload:{devId:v.devId,versionId:v.id,note:'继续开发'}},ctx).state.versions.length).toBe(state.versions.length+1);
  });
  it('does not replace a sample whose professional evidence already exists',()=>{
    const ctx=context(),s=createMistState(ctx),v=s.versions.find(v=>v.qc)!;
    expect(()=>applyMistCommand(s,{type:'development.recordSample',payload:{devId:v.devId,versionId:v.id,sample:'new sample',quantity:2,returnedAt:ctx.now}},ctx)).toThrow(/新版本/);
  });
  it('invalid dates return domain validation rather than an uncaught RangeError',()=>{
    const ctx=context(),s=createMistState(ctx);
    for(const date of ['2026-99-99','2026-02-30','tomorrow'])expect(()=>applyMistCommand(s,{type:'calendar.save',payload:{title:'测试',date,time:'10:00',note:''}},ctx)).toThrow(MistCommandError);
  });
  it('rejects invalid minute values',()=>{
    const ctx=context(),s=createMistState(ctx);
    for(const time of ['10:99','24:00','9:01'])expect(()=>applyMistCommand(s,{type:'calendar.save',payload:{title:'测试',date:'2026-10-13',time,note:''}},ctx)).toThrow(MistCommandError);
  });
  it('reconciles exact minor units once and rejects over-allocation without changing source',()=>{
    const ctx=context();let s=createMistState(ctx);const invoice=s.invoices.find(x=>x.open>0)!;
    s=applyMistCommand(s,{type:'finance.importReceipts',payload:{receipts:[{date:'2026-10-13',payer:invoice.customer,amount:0.3,currency:invoice.currency,ref:'precision'}]}},ctx).state;
    const receipt=s.receipts.find(x=>x.ref==='precision')!;
    const a=applyMistCommand(s,{type:'finance.reconcile',payload:{receiptId:receipt.id,invoiceId:invoice.id,amount:0.1}},ctx).state;
    const b=applyMistCommand(a,{type:'finance.reconcile',payload:{receiptId:receipt.id,invoiceId:invoice.id,amount:0.2}},ctx).state;
    expect(b.receipts.find(x=>x.id===receipt.id)?.remaining).toBe(0);
    expect(mistMoneyMinor(invoice.open)-mistMoneyMinor(b.invoices.find(x=>x.id===invoice.id)!.open)).toBe(30);
    expect(()=>applyMistCommand(b,{type:'finance.reconcile',payload:{receiptId:receipt.id,invoiceId:invoice.id,amount:0.01}},ctx)).toThrow(MistCommandError);
    expect(s.receipts.find(x=>x.id===receipt.id)?.remaining).toBe(0.3);
  });
  it('keeps demand confirmation separate from archive and revision creation',()=>{
    const ctx=context(),s=createMistState(ctx),v=s.versions.find(v=>v.returnedAt)!;
    const result=applyMistCommand(s,{type:'development.confirm',payload:{devId:v.devId,versionId:v.id,result:'approved',confirmer:'实际客户',organization:'客户',confirmedAt:ctx.now,basis:'签样单',originalText:'同意此版本'}},ctx);
    expect(result.state.versions.length).toBe(s.versions.length);expect(result.state.versions.find(x=>x.id===v.id)?.archivedAt).toBeNull();expect(s.versions.find(x=>x.id===v.id)?.confirmations).toHaveLength(0);
  });
  it('rolls partial and complete physical shipment facts back to the source order',()=>{
    const ctx=context(),s=createMistState(ctx),order=s.orders.find(o=>o.code==='SO-G-2026-018')!,lines=s.orderLines.filter(l=>l.orderId===order.id);
    s.fulfillment.shipments.push({id:'physical-shipment',state:'departed',lines:[{orderId:order.id,lineId:lines[0].id,quantity:lines[0].qty/2}]} as any);
    let result=applyMistCommand(s,{type:'settings.update',payload:{density:'compact'}},ctx).state;
    expect(result.orders.find(o=>o.id===order.id)?.state).toBe('部分出运');
    result.fulfillment.shipments.find(x=>x.id==='physical-shipment')!.lines=lines.map(l=>({orderId:order.id,lineId:l.id,quantity:l.qty,factoryConfirmedAt:'2026-10-13'}));
    result=applyMistCommand(result,{type:'settings.update',payload:{density:'default'}},ctx).state;
    expect(result.orders.find(o=>o.id===order.id)?.state).toBe('待收尾款');
    expect(order.state).not.toBe('部分出运');
  });
});

describe('core action audit',()=>{
  it('clears an existing calendar association when the saved replacement omits it',()=>{const ctx=context(),state=createMistState(ctx,'empty');state.calendar.push({id:'event',title:'原日程',date:'2026-10-13',time:'09:00',note:'',target:{view:'development/detail',id:'development',versionId:'version'}});const result=applyMistCommand(state,{type:'calendar.save',payload:{id:'event',title:'去掉关联',date:'2026-10-13',time:'09:00',note:''}},ctx);expect(result.state.calendar[0]).not.toHaveProperty('target');expect(state.calendar[0].target?.versionId).toBe('version');});
  it('reports imported and skipped rows rather than claiming duplicates were all imported',()=>{const ctx=context(),state=createMistState(ctx,'empty'),row={date:'2026-10-13',payer:'真实付款人',amount:1,currency:'USD',ref:'唯一银行参考'};const first=applyMistCommand(state,{type:'finance.importReceipts',payload:{receipts:[row,row]}},ctx);expect(first.result).toEqual({imported:1,skipped:1});const second=applyMistCommand(first.state,{type:'finance.importReceipts',payload:{receipts:[row]}},ctx);expect(second.result).toEqual({imported:0,skipped:1});expect(second.state.receipts).toHaveLength(1);});
  it('rejects invalid payment currency before publishing a voucher',()=>{const ctx=context(),state=createMistState(ctx,'empty');expect(()=>applyMistCommand(state,{type:'finance.payment.save',payload:{date:'2026-10-13',payee:'供应商',amount:1,currency:'12#',ref:''}},ctx)).toThrow('币种');expect(state.payments).toHaveLength(0);});
  it('allocates across currencies only with an explicit rate and evidence, keeping both amounts',()=>{const ctx=context(),state=createMistState(ctx,'empty');state.invoices.push({id:'invoice',code:'INV',orderId:'order',order:'ORDER',customer:'客户',due:'2026-10-13',amount:10,open:10,currency:'USD'});const imported=applyMistCommand(state,{type:'finance.importReceipts',payload:{receipts:[{date:'2026-10-13',payer:'客户',amount:10,currency:'EUR',ref:'EUR-REF'}]}},ctx).state;expect(()=>applyMistCommand(imported,{type:'finance.reconcile',payload:{receiptId:imported.receipts[0].id,invoiceId:'invoice'}},ctx)).toThrow('核销汇率');expect(imported.allocations).toHaveLength(0);expect(()=>applyMistCommand(imported,{type:'finance.reconcile',payload:{receiptId:imported.receipts[0].id,invoiceId:'invoice',rate:'1.08'}},ctx)).toThrow('依据');const done=applyMistCommand(imported,{type:'finance.reconcile',payload:{receiptId:imported.receipts[0].id,invoiceId:'invoice',rate:'1.08',rateBasis:'银行水单 EUR→USD 1.08'}},ctx).state;expect(done.allocations[0]).toMatchObject({amount:10,currency:'USD',receiptAmount:9.26,receiptCurrency:'EUR',rate:'1.08'});expect(done.invoices[0].open).toBe(0);expect(done.receipts[0].remaining).toBe(0.74);});
  it('keeps logistics handoff separate from a physical shipment and formal documents',()=>{
    const f=approvedOrderFixture(),order=f.state.orders[0];
    expect(()=>f.run({type:'order.handoff',payload:{orderId:f.orderId}})).toThrow('拟发范围');
    for(const item of order.checklist.filter(item=>['拟发范围确认','收货与贸易条款确认','收款条件核对'].includes(item.label)))f.run({type:'order.checklist',payload:{orderId:f.orderId,itemId:item.id,done:true}});
    const shipCount=f.state.fulfillment.shipments.length,docCount=f.state.fulfillment.documents.length;
    f.run({type:'order.handoff',payload:{orderId:f.orderId,note:'仅资料交接'}});const count=f.state.tasks.length;f.run({type:'order.handoff',payload:{orderId:f.orderId}});
    expect(f.state.tasks).toHaveLength(count);expect(f.state.orders.find(row=>row.id===f.orderId)?.handoffAt).toBe(f.ctx.now);expect(f.state.fulfillment.shipments).toHaveLength(shipCount);expect(f.state.fulfillment.documents).toHaveLength(docCount);
  });
});
it('requires explicit payer relationship evidence for a different customer name',()=>{
 const f=approvedOrderFixture(10),draft=f.run({type:'platform.invoice.save',payload:{orderId:f.orderId,due:'2026-10-13',amount:10,note:'实际合同票据'}}).id!;
 const invoiceId=f.run({type:'platform.invoice.issue',payload:{id:draft}}).invoiceId!;
 f.run({type:'finance.importReceipts',payload:{receipts:[{date:'2026-10-13',payer:'实际代付方',amount:10,currency:'USD',ref:'THIRD-PARTY'}]}});const receiptId=f.state.receipts[0].id;
 expect(()=>f.run({type:'finance.reconcile',payload:{receiptId,invoiceId}})).toThrow('付款方关系依据');
 f.run({type:'finance.reconcile',payload:{receiptId,invoiceId,payerBasis:'客户书面确认由母公司代付'}});expect(f.state.allocations[0].payerBasis).toBe('客户书面确认由母公司代付');
});
it('records a bank charge on a short-paid remittance as an order expense, within a small cap, and can reverse it',()=>{
 const f=approvedOrderFixture(1000),draft=f.run({type:'platform.invoice.save',payload:{orderId:f.orderId,due:'2026-10-13',amount:1000,note:'CI'}}).id!;
 const invoiceId=f.run({type:'platform.invoice.issue',payload:{id:draft}}).invoiceId!,invoice=()=>f.state.invoices.find(i=>i.id===invoiceId)!;
 f.run({type:'finance.importReceipts',payload:{receipts:[{date:'2026-10-13',payer:'客户公司',amount:850,currency:'USD',ref:'SHORT'}]}});const receiptId=f.state.receipts[0].id;
 const charge=(amount:number)=>f.run({type:'finance.receivable.bankCharge',payload:{invoiceId,receiptId,amount,reason:'中间行扣费，见银行水单'}});
 expect(()=>charge(30)).toThrow('请先把这笔到账核销到该发票');
 f.run({type:'finance.reconcile',payload:{receiptId,invoiceId}});expect(invoice().open).toBe(150);
 expect(()=>charge(120)).toThrow('累计银行扣费不超过 100');
 const id=charge(30).id!;expect(invoice().open).toBe(120);expect(invoice().bankCharges).toMatchObject([{id,amount:30,currency:'USD',reason:'中间行扣费，见银行水单'}]);
 expect(()=>charge(80)).toThrow('累计银行扣费不超过 100');
 expect(()=>f.run({type:'finance.receivable.bankCharge',payload:{invoiceId,receiptId,amount:5,reason:''}})).toThrow('扣费依据');
 expect(mistCommandPermission({type:'finance.receivable.bankCharge',payload:{invoiceId,receiptId,amount:1,reason:'x'}} as MistCommand)).toBe('invoices:reconcile');
 f.run({type:'finance.receivable.bankCharge.reverse',payload:{invoiceId,chargeId:id,reason:'银行退回扣费'}});expect(invoice().open).toBe(150);expect(invoice().bankCharges![0].reversed?.reason).toBe('银行退回扣费');
 expect(()=>f.run({type:'finance.receivable.bankCharge.reverse',payload:{invoiceId,chargeId:id,reason:'再次'}})).toThrow('已冲回');
});
it('does not silently discard identical amounts when no bank reference exists',()=>{const ctx=context(),state=createMistState(ctx,'empty'),row={date:'2026-10-13',payer:'客户',amount:10,currency:'USD',ref:''};const result=applyMistCommand(state,{type:'finance.importReceipts',payload:{receipts:[row,row]}},ctx);expect(result.result).toEqual({imported:2,skipped:0});expect(result.state.receipts).toHaveLength(2);});
describe('finance reversals keep the original fact and recompute balances',()=>{
 const setup=()=>{const f=approvedOrderFixture(10),draft=f.run({type:'platform.invoice.save',payload:{orderId:f.orderId,due:'2026-10-13',amount:10,note:'实际合同票据'}}).id!;
  const invoiceId=f.run({type:'platform.invoice.issue',payload:{id:draft}}).invoiceId as string;
  f.run({type:'finance.importReceipts',payload:{receipts:[{date:'2026-10-13',payer:'客户公司',amount:10,currency:'USD',ref:'R-1'}]}});const receiptId=f.state.receipts[0].id;
  f.run({type:'finance.reconcile',payload:{receiptId,invoiceId,amount:10}});return{ctx:f.ctx,s:f.state,receiptId,invoiceId};};
 it('reverses an allocation with a reason, preserves the original record and restores both balances',()=>{
  const {ctx,s,receiptId,invoiceId}=setup(),allocation=s.allocations[0];expect(s.receipts[0].state).toBe('matched');
  expect(()=>applyMistCommand(s,{type:'finance.allocation.reverse',payload:{allocationId:allocation.id,reason:'  '}},ctx)).toThrow('冲回原因');
  const next=applyMistCommand(s,{type:'finance.allocation.reverse',payload:{allocationId:allocation.id,reason:'核错发票'}},ctx).state;
  expect(next.allocations).toHaveLength(0);expect(next.financeReversals).toHaveLength(1);
  expect(next.financeReversals![0]).toMatchObject({kind:'allocation',targetId:allocation.id,reason:'核错发票',allocation});
  expect(next.receipts.find(r=>r.id===receiptId)).toMatchObject({remaining:10,state:'unmatched'});expect(next.invoices.find(i=>i.id===invoiceId)!.open).toBe(10);
  expect(next.events[0].text).toContain('核错发票');expect(s.allocations).toHaveLength(1);
  expect(()=>applyMistCommand(next,{type:'finance.allocation.reverse',payload:{allocationId:allocation.id,reason:'再次'}},ctx)).toThrow('不存在');
  const again=applyMistCommand(next,{type:'finance.reconcile',payload:{receiptId,invoiceId,amount:4}},ctx).state;
  expect(again.receipts.find(r=>r.id===receiptId)!.remaining).toBe(6);expect(again.invoices.find(i=>i.id===invoiceId)!.open).toBe(6);expect(again.financeReversals).toHaveLength(1);
 });
 it('reverses a finance voucher once with a negative counter voucher and leaves the original untouched',()=>{
  const ctx=context();let s=createMistState(ctx,'empty');s=applyMistCommand(s,{type:'finance.payment.save',payload:{date:'2026-10-13',payee:'物流商',amount:88.5,currency:'USD',ref:'P-1'}},ctx).state;const original=s.payments[0];
  expect(original.origin).toBe('finance');
  const result=applyMistCommand(s,{type:'finance.payment.reverse',payload:{paymentId:original.id,reason:'重复登记'}},ctx);const next=result.state;
  expect(next.payments).toHaveLength(2);expect(next.payments[0]).toEqual(original);
  expect(next.payments[1]).toMatchObject({amount:-88.5,currency:'USD',payee:'物流商',reversalOf:original.id});expect(next.payments[1].ref).toContain('重复登记');
  expect(next.financeReversals![0]).toMatchObject({kind:'payment',targetId:original.id,voucherId:next.payments[1].id});
  expect(()=>applyMistCommand(next,{type:'finance.payment.reverse',payload:{paymentId:original.id,reason:'再冲'}},ctx)).toThrow('已冲回');
  expect(()=>applyMistCommand(next,{type:'finance.payment.reverse',payload:{paymentId:next.payments[1].id,reason:'再冲'}},ctx)).toThrow('反向');
 });
 it('leaves supplier payment vouchers to the payables reversal flow',()=>{
  const ctx=context(),s=createMistState(ctx,'empty');s.payments.push({id:'voucher',code:'PAY-1',date:'2026-10-13',payee:'工厂',amount:5,currency:'CNY',ref:'X'});
  s.payables={...(s.payables||{bills:[],payments:[],allocations:[]}),payments:[{id:'sp',paymentId:'voucher'} as any]};
  expect(()=>applyMistCommand(s,{type:'finance.payment.reverse',payload:{paymentId:'voucher',reason:'错'}},ctx)).toThrow('应付页');
 });
 it('judges "not later than today" by the Shanghai business date, not the UTC date',()=>{
  const ctx={...context(),now:'2026-10-15T17:00:00.000Z'};let s=createMistState(ctx,'empty');const run=(c:any)=>{const r=applyMistCommand(s,c,ctx);s=r.state;return r.result;};
  expect(()=>run({type:'finance.account.save',payload:{name:'美元户',bankName:'中行',accountNo:'1234',currency:'USD',openingDate:'2026-10-17',openingBalance:0}})).toThrow('不能晚于今天');
  run({type:'finance.account.save',payload:{name:'美元户',bankName:'中行',accountNo:'1234',currency:'USD',openingDate:'2026-10-16',openingBalance:0}});
  run({type:'finance.fx.lock',payload:{date:'2026-10-16',bankName:'中行',currency:'USD',amount:10,rate:'7',localCurrency:'CNY',settleBy:'2026-10-16',ref:'FW'}});
  expect(s.bankAccounts).toHaveLength(1);expect(s.fxRecords).toHaveLength(1);
  s.payments.push({id:'m',code:'PAY-M',date:'2026-10-16',payee:'物流',amount:5,currency:'CNY',ref:'x',origin:'finance'} as any);
  run({type:'finance.payment.reverse',payload:{paymentId:'m',reason:'错'}});expect(s.payments.find(p=>p.amount===-5)?.date).toBe('2026-10-16');
 });
 it('keeps bank accounts with opening balances and per-flow attribution; balance = opening + receipts - payments',()=>{
  const ctx=context();let s=createMistState(ctx,'empty');const run=(c:any)=>{const r=applyMistCommand(s,c,ctx);s=r.state;return r.result;};
  const today=ctx.now.slice(0,10);
  expect(mistBankAccountBalances(s)).toEqual({accounts:[],unassigned:{receipts:0,payments:0}});
  expect(()=>run({type:'finance.account.save',payload:{name:'美元户',bankName:'中行',accountNo:'12 34',currency:'USD',openingDate:today,openingBalance:1}})).not.toThrow();
  const usd=s.bankAccounts![0];expect(usd).toMatchObject({code:'BA-001',accountNo:'1234',currency:'USD',openingBalance:1});
  expect(()=>run({type:'finance.account.save',payload:{name:'重复',bankName:'中行',accountNo:'1234',currency:'USD',openingDate:today,openingBalance:0}})).toThrow('已登记');
  expect(()=>run({type:'finance.account.save',payload:{name:'坏',bankName:'中行',accountNo:'99999',currency:'USD',openingDate:today,openingBalance:1.234}})).toThrow('两位小数');
  run({type:'finance.account.save',payload:{id:usd.id,name:'美元户',bankName:'中行',accountNo:'1234',currency:'USD',openingDate:'2026-01-01',openingBalance:-100.5}});
  expect(s.bankAccounts![0]).toMatchObject({openingBalance:-100.5,openingDate:'2026-01-01'});
  run({type:'finance.account.save',payload:{name:'人民币户',bankName:'工行',accountNo:'5678',currency:'CNY',openingDate:'2026-01-01',openingBalance:0}});
  run({type:'finance.importReceipts',payload:{receipts:[{date:'2026-02-01',payer:'客户',amount:1000,currency:'USD',ref:'R1'},{date:'2025-12-31',payer:'客户',amount:5,currency:'USD',ref:'R0'}]}});
  run({type:'finance.payment.save',payload:{date:'2026-02-02',payee:'物流',amount:200.25,currency:'USD',ref:'P1'}});
  const [r1,r0]=s.receipts,p1=s.payments[0],cny=s.bankAccounts![1];
  expect(()=>run({type:'finance.account.assign',payload:{kind:'receipt',id:r1.id,accountId:cny.id}})).toThrow('币种');
  expect(()=>run({type:'finance.account.assign',payload:{kind:'receipt',id:r0.id,accountId:usd.id}})).toThrow('期初');
  run({type:'finance.account.assign',payload:{kind:'receipt',id:r1.id,accountId:usd.id}});run({type:'finance.account.assign',payload:{kind:'payment',id:p1.id,accountId:usd.id}});
  let b=mistBankAccountBalances(s);expect(b.accounts[0]).toMatchObject({balance:699.25,receipts:1000,payments:200.25,receiptCount:1,paymentCount:1});expect(b.unassigned).toEqual({receipts:1,payments:0});
  expect(()=>run({type:'finance.account.save',payload:{id:usd.id,name:'美元户',bankName:'中行',accountNo:'1234',currency:'USD',openingDate:'2026-01-01',openingBalance:0}})).toThrow('期初不能修改');
  run({type:'finance.account.save',payload:{id:usd.id,name:'美元收款户',bankName:'中国银行',accountNo:'1234',currency:'USD',openingDate:'2026-01-01',openingBalance:-100.5}});expect(s.bankAccounts![0].name).toBe('美元收款户');
  run({type:'finance.payment.reverse',payload:{paymentId:p1.id,reason:'重复'}});expect(s.payments[1].accountId).toBe(usd.id);
  b=mistBankAccountBalances(s);expect(b.accounts[0].balance).toBe(899.5);
  expect(()=>run({type:'finance.account.assign',payload:{kind:'receipt',id:r1.id,accountId:null}})).toThrow('调整原因');
  run({type:'finance.account.assign',payload:{kind:'receipt',id:r1.id,accountId:null,reason:'归错账户'}});expect(s.receipts[0].accountId).toBeUndefined();expect(s.events[0].text).toContain('归错账户');
  expect(mistBankAccountBalances(s).accounts[0].balance).toBe(-100.5);
  expect(mistCommandPermission({type:'finance.account.save',payload:{} as any})).toBe('vouchers:write');
  expect(mistCommandPermission({type:'finance.account.assign',payload:{} as any})).toBe('vouchers:write');
 });
 it('records FX locks and settlements from actual bank amounts; settlement moves account balances and draws down the lock',()=>{
  const ctx=context();let s=createMistState(ctx,'empty');const run=(c:any)=>{const r=applyMistCommand(s,c,ctx);s=r.state;return r.result;};
  run({type:'finance.account.save',payload:{name:'美元户',bankName:'中行',accountNo:'1111',currency:'USD',openingDate:'2026-01-01',openingBalance:10000}});
  run({type:'finance.account.save',payload:{name:'人民币户',bankName:'中行',accountNo:'2222',currency:'CNY',openingDate:'2026-01-01',openingBalance:0}});
  const [usd,cny]=s.bankAccounts!;
  expect(()=>run({type:'finance.fx.lock',payload:{date:'2026-03-01',bankName:'中行',currency:'USD',amount:5000,rate:'7.1',localCurrency:'USD',settleBy:'2026-06-30',ref:'FW-1'}})).toThrow('不同');
  expect(()=>run({type:'finance.fx.lock',payload:{date:'2026-03-01',bankName:'中行',currency:'USD',amount:5000,rate:'7.1234567',localCurrency:'CNY',settleBy:'2026-06-30',ref:'FW-1'}})).toThrow('6 位小数');
  const lockId=run({type:'finance.fx.lock',payload:{date:'2026-03-01',bankName:'中行',currency:'USD',amount:5000,rate:'7.123456',localCurrency:'CNY',settleBy:'2026-06-30',ref:'FW-1'}}).id as string;
  expect(s.fxRecords![0]).toMatchObject({kind:'lock',code:'FX-001',localAmount:35617.28,rate:'7.123456'});
  expect(mistBankAccountBalances(s).accounts.map(a=>a.balance)).toEqual([10000,0]);
  expect(()=>run({type:'finance.fx.settle',payload:{date:'2026-04-01',fromAccountId:usd.id,toAccountId:usd.id,amount:1,localAmount:7,ref:'S'}})).toThrow('不同币种');
  expect(()=>run({type:'finance.fx.settle',payload:{date:'2026-04-01',fromAccountId:usd.id,toAccountId:cny.id,amount:6000,localAmount:42000,ref:'S',lockId}})).toThrow('剩余');
  const settleId=run({type:'finance.fx.settle',payload:{date:'2026-04-01',fromAccountId:usd.id,toAccountId:cny.id,amount:3000,localAmount:21370.37,ref:'BK-778',lockId}}).id as string;
  expect(s.fxRecords![1]).toMatchObject({kind:'settlement',currency:'USD',localCurrency:'CNY',rate:'7.123457',lockId,bankName:'中行'});
  expect(mistFxLockUsage(s,lockId)).toEqual({settled:3000,remaining:2000});
  let b=mistBankAccountBalances(s);expect(b.accounts.map(a=>a.balance)).toEqual([7000,21370.37]);expect(b.accounts[1]).toMatchObject({fxIn:21370.37,fxOut:0});
  expect(()=>run({type:'finance.account.save',payload:{id:cny.id,name:'人民币户',bankName:'中行',accountNo:'2222',currency:'CNY',openingDate:'2026-01-01',openingBalance:5}})).toThrow('期初不能修改');
  expect(()=>run({type:'finance.fx.reverse',payload:{id:lockId,reason:'错'}})).toThrow('先冲回');
  run({type:'finance.fx.reverse',payload:{id:settleId,reason:'水单金额录错'}});expect(s.fxRecords![1].reversed).toMatchObject({reason:'水单金额录错'});
  expect(mistBankAccountBalances(s).accounts.map(a=>a.balance)).toEqual([10000,0]);expect(mistFxLockUsage(s,lockId).remaining).toBe(5000);
  expect(()=>run({type:'finance.fx.reverse',payload:{id:settleId,reason:'再'}})).toThrow('已冲回');
  run({type:'finance.fx.reverse',payload:{id:lockId,reason:'合同取消'}});expect(s.fxRecords).toHaveLength(2);
  expect(()=>run({type:'finance.fx.settle',payload:{date:'2026-04-02',fromAccountId:usd.id,toAccountId:cny.id,amount:1,localAmount:7,ref:'S2',lockId}})).toThrow('已冲回');
  expect(mistFxRate(1000,7123.45)).toBe('7.123450');
  expect(mistCommandPermission({type:'finance.fx.settle',payload:{} as any})).toBe('vouchers:write');
 });
 it('maps reversal permissions to the existing finance scopes',()=>{
  expect(mistCommandPermission({type:'finance.allocation.reverse',payload:{allocationId:'a',reason:'r'}})).toBe('invoices:reconcile');
  expect(mistCommandPermission({type:'finance.payment.reverse',payload:{paymentId:'p',reason:'r'}})).toBe('vouchers:write');
 });
  it('keeps an order in material preparation until its contract-created production branch is released or progresses',()=>{
    const ctx=context(),s=createMistState(ctx),order=s.orders.find(o=>o.code==='SO-G-2026-018')!;
    s.fulfillment.shipments=s.fulfillment.shipments.filter(x=>!x.lines.some(l=>l.orderId===order.id));
    s.productions=s.productions.filter(p=>p.orderId!==order.id);
    s.productions.push({...s.productions[0],id:'contract-job',orderId:order.id,sourcePurchaseId:'po-x',col:'cut',pct:0,closed:false} as any);
    s.fulfillment.productionFacts=(s.fulfillment.productionFacts||[]).filter(f=>f.productionId!=='contract-job');
    let result=applyMistCommand(s,{type:'settings.update',payload:{density:'compact'}},ctx).state;
    expect(result.orders.find(o=>o.id===order.id)?.state).toBe('备料中');
    result.fulfillment.productionFacts.push({productionId:'contract-job',sizes:[],revision:1,release:{at:ctx.now,actor:'x',note:'放行'}} as any);
    result=applyMistCommand(result,{type:'settings.update',payload:{density:'default'}},ctx).state;
    expect(result.orders.find(o=>o.id===order.id)?.state).toBe('生产中');
    // Non-contract production branches (no sourcePurchaseId) also drive in-production status once progressing
    const manual=createMistState(ctx),mOrder=manual.orders.find(o=>o.code==='SO-G-2026-018')!;
    manual.fulfillment.shipments=manual.fulfillment.shipments.filter(x=>!x.lines.some(l=>l.orderId===mOrder.id));
    manual.productions=manual.productions.filter(p=>p.orderId!==mOrder.id);
    manual.productions.push({...s.productions[0],id:'manual-job',orderId:mOrder.id,sourcePurchaseId:undefined,col:'cut',pct:25,closed:false} as any);
    const manualResult=applyMistCommand(manual,{type:'settings.update',payload:{density:'compact'}},ctx).state;
    expect(manualResult.orders.find(o=>o.id===mOrder.id)?.state).toBe('生产中');
    // Unapproved or cancelled orders are never overridden to '生产中' even when a job has pct > 0
    for(const [gs,expected] of [['pending','待主单审批'],['cancelled','已取消']] as const){
      const locked=createMistState(ctx),lOrder=locked.orders.find(o=>o.code==='SO-G-2026-018')!;
      locked.fulfillment.shipments=locked.fulfillment.shipments.filter(x=>!x.lines.some(l=>l.orderId===lOrder.id));
      locked.productions=locked.productions.filter(p=>p.orderId!==lOrder.id);
      locked.productions.push({...s.productions[0],id:`locked-${gs}`,orderId:lOrder.id,sourcePurchaseId:undefined,col:'cut',pct:40,closed:false} as any);
      lOrder.governance={...lOrder.governance!,status:gs} as any;
      const lockedResult=applyMistCommand(locked,{type:'settings.update',payload:{density:'compact'}},ctx).state;
      expect(lockedResult.orders.find(o=>o.id===lOrder.id)?.state).toBe(expected);
    }
  });
});

it('stores registered and contact addresses separately and preserves bank address on partial edits',()=>{
 const ctx=context();let state=createMistState(ctx,'empty');
 const companyProfile={legalName:'公司甲',address:'联系地址',englishAddress:'Contact Address',registeredAddress:'注册地址',registeredEnglishAddress:'Registered Address',bankAddress:'Bank Address'};
 state=applyMistCommand(state,{type:'settings.update',payload:{companyProfile,bankChangeReason:'初始化公司银行地址'}},ctx).state;
 expect(state.settings.companyProfile).toMatchObject(companyProfile);
 state=applyMistCommand(state,{type:'settings.update',payload:{companyProfile:{phone:'123'}}},ctx).state;
 expect(state.settings.companyProfile).toMatchObject({...companyProfile,phone:'123'});
});

it('persists and strictly validates onboarding checklist confirmations in settings.update', () => {
  const ctx = context();
  let state = createMistState(ctx, 'empty');
  const initialEvents = state.events.length;

  // Empty onboarding object is a no-op and does not emit an audit event.
  state = applyMistCommand(state, { type: 'settings.update', payload: { onboarding: {} } }, ctx).state;
  expect(state.settings.onboarding).toBeUndefined();
  expect(state.events.length).toBe(initialEvents);

  // Setting noOpeningBalance persists and audits.
  state = applyMistCommand(state, { type: 'settings.update', payload: { onboarding: { noOpeningBalance: true } } }, ctx).state;
  expect(state.settings.onboarding).toEqual({ noOpeningBalance: true });
  expect(state.events[0]?.text).toContain('开户清单确认');

  // Partial update preserves previous flag.
  state = applyMistCommand(state, { type: 'settings.update', payload: { onboarding: { soloAdmin: true } } }, ctx).state;
  expect(state.settings.onboarding).toEqual({ noOpeningBalance: true, soloAdmin: true });

  // Explicit false clears flag cleanly.
  state = applyMistCommand(state, { type: 'settings.update', payload: { onboarding: { noOpeningBalance: false } } }, ctx).state;
  expect(state.settings.onboarding).toEqual({ noOpeningBalance: false, soloAdmin: true });

  // Strict validation rejects invalid shapes, unknown keys, and non-boolean values.
  for (const invalid of [null, [], 'yes', 123, { extra: true }, { noOpeningBalance: 'true' }, { soloAdmin: 1 }, { noOpeningBalance: null }]) {
    expect(() => applyMistCommand(state, { type: 'settings.update', payload: { onboarding: invalid } } as any, ctx)).toThrow();
  }
});

it('unseals the returned CI draft immediately when finance rejects a pending receivable', () => {
  const ctx = { ...context(), actorId: 'fin' };
  const state = createMistState(ctx, 'empty');
  state.fulfillment.shipments.push({ id: 'ship-1', code: 'SHP-1', state: 'ready', lines: [] } as any);
  state.fulfillment.documents.push({
    id: 'doc-ci-1', type: 'CI', status: 'issued', shipmentId: 'ship-1', invoiceId: 'inv-1', issuedAt: ctx.now,
    fileIds: ['file-stamped'], sealUseId: 'seal-use-1',
    generated: [
      { fileId: 'file-base', snapshotFingerprint: 'fp-1' },
      { fileId: 'file-stamped', snapshotFingerprint: 'fp-1', sealUseId: 'seal-use-1' },
    ],
  } as any);
  state.invoices.push({
    id: 'inv-1', code: 'CI-1', orderId: 'o-1', order: 'SO-1', customer: 'Buyer',
    currency: 'USD', due: '2026-11-01', amount: 100, open: 0, financeStatus: 'pending', sourceDocumentId: 'doc-ci-1',
  } as any);
  const next = applyMistCommand(state, { type: 'finance.receivable.reject', payload: { invoiceId: 'inv-1', reason: '单价需修正' } }, ctx).state;
  const doc = next.fulfillment.documents.find(d => d.id === 'doc-ci-1') as any;
  expect(doc.status).toBe('draft');
  expect(doc.sealUseId).toBeUndefined();
  expect(doc.fileIds).toEqual(['file-base']);
});

it('multi-stage payment review escalation binds submittedAt and primary reviewer without cross-level contamination, keeping legacy records compatible', () => {
  const base = context();
  const members = [
    { id: 'buyer', name: '采购员', active: true, groups: ['fabric', 'garment'] },
    { id: 'manager', name: '张主管', active: true, groups: ['fabric', 'garment'] },
    { id: 'director', name: '财务总监', active: true, groups: ['fabric', 'garment'] },
    { id: 'gm', name: '顾总', active: true, groups: ['fabric', 'garment'] },
  ];
  const authority: MistContext['authority'] = {
    supplier: {},
    paymentTierReviewerIds: {
      pay_lt5: ['manager', 'gm'],
      pay_new_supplier: ['director', 'gm'],
    },
  };
  const ctx: MistContext = { ...base, now: '2026-10-15T08:00:00Z', actorId: 'buyer', actorName: '采购员', members, authority };
  let state = createMistState(ctx, 'empty');
  const run = (command: MistCommand, override?: Partial<MistContext>) => {
    const out = applyMistCommand(state, command, { ...ctx, ...override });
    state = out.state;
    return out.result;
  };
  state.market.suppliers.push({
    id: 'sup-new', code: 'SUP-NEW', name: '新合作染厂', type: '工厂', country: 'CN', address: '苏州',
    capabilities: '印染', capacity: 1000, capacityUnit: '米', leadDays: 10, status: 'active', blockReason: '',
    contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
    bankAccounts: [{ id: 'sba-1', state: 'active', currency: 'CNY', accountName: '新合作染厂', bankName: '工行苏州分行', accountNo: '62220001', addedAt: ctx.now }],
  } as any);
  state.payables!.bills.push({
    id: 'bill-1', code: 'AP-2610-001', supplierId: 'sup-new', supplier: '新合作染厂', invoiceNo: 'INV-001',
    invoiceDate: '2026-10-10', currency: 'CNY', amount: 10000, taxAmount: 0, taxRate: '0', lines: [], terms: [],
    due: '2026-11-10', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '林舒',
  } as any);

  const reqId = run({
    type: 'payable.request.submit',
    payload: { purpose: 'bill', supplierId: 'sup-new', currency: 'CNY', lines: [{ billId: 'bill-1', amount: 10000 }], reason: '首笔货款', fileIds: [] },
  }).id as string;
  const reviewId = `payment:${reqId}`;
  const t0 = Date.parse(ctx.now);

  // 一级审批（pay_lt5 首顺位 manager）主动提级给 gm
  const task1 = getMistReviewTasks(state).find(t => t.id === reviewId)!;
  expect(task1.reviewerIds[0]).toBe('manager');
  run({ type: 'review.escalate', payload: { reviewId, reason: '一级请顾总复核' } }, { actorId: 'manager', actorName: '张主管' });
  const esc1 = state.reviewEscalations?.[reviewId];
  expect(esc1).toMatchObject({ reviewId, escalatedBy: 'manager', submittedAt: task1.submittedAt });
  expect(resolveReviewQueueRole(task1, 'gm', t0, esc1)).toBe('escalated');
  expect(canEscalateReview(task1, 'manager', esc1)).toBe(false);
  expect(() => run({ type: 'review.escalate', payload: { reviewId, reason: '重复提级' } }, { actorId: 'manager', actorName: '张主管' })).toThrow('已提级');

  // 一级审批通过后进入二级审批（pay_new_supplier 首顺位变为 director），原 submittedAt 未变，且旧提级记录已清空
  run({ type: 'payable.request.decide', payload: { id: reqId, decision: 'approved', note: '一级通过' } }, { actorId: 'manager', actorName: '张主管' });
  expect(state.reviewEscalations?.[reviewId]).toBeUndefined();
  const task2 = getMistReviewTasks(state).find(t => t.id === reviewId)!;
  expect(task2.status).toBe('pending');
  expect(task2.submittedAt).toBe(task1.submittedAt);
  expect(task2.reviewerIds).toEqual(['director', 'gm']);

  // 旧一级提级自动失效：无论读取实时 state 还是传入旧快照 esc1，gm 均退回 higher_standby，director 恢复 primary 且可独立提级二级
  expect(resolveReviewQueueRole(task2, 'director', t0, esc1)).toBe('primary');
  expect(resolveReviewQueueRole(task2, 'gm', t0, esc1)).toBe('higher_standby');
  expect(canEscalateReview(task2, 'director', esc1)).toBe(true);
  expect(resolveReviewQueueRole(task2, 'gm', t0, state.reviewEscalations?.[reviewId])).toBe('higher_standby');
  expect(canEscalateReview(task2, 'director', state.reviewEscalations?.[reviewId])).toBe(true);

  // director 主动提级二级并由 gm 终审批准；终审后保留二级提级历史记录
  run({ type: 'review.escalate', payload: { reviewId, reason: '新供应商首付请顾总终批' } }, { actorId: 'director', actorName: '财务总监' });
  const esc2 = state.reviewEscalations?.[reviewId];
  expect(esc2).toMatchObject({ reviewId, escalatedBy: 'director', submittedAt: task2.submittedAt, reason: '新供应商首付请顾总终批' });
  expect(resolveReviewQueueRole(task2, 'gm', t0, esc2)).toBe('escalated');
  expect(canEscalateReview(task2, 'director', esc2)).toBe(false);
  expect(() => run({ type: 'review.escalate', payload: { reviewId, reason: '二级重复提级' } }, { actorId: 'director', actorName: '财务总监' })).toThrow('已提级');
  run({ type: 'payable.request.decide', payload: { id: reqId, decision: 'approved', note: '终审通过' } }, { actorId: 'gm', actorName: '顾总' });
  expect(state.reviewEscalations?.[reviewId]).toMatchObject({ reviewId, escalatedBy: 'director', submittedAt: task2.submittedAt });

  // 老记录向后兼容（无 submittedAt 字段）：匹配当前首顺位仍生效，切换层级后自动失效
  const legacyEsc = { reviewId, escalatedBy: 'manager', escalatedByName: '张主管', escalatedAt: ctx.now, reason: '历史老记录' };
  expect(resolveReviewQueueRole(task1, 'gm', t0, legacyEsc)).toBe('escalated');
  expect(canEscalateReview(task1, 'manager', legacyEsc)).toBe(false);
  expect(resolveReviewQueueRole(task2, 'gm', t0, legacyEsc)).toBe('higher_standby');
  expect(canEscalateReview(task2, 'director', legacyEsc)).toBe(true);
});

it('clears stale escalation when multi-stage payment advances with the same primary reviewer and when non-procurement reviews resubmit', () => {
  const base = context();
  const members = [
    { id: 'buyer', name: '采购员', active: true, groups: ['fabric', 'garment'] },
    { id: 'manager', name: '张主管', active: true, groups: ['fabric', 'garment'] },
    { id: 'director', name: '总监', active: true, groups: ['fabric', 'garment'] },
    { id: 'gm', name: '顾总', active: true, groups: ['fabric', 'garment'] },
  ];
  const authority: MistContext['authority'] = {
    supplier: {},
    paymentTierReviewerIds: {
      pay_lt5: ['manager', 'director'],
      pay_new_supplier: ['manager', 'gm'],
    },
    businessReviewerId: 'manager',
    businessReviewerIds: ['manager', 'gm'],
  };
  const ctx: MistContext = { ...base, now: '2026-10-15T08:00:00Z', actorId: 'buyer', actorName: '采购员', members, authority };
  let state = createMistState(ctx, 'empty');
  const run = (command: MistCommand, override?: Partial<MistContext>) => {
    const out = applyMistCommand(state, command, { ...ctx, ...override });
    state = out.state;
    return out.result;
  };
  state.market.suppliers.push({
    id: 'sup-same-primary', code: 'SUP-SP', name: '同首顺位新供应商', type: '工厂', country: 'CN', address: '苏州',
    capabilities: '印染', capacity: 1000, capacityUnit: '米', leadDays: 10, status: 'active', blockReason: '',
    contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
    bankAccounts: [{ id: 'sba-sp', state: 'active', currency: 'CNY', accountName: '同首顺位新供应商', bankName: '工行', accountNo: '62220002', addedAt: ctx.now }],
  } as any);
  state.payables!.bills.push({
    id: 'bill-sp', code: 'AP-2610-002', supplierId: 'sup-same-primary', supplier: '同首顺位新供应商', invoiceNo: 'INV-002',
    invoiceDate: '2026-10-10', currency: 'CNY', amount: 12000, taxAmount: 0, taxRate: '0', lines: [], terms: [],
    due: '2026-11-10', dueBasis: '月结', fileIds: [], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '林舒',
  } as any);

  // 1) 同首顺位跨级：pay_lt5=['manager','director'] + pay_new_supplier=['manager','gm']
  const reqId = run({
    type: 'payable.request.submit',
    payload: { purpose: 'bill', supplierId: 'sup-same-primary', currency: 'CNY', lines: [{ billId: 'bill-sp', amount: 12000 }], reason: '新供应商首付', fileIds: [] },
  }).id as string;
  const reviewId = `payment:${reqId}`;
  const t0 = Date.parse(ctx.now);

  // manager 在一级主动提级，由一级更高顺位 director 批准一级（manager 未签，不入 signerIds）
  run({ type: 'review.escalate', payload: { reviewId, reason: '一级请总监把关' } }, { actorId: 'manager', actorName: '张主管' });
  expect(state.reviewEscalations?.[reviewId]?.escalatedBy).toBe('manager');
  run({ type: 'payable.request.decide', payload: { id: reqId, decision: 'approved', note: '一级通过' } }, { actorId: 'director', actorName: '总监' });

  // 进入二级：首顺位仍为 manager、submittedAt 不变，但一级提级已被清空，绝不劫持二级直达 gm 或锁死 manager 提级
  expect(state.reviewEscalations?.[reviewId]).toBeUndefined();
  const stage2 = getMistReviewTasks(state).find(t => t.id === reviewId)!;
  expect(stage2.status).toBe('pending');
  expect(stage2.reviewerIds).toEqual(['manager', 'gm']);
  expect(resolveReviewQueueRole(stage2, 'gm', t0, state.reviewEscalations?.[reviewId])).toBe('higher_standby');
  expect(resolveReviewQueueRole(stage2, 'manager', t0, state.reviewEscalations?.[reviewId])).toBe('primary');
  expect(canEscalateReview(stage2, 'manager', state.reviewEscalations?.[reviewId])).toBe(true);

  // manager 可对二级正常重新提级给 gm
  run({ type: 'review.escalate', payload: { reviewId, reason: '二级新供应商首付请顾总拍板' } }, { actorId: 'manager', actorName: '张主管' });
  expect(state.reviewEscalations?.[reviewId]).toMatchObject({ reviewId, escalatedBy: 'manager', reason: '二级新供应商首付请顾总拍板' });
  expect(resolveReviewQueueRole(stage2, 'gm', t0, state.reviewEscalations?.[reviewId])).toBe('escalated');

  // 2) 待审事项上的失效旧提级残留由 applyMistCommand 自动清理（不污染 /api/mist/reviews 横幅），已审结事项的提级历史完整保留
  state.customers.push({
    id: 'cust-esc', name: 'Nordic Loom', code: 'C-ESC', country: 'Sweden', city: 'Stockholm',
    industry: 'Apparel', owner: '采购员', ownerId: 'buyer', grade: 'A', currency: 'USD', terms: 'TT 30',
    incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01',
  });
  state.market.products.push({
    id: 'prod-esc', sku: 'LN-ESC', name: '亚麻布', category: 'fabric', status: 'active', sourceDevId: '', sourceVersionId: '',
    unit: '米', cost: '5', refPrice: '8', currency: 'USD', supplierId: '', supplier: '',
    spec: '150cm', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now,
  } as any);
  const quoteId = run({
    type: 'market.quotation.save',
    payload: {
      input: {
        customerId: 'cust-esc', currency: 'USD', season: 'AW26', validUntil: '2026-12-01',
        deliveryTerms: 'FOB', paymentTerms: 'TT 30',
        lines: [{ productId: 'prod-esc', sourceDevId: '', sourceVersionId: '', name: '亚麻布', style: 'LN-ESC', specification: '', qty: '100', unit: '米', price: '4', cost: '5', amount: '400' }],
      },
    },
  }).id as string;
  const qReviewId1 = run({ type: 'market.quotation.submit', payload: { id: quoteId } }).reviewId as string;
  run({ type: 'review.escalate', payload: { reviewId: qReviewId1, reason: 'V1 低于成本价请顾总看' } }, { actorId: 'manager', actorName: '张主管' });
  expect(state.reviewEscalations?.[qReviewId1]?.submittedAt).toBe(ctx.now);
  // 退回审结后 V1 提级历史保留，不误删
  run({ type: 'market.quotation.decide', payload: { id: quoteId, decision: 'rejected', note: '请调价' } }, { actorId: 'gm', actorName: '顾总', now: '2026-10-15T08:30:00Z' });
  expect(state.reviewEscalations?.[qReviewId1]).toBeTruthy();
  // 重提 V2 并模拟待审项携带一条已失效的旧轮次/错首顺位提级残留 -> 经 applyMistCommand 后自动清除，同时仍保留已审结 V1 历史
  const qReviewId2 = run({ type: 'market.quotation.submit', payload: { id: quoteId } }, { now: '2026-10-15T09:00:00Z' }).reviewId as string;
  state.reviewEscalations = {
    ...(state.reviewEscalations || {}),
    [qReviewId2]: { reviewId: qReviewId2, escalatedBy: 'manager', escalatedByName: '张主管', escalatedAt: ctx.now, reason: '旧轮次残留', submittedAt: '2026-10-14T00:00:00Z' },
  };
  run({ type: 'settings.update', payload: { density: 'default' } });
  expect(state.reviewEscalations?.[qReviewId2]).toBeUndefined();
  expect(state.reviewEscalations?.[qReviewId1]).toBeTruthy();
});

it('Wave 61-Fix-A: finance.fx.reverse throws DATA_INVALID when target account balance is non-finite', () => {
  const ctx: MistContext = { id: () => 'fx-1', now: '2026-10-15T08:00:00Z', actorId: 'fin', actorName: '财务' };
  const state = createMistState(ctx, 'empty');
  state.bankAccounts = [
    { id: 'acc-usd', code: 'USD-1', name: '美元户', bankName: '测试行', accountNo: 'U1', currency: 'USD', openingDate: '2026-01-01', openingBalance: 1000 } as any,
    { id: 'acc-cny', code: 'CNY-1', name: '人行户', bankName: '测试行', accountNo: 'C1', currency: 'CNY', openingDate: '2026-01-01', openingBalance: Number.NaN } as any,
  ];
  state.fxRecords = [{ id: 'fx-s1', code: 'FX-1', kind: 'settlement', date: '2026-10-10', currency: 'USD', amount: 100, localCurrency: 'CNY', localAmount: 700, rate: '7', fromAccountId: 'acc-usd', toAccountId: 'acc-cny', receipts: [], createdAt: '2026-10-10T00:00:00Z', actor: '财务' } as any];
  expect(() => applyMistCommand(state, { type: 'finance.fx.reverse', payload: { id: 'fx-s1', reason: '冲回' } }, ctx)).toThrow('余额数据缺失或无效');
});

it('W73-Fix-E: uses Asia/Shanghai business year in seed iso() and exact minor cents in settlementLinks', () => {
  let n = 0;
  const nyCtx: MistContext = { id: () => `ny-${++n}`, now: '2026-12-31T20:00:00.000Z', actorId: 'fin', actorName: '财务' };
  const demo = createMistState(nyCtx, 'demo');
  expect(demo.calendar[0].date).toBe('2027-10-12');
  expect(demo.receipts[0].date.startsWith('2027-')).toBe(true);

  let s = createMistState(nyCtx, 'empty');
  const run = (c: any) => { const r = applyMistCommand(s, c, nyCtx); s = r.state; return r.result; };
  run({ type: 'finance.account.save', payload: { name: '美元户', bankName: '测试行', accountNo: 'USD-2222', currency: 'USD', openingDate: '2026-01-01', openingBalance: 10 } });
  run({ type: 'finance.account.save', payload: { name: '人行户', bankName: '测试行', accountNo: 'CNY-2222', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0 } });
  const [usd, cny] = s.bankAccounts!;
  s.receipts.push(
    { id: 'r-p1', code: 'RC-P1', date: '2026-12-01', payer: 'Demo Buyer', amount: 19.99, remaining: 19.99, currency: 'USD', ref: 'P1', state: 'unmatched', accountId: usd.id } as any,
    { id: 'r-p2', code: 'RC-P2', date: '2026-12-01', payer: 'Demo Buyer', amount: 0.2, remaining: 0.2, currency: 'USD', ref: 'P2', state: 'unmatched', accountId: usd.id } as any,
  );
  const settleId = run({
    type: 'finance.fx.settle',
    payload: {
      date: '2026-12-10', fromAccountId: usd.id, toAccountId: cny.id, amount: 0.3, localAmount: 2.1, ref: 'S-PREC',
      receipts: [{ receiptId: 'r-p1', amount: 0.1 }, { receiptId: 'r-p2', amount: 0.2 }],
    },
  }).id as string;
  expect(settleId).toBeTruthy();
  expect(mistReceiptSettledMinor(s, 'r-p1')).toBe(10);
  expect(mistReceiptSettledMinor(s, 'r-p2')).toBe(20);
  expect(() => run({
    type: 'finance.fx.settle',
    payload: {
      date: '2026-12-11', fromAccountId: usd.id, toAccountId: cny.id, amount: 19.9, localAmount: 140, ref: 'S-OVER',
      receipts: [{ receiptId: 'r-p1', amount: 19.9 }],
    },
  })).toThrow('未结汇余额只有 19.89 USD');
});

describe('command payload guards (W111)', () => {
  const badPayloads: unknown[] = [undefined, null, [], 'bad'];

  it('rejects non-record payloads in applyMistCommand without mutating state', () => {
    const ctx = context();
    const state = createMistState(ctx, 'empty');
    const before = structuredClone(state);
    for (const payload of badPayloads) {
      expect(() => applyMistCommand(state, { type: 'order.create', payload } as unknown as MistCommand, ctx)).toThrow(MistCommandError);
      try { applyMistCommand(state, { type: 'order.create', payload } as unknown as MistCommand, ctx); }
      catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(state).toEqual(before);
    }
  });

  it('fails closed with MistCommandError on invalid development.recordQc payload in mistCommandPermission', () => {
    for (const payload of badPayloads) {
      try {
        mistCommandPermission({ type: 'development.recordQc', payload } as unknown as MistCommand);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
    }
    expect(mistCommandPermission({ type: 'development.recordQc', payload: { domain: 'fabric' } } as unknown as MistCommand)).toBe('qc:fabric_chain:write');
    expect(mistCommandPermission({ type: 'development.recordQc', payload: {} } as unknown as MistCommand)).toBe('qc:garment_chain:write');
  });
});

describe('Wave 150 BE Pack B: reconcile dedupe and order.qty precision', () => {
  it('blocks mixed invoice id/code duplicates in batch finance.reconcile atomically', () => {
    const f = approvedOrderFixture(100);
    const draft = f.run({ type: 'platform.invoice.save', payload: { orderId: f.orderId, due: '2026-10-13', amount: 100, note: 'batch' } }).id!;
    const invoiceId = f.run({ type: 'platform.invoice.issue', payload: { id: draft } }).invoiceId as string;
    const invoiceCode = f.state.invoices.find(i => i.id === invoiceId)!.code;
    f.run({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-10-13', payer: '客户公司', amount: 100, currency: 'USD', ref: 'BATCH-DEDUPE' }] } });
    const receiptId = f.state.receipts[0].id;
    const before = structuredClone(f.state);
    expect(() => applyMistCommand(f.state, {
      type: 'finance.reconcile',
      payload: { receiptId, lines: [{ invoiceId, amount: 30 }, { invoiceId: invoiceCode, amount: 20 }] },
    }, f.ctx)).toThrow('同一张发票只能列一次');
    expect(f.state).toEqual(before);
    // Missing invoice keeps the original validation error message.
    expect(() => applyMistCommand(f.state, {
      type: 'finance.reconcile',
      payload: { receiptId, lines: [{ invoiceId: 'non-existent', amount: 10 }] },
    }, f.ctx)).toThrow('请选择发票');
  });

  it('accumulates order.qty with 4-decimal integer scaling without IEEE-754 drift', () => {
    const ctx = context();
    const state = createMistState(ctx, 'empty');
    state.orders.push({ id: 'o-qty', code: 'SO-QTY', type: 'fabric', customer: '客户', due: '2026-12-01', lines: 0, qty: 0, amount: 0, progress: 0, state: '订单草稿', tone: 'neutral', img: 'fabric', owner: '业务', ownerId: 'sales', season: 'AW27', checklist: [], createdAt: ctx.now, updatedAt: ctx.now } as any);
    state.orderLines.push(
      { id: 'l-1', orderId: 'o-qty', name: '面料A', style: 'F-1', img: 'fabric', qty: 0.1, unit: '米', price: 10, made: 0, qc: 0 },
      { id: 'l-2', orderId: 'o-qty', name: '面料B', style: 'F-2', img: 'fabric', qty: 0.2, unit: '米', price: 10, made: 0, qc: 0 },
    );
    const res = applyMistCommand(state, { type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-10-13', payer: '客户', amount: 1, currency: 'USD', ref: 'TRIG' }] } }, ctx);
    expect(res.state.orders.find(o => o.id === 'o-qty')!.qty).toBe(0.3);
  });

  it('prefers the active invoice over an earlier voided invoice with the same code in finance.reconcile', () => {
    const f = approvedOrderFixture(100);
    f.state.invoices.push(
      { id: 'inv-void-old', code: 'DUP-CODE-1', orderId: f.orderId, order: 'SO', customer: '客户公司', customerId: f.state.customers[0].id, due: '2026-10-30', amount: 100, open: 0, currency: 'USD', financeStatus: 'rejected', voidedAt: '2026-10-12T00:00:00Z' },
      { id: 'inv-active-new', code: 'DUP-CODE-1', orderId: f.orderId, order: 'SO', customer: '客户公司', customerId: f.state.customers[0].id, due: '2026-10-30', amount: 100, open: 100, currency: 'USD', financeStatus: 'confirmed' },
    );
    f.run({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-10-13', payer: '客户公司', amount: 100, currency: 'USD', ref: 'DUP-RECON' }] } });
    const receiptId = f.state.receipts[0].id;

    // Batch mixing new invoice id and shared code must hit duplicate-invoice guard atomically.
    const beforeBatch = structuredClone(f.state);
    expect(() => applyMistCommand(f.state, {
      type: 'finance.reconcile',
      payload: { receiptId, lines: [{ invoiceId: 'inv-active-new', amount: 40 }, { invoiceId: 'DUP-CODE-1', amount: 20 }] },
    }, f.ctx)).toThrow('同一张发票只能列一次');
    expect(f.state).toEqual(beforeBatch);

    // Single reconcile by shared code must resolve to the active invoice.
    const single = applyMistCommand(f.state, {
      type: 'finance.reconcile',
      payload: { receiptId, invoiceId: 'DUP-CODE-1', amount: 40 },
    }, f.ctx).state;
    expect(single.allocations).toHaveLength(1);
    expect(single.allocations[0].invoiceId).toBe('inv-active-new');
    expect(single.invoices.find(i => i.id === 'inv-active-new')!.open).toBe(60);

    // Batch reconcile by shared code must also resolve to the active invoice.
    const batch = applyMistCommand(single, {
      type: 'finance.reconcile',
      payload: { receiptId, lines: [{ invoiceId: 'DUP-CODE-1', amount: 60 }] },
    }, f.ctx).state;
    expect(batch.allocations).toHaveLength(2);
    expect(batch.allocations[1].invoiceId).toBe('inv-active-new');
    expect(batch.invoices.find(i => i.id === 'inv-active-new')!.open).toBe(0);
  });
});

describe('W169: FX settle/reverse finite & BigInt minor guards', () => {
  it('fails closed on NaN lock remaining, NaN fromBalance, and NaN localAmount during FX settle/reverse', () => {
    const ctx = context();
    let state = createMistState(ctx, 'empty');
    const run = (command: MistCommand) => {
      const res = applyMistCommand(state, command, ctx);
      state = res.state;
      return res.result as Record<string, any>;
    };
    const usd = run({ type: 'finance.account.save', payload: { name: 'USD户', bankName: '测试行', accountNo: 'USD-0001', currency: 'USD', openingDate: '2026-01-01', openingBalance: 1000 } }).id as string;
    const cny = run({ type: 'finance.account.save', payload: { name: 'CNY户', bankName: '测试行', accountNo: 'CNY-0001', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0 } }).id as string;
    const lockId = run({ type: 'finance.fx.lock', payload: { date: '2026-04-01', bankName: '测试行', currency: 'USD', localCurrency: 'CNY', amount: 500, rate: '7.10', settleBy: '2026-12-31', ref: 'LK-1' } }).id as string;

    // NaN remaining on lock must fail closed (DATA_INVALID)
    const badLockState = structuredClone(state);
    badLockState.fxRecords!.find(r => r.id === lockId)!.amount = Number.NaN;
    expect(() => applyMistCommand(badLockState, { type: 'finance.fx.settle', payload: { date: '2026-04-01', fromAccountId: usd, toAccountId: cny, amount: 100, localAmount: 710, ref: 'S-BAD-LOCK', lockId } }, ctx)).toThrow(
      expect.objectContaining({ code: 'DATA_INVALID' }),
    );

    // NaN balance on fromAccount must fail closed (DATA_INVALID)
    const badFromState = structuredClone(state);
    badFromState.bankAccounts!.find(a => a.id === usd)!.openingBalance = Number.NaN;
    expect(() => applyMistCommand(badFromState, { type: 'finance.fx.settle', payload: { date: '2026-04-01', fromAccountId: usd, toAccountId: cny, amount: 100, localAmount: 710, ref: 'S-BAD-FROM' } }, ctx)).toThrow(
      expect.objectContaining({ code: 'DATA_INVALID' }),
    );

    // Valid settle then NaN localAmount on reverse must fail closed (DATA_INVALID)
    const settleId = run({ type: 'finance.fx.settle', payload: { date: '2026-04-01', fromAccountId: usd, toAccountId: cny, amount: 100, localAmount: 710, ref: 'S-OK', lockId } }).id as string;
    const badRevState = structuredClone(state);
    badRevState.fxRecords!.find(r => r.id === settleId)!.localAmount = Number.NaN;
    expect(() => applyMistCommand(badRevState, { type: 'finance.fx.reverse', payload: { id: settleId, reason: '测试冲回' } }, ctx)).toThrow(
      expect.objectContaining({ code: 'DATA_INVALID' }),
    );
  });

  it('rejects corrupted sub-ledger NaN/null/1e20/100.005 with DATA_INVALID and supports legitimate >1e12 cumulative BigInt balances', () => {
    const ctx = context();
    let state = createMistState(ctx, 'empty');
    const run = (command: MistCommand) => {
      const res = applyMistCommand(state, command, ctx);
      state = res.state;
      return res.result as Record<string, any>;
    };
    const usd = run({ type: 'finance.account.save', payload: { name: 'USD户', bankName: '测试行', accountNo: 'USD-1001', currency: 'USD', openingDate: '2026-01-01', openingBalance: 1000 } }).id as string;
    const cny = run({ type: 'finance.account.save', payload: { name: 'CNY户', bankName: '测试行', accountNo: 'CNY-1001', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0 } }).id as string;
    const lockId = run({ type: 'finance.fx.lock', payload: { date: '2026-04-01', bankName: '测试行', currency: 'USD', localCurrency: 'CNY', amount: 500, rate: '7.10', settleBy: '2026-12-31', ref: 'LK-SUB' } }).id as string;
    const settleId = run({ type: 'finance.fx.settle', payload: { date: '2026-04-01', fromAccountId: usd, toAccountId: cny, amount: 100, localAmount: 710, ref: 'S-SUB-1', lockId } }).id as string;

    // (a) Corrupted child ledger amounts (NaN / null / 1e20 / 100.005) must throw DATA_INVALID (not bypassed by JSON null coercion)
    for (const bad of [Number.NaN, null as unknown as number, 1e20, 100.005]) {
      const badLockChild = structuredClone(state);
      badLockChild.fxRecords!.find(r => r.id === settleId)!.amount = bad;
      expect(() => applyMistCommand(badLockChild, { type: 'finance.fx.settle', payload: { date: '2026-04-02', fromAccountId: usd, toAccountId: cny, amount: 100, localAmount: 710, ref: 'S-SUB-2', lockId } }, ctx)).toThrow(
        expect.objectContaining({ code: 'DATA_INVALID' }),
      );

      const badReceipt = structuredClone(state);
      badReceipt.receipts.push({ id: 'rc-bad', code: 'RC-BAD', date: '2026-04-01', payer: 'P', amount: bad, remaining: 0, currency: 'USD', ref: 'RB', state: 'unmatched', accountId: usd } as any);
      expect(() => applyMistCommand(badReceipt, { type: 'finance.fx.settle', payload: { date: '2026-04-02', fromAccountId: usd, toAccountId: cny, amount: 100, localAmount: 710, ref: 'S-SUB-R' } }, ctx)).toThrow(
        expect.objectContaining({ code: 'DATA_INVALID' }),
      );

      const badPayment = structuredClone(state);
      badPayment.payments.push({ id: 'py-bad', code: 'PY-BAD', date: '2026-04-01', payee: 'S', amount: bad, currency: 'CNY', ref: 'PB', accountId: cny } as any);
      expect(() => applyMistCommand(badPayment, { type: 'finance.fx.reverse', payload: { id: settleId, reason: '核对冲回' } }, ctx)).toThrow(
        expect.objectContaining({ code: 'DATA_INVALID' }),
      );

      const badFromFx = structuredClone(state);
      badFromFx.fxRecords!.find(r => r.id === settleId)!.amount = bad;
      expect(() => applyMistCommand(badFromFx, { type: 'finance.fx.settle', payload: { date: '2026-04-02', fromAccountId: usd, toAccountId: cny, amount: 100, localAmount: 710, ref: 'S-SUB-FX' } }, ctx)).toThrow(
        expect.objectContaining({ code: 'DATA_INVALID' }),
      );
    }

    // (b) Legitimate cumulative balance 1.2e12 (two 600,000,000,000 receipts) must succeed for both settle and reverse
    const bigState = createMistState(ctx, 'empty');
    bigState.bankAccounts = [
      { id: 'big-usd', code: 'BIG-USD', name: '大额USD', bankName: '测试行', accountNo: 'BUSD-0001', currency: 'USD', openingDate: '2026-01-01', openingBalance: 0 } as any,
      { id: 'big-cny', code: 'BIG-CNY', name: '大额CNY', bankName: '测试行', accountNo: 'BCNY-0001', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0 } as any,
    ];
    bigState.receipts.push(
      { id: 'br-1', code: 'BR-1', date: '2026-04-01', payer: 'P', amount: 600_000_000_000, remaining: 600_000_000_000, currency: 'USD', ref: 'B1', state: 'unmatched', accountId: 'big-usd' } as any,
      { id: 'br-2', code: 'BR-2', date: '2026-04-01', payer: 'P', amount: 600_000_000_000, remaining: 600_000_000_000, currency: 'USD', ref: 'B2', state: 'unmatched', accountId: 'big-usd' } as any,
      { id: 'br-c1', code: 'BRC-1', date: '2026-04-01', payer: 'P', amount: 600_000_000_000, remaining: 600_000_000_000, currency: 'CNY', ref: 'BC1', state: 'unmatched', accountId: 'big-cny' } as any,
      { id: 'br-c2', code: 'BRC-2', date: '2026-04-01', payer: 'P', amount: 600_000_000_000, remaining: 600_000_000_000, currency: 'CNY', ref: 'BC2', state: 'unmatched', accountId: 'big-cny' } as any,
    );
    const bigSettled = applyMistCommand(bigState, { type: 'finance.fx.settle', payload: { date: '2026-04-02', fromAccountId: 'big-usd', toAccountId: 'big-cny', amount: 100, localAmount: 710, ref: 'S-BIG' } }, ctx);
    expect(bigSettled.result.id).toBeTruthy();
    const bigReversed = applyMistCommand(bigSettled.state, { type: 'finance.fx.reverse', payload: { id: bigSettled.result.id as string, reason: '大额账户正常冲回' } }, ctx);
    expect(bigReversed.state.fxRecords!.find(r => r.id === bigSettled.result.id)!.reversed).toBeTruthy();
  });

  it('R3: allows negative payment reversal vouchers when computing bank balance for FX settle and reverse', () => {
    const ctx = context();
    let state = createMistState(ctx, 'empty');
    const run = (command: MistCommand) => {
      const res = applyMistCommand(state, command, ctx);
      state = res.state;
      return res.result as Record<string, any>;
    };
    const usd = run({ type: 'finance.account.save', payload: { name: 'USD户', bankName: '测试行', accountNo: 'USD-2001', currency: 'USD', openingDate: '2026-01-01', openingBalance: 500 } }).id as string;
    const cny = run({ type: 'finance.account.save', payload: { name: 'CNY户', bankName: '测试行', accountNo: 'CNY-2001', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0 } }).id as string;

    // USD 账户发生付款 400 + 冲回（产生 -400 的 reversalOf 负额凭证），余额恢复 500
    const usdPayId = run({ type: 'finance.payment.save', payload: { date: '2026-04-01', payee: '供应商A', amount: 400, currency: 'USD', ref: 'PAY-USD-1', accountId: usd } }).id as string;
    run({ type: 'finance.payment.reverse', payload: { paymentId: usdPayId, reason: '重复付款冲回' } });
    expect(state.payments.some(p => p.accountId === usd && p.amount === -400)).toBe(true);

    // 结汇 500 USD -> 3550 CNY（若误拦负额凭证会抛 DATA_INVALID 或余额仅 100）
    const settleId = run({ type: 'finance.fx.settle', payload: { date: '2026-04-02', fromAccountId: usd, toAccountId: cny, amount: 500, localAmount: 3550, ref: 'S-REV-OK' } }).id as string;
    expect(settleId).toBeTruthy();

    // CNY 账户发生付款 3000 + 冲回（产生 -3000 的 reversalOf 负额凭证），余额恢复 3550
    const cnyPayId = run({ type: 'finance.payment.save', payload: { date: '2026-04-02', payee: '供应商B', amount: 3000, currency: 'CNY', ref: 'PAY-CNY-1', accountId: cny } }).id as string;
    run({ type: 'finance.payment.reverse', payload: { paymentId: cnyPayId, reason: '退票冲回' } });
    expect(state.payments.some(p => p.accountId === cny && p.amount === -3000)).toBe(true);

    // 冲回结汇需 CNY 余额 >= 3550，正常通过且不误报 DATA_INVALID
    run({ type: 'finance.fx.reverse', payload: { id: settleId, reason: '核对后冲回结汇' } });
    expect(state.fxRecords!.find(r => r.id === settleId)!.reversed).toBeTruthy();
  });
});
