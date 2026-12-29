// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { resetMistAuthRecheckCooldownForTest } from '../runtime/authRecheck';
import { platformAdminApi } from '../runtime/platformAdmin';
import { __resetMarketQuotesCacheForTest, useMarketQuotes } from '../runtime/marketQuotes';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: {
    id: 'ws-bd1',
    name: 'BD1 Workspace',
    ownerId: 'u-owner',
    revision: 15,
    access: { role: 'member', canManageMembers: false, hidden: [] },
  } as any,
  loading: false,
  saving: false,
  error: '',
  pending: null as any,
  pendingCreate: null as any,
  run: vi.fn(async () => ({ revision: 16, result: { id: 'ok-1' } })),
  refresh: vi.fn(async () => {}),
  recover: vi.fn(async () => ({ requestId: 'req-bd1', revision: 16 })),
  dismissError: vi.fn(),
  perms: new Set<string>(['relations:read', 'relations:write', 'relations:admin', 'emails:read', 'emails:write', 'products:read', 'products:write', 'suppliers:read', 'approvals:read']),
  session: {
    sessionKey: 'sess-bd1',
    localMode: false,
    status: 'authenticated',
    user: { id: 'u-1', displayName: 'BD1 User' } as any,
    hasPermission: (p: string) => mocks.perms.has(p),
    canAccessView: () => true,
    hasRole: () => false,
  } as any,
  route: { view: 'relations', id: undefined, section: undefined, detail: undefined } as any,
  go: vi.fn(),
  reviews: {
    rows: [] as any[],
    loaded: true,
    readError: '',
    error: '',
    busy: false,
    intent: null,
    refresh: vi.fn(async () => {}),
    clearError: vi.fn(),
    decide: vi.fn(async () => true),
    escalate: vi.fn(async () => true),
    recover: vi.fn(async () => {}),
    download: vi.fn(async () => {}),
  },
}));

vi.mock('../runtime/workspace', async () => {
  const actual = await vi.importActual<typeof import('../runtime/workspace')>('../runtime/workspace');
  return {
    ...actual,
    useMistWorkspace: () => ({
      state: mocks.state,
      workspace: mocks.workspace,
      loading: mocks.loading,
      saving: mocks.saving,
      error: mocks.error,
      pending: mocks.pending,
      pendingCreate: mocks.pendingCreate,
      run: mocks.run,
      refresh: mocks.refresh,
      recover: mocks.recover,
      dismissError: mocks.dismissError,
      uploadFile: vi.fn(),
      downloadFile: vi.fn(),
      readFile: vi.fn(),
      fileUrl: () => '',
    }),
  };
});

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  return {
    ...actual,
    useMistSession: () => mocks.session,
    useOptionalMistSession: () => mocks.session,
  };
});

vi.mock('../runtime/reviews', async () => {
  const actual = await vi.importActual<typeof import('../runtime/reviews')>('../runtime/reviews');
  return {
    ...actual,
    useMistReviews: () => mocks.reviews,
    useOptionalMistReviews: () => mocks.reviews,
    reviewSignatureImage: vi.fn(async () => null),
  };
});

import { mistApiRequest } from '../runtime/workspace';
import { RelationWorkbench } from './modules/RelationsPage';
import { EmailsPage } from './modules/EmailsPage';
import { ProductProfile } from './modules/ProductParts';
import { TeamScopesSection } from './TeamScopesSection';
import { ApprovalsPage } from './ApprovalsPage';

function makeCtx(): MistContext {
  let seq = 0;
  return {
    id: () => `bd1-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-25T08:00:00Z',
    actorId: 'u-1',
    actorName: 'BD1 User',
    members: [{ id: 'u-1', name: 'BD1 User', active: true, groups: ['fabric', 'garment'] }],
  };
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;
const originalFetch = globalThis.fetch;

function mount(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: mocks.route, go: mocks.go } as any}>{node}</Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
  return container;
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  mocks.state = createMistState(makeCtx(), 'empty');
  mocks.loading = false;
  mocks.saving = false;
  mocks.error = '';
  mocks.pending = null;
  mocks.pendingCreate = null;
  mocks.run.mockClear();
  mocks.refresh.mockClear();
  mocks.recover.mockClear();
  mocks.dismissError.mockClear();
  mocks.go.mockClear();
  mocks.perms = new Set(['relations:read', 'relations:write', 'relations:admin', 'emails:read', 'emails:write', 'products:read', 'products:write', 'suppliers:read', 'approvals:read']);
  mocks.route = { view: 'relations', id: undefined, section: undefined, detail: undefined };
  resetMistAuthRecheckCooldownForTest();
  __resetMarketQuotesCacheForTest();
});

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Wave BD1 regressions: relations supplier ACL, masked mail reply lock, product sources ACL, body timeout, aborted-401 suppression, team-scopes abort & proposal recovery', () => {
  it('BD1-01: RelationsPage gates supplier/dual relation mutations, hold, linking, pure-supplier contacts & attachments on suppliers:write', () => {
    const state = mocks.state!;
    state.customers.push({ id: 'cust-1', code: 'CUS-001', name: 'Buyer Co', country: 'US', currency: 'USD', owner: 'BD1 User', ownerId: 'u-1' } as any);
    state.market.suppliers.push({
      id: 'sup-1',
      code: 'SUP-001',
      name: 'Mill One',
      type: '面料厂',
      status: 'active',
      leadDays: 20,
      contacts: [{ id: 'sc-1', name: 'Factory Rep', role: 'Sales', email: '', phone: '', primary: true }],
    } as any);
    state.market.relations.push({
      id: 'rel-sup-only',
      category: 'Supplier',
      name: 'Mill One',
      supplierId: 'sup-1',
      customerId: '',
      country: 'CN',
      address: 'Road 1',
      aliases: [],
      note: '',
      status: 'active',
      contacts: [{ id: 'rc-1', name: 'Rel Rep', role: 'Mgr', email: '', phone: '', primary: true }],
      fileIds: [],
      screenings: [],
    } as any);

    mocks.route = { view: 'relations', id: 'rel-sup-only', detail: 'full' };
    const attachmentLockedCalls: boolean[] = [];
    const host = mount(
      <RelationWorkbench
        attachments={(_r, locked) => {
          attachmentLockedCalls.push(locked);
          return <div data-att-locked={String(locked)} />;
        }}
        history={() => <div />}
      />,
    );

    // Without suppliers:write: edit, hold, linkCustomer, screening, archive, contact add/edit are all hidden and attachments locked=true
    const btnTexts = Array.from(host.querySelectorAll('button')).map(b => b.textContent?.trim() || '');
    expect(btnTexts).not.toContain('编辑档案');
    expect(btnTexts).not.toContain('冻结往来');
    expect(btnTexts).not.toContain('关联客户身份');
    expect(btnTexts).not.toContain('登记合规筛查');
    expect(btnTexts).not.toContain('归档');
    expect(btnTexts).not.toContain('添加');
    expect(attachmentLockedCalls.at(-1)).toBe(true);

    // With suppliers:write granted: actions unlock and attachments locked=false
    mocks.perms.add('suppliers:write');
    act(() => {
      root!.unmount();
    });
    root = null;
    container!.remove();
    container = null;
    attachmentLockedCalls.length = 0;

    const host2 = mount(
      <RelationWorkbench
        attachments={(_r, locked) => {
          attachmentLockedCalls.push(locked);
          return <div data-att-locked={String(locked)} />;
        }}
        history={() => <div />}
      />,
    );
    const btnTexts2 = Array.from(host2.querySelectorAll('button')).map(b => b.textContent?.trim() || '');
    expect(btnTexts2).toContain('编辑档案');
    expect(btnTexts2).toContain('冻结往来');
    expect(btnTexts2).toContain('关联客户身份');
    expect(btnTexts2).toContain('登记合规筛查');
    expect(btnTexts2).toContain('归档');
    expect(attachmentLockedCalls.at(-1)).toBe(false);
  });

  it('BD1-02: EmailsPage renders read-only masked banner and disables reply/reply-all/forward for contentMasked shared messages', () => {
    const state = mocks.state!;
    state.email.accounts.push({
      id: 'acc-shared',
      kind: 'shared',
      displayName: 'Shared Sales',
      address: 'sales@demo.local',
      ownerId: 'u-owner',
      ownerName: 'Owner',
      memberIds: ['u-1'],
      memberNames: ['BD1 User'],
      aliases: [],
      signature: '',
      connection: 'connected',
      credentialSet: true,
      failedFolders: [],
      folders: [],
      example: false,
    } as any);
    state.email.messages.push({
      id: 'msg-masked',
      accountId: 'acc-shared',
      folder: 'inbox',
      threadId: 'msg-masked',
      from: { name: 'Mill', address: 'mill@example.com' },
      to: [{ name: 'Shared Sales', address: 'sales@demo.local' }],
      cc: [],
      subject: 'Quotation [已隐藏]',
      body: 'Cost [已隐藏]',
      at: '2026-10-25T08:00:00Z',
      attachments: [],
      read: true,
      starred: false,
      important: false,
      category: { label: '', source: 'none', detail: '' },
      extracted: [],
      links: [],
      followUpTaskIds: [],
      submissions: [],
      contentMasked: true,
    } as any);

    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ items: [], serviceAvailable: false }), { status: 200 })) as any;
    mocks.route = { view: 'emails', id: 'msg-masked' };
    const host = mount(<EmailsPage />);

    expect(host.textContent).toContain('部分内容已隐藏');
    const replyBtns = Array.from(host.querySelectorAll('button')).filter(b =>
      ['回复', '全部回复', '转发'].includes(b.textContent?.trim() || ''),
    );
    expect(replyBtns.length).toBe(3);
    for (const btn of replyBtns) {
      expect(btn.disabled).toBe(true);
    }
  });

  it('BD1-03: ProductProfile hides add/update/remove source actions without cost/procurement authority and strips supplierMasked on customer code save', async () => {
    const state = mocks.state!;
    state.customers.push({ id: 'c-1', code: 'CUS-1', name: 'Buyer A', country: 'US', owner: 'BD1 User', ownerId: 'u-1' } as any);
    state.market.suppliers.push({ id: 's-1', code: 'SUP-1', name: 'Mill A', type: '面料厂', status: 'active' } as any);
    const product: any = {
      id: 'prod-1',
      sku: 'FAB-001',
      name: 'Cotton Poplin',
      category: 'fabric',
      unit: 'm',
      currency: 'USD',
      status: 'active',
      specs: {},
      fileIds: [],
      supplierId: '',
      supplierMasked: true,
      customerCodes: [{ customerId: 'c-1', code: 'BUYER-01' }],
      sources: [
        { supplierId: 's-1', supplierCode: 'M-1', price: '10.00', currency: 'USD', moq: '500', leadDays: 15 },
      ],
      createdAt: '2026-10-20T08:00:00Z',
      updatedAt: '2026-10-20T08:00:00Z',
    };

    // Has products:write + suppliers:read, but NO procurement:write/pricing:read/sensitive:cost/reports:admin
    const host = mount(<ProductProfile product={product} />);
    const sourceSection = host.querySelector('section[aria-label="供应来源"]')!;
    expect(sourceSection).toBeTruthy();
    const srcBtnTexts = Array.from(sourceSection.querySelectorAll('button')).map(b => b.textContent?.trim() || '');
    expect(srcBtnTexts).not.toContain('添加');
    expect(srcBtnTexts).not.toContain('更新报价');
    expect(srcBtnTexts).not.toContain('移除');

    // Open customer codes dialog and save -> submitted payload must strip supplierMasked
    const custSection = host.querySelector('section[aria-label="客户编码表"]')!;
    const editCodeBtn = Array.from(custSection.querySelectorAll('button')).find(b => b.textContent?.trim() === '编辑')!;
    act(() => { editCodeBtn.click(); });
    const saveBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === '保存')!;
    act(() => { saveBtn.click(); });
    await flushMicrotasks();
    expect(mocks.run).toHaveBeenCalledTimes(1);
    const cmd = (mocks.run.mock.calls[0] as any)[0];
    expect(cmd.type).toBe('market.product.save');
    expect('supplierMasked' in cmd.payload.input).toBe(false);

    // Grant procurement:write -> add/update/remove appear
    mocks.perms.add('procurement:write');
    act(() => { root!.unmount(); });
    root = null;
    container!.remove();
    container = null;
    const host2 = mount(<ProductProfile product={product} />);
    const srcSection2 = host2.querySelector('section[aria-label="供应来源"]')!;
    const srcBtnTexts2 = Array.from(srcSection2.querySelectorAll('button')).map(b => b.textContent?.trim() || '');
    expect(srcBtnTexts2).toContain('添加');
    expect(srcBtnTexts2).toContain('更新报价');
    expect(srcBtnTexts2).toContain('移除');
  });

  it('BD1-04: platformAdminApi enforces 30s timeout across hanging response.json() and suppresses aborted 401 auth recheck', async () => {
    let recheckCount = 0;
    const onRecheck = () => { recheckCount += 1; };
    window.addEventListener('bambook:mist:auth-recheck', onRecheck);

    try {
      // 1) Hanging response.json() must abort & reject with TIMEOUT at 30s
      vi.useFakeTimers();
      globalThis.fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
          }),
        } as unknown as Response),
      ) as any;

      const req = platformAdminApi.list();
      const settled = req.then(() => 'ok', err => err);
      await vi.advanceTimersByTimeAsync(30_050);
      expect(await settled).toMatchObject({ code: 'TIMEOUT' });
      vi.useRealTimers();

      // 2) 401 after caller abort must NOT fire requestMistAuthRecheck
      const ctrl = new AbortController();
      globalThis.fetch = vi.fn(async () => {
        ctrl.abort();
        return { ok: false, status: 401, json: async () => ({ ok: false, message: 'Unauthorized' }) } as unknown as Response;
      }) as any;
      await expect(platformAdminApi.list(ctrl.signal)).rejects.toThrow();
      expect(recheckCount).toBe(0);
    } finally {
      window.removeEventListener('bambook:mist:auth-recheck', onRecheck);
    }
  });

  it('BD1-05: mistApiRequest and marketQuotes suppress 401 auth recheck when aborted or session epoch advanced', async () => {
    let recheckCount = 0;
    const onRecheck = () => { recheckCount += 1; };
    window.addEventListener('bambook:mist:auth-recheck', onRecheck);

    try {
      // 1) mistApiRequest aborted before 401 settles
      const ctrl = new AbortController();
      globalThis.fetch = vi.fn(async () => {
        ctrl.abort();
        return { ok: false, status: 401, json: async () => ({ error: { code: 'UNAUTHORIZED', message: 'Expired' } }) } as unknown as Response;
      }) as any;
      await expect(mistApiRequest('/api/mist/test', { signal: ctrl.signal })).rejects.toThrow();
      expect(recheckCount).toBe(0);

      // 2) marketQuotes 401 arriving after session-cleared event must NOT trigger recheck
      let resolveQuotes!: (res: Response) => void;
      globalThis.fetch = vi.fn(() => new Promise<Response>(r => { resolveQuotes = r; })) as any;
      function QuotesProbe() {
        useMarketQuotes();
        return <div />;
      }
      mount(<QuotesProbe />);
      await flushMicrotasks();
      window.dispatchEvent(new Event('bambook:mist:session-cleared'));
      resolveQuotes({ ok: false, status: 401, json: async () => ({}) } as unknown as Response);
      await flushMicrotasks();
      expect(recheckCount).toBe(0);
    } finally {
      window.removeEventListener('bambook:mist:auth-recheck', onRecheck);
    }
  });

  it('BD1-06: TeamScopesSection forwards AbortSignal on /team-scopes load and aborts on unmount', async () => {
    const signals: AbortSignal[] = [];
    globalThis.fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => {});
    }) as any;

    mount(<TeamScopesSection canEdit />);
    await flushMicrotasks();
    expect(signals.length).toBe(1);
    expect(signals[0].aborted).toBe(false);

    act(() => {
      root!.unmount();
    });
    root = null;
    expect(signals[0].aborted).toBe(true);
  });

  it('BD1-07: ApprovalsPage wires pendingRequestId and onRecoverOriginal into single AgentProposalDialog for timeout recovery', async () => {
    const state = mocks.state!;
    state.agentProposals = [
      {
        id: 'prop-bd1',
        state: 'pending',
        title: '创建跟进任务',
        summary: '为客户补建跟进待办',
        command: { type: 'task.save', payload: { title: '跟进报价', due: '2026-11-01' } },
        risk: 'low',
        createdAt: '2026-10-25T08:00:00Z',
        createdBy: 'BD1 User',
        createdById: 'u-1',
        actorId: 'u-1',
        userId: 'u-1',
        sourceLabel: '小竹',
      } as any,
    ];
    mocks.pending = {
      requestId: 'req-bd1',
      command: { type: 'agent.proposal.confirm', payload: { id: 'prop-bd1' } },
      label: '确认执行提议',
    };
    mocks.route = { view: 'approvals' };

    const host = mount(<ApprovalsPage />);
    // Click on the pending proposal button to open AgentProposalDialog
    const openBtn = host.querySelector('[data-proposal-row="prop-bd1"] button') as HTMLButtonElement | null;
    expect(openBtn).toBeTruthy();
    act(() => {
      openBtn!.click();
    });
    await flushMicrotasks();

    const recoverBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('核对原请求'));
    expect(recoverBtn).toBeTruthy();
    act(() => {
      recoverBtn!.click();
    });
    await flushMicrotasks();
    expect(mocks.recover).toHaveBeenCalledWith({ requestId: 'req-bd1', receiptOnly: true });
  });
});
