// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeasonTimeline } from './modules/SeasonsPage';
import { nudgeSpec } from './modules/TeamBoard';
import { downloadGeneratedBlob } from '../runtime/exportRequests';
import { workspaceFileBundle } from '../runtime/workspaceFileBundle';
import { developmentCostEvidenceService } from '../../../../services/developmentCostEvidenceService';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;
let mountedHost: HTMLDivElement | null = null;

function mount(node: React.ReactElement): HTMLDivElement {
  mountedHost = document.createElement('div');
  document.body.appendChild(mountedHost);
  mountedRoot = createRoot(mountedHost);
  act(() => { mountedRoot!.render(node); });
  return mountedHost;
}

afterEach(() => {
  if (mountedRoot) {
    act(() => { mountedRoot!.unmount(); });
    mountedRoot = null;
  }
  mountedHost?.remove();
  mountedHost = null;
  vi.restoreAllMocks();
});

describe('Wave AM1 — SeasonTimeline bounds, TeamBoard date safety, download attachment/sanitization, and ZIP date fallback', () => {
  it('AM1-16: SeasonTimeline bounds tick count on extreme date spans and keeps non-negative width when endDate < startDate', () => {
    const startMs = Date.now();
    const container = mount(
      <SeasonTimeline
        day="2026-10-15"
        onPick={() => {}}
        seasons={[
          {
            id: 's-extreme', code: 'EXT-1', name: 'Extreme Span', status: 'Planning',
            startDate: '0001-01-01', endDate: '9999-12-31',
            milestones: [{ label: 'M1', date: '2026-10-20' }],
            note: '', fileIds: [], createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
          } as any,
          {
            id: 's-reversed', code: 'REV-1', name: 'Reversed Dates', status: 'Active',
            startDate: '2026-12-31', endDate: '2026-01-01',
            milestones: [],
            note: '', fileIds: [], createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
          } as any,
        ]}
      />,
    );
    expect(Date.now() - startMs).toBeLessThan(2000);
    const axisTicks = container.querySelectorAll('.mist-season-axis > span');
    expect(axisTicks.length).toBeLessThanOrEqual(120);
    const bars = [...container.querySelectorAll<HTMLElement>('.mist-season-bar')];
    expect(bars.length).toBe(2);
    for (const bar of bars) {
      expect(bar.style.width).not.toContain('calc(');
      expect(parseFloat(bar.style.width)).toBeGreaterThanOrEqual(0);
    }
  });

  it('AM1-17: TeamBoard nudgeSpec does not throw RangeError on malformed today string', () => {
    const spec = nudgeSpec(
      { id: 'u-1', name: 'Alice' } as any,
      { target: { view: 'orders/detail', id: 'ord-1' }, label: 'SO-1', title: '跟进交期' },
      'not-a-date',
      async () => ({}),
    );
    expect(spec.initialValues?.due).toBe('');
  });

  it('AM1-14: downloadGeneratedBlob attaches hidden anchor by default, removes it in finally, and revokes URL immediately on click error', () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:am1-test');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const appendSpy = vi.spyOn(document.body, 'append');
    let connectedDuringClick = false;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      connectedDuringClick = this.isConnected;
      throw new Error('click boom');
    });

    expect(() => downloadGeneratedBlob(new Blob(['ok']), 'report.csv')).toThrow('click boom');
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(appendSpy).toHaveBeenCalledTimes(1);
    expect(connectedDuringClick).toBe(true);
    expect(document.body.querySelectorAll('a[href="blob:am1-test"]').length).toBe(0);
    expect(revokeUrl).toHaveBeenCalledWith('blob:am1-test');
  });

  it('AM1-15: workspaceFileBundle falls back cleanly when options.date is malformed', async () => {
    const payload = new Blob(['hello-zip']);
    const result = await workspaceFileBundle(
      [{ fileId: 'f-1', name: 'doc.txt' }],
      [{ id: 'f-1', name: 'doc.txt', mimeType: 'text/plain', size: payload.size, storageKey: 'k/1', createdAt: '2026-10-15T00:00:00Z' }],
      async () => payload,
      { name: 'bundle', date: 'invalid-date', isCurrent: () => true },
    );
    expect(result.name).toBe('bundle.zip');
    expect(result.bytes.byteLength).toBeGreaterThan(20);
  });

  it('AM1-13: developmentCostEvidenceService.download sanitizes dangerous filename, attaches anchor, and revokes ObjectURL on click error', async () => {
    const blob = new Blob(['evidence']);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200, blob: async () => blob } as Response);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:am1-ev');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    let downloadAttr = '';
    let connected = false;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloadAttr = this.download;
      connected = this.isConnected;
      throw new Error('blocked');
    });

    await expect(
      developmentCostEvidenceService.download('case-1', 'cost-1', {
        id: 'ev-1', originalName: '../../CON:evil?.pdf', mimeType: 'application/pdf',
        byteSize: blob.size, sha256: 'a'.repeat(64), note: '', createdBy: 'u-1', createdAt: '2026-10-15T00:00:00Z',
      }),
    ).rejects.toThrow('blocked');
    expect(connected).toBe(true);
    expect(downloadAttr).not.toContain('/');
    expect(downloadAttr).not.toContain(':');
    expect(downloadAttr).not.toContain('?');
    expect(document.body.querySelectorAll('a[href="blob:am1-ev"]').length).toBe(0);
    expect(revokeUrl).toHaveBeenCalledWith('blob:am1-ev');
  });
});
