// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {getByRole} from '@testing-library/dom';
import {MARKET_PAGES} from './MarketPages';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {Nav} from '../../nav';
import {ExportConfirmHost} from '../../runtime/ExportConfirmHost';
import {createMistState,type MistContext} from '../../../../../server/src/shared/mistWorkspace';
import {createMarketState,applyMarketCommand,type MarketState} from '../../../../../server/src/shared/mistMarket';
const bridge=vi.hoisted(()=>({current:null as any, sessionKey:'fixed-mkt-sess', userId:'sales'}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>bridge.current}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({sessionKey:bridge.sessionKey,user:{id:bridge.userId},hasPermission:()=>true,hasRole:()=>false,canAccessView:()=>true}); return { useMistSession, useOptionalMistSession: useMistSession }; });
let host:HTMLDivElement,root:Root|undefined;const go=vi.fn();
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;bridge.sessionKey='fixed-mkt-sess';bridge.userId='sales';go.mockReset();let next=0;const ctx:MistContext={id:()=>`market-test-${++next}`,actorName:'业务员',now:'2026-10-13T00:00:00.000Z'};const state=createMistState(ctx,'empty');state.market=createMarketState(ctx,state);state.customers=[{id:'c1',name:'现有客户',code:'C1',country:'',city:'',industry:'',owner:'业务员',grade:'',currency:'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:''}];applyMarketCommand(state,{type:'market.product.save',payload:{input:{sku:'P-001',name:'真实羊毛面料',category:'fabric',season:'AW26',supplierId:'',supplierCode:'',composition:'羊毛',specification:'150cm',color:'米色',unit:'米',cost:'0.10',currency:'USD',sourceDevId:'',sourceVersionId:''}}},ctx);bridge.current={state,loading:false,saving:false,error:'',pending:null,pendingCreate:null,run:vi.fn(async()=>({requestId:'req-1',revision:1,result:{id:'saved-quote'}})),uploadFile:vi.fn(),downloadFile:vi.fn(),refresh:vi.fn()};});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();vi.useRealTimers();});
async function mount(view:string,id?:string,section?:string,detail?:'full'){host=document.createElement('div');document.body.append(host);root=createRoot(host);const Page=MARKET_PAGES[view];await act(async()=>root!.render(<Nav.Provider value={{route:{view,id,section,detail:detail??((view==='quotations'||view==='relations')&&id?'full':undefined)},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ExportConfirmHost scope="test"/><Page/></Nav.Provider>));}
async function click(label:string){const button=[...document.body.querySelectorAll('button')].find(b=>b.textContent?.trim()===label);expect(button,label).toBeTruthy();await act(async()=>button!.click());}
async function fill(label:string,value:string){const e=host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement;expect(e,label).toBeTruthy();await act(async()=>{const p=e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value')!.set!.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));});}
async function completeQuote(){await click('新建报价');await fill('有效期','2026-12-01');await fill('贸易术语','FOB');await fill('贸易术语指定地点','上海');await fill('付款条件','T/T 30% 定金，70% 发货前付清');await click('下一步');await fill('条目1来源','p:'+bridge.current.state.market.products[0].id);await fill('条目1数量','3');await click('下一步');}
async function reroute(view:string,id?:string,section?:string,detail?:'full'){const Page=MARKET_PAGES[view];await act(async()=>root!.render(<Nav.Provider value={{route:{view,id,section,detail:detail??((view==='quotations'||view==='relations')&&id?'full':undefined)},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><ExportConfirmHost scope="test"/><Page/></Nav.Provider>));}
function routeQuote(id:string){const p=bridge.current.state.market.products[0];return {id,code:'QT-'+id,customerId:'c1',currency:'USD',season:'AW26',validUntil:'2026-12-01',deliveryTerms:'FOB',paymentTerms:'T/T',status:'Draft',lines:[{id:'line-'+id,productId:p.id,sourceDevId:'',sourceVersionId:'',name:p.name,style:p.sku,specification:'150cm',qty:'1',unit:'米',price:'1.00',cost:'0.10',amount:'1.00',costBasis:'product'}],total:'1.00',deliveryEvidence:'',responseEvidence:'',approval:null,convertedOrderId:null,fileIds:[],note:'原备注-'+id,createdAt:'',updatedAt:''};}
function sectionFixture(kind:string){
 const market=bridge.current.state.market;
 market.suppliers=[{id:'surface-supplier',code:'SUP-S',name:'分区供应商',type:'成衣',country:'中国',address:'实际地址',capabilities:'打样',capacity:12,capacityUnit:'件',leadDays:7,status:'active',blockReason:'',contacts:[],fileIds:[],note:'实际备注',createdAt:'',updatedAt:''}];
 market.relations=[{id:'surface-relation',name:'分区组织',category:'Partner',country:'中国',address:'实际地址',aliases:[],contacts:[],status:'active',customerId:'',supplierId:'',fileIds:[],note:'实际备注',createdAt:'',updatedAt:''}];
 market.seasons=[{id:'surface-season',code:'AW26',name:'分区季节',startDate:'2026-01-01',endDate:'2026-12-31',status:'Active',milestones:[],review:null,fileIds:[],note:'实际备注',createdAt:'',updatedAt:''}];
 market.trends=[{id:'surface-trend',name:'分区趋势',type:'fabric',seasonId:'surface-season',source:'实际展会',productIds:[],fileIds:[],note:'实际备注',createdAt:'',updatedAt:''}];
 market.shows=[{id:'surface-show',name:'分区展会',location:'上海',seasonId:'surface-season',startDate:'2026-10-01',endDate:'2026-10-02',booth:'A1',attendees:'业务员',cost:'0',currency:'USD',status:'Completed',fileIds:[],note:'实际备注',createdAt:'',updatedAt:''}];
 market.leads=[{id:'surface-lead',name:'分区联系人',company:'已知公司',source:'show',parentId:'surface-show',status:'New',customerId:'',email:'',phone:'',demand:'面料采购',followUpDate:'',estimatedValue:'0',actualValue:'0',currency:'USD',convertedAt:null,fileIds:[],note:'实际备注',createdAt:'',updatedAt:''}];
 market.lookbooks=[{id:'surface-lookbook',name:'分区画册',customerId:'c1',productIds:[],status:'Draft',preparedAt:null,snapshots:[],fileIds:[],note:'实际备注',createdAt:'',updatedAt:''}];
 const target:Record<string,{view:string;id:string;section?:string;cards:number}>={product:{view:'products',id:market.products[0].id,cards:3},supplier:{view:'suppliers',id:'surface-supplier',cards:3},relation:{view:'relations',id:'surface-relation',cards:3},trend:{view:'seasons',id:'surface-trend',section:'trends',cards:2},show:{view:'seasons',id:'surface-show',section:'shows',cards:2},season:{view:'seasons',id:'surface-season',cards:2},lead:{view:'seasons',id:'surface-lead',section:'show-leads:surface-show',cards:3},lookbook:{view:'marketing',id:'surface-lookbook',section:'lookbooks',cards:2}};
 return target[kind];
}
describe('Market explicit detail sections',()=>{
 it.each(['product','lookbook'])('keeps %s facts, attachments and history in independent sibling cards',async kind=>{
  const target=sectionFixture(kind);await mount(target.view,target.id,target.section,'full');
  const region=host.querySelector('[data-detail-surface="sections"]')!;expect(region).not.toBeNull();
  expect(region.closest('.mist-card')).toBeNull();expect([...region.children].filter(element=>element.classList.contains('mist-card'))).toHaveLength(target.cards);
  const cards=[...region.querySelectorAll('.mist-card')];
  const attachments=cards.find(card=>card.querySelector('.mist-h2')?.textContent==='附件与凭据');expect(attachments?.parentElement).toBe(region);
  if(target.cards===3){const history=cards.find(card=>card.querySelector('.mist-h2')?.textContent==='操作记录');expect(history?.parentElement).toBe(region);}
  expect(bridge.current.run).not.toHaveBeenCalled();
 });
 it.each(['product','lookbook'])('keeps the %s quick preview to a summary without nested cards',async kind=>{
  const target=sectionFixture(kind);await mount(target.view,target.id,target.section);
  const preview=host.querySelector('[data-module-detail]')!;expect(host.querySelector('[data-detail-surface="sections"]')).toBeNull();
  // T2 quick preview is a summary: no nested cards, attachments or history; those stay on the full record.
  expect(preview.closest('aside.mist-preview')).not.toBeNull();expect(preview.querySelectorAll('.mist-card')).toHaveLength(0);
  expect(preview.textContent).not.toContain('附件与凭据');expect(preview.textContent).not.toContain('操作记录');expect(preview.querySelector('.mist-facts')).not.toBeNull();
  await reroute(target.view,target.id,target.section,'full');const full=host.querySelector('[data-detail-surface="sections"]')!;
  expect([...full.children].filter(element=>element.classList.contains('mist-card'))).toHaveLength(target.cards);
 });
});
describe('Mist market screens',()=>{
 it('retains the requested marketing lead tab during read failure without showing empty campaigns',async()=>{
  const original=bridge.current.state;
  bridge.current.state=null;
  bridge.current.error='市场工作区未能读取';
  await mount('marketing',undefined,'leads');
  expect(host.textContent).toContain('全部线索');
  expect(host.textContent).not.toContain('尚无营销活动');
  expect(host.querySelector('[aria-label="营销活动列表"]')).toBeNull();
  expect(host.querySelector('[aria-label="全部线索"]')).toBeNull();
  await click('重试');
  expect(bridge.current.refresh).toHaveBeenCalledTimes(1);
  bridge.current.state=original;
  bridge.current.error='';
  await reroute('marketing',undefined,'leads');
  expect(host.querySelector('[aria-label="全部线索"]')).toBeTruthy();
  expect(go).not.toHaveBeenCalled();
 });
 it('hands a new quotation focus to its customer and preserves focus while editing terms',async()=>{
  await mount('quotations');await click('新建报价');expect(document.activeElement).toBe(getByRole(host,'combobox',{name:'客户'}));
  const place=host.querySelector('[aria-label="贸易术语指定地点"]') as HTMLInputElement;place.focus();await fill('贸易术语指定地点','上海');expect(document.activeElement).toBe(place);expect(bridge.current.run).not.toHaveBeenCalled();
 });
 it('carries the exact development customer into a product quotation and saves that customer',async()=>{
  const state=bridge.current.state,product=state.market.products[0];
  state.customers.push({...state.customers[0],id:'c2',name:'来源客户'});
  state.devs.push({id:'source-dev',customerId:'c2'} as any);product.sourceDevId='source-dev';product.season='AW27';
  product.specs={...product.specs,style:'CC-JK4182'};
  await mount('quotations',undefined,'product:'+product.id);
  expect((host.querySelector('[aria-label="客户"]') as HTMLSelectElement).value).toBe('c2');
  expect((host.querySelector('[aria-label="季节"]') as HTMLInputElement).value).toBe('AW27');
  await fill('有效期','2026-12-01');await fill('贸易术语','FOB');await fill('贸易术语指定地点','上海');await fill('付款条件','T/T 30% 定金，70% 发货前付清');
  await click('下一步');await click('下一步');await click('保存报价草稿');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.quotation.save',payload:expect.objectContaining({input:expect.objectContaining({customerId:'c2',lines:[expect.objectContaining({productId:product.id,style:'CC-JK4182'})]})})}));
 });
 it.each([false,true])('uses only an unambiguous customer-code reference for a product without a development (%s)',async unique=>{
  const state=bridge.current.state,product=state.market.products[0];
  state.customers.push({...state.customers[0],id:'c2',name:'第二客户'});
  product.customerCodes=unique?[{customerId:'c2',code:'CUSTOMER-2'}]:[{customerId:'c1',code:'CUSTOMER-1'},{customerId:'c2',code:'CUSTOMER-2'}];
  await mount('quotations',undefined,'product:'+product.id);
  expect((host.querySelector('[aria-label="客户"]') as HTMLSelectElement).value).toBe(unique?'c2':'');
  expect(bridge.current.run).not.toHaveBeenCalled();
 });
 it('leaves an unverified zero product cost blank in the quotation',async()=>{
  const product=bridge.current.state.market.products[0];product.cost='0';
  await mount('quotations',undefined,'product:'+product.id);
  await fill('客户','c1');await fill('有效期','2026-12-01');await fill('贸易术语','FOB');await fill('贸易术语指定地点','上海');await fill('付款条件','T/T 30% 定金，70% 发货前付清');await click('下一步');
  expect((host.querySelector('[aria-label="条目1成本"]') as HTMLInputElement).value).toBe('');
 });
 it('shows unverified product cost without presenting a zero cost estimate',async()=>{
  const product=bridge.current.state.market.products[0];product.cost='0';
  await mount('products',product.id,undefined,'full');
  expect(host.textContent).toContain('参考成本');expect(host.textContent).toContain('待核实');
  expect(host.textContent).not.toContain('USD 0');expect(host.textContent).not.toContain('第一张图片是主图');
  expect(bridge.current.run).not.toHaveBeenCalled();
 });

 it('shows merged relation processing history under its original entity ids without including unrelated records',async()=>{
  const target=sectionFixture('relation'),state=bridge.current.state;
  state.market.relations[0].mergedRelationIds=['old-supplier-relation'];
  state.events=[{id:'old',entityType:'relation',entityId:'old-supplier-relation',actor:'采购员',at:'2026-10-13T00:00:00Z',text:'原供应商冻结依据',fileIds:[]},{id:'survivor',entityType:'relation',entityId:target.id,actor:'业务员',at:'2026-10-14T00:00:00Z',text:'已合并供应商身份',fileIds:[]},{id:'other',entityType:'relation',entityId:'unrelated',actor:'业务员',at:'2026-10-14T00:00:00Z',text:'其它组织保密记录',fileIds:[]}];
  await mount(target.view,target.id);
  expect(host.textContent).toContain('原供应商冻结依据');expect(host.textContent).toContain('已合并供应商身份');expect(host.textContent).not.toContain('其它组织保密记录');
  expect(state.events[0].entityId).toBe('old-supplier-relation');expect(bridge.current.run).not.toHaveBeenCalled();
 });
 it('offers future supplier suspensions for a new product but excludes suppliers already unavailable in Shanghai',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-10-13T16:30:00Z'));
  const base={type:'面料贸易',country:'CN',address:'',capabilities:'面料',capacity:100,capacityUnit:'米',leadDays:7,blockReason:'待核实',contacts:[],fileIds:[],note:'',createdAt:'',updatedAt:''};
  bridge.current.state.market.suppliers=[{...base,id:'future-paused',code:'FP',name:'明天暂停',status:'paused',statusFrom:'2026-10-15'},{...base,id:'future-blocked',code:'FB',name:'明天停用',status:'blocked',statusFrom:'2026-10-15'},{...base,id:'paused',code:'P',name:'今天已暂停',status:'paused',statusFrom:'2026-10-14'},{...base,id:'blocked',code:'B',name:'已停用',status:'blocked',statusFrom:'2026-10-13'}];
  await mount('products');await click('新建');await fill('公司产品编码','P-NEW');await fill('名称','新产品');
  for(let step=0;step<4&&!host.querySelector('select[aria-label="供应商"]');step++)await click('下一步');
  const supplier=host.querySelector('select[aria-label="供应商"]') as HTMLSelectElement;expect(supplier).toBeTruthy();
  expect([...supplier.options].map(option=>option.value)).toEqual(['','future-paused','future-blocked']);expect(bridge.current.run).not.toHaveBeenCalled();
 });
 it('preserves an unavailable supplier on an existing product edit with its reason',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-10-13T16:30:00Z'));
  const product=bridge.current.state.market.products[0];product.supplierId='blocked';
  bridge.current.state.market.suppliers=[{id:'blocked',code:'B',name:'原供应商',type:'面料贸易',country:'CN',address:'',capabilities:'面料',capacity:100,capacityUnit:'米',leadDays:7,status:'blocked',statusFrom:'2026-10-14',blockReason:'交付整改',contacts:[],fileIds:[],note:'',createdAt:'',updatedAt:''}];
  await mount('products',product.id);await click('编辑');
  for(let step=0;step<4&&!host.querySelector('select[aria-label="供应商"]');step++)await click('下一步');
  const supplier=host.querySelector('select[aria-label="供应商"]') as HTMLSelectElement;expect(supplier).toBeTruthy();expect(supplier.value).toBe('blocked');
  expect(supplier.selectedOptions[0].textContent).toContain('已停用');expect(host.textContent).toContain('交付整改');expect(bridge.current.run).not.toHaveBeenCalled();
 });
 it('exports exactly the six market entry points',()=>expect(Object.keys(MARKET_PAGES).sort()).toEqual(['marketing','products','quotations','relations','seasons','suppliers']));
 it('builds a quotation from an actual product with exact decimal strings and navigates only using its receipt',async()=>{await mount('quotations');await completeQuote();expect(host.textContent).toContain('0.30');await click('保存报价草稿');expect(bridge.current.run).toHaveBeenCalledTimes(1);expect(bridge.current.run).toHaveBeenCalledWith({type:'market.quotation.save',payload:{id:undefined,input:expect.objectContaining({customerId:'c1',lines:[expect.objectContaining({productId:bridge.current.state.market.products[0].id,name:'真实羊毛面料',qty:'3',price:'0.10'})]})}});expect(go).toHaveBeenCalledWith('quotations','saved-quote');});
 it('records the quotation exchange rate on the version for foreign-currency quotes and rejects malformed rates',async()=>{await mount('quotations');await click('新建报价');await fill('有效期','2026-12-01');await fill('贸易术语','FOB');await fill('贸易术语指定地点','上海');await fill('付款条件','T/T 30% 定金，70% 发货前付清');await fill('报价汇率','7.1234567');await click('下一步');expect(host.textContent).toContain('报价汇率须为正数');await fill('报价汇率','7.10');await click('下一步');await fill('条目1来源','p:'+bridge.current.state.market.products[0].id);await fill('条目1数量','3');await click('下一步');expect(host.textContent).toContain('= 7.10 CNY');await click('保存报价草稿');expect(bridge.current.run).toHaveBeenCalledWith({type:'market.quotation.save',payload:{id:undefined,input:expect.objectContaining({fxRate:'7.10'})}});});
 it('preserves the complete quotation on save failure and does not navigate or create an order',async()=>{bridge.current.run.mockRejectedValueOnce(new Error('数据库保存失败'));await mount('quotations');await completeQuote();await click('保存报价草稿');expect(host.textContent).toContain('数据库保存失败');expect(host.textContent).toContain('0.30');expect(go).not.toHaveBeenCalled();await click('上一步');expect((host.querySelector('[aria-label="条目1数量"]') as HTMLInputElement).value).toBe('3');expect(bridge.current.run.mock.calls.every(([c]:any[])=>c.type==='market.quotation.save')).toBe(true);});
 it('opens an archived product exact source version instead of current development version',async()=>{const p=bridge.current.state.market.products[0];p.sourceDevId='dev-original';p.sourceVersionId='version-original';await mount('products',p.id,undefined,'full');await click('打开准确开发版本');expect(go).toHaveBeenCalledWith('development/detail','dev-original',{versionId:'version-original'});});
 it('submits the selected category fields and its default unit in the first save',async()=>{
  await mount('products');await click('新建');
  await fill('公司产品编码','T-0048');await fill('名称','树脂扣');await fill('类别','trimming');
  expect(host.querySelector('[aria-label="款号"]')).toBeNull();
  await fill('辅料类型','扣类');await fill('规格尺寸','18 mm');await fill('起订量','500');
  for(let i=0;i<8&&!host.querySelector('[aria-label="计量单位"]');i++)await click('下一步');
  expect((host.querySelector('[aria-label="计量单位"]') as HTMLSelectElement).value).toBe('个');
  for(let i=0;i<8&&!Array.from(host.querySelectorAll('button')).some(b=>b.textContent==='确认保存');i++)await click('下一步');
  await click('确认保存');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.product.save',payload:expect.objectContaining({input:expect.objectContaining({category:'trimming',unit:'个',specs:{trimType:'扣类',size:'18 mm',moq:'500'}})})}));
 });
 it('preserves an explicitly selected product unit when changing category',async()=>{
  await mount('products');await click('新建');
  await fill('公司产品编码','C-0048');await fill('名称','包装组件');
  for(let i=0;i<8&&!host.querySelector('[aria-label="计量单位"]');i++)await click('下一步');
  await fill('计量单位','套');
  for(let i=0;i<8&&!host.querySelector('[aria-label="类别"]');i++)await click('上一步');
  await fill('类别','trimming');
  for(let i=0;i<8&&!host.querySelector('[aria-label="计量单位"]');i++)await click('下一步');
  expect((host.querySelector('[aria-label="计量单位"]') as HTMLSelectElement).value).toBe('套');
 });
 it('binds attachment replacement to the file list the user saw before the upload',async()=>{
  const b=bridge.current,product=b.state.market.products[0],added={id:'file-new',name:'量尺记录.txt',mimeType:'text/plain',size:4,storageKey:'w/file-new',createdAt:'2026-10-13'};
  b.workspace={revision:14};
  b.uploadFile.mockImplementation(async()=>{
   b.state.files.push(added);b.workspace={revision:16};
   return added;
  });
  await mount('products',product.id,undefined,'full');
  await act(async()=>{
   const input=host.querySelector<HTMLInputElement>('input[type="file"]')!;
   Object.defineProperty(input,'files',{configurable:true,value:[new File(['记录'],added.name,{type:added.mimeType})]});input.dispatchEvent(new Event('change',{bubbles:true}));
  });
  expect(b.run).toHaveBeenCalledWith({type:'market.attachment.set',payload:{kind:'product',id:product.id,fileIds:[added.id]}},{expectedRevision:14});
 });
 it('recovers an acknowledged upload into the original product without uploading again',async()=>{
  const w=bridge.current,product=w.state.market.products[0],stored={id:'file-original',name:'包装说明.txt',mimeType:'text/plain',size:4,storageKey:'w/file-original',createdAt:'2026-10-13'};
  w.workspace={revision:20};
  w.uploadFile.mockImplementation(async()=>{w.pending={kind:'upload',requestId:'original-upload'};throw new Error('上传回复中断');});
  w.recover=vi.fn(async()=>{w.pending=null;w.state.files.push(stored);w.workspace={revision:21};return {result:{fileId:stored.id}};});
  await mount('products',product.id,undefined,'full');
  await act(async()=>{
   const input=host.querySelector<HTMLInputElement>('input[type="file"]')!;
   Object.defineProperty(input,'files',{configurable:true,value:[new File(['说明'],stored.name,{type:stored.mimeType})]});input.dispatchEvent(new Event('change',{bubbles:true}));
  });
  await click('核对并关联');
  expect(w.uploadFile).toHaveBeenCalledTimes(1);expect(w.recover).toHaveBeenCalledTimes(1);
  expect(w.run).toHaveBeenCalledWith({type:'market.attachment.set',payload:{kind:'product',id:product.id,fileIds:[stored.id]}},expect.anything());
 });
 it('retains uploaded attachment identity after association failure and retries the same file',async()=>{const p=bridge.current.state.market.products[0];const stored={id:'f-upload',name:'规格.pdf',mimeType:'application/pdf',size:4,storageKey:'w/f-upload',createdAt:'2026-10-13'};bridge.current.uploadFile.mockImplementation(async()=>{bridge.current.state.files.push(stored);return stored;});bridge.current.run.mockRejectedValueOnce(new Error('关联保存失败'));await mount('products',p.id,undefined,'full');const file=new File(['spec'],'规格.pdf',{type:'application/pdf'});await act(async()=>{const input=host.querySelector<HTMLInputElement>('input[type="file"]')!;Object.defineProperty(input,'files',{configurable:true,value:[file]});input.dispatchEvent(new Event('change',{bubbles:true}));});expect(host.textContent).toContain('规格.pdf · 待关联');expect(host.textContent).toContain('关联保存失败');await click('重试关联已上传附件');expect(bridge.current.uploadFile).toHaveBeenCalledTimes(1);expect(bridge.current.run).toHaveBeenLastCalledWith({type:'market.attachment.set',payload:{kind:'product',id:p.id,fileIds:['f-upload']}});});
 it('renders truthful empty marketing state without manufactured leads or success',async()=>{await mount('marketing');expect(host.textContent).toContain('尚无营销活动');expect(bridge.current.run).not.toHaveBeenCalled();expect(bridge.current.state.market.leads).toEqual([]);});
 it('displays real quotation totals and keeps acceptance separate from conversion',async()=>{const s=bridge.current.state;s.market.quotations.push({id:'q1',createdAt:'2026-10-13',updatedAt:'2026-10-13',fileIds:[],note:'',code:'QT-REAL',customerId:'c1',currency:'USD',season:'AW26',validUntil:'2026-12-01',deliveryTerms:'FOB',paymentTerms:'T/T',status:'Accepted',lines:[],total:'0.30',deliveryEvidence:'线下发送',responseEvidence:'实际签回',approval:null,convertedOrderId:null});await mount('quotations','q1');expect(host.textContent).toContain('0.30');expect(host.textContent).toContain('核对并转订单');expect(bridge.current.run).not.toHaveBeenCalled();});
});

describe('market action audit component regressions',()=>{
 it('keeps all lookbook products when only its name changes',async()=>{
  const s=bridge.current.state,p=s.market.products[0],p2={...p,id:'product-2',sku:'P-002',name:'第二款面料'};s.market.products.push(p2);s.market.lookbooks=[{id:'book',name:'原画册',customerId:'c1',productIds:[p.id,p2.id],status:'Draft',preparedAt:null,snapshots:[],fileIds:[],note:'',createdAt:'',updatedAt:''}];
  await mount('marketing','book','lookbooks');await click('编辑');await fill('画册名称','改名画册');await click('下一步');await click('确认保存');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.lookbook.save',payload:expect.objectContaining({id:'book',input:expect.objectContaining({name:'改名画册',productIds:[p.id,p2.id]})})}));
 });
 it('renders rejected approval as a block on delivery until resubmission',async()=>{
  const s=bridge.current.state,p=s.market.products[0];s.market.quotations=[{id:'q',code:'Q-RETURNED',customerId:'c1',currency:'USD',season:'AW26',validUntil:'2026-12-01',deliveryTerms:'FOB',paymentTerms:'T/T',status:'Draft',requiresApproval:true,lines:[{id:'line',productId:p.id,sourceDevId:'',sourceVersionId:'',name:p.name,style:p.sku,specification:'',qty:'1',unit:'米',price:'1',cost:'0.10',amount:'1.00',costBasis:'product'}],total:'1.00',deliveryEvidence:'',responseEvidence:'',approval:{id:'review',requesterId:'sales',reviewerId:'lead',status:'rejected',submittedAt:'2026-10-13',details:[],fileIds:[],note:'请修改'},convertedOrderId:null,fileIds:[],note:'',createdAt:'',updatedAt:''}];
  await mount('quotations','q');const delivery=[...host.querySelectorAll('button')].find(b=>b.textContent==='登记已发送')!;expect(delivery.disabled).toBe(true);expect(host.textContent).toContain('请修改');expect(bridge.current.run).not.toHaveBeenCalled();
 });
});

describe('market filtered export',()=>{
 it('exports the displayed supplier subset rather than the complete collection',async()=>{
  const base={code:'SUP',type:'工厂',country:'CN',address:'',capabilities:'缝制',capacity:1,capacityUnit:'件',leadDays:1,status:'active',blockReason:'',contacts:[],fileIds:[],note:'',createdAt:'',updatedAt:''};bridge.current.state.market.suppliers=[{...base,id:'a',name:'Alpha supplier'},{...base,id:'b',name:'Beta supplier'}];let captured:Blob|undefined;const oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;URL.createObjectURL=vi.fn(blob=>{captured=blob as Blob;return 'blob:export';});URL.revokeObjectURL=vi.fn();const anchor=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>undefined);
  try{await mount('suppliers');const search=host.querySelector<HTMLInputElement>('input[placeholder="搜索名称、编码、工艺、地址或联系人"]')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'Alpha');search.dispatchEvent(new Event('input',{bubbles:true}));});await click('导出');/* d4f82015: generated exports open a confirmation first. */const confirm=[...document.body.querySelectorAll('[role="dialog"] button')].find(button=>button.textContent==='导出') as HTMLButtonElement;expect(confirm).toBeTruthy();await act(async()=>confirm.click());const contents=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(reader.error);reader.readAsText(captured!);});expect(contents).toContain('Alpha supplier');expect(contents).not.toContain('Beta supplier');}finally{anchor.mockRestore();URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;}
 });
});

describe('market route changes without remounting the module',()=>{
 it('discards the old quotation editor on a new target but preserves input through a workspace refresh',async()=>{
  bridge.current.state.market.quotations=[routeQuote('a'),routeQuote('b')];await mount('quotations','a');await click('编辑草稿');await fill('报价备注','A尚未保存');
  bridge.current.state=structuredClone(bridge.current.state);await reroute('quotations','a');expect((host.querySelector('[aria-label="报价备注"]') as HTMLTextAreaElement).value).toBe('A尚未保存');
  await reroute('quotations','b');expect(host.querySelector('[aria-label="报价备注"]')).toBeNull();expect(host.textContent).toContain('QT-b');expect(bridge.current.run).not.toHaveBeenCalled();
  await click('编辑草稿');expect((host.querySelector('[aria-label="报价备注"]') as HTMLTextAreaElement).value).toBe('原备注-b');await click('下一步');await click('下一步');await click('保存报价草稿');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.quotation.save',payload:expect.objectContaining({id:'b'})}));
 });
 it('does not navigate back to a previous quotation when its in-flight save finishes',async()=>{
  bridge.current.state.market.quotations=[routeQuote('a'),routeQuote('b')];let finish!:(value:unknown)=>void;bridge.current.run.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));await mount('quotations','a');await click('编辑草稿');await click('下一步');await click('下一步');await click('保存报价草稿');expect(bridge.current.run).toHaveBeenCalledTimes(1);
  await reroute('quotations','b');await act(async()=>finish({requestId:'a-save',revision:1,result:{id:'a'}}));expect(go).not.toHaveBeenCalled();expect(host.textContent).toContain('QT-b');expect(host.querySelector('[aria-label="报价备注"]')).toBeNull();
 });
 it('updates the seasonal tab from the active route instead of stale component state',async()=>{
  const s=bridge.current.state;s.market.seasons=[{id:'season',code:'AW26',name:'秋冬季节',startDate:'2026-01-01',endDate:'2026-12-31',status:'Active',milestones:[],fileIds:[],note:'',createdAt:'',updatedAt:''}];s.market.trends=[{id:'trend',name:'更新后的趋势',type:'fabric',seasonId:'season',source:'现场依据',productIds:[],fileIds:[],note:'',createdAt:'',updatedAt:''}];
  await mount('seasons');expect(host.textContent).toContain('秋冬季节');const Page=MARKET_PAGES.seasons;await act(async()=>root!.render(<Nav.Provider value={{route:{view:'seasons',section:'trends'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><Page/></Nav.Provider>));expect(host.textContent).toContain('更新后的趋势');expect(host.textContent).toContain('现场依据');
 });
});

describe('currency defaults respect entered and source values',()=>{
 it('uses the customer currency ahead of the workspace and leaves an edited currency intact',async()=>{
  bridge.current.state.settings.companyProfile={defaultCurrency:'CNY'};bridge.current.state.customers[0].currency='EUR';bridge.current.state.customers.push({...bridge.current.state.customers[0],id:'c2',name:'英国客户',currency:'GBP'});
  await mount('quotations');await click('新建报价');expect((host.querySelector('[aria-label="客户"]') as HTMLSelectElement).value).toBe('');expect((host.querySelector('[aria-label="币种"]') as HTMLInputElement).value).toBe('CNY');await fill('客户','c1');expect((host.querySelector('[aria-label="币种"]') as HTMLInputElement).value).toBe('EUR');await fill('客户','c2');expect((host.querySelector('[aria-label="币种"]') as HTMLInputElement).value).toBe('GBP');await fill('币种','JPY');await fill('客户','c1');expect((host.querySelector('[aria-label="币种"]') as HTMLInputElement).value).toBe('JPY');
 });
 it('stops a quotation for a held customer as soon as the customer is chosen',async()=>{
  bridge.current.state.market.relations.push({id:'held',name:'客户',customerId:'c1',supplierId:'',hold:{reason:'账户资料待核验',actor:'主管',at:'2026-10-13T00:00:00.000Z'}});
  await mount('quotations');await click('新建报价');await fill('客户','c1');
  expect(host.textContent).toContain('客户往来已冻结');expect(host.textContent).not.toContain('账户资料待核验');
  const next=[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='下一步') as HTMLButtonElement;expect(next.disabled).toBe(true);
 });
 it('does not overwrite an existing quote currency when a different workspace default is configured',async()=>{
  const s=bridge.current.state;s.settings.companyProfile={defaultCurrency:'CNY'};s.customers[0].currency='EUR';s.market.quotations=[{id:'q',code:'Q-USD',customerId:'c1',currency:'USD',season:'AW26',validUntil:'2026-12-01',deliveryTerms:'FOB',paymentTerms:'T/T',status:'Draft',lines:[],total:'0.00',deliveryEvidence:'',responseEvidence:'',approval:null,convertedOrderId:null,fileIds:[],note:'',createdAt:'',updatedAt:''}];await mount('quotations','q');await click('编辑草稿');expect((host.querySelector('[aria-label="币种"]') as HTMLInputElement).value).toBe('USD');
 });
 it('takes a new lead currency from its actual source campaign',async()=>{
  const s=bridge.current.state;s.settings.companyProfile={defaultCurrency:'CNY'};s.market.campaigns=[{id:'campaign',name:'美元活动',currency:'USD',status:'Draft',productIds:[]}];await mount('marketing',undefined,'campaign-leads:campaign');await click('新建');await fill('联系人','采购');await fill('公司','公司');await fill('采购需求','面料');await click('下一步');expect((host.querySelector('[aria-label="币种"]') as HTMLInputElement).value).toBe('USD');
 });
});

it('keeps product pages usable while an image belongs to a loading or retired workspace context',async()=>{
 const p=bridge.current.state.market.products[0];p.fileIds=['private-photo'];bridge.current.state.files.push({id:'private-photo',name:'产品图.png',mimeType:'image/png',size:10,storageKey:'w/private-photo',createdAt:'2026-10-19'});
 bridge.current.loading=true;bridge.current.fileUrl=vi.fn(()=>{throw new Error('公司已切换');});
 await mount('products',p.id,undefined,'full');expect(bridge.current.fileUrl).not.toHaveBeenCalled();expect(host.textContent).toContain(p.name);
 bridge.current.loading=false;const Page=MARKET_PAGES.products;
 await act(async()=>root!.render(<Nav.Provider value={{route:{view:'products',id:p.id,detail:'full'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><Page/></Nav.Provider>));
 expect(bridge.current.fileUrl).toHaveBeenCalled();expect(host.textContent).toContain(p.name);
});

describe('quotation editor source concurrency',()=>{
 it('refuses a new version when the source quotation changes while its draft stays open',async()=>{
  bridge.current.workspace={id:'workspace',revision:7};bridge.current.state.market.quotations=[{...routeQuote('source'),status:'Sent'}];
  await mount('quotations','source');await click('新建版本');await fill('有效期','2026-12-01');await fill('报价备注','新版本未保存');
  bridge.current.state=structuredClone(bridge.current.state);bridge.current.state.market.quotations[0].status='Accepted';bridge.current.workspace={id:'workspace',revision:8};await reroute('quotations','source');
  await click('下一步');await click('下一步');await click('保存报价草稿');
  expect(bridge.current.run).not.toHaveBeenCalled();expect(host.textContent).toContain('报价已更新，请重新打开后核对');
 });
 it('keeps a stale local draft but refuses to overwrite a quotation changed by a real workspace refresh',async()=>{
  bridge.current.workspace={id:'workspace',revision:7};
  bridge.current.state.market.quotations=[routeQuote('concurrent')];
  await mount('quotations','concurrent');await click('编辑草稿');await fill('报价备注','我的未保存备注');
  bridge.current.state=structuredClone(bridge.current.state);
  bridge.current.state.market.quotations[0].note='主管已保存的备注';bridge.current.workspace={id:'workspace',revision:8};
  await reroute('quotations','concurrent');
  expect((host.querySelector('[aria-label="报价备注"]') as HTMLTextAreaElement).value).toBe('我的未保存备注');
  await click('下一步');await click('下一步');await click('保存报价草稿');
  expect(bridge.current.run).not.toHaveBeenCalled();expect(host.textContent).toContain('报价已更新，请重新打开后核对');
  await click('上一步');await click('上一步');expect((host.querySelector('[aria-label="报价备注"]') as HTMLTextAreaElement).value).toBe('我的未保存备注');
 });
 it('allows an unrelated workspace refresh and binds saving to that same checked revision',async()=>{
  bridge.current.workspace={id:'workspace',revision:7};bridge.current.state.market.quotations=[routeQuote('concurrent')];
  await mount('quotations','concurrent');await click('编辑草稿');await fill('报价备注','本次修改');
  bridge.current.state=structuredClone(bridge.current.state);bridge.current.workspace={id:'workspace',revision:8};await reroute('quotations','concurrent');
  await click('下一步');await click('下一步');await click('保存报价草稿');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.quotation.save',payload:expect.objectContaining({id:'concurrent',input:expect.objectContaining({note:'本次修改'})})}),{expectedRevision:8});
 });
 it('wraps product detail navigation buttons inside .mist-row and exposes quotation-editor.next anchor',async()=>{
  const product=bridge.current.state.market.products[0];
  product.supplierId='sup-1';product.sourceDevId='dev-1';product.sourceVersionId='ver-1';
  await mount('products',product.id,undefined,'full');
  const openSup=[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='打开供应商');
  const openVer=[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='打开准确开发版本');
  expect(openSup?.parentElement?.classList.contains('mist-row')).toBe(true);
  expect(openVer?.parentElement).toBe(openSup?.parentElement);
  await act(async()=>root!.unmount());root=undefined;host.remove();
  await mount('quotations');
  await click('新建报价');
  expect(host.querySelector('[data-ai-guide="quotation-editor.next"]')).not.toBeNull();
 });
 it('W129: resets product list pagination when switching between active filter states and preserves dynamic supplier names in en-US',async()=>{
  const state=bridge.current.state,base=state.market.products[0];
  state.market.suppliers=[
   {id:'sup-a',code:'SA',name:'确认关闭',type:'面料',country:'CN',address:'',capabilities:'',capacity:10,capacityUnit:'米',leadDays:7,status:'active',blockReason:'',contacts:[],fileIds:[],note:'',createdAt:'',updatedAt:''},
   {id:'sup-b',code:'SB',name:'财务报表',type:'成衣',country:'CN',address:'',capabilities:'',capacity:10,capacityUnit:'件',leadDays:7,status:'active',blockReason:'',contacts:[],fileIds:[],note:'',createdAt:'',updatedAt:''},
  ];
  state.market.products=[
   ...Array.from({length:15},(_,i)=>({...base,id:`fab-${i}`,sku:`FAB-${i}`,name:`面料-${i}`,category:'fabric' as const,supplierId:'sup-a',season:'AW26',status:'active' as const})),
   ...Array.from({length:15},(_,i)=>({...base,id:`gar-${i}`,sku:`GAR-${i}`,name:`成衣-${i}`,category:'garment' as const,supplierId:'sup-b',season:'SS27',status:'active' as const})),
  ];
  await mount('products');
  const tab=(name:string)=>{const b=[...host.querySelectorAll('[role="tab"]')].find(el=>el.textContent?.includes(name)) as HTMLButtonElement;expect(b,name).toBeTruthy();return b;};
  await act(async()=>tab('面料').click());
  expect(host.textContent).toContain('1 / 2');
  await act(async()=>(host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click());
  expect(host.textContent).toContain('2 / 2');
  await act(async()=>tab('成衣').click());
  expect(host.textContent).toContain('1 / 2');
  await act(async()=>tab('全部').click());
  const supplierTrigger=host.querySelector('[data-ai-guide="products.filter-supplier"] button') as HTMLButtonElement;
  await act(async()=>supplierTrigger.click());
  const pickSupplier=async(name:string)=>{const opt=[...document.body.querySelectorAll('[role="menuitemradio"]')].find(el=>el.textContent?.trim()===name) as HTMLButtonElement;expect(opt,name).toBeTruthy();await act(async()=>opt.click());};
  await pickSupplier('确认关闭');
  expect(host.textContent).toContain('1 / 2');
  await act(async()=>(host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click());
  expect(host.textContent).toContain('2 / 2');
  await act(async()=>supplierTrigger.click());
  await pickSupplier('财务报表');
  expect(host.textContent).toContain('1 / 2');
  await act(async()=>{setInterfaceLanguage('en-US');await ensureEnglishCatalogue();});
  try{
   await reroute('products');
   const enSupplierTrigger=host.querySelector('[data-ai-guide="products.filter-supplier"] button') as HTMLButtonElement;
   expect(enSupplierTrigger.textContent).toContain('财务报表');
   await act(async()=>enSupplierTrigger.click());
   const menuItems=[...document.body.querySelectorAll('[role="menuitemradio"]')].map(el=>el.textContent?.trim());
   expect(menuItems).toEqual(expect.arrayContaining(['All','确认关闭','财务报表']));
   expect(menuItems).not.toContain('全部');
  }finally{
   act(()=>{setInterfaceLanguage('zh-CN');});
   localStorage.removeItem('bambook.device.locale');
  }
 });
 it('W130: preserves dynamic supplierId and versionId labels in ProductsPage editors under en-US while translating static options',async()=>{
  const state=bridge.current.state;
  state.market.suppliers=[
   {id:'sup-live',code:'SL',name:'订单管理',type:'面料',country:'CN',address:'',capabilities:'',capacity:10,capacityUnit:'米',leadDays:7,status:'active',blockReason:'',contacts:[],fileIds:[],note:'',createdAt:'',updatedAt:''},
   {id:'sup-svc',code:'SV',name:'采购管理',type:'服务商',country:'CN',address:'',capabilities:'',capacity:0,capacityUnit:'',leadDays:7,status:'active',blockReason:'',contacts:[],fileIds:[],note:'',createdAt:'',updatedAt:''},
  ];
  state.market.products=[{...state.market.products[0],supplierId:'sup-svc'}];
  state.devs=[{id:'dev-1',code:'DEV-1',name:'测试开发'}];
  state.versions=[{id:'ver-1',devId:'dev-1',label:'待审批',factory:'订单管理',qc:{result:'pass'},qcDecision:null}];
  try{
   await act(async()=>{setInterfaceLanguage('en-US');await ensureEnglishCatalogue();});
   await mount('products');
   // 1) 编辑数字档案：supplierId 保留当前服务商原名 + 翻译静态 "未指定" 与 "原供应商" 模板
   const row=[...host.querySelectorAll<HTMLElement>('[role="row"][tabindex]')][0];
   expect(row).toBeTruthy();
   await act(async()=>row.click());
   await click('Edit');
   const supplierSelect=[...host.querySelectorAll('select')].find(el=>el.getAttribute('aria-label')==='Vendor') as HTMLSelectElement;
   if(supplierSelect){
    expect([...supplierSelect.options].map(o=>o.textContent)).toEqual([
     'Not specified',
     '订单管理',
     '采购管理 · Original supplier (Service providers cannot supply production goods or processing)',
    ]);
   }else{
    await click('Next');
    const stepSelect=host.querySelector('select[aria-label="Vendor"]') as HTMLSelectElement;
    expect(stepSelect).toBeTruthy();
    expect([...stepSelect.options].map(o=>o.textContent)).toEqual([
     'Not specified',
     '订单管理',
     '采购管理 · Original supplier (Service providers cannot supply production goods or processing)',
    ]);
   }
   await act(async()=>root!.unmount());root=undefined;host.remove();

   // 2) 从开发版本建档：versionId 保留动态 dev/label/factory 原名
   await mount('products');
   await click('Create from development version');
   const versionDialog=getByRole(document.body,'dialog',{name:'Create from development version'});
   const versionSelect=versionDialog.querySelector('select') as HTMLSelectElement;
   expect(versionSelect).toBeTruthy();
   expect([...versionSelect.options].map(o=>o.textContent)).toEqual(['DEV-1 / 待审批 / 订单管理']);
  }finally{
   act(()=>{setInterfaceLanguage('zh-CN');});
   localStorage.removeItem('bambook.device.locale');
  }
 });

 it('W146: ProductsPage under StrictMode locks create/edit/fromVersion/archive on click, retries old revision, handles 0 boundary, consumes monotonically, and closes on workspace switch without deadlock', async () => {
  const product = bridge.current.state.market.products[0];
  bridge.current.state.devs.push({ id: 'dev-v', code: 'DEV-9', name: '样衣', stage: 2, values: {} });
  bridge.current.state.versions.push({ id: 'ver-v', devId: 'dev-v', label: 'R1-A', factory: '测试厂', qc: { result: 'pass' } });
  const Page = MARKET_PAGES.products;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const renderStrict = (id?: string, detail?: 'full') => act(async () => {
   root!.render(
    <React.StrictMode>
     <Nav.Provider value={{ route: { view: 'products', id, detail }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
      <ExportConfirmHost scope="test" />
      <Page />
     </Nav.Provider>
    </React.StrictMode>,
   );
  });
  const confirmDialog = () => document.body.querySelector('[role="dialog"]')!;
  const clickDialogBtn = async (label: string) => {
   const btn = [...confirmDialog().querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === label)!;
   expect(btn, label).toBeTruthy();
   await act(async () => btn.click());
  };

  // 1) Archive confirm under StrictMode: open at rev 5, background advances to 7 -> fail & retry STILL send 5
  bridge.current.workspace = { id: 'ws-p1', revision: 5 };
  await renderStrict(product.id, 'full');
  await click('归档');
  bridge.current.workspace = { id: 'ws-p1', revision: 7 };
  await renderStrict(product.id, 'full');
  bridge.current.run.mockRejectedValueOnce(new Error('conflict'));
  await clickDialogBtn('归档');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'market.product.status', payload: { id: product.id, status: 'archived' } }),
   { expectedRevision: 5 },
  );
  expect(confirmDialog()).not.toBeNull();
  bridge.current.run.mockResolvedValueOnce({ requestId: 'ok', result: { id: product.id } });
  await clickDialogBtn('归档');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'market.product.status', payload: { id: product.id, status: 'archived' } }),
   { expectedRevision: 5 },
  );

  // 2) Same-route workspace switch closes open fromVersion dialog & avoids deadlock on ws-p2
  bridge.current.workspace = { id: 'ws-p1', revision: 8 };
  await renderStrict();
  await click('从开发版本建档');
  expect(confirmDialog()).not.toBeNull();
  bridge.current.workspace = { id: 'ws-p2', revision: 0 };
  await renderStrict();
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();

  // 3) revision === 0 boundary on fromVersion after A -> B switch under StrictMode
  const fillDialog = async (label: string, value: string) => {
   const e = confirmDialog().querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
   expect(e, label).toBeTruthy();
   await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(e, value);
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
   });
  };
  await click('从开发版本建档');
  await fillDialog('公司产品编码', 'SKU-Z0');
  await fillDialog('产品名称', '零版本产品');
  bridge.current.run.mockResolvedValueOnce({ requestId: 'fv0', result: { id: 'p-z0' } });
  await clickDialogBtn('保存');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'market.product.fromVersion' }),
   { expectedRevision: 0 },
  );

  // 4) Consumed 0 omits expectedRevision on immediate next confirm on same rev 0
  await renderStrict(product.id, 'full');
  await click('归档');
  bridge.current.run.mockResolvedValueOnce({ requestId: 'z1', result: { id: product.id } });
  await clickDialogBtn('归档');
  expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

  // 5) Create & Edit under StrictMode capture click-open revision even after background advance
  bridge.current.workspace = { id: 'ws-p3', revision: 10 };
  await renderStrict();
  await click('新建');
  bridge.current.workspace = { id: 'ws-p3', revision: 12 };
  await renderStrict();
  await fill('公司产品编码', 'SKU-NEW');
  await fill('名称', '新建产品');
  for (let i = 0; i < 8 && !Array.from(host.querySelectorAll('button')).some(b => b.textContent === '确认保存'); i++) await click('下一步');
  bridge.current.run.mockResolvedValueOnce({ requestId: 'c1', revision: 12, result: { id: 'p-new' } });
  await click('确认保存');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'market.product.save', payload: expect.objectContaining({ id: undefined }) }),
   { expectedRevision: 10 },
  );

  await renderStrict(product.id, 'full');
  await click('编辑');
  bridge.current.workspace = { id: 'ws-p3', revision: 14 };
  await renderStrict(product.id, 'full');
  for (let i = 0; i < 8 && !Array.from(host.querySelectorAll('button')).some(b => b.textContent === '确认保存'); i++) await click('下一步');
  bridge.current.run.mockResolvedValueOnce({ requestId: 'e1', revision: 14, result: { id: product.id } });
  await click('确认保存');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'market.product.save', payload: expect.objectContaining({ id: product.id }) }),
   { expectedRevision: 12 },
  );

  // 6) Workspace switch closes open edit page immediately
  await renderStrict(product.id, 'full');
  await click('编辑');
  expect(host.querySelector('.mist-wizard')).not.toBeNull();
  bridge.current.workspace = { id: 'ws-p4', revision: 3 };
  await renderStrict(product.id, 'full');
  expect(host.querySelector('.mist-wizard')).toBeNull();
 });

 it('W150: keeps ProductsPage ModuleWorkbench mounted across dialog and full-page editors and restores trigger focus on close', async () => {
  await mount('products');
  const searchInput = host.querySelector('.mist-toolbar .mist-search input') as HTMLInputElement;
  expect(searchInput).toBeTruthy();
  await act(async () => {
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(searchInput, '羊毛');
   searchInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(searchInput.value).toBe('羊毛');

  // 1) Dialog mode (fromVersion <= 3 fields): workbench stays visible (not hidden), focus restores on close
  const fromVersionBtn = getByRole(host, 'button', { name: '从开发版本建档' }) as HTMLButtonElement;
  await act(async () => { fromVersionBtn.focus(); fromVersionBtn.click(); });
  const dialog = getByRole(document.body, 'dialog', { name: '从开发版本建档' });
  expect(dialog).toBeTruthy();
  expect(searchInput.closest('[hidden]')).toBeNull();
  expect(searchInput.isConnected).toBe(true);
  await act(async () => getByRole(dialog, 'button', { name: '取消' }).click());
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  expect(searchInput.value).toBe('羊毛');
  expect(document.activeElement).toBe(fromVersionBtn);

  // 2) Full-page mode (create > 3 fields): workbench stays mounted with hidden (no inline display:contents), focus restores on close
  const createBtn = getByRole(host, 'button', { name: '新建' }) as HTMLButtonElement;
  await act(async () => { createBtn.focus(); createBtn.click(); });
  expect(host.querySelector('.mist-wizard')).not.toBeNull();
  const hiddenContainer = searchInput.closest('[hidden]') as HTMLElement | null;
  expect(hiddenContainer).not.toBeNull();
  expect(hiddenContainer!.style.display).toBe('');
  expect(searchInput.isConnected).toBe(true);

  await click('返回列表');
  expect(host.querySelector('.mist-wizard')).toBeNull();
  expect(searchInput.closest('[hidden]')).toBeNull();
  expect(searchInput.value).toBe('羊毛');
  expect(document.activeElement).toBe(createBtn);

  // 3) Same-view route change resets editor to null without stealing focus back to stale trigger button
  await act(async () => { createBtn.focus(); createBtn.click(); });
  expect(host.querySelector('.mist-wizard')).not.toBeNull();
  await act(async () => { (document.activeElement as HTMLElement | null)?.blur?.(); });
  await reroute('products', bridge.current.state.market.products[0].id, undefined, 'full');
  expect(host.querySelector('.mist-wizard')).toBeNull();
  expect(document.activeElement).not.toBe(createBtn);
 });

 it('W149: MarketProductLinks captures open-time expectedRevision (including 0), retains on failure retry, and omits invalid revisions', async () => {
  const s = bridge.current.state;
  const p = s.market.products[0];
  s.market.lookbooks = [{ id: 'lb-lock', name: '锁版本画册', customerId: 'c1', productIds: [], status: 'Draft', preparedAt: null, snapshots: [], fileIds: [], note: '', createdAt: '', updatedAt: '' }];
  bridge.current.workspace = { id: 'ws-lb', revision: 0 };
  await mount('marketing', 'lb-lock', 'lookbooks', 'full');
  await click('管理关联产品');
  // Background revision bump while dialog stays open must keep open-time revision 0
  bridge.current.workspace = { id: 'ws-lb', revision: 5 };
  await reroute('marketing', 'lb-lock', 'lookbooks', 'full');
  const box = document.body.querySelector('input[type="checkbox"]') as HTMLInputElement;
  expect(box).toBeTruthy();
  await act(async () => box.click());
  bridge.current.run.mockRejectedValueOnce(new Error('画册冲突'));
  await click('保存关联');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'market.lookbook.save', payload: expect.objectContaining({ id: 'lb-lock' }) }),
   { expectedRevision: 0 },
  );

  // Retry preserves original open-time revision 0
  bridge.current.run.mockResolvedValueOnce({ requestId: 'lb-1', revision: 6, result: { id: 'lb-lock' } });
  await click('保存关联');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'market.lookbook.save', payload: expect.objectContaining({ id: 'lb-lock', input: expect.objectContaining({ productIds: [p.id] }) }) }),
   { expectedRevision: 0 },
  );

  // Scope switch clears monotonic receipt; invalid revision (-5) stays single-arg
  bridge.current.workspace = { id: 'ws-lb-2', revision: -5 };
  await reroute('marketing', 'lb-lock', 'lookbooks', 'full');
  await click('管理关联产品');
  bridge.current.run.mockResolvedValueOnce({ requestId: 'lb-2', result: { id: 'lb-lock' } });
  await click('保存关联');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'market.lookbook.save', payload: expect.objectContaining({ id: 'lb-lock' }) }),
  );
  expect(bridge.current.run.mock.calls.at(-1)?.length).toBe(1);
 });

 it('W149-R2: MarketAttachmentEditor tracks listRevisionRef across failure retry, row.fileIds updates, workspace switch, and A->B->A isolation', async () => {
  const b = bridge.current;
  const product = b.state.market.products[0];
  const file1 = { id: 'att-1', name: '样卡1.txt', mimeType: 'text/plain', size: 3, storageKey: 'w/att-1', createdAt: '2026-10-13' };
  const file2 = { id: 'att-2', name: '样卡2.txt', mimeType: 'text/plain', size: 3, storageKey: 'w/att-2', createdAt: '2026-10-13' };
  b.state.files.push(file1, file2);
  product.fileIds = [file1.id];
  b.workspace = { id: 'ws-att-a', revision: 10 };
  await mount('products', product.id, undefined, 'full');

  // 1) Failure retry keeps listRevisionRef (10) even after background workspace bump to 12
  b.run.mockRejectedValueOnce(new Error('移除失败'));
  b.workspace = { id: 'ws-att-a', revision: 12 };
  await reroute('products', product.id, undefined, 'full');
  await click('移除');
  expect(b.run).toHaveBeenLastCalledWith(
   { type: 'market.attachment.set', payload: { kind: 'product', id: product.id, fileIds: [] } },
   { expectedRevision: 10 },
  );
  // Retry clicking 移除 after failure MUST still send 10 (not 12)
  b.run.mockResolvedValueOnce({ requestId: 'retry-att', revision: 13, result: { id: product.id } });
  await click('移除');
  expect(b.run).toHaveBeenLastCalledWith(
   { type: 'market.attachment.set', payload: { kind: 'product', id: product.id, fileIds: [] } },
   { expectedRevision: 10 },
  );

  // 2) row.fileIds update recaptures live revision (13 from retry receipt)
  product.fileIds = [file1.id, file2.id];
  await reroute('products', product.id, undefined, 'full');
  let resolveOld!: (v: any) => void;
  b.run.mockImplementationOnce(() => new Promise(r => { resolveOld = r; }));
  await click('移除');
  expect(b.run).toHaveBeenLastCalledWith(
   { type: 'market.attachment.set', payload: { kind: 'product', id: product.id, fileIds: [file2.id] } },
   { expectedRevision: 13 },
  );

  // 3) A -> B -> A discards stale receipt revision (99) so next write uses current revision (12)
  b.workspace = { id: 'ws-att-b', revision: 1 };
  await reroute('products', product.id, undefined, 'full');
  b.workspace = { id: 'ws-att-a', revision: 12 };
  await reroute('products', product.id, undefined, 'full');
  await act(async () => { resolveOld({ requestId: 'stale-att', revision: 99, result: { id: product.id } }); });
  b.run.mockResolvedValueOnce({ requestId: 'fresh-att', revision: 13, result: { id: product.id } });
  await click('移除');
  expect(b.run).toHaveBeenLastCalledWith(
   { type: 'market.attachment.set', payload: { kind: 'product', id: product.id, fileIds: [file2.id] } },
   { expectedRevision: 12 },
  );

  // 4) Fixed sessionKey + switching session.user?.id resets receipt revision (13 -> 4)
  bridge.userId = 'sales-other';
  b.workspace = { id: 'ws-att-a', revision: 4 };
  await reroute('products', product.id, undefined, 'full');
  b.run.mockResolvedValueOnce({ requestId: 'user-att', revision: 5, result: { id: product.id } });
  await click('移除');
  expect(b.run).toHaveBeenLastCalledWith(
   { type: 'market.attachment.set', payload: { kind: 'product', id: product.id, fileIds: [file2.id] } },
   { expectedRevision: 4 },
  );
 });

 it('W5-C: guards marketLabel against prototype keys, falls back Invalid Date in MarketHistory, and translates 产品档案 fallback in en-US', async () => {
  const { marketLabel, marketOpts } = await import('./marketShared');
  const { ensureEnglishCatalogue, setInterfaceLanguage } = await import('../../../../../services/interfaceLanguage');
  expect(marketLabel('toString')).toBe('toString');
  expect(marketLabel('constructor')).toBe('constructor');
  expect(marketOpts(['toString'])).toEqual([{ value: 'toString', label: 'toString' }]);

  const b = bridge.current!;
  b.state.market.lookbooks.push({
   id: 'lb-w5c', name: '画册甲', customerId: 'c1', productIds: ['missing-prod-id'],
   status: 'Draft', preparedAt: null, snapshots: [], fileIds: [], note: '', createdAt: '', updatedAt: '',
  } as any);
  b.state.market.campaigns.push({
   id: 'camp-w5c', code: 'CMP-W5C', name: '活动甲', type: 'Email', seasonId: '', showId: '',
   startDate: '2026-10-01', endDate: '2026-10-30', target: '客户', owner: '市场',
   currency: 'USD', budget: '100', actualCost: '0', status: 'Draft',
   productIds: [], fileIds: [], note: '', createdAt: '', updatedAt: '',
  } as any);
  b.state.events.push({ id: 'ev-bad-date', entityType: 'campaign', entityId: 'camp-w5c', actor: '市场', at: 'invalid-date-str', text: '测试无效日期事件' });
  try {
   await ensureEnglishCatalogue();
   setInterfaceLanguage('en-US');
   await mount('marketing', 'lb-w5c', 'lookbooks', 'full');
   expect(host.textContent).not.toContain('产品档案');
   expect(host.textContent).toContain('Product profile');
   await reroute('marketing', 'camp-w5c', 'campaigns', 'full');
   expect(host.textContent).not.toContain('Invalid Date');
   expect(host.textContent).toContain('invalid-date-str');
  } finally {
   act(() => setInterfaceLanguage('zh-CN'));
   localStorage.removeItem('bambook.device.locale');
  }
 });
});
