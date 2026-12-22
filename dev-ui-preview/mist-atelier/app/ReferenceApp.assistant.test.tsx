import { uiText } from '../../../services/interfaceLanguage';
import { writeDevice } from '../../../services/devicePreferences';
// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getByRole,queryByRole} from '@testing-library/dom';
import {createMistState} from '../../../server/src/shared/mistWorkspace';
const bridge=vi.hoisted(()=>({workspace:null as any,sessionKey:'session-a',canAsk:true,roles:['sales'] as string[],roleLabels:[] as Array<{id?:string;name:string}>,fetch:vi.fn(),activity:vi.fn()}));
vi.mock('./runtime/auth',()=>{
  const session=()=>({status:'authenticated',sessionKey:bridge.sessionKey,user:{id:bridge.sessionKey,displayName:'Test user',email:'test@example.test',roles:bridge.roles,permissions:['*'],roleLabels:bridge.roleLabels},hasRole:()=>false,hasPermission:()=>bridge.canAsk,canAccessView:()=>true});
  return {MistSessionProvider:({children}:any)=>children,useMistSession:session,useOptionalMistSession:session};
});
vi.mock('./runtime/workspace',()=>({MistWorkspaceProvider:({children}:any)=>children,useMistWorkspace:()=>bridge.workspace,mistApiRequest:bridge.activity}));
vi.mock('../../../services/apiService',()=>({apiService:{getAuthHeaders:()=>({'X-Test-Auth':'authenticated'})}}));
vi.mock('../../../services/authHeaders',()=>({getAuthHeaders:()=>({'X-Test-Auth':'authenticated'})}));
vi.mock('./runtime/reviews',()=>({MistReviewButton:()=>null,MistReviewProvider:({children}:{children:React.ReactNode})=>children,useOptionalMistReviews:()=>null}));
vi.mock('./pages/HomePage',()=>({HomePage:()=>null}));
vi.mock('./pages/OrderDetailPage',()=>({OrderDetailPage:()=>null}));
vi.mock('./pages/modules/FulfillmentPages',()=>({FULFILLMENT_PAGES:{}}));
vi.mock('./pages/modules/MarketPages',()=>({MARKET_PAGES:{}}));
vi.mock('./pages/modules/PlatformPages',()=>({PLATFORM_PAGES:{}}));
import {ReferenceApp} from './ReferenceApp';
import {formatAssistantErrorMessage,resolveAgentNavigateRoute} from './WorkspaceApp';
let root:Root|undefined,host:HTMLDivElement;const originalScroll=HTMLElement.prototype.scrollTo;
const response=(body:unknown,ok=true)=>({ok,json:async()=>body});
function workspace(id='workspace-a',code='SO-ONE'){let i=0;const state=createMistState({id:()=>`drawer-${++i}`,now:'2026-10-13T00:00:00Z',actorName:'Test'},'empty');state.orders.push({id:'order-a',code,customer:'Fixture customer',state:'Open',currency:'USD',amount:10} as any);return{state,workspace:{id,name:'Test workspace',revision:2},workspaces:[],error:'',loading:false,saving:false,pending:null,run:vi.fn(),refresh:vi.fn()};}
beforeEach(()=>{localStorage.removeItem('bambook.device.locale');(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;bridge.workspace=workspace();bridge.sessionKey='session-a';bridge.canAsk=true;bridge.roles=['sales'];bridge.roleLabels=[];bridge.fetch.mockReset();vi.stubGlobal('fetch',(url:unknown,init?:RequestInit)=>url==='/api/hr/teams/mine'?Promise.resolve({ok:true,json:async()=>({ok:true,teams:[]})}):bridge.fetch(url,init));vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener(){},removeEventListener(){}}));HTMLElement.prototype.scrollTo=vi.fn();history.replaceState(null,'','/?intro=0&theme=light&view=orders/detail&id=order-a');});
beforeEach(()=>bridge.activity.mockReset().mockResolvedValue({items:[]}));
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();localStorage.removeItem('bambook.device.locale');HTMLElement.prototype.scrollTo=originalScroll;vi.unstubAllGlobals();vi.restoreAllMocks();});
async function mount(){
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<ReferenceApp/>));
  await act(async()=>{await import('./WorkspaceApp');});
}
async function open(){await act(async()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',metaKey:true,bubbles:true,cancelable:true})));return getByRole(document.body,'dialog',{name:uiText('小竹')});}
async function click(button:HTMLElement){await act(async()=>button.click());}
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
  bridge.activity.mockResolvedValue({items:[{...task,executionStage:'model'}]});
  await change();
  expect(card()?.textContent).toContain('正在等待模型');
  await click(card()!);
  expect(Object.fromEntries(new URLSearchParams(location.search))).toMatchObject({view:'assistant',id:'task-a',section:'task-origin'});
  bridge.activity.mockResolvedValue({items:[]});
  await change();
  expect(card()).toBeNull();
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
it('keeps the original drawer and local overview without an automatic model request',async()=>{await mount();const drawer=await open();expect(drawer.textContent).not.toContain('本地记录查询');expect(drawer.textContent).not.toContain('尚未连接模型服务');expect(bridge.fetch).not.toHaveBeenCalled();const expandBtn=queryByRole(drawer,'button',{name:'完整版'});expect(expandBtn).not.toBeNull();expect(expandBtn?.closest('.mist-ai-float-tools')).not.toBeNull();expect(drawer.querySelector('.mist-ai-float-bar button[aria-label="完整版"]')).toBeNull();expect(drawer.querySelector('.mist-ai-float-bar')?.textContent ?? '').not.toContain('完整版');});
it('sends no record by default, only the explicit question, bounded history, and current page guide context',async()=>{bridge.fetch.mockResolvedValue(response({mode:'read_only',text:'Review this suggestion.',revision:2,sources:[]}));await mount();await open();await send('What should happen next?');expect(bridge.fetch).toHaveBeenCalledTimes(1);const [path,init]=bridge.fetch.mock.calls[0];expect(path).toBe('/api/mist/workspaces/workspace-a/assistant');expect(JSON.parse(init.body)).toEqual({message:'What should happen next?',history:[],sourceIds:[],currentView:'orders/detail',pageTargets:[],pageContext:{view:'orders/detail',pageLabel:'订单详情',recordLabel:'SO-ONE',roleLabel:'业务员',role:'sales'}});expect(init.headers['X-Test-Auth']).toBe('authenticated');expect(document.body.textContent).toContain('Review this suggestion.');expect(bridge.workspace.run).not.toHaveBeenCalled();});
it('includes the current order only after selection and opens its returned source',async()=>{bridge.fetch.mockResolvedValue(response({mode:'read_only',text:'Selected-source reply.',revision:2,sources:[{id:'orders:order-a',entityId:'order-a',label:'SO-ONE',view:'orders/detail'}]}));await mount();const drawer=await open();await click(getByRole(drawer,'button',{name:'引用当前来源：SO-ONE'}));await send('Review this order.');expect(JSON.parse(bridge.fetch.mock.calls[0][1].body).sourceIds).toEqual(['orders:order-a']);await click(getByRole(drawer,'button',{name:'SO-ONE'}));expect(new URLSearchParams(location.search).get('view')).toBe('orders/detail');expect(new URLSearchParams(location.search).get('id')).toBe('order-a');});
it('keeps a failed question with retry and never claims a business write',async()=>{bridge.fetch.mockResolvedValueOnce(response({error:{message:'Server model unavailable'}},false)).mockResolvedValueOnce(response({mode:'read_only',text:'Retried suggestion.',revision:2,sources:[]}));await mount();const drawer=await open();await send('Keep this question.');expect(drawer.textContent).toContain('Keep this question.');expect(drawer.textContent).toContain('Server model unavailable');await click(getByRole(drawer,'button',{name:'重试此问题'}));expect(JSON.parse(bridge.fetch.mock.calls[1][1].body).message).toBe('Keep this question.');expect(drawer.textContent).toContain('Retried suggestion.');expect(bridge.workspace.run).not.toHaveBeenCalled();});
it('rejects a returned source whose entity differs from the requested source',async()=>{bridge.fetch.mockResolvedValue(response({mode:'read_only',text:'Mismatched response',revision:2,sources:[{id:'orders:order-a',entityId:'other-order',label:'Wrong order',view:'orders/detail'}]}));await mount();const drawer=await open();await click(getByRole(drawer,'button',{name:'引用当前来源：SO-ONE'}));await send('Review source');expect(drawer.textContent).toContain('助手响应格式无效');expect(drawer.textContent).not.toContain('Mismatched response');expect(queryByRole(drawer,'button',{name:'Wrong order'})).toBeNull();});
it.each(['workspace','identity'])('aborts and discards an old answer after a %s change',async kind=>{let finish!:(value:any)=>void;bridge.fetch.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));await mount();await open();await send('Old private question');const signal=bridge.fetch.mock.calls[0][1].signal as AbortSignal;if(kind==='workspace')bridge.workspace=workspace('workspace-b','SO-TWO');else bridge.sessionKey='session-b';await act(async()=>root!.render(<ReferenceApp/>));expect(signal.aborted).toBe(true);await act(async()=>finish(response({mode:'read_only',text:'Old private answer',revision:2,sources:[]})));await open();expect(document.body.textContent).not.toContain('Old private answer');expect(document.body.textContent).not.toContain('Old private question');});
it('does not expose an assistant or send model requests without ai permission',async()=>{bridge.canAsk=false;await mount();await act(async()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',metaKey:true,bubbles:true,cancelable:true})));expect(queryByRole(document.body,'dialog',{name:uiText('小竹')})).toBeNull();expect(queryByRole(document.body,'button',{name:uiText('问小竹')})).toBeNull();expect(queryByRole(document.body,'button',{name:uiText('唤出小竹')})).toBeNull();expect(bridge.fetch).not.toHaveBeenCalled();});
it('suppresses floating trigger and Cmd+J conflict on the full assistant page and removes duplicate topbar ask button',async()=>{await mount();expect(queryByRole(host,'button',{name:uiText('问小竹')})).toBeNull();const drawer=await open();await click(getByRole(drawer,'button',{name:'完整版'}));expect(new URLSearchParams(location.search).get('view')).toBe('assistant');expect(queryByRole(document.body,'dialog',{name:uiText('小竹')})).toBeNull();expect(queryByRole(document.body,'button',{name:uiText('唤出小竹')})).toBeNull();await act(async()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'j',metaKey:true,bubbles:true,cancelable:true})));expect(queryByRole(document.body,'dialog',{name:uiText('小竹')})).toBeNull();});
it('accepts .xls file drop in the floating Xiaozhu popover and hands off directly to full assistant view',async()=>{await mount();const drawer=await open();const file=new File([new Uint8Array([1,2,3])],'orders-legacy.xls',{type:'application/vnd.ms-excel'});const dropEvent=new Event('drop',{bubbles:true,cancelable:true});Object.defineProperty(dropEvent,'dataTransfer',{value:{types:['Files'],files:[file]}});await act(async()=>{drawer.dispatchEvent(dropEvent);});expect(new URLSearchParams(location.search).get('view')).toBe('assistant');});
it('does not send on Safari-style Enter immediately following IME compositionend',async()=>{await mount();const drawer=await open();const field=getByRole(drawer,'textbox',{name:uiText('输入问题')}) as HTMLTextAreaElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,'帮我导入');field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('compositionstart',{bubbles:true}));field.dispatchEvent(new Event('compositionend',{bubbles:true}));field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));});expect(bridge.fetch).not.toHaveBeenCalled();expect(field.value).toBe('帮我导入');});

it('passes the current device language on every question without saving company settings',async()=>{bridge.fetch.mockResolvedValue(response({mode:'read_only',text:'Short answer.',revision:2,sources:[]}));writeDevice('locale','en-US');await mount();await open();await send('First question');expect(bridge.fetch.mock.calls[0][1].headers['X-Bambook-Locale']).toBe('en-US');await act(async()=>writeDevice('locale','zh-CN'));await send('Second question');const body=JSON.parse(bridge.fetch.mock.calls[1][1].body);expect(bridge.fetch.mock.calls[1][1].headers['X-Bambook-Locale']).toBe('zh-CN');expect(body).not.toHaveProperty('locale');expect(body.history).toContainEqual({role:'assistant',content:'Short answer.'});expect(bridge.workspace.run).not.toHaveBeenCalled();});

it('sends the resolved device language to AI and follows a system language change',async()=>{const languages=vi.spyOn(navigator,'languages','get').mockReturnValue(['en-GB']);bridge.fetch.mockResolvedValue(response({mode:'read_only',text:'Short answer.',revision:2,sources:[]}));writeDevice('locale','system');await mount();await open();await send('Hello');expect(bridge.fetch.mock.calls[0][1].headers['X-Bambook-Locale']).toBe('en-US');languages.mockReturnValue(['zh-CN']);await act(async()=>window.dispatchEvent(new Event('languagechange')));await send('你好');expect(bridge.fetch.mock.calls[1][1].headers['X-Bambook-Locale']).toBe('zh-CN');expect(readLocalPreference()).toBe('system');expect(bridge.workspace.run).not.toHaveBeenCalled();});

it('immediately re-renders sidebar navigation labels and team selector when switching interface language', async () => {
  bridge.sessionKey = 'session-locale';
  vi.stubGlobal('fetch', (url: unknown, init?: RequestInit) =>
    url === '/api/hr/teams/mine'
      ? Promise.resolve({ ok: true, json: async () => ({ ok: true, teams: [{ id: 'team-1', name: 'Studio Team', members: [] }] }) })
      : bridge.fetch(url, init));
  writeDevice('locale', 'zh-CN');
  await mount();
  const sidebar = host.querySelector('#mist-side')!;
  expect(sidebar.textContent).toContain('订单管理');
  expect(sidebar.textContent).toContain('全部小组');
  expect(sidebar.textContent).toContain('业务员');

  await act(async () => writeDevice('locale', 'en-US'));
  expect(sidebar.textContent).toContain('Orders');
  expect(sidebar.textContent).toContain('All teams');
  expect(sidebar.textContent).toContain('Sales');
  expect(sidebar.textContent).not.toContain('订单管理');
  expect(sidebar.textContent).not.toContain('全部小组');

  await act(async () => writeDevice('locale', 'zh-CN'));
  expect(sidebar.textContent).toContain('订单管理');
  expect(sidebar.textContent).toContain('全部小组');
});

it('links known record codes in drawer replies and minimizes to capsule on navigation while keeping conversation', async () => {
  bridge.fetch.mockResolvedValue(response({ mode: 'read_only', text: '请核对订单 SO-ONE 的交期。', revision: 2, sources: [] }));
  await mount();
  const drawer = await open();
  await send('查一下订单');
  await act(async () => { await import('./pages/modules/XiaozhuMarkdown'); });
  const link = getByRole(drawer, 'button', { name: 'SO-ONE' });
  await click(link);
  expect(queryByRole(document.body, 'dialog', { name: uiText('小竹') })).toBeNull();
  const expandBtn = getByRole(document.body, 'button', { name: uiText('展开小竹') });
  expect(expandBtn).not.toBeNull();
  expect(new URLSearchParams(location.search).get('view')).toBe('orders/detail');
  expect(new URLSearchParams(location.search).get('id')).toBe('order-a');
  await click(expandBtn);
  const reopened = getByRole(document.body, 'dialog', { name: uiText('小竹') });
  expect(reopened.textContent).toContain('请核对订单');
});

it.each([
  { view: 'crm', id: 'cust-1', expectedId: 'customers:cust-1', expectedLabel: 'Maison Lune' },
  { view: 'procurement', id: 'po-1', expectedId: 'purchases:po-1', expectedLabel: 'PO-2026-001' },
  { view: 'shipments', id: 'sh-1', expectedId: 'shipments:sh-1', expectedLabel: 'SHP-2026-001' },
  { view: 'development/detail', id: 'dev-1', expectedId: 'developments:dev-1', expectedLabel: 'DVI-2026-001 精纺羊毛大衣' },
])('supports citing current $view source in the drawer', async ({ view, id, expectedId, expectedLabel }) => {
  const ws = workspace();
  ws.state.customers.push({ id: 'cust-1', code: 'CUS-001', name: 'Maison Lune' } as any);
  ws.state.fulfillment.purchases.push({ id: 'po-1', code: 'PO-2026-001' } as any);
  ws.state.fulfillment.shipments.push({ id: 'sh-1', code: 'SHP-2026-001' } as any);
  ws.state.devs.push({ id: 'dev-1', code: 'DVI-2026-001', name: '精纺羊毛大衣', stage: 1, state: '开发计划' } as any);
  bridge.workspace = ws;
  history.replaceState(null, '', `/?intro=0&theme=light&view=${encodeURIComponent(view)}&id=${encodeURIComponent(id)}`);
  bridge.fetch.mockResolvedValue(response({ mode: 'read_only', text: '已核对。', revision: 2, sources: [{ id: expectedId, entityId: id, label: expectedLabel, view }] }));
  await mount();
  const drawer = await open();
  await click(getByRole(drawer, 'button', { name: `引用当前来源：${expectedLabel}` }));
  await send('请核对当前记录');
  expect(JSON.parse(bridge.fetch.mock.calls[0][1].body).sourceIds).toEqual([expectedId]);
});

it('accepts extended backend source types (quotations, productions, payables, claims, internalDeliveries) and streams SSE replies in the drawer without throwing invalid format', async () => {
  const sseChunks = [
    'event: delta\ndata: {"chunk":"1. 进入「定价与利润 → 面料工艺核价」维护原料参考价。"}\n\n',
    'event: done\ndata: ' + JSON.stringify({
      mode: 'read_only',
      text: '1. 进入「定价与利润 → 面料工艺核价」维护原料参考价。\n2. 核算后一键带入报价单。',
      revision: 2,
      sources: [
        { id: 'quotations:q-1', entityId: 'q-1', label: 'QT-26-001', view: 'quotations' },
        { id: 'productions:p-1', entityId: 'p-1', label: 'PR-26-001', view: 'production-board' },
        { id: 'payableBills:ap-1', entityId: 'ap-1', label: 'AP-26-001', view: 'payment-vouchers' },
        { id: 'internalDeliveries:del-1', entityId: 'order-a', label: 'SO-ONE · 面料A', view: 'orders/detail' },
      ],
      truncated: false,
    }) + '\n\n',
  ];
  let idx = 0;
  const encoder = new TextEncoder();
  bridge.fetch.mockResolvedValue({
    ok: true,
    headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
    body: {
      getReader: () => ({
        read: async () => idx < sseChunks.length
          ? { done: false, value: encoder.encode(sseChunks[idx++]) }
          : { done: true, value: undefined },
      }),
    },
  });
  await mount();
  const drawer = await open();
  await send('请简述面料工艺核价、维护原料参考价及生成报价的操作路径。');
  await act(async () => { await import('./pages/modules/XiaozhuMarkdown'); });
  expect(drawer.textContent).toContain('面料工艺核价');
  expect(drawer.textContent).not.toContain('助手响应格式无效');
  expect(queryByRole(drawer, 'button', { name: 'QT-26-001' })).not.toBeNull();
});

it('renders ManualLink in topbar and opens offline /manual/ in a new window from command palette', async () => {
  const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
  await mount();
  const topbarManual = host.querySelector<HTMLAnchorElement>('header.mist-topbar a[href*="/manual/"]');
  expect(topbarManual).not.toBeNull();
  expect(topbarManual?.getAttribute('target')).toBe('_blank');
  expect(topbarManual?.getAttribute('rel')).toBe('noopener noreferrer');
  expect(topbarManual?.getAttribute('href')).toContain('/manual/');

  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })));
  const manualCmd = getByRole(document.body, 'option', { name: /使用手册与岗位上手/ });
  await click(manualCmd);
  expect(openSpy).toHaveBeenCalledWith(expect.stringContaining('/manual/'), '_blank', 'noopener,noreferrer');
  expect(new URLSearchParams(location.search).get('view')).toBe('orders/detail');
});

it('shows floating trigger capsule, toggles via Cmd/Ctrl+J, displays context summary, omits persistent page-guide button, and starts AI in-place guide naturally from conversation', async () => {
  await mount();
  // Floating capsule visible when closed and user has AI permission
  const trigger = getByRole(document.body, 'button', { name: uiText('唤出小竹') });
  expect(trigger).not.toBeNull();
  await click(trigger);
  const drawer = getByRole(document.body, 'dialog', { name: uiText('小竹') });
  expect(drawer.textContent).toContain('订单详情 · SO-ONE');
  expect(drawer.textContent).toContain('业务员');
  expect(queryByRole(drawer, 'button', { name: uiText('在当前页引导我') })).toBeNull();
  expect(drawer.querySelector('.mist-ai-float-bar')).toBeNull();

  // Pressing Cmd+J again toggles the floating panel closed
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true })));
  expect(queryByRole(document.body, 'dialog', { name: uiText('小竹') })).toBeNull();

  // Normal chat question forwards visible pageTargets + pageContext and lets user launch returned guideSteps
  const rootEl = host.querySelector('.mist-root')!;
  const targetBtn = document.createElement('button');
  targetBtn.dataset.aiGuide = 'order-detail.approval';
  targetBtn.dataset.aiGuideLabel = '提交审批';
  targetBtn.textContent = '提交审批';
  targetBtn.getBoundingClientRect = () => ({ x: 40, y: 80, left: 40, top: 80, width: 120, height: 36, right: 160, bottom: 116, toJSON: () => ({}) });
  const searchAnchor = document.createElement('button');
  searchAnchor.dataset.aiGuide = 'topbar.search';
  searchAnchor.dataset.aiGuideLabel = '快速检索';
  searchAnchor.textContent = '快速检索';
  searchAnchor.getBoundingClientRect = () => ({ x: 900, y: 12, left: 900, top: 12, width: 32, height: 32, right: 932, bottom: 44, toJSON: () => ({}) });
  rootEl.append(targetBtn, searchAnchor);

  const reopened = await open();
  expect(queryByRole(reopened, 'button', { name: uiText('在当前页引导我') })).toBeNull();
  bridge.fetch.mockResolvedValueOnce(response({
    mode: 'read_only',
    text: '先使用顶栏快速检索定位单据。',
    revision: 2,
    sources: [],
    guideSteps: [{ target: 'topbar.search', title: '快速检索单据', tip: '随时按单号或客户检索跳转。' }],
  }));
  await send('如何快速检索单据？');
  expect(bridge.fetch).toHaveBeenCalledTimes(1);
  const chatReqBody = JSON.parse(bridge.fetch.mock.calls[0][1].body);
  expect(chatReqBody.pageContext).toEqual({ view: 'orders/detail', pageLabel: '订单详情', recordLabel: 'SO-ONE', roleLabel: '业务员', role: 'sales' });
  expect(chatReqBody.pageTargets).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: 'order-detail.approval', label: '提交审批', kind: 'button' }),
    expect.objectContaining({ key: 'topbar.search', label: '快速检索', kind: 'button' }),
  ]));
  await click(getByRole(reopened, 'button', { name: /开启原地光晕引导/ }));
  expect(document.body.querySelector('.mist-guide-spotlight')).not.toBeNull();
  expect(queryByRole(document.body, 'button', { name: uiText('展开小竹') })).not.toBeNull();
  await click(getByRole(document.body, 'button', { name: uiText('结束引导') }));
  targetBtn.remove();
  searchAnchor.remove();
});

it('keeps floating panel open across page navigation and popstate, auto-focuses input, and forwards order statusSummary + context suggestions', async () => {
  const ws = workspace();
  (ws.state.orders[0] as any).governance = { status: 'pending', contract: { kind: 'external' }, rounds: [], effectiveVersion: 0 };
  bridge.workspace = ws;
  bridge.fetch.mockResolvedValue(response({ mode: 'read_only', text: '请先核对 PO 与付款条款。', revision: 2, sources: [] }));
  await mount();

  const trigger = getByRole(document.body, 'button', { name: uiText('唤出小竹') });
  await click(trigger);
  const drawer = getByRole(document.body, 'dialog', { name: uiText('小竹') });
  const input = getByRole(drawer, 'textbox', { name: uiText('输入问题') });
  expect(document.activeElement).toBe(input);
  expect(drawer.textContent).toContain('订单详情 · SO-ONE · 待主单审批');
  expect(queryByRole(drawer, 'button', { name: '主单审批前需要核对哪些资料' })).not.toBeNull();

  // Navigate to cockpit via sidebar while floating panel stays open and refreshes contextSummary
  const sidebar = host.querySelector('#mist-side')!;
  await click(getByRole(sidebar as HTMLElement, 'button', { name: '我的工作' }));
  const stayedOpen = getByRole(document.body, 'dialog', { name: uiText('小竹') });
  expect(stayedOpen.textContent).toContain('我的工作');
  expect(queryByRole(stayedOpen, 'button', { name: '带我新建一笔面料订单' })).not.toBeNull();

  // Browser back (popstate) keeps floating panel open and restores orders/detail context
  history.replaceState(null, '', '/?intro=0&theme=light&view=orders/detail&id=order-a');
  await act(async () => window.dispatchEvent(new PopStateEvent('popstate')));
  const afterBack = getByRole(document.body, 'dialog', { name: uiText('小竹') });
  expect(afterBack.textContent).toContain('订单详情 · SO-ONE · 待主单审批');

  // Sending a question includes statusSummary in pageContext and hides empty-state suggestions
  await send('核对当前状态');
  const sentBody = JSON.parse(bridge.fetch.mock.calls[0][1].body);
  expect(sentBody.pageContext).toEqual({ view: 'orders/detail', pageLabel: '订单详情', recordLabel: 'SO-ONE', statusSummary: '待主单审批', roleLabel: '业务员', role: 'sales' });
  expect(queryByRole(afterBack, 'button', { name: '主单审批前需要核对哪些资料' })).toBeNull();
});

it('keeps composer draft on Enter while busy, stops SSE streaming while preserving partial text with retry and copy, and clears conversation when idle', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

  const encoder = new TextEncoder();
  let streamStage = 0;
  let releaseSecondRead!: () => void;
  bridge.fetch.mockImplementationOnce((_url: unknown, init?: RequestInit) => Promise.resolve({
    ok: true,
    headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
    body: {
      getReader: () => ({
        cancel: vi.fn().mockResolvedValue(undefined),
        read: () => {
          if (streamStage === 0) {
            streamStage = 1;
            return Promise.resolve({ done: false, value: encoder.encode('event: delta\ndata: {"chunk":"已流式生成的半截正文内容"}\n\n') });
          }
          return new Promise((_resolve, reject) => {
            releaseSecondRead = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            init?.signal?.addEventListener('abort', () => releaseSecondRead(), { once: true });
          });
        },
      }),
    },
  })).mockResolvedValueOnce(response({ mode: 'read_only', text: '重试后的完整正文内容', revision: 2, sources: [] }));

  await mount();
  const drawer = await open();
  // No user messages yet -> clear button hidden
  expect(queryByRole(drawer, 'button', { name: uiText('清空对话') })).toBeNull();

  // Start streaming request
  const field = getByRole(drawer, 'textbox', { name: uiText('输入问题') }) as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '分析订单风险');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click(getByRole(drawer, 'button', { name: uiText('发送') }));
  await act(async () => { await import('./pages/modules/XiaozhuMarkdown'); });

  // While busy: send button becomes stop, clear button stays hidden, Enter preserves draft without double-sending
  expect(queryByRole(drawer, 'button', { name: uiText('停止生成') })).not.toBeNull();
  expect(queryByRole(drawer, 'button', { name: uiText('清空对话') })).toBeNull();
  expect(drawer.textContent).toContain('已流式生成的半截正文内容');

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '下一条待发送草稿');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  expect(field.value).toBe('下一条待发送草稿');
  expect(bridge.fetch).toHaveBeenCalledTimes(1);

  // Stop generation -> preserves partial text, shows status note + retry + copy button
  await click(getByRole(drawer, 'button', { name: uiText('停止生成') }));
  expect(drawer.textContent).toContain('已流式生成的半截正文内容');
  expect(drawer.textContent).toContain(uiText('已停止生成'));
  expect(queryByRole(drawer, 'button', { name: uiText('重试此问题') })).not.toBeNull();

  // Copy partial text
  const copyBtn = getByRole(drawer, 'button', { name: uiText('复制') });
  await click(copyBtn);
  expect(writeText).toHaveBeenCalledWith('已流式生成的半截正文内容');
  expect(drawer.textContent).toContain(uiText('已复制'));

  // Retry succeeds and clear conversation resets both UI messages and history
  await click(getByRole(drawer, 'button', { name: uiText('重试此问题') }));
  expect(bridge.fetch).toHaveBeenCalledTimes(2);
  expect(drawer.textContent).toContain('重试后的完整正文内容');

  const clearBtn = getByRole(drawer, 'button', { name: uiText('清空对话') });
  await click(clearBtn);
  expect(drawer.textContent).not.toContain('重试后的完整正文内容');
  expect(queryByRole(drawer, 'button', { name: uiText('清空对话') })).toBeNull();

  // Next question after clear carries empty history
  bridge.fetch.mockResolvedValueOnce(response({ mode: 'read_only', text: '全新对话回复', revision: 2, sources: [] }));
  await send('新问题');
  expect(JSON.parse(bridge.fetch.mock.calls[2][1].body).history).toEqual([]);
});

it('preserves partial streamed text with disconnect notice and retry button when SSE drops mid-stream', async () => {
  const encoder = new TextEncoder();
  let step = 0;
  bridge.fetch.mockResolvedValueOnce({
    ok: true,
    headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
    body: {
      getReader: () => ({
        cancel: vi.fn().mockResolvedValue(undefined),
        read: async () => {
          if (step === 0) {
            step = 1;
            return { done: false, value: encoder.encode('event: delta\ndata: {"chunk":"断连前已到达的正文"}\n\n') };
          }
          throw new Error('network reset');
        },
      }),
    },
  }).mockResolvedValueOnce(response({ mode: 'read_only', text: '断连重连后的完整回复', revision: 2, sources: [] }));

  await mount();
  const drawer = await open();
  await send('查看出运进度');
  await act(async () => { await import('./pages/modules/XiaozhuMarkdown'); });
  expect(drawer.textContent).toContain('断连前已到达的正文');
  expect(drawer.textContent).toContain('network reset');
  await click(getByRole(drawer, 'button', { name: uiText('重试此问题') }));
  expect(drawer.textContent).toContain('断连重连后的完整回复');
});

it('W48 UI-Agent: shows executable UI-operation button, auto-minimizes and launches on direct "帮我填" requests, and preserves highlight compatibility', async () => {
  await mount();
  const rootEl = host.querySelector('.mist-root')!;
  const fieldInput = document.createElement('input');
  fieldInput.dataset.aiGuide = 'order-create.note';
  fieldInput.dataset.aiGuideLabel = '订单备注';
  fieldInput.getBoundingClientRect = () => ({ x: 120, y: 120, left: 120, top: 120, width: 220, height: 34, right: 340, bottom: 154, toJSON: () => ({}) });
  const submitBtn = document.createElement('button');
  submitBtn.dataset.aiGuide = 'orders-new.submit';
  submitBtn.dataset.aiGuideLabel = '创建订单草稿';
  submitBtn.textContent = '创建订单草稿';
  submitBtn.getBoundingClientRect = () => ({ x: 120, y: 180, left: 120, top: 180, width: 140, height: 34, right: 260, bottom: 214, toJSON: () => ({}) });
  rootEl.append(fieldInput, submitBtn);

  const drawer = await open();

  // 1. 普通提问返回可执行 UI 动作时，展示「让小竹在界面上帮我操作」主按钮且不擅自收起浮窗
  bridge.fetch.mockResolvedValueOnce(response({
    mode: 'read_only',
    text: '可以按以下两步填写备注并核对提交。',
    revision: 2,
    sources: [],
    guideSteps: [
      { target: 'order-create.note', title: '填写备注', tip: '填入客户交期要求。', action: 'fill', value: '优先排产' },
      { target: 'orders-new.submit', title: '核对并创建', tip: '请核对无误后亲自点击创建。', action: 'confirm_gate', requiresConfirm: true },
    ],
  }));
  await send('怎么填写备注并建单？');
  // 只要包含可执行动作，立即自动收拢浮窗并在前端直接开始操作（带 AI 光标与彩色 Focus 光圈），无需再额外点击开启按钮
  expect(document.body.querySelector('.mist-guide-spotlight')).not.toBeNull();
  expect(document.body.querySelector('.mist-ai-cursor')).not.toBeNull();
  expect(queryByRole(document.body, 'button', { name: uiText('展开小竹') })).not.toBeNull();

  // 展开小竹后仍保留可重播按钮（且不显示旧纯高亮文案）
  await act(async () => {
    (queryByRole(document.body, 'button', { name: uiText('展开小竹') }) as HTMLButtonElement).click();
  });
  const reopenedDrawer = document.body.querySelector<HTMLElement>('.mist-ai-float')!;
  expect(queryByRole(reopenedDrawer, 'button', { name: /让小竹在界面上帮我操作（2 步）/ })).not.toBeNull();
  expect(queryByRole(reopenedDrawer, 'button', { name: /开启原地光晕引导/ })).toBeNull();

  // 2. 用户直接提出「帮我填」请求同样自动收拢浮窗并立即启动引导
  bridge.fetch.mockResolvedValueOnce(response({
    mode: 'read_only',
    text: '好的，正在界面上帮你填写备注并在提交前交给你确认。',
    revision: 2,
    sources: [],
    guideSteps: [
      { target: 'order-create.note', title: '填写备注', tip: '自动填入标准备注。', action: 'fill', value: '标准包装' },
      { target: 'orders-new.submit', title: '核对并创建', tip: '请亲自点击提交。', action: 'confirm_gate', requiresConfirm: true },
    ],
  }));
  await send('帮我填一下订单备注');
  expect(document.body.querySelector('.mist-guide-spotlight')).not.toBeNull();
  expect(document.body.querySelector('.mist-ai-cursor')).not.toBeNull();
  expect(queryByRole(document.body, 'button', { name: uiText('展开小竹') })).not.toBeNull();

  fieldInput.remove();
  submitBtn.remove();
});

it('W50 voice input: renders wave indicator, streams interimResults, auto-sends final transcript on end, and respects manual cancel / typing / errors', async () => {
  const originalSpeech = (window as any).SpeechRecognition;
  const originalWebkit = (window as any).webkitSpeechRecognition;
  delete (window as any).SpeechRecognition;
  delete (window as any).webkitSpeechRecognition;
  try {
    bridge.fetch.mockResolvedValue(response({ mode: 'read_only', text: '收到，准备为你新建面料订单。', revision: 2, sources: [] }));
    await mount();
    const drawer = await open();
    const micBtn = getByRole(drawer, 'button', { name: uiText('语音输入') });
    await click(micBtn);
    expect(drawer.textContent).toContain('当前浏览器不支持语音输入');

    const instances: any[] = [];
    class MockSpeechRecognition {
      lang = '';
      continuous = true;
      interimResults = false;
      onstart: (() => void) | null = null;
      onresult: ((event: any) => void) | null = null;
      onerror: ((event: any) => void) | null = null;
      onend: (() => void) | null = null;
      start = vi.fn(() => { this.onstart?.(); });
      stop = vi.fn(() => { this.onend?.(); });
      abort = vi.fn(() => { this.onend?.(); });
      constructor() { instances.push(this); }
    }
    (window as any).webkitSpeechRecognition = MockSpeechRecognition;

    // 1. 开启 interimResults、展示声波指示、实时回显中间结果，识别结束自动发送
    await click(micBtn);
    expect(instances).toHaveLength(1);
    const rec = instances[0];
    expect(rec.start).toHaveBeenCalledTimes(1);
    expect(rec.lang).toBe('zh-CN');
    expect(rec.interimResults).toBe(true);
    const stopBtn = getByRole(drawer, 'button', { name: uiText('停止语音输入') });
    expect(stopBtn.getAttribute('data-voice-listening')).toBe('true');
    expect(drawer.querySelector('.mist-ai-voice-wave')).not.toBeNull();

    const field = getByRole(drawer, 'textbox', { name: uiText('输入问题') }) as HTMLTextAreaElement;
    await act(async () => {
      rec.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: false, length: 1, 0: { transcript: '帮我新建' } }],
      });
    });
    expect(field.value).toBe('帮我新建');
    expect(bridge.fetch).not.toHaveBeenCalled();

    await act(async () => {
      rec.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: true, length: 1, 0: { transcript: '帮我新建一笔面料订单' } }],
      });
      rec.onend?.();
    });
    expect(bridge.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(bridge.fetch.mock.calls[0][1].body).message).toBe('帮我新建一笔面料订单');
    expect(field.value).toBe('');
    expect(drawer.querySelector('.mist-ai-voice-wave')).toBeNull();

    // 2. 手动点击取消停止时，保留已识别文本但不自动发送
    await click(getByRole(drawer, 'button', { name: uiText('语音输入') }));
    const rec2 = instances[1];
    await act(async () => {
      rec2.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: true, length: 1, 0: { transcript: '先别发送这句' } }],
      });
    });
    await click(getByRole(drawer, 'button', { name: uiText('停止语音输入') }));
    expect(bridge.fetch).toHaveBeenCalledTimes(1);
    expect(field.value).toBe('先别发送这句');

    // 清空输入框，验证用户录音期间手工编辑时不自动发送
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(getByRole(drawer, 'button', { name: uiText('语音输入') }));
    const rec3 = instances[2];
    await act(async () => {
      rec3.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: false, length: 1, 0: { transcript: '查订单' } }],
      });
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '查订单 SO-ONE');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      rec3.onresult?.({
        resultIndex: 0,
        results: [{ isFinal: true, length: 1, 0: { transcript: '查订单' } }],
      });
      rec3.onend?.();
    });
    expect(bridge.fetch).toHaveBeenCalledTimes(1);
    expect(field.value).toBe('查订单 SO-ONE');

    // 3. 权限被拒时显示可恢复持久 alert 提示且不抛异常，4.5s 后仍不自动消失，用户编辑或重试时清除
    vi.useFakeTimers();
    try {
      await click(getByRole(drawer, 'button', { name: uiText('语音输入') }));
      await act(async () => {
        instances[3].onerror?.({ error: 'not-allowed' });
      });
      const alertNode = drawer.querySelector('[role="alert"]');
      expect(alertNode?.textContent).toContain('请允许麦克风权限后重试');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(drawer.querySelector('[role="alert"]')?.textContent).toContain('请允许麦克风权限后重试');
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '改为打字');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(drawer.querySelector('[role="alert"]')).toBeNull();

      // 再次触发权限被拒 -> 点击收起为胶囊（最小化）时自动清除持久 alert
      await click(getByRole(drawer, 'button', { name: uiText('语音输入') }));
      await act(async () => {
        instances[4].onerror?.({ error: 'service-not-allowed' });
      });
      expect(drawer.querySelector('[role="alert"]')?.textContent).toContain('请允许麦克风权限后重试');
      await click(getByRole(drawer, 'button', { name: uiText('收起为胶囊') }));
      await click(getByRole(document.body, 'button', { name: uiText('展开小竹') }));
      const reopenedDrawer = document.body.querySelector<HTMLElement>('.mist-ai-float')!;
      expect(reopenedDrawer.querySelector('[role="alert"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  } finally {
    if (originalSpeech === undefined) delete (window as any).SpeechRecognition;
    else (window as any).SpeechRecognition = originalSpeech;
    if (originalWebkit === undefined) delete (window as any).webkitSpeechRecognition;
    else (window as any).webkitSpeechRecognition = originalWebkit;
  }
});

it('iOS Safari voice input: recovers from 2nd-tap aborted/empty-end/silent-hang and uses abort() on manual stop', async () => {
  const originalSpeech = (window as any).SpeechRecognition;
  const originalWebkit = (window as any).webkitSpeechRecognition;
  delete (window as any).SpeechRecognition;
  vi.useFakeTimers();
  try {
    bridge.fetch.mockResolvedValue(response({ mode: 'read_only', text: '已收到第二轮语音。', revision: 2, sources: [] }));
    await mount();
    const drawer = await open();
    const field = getByRole(drawer, 'textbox', { name: uiText('输入问题') }) as HTMLTextAreaElement;

    const instances: any[] = [];
    let mode: 'normal' | 'abort-before-start' | 'empty-end' | 'silent-hang' = 'normal';
    class SafariMockSpeechRecognition {
      lang = '';
      continuous = true;
      interimResults = false;
      onstart: (() => void) | null = null;
      onresult: ((event: any) => void) | null = null;
      onerror: ((event: any) => void) | null = null;
      onend: (() => void) | null = null;
      start = vi.fn(() => {
        if (mode === 'normal') {
          this.onstart?.();
        } else if (mode === 'abort-before-start') {
          mode = 'normal';
          this.onerror?.({ error: 'aborted' });
        } else if (mode === 'empty-end') {
          this.onend?.();
        }
        // 'silent-hang': intentionally fires no events
      });
      stop = vi.fn(() => { this.onend?.(); });
      abort = vi.fn(() => { this.onend?.(); });
      constructor() { instances.push(this); }
    }
    (window as any).webkitSpeechRecognition = SafariMockSpeechRecognition;

    // 1. 首次语音输入并手动停止：使用 abort() 立即释放音频会话
    await click(getByRole(drawer, 'button', { name: uiText('语音输入') }));
    expect(instances).toHaveLength(1);
    await click(getByRole(drawer, 'button', { name: uiText('停止语音输入') }));
    expect(instances[0].abort).toHaveBeenCalledTimes(1);

    // 2. 第二次点击触发 iOS Safari 未启动即 aborted -> 180ms 后自动重建实例并正常识别发送
    mode = 'abort-before-start';
    await click(getByRole(drawer, 'button', { name: uiText('语音输入') }));
    expect(instances).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(instances).toHaveLength(3);
    expect(instances[2].start).toHaveBeenCalledTimes(1);
    await act(async () => {
      instances[2].onresult?.({ resultIndex: 0, results: [{ isFinal: true, length: 1, 0: { transcript: '查看今日待办' } }] });
      instances[2].onend?.();
    });
    expect(bridge.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(bridge.fetch.mock.calls[0][1].body).message).toBe('查看今日待办');

    // 3. 连续静默 onend（不触发 onstart）-> 重试一次仍失败时显示可见错误而非无反应
    mode = 'empty-end';
    await click(getByRole(drawer, 'button', { name: uiText('语音输入') }));
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(drawer.textContent).toContain('语音识别启动失败，请重试');
    expect(drawer.querySelector('.mist-ai-voice-wave')).toBeNull();

    // 4. 静默卡死（不触发 onstart/onerror/onend）-> 2.5s 看门狗 abort 并自动重试恢复
    mode = 'silent-hang';
    await click(getByRole(drawer, 'button', { name: uiText('语音输入') }));
    const hung = instances[instances.length - 1];
    mode = 'normal';
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(hung.abort).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    const recovered = instances[instances.length - 1];
    expect(recovered).not.toBe(hung);
    expect(recovered.start).toHaveBeenCalledTimes(1);
    await act(async () => {
      recovered.onresult?.({ resultIndex: 0, results: [{ isFinal: false, length: 1, 0: { transcript: '恢复后可用' } }] });
    });
    expect(field.value).toBe('恢复后可用');
    await click(getByRole(drawer, 'button', { name: uiText('停止语音输入') }));
  } finally {
    vi.useRealTimers();
    if (originalSpeech === undefined) delete (window as any).SpeechRecognition;
    else (window as any).SpeechRecognition = originalSpeech;
    if (originalWebkit === undefined) delete (window as any).webkitSpeechRecognition;
    else (window as any).webkitSpeechRecognition = originalWebkit;
  }
});

it('W50 mist:xiaozhu-prompt event & top agent progress bar: opens Xiaozhu, auto-executes steps, shows step dots and waiting_confirm takeover', async () => {
  vi.useFakeTimers();
  try {
    await mount();
    const rootEl = host.querySelector('.mist-root')!;
    const noteInput = document.createElement('input');
    noteInput.dataset.aiGuide = 'order-create.note';
    noteInput.dataset.aiGuideLabel = '订单备注';
    noteInput.getBoundingClientRect = () => ({ x: 120, y: 120, left: 120, top: 120, width: 220, height: 34, right: 340, bottom: 154, toJSON: () => ({}) });
    const submitBtn = document.createElement('button');
    submitBtn.dataset.aiGuide = 'orders-new.submit';
    submitBtn.dataset.aiGuideLabel = '创建订单草稿';
    submitBtn.textContent = '创建订单草稿';
    submitBtn.getBoundingClientRect = () => ({ x: 120, y: 180, left: 120, top: 180, width: 140, height: 34, right: 260, bottom: 214, toJSON: () => ({}) });
    rootEl.append(noteInput, submitBtn);

    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '已开始在界面上协助填写备注并停在提交按钮前。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'order-create.note', title: '填写备注', tip: '自动填入加急要求。', action: 'fill', value: '加急打样' },
        { target: 'orders-new.submit', title: '核对并创建', tip: '请核对无误后点击创建。', action: 'confirm_gate', requiresConfirm: true },
      ],
    }));

    await act(async () => {
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', {
        detail: { prompt: '帮我准备面料订单草稿', autoExecute: true },
      }));
      await Promise.resolve();
    });

    expect(bridge.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(bridge.fetch.mock.calls[0][1].body).message).toBe('帮我准备面料订单草稿');

    const agentBar = document.body.querySelector('.mist-ui-agent-bar');
    expect(agentBar).not.toBeNull();
    const initialDots = Array.from(agentBar!.querySelectorAll<HTMLElement>('.mist-ui-agent-step-dot'));
    expect(initialDots).toHaveLength(2);
    expect(initialDots.map(d => d.dataset.state)).toEqual(['current', 'upcoming']);

    // 推进定时节拍，执行完 fill 后停在 confirm_gate（waiting_confirm）
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });

    expect(noteInput.value).toBe('加急打样');
    const confirmBar = document.body.querySelector('.mist-ui-agent-bar');
    expect(confirmBar?.getAttribute('data-agent-status')).toBe('waiting_confirm');
    expect(confirmBar?.textContent).toContain('已填好，请核对后点击确认');
    const confirmDots = Array.from(confirmBar!.querySelectorAll<HTMLElement>('.mist-ui-agent-step-dot'));
    expect(confirmDots.map(d => d.dataset.state)).toEqual(['done', 'current']);
    expect(queryByRole(confirmBar as HTMLElement, 'button', { name: uiText('我来接管') })).not.toBeNull();

    // 点击「我来接管」后退出状态条并保留已填表单值
    await click(getByRole(confirmBar as HTMLElement, 'button', { name: uiText('我来接管') }));
    expect(document.body.querySelector('.mist-ui-agent-bar')).toBeNull();
    expect(noteInput.value).toBe('加急打样');

    noteInput.remove();
    submitBtn.remove();
  } finally {
    vi.useRealTimers();
  }
});

it('W50 cross-page / modal auto-continuation: forwards original intent to startGuide and silently continues filling newly mounted fields', async () => {
  vi.useFakeTimers();
  try {
    await mount();
    const rootEl = host.querySelector('.mist-root')!;
    let modalNoteInput: HTMLInputElement | null = null;
    let modalConfirmBtn: HTMLButtonElement | null = null;

    const openModalBtn = document.createElement('button');
    openModalBtn.dataset.aiGuide = 'orders.open-create';
    openModalBtn.dataset.aiGuideLabel = '打开新建弹窗';
    openModalBtn.textContent = '打开新建弹窗';
    openModalBtn.getBoundingClientRect = () => ({ x: 100, y: 100, left: 100, top: 100, width: 140, height: 34, right: 240, bottom: 134, toJSON: () => ({}) });
    openModalBtn.addEventListener('click', () => {
      if (modalNoteInput) return;
      modalNoteInput = document.createElement('input');
      modalNoteInput.dataset.aiGuide = 'order-create.note';
      modalNoteInput.dataset.aiGuideLabel = '订单备注';
      modalNoteInput.getBoundingClientRect = () => ({ x: 120, y: 160, left: 120, top: 160, width: 220, height: 34, right: 340, bottom: 194, toJSON: () => ({}) });
      modalConfirmBtn = document.createElement('button');
      modalConfirmBtn.dataset.aiGuide = 'orders-new.submit';
      modalConfirmBtn.dataset.aiGuideLabel = '保存草稿';
      modalConfirmBtn.textContent = '保存草稿';
      modalConfirmBtn.getBoundingClientRect = () => ({ x: 120, y: 220, left: 120, top: 220, width: 140, height: 34, right: 260, bottom: 254, toJSON: () => ({}) });
      rootEl.append(modalNoteInput, modalConfirmBtn);
    });
    rootEl.append(openModalBtn);

    // 第 1 轮：点击打开弹窗并声明 continueAfterMount: true
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '先帮你打开新建弹窗，打开后我会自动接着填表。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'orders.open-create', title: '打开新建弹窗', tip: '展开表单弹窗。', action: 'click', continueAfterMount: true },
      ],
    }));
    // 第 2 轮（静默续接）：针对新挂载表单字段继续填写并停在确认按钮
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '已识别新弹窗字段，继续帮你填写备注并停在保存按钮。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'order-create.note', title: '填写备注', tip: '填入客户指定备注。', action: 'fill', value: '优先排产' },
        { target: 'orders-new.submit', title: '核对并保存', tip: '请核对无误后点击保存。', action: 'confirm_gate', requiresConfirm: true },
      ],
    }));

    const drawer = await open();
    await send('帮我打开新建弹窗并填备注优先排产');

    // 等待第 1 轮执行 + 450ms settle + 第 2 轮静默续接执行完毕停在 confirm_gate
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });

    expect(bridge.fetch).toHaveBeenCalledTimes(2);
    const continuationBody = JSON.parse(bridge.fetch.mock.calls[1][1].body);
    expect(continuationBody.continuationMode).toBe(true);
    expect(continuationBody.message).toContain('帮我打开新建弹窗并填备注优先排产');
    expect(continuationBody.message).toContain('上一步已完成页面跳转、开窗或翻页');
    expect(continuationBody.message).toContain('若目标表单/抽屉尚未打开，请优先输出安全开窗');
    expect(continuationBody.pageTargets).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'order-create.note', label: '订单备注' }),
      expect.objectContaining({ key: 'orders-new.submit', label: '保存草稿' }),
    ]));

    expect(modalNoteInput?.value).toBe('优先排产');
    const confirmBar = document.body.querySelector('.mist-ui-agent-bar');
    expect(confirmBar?.getAttribute('data-agent-status')).toBe('waiting_confirm');
    expect(confirmBar?.textContent).toContain('已填好，请核对后点击确认');

    // 静默续接不应向抽屉消息列表插入伪造用户气泡
    await click(getByRole(confirmBar as HTMLElement, 'button', { name: uiText('我来接管') }));
    await click(getByRole(document.body, 'button', { name: uiText('展开小竹') }));
    const expanded = getByRole(document.body, 'dialog', { name: uiText('小竹') });
    expect(expanded.textContent).not.toContain('上一步已打开目标页面/弹窗');

    openModalBtn.remove();
    modalNoteInput?.remove();
    modalConfirmBtn?.remove();
  } finally {
    vi.useRealTimers();
  }
});

it('W49 role copilot: renders role-specific cockpit suggestions and forwards pageContext.role', async () => {
  history.replaceState(null, '', '/?intro=0&theme=light&view=cockpit');
  bridge.roles = ['finance'];
  bridge.roleLabels = [{ name: '财务' }];
  bridge.fetch.mockResolvedValue(response({ mode: 'read_only', text: '财务今日建议从银行到账核销开始。', revision: 2, sources: [] }));

  await mount();
  const drawer = await open();
  const financeSuggestion = getByRole(drawer, 'button', { name: '财务今日工作从哪开始' });
  expect(queryByRole(drawer, 'button', { name: '帮我登记一笔银行到账并核销' })).not.toBeNull();
  await click(financeSuggestion);

  expect(bridge.fetch).toHaveBeenCalledTimes(1);
  const body = JSON.parse(bridge.fetch.mock.calls[0][1].body);
  expect(body.message).toBe('财务今日工作从哪开始');
  expect(body.pageContext).toMatchObject({ view: 'cockpit', role: 'finance', roleLabel: '财务' });
});

it('W55 continuation fast-lane waits for .mist-canvas .mist-skeleton to vanish and sends continuationMode: true immediately once ready', async () => {
  vi.useFakeTimers();
  try {
    await mount();
    const rootEl = host.querySelector('.mist-root')!;
    const canvasEl = rootEl.querySelector('.mist-canvas') ?? rootEl;
    let skeletonEl: HTMLDivElement | null = null;
    let modalNoteInput: HTMLInputElement | null = null;

    const openBtn = document.createElement('button');
    openBtn.dataset.aiGuide = 'w55.open-form';
    openBtn.dataset.aiGuideLabel = '打开演示表单';
    openBtn.textContent = '打开演示表单';
    openBtn.getBoundingClientRect = () => ({ x: 100, y: 100, left: 100, top: 100, width: 140, height: 34, right: 240, bottom: 134, toJSON: () => ({}) });
    openBtn.addEventListener('click', () => {
      if (skeletonEl) return;
      skeletonEl = document.createElement('div');
      skeletonEl.className = 'mist-skeleton';
      skeletonEl.getBoundingClientRect = () => ({ x: 100, y: 150, left: 100, top: 150, width: 260, height: 24, right: 360, bottom: 174, toJSON: () => ({}) });
      modalNoteInput = document.createElement('input');
      modalNoteInput.dataset.aiGuide = 'w55.note';
      modalNoteInput.dataset.aiGuideLabel = '快速备注';
      modalNoteInput.getBoundingClientRect = () => ({ x: 100, y: 200, left: 100, top: 200, width: 220, height: 34, right: 320, bottom: 234, toJSON: () => ({}) });
      canvasEl.append(skeletonEl, modalNoteInput);
    });
    canvasEl.append(openBtn);

    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '正在打开演示表单。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'w55.open-form', title: '打开演示表单', tip: '展开表单', action: 'click', continueAfterMount: true },
      ],
    }));
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '已填好快速备注。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'w55.note', title: '填入备注', tip: '填好备注', action: 'fill', value: '极速续接' },
      ],
    }));

    await open();
    await send('帮我打开演示表单并填极速续接');

    // 点击按钮后挂载了 .mist-skeleton，即使过了 120ms settle + 500ms 仍不提前发续接请求
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(bridge.fetch).toHaveBeenCalledTimes(1);

    // 移除骨架屏后，MutationObserver 立刻感知就绪并发送 continuationMode: true
    await act(async () => {
      skeletonEl?.remove();
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(bridge.fetch).toHaveBeenCalledTimes(2);
    const continuationBody = JSON.parse(bridge.fetch.mock.calls[1][1].body);
    expect(continuationBody.continuationMode).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(modalNoteInput?.value).toBe('极速续接');

    openBtn.remove();
    skeletonEl?.remove();
    modalNoteInput?.remove();
  } finally {
    vi.useRealTimers();
  }
});

it('renders manual icon button in floating Xiaozhu header and displays/resets file drop overlay cleanly', async () => {
  const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
  await mount();
  const drawer = await open();

  // 1. Header tools include subtle "使用手册" icon button aligned with Expand/Close and opening role-matched manual
  const manualBtn = getByRole(drawer, 'button', { name: uiText('使用手册') });
  expect(manualBtn.closest('.mist-ai-float-tools')).not.toBeNull();
  await click(manualBtn);
  expect(openSpy).toHaveBeenCalledWith(expect.stringContaining('/manual/'), '_blank', 'noopener,noreferrer');

  // 2. Dragging files over floating Xiaozhu renders drop overlay prompt and resets cleanly on dragleave
  const dragEnter = new Event('dragenter', { bubbles: true, cancelable: true });
  Object.defineProperty(dragEnter, 'dataTransfer', { value: { types: ['Files'] } });
  await act(async () => { drawer.dispatchEvent(dragEnter); });
  expect(drawer.getAttribute('data-file-drop')).toBe('true');
  const overlay = drawer.querySelector('.mist-ai-drop-overlay');
  expect(overlay).not.toBeNull();
  expect(overlay?.textContent).toContain('松开将文件带入小竹分析');

  const dragLeave = new Event('dragleave', { bubbles: true, cancelable: true });
  Object.defineProperty(dragLeave, 'dataTransfer', { value: { types: ['Files'] } });
  await act(async () => { drawer.dispatchEvent(dragLeave); });
  expect(drawer.getAttribute('data-file-drop')).toBeNull();
  expect(drawer.querySelector('.mist-ai-drop-overlay')).toBeNull();

  // 3. Dropping files clears overlay and hands off to full assistant view
  const dragEnterAgain = new Event('dragenter', { bubbles: true, cancelable: true });
  Object.defineProperty(dragEnterAgain, 'dataTransfer', { value: { types: ['Files'] } });
  await act(async () => { drawer.dispatchEvent(dragEnterAgain); });
  expect(drawer.querySelector('.mist-ai-drop-overlay')).not.toBeNull();

  const file = new File([new Uint8Array([1, 2, 3])], 'sample-po.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(dropEvent, 'dataTransfer', { value: { types: ['Files'], files: [file] } });
  await act(async () => { drawer.dispatchEvent(dropEvent); });
  expect(new URLSearchParams(location.search).get('view')).toBe('assistant');
});

it('W58 P0-3/P0-4/P0-5/Dim-3: renders non-blank continuation fallback bubble, preserves draft on invalid file drop, maps agent navigate aliases, and translates network fetch errors', async () => {
  // P0-5: Reverse alias map prevents 404 on backend-normalized view names
  expect(resolveAgentNavigateRoute('home')).toEqual({ view: 'cockpit' });
  expect(resolveAgentNavigateRoute('documents')).toEqual({ view: 'document-center' });
  expect(resolveAgentNavigateRoute('tools')).toEqual({ view: 'business-tools' });
  expect(resolveAgentNavigateRoute('cost-accounting')).toEqual({ view: 'bom' });
  expect(resolveAgentNavigateRoute('shipments:plans')).toEqual({ view: 'shipments', section: 'plans' });

  // Dim-3 P1: Raw browser network errors are mapped into clean Chinese copy
  expect(formatAssistantErrorMessage(new TypeError('Failed to fetch'))).toBe(uiText('网络连接异常，请稍后重试'));
  expect(formatAssistantErrorMessage(new Error('Load failed'))).toBe(uiText('网络连接异常，请稍后重试'));
  expect(formatAssistantErrorMessage(new Error('NetworkError when attempting to fetch resource.'))).toBe(uiText('网络连接异常，请稍后重试'));

  // P0-4: Dropping an unsupported file in the floating drawer MUST preserve draft text and stay on current page
  await mount();
  const drawer = await open();
  const field = getByRole(drawer, 'textbox', { name: uiText('输入问题') }) as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '请保留这段草稿不要清空');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const badFile = new File([new Uint8Array([1, 2, 3])], 'malware.exe', { type: 'application/octet-stream' });
  const badDrop = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(badDrop, 'dataTransfer', { value: { types: ['Files'], files: [badFile] } });
  await act(async () => { drawer.dispatchEvent(badDrop); });
  expect(new URLSearchParams(location.search).get('view')).toBe('orders/detail');
  expect(field.value).toBe('请保留这段草稿不要清空');

  // Dim-3 P1: Raw Failed to fetch in drawer chat shows translated Chinese error instead of raw English
  bridge.fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await send('测试网络断开提示');
  expect(drawer.textContent).toContain(uiText('网络连接异常，请稍后重试'));
  expect(drawer.textContent).not.toContain('Failed to fetch');

  // P0-3: Fast-lane continuation returning fallback text (no guideSteps) renders non-blank assistant reply with copy button
  vi.useFakeTimers();
  try {
    const rootEl = host.querySelector('.mist-root')!;
    const canvasEl = rootEl.querySelector('.mist-canvas') ?? rootEl;
    const openBtn = document.createElement('button');
    openBtn.dataset.aiGuide = 'w58.open-fallback';
    openBtn.dataset.aiGuideLabel = '打开核对抽屉';
    openBtn.textContent = '打开核对抽屉';
    openBtn.getBoundingClientRect = () => ({ x: 100, y: 100, left: 100, top: 100, width: 140, height: 34, right: 240, bottom: 134, toJSON: () => ({}) });
    canvasEl.append(openBtn);

    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '正在为你打开抽屉。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'w58.open-fallback', title: '打开核对抽屉', tip: '展开核对抽屉', action: 'click', continueAfterMount: true },
      ],
    }));
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '当前没有下一步可自动执行的控件，请人工核对后继续。',
      revision: 2,
      sources: [],
      guideSteps: [],
    }));

    await send('帮我打开核对抽屉');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    // Expand drawer and verify fallback text rendered cleanly (not an empty bubble)
    const expandBubbleBtn = queryByRole(document.body, 'button', { name: uiText('展开小竹') });
    if (expandBubbleBtn) await click(expandBubbleBtn);
    const activeDrawer = document.body.querySelector<HTMLElement>('.mist-ai-float');
    expect(activeDrawer?.textContent).toContain('当前没有下一步可自动执行的控件，请人工核对后继续。');
    openBtn.remove();
  } finally {
    vi.useRealTimers();
  }
});

it('W151 P1-8: aborts stalled drawer SSE streams after SSE_IDLE_TIMEOUT_MS and retries guide continuation once on 429', async () => {
  vi.useFakeTimers();
  try {
    await mount();
    const drawer = await open();

    // 1) SSE 半开连接：先发一段 delta，随后挂起不再返回 -> 达到 SSE_IDLE_TIMEOUT_MS 后自动中断、保留部分文本、释放 aiBusy
    const encoder = new TextEncoder();
    const stalledStream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(encoder.encode('event: delta\ndata: {"chunk":"半截流式内容"}\n\n'));
      },
    });
    bridge.fetch.mockResolvedValueOnce(new Response(stalledStream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }));

    await send('帮我查一下半开流');
    expect(drawer.textContent).toContain('半截流式内容');
    // 生成中，发送按钮应切换为停止生成
    expect(queryByRole(drawer, 'button', { name: uiText('停止生成') })).not.toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_100);
    });
    expect(drawer.textContent).toContain('半截流式内容');
    expect(drawer.textContent).toContain('连接中断');
    expect(drawer.textContent).not.toContain('连接中断：连接中断');
    expect(queryByRole(drawer, 'button', { name: uiText('停止生成') })).toBeNull();
    expect(queryByRole(drawer, 'button', { name: uiText('重试此问题') })).not.toBeNull();

    // 2) requestGuideContinuation 遇 429 忙拒 -> 短延迟重试 1 次并成功续接执行
    const rootEl = host.querySelector('.mist-root')!;
    const canvasEl = rootEl.querySelector('.mist-canvas') ?? rootEl;
    const triggerBtn = document.createElement('button');
    triggerBtn.dataset.aiGuide = 'w151.open-429';
    triggerBtn.dataset.aiGuideLabel = '打开测试表单';
    triggerBtn.textContent = '打开测试表单';
    triggerBtn.getBoundingClientRect = () => ({ x: 100, y: 100, left: 100, top: 100, width: 140, height: 34, right: 240, bottom: 134, toJSON: () => ({}) });
    canvasEl.append(triggerBtn);

    const contTarget = document.createElement('input');
    contTarget.name = 'w151RetryNote';
    contTarget.getBoundingClientRect = () => ({ x: 100, y: 180, left: 100, top: 180, width: 180, height: 34, right: 280, bottom: 214, toJSON: () => ({}) });
    canvasEl.append(contTarget);

    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '先打开表单。',
      revision: 3,
      sources: [],
      guideSteps: [
        { target: 'w151.open-429', title: '打开表单', tip: '点击开窗', action: 'click', continueAfterMount: true },
      ],
    }));
    bridge.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: '系统繁忙' } }), {
      status: 429,
      headers: { 'Content-Type': 'application/json' },
    }));
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '重试成功，继续填写。',
      revision: 3,
      sources: [],
      guideSteps: [
        { target: 'field:w151RetryNote', title: '填写说明', tip: '填入文本', action: 'fill', value: '重试填好了' },
      ],
    }));

    const callsBefore = bridge.fetch.mock.calls.length;
    await send('帮我打开测试表单并填写说明');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2200);
    });
    expect(bridge.fetch.mock.calls.length).toBe(callsBefore + 3);
    expect(contTarget.value).toBe('重试填好了');
    triggerBtn.remove();
    contTarget.remove();
  } finally {
    vi.useRealTimers();
  }
});

it('W156 voice ui_demo degraded mode: does not auto-execute executable guideSteps when source is voice and unsaved draft is signaled', async () => {
  vi.useFakeTimers();
  try {
    await mount();
    const rootEl = host.querySelector('.mist-root')!;
    const noteInput = document.createElement('input');
    noteInput.dataset.aiGuide = 'order-create.note';
    noteInput.dataset.aiGuideLabel = '订单备注';
    noteInput.value = '正在编辑的草稿';
    noteInput.getBoundingClientRect = () => ({ x: 120, y: 120, left: 120, top: 120, width: 220, height: 34, right: 340, bottom: 154, toJSON: () => ({}) });
    rootEl.append(noteInput);

    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '已为你整理好操作步骤，请确认后再执行。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'order-create.note', title: '填写备注', tip: '自动填入加急要求。', action: 'fill', value: '被覆盖的内容' },
      ],
    }));

    await act(async () => {
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', {
        detail: { prompt: '帮我填写备注', autoExecute: false, source: 'voice', reason: 'unsaved' },
      }));
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });

    expect(document.body.textContent).toContain(uiText('检测到未保存草稿，已改为待确认演示'));
    expect(document.body.querySelector('.mist-ui-agent-bar')).toBeNull();
    expect(noteInput.value).toBe('正在编辑的草稿');

    const manualBtn = getByRole(document.body, 'button', { name: uiText('让小竹在界面上帮我操作（1 步）') });
    await click(manualBtn);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(noteInput.value).toBe('被覆盖的内容');

    noteInput.remove();
  } finally {
    vi.useRealTimers();
  }
});

it('clears stale static highlight guide and supersedes stalled in-flight request when a new voice ui_demo prompt arrives', async () => {
  vi.useFakeTimers();
  try {
    await mount();
    const rootEl = host.querySelector('.mist-root')!;
    const canvasEl = rootEl.querySelector('.mist-canvas') ?? rootEl;
    const focusBtn = document.createElement('button');
    focusBtn.dataset.aiGuide = 'home.focus';
    focusBtn.dataset.aiGuideLabel = '打开事项';
    focusBtn.textContent = '打开事项';
    focusBtn.getBoundingClientRect = () => ({ x: 100, y: 120, left: 100, top: 120, width: 120, height: 34, right: 220, bottom: 154, toJSON: () => ({}) });
    canvasEl.append(focusBtn);

    // 1) 首轮语音演示落到 1 步静态高亮卡片（从今日待办起步）
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '先从今日待办看起。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'home.focus', title: '从今日待办起步', tip: '说出你要办的业务，我按单逐页带你操作', action: 'highlight' },
      ],
    }));

    await act(async () => {
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', {
        detail: { prompt: '帮我演示一下这个界面的操作', autoExecute: true, source: 'voice' },
      }));
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(document.body.textContent).toContain('从今日待办起步');

    // 2) 第二轮挂起中的请求尚未结束，此时用户又说了一条新的语音演示指令（进数字档案）
    const stalledStream = new ReadableStream<Uint8Array>({
      start() { /* intentionally stalled */ },
    });
    bridge.fetch.mockResolvedValueOnce(new Response(stalledStream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }));
    await act(async () => {
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', {
        detail: { prompt: '卡住的旧请求', autoExecute: true, source: 'voice' },
      }));
      await Promise.resolve();
    });
    // 新指令发出后，旧的静态高亮卡片应立即清掉，不再卡死在「从今日待办起步」
    expect(document.body.textContent).not.toContain('从今日待办起步');

    // 3) 紧接着新一条语音演示抵达 -> 应无缝中断挂起流并执行新请求，绝不报「上一个问题仍在处理」
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '正在为你打开数字档案并准备录入。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'nav.products', view: 'products', title: '进入数字档案', tip: '切到数字档案页', action: 'navigate' },
      ],
    }));
    await act(async () => {
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', {
        detail: { prompt: '帮我进到数字档案里面去点开录入', autoExecute: true, source: 'voice' },
      }));
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });

    expect(document.body.textContent).not.toContain('上一个问题仍在处理');
    expect(window.location.search).toContain('view=products');
    focusBtn.remove();
  } finally {
    vi.useRealTimers();
  }
});

it('lets voice navigate out of a dirty form instead of deadlocking with unsaved-draft toast, and lets voice confirm discarding to land on development', async () => {
  vi.useFakeTimers();
  try {
    await mount();
    // 模拟当前页面已有未保存草稿（personalAgentVoice 会附带 autoExecute: false, reason: 'unsaved'），但用户语音明确要求「再去看看开发与寻样」
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '正在前往开发与寻样。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'nav.development', view: 'development', title: '开发与寻样', tip: '前往开发与寻样', action: 'navigate' },
      ],
    }));

    await act(async () => {
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', {
        detail: { prompt: '再去看看开发与寻样', autoExecute: false, source: 'voice', reason: 'unsaved' },
      }));
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });

    // 不再弹出「检测到未保存草稿，已改为待确认演示」把用户卡死在原页，而是真实执行导航切到开发与寻样
    expect(document.body.textContent).not.toContain(uiText('检测到未保存草稿，已改为待确认演示'));
    expect(window.location.search).toContain('view=development');
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { view: 'customs', id: 'cus-w2c', expectedId: 'customs:cus-w2c', expectedLabel: 'CD-2026-009' },
  { view: 'shipments', id: 'sp-w2c', expectedId: 'shippingPlans:sp-w2c', expectedLabel: 'SP-2026-009' },
  { view: 'document-center', id: 'doc-w2c', expectedId: 'documents:doc-w2c', expectedLabel: 'CI-2026-009' },
  { view: 'bom', id: 'bom-w2c', expectedId: 'boms:bom-w2c', expectedLabel: 'BOM-2026-009' },
  { view: 'emails', id: 'em-w2c', expectedId: 'emails:em-w2c', expectedLabel: '关于面料交期确认' },
  { view: 'calendar', id: 'cal-w2c', expectedId: 'calendar:cal-w2c', expectedLabel: '大货验货日程' },
])('W2-C: resolves current AI source for $view in the floating drawer', async ({ view, id, expectedId, expectedLabel }) => {
  const ws = workspace();
  ws.state.fulfillment.customs.push({ id: 'cus-w2c', code: 'CD-2026-009', shipmentId: 'sh-1', status: 'draft' } as any);
  ws.state.fulfillment.shippingPlans.push({ id: 'sp-w2c', code: 'SP-2026-009', state: 'planned', lines: [] } as any);
  ws.state.fulfillment.documents.push({ id: 'doc-w2c', number: 'CI-2026-009', title: '商业发票', type: 'commercial_invoice' } as any);
  ws.state.platform.boms.push({ id: 'bom-w2c', code: 'BOM-2026-009', description: '大衣物料清单' } as any);
  ws.state.email.messages.push({ id: 'em-w2c', folder: 'inbox', subject: '关于面料交期确认', from: { address: 'buyer@example.test', name: 'Buyer' }, to: [{ address: 'sales@example.test' }] } as any);
  ws.state.calendar.push({ id: 'cal-w2c', title: '大货验货日程', date: '2026-12-24' } as any);
  bridge.workspace = ws;
  bridge.fetch.mockResolvedValue(response({ mode: 'read_only', text: '已核对当前来源。', revision: 2, sources: [] }));
  history.replaceState(null, '', `/?intro=0&theme=light&view=${encodeURIComponent(view)}&id=${encodeURIComponent(id)}`);
  await mount();
  const drawer = await open();
  await click(getByRole(drawer, 'button', { name: `引用当前来源：${expectedLabel}` }));
  await send('请检查当前记录');
  expect(JSON.parse(bridge.fetch.mock.calls[0][1].body).sourceIds).toEqual([expectedId]);
});

it('W2-C: handles mode="full" mist:xiaozhu-prompt by expanding to full-page assistant without calling floating drawer fetch', async () => {
  await mount();
  await act(async () => {
    window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', {
      detail: { prompt: '请按业务员与客户汇总本组订单进度', autoExecute: false, mode: 'full' },
    }));
  });
  expect(new URLSearchParams(location.search).get('view')).toBe('assistant');
  expect(queryByRole(document.body, 'dialog', { name: uiText('小竹') })).toBeNull();
  const floatingChatPosts = bridge.fetch.mock.calls.filter(([url, init]) => String(url).endsWith('/assistant') && init?.method === 'POST');
  expect(floatingChatPosts).toHaveLength(0);
});

it('W2-C: renders role-aware fallback drawer overview across finance, logistics, qc, and sales_manager without dailyBrief', async () => {
  const ws = workspace();
  ws.state.invoices.push({ id: 'inv-f1', code: 'INV-F1', customer: '买方A', open: 1000, due: '2020-01-01', financeStatus: 'confirmed' } as any);
  ws.state.receipts.push({ id: 'rc-f1', code: 'BR-F1', payer: '买方A', amount: 500, remaining: 500, currency: 'USD', date: '2026-12-20', ref: 'TT', state: 'open' } as any);
  ws.state.fulfillment.shipments.push({ id: 'shp-l1', code: 'SHP-L1', customer: '买方A', state: 'preparing', lines: [], handoff: { at: '2026-12-20', by: '业务员' } } as any);
  ws.state.fulfillment.customs.push({ id: 'cus-l1', code: 'CD-L1', shipmentId: 'shp-l1', status: 'draft', declarationNo: 'DEC-L1' } as any);
  ws.state.fulfillment.qcTasks.push({ id: 'qc-q1', code: 'QC-Q1', factory: '华东织厂', state: 'pending', reportIds: [], source: { kind: 'orderLine', orderId: 'order-a', lineId: 'l-1' } } as any);
  ws.state.platform.risks.push({ id: 'rk-m1', title: '交期预警', state: 'Open', level: 'critical' } as any);
  bridge.workspace = ws;

  const expectations: Array<{ roles: string[]; expectedText: string }> = [
    { roles: ['finance'], expectedText: '银行到账待核销' },
    { roles: ['logistics'], expectedText: '出运单待物流接手' },
    { roles: ['qc'], expectedText: 'QC 检验任务' },
    { roles: ['sales_manager'], expectedText: '高风险预警' },
  ];
  for (const item of expectations) {
    bridge.roles = item.roles;
    bridge.sessionKey = `session-role-${item.roles[0]}`;
    if (root) {
      await act(async () => root!.unmount());
      root = undefined;
      host?.remove();
    }
    await mount();
    const drawer = await open();
    expect(drawer.textContent, item.roles.join(',')).toContain(item.expectedText);
  }
});

it('W2-C: keeps ManualLink href synced with useOptionalMistSession role changes', async () => {
  bridge.roles = ['sales'];
  bridge.sessionKey = 'session-manual-sync-1';
  await mount();
  const findManualHref = () => host.querySelector<HTMLAnchorElement>('a[href*="/manual/"]')?.getAttribute('href') ?? '';
  expect(findManualHref()).toContain('#role-sales');

  bridge.roles = ['finance'];
  bridge.sessionKey = 'session-manual-sync-2';
  await act(async () => root!.render(<ReferenceApp />));
  expect(findManualHref()).toContain('#role-finance');
});

it('W7-B2 P1-9: streams guide continuation turns via SSE while filtering split bambook-guide fences and keeping JSON fallback', async () => {
  vi.useFakeTimers();
  try {
    await mount();
    const rootEl = host.querySelector('.mist-root')!;
    const canvasEl = rootEl.querySelector('.mist-canvas') ?? rootEl;
    const openBtn = document.createElement('button');
    openBtn.dataset.aiGuide = 'w7b2.open-form';
    openBtn.dataset.aiGuideLabel = '打开续接表单';
    openBtn.textContent = '打开续接表单';
    openBtn.getBoundingClientRect = () => ({ x: 100, y: 100, left: 100, top: 100, width: 140, height: 34, right: 240, bottom: 134, toJSON: () => ({}) });
    canvasEl.append(openBtn);

    // 第 1 轮：点击开窗并声明 continueAfterMount: true
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '正在打开表单。',
      revision: 4,
      sources: [],
      guideSteps: [
        { target: 'w7b2.open-form', title: '打开表单', tip: '点击开窗', action: 'click', continueAfterMount: true },
      ],
    }));

    // 第 2 轮（SSE 续接）：跨 chunk 推送纯文本与被截断的 ```bambook-guide 围栏，再发 done
    const encoder = new TextEncoder();
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const sseStream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        streamController = ctrl;
      },
    });
    bridge.fetch.mockResolvedValueOnce(new Response(sseStream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    }));

    await open();
    await send('帮我打开续接表单');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(bridge.fetch).toHaveBeenCalledTimes(2);
    const contHeaders = bridge.fetch.mock.calls[1][1].headers as Record<string, string>;
    expect(contHeaders.Accept).toBe('text/event-stream, application/json');

    // 分片推送：先推送可见文案 + 半截围栏前缀 "```bam"，不得泄漏围栏或裸 JSON
    await act(async () => {
      streamController!.enqueue(encoder.encode('event: delta\ndata: {"chunk":"请补充"}\n\n'));
      await vi.advanceTimersByTimeAsync(20);
    });
    await act(async () => {
      streamController!.enqueue(encoder.encode('event: delta\ndata: {"chunk":"客户名称。\\n```bam"}\n\n'));
      await vi.advanceTimersByTimeAsync(20);
    });
    await act(async () => {
      streamController!.enqueue(encoder.encode('event: delta\ndata: {"chunk":"book-guide\\n[{\\"target\\":\\"x\\"}]\\n```"}\n\n'));
      await vi.advanceTimersByTimeAsync(20);
    });

    // 提前收起后展开或在 done 前检查已实时渲染的流式文本（且无 bambook-guide 泄漏）
    const activeDrawerBeforeDone = document.body.querySelector<HTMLElement>('.mist-ai-float');
    if (activeDrawerBeforeDone) {
      expect(activeDrawerBeforeDone.textContent).toContain('请补充客户名称。');
      expect(activeDrawerBeforeDone.textContent).not.toContain('bambook-guide');
    }

    await act(async () => {
      streamController!.enqueue(encoder.encode(
        `event: done\ndata: ${JSON.stringify({
          mode: 'read_only',
          text: '请补充客户名称。',
          revision: 4,
          sources: [],
          guideSteps: [],
        })}\n\n`,
      ));
      streamController!.close();
      await vi.advanceTimersByTimeAsync(600);
    });

    const expandBtn = queryByRole(document.body, 'button', { name: uiText('展开小竹') });
    if (expandBtn) await click(expandBtn);
    const expandedDrawer = document.body.querySelector<HTMLElement>('.mist-ai-float');
    expect(expandedDrawer?.textContent).toContain('请补充客户名称。');
    expect(expandedDrawer?.textContent).not.toContain('bambook-guide');
    // 确保流式气泡原地收敛，不重复插入两条相同回复
    const matches = (expandedDrawer?.textContent ?? '').match(/请补充客户名称。/g) ?? [];
    expect(matches).toHaveLength(1);

    openBtn.remove();
  } finally {
    vi.useRealTimers();
  }
});

it('isolates voice ui_demo history per call from prior floating-drawer chats and auto-fills demo data when user says "你可以自己填，因为反正是 demo"', async () => {
  vi.useFakeTimers();
  try {
    await mount();
    const rootEl = host.querySelector('.mist-root')!;
    const nameInput = document.createElement('input');
    nameInput.dataset.aiGuide = 'field:name';
    nameInput.dataset.aiGuideLabel = '客户名称';
    nameInput.setAttribute('aria-label', '客户名称');
    nameInput.setAttribute('required', 'true');
    nameInput.getBoundingClientRect = () => ({ x: 120, y: 120, left: 120, top: 120, width: 220, height: 34, right: 340, bottom: 154, toJSON: () => ({}) });
    rootEl.append(nameInput);

    // 1) 先在悬浮窗里聊一段旧业务话题，填充 floating aiHistory
    const drawer = await open();
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '之前讨论的待处理事项包括三笔逾期订单与两笔对账单。',
      revision: 2,
      sources: [],
    }));
    await send('之前要处理哪些内容？');
    expect(drawer.textContent).toContain('之前讨论的待处理事项');

    // 2) 开启新一通实时语音通话，隔离 voiceUiHistory，绝不带入悬浮窗旧对话
    await act(async () => {
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-voice-session', { detail: { phase: 'started' } }));
    });
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '已为你打开新建客户表单，请告诉我客户名称。',
      revision: 2,
      sources: [],
      guideSteps: [],
    }));
    await act(async () => {
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', {
        detail: { prompt: '帮我做个全流程业务 demo', autoExecute: true, source: 'voice' },
      }));
      await Promise.resolve();
    });
    const voiceReq1 = JSON.parse(bridge.fetch.mock.calls[1][1].body);
    expect(voiceReq1.history).toEqual([]);

    // 3) 用户接着语音说「你可以自己填，因为反正是 demo」（即使前端携带 autoExecute:false, reason:'unsaved' 也应正常自动填表而非卡住）
    bridge.fetch.mockResolvedValueOnce(response({
      mode: 'read_only',
      text: '已为你填入示例客户名称。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'field:name', title: '填写客户名称', tip: '填入示例客户名称', action: 'fill', value: '星海服饰演示有限公司' },
      ],
    }));
    await act(async () => {
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', {
        detail: { prompt: '你可以自己填，因为反正是 demo', autoExecute: false, source: 'voice', reason: 'unsaved' },
      }));
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    const voiceReq2 = JSON.parse(bridge.fetch.mock.calls[2][1].body);
    expect(JSON.stringify(voiceReq2.history)).toContain('全流程业务 demo');
    expect(JSON.stringify(voiceReq2.history)).not.toContain('之前讨论的待处理事项');
    expect(nameInput.value).toBe('星海服饰演示有限公司');

    nameInput.remove();
  } finally {
    vi.useRealTimers();
  }
});

function readLocalPreference(){return JSON.parse(localStorage.getItem('bambook.device.locale')!);}
