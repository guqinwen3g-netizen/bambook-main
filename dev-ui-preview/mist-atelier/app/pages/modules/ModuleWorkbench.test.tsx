// @vitest-environment jsdom
import React,{act} from 'react';
import {readFileSync} from 'node:fs';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {getAllByRole,getByRole,queryByRole,getByText,getAllByText,queryByText} from '@testing-library/dom';
import {Button,Card,MistRoot,ToastProvider,type Column} from '../../../../../components/mist';
import {readDevice,writeDevice} from '../../runtime/devicePreferences';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {MistPresentedErrorContext} from '../../runtime/errorPresentation';
import {ModuleWorkbench,buildModuleXlsxFile,ModuleEditorDialog,ModuleEditorPage,moduleEditorSections,moduleVisibleFields,type ModuleEditorSpec} from './ModuleWorkbench';

const bridge=vi.hoisted(()=>({workspace:null as any,route:{view:'test-ledger'} as any,go:vi.fn()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>bridge.workspace}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({status:'authenticated',sessionKey:'test-session',user:{id:'test-user'},hasPermission:()=>true,canAccessView:()=>true}); return { useMistSession, useOptionalMistSession: useMistSession }; });
vi.mock('../../nav',()=>({useNav:()=>({route:bridge.route,go:bridge.go})}));

type Row={id:string;name:string;detail:string};
const rows:Row[]=[{id:'row-a',name:'记录甲',detail:'仅属于甲的业务依据'},{id:'row-b',name:'记录乙',detail:'仅属于乙的业务依据'}];
const columns:Column<Row>[]=[{key:'name',header:'业务记录',render:row=>row.name}];
let host:HTMLDivElement,root:Root|undefined;
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;bridge.route={view:'test-ledger'};bridge.go.mockReset();bridge.workspace={state:{files:[]},loading:false,saving:false,pending:null,pendingCreate:null,error:'',refresh:vi.fn(),run:vi.fn()};});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();});

function editor(submit:ModuleEditorSpec['submit']=vi.fn(async(_values:any)=>({id:'saved'})),name='初始业务'):ModuleEditorSpec{return{
  title:'创建业务记录',submit,submitLabel:'确认创建',
  fields:[
    {key:'name',label:'业务名称',required:true},
    {key:'quantity',label:'业务数量',type:'number',required:true,min:0.1,step:0.1},
    {key:'category',label:'所属分组',type:'select',required:true,options:[{value:'blue',label:'蓝组'},{value:'green',label:'绿组'}]},
    {key:'due',label:'业务日期',type:'date',required:true},
    {key:'note',label:'补充说明',type:'textarea'},
    {key:'active',label:'当前有效',type:'checkbox'},
    {key:'source',label:'来源依据',required:true},
  ],initialValues:{name,quantity:'2.5',category:'blue',due:'2026-10-13',note:'原始说明',active:true,source:'原始凭据'},
};}
function tree(spec?:ModuleEditorSpec,edit?:(row:Row)=>ModuleEditorSpec|undefined,exportRows?:(filtered:Row[])=>void,preview=false){return <React.StrictMode><MistRoot theme="light"><ToastProvider><ModuleWorkbench title="业务台账" rows={rows} columns={columns} create={spec} edit={edit} exportRows={exportRows} preview={preview} detail={row=><p data-testid="exact-detail">{row.detail}</p>} rowActions={[{label:'执行当前记录',run:row=>bridge.workspace.run(row.id)}]}/></ToastProvider></MistRoot></React.StrictMode>; }
async function mount(spec?:ModuleEditorSpec,edit?:(row:Row)=>ModuleEditorSpec|undefined,exportRows?:(filtered:Row[])=>void,preview=false){host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(tree(spec,edit,exportRows,preview)));}
function recordDetailPage(){return getByRole(document.body,'heading',{name:'业务台账详情'}).closest<HTMLElement>('.mist-page')!;}
it.each([true,false])('keeps missing workspace data distinct from an empty ledger and blocks dependent actions (loading %s)',async loading=>{
 bridge.workspace.state=null;bridge.workspace.loading=loading;bridge.workspace.error=loading?'':'服务读取失败';const submit=vi.fn(),exportRows=vi.fn();await mount(editor(submit),undefined,exportRows);
 expect((getByRole(host,'button',{name:'新建',exact:true})as HTMLButtonElement).disabled).toBe(true);expect((getByRole(host,'button',{name:'导出',exact:true})as HTMLButtonElement).disabled).toBe(true);expect(queryByRole(host,'table',{name:'业务台账'})).toBeNull();expect(host.textContent).not.toContain('0 条记录');expect(host.textContent).not.toContain('还没有业务台账记录');
 bridge.workspace.state={files:[]};bridge.workspace.loading=false;bridge.workspace.error='';await act(async()=>root!.render(tree(editor(submit),undefined,exportRows)));expect(getByRole(host,'table',{name:'业务台账'})).toBeTruthy();expect(host.textContent).toContain('记录甲');expect((getByRole(host,'button',{name:'新建',exact:true})as HTMLButtonElement).disabled).toBe(false);expect(submit).not.toHaveBeenCalled();expect(exportRows).not.toHaveBeenCalled();
});
it('does not identify a supplied old record as a current detail before its workspace is read',async()=>{
 bridge.workspace.state=null;bridge.workspace.error='服务读取失败';bridge.route={view:'test-ledger',id:'row-a'};await mount();expect(host.textContent).not.toContain('记录甲');expect(host.textContent).not.toContain('未找到这条记录');expect(host.querySelector('[data-testid="exact-detail"]')).toBeNull();expect(queryByRole(host,'button',{name:'执行当前记录',exact:true})).toBeNull();
});
it('locks both create entries on a known empty ledger while another operation is saving, and during refresh',async()=>{
 const spec=editor(),empty=()=><MistRoot><ToastProvider><ModuleWorkbench title="业务台账" rows={[]} columns={columns} create={spec}/></ToastProvider></MistRoot>;bridge.workspace.saving=true;await mount();await act(async()=>root!.render(empty()));expect(getAllByRole(host,'button',{name:'新建',exact:true})).toHaveLength(2);expect(getAllByRole(host,'button',{name:'新建',exact:true}).every(button=>(button as HTMLButtonElement).disabled)).toBe(true);bridge.workspace.saving=false;bridge.workspace.loading=true;await act(async()=>root!.render(empty()));expect(getAllByRole(host,'button',{name:'新建',exact:true}).every(button=>(button as HTMLButtonElement).disabled)).toBe(true);bridge.workspace.loading=false;await act(async()=>root!.render(empty()));expect(getAllByRole(host,'button',{name:'新建',exact:true}).every(button=>!(button as HTMLButtonElement).disabled)).toBe(true);
});
async function click(name:string){await act(async()=>getByRole(document.body,'button',{name}).click());}
async function fill(name:string,value:string,role:'textbox'|'spinbutton'|'combobox'='textbox'){const input=getByRole(document.body,role,{name}) as HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement;await act(async()=>{const prototype=input.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:input.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}));});return input;}
async function confirmStep(){await click('新建');await click('下一步');await click('下一步');expect(getByRole(document.body,'button',{name:'确认创建'})).toBeTruthy();}

it('clears a no-result search without losing the exact selected business record or executing a command',async()=>{
 bridge.route={view:'test-ledger',id:'row-a'};await mount(undefined,undefined,undefined,true);
 await fill('搜索业务台账','ZXQ-NOMATCH');expect(getByText(document.body,'没有匹配的记录')).toBeTruthy();
 expect(document.querySelector('[data-testid="exact-detail"]')?.textContent).toBe(rows[0].detail);
 await click('清除筛选');expect((getByRole(document.body,'textbox',{name:'搜索业务台账'})as HTMLInputElement).value).toBe('');
 expect(getByText(document.body,'记录乙')).toBeTruthy();expect(document.querySelector('[data-testid="exact-detail"]')?.textContent).toBe(rows[0].detail);
 expect(bridge.workspace.run).not.toHaveBeenCalled();expect(bridge.go).not.toHaveBeenCalled();
});

it('restores parent filters and the first page together while retaining an out-of-filter selected original',async()=>{
 const all=[rows[0],...Array.from({length:25},(_,i)=>({id:'extra-'+i,name:'记录'+i,detail:'原始依据'+i}))],cleared=vi.fn();
 function List(){const[hidden,setHidden]=React.useState(false);return <ModuleWorkbench title="业务台账" rows={hidden?[]:all} allRows={all} columns={columns} preview
  detail={row=><p data-testid="exact-detail">{row.detail}</p>} filtersActive={hidden} onClearFilters={()=>{cleared();setHidden(false);}}
  toolbar={<Button onClick={()=>setHidden(true)}>外部筛选</Button>}/>;}
 bridge.route={view:'test-ledger',id:'row-a'};host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<MistRoot><ToastProvider><List/></ToastProvider></MistRoot>));await click('下一页');expect(getByText(document.body,'2 / 3')).toBeTruthy();
 await click('外部筛选');expect(document.querySelector('[data-testid="exact-detail"]')?.textContent).toBe(rows[0].detail);
 await click('清除筛选');expect(cleared).toHaveBeenCalledTimes(1);expect(getByText(document.body,'1 / 3')).toBeTruthy();
 expect(document.querySelector('[data-testid="exact-detail"]')?.textContent).toBe(rows[0].detail);expect(bridge.workspace.run).not.toHaveBeenCalled();expect(bridge.go).not.toHaveBeenCalled();
});

describe('ModuleWorkbench real Mist T9 workflow',()=>{
  it('closes a successfully saved long form under React StrictMode',async()=>{const submit=vi.fn(async(_values:any)=>({id:'saved'}));await mount(editor(submit));await confirmStep();await click('确认创建');expect(submit).toHaveBeenCalledTimes(1);expect(submit).toHaveBeenCalledWith({name:'初始业务',quantity:2.5,category:'blue',due:'2026-10-13',note:'原始说明',active:true,source:'原始凭据'});expect(queryByRole(document.body,'heading',{name:'创建业务记录'})).toBeNull();expect(getByRole(document.body,'heading',{name:'业务台账'})).toBeTruthy();expect(getByText(document.body,'已保存',{exact:true})).toBeTruthy();});
  it('retains all changed values after a rejected save and permits a corrected retry',async()=>{const submit=vi.fn().mockRejectedValueOnce(new Error('服务端拒绝：版本冲突')).mockResolvedValueOnce({id:'saved'});await mount(editor(submit));await click('新建');await fill('业务名称','待保存的实际业务');await fill('业务数量','3.7','spinbutton');await fill('所属分组','green','combobox');await fill('补充说明','保留这段输入');await click('下一步');await fill('来源依据','更新后的原始凭据');await click('下一步');await click('确认创建');expect(getByText(document.body,'服务端拒绝：版本冲突')).toBeTruthy();expect(queryByText(document.body,'已保存',{exact:true})).toBeNull();await click('上一步');expect((getByRole(document.body,'textbox',{name:'来源依据'}) as HTMLInputElement).value).toBe('更新后的原始凭据');await click('上一步');expect((getByRole(document.body,'textbox',{name:'业务名称'}) as HTMLInputElement).value).toBe('待保存的实际业务');expect((getByRole(document.body,'spinbutton',{name:'业务数量'}) as HTMLInputElement).value).toBe('3.7');expect((getByRole(document.body,'textbox',{name:'补充说明'}) as HTMLTextAreaElement).value).toBe('保留这段输入');await click('下一步');await click('下一步');await click('确认创建');expect(submit).toHaveBeenCalledTimes(2);expect(queryByRole(document.body,'heading',{name:'创建业务记录'})).toBeNull();});
  it('blocks Next on required fields in each section without calling submit',async()=>{const spec=editor(undefined,'');spec.initialValues.source='';await mount(spec);await click('新建');await click('下一步');expect(getByText(document.body,'请填写业务名称')).toBeTruthy();expect(queryByRole(document.body,'textbox',{name:'来源依据'})).toBeNull();expect(spec.submit).not.toHaveBeenCalled();await fill('业务名称','补全的名称');await click('下一步');await click('下一步');expect(getByText(document.body,'请填写来源依据')).toBeTruthy();expect(queryByRole(document.body,'button',{name:'确认创建'})).toBeNull();expect(spec.submit).not.toHaveBeenCalled();});
  it('shows a human-readable confirmation summary for text, number, select and checkbox',async()=>{await mount(editor());await confirmStep();const summary=document.body;for(const value of ['初始业务','2.5','蓝组','2026-10-13','原始说明','是','原始凭据'])expect(getByText(summary,value,{exact:true})).toBeTruthy();expect(queryByRole(summary,'textbox',{name:'业务名称'})).toBeNull();expect(queryByText(summary,'blue',{exact:true})).toBeNull();});
  it('sends one submission when the confirm button is clicked twice before React flushes',async()=>{let finish!:(value:any)=>void;const submit=vi.fn(()=>new Promise(resolve=>{finish=resolve;}));await mount(editor(submit));await confirmStep();const button=getByRole(document.body,'button',{name:'确认创建'}) as HTMLButtonElement;await act(async()=>{button.click();button.click();});expect(submit).toHaveBeenCalledTimes(1);expect(button.disabled).toBe(true);await act(async()=>button.click());expect(submit).toHaveBeenCalledTimes(1);await act(async()=>finish({id:'saved'}));expect(queryByRole(document.body,'heading',{name:'创建业务记录'})).toBeNull();});
});

function conditionalEditor(submit=vi.fn(async(_values:any)=>({id:'saved'}))):ModuleEditorSpec{return{title:'处理方案',submit,submitLabel:'确认创建',fields:[
 {key:'kind',label:'处置方式',type:'select',required:true,options:[{value:'Repair',label:'返修'},{value:'Allowance',label:'折让'},{value:'Replace',label:'换货'}]},
 {key:'name',label:'处理记录',required:true},
 {key:'amount',label:'补偿金额',type:'number',required:true,min:0.01,when:{key:'kind',values:['Allowance']}},
 {key:'replacementSpec',label:'补发规格',required:true,when:{key:'kind',values:['Replace']}},
],initialValues:{id:'source-id',kind:'Repair',name:'来源已核实',amount:'not-a-number',replacementSpec:''}};}
describe('ModuleEditorDialog rejected save feedback',()=>{
 const refundSpec=(submit:ModuleEditorSpec['submit'],amount='91'):ModuleEditorSpec=>({title:'登记退款',submitLabel:'保存',submit,fields:[{key:'amount',label:'退款金额',type:'number',required:true},{key:'reference',label:'付款凭据',required:true}],initialValues:{amount,reference:'SIM-REFUND-90'}});
 const dialog=(spec:ModuleEditorSpec)=><React.StrictMode><MistRoot><ToastProvider><ModuleEditorDialog spec={spec} onClose={vi.fn()}/></ToastProvider></MistRoot></React.StrictMode>;
 it('shows one rejection inside the dialog, preserves input and removes it on cancel',async()=>{
  const message='退款超过贷项余额';let showGlobal!:(value:string)=>void,clearGlobal!:(value:string)=>void;
  bridge.workspace.dismissError=vi.fn((value:string)=>clearGlobal(value));
  const spec=refundSpec(vi.fn(async()=>{showGlobal(message);throw new Error(message);}));
  function Harness(){const[globalError,setGlobalError]=React.useState(''),[open,setOpen]=React.useState(true);showGlobal=setGlobalError;clearGlobal=value=>setGlobalError(current=>current===value?'':current);return <>{globalError&&<div data-global-error>{globalError}</div>}<ModuleEditorDialog spec={open?spec:null} onClose={()=>setOpen(false)}/></>;}
  host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<React.StrictMode><MistRoot><ToastProvider><Harness/></ToastProvider></MistRoot></React.StrictMode>));
  await click('保存');const panel=getByRole(document.body,'dialog',{name:'登记退款'});
  expect(getAllByText(document.body,message,{exact:true})).toHaveLength(1);expect(getByText(panel,message)).toBeTruthy();expect(host.querySelector('[data-global-error]')).toBeNull();
  expect((getByRole(panel,'spinbutton',{name:'退款金额'}) as HTMLInputElement).value).toBe('91');expect((getByRole(panel,'textbox',{name:'付款凭据'}) as HTMLInputElement).value).toBe('SIM-REFUND-90');
  await click('取消');expect(queryByRole(document.body,'dialog')).toBeNull();expect(queryByText(document.body,message)).toBeNull();
 });
 it('does not claim an error after the dialog has unmounted',async()=>{
  let reject!:(error:Error)=>void;const spec=refundSpec(()=>new Promise((_resolve,no)=>reject=no));bridge.workspace.dismissError=vi.fn();
  host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(dialog(spec)));await click('保存');await act(async()=>root!.render(<p>新页面读取失败</p>));await act(async()=>reject(new Error('旧退款失败')));
  expect(bridge.workspace.dismissError).not.toHaveBeenCalled();expect(getByText(host,'新页面读取失败')).toBeTruthy();
 });
 it('does not clear or decorate a replacement dialog with an earlier rejection',async()=>{
  let reject!:(error:Error)=>void;const old=refundSpec(()=>new Promise((_resolve,no)=>reject=no)),next=refundSpec(vi.fn(),'77');bridge.workspace.dismissError=vi.fn();
  host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(dialog(old)));await click('保存');await act(async()=>root!.render(dialog(next)));await act(async()=>reject(new Error('旧退款失败')));
  expect(bridge.workspace.dismissError).not.toHaveBeenCalled();expect(queryByText(document.body,'旧退款失败')).toBeNull();expect((getByRole(document.body,'spinbutton',{name:'退款金额'}) as HTMLInputElement).value).toBe('77');
 });
 it('marks ModuleEditorDialog primary submit button with data-ai-sensitive="true" while leaving cancel benign',async()=>{
  const spec=refundSpec(vi.fn(),'66');
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(dialog(spec)));
  const saveBtn=getByRole(document.body,'button',{name:'保存'});
  const cancelBtn=getByRole(document.body,'button',{name:'取消'});
  expect(saveBtn.getAttribute('data-ai-sensitive')).toBe('true');
  expect(cancelBtn.getAttribute('data-ai-sensitive')).toBeNull();
 });
});

describe('ModuleWorkbench applicable business fields',()=>{
 it('keeps an inapplicable field out of both explicit sections and fallbacks',()=>{const spec=conditionalEditor();spec.sections=[{id:'money',label:'款项',fields:['amount']}];expect(moduleVisibleFields(spec).map(f=>f.key)).toEqual(['kind','name']);expect(moduleEditorSections(spec).flatMap(g=>g.fields.map(f=>f.key))).toEqual(['kind','name']);expect(moduleVisibleFields(spec,{...spec.initialValues,kind:'Replace'}).map(f=>f.key)).toEqual(['kind','name','replacementSpec']);});
 it('does not validate or submit hidden required amounts in a short dialog, retaining source metadata',async()=>{
  const spec=conditionalEditor(),close=vi.fn();host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<MistRoot><ToastProvider><ModuleEditorDialog spec={spec} onClose={close}/></ToastProvider></MistRoot>));expect(queryByRole(document.body,'spinbutton',{name:'补偿金额'})).toBeNull();await click('确认创建');expect(spec.submit).toHaveBeenCalledWith({id:'source-id',kind:'Repair',name:'来源已核实'});expect(close).toHaveBeenCalledTimes(1);
 });
 it('shows and validates the selected kind fields and keeps hidden fields out of confirmation',async()=>{
  const spec=conditionalEditor();await mount(spec);await click('新建');await fill('处置方式','Replace','combobox');expect(getByRole(document.body,'textbox',{name:'补发规格'})).toBeTruthy();await click('下一步');expect(getByText(document.body,'请填写补发规格')).toBeTruthy();await fill('补发规格','同原件，M码');await click('下一步');expect(getByText(document.body,'同原件，M码')).toBeTruthy();expect(queryByText(document.body,'补偿金额',{exact:true})).toBeNull();await click('确认创建');expect(spec.submit).toHaveBeenCalledWith({id:'source-id',kind:'Replace',name:'来源已核实',replacementSpec:'同原件，M码'});
 });
 it('preserves input when switching back but never submits a hidden amount under another kind',async()=>{
  const spec=conditionalEditor();await mount(spec);await click('新建');await fill('处置方式','Allowance','combobox');await fill('补偿金额','50','spinbutton');await fill('处置方式','Repair','combobox');expect(queryByRole(document.body,'spinbutton',{name:'补偿金额'})).toBeNull();await fill('处置方式','Allowance','combobox');expect((getByRole(document.body,'spinbutton',{name:'补偿金额'}) as HTMLInputElement).value).toBe('50');await fill('处置方式','Repair','combobox');await click('下一步');await click('确认创建');expect(spec.submit).toHaveBeenCalledWith({id:'source-id',kind:'Repair',name:'来源已核实'});
 });
});

describe('ModuleWorkbench exact route identity',()=>{
  it('keeps the selected record name visible after its list is replaced by the full page',async()=>{bridge.route={view:'test-ledger',id:'row-b'};await mount();expect(getByText(recordDetailPage(),'记录乙',{exact:true})).toBeTruthy();});
  it('does not report a missing deep-linked record before workspace loading finishes',async()=>{
    bridge.route={view:'test-ledger',id:'not-loaded'};bridge.workspace.loading=true;await mount();
    expect(getByText(recordDetailPage(),'正在读取记录')).toBeTruthy();expect(queryByText(recordDetailPage(),'未找到这条记录')).toBeNull();
    bridge.workspace.loading=false;await act(async()=>root!.render(tree()));
    expect(getByText(recordDetailPage(),'未找到这条记录')).toBeTruthy();
  });
  it('resolves a changed route id in its first render without rendering the previous record',async()=>{
    const rendered:string[]=[];const render=()=> <React.StrictMode><MistRoot theme="light"><ToastProvider><ModuleWorkbench title="业务台账" rows={rows} columns={columns} detail={row=>{rendered.push(row.id);return <p>{row.detail}</p>;}}/></ToastProvider></MistRoot></React.StrictMode>;
    bridge.route={view:'test-ledger',id:'row-a'};host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(render()));
    rendered.length=0;bridge.route={view:'test-ledger',id:'row-b'};await act(async()=>root!.render(render()));
    expect(rendered.length).toBeGreaterThan(0);expect(rendered.every(id=>id==='row-b')).toBe(true);
  });
  it('does not show an Edit button when the selected row has no edit specification',async()=>{bridge.route={view:'test-ledger',id:'row-b'};const readonlyEdit=vi.fn((_row:Row)=>undefined);await mount(undefined,readonlyEdit);const page=recordDetailPage();expect(readonlyEdit).toHaveBeenCalledWith(rows[1]);expect(page.textContent).toContain('仅属于乙的业务依据');expect(queryByRole(page,'button',{name:'编辑'})).toBeNull();});
  it('opens the exact row on a full page, preserving its action identity without duplicate controls',async()=>{bridge.route={view:'test-ledger',id:'row-b',section:'source'};await mount();const page=recordDetailPage();expect(page.textContent).toContain('仅属于乙的业务依据');expect(page.textContent).not.toContain('仅属于甲的业务依据');expect(host.querySelector('[role="row"]')).toBeNull();expect(queryByRole(document.body,'dialog')).toBeNull();expect(document.body.querySelectorAll('[data-testid="exact-detail"]')).toHaveLength(1);await click('执行当前记录');expect(bridge.workspace.run).toHaveBeenCalledWith('row-b');});
  it('shows not-found for an invalid deep link rather than acting on the first row',async()=>{bridge.route={view:'test-ledger',id:'missing-record'};await mount();const page=recordDetailPage();expect(page.textContent).toContain('未找到这条记录');expect(page.textContent).not.toContain('仅属于甲的业务依据');expect(page.textContent).not.toContain('仅属于乙的业务依据');expect(queryByRole(page,'button',{name:'执行当前记录'})).toBeNull();expect(host.querySelector('[role="row"][data-selected="true"]')).toBeNull();expect(bridge.workspace.run).not.toHaveBeenCalled();});
  it('selects a clicked row and carries existing route context to navigation',async()=>{bridge.route={view:'test-ledger',section:'source',orderLineId:'line-1'};await mount();const row=[...host.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find(element=>element.textContent?.includes('记录乙'))!;await act(async()=>row.click());expect(bridge.go).toHaveBeenCalledWith('test-ledger','row-b',{section:'source',orderLineId:'line-1'});bridge.route={...bridge.route,id:'row-b'};await act(async()=>root!.render(tree()));expect(recordDetailPage().textContent).toContain('仅属于乙的业务依据');});
});

describe('ModuleWorkbench Mist quick preview and full detail',()=>{
  it('keeps the exact selected quick preview and opens its full page with every source key',async()=>{
    bridge.route={view:'test-ledger',id:'row-b',section:'shipment-source',customerId:'customer-a',productionId:'production-b',orderLineId:'line-c'};
    await mount(undefined,undefined,undefined,true);
    expect(queryByRole(document.body,'heading',{name:'业务台账详情'})).toBeNull();
    expect(getByText(host,'仅属于乙的业务依据')).toBeTruthy();
    expect(host.querySelector('[role="row"][data-selected="true"]')?.textContent).toContain('记录乙');
    await click('打开完整详情');
    const target={section:'shipment-source',customerId:'customer-a',productionId:'production-b',orderLineId:'line-c',detail:'full'};
    expect(bridge.go).toHaveBeenLastCalledWith('test-ledger','row-b',target);
    bridge.route={view:'test-ledger',id:'row-b',...target};await act(async()=>root!.render(tree(undefined,undefined,undefined,true)));
    expect(recordDetailPage().textContent).toContain('仅属于乙的业务依据');
    expect(queryByRole(document.body,'button',{name:'打开完整详情'})).toBeNull();
    expect(document.body.querySelectorAll('[data-testid="exact-detail"]')).toHaveLength(1);
    await click('执行当前记录');expect(bridge.workspace.run).toHaveBeenCalledWith('row-b');
    await click('返回业务台账');
    const {detail,...source}=target;expect(bridge.go).toHaveBeenLastCalledWith('test-ledger',undefined,source);
  });
  it('selects a previewed row in place without asking the shell to scroll back to the top',async()=>{
    bridge.route={view:'test-ledger',section:'source'};await mount(undefined,undefined,undefined,true);
    const row=[...host.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find(element=>element.textContent?.includes('记录乙'))!;await act(async()=>row.click());
    expect(bridge.go).toHaveBeenLastCalledWith('test-ledger','row-b',{section:'source'},{keepScroll:true});
    expect(host.querySelector('aside.mist-preview')).not.toBeNull();
  });
  it('preserves the list query through quick preview, full detail and the return path',async()=>{
    await mount(undefined,undefined,undefined,true);await fill('搜索业务台账','乙');
    bridge.route={view:'test-ledger',id:'row-b'};await act(async()=>root!.render(tree(undefined,undefined,undefined,true)));
    await click('打开完整详情');bridge.route={view:'test-ledger',id:'row-b',detail:'full'};await act(async()=>root!.render(tree(undefined,undefined,undefined,true)));
    await click('返回业务台账');bridge.route={view:'test-ledger'};await act(async()=>root!.render(tree(undefined,undefined,undefined,true)));
    expect((getByRole(host,'textbox',{name:'搜索业务台账'}) as HTMLInputElement).value).toBe('乙');
    expect(queryByRole(document.body,'button',{name:'打开完整详情'})).toBeNull();
  });
  it('renders a long editor exclusively and returns to the same full record after cancel',async()=>{
    bridge.route={view:'test-ledger',id:'row-b',detail:'full'};const edit=()=>editor();await mount(undefined,edit,undefined,true);
    await click('编辑');expect(queryByRole(document.body,'heading',{name:'业务台账详情'})).toBeNull();
    expect(getByRole(document.body,'heading',{name:'创建业务记录'})).toBeTruthy();expect(queryByRole(document.body,'button',{name:'执行当前记录'})).toBeNull();
    await click('返回列表');expect(recordDetailPage().textContent).toContain('仅属于乙的业务依据');
  });
});

describe('ModuleWorkbench detail section spacing',()=>{
  it('uses the parent stack gap once while preserving nested section margins and padding',()=>{
    const stylesheet=document.createElement('style');
    stylesheet.textContent=readFileSync('styles/mist/patterns.css','utf8')+'\n.mist-section { margin-bottom: 18px; }';
    document.head.append(stylesheet);
    host=document.createElement('div');
    host.innerHTML='<section class="mist-section" data-outside></section><div data-module-detail><section class="mist-section" data-direct style="padding:12px"><section class="mist-section" data-nested></section></section></div>';
    document.body.append(host);
    try{
      expect(getComputedStyle(host.querySelector('[data-direct]')!).marginBottom).toBe('0px');
      expect(getComputedStyle(host.querySelector('[data-direct]')!).padding).toBe('12px');
      expect(getComputedStyle(host.querySelector('[data-nested]')!).marginBottom).toBe('18px');
      expect(getComputedStyle(host.querySelector('[data-outside]')!).marginBottom).toBe('18px');
    }finally{stylesheet.remove();}
  });
});

describe('ModuleWorkbench explicit detail surfaces',()=>{
  async function mountSurface(detailSurface?:'card'|'sections'){
    bridge.route={view:'test-ledger',id:'row-a'};host=document.createElement('div');document.body.append(host);root=createRoot(host);
    await act(async()=>root!.render(<MistRoot theme="light"><ToastProvider><ModuleWorkbench title="业务台账" rows={rows} columns={columns} detailSurface={detailSurface} detail={()=><><Card data-testid="facts-card">业务事实</Card><Card data-testid="history-card">历史记录</Card></>}/></ToastProvider></MistRoot>));
  }
  it('keeps the default single card surface for existing plain details',async()=>{
    await mountSurface();const facts=host.querySelector('[data-testid="facts-card"]')!;
    expect(host.querySelector('[data-detail-surface="sections"]')).toBeNull();expect(facts.parentElement!.closest('.mist-card')).not.toBeNull();
  });
  it('lays out caller-declared cards as siblings on the canvas without an enclosing card',async()=>{
    await mountSurface('sections');const section=host.querySelector('[data-detail-surface="sections"]')!;
    expect(section.classList.contains('mist-col')).toBe(true);expect(section.parentElement!.closest('.mist-card')).toBeNull();
    expect([...section.children].map(element=>element.getAttribute('data-testid'))).toEqual(['facts-card','history-card']);
  });
});


describe('ModuleWorkbench route continuation and filtered actions',()=>{
 it('preserves the query while navigating to a different record and closes back to the list URL',async()=>{
  bridge.route={view:'test-ledger',section:'source'};await mount();
  await fill('搜索业务台账','乙');
  bridge.route={view:'test-ledger',id:'row-b',section:'source'};await act(async()=>root!.render(tree()));
  expect(recordDetailPage().textContent).toContain('仅属于乙的业务依据');
  await click('返回业务台账');expect(bridge.go).toHaveBeenLastCalledWith('test-ledger',undefined,{section:'source'});
  bridge.route={view:'test-ledger',section:'source'};await act(async()=>root!.render(tree()));
  expect((getByRole(host,'textbox',{name:'搜索业务台账'}) as HTMLInputElement).value).toBe('乙');
 });
 it('exports only records matching the current query',async()=>{
  const exportRows=vi.fn();await mount(undefined,undefined,exportRows);await fill('搜索业务台账','乙');await click('导出');
  expect(exportRows).toHaveBeenCalledWith([rows[1]]);
 });
 it('executes a record action only once across synchronous repeated clicks',async()=>{
  let finish!:(value:any)=>void;bridge.workspace.run=vi.fn(()=>new Promise(resolve=>finish=resolve));bridge.route={view:'test-ledger',id:'row-a'};await mount();
  const button=getByRole(document.body,'button',{name:'执行当前记录'});await act(async()=>{button.click();button.click();});expect(bridge.workspace.run).toHaveBeenCalledTimes(1);await act(async()=>finish({}));
 });
});


describe('ModuleWorkbench in-flight source isolation',()=>{
 it.each(['id','section'] as const)('closes an old editor when route %s changes',async field=>{
  bridge.route={view:'test-ledger',id:'row-a',section:'shipment-a'};const edit=()=>editor();await mount(undefined,edit);await click('编辑');
  expect(getByRole(document.body,'heading',{name:'创建业务记录'})).toBeTruthy();
  bridge.route={...bridge.route,[field]:field==='id'?'row-b':'shipment-b'};await act(async()=>root!.render(tree(undefined,edit)));
  expect(queryByRole(document.body,'heading',{name:'创建业务记录'})).toBeNull();
 });
 it('does not attach an old record action failure to a newly selected record',async()=>{
  let reject!:(error:Error)=>void;bridge.workspace.run=vi.fn(()=>new Promise((_resolve,no)=>reject=no));bridge.route={view:'test-ledger',id:'row-a'};await mount();await click('执行当前记录');
  bridge.route={view:'test-ledger',id:'row-b'};await act(async()=>root!.render(tree()));await act(async()=>reject(new Error('甲记录操作失败')));
  expect(queryByText(document.body,'甲记录操作失败')).toBeNull();expect(recordDetailPage().textContent).toContain('仅属于乙的业务依据');
 });
});

describe.each(['dialog','page'] as const)('ModuleWorkbench %s select decisions',mode=>{
 function decisionSpec(initial:string|undefined,required=true){
  const submit=vi.fn(async(_values:any)=>({id:'confirmed'}));
  const spec:ModuleEditorSpec={title:'记录需求方样品确认',submitLabel:'保存决定',submit,
   fields:[{key:'result',label:'需求方决定',type:'select',required,options:[{value:'approved',label:'确认采用'},{value:'rejected',label:'退回修改'}]},{key:'note',label:'业务依据'}],
   initialValues:{note:'保留的客户确认依据',...(initial===undefined?{}:{result:initial})}};
  if(mode==='page')spec.fields.push({key:'contact',label:'确认联系人'},{key:'reference',label:'书面依据编号'});
  return spec;
 }
 it.each([undefined,'','removed-option'])('shows a placeholder and requires an explicit valid choice for initial %s',async initial=>{
  const spec=decisionSpec(initial);await mount(spec);await click('新建');
  const select=getByRole(document.body,'combobox',{name:'需求方决定'}) as HTMLSelectElement;
  expect(select.value).toBe('');expect(select.selectedOptions[0].textContent).toBe('请选择');
  await click(mode==='page'?'下一步':'保存决定');
  expect(getByText(document.body,initial==='removed-option'?'请重新选择需求方决定':'请填写需求方决定')).toBeTruthy();
  expect(spec.submit).not.toHaveBeenCalled();
  expect((getByRole(document.body,'textbox',{name:'业务依据'}) as HTMLInputElement).value).toBe('保留的客户确认依据');
  await fill('需求方决定','approved','combobox');if(mode==='page')await click('下一步');await click('保存决定');
  expect(spec.submit).toHaveBeenCalledWith(expect.objectContaining({result:'approved',note:'保留的客户确认依据'}));
 });
 it('preserves an existing valid decision and does not require selecting it again',async()=>{
  const spec=decisionSpec('rejected');await mount(spec);await click('新建');
  const select=getByRole(document.body,'combobox',{name:'需求方决定'}) as HTMLSelectElement;
  expect(select.value).toBe('rejected');expect(select.selectedOptions[0].textContent).toBe('退回修改');
  expect([...select.options].map(o=>o.value)).toEqual(['approved','rejected']);
  expect(queryByRole(select,'option',{name:'请选择'})).toBeNull();
  if(mode==='page')await click('下一步');await click('保存决定');
  expect(spec.submit).toHaveBeenCalledWith(expect.objectContaining({result:'rejected'}));
 });
 it('keeps the empty placeholder on an optional select even when preselected',async()=>{
  const spec=decisionSpec('rejected',false);await mount(spec);await click('新建');
  const select=getByRole(document.body,'combobox',{name:'需求方决定'}) as HTMLSelectElement;
  expect(select.value).toBe('rejected');
  expect(queryByRole(select,'option',{name:'请选择'})).not.toBeNull();
 });
 it('rejects an unmatched optional value instead of forwarding a stale decision',async()=>{
  const spec=decisionSpec('removed-option',false);await mount(spec);await click('新建');
  await click(mode==='page'?'下一步':'保存决定');expect(getByText(document.body,'请重新选择需求方决定')).toBeTruthy();
  expect(spec.submit).not.toHaveBeenCalled();await fill('需求方决定','', 'combobox');
  if(mode==='page')await click('下一步');await click('保存决定');
  expect(spec.submit).toHaveBeenCalledWith(expect.objectContaining({result:''}));
 });
 it('preserves a labelled optional empty choice and permits clearing a previous selection',async()=>{
  const spec=decisionSpec('approved',false);spec.fields[0].options!.unshift({value:'',label:'暂不关联订单'});
  await mount(spec);await click('新建');
  const select=getByRole(document.body,'combobox',{name:'需求方决定'}) as HTMLSelectElement;
  expect(select.value).toBe('approved');expect([...select.options].filter(option=>option.value==='')).toHaveLength(1);
  expect(queryByRole(select,'option',{name:'请选择'})).toBeNull();
  await fill('需求方决定','','combobox');expect(select.selectedOptions[0].textContent).toBe('暂不关联订单');
  if(mode==='page')await click('下一步');await click('保存决定');
  expect(spec.submit).toHaveBeenCalledWith(expect.objectContaining({result:'',note:'保留的客户确认依据'}));
 });
 it('retains a provided empty label while refusing it for a required field',async()=>{
  const spec=decisionSpec('');spec.fields[0].options!.unshift({value:'',label:'请明确需求方决定'});
  await mount(spec);await click('新建');
  const select=getByRole(document.body,'combobox',{name:'需求方决定'}) as HTMLSelectElement;
  expect(select.selectedOptions[0].textContent).toBe('请明确需求方决定');expect([...select.options].filter(option=>option.value==='')).toHaveLength(1);
  expect(queryByRole(select,'option',{name:'请选择'})).toBeNull();
  await click(mode==='page'?'下一步':'保存决定');expect(getByText(document.body,'请填写需求方决定')).toBeTruthy();
  expect(spec.submit).not.toHaveBeenCalled();
 });
});


describe('ModuleWorkbench domain-owned T9 sections',()=>{
 it('uses explicit business boundaries instead of splitting related fields after six',()=>{const spec=editor();spec.sections=[{id:'identity',label:'来源与责任',fields:['name','source']},{id:'commercial',label:'业务约定',description:'核对实际约定',fields:['quantity','category','due','note','active']}];const groups=moduleEditorSections(spec);expect(groups.map(g=>g.label)).toEqual(['来源与责任','业务约定','确认提交']);expect(groups[0].fields.map(f=>f.key)).toEqual(['name','source']);expect(groups[1].description).toBe('核对实际约定');});
 it('keeps every undeclared field visible and does not duplicate a repeated field key',()=>{const spec=editor();spec.sections=[{id:'identity',label:'来源',fields:['name','name','missing']}];const fields=moduleEditorSections(spec).flatMap(g=>g.fields);expect(fields.map(f=>f.key).sort()).toEqual(spec.fields.map(f=>f.key).sort());expect(fields.filter(f=>f.key==='name')).toHaveLength(1);});
 it('validates the explicit section and retains values on a failed save',async()=>{const submit=vi.fn().mockRejectedValueOnce(new Error('业务门禁未通过'));const spec=editor(submit);spec.sections=[{id:'identity',label:'来源与责任',description:'核对准确来源',fields:['name','source']},{id:'commercial',label:'业务约定',fields:['quantity','category','due','note','active']}];await mount(spec);await click('新建');expect(getByText(host.querySelector('.mist-form-section')!,'来源与责任',{exact:true})).toBeTruthy();expect(document.body.textContent).not.toContain('核对准确来源');await fill('来源依据','实际来源');expect(host.querySelector('.mist-vsteps button[aria-current="step"]')?.textContent).toContain('来源与责任');await click('下一步');expect(getByText(host.querySelector('.mist-form-section')!,'业务约定',{exact:true})).toBeTruthy();await act(async()=>host.querySelector<HTMLButtonElement>('.mist-vsteps button')!.click());expect(getByText(host.querySelector('.mist-form-section')!,'来源与责任',{exact:true})).toBeTruthy();expect((getByRole(document.body,'textbox',{name:'来源依据'}) as HTMLInputElement).value).toBe('实际来源');await click('下一步');await click('下一步');await click('确认创建');expect(getByText(document.body,'业务门禁未通过')).toBeTruthy();await click('上一步');await click('上一步');expect((getByRole(document.body,'textbox',{name:'来源依据'}) as HTMLInputElement).value).toBe('实际来源');expect(submit.mock.calls[0][0].source).toBe('实际来源');});
});

const recoveryKey={workspaceId:'recovery-space',requestId:'original-command',actorId:'operator'};
function lostAcknowledgement(){bridge.workspace.pending={kind:'command',...recoveryKey};return Object.assign(new Error('回执丢失'),{mistPendingCommand:recoveryKey});}
describe('exact form command recovery',()=>{
 it('never permits a second long-form create after successful original-request replay',async()=>{
  bridge.workspace.workspace={id:recoveryKey.workspaceId};const submit=vi.fn(async()=>{throw lostAcknowledgement();}),spec=editor(submit);await mount(spec);await confirmStep();await click('确认创建');expect((getByRole(document.body,'button',{name:'确认创建'}) as HTMLButtonElement).disabled).toBe(true);
  bridge.workspace.pending=null;bridge.workspace.commandRecovery={...recoveryKey,revision:1};await act(async()=>root!.render(tree(spec)));expect(queryByRole(document.body,'button',{name:'确认创建'})).toBeNull();expect(getByText(document.body,'原操作已保存')).toBeTruthy();expect(queryByText(document.body,'回执丢失')).toBeNull();expect(submit).toHaveBeenCalledTimes(1);
  bridge.workspace.commandRecovery={...recoveryKey,requestId:'unrelated-later-command',revision:2};await act(async()=>root!.render(tree(spec)));expect(getByRole(document.body,'button',{name:'查看记录'})).toBeTruthy();await click('查看记录');expect(queryByRole(document.body,'heading',{name:'创建业务记录'})).toBeNull();expect(submit).toHaveBeenCalledTimes(1);
  await confirmStep();expect(queryByRole(document.body,'button',{name:'查看记录'})).toBeNull();
 });
 it.each(['requestId','workspaceId','actorId'] as const)('does not consume a recovery for a different %s',async key=>{
  bridge.workspace.workspace={id:recoveryKey.workspaceId};const submit=vi.fn(async()=>{throw lostAcknowledgement();}),spec=editor(submit);await mount(spec);await confirmStep();await click('确认创建');bridge.workspace.commandRecovery={...recoveryKey,[key]:'other',revision:1};await act(async()=>root!.render(tree(spec)));expect(queryByRole(document.body,'button',{name:'查看记录'})).toBeNull();expect((getByRole(document.body,'button',{name:'确认创建'}) as HTMLButtonElement).disabled).toBe(true);expect(submit).toHaveBeenCalledTimes(1);
 });
 it('locks a recovered short dialog and does not apply the acknowledgement to a new form',async()=>{
  bridge.workspace.workspace={id:recoveryKey.workspaceId};const submit=vi.fn(async()=>{throw lostAcknowledgement();}),spec={...editor(submit),fields:[{key:'name',label:'业务名称',required:true}]},close=vi.fn();host=document.createElement('div');document.body.append(host);root=createRoot(host);const dialog=(form:ModuleEditorSpec)=><MistRoot><ToastProvider><ModuleEditorDialog spec={form} onClose={close}/></ToastProvider></MistRoot>;await act(async()=>root!.render(dialog(spec)));await click('确认创建');bridge.workspace.pending=null;bridge.workspace.commandRecovery={...recoveryKey,revision:1};await act(async()=>root!.render(dialog(spec)));expect(queryByRole(document.body,'button',{name:'确认创建'})).toBeNull();expect((getByRole(document.body,'textbox',{name:'业务名称'}) as HTMLInputElement).disabled).toBe(true);await click('查看记录');expect(close).toHaveBeenCalledTimes(1);expect(submit).toHaveBeenCalledTimes(1);
  const other={...spec,initialValues:{name:'另一笔记录'},submit:vi.fn(async()=>({id:'second'}))};await act(async()=>root!.render(dialog(other)));expect(queryByRole(document.body,'button',{name:'查看记录'})).toBeNull();expect((getByRole(document.body,'textbox',{name:'业务名称'}) as HTMLInputElement).value).toBe('另一笔记录');expect((getByRole(document.body,'button',{name:'确认创建'}) as HTMLButtonElement).disabled).toBe(false);
 });
});

it('keeps one visible reason for the same workspace and wizard failure while retaining input and retry controls',async()=>{
 const reason='仓库仍有待返库批次，不能停用';bridge.workspace.error=reason;
 const spec:ModuleEditorSpec={title:'更新仓库',fields:[{key:'name',label:'仓库名称',required:true}],initialValues:{name:'上海仓'},submit:vi.fn(async()=>{throw new Error(reason);})};
 host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<MistRoot><ToastProvider><p data-testid="workspace-error">{bridge.workspace.error}</p><MistPresentedErrorContext.Provider value={bridge.workspace.error}><ModuleEditorPage spec={spec} onClose={vi.fn()}/></MistPresentedErrorContext.Provider></ToastProvider></MistRoot>));
 await act(async()=>getByRole(host,'button',{name:'下一步'}).click());await act(async()=>getByRole(host,'button',{name:'确认保存'}).click());expect(host.textContent!.split(reason)).toHaveLength(2);expect(getByRole(host,'button',{name:'确认保存'}).hasAttribute('disabled')).toBe(false);
 await act(async()=>getByRole(host,'button',{name:'上一步'}).click());expect((getByRole(host,'textbox',{name:'仓库名称'}) as HTMLInputElement).value).toBe('上海仓');expect(bridge.workspace.refresh).not.toHaveBeenCalled();
});

it('lets a standalone wizard retain its own error even when the workspace holds the same reason',async()=>{
 const reason='仓库代码已被使用';bridge.workspace.error=reason;const spec:ModuleEditorSpec={title:'新增仓库',fields:[{key:'code',label:'仓库代码',required:true}],initialValues:{code:'SH-01'},submit:vi.fn(async()=>{throw new Error(reason);})};
 host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<MistRoot><ToastProvider><ModuleEditorPage spec={spec} onClose={vi.fn()}/></ToastProvider></MistRoot>));await act(async()=>getByRole(host,'button',{name:'下一步'}).click());await act(async()=>getByRole(host,'button',{name:'确认保存'}).click());expect(host.textContent).toContain(reason);expect(host.textContent).toContain('未能保存');
});
it('does not duplicate the enclosing host error on a workbench catalog',async()=>{
 bridge.workspace.error='仓库代码已被使用';host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<MistPresentedErrorContext.Provider value={bridge.workspace.error}>{tree()}</MistPresentedErrorContext.Provider>));expect(host.textContent).not.toContain('仓库代码已被使用');
});

it.each(['dialog','page'])('renders a checkbox label once in a %s and retains its editable value',async surface=>{
 const submit=vi.fn(async()=>({})),spec:ModuleEditorSpec={title:'交接',submitLabel:'确认交接',initialValues:{move:true},fields:[{key:'move',label:'订单 SO-G-25',type:'checkbox'}],submit};host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<MistRoot><ToastProvider>{surface==='dialog'?<ModuleEditorDialog spec={spec} onClose={vi.fn()}/>:<ModuleEditorPage spec={spec} onClose={vi.fn()}/>}</ToastProvider></MistRoot>));
 expect((host.textContent?.match(/订单 SO-G-25/g)||[])).toHaveLength(1);const check=getByRole(document.body,'checkbox',{name:'订单 SO-G-25',exact:true});act(()=>check.click());
 if(surface==='page'){await act(async()=>getByRole(host,'button',{name:'下一步'}).click());await act(async()=>getByRole(host,'button',{name:'确认交接'}).click());}else await act(async()=>getByRole(document.body,'button',{name:'确认交接'}).click());
 expect(submit).toHaveBeenCalledWith({move:false});
});

it.each(['dialog','page'])('uploads file fields and submits references from a %s',async surface=>{
 const file={id:'technical-file-id',name:'报价原件.pdf',mimeType:'application/pdf',size:5,storageKey:'test/file',createdAt:'2026-11-14T01:00:00Z'};
 bridge.workspace.state={files:[file]};bridge.workspace.uploadFile=vi.fn(async()=>file);
 const submit=vi.fn(async()=>({})),spec:ModuleEditorSpec={title:'登记报价',submitLabel:'确认保存',initialValues:{files:''},fields:[{key:'files',label:'报价原件',type:'files',required:true}],submit};
 host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<MistRoot><ToastProvider>{surface==='page'?<ModuleEditorPage spec={spec} onClose={vi.fn()}/>:<ModuleEditorDialog spec={spec} onClose={vi.fn()}/>}</ToastProvider></MistRoot>));
 expect(getByRole(document.body,'button',{name:'报价原件'})).toBeTruthy();expect(queryByRole(document.body,'textbox',{name:'报价原件'})).toBeNull();
 const input=document.body.querySelector('input[type=file]') as HTMLInputElement;Object.defineProperty(input,'files',{value:[new File(['%PDF'],file.name,{type:'application/pdf'})]});await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
 expect(bridge.workspace.uploadFile).toHaveBeenCalledTimes(1);expect(document.body.textContent).toContain(file.name);
 if(surface==='page'){await act(async()=>getByRole(host,'button',{name:'下一步'}).click());expect(host.textContent).toContain(file.name);expect(host.textContent).not.toContain(file.id);}
 await act(async()=>getByRole(document.body,'button',{name:'确认保存'}).click());expect(submit).toHaveBeenCalledWith({files:file.id});
});

it('hands full-page editor focus to the current step without stealing input on a source refresh',async()=>{
 const submit=vi.fn(async()=>({id:'saved'})),spec:ModuleEditorSpec={title:'新建客户',initialValues:{name:'Pine Studio',note:'原始要求',quantity:'2'},fields:[{key:'name',label:'客户名称',required:true},{key:'note',label:'业务说明',type:'textarea'},{key:'quantity',label:'数量',type:'number',required:true}],sections:[{id:'identity',label:'客户资料',fields:['name','note']},{id:'terms',label:'业务条件',fields:['quantity']}],submit};
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 const page=(input:ModuleEditorSpec)=><MistRoot><ToastProvider><ModuleEditorPage spec={input} onClose={vi.fn()}/></ToastProvider></MistRoot>;
 await act(async()=>root!.render(page(spec)));expect(document.activeElement).toBe(getByRole(host,'textbox',{name:'客户名称'}));
 const note=getByRole(host,'textbox',{name:'业务说明'});note.focus();await fill('业务说明','正在输入的业务要求');
 await act(async()=>root!.render(page({...spec,description:'更新的可用来源'})));expect(document.activeElement).toBe(note);expect((note as HTMLTextAreaElement).value).toBe('正在输入的业务要求');
 await click('下一步');expect(document.activeElement).toBe(getByRole(host,'spinbutton',{name:'数量'}));
 await click('下一步');expect(document.activeElement).toBe(getByRole(host,'group',{name:'确认提交'}));expect(getByRole(host,'group',{name:'确认提交'}).textContent).toContain('正在输入的业务要求');
 await click('上一步');expect(document.activeElement).toBe(getByRole(host,'spinbutton',{name:'数量'}));expect(submit).not.toHaveBeenCalled();
});

it('translates dialog interface descriptions without translating business input values',async()=>{
 const original=readDevice('locale');try{writeDevice('locale','en-US');const spec:ModuleEditorSpec={title:'解冻往来',description:'Maison Lune · 当前负责人 林澈',initialValues:{reason:'原业务依据保持中文'},fields:[{key:'reason',label:'解冻说明',type:'textarea'}],submit:vi.fn()};host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<MistRoot><ToastProvider><ModuleEditorDialog spec={spec} onClose={vi.fn()}/></ToastProvider></MistRoot>));expect(getByRole(document.body,'dialog',{name:'Restore trading'})).toBeTruthy();expect(document.body.textContent).toContain('Maison Lune · Current owner: 林澈');expect((document.body.querySelector('textarea') as HTMLTextAreaElement).value).toBe('原业务依据保持中文');expect(spec.submit).not.toHaveBeenCalled();}finally{writeDevice('locale',original);}
});

async function readWorkbookFile(file:File){
 const bytes=await new Promise<ArrayBuffer>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(reader.error);reader.onload=()=>resolve(reader.result as ArrayBuffer);reader.readAsArrayBuffer(file)});
 const XLSX=await import('xlsx');return XLSX.read(bytes,{type:'array',cellStyles:true});
}
it('exports readable customs identifiers, Chinese headers and source metadata as real XLSX column widths',async()=>{
 const book=await readWorkbookFile(await buildModuleXlsxFile('customs.xlsx',[
  {name:'申报商品项',headers:['项号','商品编号','商品名称','申报要素','成交数量'],rows:[[1,'6205.20.00.99','棉制男式衬衫','0|0|机织|衬衫|男式|100%棉|无品牌|货号CC-SH-2702',8]]},
  {name:'表头',headers:['项目','内容'],rows:[['出运','SHP-2026-00007'],['收货人','Cedar & Crown UK distribution'],['净重 kg',4]]},
 ]));
 const item=book.Sheets['申报商品项'],header=book.Sheets['表头'];
 expect(item['!cols']?.[1]?.wch).toBeGreaterThanOrEqual(14);
 expect(item['!cols']?.[2]?.wch).toBeGreaterThanOrEqual(14);
 expect(item['!cols']?.[3]?.wch).toBeGreaterThanOrEqual(48);
 expect(header['!cols']?.[1]?.wch).toBeGreaterThanOrEqual(29);
 expect(item.B2).toMatchObject({t:'s',v:'6205.20.00.99'});expect(item.E2).toMatchObject({t:'n',v:8});expect(header.B4).toMatchObject({t:'n',v:4});
});
it('preserves zero, blanks, numeric amounts and literal formula-like text when formatting XLSX exports',async()=>{
 const book=await readWorkbookFile(await buildModuleXlsxFile('source.xlsx',[{name:'来源/资料',headers:['文本','数量','金额','可选'],rows:[['=HYPERLINK("https://example.invalid")',0,-12.5,null],['正常资料',4,42,'']]}]));
 expect(book.SheetNames).toEqual(['来源_资料']);const sheet=book.Sheets[book.SheetNames[0]];
 expect(sheet.A2).toMatchObject({t:'s',v:"'=HYPERLINK(\"https://example.invalid\")"});expect(sheet.A2.f).toBeUndefined();expect(sheet.B2).toMatchObject({t:'n',v:0});expect(sheet.C2).toMatchObject({t:'n',v:-12.5});expect(sheet.D2?.v||'').toBe('');expect(sheet.C3).toMatchObject({t:'n',v:42});
});
it('guards unsaved ModuleEditorPage edits on back and releases before spec.submit navigates',async()=>{
 const onClose=vi.fn();
 let shouldFail=true;
 const submit=vi.fn(async()=>{if(shouldFail)throw new Error('保存失败');bridge.go('orders','ord-9');});
 const spec:ModuleEditorSpec={title:'长表单测试',submitLabel:'保存记录',initialValues:{name:'初始值'},fields:[{key:'name',label:'记录名称',required:true}],submit};
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 await act(async()=>root!.render(<MistRoot><ToastProvider><ModuleEditorPage spec={spec} onClose={onClose}/></ToastProvider></MistRoot>));
 await click('返回列表');expect(onClose).toHaveBeenCalledTimes(1);expect(queryByRole(document.body,'dialog')).toBeNull();
 onClose.mockClear();
 await fill('记录名称','已修改内容');
 await click('返回列表');
 const dialog=getByRole(document.body,'dialog',{name:'离开此页面？'});expect(onClose).not.toHaveBeenCalled();
 await act(async()=>getByRole(dialog,'button',{name:'继续编辑'}).click());expect(queryByRole(document.body,'dialog')).toBeNull();
 await click('下一步');await click('保存记录');
 await click('返回列表');expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 await act(async()=>getByRole(getByRole(document.body,'dialog',{name:'离开此页面？'}),'button',{name:'继续编辑'}).click());
 shouldFail=false;
 await click('保存记录');
 expect(queryByRole(document.body,'dialog')).toBeNull();expect(onClose).toHaveBeenCalledTimes(1);
});

describe('ModuleWorkbench validation vs save error titles',()=>{
 it('uses 操作未完成 for dialog validation and spec.issue blocks, then 未能保存 on rejected submit without sticky errorKind',async()=>{
  const submit=vi.fn().mockRejectedValueOnce(new Error('服务端写入失败')).mockRejectedValueOnce(new Error('第二次写入失败'));
  const spec:ModuleEditorSpec={title:'创建采购',submitLabel:'保存',submit,issue:v=>String(v.name)==='blocked'?'供应商往来已冻结':'',fields:[{key:'name',label:'业务名称',required:true}],initialValues:{name:''}};
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<MistRoot><ToastProvider><ModuleEditorDialog spec={spec} onClose={vi.fn()}/></ToastProvider></MistRoot>));
  await click('保存');
  let alert=getByRole(document.body,'alert');
  expect(alert.textContent).toContain('操作未完成');expect(alert.textContent).toContain('请填写业务名称');expect(alert.textContent).not.toContain('未能保存');expect(submit).not.toHaveBeenCalled();
  await fill('业务名称','blocked');await click('保存');
  alert=getByRole(document.body,'alert');
  expect(alert.textContent).toContain('操作未完成');expect(alert.textContent).toContain('供应商往来已冻结');expect(alert.textContent).not.toContain('未能保存');expect(submit).not.toHaveBeenCalled();
  await fill('业务名称','正常名称');await click('保存');
  alert=getByRole(document.body,'alert');
  expect(alert.textContent).toContain('未能保存');expect(alert.textContent).toContain('服务端写入失败');expect(alert.textContent).not.toContain('操作未完成');expect(submit).toHaveBeenCalledTimes(1);
  // validate -> save失败 -> 再次validate -> 再次save失败
  await fill('业务名称','blocked');await click('保存');
  alert=getByRole(document.body,'alert');
  expect(alert.textContent).toContain('操作未完成');expect(alert.textContent).toContain('供应商往来已冻结');expect(alert.textContent).not.toContain('未能保存');expect(submit).toHaveBeenCalledTimes(1);
  await fill('业务名称','再次正常');await click('保存');
  alert=getByRole(document.body,'alert');
  expect(alert.textContent).toContain('未能保存');expect(alert.textContent).toContain('第二次写入失败');expect(alert.textContent).not.toContain('操作未完成');expect(submit).toHaveBeenCalledTimes(2);
 });

 it('uses 操作未完成 for page step validation and spec.issue blocks, clears stale error before submit, then 未能保存 on rejected submit',async()=>{
  let rejectSecond!:(error:Error)=>void;
  const submit=vi.fn().mockRejectedValueOnce(new Error('提交被拒绝')).mockImplementationOnce(()=>new Promise((_resolve,no)=>{rejectSecond=no;}));
  const spec:ModuleEditorSpec={title:'新增记录',submitLabel:'确认保存',submit,issue:v=>String(v.code)==='bad'?'当前模式不允许采购':'',fields:[{key:'code',label:'记录编号',required:true},{key:'name',label:'记录名称',required:true}],initialValues:{code:'',name:'示例'}};
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<MistRoot><ToastProvider><ModuleEditorPage spec={spec} onClose={vi.fn()}/></ToastProvider></MistRoot>));
  await click('下一步');
  let alert=getByRole(host,'alert');
  expect(alert.textContent).toContain('操作未完成');expect(alert.textContent).toContain('请填写记录编号');expect(alert.textContent).not.toContain('未能保存');expect(submit).not.toHaveBeenCalled();
  await fill('记录编号','bad');await click('下一步');
  alert=getByRole(host,'alert');
  expect(alert.textContent).toContain('操作未完成');expect(alert.textContent).toContain('当前模式不允许采购');expect(alert.textContent).not.toContain('未能保存');expect(submit).not.toHaveBeenCalled();
  await fill('记录编号','OK-1');await click('下一步');expect(queryByRole(host,'alert')).toBeNull();
  await click('确认保存');
  alert=getByRole(host,'alert');
  expect(alert.textContent).toContain('未能保存');expect(alert.textContent).toContain('提交被拒绝');expect(alert.textContent).not.toContain('操作未完成');expect(submit).toHaveBeenCalledTimes(1);
  // 发起第二次提交时旧错误必须先清空，待新失败到达后再显示新错误
  await click('确认保存');
  expect(queryByRole(host,'alert')).toBeNull();
  await act(async()=>rejectSecond(new Error('第二次提交被拒绝')));
  alert=getByRole(host,'alert');
  expect(alert.textContent).toContain('未能保存');expect(alert.textContent).toContain('第二次提交被拒绝');expect(submit).toHaveBeenCalledTimes(2);
 });

 it('keeps file upload failure visible with 操作未完成 title in ModuleEditorPage after partial upload',async()=>{
  const uploaded={id:'file-ok',name:'已上传.pdf',mimeType:'application/pdf',size:4,storageKey:'test/file-ok',createdAt:'2026-12-19T00:00:00Z'};
  bridge.workspace.state={files:[uploaded]};
  bridge.workspace.uploadFile=vi.fn().mockResolvedValueOnce(uploaded).mockRejectedValueOnce(new Error('第二个附件上传失败'));
  const submit=vi.fn();
  const spec:ModuleEditorSpec={title:'上传单据',submitLabel:'确认保存',initialValues:{files:''},fields:[{key:'files',label:'单据附件',type:'files',required:true}],submit};
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>root!.render(<MistRoot><ToastProvider><ModuleEditorPage spec={spec} onClose={vi.fn()}/></ToastProvider></MistRoot>));
  const input=host.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input,'files',{configurable:true,value:[new File(['1'],'first.pdf',{type:'application/pdf'}),new File(['2'],'second.pdf',{type:'application/pdf'})]});
  await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
  expect(host.textContent).toContain(uploaded.name);
  const alert=getByRole(host,'alert');
  expect(alert.textContent).toContain('操作未完成');
  expect(alert.textContent).toContain('第二个附件上传失败');
  expect(alert.textContent).not.toContain('未能保存');
  expect(submit).not.toHaveBeenCalled();
 });

 it('renders Action could not be completed for validation errors and Failed to save for rejected submits in en-US (dialog and page)',async()=>{
  await ensureEnglishCatalogue();
  const original=readDevice('locale');
  try{
   writeDevice('locale','en-US');
   const dialogSubmit=vi.fn().mockRejectedValueOnce(new Error('Backend rejected'));
   const dialogSpec:ModuleEditorSpec={title:'解冻往来',submitLabel:'保存',submit:dialogSubmit,fields:[{key:'reason',label:'解冻说明',required:true}],initialValues:{reason:''}};
   host=document.createElement('div');document.body.append(host);root=createRoot(host);
   await act(async()=>root!.render(<MistRoot><ToastProvider><ModuleEditorDialog spec={dialogSpec} onClose={vi.fn()}/></ToastProvider></MistRoot>));
   await act(async()=>getByRole(document.body,'button',{name:'Save'}).click());
   let alert=getByRole(document.body,'alert');
   expect(alert.textContent).toContain('Action could not be completed');expect(alert.textContent).not.toContain('Failed to save');expect(dialogSubmit).not.toHaveBeenCalled();
   const input=document.body.querySelector('input') as HTMLInputElement;
   await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'Valid reason');input.dispatchEvent(new Event('input',{bubbles:true}));});
   await act(async()=>getByRole(document.body,'button',{name:'Save'}).click());
   alert=getByRole(document.body,'alert');
   expect(alert.textContent).toContain('Failed to save');expect(alert.textContent).toContain('Backend rejected');expect(alert.textContent).not.toContain('Action could not be completed');

   const pageSubmit=vi.fn().mockRejectedValueOnce(new Error('Page submit rejected'));
   const pageSpec:ModuleEditorSpec={title:'解冻往来',submitLabel:'确认保存',submit:pageSubmit,fields:[{key:'reason',label:'解冻说明',required:true}],initialValues:{reason:''}};
   await act(async()=>root!.render(<MistRoot><ToastProvider><ModuleEditorPage spec={pageSpec} onClose={vi.fn()}/></ToastProvider></MistRoot>));
   await act(async()=>getByRole(host,'button',{name:'Next'}).click());
   alert=getByRole(host,'alert');
   expect(alert.textContent).toContain('Action could not be completed');expect(alert.textContent).not.toContain('Failed to save');expect(pageSubmit).not.toHaveBeenCalled();
   const pageInput=host.querySelector('input') as HTMLInputElement;
   await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(pageInput,'Valid reason');pageInput.dispatchEvent(new Event('input',{bubbles:true}));});
   await act(async()=>getByRole(host,'button',{name:'Next'}).click());
   expect(queryByRole(host,'alert')).toBeNull();
   await act(async()=>getByRole(host,'button',{name:'Confirm Save'}).click());
   alert=getByRole(host,'alert');
   expect(alert.textContent).toContain('Failed to save');expect(alert.textContent).toContain('Page submit rejected');expect(alert.textContent).not.toContain('Action could not be completed');
  }finally{writeDevice('locale',original);}
 });

 it('W126-R2: resets page to 1 when parent filterKey changes between active filter states',async()=>{
  const manyRows=Array.from({length:25},(_,i)=>({id:`fk-${i+1}`,name:`Item ${i+1}`,detail:''}));
  const renderWith=(filterKey:string)=>act(async()=>root!.render(<MistRoot><ToastProvider><ModuleWorkbench title="业务台账" rows={manyRows} columns={columns} pageSize={10} filtersActive filterKey={filterKey}/></ToastProvider></MistRoot>));
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await renderWith('filter-a');
  expect(host.textContent).toContain('1 / 3');
  await act(async()=>(host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click());
  expect(host.textContent).toContain('2 / 3');
  await renderWith('filter-b');
  expect(host.textContent).toContain('1 / 3');
 });

 it('W130: passes preserveLabel through ModuleField select options in dialog and page editors under en-US',async()=>{
  const original=readDevice('locale');
  await act(async()=>{setInterfaceLanguage('en-US');await ensureEnglishCatalogue();});
  try{
   const dynamicOptions=[
    {value:'',label:'未指定'},
    {value:'all',label:'全部'},
    {value:'dyn-1',label:'订单管理',preserveLabel:true},
    {value:'dyn-2',label:'采购管理',preserveLabel:true},
   ];
   const dialogSpec:ModuleEditorSpec={
    title:'新建数字档案',submitLabel:'保存',submit:vi.fn(),
    fields:[{key:'supplierId',label:'供应商',type:'select',options:dynamicOptions}],
    initialValues:{supplierId:'dyn-1'},
   };
   host=document.createElement('div');document.body.append(host);root=createRoot(host);
   await act(async()=>root!.render(<MistRoot><ToastProvider><ModuleEditorDialog spec={dialogSpec} onClose={vi.fn()}/></ToastProvider></MistRoot>));
   const dialogSelect=document.body.querySelector('select') as HTMLSelectElement;
   expect([...dialogSelect.options].map(o=>o.textContent)).toEqual(['Not specified','All','订单管理','采购管理']);
   expect(document.body.querySelector('.mist-select-value')?.textContent).toBe('订单管理');

   const pageSpec:ModuleEditorSpec={
    title:'新建数字档案',submitLabel:'保存',submit:vi.fn(),
    fields:[
     {key:'supplierId',label:'供应商',type:'select',options:dynamicOptions},
     {key:'sku',label:'公司产品编码'},
     {key:'name',label:'名称'},
     {key:'note',label:'备注'},
    ],
    initialValues:{supplierId:'dyn-2',sku:'SKU-1',name:'测试',note:''},
   };
   await act(async()=>root!.render(<MistRoot><ToastProvider><ModuleEditorPage spec={pageSpec} onClose={vi.fn()}/></ToastProvider></MistRoot>));
   const pageSelect=host.querySelector('select') as HTMLSelectElement;
   expect([...pageSelect.options].map(o=>o.textContent)).toEqual(['Not specified','All','订单管理','采购管理']);
   expect(host.querySelector('.mist-select-value')?.textContent).toBe('采购管理');
  }finally{
   act(()=>{setInterfaceLanguage('zh-CN');writeDevice('locale',original);});
   localStorage.removeItem('bambook.device.locale');
  }
 });
});
