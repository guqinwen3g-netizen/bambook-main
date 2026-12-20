// @vitest-environment jsdom
import React, { act } from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MistRoot } from '../../../../../components/mist';
import { AqlCard, FabricInspectionCard, aqlFromDraft, emptyAql, emptyFabric, fabricFromDraft } from './QcSampling';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('QcSampling fabric four-point inspection', () => {
  it('rejects blank, whitespace, and negative defect points while keeping explicit 0 valid', () => {
    const base = {
      ...emptyFabric(),
      widthInches: '58',
      rolls: [{ roll: 'R-01', dyeLot: 'D-1', yards: '100', points: '' }],
    };
    expect(fabricFromDraft(base)).toBeNull();
    expect(fabricFromDraft({ ...base, rolls: [{ ...base.rolls[0], points: '   ' }] })).toBeNull();
    expect(fabricFromDraft({ ...base, rolls: [{ ...base.rolls[0], points: '-1' }] })).toBeNull();

    const zero = fabricFromDraft({ ...base, rolls: [{ ...base.rolls[0], points: '0' }] });
    expect(zero).not.toBeNull();
    expect(zero!.rolls[0].points).toBe(0);
  });

  it('uses shortened unit labels with wrapping header tools and flags blank points inline', () => {
    const draft = {
      ...emptyFabric(),
      widthInches: '58',
      rolls: [{ roll: 'R-01', dyeLot: '', yards: '100', points: '' }],
    };
    act(() => root.render(<MistRoot><FabricInspectionCard value={draft} onChange={() => {}} /></MistRoot>));
    const widthSelect = host.querySelector('select[aria-label="门幅单位"]') as HTMLSelectElement;
    const lenSelect = host.querySelector('select[aria-label="长度单位"]') as HTMLSelectElement;
    expect([...widthSelect.options].map(o => o.textContent)).toEqual(['门幅：英寸', '门幅：cm']);
    expect([...lenSelect.options].map(o => o.textContent)).toEqual(['长度：码', '长度：米']);
    expect((widthSelect.closest('.mist-row') as HTMLElement).style.flexWrap).toBe('wrap');
    expect((widthSelect.closest('.mist-row') as HTMLElement).classList.contains('mist-qc-unit-tools')).toBe(true);
    const patternsCss = fs.readFileSync(path.resolve(process.cwd(), 'styles/mist/patterns.css'), 'utf8');
    expect(patternsCss).toMatch(/\.mist-qc-unit-tools\s*>\s*\.mist-select-field\s*\{[^}]*flex:\s*0 0 auto;[^}]*max-width:\s*100%;/);
    expect(patternsCss).toMatch(/\.mist-scroll\s*\{[^}]*padding:\s*8px 32px 88px;/);
    expect(patternsCss).not.toMatch(/\.mist-page:has\(\[data-qc-detail\]\)\s*\{\s*padding-bottom:/);
    expect(patternsCss).toMatch(/\[data-qc-detail\]\s+\[data-qc-report\]\s*\{\s*scroll-margin-bottom:\s*112px;\s*\}/);
    expect(host.textContent).toContain('请填写扣分');
    expect(host.textContent).not.toContain('验布判定');
  });

  it('returns null from fabricFromDraft and hides pass/fail preview when width, limit, yards, points or shrinkage are invalid', () => {
    const base = {
      ...emptyFabric(),
      widthInches: '58',
      limit: '40',
      rolls: [{ roll: 'R-01', dyeLot: 'D-1', yards: '100', points: '0' }],
    };
    expect(fabricFromDraft(base)).not.toBeNull();

    for (const widthInches of ['', '   ', '0', '-58', 'NaN', 'Infinity', 'abc']) {
      expect(fabricFromDraft({ ...base, widthInches })).toBeNull();
    }
    expect(fabricFromDraft({ ...base, widthUnit: 'cm', widthInches: '0.01' })).toBeNull();

    for (const limit of ['', '   ', '0', '-10', 'NaN', 'Infinity']) {
      expect(fabricFromDraft({ ...base, limit })).toBeNull();
    }

    for (const yards of ['', '   ', '0', '-1', 'NaN', 'Infinity']) {
      expect(fabricFromDraft({ ...base, rolls: [{ ...base.rolls[0], yards }] })).toBeNull();
    }
    expect(fabricFromDraft({ ...base, lengthUnit: 'm', rolls: [{ ...base.rolls[0], yards: '0.001' }] })).toBeNull();

    for (const points of ['', '   ', '-1', '1.5', 'NaN', 'Infinity']) {
      expect(fabricFromDraft({ ...base, rolls: [{ ...base.rolls[0], points }] })).toBeNull();
    }

    for (const shrink of ['NaN', 'Infinity', '-Infinity', 'abc']) {
      expect(fabricFromDraft({ ...base, shrinkageWarp: shrink })).toBeNull();
      expect(fabricFromDraft({ ...base, shrinkageWeft: shrink })).toBeNull();
    }

    // Zero or negative width must never preview pass ("允收")
    for (const widthInches of ['0', '-58']) {
      act(() => root.render(<MistRoot><FabricInspectionCard value={{ ...base, widthInches }} onChange={() => {}} /></MistRoot>));
      expect(host.textContent).not.toContain('验布判定');
      expect(host.querySelector('.mist-pill')).toBeNull();
    }
  });

  it('returns null from aqlFromDraft on NaN, negative, blank, decimal or out-of-bounds values while keeping valid zero counts', () => {
    const valid = {
      ...emptyAql(500),
      inspected: '50',
      critical: '0',
      major: '1',
      minor: '2',
      defects: '跳针',
    };
    expect(aqlFromDraft(valid)).toMatchObject({ lotSize: 500, inspected: 50, critical: 0, major: 1, minor: 2 });

    for (const lotSize of ['', '   ', '0', '1', '-10', '10.5', 'NaN', 'Infinity']) {
      expect(aqlFromDraft({ ...valid, lotSize })).toBeNull();
    }
    for (const inspected of ['', '   ', '-1', '501', '10.5', 'NaN', 'Infinity']) {
      expect(aqlFromDraft({ ...valid, inspected })).toBeNull();
    }
    for (const bad of ['', '   ', '-1', '1.5', 'NaN', 'Infinity']) {
      expect(aqlFromDraft({ ...valid, critical: bad })).toBeNull();
      expect(aqlFromDraft({ ...valid, major: bad })).toBeNull();
      expect(aqlFromDraft({ ...valid, minor: bad })).toBeNull();
    }
    expect(aqlFromDraft({ ...valid, inspected: '0', critical: '0', major: '0', minor: '0' })).not.toBeNull();

    // AqlCard handles whitespace inspected safely without throwing
    act(() => root.render(<MistRoot><AqlCard value={{ ...valid, inspected: '   ' }} onChange={() => {}} /></MistRoot>));
    expect(host.textContent).toContain('应抽样本');
    act(() => root.render(<MistRoot><AqlCard value={{ ...valid, lotSize: '0' }} onChange={() => {}} /></MistRoot>));
    expect(host.textContent).not.toContain('抽样判定');
  });

  it('aligns fabric inspection numeric min/max bounds with backend rules across unit switches', () => {
    const base = emptyFabric();
    act(() => root.render(<MistRoot><FabricInspectionCard value={{ ...base, widthUnit: 'inch', lengthUnit: 'yd' }} onChange={() => {}} /></MistRoot>));
    const widthIn = host.querySelector('input[aria-label="有效门幅（英寸）"]') as HTMLInputElement;
    const limitIn = host.querySelector('input[aria-label="允收分数"]') as HTMLInputElement;
    const lenYd = host.querySelector('input[aria-label="验布码数 1"]') as HTMLInputElement;
    const warp = host.querySelector('input[aria-label="经向缩率"]') as HTMLInputElement;
    const weft = host.querySelector('input[aria-label="纬向缩率"]') as HTMLInputElement;
    expect(widthIn.max).toBe('200');
    expect(limitIn.max).toBe('100');
    expect(lenYd.max).toBe('10000');
    expect(warp.min).toBe('-30');
    expect(warp.max).toBe('30');
    expect(weft.min).toBe('-30');
    expect(weft.max).toBe('30');

    act(() => root.render(<MistRoot><FabricInspectionCard value={{ ...base, widthUnit: 'cm', lengthUnit: 'm' }} onChange={() => {}} /></MistRoot>));
    const widthCm = host.querySelector('input[aria-label="有效门幅（cm）"]') as HTMLInputElement;
    const lenM = host.querySelector('input[aria-label="验布米数 1"]') as HTMLInputElement;
    expect(widthCm.max).toBe('508');
    expect(lenM.max).toBe('9144');
  });
});
