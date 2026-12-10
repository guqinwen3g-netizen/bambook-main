import {describe,it,expect} from 'vitest';
import {emailAddresses,emailSendFingerprint,emailSendRecipients} from './mistEmail';
import {applyMistCommand,createMistState,mistCommandPermission,type MistContext,type MistCommand} from './mistWorkspace';

function fixture(seed:'demo'|'empty'='demo'){
  let id=0;const ctx:MistContext={id:()=>`mail-${++id}`,now:'2026-10-14T02:00:00Z',actorId:'sales',actorName:'顾言'} as MistContext;
  let state=createMistState(ctx,seed);
  const run=(command:MistCommand)=>{const result=applyMistCommand(state,command,ctx);state=result.state;return result.result;};
  return {ctx,run,get state(){return state;}};
}

describe('智能邮箱公司切片',()=>{
  it('空白公司没有任何邮箱或邮件，演示公司全部标注示例',()=>{
    expect(fixture('empty').state.email).toEqual({accounts:[],messages:[],drafts:[],sends:[]});
    const f=fixture();
    expect(f.state.email.accounts.length).toBe(2);
    expect(f.state.email.accounts.every(a=>a.example)).toBe(true);
    expect(f.state.email.messages.every(m=>m.example&&m.body.includes('示例'))).toBe(true);
    expect(mistCommandPermission({type:'email.flag',payload:{id:'x',flag:'read',value:true}})).toBe('emails:write');
  });
  it('标记、删除与恢复回到原文件夹',()=>{
    const f=fixture();
    f.run({type:'email.flag',payload:{id:'mail-ex-1',flag:'starred',value:true}});
    f.run({type:'email.move',payload:{id:'mail-ex-5',folder:'trash'}});
    expect(f.state.email.messages.find(m=>m.id==='mail-ex-5')!.folder).toBe('trash');
    f.run({type:'email.move',payload:{id:'mail-ex-5',folder:'restore'}});
    const sent=f.state.email.messages.find(m=>m.id==='mail-ex-5')!;
    expect(sent.folder).toBe('sent');
    expect(f.state.email.messages.find(m=>m.id==='mail-ex-1')!.starred).toBe(true);
    expect(()=>f.run({type:'email.move',payload:{id:'mail-ex-5',folder:'inbox'}})).toThrow('已发送邮件不能移到收件箱');
    expect(()=>f.run({type:'email.move',payload:{id:'mail-ex-1',folder:'restore'}})).toThrow('只有已删除');
  });
  it('关联必须指向真实对象；抽取资料只生成复核任务且之后不能移除关联',()=>{
    const f=fixture();const customer=f.state.customers[0];
    expect(()=>f.run({type:'email.link',payload:{id:'mail-ex-3',link:{kind:'customer',id:'missing'}}})).toThrow('不在本公司');
    expect(()=>f.run({type:'email.submitExtraction',payload:{id:'mail-ex-3',link:{kind:'customer',id:customer.id}}})).toThrow('请先确认关联');
    f.run({type:'email.link',payload:{id:'mail-ex-3',link:{kind:'customer',id:customer.id}}});
    const before=JSON.stringify(f.state.customers);
    f.run({type:'email.submitExtraction',payload:{id:'mail-ex-3',link:{kind:'customer',id:customer.id}}});
    expect(JSON.stringify(f.state.customers)).toBe(before);
    expect(f.state.tasks[0].kind).toBe('email-extraction-review');
    expect(()=>f.run({type:'email.unlink',payload:{id:'mail-ex-3',link:{kind:'customer',id:customer.id}}})).toThrow('关联不能移除');
  });
  it('生成跟进写入待办和日历；草稿校验发件别名与地址',()=>{
    const f=fixture();
    const {id}=f.run({type:'email.followUp',payload:{id:'mail-ex-4',owner:'沈禾',due:'2026-10-16',note:'告知客户'}}) as {id:string};
    expect(f.state.tasks.find(t=>t.id===id)!.target).toEqual({view:'emails',id:'mail-ex-4'});
    expect(f.state.calendar.some(c=>c.date==='2026-10-16'&&c.title.includes('面料到货延迟'))).toBe(true);
    const input={accountId:'mail-personal',from:'sales@bambook.example.invalid',to:'a@b.co; c@d.co',cc:'',bcc:'',subject:'PI',body:'正文',template:'PI 发送',links:[],fileIds:[]};
    const draft=f.run({type:'email.draft.save',payload:{input}}) as {id:string};
    expect(f.state.email.drafts[0]).toMatchObject({id:draft.id,to:'a@b.co, c@d.co'});
    expect(()=>f.run({type:'email.draft.save',payload:{input:{...input,from:'boss@other.co'}}})).toThrow('别名');
    expect(()=>f.run({type:'email.draft.save',payload:{input:{...input,to:'bad-address'}}})).toThrow('地址格式无效');
    f.run({type:'email.draft.delete',payload:{id:draft.id}});
    expect(f.state.email.drafts).toEqual([]);
  });
  it('同步期间改了收信来源：旧代际写回作废；旧发送记录没有收件人明细时按整封状态推导',()=>{
    const f=fixture('empty');
    const transport={imapHost:'mail.sylway.cloud',imapPort:993,imapSecure:true,smtpHost:'mail.sylway.cloud',smtpPort:587,smtpSecure:false,username:'sales@sylway.cloud'};
    const {id}=f.run({type:'email.account.save',payload:{input:{address:'sales@sylway.cloud',displayName:'sales',kind:'personal',memberIds:[],aliases:[],signature:'',transport}}}) as {id:string};
    f.run({type:'email.account.save',payload:{id,input:{address:'sales@sylway.cloud',displayName:'sales',kind:'personal',memberIds:[],aliases:[],signature:'',transport:{...transport,imapHost:'imap.other.cloud'}}}});
    expect(f.state.email.accounts[0].sourceGeneration).toBe(2);
    expect(()=>f.run({type:'email.server.sync',payload:{accountId:id,source:1,at:f.ctx.now,folders:[],messages:[],files:[],lastError:null}})).toThrow('同步结果作废');
    expect(emailSendRecipients({to:'a@b.co, c@d.co',cc:'A@b.co',bcc:'e@f.co',status:'sent',updatedAt:f.ctx.now}).map(r=>[r.address,r.role,r.status])).toEqual([['a@b.co','to','accepted'],['c@d.co','to','accepted'],['e@f.co','bcc','accepted']]);
    expect(emailSendRecipients({to:'a@b.co',cc:'',bcc:'',status:'failed',updatedAt:f.ctx.now})[0].status).toBe('failed');
  });
  it('收件地址统一拆分；发送指纹忽略大小写、顺序与重复，内容变化即不同',()=>{
    expect(emailAddresses('a@b.co; c@d.co，e@f.co；g@h.co  i@j.co,k@l.co')).toEqual(['a@b.co','c@d.co','e@f.co','g@h.co','i@j.co','k@l.co']);
    expect(()=>emailAddresses('a@b.co; not-an-address','抄送')).toThrow('抄送中的地址格式无效：not-an-address');
    const base={accountId:'acc',from:'Sales@sylway.cloud',to:'a@b.co, c@d.co',cc:'',bcc:'',subject:'',body:'x',fileIds:['f2','f1']};
    const fp=emailSendFingerprint(base);
    expect(emailSendFingerprint({...base,from:'sales@sylway.cloud',to:'C@d.co；a@b.co a@b.co',subject:'（无主题）',fileIds:['f1','f2']})).toBe(fp);
    for(const patch of [{to:'a@b.co'},{cc:'c@d.co'},{subject:'新'},{body:'y'},{fileIds:['f1']},{replyToId:'m1'},{accountId:'other'}]) expect(emailSendFingerprint({...base,...patch})).not.toBe(fp);
  });
  it('email.followUp 写入 crm.followUps 时保留 actorId；共享邮箱管理员可接管/移交/移除，且移除后可重新接入同一地址',()=>{
    const f=fixture();
    const customer=f.state.customers[0];
    f.run({type:'email.link',payload:{id:'mail-ex-3',link:{kind:'customer',id:customer.id}}});
    f.run({type:'email.followUp',payload:{id:'mail-ex-3',due:'2026-10-20',note:'跟进付款'}});
    expect(f.state.crm.followUps[0]).toMatchObject({customerId:customer.id,method:'email',actorId:'sales',actor:'顾言'});

    // 共享邮箱管理员接管与移除后重绑
    const empty=fixture('empty');
    empty.state.members=[{userId:'owner-1',name:'原接入人'},{userId:'admin-1',name:'邮件管理员'},{userId:'member-1',name:'成员甲'}];
    (empty.state as any).memberIds=['owner-1','admin-1','member-1'];
    const transport={imapHost:'mail.sylway.cloud',imapPort:993,imapSecure:true,smtpHost:'mail.sylway.cloud',smtpPort:587,smtpSecure:false,username:'orders@sylway.cloud'};
    const ownerCtx:MistContext={...empty.ctx,actorId:'owner-1',actorName:'原接入人',can:s=>s==='emails:admin'};
    const adminCtx:MistContext={...empty.ctx,actorId:'admin-1',actorName:'邮件管理员',can:s=>s==='emails:admin'};
    const memberCtx:MistContext={...empty.ctx,actorId:'member-1',actorName:'成员甲',can:()=>false};
    let s=empty.state;
    const runAs=(command:MistCommand,c:MistContext)=>{const r=applyMistCommand(s,command,c);s=r.state;return r.result;};
    const created=runAs({type:'email.account.save',payload:{input:{address:'orders@sylway.cloud',displayName:'订单共享',kind:'shared',memberIds:['admin-1','member-1'],aliases:[],signature:'',transport}}},ownerCtx) as {id:string};
    // 非管理员成员不能修改或移除他人共享邮箱
    expect(()=>runAs({type:'email.account.save',payload:{id:created.id,input:{address:'orders@sylway.cloud',displayName:'改名',kind:'shared',memberIds:['admin-1'],aliases:[],signature:'',transport}}},memberCtx)).toThrow('只有接入该邮箱的本人');
    expect(()=>runAs({type:'email.account.remove',payload:{id:created.id,reason:'无权移除'}},memberCtx)).toThrow('只能由开通人移除');
    // 管理员可修改成员并移交管理权（ownerId），写清晰审计日志
    runAs({type:'email.account.save',payload:{id:created.id,input:{address:'orders@sylway.cloud',displayName:'订单共享',kind:'shared',ownerId:'admin-1',memberIds:['member-1','admin-1'],aliases:[],signature:'',transport}}},adminCtx);
    const updated=s.email.accounts.find(a=>a.id===created.id)!;
    expect(updated.ownerId).toBe('admin-1');
    expect(updated.ownerName).toBe('邮件管理员');
    expect(updated.memberIds).toEqual(['member-1']);
    expect(s.events.some(e=>e.entityId===created.id&&e.text.includes('管理权：原接入人→邮件管理员'))).toBe(true);
    // 管理员接管移除共享邮箱后，可重新接入同一地址
    runAs({type:'email.account.remove',payload:{id:created.id,reason:'更换服务器重新接入'}},adminCtx);
    expect(s.email.accounts.find(a=>a.id===created.id)!.removed).toMatchObject({reason:'更换服务器重新接入'});
    const rebound=runAs({type:'email.account.save',payload:{input:{address:'orders@sylway.cloud',displayName:'订单共享（新）',kind:'shared',memberIds:['member-1'],aliases:[],signature:'',transport}}},adminCtx) as {id:string};
    expect(rebound.id).not.toBe(created.id);
    expect(s.email.accounts.filter(a=>!a.removed&&a.address==='orders@sylway.cloud')).toHaveLength(1);
  });

  it('email.purge blocks permanent deletion of emails referenced as order confirmation evidence (contract, changeDraft, or rounds)', () => {
    const scenarios = ['contract', 'changeDraft', 'rounds'] as const;
    for (const where of scenarios) {
      const f = fixture();
      const targetMsg = f.state.email.messages.find(m => m.id === 'mail-ex-3')!;
      // 先移入已删除，否则会触发“只能彻底删除已删除中的邮件”
      f.run({ type: 'email.move', payload: { id: targetMsg.id, folder: 'trash' } });
      const order = f.state.orders[0] as any;
      order.governance = order.governance || { status: 'draft', contract: { kind: 'external', poNumber: 'PO-1', confirmationFileIds: [], confirmationEmailIds: [] }, rounds: [] };
      if (where === 'contract') {
        order.governance.contract.confirmationEmailIds = [targetMsg.id];
      } else if (where === 'changeDraft') {
        order.governance.contract.confirmationEmailIds = [];
        order.governance.changeDraft = { contract: { ...order.governance.contract, confirmationEmailIds: [targetMsg.id] }, orderPatch: {}, lines: [], reason: '变更', status: 'draft' };
      } else {
        order.governance.contract.confirmationEmailIds = [];
        order.governance.rounds = [{ id: 'r-1', kind: 'initial', status: 'approved', requesterId: 'sales', reviewerIds: ['leader'], submittedAt: f.ctx.now, snapshot: { orderId: order.id, code: order.code, type: order.type, customerId: order.customerId, customer: order.customer, season: order.season, currency: order.currency, due: order.due, contract: { ...order.governance.contract, confirmationEmailIds: [targetMsg.id] }, lines: [] } }];
      }
      expect(() => f.run({ type: 'email.purge', payload: { ids: [targetMsg.id] } })).toThrow('已作为订单确认依据的邮件需保留记录，不能彻底删除');
      expect(f.state.email.messages.some(m => m.id === targetMsg.id)).toBe(true);
    }
  });
});
