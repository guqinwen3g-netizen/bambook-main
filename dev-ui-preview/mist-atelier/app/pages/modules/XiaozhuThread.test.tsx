// @vitest-environment jsdom
import React,{act} from 'react';import {createRoot,type Root} from 'react-dom/client';import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getByRole,queryByRole,getByLabelText} from '@testing-library/dom';
import {MistRoot} from '../../../../../components/mist';
import {platformTrail} from '../../../../../server/src/mist/agentTaskTrail';
import {XiaozhuThread,dayLabel,type ThreadActions} from './XiaozhuThread';
let host:HTMLDivElement,root:Root;
const task=(over:any={})=>({id:'t1',instructions:'核对订单',state:'running',version:1,result:'',checkpoint:'',questions:[],waitingProposalIds:[],canControl:true,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),...over}) as any;
const index=[{text:'SO-1001',view:'orders/detail',id:'o1'}];
const proposal=(over:any={})=>({id:'p1',state:'pending',command:{type:'email.move',payload:{}},summary:['归档邮件 PO 确认'],...over}) as any;
const fns=()=>({onAnswer:vi.fn(),onCancel:vi.fn(),onRetry:vi.fn(),onCopy:vi.fn(),onDraft:vi.fn(),onAutomate:vi.fn(),onOpenRecord:vi.fn(),onProposal:vi.fn()});
const paint=(tasks:any[],f:ReturnType<typeof fns>&Partial<ThreadActions>=fns(),proposals:any[]=[])=>act(async()=>root.render(<MistRoot><XiaozhuThread tasks={tasks} index={index} proposals={proposals} {...f}/></MistRoot>));
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
it('offers explicit voice continuation only on eligible tasks and passes the selected task', async () => {
 const onVoiceTask=vi.fn();
 const first=task({id:'first',name:'核对交期',executor:'platform',conversationId:'c_order_review',state:'waiting_human',
  questions:[{id:'delivery-question',question:'请给交期',askedAt:'2026-11-26T01:00:00Z'}]});
 const second=task({id:'second',name:'核对数量',executor:'platform',conversationId:'c_order_review',state:'paused'});
 const done=task({id:'done',name:'已办完',executor:'platform',conversationId:'c_order_review',state:'succeeded'});
 const legacy=task({id:'legacy',name:'旧任务',executor:'platform'});
 await paint([first,second,done,legacy],{...fns(),onVoiceTask});
 expect(queryByRole(host,'button',{name:'语音接续 已办完'})).toBeNull();
 expect(queryByRole(host,'button',{name:'语音接续 旧任务'})).toBeNull();
 await act(async()=>getByRole(host,'button',{name:'语音接续 核对数量'}).click());
 expect(onVoiceTask).toHaveBeenCalledExactlyOnceWith(second,undefined);
 await act(async()=>getByRole(host,'button',{name:'语音接续 核对交期'}).click());
 expect(onVoiceTask).toHaveBeenLastCalledWith(first,'delivery-question');
});
it('requires detailed review for medium risk and routes a pending receipt to its original proposal',async()=>{
 const onDecide=vi.fn(async()=>{}),onRecoverProposal=vi.fn(async()=>{});
 const f={...fns(),onDecide,onRecoverProposal};
 const medium=proposal();
 const low=proposal({id:'p2',command:{type:'task.complete',payload:{id:'a'}}});
 const pendingTask=task({state:'waiting_human',waitingProposalIds:['p1','p2']});
 await paint([pendingTask],f,[medium,{...low,taskBlocked:'原任务已停止'}]);
 expect(queryByRole(host,'button',{name:'确认执行'})).toBeNull();
 expect(host.textContent).toContain('原任务已停止');
 await act(async()=>getByRole(host,'button',{name:'查看并确认'}).click());
 expect(f.onProposal).toHaveBeenCalledWith('p1');

 await paint([pendingTask],{...f,proposalsBlocked:true,pendingProposalId:'p1'},[medium,low]);
 expect((getByRole(host,'button',{name:'确认执行'}) as HTMLButtonElement).disabled).toBe(true);
 await act(async()=>getByRole(host,'button',{name:'核对原请求'}).click());
 expect(onRecoverProposal).toHaveBeenCalledExactlyOnceWith('p1');
 expect(onDecide).not.toHaveBeenCalled();
});
it('downloads the original from its own task and disables repeat requests while pending',async()=>{
 const file={id:'attachment',name:'delivery.pdf',size:43,mimeType:'application/pdf'};
 let finish!:()=>void;
 const onDownloadAttachment=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}));
 const original=task({state:'succeeded',attachments:[file]});
 await paint([original],{...fns(),onDownloadAttachment});
 await act(async()=>getByRole(host,'button',{name:'下载原附件 delivery.pdf'}).click());
 const waiting=getByRole(host,'button',{name:'正在下载附件 delivery.pdf'}) as HTMLButtonElement;
 expect(waiting.disabled).toBe(true);
 expect(onDownloadAttachment).toHaveBeenCalledExactlyOnceWith(original,file);
 await act(async()=>finish());
 expect(getByRole(host,'button',{name:'下载原附件 delivery.pdf'})).toBeTruthy();
});
it('opens the exact PDF and Excel originals from the completed report work trail',async()=>{
 const files=[{id:'pdf-file',name:'交期.pdf',size:43,mimeType:'application/pdf'},{id:'sheet-file',name:'核对表.xlsx',size:71,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}];
 const trail=platformTrail(files.map((file,i)=>({id:'read-'+i,at:new Date().toISOString(),plan:{name:'bambook_file_text',arguments:{fileId:file.id}},result:{kind:i?'sheet':'pdf',file,text:'仅用于测试',...(i?{}:{range:{pageFrom:21,pageTo:23},pagesWithoutText:[22]})}})),files);
 trail.push({...trail[0],label:'已经撤回的原件',taskAttachmentId:'missing'});
 const complete=task({state:'succeeded',attachments:files,trail,result:'已完成附件核对。'});
 const onPreviewAttachment=vi.fn();
 await paint([complete],{...fns(),onPreviewAttachment});
 await act(async()=>getByRole(host,'button',{name:'办理过程'}).click());
 const steps=host.querySelector<HTMLOListElement>('.mist-xz-steps')!;
 for(const file of files)await act(async()=>getByRole(steps,'button',{name:'读取附件 '+file.name}).click());
 expect(onPreviewAttachment.mock.calls).toEqual([[complete,files[0],22],[complete,files[1]]]);
 expect(queryByRole(steps,'button',{name:'已经撤回的原件'})).toBeNull();
});
it('shows the latest step while it works, leaving stop to the composer; a waiting request can be stopped in place',async()=>{const f=fns();await paint([task({trail:[{at:'',kind:'read',label:'查询订单 · 8 条'}]})],{...f,composerStopTaskId:'t1'});expect(host.textContent).toContain('核对订单');expect(host.textContent).toContain('查询订单 · 8 条');expect(queryByRole(host,'button',{name:/^停止/})).toBeNull();
  await paint([task({state:'waiting_time'})],f);await act(async()=>getByRole(host,'button',{name:/^停止/}).click());expect(f.onCancel).toHaveBeenCalledOnce();});
it('renders a finished answer as formatted content with openable record numbers',async()=>{const f=fns();await paint([task({state:'succeeded',result:'## 结论\n\n- 先跟进 SO-1001\n\n| 订单 | 交期 |\n| --- | --- |\n| SO-1001 | 11-08 |'})],f);expect(host.querySelector('h2')?.textContent).toBe('结论');expect(host.querySelector('table')).toBeTruthy();const chips=[...host.querySelectorAll('button.mist-xz-ref')];expect(chips.length).toBe(2);await act(async()=>(chips[0] as HTMLButtonElement).click());expect(f.onOpenRecord).toHaveBeenCalledWith('orders/detail','o1');});
it('never renders raw html from a model answer',async()=>{await paint([task({state:'succeeded',result:'<img src=x onerror="window.__xss=1"> 正文 <script>window.__xss=2</script>'})]);expect(host.querySelector('img')).toBeNull();expect(host.querySelector('script')).toBeNull();expect((window as any).__xss).toBeUndefined();});
it('offers copy, draft, retry and make-rule only once the request is finished',async()=>{const f=fns();await paint([task({state:'succeeded',result:'答复正文'})],f);for(const name of ['复制','保存草稿','重新提问','设为自动规则'])await act(async()=>getByRole(host,'button',{name}).click());expect(f.onCopy).toHaveBeenCalledWith('答复正文');expect(f.onDraft).toHaveBeenCalledWith('答复正文');expect(f.onRetry).toHaveBeenCalledWith(expect.objectContaining({id:'t1',instructions:'核对订单'}));expect(f.onAutomate).toHaveBeenCalledWith('核对订单');});
it('opens a trail record on the page and section the server linked, including types without a fixed page',async()=>{const f=fns();await paint([task({state:'succeeded',result:'好了',trail:[{at:'',kind:'read',label:'读取应付票据 AP-1',ref:{type:'payable_bill',id:'b1',label:'AP-1',view:'payment-vouchers',section:'payables'}},{at:'',kind:'read',label:'读取样品 SP-1',ref:{type:'sample',id:'s1',label:'SP-1'}}]})],f);await act(async()=>(host.querySelector('.mist-xz-trail-h') as HTMLButtonElement).click());const links=[...host.querySelectorAll('.mist-xz-steps button.mist-xz-ref')];expect(links.length).toBe(1);await act(async()=>(links[0] as HTMLButtonElement).click());expect(f.onOpenRecord).toHaveBeenCalledWith('payment-vouchers','b1',{section:'payables'});});
it('shows the file a confirmed proposal produced under its own turn and opens it',async()=>{const f={...fns(),onOpenFile:vi.fn()};const made={id:'p1',ownerId:'u',owner:'',command:{type:'order.document.generate',payload:{}},summary:[],createdAt:'',state:'confirmed',taskId:'t1',produced:{fileId:'f1',fileName:'PI-SO-1001.pdf'}} as any;const other={...made,id:'p2',taskId:'elsewhere',produced:{fileId:'f2',fileName:'别的.pdf'}};await paint([task({id:'t1',state:'succeeded',result:'已生成 PI'})],f,[made,other]);const files=[...host.querySelectorAll('.mist-xz-file')];expect(files.map(b=>b.textContent)).toEqual(['PI-SO-1001.pdf']);await act(async()=>(files[0] as HTMLButtonElement).click());expect(f.onOpenFile).toHaveBeenCalledWith('f1');});
it('keeps the work trail collapsed after the request is done, and expands it on demand',async()=>{await paint([task({state:'succeeded',result:'好了',trail:[{at:'',kind:'read',label:'读取订单 SO-1001',ref:{type:'order',id:'o1',label:'SO-1001'}},{at:'',kind:'write',label:'预演 email.move'}]})]);expect(getByRole(host,'button',{name:'办理过程'}).getAttribute('aria-expanded')).toBe('false');expect(host.querySelector('.mist-xz-steps')).toBeNull();await act(async()=>(host.querySelector('.mist-xz-trail-h') as HTMLButtonElement).click());expect(host.querySelector('.mist-xz-steps')!.textContent).toContain('预演 email.move');});
it('asks the open question inline and sends the answer for that question',async()=>{const f=fns();await paint([task({state:'waiting_human',questions:[{id:'q1',question:'核对哪个客户？',askedAt:''}]})],f);expect(host.textContent).toContain('核对哪个客户？');const box=getByLabelText(host,'回答小竹') as HTMLInputElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(box,'客户A');box.dispatchEvent(new Event('input',{bubbles:true}));});await act(async()=>getByRole(host,'button',{name:'回答'}).click());expect(f.onAnswer).toHaveBeenCalledWith(expect.objectContaining({id:'t1'}),'q1','客户A');expect(box.value).toBe('客户A');});
it('shows what will change and opens the confirmation without leaving the conversation',async()=>{const f=fns();await paint([task({state:'waiting_human',waitingProposalIds:['p1']})],f,[proposal()]);expect(host.textContent).toContain('需要你确认');expect(host.textContent).toContain('归档邮件 PO 确认');expect(host.textContent).toContain('中风险');await act(async()=>getByRole(host,'button',{name:'查看并确认'}).click());expect(f.onProposal).toHaveBeenCalledWith('p1');});
it('labels a stopped request instead of leaving it blank',async()=>{await paint([task({state:'budget_exhausted',checkpoint:'已读 20 条'})]);expect(host.textContent).toContain('达到限额');});
it('groups requests by day',()=>{const now=new Date('2026-11-09T10:00:00+08:00');expect(dayLabel('2026-11-09T01:00:00+08:00',now)).toBe('今天');expect(dayLabel('2026-11-08T17:30:00Z',now)).toBe('今天');expect(dayLabel('2026-11-08T23:00:00+08:00',now)).toBe('昨天');});


it('shows the active model and retry phases instead of the last completed read', async () => {
  const trail = [{ at: '', kind: 'read', label: '读取订单 SO-1001' }];
  await paint([task({ trail, executionStage: 'tool' })]);
  expect(host.querySelector('.mist-xz-steps')?.textContent).toContain('读取订单 SO-1001');
  await paint([task({ trail, executionStage: 'model' })]);
  expect(host.querySelector('.mist-xz-shimmer')?.textContent).toBe('正在等待模型');
  await paint([task({ trail, state: 'queued', executionIssue: { code: 'model_unavailable', retryAt: new Date().toISOString() } })]);
  expect(host.querySelector('.mist-xz-shimmer')?.textContent).toBe('模型重试中');
});


it('shows actual step details as they arrive while the model wait counts up', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-11-23T06:00:00Z'));
    const executionStageSince = new Date(Date.now() - 2000).toISOString();
    const trail = [{ at: '', kind: 'read', label: '读取订单 SO-1001', completed: true }];
    await paint([task({ executionStage:'model', executionStageSince, trail })]);
    expect(getByRole(host,'status').textContent).toBe('正在等待模型');
    expect(getByRole(host,'timer').textContent).toBe('· 2 秒');
    expect(host.querySelector('.mist-xz-steps')?.textContent).toContain('读取订单 SO-1001');
    expect(host.querySelector('.mist-xz-steps')?.textContent).not.toContain('交期相差三天');
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(getByRole(host,'timer').textContent).toBe('· 9 秒');
    await paint([task({ executionStage:'model', executionStageSince, trail: [...trail, {
      at:'',kind:'read',label:'读取附件 交期.pdf',completed:true,
      detail:'已提取可读取正文',progress:'订单与附件的交期相差三天，下一步核对最新版本。',
    }] })]);
    expect(host.querySelector('.mist-xz-steps')?.textContent).toContain('已提取可读取正文');
    expect(host.querySelector('.mist-xz-steps')?.textContent).toContain('交期相差三天');
    expect(getByRole(host,'timer').textContent).toBe('· 9 秒');
  } finally { vi.useRealTimers(); }
});

it('opens source records from the work log while the model is running', async () => {
  const actions=fns();
  await paint([task({executionStage:'model',trail:[{
    at:'', kind:'read', label:'读取订单 SO-1001', completed:true, ref:{type:'order',id:'o1',label:'SO-1001'},
  }]})],actions);
  const toggle=getByRole(host,'button',{name:'办理过程'});
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  await act(async()=>toggle.click());
  expect(queryByRole(host,'button',{name:'读取订单 SO-1001'})).toBeNull();
  await act(async()=>toggle.click());
  await act(async()=>getByRole(host,'button',{name:'读取订单 SO-1001'}).click());
  expect(actions.onOpenRecord).toHaveBeenCalledWith('orders/detail','o1',undefined);
  expect(getByRole(host,'status').textContent).toContain('正在等待模型');
});

it('opens every order source from a single batch step even when the report does not repeat the order numbers', async () => {
  const actions = fns();
  await paint([task({ state:'succeeded', result:'已核对交期。', trail:[
    { at:'',kind:'read',label:'读取报价 Q-01',ref:{type:'quotation',id:'q1',label:'Q-01',view:'quotations'} },
    { at:'',kind:'read',label:'读取 2 张订单',completed:true,refs:[
      {type:'order',id:'o1',label:'SO-1001',view:'orders/detail'},
      {type:'order',id:'o2',label:'SO-1002',view:'orders/detail'},
    ] },
    { at:'',kind:'read',label:'读取订单详情',completed:true,failed:true },
  ] })], actions);
  await act(async()=>getByRole(host,'button',{name:'办理过程'}).click());
  const trail = host.querySelector<HTMLOListElement>('.mist-xz-steps')!;
  expect(trail.querySelectorAll('li')).toHaveLength(3);
  for (const label of ['读取报价 Q-01','SO-1001','SO-1002']) {
    await act(async()=>getByRole(trail,'button',{name:label,exact:true}).click());
  }
  expect(actions.onOpenRecord.mock.calls).toEqual([
    ['quotations','q1',undefined],['orders/detail','o1',undefined],['orders/detail','o2',undefined],
  ]);
  expect(queryByRole(trail,'button',{name:'读取订单详情'})).toBeNull();
});


it('shows recovery independently of the model stage and returns to live model waiting',async()=>{
 await paint([task({runnerStatus:'heartbeat_stale',executionStage:'model',lastHeartbeatAt:new Date(Date.now()-20_000).toISOString()})]);
 expect(getByRole(host,'status').textContent).toBe('执行进度暂未更新');
 await paint([task({state:'queued',runnerStatus:'awaiting_reclaim'})]);
 expect(getByRole(host,'status').textContent).toBe('待重新领取');
 await paint([task({executionStage:'model'})]);
 expect(getByRole(host,'status').textContent).toBe('正在等待模型');
});

it('W81-Fix-B: uses workspace state for dynamic proposal risk, blocks stale mail quick-confirm, and exposes thread-card guide selector', async () => {
  const onDecide = vi.fn(async () => {});
  const onProposal = vi.fn();
  const state: any = {
    customers: [{ id: 'c1', creditLimit: 5000, currency: 'USD' }],
    email: { messages: [] },
  };
  const escalated = proposal({
    id: 'p-esc',
    risk: 'medium',
    command: { type: 'market.customer.update', payload: { id: 'c1', patch: { creditLimit: 8000 } } },
    summary: ['调整客户信用额度'],
  });
  const staleMail = proposal({
    id: 'p-mail',
    risk: 'low',
    command: { type: 'email.extraction.review', payload: { id: 'missing-mail' } },
    summary: ['复核邮件提取'],
  });
  const pendingTask = task({ state: 'waiting_human', waitingProposalIds: ['p-esc', 'p-mail'] });
  await act(async () => root.render(
    <MistRoot>
      <XiaozhuThread tasks={[pendingTask]} index={index} proposals={[escalated, staleMail]} state={state} {...fns()} onDecide={onDecide} onProposal={onProposal} />
    </MistRoot>,
  ));
  const cards = host.querySelectorAll('[data-ai-guide="agent-proposal.thread-card"]');
  expect(cards).toHaveLength(2);
  expect(cards[0].textContent).toContain('高风险');
  expect(cards[1].textContent).toContain('邮件或整理版本已变化');
  expect(cards[1].textContent).toContain('查看详情');
  expect(queryByRole(host, 'button', { name: '确认执行' })).toBeNull();
});

it('W81-Fix-B red-team: fails closed on email extraction proposal when workspace state is missing', async () => {
  const staleMail = proposal({
    id: 'p-mail-no-state',
    risk: 'low',
    command: { type: 'email.extraction.review', payload: { id: 'mail-1' } },
    summary: ['复核邮件提取'],
  });
  const pendingTask = task({ state: 'waiting_human', waitingProposalIds: ['p-mail-no-state'] });
  await act(async () => root.render(
    <MistRoot>
      <XiaozhuThread tasks={[pendingTask]} index={index} proposals={[staleMail]} {...fns()} onDecide={vi.fn(async () => {})} />
    </MistRoot>,
  ));
  const card = host.querySelector('[data-ai-guide="agent-proposal.thread-card"]')!;
  expect(card.textContent).toContain('邮件或整理版本已变化');
  expect(card.textContent).toContain('查看详情');
  expect(queryByRole(host, 'button', { name: '确认执行' })).toBeNull();
});

it('guards IME Enter in Question answer input (keyCode 229 and 120ms post-compositionend)', async () => {
  vi.useFakeTimers();
  const onAnswer = vi.fn();
  const asking = task({
    state: 'waiting_human',
    questions: [{ id: 'q1', question: '确认颜色？', createdAt: '2026-11-17T04:00:00Z' }],
  });
  try {
    await act(async () => root.render(
      <MistRoot>
        <XiaozhuThread tasks={[asking]} index={index} proposals={[]} {...fns()} onAnswer={onAnswer} />
      </MistRoot>,
    ));
    const input = host.querySelector('input[aria-label="回答小竹"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, '藏青');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true })));
    await act(async () => input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
    await act(async () => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(onAnswer).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer.mock.calls[0][2]).toBe('藏青');
  } finally {
    vi.useRealTimers();
  }
});

it('W98: renders XiaozhuThread with pending proposals safely outside MistWorkspaceProvider via useOptionalMistWorkspace', async () => {
  await paint(
    [task({ state: 'waiting_human', waitingProposalIds: ['p1'] })],
    fns(),
    [proposal()],
  );
  expect(host.textContent).toContain('需要你确认');
  expect(host.textContent).toContain('归档邮件 PO 确认');
});

it('W109: guards Question.send against double clicks and handles empty task name on voice continuation aria-label', async () => {
  let resolveAnswer!: () => void;
  const onAnswer = vi.fn<() => Promise<void> | void>(() => undefined);
  onAnswer.mockImplementationOnce(() => new Promise<void>(resolve => { resolveAnswer = resolve; }));
  const onVoiceTask = vi.fn();
  const asking = task({
    id: 't-q',
    name: '',
    executor: 'platform',
    conversationId: 'c_w109',
    state: 'waiting_human',
    questions: [{ id: 'q1', question: '确认交期？', askedAt: '2026-12-01T01:00:00Z' }],
  });
  await paint([asking], { ...fns(), onAnswer, onVoiceTask });

  // Empty task name -> clean aria-label without trailing 'undefined' or space
  const voiceBtn = getByRole(host, 'button', { name: '语音接续' });
  expect(voiceBtn.getAttribute('aria-label')).toBe('语音接续');

  const input = getByLabelText(host, '回答小竹') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '12月20日');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const answerBtn = getByRole(host, 'button', { name: '回答' });
  await act(async () => {
    answerBtn.click();
    answerBtn.click();
  });
  expect(onAnswer).toHaveBeenCalledTimes(1);

  // While async promise is still unresolved, another click is still blocked
  await act(async () => { answerBtn.click(); });
  expect(onAnswer).toHaveBeenCalledTimes(1);

  await act(async () => { resolveAnswer(); });
  await act(async () => { answerBtn.click(); });
  expect(onAnswer).toHaveBeenCalledTimes(2);

  // Rejecting async onAnswer releases lock after settling
  let rejectAnswer!: (err: Error) => void;
  onAnswer.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectAnswer = reject; }));
  await act(async () => { answerBtn.click(); });
  expect(onAnswer).toHaveBeenCalledTimes(3);
  await act(async () => { rejectAnswer(new Error('network error')); });
  await act(async () => { answerBtn.click(); });
  expect(onAnswer).toHaveBeenCalledTimes(4);

  // Synchronous throw releases lock immediately
  const windowErrors: string[] = [];
  const onWindowError = (event: ErrorEvent) => {
    windowErrors.push(event.error instanceof Error ? event.error.message : String(event.message));
    event.preventDefault();
  };
  window.addEventListener('error', onWindowError);
  try {
    onAnswer.mockImplementationOnce(() => { throw new Error('sync fail'); });
    await act(async () => { answerBtn.click(); });
    expect(windowErrors).toContain('sync fail');
    expect(onAnswer).toHaveBeenCalledTimes(5);
    await act(async () => { answerBtn.click(); });
    expect(onAnswer).toHaveBeenCalledTimes(6);
  } finally {
    window.removeEventListener('error', onWindowError);
  }
});

it('W109: keeps completed tasks snapshot stable under StrictMode with real typewriter animation semantics', async () => {
  const uaSpy = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0');
  const origRaf = window.requestAnimationFrame;
  const origCancelRaf = window.cancelAnimationFrame;
  let rafIdSeq = 0;
  let rafQueue = new Map<number, FrameRequestCallback>();
  let virtualNow = 1000;
  window.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = ++rafIdSeq;
    rafQueue.set(id, cb);
    return id;
  };
  window.cancelAnimationFrame = (id: number) => {
    rafQueue.delete(id);
  };
  const renderStrict = (tasks: any[]) => act(async () => root.render(
    <React.StrictMode>
      <MistRoot>
        <XiaozhuThread tasks={tasks} index={index} proposals={[]} {...fns()} />
      </MistRoot>
    </React.StrictMode>,
  ));
  try {
    const a1Done = task({ id: 'a1', conversationId: 'c_a', state: 'succeeded', result: '初始已完成内容A' });
    const a2Running = task({ id: 'a2', conversationId: 'c_a', state: 'running', result: '' });
    await renderStrict([a1Done, a2Running]);
    // Initial completed task in conv A must render full text immediately (animate=false)
    expect(host.textContent).toContain('初始已完成内容A');

    // Newly completed task in the SAME conv A should animate (not full text on frame 1)
    const a2Done = task({ id: 'a2', conversationId: 'c_a', state: 'succeeded', result: '这是一段新完成的长回复需要逐字动画播放验证。' });
    await renderStrict([a1Done, a2Done]);
    expect(host.textContent).toContain('初始已完成内容A');
    expect(host.textContent).not.toContain('这是一段新完成的长回复需要逐字动画播放验证。');
    // Flush rAF frames with monotonic virtual timestamps (>= 32ms throttle step) until typewriter finishes
    for (let i = 0; i < 40 && rafQueue.size > 0; i++) {
      const batch = [...rafQueue.values()];
      rafQueue.clear();
      virtualNow += 34;
      await act(async () => { for (const cb of batch) cb(virtualNow); });
    }
    expect(host.textContent).toContain('这是一段新完成的长回复需要逐字动画播放验证。');

    // Switch to conv B -> initial completed task in conv B renders immediately without blank flash
    const b1Done = task({ id: 'b1', conversationId: 'c_b', state: 'succeeded', result: '会话B已完成的完整历史结果' });
    await renderStrict([b1Done]);
    expect(host.textContent).toContain('会话B已完成的完整历史结果');

    // Switch back to conv A -> initial completed tasks render immediately without re-animating
    await renderStrict([a1Done, a2Done]);
    expect(host.textContent).toContain('初始已完成内容A');
    expect(host.textContent).toContain('这是一段新完成的长回复需要逐字动画播放验证。');
  } finally {
    uaSpy.mockRestore();
    window.requestAnimationFrame = origRaf;
    window.cancelAnimationFrame = origCancelRaf;
  }
});

it('Track C P0-2, P1-1 & P1-5: supports stop/release on paused & budget_exhausted, attachment retry on expired/budget_exhausted, inline batch bar for >=2 drafts, and expanded record VIEWs', async () => {
  const f = { ...fns(), onBatchConfirm: vi.fn() };
  const file = { id: 'att-1', name: 'spec.pdf', size: 120, mimeType: 'application/pdf' };
  const pausedTask = task({ id: 't-paused', name: '暂停任务', state: 'paused', canControl: true, conversationId: 'conv-1' });
  const exhaustedTask = task({ id: 't-exhaust', name: '超限任务', state: 'budget_exhausted', canControl: true, conversationId: 'conv-1', attachments: [file], checkpoint: '已达步数上限' });
  const expiredTask = task({ id: 't-expired', name: '过期任务', state: 'expired', canControl: false, conversationId: 'conv-1', attachments: [file] });
  const batchTask = task({
    id: 't-batch',
    name: '批量草稿任务',
    state: 'waiting_human',
    waitingProposalIds: ['bp-1', 'bp-2'],
    conversationId: 'conv-1',
    trail: [{ at: '', kind: 'read', label: '读取库存批次 LOT-1', ref: { type: 'stock', id: 'stk-1', label: 'LOT-1' } }],
  });
  const bp1 = proposal({ id: 'bp-1', ownerId: 'u-1', command: { type: 'development.saveDraft', payload: { values: { name: '草稿1' }, fileIds: [] } }, summary: ['保存草稿1'] });
  const bp2 = proposal({ id: 'bp-2', ownerId: 'u-1', command: { type: 'development.saveDraft', payload: { values: { name: '草稿2' }, fileIds: [] } }, summary: ['保存草稿2'] });

  await act(async () => root.render(
    <MistRoot>
      <XiaozhuThread
        tasks={[pausedTask, exhaustedTask, expiredTask, batchTask]}
        index={index}
        proposals={[bp1, bp2]}
        currentUserId="u-1"
        controls={{ 't-exhaust': { busy: false, error: '释放重试失败' } }}
        {...f}
      />
    </MistRoot>,
  ));

  // 1. paused has Stop button; budget_exhausted has "结束并释放名额" button & error; expired has NO stop button
  await act(async () => getByRole(host, 'button', { name: '停止任务 暂停任务' }).click());
  expect(f.onCancel).toHaveBeenCalledWith(expect.objectContaining({ id: 't-paused' }));
  await act(async () => getByRole(host, 'button', { name: '结束并释放名额 超限任务' }).click());
  expect(f.onCancel).toHaveBeenCalledWith(expect.objectContaining({ id: 't-exhaust' }));
  expect(host.textContent).toContain('释放重试失败');
  expect(queryByRole(host, 'button', { name: /过期任务/ })).toBeNull();

  // 2. Both budget_exhausted and expired with attachments allow retry
  const retryButtons = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="重新提问"]')];
  expect(retryButtons.length).toBeGreaterThanOrEqual(3); // paused, exhausted, expired
  await act(async () => retryButtons[1].click());
  expect(f.onRetry).toHaveBeenCalledWith(expect.objectContaining({ id: 't-exhaust' }));
  await act(async () => retryButtons[2].click());
  expect(f.onRetry).toHaveBeenCalledWith(expect.objectContaining({ id: 't-expired' }));

  // 3. Inline batch confirm bar appears for >= 2 batchable pending draft proposals
  const batchBar = host.querySelector('[data-xiaozhu-thread-batch-bar="t-batch"]');
  expect(batchBar).not.toBeNull();
  expect(batchBar!.textContent).toContain('本轮有 2 条待确认草稿');
  await act(async () => getByRole(batchBar as HTMLElement, 'button', { name: '批量确认草稿' }).click());
  expect(f.onBatchConfirm).toHaveBeenCalledExactlyOnceWith([bp1, bp2]);

  // 4. Expanded VIEW fallback routes `stock` trail ref without explicit ref.view to 'inventory'
  await act(async () => getByRole(host, 'button', { name: '办理过程' }).click());
  await act(async () => getByRole(host, 'button', { name: '读取库存批次 LOT-1' }).click());
  expect(f.onOpenRecord).toHaveBeenCalledWith('inventory', 'stk-1', undefined);
});

it('W3-A P1-4: marks write-action buttons with data-ai-sensitive="true" and resets IME composition on blur in Question input', async () => {
  const f = fns();
  const onResume = vi.fn();
  const askTask = task({ id: 't-ask', name: '待答任务', state: 'waiting_human', questions: [{ id: 'q1', question: '请补充数量', askedAt: '2026-12-21T00:00:00Z' }] });
  const pausedTask = task({ id: 't-pause', name: '暂停任务', state: 'paused' });
  const runningTask = task({ id: 't-run', name: '执行任务', state: 'running' });

  await paint([askTask, pausedTask, runningTask], { ...f, onResume });

  expect(getByRole(host, 'button', { name: '回答' }).getAttribute('data-ai-sensitive')).toBe('true');
  expect(getByRole(host, 'button', { name: '继续办理 暂停任务' }).getAttribute('data-ai-sensitive')).toBe('true');
  expect(getByRole(host, 'button', { name: '停止任务 执行任务' }).getAttribute('data-ai-sensitive')).toBe('true');

  const input = getByLabelText(host, '回答小竹') as HTMLInputElement;
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '500米');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(f.onAnswer).not.toHaveBeenCalled();

  await act(async () => {
    input.blur();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(f.onAnswer).toHaveBeenCalledWith(expect.objectContaining({ id: 't-ask' }), 'q1', '500米');
});

it('W6-B P2-2: exposes a clear Chinese disabled title hint on retry button when retryBlocked is true', async () => {
  const f = fns();
  await paint([task({ id: 't-done', state: 'succeeded', result: '已完成答复' })], { ...f, retryBlocked: true });
  const retryBtn = getByRole(host, 'button', { name: '重新提问' }) as HTMLButtonElement;
  expect(retryBtn.disabled).toBe(true);
  expect(retryBtn.title).toContain('清空当前输入');
});
