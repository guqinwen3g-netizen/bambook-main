// @vitest-environment jsdom
import React,{act} from 'react';import {createRoot,type Root} from 'react-dom/client';import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getByRole} from '@testing-library/dom';
import {MistRoot} from '../../../../../components/mist';
const api=vi.hoisted(()=>({request:vi.fn(),workspace:undefined as any}));
vi.mock('../../runtime/workspace', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../runtime/workspace')>();
  return {
    ...orig,
    mistApiRequest: api.request,
    useOptionalMistWorkspace: () => (api.workspace !== undefined ? api.workspace : orig.useOptionalMistWorkspace()),
  };
});
import {XiaozhuNav,XiaozhuProposalList,conversationDateBucket,useAutomationRules} from './XiaozhuNav';
import {conversationsOf} from '../../runtime/xiaozhuCowork';
let host:HTMLDivElement,root:Root;
const task=(o:any)=>({id:o.id,name:o.text,instructions:o.text,state:'succeeded',createdAt:o.at,updatedAt:o.at,result:'好',...o});
const props=(o:any={})=>({conversations:[],activeId:'',onSelect:vi.fn(),onNew:vi.fn(),confirmCount:0,runningCount:0,ruleCount:0,draftCount:0,onOpenConfirm:vi.fn(),onOpenTasks:vi.fn(),onOpenRules:vi.fn(),onOpenDrafts:vi.fn(),now:new Date('2026-11-09T12:00:00'),...o});
const paint=(node:React.ReactNode)=>act(async()=>root.render(<MistRoot>{node}</MistRoot>));
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;api.request.mockReset();api.workspace=undefined;host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();vi.useRealTimers();});
it('groups requests by conversation, newest first, and keeps old unnumbered requests together when close in time',()=>{
  const list=conversationsOf([task({id:'a',text:'交期',at:'2026-11-09T09:00:00Z',conversationId:'conv_aaaaaaaa'}),task({id:'b',text:'继续',at:'2026-11-09T09:05:00Z',conversationId:'conv_aaaaaaaa'}),task({id:'c',text:'邮件',at:'2026-11-09T10:00:00Z',conversationId:'conv_bbbbbbbb'}),task({id:'d',text:'旧一',at:'2026-11-01T09:00:00Z'}),task({id:'e',text:'旧二',at:'2026-11-01T09:10:00Z'}),task({id:'f',text:'旧三',at:'2026-11-01T12:00:00Z'})] as any);
  expect(list.map(c=>[c.title,c.tasks.length])).toEqual([['邮件',1],['交期',2],['旧三',1],['旧一',2]]);
  expect(list.find(c=>c.title==='旧一')?.legacy).toBe(true);
});
it('lists conversations under day headings, marks the open one and switches',async()=>{
  const p=props({activeId:'x',conversations:[{id:'x',title:'今天的问题',lastAt:'2026-11-09T10:00:00',tasks:[],active:true},{id:'y',title:'昨天的问题',lastAt:'2026-11-08T10:00:00',tasks:[],active:false}]});
  await paint(<XiaozhuNav {...p}/>);
  expect(host.textContent).toContain('今天');expect(host.textContent).toContain('昨天');
  expect(getByRole(host,'button',{name:/今天的问题/}).getAttribute('aria-current')).toBe('true');
  await act(async()=>getByRole(host,'button',{name:'昨天的问题'}).click());expect(p.onSelect).toHaveBeenCalledWith('y');
  await act(async()=>getByRole(host,'button',{name:'新对话'}).click());expect(p.onNew).toHaveBeenCalled();
});
it('shows counts on the entries and opens each one',async()=>{
  const p=props({confirmCount:2,draftCount:1});await paint(<XiaozhuNav {...p}/>);
  await act(async()=>getByRole(host,'button',{name:/待我确认/}).click());expect(p.onOpenConfirm).toHaveBeenCalled();
  expect(getByRole(host,'button',{name:/待我确认/}).textContent).toContain('2');
  for(const [name,fn] of [['任务','onOpenTasks'],['自动规则','onOpenRules'],['草稿','onOpenDrafts']] as const){await act(async()=>getByRole(host,'button',{name:new RegExp(name)}).click());expect(p[fn]).toHaveBeenCalled();}
});
it('lists pending confirmations with their risk',async()=>{
  const open=vi.fn();await paint(<XiaozhuProposalList proposals={[{id:'p1',state:'pending',command:{type:'finance.payment.save',payload:{}},summary:['登记付款 100 USD']}] as any} onOpen={open}/>);
  expect(host.textContent).toContain('高风险');await act(async()=>(host.querySelector('.mist-xz-item') as HTMLButtonElement).click());expect(open).toHaveBeenCalledWith('p1');
});

it('W98: renders XiaozhuNav and XiaozhuProposalList safely via useOptionalMistWorkspace without a provider', async () => {
  const open = vi.fn();
  await paint(
    <>
      <XiaozhuNav {...props({ confirmCount: 1 })} />
      <XiaozhuProposalList proposals={[{ id: 'p-opt', state: 'pending', command: { type: 'task.complete', payload: { id: 't1' } }, summary: ['完成任务'] }] as any} onOpen={open} />
    </>,
  );
  expect(host.textContent).toContain('完成任务');
  expect(host.textContent).not.toContain('批量确认');
});

it('drops stale responses, avoids overlapping polls, and ignores late writes after disable or unmount in useAutomationRules',async()=>{
  vi.useFakeTimers();
  const deferred:Array<(value:any)=>void>=[];
  api.request.mockImplementation(()=>new Promise(resolve=>{deferred.push(resolve);}));
  let latestRules:any[]=[];
  function Harness({workspaceId,enabled,reloadKey}:{workspaceId?:string;enabled:boolean;reloadKey:number}){
    const {rules}=useAutomationRules(workspaceId,enabled,reloadKey);
    latestRules=rules;
    return <span data-count={rules.length}>{rules.map(r=>r.name).join(',')}</span>;
  }

  // 1. Slow poll must not overlap when 15s interval ticks while request #1 is still in flight
  await paint(<Harness workspaceId="ws-1" enabled={true} reloadKey={1}/>);
  expect(api.request).toHaveBeenCalledTimes(1);
  await act(async()=>{vi.advanceTimersByTime(30_000);});
  expect(api.request).toHaveBeenCalledTimes(1);

  // 2. Out-of-order response: reloadKey triggers request #2; #2 resolves before #1, then #1 arrives late and is dropped
  await paint(<Harness workspaceId="ws-1" enabled={true} reloadKey={2}/>);
  expect(api.request).toHaveBeenCalledTimes(2);
  await act(async()=>{
    deferred[1]({items:[{id:'r-new',name:'新规则',trigger:'daily',time:'09:00',instructions:'',enabled:true,version:1,runs:[]}]});
    await Promise.resolve();
  });
  expect(latestRules.map(r=>r.name)).toEqual(['新规则']);
  await act(async()=>{
    deferred[0]({items:[{id:'r-old',name:'旧规则',trigger:'daily',time:'08:00',instructions:'',enabled:true,version:1,runs:[]}]});
    await Promise.resolve();
  });
  expect(latestRules.map(r=>r.name)).toEqual(['新规则']);

  // 3. Disabling enabled drops late in-flight response
  await paint(<Harness workspaceId="ws-1" enabled={true} reloadKey={3}/>);
  expect(deferred).toHaveLength(3);
  await paint(<Harness workspaceId="ws-1" enabled={false} reloadKey={3}/>);
  expect(latestRules).toEqual([]);
  await act(async()=>{
    deferred[2]({items:[{id:'r-late',name:'关闭后迟到规则',trigger:'daily',time:'10:00',instructions:'',enabled:true,version:1,runs:[]}]});
    await Promise.resolve();
  });
  expect(latestRules).toEqual([]);

  // 4. Unmounting drops late in-flight response cleanly
  await paint(<Harness workspaceId="ws-1" enabled={true} reloadKey={4}/>);
  expect(deferred).toHaveLength(4);
  act(()=>root.unmount());
  await act(async()=>{
    deferred[3]({items:[{id:'r-unmount',name:'卸载后迟到规则',trigger:'daily',time:'11:00',instructions:'',enabled:true,version:1,runs:[]}]});
    await Promise.resolve();
  });
  expect(latestRules).toEqual([]);
});

it('guards IME Enter in TitleEditor (keyCode 229 and 120ms post-compositionend)', async () => {
  vi.useFakeTimers();
  const { TitleEditor } = await import('./XiaozhuNav');
  const onDone = vi.fn();
  try {
    await paint(<TitleEditor initial="旧标题" onDone={onDone} />);
    const input = host.querySelector('input[aria-label="对话标题"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, '新标题');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true })));
    await act(async () => input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
    await act(async () => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(onDone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(onDone).toHaveBeenCalledWith('新标题');
  } finally {
    vi.useRealTimers();
  }
});

it('Track C P0-3 & P1-1: displays proposal source labels, uses receiptOnly recovery, and dispatches bambook:agent-task-update on batch completion & partial failure', async () => {
  const draft1: any = {
    id: 'p-batch-1', ownerId: 'u-1', state: 'pending', taskId: 'task-1',
    command: { type: 'development.saveDraft', payload: { values: { name: '开发草稿A' }, fileIds: [] } },
    summary: ['保存开发草稿A'],
  };
  const draft2: any = {
    id: 'p-batch-2', ownerId: 'u-1', state: 'pending', taskId: 'task-auto',
    command: { type: 'development.saveDraft', payload: { values: { name: '开发草稿B' }, fileIds: [] } },
    summary: ['保存开发草稿B'],
  };
  const uncertainErr = Object.assign(new Error('回执待核对'), { mistPendingCommand: { requestId: 'req-recover-2' } });
  const recover = vi.fn(async () => ({ requestId: 'req-recover-2', revision: 4 }));
  const run = vi.fn(async (cmd: any) => {
    if (cmd.payload.id === 'p-batch-2') throw uncertainErr;
    return { revision: 3 };
  });
  api.workspace = {
    workspace: { id: 'ws-1', revision: 2 },
    state: { agentProposals: [draft1, draft2] },
    saving: false,
    pending: { requestId: 'req-recover-2', kind: 'command', command: { type: 'agent.proposal.confirm', payload: { id: 'p-batch-2' } } },
    run,
    recover,
  };
  const onBatchDone = vi.fn();
  const updateEvents: Event[] = [];
  const onUpdate = (e: Event) => updateEvents.push(e);
  window.addEventListener('bambook:agent-task-update', onUpdate);
  try {
    await paint(
      <XiaozhuProposalList
        proposals={[draft1, draft2]}
        userId="u-1"
        tasks={[
          { id: 'task-1', name: '汇总报价草稿' },
          { id: 'task-auto', name: '自动巡检', automationId: 'rule-1' },
        ]}
        automationRules={[{ id: 'rule-1', name: '每日新品巡检' }]}
        onOpen={vi.fn()}
        onBatchDone={onBatchDone}
      />,
    );
    const sources = [...host.querySelectorAll('[data-proposal-source]')].map(el => el.textContent);
    expect(sources).toEqual(['来自任务 · 汇总报价草稿', '自动规则 · 每日新品巡检']);

    // Select all drafts and open batch dialog
    const selectAll = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => { selectAll.click(); });
    // Clear pending before clicking batch button (batch button is disabled while workspace.pending is truthy)
    api.workspace = { ...api.workspace, pending: null };
    await paint(
      <XiaozhuProposalList
        proposals={[draft1, draft2]}
        userId="u-1"
        tasks={[
          { id: 'task-1', name: '汇总报价草稿' },
          { id: 'task-auto', name: '自动巡检', automationId: 'rule-1' },
        ]}
        automationRules={[{ id: 'rule-1', name: '每日新品巡检' }]}
        onOpen={vi.fn()}
        onBatchDone={onBatchDone}
      />,
    );
    const openBatchBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('批量确认所选草稿'))!;
    await act(async () => { openBatchBtn.click(); });

    // Confirm batch: draft1 succeeds, draft2 throws uncertain -> dispatches onPartialFailure update event
    api.workspace = {
      ...api.workspace,
      pending: { requestId: 'req-recover-2', kind: 'command', command: { type: 'agent.proposal.confirm', payload: { id: 'p-batch-2' } } },
    };
    const confirmBatchBtn = document.body.querySelector<HTMLButtonElement>('[data-ai-guide="agent-proposal.batch-confirm"]')!;
    await act(async () => { confirmBatchBtn.click(); });
    expect(updateEvents.length).toBeGreaterThanOrEqual(1);

    // Re-render so onRecoverOriginal sees pending command, then click "核对原请求"
    await paint(
      <XiaozhuProposalList
        proposals={[draft1, draft2]}
        userId="u-1"
        tasks={[
          { id: 'task-1', name: '汇总报价草稿' },
          { id: 'task-auto', name: '自动巡检', automationId: 'rule-1' },
        ]}
        automationRules={[{ id: 'rule-1', name: '每日新品巡检' }]}
        onOpen={vi.fn()}
        onBatchDone={onBatchDone}
      />,
    );
    const recoverBtn = [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes('核对原请求'))!;
    expect(recoverBtn).toBeTruthy();
    await act(async () => { recoverBtn.click(); });

    // MUST pass { requestId, receiptOnly: true }, NEVER parameterless recover()
    expect(recover).toHaveBeenCalledExactlyOnceWith({ requestId: 'req-recover-2', receiptOnly: true });
    expect(onBatchDone).toHaveBeenCalledTimes(1);
    expect(updateEvents.length).toBeGreaterThanOrEqual(2);
  } finally {
    window.removeEventListener('bambook:agent-task-update', onUpdate);
  }
});

it('W3-A P1-4: filters conversations case-insensitively across title, instructions, and results using prebuilt lowercase index + deferred query', async () => {
  const convs = Array.from({ length: 8 }, (_, idx) => ({
    id: `c-${idx}`,
    title: idx === 2 ? 'Alpha 报价核对' : `日常对话 ${idx}`,
    startedAt: '2026-11-09T09:00:00',
    lastAt: `2026-11-09T10:0${idx}:00`,
    active: false,
    legacy: false,
    tasks: [
      task({
        id: `t-${idx}`,
        text: idx === 5 ? '核对 SO-BETA-99 交期' : `问题 ${idx}`,
        result: idx === 6 ? '已确认 GAMMA 供应商回执' : `答复 ${idx}`,
        at: '2026-11-09T10:00:00',
      }),
    ],
  }));
  await paint(<XiaozhuNav {...props({ conversations: convs, activeId: 'c-0' })} />);
  const search = host.querySelector('input[aria-label="搜索对话"]') as HTMLInputElement;
  expect(search).toBeTruthy();
  const setQuery = async (val: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, val);
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  await setQuery('alpha');
  expect(host.textContent).toContain('Alpha 报价核对');
  expect(host.textContent).not.toContain('日常对话 0');

  await setQuery('so-beta-99');
  expect(host.textContent).toContain('日常对话 5');
  expect(host.textContent).not.toContain('Alpha 报价核对');

  await setQuery('gamma');
  expect(host.textContent).toContain('日常对话 6');

  await setQuery('不存在的关键词');
  expect(host.textContent).toContain('没有匹配的对话');
});

it('W5-B: buckets conversation timestamps by Asia/Shanghai business day across UTC midnight', () => {
  // 2026-11-09T16:30:00Z is 2026-11-10 00:30 in Asia/Shanghai
  const shanghaiNextDay = new Date('2026-11-09T16:30:00.000Z');
  expect(conversationDateBucket('2026-11-09T16:05:00.000Z', shanghaiNextDay)).toBe('今天');
  expect(conversationDateBucket('2026-11-09T15:50:00.000Z', shanghaiNextDay)).toBe('昨天');
  expect(conversationDateBucket('2026-11-04T02:00:00.000Z', shanghaiNextDay)).toBe('近 7 天');
  expect(conversationDateBucket('2026-10-20T02:00:00.000Z', shanghaiNextDay)).toBe('更早');
});
