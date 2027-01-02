// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketingPage } from './MarketingModulePage';
import { Nav } from '../../nav';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';

const bridge = vi.hoisted(() => ({
  workspace: null as any,
  perms: new Set<string>(['marketing:read', 'marketing:write', 'relations:read', 'relations:write', 'products:write', 'emails:write', 'seasons:write']),
}));

vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    sessionKey: 'sess-mkt',
    user: { id: 'demo-mkt', displayName: '周市场' },
    hasPermission: (scope: string) => bridge.perms.has(scope),
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

let host: HTMLDivElement;
let root: Root | undefined;
let state: MistState;
const go = vi.fn();

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  go.mockReset();
  bridge.perms = new Set(['marketing:read', 'marketing:write', 'relations:read', 'relations:write', 'products:write', 'emails:write', 'seasons:write']);
  let n = 0;
  const ctx: MistContext = { id: () => `mk-${++n}`, actorName: '周市场', now: '2026-10-14T02:00:00.000Z' };
  state = createMistState(ctx, 'demo');
  bridge.workspace = {
    state,
    loading: false,
    saving: false,
    error: '',
    pending: null,
    pendingCreate: null,
    workspace: { id: 'ws-mkt', revision: 10 },
    refresh: vi.fn(async () => {}),
    run: vi.fn(async () => ({ revision: 11, result: { id: 'saved-1', fileId: 'pdf-file-1' } })),
    upload: vi.fn(),
    downloadFile: vi.fn(async () => {}),
    dismissError: vi.fn(),
  };
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

async function mount(route: { id?: string; section?: string; detail?: 'full' } = {}) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <Nav.Provider value={{ route: { view: 'marketing', ...route }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <MarketingPage />
      </Nav.Provider>,
    );
  });
}

describe('MarketingModulePage', () => {
  it('renders loading skeleton and error retry when workspace state is unread', async () => {
    bridge.workspace = { ...bridge.workspace, state: null, loading: true };
    await mount();
    expect(host.querySelector('[aria-busy="true"]')).toBeTruthy();

    await act(async () => root!.unmount());
    host.remove();
    bridge.workspace = { ...bridge.workspace, state: null, loading: false, error: '连接超时' };
    await mount();
    expect(host.textContent).toContain('连接超时');
    const retryBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('重试'))!;
    await act(async () => retryBtn.click());
    expect(bridge.workspace.refresh).toHaveBeenCalledOnce();
  });

  it('switches across campaigns, leads, and lookbooks tabs and enforces marketing:write permission on lookbooks', async () => {
    await mount({ section: 'lookbooks' });
    expect(host.textContent).toContain('营销推广');
    expect([...host.querySelectorAll('button')].some(b => b.textContent?.trim() === '新建')).toBe(true);

    // Without marketing:write, create button is hidden
    await act(async () => root!.unmount());
    host.remove();
    bridge.perms.delete('marketing:write');
    await mount({ section: 'lookbooks' });
    expect([...host.querySelectorAll('button')].some(b => b.textContent?.trim() === '新建')).toBe(false);

    // Clicking "全部线索" tab navigates to section: 'leads'
    const leadsTab = [...host.querySelectorAll('[role="tab"]')].find(t => t.textContent?.includes('全部线索')) as HTMLElement;
    expect(leadsTab).toBeTruthy();
    await act(async () => leadsTab.click());
    expect(go).toHaveBeenCalledWith('marketing', undefined, { section: 'leads' });
  });

  it('triggers lookbook status transition with expectedRevision and prepares PDF action on prepared lookbook', async () => {
    const lb = state.market.lookbooks[0];
    expect(lb).toBeTruthy();
    lb.status = 'Prepared';
    lb.preparedAt = '2026-10-14T01:00:00.000Z';
    await mount({ id: lb.id, section: 'lookbooks', detail: 'full' });

    const pdfBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('生成画册 PDF') || b.textContent?.includes('重新生成 PDF')) as HTMLButtonElement;
    expect(pdfBtn).toBeTruthy();
    expect(pdfBtn.disabled).toBe(false);
    await act(async () => pdfBtn.click());
    expect(bridge.workspace.run).toHaveBeenCalledWith(
      { type: 'market.lookbook.document', payload: { id: lb.id } },
      { expectedRevision: 10 },
    );
  });

  it('warns on unknown campaign parent in campaign-leads view and blocks creating orphan leads', async () => {
    await mount({ section: 'campaign-leads:non-existent-campaign' });
    expect(host.textContent).toContain('来源活动不存在');
    expect([...host.querySelectorAll('button')].some(b => b.textContent?.trim() === '新建')).toBe(false);
  });

  it('renders campaign leads, validates CRM conversion opportunity fields, and handles revision conflicts gracefully', async () => {
    const campaign = state.market.campaigns[0];
    expect(campaign).toBeTruthy();
    state.market.leads.unshift({
      id: 'lead-p5',
      source: 'campaign',
      parentId: campaign.id,
      name: '张采购',
      company: '未建档品牌方',
      email: 'buyer@example.invalid',
      phone: '13800000001',
      demand: 'AW27 羊绒大衣 500 件',
      customerId: '',
      followUpDate: '2026-10-10',
      estimatedValue: '50000',
      actualValue: '0',
      currency: 'USD',
      status: 'Qualified',
      note: '展位沟通记录',
      fileIds: [],
      createdAt: '2026-10-08T00:00:00.000Z',
      updatedAt: '2026-10-08T00:00:00.000Z',
    } as any);

    await mount({ id: 'lead-p5', section: `campaign-leads:${campaign.id}`, detail: 'full' });
    expect(host.textContent).toContain('张采购');
    expect(host.textContent).toContain('未建档品牌方');

    const convertBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '转入 CRM') as HTMLButtonElement;
    expect(convertBtn).toBeTruthy();
    expect(convertBtn.disabled).toBe(false);
    await act(async () => convertBtn.click());

    // Simulate revision conflict on convert submit
    bridge.workspace.run.mockRejectedValueOnce(Object.assign(new Error('资料版本已变化'), { code: 'REVISION_CONFLICT' }));
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog).toBeTruthy();
    const submitBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent?.trim() === '转入 CRM') as HTMLButtonElement;
    await act(async () => submitBtn.click());
    expect(bridge.workspace.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'market.lead.convertToCrm', payload: expect.objectContaining({ id: 'lead-p5' }) }),
      { expectedRevision: 10 },
    );
    expect(document.body.textContent).toContain('资料已刷新，请关闭后重新打开。');
  });
});
