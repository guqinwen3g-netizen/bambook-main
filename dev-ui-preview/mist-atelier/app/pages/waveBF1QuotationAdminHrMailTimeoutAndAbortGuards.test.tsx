// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { View } from '../../../../types';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { quotationCostingTarget } from '../../../../server/src/shared/mistQuotationCosting';
import { quotationHistorySource } from '../../../../server/src/shared/mistQuotationHistoryEvidence';
import { projectState } from '../../../../server/src/mist/access';

const mocks = vi.hoisted(() => ({
  perms: new Set<string>(['*']),
  roles: new Set<string>(),
  views: new Set<string>(),
  localMode: false,
  user: { id: 'u-1', displayName: '测试员', email: 'u1@demo.local', companyId: 'co-1' } as any,
  state: null as MistState | null,
  workspace: { id: 'ws-1', name: '演示公司', revision: 1, ownerId: 'owner-1', access: { role: 'member', canManageCompany: true, canManageMembers: false, companyLibrary: true, hidden: [] as any[] } } as any,
  route: { view: 'company-settings', section: undefined as string | undefined, id: undefined as string | undefined } as any,
  go: vi.fn(),
  run: vi.fn(async () => ({ revision: 2, result: {} })),
  readFile: vi.fn(async () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' })),
  mistApiRequest: vi.fn(async () => ({ receivers: [{ id: 'u-2', name: '接收人' }] })),
  listAccounts: vi.fn(async () => ({ users: [{ id: 'u-1', displayName: '成员甲', email: 'm1@demo.local', status: 'active', roleIds: ['role-sales'], roles: ['role-sales'], roleNames: ['业务员'], departmentId: null }], departments: [], capabilities: { canAppointInitialGeneralManager: false } })),
  listRoles: vi.fn(async () => ({ roles: [] })),
  teams: vi.fn(async () => ({ teams: [] })),
}));

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  const session = () => ({
    status: 'authenticated' as const,
    sessionKey: 'bf1-session',
    localMode: mocks.localMode,
    user: mocks.user,
    hasPermission: (...scopes: string[]) => mocks.perms.has('*') || scopes.some(s => mocks.perms.has(s)),
    hasRole: (...rs: string[]) => rs.some(r => mocks.roles.has(r)),
    canAccessView: (v: View) => mocks.views.has(String(v)),
    refresh: vi.fn(async () => undefined),
  });
  return {
    ...actual,
    useMistSession: session,
    useOptionalMistSession: session,
  };
});

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => ({
    state: mocks.state,
    workspace: mocks.workspace,
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    error: '',
    refresh: vi.fn(async () => undefined),
    recover: vi.fn(async () => undefined),
    run: mocks.run,
    readFile: mocks.readFile,
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
  }),
  mistApiRequest: (...args: any[]) => mocks.mistApiRequest(...args),
}));

vi.mock('../nav', () => ({
  useNav: () => ({ route: mocks.route, go: mocks.go }),
}));

vi.mock('../runtime/organization', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime/organization')>();
  return {
    ...actual,
    organizationApi: {
      ...actual.organizationApi,
      listAccounts: (...args: any[]) => mocks.listAccounts(...args),
      listRoles: (...args: any[]) => mocks.listRoles(...args),
      teams: (...args: any[]) => mocks.teams(...args),
    },
  };
});

vi.mock('./TeamScopesSection', () => ({
  TeamScopesSection: ({ initialTeamId }: { initialTeamId?: string }) => <div data-testid="team-scopes-section">小组范围:{initialTeamId || 'all'}</div>,
}));

import { QuotationHistoryEvidencePicker } from './modules/QuotationCostEvidence';
import { SettingsPage } from './SettingsPage';
import { AdminAccounts } from './modules/AdminAccounts';
import { WorkspaceMembers } from './WorkspaceMembers';
import { InternalDeliveryCreate } from './InternalDeliveryPanel';
import { CompanySealsSection } from './modules/CompanySeals';
import { MailReviewPanel } from './modules/MailReviewPanel';
import { canOpenCompanyAdmin, canOpenMistView } from '../routeAccess';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function mountEl(el: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => { root.render(<MistRoot><ToastProvider>{el}</ToastProvider></MistRoot>); });
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

function baseState(): MistState {
  const ctx: MistContext = { id: () => 'seed-bf1', actorName: '系统', now: '2026-12-29T08:00:00Z' };
  return createMistState(ctx, 'empty');
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.perms = new Set(['*']);
  mocks.roles = new Set();
  mocks.views = new Set(Object.values(View));
  mocks.localMode = false;
  mocks.user = { id: 'u-1', displayName: '测试员', email: 'u1@demo.local', companyId: 'co-1' };
  mocks.state = baseState();
  mocks.workspace = { id: 'ws-1', name: '演示公司', revision: 1, ownerId: 'owner-1', access: { role: 'member', canManageCompany: true, canManageMembers: false, companyLibrary: true, hidden: [] } };
  mocks.route = { view: 'company-settings', section: undefined, id: undefined };
  mocks.run = vi.fn(async () => ({ revision: 2, result: {} }));
  mocks.readFile = vi.fn(async () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }));
  mocks.mistApiRequest = vi.fn(async () => ({ receivers: [{ id: 'u-2', name: '接收人' }] }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('Wave BF1: quotation evidence/target parity, settings/admin/HR gates, member errors, mail masking, timeouts & AbortSignals', () => {
  it('BF1-01 (P1): costing & historical evidence match cleanly for non-profit users and preview respects costHidden', () => {
    const state = mocks.state!;
    state.customers.push({ id: 'c-1', code: 'CUS-0001', name: 'Demo Buyer', country: 'US', city: 'NYC', industry: '', owner: '销售甲', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: '', creditLimit: 0, since: '2026-01-01' });
    const histLine: any = {
      id: 'hl-1', productId: '', sourceDevId: '', sourceVersionId: '', name: '风衣', style: 'ST-01', specification: '100% Cotton',
      qty: '100', unit: '件', price: '25.00', amount: '2500.00', cost: '15.00', costBasis: 'pricing', pricingTrialId: 'tr-1',
      marginFloor: { id: 'mf-1', family: 'garment', version: 1, minMarginPercent: '20', effectiveFrom: '2026-01-01', reason: '底线' },
    };
    const histQuote: any = {
      id: 'q-hist', code: 'QT-2026-001', customerId: 'c-1', currency: 'USD', season: 'AW26', validUntil: '2026-12-31',
      deliveryTerms: 'FOB', paymentTerms: 'TT', status: 'Sent', lines: [histLine], total: '2500.00',
      deliveryEvidence: '已发出', responseEvidence: '', approval: null, approvalHistory: [], requiresApproval: false,
      costingSnapshots: [{
        id: 'snap-h', quotationId: 'q-hist', lineId: 'hl-1', modelVersion: 'v1', createdAt: '2026-12-01T00:00:00Z', actorId: 'u-1', actor: '销售甲',
        input: { basis: '单耗表', strategyBasis: '目标毛利率 35%' }, result: { cost: '15.0000' }, appliedPrice: true,
        target: { customerId: 'c-1', quoteCode: 'QT-2026-001', currency: 'USD', deliveryTerms: 'FOB', paymentTerms: 'TT', validUntil: '2026-12-31', line: histLine },
        supplier: null, files: [],
      }],
      feedback: [], convertedOrderId: null, fileIds: [], note: '', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    };
    const draftLine: any = { ...histLine, id: 'dl-1', pricingTrialId: 'tr-2', cost: '16.00' };
    const draftQuote: any = { ...histQuote, id: 'q-draft', code: 'QT-2026-002', status: 'Draft', lines: [draftLine], costingSnapshots: [] };
    state.market.quotations.push(histQuote, draftQuote);

    // Project state for user with quotations:write + pricing:read + relations:read but NO sensitive:profit
    const nonProfitActor: any = { userId: 'u-1', roles: ['member'], permissions: ['quotations:read', 'quotations:write', 'pricing:read', 'relations:read'] };
    const projected = projectState(state, nonProfitActor, baseState, 'owner-1').state;
    const pDraft = projected.market.quotations.find(q => q.id === 'q-draft')!;
    const pHist = projected.market.quotations.find(q => q.id === 'q-hist')!;

    // Client-side projected target & expectedSource MUST succeed on server applyMistCommand without 409
    const expectedTarget = quotationCostingTarget(pDraft, pDraft.lines[0]);
    const expectedSource = JSON.stringify(quotationHistorySource(projected, pHist, pHist.lines[0]));
    const ctx: MistContext = {
      id: () => 'snap-new',
      actorId: 'u-1',
      actorName: '销售甲',
      now: '2026-12-29T09:00:00Z',
      can: (scope: string) => ['quotations:read', 'quotations:write', 'pricing:read', 'relations:read'].includes(scope),
    };
    const res = applyMistCommand(state, {
      type: 'market.quotation.costing.save',
      payload: {
        quotationId: 'q-draft',
        lineId: 'dl-1',
        expectedTarget,
        applyPrice: false,
        input: {
          mode: 'breakdown', currency: 'USD', unit: '件', sourceSpecification: '100% Cotton', supplierId: '', supplierPrice: '',
          sourceDate: '2026-12-29', sourceValidUntil: '2027-01-15', sourceTerms: 'FOB', basis: '工艺单', fileIds: [],
          components: [{ kind: 'fabric', description: '面料', quantity: '1', unit: '件', lossPercent: '0', unitPrice: '16.00', basis: '报价', outsideSupplierPrice: true }],
          method: 'margin', targetPercent: '25', strategyBasis: '常规核算', proposedPrice: '22.00',
        },
        historyReference: { quotationId: 'q-hist', lineId: 'hl-1', expectedSource, reason: '人工核对参考', confirmed: true },
      },
    }, ctx);
    expect(res.result.snapshotId).toBe('snap-new');

    // UI preview in QuotationHistoryEvidencePicker forwards costHidden -> hides cost text on a non-trial historical line with active snapshot
    const histLine2: any = { ...histLine, id: 'hl-2', pricingTrialId: undefined, cost: '15.00', costBasis: 'unverified' };
    const histQuote2: any = {
      ...histQuote,
      id: 'q-hist-2',
      code: 'QT-2026-003',
      lines: [histLine2],
      costingSnapshots: [{
        id: 'snap-h2', quotationId: 'q-hist-2', lineId: 'hl-2', modelVersion: 'v1', createdAt: '2026-12-01T00:00:00Z', actorId: 'u-1', actor: '销售甲',
        input: { currency: 'USD', unit: '件', basis: '单耗表', strategyBasis: '常规策略' },
        result: { cost: '15.0000', approvalCost: '15.00', proposedPrice: '25.00' },
        appliedPrice: true,
        target: { customerId: 'c-1', quoteCode: 'QT-2026-003', currency: 'USD', deliveryTerms: 'FOB', paymentTerms: 'TT', validUntil: '2026-12-31', line: histLine2 },
        supplier: null, files: [],
      }],
    };
    projected.market.quotations.push(histQuote2);
    const expectedSource2 = JSON.stringify(quotationHistorySource(projected, histQuote2, histLine2));
    const view = mountEl(
      <QuotationHistoryEvidencePicker
        state={projected}
        quote={pDraft}
        line={pDraft.lines[0]}
        value={{ quotationId: 'q-hist-2', lineId: 'hl-2', expectedSource: expectedSource2, reason: '核对', confirmed: false }}
        disabled={false}
        costHidden={true}
        onChange={vi.fn()}
      />,
    );
    try {
      expect(view.host.textContent).toContain('已隐藏');
      expect(view.host.textContent).not.toContain('15.0000');
    } finally {
      view.unmount();
    }
  });

  it('BF1-02 (P1): SettingsPage denies admin-only role without users:admin, exposes read-only accounts for users:read, and AdminAccounts skips /roles without users:admin', async () => {
    // 1) Legacy admin role whose users:admin was revoked + only users:read -> sees '账号' only, NOT '岗位与权限'/'审批资格'/'审计日志'
    mocks.roles = new Set(['admin']);
    mocks.perms = new Set(['users:read']);
    mocks.views = new Set([View.AdminPanel]);
    const sView = mountEl(<SettingsPage />);
    try {
      const labels = [...sView.host.querySelectorAll('.mist-vsteps button')].map(b => b.textContent?.trim());
      expect(labels).toEqual(['账号']);
      expect(labels).not.toContain('岗位与权限');
      expect(labels).not.toContain('审批资格');
      expect(labels).not.toContain('审计日志');
    } finally {
      sView.unmount();
    }

    // 2) AdminAccounts with users:read ONLY -> calls listAccounts, does NOT call listRoles (no 403 crash)
    mocks.listAccounts.mockClear();
    mocks.listRoles.mockClear();
    const aView = mountEl(<AdminAccounts />);
    try {
      await act(async () => { await Promise.resolve(); });
      expect(mocks.listAccounts).toHaveBeenCalledTimes(1);
      expect(mocks.listRoles).not.toHaveBeenCalled();
    } finally {
      aView.unmount();
    }
  });

  it('BF1-03 (P1): hr:write without settings:system:read can open company-settings and reaches the teams section', () => {
    mocks.perms = new Set(['hr:write']);
    mocks.views = new Set([View.HR]);
    expect(canOpenCompanyAdmin(v => mocks.views.has(String(v)), s => mocks.perms.has(s))).toBe(true);
    expect(canOpenMistView({ view: 'company-settings', id: 'team-9', section: 'teams' }, { canAccessView: v => mocks.views.has(String(v)), hasPermission: s => mocks.perms.has(s), platformOperator: false }, false)).toBe(true);

    mocks.route = { view: 'company-settings', id: 'team-9', section: 'teams' };
    const view = mountEl(<SettingsPage />);
    try {
      const labels = [...view.host.querySelectorAll('.mist-vsteps button')].map(b => b.textContent?.trim());
      expect(labels).toContain('小组范围');
      expect(view.host.textContent).toContain('小组范围:team-9');
    } finally {
      view.unmount();
    }
  });

  it('BF1-04 (P1): WorkspaceMembers renders management-group save errors in SaaS companyLibrary mode', async () => {
    mocks.workspace.access.companyLibrary = true;
    mocks.workspace.access.canManageCompany = true;
    mocks.state!.members = [{ userId: 'u-2', name: '主管乙', addedById: 'owner-1', addedByName: '管理员', addedAt: '2026-12-01T00:00:00Z' } as any];
    mocks.run.mockRejectedValueOnce(new Error('并发冲突 409'));
    const view = mountEl(<WorkspaceMembers busy={false} />);
    try {
      const cb = view.host.querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(cb).toBeTruthy();
      await act(async () => { cb!.click(); });
      expect(view.host.textContent).toContain('管理业务线未保存');
      expect(view.host.textContent).toContain('并发冲突 409');
    } finally {
      view.unmount();
    }
  });

  it('BF1-05 (P1): access.ts sets contentMasked on structured shared-mail masking so MailReviewPanel enforces read-only preview', () => {
    const state = mocks.state!;
    state.email = {
      accounts: [{ id: 'acc-shared', label: '共享箱', address: 'shared@demo.local', kind: 'shared', status: 'active' } as any],
      messages: [{
        id: 'm-1', accountId: 'acc-shared', folder: 'inbox', from: 'buyer@ext.local', to: ['shared@demo.local'],
        subject: '普通跟进邮件', body: '请查收附件并跟进出运。', receivedAt: '2026-12-29T08:00:00Z',
        attachments: [], links: [],
        analysis: { id: 'a-1', at: '2026-12-29T08:05:00Z', summary: '毛利率 28.5% 需确认', fields: [{ id: 'f-1', field: '目标毛利', value: '毛利率 28.5%', quote: '毛利率 28.5%' }], warnings: [], attachmentCount: 0, truncated: false },
        extracted: [], submissions: [],
      } as any],
      drafts: [], sends: [], templates: [],
    };
    // Actor has quote cost + proc price perms, but LACKS sensitive:profit -> analysis summary/field is masked -> contentMasked MUST be true
    const actor: any = { userId: 'u-1', roles: ['member'], permissions: ['emails:read', 'emails:write', 'pricing:read', 'procurement:write'] };
    const projected = projectState(state, actor, baseState, 'owner-1').state;
    const msg = projected.email.messages[0] as any;
    expect(msg.contentMasked).toBe(true);

    mocks.state = projected;
    mocks.perms = new Set(['emails:read', 'emails:write', 'pricing:read', 'procurement:write']);
    const view = mountEl(<MailReviewPanel message={msg} state={projected} can={true} locked={false} exec={vi.fn(async () => true)} onOpen={vi.fn()} />);
    try {
      expect(view.host.textContent).toContain('脱敏只读预览');
      const reviewBtn = [...view.host.querySelectorAll('button')].find(b => b.textContent?.includes('复核资料')) as HTMLButtonElement;
      expect(reviewBtn).toBeTruthy();
      expect(reviewBtn.disabled).toBe(true);
    } finally {
      view.unmount();
    }
  });

  it('BF1-06 (P2): runtime/auth.tsx local session load aborts hung response.json() within 8s timeout instead of deadlocking loading state', async () => {
    vi.useFakeTimers();
    const { MistSessionProvider, useMistSession } = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
    const seen: Array<{ status: string; error: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const signal = init?.signal as AbortSignal | undefined;
      return {
        ok: true,
        status: 200,
        json: () => new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        }),
      } as unknown as Response;
    });
    function Probe() {
      const s = useMistSession();
      seen.push({ status: s.status, error: s.error });
      return <div data-status={s.status}>{s.error}</div>;
    }
    const view = mountEl(<MistSessionProvider><Probe /></MistSessionProvider>);
    try {
      // Advance past discovery attempts + 8000ms timeout + retry delays
      for (let i = 0; i < 6; i++) {
        await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
      }
      const last = seen.at(-1);
      expect(last?.status).toBe('anonymous');
      expect(last?.error).toContain('超时');
    } finally {
      view.unmount();
    }
  });

  it('BF1-07 (P2): InternalDeliveryCreate passes AbortSignal on mount/unmount and offers retry button on error', async () => {
    const signals: AbortSignal[] = [];
    mocks.mistApiRequest
      .mockImplementationOnce((_url: string, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        return Promise.reject(new Error('网络波动'));
      })
      .mockImplementationOnce((_url: string, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        return new Promise(() => {});
      });

    const order: any = { id: 'o-1', code: 'SO-G-001', type: 'garment', governance: { status: 'approved', contract: { kind: 'internal' } } };
    const view = mountEl(<InternalDeliveryCreate order={order} onClose={vi.fn()} />);
    try {
      await act(async () => { await Promise.resolve(); });
      expect(signals.length).toBe(1);
      expect(view.host.textContent).toContain('接收账号读取失败');
      const retryBtn = [...view.host.querySelectorAll('button')].find(b => b.textContent?.trim() === '重新读取') as HTMLButtonElement;
      expect(retryBtn).toBeTruthy();
      await act(async () => { retryBtn.click(); });
      expect(signals.length).toBe(2);
      expect(signals[1].aborted).toBe(false);
    } finally {
      view.unmount();
    }
    expect(signals[1].aborted).toBe(true);
  });

  it('BF1-08 (P2): CompanySealsSection passes AbortSignal to readFile and aborts on unmount', async () => {
    let capturedSignal: AbortSignal | undefined;
    mocks.readFile.mockImplementation((_file: any, opts?: { signal?: AbortSignal }) => {
      capturedSignal = opts?.signal;
      return new Promise(() => {});
    });
    const state = mocks.state! as any;
    state.files.push({ id: 'f-seal', name: 'seal.png', mimeType: 'image/png', size: 4, storageKey: 'k-seal', createdAt: '2026-12-29T00:00:00Z' });
    state.seals = [{ id: 's-1', name: '合同章', kind: 'contract', fileId: 'f-seal', status: 'active', userIds: ['u-1'], createdAt: '2026-12-29T00:00:00Z' }];

    const view = mountEl(<CompanySealsSection canManage={true} />);
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal!.aborted).toBe(false);
    view.unmount();
    expect(capturedSignal!.aborted).toBe(true);
  });
});
