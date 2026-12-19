// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByLabelText, getByRole, queryByRole, within } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { createMistState, type MistCommand, type MistState } from '../../../../server/src/shared/mistWorkspace';
import type { FulfillmentDocument, FulfillmentQcTask, FulfillmentShipment } from '../../../../server/src/shared/mistFulfillment';
import { ensureEnglishCatalogue, setInterfaceLanguage, uiText } from '../../../../services/interfaceLanguage';
import { AssistantConversationProvider } from '../runtime/assistantConversation';
import { Nav, type Route } from '../nav';

const bridge = vi.hoisted(() => ({
  w: null as any,
  sessionKey: 'session-w35',
  user: { id: 'actor-w35', displayName: 'Alex Lin', email: 'alex@example.test', companyId: 'company-w35', roles: ['sales'], permissions: ['*'], roleLabels: [] as Array<{ name: string }> },
  api: vi.fn(),
}));

vi.mock('../runtime/workspace', () => ({
  MistWorkspaceProvider: ({ children }: { children: React.ReactNode }) => children,
  useMistWorkspace: () => bridge.w,
  useOptionalMistWorkspace: () => bridge.w ?? undefined,
  mistApiRequest: (...args: any[]) => bridge.api(...args),
}));

vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    status: 'authenticated',
    sessionKey: bridge.sessionKey,
    user: bridge.user,
    hasPermission: () => true,
    hasRole: () => false,
    canAccessView: () => true,
  });
  return {
    MistSessionProvider: ({ children }: { children: React.ReactNode }) => children,
    useMistSession,
    useOptionalMistSession: useMistSession,
  };
});

vi.mock('../runtime/reviews', () => ({
  MistReviewButton: () => null,
  MistReviewProvider: ({ children }: { children: React.ReactNode }) => children,
  useOptionalMistReviews: () => null,
}));

vi.mock('../../../../services/authHeaders', () => ({
  getAuthHeaders: () => ({ 'X-Test-Auth': 'w35-token' }),
}));

vi.mock('../pageRegistry', () => ({
  buildPages: () => ({}),
  MODULE_VIEW_SET: new Set<string>(),
  PageLoadBoundary: ({ children }: { children: React.ReactNode }) => children,
  AccountPage: () => null,
  SettingsPage: () => null,
  PlatformSettingsPage: () => null,
  PlatformCompanySettingsPage: () => null,
  preloadPage: () => {},
}));

import { sanitizePdfDownloadFilename } from '../runtime/pdfPreviewPrint';
import { DocumentCenterPage } from '../pages/modules/DocumentCenterPage';
import { QuotationWorkbench } from '../pages/modules/QuotationsPage';
import { DevDetailPage } from '../pages/DevDetailPage';
import { CustomerStatementCard } from '../pages/modules/CustomerStatements';
import WorkspaceApp from '../WorkspaceApp';
import { AssistantPage } from '../pages/modules/AssistantPage';
import { QcReportEditor } from '../pages/modules/QcWorkbenchPage';
import { CalendarPage } from '../pages/CalendarPage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const HAS_ZH = /[\u4e00-\u9fff]/;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSseResponse(chunks: Uint8Array[]) {
  let index = 0;
  return {
    ok: true,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null) },
    body: {
      getReader: () => ({
        read: async () => {
          if (index < chunks.length) {
            return { done: false, value: chunks[index++] };
          }
          return { done: true, value: undefined };
        },
        cancel: async () => {},
      }),
    },
  };
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  act(() => {
    const proto =
      el.tagName === 'SELECT'
        ? HTMLSelectElement.prototype
        : el.tagName === 'TEXTAREA'
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    if (el.tagName !== 'SELECT') el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function GuardedHost({ route, go, children }: { route: Route; go: any; children: React.ReactNode }) {
  const navGuard = usePageNavigationController();
  return (
    <MistRoot>
      <ToastProvider>
        <PageNavigationGuardContext.Provider value={navGuard.context}>
          <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            {children}
          </Nav.Provider>
          {navGuard.dialog}
        </PageNavigationGuardContext.Provider>
      </ToastProvider>
    </MistRoot>
  );
}

let host: HTMLDivElement;
let root: Root | undefined;
const go = vi.fn();
const originalScroll = HTMLElement.prototype.scrollTo;

function baseState(): MistState {
  let seq = 0;
  return createMistState({ id: () => `w35-${++seq}`, now: '2026-12-13T03:00:00Z', actorName: 'Alex Lin' }, 'empty');
}

function makeWorkspace(state: MistState, overrides: Record<string, unknown> = {}) {
  return {
    state,
    workspace: { id: 'ws-w35', name: 'Mist Demo Co', revision: 4 },
    workspaces: [],
    archivedWorkspaces: [],
    loading: false,
    saving: false,
    error: '',
    pending: null,
    pendingCreate: null,
    run: vi.fn().mockResolvedValue({ requestId: 'req-1', revision: 5, result: {} }),
    refresh: vi.fn().mockResolvedValue(undefined),
    recover: vi.fn().mockResolvedValue(null),
    uploadFile: vi.fn().mockResolvedValue({ id: 'file-uploaded' }),
    downloadFile: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockResolvedValue(new Blob(['%PDF-1.4 sample'], { type: 'application/pdf' })),
    fileUrl: (file: { id: string }) => `/api/files/${file.id}`,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setInterfaceLanguage('zh-CN');
  bridge.sessionKey = 'session-w35';
  bridge.user = { id: 'actor-w35', displayName: 'Alex Lin', email: 'alex@example.test', companyId: 'company-w35', roles: ['sales'], permissions: ['*'], roleLabels: [] };
  bridge.api.mockReset().mockResolvedValue({ items: [], nextCursor: null });
  bridge.w = makeWorkspace(baseState());
  go.mockReset();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  HTMLElement.prototype.scrollTo = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
  }
  root = undefined;
  host?.remove();
  HTMLElement.prototype.scrollTo = originalScroll;
  localStorage.clear();
  sessionStorage.clear();
  setInterfaceLanguage('zh-CN');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Wave 35 Track 4 — In-app PDF preview/print fallback across all 4 document entries', () => {
  it('sanitizes unsafe PDF download filenames and enforces a .pdf extension', () => {
    expect(sanitizePdfDownloadFilename('../CI:2026/01*?.pdf')).toBe('_CI_2026_01_.pdf');
    expect(sanitizePdfDownloadFilename('CON.pdf')).toBe('_CON.pdf');
    expect(sanitizePdfDownloadFilename('报价单 V2')).toBe('报价单 V2.pdf');
    expect(sanitizePdfDownloadFilename('   ...   ')).toBe('document.pdf');
  });

  it('DocumentCenterPage: uses native popup when allowed and falls back to in-app PdfPreviewDialog with print/download/revoke when window.open returns null', async () => {
    const state = baseState();
    state.orders.push({ id: 'ord-1', code: 'SO-2026-001', type: 'garment', customerId: 'cust-1', customer: 'Cedar', currency: 'USD' } as any);
    state.orderLines.push({ id: 'line-1', orderId: 'ord-1', name: 'Coat', style: 'CT-1', img: 'coat', qty: 10, unit: '件', price: 20, made: 10, qc: 10 } as any);
    state.fulfillment.shipments.push({
      id: 'ship-1', code: 'SH-001', customerId: 'cust-1', customer: 'Cedar', domain: 'garment', consignee: 'Cedar DC',
      mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Felixstowe', incoterm: 'FOB', plannedDate: '2026-12-20',
      booking: '', lines: [{ orderId: 'ord-1', lineId: 'line-1', productionId: 'prod-1', quantity: 10 }], note: '',
      fileIds: [], state: 'preparing', requestedBy: 'Alex', requesterId: 'actor-w35', createdAt: '2026-12-10T08:00:00Z',
    } as FulfillmentShipment);
    state.files.push({
      id: 'doc-file-1', name: 'CI:2026/01*?.pdf', mimeType: 'application/pdf', size: 128,
      storageKey: 'ws/doc-file-1', createdAt: '2026-12-10T09:00:00Z',
    } as any);
    state.fulfillment.documents.push({
      id: 'doc-1', shipmentId: 'ship-1', orderId: 'ord-1', type: 'CI', number: 'CI-2026-001', version: 1,
      title: '商业发票', dueDate: '2027-01-10', content: 'Invoice body', fileIds: ['doc-file-1'],
      status: 'issued', issuedAt: '2026-12-10T09:00:00Z', createdAt: '2026-12-10T08:00:00Z', actor: 'Alex',
    } as FulfillmentDocument);
    bridge.w = makeWorkspace(state);

    let urlSeq = 0;
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:w35-pdf-${++urlSeq}`);
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    // 1. Standard browser path: window.open succeeds -> navigates popup, does not open in-app dialog
    const fakePopup = { location: { href: '' }, close: vi.fn(), closed: false } as unknown as Window;
    const openSpy = vi.spyOn(window, 'open').mockReturnValueOnce(fakePopup);

    await act(async () => {
      root!.render(
        <GuardedHost route={{ view: 'document-center', id: 'doc-1' }} go={go}>
          <DocumentCenterPage />
        </GuardedHost>,
      );
    });

    await act(async () => {
      getByRole(document.body, 'button', { name: '打印 CI:2026/01*?.pdf', exact: true }).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(openSpy).toHaveBeenCalledWith('', '_blank');
    expect(fakePopup.location.href).toBe('blob:w35-pdf-1');
    expect(document.querySelector('iframe[data-pdf-preview-frame]')).toBeNull();

    // 2. Electron / popup-blocked path: window.open returns null -> in-app Dialog opens
    openSpy.mockReturnValue(null);
    await act(async () => {
      getByRole(document.body, 'button', { name: '打印 CI:2026/01*?.pdf', exact: true }).click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const iframe = document.querySelector('iframe[data-pdf-preview-frame]') as HTMLIFrameElement | null;
    expect(iframe).not.toBeNull();
    expect(iframe!.getAttribute('src')).toBe('blob:w35-pdf-2');

    const previewDialog = iframe!.closest('[role="dialog"]') as HTMLElement;
    expect(previewDialog).not.toBeNull();

    // Print calls iframe.contentWindow.print()
    const printSpy = vi.fn();
    const focusSpy = vi.fn();
    Object.defineProperty(iframe!, 'contentWindow', {
      configurable: true,
      value: { print: printSpy, focus: focusSpy },
    });
    await act(async () => {
      within(previewDialog).getByRole('button', { name: '打印', exact: true }).click();
    });
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(printSpy).toHaveBeenCalledTimes(1);

    // When contentWindow.print throws, displays fallback warning banner cleanly
    printSpy.mockImplementationOnce(() => {
      throw new Error('blocked print');
    });
    await act(async () => {
      within(previewDialog).getByRole('button', { name: '打印', exact: true }).click();
    });
    expect(previewDialog.textContent).toContain('无法直接打印');

    // Download PDF button creates a sanitized <a download> without creating extra blob URLs
    const downloaded: Array<{ href: string; download: string }> = [];
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloaded.push({ href: this.href, download: this.download });
    });
    await act(async () => {
      within(previewDialog).getByRole('button', { name: '下载 PDF', exact: true }).click();
    });
    expect(downloaded).toEqual([{ href: 'blob:w35-pdf-2', download: 'CI_2026_01_.pdf' }]);
    anchorClickSpy.mockRestore();

    // Closing dialog revokes blob URL exactly once
    expect(revokeUrlSpy).not.toHaveBeenCalledWith('blob:w35-pdf-2');
    await act(async () => {
      within(previewDialog).getAllByRole('button', { name: '关闭', exact: true }).at(-1)!.click();
    });
    expect(document.querySelector('iframe[data-pdf-preview-frame]')).toBeNull();
    expect(revokeUrlSpy).toHaveBeenCalledWith('blob:w35-pdf-2');
    expect(createUrlSpy).toHaveBeenCalledTimes(2);
  });

  it('QuotationsPage: opens in-app PdfPreviewDialog when window.open returns null and revokes blobUrl on unmount', async () => {
    const state = baseState();
    state.customers.push({ id: 'cust-q', name: 'Northwind' } as any);
    state.files.push({
      id: 'q-file-1', name: 'QT/2026*01.pdf', mimeType: 'application/pdf', size: 200,
      storageKey: 'ws/q-file-1', createdAt: '2026-12-10T08:00:00Z',
    } as any);
    state.market.quotations.push({
      id: 'qt-1', code: 'QT-2026-001', revision: 1, customerId: 'cust-q', currency: 'USD',
      total: '1200.00', deliveryTerms: 'FOB Shanghai', paymentTerms: 'T/T 30', validUntil: '2027-01-31',
      status: 'Sent', createdAt: '2026-12-10T08:00:00Z', lines: [{ id: 'ql-1', name: 'Jacket', style: 'JK-1', specification: '', qty: 100, unit: '件', price: '12.00', amount: '1200.00', cost: '8.00' }],
      documents: [{ id: 'qd-1', fileId: 'q-file-1', fileName: 'QT/2026*01.pdf', draft: false, revision: 1, generatedBy: 'Alex', generatedAt: '2026-12-10T09:00:00Z' }],
    } as any);
    bridge.w = makeWorkspace(state);

    vi.spyOn(window, 'open').mockReturnValue(null);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:w35-quote-1');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer }));

    await act(async () => {
      root!.render(
        <GuardedHost route={{ view: 'quotations', id: 'qt-1', detail: 'full' }} go={go}>
          <QuotationWorkbench onCreate={vi.fn()} onEdit={vi.fn()} onRevise={vi.fn()} attachments={() => null} history={() => null} />
        </GuardedHost>,
      );
    });

    await act(async () => {
      getByRole(document.body, 'button', { name: '打印', exact: true }).click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const iframe = document.querySelector('iframe[data-pdf-preview-frame]') as HTMLIFrameElement | null;
    expect(iframe).not.toBeNull();
    expect(iframe!.getAttribute('src')).toBe('blob:w35-quote-1');
    expect(revokeSpy).not.toHaveBeenCalledWith('blob:w35-quote-1');

    // Unmount without clicking close must still revoke blob URL to prevent leaks
    await act(async () => {
      root!.unmount();
    });
    root = undefined;
    expect(revokeSpy).toHaveBeenCalledWith('blob:w35-quote-1');
  });

  it('DevDetailPage: opens in-app PdfPreviewDialog for development notice when window.open returns null', async () => {
    const state = baseState();
    state.files.push({
      id: 'notice-file-1', name: 'DN-2026-01.pdf', mimeType: 'application/pdf', size: 180,
      storageKey: 'ws/notice-file-1', createdAt: '2026-12-10T08:00:00Z',
    } as any);
    state.devs.push({
      id: 'dev-1', code: 'DEV-2026-001', name: 'Wool Blazer', style: 'WB-1', owner: 'Alex', ownerId: 'actor-w35',
      due: '2026-12-30', dueRel: '', stage: 1, state: '工厂制作中', tone: 'neutral', ver: 'R1-A', fac: 1, img: 'coat',
      factory: 'F1', sample: '—', fabric: 'Wool', goal: 'Goal', customer: 'Cedar', customerId: '',
      currentVersionId: 'ver-1', versionIds: ['ver-1'],
      values: { name: 'Wool Blazer', style: 'WB-1', domain: 'garment', factories: ['f1'], category: '西装', fabric: 'Wool', goal: 'Goal', due: '2026-12-30', sizeBase: 'M' },
      fileIds: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    } as any);
    state.versions.push({
      id: 'ver-1', devId: 'dev-1', label: 'R1-A', factoryId: 'f1', factory: 'Factory A',
      sample: '—', sampleQuantity: 1, size: 'M', fabric: 'Wool', note: '', confirmations: [], fileIds: [], qc: null,
      notices: [{
        id: 'dn-1', noticeNo: 'DN-2026-001', fileId: 'notice-file-1', fileName: 'DN-2026-01.pdf',
        generatedBy: 'Alex', generatedAt: '2026-12-10T08:00:00Z',
        snapshot: { dueDate: '2026-12-30', attachments: [] },
      }],
    } as any);
    bridge.w = makeWorkspace(state);

    vi.spyOn(window, 'open').mockReturnValue(null);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:w35-notice-1');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer }));

    await act(async () => {
      root!.render(
        <GuardedHost route={{ view: 'development/detail', id: 'dev-1', versionId: 'ver-1' }} go={go}>
          <DevDetailPage />
        </GuardedHost>,
      );
    });

    const noticeCard = document.getElementById('mist-dev-notice')!;
    expect(noticeCard).not.toBeNull();
    await act(async () => {
      within(noticeCard).getByRole('button', { name: '打印', exact: true }).click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const iframe = document.querySelector('iframe[data-pdf-preview-frame]') as HTMLIFrameElement | null;
    expect(iframe).not.toBeNull();
    expect(iframe!.getAttribute('src')).toBe('blob:w35-notice-1');
    const dialog = iframe!.closest('[role="dialog"]') as HTMLElement;
    await act(async () => {
      within(dialog).getAllByRole('button', { name: '关闭', exact: true }).at(-1)!.click();
    });
    expect(revokeSpy).toHaveBeenCalledWith('blob:w35-notice-1');
  });

  it('CustomerStatements: opens in-app PdfPreviewDialog when window.open returns null', async () => {
    const state = baseState();
    state.customers.push({ id: 'cust-s', name: 'Cedar Co' } as any);
    state.files.push({
      id: 'soa-file-1', name: 'SOA-2026-0001.pdf', mimeType: 'application/pdf', size: 160,
      storageKey: 'ws/soa-file-1', createdAt: '2026-12-10T08:00:00Z',
    } as any);
    state.customerStatements = [{
      id: 'st-1', customerId: 'cust-s', statementNo: 'SOA-2026-0001', seq: 1,
      fileId: 'soa-file-1', fileName: 'SOA-2026-0001.pdf', asOf: '2026-12-13',
      generatedAt: '2026-12-13T08:00:00Z', generatedBy: 'Finance', totals: [{ currency: 'USD', net: '500.00' }],
    }] as any;
    bridge.w = makeWorkspace(state);

    vi.spyOn(window, 'open').mockReturnValue(null);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:w35-soa-1');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer }));

    await act(async () => {
      root!.render(
        <GuardedHost route={{ view: 'invoices' }} go={go}>
          <CustomerStatementCard customerId="cust-s" />
        </GuardedHost>,
      );
    });

    await act(async () => {
      getByRole(host, 'button', { name: '打开', exact: true }).click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const iframe = document.querySelector('iframe[data-pdf-preview-frame]') as HTMLIFrameElement | null;
    expect(iframe).not.toBeNull();
    expect(iframe!.getAttribute('src')).toBe('blob:w35-soa-1');
    const dialog = iframe!.closest('[role="dialog"]') as HTMLElement;
    await act(async () => {
      within(dialog).getAllByRole('button', { name: '关闭', exact: true }).at(-1)!.click();
    });
    expect(revokeSpy).toHaveBeenCalledWith('blob:w35-soa-1');
  });
});

describe('Wave 35 Track 4 — Frontend SSE cross-chunk CRLF handling, invalid AI source filtering & W34-NEW-3', () => {
  const enc = new TextEncoder();

  it('WorkspaceApp floating assistant parses SSE done frame when \\r and \\n are split across chunks and EOF has no trailing newline', async () => {
    const state = baseState();
    state.orders.push({ id: 'ord-sse', code: 'SO-SSE-01', customer: 'Cedar', state: 'Open', currency: 'USD', amount: 100 } as any);
    bridge.w = makeWorkspace(state);
    history.replaceState(null, '', '/?view=orders/detail&id=ord-sse');

    const doneBytes = enc.encode('event: done\r\ndata: {"mode":"read_only","text":"跨块CRLF与中文多字节解析成功","revision":4,"sources":[]}');
    // Split mid-UTF8 multi-byte character as well as between \r and \n byte-by-byte
    const midUtf8 = doneBytes.indexOf(0xe4); // first byte of a 3-byte Chinese UTF-8 char
    const chunks = [
      enc.encode('event: delta\r\ndata: {"chunk":"流式片段"}\r'),
      enc.encode('\n'),
      enc.encode('\r'),
      enc.encode('\n'),
      doneBytes.slice(0, midUtf8 + 1),
      doneBytes.slice(midUtf8 + 1),
    ];
    vi.stubGlobal('fetch', vi.fn((url: unknown) => {
      if (url === '/api/hr/teams/mine') return Promise.resolve({ ok: true, json: async () => ({ ok: true, teams: [] }) });
      return Promise.resolve(makeSseResponse(chunks));
    }));

    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <WorkspaceApp theme="light" locale="zh-CN" toggleTheme={vi.fn()} />
          </ToastProvider>
        </MistRoot>,
      );
    });

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true }));
    });
    const drawer = getByRole(document.body, 'dialog', { name: uiText('小竹') });
    const input = getByRole(drawer, 'textbox', { name: uiText('输入问题') }) as HTMLTextAreaElement;
    setFieldValue(input, '测试跨块 SSE');
    await act(async () => {
      getByRole(drawer, 'button', { name: uiText('发送') }).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await import('../pages/modules/XiaozhuMarkdown');
    });

    expect(drawer.textContent).toContain('跨块CRLF与中文多字节解析成功');
    expect(drawer.textContent).not.toContain('助手响应格式无效');
    expect(drawer.textContent).not.toContain('连接中断');
  });

  it('AssistantPage parses SSE done frame when \\r and \\n are split across chunks and multiple events arrive back-to-back', async () => {
    const state = baseState();
    bridge.w = makeWorkspace(state);
    bridge.api.mockImplementation(async (url: string) =>
      url.endsWith('/agent-task-capabilities') ? { platformAvailable: false } : { items: [], nextCursor: null },
    );

    const chunks = [
      enc.encode('event: delta\r'),
      enc.encode('\ndata: {"chunk":"第一段"}\r\n\r'),
      enc.encode('\nevent: delta\r\ndata: {"chunk":"第二段"}\r\n\r\nevent: done\r'),
      enc.encode('\ndata: {"mode":"read_only","text":"完整页SSE回复成功","revision":4,"sources":[]}'),
    ];
    vi.stubGlobal('fetch', vi.fn((url: unknown) => {
      if (String(url).endsWith('/assistant/status')) {
        return Promise.resolve({ ok: true, json: async () => ({ status: { configured: true } }) });
      }
      return Promise.resolve(makeSseResponse(chunks));
    }));

    await act(async () => {
      root!.render(
        <GuardedHost route={{ view: 'assistant' }} go={go}>
          <AssistantConversationProvider scope={`${bridge.sessionKey}:ws-w35`}>
            <AssistantPage />
          </AssistantConversationProvider>
        </GuardedHost>,
      );
    });

    const textarea = getByLabelText(host, '向助手提问') as HTMLTextAreaElement;
    setFieldValue(textarea, '核对完整页跨块 SSE');
    await act(async () => {
      getByRole(host, 'button', { name: '发送', exact: true }).click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.textContent).toContain('完整页SSE回复成功');
    expect(host.textContent).not.toContain('助手响应格式无效');
    expect(host.textContent).not.toContain('连接中断');
  });

  it('WorkspaceApp excludes cancelled/closed/void/rejected records from currentAiSource while keeping active records selectable', async () => {
    const state = baseState();
    state.fulfillment.purchases.push(
      { id: 'po-cancelled', code: 'PO-CAN-1', state: 'cancelled' } as any,
      { id: 'po-active', code: 'PO-ACT-1', state: 'draft' } as any,
    );
    state.fulfillment.shipments.push(
      { id: 'sh-cancelled', code: 'SH-CAN-1', state: 'cancelled' } as any,
      { id: 'sh-active', code: 'SH-ACT-1', state: 'preparing' } as any,
    );
    state.productions.push(
      { id: 'pr-closed', code: 'PR-CLS-1', closed: true } as any,
      { id: 'pr-active', code: 'PR-ACT-1', closed: false } as any,
    );
    state.payables.bills.push(
      { id: 'ap-void', code: 'AP-VOID-1', state: 'void', lines: [], amount: 100, paid: 0, currency: 'USD', supplierId: 'sup-1', supplier: 'Supplier A', dueDate: '2026-12-30' } as any,
      { id: 'ap-open', code: 'AP-OPEN-1', state: 'open', lines: [], amount: 100, paid: 0, currency: 'USD', supplierId: 'sup-1', supplier: 'Supplier A', dueDate: '2026-12-30' } as any,
    );
    state.payables.requests.push(
      { id: 'req-cancelled', code: 'REQ-CAN-1', state: 'cancelled', amount: 50, currency: 'USD', supplierId: 'sup-1', supplier: 'Supplier A', billIds: [] } as any,
      { id: 'req-rejected', code: 'REQ-REJ-1', state: 'rejected', amount: 50, currency: 'USD', supplierId: 'sup-1', supplier: 'Supplier A', billIds: [] } as any,
      { id: 'req-pending', code: 'REQ-OK-1', state: 'pending', amount: 50, currency: 'USD', supplierId: 'sup-1', supplier: 'Supplier A', billIds: [] } as any,
    );
    bridge.w = makeWorkspace(state);
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: async () => ({ ok: true, teams: [] }) })));

    const cases: Array<{ view: string; id: string; code: string; allowed: boolean }> = [
      { view: 'procurement', id: 'po-cancelled', code: 'PO-CAN-1', allowed: false },
      { view: 'procurement', id: 'po-active', code: 'PO-ACT-1', allowed: true },
      { view: 'shipments', id: 'sh-cancelled', code: 'SH-CAN-1', allowed: false },
      { view: 'shipments', id: 'sh-active', code: 'SH-ACT-1', allowed: true },
      { view: 'production-board', id: 'pr-closed', code: 'PR-CLS-1', allowed: false },
      { view: 'production-board', id: 'pr-active', code: 'PR-ACT-1', allowed: true },
      { view: 'payment-vouchers', id: 'ap-void', code: 'AP-VOID-1', allowed: false },
      { view: 'payment-vouchers', id: 'ap-open', code: 'AP-OPEN-1', allowed: true },
      { view: 'payment-vouchers', id: 'req-cancelled', code: 'REQ-CAN-1', allowed: false },
      { view: 'payment-vouchers', id: 'req-rejected', code: 'REQ-REJ-1', allowed: false },
      { view: 'payment-vouchers', id: 'req-pending', code: 'REQ-OK-1', allowed: true },
    ];

    for (const entry of cases) {
      history.replaceState(null, '', `/?view=${encodeURIComponent(entry.view)}&id=${encodeURIComponent(entry.id)}`);
      const localHost = document.createElement('div');
      document.body.append(localHost);
      const localRoot = createRoot(localHost);
      try {
        await act(async () => {
          localRoot.render(
            <MistRoot>
              <ToastProvider>
                <WorkspaceApp theme="light" locale="zh-CN" toggleTheme={vi.fn()} />
              </ToastProvider>
            </MistRoot>,
          );
        });
        await act(async () => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true }));
        });
        const drawer = getByRole(document.body, 'dialog', { name: uiText('小竹') });
        const refBtn = queryByRole(drawer, 'button', { name: `引用当前来源：${entry.code}` });
        if (entry.allowed) {
          expect(refBtn, `${entry.view}:${entry.id} should be selectable`).not.toBeNull();
        } else {
          expect(refBtn, `${entry.view}:${entry.id} should be excluded`).toBeNull();
        }
      } finally {
        await act(async () => {
          localRoot.unmount();
        });
        localHost.remove();
      }
    }
  });

  it('W34-NEW-3: WorkspaceApp floating overview quick-open dev button localizes d.state in en-US with zero Chinese leakage', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');

    const state = baseState();
    state.devs.push({
      id: 'dev-en-1', code: 'DEV-2026-EN1', name: 'Wool Blazer', style: 'WB-EN', owner: 'Alex', ownerId: 'actor-w35',
      due: '2026-12-30', dueRel: '', stage: 2, state: 'QC 待评审', tone: 'warn', ver: 'R1-A', fac: 1, img: 'suit',
      factory: 'F1', sample: 'S1', fabric: 'Wool', goal: 'Fit check', customer: 'Cedar', customerId: '',
      currentVersionId: 'ver-en-1', versionIds: ['ver-en-1'],
      values: { name: 'Wool Blazer', style: 'WB-EN', domain: 'garment', factories: ['f1'] },
      fileIds: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    } as any);
    bridge.w = makeWorkspace(state);
    history.replaceState(null, '', '/?view=cockpit');
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: async () => ({ ok: true, teams: [] }) })));

    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <WorkspaceApp theme="light" locale="en-US" toggleTheme={vi.fn()} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true }));
    });

    const drawer = getByRole(document.body, 'dialog', { name: uiText('小竹') });
    const devButton = getAllByRole(drawer, 'button').find(btn => btn.textContent?.includes('DEV-2026-EN1'));
    expect(devButton).toBeTruthy();
    expect(devButton!.textContent).toContain('Wool Blazer');
    expect(devButton!.textContent).not.toMatch(HAS_ZH);
  });
});

describe('Wave 35 Track 4 — Synchronous submit locks on QcReportEditor & CalendarPage', () => {
  it('QcReportEditor: prevents duplicate fulfillment.qc.report on rapid double-click, locks concurrent file upload, and releases lock cleanly after failure', async () => {
    const state = baseState();
    state.devs.push({ id: 'dev-qc', code: 'DEV-QC', values: { domain: 'fabric' }, versionIds: ['ver-qc'] } as any);
    state.versions.push({ id: 'ver-qc', devId: 'dev-qc', label: 'R1-A', returnedAt: '2026-12-10T08:00:00Z', confirmations: [], fileIds: [], qc: null } as any);
    const qcTask: FulfillmentQcTask = {
      id: 'qc-task-1', code: 'QC-001', source: { kind: 'version', devId: 'dev-qc', versionId: 'ver-qc' },
      domain: 'fabric', kind: 'sample', factory: 'Factory A', location: 'Room 1', contact: '', due: '2026-12-20',
      requestedBy: 'Alex', assignee: 'QC A', assigneeId: 'actor-w35', state: 'working', reportIds: [],
      createdAt: '2026-12-10T08:00:00Z',
    };
    state.fulfillment.qcTasks.push(qcTask);

    const pendingRun1 = deferred<any>();
    const pendingUpload = deferred<{ id: string }>();
    const run = vi.fn()
      .mockImplementationOnce(() => pendingRun1.promise)
      .mockResolvedValueOnce({ requestId: 'req-qc-2', revision: 5, result: {} });
    const uploadFile = vi.fn(() => pendingUpload.promise);
    const onClose = vi.fn();
    bridge.w = makeWorkspace(state, { run, uploadFile });

    await act(async () => {
      root!.render(
        <GuardedHost route={{ view: 'qc-workbench', id: 'qc-task-1' }} go={go}>
          <QcReportEditor task={qcTask} onClose={onClose} />
        </GuardedHost>,
      );
    });

    // 1. Concurrent file uploads blocked by synchronous submitLock
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();
    const fakeFile = new File(['abc'], 'photo.jpg', { type: 'image/jpeg' });
    await act(async () => {
      Object.defineProperty(fileInput, 'files', { configurable: true, value: [fakeFile] });
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(uploadFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      pendingUpload.resolve({ id: 'file-qc-photo-1' });
      await Promise.resolve();
    });

    // 2. Fill valid QC report fields and open confirm dialog
    setFieldValue(getByRole(host, 'combobox', { name: '本次结论' }) as HTMLSelectElement, 'pass');
    setFieldValue(getByRole(host, 'textbox', { name: '报告编号' }) as HTMLInputElement, 'RPT-LOCK-01');
    setFieldValue(getByRole(host, 'textbox', { name: '专业意见与影响范围' }) as HTMLTextAreaElement, '首样合格');
    await act(async () => {
      getByRole(host, 'button', { name: '添加面料实测' }).click();
    });
    setFieldValue(getByRole(host, 'textbox', { name: '实测项目 1' }) as HTMLInputElement, '克重');
    setFieldValue(getByRole(host, 'textbox', { name: '实测值 1' }) as HTMLInputElement, '240');
    setFieldValue(getByRole(host, 'textbox', { name: '原单位 1' }) as HTMLInputElement, 'g/m²');

    await act(async () => {
      getByRole(host, 'button', { name: '提交报告' }).click();
    });

    const confirmDialog = getByRole(document.body, 'dialog', { name: '确认提交QC报告' });
    const confirmBtn = within(confirmDialog).getByRole('button', { name: '确认提交' });

    // Rapid synchronous double-click inside the same tick -> run must be called strictly once
    await act(async () => {
      confirmBtn.click();
      confirmBtn.click();
    });
    expect(run).toHaveBeenCalledTimes(1);

    // Reject first attempt -> lock must release in finally so retry succeeds
    await act(async () => {
      pendingRun1.reject(new Error('网络抖动'));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('网络抖动');
    expect(onClose).not.toHaveBeenCalled();

    // Retry submit succeeds
    await act(async () => {
      getByRole(host, 'button', { name: '提交报告' }).click();
    });
    const retryDialog = getByRole(document.body, 'dialog', { name: '确认提交QC报告' });
    await act(async () => {
      within(retryDialog).getByRole('button', { name: '确认提交' }).click();
      await Promise.resolve();
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('CalendarPage: blocks rapid double-submit and unconditionally releases lock via ownership token across workspace switch and unmount', async () => {
    const state = baseState();
    const pendingSave1 = deferred<any>();
    const run = vi.fn()
      .mockImplementationOnce(() => pendingSave1.promise)
      .mockResolvedValueOnce({ requestId: 'req-cal-2', revision: 5, result: {} });
    bridge.w = makeWorkspace(state, { run });

    const renderPage = async () => {
      await act(async () => {
        root!.render(
          <GuardedHost route={{ view: 'calendar' }} go={go}>
            <CalendarPage />
          </GuardedHost>,
        );
      });
    };

    await renderPage();
    await act(async () => {
      getByRole(host, 'button', { name: '新建日程' }).click();
    });
    setFieldValue(getByRole(host, 'textbox', { name: '日程名称' }) as HTMLInputElement, '生产例会');

    // Rapid double-click submit fires run strictly once
    const submitBtn = getByRole(host, 'button', { name: '保存日程' });
    await act(async () => {
      submitBtn.click();
      submitBtn.click();
    });
    expect(run).toHaveBeenCalledTimes(1);

    // Switch workspace while request 1 is still in-flight (making old owns() false), then switch back and settle request 1
    bridge.w = makeWorkspace(baseState(), { workspace: { id: 'ws-w35-other', name: 'Other Co', revision: 1 }, run });
    await renderPage();

    // Resolve the stale request from ws-w35; must not deadlock ws-w35-other
    await act(async () => {
      pendingSave1.reject(new Error('旧工作区超时'));
      await Promise.resolve();
    });

    // New workspace remains fully interactive and can create & save without deadlock
    await act(async () => {
      getByRole(host, 'button', { name: '新建日程' }).click();
    });
    setFieldValue(getByRole(host, 'textbox', { name: '日程名称' }) as HTMLInputElement, '新公司会议');
    await act(async () => {
      getByRole(host, 'button', { name: '保存日程' }).click();
      await Promise.resolve();
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1][0]).toMatchObject({
      type: 'calendar.save',
      payload: expect.objectContaining({ title: '新公司会议' }),
    });

    // Unmount during an in-flight delete must settle cleanly without throwing
    const stateWithEvent = baseState();
    const eventDay = new Date().toISOString().slice(0, 10);
    stateWithEvent.calendar.push({
      id: 'evt-del-1', title: '待删评审', date: eventDay, time: '10:00', note: '', ownerId: 'actor-w35',
    } as any);
    const pendingDelete = deferred<any>();
    const delRun = vi.fn().mockImplementationOnce(() => pendingDelete.promise);
    bridge.w = makeWorkspace(stateWithEvent, { workspace: { id: 'ws-w35-del', name: 'Del Co', revision: 2 }, run: delRun });
    await act(async () => {
      root!.render(
        <GuardedHost route={{ view: 'calendar', section: eventDay }} go={go}>
          <CalendarPage />
        </GuardedHost>,
      );
    });
    await act(async () => {
      getByRole(host, 'button', { name: '待删评审' }).click();
    });
    await act(async () => {
      getByRole(host, 'button', { name: '删除日程' }).click();
    });
    const delDialog = getByRole(document.body, 'dialog', { name: '删除日程？' });
    const delConfirm = within(delDialog).getByRole('button', { name: '删除', exact: true });
    await act(async () => {
      delConfirm.click();
      delConfirm.click();
    });
    expect(delRun).toHaveBeenCalledTimes(1);
    await act(async () => {
      root!.unmount();
    });
    root = undefined;
    await act(async () => {
      pendingDelete.resolve({ requestId: 'req-del', revision: 3, result: {} });
      await Promise.resolve();
    });
  });
});
