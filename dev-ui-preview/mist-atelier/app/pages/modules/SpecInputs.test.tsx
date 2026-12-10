// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, getByLabelText, getByRole } from '@testing-library/dom';
import { MistRoot } from '../../../../../components/mist';
import { writeDevice } from '../../../../../services/devicePreferences';
import { CompositionInput, PresetTextInput, SizeRangeInput, parseComposition, serializeComposition } from './SpecInputs';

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

describe('composition parser and serializer', () => {
  it('parses display, colon, slash, and pending formats cleanly', () => {
    expect(parseComposition('80% 羊毛 20% 羊绒')).toEqual({
      rows: [{ fiber: '羊毛', percent: '80' }, { fiber: '羊绒', percent: '20' }],
      pending: false,
      unparsed: false,
    });
    expect(parseComposition('羊毛:60\n涤纶:40')).toEqual({
      rows: [{ fiber: '羊毛', percent: '60' }, { fiber: '涤纶', percent: '40' }],
      pending: false,
      unparsed: false,
    });
    expect(parseComposition('羊毛 70% / 涤纶 30%')).toEqual({
      rows: [{ fiber: '羊毛', percent: '70' }, { fiber: '涤纶', percent: '30' }],
      pending: false,
      unparsed: false,
    });
    expect(parseComposition('待工厂分析')).toEqual({ rows: [], pending: true, unparsed: false });
    expect(parseComposition('见客户来样确认')).toEqual({ rows: [], pending: false, unparsed: true });
  });

  it('serializes display and colon formats accurately', () => {
    const rows = [{ fiber: '羊毛', percent: '80' }, { fiber: '羊绒', percent: '20' }];
    expect(serializeComposition(rows, 'display')).toBe('80% 羊毛 20% 羊绒');
    expect(serializeComposition(rows, 'colon')).toBe('羊毛:80\n羊绒:20');
    expect(serializeComposition([], 'colon', true)).toBe('待工厂分析');
  });
});

describe('structured spec input components', () => {
  it('CompositionInput supports quick presets, row builder, auto-balance to 100%, and colon mode', async () => {
    let latest = '';
    function Harness() {
      const [val, setVal] = React.useState('');
      return (
        <MistRoot>
          <CompositionInput
            ariaLabel="目标成分"
            format="colon"
            allowPending
            defaultExpanded
            value={val}
            onChange={v => { setVal(v); latest = v; }}
          />
        </MistRoot>
      );
    }
    await act(async () => root.render(<Harness />));

    await act(async () => getByRole(host, 'button', { name: '80% 羊毛 20% 羊绒' }).click());
    expect(latest).toBe('羊毛:80\n羊绒:20');
    expect(host.textContent).toContain('合计 100%');

    // Modify first percentage to 75 -> should show remaining 5% and offer 1-click balance
    await act(async () => {
      fireEvent.change(getByLabelText(host, '目标成分第 1 种比例'), { target: { value: '75' } });
    });
    expect(latest).toBe('羊毛:75\n羊绒:20');
    expect(host.textContent).toContain('合计 95% · 差 5%');

    await act(async () => getByRole(host, 'button', { name: '补齐余下 5%' }).click());
    expect(host.textContent).toContain('合计 100%');

    // Toggle pending analysis
    await act(async () => getByRole(host, 'button', { name: '待工厂分析' }).click());
    expect(latest).toBe('待工厂分析');
  });

  it('SizeRangeInput and PresetTextInput support one-click presets and custom free text while keeping textbox role', async () => {
    let range = '', color = '';
    function Harness() {
      const [r, setR] = React.useState('');
      const [c, setC] = React.useState('');
      return (
        <MistRoot>
          <SizeRangeInput ariaLabel="尺码段" value={r} onChange={v => { setR(v); range = v; }} />
          <PresetTextInput ariaLabel="颜色" presets={[{ value: '炭黑', label: '炭黑' }, { value: '燕麦色', label: '燕麦色' }]} value={c} onChange={v => { setC(v); color = v; }} />
        </MistRoot>
      );
    }
    await act(async () => root.render(<Harness />));

    const rangeBox = getByRole(host, 'textbox', { name: '尺码段' }) as HTMLInputElement;
    await act(async () => getByRole(host, 'button', { name: '34–44 欧码' }).click());
    expect(range).toBe('34-44');
    expect(rangeBox.value).toBe('34-44');

    await act(async () => getByRole(host, 'button', { name: '燕麦色' }).click());
    expect(color).toBe('燕麦色');

    const colorBox = getByRole(host, 'textbox', { name: '颜色' }) as HTMLInputElement;
    await act(async () => fireEvent.change(colorBox, { target: { value: '浅石灰 Pantone 14-4102' } }));
    expect(color).toBe('浅石灰 Pantone 14-4102');
  });

  it('guards null/undefined value, warns on unparsed free text, blocks negative percent, preserves row identity and sets aria-expanded', async () => {
    let latest = '见客户来样确认';
    function UnparsedHarness() {
      const [val, setVal] = React.useState<any>(undefined);
      return (
        <MistRoot>
          <CompositionInput ariaLabel="成分" format="colon" defaultExpanded value={val} onChange={v => { setVal(v); latest = v; }} />
          <button type="button" data-set-unparsed onClick={() => setVal('见客户来样确认')}>set-unparsed</button>
          <PresetTextInput
            ariaLabel="面料"
            presets={Array.from({ length: 12 }, (_, i) => ({ value: `F${i}`, label: `面料${i}` }))}
            value=""
            onChange={() => {}}
          />
        </MistRoot>
      );
    }
    await act(async () => root.render(<UnparsedHarness />));
    // Undefined value renders without throwing
    expect((getByRole(host, 'textbox', { name: '成分' }) as HTMLTextAreaElement).value).toBe('');

    // PresetTextInput expand toggle has aria-expanded
    const moreBtn = getByRole(host, 'button', { name: '更多 +3' });
    expect(moreBtn.getAttribute('aria-expanded')).toBe('false');
    await act(async () => moreBtn.click());
    expect(getByRole(host, 'button', { name: '收起' }).getAttribute('aria-expanded')).toBe('true');

    // Unparsed text shows warning when builder is open
    await act(async () => (host.querySelector('[data-set-unparsed]') as HTMLButtonElement).click());
    expect(host.textContent).toContain('原文本无法按比例拆解，添加纤维将替换原内容');

    // Apply preset then attempt negative percentage — must be ignored without clearing rows
    await act(async () => getByRole(host, 'button', { name: '80% 羊毛 20% 羊绒' }).click());
    const pct1 = getByLabelText(host, '成分第 1 种比例') as HTMLInputElement;
    const pct2 = getByLabelText(host, '成分第 2 种比例') as HTMLInputElement;
    await act(async () => fireEvent.change(pct1, { target: { value: '-10' } }));
    expect(pct1.value).toBe('80');
    expect(latest).toBe('羊毛:80\n羊绒:20');

    // Removing first row keeps the second row DOM input instance intact (stable row ID key)
    await act(async () => getByRole(host, 'button', { name: '删除第 1 种纤维' }).click());
    expect(getByLabelText(host, '成分第 1 种比例')).toBe(pct2);
    expect(latest).toBe('羊绒:20');
  });

  it('translates SpecInputs aria labels and presets cleanly in English without Chinese mixing', async () => {
    try {
      writeDevice('locale', 'en-US');
      await act(async () => root.render(
        <MistRoot>
          <CompositionInput ariaLabel="成分" format="colon" defaultExpanded value={'羊毛:80\n羊绒:15'} onChange={() => {}} />
        </MistRoot>,
      ));
      const labels = [...host.querySelectorAll('[aria-label]')].map(el => el.getAttribute('aria-label') || '');
      expect(labels.some(l => l.includes('Composition'))).toBe(true);
      expect(labels.some(l => /[\u4e00-\u9fff]/.test(l))).toBe(false);
      expect(host.textContent).toContain('Total 95% · 5% short');
      expect(host.textContent).toContain('Fill remaining 5%');
    } finally {
      writeDevice('locale', 'zh-CN');
    }
  });
});
