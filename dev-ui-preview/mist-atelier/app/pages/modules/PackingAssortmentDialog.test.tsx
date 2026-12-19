// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PackingAssortmentDialog } from './PackingAssortmentDialog';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('W96 #18: locks confirm/cancel synchronously during async onSave and unlocks after rejection', async () => {
  let rejectSave!: (reason: unknown) => void;
  const onSave = vi.fn(() => new Promise<void>((_, reject) => { rejectSave = reject; }));
  const onClose = vi.fn();
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <PackingAssortmentDialog
            carton="C001"
            quantity={10}
            spec={{ sizes: ['M', 'L'], rows: [{ color: '黑色', total: 10, cells: { M: 4, L: 6 } }] }}
            value={[{ color: '黑色', size: 'M', quantity: 4 }, { color: '黑色', size: 'L', quantity: 6 }]}
            onClose={onClose}
            onSave={onSave}
          />
        </ToastProvider>
      </MistRoot>,
    );
  });

  const dlg = getByRole(document.body, 'dialog');
  const confirmBtn = getByRole(dlg, 'button', { name: '确定' }) as HTMLButtonElement;
  const cancelBtn = getByRole(dlg, 'button', { name: '取消' }) as HTMLButtonElement;

  await act(async () => {
    confirmBtn.click();
    confirmBtn.click();
  });
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(confirmBtn.disabled).toBe(true);
  expect(cancelBtn.disabled).toBe(true);

  await act(async () => {
    cancelBtn.click();
  });
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => {
    rejectSave(new Error('save failed'));
  });
  expect(confirmBtn.disabled).toBe(false);
  expect(cancelBtn.disabled).toBe(false);
});
