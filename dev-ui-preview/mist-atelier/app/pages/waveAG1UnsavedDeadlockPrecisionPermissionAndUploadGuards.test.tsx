// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider, UploadZone } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { MIST_FINANCE_SCOPES } from '../../../../server/src/shared/mistFinancePermissions';
import { View } from '../../../../types';
import { Nav, type Route } from '../nav';

const env = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-ag1', revision: 1, ownerId: 'user-ag1', access: { companyLibrary: true } } as any,
  loading: false,
  saving: false,
  pending: null as any,
  pendingCreate: null as any,
  error: '',
  run: vi.fn(),
  refresh: vi.fn(),
  uploadFile: vi.fn(),
  downloadFile: vi.fn(),
  readFile: vi.fn(),
  fileUrl: vi.fn(() => ''),
  user: { id: 'user-ag1', displayName: 'AG1 Tester' },
  sessionKey: 'ag1-session',
  permissions: new Set<string>(),
  deniedViews: new Set<View>(),
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => env,
  useOptionalMistWorkspace: () => env,
  mistApiRequest: vi.fn(),
}));
vi.mock('../runtime/auth', () => {
  const session = () => ({
    user: env.user,
    sessionKey: env.sessionKey,
    hasPermission: (p: string) => env.permissions.has(p),
    hasRole: () => false,
    canAccessView: (view: View) => !env.deniedViews.has(view),
  });
  return { useMistSession: session, useOptionalMistSession: session };
});
vi.mock('../runtime/reviews', () => ({ useOptionalMistReviews: () => null }));

import { OrderTerminationButton } from './OrderTermination';
import { BankAccountDialog, newAccountDraft } from './FinanceBankAccounts';
import { InternalDeliveryInbox } from './InternalDeliveryPanel';
import { isLineDepartedComplete, lineShipping } from './orderLineTrack';
import { OrderLineQuotationValue, OrderLineSourceValue } from './orderLineSource';
import { CustomerMailPanel } from './CustomerRelations';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let ctx: MistContext;
const go = vi.fn();

const setVal = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

function wrap(node: React.ReactNode, route: Route = { view: 'orders' }) {
  return (
    <MistRoot>
      <ToastProvider>
        <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() } as any}>
          {node}
        </Nav.Provider>
      </ToastProvider>
    </MistRoot>
  );
}

beforeEach(() => {
  setInterfaceLanguage('zh-CN');
  let seq = 0;
  ctx = { id: () => `ag1-${++seq}`, actorName: 'AG1 Tester', now: '2026-12-28T04:00:00Z' };
  env.state = createMistState(ctx, 'demo');
  env.workspace = { id: 'ws-ag1', revision: 1, ownerId: 'user-ag1', access: { companyLibrary: true } };
  env.loading = false;
  env.saving = false;
  env.pending = null;
  env.pendingCreate = null;
  env.error = '';
  env.run = vi.fn().mockResolvedValue({ revision: 2, result: {} });
  env.permissions = new Set<string>();
  env.deniedViews = new Set<View>();
  go.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

describe('Wave AG1 unsaved-deadlock, permission-edge, float-precision, view-gate & upload guards', () => {
  it('AG1-01: OrderTerminationButton releases useUnsavedGuard when order becomes ineligible while dirty', async () => {
    env.permissions.add('orders:write');
    const state = env.state!;
    const baseOrder = {
      ...state.orders[0],
      governance: {
        ...(state.orders[0] as any).governance,
        status: 'draft' as const,
      },
    };
    let navCtrl!: ReturnType<typeof usePageNavigationController>;
    const Harness = ({ order }: { order: any }) => {
      navCtrl = usePageNavigationController();
      return (
        <PageNavigationGuardContext.Provider value={navCtrl.register}>
          {wrap(<OrderTerminationButton state={state} order={order} busy={false} run={env.run} go={go} />)}
        </PageNavigationGuardContext.Provider>
      );
    };

    await act(async () => { root.render(<Harness order={baseOrder} />); });
    await act(async () => { getByRole(host, 'button', { name: '作废订单' }).click(); });
    const textarea = document.body.querySelector('[role="dialog"] textarea') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    await setVal(textarea, '客户取消打样单');
    expect(navCtrl.hasGuard()).toBe(true);

    // Order transitions to cancelled during background sync -> component returns null; guard MUST release!
    const cancelledOrder = {
      ...baseOrder,
      governance: { ...baseOrder.governance, status: 'cancelled' as const },
    };
    await act(async () => { root.render(<Harness order={cancelledOrder} />); });
    expect(navCtrl.hasGuard()).toBe(false);
    const proceeded = vi.fn();
    navCtrl.attempt(proceeded);
    expect(proceeded).toHaveBeenCalledTimes(1);
  });

  it('AG1-05: BankAccountDialog does not swallow dynamic permission revocation during in-flight save', async () => {
    env.permissions = new Set([MIST_FINANCE_SCOPES.voucher]);
    const onClose = vi.fn();
    const draft = newAccountDraft();

    await act(async () => { root.render(wrap(<BankAccountDialog draft={draft} used={false} onClose={onClose} />)); });
    expect(onClose).not.toHaveBeenCalled();

    // Simulate in-flight save while permission is dynamically revoked (e.g. 403 triggers session refresh)
    env.saving = true;
    env.permissions = new Set();
    await act(async () => { root.render(wrap(<BankAccountDialog draft={draft} used={false} onClose={onClose} />)); });
    expect(onClose).not.toHaveBeenCalled();

    // Once in-flight completes, the deferred revocation edge MUST fire and close the dialog
    env.saving = false;
    await act(async () => { root.render(wrap(<BankAccountDialog draft={draft} used={false} onClose={onClose} />)); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('AG1-09: InternalDeliveryPanel accepts 0.1 + 0.2 against 0.3 pending decimal fabric without IEEE-754 float error', async () => {
    env.permissions = new Set(['orders:read', 'orders:write']);
    const delivery = {
      id: 'idv-decimal-1',
      orderId: 'ord-internal-1',
      orderCode: 'SO-INT-01',
      lineId: 'line-int-1',
      lineName: '精选羊毛斜纹',
      style: 'FAB-03',
      productionId: 'prod-int-1',
      productionCode: 'PRD-INT-01',
      source: { kind: 'receipt' as const, receiptId: 'rec-1' },
      unit: '米',
      quantity: 0.3,
      intendedReceiver: '成衣组',
      receiverId: 'user-ag1',
      receiver: 'AG1 Tester',
      location: 'A仓',
      date: '2026-10-08',
      created: { actor: '面料组', at: '2026-10-08T08:00:00Z', evidence: '实交 0.3 米' },
      checks: [],
      returns: [],
    };
    env.state = {
      ...env.state!,
      internalDeliveries: [delivery as any],
    };

    await act(async () => {
      root.render(wrap(<InternalDeliveryInbox />, { view: 'orders', id: 'idv-decimal-1', section: 'internal-deliveries' }));
    });
    await act(async () => { getByRole(document.body, 'button', { name: '登记点收' }).click(); });

    const acceptedInput = document.body.querySelector('input[aria-label="接收数量"], input[type="number"]') as HTMLInputElement;
    const numberInputs = Array.from(document.body.querySelectorAll('[role="dialog"] input[type="number"]')) as HTMLInputElement[];
    expect(numberInputs.length).toBeGreaterThanOrEqual(2);
    await setVal(numberInputs[0] ?? acceptedInput, '0.1');
    await setVal(numberInputs[1], '0.2');
    const evidenceBox = document.body.querySelector('[role="dialog"] textarea') as HTMLTextAreaElement;
    await setVal(evidenceBox, '实收 0.1 米、色差拒收 0.2 米');

    await act(async () => { getByRole(document.body, 'button', { name: '保存点收' }).click(); });
    expect(env.run).toHaveBeenCalledWith(expect.objectContaining({
      type: 'order.internal.receive',
      payload: expect.objectContaining({ id: 'idv-decimal-1', accepted: 0.1, rejected: 0.2 }),
    }), { expectedRevision: 1 });
  });

  it('AG1-11: lineShipping & isLineDepartedComplete treat 0.1 + 0.7 departed as exact 0.8 ordered', () => {
    const state = env.state!;
    const line = { ...state.orderLines[0], id: 'line-dec-08', qty: 0.8, unit: '米' };
    const shipState: MistState = {
      ...state,
      orderLines: [line],
      fulfillment: {
        ...state.fulfillment,
        shipments: [
          { id: 's1', code: 'SHP-1', state: 'departed', plannedDate: '2026-10-01', lines: [{ orderId: line.orderId, lineId: line.id, quantity: 0.1 }] } as any,
          { id: 's2', code: 'SHP-2', state: 'departed', plannedDate: '2026-10-02', lines: [{ orderId: line.orderId, lineId: line.id, quantity: 0.7 }] } as any,
        ],
      },
    };
    const result = lineShipping(shipState, line);
    expect(result.planned).toBe(0.8);
    expect(result.departed).toBe(0.8);
    expect(result.variance).toBe(0);
    expect(isLineDepartedComplete(result.departed, line.qty)).toBe(true);
  });

  it('AG1-12 & AG1-14: source links and CustomerMailPanel downgrade/hide navigation when target views are denied', async () => {
    const state = env.state!;
    env.deniedViews = new Set([View.Products, View.Quotations, View.Emails]);
    const line = {
      ...state.orderLines[0],
      sourceProductId: state.market.products[0]?.id || 'prod-1',
      sourceQuotationId: state.market.quotations[0]?.id || 'quo-1',
    } as any;
    const customer = state.customers[0];

    await act(async () => {
      root.render(wrap(
        <>
          <OrderLineSourceValue state={state} line={line} go={go} />
          <OrderLineQuotationValue state={state} line={line} go={go} />
          <CustomerMailPanel customer={customer} state={state} />
        </>,
      ));
    });

    expect(host.querySelector('button[data-line-source]')).toBeNull();
    expect(host.querySelector('span[data-line-source]')).toBeTruthy();
    expect(host.querySelector('button[data-line-quotation]')).toBeNull();
    expect(host.querySelector('span[data-line-quotation]')).toBeTruthy();
    expect(queryByRole(host, 'button', { name: '打开智能邮箱' })).toBeNull();
  });

  it('AG1-15: UploadZone disabled prop blocks drag-and-drop and click callbacks', async () => {
    const onFiles = vi.fn();
    await act(async () => {
      root.render(wrap(<UploadZone disabled title="上传依据" onFiles={onFiles} />));
    });
    const zone = getByRole(host, 'button');
    expect(zone.getAttribute('aria-disabled')).toBe('true');
    const file = new File(['abc'], 'sample.pdf', { type: 'application/pdf' });
    await act(async () => {
      const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as any;
      dropEvent.dataTransfer = { files: [file] };
      zone.dispatchEvent(dropEvent);
    });
    expect(onFiles).not.toHaveBeenCalled();
  });
});
