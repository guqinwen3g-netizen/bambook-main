// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent } from '@testing-library/dom';
import { MistRoot } from '../../../../../components/mist';
import { OrderBreakdownEditor } from '../OrderBreakdownEditor';
import type { OrderLineBreakdown } from '../../../../../server/src/shared/mistOrderBreakdown';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
});

describe('Wave D3 Step 2: stable row/column keys prevent state bleeding on deletion', () => {
  it('OrderBreakdownEditor deleting row 0 preserves row 1 OrderNumberInput draft without bleeding row 0 empty text', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    function Harness() {
      const [val, setVal] = React.useState<OrderLineBreakdown | undefined>({
        kind: 'garment',
        sizes: ['S', 'M'],
        rows: [
          { color: '红', quantities: [0, 0] },
          { color: '蓝', quantities: [0, 5] },
        ],
      });
      return (
        <MistRoot>
          <OrderBreakdownEditor type="garment" value={val} unit="件" onChange={setVal} />
        </MistRoot>
      );
    }

    act(() => {
      root!.render(<Harness />);
    });

    const row0S = host.querySelector<HTMLInputElement>('input[name="breakdown-0-qty-0-0"]')!;
    const row1S = host.querySelector<HTMLInputElement>('input[name="breakdown-0-qty-1-0"]')!;
    expect(row0S.value).toBe('0');
    expect(row1S.value).toBe('0');

    // Clear row 0 S to '' (Number('') === 0, so model stays 0 while local draft is '')
    // With key={index}, deleting row 0 would reuse row 0's OrderNumberInput instance for row 1 (which also has numeric value 0),
    // leaving row 1 displaying '' instead of '0'!
    act(() => {
      fireEvent.change(row0S, { target: { value: '' } });
    });
    expect(row0S.value).toBe('');

    const deleteRow0 = host.querySelector<HTMLButtonElement>('button[aria-label="删除颜色 红"]')!;
    act(() => {
      deleteRow0.click();
    });

    const remainingRow0Color = host.querySelector<HTMLInputElement>('input[name="breakdown-0-color-0"]')!;
    const remainingRow0S = host.querySelector<HTMLInputElement>('input[name="breakdown-0-qty-0-0"]')!;
    expect(remainingRow0Color.value).toBe('蓝');
    expect(remainingRow0S.value).toBe('0');
  });

  it('OrderBreakdownEditor deleting size column 0 preserves column 1 OrderNumberInput draft', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    function Harness() {
      const [val, setVal] = React.useState<OrderLineBreakdown | undefined>({
        kind: 'garment',
        sizes: ['S', 'M'],
        rows: [{ color: '白', quantities: [0, 0] }],
      });
      return (
        <MistRoot>
          <OrderBreakdownEditor type="garment" value={val} unit="件" onChange={setVal} />
        </MistRoot>
      );
    }

    act(() => {
      root!.render(<Harness />);
    });

    const col0 = host.querySelector<HTMLInputElement>('input[name="breakdown-0-qty-0-0"]')!;
    act(() => {
      fireEvent.change(col0, { target: { value: '' } });
    });
    expect(col0.value).toBe('');

    const deleteS = host.querySelector<HTMLButtonElement>('button[aria-label="删除尺码 S"]')!;
    act(() => {
      deleteS.click();
    });

    const remainingSize = host.querySelector<HTMLInputElement>('input[name="breakdown-0-size-0"]')!;
    const remainingQty = host.querySelector<HTMLInputElement>('input[name="breakdown-0-qty-0-0"]')!;
    expect(remainingSize.value).toBe('M');
    expect(remainingQty.value).toBe('0');
  });
});
