// @vitest-environment jsdom
import React,{act} from 'react';import{createRoot,type Root}from'react-dom/client';import{afterEach,beforeEach,expect,it,vi}from'vitest';import{ToastProvider}from'../../../../components/mist';import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import {SaasAdminPage,memberState,servicePlanLabel}from'./SaasAdminPage';
const m=vi.hoisted(()=>({session:{sessionKey:'one',user:{platformRole:'platform_admin'} as any},api:{list:vi.fn(),members:vi.fn(),create:vi.fn(),update:vi.fn(),addMember:vi.fn(),removeMember:vi.fn(),resendMember:vi.fn(),companySettings:vi.fn()},enter:vi.fn(),go:vi.fn()}));
vi.mock('../runtime/auth',()=>({useMistSession:()=>m.session}));vi.mock('../runtime/platformAdmin',()=>({platformAdminApi:m.api,enterCompanyManagement:m.enter}));vi.mock('../nav',()=>({useNav:()=>({go:m.go})}));
const company={id:'c1',name:'雾织贸易',slug:'mistweave',status:'active',plan:'standard',seatLimit:10,members:1,workspaces:1,createdAt:'2026-10-19T00:00:00Z'};
let root:Root,host:HTMLDivElement;const text=(s:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()===s)!;
const wait=(fn:()=>void)=>vi.waitFor(async()=>{await act(async()=>{await Promise.resolve();});fn();});
const fill=(label:string,value:string)=>{const el=document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));};
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;m.session={sessionKey:'one',user:{platformRole:'platform_admin'}};for(const mock of Object.values(m.api))mock.mockReset();m.api.list.mockResolvedValue({companies:[company]});m.api.members.mockResolvedValue({members:[]});m.api.companySettings.mockResolvedValue({snapshot:{settings:{}}});host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();document.body.innerHTML='';});
const render=()=>act(async()=>root.render(<SaasAdminPage/>));
it('denies company-only administrators without requesting platform data',async()=>{m.session.user={platformRole:null};await render();expect(document.body.textContent).toContain('需要平台管理员身份');expect(m.api.list).not.toHaveBeenCalled();});
it('shows a real empty state',async()=>{m.api.list.mockResolvedValue({companies:[]});await render();await wait(()=>expect(document.body.textContent).toContain('尚未开通公司'));});
it('retries failed loading',async()=>{m.api.list.mockRejectedValueOnce(new Error('连接失败'));await render();await wait(()=>expect(document.body.textContent).toContain('连接失败'));await act(async()=>text('刷新').click());await wait(()=>expect(document.body.textContent).toContain('雾织贸易'));});
it('filters company list without modifying data',async()=>{await render();await wait(()=>expect(document.body.textContent).toContain('雾织贸易'));await act(async()=>fill('搜索公司','不存在'));expect(document.body.textContent).toContain('没有匹配的公司');expect(m.api.update).not.toHaveBeenCalled();});
it('validates create and reports invitation delivery after success',async()=>{m.api.create.mockResolvedValue({company,owner:{email:'owner@example.invalid'},invitation:{status:'sent',message:'邀请邮件已提交发送'}});await render();await act(async()=>text('开通公司').click());await act(async()=>text('确认开通').click());expect(m.api.create).not.toHaveBeenCalled();await act(async()=>{fill('公司名称','雾织贸易');fill('公司标识','mistweave');fill('公司管理员姓名','沈霁');fill('管理员登录邮箱','owner@example.invalid');});await act(async()=>text('确认开通').click());await wait(()=>expect(document.body.textContent).toContain('邀请邮件已提交发送'));expect(m.api.create).toHaveBeenCalledWith(expect.objectContaining({ownerEmail:'owner@example.invalid',slug:'mistweave'}));await act(async()=>text('关闭').click());expect(document.body.textContent).not.toContain('邀请邮件已提交发送');});
it('does not submit removal when cancelled',async()=>{m.api.members.mockResolvedValue({members:[{userId:'u1',displayName:'林澈',email:'lin@example.invalid',memberStatus:'active'}]});await render();await wait(()=>expect(text('管理')).toBeTruthy());await act(async()=>text('管理').click());await wait(()=>expect(text('移出公司')).toBeTruthy());await act(async()=>text('移出公司').click());await act(async()=>text('取消').click());expect(m.api.removeMember).not.toHaveBeenCalled();});
it('discards a prior identity response',async()=>{let resolve!:(v:any)=>void;m.api.list.mockReturnValueOnce(new Promise(r=>resolve=r));await render();m.session={sessionKey:'two',user:{platformRole:null}};await render();await act(async()=>resolve({companies:[company]}));expect(document.body.textContent).not.toContain('雾织贸易');expect(document.body.textContent).toContain('需要平台管理员身份');});

it('confirms service suspension before writing and preserves cancel',async()=>{await render();await wait(()=>expect(text('管理')).toBeTruthy());await act(async()=>text('管理').click());const select=document.querySelector('[aria-label="服务状态"]') as HTMLSelectElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(select,'suspended');select.dispatchEvent(new Event('change',{bubbles:true}));});await act(async()=>text('保存服务设置').click());expect(document.body.textContent).toContain('该公司的现有访问将立即失效');expect(m.api.update).not.toHaveBeenCalled();await act(async()=>text('取消').click());expect(m.api.update).not.toHaveBeenCalled();});

it('directly opens the company backend without a reason or time limit',async()=>{m.enter.mockResolvedValue({});await render();await wait(()=>expect(text('管理')).toBeTruthy());await act(async()=>text('管理').click());
 expect(document.body.textContent).not.toContain('代管');expect(document.querySelector('[aria-label="代管原因"]')).toBeNull();expect(text('进入公司后台').disabled).toBe(false);await act(async()=>text('进入公司后台').click());
 await wait(()=>expect(m.go).toHaveBeenCalledWith('admin-panel'));expect(m.enter).toHaveBeenCalledWith('c1');});

it('allows opening the backend of a suspended company',async()=>{m.api.list.mockResolvedValue({companies:[{...company,status:'suspended'}]});await render();await wait(()=>expect(text('管理')).toBeTruthy());await act(async()=>text('管理').click());expect(text('进入公司后台').disabled).toBe(false);});

it('reads the current legal name from company settings',async()=>{m.api.companySettings.mockResolvedValue({snapshot:{settings:{companyProfile:{legalName:'雾织贸易有限公司'}}}});await render();await wait(()=>expect(text('管理')).toBeTruthy());await act(async()=>text('管理').click());await wait(()=>expect(document.body.textContent).toContain('雾织贸易有限公司'));});
it('labels a registration awaiting approval as pending, not disabled', () => {
  expect(memberState({ accountStatus: 'pending', memberStatus: 'pending' }).label).toBe('待审批');
  expect(memberState({ accountStatus: 'disabled', memberStatus: 'active' }).label).toBe('账号停用');
  expect(memberState({ accountStatus: 'rejected', memberStatus: 'pending' }).label).toBe('已拒绝');
  expect(memberState({ accountStatus: 'active', memberStatus: 'suspended' }).label).toBe('已暂停');
});

it('separates the administrator business job and explicit password onboarding from email delivery',async()=>{
 m.api.create.mockResolvedValue({company:{...company,id:'manual'},owner:{email:'operator@example.invalid'},invitation:{status:'manual',message:'账号已开通。'}});
 await render();await act(async()=>text('开通公司').click());
 const choose=(label:string,value:string)=>{const e=document.querySelector(`[aria-label="${label}"]`) as HTMLSelectElement;Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(e,value);e.dispatchEvent(new Event('change',{bubbles:true}));};
 expect((document.querySelector('[aria-label="业务岗位"]') as HTMLSelectElement).value).toBe('');
 await act(async()=>{fill('公司名称','青屿服饰');fill('公司标识','qingyu-demo');fill('公司管理员姓名','叶澄');fill('管理员登录邮箱','operator@example.invalid');choose('业务岗位','role-finance');choose('账号开通方式','password');});
 await act(async()=>text('确认开通').click());expect(m.api.create).not.toHaveBeenCalled();
 await act(async()=>fill('初始密码','DemoCompany7!'));await act(async()=>text('确认开通').click());
 await wait(()=>expect(m.api.create).toHaveBeenCalled());
 expect(m.api.create).toHaveBeenCalledWith(expect.objectContaining({ownerRoleCode:'role-finance',deliveryMode:'password',initialPassword:'DemoCompany7!'}));
 expect(document.querySelector('[aria-label="初始密码"]')).toBeNull();
 expect(document.body.textContent).not.toContain('DemoCompany7!');
});

it('W30 P2-3a: restricts onboarding business job options to legal top-level roles and omits retired/root-disallowed roles',async()=>{
 m.api.create.mockResolvedValue({company:{...company,id:'top-level'},owner:{email:'gm@example.invalid'},invitation:{status:'sent',message:'邀请邮件已提交发送'}});
 await render();await act(async()=>text('开通公司').click());
 const select=document.querySelector('[aria-label="业务岗位"]') as HTMLSelectElement;
 const values=[...select.options].map(o=>o.value);
 const labels=[...select.options].map(o=>o.textContent?.trim());
 expect(values).toEqual(['','role-super-admin','role-finance','role-qc','role-logistics']);
 expect(labels).toEqual(['稍后在公司后台建部门后设置','总经理','财务','QC','后勤']);
 for(const forbidden of ['role-admin','role-sales-manager','role-sales']){
  expect(values).not.toContain(forbidden);
 }
 for(const forbiddenLabel of ['领导','销售主管','业务员']){
  expect(labels).not.toContain(forbiddenLabel);
 }
 // 选定顶层岗位 role-super-admin 可正常提交
 await act(async()=>{
  fill('公司名称','云岚科技');
  fill('公司标识','yunlan-demo');
  fill('公司管理员姓名','林致');
  fill('管理员登录邮箱','gm@example.invalid');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(select,'role-super-admin');
  select.dispatchEvent(new Event('change',{bubbles:true}));
 });
 await act(async()=>text('确认开通').click());
 await wait(()=>expect(m.api.create).toHaveBeenCalledWith(expect.objectContaining({ownerRoleCode:'role-super-admin'})));
});

it('removes the duplicate members column, provides a clear-filter action in empty search state, and syncs drawer edit fields on refresh',async()=>{
 m.api.list
  .mockResolvedValueOnce({companies:[company]})
  .mockResolvedValueOnce({companies:[{...company,status:'suspended',plan:'enterprise',seatLimit:25}]});
 await render();
 await wait(()=>expect(document.body.textContent).toContain('雾织贸易'));
 const headers=[...host.querySelectorAll('[role="columnheader"], th')].map(el=>el.textContent?.trim());
 expect(headers).toContain('席位');
 expect(headers).not.toContain('成员 / 席位');

 await act(async()=>fill('搜索公司','不存在'));
 expect(document.body.textContent).toContain('没有匹配的公司');
 expect(text('清除筛选')).toBeTruthy();
 await act(async()=>text('清除筛选').click());
 expect(document.body.textContent).toContain('雾织贸易');

 await act(async()=>text('管理').click());
 const statusSelect=()=>document.querySelector('[aria-label="服务状态"]') as HTMLSelectElement;
 const seatsInput=()=>document.querySelector('input[type="number"]') as HTMLInputElement;
 expect(statusSelect().value).toBe('active');
 expect(seatsInput().value).toBe('10');

 await act(async()=>text('刷新').click());
 await wait(()=>{
  expect(statusSelect().value).toBe('suspended');
  expect(seatsInput().value).toBe('25');
 });
});

it('W67-Fix-D: shows confirmation action errors inside the active confirm dialog without duplicating in the drawer',async()=>{
 m.api.update.mockRejectedValueOnce(new Error('停用公司失败'));
 m.api.removeMember.mockRejectedValueOnce(new Error('移出成员失败'));
 m.api.members.mockResolvedValue({members:[{userId:'u1',displayName:'林澈',email:'lin@example.invalid',memberStatus:'active'}]});
 await render();
 await wait(()=>expect(text('管理')).toBeTruthy());
 await act(async()=>text('管理').click());

 // Inputs expose accessible aria-labels
 expect(document.querySelector('[aria-label="服务方案"]')).toBeTruthy();
 expect(document.querySelector('[aria-label="席位上限"]')).toBeTruthy();
 expect(document.querySelector('[aria-label="管理 雾织贸易"]')).toBeTruthy();
 expect(document.querySelector('[aria-label="移出 林澈"]')).toBeTruthy();

 // Status confirmation failure renders inside confirm dialog, not duplicated in drawer
 const select=document.querySelector('[aria-label="服务状态"]') as HTMLSelectElement;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(select,'suspended');select.dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>text('保存服务设置').click());
 const dialogs=()=>[...document.querySelectorAll<HTMLElement>('.mist-dialog[role="dialog"]')];
 const confirmDialog=()=>dialogs().find(d=>d.textContent?.includes('更改公司状态')||d.textContent?.includes('移出公司'))!;
 await act(async()=>[...confirmDialog().querySelectorAll('button')].find(b=>b.textContent?.trim()==='确认')!.click());
 await wait(()=>expect(confirmDialog().textContent).toContain('停用公司失败'));
 expect((document.body.textContent?.match(/停用公司失败/g)??[]).length).toBe(1);
 await act(async()=>[...confirmDialog().querySelectorAll('button')].find(b=>b.textContent?.trim()==='取消')!.click());

 // Member removal confirmation failure also renders inside confirm dialog
 await wait(()=>expect(text('移出公司')).toBeTruthy());
 await act(async()=>text('移出公司').click());
 await act(async()=>[...confirmDialog().querySelectorAll('button')].find(b=>b.textContent?.trim()==='确认')!.click());
 await wait(()=>expect(confirmDialog().textContent).toContain('移出成员失败'));
 expect((document.body.textContent?.match(/移出成员失败/g)??[]).length).toBe(1);
});

it('W67-Fix-D: guards unsaved new-company and service-settings forms and toasts on member add success',async()=>{
 m.api.addMember.mockResolvedValue({});
 await act(async()=>root.render(<ToastProvider><SaasAdminPage/></ToastProvider>));
 await wait(()=>expect(text('开通公司')).toBeTruthy());

 // Unsaved guard on new-company dialog
 await act(async()=>text('开通公司').click());
 await act(async()=>fill('公司名称','草稿公司'));
 await act(async()=>text('取消').click());
 expect(document.body.textContent).toContain('离开此页面？');
 await act(async()=>text('继续编辑').click());
 expect((document.querySelector('[aria-label="公司名称"]') as HTMLInputElement).value).toBe('草稿公司');
 await act(async()=>text('取消').click());
 await act(async()=>text('放弃更改离开').click());
 expect(document.querySelector('[aria-label="公司名称"]')).toBeNull();

 // Toast on member add success + unsaved guard on service-settings drawer
 await act(async()=>text('管理').click());
 await act(async()=>fill('添加成员邮箱','member@example.invalid'));
 await act(async()=>text('加入公司').click());
 await wait(()=>expect(m.api.addMember).toHaveBeenCalledWith('c1','member@example.invalid'));
 await wait(()=>expect(document.body.textContent).toContain('成员已加入公司'));

 const planSelect=document.querySelector('[aria-label="服务方案"]') as HTMLSelectElement;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(planSelect,'__custom__');planSelect.dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>fill('自定义服务方案','enterprise'));
 const closeBtn=document.querySelector<HTMLButtonElement>('aside[role="dialog"] button[aria-label="关闭"]')!;
 await act(async()=>closeBtn.click());
 expect(document.body.textContent).toContain('离开此页面？');
 await act(async()=>text('放弃更改离开').click());
 expect(document.querySelector('aside[role="dialog"]')).toBeNull();
});

it('W128-Fix: maps standard service plan in both list and drawer select, preserves custom plan strings',async()=>{
 expect(servicePlanLabel('standard')).toBe('标准服务');
 expect(servicePlanLabel('enterprise')).toBe('enterprise');
 const customCompany={...company,id:'c2',name:'云帆纺织',slug:'yunfan',plan:'enterprise'};
 const standardCompany2={...company,id:'c3',name:'青石布业',slug:'qingshi',plan:'standard'};
 m.api.list.mockResolvedValue({companies:[company,customCompany,standardCompany2]});
 m.api.update.mockResolvedValue({ok:true});
 await render();
 await wait(()=>expect(document.body.textContent).toContain('雾织贸易'));

 // 公司列表单元格实际渲染中文「标准服务」
 const companyTable=host.querySelector('[role="table"][aria-label="公司列表"]')!;
 expect(companyTable.textContent).toContain('标准服务');
 expect(companyTable.textContent).toContain('enterprise');

 // 默认 standard 公司：抽屉下拉显示「标准服务」而非原始 standard
 await act(async()=>(document.querySelector('[aria-label="管理 雾织贸易"]') as HTMLButtonElement).click());
 const planSelect=()=>document.querySelector('[aria-label="服务方案"]') as HTMLSelectElement;
 expect(planSelect().tagName).toBe('SELECT');
 expect(planSelect().value).toBe('standard');
 expect(planSelect().selectedOptions[0]?.textContent?.trim()).toBe('标准服务');
 expect(document.querySelector('[aria-label="自定义服务方案"]')).toBeNull();
 // 纯空格自定义方案被拦截；切到另一家 standard 公司时 customPlanMode 重置
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(planSelect(),'__custom__');planSelect().dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>fill('自定义服务方案','   '));
 await act(async()=>text('保存服务设置').click());
 expect(document.body.textContent).toContain('请填写服务方案。');
 expect(m.api.update).not.toHaveBeenCalled();

 // 从已切到自定义未保存的 standard 公司切换到另一家 standard 公司，customPlanMode 重置
 await act(async()=>document.querySelector<HTMLButtonElement>('aside[role="dialog"] button[aria-label="关闭"]')!.click());
 await act(async()=>text('放弃更改离开').click());
 await act(async()=>(document.querySelector('[aria-label="管理 青石布业"]') as HTMLButtonElement).click());
 expect(planSelect().value).toBe('standard');
 expect(document.querySelector('[aria-label="自定义服务方案"]')).toBeNull();

 // 切到自定义并输入保存
 await act(async()=>document.querySelector<HTMLButtonElement>('aside[role="dialog"] button[aria-label="关闭"]')!.click());
 await act(async()=>(document.querySelector('[aria-label="管理 雾织贸易"]') as HTMLButtonElement).click());
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(planSelect(),'__custom__');planSelect().dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>fill('自定义服务方案','pro-annual'));
 await act(async()=>text('保存服务设置').click());
 await wait(()=>expect(m.api.update).toHaveBeenCalledWith('c1',expect.objectContaining({plan:'pro-annual'})));

 // 切换至已有自定义方案公司：完整兼容保留并展示原值，可切回标准服务
 await act(async()=>document.querySelector<HTMLButtonElement>('aside[role="dialog"] button[aria-label="关闭"]')!.click());
 await act(async()=>(document.querySelector('[aria-label="管理 云帆纺织"]') as HTMLButtonElement).click());
 expect(planSelect().value).toBe('enterprise');
 expect(planSelect().selectedOptions[0]?.textContent?.trim()).toBe('enterprise');
 expect(document.querySelector('[aria-label="自定义服务方案"]')).toBeNull();
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(planSelect(),'standard');planSelect().dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>text('保存服务设置').click());
 await wait(()=>expect(m.api.update).toHaveBeenCalledWith('c2',expect.objectContaining({plan:'standard'})));

 // 带首尾空格保存 standard 时自动收起自定义输入框
 await act(async()=>document.querySelector<HTMLButtonElement>('aside[role="dialog"] button[aria-label="关闭"]')!.click());
 await act(async()=>(document.querySelector('[aria-label="管理 青石布业"]') as HTMLButtonElement).click());
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(planSelect(),'__custom__');planSelect().dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>fill('自定义服务方案','  standard  '));
 await act(async()=>text('保存服务设置').click());
 await wait(()=>expect(m.api.update).toHaveBeenCalledWith('c3',expect.objectContaining({plan:'standard'})));
 expect(document.querySelector('[aria-label="自定义服务方案"]')).toBeNull();
 expect(planSelect().value).toBe('standard');
});

it('W128-Fix: shows credentials dialog alone after company creation and opens drawer only after closing dialog',async()=>{
 const created={...company,id:'c-new',name:'新禾服饰',slug:'xinhe-demo'};
 m.api.list
  .mockResolvedValueOnce({companies:[company]})
  .mockResolvedValueOnce({companies:[company,created]});
 m.api.create.mockResolvedValueOnce({company:created,owner:{email:'xinhe@example.invalid'},invitation:{status:'manual',message:'账号已开通。'}});
 m.api.resendMember.mockResolvedValueOnce({invitation:{status:'sent',message:'邀请已重发'}});
 m.api.members.mockResolvedValue({members:[{userId:'u1',displayName:'林澈',email:'lin@example.invalid',memberStatus:'active'}]});
 await render();
 await wait(()=>expect(text('开通公司')).toBeTruthy());
 await act(async()=>text('开通公司').click());
 const choose=(label:string,value:string)=>{const e=document.querySelector(`[aria-label="${label}"]`) as HTMLSelectElement;Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(e,value);e.dispatchEvent(new Event('change',{bubbles:true}));};
 await act(async()=>{fill('公司名称','新禾服饰');fill('公司标识','xinhe-demo');fill('公司管理员姓名','顾明');fill('管理员登录邮箱','xinhe@example.invalid');choose('账号开通方式','password');fill('初始密码','DemoPass9!');});
 await act(async()=>text('确认开通').click());

 // 弹窗单独展示，右侧详情抽屉暂缓展开（零双层叠压）
 await wait(()=>expect(document.body.textContent).toContain('公司账号已开通'));
 expect(document.querySelector('aside[role="dialog"]')).toBeNull();
 expect(document.body.textContent).toContain('xinhe@example.invalid');

 // 关闭弹窗后立即展开新公司详情抽屉
 await act(async()=>text('关闭').click());
 await wait(()=>expect(document.querySelector('aside[role="dialog"]')).not.toBeNull());
 const drawer=document.querySelector('aside[role="dialog"]')!;
 expect(drawer.textContent).toContain('新禾服饰');
 expect(drawer.textContent).toContain('xinhe-demo');

 // 抽屉内重发邀请时同样避免双层叠压，且关闭弹窗后保留抽屉与未保存草稿
 await act(async()=>fill('席位上限','50'));
 await act(async()=>text('重发邀请').click());
 await wait(()=>expect(document.body.textContent).toContain('公司账号邀请'));
 expect(document.querySelector('aside[role="dialog"]')).toBeNull();
 await act(async()=>text('关闭').click());
 expect(document.querySelector('aside[role="dialog"]')).not.toBeNull();
 expect((document.querySelector('[aria-label="席位上限"]') as HTMLInputElement).value).toBe('50');
});

it('W107: paginates company list and company members at 20 rows, resets on filter change, keeps page on drawer open, and clamps 22->20->21 to 1/2',async()=>{
 const makeCompany=(i:number,status:'active'|'suspended')=>({
  id:`co-${String(i).padStart(3,'0')}`,
  name:`公司-${String(i).padStart(3,'0')}`,
  slug:`co-${String(i).padStart(3,'0')}`,
  status,
  plan:'standard',
  seatLimit:10,
  members:1,
  workspaces:1,
  createdAt:'2026-10-19T00:00:00Z',
 });
 const all42=[
  ...Array.from({length:22},(_,i)=>makeCompany(i+1,'active')),
  ...Array.from({length:20},(_,i)=>makeCompany(i+23,'suspended')),
 ];
 const members25=Array.from({length:25},(_,i)=>({
  userId:`mem-${String(i).padStart(3,'0')}`,
  displayName:`成员-${String(i).padStart(3,'0')}`,
  email:`m${i+1}@example.invalid`,
  memberStatus:'active',
  accountStatus:'active',
 }));
 m.api.list.mockResolvedValueOnce({companies:all42});
 m.api.members.mockResolvedValueOnce({members:members25});
 await render();
 const table=()=>host.querySelector<HTMLElement>('[role="table"][aria-label="公司列表"]')!;
 const rowsOf=(el:HTMLElement)=>[...el.querySelectorAll<HTMLElement>('[role="row"]')].slice(1);
 const btnIn=(el:HTMLElement,name:string)=>el.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)??undefined;
 await wait(()=>expect(rowsOf(table())).toHaveLength(20));
 expect(table().textContent).toContain('1 / 3');
 // Go to 3/3 (2 rows)
 await act(async()=>btnIn(table(),'下一页')!.click());
 await act(async()=>btnIn(table(),'下一页')!.click());
 expect(rowsOf(table())).toHaveLength(2);
 expect(table().textContent).toContain('3 / 3');
 // Filter status=active (42 -> 22): resets to 1/2
 const statusSelect=document.querySelector('[aria-label="公司状态"]') as HTMLSelectElement;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(statusSelect,'active');statusSelect.dispatchEvent(new Event('change',{bubbles:true}));});
 expect(rowsOf(table())).toHaveLength(20);
 expect(table().textContent).toContain('1 / 2');
 // Go to 2/2 (2 rows), click row to open Drawer -> stays on 2/2, members paginated at 20
 await act(async()=>btnIn(table(),'下一页')!.click());
 expect(rowsOf(table())).toHaveLength(2);
 expect(table().textContent).toContain('2 / 2');
 await act(async()=>rowsOf(table())[0].click());
 expect(table().textContent).toContain('2 / 2');
 const memberTable=()=>document.querySelector<HTMLElement>('[role="table"][aria-label="公司成员"]')!;
 await wait(()=>expect(rowsOf(memberTable())).toHaveLength(20));
 expect(memberTable().textContent).toContain('1 / 2');
 await act(async()=>btnIn(memberTable(),'下一页')!.click());
 expect(rowsOf(memberTable())).toHaveLength(5);
 expect(memberTable().textContent).toContain('2 / 2');
 // Clamp member list 25 -> 20 -> 21 to 1/2
 m.api.members.mockResolvedValueOnce({members:members25.slice(0,20)});
 await act(async()=>text('刷新成员').click());
 await wait(()=>expect(btnIn(memberTable(),'下一页')).toBeUndefined());
 m.api.members.mockResolvedValueOnce({members:members25.slice(0,21)});
 await act(async()=>text('刷新成员').click());
 await wait(()=>expect(memberTable().textContent).toContain('1 / 2'));
 expect(rowsOf(memberTable())).toHaveLength(20);
 // Close drawer, stay on page 2/2 of companies and clamp 22 -> 20 -> 21 to 1/2
 await act(async()=>document.querySelector<HTMLButtonElement>('aside[role="dialog"] button[aria-label="关闭"]')!.click());
 expect(table().textContent).toContain('2 / 2');
 m.api.list.mockResolvedValueOnce({companies:[...all42.slice(0,20),...all42.slice(22)]});
 await act(async()=>text('刷新').click());
 await wait(()=>expect(btnIn(table(),'下一页')).toBeUndefined());
 m.api.list.mockResolvedValueOnce({companies:[...all42.slice(0,21),...all42.slice(22)]});
 await act(async()=>text('刷新').click());
 await wait(()=>expect(table().textContent).toContain('1 / 2'));
 expect(rowsOf(table())).toHaveLength(20);
 // Stats still show full company count (41 = 21 active + 20 suspended)
 expect(host.textContent).toContain('41');
});

it('W175: preserves dynamic custom plan, drawer title, slug, and dynamic errors verbatim in en-US while keeping static labels translated',async()=>{
 try{
  const catalogueCompany={...company,id:'c-i18n',name:'确认关闭',slug:'尚未填写',plan:'财务报表金额无效',legalName:null};
  m.api.list.mockResolvedValue({companies:[catalogueCompany]});
  m.api.companySettings.mockResolvedValue({snapshot:{settings:{}}});
  m.api.members.mockRejectedValueOnce(new Error('确认关闭'));
  await act(async()=>{
   setInterfaceLanguage('en-US');
   await ensureEnglishCatalogue();
  });
  await render();
  await wait(()=>expect(document.querySelector('button[aria-label*="确认关闭"]')).toBeTruthy());

  // DataTable keeps custom plan and Mono slug verbatim while avoiding dictionary translation
  const companyTable=host.querySelector('[role="table"]')!;
  expect(companyTable.textContent).toContain('财务报表金额无效');
  expect(companyTable.textContent).not.toContain('Invalid financial report amount');
  expect(companyTable.querySelector('.mist-mono')?.textContent).toBe('尚未填写');
  expect(companyTable.querySelector('.mist-mono')?.textContent).not.toBe('Not filled in yet');

  await act(async()=>(document.querySelector('button[aria-label*="确认关闭"]') as HTMLButtonElement).click());

  // Drawer title/sub keep dynamic company name and slug verbatim
  const drawer=document.querySelector('aside[role="dialog"]')!;
  const drawerTitle=drawer.querySelector('.mist-drawer-h b');
  const drawerSub=drawer.querySelector('.mist-drawer-h small');
  expect(drawerTitle?.textContent).toBe('确认关闭');
  expect(drawerTitle?.textContent).not.toBe('Confirm close');
  expect(drawerSub?.textContent).toBe('尚未填写');
  expect(drawerSub?.textContent).not.toBe('Not filled in yet');
  // Static fallback label for legalName stays translated
  expect(drawer.textContent).toContain('Not filled in yet');
  // Dynamic error message inside Banner stays verbatim (not translated to 'Confirm close')
  await wait(()=>expect(drawer.querySelector('.mist-banner')?.textContent).toContain('确认关闭'));
  expect(drawer.querySelector('.mist-banner')?.textContent).not.toContain('Confirm close');

  // Dynamic savedCustomPlan option keeps preserveLabel verbatim while static plan options translate
  const planSelect=document.querySelector('aside[role="dialog"] select[aria-label="Service Plan"], aside[role="dialog"] select[aria-label="服务方案"]') as HTMLSelectElement;
  expect(planSelect).toBeTruthy();
  const optionLabels=[...planSelect.options].map(o=>o.textContent?.trim());
  expect(optionLabels).toEqual(['Standard','财务报表金额无效','Custom']);
  expect(planSelect.value).toBe('财务报表金额无效');
  expect(planSelect.selectedOptions[0]?.textContent?.trim()).toBe('财务报表金额无效');
 }finally{
  act(()=>{setInterfaceLanguage('zh-CN');});
  localStorage.removeItem('bambook.device.locale');
 }
});

it('W175: sets maxLength on inputs matching backend platform constraints and validates initialPassword UTF-8 byte length without silent truncation',async()=>{
 const customCompany={...company,id:'c-custom',plan:'pro-plan'};
 m.api.list.mockResolvedValue({companies:[customCompany]});
 await render();
 await wait(()=>expect(text('开通公司')).toBeTruthy());

 // Create dialog inputs
 await act(async()=>text('开通公司').click());
 expect((document.querySelector('[aria-label="公司名称"]') as HTMLInputElement).maxLength).toBe(120);
 expect((document.querySelector('[aria-label="公司标识"]') as HTMLInputElement).maxLength).toBe(50);
 expect((document.querySelector('[aria-label="公司管理员姓名"]') as HTMLInputElement).maxLength).toBe(120);
 expect((document.querySelector('[aria-label="管理员登录邮箱"]') as HTMLInputElement).maxLength).toBe(254);
 const deliverySelect=document.querySelector('[aria-label="账号开通方式"]') as HTMLSelectElement;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(deliverySelect,'password');deliverySelect.dispatchEvent(new Event('change',{bubbles:true}));});
 const passwordInput=document.querySelector('[aria-label="初始密码"]') as HTMLInputElement;
 expect(passwordInput.maxLength).toBe(-1);

 // Fill valid company fields, then test >72 ASCII chars and >72 UTF-8 bytes (multi-byte <72 chars)
 await act(async()=>{
  fill('公司名称','字节校验公司');
  fill('公司标识','byte-check');
  fill('公司管理员姓名','林测');
  fill('管理员登录邮箱','byte@example.invalid');
  fill('初始密码','A'.repeat(72)+'1');
 });
 await act(async()=>text('确认开通').click());
 expect(m.api.create).not.toHaveBeenCalled();
 expect(document.body.textContent).toContain('密码不能超过 72 字节，请缩短后重试。');

 await act(async()=>fill('初始密码','密'.repeat(25)+'a1'));
 expect(('密'.repeat(25)+'a1').length).toBe(27);
 expect(new TextEncoder().encode('密'.repeat(25)+'a1').length).toBe(77);
 await act(async()=>text('确认开通').click());
 expect(m.api.create).not.toHaveBeenCalled();
 expect(document.body.textContent).toContain('密码不能超过 72 字节，请缩短后重试。');

 await act(async()=>text('取消').click());
 await act(async()=>text('放弃更改离开').click());

 // Drawer inputs: custom plan and add member email
 await act(async()=>text('管理').click());
 const planSelect=document.querySelector('[aria-label="服务方案"]') as HTMLSelectElement;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(planSelect,'__custom__');planSelect.dispatchEvent(new Event('change',{bubbles:true}));});
 expect((document.querySelector('[aria-label="自定义服务方案"]') as HTMLInputElement).maxLength).toBe(80);
 expect((document.querySelector('[aria-label="添加成员邮箱"]') as HTMLInputElement).maxLength).toBe(254);
});

it('W175: suppresses stale nav/toast/reload/state updates after identity switch or unmount and guards double-submit',async()=>{
 m.enter.mockReset();
 m.go.mockReset();
 let resolveEnter!:(v:any)=>void;
 m.enter.mockImplementationOnce(()=>new Promise(r=>{resolveEnter=r;}));
 await render();
 await wait(()=>expect(text('管理')).toBeTruthy());
 await act(async()=>text('管理').click());

 // Same-tick double-click on enterCompanyManagement only fires once
 const enterBtn=text('进入公司后台');
 await act(async()=>{enterBtn.click();enterBtn.click();});
 expect(m.enter).toHaveBeenCalledTimes(1);

 // Identity changes before enter resolves -> nav.go must NOT run
 m.session={sessionKey:'two',user:{platformRole:'platform_admin'}};
 await render();
 await act(async()=>{resolveEnter({});await Promise.resolve();});
 expect(m.go).not.toHaveBeenCalled();

 // Unmount before enter resolves -> nav.go must NOT run
 let resolveEnterUnmount!:(v:any)=>void;
 m.enter.mockImplementationOnce(()=>new Promise(r=>{resolveEnterUnmount=r;}));
 await wait(()=>expect(text('管理')).toBeTruthy());
 await act(async()=>text('管理').click());
 await act(async()=>text('进入公司后台').click());
 await act(async()=>root.unmount());
 await act(async()=>{resolveEnterUnmount({});await Promise.resolve();});
 expect(m.go).not.toHaveBeenCalled();

 // Remount and verify addMember & restore membership skip stale reload/toast on identity switch
 root=createRoot(host);
 m.session={sessionKey:'three',user:{platformRole:'platform_admin'}};
 m.api.members.mockResolvedValue({members:[{userId:'u-left',displayName:'离岗甲',email:'left@example.invalid',memberStatus:'left',accountStatus:'active'}]});
 let resolveAdd!:(v:any)=>void;
 m.api.addMember.mockImplementationOnce(()=>new Promise(r=>{resolveAdd=r;}));
 await act(async()=>root.render(<ToastProvider><SaasAdminPage/></ToastProvider>));
 await wait(()=>expect(text('管理')).toBeTruthy());
 await act(async()=>text('管理').click());
 await wait(()=>expect(text('恢复归属')).toBeTruthy());
 const listCallsBefore=m.api.list.mock.calls.length;
 const memberCallsBefore=m.api.members.mock.calls.length;
 await act(async()=>fill('添加成员邮箱','new@example.invalid'));
 const joinBtn=text('加入公司');
 await act(async()=>{joinBtn.click();joinBtn.click();});
 expect(m.api.addMember).toHaveBeenCalledTimes(1);
 m.session={sessionKey:'four',user:{platformRole:null}};
 await act(async()=>root.render(<ToastProvider><SaasAdminPage/></ToastProvider>));
 await act(async()=>{resolveAdd({});await Promise.resolve();});
 expect(m.api.list.mock.calls.length).toBe(listCallsBefore);
 expect(m.api.members.mock.calls.length).toBe(memberCallsBefore);
 expect(document.body.textContent).not.toContain('成员已加入公司');

 // Restore membership stale identity check
 m.session={sessionKey:'five',user:{platformRole:'platform_admin'}};
 let resolveRestore!:(v:any)=>void;
 m.api.addMember.mockImplementationOnce(()=>new Promise(r=>{resolveRestore=r;}));
 await act(async()=>root.render(<ToastProvider><SaasAdminPage/></ToastProvider>));
 await wait(()=>expect(text('管理')).toBeTruthy());
 await act(async()=>text('管理').click());
 await wait(()=>expect(text('恢复归属')).toBeTruthy());
 const listCallsRestoreBefore=m.api.list.mock.calls.length;
 const memberCallsRestoreBefore=m.api.members.mock.calls.length;
 await act(async()=>text('恢复归属').click());
 m.session={sessionKey:'six',user:{platformRole:null}};
 await act(async()=>root.render(<ToastProvider><SaasAdminPage/></ToastProvider>));
 await act(async()=>{resolveRestore({});await Promise.resolve();});
 expect(m.api.list.mock.calls.length).toBe(listCallsRestoreBefore);
 expect(m.api.members.mock.calls.length).toBe(memberCallsRestoreBefore);

 // Resend invitation stale identity check
 m.session={sessionKey:'seven',user:{platformRole:'platform_admin'}};
 m.api.members.mockResolvedValue({members:[{userId:'u-active',displayName:'在岗乙',email:'active@example.invalid',memberStatus:'active',accountStatus:'active'}]});
 let resolveResend!:(v:any)=>void;
 m.api.resendMember.mockImplementationOnce(()=>new Promise(r=>{resolveResend=r;}));
 await act(async()=>root.render(<ToastProvider><SaasAdminPage/></ToastProvider>));
 await wait(()=>expect(text('管理')).toBeTruthy());
 await act(async()=>text('管理').click());
 await wait(()=>expect(text('重发邀请')).toBeTruthy());
 await act(async()=>text('重发邀请').click());
 m.session={sessionKey:'eight',user:{platformRole:null}};
 await act(async()=>root.render(<ToastProvider><SaasAdminPage/></ToastProvider>));
 await act(async()=>{resolveResend({invitation:{status:'sent',message:'旧邀请回执'}});await Promise.resolve();});
 expect(document.body.textContent).not.toContain('旧邀请回执');
});

it('W175: prevents stale A->B->A mutation from clearing busy state or showing error while new request is active',async()=>{
 let rejectFirst!:(err:Error)=>void;
 let resolveSecond!:(val:any)=>void;
 m.api.update
  .mockImplementationOnce(()=>new Promise((_res,rej)=>{rejectFirst=rej;}))
  .mockImplementationOnce(()=>new Promise(res=>{resolveSecond=res;}));
 m.session={sessionKey:'sess-A',user:{platformRole:'platform_admin'}};
 await render();
 await wait(()=>expect(text('管理')).toBeTruthy());
 await act(async()=>text('管理').click());
 await act(async()=>fill('席位上限','20'));
 await act(async()=>text('保存服务设置').click());
 expect(m.api.update).toHaveBeenCalledTimes(1);

 // Switch A -> B -> A while req #1 is still in flight
 m.session={sessionKey:'sess-B',user:{platformRole:'platform_admin'}};
 await render();
 m.session={sessionKey:'sess-A',user:{platformRole:'platform_admin'}};
 await render();
 await wait(()=>expect(text('管理')).toBeTruthy());
 await act(async()=>text('管理').click());
 await act(async()=>fill('席位上限','30'));
 await act(async()=>text('保存服务设置').click());
 expect(m.api.update).toHaveBeenCalledTimes(2);
 expect(text('保存服务设置').disabled).toBe(true);

 // Stale req #1 rejects after returning to sess-A: must NOT clear busy state or display stale error
 await act(async()=>{rejectFirst(new Error('旧请求失败'));await Promise.resolve();});
 expect(document.body.textContent).not.toContain('旧请求失败');
 expect(text('保存服务设置').disabled).toBe(true);

 // Clicking save again while req #2 is active must still be blocked by busyRef
 await act(async()=>text('保存服务设置').click());
 expect(m.api.update).toHaveBeenCalledTimes(2);

 // Active req #2 resolves cleanly and releases busy state
 await act(async()=>{resolveSecond({ok:true});await Promise.resolve();});
 await wait(()=>expect(text('保存服务设置').disabled).toBe(false));
});
