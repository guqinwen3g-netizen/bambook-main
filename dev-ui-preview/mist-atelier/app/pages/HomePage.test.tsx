// @vitest-environment jsdom
import { businessToday } from '../runtime/businessClock';
import {materialDeliveryFixture} from '../../../../server/src/mist/__tests__/materialDelivery';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, waitFor } from '@testing-library/dom';
import { createMistState, applyMistCommand, type MistCommand } from '../../../../server/src/shared/mistWorkspace';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { Nav } from '../nav';
// 业务员身份：可读写业务，但不持有专业 QC、财务、后勤岗位权限（这些岗位的派生待办不进入业务员的「我的工作」）。
const salesPermission = vi.hoisted(() => (...permissions: string[]) => !permissions.some(p => ['qc:inspect', 'invoices:reconcile', 'invoices:write', 'customs:clear', 'relations:admin'].includes(p)));
const seam = vi.hoisted(() => ({ value: null as any, session: { sessionKey: 'one', user: { id: 'owner', displayName: '当前员工' }, hasPermission: salesPermission,canAccessView:(_view:string):boolean=>true } }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => seam.value }));
vi.mock('../runtime/auth', () => { const useMistSession = () => seam.session; return { useMistSession, useOptionalMistSession: useMistSession }; });
import { HomePage } from './HomePage';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, host: HTMLElement, count = 0;
const go = vi.fn(), openAI = vi.fn();
const ctx = () => ({ id: () => `record-${++count}`, now: new Date().toISOString(), actorName: '当前员工', actorId: 'owner' });
const element = () => <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'cockpit' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI }}><HomePage /></Nav.Provider></ToastProvider></MistRoot>;
function paint() { root!.render(element()); }
function render() { host = document.createElement('div'); document.body.append(host); root = createRoot(host); act(paint); }
function button(text: string, scope: ParentNode = host) { const value = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text); expect(value).toBeDefined(); return value!; }
async function click(target: HTMLElement) { await act(async () => target.click()); }
beforeEach(() => {
  vi.clearAllMocks(); count = 0; seam.session = { sessionKey: 'one', user: { id: 'owner', displayName: '当前员工' }, hasPermission: salesPermission,canAccessView:(_view:string):boolean=>true };
  const state = createMistState(ctx(), 'demo'), dev = state.devs[0], version = state.versions.find(item => item.id === dev.currentVersionId)!;
  dev.name = '服务器里的开发对象'; version.qc = { result: 'conditional', reviewer: '真实评审人', reviewedAt: '2026-10-13', report: 'QC-REAL', opinion: '保留问题需跟进' };
  const key = businessToday();
  state.tasks = [{ id: 'task-exact', title: '完成准确版本事项', due: key, done: false, kind: 'development', target: { view: 'development/detail', id: dev.id, versionId: version.id }, assigneeIds: ['owner'] }];
  state.invoices.push({ ...state.invoices[0], id: 'euro-open', code: 'EUR-OPEN', currency: 'EUR', amount: 77, open: 77 });
  state.calendar = [{ id: 'event-real', title: '实际约定', date: key, time: '14:00', note: '实际参与安排' }];
  state.notifications = state.notifications.map(n => ({ ...n, recipientIds: ['owner'] }));
  seam.value = { state, workspace: { id: 'workspace-one', name: '真实公司', revision: 0 }, loading: false, saving: false, pending: null, error: '', refresh: vi.fn(), recover: vi.fn(),
    // Same as the server read projection: each member sees notices addressed to them, with their own read state.
    run: vi.fn(async (command: MistCommand) => { const next = applyMistCommand(seam.value.state, command, ctx()).state; next.notifications = next.notifications.map((n: any) => ({ ...n, readAt: n.readBy?.owner ?? n.readAt })); seam.value.state = next; paint(); return { requestId: 'request', revision: 1, result: {} }; }) };
});
afterEach(() => { if (root) act(() => root!.unmount()); host?.remove(); root = undefined; });
describe('original Mist Home workspace functionality', () => {
  it('retains the T1 composition and reads identity, focus, calendar and currency-separated totals from the workspace', () => {
    render(); expect(host.querySelector('.mist-page-head')?.textContent).toContain('当前员工'); expect(host.querySelectorAll('.mist-stat')).toHaveLength(4);
    expect(host.querySelector('.mist-hero')?.classList.contains('mist-col-8')).toBe(true); expect(host.querySelector('[data-home-brief]')?.classList.contains('mist-col-4')).toBe(true);
    expect(host.querySelector('.mist-hero')?.textContent).toContain('服务器里的开发对象'); expect(host.textContent).toContain('实际约定');
    expect(host.querySelectorAll('.mist-task')).toHaveLength(1); expect(host.querySelectorAll('.mist-spark')).toHaveLength(0);
    const receivables = host.querySelectorAll('.mist-stat')[3]; expect(receivables.textContent).toContain('USD'); expect(receivables.textContent).toContain('EUR');
  });
  it('uses the uploaded version cutout in the current focus instead of the bundled demo square',async()=>{
    const task=seam.value.state.tasks[0],version=seam.value.state.versions.find((item:any)=>item.id===task.target.versionId);
    const file={id:'focus-photo',name:'返样.png',mimeType:'image/png',size:5,storageKey:'workspace-one/focus-photo',createdAt:'2026-10-08T00:00:00Z'};
    seam.value.state.files.push(file);version.fileIds=[file.id];seam.value.fileUrl=vi.fn(()=>'/private/focus-photo');
    const originalCreate=URL.createObjectURL,originalRevoke=URL.revokeObjectURL;URL.createObjectURL=vi.fn(()=> 'blob:focus-cutout');URL.revokeObjectURL=vi.fn();
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,blob:async()=>new Blob(['photo'])}));
    try{render();await act(async()=>{await Promise.resolve();});expect(fetch).toHaveBeenCalledWith('/private/focus-photo?preview=cutout-display',expect.anything());expect(host.querySelector<HTMLImageElement>('.mist-hero-media')?.src).toContain('blob:focus-cutout');}
    finally{vi.unstubAllGlobals();URL.createObjectURL=originalCreate;URL.revokeObjectURL=originalRevoke;}
  });
  it('opens the exact task version and exposes actual QC data', async () => {
    render(); const task = seam.value.state.tasks[0]; await click(host.querySelector<HTMLElement>('.mist-task')!);
    expect(go).toHaveBeenCalledWith('development/detail', task.target.id, task.target);
    await click(button('QC 报告')); const dialog = host.querySelector('[role="dialog"]'); expect(dialog?.textContent).toContain('真实评审人'); expect(dialog?.textContent).toContain('有保留通过'); expect(dialog?.textContent).toContain('保留问题需跟进');
  });
  it('persists task completion and removes the item only after the command succeeds', async () => {
    seam.value.state.tasks[0].note='完成前核对资料';render(); await click(button('管理任务')); const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('完成前核对资料');expect(dialog.textContent).toContain(seam.value.state.tasks[0].due);
    await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!); await click(button('保存状态', dialog));
    expect(seam.value.run).toHaveBeenCalledWith({ type: 'task.complete', payload: { id: 'task-exact', done: true } }, { expectedRevision: 0 }); expect(seam.value.state.tasks[0].done).toBe(true); expect(host.querySelector('.mist-task')).toBeNull();
  });
  it('does not fake completion on failure and clears prior task UI when workspace changes', async () => {
    seam.value.run.mockRejectedValue(new Error('未保存')); render(); await click(button('管理任务')); let dialog = host.querySelector('[role="dialog"]')!;
    await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!); await click(button('保存状态', dialog));
    expect(seam.value.state.tasks[0].done).toBe(false); expect(host.querySelector('.mist-task')).toBeTruthy(); expect(host.textContent).toContain('未保存');
    const state = createMistState(ctx(), 'empty'); seam.value = { ...seam.value, state, workspace: { id: 'workspace-two', name: '空公司' } }; await act(async () => paint());
    expect(host.textContent).not.toContain('完成准确版本事项'); expect(host.querySelector('[role="dialog"]')).toBeNull(); expect(host.textContent).toContain('当前没有待处理事项');
  });
  it('opens a fact-controlled internal handover instead of allowing manual task completion',async()=>{
    const task=seam.value.state.tasks[0];Object.assign(task,{kind:'internal-delivery',title:'内部交付待接收',target:{view:'orders',id:'delivery-1',section:'internal-deliveries'}});
    render();await click(button('管理任务'));const dialog=host.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
    expect([...dialog.querySelectorAll('button')].some(item=>item.textContent==='保存状态')).toBe(false);
    await click(button('打开事项',dialog));
    expect(go).toHaveBeenCalledWith('orders','delivery-1',task.target);expect(seam.value.run).not.toHaveBeenCalled();
  });
  it('marks the selected real notification read before navigating to its target', async () => {
    render(); const notification = seam.value.state.notifications[0]; const entry = [...host.querySelectorAll<HTMLButtonElement>('.mist-brief button')].find(item => item.textContent?.includes(notification.title))!;
    await click(entry); expect(seam.value.run).toHaveBeenCalledWith({ type: 'notification.read', payload: { id: notification.id } }); expect(go).toHaveBeenCalledWith(notification.target.view, notification.target.id, notification.target);
  });
  it('opens the exact approved claim from both the returned notification and undated business task',async()=>{
    let state=seam.value.state;state.tasks=[];state.notifications=[];state.settings.notifications.qc=false;state.settings.notifications.shipping=false;
    let sequence=0;const original=state.invoices[0],actorCtx=ctx(),year=actorCtx.now.slice(0,4),actor={...actorCtx,actorId:'sales',authority:{supplier:{},claimReviewerId:'leader'},consumeBusinessNumber:(prefix:string)=>`${prefix}-${year}-${String(++sequence).padStart(5,'0')}`};
    const apply=(command:MistCommand,context=actor)=>{const next=applyMistCommand(state,command,context);state=next.state;return next.result;};
    const claimId=apply({type:'platform.claim.create',payload:{orderId:original.orderId,invoiceId:original.id,problem:'独立审批回程验收',fileIds:[]}}).id!;
    const dispositionId=apply({type:'platform.claim.disposition',payload:{claimId,kind:'Allowance',amount:15,quantity:0,unit:'',returnDisposition:'',basis:'仅折让审批回程验收，尚未执行',fileIds:[]}}).id!;
    apply({type:'platform.claim.submit',payload:{id:dispositionId}});apply({type:'platform.claim.decide',payload:{id:dispositionId,decision:'approved',note:'核对事实通过'}},{...actor,actorId:'leader',actorName:'实际售后负责人'});
    seam.value.state=state;seam.session={...seam.session,user:{id:'sales',displayName:'当前员工'}};render();const task=state.tasks.find((item:any)=>item.kind==='claim-execution:'+dispositionId);expect(task.assigneeIds).toEqual(['sales']);expect(task.due).toBe('');expect(host.textContent).toContain('未定期限');
    await click(host.querySelector<HTMLElement>('.mist-task')!);expect(go).toHaveBeenLastCalledWith('claims',claimId,{view:'claims',id:claimId});
    const notice=state.notifications.find((item:any)=>item.target.id===claimId),entry=[...host.querySelectorAll<HTMLButtonElement>('.mist-brief button')].find(item=>item.textContent?.includes(notice.title))!;
    expect(notice.detail).toContain('实际售后负责人');await click(entry);expect(seam.value.run).toHaveBeenCalledWith({type:'notification.read',payload:{id:notice.id}});expect(go).toHaveBeenLastCalledWith('claims',claimId,{view:'claims',id:claimId});
    expect(seam.value.state.platform.claims.find((item:any)=>item.id===claimId).dispositions[0].state).toBe('approved');expect(seam.value.state.platform.credits).toEqual([]);
  });
  it('does not describe a failed source as zero pending work', () => {
    seam.value = { ...seam.value, state: null, loading: false, error: '公司读取失败' }; render();
    expect(host.textContent).toContain('公司业务尚未读取成功'); expect(host.textContent).not.toContain('当前有 0 件事'); expect(host.querySelector('[role="alert"]')?.textContent).toContain('公司读取失败');
  });
});
it('counts actual weekly shipments and opens exactly that filtered set',async()=>{const day=businessToday();seam.value.state.fulfillment.shipments=[{id:'weekly',code:'SHIP-WEEK',customer:'实际客户',state:'preparing',plannedDate:day},{id:'cancelled',code:'SHIP-CANCEL',customer:'客户',state:'cancelled',plannedDate:day},{id:'later',code:'SHIP-LATER',customer:'客户',state:'preparing',plannedDate:'2099-01-01'}];render();const card=host.querySelectorAll<HTMLElement>('.mist-stat')[2];expect(card.textContent).toContain('1');await click(card);const dialog=host.querySelector('[role=dialog]')!;expect(dialog.textContent).toContain('SHIP-WEEK');expect(dialog.textContent).not.toContain('SHIP-LATER');await click(button('SHIP-WEEK · 实际客户 · '+day,dialog));expect(go).toHaveBeenCalledWith('shipments','weekly',{view:'shipments',id:'weekly'});});
it('deduplicates returned versions already represented by a pending QC task',async()=>{const version=seam.value.state.versions[0];version.qc=null;version.returnedAt=new Date().toISOString();seam.value.state.versions=[version];seam.value.state.fulfillment.qcTasks=[{id:'qc-actual',code:'QC-ACTUAL',state:'pending',kind:'sample',factory:'实际工厂',source:{kind:'version',versionId:version.id,devId:version.devId}}];render();await click(host.querySelectorAll<HTMLElement>('.mist-stat')[1]);const dialog=host.querySelector('[role=dialog]')!;expect(dialog.querySelectorAll('button')).toHaveLength(2);await click(button('QC-ACTUAL · 实际工厂 · 样品评审',dialog));expect(go).toHaveBeenCalledWith('qc-workbench','qc-actual',{view:'qc-workbench',id:'qc-actual'});});
it('does not surface an out-of-range future task as today focus',()=>{seam.value.state.tasks=[{id:'future',title:'远期事项',due:'2099-01-01',done:false,kind:'future',target:{view:'orders/detail',id:'future-order'},assigneeIds:['owner']}];render();expect(host.querySelector('.mist-hero')?.textContent).not.toContain('远期事项');expect(host.querySelector('.mist-hero')?.textContent).toContain('当前没有待处理事项');});
it('does not navigate on an old notification acknowledgement after switching spaces',async()=>{let done!:(value:unknown)=>void;seam.value.run.mockImplementationOnce(()=>new Promise(resolve=>done=resolve));render();const notification=seam.value.state.notifications[0];const entry=[...host.querySelectorAll<HTMLButtonElement>('.mist-brief button')].find(button=>button.textContent?.includes(notification.title))!;await click(entry);seam.value={...seam.value,state:createMistState(ctx(),'empty'),workspace:{id:'new-space',name:'新空间'}};await act(async()=>paint());await act(async()=>done({result:{}}));expect(go).not.toHaveBeenCalled();});
it('keeps actionable Agent reminders when proactive suggestions are off and returns to the exact task',async()=>{
 const notice={id:'agent-task:task:key',taskId:'task',key:'a'.repeat(64),title:'Agent待补充资料',detail:'核对交期',at:'2026-11-01T00:00:00Z',readAt:null,category:'general',target:{view:'assistant',id:'task',section:'tasks'}},read=vi.fn(async()=>{});seam.value.state.settings.notifications.suggestions=false;seam.value.agentTaskNotices={items:[notice],read};render();const entry=[...host.querySelectorAll<HTMLButtonElement>('.mist-brief button')].find(b=>b.textContent?.includes('Agent待补充资料'))!;expect(entry).toBeTruthy();await click(entry);expect(read).toHaveBeenCalledWith([notice]);expect(seam.value.run).not.toHaveBeenCalled();expect(go).toHaveBeenCalledWith('assistant','task',{...notice.target,section:'task-origin'});
});
it('共用公司的成员按自己账号称呼，不沿用所有者的公司显示名',()=>{seam.value.state.settings.profileName='所有者显示名';seam.value.workspace.ownerId='someone-else';render();expect(host.querySelector('.mist-page-head')?.textContent).toContain('当前员工');expect(host.querySelector('.mist-page-head')?.textContent).not.toContain('所有者显示名');});
it('uses the workspace display name and preferred receivable currency without changing session identity',()=>{seam.value.workspace.ownerId='owner';seam.value.state.settings.profileName='工作显示名';seam.value.state.settings.companyProfile={defaultCurrency:'EUR'};render();expect(host.querySelector('.mist-page-head')?.textContent).toContain('工作显示名');expect(host.querySelectorAll('.mist-stat')[3].querySelector('.mist-stat-v')?.textContent).toContain('77.00EUR');expect(seam.session.user.displayName).toBe('当前员工');});
it('stops proactive brief content while keeping manual assistant access',async()=>{seam.value.state.settings.notifications.suggestions=false;render();expect(host.querySelector('.mist-brief')?.textContent).toContain('主动建议已关闭');await click(host.querySelector<HTMLElement>('.mist-brief-ask')!);expect(openAI).toHaveBeenCalledWith('请根据当前可见业务记录，整理下一步行动建议。');});
it('uses shared notification preferences and view access before showing unread facts',()=>{seam.value.state.events=[];seam.value.state.settings.notifications.qc=false;seam.session.canAccessView=(view:string)=>view!=='shipments';seam.value.state.notifications=[{id:'hidden-qc',category:'qc',title:'关闭的QC通知',detail:'不应显示',readAt:null,target:{view:'development/detail',id:'d'}},{id:'hidden-scope',category:'general',title:'无权出运通知',detail:'不应显示',readAt:null,target:{view:'shipments',id:'s'}},{id:'visible',category:'general',title:'可见实际通知',detail:'应显示',readAt:null,target:{view:'orders/detail',id:'o'}}];render();expect(host.querySelector('.mist-brief')?.textContent).toContain('可见实际通知');expect(host.querySelector('.mist-brief')?.textContent).not.toContain('关闭的QC通知');expect(host.querySelector('.mist-brief')?.textContent).not.toContain('无权出运通知');});
it('omits inaccessible receivable statistics instead of showing zeroes or permission placeholders',()=>{
  seam.value.state.invoices=[];seam.value.workspace.access={role:'member',hidden:[{key:'receivables'}]};render();
  expect(host.querySelectorAll('.mist-stat')).toHaveLength(3);expect(host.textContent).not.toContain('应收待核销');expect(host.textContent).not.toContain('不代表应收为零');expect(host.querySelector('[role=dialog]')).toBeNull();
});
it('omits incomplete development and QC statistics when their source is not readable',()=>{
  seam.value.state.devs=[];seam.value.state.versions=[];seam.value.workspace.access={role:'member',hidden:[{key:'products'}]};render();
  const cards=host.querySelectorAll<HTMLElement>('.mist-stat');expect(cards).toHaveLength(2);expect(host.textContent).not.toContain('在途开发案');expect(host.textContent).not.toContain('待 QC 评审');expect(cards[0].textContent).toContain('本周出运');expect(cards[1].textContent).toContain('应收待核销');
});
it('uses current account read permissions before any workspace hidden-section metadata arrives',()=>{
  seam.value.workspace.access=undefined;seam.session.hasPermission=(...permissions:string[])=>salesPermission(...permissions)&&!permissions.includes('invoices:read');render();expect(host.textContent).not.toContain('应收待核销');expect(host.querySelectorAll('.mist-stat')).toHaveLength(3);expect(host.textContent).not.toContain('无查看权限');
});
it('closes an open statistic detail immediately when its source becomes hidden',async()=>{
  render();await click(host.querySelectorAll<HTMLElement>('.mist-stat')[3]);expect(host.querySelector('[role=dialog]')).not.toBeNull();
  seam.value.state.invoices=[];seam.value.workspace.access={role:'member',hidden:[{key:'receivables'}]};await act(async()=>paint());
  expect(host.querySelector('[role=dialog]')).toBeNull();
});
it('keeps a genuinely visible empty ledger distinct from a hidden ledger',()=>{
  seam.value.state=createMistState(ctx(),'empty');seam.value.workspace.access={role:'member',hidden:[]};render();
  const card=host.querySelectorAll<HTMLElement>('.mist-stat')[3];
  expect(card.querySelector('.mist-stat-v')?.textContent).toBe('0.00USD');expect(card.textContent).toContain('0 张未结发票');expect(card.textContent).not.toContain('已隐藏');
});

it('falls back to company preferredCurrency or USD on 0-invoice empty tenant instead of bare 0.00', () => {
  seam.value.state = createMistState(ctx(), 'empty');
  seam.value.state.settings.companyProfile = { defaultCurrency: 'EUR' } as any;
  render();
  expect(host.querySelectorAll<HTMLElement>('.mist-stat')[3].querySelector('.mist-stat-v')?.textContent).toBe('0.00EUR');

  seam.value.state.settings.companyProfile = undefined;
  (seam.value.state.settings as any).defaultCurrency = 'CNY';
  render();
  expect(host.querySelectorAll<HTMLElement>('.mist-stat')[3].querySelector('.mist-stat-v')?.textContent).toBe('0.00CNY');

  delete (seam.value.state.settings as any).defaultCurrency;
  render();
  expect(host.querySelectorAll<HTMLElement>('.mist-stat')[3].querySelector('.mist-stat-v')?.textContent).toBe('0.00USD');
});
it('lists derived work from QC returns and rejected payment requests and opens the exact source',async()=>{
  const state=seam.value.state;state.fulfillment.qcTasks=[{id:'qc-back',code:'QC-BACK',source:{kind:'orderLine',orderId:'o',lineId:'l'},domain:'garment',kind:'sample',factory:'回传工厂',location:'',contact:'',due:'',requestedBy:'当前员工',assignee:'',state:'reported',reportIds:['r'],createdAt:'2026-10-01'}];
  state.payables={...(state.payables||{bills:[],payments:[],allocations:[]}),requests:[{id:'pr-back',code:'PR-BACK',purpose:'prepayment',supplierId:'s',supplier:'实际供应商',currency:'CNY',amount:10,planId:'p',lines:[],reason:'',fileIds:[],requesterId:'owner',requester:'当前员工',submittedAt:new Date().toISOString(),reviewerIds:['boss'],snapshot:[],state:'rejected',decision:{actorId:'boss',actor:'财务主管',at:new Date().toISOString(),decision:'rejected',note:'缺合同'},paymentHistory:[]}]};
  state.tasks=[];
  render();const rows=[...host.querySelectorAll<HTMLElement>('.mist-task')];expect(rows.map(row=>row.textContent).join('|')).toContain('QC-BACK');expect(rows.map(row=>row.textContent).join('|')).toContain('PR-BACK · 付款申请被退回');
  expect(host.querySelector('.mist-hero')?.textContent).toContain('QC-BACK');
  expect(host.querySelector('.mist-hero h2')?.textContent?.match(/QC-BACK/g)).toHaveLength(1);
  expect(host.querySelector('.mist-page-head')?.textContent).not.toContain('件来自审批、QC、出运或财务');
  await click(rows.find(row=>row.textContent?.includes('PR-BACK'))!);expect(go).toHaveBeenLastCalledWith('payment-vouchers','pr-back',{view:'payment-vouchers',id:'pr-back',section:'payables'});
  await click(rows.find(row=>row.textContent?.includes('QC-BACK'))!);expect(go).toHaveBeenLastCalledWith('qc-workbench','qc-back',{view:'qc-workbench',id:'qc-back',detail:'full'});
});


it('marks actually due work as urgent without repeating a summary paragraph', () => {
  const state = seam.value.state, today = state.tasks[0].due;
  state.fulfillment.qcTasks = [
    { id: 'due-qc', code: 'QC-DUE', source: { kind: 'orderLine', orderId: 'o', lineId: 'l' }, kind: 'sample', domain: 'garment', factory: '工厂', state: 'reported', due: today, createdAt: today, reportIds: [] },
    { id: 'undated-qc', code: 'QC-NO-DUE', source: { kind: 'orderLine', orderId: 'o', lineId: 'l' }, kind: 'sample', domain: 'garment', factory: '工厂', state: 'reported', due: '', createdAt: today, reportIds: [] },
    { id: 'future-qc', code: 'QC-FUTURE', source: { kind: 'orderLine', orderId: 'o', lineId: 'l' }, kind: 'sample', domain: 'garment', factory: '工厂', state: 'reported', due: '2099-01-01', createdAt: today, reportIds: [] }
  ];
  render();
  const due=host.querySelectorAll('.mist-task-when[data-urgent]');expect(due).toHaveLength(2);
  const undated=[...host.querySelectorAll('.mist-task')].find(node=>node.textContent?.includes('QC-NO-DUE'));expect(undated).toBeDefined();expect(undated?.querySelector('.mist-task-when')?.hasAttribute('data-urgent')).toBe(false);
  expect(host.querySelector('.mist-page-head')?.textContent).not.toContain('其中');
});

it.each([['products:read','在途开发案'],['qc:read','待 QC 评审'],['shipments:read','本周出运'],['invoices:read','应收待核销']])('hides the statistic for a denied %s scope before projection metadata is available',(scope,label)=>{
 seam.value.workspace.access=undefined;seam.session.hasPermission=(...permissions:string[])=>salesPermission(...permissions)&&!permissions.includes(scope);render();expect([...host.querySelectorAll('.mist-stat')].some(card=>card.textContent?.includes(label))).toBe(false);
});

it('shows exact pending material receipt on the receiver home and opens the processing detail',async()=>{
 const f=materialDeliveryFixture(3);f.issue();seam.value.state=f.state;seam.session.user={id:'garment',displayName:'成衣接收人'};render();const contract=f.state.fulfillment.purchases.find(row=>row.id===f.processingId)!;expect(host.textContent).toContain(contract.code+' · 物料接收');
 const item=[...host.querySelectorAll<HTMLButtonElement>('button')].find(row=>row.textContent?.includes(contract.code+' · 物料接收'))!;await click(item);expect(go).toHaveBeenCalledWith('procurement',f.processingId,expect.objectContaining({detail:'full',orderLineId:f.target.lineId}));
});

it('keeps an assigned logistics handover visible before the customer delivery deadline without rewriting it',async()=>{
 const order=seam.value.state.orders[0],title='核对 '+order.code+' 出运交接';seam.value.state.tasks=[{id:'handover',title,due:'2099-12-31',done:false,kind:'shipping',target:{view:'orders/detail',id:order.id},assigneeIds:[],permission:'logistics:handle'}];seam.value.state.settings.notifications.shipping=false;
 seam.session.user={id:'logistics',displayName:'后勤'};seam.session.hasPermission=(p:string)=>p==='logistics:handle';render();expect(host.textContent).toContain(title);const item=[...host.querySelectorAll<HTMLButtonElement>('button')].find(row=>row.textContent?.includes(title))!;await click(item);expect(go).toHaveBeenCalledWith('orders/detail',order.id,expect.objectContaining({id:order.id}));expect(seam.value.state.tasks[0].due).toBe('2099-12-31');expect(seam.value.state.tasks[0].done).toBe(false);
});

it('keeps an in-progress logistics shipment on the home and opens its exact complete detail',async()=>{
 const state=seam.value.state,order=state.orders[0];state.tasks=[{id:'raw-handoff',title:'核对原单出运交接',due:'2099-12-31',done:false,kind:'shipping',permission:'logistics:handle',assigneeIds:[],target:{view:'orders/detail',id:order.id}}];state.fulfillment.shipments=[{id:'working-shipment',code:'SHP-WORK',state:'preparing',mode:'air',booking:'BK-1',customer:'客户',plannedDate:'2099-12-31',lines:[{orderId:order.id,lineId:state.orderLines[0].id,quantity:1}]}];
 seam.session.user={id:'logistics',displayName:'后勤'};seam.session.hasPermission=(p:string)=>p==='logistics:handle';render();expect(host.textContent).toContain('SHP-WORK · 单证准备');expect(host.textContent).not.toContain('核对原单出运交接');const item=[...host.querySelectorAll<HTMLButtonElement>('button')].find(row=>row.textContent?.includes('SHP-WORK · 单证准备'))!;await click(item);expect(go).toHaveBeenCalledWith('shipments','working-shipment',expect.objectContaining({detail:'full'}));expect(state.tasks[0].done).toBe(false);
});

it('shows a submitted settlement immediately and opens its exact payable review',async()=>{
 const state=seam.value.state;state.payables!.settlements=[{id:'finance-settlement',code:'ST-WORK',state:'pending',supplier:'供货工厂',purchaseCode:'PO-WORK',currency:'CNY',amount:434,submittedAt:'2099-01-01T00:00:00Z'}];seam.session.user={id:'finance',displayName:'财务'};seam.session.hasPermission=(permission:string)=>permission==='invoices:reconcile';render();const button=[...host.querySelectorAll<HTMLButtonElement>('button')].find(item=>item.textContent?.includes('ST-WORK · 待财务复核'))!;expect(button).toBeTruthy();await click(button);expect(go).toHaveBeenCalledWith('payment-vouchers','finance-settlement',expect.objectContaining({section:'payables'}));
});

it('keeps an approved unpaid request actionable now and opens the original payable request',async()=>{
 const state=seam.value.state;state.payables!.requests=[{id:'approved-payment',code:'PR-PAY',state:'approved',purpose:'settlement',supplier:'供货工厂',currency:'CNY',amount:434,submittedAt:'2099-01-01T00:00:00Z',paymentHistory:[]}];seam.session.user={id:'finance',displayName:'财务'};seam.session.hasPermission=(permission:string)=>permission==='vouchers:write';render();const button=[...host.querySelectorAll<HTMLButtonElement>('button')].find(item=>item.textContent?.includes('PR-PAY · 待付款'))!;expect(button).toBeTruthy();await click(button);expect(go).toHaveBeenCalledWith('payment-vouchers','approved-payment',expect.objectContaining({section:'payables'}));
});

it('offers only the source action when the focus has no QC report',()=>{
 seam.value.state=createMistState(ctx(),'empty');seam.value.state.tasks=[{id:'follow-up',kind:'general',title:'Follow-up',due:new Date().toISOString().slice(0,10),done:false,assigneeIds:['owner'],target:{view:'claims',id:'case'}}];render();
 expect([...host.querySelectorAll('button')].some(b=>b.textContent?.trim()==='打开事项')).toBe(true);expect([...host.querySelectorAll('button')].some(b=>b.textContent?.trim()==='QC 报告')).toBe(false);
});

it('deduplicates a presented handover by business task ID and completes the original task once',async()=>{
 const state=seam.value.state,customer=state.customers[0],relation=state.market.relations.find((row:any)=>row.customerId===customer.id);Object.assign(state.tasks[0],{kind:'customer-handover',title:`接手客户 ${customer.name}：核对在手订单、报价、未收款与联系人`,target:{view:'relations',id:relation?.id||customer.id}});const originalTitle=state.tasks[0].title;
 render();await click(button('管理任务'));const dialog=host.querySelector('[role="dialog"]')!,select=dialog.querySelector('select')!;expect([...select.options].map(row=>[row.value,row.textContent])).toEqual([['task-exact',`接手客户 · ${customer.name}`]]);expect(state.tasks[0].title).toBe(originalTitle);
 await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!);await click(button('保存状态',dialog));expect(seam.value.run).toHaveBeenCalledOnce();expect(seam.value.run).toHaveBeenCalledWith({type:'task.complete',payload:{id:'task-exact',done:true}},{expectedRevision:0});expect(seam.value.state.tasks[0].done).toBe(true);
});

it('does not offer AI questioning without ai chat permission',()=>{seam.session.hasPermission=(scope:string)=>scope.endsWith(':read');render();expect(host.querySelector('.mist-brief-ask')).toBeNull();});

it('lets the assignee reopen a completed customer follow-up without putting completed, void or other-person items in the queue',async()=>{
  const state=seam.value.state,c=state.customers[0];
  const task=(id:string,owner:string)=>({id,title:id,done:true,due:'2026-11-10',kind:'crm-follow-up',target:{view:'crm',id:c.id},assigneeIds:[owner]});
  state.tasks=[task('my-follow-up','owner'),task('void-follow-up','owner'),task('other-follow-up','other')];
  state.crm.followUps=state.tasks.map((t:any)=>({id:'source-'+t.id,customerId:c.id,nextTaskId:t.id,...(t.id==='void-follow-up'?{voided:{reason:'重复'}}:{})}));
  render();expect(host.querySelector('.mist-task')).toBeNull();await click(button('管理任务'));
  const dialog=host.querySelector('[role="dialog"]')!,select=dialog.querySelector('select')!;
  expect([...select.options].map(o=>o.value)).toEqual(['my-follow-up']);
  await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!);await click(button('保存状态',dialog));
  expect(seam.value.run).toHaveBeenCalledWith({type:'task.complete',payload:{id:'my-follow-up',done:false}},{expectedRevision:0});
});

it('opens the existing adjustment form with the selected CRM task and its due date',async()=>{
  seam.value.workspace.ownerId='owner';const task=seam.value.state.tasks[0];Object.assign(task,{kind:'crm-follow-up',due:'2026-11-19',assigneeIds:['owner']});
  render();await click(button('管理任务'));await click(button('调整待办',host.querySelector('[role="dialog"]')!));
  const dialog=await waitFor(()=>{const d=host.querySelector('[role="dialog"]');expect(d?.textContent).toContain('调整待办');return d!;});
  expect(dialog.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe('2026-11-19');
  let finish!:()=>void;seam.value.run.mockImplementationOnce(async()=>{seam.value.saving=true;paint();await new Promise<void>(r=>{finish=r;});seam.value.saving=false;paint();return {result:{id:task.id}};});
  await click(button('保存',dialog));await act(async()=>finish());
  expect(seam.value.run).toHaveBeenCalledTimes(1);expect(host.querySelector('[role="dialog"]')).toBeNull();
});

it('lets the assignee reopen their completed personal task while excluding another person and controlled business tasks',async()=>{
  const state=seam.value.state;
  const task=(id:string,assignee:string,kind='personal')=>({id,title:id,done:true,due:businessToday(),kind,target:{view:'cockpit'},assigneeIds:[assignee]});
  state.tasks=[task('my-personal','owner'),task('other-personal','other'),task('controlled','owner','internal-delivery')];render();
  expect([...host.querySelectorAll('.mist-task')].some(row=>row.textContent?.includes('my-personal'))).toBe(false);
  expect(button('管理任务').disabled).toBe(false);await click(button('管理任务'));const dialog=host.querySelector('[role="dialog"]')!,select=dialog.querySelector('select')!;
  expect([...select.options].map(option=>option.value)).toEqual(['my-personal']);await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!);await click(button('保存状态',dialog));
  expect(seam.value.run).toHaveBeenCalledWith({type:'task.complete',payload:{id:'my-personal',done:false}},{expectedRevision:0});expect(seam.value.state.tasks.find((task:any)=>task.id==='my-personal').done).toBe(false);
});
it('preserves an adjustment draft without submitting after the current task source changes',async()=>{
  seam.value.workspace.ownerId='owner';const task=seam.value.state.tasks[0];task.kind='personal';task.note='原始备注';render();await click(button('管理任务'));await click(button('调整待办',host.querySelector('[role="dialog"]')!));
  const dialog=await waitFor(()=>{const d=host.querySelector('[role="dialog"]');expect(d?.querySelector('textarea')).not.toBeNull();return d!;});const note=dialog.querySelector('textarea')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(note,'我的未保存输入');note.dispatchEvent(new Event('input',{bubbles:true}));});
  seam.value={...seam.value,state:{...seam.value.state,tasks:[{...task,due:'2026-11-20',note:'同事保存的资料'}]},workspace:{...seam.value.workspace,revision:1}};await act(async()=>paint());await click(button('保存',dialog));expect(seam.value.run).not.toHaveBeenCalled();expect(dialog.textContent).toContain('待办资料已更新，请重新打开后核对');expect(note.value).toBe('我的未保存输入');expect(seam.value.state.tasks[0].note).toBe('同事保存的资料');
});
it('submits an unchanged task source with the checked current revision despite key order and unrelated updates',async()=>{
  seam.value.workspace.ownerId='owner';const task=seam.value.state.tasks[0];task.kind='personal';task.note='原始备注';render();await click(button('管理任务'));await click(button('调整待办',host.querySelector('[role="dialog"]')!));const dialog=await waitFor(()=>{const d=host.querySelector('[role="dialog"]');expect(d?.textContent).toContain('保存');return d!;});
  seam.value={...seam.value,state:{...seam.value.state,tasks:[Object.fromEntries(Object.entries(task).reverse())]},workspace:{...seam.value.workspace,revision:7}};await act(async()=>paint());await click(button('保存',dialog));expect(seam.value.run).toHaveBeenCalledWith({type:'task.save',payload:{id:task.id,title:task.title,due:task.due,assigneeId:'owner',note:'原始备注'}},{expectedRevision:7});
});
it('clears a status failure only after its exact request, person and company acknowledgement is recovered',async()=>{
  const pending={workspaceId:'workspace-one',requestId:'task-status',actorId:'owner'};seam.value.run.mockRejectedValueOnce(Object.assign(new Error('回执未收到'),{mistPendingCommand:pending}));render();await click(button('管理任务'));let dialog=host.querySelector('[role="dialog"]')!;await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!);await click(button('保存状态',dialog));expect(host.textContent).toContain('操作未完成');await click(button('关闭',dialog));
  for(const other of [{requestId:'another'},{actorId:'someone-else'},{workspaceId:'another-company'}]){seam.value={...seam.value,commandRecovery:{...pending,...other,revision:1}};await act(async()=>paint());expect(host.textContent).toContain('操作未完成');}
  seam.value={...seam.value,commandRecovery:{...pending,revision:1}};await act(async()=>paint());expect(host.textContent).not.toContain('操作未完成');expect(seam.value.run).toHaveBeenCalledTimes(1);
});
it('does not erase an unrelated definite failure when another command is recovered',async()=>{
  seam.value.run.mockRejectedValueOnce(new Error('无权办理'));render();await click(button('管理任务'));const dialog=host.querySelector('[role="dialog"]')!;await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!);await click(button('保存状态',dialog));await click(button('关闭',dialog));seam.value={...seam.value,commandRecovery:{workspaceId:'workspace-one',requestId:'other',actorId:'owner',revision:1}};await act(async()=>paint());expect(host.textContent).toContain('操作未完成');expect(host.textContent).toContain('无权办理');
});
it.each(['due','title'] as const)('sorts the whole visible list including derived business and personal work by %s',async sort=>{
  const state=createMistState(ctx(),'empty'),today=businessToday(),yesterday=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  state.tasks=[{id:'later',title:'Alpha',done:false,due:today,kind:'personal',target:{view:'cockpit'},assigneeIds:['finance']},{id:'earlier',title:'Zeta',done:false,due:yesterday,kind:'personal',target:{view:'cockpit'},assigneeIds:['finance']}];
  state.payables!.requests=[{id:'approved-payment',code:'PR-BETA',state:'approved',purpose:'settlement',supplier:'供货工厂',currency:'CNY',amount:434,submittedAt:'2099-01-01T00:00:00Z',paymentHistory:[]} as any];seam.value={...seam.value,state};seam.session={...seam.session,user:{id:'finance',displayName:'财务'},hasPermission:(permission:string)=>permission==='vouchers:write'};render();
  if(sort==='title'){await click(getByRole(host,'button',{name:/^排序/}));await click(getByRole(document.body,'menuitemradio',{name:'按名称'}));}
  expect([...host.querySelectorAll('.mist-task-t')].map(row=>row.textContent)).toEqual(sort==='title'?['Alpha','PR-BETA · 待付款','Zeta']:['Zeta','Alpha','PR-BETA · 待付款']);
});
it('shows account handover scope and checks as fields instead of a long selection title',async()=>{
  const title='接手 林舟 的业务（客户 1、商机 1）：核对在手订单、报价、未收款与供应商';seam.value.state.tasks=[{id:'account',title,kind:'account-handover',done:false,due:businessToday(),target:{view:'relations'},assigneeIds:['owner']}];render();await click(button('管理任务'));const dialog=host.querySelector('[role="dialog"]')!;expect([...dialog.querySelector('select')!.options].map(option=>option.textContent)).toEqual(['接手业务 · 林舟']);expect(dialog.textContent).toContain('交接范围');expect(dialog.textContent).toContain('客户 1、商机 1');expect(dialog.textContent).toContain('核对内容');expect(dialog.textContent).toContain('在手订单、报价、未收款与供应商');expect(seam.value.state.tasks[0].title).toBe(title);expect(seam.value.run).not.toHaveBeenCalled();
});
it('shows only recorded completion person and time when reviewing a completed personal task',async()=>{
  const task=seam.value.state.tasks[0];Object.assign(task,{kind:'personal',done:true,doneBy:'原经办人',doneAt:'2026-11-18T04:00:00.000Z'});render();await click(button('管理任务'));const dialog=host.querySelector('[role="dialog"]')!;expect(dialog.textContent).toContain('完成人');expect(dialog.textContent).toContain('原经办人');expect(dialog.textContent).toContain('完成时间');expect(dialog.textContent).toContain('12:00');expect(seam.value.run).not.toHaveBeenCalled();
});

it('offers zero-knowledge onboarding shortcuts to Manual and Ask Xiaozhu on an empty home page while gating AI by ai:chat',async()=>{
  seam.value.state=createMistState(ctx(),'empty');
  seam.session.hasPermission=(scope:string)=>scope==='ai:chat';
  render();
  const hero=host.querySelector('.mist-hero')!;
  expect(hero.textContent).toContain('按岗位上手');
  expect(hero.textContent).toContain('问小竹');
  const manualLink=hero.querySelector<HTMLAnchorElement>('a[href*="/manual/"]')!;
  expect(manualLink).toBeTruthy();
  expect(manualLink.hasAttribute('data-ai-guide')).toBe(false);
  expect(host.querySelector('[data-ai-guide*="manual"], [data-ai-guide*="ask"]')).toBeNull();
  expect(manualLink.getAttribute('href')).toContain('/manual/');
  expect(manualLink.target).toBe('_blank');
  expect(manualLink.rel).toContain('noopener');
  expect(manualLink.rel).toContain('noreferrer');
  expect(go).not.toHaveBeenCalledWith('manual');
  await click(button('问小竹',hero));
  expect(openAI).toHaveBeenCalledWith('我是新入职员工，请按我当前的岗位权限，告诉我第一步应该做什么。');

  // Without ai:chat permission, Ask Xiaozhu disappears while Role Quickstart remains available
  seam.session.hasPermission=()=>false;
  render();
  expect(host.querySelector('.mist-hero')?.textContent).toContain('按岗位上手');
  expect(host.querySelector('.mist-hero')?.textContent).not.toContain('问小竹');
});

it('filters admin governance audit events out of the daily brief for non-admin staff while keeping them for admins', () => {
  const emptyState = createMistState(ctx(), 'empty');
  emptyState.events = [
    { id: 'ev-seal', entityType: 'workspace', entityId: 'seal-1', actor: '陈青岚', at: '2026-12-12T06:00:00Z', text: '启用印章「演练公章」· 用印人 陆舟', fileIds: [] },
    { id: 'ev-line', entityType: 'workspace', entityId: 'u-1', actor: '陈青岚', at: '2026-12-12T06:05:00Z', text: '管理业务线（沈明）：无→成衣、面料', fileIds: [] },
  ];
  seam.value.state = emptyState;
  seam.session.hasPermission = (scope: string) => scope === 'ai:chat';
  seam.session.hasRole = () => false;
  render();
  const brief = host.querySelector('.mist-brief')!;
  expect(brief.textContent).not.toContain('启用印章');
  expect(brief.textContent).not.toContain('管理业务线');
  expect(brief.textContent).toContain('使用手册与岗位上手');

  // Admin still sees governance audit entries in brief
  seam.session.hasPermission = (scope: string) => scope === 'users:admin' || scope === 'ai:chat';
  render();
  expect(host.querySelector('.mist-brief')!.textContent).toContain('启用印章');
});

it('W46-D: renders loading focus, suggestions-off brief, and QC conclusion in en-US with zero Chinese remnants', async () => {
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });

    // 1. Loading focus title
    seam.value.loading = true;
    render();
    const loadingTitle = host.querySelector('.mist-hero h2')!.textContent || '';
    expect(loadingTitle).toBe('Reading current focus');
    expect(loadingTitle).not.toMatch(/[\u4e00-\u9fff]/);
    act(() => root!.unmount());
    host.remove();

    // 2. Suggestions-off brief + QC report conclusion
    seam.value.loading = false;
    seam.value.state.settings.notifications.suggestions = false;
    seam.value.state.notifications = [];
    seam.value.state.devs[0].name = 'Wool Coat';
    seam.value.state.versions.find((item: any) => item.id === seam.value.state.devs[0].currentVersionId)!.qc = {
      result: 'conditional',
      reviewer: 'QC Lead',
      reviewedAt: '2026-10-13',
      report: 'QC-46',
      opinion: 'Check stitch tension',
    };
    render();

    const briefText = host.querySelector('.mist-brief')!.textContent || '';
    expect(briefText).toContain('Proactive suggestions off');
    expect(briefText).toContain('You can still open Xiaozhu manually.');
    expect(briefText).not.toMatch(/[\u4e00-\u9fff]/);

    await click(button('QC report'));
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Pass with Reservations');
    expect(dialog.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

describe('W50 role quickstart bar on HomePage', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('shows role-matched quickstart bar, dispatches mist:xiaozhu-prompt, links role manual, and persists dismissal per account:workspace', async () => {
    seam.session = {
      ...seam.session,
      user: { id: 'fin-1', displayName: '财务同事', role: 'finance' },
      hasPermission: () => true,
    };
    const events: Array<{ prompt: string; autoExecute: boolean }> = [];
    const onPrompt = (event: Event) => {
      events.push((event as CustomEvent<{ prompt: string; autoExecute: boolean }>).detail);
    };
    window.addEventListener('mist:xiaozhu-prompt', onPrompt);
    try {
      render();
      const bar = host.querySelector<HTMLElement>('[data-home-role-quickstart="finance"]');
      expect(bar).toBeTruthy();
      expect(bar?.textContent).toContain('财务工作台上手');
      const manualLink = bar?.querySelector<HTMLAnchorElement>('a[href*="#role-finance"]');
      expect(manualLink?.textContent).toContain('岗位手册');

      await click(button('登记银行到账', bar!));
      expect(events).toEqual([
        { prompt: '带我打开财务管理登记银行到账弹窗，准备按银行水单填写入账信息并停在保存前让我核对', autoExecute: true },
      ]);

      await click(bar!.querySelector<HTMLButtonElement>('button[aria-label="关闭岗位快捷上手"]')!);
      expect(host.querySelector('[data-home-role-quickstart]')).toBeNull();
      expect(localStorage.getItem('bambook.mist.home-role-quickstart-dismissed:fin-1:workspace-one')).toBe('1');

      // Re-mount in the same account:workspace stays dismissed
      act(() => root!.unmount());
      host.remove();
      render();
      expect(host.querySelector('[data-home-role-quickstart]')).toBeNull();

      // Switching workspace shows it again
      seam.value = { ...seam.value, workspace: { ...seam.value.workspace, id: 'workspace-two' } };
      await act(async () => paint());
      expect(host.querySelector('[data-home-role-quickstart="finance"]')).toBeTruthy();
    } finally {
      window.removeEventListener('mist:xiaozhu-prompt', onPrompt);
    }
  });

  it('hides Xiaozhu prompt buttons when user lacks ai:chat permission while keeping manual link', () => {
    seam.session = {
      ...seam.session,
      user: { id: 'log-1', displayName: '船务同事', role: 'logistics' },
      hasPermission: (perm: string) => perm !== 'ai:chat',
    };
    render();
    const bar = host.querySelector<HTMLElement>('[data-home-role-quickstart="logistics"]');
    expect(bar).toBeTruthy();
    expect(bar?.textContent).toContain('后勤单证上手');
    expect(bar?.textContent).not.toContain('协同出运计划');
    expect(bar?.querySelector('a[href*="#role-logistics"]')).toBeTruthy();
  });

  it('W59A: renders sales_manager and qc Day-1 quickstart presets aligned with actual 6-role permissions', () => {
    seam.session = {
      ...seam.session,
      user: { id: 'mgr-1', displayName: '部门主管', roleIds: ['role-sales-manager'] },
      hasPermission: () => true,
    };
    render();
    const mgrBar = host.querySelector<HTMLElement>('[data-home-role-quickstart="sales_manager"]');
    expect(mgrBar?.textContent).toContain('部门主管上手');
    expect(mgrBar?.textContent).toContain('打开待我审批');
    expect(mgrBar?.textContent).toContain('查风险与放行');
    expect(mgrBar?.querySelector('a[href*="#role-sales_manager"]')).toBeTruthy();

    act(() => root!.unmount());
    host.remove();
    seam.session = {
      ...seam.session,
      user: { id: 'qc-1', displayName: '质检专员', roleIds: ['role-qc'] },
      hasPermission: () => true,
    };
    render();
    const qcBar = host.querySelector<HTMLElement>('[data-home-role-quickstart="qc"]');
    expect(qcBar?.textContent).toContain('QC 质检上手');
    expect(qcBar?.textContent).toContain('填产前样评审');
    expect(qcBar?.textContent).toContain('登记尾期质检');
    expect(qcBar?.textContent).not.toContain('报大货进度');
    expect(qcBar?.querySelector('a[href*="#role-qc"]')).toBeTruthy();
  });

  it('W58: aligns Day-1 ManualLink to size="sm", anchors close button in header, and renders en-US labels and prompts cleanly', async () => {
    seam.session = {
      ...seam.session,
      user: { id: 'fin-en', displayName: 'Finance User', role: 'finance' },
      hasPermission: () => true,
    };
    const events: Array<{ prompt: string; autoExecute: boolean }> = [];
    const onPrompt = (event: Event) => {
      events.push((event as CustomEvent<{ prompt: string; autoExecute: boolean }>).detail);
    };
    window.addEventListener('mist:xiaozhu-prompt', onPrompt);
    try {
      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      render();
      const bar = host.querySelector<HTMLElement>('[data-home-role-quickstart="finance"]')!;
      expect(bar).toBeTruthy();
      expect(bar.textContent).toContain('Finance quickstart');
      expect(bar.textContent).not.toMatch(/[\u4e00-\u9fff]/);
      const manualLink = bar.querySelector<HTMLAnchorElement>('a[href*="#role-finance"]')!;
      expect(manualLink.getAttribute('data-size')).toBe('sm');
      expect(manualLink.textContent).toContain('Role guide');
      const closeBtn = bar.querySelector<HTMLButtonElement>('.home-role-quickstart-close')!;
      expect(closeBtn).toBeTruthy();
      expect(closeBtn.getAttribute('aria-label')).toBe('Dismiss role quickstart');

      await click(button('Record bank receipt', bar));
      expect(events).toHaveLength(1);
      expect(events[0].prompt).not.toMatch(/[\u4e00-\u9fff]/);
      expect(events[0].autoExecute).toBe(true);
    } finally {
      window.removeEventListener('mist:xiaozhu-prompt', onPrompt);
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });
});

describe('W72-Fix-C HomePage hardening', () => {
  it('survives malformed invoice.open values (float tails, negatives, NaN, Infinity, unsafe ints) without crashing', () => {
    const base = seam.value.state.invoices[0];
    seam.value.state.invoices = [
      { ...base, id: 'inv-valid', code: 'INV-OK', currency: 'USD', amount: 10, open: 10 },
      { ...base, id: 'inv-tail', code: 'INV-TAIL', currency: 'USD', amount: 10.12345, open: 10.12345 },
      { ...base, id: 'inv-float', code: 'INV-FLOAT', currency: 'USD', amount: 0.3, open: 0.1 + 0.2 },
      { ...base, id: 'inv-neg', code: 'INV-NEG', currency: 'USD', amount: -5, open: -5 },
      { ...base, id: 'inv-nan', code: 'INV-NAN', currency: 'USD', amount: NaN, open: NaN },
      { ...base, id: 'inv-inf', code: 'INV-INF', currency: 'USD', amount: Infinity, open: Infinity },
      { ...base, id: 'inv-huge', code: 'INV-HUGE', currency: 'USD', amount: 1e16, open: 1e16 },
    ];
    expect(() => render()).not.toThrow();
    const receivables = host.querySelectorAll('.mist-stat')[3];
    expect(receivables.textContent).toContain('20.42');
    expect(receivables.textContent).toContain('USD');
  });

  it('passes live expectedRevision on task.complete and preserves done state via manageable lookup when switching tasks', async () => {
    const key = businessToday();
    const state = createMistState(ctx(), 'empty');
    state.tasks = [
      { id: 'task-open', title: '待办A', due: key, done: false, kind: 'personal', target: { view: 'cockpit' }, assigneeIds: ['owner'] },
      { id: 'task-done', title: '已办B', due: key, done: true, kind: 'personal', target: { view: 'cockpit' }, assigneeIds: ['owner'] },
    ];
    seam.value.state = state;
    seam.value.workspace = { ...seam.value.workspace, revision: 5 };
    render();
    await click(button('管理任务'));
    const dialog = host.querySelector('[role="dialog"]')!;
    const select = dialog.querySelector('select')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'task-done');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
    await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    await click(button('保存状态', dialog));
    expect(seam.value.run).toHaveBeenCalledWith(
      { type: 'task.complete', payload: { id: 'task-done', done: false } },
      { expectedRevision: 5 },
    );
  });

  it('handles non-Error rejection when opening an original Agent task notice and hides other users personal calendar events', async () => {
    const key = businessToday();
    seam.value.state.calendar = [
      { id: 'ev-mine', title: '我的私人日程', date: key, time: '10:00', note: '', ownerId: 'owner' },
      { id: 'ev-other', title: '他人私人日程', date: key, time: '11:00', note: '', ownerId: 'someone-else' },
      { id: 'ev-shared', title: '共享日程', date: key, time: '12:00', note: '' },
    ];
    seam.value.state.notifications = [];
    const notice = { id: 'agent-task:t1:k1', taskId: 't1', key: 'b'.repeat(64), title: 'Agent提醒', detail: '待处理', at: '2026-11-01T00:00:00Z', readAt: null, category: 'general', target: { view: 'assistant', id: 't1', section: 'tasks' } };
    seam.value.agentTaskNotices = { items: [notice], read: vi.fn(async () => {}) };
    go.mockImplementationOnce(() => { throw 'raw-go-failure'; });
    render();
    expect(host.textContent).toContain('我的私人日程');
    expect(host.textContent).toContain('共享日程');
    expect(host.textContent).not.toContain('他人私人日程');
    const entry = [...host.querySelectorAll<HTMLButtonElement>('.mist-brief button')].find(b => b.textContent?.includes('Agent提醒'))!;
    expect(entry).toBeTruthy();
    await click(entry);
    expect(document.body.textContent).toContain('raw-go-failure');
  });

  it('removes the window focus listener and clears the clock interval on unmount', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const clearSpy = vi.spyOn(window, 'clearInterval');
    try {
      render();
      const focusHandler = addSpy.mock.calls.find(([type]) => type === 'focus')?.[1];
      expect(focusHandler).toBeTypeOf('function');
      act(() => root!.unmount());
      root = undefined;
      expect(removeSpy).toHaveBeenCalledWith('focus', focusHandler);
      expect(clearSpy).toHaveBeenCalled();
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });
});

it('W115: displays supervision requester and note inside the task status dialog in both zh-CN and en-US', async () => {
  const key = businessToday();
  const state = createMistState(ctx(), 'empty');
  state.tasks = [
    {
      id: 'task-sup',
      title: '督办：核对出货安排',
      due: key,
      done: false,
      kind: 'supervision',
      target: { view: 'orders/detail', id: 'ord-1' },
      assigneeIds: ['owner'],
      nudge: { byId: 'mgr-1', by: '周敏', at: '2026-12-19T02:00:00Z', note: '客户周五前需要答复' },
    } as any,
  ];
  seam.value.state = state;
  render();
  await click(button('管理任务'));
  const dialog = host.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('发起人');
  expect(dialog.textContent).toContain('周敏');
  expect(dialog.textContent).toContain('说明');
  expect(dialog.textContent).toContain('客户周五前需要答复');

  const prevLocale = localStorage.getItem('bambook.device.locale');
  await ensureEnglishCatalogue();
  act(() => { setInterfaceLanguage('en-US'); });
  try {
    act(paint);
    const enDialog = host.querySelector('[role="dialog"]')!;
    const labels = [...enDialog.querySelectorAll('.mist-kv dt, .mist-kv-k')].map(el => el.textContent?.trim() ?? '');
    expect(labels).toContain('Requested by');
    expect(labels).toContain('Description');
    for (const label of labels) expect(/[\u4e00-\u9fff]/.test(label)).toBe(false);
    expect(enDialog.textContent).toContain('周敏');
    expect(enDialog.textContent).toContain('客户周五前需要答复');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    if (prevLocale === null) localStorage.removeItem('bambook.device.locale');
    else localStorage.setItem('bambook.device.locale', prevLocale);
  }
});

it('W115: omits dangling labels, avoids leaking byId, trims values and deduplicates matching task.note in task status dialog', async () => {
  const key = businessToday();
  const state = createMistState(ctx(), 'empty');
  state.tasks = [
    { id: 'sup-no-nudge', title: '督办：无详情', due: key, done: false, kind: 'supervision', target: { view: 'orders/detail', id: 'ord-1' }, assigneeIds: ['owner'] } as any,
    { id: 'sup-byid-only', title: '督办：仅编号', due: key, done: false, kind: 'supervision', target: { view: 'orders/detail', id: 'ord-2' }, assigneeIds: ['owner'], nudge: { byId: 'secret-mgr-id', by: '   ', note: '  \n ' } } as any,
    { id: 'sup-dup-note', title: '督办：重复备注', due: key, done: false, kind: 'supervision', note: '保持一致的备注', target: { view: 'orders/detail', id: 'ord-3' }, assigneeIds: ['owner'], nudge: { byId: 'mgr-2', by: '  林涛  ', note: '  保持一致的备注  ' } } as any,
  ];
  seam.value.state = state;
  render();
  await click(button('管理任务'));
  const dialog = host.querySelector('[role="dialog"]')!;
  const select = dialog.querySelector('select')!;
  const pick = async (id: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, id);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const kvLabels = () => [...dialog.querySelectorAll('.mist-kv dt, .mist-kv-k')].map(el => el.textContent?.trim() ?? '');

  await pick('sup-no-nudge');
  expect(kvLabels()).toEqual(['期限']);
  expect(dialog.textContent).not.toContain('undefined');

  await pick('sup-byid-only');
  expect(kvLabels()).toEqual(['期限']);
  expect(dialog.textContent).not.toContain('secret-mgr-id');
  expect(dialog.textContent).not.toContain('undefined');

  await pick('sup-dup-note');
  expect(kvLabels()).toEqual(['期限', '发起人', '备注']);
  expect(kvLabels()).not.toContain('说明');
  expect(dialog.textContent).toContain('林涛');
  expect(dialog.textContent).toContain('保持一致的备注');
});

it('W122: guards HeroFocus dev and task row code lookup by target.view and formats eyebrow from UTC noon', () => {
  const key = businessToday();
  const state = createMistState(ctx(), 'empty');
  state.devs = [{ id: 'shared-id', code: 'DEV-COLLIDE', name: '误配开发案', customer: '开发客户', state: '打样中', stage: 1, currentVersionId: 'v-1', fileIds: [], img: 'coat', goal: '' } as any];
  state.versions = [{ id: 'v-1', devId: 'shared-id', label: 'V1', fileIds: [], qc: null } as any];
  state.orders = [{ id: 'shared-id', code: 'SO-REAL', customer: '真实客户', state: '生产中', progress: 0, amount: 100, currency: 'USD', due: key, ownerId: 'owner', owner: '当前员工', type: 'garment', season: 'AW26', createdAt: '2026-10-01T00:00:00Z' } as any];
  state.tasks = [{ id: 't-ord', title: '跟进真实订单', due: key, done: false, kind: 'general', target: { view: 'orders/detail', id: 'shared-id' }, assigneeIds: ['owner'] } as any];
  seam.value.state = state;
  render();
  const heroText = host.querySelector('.mist-hero')?.textContent ?? '';
  expect(heroText).toContain('跟进真实订单');
  expect(heroText).not.toContain('误配开发案');
  expect(heroText).not.toContain('DEV-COLLIDE');
  const taskMeta = host.querySelector('.mist-task')?.textContent ?? '';
  expect(taskMeta).toContain('SO-REAL');
  expect(taskMeta).not.toContain('DEV-COLLIDE');
  const expectedDateLabel = new Date(`${key}T12:00:00Z`).toLocaleDateString('zh-CN', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
  expect(host.querySelector('.mist-page-head')?.textContent).toContain(expectedDateLabel);
});

it('W122-R2: keeps weekDays accurate across leap-year/year boundaries and recomputes visibleCalendar on language switch', async () => {
  const cases: Array<{ instant: string; expectedLabel: string; expectedWeekStartDay: string; expectedWeekEndDay: string }> = [
    { instant: '2024-02-29T16:30:00.000Z', expectedLabel: '2024年3月1日星期五', expectedWeekStartDay: '26', expectedWeekEndDay: '3' },
    { instant: '2026-12-31T15:30:00.000Z', expectedLabel: '2026年12月31日星期四', expectedWeekStartDay: '28', expectedWeekEndDay: '3' },
  ];
  const { bindBusinessClock } = await import('../runtime/businessClock');
  try {
    for (const c of cases) {
      bindBusinessClock({ mode: 'fixed', at: c.instant, timezone: 'Asia/Shanghai' });
      const state = createMistState(ctx(), 'empty');
      state.settings.businessClock = { mode: 'fixed', at: c.instant, timezone: 'Asia/Shanghai' };
      seam.value.state = state;
      render();
      expect(host.querySelector('.mist-page-head')?.textContent).toContain(c.expectedLabel);
      const dayNums = [...host.querySelectorAll('.mist-week button b')].map(el => el.textContent?.trim());
      expect(dayNums[0]).toBe(c.expectedWeekStartDay);
      expect(dayNums[6]).toBe(c.expectedWeekEndDay);
      act(() => root!.unmount());
      host.remove();
    }

    // Dynamic language switch must recompute visibleCalendar memo (show title)
    const today = '2026-10-15';
    bindBusinessClock({ mode: 'fixed', at: '2026-10-15T04:00:00.000Z', timezone: 'Asia/Shanghai' });
    const state = createMistState(ctx(), 'empty');
    state.settings.businessClock = { mode: 'fixed', at: '2026-10-15T04:00:00.000Z', timezone: 'Asia/Shanghai' };
    state.market.shows = [{ id: 'sh-lang', name: 'PV Paris', startDate: today, endDate: '2026-10-17', location: 'Paris', status: 'Planned' } as any];
    seam.value.state = state;
    render();
    expect(host.textContent).toContain('展会 · PV Paris（至 2026-10-17）');

    await act(async () => {
      await ensureEnglishCatalogue();
      setInterfaceLanguage('en-US');
    });
    expect(host.textContent).toContain(new Date(`${today}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }));
    expect(host.querySelector('.mist-agenda')?.textContent).toContain('PV Paris');
    // Switching back restores zh-CN calendar title cleanly
    act(() => { setInterfaceLanguage('zh-CN'); });
    expect(host.querySelector('.mist-agenda')?.textContent).toContain('展会 · PV Paris（至 2026-10-17）');
  } finally {
    bindBusinessClock(undefined);
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

describe('W2-C P0-1 & P1-4 HomePage manual button & full-page quickstart cards', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('P0-1: clicking empty-brief manual button opens the manual cleanly without SyntheticEvent crash', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      const emptyState = createMistState(ctx(), 'empty');
      emptyState.events = [];
      emptyState.notifications = [];
      seam.value = { ...seam.value, state: emptyState, dailyBrief: undefined };
      seam.session = {
        ...seam.session,
        user: { id: 'u-empty-1', displayName: '新同事', roles: ['sales'] },
        hasPermission: () => true,
      };
      render();
      const briefEl = host.querySelector<HTMLElement>('.mist-brief')!;
      expect(briefEl.textContent).toContain('使用手册与岗位上手');
      const clickable = [...briefEl.querySelectorAll<HTMLButtonElement>('button')]
        .find(el => el.textContent?.includes('使用手册与岗位上手'))!;
      expect(clickable).toBeTruthy();
      await click(clickable);
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(String(openSpy.mock.calls[0][0])).toContain('/manual/#role-sales');
      expect(String(openSpy.mock.calls[0][0])).not.toContain('[object');
    } finally {
      openSpy.mockRestore();
    }
  });

  it('P1-4: routes cross-table summary quickstart cards to full-page Xiaozhu and omits fake 10,000 USD drill text', async () => {
    const cases: Array<{ role: string; user: Record<string, unknown>; fullButtons: string[]; drawerButton?: string }> = [
      { role: 'sales_manager', user: { id: 'mgr-q', displayName: '主管', roleIds: ['role-sales-manager'] }, fullButtons: ['查风险与放行', '看本组进度'], drawerButton: '打开待我审批' },
      { role: 'qc', user: { id: 'qc-q', displayName: '质检', roleIds: ['role-qc'] }, fullButtons: ['查待检验任务'], drawerButton: '填产前样评审' },
      { role: 'logistics', user: { id: 'log-q', displayName: '船务', role: 'logistics' }, fullButtons: ['核对报关单证'], drawerButton: '协同出运计划' },
      { role: 'finance', user: { id: 'fin-q', displayName: '财务', role: 'finance' }, fullButtons: ['查逾期应收'], drawerButton: '登记银行到账' },
      { role: 'admin', user: { id: 'adm-q', displayName: '管理员', roles: ['admin'] }, fullButtons: ['看经营汇总'], drawerButton: '打开待我审批' },
    ];
    const events: Array<{ prompt: string; autoExecute: boolean; mode?: string }> = [];
    const onPrompt = (event: Event) => {
      events.push((event as CustomEvent<{ prompt: string; autoExecute: boolean; mode?: string }>).detail);
    };
    window.addEventListener('mist:xiaozhu-prompt', onPrompt);
    try {
      for (const item of cases) {
        events.length = 0;
        seam.session = { ...seam.session, user: item.user, hasPermission: () => true };
        render();
        const bar = host.querySelector<HTMLElement>(`[data-home-role-quickstart="${item.role}"]`)!;
        expect(bar, item.role).toBeTruthy();
        for (const label of item.fullButtons) {
          events.length = 0;
          await click(button(label, bar));
          expect(events, `${item.role}:${label}`).toHaveLength(1);
          expect(events[0].autoExecute, `${item.role}:${label}`).toBe(false);
          expect(events[0].mode, `${item.role}:${label}`).toBe('full');
          expect(events[0].prompt).not.toContain('10,000 USD');
        }
        if (item.drawerButton) {
          events.length = 0;
          await click(button(item.drawerButton, bar));
          expect(events, `${item.role}:${item.drawerButton}`).toHaveLength(1);
          expect(events[0].autoExecute, `${item.role}:${item.drawerButton}`).toBe(true);
          expect(events[0].mode, `${item.role}:${item.drawerButton}`).toBeUndefined();
          expect(events[0].prompt).not.toContain('10,000 USD');
        }
        act(() => root!.unmount());
        host.remove();
      }
    } finally {
      window.removeEventListener('mist:xiaozhu-prompt', onPrompt);
    }
  });

  it('W4-B P1-4: keeps daily brief refresh button visible and disabled during cooldown with cooldownUntil tooltip', () => {
    const refresh = vi.fn(async () => undefined);
    seam.value = {
      ...seam.value,
      dailyBrief: {
        brief: {
          date: '2026-12-22',
          locale: 'zh-CN',
          source: 'ai',
          headline: '今日重点平稳推进',
          items: [{ strong: '重点跟进', text: '核对本周出运计划', urgency: 'normal' }],
          generatedAt: '2026-12-22T01:00:00.000Z',
          cooldownUntil: '2026-12-22T01:15:00.000Z',
        },
        generating: false,
        refreshing: false,
        canRefresh: false,
        suggestionsEnabled: true,
        refresh,
      },
    };
    seam.session = { ...seam.session, hasPermission: () => true };
    render();
    const refreshBtn = host.querySelector<HTMLButtonElement>('button[aria-label="刷新简报"]');
    expect(refreshBtn).not.toBeNull();
    expect(refreshBtn!.disabled).toBe(true);
    expect(refreshBtn!.title).toContain('后可再次刷新');
    expect(refreshBtn!.title).toMatch(/\d{2}:\d{2}/);
  });

  it('W5-B: dynamically matches the single primary header button to role/permissions and decouples quickstart from ai:chat', async () => {
    const roleCases: Array<{
      role: string;
      user: Record<string, unknown>;
      expectedLabel: string;
      expectedView: string;
    }> = [
      { role: 'admin', user: { id: 'adm-h', displayName: '管理员', roles: ['admin'] }, expectedLabel: '审批与放行', expectedView: 'approvals' },
      { role: 'sales_manager', user: { id: 'mgr-h', displayName: '主管', roleIds: ['role-sales-manager'] }, expectedLabel: '审批与放行', expectedView: 'approvals' },
      { role: 'finance', user: { id: 'fin-h', displayName: '财务', role: 'finance' }, expectedLabel: '财务管理', expectedView: 'payment-vouchers' },
      { role: 'logistics', user: { id: 'log-h', displayName: '后勤', role: 'logistics' }, expectedLabel: '货运与出运', expectedView: 'shipments' },
      { role: 'qc', user: { id: 'qc-h', displayName: '质检', roleIds: ['role-qc'] }, expectedLabel: 'QC 工作台', expectedView: 'qc-workbench' },
      { role: 'sales', user: { id: 'sal-h', displayName: '业务', role: 'sales' }, expectedLabel: '新建订单', expectedView: 'orders/new' },
    ];
    for (const item of roleCases) {
      go.mockReset();
      seam.session = { ...seam.session, user: item.user, hasPermission: () => true, canAccessView: () => true };
      render();
      const primaries = Array.from(host.querySelectorAll<HTMLButtonElement>('.mist-page-head button[data-variant="primary"]'));
      expect(primaries, item.role).toHaveLength(1);
      expect(primaries[0].textContent?.trim(), item.role).toBe(item.expectedLabel);
      await click(primaries[0]);
      expect(go, item.role).toHaveBeenCalledWith(item.expectedView);
      act(() => root!.unmount());
      host.remove();
    }

    // Without ai:chat, logistics quickstart still exposes direct page shortcuts (without AI prompt buttons)
    go.mockReset();
    seam.session = {
      ...seam.session,
      user: { id: 'log-no-ai', displayName: '船务', role: 'logistics' },
      hasPermission: (perm: string) => perm !== 'ai:chat',
      canAccessView: () => true,
    };
    render();
    const logBar = host.querySelector<HTMLElement>('[data-home-role-quickstart="logistics"]')!;
    expect(logBar.textContent).not.toContain('协同出运计划');
    expect(logBar.textContent).toContain('出运计划');
    await click(button('出运计划', logBar));
    expect(go).toHaveBeenCalledWith('shipments', undefined, { section: 'plans' });
    act(() => root!.unmount());
    host.remove();

    // Sales quickstart first item defaults to neutral「新建销售订单」and adapts to single businessAttributes
    seam.session = {
      ...seam.session,
      user: { id: 'sal-neutral', displayName: '综合业务', role: 'sales', businessAttributes: ['fabric', 'garment'] },
      hasPermission: () => true,
      canAccessView: () => true,
    };
    render();
    expect(host.querySelector('[data-home-role-quickstart="sales"]')?.textContent).toContain('新建销售订单');
    act(() => root!.unmount());
    host.remove();

    seam.session = {
      ...seam.session,
      user: { id: 'sal-fabric', displayName: '面料业务', role: 'sales', businessAttributes: ['fabric'] },
      hasPermission: () => true,
      canAccessView: () => true,
    };
    render();
    expect(host.querySelector('[data-home-role-quickstart="sales"]')?.textContent).toContain('新建面料订单');
  });
});
