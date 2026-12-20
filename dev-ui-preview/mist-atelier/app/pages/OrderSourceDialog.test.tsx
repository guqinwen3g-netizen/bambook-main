// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { OrderSourceDialog } from './OrderSourceDialog';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mockState = {
  customers: [{ id: 'c1', name: 'Demo Buyer' }],
  devs: [],
  versions: [],
  market: {
    products: [],
    quotations: [
      {
        id: 'q1',
        code: 'QT-2026-001',
        customerId: 'c1',
        season: 'SS27',
        status: 'Accepted',
        currency: 'USD',
        total: '14400.00',
        lines: [{ id: 'ql1', name: 'Wool Jacket', qty: 120, unit: '件', price: '120.00', productId: '', sourceDevId: '' }],
      },
    ],
  },
};

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => ({ state: mockState, workspace: { id: 'w1' }, pending: null, run: vi.fn() }),
}));
vi.mock('../runtime/auth', () => ({
  useOptionalMistSession: () => ({ user: { id: 'u1', name: 'Alice' } }),
}));
vi.mock('../nav', () => ({
  useNav: () => ({ go: vi.fn() }),
}));

let host: HTMLDivElement;
let root: Root;

afterEach(() => {
  if (root) act(() => root.unmount());
  host?.remove();
  document.body.innerHTML = '';
});

it('W121: formats quotation totals in OrderSourceDialog with thousands separators matching formatMoneyCodeAfter', async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <OrderSourceDialog open onClose={vi.fn()} type="garment" canWrite />
        </ToastProvider>
      </MistRoot>,
    );
  });
  const quoteBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('从报价转单'))!;
  await act(async () => quoteBtn.click());
  expect(document.body.textContent).toContain('14,400.00 USD');
  expect(document.body.textContent).not.toContain('14400.00 USD');
});
