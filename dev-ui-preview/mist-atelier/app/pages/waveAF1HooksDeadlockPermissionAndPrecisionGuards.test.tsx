// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { materialDeliveryFixture } from '../../../../server/src/mist/__tests__/materialDelivery';
import { materialDeliveryRows } from '../../../../server/src/shared/mistInternalFabric';
import { View } from '../../../../types';
import { Nav, type Route } from '../nav';

const env = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-af1', revision: 1, ownerId: 'user-af1', access: { companyLibrary: true } } as any,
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
  user: { id: 'user-af1', displayName: 'AF1 Tester' },
  sessionKey: 'af1-session',
  permissions: new Set<string>(),
  deniedViews: new Set<View>(),
}));

vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => env, useOptionalMistWorkspace: () => env }));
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

import { CompanySealsSection } from './modules/CompanySeals';
import { InternalFabricPanel } from './InternalFabricPanel';
import { OrderActualCostPanel } from './modules/OrderActualCostPanel';
import { QcDispositionPanel } from './modules/QcDispositionPanel';
import { MaterialDeliveryPanel } from './MaterialDeliveryPanel';
import { QuotationWorkbench } from './modules/QuotationsPage';
import { RisksPage } from './modules/RisksPage';
import { CustomsPage } from './modules/CustomsPage';
import { ReportSchedules } from './modules/ReportSchedules';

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
  ctx = { id: () => `af1-${++seq}`, actorName: 'AF1 Tester', now: '2026-12-28T03:00:00Z' };
  env.state = createMistState(ctx, 'demo');
  env.workspace = { id: 'ws-af1', revision: 1, ownerId: 'user-af1', access: { companyLibrary: true } };
  env.loading = false;
  env.saving = false;
  env.pending = null;
  env.pendingCreate = null;
  env.error = '';
  env.user = { id: 'user-af1', displayName: 'AF1 Tester' };
  env.sessionKey = 'af1-session';
  env.permissions = new Set<string>();
  env.deniedViews = new Set<View>();
  env.run.mockReset().mockResolvedValue({ result: { id: 'ok' }, revision: 2 });
  env.refresh.mockReset().mockResolvedValue(undefined);
  env.uploadFile.mockReset().mockResolvedValue({ id: 'file-1' });
  env.downloadFile.mockReset().mockResolvedValue(undefined);
  env.readFile.mockReset().mockResolvedValue(new Blob(['x'], { type: 'image/png' }));
  go.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  setInterfaceLanguage('zh-CN');
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});

describe('Wave AF1 Hooks stability, deadlock, permission, and precision guards', () => {
  it('AF1-01/02/03: transitions from null/early-return state to populated state without React Rules-of-Hooks violations', () => {
    const state = env.state!;
    const order = state.orders[0];
    const line = state.orderLines.find(l => l.orderId === order.id)!;

    // CompanySealsSection: state null -> populated
    env.state = null;
    act(() => root.render(wrap(<CompanySealsSection canManage />)));
    env.state = state;
    act(() => root.render(wrap(<CompanySealsSection canManage />)));

    // InternalFabricPanel: state null -> populated
    env.state = null;
    act(() => root.render(wrap(<InternalFabricPanel order={order} line={line} go={go} />)));
    env.state = state;
    act(() => root.render(wrap(<InternalFabricPanel order={order} line={line} go={go} />)));

    // OrderActualCostPanel: malformed materialCostBasis (early return) -> valid state
    const badState = {
      ...state,
      fulfillment: {
        ...state.fulfillment,
        purchases: [{ ...(state.fulfillment.purchases[0] || { id: 'po-1', orderId: order.id, kind: 'material', state: 'approved', currency: 'CNY', amount: Number.NaN }), orderId: order.id, kind: 'material', state: 'approved', currency: 'CNY', amount: Number.NaN }],
      },
    } as unknown as MistState;
    act(() => root.render(wrap(<OrderActualCostPanel state={badState} asOf="2026-12-28" canWrite busy={false} run={env.run} />)));
    act(() => root.render(wrap(<OrderActualCostPanel state={state} asOf="2026-12-28" canWrite busy={false} run={env.run} />)));
    expect(host.textContent).toBeTruthy();
  });

  it('AF1-04: QcDispositionPanel closes dirty dialog and releases PageNavigationGuard when canDispose is revoked', async () => {
    const state = env.state!;
    const prod = state.productions[0];
    const reportId = 'qcr-af1-1';
    state.fulfillment.qcReports.push({
      id: reportId,
      report: 'QCR-AF1-1',
      result: 'reject',
      reviewer: 'QC',
      reviewedAt: '2026-12-28T01:00:00Z',
      opinion: 'Defects found',
      fileIds: [],
    } as any);
    const task: any = {
      id: 'qct-af1-1',
      code: 'QC-AF1-1',
      kind: 'production',
      domain: 'garment',
      state: 'blocked',
      source: { kind: 'orderLine', orderId: prod.orderId, lineId: prod.lineId, productionId: prod.id },
      reportIds: [reportId],
      dispositions: [],
    };
    state.fulfillment.qcTasks.push(task);

    let navAllowed = false;
    let navCtrl: ReturnType<typeof usePageNavigationController> | null = null;
    function Harness({ canDispose }: { canDispose: boolean }) {
      const controller = usePageNavigationController();
      navCtrl = controller;
      return (
        <PageNavigationGuardContext.Provider value={controller.register}>
          {wrap(<QcDispositionPanel task={task} state={state} canDispose={canDispose} locked={false} />)}
        </PageNavigationGuardContext.Provider>
      );
    }

    act(() => root.render(<Harness canDispose />));
    await act(async () => getByRole(host, 'button', { name: '选择处置方式' }).click());
    const dialog = getByRole(document.body, 'dialog', { name: '不合格处置' });
    await setVal(getByRole(dialog, 'textbox', { name: '处置说明' }) as HTMLTextAreaElement, 'Rework seams');
    expect(navCtrl!.hasGuard()).toBe(true);

    // Revoke disposition permission while dirty
    act(() => root.render(<Harness canDispose={false} />));
    expect(queryByRole(document.body, 'dialog')).toBeNull();
    expect(navCtrl!.hasGuard()).toBe(false);

    // Unsaved navigation guard must be cleanly released
    act(() => {
      navCtrl!.attempt(() => {
        navAllowed = true;
      });
    });
    expect(navAllowed).toBe(true);
  });

  it('AF1-06: QuotationsPage distinguishes quotations:convert from orders:write and gates skipLines on quotations:write', () => {
    const state = env.state!;
    const q = state.market.quotations[0];
    q.status = 'Accepted';
    q.approval = undefined;
    q.convertedOrderId = undefined;
    q.convertedOrders = [];
    q.skippedLineIds = [];
    // User has quotations:write + orders:write, but NOT quotations:convert
    env.permissions = new Set(['quotations:write', 'orders:write']);

    act(() =>
      root.render(
        wrap(
          <QuotationWorkbench onCreate={vi.fn()} onEdit={vi.fn()} onRevise={vi.fn()} attachments={() => null} history={() => null} />,
          { view: 'quotations', id: q.id, detail: 'full' } as Route,
        ),
      ),
    );
    const convertBtn = getByRole(host, 'button', { name: '核对并转订单' }) as HTMLButtonElement;
    expect(convertBtn.disabled).toBe(true);
    expect(convertBtn.title).toContain('没有报价转订单权限');
    const skipBtn = getByRole(host, 'button', { name: '标记条目不再转' }) as HTMLButtonElement;
    expect(skipBtn.disabled).toBe(false);
  });

  it('AF1-07: RisksPage does not treat suppliers:write as risk write permission', () => {
    env.permissions = new Set(['suppliers:write']);
    act(() => root.render(wrap(<RisksPage />, { view: 'risks' })));
    expect(queryByRole(host, 'button', { name: '手工登记' })).toBeNull();
    expect(host.textContent).toContain('只读查看');
  });

  it('AF1-08: CustomsPage keeps rebate receive dialog open for invoices:reconcile-only user and closes it on revocation', async () => {
    const state = env.state!;
    const customs = state.fulfillment.customs[0];
    customs.status = 'cleared';
    customs.declarationNo = 'DEC-AF1-1';
    customs.clearedAt = '2026-12-20';
    const shipment = state.fulfillment.shipments.find(s => s.id === customs.shipmentId)!;
    shipment.state = 'departed';
    shipment.departedAt = '2026-12-19';
    state.receipts.push({
      id: 'rcpt-af1-cny',
      code: 'RC-AF1-CNY',
      date: '2026-12-25',
      payer: '税务局退税专户',
      currency: 'CNY',
      amount: 5000,
      remaining: 5000,
      ref: 'REB-001',
    } as any);
    (state as any).exportRebate = {
      rates: [],
      claims: [
        {
          id: 'claim-af1-1',
          code: 'RB-AF1-1',
          customsId: customs.id,
          shipmentId: shipment.id,
          declarationNo: customs.declarationNo,
          exportDate: '2026-12-19',
          filedAt: '2026-12-21',
          batchRef: 'BATCH-1',
          hsCode: '620342',
          rateId: 'rate-1',
          rate: 13,
          taxable: 10000,
          expected: 1300,
          state: 'approved',
          approved: { date: '2026-12-22', amount: 1300, ref: 'APP-1', actor: 'Finance', at: '2026-12-22T02:00:00Z' },
          lines: [],
          receipts: [],
        },
      ],
    };
    env.permissions = new Set(['invoices:read', 'tax:read', 'invoices:reconcile', 'sensitive:tax_base']);

    const renderCustoms = () =>
      act(() => root.render(wrap(<CustomsPage />, { view: 'customs', id: customs.id, section: 'rebate' })));

    renderCustoms();
    await act(async () => getByRole(host, 'button', { name: '勾稽到账' }).click());
    expect(getByRole(document.body, 'dialog', { name: '退税到账勾稽' })).toBeTruthy();

    // Revoking invoices:reconcile closes the dialog immediately
    env.permissions = new Set(['invoices:read', 'tax:read']);
    renderCustoms();
    expect(queryByRole(document.body, 'dialog', { name: '退税到账勾稽' })).toBeNull();
  });

  it('AF1-12: ReportSchedules closes open stop dialog for admin-only schedule when canAdmin is revoked', async () => {
    const state = env.state!;
    env.permissions = new Set(['reports:read', 'reports:admin', 'sensitive:profit']);
    (state as any).reportSchedules = [
      { id: 'rs-af1-margin', ownerId: env.user.id, kind: 'margin', every: 'week', day: 1, to: 'ops@example.com', active: true, note: '', createdAt: '2026-12-01T00:00:00Z' },
    ];
    const renderSchedules = (canAdmin: boolean) =>
      act(() => root.render(wrap(<ReportSchedules state={state} canAdmin={canAdmin} asOf="2026-12-28" />, { view: 'reports' })));

    renderSchedules(true);
    await act(async () => getByRole(host, 'button', { name: '停用' }).click());
    expect(getByRole(document.body, 'dialog')).toBeTruthy();

    renderSchedules(false);
    expect(queryByRole(document.body, 'dialog')).toBeNull();
  });

  it('AF1-14: MaterialDeliveryPanel accepts 0.1 + 0.2 <= 0.3 without IEEE-754 float rejection', async () => {
    const f = materialDeliveryFixture(10, false);
    const deliveryId = f.run({
      type: 'fulfillment.materials.deliver',
      payload: {
        id: f.purchaseId,
        targetProductionId: f.productionId,
        quantity: 0.3,
        rejected: 0,
        location: 'Factory',
        date: '2026-10-24',
        evidence: 'Direct 0.3m dispatch',
        fileIds: [],
      },
    }).id!;
    env.state = f.state;
    env.user = { id: 'garment', displayName: 'Garment Owner' };
    env.permissions = new Set(['orders:write']);

    act(() => root.render(wrap(<MaterialDeliveryPanel rows={materialDeliveryRows(env.state!)} />, { view: 'orders/detail', id: f.target.orderId })));
    await act(async () => getByRole(host, 'button', { name: '登记点收' }).click());
    const dialog = getByRole(document.body, 'dialog', { name: '物料点收' });
    await setVal(getByRole(dialog, 'spinbutton', { name: '接收数量' }) as HTMLInputElement, '0.1');
    await setVal(getByRole(dialog, 'spinbutton', { name: '拒收数量' }) as HTMLInputElement, '0.2');
    await setVal(getByRole(dialog, 'textbox', { name: '工厂点收依据' }) as HTMLTextAreaElement, '0.1 accepted + 0.2 rejected');
    await act(async () => getByRole(dialog, 'button', { name: '保存点收' }).click());

    expect(env.run).toHaveBeenCalledWith(
      {
        type: 'fulfillment.materials.confirm',
        payload: {
          id: deliveryId,
          kind: 'direct',
          acceptedQuantity: 0.1,
          rejectedQuantity: 0.2,
          expectedReceivingRevision: 0,
          evidence: '0.1 accepted + 0.2 rejected',
        },
      },
      { expectedRevision: 1 },
    );
  });
});
