import {describe,expect,it} from 'vitest';
import {applyMistCommand,getMistReviewTasks,type MistCommand} from './mistWorkspace';
import {assertProductionTransition} from './mistFulfillment';
import { MistCommandError } from './mistWorkspacePure';
import {currentQcDisposition,openQcChargebacks,applyQcDispositionCommand,type QcDispositionCommand} from './mistQcDisposition';
import {fixture} from '../mist/__tests__/professionalFulfillment';

/** Production QC fails, then the order owner chooses rework, a customer-approved concession or a factory chargeback. */
function failed(){
 const f=fixture(),{productionId,purchaseId}=f.released();f.receiveAndComplete(productionId,purchaseId);
 const taskId=f.productionTask(productionId);f.report(taskId,'reject');
 f.state.files.push({id:'buyer-ok',name:'buyer-concession.pdf',mimeType:'application/pdf',size:1,storageKey:'t/buyer',createdAt:f.context.now});
 const as=(actorId:string)=>({...f.context,actorId,actorName:actorId==='reviewer'?'主管':actorId});
 const run=(command:MistCommand,actorId='sales')=>{const r=applyMistCommand(f.state,command,as(actorId));Object.assign(f.state,r.state);return r.result;};
 const task=()=>f.state.fulfillment.qcTasks.find(t=>t.id===taskId)!;
 const branch=()=>f.state.productions.find(p=>p.id===productionId)!;
 return{f,run,taskId,task,branch,productionId,purchaseId};
}
describe('production QC NOK disposition',()=>{
 it('schedules a rework on the task and keeps the gate shut until a passing re-inspection',()=>{
  const t=failed();
  t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'rework',note:'门襟跳针，全检返修',factory:'本地验收工厂',due:'2026-10-20'}});
  expect(currentQcDisposition(t.task())).toMatchObject({kind:'rework',factory:'本地验收工厂',due:'2026-10-20',status:'open'});
  expect(t.task().due).toBe('2026-10-20');expect(t.task().state).toBe('blocked');
  expect(()=>assertProductionTransition(t.f.state,t.branch(),'done',100)).toThrow('质量');
  expect(()=>t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'concession',note:'x',scope:'x',customerEvidence:'x',fileIds:['buyer-ok']}})).toThrow('已选择返工');
 });
 it('sends a concession with the customer written acceptance to the order reviewer, and only approval opens the gate',()=>{
  const t=failed();
  expect(()=>t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'concession',note:'色差 4 级',scope:'M 码 4 件色差 4 级',customerEvidence:'买手邮件同意'}})).toThrow('客户书面同意');
  const r=t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'concession',note:'色差 4 级',scope:'M 码 4 件色差 4 级',customerEvidence:'买手 Olivia 邮件同意按 4 级接收',fileIds:['buyer-ok']}}) as {dispositionId:string};
  const review=getMistReviewTasks(t.f.state).find(x=>x.kind==='qcConcession')!;
  expect(review).toMatchObject({status:'pending',reviewerIds:['reviewer'],requesterId:'sales',entityId:r.dispositionId});
  expect(()=>assertProductionTransition(t.f.state,t.branch(),'done',100)).toThrow('质量');
  expect(()=>t.run({type:'fulfillment.qc.concession.decide',payload:{id:r.dispositionId,decision:'approved',note:'自批'}})).toThrow('审批名单');
  t.run({type:'fulfillment.qc.concession.decide',payload:{id:r.dispositionId,decision:'approved',note:'客户已书面接受，同意放行'}},'reviewer');
  expect(t.task().state).toBe('reported');
  expect(()=>assertProductionTransition(t.f.state,t.branch(),'done',100)).not.toThrow();
  expect(getMistReviewTasks(t.f.state).find(x=>x.kind==='qcConcession')!.status).toBe('approved');
 });
 it('keeps the gate shut after a rejected concession and lets the owner choose again',()=>{
  const t=failed();
  const r=t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'concession',note:'x',scope:'全部',customerEvidence:'邮件',fileIds:['buyer-ok']}}) as {dispositionId:string};
  t.run({type:'fulfillment.qc.concession.decide',payload:{id:r.dispositionId,decision:'rejected',note:'缺陷超出可接受范围'}},'reviewer');
  expect(t.task().state).toBe('blocked');
  t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'rework',note:'改为返工',due:'2026-10-21'}});
  expect(currentQcDisposition(t.task())!.kind).toBe('rework');
 });
 it('records a factory chargeback that the next settlement carries as a dispute line',()=>{
  const t=failed();
  expect(()=>t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'chargeback',note:'返修费由工厂承担',amount:0}})).toThrow('大于零');
  t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'chargeback',note:'返修费由工厂承担',amount:12.5}});
  expect(openQcChargebacks(t.f.state,t.purchaseId)).toHaveLength(1);
  const receipt=t.f.state.fulfillment.receipts.find(r=>r.purchaseId===t.purchaseId)!;
  t.run({type:'payable.settlement.submit',payload:{purchaseId:t.purchaseId,receiptIds:[receipt.id]}});
  const st=t.f.state.payables!.settlements.at(-1)!;
  expect(st.disputes).toEqual([expect.objectContaining({description:'QC 扣款：返修费由工厂承担',amount:12.5})]);
  expect(openQcChargebacks(t.f.state,t.purchaseId)).toHaveLength(0);
 });
 it.each(['rework','concession'] as const)('adds a financial chargeback without replacing the current %s decision',kind=>{
  const t=failed();
  t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind,note:'准确缺陷的质量处置',...(kind==='rework'?{factory:'本地验收工厂',due:'2026-10-20'}:{scope:'M码4件',customerEvidence:'客户书面同意',fileIds:['buyer-ok']})}});
  const physical=structuredClone(currentQcDisposition(t.task())!);
  t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'chargeback',note:'同批工厂质量折让',amount:12.5}});
  expect(currentQcDisposition(t.task())).toEqual(physical);expect(openQcChargebacks(t.f.state,t.purchaseId)).toHaveLength(1);expect(t.task().state).toBe('blocked');
  expect(()=>assertProductionTransition(t.f.state,t.branch(),'done',100)).toThrow('质量');
  if(kind==='concession'){
   expect(getMistReviewTasks(t.f.state).find(x=>x.entityId===physical.id)).toMatchObject({status:'pending'});
   t.run({type:'fulfillment.qc.concession.decide',payload:{id:physical.id,decision:'approved',note:'按准确客户范围同意'}},'reviewer');
   expect(()=>assertProductionTransition(t.f.state,t.branch(),'done',100)).not.toThrow();
  }
 });
 it.each(['rework','concession'] as const)('allows %s after a chargeback without treating money as a quality release',kind=>{
  const t=failed();t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'chargeback',note:'先明确工厂费用',amount:12.5}});
  expect(()=>assertProductionTransition(t.f.state,t.branch(),'done',100)).toThrow('质量');
  t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind,note:'质量仍需独立处理',...(kind==='rework'?{due:'2026-10-20'}:{scope:'M码4件',customerEvidence:'客户书面同意',fileIds:['buyer-ok']})}});
  const physical=structuredClone(currentQcDisposition(t.task())!);expect(physical.kind).toBe(kind);expect(openQcChargebacks(t.f.state,t.purchaseId)).toHaveLength(1);
  expect(()=>t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'rework',note:'不得另选',due:'2026-10-20'}})).toThrow('已选择');
  t.f.report(t.taskId,'reject');expect(currentQcDisposition(t.task())).toBeUndefined();expect(openQcChargebacks(t.f.state,t.purchaseId)).toHaveLength(1);
  if(kind==='concession')expect(()=>t.run({type:'fulfillment.qc.concession.decide',payload:{id:physical.id,decision:'approved',note:'旧报告不得批准'}},'reviewer')).toThrow('新的QC报告');
 });
 it('keeps an approved concession effective when its chargeback is recorded later and carries only the money into settlement',()=>{
  const t=failed();const r=t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'concession',note:'外观范围接受',scope:'M码4件',customerEvidence:'客户书面同意',fileIds:['buyer-ok']}}) as {dispositionId:string};
  t.run({type:'fulfillment.qc.concession.decide',payload:{id:r.dispositionId,decision:'approved',note:'同意'}},'reviewer');const continued=structuredClone(t.task().businessContinued),report=structuredClone(t.f.state.fulfillment.qcReports.at(-1));
  t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'chargeback',note:'供方另承担费用',amount:12.5}});
  expect(currentQcDisposition(t.task())).toMatchObject({id:r.dispositionId,status:'approved'});expect(t.task().businessContinued).toEqual(continued);expect(t.f.state.fulfillment.qcReports.at(-1)).toEqual(report);
  expect(()=>assertProductionTransition(t.f.state,t.branch(),'done',100)).not.toThrow();
  const receipt=t.f.state.fulfillment.receipts.find(x=>x.purchaseId===t.purchaseId)!;t.run({type:'payable.settlement.submit',payload:{purchaseId:t.purchaseId,receiptIds:[receipt.id]}});
  expect(t.f.state.payables!.settlements.at(-1)!.disputes).toEqual([expect.objectContaining({amount:12.5,description:'QC 扣款：供方另承担费用'})]);expect(openQcChargebacks(t.f.state,t.purchaseId)).toHaveLength(0);
 });
 it('only the order owner disposes, and only a failed production task',()=>{
  const t=failed();
  expect(()=>t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'rework',note:'x',due:'2026-10-20'}},'qc-user')).toThrow('订单负责人');
  const f=fixture(),{productionId,purchaseId}=f.released();f.receiveAndComplete(productionId,purchaseId);const passed=f.productionTask(productionId);f.report(passed,'pass');
  expect(()=>applyMistCommand(f.state,{type:'fulfillment.qc.dispose',payload:{id:passed,kind:'rework',note:'x',due:'2026-10-20'}},f.context)).toThrow('没有待处置');
 });
});
import {agentCommandRisk} from './mistAgentProposals';
it('treats NOK disposition and its approval as high-risk Agent commands',()=>{
 expect(agentCommandRisk('fulfillment.qc.dispose')).toBe('high');
 expect(agentCommandRisk('fulfillment.qc.concession.decide')).toBe('high');
});

describe('NOK rework and repeated inspection scenarios',()=>{
 it('requires explicit business recovery after a passing recheck and a fresh disposition after another failure',()=>{
  const t=failed();
  const rework=()=>t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'rework',note:'返修后复验',due:'2026-10-20'}});
  rework();const first=currentQcDisposition(t.task())!;
  expect(()=>t.run({type:'fulfillment.qc.continue',payload:{id:t.taskId,note:'尚未复验'}})).toThrow('待业务恢复');
  t.f.report(t.taskId,'reject');
  expect(currentQcDisposition(t.task())).toBeUndefined();rework();
  expect(t.task().dispositions).toHaveLength(2);
  expect(t.task().dispositions![0]).toEqual(first);
  t.f.report(t.taskId,'pass');
  expect(()=>assertProductionTransition(t.f.state,t.branch(),'done',100)).toThrow('质量问题暂停');
  t.run({type:'fulfillment.qc.continue',payload:{id:t.taskId,note:'整改复验通过，业务确认'}});
  expect(()=>assertProductionTransition(t.f.state,t.branch(),'done',100)).not.toThrow();
  t.f.report(t.taskId,'reject');
  expect(t.task().businessContinued).toBeUndefined();
  expect(()=>assertProductionTransition(t.f.state,t.branch(),'done',100)).toThrow('质量问题暂停');
  rework();expect(t.task().dispositions).toHaveLength(3);
 });
 it('refuses concession approval after the source order has been cancelled or voided',()=>{
  const t=failed();
  const r=t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'concession',note:'色差',scope:'M 码',customerEvidence:'邮件',fileIds:['buyer-ok']}}) as {dispositionId:string};
  t.f.state.orders[0].governance!.status='cancelled';
  const before=structuredClone(t.f.state);
  expect(()=>t.run({type:'fulfillment.qc.concession.decide',payload:{id:r.dispositionId,decision:'approved',note:'批准'}},'reviewer')).toThrow('已取消');
  expect(t.f.state).toEqual(before);
 });
 it('omits empty concession scope and customer evidence rows from review details',()=>{
  const t=failed();
  const r=t.run({type:'fulfillment.qc.dispose',payload:{id:t.taskId,kind:'concession',note:'色差',scope:'M 码',customerEvidence:'邮件',fileIds:['buyer-ok']}}) as {dispositionId:string};
  const present=getMistReviewTasks(t.f.state).find(x=>x.entityId===r.dispositionId)!.details;
  expect(present.map(d=>d.label)).toEqual(['工厂','让步范围','客户书面同意','处置说明']);
  const d=t.task().dispositions!.find(x=>x.id===r.dispositionId)!;
  d.scope='   ';
  d.customerEvidence='';
  const omitted=getMistReviewTasks(t.f.state).find(x=>x.entityId===r.dispositionId)!.details;
  expect(omitted.map(x=>x.label)).toEqual(['工厂','处置说明']);
  d.scope='  M 码  ';
  d.customerEvidence='  邮件确认  ';
  const trimmed=getMistReviewTasks(t.f.state).find(x=>x.entityId===r.dispositionId)!.details;
  expect(trimmed.find(x=>x.label==='让步范围')?.value).toBe('M 码');
  expect(trimmed.find(x=>x.label==='客户书面同意')?.value).toBe('邮件确认');
 });
});

describe('qc disposition payload guards (W111)', () => {
  it('rejects non-record payloads with MistCommandError VALIDATION without mutating state', () => {
    const f = fixture();
    const before = structuredClone(f.state);
    for (const type of ['fulfillment.qc.concession.decide', 'fulfillment.qc.dispose'] as const) {
      for (const payload of [undefined, null, [], 'bad']) {
        try {
          applyQcDispositionCommand(f.state, { type, payload } as unknown as QcDispositionCommand, f.context);
          throw new Error('expected VALIDATION error');
        } catch (err) {
          expect(err).toBeInstanceOf(MistCommandError);
          expect(err).not.toBeInstanceOf(TypeError);
          expect((err as MistCommandError).code).toBe('VALIDATION');
        }
        expect(f.state).toEqual(before);
      }
    }
  });

  it('Wave 167: caps single chargeback amount at the purchase contract amount without blocking multiple smaller deductions', () => {
    const t = failed();
    const purchase = t.f.state.fulfillment.purchases.find(p => p.id === t.purchaseId)!;
    const contractAmount = Math.round(purchase.quantity * purchase.price * 100) / 100;
    const before = structuredClone(t.f.state);
    expect(() => t.run({
      type: 'fulfillment.qc.dispose',
      payload: { id: t.taskId, kind: 'chargeback', note: '超额扣款', amount: contractAmount + 0.01 },
    })).toThrow('不能超过采购合同');
    expect(t.f.state).toEqual(before);
    // Multiple smaller chargebacks on the same purchase remain allowed up to contractAmount,
    // while cumulative chargebacks exceeding contractAmount are rejected (Wave Z2-12).
    t.run({ type: 'fulfillment.qc.dispose', payload: { id: t.taskId, kind: 'chargeback', note: '第一笔扣款', amount: 8 } });
    t.run({ type: 'fulfillment.qc.dispose', payload: { id: t.taskId, kind: 'chargeback', note: '第二笔扣款', amount: 10 } });
    expect(openQcChargebacks(t.f.state, t.purchaseId)).toHaveLength(2);
    expect(() => t.run({
      type: 'fulfillment.qc.dispose',
      payload: { id: t.taskId, kind: 'chargeback', note: '超额累计扣款', amount: 3 },
    })).toThrow('累计质量扣款');
  });
});
