// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { applyMistCommand, createMistState, type MistCommand } from '../../../../server/src/shared/mistWorkspace';
import { CalendarPage, calendarFormError, calendarWeek } from './CalendarPage';
import { Nav, type Route } from '../nav';

const bridge=vi.hoisted(()=>({current:null as any,sessionKey:'session-a',userId:'owner'}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>bridge.current}));
vi.mock('../runtime/auth', () => { const useMistSession = ()=>({sessionKey:bridge.sessionKey,user:{id:bridge.userId,displayName:'当前日程用户'}}); return { useMistSession, useOptionalMistSession: useMistSession }; });
let root:Root|undefined,host:HTMLDivElement;const go=vi.fn();
const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const originalTarget={view:'development/detail',id:'dev-a',versionId:'original-version'};
beforeEach(()=>{
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;go.mockReset();bridge.sessionKey='session-a';bridge.userId='owner';sessionStorage.clear();let sequence=0;
  const context={id:()=>`calendar-${++sequence}`,now:new Date().toISOString(),actorName:'日程创建人'};
  const state=createMistState(context,'empty');state.calendar=[{id:'event-a',title:'已保存的评审',date:today(),time:'14:00',note:'原始说明',target:originalTarget}];
  bridge.current={state,workspace:{id:'workspace-a',revision:0},loading:false,saving:false,error:'',pending:null,refresh:vi.fn(async()=>{}),recover:vi.fn(),run:vi.fn(async(command:MistCommand)=>{const result=applyMistCommand(bridge.current.state,command,context);bridge.current.state=result.state;return{requestId:'request-a',revision:1,result:result.result};})};
});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();});
const view=(section?:string,sourcePosition?:Route['sourcePosition'])=> <Nav.Provider value={{route:{view:'calendar',section,sourcePosition},go,theme:'light' as const,toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><CalendarPage/></Nav.Provider>;
async function mount(section?:string){host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(view(section)));}
async function click(text:string){const button=[...document.querySelectorAll('button')].find(item=>item.textContent?.trim()===text||item.getAttribute('aria-label')===text);expect(button,text).toBeTruthy();await act(async()=>button!.click());}
async function fill(label:string,value:string){const field=[...document.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')===label);const control=field?.querySelector('input,textarea') as HTMLInputElement|HTMLTextAreaElement;expect(control,label).toBeTruthy();await act(async()=>{const prototype=control.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value')!.set!.call(control,value);control.dispatchEvent(new Event('input',{bubbles:true}));control.dispatchEvent(new Event('change',{bubbles:true}));});}

describe('Mist calendar',()=>{
  it('moves by whole months in month view and clamps January 31 to leap day',async()=>{
    await mount('2024-01-31');await click('月');await click('下个月');
    expect(host.querySelector('.mist-week [aria-pressed="true"] b')?.textContent).toBe('29');
    expect(host.querySelectorAll('.mist-week button')).toHaveLength(29);
    await click('上个月');expect(host.querySelectorAll('.mist-week button')).toHaveLength(31);
    await click('周');expect(host.querySelectorAll('.mist-week button')).toHaveLength(7);
  });
  it('restores the calendar date and filters from the source entry only in the same session and workspace',async()=>{
    const returnTo:Route['sourcePosition']={view:'calendar',scope:'session-a:workspace-a',date:'2026-10-31',mode:'month',mineOnly:true};
    await mount('2026-09-01');await act(async()=>root!.render(view('2026-09-01',returnTo)));
    expect(host.querySelector('.mist-week [aria-pressed="true"] b')?.textContent).toBe('31');
    expect(host.querySelectorAll('.mist-week button')).toHaveLength(31);
    expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(true);
    bridge.sessionKey='session-b';await act(async()=>root!.render(view('2026-09-01',returnTo)));
    expect(host.querySelectorAll('.mist-week button')).toHaveLength(7);
    expect(host.querySelector('.mist-week [aria-pressed="true"] b')?.textContent).toBe('1');
    expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(false);
  });
  it('builds a Monday-first week across the year boundary and validates date/time values',()=>{
    expect(calendarWeek('2026-12-31').map(day=>day.key)).toEqual(['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03']);
    expect(calendarFormError({title:'评审',date:'2026-02-31',time:'14:00'})).toContain('日期');
    expect(calendarFormError({title:'评审',date:'2026-10-12',time:'14:70'})).toContain('时间');
  });
  it('creates a real command and displays the shared server result',async()=>{
    await mount();await click('新建日程');await fill('日程名称','新客户会议');await fill('日期',today());await fill('时间','16:20');await fill('安排说明','带款式资料');await click('保存日程');
    expect(bridge.current.run).toHaveBeenCalledWith({type:'calendar.save',payload:{title:'新客户会议',date:today(),time:'16:20',note:'带款式资料'}},{expectedRevision:0});
    expect(host.textContent).toContain('新客户会议');expect(document.querySelector('[data-calendar-editor]')).toBeNull();
  });
  it('edits the original calendar ID and preserves the exact version association',async()=>{
    await mount();await click('已保存的评审');await fill('日程名称','评审调整');await click('保存日程');
    expect(bridge.current.run).toHaveBeenCalledWith({type:'calendar.save',payload:{id:'event-a',title:'评审调整',date:today(),time:'14:00',note:'原始说明',target:originalTarget}},{expectedRevision:0});
    expect(bridge.current.state.calendar).toHaveLength(1);expect(host.textContent).toContain('评审调整');
  });
  it('opens the linked business object with every exact target field and calendar return source',async()=>{
    await mount();await click('打开关联业务');
    const {view:_view,id:_id,...targetRest}=originalTarget;
    expect(go).toHaveBeenCalledWith('development/detail','dev-a',{...targetRest,sourcePosition:{view:'calendar',scope:'session-a:workspace-a',date:today(),mode:'week',mineOnly:false}});
  });
  it('retains form input after a rejected save rather than closing or claiming success',async()=>{
    bridge.current.run.mockRejectedValueOnce(new Error('服务器拒绝保存'));await mount();await click('已保存的评审');await fill('日程名称','未保存修改');await click('保存日程');
    expect(document.querySelector('[data-calendar-editor]')).not.toBeNull();expect(document.body.textContent).toContain('服务器拒绝保存');expect((document.querySelector('[data-calendar-editor] input') as HTMLInputElement).value).toBe('未保存修改');expect(bridge.current.state.calendar[0].title).toBe('已保存的评审');
  });
  it('shows an empty day after changing the week, without inventing example events',async()=>{
    await mount();await click('下一周');expect(host.textContent).toContain('当天暂无日程');expect(host.textContent).not.toContain('已保存的评审');await click('今天');expect(host.textContent).toContain('已保存的评审');
  });
  it('offers a real reload after a read error',async()=>{
    bridge.current.state=null;bridge.current.error='本公司读取失败';await mount();expect(host.textContent).toContain('本公司读取失败');await click('重试读取');expect(bridge.current.refresh).toHaveBeenCalledTimes(1);
  });
  it('shows Mist loading skeletons without presenting example events',async()=>{
    bridge.current.state=null;bridge.current.loading=true;await mount();expect(host.querySelectorAll('.mist-skel').length).toBeGreaterThan(0);expect(host.textContent).not.toContain('已保存的评审');
    expect([...host.querySelectorAll('button')].find(button=>button.textContent?.trim()==='新建日程')?.disabled).toBe(true);
  });
  it('recovers the original calendar command without issuing a second save',async()=>{
    await mount();await click('已保存的评审');bridge.current.pending={kind:'command',command:{type:'calendar.save',payload:{id:'event-a',title:'已保存的评审',date:today(),time:'14:00',note:'原始说明'}}};bridge.current.recover.mockResolvedValue({requestId:'original',revision:2,result:{id:'event-a'}});await act(async()=>root!.render(view()));
    await click('核对原操作结果');expect(bridge.current.run).not.toHaveBeenCalled();expect(document.querySelector('[data-calendar-editor]')).toBeNull();
  });
  it.each(['workspace','session'])('clears the editor and its original target after a %s change',async kind=>{
    await mount();await click('已保存的评审');await fill('日程名称','旧空间未保存输入');
    if(kind==='workspace')bridge.current.workspace={id:'workspace-b',revision:0};else bridge.sessionKey='session-b';
    await act(async()=>root!.render(view()));expect(document.querySelector('[data-calendar-editor]')).toBeNull();await click('新建日程');
    expect((document.querySelector('[data-calendar-editor] input') as HTMLInputElement).value).toBe('');
    expect((document.querySelector('[data-calendar-editor] select') as HTMLSelectElement).value).toBe('');
  });
  it('does not let an old save close or unlock a new workspace save',async()=>{
    let finishOld!:(value:any)=>void,finishNew!:(value:any)=>void;
    bridge.current.run.mockImplementationOnce(()=>new Promise(resolve=>{finishOld=resolve;})).mockImplementationOnce(()=>new Promise(resolve=>{finishNew=resolve;}));
    await mount();await click('已保存的评审');await fill('日程名称','旧空间保存');await click('保存日程');
    bridge.current.workspace={id:'workspace-b',revision:0};await act(async()=>root!.render(view()));await click('新建日程');await fill('日程名称','新空间保存');await click('保存日程');
    await act(async()=>finishOld({requestId:'old',revision:1,result:{id:'old'}}));
    expect(document.querySelector('[data-calendar-editor]')).not.toBeNull();expect((document.querySelector('[data-calendar-editor] input') as HTMLInputElement).value).toBe('新空间保存');expect((document.querySelector('[data-calendar-editor] fieldset') as HTMLFieldSetElement).disabled).toBe(true);
    await act(async()=>finishNew({requestId:'new',revision:1,result:{id:'new'}}));expect(document.querySelector('[data-calendar-editor]')).toBeNull();
  });
});
it('clears the saved business association when the user selects no association',async()=>{await mount();await click('已保存的评审');const select=document.querySelector('[data-calendar-editor] select') as HTMLSelectElement;await act(async()=>{select.value='';select.dispatchEvent(new Event('change',{bubbles:true}));});await click('保存日程');expect(bridge.current.run).toHaveBeenCalledWith({type:'calendar.save',payload:{id:'event-a',title:'已保存的评审',date:today(),time:'14:00',note:'原始说明'}},{expectedRevision:0});expect(bridge.current.state.calendar[0]).not.toHaveProperty('target');});

it('requires confirmation before deleting every occurrence of a repeating appointment',async()=>{
  const event=bridge.current.state.calendar[0];event.repeat={every:'week',until:today()};
  await mount();await click('已保存的评审');await click('删除日程');
  const dialog=()=>document.querySelector<HTMLElement>('[role="dialog"]');expect(dialog()?.textContent).toContain('删除整组重复日程');
  expect(bridge.current.run).not.toHaveBeenCalled();await act(async()=>[...dialog()!.querySelectorAll('button')].find(b=>b.textContent==='取消')!.click());
  expect(dialog()).toBeNull();expect(bridge.current.state.calendar).toHaveLength(1);
  await click('删除日程');await act(async()=>[...dialog()!.querySelectorAll('button')].find(b=>b.textContent==='删除')!.click());
  expect(bridge.current.run).toHaveBeenCalledExactlyOnceWith({type:'calendar.delete',payload:{id:'event-a'}},{expectedRevision:0});
});

it('preserves the old editor without submitting when a synchronized peer changed the appointment',async()=>{
  bridge.current.workspace.revision=0;await mount();await click('已保存的评审');await fill('安排说明','我的未保存输入');
  bridge.current.state={...bridge.current.state,calendar:[{...bridge.current.state.calendar[0],time:'16:15',note:'同事刚保存的说明'}]};bridge.current.workspace={id:'workspace-a',revision:1};await act(async()=>root!.render(view()));
  await click('保存日程');expect(bridge.current.run).not.toHaveBeenCalled();expect(host.textContent).toContain('日程已更新，请重新打开后核对');expect(document.querySelector<HTMLTextAreaElement>('[data-calendar-editor] textarea')?.value).toBe('我的未保存输入');expect(bridge.current.state.calendar[0].time).toBe('16:15');
});
it('binds an unchanged calendar source to the checked workspace revision despite other record changes and key order',async()=>{
  bridge.current.workspace.revision=0;await mount();await click('已保存的评审');await fill('安排说明','新的安排');
  const event=bridge.current.state.calendar[0];bridge.current.state={...bridge.current.state,calendar:[Object.fromEntries(Object.entries(event).reverse())]};bridge.current.workspace={id:'workspace-a',revision:9};await act(async()=>root!.render(view()));
  await click('保存日程');expect(bridge.current.run).toHaveBeenCalledWith({type:'calendar.save',payload:{id:'event-a',title:'已保存的评审',date:today(),time:'14:00',note:'新的安排',target:originalTarget}},{expectedRevision:9});
});
it('does not delete a changed series after the confirmation was opened',async()=>{
  bridge.current.workspace.revision=0;await mount();await click('已保存的评审');await click('删除日程');
  bridge.current.state={...bridge.current.state,calendar:[{...bridge.current.state.calendar[0],note:'同事更新的系列'}]};bridge.current.workspace={id:'workspace-a',revision:1};await act(async()=>root!.render(view()));
  const dialog=document.querySelector<HTMLElement>('[role="dialog"]')!;await act(async()=>[...dialog.querySelectorAll('button')].find(b=>b.textContent==='删除')!.click());
  expect(bridge.current.run).not.toHaveBeenCalled();expect(host.textContent).toContain('日程已更新，请重新打开后核对');expect(document.querySelector('[role="dialog"]')).toBeNull();expect(bridge.current.state.calendar).toHaveLength(1);
});
it('retains input after an actual revision rejection and does not submit it against a refreshed peer source',async()=>{
  bridge.current.run.mockRejectedValueOnce(Object.assign(new Error('资料版本已变化'),{status:409,code:'REVISION_CONFLICT'}));
  await mount();await click('已保存的评审');await fill('安排说明','待保留的输入');await click('保存日程');
  expect(bridge.current.run.mock.calls[0][1]).toEqual({expectedRevision:0});expect(document.querySelector<HTMLTextAreaElement>('[data-calendar-editor] textarea')?.value).toBe('待保留的输入');expect(host.textContent).toContain('资料版本已变化');
  bridge.current.state={...bridge.current.state,calendar:[{...bridge.current.state.calendar[0],note:'服务器当前安排'}]};bridge.current.workspace={id:'workspace-a',revision:1};await act(async()=>root!.render(view()));await click('保存日程');expect(bridge.current.run).toHaveBeenCalledTimes(1);expect(host.textContent).toContain('日程已更新，请重新打开后核对');
});
it('cannot recreate an appointment removed while its old editor remains open',async()=>{
  await mount();await click('已保存的评审');bridge.current.state={...bridge.current.state,calendar:[]};bridge.current.workspace={id:'workspace-a',revision:1};await act(async()=>root!.render(view()));await click('保存日程');expect(bridge.current.run).not.toHaveBeenCalled();expect(host.textContent).toContain('日程已更新，请重新打开后核对');
});
it('keeps a confirmed edit failure in the form and dismisses only the matching shared error',async()=>{
  bridge.current.dismissError=vi.fn();bridge.current.run.mockRejectedValueOnce(new Error('此日程不能保存'));
  await mount();await click('已保存的评审');await click('保存日程');
  expect(bridge.current.dismissError).toHaveBeenCalledWith('此日程不能保存');expect((host.textContent?.match(/此日程不能保存/g)||[])).toHaveLength(1);expect(host.textContent).not.toContain('日程操作未完成');
});
it('preserves unknown-result recovery without duplicating a second pending warning in the editor',async()=>{
  bridge.current.dismissError=vi.fn();bridge.current.run.mockImplementationOnce(async()=>{bridge.current.pending={kind:'command',command:{type:'calendar.save'},requestId:'unknown'};await act(async()=>root!.render(view()));throw Object.assign(new Error('回执未收到'),{mistPendingCommand:{workspaceId:'workspace-a',actorId:'owner',requestId:'unknown'}});});
  await mount();await click('已保存的评审');await click('保存日程');
  expect(bridge.current.dismissError).not.toHaveBeenCalled();expect(host.textContent).toContain('原操作结果尚待核对');expect(host.textContent).not.toContain('保存结果待核对');expect(document.querySelector<HTMLFieldSetElement>('[data-calendar-editor] fieldset')?.disabled).toBe(true);
});
it('does not carry a discarded form failure into the calendar after cancel',async()=>{
  bridge.current.run.mockRejectedValueOnce(new Error('该输入不能保存'));await mount();await click('已保存的评审');await click('保存日程');expect(host.textContent).toContain('该输入不能保存');await click('取消');expect(document.querySelector('[data-calendar-editor]')).toBeNull();expect(host.textContent).not.toContain('该输入不能保存');expect(host.textContent).not.toContain('日程操作未完成');
});
it('selects the original saved date after recovering a future appointment without another save',async()=>{
  const event={id:'future',title:'月度排程',date:'2026-12-31',time:'09:30',note:''};bridge.current.state.calendar.push(event);bridge.current.pending={kind:'command',command:{type:'calendar.save',payload:{title:event.title,date:event.date,time:event.time,note:''}}};bridge.current.recover.mockResolvedValue({requestId:'created',revision:1,result:{id:event.id}});
  await mount('2026-11-18');await click('核对原操作结果');expect(host.querySelector('.mist-week [aria-pressed="true"] b')?.textContent).toBe('31');expect(host.textContent).toContain('月度排程');expect(bridge.current.run).not.toHaveBeenCalled();
});
function personalFixture(){bridge.current.state.members=[{userId:'owner',name:'陆衡'},{userId:'participant',name:'顾言'},{userId:'other',name:'陈晓'}];Object.assign(bridge.current.state.calendar[0],{ownerId:'owner',owner:'陆衡',participants:[{id:'participant',name:'顾言'}]});}
it('lets participants edit content while disabling owner-only publication, recipients and deletion',async()=>{
  personalFixture();bridge.userId='participant';await mount();await click('已保存的评审');const form=document.querySelector<HTMLElement>('[data-calendar-editor]')!;
  expect((getByRole(form,'checkbox',{name:'仅本人与参与人可见'}) as HTMLInputElement).disabled).toBe(true);expect((getByRole(form,'button',{name:'删除日程'}) as HTMLButtonElement).disabled).toBe(true);
  const group=getByRole(form,'group',{name:'参与人'});expect([...group.querySelectorAll('input')].every(input=>input.disabled)).toBe(true);expect((getByRole(form,'textbox',{name:'安排说明'}) as HTMLTextAreaElement).disabled).toBe(false);await fill('安排说明','参与人补充资料');expect(bridge.current.run).not.toHaveBeenCalled();
});
it('keeps personal-owner controls enabled and prevents privatizing an existing shared appointment',async()=>{
  personalFixture();await mount();await click('已保存的评审');let form=document.querySelector<HTMLElement>('[data-calendar-editor]')!;expect((getByRole(form,'checkbox',{name:'仅本人与参与人可见'}) as HTMLInputElement).disabled).toBe(false);expect((getByRole(form,'button',{name:'删除日程'}) as HTMLButtonElement).disabled).toBe(false);await click('取消');delete bridge.current.state.calendar[0].ownerId;delete bridge.current.state.calendar[0].owner;await act(async()=>root!.render(view()));await click('已保存的评审');form=document.querySelector<HTMLElement>('[data-calendar-editor]')!;expect((getByRole(form,'checkbox',{name:'仅本人与参与人可见'}) as HTMLInputElement).disabled).toBe(true);expect((getByRole(form,'button',{name:'删除日程'}) as HTMLButtonElement).disabled).toBe(false);await click('取消');await click('新建日程');form=document.querySelector<HTMLElement>('[data-calendar-editor]')!;expect((getByRole(form,'checkbox',{name:'仅本人与参与人可见'}) as HTMLInputElement).disabled).toBe(false);
});
it('does not move a new company calendar when an old company recovery finishes late',async()=>{
  let finish!:(result:any)=>void;bridge.current.pending={kind:'command',command:{type:'calendar.save',payload:{title:'旧公司月度安排',date:'2026-12-31',time:'09:30',note:''}}};bridge.current.recover.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
  await mount('2026-11-18');await click('核对原操作结果');bridge.current.workspace={id:'workspace-b',revision:0};bridge.current.state={...bridge.current.state,calendar:[]};bridge.current.pending=null;await act(async()=>root!.render(view('2027-02-15')));await act(async()=>finish({requestId:'old',revision:1,result:{id:'old'}}));expect(host.querySelector('.mist-week [aria-pressed="true"] b')?.textContent).toBe('15');expect(bridge.current.run).not.toHaveBeenCalled();
});
it('marks today and aligns day numbers with mist-num in month view',async()=>{
  await mount();await click('月');
  const todayBtn=host.querySelector<HTMLButtonElement>('.mist-week button[data-today="true"]');
  expect(todayBtn).not.toBeNull();
  expect(todayBtn!.getAttribute('aria-current')).toBe('date');
  expect(todayBtn!.querySelector('b')?.classList.contains('mist-num')).toBe(true);
  expect(todayBtn!.querySelector('b')?.textContent).toBe(String(Number(today().slice(8))));
});

it('W29: prevents double-submit with sync ref lock and guards dirty calendar editor with useUnsavedGuard', async () => {
  let attemptNav: ((fn: () => void) => void) | undefined;
  function GuardedView() {
    const controller = usePageNavigationController();
    attemptNav = controller.attempt;
    return (
      <PageNavigationGuardContext.Provider value={controller.register}>
        {view()}
      </PageNavigationGuardContext.Provider>
    );
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<GuardedView />));

  // 1. 干净态取消直接关闭，零误弹
  await click('新建日程');
  expect(document.querySelector('[data-calendar-editor]')).not.toBeNull();
  await click('取消');
  expect(document.querySelector('[data-calendar-editor]')).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // 2. 改后还原回空值同样零误弹
  await click('新建日程');
  await fill('日程名称', '临时草稿');
  await fill('日程名称', '');
  await click('取消');
  expect(document.querySelector('[data-calendar-editor]')).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

  // 3. 脏态拦截取消、站内导航、beforeunload；失败 restore 后仍拦截
  await click('新建日程');
  await fill('日程名称', '供应商核价会议');
  const unloadEvt = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unloadEvt);
  expect(unloadEvt.defaultPrevented).toBe(true);

  const navDone = vi.fn();
  await act(async () => attemptNav?.(navDone));
  expect(navDone).not.toHaveBeenCalled();
  await act(async () => getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '继续编辑' }).click());

  bridge.current.run.mockRejectedValueOnce(new Error('暂时无法保存日程'));
  await click('保存日程');
  expect(document.body.textContent).toContain('暂时无法保存日程');
  await click('取消');
  await act(async () => getByRole(getByRole(document.body, 'dialog', { name: '离开此页面？' }), 'button', { name: '继续编辑' }).click());
  expect(document.querySelector('[data-calendar-editor]')).not.toBeNull();

  // 4. 同 tick 双击保存仅触发一次 run（sync ref 防重锁），成功后自动 release 关闭
  let finishSave!: (res: any) => void;
  bridge.current.run.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
  const formEl = document.querySelector<HTMLFormElement>('[data-calendar-editor] form')!;
  await act(async () => {
    formEl.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    formEl.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(bridge.current.run).toHaveBeenCalledTimes(2); // 1 failed + 1 in-flight (not 2 in-flight!)
  await act(async () => {
    finishSave({ requestId: 'req-ok', revision: 1, result: { id: 'cal-new' } });
    await new Promise(r => setTimeout(r, 0));
  });
  expect(document.querySelector('[data-calendar-editor]')).toBeNull();
  expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
});

it('W72-Fix-C: exposes MonthGrid grid semantics, strips raw Error prefix in retry/resolve, and disables delete cancel while busy', async () => {
  await mount();
  await click('月');
  const grid = getByRole(host, 'grid', { name: '月视图' });
  expect(grid.querySelectorAll('[role="row"]').length).toBeGreaterThanOrEqual(4);
  expect(grid.querySelectorAll('[role="gridcell"]').length).toBeGreaterThanOrEqual(28);

  // retry strips Error: prefix and falls back on non-Error throws
  bridge.current.refresh.mockRejectedValueOnce(new Error('刷新连接失败'));
  await click('刷新');
  expect(host.textContent).toContain('刷新连接失败');
  expect(host.textContent).not.toContain('Error: 刷新连接失败');

  bridge.current.refresh.mockRejectedValueOnce('unknown-failure');
  await click('刷新');
  expect(host.textContent).toContain('操作失败');

  // delete dialog cancel button disabled while busy
  let finishRecover!: (result: any) => void;
  await click('已保存的评审');
  await click('删除日程');
  bridge.current.pending = { kind: 'command', command: { type: 'calendar.save', payload: { title: 'x', date: today(), time: '09:00', note: '' } } };
  bridge.current.recover.mockImplementationOnce(() => new Promise(resolve => { finishRecover = resolve; }));
  await act(async () => root!.render(view()));
  const recoverBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === '核对原操作结果')!;
  await act(async () => { recoverBtn.click(); });
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const cancelBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '取消')!;
  expect(cancelBtn.disabled).toBe(true);
  await act(async () => { finishRecover(null); await new Promise(r => setTimeout(r, 0)); });
  expect(cancelBtn.disabled).toBe(false);
});

it('W95 S8/NICE: keeps month view, mine-only and browsed date across background businessClock refreshes, and renders targetless derived events as plain text', async () => {
  bridge.current.state.settings.businessClock = { mode: 'fixed', at: '2026-10-14T04:00:00.000Z', timezone: 'Asia/Shanghai' };
  bridge.current.state.calendar.push({ id: 'derived:plain-1', title: '无跳转派生事项', date: today(), time: '16:00', note: '' });
  await mount();
  const plainItem = [...host.querySelectorAll('.mist-agenda-item, li, div')].find(el => el.textContent?.includes('无跳转派生事项') && el.querySelector('span'));
  expect(plainItem).toBeTruthy();
  expect([...host.querySelectorAll('button')].some(b => b.textContent?.includes('无跳转派生事项'))).toBe(false);

  await click('月');
  const monthBeforeNext = host.querySelector('.mist-h2')?.textContent;
  await click('下个月');
  const mineOnly = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => { mineOnly.click(); });
  expect(mineOnly.checked).toBe(true);
  const browsedTitleBefore = host.querySelector('.mist-h2')?.textContent;
  const browsedDaysBefore = host.querySelectorAll('.mist-week button').length;
  expect(browsedTitleBefore).not.toBe(monthBeforeNext);
  const browsedDayBefore = host.querySelector('.mist-week [aria-pressed="true"] b')?.textContent;

  // Background clock tick must NOT reset mode / mineOnly / browsed date
  bridge.current.state = {
    ...bridge.current.state,
    settings: {
      ...bridge.current.state.settings,
      businessClock: { mode: 'fixed', at: '2026-10-15T04:00:00.000Z', timezone: 'Asia/Shanghai' },
    },
  };
  await act(async () => root!.render(view()));
  expect(host.querySelector('.mist-h2')?.textContent).toBe(browsedTitleBefore);
  expect(host.querySelectorAll('.mist-week button')).toHaveLength(browsedDaysBefore);
  expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
  expect(host.querySelector('.mist-week [aria-pressed="true"] b')?.textContent).toBe(browsedDayBefore);
});

it('W105: echoes real business order/customer targets when editing, falls back to original label for historical/missing targets, and persists mineOnly per scope across sidebar navigation', async () => {
  const st = bridge.current.state;
  st.customers.push({ id: 'cust-1', code: 'C-01', name: '云雀纺织', country: 'CN', city: '上海', industry: '面料', owner: '陆衡', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '', creditLimit: 0, since: '2026-01-01' });
  st.orders.push({ id: 'ord-1', code: 'SO-2612-001', customerId: 'cust-1', customer: '云雀纺织', type: 'garment', season: 'AW26', currency: 'USD', amount: 1000, due: today(), createdAt: new Date().toISOString(), state: '生产中', ownerId: 'owner', owner: '陆衡', progress: 0 });
  st.devs.push({ id: 'dev-a', code: 'DEV-009', name: '羊绒大衣', customerId: 'cust-1', customer: '云雀纺织', stage: '开发', currentVersionId: 'current-version' } as any);
  st.calendar.push(
    { id: 'event-order', title: '订单跟进', date: today(), time: '10:00', note: '', target: { view: 'orders/detail', id: 'ord-1' } },
    { id: 'event-customer', title: '客户回访', date: today(), time: '11:00', note: '', target: { view: 'crm', id: 'cust-1' } },
    { id: 'event-deleted', title: '旧目标日程', date: today(), time: '12:00', note: '', target: { view: 'orders/detail', id: 'ord-removed' } },
  );

  await mount();
  // 1. 已有订单日程回显真实单号与客户名
  await click('订单跟进');
  let select = document.querySelector<HTMLSelectElement>('[data-calendar-editor] select')!;
  expect(select.value).toBe('order:ord-1');
  expect(select.selectedOptions[0]?.textContent).toBe('SO-2612-001 · 云雀纺织');
  await click('取消');

  // 2. 已有客户日程回显真实客户名（兼容历史 target 缺 customerId）
  await click('客户回访');
  select = document.querySelector<HTMLSelectElement>('[data-calendar-editor] select')!;
  expect(select.value).toBe('customer:cust-1');
  expect(select.selectedOptions[0]?.textContent).toBe('客户 · 云雀纺织');
  await click('取消');

  // 3. 历史开发案版本不同时兜底 original，展示可读标签且保存保留精确 versionId
  await click('已保存的评审');
  select = document.querySelector<HTMLSelectElement>('[data-calendar-editor] select')!;
  expect(select.value).toBe('original');
  expect(select.selectedOptions[0]?.textContent).toContain('DEV-009 · 羊绒大衣');
  await click('保存日程');
  expect(bridge.current.run).toHaveBeenCalledWith(
    { type: 'calendar.save', payload: { id: 'event-a', title: '已保存的评审', date: today(), time: '14:00', note: '原始说明', target: originalTarget } },
    { expectedRevision: 0 },
  );

  // 4. 已删除历史关联目标兜底 original 并带目标 ID 摘要
  await click('旧目标日程');
  select = document.querySelector<HTMLSelectElement>('[data-calendar-editor] select')!;
  expect(select.value).toBe('original');
  expect(select.selectedOptions[0]?.textContent).toContain('ord-removed');
  await click('取消');

  // 5. 侧栏往返（无 sourcePosition）按 sessionKey:userId:workspaceId 保留 mineOnly，跨 session/user/workspace 隔离
  const checkbox = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  expect(checkbox.checked).toBe(false);
  await act(async () => { checkbox.click(); });
  expect(sessionStorage.getItem('bambook.mist.calendar.mineOnly.session-a:owner:workspace-a')).toBe('1');

  await act(async () => root!.unmount());
  host.remove();
  await mount();
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(true);

  // sourcePosition 优先于 sessionStorage 偏好
  await act(async () => root!.render(view(today(), { view: 'calendar', scope: 'session-a:workspace-a', date: today(), mode: 'week', mineOnly: false })));
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);

  // 切账号 / 同 sessionKey 不同 user.id / 切工作区天然隔离
  bridge.sessionKey = 'session-b';
  await act(async () => root!.render(view()));
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);

  bridge.sessionKey = 'session-a';
  bridge.userId = 'other-user';
  await act(async () => root!.render(view()));
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);

  bridge.userId = 'owner';
  bridge.current.workspace = { id: 'workspace-b', revision: 0 };
  await act(async () => root!.render(view()));
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);

  // 回到原 scope 仍保留
  bridge.current.workspace = { id: 'workspace-a', revision: 0 };
  await act(async () => root!.render(view()));
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(true);

  // sessionStorage getItem / setItem 抛错时安全降级
  const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('quota'); });
  const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  try {
    await act(async () => root!.unmount());
    host.remove();
    await mount();
    const fallbackCb = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    expect(fallbackCb.checked).toBe(false);
    await act(async () => { fallbackCb.click(); });
    expect(fallbackCb.checked).toBe(true);
  } finally {
    getSpy.mockRestore();
    setSpy.mockRestore();
  }
});

it('W105-R2: rejects incomplete storage identity, clears mineOnly prefs on session-cleared, ignores foreign empty-sessionKey sourcePosition, and preserves extra target fields', async () => {
  // 1. 空 sessionKey / 空 user.id / 空 workspace.id 不读写 sessionStorage，且空 sessionKey 忽略 sourcePosition
  for (const missing of ['sessionKey', 'userId', 'workspaceId'] as const) {
    sessionStorage.clear();
    bridge.sessionKey = missing === 'sessionKey' ? '' : 'session-a';
    bridge.userId = missing === 'userId' ? '' : 'owner';
    bridge.current.workspace = { id: missing === 'workspaceId' ? '' : 'workspace-a', revision: 0 };
    const getSpy = vi.spyOn(Storage.prototype, 'getItem');
    const setSpy = vi.spyOn(Storage.prototype, 'setItem');
    try {
      await mount();
      if (missing === 'sessionKey') {
        await act(async () => root!.render(view('2026-09-01', { view: 'calendar', scope: ':workspace-a', date: '2026-10-31', mode: 'month', mineOnly: true })));
        expect(host.querySelectorAll('.mist-week button')).toHaveLength(7);
        expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
      }
      const cb = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
      await act(async () => { cb.click(); });
      expect(getSpy.mock.calls.filter(([k]) => String(k).startsWith('bambook.mist.calendar.mineOnly.'))).toEqual([]);
      expect(setSpy.mock.calls.filter(([k]) => String(k).startsWith('bambook.mist.calendar.mineOnly.'))).toEqual([]);
      expect(sessionStorage.length).toBe(0);
    } finally {
      getSpy.mockRestore();
      setSpy.mockRestore();
      await act(async () => root!.unmount());
      host.remove();
    }
  }

  // 2. bambook:mist:session-cleared 清理所有前缀键但保留其他键
  bridge.sessionKey = 'session-a';
  bridge.userId = 'owner';
  bridge.current.workspace = { id: 'workspace-a', revision: 0 };
  sessionStorage.setItem('bambook.mist.calendar.mineOnly.session-a:owner:workspace-a', '1');
  sessionStorage.setItem('bambook.mist.calendar.mineOnly.session-b:other:workspace-b', '1');
  sessionStorage.setItem('unrelated.key', 'keep');
  await mount();
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(true);
  await act(async () => { window.dispatchEvent(new Event('bambook:mist:session-cleared')); });
  expect(sessionStorage.getItem('bambook.mist.calendar.mineOnly.session-a:owner:workspace-a')).toBeNull();
  expect(sessionStorage.getItem('bambook.mist.calendar.mineOnly.session-b:other:workspace-b')).toBeNull();
  expect(sessionStorage.getItem('unrelated.key')).toBe('keep');
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
  await act(async () => root!.unmount());
  host.remove();

  // 2b. 卸载 CalendarPage 后派发 bambook:mist:session-cleared，模块级监听仍清理旧键并保留无关键
  sessionStorage.setItem('bambook.mist.calendar.mineOnly.session-c:owner:workspace-c', '1');
  sessionStorage.setItem('bambook.mist.calendar.mineOnly.session-d:other:workspace-d', '1');
  sessionStorage.setItem('unrelated.after-unmount', 'keep');
  window.dispatchEvent(new Event('bambook:mist:session-cleared'));
  expect(sessionStorage.getItem('bambook.mist.calendar.mineOnly.session-c:owner:workspace-c')).toBeNull();
  expect(sessionStorage.getItem('bambook.mist.calendar.mineOnly.session-d:other:workspace-d')).toBeNull();
  expect(sessionStorage.getItem('unrelated.after-unmount')).toBe('keep');

  // 3. orders/detail 带 section / orderLineId / productionId 时拒绝匹配 order:ord-1 并兜底 original
  const st = bridge.current.state;
  st.customers.push({ id: 'cust-1', code: 'C-01', name: '云雀纺织', country: 'CN', city: '上海', industry: '面料', owner: '陆衡', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '', creditLimit: 0, since: '2026-01-01' });
  st.orders.push({ id: 'ord-1', code: 'SO-2612-001', customerId: 'cust-1', customer: '云雀纺织', type: 'garment', season: 'AW26', currency: 'USD', amount: 1000, due: today(), createdAt: new Date().toISOString(), state: '生产中', ownerId: 'owner', owner: '陆衡', progress: 0 });
  const extraTargets = [
    { id: 'ev-sec', title: '带分区订单', target: { view: 'orders/detail', id: 'ord-1', section: 'files' } },
    { id: 'ev-line', title: '带行项订单', target: { view: 'orders/detail', id: 'ord-1', orderLineId: 'line-9' } },
    { id: 'ev-prod', title: '带生产单订单', target: { view: 'orders/detail', id: 'ord-1', productionId: 'prod-3' } },
  ];
  for (const item of extraTargets) {
    st.calendar.push({ id: item.id, title: item.title, date: today(), time: '15:00', note: '', target: item.target });
  }
  await mount();
  for (const item of extraTargets) {
    await click(item.title);
    const select = document.querySelector<HTMLSelectElement>('[data-calendar-editor] select')!;
    expect(select.value).toBe('original');
    expect(select.selectedOptions[0]?.textContent).toContain('SO-2612-001 · 云雀纺织');
    await click('保存日程');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'calendar.save', payload: { id: item.id, title: item.title, date: today(), time: '15:00', note: '', target: item.target } },
      expect.objectContaining({ expectedRevision: 0 }),
    );
  }
});

it('W122: warns when a repeating event exceeds the safety expansion ceiling inside the visible range', async () => {
  bridge.current.state.calendar = [
    { id: 'long-weekly', title: '长期周会', date: '2026-01-01', time: '09:00', note: '', repeat: { every: 'week', until: '2099-12-31' } },
  ];
  await mount('2066-01-01');
  expect(host.textContent).toContain('部分重复日程超出单次展开上限');
});

it('W122-R2: hides truncation banner when the truncated repeating event is private to someone else or filtered out by mineOnly', async () => {
  bridge.current.state.calendar = [
    { id: 'other-private', ownerId: 'other-user', title: '他人长期周会', date: '2026-01-01', time: '09:00', note: '', repeat: { every: 'week', until: '2099-12-31' } },
  ];
  await mount('2066-01-01');
  expect(host.textContent).not.toContain('部分重复日程超出单次展开上限');

  bridge.current.state.calendar = [
    { id: 'shared-long', title: '共享长期周会', date: '2026-01-01', time: '09:00', note: '', repeat: { every: 'week', until: '2099-12-31' } },
  ];
  await act(async () => root!.render(view('2066-01-01')));
  expect(host.textContent).toContain('部分重复日程超出单次展开上限');

  // Toggle "只看我的" -> shared event without ownerId/participant is hidden, banner must disappear
  const mineOnlyCheckbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => mineOnlyCheckbox.click());
  expect(host.textContent).not.toContain('部分重复日程超出单次展开上限');
});

it('W163: closes inline editor on Escape only when no overlay is open, restores focus to trigger or create button, and renders whole-sentence count', async () => {
  await mount();
  expect(host.textContent).toContain('1 项安排');

  // Open from create button, Escape closes and returns focus to create button
  const createBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '新建日程')!;
  await act(async () => createBtn.click());
  expect(document.querySelector('[data-calendar-editor]')).not.toBeNull();

  // When a floating overlay is present, Escape does NOT close the inline editor
  const popup = document.createElement('div');
  popup.className = 'mist-select-menu';
  document.body.append(popup);
  try {
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(document.querySelector('[data-calendar-editor]')).not.toBeNull();
  } finally {
    popup.remove();
  }

  // A static [role="listbox"] (e.g. inline non-floating list) or hidden dialog must NOT block Escape
  const staticListbox = document.createElement('div');
  staticListbox.setAttribute('role', 'listbox');
  staticListbox.style.position = 'static';
  document.body.append(staticListbox);
  const hiddenDialog = document.createElement('div');
  hiddenDialog.setAttribute('role', 'dialog');
  hiddenDialog.style.display = 'none';
  document.body.append(hiddenDialog);
  try {
    // Without visible overlay, Escape closes editor and returns focus to trigger
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(document.querySelector('[data-calendar-editor]')).toBeNull();
    expect(document.activeElement).toBe(createBtn);
  } finally {
    staticListbox.remove();
    hiddenDialog.remove();
  }

  // Open from event title link, dirty edit then Escape triggers unsaved confirmation dialog instead of closing immediately
  const eventLink = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '已保存的评审')!;
  await act(async () => eventLink.click());
  await fill('日程名称', '未保存标题');
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.querySelector('[data-calendar-editor]')).not.toBeNull();

  // Escape while dialog is open must not close editor directly
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(document.querySelector('[data-calendar-editor]')).not.toBeNull();

  // Dismiss unsaved dialog then cancel -> focus returns to event link
  const keepBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.includes('继续编辑'));
  if (keepBtn) await act(async () => keepBtn.click());
  const discardBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.includes('放弃'));
  if (discardBtn) await act(async () => discardBtn.click());
  if (document.querySelector('[data-calendar-editor]')) {
    await click('取消');
    const confirmDiscard = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent?.includes('放弃'));
    if (confirmDiscard) await act(async () => confirmDiscard.click());
  }
  expect(document.querySelector('[data-calendar-editor]')).toBeNull();
  expect(document.activeElement).toBe(eventLink);

  // Deleting an event unmounts its trigger; focus falls back to create button safely
  const eventLink2 = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '已保存的评审')!;
  await act(async () => eventLink2.click());
  await click('删除日程');
  const deleteDialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  await act(async () => [...deleteDialog.querySelectorAll('button')].find(b => b.textContent === '删除')!.click());
  expect(document.querySelector('[data-calendar-editor]')).toBeNull();
  expect(host.textContent).toContain('0 项安排');
  expect(document.activeElement).toBe(createBtn);
});
