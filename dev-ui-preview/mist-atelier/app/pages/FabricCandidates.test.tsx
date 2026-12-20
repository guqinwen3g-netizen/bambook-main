// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole } from '@testing-library/dom';
import { MistRoot } from '../../../../components/mist';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { FabricCandidates, blankFabricCandidate, type FabricCandidateDraft } from './FabricCandidates';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const baseState = {
  market: {
    suppliers: [
      { id: 'sup-1', name: '华东环保面料厂' },
      { id: 'sup-2', name: '盛泽精纺厂' },
    ],
    products: [
      { id: 'prod-1', sku: 'FAB-TW-GRS', name: '再生斜纹布', category: 'fabric', status: 'active' },
    ],
  },
} as unknown as MistState;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  act(() => setInterfaceLanguage('zh-CN'));
  localStorage.removeItem('bambook.device.locale');
});

describe('FabricCandidates', () => {
  it('renders editable candidate offers as a 2-row CSS Grid card instead of a single crowded mist-row', async () => {
    let rows: FabricCandidateDraft[] = [{
      supplierId: 'sup-1',
      article: 'TW-2026-GRS',
      productId: 'prod-1',
      price: '32.5',
      currency: 'CNY',
      moq: '500',
      leadDays: '15',
      note: '',
    }];
    const onChange = vi.fn((next: FabricCandidateDraft[]) => { rows = next; });
    const go = vi.fn();

    await act(async () => root.render(
      <MistRoot>
        <FabricCandidates state={baseState} rows={rows} saved={[]} chosen="" readOnly={false} onChange={onChange} onChoose={vi.fn()} go={go} />
      </MistRoot>,
    ));

    const card = host.querySelector('[data-fabric-candidate-row="0"]') as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.classList.contains('mist-row')).toBe(false);
    expect(card.style.display).toBe('grid');

    const primary = card.querySelector('[data-fabric-candidate-grid="primary"]') as HTMLElement;
    const terms = card.querySelector('[data-fabric-candidate-grid="terms"]') as HTMLElement;
    expect(primary.style.display).toBe('grid');
    expect(primary.style.gridTemplateColumns).toContain('minmax(140px, 1fr)');
    expect(terms.style.flexWrap).toBe('wrap');

    const termsGrid = terms.querySelector('div') as HTMLElement;
    expect(termsGrid.style.display).toBe('grid');
    expect(termsGrid.style.gridTemplateColumns).toContain('minmax(84px, 1fr)');

    expect(getByRole(primary, 'combobox', { name: '候选供应商' })).toBeTruthy();
    expect(getByRole(primary, 'textbox', { name: '品号' })).toBeTruthy();
    expect(getByRole(primary, 'combobox', { name: '面料档案' })).toBeTruthy();
    expect(getByRole(terms, 'textbox', { name: '价格' })).toBeTruthy();
    expect(getByRole(terms, 'textbox', { name: '币种' })).toBeTruthy();
    expect(getByRole(terms, 'textbox', { name: 'MOQ' })).toBeTruthy();
    expect(getByRole(terms, 'textbox', { name: '交期' })).toBeTruthy();
    expect(getByRole(terms, 'button', { name: '删除' })).toBeTruthy();

    // Verify editing and row add/delete callbacks still work cleanly
    await act(async () => fireEvent.change(getByRole(primary, 'textbox', { name: '品号' }), { target: { value: 'TW-999' } }));
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ article: 'TW-999' })]);

    await act(async () => getByRole(host, 'button', { name: '添加候选' }).click());
    expect(onChange).toHaveBeenLastCalledWith([expect.any(Object), blankFabricCandidate()]);

    await act(async () => getByRole(terms, 'button', { name: '删除' }).click());
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('translates field labels cleanly under en-US', async () => {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      root.render(
        <MistRoot>
          <FabricCandidates
            state={baseState}
            rows={[blankFabricCandidate()]}
            saved={[]}
            chosen=""
            readOnly={false}
            onChange={vi.fn()}
            onChoose={vi.fn()}
            go={vi.fn()}
          />
        </MistRoot>,
      );
    });
    const labels = [...host.querySelectorAll('.mist-field-label')].map(el => el.textContent?.trim());
    expect(labels.every(label => label && !/[\u4e00-\u9fff]/.test(label))).toBe(true);
    expect(labels).toContain('MOQ');
    expect(labels).toContain('Price');
    expect(labels).toContain('Currency');
    expect(labels).toContain('Delivery date');
    const archiveSelect = getByRole(host, 'combobox', { name: 'Fabric Records' }) as HTMLSelectElement;
    const unlinkedOption = [...archiveSelect.options].find(o => o.value === '');
    expect(unlinkedOption?.textContent?.trim()).toBe('No archive link');
    expect(unlinkedOption?.textContent || '').not.toMatch(/[\u4e00-\u9fff]/);
    expect(archiveSelect.closest('.mist-select-field')?.querySelector('.mist-select-value')?.textContent?.trim()).toBe('No archive link');
  });

  it('renders read-only confirmed candidates with supplier/product jumps and RFQ action', async () => {
    const go = vi.fn();
    await act(async () => root.render(
      <MistRoot>
        <FabricCandidates
          state={baseState}
          rows={[]}
          saved={[{ id: 'c-1', supplierId: 'sup-1', supplier: '华东环保面料厂', productId: 'prod-1', article: 'TW-2026-GRS', price: '32.5', currency: 'CNY', moq: '500', leadDays: '15', note: '' }]}
          chosen="c-1"
          confirmedId="c-1"
          readOnly
          onChange={vi.fn()}
          onChoose={vi.fn()}
          go={go}
        />
      </MistRoot>,
    ));
    await act(async () => getByRole(host, 'button', { name: '向供应商询价' }).click());
    expect(go).toHaveBeenCalledWith('procurement', undefined, { section: 'rfq:sup-1' });
  });

  it('W168: keeps business candidate values verbatim in en-US DataTable cells and Select options', async () => {
    const collidingState = {
      market: {
        suppliers: [{ id: 'sup-col', name: '确认关闭' }],
        products: [{ id: 'prod-col', sku: 'SKU-1', name: '财务报表', category: 'fabric', status: 'active' }],
      },
    } as unknown as MistState;
    const saved = [{
      id: 'c-col',
      supplierId: 'sup-col',
      supplier: '确认关闭',
      article: '财务报表',
      price: '作废',
      currency: 'CNY',
      moq: '财务报表',
      leadDays: '确认关闭',
      note: '',
    }];
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      root.render(
        <MistRoot>
          <FabricCandidates
            state={collidingState}
            rows={[]}
            saved={saved}
            chosen="c-col"
            readOnly
            onChange={vi.fn()}
            onChoose={vi.fn()}
            go={vi.fn()}
          />
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('确认关闭');
    expect(host.textContent).toContain('财务报表');
    expect(host.textContent).toContain('作废 CNY');

    await act(async () => {
      root.render(
        <MistRoot>
          <FabricCandidates
            state={collidingState}
            rows={[blankFabricCandidate()]}
            saved={saved}
            chosen="c-col"
            readOnly={false}
            onChange={vi.fn()}
            onChoose={vi.fn()}
            go={vi.fn()}
          />
        </MistRoot>,
      );
    });
    const pickSelect = getByRole(host, 'combobox', { name: 'Confirm adopted candidate' }) as HTMLSelectElement;
    expect(pickSelect.options[0]?.textContent).toBe('确认关闭 · 财务报表 · 作废 CNY');
  });
});
