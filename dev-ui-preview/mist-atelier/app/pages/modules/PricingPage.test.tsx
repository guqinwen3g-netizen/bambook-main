// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {getByRole,getAllByRole,getByLabelText,queryByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {createMistState,applyMistCommand} from '../../../../../server/src/shared/mistWorkspace';
import {calculatePlatformPricing} from '../../../../../server/src/shared/mistPlatform';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({value:null as any,write:true,actorId:'actor',csv:vi.fn(),market:null as any}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store.value}));
vi.mock('../../runtime/marketQuotes',()=>({useMarketQuotes:()=>store.market}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:{id:store.actorId},hasPermission:()=>store.write}); return { useMistSession, useOptionalMistSession: useMistSession }; });
vi.mock('./ModuleWorkbench',()=>({downloadModuleCsv:store.csv}));
import {PricingPage,validatePlatformPricingDraft,pricingOrderEvidence,beijingMinute} from './PricingPage';
import {costEvidenceRows} from './CostEvidence';
let host:HTMLElement,root:Root,route:any;const go=vi.fn(),valid={purchaseCostCny:'100',refundRate:'13',exchangeRate:'7.2',profitMargin:'20',commissionRate:'5',orderId:'order',basis:'CNY/米，工厂书面报价、退税与汇率有效日2026-10-14'};
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
function render(){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route,go,theme:'light',toggleTheme:vi.fn(),openAI:vi.fn(),openPalette:vi.fn()}}><PricingPage/></Nav.Provider></ToastProvider></MistRoot>));}
async function click(name:string){await act(async()=>getAllByRole(document.body,'button',{name,exact:true})[0].click());}
function field(name:string,value:string){const e=getByLabelText(host,new RegExp('^'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))) as HTMLInputElement;act(()=>{const proto=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value')!.set!.call(e,value);e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));});}
function fill(){for(const [name,value] of [['采购成本 CNY','100'],['退税率 %（0–16）','13'],['汇率 CNY / USD','7.2'],['成本加成率 %','20'],['佣金率 %','5'],['来源订单 / 报价','o:order'],['汇率、税率和成本依据',valid.basis]])field(name,value);}
function snapshot(){const nums={purchaseCostCny:100,refundRate:13,exchangeRate:7.2,profitMargin:20,commissionRate:5};return{id:'original',orderId:'order',...nums,...calculatePlatformPricing(nums),basis:valid.basis,createdAt:'2026-10-13T00:00:00Z'};}
beforeEach(()=>{let n=0;const context={id:()=>`pricing-${++n}`,actorName:'实际业务',actorId:'actor',now:'2026-10-14T00:00:00Z'},state=createMistState(context,'empty');state.orders=[{id:'order',code:'ORDER',customerId:'customer',customer:'客户',amount:300,currency:'USD'}] as any;store.value={state,workspace:{id:'space-a'},loading:false,saving:false,pending:null,error:'',refresh:vi.fn(),recover:vi.fn(),run:vi.fn(async(c)=>{const result=applyMistCommand(store.value.state,c,context);store.value.state=result.state;render();return{result:result.result,requestId:'original-request',revision:1};})};store.write=true;store.actorId='actor';store.market=null;store.csv.mockReset();go.mockReset().mockImplementation((view,id,target)=>{route={view,id,...target};render();});route={view:'pricing'};host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();vi.restoreAllMocks();});
it.each(['1e2','1.00001','-1','NaN','Infinity'])('rejects unsafe pricing input %s without changing service formula',v=>{expect(validatePlatformPricingDraft({...valid,purchaseCostCny:v})).not.toBe('');});
it('accepts explicit zero rates but refuses empty ones',()=>{expect(validatePlatformPricingDraft({...valid,refundRate:'0',profitMargin:'0',commissionRate:'0'})).toBe('');expect(validatePlatformPricingDraft({...valid,refundRate:''})).toContain('请填写退税率');});
it('saves only actual inputs and lets the server calculate four-decimal results',async()=>{render();fill();await click('保存定价记录');expect(store.value.run).toHaveBeenCalledWith({type:'platform.pricing.save',payload:{orderId:'order',currency:'USD',basis:valid.basis,purchaseCostCny:100,refundRate:13,exchangeRate:7.2,profitMargin:20,commissionRate:5}});expect(store.value.state.platform.pricing[0]).toMatchObject({netUsdCost:12.2911,profitAmount:2.4582,commissionAmount:0.6146,finalUnitPrice:15.3639});});
it('keeps failed inputs and prevents same-tick duplicate writes',async()=>{store.value.run.mockRejectedValueOnce(new Error('真实保存失败'));render();fill();const button=getByRole(host,'button',{name:'保存定价记录'});await act(async()=>{button.click();button.click();});expect(store.value.run).toHaveBeenCalledTimes(1);expect(host.textContent).toContain('真实保存失败');expect((getByLabelText(host,/^采购成本 CNY/) as HTMLInputElement).value).toBe('100');});
it('copies an exact immutable snapshot for a new calculation without overwriting the original',async()=>{const old=snapshot();store.value.state.platform.pricing=[old];const before=JSON.stringify(old);route={view:'pricing',id:'original',section:'snapshots'};render();await click('用于新试算');expect((getByLabelText(host,/^采购成本 CNY/) as HTMLInputElement).value).toBe('100');field('采购成本 CNY','120');await click('保存定价记录');expect(store.value.state.platform.pricing).toHaveLength(2);expect(store.value.state.platform.pricing.find((r:any)=>r.id==='original')).toEqual(JSON.parse(before));expect(store.value.state.platform.pricing[0].id).not.toBe('original');});
it('exports only records for the selected exact order',async()=>{store.value.state.orders.push({id:'other',code:'OTHER',customer:'其他客户'});store.value.state.platform.pricing=[snapshot(),{...snapshot(),id:'other-record',orderId:'other'}];route.section='snapshots';render();field('定价来源订单','order');await click('导出记录');expect(store.csv.mock.calls[0][2]).toHaveLength(1);expect(store.csv.mock.calls[0][2][0][0]).toBe('original');});
it('uses each frozen trial currency in the snapshot and exported rows',async()=>{
 store.value.state.platform.pricing=[{...snapshot(),currency:'EUR'}];
 route={view:'pricing',id:'original',section:'snapshots'};render();
 expect(host.textContent).toContain('15.3639 EUR');
 expect(host.textContent).toContain('7.2 CNY / EUR');
 expect(host.textContent).not.toContain('15.3639 USD');
 await click('导出记录');
 const [,headers,rows]=store.csv.mock.calls[0];
 expect(rows[0][headers.indexOf('试算币种')]).toBe('EUR');
 expect(headers).not.toContain('建议USD单价');
});
it('clears only the entered FX rate when a new currency is chosen',()=>{
 store.value.state.orders[0].currency='EUR';render();
 field('采购成本 CNY','100');field('汇率 CNY / USD','7.2');field('来源订单 / 报价','o:order');
 expect((getByLabelText(host,/^汇率 CNY \/ EUR/) as HTMLInputElement).value).toBe('');
 field('汇率 CNY / EUR','7.8');field('试算币种','GBP');
 expect((getByLabelText(host,/^汇率 CNY \/ GBP/) as HTMLInputElement).value).toBe('');
 expect((getByLabelText(host,/^采购成本 CNY/) as HTMLInputElement).value).toBe('100');
});
it('distinguishes duplicate styles and copies and returns to the exact saved quote line',async()=>{
 const state=store.value.state;
 state.market.quotations=[{id:'quote',code:'QUOTE-1',currency:'USD',customerId:'customer',status:'Draft',lines:[
  {id:'line-a',style:'SAME',name:'衬衫',qty:'2',unit:'件'},{id:'line-b',style:'SAME',name:'衬衫',qty:'1',unit:'件'},
 ]}];
 state.platform.pricing=[{...snapshot(),orderId:'',quotationId:'quote',lineId:'line-b'}];
 route={view:'pricing',id:'original',section:'snapshots'};render();
 expect(host.textContent).toContain('QUOTE-1 · 第 2 行 · SAME · 1 件');
 await click('返回来源报价');expect(go).toHaveBeenLastCalledWith('quotations','quote');
 route={view:'pricing',id:'original',section:'snapshots'};render();await click('用于新试算');
 const source=getByLabelText(host,/^来源订单/) as HTMLSelectElement;
 expect(source.value).toBe('q:quote:line-b');
 expect([...source.options].find(o=>o.value==='q:quote:line-a')?.label).toContain('第 1 行');
 expect([...source.options].find(o=>o.value==='q:quote:line-b')?.label).toContain('第 2 行');
 expect(store.value.run).not.toHaveBeenCalled();
});
it('keeps approved procurement amounts per currency, excluding drafts and other orders',()=>{const base={id:'purchase',orderId:'order',quantity:10,price:2,currency:'CNY',state:'approved'};store.value.state.fulfillment.purchases=[base,{...base,id:'usd',currency:'USD',price:3},{...base,id:'draft',state:'draft',price:999},{...base,id:'other',orderId:'other',price:999}] as any;expect(pricingOrderEvidence(store.value.state)[0].commitments).toEqual([{currency:'CNY',amount:20},{currency:'USD',amount:30}]);expect(store.value.state.payments).toEqual([]);});
it('never calls commitment totals or unlinked payments actual profit',()=>{store.value.state.payments=[{id:'pay',code:'PAY',date:'2026-10-14',payee:'供应商',amount:10,currency:'USD',ref:'未关联订单'}];route.section='orders';render();expect(host.textContent).toContain('不是已核实的订单利润');expect(getByRole(host,'table',{name:'订单成本来源'}).textContent).toContain('见报表中心 · 订单核算');expect(getByRole(host,'button',{name:'查看订单核算'})).toBeTruthy();});
it('prices an EUR order in EUR by default and warns when the trial currency differs',()=>{store.value.state.orders[0].currency='EUR';render();fill();expect((getByLabelText(host,/^试算币种/) as HTMLSelectElement).value).toBe('EUR');field('试算币种','USD');expect(host.textContent).toContain('来源订单为 EUR');expect(store.value.state.orders[0].currency).toBe('EUR');});
it('disables writes and reuse while keeping source records readable',()=>{store.write=false;store.value.state.platform.pricing=[snapshot()];route={view:'pricing',id:'original',section:'snapshots'};render();expect((getByRole(host,'button',{name:'用于新试算'}) as HTMLButtonElement).disabled).toBe(true);expect(host.textContent).toContain('15.3639 USD');expect(store.value.run).not.toHaveBeenCalled();});
it('does not claim success when a save response lacks the exact record id',async()=>{store.value.run.mockResolvedValue({result:{}});render();fill();await click('保存定价记录');expect(host.textContent).toContain('回执未包含准确记录编号');expect(host.textContent).not.toContain('计算与依据已保存；原有记录未改写');});
it('recovers the original pending request without a new pricing command',async()=>{store.value.pending={requestId:'pending'};store.value.recover.mockResolvedValue({result:{id:'known'}});render();await click('核对原请求');expect(store.value.recover).toHaveBeenCalledTimes(1);expect(store.value.run).not.toHaveBeenCalled();});
it('does not show an old save error after a workspace switch',async()=>{let reject!:(e:Error)=>void;store.value.run.mockReturnValue(new Promise((_,r)=>reject=r));render();fill();await click('保存定价记录');store.value={...store.value,workspace:{id:'space-b'}};render();await act(async()=>reject(new Error('旧空间失败')));expect(host.textContent).not.toContain('旧空间失败');expect((getByLabelText(host,/^采购成本 CNY/) as HTMLInputElement).value).toBe('');});
it('opens the actual cost report for the order selected in cost sources',async()=>{
 route.section='orders';render();field('成本来源订单','order');
 await click('查看订单核算');expect(go).toHaveBeenLastCalledWith('reports','order',{section:'actual'});
});
it('does not silently open another snapshot for a missing id',()=>{store.value.state.platform.pricing=[snapshot()];route={view:'pricing',id:'missing',section:'snapshots'};render();expect(host.textContent).toContain('未找到指定定价记录');expect(host.textContent).not.toContain('只读参数快照');});
it('does not claim a zero snapshot count or offer export before pricing data is read',()=>{
 store.value.state=null;store.value.error='模拟定价读取失败';render();
 expect(host.textContent).toContain('定价资料未读取');
 expect(getByRole(host,'tab',{name:'参数快照',exact:true})).toBeTruthy();
 expect((getByRole(host,'button',{name:'导出记录'}) as HTMLButtonElement).disabled).toBe(true);
 expect(host.textContent).not.toContain('保存定价记录');
});
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date());
function standard(profitMargin=20,commissionRate=5){store.value.state.orders[0].type='garment';store.value.state.platform.pricingParams=[{id:'std-1',family:'garment',version:1,profitMargin,commissionRate,effectiveFrom:'2026-01-01',reason:'年度定价会议',createdAt:'2026-01-01T00:00:00Z',createdBy:'总经理',createdById:'boss'}];}
it('prefills standard markup and commission when an order is chosen and shows the applicable version',async()=>{standard(18,3);render();field('来源订单 / 报价','o:order');expect((getByLabelText(host,/^成本加成率 %/) as HTMLInputElement).value).toBe('18');expect((getByLabelText(host,/^佣金率 %/) as HTMLInputElement).value).toBe('3');expect(host.querySelector('[data-pricing-standard]')?.textContent).toContain('成衣标准参数 V1：成本加成 18%、佣金 3%');});
it('requires a deviation reason below standard and freezes the version on the saved record',async()=>{standard();render();fill();field('成本加成率 %','15');await click('保存定价记录');expect(store.value.run).not.toHaveBeenCalled();expect(host.textContent).toContain('请填写偏离理由');field('偏离理由','老客户返单，总经理批准');await click('保存定价记录');expect(store.value.run.mock.calls[0][0].payload.deviationReason).toBe('老客户返单，总经理批准');const saved=store.value.state.platform.pricing[0];expect(saved.params).toMatchObject({id:'std-1',version:1,profitMargin:20});expect(saved.deviationReason).toBe('老客户返单，总经理批准');go('pricing',saved.id,{section:'snapshots'});expect(host.textContent).toContain('低于标准的偏离理由');expect(host.textContent).toContain('成衣标准参数 V1');});
it('offers the registered month-end USD rate without guessing one',async()=>{store.value.state.fxPeriodRates=[{id:'fx',code:'FX',month:today().slice(0,7),currency:'USD',rate:'7.1234',source:'人民银行中间价',createdAt:'',actor:''}];render();field('来源订单 / 报价','o:order');await click(`填入 ${today().slice(0,7)} 月末汇率 7.1234`);expect((getByLabelText(host,/^汇率 CNY \/ USD/) as HTMLInputElement).value).toBe('7.1234');});
it('lets pricing admins add a parameter version from the standard parameters tab',async()=>{route={view:'pricing',section:'params'};render();field('标准成本加成率','22.5');field('标准佣金率','4');field('参数调整原因','原料上涨');await click('保存参数版本');expect(store.value.run).toHaveBeenCalledWith({type:'platform.pricingParams.set',payload:{family:'garment',profitMargin:'22.5',commissionRate:'4',effectiveFrom:today(),reason:'原料上涨'}});expect(store.value.state.platform.pricingParams[0]).toMatchObject({version:1,profitMargin:22.5,commissionRate:4});expect(host.querySelector('[data-params-current="garment"]')?.textContent).toContain('加成 22.5%');});
it('keeps standard parameters read-only without pricing admin',()=>{store.write=false;route={view:'pricing',section:'params'};render();expect((getByRole(host,'button',{name:'保存参数版本'}) as HTMLButtonElement).disabled).toBe(true);expect(host.textContent).toContain('仅管理层（定价管理权限）可修改标准参数');});
it('masks approved purchase commitments in order cost sources without reports:admin permission',()=>{
 store.value.state.fulfillment.purchases=[{id:'po-1',orderId:'order',quantity:10,price:25,currency:'CNY',state:'approved'}] as any;
 route.section='orders';
 render();
 expect(getByRole(host,'table',{name:'订单成本来源'}).textContent).toContain('250.00 CNY');
 store.write=false;
 render();
 const tableText=getByRole(host,'table',{name:'订单成本来源'}).textContent!;
 expect(tableText).not.toContain('250.00 CNY');
 expect(tableText).toContain('已隐藏');
});
it('shows standard parameter and month-end FX quick-fill bar when pricing a quotation line',async()=>{
 standard(18,3);
 store.value.state.fxPeriodRates=[{id:'fx',code:'FX',month:today().slice(0,7),currency:'USD',rate:'7.1500',source:'人民银行中间价',createdAt:'',actor:''}];
 store.value.state.market.quotations=[{id:'q1',code:'QT-001',currency:'USD',customerId:'customer',status:'Draft',lines:[{id:'l1',style:'ST-1',name:'外套',qty:'100',unit:'件',family:'garment'}]}];
 render();
 field('来源订单 / 报价','q:q1:l1');
 const bar=host.querySelector('[data-pricing-standard]');
 expect(bar).toBeTruthy();
 expect(bar!.textContent).toContain('成衣标准参数 V1');
 await click(`填入 ${today().slice(0,7)} 月末汇率 7.1500`);
 expect((getByLabelText(host,/^汇率 CNY \/ USD/) as HTMLInputElement).value).toBe('7.1500');
});
it('defers pricingOrderEvidence calculation until the orders tab is active, avoiding O(O*(PO+PR)) on calculator keystrokes',async()=>{
 const state=store.value.state;
 const realPurchases=[{id:'po-lazy',orderId:'order',quantity:5,price:40,currency:'CNY',state:'approved'}];
 let purchaseReads=0;
 Object.defineProperty(state.fulfillment,'purchases',{
  configurable:true,
  get(){purchaseReads++;return realPurchases;},
 });
 render();
 expect(purchaseReads).toBe(0);
 field('采购成本 CNY','100');
 field('退税率 %（0–16）','13');
 field('汇率 CNY / USD','7.2');
 field('成本加成率 %','20');
 expect(purchaseReads).toBe(0);

 await act(async()=>getByRole(host,'tab',{name:'订单成本来源',exact:true}).click());
 expect(getByRole(document.body,'dialog').textContent).toContain('离开此页面？');
 await act(async()=>getByRole(document.body,'button',{name:'继续编辑'}).click());
 expect((getByLabelText(host,/^采购成本 CNY/) as HTMLInputElement).value).toBe('100');
 expect(purchaseReads).toBe(0);

 await act(async()=>getByRole(host,'tab',{name:'订单成本来源',exact:true}).click());
 await act(async()=>getByRole(document.body,'button',{name:'放弃更改离开'}).click());
 expect(purchaseReads).toBeGreaterThan(0);
 expect(getByRole(host,'table',{name:'订单成本来源'}).textContent).toContain('200.00 CNY');
});
it('refreshes memoized pricing columns and headers cleanly on zh-CN <-> en-US language switch',async()=>{
 store.value.state.platform.pricing=[snapshot()];
 route={view:'pricing',section:'snapshots'};
 try{
  setInterfaceLanguage('zh-CN');
  render();
  expect(host.textContent).toContain('定价与利润');
  expect(host.textContent).toContain('建议单价');

  await act(async()=>{
   setInterfaceLanguage('en-US');
   await ensureEnglishCatalogue();
  });
  expect(host.textContent).not.toContain('定价与利润');

  await act(async()=>{
   setInterfaceLanguage('zh-CN');
  });
  expect(host.textContent).toContain('定价与利润');
  expect(host.textContent).toContain('建议单价');
 }finally{
  act(()=>{setInterfaceLanguage('zh-CN');});
  localStorage.removeItem('bambook.device.locale');
 }
});

it('W32 (P1-5): displays needsManualReview warning and reviewReasons in linked fabric costing banner on calculator and apply card',async()=>{
 const state=store.value.state;
 const reviewReason='米重 900g 超出核价标准阶梯上限 800g，请人工复核';
 const warnSnap={
  id:'fc-warn-1',code:'FC-2026-009',standardId:'std-1',standardName:'经纬染织一厂',standardVersion:1,
  fabricName:'超重羊绒呢',
  input:{meterWeightGsm:900,yarnCount:16,colorCount:1,orderMeters:800,compositions:[{fiberKey:'wool',ratioPercent:100}]},
  result:{finalExFactoryPriceCny:128.5,needsManualReview:true,reviewReasons:[reviewReason],rawMaterialLines:[],rawMaterialCostCny:80,totalProcessingFeeCny:48.5,baseProcessingFee:24,orderTierAdjustment:0,weightAdjustment:4,selvedgeFee:0,seriesFee:0,specialBlendFee:0,specialBlendDetails:[],fixedFinishFees:[],fixedFinishTotal:0,customSpecialFees:[],customSpecialTotal:0,percentFinishFees:[],percentFinishTotal:0,baseExFactoryPriceCny:128.5,finalExFactoryPriceCnyExact:128.5,primaryFiberRatioPercent:100,baseFeeTierKind:'high',matchedOrderTier:{id:'t1',label:'常规',processingAdjustment:0,normalYieldFactor:1.15},matchedYarnTier:{inputYarnCount:16,matchedYarnCount:16,exactMatch:true,cappedAtMax:false,tierKind:'high',fee:24},notices:[]},
  createdAt:'2026-10-14T00:00:00Z',createdBy:'业务员',createdById:'actor',
 };
 state.platform.fabricCostSnapshots=[warnSnap];
 state.market.quotations=[{id:'q-warn',code:'QT-2026-W32',currency:'USD',customerId:'customer',status:'Draft',lines:[{id:'ql-w1',style:'FAB-900',name:'超重羊绒呢',qty:'800',unit:'米',family:'fabric'}]}];
 state.platform.pricing=[{...snapshot(),id:'pr-warn-1',orderId:'',quotationId:'q-warn',lineId:'ql-w1',fabricCostSnapshotId:'fc-warn-1'}];
 route={view:'pricing',id:'pr-warn-1',section:'snapshots'};
 render();
 await click('用于新试算');
 expect(host.textContent).toContain('已关联面料核价 FC-2026-009');
 expect(host.textContent).toContain('需人工复核');
 expect(host.querySelector('[data-fabric-manual-review-warning]')?.textContent).toContain(reviewReason);

 // 带回报价卡片选择该试算记录时同样展示人工复核预警
 field('待带回的试算','pr-warn-1');
 expect(host.textContent).toContain(reviewReason);
});

it('W32 (P0-1): supports 3-4 decimal purchase unit prices in pricingOrderEvidence and costEvidenceRows without throwing',()=>{
 store.value.state.fulfillment.purchases=[
  {id:'po-trim-3',code:'PO-T1',orderId:'order',supplier:'青禾辅料',description:'牛角扣',quantity:10000,price:0.085,currency:'CNY',state:'approved'},
  {id:'po-fab-3',code:'PO-F1',orderId:'order',supplier:'华鹿纺织',description:'特种里布',quantity:1000,price:3.455,currency:'USD',state:'approved'},
 ] as any;
 expect(pricingOrderEvidence(store.value.state)[0].commitments).toEqual([
  {currency:'CNY',amount:850},
  {currency:'USD',amount:3455},
 ]);
 const commitments=costEvidenceRows(store.value.state).filter(r=>r.kind==='commitment');
 expect(commitments.map(c=>({code:c.code,currency:c.currency,amount:c.amount}))).toEqual([
  {code:'PO-T1',currency:'CNY',amount:850},
  {code:'PO-F1',currency:'USD',amount:3455},
 ]);
});

it('W68: guards PricingApplyCard with synchronous lock, disables fields while applying, and drops stale errors on workspace switch',async()=>{
 const state=store.value.state;
 state.market.quotations=[{id:'q-apply',code:'QT-SYNTH-APPLY',currency:'USD',customerId:'customer',status:'Draft',lines:[{id:'ql-1',style:'ST-1',name:'合成样衣',qty:'100',unit:'件',family:'garment'}]}];
 state.platform.pricing=[{...snapshot(),id:'pr-apply-1',orderId:'',quotationId:'q-apply',lineId:'ql-1'}];
 let rejectRun!:(e:Error)=>void;
 store.value.run.mockReturnValue(new Promise((_,r)=>{rejectRun=r;}));
 render();
 field('待带回的试算','pr-apply-1');
 field('写入说明','按试算写入');
 const applyBtn=getByRole(host,'button',{name:'写入报价'}) as HTMLButtonElement;
 const noteInput=getByLabelText(host,/^写入说明/) as HTMLInputElement;
 const selectInput=getByLabelText(host,/^待带回的试算/) as HTMLSelectElement;
 await act(async()=>{applyBtn.click();applyBtn.click();});
 expect(store.value.run).toHaveBeenCalledTimes(1);
 expect(store.value.run).toHaveBeenCalledWith({type:'platform.pricing.apply',payload:{id:'pr-apply-1',note:'按试算写入'}});
 expect(applyBtn.disabled).toBe(true);
 expect(noteInput.disabled).toBe(true);
 expect(selectInput.disabled).toBe(true);
 store.value={...store.value,workspace:{id:'space-b'}};
 render();
 await act(async()=>rejectRun(new Error('旧空间写入失败')));
 expect(host.textContent).not.toContain('旧空间写入失败');
});

it('W68: only renders http/https source URLs with noopener noreferrer in MarketReferenceCard',()=>{
 store.market={
  fetchedAt:'2026-10-14T02:00:00Z',
  fx:[{currency:'USD',settlementBuy:7.12,centralReference:7.15,publishedAt:'2026-10-14T01:00:00Z',source:'合成银行'}],
  materials:[
   {key:'safe',name:'合成原料 A',spec:'标准',market:'合成市场',price:120,unit:'元/kg',date:'2026-10-14',url:'https://example.com/spot-a'},
   {key:'unsafe-js',name:'合成原料 B',spec:'标准',market:'合成市场',price:90,unit:'元/kg',date:'2026-10-14',url:'javascript:void(0)'},
   {key:'unsafe-data',name:'合成原料 C',spec:'标准',market:'合成市场',price:80,unit:'元/kg',date:'2026-10-14',url:'data:text/html,unsafe'},
  ],
  missing:[],
 };
 render();
 const links=[...host.querySelectorAll('a')];
 expect(links).toHaveLength(1);
 expect(links[0].getAttribute('href')).toBe('https://example.com/spot-a');
 expect(links[0].getAttribute('rel')).toBe('noopener noreferrer');
 expect(links[0].getAttribute('target')).toBe('_blank');
});

it('W68: releases calculator unsaved guard after successful save and re-arms on subsequent edit',async()=>{
 render();
 fill();
 const dirtyEvt=new Event('beforeunload',{cancelable:true});
 window.dispatchEvent(dirtyEvt);
 expect(dirtyEvt.defaultPrevented).toBe(true);
 await click('保存定价记录');
 const savedEvt=new Event('beforeunload',{cancelable:true});
 window.dispatchEvent(savedEvt);
 expect(savedEvt.defaultPrevented).toBe(false);
 field('采购成本 CNY','120');
 const reDirtyEvt=new Event('beforeunload',{cancelable:true});
 window.dispatchEvent(reDirtyEvt);
 expect(reDirtyEvt.defaultPrevented).toBe(true);
});

it('W87: beijingMinute returns em-dash for invalid timestamps instead of throwing RangeError',()=>{
 expect(beijingMinute('bad-date')).toBe('—');
 expect(beijingMinute('')).toBe('—');
 expect(beijingMinute('2026-10-14T02:05:00Z')).toBe('2026-10-14 10:05');
});

it('W87: chooseSource clears stale fabricCostSnapshotId when switching from an existing source to another',async()=>{
 const state=store.value.state;
 state.orders.push({id:'order-2',code:'ORDER-2',customerId:'customer',customer:'客户2',amount:500,currency:'USD'} as any);
 state.platform.fabricCostSnapshots=[{
  id:'fc-snap-1',code:'FC-001',standardId:'std-1',standardName:'合成标准',standardVersion:1,
  fabricName:'合成样布',
  input:{meterWeightGsm:500,yarnCount:20,colorCount:1,orderMeters:1000,compositions:[{fiberKey:'wool',ratioPercent:100}]},
  result:{finalExFactoryPriceCny:87.5,needsManualReview:false,reviewReasons:[],rawMaterialLines:[],rawMaterialCostCny:57.5,totalProcessingFeeCny:30,baseProcessingFee:30,orderTierAdjustment:0,weightAdjustment:0,selvedgeFee:0,seriesFee:0,specialBlendFee:0,specialBlendDetails:[],fixedFinishFees:[],fixedFinishTotal:0,customSpecialFees:[],customSpecialTotal:0,percentFinishFees:[],percentFinishTotal:0,baseExFactoryPriceCny:87.5,finalExFactoryPriceCnyExact:87.5,primaryFiberRatioPercent:100,baseFeeTierKind:'high',matchedOrderTier:{id:'t1',label:'常规',processingAdjustment:0,normalYieldFactor:1.15},matchedYarnTier:{inputYarnCount:20,matchedYarnCount:20,exactMatch:true,cappedAtMax:false,tierKind:'high',fee:30},notices:[]},
  createdAt:'2026-10-14T00:00:00Z',createdBy:'合成员',createdById:'actor',
 } as any];
 state.platform.pricing=[{...snapshot(),id:'pr-with-fc',fabricCostSnapshotId:'fc-snap-1'}];
 route={view:'pricing',id:'pr-with-fc',section:'snapshots'};
 render();
 await click('用于新试算');
 expect(host.textContent).toContain('已关联面料核价 FC-001');
 field('来源订单 / 报价','o:order-2');
 expect(host.textContent).not.toContain('已关联面料核价 FC-001');
});

it('W107: paginates pricing snapshots and order cost evidence independently at 20/page with filter reset and immutable clamp', async () => {
 const baseSnap = snapshot();
 const makeSnaps = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => {
   const n = String(i + 1).padStart(2, '0');
   return { ...baseSnap, id: `pg-snap-${prefix}-${n}`, basis: `依据-${prefix}-${n}` };
  });
 const makeOrders = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => {
   const n = String(i + 1).padStart(2, '0');
   return { id: `pg-ord-${prefix}-${n}`, code: `ORD-${prefix}-${n}`, customerId: 'customer', customer: '客户', amount: 300, currency: 'USD' } as any;
  });
 const setData = (pricing: any[], orders: any[]) => {
  const prev = store.value.state;
  store.value = { ...store.value, state: { ...prev, orders, platform: { ...prev.platform, pricing } } };
 };

 // 1) Snapshots tab
 setData([...makeSnaps(22, 'KEEP'), ...makeSnaps(20, 'DROP')], makeOrders(1, 'BASE'));
 route = { view: 'pricing', section: 'snapshots' };
 render();
 const snapTable = () => getByRole(host, 'table', { name: '定价参数快照' });
 const rowsOf = (el: HTMLElement) => [...el.querySelectorAll('.mist-tr')];
 expect(rowsOf(snapTable())).toHaveLength(20);
 expect(host.textContent).toContain('1 / 3');

 await click('下一页');
 await click('下一页');
 expect(host.textContent).toContain('3 / 3');
 expect(rowsOf(snapTable())).toHaveLength(2);

 const snapSearch = host.querySelector('input[placeholder*="搜索订单、客户、依据或记录编号"]') as HTMLInputElement;
 act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(snapSearch, '依据-KEEP-');
  snapSearch.dispatchEvent(new Event('input', { bubbles: true }));
 });
 expect(host.textContent).toContain('1 / 2');
 expect(rowsOf(snapTable())).toHaveLength(20);
 await click('导出记录');
 expect(store.csv.mock.calls.at(-1)![2]).toHaveLength(22);

 await click('下一页');
 expect(host.textContent).toContain('2 / 2');
 expect(rowsOf(snapTable())).toHaveLength(2);

 setData([...makeSnaps(20, 'KEEP'), ...makeSnaps(20, 'DROP')], store.value.state.orders);
 render();
 expect(host.querySelector('.mist-tfoot-pg')).toBeNull();
 expect(rowsOf(snapTable())).toHaveLength(20);

 setData([...makeSnaps(21, 'KEEP'), ...makeSnaps(20, 'DROP')], store.value.state.orders);
 render();
 expect(host.textContent).toContain('1 / 2');
 expect(rowsOf(snapTable())).toHaveLength(20);

 // 2) Orders cost evidence tab
 setData(store.value.state.platform.pricing, [...makeOrders(22, 'KEEP'), ...makeOrders(20, 'DROP')]);
 route = { view: 'pricing', section: 'orders' };
 render();
 const evTable = () => getByRole(host, 'table', { name: '订单成本来源' });
 expect(rowsOf(evTable())).toHaveLength(20);
 expect(host.textContent).toContain('1 / 3');

 await click('下一页');
 await click('下一页');
 expect(host.textContent).toContain('3 / 3');
 expect(rowsOf(evTable())).toHaveLength(2);

 const ordSearch = host.querySelector('input[placeholder*="搜索订单或客户"]') as HTMLInputElement;
 act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(ordSearch, 'ORD-KEEP-');
  ordSearch.dispatchEvent(new Event('input', { bubbles: true }));
 });
 expect(host.textContent).toContain('1 / 2');
 expect(rowsOf(evTable())).toHaveLength(20);

 await click('下一页');
 expect(host.textContent).toContain('2 / 2');
 setData(store.value.state.platform.pricing, [...makeOrders(20, 'KEEP'), ...makeOrders(20, 'DROP')]);
 render();
 expect(host.querySelector('.mist-tfoot-pg')).toBeNull();
 expect(rowsOf(evTable())).toHaveLength(20);

 setData(store.value.state.platform.pricing, [...makeOrders(21, 'KEEP'), ...makeOrders(20, 'DROP')]);
 render();
 expect(host.textContent).toContain('1 / 2');
 expect(rowsOf(evTable())).toHaveLength(20);
});

it('W120: formats quote line unit with uiUnit in en-US and avoids trailing space on empty unit', async () => {
 store.value.state.market = {
  quotations: [
   {
    id: 'q-unit',
    code: 'QT-UNIT-1',
    customerId: 'customer',
    currency: 'USD',
    status: 'Draft',
    lines: [
     { id: 'l-pcs', style: 'ST-PCS', name: '样衣', qty: '100', unit: '个', price: '10', amount: '1000' },
     { id: 'l-empty', style: 'ST-EMP', name: '无单位', qty: '50', unit: '', price: '8', amount: '400' },
    ],
   },
  ],
 };
 try {
  await act(async () => {
   setInterfaceLanguage('en-US');
   await ensureEnglishCatalogue();
  });
  route = { view: 'pricing' };
  render();
  const options = [...host.querySelectorAll('option')].map(o => o.textContent || '');
  expect(options.some(text => text.includes('ST-PCS · 100 pcs · USD'))).toBe(true);
  expect(options.some(text => text.includes('ST-EMP · 50 · USD'))).toBe(true);
  expect(options.some(text => text.includes('50  · USD'))).toBe(false);
 } finally {
  act(() => { setInterfaceLanguage('zh-CN'); });
  localStorage.removeItem('bambook.device.locale');
 }
});

it('W135: captures workspace revision when editing calculator and applying pricing trial despite background revision bumps', async () => {
 store.value = { ...store.value, workspace: { id: 'space-a', revision: 4 } };
 render();
 fill();
 store.value = { ...store.value, workspace: { id: 'space-a', revision: 9 } };
 render();
 await click('保存定价记录');
 expect(store.value.run).toHaveBeenCalledWith(
  { type: 'platform.pricing.save', payload: { orderId: 'order', currency: 'USD', basis: valid.basis, purchaseCostCny: 100, refundRate: 13, exchangeRate: 7.2, profitMargin: 20, commissionRate: 5 } },
  { expectedRevision: 4 },
 );

 const state = store.value.state;
 state.market.quotations = [{
  id: 'q-rev', code: 'QT-REV-1', customerId: 'customer', currency: 'USD', status: 'Draft',
  lines: [{ id: 'l-rev', style: 'ST-REV', name: '样衣', qty: '10', unit: '件', price: '20', amount: '200' }],
 }];
 state.platform.pricing.push({
  ...snapshot(), id: 'pr-rev-1', quotationId: 'q-rev', lineId: 'l-rev', orderId: '', appliedAt: undefined,
 });
 store.value = { ...store.value, workspace: { id: 'space-a', revision: 3 } };
 store.value.run.mockClear();
 render();
 field('待带回的试算', 'pr-rev-1');
 field('写入说明', '旧版本写入');
 store.value = { ...store.value, workspace: { id: 'space-a', revision: 7 } };
 render();
 await click('写入报价');
 expect(store.value.run).toHaveBeenCalledWith(
  { type: 'platform.pricing.apply', payload: { id: 'pr-rev-1', note: '旧版本写入' } },
  { expectedRevision: 3 },
 );
});

it('W135: guards external route section switches when calculator draft is dirty without looping', async () => {
 render();
 fill();
 route = { view: 'pricing', section: 'orders' };
 render();
 expect(document.body.textContent).toContain('离开此页面？');
 expect((getByLabelText(host, /^采购成本 CNY/) as HTMLInputElement).value).toBe('100');

 await click('继续编辑');
 expect(document.body.textContent).not.toContain('离开此页面？');
 expect((getByLabelText(host, /^采购成本 CNY/) as HTMLInputElement).value).toBe('100');

 render();
 expect(document.body.textContent).not.toContain('离开此页面？');

 route = { view: 'pricing', section: 'snapshots' };
 render();
 expect(document.body.textContent).toContain('离开此页面？');
 await click('放弃更改离开');
 expect(host.textContent).toContain('保存记录为只读快照');
});

it('W135-fix: preserves expectedRevision=0, resets PricingApplyCard on same-workspace account switch, and clears draft on non-dirty external tab switch', async () => {
 store.value = { ...store.value, workspace: { id: 'space-a', revision: 0 } };
 const state = store.value.state;
 state.market.quotations = [{
  id: 'q-zero', code: 'QT-ZERO-1', customerId: 'customer', currency: 'USD', status: 'Draft',
  lines: [{ id: 'l-zero', style: 'ST-Z', name: '零版本样衣', qty: '5', unit: '件', price: '10', amount: '50' }],
 }];
 state.platform.pricing.push({
  ...snapshot(), id: 'pr-zero-1', quotationId: 'q-zero', lineId: 'l-zero', orderId: '', appliedAt: undefined,
 });
 render();
 field('待带回的试算', 'pr-zero-1');
 field('写入说明', '初始零版本说明');
 // Switch actor within the same workspace: draft & pickedRevisionRef must reset
 store.actorId = 'actor-2';
 store.value = { ...store.value, workspace: { id: 'space-a', revision: 5 } };
 render();
 expect((getByLabelText(host, /^待带回的试算/) as HTMLSelectElement).value).toBe('');
 expect((getByLabelText(host, /^写入说明/) as HTMLInputElement).value).toBe('');

 // Save calculator at revision 0 -> must explicitly send { expectedRevision: 0 }
 store.value = { ...store.value, workspace: { id: 'space-a', revision: 0 } };
 render();
 fill();
 store.value = { ...store.value, workspace: { id: 'space-a', revision: 3 } };
 render();
 await click('保存定价记录');
 expect(store.value.run).toHaveBeenCalledWith(
  expect.objectContaining({ type: 'platform.pricing.save' }),
  { expectedRevision: 0 },
 );

 // Non-dirty external route change out of calculator resets calculator draft state cleanly
 route = { view: 'pricing', section: 'orders' };
 render();
 expect(document.body.textContent).not.toContain('离开此页面？');
 route = { view: 'pricing', section: 'calculator' };
 render();
 expect((getByLabelText(host, /^采购成本 CNY/) as HTMLInputElement).value).toBe('');
});

it('W166: aligns calculator numeric input bounds and pricing params effective date min with server constraints', () => {
 render();
 expect((getByLabelText(host, /^采购成本 CNY/) as HTMLInputElement).getAttribute('min')).toBe('0.0001');
 expect((getByLabelText(host, /^采购成本 CNY/) as HTMLInputElement).getAttribute('max')).toBeNull();
 expect((getByLabelText(host, /^退税率 %（0–16）/) as HTMLInputElement).getAttribute('min')).toBe('0');
 expect((getByLabelText(host, /^退税率 %（0–16）/) as HTMLInputElement).getAttribute('max')).toBe('16');
 expect((getByLabelText(host, /^汇率 CNY \/ USD/) as HTMLInputElement).getAttribute('min')).toBe('0.0001');
 expect((getByLabelText(host, /^汇率 CNY \/ USD/) as HTMLInputElement).getAttribute('max')).toBeNull();
 expect((getByLabelText(host, /^成本加成率 %/) as HTMLInputElement).getAttribute('min')).toBe('0');
 expect((getByLabelText(host, /^成本加成率 %/) as HTMLInputElement).getAttribute('max')).toBeNull();
 expect((getByLabelText(host, /^佣金率 %/) as HTMLInputElement).getAttribute('min')).toBe('0');
 expect((getByLabelText(host, /^佣金率 %/) as HTMLInputElement).getAttribute('max')).toBe('100');

 route = { view: 'pricing', section: 'params' };
 render();
 expect((getByLabelText(host, /^参数生效日/) as HTMLInputElement).getAttribute('min')).toBe(today());
});

it('W178: formats snapshot createdAt and BOC FX publishedAt using Asia/Shanghai business date across UTC midnight', async () => {
 store.value.state.platform.pricing = [{ ...snapshot(), createdAt: '2026-12-20T18:00:00Z' }];
 route = { view: 'pricing', section: 'snapshots' };
 render();
 const table = getByRole(host, 'table', { name: '定价参数快照' });
 expect(table.textContent).toContain('2026-12-21');
 expect(table.textContent).not.toContain('2026-12-20');

 const searchInput = host.querySelector('input[type="search"], input[placeholder*="搜索"]') as HTMLInputElement;
 act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(searchInput, '2026-12-21');
  searchInput.dispatchEvent(new Event('input', { bubbles: true }));
 });
 expect(getByRole(host, 'table', { name: '定价参数快照' }).textContent).toContain('2026-12-21');

 store.market = {
  fetchedAt: '2026-12-20T18:05:00Z',
  fx: [{ currency: 'USD', settlementBuy: 7.1234, centralReference: 7.1, source: 'BOC', publishedAt: '2026-12-20T18:00:00Z' }],
  materials: [],
  missing: [],
 };
 route = { view: 'pricing', section: 'calculator' };
 render();
 field('来源订单 / 报价', 'o:order');
 await click('填入中行结汇价 7.1234');
 const basisInput = getByLabelText(host, /^汇率、税率和成本依据/) as HTMLTextAreaElement;
 expect(basisInput.value).toContain('2026-12-21');
 expect(basisInput.value).not.toContain('2026-12-20');
});

it('W178: ignores stale PricingApplyCard completion after A→B→A workspace switch', async () => {
 const state = store.value.state;
 state.market.quotations = [{
  id: 'q-aba', code: 'QT-ABA-1', customerId: 'customer', currency: 'USD', status: 'Draft',
  lines: [{ id: 'l-aba', style: 'ST-ABA', name: '往返样衣', qty: '5', unit: '件', price: '10', amount: '50' }],
 }];
 state.platform.pricing = [{
  ...snapshot(), id: 'pr-aba-1', quotationId: 'q-aba', lineId: 'l-aba', orderId: '', appliedAt: undefined,
 }];
 let rejectOld!: (e: Error) => void;
 let resolveOld!: (v: any) => void;
 store.value.run
  .mockImplementationOnce(() => new Promise((_, r) => { rejectOld = r; }))
  .mockImplementationOnce(() => new Promise(r => { resolveOld = r; }));

 // 1) Start in A, switch A -> B -> A, reject stale A
 render();
 field('待带回的试算', 'pr-aba-1');
 field('写入说明', '首次A说明');
 await click('写入报价');

 store.value = { ...store.value, workspace: { id: 'space-b', revision: 2 } };
 render();
 store.value = { ...store.value, workspace: { id: 'space-a', revision: 3 } };
 render();

 field('待带回的试算', 'pr-aba-1');
 field('写入说明', '新A说明');
 await act(async () => { rejectOld(new Error('旧请求A失败')); });
 expect(host.textContent).not.toContain('旧请求A失败');
 expect((getByLabelText(host, /^写入说明/) as HTMLInputElement).value).toBe('新A说明');

 // 2) Start in A again, switch A -> B -> A, resolve stale A (must not wipe fresh draft or toast)
 await click('写入报价');
 store.value = { ...store.value, workspace: { id: 'space-b', revision: 4 } };
 render();
 store.value = { ...store.value, workspace: { id: 'space-a', revision: 5 } };
 render();
 field('待带回的试算', 'pr-aba-1');
 field('写入说明', '第二次A说明');
 await act(async () => { resolveOld({ result: { id: 'pr-aba-1' }, requestId: 'stale-ok', revision: 5 }); });
 expect(document.body.textContent).not.toContain('已写入报价单价');
 expect((getByLabelText(host, /^写入说明/) as HTMLInputElement).value).toBe('第二次A说明');
});

it('W178-R1: under React.StrictMode, A1(in-flight) → B → A2(in-flight) keeps A2 locked and intact when A1 settles', async () => {
 const state = store.value.state;
 state.market.quotations = [{
  id: 'q-sm', code: 'QT-SM-1', customerId: 'customer', currency: 'USD', status: 'Draft',
  lines: [{ id: 'l-sm', style: 'ST-SM', name: '严格模式样衣', qty: '3', unit: '件', price: '12', amount: '36' }],
 }];
 state.platform.pricing = [{
  ...snapshot(), id: 'pr-sm-1', quotationId: 'q-sm', lineId: 'l-sm', orderId: '', appliedAt: undefined,
 }];
 let rejectA1!: (e: Error) => void;
 let resolveA2!: (v: any) => void;
 store.value.run
  .mockImplementationOnce(() => new Promise((_, r) => { rejectA1 = r; }))
  .mockImplementationOnce(() => new Promise(r => { resolveA2 = r; }));

 const renderStrict = () => act(() => root.render(
  <React.StrictMode>
   <MistRoot>
    <ToastProvider>
     <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
      <PricingPage />
     </Nav.Provider>
    </ToastProvider>
   </MistRoot>
  </React.StrictMode>,
 ));

 renderStrict();
 field('待带回的试算', 'pr-sm-1');
 field('写入说明', 'A1说明');
 await act(async () => { getAllByRole(document.body, 'button', { name: '写入报价', exact: true })[0].click(); });
 expect(store.value.run).toHaveBeenCalledTimes(1);

 store.value = { ...store.value, workspace: { id: 'space-b', revision: 2 } };
 renderStrict();
 store.value = { ...store.value, workspace: { id: 'space-a', revision: 3 } };
 renderStrict();

 field('待带回的试算', 'pr-sm-1');
 field('写入说明', 'A2说明');
 await act(async () => { getAllByRole(document.body, 'button', { name: '写入报价', exact: true })[0].click(); });
 expect(store.value.run).toHaveBeenCalledTimes(2);
 expect((getByRole(host, 'button', { name: '写入报价' }) as HTMLButtonElement).disabled).toBe(true);

 // A1 rejects while A2 is still in flight: must NOT surface error, clear lock, or reset A2 draft
 await act(async () => { rejectA1(new Error('过期A1错误')); });
 expect(host.textContent).not.toContain('过期A1错误');
 expect((getByRole(host, 'button', { name: '写入报价' }) as HTMLButtonElement).disabled).toBe(true);
 expect((getByLabelText(host, /^写入说明/) as HTMLInputElement).value).toBe('A2说明');

 // A2 resolves cleanly: clears lock, resets draft, and shows toast
 await act(async () => { resolveA2({ result: { id: 'pr-sm-1' }, requestId: 'a2-ok', revision: 4 }); });
 expect(document.body.textContent).toContain('已写入报价单价');
 expect((getByLabelText(host, /^写入说明/) as HTMLInputElement).value).toBe('');
});

it('W178: preserves dynamic Select option labels and wraps Banner reviewReasons in span under en-US', async () => {
 const state = store.value.state;
 state.orders = [{ id: 'ord-dyn', code: '保存', customerId: 'customer', customer: '客户', amount: 100, currency: 'USD' }] as any;
 state.market.quotations = [{
  id: 'q-rev-lbl', code: '确认', customerId: 'customer', currency: 'USD', status: 'Draft',
  lines: [{ id: 'l-rev-lbl', style: 'ST-R', name: '样衣', qty: '2', unit: '件', price: '10', amount: '20' }],
 }];
 state.platform.fabricCostSnapshots = [{
  id: 'fc-warn-1',
  code: 'FC-WARN-1',
  standardId: 'std-1',
  standardName: 'Mill A',
  standardVersion: 1,
  createdAt: '2026-12-20T00:00:00Z',
  result: { finalExFactoryPriceCny: 88, needsManualReview: true, reviewReasons: ['保存'] },
 }] as any;
 state.platform.pricing = [{
  ...snapshot(), id: 'pr-warn-1', quotationId: 'q-rev-lbl', lineId: 'l-rev-lbl', orderId: '', fabricCostSnapshotId: 'fc-warn-1', appliedAt: undefined,
 }];
 try {
  await act(async () => {
   setInterfaceLanguage('en-US');
   await ensureEnglishCatalogue();
  });
  route = { view: 'pricing', section: 'calculator' };
  render();
  const applySelect = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'pr-warn-1')) as HTMLSelectElement;
  expect(applySelect).toBeTruthy();
  const applyOptions = [...applySelect.options].map(o => o.textContent || '');
  expect(applyOptions[0]).not.toBe('请选择');
  expect(applyOptions.some(t => t.includes('确认'))).toBe(true);

  act(() => {
   Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(applySelect, 'pr-warn-1');
   applySelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const banners = [...host.querySelectorAll('.mist-banner')];
  const reviewBanner = banners.find(b => b.textContent?.includes('FC-WARN-1'));
  expect(reviewBanner).toBeTruthy();
  expect(reviewBanner?.querySelector('p > span')?.textContent).toBe('保存');

  route = { view: 'pricing', section: 'snapshots' };
  render();
  const allOptions = [...host.querySelectorAll('option')].map(o => o.textContent || '');
  expect(allOptions).toContain('保存');
  expect(allOptions).not.toContain('全部订单');

  route = { view: 'pricing', section: 'orders' };
  render();
  const orderOptions = [...host.querySelectorAll('option')].map(o => o.textContent || '');
  expect(orderOptions).toContain('保存');
  expect(orderOptions).not.toContain('全部订单');
 } finally {
  act(() => { setInterfaceLanguage('zh-CN'); });
  localStorage.removeItem('bambook.device.locale');
 }
});

it('W5-C: hides useless 清除筛选 when rows are empty, routes to calculator when canWrite, and uses concise banner copy', async () => {
 store.value.state.orders = [];
 store.value.state.platform.pricing = [];
 store.write = true;
 route = { view: 'pricing', section: 'orders' };
 render();
 expect(host.textContent).toContain('仅列定价参考成本，实际毛利见订单核算。');

 route = { view: 'pricing', section: 'snapshots' };
 render();
 expect(host.textContent).toContain('完成定价试算并保存后显示');
 expect(queryByRole(host, 'button', { name: '清除筛选' })).toBeNull();
 const toCalc = getByRole(host, 'button', { name: '前往定价试算' });
 await act(async () => toCalc.click());
 expect(getByRole(host, 'tab', { name: '定价试算' }).getAttribute('aria-selected')).toBe('true');

 // Read-only notice is concise and hides 前往定价试算
 store.write = false;
 route = { view: 'pricing', section: 'snapshots' };
 render();
 expect(host.textContent).toContain('仅可查看，不能保存或修改试算。');
 expect(queryByRole(host, 'button', { name: '前往定价试算' })).toBeNull();
 expect(queryByRole(host, 'button', { name: '清除筛选' })).toBeNull();
 store.write = true;
});
