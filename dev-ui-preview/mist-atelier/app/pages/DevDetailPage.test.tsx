// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DevDetailPage, confirmationFormError, developmentStepStates, localConfirmationTime } from './DevDetailPage';
import { applyMistCommand, createMistState, type MistDev, type MistVersion } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { getByRole, queryByRole } from '@testing-library/dom';
import { ToastProvider } from '../../../../components/mist';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';

const bridge=vi.hoisted(()=>({current:null as any}));
const billingAccess=vi.hoisted(()=>({write:true,qcWrite:true}));
const readIdentity=vi.hoisted(()=>({sessionKey:'session-a',userId:'test-sales',companyId:'company-a'}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>bridge.current}));
vi.mock('../runtime/auth',()=>({useMistSession:()=>({hasPermission:(permission:string)=>permission.startsWith('qc:')?billingAccess.qcWrite:permission!=='products:write'||billingAccess.write}),useOptionalMistSession:()=>({sessionKey:readIdentity.sessionKey,user:{id:readIdentity.userId,companyId:readIdentity.companyId,displayName:'业务员'},hasPermission:(permission:string)=>permission.startsWith('qc:')?billingAccess.qcWrite:permission!=='products:write'||billingAccess.write})}));

describe('version confirmation form',()=>{
  const values={confirmer:'Emma Clarke',organization:'Cedar & Crown',confirmedAt:'2026-10-13T15:10',basis:'电话确认记录',originalText:'Approved'};
  it('requires a real confirmer, occurrence time and basis instead of seed confirmation text',()=>{
    expect(confirmationFormError(values)).toBeNull();
    expect(confirmationFormError({...values,confirmer:''})).toContain('实际确认人');
    expect(confirmationFormError({...values,confirmedAt:''})).toContain('确认时间');
    expect(confirmationFormError({...values,basis:''})).toContain('确认依据');
  });
  it('formats a supplied clock as a datetime-local value rather than a fixed demo date',()=>{
    const date=new Date('2027-03-17T01:05:00Z');expect(localConfirmationTime(date)).toBe('2027-03-17T09:05');
  });
});

let root:Root|undefined,host:HTMLDivElement;const go=vi.fn();
const record: MistDev={id:'dev-a',code:'DEV-A',name:'公司实际开发',style:'STYLE-A',owner:'业务员',customer:'客户',customerId:'customer-a',due:'2026-10-30',dueRel:'待交付',stage:4,state:'已确认',tone:'ok',ver:'R1-A-1',fac:2,img:'coat',factory:'工厂 A',sample:'SP-A',fabric:'羊毛',goal:'真实开发要求',currentVersionId:'va',versionIds:['va','vb'],values:{name:'实际开发',style:'STYLE-A',sizeBase:'M',factories:['工厂 A','工厂 B']} as any,fileIds:[],createdAt:'2026-10-13T00:00:00Z',updatedAt:'2026-10-13T00:00:00Z'};
const version=(id:string,label:string,reviewer:string):MistVersion=>({id,devId:'dev-a',label,factory:`工厂 ${id}`,factoryId:`sup-${id.slice(1)}`,sample:`SP-${id}`,sampleQuantity:2,size:'M',fabric:'羊毛',img:'coat',fileIds:[],returnedAt:'2026-10-12T00:00:00Z',qc:{result:'pass',reviewer,reviewedAt:'2026-10-12T01:00:00Z',report:`QC-${id}`,opinion:`${id}的意见`},confirmations:[],archivedAt:null,note:''});
beforeEach(()=>{billingAccess.write=true;billingAccess.qcWrite=true;(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;go.mockReset();bridge.current={state:{devs:[record],versions:[version('va','R1-A-1','评审 A'),version('vb','R2-B-1','评审 B')],files:[],events:[],orders:[],settings:{profileName:'业务员'}},loading:false,error:'',run:vi.fn(async()=>({requestId:'confirmed',revision:2,result:{devId:'dev-a'}})),uploadFile:vi.fn(),downloadFile:vi.fn()};});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();});
async function mount(versionId='va',customerId?:string){host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<Nav.Provider value={{route:{view:'development/detail',id:'dev-a',versionId,customerId},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevDetailPage/></Nav.Provider>));}
async function click(text:string){const button=[...document.querySelectorAll('button')].find(item=>item.textContent?.trim()===text);expect(button,text).toBeTruthy();await act(async()=>button!.click());}
async function fill(label:string,value:string){const field=[...document.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')===label);const select=field?.querySelector('select');if(select){await act(async()=>{select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));});expect(select.value,label).toBe(value);return;}const input=field?.querySelector('input,textarea') as HTMLInputElement|HTMLTextAreaElement;expect(input,label).toBeTruthy();await act(async()=>{const prototype=input.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));});}

describe('development detail workspace read states',()=>{
  beforeEach(()=>{Object.assign(readIdentity,{sessionKey:'session-a',userId:'test-sales',companyId:'company-a'});bridge.current.workspace={id:'workspace-a',revision:1};bridge.current.refresh=vi.fn(async()=>{});});
  const redraw=async()=>{await act(async()=>root!.render(<Nav.Provider value={{route:{view:'development/detail',id:'dev-a',versionId:'va'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevDetailPage/></Nav.Provider>));};
  it('distinguishes unread and loading from a confirmed missing record',async()=>{
    bridge.current.state=null;await mount();expect(host.textContent).toContain('开发案资料未读取');expect(host.textContent).not.toContain('未找到开发案');
    await act(async()=>{bridge.current.loading=true;});await redraw();expect(host.textContent).toContain('正在读取开发案');expect(host.textContent).not.toContain('未找到开发案');
  });
  it('keeps an initial 503 failure after the shell dismisses its error and recovers only after a successful read',async()=>{
    const saved=bridge.current.state;bridge.current.state=null;bridge.current.error='参考资料读取暂时失败';await mount();expect(host.textContent).toContain('开发案读取失败');expect(host.textContent).not.toContain('未找到开发案');
    bridge.current.error='';await redraw();expect(host.textContent).toContain('开发案读取失败');
    await click('重新读取');expect(bridge.current.refresh).toHaveBeenCalledTimes(1);
    bridge.current.loading=true;await redraw();expect(host.textContent).toContain('正在读取开发案');
    bridge.current.state=saved;bridge.current.loading=false;await redraw();expect(host.textContent).toContain('实际开发');expect(host.textContent).not.toContain('开发案读取失败');expect(bridge.current.run).not.toHaveBeenCalled();
  });
  it('reports a missing object only after a successful snapshot and clears a failed refresh when the same snapshot is reread',async()=>{
    bridge.current.state={...bridge.current.state,devs:[]};await mount();expect(host.textContent).toContain('未找到开发案');
    bridge.current.error='读取暂时失败';await redraw();expect(host.textContent).toContain('开发案读取失败');
    bridge.current.error='';await redraw();expect(host.textContent).toContain('开发案读取失败');
    bridge.current.loading=true;await redraw();bridge.current.loading=false;await redraw();expect(host.textContent).toContain('未找到开发案');expect(host.textContent).not.toContain('读取暂时失败');
  });
  it('retains a known current snapshot while a background refresh fails',async()=>{
    await mount();bridge.current.loading=true;await redraw();expect(host.textContent).toContain('实际开发');bridge.current.loading=false;bridge.current.error='同步暂时失败';await redraw();expect(host.textContent).toContain('实际开发');expect(host.textContent).not.toContain('未找到开发案');
  });
  it.each(['session','company','workspace'] as const)('does not carry a prior failure or record across a %s switch',async(kind)=>{
    await mount();expect(host.textContent).toContain('实际开发');bridge.current.state=null;bridge.current.error='甲司私有读取信息';await redraw();
    if(kind==='session')readIdentity.sessionKey='session-b';else if(kind==='company')readIdentity.companyId='company-b';else bridge.current.workspace={id:'workspace-b',revision:1};
    bridge.current.error='';await redraw();expect(host.textContent).toContain('开发案资料未读取');expect(host.textContent).not.toContain('甲司私有读取信息');expect(host.textContent).not.toContain('实际开发');
  });
});

describe('exact persisted version detail',()=>{
  it('shows a staged version chain, blocks the sample until the greige is handed over and records the handover',async()=>{
    bridge.current.state.versions[0]={...bridge.current.state.versions[0],sample:'',returnedAt:null,qc:null,stages:[{factoryId:'weaver',process:'织造',factory:'吴江织造'},{factoryId:'sup-a',process:'染整',factory:'工厂 va'}]};
    await mount();
    expect(host.querySelector('[data-stage-chain]')?.textContent).toContain('吴江织造（织造） → 工厂 va（染整 · 出样）');
    expect(host.querySelector('[data-handover="0"]')?.textContent).toContain('待交接');
    const sample=[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='登记返样') as HTMLButtonElement;
    expect(sample.disabled).toBe(true);expect(sample.title).toContain('请先登记前道交接：吴江织造 → 工厂 va');
    await click('登记 吴江织造 交接');
    const set=async(name:string,value:string)=>{const el=host.querySelector(`[aria-label="${name}"]`) as HTMLInputElement;await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')!.set!.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));});};
    await set('交接数量','3.5');await set('交接依据','坯样 3.5 米寄染厂 SF1013');
    await click('保存交接');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.stage.handover',payload:expect.objectContaining({devId:'dev-a',versionId:'va',stageIndex:0,quantity:3.5,unit:'米',note:'坯样 3.5 米寄染厂 SF1013'})}));
  });
  it('shows a not-yet-returned factory sample using its planned unit',async()=>{
    bridge.current.state.versions[0]={...bridge.current.state.versions[0],sample:'',sampleQuantity:1,returnedAt:null,qc:null,task:{commonRequirements:'测试',extraRequirements:'',sampleForm:'半成品',sampleQuantity:1,sampleUnit:'套',dueDate:'2026-11-20',syncedAt:'2026-10-16T00:00:00Z',syncedBy:'业务员'}};
    await mount();expect(host.textContent).toContain('未登记 · 1 套');
  });
  it('uses each selected version’s report and sends a real ID, not its display label',async()=>{
    await mount();expect(host.textContent).toContain('评审 A');await click('R2-B-1');expect(host.textContent).toContain('评审 B');expect(host.textContent).not.toContain('评审 A');
    expect(go).toHaveBeenCalledWith('development/detail','dev-a',{versionId:'vb'});
    await fill('实际确认人','实际客户联系人');await fill('所属组织','客户组织');await fill('确认时间','2026-10-13T15:10');await fill('确认依据','会议纪要 37');await fill('需求方原文','Approved');
    await click('保存确认');await click('确认提交');
    expect(bridge.current.run).toHaveBeenCalledWith({type:'development.confirm',payload:{devId:'dev-a',versionId:'vb',result:'approved',confirmer:'实际客户联系人',organization:'客户组织',confirmedAt:'2026-10-13T07:10:00.000Z',basis:'会议纪要 37',originalText:'Approved'}});
    expect(host.querySelector('.mist-measure')).not.toBeNull();
    expect(host.querySelector('.mist-measure')?.textContent).toContain('暂无测量记录');
  });
  it('restores and saves a version-specific confirmation draft',async()=>{
    bridge.current.state.versions[1].confirmationDraft={result:'needs_adjustment',confirmer:'客户 B',organization:'组织 B',confirmedAt:'2026-10-13T00:00:00Z',basis:'本版依据',originalText:'Please revise'};
    await mount('vb');const field=[...host.querySelectorAll('label')].find(item=>item.textContent?.startsWith('实际确认人'))!;expect(field.querySelector('input')?.value).toBe('客户 B');await click('存为草稿');
    expect(bridge.current.run.mock.calls[0][0]).toMatchObject({type:'development.saveConfirmationDraft',payload:{devId:'dev-a',versionId:'vb',draft:{result:'needs_adjustment',confirmer:'客户 B',basis:'本版依据'}}});
  });
  it('does not turn all previous steps done solely because the case summary says archived',()=>{
    const fresh={...version('vb','R2-B-1','评审 B'),returnedAt:null,qc:null};expect(developmentStepStates(record,fresh)).toEqual(['done','now','todo','todo','todo']);
  });
  it('keeps the exact confirmation inputs after the server rejects the command',async()=>{
    bridge.current.run.mockRejectedValueOnce(new Error('服务器拒绝该确认'));await mount();await fill('实际确认人','待确认人');await fill('确认依据','真实依据');await click('保存确认');await click('确认提交');
    expect(document.body.textContent).toContain('服务器拒绝该确认');const field=[...host.querySelectorAll('label')].find(item=>item.textContent?.startsWith('实际确认人'))!;expect(field.querySelector('input')?.value).toBe('待确认人');
  });

  it('restores the original measurement columns and counts only saved measurements for the selected version',async()=>{
    bridge.current.state.versions[0].qc.measurements=[{point:'胸围',standard:112,actual:112.4,tolerance:1},{point:'衣长',standard:104,actual:102,tolerance:1}];
    bridge.current.state.versions[0].qc.appearanceDefects=2;
    await mount();
    const table=host.querySelector('.mist-measure')!;
    expect(table.textContent).toContain('部位');expect(table.textContent).toContain('标准');expect(table.textContent).toContain('实测');expect(table.textContent).toContain('偏差');
    expect(table.textContent).toContain('胸围');expect(table.textContent).toContain('112.4');expect(table.textContent).toContain('-2.0');
    const stats=host.querySelector('#mist-dev-qc .mist-summary-nums')!;
    expect(stats.textContent).toContain('测量点2');expect(stats.textContent).toContain('公差内1');expect(stats.textContent).toContain('需关注1');expect(stats.textContent).toContain('外观缺陷2');
    await click('R2-B-1');expect(host.querySelector('.mist-measure')?.textContent).not.toContain('胸围');expect(host.querySelector('.mist-measure')?.textContent).toContain('暂无测量记录');
    expect(host.querySelector('#mist-dev-qc .mist-summary-nums')?.textContent).not.toContain('24');
  });

  it('saves measured facts on the exact version while leaving the independent QC result unchanged',async()=>{
    const context={id:()=> 'qc-event',now:'2026-10-13T08:00:00Z',actorName:'实际评审'};
    bridge.current.state={...createMistState(context,'empty'),...bridge.current.state};
    bridge.current.run.mockImplementation(async(command:any)=>{const result=applyMistCommand(bridge.current.state,command,context);bridge.current.state=result.state;return{requestId:'qc-request',revision:2,result:result.result};});
    await mount('vb');await click('更新报告');await click('添加测量点');
    await fill('部位 1','胸围');await fill('标准 1（cm）','112');await fill('实测 1（cm）','120');await fill('公差 1（±cm）','1');await fill('外观缺陷数量','3');await click('保存报告');
    expect(bridge.current.run).toHaveBeenCalledWith({type:'development.recordQc',payload:{devId:'dev-a',versionId:'vb',qc:expect.objectContaining({result:'pass',measurements:[{point:'胸围',standard:112,actual:120,tolerance:1}],appearanceDefects:3})}});
    expect(bridge.current.state.versions.find((item:any)=>item.id==='vb').qc.result).toBe('pass');
    expect(bridge.current.state.versions.find((item:any)=>item.id==='va').qc.measurements).toBeUndefined();
    expect(host.querySelector('.mist-measure')?.textContent).toContain('+8.0');
    await click('更新报告');
    const field=[...document.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')==='实测 1（cm）');expect(field?.querySelector('input')?.value).toBe('120');
  });

  it('retains edited measurements after a rejected save and blocks incomplete rows',async()=>{
    bridge.current.run.mockRejectedValueOnce(new Error('测量保存失败'));
    await mount();await click('更新报告');await click('添加测量点');await click('保存报告');
    expect(bridge.current.run).not.toHaveBeenCalled();expect(document.body.textContent).toContain('第 1 个测量点');
    await fill('部位 1','袖长');await fill('标准 1（cm）','63.5');await fill('实测 1（cm）','64.1');await fill('公差 1（±cm）','1');await click('保存报告');
    expect(document.body.textContent).toContain('测量保存失败');
    const field=[...document.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')==='实测 1（cm）');expect(field?.querySelector('input')?.value).toBe('64.1');
  });

  it('reloads saved measurements on reopening and clears unsaved rows when changing versions',async()=>{
    bridge.current.state.versions[0].qc.measurements=[{point:'肩宽',standard:46,actual:46.2,tolerance:1}];
    await mount();await click('更新报告');await fill('实测 1（cm）','48');await click('取消');
    await act(async()=>getByRole(getByRole(document.body,'dialog',{name:'离开此页面？'}),'button',{name:'放弃更改离开'}).click());
    expect(bridge.current.state.versions[0].qc.measurements[0].actual).toBe(46.2);
    await click('R2-B-1');await click('更新报告');expect(document.body.textContent).not.toContain('实测 1（cm）');await click('取消');
    await click('R1-A-1');await click('更新报告');
    const field=[...document.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')==='实测 1（cm）');expect(field?.querySelector('input')?.value).toBe('46.2');
  });

  it('does not attach a recovered A-version upload to B after changing versions',async()=>{
    bridge.current.uploadFile.mockImplementation(async()=>{bridge.current.pending={kind:'upload',requestId:'upload-a'};throw Error('上传结果待核对');});
    bridge.current.recover=vi.fn(async()=>{bridge.current.pending=null;return{requestId:'upload-a',revision:3,result:{fileId:'file-for-a'}};});
    await mount();await click('更新报告');
    const input=document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input,'files',{value:[new File(['report'],'a-report.pdf',{type:'application/pdf'})],configurable:true});
    await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
    await click('取消');await click('R2-B-1');await click('更新报告');await click('核对原操作结果');
    const field=[...document.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')==='报告编号或附件');expect(field?.querySelector('input')?.value).toBe('QC-vb');
    expect(document.body.textContent).toContain('未自动关联当前版本');
  });
});

describe('development plan factory source and return context',()=>{
 it('keeps customer return context when changing versions and returning',async()=>{await mount('va','customer-a');await click('R2-B-1');expect(go).toHaveBeenCalledWith('development/detail','dev-a',{versionId:'vb',customerId:'customer-a'});await click('返回客户档案');expect(go).toHaveBeenCalledWith('crm','customer-a',{customerId:'customer-a'});});
 it('edits plan factories using actual suppliers and can add one without losing plan input',async()=>{
  bridge.current.state.market={suppliers:[{id:'live',name:'真实新增工厂',type:'成衣加工',capabilities:'缝制',status:'active'}]};bridge.current.state.drafts=[];
  await mount();await act(async()=>document.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!.click());await click('编辑开发计划');await fill('开发目标','保留的计划目标');expect(document.body.textContent).toContain('真实新增工厂');expect(document.body.textContent).not.toContain('江南成衣');
  const candidate=[...document.querySelectorAll('label')].find(label=>label.textContent==='真实新增工厂')?.querySelector<HTMLInputElement>('input');expect(candidate).toBeTruthy();await act(async()=>candidate!.click());await click('保存计划');expect(bridge.current.run).toHaveBeenCalledWith({type:'development.update',payload:{devId:'dev-a',patch:expect.objectContaining({goal:'保留的计划目标',factories:expect.arrayContaining(['live'])})}});
 });
});


describe('development tab return',()=>{
 const back=async()=>{const link=[...document.body.querySelectorAll<HTMLElement>('button,a')].find(item=>item.textContent?.trim()==='开发与寻样');expect(link).toBeTruthy();await act(async()=>link!.click());};
 it('returns a garment development to the 成衣开发 tab',async()=>{await mount();await back();expect(go).toHaveBeenLastCalledWith('development',undefined,{section:'garment'});});
 it('returns a fabric development to the 面料开发 tab',async()=>{bridge.current.state.devs=[{...bridge.current.state.devs[0],values:{...bridge.current.state.devs[0].values,domain:'fabric'}}];await mount();await back();expect(go).toHaveBeenLastCalledWith('development',undefined,{section:'fabric'});});
});
describe('fabric exact version detail',()=>{
 const useFabric=()=>{bridge.current.state.devs=[{...record,img:'clay',values:{...record.values,domain:'fabric',category:'斜纹',sizeBase:'',sampleForm:'米样',sampleUnit:'米'}}];bridge.current.state.versions[0]={...bridge.current.state.versions[0],qc:null,returnedAt:null,sample:'',size:''};};
 it.each([false,true])('shows workbench measurements on the exact fabric version alongside optional fabric facts (%s)',async withFabricFacts=>{
  useFabric();bridge.current.state.versions[0].qc={result:'reject',reviewer:'面料QC',reviewedAt:'2026-10-29T00:00:00Z',report:'FQ-001',opinion:'经向超差',measurements:[{point:'水洗尺寸变化率·经向（%）',standard:0,actual:4.2,tolerance:3}],...(withFabricFacts?{fabricMeasurements:[{property:'克重',actual:141,unit:'g/m²'}]}:{})};
  await mount();const panel=host.querySelector('#mist-dev-qc')!;
  expect(panel.textContent).toContain('水洗尺寸变化率·经向（%）');expect(panel.querySelector('.mist-measure')?.textContent).toContain('4.2');expect(panel.querySelector('.mist-measure')?.textContent).not.toContain('cm');expect(panel.textContent).not.toContain('暂无实测记录');
  if(withFabricFacts)expect(panel.textContent).toContain('141 g/m²');
  await click('R2-B-1');expect(panel.textContent).not.toContain('水洗尺寸变化率');expect(panel.textContent).toContain('暂无实测记录');
 });
 it('records an actual decimal metre sample and shows no garment size or stock photo',async()=>{
  useFabric();await mount();expect(host.textContent).not.toContain('尺码');expect(host.textContent).toContain('暂无图片');expect(host.querySelector('.mist-thumb img')).toBeNull();await click('登记返样');await fill('实物编号','QA-FABRIC-REAL');await fill('数量 / 长度','1.25');await fill('实际位置','样品架A');await click('保存返样');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.recordSample',payload:expect.objectContaining({devId:'dev-a',versionId:'va',quantity:1.25,form:'米样',unit:'米',location:'样品架A'})}));
 });
 it('records independent fabric measurements using fabric permission and no garment tolerance',async()=>{
  useFabric();bridge.current.state.versions[0].returnedAt='2026-10-13T00:00:00Z';await mount();await click('录入报告');expect(document.body.textContent).not.toContain('尺寸测量');expect(document.body.textContent).not.toContain('公差内');await fill('报告编号或附件','QC-FABRIC-TEST');await click('添加面料实测');await fill('实测项目 1','克重');await fill('实测值 1','260');await fill('原单位 1','g/m²');await click('保存报告');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.recordQc',payload:expect.objectContaining({domain:'fabric',versionId:'va',qc:expect.objectContaining({measurements:[],fabricMeasurements:[{property:'克重',actual:260,unit:'g/m²'}],result:'pass'})})}));
 });
});


it('keeps rejected fabric sample input and feedback inside the still-open dialog',async()=>{
 bridge.current.state.devs=[{...record,values:{...record.values,domain:'fabric',sampleForm:'米样',sampleUnit:'米'}}];bridge.current.state.versions[0]={...bridge.current.state.versions[0],qc:null,returnedAt:null,size:''};bridge.current.run.mockRejectedValueOnce(new Error('来源版本已更新，请核对'));await mount();await click('登记返样');await fill('实物编号','保留实物编号');await fill('数量 / 长度','1.25');await click('保存返样');const modal=document.querySelector('[role="dialog"]')!;expect(modal.textContent).toContain('来源版本已更新，请核对');expect(modal.textContent).toContain('返样尚未保存');expect([...modal.querySelectorAll('input')].some(i=>i.value==='1.25')).toBe(true);
});

describe('BB-DEV-7 QC gate on the detail page',()=>{
  const fail=(state:any,id:string,opinion='袖长超差 1.5cm')=>{const v=state.versions.find((row:any)=>row.id===id);v.qc={...v.qc,result:'reject',opinion};};
  const button=(text:string)=>[...document.querySelectorAll('button')].find(item=>item.textContent?.trim()===text) as HTMLButtonElement|undefined;
  it('blocks confirmation on a failed QC and offers rework, resample and abandon for garments',async()=>{
    fail(bridge.current.state,'va');await mount();
    expect(host.textContent).toContain('QC 不通过 · 不能记录确认');expect(host.textContent).toContain('袖长超差 1.5cm');
    expect(button('保存确认')).toBeUndefined();expect(host.textContent).not.toContain('请填写确认人');expect(button('整改复检')).toBeTruthy();expect(button('重新打样')).toBeTruthy();expect(button('放弃本版')).toBeTruthy();
    expect(button('更新报告')!.disabled).toBe(true);
    await click('整改复检');await fill('整改要求','袖长改短');await click('确认整改复检');
    expect(bridge.current.run).toHaveBeenCalledWith({type:'development.qc.decide',payload:{devId:'dev-a',versionId:'va',decision:'rework',note:'袖长改短'}});
  });
  it('requires an abandon reason and keeps other versions confirmable',async()=>{
    fail(bridge.current.state,'va');await mount();await click('放弃本版');
    expect(button('确认放弃本版')!.disabled).toBe(true);await fill('放弃原因','工厂能力不足');await click('确认放弃本版');
    expect(bridge.current.run).toHaveBeenCalledWith({type:'development.qc.decide',payload:{devId:'dev-a',versionId:'va',decision:'abandon',note:'工厂能力不足'}});
    await act(async()=>root!.unmount());root=undefined;host.remove();
    const v=bridge.current.state.versions.find((row:any)=>row.id==='va');v.qcDecision={kind:'abandon',note:'工厂能力不足',decidedAt:'2026-10-16T00:00:00Z',decidedBy:'业务员'};
    await mount();expect(host.textContent).toContain('本版已放弃 · 不采用');expect(host.textContent).toContain('不采用');
    await click('R2-B-1');expect(host.textContent).not.toContain('本版已放弃');expect(button('整改复检')).toBeUndefined();
  });
  it('fabric failures have no rework; resample pre-fills the QC opinion into a new round',async()=>{
    fail(bridge.current.state,'va','克重偏低 20g');bridge.current.state.devs[0].values={...bridge.current.state.devs[0].values,domain:'fabric',sampleForm:'米样',sampleUnit:'米'};bridge.current.state.rounds=[];bridge.current.state.market={suppliers:[]};
    await mount();expect(button('整改复检')).toBeUndefined();await click('重新打样');
    const textarea=[...document.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')==='本轮共同要求')!.querySelector('textarea')!;
    expect(textarea.value).toContain('克重偏低 20g');expect(document.body.textContent).toContain('重新打样 · 来源 R1-A-1 QC 不通过');
    await click('下一步：逐厂要求');
    const submit=[...document.querySelectorAll('button')].find(item=>item.textContent?.startsWith('建立 '))!;await act(async()=>submit.click());
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.round.create',payload:expect.objectContaining({devId:'dev-a',factories:['sup-a'],referenceVersionIds:['va'],resampleFromVersionId:'va',factoryTasks:[expect.objectContaining({factory:'sup-a',sampleForm:'米样',sampleUnit:'米'})]})}));
  });
  it('shows 需关注 with the QC opinion for a conditional pass and still allows confirmation',async()=>{
    const v=bridge.current.state.versions.find((row:any)=>row.id==='va');v.qc={...v.qc,result:'conditional',opinion:'领口略紧，量产前确认'};
    await mount();expect(host.textContent).toContain('需关注 · QC 有保留通过');expect(host.textContent).toContain('领口略紧，量产前确认');
    await fill('实际确认人','客户');await fill('确认时间','2026-10-13T15:10');await fill('确认依据','邮件');expect(button('保存确认')!.disabled).toBe(false);
  });
  it('shows every earlier QC after a rework and offers a re-inspection',async()=>{
    const v=bridge.current.state.versions.find((row:any)=>row.id==='va');v.qcHistory=[{...v.qc,result:'reject',opinion:'第一次不通过',decision:{kind:'rework',note:'改袖长',decidedAt:'2026-10-14T00:00:00Z',decidedBy:'业务员'}}];v.qc=null;
    await mount();expect(host.textContent).toContain('历次 QC');expect(host.textContent).toContain('第一次不通过');expect(host.textContent).toContain('整改复检 · 改袖长');expect(button('提交复检')!.disabled).toBe(false);expect(button('保存确认')!.disabled).toBe(true);
  });
});

describe('BB-DEV-10 version links and product conversion',()=>{
  const button=(text:string)=>[...document.querySelectorAll('button')].find(item=>item.textContent?.trim()===text) as HTMLButtonElement|undefined;
  it('converts a conditionally passed version without customer confirmation, using the version factory as supplier',async()=>{
    const st=bridge.current.state;st.market={suppliers:[{id:'sup-b',name:'工厂 vb'}],products:[],quotations:[]};const v=st.versions.find((row:any)=>row.id==='vb');v.qc={...v.qc,result:'conditional',opinion:'袖口需关注'};
    await mount('vb');expect(button('转为产品档案')!.disabled).toBe(false);await click('转为产品档案');expect(document.body.textContent).toContain('袖口需关注');
    await fill('公司产品编码','GA-R2B');expect(button('建立产品档案')!.disabled).toBe(true);await fill('产品名称','双面呢大衣');await click('建立产品档案');
    expect(bridge.current.run).toHaveBeenCalledWith({type:'market.product.fromVersion',payload:{devId:'dev-a',versionId:'vb',sku:'GA-R2B',name:'双面呢大衣',supplierId:'sup-b'}});
  });
  it('blocks conversion without a passing QC and shows the reason',async()=>{
    const v=bridge.current.state.versions.find((row:any)=>row.id==='va');v.qc={...v.qc,result:'reject'};await mount('va');
    expect(button('转为产品档案')!.disabled).toBe(true);expect(host.textContent).toContain('本版 QC 不通过，不能转为产品档案');
  });
  it('shows the archive number with a link and lists the exact sample, QC task, quotation and order of this version only',async()=>{
    const st=bridge.current.state;
    st.market={suppliers:[],products:[{id:'prod-1',sku:'GA-2711',name:'实际档案',sourceDevId:'dev-a',sourceVersionId:'vb'}],quotations:[{id:'q-1',code:'QT-0001',lines:[{sourceVersionId:'vb'}],convertedOrderId:'o-2'},{id:'q-2',code:'QT-OTHER',lines:[{sourceVersionId:'va'}]}]};
    st.fulfillment={samples:[{id:'s-1',code:'SM-0001',name:'R2-B 实物',source:{kind:'version',devId:'dev-a',versionId:'vb'}},{id:'s-2',code:'SM-OTHER',name:'其他',source:{kind:'version',devId:'dev-a',versionId:'va'}}],qcTasks:[{id:'t-1',code:'QC-T-1',kind:'sample',factory:'工厂 vb',source:{kind:'version',devId:'dev-a',versionId:'vb'}}]};
    st.orders=[{id:'o-1',code:'SO-0001',customerId:'customer-a'},{id:'o-2',code:'SO-0002',customerId:'customer-a'},{id:'o-3',code:'SO-UNRELATED',customerId:'customer-a'}];st.orderLines=[{id:'l-1',orderId:'o-1',sourceVersionId:'vb'}];
    await mount('vb');const text=[...host.childNodes].map(node=>{const copy=node.cloneNode(true) as HTMLElement;copy.querySelectorAll?.('[data-dev-billing]').forEach(item=>item.remove());return copy.textContent;}).join('');// 开发案级费用卡按整案列出实物，不属于本版关联范围。
    for(const code of ['GA-2711','SM-0001','QC-T-1','QT-0001','SO-0001','SO-0002'])expect(text).toContain(code);
    for(const code of ['SM-OTHER','QT-OTHER','SO-UNRELATED'])expect(text).not.toContain(code);
    expect(button('转为产品档案')).toBeUndefined();
    await act(async()=>[...host.querySelectorAll('button')].find(item=>item.textContent?.trim()==='GA-2711')!.click());expect(go).toHaveBeenCalledWith('products','prod-1');
  });
});

describe('BB-DEV-6/8 fabric physical forms and dispatch on the version detail',()=>{
 const metre={id:'s-m',code:'SMP-0002',name:'测试',category:'面料',form:'米样',unit:'米',quantity:5,available:5,location:'架B',size:'',color:'',source:{kind:'version',devId:'dev-a',versionId:'va'},fileIds:[],note:'',createdAt:'2026-10-12T00:00:00Z'};
 const colour={...metre,id:'s-c',code:'SMP-0001',form:'色样',unit:'份',quantity:3,available:3,location:'架A'};
 const useFabric=(samples:object[])=>{const st=bridge.current.state;st.devs=[{...record,img:'clay',values:{...record.values,domain:'fabric',category:'斜纹',sizeBase:'',sampleForm:'色样',sampleUnit:'份'}}];st.versions[0]={...st.versions[0],sample:'R1-A-实物',size:''};st.fulfillment={samples,sampleMovements:[],qcTasks:samples.map((sample:any)=>({id:'q-'+sample.id,source:sample.source,sampleId:sample.id,kind:'sample',state:'reported',reportIds:['r-'+sample.id]})),qcReports:samples.map((sample:any)=>({id:'r-'+sample.id,taskId:'q-'+sample.id,result:'pass',scopeRevision:sample.qualityRevision||1}))};};
 async function choose(label:string,value:string){const field=[...document.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')===label);const select=field?.querySelector('select') as HTMLSelectElement;expect(select,label).toBeTruthy();await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')!.set!.call(select,value);select.dispatchEvent(new Event('change',{bubbles:true}));});}
 it('lists every form with its own balance and appends a metre sample to the same version',async()=>{
  useFabric([colour]);await mount();expect(host.textContent).toContain('本版实物与寄样');expect(host.textContent).toContain('3 / 3 份');
  await click('追加形态');await choose('实物形态','米样');await fill('数量（米）','2');await fill('存放位置','架B');await click('保存形态');
  expect(bridge.current.run).toHaveBeenCalledWith({type:'development.version.addSampleForm',payload:{devId:'dev-a',versionId:'va',form:'米样',quantity:2,unit:'米',location:'架B',color:''}});
 });
 it('dispatches the exact selected sample within its available balance, fee optional',async()=>{
  useFabric([colour,metre]);await mount();expect(host.textContent).toContain('5 / 5 米');
  await click('寄样');await choose('寄出实物','s-m');await fill('寄出数量（米）','6');await fill('收件方','客户 Anna');
  expect(document.body.textContent).toContain('超过可用余额 5 米');expect([...document.querySelectorAll('button')].find(b=>b.textContent?.trim()==='确认寄出')!.disabled).toBe(true);
  await fill('寄出数量（米）','2');await fill('运单号','SF123');await click('确认寄出');
  expect(bridge.current.run).toHaveBeenCalledWith({type:'development.sample.dispatch',payload:{devId:'dev-a',versionId:'va',purpose:'confirmation',sampleId:'s-m',quantity:2,recipient:'客户 Anna',trackingNo:'SF123',note:'',fee:null}});
 });
 it('selects the actual source position before dispatching stock stored in multiple places',async()=>{
  useFabric([{...metre,location:'多个位置',positions:[{location:'架A',available:1},{location:'架B',available:4}]}]);await mount();
  await click('寄样');await fill('寄出数量（米）','2');await fill('收件方','客户 Anna');
  const submit=()=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()==='确认寄出')!;
  expect(submit().disabled).toBe(true);
  await choose('本次出库位置','架A');expect(submit().disabled).toBe(true);expect(document.body.textContent).toContain('所选位置');
  await choose('本次出库位置','架B');expect(submit().disabled).toBe(false);await click('确认寄出');
  expect(bridge.current.run).toHaveBeenCalledWith({type:'development.sample.dispatch',payload:{devId:'dev-a',versionId:'va',purpose:'confirmation',sampleId:'s-m',quantity:2,recipient:'客户 Anna',trackingNo:'',note:'',fee:null,sourceLocation:'架B'}});
 });
 it('requires choosing which forms a confirmation covers when the version has several',async()=>{
  useFabric([colour,metre]);await mount();
  await fill('实际确认人','实际客户');await fill('确认依据','邮件');
  const save=()=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()==='保存确认')!;
  expect(save().disabled).toBe(true);
  const box=[...document.querySelectorAll('label.mist-check')].find(item=>item.textContent?.includes('米样 · SMP-0002'))!.querySelector('input')!;
  await act(async()=>box.click());expect(save().disabled).toBe(false);
  await click('保存确认');await click('确认提交');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.confirm',payload:expect.objectContaining({versionId:'va',sampleIds:['s-m']})}));
 });
 it('restores confirmed forms and permits a new confirmation when only its physical scope changes',async()=>{
  useFabric([colour,metre]);
  bridge.current.state.versions[0].confirmations=[{id:'confirmed-colour',result:'approved',confirmer:'客户',organization:'客户公司',confirmedAt:'2026-10-13T08:00:00Z',basis:'确认邮件',originalText:'Approved',recordedAt:'2026-10-13T08:00:00Z',recordedBy:'业务员',samples:[{sampleId:colour.id,code:colour.code,form:colour.form,unit:colour.unit}]}];
  await mount();
  const check=(code:string)=>[...document.querySelectorAll('label.mist-check')].find(item=>item.textContent?.includes(code))!.querySelector('input')!;
  expect(check(colour.code).checked).toBe(true);
  expect([...document.querySelectorAll('button')].find(b=>b.textContent?.trim()==='本版已记录')!.disabled).toBe(true);
  await act(async()=>{check(colour.code).click();check(metre.code).click();});
  const save=[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()==='保存确认')!;expect(save.disabled).toBe(false);
  await click('存为草稿');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.saveConfirmationDraft',payload:expect.objectContaining({draft:expect.objectContaining({samples:[{sampleId:metre.id,code:metre.code,form:metre.form,unit:metre.unit}]})})}));
  await click('保存确认');await click('确认提交');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.confirm',payload:expect.objectContaining({sampleIds:[metre.id],basis:'确认邮件'})}));
 });
 it('restores the selected forms from a saved confirmation draft',async()=>{
  useFabric([colour,metre]);bridge.current.state.versions[0].confirmationDraft={result:'approved',confirmer:'客户',organization:'客户公司',confirmedAt:'2026-10-13T08:00:00Z',basis:'草稿',originalText:'OK',samples:[{sampleId:metre.id,code:metre.code,form:metre.form,unit:metre.unit}]};
  await mount();const checkbox=[...document.querySelectorAll('label.mist-check')].find(item=>item.textContent?.includes(metre.code))!.querySelector('input')!;expect(checkbox.checked).toBe(true);
 });
 it('lets a missing dispatch fee be added later',async()=>{
  useFabric([{...metre,available:3}]);bridge.current.state.versions[0].dispatches=[{id:'d-1',sampleId:'s-m',sampleCode:'SMP-0002',form:'米样',unit:'米',quantity:2,recipient:'客户 Anna',trackingNo:'SF123',fee:null,note:'',movementId:'m-1',recordedAt:'2026-10-16T00:00:00Z',recordedBy:'业务员'}];
  await mount();expect(host.textContent).toContain('SF123');await click('补登费用');await fill('寄样费','28.50');await click('保存费用');
  expect(bridge.current.run).toHaveBeenCalledWith({type:'development.sample.dispatchFee',payload:{devId:'dev-a',versionId:'va',dispatchId:'d-1',fee:{amount:28.5,currency:'CNY'}}});
 });
});
describe('development cost and customer billing UI',()=>{
 const sample={id:'s-m',code:'SMP-0002',name:'测试',category:'面料',form:'米样',unit:'米',quantity:5,available:5,location:'架B',size:'',color:'',source:{kind:'version',devId:'dev-a',versionId:'va'},fileIds:[],note:'',createdAt:'2026-10-12T00:00:00Z'};
 const setup=(charged:boolean,billing:object={makingFees:[]})=>{const st=bridge.current.state;st.devs=[{...record,values:{...record.values,charged},billing}];st.fulfillment={samples:[sample],sampleMovements:[],qcTasks:[]};st.invoices=[];};
 it('records company costs without turning them into customer charges',async()=>{
  setup(true);await mount();expect((getByRole(host,'button',{name:'开具发票'}) as HTMLButtonElement).disabled).toBe(true);
  await click('本案支出');await click('登记制作费');await fill('金额','120');await fill('币种','EUR');await click('保存');
  expect(bridge.current.run).toHaveBeenCalledWith({type:'development.fee.recordMaking',payload:{devId:'dev-a',sampleId:'s-m',amount:120,currency:'EUR'}});
 });
 it('requires explicit customer charges and a formal file before business issuance',async()=>{
  setup(true,{makingFees:[],charges:[{id:'charge',versionIds:['va'],description:'客户约定开发费',amount:300,currency:'USD',evidence:'客户约定',at:'',actor:'业务'}]});await mount();
  await act(async()=>getByRole(host,'checkbox',{name:'客户约定开发费'}).click());await click('开具发票');
  expect((getByRole(document.body,'button',{name:'确认开票'}) as HTMLButtonElement).disabled).toBe(true);
  const uploaded={id:'pdf',name:'invoice.pdf',mimeType:'application/pdf',size:5,storageKey:'invoice',createdAt:''};bridge.current.uploadFile.mockImplementation(async()=>{bridge.current.state.files.push(uploaded);return uploaded;});
  const input=document.querySelector('input[type="file"]')!;
  await act(async()=>{Object.defineProperty(input,'files',{value:[new File(['pdf'],'invoice.pdf',{type:'application/pdf'})]});input.dispatchEvent(new Event('change',{bubbles:true}));});
  await click('确认开票');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.billing.issue',payload:expect.objectContaining({devId:'dev-a',chargeIds:['charge'],fileIds:['pdf']})}));
 });
 it('allows costs but has no customer-charge entry for free development',async()=>{setup(false);await mount();expect(host.textContent).toContain('不向客户收费');expect(host.textContent).not.toContain('添加收费项');await click('本案支出');expect(getByRole(host,'button',{name:'添加额外费用'})).toBeTruthy();});
 it('withdraws an old pending cost request without issuing its amount',async()=>{setup(true,{makingFees:[],request:{id:'old',state:'pending',invoiceIds:[],totals:[{currency:'CNY',amount:1020}]}});await mount();await click('撤回原申请');await fill('撤回原因','按客户约定重新核对');await click('确认撤回');expect(bridge.current.run).toHaveBeenCalledWith({type:'development.billing.withdraw',payload:{devId:'dev-a',reason:'按客户约定重新核对'}});});
 it('hides billing mutations from read-only users',async()=>{setup(true);billingAccess.write=false;await mount();expect(host.textContent).not.toContain('添加收费项');expect(host.textContent).not.toContain('开具发票');await click('本案支出');expect(host.textContent).not.toContain('添加额外费用');expect(host.textContent).not.toContain('登记制作费');});

});

it('does not turn a placeholder garment key into a photograph when no image was uploaded',async()=>{
 bridge.current.state.devs[0]={...record,values:{...record.values,domain:'garment'}};
 await mount();expect(host.querySelector('#mist-dev-version img')).toBeNull();expect(host.textContent).toContain('暂无图片');
});

it('keeps the development report read-only for a business account without the matching QC permission',async()=>{
 billingAccess.qcWrite=false;bridge.current.state.devs[0]={...record,values:{...record.values,domain:'garment'}};bridge.current.state.versions[0].qc=null;
 await mount();const button=getByRole(host,'button',{name:'录入报告'}) as HTMLButtonElement;expect(button.disabled).toBe(true);await act(async()=>button.click());expect(bridge.current.run).not.toHaveBeenCalled();
});

it('keeps customer confirmation inactive while QC is pending or rejected',()=>{
 const pending={...version('va','R1-A','QC'),qc:null};expect(developmentStepStates(record,pending).slice(2)).toEqual(['now','todo','todo']);
 const rejected={...pending,qc:{...version('va','R1-A','QC').qc!,result:'reject' as const}};expect(developmentStepStates(record,rejected).slice(2)).toEqual(['blocked','todo','todo']);
});

it('blocks customer-confirmation shipping for NOK but permits an explicit factory-rework purpose with a reason',async()=>{
 const sample={id:'s-nok',code:'SMP-NOK',name:'首样',form:'开发样',unit:'件',quantity:1,available:1,location:'样品室',size:'M',color:'蓝',source:{kind:'version',devId:'dev-a',versionId:'va'}};
 bridge.current.state.devs[0]={...record,values:{...record.values,domain:'garment'}};
 bridge.current.state.versions[0]={...version('va','R1-A','QC'),qc:{...version('va','R1-A','QC').qc!,result:'reject'}};
 bridge.current.state.fulfillment={samples:[sample],sampleMovements:[],qcTasks:[],qcReports:[]};await mount();await click('寄样');await fill('寄出数量（件）','1');await fill('收件方','客户');
 expect((getByRole(document.body,'button',{name:'确认寄出'}) as HTMLButtonElement).disabled).toBe(true);expect(document.body.textContent).toContain('不能寄客户确认样');
 const purpose=getByRole(document.body,'combobox',{name:'寄送用途'}) as HTMLSelectElement;await act(async()=>{purpose.value='rework';purpose.dispatchEvent(new Event('change',{bubbles:true}));});
  expect((getByRole(document.body,'button',{name:'确认寄出'}) as HTMLButtonElement).disabled).toBe(true);await fill('收件方','原工厂');await fill('用途说明','首样仅作对比，重新打样');await click('确认寄出');
  expect(bridge.current.run).toHaveBeenCalledWith({type:'development.sample.dispatch',payload:expect.objectContaining({sampleId:'s-nok',purpose:'rework',recipient:'原工厂',note:'首样仅作对比，重新打样'})});expect(bridge.current.state.versions[0].qc.result).toBe('reject');
});

it('hides all development write controls for read-only accounts while keeping QC permission intact, and marks abandon confirm as danger',async()=>{
  bridge.current.state.versions[0]={...version('va','R1-A','QC'),qc:{...version('va','R1-A','QC').qc!,result:'reject'}};
  billingAccess.write=false;billingAccess.qcWrite=true;
  await mount('va');
  const findBtn=(label:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()===label||b.getAttribute('aria-label')===label);
  for(const label of ['整改复检','重新打样','放弃本版','登记返样','存为草稿','保存确认','转为产品档案','成果留档','更多','开新一轮']){
    expect(findBtn(label),label).toBeUndefined();
  }
  expect(queryByRole(host,'button',{name:/开新一轮/})).toBeNull();
  // QC 检验权限保持不变（有 qcWrite 时更新/录入报告按钮仍存在）
  expect(findBtn('更新报告')).toBeTruthy();

  // 有 products:write 时，放弃本版确认弹窗的确认按钮为 danger
  await act(async()=>root!.unmount());root=undefined;host.remove();
  billingAccess.write=true;
  await mount('va');
  await click('放弃本版');
  const confirmAbandon=[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()==='确认放弃本版');
  expect(confirmAbandon?.getAttribute('data-variant')).toBe('danger');
});

it('closes the pre-opened blank popup window when printing a notice fails with a network error',async()=>{
  bridge.current.fileUrl=(file:{id:string})=>`/api/files/${file.id}`;
  bridge.current.state.files=[{id:'notice-file-1',name:'SN-1.pdf',mimeType:'application/pdf',size:128,storageKey:'ws/notice-file-1',createdAt:'2026-10-13T00:00:00Z'}];
  bridge.current.state.versions[0]={
    ...version('va','R1-A-1','评审 A'),
    notices:[{
      id:'notice-1',
      noticeNo:'SN-2026-0001',
      seq:1,
      fileId:'notice-file-1',
      fileName:'SN-1.pdf',
      generatedAt:'2026-10-13T01:00:00Z',
      generatedBy:'业务员',
      snapshot:{dueDate:'2026-10-30',attachments:[]},
    }],
  } as any;
  const fakeWin={close:vi.fn(),location:{href:''}} as unknown as Window;
  const openSpy=vi.spyOn(window,'open').mockReturnValue(fakeWin);
  const fetchSpy=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('打印连接失败'));
  try{
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
    await act(async()=>root!.render(<ToastProvider><Nav.Provider value={{route:{view:'development/detail',id:'dev-a',versionId:'va'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevDetailPage/></Nav.Provider></ToastProvider>));
    await act(async()=>{
      getByRole(host,'button',{name:'打印'}).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(openSpy).toHaveBeenCalledWith('','_blank');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fakeWin.close).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('打印连接失败');
  }finally{
    openSpy.mockRestore();
    fetchSpy.mockRestore();
  }
});

describe('W68-Fix-E modal failure visibility, busy locks, pending guard, handover errors and i18n',()=>{
  const deferred=()=>{let resolve!:(v:any)=>void,reject!:(e:unknown)=>void;const promise=new Promise<any>((res,rej)=>{resolve=res;reject=rej;});return{promise,resolve,reject};};
  const openMore=async()=>act(async()=>{document.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!.click();});

  it('surfaces failures directly inside confirm, revise, archive and edit dialogs',async()=>{
    await mount();
    // confirm
    bridge.current.run.mockRejectedValueOnce(new Error('确认被拒绝'));
    await fill('实际确认人','客户甲');await fill('确认依据','邮件确认');
    await click('保存确认');await click('确认提交');
    let modal=getByRole(document.body,'dialog');
    expect(modal.textContent).toContain('确认尚未保存');
    expect(modal.textContent).toContain('确认被拒绝');
    await click('取消');

    // revise
    bridge.current.run.mockRejectedValueOnce(new Error('改版失败'));
    await openMore();await click('基于本版发起修改');await fill('本次修改要求','加长 2cm');await click('建立新版本');
    modal=getByRole(document.body,'dialog');
    expect(modal.textContent).toContain('新版本尚未建立');
    expect(modal.textContent).toContain('改版失败');
    await click('取消');
    await act(async()=>getByRole(getByRole(document.body,'dialog',{name:'离开此页面？'}),'button',{name:'放弃更改离开'}).click());

    // archive
    bridge.current.run.mockRejectedValueOnce(new Error('留档失败'));
    await click('成果留档');await click('确认留档');
    modal=getByRole(document.body,'dialog');
    expect(modal.textContent).toContain('尚未留档');
    expect(modal.textContent).toContain('留档失败');
    await click('取消');

    // edit
    bridge.current.run.mockRejectedValueOnce(new Error('计划更新失败'));
    await openMore();await click('编辑开发计划');await click('保存计划');
    modal=getByRole(document.body,'dialog');
    expect(modal.textContent).toContain('计划尚未保存');
    expect(modal.textContent).toContain('计划更新失败');
  });

  it('disables cancel buttons, inputs and fabricMeasurements while busy and guards unsaved edit dialog unload',async()=>{
    bridge.current.state.devs=[{...record,values:{...record.values,domain:'fabric',sampleForm:'米样',sampleUnit:'米'}}];
    bridge.current.state.versions[0]={...bridge.current.state.versions[0],qc:null,returnedAt:'2026-10-13T00:00:00Z',size:''};
    await mount();

    // edit dialog unsaved guard + busy lock
    await openMore();await click('编辑开发计划');
    await fill('开发目标','修改后的开发目标');
    const unload=new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    const editReq=deferred();bridge.current.run.mockReturnValueOnce(editReq.promise);
    await click('保存计划');
    let modal=getByRole(document.body,'dialog');
    expect((getByRole(modal,'button',{name:'取消'}) as HTMLButtonElement).disabled).toBe(true);
    expect([...modal.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('input,textarea')].every(el=>el.disabled)).toBe(true);
    await act(async()=>{editReq.reject(new Error('超时'));await editReq.promise.catch(()=>{});});
    await click('取消');
    await act(async()=>getByRole(getByRole(document.body,'dialog',{name:'离开此页面？'}),'button',{name:'放弃更改离开'}).click());

    // revise dialog busy lock
    const revReq=deferred();bridge.current.run.mockReturnValueOnce(revReq.promise);
    await openMore();await click('基于本版发起修改');await fill('本次修改要求','调整克重');await click('建立新版本');
    modal=getByRole(document.body,'dialog');
    expect((getByRole(modal,'button',{name:'取消'}) as HTMLButtonElement).disabled).toBe(true);
    expect(modal.querySelector('textarea')!.disabled).toBe(true);
    await act(async()=>{revReq.reject(new Error('超时'));await revReq.promise.catch(()=>{});});
    await click('取消');
    await act(async()=>getByRole(getByRole(document.body,'dialog',{name:'离开此页面？'}),'button',{name:'放弃更改离开'}).click());

    // archive dialog busy lock
    const arcReq=deferred();bridge.current.run.mockReturnValueOnce(arcReq.promise);
    await click('成果留档');await click('确认留档');
    modal=getByRole(document.body,'dialog');
    expect((getByRole(modal,'button',{name:'取消'}) as HTMLButtonElement).disabled).toBe(true);
    await act(async()=>{arcReq.reject(new Error('超时'));await arcReq.promise.catch(()=>{});});
    await click('取消');

    // sample dialog busy lock
    const smpReq=deferred();bridge.current.run.mockReturnValueOnce(smpReq.promise);
    await click('登记返样');await fill('实物编号','FB-1');await fill('数量 / 长度','1.5');await click('保存返样');
    modal=getByRole(document.body,'dialog');
    expect((getByRole(modal,'button',{name:'取消'}) as HTMLButtonElement).disabled).toBe(true);
    expect([...modal.querySelectorAll<HTMLInputElement|HTMLSelectElement>('input,select')].every(el=>el.disabled)).toBe(true);
    await act(async()=>{smpReq.reject(new Error('超时'));await smpReq.promise.catch(()=>{});});
    await click('取消');
    await act(async()=>getByRole(getByRole(document.body,'dialog',{name:'离开此页面？'}),'button',{name:'放弃更改离开'}).click());

    // fabricMeasurements busy lock
    const qcReq=deferred();bridge.current.run.mockReturnValueOnce(qcReq.promise);
    await click('录入报告');await fill('报告编号或附件','FQ-BUSY');await click('添加面料实测');
    await fill('实测项目 1','克重');await fill('实测值 1','240');await fill('原单位 1','g/m²');
    await click('保存报告');
    modal=getByRole(document.body,'dialog');
    expect((getByRole(modal,'button',{name:'取消'}) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole(modal,'button',{name:'移除此项'}) as HTMLButtonElement).disabled).toBe(true);
    expect([...modal.querySelectorAll<HTMLInputElement>('input')].filter(el=>el.type!=='file').every(el=>el.disabled)).toBe(true);
    await act(async()=>{qcReq.reject(new Error('超时'));await qcReq.promise.catch(()=>{});});
    await click('取消');
    await act(async()=>getByRole(getByRole(document.body,'dialog',{name:'离开此页面？'}),'button',{name:'放弃更改离开'}).click());
  });

  it('disables submit actions when workspace has a pending write and catches handover errors visibly',async()=>{
    bridge.current.pending={kind:'command',command:{type:'development.update'}};
    bridge.current.state.versions[0]={...bridge.current.state.versions[0],sample:'',returnedAt:null,qc:null,stages:[{factoryId:'weaver',process:'织造',factory:'织造厂'},{factoryId:'sup-a',process:'染整',factory:'染整厂'}]};
    await mount();
    await openMore();await click('编辑开发计划');
    expect((getByRole(getByRole(document.body,'dialog'),'button',{name:'保存计划'}) as HTMLButtonElement).disabled).toBe(true);
    await click('取消');

    bridge.current.pending=null;
    await act(async()=>root!.render(<Nav.Provider value={{route:{view:'development/detail',id:'dev-a',versionId:'va'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevDetailPage/></Nav.Provider>));
    bridge.current.run.mockRejectedValueOnce(new Error('前道交接被拒绝'));
    await click('登记 织造厂 交接');
    const set=async(name:string,value:string)=>{const el=host.querySelector(`[aria-label="${name}"]`) as HTMLInputElement;await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')!.set!.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));});};
    await set('交接数量','2');await set('交接依据','坯布寄出单号');
    await click('保存交接');
    expect(host.textContent).toContain('前道交接被拒绝');
    expect(host.textContent).toContain('交接尚未保存');
  });

  it('disables minor dialog cancel and textarea while busy',async()=>{
    bridge.current.state.devs=[{...record,values:{...record.values,domain:'garment'}}];
    bridge.current.state.versions[0]={...bridge.current.state.versions[0],returnedAt:'2026-10-12T00:00:00Z',minor:undefined};
    await mount();
    await openMore();await click('记录小调整');await fill('改了什么','领口微调');
    const minorReq=deferred();bridge.current.run.mockReturnValueOnce(minorReq.promise);
    await click('生成小版本');
    const modal=getByRole(document.body,'dialog');
    expect((getByRole(modal,'button',{name:'取消'}) as HTMLButtonElement).disabled).toBe(true);
    expect(modal.querySelector('textarea')!.disabled).toBe(true);
    await act(async()=>{minorReq.reject(new Error('超时'));await minorReq.promise.catch(()=>{});});
    expect(modal.textContent).toContain('超时');
  });

  it('W120: renders sample unit with uiUnit in en-US for both garment and fabric developments',async()=>{
    try{
      await act(async()=>{
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      // Fabric with '个' -> 'pcs'
      bridge.current.state.devs=[{...record,values:{...record.values,domain:'fabric',sampleUnit:'个'}}];
      bridge.current.state.versions=[{...version('va','R1-A-1','评审 A'),sampleUnit:'个'}];
      await mount('va');
      expect(host.textContent).toContain('SP-va · 2 pcs');
      await act(async()=>root!.unmount());root=undefined;host.remove();

      // Garment unreturned task with '个' -> 'pcs'
      bridge.current.state.devs=[{...record,values:{...record.values,domain:'garment'}}];
      bridge.current.state.versions=[{...version('va','R1-A-1','评审 A'),returnedAt:null,task:{sampleUnit:'个'} as any}];
      await mount('va');
      expect(host.textContent).toContain('SP-va · 2 pcs');
      await act(async()=>root!.unmount());root=undefined;host.remove();

      // Garment returned version without task.sampleUnit -> default fallback '件' -> 'pcs'
      bridge.current.state.devs=[{...record,values:{...record.values,domain:'garment'}}];
      bridge.current.state.versions=[{...version('va','R1-A-1','评审 A'),returnedAt:'2026-10-12T00:00:00Z',task:undefined}];
      await mount('va');
      expect(host.textContent).toContain('SP-va · 2 pcs');
      await act(async()=>root!.unmount());root=undefined;host.remove();

      // Fabric with missing unit -> 'Unit pending'
      bridge.current.state.devs=[{...record,values:{...record.values,domain:'fabric',sampleUnit:''}}];
      bridge.current.state.versions=[{...version('va','R1-A-1','评审 A'),sampleUnit:''}];
      await mount('va');
      expect(host.textContent).toContain('SP-va · 2 Unit pending');
    }finally{
      act(()=>{setInterfaceLanguage('zh-CN');});
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W122: guards dirty edit/revise/minor/sample/qc dialogs on close while keeping submit close paths direct',async()=>{
    const closeByHeader=async(modal:HTMLElement)=>{
      const closeBtn=getByRole(modal,'button',{name:'关闭'});
      await act(async()=>closeBtn.click());
    };
    const assertDirtyGuard=async(titleMatch:RegExp)=>{
      // Header close button
      let modal=getByRole(document.body,'dialog',{name:titleMatch});
      await closeByHeader(modal);
      let guardDlg=getByRole(document.body,'dialog',{name:'离开此页面？'});
      await act(async()=>getByRole(guardDlg,'button',{name:'继续编辑'}).click());
      expect(getByRole(document.body,'dialog',{name:titleMatch})).toBeTruthy();

      // Footer Cancel button
      modal=getByRole(document.body,'dialog',{name:titleMatch});
      await act(async()=>getByRole(modal,'button',{name:'取消'}).click());
      guardDlg=getByRole(document.body,'dialog',{name:'离开此页面？'});
      await act(async()=>getByRole(guardDlg,'button',{name:'继续编辑'}).click());
      expect(getByRole(document.body,'dialog',{name:titleMatch})).toBeTruthy();

      // Discard closes both
      await act(async()=>getByRole(getByRole(document.body,'dialog',{name:titleMatch}),'button',{name:'取消'}).click());
      await act(async()=>getByRole(getByRole(document.body,'dialog',{name:'离开此页面？'}),'button',{name:'放弃更改离开'}).click());
      expect(queryByRole(document.body,'dialog',{name:titleMatch})).toBeNull();
    };

    // edit
    bridge.current.state.devs=[{...record,values:{...record.values,domain:'garment'}}];
    bridge.current.state.versions[0]={...bridge.current.state.versions[0],returnedAt:'2026-10-12T00:00:00Z',minor:undefined};
    await mount();
    await openMore();await click('编辑开发计划');await fill('开发目标','未保存目标');
    await assertDirtyGuard(/编辑开发计划/);

    // revise
    await openMore();await click('基于本版发起修改');await fill('本次修改要求','未保存改版');
    await assertDirtyGuard(/发起新一版/);

    // minor
    await openMore();await click('记录小调整');await fill('改了什么','未保存小调');
    await assertDirtyGuard(/记录小调整/);

    // sample (also verify discarding resets draft and baseline on reopen)
    await click('登记返样');await fill('实物编号','未保存样品');
    await assertDirtyGuard(/返样实物/);
    await click('登记返样');
    const sampleModal=getByRole(document.body,'dialog',{name:/返样实物/});
    const sampleInput=[...sampleModal.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')==='实物编号')?.querySelector('input')!;
    expect(sampleInput.value).toBe('SP-va');
    await act(async()=>getByRole(sampleModal,'button',{name:'取消'}).click());
    expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();

    // qc
    await click('更新报告');await fill('评审意见','未保存意见');
    await assertDirtyGuard(/QC 报告/);

    // Confirm form dirty + clean dialog closes without prompt; discarding a dirty dialog preserves confirmDirty guard
    await fill('实际确认人','暂存确认人');
    await openMore();await click('编辑开发计划');
    await closeByHeader(getByRole(document.body,'dialog',{name:/编辑开发计划/}));
    expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
    await openMore();await click('编辑开发计划');await fill('开发目标','要放弃的目标');
    await assertDirtyGuard(/编辑开发计划/);
    const unload=new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    // Submit close path still closes directly without prompting
    await openMore();await click('编辑开发计划');await fill('开发目标','已提交目标');
    await click('保存计划');
    expect(queryByRole(document.body,'dialog',{name:/编辑开发计划/})).toBeNull();
    expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
  });

  it('W122: renders sample unit options with uiUnit in en-US and falls back safely when crypto.randomUUID is absent',async()=>{
    const originalCrypto=globalThis.crypto;
    try{
      await act(async()=>{
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      bridge.current.state.devs=[{...record,values:{...record.values,domain:'fabric',sampleForm:'色样',sampleUnit:'个'}}];
      bridge.current.state.versions=[{...version('va','R1-A-1','评审 A'),qc:null,returnedAt:'2026-10-13T00:00:00Z',size:'',sampleForm:'色样',sampleUnit:'个'}];

      Object.defineProperty(globalThis,'crypto',{value:{},configurable:true});
      await mount('va');
      await click('Register sample');
      const unitSelect=getByRole(document.body,'combobox',{name:'Actual unit'}) as HTMLSelectElement;
      const optionTexts=[...unitSelect.options].map(o=>({value:o.value,text:o.textContent}));
      expect(optionTexts).toContainEqual({value:'个',text:'pcs'});
      expect(optionTexts).toContainEqual({value:'米',text:'m'});
      await act(async()=>getByRole(getByRole(document.body,'dialog'),'button',{name:'Cancel'}).click());

      // Adding two fabric measurements consecutively works cleanly without crypto.randomUUID collisions
      await click('Enter report');
      await click('Add Fabric Measurement');
      await click('Add Fabric Measurement');
      expect(document.body.textContent).toContain('Measurement Item 1');
      expect(document.body.textContent).toContain('Measurement Item 2');
    }finally{
      Object.defineProperty(globalThis,'crypto',{value:originalCrypto,configurable:true});
      act(()=>{setInterfaceLanguage('zh-CN');});
      localStorage.removeItem('bambook.device.locale');
    }
  });
});

describe('W144 DevDetailPage expectedRevision locking',()=>{
  const redraw=async(versionId='va')=>{await act(async()=>root!.render(<Nav.Provider value={{route:{view:'development/detail',id:'dev-a',versionId},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevDetailPage/></Nav.Provider>));};
  it('captures revision 0 on dialog open, keeps it across background advances and failed retries, and advances monotonically without regressing',async()=>{
    bridge.current.workspace={id:'ws-dev',revision:0};
    bridge.current.run
      .mockRejectedValueOnce(new Error('409 conflict'))
      .mockResolvedValueOnce({requestId:'s-ok',revision:3,result:{devId:'dev-a'}})
      .mockResolvedValueOnce({requestId:'a-ok',revision:4,result:{devId:'dev-a'}})
      .mockResolvedValueOnce({requestId:'e-ok',result:{devId:'dev-a'}});
    await mount('va');
    await click('登记返样');
    await fill('实物编号','SP-LOCK');
    // Background advances workspace revision to 5 before submit
    bridge.current.workspace={id:'ws-dev',revision:5};
    await redraw('va');
    await click('保存返样');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.recordSample'}),
      {expectedRevision:0},
    );
    // Dialog stays open and retry still sends captured revision 0
    await click('保存返样');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.recordSample'}),
      {expectedRevision:0},
    );

    // Stale workspace revision 1 must not regress receipt revision 3
    bridge.current.workspace={id:'ws-dev',revision:1};
    await redraw('va');
    await click('成果留档');
    await click('确认留档');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      {type:'development.archive',payload:{devId:'dev-a',versionId:'va'}},
      {expectedRevision:3},
    );

    // Next action gets revision 4, returns receipt WITHOUT revision -> marks 4 as consumed
    await act(async()=>document.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!.click());
    await click('编辑开发计划');
    await fill('开发目标','更新目标');
    await click('保存计划');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.update'}),
      {expectedRevision:4},
    );

    // Stale workspace revision 4 <= consumed 4 -> omit expectedRevision rather than re-capturing stale 4
    bridge.current.workspace={id:'ws-dev',revision:4};
    await redraw('va');
    await act(async()=>document.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!.click());
    await click('编辑开发计划');
    await click('保存计划');
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);
  });

  it('locks dirty inline confirmation form revision when workspace advances, forwards it to confirm dialog and draft save',async()=>{
    bridge.current.workspace={id:'ws-dev',revision:2};
    bridge.current.run.mockResolvedValue({requestId:'c-ok',revision:6,result:{devId:'dev-a'}});
    await mount('va');
    // Make confirmation form dirty at revision 2
    await fill('实际确认人','张总');
    // Background advances workspace revision to 8 while form is dirty
    bridge.current.workspace={id:'ws-dev',revision:8};
    await redraw('va');
    await click('存为草稿');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.saveConfirmationDraft'}),
      {expectedRevision:2},
    );

    // Now form is clean; live revision advances monotonically to max(workspace=8, receipt=6) = 8.
    // Edit again to lock at 8, advance workspace to 9, and submit confirm dialog.
    await fill('确认依据','邮件确认');
    bridge.current.workspace={id:'ws-dev',revision:9};
    await redraw('va');
    await click('保存确认');
    await click('确认提交');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.confirm'}),
      {expectedRevision:8},
    );
  });

  it('drops stale A→B→A in-flight receipt so it cannot close new dialog or overwrite revision',async()=>{
    bridge.current.workspace={id:'ws-dev',revision:2};
    let resolveLate!: (v:any)=>void;
    bridge.current.run.mockImplementationOnce(()=>new Promise(r=>{resolveLate=r;}));
    await mount('va');
    await click('成果留档');
    await click('确认留档');
    // Switch va -> vb -> va while first request is in flight
    await redraw('vb');
    await redraw('va');
    await act(async()=>{resolveLate({requestId:'late',revision:99,result:{devId:'dev-a'}});});
    await click('成果留档');
    bridge.current.run.mockResolvedValueOnce({requestId:'fresh',revision:3,result:{devId:'dev-a'}});
    await click('确认留档');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      {type:'development.archive',payload:{devId:'dev-a',versionId:'va'}},
      {expectedRevision:2},
    );
  });

  it('locks roundEdit, product, revise, minor, qcDecide, notice and sync open revisions',async()=>{
    bridge.current.state.devs=[{...record,values:{...record.values,domain:'garment'}}];
    bridge.current.state.settings={...bridge.current.state.settings,companyProfile:{legalName:'测试公司'}};
    bridge.current.state.market={suppliers:[{id:'sup-a',name:'工厂 va',type:'成衣加工',capabilities:'缝制',status:'active'}]};
    bridge.current.state.rounds=[{id:'round-1',devId:'dev-a',number:1,label:'第 1 轮',requirements:'原要求',targetDate:'2026-10-30',versionIds:['va'],referenceVersionIds:[],fileIds:[],createdAt:'2026-10-12T00:00:00Z',createdBy:'业务员'}];
    bridge.current.state.versions[0]={...bridge.current.state.versions[0],returnedAt:null,roundId:'round-1',roundNumber:1,task:{commonRequirements:'旧要求',extraRequirements:'',sampleForm:'成衣',sampleQuantity:1,sampleUnit:'件',dueDate:'2026-10-30',syncedAt:'2026-10-12T00:00:00Z',syncedBy:'业务员'},qc:{result:'conditional',reviewer:'评审 A',reviewedAt:'2026-10-12T01:00:00Z',report:'QC-va',opinion:'可转'}};
    bridge.current.workspace={id:'ws-dev',revision:5};
    await mount('va');

    // 1) roundEdit
    await click('修改共同要求');
    bridge.current.workspace={id:'ws-dev',revision:7};
    await redraw('va');
    await fill('本轮共同要求','新要求');
    bridge.current.run.mockResolvedValueOnce({requestId:'re',revision:8,result:{devId:'dev-a'}});
    await click('保存共同要求');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      {type:'development.round.updateRequirements',payload:{devId:'dev-a',roundId:'round-1',requirements:'新要求'}},
      {expectedRevision:5},
    );

    // 2) sync (uses liveRevision = max(workspace=7, receipt=8) = 8)
    bridge.current.run.mockResolvedValueOnce({requestId:'sy',revision:9,result:{devId:'dev-a'}});
    await click('同步 R1-A-1');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      {type:'development.version.syncRequirements',payload:{devId:'dev-a',versionId:'va'}},
      {expectedRevision:8},
    );

    // Restore returnedAt for notice / product / minor / revise checks
    bridge.current.state.versions[0]={...bridge.current.state.versions[0],returnedAt:'2026-10-12T00:00:00Z'};
    await redraw('va');

    // 3) notice.generate (uses liveRevision = 9)
    bridge.current.run.mockResolvedValueOnce({requestId:'nt',revision:10,result:{devId:'dev-a'}});
    await click('生成通知单');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      {type:'development.notice.generate',payload:{devId:'dev-a',versionId:'va'}},
      {expectedRevision:9},
    );

    // 4) product conversion (captures 10, advances workspace to 12 before submit)
    await click('转为产品档案');
    bridge.current.workspace={id:'ws-dev',revision:12};
    await redraw('va');
    await fill('产品名称','测试款');
    await fill('公司产品编码','SKU-10');
    bridge.current.run.mockResolvedValueOnce({requestId:'pd',revision:13,result:{productId:'p-1'}});
    await click('建立产品档案');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'market.product.fromVersion',payload:expect.objectContaining({versionId:'va',sku:'SKU-10'})}),
      {expectedRevision:10},
    );

    // 5) minor (captures 13, advances workspace to 15 before submit)
    await act(async()=>document.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!.click());
    await click('记录小调整');
    bridge.current.workspace={id:'ws-dev',revision:15};
    await redraw('va');
    await fill('改了什么','领口微调');
    bridge.current.run.mockResolvedValueOnce({requestId:'mn',revision:16,result:{devId:'dev-a'}});
    await click('生成小版本');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      {type:'development.version.recordMinor',payload:{devId:'dev-a',versionId:'va',change:'领口微调'}},
      {expectedRevision:13},
    );

    // 6) revise (captures 16, advances workspace to 18 before submit)
    await act(async()=>document.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!.click());
    await click('基于本版发起修改');
    bridge.current.workspace={id:'ws-dev',revision:18};
    await redraw('va');
    await fill('本次修改要求','重新打样');
    bridge.current.run.mockResolvedValueOnce({requestId:'rv',revision:19,result:{devId:'dev-a'}});
    await click('建立新版本');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      {type:'development.revise',payload:{devId:'dev-a',versionId:'va',note:'重新打样'}},
      {expectedRevision:16},
    );

    // 7) qcDecide (reject version, captures 19, advances workspace to 21)
    bridge.current.state.versions[0]={...bridge.current.state.versions[0],qc:{result:'reject',reviewer:'评审 A',reviewedAt:'2026-10-12T01:00:00Z',report:'QC-va',opinion:'袖长超差'}};
    await redraw('va');
    await click('放弃本版');
    bridge.current.workspace={id:'ws-dev',revision:21};
    await redraw('va');
    await fill('放弃原因','工艺不足');
    bridge.current.run.mockResolvedValueOnce({requestId:'dec',revision:22,result:{devId:'dev-a'}});
    await click('确认放弃本版');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.qc.decide',payload:expect.objectContaining({decision:'abandon'})}),
      {expectedRevision:19},
    );
  });

  it('locks stage handover on form open, preserves on 409 retry, clears lock on cancel/reopen and on recoverWrite',async()=>{
    bridge.current.state.versions[0]={...bridge.current.state.versions[0],sample:'',returnedAt:null,qc:null,stages:[{factoryId:'weaver',process:'织造',factory:'吴江织造'},{factoryId:'sup-a',process:'染整',factory:'工厂 va'}]};
    bridge.current.workspace={id:'ws-dev',revision:3};
    const setInput=async(name:string,value:string)=>{const el=host.querySelector(`[aria-label="${name}"]`) as HTMLInputElement|HTMLTextAreaElement;await act(async()=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')!.set!.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));});};
    await mount('va');

    // Open handover form at revision 3, then background advances to 7
    await click('登记 吴江织造 交接');
    bridge.current.workspace={id:'ws-dev',revision:7};
    await redraw('va');
    await setInput('交接数量','2');
    await setInput('交接依据','坯样寄出');

    // First submit fails with 409 -> still sends captured 3, retry also sends 3
    bridge.current.run.mockRejectedValueOnce(new Error('409 conflict'));
    await click('保存交接');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.stage.handover'}),
      {expectedRevision:3},
    );
    bridge.current.run.mockRejectedValueOnce(new Error('409 again'));
    await click('保存交接');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.stage.handover'}),
      {expectedRevision:3},
    );

    // Cancel on dirty handover form prompts unsaved guard; confirming discard clears the deadlocked revision so reopening captures live revision 7
    await click('取消');
    await click('放弃更改离开');
    await click('登记 吴江织造 交接');
    await setInput('交接数量','2.5');
    await setInput('交接依据','核对后重寄');
    bridge.current.run.mockResolvedValueOnce({requestId:'ho-ok',revision:8,result:{devId:'dev-a'}});
    await click('保存交接');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.stage.handover',payload:expect.objectContaining({quantity:2.5})}),
      {expectedRevision:7},
    );

    // recoverWrite on a pending handover clears handover lock and advances receipt revision
    await click('登记 吴江织造 交接');
    bridge.current.pending={kind:'command',expectedRevision:8,command:{type:'development.stage.handover',payload:{devId:'dev-a',versionId:'va'}}};
    bridge.current.recover=vi.fn(async()=>{bridge.current.pending=null;return{requestId:'ho-rec',revision:9,result:{devId:'dev-a'}};});
    bridge.current.workspace={id:'ws-dev',revision:8};
    await redraw('va');
    await click('核对原操作结果');
    await setInput('交接数量','3');
    await setInput('交接依据','恢复后再登记');
    bridge.current.run.mockResolvedValueOnce({requestId:'ho-next',revision:10,result:{devId:'dev-a'}});
    await click('保存交接');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.stage.handover',payload:expect.objectContaining({quantity:3})}),
      {expectedRevision:9},
    );
  });

  it('keeps confirmRevisionRef monotonic when saveConfirmationDraft receives an older or missing receipt during external advance',async()=>{
    bridge.current.workspace={id:'ws-dev',revision:2};
    await mount('va');
    await fill('实际确认人','张总');

    // Case 1: in-flight draft save gets older receipt revision 4 while workspace advanced to 10 and user keeps editing
    let resolveOlder!: (v:any)=>void;
    bridge.current.run.mockImplementationOnce(()=>new Promise(r=>{resolveOlder=r;}));
    await click('存为草稿');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.saveConfirmationDraft'}),
      {expectedRevision:2},
    );
    bridge.current.workspace={id:'ws-dev',revision:10};
    await redraw('va');
    await fill('确认依据','飞行期补充依据');
    await act(async()=>{resolveOlder({requestId:'d-old',revision:4,result:{devId:'dev-a'}});});

    // Next save must use 10 (never regress to older receipt revision 4)
    let resolveMissing!: (v:any)=>void;
    bridge.current.run.mockImplementationOnce(()=>new Promise(r=>{resolveMissing=r;}));
    await click('存为草稿');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.saveConfirmationDraft'}),
      {expectedRevision:10},
    );

    // Case 2: in-flight draft save gets receipt WITHOUT revision while workspace advanced to 12 and user keeps editing
    bridge.current.workspace={id:'ws-dev',revision:12};
    await redraw('va');
    await fill('所属组织','飞行期补充组织');
    await act(async()=>{resolveMissing({requestId:'d-missing',result:{devId:'dev-a'}});});

    bridge.current.run.mockResolvedValueOnce({requestId:'d-final',revision:13,result:{devId:'dev-a'}});
    await click('存为草稿');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.saveConfirmationDraft'}),
      {expectedRevision:12},
    );
  });

  it('W180-C R1: unlocks 恢复开发案 immediately when workspace.revision advances after a consumed revision or across workspace switch',async()=>{
    const closedDev:MistDev={
      ...record,
      closure:{id:'close-1',kind:'cancelled',at:'2026-10-13T02:00:00Z',by:'业务员',reason:'暂缓开发'},
    };
    bridge.current.state={...bridge.current.state,devs:[closedDev]};
    bridge.current.workspace={id:'ws-reopen-a',revision:2};
    await mount('va');

    const reopenBtn=()=>[...document.querySelectorAll('button')].find(item=>item.textContent?.trim()==='恢复开发案') as HTMLButtonElement;
    // Open actions -> reopen enabled at revision 2
    await act(async()=>getByRole(host,'button',{name:'更多'}).click());
    expect(reopenBtn().disabled).toBe(false);

    // Run an edit whose receipt omits revision -> consumes revision 2
    bridge.current.run.mockResolvedValueOnce({requestId:'edit-no-rev',result:{devId:'dev-a'}});
    await click('编辑开发计划');
    await click('保存计划');
    await act(async()=>getByRole(host,'button',{name:'更多'}).click());
    expect(reopenBtn().disabled).toBe(true);

    // Advance workspace.revision from 2 -> 3: must unlock immediately on the very render with revision 3
    bridge.current.workspace={id:'ws-reopen-a',revision:3};
    await redraw('va');
    expect(reopenBtn().disabled).toBe(false);

    // Consume revision 3, then switch to another workspace still at revision 3 -> must unlock immediately
    bridge.current.run.mockResolvedValueOnce({requestId:'edit-no-rev-2',result:{devId:'dev-a'}});
    await click('编辑开发计划');
    await click('保存计划');
    await act(async()=>getByRole(host,'button',{name:'更多'}).click());
    expect(reopenBtn().disabled).toBe(true);

    bridge.current.workspace={id:'ws-reopen-b',revision:3};
    await redraw('va');
    expect(reopenBtn()).toBeUndefined();
    await act(async()=>getByRole(host,'button',{name:'更多'}).click());
    expect(reopenBtn().disabled).toBe(false);

    // Clicking 恢复开发案 submits with expectedRevision 3
    bridge.current.run.mockResolvedValueOnce({requestId:'reopen-ok',revision:4,result:{devId:'dev-a'}});
    await click('恢复开发案');
    await fill('恢复原因','客户重启打样');
    await click('确认恢复');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({type:'development.reopen',payload:expect.objectContaining({devId:'dev-a',closureId:'close-1',reason:'客户重启打样'})}),
      {expectedRevision:3},
    );
  });

  it('W5-C: guards qcLabel/resultLabel against prototype keys, handles invalid timestamps safely, and navigates on development.version.recordMinor recovery',async()=>{
    bridge.current.state.versions[0]={
      ...bridge.current.state.versions[0],
      qc:{
        result:'toString' as any,
        reviewer:'QC甲',
        reviewedAt:'invalid-date',
        report:'R-PROTO',
        opinion:'安全渲染',
        measurements:[],
      },
      qcHistory:[{
        result:'constructor' as any,
        reviewer:'QC乙',
        reviewedAt:'2026-10-12T08:00:00Z',
        report:'R-HIST',
        opinion:'历史记录',
      } as any],
      confirmations:[{
        id:'c-proto',
        result:'toString' as any,
        confirmer:'客户',
        organization:'客户公司',
        confirmedAt:'not-a-timestamp',
        basis:'邮件',
        originalText:'',
      } as any],
    };
    await mount('va');
    expect(host.textContent).toContain('R-PROTO');
    expect(host.textContent).not.toContain('function toString');
    expect(host.textContent).not.toContain('function Object');
    expect(host.textContent).not.toContain('NaN');

    // Pending recovery for development.version.recordMinor navigates to the recovered versionId
    bridge.current.pending={
      requestId:'req-minor',
      command:{type:'development.version.recordMinor',payload:{devId:'dev-a'}},
      status:'pending',
    };
    bridge.current.recover=vi.fn().mockResolvedValue({
      status:'succeeded',
      result:{devId:'dev-a',versionId:'va-minor-1'},
    });
    await redraw('va');
    go.mockClear();
    await click('核对原操作结果');
    expect(go).toHaveBeenCalledWith('development/detail','dev-a',{versionId:'va-minor-1'});
  });
});
