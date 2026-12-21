// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {getAllByRole,getByLabelText,getByRole,queryByRole} from '@testing-library/dom';
import {CustomerPage} from './CustomerPage';
import {customerRows} from './CustomerList';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../services/interfaceLanguage';
import {PageNavigationGuardContext,usePageNavigationController} from '../../../../components/mist/pageNavigation';
import {Nav,type Route} from '../nav';
import {createMistState} from '../../../../server/src/shared/mistWorkspace';
const bridge=vi.hoisted(()=>({current:null as any,canCreate:true,canAdmin:true,canCredit:true,canShipments:true,localMode:true,sessionKey:undefined as string|undefined}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>bridge.current,useOptionalMistWorkspace:()=>bridge.current}));
vi.mock('../runtime/auth', () => { const useMistSession = ()=>({sessionKey:bridge.sessionKey,user:{id:'local',displayName:'本地操作员'},localMode:bridge.localMode,hasPermission:(scope:string)=>scope==='relations:admin'?bridge.canAdmin:scope==='risk:admin'?bridge.canCredit:scope==='shipments:read'?bridge.canShipments:scope.endsWith(':read')||bridge.canCreate,canAccessView:()=>true}); return { useMistSession, useOptionalMistSession: useMistSession }; });
let host:HTMLDivElement,root:Root|undefined;const go=vi.fn(),openAI=vi.fn();
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;go.mockReset();openAI.mockReset();bridge.canCreate=true;bridge.canAdmin=true;bridge.canCredit=true;bridge.canShipments=true;bridge.localMode=true;bridge.sessionKey=undefined;const state=createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T08:00:00Z',actorName:'本地操作员'},'empty');bridge.current={state,workspace:{id:'w',ownerId:'local',revision:0,state},loading:false,saving:false,pending:null,pendingCreate:null,error:'',run:vi.fn(async()=>({requestId:'saved',revision:1,result:{id:'created-customer',customerId:'created-customer'}})),refresh:vi.fn(),downloadFile:vi.fn()};});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();});
async function mount(id?:string,sourcePosition?:Route['sourcePosition'],section?:string){host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<Nav.Provider value={{route:{view:'crm',id,sourcePosition,section},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI}}><CustomerPage/></Nav.Provider>));}
async function click(label:string){await act(async()=>getByRole(host,'button',{name:label}).click());}
async function fill(label:string,value:string){const element=host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement|HTMLSelectElement;expect(element,label).toBeTruthy();await act(async()=>{const proto=element.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value')!.set!.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}));element.dispatchEvent(new Event('change',{bubbles:true}));});}
async function complete(){await click('新建客户');await fill('客户名称','新客户贸易公司');await fill('国家','中国');await fill('城市','上海');await click('下一步');await fill('付款条款','T/T 30% 定金，70% 发货前付清');await fill('贸易术语','FOB');await fill('贸易术语指定地点','上海');await fill('合作起始日','2026-10-13');await click('下一步');await fill('信用额度（结算币种）','1000');await click('下一步');}
const customer=(id:string)=>({id,code:'CUS-'+id,name:'客户-'+id,country:'CN',city:'上海',industry:'服装',owner:'本地操作员',grade:'A',currency:'USD',terms:'T/T',incoterm:'FOB',categories:'成衣',creditLimit:0,since:'2026-10-13'});
it.each([undefined,'one'])('distinguishes unread customer data from empty or missing records (%s)',async id=>{
 const loaded=bridge.current.state;loaded.customers.push(customer('one'));bridge.current={...bridge.current,state:null,workspace:null,error:'读取失败'};await mount(id);
 expect(host.textContent).toContain('客户资料未读取');expect(host.textContent).not.toContain('还没有客户档案');expect(host.textContent).not.toContain('没有找到指定客户');expect((getByRole(host,'button',{name:'新建客户'})as HTMLButtonElement).disabled).toBe(true);expect((getByRole(host,'combobox',{name:'选择客户'})as HTMLSelectElement).disabled).toBe(true);await click('重新读取');expect(bridge.current.refresh).toHaveBeenCalledOnce();expect(bridge.current.run).not.toHaveBeenCalled();
});
it('keeps genuine empty and genuinely missing customer states distinct after a successful read',async()=>{
 await mount();expect(host.textContent).toContain('还没有客户档案');expect((getByRole(host,'button',{name:'新建客户'})as HTMLButtonElement).disabled).toBe(false);
 const loaded=bridge.current.state;loaded.customers.push(customer('one'));await act(async()=>root!.render(<Nav.Provider value={{route:{view:'crm',id:'missing'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI}}><CustomerPage/></Nav.Provider>));expect(host.textContent).toContain('没有找到指定客户');expect(host.textContent).not.toContain('客户资料未读取');
});
it.each([['orders','订单'],['dev','开发'],['contacts','联系人'],['files','文件']])('restores the same customer tab from its scoped history position: %s',async(tab,label)=>{
 bridge.current.state.customers.push(customer('one'));const scope=JSON.stringify([undefined,'local','w','one']);await mount('one',{view:'crm',scope,customerId:'one',tab}as any,'followups');expect(getByRole(host,'tab',{name:new RegExp('^'+label)}).getAttribute('aria-selected')).toBe('true');
});
it.each(['different-scope','different-customer'])('does not restore a foreign customer history position: %s',async kind=>{
 bridge.current.state.customers.push(customer('one'));const scope=JSON.stringify([undefined,'local','w','one']);await mount('one',{view:'crm',scope:kind==='different-scope'?'another-scope':scope,customerId:kind==='different-customer'?'another-customer':'one',tab:'orders'}as any);expect(getByRole(host,'tab',{name:'概览'}).getAttribute('aria-selected')).toBe('true');
});
it('remembers user tab selection without pushing another navigation',async()=>{
 bridge.current.state.customers.push(customer('one'));await mount('one');await act(async()=>getByRole(host,'tab',{name:/^订单/}).click());expect(history.state?.mistRoute?.sourcePosition).toMatchObject({view:'crm',customerId:'one',tab:'orders'});expect(go).not.toHaveBeenCalled();
});
it('shows each source currency in yearly orders, open receivables and the insight facts',async()=>{
 const year=new Date().getFullYear(),demo=createMistState({id:()=>crypto.randomUUID(),now:`${year}-01-01T12:00:00Z`,actorName:'示例'}),base=demo.orders[0],invoice=demo.invoices[0];bridge.current.state.customers.push(customer('one'));
 bridge.current.state.orders=[{...base,id:'usd',code:'USD-1',customerId:'one',currency:'USD',amount:100,createdAt:`${year}-01-01T12:00:00Z`,state:'生产中'},{...base,id:'eur',code:'EUR-1',customerId:'one',currency:'EUR',amount:50,createdAt:`${year}-01-01T12:00:00Z`,state:'生产中'},{...base,id:'old-year',code:'OLD-1',customerId:'one',currency:'USD',amount:999,createdAt:`${year-1}-01-01T12:00:00Z`,state:'履约完成'},{...base,id:'voided',code:'VOID-1',customerId:'one',currency:'EUR',amount:999,createdAt:`${year}-01-01T12:00:00Z`,state:'已作废'}];
 bridge.current.state.invoices=[{...invoice,id:'i-usd',orderId:'usd',currency:'USD',amount:100,open:40},{...invoice,id:'i-eur',orderId:'eur',currency:'EUR',amount:50,open:25},{...invoice,id:'unrelated',orderId:'other-customer-order',currency:'GBP',amount:900,open:900}];await mount('one');
 const card=(label:string)=>[...host.querySelectorAll('.mist-stat')].find(e=>e.textContent?.includes(label))!;expect(card('今年下单').textContent).toMatch(/100\.00\s*USD/);expect(card('今年下单').textContent).toMatch(/50\.00\s*EUR/);expect(card('今年下单').textContent).toContain('2 个订单');expect(card('今年下单').textContent).not.toContain('999');expect(card('应收余额').textContent).toMatch(/40\.00\s*USD/);expect(card('应收余额').textContent).toMatch(/25\.00\s*EUR/);expect(card('应收余额').textContent).not.toContain('GBP');await click('展开');expect(openAI).toHaveBeenCalledWith(expect.stringContaining('25.00 EUR'));expect(openAI).toHaveBeenCalledWith(expect.stringContaining('40.00 USD'));expect(bridge.current.run).not.toHaveBeenCalled();
});
it('keeps a zero settlement-currency balance from hiding a foreign-currency receivable',async()=>{
 const demo=createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T08:00:00Z',actorName:'示例'});bridge.current.state.customers.push(customer('one'));bridge.current.state.orders=[{...demo.orders[0],id:'foreign',customerId:'one',currency:'EUR',amount:50}];bridge.current.state.invoices=[{...demo.invoices[0],id:'foreign-invoice',orderId:'foreign',currency:'EUR',amount:50,open:25}];await mount('one');const card=[...host.querySelectorAll('.mist-stat')].find(e=>e.textContent?.includes('应收余额'))!;expect(card.textContent).toMatch(/25\.00\s*EUR/);expect(card.textContent).not.toMatch(/0\.00\s*USD/);
});
describe('Mist customer creation and selection',()=>{
 it('offers first-customer creation from an empty workspace and navigates by the saved customer ID',async()=>{await mount();expect(host.textContent).toContain('还没有客户档案');await complete();await click('创建客户档案');expect(bridge.current.run).toHaveBeenCalledWith({type:'market.customer.create',payload:{input:expect.objectContaining({name:'新客户贸易公司',ownerId:'local',currency:'USD',country:'中国',city:'上海',terms:'T/T 30% 定金，70% 发货前付清',incoterm:'FOB 上海',since:'2026-10-13',creditLimit:1000})}},{expectedRevision:0});expect(go).toHaveBeenCalledWith('crm','created-customer',{customerId:'created-customer'});});
 it('keeps the new customer form and entered values after a failed save',async()=>{bridge.current.run.mockRejectedValueOnce(new Error('本地保存失败'));await mount();await complete();await click('创建客户档案');expect(host.textContent).toContain('本地保存失败');expect(go).not.toHaveBeenCalled();await click('上一步');expect((host.querySelector('[aria-label="信用额度（结算币种）"]') as HTMLInputElement).value).toBe('1000');await click('上一步');expect((host.querySelector('[aria-label="贸易术语"]') as HTMLSelectElement).value).toBe('FOB');expect((host.querySelector('[aria-label="贸易术语指定地点"]') as HTMLSelectElement).value).toBe('上海');await click('上一步');expect((host.querySelector('[aria-label="客户名称"]') as HTMLInputElement).value).toBe('新客户贸易公司');});
 it('preserves the T7 detail layout and selects an exact different customer',async()=>{bridge.current.state.customers=[customer('a'),customer('b')];await mount('a');expect(host.querySelector('.mist-detail[data-layout="main-rail"]')).not.toBeNull();expect(host.textContent).toContain('客户-a');await fill('选择客户','b');expect(go).toHaveBeenCalledWith('crm','b',{customerId:'b'});expect(bridge.current.run).not.toHaveBeenCalled();});
 it('does not silently substitute the first customer for a missing requested ID',async()=>{bridge.current.state.customers=[customer('a')];await mount('deleted');expect(host.textContent).toContain('没有找到指定客户');expect(host.querySelector('.mist-detail')).toBeNull();expect(queryByRole(host,'button',{name:'新建客户'})).not.toBeNull();});
 it('hides creation without customer-write permission',async()=>{bridge.canCreate=false;await mount();expect(queryByRole(host,'button',{name:'新建客户'})).toBeNull();expect(bridge.current.run).not.toHaveBeenCalled();});
});

describe('CRM relation and contact command routing',()=>{
 it('preserves a primary contact and keeps the dialog open after a failed synchronized save',async()=>{
  bridge.current.state.customers=[customer('a')];bridge.current.state.contacts=[{id:'contact-a',customerId:'a',name:'采购甲',role:'采购',email:'old@example.com',phone:'123',tone:'neutral'}];bridge.current.state.market.relations=[{id:'relation-a',customerId:'a',supplierId:'',category:'Customer',name:'客户-a',country:'CN',address:'',aliases:[],status:'active',contacts:[{id:'contact-a',name:'采购甲',role:'采购',email:'old@example.com',phone:'123',primary:true}],fileIds:[],note:'',createdAt:'',updatedAt:''}];bridge.current.run.mockRejectedValueOnce(new Error('联系人未同步'));
  await mount('a');const contact=[...document.body.querySelectorAll('button')].find(b=>b.textContent?.includes('采购甲'))!;await act(async()=>contact.click());const dialog=getByRole(document.body,'dialog',{name:'编辑联系人'}),email=dialog.querySelector<HTMLInputElement>('input[type="email"]')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(email,'new@example.com');email.dispatchEvent(new Event('input',{bubbles:true}));});await act(async()=>getByRole(dialog,'button',{name:'保存',exact:true} as any).click());
  expect(bridge.current.run).toHaveBeenCalledWith({type:'market.contact.save',payload:expect.objectContaining({kind:'customer',parentId:'a',id:'contact-a',email:'new@example.com',primary:true})},{expectedRevision:0});expect(dialog.textContent).toContain('联系人未同步');expect(email.value).toBe('new@example.com');
 });
});

describe('truthful customer utility actions',()=>{
 it('disables mail without an address and tells the user it uses the local mail application',async()=>{
  bridge.current.state.customers=[customer('a')];await mount('a');const button=getByRole(host,'button',{name:'写邮件'}) as HTMLButtonElement;expect(button.disabled).toBe(true);expect(button.title).toContain('有效邮箱');
 });
 it('opens insights with the actual current customer facts and counts business events accurately',async()=>{
  bridge.current.state.customers=[customer('a')];bridge.current.state.events=[{id:'event-a',entityType:'customer',entityId:'a',actor:'业务员',at:new Date().toISOString(),text:'更新客户资料',fileIds:[]},{id:'old-event',entityType:'customer',entityId:'a',actor:'业务员',at:'2020-01-01T00:00:00Z',text:'历史动态',fileIds:[]}];await mount('a');await click('展开');expect(openAI).toHaveBeenCalledWith(expect.stringContaining('0 个在途订单，0 个开发案'));
  await act(async()=>getByRole(host,'button',{name:'业务动态统计'}).click());const dialog=getByRole(document.body,'dialog',{name:'业务动态统计'});expect(dialog.textContent).toContain('全部业务动态');expect(dialog.textContent).toContain('最近 30 天业务动态');expect(dialog.textContent).toContain('2');expect(dialog.textContent).toContain('1');
 });
});

describe('customer default currency',()=>{
 it('uses the workspace currency only for a new customer',async()=>{
  bridge.current.state.settings.companyProfile={defaultCurrency:'JPY'};await mount();await click('新建客户');await fill('客户名称','日本客户');await click('下一步');expect((host.querySelector('[aria-label="结算币种"]') as HTMLSelectElement).value).toBe('JPY');
 });
 it('keeps an existing customer currency when workspace currency differs',async()=>{
  bridge.current.state.settings.companyProfile={defaultCurrency:'CNY'};bridge.current.state.customers=[{...customer('a'),currency:'JPY'}];await mount('a');await act(async()=>getByRole(host,'button',{name:'编辑客户资料'}).click());const dialog=getByRole(document.body,'dialog',{name:'编辑客户资料'});expect((dialog.querySelector('select[aria-label="结算币种"]') as HTMLSelectElement|null)?.value).toBe('JPY');
 });
});

it('keeps customer and contact details read-only without write access',async()=>{bridge.canCreate=false;bridge.current.state.customers=[customer('a')];bridge.current.state.contacts=[{id:'contact-read',customerId:'a',name:'客户联系人',role:'采购',email:'contact@example.invalid',phone:'123'}];await mount('a');expect(queryByRole(host,'button',{name:'编辑客户资料'})).toBeNull();expect(queryByRole(host,'button',{name:'添加联系人'})).toBeNull();expect(queryByRole(host,'button',{name:'新建开发案'})).toBeNull();const contact=[...host.querySelectorAll('button')].find(b=>b.textContent?.includes('客户联系人'))!;await act(async()=>contact.click());const dialog=getByRole(document.body,'dialog',{name:'联系人'});expect(queryByRole(dialog,'button',{name:'保存'})).toBeNull();expect(queryByRole(dialog,'button',{name:'删除'})).toBeNull();expect([...dialog.querySelectorAll<HTMLInputElement>('input')].every(input=>input.readOnly)).toBe(true);expect(bridge.current.run).not.toHaveBeenCalled();});

it('keeps the customer owner selector disabled without customer-management permission',async()=>{bridge.canAdmin=false;bridge.localMode=false;bridge.current.state.customers=[{...customer('a'),ownerId:'local'}];await mount('a');await click('编辑客户资料');const dialog=getByRole(document.body,'dialog',{name:'编辑客户资料'});expect((getByRole(dialog,'combobox',{name:'客户经理'}) as HTMLSelectElement).disabled).toBe(true);});

it('keeps another customer archive readable without offering maintenance to a salesperson',async()=>{bridge.canAdmin=false;bridge.localMode=false;bridge.current.state.customers=[{...customer('a'),ownerId:'another'}];await mount('a');expect(host.textContent).toContain('客户-a');expect(queryByRole(host,'button',{name:'编辑客户资料'})).toBeNull();expect(queryByRole(host,'button',{name:'添加联系人'})).toBeNull();});

it('uses the server customer-maintenance scope for a department manager',async()=>{bridge.localMode=false;bridge.current.workspace.access={role:'member',canManageMembers:false,hidden:[],manageableCustomerIds:[]};bridge.current.state.customers=[{...customer('a'),ownerId:'another'}];await mount('a');expect(queryByRole(host,'button',{name:'编辑客户资料'})).toBeNull();});

async function rerenderCustomer(id:string){await act(async()=>root!.render(<Nav.Provider value={{route:{view:'crm',id},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI}}><CustomerPage/></Nav.Provider>));}
const occurrences=(text:string)=>document.body.textContent?.split(text).length!-1;
it('owns a confirmed profile failure only in the active drawer and clears it on close',async()=>{
  bridge.current.state.customers=[customer('a')];bridge.current.dismissError=vi.fn();bridge.current.run.mockRejectedValueOnce(new Error('信用额度校验失败'));
  await mount('a');await click('编辑客户资料');const d=getByRole(document.body,'dialog',{name:'编辑客户资料'});
  await act(async()=>getByRole(d,'button',{name:'保存资料'}).click());
  expect(bridge.current.dismissError).toHaveBeenCalledWith('信用额度校验失败');expect(occurrences('信用额度校验失败')).toBe(1);
  await act(async()=>getByRole(d,'button',{name:'关闭',exact:true}).click());expect(occurrences('信用额度校验失败')).toBe(0);
});
it('preserves pending acknowledgement recovery instead of dismissing its original error',async()=>{
  bridge.current.state.customers=[customer('a')];bridge.current.dismissError=vi.fn();
  bridge.current.run.mockImplementationOnce(async()=>{bridge.current.pending={kind:'command',requestId:'original',workspaceId:'w'};throw Object.assign(new Error('回执尚未确认'),{mistPendingCommand:bridge.current.pending});});
  await mount('a');await click('编辑客户资料');const d=getByRole(document.body,'dialog',{name:'编辑客户资料'});await act(async()=>getByRole(d,'button',{name:'保存资料'}).click());
  expect(bridge.current.dismissError).not.toHaveBeenCalled();expect(bridge.current.pending.requestId).toBe('original');expect(queryByRole(document.body,'dialog',{name:'编辑客户资料'})).not.toBeNull();
});
it('does not let an old customer rejection clear the next customer error',async()=>{
  bridge.current.state.customers=[customer('a'),customer('b')];bridge.current.dismissError=vi.fn();let reject!:(error:Error)=>void;
  bridge.current.run.mockReturnValueOnce(new Promise((_yes,no)=>reject=no));await mount('a');await click('编辑客户资料');const d=getByRole(document.body,'dialog',{name:'编辑客户资料'});await act(async()=>getByRole(d,'button',{name:'保存资料'}).click());
  await rerenderCustomer('b');bridge.current.error='新客户当前错误';await act(async()=>reject(new Error('原客户迟到失败')));
  expect(bridge.current.dismissError).not.toHaveBeenCalled();expect(document.body.textContent).not.toContain('资料未保存');expect(bridge.current.error).toBe('新客户当前错误');expect(document.body.textContent).not.toContain('原客户迟到失败');
});
it('keeps a contact deletion failure inside its active confirmation rather than under the overlay',async()=>{
  bridge.current.state.customers=[customer('a')];bridge.current.state.contacts=[{id:'contact-a',customerId:'a',name:'采购甲',role:'采购',email:'a@example.invalid',phone:'123',tone:'neutral'}];bridge.current.dismissError=vi.fn();bridge.current.run.mockRejectedValueOnce(new Error('联系人已变化'));
  await mount('a');const contact=[...document.body.querySelectorAll('button')].find(b=>b.textContent?.includes('采购甲'))!;await act(async()=>contact.click());
  const drawer=getByRole(document.body,'dialog',{name:'编辑联系人'});await act(async()=>getByRole(drawer,'button',{name:'删除',exact:true}).click());const d=getByRole(document.body,'dialog',{name:'删除联系人？'});await act(async()=>getByRole(d,'button',{name:'删除联系人',exact:true}).click());
  expect(d.textContent).toContain('联系人已变化');expect(occurrences('联系人已变化')).toBe(1);expect(bridge.current.dismissError).toHaveBeenCalledWith('联系人已变化');
});

it('rejects a synchronized credit change instead of carrying the old whole customer profile into a newer revision',async()=>{
  bridge.current.state.customers=[customer('a')];await mount('a');await click('编辑客户资料');const d=getByRole(document.body,'dialog',{name:'编辑客户资料'});
  const next={...bridge.current.state,customers:[{...customer('a'),creditLimit:12500.5,city:'Manchester'}]};bridge.current={...bridge.current,state:next,workspace:{id:'w',ownerId:'local',revision:1,state:next}};await rerenderCustomer('a');
  const city=getByRole(d,'textbox',{name:'城市',exact:true})as HTMLInputElement;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(city,'York');city.dispatchEvent(new Event('input',{bubbles:true}));});
  await act(async()=>getByRole(d,'button',{name:'保存资料'}).click());expect(bridge.current.run).not.toHaveBeenCalled();expect(d.textContent).toContain('客户资料已更新');expect(city.value).toBe('York');expect(bridge.current.state.customers[0].creditLimit).toBe(12500.5);
});
it('saves through an unrelated refresh using the exact checked workspace revision',async()=>{
  bridge.current.state.customers=[customer('a')];await mount('a');await click('编辑客户资料');const d=getByRole(document.body,'dialog',{name:'编辑客户资料'});
  const next={...bridge.current.state,events:[{id:'unrelated',entityId:'another',text:'无关动态'}]};bridge.current={...bridge.current,state:next,workspace:{id:'w',ownerId:'local',revision:2,state:next}};await rerenderCustomer('a');
  await act(async()=>getByRole(d,'button',{name:'保存资料'}).click());expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.customer.update',payload:expect.objectContaining({id:'a',patch:expect.objectContaining({creditLimit:0})})}),{expectedRevision:2});
});

function contactFixture(){bridge.current.state.customers=[customer('a')];bridge.current.state.contacts=[{id:'contact-a',customerId:'a',name:'采购甲',role:'采购',email:'a@example.invalid',phone:'111',tone:'neutral'}];bridge.current.state.market.relations=[{id:'relation-a',customerId:'a',contacts:[{id:'contact-a',name:'采购甲',role:'采购',email:'a@example.invalid',phone:'111',primary:true}]}];}
async function openContact(){const b=[...document.body.querySelectorAll('button')].find(b=>b.textContent?.includes('采购甲'))!;await act(async()=>b.click());return getByRole(document.body,'dialog',{name:'编辑联系人'});}
it.each(['phone','primary'])('rejects a synchronized contact %s change without overwriting the peer source',async key=>{
  contactFixture();await mount('a');const d=await openContact(),next=structuredClone(bridge.current.state);
  if(key==='phone'){next.contacts[0].phone='222';next.market.relations[0].contacts[0].phone='222';}else next.market.relations[0].contacts[0].primary=false;
  bridge.current={...bridge.current,state:next,workspace:{id:'w',ownerId:'local',revision:1,state:next}};await rerenderCustomer('a');
  await act(async()=>getByRole(d,'button',{name:'保存',exact:true}).click());expect(bridge.current.run).not.toHaveBeenCalled();expect(d.textContent).toContain('联系人资料已更新');
});
it('does not delete a contact whose source changed while its drawer was open',async()=>{
  contactFixture();await mount('a');const drawer=await openContact(),next=structuredClone(bridge.current.state);next.contacts[0].phone='222';next.market.relations[0].contacts[0].phone='222';bridge.current={...bridge.current,state:next,workspace:{id:'w',ownerId:'local',revision:1,state:next}};await rerenderCustomer('a');
  await act(async()=>getByRole(drawer,'button',{name:'删除',exact:true}).click());const d=getByRole(document.body,'dialog',{name:'删除联系人？'});await act(async()=>getByRole(d,'button',{name:'删除联系人',exact:true}).click());expect(bridge.current.run).not.toHaveBeenCalled();expect(d.textContent).toContain('联系人资料已更新');
});
it('keeps a late contact failure out of the next workspace',async()=>{
  contactFixture();bridge.current.dismissError=vi.fn();let reject!:(error:Error)=>void;bridge.current.run.mockReturnValueOnce(new Promise((_yes,no)=>reject=no));await mount('a');const d=await openContact();await act(async()=>getByRole(d,'button',{name:'保存',exact:true}).click());
  bridge.current.workspace={id:'other',ownerId:'local',revision:0,state:bridge.current.state};await rerenderCustomer('a');bridge.current.error='新公司错误';await act(async()=>reject(new Error('旧联系人失败')));
  expect(bridge.current.dismissError).not.toHaveBeenCalled();expect(document.body.textContent).not.toContain('旧联系人失败');expect(bridge.current.error).toBe('新公司错误');
});
it('owns a confirmed rejection even when rendered pending has not caught up with the cleared durable intent',async()=>{
  bridge.current.state.customers=[customer('a')];bridge.current.dismissError=vi.fn();
  bridge.current.run.mockImplementationOnce(async()=>{bridge.current.pending={kind:'command',requestId:'transient',workspaceId:'w'};await rerenderCustomer('a');bridge.current.pending=null;throw new Error('已确认拒绝');});
  await mount('a');await click('编辑客户资料');const d=getByRole(document.body,'dialog',{name:'编辑客户资料'});await act(async()=>getByRole(d,'button',{name:'保存资料'}).click());expect(bridge.current.dismissError).toHaveBeenCalledWith('已确认拒绝');expect(occurrences('已确认拒绝')).toBe(1);
});
it('reveals a new drawer failure in its own scroll area',async()=>{
  const prior=HTMLElement.prototype.scrollIntoView,scroll=vi.fn();HTMLElement.prototype.scrollIntoView=scroll;
  try{bridge.current.state.customers=[customer('a')];bridge.current.dismissError=vi.fn();bridge.current.run.mockRejectedValueOnce(new Error('滚入当前抽屉'));
    await mount('a');await click('编辑客户资料');const d=getByRole(document.body,'dialog',{name:'编辑客户资料'});await act(async()=>getByRole(d,'button',{name:'保存资料'}).click());expect(scroll).toHaveBeenCalledWith({block:'nearest'});expect(scroll.mock.instances.some(node=>d.contains(node)&&node.textContent?.includes('滚入当前抽屉'))).toBe(true);
  }finally{if(prior)HTMLElement.prototype.scrollIntoView=prior;else delete(HTMLElement.prototype as any).scrollIntoView;}
});

it('keeps grade, positive credit and its denomination read-only for an ordinary owner while saving normal fields',async()=>{
  bridge.canAdmin=false;bridge.canCredit=false;bridge.localMode=false;bridge.current.state.customers=[{...customer('a'),ownerId:'local',creditLimit:1000}];await mount('a');await click('编辑客户资料');const d=getByRole(document.body,'dialog',{name:'编辑客户资料'});
  expect((getByRole(d,'combobox',{name:'等级',exact:true})as HTMLSelectElement).disabled).toBe(true);expect((getByRole(d,'spinbutton',{name:'信用额度（结算币种）',exact:true})as HTMLInputElement).readOnly).toBe(true);expect((getByRole(d,'combobox',{name:'结算币种',exact:true})as HTMLSelectElement).disabled).toBe(true);
  await act(async()=>getByRole(d,'button',{name:'保存资料'}).click());expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.customer.update',payload:expect.objectContaining({patch:expect.objectContaining({grade:'A',creditLimit:1000,currency:'USD'})})}),{expectedRevision:0});
});
it('does not expose initial grade or credit grants on the ordinary creation wizard',async()=>{
  bridge.canAdmin=false;bridge.canCredit=false;bridge.localMode=false;await mount();await click('新建客户');await fill('客户名称','Unrated customer');
  for(let n=0;n<4&&queryByRole(host,'button',{name:'下一步',exact:true});n++){expect(host.querySelector('[aria-label="等级"]')).toBeNull();expect(host.querySelector('[aria-label="信用额度（结算币种）"]')).toBeNull();await click('下一步');}
  await click('创建客户档案');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.customer.create',payload:{input:expect.objectContaining({grade:'',creditLimit:0})}}),{expectedRevision:0});
});
it('allows a grade manager to rate without exposing credit grant controls',async()=>{
  bridge.canAdmin=true;bridge.canCredit=false;bridge.localMode=false;bridge.current.state.customers=[{...customer('a'),ownerId:'local',creditLimit:1000}];await mount('a');await click('编辑客户资料');const d=getByRole(document.body,'dialog',{name:'编辑客户资料'});expect((getByRole(d,'combobox',{name:'等级',exact:true})as HTMLSelectElement).disabled).toBe(false);expect((getByRole(d,'spinbutton',{name:'信用额度（结算币种）',exact:true})as HTMLInputElement).readOnly).toBe(true);
});
it('lands on the customer list home even when the company only has one customer owned by someone else, and navigates back from detail',async()=>{
  bridge.current.state.customers=[{...customer('ap-smart'),name:'AP Smart',ownerId:'elva',owner:'Elva'}];
  await mount();
  expect(host.querySelector('.mist-detail')).toBeNull();
  expect(host.textContent).toContain('客户管理');
  expect(host.textContent).toContain('AP Smart');
  expect(queryByRole(host,'button',{name:'新建客户'})).not.toBeNull();
  await act(async()=>{const cell=[...host.querySelectorAll('td, button, [role="row"]')].find(el=>el.textContent?.includes('AP Smart')) as HTMLElement;cell.click();});
  expect(go).toHaveBeenCalledWith('crm','ap-smart',{customerId:'ap-smart'});
  go.mockReset();
  await rerenderCustomer('ap-smart');
  expect(host.querySelector('.mist-detail')).not.toBeNull();
  await click('客户列表');
  expect(go).toHaveBeenCalledWith('crm');
});

it('shows customer planned shipping plans badge and navigates to shipments plans with shipments:read, and hides it without permission',async()=>{
  bridge.current.state.customers=[customer('a')];
  (bridge.current.state.fulfillment as any).shippingPlans=[
    {id:'sp-1',customerId:'a',state:'planned',domain:'garment',lines:[{orderId:'o1',lineId:'l1'}]},
    {id:'sp-2',customerId:'a',state:'planned',domain:'fabric',lines:[{orderId:'o2',lineId:'l2'}]},
    {id:'sp-3',customerId:'a',state:'cancelled',domain:'garment',lines:[{orderId:'o3',lineId:'l3'}]},
    {id:'sp-4',customerId:'other',state:'planned',domain:'garment',lines:[{orderId:'o4',lineId:'l4'}]},
  ];
  await mount('a');
  expect(host.textContent).toContain('2 项');
  const btn=getByRole(host,'button',{name:/出运计划/});
  expect(btn.textContent).toContain('2');
  await act(async()=>btn.click());
  expect(go).toHaveBeenCalledWith('shipments',undefined,{section:'plans',customerId:'a'});

  bridge.canShipments=false;
  await rerenderCustomer('a');
  expect(queryByRole(host,'button',{name:/出运计划/})).toBeNull();
  expect(host.textContent).not.toContain('2 项');
});

it('hides empty-state create-order button without orders:write, trims list-level actions in detail header, removes stale mail tooltip, and exposes CRM guide anchors',async()=>{
  bridge.current.state.customers=[customer('a')];
  bridge.current.state.contacts=[{id:'c-mail',customerId:'a',name:'采购',role:'采购',email:'buyer@example.com',phone:'123',tone:'neutral'}];
  // 列表页挂载 crm.create / crm.search / crm.tab.opportunities
  await mount();
  expect(host.querySelector('[data-ai-guide="crm.create"]')).not.toBeNull();
  expect(host.querySelector('[data-ai-guide="crm.search"]')).not.toBeNull();
  expect(host.querySelector('[data-ai-guide="crm.tab.opportunities"]')).not.toBeNull();

  // 详情页去掉列表级「批量导入」「新建客户」，挂载 crm.detail.new-quote，且不再含过时本机邮件 tooltip
  await rerenderCustomer('a');
  expect(queryByRole(host,'button',{name:'批量导入'})).toBeNull();
  expect(queryByRole(host,'button',{name:'新建客户'})).toBeNull();
  expect(host.querySelector('[data-ai-guide="crm.detail.new-quote"]')).not.toBeNull();
  const mailBtn=getByRole(host,'button',{name:'写邮件'}) as HTMLButtonElement;
  expect(mailBtn.title).not.toContain('使用本机邮件应用撰写');

  // 只读权限下，订单 Tab 空态不再暴露「新建订单」
  bridge.canCreate=false;
  await rerenderCustomer('a');
  await act(async()=>getByRole(host,'tab',{name:/^订单/}).click());
  expect(host.textContent).toContain('还没有订单');
  expect(queryByRole(host,'button',{name:'新建订单'})).toBeNull();
});

describe('unsaved draft guard for customer profile and contact drawers',()=>{
  it('allows clean close without prompting and intercepts dirty cancel, Escape, navigation and beforeunload for customer profile drawer',async()=>{
    bridge.current.state.customers=[customer('a')];
    let attemptNav:((fn:()=>void)=>void)|undefined;
    function Guarded(){
      const nav=usePageNavigationController();
      attemptNav=nav.attempt;
      return <PageNavigationGuardContext.Provider value={nav.register}><Nav.Provider value={{route:{view:'crm',id:'a'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI}}><CustomerPage/></Nav.Provider></PageNavigationGuardContext.Provider>;
    }
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
    await act(async()=>root!.render(<Guarded/>));

    // 干净态直接关闭
    await click('编辑客户资料');
    const cleanDrawer=getByRole(document.body,'dialog',{name:'编辑客户资料'});
    await act(async()=>getByRole(cleanDrawer,'button',{name:'取消',exact:true}).click());
    expect(queryByRole(document.body,'dialog',{name:'编辑客户资料'})).toBeNull();
    expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();

    // 脏态拦截取消、切页、beforeunload，保存失败 restore 后仍拦截，保存成功 release 后关闭
    await click('编辑客户资料');
    const drawer=getByRole(document.body,'dialog',{name:'编辑客户资料'});
    const city=getByRole(drawer,'textbox',{name:'城市',exact:true}) as HTMLInputElement;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(city,'杭州');city.dispatchEvent(new Event('input',{bubbles:true}));});

    const unload=new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    const navCb=vi.fn();
    await act(async()=>attemptNav?.(navCb));
    expect(navCb).not.toHaveBeenCalled();
    const navConfirm=getByRole(document.body,'dialog',{name:'离开此页面？'});
    await act(async()=>getByRole(navConfirm,'button',{name:'继续编辑'}).click());

    bridge.current.run.mockRejectedValueOnce(new Error('保存冲突'));
    await act(async()=>getByRole(drawer,'button',{name:'保存资料'}).click());
    expect(drawer.textContent).toContain('保存冲突');
    await act(async()=>getByRole(drawer,'button',{name:'取消',exact:true}).click());
    const afterFailConfirm=getByRole(document.body,'dialog',{name:'离开此页面？'});
    await act(async()=>getByRole(afterFailConfirm,'button',{name:'继续编辑'}).click());

    await act(async()=>getByRole(drawer,'button',{name:'保存资料'}).click());
    expect(queryByRole(document.body,'dialog',{name:'编辑客户资料'})).toBeNull();
    expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
  });

  it('guards dirty contact drawer on cancel and Escape while closing clean contact drawer immediately',async()=>{
    bridge.current.state.customers=[customer('a')];
    await mount('a');

    // 新增联系人干净态直接取消关闭
    await act(async()=>getAllByRole(host,'button',{name:'添加联系人'})[0].click());
    const cleanDrawer=getByRole(document.body,'dialog',{name:'添加联系人'});
    await act(async()=>getByRole(cleanDrawer,'button',{name:'取消',exact:true}).click());
    expect(queryByRole(document.body,'dialog',{name:'添加联系人'})).toBeNull();
    expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();

    // 填写联系人后脏态拦截取消与 Escape，失败 restore 后仍拦截，放弃更改后关闭
    await act(async()=>getAllByRole(host,'button',{name:'添加联系人'})[0].click());
    const drawer=getByRole(document.body,'dialog',{name:'添加联系人'});
    const nameInput=drawer.querySelector<HTMLInputElement>('input[aria-label="姓名"]')!;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(nameInput,'王经理');nameInput.dispatchEvent(new Event('input',{bubbles:true}));});

    bridge.current.run.mockRejectedValueOnce(new Error('网络中断'));
    await act(async()=>getByRole(drawer,'button',{name:'保存',exact:true}).click());
    expect(drawer.textContent).toContain('网络中断');

    await act(async()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));});
    const confirm=getByRole(document.body,'dialog',{name:'离开此页面？'});
    await act(async()=>getByRole(confirm,'button',{name:'放弃更改离开'}).click());
    expect(queryByRole(document.body,'dialog',{name:'添加联系人'})).toBeNull();
  });

  it('W25: pre-indexes customerRows linearly and refreshes CustomerList on search and language switch', async () => {
    const st = bridge.current.state;
    st.customers = [customer('a'), customer('b')];
    st.orders = [
      { id: 'o1', code: 'SO-1', customerId: 'a', createdAt: '2026-10-05T04:00:00Z', state: '生产中' } as any,
      { id: 'o2', code: 'SO-2', customerId: 'a', createdAt: '2026-10-12T04:00:00Z', state: '履约完成' } as any,
      { id: 'o3', code: 'SO-3', customerId: 'b', createdAt: '2026-10-01T04:00:00Z', state: '生产中' } as any,
    ];
    st.market.relations = [{ id: 'rel-b', customerId: 'b', status: 'archived' } as any];
    st.crm = {
      opportunities: [{ id: 'opp-1', customerId: 'a', title: '秋冬大衣翻单', stage: 'quoting', amount: '50000', currency: 'USD', expectedDate: '2026-11-15', ownerId: 'local', owner: '本地操作员' } as any],
    };
    const rows = customerRows(st);
    expect(rows.find(r => r.id === 'a')).toMatchObject({ lastOrder: '2026-10-12', openOrders: 1, archived: false });
    expect(rows.find(r => r.id === 'b')).toMatchObject({ lastOrder: '2026-10-01', openOrders: 1, archived: true });

    try {
      setInterfaceLanguage('zh-CN');
      await mount();
      expect(host.textContent).toContain('客户管理');
      expect(host.textContent).toContain('客户-a');
      expect(host.textContent).not.toContain('客户-b');
      await act(async () => getByRole(host, 'tab', { name: /商机总览/ }).click());
      expect(host.textContent).toContain('秋冬大衣翻单');
      expect(host.textContent).toContain('客户-a');

      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      expect(host.textContent).not.toContain('客户管理');

      await act(async () => {
        setInterfaceLanguage('zh-CN');
      });
      expect(host.textContent).toContain('客户管理');
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W37: aligns Customer 360 receivables with FinancePage across order, opening, dev and sample-fee invoices while excluding pending/rejected/voided/settled invoices', async () => {
    const demo = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T08:00:00Z', actorName: '示例' });
    const baseOrder = demo.orders[0], baseInv = demo.invoices[0], baseDev = demo.devs[0];
    bridge.current.state.customers.push(customer('one'), customer('two'));
    bridge.current.state.orders = [
      { ...baseOrder, id: 'ord-one', customerId: 'one', currency: 'USD', amount: 100 },
      { ...baseOrder, id: 'ord-two', customerId: 'two', currency: 'USD', amount: 900 },
    ];
    bridge.current.state.devs = [
      { ...baseDev, id: 'dev-one', customerId: 'one' },
      { ...baseDev, id: 'dev-two', customerId: 'two' },
    ];
    bridge.current.state.invoices = [
      // 1. 已确认订单应收（未收 40 USD）
      { ...baseInv, id: 'inv-ord', orderId: 'ord-one', currency: 'USD', amount: 100, open: 40, financeStatus: 'confirmed' },
      // 2. 期初应收（无 orderId，直接 customerId，未收 150 USD）
      { ...baseInv, id: 'inv-open', orderId: '', order: '期初', customerId: 'one', currency: 'USD', amount: 150, open: 150, financeStatus: 'confirmed', opening: { originalAmount: 150, note: '期初', registeredAt: '2026-10-01T00:00:00Z', registeredBy: '财务' } } as any,
      // 3. 开发打样费应收（无 orderId，按 devId 归属客户，未收 80 EUR）
      { ...baseInv, id: 'inv-dev', orderId: '', order: 'DEV-1', devId: 'dev-one', currency: 'EUR', amount: 80, open: 80, financeStatus: 'confirmed' } as any,
      // 4. 客户索样样品费应收（无 orderId，sampleRequestId + customerId，未收 25 USD）
      { ...baseInv, id: 'inv-sr', orderId: '', order: 'SR-1', customerId: 'one', sampleRequestId: 'sr-one', currency: 'USD', amount: 25, open: 25, financeStatus: 'confirmed' } as any,
      // 以下 5 类必须全部剔除，确保金额与张数和 FinancePage(section=open, customerId) 100% 一致：
      // 5. 待财务确认发票（未确认不计应收）
      { ...baseInv, id: 'inv-pending', orderId: 'ord-one', currency: 'USD', amount: 500, open: 500, financeStatus: 'pending' },
      // 6. 财务已驳回发票
      { ...baseInv, id: 'inv-rejected', orderId: '', customerId: 'one', sampleRequestId: 'sr-rej', currency: 'USD', amount: 60, open: 60, financeStatus: 'rejected' } as any,
      // 7. 已作废发票
      { ...baseInv, id: 'inv-void', orderId: '', customerId: 'one', currency: 'USD', amount: 70, open: 70, financeStatus: 'confirmed', voidedAt: '2026-10-12T00:00:00Z' } as any,
      // 8. 已收清发票（open = 0 不计待收张数）
      { ...baseInv, id: 'inv-settled', orderId: 'ord-one', currency: 'USD', amount: 200, open: 0, financeStatus: 'confirmed' },
      // 9. 其他客户的期初/开发/订单应收
      { ...baseInv, id: 'inv-other-ord', orderId: 'ord-two', currency: 'GBP', amount: 900, open: 900, financeStatus: 'confirmed' },
      { ...baseInv, id: 'inv-other-dev', orderId: '', devId: 'dev-two', currency: 'GBP', amount: 300, open: 300, financeStatus: 'confirmed' } as any,
    ];

    await mount('one');
    const card = [...host.querySelectorAll('.mist-stat')].find(e => e.textContent?.includes('应收余额'))!;
    // USD = 40 + 150 + 25 = 215.00 USD; EUR = 80.00 EUR; 共 4 张已确认未结发票
    expect(card.textContent).toMatch(/215\.00\s*USD/);
    expect(card.textContent).toMatch(/80\.00\s*EUR/);
    expect(card.textContent).toContain('4 张发票');
    expect(card.textContent).not.toContain('GBP');
    expect(card.textContent).not.toContain('715');

    await click('展开');
    expect(openAI).toHaveBeenCalledWith(expect.stringContaining('215.00 USD'));
    expect(openAI).toHaveBeenCalledWith(expect.stringContaining('80.00 EUR'));

    await act(async () => (card as HTMLElement).click());
    expect(go).toHaveBeenCalledWith('payment-vouchers', undefined, { section: 'open', customerId: 'one' });
  });

  it('W58: lets credit limit clear without snapping to 0 and rejects empty customer name or negative credit limit', async () => {
    bridge.current.state.customers = [{ ...customer('a'), creditLimit: 5000 }];
    await mount('a');
    await act(async () => getByRole(host, 'button', { name: '编辑客户资料' }).click());
    const drawer = getByRole(document.body, 'dialog', { name: '编辑客户资料' });
    const creditInput = getByLabelText(drawer, '信用额度（结算币种）') as HTMLInputElement;
    const nameInput = getByLabelText(drawer, /^客户名称/) as HTMLInputElement;

    // 1. 清空信用额度不会弹回 0
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(creditInput, '');
      creditInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(creditInput.value).toBe('');

    // 2. 负数信用额度被拦截
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(creditInput, '-100');
      creditInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => getByRole(drawer, 'button', { name: '保存资料' }).click());
    expect(bridge.current.run).not.toHaveBeenCalled();
    expect(drawer.textContent).toContain('信用额度须为大于或等于 0 的有效数字');

    // 3. 空客户名被拦截
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(creditInput, '2000');
      creditInput.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, '   ');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => getByRole(drawer, 'button', { name: '保存资料' }).click());
    expect(bridge.current.run).not.toHaveBeenCalled();
    expect(drawer.textContent).toContain('请填写客户名称');
  });

  it('W72: rejects blank creditLimit on edit and create instead of turning it into 0', async () => {
    // Edit: blank creditLimit rejected when user can edit credit
    bridge.current.state.customers = [{ ...customer('a'), creditLimit: 5000 }];
    await mount('a');
    await act(async () => getByRole(host, 'button', { name: '编辑客户资料' }).click());
    const drawer = getByRole(document.body, 'dialog', { name: '编辑客户资料' });
    const creditInput = getByLabelText(drawer, '信用额度（结算币种）') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(creditInput, '');
      creditInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => getByRole(drawer, 'button', { name: '保存资料' }).click());
    expect(bridge.current.run).not.toHaveBeenCalled();
    expect(drawer.textContent).toContain('信用额度须为大于或等于 0 的有效数字');

    // Create: starts blank when canCredit is true and requires explicit numeric input
    await act(async () => getByRole(drawer, 'button', { name: '取消', exact: true }).click());
    await act(async () => getByRole(document.body, 'button', { name: '放弃更改离开' }).click());
    await rerenderCustomer(undefined as any);
    await click('新建客户');
    await fill('客户名称', '测试额度客户');
    await click('下一步');
    await click('下一步');
    const createCredit = host.querySelector('[aria-label="信用额度（结算币种）"]') as HTMLInputElement;
    expect(createCredit.value).toBe('');
    await click('下一步');
    expect(host.textContent).toContain('信用额度（结算币种）');
    expect(bridge.current.run).not.toHaveBeenCalled();
    await fill('信用额度（结算币种）', '0');
    await click('下一步');
    await click('创建客户档案');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({
      type: 'market.customer.create',
      payload: { input: expect.objectContaining({ name: '测试额度客户', creditLimit: 0 }) },
    }), { expectedRevision: 0 });
  });

  it('W72: locks execute() synchronously with busyRef against double clicks', async () => {
    bridge.current.state.customers = [{ ...customer('a'), creditLimit: 500 }];
    let resolveRun!: (v: unknown) => void;
    bridge.current.run.mockImplementationOnce(() => new Promise(res => { resolveRun = res; }));
    await mount('a');
    await click('编辑客户资料');
    const drawer = getByRole(document.body, 'dialog', { name: '编辑客户资料' });
    const saveBtn = getByRole(drawer, 'button', { name: '保存资料' });
    await act(async () => {
      saveBtn.click();
      saveBtn.click();
    });
    expect(bridge.current.run).toHaveBeenCalledTimes(1);
    await act(async () => { resolveRun({ requestId: 'ok', revision: 1, result: {} }); });
  });

  it('W72: avoids stray separators, invalid dates, NaN amounts, translates via useInterfaceLanguage, and leaves proper names untranslated', async () => {
    bridge.current.state.customers = [{ ...customer('a'), name: '客户', country: '', city: '', industry: '' }];
    bridge.current.state.contacts = [{ id: 'c1', customerId: 'a', name: '订单', role: '采购', email: 'c@example.invalid', phone: '', tone: 'neutral' }];
    bridge.current.state.events = [{ id: 'e1', entityType: 'customer', entityId: 'a', actor: '业务员', at: 'invalid-date', text: '测试动态', fileIds: [] }];
    bridge.current.state.crm = {
      followUps: [],
      opportunities: [{ id: 'opp-nan', customerId: 'a', title: '异常商机', stage: 'quoting', amount: 'not-num', currency: 'USD', expectedDate: '2026-11-15', ownerId: 'local', owner: '本地操作员' } as any],
    };
    bridge.current.state.market.quotations = [{
      id: 'q-nan', code: 'QT-1', customerId: 'a', season: 'AW26', deliveryTerms: 'FOB', lines: [], fileIds: [], total: 'bad' as any, currency: 'USD', validUntil: '2026-12-01', status: 'draft',
    } as any];
    try {
      await ensureEnglishCatalogue();
      act(() => setInterfaceLanguage('en-US'));
      await mount('a');
      // Proper name '客户' stays untranslated
      expect(host.querySelector('h1, .mist-id-title, .mist-h1')?.textContent).toBe('客户');
      // No stray " · " in meta when country/city are empty
      expect(host.textContent).not.toContain(' ·  · ');
      // Invalid date displays '—' instead of 'Invalid Date'
      expect(host.textContent).not.toContain('Invalid Date');
      expect(host.textContent).toContain('—');
      // Files table has ariaLabel
      await act(async () => getByRole(host, 'tab', { name: /Files/i }).click());
      expect(host.querySelector('table[aria-label], [role="table"][aria-label]')).not.toBeNull();
      // Quotes table guards NaN total
      await act(async () => getByRole(host, 'tab', { name: /^Quote/i }).click());
      expect(host.textContent).not.toContain('NaN');
      expect(host.textContent).toContain('—');
      // List opportunity board guards NaN amount
      await rerenderCustomer(undefined as any);
      await act(async () => getByRole(host, 'tab', { name: /Opportunities|商机总览/i }).click());
      expect(host.textContent).not.toContain('NaN');
    } finally {
      act(() => setInterfaceLanguage('zh-CN'));
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W103: delegates CRM search width to CSS, hides mail button for unsaved or email-less contacts, and shows primary pill only for primary contacts', async () => {
    bridge.current.state.customers = [customer('a')];
    bridge.current.state.contacts = [
      { id: 'c-primary', customerId: 'a', name: '主联系人甲', role: '采购', email: 'primary@example.invalid', phone: '100', tone: 'neutral' },
      { id: 'c-regular', customerId: 'a', name: '普通联系人乙', role: '跟单', email: '', phone: '200', tone: 'neutral' },
    ];
    bridge.current.state.market.relations = [
      {
        id: 'rel-a',
        customerId: 'a',
        supplierId: '',
        category: 'Customer',
        name: '客户-a',
        country: 'CN',
        address: '',
        aliases: [],
        status: 'active',
        contacts: [
          { id: 'c-primary', name: '主联系人甲', role: '采购', email: 'primary@example.invalid', phone: '100', primary: true },
          { id: 'c-regular', name: '普通联系人乙', role: '跟单', email: '', phone: '200', primary: false },
        ],
        fileIds: [],
        note: '',
        createdAt: '',
        updatedAt: '',
      },
    ];

    // 1. 列表搜索框不写行内 minWidth/width（由 patterns.css 统一控制桌面与 375px 移动端断点）
    await mount();
    const searchWrap = host.querySelector<HTMLElement>('[data-ai-guide="crm.search"]');
    expect(searchWrap?.style.minWidth).toBe('');
    expect(searchWrap?.querySelector<HTMLElement>('.mist-search')?.style.width).toBe('');

    // 2. 详情页联系人列表行仅为主联系人展示「主联系人」Pill
    await rerenderCustomer('a');
    const primaryBtn = [...host.querySelectorAll('.mist-related button')].find(el => el.textContent?.includes('主联系人甲'))!;
    const regularBtn = [...host.querySelectorAll('.mist-related button')].find(el => el.textContent?.includes('普通联系人乙'))!;
    expect(primaryBtn.querySelector('.mist-pill')?.textContent).toBe('主联系人');
    expect(regularBtn.querySelector('.mist-pill')).toBeNull();

    // 3. 新建未保存联系人抽屉：即使已填写合法邮箱，也不显示「写邮件」
    await click('添加联系人');
    const addDrawer = getByRole(document.body, 'dialog', { name: '添加联系人' });
    const emailInput = addDrawer.querySelector<HTMLInputElement>('input[type="email"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(emailInput, 'draft@example.invalid');
      emailInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(queryByRole(addDrawer, 'button', { name: '写邮件' })).toBeNull();
    await act(async () => getByRole(addDrawer, 'button', { name: '取消', exact: true }).click());
    await act(async () => getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: /放弃/ }).click());

    // 4. 已保存但无邮箱联系人抽屉：隐藏「写邮件」
    await act(async () => (regularBtn as HTMLButtonElement).click());
    const noEmailDrawer = getByRole(document.body, 'dialog', { name: '编辑联系人' });
    expect(queryByRole(noEmailDrawer, 'button', { name: '写邮件' })).toBeNull();
    await act(async () => getByRole(noEmailDrawer, 'button', { name: '取消', exact: true }).click());

    // 5. 已保存且有邮箱联系人抽屉：正常显示「写邮件」
    await act(async () => (primaryBtn as HTMLButtonElement).click());
    const editDrawer = getByRole(document.body, 'dialog', { name: '编辑联系人' });
    expect(queryByRole(editDrawer, 'button', { name: '写邮件' })).not.toBeNull();
  });

  it('W105: returns to calendar preserving filters when opened from calendar in the same scope', async () => {
    bridge.sessionKey = 'session-cal';
    bridge.current.state.customers = [customer('a')];
    const sourcePosition = { view: 'calendar' as const, scope: 'session-cal:w', date: '2026-10-20', mode: 'month' as const, mineOnly: true };
    await mount('a', sourcePosition);
    const back = getByRole(host, 'button', { name: '返回日历' });
    await act(async () => back.click());
    expect(go).toHaveBeenCalledWith('calendar', undefined, { sourcePosition });

    go.mockClear();
    const foreignSource = { view: 'calendar' as const, scope: 'other-session:w', date: '2026-10-20', mode: 'month' as const, mineOnly: true };
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'crm', id: 'a', sourcePosition: foreignSource }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI }}><CustomerPage /></Nav.Provider>));
    expect(queryByRole(host, 'button', { name: '返回日历' })).toBeNull();
    const listBack = getByRole(host, 'button', { name: '客户列表' });
    await act(async () => listBack.click());
    expect(go).toHaveBeenCalledWith('crm');
  });

  it('W105: paginates CustomerList & OpportunityBoard at 20 rows, sorts full dataset before slicing, resets 3->1/2 on filter 42->22, and clamps 22->20->21 to 1/2', async () => {
    const grp = Array.from({ length: 22 }, (_, i) => ({
      ...customer(`grp-${i + 1}`),
      name: `GRP客户-${String(i + 1).padStart(3, '0')}`,
      country: 'DE',
    }));
    const oth = Array.from({ length: 20 }, (_, i) => ({
      ...customer(`oth-${i + 1}`),
      name: `OTH客户-${String(i + 1).padStart(3, '0')}`,
      country: 'US',
    }));
    const st = bridge.current.state;
    st.customers = [...grp, ...oth];
    // Give all 22 GRP customers a newer lastOrder (2026-10-12) so OTH客户-020 (2026-10-01, 5 open orders) truly sits on page 2/3 by default!
    st.orders = [
      ...grp.map((c, i) => ({
        id: `ord-grp-${i + 1}`, code: `SO-GRP-${i + 1}`, customerId: c.id, createdAt: '2026-10-12T04:00:00Z', state: '已完成',
      } as any)),
      ...Array.from({ length: 5 }, (_, k) => ({
        id: `ord-top-${k}`, code: `SO-TOP-${k}`, customerId: 'oth-20', createdAt: '2026-10-01T04:00:00Z', state: '生产中',
      } as any)),
    ];
    st.crm = {
      opportunities: Array.from({ length: 22 }, (_, i) => ({
        id: `opp-${i + 1}`,
        customerId: 'grp-1',
        title: `商机-${String(i + 1).padStart(3, '0')}`,
        stage: 'quoting',
        amount: i === 21 ? '999999' : String(100 + i),
        currency: 'USD',
        expectedDate: '2026-12-01',
        ownerId: 'local',
        owner: '本地操作员',
      } as any)),
    };
    await mount();

    const custTable = () => getByRole(host, 'table', { name: '客户清单' });
    expect(getAllByRole(custTable(), 'row').slice(1)).toHaveLength(20);
    expect(custTable().textContent).toContain('1 / 3');
    // Pre-sort check: OTH客户-020 MUST NOT appear on page 1 by default
    expect(custTable().textContent).not.toContain('OTH客户-020');

    // Full-list sort: 在手订单 desc brings OTH客户-020 (5 orders) to top of page 1
    const openHeader = getByRole(custTable(), 'columnheader', { name: '在手订单' });
    await act(async () => openHeader.click()); // asc
    await act(async () => openHeader.click()); // desc
    expect(getAllByRole(custTable(), 'row')[1].textContent).toContain('OTH客户-020');
    await act(async () => openHeader.click()); // clear sort

    // Navigate to page 3/3 (2 rows)
    await act(async () => getByRole(custTable(), 'button', { name: '下一页' }).click());
    await act(async () => getByRole(custTable(), 'button', { name: '下一页' }).click());
    expect(getAllByRole(custTable(), 'row').slice(1)).toHaveLength(2);
    expect(custTable().textContent).toContain('3 / 3');

    // Search GRP客户- (42 -> 22): must reset to 1/2
    const search = host.querySelector<HTMLInputElement>('input[placeholder*="搜索客户"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'GRP客户-');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(getAllByRole(custTable(), 'row').slice(1)).toHaveLength(20);
    expect(custTable().textContent).toContain('1 / 2');

    // Without changing filter: go to 2/2, shrink 22 -> 20 (clamps to 1, hides pagination), grow back to 21 (stays on 1/2)
    await act(async () => getByRole(custTable(), 'button', { name: '下一页' }).click());
    expect(custTable().textContent).toContain('2 / 2');
    bridge.current = { ...bridge.current, state: { ...st, customers: [...grp.slice(0, 20), ...oth] } };
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'crm' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI }}><CustomerPage /></Nav.Provider>));
    expect(queryByRole(custTable(), 'button', { name: '下一页' })).toBeNull();
    bridge.current = { ...bridge.current, state: { ...st, customers: [...grp.slice(0, 21), ...oth] } };
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'crm' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI }}><CustomerPage /></Nav.Provider>));
    expect(getAllByRole(custTable(), 'row').slice(1)).toHaveLength(20);
    expect(custTable().textContent).toContain('1 / 2');

    // OpportunityBoard pagination + full-list sort
    await act(async () => getByRole(host, 'tab', { name: /商机总览/ }).click());
    const oppTable = () => getByRole(host, 'table', { name: '商机总览' });
    expect(getAllByRole(oppTable(), 'row').slice(1)).toHaveLength(20);
    expect(oppTable().textContent).toContain('1 / 2');
    expect(oppTable().textContent).not.toContain('商机-022');
    const amtHeader = getByRole(oppTable(), 'columnheader', { name: '预计金额' });
    await act(async () => amtHeader.click()); // asc
    await act(async () => amtHeader.click()); // desc
    expect(getAllByRole(oppTable(), 'row')[1].textContent).toContain('商机-022');
    expect(getAllByRole(oppTable(), 'row')[1].textContent).toContain('999,999');
  });

  it('W108: paginates CustomerPage detail tables (quotes, orders, shipments, devs, files) at 20/page with tab/customer reset and immutable clamp', async () => {
    const demo = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T08:00:00Z', actorName: '示例' });
    const baseOrder = demo.orders[0];
    const baseDev = demo.devs[0];
    const baseQuote = demo.market.quotations[0];
    const baseShipment = demo.fulfillment.shipments[0];
    const custA = customer('cust-a');
    const custB = customer('cust-b');
    const makeOrders = (cid: string, n: number) => Array.from({ length: n }, (_, i) => ({
      ...baseOrder, id: `ord-${cid}-${i + 1}`, code: `SO-${cid}-${String(i + 1).padStart(3, '0')}`, customerId: cid, customer: cid,
    }));
    const makeDevs = (cid: string, n: number) => Array.from({ length: n }, (_, i) => ({
      ...baseDev, id: `dev-${cid}-${i + 1}`, code: `DEV-${cid}-${String(i + 1).padStart(3, '0')}`, name: `开发-${i + 1}`, customerId: cid, fileIds: [`file-${cid}-${i + 1}`],
    }));
    const makeQuotes = (cid: string, n: number) => Array.from({ length: n }, (_, i) => ({
      ...baseQuote, id: `qt-${cid}-${i + 1}`, code: `QT-${cid}-${String(i + 1).padStart(3, '0')}`, customerId: cid, customer: cid,
    }));
    const makeShipments = (cid: string, n: number) => Array.from({ length: n }, (_, i) => ({
      ...baseShipment, id: `shp-${cid}-${i + 1}`, code: `SHP-${cid}-${String(i + 1).padStart(3, '0')}`, customerId: cid, customer: cid, state: 'preparing' as const,
    }));
    const makeFiles = (cid: string, n: number) => Array.from({ length: n }, (_, i) => ({
      id: `file-${cid}-${i + 1}`, name: `doc-${cid}-${String(i + 1).padStart(3, '0')}.pdf`, mimeType: 'application/pdf', size: 2048, storageKey: `k-${i}`, createdAt: '2026-10-13T08:00:00Z',
    }));
    const makeState = (n: number) => ({
      ...bridge.current.state,
      customers: [custA, custB],
      orders: [...makeOrders('cust-a', n), ...makeOrders('cust-b', 22)],
      devs: [...makeDevs('cust-a', n), ...makeDevs('cust-b', 22)],
      market: { ...bridge.current.state.market, quotations: [...makeQuotes('cust-a', n), ...makeQuotes('cust-b', 22)] },
      fulfillment: { ...bridge.current.state.fulfillment, shipments: [...makeShipments('cust-a', n), ...makeShipments('cust-b', 22)] },
      files: [...makeFiles('cust-a', n), ...makeFiles('cust-b', 22)],
    });
    const renderCust = (id: string, st: any) => {
      bridge.current = { ...bridge.current, state: st };
      return act(async () => root!.render(
        <Nav.Provider value={{ route: { view: 'crm', id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI }}>
          <CustomerPage />
        </Nav.Provider>,
      ));
    };
    const dataRows = (el: HTMLElement) => getAllByRole(el, 'row').slice(1);

    bridge.current = { ...bridge.current, state: makeState(22) };
    await mount('cust-a');

    // Verify full counts in Tabs
    expect(getByRole(host, 'tab', { name: /^报价/ }).textContent).toContain('22');
    expect(getByRole(host, 'tab', { name: /^订单/ }).textContent).toContain('22');
    expect(getByRole(host, 'tab', { name: /^在途出运/ }).textContent).toContain('22');
    expect(getByRole(host, 'tab', { name: /^开发/ }).textContent).toContain('22');
    expect(getByRole(host, 'tab', { name: /^文件/ }).textContent).toContain('22');

    const checkTab = async (tabName: RegExp, tableName: string) => {
      await act(async () => getByRole(host, 'tab', { name: tabName }).click());
      const tbl = () => getByRole(host, 'table', { name: tableName });
      expect(dataRows(tbl())).toHaveLength(20);
      expect(tbl().textContent).toContain('1 / 2');
      await act(async () => getByRole(tbl(), 'button', { name: '下一页' }).click());
      expect(dataRows(tbl())).toHaveLength(2);
      expect(tbl().textContent).toContain('2 / 2');
    };

    await checkTab(/^报价/, '客户报价');
    await checkTab(/^订单/, '客户订单');
    await checkTab(/^在途出运/, '客户在途出运');
    await checkTab(/^开发/, '客户开发案');
    await checkTab(/^文件/, '客户关联文件');

    // Switch back to orders -> must reset to 1/2
    await act(async () => getByRole(host, 'tab', { name: /^订单/ }).click());
    const ordTbl = () => getByRole(host, 'table', { name: '客户订单' });
    expect(ordTbl().textContent).toContain('1 / 2');

    // Immutable clamp on orders: 2/2 -> shrink 22->20 (hide pager) -> grow 21 (stay 1/2)
    await act(async () => getByRole(ordTbl(), 'button', { name: '下一页' }).click());
    expect(ordTbl().textContent).toContain('2 / 2');
    await renderCust('cust-a', makeState(20));
    expect(queryByRole(ordTbl(), 'button', { name: '下一页' })).toBeNull();
    await renderCust('cust-a', makeState(21));
    expect(dataRows(ordTbl())).toHaveLength(20);
    expect(ordTbl().textContent).toContain('1 / 2');

    // Switch customer resets page to 1/2 (note: switching customer resets tab to overview, which shows orders)
    await act(async () => getByRole(ordTbl(), 'button', { name: '下一页' }).click());
    expect(ordTbl().textContent).toContain('2 / 2');
    await renderCust('cust-b', makeState(22));
    expect(ordTbl().textContent).toContain('1 / 2');
  });

  it('W147 Pack A: 新建客户捕获打开时刻 expectedRevision、后台推进仍发旧版本、失败保留重试、无版本兼容与 A->B->C 切换清理', async () => {
    bridge.current.workspace = { id: 'ws-create-1', ownerId: 'local', revision: 4, state: bridge.current.state };
    await mount();
    await complete();

    // 后台推进到 9 后提交：仍使用打开时刻捕获的 4
    bridge.current.workspace = { id: 'ws-create-1', ownerId: 'local', revision: 9, state: bridge.current.state };
    await rerenderCustomer('');
    bridge.current.run.mockRejectedValueOnce(new Error('网络波动'));
    await click('创建客户档案');
    expect(host.textContent).toContain('网络波动');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.customer.create' }),
      { expectedRevision: 4 },
    );

    // 失败重试仍发 4
    bridge.current.run.mockResolvedValueOnce({ requestId: 'ok', revision: 5, result: { id: 'c1', customerId: 'c1' } });
    await click('创建客户档案');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.customer.create' }),
      { expectedRevision: 4 },
    );
    expect(go).toHaveBeenCalledWith('crm', 'c1', { customerId: 'c1' });

    // A -> B -> C 切换作用域：关闭旧创建向导并无死锁
    bridge.current.workspace = { id: 'ws-create-a', ownerId: 'local', revision: 2, state: bridge.current.state };
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'crm' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI }}><CustomerPage /></Nav.Provider>));
    await click('新建客户');
    expect(host.textContent).toContain('基本信息');
    bridge.current.workspace = { id: 'ws-create-b', ownerId: 'local', revision: 6, state: bridge.current.state };
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'crm' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI }}><CustomerPage /></Nav.Provider>));
    expect(host.textContent).toContain('还没有客户档案');

    // 无 revision 旧 mock 保持单参调用
    bridge.current.workspace = { id: 'ws-create-c', ownerId: 'local', state: bridge.current.state };
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'crm' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI }}><CustomerPage /></Nav.Provider>));
    await complete();
    bridge.current.run.mockResolvedValueOnce({ requestId: 'ok2', result: { id: 'c2', customerId: 'c2' } });
    await click('创建客户档案');
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);
  });

  it('W150: ignores stale execute settlement after same-scopeKey epoch increment without unlocking or clobbering new request busy state', async () => {
    bridge.current.state.customers = [customer('a')];
    bridge.current.dismissError = vi.fn();
    let rejectOld!: (err: Error) => void;
    let resolveOld!: (val: unknown) => void;
    let resolveNew!: (val: unknown) => void;
    const renderWs = (wsId: string, revision: number) => {
      bridge.current = { ...bridge.current, workspace: { id: wsId, ownerId: 'local', revision, state: bridge.current.state } };
      return act(async () => root!.render(
        <Nav.Provider value={{ route: { view: 'crm', id: 'a' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI }}>
          <CustomerPage />
        </Nav.Provider>,
      ));
    };

    // Case 1: late rejection from old epoch (same route & same final scopeKey)
    bridge.current.workspace = { id: 'ws-e1', ownerId: 'local', revision: 1, state: bridge.current.state };
    bridge.current.run.mockImplementationOnce(() => new Promise((_res, rej) => { rejectOld = rej; }));
    await mount('a');
    await click('编辑客户资料');
    const drawer1 = getByRole(document.body, 'dialog', { name: '编辑客户资料' });
    await act(async () => getByRole(drawer1, 'button', { name: '保存资料' }).click());

    // Switch workspace ws-e1 -> ws-e2 -> ws-e1 (same route, same scopeKey, epoch incremented)
    await renderWs('ws-e2', 2);
    await renderWs('ws-e1', 3);

    // New request in new epoch must NOT be locked out by old request
    bridge.current.run.mockImplementationOnce(() => new Promise(res => { resolveNew = res; }));
    await click('编辑客户资料');
    const drawer2 = getByRole(document.body, 'dialog', { name: '编辑客户资料' });
    const saveBtn2 = () => getByRole(drawer2, 'button', { name: '保存资料' }) as HTMLButtonElement;
    await act(async () => saveBtn2().click());
    expect(bridge.current.run).toHaveBeenCalledTimes(2);
    expect(saveBtn2().disabled || saveBtn2().getAttribute('aria-busy') === 'true').toBe(true);

    // Old request rejects -> must NOT show error, dismissError, or clear new request busy state
    await act(async () => rejectOld(new Error('旧 epoch 迟到失败')));
    expect(bridge.current.dismissError).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('旧 epoch 迟到失败');
    expect(queryByRole(document.body, 'dialog', { name: '编辑客户资料' })).not.toBeNull();
    expect(saveBtn2().disabled || saveBtn2().getAttribute('aria-busy') === 'true').toBe(true);

    // New request succeeds -> closes dialog cleanly
    await act(async () => resolveNew({ requestId: 'new-ok', revision: 4, result: { id: 'a' } }));
    expect(queryByRole(document.body, 'dialog', { name: '编辑客户资料' })).toBeNull();

    // Case 2: late resolution from old epoch must NOT close new request dialog
    bridge.current.run.mockImplementationOnce(() => new Promise(res => { resolveOld = res; }));
    await click('编辑客户资料');
    const drawer3 = getByRole(document.body, 'dialog', { name: '编辑客户资料' });
    await act(async () => getByRole(drawer3, 'button', { name: '保存资料' }).click());

    await renderWs('ws-e2', 5);
    await renderWs('ws-e1', 6);

    let resolveNew2!: (val: unknown) => void;
    bridge.current.run.mockImplementationOnce(() => new Promise(res => { resolveNew2 = res; }));
    await click('编辑客户资料');
    const drawer4 = getByRole(document.body, 'dialog', { name: '编辑客户资料' });
    const saveBtn4 = () => getByRole(drawer4, 'button', { name: '保存资料' }) as HTMLButtonElement;
    await act(async () => saveBtn4().click());

    // Old resolve settles -> must NOT close drawer4 or clear busy state
    await act(async () => resolveOld({ requestId: 'old-ok', revision: 4, result: { id: 'a' } }));
    expect(queryByRole(document.body, 'dialog', { name: '编辑客户资料' })).not.toBeNull();
    expect(saveBtn4().disabled || saveBtn4().getAttribute('aria-busy') === 'true').toBe(true);

    await act(async () => resolveNew2({ requestId: 'new2-ok', revision: 7, result: { id: 'a' } }));
    expect(queryByRole(document.body, 'dialog', { name: '编辑客户资料' })).toBeNull();
  });

  it('W150: resets busy state when route changes while customer.id remains unchanged', async () => {
    bridge.current.state.customers = [customer('a')];
    bridge.current.workspace = { id: 'ws-r1', ownerId: 'local', revision: 1, state: bridge.current.state };
    let resolveInflight!: (val: unknown) => void;
    bridge.current.run.mockImplementationOnce(() => new Promise(res => { resolveInflight = res; }));
    await mount('a');
    await click('编辑客户资料');
    const drawer = getByRole(document.body, 'dialog', { name: '编辑客户资料' });
    const saveBtn = () => getByRole(drawer, 'button', { name: '保存资料' }) as HTMLButtonElement;
    await act(async () => saveBtn().click());
    expect(saveBtn().disabled || saveBtn().getAttribute('aria-busy') === 'true').toBe(true);

    // Change route field (detail) without changing customer.id, section, sourcePosition, or actionScope
    await act(async () => root!.render(
      <Nav.Provider value={{ route: { view: 'crm', id: 'a', detail: 'full' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI }}>
        <CustomerPage />
      </Nav.Provider>,
    ));
    expect(saveBtn().disabled).toBe(false);
    expect(saveBtn().getAttribute('aria-busy')).not.toBe('true');

    // Old in-flight request settling after route change must not throw or lock
    await act(async () => resolveInflight({ requestId: 'stale-route', revision: 2, result: { id: 'a' } }));
    expect(saveBtn().disabled).toBe(false);
  });

  it('W4-C P1-3: counts yearly orders by Shanghai calendar day, rejects invalid dates, and guards SHIPMENT_STATE_LABEL prototype keys', async () => {
    const { bindBusinessClock } = await import('../runtime/businessClock');
    try {
      // 2026-12-31T16:30:00Z === 2027-01-01 00:30:00 Asia/Shanghai
      bindBusinessClock({ mode: 'fixed', at: '2026-12-31T16:30:00.000Z', timezone: 'Asia/Shanghai' });
      bridge.current.state.customers = [customer('tz-c')];
      bridge.current.state.orders = [
        { id: 'o-sh2027', code: 'SO-27', customerId: 'tz-c', currency: 'USD', amount: 120, createdAt: '2026-12-31T17:00:00Z', state: '生产中', due: '2027-02-01', img: 'coat', season: 'SS27' } as any,
        { id: 'o-sh2026', code: 'SO-26', customerId: 'tz-c', currency: 'USD', amount: 300, createdAt: '2026-12-31T15:00:00Z', state: '生产中', due: '2027-02-01', img: 'coat', season: 'AW26' } as any,
        { id: 'o-bad1', code: 'SO-BAD1', customerId: 'tz-c', currency: 'USD', amount: 400, createdAt: '2027-invalid', state: '生产中', due: '2027-02-01', img: 'coat', season: 'SS27' } as any,
        { id: 'o-bad2', code: 'SO-BAD2', customerId: 'tz-c', currency: 'USD', amount: 500, createdAt: '2027-99-99', state: '生产中', due: '2027-02-01', img: 'coat', season: 'SS27' } as any,
      ];
      bridge.current.state.fulfillment.shipments = [
        { id: 'sh-proto', code: 'SHP-PROTO', customerId: 'tz-c', domain: 'garment', consignee: 'DC', state: 'toString', plannedDate: '2027-02-10', lines: [] } as any,
      ];
      await mount('tz-c', undefined, 'shipments');
      const card = [...host.querySelectorAll('.mist-stat')].find(e => e.textContent?.includes('今年下单'))!;
      expect(card.textContent).toMatch(/120\.00\s*USD/);
      expect(card.textContent).toContain('1 个订单');
      expect(card.textContent).not.toContain('300');
      expect(card.textContent).not.toContain('400');
      expect(card.textContent).not.toContain('500');
      expect(host.textContent).toContain('SHP-PROTO');
      expect(host.textContent).not.toContain('function toString');
    } finally {
      bindBusinessClock(undefined);
    }
  });

  it('W5-C: distinguishes empty opportunities from filtered empty, puts 新建客户 in empty state for writers, and shows read-only hint when read-only', async () => {
    // 1) Empty customers with write permission -> single primary 新建客户 inside empty state
    bridge.current.state.customers = [];
    bridge.canCreate = true;
    await mount();
    expect(host.textContent).toContain('还没有客户档案');
    const createBtns = getAllByRole(host, 'button', { name: '新建客户' });
    expect(createBtns).toHaveLength(1);

    // 2) Empty customers without write permission -> concise read-only description, no 新建客户 button
    bridge.canCreate = false;
    await mount();
    expect(host.textContent).toContain('当前账号仅只读，请联系业务建档');
    expect(queryByRole(host, 'button', { name: '新建客户' })).toBeNull();

    // 3) Empty opportunities (none across company) -> shows 还没有商机记录 instead of 没有符合条件的商机
    bridge.current.state.customers = [customer('c-opp')];
    bridge.current.state.opportunities = [];
    await mount();
    await act(async () => getByRole(host, 'tab', { name: /商机/ }).click());
    expect(host.textContent).toContain('还没有商机记录');
    expect(host.textContent).not.toContain('没有符合条件的商机');
  });
});
