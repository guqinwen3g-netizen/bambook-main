// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService } from './apiService';

const realFetch = globalThis.fetch;
const realAbortSignalTimeout = (AbortSignal as any).timeout;

function fakeBlobResponse(opts: { ok?: boolean; status?: number; disposition?: string | null; body?: unknown } = {}) {
  const { ok = true, status = 200, disposition = null, body = null } = opts;
  return {
    ok,
    status,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-disposition' ? disposition : null) },
    blob: async () => new Blob(['payload'], { type: 'application/octet-stream' }),
    json: async () => body ?? {},
    clone() { return this; },
  } as any;
}

describe('W103 apiService downloadAuthenticatedBlob & requestJson body timeout', () => {
  const anchors: HTMLAnchorElement[] = [];
  let clickImpl: (() => void) | null = null;

  beforeEach(() => {
    anchors.length = 0;
    clickImpl = null;
    (URL as any).createObjectURL = vi.fn(() => 'blob:w103-test');
    (URL as any).revokeObjectURL = vi.fn();
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: any) => {
      const el = origCreate(tag);
      if (String(tag) === 'a') {
        (el as any).click = vi.fn(() => {
          clickImpl?.();
        });
        anchors.push(el as HTMLAnchorElement);
      }
      return el;
    });
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    if (realAbortSignalTimeout) {
      (AbortSignal as any).timeout = realAbortSignalTimeout;
    } else {
      delete (AbortSignal as any).timeout;
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('preserves non-ASCII UTF-8 RFC 5987 filenames in renderInvoicePdf instead of stripping %XX', async () => {
    globalThis.fetch = vi.fn(async () =>
      fakeBlobResponse({
        disposition: "attachment; filename=\"invoice.pdf\"; filename*=UTF-8''%E5%8F%91%E7%A5%A8-INV-01.pdf",
      }),
    ) as any;

    await apiService.renderInvoicePdf('INV-01', 'https://test.example.com');

    expect(anchors).toHaveLength(1);
    expect(anchors[0].download).toBe('发票-INV-01.pdf');
    expect((URL as any).revokeObjectURL).toHaveBeenCalledWith('blob:w103-test');
  });

  it('does not throw URIError on malformed percent-encoding and falls back safely', async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: "attachment; filename*=UTF-8''%E0%A4%A.pdf; filename=\"safe-fallback.pdf\"",
        }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: "attachment; filename*=UTF-8''%E0%A4%A.pdf",
        }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: 'attachment; filename="100% cotton report.xlsx"',
        }),
      ) as any;

    await apiService.renderInvoicePdf('INV-02', 'https://test.example.com');
    await apiService.renderInvoicePdf('INV-03', 'https://test.example.com');
    await apiService.exportOrdersXlsx(undefined, 'https://test.example.com');

    expect(anchors[0].download).toBe('safe-fallback.pdf');
    expect(anchors[1].download).toBe('%E0%A4%A.pdf');
    expect(anchors[2].download).toBe('100% cotton report.xlsx');
    expect((URL as any).revokeObjectURL).toHaveBeenCalledTimes(3);
  });

  it('sanitizes CRLF, control chars, path separators, traversal sequences, and leading dots', async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: "attachment; filename*=UTF-8''..%2F..%2Fsecret%0D%0A%00name.xlsx",
        }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: 'attachment; filename="..\\\\..\\\\dir/file\r\n\x07.csv"',
        }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: 'attachment; filename="...  "',
        }),
      ) as any;

    await apiService.exportCustomerStatementXlsx({ customerRelationId: 'c1' }, 'https://test.example.com');
    await apiService.exportRelationsCsv(undefined, 'https://test.example.com');
    await apiService.exportEntityAuditLogsCsv('Order', 'O-1', 'https://test.example.com');

    expect(anchors[0].download).toBe('secretname.xlsx');
    expect(anchors[1].download).toBe('dirfile.csv');
    expect(anchors[2].download).toBe('变更史-Order.csv');
  });

  it('always revokes objectURL and removes anchor even when anchor.click throws', async () => {
    clickImpl = () => {
      throw new Error('click blocked');
    };
    globalThis.fetch = vi.fn(async () =>
      fakeBlobResponse({ disposition: 'attachment; filename="composite.pdf"' }),
    ) as any;

    await expect(
      apiService.generateCompositeDocumentPdf('CONTRACT', ['d1'], 'https://test.example.com'),
    ).rejects.toThrow('click blocked');

    expect((URL as any).revokeObjectURL).toHaveBeenCalledWith('blob:w103-test');
    expect(anchors[0].parentNode).toBeNull();
  });

  it('keeps batchDownloadTradeDocumentsZip POST body and error semantics intact', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        fakeBlobResponse({ ok: false, status: 400, body: { error: { message: '单据不可打包' } } }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({ disposition: "attachment; filename*=UTF-8''%E5%8D%95%E6%8D%AE%E5%8C%85.zip" }),
      );
    globalThis.fetch = fetchMock as any;

    await expect(
      apiService.batchDownloadTradeDocumentsZip(['d1'], 'https://test.example.com'),
    ).rejects.toThrow('单据不可打包');
    expect((URL as any).revokeObjectURL).not.toHaveBeenCalled();

    await apiService.batchDownloadTradeDocumentsZip(['d1'], 'https://test.example.com');
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'POST', body: JSON.stringify({ ids: ['d1'] }) });
    expect(anchors[0].download).toBe('单据包.zip');
    expect((URL as any).revokeObjectURL).toHaveBeenCalledWith('blob:w103-test');
  });

  it('keeps fallback timeout timer alive until response.json() finishes in requestJson and aborts hanging body', async () => {
    vi.useFakeTimers();
    delete (AbortSignal as any).timeout;

    let capturedSignal: AbortSignal | undefined;
    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return {
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            capturedSignal?.addEventListener('abort', () => {
              reject(capturedSignal!.reason ?? Object.assign(new Error('aborted'), { name: 'TimeoutError' }));
            });
          }),
      };
    }) as any;

    const promise = apiService.listUserAccounts('https://test.example.com');
    const rejection = expect(promise).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });
    await Promise.resolve();
    expect(capturedSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(capturedSignal?.aborted).toBe(true);
    await rejection;
  });

  it('aborts hanging blob body download on timeout and does not trigger anchor click', async () => {
    vi.useFakeTimers();
    delete (AbortSignal as any).timeout;

    let capturedSignal: AbortSignal | undefined;
    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        blob: () =>
          new Promise((_resolve, reject) => {
            capturedSignal?.addEventListener('abort', () => {
              reject(capturedSignal!.reason ?? Object.assign(new Error('aborted'), { name: 'TimeoutError' }));
            });
          }),
      };
    }) as any;

    const promise = apiService.renderInvoicePdf('INV-TIMEOUT', 'https://test.example.com');
    const rejection = expect(promise).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(capturedSignal?.aborted).toBe(true);
    await rejection;
    expect(anchors).toHaveLength(0);
    expect((URL as any).revokeObjectURL).not.toHaveBeenCalled();
  });
});
