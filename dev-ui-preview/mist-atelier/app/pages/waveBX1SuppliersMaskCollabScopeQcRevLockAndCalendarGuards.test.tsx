// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import * as authRuntime from '../runtime/auth';
import * as workspaceRuntime from '../runtime/workspace';
import { Nav } from '../nav';
import { isOrderWritableInScope } from './modules/PricingPage';
import { productionOptionLabel, sourceOptions } from './modules/fulfillmentKit';
import { LocalMesPage } from './modules/LocalMesPage';
import { SetupChecklist } from './SetupChecklist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeTestState() {
  let seq = 0;
  return createMistState(
    {
      id: () => `bx1-s-${++seq}`,
      now: '2026-10-20T09:00:00.000Z',
      actorId: 'u-sales-1',
      actorName: 'Sales Sim',
      can: () => true,
      accounts: [{ id: 'u-sales-1', name: 'Sales Sim', active: true }],
    },
    'Sim Co',
  );
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function mountNode(node: React.ReactElement) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(node);
  });
}

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
  vi.restoreAllMocks();
});

describe('Wave BX1 frontend collaboration scope, supplier masking, and revision guards', () => {
  it('BX1-A2: isOrderWritableInScope traverses real MistOrder collaboration edges (orderLines dev/quote, convertedOrderId, cycle-safe replacementSource)', () => {
    const state = makeTestState();
    state.devs = [
      { id: 'dev-collab', code: 'DEV-01', name: 'Jacket Dev', customerId: 'cust-other', ownerId: 'u-sales-1', values: {} } as any,
      { id: 'dev-foreign', code: 'DEV-02', name: 'Foreign Dev', customerId: 'cust-other', ownerId: 'u-other', values: {} } as any,
    ];
    state.market.quotations = [
      { id: 'qt-collab', code: 'QT-01', customerId: 'cust-other', convertedOrderId: 'ord-from-qt', lines: [] } as any,
      { id: 'qt-line', code: 'QT-02', customerId: 'cust-other', convertedOrderId: null, lines: [] } as any,
    ];
    state.orders = [
      { id: 'ord-from-dev-line', code: 'SO-01', customerId: 'cust-other', ownerId: 'u-other' } as any,
      { id: 'ord-product-bridge', code: 'SO-02', customerId: 'cust-other', ownerId: 'u-other' } as any,
      { id: 'ord-from-qt', code: 'SO-03', customerId: 'cust-other', ownerId: 'u-other' } as any,
      { id: 'ord-from-qt-line', code: 'SO-04', customerId: 'cust-other', ownerId: 'u-other' } as any,
      { id: 'ord-replacement', code: 'SO-05', customerId: 'cust-other', ownerId: 'u-other', replacementSource: { sourceOrderId: 'ord-from-dev-line' } } as any,
      { id: 'ord-cycle-a', code: 'SO-06', customerId: 'cust-other', ownerId: 'u-other', replacementSource: { sourceOrderId: 'ord-cycle-b' } } as any,
      { id: 'ord-cycle-b', code: 'SO-07', customerId: 'cust-other', ownerId: 'u-other', replacementSource: { sourceOrderId: 'ord-cycle-a' } } as any,
    ];
    state.orderLines = [
      { id: 'ln-1', orderId: 'ord-from-dev-line', sourceDevId: 'dev-collab', sourceProductId: '' } as any,
      { id: 'ln-2', orderId: 'ord-product-bridge', sourceDevId: 'dev-collab', sourceProductId: 'prod-shared' } as any,
      { id: 'ln-3', orderId: 'ord-from-qt-line', sourceQuotationId: 'qt-line' } as any,
    ];
    const access = {
      manageableCustomerIds: ['cust-own'],
      teamViews: {
        'team-1': [
          { kind: 'quotation', id: 'qt-collab' },
          { kind: 'quotation', id: 'qt-line' },
        ],
      },
    };
    expect(isOrderWritableInScope(state.orders[0], state, access, 'u-sales-1')).toBe(true);
    expect(isOrderWritableInScope(state.orders[1], state, access, 'u-sales-1')).toBe(false);
    expect(isOrderWritableInScope(state.orders[2], state, access, 'u-sales-1')).toBe(true);
    expect(isOrderWritableInScope(state.orders[3], state, access, 'u-sales-1')).toBe(true);
    expect(isOrderWritableInScope(state.orders[4], state, access, 'u-sales-1')).toBe(true);
    expect(isOrderWritableInScope(state.orders[5], state, access, 'u-sales-1')).toBe(false);
  });

  it('BX1-05: productionOptionLabel and sourceOptions omit supplier/factory names when canReadSuppliers is false', () => {
    const state = makeTestState();
    state.devs = [{ id: 'd-1', code: 'DEV-100', name: 'Coat', values: {} } as any];
    state.versions = [{ id: 'v-1', devId: 'd-1', label: 'V1', factory: 'Secret Mill Ltd', returnedAt: '2026-10-18' } as any];
    state.orders = [{ id: 'o-1', code: 'SO-100', customer: 'Alpha Buyer', type: 'garment' } as any];
    state.orderLines = [{ id: 'l-1', orderId: 'o-1', style: 'ST-100', name: 'Wool Coat', qty: 100, unit: '件' } as any];
    state.productions = [{ id: 'p-1', code: 'PRD-100', orderId: 'o-1', lineId: 'l-1', factory: 'Secret Garment Factory', closed: false } as any];

    const maskedProdLabel = productionOptionLabel(state, state.productions[0], false);
    expect(maskedProdLabel).not.toContain('Secret Garment Factory');
    const visibleProdLabel = productionOptionLabel(state, state.productions[0], true);
    expect(visibleProdLabel).toContain('Secret Garment Factory');

    const maskedOptions = sourceOptions(state, true, false);
    expect(maskedOptions.map(o => o.label).join(' ')).not.toContain('Secret Mill Ltd');
    expect(maskedOptions.map(o => o.label).join(' ')).not.toContain('Secret Garment Factory');
  });

  it('BX1-01: LocalMesPage masks supplier names in table, detail drawer, and filter dropdown without suppliers:read', () => {
    const state = makeTestState();
    state.orders = [{ id: 'o-mes', code: 'SO-MES-01', customer: 'Buyer Sim', type: 'garment' } as any];
    state.fulfillment.purchases = [
      {
        id: 'po-mes-1',
        code: 'PO-MES-01',
        orderId: 'o-mes',
        lineId: 'l-mes-1',
        kind: 'processing',
        domain: 'garment',
        state: 'approved',
        supplier: 'Confidential Dyeing Works',
        description: '成衣水洗加工',
        quantity: 200,
        received: 120,
        unit: '件',
        due: '2026-11-15',
      } as any,
      {
        id: 'po-mes-2',
        code: 'PO-MES-02',
        orderId: 'o-mes',
        lineId: 'l-mes-1',
        kind: 'processing',
        domain: 'garment',
        state: 'approved',
        supplier: 'Confidential Sewing Works',
        description: '成衣车缝加工',
        quantity: 200,
        received: 200,
        unit: '件',
        due: '2026-11-18',
      } as any,
    ];

    vi.spyOn(authRuntime, 'useMistSession').mockReturnValue({
      sessionKey: 'sess-bx1',
      user: { id: 'u-sales-1', displayName: 'Sales Sim' },
      hasPermission: (perm: string) => perm !== 'suppliers:read',
      canAccessView: () => true,
    } as any);
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue({
      state,
      workspace: { id: 'ws-bx1', revision: 7 },
      loading: false,
      error: '',
      refresh: vi.fn(),
    } as any);

    mountNode(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'mes', id: 'po-mes-1' } as any, go: vi.fn(), back: vi.fn(), canBack: false }}>
            <LocalMesPage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );

    expect(host!.textContent).toContain('PO-MES-01');
    expect(host!.textContent).toContain('已隐藏');
    expect(host!.textContent).not.toContain('Confidential Dyeing Works');
    expect(host!.textContent).not.toContain('Confidential Sewing Works');
  });

  it('BX1-10: SetupChecklist uses Math.max(getLiveRevision(), workspace.revision) when saving onboarding confirmation', async () => {
    const state = makeTestState();
    state.members = [{ userId: 'u-admin', name: 'Admin Sim', role: 'owner' } as any];
    const runSpy = vi.fn().mockResolvedValue({ revision: 16, result: {} });

    vi.spyOn(authRuntime, 'useOptionalMistSession').mockReturnValue({
      sessionKey: 'sess-setup',
      localMode: true,
      user: { id: 'u-admin', displayName: 'Admin Sim' },
    } as any);
    vi.spyOn(workspaceRuntime, 'useOptionalMistWorkspace').mockReturnValue({
      workspace: { id: 'ws-setup', revision: 9 },
      getLiveRevision: () => 15,
    } as any);

    mountNode(
      <MistRoot>
        <ToastProvider>
          <SetupChecklist
            state={state}
            workspace={{ id: 'ws-setup', revision: 9 }}
            canAdmin={true}
            go={vi.fn()}
            departments={[{ id: 'dept-biz', parentId: 'dept-root', status: 'active', businessAttributes: ['garment'] }]}
            userId="u-admin"
            run={runSpy}
          />
        </ToastProvider>
      </MistRoot>,
    );

    const soloBtn = Array.from(host!.querySelectorAll('button')).find(btn => btn.textContent?.includes('暂仅本人使用'));
    expect(soloBtn).toBeTruthy();
    await act(async () => {
      soloBtn!.click();
    });
    expect(runSpy).toHaveBeenCalledWith(
      { type: 'settings.update', payload: { onboarding: { soloAdmin: true } } },
      { expectedRevision: 15 },
    );
  });
});
