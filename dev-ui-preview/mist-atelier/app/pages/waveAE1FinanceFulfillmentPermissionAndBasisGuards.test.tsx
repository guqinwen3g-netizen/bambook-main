// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { View } from '../../../../types';
import { Nav } from '../nav';

const env = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-ae1', revision: 1 } as { id: string; revision?: number },
  loading: false,
  saving: false,
  pending: null as any,
  run: vi.fn(),
  uploadFile: vi.fn(),
  downloadFile: vi.fn(),
  recover: vi.fn(),
  permissions: new Set<string>(),
  deniedViews: new Set<View>(),
}));

vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => env, useOptionalMistWorkspace: () => env }));
vi.mock('../runtime/marketQuotes', () => ({ useMarketQuotes: () => null }));
vi.mock('../runtime/auth', () => {
  const session = () => ({
    user: { id: 'user-ae1', displayName: 'Tester' },
    sessionKey: 'ae1-session',
    hasPermission: (p: string) => env.permissions.has(p),
    hasRole: () => false,
    canAccessView: (view: View) => !env.deniedViews.has(view),
  });
  return { useMistSession: session, useOptionalMistSession: session };
});

import { OrderActualCostPanel } from './modules/OrderActualCostPanel';
import { PrepaymentResidual } from './FinanceCloseout';
import { FxDialog, newFxDraft } from './FinanceBankAccounts';
import { RfqLedger } from './modules/SourcingRequests';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let ctx: MistContext;

beforeEach(() => {
  setInterfaceLanguage('zh-CN');
  let seq = 0;
  ctx = { id: () => `ae1-${++seq}`, actorName: 'Tester', now: '2026-12-28T03:00:00Z' };
  env.state = createMistState(ctx, 'demo');
  env.workspace = { id: 'ws-ae1', revision: 1 };
  env.loading = false;
  env.saving = false;
  env.pending = null;
  env.run.mockReset();
  env.run.mockResolvedValue({ result: { id: 'ok' }, revision: 2 });
  env.permissions = new Set<string>(['vouchers:write', 'fx:lock', 'procurement:write']);
  env.deniedViews = new Set<View>();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  setInterfaceLanguage('zh-CN');
  act(() => root.unmount());
  host.remove();
});

describe('Wave AE1 finance & fulfillment permission and basis guards', () => {
  it('AE1-01: defaults RegisterExpense basis to value when no shipments exist and closes dialog when canWrite is revoked', async () => {
    const state = env.state!;
    state.fulfillment.shipments = [];
    (state as any).fxPeriodRates = [{ id: 'fx-usd', currency: 'USD', month: '2026-12', rate: '7.100000' }];

    const renderPanel = (canWrite: boolean) => {
      act(() => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <OrderActualCostPanel state={state} asOf="2026-12-28" canWrite={canWrite} busy={false} run={env.run} />
            </ToastProvider>
          </MistRoot>,
        );
      });
    };

    renderPanel(true);
    await act(async () => {
      getByRole(host, 'button', { name: '登记费用' }).click();
    });
    const dialog = getByRole(document.body, 'dialog', { name: '登记费用' });
    const basisSelect = getByRole(dialog, 'combobox', { name: '分摊口径' }) as HTMLSelectElement;
    expect(basisSelect.value).toBe('value');

    renderPanel(false);
    expect(queryByRole(document.body, 'dialog', { name: '登记费用' })).toBeNull();
  });

  it('AE1-04: PrepaymentResidual gates refund reversal on canRefund rather than canMove', () => {
    const state = env.state!;
    const po = state.fulfillment.purchases[0];
    state.payables = {
      bills: [],
      payments: [],
      settlements: [],
      plans: [],
      deductions: [],
      prepaymentMoves: [
        {
          id: 'pm-refund-1',
          code: 'YF-REF-1',
          kind: 'refund',
          purchaseId: po.id,
          purchaseCode: po.code,
          supplierId: po.supplierId,
          supplier: po.supplier,
          currency: po.currency,
          amount: 100,
          date: '2026-12-20',
          reference: 'BANK-001',
          reason: 'Supplier refund',
          actor: 'Finance',
          at: '2026-12-20T02:00:00Z',
        },
      ],
    } as any;

    const onReverse = vi.fn();
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <PrepaymentResidual
              state={state}
              purchaseId={po.id}
              busy={false}
              canRefund={false}
              canMove={true}
              onRefund={vi.fn()}
              onTransfer={vi.fn()}
              onReverse={onReverse}
            />
          </ToastProvider>
        </MistRoot>,
      );
    });

    const reverseBtn = getByRole(host, 'button', { name: '冲回' }) as HTMLButtonElement;
    expect(reverseBtn.disabled).toBe(true);
    expect(reverseBtn.title).toContain('需要付款登记和核销权限');
  });

  it('AE1-13: FxDialog shows fx:lock permission hint for lock draft and closes on live permission revocation', () => {
    const state = env.state!;
    env.permissions = new Set<string>(['vouchers:write']); // lacks fx:lock
    const onClose = vi.fn();
    const lockDraft = newFxDraft('lock', state);

    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <FxDialog state={state} draft={lockDraft} onClose={onClose} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const dialog = getByRole(document.body, 'dialog', { name: '登记锁汇' });
    expect(dialog.textContent).toContain('需要锁汇权限才能登记。');
    expect(dialog.textContent).not.toContain('需要付款凭证权限才能登记。');
    expect(onClose).not.toHaveBeenCalled();

    // Now test dynamic revocation from true -> false closes the open FxDialog
    env.permissions = new Set<string>(['fx:lock']);
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <FxDialog key="revoke-test" state={state} draft={lockDraft} onClose={onClose} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(onClose).not.toHaveBeenCalled();
    env.permissions = new Set<string>([]);
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <FxDialog key="revoke-test" state={state} draft={lockDraft} onClose={onClose} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('AE1-14: RfqLedger hides email button when Emails view is denied and localizes MOQ/rank/pending list in en-US', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    env.permissions.add('suppliers:read');
    const state = createMistState(ctx, 'empty');
    state.orders = [{ id: 'o1', code: 'SO-G-1', type: 'garment', customer: 'Cust', ownerId: 'user-ae1', governance: { status: 'approved', contract: { kind: 'external' } } }] as any;
    state.orderLines = [{ id: 'l1', orderId: 'o1', name: 'Coat', style: 'C-01', qty: 100, unit: '件', price: 50 }] as any;
    state.market.suppliers = [
      { id: 's1', code: 'S1', name: 'Alpha Mill', type: '成衣加工', status: 'active', contacts: [{ name: 'A', email: 'a@example.test' }], fileIds: [], ratings: [] },
      { id: 's2', code: 'S2', name: 'Beta Mill', type: '成衣加工', status: 'active', contacts: [{ name: 'B', email: 'b@example.test' }], fileIds: [], ratings: [] },
      { id: 's3', code: 'S3', name: 'Gamma Mill', type: '成衣加工', status: 'active', contacts: [{ name: 'C', email: 'c@example.test' }], fileIds: [], ratings: [] },
      { id: 's4', code: 'S4', name: 'Delta Mill', type: '成衣加工', status: 'active', contacts: [{ name: 'D', email: 'd@example.test' }], fileIds: [], ratings: [] },
    ] as any;
    state.rfqs = [
      {
        id: 'rfq-1',
        code: 'RFQ-AE1',
        orderId: 'o1',
        lineId: 'l1',
        kind: 'processing',
        domain: 'garment',
        description: 'Coat CMT',
        quantity: 100,
        unit: '件',
        currency: 'CNY',
        due: '2099-02-10',
        destination: 'Warehouse',
        deadline: '2099-01-20',
        supplierIds: ['s1', 's2', 's3', 's4'],
        quotes: [
          { id: 'q1', supplierId: 's1', supplier: 'Alpha Mill', declined: false, declineReason: '', price: 100, currency: 'CNY', moq: 0, promisedDue: '2099-02-01', terms: 'TT30', validUntil: '2099-02-05', note: '', fileIds: [], at: ctx.now, actor: 'Tester' },
          { id: 'q2', supplierId: 's2', supplier: 'Beta Mill', declined: false, declineReason: '', price: 120, currency: 'CNY', moq: 0, promisedDue: '2099-02-01', terms: 'TT30', validUntil: '2099-02-05', note: '', fileIds: [], at: ctx.now, actor: 'Tester' },
        ],
        note: '',
        state: 'open',
        createdAt: ctx.now,
        actor: 'Tester',
      },
    ];
    env.state = state;
    env.deniedViews = new Set<View>([View.Emails]);

    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'procurement' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <RfqLedger state={state} day="2026-12-28" domain="garment" needle="" can locked={false} loading={false} open={vi.fn()} run={env.run} onPurchase={vi.fn()} onSupplier={vi.fn()} />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    await act(async () => {
      getByRole(host, 'row', { name: /RFQ-AE1/ }).click();
    });

    const detail = document.querySelector('[data-rfq-detail="rfq-1"]') as HTMLElement;
    expect(detail).not.toBeNull();
    expect(detail.textContent).not.toContain('MOQ 无');
    expect(detail.textContent).not.toContain('第 2');
    expect(detail.textContent).toContain('#2');
    expect(detail.textContent).toContain('Gamma Mill, Delta Mill');
    expect(detail.textContent).not.toContain('Gamma Mill、Delta Mill');
    expect(queryByRole(detail, 'button', { name: /Send RFQ by Email|用邮箱发询价函/i })).toBeNull();
  });
});
