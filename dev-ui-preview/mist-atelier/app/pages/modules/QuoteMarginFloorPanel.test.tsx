// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { MARKET_PAGES } from './MarketPages';
import { Nav } from '../../nav';

const bridge = vi.hoisted(() => ({ current: null as any, perms: new Set<string>() }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current }));
vi.mock('../../runtime/auth', () => { const useMistSession = () => ({ user: { id: 'u', displayName: '总领导' }, hasPermission: (p: string) => bridge.perms.has(p), hasRole: () => false, canAccessView: () => true }); return { useMistSession, useOptionalMistSession: useMistSession }; });
import { QuoteMarginFloorPanel } from './QuoteMarginFloorPanel';
import { PricingParamsPanel } from './PricingParamsPanel';
let host: HTMLDivElement, root: Root | undefined, state: MistState;
let seq = 0; const ctx: MistContext = { id: () => 'mf-' + (++seq), actorName: '总领导', now: '2026-10-14T02:00:00.000Z' };
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-14T04:00:00Z'));
  state = createMistState(ctx, 'demo'); bridge.perms = new Set(['pricing:read', 'pricing:admin', 'quotations:write', 'quotations:read', 'sensitive:profit']);
  bridge.current = { state, run: vi.fn(async () => ({ result: { id: 'f1' } })), error: '', refresh: vi.fn(), loading: false, saving: false, pending: null, upload: vi.fn() };
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; host?.remove(); vi.useRealTimers(); });
async function render(node: React.ReactNode) { host = document.createElement('div'); document.body.append(host); root = createRoot(host); await act(async () => root!.render(<MistRoot><ToastProvider>{node}</ToastProvider></MistRoot>)); }
const el = (label: string) => host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
async function fill(label: string, value: string) { const e = el(label); await act(async () => { const proto = e.tagName === 'SELECT' ? HTMLSelectElement.prototype : e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(e, value); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }); }
const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement;

describe('BB-QUO-3 定价参数 · 报价底价线', () => {
  it('管理层可按板块保存新版本，命令带最低毛利率、生效日与原因', async () => {
    await render(<QuoteMarginFloorPanel />);
    expect(host.querySelector('[data-floor-current="garment"]')?.textContent).toBe('未设置');
    expect(button('保存新版本').disabled).toBe(true);
    await fill('最低毛利率', '15'); await fill('底价线调整原因', '季度定价会');
    expect(button('保存新版本').disabled).toBe(false);
    await act(async () => button('保存新版本').click());
    expect(bridge.current.run).toHaveBeenCalledWith({ type: 'market.marginFloor.set', payload: { family: 'garment', minMarginPercent: '15', effectiveFrom: '2026-10-14', reason: '季度定价会' } });
  });
  it('非管理层只读：按钮禁用并写明原因，仍可看当前参数与版本', async () => {
    bridge.perms.delete('pricing:admin');
    state.market.marginFloors = [{ id: 'f', family: 'garment', version: 1, minMarginPercent: '15', effectiveFrom: '2026-10-01', reason: '定价会', createdAt: '2026-10-01T00:00:00.000Z', createdBy: '总领导', createdById: 'boss' }];
    await render(<QuoteMarginFloorPanel />);
    expect(button('保存新版本').disabled).toBe(true);
    expect(host.querySelector('[data-floor-reason]')?.textContent).toBe('仅管理层（定价管理权限）可修改最低毛利率');
    expect(host.querySelector('[data-floor-current="garment"]')?.textContent).toBe('15%');
    expect(el('最低毛利率').disabled).toBe(true);
  });
  it('生效日早于今天时禁用保存并说明不追溯', async () => {
    await render(<QuoteMarginFloorPanel />);
    await fill('最低毛利率', '10'); await fill('底价线调整原因', 'x'); await fill('底价线生效日', '2026-10-01');
    expect(button('保存新版本').disabled).toBe(true);
    expect(host.querySelector('[data-floor-reason]')?.textContent).toContain('不追溯');
  });
  it('报价详情标出低于冻结底价线的条目，并说明须审批', async () => {
    const q = state.market.quotations.find(x => x.code === 'QT-26-004')!; q.approval = null; q.requiresApproval = false;
    q.lines = q.lines.map((l, i) => i === 0 ? { ...l, price: '100.00', cost: '88.00', costBasis: 'product', marginFloor: { id: 'f', family: 'fabric', version: 1, minMarginPercent: '15', effectiveFrom: '2026-10-01' } } : { ...l, price: '10.00', cost: '1.00', costBasis: 'product' });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host); const Page = MARKET_PAGES.quotations;
    await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'quotations', id: q.id, detail: 'full' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>));
    expect(host.querySelector('[data-margin-floor-breach]')?.textContent).toBe('低于最低毛利率 15%（V1）');
    expect(host.textContent).toContain('须先审批');
  });
  it('W87: QuoteMarginFloorPanel guards double-click synchronously and drops stale error across A->B->A workspace switch', async () => {
    let rejectRun!: (e: Error) => void;
    bridge.current = { ...bridge.current, workspace: { id: 'space-a' }, run: vi.fn(() => new Promise((_, r) => { rejectRun = r; })) };
    await render(<QuoteMarginFloorPanel />);
    await fill('最低毛利率', '18');
    await fill('底价线调整原因', '公司A季度调价');
    const saveBtn = button('保存新版本');
    await act(async () => { saveBtn.click(); saveBtn.click(); });
    expect(bridge.current.run).toHaveBeenCalledTimes(1);
    expect(button('保存新版本').disabled).toBe(true);
    expect(el('最低毛利率').disabled).toBe(true);

    bridge.current = { ...bridge.current, workspace: { id: 'space-b' } };
    await act(async () => root!.render(<MistRoot><ToastProvider><QuoteMarginFloorPanel /></ToastProvider></MistRoot>));
    expect(el('最低毛利率').value).toBe('');
    expect(el('底价线调整原因').value).toBe('');

    bridge.current = { ...bridge.current, workspace: { id: 'space-a' } };
    await act(async () => root!.render(<MistRoot><ToastProvider><QuoteMarginFloorPanel /></ToastProvider></MistRoot>));
    await act(async () => rejectRun(new Error('公司A旧错误')));
    expect(host.textContent).not.toContain('公司A旧错误');
    expect(el('最低毛利率').value).toBe('');
  });
  it('W87: PricingParamsPanel guards double-click synchronously and drops stale error across A->B->A workspace switch', async () => {
    let rejectRun!: (e: Error) => void;
    bridge.current = { ...bridge.current, workspace: { id: 'space-a' }, run: vi.fn(() => new Promise((_, r) => { rejectRun = r; })) };
    await render(<PricingParamsPanel />);
    await fill('标准成本加成率', '20');
    await fill('标准佣金率', '2');
    await fill('参数调整原因', '公司A标准调整');
    const saveBtn = button('保存参数版本');
    await act(async () => { saveBtn.click(); saveBtn.click(); });
    expect(bridge.current.run).toHaveBeenCalledTimes(1);
    expect(button('保存参数版本').disabled).toBe(true);
    expect(el('标准成本加成率').disabled).toBe(true);

    bridge.current = { ...bridge.current, workspace: { id: 'space-b' } };
    await act(async () => root!.render(<MistRoot><ToastProvider><PricingParamsPanel /></ToastProvider></MistRoot>));
    expect(el('标准成本加成率').value).toBe('');
    expect(el('参数调整原因').value).toBe('');

    bridge.current = { ...bridge.current, workspace: { id: 'space-a' } };
    await act(async () => root!.render(<MistRoot><ToastProvider><PricingParamsPanel /></ToastProvider></MistRoot>));
    await act(async () => rejectRun(new Error('公司A旧参数错误')));
    expect(host.textContent).not.toContain('公司A旧参数错误');
    expect(el('标准成本加成率').value).toBe('');
  });

  it('W147: QuoteMarginFloorPanel dirty-locks expectedRevision (incl. 0), retries original on failure, re-syncs when reverted, and enforces monotonic/consumed', async () => {
    const rerender = () => act(async () => root!.render(<MistRoot><ToastProvider><QuoteMarginFloorPanel /></ToastProvider></MistRoot>));
    bridge.current = {
      ...bridge.current,
      workspace: { id: 'ws-mf', revision: 0 },
      run: vi.fn()
        .mockRejectedValueOnce(new Error('409 conflict'))
        .mockResolvedValueOnce({ revision: 3, result: { id: 'f1' } })
        .mockResolvedValueOnce({ result: { id: 'f2' } })
        .mockResolvedValueOnce({ result: { id: 'f3' } })
        .mockResolvedValueOnce({ revision: 7, result: { id: 'f4' } }),
    };
    await render(<QuoteMarginFloorPanel />);

    // Dirty at rev 0 -> background advances to 5 -> still sends 0
    await fill('最低毛利率', '15');
    await fill('底价线调整原因', '初稿');
    bridge.current = { ...bridge.current, workspace: { id: 'ws-mf', revision: 5 } };
    await rerender();
    await act(async () => button('保存新版本').click());
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.marginFloor.set', payload: { family: 'garment', minMarginPercent: '15', effectiveFrom: '2026-10-14', reason: '初稿' } },
      { expectedRevision: 0 },
    );
    // Failure keeps form dirty and retries with 0
    await act(async () => button('保存新版本').click());
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.marginFloor.set', payload: { family: 'garment', minMarginPercent: '15', effectiveFrom: '2026-10-14', reason: '初稿' } },
      { expectedRevision: 0 },
    );

    // Monotonic ack: receipt returned 3 while prop regresses to 1 -> next edit locks at 3
    bridge.current = { ...bridge.current, workspace: { id: 'ws-mf', revision: 1 } };
    await rerender();
    await fill('最低毛利率', '16');
    await fill('底价线调整原因', '二稿');
    await act(async () => button('保存新版本').click());
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.marginFloor.set', payload: { family: 'garment', minMarginPercent: '16', effectiveFrom: '2026-10-14', reason: '二稿' } },
      { expectedRevision: 3 },
    );

    // Last call returned no revision -> consumed 3 suppresses stale <= 3 (single-arg)
    bridge.current = { ...bridge.current, workspace: { id: 'ws-mf', revision: 3 } };
    await rerender();
    await fill('最低毛利率', '17');
    await fill('底价线调整原因', '三稿');
    await act(async () => button('保存新版本').click());
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

    // Revert to clean then advance strictly to 4 -> clears consumed and re-syncs to 4
    await fill('最低毛利率', '18');
    await fill('最低毛利率', '');
    bridge.current = { ...bridge.current, workspace: { id: 'ws-mf', revision: 4 } };
    await rerender();
    await fill('最低毛利率', '18');
    await fill('底价线调整原因', '四稿');
    bridge.current = { ...bridge.current, workspace: { id: 'ws-mf', revision: 8 } };
    await rerender();
    await act(async () => button('保存新版本').click());
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.marginFloor.set', payload: { family: 'garment', minMarginPercent: '18', effectiveFrom: '2026-10-14', reason: '四稿' } },
      { expectedRevision: 4 },
    );
  });

  it('W147: PricingParamsPanel dirty-locks expectedRevision (incl. 0), retries original on failure, re-syncs when reverted, enforces monotonic/in-flight 12 vs 10 & consumed, and handles legacy mocks', async () => {
    const rerender = () => act(async () => root!.render(<MistRoot><ToastProvider><PricingParamsPanel /></ToastProvider></MistRoot>));
    let resolveInFlight!: (v: unknown) => void;
    bridge.current = {
      ...bridge.current,
      workspace: { id: 'ws-pp', revision: 0 },
      run: vi.fn()
        .mockRejectedValueOnce(new Error('409 conflict'))
        .mockResolvedValueOnce({ revision: 10, result: { id: 'p1' } })
        .mockImplementationOnce(() => new Promise(res => { resolveInFlight = res; }))
        .mockResolvedValueOnce({ result: { id: 'p3' } })
        .mockResolvedValueOnce({ result: { id: 'p4' } })
        .mockResolvedValueOnce({ revision: 16, result: { id: 'p5' } }),
    };
    await render(<PricingParamsPanel />);

    // 1) Dirty at rev 0 -> background advances to 6 -> still sends 0; failure keeps dirty & retries with 0
    await fill('标准成本加成率', '20');
    await fill('参数调整原因', '初稿');
    bridge.current = { ...bridge.current, workspace: { id: 'ws-pp', revision: 6 } };
    await rerender();
    await act(async () => button('保存参数版本').click());
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.pricingParams.set', payload: { family: 'garment', profitMargin: '20', commissionRate: '0', effectiveFrom: '2026-10-14', reason: '初稿' } },
      { expectedRevision: 0 },
    );
    await act(async () => button('保存参数版本').click());
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.pricingParams.set', payload: { family: 'garment', profitMargin: '20', commissionRate: '0', effectiveFrom: '2026-10-14', reason: '初稿' } },
      { expectedRevision: 0 },
    );

    // 2) Receipt returned 10 while workspace.revision lags at 9 -> next edit locks monotonic 10
    bridge.current = { ...bridge.current, workspace: { id: 'ws-pp', revision: 9 } };
    await rerender();
    await fill('标准成本加成率', '21');
    await fill('参数调整原因', '二稿');
    await act(async () => button('保存参数版本').click());
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.pricingParams.set', payload: { family: 'garment', profitMargin: '21', commissionRate: '0', effectiveFrom: '2026-10-14', reason: '二稿' } },
      { expectedRevision: 10 },
    );
    // In-flight workspace advances to 12 while stale receipt returns 10 -> must NOT regress below 12
    bridge.current = { ...bridge.current, workspace: { id: 'ws-pp', revision: 12 } };
    await rerender();
    await act(async () => { resolveInFlight({ revision: 10, result: { id: 'p2' } }); });

    // 3) Next edit sees 12 (not regressed 10); receipt omits revision -> consumed 12 suppresses stale <= 12
    await fill('标准成本加成率', '22');
    await fill('参数调整原因', '三稿');
    await act(async () => button('保存参数版本').click());
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.pricingParams.set', payload: { family: 'garment', profitMargin: '22', commissionRate: '0', effectiveFrom: '2026-10-14', reason: '三稿' } },
      { expectedRevision: 12 },
    );
    await fill('标准成本加成率', '23');
    await fill('参数调整原因', '四稿');
    await act(async () => button('保存参数版本').click());
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

    // 4) Revert to clean -> clears consumed when strictly > 12 (13) -> locks 13
    await fill('标准成本加成率', '24');
    await fill('标准成本加成率', '');
    bridge.current = { ...bridge.current, workspace: { id: 'ws-pp', revision: 13 } };
    await rerender();
    await fill('标准成本加成率', '24');
    await fill('参数调整原因', '五稿');
    bridge.current = { ...bridge.current, workspace: { id: 'ws-pp', revision: 15 } };
    await rerender();
    await act(async () => button('保存参数版本').click());
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'platform.pricingParams.set', payload: { family: 'garment', profitMargin: '24', commissionRate: '0', effectiveFrom: '2026-10-14', reason: '五稿' } },
      { expectedRevision: 13 },
    );

    // 5) Legacy mock without revision sends single-arg call
    bridge.current = { ...bridge.current, workspace: { id: 'ws-pp-legacy' } };
    bridge.current.run.mockResolvedValueOnce({ result: { id: 'p5' } });
    await rerender();
    await fill('标准成本加成率', '25');
    await fill('参数调整原因', '旧版');
    await act(async () => button('保存参数版本').click());
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);
  });

  it.each([
    {
      name: 'PricingParamsPanel',
      renderNode: () => <PricingParamsPanel />,
      field: '标准成本加成率',
      reasonField: '参数调整原因',
      val: '19',
      saveLabel: '保存参数版本',
    },
    {
      name: 'QuoteMarginFloorPanel',
      renderNode: () => <QuoteMarginFloorPanel />,
      field: '最低毛利率',
      reasonField: '底价线调整原因',
      val: '16',
      saveLabel: '保存新版本',
    },
  ])('W152: $name guards dirty navigation, retains on failure, releases on revert/save/scope-switch, and re-arms on edit', async (item) => {
    const navSpy = vi.fn();
    function Guarded() {
      const controller = usePageNavigationController();
      return (
        <MistRoot>
          <ToastProvider>
            <PageNavigationGuardContext.Provider value={controller.register}>
              <button onClick={() => controller.attempt(() => navSpy('leave'))}>离开测试</button>
              {item.renderNode()}
            </PageNavigationGuardContext.Provider>
          </ToastProvider>
        </MistRoot>
      );
    }
    bridge.current = { ...bridge.current, workspace: { id: 'ws-guard-a', revision: 1 }, run: vi.fn() };
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    const draw = () => act(async () => root!.render(<Guarded />));
    await draw();

    // Clean leave
    await act(async () => button('离开测试').click());
    expect(navSpy).toHaveBeenCalledTimes(1);

    // Dirty -> revert -> clean leave
    await fill(item.field, item.val);
    await fill(item.field, '');
    await act(async () => button('离开测试').click());
    expect(navSpy).toHaveBeenCalledTimes(2);

    // Dirty -> intercept -> stay keeps value
    await fill(item.field, item.val);
    await fill(item.reasonField, '季度调整');
    await act(async () => button('离开测试').click());
    expect(navSpy).toHaveBeenCalledTimes(2);
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('离开此页面？');
    await act(async () => button('继续编辑').click());
    expect(el(item.field).value).toBe(item.val);

    // Failed save keeps guard active
    bridge.current.run.mockRejectedValueOnce(new Error('后端拒收'));
    await act(async () => button(item.saveLabel).click());
    await act(async () => button('离开测试').click());
    expect(navSpy).toHaveBeenCalledTimes(2);
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('离开此页面？');
    await act(async () => button('继续编辑').click());

    // Successful save releases guard immediately
    bridge.current.run.mockResolvedValueOnce({ revision: 2, result: { id: 'saved' } });
    await act(async () => button(item.saveLabel).click());
    await act(async () => button('离开测试').click());
    expect(navSpy).toHaveBeenCalledTimes(3);

    // Edit again re-arms guard; discard proceeds
    await fill(item.field, '22');
    await act(async () => button('离开测试').click());
    expect(navSpy).toHaveBeenCalledTimes(3);
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('离开此页面？');
    await act(async () => button('放弃更改离开').click());
    expect(navSpy).toHaveBeenCalledTimes(4);

    // Workspace switch releases an actively armed guard
    await act(async () => root!.unmount());
    root = createRoot(host);
    await draw();
    await fill(item.field, '25');
    await act(async () => button('离开测试').click());
    expect(navSpy).toHaveBeenCalledTimes(4);
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('离开此页面？');
    await act(async () => button('继续编辑').click());
    bridge.current = { ...bridge.current, workspace: { id: 'ws-guard-b', revision: 0 } };
    await draw();
    await act(async () => button('离开测试').click());
    expect(navSpy).toHaveBeenCalledTimes(5);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });
});
