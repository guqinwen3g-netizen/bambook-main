import {Blob as NodeBlob} from 'node:buffer';
// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKET_PAGES } from './MarketPages';
import { supplierFlags, supplierPerformance } from './SuppliersPage';
import { ActionBar } from './pageKit';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { MarketAttachments, MarketHistory } from './marketShared';
import { fireEvent, getByRole, queryByRole } from '@testing-library/dom';
import { Nav } from '../../nav';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';

const bridge = vi.hoisted(() => ({ current: null as any, denied: new Set<string>(), deniedViews: new Set<string>() }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current }));
vi.mock('../../runtime/auth', () => { const useMistSession = () => ({ user: { id: 'demo-buyer', displayName: '沈禾' }, hasPermission: (permission:string) => !bridge.denied.has(permission), hasRole: () => false, canAccessView: (view: string) => !bridge.deniedViews.has(view) }); return { useMistSession, useOptionalMistSession: useMistSession }; });
let host: HTMLDivElement, root: Root | undefined, state: MistState; const go = vi.fn();
const named = (n: string) => state.market.suppliers.find(s => s.name === n)!;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; go.mockReset();bridge.denied.clear();bridge.deniedViews.clear();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-14T04:00:00Z'));
  let n = 0; const ctx: MistContext = { id: () => `s-test-${++n}`, actorName: '演示', now: '2026-10-14T02:00:00.000Z' };
  state = createMistState(ctx, 'demo');
  bridge.current = { state, workspace:{id:'workspace',revision:7}, run: vi.fn(async () => ({ result: { id: 'saved' } })), error: '', refresh: vi.fn(), loading: false, saving: false, pending: null, upload: vi.fn(),downloadFile:vi.fn(async()=>{}),readFile:vi.fn(async()=>new NodeBlob(['cert original'],{type:'text/plain'})) };
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; host?.remove(); vi.useRealTimers(); });
async function mount(id?: string, detail?: 'full') { host = document.createElement('div'); document.body.append(host); root = createRoot(host); const Page = MARKET_PAGES.suppliers; await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'suppliers', id, detail }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>)); }
const button = (label: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
async function click(label: string) { const b = button(label); expect(b, label).toBeTruthy(); await act(async () => b!.click()); }
async function repaint(id:string){const Page=MARKET_PAGES.suppliers;await act(async()=>root!.render(<Nav.Provider value={{route:{view:'suppliers',id,detail:'full'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><Page/></Nav.Provider>));}
async function fillProfile(label:string,value:string){const input=document.querySelector(`[role="dialog"] [aria-label="${label}"]`)as HTMLInputElement|HTMLTextAreaElement;expect(input).toBeTruthy();await act(async()=>{Object.getOwnPropertyDescriptor(input.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}

it.each(['name','type','country','address','capabilities','capacity','capacityUnit','leadDays','note','handlers','removed'])('refuses stale supplier profile fields and keeps input: %s',async field=>{
 const supplier=state.market.suppliers[0];await mount(supplier.id,'full');await click('编辑档案');await fillProfile('备注','我的补充');const patch=field==='handlers'?{handlers:{fabric:{id:'peer',name:'同事'}}}:field==='capacity'||field==='leadDays'?{[field]:999}:field==='type'?{type:'服务商'}:{[field]:'同事更新'};
 state={...state,market:{...state.market,suppliers:field==='removed'?state.market.suppliers.filter(s=>s.id!==supplier.id):state.market.suppliers.map(s=>s.id===supplier.id?{...s,...patch}:s)}}as MistState;bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:8}};await repaint(supplier.id);await click('保存');expect(bridge.current.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('供应商档案已更新，请重新打开后核对');expect((document.querySelector('[aria-label="备注"]')as HTMLTextAreaElement).value).toBe('我的补充');
});
it('keeps newer attachments and non-profile records while binding the checked revision',async()=>{
 const supplier=state.market.suppliers[0];await mount(supplier.id,'full');await click('编辑档案');await fillProfile('备注','我的补充');const current={...supplier,fileIds:['peer-file'],contacts:[...supplier.contacts,{id:'peer-contact',name:'同事',role:'',email:'',phone:'',primary:false}],ratings:[...(supplier.ratings||[]),{id:'peer-rating',grade:'B' as const,period:'本季',note:'履约记录',at:'2026-10-14T03:00:00Z',actor:'主管'}]};state={...state,market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?current:s)}};bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:9}};await repaint(supplier.id);await click('保存');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.supplier.save',payload:expect.objectContaining({input:expect.objectContaining({note:'我的补充',fileIds:['peer-file']})})}),{expectedRevision:9});
});
it.each(['workspace','unread','revision'])('does not submit a supplier draft after source availability changes: %s',async kind=>{
 const supplier=state.market.suppliers[0];await mount(supplier.id,'full');await click('编辑档案');await fillProfile('备注','保留输入');bridge.current={...bridge.current,state:kind==='unread'?null:state,workspace:{id:kind==='workspace'?'another':'workspace',revision:kind==='revision'?undefined:8}};await repaint(supplier.id);
 if(kind==='workspace'){expect(document.querySelector('[role="dialog"]')).toBeNull();expect(bridge.current.run).not.toHaveBeenCalled();return;}
 await click('保存');expect(bridge.current.run).not.toHaveBeenCalled();expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

async function editContact(supplier:typeof state.market.suppliers[number]){await mount(supplier.id,'full');const row=[...document.querySelectorAll('.mist-quote-line')].find(e=>e.textContent?.includes(supplier.contacts[0].name)&&[...e.querySelectorAll('button')].some(b=>b.textContent==='编辑'))!;await act(async()=>[...row.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='编辑')!.click());await fillProfile('岗位','我的岗位补充');}
it.each(['name','role','email','phone','primary','removed'])('refuses stale supplier contact data without losing input: %s',async field=>{
 const supplier=state.market.suppliers.find(s=>s.contacts.length)!,contact=supplier.contacts[0];await editContact(supplier);const contacts=field==='removed'?supplier.contacts.filter(c=>c.id!==contact.id):supplier.contacts.map(c=>c.id===contact.id?{...c,[field]:field==='primary'?!contact.primary:'同事更新'}:c);state={...state,market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?{...s,contacts}:s)}}as MistState;bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:8}};await repaint(supplier.id);await click('保存');expect(bridge.current.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('联系人资料已更新，请重新打开后核对');expect((document.querySelector('[aria-label="岗位"]')as HTMLInputElement).value).toBe('我的岗位补充');
});
it('does not delete a supplier contact updated after confirmation opened',async()=>{
 const supplier=state.market.suppliers.find(s=>s.contacts.length)!,contact=supplier.contacts[0];await mount(supplier.id,'full');const row=[...document.querySelectorAll('.mist-quote-line')].find(e=>e.textContent?.includes(contact.name)&&[...e.querySelectorAll('button')].some(b=>b.textContent==='删除'))!;await act(async()=>[...row.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='删除')!.click());state={...state,market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?{...s,contacts:s.contacts.map(c=>c.id===contact.id?{...c,phone:'0001'}:c)}:s)}};bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:8}};await repaint(supplier.id);await act(async()=>getByRole(getByRole(document.body,'dialog'),'button',{name:'删除',exact:true}).click());expect(bridge.current.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('联系人资料已更新，请重新打开后核对');
});
it('allows unrelated supplier profile changes while using the checked revision for contact edits',async()=>{
 const supplier=state.market.suppliers.find(s=>s.contacts.length)!;await editContact(supplier);state={...state,market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?{...s,address:'同事新地址'}:s)}};bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:9}};await repaint(supplier.id);await click('保存');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.contact.save',payload:expect.objectContaining({kind:'supplier',parentId:supplier.id,role:'我的岗位补充'})}),{expectedRevision:9});
});
it('does not replace a primary contact newly assigned by a colleague from an older form',async()=>{
 const supplier=state.market.suppliers.find(s=>s.contacts.length)!,first={...supplier.contacts[0],primary:false},second={...first,id:'second-contact',name:'其他联系人'};supplier.contacts=[first,second];await editContact(supplier);await act(async()=>getByRole(document.body,'checkbox',{name:'主联系人'}).click());state={...state,market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?{...s,contacts:s.contacts.map(c=>c.id===second.id?{...c,primary:true}:c)}:s)}};bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:8}};await repaint(supplier.id);await click('保存');expect(bridge.current.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('主联系人已更新，请重新打开后核对');
});

async function openCertificate(supplier:typeof state.market.suppliers[number],label='更新'){await mount(supplier.id,'full');const cert=supplier.certificates![0],row=[...document.querySelectorAll('[data-supplier-certs] [role="listitem"]')].find(e=>e.textContent?.includes(cert.name))!;await act(async()=>[...row.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent===label)!.click());return cert;}
it.each(['name','number','issuer','validUntil','fileIds','removed'])('refuses changed supplier certification source: %s',async field=>{
 const supplier=state.market.suppliers.find(s=>s.certificates?.length)!,cert=await openCertificate(supplier);await fillProfile('证书编号','我的补充编号');state={...state,market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?{...s,certificates:field==='removed'?s.certificates!.filter(c=>c.id!==cert.id):s.certificates!.map(c=>c.id===cert.id?{...c,[field]:field==='fileIds'?['peer-file']:field==='validUntil'?'2028-12-31':'同事更新'}:c)}:s)}}as MistState;bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:8}};await repaint(supplier.id);await click('保存');expect(bridge.current.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('认证资料已更新，请重新打开后核对');expect((document.querySelector('[aria-label="证书编号"]')as HTMLInputElement).value).toBe('我的补充编号');
});
it('refuses deleting a certification updated after its confirmation opened',async()=>{
 const supplier=state.market.suppliers.find(s=>s.certificates?.length)!,cert=await openCertificate(supplier,'删除');state={...state,market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?{...s,certificates:s.certificates!.map(c=>c.id===cert.id?{...c,issuer:'同事机构'}:c)}:s)}};bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:8}};await repaint(supplier.id);await act(async()=>getByRole(getByRole(document.body,'dialog'),'button',{name:'删除',exact:true}).click());expect(bridge.current.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('认证资料已更新，请重新打开后核对');
});
it('allows profile/contact refresh and a newly uploaded file while binding certification to the checked revision',async()=>{
 const supplier=state.market.suppliers.find(s=>s.certificates?.length)!;await openCertificate(supplier);await fillProfile('证书编号','我的补充编号');state={...state,files:[...state.files,{id:'new-upload',name:'证据.pdf',size:1,mimeType:'application/pdf',storageKey:'new-upload',createdAt:'2026-10-14T03:00:00Z'}],market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?{...s,address:'同事新地址'}:s)}};bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:9}};await repaint(supplier.id);await click('保存');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.supplier.certificate.save',payload:expect.objectContaining({supplierId:supplier.id,number:'我的补充编号'})}),{expectedRevision:9});
});
it.each(['full','preview'])('does not infer a primary supplier contact from its first row: %s',async mode=>{
 const supplier=state.market.suppliers.find(s=>s.contacts.length)!;supplier.contacts=supplier.contacts.map(c=>({...c,primary:false}));await mount(supplier.id,mode==='full'?'full':undefined);const label=[...host.querySelectorAll('.mist-facts small')].find(e=>e.textContent==='主联系人')!;expect(label.nextElementSibling?.textContent).toBe('未指定');
});
it.each(['full','preview'])('shows the explicitly designated supplier primary contact: %s',async mode=>{
 const supplier=state.market.suppliers.find(s=>s.contacts.length)!,contact={...supplier.contacts[0],id:'chosen-contact',name:'指定联系人',role:''};supplier.contacts=[{...supplier.contacts[0],primary:false},{...contact,primary:true}];await mount(supplier.id,mode==='full'?'full':undefined);const label=[...host.querySelectorAll('.mist-facts small')].find(e=>e.textContent==='主联系人')!;expect(label.nextElementSibling?.textContent).toBe('指定联系人');
});
it.each([true,false])('does not present unread supplier data as an empty actionable list (loading %s)',async loading=>{
 bridge.current={...bridge.current,state:null,loading,error:loading?'':'读取失败'};await mount();expect(button('新增供应商')!.disabled).toBe(true);expect(button('导出')!.disabled).toBe(true);expect(button('批量导入')!.disabled).toBe(true);expect(host.textContent).not.toContain('还没有供应商');expect(host.querySelector('.mist-pipeline')).toBeNull();if(!loading)expect(host.textContent).toContain('供应商资料未读取');expect(bridge.current.run).not.toHaveBeenCalled();
});
it('allows creation and import for a genuinely read empty supplier list',async()=>{
 state.market.suppliers=[];await mount();expect(host.textContent).toContain('还没有供应商');expect(button('新增供应商')!.disabled).toBe(false);expect(button('批量导入')!.disabled).toBe(false);expect(host.textContent).not.toContain('供应商资料未读取');
});
it.each(['name','code','email','phone'])('finds the supplier through readable contact identifiers: %s',async kind=>{
 const supplier=state.market.suppliers.find(s=>s.contacts.length)!;supplier.name='独立供应服务商';supplier.code='S-Q-999';Object.assign(supplier.contacts[0],{name:'联络标识',email:'unique.contact@example.invalid',phone:'0000-998877'});const query={name:supplier.contacts[0].name,code:supplier.code,email:supplier.contacts[0].email,phone:supplier.contacts[0].phone}[kind as 'name'|'code'|'email'|'phone'];await mount();const input=host.querySelector<HTMLInputElement>('.mist-search input')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,query);input.dispatchEvent(new Event('input',{bubbles:true}));});const rows=[...host.querySelectorAll('[role="row"][tabindex]')];expect(rows).toHaveLength(1);expect(rows[0].textContent).toContain(supplier.name);
});
it('clears grade and country together with the remaining supplier filters',async()=>{
 await mount();await act(async()=>getByRole(document.body,'button',{name:/^评级/}).click());await act(async()=>getByRole(document.body,'menuitemradio',{name:'A',exact:true}).click());await act(async()=>getByRole(document.body,'button',{name:/^国家地区/}).click());await act(async()=>getByRole(document.body,'menuitemradio',{name:'中国',exact:true}).click());const input=host.querySelector<HTMLInputElement>('.mist-search input')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'ZXQ-NOMATCH');input.dispatchEvent(new Event('input',{bubbles:true}));});await click('清除筛选');expect(input.value).toBe('');expect(getByRole(document.body,'button',{name:/^评级/}).textContent).toContain('全部');expect(getByRole(document.body,'button',{name:/^国家地区/}).textContent).toContain('全部');expect([...host.querySelectorAll('[role="row"][tabindex]')]).toHaveLength(state.market.suppliers.length);
});
async function openBankEdit(supplier:typeof state.market.suppliers[number]){await mount(supplier.id,'full');const bank=document.querySelector('[data-supplier-bank]')!;await act(async()=>getByRole(bank as HTMLElement,'button',{name:'变更',exact:true}).click());await fillProfile('开户行','新的开户行');await fillProfile('账号','000000000000009999');await fillProfile('核实记录','依据原始联络资料核对账户');}
it.each(['id','accountName','bankName','accountNo','swift','verification','state'])('does not replace a bank account from a changed active-account source: %s',async field=>{
 const supplier=state.market.suppliers.find(s=>s.bankAccounts?.some(a=>a.state==='active'&&a.currency==='CNY'))!,bank=supplier.bankAccounts!.find(a=>a.state==='active'&&a.currency==='CNY')!;await openBankEdit(supplier);state={...state,market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?{...s,bankAccounts:s.bankAccounts!.map(a=>a.id===bank.id?{...a,[field]:field==='state'?'replaced':field==='accountNo'?'000000000000000003':'同事更新'}:a)}:s)}}as MistState;bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:8}};await repaint(supplier.id);await click('保存');expect(bridge.current.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('收款账户已更新，请重新打开后核对');expect((document.querySelector('[aria-label="账号"]')as HTMLInputElement).value).toBe('000000000000009999');
});
it('does not block a bank draft because another currency changed',async()=>{
 const supplier=state.market.suppliers.find(s=>s.bankAccounts?.some(a=>a.state==='active'&&a.currency==='CNY'))!,bank=supplier.bankAccounts!.find(a=>a.state==='active'&&a.currency==='CNY')!;await openBankEdit(supplier);state={...state,market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?{...s,bankAccounts:[...s.bankAccounts!,{...bank,id:'peer-usd',currency:'USD',accountNo:'000000000000000004'}]}:s)}};bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:9}};await repaint(supplier.id);await click('保存');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.supplier.bank.save',payload:expect.objectContaining({currency:'CNY',accountNo:'000000000000009999'})}),{expectedRevision:9});
});
it('checks the currency actually selected in a bank draft',async()=>{
 const supplier=state.market.suppliers.find(s=>s.bankAccounts?.some(a=>a.state==='active'&&a.currency==='CNY'))!,bank=supplier.bankAccounts!.find(a=>a.state==='active'&&a.currency==='CNY')!;await openBankEdit(supplier);await act(async()=>fireEvent.change(getByRole(getByRole(document.body,'dialog'),'combobox',{name:'币种'}),{target:{value:'USD'}}));state={...state,market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?{...s,bankAccounts:[...s.bankAccounts!,{...bank,id:'peer-usd',currency:'USD',accountNo:'000000000000000004'}]}:s)}};bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:9}};await repaint(supplier.id);await click('保存');expect(bridge.current.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('收款账户已更新，请重新打开后核对');
});
it('does not disable a bank account replaced since its confirmation opened',async()=>{
 const supplier=state.market.suppliers.find(s=>s.bankAccounts?.some(a=>a.state==='active'&&a.currency==='CNY'))!,bank=supplier.bankAccounts!.find(a=>a.state==='active'&&a.currency==='CNY')!;await mount(supplier.id,'full');await act(async()=>getByRole(document.querySelector('[data-supplier-bank]')as HTMLElement,'button',{name:'停用',exact:true}).click());await fillProfile('停用原因','已核对新的收款资料');state={...state,market:{...state.market,suppliers:state.market.suppliers.map(s=>s.id===supplier.id?{...s,bankAccounts:s.bankAccounts!.map(a=>a.id===bank.id?{...a,state:'replaced' as const}:a)}:s)}};bridge.current={...bridge.current,state,workspace:{id:'workspace',revision:8}};await repaint(supplier.id);await act(async()=>getByRole(getByRole(document.body,'dialog'),'button',{name:'停用',exact:true}).click());expect(bridge.current.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('收款账户已更新，请重新打开后核对');
});

describe('供应商管理', () => {
  it('excludes a confirmed final short closure from open work while preserving original quantity and delivery KPIs', async () => {
    const supplier = named('华盛毛纺'), po = supplierPerformance(state, supplier.id).open[0];
    po.state = 'approved';
    const before = supplierPerformance(state, supplier.id), originalQuantity = po.quantity;
    state.payables.settlements.push({ id: 'final-short', purchaseId: po.id, final: true, state: 'confirmed' } as any);
    const after = supplierPerformance(state, supplier.id);
    expect(after.open.some(p => p.id === po.id)).toBe(false);
    expect(after.completed).toEqual(before.completed);
    expect(after.onTime).toBe(before.onTime);
    expect(po.quantity).toBe(originalQuantity);
    await mount(supplier.id, 'full');
    expect(queryByRole(document.body, 'list', { name: '在手采购单' })).toBeNull();
    const closed = getByRole(document.body, 'list', { name: '短交结案采购单' });
    expect(closed.textContent).toContain(po.code);
    expect(closed.textContent).toContain('短交结案');
    expect(closed.textContent).toContain(String(originalQuantity));
    await act(async () => fireEvent.click(getByRole(closed, 'button', { name: '打开', exact: true })));
    expect(go).toHaveBeenCalledWith('procurement', po.id);
  });
  it.each(['pending', 'returned', 'cancelled', 'reversed'] as const)('does not close supplier work for a %s final settlement', status => {
    const supplier = named('华盛毛纺'), po = supplierPerformance(state, supplier.id).open[0];
    state.payables.settlements.push({ id: 'not-final-confirmed', purchaseId: po.id, final: true, state: status } as any);
    expect(supplierPerformance(state, supplier.id).open.some(p => p.id === po.id)).toBe(true);
  });
  it('keeps partial confirmed settlements and other suppliers from closing an open purchase', () => {
    const supplier = named('华盛毛纺'), po = supplierPerformance(state, supplier.id).open[0];
    state.payables.settlements.push({ id: 'partial-confirmed', purchaseId: po.id, final: false, state: 'confirmed' } as any,
      { id: 'different-purchase', purchaseId: 'other-po', final: true, state: 'confirmed' } as any);
    expect(supplierPerformance(state, supplier.id).open.some(p => p.id === po.id)).toBe(true);
  });

  it('switches a service provider form to service details and submits no factory capacity',async()=>{
    await mount();await click('新增供应商');
    const type=getByRole(document.body,'combobox',{name:'供应商类型'});
    await act(async()=>fireEvent.change(type,{target:{value:'服务商'}}));
    expect(queryByRole(document.body,'spinbutton',{name:'月产能'})).toBeNull();
    expect(queryByRole(document.body,'textbox',{name:'产能单位'})).toBeNull();
    expect(queryByRole(document.body,'textbox',{name:'工艺与生产能力'})).toBeNull();
    for(const [name,value] of [['名称','浦江物流'],['经营地址','上海'],['服务内容','出口货运及报关']]){
      await act(async()=>fireEvent.change(getByRole(document.body,'textbox',{name,exact:true}),{target:{value}}));
    }
    await click('保存');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.supplier.save',payload:expect.objectContaining({input:expect.objectContaining({type:'服务商',address:'上海',capabilities:'出口货运及报关',capacity:0,capacityUnit:'',leadDays:0})})}), {expectedRevision:7});
  });
  it('shows service details and contacts without manufacturing KPIs or a production RFQ action',async()=>{
    const row={...named('华盛毛纺'),id:'service',code:'LOG-001',name:'浦江物流',type:'服务商',capabilities:'出口货运及报关',capacity:0,capacityUnit:'',leadDays:0,certificates:[],ratings:[]};state.market.suppliers.push(row);
    await mount(row.id,'full');const detail=host.querySelector('[data-supplier-detail]')!;
    expect(detail.textContent).toContain('经营地址');expect(detail.textContent).toContain('服务内容');expect(detail.textContent).toContain('主联系人');
    for(const text of ['月产能','准交率','通常交付周期','来料无退货'])expect(detail.textContent).not.toContain(text);
    expect(button('询价比价')).toBeUndefined();expect(button('编辑档案')).toBeTruthy();
    expect(button('登记认证')).toBeTruthy();
  });

  it('shows the open payable balance in currency units, not minor units', async () => {
    const row = named('华盛毛纺');
    (state as any).payables = { ...((state as any).payables || {}), bills: [{ id: 'bill-x', code: 'AP-X', supplierId: row.id, supplier: row.name, invoiceNo: 'INV-1', invoiceDate: '2026-10-01', currency: 'CNY', amount: 1860, taxAmount: 0, taxRate: '', lines: [], terms: [], due: '2026-12-31', dueBasis: '', fileIds: [], note: '', state: 'open', registeredAt: '2026-10-01T00:00:00Z', registeredBy: '林舒' }], payments: (state as any).payables?.payments || [], allocations: (state as any).payables?.allocations || [] };
    await mount(row.id, 'full');
    const detail = host.querySelector('[data-supplier-detail]')!;
    expect(detail.textContent).toContain('未付 1,860.00');
    expect(detail.textContent).not.toContain('未付 18.6');
  });
  it('交付表现与提醒由采购、到货与认证记录推出', () => {
    const huasheng = supplierPerformance(state, named('华盛毛纺').id);
    expect(huasheng.completed.length).toBe(1); expect(huasheng.onTime).toBe(1); expect(huasheng.open.length).toBe(1);
    expect(huasheng.receipts).toBe(1); expect(huasheng.clean).toBe(0);
    expect(supplierFlags(named('华盛毛纺'), '2026-10-14').map(f => f.label)).toContain('认证 30 天内到期');
    expect(supplierFlags(named('江南成衣'), '2026-10-14').map(f => f.key)).toContain('certExpired');
    expect(supplierFlags(named('远山服装'), '2026-10-14').map(f => f.key)).toEqual(['noCert', 'unrated']);
  });
  it('列表显示评级、认证提醒、在手单与暂停状态', async () => {
    await mount();
    const list = host.querySelector('[aria-label="供应商列表"]')!;
    expect(list.textContent).toContain('恒彩印花'); expect(list.textContent).toContain('已暂停');
    expect(list.textContent).toContain('已过期 5 天'); expect(list.textContent).toContain('20 天后到期');
    expect(list.textContent).toContain('100%');
  });
  it('列表预览只给摘要，打开供应商档案进入完整详情并可返回原列表', async () => {
    const id = named('江南成衣').id; await mount(id);
    const preview = host.querySelector('aside.mist-preview')!;
    expect(preview.textContent).toContain('江南成衣'); expect(preview.querySelector('[data-supplier-detail]')).toBeNull(); expect(preview.textContent).not.toContain('评级历史');
    await click('打开供应商档案'); expect(go).toHaveBeenLastCalledWith('suppliers', id, { detail: 'full' });
    root!.unmount(); host.remove(); await mount(id, 'full');
    expect(host.querySelector('[data-list-detail-page] [data-supplier-detail]')).not.toBeNull(); expect(host.querySelector('[role="row"]')).toBeNull();
    await click('返回供应商管理'); expect(go).toHaveBeenLastCalledWith('suppliers', id, {}, { keepScroll: true });
  });
  it('认证过期的供应商：详情提示、认证有效期、评级历史；询价比价带供应商进入采购询价', async () => {
    await mount(named('江南成衣').id, 'full');
    const detail = host.querySelector('[data-supplier-detail]')!;
    expect(detail.textContent).toContain('有认证已过期');
    expect(host.querySelector('[data-supplier-certs]')!.textContent).toMatch(/BSCI.*已过期 5 天.*ISO 9001/);
    expect(detail.textContent).toMatch(/A · 2026 Q3.*B · 2026 Q2/);
    await click('询价比价');
    expect(go).toHaveBeenLastCalledWith('procurement', undefined, { section: 'rfq:' + named('江南成衣').id });
  });
  it('已暂停的供应商显示原因与生效日，只能恢复合作', async () => {
    await mount(named('恒彩印花').id, 'full');
    const detail = host.querySelector('[data-supplier-detail]')!;
    expect(detail.textContent).toContain('已暂停 · 2026-10-14 起');
    expect(detail.textContent).toContain('色牢度两批不达标');
    expect(button('恢复合作')).toBeTruthy(); expect(button('暂停合作')).toBeUndefined();
    expect(button('询价比价')!.disabled).toBe(true); expect(detail.textContent).toContain('供应商当前不可合作，不能邀请报价');
  });
  it('暂停前列出在手业务，说明继续执行与如何转给其他供应商', async () => {
    await mount(named('华盛毛纺').id, 'full');
    const lining = state.fulfillment.purchases.find(p => p.description.includes('里布'))!;
    expect(host.querySelector('[data-supplier-detail]')!.textContent).toContain(lining.code);
    await click('暂停合作');
    expect(document.body.textContent).toContain(`在手业务 1 单（${lining.code}）不受影响`);
    expect(document.body.textContent).toContain('转给其他供应商”（仅限已批准、尚未收货的合同');
    expect(bridge.current.run).not.toHaveBeenCalled();
  });
});

it.each(['成衣加工','服务商'])('creates %s with only name and type and no manual code field',async type=>{
 await mount();await click('新增供应商');
 expect(queryByRole(document.body,'textbox',{name:'供应商编码'})).toBeNull();
 await act(async()=>fireEvent.change(getByRole(document.body,'textbox',{name:'名称',exact:true}),{target:{value:'新供应商'}}));
 await act(async()=>fireEvent.change(getByRole(document.body,'combobox',{name:'供应商类型'}),{target:{value:type}}));
 await click('保存');
 expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.supplier.save',payload:expect.objectContaining({input:expect.objectContaining({name:'新供应商',type,capabilities:'',capacity:0,capacityUnit:'',leadDays:0})})}), {expectedRevision:7});
 expect(bridge.current.run.mock.calls[0][0].payload.input.code).toBeUndefined();
});

function certificateSource(visible=true){
 bridge.denied.add('suppliers:write');bridge.denied.add('suppliers:admin');const supplier=state.market.suppliers[0],file={id:'readonly-cert-file',name:'customer-audit.txt',mimeType:'text/plain',storageKey:'w/readonly-cert-file',size:12,createdAt:'2026-10-13T08:00:00Z'};
 supplier.certificates=[{id:'certificate',name:'客户内部审核',number:'AUD-1',issuer:'客户',validUntil:'2026-10-13',fileIds:[file.id],updatedAt:'2026-10-13T08:00:00Z'}];if(visible)state.files.push(file);return{supplier,file};
}
it('lets a supplier reader preview and download a certificate original without entering maintenance',async()=>{
 const{supplier,file}=certificateSource();const original=structuredClone(state);await mount(supplier.id,'full');const row=getByRole(document.body,'list',{name:supplier.name+' 认证'}).querySelector('[role="listitem"]')!;
 expect(queryByRole(row as HTMLElement,'button',{name:'更新',exact:true})).toBeNull();expect(queryByRole(row as HTMLElement,'button',{name:'删除',exact:true})).toBeNull();
 await act(async()=>getByRole(row as HTMLElement,'button',{name:'下载',exact:true}).click());expect(bridge.current.downloadFile).toHaveBeenCalledWith(file);
 await act(async()=>getByRole(row as HTMLElement,'button',{name:file.name,exact:true}).click());expect(getByRole(document.body,'dialog',{name:file.name,exact:true})).toBeTruthy();expect(bridge.current.readFile).toHaveBeenCalledWith(file, expect.objectContaining({ signal: expect.any(AbortSignal) }));expect(bridge.current.run).not.toHaveBeenCalled();expect(state).toEqual(original);
});
it('withholds original actions when its file metadata is hidden or missing',async()=>{
 const{supplier,file}=certificateSource(false);await mount(supplier.id,'full');const row=getByRole(document.body,'list',{name:supplier.name+' 认证'}).querySelector('[role="listitem"]')as HTMLElement;
 expect(row.textContent).toContain('附件暂不可用');expect(queryByRole(row,'button',{name:file.name,exact:true})).toBeNull();expect(queryByRole(row,'button',{name:'下载',exact:true})).toBeNull();expect(bridge.current.downloadFile).not.toHaveBeenCalled();expect(bridge.current.run).not.toHaveBeenCalled();
});
it('shows a short unavailable notice after the server refuses the original and keeps retry on the same file',async()=>{
 const{supplier,file}=certificateSource();bridge.current.downloadFile.mockRejectedValueOnce(new Error('FILE_NOT_FOUND'));await mount(supplier.id,'full');const row=getByRole(document.body,'list',{name:supplier.name+' 认证'}).querySelector('[role="listitem"]')as HTMLElement;
 await act(async()=>getByRole(row,'button',{name:'下载',exact:true}).click());expect(row.textContent).toContain('附件暂不可用');expect(row.textContent).not.toContain('FILE_NOT_FOUND');await act(async()=>getByRole(row,'button',{name:'下载',exact:true}).click());expect(bridge.current.downloadFile).toHaveBeenNthCalledWith(2,file);expect(row.textContent).not.toContain('附件暂不可用');expect(bridge.current.run).not.toHaveBeenCalled();
});

it('supports 工厂 supplier type and optional defaultCurrency save & display', async () => {
  await mount();
  await click('新增供应商');
  const typeSelect = getByRole(document.body, 'combobox', { name: '供应商类型' }) as HTMLSelectElement;
  expect([...typeSelect.options].map(o => o.value)).toContain('工厂');
  await act(async () => fireEvent.change(getByRole(document.body, 'textbox', { name: '名称', exact: true }), { target: { value: '南通华新工厂' } }));
  await act(async () => fireEvent.change(typeSelect, { target: { value: '工厂' } }));
  const currencySelect = getByRole(document.body, 'combobox', { name: '默认结算币种' }) as HTMLSelectElement;
  expect([...currencySelect.options].map(o => o.value)).toEqual(expect.arrayContaining(['', 'CNY', 'USD', 'EUR']));
  await act(async () => fireEvent.change(currencySelect, { target: { value: 'USD' } }));
  await click('保存');
  expect(bridge.current.run).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'market.supplier.save',
      payload: expect.objectContaining({
        input: expect.objectContaining({ name: '南通华新工厂', type: '工厂', defaultCurrency: 'USD' }),
      }),
    }),
    { expectedRevision: 7 },
  );
  // 验证共享命令落库并在详情展示默认结算币种
  const saved = applyMistCommand(
    state,
    { type: 'market.supplier.save', payload: { input: { name: '南通华新工厂', type: '工厂', defaultCurrency: 'USD' } } },
    { id: () => 'sup-factory-1', now: '2026-12-11T00:00:00Z', actorName: '经办人', actorId: 'sales' },
  );
  state = saved.state;
  bridge.current = { ...bridge.current, state };
  const created = state.market.suppliers.find(s => s.name === '南通华新工厂')!;
  expect(created.type).toBe('工厂');
  expect(created.defaultCurrency).toBe('USD');
  await mount(created.id, 'full');
  expect(host.querySelector('[data-supplier-detail]')!.textContent).toContain('默认结算币种');
  expect(host.querySelector('[data-supplier-detail]')!.textContent).toContain('USD');
});

it('marks supplier disable/delete actions as danger and exposes all 4 supplier AI guide anchors', async () => {
  await mount();
  expect(host.querySelector('[data-ai-guide="suppliers.create"]')).not.toBeNull();
  expect(host.querySelector('[data-ai-guide="suppliers.search"]')).not.toBeNull();
  await act(async () => root!.unmount()); root = undefined; host.remove();

  const supplier = state.market.suppliers.find(s => s.bankAccounts?.some(a => a.state === 'active') && s.certificates?.length && s.contacts.length)!;
  await mount(supplier.id, 'full');
  expect(host.querySelector('[data-ai-guide="suppliers.rfq"]')).not.toBeNull();
  expect(host.querySelector('[data-ai-guide="suppliers.rate"]')).not.toBeNull();

  // ActionBar「停用」标 danger，且弹窗确认按钮为 danger
  const actionBar = host.querySelector('.mist-module-actions') as HTMLElement;
  const disableBtn = getByRole(actionBar, 'button', { name: '停用', exact: true });
  expect(disableBtn.getAttribute('data-variant')).toBe('danger');
  await act(async () => disableBtn.click());
  const dialog = getByRole(document.body, 'dialog');
  expect(getByRole(dialog, 'button', { name: '停用', exact: true }).getAttribute('data-variant')).toBe('danger');
  await act(async () => getByRole(dialog, 'button', { name: '取消', exact: true }).click());

  // 收款账户停用 / 认证删除 / 联系人删除行内按钮标 danger
  expect(getByRole(host.querySelector('[data-supplier-bank]') as HTMLElement, 'button', { name: '停用', exact: true }).getAttribute('data-variant')).toBe('danger');
  expect(getByRole(host.querySelector('[data-supplier-certs]') as HTMLElement, 'button', { name: '删除', exact: true }).getAttribute('data-variant')).toBe('danger');
  const contactDelete = [...host.querySelectorAll('button')].filter(b => b.textContent?.trim() === '删除').at(-1);
  expect(contactDelete?.getAttribute('data-variant')).toBe('danger');
});

it('W29: reopens detail drawer on compact viewport when route.id changes after closing', async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === '(max-width: 1180px)',
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as typeof window.matchMedia;
  try {
    const s1 = state.market.suppliers[0];
    const s2 = state.market.suppliers[1];
    await mount(s1.id);
    expect(getByRole(document.body, 'dialog').textContent).toContain(s1.name);
    await act(async () => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '关闭' }).click());
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    const Page = MARKET_PAGES.suppliers;
    await act(async () => {
      root!.render(
        <Nav.Provider value={{ route: { view: 'suppliers', id: s2.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
          <Page />
        </Nav.Provider>,
      );
    });
    expect(getByRole(document.body, 'dialog').textContent).toContain(s2.name);
  } finally {
    window.matchMedia = originalMatchMedia;
  }
});

describe('W37: Supplier 360 payables supplier context & gated purchase/payment deep-links', () => {
  function setupSupplierWithLinks() {
    const supplier = named('华盛毛纺');
    const completedPo = supplierPerformance(state, supplier.id).completed[0]?.purchase;
    expect(completedPo).toBeTruthy();
    (state as any).payables = {
      ...((state as any).payables || {}),
      bills: [
        {
          id: 'w37-bill-1', code: 'AP-W37-01', supplierId: supplier.id, supplier: supplier.name,
          invoiceNo: 'INV-W37-01', invoiceDate: '2026-10-01', currency: 'CNY', amount: 2400, taxAmount: 0, taxRate: '',
          lines: [], terms: [], due: '2026-11-30', dueBasis: '', fileIds: [], note: '', state: 'open',
          registeredAt: '2026-10-01T00:00:00Z', registeredBy: '财务',
        },
      ],
      payments: [
        {
          id: 'w37-sp-1', paymentId: 'pay-w37-1', code: 'SP-W37-01', supplierId: supplier.id, supplier: supplier.name,
          date: '2026-10-12', amount: 1200, currency: 'CNY', reference: 'REF-W37-01', fileIds: [], note: '',
          createdAt: '2026-10-12T02:00:00Z', actor: '财务',
        },
      ],
      allocations: [],
      plans: [],
      requests: [],
      settlements: [],
      deductions: [],
      prepaymentMoves: [],
      reversals: [],
    };
    return { supplier, completedPo: completedPo! };
  }

  it('navigates to supplier-scoped payables, completed purchase detail and supplier payment detail when authorized', async () => {
    const { supplier, completedPo } = setupSupplierWithLinks();
    await mount(supplier.id, 'full');

    await click('应付待办');
    expect(go).toHaveBeenLastCalledWith('payment-vouchers', undefined, { section: `payables:supplier:${supplier.id}` });

    const deliveredList = getByRole(document.body, 'list', { name: '已完成采购单' });
    const poLink = getByRole(deliveredList, 'button', { name: completedPo.code });
    await act(async () => poLink.click());
    expect(go).toHaveBeenLastCalledWith('procurement', completedPo.id);

    const paymentLink = getByRole(host, 'button', { name: 'SP-W37-01' });
    await act(async () => paymentLink.click());
    expect(go).toHaveBeenLastCalledWith('payment-vouchers', 'w37-sp-1', { section: 'payables' });
  });

  it('renders plain text instead of dead links when procurement or payment-vouchers view access is missing', async () => {
    const { supplier, completedPo } = setupSupplierWithLinks();
    bridge.deniedViews.add('procurement');
    bridge.deniedViews.add('payment-vouchers');
    await mount(supplier.id, 'full');

    expect(button('应付待办')).toBeUndefined();
    const deliveredList = getByRole(document.body, 'list', { name: '已完成采购单' });
    expect(deliveredList.textContent).toContain(completedPo.code);
    expect(queryByRole(deliveredList, 'button', { name: completedPo.code })).toBeNull();
    expect(host.textContent).toContain('SP-W37-01');
    expect(queryByRole(host, 'button', { name: 'SP-W37-01' })).toBeNull();
    expect(go).not.toHaveBeenCalled();

    // Granting payment-vouchers view access restores payables links even without vouchers:read
    bridge.denied.add('vouchers:read');
    bridge.deniedViews.delete('payment-vouchers');
    await repaint(supplier.id);
    expect(button('应付待办')).toBeTruthy();
    expect(getByRole(host, 'button', { name: 'SP-W37-01' })).toBeTruthy();
    expect(queryByRole(getByRole(document.body, 'list', { name: '已完成采购单' }), 'button', { name: completedPo.code })).toBeNull();
  });
});

describe('W67-Fix-A: DetailBlock hierarchy, bare attachments/history & SuppliersPage polish', () => {
  it('renders DetailBlock headings with .mist-detail-block-title instead of .mist-eyebrow', async () => {
    const supplier = named('华盛毛纺');
    await mount(supplier.id, 'full');
    const blocks = [...host.querySelectorAll('[data-supplier-detail] [data-detail-block]')];
    expect(blocks.length).toBeGreaterThan(3);
    for (const block of blocks) {
      expect(block.querySelector('[data-detail-block-h] .mist-detail-block-title')).not.toBeNull();
      expect(block.querySelector('[data-detail-block-h] .mist-eyebrow')).toBeNull();
    }
  });

  it('embeds supplier attachments and history without nested cards or duplicate headings', async () => {
    const supplier = named('华盛毛纺');
    await mount(supplier.id, 'full');
    const detail = host.querySelector('[data-supplier-detail]')!;
    expect(detail.querySelectorAll('.mist-card')).toHaveLength(0);
    expect(detail.textContent).not.toContain('附件与凭据');
    expect(detail.textContent).not.toContain('操作记录');
    expect(detail.textContent).toContain('附件');
    expect(detail.textContent).toContain('处理记录');
  });

  it('keeps outer Card on MarketAttachments/MarketHistory by default and omits it when bare is true', async () => {
    const supplier = named('华盛毛纺');
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(
      <Nav.Provider value={{ route: { view: 'suppliers', id: supplier.id, detail: 'full' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <div data-default-wrap><MarketAttachments kind="supplier" row={supplier} locked /><MarketHistory id={supplier.id} /></div>
        <div data-bare-wrap><MarketAttachments kind="supplier" row={supplier} locked bare /><MarketHistory id={supplier.id} bare /></div>
      </Nav.Provider>,
    ));
    const defaultWrap = host.querySelector('[data-default-wrap]')!;
    const bareWrap = host.querySelector('[data-bare-wrap]')!;
    expect(defaultWrap.querySelectorAll('.mist-card')).toHaveLength(2);
    expect(defaultWrap.textContent).toContain('附件与凭据');
    expect(defaultWrap.textContent).toContain('操作记录');
    expect(bareWrap.querySelectorAll('.mist-card')).toHaveLength(0);
    expect(bareWrap.textContent).not.toContain('附件与凭据');
    expect(bareWrap.textContent).not.toContain('操作记录');
  });

  it('shows 未填 for missing/zero capacity, leadDays and empty capabilities', async () => {
    const row = {
      ...named('华盛毛纺'),
      id: 'sup-empty-metrics',
      code: 'SUP-EMPTY',
      name: '示例空值供应商',
      capabilities: '   ',
      capacity: 0,
      capacityUnit: '',
      leadDays: 0,
      note: '',
    };
    state.market.suppliers.push(row);

    await mount(row.id);
    const previewFacts = [...host.querySelectorAll('aside.mist-preview .mist-facts small')];
    const previewLead = previewFacts.find(el => el.textContent === '通常交付周期');
    expect(previewLead?.nextElementSibling?.textContent).toBe('未填');

    await act(async () => root!.unmount()); root = undefined; host.remove();
    await mount(row.id, 'full');
    const detailFacts = [...host.querySelectorAll('[data-supplier-detail] .mist-facts small')];
    expect(detailFacts.find(el => el.textContent === '月产能')?.nextElementSibling?.textContent).toBe('未填');
    expect(detailFacts.find(el => el.textContent === '通常交付周期')?.nextElementSibling?.textContent).toBe('未填');
    const capBlock = [...host.querySelectorAll('[data-supplier-detail] [data-detail-block]')].find(el => el.textContent?.includes('产能与工艺'))!;
    expect(capBlock.querySelector('p')).toBeNull();
    expect(capBlock.textContent).toContain('未填');
  });

  it('separates payables/payments/RFQ rows with .mist-quote-line, renders RFQ code in Mono, and wraps long names/SKUs', async () => {
    const supplier = named('华盛毛纺');
    const longText = 'EX'.repeat(40);
    supplier.bankAccounts = [{
      id: 'bank-long', currency: 'USD', accountName: `示例账户_${longText}`, bankName: `示例银行_${longText}`,
      accountNo: '000011112222333344445555', swift: 'TESTCNSH', verification: '合同核对',
      state: 'active', addedAt: '2026-10-10T00:00:00Z', addedBy: '财务',
    }];
    supplier.contacts = [{
      id: 'contact-long', name: `示例联络人_${longText}`, role: '外贸经理',
      phone: '000-12345678', email: `${longText.toLowerCase()}@example.invalid`, primary: true,
    }];
    state.market.products.push({
      id: 'prod-long', sku: 'SKU-LONG-001', name: `示例面料_${longText}`, category: 'fabric',
      season: 'AW26', supplierId: supplier.id, supplierCode: `REF_${longText}`, composition: '', specification: '',
      color: '', unit: '米', cost: '10', currency: 'CNY', sourceDevId: '', sourceVersionId: '', status: 'active',
      fileIds: [], note: '', createdAt: '', updatedAt: '',
    });
    (state as any).payables = {
      ...((state as any).payables || {}),
      bills: [{
        id: 'w67-bill-1', code: 'AP-W67-01', supplierId: supplier.id, supplier: supplier.name,
        invoiceNo: 'INV-W67-01', invoiceDate: '2026-10-01', currency: 'CNY', amount: 1000, taxAmount: 0, taxRate: '',
        lines: [], terms: [], due: '2026-11-30', dueBasis: '', fileIds: [], note: '', state: 'open',
        registeredAt: '2026-10-01T00:00:00Z', registeredBy: '财务',
      }],
      payments: [{
        id: 'w67-sp-1', paymentId: 'pay-w67-1', code: 'SP-W67-01', supplierId: supplier.id, supplier: supplier.name,
        date: '2026-10-12', amount: 500, currency: 'CNY', reference: 'REF-1', fileIds: [], note: '',
        createdAt: '2026-10-12T02:00:00Z', actor: '财务',
      }],
      allocations: [], plans: [], requests: [], settlements: [], deductions: [], prepaymentMoves: [], reversals: [],
    };
    (state as any).rfqs = [{
      id: 'w67-rfq-1', code: 'RFQ-W67-01', orderId: '', lineId: '', kind: 'fabric', domain: 'fabric',
      description: `示例询价_${longText}`, quantity: 100, unit: '米', currency: 'CNY',
      due: '2026-12-01', destination: '上海', deadline: '2026-11-01', supplierIds: [supplier.id], quotes: [],
      note: '', state: 'open', createdAt: '2026-10-12T00:00:00Z', actor: '采购',
    }];

    await mount(supplier.id, 'full');
    const detail = host.querySelector('[data-supplier-detail]')!;
    expect(detail.querySelector('[data-supplier-payables] .mist-quote-line')).not.toBeNull();
    expect(detail.querySelector('[data-supplier-payments] .mist-quote-line')).not.toBeNull();
    const rfqRow = detail.querySelector('[data-supplier-rfqs] .mist-quote-line') as HTMLElement;
    expect(rfqRow).not.toBeNull();
    expect(rfqRow.querySelector('.mist-mono')?.textContent).toBe('RFQ-W67-01');
    expect(rfqRow.style.flexWrap).toBe('wrap');

    const bankStrong = detail.querySelector('[data-supplier-bank] strong') as HTMLElement;
    expect(bankStrong.style.overflowWrap).toBe('anywhere');
    expect(bankStrong.style.minWidth).toBe('0px');

    const contactSub = [...detail.querySelectorAll('.mist-cell-sub')].find(el => el.textContent?.includes('@example.invalid')) as HTMLElement;
    expect(contactSub.style.whiteSpace).toBe('normal');
    expect(contactSub.style.overflowWrap).toBe('anywhere');

    const prodBtn = detail.querySelector('[data-supplier-products] button') as HTMLButtonElement;
    expect(prodBtn.style.whiteSpace).toBe('normal');
    expect(prodBtn.style.maxWidth).toBe('100%');
    expect(prodBtn.style.height).toBe('auto');
  });

  it('W92-S11: uses actor for rating and status timeline avatars and translates status labels in EN mode', async () => {
    const supplier = named('江南成衣');
    supplier.ratings = [
      { id: 'rat-w92-blank', grade: 'B', period: '2026 Q3', note: 'Blank actor fallback', at: '2026-10-08T02:00:00Z', actor: '   ' },
      { id: 'rat-w92', grade: 'A', period: '2026 Q4', note: 'On time', at: '2026-10-14T02:00:00Z', actor: '顾言' },
    ];
    supplier.statusHistory = [
      { status: 'paused', reason: 'Audit hold', effectiveDate: '2026-10-10', at: '2026-10-10T02:00:00Z', actor: '林舟' },
      { status: 'active', reason: 'Cleared', effectiveDate: '2026-10-14', at: '2026-10-14T01:00:00Z', actor: '沈禾' },
    ];
    await mount(supplier.id, 'full');
    const detail = host.querySelector('[data-supplier-detail]')!;
    const allAvatars = [...detail.querySelectorAll('.mist-timeline .mist-avatar')] as HTMLElement[];
    expect(allAvatars.some(a => a.getAttribute('title') === '顾言' && a.textContent === '顾')).toBe(true);
    expect(allAvatars.some(a => a.getAttribute('title') === '沈禾' && a.textContent === '沈')).toBe(true);
    expect(allAvatars.some(a => a.getAttribute('title') === '林舟' && a.textContent === '林')).toBe(true);
    expect(allAvatars.some(a => a.getAttribute('title') === 'B · 2026 Q3' && a.textContent === 'B·')).toBe(true);
    expect(allAvatars.some(a => a.getAttribute('title')?.startsWith('A · 2026 Q4'))).toBe(false);
    expect(allAvatars.some(a => a.getAttribute('title')?.startsWith('合作中 · 2026-10-14'))).toBe(false);
    expect(detail.textContent).toContain('合作中 · 2026-10-14 生效');
    expect(detail.textContent).toContain('已暂停 · 2026-10-10 生效');

    try {
      await ensureEnglishCatalogue();
      act(() => setInterfaceLanguage('en-US'));
      await repaint(supplier.id);
      const enDetail = host.querySelector('[data-supplier-detail]')!;
      expect(enDetail.textContent).toContain('In collaboration · Effective 2026-10-14');
      expect(enDetail.textContent).toContain('Paused · Effective 2026-10-10');
      const enAvatars = [...enDetail.querySelectorAll('.mist-timeline .mist-avatar')] as HTMLElement[];
      expect(enAvatars.some(a => a.getAttribute('title') === '沈禾')).toBe(true);
      expect(enAvatars.some(a => a.getAttribute('title') === '顾言')).toBe(true);
      expect(enAvatars.some(a => a.getAttribute('title') === 'B · 2026 Q3')).toBe(true);
    } finally {
      act(() => setInterfaceLanguage('zh-CN'));
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W97: deduplicates identical ActionBar disabled reasons while preserving disabled, title, and aria-describedby and avoids inline minWidth 0 on search', async () => {
    bridge.denied.add('suppliers:admin');
    const supplier = state.market.suppliers.find(s => s.status === 'active')!;
    await mount();
    const searchWrap = host.querySelector('[data-ai-guide="suppliers.search"]') as HTMLElement;
    expect(searchWrap).not.toBeNull();
    expect(searchWrap.style.minWidth).toBe('');
    await act(async () => root!.unmount()); root = undefined; host.remove();

    await mount(supplier.id, 'full');
    const actionBar = host.querySelector('.mist-module-actions') as HTMLElement;
    const rateBtn = getByRole(actionBar, 'button', { name: '评级', exact: true }) as HTMLButtonElement;
    const pauseBtn = getByRole(actionBar, 'button', { name: '暂停合作', exact: true }) as HTMLButtonElement;
    const disableBtn = getByRole(actionBar, 'button', { name: '停用', exact: true }) as HTMLButtonElement;
    const reasonText = '评级与合作状态须由主管（供应商管理权限）办理';
    for (const btn of [rateBtn, pauseBtn, disableBtn]) {
      expect(btn.disabled).toBe(true);
      expect(btn.getAttribute('title')).toBe(reasonText);
    }
    const reasonBox = host.querySelector('[data-action-reasons]') as HTMLElement;
    const lines = [...reasonBox.querySelectorAll('span.mist-note')] as HTMLElement[];
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toBe(`评级、暂停合作、停用：${reasonText}`);
    const sharedId = lines[0].id;
    expect(sharedId).toBeTruthy();
    for (const btn of [rateBtn, pauseBtn, disableBtn]) {
      expect((btn.getAttribute('aria-describedby') || '').split(/\s+/)).toContain(sharedId);
    }
    expect(reasonBox.textContent!.split(reasonText)).toHaveLength(2);
  });

  it('W97-R2: covers multi-reason groups, mixed enabled/disabled, whitespace reason, reactive en-US separators, and unique multi-ActionBar IDs', async () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    try {
      act(() => setInterfaceLanguage('zh-CN'));
      await ensureEnglishCatalogue();
      await act(async () => {
        root!.render(
          <Nav.Provider value={{ route: { view: 'suppliers' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <div data-bar="one">
              <ActionBar
                groupReasons
                actions={[
                  { label: '导出', onClick: vi.fn() },
                  { label: '补充说明', onClick: vi.fn(), reason: '   ' },
                  { label: '编辑', onClick: vi.fn(), reason: '出运已离港' },
                  { label: '删除', onClick: vi.fn(), reason: '  出运已离港  ' },
                  { label: '审批', onClick: vi.fn(), reason: '请先生成申报商品项' },
                  { label: '驳回', onClick: vi.fn(), reason: '请先生成申报商品项' },
                ]}
              />
            </div>
            <div data-bar="two">
              <ActionBar
                groupReasons
                actions={[
                  { label: '编辑', onClick: vi.fn(), reason: '出运已离港' },
                  { label: '删除', onClick: vi.fn(), reason: '出运已离港' },
                ]}
              />
            </div>
          </Nav.Provider>,
        );
      });

      const barOne = host.querySelector('[data-bar="one"]') as HTMLElement;
      const barTwo = host.querySelector('[data-bar="two"]') as HTMLElement;
      const enabledExport = getByRole(barOne, 'button', { name: '导出', exact: true }) as HTMLButtonElement;
      const whitespaceBtn = getByRole(barOne, 'button', { name: '补充说明', exact: true }) as HTMLButtonElement;
      expect(enabledExport.disabled).toBe(false);
      expect(enabledExport.getAttribute('aria-describedby')).toBeNull();
      expect(whitespaceBtn.disabled).toBe(false);
      expect(whitespaceBtn.getAttribute('title')).toBeNull();
      expect(whitespaceBtn.getAttribute('aria-describedby')).toBeNull();

      const oneLines = [...barOne.querySelectorAll('[data-action-reasons] span.mist-note')] as HTMLElement[];
      expect(oneLines).toHaveLength(2);
      expect(oneLines[0].textContent).toBe('编辑、删除：出运已离港');
      expect(oneLines[1].textContent).toBe('审批、驳回：请先生成申报商品项');
      expect(oneLines[0].id).not.toBe(oneLines[1].id);
      for (const name of ['编辑', '删除']) {
        const btn = getByRole(barOne, 'button', { name, exact: true }) as HTMLButtonElement;
        expect(btn.disabled).toBe(true);
        expect(btn.getAttribute('title')).toBe('出运已离港');
        expect((btn.getAttribute('aria-describedby') || '').split(/\s+/)).toContain(oneLines[0].id);
      }
      for (const name of ['审批', '驳回']) {
        const btn = getByRole(barOne, 'button', { name, exact: true }) as HTMLButtonElement;
        expect(btn.disabled).toBe(true);
        expect((btn.getAttribute('aria-describedby') || '').split(/\s+/)).toContain(oneLines[1].id);
      }

      const twoLines = [...barTwo.querySelectorAll('[data-action-reasons] span.mist-note')] as HTMLElement[];
      expect(twoLines).toHaveLength(1);
      const allIds = [...oneLines, ...twoLines].map(el => el.id);
      expect(new Set(allIds).size).toBe(allIds.length);

      // Reactive switch to en-US (no manual re-render)
      act(() => setInterfaceLanguage('en-US'));
      const enOneLines = [...barOne.querySelectorAll('[data-action-reasons] span.mist-note')] as HTMLElement[];
      expect(enOneLines).toHaveLength(2);
      const editBtn = getByRole(barOne, 'button', { name: 'Edit' }) as HTMLButtonElement;
      const deleteBtn = getByRole(barOne, 'button', { name: 'Delete' }) as HTMLButtonElement;
      expect(enOneLines[0].textContent).toBe(`${editBtn.textContent}, ${deleteBtn.textContent}: Shipment has departed`);
      expect(enOneLines[0].id).toBe(oneLines[0].id);
      expect(enOneLines[0].textContent).toContain(', ');
      expect(enOneLines[0].textContent).toContain(': ');
      expect(enOneLines[0].textContent).not.toContain('、');
      expect(enOneLines[0].textContent).not.toContain('：');
      expect(enOneLines[1].textContent).toContain(': Generate customs declaration items first');
      expect((editBtn.getAttribute('aria-describedby') || '').split(/\s+/)).toContain(enOneLines[0].id);
      expect((deleteBtn.getAttribute('aria-describedby') || '').split(/\s+/)).toContain(enOneLines[0].id);
    } finally {
      act(() => setInterfaceLanguage('zh-CN'));
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W97-R2: localizes SupplierMail sent multi-recipient separator reactively in zh-CN and en-US', async () => {
    const supplier = state.market.suppliers[0];
    state = {
      ...state,
      email: {
        ...state.email,
        messages: [
          ...(state.email?.messages || []),
          {
            id: 'sup-mail-sent-multi',
            accountId: state.email?.accounts?.[0]?.id || 'acc-demo',
            folder: 'sent',
            threadId: 'thread-sup-multi',
            subject: 'PO Follow-up',
            from: { name: '顾言', address: 'sales@company.test' },
            to: [
              { name: 'Alice', address: 'alice@supplier.test' },
              { name: 'Bob', address: 'bob@supplier.test' },
            ],
            cc: [],
            body: 'Checking schedule',
            at: '2026-10-14T03:00:00Z',
            read: true,
            starred: false,
            important: false,
            attachments: [],
            extracted: [],
            links: [{ kind: 'supplier', id: supplier.id }],
            submissions: [],
            followUpTaskIds: [],
            category: { label: '', source: 'none', detail: '' },
          },
        ],
      },
    } as MistState;
    bridge.current = { ...bridge.current, state };
    try {
      act(() => setInterfaceLanguage('zh-CN'));
      await mount(supplier.id, 'full');
      expect(host.textContent).toContain('PO Follow-up · Alice、Bob · 2026-10-14');

      await ensureEnglishCatalogue();
      act(() => setInterfaceLanguage('en-US'));
      expect(host.textContent).toContain('PO Follow-up · Alice, Bob · 2026-10-14');
      expect(host.textContent).not.toContain('PO Follow-up · Alice、Bob');
    } finally {
      act(() => setInterfaceLanguage('zh-CN'));
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W103: paginates supplier list at 20 rows per page and resets to page 1 on search', async () => {
    const template = state.market.suppliers[0];
    state = {
      ...state,
      market: {
        ...state.market,
        suppliers: Array.from({ length: 23 }, (_, i) => ({
          ...template,
          id: `sup-pg-${i + 1}`,
          code: `SP-${String(i + 1).padStart(3, '0')}`,
          name: `分页供应商-${String(i + 1).padStart(3, '0')}`,
          status: 'active' as const,
          contacts: [],
          certificates: [],
          ratings: [],
        })),
      },
    };
    bridge.current = { ...bridge.current, state };
    await mount();

    const table = () => getByRole(host, 'table', { name: '供应商列表' });
    expect([...table().querySelectorAll('[role="row"][tabindex]')]).toHaveLength(20);
    expect(table().textContent).toContain('1 / 2');
    expect(table().textContent).not.toContain('分页供应商-023');

    // 翻到第 2 页显示余下 3 条
    await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
    expect([...table().querySelectorAll('[role="row"][tabindex]')]).toHaveLength(3);
    expect(table().textContent).toContain('分页供应商-023');
    expect(table().textContent).toContain('2 / 2');

    // 搜索筛选重置回第 1 页并隐藏分页器；清空搜索恢复 >20 条后页码必须仍是 1 / 2
    const search = host.querySelector<HTMLInputElement>('.mist-search input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'SP-023');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect([...table().querySelectorAll('[role="row"][tabindex]')]).toHaveLength(1);
    expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect([...table().querySelectorAll('[role="row"][tabindex]')]).toHaveLength(20);
    expect(table().textContent).toContain('1 / 2');
  });

  it('W104: resets page 3 -> 1/2 instead of clamp-overriding to 2/2 when filtering 42->22, and clamps 22->20->21 to 1/2 without filter change', async () => {
    const template = state.market.suppliers[0];
    const makeSupplier = (i: number, prefix: string) => ({
      ...template,
      id: `sup-fx-${prefix}-${i + 1}`,
      code: `${prefix}-${String(i + 1).padStart(3, '0')}`,
      name: `${prefix}供应商-${String(i + 1).padStart(3, '0')}`,
      status: 'active' as const,
      contacts: [],
      certificates: [],
      ratings: [],
    });
    const grp = Array.from({ length: 22 }, (_, i) => makeSupplier(i, 'GRP'));
    const oth = Array.from({ length: 20 }, (_, i) => makeSupplier(i, 'OTH'));
    state = { ...state, market: { ...state.market, suppliers: [...grp, ...oth] } };
    bridge.current = { ...bridge.current, state };
    await mount();

    const table = () => getByRole(host, 'table', { name: '供应商列表' });
    expect(table().textContent).toContain('1 / 3');
    await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
    await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
    expect([...table().querySelectorAll('[role="row"][tabindex]')]).toHaveLength(2);
    expect(table().textContent).toContain('3 / 3');

    const search = host.querySelector<HTMLInputElement>('.mist-search input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'GRP-');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect([...table().querySelectorAll('[role="row"][tabindex]')]).toHaveLength(20);
    expect(table().textContent).toContain('1 / 2');

    // 不改筛选：翻到 2 / 2 后数据从 22 缩至 20（clamp 到 1），再涨回 21 仍留 1 / 2
    await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
    expect(table().textContent).toContain('2 / 2');
    const Page = MARKET_PAGES.suppliers;
    const rerenderList = async () => act(async () => root!.render(<Nav.Provider value={{ route: { view: 'suppliers' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
    state = { ...state, market: { ...state.market, suppliers: [...grp.slice(0, 20), ...oth] } };
    bridge.current = { ...bridge.current, state };
    await rerenderList();
    expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
    state = { ...state, market: { ...state.market, suppliers: [...grp.slice(0, 21), ...oth] } };
    bridge.current = { ...bridge.current, state };
    await rerenderList();
    expect([...table().querySelectorAll('[role="row"][tabindex]')]).toHaveLength(20);
    expect(table().textContent).toContain('1 / 2');
  });

  it('W106: reserves bottom safe clearance for supplier detail in patterns.css', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const css = fs.readFileSync(path.resolve(__dirname, '../../../../../styles/mist/patterns.css'), 'utf8');
    expect(css).toMatch(/\.mist-scroll\s*\{[^}]*padding:\s*8px 32px 88px;/);
    expect(css).not.toMatch(/\.mist-page:has\(\[data-supplier-detail\]\)\s*\{\s*padding-bottom:/);
    expect(css).toContain('[data-supplier-detail] [data-detail-block] { scroll-margin-bottom: 112px; }');
    await mount(named('华盛毛纺').id, 'full');
    const detail = host.querySelector('[data-supplier-detail]');
    expect(detail).not.toBeNull();
    expect(detail!.querySelectorAll('[data-detail-block]').length).toBeGreaterThanOrEqual(2);
  });

  it('W106: rating dialog omits empty 请选择 option and unifies 来料无退货 unit to 批', async () => {
    const supplier = named('华盛毛纺');
    await mount(supplier.id, 'full');
    const detail = host.querySelector('[data-supplier-detail]')!;
    expect(detail.textContent).toContain('0/1 批');

    await click('评级');
    const dialog = getByRole(document.body, 'dialog');
    const gradeSelect = getByRole(dialog, 'combobox', { name: '评级' }) as HTMLSelectElement;
    expect(gradeSelect.value).toBe('B');
    expect([...gradeSelect.options].map(o => o.value)).toEqual(['A', 'B', 'C', 'D']);
    expect(queryByRole(gradeSelect, 'option', { name: '请选择' })).toBeNull();

    const noteInput = getByRole(dialog, 'textbox', { name: '评级依据' }) as HTMLTextAreaElement;
    expect(noteInput.value).toContain('来料无退货 0%（0/1 批）');
    expect(noteInput.value).not.toContain('0/1 次');
  });

  it('W106: rating history timeline renders semantic Pill badges for grades A/B/C/D', async () => {
    const supplier = named('江南成衣');
    supplier.ratings = [
      { id: 'r-d', grade: 'D', period: '2026 Q1', note: '停线', at: '2026-03-01T02:00:00Z', actor: '王五' },
      { id: 'r-c', grade: 'C', period: '2026 Q2', note: '待整改', at: '2026-06-01T02:00:00Z', actor: '李四' },
      { id: 'r-b', grade: 'B', period: '2026 Q3', note: '稳定', at: '2026-09-01T02:00:00Z', actor: '张三' },
      { id: 'r-a', grade: 'A', period: '2026 Q4', note: '优秀', at: '2026-10-14T02:00:00Z', actor: '顾言' },
    ];
    await mount(supplier.id, 'full');
    const ratings = host.querySelector('[data-supplier-ratings]')!;
    expect(ratings).not.toBeNull();
    const pills = [...ratings.querySelectorAll('.mist-pill')] as HTMLElement[];
    expect(pills.map(p => [p.textContent, p.getAttribute('data-tone')])).toEqual([
      ['A', 'ok'],
      ['B', 'accent'],
      ['C', 'warn'],
      ['D', 'bad'],
    ]);
    expect(ratings.textContent).toMatch(/A · 2026 Q4.*B · 2026 Q3.*C · 2026 Q2.*D · 2026 Q1/);
  });

  it('W123-S11: masks bank accountNo (stripping spaces/hyphens, collapsing short/masked inputs to ****) and hides SWIFT for unauthorized roles', async () => {
    const supplier = named('华盛毛纺');
    supplier.bankAccounts = [
      { id: 'bank-mask-1', currency: 'USD', accountName: '测试收款方', bankName: '测试银行', accountNo: '6222021001122334455', swift: 'ICBKCNBJ', verification: '合同核对', state: 'active', addedAt: '2026-10-10T00:00:00Z', addedBy: '财务' },
      { id: 'bank-mask-2', currency: 'CNY', accountName: '短号-连字符', bankName: '测试银行', accountNo: '12-34', swift: 'ICBKCNSH', verification: '合同核对', state: 'active', addedAt: '2026-10-10T00:00:00Z', addedBy: '财务' },
      { id: 'bank-mask-3', currency: 'EUR', accountName: '短号-前导', bankName: '测试银行', accountNo: '--123', swift: '', verification: '合同核对', state: 'active', addedAt: '2026-10-10T00:00:00Z', addedBy: '财务' },
      { id: 'bank-mask-4', currency: 'GBP', accountName: '短号-空格', bankName: '测试银行', accountNo: '12 34', swift: '', verification: '合同核对', state: 'active', addedAt: '2026-10-10T00:00:00Z', addedBy: '财务' },
      { id: 'bank-mask-5', currency: 'HKD', accountName: '已脱敏幂等', bankName: '测试银行', accountNo: '****5678', swift: '', verification: '合同核对', state: 'active', addedAt: '2026-10-10T00:00:00Z', addedBy: '财务' },
    ];

    // Non-finance / non-editor role cannot see full account numbers or SWIFT
    bridge.denied.add('invoices:write');
    bridge.denied.add('vouchers:read');
    bridge.denied.add('vouchers:write');
    await mount(supplier.id, 'full');
    const bankItems = [...host.querySelectorAll('[data-supplier-bank] [role="listitem"]')].map(el => el.textContent || '');
    expect(bankItems[0]).toContain('****4455');
    expect(bankItems[0]).not.toContain('6222021001122334455');
    expect(bankItems[0]).not.toContain('ICBKCNBJ');
    expect(bankItems[1]).toContain('****');
    expect(bankItems[1]).not.toContain('12-34');
    expect(bankItems[2]).toContain('****');
    expect(bankItems[2]).not.toContain('123');
    expect(bankItems[3]).toContain('****');
    expect(bankItems[3]).not.toContain('12 34');
    expect(bankItems[4]).toContain('****5678');

    // Authorized finance reader (vouchers:read) sees full account number and SWIFT
    await act(async () => root!.unmount()); root = undefined; host.remove();
    bridge.denied.delete('vouchers:read');
    await mount(supplier.id, 'full');
    const visibleBank = host.querySelector('[data-supplier-bank]')!.textContent!;
    expect(visibleBank).toContain('6222021001122334455');
    expect(visibleBank).toContain('ICBKCNBJ');
  });

  it('W123-S11: translates supplier status, type, and fallback labels in EN mode', async () => {
    const supplier = named('华盛毛纺');
    supplier.ratings = [];
    supplier.leadDays = 0;
    try {
      await ensureEnglishCatalogue();
      act(() => setInterfaceLanguage('en-US'));
      await mount(supplier.id);
      const previewText = host.querySelector('aside.mist-preview')!.textContent!;
      expect(previewText).toContain('Unrated');
      expect(previewText).not.toContain('未评级');
    } finally {
      act(() => setInterfaceLanguage('zh-CN'));
      localStorage.removeItem('bambook.device.locale');
    }
  });
});

describe('W145 Pack A: SuppliersPage optimistic locking', () => {
  it('captures open-time expectedRevision for rating/status, preserves on retry, enforces monotonic ack and consumedRevisionRef, and handles 0/missing', async () => {
    const supplier = state.market.suppliers.find(s => s.status === 'active')!;
    bridge.current.workspace = { id: 'ws-sup', revision: 4 };
    await mount(supplier.id, 'full');

    // Open rating dialog at rev 4, background advances to 7
    await click('评级');
    await fillProfile('评级周期', '2026 Q4');
    await fillProfile('评级依据', '准交率高');
    bridge.current.workspace = { id: 'ws-sup', revision: 7 };
    await repaint(supplier.id);
    bridge.current.run.mockRejectedValueOnce(new Error('冲突重试测试'));
    await click('保存评级');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.supplier.rate', payload: expect.objectContaining({ supplierId: supplier.id, period: '2026 Q4' }) }),
      { expectedRevision: 4 },
    );
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    // Retry still sends 4; receipt advances monotonically to 10
    bridge.current.run.mockResolvedValueOnce({ revision: 10, result: { id: supplier.id } });
    await click('保存评级');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.supplier.rate' }),
      { expectedRevision: 4 },
    );

    // Lagging refresh to 6 must NOT regress below ack 10
    bridge.current.workspace = { id: 'ws-sup', revision: 6 };
    await repaint(supplier.id);
    await click('暂停合作');
    await fillProfile('暂停原因', '例行整改');
    bridge.current.run.mockResolvedValueOnce({ result: { id: supplier.id } }); // missing revision -> consumes 10
    const pauseDlg = document.querySelector('[role="dialog"]')!;
    await act(async () => { [...pauseDlg.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '暂停合作')!.click(); });
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.supplier.status', payload: expect.objectContaining({ id: supplier.id, status: 'paused' }) }),
      { expectedRevision: 10 },
    );

    // Lagging refresh <= 10 omits expectedRevision
    bridge.current.workspace = { id: 'ws-sup', revision: 10 };
    await repaint(supplier.id);
    await click('评级');
    await fillProfile('评级周期', '2027 Q1');
    await fillProfile('评级依据', '复评');
    await click('保存评级');
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

    // Strictly newer revision 11 clears consumed and sends 11
    bridge.current.workspace = { id: 'ws-sup', revision: 11 };
    await repaint(supplier.id);
    await click('评级');
    await fillProfile('评级周期', '2027 Q2');
    await fillProfile('评级依据', '再评');
    await click('保存评级');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.supplier.rate' }),
      { expectedRevision: 11 },
    );

    // revision === 0 boundary
    bridge.current.workspace = { id: 'ws-sup-zero', revision: 0 };
    await repaint(supplier.id);
    await click('评级');
    await fillProfile('评级周期', '2027 Q3');
    await fillProfile('评级依据', '零版本');
    await click('保存评级');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.supplier.rate' }),
      { expectedRevision: 0 },
    );

    // Missing revision -> single-arg call
    bridge.current.workspace = { id: 'ws-sup-norev' };
    await repaint(supplier.id);
    await click('评级');
    await fillProfile('评级周期', '2027 Q4');
    await fillProfile('评级依据', '无版本兼容');
    await click('保存评级');
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);
  });

  it('closes open supplier dialog on A->B->A scope switch and drops stale receipt', async () => {
    const supplier = state.market.suppliers[0];
    let resolveRate!: (v: unknown) => void;
    bridge.current.workspace = { id: 'ws-A', revision: 2 };
    await mount(supplier.id, 'full');
    await click('评级');
    await fillProfile('评级周期', '2026 Q4');
    await fillProfile('评级依据', '并发测试');
    bridge.current.run.mockImplementationOnce(() => new Promise(res => { resolveRate = res; }));
    await click('保存评级');

    bridge.current.workspace = { id: 'ws-B', revision: 8 };
    await repaint(supplier.id);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    bridge.current.workspace = { id: 'ws-A', revision: 2 };
    await repaint(supplier.id);

    await act(async () => { resolveRate({ revision: 77, result: { id: supplier.id } }); });

    await click('评级');
    await fillProfile('评级周期', '2027 Q1');
    await fillProfile('评级依据', '验证未污染');
    await click('保存评级');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.supplier.rate' }),
      { expectedRevision: 2 },
    );
  });

  it('W4-C P1-9: supplierPerformance excludes reversed receipts from arrived quantity, completion, and receipt counts', () => {
    const sup = state.market.suppliers[0];
    state.fulfillment.purchases = [{
      id: 'po-sup-rev',
      code: 'PO-SUP-REV',
      supplierId: sup.id,
      supplier: sup.name,
      quantity: 100,
      unit: '米',
      due: '2026-10-20',
      state: 'approved',
    } as any];
    state.fulfillment.receipts = [
      { id: 'rc-valid', purchaseId: 'po-sup-rev', date: '2026-10-15', quantity: 40, rejected: 0 } as any,
      { id: 'rc-rev', purchaseId: 'po-sup-rev', date: '2026-10-16', quantity: 60, rejected: 5, reversed: { at: '2026-10-17T00:00:00Z', actor: '采购', reason: '冲回' } } as any,
    ];
    const perf = supplierPerformance(state, sup.id);
    expect(perf.arrived(state.fulfillment.purchases[0])).toBe(40);
    expect(perf.receipts).toBe(1);
    expect(perf.clean).toBe(1);
    expect(perf.completed).toHaveLength(0);
    expect(perf.open).toHaveLength(1);
  });
});
