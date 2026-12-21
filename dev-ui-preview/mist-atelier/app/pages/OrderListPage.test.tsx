import {createMistState as newModuleFixture} from '../../../../server/src/shared/mistWorkspace';
import {internalDeliveryFixture} from '../../../../server/src/mist/__tests__/internalDelivery';
import {applyDataScope} from '../../../../server/src/shared/mistDataScope';
import { createOrderGovernance } from '../../../../server/src/shared/mistOrderGovernance';
// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getAllByRole, getByRole, getByLabelText, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
const store = vi.hoisted(() => ({ state: null as MistState | null, canWrite:true, loading: false, error: '', workspace: { id: 'w', ownerId: 'test-user', revision: 0, state: null as MistState|null }, run: vi.fn(), refresh: vi.fn(), downloadFile: vi.fn(), uploadFile: vi.fn() }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => store, useOptionalMistWorkspace: () => store }));
vi.mock('../runtime/auth', () => { const useMistSession = () => ({ status:'authenticated', sessionKey:'order-test', user:{id:'test-user',displayName:'负责人'}, hasPermission:(scope:string)=>scope.endsWith(':read')||store.canWrite,canAccessView:()=>true }); return { useMistSession, useOptionalMistSession: useMistSession }; });
import { OrderListPage, downloadMistCsv, formatOrderDueLabel } from './OrderListPage';
import { TeamViewScope } from '../runtime/teamView';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { GENERATED_EXPORT_EVENT, type GeneratedExportRequest } from '../runtime/exportRequests';
import { OrderDetailPage } from './OrderDetailPage';
import { OrderCreatePage } from './OrderCreatePage';
import { FinancePage, parseMistReceiptCsv } from './FinancePage';
import { CustomerPage } from './CustomerPage';
import { ProductionPage, productionWindow } from './ProductionPage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root;
const go = vi.fn(), openAI = vi.fn();
const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
function fixture(): MistState {
  const date = today();
  return {
    ...newModuleFixture({actorName:'测试',now:'2026-10-13T00:00:00.000Z',id:()=>crypto.randomUUID()},'empty'),schemaVersion: 1, devs: [], versions: [], drafts: [], fabrics: [], files: [], calendar: [], tasks: [], notifications: [], events: [], allocations: [], payments: [],
    settings: { theme: 'light', density: 'default', reducedMotion: false, notifications: { qc: true, shipping: true, suggestions: true, digest: false }, workspaceName: '公司', profileName: '负责人', profileEmail: 'lead@example.com', locale: 'zh-CN' },
    customers: [{ id: 'customer-a', code: 'C-A', name: '客户甲', country: '中国', city: '上海', industry: '服装', owner: '负责人', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 10000, since: '2023-01-01' }],
    contacts: [{ id: 'contact-a', customerId: 'customer-a', name: '联系人甲', role: '采购', email: 'first@example.com', phone: '12345', tone: 'accent' }],
    orders: [{ id: 'order-a', code: 'SO-A', type: 'garment', customerId: 'customer-a', customer: '客户甲', season: 'AW27', lines: 1, qty: 10, amount: 100, currency: 'USD', due: date, progress: 40, state: '生产中', tone: 'accent', owner: '负责人', img: 'coat', checklist: [{ id: 'check-a', label: '装箱单草稿', done: false, note: '' }], handoffAt: null, createdAt: date, updatedAt: date }],
    orderLines: [{ id: 'line-a', orderId: 'order-a', name: '本单产品', style: 'SKU-A', img: 'coat', qty: 10, unit: '件', price: 10, made: 40, qc: 0 }, { id: 'line-other', orderId: 'other', name: '其他单产品', style: 'SKU-X', img: 'clay', qty: 999, unit: '米', price: 999, made: 0, qc: 0 }],
    productions: [{ id: 'production-a', code: 'P-A', orderId: 'order-a', lineId: 'line-a', order: 'SO-A', name: '本单产品', factory: '工厂甲', qty: 10, due: date, pct: 40, img: 'coat', col: 'sew', startDate: date }],
    receipts: [{ id: 'receipt-a', code: 'R-A', date, payer: '客户甲', amount: 60, remaining: 60, currency: 'USD', ref: 'SO-A', state: 'suggested', suggest: 'invoice-a', confidence: 98 }],
    invoices: [{ id: 'invoice-a', code: 'INV-A', orderId: 'order-a', order: 'SO-A', customer: '客户甲', due: date, amount: 100, open: 100, currency: 'USD' }, { id: 'invoice-eur', code: 'INV-EUR', orderId: 'order-a', order: 'SO-A', customer: '客户甲', due: date, amount: 100, open: 100, currency: 'EUR' }],
  };
}
let element: React.ReactNode, route: { view: string; id?: string; customerId?: string; orderLineId?: string; productionId?: string; section?: string };
function render(page: React.ReactNode, nextRoute = { view: 'orders' } as typeof route) {
  element = page; route = nextRoute;
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route, go, openAI, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn() }}>{element}</Nav.Provider></ToastProvider></MistRoot>));
}
async function click(node: HTMLElement) { await act(async () => node.click()); }
function input(label: string, value: string) {
  const node = getByLabelText(host, new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\*?$`)) as HTMLInputElement | HTMLSelectElement;
  if (node instanceof HTMLSelectElement) return choose(node, label, value);
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true })); });
}
/** 常用选项下拉：有该选项直接选；没有时走「其他（手动填写）」再录入原文。 */
function choose(node: HTMLSelectElement, label: string, value: string) {
  const has = (option: string) => Array.from(node.options).some(item => item.value === option), preset = has(value);
  if (!preset && !has('__custom__')) throw new Error(`${label} 没有选项 ${value}`);
  act(() => { node.value = preset ? value : '__custom__'; node.dispatchEvent(new Event('change', { bubbles: true })); });
  if (!preset) input(`${label}（手动填写）`, value);
}
function select(label: string, value: string) {
  const node = getByLabelText(host, new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\*?$`)) as HTMLSelectElement;
  act(() => { node.value = value; node.dispatchEvent(new Event('change', { bubbles: true })); });
}
function deferred<T>() { let resolve!: (value: T) => void, reject!: (reason: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
beforeEach(() => {
  sessionStorage.clear();
  store.canWrite=true;
  store.state = fixture(); store.workspace={id:'w',ownerId:'test-user',revision:0,state:store.state}; store.loading = false; store.error = ''; store.run.mockReset(); store.refresh.mockReset(); store.downloadFile.mockReset(); go.mockReset();
  store.run.mockResolvedValue({ requestId: 'r1', revision: 2, result: {} });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); localStorage.removeItem('bambook.device.locale'); vi.restoreAllMocks(); vi.useRealTimers(); });

it.each([true,false])('does not present an unread order workspace as an empty business (loading %s)',loading=>{
 store.state=null;store.loading=loading;store.error=loading?'':'读取失败';render(<OrderListPage/>);
 expect(host.textContent).toContain(loading?'正在读取订单资料':'订单资料未读取');expect(host.textContent).not.toContain('暂无在途条目');expect(host.textContent).not.toContain('暂无逾期');expect(queryByRole(host,'table',{name:'订单'})).toBeNull();for(const b of getAllByRole(host,'button',{name:'新建订单',exact:true}))expect((b as HTMLButtonElement).disabled).toBe(true);expect(store.run).not.toHaveBeenCalled();
});
it('does not offer order creation in a real empty list to a read-only role',()=>{
 store.canWrite=false;store.state!.orders=[];render(<OrderListPage/>);expect(host.textContent).toContain('还没有成衣订单');expect(queryByRole(host,'button',{name:'新建订单',exact:true})).toBeNull();expect(store.run).not.toHaveBeenCalled();
});
it.each([true,false])('treats an empty approval filter as no match and clears all list filters (write %s)',async canWrite=>{
 store.canWrite=canWrite;render(<OrderListPage/>);await click(getByRole(host,'button',{name:/^主单审批/}));await click(getByRole(document.body,'menuitemradio',{name:'待审批',exact:true}));expect(host.textContent).toContain('没有匹配的订单');expect(host.textContent).not.toContain('还没有成衣订单');const search=getByRole(host,'textbox',{name:'订单号、客户或季节',exact:true})as HTMLInputElement;act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'NO-MATCH');search.dispatchEvent(new Event('input',{bubbles:true}));});const first=store.state!.orders.find(o=>o.type==='garment')!;await click(getByRole(host,'button',{name:/^状态/}));await click(getByRole(document.body,'menuitemradio',{name:first.state,exact:true}));expect(host.textContent).toContain('没有匹配的订单');expect(host.textContent).not.toContain('还没有成衣订单');await click(getByRole(host,'button',{name:'清除筛选',exact:true}));expect(search.value).toBe('');expect(getByRole(host,'button',{name:/^主单审批\s*全部/})).toBeTruthy();expect(getByRole(host,'button',{name:/^状态\s*全部$/})).toBeTruthy();expect(host.textContent).toContain(first.code);if(!canWrite)expect(queryByRole(host,'button',{name:'新建订单',exact:true})).toBeNull();expect(store.run).not.toHaveBeenCalled();
});

it('finishes internal order stages without a shipment reminder or counting completed goods as in transit',()=>{
  const f=internalDeliveryFixture(),id=f.send();
  f.run({type:'order.internal.receive',payload:{id,accepted:10,rejected:0,expectedRevision:0,evidence:'Counted internally'}},'warehouse');
  store.state=f.state;render(<OrderListPage/>);
  expect(host.textContent).toContain('内部交付完成');expect(host.textContent).not.toContain('待出运');
  expect(host.querySelector('.mist-stat-v')?.textContent).toBe('0单');
});

it('opens the assigned internal receiving task from the registered orders route with its source hidden',()=>{
  const f=internalDeliveryFixture();f.context.members!.push({id:'test-user',name:'负责人',active:true,groups:[]});
  const id=f.send(10,'test-user');store.state=applyDataScope(f.state,{userIds:['test-user'],teamIds:[]},'test-user');
  expect(store.state.orders).toEqual([]);
  render(<OrderListPage/>,{view:'orders',id,section:'internal-deliveries'});
  expect(getByRole(document.body,'dialog',{name:'内部交付'}).textContent).toContain('Jacket');
  expect(getByRole(document.body,'button',{name:'登记点收'})).toBeTruthy();
});

it('renders English labels and filters by the original business status without rewriting records', async () => {
  store.state!.orders[0].state = '履约完成';
  store.state!.orders[0].governance = { ...createOrderGovernance({ now: new Date().toISOString(), actorName: 'Tester', id: () => 'test' }), status: 'approved' };
  const before = structuredClone(store.state);
  localStorage.setItem('bambook.device.locale', '"en-US"');
  render(<OrderListPage />);
  expect(host.textContent).toContain('Fulfilled');
  expect(host.textContent).toContain('客户甲');
  expect(host.textContent).toContain('10 pcs');
  expect(getByRole(host, 'button', { name: /Order approval.*All active/ })).toBeTruthy();
  expect(host.textContent).toContain('1 line item');
  expect(host.textContent).not.toContain('1 line items');
  expect(host.textContent).toContain('1 order');
  expect(host.textContent).not.toContain('1 orders');
  expect(host.textContent).not.toContain('全部有效');
  await click(getByRole(host, 'button', { name: /Status.*All/ }));
  await click(getByRole(host, 'menuitemradio', { name: 'Fulfilled' }));
  expect(host.textContent).toContain('SO-A');
  expect(store.state).toEqual(before);
  expect(store.run).not.toHaveBeenCalled();
});

it('renders English singular/plural counts, fabric stage labels, and line progress notes cleanly', () => {
  const pastDue = '2020-01-01';
  const govApproved = { ...createOrderGovernance({ now: new Date().toISOString(), actorName: 'Tester', id: () => 'test' }), status: 'approved' as const };
  store.state!.orders = [
    { ...store.state!.orders[0], id: 'order-f1', code: 'SO-F-1', type: 'fabric', lines: 1, state: '生产中', governance: govApproved },
  ];
  store.state!.orderLines = [
    { id: 'line-f1', orderId: 'order-f1', name: 'Wool Twill', style: 'FAB-01', img: 'clay', qty: 500, unit: '米', price: 12, made: 100, qc: 0 },
  ];
  store.state!.invoices = [
    { id: 'inv-overdue-1', code: 'INV-OD-1', orderId: 'order-f1', order: 'SO-F-1', customer: '客户甲', due: pastDue, amount: 100, open: 100, currency: 'USD' },
  ];

  localStorage.setItem('bambook.device.locale', '"en-US"');
  render(<OrderListPage />, { view: 'orders', section: 'fabric' });

  const statValues = Array.from(host.querySelectorAll('.mist-stat-v')).map(el => el.textContent);
  expect(statValues).toContain('1order');
  expect(statValues).toContain('0orders');
  expect(statValues).toContain('1item');
  expect(host.textContent).not.toContain('1orders');
  expect(host.textContent).not.toContain('1items');
  expect(host.textContent).toContain('Greige / dyeing');
  expect(host.textContent).not.toContain('坯布 / 染整');
  expect(host.textContent).toContain('1 line item');
  expect(host.textContent).toContain('1 order');

  // Add blocked QC + completed production for Action needed / Ready to ship notes, plus 2nd order & invoice for plural counts
  store.state!.fulfillment.qcTasks.push({
    id: 'qc-biz-1', code: 'QC-1', kind: 'production', state: 'awaiting_business',
    source: { kind: 'orderLine', orderId: 'order-f1', lineId: 'line-f1' },
    reportIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z',
  } as any);
  store.state!.productions.push({
    id: 'prod-f1', code: 'P-F1', orderId: 'order-f1', lineId: 'line-f1', order: 'SO-F-1', name: 'Wool Twill', factory: 'Mill A', qty: 500, due: today(), pct: 100, img: 'clay', col: 'done', startDate: today(),
  });
  store.state!.fulfillment.productionFacts.push({
    productionId: 'prod-f1', completion: { quantity: 500, at: '2026-10-13T00:00:00.000Z', actor: 'Tester' },
  } as any);
  store.state!.orders.push({ ...store.state!.orders[0], id: 'order-f2', code: 'SO-F-2', lines: 2, state: '部分出运' });
  store.state!.invoices.push({ ...store.state!.invoices[0], id: 'inv-overdue-2', code: 'INV-OD-2' });
  store.state = { ...store.state! };
  render(<OrderListPage />, { view: 'orders', section: 'fabric' });
  const pluralStatValues = Array.from(host.querySelectorAll('.mist-stat-v')).map(el => el.textContent);
  expect(pluralStatValues).toContain('2orders');
  expect(pluralStatValues).toContain('2items');
  expect(host.textContent).toContain('Action needed 1');
  expect(host.textContent).toContain('Ready to ship 1');
  expect(host.textContent).not.toContain('待业务动作');
  expect(host.textContent).not.toContain('待出运');
  expect(host.textContent).toContain('1 other order partially shipped');
  expect(host.textContent).toContain('2 line items');
  expect(host.textContent).toContain('2 orders');
});

it('order detail renders only its own lines and does not invent a fallback order', () => {
  render(<OrderDetailPage />, { view: 'orders/detail', id: 'order-a' });
  expect(host.textContent).toContain('本单产品'); expect(host.textContent).not.toContain('其他单产品');
  render(<OrderDetailPage />, { view: 'orders/detail', id: 'missing' }); expect(host.textContent).toContain('没有找到此订单'); expect(host.textContent).not.toContain('SO-A');
});
it('does not classify an unread order detail as a missing order',()=>{
 store.state=null;store.error='读取失败';render(<OrderDetailPage/>,{view:'orders/detail',id:'order-a'});expect(host.textContent).toContain('订单资料未读取');expect(host.textContent).not.toContain('没有找到此订单');expect(host.textContent).not.toContain('订单可能已移除');expect(store.run).not.toHaveBeenCalled();
});
it('sends one same-currency reconciliation, and refreshed shared balances appear without local fake success', async () => {
  const pending = deferred<unknown>(); store.run.mockReturnValue(pending.promise);
  render(<FinancePage />);
  expect(host.textContent).not.toContain('INV-EUR');
  await click(getByRole(host, 'button', { name: '确认核销' }));
  expect(store.run).toHaveBeenCalledTimes(1); expect(store.run).toHaveBeenCalledWith({ type: 'finance.reconcile', payload: { receiptId: 'receipt-a', invoiceId: 'invoice-a' } }, { expectedRevision: 0 });
  expect(host.querySelector('.mist-toast')).toBeNull();
  store.state = { ...store.state!, receipts: store.state!.receipts.map(item => ({ ...item, remaining: 0, state: 'matched' })), invoices: store.state!.invoices.map(item => item.id === 'invoice-a' ? { ...item, open: 40 } : item) };
  await act(async () => pending.resolve({ requestId: 'r1', revision: 2, result: {} })); render(<FinancePage />);
  expect(host.textContent).toContain('已核销');
  await click(getByRole(host, 'tab', { name: /发票/ })); expect(host.textContent).toContain('40.00 USD');
});
it('customer tabs change content, preserve a failed contact edit and pass the customer to new development', async () => {
  render(<CustomerPage />, { view: 'crm', id: 'customer-a' });
  await click(getByRole(host, 'tab', { name: /联系人/ })); expect(queryByRole(host, 'table', { name: '客户订单' })).toBeNull();
  await click(getByRole(host, 'button', { name: /联系人甲/ })); input('姓名', '联系人更新');
  store.run.mockRejectedValueOnce(new Error('联系保存失败')); await click(getByRole(host, 'button', { name: '保存', exact: true } as any));
  expect(host.textContent).toContain('联系保存失败'); expect((getByLabelText(host, /^姓名/) as HTMLInputElement).value).toBe('联系人更新');
  await click(getByRole(host, 'button', { name: '取消', exact: true } as any)); await click(getByRole(host, 'button', { name: '新建开发案' }));
  expect(go).toHaveBeenCalledWith('development/new', undefined, { customerId: 'customer-a' });
});
it('creates an order from explicit independent lines and navigates only after the receipt', async () => {
  const pending = deferred<unknown>(); store.run.mockReturnValue(pending.promise);
  render(<OrderCreatePage />, { view: 'orders/new', customerId: 'customer-a' });
  input('季节 / 批次', 'AW28'); await click(getByRole(host, 'button', { name: '下一步' }));
  input('品名', '新增款式'); input('款号 / 品号', 'SKU-NEW'); input('数量', '12'); input('单价 USD', '8.50');
  await click(getByRole(host, 'button', { name: '下一步' })); input('交期', today()); input('出运前累计收款（%）', '0'); expect((getByLabelText(host, /^负责人/) as HTMLSelectElement).value).toBe('test-user');
  await click(getByRole(host, 'button', { name: '下一步' })); await click(getByRole(host, 'button', { name: '下一步' })); await click(getByRole(host, 'button', { name: '创建订单草稿' }));
  expect(store.run.mock.calls[0][0]).toMatchObject({ type: 'order.create', payload: { customerId: 'customer-a', ownerId: 'test-user', lines: [{ name: '新增款式', style: 'SKU-NEW', qty: 12, price: 8.5, unit: '件' }] } });
  expect(go).not.toHaveBeenCalled(); await act(async () => pending.resolve({ requestId: 'r1', revision: 2, result: { orderId: 'new-order' } }));
  expect(go).toHaveBeenCalledWith('orders/detail', 'new-order',{customerId:'customer-a',section:'garment'});
});
it('production edits persist a typed command and keep the entered value when saving fails', async () => {
  render(<ProductionPage />, { view: 'production-board', productionId: 'production-a' });
  input('生产进度（%）', '75'); store.run.mockRejectedValueOnce(new Error('进度未保存')); await click(getByRole(host, 'button', { name: '保存进度' }));
  expect(store.run.mock.calls[0][0]).toMatchObject({ type: 'production.update', payload: { id: 'production-a', pct: 75 } });
  expect((getByLabelText(host, '生产进度（%）') as HTMLInputElement).value).toBe('75'); expect(host.textContent).toContain('进度未保存');
});
it('dragging a production card waits for persistence and re-renders the acknowledged column', async () => {
  // Shanghai is already Monday while UTC is still Sunday; use the board's local calendar.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-19T05:00:00+08:00'));
  store.state = fixture();
  const pending = deferred<unknown>(); store.run.mockReturnValue(pending.promise);
  render(<ProductionPage />, { view: 'production-board' });
  const card = host.querySelector<HTMLElement>('.mist-kb-card')!, destination = host.querySelector<HTMLElement>('.mist-kb-col')!;
  await act(async () => card.dispatchEvent(new Event('dragstart', { bubbles: true })));
  await act(async () => destination.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true })));
  await act(async () => destination.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true })));
  // ord42：拖动后先确认，确认前不写入。
  expect(store.run).not.toHaveBeenCalled();
  await click(getByRole(document.body, 'button', { name: '确认移动' }));
  expect(store.run).toHaveBeenCalledWith({ type: 'production.move', payload: { id: 'production-a', col: 'cut', note: '' } }, { expectedRevision: 0 });
  expect(destination.querySelector('.mist-kb-card')).toBeNull();
  store.state = { ...store.state!, productions: store.state!.productions.map(item => ({ ...item, col: 'cut' })) };
  await act(async () => pending.resolve({ requestId: 'r2', revision: 2, result: {} })); render(<ProductionPage />, { view: 'production-board' });
  expect(host.querySelector('.mist-kb-col .mist-kb-card')?.textContent).toContain('本单产品');
});
it('imports an actual CSV file only after review, and retains its rows if the command fails', async () => {
  render(<FinancePage />);
  const file = new File(['日期,付款方,金额,币种,附言\n2026-10-13,客户乙,25.50,USD,引用B'], 'receipts.csv', { type: 'text/csv' });
  const picker = getByLabelText(host, '银行流水文件') as HTMLInputElement;
  Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
  await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(store.run).not.toHaveBeenCalled(); expect(getByRole(host, 'dialog').textContent).toContain('客户乙');
  store.run.mockRejectedValueOnce(new Error('导入未提交')); await click(getByRole(host, 'button', { name: '确认导入 1 笔' }));
  expect(store.run).toHaveBeenCalledWith({ type: 'finance.importReceipts', payload: { receipts: [{ date: '2026-10-13', payer: '客户乙', amount: 25.5, currency: 'USD', ref: '引用B' }] } }, { expectedRevision: 0 });
  expect(getByRole(host, 'dialog').textContent).toContain('导入未提交'); expect(getByRole(host, 'dialog').textContent).toContain('客户乙');
});
it('payment vouchers use their own payment command and keep the form after failure', async () => {
  render(<FinancePage />); await click(getByRole(host, 'tab', { name: /付款凭证/ }));
  await click(getAllByRole(host, 'button', { name: '登记付款' })[0]);
  input('收款方', '供应商甲'); input('金额', '88.90'); input('附言', '加工费');
  store.run.mockRejectedValueOnce(new Error('付款记录未保存')); await click(getByRole(host, 'button', { name: '保存付款' }));
  expect(store.run.mock.calls[0][0]).toMatchObject({ type: 'finance.payment.save', payload: { payee: '供应商甲', amount: 88.9, currency: 'USD', ref: '加工费' } });
  expect((getByLabelText(host, /^收款方/) as HTMLInputElement).value).toBe('供应商甲'); expect(host.textContent).toContain('付款记录未保存');
});
it('parses quoted bank CSV values and rejects invalid amounts before creating a command', () => {
  expect(parseMistReceiptCsv('日期,付款方,金额,币种,附言\n2026-10-13,"Client, Ltd","1,250.50",usd,"SO-A"')).toEqual([{ date: '2026-10-13', payer: 'Client, Ltd', amount: 1250.5, currency: 'USD', ref: 'SO-A' }]);
  expect(() => parseMistReceiptCsv('日期,付款方,金额,币种,附言\n2026-10-13,Client,-2,USD,SO-A')).toThrow('第 2 行');
  const range = productionWindow('week', new Date('2026-10-14T12:00:00')); expect(range.start.getDay()).toBe(1); expect((range.end.getTime() - range.start.getTime()) / 86400000).toBe(7);
});
it('opens a fabric list in its incoming family and retains that scope when opening an order',async()=>{store.state!.orders.push({...store.state!.orders[0],id:'fabric-order',code:'SO-FABRIC',type:'fabric'});render(<OrderListPage/>,{view:'orders',section:'fabric',customerId:'customer-a'});expect(getByRole(host,'tab',{name:/面料订单/}).getAttribute('aria-selected')).toBe('true');await click(getByRole(host,'row',{name:/SO-FABRIC/}));expect(go).toHaveBeenCalledWith('orders/detail','fabric-order',{customerId:'customer-a',section:'fabric'});});

it('hides new-order actions for read-only accounts',()=>{store.canWrite=false;render(<OrderListPage/>);expect(queryByRole(host,'button',{name:'新建订单'})).toBeNull();expect(store.run).not.toHaveBeenCalled();});

it('exports safe CSV via downloadMistCsv without mangling negative amounts and includes business date on order export', async () => {
  URL.createObjectURL = vi.fn(() => 'blob:order-csv');
  URL.revokeObjectURL = vi.fn();
  let downloadName = '';
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloadName = this.download;
  });

  const blob = downloadMistCsv(
    '订单/台账:测试*.csv',
    ['项目', '公式', '前导空白公式', '负金额', '千分位负金额', '数值'],
    [['A', '\t=cmd|\'/c calc\'!A0', '  +1+1', '-120.50', '-1,234.56', -88.25]],
    { direct: true },
  );
  expect(downloadName).toBe('订单_台账_测试_.csv');
  const bytes = new Uint8Array(await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  }));
  expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
  const content = new TextDecoder('utf-8').decode(bytes);
  expect(content).toBe(
    `"项目","公式","前导空白公式","负金额","千分位负金额","数值"\r\n"A","'\t=cmd|'/c calc'!A0","'  +1+1","-120.50","-1,234.56","-88.25"`,
  );

  let detail: GeneratedExportRequest | undefined;
  const listener = (event: Event) => {
    event.preventDefault();
    detail = (event as CustomEvent<GeneratedExportRequest>).detail;
  };
  document.addEventListener(GENERATED_EXPORT_EVENT, listener);
  try {
    render(<OrderListPage />);
    await click(getByRole(host, 'button', { name: '导出' }));
    expect(detail?.filename).toMatch(/^订单台账-\d{4}-\d{2}-\d{2}\.csv$/);
  } finally {
    document.removeEventListener(GENERATED_EXPORT_EVENT, listener);
  }
});

it('W67-Fix-C: excludes unconfirmed/rejected/voided invoices from overdue, guards non-date due labels, and orders USD first', () => {
  const govApproved = { ...createOrderGovernance({ now: '2026-10-13T00:00:00.000Z', actorName: 'Tester', id: () => 't' }), status: 'approved' as const };
  store.state!.orders = [
    { ...store.state!.orders[0], id: 'o-eur', code: 'SO-EUR', currency: 'EUR', amount: 500, due: '待确认', state: '生产中', governance: govApproved },
    { ...store.state!.orders[0], id: 'o-usd', code: 'SO-USD', currency: 'USD', amount: 200, due: '2026-12-05', state: '生产中', governance: govApproved },
  ];
  store.state!.orderLines = [
    { id: 'l-eur', orderId: 'o-eur', name: 'A', style: 'S-1', img: 'coat', qty: 10, unit: '件', price: 50, made: 0, qc: 0 },
    { id: 'l-usd', orderId: 'o-usd', name: 'B', style: 'S-2', img: 'coat', qty: 10, unit: '件', price: 20, made: 0, qc: 0 },
  ];
  store.state!.invoices = [
    { id: 'i-ok', code: 'INV-OK', orderId: 'o-usd', order: 'SO-USD', customer: '客户甲', due: '2020-01-01', amount: 100, open: 100, currency: 'USD' },
    { id: 'i-pending', code: 'INV-P', orderId: 'o-usd', order: 'SO-USD', customer: '客户甲', due: '2020-01-01', amount: 100, open: 100, currency: 'USD', financeStatus: 'pending' },
    { id: 'i-rejected', code: 'INV-R', orderId: 'o-usd', order: 'SO-USD', customer: '客户甲', due: '2020-01-01', amount: 100, open: 100, currency: 'USD', financeStatus: 'rejected' },
    { id: 'i-void', code: 'INV-V', orderId: 'o-usd', order: 'SO-USD', customer: '客户甲', due: '2020-01-01', amount: 100, open: 100, currency: 'USD', voidedAt: '2026-01-01T00:00:00.000Z' },
  ];
  localStorage.setItem('bambook.device.locale', '"zh-CN"');
  render(<OrderListPage />, { view: 'orders', section: 'garment' });
  const statValues = Array.from(host.querySelectorAll('.mist-stat-v')).map(el => el.textContent);
  expect(statValues).toContain('200.00USD');
  expect(statValues).toContain('1笔');
  expect(host.textContent).toContain('待确认');
  expect(host.textContent).toContain('12/05');
});

it('W92-S11: formats due date ranges compactly without wrapping and keeps full ISO range in title', async () => {
  expect(formatOrderDueLabel('2026-12-05')).toBe('12/05');
  expect(formatOrderDueLabel('  2026-12-05  ')).toBe('12/05');
  expect(formatOrderDueLabel('2026-10-20 ~ 2026-11-30')).toBe('10/20 ~ 11/30');
  expect(formatOrderDueLabel('2026-12-15 ~ 2027-01-20')).toBe('26/12/15 ~ 27/01/20');
  expect(formatOrderDueLabel('待确认')).toBe('待确认');
  expect(formatOrderDueLabel('')).toBe('');
  expect(formatOrderDueLabel('—')).toBe('—');
  expect(formatOrderDueLabel('2026-10-20 ~ 2026-11-30 ~ 2026-12-31')).toBe('2026-10-20 ~ 2026-11-30 ~ 2026-12-31');
  expect(formatOrderDueLabel('2026-12-05T10:00:00Z')).toBe('2026-12-05T10:00:00Z');
  expect(formatOrderDueLabel('2026-99-99')).toBe('2026-99-99');
  expect(formatOrderDueLabel('2026-13-01 ~ 2026-12-05')).toBe('2026-13-01 ~ 2026-12-05');

  const govApproved = { ...createOrderGovernance({ now: '2026-10-13T00:00:00.000Z', actorName: 'Tester', id: () => 't' }), status: 'approved' as const };
  store.state!.orders = [
    { ...store.state!.orders[0], id: 'o-single', code: 'SO-SINGLE', due: '2026-12-05', state: '生产中', governance: govApproved },
    { ...store.state!.orders[0], id: 'o-same-yr', code: 'SO-SAME-YR', due: '2026-10-20', state: '生产中', governance: govApproved },
    { ...store.state!.orders[0], id: 'o-cross-yr', code: 'SO-CROSS-YR', due: '2026-12-15', state: '生产中', governance: govApproved },
    { ...store.state!.orders[0], id: 'o-tbd', code: 'SO-TBD', due: '待确认', state: '生产中', governance: govApproved },
  ];
  store.state!.orderLines = [
    { id: 'l-single', orderId: 'o-single', name: 'A', style: 'S-1', img: 'coat', qty: 10, unit: '件', price: 10, made: 0, qc: 0, due: '2026-12-05' },
    { id: 'l-sy-1', orderId: 'o-same-yr', name: 'B1', style: 'S-2', img: 'coat', qty: 5, unit: '件', price: 10, made: 0, qc: 0, due: '2026-10-20' },
    { id: 'l-sy-2', orderId: 'o-same-yr', name: 'B2', style: 'S-3', img: 'coat', qty: 5, unit: '件', price: 10, made: 0, qc: 0, due: '2026-11-30' },
    { id: 'l-cy-1', orderId: 'o-cross-yr', name: 'C1', style: 'S-4', img: 'coat', qty: 5, unit: '件', price: 10, made: 0, qc: 0, due: '2026-12-15' },
    { id: 'l-cy-2', orderId: 'o-cross-yr', name: 'C2', style: 'S-5', img: 'coat', qty: 5, unit: '件', price: 10, made: 0, qc: 0, due: '2027-01-20' },
    { id: 'l-tbd', orderId: 'o-tbd', name: 'D', style: 'S-6', img: 'coat', qty: 10, unit: '件', price: 10, made: 0, qc: 0 },
  ];
  localStorage.setItem('bambook.device.locale', '"zh-CN"');
  render(<OrderListPage />, { view: 'orders', section: 'garment' });

  for (const [title, text] of [
    ['2026-12-05', '12/05'],
    ['2026-10-20 ~ 2026-11-30', '10/20 ~ 11/30'],
    ['2026-12-15 ~ 2027-01-20', '26/12/15 ~ 27/01/20'],
    ['待确认', '待确认'],
  ] as const) {
    const el = host.querySelector(`b[title="${title}"]`) as HTMLElement;
    expect(el?.textContent).toBe(text);
    expect(el?.style.display).toBe('block');
    expect(el?.style.whiteSpace).toBe('nowrap');
    expect(el?.style.overflow).toBe('hidden');
    expect(el?.style.textOverflow).toBe('ellipsis');
  }

  try {
    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    render(<OrderListPage />, { view: 'orders', section: 'garment' });
    const tbdEn = host.querySelector('b[title="Awaiting confirmation"]') as HTMLElement;
    expect(tbdEn?.textContent).toBe('Awaiting confirmation');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W96: excludes void/cancelled orders from tab counts while keeping approval filter access, and renders empty-amount dash', async () => {
  const gov = createOrderGovernance({ now: '2026-10-13T00:00:00.000Z', actorName: 'Tester', id: () => 't' });
  store.state!.orders = [
    { ...store.state!.orders[0], id: 'o-shipped', code: 'SO-SHIP', type: 'garment', currency: 'USD', amount: 500, state: '已出运', governance: { ...gov, status: 'approved' as const } },
    { ...store.state!.orders[0], id: 'o-void', code: 'SO-VOID', type: 'garment', currency: 'USD', amount: 100, state: '已作废', governance: { ...gov, status: 'void' as const } },
    { ...store.state!.orders[0], id: 'o-cancel', code: 'SO-CXL', type: 'fabric', currency: 'CNY', amount: 200, state: '已取消', governance: { ...gov, status: 'cancelled' as const } },
  ];
  store.state!.orderLines = [];
  localStorage.setItem('bambook.device.locale', '"zh-CN"');
  render(<OrderListPage />, { view: 'orders', section: 'garment' });

  const garmentTab = getByRole(host, 'tab', { name: /成衣订单/ });
  const fabricTab = getByRole(host, 'tab', { name: /面料订单/ });
  expect(garmentTab.textContent).toContain('1');
  expect(garmentTab.textContent).not.toContain('2');
  expect(fabricTab.textContent).toContain('0');

  const amountCard = Array.from(host.querySelectorAll('.mist-stat')).find(el => el.textContent?.includes('在途金额'))!;
  expect(amountCard.querySelector('.mist-stat-v')?.textContent).toBe('—');
  expect(amountCard.querySelector('.mist-stat-foot')?.textContent).toBe('暂无在途金额');

  // Terminated order remains accessible when filtering by approval status
  await click(getByRole(host, 'button', { name: /^主单审批/ }));
  await click(getByRole(document.body, 'menuitemradio', { name: '已作废', exact: true }));
  const table = getByRole(host, 'table', { name: '订单' });
  expect(table.textContent).toContain('SO-VOID');
  expect(table.textContent).not.toContain('SO-SHIP');
});

it('W104: sorts full order list before pagination so page-2 max amount floats to page 1 row 1 and resets page', async () => {
  const gov = createOrderGovernance({ now: '2026-10-13T00:00:00.000Z', actorName: 'Tester', id: () => 't' });
  store.state!.orders = Array.from({ length: 22 }, (_, i) => ({
    ...store.state!.orders[0],
    id: `ord-${i + 1}`,
    code: i === 21 ? 'SO-MAX-22' : `SO-${String(i + 1).padStart(3, '0')}`,
    type: 'garment' as const,
    currency: 'USD',
    amount: i === 21 ? 999999 : 100 + i,
    qty: i === 21 ? 50000 : 10 + i,
    state: '生产中',
    governance: { ...gov, status: 'approved' as const },
  }));
  store.state!.orderLines = [];
  localStorage.setItem('bambook.device.locale', '"zh-CN"');
  render(<OrderListPage />, { view: 'orders', section: 'garment' });

  const table = () => getByRole(host, 'table', { name: '订单' });
  const rows = () => getAllByRole(table(), 'row').slice(1);
  expect(rows()).toHaveLength(20);
  expect(rows()[0].textContent).not.toContain('SO-MAX-22');

  // 先翻到第 2 页确认 SO-MAX-22 在第 2 页
  await click(getByRole(table(), 'button', { name: '下一页' }));
  expect(table().textContent).toContain('2 / 2');
  expect(table().textContent).toContain('SO-MAX-22');

  // 第 2 页点击「金额」升序再降序：页码重置为 1 / 2 且第 2 页最大金额浮到第 1 页第 1 行
  await click(getByRole(table(), 'columnheader', { name: '金额' }));
  expect(table().textContent).toContain('1 / 2');
  await click(getByRole(table(), 'columnheader', { name: '金额' }));
  expect(getByRole(table(), 'columnheader', { name: '金额' }).getAttribute('aria-sort')).toBe('descending');
  expect(rows()[0].textContent).toContain('SO-MAX-22');
  expect(rows()[0].textContent).toContain('999,999.00');
});

it('W108: clamps internal page state when orders shrink from 3 pages to 2 pages without breaking sort', async () => {
  const gov = createOrderGovernance({ now: '2026-10-13T00:00:00.000Z', actorName: 'Tester', id: () => 't' });
  const baseOrders = Array.from({ length: 41 }, (_, i) => ({
    ...store.state!.orders[0],
    id: `ord-w108-${i + 1}`,
    code: `SO-W108-${String(i + 1).padStart(3, '0')}`,
    type: 'garment' as const,
    currency: 'USD',
    amount: 100 + i,
    qty: 10 + i,
    state: '生产中',
    governance: { ...gov, status: 'approved' as const },
  }));
  store.state = { ...store.state!, orders: baseOrders, orderLines: [] };
  localStorage.setItem('bambook.device.locale', '"zh-CN"');
  render(<OrderListPage />, { view: 'orders', section: 'garment' });

  const table = () => getByRole(host, 'table', { name: '订单' });
  await click(getByRole(table(), 'columnheader', { name: '金额' }));
  await click(getByRole(table(), 'button', { name: '下一页' }));
  await click(getByRole(table(), 'button', { name: '下一页' }));
  expect(table().textContent).toContain('3 / 3');

  // 删除末页记录缩到 2 页：页码回夹至 2 / 2 且保留既有排序状态
  store.state = { ...store.state!, orders: baseOrders.slice(0, 22) };
  render(<OrderListPage />, { view: 'orders', section: 'garment' });
  expect(table().textContent).toContain('2 / 2');
  expect(getByRole(table(), 'columnheader', { name: '金额' }).getAttribute('aria-sort')).toBe('ascending');

  // 恢复 41 条后仍停留在第 2 页，证明 setPage(pages) 已回夹内部状态
  store.state = { ...store.state!, orders: baseOrders };
  render(<OrderListPage />, { view: 'orders', section: 'garment' });
  expect(table().textContent).toContain('2 / 3');
});

it('W108: preserves restored sessionStorage page while workspace state is null/loading', () => {
  const gov = createOrderGovernance({ now: '2026-10-13T00:00:00.000Z', actorName: 'Tester', id: () => 't' });
  const loadedState = {
    ...store.state!,
    orders: Array.from({ length: 41 }, (_, i) => ({
      ...store.state!.orders[0],
      id: `ord-restore-${i + 1}`,
      code: `SO-R-${String(i + 1).padStart(3, '0')}`,
      type: 'garment' as const,
      currency: 'USD',
      amount: 100 + i,
      qty: 10 + i,
      state: '生产中',
      governance: { ...gov, status: 'approved' as const },
    })),
    orderLines: [],
  };
  const storageKey = 'mist.orders.filters.test-user:w';
  sessionStorage.setItem(storageKey, JSON.stringify({ q: '', status: 'all', approvalFilter: 'all', page: 3 }));
  localStorage.setItem('bambook.device.locale', '"zh-CN"');

  store.state = null;
  store.loading = true;
  render(<OrderListPage />, { view: 'orders', section: 'garment' });
  expect(JSON.parse(sessionStorage.getItem(storageKey) || '{}').page).toBe(3);

  store.state = loadedState;
  store.loading = false;
  render(<OrderListPage />, { view: 'orders', section: 'garment' });
  const table = getByRole(host, 'table', { name: '订单' });
  expect(table.textContent).toContain('3 / 3');
  expect(JSON.parse(sessionStorage.getItem(storageKey) || '{}').page).toBe(3);
});

it('W108: never writes previous workspace page into the new workspace sessionStorage on scope switch', () => {
  const gov = createOrderGovernance({ now: '2026-10-13T00:00:00.000Z', actorName: 'Tester', id: () => 't' });
  const orders = Array.from({ length: 41 }, (_, i) => ({
    ...store.state!.orders[0],
    id: `ord-scope-${i + 1}`,
    code: `SO-S-${String(i + 1).padStart(3, '0')}`,
    type: 'garment' as const,
    currency: 'USD',
    amount: 100 + i,
    qty: 10 + i,
    state: '生产中',
    governance: { ...gov, status: 'approved' as const },
  }));
  const w1Key = 'mist.orders.filters.test-user:w1';
  const w2Key = 'mist.orders.filters.test-user:w2';
  sessionStorage.removeItem(w2Key);
  sessionStorage.setItem(w1Key, JSON.stringify({ q: '', status: 'all', approvalFilter: 'all', page: 3 }));
  localStorage.setItem('bambook.device.locale', '"zh-CN"');

  const prevWorkspace = store.workspace;
  store.workspace = { ...prevWorkspace, id: 'w1' };
  store.state = { ...store.state!, orders, orderLines: [] };
  store.loading = false;
  const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
  try {
    render(<OrderListPage />, { view: 'orders', section: 'garment' });
    expect(getByRole(host, 'table', { name: '订单' }).textContent).toContain('3 / 3');

    setItemSpy.mockClear();
    store.workspace = { ...prevWorkspace, id: 'w2' };
    render(<OrderListPage />, { view: 'orders', section: 'garment' });

    expect(getByRole(host, 'table', { name: '订单' }).textContent).toContain('1 / 3');
    expect(setItemSpy).not.toHaveBeenCalledWith(w2Key, expect.anything());
    expect(sessionStorage.getItem(w2Key)).toBeNull();
    expect(JSON.parse(sessionStorage.getItem(w1Key) || '{}').page).toBe(3);
  } finally {
    setItemSpy.mockRestore();
    store.workspace = prevWorkspace;
    sessionStorage.removeItem(w1Key);
    sessionStorage.removeItem(w2Key);
  }
});

it('W120: keeps 8-column min width including chrome <= 940px, uses uiUnit for 个 and empty units, and joins team origins by locale', async () => {
  await ensureEnglishCatalogue();
  const gov = createOrderGovernance({ now: '2026-10-13T00:00:00.000Z', actorName: 'Tester', id: () => 't' });
  const baseOrder = store.state!.orders[0];
  store.state!.orders = [
    { ...baseOrder, id: 'ord-w120-a', code: 'SO-W120-A', type: 'garment', lines: 1, qty: 25, amount: 12500, currency: 'USD', state: '生产中', governance: { ...gov, status: 'approved' as const } },
    { ...baseOrder, id: 'ord-w120-b', code: 'SO-W120-B', type: 'garment', lines: 1, qty: 40, amount: 800, currency: 'USD', state: '生产中', governance: { ...gov, status: 'approved' as const } },
  ];
  store.state!.orderLines = [
    { id: 'line-w120-a', orderId: 'ord-w120-a', name: 'Item A', style: 'SKU-A', img: 'coat', qty: 25, unit: '个', price: 500, made: 0, qc: 0 },
    { id: 'line-w120-b', orderId: 'ord-w120-b', name: 'Item B', style: 'SKU-B', img: 'coat', qty: 40, unit: '', price: 20, made: 0, qc: 0 },
  ];
  store.state!.teamScopes = [
    { teamId: 't1', teamName: 'Alpha', updatedAt: '', updatedById: '', updatedBy: '', history: [], conditions: [], picks: [{ kind: 'order', id: 'ord-w120-a', mode: 'collaborate' }], exclusions: [] },
    { teamId: 't2', teamName: 'Beta', updatedAt: '', updatedById: '', updatedBy: '', history: [], conditions: [], picks: [{ kind: 'order', id: 'ord-w120-a', mode: 'readonly' }], exclusions: [] },
  ] as any;
  const teams = [
    { id: 't1', name: 'Alpha', role: 'member' },
    { id: 't2', name: 'Beta', role: 'member' },
  ] as any;

  try {
    // 1. Check en-US: uiUnit('个') -> 'pcs', empty unit has no dangling space, teams joined with ', ', total min width <= 940px
    act(() => setInterfaceLanguage('en-US'));
    render(
      <TeamViewScope teamId="all" actorId="test-user" teams={teams}>
        <OrderListPage />
      </TeamViewScope>,
      { view: 'orders', section: 'garment' },
    );
    const table = getByRole(host, 'table', { name: 'Orders' });
    const colsVar = table.style.getPropertyValue('--mist-cols');
    const tracks = colsVar.match(/minmax\([^)]+\)|[^\s]+/g) ?? [];
    expect(tracks).toHaveLength(8);
    const trackMinSum = tracks.reduce((sum, track) => {
      const m = /^minmax\(\s*(\d+(?:\.\d+)?)px/.exec(track) ?? /^(\d+(?:\.\d+)?)px$/.exec(track);
      if (!m) throw new Error(`Unexpected track width: ${track}`);
      return sum + Number(m[1]);
    }, 0);
    const gap = 14;
    const padding = 36;
    expect(trackMinSum + (tracks.length - 1) * gap + padding).toBeLessThanOrEqual(940);

    const rowA = getByRole(table, 'row', { name: /SO-W120-A/ });
    expect(rowA.textContent).toContain('25 pcs');
    expect(rowA.textContent).not.toContain('个');
    expect(rowA.querySelector('.mist-team-origin')?.textContent).toBe(' · Alpha, Beta');

    const rowB = getByRole(table, 'row', { name: /SO-W120-B/ });
    const qtyCellB = rowB.querySelector('[data-col="1"] .mist-num');
    expect(qtyCellB?.textContent).toBe('40');

    const activeCardEn = Array.from(host.querySelectorAll('.mist-stat')).find(el => el.textContent?.includes('Active orders'))!;
    expect(activeCardEn.querySelector('.mist-stat-foot')?.textContent).toContain('25 pcs');
    expect(activeCardEn.querySelector('.mist-stat-foot')?.textContent).not.toContain('个');

    // 2. Check zh-CN: rely purely on useInterfaceLanguage() reactive re-render (no manual second render)
    act(() => setInterfaceLanguage('zh-CN'));
    const rowAZh = getByRole(host, 'row', { name: /SO-W120-A/ });
    expect(rowAZh.textContent).toContain('25 个');
    expect(rowAZh.querySelector('.mist-team-origin')?.textContent).toBe(' · Alpha、Beta');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W121: renders unrecorded quantity with mist-muted and guards qty mist-num against overflow with ellipsis and title', async () => {
  await ensureEnglishCatalogue();
  const gov = createOrderGovernance({ now: '2026-10-13T00:00:00.000Z', actorName: 'Tester', id: () => 't' });
  const baseOrder = store.state!.orders[0];
  store.state!.orders = [
    { ...baseOrder, id: 'ord-w121-empty', code: 'SO-W121-EMPTY', type: 'garment', lines: 0, qty: 0, amount: 0, currency: 'USD', state: '生产中', governance: { ...gov, status: 'approved' as const } },
    { ...baseOrder, id: 'ord-w121-multi', code: 'SO-W121-MULTI', type: 'garment', lines: 2, qty: 1700, amount: 9000, currency: 'USD', state: '生产中', governance: { ...gov, status: 'approved' as const } },
  ];
  store.state!.orderLines = [
    { id: 'line-w121-m1', orderId: 'ord-w121-multi', name: 'Jacket', style: 'SKU-M1', img: 'coat', qty: 1200, unit: '件', price: 5, made: 0, qc: 0 },
    { id: 'line-w121-m2', orderId: 'ord-w121-multi', name: 'Lining', style: 'SKU-M2', img: 'clay', qty: 500, unit: '米', price: 6, made: 0, qc: 0 },
  ];
  try {
    act(() => setInterfaceLanguage('zh-CN'));
    render(<OrderListPage />, { view: 'orders', section: 'garment' });

    const table = getByRole(host, 'table', { name: '订单' });
    const emptyRow = getByRole(table, 'row', { name: /SO-W121-EMPTY/ });
    const emptyQtyCell = emptyRow.querySelector('[data-col="1"]')!;
    expect(emptyQtyCell.classList.contains('mist-cell-r')).toBe(true);
    expect(emptyQtyCell.querySelector('.mist-num')).toBeNull();
    expect(emptyQtyCell.querySelector('.mist-muted')?.textContent).toBe('未记录数量');

    const multiRow = getByRole(table, 'row', { name: /SO-W121-MULTI/ });
    const multiQtyCell = multiRow.querySelector('[data-col="1"]')!;
    expect(multiQtyCell.classList.contains('mist-cell-r')).toBe(true);
    const multiQtyNum = multiQtyCell.querySelector('.mist-num') as HTMLElement | null;
    expect(multiQtyNum).not.toBeNull();
    expect(multiQtyNum!.textContent).toBe('1,200 件 · 500 米');
    expect(multiQtyNum!.style.display).toBe('block');
    expect(multiQtyNum!.style.overflow).toBe('hidden');
    expect(multiQtyNum!.style.textOverflow).toBe('ellipsis');
    expect(multiQtyNum!.getAttribute('title')).toBe('1,200 件 · 500 米');

    // Switch to en-US reactively via useInterfaceLanguage()
    act(() => setInterfaceLanguage('en-US'));
    const tableEn = getByRole(host, 'table', { name: 'Orders' });
    const emptyQtyCellEn = getByRole(tableEn, 'row', { name: /SO-W121-EMPTY/ }).querySelector('[data-col="1"]')!;
    expect(emptyQtyCellEn.classList.contains('mist-cell-r')).toBe(true);
    expect(emptyQtyCellEn.querySelector('.mist-num')).toBeNull();
    expect(emptyQtyCellEn.querySelector('.mist-muted')?.textContent).toBe('Qty not recorded');

    const multiQtyNumEn = getByRole(tableEn, 'row', { name: /SO-W121-MULTI/ }).querySelector('[data-col="1"] .mist-num') as HTMLElement | null;
    expect(multiQtyNumEn).not.toBeNull();
    expect(multiQtyNumEn!.textContent).toBe('1,200 pcs · 500 m');
    expect(multiQtyNumEn!.getAttribute('title')).toBe('1,200 pcs · 500 m');
    expect(multiQtyNumEn!.style.display).toBe('block');
    expect(multiQtyNumEn!.style.overflow).toBe('hidden');
    expect(multiQtyNumEn!.style.textOverflow).toBe('ellipsis');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W5-C: resolves MM/DD order due dates using Shanghai business year across UTC year boundary and shows read-only empty description', async () => {
  const { bindBusinessClock } = await import('../runtime/businessClock');
  try {
    // 2026-12-31T17:00:00Z is 2027-01-01 01:00:00 Asia/Shanghai
    bindBusinessClock({ mode: 'fixed', at: '2026-12-31T17:00:00.000Z', timezone: 'Asia/Shanghai' });
    const gov = createOrderGovernance({ now: '2026-12-31T17:00:00.000Z', actorName: 'Tester', id: () => 't' });
    store.state!.orders = [{
      ...store.state!.orders[0],
      id: 'ord-ny', code: 'SO-NY', type: 'garment', due: '01/05', state: '生产中',
      governance: { ...gov, status: 'approved' as const },
    }];
    store.state!.orderLines = [];
    render(<OrderListPage />, { view: 'orders', section: 'garment' });
    const table = getByRole(host, 'table', { name: '订单' });
    // In Shanghai 2027-01-01, due 01/05 resolves to 2027-01-05 (4 days remaining), NOT 2026-01-05 (overdue 361 days)
    expect(table.textContent).not.toContain('逾期');

    // Read-only empty order list displays concise read-only description
    store.canWrite = false;
    store.state!.orders = [];
    render(<OrderListPage />, { view: 'orders', section: 'garment' });
    expect(host.textContent).toContain('当前账号仅只读，暂不能新建订单');
  } finally {
    store.canWrite = true;
    bindBusinessClock(undefined);
  }
});
