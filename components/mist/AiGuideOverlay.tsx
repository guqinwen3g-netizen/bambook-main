import React from 'react';
import { X } from 'lucide-react';
import { ui, uiText } from '../../services/interfaceLanguage';
import { Portal } from './overlays';
import { Button, IconButton } from './primitives';
import {
  FLOATING_DROPDOWN_SELECTOR,
  hasVisibleFloatingDropdown,
  hasVisibleTooltip,
  isFloatingRoleOverlay,
  isOverlayNodeVisible,
  useMistPortalTarget,
} from './shell';

export {
  FLOATING_DROPDOWN_SELECTOR,
  hasVisibleFloatingDropdown,
  hasVisibleTooltip,
  isFloatingRoleOverlay,
  isOverlayNodeVisible,
};

export type AiGuideAction = 'highlight' | 'navigate' | 'click' | 'fill' | 'select' | 'confirm_gate';

export type UiAgentOverlayStatus =
  | 'idle'
  | 'running'
  | 'continuing'
  | 'paused'
  | 'waiting_confirm'
  | 'completed'
  | 'taken_over'
  | 'error';

export type AiGuideStep = {
  target: string;
  title: string;
  tip: string;
  /** 可选：该步骤所属的目标视图，支持跨页工作流自动定位与等待挂载。 */
  view?: string;
  /** 可选：该步骤是否预期出现在模态弹窗/抽屉内。 */
  inModal?: boolean;
  /** 可选：UI-Agent 受控动作类型；省略或为 highlight 时保持原有只读引导。 */
  action?: AiGuideAction;
  /** 可选：fill / select 的目标值，或 navigate 的目标视图。 */
  value?: string;
  /** 可选：显式要求在执行前停顿，交由用户本人核对确认。 */
  requiresConfirm?: boolean;
  /** 可选：该步（如 navigate / 安全开窗 click）完成后等待新页面/弹窗挂载并请求续接填表。 */
  continueAfterMount?: boolean;
};

export type AiGuideRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type AiGuideCardPlacement = 'bottom' | 'top' | 'right' | 'left';

export type AiGuideCardPosition = {
  left: number;
  top: number;
  placement: AiGuideCardPlacement;
};

export type AiGuideOverlayProps = {
  steps: readonly AiGuideStep[];
  activeIndex: number;
  onStepChange: (index: number) => void;
  onClose: () => void;
  /** 浮卡头部可选上下文续接提示（如「已进入「新建订单」· 继续引导」）。 */
  contextBanner?: string;
  /** 为 true 时允许等待新视图或异步目标挂载，不立即因暂时缺席而销毁引导。 */
  awaitingTarget?: boolean;
  /** 可选：当前所在页面/分区视图标识（支持 view:section），用于切页等待时识别并抑制旧页残留气泡。 */
  currentView?: string;
  /** 可选：由宿主注入的统一视图归一化函数（如 `normalizeGuideView`），确保别名与 `view:section` 对比遵循单一真源。 */
  normalizeView?: (view: string) => string;
  /** 为 true 时在跨页/加载过渡期间保持引导存活，除非用户主动点结束或按 Esc。 */
  keepAliveOnMissing?: boolean;
  /** 用户真实点击高亮目标后自动推进的过渡延迟（毫秒），默认 220ms。 */
  advanceDelayMs?: number;
  /** 推进到下一步或切页后等待异步渲染目标出现的最长时间（毫秒），默认 2500ms。 */
  waitTimeoutMs?: number;
  /** 是否处于 UI-Agent 协同执行模式。 */
  agentMode?: boolean;
  /** UI-Agent 当前状态。 */
  agentStatus?: UiAgentOverlayStatus;
  /** UI-Agent 顶部状态条极短提示文案。 */
  agentStatusText?: string;
  /** 暂停协同执行回调。 */
  onPauseAgent?: () => void;
  /** 继续协同执行回调。 */
  onResumeAgent?: () => void;
  /** 立即接管（停止执行并保留已填表单值）回调。 */
  onTakeoverAgent?: () => void;
  /** confirm_gate / highlight 模式下用户亲自操作目标后的推进回调。 */
  onConfirmGateComplete?: () => void;
  /** error 状态下点击「重试」回调。 */
  onRetryAgent?: () => void;
};

export const AI_GUIDE_REVEAL_EVENT = 'mist:ai-guide-reveal';
const SPOTLIGHT_PAD = 6;
const CARD_GAP = 14;
const VIEWPORT_MARGIN = 12;
const DEFAULT_CARD_SIZE = { width: 320, height: 168 };
const CAPSULE_SAFE_WIDTH = 172;
const CAPSULE_SAFE_HEIGHT = 84;
const NAV_REVEAL_MID_MS = 220;
const NAV_REVEAL_SETTLE_MS = 480;
const DISALLOWED_GUIDE_KEY_RE = /(?:^|\.)(?:manual|empty-manual|ask|assistant|help)(?:$|\.)/i;
const ALLOWED_BUSINESS_GUIDE_KEYS = new Set(['order-source.manual']);
const MODAL_RELAY_MAX_STEPS = 6;

function isDisallowedGuideKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (!normalized || ALLOWED_BUSINESS_GUIDE_KEYS.has(normalized)) return false;
  return DISALLOWED_GUIDE_KEY_RE.test(normalized);
}

type ModalGuidePreset = {
  key: string;
  title: string;
  tip: string;
};

const MODAL_GUIDE_PRESETS: readonly ModalGuidePreset[] = [
  { key: 'order-source.manual', title: '手工新建订单', tip: '进入建单向导，逐项填写客户与订单明细。' },
  { key: 'order-source.quotation', title: '从报价转单', tip: '挑选客户已接受的报价，一键生成订单草稿。' },
  { key: 'order-import.template', title: '下载标准模板', tip: '先下载标准表格模板，按列填好订单明细。' },
  { key: 'order-import.upload', title: '上传订单明细表', tip: '点击或拖入填好的 .xlsx / .csv 文件校验。' },
  { key: 'order-import.submit', title: '开始导入订单', tip: '确认无校验错误后点击，一键生成草稿订单。' },
];

const MODAL_PRESET_BY_KEY = new Map(MODAL_GUIDE_PRESETS.map((item, order) => [item.key, { ...item, order }]));

function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/g;
const LATIN_CHAR_RE = /[A-Za-z]/g;

function isLatinDominant(text: string): boolean {
  const latinMatches = text.match(LATIN_CHAR_RE);
  if (!latinMatches || latinMatches.length < 3) return false;
  const cjkMatches = text.match(CJK_CHAR_RE);
  return latinMatches.length > (cjkMatches ? cjkMatches.length : 0);
}

function collapseGuideText(raw: string | null | undefined, maxLen: number, latinMaxLen?: number): string {
  const cleaned = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const latin = isLatinDominant(cleaned);
  const limit = latin ? (latinMaxLen ?? Math.max(maxLen, Math.round(maxLen * 2.2))) : maxLen;
  if (cleaned.length <= limit) return cleaned;
  if (latin) {
    const budget = Math.max(1, limit - 1);
    const slice = cleaned.slice(0, budget);
    if (/^\s/.test(cleaned.slice(budget))) {
      const trimmed = slice.trimEnd().replace(/[,:;.\-]+$/, '').trimEnd();
      return trimmed ? `${trimmed}…` : `${slice.trimEnd()}…`;
    }
    const lastSpace = slice.lastIndexOf(' ');
    const cut = lastSpace >= Math.floor(budget * 0.4) ? slice.slice(0, lastSpace) : slice;
    const trimmed = cut.trimEnd().replace(/[,:;.\-]+$/, '').trimEnd();
    return `${trimmed || slice.trimEnd()}…`;
  }
  return cleaned.slice(0, limit);
}

function rectsOverlap(a: AiGuideRect, b: AiGuideRect): boolean {
  return (
    a.left < b.left + b.width
    && a.left + a.width > b.left
    && a.top < b.top + b.height
    && a.top + a.height > b.top
  );
}

function resolveSpotlightElement(el: HTMLElement): HTMLElement {
  const tag = el.tagName.toLowerCase();
  if (tag === 'input') {
    const toggleWrap = el.closest<HTMLElement>('.mist-check, .mist-switch, .mist-slider');
    if (toggleWrap) return toggleWrap;
  }
  if (el.classList.contains('mist-select-native')) {
    const selectWrap = el.closest<HTMLElement>('.mist-select-field, .mist-select');
    if (selectWrap) return selectWrap;
  }
  return el;
}

function isOverlaidNativeControl(node: HTMLElement, el: HTMLElement): boolean {
  if (node !== el) return false;
  return Boolean(
    el.closest('.mist-select-native, .mist-switch, .mist-check, .mist-slider, .mist-slider-input')
    && (
      el.classList.contains('mist-select-native')
      || el.classList.contains('mist-slider-input')
      || el.tagName.toLowerCase() === 'input'
    ),
  );
}

function isGuideIgnored(el: HTMLElement): boolean {
  return Boolean(el.closest('[data-ai-guide-ignore="true"]'));
}

function hasVisiblePageDropdown(): boolean {
  return hasVisibleFloatingDropdown('.mist-guide-card, .mist-ui-agent-bar');
}

/** 判定引导目标元素在当前 DOM 与视口布局下是否真实可见。 */
export function isGuideElementVisible(el: HTMLElement | null, root?: HTMLElement | Document | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest('[hidden], [inert]')) return false;
  const stopNode = root instanceof HTMLElement ? root.parentElement : null;
  for (let node: HTMLElement | null = el; node && node !== stopNode; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    const overlaidNativeControl = isOverlaidNativeControl(node, el);
    if (style.display === 'none' || style.visibility === 'hidden' || (!overlaidNativeControl && style.opacity === '0')) return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) return true;
  const visualEl = resolveSpotlightElement(el);
  if (visualEl !== el) {
    const visualRect = visualEl.getBoundingClientRect();
    return visualRect.width > 0 && visualRect.height > 0;
  }
  return false;
}

function isModalContainerOpen(el: HTMLElement, root?: HTMLElement | Document | null): boolean {
  if (!el.isConnected || el.closest('[hidden], [inert]')) return false;
  const stopNode = root instanceof HTMLElement ? root.parentElement : null;
  for (let node: HTMLElement | null = el; node && node !== stopNode; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    const overlaidNativeControl = isOverlaidNativeControl(node, el);
    if (style.display === 'none' || style.visibility === 'hidden' || (!overlaidNativeControl && style.opacity === '0')) return false;
  }
  return true;
}

/** 检测当前顶层打开的阻塞式模态弹窗或业务抽屉（排除非阻塞 AI 浮窗 aria-modal="false"）。 */
export function findTopmostModal(root?: HTMLElement | Document | null): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const scope: ParentNode = root ?? document.querySelector('.mist-root') ?? document;
  const dialogs = Array.from(scope.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'))
    .filter(node => isModalContainerOpen(node, root));
  return dialogs.length ? dialogs[dialogs.length - 1] : null;
}

const FIELD_TARGET_PREFIX = 'field:';
const FIELD_QUERY_SELECTOR = 'input:not([type="hidden"]), textarea, select, [role="combobox"], [role="switch"], [role="checkbox"], [role="radio"], [role="tab"], [role="option"], [role="menuitem"], [role="menuitemradio"], [role="row"][data-clickable="true"], button, [role="button"], a[href]';
const REACT_AUTO_ID_RE = /^(?::[a-z0-9]+:|«[a-z0-9]+»|_r_[a-z0-9]+_)(?:-[a-z0-9_-]+)?$/i;
const REQUIRED_ASTERISK_RE = /^[*＊]+$/;
const WRAPPING_LABEL_NOISE_SELECTOR = 'input, textarea, select, button, [role="combobox"], [role="listbox"], .mist-select-value, .mist-field-hint, .mist-field-error, [aria-hidden="true"]';

function isReactAutoGeneratedId(id: string | null | undefined): boolean {
  const trimmed = (id ?? '').trim();
  return Boolean(trimmed && REACT_AUTO_ID_RE.test(trimmed));
}

function cleanGuideLabelText(raw: string | null | undefined): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().replace(/[*＊:：]+$/, '').trim();
}

function readCleanLabelNodeText(labelNode: HTMLElement, excludeEl?: HTMLElement): string {
  const innerFieldLabel = labelNode.querySelector<HTMLElement>('.mist-field-label, .mist-label');
  if (innerFieldLabel && (!excludeEl || !innerFieldLabel.contains(excludeEl))) {
    const fieldClone = innerFieldLabel.cloneNode(true) as HTMLElement;
    for (const em of fieldClone.querySelectorAll('em')) {
      if (REQUIRED_ASTERISK_RE.test((em.textContent ?? '').trim())) em.remove();
    }
    const text = cleanGuideLabelText(fieldClone.textContent);
    if (text) return text;
  }
  const clone = labelNode.cloneNode(true) as HTMLElement;
  for (const child of clone.querySelectorAll(WRAPPING_LABEL_NOISE_SELECTOR)) {
    child.remove();
  }
  for (const em of clone.querySelectorAll('em')) {
    if (REQUIRED_ASTERISK_RE.test((em.textContent ?? '').trim())) em.remove();
  }
  return cleanGuideLabelText(clone.textContent);
}

function readDirectFieldLabel(fieldWrap: Element, excludeEl: HTMLElement): string {
  const direct = Array.from(fieldWrap.children).find(
    (child): child is HTMLElement => child instanceof HTMLElement && (child.classList.contains('mist-field-label') || child.classList.contains('mist-label')),
  );
  const fieldLabel = direct ?? fieldWrap.querySelector<HTMLElement>('.mist-field-label, .mist-label');
  if (fieldLabel && !fieldLabel.contains(excludeEl)) {
    const text = readCleanLabelNodeText(fieldLabel, excludeEl);
    if (text) return text;
  }
  const nonWrappingLabel = fieldWrap.querySelector<HTMLElement>('label');
  if (nonWrappingLabel && !nonWrappingLabel.contains(excludeEl)) {
    const text = readCleanLabelNodeText(nonWrappingLabel, excludeEl);
    if (text) return text;
  }
  return '';
}

function slugifyFieldToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s/\\|:,;()（）[\]【】{}<>!?！？'"`~@#$%^&*+=]+/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fff._-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 64);
}

/** 读取表单控件或按钮的人类可读语义标签（统一支持 data-ai-guide-label / aria-label / aria-labelledby / label[for] / .mist-field-label / 去噪 wrapping label / placeholder / 文本）。 */
export function readGuideElementLabel(el: HTMLElement): string {
  const explicit = cleanGuideLabelText(el.dataset.aiGuideLabel || el.getAttribute('aria-label'));
  if (explicit) return explicit;

  const labelledBy = el.getAttribute('aria-labelledby')?.trim();
  if (labelledBy && typeof document !== 'undefined') {
    const parts = labelledBy
      .split(/\s+/)
      .map(id => {
        const node = id ? document.getElementById(id) : null;
        return node ? readCleanLabelNodeText(node, el) : '';
      })
      .filter(Boolean);
    if (parts.length) return parts.join(' ');
  }

  if (el.id && typeof document !== 'undefined') {
    const linked = document.querySelector<HTMLLabelElement>(`label[for="${escapeAttrValue(el.id)}"]`);
    if (linked) {
      const linkedText = readCleanLabelNodeText(linked, el);
      if (linkedText) return linkedText;
    }
  }

  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  // 单选卡片 / 页签 / 邮件列表项 / 浮动菜单项本身携带独立业务选项文案，优先读取自身文本，避免被外层容器或组名覆盖
  if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && (role === 'radio' || role === 'tab' || role === 'option' || role === 'menuitem' || role === 'menuitemradio')) {
    const ownText = cleanGuideLabelText(el.textContent);
    if (ownText) return ownText;
  }

  const wrappingLabel = el.closest('label');
  const fieldWrap = el.closest('.mist-field, .mist-form-row, [data-field]');

  // 嵌套在 .mist-field[role="group"] 内的独立 Checkbox / Switch 标签比外层组标题更具体，优先读取内层 wrapping label
  if (wrappingLabel && fieldWrap && wrappingLabel !== fieldWrap && fieldWrap.contains(wrappingLabel)) {
    const innerWrapText = readCleanLabelNodeText(wrappingLabel, el);
    if (innerWrapText) return innerWrapText;
  }

  if (fieldWrap) {
    const fieldLabelText = readDirectFieldLabel(fieldWrap, el);
    if (fieldLabelText) return fieldLabelText;
  }

  if (wrappingLabel) {
    const wrapText = readCleanLabelNodeText(wrappingLabel, el);
    if (wrapText) return wrapText;
  }

  const placeholder = el.getAttribute('placeholder')?.trim();
  if (placeholder) return placeholder;

  if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
    const text = el.textContent?.replace(/\s+/g, ' ').trim();
    if (text) return text;
  }

  const title = el.getAttribute('title')?.trim();
  if (title) return title;

  const name = el.getAttribute('name')?.trim();
  if (name) return name;

  const id = el.id?.trim();
  return id && !isReactAutoGeneratedId(id) ? id : '';
}

/** 为无 data-ai-guide 的真实表单控件/主操作按钮生成稳定语义键 field:<name|id|slug>（自动跳过 React useId 动态 ID）。 */
export function computeFieldGuideKey(el: HTMLElement): string {
  const name = el.getAttribute('name')?.trim();
  if (name) {
    const slug = slugifyFieldToken(name);
    if (slug) return `${FIELD_TARGET_PREFIX}${slug}`;
  }
  const id = el.id?.trim();
  if (id && !isReactAutoGeneratedId(id)) {
    const slug = slugifyFieldToken(id);
    if (slug) return `${FIELD_TARGET_PREFIX}${slug}`;
  }
  const label = readGuideElementLabel(el);
  if (label) {
    const slug = slugifyFieldToken(label);
    if (slug) return `${FIELD_TARGET_PREFIX}${slug}`;
  }
  return '';
}

/**
 * 双向目标定位器：同时支持 `[data-ai-guide="..."]` 与 `field:<name|id|slug>` 定位。
 * 若存在顶层阻塞式模态弹窗，优先在弹窗内查找可见匹配元素；当开启 `strictTopModal`（UI-Agent 模式）且目标非 `nav.` 时，拒绝穿透点击底层被遮挡元素。
 */
export function resolveGuideElement(
  targetKey: string,
  root?: HTMLElement | Document | null,
  options?: { strictTopModal?: boolean },
): HTMLElement | null {
  const key = targetKey.trim();
  if (!key || typeof document === 'undefined') return null;
  const scope: ParentNode = root ?? document.querySelector('.mist-root') ?? document;
  const topModal = scope instanceof HTMLElement && scope.matches('[role="dialog"][aria-modal="true"]')
    ? null
    : findTopmostModal(root);
  const blockBehindModal = Boolean(options?.strictTopModal && topModal && !key.startsWith('nav.'));

  const findDataGuideIn = (container: ParentNode, visRoot: HTMLElement | Document | null | undefined): HTMLElement | null => {
    const nodes = container.querySelectorAll<HTMLElement>(`[data-ai-guide="${escapeAttrValue(key)}"]`);
    for (const node of nodes) {
      if (isGuideElementVisible(node, visRoot)) return node;
    }
    return null;
  };

  if (!key.startsWith(FIELD_TARGET_PREFIX)) {
    if (topModal) {
      const inModal = findDataGuideIn(topModal, topModal);
      if (inModal) return inModal;
      if (blockBehindModal) return null;
    }
    return findDataGuideIn(scope, root);
  }

  const findOpenFloatingMenus = (): HTMLElement[] => {
    if (typeof document === 'undefined') return [];
    const menus = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]')).filter(menu => {
      if (isGuideIgnored(menu) || menu.closest('.mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) return false;
      if (!isGuideElementVisible(menu, document)) return false;
      if (topModal) {
        if (topModal.contains(menu)) return true;
        const owner = menu.dataset.mistOwner;
        if (owner) return owner === topModal.id;
        // 挂在 Portal（非被遮挡的主画布内）且当前打开的浮动菜单允许定位
        return !menu.closest('.mist-canvas, .mist-side');
      }
      return true;
    });
    return menus;
  };

  // 先尝试在顶层弹窗或当前打开的 Portal 浮动菜单内定位直接挂载了 data-ai-guide="field:..." 的情况
  if (topModal) {
    const directInModal = findDataGuideIn(topModal, topModal);
    if (directInModal) return directInModal;
  } else {
    const direct = findDataGuideIn(scope, root);
    if (direct) return direct;
  }

  const rawTokenFull = key.slice(FIELD_TARGET_PREFIX.length).trim();
  if (!rawTokenFull) return null;
  const indexedMatch = /^(.+?)#(\d{1,3})$/.exec(rawTokenFull);
  const rawToken = indexedMatch ? indexedMatch[1].trim() : rawTokenFull;
  const occurrenceIndex = indexedMatch ? Math.max(1, Number(indexedMatch[2])) : 1;
  if (!rawToken) return null;
  const baseKey = `${FIELD_TARGET_PREFIX}${rawToken}`;
  const normalizedTarget = `${FIELD_TARGET_PREFIX}${slugifyFieldToken(rawToken)}`;

  const findFieldIn = (container: ParentNode, visRoot: HTMLElement | Document | null | undefined): HTMLElement | null => {
    // 1. 优先精确命中 name 或 id 属性（使用 [id="..."] 避免含小数点如 101-775.00 或数字开头的语义键触发 CSS #id SyntaxError）
    const byNameOrId = Array.from(
      container.querySelectorAll<HTMLElement>(
        `[name="${escapeAttrValue(rawToken)}"], [id="${escapeAttrValue(rawToken)}"]`,
      ),
    ).filter(node => isGuideElementVisible(node, visRoot) && !isGuideIgnored(node) && !node.closest('.mist-guide-card, .mist-ui-agent-bar, .mist-ai-float'));
    if (byNameOrId.length >= occurrenceIndex) {
      return byNameOrId[occurrenceIndex - 1];
    }

    // 2. 遍历可见表单控件与操作按钮，按 computeFieldGuideKey 稳定反查（支持 #2/#3 多行同名字段序号）
    const candidates = container.querySelectorAll<HTMLElement>(FIELD_QUERY_SELECTOR);
    let matchedCount = 0;
    for (const node of candidates) {
      if (!isGuideElementVisible(node, visRoot) || isGuideIgnored(node)) continue;
      if (node.closest('.mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) continue;
      const computed = computeFieldGuideKey(node);
      if (computed && (computed === baseKey || computed === normalizedTarget)) {
        matchedCount += 1;
        if (matchedCount === occurrenceIndex) return node;
      }
    }
    return null;
  };

  // 若存在当前打开的浮动 Portal 菜单（如 ActionMenu / Dropdown / 组织菜单），优先在其内部匹配菜单项
  const openMenus = findOpenFloatingMenus();
  for (let i = openMenus.length - 1; i >= 0; i -= 1) {
    const inMenu = findFieldIn(openMenus[i], document);
    if (inMenu) return inMenu;
  }

  // 若 scope 不是弹窗本身且当前打开了顶层模态弹窗，优先定位弹窗内字段；strictTopModal 下不穿透底层
  if (topModal) {
    const inModal = findFieldIn(topModal, topModal);
    if (inModal) return inModal;
    if (blockBehindModal) return null;
    const directOutside = findDataGuideIn(scope, root);
    if (directOutside) return directOutside;
  }

  return findFieldIn(scope, root);
}

/** 在指定容器（默认 .mist-root 或 document）内查找首个可见的目标元素（兼容 [data-ai-guide] 与 field:）。 */
export function findVisibleGuideElement(
  targetKey: string,
  root?: HTMLElement | Document | null,
  options?: { strictTopModal?: boolean },
): HTMLElement | null {
  return resolveGuideElement(targetKey, root, options);
}

function isDisabledByFieldset(node: HTMLElement): boolean {
  let fieldset = node.closest('fieldset[disabled]');
  while (fieldset) {
    const firstLegend = Array.from(fieldset.children).find(child => child.tagName === 'LEGEND');
    if (firstLegend && firstLegend.contains(node)) {
      fieldset = fieldset.parentElement?.closest('fieldset[disabled]') ?? null;
      continue;
    }
    return true;
  }
  return false;
}

function buildModalRelaySteps(modal: HTMLElement): AiGuideStep[] {
  const nodes = modal.querySelectorAll<HTMLElement>('[data-ai-guide]');
  const found: Array<{ key: string; node: HTMLElement; disabled: boolean; disabledReason: string; presetOrder: number }> = [];
  const seen = new Set<string>();

  for (const node of nodes) {
    const key = (node.dataset.aiGuide ?? '').trim();
    if (!key || seen.has(key) || isDisallowedGuideKey(key)) continue;
    if (!isGuideElementVisible(node, modal)) continue;
    seen.add(key);
    const disabled =
      (node as HTMLButtonElement).disabled === true
      || node.getAttribute('aria-disabled') === 'true'
      || node.hasAttribute('data-disabled')
      || isDisabledByFieldset(node);
    const disabledReason = disabled
      ? collapseGuideText(
          node.dataset.aiGuideDisabledReason
            || node.getAttribute('title')
            || node.getAttribute('aria-description')
            || '',
          36,
          120,
        )
      : '';
    const preset = MODAL_PRESET_BY_KEY.get(key);
    found.push({
      key,
      node,
      disabled,
      disabledReason,
      presetOrder: preset ? preset.order : Number.MAX_SAFE_INTEGER,
    });
  }

  if (!found.length) return [];

  found.sort((a, b) => {
    if (a.presetOrder !== b.presetOrder) return a.presetOrder - b.presetOrder;
    if (a.disabled !== b.disabled) return a.disabled ? 1 : -1;
    return 0;
  });

  return found.slice(0, MODAL_RELAY_MAX_STEPS).map(item => {
    const preset = MODAL_PRESET_BY_KEY.get(item.key);
    const rawLabel = collapseGuideText(
      item.node.dataset.aiGuideLabel
        || item.node.getAttribute('aria-label')
        || item.node.textContent
        || item.node.getAttribute('title')
        || item.key,
      14,
      56,
    ) || item.key;
    const title = preset ? uiText(preset.title) : rawLabel;
    const tip = item.disabled && item.disabledReason
      ? item.disabledReason
      : preset
        ? uiText(preset.tip)
        : uiText('点击此处继续完成当前弹窗操作。');
    return { target: item.key, title, tip, inModal: true };
  });
}

type GuideViewport = { width: number; height: number; offsetLeft?: number; offsetTop?: number };

function readGuideViewport(): { width: number; height: number; offsetLeft: number; offsetTop: number } {
  if (typeof window === 'undefined') return { width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 };
  const vv = window.visualViewport;
  const width = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : (window.innerWidth || 1280);
  const height = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : (window.innerHeight || 800);
  const offsetLeft = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
  const offsetTop = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
  return { width, height, offsetLeft, offsetTop };
}

function defaultCapsuleSafeRect(viewport: GuideViewport): AiGuideRect | null {
  if (viewport.width < 320 || viewport.height < 360) return null;
  const offsetLeft = viewport.offsetLeft ?? 0;
  const offsetTop = viewport.offsetTop ?? 0;
  const width = viewport.width < 480 ? Math.min(148, Math.round(viewport.width * 0.42)) : CAPSULE_SAFE_WIDTH;
  const height = viewport.width < 480 ? 68 : CAPSULE_SAFE_HEIGHT;
  return {
    left: offsetLeft + viewport.width - width,
    top: offsetTop + viewport.height - height,
    width,
    height,
  };
}

function collectAvoidRects(
  root: HTMLElement | Document,
  viewport: GuideViewport,
): AiGuideRect[] {
  const rects: AiGuideRect[] = [];
  const capsuleSafe = defaultCapsuleSafeRect(viewport);
  if (capsuleSafe) {
    rects.push(capsuleSafe);
  }
  const selector = '.mist-ai-capsule, .mist-ai-float, .mist-ui-agent-bar, .mist-form-dock:not(:empty), .mist-ai-takeover-dock, .mist-shell-notices:not(:empty)';
  const seen = new Set<HTMLElement>();
  const primaryScope: ParentNode = root instanceof HTMLElement ? root : document;
  const scopes: Array<{ parent: ParentNode; visRoot: HTMLElement | Document }> = [
    { parent: primaryScope, visRoot: root },
  ];
  if (typeof document !== 'undefined' && primaryScope !== document) {
    scopes.push({ parent: document, visRoot: document });
  }
  for (const { parent, visRoot } of scopes) {
    const floatingNodes = parent.querySelectorAll<HTMLElement>(selector);
    for (const node of floatingNodes) {
      if (seen.has(node)) continue;
      seen.add(node);
      if (!isGuideElementVisible(node, visRoot)) continue;
      const r = node.getBoundingClientRect();
      rects.push({
        left: Math.max(0, r.left - 10),
        top: Math.max(0, r.top - 10),
        width: r.width + 20,
        height: r.height + 20,
      });
    }
  }
  return rects;
}

/** 计算指引浮卡相对于高亮框的避让位置，优先 bottom → top → right → left，并自动避让右下角小竹胶囊安全区。 */
export function computeGuideCardPosition(
  spotlight: AiGuideRect,
  card: { width: number; height: number },
  viewport: GuideViewport,
  avoidRects?: readonly AiGuideRect[],
): AiGuideCardPosition {
  const offsetLeft = viewport.offsetLeft ?? 0;
  const offsetTop = viewport.offsetTop ?? 0;
  const minLeft = offsetLeft + VIEWPORT_MARGIN;
  const minTop = offsetTop + VIEWPORT_MARGIN;
  const maxLeft = Math.max(minLeft, offsetLeft + viewport.width - card.width - VIEWPORT_MARGIN);
  const maxTop = Math.max(minTop, offsetTop + viewport.height - card.height - VIEWPORT_MARGIN);
  const centerLeft = clamp(spotlight.left + spotlight.width / 2 - card.width / 2, minLeft, maxLeft);
  const centerTop = clamp(spotlight.top + spotlight.height / 2 - card.height / 2, minTop, maxTop);

  const defaultCapsule = defaultCapsuleSafeRect(viewport);
  const effectiveAvoid: readonly AiGuideRect[] = avoidRects !== undefined
    ? avoidRects
    : defaultCapsule
      ? [defaultCapsule]
      : [];

  const isClear = (left: number, top: number) => {
    if (!effectiveAvoid.length) return true;
    const candidateRect: AiGuideRect = { left, top, width: card.width, height: card.height };
    return !effectiveAvoid.some(zone => rectsOverlap(candidateRect, zone));
  };

  const candidates: Array<AiGuideCardPosition & { fits: boolean; clear: boolean; clearance: number }> = [
    {
      placement: 'bottom',
      left: centerLeft,
      top: spotlight.top + spotlight.height + CARD_GAP,
      fits: spotlight.top + spotlight.height + CARD_GAP + card.height <= offsetTop + viewport.height - VIEWPORT_MARGIN,
      clear: isClear(centerLeft, spotlight.top + spotlight.height + CARD_GAP),
      clearance: offsetTop + viewport.height - VIEWPORT_MARGIN - (spotlight.top + spotlight.height + CARD_GAP),
    },
    {
      placement: 'top',
      left: centerLeft,
      top: spotlight.top - card.height - CARD_GAP,
      fits: spotlight.top - card.height - CARD_GAP >= minTop,
      clear: isClear(centerLeft, spotlight.top - card.height - CARD_GAP),
      clearance: spotlight.top - CARD_GAP - minTop,
    },
    {
      placement: 'right',
      left: spotlight.left + spotlight.width + CARD_GAP,
      top: centerTop,
      fits: spotlight.left + spotlight.width + CARD_GAP + card.width <= offsetLeft + viewport.width - VIEWPORT_MARGIN,
      clear: isClear(spotlight.left + spotlight.width + CARD_GAP, centerTop),
      clearance: offsetLeft + viewport.width - VIEWPORT_MARGIN - (spotlight.left + spotlight.width + CARD_GAP),
    },
    {
      placement: 'left',
      left: spotlight.left - card.width - CARD_GAP,
      top: centerTop,
      fits: spotlight.left - card.width - CARD_GAP >= minLeft,
      clear: isClear(spotlight.left - card.width - CARD_GAP, centerTop),
      clearance: spotlight.left - CARD_GAP - minLeft,
    },
  ];

  // 1. 优先选既完整落在视口内、又不压住右下角胶囊/浮窗的方位
  const exactClear = candidates.find(candidate => candidate.fits && candidate.clear);
  if (exactClear) return { left: exactClear.left, top: exactClear.top, placement: exactClear.placement };

  // 2. 若某拟合方位仅轻微擦边安全区，尝试沿次轴平移避让
  for (const candidate of candidates) {
    if (!candidate.fits || !effectiveAvoid.length) continue;
    const hit = effectiveAvoid.find(zone =>
      rectsOverlap({ left: candidate.left, top: candidate.top, width: card.width, height: card.height }, zone),
    );
    if (!hit) continue;
    if (candidate.placement === 'bottom' || candidate.placement === 'top') {
      const shiftedLeft = clamp(hit.left - card.width - CARD_GAP, minLeft, maxLeft);
      if (isClear(shiftedLeft, candidate.top)) {
        return { left: shiftedLeft, top: candidate.top, placement: candidate.placement };
      }
    } else {
      const shiftedTop = clamp(hit.top - card.height - CARD_GAP, minTop, maxTop);
      if (isClear(candidate.left, shiftedTop)) {
        return { left: candidate.left, top: shiftedTop, placement: candidate.placement };
      }
    }
  }

  // 3. 退而求其次：选完整落在视口内的方位
  const exact = candidates.find(candidate => candidate.fits);
  if (exact) return { left: exact.left, top: exact.top, placement: exact.placement };

  // 4. 窄屏兜底：按净空最大方位裁入视口，尽量向上/向左避让右下安全区
  const best = [...candidates].sort((a, b) => b.clearance - a.clearance)[0];
  let left = clamp(best.left, minLeft, maxLeft);
  let top = clamp(best.top, minTop, maxTop);
  if (!isClear(left, top) && effectiveAvoid.length) {
    const hit = effectiveAvoid.find(zone => rectsOverlap({ left, top, width: card.width, height: card.height }, zone));
    if (hit) {
      const nudgedTop = clamp(hit.top - card.height - CARD_GAP, minTop, maxTop);
      if (isClear(left, nudgedTop)) top = nudgedTop;
      else {
        const nudgedLeft = clamp(hit.left - card.width - CARD_GAP, minLeft, maxLeft);
        if (isClear(nudgedLeft, top)) left = nudgedLeft;
      }
    }
  }
  return { placement: best.placement, left, top };
}

function findNextVisibleIndex(
  steps: readonly AiGuideStep[],
  fromIndex: number,
  root: HTMLElement | Document | null,
): number {
  for (let i = Math.max(0, fromIndex); i < steps.length; i++) {
    if (findVisibleGuideElement(steps[i].target, root)) return i;
  }
  return -1;
}

function resolveSpotlightRadius(el: HTMLElement): number {
  const raw = Number.parseFloat(window.getComputedStyle(el).borderTopLeftRadius || '');
  if (!Number.isFinite(raw) || raw <= 2) return 10;
  if (raw >= 999) return 999;
  return Math.min(32, Math.round(raw) + SPOTLIGHT_PAD);
}

type ModalRelayState = {
  modal: HTMLElement;
  steps: AiGuideStep[];
  activeIndex: number;
};

function normalizeOverlayView(view?: string, normalizeView?: (view: string) => string): string {
  const trimmed = (view ?? '').trim();
  if (!trimmed) return '';
  if (normalizeView) return normalizeView(trimmed);
  if (trimmed.includes('://')) return '';
  const lower = trimmed.toLowerCase();
  const colonIdx = lower.indexOf(':');
  const rawPath = (colonIdx >= 0 ? lower.slice(0, colonIdx) : lower).trim().replace(/^\/+|\/+$/g, '');
  if (!rawPath) return '';
  const rawSection = colonIdx >= 0 ? lower.slice(colonIdx + 1).trim() : '';
  return rawSection ? `${rawPath}:${rawSection}` : rawPath;
}

export function isStepViewMismatched(
  stepView?: string,
  currentView?: string,
  normalizeView?: (view: string) => string,
): boolean {
  const sv = normalizeOverlayView(stepView, normalizeView);
  const cv = normalizeOverlayView(currentView, normalizeView);
  if (!sv || !cv) return false;
  if (sv === cv) return false;
  const svColon = sv.indexOf(':');
  const cvColon = cv.indexOf(':');
  if (svColon < 0 && cvColon >= 0 && cv.slice(0, cvColon) === sv) return false;
  return true;
}

/**
 * 原地 AI 彩色流光引导浮层。
 * 不渲染全屏黑幕、不拦截点击；支持跨页等待、模态弹窗内无缝接力与防穿帮自动挂起。
 */
export function AiGuideOverlay({
  steps,
  activeIndex,
  onStepChange,
  onClose,
  contextBanner,
  awaitingTarget = false,
  currentView,
  normalizeView,
  keepAliveOnMissing = false,
  advanceDelayMs = 220,
  waitTimeoutMs = 2500,
  agentMode = false,
  agentStatus = 'idle',
  agentStatusText,
  onPauseAgent,
  onResumeAgent,
  onTakeoverAgent,
  onConfirmGateComplete,
  onRetryAgent,
}: AiGuideOverlayProps) {
  const portalTarget = useMistPortalTarget();
  const cardRef = React.useRef<HTMLElement>(null);
  const resizeObserverRef = React.useRef<ResizeObserver | null>(null);
  const scheduleMeasureRef = React.useRef<(() => void) | null>(null);
  const onStepChangeRef = React.useRef(onStepChange);
  const onCloseRef = React.useRef(onClose);
  const onTakeoverRef = React.useRef(onTakeoverAgent);
  const onConfirmGateCompleteRef = React.useRef(onConfirmGateComplete);
  React.useLayoutEffect(() => {
    onStepChangeRef.current = onStepChange;
    onCloseRef.current = onClose;
    onTakeoverRef.current = onTakeoverAgent;
    onConfirmGateCompleteRef.current = onConfirmGateComplete;
  }, [onStepChange, onClose, onTakeoverAgent, onConfirmGateComplete]);

  const awaitingNextTargetRef = React.useRef(false);
  const advancingRef = React.useRef(false);
  const closedForStepsRef = React.useRef<readonly AiGuideStep[] | null>(null);
  const advanceTimerRef = React.useRef<number | null>(null);
  const confirmGateTimerRef = React.useRef<number | null>(null);
  const unmountedRef = React.useRef(false);
  const scrolledKeyRef = React.useRef<string>('');
  const revealedKeyRef = React.useRef<string>('');
  const lastShownStepKeyRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (confirmGateTimerRef.current !== null) {
        window.clearTimeout(confirmGateTimerRef.current);
        confirmGateTimerRef.current = null;
      }
    };
  }, []);

  const [modalRelay, setModalRelay] = React.useState<ModalRelayState | null>(null);
  const modalRelayRef = React.useRef<ModalRelayState | null>(null);
  React.useLayoutEffect(() => {
    modalRelayRef.current = modalRelay;
  }, [modalRelay]);
  const [suspendedByModal, setSuspendedByModal] = React.useState(false);
  const [spotlight, setSpotlight] = React.useState<(AiGuideRect & { radius: number }) | null>(null);
  const [cardPos, setCardPos] = React.useState<AiGuideCardPosition | null>(null);
  const [advancing, setAdvancing] = React.useState(false);

  const propStep = activeIndex >= 0 && activeIndex < steps.length ? steps[activeIndex] : null;

  // 实时监测顶层模态弹窗（[role="dialog"][aria-modal="true"]）：
  // 1) 若弹窗含业务引导锚点且当前步骤在底层页面，立即接力高亮弹窗内控件；
  // 2) 若打开无引导锚点的普通弹窗，临时挂起隐藏底层光晕与浮卡，绝不穿帮压弹窗；
  // 3) 弹窗关闭后自动恢复底层页面引导。
  React.useEffect(() => {
    if (!propStep) {
      setModalRelay(null);
      setSuspendedByModal(false);
      return;
    }

    const root: HTMLElement | Document = portalTarget ?? document.querySelector<HTMLElement>('.mist-root') ?? document;
    let disposed = false;

    const syncModalState = () => {
      if (disposed) return;
      const topModal = findTopmostModal(root);
      if (!topModal) {
        setModalRelay(prev => (prev ? null : prev));
        setSuspendedByModal(prev => (prev ? false : prev));
        return;
      }

      // 若当前主步骤本身就是弹窗内目标（或已显式标记 inModal），或处于 UI-Agent 协同执行模式，直接由主步骤驱动
      if (agentMode || propStep.inModal || findVisibleGuideElement(propStep.target, topModal)) {
        setModalRelay(prev => (prev ? null : prev));
        setSuspendedByModal(prev => (prev ? false : prev));
        return;
      }

      // 弹窗已经打开，取消底层按钮点击残留的自动步进定时器，避免底层偷偷跳步或误关
      // 若已在同一弹窗接力中，保留弹窗内当前步骤自身的自动步进定时器
      if (modalRelayRef.current?.modal !== topModal && advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = null;
      }

      const relaySteps = buildModalRelaySteps(topModal);
      if (relaySteps.length > 0) {
        setSuspendedByModal(false);
        setModalRelay(prev => {
          if (prev && prev.modal === topModal) {
            const prevKeys = prev.steps.map(s => s.target).join('|');
            const nextKeys = relaySteps.map(s => s.target).join('|');
            if (prevKeys === nextKeys) return prev;
            const currentKey = prev.steps[prev.activeIndex]?.target;
            const preservedIdx = currentKey ? relaySteps.findIndex(s => s.target === currentKey) : -1;
            return {
              modal: topModal,
              steps: relaySteps,
              activeIndex: preservedIdx >= 0 ? preservedIdx : Math.min(prev.activeIndex, relaySteps.length - 1),
            };
          }
          return { modal: topModal, steps: relaySteps, activeIndex: 0 };
        });
      } else {
        setModalRelay(prev => (prev ? null : prev));
        setSuspendedByModal(true);
      }
    };

    syncModalState();

    let observer: MutationObserver | null = null;
    let modalRafId = 0;
    const scheduleSyncModalState = () => {
      if (disposed || modalRafId) return;
      if (typeof window.requestAnimationFrame === 'function') {
        modalRafId = window.requestAnimationFrame(() => {
          modalRafId = 0;
          syncModalState();
        });
      } else {
        syncModalState();
      }
    };
    if (typeof MutationObserver !== 'undefined') {
      const observeRoot = root instanceof HTMLElement ? root : document.body;
      if (observeRoot) {
        observer = new MutationObserver(() => scheduleSyncModalState());
        observer.observe(observeRoot, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'hidden', 'inert', 'aria-modal', 'role', 'data-ai-guide', 'disabled', 'aria-disabled'],
        });
      }
    }

    return () => {
      disposed = true;
      if (modalRafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(modalRafId);
        modalRafId = 0;
      }
      observer?.disconnect();
    };
  }, [propStep, portalTarget, agentMode]);

  const effectiveSteps = modalRelay ? modalRelay.steps : steps;
  const effectiveIndex = modalRelay ? modalRelay.activeIndex : activeIndex;
  const step = !suspendedByModal && effectiveIndex >= 0 && effectiveIndex < effectiveSteps.length
    ? effectiveSteps[effectiveIndex]
    : null;
  const total = effectiveSteps.length;
  const isFirst = effectiveIndex <= 0;
  const isLast = effectiveIndex >= total - 1;
  const effectiveBanner = modalRelay ? uiText('弹窗内接力 · 继续引导') : contextBanner;

  const setEffectiveStepIndex = React.useCallback((nextIdx: number) => {
    if (modalRelay) {
      setModalRelay(prev => {
        if (!prev) return null;
        if (nextIdx < 0 || nextIdx >= prev.steps.length) return null;
        return { ...prev, activeIndex: nextIdx };
      });
    } else {
      onStepChangeRef.current(nextIdx);
    }
  }, [modalRelay]);

  const setEffectiveStepIndexRef = React.useRef(setEffectiveStepIndex);
  React.useLayoutEffect(() => {
    setEffectiveStepIndexRef.current = setEffectiveStepIndex;
  }, [setEffectiveStepIndex]);

  const stepIdentityKey = step ? `${effectiveIndex}:${step.target}:${step.view ?? ''}` : null;
  React.useLayoutEffect(() => {
    if (!step) {
      lastShownStepKeyRef.current = null;
    } else if (!awaitingTarget && !modalRelay) {
      lastShownStepKeyRef.current = stepIdentityKey;
    }
  }, [step, awaitingTarget, modalRelay, stepIdentityKey]);

  const suppressWhileAwaiting = Boolean(
    step
    && awaitingTarget
    && !modalRelay
    && (
      step.target.startsWith('nav.')
      || isStepViewMismatched(step.view, currentView, normalizeView)
      || (stepIdentityKey !== null && lastShownStepKeyRef.current === stepIdentityKey)
    ),
  );

  const showAgentBar = Boolean(
    agentMode && (
      agentStatus === 'running'
      || agentStatus === 'continuing'
      || agentStatus === 'paused'
      || agentStatus === 'waiting_confirm'
      || agentStatus === 'error'
    ),
  );

  // Esc 键随时退出可见引导或立即接管 UI-Agent；
  // 当 UI-Agent 顶部协同条处于 running/paused/continuing/error 时优先拦截 Esc 退出/接管协同条，避免按 Esc 关错误条时误关底层用户表单弹窗；
  // 其余情形若正因顶层模态挂起、存在可见 tooltip / 页面内打开的下拉/菜单/日期弹层、等待切页抑制残留，或焦点位于悬浮小竹内，放行 Esc。
  React.useEffect(() => {
    if (!showAgentBar && (!step || suspendedByModal || suppressWhileAwaiting)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.key === 'Process') return;
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.mist-ai-float, .mist-shell-notices')) return;
      if (hasVisibleTooltip() || hasVisiblePageDropdown()) return;
      const isPriorityAgentEsc = Boolean(
        agentMode
        && showAgentBar
        && (agentStatus === 'running' || agentStatus === 'paused' || agentStatus === 'continuing' || agentStatus === 'error'),
      );
      if (!isPriorityAgentEsc) {
        if (suspendedByModal) return;
        const baseRoot: HTMLElement | Document = portalTarget ?? document.querySelector<HTMLElement>('.mist-root') ?? document;
        const topModal = findTopmostModal(baseRoot);
        if (topModal && (!step || (!step.inModal && !modalRelay && !findVisibleGuideElement(step.target, topModal)))) {
          return;
        }
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (agentMode && agentStatus === 'error') {
        onCloseRef.current();
      } else if (agentMode && onTakeoverRef.current) {
        onTakeoverRef.current();
      } else {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [showAgentBar, Boolean(step), step, modalRelay, portalTarget, suspendedByModal, suppressWhileAwaiting, agentMode, agentStatus]);

  const agentFinished = Boolean(
    agentMode && (agentStatus === 'completed' || agentStatus === 'taken_over' || agentStatus === 'idle'),
  );

  const stepTargetKey = step?.target ?? '';
  const stepViewKey = step?.view ?? '';
  const stepActionKey = step?.action ?? '';
  const stepTitleKey = step?.title ?? '';
  React.useEffect(() => {
    if (agentStatus !== 'waiting_confirm' && confirmGateTimerRef.current !== null) {
      window.clearTimeout(confirmGateTimerRef.current);
      confirmGateTimerRef.current = null;
    }
    return () => {
      // Clear pending confirm-gate callback only on semantic step/status transitions,
      // not when the clicked target unmounts or parent passes a new inline steps literal (W55 + W66 P1-8).
      if (confirmGateTimerRef.current !== null) {
        window.clearTimeout(confirmGateTimerRef.current);
        confirmGateTimerRef.current = null;
      }
    };
  }, [agentStatus, agentFinished, effectiveIndex, stepTargetKey, stepViewKey, stepActionKey, stepTitleKey]);

  // 关闭、结束、更换步骤集或从后往前重新开启同一 steps 引用时重置已关闭防重入标记
  const prevStepsRef = React.useRef<readonly AiGuideStep[]>(steps);
  const prevActiveIndexRef = React.useRef(activeIndex);
  React.useEffect(() => {
    const restartedSameSteps = prevStepsRef.current === steps && activeIndex < prevActiveIndexRef.current;
    if (!propStep || agentFinished || prevStepsRef.current !== steps || restartedSameSteps) {
      closedForStepsRef.current = null;
    }
    prevStepsRef.current = steps;
    prevActiveIndexRef.current = activeIndex;
  }, [steps, activeIndex, propStep, agentFinished]);

  // 目标追踪、滚动进视口、点击自动推进与目标消失容错跳过
  React.useEffect(() => {
    advancingRef.current = false;
    setAdvancing(false);
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }

    if (!step || agentFinished || suspendedByModal || suppressWhileAwaiting) {
      revealedKeyRef.current = '';
      setSpotlight(null);
      setCardPos(null);
      return;
    }

    const baseRoot: HTMLElement | Document = portalTarget ?? document.querySelector<HTMLElement>('.mist-root') ?? document;
    const searchRoot: HTMLElement | Document = modalRelay ? modalRelay.modal : baseRoot;
    const isNavTarget = !modalRelay && step.target.startsWith('nav.');
    let disposed = false;
    let rafId = 0;
    let waitTimer: number | null = null;
    const revealTimers: number[] = [];
    let currentEl: HTMLElement | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    let detachInteract: (() => void) | null = null;
    let detachTransition: (() => void) | null = null;

    const clearAdvanceTimer = () => {
      if (advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = null;
      }
    };

    const skipOrClose = () => {
      if (disposed) return;
      const nextIdx = findNextVisibleIndex(effectiveSteps, effectiveIndex + 1, searchRoot);
      if (nextIdx >= 0) {
        awaitingNextTargetRef.current = false;
        setEffectiveStepIndexRef.current(nextIdx);
        return;
      }
      awaitingNextTargetRef.current = false;
      if (modalRelay) {
        // 弹窗内目标全部不可见时退出弹窗接力，待弹窗关闭后恢复底层或切页续接
        setModalRelay(null);
        return;
      }
      if (keepAliveOnMissing) {
        setSpotlight(null);
        setCardPos(null);
        return;
      }
      if (closedForStepsRef.current === effectiveSteps) return;
      closedForStepsRef.current = effectiveSteps;
      onCloseRef.current();
    };

    const measure = () => {
      rafId = 0;
      if (disposed || !currentEl) return;
      if (!isGuideElementVisible(currentEl, searchRoot)) {
        currentEl = null;
        detachInteract?.();
        detachInteract = null;
        if (advancingRef.current) {
          // 门禁确认或推进触发后目标已卸载/隐藏时立即清除旧光圈与浮卡，绝不原地残留
          setSpotlight(null);
          setCardPos(null);
          return;
        }
        skipOrClose();
        return;
      }
      const visualEl = resolveSpotlightElement(currentEl);
      const rect = visualEl.getBoundingClientRect();
      const box: AiGuideRect = {
        left: Math.max(4, rect.left - SPOTLIGHT_PAD),
        top: Math.max(4, rect.top - SPOTLIGHT_PAD),
        width: rect.width + SPOTLIGHT_PAD * 2,
        height: rect.height + SPOTLIGHT_PAD * 2,
      };
      const radius = resolveSpotlightRadius(visualEl);
      setSpotlight({ ...box, radius });

      const measuredCard = cardRef.current?.getBoundingClientRect();
      const cardSize = {
        width: measuredCard && measuredCard.width > 0 ? measuredCard.width : DEFAULT_CARD_SIZE.width,
        height: measuredCard && measuredCard.height > 0 ? measuredCard.height : DEFAULT_CARD_SIZE.height,
      };
      const viewport = readGuideViewport();
      const avoidRects = collectAvoidRects(baseRoot, viewport);
      // 高亮居中确认弹窗（.mist-dialog）内按钮时，同步避让整个弹窗区域，防止浮窗展开后浮卡横移遮住「继续编辑」等兄弟按钮
      const ownerDialog = visualEl.closest<HTMLElement>('.mist-dialog');
      if (ownerDialog && isGuideElementVisible(ownerDialog, searchRoot)) {
        const dr = ownerDialog.getBoundingClientRect();
        if (dr.width > 0 && dr.height > 0) {
          avoidRects.push({
            left: Math.max(0, dr.left - 8),
            top: Math.max(0, dr.top - 8),
            width: dr.width + 16,
            height: dr.height + 16,
          });
        }
      }
      const badgeBelow = box.top < 32;
      const cardAnchorBox: AiGuideRect = agentMode
        ? badgeBelow
          ? {
              left: box.left,
              top: box.top,
              width: box.width,
              height: box.height + 26,
            }
          : {
              left: box.left,
              top: Math.max(4, box.top - 26),
              width: box.width,
              height: box.height + Math.min(26, Math.max(0, box.top - 4)),
            }
        : box;
      setCardPos(computeGuideCardPosition(cardAnchorBox, cardSize, viewport, avoidRects));
    };

    const scheduleMeasure = () => {
      if (disposed || rafId) return;
      if (typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(measure);
      } else {
        measure();
      }
    };
    scheduleMeasureRef.current = scheduleMeasure;

    const isElementDisabled = (node: HTMLElement | null): boolean => {
      if (!node) return false;
      if ((node as HTMLButtonElement | HTMLInputElement).disabled) return true;
      if (node.getAttribute('aria-disabled') === 'true' || node.getAttribute('data-disabled') === 'true') return true;
      if (isDisabledByFieldset(node)) return true;
      return false;
    };
    const isInteractiveFieldControl = (node: HTMLElement | null, eventTarget: Element | null): boolean => {
      const check = (el: Element | null): boolean => {
        if (!el) return false;
        const tag = el.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
          if (tag === 'INPUT') {
            const type = ((el as HTMLInputElement).type || '').toLowerCase();
            if (type === 'submit' || type === 'button' || type === 'reset') return false;
          }
          return true;
        }
        const role = (el.getAttribute('role') ?? '').toLowerCase();
        if (role === 'combobox' || role === 'listbox' || role === 'textbox' || role === 'spinbutton') return true;
        const popup = (el.getAttribute('aria-haspopup') ?? '').toLowerCase();
        if (popup === 'listbox' || popup === 'menu' || popup === 'grid' || popup === 'tree') return true;
        if (el instanceof HTMLElement && el.isContentEditable) return true;
        return false;
      };
      if (check(eventTarget) || check(node)) return true;
      if (node && node.querySelector('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), textarea, select, [role="combobox"]')) {
        return true;
      }
      return false;
    };

    const handleTargetInteraction = (event?: Event) => {
      if (disposed || advancingRef.current) return;
      const eventTarget = event?.target instanceof Element ? event.target : null;
      if (isElementDisabled(currentEl) || (eventTarget instanceof HTMLElement && isElementDisabled(eventTarget))) return;
      // UI-Agent 模式下仅在 waiting_confirm 时允许手动点击触发确认推进；running/continuing/paused/error 均由执行器掌控，避免状态错位
      if (agentMode && agentStatus !== 'waiting_confirm') return;
      if (agentMode && agentStatus === 'waiting_confirm') {
        const isExplicitConfirmButton = step.action === 'confirm_gate' || Boolean(step.requiresConfirm);
        // 降级等待人工补选/补填的输入/下拉控件，不应在用户刚点开下拉或聚焦输入时 180ms 抢断推进；仅在 change（完成选择）或点浮卡「继续下一步」时推进。
        if (!isExplicitConfirmButton && event?.type !== 'change' && isInteractiveFieldControl(currentEl, eventTarget)) {
          return;
        }
        advancingRef.current = true;
        setAdvancing(true);
        clearAdvanceTimer();
        if (confirmGateTimerRef.current !== null) {
          window.clearTimeout(confirmGateTimerRef.current);
          confirmGateTimerRef.current = null;
        }
        const finishConfirmGate = () => {
          confirmGateTimerRef.current = null;
          if (unmountedRef.current) return;
          setSpotlight(null);
          setCardPos(null);
          if (onConfirmGateCompleteRef.current) {
            onConfirmGateCompleteRef.current();
          } else {
            onCloseRef.current();
          }
        };
        const gateDelay = Math.min(Math.max(0, advanceDelayMs), 180);
        if (gateDelay <= 0) {
          finishConfirmGate();
        } else {
          confirmGateTimerRef.current = window.setTimeout(finishConfirmGate, gateDelay);
        }
        return;
      }
      advancingRef.current = true;
      setAdvancing(true);
      clearAdvanceTimer();
      advanceTimerRef.current = window.setTimeout(() => {
        advanceTimerRef.current = null;
        if (disposed) return;
        // 若点击触发打开了模态弹窗，立即交由模态监测器接力或挂起，不误推进底层步骤
        if (!modalRelay && findTopmostModal(baseRoot)) {
          advancingRef.current = false;
          setAdvancing(false);
          return;
        }
        if (effectiveIndex + 1 < effectiveSteps.length) {
          awaitingNextTargetRef.current = true;
          setEffectiveStepIndexRef.current(effectiveIndex + 1);
        } else if (modalRelay) {
          awaitingNextTargetRef.current = false;
          setModalRelay(null);
        } else {
          awaitingNextTargetRef.current = false;
          onCloseRef.current();
        }
      }, advanceDelayMs);
    };

    const bindElement = (el: HTMLElement) => {
      currentEl = el;
      awaitingNextTargetRef.current = false;
      if (waitTimer !== null) {
        window.clearTimeout(waitTimer);
        waitTimer = null;
      }

      const stepSignature = `${modalRelay ? 'modal' : 'page'}:${effectiveIndex}:${step.target}`;
      let didScroll = false;
      if (scrolledKeyRef.current !== stepSignature) {
        scrolledKeyRef.current = stepSignature;
        const rect = el.getBoundingClientRect();
        const { width: vw, height: vh, offsetLeft, offsetTop } = readGuideViewport();
        const outOfView = rect.top < offsetTop + 48 || rect.bottom > offsetTop + vh - 48 || rect.left < offsetLeft + 24 || rect.right > offsetLeft + vw - 24;
        if (outOfView && typeof el.scrollIntoView === 'function') {
          const distanceY = rect.top < offsetTop + 48 ? (offsetTop + 48) - rect.top : rect.bottom > offsetTop + vh - 48 ? rect.bottom - (offsetTop + vh - 48) : 0;
          el.scrollIntoView({ behavior: distanceY > vh * 0.8 ? 'auto' : 'smooth', block: 'center', inline: 'nearest' });
          didScroll = true;
        }
      }

      const onKeyInteract = (event: KeyboardEvent) => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const target = event.target instanceof Element ? event.target : null;
        if (target) {
          const tag = target.tagName;
          if (tag === 'INPUT' || tag === 'TEXTAREA') return;
          if (target instanceof HTMLElement && target.isContentEditable) return;
          const editableHost = target.closest('[contenteditable]');
          if (editableHost && editableHost.getAttribute('contenteditable') !== 'false') return;
        }
        handleTargetInteraction();
      };
      el.addEventListener('click', handleTargetInteraction, true);
      el.addEventListener('change', handleTargetInteraction, true);
      el.addEventListener('keydown', onKeyInteract, true);
      detachInteract = () => {
        el.removeEventListener('click', handleTargetInteraction, true);
        el.removeEventListener('change', handleTargetInteraction, true);
        el.removeEventListener('keydown', onKeyInteract, true);
      };

      const visualEl = resolveSpotlightElement(el);
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver?.disconnect();
        resizeObserver = new ResizeObserver(() => scheduleMeasure());
        resizeObserverRef.current = resizeObserver;
        resizeObserver.observe(el);
        if (visualEl !== el) resizeObserver.observe(visualEl);
        if (cardRef.current) resizeObserver.observe(cardRef.current);
      }

      measure();
      if (didScroll) scheduleMeasure();
    };

    const resolveOpts = agentMode ? { strictTopModal: true } : undefined;
    const remeasureAfterReveal = () => {
      if (disposed) return;
      if (!currentEl) {
        const appeared = findVisibleGuideElement(step.target, searchRoot, resolveOpts);
        if (appeared) bindElement(appeared);
        return;
      }
      const rect = currentEl.getBoundingClientRect();
      const { width: vw, height: vh, offsetLeft, offsetTop } = readGuideViewport();
      const outOfView = rect.top < offsetTop + 48 || rect.bottom > offsetTop + vh - 48 || rect.left < offsetLeft + 24 || rect.right > offsetLeft + vw - 24;
      if (outOfView && typeof currentEl.scrollIntoView === 'function') {
        const distanceY = rect.top < offsetTop + 48 ? (offsetTop + 48) - rect.top : rect.bottom > offsetTop + vh - 48 ? rect.bottom - (offsetTop + vh - 48) : 0;
        currentEl.scrollIntoView({ behavior: distanceY > vh * 0.8 ? 'auto' : 'smooth', block: 'center', inline: 'nearest' });
      }
      scheduleMeasure();
    };

    const revealSignature = `${modalRelay ? 'modal' : 'page'}:${effectiveIndex}:${step.target}`;
    const isMobileViewport = typeof window !== 'undefined' && (window.innerWidth || 1280) <= 760;
    const skipMobileDrawerReveal = Boolean(agentMode && step.action === 'navigate' && isMobileViewport);
    if (isNavTarget && !skipMobileDrawerReveal && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      if (revealedKeyRef.current !== revealSignature) {
        revealedKeyRef.current = revealSignature;
        window.dispatchEvent(new CustomEvent(AI_GUIDE_REVEAL_EVENT, { detail: { target: step.target } }));
      }
      revealTimers.push(window.setTimeout(remeasureAfterReveal, NAV_REVEAL_MID_MS));
      revealTimers.push(window.setTimeout(remeasureAfterReveal, NAV_REVEAL_SETTLE_MS));
      const side = (baseRoot instanceof HTMLElement ? baseRoot : document).querySelector<HTMLElement>('.mist-side');
      if (side) {
        const onTransitionEnd = () => scheduleMeasure();
        side.addEventListener('transitionend', onTransitionEnd, true);
        detachTransition = () => side.removeEventListener('transitionend', onTransitionEnd, true);
      }
    }

    const initialEl = findVisibleGuideElement(step.target, searchRoot, resolveOpts);
    if (initialEl) {
      bindElement(initialEl);
      if (isNavTarget) scheduleMeasure();
    } else if ((agentMode || awaitingNextTargetRef.current || awaitingTarget || keepAliveOnMissing || step.inModal || isNavTarget) && waitTimeoutMs > 0) {
      setSpotlight(null);
      if (!agentMode) {
        waitTimer = window.setTimeout(() => {
          waitTimer = null;
          if (!disposed && !currentEl) skipOrClose();
        }, waitTimeoutMs);
      }
    } else {
      for (const timerId of revealTimers) window.clearTimeout(timerId);
      revealTimers.length = 0;
      detachTransition?.();
      detachTransition = null;
      skipOrClose();
      disposed = true;
      return;
    }

    const onViewportChange = () => scheduleMeasure();
    const visualViewport = typeof window !== 'undefined' ? window.visualViewport : null;
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    visualViewport?.addEventListener('resize', onViewportChange);
    visualViewport?.addEventListener('scroll', onViewportChange);

    let mutationRafId = 0;
    if (typeof MutationObserver !== 'undefined') {
      const observeRoot = searchRoot instanceof HTMLElement ? searchRoot : document.body;
      if (observeRoot) {
        const runMutationCheck = () => {
          mutationRafId = 0;
          if (disposed) return;
          if (!currentEl) {
            const appeared = findVisibleGuideElement(step.target, searchRoot, resolveOpts);
            if (appeared) bindElement(appeared);
            return;
          }
          scheduleMeasure();
        };
        mutationObserver = new MutationObserver(() => {
          if (disposed || mutationRafId) return;
          if (typeof window.requestAnimationFrame === 'function') {
            mutationRafId = window.requestAnimationFrame(runMutationCheck);
          } else {
            runMutationCheck();
          }
        });
        mutationObserver.observe(observeRoot, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'hidden', 'inert', 'aria-hidden', 'data-ai-guide', 'data-closed', 'data-menu-open'],
        });
      }
    }

    return () => {
      disposed = true;
      if (rafId && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(rafId);
      if (mutationRafId && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(mutationRafId);
      if (waitTimer !== null) window.clearTimeout(waitTimer);
      for (const timerId of revealTimers) window.clearTimeout(timerId);
      clearAdvanceTimer();
      detachInteract?.();
      detachTransition?.();
      resizeObserver?.disconnect();
      if (resizeObserverRef.current === resizeObserver) resizeObserverRef.current = null;
      if (scheduleMeasureRef.current === scheduleMeasure) scheduleMeasureRef.current = null;
      mutationObserver?.disconnect();
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
      visualViewport?.removeEventListener('resize', onViewportChange);
      visualViewport?.removeEventListener('scroll', onViewportChange);
    };
  }, [step, agentFinished, effectiveIndex, effectiveSteps, modalRelay, suspendedByModal, suppressWhileAwaiting, portalTarget, awaitingTarget, keepAliveOnMissing, advanceDelayMs, waitTimeoutMs, agentMode, agentStatus]);

  const showSpotlightAndCard = Boolean(step && !agentFinished && agentStatus !== 'error' && !suspendedByModal && !suppressWhileAwaiting && spotlight);
  const isAutoActionStep = Boolean(
    step
    && (
      step.action === 'fill'
      || step.action === 'select'
      || step.action === 'click'
      || (step.action === 'navigate' && (step as { continueAfterMount?: boolean }).continueAfterMount === true)
    )
    && !step.requiresConfirm,
  );
  const hideGuideCardDuringAutoRun = Boolean(
    agentMode
    && (agentStatus === 'running' || agentStatus === 'continuing')
    && isAutoActionStep,
  );
  const isCardMounted = showSpotlightAndCard && !hideGuideCardDuringAutoRun;

  React.useEffect(() => {
    if (!isCardMounted) return;
    const cardEl = cardRef.current;
    if (!cardEl) return;
    const observer = resizeObserverRef.current;
    observer?.observe(cardEl);
    scheduleMeasureRef.current?.();
    return () => {
      observer?.unobserve(cardEl);
    };
  }, [isCardMounted, step, effectiveIndex, agentStatus]);

  if (!showSpotlightAndCard && !showAgentBar) return null;

  const spotlightStyle: (React.CSSProperties & { '--mist-guide-radius'?: string }) | undefined = spotlight
    ? {
        left: spotlight.left,
        top: spotlight.top,
        width: spotlight.width,
        height: spotlight.height,
        '--mist-guide-radius': `${spotlight.radius}px`,
      }
    : undefined;

  const cardStyle: React.CSSProperties | undefined = cardPos
    ? { left: cardPos.left, top: cardPos.top }
    : undefined;

  const resolvedAgentBarText = (() => {
    if (agentStatusText) return agentStatusText;
    if (agentStatus === 'error') return uiText('界面协助未能继续，请核对当前表单后重试或退出');
    if (agentStatus === 'waiting_confirm') return uiText('已填好，请核对后点击确认');
    if (agentStatus === 'continuing') return uiText('正在识别新界面并续接…');
    if (agentStatus === 'paused') return uiText('已暂停');
    if (step?.action === 'fill') return uiText('正在填写…');
    if (step?.action === 'select') return uiText('正在选择…');
    if (step?.action === 'click') return uiText('正在打开…');
    if (step?.action === 'navigate') return uiText('正在前往…');
    return uiText('正在协助…');
  })();

  const actionPulseBadge = (() => {
    if (!agentMode || !step) return '';
    if (step.action === 'confirm_gate' || step.requiresConfirm) return uiText('请核对后点击确认');
    if (agentStatus === 'waiting_confirm') return uiText('请在此操作');
    if (agentStatus === 'running' || agentStatus === 'continuing') {
      const shortValue = collapseGuideText(step.value, 16, 26);
      const rawTitle = uiText(step.title);
      const shortTitle = collapseGuideText(rawTitle, 16, 26);
      const cleanActionTarget = collapseGuideText(
        rawTitle.replace(/^(?:点击|打开|进入|前往|切换|选择|填入|填写)\s*/i, '') || rawTitle,
        16,
        26,
      );
      if (step.action === 'navigate') {
        return cleanActionTarget ? ui`正在前往：${cleanActionTarget}` : uiText('正在前往…');
      }
      if (step.action === 'fill') {
        const label = shortValue || cleanActionTarget || shortTitle;
        return label ? ui`正在填入：${label}` : uiText('正在填写…');
      }
      if (step.action === 'select') {
        const label = shortValue || cleanActionTarget || shortTitle;
        return label ? ui`正在选择：${label}` : uiText('正在选择…');
      }
      if (step.action === 'click') {
        const label = cleanActionTarget || shortTitle;
        return label ? ui`正在打开：${label}` : uiText('正在点击…');
      }
    }
    return '';
  })();

  const handleTakeover = () => {
    if (onTakeoverAgent) onTakeoverAgent();
    else onClose();
  };

  return (
    <Portal>
      {showAgentBar && (
        <div
          className="mist-ui-agent-bar"
          role="status"
          aria-live="polite"
          data-agent-status={agentStatus}
          data-status={agentStatus}
        >
          <span className="mist-ui-agent-dot" aria-hidden="true" />
          {total > 1 && (
            <span
              className="mist-ui-agent-steps"
              aria-hidden="true"
              data-step-current={Math.min(effectiveIndex + 1, total)}
              data-step-total={total}
            >
              {effectiveSteps.map((item, idx) => {
                const state = idx < effectiveIndex
                  ? 'done'
                  : idx === effectiveIndex
                    ? 'current'
                    : 'upcoming';
                return (
                  <i
                    key={`${item.target}-${idx}`}
                    className="mist-ui-agent-step-dot"
                    data-state={state}
                  />
                );
              })}
            </span>
          )}
          <span className="mist-ui-agent-text">
            {agentStatus === 'waiting_confirm' || agentStatus === 'error'
              ? resolvedAgentBarText
              : agentStatus === 'continuing'
                ? ui`小竹正在续接 · ${resolvedAgentBarText}`
                : ui`小竹正在协助 (${Math.min(effectiveIndex + 1, Math.max(total, 1))}/${Math.max(total, 1)}) · ${resolvedAgentBarText}`}
          </span>
          <div className="mist-ui-agent-actions">
            {agentStatus === 'error' ? (
              <>
                {onRetryAgent && (
                  <Button size="sm" variant="ai" onClick={onRetryAgent}>
                    {uiText('重试')}
                  </Button>
                )}
                <Button size="sm" variant="quiet" onClick={onClose}>
                  {uiText('退出')}
                </Button>
              </>
            ) : (
              <>
                {(agentStatus === 'running' || agentStatus === 'continuing') && onPauseAgent && (
                  <Button size="sm" variant="quiet" onClick={onPauseAgent}>
                    {uiText('暂停')}
                  </Button>
                )}
                {agentStatus === 'paused' && onResumeAgent && (
                  <Button size="sm" variant="ai" onClick={onResumeAgent}>
                    {uiText('继续')}
                  </Button>
                )}
                <Button size="sm" variant="quiet" onClick={handleTakeover}>
                  {uiText('我来接管')}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
      {showSpotlightAndCard && step && spotlightStyle && (
        <>
          <div
            className="mist-guide-spotlight"
            data-ai-guide-spotlight={step.target}
            data-ai-guide-modal={modalRelay ? 'true' : undefined}
            data-advancing={advancing ? 'true' : undefined}
            data-agent-action={agentMode ? (step.action ?? 'highlight') : undefined}
            data-agent-status={agentMode ? (agentStatus === 'continuing' ? 'running' : agentStatus) : undefined}
            style={spotlightStyle}
            aria-hidden="true"
          >
            <span className="mist-guide-glow" aria-hidden="true" />
            {actionPulseBadge && (
              <span
                className="mist-ai-guide-action-badge"
                data-badge-pos={spotlight && spotlight.top < 32 ? 'below' : undefined}
              >
                {actionPulseBadge}
              </span>
            )}
          </div>
          {agentMode && spotlight && (
            <div
              className="mist-ai-cursor"
              data-agent-status={agentStatus === 'continuing' ? 'running' : agentStatus}
              data-agent-action={step.action ?? 'highlight'}
              data-advancing={advancing ? 'true' : undefined}
              style={{
                transform: `translate3d(${Math.round(spotlight.left + Math.min(spotlight.width * 0.74, Math.max(16, spotlight.width - 12)))}px, ${Math.round(spotlight.top + Math.min(spotlight.height * 0.68, Math.max(12, spotlight.height - 8)))}px, 0)`,
              }}
              aria-hidden="true"
            >
              <span key={`${effectiveIndex}-${step.target}-${step.action ?? 'highlight'}`} className="mist-ai-cursor-ripple" />
              <svg className="mist-ai-cursor-arrow" width="20" height="20" viewBox="0 0 20 20" fill="none">
                <path d="M3 2.5L16.5 9.2L10.4 11.1L8.1 17L3 2.5Z" fill="currentColor" stroke="var(--mist-card)" strokeWidth="1.5" strokeLinejoin="round" />
              </svg>
              <span className="mist-ai-cursor-tag">{uiText('小竹')}</span>
            </div>
          )}
          {!hideGuideCardDuringAutoRun && (
            <aside
              ref={cardRef}
              className="mist-guide-card"
              role="region"
              aria-label={uiText('小竹引导')}
              data-placement={cardPos?.placement}
              data-ai-guide-modal={modalRelay ? 'true' : undefined}
              data-agent-status={agentMode ? agentStatus : undefined}
              style={cardStyle}
            >
              <div className="mist-guide-head">
                <span className="mist-guide-dot" aria-hidden="true" />
                <span className="mist-guide-step">
                  {agentMode && (step.action === 'confirm_gate' || step.requiresConfirm)
                    ? uiText('小竹协同 · 待你确认')
                    : ui`小竹引导 · 第 ${effectiveIndex + 1} / ${total} 步`}
                </span>
                <IconButton icon={X} label="结束引导" size="sm" onClick={onClose} />
              </div>
              {effectiveBanner && <div className="mist-guide-banner">{effectiveBanner}</div>}
              <div className="mist-guide-title">{uiText(step.title)}</div>
              <p className="mist-guide-tip">{uiText(step.tip)}</p>
              <div className="mist-guide-foot">
                {total > 1 && (
                  <span className="mist-guide-dots" aria-hidden="true">
                    {effectiveSteps.map((item, idx) => (
                      <i key={`${item.target}-${idx}`} data-active={idx === effectiveIndex ? 'true' : undefined} />
                    ))}
                  </span>
                )}
                <div className="mist-guide-actions">
                  {!agentMode && total > 1 && (
                    <Button
                      size="sm"
                      variant="quiet"
                      disabled={isFirst}
                      onClick={() => {
                        awaitingNextTargetRef.current = false;
                        setEffectiveStepIndex(Math.max(0, effectiveIndex - 1));
                      }}
                    >
                      {uiText('上一步')}
                    </Button>
                  )}
                  {agentMode && agentStatus === 'waiting_confirm' ? (
                    <>
                      {!isLast && step.action !== 'confirm_gate' && !step.requiresConfirm && onResumeAgent && (
                        <Button size="sm" variant="ai" onClick={onResumeAgent}>
                          {uiText('继续下一步')}
                        </Button>
                      )}
                      <Button size="sm" variant="quiet" onClick={handleTakeover}>
                        {uiText('我来接管')}
                      </Button>
                    </>
                  ) : agentMode && agentStatus === 'paused' ? (
                    <>
                      {onResumeAgent && (
                        <Button size="sm" variant="ai" onClick={onResumeAgent}>
                          {uiText('继续下一步')}
                        </Button>
                      )}
                      <Button size="sm" variant="quiet" onClick={handleTakeover}>
                        {uiText('我来接管')}
                      </Button>
                    </>
                  ) : !agentMode ? (
                    <>
                      <Button
                        size="sm"
                        variant="ai"
                        onClick={() => {
                          if (isLast) {
                            onClose();
                          } else {
                            awaitingNextTargetRef.current = false;
                            setEffectiveStepIndex(effectiveIndex + 1);
                          }
                        }}
                      >
                        {uiText(isLast ? '完成' : '下一步')}
                      </Button>
                      <Button size="sm" variant="quiet" onClick={onClose}>
                        {uiText('结束')}
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" variant="quiet" onClick={handleTakeover}>
                      {uiText('我来接管')}
                    </Button>
                  )}
                </div>
              </div>
            </aside>
          )}
        </>
      )}
    </Portal>
  );
}
