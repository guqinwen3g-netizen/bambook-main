// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
const wsMock = vi.hoisted(() => ({ current: undefined as { workspace?: { id: string; revision?: number } } | undefined, session: null as { sessionKey?: string; user?: { id: string; companyId?: string } } | null }));
vi.mock('../runtime/workspace', () => ({ useOptionalMistWorkspace: () => wsMock.current }));
vi.mock('../runtime/auth', () => ({ useOptionalMistSession: () => wsMock.session }));
import { DevSampleFormsCard, dispatchFormError, dispatchQuantityError } from './DevSampleForms';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  wsMock.current = undefined;
  wsMock.session = null;
  act(() => {
    setInterfaceLanguage('zh-CN');
    root.unmount();
  });
  localStorage.removeItem('bambook.device.locale');
  host.remove();
});

it('W28: translates sample form, unit, availability, and position placeholders in en-US dispatch dialog', async () => {
  const state = createMistState({ id: () => 'id-1', now: '2026-10-19T00:00:00Z', actorName: 'owner' }, 'empty');
  const dev: any = { id: 'dev-1', code: 'DEV-01', name: 'Twill', values: { domain: 'fabric', color: 'Navy' }, versionIds: ['ver-1'] };
  const version: any = { id: 'ver-1', devId: 'dev-1', label: 'R1-A', factory: 'Mill A', returnedAt: '2026-10-18T00:00:00Z', confirmations: [], dispatches: [] };
  state.devs.push(dev);
  state.versions.push(version);
  state.fulfillment.samples.push({
    id: 'smp-1',
    code: 'SMP-001',
    name: 'Twill',
    category: '面料',
    form: '米样',
    quantity: 5,
    available: 5,
    unit: '米',
    size: '',
    color: 'Navy',
    location: '多个位置',
    positions: [
      { location: 'Rack-A', available: 3 },
      { location: '', available: 2 },
    ],
    source: { kind: 'version', devId: 'dev-1', versionId: 'ver-1' },
    fileIds: [],
    note: '',
    createdAt: '2026-10-18T00:00:00Z',
  } as any);

  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });

  await act(async () => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <DevSampleFormsCard state={state} dev={dev} version={version} run={vi.fn().mockResolvedValue({})} />
        </ToastProvider>
      </MistRoot>,
    );
  });

  const dispatchBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => !b.disabled && /Send|寄样/i.test(b.textContent || ''))!;
  expect(dispatchBtn).toBeTruthy();
  await act(async () => dispatchBtn.click());

  const dialog = getByRole(document.body, 'dialog');
  const selects = [...dialog.querySelectorAll<HTMLSelectElement>('select')];
  const optionTexts = selects.flatMap(sel => [...sel.options].map(opt => opt.textContent || ''));
  const joinedOptions = optionTexts.join(' | ');
  expect(joinedOptions).toContain('SMP-001');
  expect(joinedOptions).toContain('Available');
  expect(joinedOptions).toContain('Please Select a Location');
  expect(joinedOptions).toContain('Location Not Recorded');
  expect(joinedOptions).not.toContain('可用');
  expect(joinedOptions).not.toContain('请选择位置');
  expect(joinedOptions).not.toContain('位置未记录');
  expect(joinedOptions).not.toContain('米样');
  expect(dialog.textContent).not.toMatch(/可用|请选择位置|位置未记录|米样/);
});

it('W106: renders dispatch records table without horizontal minWidth lock and keeps all headers complete', async () => {
  const state = createMistState({ id: () => 'id-1', now: '2026-10-19T00:00:00Z', actorName: 'owner' }, 'empty');
  const dev: any = { id: 'dev-1', code: 'DEV-01', name: 'Twill', values: { domain: 'fabric', color: 'Navy' }, versionIds: ['ver-1'] };
  const version: any = {
    id: 'ver-1',
    devId: 'dev-1',
    label: 'R1-A',
    factory: 'Mill A',
    returnedAt: '2026-10-18T00:00:00Z',
    confirmations: [],
    dispatches: [{
      id: 'dsp-1',
      sampleId: 'smp-1',
      sampleCode: 'SMP-001',
      form: '米样',
      quantity: 1,
      unit: '米',
      purpose: 'confirmation',
      recipient: 'Nordic Wool Co.',
      trackingNo: 'SF1234567890',
      fee: null,
      receipt: null,
    }],
  };
  state.devs.push(dev);
  state.versions.push(version);
  await act(async () => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <DevSampleFormsCard state={state} dev={dev} version={version} run={vi.fn().mockResolvedValue({})} />
        </ToastProvider>
      </MistRoot>,
    );
  });
  const table = host.querySelector('[role="table"][aria-label="寄样记录"]')!;
  expect(table).toBeTruthy();
  expect(table.closest('.mist-table-scroll')).toBeNull();
  const headers = [...table.querySelectorAll('[role="columnheader"]')].map(el => el.textContent?.trim());
  expect(headers).toEqual(['实物', '数量', '用途', '收件方', '运单号', '寄样费', '客户签收']);
  const cellLabels = [...table.querySelectorAll('[role="cell"]')].map(el => el.getAttribute('data-label'));
  expect(cellLabels).toEqual(['实物', '数量', '用途', '收件方', '运单号', '寄样费', '客户签收']);
  expect(table.textContent).toContain('Nordic Wool Co.');
  expect(table.textContent).toContain('SF1234567890');
  expect(table.textContent).toContain('1 米');
  const actionLabels = [...table.querySelectorAll('button, a')].map(el => el.textContent?.trim());
  expect(actionLabels).toContain('补登费用');
  expect(actionLabels).toContain('登记签收');
});

it('W112: renders unit 个 as pcs in en-US DevSampleForms tables, add-form dialog, and dispatch dialog', async () => {
  const state = createMistState({ id: () => 'id-1', now: '2026-10-19T00:00:00Z', actorName: 'owner' }, 'empty');
  const dev: any = { id: 'dev-1', code: 'DEV-01', name: 'Trim', values: { domain: 'fabric', color: 'Navy' }, versionIds: ['ver-1'] };
  const version: any = {
    id: 'ver-1',
    devId: 'dev-1',
    label: 'R1-A',
    factory: 'Mill A',
    returnedAt: '2026-10-18T00:00:00Z',
    confirmations: [],
    dispatches: [{
      id: 'dsp-ge',
      sampleId: 'smp-ge',
      sampleCode: 'SMP-GE',
      form: '挂卡',
      quantity: 2,
      unit: '个',
      purpose: 'confirmation',
      recipient: 'Nordic Co.',
      trackingNo: 'SF99',
      fee: null,
      receipt: null,
    }],
  };
  state.devs.push(dev);
  state.versions.push(version);
  state.fulfillment.samples.push({
    id: 'smp-ge',
    code: 'SMP-GE',
    name: 'Trim',
    category: '面料',
    form: '挂卡',
    quantity: 5,
    available: 3,
    unit: '个',
    size: '',
    color: 'Navy',
    location: 'Rack-A',
    positions: [{ location: 'Rack-A', available: 2 }, { location: 'Rack-B', available: 1 }],
    source: { kind: 'version', devId: 'dev-1', versionId: 'ver-1' },
    fileIds: [],
    note: '',
    createdAt: '2026-10-18T00:00:00Z',
  } as any);

  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });

  await act(async () => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <DevSampleFormsCard state={state} dev={dev} version={version} run={vi.fn().mockResolvedValue({})} />
        </ToastProvider>
      </MistRoot>,
    );
  });

  expect(host.textContent).toContain('3 / 5 pcs');
  expect(host.textContent).toContain('2 pcs');
  expect(host.textContent).not.toContain('3 / 5 个');
  expect(host.textContent).not.toContain('2 个');

  // Dispatch dialog: unit 个 shows Dispatch quantity (pcs) and pcs in sample/location options
  const dispatchBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => !b.disabled && /Send|寄样/i.test(b.textContent || ''))!;
  await act(async () => dispatchBtn.click());
  let dialog = getByRole(document.body, 'dialog');
  expect(dialog.textContent).toContain('Dispatch quantity (pcs)');
  expect(dialog.textContent).not.toContain('Dispatch quantity ()');
  expect(dialog.textContent).not.toContain('Dispatch quantity (个)');
  const dispatchOptions = [...dialog.querySelectorAll('option')].map(o => o.textContent || '').join(' | ');
  expect(dispatchOptions).toContain('3 pcs');
  expect(dispatchOptions).toContain('2 pcs');
  expect(dispatchOptions).not.toContain('3 个');
  await act(async () => getByRole(dialog, 'button', { name: 'Cancel', exact: true }).click());

  // Add-form dialog: switch form to 色卡 / unit 个 and verify Quantity (pcs) instead of Quantity ()
  const addBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => !b.disabled && /Add form|追加形态/i.test(b.textContent || ''))!;
  await act(async () => addBtn.click());
  dialog = getByRole(document.body, 'dialog');
  const formSelect = [...dialog.querySelectorAll<HTMLSelectElement>('select')][0];
  await act(async () => {
    formSelect.value = '色卡';
    formSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const unitSelect = [...dialog.querySelectorAll<HTMLSelectElement>('select')][1];
  const unitOptionLabels = [...unitSelect.options].map(o => o.textContent?.trim() || '');
  expect(unitOptionLabels).toContain('pcs');
  expect(unitOptionLabels).not.toContain('');
  expect(unitOptionLabels).not.toContain('个');
  await act(async () => {
    unitSelect.value = '个';
    unitSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(dialog.textContent).toContain('Quantity (pcs)');
  expect(dialog.textContent).not.toContain('Quantity ()');
  expect(dialog.textContent).not.toContain('Quantity (个)');
});

it('W113: omits double spaces before arrow in fee dialog description when sample unit is empty', async () => {
  const state = createMistState({ id: () => 'id-empty-unit', now: '2026-10-19T00:00:00Z', actorName: 'owner' }, 'empty');
  const dev: any = { id: 'dev-1', code: 'DEV-01', name: 'Trim', values: { domain: 'fabric', color: 'Navy' }, versionIds: ['ver-1'] };
  const version: any = {
    id: 'ver-1',
    devId: 'dev-1',
    label: 'R1-A',
    factory: 'Mill A',
    returnedAt: '2026-10-18T00:00:00Z',
    confirmations: [],
    dispatches: [{
      id: 'dsp-empty',
      sampleId: 'smp-empty',
      sampleCode: 'SMP-EMPTY',
      form: '米样',
      quantity: 2,
      unit: '',
      purpose: 'confirmation',
      recipient: 'Nordic Co.',
      trackingNo: 'SF100',
      fee: null,
      receipt: null,
    }],
  };
  state.devs.push(dev);
  state.versions.push(version);
  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  await act(async () => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <DevSampleFormsCard state={state} dev={dev} version={version} run={vi.fn().mockResolvedValue({})} />
        </ToastProvider>
      </MistRoot>,
    );
  });
  const feeBtn = [...host.querySelectorAll<HTMLButtonElement>('button, a')].find(b => /Supplementary registration fee|Add fee|补登费用/i.test(b.textContent || ''))!;
  expect(feeBtn).toBeTruthy();
  await act(async () => feeBtn.click());
  const dialog = getByRole(document.body, 'dialog');
  expect(dialog.textContent).toContain('2 → Nordic Co.');
  expect(dialog.textContent).not.toContain('2  →');
  expect(dialog.textContent).not.toMatch(/[\u4e00-\u9fff]/);
});

it('W115: translates dispatchFormError with uiUnit for 个 and renders Customer receipt header in en-US', async () => {
  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  expect(dispatchFormError({ unit: '个', available: 5 }, { quantity: '1.5', recipient: 'Buyer', feeAmount: '', feeCurrency: 'CNY' }))
    .toBe('Items counted in pcs must be dispatched in whole numbers');
  expect(dispatchFormError({ unit: '个', available: 5 }, { quantity: '8', recipient: 'Buyer', feeAmount: '', feeCurrency: 'CNY' }))
    .toBe('Dispatch quantity exceeds available balance 5 pcs');
  expect(dispatchFormError(undefined, { quantity: '1', recipient: 'Buyer', feeAmount: '', feeCurrency: 'CNY' }))
    .toBe('Select the exact physical item for this version');

  const state = createMistState({ id: () => 'id-1', now: '2026-10-19T00:00:00Z', actorName: 'owner' }, 'empty');
  const dev: any = { id: 'dev-1', code: 'DEV-01', name: 'Twill', values: { domain: 'fabric' }, versionIds: ['ver-1'] };
  const version: any = {
    id: 'ver-1', devId: 'dev-1', label: 'R1-A', factory: 'Mill A', returnedAt: '2026-10-18T00:00:00Z',
    confirmations: [],
    dispatches: [{ id: 'dsp-1', sampleId: 'smp-1', sampleCode: 'SMP-001', form: '米样', quantity: 1, unit: '米', purpose: 'confirmation', recipient: 'Nordic Co.', trackingNo: 'SF100', fee: null, receipt: null }],
  };
  state.devs.push(dev);
  state.versions.push(version);
  await act(async () => {
    root.render(<MistRoot><ToastProvider><DevSampleFormsCard state={state} dev={dev} version={version} run={vi.fn().mockResolvedValue({})} /></ToastProvider></MistRoot>);
  });
  expect(host.textContent).toContain('Customer receipt');
  expect(host.textContent).not.toContain('客户签收');
});

it('W115-Fix: renders inline quantity errors in en-US for decimal input, multi-location overage, and empty-unit integer guard', async () => {
  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  // Empty unit must not produce double spaces
  expect(dispatchQuantityError({ unit: '', available: 5 }, '1.5')).toBe('This item must be dispatched in whole numbers');
  expect(dispatchQuantityError({ unit: '', available: 5 }, '1.5')).not.toContain('  ');

  const state = createMistState({ id: () => 'id-1', now: '2026-10-19T00:00:00Z', actorName: 'owner' }, 'empty');
  const dev: any = { id: 'dev-1', code: 'DEV-01', name: 'Tag', values: { domain: 'fabric', color: 'Black' }, versionIds: ['ver-1'] };
  const version: any = { id: 'ver-1', devId: 'dev-1', label: 'R1-A', factory: 'Mill A', returnedAt: '2026-10-18T00:00:00Z', confirmations: [], dispatches: [] };
  state.devs.push(dev);
  state.versions.push(version);
  state.fulfillment.samples.push({
    id: 'smp-pcs', code: 'SMP-PCS', name: 'Tag', category: '面料', form: '挂卡',
    quantity: 5, available: 5, unit: '个', size: '', color: 'Black',
    location: '多个位置', positions: [{ location: 'Rack-A', available: 3 }, { location: 'Rack-B', available: 2 }],
    source: { kind: 'version', devId: 'dev-1', versionId: 'ver-1' }, fileIds: [], note: '', createdAt: '2026-10-18T00:00:00Z',
  } as any);

  await act(async () => {
    root.render(<MistRoot><ToastProvider><DevSampleFormsCard state={state} dev={dev} version={version} run={vi.fn().mockResolvedValue({})} /></ToastProvider></MistRoot>);
  });
  const dispatchBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => !b.disabled && /Send sample|Send|寄样/i.test(b.textContent || ''))!;
  await act(async () => dispatchBtn.click());

  const dialog = getByRole(document.body, 'dialog');
  const confirmBtn = getByRole(dialog, 'button', { name: 'Confirm Sent' }) as HTMLButtonElement;
  const qtyInput = dialog.querySelector<HTMLInputElement>('input[type="number"]')!;
  const selects = [...dialog.querySelectorAll<HTMLSelectElement>('select')];
  const locSelect = selects.find(s => [...s.options].some(o => o.value === 'Rack-A'))!;

  // 1) Decimal input on 个
  await act(async () => {
    fireEvent.change(locSelect, { target: { value: 'Rack-A' } });
    fireEvent.change(qtyInput, { target: { value: '1.5' } });
  });
  expect(dialog.textContent).toContain('Items counted in pcs must be dispatched in whole numbers');
  expect(confirmBtn.disabled).toBe(true);

  // 2) Multi-location overage (> Rack-A 3, <= total 5)
  await act(async () => {
    fireEvent.change(qtyInput, { target: { value: '4' } });
  });
  expect(dialog.textContent).toContain('Insufficient stock at selected location: 3 pcs');
  expect(confirmBtn.disabled).toBe(true);
});

it('W146: locks open-moment expectedRevision across background advances, retries, 0 boundary, monotonic consumption, and version/workspace switch', async () => {
  const state = createMistState({ id: () => 'id-1', now: '2026-10-19T00:00:00Z', actorName: 'owner' }, 'empty');
  const dev: any = { id: 'dev-1', code: 'DEV-01', name: 'Twill', values: { domain: 'fabric', color: 'Navy' }, versionIds: ['ver-1', 'ver-2'] };
  const dispatchRow: any = { id: 'disp-1', form: '米样', sampleCode: 'SMP-001', quantity: 1, unit: '米', recipient: 'Client', trackingNo: '', fee: null, receipt: null };
  const version: any = { id: 'ver-1', devId: 'dev-1', label: 'R1-A', factory: 'Mill A', returnedAt: '2026-10-18T00:00:00Z', confirmations: [], dispatches: [dispatchRow] };
  const version2: any = { ...version, id: 'ver-2', label: 'R2-A', dispatches: [] };
  state.devs.push(dev);
  state.versions.push(version, version2);
  const run = vi.fn().mockResolvedValue({});
  const renderCard = (ver = version) => act(async () => {
    root.render(<MistRoot><ToastProvider><DevSampleFormsCard state={state} dev={dev} version={ver} run={run} /></ToastProvider></MistRoot>);
  });

  // 1) Legacy mock (no workspace provider) keeps single-arg call
  await renderCard();
  await act(async () => getByRole(host, 'button', { name: '补登费用' }).click());
  const fillFee = async (amount: string) => {
    const dlg = getByRole(document.body, 'dialog');
    const amtInput = [...dlg.querySelectorAll<HTMLInputElement>('input')][0];
    await act(async () => fireEvent.change(amtInput, { target: { value: amount } }));
  };
  await fillFee('25.50');
  await act(async () => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '保存费用' }).click());
  expect(run.mock.calls.at(-1)).toHaveLength(1);

  // 2) revision === 0 boundary sends { expectedRevision: 0 }; consumed 0 is not reused
  wsMock.session = { sessionKey: 's1', user: { id: 'u1', companyId: 'c1' } };
  wsMock.current = { workspace: { id: 'ws-1', revision: 0 } };
  await renderCard();
  await act(async () => getByRole(host, 'button', { name: '补登费用' }).click());
  await fillFee('10');
  await act(async () => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '保存费用' }).click());
  expect(run.mock.calls.at(-1)).toEqual([
    expect.objectContaining({ type: 'development.sample.dispatchFee' }),
    { expectedRevision: 0 },
  ]);
  await act(async () => getByRole(host, 'button', { name: '补登费用' }).click());
  await fillFee('11');
  await act(async () => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '保存费用' }).click());
  expect(run.mock.calls.at(-1)).toHaveLength(1);

  // 3) Open at rev 5, background advances to 6 -> failed attempt & retry still send 5
  wsMock.current = { workspace: { id: 'ws-1', revision: 5 } };
  await renderCard();
  await act(async () => getByRole(host, 'button', { name: '登记签收' }).click());
  const dateInput = getByRole(document.body, 'dialog').querySelector<HTMLInputElement>('input[type="date"]')!;
  await act(async () => fireEvent.change(dateInput, { target: { value: '2026-10-20' } }));
  wsMock.current = { workspace: { id: 'ws-1', revision: 6 } };
  await renderCard();
  run.mockRejectedValueOnce(new Error('boom'));
  await act(async () => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '保存' }).click());
  expect(run.mock.calls.at(-1)).toEqual([
    expect.objectContaining({ type: 'development.sample.dispatchReceived' }),
    { expectedRevision: 5 },
  ]);
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  run.mockResolvedValueOnce({ revision: 6 });
  await act(async () => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '保存' }).click());
  expect(run.mock.calls.at(-1)).toEqual([
    expect.objectContaining({ type: 'development.sample.dispatchReceived' }),
    { expectedRevision: 5 },
  ]);

  // 4) Rollback to 4 still retains monotonic receipt revision 6
  wsMock.current = { workspace: { id: 'ws-1', revision: 4 } };
  await renderCard();
  await act(async () => getByRole(host, 'button', { name: '补登费用' }).click());
  await fillFee('20');
  run.mockResolvedValueOnce({ revision: 7 });
  await act(async () => getByRole(getByRole(document.body, 'dialog'), 'button', { name: '保存费用' }).click());
  expect(run.mock.calls.at(-1)).toEqual([
    expect.objectContaining({ type: 'development.sample.dispatchFee' }),
    { expectedRevision: 6 },
  ]);

  // 5) Switching version closes dialog
  await renderCard(version);
  await act(async () => getByRole(host, 'button', { name: '登记签收' }).click());
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  await renderCard(version2);
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
});

it('W150: guards all 4 dialogs only when dirty, retains draft on cancel-leave/failure, and re-arms guard after submit', async () => {
  const state = createMistState({ id: () => 'id-w150', now: '2026-10-19T00:00:00Z', actorName: 'owner' }, 'empty');
  const dev: any = { id: 'dev-1', code: 'DEV-01', name: 'Twill', values: { domain: 'fabric', color: 'Navy' }, versionIds: ['ver-1'] };
  const dispatchRow: any = { id: 'disp-1', form: '米样', sampleCode: 'SMP-001', quantity: 1, unit: '米', recipient: 'Client', trackingNo: '', fee: null, receipt: null };
  const version: any = { id: 'ver-1', devId: 'dev-1', label: 'R1-A', factory: 'Mill A', returnedAt: '2026-10-18T00:00:00Z', qc: { result: 'pass', reviewer: 'QC', reviewedAt: '2026-10-18T00:00:00Z', report: 'QC-1', opinion: '', measurements: [] }, confirmations: [], dispatches: [dispatchRow] };
  state.devs.push(dev);
  state.versions.push(version);
  state.fulfillment.samples.push({
    id: 'smp-1', code: 'SMP-001', name: 'Twill', category: '面料', form: '米样',
    quantity: 5, available: 5, unit: '米', size: '', color: 'Navy', location: 'Rack-A',
    source: { kind: 'version', devId: 'dev-1', versionId: 'ver-1' }, fileIds: [], note: '', createdAt: '2026-10-18T00:00:00Z',
  } as any);
  const run = vi.fn().mockResolvedValue({});
  await act(async () => {
    root.render(<MistRoot><ToastProvider><DevSampleFormsCard state={state} dev={dev} version={version} run={run} /></ToastProvider></MistRoot>);
  });

  const cases = [
    {
      open: '追加形态',
      title: '为 R1-A 追加实物形态',
      dirty: () => {
        const dlg = getByRole(document.body, 'dialog', { name: '为 R1-A 追加实物形态' });
        const input = dlg.querySelector<HTMLInputElement>('input[type="number"]')!;
        fireEvent.change(input, { target: { value: '2' } });
        return () => input.value === '2';
      },
      submit: '保存形态',
    },
    {
      open: '寄样',
      title: '从 R1-A 寄样',
      dirty: () => {
        const dlg = getByRole(document.body, 'dialog', { name: '从 R1-A 寄样' });
        const input = dlg.querySelector<HTMLInputElement>('input[type="number"]')!;
        const recipient = [...dlg.querySelectorAll<HTMLInputElement>('input')].find(i => i.placeholder.includes('客户'))!;
        fireEvent.change(input, { target: { value: '1' } });
        fireEvent.change(recipient, { target: { value: 'Buyer A' } });
        return () => input.value === '1';
      },
      submit: '确认寄出',
    },
    {
      open: '登记签收',
      title: '登记客户签收',
      dirty: () => {
        const dlg = getByRole(document.body, 'dialog', { name: '登记客户签收' });
        const input = dlg.querySelector<HTMLInputElement>('input[type="date"]')!;
        fireEvent.change(input, { target: { value: '2026-10-21' } });
        return () => input.value === '2026-10-21';
      },
      submit: '保存',
    },
    {
      open: '补登费用',
      title: '补登寄样费',
      dirty: () => {
        const dlg = getByRole(document.body, 'dialog', { name: '补登寄样费' });
        const input = [...dlg.querySelectorAll<HTMLInputElement>('input')][0];
        fireEvent.change(input, { target: { value: '35.5' } });
        return () => input.value === '35.5';
      },
      submit: '保存费用',
    },
  ];

  for (const item of cases) {
    // Clean close skips guard
    await act(async () => getByRole(host, 'button', { name: item.open }).click());
    await act(async () => getByRole(getByRole(document.body, 'dialog', { name: item.title }), 'button', { name: '取消' }).click());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // Dirty close intercepts, continue preserves, discard closes
    await act(async () => getByRole(host, 'button', { name: item.open }).click());
    let check!: () => boolean;
    await act(async () => { check = item.dirty(); });
    await act(async () => getByRole(getByRole(document.body, 'dialog', { name: item.title }), 'button', { name: '取消' }).click());
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());
    expect(check()).toBe(true);

    // Failed submit keeps guard active
    run.mockRejectedValueOnce(new Error('保存失败'));
    await act(async () => getByRole(getByRole(document.body, 'dialog', { name: item.title }), 'button', { name: item.submit }).click());
    await act(async () => getByRole(getByRole(document.body, 'dialog', { name: item.title }), 'button', { name: '取消' }).click());
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());

    // Successful submit closes cleanly
    run.mockResolvedValueOnce({});
    await act(async () => getByRole(getByRole(document.body, 'dialog', { name: item.title }), 'button', { name: item.submit }).click());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // Reopen and edit still triggers guard
    await act(async () => getByRole(host, 'button', { name: item.open }).click());
    await act(async () => { item.dirty(); });
    await act(async () => fireEvent.keyDown(document.body, { key: 'Escape' }));
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '放弃更改离开' }).click());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  }
});
