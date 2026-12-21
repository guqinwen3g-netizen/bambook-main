// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getAllByRole,getByRole,queryByRole,within} from '@testing-library/dom';
import {MistRoot} from '../../../../../components/mist';
import {createMistState} from '../../../../../server/src/shared/mistWorkspace';
import {Nav} from '../../nav';
import {PlatformReportsPage} from './PlatformReports';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';

const seam=vi.hoisted(()=>({state:null as any,loading:false,error:'',refresh:vi.fn(),exportCsv:vi.fn(),go:vi.fn(),deniedViews:new Set<string>()}));
vi.mock('../../runtime/workspace',()=>{const useMistWorkspace=()=>({...seam,workspace:{id:'read-state'}});return{useMistWorkspace,useOptionalMistWorkspace:useMistWorkspace};});
vi.mock('../../runtime/auth',()=>{const useMistSession=()=>({sessionKey:'finance-session',user:{id:'finance'},hasPermission:()=>true,canAccessView:(v:string)=>!seam.deniedViews.has(v)});return{useMistSession,useOptionalMistSession:useMistSession};});
vi.mock('./ModuleWorkbench',async()=>({...await vi.importActual<typeof import('./ModuleWorkbench')>('./ModuleWorkbench'),downloadModuleCsv:seam.exportCsv}));
vi.mock('./ReportSchedules',()=>({ReportSchedules:()=>null}));
let host:HTMLDivElement,root:Root;
const render=(section:string)=>act(()=>root.render(<MistRoot><Nav.Provider value={{route:{view:'reports',section},go:seam.go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><PlatformReportsPage/></Nav.Provider></MistRoot>));
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;seam.state=null;seam.loading=false;seam.error='读取失败';seam.deniedViews=new Set();seam.exportCsv.mockReset();seam.go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});

it.each(['sales','margin','aging','cash','orders','actual'])('does not turn a failed %s report into an empty-business conclusion or an export',section=>{
 render(section);expect(host.textContent).toContain('报表未读取');expect(host.textContent).not.toContain('当前范围没有订单');expect(host.textContent).not.toContain('没有未收应收');expect(host.textContent).not.toContain('没有符合条件的未完成订单');expect(getAllByRole(host,'button').some(b=>b.textContent==='导出 CSV'||b.textContent==='导出 Excel')).toBe(false);expect(host.querySelector('[role="table"]')).toBeNull();
});
it('shows loading, retries reading, and renders the real empty ledger only after a successful read',async()=>{
 seam.loading=true;seam.error='';render('sales');expect(host.textContent).toContain('正在读取报表');expect((getByRole(host,'button',{name:'刷新',exact:true})as HTMLButtonElement).disabled).toBe(true);
 seam.loading=false;seam.error='断网';render('sales');await act(async()=>getByRole(host,'button',{name:'刷新',exact:true}).click());expect(seam.refresh).toHaveBeenCalledOnce();
 seam.error='';seam.state=createMistState({id:()=>'',now:'2026-11-18T04:00:00Z',actorName:'财务'},'empty');render('sales');expect(host.textContent).toContain('当前范围没有订单');expect(host.textContent).not.toContain('报表未读取');expect(getByRole(host,'table',{name:'客户销售额',exact:true})).toBeTruthy();
});

function completedProductionBeforeDeparture(){
 seam.error='';seam.state=createMistState({id:()=>'',now:'2026-11-18T04:00:00Z',actorName:'财务'},'empty');
 seam.state.orders=[{id:'made',code:'SO-PRODUCTION-COMPLETE',customerId:'c',customer:'模拟客户',type:'garment',qty:12,amount:504,currency:'USD',createdAt:'2026-11-18T04:00:00Z',due:'2026-12-12',progress:100,state:'出运准备中',tone:'warn',governance:{status:'approved'}}];
 seam.state.productions=[{id:'production',orderId:'made',pct:100}];
 seam.state.fulfillment.shipments=[{id:'first',state:'ready',lines:[{orderId:'made',quantity:8}]},{id:'tail',state:'ready',lines:[{orderId:'made',quantity:4}]}];
}
it('names the 100 percent of an unshipped order as production progress',()=>{
 completedProductionBeforeDeparture();const original=structuredClone(seam.state);render('orders');
 const table=getByRole(host,'table',{name:'订单进度',exact:true});expect(getByRole(table,'columnheader',{name:'生产进度',exact:true})).toBeTruthy();expect(table.closest('[data-report-results]')).toBeTruthy();
 const row=getByRole(table,'row',{name:/SO-PRODUCTION-COMPLETE/});expect(row.textContent).toContain('100%');expect(row.textContent).toContain('出运准备中');expect(seam.state).toEqual(original);
});
it('exports production progress with its explicit percent basis and unchanged shipping state',async()=>{
 completedProductionBeforeDeparture();render('orders');await act(async()=>getByRole(host,'button',{name:'导出 CSV',exact:true}).click());
 expect(seam.exportCsv).toHaveBeenCalledWith(expect.stringMatching(/^订单进度-/),['订单','客户','交期','生产进度%','交期状态','逾期天数','当前环节'],[expect.arrayContaining(['SO-PRODUCTION-COMPLETE',100,'出运准备中'])]);
});
it('links aging customers to CRM 360, labels domestic margin rebate as 内销不适用 with 含税估算, and prints',async()=>{
 seam.error='';seam.state=createMistState({id:()=>'',now:'2026-11-18T04:00:00Z',actorName:'财务'},'empty');
 seam.state.customers=[{id:'cust-9',name:'江南服饰'}];
 seam.state.orders=[{id:'ord-dom',code:'SO-DOM-1',customerId:'cust-9',customer:'江南服饰',type:'garment',qty:10,amount:1000,currency:'CNY',tradeScope:'domestic',createdAt:'2026-11-18T04:00:00Z',due:'2026-12-12',progress:50,state:'生产中',tone:'neutral',governance:{status:'approved'}}];
 seam.state.fulfillment.purchases=[{id:'po-dom',code:'PO-DOM',orderId:'ord-dom',state:'approved',quantity:10,price:60,currency:'CNY'}];
 seam.state.fxPeriodRates=[{id:'fx1',currency:'USD',month:'2026-11',rate:'7.2'}];
 seam.state.invoices=[{id:'inv-1',code:'DVI-1',orderId:'ord-dom',customerId:'cust-9',customer:'江南服饰',currency:'CNY',amount:1000,open:500,due:'2026-12-01'}];
 render('aging');
 await act(async()=>getByRole(host,'button',{name:'江南服饰'}).click());
 expect(seam.go).toHaveBeenCalledWith('crm','cust-9',{customerId:'cust-9'});
 const printSpy=vi.spyOn(window,'print').mockImplementation(()=>{});
 await act(async()=>getByRole(host,'button',{name:'打印'}).click());
 expect(printSpy).toHaveBeenCalledOnce();
 printSpy.mockRestore();
 render('margin');
 const marginTable=getByRole(host,'table',{name:'订单毛利（人民币）'});
 expect(marginTable.textContent).toContain('内销不适用');
 expect(marginTable.textContent).toContain('含税估算');
 expect(marginTable.textContent).not.toContain('未申报');
});
it('hides aging shortcut buttons when the session cannot access invoices or payment vouchers',()=>{
 seam.error='';seam.state=createMistState({id:()=>'',now:'2026-11-18T04:00:00Z',actorName:'财务'},'empty');
 seam.deniedViews=new Set(['invoices']);render('aging');
 expect(host.textContent).not.toContain('查看发票');
 expect(host.textContent).toContain('查看到账与核销');
 seam.deniedViews=new Set(['invoices','payment-vouchers']);render('aging');
 expect(host.textContent).not.toContain('查看发票');
 expect(host.textContent).not.toContain('查看到账与核销');
});
it('clears progress filter from empty state button and restores orders table',async()=>{
 completedProductionBeforeDeparture();render('orders');
 const select=getByRole(host,'combobox',{name:'交期状态'}) as HTMLSelectElement;
 act(()=>{select.value='nodue';select.dispatchEvent(new Event('change',{bubbles:true}));});
 expect(host.textContent).toContain('没有符合条件的未完成订单');
 await act(async()=>getByRole(host,'button',{name:'清除筛选'}).click());
 expect(select.value).toBe('');
 expect(host.textContent).toContain('SO-PRODUCTION-COMPLETE');
});

it('W25: refreshes memoized report views cleanly when switching interface language between zh-CN and en-US', async () => {
  seam.error = '';
  seam.state = createMistState({ id: () => '', now: '2026-11-18T04:00:00Z', actorName: '财务' }, 'empty');
  seam.state.orders = [{ id: 'ord-lang', code: 'SO-LANG-1', customerId: 'c-lang', customer: 'Nordic Buyer', type: 'garment', qty: 10, amount: 1000, currency: 'USD', createdAt: '2026-11-18T04:00:00Z', due: '2026-12-12', progress: 50, state: '生产中', tone: 'neutral', governance: { status: 'approved' } }];
  seam.state.fulfillment.purchases = [{ id: 'po-lang', code: 'PO-LANG', orderId: 'ord-lang', state: 'approved', quantity: 10, price: 50, currency: 'CNY' }];
  try {
    setInterfaceLanguage('zh-CN');
    render('margin');
    expect(host.textContent).toContain('报表中心');
    expect(host.textContent).toContain('含异币种采购');
    expect(host.textContent).toContain('CNY 500.00');

    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    expect(host.textContent).not.toContain('报表中心');
    expect(host.textContent).toContain('CNY 500.00');

    await act(async () => {
      setInterfaceLanguage('zh-CN');
    });
    expect(host.textContent).toContain('报表中心');
    expect(host.textContent).toContain('含异币种采购');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W28: renders unallocated settlement banner without nested raw Chinese entries in en-US', async () => {
  seam.error = '';
  seam.state = createMistState({ id: () => '', now: '2026-11-18T04:00:00Z', actorName: 'Finance' }, 'empty');
  seam.state.fxRecords = [
    {
      id: 'fx-unalloc-1',
      code: 'FX-2611-001',
      kind: 'settlement',
      date: '2026-11-10',
      currency: 'USD',
      localCurrency: 'CNY',
      amount: 1000,
      localAmount: 7200,
      rate: 7.2,
      bank: 'BOC',
      actor: 'Finance',
      at: '2026-11-10T04:00:00Z',
      receipts: [],
    },
    {
      id: 'fx-unalloc-2',
      code: 'FX-2611-002',
      kind: 'settlement',
      date: '2026-11-11',
      currency: 'EUR',
      localCurrency: 'CNY',
      amount: 500,
      localAmount: 3900,
      rate: 7.8,
      bank: 'BOC',
      actor: 'Finance',
      at: '2026-11-11T04:00:00Z',
      receipts: [],
    },
  ];
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render('margin');
    const banner = host.querySelector<HTMLElement>('.mist-banner[data-tone="accent"]');
    expect(banner).toBeTruthy();
    expect(banner!.textContent).toContain('EUR 500.00 (1 entries), USD 1,000.00 (1 entries)');
    expect(banner!.textContent).not.toContain('笔');
    expect(banner!.textContent).not.toContain('、');
    expect(banner!.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W81 P0: renders negative margins in both CNY and original-currency modes without throwing', async () => {
  seam.error = '';
  seam.state = createMistState({ id: () => '', now: '2026-11-18T04:00:00Z', actorName: '财务' }, 'empty');
  seam.state.orders = [
    { id: 'neg-1', code: 'SO-NEG-1', customerId: 'c-1', customer: 'Test Customer', type: 'garment', qty: 10, amount: 100, currency: 'USD', createdAt: '2026-11-18T04:00:00Z', due: '2026-12-12', progress: 50, state: '生产中', tone: 'neutral', governance: { status: 'approved' } },
    { id: 'pos-1', code: 'SO-POS-1', customerId: 'c-1', customer: 'Test Customer', type: 'garment', qty: 10, amount: 200, currency: 'USD', createdAt: '2026-11-18T04:00:00Z', due: '2026-12-12', progress: 50, state: '生产中', tone: 'neutral', governance: { status: 'approved' } },
  ];
  seam.state.fulfillment.purchases = [
    { id: 'po-neg', code: 'PO-NEG', orderId: 'neg-1', state: 'approved', quantity: 10, price: 25, currency: 'USD' },
    { id: 'po-pos', code: 'PO-POS', orderId: 'pos-1', state: 'approved', quantity: 10, price: 5, currency: 'USD' },
  ];
  seam.state.fxPeriodRates = [{ id: 'fx-usd', currency: 'USD', month: '2026-11', rate: '7.00' }];

  render('margin');
  expect(host.textContent).toContain('-1,050.00');
  expect(host.textContent).toContain('0.00');

  const basis = getByRole(host, 'combobox', { name: '折算口径' }) as HTMLSelectElement;
  await act(async () => {
    basis.value = 'none';
    basis.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(host.textContent).toContain('-150.00');
  expect(host.textContent).toContain('0.00');
});

it('W84 P3 #6: hides zero-order currency KPI cards in original-currency margin mode and shows clean empty KPI when all orders are foreign or nocost', () => {
  seam.error = '';
  seam.state = createMistState({ id: () => '', now: '2026-11-18T04:00:00Z', actorName: '财务' }, 'empty');
  seam.state.orders = [
    { id: 'for-1', code: 'SO-FOR-1', customerId: 'c-1', customer: 'Test Customer', type: 'garment', qty: 10, amount: 1000, currency: 'USD', createdAt: '2026-11-18T04:00:00Z', due: '2026-12-12', progress: 50, state: '生产中', tone: 'neutral', governance: { status: 'approved' } },
  ];
  seam.state.fulfillment.purchases = [
    { id: 'po-for', code: 'PO-FOR', orderId: 'for-1', state: 'approved', quantity: 10, price: 50, currency: 'CNY' },
  ];
  render('margin');
  const stats = host.querySelector('.mist-stats')!;
  expect(stats.textContent).not.toContain('0.00（—）');
  expect(stats.textContent).not.toContain('USD 毛利 · 0 单');
  expect(stats.textContent).toContain('毛利');
  expect(stats.textContent).toContain('—');
  expect(stats.textContent).toContain('暂无可算订单');

  // Mixed currencies: keep only currencies with calculable orders (orders > 0).
  seam.state = {
    ...seam.state,
    orders: [
      ...seam.state.orders,
      { id: 'ok-cny', code: 'SO-CNY-1', customerId: 'c-2', customer: 'Domestic Buyer', type: 'garment', qty: 10, amount: 1000, currency: 'CNY', tradeScope: 'domestic', createdAt: '2026-11-18T04:00:00Z', due: '2026-12-12', progress: 50, state: '生产中', tone: 'neutral', governance: { status: 'approved' } },
    ],
    fulfillment: {
      ...seam.state.fulfillment,
      purchases: [
        ...seam.state.fulfillment.purchases,
        { id: 'po-cny', code: 'PO-CNY', orderId: 'ok-cny', state: 'approved', quantity: 10, price: 60, currency: 'CNY' },
      ],
    },
  };
  render('margin');
  const mixedStats = host.querySelector('.mist-stats')!;
  expect(mixedStats.textContent).toContain('CNY 毛利 · 1 单');
  expect(mixedStats.querySelector('.mist-stat-v')?.textContent).toBe('400.00');
  expect(mixedStats.querySelector('.mist-stat-foot')?.textContent).toContain('毛利率 40.0%');
  expect(mixedStats.textContent).not.toContain('USD 毛利 · 0 单');
  expect(mixedStats.textContent).not.toContain('毛利率 —');
});

it('W92-S10: renders FailureNotice instead of crashing when monthlyFinanceSummary throws DATA_INVALID and disables cash export', () => {
  seam.error = '';
  seam.state = createMistState({ id: () => '', now: '2026-11-18T04:00:00Z', actorName: '财务' }, 'empty');
  seam.state.receipts = [{ id: 'r-bad', date: '2026-10-01', currency: 'USD', amount: Number.NaN }];
  expect(() => render('cash')).not.toThrow();
  expect(host.textContent).toContain('资金月报计算失败');
  expect(host.textContent).toContain('财务报表金额无效');
  expect(host.textContent).not.toContain('当前范围没有资金记录');
  expect((getByRole(host, 'button', { name: '导出 CSV', exact: true }) as HTMLButtonElement).disabled).toBe(true);

  // Empty Error.message still falls back to '资金月报计算失败' instead of hiding FailureNotice
  seam.state = {
    ...seam.state,
    receipts: [{ id: 'r-empty-err', get date() { throw new Error(''); }, currency: 'USD', amount: 10 }],
  };
  expect(() => render('cash')).not.toThrow();
  expect(host.textContent).toContain('资金月报计算失败');
  expect(host.textContent).not.toContain('当前范围没有资金记录');
});

it('W105: paginates PlatformReports tables at 20 rows, sorts full dataset before slicing, resets 3->1/2 on filter 42->22, and clamps 22->20->21 to 1/2', async () => {
  seam.error = '';
  const makeOrder = (i: number, currency: string, amount: number, customerPrefix: string) => ({
    id: `ord-p-${currency}-${customerPrefix}-${i}`,
    code: `SO-${currency}-${String(i).padStart(3, '0')}`,
    customerId: `c-${currency}-${customerPrefix}-${i}`,
    customer: `${customerPrefix}-${String(i).padStart(3, '0')}`,
    type: 'garment' as const,
    qty: 10,
    amount,
    currency,
    createdAt: '2026-11-18T04:00:00Z',
    due: '2026-12-12',
    progress: 50,
    state: '生产中',
    tone: 'neutral',
    governance: { status: 'approved' as const },
  });
  const base = createMistState({ id: () => '', now: '2026-11-18T04:00:00Z', actorName: '财务' }, 'empty');
  // 20 EUR + 22 USD = 42 rows; default sort is currency asc ('EUR' < 'USD'), then amount desc.
  // Put extreme value (999999) on USD-Cust-022 so it sits strictly on page 2/3 (after 20 EUR rows) initially!
  const usdOrders = Array.from({ length: 22 }, (_, i) => makeOrder(i + 1, 'USD', i === 21 ? 999999 : 1000 - i, 'USD-Cust'));
  const eurOrders = Array.from({ length: 20 }, (_, i) => makeOrder(i + 1, 'EUR', 500 - i, 'EUR-Cust'));
  seam.state = {
    ...base,
    orders: [...usdOrders, ...eurOrders],
    invoices: [
      ...Array.from({ length: 22 }, (_, i) => ({ id: `inv-ag-${i + 1}`, code: `INV-AG-${i + 1}`, orderId: `ord-p-USD-USD-Cust-${i + 1}`, customerId: `c-ag-${i + 1}`, customer: `账龄客户-${String(i + 1).padStart(3, '0')}`, currency: 'USD', amount: i === 21 ? 99999 : 100 + i, open: i === 21 ? 99999 : 100 + i, due: '2026-12-01' })),
    ],
    fulfillment: {
      ...base.fulfillment,
      purchases: usdOrders.map((o, i) => ({ id: `po-m-${i + 1}`, code: `PO-M-${i + 1}`, orderId: o.id, state: 'approved', quantity: 1, price: i === 21 ? 10 : 500, currency: 'USD' })),
    },
    fxPeriodRates: [{ id: 'fx-usd-11', currency: 'USD', month: '2026-11', rate: '7.00' }],
  };
  render('sales');

  const table = () => getByRole(host, 'table', { name: '客户销售额', exact: true });
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 3');
  // Pre-sort check: confirm extreme USD-Cust-022 row is NOT on page 1 by default
  expect(table().textContent).not.toContain('USD-Cust-022');

  // Sort by 订单金额 desc -> USD 999999 from page 2/3 must float to top of page 1
  const amountHeader = getByRole(table(), 'columnheader', { name: '订单金额' });
  await act(async () => amountHeader.click()); // asc
  await act(async () => amountHeader.click()); // desc
  expect(getAllByRole(table(), 'row')[1].textContent).toContain('USD-Cust-022');
  expect(getAllByRole(table(), 'row')[1].textContent).toContain('999,999.00');

  // Cross-tab sort bleed check: switch sales -> aging while sort is active -> aging must NOT inherit sales sort (no crash, aria-sort none on all headers, default order)
  render('aging');
  const agingTable = () => getByRole(host, 'table', { name: '应收账龄', exact: true });
  expect(getAllByRole(agingTable(), 'columnheader').every(h => !h.hasAttribute('aria-sort') || h.getAttribute('aria-sort') === 'none')).toBe(true);
  expect(getAllByRole(agingTable(), 'row').slice(1)).toHaveLength(20);
  expect(agingTable().textContent).toContain('1 / 2');

  // Margin mode switch check: sort CNY margin by 收入 desc, then switch to 原币 (none) -> sort clears cleanly
  render('margin');
  const cnyTable = () => getByRole(host, 'table', { name: '订单毛利（人民币）', exact: true });
  const cnyRevHeader = getByRole(cnyTable(), 'columnheader', { name: '收入' });
  await act(async () => cnyRevHeader.click()); // asc
  await act(async () => cnyRevHeader.click()); // desc
  expect(getAllByRole(cnyTable(), 'row')[1].textContent).toContain('SO-USD-022');
  const fxBasis = getByRole(host, 'combobox', { name: '折算口径' }) as HTMLSelectElement;
  await act(async () => {
    fxBasis.value = 'none';
    fxBasis.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const origTable = () => getByRole(host, 'table', { name: '订单毛利', exact: true });
  expect(getAllByRole(origTable(), 'columnheader').every(h => !h.hasAttribute('aria-sort') || h.getAttribute('aria-sort') === 'none')).toBe(true);
  expect(getAllByRole(origTable(), 'row').slice(1)).toHaveLength(20);
  expect(origTable().textContent).toContain('1 / 3');

  // Return to sales for pagination reset/clamp checks
  render('sales');

  // Navigate to page 3/3 (2 remaining rows)
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(2);
  expect(table().textContent).toContain('3 / 3');

  // Filter currency to USD (42 -> 22): must reset to 1/2 instead of clamping to 2/2
  const currencySel = getByRole(host, 'combobox', { name: '币种' }) as HTMLSelectElement;
  await act(async () => {
    currencySel.value = 'USD';
    currencySel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');

  // Without changing filter: go to 2/2, shrink 22 -> 20 (clamps to 1, hides pagination), grow back to 21 (stays on 1/2)
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(table().textContent).toContain('2 / 2');
  seam.state = { ...base, orders: [...usdOrders.slice(0, 20), ...eurOrders] };
  render('sales');
  expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
  seam.state = { ...base, orders: [...usdOrders.slice(0, 21), ...eurOrders] };
  render('sales');
  expect(getAllByRole(table(), 'row').slice(1)).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');

  // Verify CSV export still exports all 21 filtered USD orders (not just 20 on page 1)
  await act(async () => getByRole(host, 'button', { name: '导出 CSV', exact: true }).click());
  expect(seam.exportCsv).toHaveBeenCalledTimes(1);
  expect(seam.exportCsv.mock.calls[0][2]).toHaveLength(21);

  // Also verify 订单进度 tab paginates at 20 rows and sorts full dataset (extreme 99% sits on page 2 initially)
  const progOrders = Array.from({ length: 22 }, (_, i) => ({
    ...makeOrder(i + 1, 'USD', 100, 'P-Cust'),
    due: '2026-12-20',
    progress: i === 21 ? 99 : i,
  }));
  seam.state = { ...base, orders: progOrders };
  render('orders');
  const progTable = () => getByRole(host, 'table', { name: '订单进度', exact: true });
  expect(getAllByRole(progTable(), 'row').slice(1)).toHaveLength(20);
  expect(progTable().textContent).toContain('1 / 2');
  expect(progTable().textContent).not.toContain('99%');
  const progHeader = getByRole(progTable(), 'columnheader', { name: '生产进度' });
  await act(async () => progHeader.click());
  await act(async () => progHeader.click());
  expect(within(getAllByRole(progTable(), 'row')[1]).getByText('99%')).toBeTruthy();
});

it('W118: uses wide MistPage, keeps all 5 report tables <= 940px minWidth without dropping data, and compacts en-US headers with full title tooltips', async () => {
  const parseMinTracks = (table: HTMLElement) => {
    const colsVar = table.style.getPropertyValue('--mist-cols');
    const tokens = colsVar.match(/minmax\([^)]+\)|[^\s]+/g) || [];
    const mins = tokens.map(tok => {
      const mm = tok.match(/^minmax\(\s*(\d+(?:\.\d+)?)px\s*,/);
      if (mm) return Number(mm[1]);
      const px = tok.match(/^(\d+(?:\.\d+)?)px$/);
      if (px) return Number(px[1]);
      return 96;
    });
    return { count: mins.length, sum: mins.reduce((a, b) => a + b, 0) + Math.max(0, mins.length - 1) * 14 + 36 };
  };
  const checkFits940 = (tableName: string) => {
    const table = getByRole(host, 'table', { name: tableName, exact: true });
    const scrollWrap = table.closest('.mist-table-scroll') as HTMLElement | null;
    expect(scrollWrap).toBeTruthy();
    const minWidth = Number.parseFloat(scrollWrap!.style.getPropertyValue('--mist-table-min'));
    expect(minWidth).toBeGreaterThan(0);
    expect(minWidth).toBeLessThanOrEqual(940);
    const { sum } = parseMinTracks(table);
    expect(sum).toBeLessThanOrEqual(minWidth);
    return table;
  };

  seam.error = '';
  const base = createMistState({ id: () => '', now: '2026-11-18T04:00:00Z', actorName: '财务' }, 'empty');
  seam.state = {
    ...base,
    customers: [{ id: 'c-w118', name: 'Nordic Co' }],
    orders: [
      { id: 'o-w118', code: 'SO-W118-01', customerId: 'c-w118', customer: 'Nordic Co', type: 'garment', qty: 10, amount: 12000, currency: 'USD', createdAt: '2026-11-10T04:00:00Z', due: '2026-12-20', progress: 40, state: '生产中', tone: 'neutral', governance: { status: 'approved' } },
      { id: 'o-w118-norate', code: 'SO-W118-EUR', customerId: 'c-w118', customer: 'Nordic Co', type: 'garment', qty: 5, amount: 5000, currency: 'EUR', createdAt: '2026-11-10T04:00:00Z', due: '2026-12-20', progress: 40, state: '生产中', tone: 'neutral', governance: { status: 'approved' } },
    ],
    invoices: [
      { id: 'inv-w118', code: 'INV-W118', orderId: 'o-w118', customerId: 'c-w118', customer: 'Nordic Co', currency: 'USD', amount: 12000, open: 2000, due: '2026-12-01' },
      { id: 'inv-w118-d30', code: 'INV-W118-D30', orderId: 'o-w118', customerId: 'c-w118', customer: 'Nordic Co', currency: 'USD', amount: 1000, open: 1000, due: '2026-11-01' },
      { id: 'inv-w118-unk', code: 'INV-W118-UNK', orderId: 'o-w118', customerId: 'c-w118', customer: 'Nordic Co', currency: 'USD', amount: 500, open: 500, due: '' },
    ],
    allocations: [{ id: 'al-1', receiptId: 'r-1', invoiceId: 'inv-w118', amount: 9000, currency: 'USD' }],
    fulfillment: {
      ...base.fulfillment,
      purchases: [{ id: 'po-w118', code: 'PO-W118', orderId: 'o-w118', state: 'approved', quantity: 10, price: 800, currency: 'USD' }],
    },
    payables: {
      ...base.payables,
      bills: [{ id: 'ap-w118', code: 'AP-W118', supplierId: 's-1', supplier: 'Mill', currency: 'USD', state: 'open', amount: 3000, lines: [{ purchaseId: 'po-w118', amount: 3000 }], terms: [], fileIds: [] }],
    },
    fxPeriodRates: [{ id: 'fx-usd-11', currency: 'USD', month: '2026-11', rate: '7.20' }],
    receipts: [{ id: 'r-cash-1', code: 'BR-1', date: '2026-11-05', payer: 'Nordic Co', amount: 9000, remaining: 0, currency: 'USD', ref: 'TT', state: 'matched' }],
    payments: [{ id: 'p-cash-1', code: 'BP-1', date: '2026-11-06', payee: 'Mill', amount: 3000, currency: 'USD', category: 'purchase' }],
    fxRecords: [{ id: 'fxr-1', kind: 'settlement', date: '2026-11-07', currency: 'USD', amount: 2000, localCurrency: 'CNY', localAmount: 14400, rate: 7.2, reversed: false }],
  } as any;

  try {
    setInterfaceLanguage('zh-CN');
    render('sales');
    expect(host.querySelector('.mist-page')?.getAttribute('data-width')).toBe('wide');

    // 1. Customer sales
    const salesTable = checkFits940('客户销售额');
    expect(salesTable.textContent).toContain('Nordic Co');
    expect(salesTable.textContent).toContain('USD');
    expect(salesTable.textContent).toContain('12,000.00');
    expect(salesTable.textContent).toContain('9,000.00');
    expect(salesTable.textContent).toContain('1,000.00'); // non-cash adjustment
    expect(salesTable.textContent).toContain('2,000.00');

    // 2. Order margin (CNY) - includes fx label & missing rate row
    render('margin');
    const cnyTable = checkFits940('订单毛利（人民币）');
    expect(cnyTable.textContent).toContain('SO-W118-01');
    expect(cnyTable.textContent).toContain('Nordic Co');
    expect(cnyTable.textContent).toContain('86,400.00');
    expect(cnyTable.textContent).toContain('USD 12,000.00');
    expect(cnyTable.textContent).toContain('@7.20');
    expect(cnyTable.textContent).toContain('缺 EUR 汇率');
    expect(cnyTable.textContent).toContain('57,600.00');
    expect(cnyTable.textContent).toContain('28,800.00');
    expect(cnyTable.textContent).toContain('33.3%');

    // 3. Order margin (original currency)
    const fxBasis = getByRole(host, 'combobox', { name: '折算口径' }) as HTMLSelectElement;
    await act(async () => {
      fxBasis.value = 'none';
      fxBasis.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const origTable = checkFits940('订单毛利');
    expect(origTable.textContent).toContain('SO-W118-01');
    expect(origTable.textContent).toContain('Nordic Co');
    expect(origTable.textContent).toContain('USD');
    expect(origTable.textContent).toContain('12,000.00');
    expect(origTable.textContent).toContain('8,000.00');
    expect(origTable.textContent).toContain('4,000.00');
    expect(origTable.textContent).toContain('33.3%');
    expect(origTable.textContent).toContain('3,000.00');

    // 4. Monthly cash report
    render('cash');
    const cashTable = checkFits940('资金月报');
    expect(cashTable.textContent).toContain('2026-11');
    expect(cashTable.textContent).toContain('USD');
    expect(cashTable.textContent).toContain('9,000.00');
    expect(cashTable.textContent).toContain('3,000.00');
    expect(cashTable.textContent).toContain('6,000.00');
    expect(cashTable.textContent).toContain('结汇转入/出');
    expect(cashTable.querySelector('[title="结汇转入"]')?.textContent).toContain('14,400.00');
    expect(cashTable.querySelector('[title="结汇转出"]')?.textContent).toContain('2,000.00');

    // 5. Receivable aging
    render('aging');
    const agingTable = checkFits940('应收账龄');
    expect(agingTable.textContent).toContain('Nordic Co');
    expect(agingTable.textContent).toContain('USD');
    expect(agingTable.textContent).toContain('2,000.00');
    expect(agingTable.textContent).toContain('1,000.00');
    expect(agingTable.textContent).toContain('500.00');
    expect(agingTable.textContent).toContain('3,500.00');

    // Verify en-US compact headers preserve full reviewed translations in title tooltips
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    const agingTableEn = getByRole(host, 'table', { name: 'Accounts Receivable Aging', exact: true });
    expect(agingTableEn.querySelector('[title="Overdue 1–30 days"]')?.textContent).toBe('1–30d');
    expect(agingTableEn.querySelector('[title="Terms to verify"]')?.textContent).toBe('No terms');
    expect(agingTableEn.querySelector('[title="Total Uncollected"]')?.textContent).toBe('Total');

    render('cash');
    const cashTableEn = getByRole(host, 'table', { name: 'Monthly cash report', exact: true });
    expect(cashTableEn.querySelector('[title="FX settlement in / FX settlement out"]')?.textContent).toBe('FX in / out');
    expect(cashTableEn.querySelector('[title="FX settlement in"]')?.textContent).toBe('In 14,400.00');
    expect(cashTableEn.querySelector('[title="FX settlement out"]')?.textContent).toBe('Out 2,000.00');

    render('sales');
    const salesTableEn = getByRole(host, 'table', { name: 'Customer sales', exact: true });
    expect(salesTableEn.querySelector('[title="Number of orders"]')?.textContent).toBe('Orders');
    expect(salesTableEn.querySelector('[title="Non-cash adjustments"]')?.textContent).toBe('Non-cash adj.');

    render('margin');
    const origTableEn = getByRole(host, 'table', { name: 'Order gross profit', exact: true });
    expect(origTableEn.querySelector('[title="Gross Profit Margin"]')?.textContent).toBe('Margin %');
    expect(origTableEn.querySelector('[title="Invoice received"]')?.textContent).toBe('Billed');

    // Switch back to period basis (CNY) to verify cnyColumns en-US compact headers and 暂估 text
    const fxBasisEn = getByRole(host, 'combobox', { name: 'Conversion Standard' }) as HTMLSelectElement;
    await act(async () => {
      fxBasisEn.value = 'period';
      fxBasisEn.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const cnyTableEn = getByRole(host, 'table', { name: 'Order Gross Profit (RMB)', exact: true });
    expect(cnyTableEn.querySelector('[title="Purchase cost"]')?.textContent).toBe('Pur. cost');
    expect(cnyTableEn.querySelector('[title="Gross Profit · Excluding Tax Refund"]')?.textContent).toBe('GP (ex. rebate)');
    expect(cnyTableEn.querySelector('[title="Export Tax Rebate"]')?.textContent).toBe('Rebate');
    expect(cnyTableEn.querySelector('[title="Gross Profit · Including Tax Refund"]')?.textContent).toBe('GP (inc. rebate)');
    expect(cnyTableEn.textContent).toContain('Estimated');
    expect(cnyTableEn.textContent).not.toContain('暂估');
    expect(cnyTableEn.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W123 polish: aligns link cells left with TextLink, keeps single-currency totals nowrap, uses 3-col aging grid, and moves margin % into StatCard foot', async () => {
  seam.error = '';
  const base = createMistState({ id: () => '', now: '2026-11-18T04:00:00Z', actorName: '财务' }, 'empty');
  seam.state = {
    ...base,
    customers: [{ id: 'c-w123', name: 'Polaris Apparel' }],
    orders: [
      { id: 'o-w123', code: 'SO-W123-01', customerId: 'c-w123', customer: 'Polaris Apparel', type: 'garment', qty: 10, amount: 23250, currency: 'USD', createdAt: '2026-11-10T04:00:00Z', due: '2026-12-20', progress: 40, state: '生产中', tone: 'neutral', governance: { status: 'approved' } },
    ],
    invoices: [
      { id: 'inv-w123', code: 'INV-W123', orderId: 'o-w123', customerId: 'c-w123', customer: 'Polaris Apparel', currency: 'USD', amount: 23250, open: 23250, due: '2026-12-01' },
    ],
    fulfillment: {
      ...base.fulfillment,
      purchases: [{ id: 'po-w123', code: 'PO-W123', orderId: 'o-w123', state: 'approved', quantity: 10, price: 1395, currency: 'USD' }],
    },
    fxPeriodRates: [{ id: 'fx-usd-11', currency: 'USD', month: '2026-11', rate: '7.00' }],
  } as any;

  // sales: 3-column symmetric grid + TextLink + flex-start + single-currency nowrap
  render('sales');
  expect((host.querySelector('.mist-stats') as HTMLElement).style.getPropertyValue('--mist-stat-cols')).toBe('3');
  const salesBtn = getByRole(host, 'button', { name: 'Polaris Apparel' });
  expect(salesBtn.classList.contains('mist-link')).toBe(true);
  expect((salesBtn.parentElement as HTMLElement).style.alignItems).toBe('flex-start');
  const firstStatSpan = host.querySelector('.mist-stat-v > span') as HTMLElement | null;
  expect(firstStatSpan).toBeTruthy();
  expect(firstStatSpan!.textContent).toBe('USD 23,250.00');
  expect(firstStatSpan!.style.whiteSpace).toBe('nowrap');

  // margin (CNY): TextLink + flex-start + % in foot
  render('margin');
  const cnyOrderBtn = getByRole(host, 'button', { name: 'SO-W123-01' });
  expect(cnyOrderBtn.classList.contains('mist-link')).toBe(true);
  expect((cnyOrderBtn.parentElement as HTMLElement).style.alignItems).toBe('flex-start');
  const cnyStats = [...host.querySelectorAll('.mist-stat')];
  const exCard = cnyStats.find(el => el.textContent?.includes('毛利 · 不含退税'))!;
  expect(exCard.querySelector('.mist-stat-v')?.textContent).toBe('65,100.00');
  expect(exCard.querySelector('.mist-stat-foot')?.textContent).toContain('毛利率 40.0%');
  const inCard = cnyStats.find(el => el.textContent?.includes('毛利 · 含退税'))!;
  expect(inCard.querySelector('.mist-stat-v')?.textContent).toBe('65,100.00');
  expect(inCard.querySelector('.mist-stat-foot')?.textContent).toContain('毛利率 40.0%');

  // margin (original currency): TextLink + flex-start + % in foot
  const fxBasis = getByRole(host, 'combobox', { name: '折算口径' }) as HTMLSelectElement;
  await act(async () => {
    fxBasis.value = 'none';
    fxBasis.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const origOrderBtn = getByRole(host, 'button', { name: 'SO-W123-01' });
  expect(origOrderBtn.classList.contains('mist-link')).toBe(true);
  expect((origOrderBtn.parentElement as HTMLElement).style.alignItems).toBe('flex-start');
  const origCard = host.querySelector('.mist-stat')!;
  expect(origCard.querySelector('.mist-stat-v')?.textContent).toBe('9,300.00');
  expect(origCard.querySelector('.mist-stat-foot')?.textContent).toContain('毛利率 40.0%');

  // aging: 3-column symmetric grid + TextLink + flex-start
  render('aging');
  const agingGrid = host.querySelector('.mist-stats') as HTMLElement;
  expect(agingGrid.style.getPropertyValue('--mist-stat-cols')).toBe('3');
  expect(agingGrid.querySelectorAll('.mist-stat')).toHaveLength(6);
  const agingBtn = getByRole(host, 'button', { name: 'Polaris Apparel' });
  expect(agingBtn.classList.contains('mist-link')).toBe(true);
  expect((agingBtn.parentElement as HTMLElement).style.alignItems).toBe('flex-start');

  // orders: TextLink left-aligned
  render('orders');
  const ordersBtn = getByRole(host, 'button', { name: 'SO-W123-01' });
  expect(ordersBtn.classList.contains('mist-link')).toBe(true);
  expect(ordersBtn.style.textAlign).toBe('left');

  // en-US: StatCard foot uses localized Gross margin with zero Chinese
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render('margin');
    const fxBasisEn = getByRole(host, 'combobox', { name: 'Conversion Standard' }) as HTMLSelectElement;
    // Currently on 'none' (original currency) from the previous step
    const origCardEn = host.querySelector('.mist-stat')!;
    expect(origCardEn.querySelector('.mist-stat-foot')?.textContent).toContain('Gross margin 40.0%');
    expect(origCardEn.textContent).not.toMatch(/[\u4e00-\u9fff]/);

    await act(async () => {
      fxBasisEn.value = 'period';
      fxBasisEn.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const cnyStatsEn = [...host.querySelectorAll('.mist-stat')];
    const exCardEn = cnyStatsEn.find(el => el.textContent?.includes('Gross Profit · Excluding Tax Refund'))!;
    expect(exCardEn.querySelector('.mist-stat-foot')?.textContent).toContain('Gross margin 40.0%');
    expect(exCardEn.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    const inCardEn = cnyStatsEn.find(el => el.textContent?.includes('Gross Profit · Including Tax Refund'))!;
    expect(inCardEn.querySelector('.mist-stat-foot')?.textContent).toContain('Gross margin 40.0%');
    expect(inCardEn.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W5-C: gives top PlatformReports note bottom spacing and wraps bottom action row', () => {
  seam.error = '';
  seam.state = createMistState({ id: () => '', now: '2026-11-18T04:00:00Z', actorName: '财务' }, 'empty');
  render('actual');
  const note = host.querySelector<HTMLElement>('p.mist-note');
  expect(note).not.toBeNull();
  expect(note!.style.marginBottom).toBe('12px');

  render('aging');
  const bottomRow = [...host.querySelectorAll<HTMLElement>('.mist-row')].find(el => el.textContent?.includes('查看发票'));
  expect(bottomRow).toBeTruthy();
  expect(bottomRow!.style.flexWrap).toBe('wrap');
});
