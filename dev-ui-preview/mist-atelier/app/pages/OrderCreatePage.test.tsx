// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getAllByLabelText, getByLabelText, getByRole, getByText, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { applyMistCommand, createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
const store = vi.hoisted(() => ({ state: null as MistState | null, loading: false, error: '', workspace:{id:'a',ownerId:'sales'} as {id:string;ownerId?:string;revision?:number}, run: vi.fn() }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => store }));
const sessionState = vi.hoisted(() => ({ sensitiveProfit: true }));
vi.mock('../runtime/auth', () => { const useMistSession = () => ({ status: 'authenticated', sessionKey: 's', user: { id: 'sales', displayName: '业务员甲' }, hasPermission: (p?: string) => p === 'sensitive:profit' ? sessionState.sensitiveProfit : true }); return { useMistSession, useOptionalMistSession: useMistSession }; });
import { OrderCreatePage } from './OrderCreatePage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root;
const go = vi.fn();
let sequence = 0;
const context = { id: () => `amount-${++sequence}`, now: '2026-10-13T02:00:00.000Z', actorName: '业务员甲', actorId: 'sales' };
function input(label: string, value: string) {
  const node = getByLabelText(host, new RegExp(`^${label}\\s*\\*?$`)) as HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement;
  if (node instanceof HTMLSelectElement) return choose(node, label, value);
  act(() => { Object.getOwnPropertyDescriptor(node.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype, 'value')!.set!.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true })); });
}
/** 常用选项下拉：有该选项直接选；没有时走「其他（手动填写）」再录入原文。 */
function choose(node: HTMLSelectElement, label: string, value: string) {
  const has = (option: string) => Array.from(node.options).some(item => item.value === option), preset = has(value);
  if (!preset && !has('__custom__')) throw new Error(`${label} 没有选项 ${value}`);
  act(() => { node.value = preset ? value : '__custom__'; node.dispatchEvent(new Event('change', { bubbles: true })); });
  if (!preset) input(`${label}（手动填写）`, value);
}
async function next() { await act(async () => getByRole(host, 'button', { name: '下一步' }).click()); }
async function enterLine(qty: string, price: string) {
  input('季节 / 批次', 'AW28'); await next();
  input('品名', '精确金额条目'); input('款号 / 品号', 'ROUND-01'); input('数量', qty); input('单价 USD', price);
}
function amount(label: string) { return getByText(host, label, { selector: 'dt' }).nextElementSibling?.textContent; }
beforeEach(() => {
  sequence = 0; sessionState.sensitiveProfit = true; store.workspace={id:'a',ownerId:'sales'}; store.state = createMistState(context, 'empty');
  store.state.customers.push({ id: 'customer-a', code: 'C-A', name: '客户甲', country: '', city: '', industry: '', owner: '业务员甲', grade: 'A', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-01-01' });
  store.run.mockReset(); go.mockReset();
  store.run.mockImplementation(async command => {
    const result = applyMistCommand(store.state!, command, context); store.state = result.state;
    return { requestId: 'request-a', revision: 2, result: result.result };
  });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'orders/new', customerId: 'customer-a' }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}><OrderCreatePage /></Nav.Provider></ToastProvider></MistRoot>));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('hands focus into manual order steps without taking focus back while typing',async()=>{
 const purpose=getByRole(host,'combobox',{name:'订单用途'});expect(document.activeElement).toBe(purpose);
 const season=getByLabelText(host,/^季节 \/ 批次/) as HTMLInputElement;season.focus();input('季节 / 批次','AW28');expect(document.activeElement).toBe(season);
 await next();expect(document.activeElement).toBe(getByRole(host,'textbox',{name:/^品名/}));await act(async()=>getByRole(host,'button',{name:'上一步'}).click());expect(document.activeElement).toBe(getByRole(host,'combobox',{name:'订单用途'}));expect(store.run).not.toHaveBeenCalled();
});

it('shows the same half-cent rounded line and total as the server through submission', async () => {
  const typeSelect = getByRole(host, 'combobox', { name: '订单类型' }) as HTMLSelectElement;
  act(() => { typeSelect.value = 'fabric'; typeSelect.dispatchEvent(new Event('change', { bubbles: true })); });
  await enterLine('1.005', '1'); await next(); input('交期', '2099-01-30');input('出运前累计收款（%）','0'); await next();
  expect(amount('订单总金额')).toBe('1.01 USD');
  expect(amount('ROUND-01 · 精确金额条目')).toBe('1.005 米 × 1.00 = 1.01 USD');
  await next(); expect(amount('总金额')).toBe('1.01 USD');
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(store.state!.orders[0].amount).toBe(1.01);
  expect(store.run).toHaveBeenCalledOnce(); expect(go).toHaveBeenCalledWith('orders/detail', store.state!.orders[0].id,{customerId:'customer-a',section:'fabric'});
});

it('rounds each line before accumulating the total in cents', async () => {
  const typeSelect = getByRole(host, 'combobox', { name: '订单类型' }) as HTMLSelectElement;
  act(() => { typeSelect.value = 'fabric'; typeSelect.dispatchEvent(new Event('change', { bubbles: true })); });
  await enterLine('1.005', '1');
  await act(async () => getByRole(host, 'button', { name: '添加条目' }).click());
  const fields = (label: string) => getAllByLabelText(host, new RegExp(`^${label}\\s*\\*?$`)) as HTMLInputElement[];
  for (const [label, value] of [['品名', '第二个条目'], ['款号 / 品号', 'ROUND-02'], ['数量', '1.005'], ['单价 USD', '1']]) {
    const node = fields(label)[1];
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true })); });
  }
  await next(); input('交期', '2099-01-30');input('出运前累计收款（%）','0'); await next();
  expect(amount('订单总金额')).toBe('2.02 USD');
});

it.each([
  ['1.00001', '1', '数量最多支持四位小数'],
  ['1', '1.001', '金额须为最多两位小数的非负数'],
  ['999999999', '999999999999.99', '条目金额超出支持范围'],
])('keeps invalid precision or range editable without a render exception (%s × %s)', async (qty, price, message) => {
  const typeSelect = getByRole(host, 'combobox', { name: '订单类型' }) as HTMLSelectElement;
  act(() => { typeSelect.value = 'fabric'; typeSelect.dispatchEvent(new Event('change', { bubbles: true })); });
  await enterLine(qty, price); await next();
  expect(host.textContent).toContain(message);
  expect((getByLabelText(host, /^数量/) as HTMLInputElement).value).toBe(qty);
  expect(store.run).not.toHaveBeenCalled();
  input('数量', '1.005'); input('单价 USD', '1'); await next();
  expect(getByLabelText(host, /^交期\s*\*?$/)).toBeTruthy();
});
it('preserves entered units and quantities when the business type is changed',async()=>{await enterLine('5','2');await act(async()=>getByRole(host,'button',{name:'上一步'}).click());const select=getByRole(host,'combobox',{name:'订单类型'}) as HTMLSelectElement;act(()=>{select.value='fabric';select.dispatchEvent(new Event('change',{bubbles:true}));});await next();expect((getByLabelText(host,/^单位/) as HTMLInputElement).value).toBe('件');expect((getByLabelText(host,/^数量/) as HTMLInputElement).value).toBe('5');});
it('does not navigate from an old create acknowledgement after switching workspaces',async()=>{await enterLine('1','2');await next();input('交期','2099-01-30');input('出运前累计收款（%）','0');await next();await next();let finish!:(value:unknown)=>void;store.run.mockReturnValue(new Promise(resolve=>finish=resolve));await act(async()=>getByRole(host,'button',{name:'创建订单草稿'}).click());store.workspace={id:'b'};act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'orders/new',customerId:'customer-a'},go,openAI:vi.fn(),theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn()}}><OrderCreatePage/></Nav.Provider></ToastProvider></MistRoot>));await act(async()=>finish({result:{id:'old-order'}}));expect(go).not.toHaveBeenCalled();expect(getByRole(host,'button',{name:'下一步'})).toBeTruthy();expect((getByLabelText(host,/^季节/) as HTMLInputElement).value).toBe('');});

it('creates only a governed draft and preserves uploaded customer contract evidence',async()=>{
  (store as any).uploadFile=vi.fn(async(file:File)=>{const stored={id:'customer-po',name:file.name,mimeType:file.type,size:file.size,storageKey:'workspace/customer-po',createdAt:context.now};store.state!.files.push(stored);return stored;});
  input('PO / 合同号','PO-2026-10');await enterLine('10','10');await next();input('交期','2099-02-01');input('出运前累计收款（%）','0');input('付款条款','T/T 30% 定金，70% 发货前付清');input('定金比例（%）','30');input('贸易术语','FOB');input('指定地点 / 港口','上海');
  await act(async()=>{const picker=host.querySelector<HTMLInputElement>('input[type="file"]')!;Object.defineProperty(picker,'files',{value:[new File(['confirmed purchase order'],'customer-po.pdf',{type:'application/pdf'})],configurable:true});picker.dispatchEvent(new Event('change',{bubbles:true}));});
  await next();await next();await act(async()=>getByRole(host,'button',{name:'创建订单草稿'}).click());
  expect(store.state!.orders[0].governance).toMatchObject({status:'draft',contract:{kind:'external',poNumber:'PO-2026-10',confirmationFileIds:['customer-po'],paymentMethod:'TT',depositPercent:30,paymentNote:'T/T 30% 定金，70% 发货前付清',incoterm:'FOB',deliveryPlace:'上海'}});expect(store.state!.orders[0].state).toBe('订单草稿');
});


it('submits the chosen garment mode and the explicit CMT scope from real controls',async()=>{
  await enterLine('10','20');const mode=getByRole(host,'combobox',{name:'履约模式'}) as HTMLSelectElement;
  expect(mode.value).toBe('');await act(async()=>{mode.value='full_package';mode.dispatchEvent(new Event('change',{bubbles:true}));});
  await act(async()=>getByRole(host,'checkbox',{name:'包装'}).click());
  await next();input('交期','2099-01-30');input('出运前累计收款（%）','0');await next();await next();
  expect(host.textContent).toContain('全包 · CMT 包含：包装');await act(async()=>getByRole(host,'button',{name:'创建订单草稿'}).click());
  expect(store.run.mock.calls[0][0].payload.lines[0]).toMatchObject({fulfillmentMode:'full_package',cmtIncludedItems:['packaging']});
  expect(store.state!.orderLines[0]).toMatchObject({fulfillmentMode:'full_package',cmtIncludedItems:['packaging']});
});

it('selects the receiving garment member by account ID for an internal fabric order',async()=>{
  store.state!.members=[{userId:'garment-owner',name:'成衣负责人',addedBy:'sales',addedByName:'业务员甲',addedAt:context.now},{userId:'fabric-other',name:'面料成员',addedBy:'sales',addedByName:'业务员甲',addedAt:context.now}];
  store.state!.memberGroups=[{userId:'garment-owner',name:'成衣负责人',groups:['garment'],updatedAt:context.now,updatedBy:'sales'},{userId:'fabric-other',name:'面料成员',groups:['fabric'],updatedAt:context.now,updatedBy:'sales'}];
  const select=async(name:string,value:string)=>{const node=getByRole(host,'combobox',{name}) as HTMLSelectElement;await act(async()=>{node.value=value;node.dispatchEvent(new Event('change',{bubbles:true}));});};
  await select('订单类型','fabric');await select('订单用途','internal');await act(async()=>getByRole(host,'checkbox',{name:'供给成衣订单'}).click());
  const receiver=getByRole(host,'combobox',{name:'成衣接收负责人'});expect(receiver.textContent).toContain('成衣负责人');expect(receiver.textContent).toContain('面料成员');
  await select('成衣接收负责人','garment-owner');input('内部用途','成衣用料');await enterLine('100','20');await next();expect(host.textContent).toContain('交接约定');expect(host.textContent).not.toContain('定金比例');input('交期','2099-01-30');await next();await next();
  store.run.mockResolvedValue({result:{orderId:'internal-fabric'}});await act(async()=>getByRole(host,'button',{name:'创建订单草稿'}).click());
  expect(store.run.mock.calls[0][0].payload.governance).toMatchObject({kind:'internal',paymentMethod:'OTHER',depositPercent:0,preShipmentPercent:0,internalSupply:{group:'garment',receiverId:'garment-owner'}});
  expect(store.run.mock.calls[0][0].payload.lines[0]).not.toHaveProperty('fulfillmentMode');
});

it('shows and requires quantity evidence after choosing size basis for an internal garment order',async()=>{
  const kindSelect=getByRole(host,'combobox',{name:'订单用途'}) as HTMLSelectElement;await act(async()=>{kindSelect.value='internal';kindSelect.dispatchEvent(new Event('change',{bubbles:true}));});input('内部用途','衬衫样衣留用');
  await enterLine('10','0');await next();input('交期','2099-02-20');
  await act(async()=>getByRole(host,'combobox',{name:'数量口径'}).click());
  await act(async()=>getByRole(getByRole(document.body,'listbox'),'option',{name:'按尺码'}).click());
  expect(getByRole(host,'textbox',{name:'数量依据'})).toBeTruthy();
  await next();expect(host.textContent).toContain('请填写数量依据');expect(store.run).not.toHaveBeenCalled();
  input('数量依据','M 码 10 件，内部留样计划');await next();await next();
  expect(amount('数量口径')).toBe('按尺码');expect(amount('数量依据')).toBe('M 码 10 件，内部留样计划');
  await act(async()=>getByRole(host,'button',{name:'创建订单草稿'}).click());
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'order.create',payload:expect.objectContaining({governance:expect.objectContaining({kind:'internal',quantityBasis:'size',quantityBasisNote:'M 码 10 件，内部留样计划'})})}));
  expect(store.state!.orders[0].governance?.contract.quantityBasisNote).toBe('M 码 10 件，内部留样计划');
});

it('captures TT cumulative pre-shipment payment in creation and review without default teaching notes',async()=>{
 await enterLine('100','69.8');await next();input('交期','2099-02-20');input('定金比例（%）','30');input('出运前累计收款（%）','100');expect(host.textContent).not.toContain('未填表示尚未配置');expect(host.textContent).not.toContain('可以先保存草稿');await next();await next();expect(amount('出运前累计收款')).toBe('100%');await act(async()=>getByRole(host,'button',{name:'创建订单草稿'}).click());expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'order.create',payload:expect.objectContaining({governance:expect.objectContaining({depositPercent:30,preShipmentPercent:100})})}));
});

it('blocks a frozen customer before entering products and allows choosing another active customer',async()=>{
 const state=store.state!;state.market.relations.push({id:'held-customer',name:'客户甲',customerId:'customer-a',supplierId:'',hold:{reason:'逾期款待财务核对，不应成为创建页教学说明',actor:'主管',at:context.now}} as any);state.customers.push({...state.customers[0],id:'customer-b',name:'客户乙'});act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'orders/new',customerId:'customer-a'},go,openAI:vi.fn(),theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn()}}><OrderCreatePage/></Nav.Provider></ToastProvider></MistRoot>));
 input('季节 / 批次','AW27');expect(host.textContent).toContain('客户往来已冻结');expect(host.textContent).not.toContain('创建页教学说明');expect((getByRole(host,'button',{name:'下一步'}) as HTMLButtonElement).disabled).toBe(true);await next();expect(store.run).not.toHaveBeenCalled();
 const customer=getByRole(host,'combobox',{name:/^客户/}) as HTMLSelectElement;act(()=>{customer.value='customer-b';customer.dispatchEvent(new Event('change',{bubbles:true}));});expect((getByRole(host,'button',{name:'下一步'}) as HTMLButtonElement).disabled).toBe(false);await next();expect(getByLabelText(host,/^品名/)).toBeTruthy();expect(store.run).not.toHaveBeenCalled();
});
it('blocks a newly frozen customer at final review without discarding the draft or sending a create command',async()=>{
 await enterLine('10','42');await next();input('交期','2099-02-28');input('出运前累计收款（%）','0');await next();await next();
 const paint=()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'orders/new',customerId:'customer-a'},go,openAI:vi.fn(),theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn()}}><OrderCreatePage/></Nav.Provider></ToastProvider></MistRoot>);
 store.state!.market.relations.push({id:'held-at-review',name:'客户甲',customerId:'customer-a',supplierId:'',hold:{reason:'暂停新增',actor:'主管',at:context.now}} as any);act(paint);expect((getByRole(host,'button',{name:'创建订单草稿'}) as HTMLButtonElement).disabled).toBe(true);expect(amount('总金额')).toBe('420.00 USD');await act(async()=>getByRole(host,'button',{name:'创建订单草稿'}).click());expect(store.run).not.toHaveBeenCalled();
 store.state!.market.relations=[];act(paint);expect((getByRole(host,'button',{name:'创建订单草稿'}) as HTMLButtonElement).disabled).toBe(false);expect(amount('总金额')).toBe('420.00 USD');expect(store.run).not.toHaveBeenCalled();
});

it('keeps cleared quantity and price blank while editing, and replaces the initial zero', async () => {
  input('季节 / 批次', 'AW28'); await next();
  const quantity = getByLabelText(host, /^数量/) as HTMLInputElement;
  const price = getByLabelText(host, /^单价 USD/) as HTMLInputElement;
  input('数量', ''); input('单价 USD', '');
  expect(quantity.value).toBe(''); expect(price.value).toBe('');
  input('数量', '025'); input('单价 USD', '012.50');
  expect(quantity.value).toBe('25'); expect(price.value).toBe('12.50');
  input('单价 USD', '0.05'); expect(price.value).toBe('0.05');
});

it('requires the T/T pre-shipment percentage before leaving the plan step',async()=>{
 await enterLine('10','10');await next();input('交期','2099-02-28');await next();
 expect(host.textContent).toContain('请填写出运前累计收款比例');
 input('出运前累计收款（%）','0');await next();expect(host.textContent).not.toContain('请填写出运前累计收款比例');
});
it('offers a path to create a customer when no customer can take an order',async()=>{
 store.state={...store.state!,customers:[]};
 act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'orders/new'},go,openAI:vi.fn(),theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn()}}><OrderCreatePage/></Nav.Provider></ToastProvider></MistRoot>));
 expect(host.textContent).toContain('还没有可下单的客户');
 await act(async()=>getByRole(host,'button',{name:'去建立客户'}).click());
 expect(go).toHaveBeenCalledWith('crm');
});

it('allows linking synced real customer confirmation emails, filters out example emails, prioritizes current customer and summarizes in review',async()=>{
 store.state!.email.accounts.push(
  {id:'acct-real',address:'sales@company.com',displayName:'业务邮箱',kind:'personal',ownerId:'sales',memberIds:[],ownerName:'业务员甲',memberNames:[],aliases:[],signature:'',connection:'connected',lastSyncAt:context.now,failedFolders:[],example:false},
  {id:'acct-demo',address:'demo@example.com',displayName:'示例邮箱',kind:'shared',ownerName:'演示',memberNames:[],aliases:[],signature:'',connection:'example',lastSyncAt:null,failedFolders:[],example:true},
 );
 store.state!.email.messages.push(
  {id:'mail-other-newer',accountId:'acct-real',folder:'inbox',threadId:'t1',from:{name:'Other Client',address:'other@other.com'},to:[],cc:[],subject:'Other Newer Mail',body:'',at:'2026-10-13T01:00:00Z',attachments:[],read:true,starred:false,important:false,category:{label:'客户',source:'rule',detail:''},extracted:[],links:[],followUpTaskIds:[],submissions:[],example:false},
  {id:'mail-customer-po',accountId:'acct-real',folder:'inbox',threadId:'t2',from:{name:'Alice Client',address:'alice@client-a.com'},to:[],cc:[],subject:'PO-2026-EMAIL Confirmed',body:'',at:'2026-10-12T08:00:00Z',attachments:[],read:true,starred:false,important:false,category:{label:'客户',source:'rule',detail:''},extracted:[],links:[{kind:'customer',id:'customer-a'}],followUpTaskIds:[],submissions:[],example:false},
  {id:'mail-example-1',accountId:'acct-demo',folder:'inbox',threadId:'t3',from:{name:'Demo',address:'demo@example.com'},to:[],cc:[],subject:'Example Demo Mail',body:'',at:'2026-10-13T02:00:00Z',attachments:[],read:true,starred:false,important:false,category:{label:'示例',source:'rule',detail:''},extracted:[],links:[],followUpTaskIds:[],submissions:[],example:true},
 );
 await enterLine('10','20');await next();
 input('交期','2099-02-01');input('出运前累计收款（%）','0');
 await act(async()=>getByRole(host,'button',{name:'关联已同步确认邮件'}).click());
 const options=[...host.querySelectorAll<HTMLElement>('[data-confirmation-email-option]')].map(node=>node.getAttribute('data-confirmation-email-option'));
 expect(options).toEqual(['mail-customer-po','mail-other-newer']);
 expect(host.textContent).not.toContain('Example Demo Mail');
 expect(host.textContent).toContain('本客户');
 await act(async()=>getByRole(host,'checkbox',{name:'PO-2026-EMAIL Confirmed'}).click());
 expect(host.textContent).toContain('已关联 1 封确认邮件');
 await next();await next();
 expect(host.textContent).toContain('PO-2026-EMAIL Confirmed');
 await act(async()=>getByRole(host,'button',{name:'创建订单草稿'}).click());
 expect(store.state!.orders[0].governance?.contract.confirmationEmailIds).toEqual(['mail-customer-po']);
});

it('captures historical orderDate, per-line due/note and fabric tolerance quick chips', async () => {
  const typeSelect = getByRole(host, 'combobox', { name: '订单类型' }) as HTMLSelectElement;
  act(() => { typeSelect.value = 'fabric'; typeSelect.dispatchEvent(new Event('change', { bubbles: true })); });
  input('季节 / 批次', 'AW26');
  input('下单日期', '2026-07-15');
  await next();

  input('品名', '斜纹面料A'); input('款号 / 品号', 'FAB-A'); input('数量', '500'); input('单价 USD', '4.2');
  input('条目交期', '2026-08-20');
  input('条目备注 / 客户行号', 'PO Line 10 · 发越南');

  await act(async () => getByRole(host, 'button', { name: '添加条目' }).click());
  const byLabel = (label: string) => getAllByLabelText(host, new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\*?$`)) as HTMLInputElement[];
  for (const [label, value] of [
    ['品名', '平纹面料B'],
    ['款号 / 品号', 'FAB-B'],
    ['数量', '300'],
    ['单价 USD', '3.5'],
    ['条目交期', '2026-09-15'],
    ['条目备注 / 客户行号', 'PO Line 20 · 发孟加拉'],
  ]) {
    const node = byLabel(label)[1];
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true })); });
  }

  await next();
  input('交期', '2026-09-30');
  input('出运前累计收款（%）', '0');

  // 外部面料订单提供溢短装快选芯片，点击一键填入且仍可手改
  await act(async () => getByRole(host, 'button', { name: '±3%' }).click());
  expect((getByLabelText(host, '溢装上限 %') as HTMLInputElement).value).toBe('3');
  expect((getByLabelText(host, '短装下限 %') as HTMLInputElement).value).toBe('3');
  await act(async () => getByRole(host, 'button', { name: '±5%' }).click());
  expect((getByLabelText(host, '溢装上限 %') as HTMLInputElement).value).toBe('5');
  expect((getByLabelText(host, '短装下限 %') as HTMLInputElement).value).toBe('5');
  await act(async () => getByRole(host, 'button', { name: '不溢装 0%' }).click());
  expect((getByLabelText(host, '溢装上限 %') as HTMLInputElement).value).toBe('0');
  expect((getByLabelText(host, '短装下限 %') as HTMLInputElement).value).toBe('0');
  input('溢装上限 %', '4');
  expect((getByLabelText(host, '溢装上限 %') as HTMLInputElement).value).toBe('4');

  await next();
  await next();
  expect(amount('下单日期')).toBe('2026-07-15');
  expect(amount('交期')).toBe('2026-08-20 ~ 2026-09-15');
  expect(host.textContent).toContain('PO Line 10 · 发越南');

  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(store.state!.orders[0].orderDate).toBe('2026-07-15');
  expect(store.state!.orders[0].governance?.contract).toMatchObject({ overPercent: 4, shortPercent: 0 });
  expect(store.state!.orderLines[0]).toMatchObject({ due: '2026-08-20', note: 'PO Line 10 · 发越南' });
  expect(store.state!.orderLines[1]).toMatchObject({ due: '2026-09-15', note: 'PO Line 20 · 发孟加拉' });
});

it('hides fabric tolerance quick chips on garment orders', async () => {
  await enterLine('10', '20');
  await next();
  expect(host.querySelector('[aria-label="面料溢短装快选"]')).toBeNull();
});

it('prefills customer default trade and payment terms when initialized with route.customerId', async () => {
  store.state!.customers.push({
    id: 'customer-preset',
    code: 'C-PRE',
    name: '预选客户',
    country: 'Germany',
    city: 'Hamburg',
    industry: 'Apparel',
    owner: '业务员甲',
    grade: 'A',
    currency: 'EUR',
    terms: 'T/T 30% 定金，70% 见提单副本',
    incoterm: 'FOB Shanghai',
    categories: 'Garment',
    creditLimit: 50000,
    since: '2026-01-01',
  });
  act(() =>
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'orders/new', customerId: 'customer-preset' }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>
            <OrderCreatePage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ),
  );
  expect((getByLabelText(host, /^币种/) as HTMLSelectElement).value).toBe('EUR');
  input('季节 / 批次', 'AW28');
  await next();
  input('品名', '精确金额条目');
  input('款号 / 品号', 'ROUND-01');
  input('数量', '10');
  input('单价 EUR', '20');
  await next();
  expect((getByLabelText(host, /^贸易术语/) as HTMLSelectElement).value).toBe('FOB');
  expect((getByLabelText(host, '指定地点 / 港口（手动填写）') as HTMLInputElement).value).toBe('Shanghai');
  expect((getByLabelText(host, /^付款方式/) as HTMLSelectElement).value).toBe('TT');
  expect((getByLabelText(host, /^定金比例/) as HTMLInputElement).value).toBe('30');
  expect((getByLabelText(host, /^付款条款/) as HTMLSelectElement).value).toBe('T/T 30% 定金，70% 见提单副本');
});

it('provides season quick chips and auto-derives earliest line due date on step 3', async () => {
  // 季节快捷芯片点击填入，并展示清晰占位提示
  const seasonGroup = host.querySelector('[aria-label="常用季节快选"]');
  expect(seasonGroup).not.toBeNull();
  const chip = seasonGroup!.querySelector('button') as HTMLButtonElement;
  await act(async () => chip.click());
  const seasonCustomInput = getByLabelText(host, '季节 / 批次（手动填写）') as HTMLInputElement;
  expect(seasonCustomInput.value).toBe(chip.textContent);
  expect(seasonCustomInput.placeholder).toContain('S27');

  // 第 2 步两条明细填不同交期，进入第 3 步自动带入最早交期作为表头交期默认值
  await next();
  input('品名', '针织面料A');
  input('款号 / 品号', 'K-01');
  input('数量', '100');
  input('单价 USD', '5');
  input('条目交期', '2026-10-20');
  await act(async () => getByRole(host, 'button', { name: '添加条目' }).click());
  const byLabel = (label: string) => getAllByLabelText(host, new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\*?$`)) as HTMLInputElement[];
  for (const [label, value] of [['品名', '针织面料B'], ['款号 / 品号', 'K-02'], ['数量', '200'], ['单价 USD', '6'], ['条目交期', '2026-09-12']]) {
    const node = byLabel(label)[1];
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true })); });
  }
  await next();
  expect((getByLabelText(host, /^交期\s*\*?$/) as HTMLInputElement).value).toBe('2026-09-12');
});

it('guards unsaved order edits on exit and releases immediately on successful submit', async () => {
  function GuardedOrderCreate() {
    const nav = usePageNavigationController();
    return (
      <MistRoot>
        <ToastProvider>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <Nav.Provider value={{ route: { view: 'orders/new', customerId: 'customer-a' }, go: (...args) => nav.attempt(() => go(...args)), openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>
              <OrderCreatePage />
            </Nav.Provider>
          </PageNavigationGuardContext.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  act(() => root.render(<GuardedOrderCreate />));

  // 1. 干净态点返回不弹窗直接跳走
  await act(async () => getByRole(host, 'button', { name: '订单管理' }).click());
  expect(queryByRole(document.body, 'dialog')).toBeNull();
  expect(go).toHaveBeenCalledWith('orders', undefined, { customerId: 'customer-a', section: 'garment' });
  go.mockClear();

  // 2. 编辑表单后点返回被拦截 -> 继续编辑留在本页 -> 放弃更改离开才跳转
  input('季节 / 批次', 'AW28');
  await act(async () => getByRole(host, 'button', { name: '订单管理' }).click());
  const dialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  expect(go).not.toHaveBeenCalled();
  await act(async () => getByRole(dialog, 'button', { name: '继续编辑' }).click());
  expect(queryByRole(document.body, 'dialog')).toBeNull();
  expect(go).not.toHaveBeenCalled();

  await act(async () => getByRole(host, 'button', { name: '订单管理' }).click());
  const dialog2 = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => getByRole(dialog2, 'button', { name: '放弃更改离开' }).click());
  expect(go).toHaveBeenCalledWith('orders', undefined, { customerId: 'customer-a', section: 'garment' });
  go.mockClear();

  // 3. 重新挂载并完整提交，提交成功后立即释放不误拦跳转
  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(<GuardedOrderCreate />));
  await enterLine('10', '12');
  await next();
  input('交期', '2099-01-30');
  input('出运前累计收款（%）', '0');
  await next();
  await next();
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(queryByRole(document.body, 'dialog')).toBeNull();
  expect(go).toHaveBeenCalledWith('orders/detail', store.state!.orders[0].id, { customerId: 'customer-a', section: 'garment' });
});

it('W58: sanitizes pasted currency, thousand-separated, and fullwidth numbers in OrderNumberInput without NaN', async () => {
  input('季节 / 批次', 'AW28');
  await next();
  const qty = getByLabelText(host, /^数量\s*\*?$/) as HTMLInputElement;
  const price = getByLabelText(host, /^单价 USD\s*\*?$/) as HTMLInputElement;

  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(qty, '1,500');
    qty.dispatchEvent(new Event('input', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(price, '$12.50');
    price.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(qty.value).toBe('1500');
  expect(price.value).toBe('12.50');
  expect(host.textContent).not.toContain('NaN');

  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(qty, '１，２００');
    qty.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(qty.value).toBe('1200');
  expect(host.textContent).not.toContain('NaN');
});

it('W80-Fix-A B5: locks currency to CNY and disables currency selector when tradeScope is domestic', () => {
  const scopeSelect = getByRole(host, 'combobox', { name: '贸易类型' }) as HTMLSelectElement;
  act(() => {
    scopeSelect.value = 'domestic';
    scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const currencySelect = getByRole(host, 'combobox', { name: '币种' }) as HTMLSelectElement;
  expect(currencySelect.value).toBe('CNY');
  expect(currencySelect.disabled).toBe(true);
  expect(host.textContent).toContain('纯内销固定人民币');
});

it('W83-Fix-B: preserves dirty draft when source label changes during background refresh', () => {
  const s = store.state!;
  s.devs.push({ id: 'dev-1', code: 'DEV-01', name: '样衣甲', style: 'ST-01', customerId: 'customer-a', img: 'coat' } as any);
  s.versions.push({ id: 'ver-1', devId: 'dev-1', label: 'V1', factory: '工厂A', size: 'S/M', sampleColor: '黑', img: 'coat' } as any);
  const paint = () =>
    act(() =>
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'orders/new', customerId: 'customer-a', versionId: 'ver-1' }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>
              <OrderCreatePage />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      ),
    );
  paint();
  input('季节 / 批次', 'SS29');
  expect((getByLabelText(host, '季节 / 批次（手动填写）') as HTMLInputElement).value).toBe('SS29');
  s.versions[0] = { ...s.versions[0], label: 'V1-已修订' } as any;
  store.state = { ...s };
  paint();
  expect((getByLabelText(host, '季节 / 批次（手动填写）') as HTMLInputElement).value).toBe('SS29');
});

it('W83-Fix-B: validates due >= orderDate, garment integer qty, deposit/preShipment 0-100, and tolerance 0-10', async () => {
  input('季节 / 批次', 'AW28');
  input('下单日期', '2026-12-20');
  await next();
  input('品名', '外套');
  input('款号 / 品号', 'JK-01');
  input('数量', '1.5');
  input('单价 USD', '10');
  await next();
  expect(host.textContent).toContain('成衣订单数量须为整数');
  input('数量', '10');
  await next();

  input('交期', '2026-12-19');
  input('出运前累计收款（%）', '0');
  await next();
  expect(host.textContent).toContain('交期不得早于下单日期');
  input('交期', '2026-12-25');

  input('定金比例（%）', '120');
  await next();
  expect(host.textContent).toContain('定金比例须在 0–100 之间');
  input('定金比例（%）', '30');

  input('出运前累计收款（%）', '150');
  await next();
  expect(host.textContent).toContain('出运前累计收款比例须在 0–100 之间');
  input('出运前累计收款（%）', '30');

  input('溢装上限 %', '12');
  await next();
  expect(host.textContent).toContain('溢装上限须在 0–10 之间');
  input('溢装上限 %', '5');

  input('短装下限 %', '-1');
  await next();
  expect(host.textContent).toContain('短装下限须在 0–10 之间');
  input('短装下限 %', '3');

  await next();
  expect(host.textContent).toContain('核对金额');
});

it('W83-Fix-B: clears deliveryPlace on domestic switch, restores customer incoterm on export switch, and shows disabled title reason', async () => {
  store.state!.customers[0] = { ...store.state!.customers[0], incoterm: 'FOB Shanghai', currency: 'USD', terms: 'T/T 30% 定金' };
  const paint = () =>
    act(() =>
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'orders/new', customerId: 'customer-a' }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>
              <OrderCreatePage />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      ),
    );
  paint();
  const scopeSelect = getByRole(host, 'combobox', { name: '贸易类型' }) as HTMLSelectElement;
  act(() => {
    scopeSelect.value = 'domestic';
    scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  input('季节 / 批次', 'AW28');
  await next();
  input('品名', '内销大衣');
  input('款号 / 品号', 'DOM-01');
  input('数量', '10');
  input('单价 CNY', '20');
  await next();
  expect((getByLabelText(host, /^国内交付方式/) as HTMLInputElement).value).toBe('');
  expect((getByLabelText(host, /^交货地点/) as HTMLInputElement).value).toBe('');

  await act(async () => getByRole(host, 'button', { name: '上一步' }).click());
  await act(async () => getByRole(host, 'button', { name: '上一步' }).click());
  const scopeSelect2 = getByRole(host, 'combobox', { name: '贸易类型' }) as HTMLSelectElement;
  act(() => {
    scopeSelect2.value = 'export';
    scopeSelect2.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await next();
  await next();
  expect((getByLabelText(host, /^贸易术语/) as HTMLSelectElement).value).toBe('FOB');
  expect((getByLabelText(host, '指定地点 / 港口（手动填写）') as HTMLInputElement).value).toBe('Shanghai');

  store.state!.market.relations.push({ id: 'held-title', name: '客户甲', customerId: 'customer-a', supplierId: '', hold: { reason: '冻结', actor: '主管', at: context.now } } as any);
  paint();
  const nextBtn = getByRole(host, 'button', { name: '下一步' }) as HTMLButtonElement;
  expect(nextBtn.disabled).toBe(true);
  expect(nextBtn.title).toBe('客户往来已冻结');
});

it('W83-Fix-B: resets tradeScope to export when switching order kind to internal without updater side effects', () => {
  const scopeSelect = getByRole(host, 'combobox', { name: '贸易类型' }) as HTMLSelectElement;
  act(() => {
    scopeSelect.value = 'domestic';
    scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect((getByRole(host, 'combobox', { name: '币种' }) as HTMLSelectElement).value).toBe('CNY');
  const kindSelect = getByRole(host, 'combobox', { name: '订单用途' }) as HTMLSelectElement;
  act(() => {
    kindSelect.value = 'internal';
    kindSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect((getByRole(host, 'combobox', { name: '币种' }) as HTMLSelectElement).disabled).toBe(false);
});

it('W83-Fix-B RT: allows decimal qty for garment 打 unit', async () => {
  input('季节 / 批次', 'AW28');
  await next();
  input('品名', '成衣套装');
  input('款号 / 品号', 'DZ-01');
  choose(getByLabelText(host, /^单位/) as HTMLSelectElement, '单位', '打');
  input('数量', '1.5');
  input('单价 USD', '20');
  await next();
  expect(host.textContent).toContain('交期、合同与负责');
  expect(host.textContent).not.toContain('成衣订单数量须为整数');
});

it('W83-Fix-B RT: domestic -> export preserves manual LC payment terms and clears 送货到厂', async () => {
  store.state!.customers[0] = { ...store.state!.customers[0], incoterm: 'FOB Shanghai', currency: 'USD', terms: 'T/T 30% 定金' };
  const scopeSelect = getByRole(host, 'combobox', { name: '贸易类型' }) as HTMLSelectElement;
  act(() => {
    scopeSelect.value = 'domestic';
    scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  input('季节 / 批次', 'AW28');
  await next();
  input('品名', '内销外套');
  input('款号 / 品号', 'DM-02');
  input('数量', '10');
  input('单价 CNY', '100');
  await next();

  // Fill domestic delivery and manual LC payment method
  choose(getByLabelText(host, /^国内交付方式/) as HTMLSelectElement, '国内交付方式', '送货到厂');
  input('交货地点', '上海仓');
  const paySelect = getByRole(host, 'combobox', { name: '付款方式' }) as HTMLSelectElement;
  act(() => {
    paySelect.value = 'LC';
    paySelect.dispatchEvent(new Event('change', { bubbles: true }));
  });

  // Switch back to export
  await act(async () => getByRole(host, 'button', { name: '上一步' }).click());
  await act(async () => getByRole(host, 'button', { name: '上一步' }).click());
  const scopeSelect2 = getByRole(host, 'combobox', { name: '贸易类型' }) as HTMLSelectElement;
  act(() => {
    scopeSelect2.value = 'export';
    scopeSelect2.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await next();
  await next();
  // Manual LC must be preserved, 送货到厂 cleared and FOB Shanghai restored
  expect((getByRole(host, 'combobox', { name: '付款方式' }) as HTMLSelectElement).value).toBe('LC');
  expect((getByLabelText(host, /^贸易术语/) as HTMLSelectElement).value).toBe('FOB');
  expect((getByLabelText(host, '指定地点 / 港口（手动填写）') as HTMLInputElement).value).toBe('Shanghai');
});

it('W83-Fix-B RT: validates preShipmentPercent >= depositPercent, max 2 decimals, and clears on non-TT switch', async () => {
  await enterLine('10', '20');
  await next();
  input('交期', '2099-01-30');
  input('定金比例（%）', '30');

  // 3 decimals rejected
  input('出运前累计收款（%）', '30.123');
  await next();
  expect(host.textContent).toContain('出运前累计收款比例最多支持 2 位小数');

  // < depositPercent rejected
  input('出运前累计收款（%）', '20');
  await next();
  expect(host.textContent).toContain('出运前累计收款比例不得低于定金比例');

  // Switch to LC -> clears preShipmentPercent so switching back starts clean and never deadlocks
  const paySelect = getByRole(host, 'combobox', { name: '付款方式' }) as HTMLSelectElement;
  act(() => {
    paySelect.value = 'LC';
    paySelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await next();
  expect(host.textContent).toContain('核对金额');

  await act(async () => getByRole(host, 'button', { name: '上一步' }).click());
  act(() => {
    const ps = getByRole(host, 'combobox', { name: '付款方式' }) as HTMLSelectElement;
    ps.value = 'TT';
    ps.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect((getByLabelText(host, /^出运前累计收款（%）/) as HTMLInputElement).value).toBe('');
});

it('W83-Fix-B RT: does not wipe dirty draft when workspace state arrives late', () => {
  const loadedState = store.state!;
  store.state = null;
  const paint = () =>
    act(() =>
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'orders/new', customerId: 'customer-a' }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>
              <OrderCreatePage />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      ),
    );
  paint();
  input('季节 / 批次', 'SS30');
  store.state = loadedState;
  paint();
  expect((getByLabelText(host, '季节 / 批次（手动填写）') as HTMLInputElement).value).toBe('SS30');
});

it('W147: locks expectedRevision on dirty edit (incl. 0), re-syncs when reverted to clean, retains on failure, honours consumedRevisionRef, and omits invalid revision', async () => {
  const paint = (rev?: number) => {
    store.workspace = { id: 'a', ownerId: 'sales', ...(rev === undefined ? {} : { revision: rev }) };
    act(() => root.render(
      <MistRoot><ToastProvider>
        <Nav.Provider value={{ route: { view: 'orders/new', customerId: 'customer-a' }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>
          <OrderCreatePage />
        </Nav.Provider>
      </ToastProvider></MistRoot>,
    ));
  };

  // 1) Clean at rev=0 -> bump to 3 while clean -> stays synced (re-sync on edit locks 3)
  paint(0);
  paint(3);
  input('季节 / 批次', 'S27');
  // 2) Background bump to 7 while dirty -> still locked at 3
  paint(7);
  await next();
  input('品名', '羊毛大衣'); input('款号 / 品号', 'C-01'); input('数量', '10'); input('单价 USD', '100');
  await next();
  input('交期', '2099-01-30'); input('出运前累计收款（%）', '0');
  await next(); await next();
  store.run.mockRejectedValueOnce(new Error('版本冲突'));
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.create' }), { expectedRevision: 3 });

  // Failure retains locked revision 3 on retry
  store.run.mockResolvedValueOnce({ result: { orderId: 'ord-w147-1' } });
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.create' }), { expectedRevision: 3 });

  // 3) Revert-to-clean unlocks revision and re-syncs with live revision (and consumedRevisionRef keeps old revision omitted until strictly greater)
  act(() => root.unmount());
  root = createRoot(host);
  paint(0);
  input('季节 / 批次', 'F27');
  paint(5);
  // Revert season back to '' -> clean again -> re-syncs to 5
  const customSeason = getByLabelText(host, '季节 / 批次（手动填写）') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(customSeason, '');
    customSeason.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const seasonSelect = getByLabelText(host, /^季节 \/ 批次\s*\*?$/) as HTMLSelectElement;
  act(() => {
    seasonSelect.value = '';
    seasonSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // Now edit again -> should lock 5, not 0
  input('季节 / 批次', 'S28');
  paint(9);
  await next();
  input('品名', '风衣'); input('款号 / 品号', 'C-02'); input('数量', '5'); input('单价 USD', '80');
  await next();
  input('交期', '2099-02-28'); input('出运前累计收款（%）', '0');
  await next(); await next();
  store.run.mockResolvedValueOnce({ revision: 6, result: { orderId: 'ord-w147-2' } });
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.create' }), { expectedRevision: 5 });

  // 4) Legacy mock without revision -> single-arg call
  act(() => root.unmount());
  root = createRoot(host);
  paint(undefined);
  await enterLine('2', '50');
  await next();
  input('交期', '2099-03-10'); input('出运前累计收款（%）', '0');
  await next(); await next();
  store.run.mockClear();
  store.run.mockResolvedValueOnce({ result: { orderId: 'ord-w147-legacy' } });
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run.mock.calls[0]).toHaveLength(1);

  // 5) 0 boundary locked on first edit while rev=0, even when background advances to 4
  act(() => root.unmount());
  root = createRoot(host);
  paint(0);
  input('季节 / 批次', 'W29');
  paint(4);
  await next();
  input('品名', '衬衫'); input('款号 / 品号', 'C-03'); input('数量', '3'); input('单价 USD', '40');
  await next();
  input('交期', '2099-04-10'); input('出运前累计收款（%）', '0');
  await next(); await next();
  store.run.mockClear();
  store.run.mockResolvedValueOnce({ revision: 1, result: { orderId: 'ord-w147-zero' } });
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.create' }), { expectedRevision: 0 });
});

it('W147 S2: on a single mounted instance omits expectedRevision while consumed, resumes strictly above consumed, and does not regress when a stale receipt arrives after external bump', async () => {
  const paint = (rev?: number, customerId = 'customer-a') => {
    store.workspace = { id: 'a', ownerId: 'sales', ...(rev === undefined ? {} : { revision: rev }) };
    act(() => root.render(
      <MistRoot><ToastProvider>
        <Nav.Provider value={{ route: { view: 'orders/new', customerId }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>
          <OrderCreatePage />
        </Nav.Provider>
      </ToastProvider></MistRoot>,
    ));
  };

  paint(0);
  await enterLine('2', '50');
  await next();
  input('交期', '2099-05-10'); input('出运前累计收款（%）', '0');
  await next(); await next();

  // 1) Missing receipt.revision + missing orderId keeps same instance mounted and marks consumed=0
  store.run.mockClear();
  store.run.mockResolvedValueOnce({ result: {} });
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.create' }), { expectedRevision: 0 });
  expect(go).not.toHaveBeenCalled();

  // 2) Retry while revision stays 0 (consumed) -> omits expectedRevision (single-arg call)
  store.run.mockResolvedValueOnce({ result: {} });
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(store.run.mock.calls.at(-1)).toHaveLength(1);

  // 3) Strictly greater revision (1 > 0) clears consumedRevisionRef -> locked revision 0 resumes as 2-arg call
  paint(1);
  let resolveSubmit!: (v: unknown) => void;
  store.run.mockImplementationOnce(() => new Promise(res => { resolveSubmit = res; }));
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(store.run.mock.calls.at(-1)).toHaveLength(2);
  expect(store.run.mock.calls.at(-1)![1]).toEqual({ expectedRevision: 0 });

  // 4) In-flight external bump to 12, then stale receipt revision=10 arrives -> must NOT regress below 12
  paint(12);
  await act(async () => { resolveSubmit({ revision: 10, result: {} }); });

  // Reset draft via route change within same scope/instance (keeps ack/consumed refs intact, re-locks live rev)
  store.state!.customers.push({ id: 'customer-b', code: 'C-B', name: '客户乙', country: '', city: '', industry: '', owner: '业务员甲', grade: 'A', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-01-01' });
  paint(12, 'customer-b');
  await enterLine('3', '60');
  await next();
  input('交期', '2099-06-10'); input('出运前累计收款（%）', '0');
  await next(); await next();
  store.run.mockResolvedValueOnce({ revision: 13, result: { orderId: 'ord-w147-no-regress' } });
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.create' }), { expectedRevision: 12 });
  expect(go).toHaveBeenCalledWith('orders/detail', 'ord-w147-no-regress', { customerId: 'customer-b', section: 'garment' });
});

it('W177: hides internalSupply markupPercent and omits it from order.create when lacking sensitive:profit', async () => {
  sessionState.sensitiveProfit = false;
  store.state!.members = [{ userId: 'garment-owner', name: '成衣负责人', addedBy: 'sales', addedByName: '业务员甲', addedAt: context.now }];
  store.state!.memberGroups = [{ userId: 'garment-owner', name: '成衣负责人', groups: ['garment'], updatedAt: context.now, updatedBy: 'sales' }];
  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'orders/new', customerId: 'customer-a' }, go, openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}><OrderCreatePage /></Nav.Provider></ToastProvider></MistRoot>));

  const select = async (name: string, value: string) => {
    const node = getByRole(host, 'combobox', { name }) as HTMLSelectElement;
    await act(async () => { node.value = value; node.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  await select('订单类型', 'fabric');
  await select('订单用途', 'internal');
  await act(async () => getByRole(host, 'checkbox', { name: '供给成衣订单' }).click());

  const markupInput = getByLabelText(host, '内部加成率') as HTMLInputElement;
  expect(markupInput.value).toBe('已隐藏');
  expect(markupInput.disabled).toBe(true);

  await select('成衣接收负责人', 'garment-owner');
  input('内部用途', '成衣用料');
  await enterLine('100', '20');
  await next();
  input('交期', '2099-01-30');
  await next();
  await next();
  store.run.mockResolvedValue({ result: { orderId: 'internal-fabric-w177' } });
  await act(async () => getByRole(host, 'button', { name: '创建订单草稿' }).click());
  const sent = store.run.mock.calls[0][0];
  expect(sent.type).toBe('order.create');
  expect('markupPercent' in sent.payload.governance.internalSupply).toBe(false);
});

it('W3-B: abandoning a new order without route.customerId does not leak the temporarily chosen customerId back to orders list', async () => {
  store.state!.customers.push({
    id: 'customer-temp',
    code: 'C-TMP',
    name: '临时试选客户',
    country: '',
    city: '',
    industry: '',
    owner: '业务员甲',
    grade: 'A',
    currency: 'USD',
    terms: '',
    incoterm: '',
    categories: '',
    creditLimit: 0,
    since: '2026-01-01',
  });
  function UnguardedFromOrdersList() {
    const nav = usePageNavigationController();
    return (
      <MistRoot>
        <ToastProvider>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <Nav.Provider value={{ route: { view: 'orders/new' }, go: (...args) => nav.attempt(() => go(...args)), openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>
              <OrderCreatePage />
            </Nav.Provider>
          </PageNavigationGuardContext.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(<UnguardedFromOrdersList />));

  const customerSelect = getByRole(host, 'combobox', { name: /^客户/ }) as HTMLSelectElement;
  await act(async () => {
    customerSelect.value = 'customer-temp';
    customerSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  go.mockClear();

  await act(async () => getByRole(host, 'button', { name: '订单管理' }).click());
  const dialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await act(async () => getByRole(dialog, 'button', { name: '放弃更改离开' }).click());

  expect(go).toHaveBeenCalledWith('orders', undefined, { customerId: undefined, section: 'garment' });
});
