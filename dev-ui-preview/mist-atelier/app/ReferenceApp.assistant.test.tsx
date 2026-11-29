import { uiText } from '../../../services/interfaceLanguage';
import { writeDevice } from '../../../services/devicePreferences';
// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getByRole,queryByRole} from '@testing-library/dom';
import {createMistState} from '../../../server/src/shared/mistWorkspace';
const bridge=vi.hoisted(()=>({workspace:null as any,sessionKey:'session-a',canAsk:true,fetch:vi.fn(),activity:vi.fn()}));
vi.mock('./runtime/auth',()=>({MistSessionProvider:({children}:any)=>children,useMistSession:()=>({status:'authenticated',sessionKey:bridge.sessionKey,user:{id:bridge.sessionKey,displayName:'Test user',email:'test@example.test',roles:['sales'],permissions:['*'],roleLabels:[]},hasRole:()=>false,hasPermission:()=>bridge.canAsk,canAccessView:()=>true})}));
vi.mock('./runtime/workspace',()=>({MistWorkspaceProvider:({children}:any)=>children,useMistWorkspace:()=>bridge.workspace,mistApiRequest:bridge.activity}));
vi.mock('../../../services/apiService',()=>({apiService:{getAuthHeaders:()=>({'X-Test-Auth':'authenticated'})}}));
vi.mock('./runtime/reviews',()=>({MistReviewButton:()=>null,MistReviewProvider:({children}:{children:React.ReactNode})=>children,useOptionalMistReviews:()=>null}));
vi.mock('./pages/HomePage',()=>({HomePage:()=>null}));
vi.mock('./pages/OrderDetailPage',()=>({OrderDetailPage:()=>null}));
vi.mock('./pages/modules/FulfillmentPages',()=>({FULFILLMENT_PAGES:{}}));
vi.mock('./pages/modules/MarketPages',()=>({MARKET_PAGES:{}}));
vi.mock('./pages/modules/PlatformPages',()=>({PLATFORM_PAGES:{}}));
import {ReferenceApp} from './ReferenceApp';
let root:Root|undefined,host:HTMLDivElement;const originalScroll=HTMLElement.prototype.scrollTo;
const response=(body:unknown,ok=true)=>({ok,json:async()=>
  (body as {mode?:unknown})?.mode==='read_only' ? {contextToken:crypto.randomUUID(),...body as object} : body});
function workspace(id='workspace-a',code='SO-ONE'){let i=0;const state=createMistState({id:()=>`drawer-${++i}`,now:'2026-10-13T00:00:00Z',actorName:'Test'},'empty');state.orders.push({id:'order-a',code,customer:'Fixture customer',state:'Open',currency:'USD',amount:10} as any);return{state,workspace:{id,name:'Test workspace',revision:2},workspaces:[],error:'',loading:false,saving:false,pending:null,run:vi.fn(),refresh:vi.fn()};}
beforeEach(()=>{localStorage.removeItem('bambook.device.locale');(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;bridge.workspace=workspace();bridge.sessionKey='session-a';bridge.canAsk=true;bridge.fetch.mockReset();vi.stubGlobal('fetch',(url:unknown,init?:RequestInit)=>url==='/api/hr/teams/mine'?Promise.resolve({ok:true,json:async()=>({ok:true,teams:[]})}):bridge.fetch(url,init));vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){},removeEventListener(){}}));HTMLElement.prototype.scrollTo=vi.fn();history.replaceState(null,'','/?intro=0&theme=light&view=orders/detail&id=order-a');});
beforeEach(()=>{
  sessionStorage.clear();
  bridge.activity.mockReset().mockImplementation(async (url:string, init?:RequestInit) => url.endsWith('/history-access')
    ? { allowedTokens: JSON.parse(String(init?.body)).tokens } : { items:[] });
});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();localStorage.removeItem('bambook.device.locale');HTMLElement.prototype.scrollTo=originalScroll;vi.unstubAllGlobals();vi.restoreAllMocks();});
async function mount(){
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<ReferenceApp/>));
  await act(async()=>{await import('./WorkspaceApp');});
}
async function open(){await act(async()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',metaKey:true,bubbles:true,cancelable:true})));return getByRole(document.body,'dialog',{name:uiText('小竹')});}
async function click(button:HTMLElement){await act(async()=>button.click());}
it('counts down an authorized model retry until due and switches only when work really starts',async()=>{
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-11-29T04:00:00Z'));
    vi.spyOn(document,'hidden','get').mockReturnValue(false);
    const retryAt=new Date(Date.now()+5000).toISOString();
    const waiting={id:'task-a',name:'核对采购附件',state:'queued',retrying:true,executionIssue:{code:'model_timeout',retryAt}};
    bridge.activity.mockResolvedValue({items:[waiting]});
    await mount();
    const card=host.querySelector<HTMLButtonElement>('.mist-side-ai')!;
    expect(card.textContent).toContain('模型响应超时，等待重试');
    expect(getByRole(card,'timer').textContent).toContain('最早 5 秒后重试');
    await act(async()=>vi.advanceTimersByTimeAsync(5000));
    expect(queryByRole(card,'timer')).toBeNull();
    expect(card.textContent).toContain('等待重试');
    bridge.activity.mockResolvedValue({items:[{...waiting,state:'running',executionStage:'model',executionStageSince:new Date().toISOString()}]});
    await act(async()=>window.dispatchEvent(new Event('bambook:agent-task-update')));
    expect(card.textContent).toContain('正在重试模型');
    expect(getByRole(card,'timer').textContent).not.toContain('最早');
  }finally{vi.useRealTimers();}
});
it('uses the activity server time for retry and elapsed timers despite device clock changes',async()=>{
  vi.useFakeTimers();
  try{
    const observedAt=Date.parse('2026-11-29T04:00:00Z');
    vi.setSystemTime(observedAt+86_400_000);
    vi.spyOn(document,'hidden','get').mockReturnValue(false);
    let elapsed=200;
    vi.spyOn(performance,'now').mockImplementation(()=>elapsed);
    const task={id:'task-a',name:'核对采购附件',state:'queued',retrying:true,
      executionIssue:{code:'model_timeout',retryAt:new Date(observedAt+5000).toISOString()}};
    bridge.activity.mockResolvedValue({items:[task],observedAt});
    await mount();
    const card=host.querySelector<HTMLButtonElement>('.mist-side-ai')!;
    expect(getByRole(card,'timer').textContent).toContain('最早 5 秒后重试');
    vi.setSystemTime(observedAt-86_400_000);
    elapsed+=1000;
    await act(async()=>vi.advanceTimersByTimeAsync(1000));
    expect(getByRole(card,'timer').textContent).toContain('最早 4 秒后重试');

    bridge.activity.mockResolvedValue({items:[{...task,state:'running',executionStage:'model',
      executionStageSince:new Date(observedAt-2000).toISOString()}],observedAt:observedAt+1000});
    await act(async()=>window.dispatchEvent(new Event('bambook:agent-task-update')));
    expect(getByRole(card,'timer').textContent).toContain('3 秒');
  }finally{vi.useRealTimers();}
});

it('shows live activity in the sidebar, opens its original task, and hides after completion', async () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const task = { id:'task-a', name:'核对采购附件', state:'running', executionStage:'tool', currentStep:'读取附件' };
  const change = () => act(async () => window.dispatchEvent(new Event('bambook:agent-task-update')));
  const card = () => host.querySelector<HTMLButtonElement>('.mist-side-ai');
  await mount();
  expect(card()).toBeNull();
  expect(bridge.activity).toHaveBeenCalledWith('/api/mist/workspaces/workspace-a/personal-agent/activity', expect.objectContaining({cache:'no-store'}));
  bridge.activity.mockResolvedValue({items:[task]});
  await change();
  expect(card()?.textContent).toContain('核对采购附件');
  expect(card()?.textContent).toContain('读取附件');
  const executionStageSince = new Date(Date.now()-30_000).toISOString();
  bridge.activity.mockResolvedValue({items:[{...task,executionStage:'model',executionStageSince}]});
  await change();
  expect(card()?.textContent).toContain('正在等待模型');
  const modelTimer = getByRole(card()!,'timer');
  expect(Number(modelTimer.textContent?.match(/\d+/)?.[0])).toBeGreaterThanOrEqual(30);
  expect(modelTimer.closest('[aria-live="polite"]')).toBeNull();
  const modelFallbackSince = new Date().toISOString();
  bridge.activity.mockResolvedValue({items:[{...task,executionStage:'model',executionStageSince,modelFallbackSince}]});
  await change();
  expect(card()?.textContent).toContain('正在等待备用模型');
  expect(Number(getByRole(card()!,'timer').textContent?.match(/\d+/)?.[0])).toBeLessThan(30);
  bridge.activity.mockResolvedValue({items:[{...task,executionStage:'model',executionStageSince,modelFallbackSince,runnerStatus:'heartbeat_stale'}]});
  await change();
  expect(card()?.textContent).toContain('执行进度暂未更新');
  expect(card()?.textContent).not.toContain('正在等待备用模型');
  expect(queryByRole(card()!,'timer')).toBeNull();
  bridge.activity.mockResolvedValue({items:[{...task,state:'queued',waitingForModelQuota:true,retrying:true}]});
  await change();
  expect(card()?.textContent).toContain('等待模型额度');
  expect(card()?.textContent).not.toContain('等待模型重试');
  expect(queryByRole(card()!,'timer')).toBeNull();
  await click(card()!);
  expect(Object.fromEntries(new URLSearchParams(location.search))).toMatchObject({view:'assistant',id:'task-a',section:'task-origin'});
  bridge.activity.mockResolvedValue({items:[]});
  await change();
  expect(card()).toBeNull();
});
it('opens each visible current task from the sidebar when multiple tasks are active', async () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const reading = { id:'task-reading', name:'核对采购附件', state:'running', executionStage:'tool', currentStep:'读取附件' };
  const queued = { id:'task-queued', name:'整理出运明细', state:'queued' };
  const change = () => act(async () => window.dispatchEvent(new Event('bambook:agent-task-update')));
  const card = () => host.querySelector<HTMLButtonElement>('.mist-side-ai')!;
  bridge.activity.mockResolvedValue({items:[reading,queued]});
  await mount();
  expect(card().textContent).toContain('查看 2 项任务');
  await click(card());
  const drawer = getByRole(document.body,'dialog',{name:'小竹任务'});
  expect(drawer.textContent).toContain('读取附件');
  expect(drawer.textContent).toContain('待执行');
  await click(getByRole(drawer,'button',{name:'打开任务 整理出运明细'}));
  expect(Object.fromEntries(new URLSearchParams(location.search)))
    .toMatchObject({view:'assistant',id:'task-queued',section:'task-origin'});
  expect(queryByRole(document.body,'dialog',{name:'小竹任务'})).toBeNull();

  await click(card());
  bridge.activity.mockResolvedValue({items:[]});
  await change();
  expect(card()).toBeNull();
  expect(queryByRole(document.body,'dialog',{name:'小竹任务'})).toBeNull();
  bridge.activity.mockResolvedValue({items:[reading]});
  await change();
  expect(queryByRole(document.body,'dialog',{name:'小竹任务'})).toBeNull();
  await click(card());
  expect(new URLSearchParams(location.search).get('id')).toBe('task-reading');
});

it.each(['503', 'offline', 'hidden'])('restores the open task drawer after %s using only freshly authorized tasks', async interruption => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const first = {id:'first', name:'核对采购附件', state:'running'};
  const removed = {id:'removed', name:'整理出运明细', state:'queued'};
  const drawer = () => getByRole(document.body, 'dialog', {name:'小竹任务'});
  const notify = () => window.dispatchEvent(new Event('bambook:agent-task-update'));
  bridge.activity.mockResolvedValue({items:[first,removed]});
  await mount();
  await click(host.querySelector<HTMLButtonElement>('.mist-side-ai')!);
  expect(getByRole(drawer(),'button',{name:'打开任务 整理出运明细'})).toBeTruthy();

  await act(async () => {
    if (interruption === '503') {
      bridge.activity.mockRejectedValueOnce(Object.assign(new Error('状态暂不可读'),{status:503}));
      notify();
    } else if (interruption === 'offline') {
      online.mockReturnValue(false);
      window.dispatchEvent(new Event('offline'));
    } else {
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  expect(host.querySelector('.mist-side-ai')).toBeNull();
  expect(drawer().textContent).not.toMatch(/核对采购附件|整理出运明细/);
  expect(queryByRole(drawer(),'button',{name:/打开任务/})).toBeNull();
  expect(getByRole(drawer(),'status').textContent).toBe('任务状态暂不可用');

  bridge.activity.mockResolvedValue({items:[first]});
  await act(async () => {
    if (interruption === '503') notify();
    else if (interruption === 'offline') {
      online.mockReturnValue(true);
      window.dispatchEvent(new Event('online'));
    } else {
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  expect(drawer().textContent).not.toContain('整理出运明细');
  await click(getByRole(drawer(),'button',{name:'打开任务 核对采购附件'}));
  expect(Object.fromEntries(new URLSearchParams(location.search)))
    .toMatchObject({view:'assistant',id:'first',section:'task-origin'});
});

it.each(['denied','company','account','permission'])('closes the open task drawer when %s invalidates its context', async barrier => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const items = [{id:'first',name:'核对采购附件',state:'running'},{id:'second',name:'整理出运明细',state:'queued'}];
  const drawer = () => queryByRole(document.body, 'dialog', {name:'小竹任务'});
  const notify = () => window.dispatchEvent(new Event('bambook:agent-task-update'));
  bridge.activity.mockResolvedValue({items});
  await mount();
  await click(host.querySelector<HTMLButtonElement>('.mist-side-ai')!);
  expect(drawer()).toBeTruthy();

  await act(async () => {
    if (barrier === 'denied') {
      bridge.activity.mockRejectedValueOnce(Object.assign(new Error('无权访问'),{status:403}));
      notify();
    } else if (barrier === 'permission') {
      bridge.canAsk = false;
      root!.render(<ReferenceApp/>);
    } else {
      if (barrier === 'company') bridge.workspace = workspace('workspace-b');
      else bridge.sessionKey = 'session-b';
      root!.render(<ReferenceApp/>);
    }
  });
  expect(drawer()).toBeNull();
  if (barrier === 'company' || barrier === 'account' || barrier === 'permission') {
    bridge.workspace = workspace();
    bridge.sessionKey = 'session-a';
    bridge.canAsk = true;
    await act(async () => root!.render(<ReferenceApp/>));
  }
  await act(async () => { notify(); });
  expect(host.querySelector('.mist-side-ai')).toBeTruthy();
  expect(drawer()).toBeNull();
});

it('rechecks a timed-out activity read promptly once without showing the stale stage', async () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const task = {id:'task-a',name:'核对采购附件',state:'running',executionStage:'model'};
  bridge.activity.mockResolvedValue({items:[task]});
  vi.useFakeTimers();
  try {
    await mount();
    const card = () => host.querySelector('.mist-side-ai');
    expect(card()?.textContent).toContain('正在等待模型');
    bridge.activity.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => window.dispatchEvent(new Event('bambook:agent-task-update')));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(card()).toBeNull();
    expect(bridge.activity).toHaveBeenCalledTimes(2);

    bridge.activity.mockResolvedValue({items:[{...task,executionStage:'tool',currentStep:'读取附件'}]});
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(bridge.activity).toHaveBeenCalledTimes(3);
    expect(card()?.textContent).toContain('读取附件');
  } finally { vi.useRealTimers(); }
});

it.each([403,429,503])('uses the normal idle interval after denial, throttling, or a second failure (%i)', async status => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  bridge.activity.mockResolvedValue({items:[{id:'task-a',name:'核对采购附件',state:'running'}]});
  vi.useFakeTimers();
  try {
    await mount();
    bridge.activity.mockRejectedValue(Object.assign(new Error('状态暂不可读'),{status}));
    await act(async () => window.dispatchEvent(new Event('bambook:agent-task-update')));
    expect(host.querySelector('.mist-side-ai')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    const requests = status===503 ? 3 : 2;
    expect(bridge.activity).toHaveBeenCalledTimes(requests);
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(bridge.activity).toHaveBeenCalledTimes(requests);
    expect(host.querySelector('.mist-side-ai')).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('hides offline activity immediately and shows only the fresh result on reconnect', async () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const task = { id:'task-a', name:'核对采购附件', state:'running', executionStage:'model' };
  bridge.activity.mockResolvedValue({ items: [task] });
  await mount();
  const card = () => host.querySelector('.mist-side-ai');
  expect(card()?.textContent).toContain('正在等待模型');
  let finishOld: (value: unknown) => void = () => {};
  bridge.activity.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
  await act(async () => window.dispatchEvent(new Event('bambook:agent-task-update')));
  const oldSignal = bridge.activity.mock.lastCall?.[1]?.signal as AbortSignal;

  online.mockReturnValue(false);
  await act(async () => window.dispatchEvent(new Event('offline')));
  expect(oldSignal.aborted).toBe(true);
  expect(card()).toBeNull();
  await act(async () => window.dispatchEvent(new Event('bambook:agent-task-update')));
  expect(bridge.activity).toHaveBeenCalledTimes(2);

  online.mockReturnValue(true);
  bridge.activity.mockResolvedValue({ items: [{ ...task, state:'queued', retrying:true }] });
  await act(async () => window.dispatchEvent(new Event('online')));
  expect(bridge.activity).toHaveBeenCalledTimes(3);
  expect(card()?.textContent).toContain('等待模型重试');
  await act(async () => finishOld({ items: [task] }));
  expect(card()?.textContent).toContain('等待模型重试');
});
it.each(['offline','hidden'])('quickly recovers active sidebar work after %s and a failed fresh read',async barrier=>{
  const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
  const online=vi.spyOn(navigator,'onLine','get').mockReturnValue(true);
  const task={id:'task-a',name:'核对采购附件',state:'running',executionStage:'model'};
  bridge.activity.mockResolvedValue({items:[task]});
  vi.useFakeTimers();
  try{
    await mount();
    const card=()=>host.querySelector('.mist-side-ai');
    expect(card()?.textContent).toContain('正在等待模型');
    bridge.activity.mockImplementationOnce(()=>new Promise(()=>{}));
    await act(async()=>window.dispatchEvent(new Event('bambook:agent-task-update')));
    const signal=bridge.activity.mock.lastCall?.[1]?.signal as AbortSignal;
    const setSuspended=(suspended:boolean)=>{
      if(barrier==='offline'){
        online.mockReturnValue(!suspended);
        window.dispatchEvent(new Event(suspended?'offline':'online'));
      }else{
        hidden.mockReturnValue(suspended);
        document.dispatchEvent(new Event('visibilitychange'));
      }
    };
    await act(async()=>setSuspended(true));
    expect(signal.aborted).toBe(true);
    expect(card()).toBeNull();
    bridge.activity.mockRejectedValueOnce(Object.assign(new Error('状态暂不可读'),{status:503}));
    bridge.activity.mockResolvedValue({items:[{...task,executionStage:'tool',currentStep:'读取附件'}]});
    await act(async()=>setSuspended(false));
    expect(bridge.activity).toHaveBeenCalledTimes(3);
    expect(card()).toBeNull();
    await act(async()=>vi.advanceTimersByTimeAsync(2500));
    expect(bridge.activity).toHaveBeenCalledTimes(4);
    expect(card()?.textContent).toContain('读取附件');
  }finally{vi.useRealTimers();}
});

it('discards an activity response from a previous workspace before rendering the new sidebar', async () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  let complete!: (value: unknown) => void;
  bridge.activity.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  await mount();
  const signal = bridge.activity.mock.calls[0][1].signal as AbortSignal;
  bridge.workspace = workspace('workspace-b', 'SO-TWO');
  await act(async () => root!.render(<ReferenceApp/>));
  expect(signal.aborted).toBe(true);
  await act(async () => complete({items:[{id:'old-task',name:'原公司的任务',state:'running'}]}));
  expect(host.querySelector('.mist-side-ai')).toBeNull();
  expect(bridge.activity).toHaveBeenCalledWith('/api/mist/workspaces/workspace-b/personal-agent/activity', expect.anything());
});
async function send(question:string){const drawer=getByRole(document.body,'dialog',{name:uiText('小竹')}),field=getByRole(drawer,'textbox',{name:uiText('输入问题')}) as HTMLTextAreaElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,question);field.dispatchEvent(new Event('input',{bubbles:true}));});await click(getByRole(drawer,'button',{name:uiText('发送')}));}
it('keeps the original drawer and local overview without an automatic model request',async()=>{await mount();const drawer=await open();expect(drawer.textContent).not.toContain('本地记录查询');expect(drawer.textContent).not.toContain('尚未连接模型服务');expect(bridge.fetch).not.toHaveBeenCalled();expect(queryByRole(drawer,'button',{name:'完整版'})).not.toBeNull();});
it('sends no record by default, only the explicit question and bounded history',async()=>{bridge.fetch.mockResolvedValue(response({mode:'read_only',text:'Review this suggestion.',revision:2,sources:[]}));await mount();await open();await send('What should happen next?');expect(bridge.fetch).toHaveBeenCalledTimes(1);const [path,init]=bridge.fetch.mock.calls[0];expect(path).toBe('/api/mist/workspaces/workspace-a/assistant');expect(JSON.parse(init.body)).toEqual({message:'What should happen next?',history:[],sourceIds:[]});expect(init.headers['X-Test-Auth']).toBe('authenticated');expect(document.body.textContent).toContain('Review this suggestion.');expect(bridge.workspace.run).not.toHaveBeenCalled();});
it('includes the current order only after selection and opens its returned source',async()=>{bridge.fetch.mockResolvedValue(response({mode:'read_only',text:'Selected-source reply.',revision:2,sources:[{id:'orders:order-a',entityId:'order-a',label:'SO-ONE',view:'orders/detail'}]}));await mount();const drawer=await open();await click(getByRole(drawer,'button',{name:'引用当前来源：SO-ONE'}));await send('Review this order.');expect(JSON.parse(bridge.fetch.mock.calls[0][1].body).sourceIds).toEqual(['orders:order-a']);await click(getByRole(drawer,'button',{name:'SO-ONE'}));expect(new URLSearchParams(location.search).get('view')).toBe('orders/detail');expect(new URLSearchParams(location.search).get('id')).toBe('order-a');});
it('keeps a failed question with retry and never claims a business write',async()=>{bridge.fetch.mockResolvedValueOnce(response({error:{message:'Server model unavailable'}},false)).mockResolvedValueOnce(response({mode:'read_only',text:'Retried suggestion.',revision:2,sources:[]}));await mount();const drawer=await open();await send('Keep this question.');expect(drawer.textContent).toContain('Keep this question.');expect(drawer.textContent).toContain('Server model unavailable');await click(getByRole(drawer,'button',{name:'重试此问题'}));expect(JSON.parse(bridge.fetch.mock.calls[1][1].body).message).toBe('Keep this question.');expect(drawer.textContent).toContain('Retried suggestion.');expect(bridge.workspace.run).not.toHaveBeenCalled();});
it('retries the same drawer question once with its original business reference', async () => {
  let complete:(reply:unknown)=>void=()=>{};
  bridge.fetch.mockResolvedValueOnce(response({error:{message:'模拟模型暂不可用'}},false))
    .mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
  await mount();
  const drawer=await open();
  await click(getByRole(drawer,'button',{name:'引用当前来源：SO-ONE'}));
  await send('核对原始交期');
  const retry=getByRole(drawer,'button',{name:'重试此问题'});
  await act(async()=>{retry.click();retry.click();});
  expect(bridge.fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(bridge.fetch.mock.calls[1][1].body)).toEqual(JSON.parse(bridge.fetch.mock.calls[0][1].body));
  expect(drawer.textContent?.match(/核对原始交期/g)).toHaveLength(1);
  await act(async()=>complete(response({mode:'read_only',text:'已重新核对原始交期',revision:2,sources:[]})));
  expect(drawer.textContent).toContain('已重新核对原始交期');
  expect(queryByRole(drawer,'button',{name:'重试此问题'})).toBeNull();
});

it('opens the failed drawer question as an unsent read-only draft without releasing a new request', async () => {
  bridge.fetch.mockResolvedValueOnce(response({error:{message:'模拟查询失败'}},false));
  await mount();
  const drawer=await open();
  await click(getByRole(drawer,'button',{name:'引用当前来源：SO-ONE'}));
  await send('继续核对未完成的问题');
  await click(getByRole(drawer,'button',{name:'完整版'}));
  expect(new URLSearchParams(location.search).get('section')).toBe('read-only');
  expect(bridge.fetch).toHaveBeenCalledTimes(1);
  const again=await open();
  expect(again.textContent).not.toContain('继续核对未完成的问题');
});
it('moves the unsent drawer draft to the full read-only route without posting it', async () => {
  await mount();
  const drawer=await open();
  await click(getByRole(drawer,'button',{name:'引用当前来源：SO-ONE'}));
  const field=getByRole(drawer,'textbox',{name:'输入问题'}) as HTMLTextAreaElement;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,'尚未发送的订单问题');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await click(getByRole(drawer,'button',{name:'完整版'}));
  expect(new URLSearchParams(location.search).get('section')).toBe('read-only');
  expect(bridge.fetch).not.toHaveBeenCalled();
  const again=await open();
  expect((getByRole(again,'textbox',{name:'输入问题'}) as HTMLTextAreaElement).value).toBe('');
});

it('keeps the failed question in the drawer when its source is no longer visible', async () => {
  bridge.fetch.mockResolvedValueOnce(response({error:{message:'模拟查询失败'}},false));
  await mount();
  const drawer=await open();
  await click(getByRole(drawer,'button',{name:'引用当前来源：SO-ONE'}));
  await send('带来源的失败问题');
  bridge.workspace={...bridge.workspace,state:{...bridge.workspace.state,orders:[]}};
  await act(async()=>root!.render(<ReferenceApp/>));
  await click(getByRole(drawer,'button',{name:'完整版'}));
  expect(bridge.fetch).toHaveBeenCalledTimes(1);
  const again=await open();
  expect(again.textContent).toContain('带来源的失败问题');
});

it('rejects a returned source whose entity differs from the requested source',async()=>{bridge.fetch.mockResolvedValue(response({mode:'read_only',text:'Mismatched response',revision:2,sources:[{id:'orders:order-a',entityId:'other-order',label:'Wrong order',view:'orders/detail'}]}));await mount();const drawer=await open();await click(getByRole(drawer,'button',{name:'引用当前来源：SO-ONE'}));await send('Review source');expect(drawer.textContent).toContain('助手响应格式无效');expect(drawer.textContent).not.toContain('Mismatched response');expect(queryByRole(drawer,'button',{name:'Wrong order'})).toBeNull();});
it.each(['workspace','identity'])('aborts and discards an old answer after a %s change',async kind=>{let finish!:(value:any)=>void;bridge.fetch.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));await mount();await open();await send('Old private question');const signal=bridge.fetch.mock.calls[0][1].signal as AbortSignal;if(kind==='workspace')bridge.workspace=workspace('workspace-b','SO-TWO');else bridge.sessionKey='session-b';await act(async()=>root!.render(<ReferenceApp/>));expect(signal.aborted).toBe(true);await act(async()=>finish(response({mode:'read_only',text:'Old private answer',revision:2,sources:[]})));await open();expect(document.body.textContent).not.toContain('Old private answer');expect(document.body.textContent).not.toContain('Old private question');});
it('does not expose an assistant or send model requests without ai permission',async()=>{bridge.canAsk=false;await mount();await act(async()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',metaKey:true,bubbles:true,cancelable:true})));expect(queryByRole(document.body,'dialog',{name:uiText('小竹')})).toBeNull();expect(queryByRole(document.body,'button',{name:uiText('问小竹')})).toBeNull();expect(bridge.fetch).not.toHaveBeenCalled();});
it('provides the full assistant page without replacing the drawer trigger',async()=>{await mount();const drawer=await open();await click(getByRole(drawer,'button',{name:'完整版'}));expect(new URLSearchParams(location.search).get('view')).toBe('assistant');expect(queryByRole(document.body,'dialog',{name:uiText('小竹')})).toBeNull();await open();expect(queryByRole(document.body,'dialog',{name:uiText('小竹')})).not.toBeNull();});

it('carries only verified drawer replies into follow-ups and preserves the receipt on expansion', async () => {
  bridge.fetch.mockResolvedValueOnce(response({mode:'read_only',text:'旧订单答复',revision:2,sources:[],contextToken:'old-token'}))
    .mockResolvedValueOnce(response({mode:'read_only',text:'有效追问结果',revision:2,sources:[],contextToken:'next-token'}))
    .mockResolvedValueOnce(response({mode:'read_only',text:'本轮结果',revision:3,sources:[],contextToken:'fresh-token'}));
  await mount();
  const drawer = await open();
  await send('先核对这张订单');
  await send('继续上一轮');
  expect(JSON.parse(bridge.fetch.mock.calls[1][1].body).history).toEqual([
    {role:'user',content:'先核对这张订单'}, {role:'assistant',content:'旧订单答复',contextToken:'old-token'},
  ]);
  bridge.activity.mockImplementation(async (url:string, init?:RequestInit) => url.endsWith('/history-access')
    ? {allowedTokens:JSON.parse(String(init?.body)).tokens.filter((token:string)=>token==='fresh-token')} : {items:[]});
  bridge.workspace = {...bridge.workspace, workspace:{...bridge.workspace.workspace,revision:3}};
  await act(async()=>root!.render(<ReferenceApp/>));
  expect(drawer.textContent).not.toContain('旧订单答复');
  await send('核对本轮');
  expect(JSON.parse(bridge.fetch.mock.calls[2][1].body).history).toEqual([]);
  await click(getByRole(drawer,'button',{name:'完整版'}));
  expect(new URLSearchParams(location.search).get('section')).toBe('read-only');
  const shared=JSON.parse(sessionStorage.getItem('mist.assistant.conversation:session-a:workspace-a')!);
  expect(shared.messages).toHaveLength(6);
  expect(shared.messages.slice(-2)).toEqual([{role:'user',content:'核对本轮'},expect.objectContaining({
    role:'assistant',content:'本轮结果',contextToken:'fresh-token',revision:3,sources:[],
  })]);
});

it('passes the current device language on every question without saving company settings',async()=>{bridge.fetch.mockResolvedValue(response({mode:'read_only',text:'Short answer.',revision:2,sources:[]}));writeDevice('locale','en-US');await mount();await open();await send('First question');expect(bridge.fetch.mock.calls[0][1].headers['X-Bambook-Locale']).toBe('en-US');await act(async()=>writeDevice('locale','zh-CN'));await send('Second question');const body=JSON.parse(bridge.fetch.mock.calls[1][1].body);expect(bridge.fetch.mock.calls[1][1].headers['X-Bambook-Locale']).toBe('zh-CN');expect(body).not.toHaveProperty('locale');expect(body.history).toContainEqual({role:'assistant',content:'Short answer.',contextToken:expect.any(String)});expect(bridge.workspace.run).not.toHaveBeenCalled();});

it('sends the resolved device language to AI and follows a system language change',async()=>{const languages=vi.spyOn(navigator,'languages','get').mockReturnValue(['en-GB']);bridge.fetch.mockResolvedValue(response({mode:'read_only',text:'Short answer.',revision:2,sources:[]}));writeDevice('locale','system');await mount();await open();await send('Hello');expect(bridge.fetch.mock.calls[0][1].headers['X-Bambook-Locale']).toBe('en-US');languages.mockReturnValue(['zh-CN']);await act(async()=>window.dispatchEvent(new Event('languagechange')));await send('你好');expect(bridge.fetch.mock.calls[1][1].headers['X-Bambook-Locale']).toBe('zh-CN');expect(readLocalPreference()).toBe('system');expect(bridge.workspace.run).not.toHaveBeenCalled();});

function readLocalPreference(){return JSON.parse(localStorage.getItem('bambook.device.locale')!);}
