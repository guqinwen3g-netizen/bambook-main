// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { clearSessionAssistantDrafts } from '../runtime/auth';
import { readDevice, writeDevice } from '../../../../services/devicePreferences';
import { PayableDialogRecovery } from './PayableDialog';
import { BillLinkDialog } from './FinanceCloseout';
import { ModuleEditorDialog, type ModuleEditorSpec } from './modules/ModuleWorkbench';

const seam = vi.hoisted(() => ({
  workspace: { id: 'ws-ab1', revision: 1 } as { id: string; revision?: number } | null,
  state: null as MistState | null,
  saving: false,
  pending: null as any,
  pendingCreate: null as any,
  run: vi.fn(async () => ({ result: { id: 'ok' } })),
  dismissError: vi.fn(),
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => seam,
  useOptionalMistWorkspace: () => seam,
}));

let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  seam.workspace = { id: 'ws-ab1', revision: 1 };
  seam.state = createMistState({ id: () => '', now: '2026-12-28T04:00:00Z', actorName: '财务' }, 'empty');
  seam.saving = false;
  seam.pending = null;
  seam.pendingCreate = null;
  seam.run.mockClear();
  seam.dismissError.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  sessionStorage.clear();
  localStorage.clear();
});

describe('Wave AB1 Frontend Deadlock, Pending Unsaved Guard, Number Input & Sync Guards', () => {
  it('AB1 P1-1: clearSessionAssistantDrafts clears persisted shipments & orders filter keys on logout', () => {
    sessionStorage.setItem('mist.shipments.filters.u1:ws1', JSON.stringify({ query: 'secret-buyer' }));
    sessionStorage.setItem('mist.orders.filters.u1:ws1', JSON.stringify({ q: 'secret-po' }));
    sessionStorage.setItem('unrelated.key', 'keep');

    clearSessionAssistantDrafts();

    expect(sessionStorage.getItem('mist.shipments.filters.u1:ws1')).toBeNull();
    expect(sessionStorage.getItem('mist.orders.filters.u1:ws1')).toBeNull();
    expect(sessionStorage.getItem('unrelated.key')).toBe('keep');
  });

  it('AB1 P1-2 & P1-8: ModuleEditorDialog exempts unsaved guard during pending recovery, allows omitted optional number, and rejects whitespace-only number coercion to 0', async () => {
    const onClose = vi.fn();
    const submitted: Array<Record<string, unknown>> = [];
    const spec: ModuleEditorSpec = {
      title: '测试表单',
      fields: [
        { key: 'title', label: '名称', type: 'text', required: true },
        { key: 'qty', label: '选填数量', type: 'number', required: false },
      ],
      // Note: qty intentionally omitted from initialValues (undefined)
      initialValues: { title: '面料样品' },
      submit: async values => { submitted.push(values); },
    };

    // 1) Optional undefined number succeeds cleanly without false "选填数量无效"
    act(() => root!.render(
      <MistRoot><ToastProvider><ModuleEditorDialog spec={spec} onClose={onClose} /></ToastProvider></MistRoot>,
    ));
    await act(async () => { fireEvent.click(getByRole(host, 'button', { name: '保存' })); });
    expect(submitted).toHaveLength(1);
    expect(submitted[0].qty).toBeUndefined();

    // 2) Whitespace-only optional number is treated as blank (NOT silently coerced to 0)
    submitted.length = 0;
    const spec2: ModuleEditorSpec = { ...spec, initialValues: { title: '面料样品', qty: '   ' } };
    act(() => root!.render(
      <MistRoot><ToastProvider><ModuleEditorDialog spec={spec2} onClose={onClose} /></ToastProvider></MistRoot>,
    ));
    await act(async () => { fireEvent.click(getByRole(host, 'button', { name: '保存' })); });
    expect(submitted).toHaveLength(1);
    expect(submitted[0].qty).toBe('   '); // blank optional string is NOT turned into number 0

    // 3) In workspace pending state, clicking 取消 closes directly without unsaved guard modal blocking exit
    onClose.mockClear();
    seam.pending = { id: 'p-1', command: { type: 'test', payload: {} } };
    const spec3: ModuleEditorSpec = { ...spec, initialValues: { title: '旧标题' } };
    act(() => root!.render(
      <MistRoot><ToastProvider><ModuleEditorDialog spec={spec3} onClose={onClose} /></ToastProvider></MistRoot>,
    ));
    const titleInput = host.querySelector('input[aria-label="名称"]') as HTMLInputElement;
    act(() => { fireEvent.change(titleInput, { target: { value: '已修改标题' } }); });
    act(() => { fireEvent.click(getByRole(host, 'button', { name: '取消' })); });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(queryByRole(host, 'dialog', { name: /未保存/ })).toBeNull();
  });

  it('AB1 P1-3: PayableDialog-backed BillLinkDialog allows 稍后核对 during pending recovery without unsaved guard blocking', () => {
    const onClose = vi.fn();
    const state = seam.state!;
    const bill: any = {
      id: 'b-1', code: 'AP-1', invoiceNo: 'INV-1', currency: 'CNY',
      lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', amount: 100, awaitingSettlement: true }],
    };
    act(() => root!.render(
      <MistRoot>
        <ToastProvider>
          <PayableDialogRecovery value={{ pending: true, busy: false, failure: 'timeout', recover: vi.fn() }}>
            <BillLinkDialog
              bill={bill}
              state={state}
              busy
              inFlight={false}
              allowed
              failure=""
              onClose={onClose}
              execute={vi.fn()}
              onDone={vi.fn()}
            />
          </PayableDialogRecovery>
        </ToastProvider>
      </MistRoot>,
    ));
    const laterBtn = getByRole(host, 'button', { name: '稍后核对' });
    act(() => { fireEvent.click(laterBtn); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('AB1 P2-1: devicePreferences dispatches bambook-device-preference on cross-tab storage event', () => {
    writeDevice('theme', 'light');
    expect(readDevice('theme')).toBe('light');
    const seen: string[] = [];
    const listener = (e: Event) => seen.push(String((e as CustomEvent).detail));
    window.addEventListener('bambook-device-preference', listener);
    try {
      localStorage.setItem('bambook.device.theme', JSON.stringify('dark'));
      window.dispatchEvent(new StorageEvent('storage', { key: 'bambook.device.theme', newValue: JSON.stringify('dark') }));
      expect(seen).toContain('theme');
      expect(readDevice('theme')).toBe('dark');
    } finally {
      window.removeEventListener('bambook-device-preference', listener);
    }
  });
});
