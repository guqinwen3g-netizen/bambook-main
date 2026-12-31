// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM_PAGES } from './PlatformPages';
import { Nav } from '../../nav';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { riskSignals, type RiskRecord } from '../../../../../server/src/shared/mistRisk';

const bridge = vi.hoisted(() => ({ current: null as any, perms: null as string[] | null, user: { id: 'demo-buyer', displayName: '沈禾' } }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current, useOptionalMistWorkspace: () => bridge.current ?? undefined }));
vi.mock('../../runtime/auth', () => { const useMistSession = () => ({ user: bridge.user, hasPermission: (p: string) => bridge.perms === null || bridge.perms.includes(p), hasRole: () => false, canAccessView: () => true }); return { useMistSession, useOptionalMistSession: useMistSession }; });
let host: HTMLDivElement, root: Root | undefined, state: MistState; const go = vi.fn();
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; go.mockReset(); bridge.perms = null; bridge.user = { id: 'demo-buyer', displayName: '沈禾' };
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-14T04:00:00Z'));
  let n = 0; const ctx: MistContext = { id: () => `r-test-${++n}`, actorName: '演示', now: '2026-10-14T02:00:00.000Z' };
  state = createMistState(ctx, 'demo');
  bridge.current = { state, run: vi.fn(async () => ({ result: { id: 'saved' } })), error: '', refresh: vi.fn(), loading: false, saving: false, pending: null, upload: vi.fn() };
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; host?.remove(); vi.useRealTimers(); });
it.each([true,false])('keeps unread risk data distinct from a real absence of warnings (loading %s)',async loading=>{
 const original=bridge.current.state;bridge.current={...bridge.current,state:null,loading,error:loading?'':'读取失败'};await mount(undefined,'signals','list');expect(host.textContent).toContain(loading?'正在读取风险数据':'风险数据未读取');expect(host.querySelector('[data-risk-summary]')).toBeNull();expect(host.querySelector('[role="table"]')).toBeNull();expect([...host.querySelectorAll('button')].some(b=>b.textContent==='导出'||b.textContent==='手工登记')).toBe(false);
 bridge.current={...bridge.current,state:original,loading:false,error:''};const Page=PLATFORM_PAGES.risks;await act(async()=>root!.render(<Nav.Provider value={{route:{view:'risks',section:'signals'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><Page/></Nav.Provider>));expect(host.querySelector('[data-risk-summary]')).not.toBeNull();expect(host.textContent).not.toContain('风险数据未读取');expect(bridge.current.run).not.toHaveBeenCalled();
});
async function mount(id?: string, section?: string, mode: 'full' | 'list' = id ? 'full' : 'list') { const detail = mode === 'full' ? mode : undefined; host = document.createElement('div'); document.body.append(host); root = createRoot(host); const Page = PLATFORM_PAGES.risks; await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'risks', id, section, detail }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>)); }
/** 读列表页（预览模式）上的内容后回到完整详情页。 */
async function inList<T>(id: string | undefined, section: string | undefined, read: () => T) { await act(async () => root!.unmount()); host.remove(); await mount(id, section, 'list'); const value = read(); await act(async () => root!.unmount()); host.remove(); await mount(id, section); return value; }
const button = (label: string, scope: ParentNode = document.body) => [...scope.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
async function click(b: HTMLButtonElement | undefined) { expect(b).toBeTruthy(); await act(async () => b!.click()); }
async function type(label: string, value: string) { const c = document.body.querySelector(`[role="dialog"] [aria-label="${label}"]`) as HTMLTextAreaElement; expect(c, label).toBeTruthy(); await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(c, value); c.dispatchEvent(new Event('input', { bubbles: true })); }); }
const risk = (state_: string) => state.platform!.risks.find(r => r.state === state_)!;
const row = (text: string) => [...host.querySelectorAll<HTMLElement>('[role="row"][tabindex]')].find(r => r.textContent?.includes(text));

/** 汇总栏某项的数值（SummaryBar：<small>标签</small><div class=mist-sumbar-big>值</div>）。 */
const summaryValue = (label: string) => [...host.querySelectorAll('[data-risk-summary] .mist-sumbar > div')].find(d => d.querySelector('small')?.textContent === label)?.querySelector('.mist-sumbar-big')?.textContent;
const detail = (id: string) => host.querySelector(`[data-risk-detail="${id}"]`)!;
/** 直接放一条订单来源的风险（不经种子），用于分级与负责人场景。 */
/** owner 为来源订单负责人姓名；ownerId 为服务端绑定的负责人账号（缺省为空，即旧资料未绑定）。 */
function orderRisk(patch: Partial<RiskRecord>, owner?: string, ownerId?: string): RiskRecord {
  const o = state.orders[0]; if (owner) o.owner = owner; if (ownerId) o.ownerId = ownerId; else if (owner) delete o.ownerId;
  const r: RiskRecord = { id: 'risk-x', orderId: o.id, title: '订单交期风险', level: 'warning', basis: '工厂回复晚 3 天', owner: o.owner, state: 'InProgress', resolution: '', createdAt: '2026-10-13T02:00:00.000Z', type: 'delivery', source: { kind: 'order', id: o.id, label: o.code }, createdBy: o.owner, acknowledgedAt: '2026-10-13T03:00:00.000Z', plan: '夜班追回', escalations: [], ...patch };
  state.platform!.risks.unshift(r); return r;
}

it('keeps the active risk editor above the detail surface when the viewport narrows',async()=>{
 const original=window.matchMedia,listeners=new Set<()=>void>(),media={matches:false,addEventListener:(_type:string,fn:()=>void)=>listeners.add(fn),removeEventListener:(_type:string,fn:()=>void)=>listeners.delete(fn)};Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:()=>media});
 try{const record=orderRisk({id:'risk-layer',state:'Open'});await mount(record.id,'ledger','list');await click([...host.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='手工登记'));const editor=document.querySelector('[role="dialog"]');expect(editor).toBeTruthy();expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);await act(async()=>{media.matches=true;listeners.forEach(fn=>fn());});expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);expect(document.querySelector('[role="dialog"]')).toBe(editor);expect(bridge.current.run).not.toHaveBeenCalled();}finally{Object.defineProperty(window,'matchMedia',{configurable:true,writable:true,value:original});}
});
it.each([false,true])('uses bound customer account IDs in the manual source picker while preserving unrestricted risk handlers (risk write %s)',async unrestricted=>{
 bridge.perms=unrestricted?['risk:read','risk:write','relations:read']:['risk:read','orders:write','relations:read','relations:write'];state.orders[0].ownerId=bridge.user.id;state.orders[0].owner=bridge.user.displayName;
 state.customers=[{id:'my-customer',name:'本人客户',ownerId:bridge.user.id,owner:bridge.user.displayName},{id:'same-name-other-owner',name:'同名另一账号客户',ownerId:'different-account',owner:bridge.user.displayName},{id:'display-as-id',name:'姓名碰撞的另一账号客户',ownerId:bridge.user.displayName,owner:'其他人'},{id:'unbound-owner',name:'未绑定客户',owner:bridge.user.displayName}]as any;
 await mount(undefined,'signals','list');await click([...host.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent==='手工登记'));const kind=document.body.querySelector('select[aria-label="来源类型"]')as HTMLSelectElement;expect(kind).toBeTruthy();await act(async()=>{kind.value='customer';kind.dispatchEvent(new Event('change',{bubbles:true}));});const customers=document.body.querySelector('select[aria-label="来源客户"]')as HTMLSelectElement;expect(customers).toBeTruthy();const ids=[...customers.options].map(o=>o.value).filter(Boolean).sort();expect(ids).toEqual(unrestricted?['display-as-id','my-customer','same-name-other-owner','unbound-owner']:['my-customer']);expect(bridge.current.run).not.toHaveBeenCalled();
});

describe('风险管理与合规', () => {
  it('预警页：汇总、已登记的预警显示负责人；未登记预警可带来源登记', async () => {
    await mount();
    const summary = host.querySelector('[data-risk-summary]')!.textContent!;
    expect(summary).toContain('未登记预警'); expect(summary).toContain('待审批申请');
    const cert = risk('Open'); expect(row(cert.title)!.textContent).toContain('沈禾');
    const free = riskSignals(state, '2026-10-14').find(s => !state.platform!.risks.some(r => r.signalKey === s.key))!;
    expect(free).toBeTruthy();
    await act(async () => row(free.title)!.click()); expect(host.querySelector('aside.mist-preview')!.textContent).toContain(free.title); await click(button('打开预警详情')); expect(go).toHaveBeenLastCalledWith('risks', free.key, { section: undefined, detail: 'full' }); await act(async () => root!.unmount()); host.remove(); await mount(free.key, 'signals');
    const d = host.querySelector(`[data-signal-detail="${free.key}"]`)!;
    expect(d.textContent).toContain(free.basis);
    await click(button('打开原记录', d)); expect(go).toHaveBeenCalled();
    await click(button('登记风险', d));
    const dialog = document.body.querySelector('[role="dialog"]')!; expect((dialog.querySelector('[aria-label="风险标题"]') as HTMLInputElement).value).toBe(free.title);
    await click(button('登记', dialog as HTMLElement));
    expect(bridge.current.run).toHaveBeenCalledWith({ type: 'platform.risk.save', payload: expect.objectContaining({ signalKey: free.key, type: free.type, source: { kind: free.source.kind, id: free.source.id }, owner: '沈禾' }) });
  });
  it('台账预览只显示摘要，打开风险详情进入独立详情页，返回风险台账', async () => {
    const r = risk('Open'); await mount(r.id, 'ledger', 'list');
    const preview = host.querySelector('aside.mist-preview')!;
    expect(preview.textContent).toContain(r.title); expect(preview.querySelector('[data-risk-detail]')).toBeNull();
    await click(button('打开风险详情')); expect(go).toHaveBeenLastCalledWith('risks', r.id, { section: 'ledger', detail: 'full' });
    await act(async () => root!.unmount()); host.remove(); await mount(r.id, 'ledger');
    expect(host.querySelector(`[data-list-detail-page] [data-risk-detail="${r.id}"]`)).not.toBeNull(); expect(host.querySelector('[role="row"]')).toBeNull();
    await click(button('返回风险台账')); expect(go).toHaveBeenLastCalledWith('risks', r.id, { section: 'ledger' }, { keepScroll: true });
  });
  it('统一审批中的申请：显示申请事项与部门主管，风险页不直接答复，可去审批中心', async () => {
    const r = risk('Escalated'); await mount(r.id);
    const d = detail(r.id);
    expect(d.textContent).toContain('待部门主管审批 · 带风险放行'); expect(d.textContent).toContain('分两期付清');
    expect(button('批准', d)).toBeUndefined(); expect(button('驳回', d)).toBeUndefined();
    expect(button('撤回申请', d)).toBeUndefined();
    await click(button('到审批中心', d)); expect(go).toHaveBeenCalledWith('approvals');
  });
  it('申请人可撤回自己的申请', async () => {
    bridge.user = { id: 'demo-finance', displayName: '林舒' };
    const r = risk('Escalated'); await mount(r.id);
    await click(button('撤回申请', detail(r.id))); await type('撤回原因', '客户已付清');
    await click(button('撤回', document.body.querySelector('[role="dialog"]') as HTMLElement));
    expect(bridge.current.run).toHaveBeenCalledWith({ type: 'platform.risk.withdraw', payload: { id: r.id, escalationId: r.escalations![0].id, reason: '客户已付清' } });
  });
  it('转交后的当前负责人（非申请人）可见撤回申请；降权或无关角色不可见', async () => {
    bridge.user = { id: 'new-owner', displayName: '赵新' };
    bridge.perms = ['risk:read', 'orders:write'];
    const r = orderRisk({
      id: 'risk-owner-withdraw',
      state: 'Escalated',
      owner: '赵新',
      ownerId: 'new-owner',
      escalations: [{
        id: 'esc-transfer',
        approver: '部门主管',
        reason: '原申请人发起豁免',
        requestedBy: '林舒',
        requesterId: 'demo-finance',
        requestedAt: '2026-10-13T04:00:00.000Z',
        decision: 'pending',
        decisionNote: '',
        decidedBy: '',
        decidedAt: '',
        action: 'waive',
        reviewerIds: ['demo-manager'],
      }],
    }, '赵新', 'new-owner');
    await mount(r.id);
    await click(button('撤回申请', detail(r.id)));
    await type('撤回原因', '新负责人改为直接推进');
    await click(button('撤回', document.body.querySelector('[role="dialog"]') as HTMLElement));
    expect(bridge.current.run).toHaveBeenCalledWith({ type: 'platform.risk.withdraw', payload: { id: r.id, escalationId: 'esc-transfer', reason: '新负责人改为直接推进' } });

    await act(async () => root!.unmount()); host.remove();
    bridge.perms = ['risk:read'];
    await mount(r.id);
    expect(button('撤回申请', detail(r.id))).toBeUndefined();

    await act(async () => root!.unmount()); host.remove();
    bridge.perms = null;
    bridge.user = { id: 'unrelated-user', displayName: '旁观者' };
    await mount(r.id);
    expect(button('撤回申请', detail(r.id))).toBeUndefined();

    // 已闭环收费索样单独立客户发票移交后：前后端共用 riskHandleBlocker
    await act(async () => root!.unmount()); host.remove();
    state.customers.push({ id: 'cust-handover', name: '交接客户', code: 'CH', country: '', city: '', industry: '', owner: '新客户负责', ownerId: 'cust-new', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' });
    state.sampleRequests = [...(state.sampleRequests || []), { id: 'sr-handover', code: 'SR-H', requester: '原申请人', requesterId: 'sr-old', state: 'closed' } as any];
    state.invoices.push({ id: 'inv-handover', code: 'INV-H', orderId: '', order: '', customer: '交接客户', customerId: 'cust-handover', sampleRequestId: 'sr-handover', due: '2026-09-01', amount: 100, open: 100, currency: 'USD' } as any);
    const handoverRisk: RiskRecord = {
      id: 'risk-sr-handover', orderId: '', title: '样品费逾期移交', level: 'warning', basis: '逾期', owner: '新客户负责', ownerId: 'cust-new',
      state: 'Escalated', resolution: '', createdAt: '2026-10-01T00:00:00.000Z', type: 'credit',
      source: { kind: 'invoice', id: 'inv-handover', label: 'INV-H · 交接客户' },
      escalations: [{ id: 'esc-sr-h', approver: '部门主管', reason: '申请豁免', requestedBy: '原申请人', requesterId: 'sr-old', requestedAt: '2026-10-02T00:00:00.000Z', decision: 'pending', decisionNote: '', decidedBy: '', decidedAt: '', action: 'waive', reviewerIds: ['demo-manager'] }],
    };
    state.platform!.risks.unshift(handoverRisk);

    bridge.perms = ['risk:read', 'relations:read', 'relations:write'];
    bridge.user = { id: 'cust-new', displayName: '新客户负责' };
    await mount(handoverRisk.id);
    expect(button('撤回申请', detail(handoverRisk.id))).toBeTruthy();

    await act(async () => root!.unmount()); host.remove();
    bridge.user = { id: 'sr-old', displayName: '原申请人' };
    await mount(handoverRisk.id);
    expect(button('撤回申请', detail(handoverRisk.id))).toBeUndefined();
  });
  it('未制定处置方案时，相同禁用原因合并为单行提示且按钮保持禁用与 aria-describedby 关联', async () => {
    const highRisk = orderRisk({ id: 'risk-grouped-high', state: 'Acknowledged', level: 'critical', plan: undefined });
    await mount(highRisk.id);
    const dHigh = detail(highRisk.id);
    const reqBtn = button('申请审批', dHigh)!;
    const closeReqBtn = button('申请关闭', dHigh)!;
    expect(reqBtn.disabled).toBe(true);
    expect(closeReqBtn.disabled).toBe(true);
    const reasonsHigh = [...dHigh.querySelectorAll('[data-action-reasons] .mist-note')];
    expect(reasonsHigh).toHaveLength(1);
    expect(reasonsHigh[0].textContent).toBe('申请审批、申请关闭：先制定处置方案');
    expect(reasonsHigh[0].id).toBeTruthy();
    expect(reqBtn.getAttribute('aria-describedby')?.split(/\s+/)).toContain(reasonsHigh[0].id);
    expect(closeReqBtn.getAttribute('aria-describedby')?.split(/\s+/)).toContain(reasonsHigh[0].id);

    await act(async () => root!.unmount()); host.remove();
    const lowRisk = orderRisk({ id: 'risk-grouped-low', state: 'Acknowledged', level: 'warning', plan: undefined });
    await mount(lowRisk.id);
    const dLow = detail(lowRisk.id);
    expect(button('申请审批', dLow)!.disabled).toBe(true);
    expect(button('关闭风险', dLow)!.disabled).toBe(false);
    const reasonsLow = [...dLow.querySelectorAll('[data-action-reasons] .mist-note')];
    expect(reasonsLow).toHaveLength(1);
    expect(reasonsLow[0].textContent).toBe('申请审批：先制定处置方案');
  });
  it('只读的原申请人不能撤回风险审批申请',async()=>{
    bridge.user={id:'demo-finance',displayName:'林舒'};bridge.perms=['risk:read'];const r=risk('Escalated');await mount(r.id);
    expect(button('撤回申请',detail(r.id))).toBeUndefined();expect(bridge.current.run).not.toHaveBeenCalled();
  });
  it('审批只在审批中心办理：风险页不提供直接批准/驳回', async () => {
    const r = risk('Escalated'); await mount(r.id); const d = detail(r.id);
    expect(d.textContent).toContain('待部门主管审批');
    expect(button('到审批中心', d)).toBeDefined();
    expect(button('批准', d)).toBeUndefined(); expect(button('驳回', d)).toBeUndefined();
  });
  it('已关闭风险只读回看：审批记录（申请事项）与关闭依据', async () => {
    const r = risk('Resolved'); await mount(r.id);
    const d = detail(r.id);
    expect(d.textContent).toContain('已批准'); expect(d.textContent).toContain('其他受控授权'); expect(d.textContent).toContain('关闭依据'); expect(d.textContent).toContain(r.resolution);
    expect(button('关闭风险', d)).toBeUndefined(); expect(button('申请审批', d)).toBeUndefined();
  });
  it('高风险（严重）不能直接关闭：改为申请关闭，提交给部门主管', async () => {
    const r = orderRisk({ level: 'critical' }); await mount(r.id);
    const d = detail(r.id);
    expect(d.textContent).toContain('高风险'); expect(button('关闭风险', d)).toBeUndefined();
    await click(button('申请关闭', d));
    const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
    expect((dialog.querySelector('[aria-label="申请事项"]') as HTMLSelectElement).value).toBe('close');
    expect(dialog.textContent).toContain(r.title); expect(dialog.querySelector('[aria-label="审批人"]')).toBeNull();
    await type('依据与申请范围', '工厂已补产，客户确认新交期');
    await click(button('提交审批', dialog));
    expect(bridge.current.run).toHaveBeenCalledWith({ type: 'platform.risk.escalate', payload: { id: r.id, action: 'close', reason: '工厂已补产，客户确认新交期' } });
  });
  it('登记等级低于当前预警等级时按当前等级处理', async () => {
    const r = risk('Open'); r.level = 'info'; r.state = 'InProgress'; r.plan = '更换认证供应商';
    const live = riskSignals(state, '2026-10-14').find(s => s.key === r.signalKey)!; expect(live.level).toBe('critical');
    await mount(r.id); const d = detail(r.id);
    expect(d.textContent).toContain('来源预警当前已升为严重'); expect(button('关闭风险', d)).toBeUndefined(); expect(button('申请关闭', d)).toBeTruthy();
  });
  it('低风险由处理人直接关闭', async () => {
    const r = orderRisk({ level: 'warning' }); await mount(r.id);
    const d = detail(r.id); expect(button('申请关闭', d)).toBeUndefined();
    await click(button('关闭风险', d)); await type('关闭依据', '工厂排期已确认');
    await click(button('确认关闭', document.body.querySelector('[role="dialog"]') as HTMLElement));
    expect(bridge.current.run).toHaveBeenCalledWith({ type: 'platform.risk.transition', payload: { id: r.id, state: 'Resolved', resolution: '工厂排期已确认' } });
  });
  it('业务员（订单写、无风险写）：只能处理本人订单上的风险', async () => {
    bridge.perms = ['risk:read', 'orders:write'];
    const mine = orderRisk({ id: 'risk-mine', state: 'Open', plan: undefined }, '沈禾', 'demo-buyer');
    await mount(mine.id);
    expect(host.textContent).not.toContain('你可以登记和推进');
    expect(button('接手', detail(mine.id))!.disabled).toBe(false);
    expect(await inList(mine.id, undefined, () => button('手工登记')!.disabled)).toBe(false);
    await act(async () => root!.unmount()); host.remove();
    // 同显示名（沈禾）但负责人绑定的是另一个账号：不能处理，也不能把该订单当作本人订单登记。
    state.orders[0].ownerId = 'demo-buyer-2'; state.orders.slice(1).forEach(o => { delete o.ownerId; }); await mount(mine.id);
    expect(button('接手', detail(mine.id))).toBeUndefined();expect(detail(mine.id).textContent).toContain(mine.title);
    expect(await inList(mine.id, undefined, () => button('手工登记')!.disabled)).toBe(true);
    await act(async () => root!.unmount()); host.remove();
    // 旧资料：负责人只有姓名、未绑定账号，即使与我同名也不按姓名认定。
    delete state.orders[0].ownerId; await mount(mine.id);
    expect(button('接手', detail(mine.id))).toBeUndefined();
    await act(async () => root!.unmount()); host.remove();
    state.orders[0].owner = '顾言'; state.orders[0].ownerId = 'demo-sales'; await mount(mine.id);
    expect(button('接手', detail(mine.id))).toBeUndefined();
    const cert = state.platform!.risks.find(r => r.source?.kind === 'supplier')!; await act(async () => root!.unmount()); host.remove(); await mount(cert.id);
    // 无 suppliers:read 时供应商名称已隐藏，只读预警正文仍可见且不能接手
    expect(detail(cert.id).textContent).toContain('BSCI 社会责任审核 已过期');
    expect(detail(cert.id).textContent).not.toContain('江南成衣');
    expect(button('接手',detail(cert.id))).toBeUndefined();
  });
  it('无处理权限时保留只读事实，隐藏写操作和权限教学', async () => {
    bridge.perms = ['risk:read']; const r = risk('Open'); await mount(r.id);
    expect(button('接手', detail(r.id))).toBeUndefined();expect(host.textContent).not.toContain('你的账号没有风险处理权限');
    expect(await inList(r.id, undefined, () => button('手工登记'))).toBeUndefined(); expect(host.textContent).toContain('只读查看');
  });
});

describe('风险审批与操作记录的日期口径', () => {
  it('同一审批事件跨 UTC 日界：风险详情、审批记录、操作记录都按北京时间显示同一天', async () => {
    // 北京时间 2026-10-17 01:30 = UTC 2026-10-16 17:30。
    const at = '2026-10-16T17:30:00.000Z';
    const r = orderRisk({ id: 'risk-tz', state: 'InProgress', acknowledgedAt: at, escalations: [{ id: 'esc-tz', approver: '部门主管', reason: '夜班加工费', requestedBy: '沈禾', requestedAt: at, decision: 'approved', decisionNote: '同意', decidedBy: '周敏', decidedAt: at, action: 'authorize', requesterId: 'demo-buyer', reviewerIds: ['demo-reviewer'] }] }, '沈禾', 'demo-buyer');
    state.events.unshift({ id: 'ev-tz', entityType: 'risk', entityId: r.id, at, actor: '周敏', text: '批准受控授权申请：同意', fileIds: [] });
    await mount(r.id);
    const text = detail(r.id).textContent!;
    expect(text).toContain('周敏 · 10/17'); expect(text).toContain('沈禾 · 10/17');
    expect(text).not.toContain('10/16');
    expect(text).toContain('2026/10/17');
  });
  it('关闭事件跨 UTC 日界与月界：短日期与“本月关闭”都按上海业务日归入 11 月', async () => {
    // 上海 2026-11-01 00:30 = UTC 2026-10-31 16:30；页面当前时间为上海 11-01 09:00。
    vi.setSystemTime(new Date('2026-11-01T01:00:00Z'));
    const at = '2026-10-31T16:30:00.000Z';
    const r = orderRisk({ id: 'risk-month', state: 'Resolved', resolution: '已追回', closedAt: at, closedBy: '周敏', disposition: 'closed' });
    // 上海 2026-10-31 23:30 关闭的仍属 10 月，不计入。
    orderRisk({ id: 'risk-oct', state: 'Resolved', resolution: '已追回', closedAt: '2026-10-31T15:30:00.000Z', closedBy: '周敏' });
    await mount(r.id, 'ledger');
    expect(await inList(r.id, 'ledger', () => summaryValue('本月关闭'))).toBe('1');
    const text = detail(r.id).textContent!;
    expect(text).toContain('周敏 · 11/01'); expect(text).not.toContain('10/31');
    expect(state.platform!.risks.find(x => x.id === r.id)!.closedAt).toBe(at); // 原始时间戳不改
  });
  it('月末反向边界：UTC 仍在 11/30、上海已是 12/01 的关闭不计入 11 月', async () => {
    vi.setSystemTime(new Date('2026-11-30T08:00:00Z')); // 上海 11-30 16:00
    const r = orderRisk({ id: 'risk-dec', state: 'Resolved', resolution: '已追回', closedAt: '2026-11-30T16:30:00.000Z', closedBy: '周敏' });
    await mount(r.id, 'ledger');
    expect(await inList(r.id, 'ledger', () => summaryValue('本月关闭'))).toBe('0');
    expect(detail(r.id).textContent).toContain('周敏 · 12/01');
  });

  it('带风险放行获批后展示出运直达按钮，并允许 0 订单或仅持客户权限者手工登记风险', async () => {
    const bound = orderRisk({ id: 'risk-rel-bound', release: { at: '2026-10-14T02:00:00.000Z', approvedBy: '周敏', note: '先放一票', shipmentId: 'shp-88', shipmentCode: 'SHP-088' } });
    await mount(bound.id, 'ledger');
    await click(button('打开出运单', detail(bound.id)));
    expect(go).toHaveBeenLastCalledWith('shipments', 'shp-88');

    await act(async () => root!.unmount()); host.remove();
    const unbound = orderRisk({ id: 'risk-rel-open', release: { at: '2026-10-14T02:00:00.000Z', approvedBy: '周敏', note: '批准放行一票' } });
    await mount(unbound.id, 'ledger');
    await click(button('前往出运办理', detail(unbound.id)));
    expect(go).toHaveBeenLastCalledWith('shipments', undefined);

    // 0 订单新公司 + 仅持客户写权限也可手工登记客户风险
    await act(async () => root!.unmount()); host.remove();
    bridge.perms = ['risk:read', 'relations:read', 'relations:write'];
    state.orders = [];
    state.customers = [{ id: 'cust-mine', name: '本人客户', ownerId: bridge.user.id, owner: bridge.user.displayName } as any];
    await mount(undefined, 'signals', 'list');
    const manualBtn = button('手工登记')!;
    expect(manualBtn).toBeTruthy();
    expect(manualBtn.disabled).toBe(false);
    await click(manualBtn);
    const kindSelect = document.body.querySelector('select[aria-label="来源类型"]') as HTMLSelectElement;
    expect(kindSelect.value).toBe('customer');
  });

  it('状态列多 Pill 采用 mist-row 排布，逾期日期带 mist-num', async () => {
    const lateRisk = orderRisk({ id: 'risk-late-due', title: '逾期交期测试', planDue: '2026-10-01', state: 'InProgress' });
    await mount(lateRisk.id, 'ledger', 'list');
    const r = row('逾期交期测试')!;
    expect(r).toBeTruthy();
    const pillRow = r.querySelector('.mist-row');
    expect(pillRow).not.toBeNull();
    expect(pillRow!.querySelectorAll('.mist-pill').length).toBe(2);
    const dueNum = r.querySelector('.mist-tone-warn .mist-num');
    expect(dueNum?.textContent).toBe('2026-10-01');
    const preview = host.querySelector('aside.mist-preview')!;
    expect(preview.querySelector('.mist-tone-bad .mist-num')?.textContent).toBe('2026-10-01');
  });

  it('筛选为空时展示一键清除筛选并恢复列表', async () => {
    state.platform!.risks = [];
    orderRisk({ id: 'risk-clear-1', title: '交期风险测试', state: 'Open' });
    await mount(undefined, 'ledger', 'list');
    await click(button('已关闭 0'));
    expect(host.textContent).toContain('没有符合筛选的风险');
    const clearBtn = button('清除筛选');
    expect(clearBtn).toBeTruthy();
    await click(clearBtn!);
    expect(row('交期风险测试')).toBeTruthy();
  });
});

describe('Wave 28 风险深链冷启动水合与筛选同步', () => {
  async function renderRoute(route: { view: string; id?: string; section?: string; detail?: string }) {
    const Page = PLATFORM_PAGES.risks;
    await act(async () =>
      root!.render(
        <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
          <Page />
        </Nav.Provider>,
      ),
    );
  }

  it('冷启动深链（view=risks&id=<openRiskId>）在 state 加载后自动切至风险台账并选中目标风险', async () => {
    const target = orderRisk({ id: 'risk-cold-open', title: '冷启动进行中风险', state: 'InProgress' });
    const loadedState = state;
    bridge.current = { ...bridge.current, state: null, loading: true };
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    await renderRoute({ view: 'risks', id: target.id });
    expect(host.textContent).toContain('正在读取风险数据');

    bridge.current = { ...bridge.current, state: loadedState, loading: false };
    await renderRoute({ view: 'risks', id: target.id });

    const ledgerTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.textContent?.includes('风险台账'));
    expect(ledgerTab?.getAttribute('aria-selected')).toBe('true');
    expect(row(target.title)).toBeTruthy();
    expect(host.querySelector('aside.mist-preview')?.textContent).toContain(target.title);
  });

  it('冷启动深链指向已关闭（Resolved）风险时自动切台账并切 ledgerFilter=all，且不覆盖后续手动切页签/筛选', async () => {
    const target = orderRisk({ id: 'risk-cold-resolved', title: '冷启动已关闭风险', state: 'Resolved', resolution: '客户已确认关闭', closedAt: '2026-10-13T05:00:00.000Z', closedBy: '周敏' });
    const loadedState = state;
    bridge.current = { ...bridge.current, state: null, loading: true };
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    await renderRoute({ view: 'risks', id: target.id });
    bridge.current = { ...bridge.current, state: loadedState, loading: false };
    await renderRoute({ view: 'risks', id: target.id });

    const ledgerTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.textContent?.includes('风险台账'));
    expect(ledgerTab?.getAttribute('aria-selected')).toBe('true');
    expect(row(target.title)).toBeTruthy();
    expect(host.querySelector('aside.mist-preview')?.textContent).toContain(target.title);

    // 手动切回「未关闭」筛选后，state 刷新不得强制改回「全部」
    const openFilterBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.startsWith('未关闭 '));
    await click(openFilterBtn);
    expect(row(target.title)).toBeUndefined();
    bridge.current = { ...bridge.current, state: structuredClone(loadedState) };
    await renderRoute({ view: 'risks', id: target.id });
    expect(row(target.title)).toBeUndefined();

    // 手动切到「预警」页签后，state 刷新不得强制跳回「风险台账」
    const signalsTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.textContent?.includes('预警'));
    await click(signalsTab);
    expect(signalsTab?.getAttribute('aria-selected')).toBe('true');
    bridge.current = { ...bridge.current, state: structuredClone(loadedState) };
    await renderRoute({ view: 'risks', id: target.id });
    expect(signalsTab?.getAttribute('aria-selected')).toBe('true');
  });

  it('显式 section=signals 时不被冷启动水合强制切走，且路由切到另一条已关闭风险时自动切为全部筛选', async () => {
    const openTarget = orderRisk({ id: 'risk-route-open', title: '未关闭目标', state: 'InProgress' });
    const resolvedTarget = orderRisk({ id: 'risk-route-resolved', title: '跨路由已关闭目标', state: 'Resolved', resolution: '核销完成', closedAt: '2026-10-13T05:00:00.000Z', closedBy: '周敏' });
    const loadedState = state;
    bridge.current = { ...bridge.current, state: null, loading: true };
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    await renderRoute({ view: 'risks', id: openTarget.id, section: 'signals' });
    bridge.current = { ...bridge.current, state: loadedState, loading: false };
    await renderRoute({ view: 'risks', id: openTarget.id, section: 'signals' });
    const signalsTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(t => t.textContent?.includes('预警'));
    expect(signalsTab?.getAttribute('aria-selected')).toBe('true');

    // 从未关闭风险深链切换到已关闭风险深链
    await renderRoute({ view: 'risks', id: openTarget.id });
    expect(row(openTarget.title)).toBeTruthy();
    await renderRoute({ view: 'risks', id: resolvedTarget.id });
    expect(row(resolvedTarget.title)).toBeTruthy();
    expect(host.querySelector('aside.mist-preview')?.textContent).toContain(resolvedTarget.title);
  });

  it('W147 Pack A: 风险登记/接手/方案/升级/撤回/关闭均捕获打开时刻 expectedRevision，支持失败重试、0 边界、单调推进、consumedRevision 防重放与 A->B->C 切换清理', async () => {
    const r = orderRisk({ id: 'risk-lock', title: '锁测试风险', state: 'Open', level: 'warning', ownerId: bridge.user.id, plan: '' });
    bridge.current = { ...bridge.current, workspace: { id: 'ws-r-1', revision: 0 } };
    await mount(r.id, 'ledger');

    // 1) 接手：打开时刻锁定 0 -> 后台推到 4 -> 失败保留原版本 0 重试
    await click(button('接手', detail(r.id)));
    const ackDlg = document.body.querySelector('[role="dialog"]')!;
    bridge.current = { ...bridge.current, workspace: { id: 'ws-r-1', revision: 4 } };
    await renderRoute({ view: 'risks', id: r.id, section: 'ledger', detail: 'full' });
    bridge.current.run.mockRejectedValueOnce(new Error('接手冲突'));
    await click(button('确认接手', ackDlg as HTMLElement));
    expect(ackDlg.textContent).toContain('接手冲突');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.risk.transition', payload: { id: r.id, state: 'Acknowledged', resolution: '' } },
      { expectedRevision: 0 },
    );
    bridge.current.run.mockResolvedValueOnce({ result: { id: r.id } });
    await click(button('确认接手', ackDlg as HTMLElement));
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.risk.transition', payload: { id: r.id, state: 'Acknowledged', resolution: '' } },
      { expectedRevision: 0 },
    );

    // 2) 制定方案：当前 rendered=4 (> consumed 0)，锁 4，回执推进到 10
    r.state = 'Acknowledged';
    await renderRoute({ view: 'risks', id: r.id, section: 'ledger', detail: 'full' });
    await click(button('制定处置方案', detail(r.id)));
    await type('处置方案', '加急追产');
    bridge.current.run.mockResolvedValueOnce({ revision: 10, result: { id: r.id } });
    await click(button('保存', document.body.querySelector('[role="dialog"]') as HTMLElement));
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.risk.plan', payload: { id: r.id, plan: '加急追产', planDue: '' } },
      { expectedRevision: 4 },
    );

    // 3) 关闭风险：prop 滞后为 6 -> 单调使用 ack 10；回执无 revision -> consumed=10
    r.state = 'InProgress';
    r.plan = '加急追产';
    bridge.current = { ...bridge.current, workspace: { id: 'ws-r-1', revision: 6 } };
    await renderRoute({ view: 'risks', id: r.id, section: 'ledger', detail: 'full' });
    await click(button('关闭风险', detail(r.id)));
    await type('关闭依据', '已追回交期');
    bridge.current.run.mockResolvedValueOnce({ result: { id: r.id } });
    await click(button('确认关闭', document.body.querySelector('[role="dialog"]') as HTMLElement));
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.risk.transition', payload: { id: r.id, state: 'Resolved', resolution: '已追回交期' } },
      { expectedRevision: 10 },
    );

    // 4) 申请审批：prop 仍为 6 (<= consumed 10) -> 单参调用
    await click(button('申请审批', detail(r.id)));
    await type('依据与申请范围', '申请临时放行');
    bridge.current.run.mockResolvedValueOnce({ revision: 12, result: { id: r.id } });
    await click(button('提交审批', document.body.querySelector('[role="dialog"]') as HTMLElement));
    expect(bridge.current.run.mock.calls.at(-1)).toEqual([
      { type: 'platform.risk.escalate', payload: { id: r.id, action: 'release', reason: '申请临时放行' } },
    ]);

    // 5) 撤回申请：ack=12
    r.escalations = [{ id: 'esc-1', action: 'release', reason: '申请临时放行', requestedBy: '沈禾', requesterId: bridge.user.id, requestedAt: '2026-10-14T02:00:00Z', approver: '主管', decision: 'pending', decidedBy: '', decidedAt: '', decisionNote: '' }];
    await renderRoute({ view: 'risks', id: r.id, section: 'ledger', detail: 'full' });
    await click(button('撤回申请', detail(r.id)));
    await type('撤回原因', '无需放行');
    bridge.current.run.mockResolvedValueOnce({ revision: 13, result: { id: r.id } });
    await click(button('撤回', document.body.querySelector('[role="dialog"]') as HTMLElement));
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.risk.withdraw', payload: { id: r.id, escalationId: 'esc-1', reason: '无需放行' } },
      { expectedRevision: 12 },
    );

    // 6) A -> B -> C 切作用域关闭弹窗并重置锁
    r.escalations = [];
    await renderRoute({ view: 'risks', id: r.id, section: 'ledger', detail: 'full' });
    await click(button('申请审批', detail(r.id)));
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    bridge.current = { ...bridge.current, workspace: { id: 'ws-r-b', revision: 2 } };
    await renderRoute({ view: 'risks', id: r.id, section: 'ledger', detail: 'full' });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    bridge.current = { ...bridge.current, workspace: { id: 'ws-r-c', revision: 5 } };
    await renderRoute({ view: 'risks', id: r.id, section: 'ledger', detail: 'full' });
    await click(button('关闭风险', detail(r.id)));
    await type('关闭依据', 'C空间关闭');
    bridge.current.run.mockResolvedValueOnce({ revision: 6, result: { id: r.id } });
    await click(button('确认关闭', document.body.querySelector('[role="dialog"]') as HTMLElement));
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.risk.transition', payload: { id: r.id, state: 'Resolved', resolution: 'C空间关闭' } },
      { expectedRevision: 5 },
    );
  });

  it('W5-C: preserves entity Select labels in manual risk dialog under en-US', async () => {
    const { ensureEnglishCatalogue, setInterfaceLanguage } = await import('../../../../../services/interfaceLanguage');
    state.orders = [{ id: 'ord-col', code: '保存', customerId: 'cust-col', customer: '状态', type: 'garment' } as any];
    state.customers = [{ id: 'cust-col', name: '状态', ownerId: bridge.user.id } as any];
    state.market.suppliers = [{ id: 'sup-col', name: '取消', status: 'active' } as any];
    try {
      await ensureEnglishCatalogue();
      setInterfaceLanguage('en-US');
      await mount(undefined, 'ledger', 'list');
      const manualBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Manual'))!;
      await click(manualBtn);
      const selects = [...document.body.querySelectorAll<HTMLSelectElement>('[role="dialog"] select')];
      const allTexts = selects.flatMap(s => [...s.options].map(o => o.textContent || ''));
      expect(allTexts.some(t => t.includes('保存') && t.includes('状态'))).toBe(true);
      expect(allTexts.some(t => t.includes('Save'))).toBe(false);
    } finally {
      act(() => setInterfaceLanguage('zh-CN'));
      localStorage.removeItem('bambook.device.locale');
    }
  });
});
