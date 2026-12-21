import { findTopmostModal } from '../../../../components/mist/AiGuideOverlay';
import { scanVisibleGuideTargets } from './aiGuide';

export type LiveUiObservation = {
  pageLabel: string;
  modalTitle: string;
  filledFields: Array<{ label: string; value: string }>;
  missingRequiredFields: string[];
  emptyEditableFields: string[];
};

export type LiveUiOutcome = {
  kind: 'completed' | 'waiting_confirm' | 'awaiting_user_input' | 'error';
  confirmTargetLabel?: string;
  errorMessage?: string;
  assistantMessage?: string;
};

function readModalTitle(modal: HTMLElement | null): string {
  if (!modal) return '';
  const heading = modal.querySelector<HTMLElement>('h1, h2, h3, .mist-dialog-h, .mist-dialog-title, [id$="-title"]');
  const text = (heading?.textContent || modal.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  return text.slice(0, 40);
}

/** 扫描当前真实 DOM 状态（页面、顶层弹窗、已填字段、缺失必填项与可填项），为语音/文字人机协作提供真实屏幕回执。 */
export function collectLiveUiObservation(pageLabel = '', root?: HTMLElement | Document | null): LiveUiObservation {
  if (typeof document === 'undefined') {
    return { pageLabel, modalTitle: '', filledFields: [], missingRequiredFields: [], emptyEditableFields: [] };
  }
  const topModal = findTopmostModal(root);
  const modalTitle = readModalTitle(topModal);
  const targets = scanVisibleGuideTargets(root);
  const scopedInputs = targets.filter(
    t => t.kind === 'input' && !t.key.startsWith('nav.') && !t.disabled && (!topModal || t.inModal),
  );

  const filledFields: Array<{ label: string; value: string }> = [];
  const missingRequiredFields: string[] = [];
  const emptyEditableFields: string[] = [];
  const seenLabels = new Set<string>();

  for (const field of scopedInputs) {
    const label = field.label.trim();
    if (!label || seenLabels.has(label)) continue;
    seenLabels.add(label);
    const val = (field.currentValue ?? '').trim();
    if (val) {
      if (filledFields.length < 6) filledFields.push({ label, value: val.slice(0, 24) });
    } else if (field.required) {
      if (missingRequiredFields.length < 6) missingRequiredFields.push(label);
    } else if (emptyEditableFields.length < 6) {
      emptyEditableFields.push(label);
    }
  }

  return {
    pageLabel: pageLabel.trim().slice(0, 40),
    modalTitle,
    filledFields,
    missingRequiredFields,
    emptyEditableFields,
  };
}

/** 将真实界面观测与执行结果压缩为简洁自然的一段回执，供语音直接播报或写入上下文续聊。 */
export function formatUiDemoResultSummary(obs: LiveUiObservation, outcome: LiveUiOutcome): string {
  const locationLabel = obs.modalTitle
    ? `「${obs.modalTitle}」表单`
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
    const btn = (outcome.confirmTargetLabel ?? '').trim();
    const filledPart = obs.filledFields.length
      ? `已填入${obs.filledFields.slice(0, 4).map(f => `${f.label}`).join('、')}，`
      : '';
    return btn
      ? `${filledPart}已停在${locationLabel}的「${btn}」按钮上，请你核对无误后亲自点击确认，或直接告诉我修改哪一项。`
      : `${filledPart}已在${locationLabel}准备好，请你核对后确认，或告诉我需要修改的内容。`;
  }

  const parts: string[] = [];
  if (obs.modalTitle) {
    parts.push(`已打开${locationLabel}`);
  } else if (obs.pageLabel) {
    parts.push(`当前在${locationLabel}`);
  }

  if (obs.filledFields.length > 0) {
    parts.push(`已填：${obs.filledFields.slice(0, 4).map(f => `${f.label}(${f.value})`).join('、')}`);
  }

  const missing = obs.missingRequiredFields.length > 0
    ? obs.missingRequiredFields
    : obs.modalTitle
      ? obs.emptyEditableFields.slice(0, 4)
      : [];

  if (missing.length > 0) {
    parts.push(`还缺：${missing.slice(0, 4).join('、')}`);
    parts.push('直接告诉我内容，我边听边帮你填');
  } else if (outcome.assistantMessage?.trim()) {
    const brief = outcome.assistantMessage.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!parts.length) return brief;
    parts.push(brief);
  } else if (obs.modalTitle || obs.filledFields.length > 0) {
    parts.push('如需补充或修改哪一项直接告诉我');
  }

  return parts.join('；').slice(0, 260) || '界面操作已完成，如需继续或修改请直接告诉我。';
}
