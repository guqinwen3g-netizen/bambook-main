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

  it('captures non-modal full-page .mist-wizard forms, Field data-required markers, unselected Select placeholders, and radio card groups accurately', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';

    const pageHead = document.createElement('div');
    pageHead.className = 'mist-page-head';
    const h1 = document.createElement('h1');
    h1.className = 'mist-h1';
    h1.textContent = '新建数字档案';
    pageHead.append(h1);

    const wizard = document.createElement('div');
    wizard.className = 'mist-wizard';
    setBox(wizard, 720, 480);
    const secHead = document.createElement('div');
    secHead.className = 'mist-form-section-h';
    const h2 = document.createElement('h2');
    h2.className = 'mist-h2';
    h2.textContent = '基础规格';
    secHead.append(h2);

    // 1) <Field data-required="true"> 包裹的无原生 required 属性 input
    const skuField = document.createElement('label');
    skuField.className = 'mist-field';
    skuField.setAttribute('data-required', 'true');
    const skuSpan = document.createElement('span');
    skuSpan.className = 'mist-field-label';
    skuSpan.innerHTML = '款号/SKU<em>*</em>';
    const skuInput = document.createElement('input');
    skuInput.name = 'sku';
    skuInput.value = '';
    setBox(skuInput);
    skuField.append(skuSpan, skuInput);

    // 2) 未选择的 <Select value=""> 含「请选择品类」占位 option -> 绝不能误判为已填
    const catField = document.createElement('label');
    catField.className = 'mist-field';
    catField.setAttribute('data-required', 'true');
    const catSpan = document.createElement('span');
    catSpan.className = 'mist-field-label';
    catSpan.innerHTML = '品类<em>*</em>';
    const catSelect = document.createElement('select');
    catSelect.name = 'category';
    const optEmpty = document.createElement('option');
    optEmpty.value = '';
    optEmpty.textContent = '请选择品类';
    const optFabric = document.createElement('option');
    optFabric.value = 'fabric';
    optFabric.textContent = '精纺面料';
    catSelect.append(optEmpty, optFabric);
    catSelect.value = '';
    setBox(catSelect);
    catField.append(catSpan, catSelect);

    // 3) ChoiceCards 单选卡片组（未选中时各按钮 aria-checked="false" -> 绝不能把 "false" 算进 filledFields）
    const radioGroup = document.createElement('div');
    radioGroup.className = 'mist-field';
    radioGroup.setAttribute('role', 'group');
    radioGroup.setAttribute('data-required', 'true');
    const rgLabel = document.createElement('span');
    rgLabel.className = 'mist-field-label';
    rgLabel.innerHTML = '贸易类型<em>*</em>';
    const radioA = document.createElement('button');
    radioA.type = 'button';
    radioA.setAttribute('role', 'radio');
    radioA.setAttribute('aria-checked', 'false');
    radioA.textContent = '一般贸易出口';
    setBox(radioA, 120, 34);
    const radioB = document.createElement('button');
    radioB.type = 'button';
    radioB.setAttribute('role', 'radio');
    radioB.setAttribute('aria-checked', 'false');
    radioB.textContent = '内销含税';
    setBox(radioB, 120, 34);
    radioGroup.append(rgLabel, radioA, radioB);

    // 4) 未勾选的开关 switch -> 不计入已填
    const switchBtn = document.createElement('button');
    switchBtn.type = 'button';
    switchBtn.setAttribute('role', 'switch');
    switchBtn.setAttribute('aria-label', '启用边字');
    switchBtn.setAttribute('aria-checked', 'false');
    setBox(switchBtn, 44, 24);

    wizard.append(secHead, skuField, catField, radioGroup, switchBtn);
    canvas.append(pageHead, wizard);
    root.append(canvas);
    document.body.append(root);

    const obs = collectLiveUiObservation('数字档案', root);
    expect(obs.modalTitle).toBe('');
    expect(obs.formTitle).toBe('新建数字档案（基础规格）');
    expect(obs.filledFields).toEqual([]);
    expect(obs.missingRequiredFields).toEqual(['贸易类型', '款号/SKU', '品类']);

    // 选中其中一个单选卡片与下拉项后，准确转入 filledFields
    radioA.setAttribute('aria-checked', 'true');
    catSelect.value = 'fabric';
    const obsAfter = collectLiveUiObservation('数字档案', root);
    expect(obsAfter.filledFields).toEqual([
      { label: '贸易类型', value: '一般贸易出口' },
      { label: '品类', value: '精纺面料' },
    ]);
    expect(obsAfter.missingRequiredFields).toEqual(['款号/SKU']);
    expect(formatUiDemoResultSummary(obsAfter, { kind: 'completed' })).toContain('「新建数字档案（基础规格）」表单');
  });
});
