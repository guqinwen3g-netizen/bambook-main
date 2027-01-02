// @vitest-environment jsdom
import React,{act} from 'react';import {createRoot,type Root} from 'react-dom/client';import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getAllByRole,getByLabelText,getByRole,within} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {AssistantConversationProvider,useAssistantConversation} from '../../runtime/assistantConversation';
const seam=vi.hoisted(()=>({api:vi.fn(),go:vi.fn(),openAI:vi.fn()}));
vi.mock('../../runtime/workspace',()=>({mistApiRequest:(...a:any[])=>seam.api(...a),useOptionalMistWorkspace:()=>undefined}));
vi.mock('../../nav',()=>({useNav:()=>({go:seam.go,openAI:seam.openAI})}));
import {XiaozhuAutomations} from './XiaozhuAutomations';
let host:HTMLDivElement,root:Root;let rules:any[];
const rule=(o:any={})=>({id:'r1',name:'每日汇总',trigger:'daily',time:'09:00',instructions:'汇总待办',enabled:true,version:1,runs:[],...o});
const flush=()=>act(async()=>{for(let i=0;i<5;i++)await Promise.resolve();});
const paint=async()=>{await act(async()=>root.render(<MistRoot><ToastProvider><XiaozhuAutomations open onClose={()=>undefined} workspaceId="ws"/></ToastProvider></MistRoot>));await flush();};
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;sessionStorage.clear();rules=[];seam.go.mockClear();seam.openAI.mockClear();seam.api.mockReset();seam.api.mockImplementation(async(_u:string,i:any)=>{if(!i?.method||i.method==='GET')return{items:rules};if(i.method==='POST'){rules=[rule(JSON.parse(i.body))];return{item:rules[0]};}if(i.method==='PUT'){const body=JSON.parse(i.body);rules=[{...rules[0],name:body.name,trigger:body.trigger,time:body.time,instructions:body.instructions,enabled:body.enabled,version:rules[0].version+1}];return{item:rules[0]};}if(i.method==='PATCH'){rules=[{...rules[0],enabled:JSON.parse(i.body).enabled,version:rules[0].version+1}];return{item:rules[0]};}rules=[];return {removed:true};});host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
const button=(name:string)=>getByRole(document.body,'button',{name});
it('expands retained runs per rule and opens the exact older task', async () => {
  rules = [rule({runs:Array.from({length:5},(_,i)=>({at:'2026-11-07T01:00:00Z',taskId:'task-'+i,detail:'每日定时'}))})];
  await paint();
  const runButtons = () => getAllByRole(document.body,'button',{name:'查看'});
  expect(runButtons()).toHaveLength(3);
  await act(async()=>button('查看全部运行记录').click());
  expect(button('收起运行记录').getAttribute('aria-expanded')).toBe('true');
  expect(runButtons()).toHaveLength(5);
  await act(async()=>runButtons()[4].click());
  expect(seam.go).toHaveBeenCalledWith('assistant','task-4',{section:'tasks',automationId:'r1'});
  await act(async()=>button('收起运行记录').click());
  expect(runButtons()).toHaveLength(3);
});
it('creates a rule from a template and shows it',async()=>{await paint();expect(document.body.textContent).toContain('还没有规则');await act(async()=>button('新建规则').click());expect((getByLabelText(document.body,'规则名称') as HTMLInputElement).value).toBe('新邮件整理');await act(async()=>button('开启').click());await flush();const post=seam.api.mock.calls.find(([,i])=>i?.method==='POST')!;expect(JSON.parse(post[1].body)).toMatchObject({trigger:'new_mail',enabled:true});expect(document.body.textContent).toContain('收到新邮件');});
it('switches a rule off and removes it after confirmation',async()=>{rules=[rule()];await paint();await act(async()=>getByRole(document.body,'switch',{name:'开启 每日汇总'}).click());await flush();expect(JSON.parse(seam.api.mock.calls.find(([,i])=>i?.method==='PATCH')![1].body)).toEqual({enabled:false,expectedVersion:1});await act(async()=>button('删除 每日汇总').click());expect(seam.api.mock.calls.some(([,i])=>i?.method==='DELETE')).toBe(false);await act(async()=>button('取消').click());expect(seam.api.mock.calls.some(([,i])=>i?.method==='DELETE')).toBe(false);await act(async()=>button('删除 每日汇总').click());await act(async()=>button('确认删除').click());await flush();expect(seam.api.mock.calls.find(([,i])=>i?.method==='DELETE')?.[0]).toMatch(/expectedVersion=2$/);expect(document.body.textContent).toContain('还没有规则');});
it('shows why a rule stopped and opens a run',async()=>{rules=[rule({enabled:false,halted:{message:'权限已变化，请重新启用规则'},runs:[{at:'2026-11-07T01:00:00Z',taskId:'t1',detail:'每日定时'}]})];await paint();expect(document.body.textContent).toContain('权限已变化');await act(async()=>button('查看').click());expect(seam.go).toHaveBeenCalledWith('assistant','t1',{section:'tasks',automationId:'r1'});});
it('refreshes the newer rule after a stale pause or delete instead of applying either change', async()=>{
  rules=[rule()];
  seam.api.mockImplementation(async(_url:string,init?:RequestInit)=>{
    if(init?.method==='PATCH'){
      rules=[rule({version:2,time:'21:12'})];
      throw Object.assign(Error('规则已变化'),{status:409});
    }
    if(init?.method==='DELETE'){
      rules=[rule({version:3,time:'22:13'})];
      throw Object.assign(Error('规则已变化'),{status:409});
    }
    return {items:rules};
  });
  await paint();
  await act(async()=>getByRole(document.body,'switch',{name:'开启 每日汇总'}).click());
  expect(document.body.textContent).toContain('规则已更新，请核对后重试');
  expect(document.body.textContent).toContain('21:12');
  expect((getByRole(document.body,'switch',{name:'开启 每日汇总'}) as HTMLInputElement).checked).toBe(true);
  await act(async()=>button('删除 每日汇总').click());
  await act(async()=>button('确认删除').click());
  expect(seam.api.mock.calls.find(([,i])=>i?.method==='DELETE')?.[0]).toMatch(/expectedVersion=2$/);
  expect(document.body.textContent).toContain('22:13');
  expect((getByRole(document.body,'switch',{name:'开启 每日汇总'}) as HTMLInputElement).checked).toBe(true);
});
it('reports a failed save instead of closing the form',async()=>{await paint();seam.api.mockRejectedValueOnce(new Error('每人最多 20 条规则'));await act(async()=>button('新建规则').click());await act(async()=>button('开启').click());await flush();expect(document.body.textContent).toContain('每人最多 20 条规则');expect(button('取消')).toBeTruthy();});
it('restores a lost creation receipt and replays the identical request after remount',async()=>{
  const posts:any[]=[];
  seam.api.mockImplementation(async(_url:string,init?:RequestInit)=>{
    if(init?.method!=='POST')return {items:rules};
    posts.push(JSON.parse(String(init.body)));
    if(posts.length===1){rules=[rule(posts[0])];throw Object.assign(Error('连接中断'),{status:0});}
    return {item:rules[0]};
  });
  await paint();
  await act(async()=>button('新建规则').click());
  const trigger=getByLabelText(document.body,'触发条件') as HTMLSelectElement;
  await act(async()=>{
    trigger.value='daily';
    trigger.dispatchEvent(new Event('change',{bubbles:true}));
  });
  await act(async()=>button('选择时间').click());
  const timePicker=getByRole(document.body,'dialog',{name:'选择时间'});
  const timeEntry=getByLabelText(timePicker,'时间') as HTMLInputElement;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(timeEntry,'1735');
    timeEntry.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await act(async()=>getByRole(timePicker,'button',{name:'确定'}).click());
  expect((getByLabelText(document.body,'每天几点') as HTMLInputElement).value).toBe('17:35');
  await act(async()=>button('开启').click());
  expect(posts[0].time).toBe('17:35');
  expect(document.body.textContent).toContain('规则开启结果待核对');
  expect((getByLabelText(document.body,'规则名称') as HTMLInputElement).disabled).toBe(true);
  act(()=>root.unmount());root=createRoot(host);
  await paint();
  expect(posts).toHaveLength(1);
  expect((getByLabelText(document.body,'规则名称') as HTMLInputElement).value).toBe(posts[0].name);
  expect((getByLabelText(document.body,'每天几点') as HTMLInputElement).value).toBe('17:35');
  await act(async()=>button('用原请求重试').click());
  expect(posts[1]).toEqual(posts[0]);
  expect(rules).toHaveLength(1);
  expect(sessionStorage.getItem('mist.xiaozhu.rule-submission:ws')).toBeNull();
});

it('preserves user-seeded instructions when switching triggers and hides create button when canChat is false', async () => {
  await act(async () => root.render(<MistRoot><ToastProvider><XiaozhuAutomations open onClose={() => undefined} workspaceId="ws" seed="每周跟进 Nordic 订单出运" /></ToastProvider></MistRoot>));
  await flush();
  const trigger = getByLabelText(document.body, '触发条件') as HTMLSelectElement;
  await act(async () => {
    trigger.value = 'due_soon';
    trigger.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect((getByLabelText(document.body, '规则要做什么') as HTMLTextAreaElement).value).toBe('每周跟进 Nordic 订单出运');

  await act(async () => root.render(<MistRoot><ToastProvider><XiaozhuAutomations open onClose={() => undefined} workspaceId="ws" canChat={false} /></ToastProvider></MistRoot>));
  await flush();
  expect(document.body.querySelector('button[aria-label="新建规则"]')).toBeNull();
  expect(Array.from(document.body.querySelectorAll('button')).some(b => b.textContent === '新建规则')).toBe(false);
});

it('edits an existing rule and submits PUT with expectedVersion', async () => {
  rules = [rule({ id: 'r-edit', name: '每日汇总', trigger: 'daily', time: '09:00', instructions: '旧说明', version: 3 })];
  await paint();
  await act(async () => button('编辑 每日汇总').click());
  const nameInput = getByLabelText(document.body, '规则名称') as HTMLInputElement;
  const instInput = getByLabelText(document.body, '规则要做什么') as HTMLTextAreaElement;
  expect(nameInput.value).toBe('每日汇总');
  expect(instInput.value).toBe('旧说明');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, '每日风险汇总');
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(instInput, '新说明：检查全部逾期');
    instInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('保存').click());
  await flush();
  const putCall = seam.api.mock.calls.find(([, i]) => i?.method === 'PUT')!;
  expect(putCall[0]).toMatch(/\/agent-automations\/r-edit$/);
  expect(JSON.parse(putCall[1].body)).toEqual({
    name: '每日风险汇总',
    trigger: 'daily',
    time: '09:00',
    instructions: '新说明：检查全部逾期',
    enabled: true,
    expectedVersion: 3,
  });
  expect(document.body.textContent).toContain('每日风险汇总');
});

it('renders 4 trade automation presets in empty state and prefills the form on click', async () => {
  await paint();
  const presets = document.body.querySelector('[data-automation-presets]') as HTMLElement;
  expect(presets).toBeTruthy();
  for (const title of ['新邮件整理', '到账核对', '交期临近提醒', '每日工作汇总']) {
    expect(presets.textContent).toContain(title);
  }
  const duePreset = presets.querySelector('[data-automation-preset="due_soon"]') as HTMLElement;
  await act(async () => within(duePreset).getByRole('button', { name: '一键预填' }).click());
  expect((getByLabelText(document.body, '触发条件') as HTMLSelectElement).value).toBe('due_soon');
  expect((getByLabelText(document.body, '规则名称') as HTMLInputElement).value).toBe('交期临近提醒');
  expect((getByLabelText(document.body, '规则要做什么') as HTMLTextAreaElement).value).toContain('交期临近');
});

it('scrolls form into view when editing a rule, shows empty-run hint, and runs real test-run without overwriting chat draft', async () => {
  const scrollSpy = vi.fn();
  const originalScroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrollSpy;
  const onClose = vi.fn();
  let latestQuestion = '';
  let setSeedQuestion!: (v: string) => void;
  function Probe() {
    const conv = useAssistantConversation('ws');
    latestQuestion = conv.question;
    setSeedQuestion = conv.setQuestion;
    return null;
  }
  try {
    rules = [rule({ id: 'r-try', name: '交期临近提醒', trigger: 'due_soon', time: '09:00', instructions: '检查交期临近的订单风险', runs: [] })];
    seam.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url.endsWith('/agent-automations/r-try/test-run')) {
        return { item: { id: 'task-test-run-1', automationId: 'r-try', state: 'queued' } };
      }
      return { items: rules };
    });
    await act(async () => root.render(
      <MistRoot>
        <ToastProvider>
          <AssistantConversationProvider scope="ws">
            <Probe />
            <XiaozhuAutomations open onClose={onClose} workspaceId="ws" />
          </AssistantConversationProvider>
        </ToastProvider>
      </MistRoot>,
    ));
    await flush();
    await act(async () => setSeedQuestion('用户正在输入的原有草稿'));

    // 无触发历史时显示轻量提示
    expect(document.body.textContent).toContain('暂无触发记录');

    // 点击编辑自动 scrollIntoView 到表单区
    await act(async () => button('编辑 交期临近提醒').click());
    expect(scrollSpy).toHaveBeenCalled();

    // 点击「立即试跑」调用真实 test-run 接口，不覆盖用户输入草稿，关闭抽屉并跳到试跑任务追踪
    await act(async () => button('立即试跑').click());
    await flush();
    const testRunCall = seam.api.mock.calls.find(([u, i]) => i?.method === 'POST' && String(u).endsWith('/agent-automations/r-try/test-run'));
    expect(testRunCall).toBeTruthy();
    expect(latestQuestion).toBe('用户正在输入的原有草稿');
    expect(onClose).toHaveBeenCalled();
    expect(seam.go).toHaveBeenCalledWith('assistant', 'task-test-run-1', { section: 'tasks', automationId: 'r-try' });
    expect(seam.openAI).not.toHaveBeenCalled();
  } finally {
    Element.prototype.scrollIntoView = originalScroll;
  }
});

it('guards dirty drafts on close, blocks empty scheduled time, and keeps delete dialog open on failure', async () => {
  const onClose = vi.fn();
  rules = [rule({ id: 'r-del', name: '每日汇总', trigger: 'daily', time: '09:00', instructions: '汇总待办' })];
  await act(async () => root.render(<MistRoot><ToastProvider><XiaozhuAutomations open onClose={onClose} workspaceId="ws" /></ToastProvider></MistRoot>));
  await flush();

  // 打开新建并修改名称后关闭，触发未保存拦截
  await act(async () => button('新建规则').click());
  const nameInput = getByLabelText(document.body, '规则名称') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, '草稿名称');
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('取消').click());
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await act(async () => button('继续编辑').click());
  expect(onClose).not.toHaveBeenCalled();

  // 切换定时触发并清空时间后，主按钮禁用
  const trigger = getByLabelText(document.body, '触发条件') as HTMLSelectElement;
  await act(async () => {
    trigger.value = 'daily';
    trigger.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const timeInput = getByLabelText(document.body, '每天几点') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(timeInput, '');
    timeInput.dispatchEvent(new Event('input', { bubbles: true }));
    timeInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect((button('开启') as HTMLButtonElement).disabled).toBe(true);

  // 放弃更改后回到列表，删除失败时确认弹窗保持打开并展示错误
  await act(async () => button('取消').click());
  await act(async () => button('放弃更改离开').click());
  seam.api.mockImplementation(async (_u: string, i: any) => {
    if (i?.method === 'DELETE') throw new Error('删除暂未完成');
    return { items: rules };
  });
  await act(async () => button('删除 每日汇总').click());
  await act(async () => button('确认删除').click());
  await flush();
  const delDialog = getByRole(document.body, 'dialog', { name: '删除自动规则' });
  expect(delDialog.textContent).toContain('删除暂未完成');
});

it('isolates pending rule drafts by stable storageScope even when scopeKey collides across users', async () => {
  const userAPending = {
    requestId: '00000000-0000-4000-8000-000000000099',
    draft: { trigger: 'daily', name: '甲的私密规则草稿', instructions: '甲的私密指令', time: '09:00' },
  };
  sessionStorage.setItem('mist.xiaozhu.rule-submission:user-a:ws', JSON.stringify(userAPending));
  sessionStorage.setItem('mist.xiaozhu.rule-submission:shared-session:ws', JSON.stringify(userAPending));

  // User B mounts with colliding scopeKey but distinct storageScope
  await act(async () => root.render(
    <MistRoot><ToastProvider>
      <XiaozhuAutomations open onClose={() => undefined} workspaceId="ws" scopeKey="shared-session:ws" storageScope="user-b:ws" />
    </ToastProvider></MistRoot>,
  ));
  await flush();
  expect(document.body.textContent).not.toContain('甲的私密规则草稿');
  expect(document.body.textContent).not.toContain('甲的私密指令');
  expect(document.body.textContent).not.toContain('规则开启结果待核对');

  // User A sees their own pending rule draft under stable storageScope
  await act(async () => root.render(
    <MistRoot><ToastProvider>
      <XiaozhuAutomations open onClose={() => undefined} workspaceId="ws" scopeKey="shared-session:ws" storageScope="user-a:ws" />
    </ToastProvider></MistRoot>,
  ));
  await flush();
  expect((getByLabelText(document.body, '规则名称') as HTMLInputElement).value).toBe('甲的私密规则草稿');
  expect(document.body.textContent).toContain('规则开启结果待核对');
});

it('stops polling after readDenied, guards dirty draft against seed overwrite, and rejects invalid time 25:99', async () => {
  vi.useFakeTimers();
  try {
    // 1. readDenied stops periodic polling
    seam.api.mockRejectedValue(Object.assign(new Error('无权限'), { status: 403 }));
    await act(async () => root.render(
      <MistRoot><ToastProvider>
        <XiaozhuAutomations open onClose={() => undefined} workspaceId="ws-denied" />
      </ToastProvider></MistRoot>,
    ));
    await flush();
    const callsAfterDenied = seam.api.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(30_000); });
    await flush();
    expect(seam.api.mock.calls.length).toBe(callsAfterDenied);

    // 2. Dirty draft is not overwritten directly when seed changes; unsaved guard prompts
    seam.api.mockReset();
    seam.api.mockResolvedValue({ items: [] });
    await act(async () => root.render(
      <MistRoot><ToastProvider>
        <XiaozhuAutomations open onClose={() => undefined} workspaceId="ws-seed" seed="初始指令" />
      </ToastProvider></MistRoot>,
    ));
    await flush();
    const nameInput = getByLabelText(document.body, '规则名称') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(nameInput, '我手动修改的草稿');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => root.render(
      <MistRoot><ToastProvider>
        <XiaozhuAutomations open onClose={() => undefined} workspaceId="ws-seed" seed="新的外部指令" />
      </ToastProvider></MistRoot>,
    ));
    await flush();
    expect((getByLabelText(document.body, '规则名称') as HTMLInputElement).value).toBe('我手动修改的草稿');
    expect(document.body.textContent).toContain('离开此页面？');

    // 3. Invalid time 25:99 keeps submit button disabled
    const timeInput = getByLabelText(document.body, '每天几点') as HTMLInputElement;
    await act(async () => {
      setter.call(timeInput, '25:99');
      timeInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submitBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === '开启') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('W4-B P1-5: displays diagnostic status fields, guards newRule with unsaved dialog when dirty, and closes drawer when opening a run', async () => {
  const onClose = vi.fn();
  rules = [rule({
    id: 'r-diag',
    name: '到账巡检',
    trigger: 'new_receipt',
    dayCount: 3,
    dayLimit: 24,
    failureCount: 2,
    nextRunHint: '退避至 14:35 后重试',
    lastSkip: { at: '2026-12-22T06:30:00Z', code: 'BACKOFF', message: '失败退避中，稍后重试' },
    runs: [{ at: '2026-12-22T01:00:00Z', taskId: 'task-diag-1', detail: '1 笔新到账' }],
  })];
  await act(async () => root.render(
    <MistRoot><ToastProvider><XiaozhuAutomations open onClose={onClose} workspaceId="ws" /></ToastProvider></MistRoot>,
  ));
  await flush();

  // Diagnostic metadata visible in list
  expect(document.body.textContent).toContain('今日 3/24');
  expect(document.body.textContent).toContain('退避至 14:35 后重试');
  expect(document.body.textContent).toContain('连续失败 2 次');
  expect(document.body.textContent).toContain('失败退避中，稍后重试');

  // Clicking "查看" on run history closes drawer and navigates to exact task
  await act(async () => button('查看').click());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(seam.go).toHaveBeenCalledWith('assistant', 'task-diag-1', { section: 'tasks', automationId: 'r-diag' });

  // Dirty form guarded by unsaved.guard when newRule prop increments
  await act(async () => button('新建规则').click());
  const nameInput = getByLabelText(document.body, '规则名称') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, '未保存草稿');
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => root.render(
    <MistRoot><ToastProvider><XiaozhuAutomations open onClose={onClose} workspaceId="ws" newRule={1} /></ToastProvider></MistRoot>,
  ));
  await flush();
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await act(async () => button('继续编辑').click());
  expect((getByLabelText(document.body, '规则名称') as HTMLInputElement).value).toBe('未保存草稿');
});

it('W6-B: uses 「自动规则」 drawer title and shows LoadingRows skeleton while initial rules are loading', async () => {
  let resolveLoad!: (value: { items: typeof rules }) => void;
  seam.api.mockImplementation(() => new Promise(resolve => { resolveLoad = resolve; }));

  await act(async () => root.render(
    <MistRoot><ToastProvider>
      <XiaozhuAutomations open onClose={() => undefined} workspaceId="ws-loading" />
    </ToastProvider></MistRoot>,
  ));

  const drawer = getByRole(document.body, 'dialog', { name: '自动规则' });
  expect(drawer).toBeTruthy();
  const loadingStatus = drawer.querySelector('[role="status"][aria-busy="true"]');
  expect(loadingStatus).not.toBeNull();
  expect(loadingStatus!.getAttribute('aria-label')).toBe('正在读取自动规则');

  await act(async () => {
    resolveLoad({ items: [] });
  });
  await flush();
  expect(drawer.querySelector('[role="status"][aria-busy="true"]')).toBeNull();
  expect(drawer.textContent).toContain('还没有规则');
});
