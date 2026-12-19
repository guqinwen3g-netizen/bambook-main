// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { DevSampleFormsCard } from './DevSampleForms';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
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
