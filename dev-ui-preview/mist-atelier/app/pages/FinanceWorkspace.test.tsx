// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import {getByLabelText,getByRole,getByText,queryByRole,queryByText,within} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../components/mist';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../services/interfaceLanguage';
import {Nav} from '../nav';
const store=vi.hoisted(()=>({value:null as any}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>store.value}));
vi.mock('../runtime/auth',()=>{const useMistSession=()=>({user:{id:'fin-1',displayName:'财务'},sessionKey:'fw-test',hasPermission:()=>true,hasRole:()=>false,canAccessView:()=>true});return{useMistSession,useOptionalMistSession:useMistSession};});
import {FinanceAccounts,FinanceEntrances,FinanceRecords,exactSignedMinor,financeArea,financeCurrencyTotals,financeCustomerReceivables,financeRecords,type FinanceArea} from './FinanceWorkspace';
import {applyMistCommand,createMistState} from '../../../../server/src/shared/mistWorkspace';
import {payableSources} from '../../../../server/src/shared/mistPayables';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
const empty=()=>createMistState({id:()=>'',actorName:'测试',now:'2026-10-14T00:00:00Z'},'empty');
it('combines order, development, sample and opening receivables by customer ID and currency', () => {
  const s=empty();
  s.customers=[{id:'c1',name:'客户新名'},{id:'c2',name:'客户新名'}] as any;
  s.orders=[{id:'o',customerId:'c1'}] as any;
  s.devs=[{id:'d',customerId:'c1'}] as any;
  const base={orderId:'',customer:'客户旧名',currency:'USD',amount:12,open:12};
  s.invoices=[
    {...base,id:'order',orderId:'o'}, {...base,id:'dev',devId:'d'},
    {...base,id:'sample',sampleRequestId:'sr',customerId:'c1'}, {...base,id:'opening',opening:{},customerId:'c1'},
    {...base,id:'other',opening:{},customerId:'c2'}, {...base,id:'eur',customerId:'c1',currency:'EUR'},
    {...base,id:'unknown1'}, {...base,id:'unknown2'}, {...base,id:'notposted',customerId:'c1',financeStatus:'pending'},
  ] as any;
  const rows=financeCustomerReceivables(s);
  expect(rows.find(r=>r.customerId==='c1'&&r.currency==='USD')).toMatchObject({name:'客户新名',amount:48,invoices:4});
  expect(rows.find(r=>r.customerId==='c2')).toMatchObject({amount:12,invoices:1});
  expect(rows.find(r=>r.currency==='EUR')).toMatchObject({amount:12,invoices:1});
  expect(rows.filter(r=>!r.customerId)).toHaveLength(2);
});
it('groups original currencies in cents without FX conversion or floating-point tails',()=>{expect(financeCurrencyTotals([{currency:'USD',amount:0.1},{currency:'EUR',amount:200},{currency:'USD',amount:0.2}])).toEqual([{currency:'EUR',amount:200},{currency:'USD',amount:0.3}]);});
it('maps legacy overdue and funding deep links to receivables',()=>{for(const section of [undefined,'open','overdue:fabric','funding:order'])expect(financeArea(section)).toBe('receivables');expect(financeArea('accounts')).toBe('accounts');});
it('uses exact customer identities, separate currencies and only active open invoices',()=>{const s=empty();s.orders=[{id:'o1',customerId:'c1'},{id:'o2',customerId:'c2'}] as any;s.invoices=[{id:'a',orderId:'o1',customer:'同名客户',currency:'EUR',amount:100,open:10},{id:'b',orderId:'o1',customer:'同名客户',currency:'USD',amount:100,open:20},{id:'c',orderId:'o2',customer:'同名客户',currency:'EUR',amount:100,open:30},{id:'void',orderId:'o1',customer:'同名客户',currency:'EUR',amount:100,open:100,voidedAt:'2026-10-01'},{id:'closed',orderId:'o1',customer:'同名客户',currency:'EUR',amount:100,open:0}] as any;expect(financeCustomerReceivables(s).map(({customerId,currency,amount})=>({customerId,currency,amount}))).toEqual([{customerId:'c1',currency:'EUR',amount:10},{customerId:'c1',currency:'USD',amount:20},{customerId:'c2',currency:'EUR',amount:30}]);});
it('keeps original receipt and payment facts, directions and chronological order',()=>{const s=empty();s.receipts=[{id:'r',code:'R',date:'2026-10-01',payer:'客户',amount:50,remaining:30,currency:'EUR',ref:'bank-r',state:'unmatched'}];s.payments=[{id:'p',code:'P',date:'2026-10-02',payee:'供应商',amount:20,currency:'USD',ref:'bank-p'}];const before=JSON.stringify(s),rows=financeRecords(s);expect(rows.map(r=>[r.id,r.direction,r.amount,r.currency])).toEqual([['p','payment',20,'USD'],['r','receipt',50,'EUR']]);expect(rows[1].receipt).toBe(s.receipts[0]);expect(JSON.stringify(s)).toBe(before);});

it('keeps qualified transaction filter routes in the records area',()=>{for(const section of ['records:unassigned','records:receipt','records:payment'])expect(financeArea(section)).toBe('records');});
it('does not treat a partial scoped allocation as an original bank transaction',()=>{const s=empty();s.partialReceipts=[{id:'part',code:'PART',date:'2026-10-01',payer:'客户',currency:'USD',visibleAllocatedAmount:40,hiddenCount:1}];expect(financeRecords(s)).toEqual([]);});

const contract=(id:string,code:string,quantity:number,price:number,currency='CNY')=>({id,code,supplierId:'supplier-'+id,supplier:'供应商',state:'approved',kind:'material',currency,quantity,price,unit:'米',received:0,terms:'月结 30 天',description:'面料',lines:[]}) as any;
const registeredBill=(purchaseId:string,purchaseCode:string,amount:number,currency='CNY')=>({id:'bill-'+purchaseId,code:'AP-'+purchaseId,supplierId:'supplier-'+purchaseId,supplier:'供应商',invoiceNo:'V-'+purchaseId,invoiceDate:'2026-10-14',currency,amount,taxAmount:0,taxRate:'',lines:[{purchaseId,purchaseCode,kind:'material',amount}],terms:[],due:'2026-11-14',dueBasis:'合同付款条件',fileIds:[],note:'',state:'open',registeredAt:'2026-10-14T00:00:00Z',registeredBy:'财务'}) as any;
const money=(value:number)=>value.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
let host:HTMLElement,root:Root,onChange:ReturnType<typeof vi.fn>;
const render=(state:any,hidden:Array<{key:string;label:string}>=[])=>{store.value={workspace:{id:'space',access:{hidden}}};act(()=>root.render(<MistRoot><FinanceEntrances state={state} area={'payables' as FinanceArea} onChange={onChange}/></MistRoot>));};
const card=(label:string)=>getByText(host,label).closest('.mist-stat') as HTMLElement;
beforeEach(()=>{onChange=vi.fn();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();document.body.innerHTML='';setInterfaceLanguage('zh-CN');});

it('待登记票据卡与待登记来源列表同源：金额合计与合同数一致',()=>{
  const s=empty();
  s.fulfillment.purchases=[contract('po1','PO-1',1000,113),contract('po2','PO-2',100,1000)] as any;
  s.payables={bills:[registeredBill('po1','PO-1',13000)],payments:[],allocations:[]} as any;
  const rows=payableSources(s).filter(row=>row.uninvoiced>0),total=rows.reduce((sum,row)=>sum+Math.round(row.uninvoiced*100),0)/100;
  expect(rows.map(row=>[row.purchase.code,row.uninvoiced])).toEqual([['PO-1',100000],['PO-2',100000]]);
  render(s);
  const c=card('待登记票据');
  expect(c.textContent).toContain(money(total));
  expect(c.textContent).toContain('CNY');
  expect(c.textContent).toContain(rows.length+' 张合同');
});
it('已批准合同全部登记票据后待登记票据卡回到空态',()=>{
  const s=empty();
  s.fulfillment.purchases=[contract('po1','PO-1',1000,113)] as any;
  s.payables={bills:[registeredBill('po1','PO-1',113000)],payments:[],allocations:[]} as any;
  render(s);
  const c=card('待登记票据');
  expect(c.textContent).toContain('—');
  expect(c.textContent).toContain('暂无');
  expect(c.textContent).not.toContain('张合同');
  expect(c.textContent).not.toContain('113,000.00');
});
it('点击待登记票据卡跳到应付的待登记来源视图',()=>{
  const s=empty();
  s.fulfillment.purchases=[contract('po1','PO-1',1000,113)] as any;
  render(s);
  act(()=>(getByText(host,'待登记票据').closest('button') as HTMLButtonElement).click());
  expect(onChange).toHaveBeenCalledWith('payables','payables:sources');
  expect(financeArea('payables:sources')).toBe('payables');
});
it('应付读权限被隐藏时不显示待登记票据卡，不给出金额',()=>{
  const s=empty();
  s.fulfillment.purchases=[contract('po1','PO-1',1000,113)] as any;
  render(s,[{key:'payables',label:'供应商票据与应付'}]);
  expect(queryByText(host,'待登记票据')).toBeNull();
  expect(host.textContent).not.toContain('113,000.00');
});
it('部分票据不可见时待登记票据卡沿用掩码，不泄露金额',()=>{
  const s=empty();
  s.fulfillment.purchases=[contract('po1','PO-1',1000,113)] as any;
  s.partialPayableBills=[{id:'part',code:'AP-PART',supplier:'供应商',currency:'CNY',lines:[{purchaseId:'po1',purchaseCode:'PO-1',kind:'material',amount:40000}],hiddenCount:1,voided:false}] as any;
  render(s);
  const c=card('待登记票据');
  expect(c.textContent).toContain('部分可见');
  expect(c.textContent).toContain('部分票据余额不可完整核对');
  expect(c.textContent).not.toContain('113,000.00');
  expect(card('应付未付').textContent).toContain('部分可见');
});

function renderAccounts(state:any,route:{view:string;id?:string;section?:string}={view:'payment-vouchers',section:'accounts'}){
  store.value={state,workspace:{id:'space',access:{hidden:[]}},loading:false,saving:false,pending:null,run:vi.fn()};
  act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route,go:vi.fn(),theme:'light',toggleTheme:vi.fn(),openAI:vi.fn(),openPalette:vi.fn()}}><FinanceAccounts/></Nav.Provider></ToastProvider></MistRoot>));
}

it('W28: renders CNY purchase FX record as 已入账 without yellow unmatched warning or 对应到账 button, while keeping USD settlement warning',()=>{
  let seq=0;
  const ctx={id:()=>`fw-cny-${++seq}`,actorName:'财务',actorId:'fin-1',now:'2026-10-14T02:00:00Z'};
  let s=createMistState(ctx,'empty');
  const saveAcc=(name:string,no:string,currency:string,openingBalance:number)=>{
    const r=applyMistCommand(s,{type:'finance.account.save',payload:{name,bankName:'招商银行',accountNo:no,currency,openingDate:'2026-01-01',openingBalance}},ctx);
    s=r.state;return r.result.id as string;
  };
  const cnyId=saveAcc('人民币基本户','62220001','CNY',50000);
  const usdId=saveAcc('美元基本户','62220002','USD',5000);
  s=applyMistCommand(s,{type:'finance.fx.settle',payload:{date:'2026-10-10',fromAccountId:cnyId,toAccountId:usdId,amount:7150,localAmount:1000,ref:'FX-CNY-BUY'}},ctx).state;
  s=applyMistCommand(s,{type:'finance.fx.settle',payload:{date:'2026-10-11',fromAccountId:usdId,toAccountId:cnyId,amount:200,localAmount:1420,ref:'FX-USD-SELL'}},ctx).state;

  renderAccounts(s);
  const fxTable=getByRole(host,'table',{name:'锁汇与结汇记录'});
  const rows=[...fxTable.querySelectorAll<HTMLElement>('[role="row"]')];
  const cnyRow=rows.find(r=>r.textContent?.includes('FX-CNY-BUY'))!;
  const usdRow=rows.find(r=>r.textContent?.includes('FX-USD-SELL'))!;

  expect(cnyRow).toBeTruthy();
  expect(cnyRow.textContent).toContain('已入账');
  expect(cnyRow.textContent).not.toContain('未对应到账');
  expect(within(cnyRow).queryByRole('button',{name:'对应到账'})).toBeNull();
  expect(within(cnyRow).getByRole('button',{name:'冲回'})).toBeTruthy();
  expect(cnyRow.querySelector('.mist-pill[data-tone="ok"]')?.textContent).toBe('已入账');
  expect(cnyRow.querySelector('.mist-pill[data-tone="warn"]')).toBeNull();

  expect(usdRow.textContent).toContain('未对应到账');
  expect(within(usdRow).getByRole('button',{name:'对应到账'})).toBeTruthy();
});

it('W28: passes fxRecords used lock and period-close openingLocked to BankAccountDialog',()=>{
  let seq=0;
  const ctx={id:()=>`fw-lock-${++seq}`,actorName:'财务',actorId:'fin-1',now:'2026-10-14T02:00:00Z'};
  let s=createMistState(ctx,'empty');
  const saveAcc=(name:string,no:string,currency:string,openingDate:string,openingBalance:number)=>{
    const r=applyMistCommand(s,{type:'finance.account.save',payload:{name,bankName:'中国银行',accountNo:no,currency,openingDate,openingBalance}},ctx);
    s=r.state;return r.result.id as string;
  };
  const fxOnlyId=saveAcc('仅结汇美元户','62221001','USD','2026-09-01',5000);
  const cnyId=saveAcc('人民币户','62221002','CNY','2026-09-01',50000);
  const closedMonthId=saveAcc('已结账期初欧元户','62221003','EUR','2026-08-01',1000);
  s=applyMistCommand(s,{type:'finance.fx.settle',payload:{date:'2026-10-05',fromAccountId:fxOnlyId,toAccountId:cnyId,amount:100,localAmount:710,ref:'FX-ONLY'}},ctx).state;
  (s as any).periodCloses=[{month:'2026-08',closedAt:'2026-09-01T00:00:00Z',closedBy:'财务',note:'8月结账'}];

  renderAccounts(s);
  const accTable=getByRole(host,'table',{name:'公司银行账户'});
  const accRows=[...accTable.querySelectorAll<HTMLElement>('[role="row"]')];

  // 1) 仅有 fxRecords 引用（0 收款 0 付款）-> 编辑弹窗锁定币种/期初日期/期初余额
  act(()=>accRows.find(r=>r.textContent?.includes('仅结汇美元户'))!.click());
  act(()=>getByRole(document.body,'button',{name:'编辑'}).click());
  let dlg=getByRole(document.body,'dialog',{name:'编辑银行账户'});
  expect(dlg.textContent).toContain('已有流水或结汇记入');
  expect((getByLabelText(dlg,'币种') as HTMLInputElement).disabled).toBe(true);
  expect((getByLabelText(dlg,'期初日期') as HTMLInputElement).disabled).toBe(true);
  expect((getByLabelText(dlg,'期初余额') as HTMLInputElement).disabled).toBe(true);
  act(()=>within(dlg).getByRole('button',{name:'取消'}).click());

  // 2) 期初日期所在月（2026-08）已结账 -> 编辑弹窗锁定币种/期初日期/期初余额并展示结账锁定提示
  act(()=>accRows.find(r=>r.textContent?.includes('已结账期初欧元户'))!.click());
  act(()=>getByRole(document.body,'button',{name:'编辑'}).click());
  dlg=getByRole(document.body,'dialog',{name:'编辑银行账户'});
  expect(dlg.textContent).toContain('期初月份已结账');
  expect((getByLabelText(dlg,'币种') as HTMLInputElement).disabled).toBe(true);
  expect((getByLabelText(dlg,'期初日期') as HTMLInputElement).disabled).toBe(true);
  expect((getByLabelText(dlg,'期初余额') as HTMLInputElement).disabled).toBe(true);
  expect(closedMonthId).toBeTruthy();
});

it('W28: translates disabled settlement reason, lock deadline templates in en-US and wraps pending receipts row for 390px viewport',async()=>{
  await ensureEnglishCatalogue();
  setInterfaceLanguage('en-US');
  let seq=0;
  const ctx={id:()=>`fw-en-${++seq}`,actorName:'Finance',actorId:'fin-1',now:'2026-10-14T02:00:00Z'};
  let s=createMistState(ctx,'empty');
  s.receipts=[{id:'r-en',code:'R-1',date:'2026-10-10',payer:'ACME',amount:113325,remaining:113325,currency:'USD',ref:'TT-1',state:'unmatched'}];
  s=applyMistCommand(s,{type:'finance.fx.lock',payload:{date:'2026-10-10',bankName:'BOC',currency:'USD',amount:1000,rate:'7.10',localCurrency:'CNY',settleBy:'2026-12-31',ref:'LOCK-EN-1'}},ctx).state;
  const lockId=s.fxRecords![0].id;

  renderAccounts(s,{view:'payment-vouchers',section:'accounts',id:lockId});
  expect(host.textContent).not.toContain('先登记原币和本币两个不同币种的账户');
  expect(host.textContent).not.toContain('交割截止');
  // Pending receipts currency row wraps cleanly at 390px without overflowing .mist-scroll
  const pendingRow=host.querySelector('.mist-row[data-wrap]') as HTMLElement | null;
  expect(pendingRow).not.toBeNull();
  expect(pendingRow!.style.flexWrap).toBe('wrap');
});

it('W82-Fix-C redteam: exactSignedMinor returns null on overflow instead of throwing RangeError', () => {
  expect(exactSignedMinor(1e21)).toBeNull();
  expect(exactSignedMinor(-1e21)).toBeNull();
  expect(exactSignedMinor(NaN)).toBeNull();
  expect(financeCurrencyTotals([{ currency: 'USD', amount: 1e21 }, { currency: 'USD', amount: 10.25 }])).toEqual([
    { currency: 'USD', amount: 10.25 },
  ]);
});

it('W104: paginates finance records at 20 rows per page, keeps page when opening detail on page 3, and resets to page 1 without clamp override', () => {
  const s = empty();
  const grp = Array.from({ length: 22 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return { id: `rc-grp-${n}`, code: `RC-GRP-${n}`, date: `2026-10-${String(Math.min(i + 1, 28)).padStart(2, '0')}`, payer: `客户${n}`, amount: 100 + i, remaining: 100 + i, currency: 'USD', ref: `GRP-${n}`, state: 'unmatched' as const };
  });
  const oth = Array.from({ length: 20 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return { id: `rc-oth-${n}`, code: `RC-OTH-${n}`, date: `2026-09-${String(Math.min(i + 1, 28)).padStart(2, '0')}`, payer: `其他${n}`, amount: 200 + i, remaining: 200 + i, currency: 'USD', ref: `OTH-${n}`, state: 'unmatched' as const };
  });
  s.receipts = [...grp, ...oth];
  const go = vi.fn();
  const renderRecords = (route: { view: string; id?: string; section?: string } = { view: 'payment-vouchers', section: 'records' }) => {
    store.value = { state: s, workspace: { id: 'space', access: { hidden: [] } }, loading: false, saving: false, pending: null, run: vi.fn() };
    act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}><FinanceRecords onReceipt={vi.fn()} /></Nav.Provider></ToastProvider></MistRoot>));
  };
  renderRecords();
  const table = () => getByRole(host, 'table', { name: '收付款记录' });
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
  expect(table().textContent).toContain('1 / 3');

  act(() => { getByRole(table(), 'button', { name: '下一页' }).click(); });
  act(() => { getByRole(table(), 'button', { name: '下一页' }).click(); });
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(2);
  expect(table().textContent).toContain('3 / 3');

  const rowOnPage3 = table().querySelectorAll<HTMLElement>('.mist-tr[role="row"]')[0];
  expect(rowOnPage3.textContent).toContain('RC-OTH-02');
  act(() => { rowOnPage3.click(); });
  expect(go).toHaveBeenCalledWith('payment-vouchers', 'rc-oth-02', { section: 'records' }, { keepScroll: true });
  renderRecords({ view: 'payment-vouchers', id: 'rc-oth-02', section: 'records' });
  expect(table().textContent).toContain('3 / 3');
  expect(getByRole(host, 'button', { name: '打开交易详情' })).toBeTruthy();

  // Scenario 2 (BLOCKER-1): page=3 -> filter down to 22 rows (pages=2) must land on 1 / 2, NOT 2 / 2.
  const search = host.querySelector<HTMLInputElement>('input[aria-label="搜索流水号、对方、附言或日期"]')!;
  const setSearch = (val: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, val);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  setSearch('GRP-');
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
  expect(table().textContent).toContain('1 / 2');

  // Scenario 1: page=2 -> search matching 22 rows (pages stays 2) must reset to 1 / 2.
  act(() => { getByRole(table(), 'button', { name: '下一页' }).click(); });
  expect(table().textContent).toContain('2 / 2');
  setSearch('GRP');
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
  expect(table().textContent).toContain('1 / 2');
});

it('W159: unifies empty KPI cards to em-dash, preserves 0.00 for zero-balance bank accounts, and adds empty-table next-step actions', () => {
  const s = empty();
  render(s);
  expect(card('应收未收').textContent).toContain('—');
  expect(card('应付未付').textContent).toContain('—');
  expect(card('到账待核销').textContent).toContain('—');
  expect(card('公司账户余额').textContent).toContain('—');
  expect(card('待登记票据').textContent).toContain('—');
  expect(card('待登记票据').textContent).toContain('暂无');

  const ctx = { id: () => 'zero-acc', actorName: '财务', actorId: 'fin-1', now: '2026-10-14T00:00:00Z' };
  const sZero = applyMistCommand(empty(), { type: 'finance.account.save', payload: { name: '零余额户', bankName: '招商银行', accountNo: '62220000', currency: 'CNY', openingDate: '2026-01-01', openingBalance: 0 } }, ctx).state;
  render(sZero);
  expect(card('公司账户余额').textContent).toContain('0.00');
  expect(card('公司账户余额').textContent).toContain('CNY');

  renderAccounts(empty());
  expect(getByRole(getByRole(host, 'table', { name: '公司银行账户' }), 'button', { name: '新增账户' })).toBeTruthy();
  expect(getByRole(getByRole(host, 'table', { name: '锁汇与结汇记录' }), 'button', { name: '登记锁汇' })).toBeTruthy();
  expect(getByRole(getByRole(host, 'table', { name: '客户应收余额（原币）' }), 'button', { name: '查看应收待办' })).toBeTruthy();
});

it('W160: hides empty-state FX lock/settlement buttons while workspace state is null', () => {
  store.value = { state: null, workspace: { id: 'space', access: { hidden: [] } }, loading: true, saving: false, pending: null, run: vi.fn() };
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'payment-vouchers', section: 'accounts' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}><FinanceAccounts /></Nav.Provider></ToastProvider></MistRoot>));
  expect(queryByRole(getByRole(host, 'table', { name: '锁汇与结汇记录' }), 'button', { name: '登记锁汇' })).toBeNull();
  expect(queryByRole(getByRole(host, 'table', { name: '锁汇与结汇记录' }), 'button', { name: '登记结汇' })).toBeNull();

  store.value = { state: null, workspace: { id: 'space', access: { hidden: [] } }, loading: false, saving: false, pending: null, run: vi.fn() };
  act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'payment-vouchers', section: 'accounts' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}><FinanceAccounts /></Nav.Provider></ToastProvider></MistRoot>));
  expect(queryByRole(getByRole(host, 'table', { name: '锁汇与结汇记录' }), 'button', { name: '登记锁汇' })).toBeNull();
  expect(queryByRole(getByRole(host, 'table', { name: '锁汇与结汇记录' }), 'button', { name: '登记结汇' })).toBeNull();
});

it('W5-C: shows concise empty guidance and 前往应收待办 button on empty FinanceRecords', () => {
  const s = empty();
  const go = vi.fn();
  store.value = { state: s, workspace: { id: 'space', access: { hidden: [] } }, loading: false, saving: false, pending: null, run: vi.fn() };
  act(() => root.render(
    <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'payment-vouchers', section: 'records' }, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
      <FinanceRecords onReceipt={vi.fn()} />
    </Nav.Provider></ToastProvider></MistRoot>,
  ));
  const table = getByRole(host, 'table', { name: '收付款记录' });
  expect(table.textContent).toContain('登记银行到账或付款凭证后显示');
  act(() => getByRole(table, 'button', { name: '前往应收待办' }).click());
  expect(go).toHaveBeenCalledWith('payment-vouchers');
});
