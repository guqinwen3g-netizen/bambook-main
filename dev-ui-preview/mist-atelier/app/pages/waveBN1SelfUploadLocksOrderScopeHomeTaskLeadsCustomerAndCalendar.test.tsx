// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByLabelText, getByRole, getByText, queryByRole } from '@testing-library/dom';
import { View } from '../../../../types';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  perms: new Set<string>(['*']),
  views: new Set<string>(),
  user: { id: 'u-1', displayName: '张业务', email: 'u1@demo.local', companyId: 'co-1' } as any,
  state: null as MistState | null,
  workspace: {
    id: 'ws-bn1',
    name: '演示公司',
    revision: 12,
    ownerId: 'u-1',
    access: {
      role: 'member',
      canManageCompany: false,
      canManageMembers: false,
      companyLibrary: true,
      hidden: [] as any[],
      manageableCustomerIds: undefined as string[] | undefined,
    },
  } as any,
  route: { view: 'orders/new', section: undefined as string | undefined, id: undefined as string | undefined, customerId: undefined as string | undefined, versionId: undefined as string | undefined, detail: undefined as string | undefined, productionId: undefined as string | undefined } as any,
  pending: null as any,
  go: vi.fn(),
  run: vi.fn(async (cmd: any) => {
    mocks.workspace = { ...mocks.workspace, revision: (mocks.workspace.revision ?? 0) + 1 };
    if (cmd?.type === 'market.supplier.save' && mocks.state) {
      const id = `sup-inline-${mocks.workspace.revision}`;
      mocks.state.market.suppliers = [
        ...mocks.state.market.suppliers,
        {
          id,
          code: cmd.payload.input.code,
          name: cmd.payload.input.name,
          type: cmd.payload.input.type,
          country: '',
          address: '',
          capabilities: cmd.payload.input.capabilities,
          capacity: 0,
          capacityUnit: '件',
          leadDays: 0,
          status: 'active',
          blockReason: '',
          contacts: [],
          fileIds: [],
          note: '',
          createdAt: '2026-12-30T10:00:00.000Z',
          updatedAt: '2026-12-30T10:00:00.000Z',
        } as any,
      ];
      return { revision: mocks.workspace.revision, result: { id } };
    }
    return { revision: mocks.workspace.revision, result: { id: `res-${mocks.workspace.revision}`, customerId: `cus-${mocks.workspace.revision}` } };
  }),
  uploadFile: vi.fn(async (file: File) => {
    mocks.workspace = { ...mocks.workspace, revision: (mocks.workspace.revision ?? 0) + 1 };
    const f = {
      id: `file-up-${mocks.workspace.revision}`,
      name: file.name,
      mime: file.type || 'application/pdf',
      mimeType: file.type || 'application/pdf',
      size: file.size || 12,
      storageKey: `k-${mocks.workspace.revision}`,
      createdAt: '2026-12-30T10:00:00.000Z',
      uploadedAt: '2026-12-30T10:00:00.000Z',
      uploadedBy: '张业务',
    };
    if (mocks.state) mocks.state.files = [...mocks.state.files, f as any];
    return f;
  }),
  dismissError: vi.fn(),
}));

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  const session = () => ({
    status: 'authenticated' as const,
    sessionKey: 'bn1-session',
    localMode: false,
    user: mocks.user,
    hasPermission: (...scopes: string[]) => mocks.perms.has('*') || scopes.some(s => mocks.perms.has(s)),
    hasRole: () => true,
    canAccessView: (v: View) => mocks.views.size === 0 || mocks.views.has(String(v)),
    refresh: vi.fn(async () => undefined),
  });
  return { ...actual, useMistSession: session, useOptionalMistSession: session };
});

vi.mock('../runtime/workspace', () => {
  const ws = () => ({
    state: mocks.state,
    workspace: mocks.workspace,
    loading: false,
    saving: false,
    pending: mocks.pending,
    pendingCreate: null,
    error: '',
    refresh: vi.fn(async () => undefined),
    recover: vi.fn(async () => undefined),
    dismissError: mocks.dismissError,
    run: mocks.run,
    readFile: vi.fn(),
    uploadFile: mocks.uploadFile,
    downloadFile: vi.fn(),
    changeMember: vi.fn(async () => undefined),
  });
  return { useMistWorkspace: ws, useOptionalMistWorkspace: ws };
});

vi.mock('../nav', async () => {
  const actual = await vi.importActual<typeof import('../nav')>('../nav');
  return {
    ...actual,
    useNav: () => ({
      route: mocks.route,
      go: mocks.go,
      theme: 'light' as const,
      setTheme: vi.fn(),
      search: '',
      setSearch: vi.fn(),
      openDetail: vi.fn(),
      closeDetail: vi.fn(),
    }),
  };
});

vi.mock('../runtime/businessClock', async () => {
  const actual = await vi.importActual<typeof import('../runtime/businessClock')>('../runtime/businessClock');
  return { ...actual, businessNow: () => new Date('2026-12-30T10:00:00+08:00') };
});

import { OrderCreatePage } from './OrderCreatePage';
import { DevCreatePage } from './DevCreatePage';
import { DevDetailPage } from './DevDetailPage';
import { ProductionPage } from './ProductionPage';
import { EmailsPage } from './modules/EmailsPage';
import { OrderSourceDialog } from './OrderSourceDialog';
import { parseOrderImportRows } from '../runtime/orderExcelImport';
import { HomePage } from './HomePage';
import { SeasonWorkbench } from './modules/SeasonsPage';
import { MarketingPage } from './modules/MarketingModulePage';
import { CustomerPage } from './CustomerPage';
import { CalendarPage, calendarFormError } from './CalendarPage';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bn1-${++seq}`, actorId: 'u-1', actorName: '张业务', now: '2026-12-30T10:00:00.000Z', can: () => true };
  const s = createMistState(ctx, 'demo');
  s.members = [
    { userId: 'u-1', name: '张业务', role: 'member' } as any,
    { userId: 'u-2', name: '李同事', role: 'member' } as any,
  ];
  return s;
}

const doClick = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const doChange = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };

describe('Wave BN1: self-upload revision locks, order scope/owner/source guards, home email task lock, leads scope, lookbook prepare guard, customer owner lock & calendar guards', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  const render = async (el: React.ReactElement) => {
    await act(async () => {
      root.render(<MistRoot><ToastProvider>{el}</ToastProvider></MistRoot>);
    });
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.state = makeState();
    mocks.perms = new Set<string>(['*']);
    mocks.views = new Set<string>();
    mocks.workspace = {
      id: 'ws-bn1',
      name: '演示公司',
      revision: 12,
      ownerId: 'u-1',
      access: {
        role: 'member',
        canManageCompany: false,
        canManageMembers: false,
        companyLibrary: true,
        hidden: [] as any[],
        manageableCustomerIds: undefined,
      },
    };
    mocks.route = { view: 'orders/new', section: undefined, id: undefined, customerId: undefined, versionId: undefined, detail: undefined, productionId: undefined };
    mocks.pending = null;
    mocks.go.mockReset();
    mocks.run.mockClear();
    mocks.uploadFile.mockClear();
    mocks.dismissError.mockClear();
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it('BN1-01: OrderCreatePage advances expectedRevision across self contract upload while preserving 409 lock on external concurrent write', async () => {
    const cust = mocks.state!.customers[0];
    mocks.route = { view: 'orders/new', customerId: cust.id };
    await render(<OrderCreatePage />);

    const fillAndAdvanceToPlan = async () => {
      const quickSeasonBtn = host.querySelector('[aria-label="常用季节快选"] button') as HTMLButtonElement;
      await doClick(quickSeasonBtn);
      await doClick(getByRole(host, 'button', { name: '下一步' }));
      await doChange(host.querySelector('input[name="order-line-0-name"]')!, '纯棉衬衫');
      await doChange(host.querySelector('input[name="order-line-0-style"]')!, 'ST-BN1');
      await doChange(host.querySelector('input[name="order-line-0-qty"]')!, '100');
      await doChange(host.querySelector('input[name="order-line-0-price"]')!, '20');
      await doClick(getByRole(host, 'button', { name: '下一步' }));
      const dateInputs = Array.from(host.querySelectorAll('input[type="date"]')) as HTMLInputElement[];
      await doChange(dateInputs[0], '2027-03-01');
      const preShip = host.querySelector('input[aria-label="出运前累计收款（%）"]') as HTMLInputElement | null;
      if (preShip) await doChange(preShip, '100');
      // Step 3 (plan) -> Step 4 (amounts) -> Step 5 (review)
      await doClick(getByRole(host, 'button', { name: '下一步' }));
      await doClick(getByRole(host, 'button', { name: '下一步' }));
    };

    await fillAndAdvanceToPlan();

    // Self contract upload on review/plan step: step back to plan for contract upload, then forward to review
    await doClick(getByRole(host, 'button', { name: '上一步' }));
    await doClick(getByRole(host, 'button', { name: '上一步' }));
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [new File(['pdf'], 'contract.pdf', { type: 'application/pdf' })] } });
    });
    expect(mocks.workspace.revision).toBe(13);
    await render(<OrderCreatePage />);
    await doClick(getByRole(host, 'button', { name: '下一步' }));
    await doClick(getByRole(host, 'button', { name: '下一步' }));

    await doClick(getByRole(host, 'button', { name: '创建订单草稿' }));
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'order.create' }),
      expect.objectContaining({ expectedRevision: 13 }),
    );

    // Concurrent external write case: open fresh at rev 20 -> external write bumps 20 -> 21 -> self upload bumps 21 -> 22 -> expectedRevision stays 20!
    mocks.run.mockClear();
    mocks.workspace = { ...mocks.workspace, revision: 20 };
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await render(<OrderCreatePage />);
    await fillAndAdvanceToPlan();
    await doClick(getByRole(host, 'button', { name: '上一步' }));
    await doClick(getByRole(host, 'button', { name: '上一步' }));

    // External concurrent write bumps 20 -> 21, AND upload toggles workspace.pending=truthy mid-flight (BN-A1: must NOT clear lockedRevisionRef!)
    mocks.workspace = { ...mocks.workspace, revision: 21 };
    await render(<OrderCreatePage />);
    let resolvePendingUpload!: () => void;
    mocks.uploadFile.mockImplementationOnce(async (file: File) => {
      mocks.pending = { kind: 'upload', requestId: 'up-pending-1' };
      await render(<OrderCreatePage />);
      await new Promise<void>(r => { resolvePendingUpload = r; });
      mocks.pending = null;
      mocks.workspace = { ...mocks.workspace, revision: 22 };
      const f = { id: 'file-up-22', name: file.name, mime: 'application/pdf', mimeType: 'application/pdf', size: 12, storageKey: 'k-22', createdAt: '2026-12-30T10:00:00.000Z', uploadedAt: '2026-12-30T10:00:00.000Z', uploadedBy: '张业务' };
      if (mocks.state) mocks.state.files = [...mocks.state.files, f as any];
      return f;
    });
    const fileInput2 = host.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(fileInput2, { target: { files: [new File(['pdf'], 'contract2.pdf', { type: 'application/pdf' })] } });
    });
    await act(async () => {
      resolvePendingUpload();
    });
    expect(mocks.workspace.revision).toBe(22);
    await render(<OrderCreatePage />);
    await doClick(getByRole(host, 'button', { name: '下一步' }));
    await doClick(getByRole(host, 'button', { name: '下一步' }));
    await doClick(getByRole(host, 'button', { name: '创建订单草稿' }));
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'order.create' }),
      expect.objectContaining({ expectedRevision: 20 }),
    );
  });

  it('BN1-02: DevCreatePage advances expectedRevision across inline factory creation and self upload without self-409', async () => {
    const cust = mocks.state!.customers[0];
    mocks.route = { view: 'development/new', customerId: cust.id };
    await render(<DevCreatePage />);

    // Step 1: 基本信息 -> fill name, request type, due date, style
    await doChange(host.querySelector('[data-ai-guide="dev-create.name"]')!, '双面羊绒大衣');
    await doClick(host.querySelector('[data-ai-guide="dev-create.request-type"] button')!);
    for (const input of Array.from(host.querySelectorAll('input[type="date"]')) as HTMLInputElement[]) {
      if (!input.value) await doChange(input, '2027-03-15');
    }
    for (const input of Array.from(host.querySelectorAll('input[type="text"], input:not([type])')) as HTMLInputElement[]) {
      if (!input.value && !input.disabled) await doChange(input, input.inputMode === 'decimal' ? '500' : 'DEV-BN1');
    }
    await doClick(getByRole(host, 'button', { name: '下一步' }));

    // Step 2: 款式与面料 -> fill inputs/textareas and advance to Step 3
    for (const input of Array.from(host.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([type="file"])')) as HTMLInputElement[]) {
      if (!input.value && !input.disabled) await doChange(input, input.inputMode === 'decimal' ? '25' : '双面羊绒');
    }
    for (const ta of Array.from(host.querySelectorAll('textarea')) as HTMLTextAreaElement[]) {
      if (!ta.value) await doChange(ta, '首版开发要求');
    }
    await doClick(getByRole(host, 'button', { name: '下一步' }));

    // Step 3: 工厂与计划 -> inline factory creation bumps 12 -> 13
    await doClick(getByRole(host, 'button', { name: '新增工厂' }));
    const facDlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
    await doChange(getByLabelText(facDlg, '供应商编码'), 'FAC-BN1');
    await doChange(getByLabelText(facDlg, '供应商名称'), '新锐制衣厂');
    await doChange(getByLabelText(facDlg, '实际制作能力'), '大衣样衣');
    await doClick(getByRole(facDlg, 'button', { name: /保存|创建|添加/ }));
    expect(mocks.workspace.revision).toBe(13);
    await render(<DevCreatePage />);

    for (const dateInput of Array.from(host.querySelectorAll('input[type="date"]')) as HTMLInputElement[]) {
      if (!dateInput.value) await doChange(dateInput, '2027-03-15');
    }
    for (const ta of Array.from(host.querySelectorAll('textarea')) as HTMLTextAreaElement[]) {
      if (!ta.value) await doChange(ta, '开发目标说明');
    }
    await doClick(getByRole(host, 'button', { name: '下一步' }));

    // Step 4: 附件 -> self upload bumps 13 -> 14
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [new File(['img'], 'sketch.png', { type: 'image/png' })] } });
    });
    expect(mocks.workspace.revision).toBe(14);
    await render(<DevCreatePage />);
    await doClick(getByRole(host, 'button', { name: '下一步' }));

    // Step 5: 确认提交 -> development.submit must carry expectedRevision: 14
    await doClick(getByRole(host, 'button', { name: '创建开发案' }));
    const devSubmitCall = mocks.run.mock.calls.find(c => c[0]?.type === 'development.submit');
    expect(devSubmitCall).toBeTruthy();
    expect(devSubmitCall![1]).toEqual(expect.objectContaining({ expectedRevision: 14 }));
  });

  it('BN1-03: DevDetailPage NewRoundDialog auto-checks inline-created factory and advances dialog revision across self upload + inline factory', async () => {
    const dev = mocks.state!.devs[0];
    dev.closure = undefined;
    dev.billing = undefined;
    mocks.route = { view: 'development/detail', id: dev.id };
    await render(<DevDetailPage />);

    // Open actions -> 开新一轮
    await doClick(getByRole(host, 'button', { name: '更多' }));
    const actionsDlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
    await doClick(getByRole(actionsDlg, 'button', { name: '开新一轮' }));

    // Step 1 (参考版本) -> Step 2 (参与工厂)
    const roundDlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
    await doClick(getByRole(roundDlg, 'button', { name: /^下一步/ }));

    // Inline factory creation inside NewRoundDialog Step 2 bumps 12 -> 13 and auto-checks the new factory
    await doClick(getByRole(roundDlg, 'button', { name: '新增工厂' }));
    const dlgs = Array.from(document.body.querySelectorAll('[role="dialog"]')) as HTMLElement[];
    const facDlg = dlgs[dlgs.length - 1];
    await doChange(getByLabelText(facDlg, '供应商编码'), 'FAC-RD1');
    await doChange(getByLabelText(facDlg, '供应商名称'), '新一轮加工厂');
    await doChange(getByLabelText(facDlg, '实际制作能力'), '梭织成衣');
    await doClick(getByRole(facDlg, 'button', { name: /保存|创建|添加/ }));
    expect(mocks.workspace.revision).toBe(13);
    await render(<DevDetailPage />);

    // Verify new factory checkbox is checked inside NewRoundDialog
    const newFactoryCheckbox = getByLabelText(roundDlg, /新一轮加工厂/) as HTMLInputElement;
    expect(newFactoryCheckbox.checked).toBe(true);

    // Advance to Step 3 (要求与资料) -> fill requirement & upload attachment (bumps 13 -> 14)
    await doClick(getByRole(roundDlg, 'button', { name: /^下一步/ }));
    const reqTa = roundDlg.querySelector('textarea') as HTMLTextAreaElement | null;
    if (reqTa) await doChange(reqTa, '核对领口尺寸并打样');
    for (const dateInput of Array.from(roundDlg.querySelectorAll('input[type="date"]')) as HTMLInputElement[]) {
      if (!dateInput.value) await doChange(dateInput, '2027-03-20');
    }
    const roundFileInput = roundDlg.querySelector('input[type="file"]') as HTMLInputElement | null;
    if (roundFileInput) {
      await act(async () => {
        fireEvent.change(roundFileInput, { target: { files: [new File(['spec'], 'round.pdf', { type: 'application/pdf' })] } });
      });
    } else {
      await doClick(getByRole(roundDlg, 'button', { name: /^下一步/ }));
      const nextFileInput = roundDlg.querySelector('input[type="file"]') as HTMLInputElement;
      expect(nextFileInput).toBeTruthy();
      await act(async () => {
        fireEvent.change(nextFileInput, { target: { files: [new File(['spec'], 'round.pdf', { type: 'application/pdf' })] } });
      });
    }
    expect(mocks.workspace.revision).toBe(14);
    await render(<DevDetailPage />);

    // Advance to final step if needed and submit -> must send expectedRevision: 14
    const nextBtn = queryByRole(roundDlg, 'button', { name: /^下一步/ });
    if (nextBtn) await doClick(nextBtn);
    await doClick(getByRole(roundDlg, 'button', { name: /^建立 / }));
    const roundCall = mocks.run.mock.calls.find(c => c[0]?.type === 'development.round.create');
    expect(roundCall).toBeTruthy();
    expect(roundCall![1]).toEqual(expect.objectContaining({ expectedRevision: 14 }));
  });

  it('BN1-04: ProductionPage AcceptCompletionDialog advances expectedRevision after self DraftFiles upload', async () => {
    const prod = mocks.state!.productions[0];
    prod.closed = false;
    mocks.state!.fulfillment.productionFacts = [
      ...(mocks.state!.fulfillment.productionFacts || []).filter(f => f.productionId !== prod.id),
      {
        productionId: prod.id,
        sizes: [],
        release: { at: '2026-12-20T10:00:00Z', actor: '张业务', note: '已放行' },
        completion: {
          quantity: Math.max(1, prod.qty - 5),
          date: '2026-12-28',
          evidence: '工厂完工',
          fileIds: [],
          at: '2026-12-28T10:00:00Z',
          actor: '工厂',
        },
        intakes: [],
        observations: [],
      } as any,
    ];
    mocks.route = { view: 'production-board', productionId: prod.id };
    await render(<ProductionPage />);

    // Open AcceptCompletionDialog
    await doClick(getByRole(document.body, 'button', { name: '客户接受数量差异' }));
    const dlg = getByRole(document.body, 'dialog', { name: '登记客户接受数量差异' });

    // Upload completion evidence via DraftFiles (bumps 12 -> 13)
    const fileInput = dlg.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [new File(['doc'], 'accept.pdf', { type: 'application/pdf' })] } });
    });
    expect(mocks.workspace.revision).toBe(13);
    await render(<ProductionPage />);

    await doChange(dlg.querySelector('textarea')!, '客户书面确认接受短装 5 件');
    await doClick(getByRole(dlg, 'button', { name: /确认接受|保存/ }));
    const acceptCall = mocks.run.mock.calls.find(c => c[0]?.type === 'fulfillment.production.acceptCompletion');
    expect(acceptCall).toBeTruthy();
    expect(acceptCall![1]).toEqual(expect.objectContaining({ expectedRevision: 13 }));
  });

  it('BN1-05: EmailsPage ComposePane advances revision on self attachment upload and locks sender account on existing draft', async () => {
    mocks.state!.email.accounts = [
      { id: 'acc-1', displayName: '主业务邮箱', address: 'sales1@demo.local', aliases: ['alias1@demo.local'], kind: 'shared', memberIds: ['u-1'], signature: '', removed: false, failedFolders: [] } as any,
      { id: 'acc-2', displayName: '备用邮箱', address: 'sales2@demo.local', aliases: [], kind: 'shared', memberIds: ['u-1'], signature: '', removed: false, failedFolders: [] } as any,
    ];
    mocks.state!.email.messages = [];
    mocks.state!.email.drafts = [
      {
        id: 'draft-bn1',
        accountId: 'acc-1',
        from: 'sales1@demo.local',
        to: 'client@example.test',
        cc: '',
        bcc: '',
        subject: '草稿报价跟进',
        body: '初稿正文',
        template: '',
        fileIds: [],
        links: [],
        updatedAt: '2026-12-30T09:00:00Z',
        createdAt: '2026-12-30T09:00:00Z',
        updatedBy: '张业务',
      } as any,
    ];
    mocks.route = { view: 'emails', section: 'drafts', id: 'draft-bn1' };
    await render(<EmailsPage />);

    // Open draft edit
    await doClick(getByRole(host, 'button', { name: '继续编辑' }));

    // Switching sender account on existing draft disables 「保存草稿」 while keeping cross-mailbox direct send intact
    const senderSelect = getByLabelText(host, '发件人') as HTMLSelectElement;
    await doChange(senderSelect, 'acc-2\nsales2@demo.local');
    const saveDraftBtn = getByRole(host, 'button', { name: '保存草稿' }) as HTMLButtonElement;
    expect(saveDraftBtn.disabled).toBe(true);
    expect(saveDraftBtn.title).toContain('切回原邮箱保存草稿');
    await doChange(senderSelect, 'acc-1\nsales1@demo.local');
    expect((getByRole(host, 'button', { name: '保存草稿' }) as HTMLButtonElement).disabled).toBe(false);

    // Upload attachment inside ComposePane bumps 12 -> 13
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [new File(['att'], 'quote.pdf', { type: 'application/pdf' })] } });
    });
    expect(mocks.workspace.revision).toBe(13);
    await render(<EmailsPage />);

    await doClick(getByRole(host, 'button', { name: '保存草稿' }));
    const draftCall = mocks.run.mock.calls.find(c => c[0]?.type === 'email.draft.save');
    expect(draftCall).toBeTruthy();
    expect(draftCall![1]).toEqual(expect.objectContaining({ expectedRevision: 13 }));
  });

  it('BN1-06: OrderCreatePage, OrderSourceDialog, and orderExcelImport enforce orders:admin owner lock and manageableCustomerIds filter', async () => {
    const [custOwn, custOther] = mocks.state!.customers;
    mocks.perms = new Set<string>(['orders:write', 'orders:read', 'quotations:read', 'quotations:convert', 'relations:read']);
    mocks.workspace.access.manageableCustomerIds = [custOwn.id];
    mocks.route = { view: 'orders/new' };

    // 1) OrderCreatePage customer filter + ownerId lock
    await render(<OrderCreatePage />);
    const customerSelect = host.querySelector('[data-ai-guide="order-create.customer"]') as HTMLSelectElement;
    const customerOpts = Array.from(customerSelect.options).map(o => o.value);
    expect(customerOpts).toContain(custOwn.id);
    expect(customerOpts).not.toContain(custOther.id);

    await doChange(customerSelect, custOwn.id);
    await doClick(host.querySelector('[aria-label="常用季节快选"] button')!);
    await doClick(getByRole(host, 'button', { name: '下一步' }));
    await doChange(host.querySelector('input[name="order-line-0-name"]')!, '针织T恤');
    await doChange(host.querySelector('input[name="order-line-0-style"]')!, 'KT-01');
    await doChange(host.querySelector('input[name="order-line-0-qty"]')!, '100');
    await doChange(host.querySelector('input[name="order-line-0-price"]')!, '15');
    await doClick(getByRole(host, 'button', { name: '下一步' }));
    const ownerSelect = getByLabelText(host, '负责人') as HTMLSelectElement;
    expect(ownerSelect.disabled).toBe(true);

    // 2) OrderSourceDialog locks owner select when lacking orders:admin
    const quote = mocks.state!.market.quotations[0];
    quote.status = 'Accepted';
    quote.customerId = custOwn.id;
    quote.convertedOrderId = null;
    for (const ql of quote.lines) {
      delete ql.conversion;
      delete ql.skipped;
      ql.family = 'garment';
    }
    await render(<OrderSourceDialog open onClose={() => {}} type="garment" canWrite workspaceRevision={12} />);
    await doClick(getByRole(document.body, 'button', { name: /从报价转单/ }));
    const srcDlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
    const srcOwner = getByLabelText(srcDlg, '负责人') as HTMLSelectElement;
    expect(srcOwner.disabled).toBe(true);

    // 3) parseOrderImportRows rejects out-of-scope customer and cross-member owner when !canChangeOwner
    const parsed = parseOrderImportRows(
      [
        ['客户名称', '品名', '款号', '数量', '单位', '单价', '币种', '交期', '负责人'],
        [custOther.name, '测试外套', 'JK-1', '100', '件', '20', 'USD', '2027-03-01', '李同事'],
      ],
      {
        state: mocks.state!,
        members: [
          { id: 'u-1', name: '张业务', groups: ['garment', 'fabric'], owner: false },
          { id: 'u-2', name: '李同事', groups: ['garment', 'fabric'], owner: false },
        ],
        defaultOwnerId: 'u-1',
        defaultType: 'garment',
        canChangeOwner: false,
        manageableCustomerIds: [custOwn.id],
      },
    );
    expect(parsed.rows[0].errors.join('；')).toMatch(/可维护范围/);
    expect(parsed.rows[0].errors.join('；')).toMatch(/负责人/);
  });

  it('BN1-07: HomePage treats email-extraction-review tasks as controlled and shows inline guidance note', async () => {
    mocks.state!.tasks = [
      {
        id: 'task-mail-rev',
        title: '核对邮件提取的订单需求',
        due: '2026-12-30',
        done: false,
        kind: 'email-extraction-review',
        assigneeIds: ['u-1'],
        target: { view: 'emails', id: 'msg-1' },
      } as any,
    ];
    mocks.route = { view: 'cockpit' };
    await render(<HomePage />);

    // Open task management dialog via 「管理任务」
    await doClick(getByRole(host, 'button', { name: '管理任务' }));
    const dlg = document.body.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg).toBeTruthy();
    expect(getByText(dlg, '请在原邮件中记录处理结果')).toBeTruthy();
    expect(getByRole(dlg, 'button', { name: '打开事项' })).toBeTruthy();
    expect(queryByRole(dlg, 'button', { name: '保存状态' })).toBeNull();
  });

  it('BN1-08: SeasonWorkbench & MarketingPage filter leads by manageableCustomerIds, disable out-of-scope lead actions, and guard lookbook prepare', async () => {
    const [custOwn, custOther] = mocks.state!.customers;
    mocks.workspace.access.manageableCustomerIds = [custOwn.id];
    const show = mocks.state!.market.shows[0];
    mocks.state!.market.leads = [
      {
        id: 'lead-oos-1',
        name: '林买家',
        company: custOther.name,
        email: 'buyer@other.test',
        phone: '',
        demand: '春季夹克',
        source: 'show',
        parentId: show.id,
        customerId: custOther.id,
        status: 'Following',
        followUpDate: '2027-01-10',
        estimatedValue: '5000',
        actualValue: '0',
        currency: 'USD',
        convertedAt: null,
        fileIds: [],
        note: '',
        createdAt: '2026-12-20T10:00:00Z',
        updatedAt: '2026-12-20T10:00:00Z',
      } as any,
    ];

    // 1) SeasonWorkbench ShowDetail disables convert & write buttons on unowned out-of-scope customer lead
    mocks.route = { view: 'seasons', section: 'shows', id: show.id, detail: 'full' };
    await render(<SeasonWorkbench attachments={() => null} history={() => null} />);
    const convertBtn = getByRole(host, 'button', { name: '转入 CRM' }) as HTMLButtonElement;
    expect(convertBtn.disabled).toBe(true);
    expect(convertBtn.title).toContain('不在当前可维护范围内');
    const followBtn = getByRole(host, 'button', { name: '记录跟进' }) as HTMLButtonElement;
    expect(followBtn.disabled).toBe(true);

    // 2) MarketingPage Lookbooks disables 「准备资料」 when lookbook has archived product
    const archivedProd = mocks.state!.market.products[0];
    archivedProd.status = 'archived';
    mocks.state!.market.lookbooks = [
      {
        id: 'lb-bn1',
        name: '归档画册测试',
        customerId: custOwn.id,
        productIds: [archivedProd.id],
        status: 'Draft',
        preparedAt: null,
        snapshots: [],
        fileIds: [],
        note: '',
        createdAt: '2026-12-20T10:00:00Z',
        updatedAt: '2026-12-20T10:00:00Z',
      } as any,
    ];
    mocks.route = { view: 'marketing', section: 'lookbooks', id: 'lb-bn1', detail: 'full' };
    await render(<MarketingPage />);
    const prepareBtn = getByRole(host, 'button', { name: '准备资料' }) as HTMLButtonElement;
    expect(prepareBtn.disabled).toBe(true);
  });

  it('BN1-09: CustomerPage locks ownerId to current user in inline create page when lacking relations:admin', async () => {
    mocks.perms = new Set<string>(['relations:write', 'relations:read']);
    mocks.route = { view: 'crm' };
    await render(<CustomerPage />);

    await doClick(getByRole(host, 'button', { name: '新建客户' }));
    const ownerSelect = getByLabelText(host, '客户经理') as HTMLSelectElement;
    expect(ownerSelect.disabled).toBe(true);
    expect(Array.from(ownerSelect.options).map(o => o.value).filter(Boolean)).toEqual(['u-1']);
  });

  it('BN1-10: CalendarPage rejects repeat span > 366 days and locks target selection on email-linked events', async () => {
    // 1) Pure validation guard > 366 days
    expect(
      calendarFormError({ title: '周会', date: '2026-01-01', time: '09:00', repeat: 'week', until: '2027-01-03' }),
    ).toBe('重复最长一年');
    expect(
      calendarFormError({ title: '周会', date: '2026-01-01', time: '09:00', repeat: 'week', until: '2027-01-01' }),
    ).toBeNull();

    // 2) Email-linked calendar event disables 关联业务 select and preserves originalTarget on save
    mocks.state!.calendar = [
      {
        id: 'cal-mail-1',
        title: '邮件跟进提醒',
        date: '2026-12-30',
        time: '10:00',
        note: '原备注',
        ownerId: 'u-1',
        owner: '张业务',
        target: { view: 'emails', id: 'msg-99' },
      } as any,
    ];
    mocks.route = { view: 'calendar', section: '2026-12-30' };
    await render(<CalendarPage />);

    await doClick(getByText(host, '邮件跟进提醒'));
    const editor = host.querySelector('#mist-calendar-editor') as HTMLElement;
    expect(editor).toBeTruthy();
    const targetSelect = getByLabelText(editor, '关联业务') as HTMLSelectElement;
    expect(targetSelect.disabled).toBe(true);

    // Update note and save -> must preserve original email target
    await doChange(getByLabelText(editor, '安排说明'), '补充邮件跟进备注');
    await doClick(getByRole(editor, 'button', { name: '保存日程' }));
    const saveCall = mocks.run.mock.calls.find(c => c[0]?.type === 'calendar.save');
    expect(saveCall).toBeTruthy();
    expect(saveCall![0].payload.target).toEqual({ view: 'emails', id: 'msg-99' });
  });
});
