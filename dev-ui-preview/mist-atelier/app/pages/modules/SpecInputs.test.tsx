// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, getByLabelText, getByRole } from '@testing-library/dom';
import { MistRoot } from '../../../../../components/mist';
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
});
