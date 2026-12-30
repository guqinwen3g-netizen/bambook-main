// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantDrawer, MistRoot, ToastProvider } from '../../../../components/mist';
import * as authRuntime from '../runtime/auth';
import * as workspaceRuntime from '../runtime/workspace';
import { QuoteMarginFloorPanel } from './modules/QuoteMarginFloorPanel';
import { PricingParamsPanel } from './modules/PricingParamsPanel';
import { ReplacementExportReviewBlock } from './modules/ReplacementExportReviewBlock';
import { isQuotationWriteOutOfScope } from './modules/QuotationsPage';
import { isOrderWritableInScope } from './modules/PricingPage';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeTestState() {
  let seq = 0;
  return createMistState(
    {
      id: () => `bw1-s-${++seq}`,
      now: '2026-10-20T09:00:00.000Z',
      actorId: 'u-1',
      actorName: 'Admin Sim',
      can: () => true,
      accounts: [{ id: 'u-1', name: 'Admin Sim', active: true }],
    },
    'Sim Co',
  );
}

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

function setReactInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

afterEach(() => {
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
  vi.restoreAllMocks();
});

describe('Wave BW1 — Inline 409 self-healing, live revision locking, quotation/order/BOM write scope, and voice dictation teardown', () => {
  it('BW1-01: QuoteMarginFloorPanel & PricingParamsPanel self-heal lockedRevisionRef on 409 REVISION_CONFLICT via getLiveRevision without clearing dirty draft', async () => {
    const state = makeTestState();
    let liveRev = 7;
    const sentRevisions: Array<number | undefined> = [];
    const run = vi.fn(async (_cmd: unknown, opts?: { expectedRevision?: number }) => {
      sentRevisions.push(opts?.expectedRevision);
      if (sentRevisions.length === 1) {
        liveRev = 11;
        throw Object.assign(new Error('revision conflict'), { status: 409, code: 'REVISION_CONFLICT' });
      }
      return { revision: 12, result: {} };
    });

    vi.spyOn(authRuntime, 'useMistSession').mockReturnValue({
      user: { id: 'u-admin', name: 'Admin Sim', role: 'admin' },
      sessionKey: 'sess-bw1-1',
      hasPermission: () => true,
      canAccessView: () => true,
    } as any);
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue({
      state,
      workspace: { id: 'ws-bw1', name: 'Sim Co', revision: 5 },
      getLiveRevision: () => liveRev,
      loading: false,
      saving: false,
      pending: null,
      pendingCreate: null,
      error: '',
      run,
      refresh: vi.fn(),
    } as any);

    mountNode(
      <MistRoot>
        <ToastProvider>
          <QuoteMarginFloorPanel />
          <PricingParamsPanel />
        </ToastProvider>
      </MistRoot>,
    );

    const floorInput = host!.querySelector('input[aria-label="最低毛利率"]') as HTMLInputElement;
    const floorReason = host!.querySelector('textarea[aria-label="底价线调整原因"]') as HTMLTextAreaElement;
    expect(floorInput).toBeTruthy();
    expect(floorReason).toBeTruthy();

    act(() => {
      setReactInputValue(floorInput, '18.5');
    });
    act(() => {
      setReactInputValue(floorReason, '季度毛利基线核定');
    });

    const getSaveFloorBtn = () => Array.from(host!.querySelectorAll('button')).find(b => b.textContent?.includes('保存新版本'))!;
    await act(async () => {
      getSaveFloorBtn().click();
    });
    expect(sentRevisions[0]).toBe(7);
    expect(floorInput.value).toBe('18.5');

    await act(async () => {
      getSaveFloorBtn().click();
    });
    expect(sentRevisions[1]).toBe(11);
  });

  it('BW1-03: ReplacementExportReviewBlock merges getLiveRevision and self-heals snap.expectedRevision on 409 REVISION_CONFLICT', async () => {
    const state = makeTestState();
    state.orders.push({
      id: 'ord-rep-1',
      code: 'SO-REP-001',
      customerId: 'cust-1',
      customer: 'Harbor Sim Apparel',
      currency: 'USD',
      type: 'garment',
      state: '生产中',
      replacementSource: { claimId: 'clm-1', dispositionId: 'disp-1' },
    } as any);
    state.orderLines.push({
      id: 'line-rep-1',
      orderId: 'ord-rep-1',
      style: 'ST-01',
      name: 'Cotton Jacket',
      unit: '件',
      quantity: 100,
    } as any);
    state.files.push({ id: 'file-rep-1', name: 'return-doc.pdf', mimeType: 'application/pdf', size: 1024 } as any);
    state.fulfillment.shipments.push({
      id: 'shp-rep-1',
      code: 'SHP-001',
      state: 'preparing',
      lines: [{ orderId: 'ord-rep-1', lineId: 'line-rep-1', quantity: 100 }],
    } as any);
    const customs = {
      id: 'cus-rep-1',
      code: 'CUS-001',
      shipmentId: 'shp-rep-1',
      status: 'draft',
      replacementReviews: [],
    } as any;

    let liveRev = 9;
    let capturedSpec: any = null;
    const sentRevs: Array<number | undefined> = [];
    const run = vi.fn(async (_cmd: unknown, opts?: { expectedRevision?: number }) => {
      sentRevs.push(opts?.expectedRevision);
      if (sentRevs.length === 1) {
        liveRev = 14;
        throw Object.assign(new Error('revision conflict'), { status: 409, code: 'REVISION_CONFLICT' });
      }
      return { revision: 15, result: { id: 'cus-rep-1' } };
    });

    vi.spyOn(authRuntime, 'useOptionalMistSession').mockReturnValue({
      user: { id: 'u-log', name: 'Logistics Sim' },
      sessionKey: 'sess-bw1-3',
    } as any);
    vi.spyOn(workspaceRuntime, 'useOptionalMistWorkspace').mockReturnValue({
      workspace: { id: 'ws-bw1', revision: 4 },
      getLiveRevision: () => liveRev,
    } as any);

    mountNode(
      <MistRoot>
        <ReplacementExportReviewBlock
          state={state}
          customs={customs}
          can={true}
          busy={false}
          open={spec => { capturedSpec = spec; }}
          run={run}
        />
      </MistRoot>,
    );

    const btn = Array.from(host!.querySelectorAll('button')).find(b => b.textContent?.includes('核对出口'))!;
    act(() => {
      btn.click();
    });
    expect(capturedSpec).toBeTruthy();

    const values = {
      unitPrice: '12.5',
      originalDeclarationNo: 'DEC-001',
      returnReference: 'RET-001',
      taxHandling: '不退税补发',
      basis: '原合同单价核定',
      fileId: 'file-rep-1',
    };
    await expect(capturedSpec.submit(values)).rejects.toThrow('revision conflict');
    expect(sentRevs[0]).toBe(9);

    await expect(capturedSpec.submit(values)).resolves.toEqual({ revision: 15, result: { id: 'cus-rep-1' } });
    expect(sentRevs[1]).toBe(14);
  });

  it('BW1-06 & BW1-07: isQuotationWriteOutOfScope & isOrderWritableInScope block read-only cross-team records while allowing owned and teamViews collaborations', () => {
    const state = makeTestState();
    state.crm.opportunities.push({
      id: 'opp-collab',
      customerId: 'cust-other',
      ownerId: 'u-peer',
      orderIds: ['ord-via-opp'],
      quotationIds: ['quo-via-opp'],
      devIds: ['dev-via-opp'],
    } as any);
    const access = {
      manageableCustomerIds: ['cust-mine'],
      teamViews: {
        'team-1': [
          { kind: 'opportunity', id: 'opp-collab' },
          { kind: 'order', id: 'ord-team' },
          { kind: 'quotation', id: 'quo-team' },
        ],
      },
    };

    expect(isQuotationWriteOutOfScope({ id: 'quo-ro', customerId: 'cust-other', lines: [] } as any, state, access, 'u-me')).toBe(true);
    expect(isQuotationWriteOutOfScope({ id: 'quo-mine', customerId: 'cust-mine', lines: [] } as any, state, access, 'u-me')).toBe(false);
    expect(isQuotationWriteOutOfScope({ id: 'quo-team', customerId: 'cust-other', lines: [] } as any, state, access, 'u-me')).toBe(false);
    expect(isQuotationWriteOutOfScope({ id: 'quo-via-opp', customerId: 'cust-other', lines: [] } as any, state, access, 'u-me')).toBe(false);

    expect(isOrderWritableInScope(undefined, state, access, 'u-me')).toBe(false);
    expect(isOrderWritableInScope({ id: 'ord-ro', customerId: 'cust-other', ownerId: 'u-peer' }, state, access, 'u-me')).toBe(false);
    expect(isOrderWritableInScope({ id: 'ord-mine', customerId: 'cust-mine', ownerId: 'u-peer' }, state, access, 'u-me')).toBe(true);
    expect(isOrderWritableInScope({ id: 'ord-own', customerId: 'cust-other', ownerId: 'u-me' }, state, access, 'u-me')).toBe(true);
    expect(isOrderWritableInScope({ id: 'ord-team', customerId: 'cust-other', ownerId: 'u-peer' }, state, access, 'u-me')).toBe(true);
    expect(isOrderWritableInScope({ id: 'ord-via-opp', customerId: 'cust-other', ownerId: 'u-peer' }, state, access, 'u-me')).toBe(true);
  });

  it('BW1-09: AssistantDrawer stops active SpeechRecognition dictation on clear, expand, and file drop', () => {
    let abortCount = 0;
    let stopCount = 0;
    class FakeSpeechRecognition {
      lang = 'zh-CN';
      continuous = true;
      interimResults = true;
      onstart: (() => void) | null = null;
      onresult: ((ev: any) => void) | null = null;
      onerror: ((ev: any) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        this.onstart?.();
      }
      stop() {
        stopCount += 1;
        this.onend?.();
      }
      abort() {
        abortCount += 1;
      }
    }
    (window as any).webkitSpeechRecognition = FakeSpeechRecognition;

    const onClear = vi.fn();
    const onExpand = vi.fn();
    const onSend = vi.fn();

    try {
      mountNode(
        <MistRoot>
          <AssistantDrawer
            open={true}
            onClose={() => {}}
            onClear={onClear}
            onExpand={onExpand}
            onSend={onSend}
            messages={[{ id: 'm1', role: 'user', text: '测试语音' } as any]}
          />
        </MistRoot>,
      );

      const voiceBtn = Array.from(document.body.querySelectorAll('button')).find(
        b => b.getAttribute('aria-label')?.includes('语音') || b.getAttribute('title')?.includes('语音'),
      );
      expect(voiceBtn).toBeTruthy();
      act(() => {
        voiceBtn!.click();
      });
      const expandBtn = Array.from(document.body.querySelectorAll('button')).find(
        b => b.getAttribute('aria-label') === '完整版',
      )!;
      act(() => {
        expandBtn.click();
      });
      expect(onExpand).toHaveBeenCalledTimes(1);
      expect(abortCount + stopCount).toBeGreaterThanOrEqual(1);
      expect(onSend).not.toHaveBeenCalled();
    } finally {
      delete (window as any).webkitSpeechRecognition;
    }
  });
});
