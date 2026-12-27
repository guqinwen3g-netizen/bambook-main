// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reviewSignatureImages, type MistReview } from './reviews';
import { lineAmountMinor } from '../../../../server/src/shared/mistWorkspacePure';
import { formatOrderQuantity } from '../pages/orderAmounts';
import { FinanceMultiAllocate } from '../pages/FinanceMultiAllocate';
import { MistRoot } from '../../../../components/mist';
import { createMistState, type MistInvoice, type MistReceipt } from '../../../../server/src/shared/mistWorkspace';

let host: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
  vi.restoreAllMocks();
});

describe('Wave I frontend state, precision and leak regression guards', () => {
  it('[I1 P1-6] reviewSignatureImages revokes previously created Blob URLs when a subsequent signature fetch fails or aborts', async () => {
    const created: string[] = [];
    const revoked: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:sig-${created.length + 1}`;
      created.push(url);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revoked.push(url);
    });
    let call = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      call += 1;
      if (call === 1) {
        return new Response('<svg/>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
      }
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    });

    const row = {
      id: 'rev-1',
      workspaceId: 'ws-1',
      workspaceName: 'Demo',
      revision: 1,
      canDecide: false,
      signatureFileIds: ['f-sig-1', 'f-sig-2'],
    } as unknown as MistReview;

    await expect(reviewSignatureImages(row)).rejects.toMatchObject({ name: 'AbortError' });
    expect(created).toEqual(['blob:sig-1']);
    expect(revoked).toEqual(['blob:sig-1']);
  });

  it('[I1 P1-4] BigInt lineAmountMinor CI preview avoids binary float truncation (1.005 * 1 -> 1.01, not 1.00)', () => {
    const lines = [{ quantity: 1.005, price: 1 }];
    const legacyFloat = lines.reduce((n, l) => n + Math.round(l.quantity * l.price * 100), 0) / 100;
    const exactAmount = Number(lines.reduce((n, l) => n + BigInt(lineAmountMinor(l.quantity, l.price)), 0n)) / 100;
    expect(legacyFloat).toBe(1);
    expect(exactAmount).toBe(1.01);
  });

  it('[I1 P2-7] formatOrderQuantity preserves up to 4 fractional decimal places for fabric/trim orders', () => {
    expect(formatOrderQuantity(12.5)).toBe('12.5');
    expect(formatOrderQuantity(1200.375)).toBe('1,200.375');
    expect(formatOrderQuantity(100)).toBe('100');
  });

  it('[I1 P1-5] FinanceMultiAllocate surfaces server failure inside dialog and clears it on edit', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const onClearFailure = vi.fn();
    const state = createMistState({ id: () => 'id', now: '2026-12-28T00:00:00Z', actorName: 'Test' }, 'empty');
    const receipt: MistReceipt = {
      id: 'rc-1',
      code: 'RC-2026-01',
      date: '2026-12-01',
      payer: 'Demo Buyer',
      amount: 1000,
      remaining: 1000,
      currency: 'USD',
      ref: 'TT-1',
      state: 'unmatched',
    };
    const invoice: MistInvoice = {
      id: 'inv-1',
      code: 'CI-2026-01',
      orderId: 'o-1',
      order: 'SO-2026-01',
      customerId: 'c-1',
      customer: 'Demo Buyer',
      amount: 1000,
      open: 1000,
      currency: 'USD',
      due: '2026-12-30',
    };
    state.receipts = [receipt];
    state.invoices = [invoice];

    act(() => {
      root!.render(
        <MistRoot>
          <FinanceMultiAllocate
            receipt={receipt}
            invoices={[invoice]}
            state={state}
            busy={false}
            failure="并发版本已更新，请刷新重试"
            onClearFailure={onClearFailure}
            onClose={() => undefined}
            onSubmit={() => undefined}
          />
        </MistRoot>,
      );
    });

    expect(document.body.textContent).toContain('并发版本已更新，请刷新重试');
    const fillBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('全额'));
    expect(fillBtn).toBeTruthy();
    act(() => {
      fillBtn!.click();
    });
    expect(onClearFailure).toHaveBeenCalled();
  });
});
