// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService, requestJson } from './apiService';

const realFetch = globalThis.fetch;
const realAbortSignalTimeout = (AbortSignal as any).timeout;

function fakeBlobResponse(opts: { ok?: boolean; status?: number; disposition?: string | null; body?: unknown; content?: string } = {}) {
  const { ok = true, status = 200, disposition = null, body = null, content = 'payload' } = opts;
  return {
    ok,
    status,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-disposition' ? disposition : null) },
    blob: async () => new Blob([content], { type: 'application/octet-stream' }),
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

  it('preserves non-ASCII UTF-8 RFC 5987 filenames and delays URL.revokeObjectURL on success', async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn(async () =>
      fakeBlobResponse({
        disposition: "attachment; filename=\"invoice.pdf\"; filename*=UTF-8''%E5%8F%91%E7%A5%A8-INV-01.pdf",
      }),
    ) as any;

    await apiService.renderInvoicePdf('INV-01', 'https://test.example.com');

    expect(anchors).toHaveLength(1);
    expect(anchors[0].download).toBe('发票-INV-01.pdf');
    expect((URL as any).revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(999);
    expect((URL as any).revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect((URL as any).revokeObjectURL).toHaveBeenCalledWith('blob:w103-test');
  });

  it('does not throw URIError on malformed percent-encoding and falls back safely', async () => {
    vi.useFakeTimers();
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
    vi.advanceTimersByTime(1000);
    expect((URL as any).revokeObjectURL).toHaveBeenCalledTimes(3);
  });

  it('sanitizes CRLF, control chars, BiDi RTLO, Windows reserved names, traversal sequences, and x-filename prefix injection', async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: "attachment; filename*=UTF-8''..%2F..%2Fsecret%0D%0A%00name.xlsx",
        }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: 'attachment; filename="..\\..\\dir/file\r\n\x07.csv"',
        }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: 'attachment; filename="...  "',
        }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: 'attachment; filename="report\u202Efdp.exe"',
        }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: 'attachment; filename="CON.pdf"',
        }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: 'attachment; filename="CON.tar.gz"',
        }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: 'attachment; x-filename="evil.exe"',
        }),
      )
      .mockResolvedValueOnce(
        fakeBlobResponse({
          disposition: 'attachment; x-filename="evil.exe"; filename="real.pdf"',
        }),
      ) as any;

    await apiService.exportCustomerStatementXlsx({ customerRelationId: 'c1' }, 'https://test.example.com');
    await apiService.exportRelationsCsv(undefined, 'https://test.example.com');
    await apiService.exportEntityAuditLogsCsv('Order', 'O-1', 'https://test.example.com');
    await apiService.renderInvoicePdf('INV-BIDI', 'https://test.example.com');
    await apiService.renderInvoicePdf('INV-WIN', 'https://test.example.com');
    await apiService.renderInvoicePdf('INV-WIN-MULTI', 'https://test.example.com');
    await apiService.renderInvoicePdf('INV-PREFIX-1', 'https://test.example.com');
    await apiService.renderInvoicePdf('INV-PREFIX-2', 'https://test.example.com');

    expect(anchors[0].download).not.toMatch(/[\\/\r\n\x00]/);
    expect(anchors[0].download).toMatch(/secretname\.xlsx$/);
    expect(anchors[1].download).not.toMatch(/[\\/\r\n\x07]/);
    expect(anchors[1].download).toMatch(/dir_file\.csv$/);
    expect(anchors[2].download).toBe('变更史-Order.csv');
    expect(anchors[3].download).toBe('reportfdp.exe');
    expect(anchors[3].download).not.toContain('\u202E');
    expect(anchors[4].download).toBe('_CON.pdf');
    expect(anchors[5].download).toBe('_CON.tar.gz');
    expect(anchors[6].download).toBe('invoice-INV-PREFIX-1.pdf');
    expect(anchors[7].download).toBe('real.pdf');
    vi.advanceTimersByTime(1000);
    expect((URL as any).revokeObjectURL).toHaveBeenCalledTimes(8);
  });

  it('immediately revokes objectURL and removes anchor when anchor.click throws', async () => {
    clickImpl = () => {
      throw new Error('click blocked');
    };
    globalThis.fetch = vi.fn(async () =>
      fakeBlobResponse({ disposition: 'attachment; filename="composite.pdf"' }),
    ) as any;

    await expect(
      apiService.generateCompositeDocumentPdf('CONTRACT', ['d1'], 'https://test.example.com'),
    ).rejects.toThrow('click blocked');

    // 错误路径必须立即释放，不等待延迟定时器
    expect((URL as any).revokeObjectURL).toHaveBeenCalledWith('blob:w103-test');
    expect(anchors[0].parentNode).toBeNull();
  });

  it('keeps batchDownloadTradeDocumentsZip POST body and error semantics intact', async () => {
    vi.useFakeTimers();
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
    expect((URL as any).revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect((URL as any).revokeObjectURL).toHaveBeenCalledWith('blob:w103-test');
  });

  it('reuses downloadAuthenticatedBlob for trade document archives with empty-blob validation and delayed revoke', async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(fakeBlobResponse({ content: '' }))
      .mockResolvedValueOnce(fakeBlobResponse({ content: '%PDF-1.7\nok' }))
      .mockResolvedValueOnce(fakeBlobResponse({ content: '%PDF-1.7\nok' })) as any;

    await expect(
      apiService.downloadExternalTradeDocumentArchive('DOC-1', 2, 'archive.pdf', 'https://test.example.com'),
    ).rejects.toThrow('归档文件为空');
    expect(anchors).toHaveLength(0);

    await apiService.downloadExternalTradeDocumentArchive('DOC-1', 2, 'CON.pdf', 'https://test.example.com');
    await apiService.downloadTradeDocumentArchive('DOC-1', 'report\u202Epdf', 'https://test.example.com');
    expect(anchors).toHaveLength(2);
    expect(anchors[0].download).toBe('_CON.pdf');
    expect(anchors[1].download).toBe('reportpdf');
    expect((URL as any).revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect((URL as any).revokeObjectURL).toHaveBeenCalledTimes(2);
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

  it('rethrows callerSignal.abort(customReason) without swallowing into {} or NETWORK_ERROR and handles 204 empty response', async () => {
    const customReason = new Error('caller cancelled');
    const controller = new AbortController();
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        controller.abort(customReason);
        throw customReason;
      },
    })) as any;

    await expect(
      requestJson('/v1/test', { endpoint: 'https://test.example.com', signal: controller.signal }),
    ).rejects.toBe(customReason);

    // 调用方主动 abort(new DOMException(..., 'TimeoutError')) 也不应被误报为本入口 REQUEST_TIMEOUT
    const callerTimeout = new DOMException('caller timeout', 'TimeoutError');
    const controller2 = new AbortController();
    controller2.abort(callerTimeout);
    globalThis.fetch = vi.fn(async () => {
      throw callerTimeout;
    }) as any;
    await expect(
      requestJson('/v1/test', { endpoint: 'https://test.example.com', signal: controller2.signal }),
    ).rejects.toBe(callerTimeout);

    // 204 空响应不调用 response.json()，返回 {}
    const jsonSpy = vi.fn();
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 204,
      json: jsonSpy,
    })) as any;
    await expect(requestJson('/v1/test', { endpoint: 'https://test.example.com' })).resolves.toEqual({});
    expect(jsonSpy).not.toHaveBeenCalled();

    // 非 204 的 AbortError 在 body 解析阶段也不吞成 {}
    const abortErr = Object.assign(new Error('custom abort'), { name: 'AbortError' });
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => { throw abortErr; },
    })) as any;
    await expect(requestJson('/v1/test', { endpoint: 'https://test.example.com' })).rejects.toBe(abortErr);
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
