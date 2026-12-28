// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportService } from './reportService';

describe('reportService downloadRunCsv filename decoding', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('falls back cleanly when Content-Disposition has malformed percent-encoding', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Disposition': "attachment; filename*=UTF-8''%ZZ.csv" }),
        blob: async () => new Blob(['a,b']),
      })));
      const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
      const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
      const appendSpy = vi.spyOn(document.body, 'appendChild');

      await expect(reportService.downloadRunCsv('run-42', 'https://example.test/api')).resolves.toBeUndefined();

      const anchor = appendSpy.mock.calls.find(([node]) => node instanceof HTMLAnchorElement)?.[0] as HTMLAnchorElement | undefined;
      expect(anchor?.download).toBe('报表运行_run-42.csv');
      expect(anchor?.style.display).toBe('none');
      expect(createObjectUrl).toHaveBeenCalledTimes(1);
      expect(click).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1000);
      expect(revokeObjectUrl).toHaveBeenCalledWith('blob:mock');
    } finally {
      vi.useRealTimers();
    }
  });
});
