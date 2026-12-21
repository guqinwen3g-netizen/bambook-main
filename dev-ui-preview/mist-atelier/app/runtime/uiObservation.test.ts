// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { collectLiveUiObservation, formatUiDemoResultSummary } from './uiObservation';

function setBox(el: HTMLElement, width = 180, height = 34) {
  el.getBoundingClientRect = () => ({
    x: 40, y: 40, left: 40, top: 40, width, height, right: 40 + width, bottom: 40 + height, toJSON: () => ({}),
  });
}

describe('uiObservation', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('collects modal title, filled fields, missing required fields and formats grounded co-pilot feedback', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    const title = document.createElement('h2');
    title.textContent = '新建数字档案';

    const nameInput = document.createElement('input');
    nameInput.name = 'name';
    nameInput.setAttribute('aria-label', '品名');
    nameInput.required = true;
    nameInput.value = '精纺美利奴呢';
    setBox(nameInput);

    const skuInput = document.createElement('input');
    skuInput.name = 'sku';
    skuInput.setAttribute('aria-label', '款号/SKU');
    skuInput.required = true;
    skuInput.value = '';
    setBox(skuInput);

    const weightInput = document.createElement('input');
    weightInput.name = 'weight';
    weightInput.setAttribute('aria-label', '克重');
    weightInput.value = '';
    setBox(weightInput);

    modal.append(title, nameInput, skuInput, weightInput);
    root.append(modal);
    document.body.append(root);

    const obs = collectLiveUiObservation('数字档案', root);
    expect(obs.pageLabel).toBe('数字档案');
    expect(obs.modalTitle).toBe('新建数字档案');
    expect(obs.filledFields).toEqual([{ label: '品名', value: '精纺美利奴呢' }]);
    expect(obs.missingRequiredFields).toEqual(['款号/SKU']);
    expect(obs.emptyEditableFields).toEqual(['克重']);

    const openSummary = formatUiDemoResultSummary(obs, { kind: 'completed' });
    expect(openSummary).toContain('新建数字档案');
    expect(openSummary).toContain('品名(精纺美利奴呢)');
    expect(openSummary).toContain('款号/SKU');
    expect(openSummary).toContain('边听边帮你填');

    const gateSummary = formatUiDemoResultSummary(obs, { kind: 'waiting_confirm', confirmTargetLabel: '保存数字档案' });
    expect(gateSummary).toContain('保存数字档案');
    expect(gateSummary).toContain('亲自点击确认');
  });
});
