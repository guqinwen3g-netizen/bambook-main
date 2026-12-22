// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {MistRoot,ToastProvider} from '../../../../components/mist';
import {createMistState,type MistState} from '../../../../server/src/shared/mistWorkspace';
import type {CrmOpportunity} from '../../../../server/src/shared/mistCrm';
import {Nav} from '../nav';
const store=vi.hoisted(()=>({state:null as MistState|null,workspace:undefined as {id:string;revision?:number}|undefined,loading:false,error:'',saving:false,pending:null,run:vi.fn(),refresh:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn()}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>store}));
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../services/interfaceLanguage';
import {CustomerMailPanel,FollowUpPanel,OpportunityPanel,openOpportunityTotals} from './CustomerRelations';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;const go=vi.fn();let n=0;
const ctx={id:()=>'id-'+(++n),now:'2026-10-14T02:00:00Z',actorName:'顾言'} as any;
const wrap=(node:React.ReactNode)=>act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'crm'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}>{node}</Nav.Provider></ToastProvider></MistRoot>));
const button=(label:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()===label) as HTMLButtonElement|undefined;
const opp=(id:string,patch:Partial<CrmOpportunity>):CrmOpportunity=>({id,customerId:store.state!.customers[0].id,title:'商机 '+id,domain:'garment',stage:'intent',amount:'100.50',currency:'USD',expectedDate:'2026-12-01',owner:'顾言',note:'',lossReason:'',devIds:[],quotationIds:[],orderIds:[],history:[{at:'2026-10-01T00:00:00Z',actor:'顾言',from:null,to:'intent',note:'建立商机'}],createdAt:'2026-10-01T00:00:00Z',updatedAt:'2026-10-01T00:00:00Z',...patch});
beforeEach(()=>{store.state=createMistState(ctx,'demo');store.workspace=undefined;store.state.crm.opportunities=[];store.state.crm.followUps=[];store.run.mockReset();store.run.mockResolvedValue({result:{id:'x'}});go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});

it('totals open opportunities per currency without mixing currencies or closed deals',()=>{
  const s=store.state!;
  expect(openOpportunityTotals([opp('a',{}),opp('b',{amount:'0.50'}),opp('c',{currency:'EUR',amount:'10'}),opp('d',{stage:'lost',amount:'999'})])).toEqual([{currency:'USD',amount:101,count:2},{currency:'EUR',amount:10,count:1}]);
  expect(s.crm.opportunities).toEqual([]);
});

it('W72: aligns opportunity amount parsing with server contract (non-negative, 1-12 int digits, <=2 decimals) and skips malformed strings',()=>{
  expect(openOpportunityTotals([
    opp('zero',{amount:'0'}),
    opp('pos',{amount:'20.25'}),
    opp('neg',{amount:'-10.50'}),
    opp('plus',{amount:'+10.50'}),
    opp('too-many-int',{amount:'1000000000000.00'}),
    opp('sci',{amount:'1e5'}),
    opp('bad',{amount:'not-a-number'}),
    opp('empty',{amount:''}),
    opp('commas',{amount:'1,000.00'}),
  ])).toEqual([{currency:'USD',amount:20.25,count:2}]);
});

it('W72: guards non-finite opportunity amounts in list/detail and avoids translating proper nouns',async()=>{
  const s=store.state!;
  s.crm.opportunities.push(opp('weird',{title:'商机',amount:'NaN'}));
  try{
    await ensureEnglishCatalogue();
    act(()=>setInterfaceLanguage('en-US'));
    wrap(<OpportunityPanel customer={{...s.customers[0],name:'客户'}} state={s} can />);
    expect(host.textContent).toContain('—');
    expect(host.textContent).not.toContain('NaN');
    expect(host.querySelector('.mist-status-line')?.textContent).toContain('商机');
    await act(async()=>{[...host.querySelectorAll('*')].find(el=>!el.closest('.mist-status-line')&&el.textContent==='商机')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));});
    const drawer=document.querySelector('[role="dialog"]')!;
    expect(drawer.querySelector('.mist-drawer-h b')?.textContent).toBe('商机');
    expect(drawer.querySelector('.mist-drawer-h small')?.textContent).toContain('客户');
    expect(drawer.textContent).not.toContain('NaN');
  }finally{
    act(()=>setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('blocks marking an opportunity won until a real order is linked',async()=>{
  const s=store.state!;s.crm.opportunities.push(opp('q',{stage:'quoting'}));
  wrap(<OpportunityPanel customer={s.customers[0]} state={s} can />);
  expect(host.textContent).toContain('进行中 · USD');
  await act(async()=>{(host.querySelector('[role="row"][data-key="q"], [data-row-key="q"]') as HTMLElement|null)?.click();});
  if(!button('推进到已下单'))await act(async()=>{[...host.querySelectorAll('*')].find(el=>el.textContent==='商机 q')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));});
  const won=button('推进到已下单')!;
  expect(won.disabled).toBe(true);
  expect(won.title).toContain('关联实际订单');
  expect(button('发起开发')).toBeDefined();
});

it.each(['fabric','garment'] as const)('starts %s development from its opportunity while retaining the exact customer',async domain=>{
  const s=store.state!;s.crm.opportunities.push(opp('domain-case',{domain}));
  wrap(<OpportunityPanel customer={s.customers[0]} state={s} can />);
  await act(async()=>{[...host.querySelectorAll('*')].find(el=>el.textContent==='商机 domain-case')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));});
  expect(button('发起开发')).toBeDefined();
  await act(async()=>button('发起开发')!.click());
  expect(go).toHaveBeenCalledWith('development/new',undefined,{customerId:s.customers[0].id,section:domain});
  expect(store.run).not.toHaveBeenCalled();
});

it('shows follow-ups read-only without relation write permission and lists customer mail',()=>{
  const s=store.state!;
  wrap(<><FollowUpPanel customer={s.customers[0]} state={s} can={false} /><CustomerMailPanel customer={s.customers[0]} state={s} /></>);
  expect(host.textContent).toContain('还没有跟进记录');
  expect(button('记录跟进')).toBeUndefined();
  expect(host.textContent).toContain('付款通知：本周汇出尾款');
  expect(host.textContent).toContain('待确认');
});

it('W92-S11: uses follow-up actor for timeline avatar and translates CRM labels in EN mode', async () => {
  const s = store.state!;
  const customer = s.customers[0];
  const order = s.orders.find(o => o.customerId === customer.id) || s.orders[0];
  order.customerId = customer.id;
  s.crm.followUps = [
    {
      id: 'fu-active', customerId: customer.id, method: 'call', content: 'Follow up payment',
      at: '2026-10-14T02:00:00Z', nextDate: '2026-10-20', nextTaskId: '',
      link: { kind: 'order', id: order.id }, actor: 'Alex Chen', createdAt: '2026-10-14T02:00:00Z',
      collection: { level: 2, promisedDate: '2026-10-25', promisedAmount: '1200', currency: 'USD', openAtLog: 1200 },
    },
    {
      id: 'fu-collection-only', customerId: customer.id, method: 'meeting', content: 'Collection only',
      at: '2026-10-13T05:00:00Z', nextDate: '', nextTaskId: '',
      link: null, actor: '   ', createdAt: '2026-10-13T05:00:00Z',
      collection: { level: 3, promisedDate: '2026-10-28', promisedAmount: '   ', currency: 'USD', openAtLog: 800 },
    },
    {
      id: 'fu-void', customerId: customer.id, method: 'email', content: 'Duplicate log',
      at: '2026-10-13T02:00:00Z', nextDate: '', nextTaskId: '',
      link: null, actor: '顾言', createdAt: '2026-10-13T02:00:00Z',
      voided: { reason: 'Entered twice', at: '2026-10-13T03:00:00Z', actor: '顾言' },
    },
  ];
  wrap(<FollowUpPanel customer={customer} state={s} can={false} />);
  const avatars = [...host.querySelectorAll('.mist-timeline .mist-avatar')] as HTMLElement[];
  expect(avatars[0].getAttribute('title')).toBe('Alex Chen');
  expect(avatars[0].textContent).toBe('AC');
  expect(avatars[1].getAttribute('title')).toBe('    · 会议');
  expect(avatars[1].textContent?.trim()).not.toBe('');
  expect(avatars[2].getAttribute('title')).toBe('顾言');
  expect(avatars[2].textContent).toBe('顾');
  expect(host.textContent).toContain('Alex Chen · 电话');
  expect(host.textContent).toContain(`订单 · ${order.code}`);
  expect(host.textContent).toContain('逾期催收 · 承诺 2026-10-25 付 1200 USD');
  expect(host.textContent).toContain('最后通知 · 承诺 2026-10-28');
  expect(host.textContent).not.toContain('付  USD');
  expect(host.textContent).toContain('已作废：Entered twice');
  try {
    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    wrap(<FollowUpPanel customer={customer} state={s} can={false} />);
    const enAvatars = [...host.querySelectorAll('.mist-timeline .mist-avatar')] as HTMLElement[];
    expect(enAvatars[0].getAttribute('title')).toBe('Alex Chen');
    expect(host.textContent).toContain('Alex Chen · Phone');
    expect(host.textContent).toContain(`Orders · ${order.code}`);
    expect(host.textContent).toContain('Overdue collection · Promise 2026-10-25 pay 1200 USD');
    expect(host.textContent).toContain('Final notice');
    expect(host.textContent).toContain('2026-10-28');
    expect(host.textContent).not.toContain('pay  USD');
    expect(host.textContent).toContain('Voided: Entered twice');
    expect(host.textContent).toContain('2026-10-20');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W123-S10: rejects >2 decimal, negative, signed, and >12-digit amounts strictly, shows — consistently in list/detail, and translates stage action in EN mode', async () => {
  expect(openOpportunityTotals([
    opp('valid', { amount: '10.25' }),
    opp('zero', { amount: '0' }),
    opp('three-dec', { amount: '10.123' }),
    opp('four-dec', { amount: '0.9999' }),
    opp('neg', { amount: '-1.00' }),
    opp('plus', { amount: '+1.00' }),
    opp('overflow-int', { amount: '1000000000000.00' }),
    opp('sci', { amount: '1e5' }),
    opp('empty', { amount: '' }),
  ])).toEqual([{ currency: 'USD', amount: 10.25, count: 2 }]);

  const s = store.state!;
  s.crm.opportunities.push(
    opp('bad-dec', { title: '三位小数商机', stage: 'intent', amount: '10.123' }),
    opp('ok-quoting', { title: '正常报价商机', stage: 'quoting', amount: '20.00' }),
  );
  // zh-CN asserts Chinese warning banner text and — in detail
  wrap(<OpportunityPanel customer={s.customers[0]} state={s} can />);
  expect(host.textContent).toContain('三位小数商机');
  expect(host.textContent).toContain('1 个进行中商机金额格式无效，未计入合计');
  await act(async () => { [...host.querySelectorAll('.mist-table *')].find(el => el.textContent === '三位小数商机')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  const badDrawer = document.querySelector('[role="dialog"]')!;
  expect(badDrawer.textContent).toContain('—');
  expect(badDrawer.textContent).not.toContain('10.123 USD');

  // Close drawer and check en-US stage button translation cleanly via ui template
  await act(async () => root.unmount());
  root = createRoot(host);
  try {
    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    wrap(<OpportunityPanel customer={s.customers[0]} state={s} can />);
    await act(async () => { [...host.querySelectorAll('*')].find(el => el.textContent === '正常报价商机')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const drawer = document.querySelector('[role="dialog"]')!;
    expect(drawer.textContent).toContain('Move to Ordered');
    expect(drawer.textContent).not.toContain('推进到Ordered');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }

  // Attempting to create an opportunity with 3 decimals shows the server-aligned inline error and never dispatches
  const prevMembers = s.members;
  s.members = [{ userId: 'u1', name: '顾言' } as any];
  await act(async () => root.unmount());
  root = createRoot(host);
  try {
    wrap(<OpportunityPanel customer={{ ...s.customers[0], ownerId: 'u1' }} state={s} can />);
    await act(async () => button('新建商机')!.click());
    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
    const dialog = dialogs[dialogs.length - 1]!;
    const setVal = async (label: string, val: string) => {
      const el = dialog.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await setVal('商机名称', '非法金额商机');
    await setVal('预计金额', '10.123');
    await setVal('预计成交日', '2026-12-31');
    await act(async () => button('建立商机')!.click());
    expect(store.run).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('预计金额须为最多两位小数的非负数');
  } finally {
    s.members = prevMembers;
  }
});

it('W147 Pack A: FollowUpPanel 与 OpportunityPanel 捕获打开时刻 expectedRevision、失败重试、0/无版本兼容、consumedRevision 防重放与 A->B->C 切换清理', async () => {
  const s = store.state!;
  s.members = [{ userId: 'u1', name: '顾言' } as any];
  const custA = { ...s.customers[0], id: 'cust-a', ownerId: 'u1' };
  const custB = { ...s.customers[0], id: 'cust-b', name: 'B客户', ownerId: 'u1' };
  const custC = { ...s.customers[0], id: 'cust-c', name: 'C客户', ownerId: 'u1' };
  s.crm.followUps = [{
    id: 'fu-1', customerId: custA.id, method: 'call', content: '首次沟通',
    at: '2026-10-14T02:00:00Z', nextDate: '', nextTaskId: '', link: null, actor: '顾言', createdAt: '2026-10-14T02:00:00Z',
  }];
  s.crm.opportunities = [
    opp('opp-1', { customerId: custA.id, title: '主商机', stage: 'intent', ownerId: 'u1' }),
    opp('opp-lost', { customerId: custA.id, title: '流失商机', stage: 'lost', lossReason: '暂缓', ownerId: 'u1' }),
  ];

  const fillText = async (scope: Element, label: string, val: string) => {
    const el = scope.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  // FollowUpPanel: 打开时刻锁 0 -> 后台推进到 5 -> 失败保留原版本 0 重试 -> 无 revision 回执触发 consumedRevision
  store.workspace = { id: 'ws-crm-1', revision: 0 };
  wrap(<FollowUpPanel customer={custA} state={s} can />);
  await act(async () => button('记录跟进')!.click());
  const fuDialog = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
  store.workspace = { id: 'ws-crm-1', revision: 5 };
  wrap(<FollowUpPanel customer={custA} state={s} can />);
  await fillText(fuDialog, '跟进内容', '锁定测试内容');
  store.run.mockRejectedValueOnce(new Error('网络抖动'));
  await act(async () => button('保存跟进', )!.click());
  expect(fuDialog.textContent).toContain('网络抖动');
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'crm.followUp.save' }), { expectedRevision: 0 });
  store.run.mockResolvedValueOnce({ result: { id: 'fu-new' } });
  await act(async () => button('保存跟进')!.click());
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'crm.followUp.save' }), { expectedRevision: 0 });

  // 作废跟进记录：当前 renderedRevision=5 (> consumed 0)，锁 5
  await act(async () => button('作废此条')!.click());
  const voidDialog = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
  await fillText(voidDialog, '作废原因', '重复录入');
  store.run.mockResolvedValueOnce({ revision: 6, result: { id: 'fu-1' } });
  await act(async () => [...voidDialog.querySelectorAll('button')].find(b => b.textContent?.trim() === '作废此条')!.click());
  expect(store.run).toHaveBeenLastCalledWith({ type: 'crm.followUp.void', payload: { id: 'fu-1', reason: '重复录入' } }, { expectedRevision: 5 });

  // OpportunityPanel: 新建 / 推进 / 重开 锁定 + A->B->C 切换清理
  await act(async () => root.unmount());
  root = createRoot(host);
  store.workspace = { id: 'ws-crm-2', revision: 3 };
  wrap(<OpportunityPanel customer={custA} state={s} can />);
  await act(async () => button('新建商机')!.click());
  const oppCreate = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
  store.workspace = { id: 'ws-crm-2', revision: 8 };
  wrap(<OpportunityPanel customer={custA} state={s} can />);
  await fillText(oppCreate, '商机名称', '锁测试商机');
  await fillText(oppCreate, '预计金额', '100.00');
  await fillText(oppCreate, '预计成交日', '2026-12-31');
  store.run.mockResolvedValueOnce({ result: { id: 'opp-created' } });
  await act(async () => button('建立商机')!.click());
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'crm.opportunity.save' }), { expectedRevision: 3 });

  // 推进商机：打开时 8 -> 后台推到 12 -> 仍发 8
  await act(async () => { [...host.querySelectorAll('*')].find(el => el.textContent === '主商机')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  await act(async () => button('推进到打样')!.click());
  store.workspace = { id: 'ws-crm-2', revision: 12 };
  wrap(<OpportunityPanel customer={custA} state={s} can />);
  store.run.mockResolvedValueOnce({ revision: 13, result: { id: 'opp-1' } });
  await act(async () => button('确认推进')!.click());
  expect(store.run).toHaveBeenLastCalledWith({ type: 'crm.opportunity.stage', payload: { id: 'opp-1', stage: 'sampling', note: '' } }, { expectedRevision: 8 });

  // 重开商机：使用单调 ack 13（即使 prop 仍为 12）
  await act(async () => { [...host.querySelectorAll('*')].find(el => el.textContent === '流失商机')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  await act(async () => button('重新打开')!.click());
  const reopenDialog = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
  await fillText(reopenDialog, '重开原因', '客户重启');
  store.run.mockResolvedValueOnce({ revision: 14, result: { id: 'opp-lost' } });
  await act(async () => [...reopenDialog.querySelectorAll('button')].find(b => b.textContent?.trim() === '重新打开')!.click());
  expect(store.run).toHaveBeenLastCalledWith({ type: 'crm.opportunity.reopen', payload: { id: 'opp-lost', stage: 'quoting', note: '客户重启' } }, { expectedRevision: 13 });

  // A -> B -> C 切作用域清理：无旧弹窗、无死锁，C 使用自身 revision
  await act(async () => button('新建商机')!.click());
  expect(document.querySelectorAll('[role="dialog"]').length).toBeGreaterThan(0);
  store.workspace = { id: 'ws-crm-b', revision: 1 };
  wrap(<OpportunityPanel customer={custB} state={s} can />);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  store.workspace = { id: 'ws-crm-c', revision: 0 };
  wrap(<OpportunityPanel customer={custC} state={s} can />);
  await act(async () => button('新建商机')!.click());
  const cDialog = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
  await fillText(cDialog, '商机名称', 'C客户商机');
  await fillText(cDialog, '预计金额', '50.00');
  await fillText(cDialog, '预计成交日', '2026-12-31');
  store.run.mockResolvedValueOnce({ revision: 1, result: { id: 'opp-c' } });
  await act(async () => button('建立商机')!.click());
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'crm.opportunity.save' }), { expectedRevision: 0 });
});
