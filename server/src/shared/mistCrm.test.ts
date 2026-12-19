import {describe,it,expect} from 'vitest';
import {applyMistCommand,createMistState,mistCommandPermission,type MistContext,type MistCommand} from './mistWorkspace';

function fixture(){
  let id=0;const ctx={id:()=>`crm-${++id}`,now:'2026-10-14T02:00:00Z',actorId:'sales',actorName:'顾言'} as MistContext;
  let state=createMistState(ctx,'demo');
  const run=(command:MistCommand)=>{const result=applyMistCommand(state,command,ctx);state=result.state;return result.result as {id:string};};
  const customer=state.customers[0],order=state.orders.find(o=>o.customerId===customer.id)!,other=state.orders.find(o=>o.customerId!==customer.id);
  return {run,customer,order,other,get state(){return state;}};
}
const opp=(customerId:string,patch={})=>({customerId,title:'春夏大衣补单',domain:'garment' as const,amount:'48000.00',currency:'usd',expectedDate:'2026-12-01',ownerId:'sales',note:'',devIds:[],quotationIds:[],orderIds:[],...patch});

describe('客户关系：跟进与商机',()=>{
  it('空白公司为空切片，命令需要关系写权限',()=>{
    expect(createMistState({id:()=>'x',now:'2026-10-14T02:00:00Z',actorName:'a'} as MistContext,'empty').crm).toEqual({followUps:[],opportunities:[]});
    expect(mistCommandPermission({type:'crm.opportunity.stage',payload:{id:'x',stage:'won',note:''}})).toBe('relations:write');
  });
  it('跟进须为已发生时间；下次跟进日生成待办；关联对象须属于同一客户',()=>{
    const f=fixture();
    expect(()=>f.run({type:'crm.followUp.save',payload:{customerId:f.customer.id,method:'call',content:'确认交期',at:'2026-10-15T08:00:00Z',nextDate:'',link:null}})).toThrow('已发生');
    if(f.other)expect(()=>f.run({type:'crm.followUp.save',payload:{customerId:f.customer.id,method:'call',content:'确认交期',at:'2026-10-14T01:00:00Z',nextDate:'',link:{kind:'order',id:f.other.id}}})).toThrow('不属于该客户');
    f.run({type:'crm.followUp.save',payload:{customerId:f.customer.id,method:'meeting',content:'确认交期与 PI',at:'2026-10-14T01:00:00Z',nextDate:'2026-10-20',link:{kind:'order',id:f.order.id}}});
    const row=f.state.crm.followUps[0];
    expect(row).toMatchObject({method:'meeting',nextDate:'2026-10-20',actor:'顾言'});
    expect(f.state.tasks.find(t=>t.id===row.nextTaskId)).toMatchObject({kind:'crm-follow-up',due:'2026-10-20'});
  });
  it('跟进时间拦截无效日历日与过早年份，放行合法日期与 ISO 时间',()=>{
    const f=fixture(),before=f.state.crm.followUps.length;
    for(const badAt of ['2026-02-31','2026-02-31T10:00:00Z','1999-12-31T00:00:00Z','0001-01-01','2026-02-29T00:00:00Z','not-a-date']){
      expect(()=>f.run({type:'crm.followUp.save',payload:{customerId:f.customer.id,method:'call',content:'日期边界校验',at:badAt,nextDate:'',link:null}}),badAt).toThrow('跟进时间格式无效');
    }
    expect(()=>f.run({type:'crm.followUp.save',payload:{customerId:f.customer.id,method:'call',content:'空时间',at:'',nextDate:'',link:null}})).toThrow('请填写跟进时间');
    f.run({type:'crm.followUp.save',payload:{customerId:f.customer.id,method:'call',content:'纯日期合法',at:'2026-10-14',nextDate:'',link:null}});
    f.run({type:'crm.followUp.save',payload:{customerId:f.customer.id,method:'call',content:'闰年与下界合法',at:'2000-01-01T00:00:00Z',nextDate:'',link:null}});
    f.run({type:'crm.followUp.save',payload:{customerId:f.customer.id,method:'call',content:'当前 ISO 合法',at:'2026-10-14T02:00:00Z',nextDate:'',link:null}});
    expect(f.state.crm.followUps).toHaveLength(before+3);
  });
  it('商机按原币种保存；下单须关联实际订单；流失须写原因且结束后不可修改',()=>{
    const f=fixture();
    const {id}=f.run({type:'crm.opportunity.save',payload:{input:opp(f.customer.id)}});
    expect(f.state.crm.opportunities[0]).toMatchObject({stage:'intent',currency:'USD',amount:'48000.00'});
    expect(()=>f.run({type:'crm.opportunity.stage',payload:{id,stage:'won',note:''}})).toThrow('关联实际订单');
    expect(()=>f.run({type:'crm.opportunity.stage',payload:{id,stage:'lost',note:''}})).toThrow('流失原因');
    f.run({type:'crm.opportunity.stage',payload:{id,stage:'sampling',note:'寄首样'}});
    f.run({type:'crm.opportunity.save',payload:{id,input:opp(f.customer.id,{orderIds:[f.order.id]})}});
    f.run({type:'crm.opportunity.stage',payload:{id,stage:'won',note:'客户下 PO'}});
    const row=f.state.crm.opportunities[0];
    expect(row.history.map(h=>h.to)).toEqual(['intent','sampling','won']);
    expect(()=>f.run({type:'crm.opportunity.save',payload:{id,input:opp(f.customer.id)}})).toThrow('已结束');
  });
});

describe('mar19/mar20 void follow-up, reopen opportunity',()=>{
  it('voids a follow-up with a reason, keeps the text and closes its next task',()=>{
    const f=fixture();
    f.run({type:'crm.followUp.save',payload:{customerId:f.customer.id,method:'call',content:'写错客户',at:'2026-10-14T01:00:00Z',nextDate:'2026-10-20',link:null}});
    const row=f.state.crm.followUps[0];
    expect(()=>f.run({type:'crm.followUp.void',payload:{id:row.id,reason:''}})).toThrow('作废原因');
    f.run({type:'crm.followUp.void',payload:{id:row.id,reason:'记到了别的客户'}});
    expect(f.state.crm.followUps[0]).toMatchObject({content:'写错客户',voided:{reason:'记到了别的客户'}});
    expect(f.state.tasks.find(t=>t.id===row.nextTaskId)!.done).toBe(true);
  });
  it('reopens a lost opportunity with a reason and keeps the stage history',()=>{
    const f=fixture();const {id}=f.run({type:'crm.opportunity.save',payload:{input:opp(f.customer.id)}});
    expect(()=>f.run({type:'crm.opportunity.reopen',payload:{id,stage:'quoting',note:'x'}})).toThrow('未结束');
    f.run({type:'crm.opportunity.stage',payload:{id,stage:'lost',note:'价格'}});
    f.run({type:'crm.opportunity.reopen',payload:{id,stage:'quoting',note:'客户回头要新报价'}});
    const o=f.state.crm.opportunities.find(x=>x.id===id)!;
    expect(o).toMatchObject({stage:'quoting',lossReason:''});expect(o.history.map(h=>h.to).slice(-2)).toEqual(['lost','quoting']);
  });
  it('blocks winning an opportunity when linked orders are only draft, pending, cancelled or voided', () => {
    const f = fixture();
    const base = structuredClone(f.order);
    const badOrders = [
      { ...base, id: 'o-draft', code: 'SO-D', governance: { ...(base as any).governance, status: 'draft' } },
      { ...base, id: 'o-pending', code: 'SO-P', governance: { ...(base as any).governance, status: 'pending' } },
      { ...base, id: 'o-cancel', code: 'SO-C', state: '已取消', governance: { ...(base as any).governance, status: 'cancelled' } },
      { ...base, id: 'o-void', code: 'SO-V', state: '已作废', governance: { ...(base as any).governance, status: 'void' } },
      { ...base, id: 'o-cancelling', code: 'SO-CP', state: '取消审批中', governance: { ...(base as any).governance, status: 'approved', cancellation: { status: 'pending' } } },
    ] as any[];
    f.state.orders.push(...badOrders);
    const { id } = f.run({ type: 'crm.opportunity.save', payload: { input: opp(f.customer.id, { orderIds: badOrders.map(o => o.id) }) } });
    expect(() => f.run({ type: 'crm.opportunity.stage', payload: { id, stage: 'won', note: '试赢单' } })).toThrow(/已批准/);
    f.run({ type: 'crm.opportunity.save', payload: { id, input: opp(f.customer.id, { orderIds: [f.order.id] }) } });
    f.run({ type: 'crm.opportunity.stage', payload: { id, stage: 'won', note: '正式订单已批' } });
    expect(f.state.crm.opportunities.find(x => x.id === id)!.stage).toBe('won');
  });
});
