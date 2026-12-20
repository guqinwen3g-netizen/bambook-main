// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DevDetailPage } from './DevDetailPage';
import { DevListPage } from './DevListPage';
import { compareStorageKey } from './DevCompare';
import { DevRoundsCard, NewRoundDialog, RoundRequirementsDialog, newRoundError, previewRoundLabels, roundTasks } from './DevRounds';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import {developmentTaskClosePlan} from '../../../../server/src/shared/mistDevelopmentTaskLifecycle';
import {getByRole,fireEvent} from '@testing-library/dom';
import { developmentNoticeContent, developmentNoticeFingerprint } from '../../../../server/src/shared/mistDevelopmentNotice';
import fs from 'node:fs';
import path from 'node:path';

const bridge=vi.hoisted(()=>({current:null as any}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>bridge.current}));
vi.mock('../runtime/auth',()=>({useOptionalMistSession:()=>({sessionKey:'test',user:{id:'sales',displayName:'业务员'},hasPermission:()=>true}),useMistSession:()=>({sessionKey:'test',user:{id:'sales',displayName:'业务员'},hasPermission:()=>true})}));

let root:Root|undefined,host:HTMLDivElement,state:MistState,devId='';const go=vi.fn();
let n=0;const ctx:MistContext={id:()=>`ui-${++n}`,now:'2026-10-16T09:00:00Z',actorName:'业务员',actorId:'sales'};
const supplier=(name:string)=>({id:name,code:name,name,type:'成衣工厂',capabilities:'缝制',status:'active',country:'',address:'',capacity:0,capacityUnit:'件',leadDays:0,blockReason:'',contacts:[],fileIds:[],note:'',createdAt:ctx.now,updatedAt:ctx.now}) as any;
const apply=(command:MistCommand)=>{const r=applyMistCommand(state,command,ctx);state=r.state;return r;};
function render(versionId?:string){return root!.render(<Nav.Provider value={{route:{view:'development/detail',id:devId,versionId},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevDetailPage/></Nav.Provider>);}
beforeEach(async()=>{
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;go.mockReset();state=createMistState(ctx,'empty');
  state.customers.push({id:'c',name:'测试客户',code:'C',country:'',city:'',industry:'',owner:'',grade:'',currency:'EUR',terms:'',incoterm:'',categories:'',creditLimit:0,since:''} as any);
  state.market.suppliers.push(...['A厂','B厂','C厂','D厂'].map(supplier));
  devId=apply({type:'development.submit',payload:{values:{name:'轮次大衣',customer:'c',style:'ST',season:'AW',category:'大衣',kind:'new',fabric:'羊毛',color:'灰',target:'',sizeBase:'M',goal:'首轮',factories:['A厂','B厂','C厂'],due:'2026-10-30',collaborators:[],sampleQuantity:1},fileIds:[]}}).result.devId!;
  const run=vi.fn(async(command:MistCommand)=>{const r=apply(command);bridge.current={...bridge.current,state,workspace:{id:'test',revision:(bridge.current.workspace?.revision||1)+1,developmentTaskClosePlans:{[devId]:developmentTaskClosePlan(state,state.devs.find(d=>d.id===devId)!)}}};await act(async()=>render(r.result.versionId));return{requestId:'r',revision:bridge.current.workspace.revision,result:r.result};});
  bridge.current={state,workspace:{id:'test',revision:1,developmentTaskClosePlans:{[devId]:developmentTaskClosePlan(state,state.devs.find(d=>d.id===devId)!) }},loading:false,error:'',run,uploadFile:vi.fn(async(file:File)=>{const id='file-'+file.name;state={...state,files:[...state.files,{id,name:file.name,mimeType:'text/plain',size:1,storageKey:id,createdAt:ctx.now}]};bridge.current={...bridge.current,state};return state.files.at(-1);}),downloadFile:vi.fn(),fileUrl:()=>''};
  host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>render());
});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();});
const button=(text:string)=>[...document.querySelectorAll('button')].find(item=>item.textContent?.trim()===text);
async function click(text:string){const target=button(text);expect(target,text).toBeTruthy();await act(async()=>target!.click());}
async function check(group:string,label:string){const box=[...document.querySelectorAll(`[aria-label="${group}"] label.mist-check`)].find(item=>item.textContent?.startsWith(label))?.querySelector('input') as HTMLInputElement;expect(box,label).toBeTruthy();await act(async()=>box.click());}
async function fill(label:string,value:string){const field=[...document.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')===label);const input=field?.querySelector('input,textarea') as HTMLInputElement;expect(input,label).toBeTruthy();await act(async()=>{const prototype=input.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}
const roundText=(number:number)=>document.querySelector(`[data-round="${number}"]`)?.textContent||'';
const versionCard=(round:number,label:string)=>document.querySelector(`[data-round="${round}"] [data-version="${label}"]`)?.textContent||'';
const taskText=(label:string)=>document.querySelector(`[data-task="${label}"]`)?.textContent||'';
async function fillIn(group:string,label:string,value:string){const field=[...document.querySelectorAll(`[aria-label="${group}"] label`)].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')===label);const input=field?.querySelector('input,textarea') as HTMLInputElement;expect(input,group+label).toBeTruthy();await act(async()=>{const prototype=input.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}

describe('BB-DEV-2 round card and new-round dialog',()=>{
  it('opens R2 with only C and new D, previews R2-C-2 / R2-D-1 and keeps R1 unchanged',async()=>{
    expect(versionCard(1,'R1-A-1')).toContain('A厂');expect(versionCard(1,'R1-C-1')).toContain('C厂');
    const r1=roundText(1);
    await click('开新一轮');
    expect(document.body.textContent).toContain('开启第 2 轮');
    expect(document.querySelector('[aria-label="开新一轮步骤"] [aria-current="step"]')?.textContent).toContain('参考版本');
    await check('参考版本','R1-C-1');await click('下一步：参与工厂');
    expect(button('请至少选择一家参与工厂')?.disabled).toBe(true);
    await check('参与工厂','C厂');await check('参与工厂','D厂');
    expect(document.querySelector('[aria-label="参与工厂"]')?.textContent).toContain('D厂 · 首次参与');
    await click('下一步：共同要求');
    expect(button('请填写本轮共同要求')?.disabled).toBe(true);
    await fill('本轮共同要求','收腰 2cm');await fill('本轮目标日期','2026-11-10');
    await click('下一步：逐厂要求');
    expect(document.body.textContent).toContain('共同要求：收腰 2cm');
    await fillIn('D厂 逐厂要求','差异要求','D 厂另改领型');await fillIn('D厂 逐厂要求','数量','2');await fillIn('D厂 逐厂要求','要求日期','2026-11-05');
    await fillIn('C厂 逐厂要求','数量','0');
    expect(button('C厂：样品数量须为正整数')?.disabled).toBe(true);
    await fillIn('C厂 逐厂要求','数量','1');
    await click('上一步');expect(document.body.textContent).toContain('本轮共同要求');await click('下一步：逐厂要求');
    expect(document.body.textContent).toContain('D 厂另改领型');
    await click('建立 R2-C-2、R2-D-1');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.round.create',payload:expect.objectContaining({devId,factories:['C厂','D厂'],requirements:'收腰 2cm',targetDate:'2026-11-10',factoryTasks:[
      {factory:'C厂',extraRequirements:'',sampleForm:'样衣',sampleQuantity:1,sampleUnit:'件',dueDate:'2026-11-10'},
      {factory:'D厂',extraRequirements:'D 厂另改领型',sampleForm:'样衣',sampleQuantity:2,sampleUnit:'件',dueDate:'2026-11-05'}]})}),{expectedRevision:1});
    expect(taskText('R2-D-1')).toContain('样衣 2 件 · 要求 2026-11-05');expect(taskText('R2-D-1')).toContain('差异：D 厂另改领型');
    expect(versionCard(2,'R2-C-2')).toContain('C厂');expect(versionCard(2,'R2-D-1')).toContain('D厂');expect(roundText(2)).toContain('参考 R1-C-1');expect(roundText(2)).toContain('收腰 2cm');
    expect(roundText(1)).toBe(r1);
    expect(document.body.textContent).toContain('D D厂');
  });
  it('previews fixed letters and validates required fields before submit',()=>{
    const dev=state.devs[0];
    expect(previewRoundLabels(state,dev,['C厂','D厂'])).toEqual(['R2-C-2','R2-D-1']);
    expect(newRoundError({factories:[],requirements:'x',fileIds:[],referenceVersionIds:[],targetDate:'2026-11-01'})).toContain('工厂');
    expect(newRoundError({factories:['A厂'],requirements:' ',fileIds:[],referenceVersionIds:[],targetDate:'2026-11-01'})).toContain('共同要求');
    expect(newRoundError({factories:['A厂'],requirements:'x',fileIds:[],referenceVersionIds:[],targetDate:''})).toContain('目标日期');
  });
});

describe('BB-DEV-3 修改共同要求后逐厂同步',()=>{
  it('shows 与共同要求不一致，可同步 on every factory task after editing, and updates only the synced one',async()=>{
    const r1=roundText(1);expect(r1).not.toContain('与共同要求不一致');
    await click('修改共同要求');expect(button('共同要求没有变化')?.disabled).toBe(true);
    await fill('本轮共同要求','首轮：收腰 1cm');await click('保存共同要求');
    expect(state.rounds!.find(r=>r.number===1)!.requirements).toBe('首轮：收腰 1cm');
    for(const label of ['R1-A-1','R1-B-1','R1-C-1'])expect(taskText(label)).toContain('与共同要求不一致，可同步');
    expect(state.versions.find(v=>v.label==='R1-A-1')!.task!.commonRequirements).toBe('首轮');
    await click('同步 R1-A-1');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.version.syncRequirements',payload:{devId,versionId:state.versions.find(v=>v.label==='R1-A-1')!.id}}),{expectedRevision:2});
    expect(state.versions.find(v=>v.label==='R1-A-1')!.task!.commonRequirements).toBe('首轮：收腰 1cm');
    expect(taskText('R1-A-1')).not.toContain('与共同要求不一致');expect(taskText('R1-B-1')).toContain('与共同要求不一致，可同步');
  });
  it('disables sync with the reason once that factory has returned its sample',async()=>{
    apply({type:'development.round.updateRequirements',payload:{devId,roundId:state.rounds![0].id,requirements:'首轮改'}});
    apply({type:'development.recordSample',payload:{devId,versionId:state.versions.find(v=>v.label==='R1-B-1')!.id,sample:'S',quantity:1,returnedAt:ctx.now}});
    await act(async()=>{bridge.current={...bridge.current,state};render();});
    expect(button('同步 R1-B-1')!.disabled).toBe(true);expect(taskText('R1-B-1')).toContain('R1-B-1 已返样，改要求请开新一轮');expect(button('同步 R1-A-1')!.disabled).toBe(false);
    expect(taskText('R1-B-1')).not.toContain('可同步');
  });
});

describe('BB-DEV-4 试样通知单卡片',()=>{
  const company={legalName:'杭州竹语服饰有限公司',englishName:'',address:'',englishAddress:'',phone:'',email:'',taxId:'',customsCode:'',bankName:'',bankAccount:'',swift:'',defaultCurrency:'USD'};
  const notice=(label:string,seq:number)=>{const v=state.versions.find(x=>x.label===label)!,dev=state.devs[0],content=developmentNoticeContent(state,dev,v);
    const fileId=`notice-${label}-${seq}`;state.files.push({id:fileId,name:`${fileId}.pdf`,mimeType:'application/pdf',size:10,storageKey:fileId,createdAt:ctx.now});
    v.notices=[...(v.notices||[]),{id:fileId,versionId:v.id,seq,noticeNo:`${dev.code}-${label}-N0${seq}`,fileId,fileName:`${fileId}.pdf`,sha256:'x',bytes:10,templateVersion:1,contentFingerprint:developmentNoticeFingerprint(content),snapshotFingerprint:'x',snapshot:{...content,noticeNo:`${dev.code}-${label}-N0${seq}`,seq,templateVersion:1,generatedAt:ctx.now,generatedBy:'业务员',generatedById:'u'},generatedAt:ctx.now,generatedBy:'业务员',generatedById:'u'}];};
  const card=()=>document.querySelector('#mist-dev-notice')!;
  const rerender=async(versionId?:string)=>act(async()=>{bridge.current={...bridge.current,state};render(versionId);});
  it('requires the company profile, then generates the selected factory notice by devId + versionId only',async()=>{
    const a=state.versions.find(v=>v.label==='R1-A-1')!;await rerender(a.id);
    expect(card().textContent).toContain('服装开发通知单');expect(card().textContent).toContain('R1-A-1 · A厂');
    const generate=[...card().querySelectorAll('button')].find(b=>b.textContent?.trim()==='生成通知单')!;expect(generate.disabled).toBe(true);expect(card().textContent).toContain('公司抬头');
    state.settings.companyProfile={...company};await rerender(a.id);
    await act(async()=>[...card().querySelectorAll('button')].find(b=>b.textContent?.trim()==='生成通知单')!.click());
    expect(bridge.current.run).toHaveBeenCalledWith({type:'development.notice.generate',payload:{devId,versionId:a.id}},{expectedRevision:1});
  });
  it('lists the latest notice first with old ones kept, and flags 工厂任务已更新 after a sync until regenerated',async()=>{
    state.settings.companyProfile={...company};const a=state.versions.find(v=>v.label==='R1-A-1')!;
    notice('R1-A-1',1);await rerender(a.id);
    expect(card().textContent).toContain('2026-10-16 17:00');expect(card().textContent).not.toContain('工厂任务已更新');expect([...card().querySelectorAll('button')].some(b=>b.textContent?.trim()==='重新生成')).toBe(true);
    apply({type:'development.round.updateRequirements',payload:{devId,roundId:a.roundId!,requirements:'首轮：袖长 -1cm'}});apply({type:'development.version.syncRequirements',payload:{devId,versionId:a.id}});
    await rerender(a.id);expect(card().textContent).toContain('工厂任务已更新，可重新生成');
    notice('R1-A-1',2);await rerender(a.id);
    const rows=[...card().querySelectorAll('[data-notice]')].map(r=>r.textContent||'');
    expect(rows).toHaveLength(2);expect(rows[0]).toContain('最新');expect(rows[0]).toContain('-R1-A-1-N02');expect(rows[1]).toContain('旧版');expect(rows[1]).toContain('-R1-A-1-N01');
    expect(card().textContent).not.toContain('工厂任务已更新');
    // 另一家工厂的版本只显示自己的通知单
    await rerender(state.versions.find(v=>v.label==='R1-B-1')!.id);expect(card().querySelectorAll('[data-notice]')).toHaveLength(0);expect(card().textContent).toContain('R1-B-1 · B厂');
  });
});

describe('acceptance review #59 on the page',()=>{
  it('rejects duplicate factories in the form with a reason',()=>{
    expect(newRoundError({factories:['A厂','A厂'],requirements:'x',fileIds:[],referenceVersionIds:[],targetDate:'2026-11-01'})).toBe('同一轮内工厂不能重复：A厂');
  });
  it('disables 开新一轮 with the reason once the case is cancelled through the page',async()=>{
    expect(button('开新一轮')!.disabled).toBe(false);
    await act(async()=>[...document.querySelectorAll<HTMLButtonElement>('button')].find(item=>item.getAttribute('aria-label')==='更多')!.click());
    await click('取消开发案');expect(button('确认取消')!.disabled).toBe(true);await fill('原因','客户撤单');for(const version of state.versions)await act(async()=>fireEvent.change(getByRole(document.body,'combobox',{name:'任务处理 '+version.label,exact:true}),{target:{value:'retained'}}));await click('确认取消');
    expect(state.devs[0].closure).toMatchObject({kind:'cancelled',reason:'客户撤单'});
    await act(async()=>{bridge.current={...bridge.current,state};render();});
    const create=[...document.querySelectorAll<HTMLButtonElement>('#mist-dev-rounds button')].find(item=>item.textContent?.trim()==='开新一轮')!;
    expect(create.disabled).toBe(true);expect(document.querySelector('#mist-dev-rounds')!.textContent).toContain('开发案已取消，不能再开新一轮');
  });
});

describe('BB-DEV-5 服装小版本',()=>{
  const ready=(label:string)=>{const id=state.versions.find(v=>v.label===label)!.id;
    apply({type:'development.recordSample',payload:{devId,versionId:id,sample:'S-'+label,quantity:1,returnedAt:'2026-10-15T08:00:00Z'}});
    apply({type:'development.recordQc',payload:{devId,versionId:id,qc:{result:'pass',reviewer:'许言',reviewedAt:'2026-10-15T09:00:00Z',report:'QC-1',opinion:'通过',measurements:[]}}});return id;};
  const more=async()=>act(async()=>[...document.querySelectorAll<HTMLButtonElement>('button')].find(item=>item.getAttribute('aria-label')==='更多')!.click());
  it('shows 记录小调整 disabled with the reason until the major version has a sample and QC',async()=>{
    await more();expect(button('记录小调整')!.disabled).toBe(true);expect(document.body.textContent).toContain('大版本须先登记返样实物，才能记录小调整');
  });
  it('records R1-A-1.1 from the page; the minor reuses the sample/QC, has its own confirmation and no notice card or new sample entry',async()=>{
    const a=ready('R1-A-1');apply({type:'development.confirm',payload:{devId,versionId:a,result:'approved',confirmer:'Anna',organization:'测试客户',confirmedAt:'2026-10-16T08:00:00Z',basis:'邮件',originalText:'OK'}});
    await act(async()=>{bridge.current={...bridge.current,state};render(a);});
    await more();await click('记录小调整');expect(document.body.textContent).toContain('生成 R1-A-1.1');
    expect(button('生成小版本')!.disabled).toBe(true);await fill('改了什么','领口改小 0.5cm');await click('生成小版本');
    expect(bridge.current.run).toHaveBeenCalledWith({type:'development.version.recordMinor',payload:{devId,versionId:a,change:'领口改小 0.5cm'}},{expectedRevision:1});
    expect(state.devs[0].currentVersionId).toBe(state.versions.find(v=>v.label==='R1-A-1.1')!.id);
    expect(document.querySelector('[data-minor="R1-A-1.1"]')!.textContent).toContain('沿用 R1-A-1 实物与 QC 结论');
    expect(document.querySelector('[data-minor="R1-A-1.1"]')!.textContent).toContain('不继承 R1-A-1 的确认');
    expect(button('登记返样')!.disabled).toBe(true);expect(button('更新报告')!.disabled).toBe(true);
    expect(document.querySelector('#mist-dev-notice')).toBeNull();
    expect(document.querySelector('[data-task="R1-A-1.1"]')).toBeNull();expect(roundText(1)).toContain('R1-A-1.1');
    // 确认表单针对小版本，未继承 R1-A-1 的认可
    expect(document.querySelector('#mist-dev-confirmation')!.textContent).toContain('R1-A-1.1');expect(button('保存确认')).toBeTruthy();
  });
});

describe('BB-DEV-11 round timeline and multi-version comparison',()=>{
  const id=(label:string)=>state.versions.find(v=>v.label===label&&v.devId===devId)!.id;
  const sample=(label:string)=>apply({type:'development.recordSample',payload:{devId,versionId:id(label),sample:'S-'+label,quantity:1,returnedAt:'2026-10-15T08:00:00Z'}});
  const qc=(label:string,result:'pass'|'conditional'|'reject',opinion:string,measurements:any[]=[])=>apply({type:'development.recordQc',payload:{devId,versionId:id(label),qc:{result,reviewer:'许言',reviewedAt:'2026-10-15T09:00:00Z',report:'QC-'+label,opinion,measurements}}});
  const confirmVersion=(label:string,result:'approved'|'rejected',originalText:string)=>apply({type:'development.confirm',payload:{devId,versionId:id(label),result,confirmer:'Anna',organization:'测试客户',confirmedAt:'2026-10-16T08:00:00Z',basis:'邮件 12',originalText}});
  const refresh=async(versionId?:string)=>act(async()=>{bridge.current={...bridge.current,state};render(versionId);});
  const tags=(label:string)=>[...document.querySelectorAll(`[data-version="${label}"] .mist-rtl-tags .mist-pill`)].map(item=>item.textContent);
  const compareBox=(label:string)=>document.querySelector(`#mist-dev-rounds [data-version="${label}"] input[type="checkbox"]`) as HTMLInputElement;
  const cells=(row:string)=>[...document.querySelectorAll(`#mist-dev-compare tr[data-row="${row}"] td`)].map(item=>item.textContent);
  beforeEach(async()=>{
    sessionStorage.clear();
    sample('R1-A-1');qc('R1-A-1','pass','合格',[{point:'胸围',standard:112,actual:112.5,tolerance:1}]);confirmVersion('R1-A-1','approved','面料手感 OK');
    sample('R1-B-1');qc('R1-B-1','conditional','袖长偏长 0.8cm，可接受');confirmVersion('R1-B-1','rejected','颜色偏暗，不采用');
    await refresh();
  });
  it('shows one row per round with factory cards whose status comes only from recorded facts',()=>{
    const row=document.querySelector('[data-round="1"] [role="list"]')!;
    expect([...row.querySelectorAll('[data-version]')].map(item=>item.getAttribute('data-version'))).toEqual(['R1-A-1','R1-B-1','R1-C-1']);
    expect(tags('R1-A-1')).toEqual(['认可']);
    expect(tags('R1-B-1')).toEqual(['不采用','需关注']); // 有保留通过仍须可见
    expect(tags('R1-C-1')).toEqual(['待返样']);
  });
  it('opens the exact version from its card and keeps the round, factory and selection visible',async()=>{
    await act(async()=>(document.querySelector('[data-version="R1-B-1"] .mist-rtl-open') as HTMLButtonElement).click());
    expect(go).toHaveBeenLastCalledWith('development/detail',devId,{versionId:id('R1-B-1')});
    expect(document.querySelector('[data-version="R1-B-1"]')!.getAttribute('aria-current')).toBe('true');
    expect(document.querySelector('[data-version="R1-A-1"]')!.getAttribute('aria-current')).toBeNull();
    expect(document.querySelector('[data-selection="R1-B-1"]')!.textContent).toContain('第 1 轮 · B厂 · R1-B-1');
    expect(document.querySelector('#mist-dev-confirmation')!.textContent).toContain('B厂 · R1-B-1');
    expect(document.querySelector('#mist-dev-qc')!.textContent).toContain('袖长偏长 0.8cm');
    // 返回（路由带回同一 versionId）时选中项不变；费用卡仍在
    await refresh(id('R1-B-1'));expect(document.querySelector('[data-version="R1-B-1"]')!.getAttribute('aria-current')).toBe('true');
    expect(document.querySelector('[data-dev-billing]')).toBeTruthy();
  });
  it('compares checked versions side by side with sources, honest gaps, and opens a version from the table',async()=>{
    await act(async()=>compareBox('R1-A-1').click());
    expect(button('并排对比')!.disabled).toBe(true);
    await act(async()=>compareBox('R1-B-1').click());await act(async()=>compareBox('R1-C-1').click());
    expect(document.querySelector('.mist-rtl-bar')!.textContent).toContain('已选 3 个版本：R1-A-1、R1-B-1、R1-C-1');
    await click('并排对比');
    const heads=[...document.querySelectorAll('#mist-dev-compare thead th[data-version]')].map(item=>item.textContent);
    expect(heads[0]).toContain('R1-A-1 · A厂');expect(heads[0]).toContain('第 1 轮');expect(heads[2]).toContain('R1-C-1 · C厂');
    expect(cells('qcResult')).toEqual(['通过','有保留通过','未返样，无 QC']);
    expect(cells('qcOpinion')[1]).toBe('袖长偏长 0.8cm，可接受');
    // 上海业务时间（返样 / QC / 确认）
    expect(cells('confirmResult')[0]).toContain('认可 · Anna');expect(cells('confirmResult')[0]).toContain('2026-10-16 16:00');expect(cells('sample')[0]).toContain('2026-10-15 16:00');expect(cells('qcReview')[0]).toBe('许言 · 2026-10-15 17:00');
    expect(cells('confirmResult')[1]).toContain('不采用');expect(cells('confirmResult')[2]).toBe('尚无确认');
    expect(cells('confirmText')).toEqual(['面料手感 OK','颜色偏暗，不采用','未记录']);
    expect(document.querySelector('#mist-dev-compare tr[data-row="confirmText"] td:nth-child(4)')!.hasAttribute('data-missing')).toBe(true);
    expect(cells('qcFacts')[0]).toBe('1 个测量点 · 超出公差 0');
    expect(document.querySelector('[data-dev-billing]')).toBeTruthy();
    const open=[...document.querySelectorAll<HTMLButtonElement>('#mist-dev-compare thead th[data-version="R1-B-1"] button')].find(item=>item.textContent?.includes('打开详情'))!;
    await act(async()=>open.click());
    expect(go).toHaveBeenLastCalledWith('development/detail',devId,{versionId:id('R1-B-1')});
    expect(document.querySelector('#mist-dev-compare thead th[data-version="R1-B-1"]')!.textContent).toContain('当前查看');
    await click('收起对比');expect(document.querySelector('#mist-dev-compare')).toBeNull();
    expect(compareBox('R1-A-1').checked).toBe(true); // 收起不丢选择
    await click('清除');expect(document.querySelector('.mist-rtl-bar')).toBeNull();
  });
  it('never mixes another case’s version into the comparison, even from stale saved selection',async()=>{
    const other=apply({type:'development.submit',payload:{values:{name:'另一案',customer:'c',style:'ST2',season:'AW',category:'大衣',kind:'new',fabric:'羊毛',color:'灰',target:'',sizeBase:'M',goal:'x',factories:['A厂'],due:'2026-10-30',collaborators:[],sampleQuantity:1},fileIds:[]}}).result.devId!;
    const foreign=state.devs.find(dev=>dev.id===other)!.versionIds[0];
    const foreignScopeKey = compareStorageKey(devId, 'other-user:test')!;
    sessionStorage.setItem(foreignScopeKey, JSON.stringify([id('R1-C-1')]));
    sessionStorage.setItem(compareStorageKey(devId, 'sales:test')!, JSON.stringify([id('R1-A-1'), foreign, id('R1-B-1')]));
    await act(async()=>root!.unmount());root=createRoot(host);await refresh();
    expect(document.querySelector('.mist-rtl-bar')!.textContent).toContain('已选 2 个版本：R1-A-1、R1-B-1');
    expect(document.querySelector('.mist-rtl-bar')!.textContent).not.toContain('R1-C-1');
    sessionStorage.removeItem(foreignScopeKey);
    await click('并排对比');
    expect([...document.querySelectorAll('#mist-dev-compare thead th[data-version]')].map(item=>item.getAttribute('data-version'))).toEqual(['R1-A-1','R1-B-1']);
    expect(document.querySelector('#mist-dev-compare')!.textContent).not.toContain('另一案');
  });
});

describe('staged fabric new round',()=>{
  it('validates a staged round on the chain, sends one output task and previews one version',()=>{
    const fabricDev={values:{domain:'fabric',sampleForm:'米样',sampleUnit:'米',sampleQuantity:3},id:'d'} as any;
    const base={factories:['w','d'],requirements:'拉毛加重',fileIds:[],referenceVersionIds:[],targetDate:'2026-11-20'};
    expect(newRoundError({...base,stages:[{factoryId:'w',process:'织造'},{factoryId:'',process:'染整'}]},fabricDev,1)).toBe('请为每道工序选择工厂');
    expect(newRoundError({...base,stages:[{factoryId:'w',process:'染整'},{factoryId:'d',process:'织造'}]},fabricDev,1)).toContain('不能是织造');
    expect(newRoundError({...base,stages:[{factoryId:'w',process:'织造'},{factoryId:'d',process:'染整'}],factoryTasks:roundTasks(fabricDev,{...base,stages:[{factoryId:'w',process:'织造'},{factoryId:'d',process:'染整'}]},{})},fabricDev)).toBeNull();
    expect(roundTasks(fabricDev,{...base,stages:[{factoryId:'w',process:'织造'},{factoryId:'d',process:'染整'}]},{}).map(task=>task.factory)).toEqual(['d']);
  });
});

describe('W106 dev rounds UI polish',()=>{
  it('keeps add-factory button natural width, protects round pill from truncation, and adds detail/list safe clearance',async()=>{
    expect(document.querySelector('[data-dev-detail]')).toBeTruthy();
    const pill=document.querySelector('[data-round="1"] .mist-rtl-head > .mist-pill');
    expect(pill?.textContent).toBe('R1');
    await click('开新一轮');
    await click('下一步：参与工厂');
    const addFactoryBtn=button('新增工厂');
    expect(addFactoryBtn).toBeTruthy();
    expect(addFactoryBtn!.style.alignSelf).toBe('flex-start');
    await click('取消');
    const moreBtn=document.querySelector<HTMLButtonElement>('button[aria-label="更多"]');
    expect(moreBtn).toBeTruthy();
    await act(async()=>moreBtn!.click());
    await click('编辑开发计划');
    const editDialog=document.querySelector('[role="dialog"]')!;
    const editAddFactoryBtn=[...editDialog.querySelectorAll('button')].find(item=>item.textContent?.trim()==='新增工厂');
    expect(editAddFactoryBtn).toBeTruthy();
    expect(editAddFactoryBtn!.style.alignSelf).toBe('flex-start');
    await act(async()=>([...editDialog.querySelectorAll('button')].find(item=>item.textContent?.trim()==='取消')!).click());
    const css=fs.readFileSync(path.resolve(process.cwd(),'styles/mist/patterns.css'),'utf8');
    expect(css).toMatch(/\.mist-rtl-head\s*>\s*\.mist-pill\s*\{[^}]*flex-shrink:\s*0;[^}]*white-space:\s*nowrap;/);
    expect(css).toMatch(/\.mist-scroll\s*\{[^}]*padding:\s*8px 32px 88px;/);
    expect(css).not.toMatch(/\.mist-page:has\(\[data-dev-detail\],\s*\[data-dev-list\]\)\s*\{\s*padding-bottom:/);
    expect(css).toMatch(/\[data-dev-list\]\s+\.mist-preview\s*\{\s*scroll-margin-bottom:\s*112px;\s*\}/);
  });
  it('mounts DevListPage with [data-dev-list] across list, board, draft and sourcing views',async()=>{
    await act(async()=>root!.render(<Nav.Provider value={{route:{view:'development',section:'garment'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevListPage/></Nav.Provider>));
    expect(host.querySelector('.mist-split[data-dev-list]')).toBeTruthy();
    const boardBtn=host.querySelector<HTMLButtonElement>('[aria-label="看板视图"]');
    expect(boardBtn).toBeTruthy();
    await act(async()=>boardBtn!.click());
    expect(host.querySelector('[data-dev-list] .mist-kanban')).toBeTruthy();
    const listBtn=host.querySelector<HTMLButtonElement>('[aria-label="列表视图"]');
    await act(async()=>listBtn!.click());
    const draftPipe=[...host.querySelectorAll<HTMLButtonElement>('.mist-pipeline > button')].find(item=>item.querySelector('small')?.textContent==='草稿');
    expect(draftPipe).toBeTruthy();
    await act(async()=>draftPipe!.click());
    expect(host.querySelector('.mist-card[data-dev-list] [aria-label="成衣开发草稿"]')).toBeTruthy();
    await act(async()=>root!.render(<Nav.Provider value={{route:{view:'development',section:'sourcing'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevListPage/></Nav.Provider>));
    expect(host.querySelector('.mist-card[data-dev-list] [aria-label="面料寻样"]')).toBeTruthy();
  });
});

describe('W150 DevRounds unsaved guards',()=>{
  it('guards NewRoundDialog and RoundRequirementsDialog when dirty, allows clean close and post-submit nav, and re-arms on reopen',async()=>{
    let attemptNav!:(fn:()=>void)=>void;
    const onSubmitNewRound=vi.fn();
    function Harness(){
      const nav=usePageNavigationController();
      attemptNav=nav.attempt;
      const [openRound,setOpenRound]=React.useState(false);
      const [busy,setBusy]=React.useState(false);
      const [failure,setFailure]=React.useState('');
      const [editRound,setEditRound]=React.useState<any>(null);
      const dev=state.devs[0];
      const round=state.rounds![0];
      const options=[{id:'A厂',name:'A厂',historical:true,unavailable:false}];
      return <PageNavigationGuardContext.Provider value={nav.register}>
        <button type="button" onClick={()=>setOpenRound(true)}>打开新轮</button>
        <button type="button" onClick={()=>setEditRound(round)}>打开共同要求</button>
        <button type="button" onClick={()=>{setBusy(false);setFailure('提交失败');}}>模拟新轮失败</button>
        <NewRoundDialog
          open={openRound}
          state={state}
          dev={dev}
          busy={busy}
          failure={failure}
          factoryOptions={options}
          onClose={()=>{setOpenRound(false);setFailure('');}}
          onAddFactory={vi.fn()}
          onUpload={async()=>[]}
          onSubmit={(input,releaseGuard)=>{
            onSubmitNewRound(input);
            if(input.requirements==='触发失败'){setBusy(true);return;}
            // Mirrors DevDetailPage.createRound: releaseGuard() + close + synchronous go() before next render
            releaseGuard?.();
            setOpenRound(false);
            nav.attempt(()=>go('development/detail',dev.id,{versionId:'new-ver'}));
          }}
        />
        <RoundRequirementsDialog
          round={editRound}
          busy={busy}
          failure={failure}
          onClose={()=>{setEditRound(null);setFailure('');}}
          onSubmit={()=>{setEditRound(null);}}
        />
      </PageNavigationGuardContext.Provider>;
    }
    await act(async()=>root!.render(<Harness/>));

    // NewRoundDialog: clean close (even after switching step) skips confirmation
    await click('打开新轮');
    await click('下一步：参与工厂');
    await click('取消');
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // NewRoundDialog: dirty close intercepts; continue preserves; discard closes
    await click('打开新轮');
    await check('参考版本','R1-A-1');
    await click('取消');
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('继续编辑');
    await click('取消');
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('放弃更改离开');
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // NewRoundDialog: failed submit restores guard after busy true->false
    await click('打开新轮');
    await click('下一步：参与工厂');
    await check('参与工厂','A厂');
    await click('下一步：共同要求');
    await fill('本轮共同要求','触发失败');
    await fill('本轮目标日期','2026-11-20');
    await click('下一步：逐厂要求');
    await click('建立 R2-A-2');
    await click('模拟新轮失败');
    await click('取消');
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('放弃更改离开');
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // NewRoundDialog: successful submit allows synchronous post-submit navigation and re-arms guard on reopen
    await click('打开新轮');
    await click('下一步：参与工厂');
    await check('参与工厂','A厂');
    await click('下一步：共同要求');
    await fill('本轮共同要求','正常新建轮次');
    await fill('本轮目标日期','2026-11-20');
    await click('下一步：逐厂要求');
    await click('建立 R2-A-2');
    expect(go).toHaveBeenCalledWith('development/detail',devId,{versionId:'new-ver'});
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    await click('打开新轮');
    await check('参考版本','R1-A-1');
    const navFn=vi.fn();
    await act(async()=>attemptNav(navFn));
    expect(navFn).not.toHaveBeenCalled();
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('放弃更改离开');
    expect(navFn).toHaveBeenCalledTimes(1);
    await click('取消');
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // RoundRequirementsDialog: clean close skips confirmation; dirty close guards; submit closes & re-arms
    await click('打开共同要求');
    await click('取消');
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    await click('打开共同要求');
    await fill('本轮共同要求','修改后要求');
    await click('取消');
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('继续编辑');
    await click('保存共同要求');
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    await click('打开共同要求');
    await fill('本轮共同要求','第二次修改');
    await click('取消');
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('放弃更改离开');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('keeps guard intact across sync throw, early exit, busy in-flight nav/beforeunload, primary-image reorder, and task reset',async()=>{
    let attemptNav!:(fn:()=>void)=>void;
    let submitMode:'throw'|'earlyExit'|'busyInFlight'|'ok'='throw';
    let savedRelease:(()=>void)|undefined;
    function Harness(){
      const nav=usePageNavigationController();
      attemptNav=nav.attempt;
      const [openRound,setOpenRound]=React.useState(false);
      const [busy,setBusy]=React.useState(false);
      const [failure,setFailure]=React.useState('');
      const [initial,setInitial]=React.useState<Partial<any>|undefined>(undefined);
      const dev=state.devs[0];
      const options=[{id:'A厂',name:'A厂',historical:true,unavailable:false}];
      return <PageNavigationGuardContext.Provider value={nav.register}>
        <button type="button" onClick={()=>{setInitial(undefined);setOpenRound(true);}}>开新轮-普通</button>
        <button type="button" onClick={()=>{setInitial({fileIds:['img-1','img-2']});setOpenRound(true);}}>开新轮-带图</button>
        <button type="button" onClick={()=>{setBusy(false);setFailure('异步失败');}}>结束忙态失败</button>
        <button type="button" onClick={()=>{savedRelease?.();setBusy(false);setOpenRound(false);nav.attempt(()=>go('development/detail',dev.id,{versionId:'v-next'}));}}>结束忙态成功</button>
        <NewRoundDialog
          open={openRound}
          state={state}
          dev={dev}
          busy={busy}
          failure={failure}
          factoryOptions={options}
          initial={initial}
          onClose={()=>{setOpenRound(false);setFailure('');}}
          onAddFactory={vi.fn()}
          onUpload={async()=>[]}
          onSubmit={(_input,releaseGuard)=>{
            savedRelease=releaseGuard;
            if(submitMode==='throw')throw new Error('sync boom');
            if(submitMode==='earlyExit')return;
            if(submitMode==='busyInFlight'){setBusy(true);return;}
            releaseGuard?.();
            setOpenRound(false);
            nav.attempt(()=>go('development/detail',dev.id,{versionId:'v-ok'}));
          }}
        />
      </PageNavigationGuardContext.Provider>;
    }
    state.files.push(
      {id:'img-1',name:'a.png',mimeType:'image/png',size:1,storageKey:'a',createdAt:ctx.now},
      {id:'img-2',name:'b.png',mimeType:'image/png',size:1,storageKey:'b',createdAt:ctx.now},
    );
    await act(async()=>root!.render(<Harness/>));

    // 1) Sync throw does NOT release guard
    await click('开新轮-普通');
    await click('下一步：参与工厂');
    await check('参与工厂','A厂');
    await click('下一步：共同要求');
    await fill('本轮共同要求','测试同步抛错');
    await fill('本轮目标日期','2026-11-20');
    await click('下一步：逐厂要求');
    submitMode='throw';
    const onWindowError=(e:ErrorEvent)=>{if(e.message.includes('sync boom'))e.preventDefault();};
    window.addEventListener('error',onWindowError);
    try{await act(async()=>{button('建立 R2-A-2')!.click();});}
    finally{window.removeEventListener('error',onWindowError);}
    await click('取消');
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('继续编辑');

    // 2) Early exit (parent ignores submit) keeps guard intact
    submitMode='earlyExit';
    await click('建立 R2-A-2');
    await click('取消');
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('继续编辑');

    // 3) busy=true in-flight keeps nav & beforeunload guarded until releaseGuard() runs on success
    submitMode='busyInFlight';
    await click('建立 R2-A-2');
    const unload=new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    const navFn=vi.fn();
    await act(async()=>attemptNav(navFn));
    expect(navFn).not.toHaveBeenCalled();
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('继续编辑');

    // Failure keeps guard active
    await click('结束忙态失败');
    await click('取消');
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('继续编辑');

    // Success calls releaseGuard() right before synchronous go()
    await click('结束忙态成功');
    expect(go).toHaveBeenCalledWith('development/detail',devId,{versionId:'v-next'});
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // 4) "设为主图" reorders fileIds without changing set -> MUST be dirty
    await click('开新轮-带图');
    await click('下一步：参与工厂');
    await check('参与工厂','A厂');
    await click('下一步：共同要求');
    // Reset factories? No, just open clean with images and step 2 via resampleFromVersionId or verify clean first:
    await click('取消');
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('放弃更改离开');
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // Directly test fileIds reorder via 设为主图 using a clean draft with pre-seeded image list
    await act(async()=>root!.render(
      <NewRoundDialog
        open
        state={state}
        dev={state.devs[0]}
        busy={false}
        failure=""
        factoryOptions={[{id:'A厂',name:'A厂',historical:true,unavailable:false}]}
        initial={{resampleFromVersionId:state.versions[0].id,factories:['A厂'],fileIds:['img-1','img-2'],requirements:'原要求',targetDate:'2026-11-20'}}
        onClose={go}
        onAddFactory={vi.fn()}
        onUpload={async()=>[]}
        onSubmit={vi.fn()}
      />
    ));
    go.mockReset();
    // Clean initially (even with initial prefill)
    await click('取消');
    expect(go).toHaveBeenCalledTimes(1);
    go.mockReset();
    await click('设为主图');
    await click('取消');
    expect(go).not.toHaveBeenCalled();
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('放弃更改离开');
    expect(go).toHaveBeenCalledTimes(1);

    // 5) Reverting factory task back to default clears dirty (NIT-1)
    go.mockReset();
    await act(async()=>root!.render(
      <NewRoundDialog
        key="task-reset"
        open
        state={state}
        dev={state.devs[0]}
        busy={false}
        failure=""
        factoryOptions={[{id:'A厂',name:'A厂',historical:true,unavailable:false}]}
        initial={{resampleFromVersionId:state.versions[0].id,factories:['A厂'],requirements:'原要求',targetDate:'2026-11-20'}}
        onClose={go}
        onAddFactory={vi.fn()}
        onUpload={async()=>[]}
        onSubmit={vi.fn()}
      />
    ));
    await click('下一步：逐厂要求');
    await fillIn('A厂 逐厂要求','差异要求','临时差异');
    await click('取消');
    expect(go).not.toHaveBeenCalled();
    expect(getByRole(document.body,'dialog',{name:'离开此页面？'})).toBeTruthy();
    await click('继续编辑');
    await fillIn('A厂 逐厂要求','差异要求','');
    await click('取消');
    expect(go).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[aria-modal="true"]')?.textContent).not.toContain('离开此页面？');
  });
});

