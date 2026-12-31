// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {fireEvent,getAllByRole,getByRole,queryByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({permissions:['products:read','products:write','sample:room:write','invoices:read','relations:read'],state:null as MistState|null,workspace:{id:'workspace',revision:1} as {id:string;revision?:number},loading:false,saving:false,pending:null,run:vi.fn()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store}));
vi.mock('../../runtime/auth',()=>{const useMistSession=()=>({user:{id:'sales',displayName:'业务员'},sessionKey:'s',hasPermission:(p:string)=>store.permissions.includes(p)});return{useMistSession,useOptionalMistSession:useMistSession};});
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {SampleRequests} from './SampleRequests';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;const go=vi.fn();
function render(){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'samples',section:'requests',id:'request'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><SampleRequests/></Nav.Provider></ToastProvider></MistRoot>));}
beforeEach(()=>{
 store.state=createMistState({id:()=>crypto.randomUUID(),now:'2026-11-18T04:00:00Z',actorName:'业务员'},'empty');
 store.state.fulfillment.samples.push({id:'twill',code:'SMP-37',name:'棉斜纹米样',category:'面料',form:'米样',quantity:3,available:2.75,unit:'米',source:{kind:'manual',description:'留样'},location:'多个位置',positions:[{location:'B02',available:2},{location:'C03',available:.75},{location:'EMPTY',available:0}],size:'',color:'军绿',fileIds:[],note:'',createdAt:'2026-11-18T04:00:00Z'});
 (store.state as any).sampleRequests=[{id:'request',code:'SR-1',customerId:'customer',customer:'客户',description:'棉斜纹米样',quantity:.5,unit:'米',recipient:'收件人',address:'样品室',neededBy:'2026-11-20',note:'',state:'open',requesterId:'sales',requester:'业务员',createdAt:'2026-11-18T04:00:00Z',shipments:[]}];
 store.run.mockReset();store.run.mockResolvedValue({result:{id:'request'}});go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);
 render();
});
afterEach(()=>{act(()=>root.unmount());host.remove();});
const change=(label:string,value:string)=>act(()=>fireEvent.change(getByRole(document.body,'combobox',{name:label,exact:true}),{target:{value}}));
const amount=(value:string)=>act(()=>fireEvent.change(getByRole(document.body,'spinbutton',{name:'本次数量（米）',exact:true}),{target:{value}}));
async function open(){await act(async()=>getByRole(host,'button',{name:'据单寄出',exact:true}).click());change('寄出样品','twill');}
async function submit(){await act(async()=>getByRole(document.body,'button',{name:'登记寄出',exact:true}).click());}
it('requires an exact positive stock position, shows its unit and available balance, and sends it with the request',async()=>{
 await open();const location=getByRole(document.body,'combobox',{name:'本次出库位置',exact:true})as HTMLSelectElement;
 expect([...location.options].map(o=>o.textContent)).toEqual(['请选择位置','B02 · 可用 2 米','C03 · 可用 0.75 米']);await submit();expect(store.run).not.toHaveBeenCalled();
 change('本次出库位置','1');amount('0.25');await submit();expect(store.run).toHaveBeenCalledWith({type:'sample.request.fulfill',payload:{id:'request',sampleId:'twill',sourceLocation:'C03',quantity:.25,carrier:'',trackingNo:'',complete:true}},{expectedRevision:1});expect(go).toHaveBeenCalledWith('samples','request',{section:'requests'});
});
it('excludes a development incoming original from ordinary customer sample dispatch choices',async()=>{
 store.state!.fulfillment.samples.push({...store.state!.fulfillment.samples[0],id:'incoming-original',code:'SMP-INCOMING',source:{kind:'developmentIncoming',devId:'development',receiptId:'receipt'}});await open();const select=getByRole(document.body,'combobox',{name:'寄出样品',exact:true})as HTMLSelectElement;expect([...select.options].map(option=>option.value)).not.toContain('incoming-original');expect([...select.options].map(option=>option.value)).toContain('twill');expect(store.run).not.toHaveBeenCalled();
});
it('does not reuse an old sample position after changing the selected physical sample',async()=>{
 store.state!.fulfillment.samples.push({...store.state!.fulfillment.samples[0],id:'other',code:'SMP-OTHER',positions:[{location:'D01',available:1},{location:'D02',available:1}],available:2});
 await open();change('本次出库位置','1');change('寄出样品','other');expect((getByRole(document.body,'combobox',{name:'本次出库位置',exact:true})as HTMLSelectElement).value).toBe('');await submit();expect(store.run).not.toHaveBeenCalled();change('本次出库位置','0');amount('0.25');await submit();expect(store.run.mock.calls[0][0].payload).toMatchObject({sampleId:'other',sourceLocation:'D01'});
});
it('blocks a quantity above the chosen location even when total available is sufficient and retains a server failure for recovery',async()=>{
 await open();change('本次出库位置','1');amount('1');await submit();expect(store.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('所选位置的可用数量不足');amount('0.25');store.run.mockRejectedValueOnce(new Error('所选位置的可用数量不足'));await submit();expect(store.run).toHaveBeenCalledTimes(1);expect((getByRole(document.body,'spinbutton',{name:'本次数量（米）',exact:true})as HTMLInputElement).value).toBe('0.25');expect((getByRole(document.body,'combobox',{name:'本次出库位置',exact:true})as HTMLSelectElement).value).toBe('1');expect(queryByRole(document.body,'dialog',{name:'据单寄出 SR-1',exact:true})).not.toBeNull();
});
it('allows a sole unrecorded position without inventing a location or leaking UI selection keys',async()=>{
 store.state!.fulfillment.samples[0].positions=[{location:'',available:2.75}];await open();expect((getByRole(document.body,'combobox',{name:'本次出库位置',exact:true})as HTMLSelectElement).value).toBe('0');await submit();expect(store.run.mock.calls[0][0].payload).toMatchObject({sourceLocation:'',quantity:.5});expect(Object.keys(store.run.mock.calls[0][0].payload).some(k=>k.startsWith('position:'))).toBe(false);
});
it('defers a newly narrow request drawer until the open fulfillment dialog closes',async()=>{
 const previous=window.matchMedia,listeners=new Set<()=>void>(),media={matches:false,addEventListener:(_type:string,fn:()=>void)=>listeners.add(fn),removeEventListener:(_type:string,fn:()=>void)=>listeners.delete(fn)};
 window.matchMedia=vi.fn(()=>media)as any;
 try{
  act(()=>root.unmount());root=createRoot(host);render();await act(async()=>getByRole(host,'row',{name:/SR-1/}).click());await open();act(()=>{media.matches=true;listeners.forEach(fn=>fn());});
  expect(queryByRole(document.body,'dialog',{name:'客户',exact:true})).toBeNull();expect(getByRole(document.body,'dialog',{name:'据单寄出 SR-1',exact:true})).toBeTruthy();
  await act(async()=>getByRole(getByRole(document.body,'dialog',{name:'据单寄出 SR-1',exact:true}),'button',{name:'取消',exact:true}).click());await act(async()=>getByRole(document.body,'button',{name:'放弃更改离开',exact:true}).click());expect(getByRole(document.body,'dialog',{name:'客户',exact:true})).toBeTruthy();
 }finally{window.matchMedia=previous;}
});

it('allows the business handler to issue the sent sample fee and reopen its exact receivable', async () => {
  const request = store.state!.sampleRequests![0];
  request.state = 'sent';
  request.fee = { amount: 12, currency: 'USD' };
  render();
  expect((getByRole(host, 'button', { name: '开具样品费' }) as HTMLButtonElement).disabled).toBe(false);
  request.fee.invoiceId = 'fee';
  store.state!.invoices.push({ id: 'fee', sampleRequestId: request.id } as any);
  render();
  await act(async () => getByRole(host, 'button', { name: '查看应收' }).click());
  expect(go).toHaveBeenCalledWith('invoices', 'fee');
  store.state!.invoices[0].sampleRequestId = 'other';
  render();
  expect(queryByRole(host, 'button', { name: '查看应收' })).toBeNull();
});
it('B2: re-enables sample fee invoicing and replaces the green pill when the original invoice is voided', async () => {
  const request = store.state!.sampleRequests![0];
  request.state = 'sent';
  request.fee = { amount: 12, currency: 'USD', invoiceId: 'fee-voided', invoiceCode: 'INV-VOID-1' };
  store.state!.invoices.push({ id: 'fee-voided', code: 'INV-VOID-1', sampleRequestId: request.id, voidedAt: '2026-11-19T01:00:00Z' } as any);
  render();
  expect(host.textContent).not.toContain('样品费已开票');
  expect(host.textContent).toContain('收样品费 12 USD');
  expect(host.textContent).toContain('已作废');
  expect(host.textContent).toContain('INV-VOID-1');
  expect((getByRole(host, 'button', { name: '开具样品费' }) as HTMLButtonElement).disabled).toBe(false);
});
it('keeps invoiced state conservatively when invoices are outside the user scope', () => {
  const prevPerms = store.permissions;
  store.permissions = ['products:read', 'products:write'];
  try {
    const request = store.state!.sampleRequests![0];
    request.state = 'sent';
    request.fee = { amount: 12, currency: 'USD', invoiceId: 'hidden-fee', invoiceCode: 'INV-HIDDEN' };
    store.state!.invoices = [];
    render();
    expect(host.textContent).toContain('样品费已开票 INV-HIDDEN');
    expect(queryByRole(host, 'button', { name: '开具样品费' })).toBeNull();
  } finally {
    store.permissions = prevPerms;
  }
});
it('resets local search and filter when switching workspaces', () => {
  const prevWorkspace = store.workspace;
  try {
    const search = host.querySelector('input[placeholder*="搜索单号"]') as HTMLInputElement;
    act(() => fireEvent.change(search, { target: { value: 'SR-1' } }));
    expect(search.value).toBe('SR-1');
    store.workspace = { id: 'workspace-b', revision: 1 };
    render();
    expect((host.querySelector('input[placeholder*="搜索单号"]') as HTMLInputElement).value).toBe('');
  } finally {
    store.workspace = prevWorkspace;
  }
});
it('SF-2: preserves deep-link and local search on cold-start workspace hydration (undefined -> id)', () => {
  const prevWorkspace = store.workspace;
  try {
    act(() => root.unmount());
    root = createRoot(host);
    (store as any).workspace = undefined;
    render();
    const search = host.querySelector('input[placeholder*="搜索单号"]') as HTMLInputElement;
    act(() => fireEvent.change(search, { target: { value: 'SR-1' } }));
    store.workspace = { id: 'workspace-loaded', revision: 1 };
    render();
    expect((host.querySelector('input[placeholder*="搜索单号"]') as HTMLInputElement).value).toBe('SR-1');
    expect(host.querySelector('[data-sample-request="request"]')).not.toBeNull();
  } finally {
    store.workspace = prevWorkspace;
  }
});
it('omits trailing middot when a voided sample-fee invoice has no code', () => {
  const request = store.state!.sampleRequests![0];
  request.state = 'sent';
  request.fee = { amount: 12, currency: 'USD', invoiceId: 'fee-nocode' };
  store.state!.invoices.push({ id: 'fee-nocode', code: '', sampleRequestId: request.id, voidedAt: '2026-11-19T01:00:00Z' } as any);
  render();
  expect(host.textContent).toContain('已作废');
  expect(host.textContent).not.toContain('已作废 ·');
});
it('keeps an unavailable request from selecting the first unrelated record', () => {
  store.state!.sampleRequests![0].id = 'unrelated';
  render();
  expect(host.textContent).toContain('未找到指定索样单');
  expect(host.querySelector('[data-sample-request]')).toBeNull();
});
it('clears active filters from the empty state button and restores matching rows', async () => {
  const search = host.querySelector('input[placeholder*="搜索单号"]') as HTMLInputElement;
  act(() => fireEvent.change(search, { target: { value: 'NO-SUCH-SR' } }));
  expect(host.textContent).toContain('没有符合条件的申请');
  await act(async () => getByRole(host, 'button', { name: '清除筛选' }).click());
  expect(search.value).toBe('');
  expect(host.textContent).toContain('SR-1');
});

it('W108: paginates sample requests at 20/page, sorts full list before slicing, clears sort on tab change, resets on filter and clamps immutably', async () => {
  const base = store.state!.sampleRequests![0];
  const grp = Array.from({ length: 22 }, (_, i) => ({
    ...base,
    id: `sr-grp-${i + 1}`,
    code: `SR-G-${String(i + 1).padStart(3, '0')}`,
    customer: `GRP客户-${String(i + 1).padStart(3, '0')}`,
    neededBy: `2026-11-${String((i % 20) + 10).padStart(2, '0')}`,
    state: 'open' as const,
  }));
  const oth = Array.from({ length: 20 }, (_, i) => ({
    ...base,
    id: `sr-oth-${i + 1}`,
    code: i === 19 ? 'SR-ZZZ-999' : `SR-O-${String(i + 1).padStart(3, '0')}`,
    customer: `OTH客户-${String(i + 1).padStart(3, '0')}`,
    neededBy: i === 19 ? '2099-12-31' : `2026-12-${String((i % 20) + 1).padStart(2, '0')}`,
    state: 'open' as const,
  }));
  const sentItem = { ...base, id: 'sr-sent-1', code: 'SR-S-001', customer: 'SENT客户', state: 'sent' as const, neededBy: '2026-11-01' };

  const renderList = (nextRequests: typeof grp) => {
    store.state = { ...store.state!, sampleRequests: nextRequests };
    act(() => root.render(
      <MistRoot><ToastProvider>
        <Nav.Provider value={{ route: { view: 'samples', section: 'requests' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
          <SampleRequests />
        </Nav.Provider>
      </ToastProvider></MistRoot>
    ));
  };

  renderList([...grp, ...oth, sentItem]);
  const table = () => getByRole(host, 'table', { name: '索样申请' });
  const dataRows = () => getAllByRole(table(), 'row').slice(1);

  // Page 1 has 20 rows, 1/3, extreme record NOT on page 1 and IS on page 3
  expect(dataRows()).toHaveLength(20);
  expect(table().textContent).toContain('1 / 3');
  expect(table().textContent).not.toContain('SR-ZZZ-999');
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(dataRows()).toHaveLength(2);
  expect(table().textContent).toContain('3 / 3');
  expect(table().textContent).toContain('SR-ZZZ-999');

  // Full-list sort: due desc must float SR-ZZZ-999 (2099-12-31) to page 1 row 1
  const dueHeader = getByRole(table(), 'columnheader', { name: '需要日期' });
  await act(async () => dueHeader.click()); // asc
  await act(async () => dueHeader.click()); // desc
  expect(table().textContent).toContain('1 / 3');
  expect(dataRows()[0].textContent).toContain('SR-ZZZ-999');
  expect(dueHeader.getAttribute('aria-sort')).toBe('descending');

  // Switch pipeline tab clears sort
  await act(async () => getByRole(host, 'button', { name: /已寄出/ }).click());
  expect(getByRole(table(), 'columnheader', { name: '需要日期' }).getAttribute('aria-sort')).toBe('none');
  await act(async () => getByRole(host, 'button', { name: /待寄出/ }).click());
  expect(getByRole(table(), 'columnheader', { name: '需要日期' }).getAttribute('aria-sort')).toBe('none');

  // Navigate to 3/3 then search GRP客户- (42 -> 22): must reset to 1/2
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(table().textContent).toContain('3 / 3');
  const search = host.querySelector('input[placeholder*="搜索单号"]') as HTMLInputElement;
  await act(async () => fireEvent.change(search, { target: { value: 'GRP客户-' } }));
  expect(dataRows()).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');

  // Immutable clamp: 2/2 -> shrink 22->20 (hide pager) -> grow 21 (stay 1/2)
  await act(async () => getByRole(table(), 'button', { name: '下一页' }).click());
  expect(table().textContent).toContain('2 / 2');
  renderList([...grp.slice(0, 20), ...oth, sentItem]);
  expect(queryByRole(table(), 'button', { name: '下一页' })).toBeNull();
  renderList([...grp.slice(0, 21), ...oth, sentItem]);
  expect(dataRows()).toHaveLength(20);
  expect(table().textContent).toContain('1 / 2');
});

it('W112: renders unit 个 as pcs in en-US sample request list and fulfill dialog', async () => {
  store.state = {
    ...store.state!,
    fulfillment: {
      ...store.state!.fulfillment,
      samples: [{
        id: 'ge-sample', code: 'SMP-GE', name: 'Button sample', category: '面料', form: '件样',
        quantity: 5, available: 5, unit: '个', source: { kind: 'manual', description: 'keep' },
        location: 'A01', positions: [{ location: 'A01', available: 5 }], size: '', color: '', fileIds: [], note: '', createdAt: '2026-11-18T04:00:00Z',
      }],
    },
    sampleRequests: [{
      id: 'request', code: 'SR-GE', customerId: 'customer', customer: 'Nordic', description: 'Buttons',
      quantity: 2, unit: '个', recipient: 'Sam', address: 'Room 1', neededBy: '2026-11-20', note: '',
      state: 'open', requesterId: 'sales', requester: 'Sales', createdAt: '2026-11-18T04:00:00Z', shipments: [],
    }],
  } as MistState;
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render();
    expect(host.textContent).toContain('0 / 2 pcs');
    expect(host.textContent).not.toContain('0 / 2 个');
    await act(async () => {
      const btn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === 'Dispatch' || b.textContent?.trim() === 'Fulfill request' || b.textContent?.trim() === '据单寄出')!;
      btn.click();
    });
    const dialog = getByRole(document.body, 'dialog');
    const qtyInput = dialog.querySelector<HTMLInputElement>('input[type="number"]');
    expect(qtyInput?.getAttribute('aria-label')).toBe('Quantity (pcs)');
    expect(dialog.textContent).not.toContain('Quantity ()');
    expect(dialog.textContent).not.toContain('Quantity (个)');
    const sampleSelect = dialog.querySelector<HTMLSelectElement>('select')!;
    await act(async () => fireEvent.change(sampleSelect, { target: { value: 'ge-sample' } }));
    const optionText = [...dialog.querySelectorAll('option')].map(o => o.textContent || '').join(' | ');
    expect(optionText).toContain('5 pcs');
    expect(optionText).not.toContain('5 个');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W113: re-renders SampleRequests immediately on standalone language switch and omits double/trailing spaces for empty unit', async () => {
  store.state = {
    ...store.state!,
    fulfillment: {
      ...store.state!.fulfillment,
      samples: [{
        id: 'empty-unit-sample', code: 'SMP-E', name: 'Swatch', category: '面料', form: '色卡',
        quantity: 5, available: 5, unit: '', source: { kind: 'manual', description: 'keep' },
        location: '多个位置', positions: [{ location: 'A01', available: 3 }, { location: 'A02', available: 2 }], size: '', color: '', fileIds: [], note: '', createdAt: '2026-11-18T04:00:00Z',
      }],
    },
    sampleRequests: [{
      id: 'request', code: 'SR-E', customerId: 'customer', customer: 'Nordic', description: 'Swatches',
      quantity: 2, unit: '', recipient: 'Sam', address: 'Room 1', neededBy: '2026-11-20', note: '',
      state: 'open', requesterId: 'sales', requester: 'Sales', createdAt: '2026-11-18T04:00:00Z', shipments: [],
    }],
  } as MistState;
  try {
    act(() => { setInterfaceLanguage('zh-CN'); });
    render();
    expect(host.textContent).toContain('新建索样申请');
    // Switch language without calling render() again — verifies direct useInterfaceLanguage() subscription
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    expect(host.textContent).toContain('New sample request');
    expect(host.textContent).not.toContain('新建索样申请');
    await act(async () => {
      getByRole(host, 'button', { name: 'Dispatch' }).click();
    });
    const dialog = getByRole(document.body, 'dialog');
    const optionTexts = [...dialog.querySelectorAll('option')].map(o => o.textContent || '');
    const sampleOption = optionTexts.find(t => t.includes('SMP-E')) || '';
    expect(sampleOption).toContain('Available 5 · Multiple locations');
    expect(sampleOption).not.toContain('5  ·');
    expect(sampleOption).not.toMatch(/[\u4e00-\u9fff]/);
    expect(sampleOption).not.toMatch(/\s$/);
    act(() => { setInterfaceLanguage('zh-CN'); });
    expect(host.textContent).toContain('新建索样申请');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W115: renders SampleRequests detail unit as pcs for 个 and translates pending dispatch status and action labels in en-US', async () => {
  store.state = {
    ...store.state!,
    sampleRequests: [{
      id: 'req-pcs', code: 'SR-PCS', customerId: 'c1', customer: 'Nordic Buyer',
      description: 'Hang tag sample', quantity: 3, unit: '个', recipient: 'Alex',
      address: 'Road 1', neededBy: '2026-12-01', note: '',
      state: 'open', requesterId: 'sales', requester: 'Sales', createdAt: '2026-11-18T04:00:00Z',
      shipments: [{ sampleCode: 'SMP-1', quantity: 1, unit: '个', carrier: 'DHL', trackingNo: 'T1', actor: 'Room', at: '2026-11-19T01:00:00Z' }],
    }],
  } as MistState;
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    act(() => root.unmount());
    root = createRoot(host);
    act(() => root.render(<MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'samples', section: 'requests', id: 'req-pcs' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><SampleRequests /></Nav.Provider></ToastProvider></MistRoot>));
    expect(host.textContent).toContain('Pending dispatch');
    expect(host.textContent).toContain('1 / 3 pcs');
    expect(host.textContent).toContain('SMP-1 · 1 pcs');
    expect(getByRole(host, 'button', { name: 'Dispatch' })).toBeTruthy();
    expect(host.textContent).not.toContain('据单寄出');
    expect(host.textContent).not.toContain('待寄出');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W146: locks open-moment expectedRevision on cancel/fulfill dialogs across background advances, retries, 0 boundary, monotonic consumption, and workspace switch', async () => {
  try {
    // 1) Open cancel dialog at rev 5, background advances to 6 -> failed attempt & retry still send 5
    store.workspace = { id: 'workspace', revision: 5 };
    render();
    await act(async () => getByRole(host, 'button', { name: '取消申请', exact: true }).click());
    const dlg = () => getByRole(document.body, 'dialog', { name: /取消索样 SR-1/ });
    await act(async () => fireEvent.change(dlg().querySelector('textarea')!, { target: { value: 'no longer needed' } }));
    store.workspace = { id: 'workspace', revision: 6 };
    render();
    store.run.mockRejectedValueOnce(new Error('conflict'));
    await act(async () => getByRole(dlg(), 'button', { name: '取消申请', exact: true }).click());
    expect(store.run.mock.calls.at(-1)).toEqual([
      expect.objectContaining({ type: 'sample.request.cancel' }),
      { expectedRevision: 5 },
    ]);
    expect(queryByRole(document.body, 'dialog', { name: /取消索样 SR-1/ })).not.toBeNull();
    store.run.mockResolvedValueOnce({ revision: 6, result: { id: 'request' } });
    await act(async () => getByRole(dlg(), 'button', { name: '取消申请', exact: true }).click());
    expect(store.run.mock.calls.at(-1)).toEqual([
      expect.objectContaining({ type: 'sample.request.cancel' }),
      { expectedRevision: 5 },
    ]);

    // 2) Rollback to 4 still keeps monotonic receipt revision 6
    store.workspace = { id: 'workspace', revision: 4 };
    render();
    await act(async () => getByRole(host, 'button', { name: '取消申请', exact: true }).click());
    await act(async () => fireEvent.change(dlg().querySelector('textarea')!, { target: { value: 'mono' } }));
    store.run.mockResolvedValueOnce({ result: { id: 'request' } });
    await act(async () => getByRole(dlg(), 'button', { name: '取消申请', exact: true }).click());
    expect(store.run.mock.calls.at(-1)).toEqual([
      expect.objectContaining({ type: 'sample.request.cancel' }),
      { expectedRevision: 6 },
    ]);

    // 3) revision === 0 boundary on fresh workspace + consumed 0 omitted on same rev 0
    store.workspace = { id: 'ws-zero', revision: 0 };
    render();
    await act(async () => getByRole(host, 'button', { name: '取消申请', exact: true }).click());
    await act(async () => fireEvent.change(dlg().querySelector('textarea')!, { target: { value: 'zero' } }));
    store.run.mockResolvedValueOnce({ result: { id: 'request' } });
    await act(async () => getByRole(dlg(), 'button', { name: '取消申请', exact: true }).click());
    expect(store.run.mock.calls.at(-1)).toEqual([
      expect.objectContaining({ type: 'sample.request.cancel' }),
      { expectedRevision: 0 },
    ]);

    await act(async () => getByRole(host, 'button', { name: '取消申请', exact: true }).click());
    await act(async () => fireEvent.change(dlg().querySelector('textarea')!, { target: { value: 'after-zero' } }));
    store.run.mockResolvedValueOnce({ result: { id: 'request' } });
    await act(async () => getByRole(dlg(), 'button', { name: '取消申请', exact: true }).click());
    expect(store.run.mock.calls.at(-1)).toHaveLength(1);

    // 4) Workspace switch closes open dialog
    store.workspace = { id: 'ws-open', revision: 2 };
    render();
    await act(async () => getByRole(host, 'button', { name: '取消申请', exact: true }).click());
    expect(queryByRole(document.body, 'dialog', { name: /取消索样 SR-1/ })).not.toBeNull();
    store.workspace = { id: 'ws-other', revision: 9 };
    render();
    expect(queryByRole(document.body, 'dialog', { name: /取消索样 SR-1/ })).toBeNull();
  } finally {
    store.workspace = { id: 'workspace', revision: 1 };
  }
});

it('W5-C: preserves customer and order Select labels in create dialog under en-US', async () => {
  const { ensureEnglishCatalogue, setInterfaceLanguage } = await import('../../../../../services/interfaceLanguage');
  const s = store.state!;
  s.customers = [{ id: 'cust-pl', name: '保存', code: 'C-PL' } as any];
  s.orders = [{ id: 'ord-pl', code: 'SO-PL', customer: '状态', customerId: 'cust-pl' } as any];
  try {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    render();
    const createBtn = host.querySelector<HTMLButtonElement>('button[data-variant="primary"]')!;
    expect(createBtn).toBeTruthy();
    await act(async () => createBtn.click());
    const allTexts = [...document.body.querySelectorAll<HTMLSelectElement>('select')].flatMap(sel => [...sel.options].map(o => o.textContent || ''));
    expect(allTexts).toContain('保存');
    expect(allTexts).not.toContain('Save');
    expect(allTexts.some(t => t.includes('SO-PL') && t.includes('状态'))).toBe(true);
    expect(allTexts.some(t => t.includes('SO-PL') && t.includes('Status'))).toBe(false);
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});
