import { beforeEach, describe, expect, it, vi } from 'vitest';

const getApiBaseUrlMock = vi.fn(() => 'https://first.example/api');
vi.mock('./apiBase', () => ({
  getApiBaseUrl: () => getApiBaseUrlMock(),
}));

describe('marketService dynamic base and timeout', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    getApiBaseUrlMock.mockReset().mockReturnValue('https://first.example/api');
  });

  it('reads getApiBaseUrl dynamically on each refresh and attaches a timeout signal', async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      json: async () => ({ status: 'success', forex: { USD_CNY: 7.2, asOf: '2026-12-19', isStale: false }, commodities: {} }),
    }));
    vi.stubGlobal('fetch', fetchSpy);

    const { marketService } = await import('./marketService');
    await marketService.refreshCommodities();
    expect(fetchSpy).toHaveBeenNthCalledWith(1, 'https://first.example/api/market/all', expect.objectContaining({
      signal: expect.any(AbortSignal),
    }));

    getApiBaseUrlMock.mockReturnValue('https://second.example/api/');
    await marketService.forceRefresh();
    expect(fetchSpy).toHaveBeenNthCalledWith(2, 'https://second.example/api/market/all', expect.objectContaining({
      signal: expect.any(AbortSignal),
    }));
    expect(marketService.getUsdCnyRate()).toBe(7.2);
  });
});
