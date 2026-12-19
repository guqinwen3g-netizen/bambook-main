// @vitest-environment jsdom
import React,{act} from 'react';import{createRoot,type Root}from'react-dom/client';import{afterEach,beforeEach,expect,it,vi}from'vitest';
const m=vi.hoisted(()=>({session:{sessionKey:'one',user:{id:'operator',platformRole:'platform_admin'} as any},api:{settings:vi.fn(),saveSettings:vi.fn(),staff:vi.fn(),updateStaff:vi.fn(),createStaff:vi.fn(),resendStaff:vi.fn(),audit:vi.fn()},go:vi.fn(),fetch:vi.fn()}));
vi.mock('../runtime/auth',()=>({useMistSession:()=>m.session}));vi.mock('../runtime/platformAdmin',()=>({platformAdminApi:m.api}));vi.mock('../nav',()=>({useNav:()=>({go:m.go})}));
vi.mock('./ChangePassword',()=>({ChangePasswordRow:()=>null,LogoutAllRow:()=>null}));
import{PlatformSettingsPage}from'./PlatformSettingsPage';
let root:Root,host:HTMLDivElement;const button=(s:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()===s||b.getAttribute('aria-label')===s)!;
const fill=(label:string,value:string)=>{const el=document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));};
const render=()=>act(async()=>root.render(<PlatformSettingsPage/>));
const click=async(s:string)=>{const b=button(s);expect(b,s).toBeTruthy();await act(async()=>b.click());};
// The voice panel has its own 保存; drawer actions are clicked inside the open drawer.
const clickInDrawer=async(s:string)=>{const b=[...document.querySelectorAll('[role=dialog] button')].find(x=>x.textContent?.trim()===s) as HTMLButtonElement|undefined;expect(b,s).toBeTruthy();await act(async()=>b!.click());};
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;m.session={sessionKey:'one',user:{id:'operator',platformRole:'platform_admin'}};for(const mock of Object.values(m.api))mock.mockReset();m.api.settings.mockResolvedValue({defaults:{plan:'standard',seatLimit:null,version:1}});m.api.staff.mockResolvedValue({staff:[]});m.api.audit.mockResolvedValue({logs:[],total:0,page:1});m.fetch.mockReset();vi.stubGlobal('fetch',m.fetch);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();document.body.innerHTML='';vi.useRealTimers();vi.unstubAllGlobals();});
it('denies company identities without fetching platform data',async()=>{m.session.user={id:'company',platformRole:null};await render();expect(host.textContent).toContain('需要平台管理员身份');expect(m.api.settings).not.toHaveBeenCalled();});
it('does not show an empty defaults form before its first successful read', async () => {
  let finish!: (response: unknown) => void;
  m.api.settings.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await render();
  expect(host.querySelector('[role="status"][aria-busy="true"] .mist-skel')).toBeTruthy();
  expect(host.querySelector('[aria-label="默认服务方案"]')).toBeNull();
  expect(button('保存开户设置')).toBeUndefined();
  await act(async () => finish({ defaults: { plan: 'standard', seatLimit: null, version: 1 } }));
  expect(host.querySelector('[role="status"][aria-busy="true"]')).toBeNull();
  expect((host.querySelector('[aria-label="默认服务方案"]') as HTMLInputElement).value).toBe('standard');
});
it('validates and saves the current configuration version',async()=>{await render();await act(async()=>fill('默认席位上限','0'));await act(async()=>button('保存开户设置').click());expect(m.api.saveSettings).not.toHaveBeenCalled();m.api.saveSettings.mockResolvedValue({defaults:{plan:'team',seatLimit:12,version:2}});await act(async()=>{fill('默认服务方案','team');fill('默认席位上限','12');});await act(async()=>button('保存开户设置').click());expect(m.api.saveSettings).toHaveBeenCalledWith({plan:'team',seatLimit:12,version:1});expect(host.textContent).toContain('仅用于之后新开通的公司');});
it('retains the draft when a conflict is returned',async()=>{m.api.saveSettings.mockRejectedValue(new Error('设置已被其他管理员修改'));await render();await act(async()=>fill('默认服务方案','team'));await act(async()=>button('保存开户设置').click());expect(host.textContent).toContain('设置已被其他管理员修改');expect((host.querySelector('[aria-label="默认服务方案"]') as HTMLInputElement).value).toBe('team');});
it('requires confirmation before disabling another staff account',async()=>{m.api.staff.mockResolvedValue({staff:[{id:'other',displayName:'运营人员',email:'ops@example.invalid',status:'active',lastLoginAt:null}]});await render();await act(async()=>button('平台人员').click());await act(async()=>button('停用').click());expect(m.api.updateStaff).not.toHaveBeenCalled();await act(async()=>button('取消').click());expect(m.api.updateStaff).not.toHaveBeenCalled();});
it('does not render old identity results',async()=>{let resolve!:(r:any)=>void;m.api.settings.mockReturnValue(new Promise(r=>resolve=r));await render();m.session={sessionKey:'two',user:{id:'company',platformRole:null}};await render();await act(async()=>resolve({defaults:{plan:'private-plan',seatLimit:1,version:1}}));expect(host.textContent).not.toContain('private-plan');});

it('creates an independent staff account and shows invitation delivery',async()=>{
 m.api.createStaff.mockResolvedValue({staff:{id:'new',email:'ops@example.invalid'},invitation:{status:'sent',message:'邀请邮件已提交发送'}});await render();await act(async()=>button('平台人员').click());await act(async()=>button('新增平台人员').click());
 await act(async()=>{fill('平台人员姓名','运营同事');fill('平台人员邮箱','ops@example.invalid');});await act(async()=>button('创建平台账号').click());expect(m.api.createStaff).toHaveBeenCalledWith({displayName:'运营同事',email:'ops@example.invalid'});expect(document.body.textContent).toContain('邀请邮件已提交发送');await act(async()=>button('关闭').click());expect(document.body.textContent).not.toContain('邀请邮件已提交发送');
});
it('explains a disabled platform subscription in platform settings',async()=>{m.fetch.mockImplementation(async(url:string)=>url.endsWith('/ai/platform-model')?{ok:true,json:async()=>({chatgpt:{provider:'chatgpt',enabled:false,connected:false,email:null,plan:null,model:'gpt-6-luna',connectedAt:null},profiles:[]})}:{ok:false,json:async()=>({})});await render();await click('平台 AI 模型');expect(host.textContent).toContain('未启用 ChatGPT 订阅连接');});
it('lets a platform admin connect the shared ChatGPT model by device code',async()=>{let connected=false;const login={loginId:'l1',state:'pending',userCode:'WXYZ-9876',verificationUrl:'https://auth.openai.com/codex/device',expiresAt:'2026-10-13T00:15:00Z',message:null};const view=()=>({chatgpt:{provider:'chatgpt',enabled:true,connected,email:connected?'admin@example.test':null,plan:connected?'promax':null,model:'gpt-6-luna',reasoning:'max',connectedAt:null},profiles:[{id:'quote-review',label:'报价 AI 审阅',reasoning:'max'},{id:'assistant-chat',label:'业务问答（小竹）',reasoning:'medium'}]});m.fetch.mockImplementation(async(url:string)=>{if(url.endsWith('/ai/platform-model'))return{ok:true,json:async()=>view()};if(url.endsWith('/chatgpt/login'))return{ok:true,json:async()=>({login})};if(url.includes('/chatgpt/login/l1')){connected=true;return{ok:true,json:async()=>({login:{...login,state:'connected'},...view()})};}return{ok:false,json:async()=>({})};});vi.useFakeTimers({shouldAdvanceTime:true});try{await render();await click('平台 AI 模型');expect(host.textContent).toContain('平台 AI 模型');await click('连接 ChatGPT 账号作为平台模型');expect(host.textContent).toContain('WXYZ-9876');await act(async()=>{await vi.advanceTimersByTimeAsync(3100);});expect(host.textContent).toContain('admin@example.test');expect(host.textContent).toContain('Pro Max');expect(host.textContent).toContain('报价 AI 审阅');expect(host.textContent).toContain('最高（max）');}finally{vi.useRealTimers();}});
it('does not load staff or settings data while the platform model step is open',async()=>{m.fetch.mockResolvedValue({ok:true,json:async()=>({chatgpt:{provider:'chatgpt',enabled:false,connected:false,email:null,plan:null,model:'gpt-6-luna',connectedAt:null},profiles:[]})});await render();m.api.settings.mockClear();await click('平台 AI 模型');expect(m.api.settings).not.toHaveBeenCalled();expect(m.api.staff).not.toHaveBeenCalled();expect(m.fetch.mock.calls.every(([url])=>/\/api\/mist\/ai\/platform-model(\/voice)?$/.test(String(url)))).toBe(true);});

const chainState=()=>({providers:[{id:'p1',name:'火山方舟',baseUrl:'https://ark.example.test/api/v3',model:'doubao-pro',enabled:true,keyHint:'••••ABCD'}],order:['chatgpt-subscription','p1']});
function chainServer(){const calls:Array<{url:string;method:string;body:any}>=[];let api=chainState();const view=()=>({chatgpt:{provider:'chatgpt',enabled:true,connected:false,email:null,plan:null,model:'gpt-6-luna',connectedAt:null},profiles:[],api,env:[{id:'env:primary',host:'ark.env.test',model:'ark-code-latest'}]});
 m.fetch.mockImplementation(async(url:string,init:any={})=>{const method=init.method??'GET',body=init.body?JSON.parse(init.body):undefined;calls.push({url,method,body});
  if(url.endsWith('/providers')&&method==='POST'){api={...api,providers:[...api.providers,{id:'p2',name:body.name,baseUrl:body.baseUrl,model:body.model,enabled:true,keyHint:'••••'+body.apiKey.slice(-4)}],order:[...api.order,'p2']};return{ok:true,json:async()=>({provider:api.providers[1],...view()})};}
  if(url.endsWith('/order')){api={...api,order:body.order};return{ok:true,json:async()=>view()};}
  if(url.endsWith('/test'))return{ok:true,json:async()=>({ok:false,error:'Incorrect API key provided'})};
  if(url.includes('/providers/p1')&&method==='PATCH'){api={...api,providers:api.providers.map(p=>({...p,...body}))};return{ok:true,json:async()=>({provider:api.providers[0],...view()})};}
  if(url.includes('/providers/p1')&&method==='DELETE'){api={providers:[],order:['chatgpt-subscription']};return{ok:true,json:async()=>view()};}
  return{ok:true,json:async()=>view()};});return calls;}
const type=(label:string,value:string)=>{const el=document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));};
it('shows the platform AI call order with the ChatGPT plan, API services and the server fallback',async()=>{chainServer();await render();await click('平台 AI 模型');const text=document.body.textContent!;expect(text).toContain('ChatGPT 套餐');expect(text).toContain('火山方舟');expect(text).toContain('••••ABCD');expect(text).toContain('服务器环境配置');expect(text).toContain('ark.env.test');});
it('adds an API service from a preset without echoing the key',async()=>{const calls=chainServer();await render();await click('平台 AI 模型');await click('添加 API 服务');const preset=document.querySelector('select[aria-label="服务商"]') as HTMLSelectElement;await act(async()=>{preset.value='https://api.deepseek.com/v1';preset.dispatchEvent(new Event('change',{bubbles:true}));});expect((document.querySelector('[aria-label="名称"]') as HTMLInputElement).value).toBe('DeepSeek');await act(async()=>{type('模型标识','deepseek-chat');type('API Key','sk-new-WXYZ');});await clickInDrawer('保存');const post=calls.find(c=>c.method==='POST'&&c.url.endsWith('/providers'))!;expect(post.body).toEqual({name:'DeepSeek',baseUrl:'https://api.deepseek.com/v1',model:'deepseek-chat',apiKey:'sk-new-WXYZ'});expect(document.body.textContent).toContain('••••WXYZ');expect(document.body.textContent).not.toContain('sk-new-WXYZ');});
it('keeps the stored key when an edit leaves the key blank',async()=>{const calls=chainServer();await render();await click('平台 AI 模型');await click('编辑 火山方舟');await act(async()=>type('名称','方舟主线'));await clickInDrawer('保存');const patch=calls.find(c=>c.method==='PATCH')!;expect(patch.body).toEqual({name:'方舟主线',baseUrl:'https://ark.example.test/api/v3',model:'doubao-pro'});});
it('moves an API service ahead of the ChatGPT plan',async()=>{const calls=chainServer();await render();await click('平台 AI 模型');const downs=[...document.querySelectorAll('button[aria-label="下移"]')] as HTMLButtonElement[];await act(async()=>downs[0].click());expect(calls.find(c=>c.url.endsWith('/order'))!.body).toEqual({order:['p1','chatgpt-subscription']});});
it('shows a failed connection test next to the service',async()=>{chainServer();await render();await click('平台 AI 模型');await click('测试');const text=document.body.textContent!;expect(text).toContain('模型服务认证失败，请检查密钥配置');expect(text).not.toContain('Incorrect API key provided');});
it('asks for confirmation before deleting an API service',async()=>{const calls=chainServer();await render();await click('平台 AI 模型');await click('删除 火山方舟');expect(calls.some(c=>c.method==='DELETE')).toBe(false);expect(document.body.textContent).toContain('删除「火山方舟」？');await click('删除');expect(calls.some(c=>c.method==='DELETE')).toBe(true);expect(document.body.textContent).not.toContain('••••ABCD');});
it('keeps the ChatGPT plan usable and explains API services on a server without provider support',async()=>{m.fetch.mockResolvedValue({ok:true,json:async()=>({chatgpt:{provider:'chatgpt',enabled:true,connected:false,email:null,plan:null,model:'gpt-6-luna',connectedAt:null},profiles:[]})});await render();await click('平台 AI 模型');expect(document.body.textContent).toContain('API 服务未启用');expect(button('添加 API 服务')).toBeUndefined();expect(button('连接 ChatGPT 账号作为平台模型')).toBeTruthy();});
it('uses danger confirm button when disabling platform staff and translates company enter/exit/settings audit actions',async()=>{
 m.api.staff.mockResolvedValue({staff:[{id:'other',displayName:'运营人员',email:'ops@example.invalid',status:'active',lastLoginAt:null},{id:'paused',displayName:'停用人员',email:'paused@example.invalid',status:'disabled',lastLoginAt:null}]});
 m.api.audit.mockResolvedValue({
  logs:[
   {id:'l1',createdAt:'2026-11-15T04:00:00Z',actor:{displayName:'平台管理员'},action:'platform_company_enter',targetId:'c1'},
   {id:'l2',createdAt:'2026-11-15T04:01:00Z',actor:{displayName:'平台管理员'},action:'platform_company_exit',targetId:'c1'},
   {id:'l3',createdAt:'2026-11-15T04:02:00Z',actor:{displayName:'平台管理员'},action:'platform.company.settings.update',targetId:'c1'},
  ],
  total:3,
  page:1,
 });
 await render();
 await click('平台人员');
 await click('停用');
 const disableConfirm=[...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b=>b.textContent?.trim()==='确认')!;
 expect(disableConfirm.getAttribute('data-variant')).toBe('danger');
 await click('取消');

 await click('启用');
 const enableConfirm=[...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b=>b.textContent?.trim()==='确认')!;
 expect(enableConfirm.getAttribute('data-variant')).toBe('primary');
 await click('取消');

 await click('操作记录');
 expect(host.textContent).toContain('进入公司后台');
 expect(host.textContent).toContain('退出公司后台');
 expect(host.textContent).toContain('调整公司设置');
 expect(host.textContent).not.toContain('platform_company_enter');
 expect(host.textContent).not.toContain('platform_company_exit');
 expect(host.textContent).not.toContain('platform.company.settings.update');
});

it('W67-Fix-D: decouples modal errors from page-level FailureNotice for createStaff and changeStaff',async()=>{
 m.api.staff.mockResolvedValue({staff:[{id:'other',displayName:'运营人员',email:'ops@example.invalid',status:'active',lastLoginAt:null}]});
 m.api.createStaff.mockRejectedValueOnce(new Error('邮箱已被占用'));
 m.api.updateStaff.mockRejectedValueOnce(new Error('停用人员失败'));
 await render();
 await click('平台人员');
 expect(host.querySelector('.mist-table-scroll')).toBeTruthy();

 // createStaff error stays inside dialog only
 await click('新增平台人员');
 await act(async()=>{fill('平台人员姓名','测试同事');fill('平台人员邮箱','dup@example.invalid');});
 await click('创建平台账号');
 const createDialog=document.querySelector('[role="dialog"]')!;
 expect(createDialog.textContent).toContain('邮箱已被占用');
 expect((document.body.textContent?.match(/邮箱已被占用/g)??[]).length).toBe(1);
 expect(host.textContent).not.toContain('平台设置未完成');
 await click('取消');

 // changeStaff error stays inside confirm dialog only
 await click('停用');
 await clickInDrawer('确认');
 const confirmDialog=document.querySelector('[role="dialog"]')!;
 expect(confirmDialog.textContent).toContain('停用人员失败');
 expect((document.body.textContent?.match(/停用人员失败/g)??[]).length).toBe(1);
 expect(host.textContent).not.toContain('平台设置未完成');
});

it('W67-Fix-D: guards double-click on resend invitation and distinguishes unconfirmed vs unsent invitation status',async()=>{
 let resolveResend!:(v:any)=>void;
 m.api.staff.mockResolvedValue({staff:[
  {id:'s1',displayName:'甲同事',email:'a@example.invalid',status:'active',lastLoginAt:null,invitation:{status:'unconfirmed'}},
  {id:'s2',displayName:'乙同事',email:'b@example.invalid',status:'active',lastLoginAt:null},
 ]});
 m.api.resendStaff.mockImplementationOnce(()=>new Promise(r=>{resolveResend=r;}));
 await render();
 await click('平台人员');
 expect(host.textContent).toContain('发送待确认');
 expect(host.textContent).toContain('尚未发送');

 const resendBtns=[...host.querySelectorAll<HTMLButtonElement>('button')].filter(b=>b.textContent?.trim()==='重发邀请');
 await act(async()=>{resendBtns[0].click();resendBtns[0].click();});
 expect(m.api.resendStaff).toHaveBeenCalledTimes(1);
 await act(async()=>resolveResend({invitation:{status:'unconfirmed',message:'邮件结果未知'}}));
 expect(document.body.textContent).toContain('发送待确认，请检查后重发');
 await click('关闭');

 m.api.resendStaff.mockResolvedValueOnce({invitation:{message:'尚未发起发送'}});
 await act(async()=>resendBtns[1].click());
 expect(document.body.textContent).toContain('尚未发送');
 expect(document.body.textContent).not.toContain('发送待确认，请检查后重发');
});

it('W67-Fix-D: guards unsaved defaults settings when switching sections',async()=>{
 await render();
 await act(async()=>fill('默认服务方案','enterprise'));
 await click('平台人员');
 expect(document.body.textContent).toContain('离开此页面？');
 expect(host.querySelector('[aria-label="默认服务方案"]')).toBeTruthy();
 await click('继续编辑');
 expect((host.querySelector('[aria-label="默认服务方案"]') as HTMLInputElement).value).toBe('enterprise');
 await click('平台人员');
 await click('放弃更改离开');
 expect(host.textContent).toContain('刷新人员');
});

it('W82-Fix-B: uses own-property lookup for audit actions and adds disabled title on create staff button',async()=>{
 m.api.audit.mockResolvedValue({logs:[{id:'l1',action:'toString',targetId:'t1',createdAt:'2026-12-10T01:00:00Z',actor:{displayName:'平台'}}],total:1});
 m.api.staff.mockResolvedValue({staff:[]});
 await render();
 await click('操作记录');
 expect(host.textContent).toContain('toString');
 expect(host.textContent).not.toContain('function toString');

 await click('平台人员');
 await click('新增平台人员');
 const createBtn=[...document.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent?.trim()==='创建平台账号')!;
 expect(createBtn.disabled).toBe(true);
 expect(createBtn.getAttribute('title')).toBe('请填写姓名和独立工作邮箱');
});
