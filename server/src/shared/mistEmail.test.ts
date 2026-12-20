import {describe,it,expect} from 'vitest';
import { MistCommandError } from './mistWorkspacePure';
import {applyEmailCommand,emailAddresses,emailBusinessOwner,emailLinkCustomerId,emailLinkTarget,emailSendFingerprint,emailSendRecipients,type EmailCommand} from './mistEmail';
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

  it('email.purge 同步清理已彻底删除邮件的跟进待办与日历日程，同时保留其他邮件与普通业务日程（P0-3）', () => {
    const f = fixture();
    const m1 = 'mail-ex-3', m2 = 'mail-ex-4';
    const { id: task1 } = f.run({ type: 'email.followUp', payload: { id: m1, due: '2026-10-19', note: '私密报价底价讨论' } }) as { id: string };
    const { id: task2 } = f.run({ type: 'email.followUp', payload: { id: m2, due: '2026-10-20', note: '保留邮件跟进' } }) as { id: string };
    // 补充一条已完成的历史跟进待办和一条普通业务待办/日程
    f.state.tasks.push(
      { id: 'done-mail-task', title: '已完成私密邮件跟进', due: '2026-10-15', done: true, kind: 'email-follow-up', target: { view: 'emails', id: m1 }, assigneeIds: ['sales'] },
      { id: 'normal-order-task', title: '正常订单待办', due: '2026-10-21', done: false, kind: 'order', target: { view: 'orders/detail', id: f.state.orders[0].id }, assigneeIds: ['sales'] },
    );
    f.state.calendar.push({ id: 'normal-cal', title: '普通会议', date: '2026-10-21', time: '10:00', note: '周会', target: { view: 'orders/detail', id: f.state.orders[0].id } });

    expect(f.state.tasks.some(t => t.id === task1)).toBe(true);
    expect(f.state.calendar.some(c => c.target?.view === 'emails' && c.target.id === m1)).toBe(true);

    f.run({ type: 'email.move', payload: { id: m1, folder: 'trash' } });
    f.run({ type: 'email.purge', payload: { ids: [m1] } });

    expect(f.state.email.messages.some(m => m.id === m1)).toBe(false);
    expect(f.state.tasks.some(t => t.target?.view === 'emails' && t.target.id === m1)).toBe(false);
    expect(f.state.calendar.some(c => c.target?.view === 'emails' && c.target.id === m1)).toBe(false);
    // 其他邮件和普通业务的待办与日程不受影响
    expect(f.state.tasks.some(t => t.id === task2)).toBe(true);
    expect(f.state.calendar.some(c => c.target?.view === 'emails' && c.target.id === m2)).toBe(true);
    expect(f.state.tasks.some(t => t.id === 'normal-order-task')).toBe(true);
    expect(f.state.calendar.some(c => c.id === 'normal-cal')).toBe(true);
  });

  it('无订单发票（开发费/样品费/期初）与开发期询价的负责人、客户追溯、跳转目标及资料提交全链路闭环（P2-1）', () => {
    const f = fixture('empty');
    f.state.members = [
      { userId: 'sales-cust', name: '客户业务' },
      { userId: 'dev-owner', name: '开发负责' },
      { userId: 'sr-owner', name: '索样负责' },
    ];
    f.state.customers.push({ id: 'cus-p21', code: 'C-P21', name: 'Nordic Buyer', country: '', city: '', industry: '', owner: '客户业务', ownerId: 'sales-cust', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' });
    f.state.devs.push({ id: 'dev-p21', code: 'DEV-P21', name: '羊绒外套开发', customerId: 'cus-p21', owner: '开发负责', ownerId: 'dev-owner' } as any);
    f.state.sampleRequests = [{ id: 'sr-p21', code: 'SR-P21', customerId: 'cus-p21', customer: 'Nordic Buyer', description: '大衣头样', quantity: 1, unit: '件', recipient: 'Ann', address: 'SE', neededBy: '2026-10-25', note: '', state: 'sent', requesterId: 'sr-owner', requester: '索样负责', createdAt: f.ctx.now, shipments: [] }];
    f.state.invoices.push(
      { id: 'inv-dev', code: 'DEV-INV-1', orderId: '', order: 'DEV-P21', customer: 'Nordic Buyer', devId: 'dev-p21', due: '2026-11-01', amount: 300, open: 300, currency: 'USD', financeStatus: 'confirmed' } as any,
      { id: 'inv-sr', code: 'SR-INV-1', orderId: '', order: 'SR-P21', customer: 'Nordic Buyer', customerId: 'cus-p21', sampleRequestId: 'sr-p21', due: '2026-11-01', amount: 80, open: 80, currency: 'USD', financeStatus: 'confirmed' } as any,
      { id: 'inv-open', code: 'OPEN-INV-1', orderId: '', order: '期初', customer: 'Nordic Buyer', customerId: 'cus-p21', due: '2026-11-01', amount: 1500, open: 1500, currency: 'USD', financeStatus: 'confirmed', opening: { originalAmount: 1500, note: '期初余额', registeredAt: f.ctx.now, registeredBy: '财务' } } as any,
    );
    (f.state as any).rfqs = [
      { id: 'rfq-dev', code: 'RFQ-DEV-1', devId: 'dev-p21', orderId: '', lineId: '', kind: 'fabric', domain: 'garment', description: '开发期精纺羊毛询价', quantity: 50, unit: '米', currency: 'CNY', due: '2026-11-01', destination: '版房', deadline: '2026-10-20', supplierIds: [], quotes: [], note: '', state: 'open', createdAt: f.ctx.now, actor: '开发负责' },
    ];

    // 1. 负责人解析与客户归属追溯
    expect(emailBusinessOwner(f.state, { kind: 'invoice', id: 'inv-dev' })).toBe('dev-owner');
    expect(emailBusinessOwner(f.state, { kind: 'invoice', id: 'inv-sr' })).toBe('sr-owner');
    expect(emailBusinessOwner(f.state, { kind: 'invoice', id: 'inv-open' })).toBe('sales-cust');
    expect(emailBusinessOwner(f.state, { kind: 'rfq', id: 'rfq-dev' })).toBe('dev-owner');

    expect(emailLinkCustomerId(f.state, { kind: 'invoice', id: 'inv-dev' })).toBe('cus-p21');
    expect(emailLinkCustomerId(f.state, { kind: 'invoice', id: 'inv-sr' })).toBe('cus-p21');
    expect(emailLinkCustomerId(f.state, { kind: 'invoice', id: 'inv-open' })).toBe('cus-p21');
    expect(emailLinkCustomerId(f.state, { kind: 'rfq', id: 'rfq-dev' })).toBe('cus-p21');

    // 2. 跳转目标路由修正
    expect(emailLinkTarget(f.state, { kind: 'invoice', id: 'inv-open' })).toEqual({ label: 'OPEN-INV-1 · Nordic Buyer', view: 'invoices', id: 'inv-open' });
    expect(emailLinkTarget(f.state, { kind: 'rfq', id: 'rfq-dev' })).toEqual({ label: 'RFQ-DEV-1 · 开发期精纺羊毛询价', view: 'procurement', section: 'rfq', id: 'rfq-dev' });

    // 3. 真实共享邮箱邮件经复核后，分别向上述 4 类无订单对象提交抽取资料均成功派单并写入客户时间线
    f.state.email.accounts.push({
      id: 'acc-shared', address: 'team@company.test', displayName: '共享业务邮箱', kind: 'shared',
      ownerId: 'sales-cust', ownerName: '客户业务', memberIds: ['dev-owner', 'sr-owner'], memberNames: ['开发负责', '索样负责'],
      aliases: [], signature: '', connection: 'connected', lastSyncAt: null, failedFolders: [], example: false,
    });
    f.state.email.messages.push({
      id: 'msg-real', accountId: 'acc-shared', folder: 'inbox', threadId: 'msg-real',
      from: { name: 'Nordic Buyer', address: 'buyer@nordic.test' }, to: [{ name: '共享业务邮箱', address: 'team@company.test' }], cc: [],
      subject: '付款与开发打样确认', body: '请核对打样费、样品费、期初余额及羊毛询价', at: f.ctx.now, attachments: [],
      read: true, starred: false, important: false, category: { label: '发票付款', source: 'ai', detail: '人工已复核' },
      extracted: [{ field: '金额', value: '300 USD' }], links: [], followUpTaskIds: [], submissions: [], example: false,
      analysis: { id: 'an-1', summary: '确认', category: '发票付款', fields: [], warnings: [], attachmentCount: 0, truncated: false, at: f.ctx.now, model: 'test' } as any,
      extractionReview: { id: 'rev-1', analysisId: 'an-1', category: '发票付款', fields: [{ id: 'f1', field: '金额', value: '300 USD', quote: '300', corrected: false }], note: '', at: f.ctx.now, actor: '客户业务', actorId: 'sales-cust' } as any,
    });

    const cases: Array<{ link: { kind: 'invoice' | 'rfq'; id: string }; expectedOwner: string }> = [
      { link: { kind: 'invoice', id: 'inv-dev' }, expectedOwner: 'dev-owner' },
      { link: { kind: 'invoice', id: 'inv-sr' }, expectedOwner: 'sr-owner' },
      { link: { kind: 'invoice', id: 'inv-open' }, expectedOwner: 'sales-cust' },
      { link: { kind: 'rfq', id: 'rfq-dev' }, expectedOwner: 'dev-owner' },
    ];
    let state = f.state;
    const actorCtx: MistContext = { ...f.ctx, actorId: 'sales-cust', actorName: '客户业务' };
    for (const tc of cases) {
      state = applyMistCommand(state, { type: 'email.link', payload: { id: 'msg-real', link: tc.link } }, actorCtx).state;
      state = applyMistCommand(state, { type: 'email.submitExtraction', payload: { id: 'msg-real', link: tc.link } }, actorCtx).state;
      expect(state.tasks[0]).toMatchObject({ kind: 'email-extraction-review', assigneeIds: [tc.expectedOwner], target: { view: 'emails', id: 'msg-real' } });
      expect(state.events[1]).toMatchObject({ entityType: 'customer', entityId: 'cus-p21' });
    }
  });

  it('Wave 65-Fix-B P2-9: enforces account consistency, trash guards, previousFolder cleanup, shared downgrade guard, and partial send removal block', () => {
    const f = fixture();
    const customer = f.state.customers[0];

    // 1) Trash guards: link, followUp, submitExtraction reject; bulk link skips trashed messages
    f.run({ type: 'email.move', payload: { id: 'mail-ex-3', folder: 'trash' } });
    expect(f.state.email.messages.find(m => m.id === 'mail-ex-3')!.previousFolder).toBe('inbox');
    expect(() => f.run({ type: 'email.link', payload: { id: 'mail-ex-3', link: { kind: 'customer', id: customer.id } } })).toThrow('请先恢复邮件再关联');
    expect(() => f.run({ type: 'email.followUp', payload: { id: 'mail-ex-3', due: '2026-10-20', note: '已删' } })).toThrow('请先恢复邮件再生成跟进');
    expect(() => f.run({ type: 'email.submitExtraction', payload: { id: 'mail-ex-3', link: { kind: 'customer', id: customer.id } } })).toThrow('请先恢复邮件再提交资料');
    const bulkRes = f.run({ type: 'email.bulk', payload: { ids: ['mail-ex-3', 'mail-ex-2'], action: 'link', link: { kind: 'customer', id: customer.id } } }) as { applied: number };
    expect(bulkRes.applied).toBe(1);
    expect(f.state.email.messages.find(m => m.id === 'mail-ex-3')!.links).toEqual([]);
    expect(f.state.email.messages.find(m => m.id === 'mail-ex-2')!.links).toContainEqual({ kind: 'customer', id: customer.id });

    // 2) Moving directly out of trash clears previousFolder
    f.run({ type: 'email.move', payload: { id: 'mail-ex-3', folder: 'archive' } });
    const archived = f.state.email.messages.find(m => m.id === 'mail-ex-3')!;
    expect(archived.folder).toBe('archive');
    expect(archived.previousFolder).toBeUndefined();

    // 3) Real mailboxes for draft account consistency, send begin check, non-admin shared downgrade, and partial removal guard
    const empty = fixture('empty');
    empty.state.members = [{ userId: 'u-1', name: '成员一' }, { userId: 'u-2', name: '成员二' }];
    (empty.state as any).memberIds = ['u-1', 'u-2'];
    const transport = { imapHost: 'mail.example.invalid', imapPort: 993, imapSecure: true, smtpHost: 'mail.example.invalid', smtpPort: 587, smtpSecure: false, username: 'u1@example.invalid' };
    const adminCtx: MistContext = { ...empty.ctx, actorId: 'u-1', actorName: '成员一', can: scope => scope === 'emails:admin' };
    const userCtx: MistContext = { ...empty.ctx, actorId: 'u-1', actorName: '成员一', can: () => false };
    let state = empty.state;
    const runAs = (command: MistCommand, c: MistContext) => { const r = applyMistCommand(state, command, c); state = r.state; return r.result; };
    const accA = (runAs({ type: 'email.account.save', payload: { input: { address: 'a@example.invalid', displayName: 'A', kind: 'shared', memberIds: ['u-2'], aliases: [], signature: '', transport } } }, adminCtx) as { id: string }).id;
    const accB = (runAs({ type: 'email.account.save', payload: { input: { address: 'b@example.invalid', displayName: 'B', kind: 'personal', memberIds: [], aliases: [], signature: '', transport } } }, userCtx) as { id: string }).id;
    state.email.accounts.find(a => a.id === accB)!.credentialSet = true;
    state.email.accounts.find(a => a.id === accB)!.connection = 'connected';

    // Non-emails:admin owner cannot downgrade shared mailbox to personal
    expect(() => runAs({ type: 'email.account.save', payload: { id: accA, input: { address: 'a@example.invalid', displayName: 'A', kind: 'personal', memberIds: [], aliases: [], signature: '', transport } } }, userCtx)).toThrow('只有邮件管理员可以将共享邮箱改为个人邮箱');
    expect(state.email.accounts.find(a => a.id === accA)!.kind).toBe('shared');

    // Draft cannot switch accountId on update
    const draftA = (runAs({ type: 'email.draft.save', payload: { input: { accountId: accA, from: 'a@example.invalid', to: 'x@example.invalid', cc: '', bcc: '', subject: 'S', body: 'B', template: '', links: [], fileIds: [] } } }, userCtx) as { id: string }).id;
    expect(() => runAs({ type: 'email.draft.save', payload: { id: draftA, input: { accountId: accB, from: 'b@example.invalid', to: 'x@example.invalid', cc: '', bcc: '', subject: 'S', body: 'B', template: '', links: [], fileIds: [] } } }, userCtx)).toThrow('不能跨邮箱');
    expect(state.email.drafts.find(d => d.id === draftA)!.accountId).toBe(accA);

    // account.remove blocks removal while a partial send exists
    state.email.sends.push({
      id: 'send-partial-1', requestKey: 'req-partial-1', accountId: accA, from: 'a@example.invalid',
      to: 'ok@example.invalid, fail@example.invalid', cc: '', bcc: '', subject: '部分发送', body: '', links: [], fileIds: [],
      messageId: '<p1@example.invalid>', status: 'partial', attempts: [], response: '', createdBy: '成员一', createdById: 'u-1',
      createdAt: empty.ctx.now, updatedAt: empty.ctx.now,
    });
    expect(() => runAs({ type: 'email.account.remove', payload: { id: accA, reason: '停用邮箱' } }, adminCtx)).toThrow('结果待核对或部分未送达');
    expect(state.email.accounts.find(a => a.id === accA)!.removed).toBeUndefined();
  });

  it('strips CR/LF/NUL control characters from messageId, inReplyTo, and references during sync ingestion', () => {
    const empty = fixture('empty');
    empty.state.members = [{ userId: 'u-1', name: '成员一' }];
    (empty.state as any).memberIds = ['u-1'];
    const transport = { imapHost: 'mail.example.invalid', imapPort: 993, imapSecure: true, smtpHost: 'mail.example.invalid', smtpPort: 587, smtpSecure: false, username: 'u1@example.invalid' };
    const ctx: MistContext = { ...empty.ctx, actorId: 'u-1', actorName: '成员一', can: () => false };
    let state = empty.state;
    const savedAccount = applyMistCommand(state, { type: 'email.account.save', payload: { input: { address: 'u1@example.invalid', displayName: 'U1', kind: 'personal', memberIds: [], aliases: [], signature: '', transport } } }, ctx);
    state = savedAccount.state;
    const realAccId = (savedAccount.result as { id: string }).id;
    const synced = applyMistCommand(state, {
      type: 'email.server.sync',
      payload: {
        accountId: realAccId,
        at: empty.ctx.now,
        folders: [{ remote: 'INBOX', folder: 'inbox', uidValidity: 1, lastUid: 1, lastSyncAt: empty.ctx.now }],
        files: [],
        lastError: null,
        messages: [{
          remote: { folder: 'INBOX', uid: 1, uidValidity: 1 },
          folder: 'inbox',
          read: false,
          messageId: '<msg-1\r\nBcc:evil@x.test\0@example.invalid>',
          inReplyTo: '<parent\r\nInject@example.invalid>',
          references: ['<ref1\0@example.invalid>', '<ref2\r\n@example.invalid>'],
          from: { name: 'Buyer', address: 'buyer@example.invalid' },
          to: [{ name: 'U1', address: 'u1@example.invalid' }],
          cc: [],
          subject: 'Header test',
          body: 'hello',
          at: empty.ctx.now,
          attachments: [],
        }],
      },
    }, ctx);
    const saved = synced.state.email.messages[0];
    expect(saved.messageId).toBe('<msg-1Bcc:evil@x.test@example.invalid>');
    expect(saved.inReplyTo).toBe('<parentInject@example.invalid>');
    expect(saved.references).toEqual(['<parentInject@example.invalid>', '<ref1@example.invalid>', '<ref2@example.invalid>']);
    expect(`${saved.messageId}${saved.inReplyTo}${(saved.references || []).join('')}`).not.toMatch(/[\r\n\0]/);
  });
});

describe('email command payload guards (W111)', () => {
  it('rejects non-record payloads with MistCommandError VALIDATION without mutating state', () => {
    const f = fixture();
    const before = structuredClone(f.state);
    for (const payload of [undefined, null, [], 'bad']) {
      try {
        applyEmailCommand(f.state, { type: 'email.flag', payload } as unknown as EmailCommand, f.ctx);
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

describe('cross-mailbox reply/forward isolation (W174)', () => {
  function twoMailboxFixture() {
    const f = fixture('empty');
    const baseTransport = {
      imapHost: 'mail.example.test',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'mail.example.test',
      smtpPort: 587,
      smtpSecure: false,
    };
    const accA = f.run({
      type: 'email.account.save',
      payload: { input: { address: 'alpha@example.test', displayName: 'Alpha', kind: 'personal', memberIds: [], aliases: [], signature: '', transport: { ...baseTransport, username: 'alpha@example.test' } } },
    }) as { id: string };
    const accB = f.run({
      type: 'email.account.save',
      payload: { input: { address: 'beta@example.test', displayName: 'Beta', kind: 'personal', memberIds: [], aliases: [], signature: '', transport: { ...baseTransport, username: 'beta@example.test' } } },
    }) as { id: string };
    for (const id of [accA.id, accB.id]) {
      f.run({ type: 'email.server.account', payload: { id, credentialSet: true, connection: 'connected', lastError: null } });
    }
    f.run({
      type: 'email.server.sync',
      payload: {
        accountId: accA.id,
        source: 1,
        at: f.ctx.now,
        folders: [{ remote: 'INBOX', folder: 'inbox', uidValidity: 1, lastUid: 1, lastSyncAt: f.ctx.now }],
        files: [],
        lastError: null,
        messages: [{
          remote: { folder: 'INBOX', uid: 1, uidValidity: 1 },
          folder: 'inbox',
          read: false,
          messageId: '<msg-alpha@example.test>',
          inReplyTo: '<root-alpha@example.test>',
          references: ['<root-alpha@example.test>'],
          from: { name: 'Buyer', address: 'buyer@example.invalid' },
          to: [{ name: 'Alpha', address: 'alpha@example.test' }],
          cc: [],
          subject: 'Alpha Private Thread',
          body: 'alpha body',
          at: f.ctx.now,
          attachments: [],
        }],
      },
    });
    const msgA = f.state.email.messages.find(m => m.accountId === accA.id)!;
    return { f, accA: accA.id, accB: accB.id, msgA };
  }

  it('rejects cross-mailbox replyToId in draft save and send.begin, and cross-mailbox forwardOfId in send.begin', () => {
    const { f, accA, accB, msgA } = twoMailboxFixture();
    const baseInput = {
      accountId: accB,
      from: 'beta@example.test',
      to: 'buyer@example.invalid',
      cc: '',
      bcc: '',
      subject: 'Re: spoof',
      body: 'hi',
      template: '',
      links: [],
      fileIds: [],
    };

    try {
      f.run({ type: 'email.draft.save', payload: { input: { ...baseInput, replyToId: msgA.id } } });
      throw new Error('expected CONFLICT');
    } catch (err) {
      expect(err).toBeInstanceOf(MistCommandError);
      expect((err as MistCommandError).code).toBe('CONFLICT');
    }

    try {
      f.run({ type: 'email.server.send.begin', payload: { mode: 'new', requestKey: 'w174-cross-reply-1', input: { ...baseInput, replyToId: msgA.id }, messageId: '<msg-s1@example.test>' } });
      throw new Error('expected CONFLICT');
    } catch (err) {
      expect(err).toBeInstanceOf(MistCommandError);
      expect((err as MistCommandError).code).toBe('CONFLICT');
    }

    try {
      f.run({ type: 'email.server.send.begin', payload: { mode: 'new', requestKey: 'w174-cross-fwd-1', input: baseInput, forwardOfId: msgA.id, messageId: '<msg-s2@example.test>' } });
      throw new Error('expected CONFLICT');
    } catch (err) {
      expect(err).toBeInstanceOf(MistCommandError);
      expect((err as MistCommandError).code).toBe('CONFLICT');
    }

    // Same-mailbox reply and forward still succeed
    const sameInput = { ...baseInput, accountId: accA, from: 'alpha@example.test' };
    const saved = f.run({ type: 'email.draft.save', payload: { input: { ...sameInput, replyToId: msgA.id } } }) as { id: string };
    expect(f.state.email.drafts.find(d => d.id === saved.id)?.replyToId).toBe(msgA.id);
    const begun = f.run({
      type: 'email.server.send.begin',
      payload: { mode: 'new', requestKey: 'w174-same-ok-1', input: { ...sameInput, replyToId: msgA.id }, forwardOfId: msgA.id, messageId: '<msg-s3@example.test>' },
    }) as { id: string };
    expect(f.state.email.sends.find(s => s.id === begun.id)).toMatchObject({ replyToId: msgA.id, forwardOfId: msgA.id });
  });

  it('guards recordSent against legacy cross-mailbox replyToId and forwardOfId without leaking thread/headers/events', () => {
    const { f, accB, msgA } = twoMailboxFixture();
    const eventsBefore = f.state.events.length;
    f.state.email.sends.unshift({
      id: 'legacy-send-1',
      requestKey: 'legacy-rk-1',
      accountId: accB,
      replyToId: msgA.id,
      forwardOfId: msgA.id,
      from: 'beta@example.test',
      to: 'buyer@example.invalid',
      cc: '',
      bcc: '',
      subject: 'Legacy Send',
      body: 'body',
      links: [],
      fileIds: [],
      messageId: '<legacy-beta@example.test>',
      status: 'sending',
      recipients: [{ address: 'buyer@example.invalid', role: 'to', status: 'pending', reply: '', at: null }],
      attempts: [],
      response: '',
      createdBy: '顾言',
      createdById: 'sales',
      createdAt: f.ctx.now,
      updatedAt: f.ctx.now,
    });
    const res = f.run({
      type: 'email.server.send.finish',
      payload: { id: 'legacy-send-1', outcome: 'accepted', code: 'SMTP_ACCEPTED', message: 'ok', accepted: ['buyer@example.invalid'] },
    }) as { sentMessageId: string };
    const sent = f.state.email.messages.find(m => m.id === res.sentMessageId)!;
    expect(sent.accountId).toBe(accB);
    expect(sent.threadId).toBe(sent.id);
    expect(sent.threadId).not.toBe(msgA.threadId);
    expect(sent.inReplyTo).toBeUndefined();
    expect(sent.references).toBeUndefined();
    expect(sent.forwardOfId).toBeUndefined();
    const newEvents = f.state.events.slice(0, f.state.events.length - eventsBefore);
    expect(newEvents.some(e => e.entityId === msgA.id)).toBe(false);
  });

  it('returns NOT_FOUND (not CONFLICT) for unauthorized cross-user replyToId and forwardOfId', () => {
    const empty = fixture('empty');
    empty.state.members = [{ userId: 'user-a', name: 'User A' }, { userId: 'user-b', name: 'User B' }];
    (empty.state as any).memberIds = ['user-a', 'user-b'];
    const baseTransport = {
      imapHost: 'mail.example.test',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'mail.example.test',
      smtpPort: 587,
      smtpSecure: false,
    };
    const ctxA: MistContext = { ...empty.ctx, actorId: 'user-a', actorName: 'User A', can: () => false };
    const ctxB: MistContext = { ...empty.ctx, actorId: 'user-b', actorName: 'User B', can: () => false };
    let s = empty.state;
    const runAs = (command: MistCommand, ctx: MistContext) => { const r = applyMistCommand(s, command, ctx); s = r.state; return r.result; };
    const accA = runAs({ type: 'email.account.save', payload: { input: { address: 'a-priv@example.test', displayName: 'A', kind: 'personal', memberIds: [], aliases: [], signature: '', transport: { ...baseTransport, username: 'a-priv@example.test' } } } }, ctxA) as { id: string };
    const accB = runAs({ type: 'email.account.save', payload: { input: { address: 'b-priv@example.test', displayName: 'B', kind: 'personal', memberIds: [], aliases: [], signature: '', transport: { ...baseTransport, username: 'b-priv@example.test' } } } }, ctxB) as { id: string };
    runAs({ type: 'email.server.account', payload: { id: accA.id, credentialSet: true, connection: 'connected', lastError: null } }, ctxA);
    runAs({ type: 'email.server.account', payload: { id: accB.id, credentialSet: true, connection: 'connected', lastError: null } }, ctxB);
    runAs({
      type: 'email.server.sync',
      payload: {
        accountId: accA.id,
        source: 1,
        at: empty.ctx.now,
        folders: [{ remote: 'INBOX', folder: 'inbox', uidValidity: 1, lastUid: 1, lastSyncAt: empty.ctx.now }],
        files: [],
        lastError: null,
        messages: [{
          remote: { folder: 'INBOX', uid: 1, uidValidity: 1 },
          folder: 'inbox',
          read: false,
          messageId: '<priv-a-msg@example.test>',
          inReplyTo: '',
          references: [],
          from: { name: 'Ext', address: 'ext@example.invalid' },
          to: [{ name: 'A', address: 'a-priv@example.test' }],
          cc: [],
          subject: 'Private A',
          body: 'secret',
          at: empty.ctx.now,
          attachments: [],
        }],
      },
    }, ctxA);
    const msgAId = s.email.messages.find(m => m.accountId === accA.id)!.id;
    const inputB = { accountId: accB.id, from: 'b-priv@example.test', to: 'ext@example.invalid', cc: '', bcc: '', subject: 'Probe', body: 'x', template: '', links: [], fileIds: [] };

    for (const cmd of [
      { type: 'email.draft.save', payload: { input: { ...inputB, replyToId: msgAId } } },
      { type: 'email.server.send.begin', payload: { mode: 'new', requestKey: 'w174-unauth-reply', input: { ...inputB, replyToId: msgAId }, messageId: '<probe-1@example.test>' } },
      { type: 'email.server.send.begin', payload: { mode: 'new', requestKey: 'w174-unauth-fwd', input: inputB, forwardOfId: msgAId, messageId: '<probe-2@example.test>' } },
    ] as MistCommand[]) {
      try {
        runAs(cmd, ctxB);
        throw new Error('expected NOT_FOUND');
      } catch (err) {
        expect(err).toBeInstanceOf(MistCommandError);
        expect((err as MistCommandError).code).toBe('NOT_FOUND');
      }
    }
  });

  it('preserves inaccessible drafts in recordSent (cross-user private draft and revoked shared-mailbox draft)', () => {
    const empty = fixture('empty');
    empty.state.members = [{ userId: 'user-a', name: 'User A' }, { userId: 'user-b', name: 'User B' }];
    (empty.state as any).memberIds = ['user-a', 'user-b'];
    const baseTransport = {
      imapHost: 'mail.example.test',
      imapPort: 993,
      imapSecure: true,
      smtpHost: 'mail.example.test',
      smtpPort: 587,
      smtpSecure: false,
    };
    const ctxA: MistContext = { ...empty.ctx, actorId: 'user-a', actorName: 'User A', can: p => p === 'emails:admin' };
    const ctxB: MistContext = { ...empty.ctx, actorId: 'user-b', actorName: 'User B', can: p => p === 'emails:admin' };
    let s = empty.state;
    const runAs = (command: MistCommand, ctx: MistContext) => { const r = applyMistCommand(s, command, ctx); s = r.state; return r.result; };

    const privA = runAs({ type: 'email.account.save', payload: { input: { address: 'priv-a@example.test', displayName: 'Priv A', kind: 'personal', memberIds: [], aliases: [], signature: '', transport: { ...baseTransport, username: 'priv-a@example.test' } } } }, ctxA) as { id: string };
    const sharedS = runAs({ type: 'email.account.save', payload: { input: { address: 'shared-s@example.test', displayName: 'Shared S', kind: 'shared', memberIds: ['user-a'], aliases: [], signature: '', transport: { ...baseTransport, username: 'shared-s@example.test' } } } }, ctxB) as { id: string };
    runAs({ type: 'email.server.account', payload: { id: privA.id, credentialSet: true, connection: 'connected', lastError: null } }, ctxA);
    runAs({ type: 'email.server.account', payload: { id: sharedS.id, credentialSet: true, connection: 'connected', lastError: null } }, ctxB);

    // Scenario A: Member B finishes a send on sharedS referencing A's private draft -> A's draft MUST stay
    const draftA = runAs({ type: 'email.draft.save', payload: { input: { accountId: privA.id, from: 'priv-a@example.test', to: 'buyer@example.invalid', cc: '', bcc: '', subject: 'Private Draft', body: 'keep', template: '', links: [], fileIds: [] } } }, ctxA) as { id: string };
    s.email.sends.unshift({
      id: 'send-shared-ref-priv-a',
      requestKey: 'rk-cross-user-draft',
      accountId: sharedS.id,
      draftId: draftA.id,
      from: 'shared-s@example.test',
      to: 'buyer@example.invalid',
      cc: '',
      bcc: '',
      subject: 'Shared Send',
      body: 'body',
      links: [],
      fileIds: [],
      messageId: '<shared-ref-priv-a@example.test>',
      status: 'sending',
      recipients: [{ address: 'buyer@example.invalid', role: 'to', status: 'pending', reply: '', at: null }],
      attempts: [],
      response: '',
      createdBy: 'User A',
      createdById: 'user-a',
      createdAt: empty.ctx.now,
      updatedAt: empty.ctx.now,
    });
    runAs({ type: 'email.server.send.finish', payload: { id: 'send-shared-ref-priv-a', outcome: 'accepted', code: 'SMTP_ACCEPTED', message: 'ok', accepted: ['buyer@example.invalid'] } }, ctxB);
    expect(s.email.drafts.some(d => d.id === draftA.id)).toBe(true);

    // Scenario B: Member A previously created a draft on sharedS and sent via privA, then is revoked from sharedS -> S's draft MUST stay on finish
    const draftS = runAs({ type: 'email.draft.save', payload: { input: { accountId: sharedS.id, from: 'shared-s@example.test', to: 'buyer@example.invalid', cc: '', bcc: '', subject: 'Shared Draft', body: 'keep-s', template: '', links: [], fileIds: [] } } }, ctxA) as { id: string };
    s.email.sends.unshift({
      id: 'send-priv-a-ref-shared',
      requestKey: 'rk-revoked-shared-draft',
      accountId: privA.id,
      draftId: draftS.id,
      from: 'priv-a@example.test',
      to: 'buyer@example.invalid',
      cc: '',
      bcc: '',
      subject: 'Priv A Send',
      body: 'body',
      links: [],
      fileIds: [],
      messageId: '<priv-a-ref-shared@example.test>',
      status: 'sending',
      recipients: [{ address: 'buyer@example.invalid', role: 'to', status: 'pending', reply: '', at: null }],
      attempts: [],
      response: '',
      createdBy: 'User A',
      createdById: 'user-a',
      createdAt: empty.ctx.now,
      updatedAt: empty.ctx.now,
    });
    // Revoke user-a from sharedS
    runAs({ type: 'email.account.save', payload: { id: sharedS.id, input: { address: 'shared-s@example.test', displayName: 'Shared S', kind: 'shared', memberIds: [], aliases: [], signature: '', transport: { ...baseTransport, username: 'shared-s@example.test' } } } }, ctxB);
    runAs({ type: 'email.server.send.finish', payload: { id: 'send-priv-a-ref-shared', outcome: 'accepted', code: 'SMTP_ACCEPTED', message: 'ok', accepted: ['buyer@example.invalid'] } }, ctxA);
    expect(s.email.drafts.some(d => d.id === draftS.id)).toBe(true);
  });
});
