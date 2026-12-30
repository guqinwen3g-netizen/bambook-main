// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MistRoot } from '../../../../components/mist';
import { Nav } from '../nav';
import * as authRuntime from '../runtime/auth';
import { canOpenMistView } from '../routeAccess';
import { moduleSearchRecords } from '../runtime/search';
import { isRevisionConflictError, useRevisionLock } from './modules/useRevisionLock';
import { DevelopmentReferenceBacklinks } from './DevelopmentReferenceBacklinks';
import { createFulfillmentState } from '../../../../server/src/shared/mistFulfillment';
import { createMarketState } from '../../../../server/src/shared/mistMarket';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function mountNode(node: React.ReactElement) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root!.render(node);
  });
  return host;
}

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

function makeBaseState(): any {
  return {
    devs: [],
    drafts: [],
    versions: [],
    orders: [],
    orderLines: [],
    customers: [],
    invoices: [],
    fulfillment: createFulfillmentState(),
    market: createMarketState(),
    platform: { boms: [], risks: [], claims: [] },
  };
}

describe('Wave BS1 — 409 revision lock self-healing, supplier redaction in search/QC, and route/reference access guards', () => {
  it('BS1-01..05: isRevisionConflictError detects REVISION_CONFLICT / 409 and useRevisionLock.refreshOnConflict heals expectedRevision from getLiveRevision', () => {
    expect(isRevisionConflictError({ code: 'REVISION_CONFLICT', status: 409 })).toBe(true);
    expect(isRevisionConflictError({ status: 409 })).toBe(true);
    expect(isRevisionConflictError({ statusCode: 409 })).toBe(true);
    expect(isRevisionConflictError({ status: 409, code: 'CREDIT_FROZEN_OR_REVOKED' })).toBe(false);
    expect(isRevisionConflictError({ status: 422, code: 'VALIDATION' })).toBe(false);
    expect(isRevisionConflictError(null)).toBe(false);

    let liveRev = 10;
    let api: ReturnType<typeof useRevisionLock> | null = null;
    function Harness() {
      api = useRevisionLock('scope-a', 10, undefined, () => liveRev);
      return null;
    }
    mountNode(<Harness />);

    const snap = api!.capture();
    expect(snap.expectedRevision).toBe(10);

    // Concurrent background refresh advances live revision to 14 while dialog stays mounted
    liveRev = 14;
    let refreshed = false;
    act(() => {
      refreshed = api!.refreshOnConflict(snap, { code: 'REVISION_CONFLICT', status: 409 });
    });
    expect(refreshed).toBe(true);
    expect(snap.expectedRevision).toBe(14);
    expect(api!.capture().expectedRevision).toBe(14);
  });

  it('BS1-05: useRevisionLock.refreshOnConflict clears consumedRevision so retry after 409 carries fresh live revision', () => {
    let liveRev = 5;
    let api: ReturnType<typeof useRevisionLock> | null = null;
    function Harness() {
      api = useRevisionLock('scope-b', 5, undefined, () => liveRev);
      return null;
    }
    mountNode(<Harness />);

    const snap = api!.capture();
    act(() => {
      api!.recordReceipt(5, {}, snap.scope, snap.epoch);
    });
    expect(api!.capture().expectedRevision).toBeUndefined();

    liveRev = 8;
    act(() => {
      expect(api!.refreshOnConflict(snap, { code: 'REVISION_CONFLICT' })).toBe(true);
    });
    expect(snap.expectedRevision).toBe(8);
    expect(api!.capture().expectedRevision).toBe(8);
  });

  it('BS1-06 & BS1-10: moduleSearchRecords strips supplier/factory identity and masked placeholder when caller lacks suppliers view', () => {
    const state = makeBaseState();
    state.fulfillment.qcTasks.push({
      id: 'qc-bs1',
      code: 'QC-BS1-001',
      domain: 'garment',
      kind: 'production',
      state: 'pending',
      source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'line-1' },
      factory: '机密代工厂甲',
      inspector: '',
      due: '2026-12-31',
      note: '',
      createdAt: '2026-12-30T00:00:00.000Z',
      updatedAt: '2026-12-30T00:00:00.000Z',
    });
    state.fulfillment.purchases.push({
      id: 'po-bs1',
      code: 'PO-BS1-001',
      supplierId: 'sup-1',
      supplier: '已隐藏',
      domain: 'fabric',
      state: 'draft',
      currency: 'CNY',
      amount: 1000,
      lines: [],
      createdAt: '2026-12-30T00:00:00.000Z',
      updatedAt: '2026-12-30T00:00:00.000Z',
    });

    const noSupplierRecords = moduleSearchRecords(
      state,
      (v) => v === 'qc-workbench' || v === 'procurement',
    );
    const qcHit = noSupplierRecords.find((r) => r.id === 'qc-bs1');
    const poHit = noSupplierRecords.find((r) => r.id === 'po-bs1');
    expect(qcHit?.hint).toBe('');
    expect(qcHit?.keywords).not.toContain('机密代工厂甲');
    expect(poHit?.hint).toBe('');
    expect(poHit?.keywords).not.toContain('已隐藏');

    const withSupplierRecords = moduleSearchRecords(
      state,
      (v) => v === 'qc-workbench' || v === 'procurement' || v === 'suppliers',
    );
    expect(withSupplierRecords.find((r) => r.id === 'qc-bs1')?.hint).toBe('机密代工厂甲');
    expect(withSupplierRecords.find((r) => r.id === 'po-bs1')?.hint).toBe('');
  });

  it('BS1-07: DevelopmentReferenceBacklinks renders plain text instead of navigable TextLink when user lacks Development view access', () => {
    const state = makeBaseState();
    state.fulfillment.samples.push({
      id: 'smp-bs1',
      code: 'SMP-BS1',
      name: '样衣A',
      domain: 'garment',
      state: 'stored',
      source: { kind: 'manual' },
      createdAt: '2026-12-30T00:00:00.000Z',
      updatedAt: '2026-12-30T00:00:00.000Z',
    });
    state.devs.push({
      id: 'dev-bs1',
      code: 'DEV-BS1',
      name: '春季风衣开发',
      style: 'ST-01',
      stage: 'sampling',
      sampleReferences: [
        {
          id: 'ref-1',
          sampleId: 'smp-bs1',
          snapshots: [{ id: 'snap-1', at: '2026-12-30T00:00:00.000Z' }],
        },
      ],
    });

    const go = vi.fn();
    vi.spyOn(authRuntime, 'useOptionalMistSession').mockReturnValue({
      canAccessView: () => false,
      hasPermission: () => false,
    } as any);
    const container = mountNode(
      <MistRoot>
        <Nav.Provider value={{ route: { view: 'samples' }, go, openPalette: vi.fn(), openAI: vi.fn(), theme: 'light', toggleTheme: vi.fn() } as any}>
          <DevelopmentReferenceBacklinks state={state} sampleIds={['smp-bs1']} />
        </Nav.Provider>
      </MistRoot>,
    );

    expect(container.textContent).toContain('DEV-BS1');
    expect(container.querySelector('button[aria-label*="打开参考开发案"]')).toBeNull();
  });

  it('BS1-08 & RA-01: canOpenMistView enforces write-scope gates on creation targets and blocks workspace personal views in platform mode while allowing tenant members', () => {
    expect(
      canOpenMistView(
        { view: 'orders/new' },
        { canAccessView: () => true, platformOperator: false, hasPermission: () => false },
        false,
      ),
    ).toBe(false);

    expect(
      canOpenMistView(
        { view: 'orders/new' },
        { canAccessView: () => true, platformOperator: false, hasPermission: (s) => s === 'orders:write' },
        false,
      ),
    ).toBe(true);

    expect(
      canOpenMistView(
        { view: 'development', section: 'sourcing', id: 'new' },
        { canAccessView: () => true, platformOperator: false, hasPermission: () => false },
        false,
      ),
    ).toBe(false);

    // Tenant members can open approvals; platformOperator / platformCompany modes block approvals/notifications/search
    expect(
      canOpenMistView(
        { view: 'approvals' },
        { canAccessView: () => false, platformOperator: false, hasPermission: () => false },
        false,
      ),
    ).toBe(true);
    expect(
      canOpenMistView(
        { view: 'approvals' },
        { canAccessView: () => true, platformOperator: true, hasPermission: () => true },
        false,
      ),
    ).toBe(false);
    expect(
      canOpenMistView(
        { view: 'approvals' },
        { canAccessView: () => true, platformOperator: false, platformCompany: true, hasPermission: () => true },
        false,
      ),
    ).toBe(false);
  });
});
