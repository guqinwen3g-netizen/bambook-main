// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { qcService } from './qcService';

describe('qcService exportAssignmentsXlsx filename decoding', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('falls back cleanly when Content-Disposition has malformed percent-encoding', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'Content-Disposition': "attachment; filename*=UTF-8''%E0%A4%A.xlsx" }),
      blob: async () => new Blob(['data']),
    })));
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const appendSpy = vi.spyOn(document.body, 'appendChild');

    await expect(qcService.exportAssignmentsXlsx({}, 'https://example.test/api')).resolves.toBeUndefined();

    const anchor = appendSpy.mock.calls.find(([node]) => node instanceof HTMLAnchorElement)?.[0] as HTMLAnchorElement | undefined;
    expect(anchor?.download).toMatch(/^QC任务台账_\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:mock');
  });
});
