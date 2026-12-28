// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { reviewSignatureImage, type MistReview } from '../runtime/reviews';
import { sanitizeExportFilename, trackPendingBlobUrl } from '../runtime/exportRequests';
import { assertSafeRasterBlob, isSafePublicImageUrl } from '../../../../services/safeImageBlob';
import { buildOrderMargin, buildOrderMarginCny } from './modules/PlatformReports';
import { reportSheet } from './modules/ReportSchedules';
import { usePdfPreviewPrint } from '../runtime/pdfPreviewPrint';
import { MistRoot } from '../../../../components/mist';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `an1-${++seq}`,
    consumeBusinessNumber: (p: string) => `${p}-2026-0001`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'u-1',
    actorName: 'Tester',
    members: [{ id: 'u-1', name: 'Tester', active: true, groups: ['fabric', 'garment'] }],
  };
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-15T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.orders.push({
    id: 'ord-1',
    code: 'SO-F-2026-001',
    customerId: 'cust-1',
    customer: 'Nordic Co',
    type: 'fabric',
    season: 'AW26',
    currency: 'USD',
    amount: 10000,
    qty: 100,
    due: '2026-12-01',
    owner: 'Tester',
    ownerId: 'u-1',
    state: '生产中',
    tone: 'accent',
    progress: 20,
    createdAt: ctx.now,
    governance: { status: 'approved', contract: { kind: 'external' } },
  } as any);
  state.fxPeriodRates = [{ id: 'fx-1', month: '2026-10', currency: 'USD', rate: '7.2', source: 'PBOC', at: ctx.now, actor: 'Fin' } as any];
  state.fulfillment.purchases.push({
    id: 'po-1',
    code: 'PO-2026-001',
    orderId: 'ord-1',
    lineId: 'line-1',
    supplierId: 'sup-1',
    supplier: 'Mill A',
    item: 'Wool',
    quantity: 100,
    received: 0,
    unit: '米',
    price: 0,
    priceMasked: true,
    currency: 'USD',
    due: '2026-11-20',
    state: 'approved',
    destination: 'warehouse',
    location: '上海仓',
    terms: '月结',
    note: '',
    fileIds: [],
  } as any);
  return state;
}

describe('Wave AN1 — SVG XSS sanitization, priceMasked margin protection, raster MIME guard, filename Bidi/reserved, and popup cleanup', () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    host?.remove();
    host = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('AN1-01: reviewSignatureImage sanitizes SVG scripts/handlers into opaque data:image/svg+xml URL without creating same-origin blob: URLs', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL');
    const maliciousSvg = '<svg xmlns="http://www.w3.org/2000/svg" onload="xss(1)"><script>xss(2)</script><path d="M0 0 L10 10" onclick="xss(3)"/></svg>';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(maliciousSvg, { status: 200, headers: { 'Content-Type': 'image/svg+xml' } })));

    const row = {
      id: 'rev-an1',
      workspaceId: 'ws-1',
      workspaceName: 'Demo',
      revision: 1,
      canDecide: false,
      signatureFileId: 'sig-xss',
    } as unknown as MistReview;

    const url = await reviewSignatureImage(row);
    expect(createUrl).not.toHaveBeenCalled();
    expect(url).toMatch(/^data:image\/svg\+xml;base64,/);
    const decoded = atob(url!.slice('data:image/svg+xml;base64,'.length));
    expect(decoded).not.toContain('<script');
    expect(decoded).not.toContain('onload');
    expect(decoded).not.toContain('onclick');
    expect(decoded).toContain('<path');
  });

  it('AN1-02: buildOrderMargin, buildOrderMarginCny, and reportSheet mark priceMasked purchases as masked instead of fake 0 cost / 100% margin', () => {
    const state = makeState();
    const orig = buildOrderMargin(state);
    expect(orig).toHaveLength(1);
    expect(orig[0].status).toBe('masked');
    expect(orig[0].margin).toBeNull();
    expect(orig[0].rate).toBeNull();

    const cny = buildOrderMarginCny(state, 'period', '2026-10', '2026-10-15');
    expect(cny).toHaveLength(1);
    expect(cny[0].status).toBe('masked');
    expect(cny[0].costCny).toBeNull();
    expect(cny[0].marginEx).toBeNull();
    expect(cny[0].marginIn).toBeNull();

    const sheet = reportSheet(state, 'margin', '2026-10-15');
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0][4]).toBe('已隐藏');
    expect(sheet.rows[0][5]).toBe('已隐藏');
    expect(sheet.rows[0][6]).toBe('已隐藏');
  });

  it('AN1-03: assertSafeRasterBlob blocks SVG/HTML/XML blobs & magic-header payloads while allowing valid raster and empty-type benign test blobs', async () => {
    await expect(assertSafeRasterBlob(new Blob(['<svg/>'], { type: 'image/svg+xml' }))).rejects.toThrow(/活跃文档/);
    await expect(assertSafeRasterBlob(new Blob(['<html><script>x</script></html>'], { type: 'text/html' }))).rejects.toThrow(/活跃文档/);
    await expect(assertSafeRasterBlob(new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>']))).rejects.toThrow(/活跃文档/);
    await expect(assertSafeRasterBlob(new Blob(['fake-jpg'], { type: 'image/jpeg' }), { pngOnly: true })).rejects.toThrow(/PNG/);

    const okPng = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
    await expect(assertSafeRasterBlob(okPng, { pngOnly: true })).resolves.toBe(okPng);
    const okFixture = new Blob(['first']);
    await expect(assertSafeRasterBlob(okFixture)).resolves.toBe(okFixture);

    expect(isSafePublicImageUrl('/assets/sample.png')).toBe(true);
    expect(isSafePublicImageUrl('https://cdn.example.com/a.webp')).toBe(true);
    expect(isSafePublicImageUrl('//evil.example/x.png')).toBe(false);
    expect(isSafePublicImageUrl('javascript:void(0)')).toBe(false);
    expect(isSafePublicImageUrl('data:text/html,<script>void(0)</script>')).toBe(false);
  });

  it('AN1-04: sanitizeExportFilename strips Unicode Bidi controls and neutralizes multi-dot Windows reserved device names', () => {
    expect(sanitizeExportFilename('report\u202Egpj.exe.csv')).toBe('reportgpj.exe.csv');
    expect(sanitizeExportFilename('CON.report.csv')).toBe('_CON.report.csv');
    expect(sanitizeExportFilename('nul.2026.xlsx')).toBe('_nul.2026.xlsx');
    expect(sanitizeExportFilename('LPT1.data.csv')).toBe('_LPT1.data.csv');
  });

  it('AN1-17: pdfPreviewPrint clears popup.opener before navigating and auto-evicts popup disposers after 60s expiry', async () => {
    vi.useFakeTimers();
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pdf-an1');
    const fakePopup: any = {
      closed: false,
      opener: window,
      location: { href: '' },
      close: vi.fn(),
    };
    vi.spyOn(window, 'open').mockReturnValue(fakePopup);

    let api: ReturnType<typeof usePdfPreviewPrint> | null = null;
    function Harness() {
      api = usePdfPreviewPrint('reset-1');
      return <>{api.dialog}</>;
    }
    root = createRoot(host!);
    act(() => {
      root!.render(<MistRoot><Harness /></MistRoot>);
    });

    const outcome = await api!.open({
      title: 'Test PDF',
      filename: 'test.pdf',
      loadBlob: async () => new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
    });
    expect(outcome).toBe('window');
    expect(fakePopup.opener).toBeNull();
    expect(fakePopup.location.href).toBe('blob:pdf-an1');

    // Verify natural expiry fires onRevoke and revokes blob exactly once (not leaked on unmount)
    vi.advanceTimersByTime(60_000);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith('blob:pdf-an1');

    const onRevoke = vi.fn();
    trackPendingBlobUrl('blob:pdf-an1-b', 1000, onRevoke);
    vi.advanceTimersByTime(1000);
    expect(onRevoke).toHaveBeenCalledTimes(1);
  });
});
