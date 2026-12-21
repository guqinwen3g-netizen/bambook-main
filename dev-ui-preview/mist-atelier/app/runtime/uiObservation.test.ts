// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { collectLiveUiObservation, formatUiDemoResultSummary, formatUiObservationForContinuation } from './uiObservation';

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

  it('Track B P1-5: recognizes .mist-mail-composer / form.mist-form / [data-ai-guide-form="true"], includes Dropdown filter values, and raises filled/missing caps to 12', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';

    // 1) 邮件撰写器 .mist-mail-composer 被识别为活跃全页表单，且支持最多 12 个已填/缺失必填字段 + Dropdown 值
    const composer = document.createElement('section');
    composer.className = 'mist-mail-composer';
    composer.setAttribute('aria-label', '撰写新邮件');
    setBox(composer, 760, 520);
    const head = document.createElement('header');
    head.className = 'mist-mail-composer-head';
    const h2 = document.createElement('h2');
    h2.className = 'mist-mail-listtitle';
    h2.textContent = '撰写新邮件';
    head.append(h2);
    composer.append(head);

    // Dropdown 筛选控件
    const dropdownBtn = document.createElement('button');
    dropdownBtn.type = 'button';
    dropdownBtn.className = 'mist-chip';
    dropdownBtn.setAttribute('aria-haspopup', 'menu');
    dropdownBtn.dataset.aiGuideLabel = '发件账号';
    dropdownBtn.dataset.aiGuideOptions = JSON.stringify(['业务邮箱A', '业务邮箱B']);
    dropdownBtn.dataset.aiGuideValue = '业务邮箱A';
    dropdownBtn.textContent = '发件账号 业务邮箱A';
    setBox(dropdownBtn, 160, 32);
    composer.append(dropdownBtn);

    // 10 个已填字段 + 10 个缺失必填字段（验证上限提升到 12，超过旧上限 6）
    for (let i = 1; i <= 10; i++) {
      const inp = document.createElement('input');
      inp.name = `filled${i}`;
      inp.setAttribute('aria-label', `已填项${i}`);
      inp.value = `内容${i}`;
      setBox(inp, 180, 32);
      composer.append(inp);
    }
    for (let i = 1; i <= 10; i++) {
      const req = document.createElement('input');
      req.name = `missing${i}`;
      req.required = true;
      req.setAttribute('aria-label', `必填项${i}`);
      req.value = '';
      setBox(req, 180, 32);
      composer.append(req);
    }

    canvas.append(composer);
    root.append(canvas);
    document.body.append(root);

    const obs = collectLiveUiObservation('智能邮箱', root);
    expect(obs.formTitle).toBe('撰写新邮件');
    expect(obs.filledFields.some(f => f.label === '发件账号' && f.value === '业务邮箱A')).toBe(true);
    expect(obs.filledFields).toHaveLength(11);
    expect(obs.missingRequiredFields).toHaveLength(10);

    // 2) form.mist-form 与 [data-ai-guide-form="true"] 同样被识别为活跃全页表单
    composer.remove();
    const formEl = document.createElement('form');
    formEl.className = 'mist-form';
    formEl.setAttribute('aria-label', '公司抬头资料');
    setBox(formEl, 640, 320);
    const legalInput = document.createElement('input');
    legalInput.name = 'legalName';
    legalInput.setAttribute('aria-label', '中文抬头');
    legalInput.value = '示范纺织有限公司';
    setBox(legalInput, 200, 32);
    formEl.append(legalInput);
    canvas.append(formEl);

    const formObs = collectLiveUiObservation('公司管理', root);
    expect(formObs.formTitle).toBe('公司抬头资料');
    expect(formObs.filledFields).toEqual([{ label: '中文抬头', value: '示范纺织有限公司' }]);
  });

  it('W2-B LIVE-2: collects visible validation alerts/field errors/bad banners (deduped, capped at 4, excluding hidden/toasts) and formats continuation + result summary', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';

    const wizard = document.createElement('div');
    wizard.className = 'mist-wizard';
    setBox(wizard, 720, 480);

    // 1) Visible role="alert" with a dismiss button noise that must be stripped
    const alert1 = document.createElement('div');
    alert1.setAttribute('role', 'alert');
    alert1.className = 'mist-banner';
    alert1.dataset.tone = 'bad';
    const alertText = document.createElement('span');
    alertText.textContent = '请选择客户要求类型';
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.textContent = '重试';
    alert1.append(alertText, retryBtn);
    setBox(alert1, 420, 40);

    // 2) Duplicate alert text must be deduplicated
    const alertDup = document.createElement('div');
    alertDup.setAttribute('role', 'alert');
    alertDup.textContent = '请选择客户要求类型';
    setBox(alertDup, 420, 40);

    // 3) Field-level validation error
    const fieldErr = document.createElement('div');
    fieldErr.className = 'mist-field-error';
    fieldErr.textContent = '客户不能为空';
    setBox(fieldErr, 240, 22);

    // 4) Bad tone banner without role="alert"
    const badBanner = document.createElement('div');
    badBanner.className = 'mist-banner';
    badBanner.dataset.tone = 'bad';
    badBanner.textContent = '克重必须为正数';
    setBox(badBanner, 300, 32);

    // 5) 4th and 5th distinct errors -> capped at 4
    const err4 = document.createElement('div');
    err4.className = 'mist-field-error';
    err4.textContent = '交期格式无效';
    setBox(err4, 240, 22);

    const err5 = document.createElement('div');
    err5.className = 'mist-field-error';
    err5.textContent = '第5条溢出错误';
    setBox(err5, 240, 22);

    // 6) Hidden alert & toast alert must be ignored
    const hiddenAlert = document.createElement('div');
    hiddenAlert.setAttribute('role', 'alert');
    hiddenAlert.hidden = true;
    hiddenAlert.textContent = '隐藏的错误';
    const displayNoneAlert = document.createElement('div');
    displayNoneAlert.className = 'mist-field-error';
    displayNoneAlert.style.display = 'none';
    displayNoneAlert.textContent = '不可见字段错误';
    const toastWrap = document.createElement('div');
    toastWrap.className = 'mist-toast';
    const toastAlert = document.createElement('div');
    toastAlert.setAttribute('role', 'alert');
    toastAlert.textContent = '无关吐司消息';
    setBox(toastAlert, 240, 32);
    toastWrap.append(toastAlert);

    wizard.append(alert1, alertDup, fieldErr, badBanner, err4, err5, hiddenAlert, displayNoneAlert);
    canvas.append(wizard, toastWrap);
    root.append(canvas);
    document.body.append(root);

    const obs = collectLiveUiObservation('新建开发案', root);
    expect(obs.validationErrors).toEqual([
      '请选择客户要求类型',
      '客户不能为空',
      '克重必须为正数',
      '交期格式无效',
    ]);

    const contLine = formatUiObservationForContinuation(obs);
    expect(contLine).toContain('可见校验提示：请选择客户要求类型；客户不能为空；克重必须为正数；交期格式无效');

    const summary = formatUiDemoResultSummary(obs, { kind: 'completed' });
    expect(summary).toContain('校验提示：请选择客户要求类型；客户不能为空');
  });
});
