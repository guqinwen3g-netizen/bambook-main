import {describe,it,expect} from 'vitest';
import {applyMistCommand,createMistState,mistCommandPermission,type MistContext,type MistCommand,type MistState} from './mistWorkspace';
import {applyLcCommand,lcAlerts,lcAvailableMinor,lcCeilingMinor,lcDrawnMinor,lcLinkedReceiptIds,lcReceiptLinkedTo,lcStatus,readLetterOfCredits,lcPresentationDeadline,lcAutoDiscrepancies,type LcCommand} from './mistLetterOfCredit';
import {MistCommandError} from './mistWorkspacePure';

function fixture(){
  let id=0;const ctx={id:()=>`lc-${++id}`,now:'2026-10-18T02:00:00Z',actorId:'docs',actorName:'单证 林'} as MistContext;
  let state=createMistState(ctx,'demo');
  for(const o of state.orders)if(o.id==='SO-G-2026-017'||o.id==='SO-G-2026-009')(o as unknown as {governance:{contract:{paymentMethod:string}}}).governance.contract.paymentMethod='LC';
  const run=(command:MistCommand)=>{const result=applyMistCommand(state,command,ctx);state=result.state;return result.result as {id:string;presentationId?:string};};
  return {run,get state(){return state as MistState;},get lc(){return readLetterOfCredits(state)[0];},shipmentId:state.fulfillment!.shipments[0].id};
}
const input=(patch:Record<string,unknown>={})=>({lcNo:'lc26nw0412',orderIds:['SO-G-2026-017'],issuingBank:'Nordea Bank Abp, Stockholm',advisingBank:'中国银行上海分行',availableBy:'sight',currency:'usd',amount:'50000',tolerancePct:'5',issueDate:'2026-09-20',latestShipmentDate:'2026-10-25',expiryDate:'2026-11-15',expiryPlace:'中国',presentationDays:'',partialShipment:true,documentsRequired:'商业发票一式三份；全套清洁已装船提单；装箱单',...patch});
const save=(patch:Record<string,unknown>={})=>({type:'lc.save',payload:{input:input(patch)}}) as MistCommand;
const present=(id:string,shipmentId:string,patch:Record<string,unknown>={})=>({type:'lc.present',payload:{id,shipmentId,shipmentDate:'2026-10-14',presentedAt:'2026-10-17',amount:'30000',documents:'发票、提单、装箱单',...patch}}) as MistCommand;

describe('信用证台账',()=>{
  it.each(['preparing','ready'] as const)('拒绝用尚未实际出运的 %s 批次登记交单',state=>{
    const f=fixture(),{id}=f.run(save());
    const shipment=f.state.fulfillment.shipments.find(row=>row.id===f.shipmentId)!;
    shipment.state=state;
    delete shipment.departedAt;
    const before=structuredClone(f.state);
    expect(()=>f.run(present(id,shipment.id))).toThrow('尚未实际出运');
    expect(f.state).toEqual(before);
    expect(lcAvailableMinor(f.lc)).toBe(lcAvailableMinor(readLetterOfCredits(before)[0]));
  });
  it.each(['2026-10-18','2026-12-01'])('keeps unresolved bank discrepancies visible at zero available balance on %s',today=>{
    const f=fixture(),{id}=f.run(save({amount:'30000',tolerancePct:'0'}));const {presentationId}=f.run(present(id,f.shipmentId));
    f.run({type:'lc.presentation.result',payload:{id,presentationId,result:'discrepant',date:'2026-10-18',discrepancies:'缺少第三份提单正本'}} as MistCommand);
    const before=structuredClone(f.lc);expect(lcAvailableMinor(f.lc)).toBe(0);
    expect(lcAlerts(f.lc,today)).toEqual(['第 1 次交单有不符点']);expect(f.lc).toEqual(before);
    f.run({type:'lc.presentation.result',payload:{id,presentationId,result:'honoured',date:'2026-10-18',honouredAmount:'30000'}} as MistCommand);
    expect(lcAlerts(f.lc,today)).toEqual([]);
  });
  it('登记来证：订单须为信用证付款、同一客户、同一币种；日期顺序；同开证行信用证号不得重复',()=>{
    const f=fixture();
    expect(()=>f.run(save({orderIds:['SO-G-2026-018']}))).toThrow('不是信用证');
    expect(()=>f.run(save({orderIds:[]}))).toThrow('请选择');
    expect(()=>f.run(save({currency:'EUR'}))).toThrow('币种');
    expect(()=>f.run(save({expiryDate:'2026-10-20'}))).toThrow('开证日 ≤ 最晚装运日 ≤ 有效期');
    expect(()=>f.run(save({issueDate:'2026-10-19'}))).toThrow('不能晚于今天');
    expect(()=>f.run(save({tolerancePct:'12'}))).toThrow('0–10');
    expect(()=>f.run(save({availableBy:'usance'}))).toThrow('远期天数');
    expect(()=>f.run(save({amount:'0'}))).toThrow('大于零');
    const {id}=f.run(save());
    expect(f.lc).toMatchObject({id,code:'LC-2026-0002',lcNo:'LC26NW0412',customerId:'customer-1',currency:'USD',amount:50000,tolerancePct:5,presentationDays:21,partialShipment:true,transhipment:false});
    expect(lcAvailableMinor(f.lc)).toBe(5250000);
    expect(lcStatus(f.lc,'2026-10-18')).toBe('active');
    expect(lcAlerts(f.lc,'2026-10-18')).toEqual(['距最晚装运日 7 天']);
    expect(()=>f.run(save())).toThrow('已登记');
    expect(f.state.events.some(e=>e.entityType==='letterOfCredit'&&e.entityId===id&&e.text.includes('登记信用证 LC26NW0412'))).toBe(true);
    expect(mistCommandPermission(save())).toBe('customs:write');
  });
  it('修改书逐项记录原条款与新条款；无变化或上限低于已交单时拒绝',()=>{
    const f=fixture();const {id}=f.run(save());
    expect(()=>f.run({type:'lc.amend',payload:{id,date:'2026-10-10',changes:{}}} as MistCommand)).toThrow('至少');
    expect(()=>f.run({type:'lc.amend',payload:{id,date:'2026-10-10',changes:{amount:'50000'}}} as MistCommand)).toThrow('相同');
    f.run({type:'lc.amend',payload:{id,date:'2026-10-10',changes:{latestShipmentDate:'2026-11-05',expiryDate:'2026-11-30',partialShipment:false},note:'客户同意展期'}} as MistCommand);
    expect(f.lc.amendments[0]).toMatchObject({no:1,note:'客户同意展期',changes:[{field:'latestShipmentDate',from:'2026-10-25',to:'2026-11-05'},{field:'expiryDate',from:'2026-11-15',to:'2026-11-30'},{field:'partialShipment',from:'允许',to:'不允许'}]});
    expect(f.lc).toMatchObject({latestShipmentDate:'2026-11-05',expiryDate:'2026-11-30',partialShipment:false});
    f.run(present(id,f.shipmentId,{amount:'40000'}));
    expect(()=>f.run({type:'lc.amend',payload:{id,date:'2026-10-18',changes:{amount:'30000'}}} as MistCommand)).toThrow('低于已交单');
  });
  it('交单：不得超过可用余额；自动识别迟装、迟交单、过期与不允许分批；同一出运不得重复交单',()=>{
    const f=fixture();const {id}=f.run(save({latestShipmentDate:'2026-10-12',presentationDays:'2',expiryDate:'2026-10-16'}));
    expect(()=>f.run(present(id,'nope'))).toThrow('出运不存在');
    expect(()=>f.run(present(id,f.shipmentId,{amount:'52500.01'}))).toThrow('可用余额 52,500.00 USD');
    expect(()=>f.run(present(id,f.shipmentId,{presentedAt:'2026-10-13'}))).toThrow('不能早于装运日');
    expect(()=>f.run(present(id,f.shipmentId,{presentedAt:'2026-10-19'}))).toThrow('已发生');
    const r=f.run(present(id,f.shipmentId,{amount:'52500'}));
    const p=f.lc.presentations[0];
    expect(p).toMatchObject({id:r.presentationId,no:1,shipmentCode:'SHP-2610-001',deadline:'2026-10-16',result:'pending'});
    expect(p.autoDiscrepancies).toEqual(['迟装：装运日 2026-10-14 晚于最晚装运日 2026-10-12','信用证过期：交单日 2026-10-17 晚于有效期 2026-10-16']);
    expect(()=>f.run(present(id,f.shipmentId))).toThrow('已在本信用证下交单');
    expect(lcStatus(f.lc,'2026-10-18')).toBe('drawn');
    const g=fixture();const b=g.run(save({partialShipment:false,presentationDays:'2'})).id;
    g.run(present(b,g.shipmentId,{amount:'10000'}));
    expect(g.lc.presentations[0].autoDiscrepancies).toEqual(['迟交单：交单日 2026-10-17 晚于交单期截止 2026-10-16（装运后 2 天）']);
  });
  it('银行审单结果：不符须列明不符点、拒付须写理由、承付不超过交单金额；承付或拒付后定案；拒付释放余额',()=>{
    const f=fixture();const {id}=f.run(save());const {presentationId}=f.run(present(id,f.shipmentId));
    const result=(patch:Record<string,unknown>)=>({type:'lc.presentation.result',payload:{id,presentationId,date:'2026-10-18',...patch}}) as MistCommand;
    expect(()=>f.run(result({result:'discrepant'}))).toThrow('不符点');
    expect(()=>f.run(result({result:'refused'}))).toThrow('拒付理由');
    expect(()=>f.run(result({result:'honoured',honouredAmount:'30000.01'}))).toThrow('不能超过交单金额');
    expect(()=>f.run(result({result:'complying',date:'2026-10-16'}))).toThrow('交单日与今天之间');
    f.run(result({result:'discrepant',discrepancies:'提单未注明运费已付'}));
    expect(lcAlerts(f.lc,'2026-10-18')).toContain('第 1 次交单有不符点');
    expect(()=>f.run({type:'lc.cancel',payload:{id,date:'2026-10-18',reason:'结束'}} as MistCommand)).toThrow('未承付或未拒付');
    f.run(result({result:'honoured',honouredAmount:'29800',note:'扣不符点费 200 USD'}));
    expect(f.lc.presentations[0]).toMatchObject({result:'honoured',honouredAmount:29800,discrepancies:'提单未注明运费已付'});
    expect(f.lc.presentations[0].history.map(h=>h.result)).toEqual(['discrepant','honoured']);
    expect(lcAvailableMinor(f.lc)).toBe(5250000-2980000);
    expect(()=>f.run(result({result:'refused',note:'x'}))).toThrow('不能再改结果');
    const g=fixture();const b=g.run(save()).id;const p2=g.run(present(b,g.shipmentId)).presentationId;
    g.run({type:'lc.presentation.result',payload:{id:b,presentationId:p2,result:'refused',date:'2026-10-18',note:'申请人拒绝接受不符点'}} as MistCommand);
    expect(lcAvailableMinor(g.lc)).toBe(5250000);
    g.run(present(b,g.shipmentId,{amount:'1000'}));
    expect(g.lc.presentations).toHaveLength(2);
  });
  it('原件附件只能追加，不能移除；附件须已上传',()=>{
    const f=fixture();const {id}=f.run(save());const file=f.state.files[0].id;
    expect(()=>f.run({type:'lc.files',payload:{id,fileIds:['nope']}} as MistCommand)).toThrow('附件不存在');
    f.run({type:'lc.files',payload:{id,fileIds:[file]}} as MistCommand);
    expect(f.lc.fileIds).toEqual([file]);
    expect(()=>f.run({type:'lc.files',payload:{id,fileIds:[]}} as MistCommand)).toThrow('只能追加');
    expect(()=>f.run({type:'lc.files',payload:{id,fileIds:[file]}} as MistCommand)).toThrow('没有新增');
  });
  it('注销：须写原因，注销后不能修改或交单',()=>{
    const f=fixture();const {id}=f.run(save());
    expect(()=>f.run({type:'lc.cancel',payload:{id,date:'2026-10-18',reason:''}} as MistCommand)).toThrow('注销原因');
    f.run({type:'lc.cancel',payload:{id,date:'2026-10-18',reason:'客户改为电汇'}} as MistCommand);
    expect(lcStatus(f.lc,'2026-10-18')).toBe('cancelled');
    expect(lcAlerts(f.lc,'2026-10-18')).toEqual([]);
    expect(()=>f.run({type:'lc.amend',payload:{id,date:'2026-10-18',changes:{amount:'1'}}} as MistCommand)).toThrow('已注销');
    expect(()=>f.run(present(id,f.shipmentId))).toThrow('已注销');
    expect(()=>f.run({type:'lc.cancel',payload:{id,date:'2026-10-18',reason:'x'}} as MistCommand)).toThrow('已注销');
  });
});

it('preserves an express presentation period over 21 days while expiry still caps presentation',()=>{
 const f=fixture();f.run(save({presentationDays:30,expiryDate:'2026-11-30'}));expect(f.lc.presentationDays).toBe(30);expect(lcPresentationDeadline(f.lc,'2026-10-14')).toBe('2026-11-13');expect(lcAutoDiscrepancies(f.lc,'2026-10-14','2026-11-08').some(row=>row.startsWith('迟交单'))).toBe(false);
 const shorterExpiry={...f.lc,expiryDate:'2026-11-05'};expect(lcPresentationDeadline(shorterExpiry,'2026-10-14')).toBe('2026-11-05');expect(lcAutoDiscrepancies(shorterExpiry,'2026-10-14','2026-11-08').some(row=>row.startsWith('信用证过期'))).toBe(true);
});
it('accepts an express presentation period from an accepted amendment and keeps the original value in history',()=>{
 const f=fixture();f.run(save());expect(f.lc.presentationDays).toBe(21);f.run({type:'lc.amend',payload:{id:f.lc.id,date:'2026-10-18',changes:{presentationDays:30},note:'银行修改书已由受益人接受'}});expect(f.lc.presentationDays).toBe(30);expect(f.lc.amendments.at(-1)?.changes).toContainEqual({field:'presentationDays',label:'交单期（天）',from:'21',to:'30'});
});
describe('信用证不符点处理与承付到账',()=>{
  it('records the follow-up on a discrepancy and links the honoured proceeds to a receipt',()=>{
    const f=fixture(),{id}=f.run(save());const {presentationId}=f.run(present(id,f.shipmentId));
    expect(()=>f.run({type:'lc.discrepancy.action',payload:{id,presentationId,kind:'waiverRequested',date:'2026-10-18',note:'x'}} as MistCommand)).toThrow('不符点');
    f.run({type:'lc.presentation.result',payload:{id,presentationId,result:'discrepant',date:'2026-10-18',discrepancies:'发票抬头拼写'}} as MistCommand);
    f.run({type:'lc.discrepancy.action',payload:{id,presentationId,kind:'waiverRequested',date:'2026-10-18',note:'已邮件请 Nordvik 接受'}} as MistCommand);
    expect(f.lc.presentations[0].discrepancyAction).toMatchObject({kind:'waiverRequested',note:'已邮件请 Nordvik 接受'});
    f.run({type:'lc.presentation.result',payload:{id,presentationId,result:'honoured',date:'2026-10-18'}} as MistCommand);
    const receipt=f.state.receipts.find(r=>r.id==='BR-2026-1011-07')!;
    expect(mistCommandPermission({type:'lc.receipt.link',payload:{id,presentationId,receiptId:receipt.id}} as MistCommand)).toBe('invoices:reconcile');
    f.run({type:'lc.receipt.link',payload:{id,presentationId,receiptId:receipt.id}} as MistCommand);
    expect(f.lc.presentations[0].receiptIds).toEqual([receipt.id]);
    expect(f.state.events.find(e => e.entityId === id)?.entityType).toBe('letterOfCredit');
  });

  it('enforces UCP 600 guards across lc.save, cross-LC duplicate presentation, discrepancy dates, and lc.receipt.link', () => {
    const f = fixture();
    // 1) lc.save 拒绝未批准/内部/补发订单（在隔离副本上验证，不污染主夹具）
    const saveOn = (extraOrder: any, lcNo: string) => {
      const cloned = structuredClone(f.state);
      cloned.orders.push(extraOrder);
      return applyMistCommand(cloned, save({ lcNo, orderIds: [extraOrder.id] }), { id: () => 'x', now: '2026-10-18T02:00:00Z', actorId: 'docs', actorName: '单证 林' });
    };
    const draftOrder = structuredClone(f.state.orders.find(o => o.id === 'SO-G-2026-017')!);
    draftOrder.id = 'SO-DRAFT'; draftOrder.code = 'SO-DRAFT'; draftOrder.governance = { status: 'draft', contract: { kind: 'external', paymentMethod: 'LC' } } as any;
    const internalOrder = structuredClone(f.state.orders.find(o => o.id === 'SO-G-2026-017')!);
    internalOrder.id = 'SO-INT'; internalOrder.code = 'SO-INT'; internalOrder.governance = { status: 'approved', contract: { kind: 'internal', paymentMethod: 'LC' } } as any;
    const replacementOrder = structuredClone(f.state.orders.find(o => o.id === 'SO-G-2026-017')!);
    replacementOrder.id = 'SO-REP'; replacementOrder.code = 'SO-REP'; (replacementOrder as any).replacementSource = { schemaVersion: 1, claimId: 'cl-1', dispositionId: 'd-1' };
    expect(() => saveOn(draftOrder, 'LC-BAD-1')).toThrow(/尚未批准/);
    expect(() => saveOn(internalOrder, 'LC-BAD-2')).toThrow(/内部订单/);
    expect(() => saveOn(replacementOrder, 'LC-BAD-3')).toThrow(/补发订单/);

    // 2) 跨未注销信用证防同一出运重叠订单重复交单
    const lc1 = f.run(save({ lcNo: 'LC-CROSS-1', amount: '50000' })).id;
    const lc2 = f.run(save({ lcNo: 'LC-CROSS-2', amount: '50000' })).id;
    const { presentationId } = f.run(present(lc1, f.shipmentId));
    expect(() => f.run(present(lc2, f.shipmentId))).toThrow('该出运已在其他信用证下交单，不能重复交单');

    // 3) 不符点处理：日期不能早于通知日；更正重交不得超过交单期截止
    f.run({ type: 'lc.presentation.result', payload: { id: lc1, presentationId, result: 'discrepant', date: '2026-10-18', discrepancies: '发票抬头拼写' } } as MistCommand);
    expect(() => f.run({ type: 'lc.discrepancy.action', payload: { id: lc1, presentationId, kind: 'waiverRequested', date: '2026-10-17', note: '倒填日期' } } as MistCommand)).toThrow(/不符点通知日/);
    // 出运日 2026-10-14 + 21 天 = 2026-11-04 为交单期截止；在 2026-11-06 当天以 2026-11-05 更正重交应命中交单期守卫
    expect(() => applyMistCommand(f.state, { type: 'lc.discrepancy.action', payload: { id: lc1, presentationId, kind: 'corrected', date: '2026-11-05', note: '超交单期重交' } } as MistCommand, { id: () => 'late', now: '2026-11-06T02:00:00Z', actorId: 'docs', actorName: '单证 林' })).toThrow(/交单期/);
    f.run({ type: 'lc.discrepancy.action', payload: { id: lc1, presentationId, kind: 'corrected', date: '2026-10-18', note: '交单期内重交' } } as MistCommand);
    f.run({ type: 'lc.presentation.result', payload: { id: lc1, presentationId, result: 'honoured', date: '2026-10-18' } } as MistCommand);

    // 4) lc.receipt.link 守卫：拒绝他客水单、累计超承付额、退税水单（无 sensitive:tax_base 中性拒绝）、工厂补偿水单
    const otherReceipt = f.state.receipts.find(r => r.id === 'BR-2026-1012-03')!; // Cedar & Crown, 42240 USD
    expect(() => f.run({ type: 'lc.receipt.link', payload: { id: lc1, presentationId, receiptId: otherReceipt.id } } as MistCommand)).toThrow(/不匹配|其他客户|超过/);

    f.state.receipts.push(
      { id: 'r-lc-ok', code: 'BR-LC-1', date: '2026-10-20', payer: 'Northwind Atelier', amount: 25000, remaining: 25000, currency: 'USD', ref: 'LC1', state: 'unmatched' },
      { id: 'r-lc-over', code: 'BR-LC-2', date: '2026-10-20', payer: 'Northwind Atelier', amount: 10000, remaining: 10000, currency: 'USD', ref: 'LC2', state: 'unmatched' },
      { id: 'r-lc-rebate', code: 'BR-LC-REB', date: '2026-10-20', payer: 'Northwind Atelier', amount: 5000, remaining: 0, currency: 'USD', ref: 'REB', state: 'matched' },
      { id: 'r-lc-rec', code: 'BR-LC-REC', date: '2026-10-20', payer: 'Northwind Atelier', amount: 5000, remaining: 0, currency: 'USD', ref: 'REC', state: 'matched' },
    );
    f.state.exportRebate = { rates: [], claims: [{ id: 'rc-x', customsId: 'c1', status: 'received', receipts: [{ id: 'rr-1', receiptId: 'r-lc-rebate', amount: 5000, date: '2026-10-20' }] }] as any };
    f.state.platform.claims.push({
      id: 'cl-lc', orderId: 'SO-G-2026-017', customerId: f.lc.customerId, problem: '质量', state: 'Open', fileIds: [], createdAt: '',
      coordination: { recoveries: [{ id: 'rec-x', settlements: [{ id: 's-x', kind: 'receipt', receiptId: 'r-lc-rec', amount: 5000, date: '2026-10-20' }] }] },
    } as any);
    // 无 sensitive:tax_base 时拒绝退税水单且不暴露"退税"字样
    const noTaxRun = (cmd: MistCommand) => applyMistCommand(f.state, cmd, { id: () => 'x', now: '2026-10-20T02:00:00Z', actorId: 'fin', actorName: '财务', can: () => false });
    expect(() => noTaxRun({ type: 'lc.receipt.link', payload: { id: lc1, presentationId, receiptId: 'r-lc-rebate' } } as MistCommand)).toThrow(/不能关联信用证承付/);
    expect(() => f.run({ type: 'lc.receipt.link', payload: { id: lc1, presentationId, receiptId: 'r-lc-rec' } } as MistCommand)).toThrow(/工厂补偿|不能关联/);
    f.run({ type: 'lc.receipt.link', payload: { id: lc1, presentationId, receiptId: 'r-lc-ok' } } as MistCommand);
    expect(() => f.run({ type: 'lc.receipt.link', payload: { id: lc1, presentationId, receiptId: 'r-lc-over' } } as MistCommand)).toThrow(/超过承付金额/);
  });

  it('rejects linking the same bank receipt across presentations or across letters of credit while keeping helpers pure', () => {
    const f = fixture();
    // 准备第二票已离港出运供第二次交单，以及另一张同客户信用证
    const shp2 = structuredClone(f.state.fulfillment.shipments.find(s => s.id === f.shipmentId)!);
    shp2.id = 'shp-lc-2';
    shp2.code = 'SHP-LC-002';
    f.state.fulfillment.shipments.push(shp2);

    const shp3 = structuredClone(shp2);
    shp3.id = 'shp-lc-3';
    shp3.code = 'SHP-LC-003';
    f.state.fulfillment.shipments.push(shp3);

    const lc1 = f.run(save({ lcNo: 'LC-DUP-1', amount: '50000' })).id;
    const lc2 = f.run(save({ lcNo: 'LC-DUP-2', amount: '50000' })).id;

    const p1 = f.run(present(lc1, f.shipmentId, { amount: '15000' })).presentationId!;
    const p2 = f.run(present(lc1, shp2.id, { amount: '15000' })).presentationId!;
    const p3 = f.run(present(lc2, shp3.id, { amount: '15000' })).presentationId!;

    for (const [id, presentationId] of [[lc1, p1], [lc1, p2], [lc2, p3]] as const) {
      f.run({ type: 'lc.presentation.result', payload: { id, presentationId, result: 'honoured', date: '2026-10-18' } } as MistCommand);
    }

    f.state.receipts.push({
      id: 'r-lc-shared', code: 'BR-LC-SHARED', date: '2026-10-18',
      payer: 'Northwind Atelier', amount: 15000, remaining: 15000, currency: 'USD', ref: 'LC-SHARED', state: 'unmatched',
    });

    f.run({ type: 'lc.receipt.link', payload: { id: lc1, presentationId: p1, receiptId: 'r-lc-shared' } } as MistCommand);
    expect(lcLinkedReceiptIds(f.state).has('r-lc-shared')).toBe(true);
    expect(lcReceiptLinkedTo(f.state, 'r-lc-shared')).toMatchObject({ lc: { id: lc1, lcNo: 'LC-DUP-1' }, presentation: { id: p1, no: 1 } });

    // 同一交单重复关联保持幂等
    f.run({ type: 'lc.receipt.link', payload: { id: lc1, presentationId: p1, receiptId: 'r-lc-shared' } } as MistCommand);

    // 跨本证其他交单关联同一流水必须拒绝
    const beforeSameLc = structuredClone(f.state);
    expect(() => f.run({ type: 'lc.receipt.link', payload: { id: lc1, presentationId: p2, receiptId: 'r-lc-shared' } } as MistCommand)).toThrow(/已关联本信用证第 1 次交单/);
    expect(f.state).toEqual(beforeSameLc);

    // 跨其他信用证关联同一流水必须拒绝且不泄露他单信用证号与交单序号
    const beforeOtherLc = structuredClone(f.state);
    expect(() => f.run({ type: 'lc.receipt.link', payload: { id: lc2, presentationId: p3, receiptId: 'r-lc-shared' } } as MistCommand)).toThrow('该到账已关联其他信用证交单，不能重复关联');
    expect(f.state).toEqual(beforeOtherLc);

    // 注销 LC1 后，已承付记录保留，流水仍不可被 LC2 重复挂账
    f.run({ type: 'lc.cancel', payload: { id: lc1, date: '2026-10-18', reason: '剩余额度作废' } } as MistCommand);
    expect(lcReceiptLinkedTo(f.state, 'r-lc-shared')).toMatchObject({ lc: { id: lc1 }, presentation: { id: p1 } });
    expect(() => f.run({ type: 'lc.receipt.link', payload: { id: lc2, presentationId: p3, receiptId: 'r-lc-shared' } } as MistCommand)).toThrow('该到账已关联其他信用证交单，不能重复关联');
  });

  it('Wave 30 P1-2: enforces bidirectional L/C receipt lock on finance.reconcile and skips conflicting L/C suggestions in finance.acceptSuggestions', () => {
    const f = fixture();
    const lcId = f.run(save({ lcNo: 'LC-BIDIR-1', amount: '50000' })).id;
    const { presentationId } = f.run(present(lcId, f.shipmentId, { amount: '30000' }));
    f.run({ type: 'lc.presentation.result', payload: { id: lcId, presentationId, result: 'honoured', date: '2026-10-18', honouredAmount: '30000' } } as MistCommand);

    const lcOrder = f.state.orders.find(o => o.id === 'SO-G-2026-017')!;
    const otherCust = f.state.customers.find(c => c.id !== lcOrder.customerId)!;
    // 准备同客户非本证 T/T 订单、他客户订单，以及对应三张已确认应收发票和一张同客户非订单期初应收
    f.state.orders.push(
      { ...structuredClone(lcOrder), id: 'SO-NON-LC', code: 'SO-NON-LC', amount: 40000, governance: { status: 'approved', contract: { kind: 'external', paymentMethod: 'TT', depositPercent: 30 } } } as any,
      { ...structuredClone(lcOrder), id: 'SO-OTHER-CUST', code: 'SO-OTHER-CUST', customerId: otherCust.id, customer: otherCust.name, amount: 40000, governance: { status: 'approved', contract: { kind: 'external', paymentMethod: 'TT', depositPercent: 30 } } } as any,
    );
    f.state.invoices.push(
      { id: 'inv-lc-own', code: 'CI-LC-OWN', orderId: lcOrder.id, order: lcOrder.code, customerId: lcOrder.customerId, customer: lcOrder.customer, due: '2026-11-20', issuedAt: '2026-10-15', amount: 30000, open: 30000, currency: 'USD', financeStatus: 'confirmed' },
      { id: 'inv-non-lc', code: 'CI-NON-LC', orderId: 'SO-NON-LC', order: 'SO-NON-LC', customerId: lcOrder.customerId, customer: lcOrder.customer, due: '2026-11-20', issuedAt: '2026-10-15', amount: 20000, open: 20000, currency: 'USD', financeStatus: 'confirmed' },
      { id: 'inv-non-order', code: 'OPEN-OWN', orderId: '', order: '', customerId: lcOrder.customerId, customer: lcOrder.customer, due: '2026-11-20', issuedAt: '2026-10-15', amount: 5000, open: 5000, currency: 'USD', financeStatus: 'confirmed', opening: { originalAmount: 5000, note: '期初', registeredAt: '2026-10-01T00:00:00Z', registeredBy: '财务' } },
      { id: 'inv-other-cust', code: 'CI-OTHER-CUST', orderId: 'SO-OTHER-CUST', order: 'SO-OTHER-CUST', customerId: otherCust.id, customer: otherCust.name, due: '2026-11-20', issuedAt: '2026-10-15', amount: 20000, open: 20000, currency: 'USD', financeStatus: 'confirmed' },
    );
    f.state.receipts.push(
      { id: 'r-lc-bound', code: 'BR-LC-BOUND', date: '2026-10-18', payer: lcOrder.customer, amount: 30000, remaining: 30000, currency: 'USD', ref: 'LC-BOUND', state: 'suggested', suggest: 'inv-non-lc', confidence: 95 },
      { id: 'r-normal-ok', code: 'BR-NORMAL-OK', date: '2026-10-18', payer: otherCust.name, amount: 1000, remaining: 1000, currency: 'USD', ref: 'NORM-OK', state: 'suggested', suggest: 'inv-other-cust', confidence: 95 },
    );
    f.run({ type: 'lc.receipt.link', payload: { id: lcId, presentationId, receiptId: 'r-lc-bound' } } as MistCommand);

    // 1) 禁止凭 payerBasis 跨客户核销他人发票
    const snap1 = structuredClone(f.state);
    expect(() => f.run({ type: 'finance.reconcile', payload: { receiptId: 'r-lc-bound', invoiceId: 'inv-other-cust', amount: 1000, payerBasis: '代付说明' } } as MistCommand)).toThrow('该到账已关联信用证交单，不能核销其他客户应收');
    expect(f.state).toEqual(snap1);

    // 2) 禁止核销同客户非本证订单发票及非订单期初应收侵占承付额度
    expect(() => f.run({ type: 'finance.reconcile', payload: { receiptId: 'r-lc-bound', invoiceId: 'inv-non-lc', amount: 100 } } as MistCommand)).toThrow(/不得侵占信用证承付额度/);
    expect(() => f.run({ type: 'finance.reconcile', payload: { receiptId: 'r-lc-bound', invoiceId: 'inv-non-order', amount: 100 } } as MistCommand)).toThrow(/不得侵占信用证承付额度/);
    // 多票核销中混入非本证侵占行须整笔原子回滚
    expect(() => f.run({ type: 'finance.reconcile', payload: { receiptId: 'r-lc-bound', lines: [{ invoiceId: 'inv-lc-own', amount: 29000 }, { invoiceId: 'inv-non-lc', amount: 1000 }] } } as MistCommand)).toThrow(/不得侵占信用证承付额度/);
    expect(f.state).toEqual(snap1);

    // 3) acceptSuggestions 遇到 L/C 冲突建议自动跳过不抛错中断，同批次正常流水照常核销
    const batch = f.run({ type: 'finance.acceptSuggestions', payload: { receiptIds: ['r-lc-bound', 'r-normal-ok'] } } as MistCommand) as unknown as { applied: number };
    expect(batch.applied).toBe(1);
    expect(f.state.allocations.some(a => a.receiptId === 'r-lc-bound')).toBe(false);
    expect(f.state.allocations.some(a => a.receiptId === 'r-normal-ok' && a.invoiceId === 'inv-other-cust')).toBe(true);

    // 4) 跨客户建议（即便 payer 碰巧匹配他客）在 acceptSuggestions 中亦须静默跳过不核销
    f.state.receipts.push({
      id: 'r-lc-cross-sug', code: 'BR-LC-CROSS', date: '2026-10-18', payer: otherCust.name,
      amount: 10000, remaining: 10000, currency: 'USD', ref: 'LC-CROSS', state: 'suggested', suggest: 'inv-other-cust', confidence: 95,
    });
    const shp2 = structuredClone(f.state.fulfillment.shipments.find(s => s.id === f.shipmentId)!);
    shp2.id = 'shp-bidir-2'; shp2.code = 'SHP-BIDIR-2';
    f.state.fulfillment.shipments.push(shp2);
    const p2 = f.run(present(lcId, shp2.id, { amount: '10000' })).presentationId!;
    f.run({ type: 'lc.presentation.result', payload: { id: lcId, presentationId: p2, result: 'honoured', date: '2026-10-18', honouredAmount: '10000' } } as MistCommand);
    f.state.letterOfCredits!.find(l => l.id === lcId)!.presentations.find(p => p.id === p2)!.receiptIds = ['r-lc-cross-sug'];
    const crossSug = f.run({ type: 'finance.acceptSuggestions', payload: { receiptIds: ['r-lc-cross-sug'] } } as MistCommand) as unknown as { applied: number };
    expect(crossSug.applied).toBe(0);
    expect(f.state.allocations.some(a => a.receiptId === 'r-lc-cross-sug')).toBe(false);

    // 5) 建议指向本证发票时，acceptSuggestions 与手动 finance.reconcile 均正常放行
    f.state.receipts.find(r => r.id === 'r-lc-bound')!.suggest = 'inv-lc-own';
    const lcAccept = f.run({ type: 'finance.acceptSuggestions', payload: { receiptIds: ['r-lc-bound'] } } as MistCommand) as unknown as { applied: number };
    expect(lcAccept.applied).toBe(1);
    expect(f.state.invoices.find(i => i.id === 'inv-lc-own')!.open).toBe(0);
    expect(f.state.receipts.find(r => r.id === 'r-lc-bound')!.remaining).toBe(0);

    // 6) 超承付额的大额收汇（25,000 到账绑定 10,000 承付，15,000 盈余）：允许在 15,000 盈余内核销同客非本证发票，超 1 分拦截
    f.state.receipts.push({
      id: 'r-lc-surplus-rec', code: 'BR-LC-SURP', date: '2026-10-18', payer: lcOrder.customer,
      amount: 25000, remaining: 25000, currency: 'USD', ref: 'LC-SURP', state: 'unmatched',
    });
    f.state.letterOfCredits!.find(l => l.id === lcId)!.presentations.find(p => p.id === p2)!.receiptIds = ['r-lc-surplus-rec'];
    expect(() => f.run({ type: 'finance.reconcile', payload: { receiptId: 'r-lc-surplus-rec', invoiceId: 'inv-non-lc', amount: 15000.01 } } as MistCommand)).toThrow(/不得侵占信用证承付额度/);
    f.run({ type: 'finance.reconcile', payload: { receiptId: 'r-lc-surplus-rec', invoiceId: 'inv-non-lc', amount: 15000 } } as MistCommand);
    expect(f.state.invoices.find(i => i.id === 'inv-non-lc')!.open).toBe(5000);
    expect(f.state.receipts.find(r => r.id === 'r-lc-surplus-rec')!.remaining).toBe(10000);
  });

  it('rejects Object.prototype keys in lc.amend changes (hasOwnProperty guard)', () => {
    const f = fixture();
    const { id } = f.run(save());
    for (const key of ['toString', 'valueOf', 'constructor']) {
      expect(() => f.run({ type: 'lc.amend', payload: { id, date: '2026-10-18', changes: { [key]: 'x' } } } as unknown as MistCommand)).toThrow('修改项目无效');
    }
  });

  it('W82-Fix-A P3-14: lcCeilingMinor uses exact BigInt rounding for large amounts without float overflow', () => {
    // 999,999,999,999.99 * 1.10 = 1,099,999,999,999.989 -> rounds half-up to .99
    expect(lcCeilingMinor({ amount: 999999999999.99, tolerancePct: 10 })).toBe(109999999999999);
    // 999,999,999,999.95 * 1.10 = 1,099,999,999,999.945 -> rounds half-up to .95
    expect(lcCeilingMinor({ amount: 999999999999.95, tolerancePct: 10 })).toBe(109999999999995);
    // 100.01 * 1.05 = 105.0105 -> 105.01; 100.10 * 1.05 = 105.105 -> 105.11
    expect(lcCeilingMinor({ amount: 100.01, tolerancePct: 5 })).toBe(10501);
    expect(lcCeilingMinor({ amount: 100.1, tolerancePct: 5 })).toBe(10511);
    expect(() => lcCeilingMinor({ amount: 100, tolerancePct: Number.MAX_SAFE_INTEGER + 1 })).toThrow('金额容差比例无效');
    expect(() => lcCeilingMinor({ amount: 100, tolerancePct: 1.5 })).toThrow('金额容差比例无效');
    expect(() => lcCeilingMinor({ amount: 100, tolerancePct: -1 })).toThrow('金额容差比例无效');
  });

  it('W85-Fix-B P2-14: lc.save rejects boolean/object/non-integer values for usanceDays, tolerancePct and presentationDays', () => {
    const f = fixture();
    for (const bad of [true, false, [], {}, '1.5', 'abc']) {
      expect(() => f.run(save({ availableBy: 'usance', usanceDays: bad as unknown as number }))).toThrow(/远期天数须为 1–360 的整数/);
      expect(() => f.run(save({ tolerancePct: bad as unknown as number }))).toThrow(/金额容差比例须为 0–10 的整数/);
      expect(() => f.run(save({ presentationDays: bad as unknown as number }))).toThrow(/交单期须为 1–365 的整数/);
    }
  });

  it('W112: rejects invalid command, non-record payload, and malformed input/fileIds/changes without mutating state', () => {
    const f = fixture();
    const ctx = { id: () => 'lc-guard', now: '2026-10-18T02:00:00Z', actorId: 'docs', actorName: '单证 林' } as MistContext;
    const rawState = createMistState(ctx, 'demo');
    delete (rawState as unknown as { letterOfCredits?: unknown }).letterOfCredits;
    const rawBefore = structuredClone(rawState);
    const expectValidation = (state: MistState, cmd: unknown, before: MistState) => {
      try {
        applyLcCommand(state, cmd as LcCommand, ctx);
        throw new Error('expected VALIDATION error');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect(err).not.toBeInstanceOf(TypeError);
        expect((err as MistCommandError).code).toBe('VALIDATION');
      }
      expect(state).toEqual(before);
    };

    for (const cmd of [undefined, null, {}, { type: 123, payload: {} }, { type: 'lc.save', payload: undefined }, { type: 'lc.save', payload: null }, { type: 'lc.save', payload: [] }, { type: 'lc.save', payload: 'bad' }]) {
      expectValidation(rawState, cmd, rawBefore);
    }
    for (const badInput of ['bad', null, [], 123, true]) {
      expectValidation(rawState, { type: 'lc.save', payload: { input: badInput } }, rawBefore);
    }
    for (const badFileIds of ['f1', null, {}, 123, true]) {
      expectValidation(rawState, { type: 'lc.save', payload: { input: input({ fileIds: badFileIds }) } }, rawBefore);
    }

    const { id } = f.run(save());
    const afterSave = structuredClone(f.state);
    for (const badChanges of [[], 'bad', null, 123, true]) {
      expectValidation(f.state, { type: 'lc.amend', payload: { id, date: '2026-10-10', changes: badChanges } }, afterSave);
    }
  });

  it('prefers the active invoice over an earlier voided invoice with the same code when checking receipt.suggest', () => {
    const f = fixture();
    const { id } = f.run(save());
    const presentationId = f.run(present(id, f.shipmentId, { amount: '10000' })).presentationId!;
    f.run({ type: 'lc.presentation.result', payload: { id, presentationId, result: 'honoured', date: '2026-10-18', honouredAmount: '10000' } } as MistCommand);
    const lcOrder = f.state.orders.find(o => o.id === 'SO-G-2026-017')!;
    const otherCust = f.state.customers.find(c => c.id !== lcOrder.customerId)!;

    // 1) Voided invoice for another customer appears first; active reissued invoice for LC customer appears second -> allow.
    f.state.invoices.push(
      { id: 'inv-lc-dup-void-other', code: 'LC-DUP-1', orderId: '', order: '', customer: otherCust.name, customerId: otherCust.id, due: '2026-11-30', amount: 10000, open: 0, currency: 'USD', financeStatus: 'rejected', voidedAt: '2026-10-12T00:00:00Z' },
      { id: 'inv-lc-dup-active-own', code: 'LC-DUP-1', orderId: lcOrder.id, order: lcOrder.code, customer: lcOrder.customer, customerId: lcOrder.customerId, due: '2026-11-30', amount: 10000, open: 10000, currency: 'USD', financeStatus: 'confirmed' },
    );
    f.state.receipts.push({ id: 'r-dup-ok', code: 'BR-DUP-OK', date: '2026-10-18', payer: 'Third Party Payer', amount: 5000, remaining: 5000, currency: 'USD', ref: 'DUP-OK', state: 'suggested', suggest: 'LC-DUP-1' });
    f.run({ type: 'lc.receipt.link', payload: { id, presentationId, receiptId: 'r-dup-ok' } } as MistCommand);
    expect(f.lc.presentations[0].receiptIds).toEqual(['r-dup-ok']);

    // 2) Voided invoice for LC customer appears first; active reissued invoice for another customer appears second -> reject.
    f.state.invoices.push(
      { id: 'inv-lc-dup-void-own', code: 'LC-DUP-2', orderId: lcOrder.id, order: lcOrder.code, customer: lcOrder.customer, customerId: lcOrder.customerId, due: '2026-11-30', amount: 10000, open: 0, currency: 'USD', financeStatus: 'rejected', voidedAt: '2026-10-12T00:00:00Z' },
      { id: 'inv-lc-dup-active-other', code: 'LC-DUP-2', orderId: '', order: '', customer: otherCust.name, customerId: otherCust.id, due: '2026-11-30', amount: 10000, open: 10000, currency: 'USD', financeStatus: 'confirmed' },
    );
    f.state.receipts.push({ id: 'r-dup-bad', code: 'BR-DUP-BAD', date: '2026-10-18', payer: 'Third Party Payer', amount: 5000, remaining: 5000, currency: 'USD', ref: 'DUP-BAD', state: 'suggested', suggest: 'LC-DUP-2' });
    expect(() => f.run({ type: 'lc.receipt.link', payload: { id, presentationId, receiptId: 'r-dup-bad' } } as MistCommand)).toThrow('对应其他客户应收');
  });

  it('W158 P1-1/P1-3/P1-5/P2-6: enforces non-LC budget on lc.receipt.link, hides other customer name, requires trimmed actorId, and sums lcDrawnMinor with BigInt', () => {
    const f = fixture();
    const { id } = f.run(save({ lcNo: 'LC-BUDGET-1', amount: '60000' }));
    const presentationId = f.run(present(id, f.shipmentId, { amount: '50000' })).presentationId!;
    f.run({ type: 'lc.presentation.result', payload: { id, presentationId, result: 'honoured', date: '2026-10-18', honouredAmount: '50000' } } as MistCommand);

    const lcOrder = f.state.orders.find(o => o.id === 'SO-G-2026-017')!;
    const otherCust = f.state.customers.find(c => c.id !== lcOrder.customerId)!;
    f.state.orders.push({ ...structuredClone(lcOrder), id: 'SO-NON-LC-B', code: 'SO-NON-LC-B', amount: 120000, governance: { status: 'approved', contract: { kind: 'external', paymentMethod: 'TT', depositPercent: 30 } } } as any);
    f.state.invoices.push(
      { id: 'inv-lc-b', code: 'CI-LC-B', orderId: lcOrder.id, order: lcOrder.code, customerId: lcOrder.customerId, customer: lcOrder.customer, due: '2026-11-20', issuedAt: '2026-10-15', amount: 50000, open: 49000, currency: 'USD', financeStatus: 'confirmed' },
      { id: 'inv-non-lc-b', code: 'CI-NON-LC-B', orderId: 'SO-NON-LC-B', order: 'SO-NON-LC-B', customerId: lcOrder.customerId, customer: lcOrder.customer, due: '2026-11-20', issuedAt: '2026-10-15', amount: 100000, open: 1000, currency: 'USD', financeStatus: 'confirmed' },
    );

    // 1) P1-1: 到账 100,000 已核销 99,000 到非本证、1,000 到本证，关联承付额 50,000 的交单必须被拒绝（PRECONDITION），且不回写 receiptIds
    f.state.receipts.push({ id: 'r-lc-overused', code: 'BR-LC-OVERUSED', date: '2026-10-18', payer: lcOrder.customer, amount: 100000, remaining: 0, currency: 'USD', ref: 'LC-OVERUSED', state: 'matched' });
    f.state.allocations.push(
      { id: 'al-non-lc', receiptId: 'r-lc-overused', invoiceId: 'inv-non-lc-b', amount: 99000, currency: 'USD', at: '2026-10-18T02:00:00Z' } as any,
      { id: 'al-lc', receiptId: 'r-lc-overused', invoiceId: 'inv-lc-b', amount: 1000, currency: 'USD', at: '2026-10-18T02:00:00Z' } as any,
    );
    const snapOverused = structuredClone(f.state);
    expect(() => f.run({ type: 'lc.receipt.link', payload: { id, presentationId, receiptId: 'r-lc-overused' } } as MistCommand)).toThrow(
      expect.objectContaining({ code: 'PRECONDITION', message: '该到账已用于非本信用证业务，剩余金额不足以覆盖信用证承付额度' }),
    );
    expect(f.state).toEqual(snapOverused);

    // 2) P1-1 边界：到账 100,000 仅占用 50,000 到非本证、1,000 到本证，关联承付额 50,000 的交单允许通过（maxNonLc = 50,000 = totalNonLc）
    f.state.receipts.push({ id: 'r-lc-exact-ok', code: 'BR-LC-EXACT-OK', date: '2026-10-18', payer: lcOrder.customer, amount: 100000, remaining: 49000, currency: 'USD', ref: 'LC-EXACT-OK', state: 'partial' });
    f.state.allocations.push(
      { id: 'al-non-lc-ok', receiptId: 'r-lc-exact-ok', invoiceId: 'inv-non-lc-b', amount: 50000, currency: 'USD', at: '2026-10-18T02:00:00Z' } as any,
      { id: 'al-lc-ok', receiptId: 'r-lc-exact-ok', invoiceId: 'inv-lc-b', amount: 1000, currency: 'USD', at: '2026-10-18T02:00:00Z' } as any,
    );
    f.run({ type: 'lc.receipt.link', payload: { id, presentationId, receiptId: 'r-lc-exact-ok' } } as MistCommand);
    expect(f.lc.presentations[0].receiptIds).toEqual(['r-lc-exact-ok']);

    // 3) P1-3: 他客户付款方报错不得泄露客户名
    f.state.receipts.push({ id: 'r-other-cust-name', code: 'BR-OTHER-CUST', date: '2026-10-18', payer: otherCust.name, amount: 1000, remaining: 1000, currency: 'USD', ref: 'OC', state: 'unmatched' });
    let payerMsg = '';
    try {
      f.run({ type: 'lc.receipt.link', payload: { id, presentationId, receiptId: 'r-other-cust-name' } } as MistCommand);
    } catch (err: any) {
      payerMsg = err.message;
    }
    expect(payerMsg).toBe('该到账付款方属于其他客户，与本信用证客户不一致');
    expect(payerMsg).not.toContain(otherCust.name);

    // 4) P1-5: 缺失或纯空白 actorId 必须以 FORBIDDEN 拦截
    for (const actorId of [undefined, '', '   ']) {
      expect(() => applyMistCommand(f.state, save({ lcNo: 'LC-NO-ACTOR' }), { id: () => 'x', now: '2026-10-18T02:00:00Z', actorId, actorName: '无号' })).toThrow(
        expect.objectContaining({ code: 'FORBIDDEN', message: '需要真实账号' }),
      );
    }

    // 5) P2-6: lcDrawnMinor 使用 BigInt 累加且溢出安全整数范围时抛 VALIDATION
    expect(() => lcDrawnMinor({
      presentations: Array.from({ length: 100 }, (_, i) => ({ id: `p-${i}`, result: 'pending', amount: 999999999999 })) as any,
    })).toThrow('信用证已占用金额超出支持范围');
  });

  it('W158 red-team SHOULD_FIX: allows split-linking two 30k mixed receipts (each 5k non-LC + 25k LC) to 50k honoured in either order, and rejects over-budget second receipt', () => {
    const setupSplit = () => {
      const f = fixture();
      const { id } = f.run(save({ lcNo: 'LC-SPLIT-MIX', amount: '60000' }));
      const presentationId = f.run(present(id, f.shipmentId, { amount: '50000' })).presentationId!;
      f.run({ type: 'lc.presentation.result', payload: { id, presentationId, result: 'honoured', date: '2026-10-18', honouredAmount: '50000' } } as MistCommand);
      const lcOrder = f.state.orders.find(o => o.id === 'SO-G-2026-017')!;
      f.state.orders.push({ ...structuredClone(lcOrder), id: 'SO-NON-LC-S', code: 'SO-NON-LC-S', amount: 120000, governance: { status: 'approved', contract: { kind: 'external', paymentMethod: 'TT', depositPercent: 30 } } } as any);
      f.state.invoices.push(
        { id: 'inv-lc-s', code: 'CI-LC-S', orderId: lcOrder.id, order: lcOrder.code, customerId: lcOrder.customerId, customer: lcOrder.customer, due: '2026-11-20', issuedAt: '2026-10-15', amount: 60000, open: 10000, currency: 'USD', financeStatus: 'confirmed' },
        { id: 'inv-non-lc-s', code: 'CI-NON-LC-S', orderId: 'SO-NON-LC-S', order: 'SO-NON-LC-S', customerId: lcOrder.customerId, customer: lcOrder.customer, due: '2026-11-20', issuedAt: '2026-10-15', amount: 60000, open: 44000, currency: 'USD', financeStatus: 'confirmed' },
      );
      f.state.receipts.push(
        { id: 'r-mix-a', code: 'BR-MIX-A', date: '2026-10-18', payer: lcOrder.customer, amount: 30000, remaining: 0, currency: 'USD', ref: 'MIX-A', state: 'matched' },
        { id: 'r-mix-b', code: 'BR-MIX-B', date: '2026-10-18', payer: lcOrder.customer, amount: 30000, remaining: 0, currency: 'USD', ref: 'MIX-B', state: 'matched' },
        { id: 'r-mix-c', code: 'BR-MIX-C', date: '2026-10-18', payer: lcOrder.customer, amount: 30000, remaining: 0, currency: 'USD', ref: 'MIX-C', state: 'matched' },
      );
      f.state.allocations.push(
        { id: 'al-a-non', receiptId: 'r-mix-a', invoiceId: 'inv-non-lc-s', amount: 5000, currency: 'USD', at: '2026-10-18T02:00:00Z' } as any,
        { id: 'al-a-lc', receiptId: 'r-mix-a', invoiceId: 'inv-lc-s', amount: 25000, currency: 'USD', at: '2026-10-18T02:00:00Z' } as any,
        { id: 'al-b-non', receiptId: 'r-mix-b', invoiceId: 'inv-non-lc-s', amount: 5000, currency: 'USD', at: '2026-10-18T02:00:00Z' } as any,
        { id: 'al-b-lc', receiptId: 'r-mix-b', invoiceId: 'inv-lc-s', amount: 25000, currency: 'USD', at: '2026-10-18T02:00:00Z' } as any,
        { id: 'al-c-non', receiptId: 'r-mix-c', invoiceId: 'inv-non-lc-s', amount: 6000, currency: 'USD', at: '2026-10-18T02:00:00Z' } as any,
        { id: 'al-c-lc', receiptId: 'r-mix-c', invoiceId: 'inv-lc-s', amount: 24000, currency: 'USD', at: '2026-10-18T02:00:00Z' } as any,
      );
      return { f, id, presentationId };
    };

    // 顺序 A -> B 均成功（totalLinked=60k, maxNonLc=10k, totalNonLc=10k）
    const ab = setupSplit();
    ab.f.run({ type: 'lc.receipt.link', payload: { id: ab.id, presentationId: ab.presentationId, receiptId: 'r-mix-a' } } as MistCommand);
    ab.f.run({ type: 'lc.receipt.link', payload: { id: ab.id, presentationId: ab.presentationId, receiptId: 'r-mix-b' } } as MistCommand);
    expect(ab.f.lc.presentations[0].receiptIds).toEqual(['r-mix-a', 'r-mix-b']);

    // 顺序 B -> A 均成功
    const ba = setupSplit();
    ba.f.run({ type: 'lc.receipt.link', payload: { id: ba.id, presentationId: ba.presentationId, receiptId: 'r-mix-b' } } as MistCommand);
    ba.f.run({ type: 'lc.receipt.link', payload: { id: ba.id, presentationId: ba.presentationId, receiptId: 'r-mix-a' } } as MistCommand);
    expect(ba.f.lc.presentations[0].receiptIds).toEqual(['r-mix-b', 'r-mix-a']);

    // A (5k non-LC) + C (6k non-LC) => totalLinked=60k >= 50k, totalNonLc=11k > maxNonLc=10k => 立即阻断
    const ac = setupSplit();
    ac.f.run({ type: 'lc.receipt.link', payload: { id: ac.id, presentationId: ac.presentationId, receiptId: 'r-mix-a' } } as MistCommand);
    const beforeReject = structuredClone(ac.f.state);
    expect(() => ac.f.run({ type: 'lc.receipt.link', payload: { id: ac.id, presentationId: ac.presentationId, receiptId: 'r-mix-c' } } as MistCommand)).toThrow(
      expect.objectContaining({ code: 'PRECONDITION', message: '该到账已用于非本信用证业务，剩余金额不足以覆盖信用证承付额度' }),
    );
    expect(ac.f.state).toEqual(beforeReject);
  });

  it('W169: compares receipt/lc currency case-insensitively and enforces honouredAmount cap with BigInt', () => {
    const f = fixture();
    const { id } = f.run(save({ lcNo: 'LC-W169-1', amount: '10000' }));
    const presentationId = f.run(present(id, f.shipmentId, { amount: '10000' })).presentationId!;
    f.run({ type: 'lc.presentation.result', payload: { id, presentationId, result: 'honoured', date: '2026-10-18', honouredAmount: '10000' } } as MistCommand);
    const lcOrder = f.state.orders.find(o => o.id === 'SO-G-2026-017')!;
    f.state.receipts.push(
      { id: 'r-lower-cur', code: 'BR-LC-LOWER', date: '2026-10-18', payer: lcOrder.customer, amount: 6000, remaining: 6000, currency: 'usd', ref: 'LC-LOW', state: 'unmatched' },
      { id: 'r-over-cap', code: 'BR-LC-OVER', date: '2026-10-18', payer: lcOrder.customer, amount: 4000.01, remaining: 4000.01, currency: 'USD', ref: 'LC-OVER', state: 'unmatched' },
    );
    f.run({ type: 'lc.receipt.link', payload: { id, presentationId, receiptId: 'r-lower-cur' } } as MistCommand);
    expect(f.lc.presentations[0].receiptIds).toEqual(['r-lower-cur']);
    expect(() => f.run({ type: 'lc.receipt.link', payload: { id, presentationId, receiptId: 'r-over-cap' } } as MistCommand)).toThrow('关联到账累计金额超过承付金额');
  });
});
