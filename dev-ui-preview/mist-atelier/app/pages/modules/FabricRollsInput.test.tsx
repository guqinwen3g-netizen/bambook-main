// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fireEvent, getByLabelText, getByRole } from '@testing-library/dom';
import { MistRoot } from '../../../../../components/mist';
import { FabricRollsInput } from './FabricRollsInput';
import { parseRolls } from './fulfillmentKit';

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

function Harness({ initial = '', onUpdate }: { initial?: string; onUpdate: (v: string) => void }) {
  const [val, setVal] = React.useState(initial);
  return <MistRoot><FabricRollsInput value={val} onChange={v => { setVal(v); onUpdate(v); }} /></MistRoot>;
}

it('supports structured row adding, batch generation, and live totals', async () => {
  let latest = '';
  await act(async () => root.render(<Harness onUpdate={v => { latest = v; }} />));
  await act(async () => getByRole(host, 'button', { name: '批量生成' }).click());
  await act(async () => {
    fireEvent.change(getByLabelText(host, '生成卷数'), { target: { value: '3' } });
    fireEvent.change(getByLabelText(host, '每卷数量'), { target: { value: '100' } });
    fireEvent.change(getByLabelText(host, '每卷重量'), { target: { value: '45' } });
  });
  await act(async () => getByRole(host, 'button', { name: '生成' }).click());
  expect(latest).toBe('R01 100 45\nR02 100 45\nR03 100 45');
  expect(host.textContent).toContain('共 3 卷');
  expect(host.textContent).toContain('300');
  expect(host.textContent).toContain('135 kg');
});

it('imports pasted spreadsheet lines and tolerates unit suffixes in parseRolls', async () => {
  let latest = '';
  await act(async () => root.render(<Harness onUpdate={v => { latest = v; }} />));
  await act(async () => getByRole(host, 'button', { name: '从表格粘贴' }).click());
  await act(async () => {
    fireEvent.change(getByLabelText(host, '粘贴码单文本'), { target: { value: 'R01\t200m\t90kg\nR02, 195米, 88公斤' } });
  });
  await act(async () => getByRole(host, 'button', { name: '解析并导入' }).click());
  expect(latest).toBe('R01 200 90\nR02 195 88');
  expect(parseRolls('R01 200m 90kg\nR02 195米 88公斤')).toEqual([
    { roll: 'R01', quantity: 200, weightKg: 90 },
    { roll: 'R02', quantity: 195, weightKg: 88 },
  ]);
});

it('supports packing 5-column mode and sync-to-quantity callback', async () => {
  let latest = '', synced = 0;
  function PackingHarness() {
    const [val, setVal] = React.useState('');
    return <MistRoot><FabricRollsInput variant="packing" value={val} onChange={v => { setVal(v); latest = v; }} currentQuantity={500} onSyncTotal={t => { synced = t; }} /></MistRoot>;
  }
  await act(async () => root.render(<PackingHarness />));
  await act(async () => getByRole(host, 'button', { name: '批量生成' }).click());
  await act(async () => {
    fireEvent.change(getByLabelText(host, '生成卷数'), { target: { value: '2' } });
    fireEvent.change(getByLabelText(host, '每卷数量'), { target: { value: '195' } });
    fireEvent.change(getByLabelText(host, '每卷净重'), { target: { value: '88' } });
    fireEvent.change(getByLabelText(host, '每卷毛重'), { target: { value: '90' } });
    fireEvent.change(getByLabelText(host, '每卷体积'), { target: { value: '0.18' } });
  });
  await act(async () => getByRole(host, 'button', { name: '生成' }).click());
  expect(latest).toBe('R01 195 88 90 0.18\nR02 195 88 90 0.18');
  await act(async () => getByRole(host, 'button', { name: '同步到数量' }).click());
  expect(synced).toBe(390);
});

it('W6-C: renders horizontal scroll wrapper with safe minWidth and responsive batch grid for narrow screens', async () => {
  await act(async () => root.render(<Harness initial="R01 100 45" onUpdate={() => {}} />));
  const stockScroll = host.querySelector<HTMLElement>('[data-rolls-scroll]');
  expect(stockScroll).not.toBeNull();
  expect(stockScroll!.style.overflowX).toBe('auto');
  expect((stockScroll!.firstElementChild as HTMLElement).style.minWidth).toBe('300px');

  await act(async () => getByRole(host, 'button', { name: '批量生成' }).click());
  const batchGrid = host.querySelector<HTMLElement>('[data-rolls-batch]');
  expect(batchGrid).not.toBeNull();
  expect(batchGrid!.style.display).toBe('grid');
  expect(batchGrid!.style.gridTemplateColumns).toBe('repeat(auto-fill, minmax(92px, 1fr))');

  function PackingView() {
    const [val, setVal] = React.useState('R01 195 88 90 0.18');
    return <MistRoot><FabricRollsInput variant="packing" value={val} onChange={setVal} /></MistRoot>;
  }
  await act(async () => root.render(<PackingView />));
  const packingScroll = host.querySelector<HTMLElement>('[data-rolls-scroll]');
  expect(packingScroll).not.toBeNull();
  expect(packingScroll!.style.overflowX).toBe('auto');
  expect((packingScroll!.firstElementChild as HTMLElement).style.minWidth).toBe('420px');
});
