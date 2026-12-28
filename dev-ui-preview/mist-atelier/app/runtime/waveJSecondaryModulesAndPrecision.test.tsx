// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { buildOrderMarginCny } from '../pages/modules/PlatformReports';
import { reportSheet } from '../pages/modules/ReportSchedules';
import { exactProductMinor } from '../pages/modules/InventoryPage';
import { PackingAssortmentDialog } from '../pages/modules/PackingAssortmentDialog';
import { downloadGeneratedBlob, flushPendingDownloadBlobs } from './exportRequests';
import { MistRoot } from '../../../../components/mist';

let host: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  flushPendingDownloadBlobs();
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
  vi.restoreAllMocks();
});

const emptyState = () => createMistState({ id: () => 'id', now: '2026-12-28T00:00:00Z', actorName: 'Test' }, 'empty');

describe('Wave J1 frontend precision, masking, dialog error and blob cleanup guards', () => {
  it('[J1 P1-3] reportSheet hides export rebate in scheduled cash report when workspace hides exportRebate', () => {
    const state = emptyState();
    state.receipts = [
      { id: 'rc-1', code: 'RC-1', date: '2026-12-10', payer: 'Demo Buyer', amount: 1000, remaining: 1000, currency: 'CNY', ref: 'T1', state: 'unmatched' },
    ];
    const hiddenSheet = reportSheet(state, 'cash', '2026-12-28', [{ key: 'exportRebate' }]);
    expect(hiddenSheet.rows.length).toBeGreaterThan(0);
    const rebateIdx = hiddenSheet.headers.indexOf('退税到账');
    expect(rebateIdx).toBeGreaterThan(-1);
    // 退税到账 column must NOT leak misleading numeric 0 when exportRebate is hidden
    expect(hiddenSheet.rows[0][rebateIdx]).not.toBe(0);
    expect(typeof hiddenSheet.rows[0][rebateIdx]).toBe('string');
  });

  it('[J1 P1-4] buildOrderMarginCny uses exact BigInt half-up FX math (11.00 USD * 7.145 -> 78.60 CNY, not 78.59)', () => {
    const state = emptyState();
    state.orders = [{
      id: 'o-fx',
      code: 'SO-FX-1',
      customerId: 'c1',
      customer: 'Demo Buyer',
      season: '26AW',
      type: 'garment',
      lines: 1,
      qty: 1,
      amount: 11,
      currency: 'USD',
      progress: 50,
      due: '2026-12-30',
      orderDate: '2026-12-01',
      createdAt: '2026-12-01T00:00:00Z',
      ownerId: 'u1',
      owner: 'Sales A',
      state: '生产中',
      tone: 'accent',
    } as any];
    state.fulfillment.purchases = [{
      id: 'po-fx',
      code: 'PO-FX-1',
      orderId: 'o-fx',
      lineId: 'l-fx',
      supplierId: 's1',
      supplier: 'Mill',
      quantity: 1,
      price: 11,
      currency: 'USD',
      state: 'approved',
    } as any];
    state.fxPeriodRates = [{ id: 'fx-1', month: '2026-12', currency: 'USD', rate: '7.145', source: 'PBOC', recordedAt: '2026-12-01T00:00:00Z', actor: 'Fin' } as any];

    const rows = buildOrderMarginCny(state, 'period', '2026-12', '2026-12-28');
    expect(rows).toHaveLength(1);
    expect(rows[0].revenueCny).toBe(78.6);
    expect(rows[0].costCny).toBe(78.6);
  });

  it('[J1 P1-6] exactProductMinor computes exact 2-decimal valuation cents for 4-decimal fabric qty * unitCost', () => {
    const minor = exactProductMinor(3.333, 12.345);
    expect(minor).toBe(4115);
    expect((minor! / 100).toFixed(2)).toBe('41.15');
  });

  it('[J1 P1-7] PackingAssortmentDialog displays error banner when async onSave rejects', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    const onSave = vi.fn(() => Promise.reject(new Error('箱数版本冲突，请重试')));
    act(() => {
      root!.render(
        <MistRoot>
          <PackingAssortmentDialog
            carton="1"
            quantity={10}
            spec={{ kind: 'size', sizes: ['S'], rows: [{ color: 'Black', quantities: { S: 10 } }] } as any}
            value={[{ color: 'Black', size: 'S', quantity: 10 }]}
            onClose={() => undefined}
            onSave={onSave}
          />
        </MistRoot>,
      );
    });

    const saveBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('确定'));
    expect(saveBtn).toBeTruthy();
    await act(async () => {
      saveBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('箱数版本冲突，请重试');
  });

  it('[J1 P2-12] downloadGeneratedBlob revokes pending Blob URLs immediately on session-cleared event', () => {
    const created: string[] = [];
    const revoked: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const u = `blob:dl-${created.length + 1}`;
      created.push(u);
      return u;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => {
      revoked.push(u);
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    downloadGeneratedBlob(new Blob(['zip-bytes'], { type: 'application/zip' }), 'bundle.zip', { revokeAfter: 30_000 });
    expect(created).toEqual(['blob:dl-1']);
    expect(revoked).toEqual([]);

    window.dispatchEvent(new Event('bambook:mist:session-cleared'));
    expect(revoked).toEqual(['blob:dl-1']);
  });
});
