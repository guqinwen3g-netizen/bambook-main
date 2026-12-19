// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MistRoot } from '../../../../../components/mist';
import { FabricInspectionCard, emptyFabric, fabricFromDraft } from './QcSampling';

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
    expect(host.textContent).toContain('请填写扣分');
    expect(host.textContent).not.toContain('验布判定');
  });
});
