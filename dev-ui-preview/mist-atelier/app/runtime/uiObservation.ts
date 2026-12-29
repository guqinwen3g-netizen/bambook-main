import { findTopmostModal, isGuideElementVisible } from '../../../../components/mist/AiGuideOverlay';
import { isSensitiveGuideElement, scanVisibleGuideTargets } from './aiGuide';
import { collectVisibleValidationErrors } from './uiAgentExecutor';

export { collectVisibleValidationErrors };

export type LiveUiObservation = {
  pageLabel: string;
  modalTitle: string;
  formTitle: string;
  filledFields: Array<{ label: string; value: string }>;
  missingRequiredFields: string[];
  emptyEditableFields: string[];
  validationErrors: string[];
};

export type LiveUiOutcome = {
  kind: 'completed' | 'waiting_confirm' | 'awaiting_user_input' | 'error';
  confirmTargetLabel?: string;
  statusText?: string;
  errorMessage?: string;
  assistantMessage?: string;
};

const PLACEHOLDER_VALUE_RE = /^(?:请选择.*|选择.*|select\b.*|--|—)$/i;
const MAX_OBSERVED_FIELDS = 12;
const MAX_VALIDATION_ERRORS = 4;
const FULL_PAGE_FORM_SELECTOR = '.mist-wizard, .mist-mail-composer, form.mist-form, [data-ai-guide-form="true"]';

function readModalTitle(modal: HTMLElement | null): string {
  if (!modal) return '';
  const heading = modal.querySelector<HTMLElement>('h1, h2, h3, .mist-dialog-h, .mist-dialog-title, [id$="-title"]');
  const text = (heading?.textContent || modal.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  return text.slice(0, 40);
}

/** 识别非模态全页新建/编辑表单（如 ModuleWorkbench .mist-wizard、OrderCreatePage、DevCreatePage、邮件撰写器 .mist-mail-composer 与标准 form.mist-form）。 */
function findActiveFullPageForm(root?: HTMLElement | Document | null): { container: HTMLElement; title: string } | null {
  if (typeof document === 'undefined') return null;
  const scope: ParentNode = root ?? document.querySelector('.mist-root') ?? document;
  const canvas = scope.querySelector<HTMLElement>('.mist-canvas') ?? (scope instanceof HTMLElement ? scope : document.body);
  if (!canvas) return null;
  const candidates = Array.from(canvas.querySelectorAll<HTMLElement>(FULL_PAGE_FORM_SELECTOR));
  const formEl = candidates.find(node => isGuideElementVisible(node, root));
  if (!formEl) return null;
  const pageHead = canvas.querySelector<HTMLElement>('.mist-page-head .mist-h1, .mist-page-head h1, h1');
  const stepTitle = formEl.querySelector<HTMLElement>(
    '.mist-form-section-h .mist-h2, .mist-form-section h2, .mist-mail-composer-head .mist-mail-listtitle, .mist-mail-composer-head h2',
  ) ?? null;
  const headText = (pageHead?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const stepText = (stepTitle?.textContent || formEl.dataset.aiGuideLabel || formEl.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  const combined = headText && stepText && stepText !== headText
    ? `${headText}（${stepText}）`
    : (headText || stepText);
  return { container: formEl, title: combined.slice(0, 48) };
}

/** 扫描当前真实 DOM 状态（页面、顶层弹窗或全页向导表单、已填字段、缺失必填项与可填项），为语音/文字人机协作提供真实屏幕回执。 */
export function collectLiveUiObservation(pageLabel = '', root?: HTMLElement | Document | null): LiveUiObservation {
  if (typeof document === 'undefined') {
    return { pageLabel, modalTitle: '', formTitle: '', filledFields: [], missingRequiredFields: [], emptyEditableFields: [], validationErrors: [] };
  }
  const topModal = findTopmostModal(root);
  const modalTitle = readModalTitle(topModal);
  const fullPageForm = topModal ? null : findActiveFullPageForm(root);
  const formTitle = modalTitle || fullPageForm?.title || '';

  const scanRoot: ParentNode | null | undefined = topModal ?? fullPageForm?.container ?? root;
  const scopeRoot: ParentNode = root ?? document.querySelector('.mist-root') ?? document;
  const alertScope: ParentNode = topModal
    ?? scopeRoot.querySelector<HTMLElement>('.mist-canvas')
    ?? fullPageForm?.container
    ?? scopeRoot;
  const validationErrors = collectVisibleValidationErrors(alertScope, topModal ?? root);
  const targets = scanVisibleGuideTargets(scanRoot);
  const scopedInputs = targets.filter(
    t => (t.kind === 'input' || Boolean(t.options?.length && t.currentValue))
      && !t.key.startsWith('nav.')
      && !t.disabled
      && (!topModal || t.inModal || topModal === scanRoot),
  );

  // 对单选卡片组（.mist-field[role="group"] 内多个 role="radio"）按组聚合，杜绝把未选中的 "false" 当成已填值
  const scopeDoc: ParentNode = (scanRoot as ParentNode | undefined) ?? document;
  const radioGroupNodes = Array.from(scopeDoc.querySelectorAll<HTMLElement>('.mist-field[role="group"], [role="radiogroup"]'));
  const handledRadioLabels = new Set<string>();
  const filledFields: Array<{ label: string; value: string }> = [];
  const missingRequiredFields: string[] = [];
  const emptyEditableFields: string[] = [];
  const seenLabels = new Set<string>();

  for (const group of radioGroupNodes) {
    if (group.closest('[data-ai-guide-ignore="true"], [hidden], [aria-hidden="true"]')) continue;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const gStyle = window.getComputedStyle(group);
      if (gStyle.display === 'none' || gStyle.visibility === 'hidden') continue;
    }
    const radios = Array.from(group.querySelectorAll<HTMLElement>('[role="radio"], input[type="radio"]'))
      .filter(r => isGuideElementVisible(r) && !r.closest('[data-ai-guide-ignore="true"]'));
    if (!radios.length) continue;
    for (const r of radios) {
      const rLabel = (r.getAttribute('aria-label') || r.textContent || '').replace(/\s+/g, ' ').trim();
      if (rLabel) handledRadioLabels.add(rLabel);
    }
    const groupLabelEl = group.querySelector<HTMLElement>('.mist-field-label');
    const rawGroupLabel = (groupLabelEl?.textContent || group.getAttribute('aria-label') || '').replace(/[*＊:：]+$/, '').replace(/\s+/g, ' ').trim();
    if (!rawGroupLabel || seenLabels.has(rawGroupLabel)) continue;
    seenLabels.add(rawGroupLabel);
    if (isSensitiveGuideElement(group)) continue;
    const groupRequired = group.hasAttribute('data-required') || Boolean(groupLabelEl?.querySelector('em'));
    const checkedRadio = radios.find(r => (r instanceof HTMLInputElement ? r.checked : r.getAttribute('aria-checked') === 'true'));
    if (checkedRadio) {
      if (isSensitiveGuideElement(checkedRadio)) continue;
      const chosenText = (checkedRadio.getAttribute('aria-label') || checkedRadio.textContent || '').replace(/\s+/g, ' ').trim();
      if (chosenText && filledFields.length < MAX_OBSERVED_FIELDS) {
        filledFields.push({ label: rawGroupLabel, value: chosenText.slice(0, 24) });
      }
    } else if (groupRequired) {
      if (missingRequiredFields.length < MAX_OBSERVED_FIELDS) missingRequiredFields.push(rawGroupLabel);
    } else if (emptyEditableFields.length < 6) {
      emptyEditableFields.push(rawGroupLabel);
    }
  }

  for (const field of scopedInputs) {
    const label = field.label.trim();
    const baseLabel = label.replace(/\s+#\d+$/, '');
    if (!label || seenLabels.has(label) || seenLabels.has(baseLabel) || handledRadioLabels.has(label) || handledRadioLabels.has(baseLabel)) continue;
    seenLabels.add(label);
    const rawVal = (field.currentValue ?? '').trim();
    if (rawVal === 'false') {
      // 未勾选的 checkbox / switch / radio 不计入已填业务字段
      if (field.required && missingRequiredFields.length < MAX_OBSERVED_FIELDS) missingRequiredFields.push(label);
      continue;
    }
    const val = PLACEHOLDER_VALUE_RE.test(rawVal) ? '' : (rawVal === 'true' ? '是' : rawVal);
    if (val) {
      if (filledFields.length < MAX_OBSERVED_FIELDS) filledFields.push({ label, value: val.slice(0, 24) });
    } else if (field.required) {
      if (missingRequiredFields.length < MAX_OBSERVED_FIELDS) missingRequiredFields.push(label);
    } else if (emptyEditableFields.length < 6) {
      emptyEditableFields.push(label);
    }
  }

  return {
    pageLabel: pageLabel.trim().slice(0, 40),
    modalTitle,
    formTitle,
    filledFields,
    missingRequiredFields,
    emptyEditableFields,
    validationErrors,
  };
}

/** 将真实界面观测压缩为面向续接推理的简明上下文（含校验错误、已填字段与缺失必填项）。 */
export function formatUiObservationForContinuation(obs: LiveUiObservation): string {
  const parts: string[] = [];
  const activeFormTitle = obs.modalTitle || obs.formTitle;
  if (activeFormTitle) {
    parts.push(`当前表单：${activeFormTitle}`);
  } else if (obs.pageLabel) {
    parts.push(`当前页面：${obs.pageLabel}`);
  }
  if (obs.validationErrors.length > 0) {
    parts.push(`可见校验提示：${obs.validationErrors.slice(0, MAX_VALIDATION_ERRORS).join('；')}`);
  }
  if (obs.filledFields.length > 0) {
    parts.push(`已填字段：${obs.filledFields.slice(0, 8).map(f => `${f.label}=${f.value}`).join('、')}`);
  }
  if (obs.missingRequiredFields.length > 0) {
    parts.push(`缺失必填项：${obs.missingRequiredFields.slice(0, 8).join('、')}`);
  }
  return parts.join('；');
}

/** 将真实界面观测与执行结果压缩为简洁自然的一段回执，供语音直接播报或写入上下文续聊。 */
export function formatUiDemoResultSummary(obs: LiveUiObservation, outcome: LiveUiOutcome): string {
  const activeFormTitle = obs.modalTitle || obs.formTitle;
  const locationLabel = activeFormTitle
    ? `「${activeFormTitle}」表单`
    : obs.pageLabel
      ? `「${obs.pageLabel}」页面`
      : '当前页面';

  if (outcome.kind === 'error') {
    const detail = (outcome.errorMessage ?? '').trim();
    return detail
      ? `在${locationLabel}操作遇到问题：${detail}。`
      : `在${locationLabel}未能继续自动操作，请核对页面后告诉我下一步。`;
  }

  if (outcome.kind === 'waiting_confirm') {
    const customStatus = (outcome.statusText ?? '').trim();
    if (/未保存/.test(customStatus)) {
      return '当前页面还有未保存的填写内容，已弹出离开确认框。你可以直接说“放弃离开”让我帮你点掉并切换页面，或者说“继续编辑”留在此页。';
    }
    const isDowngradePrompt = Boolean(
      customStatus
      && !/已填好，请核对后点击确认|请核对后点击确认|请按提示操作/.test(customStatus),
    );
    if (isDowngradePrompt) {
      return `在${locationLabel}需要你确认：${customStatus}。`;
    }
    const btn = (outcome.confirmTargetLabel ?? '').trim();
    const filledPart = obs.filledFields.length
      ? `已填入${obs.filledFields.slice(0, 4).map(f => f.label).join('、')}，`
      : '';
    return btn
      ? `${filledPart}已停在${locationLabel}的「${btn}」按钮上，请你核对无误后亲自点击确认，或直接告诉我修改哪一项。`
      : `${filledPart}已在${locationLabel}准备好，请你核对后确认，或告诉我需要修改的内容。`;
  }

  const parts: string[] = [];
  if (activeFormTitle) {
    parts.push(`已打开${locationLabel}`);
  } else if (obs.pageLabel) {
    parts.push(`当前在${locationLabel}`);
  }

  if (obs.validationErrors.length > 0) {
    parts.push(`校验提示：${obs.validationErrors.slice(0, 2).join('；')}`);
  }

  if (obs.filledFields.length > 0) {
    parts.push(`已填：${obs.filledFields.slice(0, 4).map(f => `${f.label}(${f.value})`).join('、')}`);
  }

  const missing = obs.missingRequiredFields.length > 0
    ? obs.missingRequiredFields
    : activeFormTitle
      ? obs.emptyEditableFields.slice(0, 4)
      : [];

  if (missing.length > 0) {
    parts.push(`还缺：${missing.slice(0, 4).join('、')}`);
    parts.push('直接告诉我内容，我边听边帮你填');
  } else if (outcome.assistantMessage?.trim()) {
    const brief = outcome.assistantMessage.replace(/\s+/g, ' ').trim().slice(0, 140);
    if (!parts.length) return brief;
    parts.push(brief);
  } else if (activeFormTitle || obs.filledFields.length > 0) {
    parts.push('如需补充或修改哪一项直接告诉我');
  }

  return parts.join('；').slice(0, 260) || '界面操作已完成，如需继续或修改请直接告诉我。';
}
