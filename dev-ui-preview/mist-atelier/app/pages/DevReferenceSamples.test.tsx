// @vitest-environment jsdom
import React,{act}from'react';
import{createRoot,type Root}from'react-dom/client';
import{beforeEach,afterEach,expect,it,vi}from'vitest';
import{fireEvent,getByRole,queryByRole}from'@testing-library/dom';
import{MistRoot,ToastProvider}from'../../../../components/mist';
import{developmentReferenceFixture}from'../../../../server/src/shared/__tests__/utils/developmentReferences';
import{projectDevelopmentReferenceAccess}from'../../../../server/src/mist/developmentReferenceAccess';
import{Nav}from'../nav';
import{bindBusinessClock}from'../runtime/businessClock';
import{retainFixtureFactoryTasks}from'../../../../server/src/shared/__tests__/utils/devClose';
const store=vi.hoisted(()=>({state:null as any,workspace:null as any,loading:false,saving:false,pending:null as any,error:'',run:vi.fn(),recover:vi.fn(),downloadFile:vi.fn(),refresh:vi.fn(),dismissError:vi.fn()}));
const permissions=vi.hoisted(()=>({read:true,write:true}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>store}));
vi.mock('../runtime/auth',()=>({useOptionalMistSession:()=>({sessionKey:'session',user:{id:'sales',displayName:'业务员'},hasPermission:(p:string)=>p==='products:read'?permissions.read:permissions.write}),useMistSession:()=>({sessionKey:'session',user:{id:'sales'},hasPermission:()=>permissions.write})}));
import{DevReferenceSamplesCard}from'./DevReferenceSamples';
import{ensureEnglishCatalogue,setInterfaceLanguage,uiText}from'../../../../services/interfaceLanguage';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let root:Root,host:HTMLElement,f:ReturnType<typeof developmentReferenceFixture>,missing:boolean,currentDevId:string;const go=vi.fn(),actor:any={userId:'sales',permissions:['products:read','products:write','suppliers:read','relations:read'],roles:[],departmentIds:[],authorizationLoaded:true};
const cap=()=>missing?undefined:projectDevelopmentReferenceAccess(store.state,store.state,actor,{userIds:['sales'],teamIds:[]});
const render=()=>act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'development/detail',id:currentDevId},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevReferenceSamplesCard state={store.state} dev={store.state.devs.find((d:any)=>d.id===currentDevId)} access={cap()}/></Nav.Provider></ToastProvider></MistRoot>));
beforeEach(()=>{f=developmentReferenceFixture();currentDevId=f.devId;store.state=f.state;store.state.settings.businessClock={mode:'fixed',at:f.ctx.now,timezone:'Asia/Shanghai'};bindBusinessClock(store.state.settings.businessClock);store.workspace={id:'space',revision:7};permissions.read=true;permissions.write=true;missing=false;store.loading=false;store.saving=false;store.pending=null;store.error='';store.run.mockReset();store.run.mockImplementation(async c=>{const result=f.run(c);store.state=f.state;store.workspace={...store.workspace,revision:store.workspace.revision+1};render();return{result,revision:store.workspace.revision};});store.recover.mockReset();store.refresh.mockReset();store.dismissError.mockReset();go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);render();});
afterEach(()=>{act(()=>root.unmount());host.remove();bindBusinessClock(undefined);});
const fill=(label:string,value:string)=>act(()=>fireEvent.change(getByRole(document.body,'textbox',{name:label,exact:true}),{target:{value}}));
const choose=(label:string,value:string)=>act(()=>fireEvent.change(getByRole(document.body,'combobox',{name:label,exact:true}),{target:{value}}));
const number=(label:string,value:string)=>act(()=>fireEvent.change(getByRole(document.body,'spinbutton',{name:label,exact:true}),{target:{value}}));
const click=async(label:string)=>{await act(async()=>{fireEvent.click(getByRole(document.body,'button',{name:label,exact:true}));});};
async function add(){await click('引用已有实物');choose('已有实物',f.sampleId);fill('参考用途','颜色、手感与结构对照');await click('保存引用');}
async function parcel(){await add();await click('借送工厂');choose('工厂任务',f.taskId);number('本次数量 1','.25');choose('交接方式','handover');fill('收件人','工厂收件人');fill('收件地址','工厂样品室');fill('交接依据','供方自提完整参考段');}
it('keeps unread scope distinct from a genuine empty reference list and disables write entries',()=>{missing=true;render();expect(document.body.textContent).toContain('参考资料尚不可读');expect(document.body.textContent).not.toContain('暂无参考实物');expect((getByRole(document.body,'button',{name:'引用已有实物'})as HTMLButtonElement).disabled).toBe(true);expect(store.run).not.toHaveBeenCalled();});
it('selects an existing original and creates only the relationship, with no source image/file upload or duplicate physical record',async()=>{const sample=structuredClone(f.sample());await add();expect(store.run).toHaveBeenCalledTimes(1);expect(store.run.mock.calls[0][0]).toMatchObject({type:'development.reference.add',payload:{sampleId:f.sampleId,purpose:'颜色、手感与结构对照'}});expect(f.sample()).toEqual(sample);expect(f.state.fulfillment.samples).toHaveLength(1);expect(document.querySelector('input[type=file]')).toBeNull();await click('查看原实物');expect(go).toHaveBeenCalledWith('samples',f.sampleId);});
it('requires explicit postage including the zero reason and borrows from the original position without binding a same-name company account',async()=>{await parcel();await click('登记借送');expect(store.run).toHaveBeenCalledTimes(1);expect(document.body.textContent).toContain('请填写我方邮费');number('我方邮费','0');await click('登记借送');expect(store.run).toHaveBeenCalledTimes(1);fill('零支出原因','供方自提，我方不垫付');await click('登记借送');expect(store.run).toHaveBeenCalledTimes(2);expect(store.run.mock.calls[1][0].payload.sentAt).toBe('2026-11-18');const loan=f.state.fulfillment.sampleMovements.find(m=>m.kind==='lend')!;expect(loan.borrowerId).toBe('');expect(loan.sampleId).toBe(f.sampleId);expect(loan.sourceLocation).toBe('样品架 C03');expect(f.sample().available).toBe(1);expect(f.dev().billing?.expenses||[]).toEqual([]);});
it('retains actual entered quantity and blocks a changed factory source without a business request',async()=>{await parcel();f.state.versions.find(v=>v.id===f.taskId)!.task!.commonRequirements='新要求';render();expect((getByRole(document.body,'spinbutton',{name:'本次数量 1'})as HTMLInputElement).value).toBe('.25');expect((getByRole(document.body,'button',{name:'登记借送'})as HTMLButtonElement).disabled).toBe(true);expect(store.run).toHaveBeenCalledTimes(1);expect(document.body.textContent).toContain('参考实物或工厂任务已变化');});
it('retains an unknown original result and does not close on a missing recovery acknowledgment or issue a second command',async()=>{await click('引用已有实物');choose('已有实物',f.sampleId);fill('参考用途','手感对照');let original:any;store.run.mockImplementationOnce(async c=>{original=f.run(c);store.pending={kind:'command',requestId:'known-original',command:c};render();throw Error('结果待核对');});await click('保存引用');expect(store.run).toHaveBeenCalledTimes(1);store.recover.mockResolvedValueOnce(undefined);await click('核对原操作结果');expect(queryByRole(document.body,'dialog',{name:'引用参考实物',exact:true})).not.toBeNull();expect(document.body.textContent).toContain('原操作结果尚待核对');store.recover.mockImplementationOnce(async()=>{store.state=f.state;store.pending=null;render();return{result:original,revision:8};});permissions.write=false;render();await click('核对原操作结果');expect(store.recover).toHaveBeenCalledTimes(2);expect(store.run).toHaveBeenCalledTimes(1);expect(queryByRole(document.body,'dialog',{name:'引用参考实物',exact:true})).toBeNull();});
it('returns the exact old reference loan after whole-case closure and preserves the original specimen identity',async()=>{const ref=f.link().referenceId,out=f.dispatch(ref);f.run({type:'development.close',payload:{devId:f.devId,kind:'archived',reason:'阶段收口',...retainFixtureFactoryTasks(f.state,f.devId)}});store.state=f.state;render();await click('归还参考实物');number('本次数量 1','.5');fill('归还位置 1','样品架 C03');choose('交接方式','handover');fill('收件人','业务员');fill('收件地址','公司样品室');fill('交接依据','原段交回');await click('登记归还');expect(store.run.mock.calls[0][0]).toMatchObject({type:'development.reference.return',payload:{dispatchId:out.dispatchId,receivedAt:'2026-11-18',items:[{loanId:out.movementIds[0],quantity:.5,location:'样品架 C03'}]}});expect(f.sample().available).toBe(1.25);expect(f.sample().source.kind).toBe('manual');});
it('keeps missing sample/purpose as explicit input feedback and never submits an empty relationship',async()=>{await click('引用已有实物');await click('保存引用');expect(document.body.textContent).toContain('请选择已有实物');choose('已有实物',f.sampleId);await click('保存引用');expect(document.body.textContent).toContain('请填写参考用途');expect(store.run).not.toHaveBeenCalled();});
it('keeps current readable references read only when write permission is removed',async()=>{f.link();store.state=f.state;permissions.write=false;render();expect(document.body.textContent).toContain('棉斜纹');for(const name of['引用已有实物','借送工厂','撤回引用']){const button=queryByRole(document.body,'button',{name,exact:true})as HTMLButtonElement|null;expect(!button||button.disabled).toBe(true);}expect(store.run).not.toHaveBeenCalled();});
it('does not let a late failure from the old case replace the newly opened reference form',async()=>{
 let reject!:(e:Error)=>void;store.run.mockImplementationOnce(()=>new Promise((_resolve,no)=>{reject=no;}));await click('引用已有实物');choose('已有实物',f.sampleId);fill('参考用途','旧案对照');await click('保存引用');
 const made=f.run({type:'development.submit',payload:{values:{...f.dev().values,name:'第二件短外套',style:'REF-B'},fileIds:[]}});currentDevId=made.devId;store.state=f.state;store.workspace={...store.workspace,revision:8};render();await click('引用已有实物');choose('已有实物',f.sampleId);fill('参考用途','新案对照');await act(async()=>reject(Error('旧案迟到错误')));expect((getByRole(document.body,'textbox',{name:'参考用途'})as HTMLTextAreaElement).value).toBe('新案对照');expect(document.body.textContent).not.toContain('旧案迟到错误');expect(store.dismissError).not.toHaveBeenCalled();expect(store.run).toHaveBeenCalledTimes(1);
});
it('W150: guards reference Dialog and Drawer when dirty, preserves contents on cancel-leave/failure, and re-arms guard after submit',async()=>{
 // Dialog: clean close skips confirmation
 await click('引用已有实物');
 await click('返回');
 expect(queryByRole(document.body,'dialog')).toBeNull();

 // Dialog: dirty close intercepts; continue preserves; discard closes
 await click('引用已有实物');
 choose('已有实物',f.sampleId);
 fill('参考用途','手感与密度对照');
 await click('返回');
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 await click('继续编辑');
 expect((getByRole(document.body,'textbox',{name:'参考用途'})as HTMLTextAreaElement).value).toBe('手感与密度对照');

 await act(async()=>fireEvent.keyDown(document.body,{key:'Escape'}));
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 await click('放弃更改离开');
 expect(queryByRole(document.body,'dialog')).toBeNull();

 // Dialog: failed submit keeps guard; success closes cleanly; reopen stays guarded
 await click('引用已有实物');
 choose('已有实物',f.sampleId);
 fill('参考用途','结构对照');
 store.run.mockRejectedValueOnce(new Error('引用保存失败'));
 await click('保存引用');
 expect(getByRole(document.body,'dialog',{name:'引用参考实物',exact:true})).toBeTruthy();
 await click('返回');
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 await click('继续编辑');
 await click('保存引用');
 expect(queryByRole(document.body,'dialog')).toBeNull();

 // Drawer: clean close skips confirmation, dirty close triggers guard
 await click('借送工厂');
 await click('返回');
 expect(queryByRole(document.body,'dialog')).toBeNull();

 await click('借送工厂');
 number('本次数量 1','.25');
 await click('返回');
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 await click('继续编辑');
 expect((getByRole(document.body,'spinbutton',{name:'本次数量 1'})as HTMLInputElement).value).toBe('.25');
 await act(async()=>fireEvent.keyDown(document.body,{key:'Escape'}));
 expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
 await click('放弃更改离开');
 expect(queryByRole(document.body,'dialog')).toBeNull();
});
it('W150: hanging request in old case does not deadlock closing a newly opened reference dialog in another case',async()=>{
 let rejectOld!:(e:Error)=>void;
 store.run.mockImplementationOnce(()=>new Promise((_res,rej)=>{rejectOld=rej;}));
 await click('引用已有实物');
 choose('已有实物',f.sampleId);
 fill('参考用途','旧案挂起请求');
 await click('保存引用');
 expect(store.run).toHaveBeenCalledTimes(1);

 const made=f.run({type:'development.submit',payload:{values:{...f.dev().values,name:'新案参考',style:'REF-C'},fileIds:[]}});
 currentDevId=made.devId;
 store.state=f.state;
 store.workspace={...store.workspace,revision:8};
 render();

 await click('引用已有实物');
 await click('返回');
 expect(queryByRole(document.body,'dialog')).toBeNull();
 await act(async()=>{rejectOld(new Error('旧案迟到失败'));});
 expect(store.dismissError).not.toHaveBeenCalled();
});
it('W150 R2: A -> B -> A scope round-trip does not deadlock close or resubmit, and late old rejection does not clear new lock',async()=>{
 const oldDevId=currentDevId;
 let rejectOld!:(e:Error)=>void;
 let resolveNew!:(v:any)=>void;
 store.run
  .mockImplementationOnce(()=>new Promise((_res,rej)=>{rejectOld=rej;}))
  .mockImplementationOnce(()=>new Promise(res=>{resolveNew=res;}));

 // A: start hanging submit
 await click('引用已有实物');
 choose('已有实物',f.sampleId);
 fill('参考用途','旧 A 挂起请求');
 await click('保存引用');
 expect(store.run).toHaveBeenCalledTimes(1);

 // Switch to B
 const made=f.run({type:'development.submit',payload:{values:{...f.dev().values,name:'中转案参考',style:'REF-D'},fileIds:[]}});
 currentDevId=made.devId;store.state=f.state;store.workspace={...store.workspace,revision:8};render();

 // Switch back to A: can open/close cleanly AND submit a fresh request
 currentDevId=oldDevId;render();
 await click('引用已有实物');
 await click('返回');
 expect(queryByRole(document.body,'dialog')).toBeNull();

 await click('引用已有实物');
 choose('已有实物',f.sampleId);
 fill('参考用途','新 A 请求');
 await click('保存引用');
 expect(store.run).toHaveBeenCalledTimes(2);

 // Old A request rejects late -> must NOT clear new A request lock or pollute error state
 await act(async()=>{rejectOld(new Error('旧 A 迟到失败'));});
 expect(store.dismissError).not.toHaveBeenCalled();
 await click('返回');
 expect(getByRole(document.body,'dialog',{name:'引用参考实物',exact:true})).toBeTruthy();

 // Resolving new A request closes cleanly
 await act(async()=>{resolveNew({result:{referenceId:'ref-new'},revision:9});});
 expect(queryByRole(document.body,'dialog')).toBeNull();
});
it('W181-D: preserves dynamic business labels in reference sample Selects when locale is en-US',async()=>{
 const sample=f.sample();
 sample.name='确认关闭';
 sample.location='财务报表';
 const task=f.state.versions.find(v=>v.id===f.taskId)!;
 task.label='确认关闭';
 task.factory='财务报表';
 const refRes=f.link();
 store.state=f.state;
 await act(async()=>{setInterfaceLanguage('en-US');await ensureEnglishCatalogue();});
 try{
  render();
  // 1) Add dialog: 已有实物 Select preserves sample.name verbatim
  const openAdd=[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()===uiText('引用已有实物'))!;
  await act(async()=>openAdd.click());
  const addOpts=[...document.body.querySelectorAll<HTMLSelectElement>('[role="dialog"] select')].flatMap(s=>[...s.options]);
  expect(addOpts.find(o=>o.value===f.sampleId)?.textContent).toContain('确认关闭');
  const backBtn=[...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b=>b.textContent?.trim()===uiText('返回'))!;
  await act(async()=>backBtn.click());

  // 2) Dispatch drawer: 工厂任务, 参考实物, 本次出库位置 preserve dynamic business labels verbatim
  const openDispatch=[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()===uiText('借送工厂'))!;
  await act(async()=>openDispatch.click());
  const drawerOpts=[...document.body.querySelectorAll<HTMLSelectElement>('[role="dialog"] select')].flatMap(s=>[...s.options]);
  expect(drawerOpts.find(o=>o.value===f.taskId)?.textContent).toBe('确认关闭 · 财务报表');
  expect(drawerOpts.find(o=>o.value===refRes.referenceId)?.textContent).toContain('确认关闭');
  expect(drawerOpts.find(o=>o.value==='财务报表')?.textContent).toContain('财务报表');
 }finally{
  act(()=>{setInterfaceLanguage('zh-CN');});
  localStorage.removeItem('bambook.device.locale');
 }
});
