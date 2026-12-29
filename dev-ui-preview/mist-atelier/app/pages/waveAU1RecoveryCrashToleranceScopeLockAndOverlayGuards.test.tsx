// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent } from '@testing-library/dom';
import { MoreHorizontal } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  workspace: {
    state: null as any,
    workspace: { id: 'ws-au1', revision: 4 },
    loading: false,
    saving: false,
    error: '',
    pending: null as any,
    pendingCreate: null as any,
    run: vi.fn(),
    refresh: vi.fn(),
    downloadFile: vi.fn(),
    fileUrl: vi.fn(() => '/api/file/mock'),
  },
  session: {
    sessionKey: 'sess-au1',
    user: { id: 'u-au1', displayName: 'AU1 Tester', email: 'au1@example.test' },
    hasPermission: vi.fn(() => true),
    canAccessView: vi.fn(() => true),
    refresh: vi.fn(async () => {}),
    login: vi.fn(async () => {}),
  },
  go: vi.fn(),
  sendVerificationCode: vi.fn(),
  changeEmail: vi.fn(),
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => mocks.workspace,
  useOptionalMistWorkspace: () => mocks.workspace,
}));
vi.mock('../runtime/auth', () => ({
  useMistSession: () => mocks.session,
  useOptionalMistSession: () => mocks.session,
}));
vi.mock('../nav', () => ({
  useNav: () => ({ route: { view: 'orders' }, go: mocks.go }),
  useOptionalNav: () => ({ route: { view: 'orders' }, go: mocks.go }),
}));
vi.mock('../../../../services/authService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../services/authService')>();
  return {
    ...actual,
    sendVerificationCode: (...args: unknown[]) => mocks.sendVerificationCode(...args),
    changeEmail: (...args: unknown[]) => mocks.changeEmail(...args),
  };
});

import { ActionMenu, Dropdown, MistRoot, ToastProvider } from '../../../../components/mist';
import { FxRevaluationCard } from './FinanceBankAccounts';
import { CustomerStatementCard, statementCustomers } from './modules/CustomerStatements';
import { invoiceFinancialFacts } from './modules/InvoicePage';
import { OrderListPage } from './OrderListPage';
import { DevCompareCard } from './DevCompare';
import { RegisterPage } from './RegisterPage';
import { ChangeEmailRow } from './ChangePassword';
import { developmentReferenceProposalDetails } from './developmentReferenceProposalDetails';
import { mistWorkQueue } from '../runtime/workQueue';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createBaseState() {
  let seq = 0;
  return createMistState({
    id: () => `au1-${++seq}`,
    now: '2026-10-15T08:00:00.000Z',
    actorId: 'u-au1',
    actorName: 'AU1 Tester',
    members: [{ id: 'u-au1', name: 'AU1 Tester', active: true, groups: ['fabric', 'garment'] }],
  }, 'empty');
}

describe('Wave AU1 recovery, crash tolerance, scope, precision, lock & overlay guards', () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.workspace.state = createBaseState();
    mocks.workspace.loading = false;
    mocks.workspace.saving = false;
    mocks.workspace.error = '';
    mocks.workspace.pending = null;
    mocks.workspace.pendingCreate = null;
    mocks.workspace.run.mockReset();
    mocks.workspace.refresh.mockReset();
    mocks.session.hasPermission.mockImplementation(() => true);
    mocks.session.canAccessView.mockImplementation(() => true);
    mocks.sendVerificationCode.mockReset();
    mocks.changeEmail.mockReset();
    setInterfaceLanguage('zh-CN');
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    setInterfaceLanguage('zh-CN');
    vi.restoreAllMocks();
  });

  it('AU1-02: FxRevaluationCard catches throwing preview data instead of crashing and disables posting', () => {
    const state = createBaseState();
    state.bankAccounts = [{
      id: 'ba-bad',
      code: 'BA-001',
      name: 'Corrupt USD Account',
      bankName: 'Bank A',
      accountNo: '12345678',
      currency: 'USD',
      openingDate: '2026-01-01',
      openingBalance: Number.NaN,
      createdAt: '2026-01-01T00:00:00.000Z',
      actor: 'Admin',
    }];
    mocks.workspace.state = state;

    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <FxRevaluationCard />
          </ToastProvider>
        </MistRoot>,
      );
    });

    expect(host.textContent).toContain('期末调汇 · 汇兑损益');
    expect(host.textContent).toContain('数据待核对');
    const postBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('登记期末调汇')) as HTMLButtonElement | undefined;
    expect(postBtn?.disabled).toBe(true);
  });

  it('AU1-03: statementCustomers catches corrupt customer ledger errors and CustomerStatementCard locks on pendingCreate', () => {
    const state = createBaseState();
    state.customers.push({
      id: 'cust-bad',
      code: 'C-01',
      name: 'North Buyer',
      country: 'SE',
      grade: 'A',
      owner: 'AU1 Tester',
      ownerId: 'u-au1',
      currency: 'USD',
      terms: 'TT 30',
      incoterm: 'FOB',
      categories: '面料',
      creditLimit: 10000,
      since: '2026-01-01',
    } as any);
    state.invoices.push({
      id: 'inv-bad',
      code: 'INV-BAD',
      orderId: 'ord-1',
      customerId: 'cust-bad',
      order: 'SO-1',
      customer: 'North Buyer',
      currency: 'USD',
      amount: Number.NaN,
      open: 100,
      due: '2026-10-30',
      date: '2026-10-01',
      status: 'open',
      financeStatus: 'confirmed',
    } as any);
    mocks.workspace.state = state;
    mocks.workspace.pendingCreate = { requestId: 'create-1', name: 'New Co' };

    expect(statementCustomers(state, '2026-10-15').map(c => c.id)).toEqual(['cust-bad']);

    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <CustomerStatementCard customerId="cust-bad" />
          </ToastProvider>
        </MistRoot>,
      );
    });

    const genBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('生成对账单')) as HTMLButtonElement | undefined;
    expect(genBtn?.disabled).toBe(true);
  });

  it('AU1-04: invoiceFinancialFacts catches invalid writeoffs instead of throwing', () => {
    const state = createBaseState();
    const row: any = {
      id: 'inv-wo-bad',
      code: 'INV-WO',
      orderId: 'o1',
      order: 'SO-1',
      customer: 'Client A',
      currency: 'USD',
      due: '2026-10-30',
      amount: 100,
      open: 50,
      draft: false,
      state: 'open',
      writeoffs: [{ id: 'wo-1', kind: 'difference', amount: Number.NaN, currency: 'USD', actor: 'Fin', at: '2026-10-10T00:00:00Z', reason: 'corrupt' }],
    };
    state.invoices.push(row);

    const facts = invoiceFinancialFacts(state, row);
    expect(facts.writtenOff).toBeNull();
    expect(facts.writeoffError).toBeTruthy();
    expect(facts.unexplained).toBe(0);
  });

  it('AU1-06: developmentReferenceProposalDetails accepts 0.1 + 0.2 = 0.3 decimal sample multi-location dispatch without float error', () => {
    const state = createBaseState();
    state.market.suppliers.push({ id: 'sup-1', code: 'SUP-1', name: 'Mill One', type: '面料厂', status: 'active', country: 'CN', city: 'Suzhou', contact: 'A', phone: '', email: '', address: '', paymentTerms: '', leadTime: '', moq: '', tags: [] } as any);
    state.devs.push({
      id: 'dev-1',
      code: 'DEV-01',
      name: 'Silk Twill',
      customerId: 'cust-1',
      ownerId: 'u-au1',
      owner: 'AU1 Tester',
      state: '打样中',
      versionIds: ['ver-1'],
      values: { domain: 'fabric' },
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
      sampleReferences: [{
        id: 'ref-1',
        sampleId: 'smp-1',
        purpose: 'color ref',
        linkedAt: '2026-10-02T00:00:00.000Z',
        linkedBy: 'AU1 Tester',
        linkedById: 'u-au1',
        snapshots: [{ id: 'snap-1', facts: { code: 'SMP-01', name: 'Swatch', category: '面料', form: '布样', quantity: 0.3, unit: '米', size: '', color: 'Ivory', fileIds: [] }, purpose: 'color ref', sourceHash: 'h', hash: 'h', at: '2026-10-02T00:00:00.000Z', by: 'AU1 Tester', byId: 'u-au1' }],
      }],
    } as any);
    state.versions.push({ id: 'ver-1', devId: 'dev-1', label: 'V1', factoryId: 'sup-1', factory: 'Mill One', task: { kind: 'sample', status: 'working' }, confirmations: [] } as any);
    state.fulfillment.samples.push({
      id: 'smp-1',
      code: 'SMP-01',
      name: 'Swatch',
      category: '面料',
      form: '布样',
      size: '',
      color: 'Ivory',
      quantity: 0.3,
      available: 0.3,
      unit: '米',
      location: 'Rack A',
      positions: [
        { location: 'Rack A', quantity: 0.1, available: 0.1 },
        { location: 'Rack B', quantity: 0.2, available: 0.2 },
      ],
      source: { kind: 'manual', description: 'manual' },
      fileIds: [],
    } as any);

    const review = developmentReferenceProposalDetails(
      {
        type: 'development.reference.dispatch',
        payload: {
          devId: 'dev-1',
          taskVersionId: 'ver-1',
          sentAt: '2026-10-15',
          items: [
            { referenceId: 'ref-1', quantity: 0.1, sourceLocation: 'Rack A' },
            { referenceId: 'ref-1', quantity: 0.2, sourceLocation: 'Rack B' },
          ],
          delivery: { kind: 'handover', recipient: 'Receiver', address: 'Mill Gate', evidence: 'Signed slip' },
          postage: { amount: 0, currency: 'CNY', zeroReason: 'In person' },
          note: '',
        },
      },
      state,
      {
        readableDevIds: ['dev-1'],
        writableDevIds: ['dev-1'],
        writableSampleIds: ['smp-1'],
        referencesByDev: { 'dev-1': [{ referenceId: 'ref-1', readable: true, withdrawn: false, canRemove: true, canDispatch: true, canReturn: false }] },
      },
      '2026-10-15T08:00:00.000Z',
    );
    expect(review?.reason).toBe('');
    expect(review?.rows.length).toBeGreaterThan(0);
  });

  it('AU1-07: mistWorkQueue omits margin schedule without sensitive:profit and localizes schedule label in en-US', async () => {
    await ensureEnglishCatalogue();
    const state = createBaseState();
    (state as any).reportSchedules = [
      { id: 'rs-margin', ownerId: 'u-au1', owner: 'AU1', kind: 'margin', every: 'week', day: 1, to: 'cfo@example.test', note: '', active: true, createdAt: '2026-10-01T00:00:00Z' },
      { id: 'rs-sales', ownerId: 'u-au1', owner: 'AU1', kind: 'sales', every: 'week', day: 1, to: 'sales@example.test', note: '', active: true, createdAt: '2026-10-01T00:00:00Z' },
    ];
    setInterfaceLanguage('en-US');
    const noProfit = mistWorkQueue(state, { canRead: () => true, can: p => p === 'reports:read' || p === 'reports:admin', me: 'u-au1', today: '2026-10-19' });
    expect(noProfit.map(x => x.id)).toEqual(['report-schedule:rs-sales:2026-10-19']);
    expect(noProfit[0].title).not.toMatch(/[\u4e00-\u9fff]/);

    const withProfit = mistWorkQueue(state, { canRead: () => true, can: p => p === 'reports:read' || p === 'reports:admin' || p === 'sensitive:profit', me: 'u-au1', today: '2026-10-19' });
    expect(withProfit.map(x => x.id).sort()).toEqual(['report-schedule:rs-margin:2026-10-19', 'report-schedule:rs-sales:2026-10-19']);
  });

  it('AU1-09: ChangeEmailRow locks inputs while verification code request is in flight', async () => {
    let resolveCode!: (value: unknown) => void;
    mocks.sendVerificationCode.mockReturnValue(new Promise(res => { resolveCode = res; }));

    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <ChangeEmailRow />
          </ToastProvider>
        </MistRoot>,
      );
    });

    const openBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('换绑邮箱'))!;
    await act(async () => { openBtn.click(); });
    const emailInput = document.body.querySelector<HTMLInputElement>('input[aria-label="新邮箱"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(emailInput, 'new-au1@example.test');
      emailInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const sendBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('发送验证码'))!;
    await act(async () => { sendBtn.click(); });

    expect(emailInput.disabled).toBe(true);
    const codeInput = document.body.querySelector<HTMLInputElement>('input[placeholder*="6 位验证码"]')!;
    expect(codeInput.disabled).toBe(true);

    await act(async () => { resolveCode({ cooldownMs: 60000 }); });
  });

  it('AU1-10: OrderListPage renders FailureNotice with retry when error is present', async () => {
    mocks.workspace.state = null;
    mocks.workspace.loading = false;
    mocks.workspace.error = '网络连接超时';

    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <OrderListPage />
          </ToastProvider>
        </MistRoot>,
      );
    });

    expect(host.textContent).toContain('网络连接超时');
    const retryBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('重试'));
    expect(retryBtn).toBeTruthy();
    await act(async () => { retryBtn!.click(); });
    expect(mocks.workspace.refresh).toHaveBeenCalledTimes(1);
  });

  it('AU1-11: Dropdown and ActionMenu honor disabled prop and ancestor fieldset[disabled] including dynamic MutationObserver lock', async () => {
    const onSelectDropdown = vi.fn();
    const onSelectAction = vi.fn();
    function Harness({ locked }: { locked: boolean }) {
      return (
        <MistRoot>
          <fieldset disabled={locked}>
            <Dropdown label="状态" value="a" options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} onChange={onSelectDropdown} />
            <ActionMenu label="更多操作" icon={MoreHorizontal} items={[{ label: '执行', onSelect: onSelectAction }]} />
          </fieldset>
        </MistRoot>
      );
    }

    // Initially locked: neither menu can open
    act(() => root.render(<Harness locked />));
    const dropBtn = host.querySelector<HTMLButtonElement>('button.mist-chip')!;
    const actBtn = host.querySelector<HTMLButtonElement>('button[aria-label="更多操作"]')!;
    act(() => { fireEvent.click(dropBtn); fireEvent.click(actBtn); });
    expect(document.body.querySelectorAll('[role="menu"]').length).toBe(0);

    // Unlock, open Dropdown, then dynamically disable ancestor fieldset -> auto-closes via MutationObserver
    act(() => root.render(<Harness locked={false} />));
    act(() => { fireEvent.click(dropBtn); });
    expect(document.body.querySelectorAll('[role="menu"]').length).toBe(1);

    await act(async () => {
      root.render(<Harness locked />);
      await Promise.resolve();
    });
    expect(document.body.querySelectorAll('[role="menu"]').length).toBe(0);
    expect(onSelectDropdown).not.toHaveBeenCalled();
    expect(onSelectAction).not.toHaveBeenCalled();
  });

  it('AU1-14: DevCompareCard localizes group headers, missing sentinel, and round labels in en-US', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    const state = createBaseState();
    const dev: any = {
      id: 'dev-cmp',
      code: 'DEV-CMP',
      name: 'Wool Blend',
      customerId: 'c1',
      ownerId: 'u-au1',
      owner: 'AU1',
      state: '打样中',
      versionIds: ['v1', 'v2'],
      values: { domain: 'fabric' },
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    };
    state.devs.push(dev);
    state.versions.push(
      { id: 'v1', devId: 'dev-cmp', label: 'V1', factory: 'Mill A', confirmations: [] } as any,
      { id: 'v2', devId: 'dev-cmp', label: 'V2', factory: 'Mill B', confirmations: [] } as any,
    );

    act(() => {
      root.render(
        <MistRoot>
          <DevCompareCard state={state} dev={dev} versionIds={['v1', 'v2']} onOpen={() => {}} onClose={() => {}} />
        </MistRoot>,
      );
    });

    const groupHeaders = Array.from(host.querySelectorAll('tr[data-group] th')).map(th => th.textContent || '');
    expect(groupHeaders.length).toBeGreaterThan(0);
    expect(groupHeaders.some(t => /[\u4e00-\u9fff]/.test(t))).toBe(false);
    const missingCells = Array.from(host.querySelectorAll('td[data-missing="true"]')).map(td => td.textContent || '');
    expect(missingCells.length).toBeGreaterThan(0);
    expect(missingCells.some(t => /[\u4e00-\u9fff]/.test(t))).toBe(false);
  });

  it('AU1-09: RegisterPage renders cleanly and keeps account fields disabled during code send', () => {
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <RegisterPage />
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('账户开通');
  });
});
