// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {MARKET_PAGES} from './MarketPages';
import {productReferences} from './ProductParts';
import {Nav} from '../../nav';
import {bindBusinessClock} from '../../runtime/businessClock';
import {ensureEnglishCatalogue,setInterfaceLanguage,uiText} from '../../../../../services/interfaceLanguage';
import {createMistState,type MistContext} from '../../../../../server/src/shared/mistWorkspace';
import {createMarketState,applyMarketCommand} from '../../../../../server/src/shared/mistMarket';
const bridge=vi.hoisted(()=>({current:null as any}));
const access=vi.hoisted(()=>({denied:new Set<string>()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>bridge.current}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:{id:'sales'},hasPermission:(permission:string)=>!access.denied.has(permission),hasRole:()=>false,canAccessView:()=>true}); return { useMistSession, useOptionalMistSession: useMistSession }; });
let host:HTMLDivElement,root:Root|undefined;const go=vi.fn();
const base={season:'AW26',supplierId:'',supplierCode:'',composition:'',specification:'',color:'',cost:'0',sourceDevId:'',sourceVersionId:''};
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;go.mockReset();let next=0;const ctx:MistContext={id:()=>`p-${++next}`,actorName:'业务员',now:'2026-10-13T00:00:00.000Z'};const state:any=createMistState(ctx,'empty');state.market=createMarketState(ctx,state);state.customers=[{id:'c1',name:'现有客户',code:'C1',country:'',city:'',industry:'',owner:'业务员',grade:'',currency:'EUR',terms:'',incoterm:'',categories:'',creditLimit:0,since:''},{id:'c2',name:'第二客户',code:'C2',country:'',city:'',industry:'',owner:'业务员',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:''}];
 applyMarketCommand(state,{type:'market.product.save',payload:{input:{...base,sku:'FAB-01',name:'羊毛斜纹',category:'fabric',supplierCode:'SUP-9',unit:'米',currency:'EUR',cost:'1.80',refPrice:'2.35',specs:{weight:'280',width:'148',weave:'斜纹'},customerCodes:[{customerId:'c1',code:'CUST-77'}]}}},ctx);
 applyMarketCommand(state,{type:'market.product.save',payload:{input:{...base,sku:'GAR-01',name:'羊毛大衣',category:'garment',unit:'件',currency:'USD'}}},ctx);
 applyMarketCommand(state,{type:'market.product.save',payload:{input:{...base,sku:'TRM-01',name:'牛角扣',category:'trimming',unit:'个',currency:'USD'}}},ctx);
 state.orders=[{id:'o1',code:'SO-2026-001',type:'fabric',customerId:'c1',customer:'现有客户',season:'AW26',lines:1,qty:100,amount:235,currency:'EUR',due:'2026-12-01',progress:0,state:'生产中',tone:'accent',owner:'业务员',img:{},checklist:[],handoffAt:null,createdAt:'2026-10-10T00:00:00.000Z',updatedAt:'2026-10-10T00:00:00.000Z'}];state.orderLines=[{id:'l1',orderId:'o1',name:'羊毛斜纹',style:'fab-01',img:{},qty:100,unit:'米',price:2.35,made:0,qc:0}];
 bridge.current={state,loading:false,saving:false,error:'',pending:null,pendingCreate:null,run:vi.fn(async()=>({requestId:'req-1',revision:1,result:{id:'saved'}})),uploadFile:vi.fn(),downloadFile:vi.fn(),refresh:vi.fn(),fileUrl:()=>''};});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();document.body.innerHTML='';access.denied.clear();});
async function mount(view:string,id?:string,section?:string,detail?:'full'){host=document.createElement('div');document.body.append(host);root=createRoot(host);const Page=MARKET_PAGES[view];await act(async()=>root!.render(<Nav.Provider value={{route:{view,id,section,detail},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><Page/></Nav.Provider>));}
const button=(label:string)=>[...document.body.querySelectorAll('button')].find(b=>b.textContent?.trim()===label) as HTMLButtonElement|undefined;
async function click(label:string){const b=button(label);expect(b,label).toBeTruthy();await act(async()=>b!.click());}
async function fill(e:HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement,value:string){await act(async()=>{const proto=e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value')!.set!.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));if(e.tagName==='SELECT')e.dispatchEvent(new Event('change',{bubbles:true}));});}
const product=(sku:string)=>bridge.current.state.market.products.find((p:any)=>p.sku===sku);
describe('数字档案 product archive',()=>{
 it('leaves customer choice open when several customers reference the source product',async()=>{
  const p=product('FAB-01');p.customerCodes.push({customerId:'c2',code:'SECOND'});
  await mount('products',p.id,undefined,'full');await click('再次开发');
  expect(go).toHaveBeenLastCalledWith('development/new','product:'+p.id,{section:'fabric'});
 });
 it('uses the real development command permission for the follow-up entry',async()=>{
  access.denied.add('development:write');const p=product('FAB-01');await mount('products',p.id,undefined,'full');expect(button('再次开发')!.disabled).toBe(false);await click('再次开发');expect(go).toHaveBeenLastCalledWith('development/new','product:'+p.id,{section:'fabric',customerId:'c1'});
 });
 it('keeps the development entry unavailable without product write permission',async()=>{
  access.denied.add('products:write');await mount('products',product('FAB-01').id,undefined,'full');expect(button('再次开发')!.disabled).toBe(true);
 });
 it('switches fabric / garment / trimming and shows per-row unit and reference price without totals',async()=>{await mount('products');const text=host.textContent||'';expect(text).toMatch(/面料\s*1/);expect(text).toMatch(/成衣\s*1/);expect(text).toMatch(/辅料\s*1/);expect(text).toContain('EUR 2.35 / 米');expect(text).toContain('参考价未登记 · 件');expect(text).toContain('280 g/m² · 148 cm · 斜纹');expect(text).toContain('1 个客户编码');expect(text).not.toMatch(/合计|总计/);
  const fabricTab=[...host.querySelectorAll('button')].find(b=>b.textContent?.startsWith('面料'))!;await act(async()=>fabricTab.click());expect(host.textContent).toContain('羊毛斜纹');expect(host.textContent).not.toContain('羊毛大衣');});
 it('shows specs, customer codes, references with their basis, and routes follow-up actions with the exact product',async()=>{bridge.current.state.market.quotations=[{id:'q1',code:'QT-001',customerId:'c1',currency:'EUR',season:'AW26',validUntil:'2026-12-01',deliveryTerms:'FOB',paymentTerms:'T/T',status:'Sent',lines:[{id:'ql',productId:product('FAB-01').id,sourceDevId:'',sourceVersionId:'',name:'羊毛斜纹',style:'FAB-01',specification:'',qty:'10',unit:'米',price:'2.35',cost:'1.80',amount:'23.50'}],total:'23.50',deliveryEvidence:'',responseEvidence:'',approval:null,convertedOrderId:null,fileIds:[],note:'',createdAt:'2026-10-11T00:00:00.000Z',updatedAt:'2026-10-11T00:00:00.000Z'}];
  const p=product('FAB-01');await mount('products',p.id,undefined,'full');const text=host.textContent||'';expect(text).toContain('面料规格');expect(text).toContain('280 g/m²');expect(text).toContain('CUST-77');expect(text).toContain('手工建档');expect(text).toContain('QT-001');expect(text).toContain('SO-2026-001');expect(text).toContain('按款号匹配，请核对');
  await click('复购下单');expect(go).toHaveBeenLastCalledWith('orders/new','product:'+p.id,{section:'fabric',customerId:'c1'});await click('加入报价');expect(go).toHaveBeenLastCalledWith('quotations',undefined,{section:'product:'+p.id});await click('再次开发');expect(go).toHaveBeenLastCalledWith('development/new','product:'+p.id,{section:'fabric',customerId:'c1'});});
 it('shows the source version R2-B with 需关注 and its QC opinion, and opens that exact version',async()=>{const st=bridge.current.state;st.devs.push({id:'dev-r',code:'DEV-R',name:'来源开发',versionIds:['ver-r2b'],values:{}});st.versions.push({id:'ver-r2b',devId:'dev-r',label:'R2-B',factory:'B厂',qc:{result:'conditional',reviewer:'QC 甲',reviewedAt:'2026-10-13T00:00:00.000Z',report:'QC-R2B',opinion:'袖口略紧，量产前确认'},confirmations:[]});
  applyMarketCommand(st,{type:'market.product.save',payload:{input:{...base,sku:'GAR-R2B',name:'来源大衣',category:'garment',unit:'件',currency:'USD',sourceDevId:'dev-r',sourceVersionId:'ver-r2b'}}},{id:()=>'p-r2b',actorName:'业务员',now:'2026-10-13T00:00:00.000Z'});
  const p=product('GAR-R2B');p.createdAt='2026-10-28T16:48:19.000Z';await mount('products',p.id,undefined,'full');const chain=host.querySelector('[aria-label="来源链"]')!.textContent||'';expect(chain).toContain('DEV-R');expect(chain).toContain('R2-B');expect(chain).toContain('有保留通过 · 需关注');expect(chain).toContain('QC 意见：袖口略紧，量产前确认');expect(chain).toContain('2026-10-29 建档');expect(chain).not.toContain('2026-10-28');
  await click('打开准确开发版本');expect(go).toHaveBeenCalledWith('development/detail','dev-r',{versionId:'ver-r2b'});});
 it('routes trimmings to procurement purchase and RFQ instead of development or reorder',async()=>{const p=product('TRM-01');await mount('products',p.id,undefined,'full');expect(button('再次开发')).toBeFalsy();expect(button('复购下单')).toBeFalsy();expect(button('加入报价')!.disabled).toBe(false);go.mockClear();button('采购下单')!.click();expect(go).toHaveBeenCalledWith('procurement',undefined,{section:'trim:'+p.id});});
 it('edits the customer code table through one product save command and blocks empty codes',async()=>{const p=product('FAB-01');await mount('products',p.id,undefined,'full');const edit=document.querySelector('[aria-label="客户编码表"] button') as HTMLButtonElement;expect(edit.textContent).toBe('编辑');await act(async()=>edit.click());await click('添加客户编码');const inputs=[...document.body.querySelectorAll('input[aria-label="客户编码"]')] as HTMLInputElement[];expect(inputs).toHaveLength(2);await click('保存');expect(bridge.current.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('请填写每个客户的编码');
  await fill(inputs[1],' B-02 ');await click('保存');expect(bridge.current.run).toHaveBeenCalledTimes(1);const c=bridge.current.run.mock.calls[0][0];expect(c.type).toBe('market.product.save');expect(c.payload.id).toBe(p.id);expect(c.payload.input.customerCodes).toEqual([{customerId:'c1',code:'CUST-77'},{customerId:'c2',code:'B-02'}]);expect(c.payload.input.specs).toEqual(p.specs);});
 it('opens a quotation draft seeded with the exact product, its currency and reference price',async()=>{bridge.current.state.customers[0].currency='GBP';const p=product('FAB-01');await mount('quotations',undefined,'product:'+p.id);const val=(l:string)=>(host.querySelector(`[aria-label="${l}"]`) as HTMLInputElement).value;expect(val('币种')).toBe('EUR');
  for(const [l,v] of [['有效期','2026-12-01'],['贸易术语','FOB'],['付款条件','T/T 30% 定金，70% 发货前付清']]){await fill(host.querySelector(`[aria-label="${l}"]`) as HTMLInputElement,v);}await click('下一步');expect(val('条目1来源')).toBe('p:'+p.id);expect(val('条目1单价')).toBe('2.35');expect(val('条目1单位')).toBe('米');expect(val('条目1款号')).toBe('FAB-01');});
});
it('cuts out only the primary product image, lets supplementary images be promoted and appends multiple uploads',async()=>{
 const p=product('FAB-01');p.fileIds=['photo-a','photo-b','spec'];
 bridge.current.state.files=[{id:'photo-a',name:'正面.png',mimeType:'image/png'},{id:'photo-b',name:'细节.png',mimeType:'image/png'},{id:'spec',name:'规格.pdf',mimeType:'application/pdf'}];
 bridge.current.fileUrl=(file:{id:string})=>'/private/'+file.id;
 const fetcher=vi.fn().mockResolvedValue({ok:true,blob:async()=>new Blob(['image'])});vi.stubGlobal('fetch',fetcher);
 const originalCreate=URL.createObjectURL,originalRevoke=URL.revokeObjectURL;
 URL.createObjectURL=vi.fn(()=>'blob:gallery');URL.revokeObjectURL=vi.fn();
 try{
  await mount('products',p.id,undefined,'full');
  expect(fetcher).toHaveBeenCalledWith('/private/photo-a?preview=cutout-display',expect.anything());
  await click('补充图 1 · 细节.png');expect(fetcher).toHaveBeenCalledWith('/private/photo-b?preview=display',expect.anything());expect(fetcher).not.toHaveBeenCalledWith('/private/photo-b?preview=cutout-display',expect.anything());
  expect(host.textContent).toContain('主图');expect(host.textContent).toContain('补充图');
  await click('设为主图');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.attachment.set',payload:{kind:'product',id:p.id,fileIds:['photo-b','photo-a','spec']}}));bridge.current.run.mockClear();
  bridge.current.uploadFile.mockResolvedValueOnce({id:'new-a'}).mockResolvedValueOnce({id:'new-b'});
  const input=host.querySelector<HTMLInputElement>('input[type=file]')!;expect(input.multiple).toBe(true);
  Object.defineProperty(input,'files',{configurable:true,value:[new File(['a'],'new-a.png',{type:'image/png'}),new File(['b'],'new-b.png',{type:'image/png'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  expect(bridge.current.uploadFile).toHaveBeenCalledTimes(2);
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.attachment.set',payload:{kind:'product',id:p.id,fileIds:['photo-a','photo-b','spec','new-a','new-b']}}));
 }finally{vi.unstubAllGlobals();URL.createObjectURL=originalCreate;URL.revokeObjectURL=originalRevoke;}
});

it('W29: allows future-scheduled paused suppliers in ProductSources and renders leadDays in en-US without raw Chinese', async () => {
  try {
    bindBusinessClock({ mode: 'fixed', at: '2026-10-14T04:00:00.000Z', timezone: 'Asia/Shanghai' });
    const st = bridge.current.state;
    st.market.suppliers.push(
      { id: 'sup-active', code: 'S-1', name: 'Active Mill', type: '面料工厂', capabilities: '织造', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 14, status: 'active', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
      { id: 'sup-future-paused', code: 'S-2', name: 'Future Paused Mill', type: '面料工厂', capabilities: '织造', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 10, status: 'paused', statusFrom: '2026-10-20', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
      { id: 'sup-blocked-now', code: 'S-3', name: 'Blocked Mill', type: '面料工厂', capabilities: '织造', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 10, status: 'blocked', statusFrom: '2026-10-14', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
    );
    const p = product('FAB-01');
    p.sources = [{ supplierId: 'sup-active', supplierCode: 'M-1', price: '18.5', currency: 'EUR', moq: '300', leadDays: 14 }];

    await mount('products', p.id, undefined, 'full');
    const sourceSec = host.querySelector('[aria-label="供应来源"]') as HTMLElement;
    await act(async () => [...sourceSec.querySelectorAll('button')].find(b => b.textContent?.trim() === '添加')!.click());
    const select = document.body.querySelector('[role="dialog"] select') as HTMLSelectElement;
    const optionValues = [...select.options].map(o => o.value);
    expect(optionValues).toContain('sup-future-paused');
    expect(optionValues).not.toContain('sup-blocked-now');
    await click('取消');

    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    const termsText = host.querySelector('[aria-label="Supply Sources"]')?.textContent || host.textContent || '';
    expect(termsText).toContain('14 days');
    expect(termsText).not.toContain('14 天');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
    bindBusinessClock(undefined);
  }
});

it('W149: CustomerCodeDialog and non-trim ProductSources lock opened expectedRevision (incl. 0, bump, retry, consumed, and scope switch)', async () => {
  const st = bridge.current.state;
  st.market.suppliers.push(
    { id: 'sup-149', code: 'S-149', name: '精纺厂', type: '面料工厂', capabilities: '织造', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 10, status: 'active', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
  );
  const p = product('FAB-01');
  p.sources = [{ supplierId: 'sup-149', supplierCode: 'M-149', price: '12', currency: 'EUR', moq: '100', leadDays: 10 }];
  bridge.current.workspace = { id: 'ws-pp149', revision: 0 };
  bridge.current.run.mockReset();

  await mount('products', p.id, undefined, 'full');
  const rerender = async () => {
    const Page = MARKET_PAGES.products;
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'products', id: p.id, detail: 'full' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
  };

  // 1) CustomerCodeDialog captures revision 0 at mount across bump to 5, retains on failure retry
  await act(async () => (host.querySelector('[aria-label="客户编码表"] button') as HTMLButtonElement).click());
  bridge.current.workspace = { id: 'ws-pp149', revision: 5 };
  await rerender();
  bridge.current.run.mockRejectedValueOnce(new Error('版本冲突'));
  await click('保存');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'market.product.save', payload: expect.objectContaining({ id: p.id }) }),
    { expectedRevision: 0 },
  );
  expect(document.body.querySelector('[role="dialog"]')).toBeTruthy();
  bridge.current.run.mockResolvedValueOnce({ requestId: 'r2', result: { id: p.id } });
  await click('保存');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'market.product.save', payload: expect.objectContaining({ id: p.id }) }),
    { expectedRevision: 0 },
  );
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();

  // 2) non-trim ProductSources save locks revision 5 across bump to 9 (no receipt.revision -> marks 5 consumed)
  bridge.current.workspace = { id: 'ws-pp149', revision: 5 };
  await rerender();
  await click('更新报价');
  bridge.current.workspace = { id: 'ws-pp149', revision: 9 };
  await rerender();
  bridge.current.run.mockResolvedValueOnce({ requestId: 'r3', result: {} });
  await click('保存');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'market.product.source.save', payload: expect.objectContaining({ productId: p.id, supplierId: 'sup-149' }) }),
    { expectedRevision: 5 },
  );

  // Same revision 9 (> 5) sends 9 on remove
  await click('移除');
  const remDlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
  await fill(remDlg.querySelector('textarea') as any, '淘汰供应商');
  bridge.current.run.mockResolvedValueOnce({ requestId: 'r4', result: {} });
  await act(async () => [...remDlg.querySelectorAll('button')].find(b => b.textContent?.trim() === '移除')!.click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'market.product.source.remove', payload: expect.objectContaining({ productId: p.id, supplierId: 'sup-149', reason: '淘汰供应商' }) }),
    { expectedRevision: 9 },
  );

  // Workspace switch closes open CustomerCodeDialog
  await act(async () => (host.querySelector('[aria-label="客户编码表"] button') as HTMLButtonElement).click());
  expect(document.body.querySelector('[role="dialog"]')).toBeTruthy();
  bridge.current.workspace = { id: 'ws-pp-other', revision: 1 };
  await rerender();
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
});

it('W149-R2 B5/SF2: shares revLock between CustomerCodeDialog and ProductSources across lagging workspace.revision and closes on product switch', async () => {
  const st = bridge.current.state;
  st.market.suppliers.push(
    { id: 'sup-b5', code: 'S-B5', name: '共享锁厂', type: '面料工厂', capabilities: '织造', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'active', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
  );
  const p = product('FAB-01');
  const other = product('GAR-01');
  p.sources = [{ supplierId: 'sup-b5', supplierCode: 'M-B5', price: '10', currency: 'EUR', moq: '50', leadDays: 7 }];
  bridge.current.workspace = { id: 'ws-b5', revision: 5 };
  bridge.current.run.mockReset();

  const renderProduct = async (id: string) => {
    const Page = MARKET_PAGES.products;
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'products', id, detail: 'full' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
  };
  await mount('products', p.id, undefined, 'full');

  // 1) Save CustomerCodeDialog at rev 5 with receipt.revision = 6 while workspace.revision lags at 5
  await act(async () => (host.querySelector('[aria-label="客户编码表"] button') as HTMLButtonElement).click());
  bridge.current.run.mockResolvedValueOnce({ requestId: 'r-b5-1', revision: 6, result: { id: p.id } });
  await click('保存');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'market.product.save' }),
    { expectedRevision: 5 },
  );

  // Immediately reopen CustomerCodeDialog while workspace.revision still lags at 5 -> must send expectedRevision: 6
  await act(async () => (host.querySelector('[aria-label="客户编码表"] button') as HTMLButtonElement).click());
  bridge.current.run.mockResolvedValueOnce({ requestId: 'r-b5-2', result: { id: p.id } });
  await click('保存');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'market.product.save' }),
    { expectedRevision: 6 },
  );

  // 2) Revision 6 was consumed without receipt.revision -> immediately open ProductSources and save omits expectedRevision
  await click('更新报价');
  bridge.current.run.mockResolvedValueOnce({ requestId: 'r-b5-3', result: {} });
  await click('保存');
  expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

  // 3) SF2: switching product closes open CustomerCodeDialog
  await act(async () => (host.querySelector('[aria-label="客户编码表"] button') as HTMLButtonElement).click());
  expect(document.body.querySelector('[role="dialog"]')).toBeTruthy();
  await renderProduct(other.id);
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
});

it('W180-D: productReferences formats quotation and order dates in Shanghai time without throwing on bad inputs', () => {
  const st = bridge.current.state;
  const p = product('FAB-01');
  st.market.quotations = [
    { id: 'q-utc', code: 'QT-UTC', customerId: 'c1', currency: 'EUR', season: 'AW26', validUntil: '2026-12-30', deliveryTerms: 'FOB', paymentTerms: 'T/T', status: 'Sent', lines: [{ id: 'ql-1', productId: p.id, sourceDevId: '', sourceVersionId: '', name: '羊毛斜纹', style: 'FAB-01', specification: '', qty: '1', unit: '米', price: '1', cost: '1', amount: '1' }], total: '1', deliveryEvidence: '', responseEvidence: '', approval: null, convertedOrderId: 'o-utc', fileIds: [], note: '', createdAt: '2026-12-20T18:00:00Z', updatedAt: '2026-12-20T18:00:00Z' },
    { id: 'q-bad', code: 'QT-BAD', customerId: 'c1', currency: 'EUR', season: 'AW26', validUntil: '2026-12-30', deliveryTerms: 'FOB', paymentTerms: 'T/T', status: 'Sent', lines: [{ id: 'ql-2', productId: p.id, sourceDevId: '', sourceVersionId: '', name: '羊毛斜纹', style: 'FAB-01', specification: '', qty: '1', unit: '米', price: '1', cost: '1', amount: '1' }], total: '1', deliveryEvidence: '', responseEvidence: '', approval: null, convertedOrderId: 'o-bad', fileIds: [], note: '', createdAt: '', updatedAt: '2026-01-bad' },
  ];
  const orders = [
    { id: 'o-utc', code: 'SO-UTC', createdAt: '2026-12-20T18:00:00Z', state: '生产中' },
    { id: 'o-bad', code: 'SO-BAD', createdAt: '2026-01-bad', state: '生产中' },
    { id: 'o-empty', code: 'SO-EMPTY', createdAt: '', state: '生产中' },
    { id: 'o-cal', code: 'SO-CAL', createdAt: '2026-12-20', state: '生产中' },
  ];
  const orderLines = [
    { orderId: 'o-empty', style: 'fab-01' },
    { orderId: 'o-cal', style: 'fab-01' },
  ];
  const refs = productReferences(p, st.market, orders, orderLines, go);
  const dateOf = (code: string) => refs.find(r => r.code === code)?.date;
  expect(dateOf('QT-UTC')).toBe('2026-12-21');
  expect(dateOf('SO-UTC')).toBe('2026-12-21');
  expect(dateOf('QT-BAD')).toBe('2026-01-ba');
  expect(dateOf('SO-BAD')).toBe('2026-01-ba');
  expect(dateOf('SO-EMPTY')).toBe('');
  expect(dateOf('SO-CAL')).toBe('2026-12-20');
});

it('W4-C P0-4/P0-5/P1-7: masks product source/purchase prices, prevents cost edit deadlock, and locks TrimCatalogDetails revision with preserveLabel', async () => {
  const st = bridge.current.state;
  st.market.suppliers.push(
    { id: 'sup-mask', code: 'S-M', name: '合成供应商', type: '面料工厂', capabilities: '织造', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'active', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
  );
  const fab = product('FAB-01');
  fab.cost = '';
  fab.costMasked = true;
  fab.sources = [{
    supplierId: 'sup-mask',
    supplierCode: 'M-1',
    price: '',
    priceMasked: true,
    currency: 'EUR',
    moq: '100',
    leadDays: 7,
    quoteTerms: { date: '2026-10-10', unit: '米', moqUnit: '米', conditions: '原条件', fileIds: [] },
  }];
  st.fulfillment.purchases = [{
    id: 'po-mask',
    code: 'PO-MASK-1',
    supplierId: 'sup-mask',
    supplier: '合成供应商',
    description: 'FAB-01 羊毛斜纹',
    orderId: 'o1',
    lineId: 'l1',
    quantity: 100,
    unit: '米',
    price: 0,
    priceMasked: true,
    currency: 'EUR',
    state: 'approved',
  }];

  // Deny all cost/procurement-price read permissions, keep products:write
  for (const p of ['procurement:write', 'reports:admin', 'pricing:read', 'sensitive:cost']) access.denied.add(p);

  await mount('products', fab.id, undefined, 'full');
  // P0-4: 更新报价 hidden when source priceMasked; purchase link hides price
  expect(button('更新报价')).toBeUndefined();
  expect(host.textContent).toContain('PO-MASK-1');
  expect(host.textContent).not.toContain('0 EUR/米');
  expect(host.textContent).toContain('已隐藏');

  // P0-5: Editing product with costMasked hides cost input and submits cost: '' without permission deadlock
  await click('编辑');
  for (let i = 0; i < 8 && !button('确认保存'); i++) {
    expect(host.querySelector('[aria-label="参考成本"]')).toBeNull();
    await click('下一步');
  }
  await click('确认保存');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({
    type: 'market.product.save',
    payload: expect.objectContaining({
      id: fab.id,
      input: expect.objectContaining({ cost: '' }),
    }),
  }));
  const sentInput = bridge.current.run.mock.calls.at(-1)![0].payload.input;
  expect('costMasked' in sentInput).toBe(false);

  // P1-7: TrimCatalogDetails uses useRevisionLock + preserveLabel on manufacturer options
  access.denied.clear();
  bridge.current.run.mockClear();
  const trim = product('TRM-01');
  st.market.relations.push({ id: 'rel-maker', name: '订单管理', category: 'Supplier', status: 'active', contacts: [], fileIds: [], aliases: [], customerId: '', supplierId: '', country: 'CN', address: '', note: '', createdAt: '', updatedAt: '' });
  bridge.current.workspace = { id: 'ws-trim-1', revision: 4 };
  await act(async () => root!.unmount());
  host.remove();
  await mount('products', trim.id, undefined, 'full');
  await click('编辑辅料资料');
  // Background revision bump to 9 -> submit MUST still send opened revision 4
  bridge.current.workspace = { id: 'ws-trim-1', revision: 9 };
  const Page = MARKET_PAGES.products;
  await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'products', id: trim.id, detail: 'full' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
  await fill(document.querySelector('[role="dialog"] [aria-label="辅料分类"]') as HTMLSelectElement, 'buttons');
  await click('保存');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'market.product.trimProfile.save' }),
    { expectedRevision: 4 },
  );

  // preserveLabel in en-US preserves dynamic manufacturer name '订单管理'
  try {
    await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
    await click(uiText('编辑辅料资料'));
    const makerSel = document.querySelector(`[role="dialog"] select[aria-label="${uiText('生产厂家')}"]`) as HTMLSelectElement;
    expect(makerSel).toBeTruthy();
    expect([...makerSel.options].map(o => o.textContent)).toContain('订单管理');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});
