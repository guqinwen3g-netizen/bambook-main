// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getAllByRole, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { DevListPage, developmentCsv, developmentCsvFilename, developmentDueDays, developmentDueText, developmentTabCounts } from './DevListPage';
import { GENERATED_EXPORT_EVENT, type GeneratedExportRequest } from '../runtime/exportRequests';
import type { Dev } from '../data';
import type { MistDev } from '../../../../server/src/shared/mistWorkspace';
import { Nav, type Route, type RouteTarget } from '../nav';

const bridge=vi.hoisted(()=>({current:null as any,canWrite:true}));
vi.mock('../runtime/auth',()=>{const useMistSession=()=>({user:{id:'user-a',displayName:'甲'},hasPermission:(scope:string)=>scope.endsWith(':read')||bridge.canWrite,canAccessView:()=>true});return{useMistSession,useOptionalMistSession:useMistSession};});
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>bridge.current}));

describe('development CSV',()=>{
  it('exports exactly the supplied filtered records with real IDs and safe CSV quoting',()=>{
    const row={id:'DEV-7',name:'带"引号,与逗号"',style:'A-7',customer:'真实客户',owner:'负责人',due:'2026-10-30',stage:2,state:'待QC',ver:'R2-A-1',factory:'实际工厂'} as Dev;
    const csv=developmentCsv([row]);
    expect(csv.startsWith('\uFEFF')).toBe(true);expect(csv.split('\r\n')).toHaveLength(2);
    expect(csv).toContain('"DEV-7","带""引号,与逗号"""');expect(csv).toContain('"QC 评审"');expect(csv).not.toContain('DEV-G-2026-031');
  });
  it('neutralizes formula injection cells and builds dated filenames without duplicate 案',()=>{
    const row={id:'DEV-8',name:'=cmd|\'/c calc\'!A0',style:' \t+1+1',customer:'-HYPERLINK("x")',owner:'@SUM(A1)',due:'2026-10-30',stage:1,state:'\t状态',ver:'\rR1',factory:'工厂'} as Dev;
    const csv=developmentCsv([row]);
    expect(csv).toContain(`"'=cmd|'/c calc'!A0"`);
    expect(csv).toContain(`"' \t+1+1"`);
    expect(csv).toContain(`"'-HYPERLINK(""x"")"`);
    expect(csv).toContain(`"'@SUM(A1)"`);
    expect(csv).toContain(`"'\t状态"`);
    expect(csv).toContain(`"'\rR1"`);
    expect(developmentCsvFilename('开发案','2026-12-12')).toBe('Bambook-开发案-2026-12-12.csv');
    expect(developmentCsvFilename('成衣开发','2026-12-12')).toBe('Bambook-成衣开发案-2026-12-12.csv');
    expect(developmentCsvFilename('面料开发案','2026-12-12')).toBe('Bambook-面料开发案-2026-12-12.csv');
    expect(developmentCsvFilename('开发案','2026-12-12')).not.toContain('开发案案');
  });
  it('computes due labels by local calendar days, including near midnight',()=>{
    const now=new Date(2026,9,13,23,59);
    expect(developmentDueDays('2026-10-14',now)).toBe(1);expect(developmentDueText('2026-10-14',now)).toBe('1 天后');
    expect(developmentDueText('2026-10-13',now)).toBe('今天');expect(developmentDueText('2026-10-12',now)).toBe('逾期 1 天');expect(developmentDueDays('2026-02-30',now)).toBeNull();
  });
});

let root:Root|undefined,host:HTMLDivElement;const go=vi.fn();
const dev=(index:number):MistDev=>({id:`real-${index}`,code:`DEV-${index}`,name:`实际开发 ${index}`,style:`STYLE-${index}`,owner:index%2?'甲':'乙',ownerId:index%2?'user-a':'user-b',customer:index%2?'客户 A':'客户 B',customerId:index%2?'a':'b',due:'2026-10-30',dueRel:'待交付',stage:1,state:'工厂制作中',tone:'neutral',ver:'R1-A-1',fac:1,img:'coat',factory:'实际工厂',sample:'未返样',fabric:'羊毛',goal:'实际需求',currentVersionId:`version-${index}`,versionIds:[`version-${index}`],values:{} as any,fileIds:[],createdAt:'2026-10-13T00:00:00Z',updatedAt:'2026-10-13T00:00:00Z'});
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;go.mockReset();bridge.canWrite=true;bridge.current={state:{devs:[dev(1),dev(2)],drafts:[],fabrics:[],customers:[{id:'a',name:'客户 A'},{id:'b',name:'客户 B'}],settings:{workspaceName:'测试公司'},files:[]},loading:false,error:'',run:vi.fn(async()=>({requestId:'c-1',revision:1,result:{}})),uploadFile:vi.fn(),downloadFile:vi.fn()};});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();});
it.each([true,false])('keeps development counts and empty-state claims hidden until the first read completes (loading %s)',async loading=>{
 bridge.current.state=null;bridge.current.loading=loading;bridge.current.error=loading?'':'服务读取失败';await mount();expect(host.querySelector('[role="table"]')).toBeNull();expect([...host.querySelectorAll('[role="tab"]')].every(el=>!/[0-9]/.test(el.textContent||''))).toBe(true);expect(host.textContent).not.toContain('暂无成衣开发案');expect(host.textContent).not.toContain('需求与计划0');expect((host.querySelector('button[data-variant="primary"]')as HTMLButtonElement).disabled).toBe(true);expect(bridge.current.run).not.toHaveBeenCalled();
});
/** 与 ReferenceApp 一致：go 写入路由，列表页按路由 section 选择页签。 */
function Harness({initial}:{initial:Route}){const [route,setRoute]=React.useState<Route>(initial);const navigate=(view:string,id?:string,target:RouteTarget={})=>{go(view,id,target);if(view==='development')setRoute({view,id,...target});};return <Nav.Provider value={{route,go:navigate,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevListPage/></Nav.Provider>;}
async function mount(initial:Route={view:'development'}){host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<Harness initial={initial}/>));}
const selectedTab=()=>host.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
const tabCount=(label:string)=>[...host.querySelectorAll('[role="tab"]')].find(t=>t.textContent?.startsWith(label))?.querySelector('.mist-tab-count')?.textContent;
const pipe=(label:string)=>[...host.querySelectorAll<HTMLButtonElement>('.mist-pipeline > button')].find(b=>b.querySelector('small')?.textContent===label);
const button=(text:string)=>[...host.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent===text);
it('keeps the answer and upload read-only after cancelling a sourcing request',async()=>{
 bridge.current.state.market={suppliers:[],products:[]};
 bridge.current.state.fabrics=[{id:'ended',code:'SR-ENDED',name:'已取消的藏青色寻样',owner:'甲',ownerId:'user-a',due:'2026-10-30',state:'已取消',tone:'neutral',sub:'',request:'需求',answer:'原答复',confirmed:false,fileIds:[],cancelled:{reason:'取消',at:'2026-10-30',actor:'甲'}}];
 await mount({view:'development',section:'sourcing'});
 await act(async()=>host.querySelector<HTMLElement>('.mist-tr')!.click());
 const dialog=document.querySelector('[role="dialog"]')!;
 expect(dialog).toBeTruthy();
 expect([...dialog.querySelectorAll('textarea')].every(input=>input.readOnly)).toBe(true);
 expect(dialog.querySelector('input[type=file]')).toBeNull();
 expect(bridge.current.run).not.toHaveBeenCalled();
});
async function type(label:string,value:string){const input=host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}
async function tab(label:string){await act(async()=>[...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button=>button.textContent?.startsWith(label))!.click());}
async function select(label:string,value:string){await act(async()=>[...host.querySelectorAll('button')].find(button=>button.textContent?.startsWith(label)&&button.hasAttribute('aria-haspopup'))!.click());await act(async()=>[...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(button=>button.textContent===value)!.click());}

describe('persisted workspace development list',()=>{
  it('filters by initiator and category and clears both filters',async()=>{
    const a=dev(1),b=dev(2);a.values={initiator:'internal',category:'大衣'} as any;b.values={initiator:'customer',category:'衬衫'} as any;bridge.current.state.devs=[a,b];
    await mount();await select('发起方','内部需求');expect(host.textContent).toContain('实际开发 1');expect(host.textContent).not.toContain('实际开发 2');
    await select('发起方','全部');await select('品类','衬衫');expect(host.textContent).toContain('实际开发 2');expect(host.textContent).not.toContain('实际开发 1');
    await select('发起方','内部需求');expect(host.textContent).not.toContain('实际开发 2');
    const clear=[...host.querySelectorAll<HTMLElement>('button,a')].find(button=>button.textContent==='清除筛选');expect(clear).toBeTruthy();await act(async()=>clear!.click());expect(host.textContent).toContain('实际开发 1');expect(host.textContent).toContain('实际开发 2');
  });
  it('previews without navigation, then opens the selected actual ID and version',async()=>{
    await mount();const rows=host.querySelectorAll<HTMLElement>('.mist-tr');await act(async()=>rows[1].click());expect(go).not.toHaveBeenCalled();
    const open=[...host.querySelectorAll('button')].find(button=>button.textContent==='打开开发案')!;await act(async()=>open.click());expect(go).toHaveBeenCalledWith('development/detail','real-2',{versionId:'version-2'});
  });
  it('paginates the shared records and resets the page when search changes',async()=>{
    bridge.current.state.devs=Array.from({length:11},(_,index)=>dev(index+1));await mount();expect(host.querySelectorAll('.mist-tr')).toHaveLength(10);
    await act(async()=>host.querySelector<HTMLButtonElement>('[aria-label="下一页"]')!.click());expect(host.querySelectorAll('.mist-tr')).toHaveLength(1);
    const search=host.querySelector<HTMLInputElement>('input[aria-label="名称、客户款式或编号"]')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'STYLE-2');search.dispatchEvent(new Event('input',{bubbles:true}));});expect(host.querySelectorAll('.mist-tr')).toHaveLength(1);expect(host.textContent).toContain('实际开发 2');
  });
  it('keeps a failed server stage move in its original column and surfaces the rejection',async()=>{
    bridge.current.run.mockRejectedValueOnce(new Error('须先登记返样'));await mount();await act(async()=>host.querySelector<HTMLButtonElement>('[aria-label="看板视图"]')!.click());
    const card=host.querySelector<HTMLElement>('.mist-kb-card')!;await act(async()=>card.dispatchEvent(new Event('dragstart',{bubbles:true})));await act(async()=>host.querySelectorAll('.mist-kb-col')[2].dispatchEvent(new Event('drop',{bubbles:true})));
    expect(bridge.current.run).toHaveBeenCalledWith({type:'development.move',payload:{devId:'real-1',stage:2}});expect(host.textContent).toContain('须先登记返样');expect(bridge.current.state.devs[0].stage).toBe(1);
  });
  it('does not render stale seed relative dates',async()=>{
    const date=new Date();date.setDate(date.getDate()+1);const due=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    bridge.current.state.devs=[{...dev(1),due,dueRel:'过时的种子日期'}];await mount();expect(host.textContent).toContain('1 天后');expect(host.textContent).not.toContain('过时的种子日期');
  });
  it('applies the fabric owner filter and hides inapplicable customer/view controls',async()=>{
    bridge.current.state.fabrics=[{id:'f1',code:'SR-1',name:'甲的面料',owner:'甲',ownerId:'user-a',due:'2026-10-30',state:'寻样中',tone:'neutral',sub:'',request:'需求1',answer:''},{id:'f2',code:'SR-2',name:'乙的面料',owner:'乙',ownerId:'user-b',due:'2026-10-30',state:'寻样中',tone:'neutral',sub:'',request:'需求2',answer:''}];
    await mount();await tab('面料寻样');expect(host.querySelector('[aria-label="看板视图"]')).toBeNull();expect([...host.querySelectorAll('button')].some(button=>button.textContent?.startsWith('客户'))).toBe(false);
    expect(Array.from(host.querySelectorAll('[role="columnheader"], th'), h=>h.textContent)).toContain('负责人');
    await select('负责人','甲');expect(host.querySelectorAll('.mist-tr')).toHaveLength(1);expect(host.textContent).toContain('甲的面料');expect(host.textContent).not.toContain('乙的面料');
  });
  it('applies the draft customer filter and does not expose owner/view controls without draft data',async()=>{
    bridge.current.state.drafts=[{id:'d1',values:{name:'甲草稿',style:'A',customer:'客户 A'},updatedAt:'2026-10-13T00:00:00Z'},{id:'d2',values:{name:'乙草稿',style:'B',customer:'客户 B'},updatedAt:'2026-10-13T00:00:00Z'}];
    await mount();expect([...host.querySelectorAll('[role="tab"]')].some(t=>t.textContent?.startsWith('草稿'))).toBe(false);await act(async()=>pipe('草稿')!.click());expect(host.querySelector('[aria-label="看板视图"]')).toBeNull();expect([...host.querySelectorAll('button')].some(button=>button.textContent?.startsWith('负责人'))).toBe(false);
    await select('客户','客户 B');expect(host.querySelectorAll('.mist-tr')).toHaveLength(1);expect(host.textContent).toContain('乙草稿');expect(host.textContent).not.toContain('甲草稿');expect(pipe('草稿')!.querySelector('b')!.textContent).toBe('1');
  });
});


describe('three sibling development entries',()=>{
 const fabricDev=(index:number)=>({...dev(index),name:`真实面料开发 ${index}`,img:'clay',values:{domain:'fabric',category:'原始斜纹'} as any});
 const fabric=(id:string,owner:string)=>({id,code:'SR-'+id,name:owner+'的面料',owner,due:'2026-10-30',state:'寻样中',tone:'neutral',sub:'',request:'需求',answer:''});
 const draft=(id:string,name:string,domain?:'fabric',customer='客户 A')=>({id,values:{name,style:'S-'+id,customer,...(domain?{domain}:{})},updatedAt:'2026-10-13T00:00:00Z'});
 beforeEach(()=>{const s=bridge.current.state;s.devs=[dev(1),dev(2),fabricDev(3)];s.fabrics=[fabric('f1','甲'),fabric('f2','乙'),fabric('f3','甲')];s.drafts=[draft('g1','成衣草稿'),draft('x1','面料草稿 1','fabric'),draft('x2','面料草稿 2','fabric','客户 B')];});
 it('shows 成衣开发｜面料开发｜面料寻样 as one level with counts that match each list',async()=>{
  await mount();expect([...host.querySelectorAll('[role="tab"]')].map(t=>t.firstChild?.textContent)).toEqual(['成衣开发','面料开发','面料寻样']);
  expect(host.querySelector('[aria-label="开发业务线"]')).toBeNull();expect(selectedTab()).toBe('成衣开发2');
  expect(tabCount('成衣开发')).toBe('2');expect(tabCount('面料开发')).toBe('1');expect(tabCount('面料寻样')).toBe('3');
  expect(host.querySelectorAll('.mist-tr')).toHaveLength(2);expect(pipe('全部')!.querySelector('b')!.textContent).toBe('2');
  await tab('面料开发');expect(host.querySelectorAll('.mist-tr')).toHaveLength(1);expect(host.textContent).toContain('真实面料开发 3');expect(pipe('全部')!.querySelector('b')!.textContent).toBe('1');
  await tab('面料寻样');expect(host.querySelectorAll('.mist-tr')).toHaveLength(3);expect(pipe('草稿')).toBeUndefined();expect(host.querySelector('.mist-pipeline')).toBeNull();
  expect(developmentTabCounts(bridge.current.state.devs,bridge.current.state.drafts,bridge.current.state.fabrics)).toEqual({garment:2,fabric:1,sourcing:3,drafts:{garment:1,fabric:2}});
 });
 it('keeps stage and draft counts on the same filters as the list and isolates drafts by business line',async()=>{
  await mount();expect(pipe('草稿')!.querySelector('b')!.textContent).toBe('1');
  await select('客户','客户 A');expect(pipe('全部')!.querySelector('b')!.textContent).toBe(String(host.querySelectorAll('.mist-tr').length));expect(host.querySelectorAll('.mist-tr')).toHaveLength(1);
  await act(async()=>pipe('草稿')!.click());expect(host.querySelectorAll('.mist-tr')).toHaveLength(1);expect(host.textContent).toContain('成衣草稿');expect(host.textContent).not.toContain('面料草稿');
  await tab('面料开发');expect(pipe('草稿')!.querySelector('b')!.textContent).toBe('2');await act(async()=>pipe('草稿')!.click());expect(host.querySelectorAll('.mist-tr')).toHaveLength(2);expect(host.textContent).not.toContain('成衣草稿');
  await select('客户','客户 B');expect(host.querySelectorAll('.mist-tr')).toHaveLength(1);expect(pipe('草稿')!.querySelector('b')!.textContent).toBe('1');
  await act(async()=>host.querySelector<HTMLElement>('.mist-tr')!.click());expect(go).toHaveBeenLastCalledWith('development/new','x2',{section:'fabric'});
 });
 it('resets category, owner, customer, initiator, stage, search and page when switching tabs',async()=>{
  const a=dev(1),b=dev(2);a.values={initiator:'internal',category:'大衣'} as any;b.values={initiator:'customer',category:'衬衫'} as any;bridge.current.state.devs=[a,b,fabricDev(3),...Array.from({length:10},(_,i)=>dev(i+10))];
  await mount();await type('名称、客户款式或编号','STYLE-1');await select('品类','大衣');await select('发起方','内部需求');await select('客户','客户 A');await select('负责人','甲');await act(async()=>pipe('工厂与实物')!.click());
  expect(host.querySelectorAll('.mist-tr')).toHaveLength(1);
  await tab('面料开发');expect(go).toHaveBeenLastCalledWith('development',undefined,{section:'fabric'});expect(host.querySelectorAll('.mist-tr')).toHaveLength(1);expect(host.querySelector<HTMLInputElement>('input[aria-label="名称、客户款式或编号"]')!.value).toBe('');
  expect(host.textContent).not.toContain('大衣');expect(pipe('全部')!.getAttribute('aria-pressed')).toBe('true');
  await tab('成衣开发');expect(host.querySelectorAll('.mist-tr')).toHaveLength(10);await act(async()=>host.querySelector<HTMLButtonElement>('[aria-label="下一页"]')!.click());expect(host.querySelectorAll('.mist-tr')).toHaveLength(2);
  await tab('面料寻样');await tab('成衣开发');expect(host.querySelectorAll('.mist-tr')).toHaveLength(10);
 });
 it.each([[undefined,'成衣开发'],['garment','成衣开发'],['fabric','面料开发'],['sourcing','面料寻样'],['unknown','成衣开发']])('restores the tab from route section %s',async(section,label)=>{
  await mount({view:'development',section});expect(selectedTab()?.startsWith(label)).toBe(true);
 });
 it.each([['成衣开发','新建成衣开发案','development/new',undefined,{section:'garment'}],['面料开发','新建面料开发案','development/new',undefined,{section:'fabric'}],['面料寻样','新建面料寻样','development','new',{section:'sourcing'}]] as const)('%s keeps one primary action that enters its own create flow',async(label,text,view,id,target)=>{
  await mount();await tab(label);go.mockClear();
  const primary=[...host.querySelectorAll<HTMLButtonElement>('.mist-page-head-acts button')];
  expect(primary.map(b=>b.textContent)).toEqual([text]);expect(button('新建开发案')).toBeUndefined();
  await act(async()=>primary[0].click());expect(go).toHaveBeenCalledWith(view,id,target);expect(document.body.textContent).not.toContain('选择开发业务线');
 });
 it('opens the sourcing form from its create route and returns to the sourcing list when closed',async()=>{
  bridge.current.state.settings.profileName='乙';await mount({view:'development',id:'new',section:'sourcing'});
  expect(selectedTab()?.startsWith('面料寻样')).toBe(true);expect(document.body.textContent).toContain('新建面料寻样');expect(document.body.textContent).toContain('创建寻样任务');
  expect(document.body.textContent).not.toMatch(/转为开发|转开发|去开发/);
  await act(async()=>[...document.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='关闭')!.click());expect(go).toHaveBeenLastCalledWith('development',undefined,{section:'sourcing'});expect(document.body.textContent).not.toContain('创建寻样任务');
 });
});

it('hides development creation for read-only accounts',async()=>{bridge.canWrite=false;await mount();expect([...host.querySelectorAll('button')].some(b=>b.textContent?.includes('新建成衣开发案'))).toBe(false);});
it('does not open sourcing creation from a read-only deep link',async()=>{bridge.canWrite=false;await mount({view:'development',id:'new',section:'sourcing'});expect(document.querySelector('[role=dialog]')).toBeNull();expect(bridge.current.run).not.toHaveBeenCalled();});

it('does not make development cards draggable for read-only accounts',async()=>{bridge.canWrite=false;await mount();await act(async()=>host.querySelector<HTMLElement>('[aria-label="看板视图"]')!.click());expect(host.querySelector('[draggable="true"]')).toBeNull();expect(bridge.current.run).not.toHaveBeenCalled();});

it('shows one-click clear-filters action on empty filtered sourcing and draft views',async()=>{
  bridge.current.state.fabrics=[{id:'f1',code:'SR-1',name:'羊毛斜纹',owner:'甲',ownerId:'user-a',due:'2026-10-30',state:'寻样中',tone:'neutral',sub:'',request:'需求',answer:''}];
  bridge.current.state.drafts=[{id:'d1',values:{name:'冬季大衣草稿',style:'S-1',customer:'客户 A'},updatedAt:'2026-10-13T00:00:00Z'}];
  await mount({view:'development',section:'sourcing'});
  await type('面料需求、编号或答复','不存在的关键词');
  expect(host.textContent).toContain('没有符合条件的寻样任务');
  const clearSourcing=[...host.querySelectorAll<HTMLElement>('button,a')].find(el=>el.textContent==='清除筛选');
  expect(clearSourcing).toBeTruthy();
  await act(async()=>clearSourcing!.click());
  expect(host.textContent).toContain('羊毛斜纹');

  await tab('成衣开发');
  await act(async()=>pipe('草稿')!.click());
  await type('草稿名称、客户款号或客户','不存在的草稿');
  expect(host.textContent).toContain('没有符合条件的草稿');
  const clearDraft=[...host.querySelectorAll<HTMLElement>('button,a')].find(el=>el.textContent==='清除筛选');
  expect(clearDraft).toBeTruthy();
  await act(async()=>clearDraft!.click());
  expect(host.textContent).toContain('冬季大衣草稿');
  expect(pipe('草稿')!.getAttribute('aria-pressed')).toBe('true');
});

it('requests export with a dated filename without duplicate 案',async()=>{
  let detail:GeneratedExportRequest|undefined;
  const listener=(event:Event)=>{event.preventDefault();detail=(event as CustomEvent<GeneratedExportRequest>).detail;};
  document.addEventListener(GENERATED_EXPORT_EVENT,listener);
  try{
    await mount();
    const exportBtn=[...host.querySelectorAll<HTMLElement>('button,a')].find(el=>el.textContent==='导出');
    expect(exportBtn).toBeTruthy();
    await act(async()=>exportBtn!.click());
    expect(detail?.filename).toMatch(/^Bambook-成衣开发案-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(detail?.filename).not.toContain('开发案案');
  }finally{
    document.removeEventListener(GENERATED_EXPORT_EVENT,listener);
  }
});

describe('DevListPage fabricOpen unsaved guard, memoized cover/counts and language switching',()=>{
  function GuardedHarness({initial,onNavAttempt}:{initial:Route;onNavAttempt?:(fn:(proceed:()=>void)=>void)=>void}){
    const nav=usePageNavigationController();
    const [route,setRoute]=React.useState<Route>(initial);
    React.useEffect(()=>{onNavAttempt?.(nav.attempt);},[nav.attempt,onNavAttempt]);
    const navigate=(view:string,id?:string,target:RouteTarget={})=>{
      nav.attempt(()=>{go(view,id,target);if(view==='development')setRoute({view,id,...target});});
    };
    return <MistRoot><PageNavigationGuardContext.Provider value={nav.register}><Nav.Provider value={{route,go:navigate,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevListPage/></Nav.Provider></PageNavigationGuardContext.Provider></MistRoot>;
  }
  async function mountGuarded(initial:Route){
    let attemptNav:(proceed:()=>void)=>void=fn=>fn();
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
    await act(async()=>root!.render(<GuardedHarness initial={initial} onNavAttempt={fn=>{attemptNav=fn;}}/>));
    return {attemptNav:()=>attemptNav};
  }
  function setFieldValue(el:HTMLInputElement|HTMLTextAreaElement,value:string){
    const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value')!.set!.call(el,value);
    el.dispatchEvent(new Event('input',{bubbles:true}));
  }

  it('closes fabricOpen cleanly without prompting when untouched or read-only',async()=>{
    bridge.current.state.market={suppliers:[{id:'sup-1',name:'测试面料厂'}],products:[]};
    bridge.current.state.fabrics=[
      {id:'fab-open',code:'SR-OPEN',name:'弹力斜纹',owner:'甲',ownerId:'user-a',due:'2026-10-30',state:'寻样中',tone:'neutral',sub:'',request:'克重 240g',answer:'',confirmed:false,fileIds:[],candidates:[]},
      {id:'fab-done',code:'SR-DONE',name:'已确认面料',owner:'甲',ownerId:'user-a',due:'2026-10-30',state:'已确认',tone:'ok',sub:'',request:'需求',answer:'已完成',confirmed:true,fileIds:[],candidates:[]},
    ];
    await mountGuarded({view:'development',section:'sourcing'});
    // Open editable fabric, do not modify, click 关闭 -> closes immediately without unsaved prompt
    await act(async()=>host.querySelectorAll<HTMLElement>('.mist-tr')[0].click());
    const dialog=getByRole(document.body,'dialog',{name:'面料寻样详情'});
    expect(dialog).toBeTruthy();
    const unloadClean=new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(unloadClean);
    expect(unloadClean.defaultPrevented).toBe(false);
    await act(async()=>getAllByRole(dialog,'button',{name:'关闭',exact:true}).at(-1)!.click());
    expect(queryByRole(document.body,'dialog')).toBeNull();

    // Open read-only confirmed fabric -> closes directly without prompt
    await act(async()=>host.querySelectorAll<HTMLElement>('.mist-tr')[1].click());
    const roDialog=getByRole(document.body,'dialog',{name:'面料寻样详情'});
    await act(async()=>getAllByRole(roDialog,'button',{name:'关闭',exact:true}).at(-1)!.click());
    expect(queryByRole(document.body,'dialog')).toBeNull();
  });

  it('intercepts close, beforeunload, and navigation when fabric candidates or fields are dirty, and supports stay vs discard',async()=>{
    bridge.current.state.market={suppliers:[{id:'sup-1',name:'测试面料厂'}],products:[]};
    bridge.current.state.fabrics=[
      {id:'fab-edit',code:'SR-EDIT',name:'弹力斜纹',owner:'甲',ownerId:'user-a',due:'2026-10-30',state:'寻样中',tone:'neutral',sub:'',request:'克重 240g',answer:'',confirmed:false,fileIds:[],candidates:[]},
    ];
    const {attemptNav}=await mountGuarded({view:'development',section:'sourcing'});
    await act(async()=>host.querySelector<HTMLElement>('.mist-tr')!.click());
    const dialog=getByRole(document.body,'dialog',{name:'面料寻样详情'});

    // Add a candidate row and edit its article -> dialog becomes dirty
    await act(async()=>getByRole(dialog,'button',{name:'添加候选',exact:true}).click());
    const articleInput=getByRole(dialog,'textbox',{name:'品号'}) as HTMLInputElement;
    await act(async()=>{setFieldValue(articleInput,'ART-900');});

    // beforeunload is prevented while dirty
    const unloadDirty=new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(unloadDirty);
    expect(unloadDirty.defaultPrevented).toBe(true);

    // Clicking 关闭 triggers unsaved confirmation dialog; 继续编辑 keeps edits intact
    await act(async()=>getAllByRole(dialog,'button',{name:'关闭',exact:true}).at(-1)!.click());
    const warn=getByRole(document.body,'dialog',{name:'离开此页面？'});
    expect(warn.textContent).toContain('当前未保存的填写内容将会丢失');
    await act(async()=>getByRole(warn,'button',{name:'继续编辑',exact:true}).click());
    expect(queryByRole(document.body,'dialog',{name:'离开此页面？'})).toBeNull();
    expect((getByRole(dialog,'textbox',{name:'品号'}) as HTMLInputElement).value).toBe('ART-900');

    // In-app navigation attempt is also blocked until confirmed
    const proceedNav=vi.fn();
    await act(async()=>attemptNav()(proceedNav));
    const navWarn=getByRole(document.body,'dialog',{name:'离开此页面？'});
    expect(proceedNav).not.toHaveBeenCalled();
    await act(async()=>getByRole(navWarn,'button',{name:'继续编辑',exact:true}).click());

    // Clicking header X 关闭 then 放弃更改离开 closes the fabric dialog cleanly
    await act(async()=>getAllByRole(dialog,'button',{name:'关闭',exact:true})[0].click());
    const discardWarn=getByRole(document.body,'dialog',{name:'离开此页面？'});
    await act(async()=>getByRole(discardWarn,'button',{name:'放弃更改离开',exact:true}).click());
    expect(queryByRole(document.body,'dialog')).toBeNull();
  });

  it('releases the unsaved guard before saving and restores it when save fails',async()=>{
    bridge.current.state.market={suppliers:[{id:'sup-1',name:'测试面料厂'}],products:[]};
    bridge.current.state.settings.profileName='甲';
    bridge.current.state.members=[{userId:'user-a',name:'甲'}];
    await mountGuarded({view:'development',id:'new',section:'sourcing'});
    const dialog=getByRole(document.body,'dialog',{name:'新建面料寻样'});
    const inputs=[...dialog.querySelectorAll<HTMLInputElement>('input')];
    const reqArea=dialog.querySelector<HTMLTextAreaElement>('textarea')!;
    const dueInput=dialog.querySelector<HTMLInputElement>('input[type="date"]')!;
    await act(async()=>{setFieldValue(inputs[0],'精纺羊毛');setFieldValue(dueInput,'2026-12-31');setFieldValue(reqArea,'支数 120S');});
    const ownerSel=getByRole(dialog,'combobox',{name:'负责人'}) as HTMLSelectElement;
    if(!ownerSel.value)await act(async()=>fireEvent.change(ownerSel,{target:{value:'user-a'}}));

    // Save fails -> restore() keeps the guard active so closing still prompts
    bridge.current.run.mockRejectedValueOnce(new Error('网络超时'));
    await act(async()=>getByRole(dialog,'button',{name:'创建寻样任务',exact:true}).click());
    expect(dialog.textContent).toContain('网络超时');
    await act(async()=>getAllByRole(dialog,'button',{name:'关闭',exact:true}).at(-1)!.click());
    const stillGuarded=getByRole(document.body,'dialog',{name:'离开此页面？'});
    await act(async()=>getByRole(stillGuarded,'button',{name:'继续编辑',exact:true}).click());

    // Save succeeds -> release() allows close + sourcing list navigation without any unsaved prompt
    bridge.current.run.mockResolvedValueOnce({requestId:'c-2',revision:2,result:{id:'f-new'}});
    await act(async()=>getByRole(dialog,'button',{name:'创建寻样任务',exact:true}).click());
    expect(queryByRole(document.body,'dialog')).toBeNull();
    expect(go).toHaveBeenLastCalledWith('development',undefined,{section:'sourcing'});
    const unloadAfter=new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(unloadAfter);
    expect(unloadAfter.defaultPrevented).toBe(false);
  });

  it('refreshes memoized list headers, cover lookup and stage counts cleanly on zh-CN <-> en-US switch',async()=>{
    const d1={...dev(1),currentVersionId:'v-1',fileIds:['f-dev']};
    bridge.current.state.devs=[d1];
    bridge.current.state.versions=[{id:'v-1',devId:d1.id,fileIds:['f-ver']}];
    bridge.current.state.files=[
      {id:'f-ver',name:'version-cover.png',mimeType:'image/png',size:10,storageKey:'k1',createdAt:''},
      {id:'f-dev',name:'dev-fallback.png',mimeType:'image/png',size:10,storageKey:'k2',createdAt:''},
    ];
    bridge.current.fileUrl=vi.fn((file:any)=>`/files/${file.id}`);
    try{
      setInterfaceLanguage('zh-CN');
      await mount();
      expect(host.textContent).toContain('开发与寻样');
      expect(host.textContent).toContain('开发对象');
      expect(bridge.current.fileUrl).toHaveBeenCalledWith(expect.objectContaining({id:'f-ver'}));

      await act(async()=>{
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      expect(host.textContent).not.toContain('开发与寻样');

      await act(async()=>{
        setInterfaceLanguage('zh-CN');
      });
      expect(host.textContent).toContain('开发与寻样');
    }finally{
      act(()=>{setInterfaceLanguage('zh-CN');});
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W68-Fix-E: filters devs and drafts by customerId even when two customers share the same display name',async()=>{
    bridge.current.state.customers=[{id:'cust-1',name:'同名客户'},{id:'cust-2',name:'同名客户'}];
    bridge.current.state.devs=[
      {...dev(1),name:'客户一开发',customer:'同名客户',customerId:'cust-1'},
      {...dev(2),name:'客户二开发',customer:'同名客户',customerId:'cust-2'},
    ];
    bridge.current.state.drafts=[
      {id:'draft-1',values:{name:'客户一草稿',style:'S-1',customer:'cust-1'},updatedAt:'2026-10-13T00:00:00Z'},
      {id:'draft-2',values:{name:'客户二草稿',style:'S-2',customer:'cust-2'},updatedAt:'2026-10-13T00:00:00Z'},
      {id:'draft-legacy',values:{name:'歧义旧草稿',style:'S-3',customer:'同名客户'},updatedAt:'2026-10-13T00:00:00Z'},
    ];
    await mount();
    await select('客户','同名客户 · cust-1');
    expect(host.textContent).toContain('客户一开发');
    expect(host.textContent).not.toContain('客户二开发');
    await act(async()=>pipe('草稿')!.click());
    expect(host.textContent).toContain('客户一草稿');
    expect(host.textContent).not.toContain('客户二草稿');
    expect(host.textContent).not.toContain('歧义旧草稿');
  });

  it('W68-Fix-E: shows a removable placeholder for dangling sourcing attachments and disables inputs/buttons while busy',async()=>{
    let resolveRun!:(value:any)=>void;
    bridge.current.run.mockImplementation(()=>new Promise(resolve=>{resolveRun=resolve;}));
    bridge.current.state.market={suppliers:[],products:[]};
    bridge.current.state.files=[];
    bridge.current.state.fabrics=[{id:'fab-dangling',code:'SR-DANGLE',name:'斜纹布',owner:'甲',ownerId:'user-a',due:'2026-10-30',state:'寻样中',tone:'neutral',sub:'',request:'克重 240g',answer:'已有答复',confirmed:false,fileIds:['missing-file-1'],candidates:[]}];
    await mount({view:'development',section:'sourcing'});
    await act(async()=>host.querySelector<HTMLElement>('.mist-tr')!.click());
    const dialog=getByRole(document.body,'dialog',{name:'面料寻样详情'});
    expect(dialog.textContent).toContain('附件不可用（missing-file-1）');

    // Removing the dangling attachment clears it from the form state
    await act(async()=>getByRole(dialog,'button',{name:'移除',exact:true}).click());
    expect(dialog.textContent).not.toContain('missing-file-1');

    // While saving an answer, action buttons and inputs are disabled
    await act(async()=>getByRole(dialog,'button',{name:'保存寻样答复',exact:true}).click());
    expect((getByRole(dialog,'button',{name:'保存寻样答复',exact:true}) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole(dialog,'button',{name:'确认结果',exact:true}) as HTMLButtonElement).disabled).toBe(true);
    expect([...dialog.querySelectorAll<HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement>('input,textarea,select')].filter(el=>el.type!=='file').every(el=>el.disabled)).toBe(true);
    await act(async()=>{resolveRun({requestId:'done',revision:2,result:{}});});
  });

  it('W104: sorts full development list before 10/page pagination and resets page on sort change',async()=>{
    bridge.current.state.devs=Array.from({length:12},(_,i)=>({
      ...dev(i+1),
      name:i===11?'末页最大开发':'开发 '+String(i+1).padStart(2,'0'),
      due:i===11?'2099-12-31':`2026-10-${String(10+i).padStart(2,'0')}`,
      stage:i===11?4:1,
    }));
    await mount();
    const table=()=>getByRole(host,'table',{name:'成衣开发案'});
    const rows=()=>getAllByRole(table(),'row').slice(1);
    expect(rows()).toHaveLength(10);
    expect(table().textContent).not.toContain('末页最大开发');

    // 先翻到第 2 页确认存在，再点击「目标日期」排序升序→降序，验证重置回 1 / 2 且末页最新日期浮到第 1 行
    await act(async()=>getByRole(table(),'button',{name:'下一页'}).click());
    expect(table().textContent).toContain('2 / 2');
    expect(table().textContent).toContain('末页最大开发');
    await act(async()=>getByRole(table(),'columnheader',{name:'目标日期'}).click());
    expect(table().textContent).toContain('1 / 2');
    await act(async()=>getByRole(table(),'columnheader',{name:'目标日期'}).click());
    expect(getByRole(table(),'columnheader',{name:'目标日期'}).getAttribute('aria-sort')).toBe('descending');
    expect(rows()[0].textContent).toContain('末页最大开发');
  });

  it('W108: clamps internal page state when development records shrink from 3 pages to 2 pages',async()=>{
    const fullDevs=Array.from({length:22},(_,i)=>dev(i+1));
    bridge.current.state={...bridge.current.state,devs:fullDevs};
    const Wrapper=({tick:_tick}:{tick:number})=><Nav.Provider value={{route:{view:'development'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevListPage/></Nav.Provider>;
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
    await act(async()=>root!.render(<Wrapper tick={0}/>));
    const table=()=>getByRole(host,'table',{name:'成衣开发案'});
    await act(async()=>getByRole(table(),'button',{name:'下一页'}).click());
    await act(async()=>getByRole(table(),'button',{name:'下一页'}).click());
    expect(table().textContent).toContain('3 / 3');

    bridge.current.state={...bridge.current.state,devs:fullDevs.slice(0,12)};
    await act(async()=>root!.render(<Wrapper tick={1}/>));
    expect(table().textContent).toContain('2 / 2');

    // 恢复 22 条后停留在第 2 页，证明内部 page 已回夹而非仅渲染期截断
    bridge.current.state={...bridge.current.state,devs:fullDevs};
    await act(async()=>root!.render(<Wrapper tick={2}/>));
    expect(table().textContent).toContain('2 / 3');
  });

  it('W110: marks 目标日期 required and disables create/update submit while 目标日期 is empty',async()=>{
    bridge.current.state.market={suppliers:[{id:'sup-1',name:'测试面料厂'}],products:[]};
    bridge.current.state.settings.profileName='甲';
    bridge.current.state.members=[{userId:'user-a',name:'甲'}];
    bridge.current.state.fabrics=[
      {id:'fab-open',code:'SR-OPEN',name:'弹力斜纹',owner:'甲',ownerId:'user-a',due:'2026-12-20',state:'寻样中',tone:'neutral',sub:'',request:'克重 240g',answer:'',confirmed:false,fileIds:[],candidates:[]},
    ];
    await mountGuarded({view:'development',id:'new',section:'sourcing'});
    const createDialog=getByRole(document.body,'dialog',{name:'新建面料寻样'});
    const dueInput=createDialog.querySelector<HTMLInputElement>('input[type="date"]')!;
    const dueField=dueInput.closest('.mist-field')!;
    expect(dueField.querySelector('.mist-field-label')?.textContent).toContain('目标日期*');

    const nameInput=createDialog.querySelector<HTMLInputElement>('input:not([type="date"])')!;
    const reqArea=createDialog.querySelector<HTMLTextAreaElement>('textarea')!;
    const ownerSel=getByRole(createDialog,'combobox',{name:'负责人'}) as HTMLSelectElement;
    await act(async()=>{setFieldValue(nameInput,'精纺羊毛');setFieldValue(reqArea,'支数 120S');});
    if(!ownerSel.value)await act(async()=>fireEvent.change(ownerSel,{target:{value:'user-a'}}));

    const createBtn=getByRole(createDialog,'button',{name:'创建寻样任务',exact:true}) as HTMLButtonElement;
    expect(createBtn.disabled).toBe(true);
    await act(async()=>createBtn.click());
    expect(bridge.current.run).not.toHaveBeenCalled();

    await act(async()=>{setFieldValue(dueInput,'2026-12-31');});
    expect(createBtn.disabled).toBe(false);

    // Close and discard to inspect edit mode
    await act(async()=>getAllByRole(createDialog,'button',{name:'关闭',exact:true}).at(-1)!.click());
    const warn=getByRole(document.body,'dialog',{name:'离开此页面？'});
    await act(async()=>getByRole(warn,'button',{name:'放弃更改离开',exact:true}).click());

    await act(async()=>host.querySelector<HTMLElement>('.mist-tr')!.click());
    const detailDialog=getByRole(document.body,'dialog',{name:'面料寻样详情'});
    const detailDue=detailDialog.querySelector<HTMLInputElement>('input[type="date"]')!;
    const updateBtn=getByRole(detailDialog,'button',{name:'保存需求修改',exact:true}) as HTMLButtonElement;
    expect(updateBtn.disabled).toBe(false);
    await act(async()=>{setFieldValue(detailDue,'');});
    expect(updateBtn.disabled).toBe(true);
    await act(async()=>updateBtn.click());
    expect(bridge.current.run).not.toHaveBeenCalled();
    await act(async()=>{setFieldValue(detailDue,'2026-12-25');});
    expect(updateBtn.disabled).toBe(false);
  });

  it('W120: paginates sourcing and draft tables at 20 rows, hides pagination bar at <=20 rows, and resets to page 1 on filter change',async()=>{
    const makeFabrics=(count:number)=>Array.from({length:count},(_,i)=>({
      id:`fab-${i+1}`,
      code:`SR-${String(i+1).padStart(3,'0')}`,
      name:`寻样面料-${String(i+1).padStart(2,'0')}`,
      owner:'甲',
      ownerId:'user-a',
      due:'2026-12-20',
      state:'寻样中',
      tone:'neutral',
      sub:'',
      request:'克重 240g',
      answer:'',
      confirmed:false,
      fileIds:[],
      candidates:[],
    }));
    const makeDrafts=(count:number)=>Array.from({length:count},(_,i)=>({
      id:`draft-${i+1}`,
      updatedAt:'2026-12-10T08:00:00Z',
      values:{
        domain:'garment',
        name:`开发草稿-${String(i+1).padStart(2,'0')}`,
        style:`ST-${String(i+1).padStart(2,'0')}`,
        customer:i<1?'客户甲':'客户乙',
        category:'外套',
      },
    }));

    // 1) Sourcing table: 21 rows -> 20 on page 1, 1 on page 2
    bridge.current.state={...bridge.current.state,fabrics:makeFabrics(21)};
    const SourcingWrap=({tick:_t}:{tick:number})=><Nav.Provider value={{route:{view:'development',section:'sourcing'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevListPage/></Nav.Provider>;
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
    await act(async()=>root!.render(<SourcingWrap tick={0}/>));
    const fabTable=()=>getByRole(host,'table',{name:'面料寻样'});
    expect(fabTable().querySelectorAll('.mist-tr')).toHaveLength(20);
    expect(fabTable().textContent).toContain('1 / 2');
    await act(async()=>getByRole(fabTable(),'button',{name:'下一页'}).click());
    expect(fabTable().querySelectorAll('.mist-tr')).toHaveLength(1);
    expect(fabTable().textContent).toContain('2 / 2');
    // Search resets to page 1
    const fabSearch=host.querySelector<HTMLInputElement>('input[placeholder*="面料需求"]')!;
    await act(async()=>{setFieldValue(fabSearch,'寻样面料');});
    expect(fabTable().textContent).toContain('1 / 2');
    expect(fabTable().querySelectorAll('.mist-tr')).toHaveLength(20);
    await act(async()=>{setFieldValue(fabSearch,'');});
    // Shrink to 20 -> hides pagination bar
    bridge.current.state={...bridge.current.state,fabrics:makeFabrics(20)};
    await act(async()=>root!.render(<SourcingWrap tick={1}/>));
    expect(fabTable().querySelectorAll('.mist-tr')).toHaveLength(20);
    expect(queryByRole(fabTable(),'button',{name:'下一页'})).toBeNull();
    await act(async()=>root!.unmount());host.remove();

    // 2) Draft table: 21 rows -> 20 on page 1, 1 on page 2
    bridge.current.state={...bridge.current.state,drafts:makeDrafts(21)};
    const DraftWrap=({tick:_t}:{tick:number})=><Nav.Provider value={{route:{view:'development',section:'garment'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevListPage/></Nav.Provider>;
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
    await act(async()=>root!.render(<DraftWrap tick={0}/>));
    await act(async()=>getByRole(host,'button',{name:/草稿\s*21/}).click());
    const draftTable=()=>getByRole(host,'table',{name:'成衣开发草稿'});
    expect(draftTable().querySelectorAll('.mist-tr')).toHaveLength(20);
    expect(draftTable().textContent).toContain('1 / 2');
    await act(async()=>getByRole(draftTable(),'button',{name:'下一页'}).click());
    expect(draftTable().querySelectorAll('.mist-tr')).toHaveLength(1);
    expect(draftTable().textContent).toContain('2 / 2');
    // Search resets to page 1
    const draftSearch=host.querySelector<HTMLInputElement>('input[placeholder*="草稿名称"]')!;
    await act(async()=>{setFieldValue(draftSearch,'开发草稿');});
    expect(draftTable().textContent).toContain('1 / 2');
    expect(draftTable().querySelectorAll('.mist-tr')).toHaveLength(20);
    await act(async()=>{setFieldValue(draftSearch,'');});
    // Shrink to 20 -> hides pagination bar
    bridge.current.state={...bridge.current.state,drafts:makeDrafts(20)};
    await act(async()=>root!.render(<DraftWrap tick={1}/>));
    expect(draftTable().querySelectorAll('.mist-tr')).toHaveLength(20);
    expect(queryByRole(draftTable(),'button',{name:'下一页'})).toBeNull();
  });

  it('W130: preserves dynamic owner and customer names in en-US filter dropdowns while translating static All options',async()=>{
    bridge.current.state.customers=[
      {id:'c-1',name:'订单管理'},
      {id:'c-2',name:'采购管理'},
    ];
    bridge.current.state.devs=[
      {id:'d-1',code:'DV-1',name:'样衣A',style:'S-1',owner:'订单管理',ownerId:'u-1',stage:0,due:'2026-12-01',tone:'neutral',state:'进行中',ver:'V1',goal:'',factory:'',fac:0,img:'coat',values:{domain:'garment',category:'外套'}},
      {id:'d-2',code:'DV-2',name:'样衣B',style:'S-2',owner:'采购管理',ownerId:'u-2',stage:0,due:'2026-12-02',tone:'neutral',state:'进行中',ver:'V1',goal:'',factory:'',fac:0,img:'coat',values:{domain:'garment',category:'外套'}},
    ];
    bridge.current.state.members=[
      {userId:'u-1',name:'订单管理'},
      {userId:'u-2',name:'采购管理'},
    ];
    try{
      await act(async()=>{setInterfaceLanguage('en-US');await ensureEnglishCatalogue();});
      await mount({view:'development',section:'garment'});
      const readMenu=async(chipText:string)=>{
        const trigger=[...host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')].find(b=>b.textContent?.includes(chipText));
        expect(trigger,chipText).toBeTruthy();
        await act(async()=>trigger!.click());
        const items=[...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].map(el=>el.textContent?.trim());
        await act(async()=>trigger!.click());
        return items;
      };
      expect(await readMenu('Owner')).toEqual(['All','订单管理','采购管理']);
      expect(await readMenu('Customer')).toEqual(['All customers','订单管理','采购管理']);

      // Sourcing dialog owner Select (SHOULD_FIX-2)
      await act(async()=>root!.unmount());host.remove();
      await mount({view:'development',section:'sourcing'});
      const createBtn=[...host.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.getAttribute('data-ai-guide')==='development.create');
      expect(createBtn).toBeTruthy();
      await act(async()=>createBtn!.click());
      const ownerSelect=document.body.querySelector('select[aria-label="Owner"]') as HTMLSelectElement;
      expect(ownerSelect).toBeTruthy();
      expect([...ownerSelect.options].map(o=>o.textContent)).toEqual(['Select Person in Charge','订单管理','采购管理']);
    }finally{
      act(()=>{setInterfaceLanguage('zh-CN');});
      localStorage.removeItem('bambook.device.locale');
    }
  });
});

it('W146: locks fabric dialog expectedRevision at open moment, retries on failure, handles 0 boundary, monotonic consumption, and closes on workspace switch', async () => {
  const fabric = {
    id: 'fab-1', code: 'FAB-01', name: 'Merino Twill', request: '320gsm', ownerId: 'user-a', owner: '甲',
    due: '2026-12-30', answer: 'Sample ready', note: '', fileIds: [], candidates: [], confirmed: false,
    tone: 'neutral' as const, state: '寻样中', sub: '',
  };
  bridge.current.state.fabrics = [fabric];
  bridge.current.state.market = { suppliers: [], products: [] };
  bridge.current.workspace = { id: 'ws-1', revision: 0 };
  bridge.current.run.mockResolvedValue({ requestId: 'r0', result: {} });
  await mount({ view: 'development', section: 'sourcing' });

  // 1) revision === 0 boundary + consumed 0 stays undefined until > 0
  await act(async () => getByRole(host, 'row', { name: /Merino Twill/ }).click());
  await act(async () => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '保存需求修改' }).click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fabric.update' }),
    { expectedRevision: 0 },
  );
  // Still revision 0 -> consumed, single-arg call
  await act(async () => getByRole(host, 'row', { name: /Merino Twill/ }).click());
  await act(async () => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '保存需求修改' }).click());
  expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

  // 2) Open at revision 5, background advances to 6 -> failed attempt & retry still send 5
  bridge.current.workspace = { id: 'ws-1', revision: 5 };
  await act(async () => root!.render(<Harness initial={{ view: 'development', section: 'sourcing' }} />));
  await act(async () => getByRole(host, 'row', { name: /Merino Twill/ }).click());
  bridge.current.workspace = { id: 'ws-1', revision: 6 };
  await act(async () => root!.render(<Harness initial={{ view: 'development', section: 'sourcing' }} />));
  bridge.current.run.mockRejectedValueOnce(new Error('save failed'));
  await act(async () => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '保存需求修改' }).click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fabric.update' }),
    { expectedRevision: 5 },
  );
  expect(queryByRole(document.body, 'dialog')).not.toBeNull();
  bridge.current.run.mockResolvedValueOnce({ requestId: 'r2', revision: 6, result: {} });
  await act(async () => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '保存需求修改' }).click());
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fabric.update' }),
    { expectedRevision: 5 },
  );

  // 3) Workspace switch closes open fabric dialog
  bridge.current.workspace = { id: 'ws-1', revision: 6 };
  await act(async () => root!.render(<Harness initial={{ view: 'development', section: 'sourcing' }} />));
  await act(async () => getByRole(host, 'row', { name: /Merino Twill/ }).click());
  expect(queryByRole(document.body, 'dialog')).not.toBeNull();
  bridge.current.workspace = { id: 'ws-2', revision: 1 };
  await act(async () => root!.render(<Harness initial={{ view: 'development', section: 'sourcing' }} />));
  expect(queryByRole(document.body, 'dialog')).toBeNull();
});

it('W146: development.move sends expectedRevision and retains monotonic receipt revision against rollback (6 -> 4)', async () => {
  bridge.current.workspace = { id: 'ws-m', revision: 5 };
  bridge.current.run.mockResolvedValueOnce({ requestId: 'm1', revision: 6, result: {} });
  await mount({ view: 'development', section: 'garment' });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="看板视图"]')!.click());
  const card = host.querySelector<HTMLElement>('.mist-kb-card')!;
  const targetCol = host.querySelectorAll('.mist-kb-col')[2];
  await act(async () => { card.dispatchEvent(new Event('dragstart', { bubbles: true })); });
  await act(async () => { targetCol.dispatchEvent(new Event('drop', { bubbles: true })); });
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    { type: 'development.move', payload: { devId: 'real-1', stage: 2 } },
    { expectedRevision: 5 },
  );
  // Background rolls workspace.revision back to 4 -> monotonic receipt revision 6 is preserved
  bridge.current.workspace = { id: 'ws-m', revision: 4 };
  await act(async () => root!.render(<Harness initial={{ view: 'development', section: 'garment' }} />));
  const card2 = host.querySelector<HTMLElement>('.mist-kb-card')!;
  const targetCol2 = host.querySelectorAll('.mist-kb-col')[2];
  bridge.current.run.mockResolvedValueOnce({ requestId: 'm2', revision: 7, result: {} });
  await act(async () => { card2.dispatchEvent(new Event('dragstart', { bubbles: true })); });
  await act(async () => { targetCol2.dispatchEvent(new Event('drop', { bubbles: true })); });
  expect(bridge.current.run.mock.calls).toHaveLength(2);
  expect(bridge.current.run).toHaveBeenLastCalledWith(
    { type: 'development.move', payload: { devId: 'real-1', stage: 2 } },
    { expectedRevision: 6 },
  );
});

it('W5-C: displays primary create buttons in empty garment/fabric/sourcing states when canWrite', async () => {
  bridge.current.state.devs = [];
  bridge.current.state.fabrics = [];
  bridge.canWrite = true;

  await mount({ view: 'development', section: 'garment' });
  const emptyGarment = host.querySelector('.mist-empty') as HTMLElement;
  expect(getByRole(emptyGarment, 'button', { name: '新建成衣开发案' })).toBeTruthy();

  await mount({ view: 'development', section: 'fabric' });
  const emptyFabric = host.querySelector('.mist-empty') as HTMLElement;
  expect(getByRole(emptyFabric, 'button', { name: '新建面料开发案' })).toBeTruthy();

  await mount({ view: 'development', section: 'sourcing' });
  const emptySourcing = host.querySelector('.mist-empty') as HTMLElement;
  expect(getByRole(emptySourcing, 'button', { name: '新建面料寻样' })).toBeTruthy();

  // Read-only hides empty create button
  bridge.canWrite = false;
  await mount({ view: 'development', section: 'garment' });
  expect(queryByRole(host.querySelector('.mist-empty') as HTMLElement, 'button', { name: '新建成衣开发案' })).toBeNull();
});
