// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getByRole,getAllByRole,getByLabelText,queryByRole,within} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {ensureEnglishCatalogue,setInterfaceLanguage,ui,uiText} from '../../../../../services/interfaceLanguage';
import {PageNavigationGuardContext,usePageNavigationController} from '../../../../../components/mist/pageNavigation';
import {createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import type {FulfillmentQcTask} from '../../../../../server/src/shared/mistFulfillment';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({state:null as MistState|null,workspace:{id:'space',revision:0},loading:false,error:'',saving:false,pending:null,run:vi.fn(),refresh:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn()}));
const session=vi.hoisted(()=>({id:'qc-a',sessionKey:'s',denied:new Set<string>(),nullable:false}));
const reviews=vi.hoisted(()=>({loaded:false,readError:'',busy:false,intent:null,rows:[] as any[],decide:vi.fn(),clearError:vi.fn()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store}));
vi.mock('../../runtime/reviews',()=>({useOptionalMistReviews:()=>reviews.loaded?reviews:null,useMistReviews:()=>reviews}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:{id:session.id,displayName:'QC甲'},sessionKey:session.sessionKey,hasPermission:(p:string)=>!session.denied.has(p),canAccessView:()=>true}); return { useMistSession, useOptionalMistSession: ()=>session.nullable?null:useMistSession() }; });
import {QcWorkbenchPage} from './QcWorkbenchPage';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;const go=vi.fn();
function render(id?:string,mode:'full'|'list'=id?'full':'list',source:{versionId?:string;productionId?:string}={}){const detail=mode==='full'?mode:undefined;act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'qc-workbench',id,detail,...source},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><QcWorkbenchPage/></Nav.Provider></ToastProvider></MistRoot>));}
async function click(node:HTMLElement){await act(async()=>node.click());}
function choose(select:HTMLSelectElement,value:string){act(()=>{select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));});}
function typeInto(input:HTMLInputElement|HTMLTextAreaElement,value:string){act(()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}
function task(id:string,patch:Partial<FulfillmentQcTask>={}):FulfillmentQcTask{return {id,code:id.toUpperCase(),source:{kind:'orderLine',orderId:'o',lineId:'l'},domain:'garment',kind:'sample',factory:'华美制衣',location:'一号车间',contact:'',due:'2026-10-20',requestedBy:'业务员',assignee:'',state:'pending',reportIds:[],createdAt:'2026-10-10T08:00:00Z',...patch};}
it('does not offer a development incoming original as a returned factory QC source',async()=>{
 store.state!.devs.push({id:'incoming-dev',code:'DEV-IN',values:{domain:'fabric'}}as any);store.state!.versions.push({id:'factory-version',devId:'incoming-dev',label:'R1-A-1',factory:'试样厂',returnedAt:'2026-10-13T08:00:00Z'}as any);
 const common={name:'棉斜纹',category:'面料',form:'米样',unit:'米',quantity:1,available:1,size:'',color:'',location:'A01',fileIds:[],note:'',createdAt:'2026-10-13T08:00:00Z'};
 store.state!.fulfillment.samples.push({...common,id:'incoming-original',code:'SMP-INCOMING',source:{kind:'developmentIncoming',devId:'incoming-dev',receiptId:'receipt'}}as any,{...common,id:'returned-factory',code:'SMP-RETURNED',source:{kind:'version',devId:'incoming-dev',versionId:'factory-version'}}as any);
 render();await click(getAllByRole(host,'button',{name:'从来源发起QC'})[0]);const select=getByRole(host,'combobox',{name:'送检来源'})as HTMLSelectElement;const values=[...select.options].map(option=>option.value);expect(values).toContain('sample:returned-factory');expect(values).not.toContain('sample:incoming-original');expect(store.run).not.toHaveBeenCalled();
});
beforeEach(()=>{store.loading=false;store.error='';store.saving=false;store.pending=null;store.workspace={id:'space',revision:0};session.id='qc-a';session.sessionKey='s';session.denied=new Set();session.nullable=false;reviews.loaded=false;reviews.readError='';reviews.busy=false;reviews.intent=null;reviews.rows=[];reviews.decide.mockReset();reviews.clearError.mockReset();store.state=createMistState({id:()=>crypto.randomUUID(),now:'2026-10-13T10:00:00Z',actorName:'QC甲'},'empty');store.run.mockReset();store.run.mockResolvedValue({result:{}});go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});

function fabricDevelopmentTask(){
 store.state!.devs.push({id:'fabric-dev',code:'DEV-FABRIC',values:{domain:'fabric'},versionIds:['fabric-version']} as any);store.state!.versions.push({id:'fabric-version',devId:'fabric-dev',label:'R1-A-1',returnedAt:'2026-10-13T08:00:00Z',confirmations:[],fileIds:[],qc:null} as any);
 store.state!.fulfillment.qcTasks.push(task('fabric-dev-qc',{domain:'fabric',source:{kind:'version',devId:'fabric-dev',versionId:'fabric-version'},state:'working',assignee:'QC甲',assigneeId:'qc-a'}));
}
async function physicalReportDraft(){
 fabricDevelopmentTask();const t=store.state!.fulfillment.qcTasks[0];t.sampleId='draft-physical';
 store.state!.fulfillment.samples.push({id:'draft-physical',code:'SMP-DRAFT',source:t.source,name:'面料样',category:'面料',form:'米样',size:'幅宽150cm',color:'灰',quantity:1,available:1,unit:'米',fileIds:[],qualityRevision:1,location:'样品室',note:''} as any);
 render(t.id);await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'pass');typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'PHYSICAL-DRAFT');typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'按当前灰色实物核对');
 await click(getByRole(host,'button',{name:'添加面料实测'}));typeInto(getByRole(host,'textbox',{name:'实测项目 1'}) as HTMLInputElement,'幅宽');typeInto(getByRole(host,'textbox',{name:'实测值 1'}) as HTMLInputElement,'150');typeInto(getByRole(host,'textbox',{name:'原单位 1'}) as HTMLInputElement,'cm');
 await click(getByRole(host,'button',{name:'提交报告'}));return t.id;
}
it('retains a report draft and blocks final confirmation after the physical sample changed',async()=>{
 const id=await physicalReportDraft();store.state=structuredClone(store.state!);store.state.fulfillment.samples[0].color='红';store.state.fulfillment.samples[0].qualityRevision=2;store.workspace.revision=1;render(id);
 await click(getByRole(getByRole(document.body,'dialog',{name:'确认提交QC报告'}),'button',{name:'确认提交'}));
 expect(store.run).not.toHaveBeenCalled();expect(host.textContent).toContain('实物或QC任务已更新，请重新打开后核对');
 expect((getByRole(host,'textbox',{name:'实测值 1'}) as HTMLInputElement).value).toBe('150');
});
it('binds a checked report to the current revision after unrelated synchronization',async()=>{
 const id=await physicalReportDraft();store.state=structuredClone(store.state!);store.state.settings.profileName='新简称';store.workspace.revision=7;render(id);
 await click(getByRole(getByRole(document.body,'dialog',{name:'确认提交QC报告'}),'button',{name:'确认提交'}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.qc.report',payload:expect.objectContaining({report:'PHYSICAL-DRAFT'})}),{expectedRevision:7});
});
it('submits fabric development values with original units instead of garment standards and tolerances',async()=>{
 fabricDevelopmentTask();render('fabric-dev-qc');await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));expect(queryByRole(host,'button',{name:'增加测量点'})).toBeNull();await click(getByRole(host,'button',{name:'添加面料实测'}));
 typeInto(getByRole(host,'textbox',{name:'实测项目 1'}) as HTMLInputElement,'克重');typeInto(getByRole(host,'textbox',{name:'实测值 1'}) as HTMLInputElement,'98');typeInto(getByRole(host,'textbox',{name:'原单位 1'}) as HTMLInputElement,'g/m²');
 await click(getByRole(host,'button',{name:'添加面料实测'}));typeInto(getByRole(host,'textbox',{name:'实测项目 2'}) as HTMLInputElement,'有效幅宽');typeInto(getByRole(host,'textbox',{name:'实测值 2'}) as HTMLInputElement,'144');typeInto(getByRole(host,'textbox',{name:'原单位 2'}) as HTMLInputElement,'cm');
 choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'reject');typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'FABRIC-01');typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'克重与有效幅宽不符合本次要求');await click(getByRole(host,'button',{name:'提交报告'}));const rejectConfirmBtn=getByRole(getByRole(document.body,'dialog',{name:'确认提交QC报告'}),'button',{name:'确认提交'});expect(rejectConfirmBtn.getAttribute('data-variant')).toBe('danger');await click(rejectConfirmBtn);
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.qc.report',payload:expect.objectContaining({id:'fabric-dev-qc',domain:'fabric',measurements:[],fabricMeasurements:[{property:'克重',actual:98,unit:'g/m²'},{property:'有效幅宽',actual:144,unit:'cm'}]})}),{expectedRevision:0});
});
it.each(['sample','production'] as const)('records original units for fabric %s QC outside development',async kind=>{
 store.state!.fulfillment.qcTasks.push(task('fabric-physical',{domain:'fabric',kind,state:'working',assignee:'QC甲',assigneeId:'qc-a',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p'}}));
 render('fabric-physical');await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));expect(queryByRole(host,'button',{name:'增加测量点'})).toBeNull();await click(getByRole(host,'button',{name:'添加面料实测'}));
 typeInto(getByRole(host,'textbox',{name:'实测项目 1'}) as HTMLInputElement,'克重');typeInto(getByRole(host,'textbox',{name:'实测值 1'}) as HTMLInputElement,'418.5');typeInto(getByRole(host,'textbox',{name:'原单位 1'}) as HTMLInputElement,'g/m²');
 choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'pass');typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'PHYSICAL-FABRIC');typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'仅本次实际检查范围');await click(getByRole(host,'button',{name:'提交报告'}));const passConfirmBtn=getByRole(getByRole(document.body,'dialog',{name:'确认提交QC报告'}),'button',{name:'确认提交'});expect(passConfirmBtn.getAttribute('data-variant')).toBe('primary');await click(passConfirmBtn);
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.qc.report',payload:expect.objectContaining({id:'fabric-physical',domain:'fabric',measurements:[],fabricMeasurements:[{property:'克重',actual:418.5,unit:'g/m²'}]})}),{expectedRevision:0});
});
it('shows saved fabric development facts and units in the workbench report',()=>{
 fabricDevelopmentTask();const t=store.state!.fulfillment.qcTasks[0];t.state='reported';t.reportIds=['fabric-report'];store.state!.fulfillment.qcReports.push({id:'fabric-report',taskId:t.id,result:'reject',report:'FABRIC-01',opinion:'按本次要求退回',measurements:[],fabricMeasurements:[{property:'克重',actual:98,unit:'g/m²'}],fileIds:[],reviewer:'QC甲',reviewedAt:'2026-10-13T10:00:00Z'} as any);render(t.id);const table=getByRole(host,'table',{name:'FABRIC-01 · 面料实测'});expect(table.textContent).toContain('克重');expect(table.textContent).toContain('98');expect(table.textContent).toContain('g/m²');
});
it('keeps an incomplete fabric fact out of submission and allows correction without losing the other fields',async()=>{
 fabricDevelopmentTask();render('fabric-dev-qc');await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'reject');typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'FABRIC-DRAFT');typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'幅宽不符合要求');await click(getByRole(host,'button',{name:'添加面料实测'}));typeInto(getByRole(host,'textbox',{name:'实测项目 1'}) as HTMLInputElement,'有效幅宽');typeInto(getByRole(host,'textbox',{name:'实测值 1'}) as HTMLInputElement,'144');await click(getByRole(host,'button',{name:'提交报告'}));expect(host.textContent).toContain('请完整填写面料实测 1');expect(queryByRole(document.body,'dialog',{name:'确认提交QC报告'})).toBeNull();expect(store.run).not.toHaveBeenCalled();
 typeInto(getByRole(host,'textbox',{name:'原单位 1'}) as HTMLInputElement,'cm');await click(getByRole(host,'button',{name:'提交报告'}));expect(getByRole(document.body,'dialog',{name:'确认提交QC报告'})).toBeTruthy();expect((getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement).value).toBe('FABRIC-DRAFT');expect(store.run).not.toHaveBeenCalled();
});

it.each([{domain:'fabric',category:'羊毛混纺斜纹'},{domain:'garment',category:'面料拼接夹克'}] as const)('submits the explicit $domain domain from a returned development, independent of category wording',async({domain,category})=>{
  store.state!.devs.push({id:'dev-domain',code:'DEV-DOMAIN',values:{domain,category}} as any);
  store.state!.versions.push({id:'version-domain',devId:'dev-domain',label:'R1-A',factory:'试样厂',returnedAt:'2026-10-13T08:00:00Z'} as any);
  store.run.mockResolvedValue({result:{id:'new-qc'}});
  render(); await click(getAllByRole(host,'button',{name:'从来源发起QC'})[0]);
  choose(getByRole(host,'combobox',{name:'送检来源'}) as HTMLSelectElement,'version:version-domain');
  await click(getByRole(host,'button',{name:'下一步'}));
  typeInto(getByRole(host,'textbox',{name:'工厂'}) as HTMLInputElement,'试样厂');
  typeInto(getByRole(host,'textbox',{name:'实际检查地点'}) as HTMLInputElement,'样品室');
  await click(getByRole(host,'button',{name:'下一步'}));
  await click(getByRole(host,'button',{name:'发起QC'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.qc.request',payload:expect.objectContaining({source:{kind:'version',devId:'dev-domain',versionId:'version-domain'},domain,kind:'sample'})},{expectedRevision:0});
});
it('opens the correct QC domain when arriving from an explicitly typed development version',()=>{
  store.state!.devs.push({id:'dev-domain',code:'DEV-DOMAIN',values:{domain:'fabric',category:'羊毛混纺斜纹'}} as any);
  store.state!.versions.push({id:'version-domain',devId:'dev-domain',label:'R1-A',factory:'试样厂',returnedAt:'2026-10-13T08:00:00Z'} as any);
  render(undefined,'list',{versionId:'version-domain'});
  expect(getByRole(host,'tab',{name:/面料QC/}).getAttribute('aria-selected')).toBe('true');
});
afterEach(()=>{act(()=>root.unmount());host.remove();});

it('shows the precise returned quantity in an independent quarantine inspection',async()=>{
  store.state!.orders.push({id:'o',code:'SO-F',type:'fabric'} as any);store.state!.orderLines.push({id:'l',orderId:'o',name:'布',style:'F',unit:'米',qty:20} as any);
  store.state!.fulfillment.qcTasks.push(task('held',{domain:'fabric',kind:'quarantine',quarantine:{returnId:'return',stockId:'stock',quantity:4,unit:'米',name:'布'},source:{kind:'orderLine',orderId:'o',lineId:'l'}}));
  render('held');expect(host.textContent).toContain('退料复检');expect(host.textContent).toContain('布 · 4 米');
  expect(getByRole(host,'button',{name:'认领任务'})).toBeTruthy();
  await click(getByRole(host,'button',{name:'认领任务'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.qc.claim',payload:{id:'held',domain:'fabric'}},{expectedRevision:0});expect(document.body.textContent).toContain('已认领 ');
});

it.each(['resample','abandon','confirmed','archived'] as const)('locks the %s source, retaining history without counting it as open QC work',disposition=>{
  store.state!.devs.push({id:'disposed-d',code:'DEV-OLD',values:{domain:'fabric'}} as any);
  store.state!.versions.push({id:'disposed-v',devId:'disposed-d',label:'R1-A-1',...(disposition==='confirmed'?{confirmations:[{}]}:disposition==='archived'?{archivedAt:'2026-10-29T00:00:00Z'}:{qcDecision:{kind:disposition}})} as any);
  store.state!.fulfillment.qcTasks.push(task('old',{domain:'fabric',state:'blocked',assignee:'QC甲',assigneeId:'qc-a',source:{kind:'version',devId:'disposed-d',versionId:'disposed-v'}}),task('new',{domain:'fabric'}));
  render('old');
  for(const name of ['提交 / 追加复验报告','转交','改期'])expect(queryByRole(host,'button',{name})).toBeNull();
  expect(host.textContent).toContain({resample:'本版已重新打样',abandon:'本版已放弃',confirmed:'本版已有需求方确认',archived:'本版已留档'}[disposition]);
  render(undefined,'list');expect(getByRole(host,'tab',{name:/面料QC/}).textContent).toMatch(/待处理样品1.*不合格待恢复0/);
  expect(host.textContent).toContain('OLD');expect(host.textContent).toContain('NEW');expect(host.querySelector('[data-qc-group]')?.textContent).toContain('1 条待办');
});

it('opens the professional writable fabric domain by default and preserves a manual read-only switch',async()=>{
  session.denied.add('qc:garment_chain:write');
  store.state!.fulfillment.qcTasks.push(task('f-own',{domain:'fabric'}),task('g-read'));
  render();
  expect(getByRole(host,'tab',{name:/面料QC/}).getAttribute('aria-selected')).toBe('true');
  expect(host.textContent).toContain('F-OWN');expect(host.textContent).not.toContain('G-READ');
  await click(getByRole(host,'tab',{name:/成衣QC/}));
  store.state={...store.state!,fulfillment:{...store.state!.fulfillment,qcTasks:[...store.state!.fulfillment.qcTasks]}};
  render();
  expect(getByRole(host,'tab',{name:/成衣QC/}).getAttribute('aria-selected')).toBe('true');
});
it('keeps an explicit garment task source visible read-only even for a fabric-only professional',()=>{
  session.denied.add('qc:garment_chain:write');store.state!.fulfillment.qcTasks.push(task('g-source'));
  render('g-source','list');
  expect(getByRole(host,'tab',{name:/成衣QC/}).getAttribute('aria-selected')).toBe('true');
});

it.each(['fabric','garment'] as const)('shows measurement tolerances with units appropriate to %s QC',domain=>{
  store.state!.fulfillment.qcTasks.push(task('units',{domain,state:'reported',reportIds:['report-units']}));
  store.state!.fulfillment.qcReports.push({id:'report-units',taskId:'units',result:'pass',report:'UNITS',opinion:'',measurements:[{point:domain==='fabric'?'克重（g/m²）':'袖长',standard:300,actual:306,tolerance:15}],fileIds:[],reviewer:'QC甲',reviewedAt:'2026-10-08T00:18:00Z'});
  render('units');
  const label=host.querySelector('.mist-tol')?.getAttribute('aria-label');
  expect(label).toBe(domain==='fabric'?'克重（g/m²） 公差 ±15':'袖长 公差 ±15cm');
});

it('shows separate fabric and garment entry cards with their own pending, open-branch and NOK numbers',async()=>{
  store.state!.fulfillment.qcTasks.push(
    task('g-s1'),task('g-s2',{state:'working',assignee:'QC甲',assigneeId:'qc-a'}),
    task('g-p1',{kind:'production',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p1'},state:'blocked'}),
    task('g-p2',{kind:'production',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p2'},state:'reported'}),
    task('f-s1',{domain:'fabric',state:'awaiting_business'}),
  );
  render();
  const garment=getByRole(host,'tab',{name:/成衣QC/}),fabric=getByRole(host,'tab',{name:/面料QC/});
  expect(garment.getAttribute('aria-selected')).toBe('true');
  expect(garment.textContent).toMatch(/待处理样品2/);expect(garment.textContent).toMatch(/未结生产检验1/);expect(garment.textContent).toMatch(/不合格待恢复1/);
  expect(fabric.textContent).toMatch(/待处理样品0/);expect(fabric.textContent).toMatch(/不合格待恢复1/);
  expect(host.textContent).toContain('G-S1');expect(host.textContent).not.toContain('F-S1');
  await click(fabric);
  expect(getByRole(host,'tab',{name:/面料QC/}).getAttribute('aria-selected')).toBe('true');
  expect(host.textContent).toContain('F-S1');expect(host.textContent).not.toContain('G-S1');
});

it('groups tasks by factory and inspection site with open count, earliest date and collapse',async()=>{
  store.state!.fulfillment.qcTasks.push(task('a1',{due:'2026-10-18',contact:'王主管'}),task('a2',{due:'2026-10-15'}),task('a3',{state:'reported'}),task('b1',{factory:'远东面料',location:'仓库'}));
  render();
  const groups=host.querySelectorAll('[data-qc-group]');
  expect(groups).toHaveLength(2);
  const first=groups[0] as HTMLElement;
  expect(first.textContent).toContain('华美制衣 · 一号车间');expect(first.textContent).toContain('2 条待办');expect(first.textContent).toContain('最早 10/15');expect(first.textContent).toContain('联系人 王主管');
  expect(within(first).getAllByRole('button',{name:/^\d{2}\/\d{2}|未排期/}).map(row=>row.textContent?.match(/A\d/)?.[0])).toEqual(['A2','A1','A3']);
  await click(within(first).getByRole('button',{name:/收起 华美制衣/}));
  expect(first.textContent).not.toContain('A1');
  expect(within(first).getByRole('button',{name:/展开 华美制衣/}).getAttribute('aria-expanded')).toBe('false');
});

it('shows a summary preview in the list and the complete task on its own page',()=>{
  store.state!.fulfillment.qcTasks.push(task('q1'));
  render('q1','list');
  const preview=host.querySelector('aside.mist-preview') as HTMLElement;
  expect(preview.textContent).toContain('Q1');expect(preview.querySelector('[data-qc-detail]')).toBeNull();
  act(()=>(getByRole(preview,'button',{name:'打开QC任务'}) as HTMLButtonElement).click());
  expect(go).toHaveBeenLastCalledWith('qc-workbench','q1',{detail:'full'});
  render('q1');
  expect(host.querySelector('[data-list-detail-page] [data-qc-detail="q1"]')).not.toBeNull();expect(host.querySelector('[role="row"]')).toBeNull();
  act(()=>(getByRole(host,'button',{name:/返回QC 工作台/}) as HTMLButtonElement).click());
  expect(go).toHaveBeenLastCalledWith('qc-workbench','q1',{},{keepScroll:true});
});
it('keeps QC actions visible with concrete reasons when another QC owns the task',()=>{
  store.state!.fulfillment.qcTasks.push(task('owned',{state:'working',assignee:'QC乙',assigneeId:'qc-b'}));
  render('owned');
  const detail=host.querySelector('[data-qc-detail="owned"]') as HTMLElement;
  expect((getByRole(detail,'button',{name:'认领任务'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('认领任务：已由 QC乙 认领');
  expect((getByRole(detail,'button',{name:'提交 / 追加复验报告'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('仅当前QC（QC乙）可提交');
  expect((getByRole(detail,'button',{name:'转交'}) as HTMLButtonElement).disabled).toBe(true);
  expect(detail.textContent).toContain('仅当前QC（QC乙）可转交');
  expect(detail.textContent).toContain('QC乙');expect(detail.textContent).toContain('检查中');
});
it('lets a read-only viewer inspect a task without claiming or reporting it',()=>{
  session.denied=new Set(['qc:fabric_chain:write','qc:garment_chain:write']);
  store.state!.fulfillment.qcTasks.push(task('readonly'));
  render('readonly');
  expect(host.textContent).toContain('READONLY');
  expect(queryByRole(host,'button',{name:'认领任务'})).toBeNull();
  expect(queryByRole(host,'button',{name:'提交 / 追加复验报告'})).toBeNull();expect(host.textContent).not.toContain('需要成衣QC权限');
  expect(store.run).not.toHaveBeenCalled();
});

it('keeps reinspection available to the assigned QC while hiding completed transfer and schedule actions',()=>{
  store.state!.fulfillment.qcTasks.push(task('finished',{state:'reported',assignee:'QC甲',assigneeId:'qc-a'}));
  render('finished');expect((getByRole(host,'button',{name:'提交 / 追加复验报告'}) as HTMLButtonElement).disabled).toBe(false);
  expect(queryByRole(host,'button',{name:'转交',exact:true})).toBeNull();expect(queryByRole(host,'button',{name:'改期',exact:true})).toBeNull();
  expect(host.textContent).not.toContain('已出结论，不能');expect(store.run).not.toHaveBeenCalled();
});

it.each(['pioneer','pp','shipping','development'] as const)('returns the exact %s physical sample with its source context and visible colour',async role=>{
  const source=role==='development'?{kind:'version' as const,devId:'dev',versionId:'version'}:{kind:'orderLine' as const,orderId:'o',lineId:'l',productionId:'factory'};
  store.state!.fulfillment.samples.push({id:'physical',code:'SMP-EXACT',name:'Coating',category:'面料',form:'米样',unit:'米',quantity:.5,available:.5,color:'炭灰',size:'幅宽150cm',source,...(role==='development'?{}:{role}),...(role==='shipping'?{shipmentId:'ticket'}:{}),location:'Room',fileIds:[],note:'',createdAt:'2026-10-08T08:00:00Z'});
  store.state!.fulfillment.qcTasks.push(task('exact',{source,sampleId:'physical',domain:'fabric'}));render('exact');
  expect(host.textContent).toContain('炭灰');
  await click(getByRole(host,'button',{name:role==='shipping'?'返回本票船样':'返回实物样品'}));
  expect(go).toHaveBeenLastCalledWith('samples','physical',role==='shipping'?{section:'shipment:ticket',productionId:'factory'}:role==='development'?{}:{productionId:'factory'});
  expect(store.run).not.toHaveBeenCalled();
});

it('lets the current QC transfer to a named member and reschedule with reasons',async()=>{
  store.state!.members=[{userId:'qc-b',name:'QC乙'} as any];
  store.state!.fulfillment.qcTasks.push(task('mine',{state:'working',assignee:'QC甲',assigneeId:'qc-a'}));
  render('mine');
  const detail=host.querySelector('[data-qc-detail="mine"]') as HTMLElement;
  await click(getByRole(detail,'button',{name:'转交'}));
  let dialog=getByRole(document.body,'dialog');
  choose(getByRole(dialog,'combobox',{name:/接收QC/}) as HTMLSelectElement,'qc-b');
  typeInto(getByRole(dialog,'textbox',{name:/转交原因/}) as HTMLTextAreaElement,'出差');
  await click(getByRole(dialog,'button',{name:'转交'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.qc.transfer',payload:{id:'mine',domain:'garment',assigneeId:'qc-b',reason:'出差'}},{expectedRevision:0});
  await click(getByRole(host.querySelector('[data-qc-detail="mine"]') as HTMLElement,'button',{name:'改期'}));
  dialog=getByRole(document.body,'dialog');
  typeInto(getByRole(dialog,'textbox',{name:/改期原因/}) as HTMLTextAreaElement,'工厂延期');
  await click(getByRole(dialog,'button',{name:'改期'}));
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'fulfillment.qc.reschedule',payload:expect.objectContaining({id:'mine',reason:'工厂延期'})}),{expectedRevision:0});
});

it('tells QC the production size plan is missing and blocks the report instead of failing on submit',async()=>{
  store.state!.productions.push({id:'p2',code:'PB-2',orderId:'o',lineId:'l',order:'SO1',name:'大衣',factory:'江南成衣',qty:800,due:'2026-12-01',pct:40,img:'coat',col:'qc'} as any);
  store.state!.fulfillment.productionFacts.push({productionId:'p2',sizes:[],revision:1} as any);
  store.state!.fulfillment.qcTasks.push(task('nosize',{kind:'production',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p2'},state:'working',assignee:'QC甲',assigneeId:'qc-a'}));
  render('nosize');
  await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
  expect(host.textContent).toContain('生产尺码未登记');
  expect((getByRole(host,'button',{name:'提交报告'}) as HTMLButtonElement).disabled).toBe(true);
  await click(getByRole(host,'button',{name:'查看生产单'}));expect(go).toHaveBeenLastCalledWith('production-board','p2');
});

it('validates garment size checks and confirms the consequence before appending a report',async()=>{
  store.state!.productions.push({id:'p1',code:'PB-1',orderId:'o',lineId:'l',order:'SO1',name:'衬衫',factory:'华美制衣',qty:20,due:'2026-11-01',pct:50,img:'coat',col:'qc'} as any);
  store.state!.fulfillment.productionFacts.push({productionId:'p1',sizes:[{size:'M',quantity:10},{size:'L',quantity:10}],revision:1} as any);
  store.state!.fulfillment.qcTasks.push(task('prod',{kind:'production',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p1'},state:'working',assignee:'QC甲',assigneeId:'qc-a'}));
  render('prod');
  await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
  choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'pass');
  typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'R-9');
  typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'M码袖长偏长');
  typeInto(getByRole(host,'textbox',{name:'实际检查地点'}) as HTMLInputElement,'上海仓 A-01');
  await click(getByRole(host,'button',{name:'提交报告'}));
  expect(host.textContent).toContain('请至少记录一个本次实际检查尺码');
  choose(getByRole(host,'combobox',{name:'尺码 M · 本次结论'}) as HTMLSelectElement,'reject');
  typeInto(getByRole(host,'spinbutton',{name:'尺码 M · 实际检查件数'}) as HTMLInputElement,'3');
  typeInto(getByRole(host,'textbox',{name:'尺码 M · 检查依据'}) as HTMLInputElement,'袖长实测');
  await click(getByRole(host,'button',{name:'提交报告'}));
  expect(host.textContent).toContain('存在尺码不通过时，总结论必须选择不通过');
  choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'reject');
  await click(getByRole(host,'button',{name:'提交报告'}));
  const dialog=getByRole(document.body,'dialog');
  expect(dialog.textContent).toContain('不通过将阻断生产，需复验。');expect(dialog.textContent).toContain('提交后报告不可改写');
  expect(store.run).not.toHaveBeenCalled();
  await click(getByRole(dialog,'button',{name:'确认提交'}));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.qc.report',payload:expect.objectContaining({id:'prod',result:'reject',report:'R-9',location:'上海仓 A-01',sizeChecks:[{size:'M',inspected:3,result:'reject',evidence:'袖长实测'}]})}),{expectedRevision:0});
});

it('keeps business resume available to business users and absent for QC-only accounts',async()=>{
  store.state!.fulfillment.qcTasks.push(task('resume',{kind:'production',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p1'},state:'awaiting_business',assignee:'QC甲',assigneeId:'qc-a'}));
  render('resume');
  await click(getByRole(host,'button',{name:'确认继续生产'}));
  const dialog=getByRole(document.body,'dialog');
  expect(host.querySelector('[data-list-detail-page]')).not.toBeNull();
  typeInto(getByRole(dialog,'textbox',{name:'业务处理与恢复依据'}) as HTMLTextAreaElement,'整改已复核');
  await click(getByRole(dialog,'button',{name:'确认继续生产'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.qc.continue',payload:{id:'resume',note:'整改已复核'}},{expectedRevision:0});
  session.denied=new Set(['orders:write','products:write']);
  render('resume');
  expect(queryByRole(host,'button',{name:'确认继续生产'})).toBeNull();
  expect(host.textContent).not.toContain('由业务员确认恢复');
  render('resume','list');
  expect(queryByRole(host,'button',{name:'从来源发起QC'})).toBeNull();expect(host.textContent).not.toContain('送检由业务员在准确来源发起');
  expect(queryByRole(document.body,'dialog')).toBeNull();
});

it('shows frozen pioneer conditions when the inspector opens a production report',async()=>{
 const sampleChecks=[{sampleId:'stone',sampleCode:'SMP-STONE',color:'Stone',form:'米样',reportId:'sample-report',reportNumber:'PP-STONE',result:'conditional' as const,opinion:'卷边须在首批大货复核'}];
 store.state!.fulfillment.productionFacts.push({productionId:'p',sizes:[],revision:1,release:{at:'2026-10-08',actor:'业务员',note:'已核对',sampleChecks}});
 store.state!.fulfillment.qcTasks.push(task('production-check',{domain:'fabric',kind:'production',state:'working',assigneeId:'qc-a',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p'}}));
 render('production-check');
 await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 expect(host.textContent).toContain('样品关注项');expect(host.textContent).toContain('SMP-STONE');expect(host.textContent).not.toContain('卷边须在首批大货复核');await click(getByRole(host,'button',{name:'查看关注项'}));expect(host.textContent).toContain('卷边须在首批大货复核');expect(host.querySelector('.mist-banner p p, .mist-banner p div')).toBeNull();
});

it.each(['fabric','garment'] as const)('shows size-check tables only for garment production reports: %s',domain=>{
  store.state!.fulfillment.qcTasks.push(task('size-domain',{domain,kind:'production',state:'reported',reportIds:['report-size-domain']}));
  store.state!.fulfillment.qcReports.push({id:'report-size-domain',taskId:'size-domain',result:'pass',report:'SIZE-DOMAIN',location:'Shanghai warehouse',opinion:'Checked',measurements:[],fileIds:[],reviewer:'QC',reviewedAt:'2026-10-08T00:18:00Z'});
  render('size-domain');
  expect(queryByRole(host,'table',{name:'SIZE-DOMAIN · 生产尺码检查'})!==null).toBe(domain==='garment');
  expect(host.textContent).toContain('Shanghai warehouse');
});


it('checks only the actual shipping-set sizes and requires all actual pieces before a pass report',async()=>{
 store.state!.fulfillment.samples.push({id:'ship-set',code:'SMP-SET',name:'Jacket',category:'成衣',form:'船样',unit:'件',quantity:3,available:3,size:'S 1 / M 2',sizeQuantities:[{size:'S',quantity:1},{size:'M',quantity:2}],color:'Blue',location:'Sample room',role:'shipping',shipmentId:'ship',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p'},fileIds:[],note:'',createdAt:'2026-10-08T00:18:00Z'});
 store.state!.fulfillment.productionFacts.push({productionId:'p',sizes:[{size:'S',quantity:120},{size:'M',quantity:300},{size:'L',quantity:180}],revision:1});store.state!.fulfillment.qcTasks.push(task('ship-qc',{sampleId:'ship-set',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'p'},state:'working',assigneeId:'qc-a',assignee:'QC甲'}));render('ship-qc');await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 expect(getByRole(host,'combobox',{name:'尺码 S · 本次结论'})).toBeTruthy();expect(getByRole(host,'combobox',{name:'尺码 M · 本次结论'})).toBeTruthy();expect(queryByRole(host,'combobox',{name:'尺码 L · 本次结论'})).toBeNull();
 choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'pass');typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'QC-SHIP');typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'Actual submitted set checked');choose(getByRole(host,'combobox',{name:'尺码 S · 本次结论'}) as HTMLSelectElement,'pass');typeInto(getByRole(host,'spinbutton',{name:'尺码 S · 实际检查件数'}) as HTMLInputElement,'1');typeInto(getByRole(host,'textbox',{name:'尺码 S · 检查依据'}) as HTMLInputElement,'Checked');await click(getByRole(host,'button',{name:'提交报告'}));expect(host.textContent).toContain('请完成本组船样全部尺码与件数的QC');expect(store.run).not.toHaveBeenCalled();
});

it('keeps the permanent report notice without claiming a passed report automatically unlocks the source',async()=>{
 store.state!.fulfillment.qcTasks.push(task('passed',{state:'working',assignee:'QC甲',assigneeId:'qc-a'}));render('passed');await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'pass');typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'R-PASS');typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'已核对本件样品');await click(getByRole(host,'button',{name:'提交报告'}));
 const dialog=getByRole(document.body,'dialog');expect(dialog.textContent).toContain('提交后报告不可改写');expect(dialog.textContent).not.toContain('解锁');expect(store.run).not.toHaveBeenCalled();
});

it('keeps confirmation and continuation evidence in expandable records',async()=>{
 store.state!.fulfillment.qcTasks.push(task('evidence',{state:'reported',businessConfirmation:{result:'approved',actor:'业务员',at:'2026-10-08',note:'燕麦布样批准依据'},businessContinued:{reportId:'r',actor:'业务员',at:'2026-10-08',note:'本批继续依据'}}));render('evidence');expect(host.textContent).not.toContain('燕麦布样批准依据');expect(host.textContent).not.toContain('本批继续依据');await click(getByRole(host,'button',{name:'需求方确认'}));expect(host.textContent).toContain('燕麦布样批准依据');await click(getByRole(host,'button',{name:'业务继续记录'}));expect(host.textContent).toContain('本批继续依据');
});

it('lets the order owner choose a rework and requires the customer file for a concession',async()=>{
  store.state!.orders.push({id:'o',code:'SO-G',type:'garment',ownerId:'sales'} as any);store.state!.orderLines.push({id:'l',orderId:'o',name:'风衣',style:'TR-1',unit:'件',qty:10} as any);
  store.state!.productions.push({id:'prod',code:'FUL-1',orderId:'o',lineId:'l',order:'SO-G',name:'风衣',factory:'华美制衣',qty:10,due:'2026-10-30',pct:100,img:'coat',col:'qc'} as any);
  store.state!.fulfillment.qcReports.push({id:'r1',taskId:'nok',result:'reject',report:'PQC-1',opinion:'门襟跳针',measurements:[],fileIds:[],reviewer:'QC甲',reviewedAt:'2026-10-13T09:00:00Z'} as any);
  store.state!.fulfillment.qcTasks.push(task('nok',{kind:'production',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'prod'},state:'blocked',reportIds:['r1'],assignee:'QC甲',assigneeId:'qc-a'}));
  render('nok');expect(queryByRole(host,'button',{name:'选择处置方式'})).toBeNull();
  session.id='sales';render('nok');
  await click(getByRole(host,'button',{name:'选择处置方式'}));
  const dialog=getByRole(document.body,'dialog',{name:'不合格处置'});
  typeInto(within(dialog).getByRole('textbox',{name:'处置说明'}) as HTMLTextAreaElement,'全检返修');
  await click(within(dialog).getByRole('button',{name:'保存'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.qc.dispose',payload:expect.objectContaining({id:'nok',kind:'rework',factory:'华美制衣',note:'全检返修'})},{expectedRevision:0});
  store.run.mockClear();await click(getByRole(host,'button',{name:'选择处置方式'}));
  const again=getByRole(document.body,'dialog',{name:'不合格处置'});
  await click(within(again).getByRole('radio',{name:/让步接收/}));
  typeInto(within(again).getByRole('textbox',{name:'处置说明'}) as HTMLTextAreaElement,'色差');typeInto(within(again).getByRole('textbox',{name:'让步范围'}) as HTMLInputElement,'M 码 4 件');typeInto(within(again).getByRole('textbox',{name:'客户书面同意依据'}) as HTMLInputElement,'买手邮件');
  await click(within(again).getByRole('button',{name:'提交审批'}));
  expect(store.run).not.toHaveBeenCalled();expect(again.textContent).toContain('附文件');
});

it.each(['pending','approved'] as const)('keeps financial deductions separate from a %s concession in the current report',async status=>{
 session.id='sales';store.state!.orders.push({id:'o',code:'SO-G',type:'garment',ownerId:'sales'} as any);store.state!.orderLines.push({id:'l',orderId:'o',name:'大衣',style:'CC-014',unit:'件',qty:80} as any);
 store.state!.productions.push({id:'prod',orderId:'o',lineId:'l',sourcePurchaseId:'po',factory:'江南成衣',qty:80} as any);store.state!.fulfillment.purchases.push({id:'po',code:'PO-9',currency:'CNY',state:'approved',orderId:'o',lineId:'l'} as any);
 store.state!.fulfillment.qcReports.push({id:'r1',taskId:'nok',result:'reject',report:'QC-B02',measurements:[],fileIds:[],reviewer:'QC甲',reviewedAt:'2026-11-14T01:00:00Z'} as any);
 store.state!.fulfillment.qcTasks.push(task('nok',{kind:'production',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'prod'},state:status==='approved'?'reported':'blocked',reportIds:['r1'],dispositions:[{id:'concession',kind:'concession',reportId:'r1',status,scope:'L码6件',customerEvidence:'客户文件',note:'范围接受',fileIds:[],requesterId:'sales',requester:'业务员',at:'2026-11-14'},{id:'deduction',kind:'chargeback',reportId:'r1',status:'open',amount:120,currency:'CNY',purchaseId:'po',purchaseCode:'PO-9',note:'费用折让',fileIds:[],requesterId:'sales',requester:'业务员',at:'2026-11-14'}]}));
 render('nok');expect(queryByRole(host,'button',{name:'选择处置方式'})).toBeNull();await click(getByRole(host,'button',{name:'登记工厂扣款'}));
 const dialog=getByRole(document.body,'dialog',{name:'不合格处置'});expect(within(dialog).queryByRole('radio',{name:/让步接收/})).toBeNull();expect(within(dialog).queryByRole('radio',{name:/返工/})).toBeNull();
 typeInto(within(dialog).getByRole('spinbutton',{name:'扣款金额'}) as HTMLInputElement,'12.5');typeInto(within(dialog).getByRole('textbox',{name:'处置说明'}) as HTMLTextAreaElement,'另一笔独立质量费用');await click(within(dialog).getByRole('button',{name:'保存'}));
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.qc.dispose',payload:expect.objectContaining({id:'nok',kind:'chargeback',amount:12.5})},{expectedRevision:0});
});

it('computes the AQL decision in the production report and lets the warehouse release an inspected incoming lot',async()=>{
  store.state!.orders.push({id:'o',code:'SO-G',type:'garment',ownerId:'sales'} as any);store.state!.orderLines.push({id:'l',orderId:'o',name:'风衣',style:'TR-1',unit:'件',qty:1200} as any);
  store.state!.productions.push({id:'prod',code:'FUL-1',orderId:'o',lineId:'l',order:'SO-G',name:'风衣',factory:'华美制衣',qty:1200,due:'2026-10-30',pct:50,img:'coat',col:'sew'} as any);
  store.state!.fulfillment.qcTasks.push(task('prod-qc',{kind:'production',source:{kind:'orderLine',orderId:'o',lineId:'l',productionId:'prod'},state:'working',assignee:'QC甲',assigneeId:'qc-a'}));
  render('prod-qc');await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
  expect(host.textContent).toContain('AQL 抽样');
  typeInto(getByRole(host,'spinbutton',{name:'实际抽检件数'}) as HTMLInputElement,'80');typeInto(getByRole(host,'spinbutton',{name:'严重缺陷'}) as HTMLInputElement,'6');
  expect(host.textContent).toContain('80 件（字码 J）');expect(host.textContent).toContain('5 / 6');expect(host.textContent).toContain('抽样拒收');
  act(()=>root.unmount());root=createRoot(host);
  store.state!.fulfillment.qcReports.push({id:'ir',taskId:'iqc',result:'pass',report:'IQC-1',opinion:'合格',measurements:[],fileIds:[],reviewer:'QC甲',reviewedAt:'2026-10-13T09:00:00Z'} as any);
  store.state!.fulfillment.qcTasks.push(task('iqc',{kind:'incoming',incoming:{receiptId:'rc',stockId:'st',quantity:100,unit:'米',name:'坯布'},state:'reported',reportIds:['ir']}));
  render('iqc');expect(host.textContent).toContain('待检锁定');
  await click(getByRole(host,'button',{name:'放行入库'}));
  const dialog=getByRole(document.body,'dialog',{name:'放行入库'});typeInto(within(dialog).getByRole('textbox',{name:'放行依据'}) as HTMLTextAreaElement,'IQC-1 合格');
  await click(within(dialog).getByRole('button',{name:'放行'}));
  expect(store.run).toHaveBeenCalledWith({type:'fulfillment.qc.incoming.close',payload:{id:'iqc',evidence:'IQC-1 合格'}},{expectedRevision:0});
});

it.each([['套',83],['个',16]] as const)('keeps the incoming %s unit in sampling inputs, submission and saved reports',async(unit,quantity)=>{
 store.state!.orders.push({id:'o',code:'SO-G',type:'garment',ownerId:'sales'} as any);store.state!.orderLines.push({id:'l',orderId:'o',name:'大衣',style:'CC-014',unit:'件',qty:80} as any);
 const incoming=task('iqc-unit',{kind:'incoming',incoming:{receiptId:'rc',stockId:'st',quantity,unit,name:'配套物料'},state:'working',assignee:'QC甲',assigneeId:'qc-a'});store.state!.fulfillment.qcTasks.push(incoming);
 render(incoming.id);await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 expect((getByRole(host,'spinbutton',{name:`批量（${unit}）`}) as HTMLInputElement).value).toBe(String(quantity));
 expect(queryByRole(host,'spinbutton',{name:'实际抽检件数'})).toBeNull();typeInto(getByRole(host,'spinbutton',{name:`实际抽检数量（${unit}）`}) as HTMLInputElement,String(quantity));
 choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'pass');typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'IQC-UNIT');typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'按本批原单位逐项核对');
 await click(getByRole(host,'button',{name:'提交报告'}));await click(getByRole(getByRole(document.body,'dialog',{name:'确认提交QC报告'}),'button',{name:'确认提交'}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.qc.report',payload:expect.objectContaining({aql:expect.objectContaining({lotSize:quantity,inspected:quantity})})}),{expectedRevision:0});
 act(()=>root.unmount());root=createRoot(host);incoming.state='reported';incoming.reportIds=['unit-report'];
 store.state!.fulfillment.qcReports.push({id:'unit-report',taskId:incoming.id,result:'pass',report:'IQC-UNIT',opinion:'按本批原单位逐项核对',measurements:[],fileIds:[],reviewer:'QC甲',reviewedAt:'2026-11-14T01:00:00Z',aql:{lotSize:quantity,inspected:quantity,critical:0,major:0,minor:0,outcome:{sampleSize:13,major:{accept:0,reject:1},minor:{accept:1,reject:2},result:'pass'}}} as any);
 render(incoming.id);const report=host.querySelector('[data-qc-report="unit-report"]')!;
 expect(report.textContent).toContain(`批量 ${quantity} ${unit} · 抽检 ${quantity} ${unit}（应抽 13 ${unit}）`);expect(report.textContent).not.toContain(`抽检 ${quantity} 件`);
});

it.each([0,16])('does not offer another IQC report after the lot was disposed with %s rejected',rejectedQuantity=>{
 store.state!.fulfillment.qcTasks.push(task('closed-iqc',{kind:'incoming',incoming:{receiptId:'rc',stockId:'st',quantity:16,unit:'个',name:'外箱',releasedAt:'2026-11-14T01:00:00Z',rejectedQuantity},state:rejectedQuantity?'blocked':'reported',assignee:'QC甲',assigneeId:'qc-a'}));
 render('closed-iqc');expect((getByRole(host,'button',{name:'提交 / 追加复验报告'}) as HTMLButtonElement).disabled).toBe(true);expect(host.textContent).toContain('本批已处置');
});

it('defaults a production inspection to the supplier site and opens the new task',async()=>{
  const st=store.state! as any;st.market.suppliers.push({id:'sup-site',name:'嘉禾制衣',address:'嘉兴秀洲工业园 18 号'});
  st.fulfillment.purchases.push({id:'po-site',supplierId:'sup-site'});
  st.productions.push({id:'prod-site',code:'FUL-1',orderId:'o',lineId:'l',factory:'嘉禾制衣',sourcePurchaseId:'po-site',qty:10,col:'cut'});
  store.run.mockResolvedValue({result:{id:'new-qc'}});
  render(undefined,'list',{productionId:'prod-site'});await click(getAllByRole(host,'button',{name:'从来源发起QC'})[0]);
  await click(getByRole(host,'button',{name:'下一步'}));
  expect((getByRole(host,'textbox',{name:'实际检查地点'}) as HTMLInputElement).value).toBe('嘉兴秀洲工业园 18 号');
});

function decisionFixture(continued=false){
 store.state!.orders.push({id:'o',code:'SO-DECISION',type:'garment',customerId:'c',customer:'Cedar',governance:{contract:{kind:'external'}}} as any);
 const t=task('decision',{state:'reported',reportIds:['r1'],...(continued?{businessConfirmation:{result:'approved' as const,note:'客户认可R1',actor:'业务',at:'2026-10-13T10:00:00Z'}}:{})});
 store.state!.fulfillment.qcTasks.push(t);store.state!.fulfillment.qcReports.push({id:'r1',taskId:t.id,report:'R1',result:'pass',measurements:[],fileIds:[],reviewer:'QC甲',reviewedAt:'2026-10-13T10:00:00Z'} as any);return t;
}
it.each(['confirm','continue'] as const)('keeps the old %s draft but refuses it when a new QC report arrives',async action=>{
 const t=decisionFixture(action==='continue');render(t.id);await click(getByRole(host,'button',{name:action==='confirm'?'记录客户确认':'业务确认继续'}));const d=getByRole(document.body,'dialog');
 if(action==='confirm')choose(getByRole(d,'combobox',{name:'客户决定'}) as HTMLSelectElement,'approved');
 const label=action==='confirm'?'客户确认依据':'业务处理与恢复依据';typeInto(getByRole(d,'textbox',{name:label}) as HTMLTextAreaElement,'仅针对R1的原始依据');
 store.state=structuredClone(store.state!);const current=store.state!.fulfillment.qcTasks.find(x=>x.id===t.id)!;current.reportIds.push('r2');delete current.businessConfirmation;store.state!.fulfillment.qcReports.push({id:'r2',taskId:t.id,report:'R2',result:'pass',measurements:[],fileIds:[],reviewer:'QC甲',reviewedAt:'2026-10-13T11:00:00Z'} as any);store.workspace.revision=1;render(t.id);
 await click(getByRole(d,'button',{name:action==='confirm'?'记录确认':'确认继续'}));expect(store.run).not.toHaveBeenCalled();expect(d.textContent).toContain('QC资料已更新');expect((getByRole(d,'textbox',{name:label}) as HTMLTextAreaElement).value).toBe('仅针对R1的原始依据');
});
it.each(['confirm','continue'] as const)('allows %s after an unrelated synchronization and binds the current checked revision',async action=>{
 const t=decisionFixture(action==='continue');render(t.id);await click(getByRole(host,'button',{name:action==='confirm'?'记录客户确认':'业务确认继续'}));const d=getByRole(document.body,'dialog');
 if(action==='confirm')choose(getByRole(d,'combobox',{name:'客户决定'}) as HTMLSelectElement,'approved');
 typeInto(getByRole(d,'textbox',{name:action==='confirm'?'客户确认依据':'业务处理与恢复依据'}) as HTMLTextAreaElement,'核对R1后的有效依据');store.state=structuredClone(store.state!);store.state!.files.push({id:'unrelated',name:'other.txt'} as any);store.workspace.revision=7;render(t.id);
 await click(getByRole(d,'button',{name:action==='confirm'?'记录确认':'确认继续'}));expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.qc.'+action,payload:expect.objectContaining({id:t.id,note:'核对R1后的有效依据'})}),{expectedRevision:7});
});
it.each([false,true])('keeps unread QC data separate from an empty workload while loading %s',loading=>{
 store.state=null;store.loading=loading;render();expect(host.textContent).toContain(loading?'正在读取QC资料':'QC资料未读取');
 for(const name of['新建巡检','从来源发起QC'])expect((getByRole(host,'button',{name,exact:true})as HTMLButtonElement).disabled).toBe(true);
 expect(queryByRole(host,'tablist',{name:'QC 专业板块'})).toBeNull();expect(host.querySelector('.mist-pipeline')).toBeNull();expect(store.run).not.toHaveBeenCalled();
});
it('restores the requested QC task after the initial read recovers',()=>{
 const ready=store.state!;ready.fulfillment.qcTasks.push(task('recover-qc',{code:'QC-RECOVER',state:'reported'}));store.state=null;render('recover-qc');expect(host.textContent).toContain('QC资料未读取');store.state=ready;render('recover-qc');expect(host.textContent).toContain('QC-RECOVER');expect(host.textContent).not.toContain('QC资料未读取');expect(store.run).not.toHaveBeenCalled();
});
it('keeps a genuine empty QC workspace actionable after reading succeeds',()=>{
 render();expect((getByRole(host,'button',{name:'新建巡检',exact:true})as HTMLButtonElement).disabled).toBe(false);for(const button of getAllByRole(host,'button',{name:'从来源发起QC',exact:true}))expect((button as HTMLButtonElement).disabled).toBe(false);expect(getByRole(host,'tablist',{name:'QC 专业板块'})).toBeTruthy();
});
it('keeps the patrol editor above the QC detail when the viewport narrows',async()=>{
 const previous=window.matchMedia,listeners=new Set<()=>void>(),media={matches:false,addEventListener:(_type:string,fn:()=>void)=>listeners.add(fn),removeEventListener:(_type:string,fn:()=>void)=>listeners.delete(fn)};Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:()=>media});
 try{store.state!.fulfillment.qcTasks.push(task('layer',{code:'QC-LAYER'}));render('layer','list');await click(getByRole(host,'button',{name:'新建巡检',exact:true}));act(()=>{media.matches=true;listeners.forEach(fn=>fn());});expect(getAllByRole(document.body,'dialog')).toHaveLength(1);expect(getByRole(document.body,'dialog',{name:'新建巡检'})).toBeTruthy();expect(store.run).not.toHaveBeenCalled();}finally{Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:previous});}
});
async function oldScheduleDraft(){
 store.workspace={id:'space',revision:7};store.state!.fulfillment.qcTasks.push(task('schedule-race',{state:'working',assignee:'QC甲',assigneeId:'qc-a',due:'2099-12-20'}));render('schedule-race');await click(getByRole(host,'button',{name:'改期',exact:true}));const d=getByRole(document.body,'dialog',{name:'改期 SCHEDULE-RACE',exact:true});typeInto(getByLabelText(d,'新检查日',{exact:true})as HTMLInputElement,'2099-12-18');typeInto(getByRole(d,'textbox',{name:'改期原因',exact:true})as HTMLTextAreaElement,'按现场安排提前检查，原记录保留。');return d;
}
it('refuses an older QC reschedule after its planned day changed without losing the draft',async()=>{
 const d=await oldScheduleDraft();store.state=structuredClone(store.state);store.state!.fulfillment.qcTasks.find(t=>t.id==='schedule-race')!.due='2099-12-19';store.workspace={id:'space',revision:8};render('schedule-race');await click(getByRole(d,'button',{name:'改期',exact:true}));expect(store.run).not.toHaveBeenCalled();expect(d.textContent).toContain('QC任务已更新，请重新打开后核对');expect((getByRole(d,'textbox',{name:'改期原因',exact:true})as HTMLTextAreaElement).value).toContain('原记录保留');
});
it('allows a QC reschedule after unrelated synchronization using the checked version',async()=>{
 const d=await oldScheduleDraft();store.state=structuredClone(store.state);store.workspace={id:'space',revision:8};render('schedule-race');await click(getByRole(d,'button',{name:'改期',exact:true}));expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.qc.reschedule',payload:expect.objectContaining({due:'2099-12-18'})}),{expectedRevision:8});
});
it('shows superseded business evidence under its original report without using it as the current approval',async()=>{
 const at='2026-11-18T04:00:00Z';store.state!.fulfillment.qcTasks.push(task('archived-business',{state:'reported',reportIds:['old-report','new-report'],businessHistory:[{id:'archive',reportId:'old-report',qualityRevision:1,reason:'new_report',archivedBy:'Inspector',archivedById:'qc-a',archivedAt:at,confirmation:{result:'approved',reportId:'old-report',actor:'Original business',actorId:'biz',at,note:'Original customer basis'},continued:{reportId:'old-report',actor:'Original business',actorId:'biz',at,note:'Original continuation basis'}}]}));for(const[id,report]of[['old-report','QC-OLD'],['new-report','QC-NEW']])store.state!.fulfillment.qcReports.push({id,taskId:'archived-business',report,result:'pass',reviewer:'Inspector',reviewedAt:at,opinion:'Checked',measurements:[],fileIds:[],scopeRevision:1});render('archived-business');expect(queryByRole(host,'button',{name:'业务确认继续',exact:true})).toBeNull();await click(getByRole(host,'button',{name:'业务接续历史',exact:true}));const history=host.querySelector('[data-qc-business-history="archive"]')!;expect(history.textContent).toContain('QC-OLD');expect(history.textContent).toContain('Original customer basis');expect(history.textContent).toContain('Original continuation basis');expect(history.textContent).toContain('Original business');expect(history.textContent).toContain('新增报告');expect(store.run).not.toHaveBeenCalled();
});
it('shows cancel action on unreported pending/working QC tasks and dispatches fulfillment.qc.cancel',async()=>{
 const t=task('cancelable',{code:'QC-CANCEL',state:'pending',source:{kind:'orderLine',orderId:'ord-1',lineId:'line-1'}});
 store.state!.fulfillment.qcTasks.push(t);
 render(t.id);
 await click(getByRole(host,'button',{name:'取消 QC 任务',exact:true}));
 const d=getByRole(document.body,'dialog',{name:'取消 QC 任务 · QC-CANCEL'});
 typeInto(getByRole(d,'textbox',{name:'取消原因'}) as HTMLInputElement,'样品登记错误需删除');
 await click(getByRole(d,'button',{name:'确认取消'}));
 expect(store.run).toHaveBeenCalledWith({type:'fulfillment.qc.cancel',payload:{id:'cancelable',reason:'样品登记错误需删除',sourceKind:'orderLine'}},{expectedRevision:0});
});
it('renders layered object title and concise order/PO source codes without duplicating FUL-PO prefixes',async()=>{
 const s=store.state!;
 s.orders.push({id:'ord-fab',code:'SO-F-2026-0001',type:'fabric'} as any);
 s.orderLines.push({id:'line-fab',orderId:'ord-fab',name:'RD7302/PBLK',style:'144750',qty:100,unit:'米',price:20,img:'swatch',made:0,qc:0} as any);
 s.fulfillment.purchases.push({id:'po-6',code:'PO-2026-00006-01'} as any);
 s.productions.push({id:'prod-6',orderId:'ord-fab',lineId:'line-fab',order:'SO-F-2026-0001',code:'FUL-PO-2026-00006-01',sourcePurchaseId:'po-6',name:'RD7302/PBLK',factory:'华鹿',qty:100,due:'2026-12-07',pct:100,img:'swatch',col:'done'} as any);
 s.fulfillment.qcTasks.push(task('qc-layer',{code:'QC-2026-00004',domain:'fabric',kind:'production',factory:'华鹿',location:'1',state:'reported',reportIds:['r-1'],source:{kind:'orderLine',orderId:'ord-fab',lineId:'line-fab',productionId:'prod-6'}}));
 render('qc-layer','list');
 await click(getByRole(host,'tab',{name:/^面料QC/}));
 await click(getByRole(host,'tab',{name:/^生产检验/}));
 const list=host.querySelector('[data-qc-groups]')!;
 expect(list.textContent).toContain('QC-2026-00004 · 144750 · RD7302/PBLK');
 expect(list.textContent).toContain('SO-F-2026-0001 · PO-2026-00006-01');
 expect(list.textContent).not.toContain('FUL-PO-2026-00006-01');
 expect(list.textContent).not.toContain('#1');
});

it('QcReportEditor: allows clean exit and reverted draft without prompting, while blocking dirty edits across back, cancel, in-app navigation and beforeunload',async()=>{
 store.state!.orders.push({id:'ord-g',code:'SO-G-1',type:'garment'} as any);
 store.state!.orderLines.push({id:'line-g',orderId:'ord-g',name:'T恤',style:'ST-1',qty:500,unit:'件',price:10} as any);
 store.state!.productions.push({id:'prod-g',orderId:'ord-g',lineId:'line-g',code:'PR-1',factory:'华美制衣',qty:500} as any);
 store.state!.fulfillment.productionFacts.push({productionId:'prod-g',sizes:[{size:'M',quantity:200},{size:'L',quantity:300}]} as any);
 store.state!.fulfillment.qcTasks.push(
  task('qc-g-guard',{code:'QC-G-1',domain:'garment',kind:'production',state:'working',assignee:'QC甲',assigneeId:'qc-a',source:{kind:'orderLine',orderId:'ord-g',lineId:'line-g',productionId:'prod-g'}}),
  task('qc-f-guard',{code:'QC-F-1',domain:'fabric',kind:'production',state:'working',assignee:'QC甲',assigneeId:'qc-a',source:{kind:'orderLine',orderId:'ord-f',lineId:'line-f',productionId:'prod-f'}}),
 );
 store.state!.orders.push({id:'ord-f',code:'SO-F-1',type:'fabric'} as any);
 store.state!.orderLines.push({id:'line-f',orderId:'ord-f',name:'棉斜纹',style:'FB-1',qty:100,unit:'米',price:20} as any);
 store.state!.productions.push({id:'prod-f',orderId:'ord-f',lineId:'line-f',code:'PR-F',factory:'华鹿',qty:100} as any);

 let navAttempt:((fn:()=>void)=>void)|undefined;
 function Guarded({id}:{id:string}){
  const nav=usePageNavigationController();
  navAttempt=nav.attempt;
  return <MistRoot><ToastProvider><PageNavigationGuardContext.Provider value={nav.register}><Nav.Provider value={{route:{view:'qc-workbench',id,detail:'full'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><QcWorkbenchPage/></Nav.Provider></PageNavigationGuardContext.Provider></ToastProvider></MistRoot>;
 }
 act(()=>root.render(<Guarded id="qc-g-guard"/>));
 await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));

 // Clean state: beforeunload, in-app navigation and back link do not prompt
 const cleanUnload=new Event('beforeunload',{cancelable:true});
 window.dispatchEvent(cleanUnload);
 expect(cleanUnload.defaultPrevented).toBe(false);
 const cleanNav=vi.fn();
 await act(async()=>navAttempt!(cleanNav));
 expect(cleanNav).toHaveBeenCalledTimes(1);
 await click(getByRole(host,'button',{name:/返回QC工作台/}));
 expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
 expect(host.textContent).toContain('提交 / 追加复验报告');

 // Reopen, edit and revert back to initial values -> clean again, no false prompt
 await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'TMP-01');
 await click(getByRole(host,'button',{name:'增加测量点'}));
 typeInto(getByRole(host,'textbox',{name:'测量点 1'}) as HTMLInputElement,'胸围');
 const dirtyUnload=new Event('beforeunload',{cancelable:true});
 window.dispatchEvent(dirtyUnload);
 expect(dirtyUnload.defaultPrevented).toBe(true);
 typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'');
 await click(getByRole(host,'button',{name:'移除本点'}));
 const revertedUnload=new Event('beforeunload',{cancelable:true});
 window.dispatchEvent(revertedUnload);
 expect(revertedUnload.defaultPrevented).toBe(false);
 await click(getByRole(host,'button',{name:'取消',exact:true}));
 expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();

 // Fabric 4-point roll edit triggers guard on back, in-app nav, cancel and beforeunload
 act(()=>root.render(<Guarded id="qc-f-guard"/>));
 await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 typeInto(getByRole(host,'textbox',{name:'卷号 1'}) as HTMLInputElement,'ROLL-01');
 const fabricUnload=new Event('beforeunload',{cancelable:true});
 window.dispatchEvent(fabricUnload);
 expect(fabricUnload.defaultPrevented).toBe(true);

 await click(getByRole(host,'button',{name:/返回QC工作台/}));
 let guardDlg=getByRole(document.body,'dialog',{name:'离开此页面？'});
 await click(getByRole(guardDlg,'button',{name:'继续编辑'}));
 expect((getByRole(host,'textbox',{name:'卷号 1'}) as HTMLInputElement).value).toBe('ROLL-01');

 const blockedNav=vi.fn();
 await act(async()=>navAttempt!(blockedNav));
 expect(blockedNav).not.toHaveBeenCalled();
 guardDlg=getByRole(document.body,'dialog',{name:'离开此页面？'});
 await click(getByRole(guardDlg,'button',{name:'继续编辑'}));

 await click(getByRole(host,'button',{name:'取消',exact:true}));
 guardDlg=getByRole(document.body,'dialog',{name:'离开此页面？'});
 await click(getByRole(guardDlg,'button',{name:'放弃更改离开'}));
 expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
 expect(host.textContent).toContain('提交 / 追加复验报告');
});

it('QcReportEditor: restores unsaved guard on submit failure and releases it before closing on success',async()=>{
 fabricDevelopmentTask();
 let navAttempt:((fn:()=>void)=>void)|undefined;
 function Guarded(){
  const nav=usePageNavigationController();
  navAttempt=nav.attempt;
  return <MistRoot><ToastProvider><PageNavigationGuardContext.Provider value={nav.register}><Nav.Provider value={{route:{view:'qc-workbench',id:'fabric-dev-qc',detail:'full'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><QcWorkbenchPage/></Nav.Provider></PageNavigationGuardContext.Provider></ToastProvider></MistRoot>;
 }
 act(()=>root.render(<Guarded/>));
 await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'pass');
 typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'RPT-GUARD-1');
 typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'验布通过');

 // Submit fails -> restore() keeps guard active
 store.run.mockRejectedValueOnce(new Error('服务繁忙，请重试'));
 await click(getByRole(host,'button',{name:'提交报告'}));
 await click(getByRole(getByRole(document.body,'dialog',{name:'确认提交QC报告'}),'button',{name:'确认提交'}));
 expect(host.textContent).toContain('服务繁忙，请重试');
 const failedUnload=new Event('beforeunload',{cancelable:true});
 window.dispatchEvent(failedUnload);
 expect(failedUnload.defaultPrevented).toBe(true);
 const failedNav=vi.fn();
 await act(async()=>navAttempt!(failedNav));
 expect(failedNav).not.toHaveBeenCalled();
 await click(getByRole(getByRole(document.body,'dialog',{name:'离开此页面？'}),'button',{name:'继续编辑'}));

 // Submit succeeds -> release() allows immediate close without prompting
 store.run.mockResolvedValueOnce({result:{id:'rpt-1'}});
 await click(getByRole(host,'button',{name:'提交报告'}));
 await click(getByRole(getByRole(document.body,'dialog',{name:'确认提交QC报告'}),'button',{name:'确认提交'}));
 expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
 expect(host.textContent).toContain('提交 / 追加复验报告');
 const afterUnload=new Event('beforeunload',{cancelable:true});
 window.dispatchEvent(afterUnload);
 expect(afterUnload.defaultPrevented).toBe(false);
});

it('W27: blocks half-filled AQL drafts on production and patrol tasks instead of silently dropping AQL, while allowing untouched AQL or completed AQL',async()=>{
 store.state!.orders.push({id:'ord-aql',code:'SO-G-AQL',type:'garment'} as any);
 store.state!.orderLines.push({id:'line-aql',orderId:'ord-aql',name:'夹克',style:'JK-1',qty:500,unit:'件',price:30} as any);
 store.state!.productions.push({id:'prod-aql',orderId:'ord-aql',lineId:'line-aql',code:'PR-AQL',factory:'华美制衣',qty:500} as any);
 store.state!.fulfillment.productionFacts.push({productionId:'prod-aql',sizes:[{size:'M',quantity:500}]} as any);
 store.state!.fulfillment.qcTasks.push(
  task('qc-aql-prod',{code:'QC-AQL-P',domain:'garment',kind:'production',state:'working',assignee:'QC甲',assigneeId:'qc-a',source:{kind:'orderLine',orderId:'ord-aql',lineId:'line-aql',productionId:'prod-aql'}}),
  task('qc-aql-patrol',{code:'QC-AQL-T',domain:'garment',kind:'patrol',state:'working',assignee:'QC甲',assigneeId:'qc-a',source:{kind:'orderLine',orderId:'ord-aql',lineId:'line-aql'}}),
 );

 // 1) 生产检验：填了缺陷数和缺陷说明但漏填「实际抽检件数」-> 明确拦截，不弹确认框也不提交
 render('qc-aql-prod');
 await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'reject');
 typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'RPT-AQL-1');
 typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'发现严重缝制缺陷');
 choose(getByRole(host,'combobox',{name:'尺码 M · 本次结论'}) as HTMLSelectElement,'reject');
 typeInto(getByRole(host,'spinbutton',{name:'尺码 M · 实际检查件数'}) as HTMLInputElement,'50');
 typeInto(getByRole(host,'textbox',{name:'尺码 M · 检查依据'}) as HTMLInputElement,'抽检50件');
 typeInto(getByRole(host,'spinbutton',{name:'严重缺陷'}) as HTMLInputElement,'2');
 typeInto(getByRole(host,'textbox',{name:'缺陷内容与部位'}) as HTMLTextAreaElement,'袖口开线');

 await click(getByRole(host,'button',{name:'提交报告'}));
 expect(host.textContent).toContain('实际抽检件数');
 expect(queryByRole(document.body,'dialog',{name:'确认提交QC报告'})).toBeNull();
 expect(store.run).not.toHaveBeenCalled();

 // 补齐实际抽检件数后可正常进入确认并完整携带 aql 提交
 typeInto(getByRole(host,'spinbutton',{name:'实际抽检件数'}) as HTMLInputElement,'50');
 await click(getByRole(host,'button',{name:'提交报告'}));
 await click(getByRole(getByRole(document.body,'dialog',{name:'确认提交QC报告'}),'button',{name:'确认提交'}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({
  type:'fulfillment.qc.report',
  payload:expect.objectContaining({
   id:'qc-aql-prod',
   aql:expect.objectContaining({lotSize:500,inspected:50,major:2,defects:'袖口开线'}),
  }),
 }),{expectedRevision:0});

 // 2) 巡检场景无初始批量：填了实际抽检件数但漏填批量 -> 明确拦截
 store.run.mockReset().mockResolvedValue({result:{}});
 act(()=>root.unmount());root=createRoot(host);
 render('qc-aql-patrol');
 await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'reject');
 typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'RPT-PATROL-1');
 typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'中期巡检发现致命缺陷');
 typeInto(getByRole(host,'spinbutton',{name:'实际抽检件数'}) as HTMLInputElement,'32');
 typeInto(getByRole(host,'spinbutton',{name:'致命缺陷'}) as HTMLInputElement,'1');
 typeInto(getByRole(host,'textbox',{name:'缺陷内容与部位'}) as HTMLTextAreaElement,'残留断针');

 await click(getByRole(host,'button',{name:'提交报告'}));
 expect(host.textContent).toContain('批量');
 expect(queryByRole(document.body,'dialog',{name:'确认提交QC报告'})).toBeNull();
 expect(store.run).not.toHaveBeenCalled();

 // 3) 完全未填写 AQL 的成衣生产报告仍可正常提交（不携带 aql）
 act(()=>root.unmount());root=createRoot(host);
 render('qc-aql-prod');
 await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'pass');
 typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'RPT-NO-AQL');
 typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'全检通过');
 choose(getByRole(host,'combobox',{name:'尺码 M · 本次结论'}) as HTMLSelectElement,'pass');
 typeInto(getByRole(host,'spinbutton',{name:'尺码 M · 实际检查件数'}) as HTMLInputElement,'20');
 typeInto(getByRole(host,'textbox',{name:'尺码 M · 检查依据'}) as HTMLInputElement,'逐件核对');
 await click(getByRole(host,'button',{name:'提交报告'}));
 await click(getByRole(getByRole(document.body,'dialog',{name:'确认提交QC报告'}),'button',{name:'确认提交'}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'fulfillment.qc.report',payload:expect.objectContaining({id:'qc-aql-prod'})}),{expectedRevision:0});
 expect(store.run.mock.calls[0][0].payload.aql).toBeUndefined();
});

it('W27: rejects negative or empty/non-finite measurement values and submits valid non-negative numbers',async()=>{
 store.state!.orders.push({id:'ord-m',code:'SO-G-M',type:'garment'} as any);
 store.state!.orderLines.push({id:'line-m',orderId:'ord-m',name:'衬衫',style:'SH-1',qty:100,unit:'件',price:20} as any);
 store.state!.fulfillment.qcTasks.push(task('qc-meas',{code:'QC-M-1',domain:'garment',kind:'sample',state:'working',assignee:'QC甲',assigneeId:'qc-a',source:{kind:'orderLine',orderId:'ord-m',lineId:'line-m'}}));
 render('qc-meas');
 await click(getByRole(host,'button',{name:'提交 / 追加复验报告'}));
 choose(getByRole(host,'combobox',{name:'本次结论'}) as HTMLSelectElement,'pass');
 typeInto(getByRole(host,'textbox',{name:'报告编号'}) as HTMLInputElement,'RPT-M-1');
 typeInto(getByRole(host,'textbox',{name:'专业意见与影响范围'}) as HTMLTextAreaElement,'核对尺码尺寸');

 await click(getByRole(host,'button',{name:'增加测量点'}));
 typeInto(getByRole(host,'textbox',{name:'测量点 1'}) as HTMLInputElement,'胸围');
 typeInto(getByRole(host,'spinbutton',{name:'标准 1'}) as HTMLInputElement,'100');
 typeInto(getByRole(host,'spinbutton',{name:'实测 1'}) as HTMLInputElement,'-2.5');
 typeInto(getByRole(host,'spinbutton',{name:'容差 1'}) as HTMLInputElement,'1');

 await click(getByRole(host,'button',{name:'提交报告'}));
 expect(host.textContent).toContain('非负有限数值');
 expect(queryByRole(document.body,'dialog',{name:'确认提交QC报告'})).toBeNull();
 expect(store.run).not.toHaveBeenCalled();

 // 清空实测值也须拒绝，不能静默按 0 提交
 typeInto(getByRole(host,'spinbutton',{name:'实测 1'}) as HTMLInputElement,'');
 await click(getByRole(host,'button',{name:'提交报告'}));
 expect(host.textContent).toContain('非负有限数值');
 expect(queryByRole(document.body,'dialog',{name:'确认提交QC报告'})).toBeNull();
 expect(store.run).not.toHaveBeenCalled();

 // 填入合法非负实测值后顺利提交
 typeInto(getByRole(host,'spinbutton',{name:'实测 1'}) as HTMLInputElement,'100.5');
 await click(getByRole(host,'button',{name:'提交报告'}));
 await click(getByRole(getByRole(document.body,'dialog',{name:'确认提交QC报告'}),'button',{name:'确认提交'}));
 expect(store.run).toHaveBeenCalledWith(expect.objectContaining({
  type:'fulfillment.qc.report',
  payload:expect.objectContaining({
   id:'qc-meas',
   measurements:[{point:'胸围',standard:100,actual:100.5,tolerance:1}],
  }),
 }),{expectedRevision:0});
});

it('W28: translates group header subtitle and collapse/expand aria-label in en-US', async () => {
  store.state!.orders.push({ id: 'o-en', code: 'SO-EN-1', customer: 'Nordic Buyer', type: 'garment' } as any);
  store.state!.orderLines.push({ id: 'l-en', orderId: 'o-en', style: 'ST-01', name: 'Coat', unit: '件' } as any);
  store.state!.fulfillment.qcTasks.push(
    task('qc-open', { source: { kind: 'orderLine', orderId: 'o-en', lineId: 'l-en' }, factory: 'Alpha Mill', location: 'Line 1', contact: 'Alex', due: '2026-10-20', requestedBy: 'Sam', state: 'pending' }),
    task('qc-done', { source: { kind: 'orderLine', orderId: 'o-en', lineId: 'l-en' }, factory: 'Beta Mill', location: 'Line 2', contact: '', due: '2026-10-18', requestedBy: 'Sam', state: 'reported' }),
  );
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render();
    const groups = [...host.querySelectorAll<HTMLElement>('[data-qc-group]')];
    expect(groups).toHaveLength(2);
    const openSub = groups[0].querySelector('.mist-card-sub')!.textContent || '';
    expect(openSub).toContain('1 tasks pending');
    expect(openSub).toContain('Earliest');
    expect(openSub).toContain('Contact Alex');
    expect(openSub).not.toMatch(/[\u4e00-\u9fff]/);

    const doneSub = groups[1].querySelector('.mist-card-sub')!.textContent || '';
    expect(doneSub).toContain('Returned');
    expect(doneSub).toContain('On-site contact not recorded');
    expect(doneSub).not.toMatch(/[\u4e00-\u9fff]/);

    const toggleBtn = groups[0].querySelector<HTMLButtonElement>('.mist-card-tools button')!;
    expect(toggleBtn.getAttribute('aria-label')).toBe('Collapse Alpha Mill · Line 1');
    expect(toggleBtn.getAttribute('aria-label')).not.toMatch(/[\u4e00-\u9fff]/);
    await click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-label')).toBe('Expand Alpha Mill · Line 1');
    expect(toggleBtn.getAttribute('aria-label')).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W46-D: renders QC status pills, Kanban columns, detail tags, and report conclusions in en-US with zero Chinese remnants', async () => {
  store.state!.orders.push({ id: 'o-w46', code: 'SO-W46', customer: 'Nordic Buyer', type: 'garment' } as any);
  store.state!.orderLines.push({ id: 'l-w46', orderId: 'o-w46', style: 'ST-46', name: 'Trench Coat', unit: 'pcs' } as any);
  store.state!.fulfillment.qcTasks.push(
    task('qc-w46-reported', { source: { kind: 'orderLine', orderId: 'o-w46', lineId: 'l-w46' }, factory: 'Alpha Mill', location: 'Line 1', contact: 'Alex', due: '2026-10-20', requestedBy: 'Sam', assignee: 'QC-1', state: 'reported', reportIds: ['rep-w46'] }),
    task('qc-w46-blocked', { source: { kind: 'orderLine', orderId: 'o-w46', lineId: 'l-w46' }, factory: 'Alpha Mill', location: 'Line 1', contact: 'Alex', due: '2026-10-21', requestedBy: 'Sam', assignee: 'QC-1', state: 'blocked' }),
    task('qc-w46-await', { source: { kind: 'orderLine', orderId: 'o-w46', lineId: 'l-w46' }, factory: 'Alpha Mill', location: 'Line 1', contact: 'Alex', due: '2026-10-22', requestedBy: 'Sam', assignee: 'QC-1', state: 'awaiting_business' }),
  );
  store.state!.fulfillment.qcReports.push({
    id: 'rep-w46',
    taskId: 'qc-w46-reported',
    result: 'conditional',
    report: 'RPT-W46',
    opinion: 'Minor stitch variance',
    location: 'Line 1',
    reviewedAt: '2026-10-13T10:00:00Z',
    reviewer: 'QC-1',
    measurements: [],
    fileIds: [],
    sizeChecks: [{ size: 'M', inspected: 5, result: 'pass', evidence: 'OK' }],
  } as any);

  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render();
    const listPills = [...host.querySelectorAll('.mist-pill')].map(el => el.textContent || '');
    expect(listPills).toContain('Report returned');
    expect(listPills).toContain('Quality block');
    expect(listPills).toContain('Pending business recovery');
    for (const pill of listPills) expect(pill).not.toMatch(/[\u4e00-\u9fff]/);

    // Switch to Kanban board view
    const boardBtn = getByRole(host, 'button', { name: 'Board View' });
    await click(boardBtn);
    const colHeaders = [...host.querySelectorAll('.mist-kb-h')].map(el => el.textContent || '');
    expect(colHeaders.some(h => h.includes('Report returned'))).toBe(true);
    for (const h of colHeaders) expect(h).not.toMatch(/[\u4e00-\u9fff]/);

    // Open full detail view
    render('qc-w46-reported', 'full');
    const detailEl = host.querySelector('[data-qc-detail="qc-w46-reported"]') as HTMLElement;
    const detailPills = [...detailEl.querySelectorAll('.mist-pill')].map(el => el.textContent || '');
    expect(detailPills).toContain('Report returned');
    expect(detailPills).toContain('Garment QC');
    expect(detailPills).toContain('Sample review');
    expect(detailPills).toContain('Pass with Reservations');
    for (const pill of detailPills) expect(pill).not.toMatch(/[\u4e00-\u9fff]/);

    const reportCard = detailEl.querySelector('[data-qc-report="rep-w46"]') as HTMLElement;
    expect(reportCard.textContent).toContain('Pass');
    expect(reportCard.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W58: allows clearing size inspected count without snapping to 0, sanitizes fabric actual decimals, and masks raw upload errors', async () => {
  // 1. 尺码检查实检件数清空不弹回 0
  store.state!.orders.push({ id: 'o-w58', code: 'SO-W58', type: 'garment', ownerId: 'sales' } as any);
  store.state!.orderLines.push({ id: 'l-w58', orderId: 'o-w58', name: '夹克', style: 'JK-58', unit: '件', qty: 10 } as any);
  store.state!.productions.push({ id: 'prod-w58', code: 'FUL-W58', orderId: 'o-w58', lineId: 'l-w58', order: 'SO-W58', name: '夹克', factory: '合成工厂', qty: 10, due: '2026-10-30', pct: 80, img: 'coat', col: 'qc' } as any);
  store.state!.fulfillment.productionFacts.push({ productionId: 'prod-w58', sizes: [{ size: 'M', quantity: 10 }], revision: 1 });
  store.state!.fulfillment.qcTasks.push(task('qc-w58-size', { kind: 'production', source: { kind: 'orderLine', orderId: 'o-w58', lineId: 'l-w58', productionId: 'prod-w58' }, state: 'working', assignee: 'QC甲', assigneeId: 'qc-a' }));
  render('qc-w58-size');
  await click(getByRole(host, 'button', { name: '提交 / 追加复验报告' }));
  choose(getByRole(host, 'combobox', { name: '尺码 M · 本次结论' }) as HTMLSelectElement, 'pass');
  const inspectedInput = getByRole(host, 'spinbutton', { name: '尺码 M · 实际检查件数' }) as HTMLInputElement;
  typeInto(inspectedInput, '5');
  expect(inspectedInput.value).toBe('5');
  typeInto(inspectedInput, '');
  expect(inspectedInput.value).toBe('');

  // 2. 面料实测值小数粘贴清洗 + 上传异常脱敏
  act(() => root.unmount());
  root = createRoot(host);
  store.state!.fulfillment.qcTasks.push(task('qc-w58-fab', { domain: 'fabric', kind: 'sample', state: 'working', assignee: 'QC甲', assigneeId: 'qc-a' }));
  store.uploadFile = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  render('qc-w58-fab');
  await click(getByRole(host, 'button', { name: '提交 / 追加复验报告' }));
  await click(getByRole(host, 'button', { name: '添加面料实测' }));
  const actualInput = host.querySelector<HTMLInputElement>('input[aria-label="实测值 1"]')!;
  typeInto(actualInput, '１，２５０．５');
  expect(actualInput.value).toBe('1250.5');

  const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const mockFile = new File(['test'], 'evidence.png', { type: 'image/png' });
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [mockFile] });
  await act(async () => {
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
  expect(host.textContent).toContain('上传证据失败，请检查网络或文件格式后重试');
  expect(host.textContent).not.toContain('Failed to fetch');
});

it('W68-Fix-D: rejects invalid AQL/fabric bounds, hides raw OK/NOK labels, disables report inputs when blocked, and removes uploaded evidence', async () => {
  store.state!.orders.push({ id: 'o-w68-f', code: 'SO-W68-F', type: 'fabric', ownerId: 'sales' } as any);
  store.state!.orderLines.push({ id: 'l-w68-f', orderId: 'o-w68-f', name: '斜纹布', style: 'TW-68', unit: '米', qty: 100 } as any);
  store.state!.productions.push({ id: 'prod-w68-f', code: 'FUL-W68-F', orderId: 'o-w68-f', lineId: 'l-w68-f', order: 'SO-W68-F', name: '斜纹布', factory: '华鹿', qty: 100, due: '2026-10-30', pct: 80, img: 'swatch', col: 'qc' } as any);
  store.state!.fulfillment.qcTasks.push(task('qc-w68-fab', { domain: 'fabric', kind: 'production', source: { kind: 'orderLine', orderId: 'o-w68-f', lineId: 'l-w68-f', productionId: 'prod-w68-f' }, state: 'working', assignee: 'QC甲', assigneeId: 'qc-a' }));
  store.state!.files.push({ id: 'ev-1', name: 'fabric-defect.png', mimeType: 'image/png', size: 1024 } as any);
  store.uploadFile = vi.fn().mockResolvedValue({ id: 'ev-1' });

  render('qc-w68-fab');
  await click(getByRole(host, 'button', { name: '提交 / 追加复验报告' }));

  // No raw OK/NOK strings in production conclusion options
  const resultSelect = getByRole(host, 'combobox', { name: '本次结论' }) as HTMLSelectElement;
  expect([...resultSelect.options].map(o => o.textContent)).toEqual(['请选择', '通过', '有保留通过 · 待业务确认', '不通过']);
  choose(resultSelect, 'pass');
  typeInto(getByRole(host, 'textbox', { name: '报告编号' }) as HTMLInputElement, 'RPT-W68-F');
  typeInto(getByRole(host, 'textbox', { name: '专业意见与影响范围' }) as HTMLTextAreaElement, '验布记录');

  // Fabric width = 0 with a roll must be rejected with clear validation error
  typeInto(getByRole(host, 'spinbutton', { name: '有效门幅（英寸）' }) as HTMLInputElement, '0');
  typeInto(getByRole(host, 'textbox', { name: '卷号 1' }) as HTMLInputElement, 'R-1');
  typeInto(getByRole(host, 'spinbutton', { name: '验布码数 1' }) as HTMLInputElement, '100');
  typeInto(getByRole(host, 'spinbutton', { name: '扣分 1' }) as HTMLInputElement, '0');
  await click(getByRole(host, 'button', { name: '提交报告' }));
  expect(host.textContent).toContain('四分制验布数值无效');
  expect(queryByRole(document.body, 'dialog', { name: '确认提交QC报告' })).toBeNull();
  expect(store.run).not.toHaveBeenCalled();

  // Upload and remove evidence attachment in report editor
  const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const mockFile = new File(['ok'], 'fabric-defect.png', { type: 'image/png' });
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [mockFile] });
  await act(async () => {
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
  expect(host.textContent).toContain('fabric-defect.png');
  await click(getByRole(host, 'button', { name: '移除 fabric-defect.png' }));
  expect(host.textContent).not.toContain('fabric-defect.png');

  // Garment production: duplicate size check keys + invalid AQL bounds + disabled when saving/blocked
  act(() => root.unmount());
  root = createRoot(host);
  const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    store.state!.orders.push({ id: 'o-w68-g', code: 'SO-W68-G', type: 'garment', ownerId: 'sales' } as any);
    store.state!.orderLines.push({ id: 'l-w68-g', orderId: 'o-w68-g', name: '风衣', style: 'TR-68', unit: '件', qty: 100 } as any);
    store.state!.productions.push({ id: 'prod-w68-g', code: 'FUL-W68-G', orderId: 'o-w68-g', lineId: 'l-w68-g', order: 'SO-W68-G', name: '风衣', factory: '华美', qty: 100, due: '2026-10-30', pct: 80, img: 'coat', col: 'qc' } as any);
    store.state!.fulfillment.productionFacts.push({ productionId: 'prod-w68-g', sizes: [{ size: 'M', quantity: 50 }, { size: 'M', quantity: 50 }], revision: 1 } as any);
    store.state!.fulfillment.qcTasks.push(task('qc-w68-gar', { domain: 'garment', kind: 'production', source: { kind: 'orderLine', orderId: 'o-w68-g', lineId: 'l-w68-g', productionId: 'prod-w68-g' }, state: 'working', assignee: 'QC甲', assigneeId: 'qc-a' }));
    render('qc-w68-gar');
    await click(getByRole(host, 'button', { name: '提交 / 追加复验报告' }));
    expect(consoleErrSpy.mock.calls.some(args => String(args[0]).includes('same key'))).toBe(false);

    choose(getByRole(host, 'combobox', { name: '本次结论' }) as HTMLSelectElement, 'pass');
    typeInto(getByRole(host, 'textbox', { name: '报告编号' }) as HTMLInputElement, 'RPT-W68-G');
    typeInto(getByRole(host, 'textbox', { name: '专业意见与影响范围' }) as HTMLTextAreaElement, '抽检');
    const firstSizeSelect = getAllByRole(host, 'combobox', { name: '尺码 M · 本次结论' })[0] as HTMLSelectElement;
    choose(firstSizeSelect, 'pass');
    typeInto(getAllByRole(host, 'spinbutton', { name: '尺码 M · 实际检查件数' })[0] as HTMLInputElement, '10');
    typeInto(getAllByRole(host, 'textbox', { name: '尺码 M · 检查依据' })[0] as HTMLInputElement, '逐件');
    typeInto(getByRole(host, 'spinbutton', { name: '实际抽检件数' }) as HTMLInputElement, '101');
    await click(getByRole(host, 'button', { name: '提交报告' }));
    expect(host.textContent).toContain('AQL 抽样数值无效');
    expect(store.run).not.toHaveBeenCalled();

    // Add a measurement row and verify controls disable when blocked (saving = true)
    await click(getByRole(host, 'button', { name: '增加测量点' }));
    store.saving = true;
    render('qc-w68-gar');
    expect((getByRole(host, 'combobox', { name: '本次结论' }) as HTMLSelectElement).disabled).toBe(true);
    expect((getByRole(host, 'textbox', { name: '报告编号' }) as HTMLInputElement).disabled).toBe(true);
    expect((getByRole(host, 'textbox', { name: '专业意见与影响范围' }) as HTMLTextAreaElement).disabled).toBe(true);
    expect((getAllByRole(host, 'combobox', { name: '尺码 M · 本次结论' })[0] as HTMLSelectElement).disabled).toBe(true);
    expect((getByRole(host, 'button', { name: '增加测量点' }) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole(host, 'textbox', { name: '测量点 1' }) as HTMLInputElement).disabled).toBe(true);
    expect((getByRole(host, 'button', { name: '移除本点' }) as HTMLButtonElement).disabled).toBe(true);
  } finally {
    consoleErrSpy.mockRestore();
  }
});

it('W68-Fix-D: QcDispositionPanel resets state on task switch, guards unsaved edits, disables fields while busy, and removes draft evidence', async () => {
  session.id = 'sales';
  store.state!.orders.push({ id: 'o-disp', code: 'SO-DISP', type: 'garment', ownerId: 'sales' } as any);
  store.state!.orderLines.push({ id: 'l-disp', orderId: 'o-disp', name: '外套', style: 'CT-1', unit: '件', qty: 10 } as any);
  store.state!.productions.push({ id: 'prod-disp', code: 'FUL-DISP', orderId: 'o-disp', lineId: 'l-disp', order: 'SO-DISP', name: '外套', factory: '华美制衣', qty: 10, due: '2026-10-30', pct: 100, img: 'coat', col: 'qc' } as any);
  store.state!.fulfillment.qcReports.push(
    { id: 'r-d1', taskId: 'disp-1', result: 'reject', report: 'PQC-D1', opinion: '疵点', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-13T09:00:00Z' } as any,
    { id: 'r-d2', taskId: 'disp-2', result: 'reject', report: 'PQC-D2', opinion: '疵点2', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-13T09:00:00Z' } as any,
  );
  store.state!.fulfillment.qcTasks.push(
    task('disp-1', { kind: 'production', source: { kind: 'orderLine', orderId: 'o-disp', lineId: 'l-disp', productionId: 'prod-disp' }, state: 'blocked', reportIds: ['r-d1'] }),
    task('disp-2', { kind: 'production', source: { kind: 'orderLine', orderId: 'o-disp', lineId: 'l-disp', productionId: 'prod-disp' }, state: 'blocked', reportIds: ['r-d2'] }),
  );
  store.state!.files.push({ id: 'disp-file-1', name: 'consent.pdf', mimeType: 'application/pdf', size: 2048 } as any);
  store.uploadFile = vi.fn().mockResolvedValue({ id: 'disp-file-1' });

  render('disp-1');
  await click(getByRole(host, 'button', { name: '选择处置方式' }));
  let dialog = getByRole(document.body, 'dialog', { name: '不合格处置' });
  typeInto(within(dialog).getByRole('textbox', { name: '处置说明' }) as HTMLTextAreaElement, '返修备注');

  // Unsaved guard blocks closing dirty modal until confirmed
  await click(within(dialog).getByRole('button', { name: '取消' }));
  const guardDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  await click(getByRole(guardDlg, 'button', { name: '继续编辑' }));
  expect((within(dialog).getByRole('textbox', { name: '处置说明' }) as HTMLTextAreaElement).value).toBe('返修备注');

  // Upload and remove evidence in disposition modal
  const fileInput = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
  const mockFile = new File(['pdf'], 'consent.pdf', { type: 'application/pdf' });
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [mockFile] });
  await act(async () => {
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
  expect(dialog.textContent).toContain('consent.pdf');
  await click(within(dialog).getByRole('button', { name: '移除 consent.pdf' }));
  expect(dialog.textContent).not.toContain('consent.pdf');

  // Hold save pending -> inputs & save disabled, then switch task -> resets busy & ignores stale resolution
  let resolveSave!: () => void;
  store.run.mockImplementationOnce(() => new Promise<{ result: object }>(resolve => { resolveSave = () => resolve({ result: {} }); }));
  await click(within(dialog).getByRole('button', { name: '保存' }));
  expect((within(dialog).getByRole('textbox', { name: '处置说明' }) as HTMLTextAreaElement).disabled).toBe(true);
  expect((within(dialog).getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true);

  render('disp-2');
  expect(queryByRole(document.body, 'dialog', { name: '不合格处置' })).toBeNull();
  const openBtn = getByRole(host, 'button', { name: '选择处置方式' }) as HTMLButtonElement;
  expect(openBtn.disabled).toBe(false);
  await act(async () => { resolveSave(); await Promise.resolve(); });
  expect(document.body.textContent).not.toContain('已登记返工');
});

it('W68-Fix-D: ignores stale toast/error when act resolves after switching selected task', async () => {
  store.state!.fulfillment.qcTasks.push(task('claim-1', { state: 'pending' }), task('claim-2', { state: 'pending' }));
  let rejectClaim!: (err: Error) => void;
  store.run.mockImplementationOnce(() => new Promise((_, reject) => { rejectClaim = reject; }));
  render('claim-1');
  await click(getByRole(host, 'button', { name: '认领任务' }));
  render('claim-2');
  await act(async () => { rejectClaim(new Error('旧任务认领失败')); await Promise.resolve(); });
  expect(host.textContent).not.toContain('旧任务认领失败');
});

it('W78-Fix-A: shows role ownership hints, aligns reported pill tone with qcGate, preserves route context on pick, and shows back links', async () => {
  store.state!.orders.push({ id: 'o-w78', code: 'SO-W78', type: 'garment', customerId: 'c1', customer: 'C1', currency: 'USD', amount: 100, ownerId: 'owner-other', governance: { status: 'approved', contract: { kind: 'external' } } } as any);
  store.state!.orderLines.push({ id: 'l-w78', orderId: 'o-w78', name: '夹克', style: 'JK-W78', img: 'coat', qty: 10, unit: '件', price: 10, made: 0, qc: 0 });
  store.state!.productions.push({ id: 'p-w78', code: 'PROD-W78', orderId: 'o-w78', lineId: 'l-w78', factory: '华美', qty: 10, pct: 50, col: 'sew', closed: false, due: '2026-10-30' } as any);
  store.state!.fulfillment.purchases.push({ id: 'po-w78', code: 'PO-W78', orderId: 'o-w78', lineId: 'l-w78', domain: 'garment', kind: 'material', materialKind: 'fabric', state: 'approved', quantity: 10, unit: '米', received: 10 } as any);
  store.state!.fulfillment.receipts.push({ id: 'rec-w78', purchaseId: 'po-w78', quantity: 10, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-12', evidence: 'OK', fileIds: [] } as any);
  store.state!.fulfillment.qcReports.push({ id: 'rep-w78-rej', taskId: 'patrol-blk', result: 'reject', report: 'NG', opinion: 'NG', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-12T00:00:00Z' } as any);
  store.state!.fulfillment.qcReports.push({ id: 'rep-w78-iqc', taskId: 'iqc-rep', result: 'pass', report: 'OK', opinion: 'OK', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-12T00:00:00Z' } as any);
  store.state!.fulfillment.qcTasks.push(
    task('patrol-blk', { kind: 'patrol', source: { kind: 'orderLine', orderId: 'o-w78', lineId: 'l-w78', productionId: 'p-w78' }, state: 'blocked', reportIds: ['rep-w78-rej'] }),
    task('iqc-rep', { kind: 'incoming', source: { kind: 'orderLine', orderId: 'o-w78', lineId: 'l-w78' }, incoming: { receiptId: 'rec-w78', stockId: 'stk-w78', quantity: 10, unit: '米', name: '面料' }, state: 'reported', reportIds: ['rep-w78-iqc'] }),
  );
  // Read-only role (no orders:write, no inventory:write)
  session.denied = new Set(['orders:write', 'inventory:write']);

  // 1) Blocked patrol task shows 待订单负责人处置 and back link to production-board
  render('patrol-blk');
  const patrolDetail = host.querySelector('[data-qc-detail="patrol-blk"]') as HTMLElement;
  expect(patrolDetail.textContent).toContain('待订单负责人处置');
  await click(within(patrolDetail).getByRole('button', { name: '查看生产进度' }));
  expect(go).toHaveBeenCalledWith('production-board', undefined, { productionId: 'p-w78', orderLineId: 'l-w78' });

  // 2) Rework disposition -> shows 已登记返工，待复验报告
  store.state!.fulfillment.qcTasks[0].dispositions = [{ id: 'd-rw', kind: 'rework', status: 'open', note: '返修', factory: '华美', due: '2026-10-25', requester: '负责人', requesterId: 'owner-other', at: '2026-10-12T01:00:00Z', fileIds: [] }];
  render('patrol-blk');
  expect(host.querySelector('[data-qc-detail="patrol-blk"]')?.textContent).toContain('已登记返工，待复验报告');

  // 3) Incoming reported-but-unreleased task does NOT render green ok pill, shows 待仓库放行 & back link to procurement
  render('iqc-rep');
  const iqcDetail = host.querySelector('[data-qc-detail="iqc-rep"]') as HTMLElement;
  const pill = iqcDetail.querySelector('.mist-pill');
  expect(pill?.textContent).toBe('报告已回传');
  expect(pill?.getAttribute('data-tone')).toBe('accent');
  expect(iqcDetail.textContent).toContain('待仓库放行');
  await click(within(iqcDetail).getByRole('button', { name: '查看来源采购' }));
  expect(go).toHaveBeenCalledWith('procurement', 'po-w78', { orderLineId: 'l-w78', detail: 'full' });

  // 4) pick() preserves productionId and orderLineId from task source
  go.mockReset();
  render(undefined, 'list');
  await click(getByRole(host, 'tab', { name: /巡检/ }));
  await click(getByRole(host, 'button', { name: /PATROL-BLK/ }));
  expect(go).toHaveBeenCalledWith('qc-workbench', 'patrol-blk', { section: 'patrol', productionId: 'p-w78', orderLineId: 'l-w78' }, { keepScroll: true });
});

it('W78-Fix-A: embeds InlineReviewBar for pending qcConcession in QcDispositionPanel', () => {
  store.state!.orders.push({ id: 'o-cc', code: 'SO-CC', type: 'garment', customerId: 'c1', customer: 'C1', currency: 'USD', amount: 100, ownerId: 'owner-other', governance: { status: 'approved', contract: { kind: 'external' } } } as any);
  store.state!.fulfillment.qcReports.push({ id: 'rep-cc', taskId: 'qc-cc', result: 'reject', report: 'NG', opinion: 'NG', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-12T00:00:00Z' } as any);
  store.state!.fulfillment.qcTasks.push(task('qc-cc', {
    kind: 'production',
    source: { kind: 'orderLine', orderId: 'o-cc', lineId: 'l-cc' },
    state: 'blocked',
    reportIds: ['rep-cc'],
    dispositions: [{
      id: 'disp-cc-1',
      kind: 'concession',
      reportId: 'rep-cc',
      status: 'pending',
      note: '色差轻微，客户接受',
      scope: '整批',
      customerEvidence: '邮件同意',
      requester: '业务员',
      requesterId: 'sales-1',
      at: '2026-10-12T01:00:00Z',
      fileIds: [],
    }],
  }));
  reviews.loaded = true;
  reviews.rows = [{
    id: 'qc-concession:disp-cc-1',
    kind: 'qcConcession',
    entityId: 'disp-cc-1',
    title: 'QC-CC 让步接收',
    status: 'pending',
    canDecide: true,
    local: false,
    workspaceId: 'space',
    workspaceName: '测试',
    revision: 0,
    requesterId: 'sales-1',
    submittedAt: '2026-10-12T01:00:00Z',
    details: [],
    reviewerIds: ['qc-a'],
  }];
  render('qc-cc');
  const detail = host.querySelector('[data-qc-detail="qc-cc"]') as HTMLElement;
  expect(detail.textContent).toContain('让步接收待审批');
  expect(detail.querySelector('[data-inline-review-bar]')).not.toBeNull();
  expect(within(detail).getByRole('button', { name: '批准' })).toBeTruthy();
  expect(within(detail).getByRole('button', { name: '退回' })).toBeTruthy();
});

it('W78-Fix-R2 SF3 + N2: shows quarantine/sample blocked hints and hides pending concession UI for superseded dispositions', () => {
  store.state!.orders.push({ id: 'o-r2', code: 'SO-R2', type: 'garment', customerId: 'c1', customer: 'C1', currency: 'USD', amount: 100, ownerId: 'owner-other', governance: { status: 'approved', contract: { kind: 'external' } } } as any);
  store.state!.fulfillment.qcReports.push(
    { id: 'rep-q-blk', taskId: 'qc-q-blk', result: 'reject', report: 'NG', opinion: 'NG', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-12T00:00:00Z' } as any,
    { id: 'rep-s-blk', taskId: 'qc-s-blk', result: 'reject', report: 'NG', opinion: 'NG', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-12T00:00:00Z' } as any,
    { id: 'rep-sup', taskId: 'qc-sup', result: 'reject', report: 'NG', opinion: 'NG', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-12T00:00:00Z' } as any,
  );
  store.state!.fulfillment.qcTasks.push(
    task('qc-q-blk', {
      kind: 'quarantine',
      source: { kind: 'orderLine', orderId: 'o-r2', lineId: 'l-r2' },
      quarantine: { stockId: 'stk-q', quantity: 5, unit: '米', name: '不良布' },
      state: 'blocked',
      reportIds: ['rep-q-blk'],
    }),
    task('qc-s-blk', {
      kind: 'sample',
      source: { kind: 'orderLine', orderId: 'o-r2', lineId: 'l-r2' },
      state: 'blocked',
      reportIds: ['rep-s-blk'],
    }),
    task('qc-sup', {
      kind: 'production',
      source: { kind: 'orderLine', orderId: 'o-r2', lineId: 'l-r2' },
      state: 'blocked',
      reportIds: ['rep-sup'],
      dispositions: [
        {
          id: 'disp-stale',
          kind: 'concession',
          reportId: 'rep-sup',
          status: 'pending',
          note: '旧让步待审',
          scope: '旧批次',
          customerEvidence: '旧邮件',
          requester: '业务员',
          requesterId: 'sales-1',
          at: '2026-10-12T01:00:00Z',
          fileIds: [],
        },
        {
          id: 'disp-current',
          kind: 'rework',
          reportId: 'rep-sup',
          status: 'open',
          note: '改走返工',
          factory: '华美',
          due: '2026-10-25',
          requester: '负责人',
          requesterId: 'owner-other',
          at: '2026-10-12T02:00:00Z',
          fileIds: [],
        },
      ],
    }),
  );
  reviews.loaded = true;
  reviews.rows = [{
    id: 'qc-concession:disp-stale',
    kind: 'qcConcession',
    entityId: 'disp-stale',
    title: '旧让步接收',
    status: 'pending',
    canDecide: true,
    local: false,
    workspaceId: 'space',
    workspaceName: '测试',
    revision: 0,
    requesterId: 'sales-1',
    submittedAt: '2026-10-12T01:00:00Z',
    details: [],
    reviewerIds: ['qc-a'],
  }];

  // Quarantine blocked hint
  render('qc-q-blk');
  const qDetail = host.querySelector('[data-qc-detail="qc-q-blk"]') as HTMLElement;
  expect(qDetail.textContent).toContain('待仓库退供应商或报废');
  expect(qDetail.textContent).not.toContain('待订单负责人处置');

  // Sample blocked hint
  render('qc-s-blk');
  const sDetail = host.querySelector('[data-qc-detail="qc-s-blk"]') as HTMLElement;
  expect(sDetail.textContent).toContain('待重新送样或复验');
  expect(sDetail.textContent).not.toContain('待订单负责人处置');

  // Stale superseded pending concession must NOT show pending notice or InlineReviewBar
  render('qc-sup');
  const supDetail = host.querySelector('[data-qc-detail="qc-sup"]') as HTMLElement;
  const staleNoteTexts = [...supDetail.querySelectorAll('[data-qc-disposition="concession"] .mist-note')].map(el => el.textContent);
  expect(staleNoteTexts).not.toContain('让步接收待审批');
  expect(supDetail.querySelector('[data-inline-review-bar]')).toBeNull();
  expect(supDetail.textContent).toContain('已登记返工，待复验报告');
});

it('W120: renders QC task units with uiUnit in en-US and avoids dangling spaces for empty units', async () => {
  store.state!.orders.push({
    id: 'o-unit',
    code: 'ORD-UNIT',
    customer: 'TestCo',
    customerId: 'c1',
    season: '26AW',
  } as any);
  store.state!.orderLines.push(
    { id: 'l-pcs', orderId: 'o-unit', name: 'Jacket', qty: 100, unit: '个' } as any,
    { id: 'l-empty', orderId: 'o-unit', name: 'Accessory', qty: 40, unit: '' } as any,
  );
  store.state!.productions.push(
    { id: 'p-pcs', code: 'PRD-PCS', orderId: 'o-unit', lineId: 'l-pcs', factory: 'F1', qty: 100, state: 'producing', progress: 50 } as any,
    { id: 'p-empty', code: 'PRD-EMP', orderId: 'o-unit', lineId: 'l-empty', factory: 'F1', qty: 40, state: 'producing', progress: 50 } as any,
  );
  store.state!.fulfillment.qcTasks.push(
    task('qc-q-pcs', { kind: 'quarantine', domain: 'fabric', quarantine: { name: 'Zipper', quantity: 20, unit: '个', reason: 'defect' } as any }),
    task('qc-i-pcs', {
      kind: 'incoming',
      domain: 'fabric',
      incoming: { name: 'Button', quantity: 30, unit: '个', rejectedQuantity: 5, releasedAt: '2026-10-12T05:00:00Z' } as any,
    }),
    task('qc-i-empty', {
      kind: 'incoming',
      domain: 'fabric',
      incoming: { name: 'Cord', quantity: 15, unit: '', rejectedQuantity: 3, releasedAt: '2026-10-12T05:00:00Z' } as any,
    }),
    task('qc-p-pcs', { kind: 'production', source: { kind: 'orderLine', orderId: 'o-unit', lineId: 'l-pcs', productionId: 'p-pcs' } as any }),
    task('qc-p-empty', { kind: 'production', source: { kind: 'orderLine', orderId: 'o-unit', lineId: 'l-empty', productionId: 'p-empty' } as any }),
  );
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    render('qc-q-pcs');
    expect(host.querySelector('[data-qc-detail="qc-q-pcs"]')!.textContent).toContain('Zipper · 20 pcs');

    render('qc-i-pcs');
    const incPcs = host.querySelector('[data-qc-detail="qc-i-pcs"]')!.textContent!;
    expect(incPcs).toContain('Button · 30 pcs');
    expect(incPcs).toContain('Rejected 5 pcs');

    render('qc-i-empty');
    const incEmp = host.querySelector('[data-qc-detail="qc-i-empty"]')!.textContent!;
    expect(incEmp).toContain('Cord · 15');
    expect(incEmp).not.toContain('Cord · 15 ');
    expect(incEmp).toContain('Rejected 3');
    expect(incEmp).not.toContain('Rejected 3 ');

    render('qc-p-pcs');
    expect(host.querySelector('[data-qc-detail="qc-p-pcs"]')!.textContent).toContain('PRD-PCS · 100 pcs');

    render('qc-p-empty');
    const prodEmp = host.querySelector('[data-qc-detail="qc-p-empty"]')!.textContent!;
    expect(prodEmp).toContain('PRD-EMP · 40');
    expect(prodEmp).not.toContain('PRD-EMP · 40 ');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W122: translates cancel task dialog/button, action reasons, and report sampling/4-point facts in en-US without CJK or fullwidth parens', async () => {
  const HAS_ZH = /[\u4e00-\u9fff]/;
  const HAS_FW_PAREN = /[（）]/;
  const enBase = { factory: 'Demo Factory', location: 'Hall A', requestedBy: 'Sales Rep' };
  store.state!.orders.push({ id: 'o-en', code: 'ORD-EN', type: 'garment', customer: 'Demo Co' } as any);
  store.state!.orderLines.push({ id: 'l-en', orderId: 'o-en', name: 'Coat', qty: 100, unit: '个' } as any);
  store.state!.fulfillment.qcTasks.push(
    task('qc-en-unclaimed', { ...enBase, code: 'QC-EN-1', domain: 'garment', kind: 'sample', state: 'pending', source: { kind: 'orderLine', orderId: 'o-en', lineId: 'l-en' } }),
    task('qc-en-other', { ...enBase, code: 'QC-EN-2', domain: 'garment', kind: 'sample', state: 'working', assignee: 'QC Bob', assigneeId: 'qc-b', source: { kind: 'orderLine', orderId: 'o-en', lineId: 'l-en' } }),
    task('qc-en-disposed', { ...enBase, code: 'QC-EN-D', domain: 'fabric', kind: 'incoming', state: 'reported', assignee: 'QC Bob', assigneeId: 'qc-a', source: { kind: 'orderLine', orderId: 'o-en', lineId: 'l-en' }, incoming: { name: 'Button', quantity: 10, unit: '个', releasedAt: '2026-10-12T05:00:00Z' } as any }),
    task('qc-en-done', {
      ...enBase, code: 'QC-EN-3', domain: 'fabric', kind: 'production', state: 'reported', assignee: 'QC Bob', assigneeId: 'qc-b',
      source: { kind: 'orderLine', orderId: 'o-en', lineId: 'l-en' },
      reportIds: ['rep-en-aql'],
    }),
  );
  store.state!.fulfillment.qcReports.push({
    id: 'rep-en-aql', taskId: 'qc-en-done', result: 'pass', report: 'REP-EN-1', opinion: 'Looks good',
    measurements: [], fileIds: [], reviewer: 'QC Bob', reviewedAt: '2026-10-13T10:00:00Z',
    aql: {
      lotSize: 100, inspected: 20, critical: 0, major: 1, minor: 2, defects: 'Loose thread',
      outcome: { sampleSize: 20, major: { accept: 1, reject: 2 }, minor: { accept: 2, reject: 3 }, result: 'pass' },
    } as any,
    fabricInspection: {
      widthInches: 58, limit: 40,
      rolls: [{ roll: 'R1', dyeLot: 'D1', yards: 100, points: 10 }],
      outcome: { totalYards: 100, pointsPer100: 6.2, result: 'pass', rejectedRolls: [] },
      lab: { shade: '4-5', shrinkageWarp: 1.5, shrinkageWeft: 1.2, colourfastness: '4' },
    } as any,
    garmentChecks: { packaging: 'pass', labelling: 'pass', needleDetection: 'pass', note: 'Checked' } as any,
    fabricMeasurements: [{ property: 'GSM', actual: 280, unit: 'g/m²' }],
  } as any);
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });

    // 1) Unclaimed task: "Claim the task first", real Claim DOM toast, Cancel QC task button & dialog
    render('qc-en-unclaimed');
    let detail = host.querySelector('[data-qc-detail="qc-en-unclaimed"]')!;
    expect(detail.textContent).toContain('Claim the task first');
    expect(detail.textContent).toContain('Cancel QC task');
    expect(detail.textContent).not.toMatch(HAS_ZH);
    expect(detail.textContent).not.toMatch(HAS_FW_PAREN);
    await click(getByRole(detail as HTMLElement, 'button', { name: 'Claim task' }));
    expect(store.run).toHaveBeenCalledWith({ type: 'fulfillment.qc.claim', payload: { id: 'qc-en-unclaimed', domain: 'garment' } }, { expectedRevision: 0 });
    expect(document.body.textContent).toContain('Claimed QC-EN-1');

    const cancelBtn = getByRole(detail as HTMLElement, 'button', { name: 'Cancel QC task' });
    await click(cancelBtn);
    const dialog = getByRole(document.body, 'dialog');
    expect(dialog.textContent).toContain('Cancel QC task · QC-EN-1');
    expect(dialog.textContent).not.toMatch(HAS_ZH);
    expect(dialog.textContent).not.toMatch(HAS_FW_PAREN);
    await click(getByRole(dialog, 'button', { name: 'Confirm cancel' }));
    expect(store.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'fulfillment.qc.cancel' }), { expectedRevision: 0 });
    // ModuleEditorDialog.submit calls toast('已保存') after spec.submit resolves, overwriting the cancel toast in DOM.
    // Assert the cancel and static permission/handover templates directly so no regression can hide behind the dialog toast.
    expect(ui`已取消 ${'QC-EN-1'}`).toBe('Cancelled QC-EN-1');
    expect(uiText('需要面料QC权限')).toBe('Fabric QC permission required');
    expect(uiText('需要成衣QC权限')).toBe('Garment QC permission required');
    expect(uiText('已出结论，不能转交；需复验请追加报告')).toBe('Result already submitted; cannot transfer. Add a re-inspection report if needed.');
    expect(uiText('已出结论，不能改期；需复验请追加报告')).toBe('Result already submitted; cannot reschedule. Add a re-inspection report if needed.');

    // 2) Disposed incoming batch: real DOM reason with zero CJK
    render('qc-en-disposed');
    detail = host.querySelector('[data-qc-detail="qc-en-disposed"]')!;
    expect(detail.textContent).toContain('This batch has already been disposed of');
    expect(detail.textContent).not.toMatch(HAS_ZH);
    expect(detail.textContent).not.toMatch(HAS_FW_PAREN);

    // 3) Claimed by another QC: claimReason, reportReason, handoverReason (zero CJK, zero fullwidth parens)
    render('qc-en-other');
    detail = host.querySelector('[data-qc-detail="qc-en-other"]')!;
    expect(detail.textContent).toContain('Claimed by QC Bob');
    expect(detail.textContent).toContain('Only the assigned QC (QC Bob) can submit');
    expect(detail.textContent).toContain('Only the assigned QC (QC Bob) can transfer');
    expect(detail.textContent).toContain('Only the assigned QC (QC Bob) can reschedule');
    expect(detail.textContent).not.toMatch(HAS_ZH);
    expect(detail.textContent).not.toMatch(HAS_FW_PAREN);

    // 4) Reported AQL + 4-point inspection (singular "1 roll") + garmentChecks + fabricMeasurements (zero CJK, zero fullwidth parens)
    render('qc-en-done');
    const reportEl = host.querySelector('[data-qc-report="rep-en-aql"]')!;
    expect(reportEl.textContent).toContain('Lot 100 pcs · Inspected 20 pcs (required 20 pcs)');
    expect(reportEl.textContent).toContain('Critical 0 · Major 1 (Ac 1) · Minor 2 (Ac 2)');
    expect(reportEl.textContent).toContain('1 roll · 100 yd · 6.2 pts/100 sq yd (limit 40)');
    expect(reportEl.textContent).toContain('Sampling result');
    expect(reportEl.textContent).toContain('Inspection result');
    expect(reportEl.textContent).toContain('Inspected dye lots');
    expect(reportEl.textContent).toContain('Shade variation');
    expect(reportEl.textContent).toContain('Care label / hangtag');
    expect(reportEl.textContent).toContain('Test property');
    expect(reportEl.textContent).toContain('Measured value');
    expect(reportEl.textContent).not.toMatch(HAS_ZH);
    expect(reportEl.textContent).not.toMatch(HAS_FW_PAREN);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W144: locks opened expectedRevision on transfer, incoming.close, patrol, cancel; preserves on retry; omits missing revision', async () => {
  const s = store.state!;
  s.members = [{ userId: 'qc-b', name: 'QC乙' } as any];
  s.fulfillment.qcTasks.push(
    task('w144-tr', { code: 'QC-TR', state: 'working', assigneeId: 'qc-a', assignee: 'QC甲' }),
    task('w144-iqc', { code: 'QC-IQC', kind: 'incoming', state: 'reported', reportIds: ['r-iqc'], incoming: { receiptId: 'rec-1', name: '面料', quantity: 10, unit: '米' } as any }),
    task('w144-can', { code: 'QC-CAN', state: 'pending', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' } }),
  );
  s.fulfillment.qcReports.push({ id: 'r-iqc', taskId: 'w144-iqc', report: 'IQC-W144', result: 'pass', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-13T10:00:00Z' } as any);
  s.orders.push({ id: 'o-patrol', code: 'SO-P', type: 'garment', customerId: 'c', customer: 'Cedar' } as any);
  s.productions.push({ id: 'p-patrol', code: 'PR-P', orderId: 'o-patrol', lineId: 'l-p', order: 'SO-P', name: '大衣', factory: '华美', qty: 100, due: '2026-12-01', pct: 0, img: '', col: 'doing' } as any);
  s.fulfillment.productionFacts.push({ productionId: 'p-patrol', sizes: [], revision: 1, release: { at: '2026-10-10T00:00:00Z', actor: '业务', note: '已放行' } } as any);
  store.workspace = { id: 'w144-ws', revision: 4 } as any;

  // transfer: open at 4, bg advances to 9, fail once, retry -> both send 4
  store.run.mockRejectedValueOnce(new Error('409 conflict'));
  store.run.mockResolvedValueOnce({ result: {} });
  render('w144-tr');
  await click(getByRole(host.querySelector('[data-qc-detail="w144-tr"]') as HTMLElement, 'button', { name: '转交' }));
  const trDialog = getByRole(document.body, 'dialog', { name: '转交 QC-TR' });
  choose(getByRole(trDialog, 'combobox', { name: '接收QC' }) as HTMLSelectElement, 'qc-b');
  typeInto(getByRole(trDialog, 'textbox', { name: '转交原因' }) as HTMLTextAreaElement, '现场切换');
  store.workspace = { id: 'w144-ws', revision: 9 } as any;
  render('w144-tr');
  await click(getByRole(trDialog, 'button', { name: '转交' }));
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'fulfillment.qc.transfer' }), { expectedRevision: 4 });
  await click(getByRole(trDialog, 'button', { name: '转交' }));
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'fulfillment.qc.transfer' }), { expectedRevision: 4 });

  // incoming.close: open at 9, bg advances to 12 -> sends 9
  store.run.mockReset(); store.run.mockResolvedValueOnce({ result: {} });
  render('w144-iqc');
  await click(getByRole(host, 'button', { name: '放行入库' }));
  const iqcDialog = getByRole(document.body, 'dialog', { name: '放行入库' });
  typeInto(getByRole(iqcDialog, 'textbox', { name: '放行依据' }) as HTMLTextAreaElement, '检验合格');
  store.workspace = { id: 'w144-ws', revision: 12 } as any;
  render('w144-iqc');
  await click(getByRole(iqcDialog, 'button', { name: '放行' }));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'fulfillment.qc.incoming.close' }), { expectedRevision: 9 });

  // patrol: open at 12, bg advances to 15 -> sends 12
  store.run.mockReset(); store.run.mockResolvedValueOnce({ result: { id: 'pat-new' } });
  render('w144-tr', 'list');
  await click(getByRole(host, 'button', { name: '新建巡检' }));
  const patrolDialog = getByRole(document.body, 'dialog', { name: '新建巡检' });
  choose(getByRole(patrolDialog, 'combobox', { name: '生产分支' }) as HTMLSelectElement, 'p-patrol');
  choose(getByRole(patrolDialog, 'combobox', { name: '巡检目的' }) as HTMLSelectElement, '中期巡检');
  typeInto(getByRole(patrolDialog, 'textbox', { name: '检查地点' }) as HTMLInputElement, '车间 A');
  store.workspace = { id: 'w144-ws', revision: 15 } as any;
  render('w144-tr', 'list');
  await click(getByRole(patrolDialog, 'button', { name: '新建巡检' }));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'fulfillment.qc.patrol' }), { expectedRevision: 12 });

  // cancel: open at 15, bg advances to 18 -> sends 15
  store.run.mockReset(); store.run.mockResolvedValueOnce({ result: {} });
  render('w144-can');
  await click(getByRole(host, 'button', { name: '取消 QC 任务' }));
  const canDialog = getByRole(document.body, 'dialog', { name: '取消 QC 任务 · QC-CAN' });
  store.workspace = { id: 'w144-ws', revision: 18 } as any;
  render('w144-can');
  await click(getByRole(canDialog, 'button', { name: '确认取消' }));
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'fulfillment.qc.cancel' }), { expectedRevision: 15 });

  // missing revision must NOT be coerced to 0
  store.run.mockReset(); store.run.mockResolvedValueOnce({ result: {} });
  store.workspace = { id: 'w144-ws' } as any;
  act(() => root.unmount());
  root = createRoot(host);
  render('w144-can');
  await click(getByRole(host, 'button', { name: '取消 QC 任务' }));
  const canLegacyDialog = getByRole(document.body, 'dialog', { name: '取消 QC 任务 · QC-CAN' });
  await click(getByRole(canLegacyDialog, 'button', { name: '确认取消' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run.mock.calls[0]).toHaveLength(1);
});

it('W144 R2: claim omits options on missing revision and scope switch A->B->A closes dialogs/report editor and resets lock', async () => {
  const s = store.state!;
  s.fulfillment.qcTasks.push(
    task('w144-r2-claim', { code: 'QC-R2C', state: 'pending', domain: 'garment' }),
    task('w144-r2-rep', { code: 'QC-R2R', state: 'working', domain: 'garment', assigneeId: 'qc-a', assignee: 'QC甲' }),
  );

  // 1. claim with missing revision MUST call run(cmd) with single argument (never { expectedRevision: 0 })
  store.workspace = { id: 'ws-a' } as any;
  store.run.mockReset();
  store.run.mockResolvedValueOnce({ result: {} });
  render('w144-r2-claim');
  await click(getByRole(host, 'button', { name: '认领任务' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run.mock.calls[0]).toHaveLength(1);
  expect(store.run).toHaveBeenCalledWith({ type: 'fulfillment.qc.claim', payload: { id: 'w144-r2-claim', domain: 'garment' } });

  // 2. Scope switch A -> B closes open report editor and dialog; A -> B -> A does not retain stale dialog
  store.workspace = { id: 'ws-a', revision: 3 } as any;
  render('w144-r2-rep');
  await click(getByRole(host, 'button', { name: '提交 / 追加复验报告' }));
  expect(host.textContent).toContain('提交专业QC报告');

  store.workspace = { id: 'ws-b', revision: 1 } as any;
  render('w144-r2-rep');
  expect(host.textContent).not.toContain('提交专业QC报告');

  // Switch back to ws-a: report editor stays closed
  store.workspace = { id: 'ws-a', revision: 3 } as any;
  render('w144-r2-rep');
  expect(host.textContent).not.toContain('提交专业QC报告');

  // 3. Scope switch A -> B clears in-flight busy/actionLock so B can immediately act
  let rejectPending!: (err: unknown) => void;
  store.run.mockReset();
  store.run.mockImplementationOnce(() => new Promise((_, reject) => { rejectPending = reject; }));
  store.run.mockResolvedValueOnce({ result: {} });
  render('w144-r2-claim');
  await act(async () => { getByRole(host, 'button', { name: '认领任务' }).click(); });
  expect(store.run).toHaveBeenCalledTimes(1);
  store.workspace = { id: 'ws-b', revision: 2 } as any;
  render('w144-r2-claim');
  const claimBtnB = getByRole(host, 'button', { name: '认领任务' }) as HTMLButtonElement;
  expect(claimBtnB.disabled).toBe(false);
  await click(claimBtnB);
  expect(store.run).toHaveBeenCalledTimes(2);
  expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'fulfillment.qc.claim' }), { expectedRevision: 2 });
  await act(async () => { rejectPending(new Error('stale A error')); });
  expect(host.textContent).not.toContain('stale A error');
});

it('W145-C: QcDispositionPanel locks open-time expectedRevision (including 0), retains it on failure, omits for legacy mocks without revision, closes on scope switch, and handles missing session safely', async () => {
  session.id = 'sales';
  store.state!.orders.push({ id: 'o-opt', code: 'SO-OPT', type: 'garment', ownerId: 'sales' } as any);
  store.state!.orderLines.push({ id: 'l-opt', orderId: 'o-opt', name: '外套', style: 'CT-OPT', unit: '件', qty: 10 } as any);
  store.state!.productions.push({ id: 'prod-opt', code: 'FUL-OPT', orderId: 'o-opt', lineId: 'l-opt', order: 'SO-OPT', name: '外套', factory: '华美制衣', qty: 10, due: '2026-10-30', pct: 100, img: 'coat', col: 'qc' } as any);
  store.state!.fulfillment.qcReports.push({ id: 'r-opt', taskId: 'opt-1', result: 'reject', report: 'PQC-OPT', opinion: '疵点', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-13T09:00:00Z' } as any);
  store.state!.fulfillment.qcTasks.push(task('opt-1', { kind: 'production', source: { kind: 'orderLine', orderId: 'o-opt', lineId: 'l-opt', productionId: 'prod-opt' }, state: 'blocked', reportIds: ['r-opt'] }));

  // 1) Open at revision 0, fail while workspace bumps to 5, retry retains revision 0 and keeps dialog open
  store.workspace = { id: 'space-a', revision: 0 };
  render('opt-1');
  await click(getByRole(host, 'button', { name: '选择处置方式' }));
  let dialog = getByRole(document.body, 'dialog', { name: '不合格处置' });
  typeInto(within(dialog).getByRole('textbox', { name: '处置说明' }) as HTMLTextAreaElement, '第一次返修');
  store.run.mockRejectedValueOnce(new Error('版本冲突'));
  await click(within(dialog).getByRole('button', { name: '保存' }));
  expect(store.run).toHaveBeenLastCalledWith({ type: 'fulfillment.qc.dispose', payload: expect.objectContaining({ id: 'opt-1', kind: 'rework', note: '第一次返修' }) }, { expectedRevision: 0 });
  expect(dialog.textContent).toContain('版本冲突');
  store.workspace = { id: 'space-a', revision: 5 };
  render('opt-1');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(within(dialog).getByRole('button', { name: '保存' }));
  expect(store.run).toHaveBeenLastCalledWith({ type: 'fulfillment.qc.dispose', payload: expect.objectContaining({ id: 'opt-1', kind: 'rework', note: '第一次返修' }) }, { expectedRevision: 0 });
  expect(queryByRole(document.body, 'dialog', { name: '不合格处置' })).toBeNull();

  // 2) Switching workspace id closes dialog and ignores stale in-flight rejection
  await click(getByRole(host, 'button', { name: '选择处置方式' }));
  dialog = getByRole(document.body, 'dialog', { name: '不合格处置' });
  typeInto(within(dialog).getByRole('textbox', { name: '处置说明' }) as HTMLTextAreaElement, '旧空间提交');
  let rejectOld!: (err: Error) => void;
  store.run.mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject; }));
  await click(within(dialog).getByRole('button', { name: '保存' }));
  store.workspace = { id: 'space-b', revision: 9 };
  render('opt-1');
  expect(queryByRole(document.body, 'dialog', { name: '不合格处置' })).toBeNull();
  await act(async () => { rejectOld(new Error('旧空间错误')); await Promise.resolve(); });
  expect(document.body.textContent).not.toContain('旧空间错误');

  // 3) Switching sessionKey closes dialog immediately
  await click(getByRole(host, 'button', { name: '选择处置方式' }));
  expect(getByRole(document.body, 'dialog', { name: '不合格处置' })).toBeTruthy();
  session.sessionKey = 's-2';
  render('opt-1');
  expect(queryByRole(document.body, 'dialog', { name: '不合格处置' })).toBeNull();

  // 4) Legacy mock without revision omits expectedRevision; null optional session falls back safely
  session.nullable = true;
  store.workspace = { id: 'space-b' } as any;
  store.run.mockClear();
  render('opt-1');
  await click(getByRole(host, 'button', { name: '选择处置方式' }));
  dialog = getByRole(document.body, 'dialog', { name: '不合格处置' });
  typeInto(within(dialog).getByRole('textbox', { name: '处置说明' }) as HTMLTextAreaElement, '无版本旧夹具');
  await click(within(dialog).getByRole('button', { name: '保存' }));
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run.mock.calls[0].length).toBe(1);
  expect(store.run.mock.calls[0][0]).toEqual({ type: 'fulfillment.qc.dispose', payload: expect.objectContaining({ id: 'opt-1', kind: 'rework', note: '无版本旧夹具' }) });
});

it('W168: translates developmentIncoming source label and keeps manual business source labels verbatim in en-US', async () => {
  store.state!.devs.push({ id: 'dev-w168', code: 'DEV-W168', name: '来样开发案' } as any);
  store.state!.fulfillment.qcTasks.push(
    task('qc-w168-incoming', {
      code: 'QC-W168-IN',
      kind: 'sample',
      state: 'working',
      assignee: 'QC甲',
      assigneeId: 'qc-a',
      source: { kind: 'developmentIncoming', devId: 'dev-w168', receiptId: 'rec-w168' } as any,
    }),
    task('qc-w168-manual', {
      code: 'QC-W168-MN',
      kind: 'sample',
      state: 'working',
      assignee: 'QC甲',
      assigneeId: 'qc-a',
      source: { kind: 'manual', description: '财务报表' } as any,
    }),
    task('qc-w168-collide', {
      code: 'QC-W168-CL',
      kind: 'sample',
      state: 'working',
      assignee: 'QC甲',
      assigneeId: 'qc-a',
      source: { kind: 'manual', description: '确认关闭' } as any,
    }),
    task('qc-w168-perm', {
      code: 'QC-W168-PM',
      kind: 'sample',
      state: 'working',
      assignee: 'QC甲',
      assigneeId: 'qc-a',
      source: { kind: 'manual', description: '权限' } as any,
    }),
  );
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });

    // 1) developmentIncoming -> translated in both PageHeader description (:899) and side card (:965)
    render('qc-w168-incoming');
    await click(getByRole(host, 'button', { name: 'Submit / add re-inspection report' }));
    const incomingHeader = host.querySelector('.mist-page-head')?.textContent || '';
    const incomingNote = [...host.querySelectorAll('.mist-note')].map(el => el.textContent || '').join('\n');
    expect(incomingHeader).toContain('QC-W168-IN · Incoming dev sample · DEV-W168');
    expect(incomingNote).toContain('Incoming dev sample · DEV-W168');

    // 2) manual "财务报表" -> preserved verbatim in both places
    act(() => root.unmount());
    root = createRoot(host);
    render('qc-w168-manual');
    await click(getByRole(host, 'button', { name: 'Submit / add re-inspection report' }));
    const manualHeader = host.querySelector('.mist-page-head')?.textContent || '';
    const manualNote = [...host.querySelectorAll('.mist-note')].map(el => el.textContent || '').join('\n');
    expect(manualHeader).toContain('QC-W168-MN · 财务报表');
    expect(manualNote).toContain('财务报表');

    // 3) manual exact catalogue key "确认关闭" -> preserved verbatim (never hijacked to "Confirm close")
    act(() => root.unmount());
    root = createRoot(host);
    render('qc-w168-collide');
    await click(getByRole(host, 'button', { name: 'Submit / add re-inspection report' }));
    const collideHeader = host.querySelector('.mist-page-head')?.textContent || '';
    const collideNote = [...host.querySelectorAll('.mist-note')].map(el => el.textContent || '').join('\n');
    expect(collideHeader).toContain('QC-W168-CL · 确认关闭');
    expect(collideHeader).not.toContain('Confirm close');
    expect(collideNote).toContain('确认关闭');
    expect(collideNote).not.toContain('Confirm close');

    // 4) manual pattern-colliding key "权限" -> PageHeader description wrapped in <span> never hits "{0} · 权限" -> "{0} · Permissions"
    act(() => root.unmount());
    root = createRoot(host);
    render('qc-w168-perm');
    await click(getByRole(host, 'button', { name: 'Submit / add re-inspection report' }));
    const permHeader = host.querySelector('.mist-page-head')?.textContent || '';
    const permNote = [...host.querySelectorAll('.mist-note')].map(el => el.textContent || '').join('\n');
    expect(permHeader).toContain('QC-W168-PM · 权限');
    expect(permHeader).not.toContain('Permissions');
    expect(permNote).toContain('权限');
    expect(permNote).not.toContain('Permissions');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W4-C P1-4: guards QcReportEditor & QcDispositionPanel across sessionKey/task scope switches, suppresses stale download/save errors, restores unsaved guard on start(), and localizes validation', async () => {
  // 1) QcReportEditor: stale downloadFile rejection after scope change is suppressed & en-US validation is localized
  const t1 = task('qc-w4c-1', { kind: 'production', domain: 'garment', state: 'working', assignee: 'QC甲', assigneeId: 'qc-a', source: { kind: 'orderLine', orderId: 'o-w4c', lineId: 'l-w4c', productionId: 'p-w4c' } });
  const t2 = task('qc-w4c-2', { kind: 'production', domain: 'garment', state: 'blocked', assignee: 'QC甲', assigneeId: 'qc-a', reportIds: ['rep-w4c-2'], source: { kind: 'orderLine', orderId: 'o-w4c', lineId: 'l-w4c', productionId: 'p-w4c' } });
  store.state!.orders.push({ id: 'o-w4c', code: 'SO-W4C', type: 'garment', ownerId: 'qc-a' } as any);
  store.state!.orderLines.push({ id: 'l-w4c', orderId: 'o-w4c', name: '外套', unit: '件' } as any);
  store.state!.productions.push({ id: 'p-w4c', orderId: 'o-w4c', lineId: 'l-w4c', qty: 100 } as any);
  store.state!.fulfillment.productionFacts = [{ productionId: 'p-w4c', sizes: [{ size: 'M', quantity: 100 }] } as any];
  store.state!.fulfillment.qcTasks.push(t1, t2);
  store.state!.fulfillment.qcReports.push({ id: 'rep-w4c-2', taskId: 'qc-w4c-2', result: 'reject', report: 'R-2', opinion: '不合格', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-13T10:00:00Z' } as any);
  store.state!.files.push({ id: 'f-qc-1', name: 'evidence.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k/1', createdAt: '2026-10-13T10:00:00Z' });

  let rejectDownload!: (e: Error) => void;
  store.uploadFile.mockResolvedValueOnce(store.state!.files[0]);
  store.downloadFile.mockImplementationOnce(() => new Promise((_, rej) => { rejectDownload = rej; }));

  const { QcReportEditor } = await import('./QcWorkbenchPage');
  const renderEditor = (t: FulfillmentQcTask) => act(() => root.render(
    <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'qc-workbench', id: t.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
      <QcReportEditor task={t} onClose={vi.fn()} />
    </Nav.Provider></ToastProvider></MistRoot>,
  ));

  renderEditor(t1);
  // Upload file and click download, then switch sessionKey before download rejects
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => {
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'evidence.pdf', { type: 'application/pdf' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click(getByRole(host, 'button', { name: '下载' }));
  session.sessionKey = 's-next';
  renderEditor(t1);
  await act(async () => { rejectDownload(new Error('旧会话下载失败')); });
  expect(host.textContent).not.toContain('旧会话下载失败');

  // 2) QcDispositionPanel: scope switch calls release(), then start() restores guard; localized error in en-US
  act(() => root.unmount());
  root = createRoot(host);
  session.sessionKey = 's-disp-1';
  render('qc-w4c-2');
  await click(getByRole(host, 'button', { name: '选择处置方式' }));
  const dlg1 = getByRole(document.body, 'dialog', { name: '不合格处置' });
  typeInto(getByRole(dlg1, 'textbox', { name: '处置说明' }) as HTMLTextAreaElement, '修改草稿');
  // Trigger unsaved guard dialog by clicking Cancel
  await click(getByRole(dlg1, 'button', { name: '取消' }));
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();

  // Switch sessionKey -> releases & closes both dialogs cleanly
  session.sessionKey = 's-disp-2';
  render('qc-w4c-2');
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '不合格处置' })).toBeNull();

  // Reopen via start() -> unsaved guard must be restored so dirty edit blocks cancel again
  await click(getByRole(host, 'button', { name: '选择处置方式' }));
  const dlg2 = getByRole(document.body, 'dialog', { name: '不合格处置' });
  typeInto(getByRole(dlg2, 'textbox', { name: '处置说明' }) as HTMLTextAreaElement, '新会话草稿');
  await click(getByRole(dlg2, 'button', { name: '取消' }));
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click(getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '放弃更改离开' }));

  // Validation & fallback errors in en-US run through uiText (e.g. '报告未保存' -> 'Report not saved')
  try {
    await act(async () => { setInterfaceLanguage('en-US'); await ensureEnglishCatalogue(); });
    render('qc-w4c-2');
    await click(getByRole(host, 'button', { name: uiText('选择处置方式') }));
    const enDlg = getByRole(document.body, 'dialog', { name: uiText('不合格处置') });
    await click(getByRole(enDlg, 'button', { name: uiText('保存') }));
    expect(enDlg.textContent).toContain(uiText('处置尚未保存'));
    expect(enDlg.textContent).toContain(uiText('请填写处置说明'));
    expect(uiText('报告未保存')).toBe('Report not saved');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W5-C: offers downstream shipment jump on passed production and released incoming QC tasks when shipments:read is granted', async () => {
  const s = store.state!;
  s.orders.push(
    { id: 'o-qc-exp', code: 'SO-QC-EXP', type: 'garment', customerId: 'c-exp', customer: '海外甲', currency: 'USD', ownerId: 'sales', governance: { status: 'approved', contract: { kind: 'external' } } } as any,
    { id: 'o-qc-dom', code: 'SO-QC-DOM', type: 'garment', tradeScope: 'domestic', customerId: 'c-dom', customer: '内销乙', currency: 'CNY', ownerId: 'sales', governance: { status: 'approved', contract: { kind: 'external' } } } as any,
  );
  s.orderLines.push(
    { id: 'l-qc-exp', orderId: 'o-qc-exp', name: '外套', style: 'EX-1', img: 'coat', qty: 100, unit: '件', price: 10, made: 100, qc: 100 } as any,
    { id: 'l-qc-dom', orderId: 'o-qc-dom', name: '衬衫', style: 'DM-1', img: 'coat', qty: 50, unit: '件', price: 50, made: 50, qc: 50 } as any,
  );
  s.productions.push({ id: 'p-qc-exp', code: 'PR-QC-EXP', orderId: 'o-qc-exp', lineId: 'l-qc-exp', factory: '合成工厂', qty: 100, pct: 100, col: 'done', due: '2026-10-30' } as any);
  s.fulfillment.productionFacts = [
    ...(s.fulfillment.productionFacts ?? []),
    { productionId: 'p-qc-exp', sizes: [{ size: 'M', quantity: 100 }], completion: { quantity: 100, date: '2026-10-11', evidence: '已完工', actor: '业务', at: '2026-10-11T00:00:00Z', sizeQuantities: [{ size: 'M', quantity: 100 }] } } as any,
  ];
  s.fulfillment.qcReports.push(
    { id: 'rep-prod-ok', taskId: 'qc-prod-ok', scopeRevision: 1, result: 'pass', report: 'OK', opinion: '合格', measurements: [], sizeChecks: [{ size: 'M', checkedQuantity: 20, result: 'pass', note: '合格' }], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-12T00:00:00Z' } as any,
    { id: 'rep-iqc-ok', taskId: 'qc-iqc-ok', result: 'pass', report: 'OK', opinion: '来料合格', measurements: [], fileIds: [], reviewer: 'QC甲', reviewedAt: '2026-10-12T00:00:00Z' } as any,
  );
  s.fulfillment.qcTasks.push(
    task('qc-prod-ok', { kind: 'production', source: { kind: 'orderLine', orderId: 'o-qc-exp', lineId: 'l-qc-exp', productionId: 'p-qc-exp' }, state: 'reported', reportIds: ['rep-prod-ok'] }),
    task('qc-iqc-ok', { kind: 'incoming', source: { kind: 'orderLine', orderId: 'o-qc-dom', lineId: 'l-qc-dom' }, incoming: { receiptId: 'r-ok', stockId: 'stk-ok', quantity: 50, unit: '件', name: '衬衫', releasedAt: '2026-10-12T02:00:00Z', releasedBy: '仓库' }, state: 'reported', reportIds: ['rep-iqc-ok'] }),
  );

  // 1) Export production QC passed -> 排入出运计划
  render('qc-prod-ok');
  go.mockClear();
  await click(getByRole(host, 'button', { name: '排入出运计划' }));
  expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'plans', customerId: 'c-exp', orderLineId: 'l-qc-exp', productionId: 'p-qc-exp' });

  // 2) Domestic incoming QC released -> 安排发货
  render('qc-iqc-ok');
  go.mockClear();
  await click(getByRole(host, 'button', { name: '安排发货' }));
  expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'order:o-qc-dom', customerId: 'c-dom', orderLineId: 'l-qc-dom' });

  // 3) Without shipments:read -> hidden
  session.denied.add('shipments:read');
  render('qc-prod-ok');
  expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();
  session.denied.delete('shipments:read');

  // 4) Held production branch hides shipment button
  const factRow = s.fulfillment.productionFacts!.find(f => f.productionId === 'p-qc-exp') as any;
  factRow.hold = { category: 'quality', reason: '暂停核验', actor: '业务', at: '2026-10-12T03:00:00Z' };
  render('qc-prod-ok');
  expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();
  delete factRow.hold;

  // 5) Once order line is fully departed -> hidden
  s.fulfillment.shipments.push({ id: 'shp-done', code: 'SHP-DONE', state: 'departed', lines: [{ orderId: 'o-qc-exp', lineId: 'l-qc-exp', quantity: 100 }] } as any);
  render('qc-prod-ok');
  expect(queryByRole(host, 'button', { name: '排入出运计划' })).toBeNull();
});
