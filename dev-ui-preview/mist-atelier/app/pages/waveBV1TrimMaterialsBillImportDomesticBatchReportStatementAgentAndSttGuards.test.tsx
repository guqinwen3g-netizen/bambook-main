// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import * as authRuntime from '../runtime/auth';
import * as workspaceRuntime from '../runtime/workspace';
import { SupplierInvoiceTypeDialog } from './SupplierInvoiceTypeDialog';
import { DomesticInvoiceDialog } from './modules/DomesticInvoiceDialog';
import { CustomerStatementCard, statementCustomers } from './modules/CustomerStatements';
import { AgentIdentities } from './AgentIdentities';
import { localSttService } from '../../../../services/localSttService';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function mountNode(node: React.ReactElement) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(node);
  });
}

afterEach(async () => {
  await localSttService.cancel().catch(() => undefined);
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
  delete (window as any).bambookLocalSTT;
  vi.restoreAllMocks();
});

describe('Wave BV1 — SupplierInvoiceType, DomesticInvoice, CustomerStatements, AgentIdentities 409/scope guards & localSttService re-entrancy', () => {
  it('BV1-03: SupplierInvoiceTypeDialog self-heals openRevisionRef via getLiveRevision on 409 conflict', async () => {
    let liveRev = 14;
    const runCalls: Array<{ cmd: any; opts: any }> = [];
    const runMock = vi.fn(async (cmd: any, opts?: any) => {
      runCalls.push({ cmd, opts });
      if (runCalls.length === 1) {
        liveRev = 19;
        throw Object.assign(new Error('并发版本冲突'), { statusCode: 409, code: 'REVISION_CONFLICT' });
      }
      return { revision: 20, result: {} };
    });

    vi.spyOn(authRuntime, 'useOptionalMistSession').mockReturnValue({
      sessionKey: 'sess-1',
      user: { id: 'u-1' },
      hasPermission: () => true,
    } as any);
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue({
      state: { files: [] },
      saving: false,
      pending: null,
      pendingCreate: null,
      workspace: { id: 'ws-1', revision: 14 },
      getLiveRevision: () => liveRev,
      run: runMock,
      uploadFile: vi.fn(),
    } as any);

    const onClose = vi.fn();
    const bill: any = { id: 'bill-1', invoiceType: 'vat-general', fileIds: [] };
    mountNode(
      <MistRoot>
        <ToastProvider>
          <SupplierInvoiceTypeDialog bill={bill} onClose={onClose} />
        </ToastProvider>
      </MistRoot>,
    );

    const textarea = document.querySelector('textarea[aria-label="核对依据"]') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(textarea, '已核对普票原件');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const saveBtn = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
      b => b.textContent?.trim() === '保存',
    ) as HTMLButtonElement;
    expect(saveBtn).toBeTruthy();
    expect(saveBtn.disabled).toBe(false);

    await act(async () => {
      saveBtn.click();
    });
    expect(runCalls[0]?.opts).toEqual({ expectedRevision: 14 });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      saveBtn.click();
    });
    expect(runCalls[1]?.opts).toEqual({ expectedRevision: 19 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('BV1-05: DomesticInvoiceDialog hides partial cross-team shipments (hiddenCount > 0) and blocks held/archived customers', () => {
    const state = createMistState({ id: () => 'id-1', now: '2026-10-15T00:00:00.000Z', actorName: 'Tester' }, 'empty');
    state.customers = [
      { id: 'c-dom', code: 'C-DOM', name: '内销客户', country: 'CN', city: '上海', industry: '服饰', owner: 'Sales', ownerId: 'u-1', grade: 'A', currency: 'CNY', terms: '月结', incoterm: 'EXW', categories: '成衣', creditLimit: 100000, since: '2026-01-01' },
    ];
    state.orders = [
      {
        id: 'ord-dom',
        code: 'SO-DOM-01',
        type: 'garment',
        tradeScope: 'domestic',
        customer: '内销客户',
        customerId: 'c-dom',
        currency: 'CNY',
        due: '2026-11-01',
        owner: 'Sales',
        ownerId: 'u-1',
        state: '生产中',
        tone: 'accent',
        checklist: [],
        governance: {
          status: 'approved',
          contract: { kind: 'standard', tradeScope: 'domestic', currency: 'CNY', totalAmount: 10000 },
        },
      } as any,
    ];
    state.orderLines = [
      { id: 'ol-dom', orderId: 'ord-dom', name: '夹克', style: 'JK-1', qty: 100, unit: '件', price: 100, amount: 10000 } as any,
    ];
    state.fulfillment.shipments = [
      {
        id: 'shp-own',
        code: 'SHP-OWN-01',
        state: 'departed',
        mode: 'domestic',
        tradeScope: 'domestic',
        lines: [{ orderId: 'ord-dom', lineId: 'ol-dom', quantity: 50 }],
        fileIds: [],
      } as any,
      {
        id: 'shp-partial',
        code: 'SHP-PARTIAL-02',
        state: 'departed',
        mode: 'domestic',
        tradeScope: 'domestic',
        hiddenCount: 1,
        lines: [{ orderId: 'ord-dom', lineId: 'ol-dom', quantity: 50 }],
        fileIds: [],
      } as any,
    ];
    state.market.relations = [
      {
        id: 'rel-dom',
        name: '内销客户',
        category: 'Customer',
        customerId: 'c-dom',
        supplierId: '',
        country: 'CN',
        address: '上海',
        aliases: [],
        status: 'active',
        hold: { reason: '风控冻结中', at: '2026-10-14T00:00:00.000Z', actor: 'Admin' },
        contacts: [],
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-14T00:00:00.000Z',
        fileIds: [],
        note: '',
      },
    ];

    vi.spyOn(authRuntime, 'useOptionalMistSession').mockReturnValue({
      sessionKey: 'sess-1',
      user: { id: 'u-1' },
      hasPermission: () => true,
    } as any);
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue({
      state,
      workspace: { id: 'ws-1', revision: 5 },
      pending: null,
      pendingCreate: null,
    } as any);

    mountNode(
      <MistRoot>
        <ToastProvider>
          <DomesticInvoiceDialog open={true} state={state} initialOrderId="ord-dom" onClose={vi.fn()} onSubmit={vi.fn()} />
        </ToastProvider>
      </MistRoot>,
    );

    const dialogText = document.body.textContent || '';
    expect(dialogText).toContain('SHP-OWN-01');
    expect(dialogText).not.toContain('SHP-PARTIAL-02');

    const submitBtn = document.querySelector('[data-ai-guide="finance.domestic-invoice.submit"]') as HTMLButtonElement;
    expect(submitBtn).toBeTruthy();
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.getAttribute('title') || '').toContain('冻结');
  });

  it('BV1-08: CustomerStatements filters out-of-scope customers and self-heals 409 conflict on generate', async () => {
    const state = createMistState({ id: () => 'id-1', now: '2026-10-15T00:00:00.000Z', actorName: 'Tester' }, 'empty');
    state.settings.companyProfile = { legalName: 'Bambook Co., Ltd.', defaultCurrency: 'USD' } as any;
    state.customers = [
      { id: 'c-own', code: 'C1', name: '管辖客户', country: 'US', city: 'NY', industry: '服饰', owner: 'Sales A', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 50000, since: '2026-01-01' },
      { id: 'c-other', code: 'C2', name: '他组客户', country: 'GB', city: 'LDN', industry: '服饰', owner: 'Sales B', ownerId: 'u-2', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 50000, since: '2026-01-01' },
    ];
    state.invoices = [
      { id: 'inv-1', code: 'INV-1', orderId: '', order: '期初', customer: '管辖客户', customerId: 'c-own', due: '2026-10-01', amount: 500, open: 500, currency: 'USD', issuedAt: '2026-09-01', financeStatus: 'confirmed', opening: { originalAmount: 500, note: '', registeredAt: '2026-09-01', registeredBy: 'Fin' } } as any,
      { id: 'inv-2', code: 'INV-2', orderId: '', order: '期初', customer: '他组客户', customerId: 'c-other', due: '2026-10-01', amount: 800, open: 800, currency: 'USD', issuedAt: '2026-09-01', financeStatus: 'confirmed', opening: { originalAmount: 800, note: '', registeredAt: '2026-09-01', registeredBy: 'Fin' } } as any,
    ];

    const scoped = statementCustomers(state, '2026-10-15', ['c-own']);
    expect(scoped.map(c => c.id)).toEqual(['c-own']);

    let liveRev = 7;
    const runCalls: Array<{ cmd: any; opts: any }> = [];
    const runMock = vi.fn(async (cmd: any, opts?: any) => {
      runCalls.push({ cmd, opts });
      if (runCalls.length === 1) {
        liveRev = 11;
        throw Object.assign(new Error('并发冲突'), { status: 409, code: 'REVISION_CONFLICT' });
      }
      return { revision: 12, result: {} };
    });

    vi.spyOn(authRuntime, 'useMistSession').mockReturnValue({
      sessionKey: 'sess-1',
      user: { id: 'u-1' },
      hasPermission: () => true,
    } as any);
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue({
      state,
      saving: false,
      pending: null,
      pendingCreate: null,
      workspace: { id: 'ws-1', revision: 7, access: { manageableCustomerIds: ['c-own'] } },
      getLiveRevision: () => liveRev,
      run: runMock,
      downloadFile: vi.fn(),
    } as any);

    mountNode(
      <MistRoot>
        <ToastProvider>
          <CustomerStatementCard />
        </ToastProvider>
      </MistRoot>,
    );

    const genBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('生成对账单')) as HTMLButtonElement;
    expect(genBtn).toBeTruthy();
    expect(genBtn.disabled).toBe(false);

    await act(async () => {
      genBtn.click();
    });
    expect(runCalls[0]?.opts).toEqual({ expectedRevision: 7 });

    await act(async () => {
      genBtn.click();
    });
    expect(runCalls[1]?.opts).toEqual({ expectedRevision: 11 });
  });

  it('BV1-09: AgentIdentities unlocks form inputs and refreshes version/requestId after HTTP 409 conflict', async () => {
    let listVersion = 2;
    const postBodies: any[] = [];
    vi.spyOn(authRuntime, 'useMistSession').mockReturnValue({
      sessionKey: 'sess-1',
      user: { id: 'u-1' },
    } as any);
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue({
      workspace: { id: 'ws-1', revision: 1 },
    } as any);
    vi.spyOn(workspaceRuntime, 'mistApiRequest').mockImplementation(async (url: string, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return {
          canManage: true,
          owners: [{ id: 'u-1', name: 'Owner A' }],
          nextCursor: null,
          items: [
            {
              id: 'ag-1',
              name: '小竹 ERP 助手',
              ownerId: 'u-1',
              ownerName: 'Owner A',
              mode: 'read',
              state: 'active',
              version: listVersion,
              canManage: true,
              canIssue: false,
            },
          ],
        } as any;
      }
      const parsed = JSON.parse(String(init.body || '{}'));
      postBodies.push(parsed);
      if (postBodies.length === 1) {
        listVersion = 5;
        throw Object.assign(new Error('Agent 身份已被他人修改'), { status: 409, code: 'AGENT_IDENTITY_CHANGED' });
      }
      return { ok: true };
    });

    const origOrigin = window.location.origin;
    if (!origOrigin || origOrigin === 'null') {
      Object.defineProperty(window, 'location', { value: { origin: 'https://bambook.sylway.cloud' }, configurable: true });
    }

    mountNode(
      <MistRoot>
        <ToastProvider>
          <AgentIdentities management={true} />
        </ToastProvider>
      </MistRoot>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const cfgBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === '配置') as HTMLButtonElement;
    expect(cfgBtn).toBeTruthy();
    act(() => {
      cfgBtn.click();
    });

    const nameInput = document.querySelector('input[aria-label="Agent名称"]') as HTMLInputElement;
    expect(nameInput).toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(nameInput, '小竹跟单助手');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      nameInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const saveBtn = Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent?.trim() === '保存') as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(postBodies[0]?.version).toBe(2);
    // Input MUST NOT stay permanently disabled after 409!
    expect(nameInput.disabled).toBe(false);
    expect(nameInput.value).toBe('小竹跟单助手');

    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
    });
    expect(postBodies[1]?.version).toBe(5);
    expect(postBodies[1]?.requestId).not.toBe(postBodies[0]?.requestId);
    expect(postBodies[1]?.name).toBe('小竹跟单助手');
  });

  it('BV1-10: localSttService re-entrant start() supersedes active session without stale onFinal cross-talk and nulls onaudioprocess', async () => {
    const processors: Array<{ onaudioprocess: any; disconnect: any }> = [];
    const origAudioCtx = (window as any).AudioContext;
    (window as any).AudioContext = class FakeAudioContext {
      sampleRate = 16000;
      destination = {};
      resume = vi.fn(async () => undefined);
      close = vi.fn(async () => undefined);
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
      createScriptProcessor = vi.fn(() => {
        const proc = { onaudioprocess: null as any, connect: vi.fn(), disconnect: vi.fn() };
        processors.push(proc);
        return proc;
      });
    };
    const origMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [{ stop: vi.fn() }],
        })),
      },
      configurable: true,
    });

    let seq = 0;
    const finishSpy = vi.fn(async () => ({ ok: true, text: '旧输入框语音' }));
    const stopSpy = vi.fn(async () => ({ ok: true }));
    (window as any).bambookLocalSTT = {
      prepare: vi.fn(async () => ({ ok: true })),
      start: vi.fn(async () => ({ ok: true, sessionId: `stt-${++seq}` })),
      pushPcm: vi.fn(async () => ({ ok: true, text: '' })),
      finish: finishSpy,
      stop: stopSpy,
    };

    try {
      const firstFinal = vi.fn();
      const firstStatus = vi.fn();
      await localSttService.start({ onPartial: vi.fn(), onFinal: firstFinal, onStatus: firstStatus });
      expect(processors[0]?.onaudioprocess).toBeTypeOf('function');

      const secondFinal = vi.fn();
      const secondStatus = vi.fn();
      await localSttService.start({ onPartial: vi.fn(), onFinal: secondFinal, onStatus: secondStatus });

      // First session was silently superseded: no finish(), no stale onFinal(), and processor handler released
      expect(processors[0]?.onaudioprocess).toBeNull();
      expect(stopSpy).toHaveBeenCalledWith('stt-1');
      expect(finishSpy).not.toHaveBeenCalled();
      expect(firstFinal).not.toHaveBeenCalled();
      expect(secondStatus).toHaveBeenCalledWith('recording', '正在听写');
    } finally {
      (window as any).AudioContext = origAudioCtx;
      Object.defineProperty(navigator, 'mediaDevices', { value: origMediaDevices, configurable: true });
    }
  });
});
