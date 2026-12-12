// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { PackingRangeDialog, type PackingRow } from './PackingRangeDialog';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function setValue(el: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

it('W13: marks weights required, previews prefix mismatch errors, creates full+tail cartons, and keeps assortment cells blank/clearing quantity', async () => {
  const onApply = vi.fn<(rows: PackingRow[], replace: boolean) => void>();
  act(() => root.render(
    <MistRoot>
      <ToastProvider>
        <PackingRangeDialog
          fabric={false}
          sources={[{
            value: 'line-1',
            label: 'CT-101 羊毛大衣',
            lineId: 'line-1',
            plannedQuantity: 1000,
            garmentSpec: {
              sizes: ['S', 'M'],
              rows: [{ color: '炭黑', quantities: { S: 500, M: 500 } }],
            } as any,
          }]}
          lots={[]}
          unit={() => '件'}
          onClose={vi.fn()}
          onApply={onApply}
        />
      </ToastProvider>
    </MistRoot>,
  ));

  const dlg = getByRole(document.body, 'dialog', { name: '按箱号段装箱' });

  // 1. 每箱净重 kg / 每箱毛重 kg 补齐 required 星标
  const netField = getByLabelText(dlg, '每箱净重').closest('.mist-field')!;
  const grossField = getByLabelText(dlg, '每箱毛重').closest('.mist-field')!;
  expect(netField.querySelector('.mist-field-label em')?.textContent).toBe('*');
  expect(grossField.querySelector('.mist-field-label em')?.textContent).toBe('*');

  // 2. 起止箱号前缀不一致（A1 -> B10）底部明确报错，绝不误显 10 箱
  const fromInput = getByLabelText(dlg, '开始箱号') as HTMLInputElement;
  const toInput = getByLabelText(dlg, '结束箱号') as HTMLInputElement;
  const qtyInput = getByLabelText(dlg, '每箱数量') as HTMLInputElement;
  setValue(fromInput, 'A1');
  setValue(toInput, 'B10');
  setValue(qtyInput, '24');
  expect(dlg.textContent).toContain('起止箱号须为同一前缀的数字');
  expect(dlg.textContent).not.toContain('10 箱');

  // 3. 分色分码格子默认空字符串（非 0），输入 12 同步每箱数量，清空全部格子同步清零 range.quantity
  await act(async () => getByLabelText(dlg, '为生成的每一箱自动填入相同配比').click());
  const cellS = getByLabelText(dlg, '每箱 炭黑 · S') as HTMLInputElement;
  const cellM = getByLabelText(dlg, '每箱 炭黑 · M') as HTMLInputElement;
  expect(cellS.value).toBe('');
  expect(cellM.value).toBe('');
  setValue(cellS, '12');
  expect(qtyInput.value).toBe('12');
  setValue(cellS, '');
  expect(qtyInput.value).toBe('');

  // 关闭分色分码，测试 1000 / 24 = 41 箱余 16 + 勾选「同时生成尾箱（+1 箱装余数 16）」一次生成 42 箱（合计 1000 件）
  await act(async () => getByLabelText(dlg, '为生成的每一箱自动填入相同配比').click());
  setValue(fromInput, 'C001');
  setValue(qtyInput, '24');
  setValue(getByLabelText(dlg, '每箱净重') as HTMLInputElement, '12');
  setValue(getByLabelText(dlg, '每箱毛重') as HTMLInputElement, '13.5');
  const getTailCheck = () => getByLabelText(dlg, /同时生成尾箱/) as HTMLInputElement;
  await act(async () => getTailCheck().click());
  expect(getTailCheck().checked).toBe(true);
  expect(toInput.value).toBe('C041');
  expect(dlg.textContent).toContain('41 箱 + 1 尾箱 · 合计 1000 件');

  // 修改开始箱号、结束箱号或每箱数量导致 range.to !== suggested.to 时，尾箱复选框立即失活而非误显示打勾；再点即可同步新箱号
  setValue(fromInput, 'C011');
  expect(getTailCheck().checked).toBe(false);
  await act(async () => getTailCheck().click());
  expect(getTailCheck().checked).toBe(true);
  expect(toInput.value).toBe('C051');

  setValue(toInput, 'C050');
  expect(getTailCheck().checked).toBe(false);
  setValue(qtyInput, '30'); // 1000 / 30 = 33 箱余 10
  expect(getTailCheck().checked).toBe(false);
  await act(async () => getTailCheck().click());
  expect(getTailCheck().checked).toBe(true);
  expect(toInput.value).toBe('C043');
  expect(dlg.textContent).toContain('33 箱 + 1 尾箱 · 合计 1000 件');

  // 恢复 C001 / 24 并重新勾选尾箱提交
  setValue(fromInput, 'C001');
  setValue(qtyInput, '24');
  expect(getTailCheck().checked).toBe(false);
  await act(async () => getTailCheck().click());
  expect(toInput.value).toBe('C041');

  await act(async () => getByRole(dlg, 'button', { name: '生成装箱行' }).click());
  expect(onApply).toHaveBeenCalledTimes(1);
  const rows = onApply.mock.calls[0][0];
  expect(rows).toHaveLength(42);
  expect(rows.reduce((sum, r) => sum + r.quantity, 0)).toBe(1000);
  expect(rows[40]).toMatchObject({ carton: 'C041', quantity: 24, netWeight: 12, grossWeight: 13.5 });
  expect(rows[41]).toMatchObject({ carton: 'C042', quantity: 16, netWeight: 8, grossWeight: 9.5, note: '尾箱' });
});

it('W13: reports max-2000-carton error in footer when 2000 full cartons plus 1 tail carton exceed limit', async () => {
  act(() => root.render(
    <MistRoot>
      <ToastProvider>
        <PackingRangeDialog
          fabric={false}
          sources={[{ value: 'line-big', label: '大单条目', lineId: 'line-big', plannedQuantity: 20001 }]}
          lots={[]}
          unit={() => '件'}
          onClose={vi.fn()}
          onApply={vi.fn()}
        />
      </ToastProvider>
    </MistRoot>,
  ));
  const dlg = getByRole(document.body, 'dialog', { name: '按箱号段装箱' });
  setValue(getByLabelText(dlg, '每箱数量') as HTMLInputElement, '10'); // 2000 满箱余 1
  await act(async () => getByLabelText(dlg, /同时生成尾箱/).click());
  expect(dlg.textContent).toContain('一次最多 2000 箱');
});

it('W28: renders auto-calculated carton preset without mixed Chinese remainder in en-US', async () => {
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    act(() => root.render(
      <MistRoot>
        <ToastProvider>
          <PackingRangeDialog
            fabric={false}
            sources={[{ value: 'line-en', label: 'Style-EN', lineId: 'line-en', plannedQuantity: 1000 }]}
            lots={[]}
            unit={() => '件'}
            onClose={vi.fn()}
            onApply={vi.fn()}
          />
        </ToastProvider>
      </MistRoot>,
    ));
    const dlg = getByRole(document.body, 'dialog');
    const qtyInput = dlg.querySelector<HTMLInputElement>('input[type="number"]')!;
    setValue(qtyInput, '24'); // 41 cartons, remainder 16
    const chipWithRem = dlg.querySelector<HTMLButtonElement>('.mist-preset-chip')!;
    expect(chipWithRem.textContent).toContain('Auto-calculated to 41');
    expect(chipWithRem.textContent).not.toContain('，余');
    expect(chipWithRem.textContent).not.toMatch(/[\u4e00-\u9fff]/);

    setValue(qtyInput, '25'); // 40 cartons, remainder 0
    const chipExact = dlg.querySelector<HTMLButtonElement>('.mist-preset-chip')!;
    expect(chipExact.textContent).toContain('Auto-calculated to 40');
    expect(chipExact.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});
