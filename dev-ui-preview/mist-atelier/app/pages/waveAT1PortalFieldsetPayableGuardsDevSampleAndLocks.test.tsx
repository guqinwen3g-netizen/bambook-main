// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  workspace: {
    state: {
      files: [],
      market: { suppliers: [], products: [] },
      fulfillment: { samples: [], sampleMovements: [], purchases: [] },
    } as any,
    workspace: { id: 'ws-at1', revision: 5 },
    saving: false,
    loading: false,
    pending: null as any,
    pendingCreate: null as any,
    run: vi.fn(),
    refresh: vi.fn(),
  },
  session: {
    sessionKey: 'sess-at1',
    user: { id: 'u-at1', displayName: 'AT1 Tester' },
    hasPermission: vi.fn((perm: string) => perm === 'products:write'),
    canAccessView: vi.fn(() => true),
  },
  go: vi.fn(),
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => mocks.workspace,
  useOptionalMistWorkspace: () => mocks.workspace,
}));
vi.mock('../runtime/auth', () => ({
  useMistSession: () => mocks.session,
  useOptionalMistSession: () => mocks.session,
}));
vi.mock('../nav', () => ({
  useNav: () => ({ route: { view: 'development' }, go: mocks.go }),
  useOptionalNav: () => ({ route: { view: 'development' }, go: mocks.go }),
}));

import { MistRoot, ToastProvider } from '../../../../components/mist';
import { DateInput } from '../../../../components/mist/DateInput';
import { AutocompleteInput } from '../../../../components/mist/AutocompleteInput';
import { PayableDialog, PayableDialogRecovery } from './PayableDialog';
import { LineCloseDialog } from './OrderLineClose';
import { FabricCandidates } from './FabricCandidates';
import { FabricInspectionCard } from './modules/QcSampling';
import { DevSampleFormsCard } from './DevSampleForms';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Wave AT1 portal fieldset locks, payable recovery, dev sample permission, line close & i18n guards', () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    setInterfaceLanguage('zh-CN');
    mocks.workspace.saving = false;
    mocks.workspace.pending = null;
    mocks.workspace.pendingCreate = null;
    mocks.session.hasPermission = vi.fn((perm: string) => perm === 'products:write');
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    setInterfaceLanguage('zh-CN');
    act(() => root.unmount());
    host.remove();
  });

  it('AT1-01: DateInput and AutocompleteInput portals auto-close and refuse writes under ancestor <fieldset disabled>', async () => {
    const onDateChange = vi.fn();
    const onAutoChange = vi.fn();

    function Harness({ locked }: { locked: boolean }) {
      return (
        <MistRoot>
          <datalist id="at1-ports">
            <option value="SHANGHAI">Shanghai</option>
            <option value="NINGBO">Ningbo</option>
          </datalist>
          <fieldset disabled={locked}>
            <DateInput aria-label="交期日期" value="2026-10-10" onChange={e => onDateChange(e.target.value)} />
            <AutocompleteInput aria-label="港口" list="at1-ports" value="" onChange={e => onAutoChange(e.target.value)} />
          </fieldset>
        </MistRoot>
      );
    }

    await act(async () => { root.render(<Harness locked={false} />); });
    const dateTrigger = host.querySelector('.mist-date-trigger') as HTMLButtonElement;
    const autoInput = host.querySelector('input[aria-label="港口"]') as HTMLInputElement;

    // Open both portals while unlocked
    await act(async () => { fireEvent.click(dateTrigger); });
    expect(document.querySelector('[data-mist-date-picker]')).toBeTruthy();

    await act(async () => { autoInput.focus(); fireEvent.focusIn(autoInput); });
    expect(document.querySelector('.mist-autocomplete-menu')).toBeTruthy();

    // Lock ancestor <fieldset> -> both open portals must close via MutationObserver and refuse re-opening
    await act(async () => { root.render(<Harness locked={true} />); });
    await act(async () => { await Promise.resolve(); });
    expect(document.querySelector('[data-mist-date-picker]')).toBeNull();
    expect(document.querySelector('.mist-autocomplete-menu')).toBeNull();

    await act(async () => { fireEvent.click(dateTrigger); autoInput.focus(); fireEvent.focusIn(autoInput); });
    expect(document.querySelector('[data-mist-date-picker]')).toBeNull();
    expect(document.querySelector('.mist-autocomplete-menu')).toBeNull();
  });

  it('AT1-02: PayableDialog locks fieldset on global locked flag without showing a dead payable recovery button', async () => {
    const recover = vi.fn();
    await act(async () => {
      root.render(
        <MistRoot>
          <PayableDialogRecovery value={{ pending: false, busy: false, locked: true, failure: '', recover }}>
            <PayableDialog open title="测试应付弹窗" onClose={vi.fn()}>
              <input aria-label="金额" defaultValue="100" />
            </PayableDialog>
          </PayableDialogRecovery>
        </MistRoot>,
      );
    });
    const fs = document.querySelector('fieldset.mist-form-lock') as HTMLFieldSetElement;
    expect(fs).toBeTruthy();
    expect(fs.disabled).toBe(true);
    expect(document.body.textContent).not.toContain('核对原操作结果');
  });

  it('AT1-04: DevSampleFormsCard checks products:write (not nonexistent development:write) when canWrite prop is omitted', async () => {
    const dev = {
      id: 'dev-1',
      code: 'DEV-01',
      name: '羊毛斜纹',
      values: { domain: 'fabric' },
    } as any;
    const version = {
      id: 'ver-1',
      devId: 'dev-1',
      label: 'V1',
      dispatches: [],
      sampleForms: [],
    } as any;
    await act(async () => {
      root.render(
        <MistRoot><ToastProvider>
          <DevSampleFormsCard state={mocks.workspace.state} dev={dev} version={version} run={vi.fn()} />
        </ToastProvider></MistRoot>,
      );
    });
    expect(mocks.session.hasPermission).toHaveBeenCalledWith('products:write');
    expect(mocks.session.hasPermission).not.toHaveBeenCalledWith('development:write');
  });

  it('AT1-10: LineCloseDialog locks textarea and submit button under workspace pendingCreate or !canSubmit', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    mocks.workspace.pendingCreate = { id: 'pc-1' };
    const line = { id: 'line-1', style: 'ST-1', name: '大衣', qty: 100, unit: '件' } as any;
    const status = { departed: 98, min: 95, max: 105, text: '±5%', remaining: 2, planned: 98, verdict: 'within', open: [], closure: undefined } as any;

    await act(async () => {
      root.render(
        <MistRoot>
          <LineCloseDialog open line={line} status={status} canSubmit onClose={vi.fn()} onSubmit={onSubmit} />
        </MistRoot>,
      );
    });
    const fs = document.querySelector('fieldset.mist-form-lock') as HTMLFieldSetElement;
    const textarea = document.querySelector('textarea[aria-label="结案原因"]') as HTMLTextAreaElement;
    expect(fs.disabled).toBe(true);
    expect(textarea.disabled).toBe(true);

    // Clear pendingCreate but revoke canSubmit -> textarea remains disabled
    mocks.workspace.pendingCreate = null;
    await act(async () => {
      root.render(
        <MistRoot>
          <LineCloseDialog open line={line} status={status} canSubmit={false} onClose={vi.fn()} onSubmit={onSubmit} />
        </MistRoot>,
      );
    });
    expect((document.querySelector('textarea[aria-label="结案原因"]') as HTMLTextAreaElement).disabled).toBe(true);
  });

  it('AT1-15: FabricCandidates localizes masked supplier in chosenPicker and FabricInspectionCard localizes rejection reasons in en-US', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');

    await act(async () => {
      root.render(
        <MistRoot>
          <FabricCandidates
            state={mocks.workspace.state}
            saved={[{ id: 'c1', supplierId: '', supplier: '已隐藏', supplierMasked: true, article: 'ART-01', price: 0, currency: 'CNY', priceMasked: true } as any]}
            rows={[]}
            chosen="c1"
            onChange={vi.fn()}
            onChoose={vi.fn()}
            go={vi.fn()}
          />
          <FabricInspectionCard
            value={{
              widthUnit: 'inch',
              lengthUnit: 'yd',
              widthInches: '60',
              limit: '20',
              rolls: [{ roll: 'R1', dyeLot: '', yards: '100', points: '80' }],
              shade: '',
              shrinkageWarp: '',
              shrinkageWeft: '',
              colourfastness: '',
            }}
            onChange={vi.fn()}
          />
        </MistRoot>,
      );
    });

    const optionText = host.querySelector('select option')?.textContent || '';
    expect(optionText).not.toContain('已隐藏');
    expect(optionText).toContain('ART-01');
    const banners = Array.from(host.querySelectorAll('[role="status"], .mist-banner')).map(el => el.textContent || '').join(' ');
    expect(banners).not.toContain('；');
  });
});
