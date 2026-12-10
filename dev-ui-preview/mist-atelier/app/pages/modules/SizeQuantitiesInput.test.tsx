// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fireEvent, getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot } from '../../../../../components/mist';
import { SizeQuantitiesInput } from './SizeQuantitiesInput';

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it('builds structured size-quantity pairs, totals, and syncs to total quantity', async () => {
  let latest = '', synced = 0;
  function Harness() {
    const [val, setVal] = React.useState('');
    return <MistRoot><SizeQuantitiesInput value={val} onChange={v => { setVal(v); latest = v; }} currentQuantity={0} onSyncTotal={t => { synced = t; }} /></MistRoot>;
  }
  await act(async () => root.render(<Harness />));
  await act(async () => getByRole(host, 'button', { name: '常用码段 S/M/L/XL' }).click());
  await act(async () => {
    fireEvent.change(getByLabelText(host, '第 1 行数量'), { target: { value: '100' } });
    fireEvent.change(getByLabelText(host, '第 2 行数量'), { target: { value: '150' } });
    fireEvent.change(getByLabelText(host, '第 3 行数量'), { target: { value: '150' } });
    fireEvent.change(getByLabelText(host, '第 4 行数量'), { target: { value: '100' } });
  });
  expect(latest).toBe('S:100\nM:150\nL:150\nXL:100');
  expect(host.textContent).toContain('共 4 个尺码 · 合计 500');
  await act(async () => getByRole(host, 'button', { name: '同步到数量' }).click());
  expect(synced).toBe(500);

  await act(async () => getByRole(host, 'button', { name: '清空' }).click());
  await act(async () => getByRole(host, 'button', { name: '+ 34–44 欧码' }).click());
  expect(host.textContent).toContain('共 6 个尺码');
});

it('prioritizes branch suggested sizes and prefills default quantity 1 on quick click', async () => {
  let latest = '';
  function Harness() {
    const [val, setVal] = React.useState('');
    return <MistRoot><SizeQuantitiesInput value={val} onChange={v => { setVal(v); latest = v; }} suggestedSizes={['S', 'M', 'L']} defaultQuantity="1" /></MistRoot>;
  }
  await act(async () => root.render(<Harness />));
  expect(queryByRole(host, 'button', { name: '+ 均码 F' })).toBeNull();
  expect(queryByRole(host, 'button', { name: '常用码段 S/M/L/XL' })).toBeNull();
  await act(async () => getByRole(host, 'button', { name: '+ M' }).click());
  expect(latest).toBe('M:1');
  await act(async () => {
    fireEvent.change(getByLabelText(host, '第 1 行数量'), { target: { value: '' } });
  });
  expect(latest).toBe('M');
  await act(async () => getByRole(host, 'button', { name: '+ M' }).click());
  expect(latest).toBe('M:1');
  await act(async () => getByRole(host, 'button', { name: '本分支全部尺码' }).click());
  expect(latest).toBe('M:1\nS:1\nL:1');
});
