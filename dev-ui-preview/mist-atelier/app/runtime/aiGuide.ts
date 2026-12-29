import React from 'react';
import {
  AiGuideOverlay,
  computeFieldGuideKey,
  findTopmostModal,
  isGuideElementVisible,
  readGuideElementLabel,
  resolveGuideElement,
  type AiGuideAction,
} from '../../../../components/mist/AiGuideOverlay';
import { ui, uiText } from '../../../../services/interfaceLanguage';
import {
  DEFAULT_AGENT_STEP_DELAY_MS,
  UiAgentExecutor,
  collectVisibleValidationErrors,
  hasExecutableAgentSteps,
  isBenignFormOpenerTarget,
  type AiGuideStep,
  type UiAgentExecutionState,
  type UiAgentStatus,
} from './uiAgentExecutor';
import { normalizeGuideAliasBase } from './viewAliases';

export { DEFAULT_AGENT_STEP_DELAY_MS, computeFieldGuideKey, resolveGuideElement };
export type { AiGuideAction, AiGuideStep, UiAgentStatus };

export const MAX_GUIDE_TARGETS = 80;
export const MAX_FORM_GUIDE_TARGETS = 96;
export const MAX_GUIDE_STEPS = 10;
export const MAX_CONTINUATION_ROUNDS = 6;
export const DEFAULT_CONTINUATION_SETTLE_MS = 120;
export const GUIDE_TARGET_KEY_RE = /^(?:field:[a-z0-9\u4e00-\u9fff._-]{1,64}(?:#\d{1,3})?|[a-z0-9][a-z0-9._-]{0,79})$/i;
export const DISALLOWED_GUIDE_TARGET_RE = /(?:^|\.)(?:manual|empty-manual|ask|assistant|help)(?:$|\.)/i;
const GUIDE_VIEW_RE = /^[a-z0-9/_:-]{1,80}$/i;
const CROSS_PAGE_WAIT_MS = 2500;
const SECTION_FALLBACK_WAIT_MS = 300;
const MAX_CURRENT_VALUE_LEN = 40;
const MAX_FIELD_OPTIONS = 12;
const MAX_SERIALIZED_FIELD_OPTIONS = 60;
const MAX_FIELD_OPTION_LEN = 48;
const MAX_GUIDE_FILL_VALUE_LENGTH = 4000;
const ALLOWED_GUIDE_ACTIONS = new Set<AiGuideAction>(['highlight', 'navigate', 'click', 'fill', 'select', 'confirm_gate']);

export type GuideTargetKind = 'button' | 'tab' | 'input' | 'link' | 'section';

export type GuideTargetDescriptor = {
  key: string;
  label: string;
  kind: GuideTargetKind;
  active?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  required?: boolean;
  currentValue?: string;
  options?: string[];
  inModal?: boolean;
  sensitive?: boolean;
};

export type ActiveAiGuide = {
  steps: AiGuideStep[];
  activeIndex: number;
  /** 跨页自动续接时展示的上下文横幅文案（如「已进入「新建订单」· 继续引导」）。 */
  contextBanner?: string;
  /** 切页后等待新页面懒加载锚点挂载的过渡标记。 */
  awaitingViewMount?: boolean;
  /** 是否处于 UI-Agent 协同执行模式。 */
  agentMode?: boolean;
  /** 协同执行顶部状态条的极短状态提示。 */
  agentStatusText?: string;
};

export type AiGuideContinuationContext = {
  intent: string;
  round: number;
  completedSteps: number;
  /** 本轮协作触发来源：voice 为实时语音界面协同，drawer 为悬浮窗文字交互。 */
  origin?: 'voice' | 'drawer';
  /** 是否在人工接管或暂停人工改动后重新交回小竹续接。 */
  resumedAfterHumanIntervention?: boolean;
  /** 当前页面可见的表单校验错误（如有），防止续接盲目重试「下一步」。 */
  validationErrors?: string[];
  /** 当前续接请求的取消信号（不可枚举挂载，便于取消/重开引导时即时中止在途 SSE）。 */
  readonly signal?: AbortSignal;
};

export type AiGuideResumableTakeover = {
  intent: string;
  round: number;
  completedSteps: number;
  origin: AiGuideOrigin;
  allowAutoDiscardUnsaved: boolean;
};

export type AiGuideOrigin = 'voice' | 'drawer';

export type StartGuideOptions = {
  intent?: string;
  origin?: AiGuideOrigin;
  /** 仅当用户在当前话术中明确同意放弃本地未保存表单或确认离开时置 true。 */
  allowAutoDiscardUnsaved?: boolean;
};

export type ResumeTakeoverOptions = {
  originOverride?: AiGuideOrigin;
  extraInstruction?: string;
};

export type AiGuideContextValue = {
  activeGuide: ActiveAiGuide | null;
  agentStatus: UiAgentStatus;
  /** 人工接管后保留的可续接会话摘要；关闭、切账号或开始新引导后清除。 */
  resumableTakeover: AiGuideResumableTakeover | null;
  startGuide: (steps: readonly AiGuideStep[], options?: StartGuideOptions) => boolean;
  startLocalPageGuide: (view: string) => boolean;
  stopGuide: () => void;
  pauseGuide: () => void;
  resumeGuide: () => void;
  takeoverGuide: () => void;
  /** 人工接管改完页面后，重新扫描当前页面最新状态并交回小竹继续推进。 */
  resumeFromTakeover: (options?: ResumeTakeoverOptions) => boolean;
  /** 放弃接管后的可续接提示。 */
  dismissTakeover: () => void;
  retryGuide: () => void;
  setStepIndex: (index: number) => void;
};

const ALLOWED_KINDS = new Set<GuideTargetKind>(['button', 'tab', 'input', 'link', 'section']);

const ALLOWED_BUSINESS_GUIDE_KEYS = new Set(['order-source.manual']);

/** 判定锚点键是否属于被禁用的元入口（使用手册 / 问小竹 / 帮助等，严禁套娃引导）。 */
export function isDisallowedGuideTarget(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (!normalized || ALLOWED_BUSINESS_GUIDE_KEYS.has(normalized)) return false;
  return DISALLOWED_GUIDE_TARGET_RE.test(normalized);
}

const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/g;
const LATIN_CHAR_RE = /[A-Za-z]/g;

function isLatinDominant(text: string): boolean {
  const latinMatches = text.match(LATIN_CHAR_RE);
  if (!latinMatches || latinMatches.length < 3) return false;
  const cjkMatches = text.match(CJK_CHAR_RE);
  return latinMatches.length > (cjkMatches ? cjkMatches.length : 0);
}

function collapseText(raw: string | null | undefined, maxLen: number, latinMaxLen?: number): string {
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

function isDropdownTrigger(el: HTMLElement): boolean {
  if (el.getAttribute('aria-haspopup') !== 'menu') return false;
  return (
    el.hasAttribute('data-ai-guide-options')
    || el.hasAttribute('data-ai-guide-value')
    || el.classList.contains('mist-chip')
  );
}

function findDirectInteractiveChild(el: HTMLElement): HTMLElement | null {
  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  if (
    tag === 'input'
    || tag === 'textarea'
    || tag === 'select'
    || tag === 'button'
    || tag === 'a'
    || role === 'button'
    || role === 'tab'
    || role === 'combobox'
    || role === 'radiogroup'
    || role === 'searchbox'
    || role === 'switch'
    || role === 'checkbox'
    || role === 'radio'
    || role === 'link'
    || role === 'option'
  ) {
    return null;
  }
  const directRadioGroup = el.querySelectorAll<HTMLElement>('[role="radiogroup"]');
  if (directRadioGroup.length === 1) return directRadioGroup[0];
  const directForm = findDirectFormControl(el);
  if (directForm) return directForm;
  const candidates = Array.from(
    el.querySelectorAll<HTMLElement>(
      'button[aria-haspopup="menu"], button, [role="checkbox"], [role="switch"], [role="combobox"], [role="radio"], [role="button"]',
    ),
  ).filter(child => !child.closest('[data-ai-guide-ignore="true"]') && !child.classList.contains('mist-search-clear'));
  return candidates.length === 1 ? candidates[0] : null;
}

function inferTargetKind(el: HTMLElement, innerControl?: HTMLElement | null): GuideTargetKind {
  if (isDropdownTrigger(el) || (innerControl && isDropdownTrigger(innerControl))) {
    return 'input';
  }
  const explicit = el.dataset.aiGuideKind as GuideTargetKind | undefined;
  if (explicit && ALLOWED_KINDS.has(explicit)) return explicit;
  const role = el.getAttribute('role');
  if (role === 'tab') return 'tab';
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || role === 'combobox' || role === 'radiogroup' || role === 'searchbox' || role === 'switch' || role === 'checkbox' || role === 'radio') {
    return 'input';
  }
  if (tag === 'a' || role === 'link') return 'link';
  if ((role === 'row' || tag === 'tr') && el.getAttribute('data-clickable') === 'true') return 'link';
  if (tag === 'button' || role === 'button' || role === 'row' || role === 'option' || role === 'menuitem' || role === 'menuitemradio') return 'button';
  if (innerControl) {
    const innerKind = inferTargetKind(innerControl);
    if (innerKind !== 'section') return innerKind;
  }
  if (el.querySelector('input, textarea, select')) return 'input';
  return 'section';
}

function readActiveState(el: HTMLElement): boolean {
  return (
    el.getAttribute('aria-selected') === 'true'
    || el.getAttribute('aria-pressed') === 'true'
    || el.getAttribute('aria-checked') === 'true'
    || el.getAttribute('aria-current') === 'page'
    || el.getAttribute('data-active') === 'true'
  );
}

function readExplicitSensitivity(el: HTMLElement, inner?: HTMLElement | null): boolean | undefined {
  const check = (node: HTMLElement | null | undefined): boolean | undefined => {
    if (!node) return undefined;
    const direct = node.getAttribute('data-ai-sensitive') ?? node.dataset?.aiSensitive;
    if (direct === 'true') return true;
    if (direct === 'false') return false;
    // ActionMenu 中的危险菜单项（data-tone="bad"）强制视为敏感动作，触发人工确认门禁
    const role = (node.getAttribute('role') ?? '').toLowerCase();
    if (role === 'menuitem' && node.dataset?.tone === 'bad') return true;
    return undefined;
  };
  const innerVal = check(inner);
  if (innerVal !== undefined) return innerVal;
  const selfVal = check(el);
  if (selfVal !== undefined) return selfVal;
  const ancestor = (inner ?? el).closest?.('[data-ai-sensitive]');
  const inherited = ancestor?.getAttribute('data-ai-sensitive');
  if (inherited === 'true') return true;
  if (inherited === 'false') return false;
  return undefined;
}

function isDisabledByFieldset(el: HTMLElement): boolean {
  try { if (el.matches(':disabled')) return true; } catch { /* ignore */ }
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    if (cur.tagName === 'FIELDSET' && (cur as HTMLFieldSetElement).disabled) {
      const firstLegend = Array.from(cur.children).find(child => child.tagName === 'LEGEND');
      if (!firstLegend || !firstLegend.contains(el)) return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function readDisabledState(el: HTMLElement): { disabled?: boolean; disabledReason?: string } {
  const isReadOnly =
    (el as HTMLInputElement).readOnly === true
    || el.getAttribute('aria-readonly') === 'true';
  const disabled =
    (el as HTMLButtonElement).disabled === true
    || el.getAttribute('aria-disabled') === 'true'
    || el.hasAttribute('data-disabled')
    || isDisabledByFieldset(el)
    || isReadOnly;
  if (!disabled) return {};
  const reason = collapseText(
    el.dataset.aiGuideDisabledReason
      || el.getAttribute('title')
      || el.getAttribute('aria-description')
      || '',
    100,
    180,
  );
  if (reason) return { disabled: true, disabledReason: reason };
  return isReadOnly ? { disabled: true, disabledReason: '只读字段不可修改' } : { disabled: true };
}

function isSidebarNavTargetEligible(node: HTMLElement, root: HTMLElement | Document): boolean {
  const candidate: HTMLElement | null = node;
  if (isGuideElementVisible(candidate, root)) return true;
  if (!node.isConnected || node.closest('[hidden], [inert]')) return false;
  const side = node.closest<HTMLElement>('.mist-side');
  if (!side || side.closest('[hidden], [inert]')) return false;
  const sideHiddenOnMobile = !side.hasAttribute('data-menu-open') && window.getComputedStyle(side).display === 'none';
  const sideRect = side.getBoundingClientRect();
  const insideClosedNavGroup = sideRect.width > 0 && sideRect.height > 0 && Boolean(node.closest('.mist-nav-group[data-closed]'));
  if (!sideHiddenOnMobile && !insideClosedNavGroup) return false;
  for (let cur: HTMLElement | null = node; cur && cur !== side; cur = cur.parentElement) {
    const style = window.getComputedStyle(cur);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  }
  return true;
}

const DISALLOWED_FIELD_LABEL_RE = /^(?:问小竹|使用手册|帮助|help)$/i;
const FORM_CONTROL_SELECTOR = 'input:not([type="hidden"]):not([type="file"]), textarea, select, [role="combobox"], [role="radiogroup"], [role="switch"], [role="checkbox"], button[role="radio"], [role="radio"], button.mist-chip[aria-haspopup="menu"], button[aria-haspopup="menu"][data-ai-guide-options]';
const RESERVED_FOOTER_BUTTON_SELECTOR = '.mist-form-footer button, .mist-form-foot button, .mist-form-dock button, .mist-sticky-foot button, .mist-dialog-foot button, .mist-drawer-foot button, .mist-mail-composer-foot button';
const PRIMARY_BUTTON_SELECTOR = 'button[type="submit"], button[data-variant="primary"], button[data-variant="ai"], button[data-variant="danger"], button[data-variant="white"], button.mist-back, .mist-vsteps > button, button.mist-step, button[aria-haspopup="menu"], .mist-mail-navitem';
const SCOPED_ACTION_BUTTON_SELECTOR = '.mist-page-head button, .mist-toolbar button, .mist-action-bar button, .mist-card-h button, .mist-form-foot button, .mist-form-footer button, .mist-sticky-foot button, .mist-mail-composer-foot button';
const INTERACTIVE_SEMANTIC_SELECTOR = '[role="tab"], button[aria-pressed]:not(.mist-preset-chip), .mist-chip:not(.mist-preset-chip)';
const CLICKABLE_CARD_SELECTOR = 'button.mist-task, button.mist-card.mist-stat, .mist-related > button';
const MAIL_ITEM_SELECTOR = 'button[role="option"].mist-mail-item';
const CLICKABLE_ROW_SELECTOR = 'div[role="row"][data-clickable="true"], tr[data-clickable="true"]';
const OVERLAY_FIELD_QUERY_SELECTOR = 'input:not([type="hidden"]), textarea, select, [role="combobox"], [role="switch"], [role="checkbox"], [role="radio"], [role="tab"], [role="option"], [role="menuitem"], [role="menuitemradio"], [role="row"][data-clickable="true"], button, [role="button"], a[href]';
const FULL_PAGE_FORM_SELECTOR = '.mist-wizard, .mist-mail-composer, form.mist-form, [data-ai-guide-form="true"]';
const MAX_CLICKABLE_ROWS = 8;
const MAX_CLICKABLE_CARDS = 8;
const MAX_MAIL_ITEMS = 5;
const MAX_RESERVED_FOOTER_BUTTONS = 6;
const MAX_GENERAL_BODY_BUTTONS = 14;
const MAX_ROW_ACTION_BUTTONS = 10;
const MAX_FLOATING_MENU_ITEMS = 12;
const INTENT_STOPWORDS_RE = /^(?:订单管理|订单列表|订单|操作|帮我|请帮我|进去|点进|点开|打开|提交|主单审批|审批|查看|一下|这个|那个|当前|页面|帮我点|给我|我想|需要|进行|处理|办理)$/;

function extractIntentTokens(intentHint?: string): string[] {
  const raw = (intentHint ?? '')
    .toLowerCase()
    .match(/[a-z]{2,4}-[a-z0-9-]{2,}|[a-z0-9]{4,}|[\u4e00-\u9fff]{2,}/gi) ?? [];
  return Array.from(new Set(raw)).filter(t => !INTENT_STOPWORDS_RE.test(t));
}

function scoreTextByIntentTokens(text: string, tokens: readonly string[]): number {
  if (!tokens.length || !text) return 0;
  const lower = text.toLowerCase();
  let score = 0;
  for (const tok of tokens) {
    if (lower.includes(tok)) score += /^[a-z]{2,4}-/.test(tok) ? 10 : 3;
  }
  return score;
}

/** 若按钮或下拉操作菜单位于 DataTable 表格行内，读取该行首列短名称作为展示上下文前缀，帮助模型区分不同行的同名按钮。 */
function readTableRowContextPrefix(node: HTMLElement): string {
  const row = node.closest<HTMLElement>('.mist-tr:not(.mist-thead), tbody tr, [role="row"]:not(.mist-thead)');
  if (!row || row === node) return '';
  const firstCell = row.querySelector<HTMLElement>(':scope > [role="cell"], :scope > td');
  if (!firstCell || firstCell.contains(node)) return '';
  const raw = (firstCell.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  return collapseText(raw, 18, 32);
}
const DYNAMIC_ADD_ROW_BUTTON_RE = /(?:添加|新增|增加)(?:一行|明细|来源条目|条目|行|一笔|规格|尺码|颜色|卷号|成分|项目|纤维|工序|特殊加工|一?卷|装箱行|测量点|面料实测|实测|条件|候选|来样|参考样)|^(?:添加|新增|增加)\s*(?:行|明细|条目|条件|测量点|实测|候选|一?卷|工序|纤维|来样|参考样)$|^(?:上一步|下一步|返回.*|取消|关闭|继续编辑|放弃更改离开|编辑|查看.*|详情|展开.*|收起.*|筛选.*|重置.*|刷新|上一页|下一页|新建.*|新增.*|录入.*|试算.*|核算.*|预览.*|补齐余下.*|逐项配比|收起配比.*|按颜色.*|填写面料规格.*|分色分码.*|抄送.*|带入要求|按标准参数填入|同步到数量)|\b(?:add\s+(?:row|line|item|fiber|stage|roll|condition|point|sample)|next|prev|previous|back|edit|cancel|close|filter|reset|refresh)\b/i;

function truncateCurrentValue(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (cleaned.length <= MAX_CURRENT_VALUE_LEN) return cleaned;
  return `${cleaned.slice(0, MAX_CURRENT_VALUE_LEN - 1)}…`;
}

function truncateFieldOption(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (cleaned.length <= MAX_FIELD_OPTION_LEN) return cleaned;
  return `${cleaned.slice(0, MAX_FIELD_OPTION_LEN - 1)}…`;
}

function parseAiGuideOptions(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  let candidates: string[] = [];
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        candidates = parsed.map(item => (typeof item === 'string' ? item : String(item ?? '')));
      }
    } catch {
      candidates = trimmed.split(/\r?\n/);
    }
  } else {
    candidates = trimmed.split(/\r?\n/);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    if (out.length >= MAX_SERIALIZED_FIELD_OPTIONS) break;
    const text = truncateFieldOption(item);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function slugifySemanticFieldToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s/\\|:,;()（）[\]【】{}<>!?！？'"`~@#$%^&*+=]+/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fff._-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 64);
}

/** 统一复用 AiGuideOverlay 的标签推导，保证扫描与定位语义 100% 一致。 */
function readEnhancedGuideLabel(el: HTMLElement): string {
  return readGuideElementLabel(el);
}

function findDirectFormControl(el: HTMLElement): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null {
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  }
  const controls = el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    'input:not([type="hidden"]):not([type="file"]), textarea, select',
  );
  return controls.length === 1 ? controls[0] : null;
}

const SENSITIVE_FIELD_KEYWORD_RE = /(?:^|\s)(?:api\s*keys?|secret|password|passwd|passphrase|pwd|bank\s*account|account\s*no|account\s*number|iban|swift|bic|routing\s*no|routing\s*number|tax\s*id|tax\s*(?:registration\s*)?(?:no|number)|tin|card\s*no|card\s*number|credit\s*card)(?:\s|$)/i;
const SENSITIVE_TOKEN_RE = /(?:^|\s)token(?:\s|$)/i;
const NON_SECRET_TOKEN_RE = /\btoken\s*(?:count|usage|limit|quota|budget|cost|price|size|length|len|rate|num|number|ttl|expir\w*|type|format)\b/i;
const SENSITIVE_ZH_FIELD_RE = /(?:密码|口令|密钥|授权码|凭据|银行账号|收款账号|付款账号|开户账号|卡号|税号|税务登记|统一社会信用代码)/;

function isPasswordField(control: HTMLElement): boolean {
  if (control instanceof HTMLInputElement && (control.type || '').toLowerCase() === 'password') {
    return true;
  }
  if (control.getAttribute('data-password-input') === 'true') {
    return true;
  }
  if (control.getAttribute('data-ai-sensitive') === 'true' || Boolean(control.closest?.('[data-ai-sensitive="true"]'))) {
    return true;
  }
  const autoComplete = (control.getAttribute('autocomplete') ?? '').toLowerCase();
  if (autoComplete.includes('password') || autoComplete.includes('one-time-code')) {
    return true;
  }
  const fieldLabel = control.closest?.('.mist-field')?.querySelector?.('.mist-field-label')?.textContent
    ?? control.closest?.('label')?.textContent;
  const attrs = [
    control.getAttribute('name'),
    control.getAttribute('id'),
    control.getAttribute('aria-label'),
    control.getAttribute('data-profile-field'),
    readGuideElementLabel(control),
    fieldLabel,
  ];
  for (const raw of attrs) {
    if (!raw) continue;
    if (SENSITIVE_ZH_FIELD_RE.test(raw)) return true;
    const normalized = raw
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[_./:-]+/g, ' ')
      .trim();
    if (!normalized) continue;
    if (SENSITIVE_FIELD_KEYWORD_RE.test(normalized)) return true;
    if (SENSITIVE_TOKEN_RE.test(normalized) && !NON_SECRET_TOKEN_RE.test(normalized)) return true;
  }
  return false;
}

function selectPrioritizedOptions(allOpts: readonly string[], intentHint?: string): string[] {
  if (!allOpts.length) return [];
  const hintLower = (intentHint ?? '').trim().toLowerCase();
  const ordered = hintLower
    ? [
        ...allOpts.filter(opt => opt.length >= 2 && hintLower.includes(opt.toLowerCase())),
        ...allOpts.filter(opt => !(opt.length >= 2 && hintLower.includes(opt.toLowerCase()))),
      ]
    : [...allOpts];
  if (ordered.length <= MAX_FIELD_OPTIONS) return ordered;
  return [
    ...ordered.slice(0, MAX_FIELD_OPTIONS - 1),
    `…(共 ${ordered.length} 项，更多项可直接 select 匹配)`,
  ];
}

export function isSensitiveGuideElement(control: HTMLElement): boolean {
  return isPasswordField(control);
}

function readFormControlMeta(
  el: HTMLElement,
  intentHint?: string,
  innerControl?: HTMLElement | null,
): Pick<GuideTargetDescriptor, 'required' | 'currentValue' | 'options'> {
  const control = findDirectFormControl(el);
  const meta: Pick<GuideTargetDescriptor, 'required' | 'currentValue' | 'options'> = {};
  const sourceEl = (!control && innerControl) ? innerControl : el;

  const fieldWrap = sourceEl.closest('.mist-field') ?? el.closest('.mist-field');
  const required = Boolean(
    el.getAttribute('aria-required') === 'true'
    || sourceEl.getAttribute('aria-required') === 'true'
    || (control && ((control as HTMLInputElement).required === true || control.getAttribute('aria-required') === 'true'))
    || fieldWrap?.hasAttribute('data-required')
    || Boolean(fieldWrap?.querySelector('.mist-field-label em')),
  );
  if (required) meta.required = true;

  const sensitive = isPasswordField(control ?? sourceEl)
    || (sourceEl !== el && isPasswordField(el))
    || (control != null && control !== sourceEl && isPasswordField(sourceEl));
  if (sensitive) return meta;

  if (control) {
    {
      const explicitOptions = parseAiGuideOptions(
        control.dataset.aiGuideOptions ?? el.dataset.aiGuideOptions,
      );
      const explicitValue = truncateCurrentValue(
        control.dataset.aiGuideValue ?? el.dataset.aiGuideValue ?? '',
      );

      if (control instanceof HTMLSelectElement) {
        const selected = control.selectedOptions?.[0];
        const isUnselectedPlaceholder = control.value === '' && (!selected || selected.value === '');
        const val = explicitValue || (isUnselectedPlaceholder ? '' : truncateCurrentValue(selected?.textContent || control.value || ''));
        if (val) meta.currentValue = val;
        if (explicitOptions.length) {
          meta.options = selectPrioritizedOptions(explicitOptions, intentHint);
        } else {
          const allOpts: string[] = [];
          const optSeen = new Set<string>();
          for (const opt of Array.from(control.options)) {
            if (opt.disabled && !opt.value) continue;
            const text = truncateFieldOption((opt.textContent ?? '') || opt.value);
            if (!text || optSeen.has(text)) continue;
            optSeen.add(text);
            allOpts.push(text);
          }
          const picked = selectPrioritizedOptions(allOpts, intentHint);
          if (picked.length) meta.options = picked;
        }
      } else if (control instanceof HTMLInputElement && (control.type === 'checkbox' || control.type === 'radio')) {
        meta.currentValue = control.checked ? 'true' : 'false';
      } else {
        const val = truncateCurrentValue(control.value ?? '') || explicitValue;
        if (val) meta.currentValue = val;
        if (explicitOptions.length) {
          meta.options = selectPrioritizedOptions(explicitOptions, intentHint);
        } else if (control instanceof HTMLInputElement && control.list) {
          const allOpts: string[] = [];
          const optSeen = new Set<string>();
          for (const opt of Array.from(control.list.options)) {
            if (opt.disabled) continue;
            const text = truncateFieldOption(opt.label || opt.value || opt.textContent || '');
            if (!text || optSeen.has(text)) continue;
            optSeen.add(text);
            allOpts.push(text);
          }
          const picked = selectPrioritizedOptions(allOpts, intentHint);
          if (picked.length) meta.options = picked;
        }
      }
    }
    return meta;
  }

  const sourceRole = sourceEl.getAttribute('role');
  if (sourceRole === 'radiogroup') {
    const radios = Array.from(sourceEl.querySelectorAll<HTMLElement>('[role="radio"], input[type="radio"]'));
    const radioOpts: string[] = [];
    const optSeen = new Set<string>();
    let chosenLabel = '';
    for (const radio of radios) {
      if ((radio as HTMLButtonElement).disabled || radio.getAttribute('aria-disabled') === 'true') continue;
      if (isPasswordField(radio)) continue;
      const ariaLabel = radio.getAttribute('aria-label')?.trim();
      const boldEl = !ariaLabel ? radio.querySelector<HTMLElement>('b') : null;
      let rawOptText = ariaLabel ?? '';
      if (!rawOptText && boldEl) {
        const clone = boldEl.cloneNode(true) as HTMLElement;
        for (const hidden of clone.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
        rawOptText = (clone.textContent ?? '').trim();
      }
      if (!rawOptText) rawOptText = (radio.textContent ?? '').trim();
      const optText = truncateFieldOption(rawOptText);
      if (optText && !optSeen.has(optText)) {
        optSeen.add(optText);
        radioOpts.push(optText);
      }
      const checked = radio instanceof HTMLInputElement
        ? radio.checked
        : radio.getAttribute('aria-checked') === 'true';
      if (checked && optText && !chosenLabel) {
        chosenLabel = truncateCurrentValue(optText);
      }
    }
    if (chosenLabel) meta.currentValue = chosenLabel;
    const picked = selectPrioritizedOptions(radioOpts, intentHint);
    if (picked.length) meta.options = picked;
    return meta;
  }

  if (sourceRole === 'switch' || sourceRole === 'checkbox' || sourceRole === 'radio') {
    const ariaChecked = sourceEl.getAttribute('aria-checked');
    const checked = ariaChecked === 'true'
      || (ariaChecked === null && (sourceEl.getAttribute('data-state') === 'checked' || sourceEl.getAttribute('data-checked') === 'true'));
    meta.currentValue = checked ? 'true' : 'false';
    return meta;
  }

  if (
    sourceRole === 'combobox'
    || isDropdownTrigger(sourceEl)
    || sourceEl.hasAttribute('data-ai-guide-options')
    || sourceEl.hasAttribute('data-ai-guide-value')
    || el.hasAttribute('data-ai-guide-options')
    || el.hasAttribute('data-ai-guide-value')
  ) {
    const rawComboVal = sourceEl.dataset.aiGuideValue
      || el.dataset.aiGuideValue
      || sourceEl.getAttribute('aria-valuetext')
      || (sourceEl.getAttribute('aria-haspopup') === 'menu' ? '' : sourceEl.textContent)
      || '';
    const cleanComboVal = truncateCurrentValue(rawComboVal);
    if (cleanComboVal && !/^(?:请选择.*|选择.*|select\b.*|--|—)$/i.test(cleanComboVal)) {
      meta.currentValue = cleanComboVal;
    }
    const explicitOptions = parseAiGuideOptions(sourceEl.dataset.aiGuideOptions ?? el.dataset.aiGuideOptions);
    if (explicitOptions.length) {
      meta.options = selectPrioritizedOptions(explicitOptions, intentHint);
    } else {
      const listboxId = sourceEl.getAttribute('aria-controls') || sourceEl.getAttribute('aria-owns');
      const listbox = listboxId && typeof document !== 'undefined' ? document.getElementById(listboxId) : null;
      if (listbox) {
        const opts: string[] = [];
        const optSeen = new Set<string>();
        for (const opt of Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'))) {
          if (opts.length >= MAX_SERIALIZED_FIELD_OPTIONS) break;
          if ((opt as HTMLButtonElement).disabled || opt.getAttribute('aria-disabled') === 'true') continue;
          const text = truncateFieldOption(opt.textContent ?? '');
          if (!text || optSeen.has(text)) continue;
          optSeen.add(text);
          opts.push(text);
        }
        const picked = selectPrioritizedOptions(opts, intentHint);
        if (picked.length) meta.options = picked;
      }
    }
  }

  return meta;
}

/**
 * 扫描当前可见的 [data-ai-guide] 业务控件元素与主区域/顶层弹窗真实表单控件（默认在 .mist-root 内）。
 * 1) 顶层阻塞式 Modal 打开时实行严格隔离：仅扫描 topModal 内部控件，绝不混入被遮挡的底层画布或侧栏；
 * 2) 非模态场景按 Tier 1 表单控件 → Tier 2 业务操作/工具栏/步骤按钮 → Tier 3 页签/非预设筛选 chip → Tier 4 限量卡片/邮件/表格行分桶扫描，
 *    自动排除 .mist-preset-chip，全页向导/表单内压低侧栏保留配额以防表单底部字段被挤掉，上限 64 项。
 */
export function scanVisibleGuideTargets(root?: ParentNode | null, intentHint?: string): GuideTargetDescriptor[] {
  if (typeof document === 'undefined') return [];
  const scope: ParentNode = root ?? document.querySelector('.mist-root') ?? document;
  const rootEl = scope instanceof HTMLElement ? scope : null;
  const visibilityRoot: HTMLElement | Document = rootEl ?? document;
  const seen = new Set<string>();
  const fieldKeyCounts = new Map<string, number>();
  const scannedNodes = new Set<HTMLElement>();
  const results: GuideTargetDescriptor[] = [];

  const topModal = findTopmostModal(visibilityRoot);

  const collect = (
    nodes: Iterable<HTMLElement>,
    opts: { allowCollapsedMobileSide?: boolean; skipInsideSide?: boolean; navOnly?: boolean; inModal?: boolean; limit?: number } = {},
  ) => {
    const cap = opts.limit ?? MAX_GUIDE_TARGETS;
    for (const node of nodes) {
      if (results.length >= cap) break;
      if (opts.skipInsideSide && node.closest('.mist-side')) continue;
      if (node.closest('[data-ai-guide-ignore="true"], .mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) continue;
      const key = (node.dataset.aiGuide ?? '').trim();
      if (!key || seen.has(key) || !GUIDE_TARGET_KEY_RE.test(key) || isDisallowedGuideTarget(key)) continue;
      if (opts.navOnly && !key.startsWith('nav.')) continue;
      const visible = opts.allowCollapsedMobileSide
        ? isSidebarNavTargetEligible(node, visibilityRoot)
        : isGuideElementVisible(node, visibilityRoot);
      if (!visible) continue;

      seen.add(key);
      scannedNodes.add(node);
      const innerControl = findDirectFormControl(node);
      const innerInteractive = innerControl ?? findDirectInteractiveChild(node);
      if (innerControl) scannedNodes.add(innerControl);
      if (innerInteractive) scannedNodes.add(innerInteractive);
      if (
        (node.getAttribute('role') ?? '').toLowerCase() === 'radiogroup'
        || (innerInteractive?.getAttribute('role') ?? '').toLowerCase() === 'radiogroup'
      ) {
        const rgRoot = (node.getAttribute('role') ?? '').toLowerCase() === 'radiogroup' ? node : innerInteractive!;
        for (const radioChild of rgRoot.querySelectorAll<HTMLElement>('[role="radio"], input[type="radio"]')) {
          scannedNodes.add(radioChild);
        }
      }

      const kind = inferTargetKind(node, innerInteractive);
      const label = collapseText(
        node.dataset.aiGuideLabel
          || (kind === 'input' ? readEnhancedGuideLabel(innerInteractive ?? node) : '')
          || node.getAttribute('aria-label')
          || innerInteractive?.dataset.aiGuideLabel
          || innerInteractive?.getAttribute('aria-label')
          || node.textContent
          || node.getAttribute('title')
          || innerInteractive?.getAttribute('title')
          || key,
        48,
        96,
      ) || key;
      const active = readActiveState(node) || Boolean(innerInteractive && readActiveState(innerInteractive));
      const nodeDisabled = readDisabledState(node);
      const innerDisabled = innerInteractive ? readDisabledState(innerInteractive) : {};
      const disabledMeta: { disabled?: boolean; disabledReason?: string } = (nodeDisabled.disabled || innerDisabled.disabled)
        ? {
            disabled: true,
            ...(nodeDisabled.disabledReason || innerDisabled.disabledReason
              ? { disabledReason: nodeDisabled.disabledReason || innerDisabled.disabledReason }
              : {}),
          }
        : {};
      const hasFormMetaSource = (
        kind === 'input'
        || node.hasAttribute('data-ai-guide-options')
        || node.hasAttribute('data-ai-guide-value')
        || Boolean(innerInteractive?.hasAttribute('data-ai-guide-options') || innerInteractive?.hasAttribute('data-ai-guide-value'))
      );
      const formMeta = hasFormMetaSource
        ? readFormControlMeta(node, intentHint, innerInteractive)
        : {};
      const inModal = Boolean(opts.inModal || (topModal && topModal.contains(node)));
      const sensitive = readExplicitSensitivity(node, innerInteractive);

      results.push({
        key,
        label,
        kind,
        ...(active ? { active: true } : {}),
        ...disabledMeta,
        ...formMeta,
        ...(inModal ? { inModal: true } : {}),
        ...(sensitive !== undefined ? { sensitive } : {}),
      });
    }
  };

  const collectSemanticFields = (
    container: ParentNode,
    inModal: boolean,
    limit = MAX_GUIDE_TARGETS,
    tier1Limit = limit,
    isFullPageForm = false,
  ) => {
    const intentTokens = extractIntentTokens(intentHint);
    // 预计算与 AiGuideOverlay.resolveGuideElement 100% 同序的真实文档出现序号（1-based），确保意图重排后 field:<slug>#N 仍精准命中同一 DOM 节点
    const docOccurrenceByNode = new Map<HTMLElement, number>();
    const docKeyCounts = new Map<string, number>();
    for (const candidate of container.querySelectorAll<HTMLElement>(OVERLAY_FIELD_QUERY_SELECTOR)) {
      if (candidate.closest('[data-ai-guide-ignore="true"], .mist-side, .mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) continue;
      if (!isGuideElementVisible(candidate, visibilityRoot)) continue;
      const computed = computeFieldGuideKey(candidate);
      if (!computed) continue;
      const nextCount = (docKeyCounts.get(computed) ?? 0) + 1;
      docKeyCounts.set(computed, nextCount);
      docOccurrenceByNode.set(candidate, nextCount);
    }

    const pushSemanticNode = (
      node: HTMLElement,
      options: { allowRowSuffix?: boolean; cap?: number; includeRowContext?: boolean } = {},
    ): boolean => {
      const effectiveCap = options.cap ?? limit;
      if (results.length >= effectiveCap) return false;
      if (scannedNodes.has(node)) return false;
      // 任何已挂 data-ai-guide（含被拦截元入口/非法键/重复键；带显式 data-ai-guide 的 .mist-preset-chip 已在 collect 阶段优先采集）不走语义兜底重复采集
      if (node.hasAttribute('data-ai-guide')) return false;
      if (node.classList.contains('mist-preset-chip') || node.closest('.mist-preset-chip')) return false;
      if (node.closest('[data-ai-guide-ignore="true"], .mist-side, .mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) return false;
      if (!isGuideElementVisible(node, visibilityRoot)) return false;

      const labelRaw = readEnhancedGuideLabel(node);
      if (labelRaw && DISALLOWED_FIELD_LABEL_RE.test(labelRaw)) return false;
      const tagLower = node.tagName.toLowerCase();
      if ((tagLower === 'button' || tagLower === 'a') && node.getAttribute('role') !== 'combobox' && !labelRaw) return false;

      let baseKey = computeFieldGuideKey(node);
      if (!baseKey && labelRaw) {
        const slug = slugifySemanticFieldToken(labelRaw);
        if (slug) baseKey = `field:${slug}`;
      }
      if (!baseKey || !GUIDE_TARGET_KEY_RE.test(baseKey) || isDisallowedGuideTarget(baseKey)) return false;

      const docOccurrence = docOccurrenceByNode.get(node);
      let key = baseKey;
      let duplicateIndex = 1;
      if (docOccurrence && docOccurrence > 1) {
        if (!options.allowRowSuffix) return false;
        const exactSuffixed = `${baseKey}#${docOccurrence}`;
        if (!GUIDE_TARGET_KEY_RE.test(exactSuffixed) || seen.has(exactSuffixed)) return false;
        key = exactSuffixed;
        duplicateIndex = docOccurrence;
      } else if (seen.has(baseKey)) {
        if (!options.allowRowSuffix) return false;
        duplicateIndex = (fieldKeyCounts.get(baseKey) ?? 1) + 1;
        while (seen.has(`${baseKey}#${duplicateIndex}`)) duplicateIndex += 1;
        const suffixed = `${baseKey}#${duplicateIndex}`;
        if (!GUIDE_TARGET_KEY_RE.test(suffixed)) return false;
        key = suffixed;
      }
      fieldKeyCounts.set(baseKey, Math.max(fieldKeyCounts.get(baseKey) ?? 0, duplicateIndex));

      seen.add(key);
      scannedNodes.add(node);
      if ((node.getAttribute('role') ?? '').toLowerCase() === 'radiogroup') {
        for (const radioChild of node.querySelectorAll<HTMLElement>('[role="radio"], input[type="radio"]')) {
          scannedNodes.add(radioChild);
        }
      }
      const explicitSensitive = readExplicitSensitivity(node);
      const isClickableDataRow = (node.getAttribute('role') === 'row' || tagLower === 'tr')
        && node.getAttribute('data-clickable') === 'true';
      let displayLabelRaw = labelRaw;
      if (isClickableDataRow) {
        const cells = Array.from(node.querySelectorAll<HTMLElement>(':scope > [role="cell"], :scope > td'));
        if (cells.length >= 2) {
          const headText = (cells[0]?.textContent ?? '').replace(/\s+/g, ' ').trim();
          const pillText = Array.from(node.querySelectorAll<HTMLElement>('.mist-pill'))
            .map(p => (p.textContent ?? '').replace(/\s+/g, ' ').trim())
            .filter(Boolean)
            .slice(-1)[0] ?? '';
          if (headText) {
            const compactHead = collapseText(headText, 30, 56);
            displayLabelRaw = pillText && !compactHead.includes(pillText)
              ? `${compactHead}（${collapseText(pillText, 12, 24)}）`
              : compactHead;
          }
        }
      } else if (options.includeRowContext || node.getAttribute('aria-haspopup') === 'menu') {
        const rowPrefix = readTableRowContextPrefix(node);
        if (rowPrefix && displayLabelRaw && !displayLabelRaw.includes(rowPrefix)) {
          displayLabelRaw = `${rowPrefix} · ${displayLabelRaw}`;
        }
      }
      const baseLabel = collapseText(displayLabelRaw || baseKey.slice(6), 44, 90) || key;
      const label = duplicateIndex > 1 && !baseLabel.includes(' · ') ? `${baseLabel} #${duplicateIndex}` : baseLabel;
      const kind = inferTargetKind(node);
      const active = readActiveState(node);
      const disabledMeta = readDisabledState(node);
      const formMeta = (kind === 'input' || node.hasAttribute('data-ai-guide-options') || node.hasAttribute('data-ai-guide-value'))
        ? readFormControlMeta(node, intentHint)
        : {};
      const sensitive = explicitSensitive !== undefined
        ? explicitSensitive
        : (isClickableDataRow && !inModal ? false : undefined);

      results.push({
        key,
        label,
        kind,
        ...(active ? { active: true } : {}),
        ...disabledMeta,
        ...formMeta,
        ...(inModal ? { inModal: true } : {}),
        ...(sensitive !== undefined ? { sensitive } : {}),
      });
      return true;
    };

    // 预先统计并保留底栏操作按钮配额（上一步/下一步/取消/提交/保存等），确保高密度多行表单永不截断底栏主按钮
    const reservedFooterButtons = Array.from(container.querySelectorAll<HTMLElement>(RESERVED_FOOTER_BUTTON_SELECTOR))
      .filter(btn => {
        if (scannedNodes.has(btn) || btn.hasAttribute('data-ai-guide')) return false;
        if (btn.closest('[data-ai-guide-ignore="true"], .mist-side, .mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) return false;
        const role = (btn.getAttribute('role') ?? '').toLowerCase();
        if (role === 'tab' || role === 'radio' || btn.classList.contains('mist-search-clear')) return false;
        return isGuideElementVisible(btn, visibilityRoot);
      })
      .slice(0, MAX_RESERVED_FOOTER_BUTTONS);
    const footerReserve = reservedFooterButtons.length;
    const effectiveTier1Cap = Math.max(results.length, tier1Limit - footerReserve);

    // Tier 1: 全部真实表单/筛选控件优先入队，绝不被预设 chip / 列表行挤掉（为底栏按钮留出硬性配额）
    for (const node of container.querySelectorAll<HTMLElement>(FORM_CONTROL_SELECTOR)) {
      if (results.length >= effectiveTier1Cap) break;
      pushSemanticNode(node, { allowRowSuffix: true, cap: effectiveTier1Cap });
    }

    // 立即将预留的底栏主操作/翻页/取消按钮入队，确保高密度表单底栏永不被挤出配额
    for (const footerBtn of reservedFooterButtons) {
      if (results.length >= Math.max(limit, tier1Limit)) break;
      pushSemanticNode(footerBtn, { allowRowSuffix: true, cap: Math.max(limit, tier1Limit) });
    }

    // Tier 2: 真实业务主操作 / 向导步骤 / 页头 / 工具栏 / 操作栏 / 表单底栏 / 邮件目录按钮
    if (results.length < limit) {
      if (inModal) {
        const modalButtons = container.querySelectorAll<HTMLElement>(
          'button:not(.mist-preset-chip):not([role="tab"]):not([role="radio"]):not([role="checkbox"]):not([role="switch"]), [role="button"]:not(.mist-preset-chip)',
        );
        for (const btn of modalButtons) {
          if (results.length >= limit) break;
          pushSemanticNode(btn, { allowRowSuffix: true });
        }
      } else {
        for (const btn of container.querySelectorAll<HTMLElement>(PRIMARY_BUTTON_SELECTOR)) {
          if (results.length >= limit) break;
          pushSemanticNode(btn, { allowRowSuffix: true });
        }
        if (results.length < limit) {
          for (const btn of container.querySelectorAll<HTMLElement>(SCOPED_ACTION_BUTTON_SELECTOR)) {
            if (results.length >= limit) break;
            const role = (btn.getAttribute('role') ?? '').toLowerCase();
            if (role === 'tab' || role === 'radio' || btn.classList.contains('mist-search-clear')) continue;
            pushSemanticNode(btn, { allowRowSuffix: true });
          }
        }
        // 非模态场景下额外纳入动态新增明细行 / 返回 / 取消 / 编辑等通用按钮
        if (results.length < limit) {
          const buttons = container.querySelectorAll<HTMLElement>('button, [role="button"]');
          for (const btn of buttons) {
            if (results.length >= limit) break;
            if (scannedNodes.has(btn) || btn.hasAttribute('data-ai-guide') || btn.classList.contains('mist-preset-chip')) continue;
            const label = readEnhancedGuideLabel(btn);
            if (!label || !DYNAMIC_ADD_ROW_BUTTON_RE.test(label)) continue;
            pushSemanticNode(btn, { allowRowSuffix: true, includeRowContext: true });
          }
        }
        // Tier 2B: 非全页向导/表单场景下兜底覆盖卡片正文、详情面板等非表格区域中的默认/quiet 普通业务按钮与链接，消除隐形按钮盲区（全页表单内避免无关正文按钮稀释字段与「下一步」权重）
        if (!isFullPageForm && results.length < limit) {
          const bodyButtons = Array.from(
            container.querySelectorAll<HTMLElement>(
              'button:not(.mist-preset-chip):not([role="tab"]):not([role="radio"]):not([role="checkbox"]):not([role="switch"]), [role="button"]:not(.mist-preset-chip), a[href]',
            ),
          ).filter(btn => {
            if (scannedNodes.has(btn) || btn.hasAttribute('data-ai-guide')) return false;
            if (btn.classList.contains('mist-search-clear') || btn.classList.contains('mist-preset-chip')) return false;
            if (btn.closest('.mist-tr, tbody tr, [role="row"], .mist-side, [data-ai-guide-ignore="true"], .mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) return false;
            return isGuideElementVisible(btn, visibilityRoot);
          });
          const prioritizedBodyButtons = intentTokens.length > 0 && bodyButtons.length > MAX_GENERAL_BODY_BUTTONS
            ? [...bodyButtons].sort((a, b) => scoreTextByIntentTokens(readEnhancedGuideLabel(b), intentTokens) - scoreTextByIntentTokens(readEnhancedGuideLabel(a), intentTokens))
            : bodyButtons;
          let bodyBtnCount = 0;
          for (const btn of prioritizedBodyButtons) {
            if (results.length >= limit || bodyBtnCount >= MAX_GENERAL_BODY_BUTTONS) break;
            if (pushSemanticNode(btn, { allowRowSuffix: true })) {
              bodyBtnCount += 1;
            }
          }
        }
      }
    }

    // Tier 3: 页签与非预设切换/筛选 chip
    if (results.length < limit) {
      for (const node of container.querySelectorAll<HTMLElement>(INTERACTIVE_SEMANTIC_SELECTOR)) {
        if (results.length >= limit) break;
        pushSemanticNode(node, { allowRowSuffix: true });
      }
    }

    // Tier 4: 可点击任务/指标/关联卡片、邮件列表项、DataTable 可点击列表行与表格行内操作按钮（均设配额上限，防挤占表单字段）
    if (!inModal && results.length < limit) {
      let cardCount = 0;
      for (const card of container.querySelectorAll<HTMLElement>(CLICKABLE_CARD_SELECTOR)) {
        if (results.length >= limit || cardCount >= MAX_CLICKABLE_CARDS) break;
        if (pushSemanticNode(card, { allowRowSuffix: true })) {
          cardCount += 1;
        }
      }
    }
    if (results.length < limit) {
      let mailCount = 0;
      for (const mailItem of container.querySelectorAll<HTMLElement>(MAIL_ITEM_SELECTOR)) {
        if (results.length >= limit || mailCount >= MAX_MAIL_ITEMS) break;
        if (pushSemanticNode(mailItem, { allowRowSuffix: true })) {
          mailCount += 1;
        }
      }
    }
    if (results.length < limit) {
      let rowCount = 0;
      const rawRows = Array.from(container.querySelectorAll<HTMLElement>(CLICKABLE_ROW_SELECTOR));
      const prioritizedRows = intentTokens.length > 0 && rawRows.length > MAX_CLICKABLE_ROWS
        ? [...rawRows].sort((a, b) => scoreTextByIntentTokens(b.textContent ?? '', intentTokens) - scoreTextByIntentTokens(a.textContent ?? '', intentTokens))
        : rawRows;
      for (const row of prioritizedRows) {
        if (results.length >= limit || rowCount >= MAX_CLICKABLE_ROWS) break;
        if (pushSemanticNode(row, { allowRowSuffix: true })) {
          rowCount += 1;
        }
      }
    }
    // Tier 4B: 表格行内操作按钮（如非整行点击 DataTable 里的查看/编辑/核销/放行按钮），自动拼接行首单号上下文并按意图关键词优先入队
    if (!inModal && results.length < limit) {
      const rawRowButtons = Array.from(
        container.querySelectorAll<HTMLElement>(
          '.mist-tr:not(.mist-thead) button:not(.mist-preset-chip), .mist-tr:not(.mist-thead) [role="button"]:not(.mist-preset-chip), .mist-tr:not(.mist-thead) a[href], tbody tr button:not(.mist-preset-chip), tbody tr [role="button"]:not(.mist-preset-chip), tbody tr a[href]',
        ),
      ).filter(btn => {
        if (scannedNodes.has(btn) || btn.hasAttribute('data-ai-guide')) return false;
        if (btn.classList.contains('mist-search-clear')) return false;
        if (btn.closest('thead, th, .mist-thead, [data-ai-guide-ignore="true"], .mist-side, .mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) return false;
        return isGuideElementVisible(btn, visibilityRoot);
      });
      const prioritizedRowButtons = intentTokens.length > 0 && rawRowButtons.length > MAX_ROW_ACTION_BUTTONS
        ? [...rawRowButtons].sort((a, b) => {
            const rowA = a.closest<HTMLElement>('.mist-tr, tr');
            const rowB = b.closest<HTMLElement>('.mist-tr, tr');
            const scoreA = scoreTextByIntentTokens(`${rowA?.textContent ?? ''} ${readEnhancedGuideLabel(a)}`, intentTokens);
            const scoreB = scoreTextByIntentTokens(`${rowB?.textContent ?? ''} ${readEnhancedGuideLabel(b)}`, intentTokens);
            return scoreB - scoreA;
          })
        : rawRowButtons;
      let rowBtnCount = 0;
      for (const btn of prioritizedRowButtons) {
        if (results.length >= limit || rowBtnCount >= MAX_ROW_ACTION_BUTTONS) break;
        if (pushSemanticNode(btn, { allowRowSuffix: true, includeRowContext: true })) {
          rowBtnCount += 1;
        }
      }
    }
  };

  // 0. 优先扫描当前打开的 Portal 浮动菜单（<ActionMenu> / <Dropdown> / 组织菜单等挂在 document.body 上的 [role="menu"]）
  const collectOpenFloatingMenuItems = (inModalScope: boolean, cap: number) => {
    if (typeof document === 'undefined' || results.length >= cap) return;
    const menus = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]')).filter(menu => {
      if (menu.closest('[data-ai-guide-ignore="true"], .mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) return false;
      if (!isGuideElementVisible(menu, document)) return false;
      if (topModal) {
        if (topModal.contains(menu)) return true;
        const owner = menu.dataset.mistOwner;
        if (owner) return owner === topModal.id;
        return !menu.closest('.mist-canvas, .mist-side');
      }
      return true;
    });
    let menuItemCount = 0;
    for (const menu of menus) {
      const items = menu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]');
      for (const item of items) {
        if (results.length >= cap || menuItemCount >= MAX_FLOATING_MENU_ITEMS) break;
        if (scannedNodes.has(item) || !isGuideElementVisible(item, document)) continue;
        const labelRaw = readEnhancedGuideLabel(item);
        if (!labelRaw || DISALLOWED_FIELD_LABEL_RE.test(labelRaw)) continue;
        const baseKey = computeFieldGuideKey(item) || `field:${slugifySemanticFieldToken(labelRaw)}`;
        if (!baseKey || !GUIDE_TARGET_KEY_RE.test(baseKey) || isDisallowedGuideTarget(baseKey)) continue;
        let key = baseKey;
        let duplicateIndex = 1;
        if (seen.has(baseKey)) {
          duplicateIndex = (fieldKeyCounts.get(baseKey) ?? 1) + 1;
          while (seen.has(`${baseKey}#${duplicateIndex}`)) duplicateIndex += 1;
          const suffixed = `${baseKey}#${duplicateIndex}`;
          if (!GUIDE_TARGET_KEY_RE.test(suffixed)) continue;
          key = suffixed;
        }
        fieldKeyCounts.set(baseKey, duplicateIndex);
        seen.add(key);
        scannedNodes.add(item);
        const sensitive = readExplicitSensitivity(item);
        const active = readActiveState(item);
        const disabledMeta = readDisabledState(item);
        const label = collapseText(labelRaw, 44, 90) || key;
        results.push({
          key,
          label: duplicateIndex > 1 ? `${label} #${duplicateIndex}` : label,
          kind: 'button',
          ...(active ? { active: true } : {}),
          ...disabledMeta,
          ...(inModalScope ? { inModal: true } : {}),
          ...(sensitive !== undefined ? { sensitive } : {}),
        });
        menuItemCount += 1;
      }
    }
  };

  // 1. 顶层阻塞式模态弹窗严格隔离（P1-1）：仅扫描弹窗内部控件（含归属本弹窗的 Portal 浮动菜单），放宽表单配额至 96，绝不附带被遮挡的底层画布或侧边栏导航
  if (topModal) {
    collectOpenFloatingMenuItems(true, MAX_FORM_GUIDE_TARGETS);
    collect(topModal.querySelectorAll<HTMLElement>('[data-ai-guide]'), { skipInsideSide: true, inModal: true, limit: MAX_FORM_GUIDE_TARGETS });
    collectSemanticFields(topModal, true, MAX_FORM_GUIDE_TARGETS, MAX_FORM_GUIDE_TARGETS);
    return results;
  }

  // 非模态页面预先估算可用侧栏 nav.* 数量，为其保留尾部配额；全页向导/表单内放宽上限至 96 并压低 nav 保留额度，确保高密度表单底栏永不截断
  const canvas = scope.querySelector<HTMLElement>('.mist-canvas');
  const formSearchRoot: ParentNode = canvas ?? scope;
  const hasActiveFullPageForm = Array.from(formSearchRoot.querySelectorAll<HTMLElement>(FULL_PAGE_FORM_SELECTOR))
    .some(node => isGuideElementVisible(node, visibilityRoot));
  const effectiveMaxTargets = hasActiveFullPageForm ? MAX_FORM_GUIDE_TARGETS : MAX_GUIDE_TARGETS;
  const side = scope.querySelector<HTMLElement>('.mist-side');
  let navCount = 0;
  if (side) {
    const navSeen = new Set<string>();
    for (const node of side.querySelectorAll<HTMLElement>('[data-ai-guide]')) {
      const key = (node.dataset.aiGuide ?? '').trim();
      if (!key.startsWith('nav.') || navSeen.has(key) || !GUIDE_TARGET_KEY_RE.test(key) || isDisallowedGuideTarget(key)) continue;
      if (!isSidebarNavTargetEligible(node, visibilityRoot)) continue;
      navSeen.add(key);
    }
    navCount = navSeen.size;
  }
  const reservedNavSlots = hasActiveFullPageForm ? Math.min(navCount, 10) : Math.min(navCount, 28);
  const nonNavSemanticLimit = Math.max(16, effectiveMaxTargets - reservedNavSlots);
  const tier1Limit = hasActiveFullPageForm
    ? Math.max(nonNavSemanticLimit, effectiveMaxTargets - Math.min(navCount, 6))
    : nonNavSemanticLimit;

  // 2. 先采集已打开的 Portal 浮动菜单，再扫描主画布 .mist-canvas 与独立挂载的底栏 .mist-form-dock（FormFooter），补充其余非侧栏区域控件（兼容无外壳的单测与浮层）
  collectOpenFloatingMenuItems(false, nonNavSemanticLimit);
  const formDock = scope.querySelector<HTMLElement>('.mist-form-dock');
  if (canvas) {
    collect(canvas.querySelectorAll<HTMLElement>('[data-ai-guide]'), { skipInsideSide: true, limit: effectiveMaxTargets });
    if (formDock) {
      collect(formDock.querySelectorAll<HTMLElement>('[data-ai-guide]'), { skipInsideSide: true, limit: effectiveMaxTargets });
    }
    collectSemanticFields(canvas, false, nonNavSemanticLimit, tier1Limit, hasActiveFullPageForm);
    if (formDock) {
      collectSemanticFields(formDock, false, effectiveMaxTargets, effectiveMaxTargets, true);
    }
  }
  collect(scope.querySelectorAll<HTMLElement>('[data-ai-guide]'), { skipInsideSide: true, limit: effectiveMaxTargets });
  if (!canvas) {
    collectSemanticFields(scope, false, nonNavSemanticLimit, tier1Limit, hasActiveFullPageForm);
  }

  // 3. 最后追加侧边栏 .mist-side 内有权限的 nav.* 跨模块导航锚点（含折叠分组，仍严格拦截元入口）
  if (side) {
    collect(side.querySelectorAll<HTMLElement>('[data-ai-guide]'), {
      allowCollapsedMobileSide: true,
      navOnly: true,
      limit: effectiveMaxTargets,
    });
  }

  return results;
}

type LocalGuidePreset = {
  keys: readonly string[];
  title: string;
  tip: string;
  /** 是否为板块/页签切换项：若当前已处于 active 状态则跳过，且整体排在业务主动作之后。 */
  isTab?: boolean;
};

const PAGE_GUIDE_PRESETS: Readonly<Record<string, readonly LocalGuidePreset[]>> = {
  cockpit: [
    { keys: ['home.focus', 'home.focus-action'], title: '先处理今日焦点', tip: '优先跟进到期订单、紧急预警与待办事项。' },
    { keys: ['home.approvals'], title: '查看待办审批', tip: '进入审批列表核对单据并直接签批放行。' },
    { keys: ['home.new-todo'], title: '快速记一条待办', tip: '把临时跟进事项记入日程，防止遗漏交期。' },
    { keys: ['home.new-dev'], title: '发起新开发寻样', tip: '客户有新需求时，从这里一键建档打样。' },
    { keys: ['home.range'], title: '切换时间范围', tip: '按今日或本周查看待办与提醒节奏。' },
  ],
  orders: [
    { keys: ['orders.create'], title: '新建销售订单', tip: '手工录入客户 PO、贸易方式与订单明细。' },
    { keys: ['orders.bulk-import', 'orders.import'], title: '批量导入订单', tip: '下载模板填好后上传，一键批量建草稿单。' },
    { keys: ['orders.search'], title: '按单号或客户检索', tip: '输入订单号、PO 号或客户名快速定位。' },
    { keys: ['orders.status-filter'], title: '按状态筛选订单', tip: '快速过滤草稿、审批中或履约中的订单。' },
    { keys: ['orders.export'], title: '导出订单台账', tip: '将当前筛选范围内的订单导出核对。' },
    { keys: ['orders.tab.garment'], title: '切换成衣订单', tip: '集中查看成衣板块订单进度与交期状态。', isTab: true },
    { keys: ['orders.tab.fabric'], title: '切换面料订单', tip: '集中查看面料板块订单与坯布/成品履约。', isTab: true },
  ],
  'orders/new': [
    { keys: ['order-create.customer', 'orders-new.customer'], title: '先选定签约客户', tip: '选定客户后自动带出默认币种与结算条件。' },
    { keys: ['order-create.trade-scope', 'orders-new.trade-scope'], title: '确认内外销范围', tip: '内销自动走 CNY 轻路径，外贸保留报关退税。' },
    { keys: ['order-create.add-line', 'orders-new.lines'], title: '添加订单明细行', tip: '填写款号/品名、数量、单价及独立条目交期。' },
    { keys: ['order-create.next', 'orders-new.submit'], title: '进入下一步或保存', tip: '核对总金额无误后推进下一步并生成草稿。' },
    { keys: ['order-create.steps'], title: '按步骤完成建单', tip: '依次确认客户信息、条目明细与交付条款。' },
  ],
  'orders/detail': [
    { keys: ['order-detail.approval-bar', 'order-detail.approval', 'order-detail.submit-approval'], title: '提交或原地审批', tip: '上传 PO 或关联确认邮件后提审，或原地签批。' },
    { keys: ['order-detail.next-actions'], title: '按推荐推进下一步', tip: '根据当前履约阶段一键直达对应下游动作。' },
    { keys: ['order-detail.procurement'], title: '下达采购与委外', tip: '订单批准后直接建直采单或委外加工合同。' },
    { keys: ['order-detail.shipment'], title: '安排出运计划', tip: '大货就绪前可先排期，完工后发起正式出运。' },
    { keys: ['order-detail.docs'], title: '核对单据与依据', tip: '集中查阅合同附件、确认邮件与对外单证。' },
  ],
  development: [
    { keys: ['development.create'], title: '新建开发案或寻样', tip: '发起新款打样、面料开发或寻样任务。' },
    { keys: ['development.search'], title: '检索开发与寻样', tip: '按名称、款号或编号快速定位开发记录。' },
    { keys: ['development.view.board'], title: '切换阶段看板', tip: '按开发阶段查看进度并支持拖拽流转。' },
    { keys: ['development.tab.garment'], title: '查看成衣开发', tip: '切换至成衣打样与款式开发列表。', isTab: true },
    { keys: ['development.tab.fabric'], title: '查看面料开发', tip: '切换至面料研发与规格确认列表。', isTab: true },
    { keys: ['development.tab.sourcing'], title: '查看面料寻样', tip: '跟进找料需求、候选面料与答复确认。', isTab: true },
  ],
  'development/new': [
    { keys: ['dev-create.name'], title: '填写开发对象名称', tip: '输入拟开发款式或面料名称，便于全流程检索识别。' },
    { keys: ['dev-create.customer'], title: '选择对应客户', tip: '客户需求选定签约客户；内部开发可切换为内部需求。' },
    { keys: ['dev-create.next'], title: '进入下一步', tip: '完成当前步骤必填项后点击推进，自动校验字段。' },
    { keys: ['dev-create.submit'], title: '创建正式开发案', tip: '核对规格与工厂计划无误后提交，生成打样任务。' },
    { keys: ['dev-create.save-draft'], title: '暂存开发草稿', tip: '资料暂未齐全时可先存草稿，稍后从列表继续填写。' },
    { keys: ['dev-create.steps'], title: '按步骤完成建档', tip: '依次填写基本信息、规格、工厂计划与附件后提交。' },
  ],
  'development/detail': [
    { keys: ['dev-detail.sample'], title: '登记返样实物', tip: '收到工厂实样后登记编号、数量与时间。' },
    { keys: ['dev-detail.qc'], title: '录入 QC 评审报告', tip: '记录实测数据、外观缺陷与放行结论。' },
    { keys: ['dev-detail.confirm'], title: '保存需求方确认', tip: 'QC 通过后登记客户或内部认可意见。' },
    { keys: ['dev-detail.quote'], title: '基于本版发起报价', tip: '本版获批后一键带入报价单对外报价。' },
    { keys: ['dev-detail.order'], title: '基于本版直接下单', tip: '本版获批后直接带入新建销售订单。' },
    { keys: ['dev-detail.to-product', 'dev-detail.archive'], title: '转为产品档案或留档', tip: '将确认版本沉淀为数字档案或正式留档。' },
  ],
  products: [
    { keys: ['products.create'], title: '新建数字档案', tip: '手工录入面料、成衣或辅料的标准规格档案。' },
    { keys: ['products.from-version'], title: '从开发版本建档', tip: '挑选已通过 QC 的开发版本直接转档。' },
    { keys: ['products.import'], title: '批量导入产品档案', tip: '上传表格模板批量校验并导入数字档案。' },
    { keys: ['products.search'], title: '检索产品档案', tip: '按编码、品名或规格快速查找产品资料。' },
    { keys: ['products.tab.fabric'], title: '筛选面料档案', tip: '集中查看面料类产品的克重、幅宽与参考价。', isTab: true },
    { keys: ['products.tab.garment'], title: '筛选成衣档案', tip: '集中查看成衣类款式规格与客户编码。', isTab: true },
    { keys: ['products.tab.trimming'], title: '筛选辅料档案', tip: '集中查看纽扣、拉链等辅料规格档案。', isTab: true },
  ],
  invoices: [
    { keys: ['invoices.confirm'], title: '确认财务应收', tip: '核对票面金额与到期日后确认入账。' },
    { keys: ['invoices.reconcile'], title: '前往收款与核销', tip: '跳转到财务台账关联到账流水核销本票。' },
    { keys: ['invoices.collect'], title: '登记客户催收', tip: '记录催收沟通、承诺付款日与下次跟进。' },
    { keys: ['invoices.search'], title: '检索应收票据', tip: '按发票号、外部号、客户或订单快速定位。' },
    { keys: ['invoices.filter.overdue', 'invoices.filter.pending'], title: '筛选待确认或逾期票', tip: '快速聚焦待财务确认或已逾期的应收票据。' },
    { keys: ['invoices.import'], title: '导入期初应收', tip: '批量导入系统启用前的历史未结应收票据。' },
    { keys: ['invoices.export'], title: '导出应收台账', tip: '将当前筛选范围内的应收与账龄导出 CSV。' },
    { keys: ['invoices.open-payables'], title: '打开应付台账', tip: '进入财务管理查看并处理供应商应付票据。' },
    { keys: ['invoices.tab.ar'], title: '查看应收票据', tip: '查看全部商业发票、账龄与催收进度。', isTab: true },
    { keys: ['invoices.tab.ap'], title: '查看供应商应付', tip: '切换到供应商应付汇总与财务入口。', isTab: true },
  ],
  bom: [
    { keys: ['bom.create'], title: '新建参考成本表', tip: '录入物料用量、损耗与工费建立参考成本。' },
    { keys: ['bom.search'], title: '检索核算订单与来源', tip: '按订单号、客户或成本依据快速查找。' },
    { keys: ['bom.export'], title: '导出核算证据', tip: '将当前订单核算或来源明细导出为 CSV。' },
    { keys: ['bom.open-reports'], title: '打开订单实际核算', tip: '前往报表中心查看含费用与退税的实际毛利。' },
    { keys: ['bom.back-orders'], title: '返回核算工作台', tip: '切回按订单汇总的成本与利润核算视图。' },
    { keys: ['bom.tab.orders'], title: '查看订单核算', tip: '按订单核对参考成本、采购承诺与实际利润。', isTab: true },
    { keys: ['bom.tab.period'], title: '查看经营汇总', tip: '汇总已开票收入、采购成本与整体毛利。', isTab: true },
    { keys: ['bom.tab.sources'], title: '查看成本明细', tip: '逐条追溯采购、应收与未归属付款来源。', isTab: true },
    { keys: ['bom.tab.reference'], title: '维护参考成本', tip: '管理并确认单件物料与加工参考成本表。', isTab: true },
  ],
  'document-center': [
    { keys: ['documents.generate'], title: '生成出运单据', tip: '按出运与订单自动生成 CI、PL 等正式文件。' },
    { keys: ['documents.register'], title: '登记外部单据', tip: '手工登记提单、产地证等外部单据并传原件。' },
    { keys: ['documents.issue', 'documents.archive-external'], title: '签发或归档单据', tip: '核对文件无误后正式签发盖章或归档原件。' },
    { keys: ['documents.search'], title: '检索单据目录', tip: '按单据号、出运号、客户或订单快速查找。' },
    { keys: ['documents.export'], title: '导出单据台账', tip: '导出当前筛选单据的版本与签发清单。' },
    { keys: ['documents.tab.list'], title: '查看出运单据', tip: '管理全部草稿、已签发与历史单据版本。', isTab: true },
    { keys: ['documents.tab.letterhead'], title: '查看公司抬头', tip: '核对对外单据使用的中英文公司抬头资料。', isTab: true },
  ],
  risks: [
    { keys: ['risks.create'], title: '手工登记风险', tip: '针对订单、客户或供应商主动登记风险项。' },
    { keys: ['risks.register-signal'], title: '将预警登记为风险', tip: '把系统预警转为正式风险并指定负责人跟进。' },
    { keys: ['risks.ack'], title: '接手处理风险', tip: '确认接手当前风险，推进制定处置方案。' },
    { keys: ['risks.plan'], title: '制定处置方案', tip: '填写整改措施与计划完成日期并持续跟踪。' },
    { keys: ['risks.close'], title: '申请或确认关闭', tip: '填写关闭依据结束风险，高风险需主管审批。' },
    { keys: ['risks.export'], title: '导出风险台账', tip: '将当前预警或风险处置记录导出为 CSV。' },
    { keys: ['risks.tab.signals'], title: '查看风险预警', tip: '查看逾期应收、交期延误等自动监测预警。', isTab: true },
    { keys: ['risks.tab.ledger'], title: '查看风险台账', tip: '跟踪已登记风险的处置方案与审批进度。', isTab: true },
  ],
  claims: [
    { keys: ['claims.create'], title: '登记客诉案件', tip: '关联来源订单与发票登记客诉问题及附件。' },
    { keys: ['claims.submit-approval'], title: '提交处置审批', tip: '填写折让、退货或补发方案后提交审批。' },
    { keys: ['claims.execute'], title: '生成履行单据', tip: '审批通过后一键生成贷项通知单或退货单。' },
    { keys: ['claims.credit-apply', 'claims.credit-refund'], title: '贷项抵扣或退款', tip: '用贷项通知单抵扣客户发票或登记实际退款。' },
    { keys: ['claims.search'], title: '检索售后索赔', tip: '按案件号、问题描述或状态快速筛选客诉。' },
    { keys: ['claims.export'], title: '导出客诉台账', tip: '将当前筛选范围内的客诉与处置记录导出。' },
  ],
  reports: [
    { keys: ['reports.export-csv', 'reports.export-xlsx'], title: '导出报表数据', tip: '按当前筛选范围导出 CSV 或 Excel 表格。' },
    { keys: ['reports.fx-basis'], title: '切换折算口径', tip: '在实际结汇、月末暂估与报价预计间切换。' },
    { keys: ['reports.filter-currency'], title: '按币种筛选统计', tip: '聚焦单一币种查看销售额、毛利或账龄。' },
    { keys: ['reports.print'], title: '打印当前报表', tip: '调用浏览器打印预览输出当前分析报表。' },
    { keys: ['reports.tab.sales'], title: '查看客户销售额', tip: '按订单、出运或开票日统计各客户业绩。', isTab: true },
    { keys: ['reports.tab.margin'], title: '查看订单毛利', tip: '按汇率口径与退税情况核算合同毛利率。', isTab: true },
    { keys: ['reports.tab.actual'], title: '查看订单核算', tip: '核对含实际采购结算与费用的单笔实绩。', isTab: true },
    { keys: ['reports.tab.aging'], title: '查看应收账龄', tip: '按逾期区间排查各客户未收账款风险。', isTab: true },
    { keys: ['reports.tab.cash'], title: '查看资金月报', tip: '按月核对收付款、结汇、退税与净流入。', isTab: true },
    { keys: ['reports.tab.orders'], title: '查看订单进度', tip: '集中排查已逾期与 7 天内到期的在手订单。', isTab: true },
  ],
  relations: [
    { keys: ['relations.create'], title: '建立关系档案', tip: '统一登记客户、供应商、货代等合作组织。' },
    { keys: ['relations.search'], title: '搜索组织与联系人', tip: '按组织名、别名、编码或联系人快速查找。' },
    { keys: ['relations.filter-flag'], title: '筛选冻结或双身份', tip: '快速排查已冻结往来或客供一体组织。' },
    { keys: ['relations.hold', 'relations.screening', 'relations.edit'], title: '办理档案与风控', tip: '维护组织资料、登记合规筛查或冻结往来。' },
    { keys: ['relations.export'], title: '导出关系名录', tip: '将当前筛选的组织关系与联系人导出 CSV。' },
  ],
  seasons: [
    { keys: ['seasons.create'], title: '新建季节或展会', tip: '建立季节里程碑、趋势观察或展会活动档案。' },
    { keys: ['seasons.add-lead'], title: '录入展会线索', tip: '登记展会现场交换的客户名片与采购需求。' },
    { keys: ['seasons.convert-lead'], title: '线索一键转 CRM', tip: '将确认需求的展会线索直接转为客户与商机。' },
    { keys: ['seasons.export'], title: '导出季节与线索', tip: '将当前季节、趋势或展会线索导出为 CSV。' },
    { keys: ['seasons.tab.seasons'], title: '查看季节时间线', tip: '按季度跟踪里程碑与当季在手业务汇总。', isTab: true },
    { keys: ['seasons.tab.trends'], title: '查看趋势记录', tip: '管理面料、颜色与工艺趋势并关联产品档案。', isTab: true },
    { keys: ['seasons.tab.shows'], title: '查看展会与线索', tip: '跟踪参展记录、现场线索收集与转化进度。', isTab: true },
  ],
  marketing: [
    { keys: ['marketing.create'], title: '创建营销活动', tip: '录入活动期间、预算、目标客户与主推产品。' },
    { keys: ['marketing.leads'], title: '管理活动线索', tip: '跟进本活动收集的客户线索并转化至 CRM。' },
    { keys: ['marketing.search'], title: '搜索营销活动', tip: '按活动名称、编号或负责人快速定位。' },
    { keys: ['marketing.filter.overdue'], title: '筛选跟进逾期', tip: '优先处理线索跟进已逾期的营销活动。' },
    { keys: ['marketing.view.board'], title: '切换活动看板', tip: '按策划、进行、完成阶段总览营销活动。' },
    { keys: ['marketing.export'], title: '导出活动台账', tip: '将当前筛选的营销活动与预算支出导出。' },
  ],
  calendar: [
    { keys: ['calendar.create'], title: '新建业务日程', tip: '安排跟进提醒、重复日程并关联具体单据。' },
    { keys: ['calendar.today'], title: '快速回到今天', tip: '一键定位到当日业务日程与到期事项。' },
    { keys: ['calendar.view.month', 'calendar.view.week'], title: '切换周月视图', tip: '按周或整月视角安排与核对业务节奏。' },
    { keys: ['calendar.mine-only'], title: '只看我的日程', tip: '过滤仅展示由我负责或参与的日程安排。' },
    { keys: ['calendar.refresh'], title: '刷新最新日程', tip: '同步最新的业务交期与团队共享日程。' },
  ],
  'business-tools': [
    { keys: ['tools.length-input'], title: '换算面料长度', tip: '输入数值实时换算米、码、厘米与英寸。' },
    { keys: ['tools.shortcuts'], title: '直达常用业务计算', tip: '快速进入退税定价、成本核算与报表工具。' },
  ],
  account: [
    { keys: ['account.section.appearance'], title: '切换外观与语言', tip: '调整浅色/深色主题、界面密度与中英文。', isTab: true },
    { keys: ['account.section.security'], title: '管理账号安全', tip: '修改登录密码、换绑邮箱或下线其他设备。', isTab: true },
    { keys: ['account.section.connections'], title: '管理 Agent 连接', tip: '配置短期或长期 MCP 凭据接入外部助手。', isTab: true },
    { keys: ['account.section.activity'], title: '查看 Agent 记录', tip: '审计外部与内置助手在账号下的执行留痕。', isTab: true },
    { keys: ['account.section.profile'], title: '查看个人资料', tip: '核对姓名、所属部门、小组与头像设置。', isTab: true },
  ],
  procurement: [
    { keys: ['procurement.create'], title: '新建采购合同', tip: '关联销售订单条目，填写供应商、交期与单价。' },
    { keys: ['procurement.batch-create'], title: '批量创建采购单', tip: '按同一订单多条明细一次批量生成采购草稿。' },
    { keys: ['procurement.tab.purchase'], title: '管理采购订单', tip: '查看并跟进面料/成品采购合同及收货进度。', isTab: true },
    { keys: ['procurement.tab.processing'], title: '管理委外加工', tip: '跟进染整或成衣加工合同、发料与损耗核算。', isTab: true },
    { keys: ['procurement.tab.rfq'], title: '向供应商询价', tip: '发起并对比多家供应商报价后择优下单。', isTab: true },
  ],
  'production-board': [
    { keys: ['production.release'], title: '办理开产放行', tip: '确认尺码与产前样齐备后点此放行开产。' },
    { keys: ['production.board'], title: '查看生产看板', tip: '点击卡片登记尺码、产前样并推进相邻工序。' },
    { keys: ['production.tab.garment'], title: '成衣生产进度', tip: '按裁剪、车缝、包装与终期 QC 阶段跟进。', isTab: true },
    { keys: ['production.tab.fabric'], title: '面料生产跟进', tip: '查看染整与委外加工分支的投料与回交。', isTab: true },
  ],
  'qc-workbench': [
    { keys: ['qc.claim'], title: '领取检验任务', tip: '先领单锁定任务归属，再按标准开展检验。' },
    { keys: ['qc.submit-report'], title: '提交检验报告', tip: '录入抽样结果与放行结论，自动回写履约状态。' },
    { keys: ['qc.create-patrol'], title: '发起巡检记录', tip: '大货生产途中随时登记现场巡检与异常留痕。' },
    { keys: ['qc.tab.pending'], title: '查看待检任务', tip: '集中筛选待领单的来料、产前样与尾期检验。', isTab: true },
  ],
  shipments: [
    { keys: ['shipment-detail.ci'], title: '原地签发商业发票', tip: '生成并预览 CI，加盖电子公章后一键签发。' },
    { keys: ['shipment-detail.pl'], title: '原地签发装箱单', tip: '核对箱单或码单明细，原地签发加盖公章 PL。' },
    { keys: ['shipment-detail.customs'], title: '一键建报关草稿', tip: '外贸批次直达外贸报关页完成归类与放行。' },
    { keys: ['shipment-detail.depart'], title: '登记实际离港', tip: '完成单证准备与放行后登记离港更新状态。' },
    { keys: ['shipping-plans.create'], title: '新建出运计划', tip: '大货在产即可先建排期，FOB 目的港可暂空。' },
    { keys: ['shipping-plans.convert'], title: '一键转正式出运', tip: '排期就绪后直接转为正式出运单（SHP）。' },
    { keys: ['shipments.create'], title: '直接新建正式出运', tip: '选择待出运订单条目与货源路径发起批次。' },
    { keys: ['shipments.tab.plans'], title: '先看货运出运计划', tip: '跨多张 PO 提前编排船期，实时查看待发余量。', isTab: true },
    { keys: ['shipments.tab.list'], title: '进入正式出运列表', tip: '查看全部在途、准备中与已离港的出运批次。', isTab: true },
  ],
  'shipments:plans': [
    { keys: ['shipping-plans.create'], title: '新建出运计划', tip: '大货在产即可先建排期，FOB 目的港可暂空。' },
    { keys: ['shipping-plans.convert'], title: '一键转正式出运', tip: '排期就绪后直接转为正式出运单（SHP）。' },
    { keys: ['shipments.tab.list'], title: '进入正式出运列表', tip: '查看全部在途、准备中与已离港的出运批次。', isTab: true },
  ],
  'shipments:execution': [
    { keys: ['shipment-detail.ci'], title: '原地签发商业发票', tip: '生成并预览 CI，加盖电子公章后一键签发。' },
    { keys: ['shipment-detail.pl'], title: '原地签发装箱单', tip: '核对箱单或码单明细，原地签发加盖公章 PL。' },
    { keys: ['shipment-detail.customs'], title: '一键建报关草稿', tip: '外贸批次直达外贸报关页完成归类与放行。' },
    { keys: ['shipment-detail.depart'], title: '登记实际离港', tip: '完成单证准备与放行后登记离港更新状态。' },
    { keys: ['shipments.create'], title: '直接新建正式出运', tip: '选择待出运订单条目与货源路径发起批次。' },
    { keys: ['shipments.tab.plans'], title: '先看货运出运计划', tip: '跨多张 PO 提前编排船期，实时查看待发余量。', isTab: true },
  ],
  'shipments:detail': [
    { keys: ['shipment-detail.ci'], title: '原地签发商业发票', tip: '生成并预览 CI，加盖电子公章后一键签发。' },
    { keys: ['shipment-detail.pl'], title: '原地签发装箱单', tip: '核对箱单或码单明细，原地签发加盖公章 PL。' },
    { keys: ['shipment-detail.customs'], title: '一键建报关草稿', tip: '外贸批次直达外贸报关页完成归类与放行。' },
    { keys: ['shipment-detail.depart'], title: '登记实际离港', tip: '完成单证准备与放行后登记离港更新状态。' },
  ],
  pricing: [
    { keys: ['pricing.fabric.calc-apply'], title: '算价并带入试算', tip: '将核定含税出厂价一键带入外币退税定价。' },
    { keys: ['pricing.save'], title: '保存定价方案', tip: '将试算结果存为方案，方便后续报价单引用。' },
    { keys: ['pricing.fabric.import-materials'], title: '批量导入原料价', tip: '下载模板一键批量更新常用原料含税参考价。' },
    { keys: ['pricing.fabric.new-standard'], title: '新建工厂核价标准', tip: '按供应商配置纱支工费、颜色米数与后整理。' },
    { keys: ['pricing.tab.fabric-cost'], title: '进入面料工艺核价', tip: '按克重、纤维配比与阶梯工费实时核算成本。', isTab: true },
    { keys: ['pricing.tab.fabric-standards'], title: '维护核价标准表', tip: '管理本公司私密原料参考价与工厂工艺阶梯。', isTab: true },
    { keys: ['pricing.tab.calculator'], title: '外币退税定价试算', tip: '模拟汇率、退税率与毛利，快速算出对外报价。', isTab: true },
  ],
  'payment-vouchers': [
    { keys: ['finance.register-receipt'], title: '登记客户到账', tip: '录入单笔收款水单，自动匹配同币种公司账户。' },
    { keys: ['finance.import-bank'], title: '批量导入银行流水', tip: '上传标准 CSV 流水表，快速批量入账待核销。' },
    { keys: ['finance.reconcile-confirm'], title: '核销到账与发票', tip: '将收款流水核销至商业发票或关联订单定金。' },
    { keys: ['finance.register-payment'], title: '登记供应商付款', tip: '付款申请双签通过后登记实付并生成凭证。' },
    { keys: ['finance.voucher-export'], title: '导出会计凭证', tip: '按期间汇总并导出标准凭证用于财务归档。' },
  ],
  'payment-vouchers:accounts': [
    { keys: ['finance.fx-period-rate'], title: '登记月末汇率', tip: '按月录入外币期末汇率，作为报表暂估与调汇依据。' },
    { keys: ['finance.fx-reval'], title: '办理期末调汇', tip: '试算并登记当月汇兑损益，冻结月末重估明细。' },
    { keys: ['finance.period-close'], title: '执行期末结账', tip: '完成银行与往来核对后锁定当月账务记录。' },
    { keys: ['finance.voucher-export'], title: '导出会计凭证', tip: '按期间汇总并导出标准凭证用于财务归档。' },
  ],
  'payment-vouchers:payables': [
    { keys: ['finance.payables.register-bill'], title: '登记供应商票据', tip: '收到供应商发票后按来源合同登记应付账单。' },
    { keys: ['finance.payables.import-opening'], title: '导入期初应付', tip: '批量导入系统启用前的历史未结供应商应付账单。' },
    { keys: ['finance.payables.submit-settlement'], title: '提交供应商结算', tip: '按实际收货与扣款核定合同结算金额供财务复核。' },
    { keys: ['finance.payables.request-payment'], title: '申请票据付款', tip: '勾选未付票据提交付款申请，审批通过后安排实付。' },
    { keys: ['finance.payables.register-plan'], title: '登记付款计划', tip: '按采购合同条款登记预付款或进度款计划。' },
    { keys: ['finance.payables.search'], title: '检索应付单据', tip: '按单号、供应商、发票号或采购合同快速定位。' },
  ],
  'payment-vouchers:records': [
    { keys: ['finance.register-receipt'], title: '登记客户到账', tip: '录入单笔收款水单，自动匹配同币种公司账户。' },
    { keys: ['finance.import-bank'], title: '批量导入银行流水', tip: '上传标准 CSV 流水表，快速批量入账待核销。' },
    { keys: ['finance.register-payment'], title: '登记供应商付款', tip: '付款申请双签通过后登记实付并生成凭证。' },
    { keys: ['finance.voucher-export'], title: '导出会计凭证', tip: '按期间汇总并导出标准凭证用于财务归档。' },
  ],
  approvals: [
    { keys: ['approvals.agent-batch'], title: '批量确认提议草稿', tip: '勾选多个低风险草稿提议后，点此一键批量确认生效。' },
    { keys: ['approvals.signature'], title: '填写审批手写签字', tip: '合同或资金放行前需在此手写签字留痕。' },
    { keys: ['approvals.approve'], title: '批准并放行单据', tip: '核对单据金额与依据无误后点此通过放行。' },
    { keys: ['approvals.tab.mine'], title: '查看待我审批', tip: '集中处理需要当前账号签批的业务单据。', isTab: true },
    { keys: ['approvals.tab.standby'], title: '查看下级待审', tip: '关注下级岗位待处理的审批事项与进度。', isTab: true },
  ],
  quotations: [
    { keys: ['quotation-editor.next'], title: '推进报价单下一步', tip: '确认客户与报价明细后点此进入下一环节并保存。' },
    { keys: ['quotations.create'], title: '新建对外报价单', tip: '录入客户、产品规格与单价，快速生成对外报价。' },
    { keys: ['quotations.submit-approval'], title: '提交报价审批', tip: '确认利润与条款后提审，通过后方可对外发送。' },
    { keys: ['quotations.convert'], title: '报价一键转订单', tip: '客户确认接受报价后，点此直接生成销售订单草稿。' },
    { keys: ['quotations.search'], title: '检索报价记录', tip: '按报价单号、客户或品名快速筛选历史报价。' },
  ],
  crm: [
    { keys: ['crm.create'], title: '新建客户档案', tip: '录入客户基础资料、币种与默认结算条款。' },
    { keys: ['crm.detail.new-quote'], title: '为客户新建报价', tip: '直接带入当前客户资料，发起新的对外报价单。' },
    { keys: ['crm.search'], title: '搜索客户与商机', tip: '输入客户名、联系人或国家快速定位档案。' },
    { keys: ['crm.tab.opportunities'], title: '切换商机跟进', tip: '查看各阶段客户商机、预计金额与下次跟进日。', isTab: true },
  ],
  suppliers: [
    { keys: ['suppliers.create'], title: '新建供应商档案', tip: '登记工厂或供应商资质、币种与收款账户信息。' },
    { keys: ['suppliers.rfq'], title: '发起供应商询价', tip: '向当前供应商发出询价单，记录并对比多方报价。' },
    { keys: ['suppliers.rate'], title: '登记供应商评估', tip: '按交期、品质与配合度记录评估分，辅助择优下单。' },
    { keys: ['suppliers.search'], title: '检索供应商名录', tip: '按名称、类别或主营工艺快速查找合作供应商。' },
  ],
  customs: [
    { keys: ['customs.create'], title: '新建报关草稿', tip: '关联待出运批次建立报关单，准备归类与申报。' },
    { keys: ['customs.items-generate'], title: '生成报关商品项', tip: '按出运明细自动汇总归并报关项与申报要素。' },
    { keys: ['customs.rebate-file'], title: '登记出口退税申报', tip: '匹配进项专票与报关单后登记退税申报记录。' },
    { keys: ['customs.lc-create'], title: '登记信用证信息', tip: '录入开证行、信用证号与交单期限，跟踪单证履约。' },
    { keys: ['customs.tab.rebate'], title: '切换出口退税', tip: '管理退税率版本、退税申报与退税到账勾稽。', isTab: true },
    { keys: ['customs.tab.lc'], title: '切换信用证管理', tip: '集中跟进外贸信用证开立、交单与收汇状态。', isTab: true },
  ],
  'customs:rebate': [
    { keys: ['customs.rebate-file'], title: '登记出口退税申报', tip: '匹配进项专票与报关单后登记退税申报记录。' },
    { keys: ['customs.tab.lc'], title: '切换信用证管理', tip: '集中跟进外贸信用证开立、交单与收汇状态。', isTab: true },
  ],
  'customs:lc': [
    { keys: ['customs.lc-create'], title: '登记信用证信息', tip: '录入开证行、信用证号与交单期限，跟踪单证履约。' },
    { keys: ['customs.tab.rebate'], title: '切换出口退税', tip: '管理退税率版本、退税申报与退税到账勾稽。', isTab: true },
  ],
  inventory: [
    { keys: ['inventory.receive-other'], title: '登记其他入库', tip: '手工录入期初、退料或调剂入库批次及数量。' },
    { keys: ['inventory.issue'], title: '登记库存出库', tip: '从当前批次扣减领料、发料或发货出库数量。' },
    { keys: ['inventory.transfer'], title: '办理库位调拨', tip: '将当前库存批次在仓库或库位间安全调拨转移。' },
    { keys: ['inventory.count'], title: '发起库存盘点', tip: '核对实物与账面结存差异并留痕调整库存。' },
    { keys: ['inventory.search'], title: '检索库存批次', tip: '按物料编码、批号或仓库快速查找结存明细。' },
  ],
  samples: [
    { keys: ['samples.create'], title: '新建样品档案', tip: '登记样衣或色卡编号、规格与当前存放位置。' },
    { keys: ['samples.sync'], title: '同步最新样品记录', tip: '从开发打样进度同步最新产出的样品条目。' },
    { keys: ['samples.search'], title: '检索样品与寄送', tip: '按样号、款号或客户快速定位样品与借出状态。' },
    { keys: ['samples.tab.requests'], title: '查看样品申请', tip: '处理客户寄样与内部借样申请并跟踪物流签收。', isTab: true },
  ],
  emails: [
    { keys: ['emails.compose'], title: '撰写新邮件', tip: '起草对外邮件并可一键关联订单、报价或附件。' },
    { keys: ['emails.sync'], title: '同步最新邮件', tip: '立即拉取已绑定邮箱的新来信与已发送记录。' },
    { keys: ['emails.ai-analyze'], title: 'AI 整理邮件', tip: '用小竹提取来信诉求、待办与关联单据，生成复核草稿。' },
    { keys: ['emails.ai-review'], title: '复核邮件资料', tip: '核对小竹从邮件抽取的业务字段并提交关联单据。' },
    { keys: ['emails.accounts'], title: '管理邮箱账号', tip: '绑定、停用或检查公司业务邮箱的收发配置。' },
    { keys: ['emails.search'], title: '搜索往来邮件', tip: '按发件人、主题或订单号快速检索业务往来邮件。' },
  ],
  'company-settings': [
    { keys: ['admin.create-account'], title: '新建员工账号', tip: '创建公司成员账号并分配对应岗位与数据范围。' },
    { keys: ['company-profile.legal-name'], title: '填写公司中文抬头', tip: '报价单、采购合同与对外单证默认引用此处抬头。' },
    { keys: ['company-profile.save'], title: '保存公司资料', tip: '核对无误后点击保存，新生成的单据将立即生效。' },
    { keys: ['admin.seals-register'], title: '登记公司电子章', tip: '上传并启用公司公章或单证章用于发票箱单签发。' },
    { keys: ['admin.section.jobs'], title: '配置岗位与权限', tip: '切换到岗位与权限板块，维护各岗位模块可见与操作范围。', isTab: true },
    { keys: ['admin.section.approvals'], title: '配置审批资格', tip: '切换到审批资格板块，指定各类业务单据的签批人。', isTab: true },
    { keys: ['admin.section.seals'], title: '进入印章管理', tip: '切换到公司印章板块查看与维护已登记电子章。', isTab: true },
  ],
  'company-settings:accounts': [
    { keys: ['admin.create-account'], title: '新建员工账号', tip: '创建公司成员账号并分配对应岗位与数据范围。' },
    { keys: ['admin.section.jobs'], title: '配置岗位与权限', tip: '切换到岗位与权限板块，维护各岗位模块可见与操作范围。', isTab: true },
    { keys: ['admin.section.seals'], title: '进入印章管理', tip: '切换到公司印章板块查看与维护已登记电子章。', isTab: true },
  ],
  'company-settings:jobs': [
    { keys: ['admin.section.approvals'], title: '配置审批资格', tip: '完成岗位权限调整后，核对各类业务审批资格配置。', isTab: true },
    { keys: ['admin.section.accounts'], title: '返回账号管理', tip: '回到成员账号列表，将配置好的岗位分配给具体员工。', isTab: true },
    { keys: ['admin.section.seals'], title: '进入印章管理', tip: '核对公司公章与单证章启用状态。', isTab: true },
  ],
  'company-settings:approvals': [
    { keys: ['admin.section.jobs'], title: '核对岗位与权限', tip: '确认审批人所在岗位已具备对应业务查看与审批权限。', isTab: true },
    { keys: ['admin.section.accounts'], title: '返回账号管理', tip: '回到成员账号列表，核对审批人账号启用与归属状态。', isTab: true },
    { keys: ['admin.section.seals'], title: '进入印章管理', tip: '核对合同与资金放行签批配套的公司电子章。', isTab: true },
  ],
  'company-settings:profile': [
    { keys: ['company-profile.legal-name'], title: '填写公司中文抬头', tip: '报价单、采购合同与对外单证默认引用此处抬头。' },
    { keys: ['company-profile.english-name'], title: '填写公司英文抬头', tip: '外贸 CI、PL 等英文单证将使用此处英文名称。' },
    { keys: ['company-profile.bank'], title: '补充出口与收款信息', tip: '填写税号、海关编码与收款银行信息便于对外开票。' },
    { keys: ['company-profile.save'], title: '保存公司资料', tip: '核对无误后点击保存，新生成的单据将立即生效。' },
    { keys: ['admin.section.seals'], title: '进入印章管理', tip: '抬头完善后可切换到印章板块登记公司电子章。', isTab: true },
  ],
  'company-settings:seals': [
    { keys: ['admin.seals-register'], title: '登记公司电子章', tip: '上传并启用公司公章或单证章用于发票箱单签发。' },
  ],
  'data-center': [
    { keys: ['data-center.import'], title: '进入迁入与期初', tip: '按顺序导入客户、供应商、产品及期初应收应付账款。' },
    { keys: ['data-center.export-issues'], title: '导出问题清单', tip: '将当前检测到的跨模块关联缺口导出为 CSV 核对。' },
    { keys: ['data-center.refresh'], title: '刷新公司数据', tip: '立即同步最新数据版本并重新核验关联完整性。' },
    { keys: ['data-center.tab.import'], title: '切换迁入与期初', tip: '前往基础资料批量导入与期初旧账确认面板。', isTab: true },
    { keys: ['data-center.tab.overview'], title: '查看数据总览', tip: '查看各业务模块记录统计与关联完整性检查结果。', isTab: true },
  ],
  'data-center:import': [
    { keys: ['data-center.import.customer'], title: '导入客户资料', tip: '下载模板填写客户档案后上传，一键批量建档。' },
    { keys: ['data-center.import.supplier'], title: '导入供应商资料', tip: '批量导入面料厂、加工厂与服务商档案及资质。' },
    { keys: ['data-center.import.product'], title: '导入产品档案', tip: '批量校验并导入面料、成衣或辅料数字档案。' },
    { keys: ['data-center.import.openingReceivable'], title: '导入期初应收', tip: '导入系统启用前未结客户应收票据，承接账龄跟踪。' },
    { keys: ['data-center.import.openingPayable'], title: '导入期初应付', tip: '导入系统启用前未结供应商应付票据，承接付款安排。' },
    { keys: ['data-center.no-opening'], title: '确认无历史旧账', tip: '如无期初未结往来，打开此开关即可完成开户核对。' },
    { keys: ['data-center.tab.overview'], title: '返回数据总览', tip: '切回数据总览核对记录数与关联完整性。', isTab: true },
  ],
  dashboard: [
    { keys: ['dashboard.orders'], title: '查看履行中订单', tip: '进入订单管理核对当前在手生产与交期进度。' },
    { keys: ['dashboard.overdue-orders'], title: '排查逾期订单', tip: '跳转到订单进度报表聚焦已过交期与临期订单。' },
    { keys: ['dashboard.overdue-invoices'], title: '跟进逾期应收', tip: '进入应收账龄报表排查各客户逾期未收账款。' },
    { keys: ['dashboard.risks'], title: '处理待办风险', tip: '查看并跟进当前未关闭的业务风险与预警。' },
    { keys: ['dashboard.aging-detail'], title: '查看账龄明细', tip: '按币种与逾期区间展开完整客户应收账龄报表。' },
    { keys: ['dashboard.tab.team'], title: '切换团队看板', tip: '查看团队成员在手订单、待办进度与周报督办。', isTab: true },
    { keys: ['dashboard.tab.overview'], title: '返回业务全景', tip: '切回全公司履行订单与应收账龄总览。', isTab: true },
    { keys: ['dashboard.refresh'], title: '刷新业务数据', tip: '重新读取最新公司经营汇总与看板指标。' },
  ],
  'dashboard:team': [
    { keys: ['dashboard.tab.overview'], title: '返回业务全景', tip: '切回全公司履行订单与应收账龄总览。', isTab: true },
  ],
  hr: [
    { keys: ['hr.create-dept'], title: '新建公司部门', tip: '建立业务、采购或品控等组织部门架构。' },
    { keys: ['hr.create-team'], title: '新建业务小组', tip: '在部门下组建协作小组并配置数据协作边界。' },
    { keys: ['hr.tab.people'], title: '切换人员花名册', tip: '查看并维护员工所属部门、小组及岗位归属。', isTab: true },
  ],
};

const MODAL_GUIDE_PRESETS: readonly LocalGuidePreset[] = [
  { keys: ['order-source.manual'], title: '手工新建订单', tip: '进入建单向导，逐项填写客户与订单明细。' },
  { keys: ['order-source.quotation'], title: '从报价转单', tip: '挑选客户已接受的报价，一键生成订单草稿。' },
  { keys: ['order-import.template'], title: '下载标准模板', tip: '先下载标准表格模板，按列填好订单明细。' },
  { keys: ['order-import.upload'], title: '上传订单明细表', tip: '点击或拖入填好的 .xlsx / .csv 文件校验。' },
  { keys: ['order-import.submit'], title: '开始导入订单', tip: '确认无校验错误后点击，一键生成草稿订单。' },
  { keys: ['finance.account-save'], title: '保存银行账户', tip: '核对币种、期初日期与余额后保存公司账户。' },
];

const GUIDE_VIEW_LABELS: Readonly<Record<string, string>> = {
  cockpit: '我的工作',
  orders: '订单管理',
  'orders/new': '新建订单',
  'orders/detail': '订单详情',
  procurement: '采购与委外',
  'production-board': '生产看板',
  'qc-workbench': '品控工作台',
  shipments: '出运与单证',
  'shipments:plans': '出运计划',
  'shipments:execution': '出运执行',
  'shipments:detail': '出运详情',
  pricing: '核价与定价',
  'payment-vouchers': '财务与凭证',
  'payment-vouchers:accounts': '账户与余额',
  'payment-vouchers:payables': '应付待办',
  'payment-vouchers:records': '收付款记录',
  approvals: '审批与放行',
  quotations: '报价管理',
  development: '开发与寻样',
  'development/new': '新建开发案',
  'development/detail': '开发案详情',
  products: '数字档案',
  invoices: '发票管理',
  'document-center': '单据中心',
  risks: '风险管理与合规',
  claims: '售后索赔',
  relations: '关系智库',
  seasons: '季节性与趋势',
  marketing: '营销推广',
  calendar: '日历',
  'business-tools': '业务工具',
  account: '我的账号',
  'data-center': '数据中心',
  'data-center:import': '迁入与期初',
  dashboard: '业务全景',
  'dashboard:team': '团队看板',
  customs: '外贸报关',
  'customs:rebate': '出口退税',
  'customs:lc': '信用证管理',
  crm: '客户与商机',
  suppliers: '供应商管理',
  inventory: '库存管理',
  samples: '样品管理',
  emails: '智能邮箱',
  'company-settings': '公司管理',
  'company-settings:accounts': '账号管理',
  'company-settings:jobs': '岗位与权限',
  'company-settings:approvals': '审批资格',
  'company-settings:profile': '公司资料与单据抬头',
  'company-settings:seals': '印章管理',
  hr: '人事管理',
  bom: 'BOM 与成本',
  reports: '数据报表',
  mes: '历史加工记录',
  notifications: '通知中心',
  search: '搜索结果',
  assistant: '小竹',
};

const DETAIL_ID_VIEWS = new Set([
  'shipments',
  'procurement',
  'production-board',
  'qc-workbench',
  'quotations',
  'products',
  'invoices',
  'crm',
  'suppliers',
  'customs',
  'inventory',
  'samples',
  'claims',
  'risks',
  'relations',
  'seasons',
  'marketing',
  'document-center',
  'bom',
]);

const GUIDE_COLLAPSE_SUBROUTE_BASES: readonly string[] = [
  'products',
  'invoices',
  'document-center',
  'risks',
  'claims',
  'relations',
  'seasons',
  'marketing',
  'calendar',
  'business-tools',
  'account',
  'data-center',
  'dashboard',
  'approvals',
  'quotations',
  'crm',
  'suppliers',
  'customs',
  'inventory',
  'samples',
  'emails',
  'hr',
  'bom',
  'reports',
  'assistant',
];

const ownRecordValue = <T,>(record: Readonly<Record<string, T>>, key: string): T | undefined => (
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined
);

export function baseGuideView(view: string): string {
  const idx = view.indexOf(':');
  return idx >= 0 ? view.slice(0, idx) : view;
}

function normalizeBaseGuideView(cleaned: string): string {
  const resolved = normalizeGuideAliasBase(cleaned);
  if (resolved === 'orders/new') return 'orders/new';
  if (resolved === 'orders/detail' || resolved.startsWith('orders/')) return 'orders/detail';
  if (resolved === 'development/new') return 'development/new';
  if (resolved === 'development/detail' || resolved.startsWith('development/')) return 'development/detail';
  for (const prefix of GUIDE_COLLAPSE_SUBROUTE_BASES) {
    if (resolved.startsWith(`${prefix}/`)) return prefix;
  }
  return resolved;
}

const PERSONAL_SETTINGS_LEGACY_VIEWS = new Set([
  'system-settings',
  'settings',
  'company-settings',
  'workspace-settings',
]);

function resolvePersonalSettingsSection(rawBase: string, rawSection: string): string {
  const head = rawSection.trim().toLowerCase().split(':')[0] ?? '';
  if (!head || !/^[a-z0-9_-]{1,40}$/i.test(head)) return '';
  if (!PERSONAL_SETTINGS_LEGACY_VIEWS.has(rawBase)) return '';
  if (head === 'account') return 'profile';
  return head === 'appearance' || head === 'security' ? head : '';
}

function normalizeGuideSection(base: string, rawSection: string, rawBase: string): string {
  const section = rawSection.trim().toLowerCase();
  if (!section) return '';
  if (base === 'assistant' || base === 'search' || base === 'calendar') return '';
  const head = section.split(':')[0] ?? '';
  if (!head || !/^[a-z0-9_-]{1,40}$/i.test(head)) return '';
  if (base === 'company-settings') {
    if (head === 'company') return 'profile';
    if (head === 'workspace') return 'access';
    if (rawBase === 'admin-panel' && head === 'roles') return 'jobs';
    return head;
  }
  if (base === 'payment-vouchers') {
    if (head === 'accounts' || head === 'payables' || head === 'records') return head;
    return '';
  }
  if (base === 'shipments') {
    if (head === 'plans' || head === 'execution' || head === 'detail') return head;
    if (head === 'order') return '';
    return head;
  }
  if (base === 'data-center') {
    return head === 'import' ? 'import' : '';
  }
  if (base === 'dashboard') {
    return head === 'team' || head === 'team-weekly' ? 'team' : '';
  }
  return head;
}

export function normalizeGuideView(view: string): string {
  const cleaned = view.trim().toLowerCase();
  if (cleaned.includes('://')) return 'cockpit';
  const colonIdx = cleaned.indexOf(':');
  if (colonIdx < 0) return normalizeBaseGuideView(cleaned);
  const rawBase = cleaned.slice(0, colonIdx).trim().replace(/^\/+|\/+$/g, '');
  if (!rawBase) return 'cockpit';
  const rawSub = cleaned.slice(colonIdx + 1);
  const personalSec = resolvePersonalSettingsSection(rawBase, rawSub);
  if (personalSec) return `account:${personalSec}`;
  const base = normalizeBaseGuideView(rawBase);
  const section = normalizeGuideSection(base, rawSub, rawBase);
  return section ? `${base}:${section}` : base;
}

/** 将路由对象归一化为含子板块 / 详情态的细粒度引导视图键（如 company-settings:seals、payment-vouchers:payables、shipments:detail）。 */
export function resolveGuideViewKey(route: { view: string; section?: string; id?: string; detail?: string }): string {
  const rawView = (route.view ?? '').trim();
  const rawLower = rawView.toLowerCase();
  if (route.section && !rawLower.includes(':')) {
    const personalSec = resolvePersonalSettingsSection(rawLower, route.section);
    if (personalSec) return `account:${personalSec}`;
  }
  const normalizedBase = normalizeGuideView(rawView);
  if (!normalizedBase) return '';
  if (normalizedBase.includes(':')) return normalizedBase;
  const section = route.section ? normalizeGuideSection(normalizedBase, route.section, rawLower) : '';
  if (section) return `${normalizedBase}:${section}`;
  if (route.id && DETAIL_ID_VIEWS.has(normalizedBase)) {
    return `${normalizedBase}:detail`;
  }
  return normalizedBase;
}

/** 仅当视图包含细粒度子板块/详情态且已登记专用名称时返回该分区标题。 */
export function resolveGuideSectionLabel(view: string): string {
  const normalized = normalizeGuideView(view);
  if (!normalized.includes(':')) return '';
  return ownRecordValue(GUIDE_VIEW_LABELS, normalized) ?? '';
}

/** 判定侧栏导航步 nav.<X> 是否已随路由切入目标视图而抵达（含进入该模块子视图与子板块）。 */
export function isArrivedNavStep(step: Pick<AiGuideStep, 'target'>, currentView: string): boolean {
  const target = typeof step?.target === 'string' ? step.target.trim() : '';
  if (!target.startsWith('nav.')) return false;
  const navView = baseGuideView(normalizeGuideView(target.slice(4)));
  const currentNormalized = normalizeGuideView(currentView);
  const currentBase = baseGuideView(currentNormalized);
  if (!navView || !currentBase) return false;
  return navView === currentBase || currentBase.startsWith(`${navView}/`);
}

function resolveGuidePageLabel(view: string, explicitLabel?: string): string {
  const trimmed = (explicitLabel ?? '').trim();
  if (trimmed) return trimmed;
  const normalized = normalizeGuideView(view);
  return ownRecordValue(GUIDE_VIEW_LABELS, normalized) ?? ownRecordValue(GUIDE_VIEW_LABELS, baseGuideView(normalized)) ?? '';
}

function buildStepTip(baseTip: string, target: GuideTargetDescriptor): string {
  if (target.disabled && target.disabledReason) {
    return collapseText(target.disabledReason, 36, 120);
  }
  return uiText(baseTip);
}

function isUnexplainedDisabled(target: GuideTargetDescriptor): boolean {
  return Boolean(target.disabled && !target.disabledReason);
}

function matchPresetList(
  presets: readonly LocalGuidePreset[],
  byKey: ReadonlyMap<string, GuideTargetDescriptor>,
): {
  steps: AiGuideStep[];
  hasNonTabStep: boolean;
  deferredActiveTabs: Array<{ preset: LocalGuidePreset; matched: GuideTargetDescriptor }>;
} {
  const steps: AiGuideStep[] = [];
  const used = new Set<string>();
  const deferredActiveTabs: Array<{ preset: LocalGuidePreset; matched: GuideTargetDescriptor }> = [];
  let hasNonTabStep = false;

  for (const preset of presets) {
    if (steps.length >= MAX_GUIDE_STEPS) break;
    const matched = preset.keys
      .map(k => byKey.get(k))
      .find((t): t is GuideTargetDescriptor => Boolean(t && !isUnexplainedDisabled(t)));
    if (!matched || used.has(matched.key)) continue;
    const isTab = Boolean(preset.isTab || matched.kind === 'tab');
    const isActiveTab = Boolean(matched.active && isTab);
    if (isActiveTab) {
      deferredActiveTabs.push({ preset, matched });
      continue;
    }
    used.add(matched.key);
    if (!isTab) hasNonTabStep = true;
    steps.push({
      target: matched.key,
      title: uiText(preset.title),
      tip: buildStepTip(preset.tip, matched),
    });
  }

  return { steps, hasNonTabStep, deferredActiveTabs };
}

/**
 * 为高频核心页面构建本地确定性引导步骤（只选当前真实可见的业务 targets）：
 * 1) 彻底屏蔽任何 *.manual / *.ask 等套娃元入口；
 * 2) 优先精确匹配 view:section（及 view:detail）预设，未命中时平滑回退到基础 view 预设；
 * 3) 自动跳过无禁用原因的 disabled 目标（绝不把聚光灯打在死按钮上）；
 * 4) 感知已激活 Tab（active: true），优先聚焦当前板块的核心业务动作，跳过已选中的当前页签。
 */
export function buildLocalPageGuideSteps(
  view: string,
  targets: readonly GuideTargetDescriptor[],
): AiGuideStep[] {
  const businessTargets = targets.filter(
    t => t && GUIDE_TARGET_KEY_RE.test(t.key) && !isDisallowedGuideTarget(t.key) && !t.key.startsWith('nav.'),
  );
  if (!businessTargets.length) return [];

  const byKey = new Map<string, GuideTargetDescriptor>();
  for (const target of businessTargets) {
    if (!byKey.has(target.key)) byKey.set(target.key, target);
  }

  const normalized = normalizeGuideView(view);
  const base = baseGuideView(normalized);
  const exactPresets = ownRecordValue(PAGE_GUIDE_PRESETS, normalized);
  const basePresets = base !== normalized ? ownRecordValue(PAGE_GUIDE_PRESETS, base) : undefined;

  const exactMatch = matchPresetList([...MODAL_GUIDE_PRESETS, ...(exactPresets ?? [])], byKey);
  if (exactMatch.steps.length > 0) return exactMatch.steps;

  const baseMatch = basePresets
    ? matchPresetList([...MODAL_GUIDE_PRESETS, ...basePresets], byKey)
    : null;
  if (baseMatch && baseMatch.steps.length > 0) return baseMatch.steps;

  // 若页面只有已激活页签本身匹配预设且无其他动作，回退使用已匹配项
  const deferredPool = [...exactMatch.deferredActiveTabs, ...(baseMatch?.deferredActiveTabs ?? [])];
  const deferredSteps: AiGuideStep[] = [];
  const used = new Set<string>();
  for (const item of deferredPool) {
    if (deferredSteps.length >= MAX_GUIDE_STEPS) break;
    if (used.has(item.matched.key)) continue;
    used.add(item.matched.key);
    deferredSteps.push({
      target: item.matched.key,
      title: uiText(item.preset.title),
      tip: buildStepTip(item.preset.tip, item.matched),
    });
  }
  if (deferredSteps.length > 0) return deferredSteps;

  // 通用兜底：页面暂无预设匹配时，优先非禁用业务动作，再放非激活页签，仅保留带原因的禁用项，彻底跳过无原因死按钮
  const ordered = [
    ...businessTargets.filter(t => !t.disabled && t.kind !== 'tab'),
    ...businessTargets.filter(t => !t.disabled && t.kind === 'tab' && !t.active),
    ...businessTargets.filter(t => t.disabled && Boolean(t.disabledReason)),
    ...businessTargets.filter(t => !t.disabled && t.kind === 'tab' && t.active),
  ];
  const fallbackSteps: AiGuideStep[] = [];
  for (const target of ordered) {
    if (fallbackSteps.length >= 4) break;
    if (used.has(target.key)) continue;
    used.add(target.key);
    const title = collapseText(target.label, 14, 56) || target.key;
    const defaultTip = target.kind === 'tab'
      ? uiText('点击切换此视图标签，查看对应业务数据。')
      : target.kind === 'input'
        ? uiText('在此输入关键词或内容，快速筛选定位。')
        : uiText('点击此处执行该操作，完成后将自动进入下一步。');
    fallbackSteps.push({
      target: target.key,
      title,
      tip: buildStepTip(defaultTip, target),
    });
  }

  return fallbackSteps;
}

/** 过滤当前页主内容区可见锚点：剔除侧栏 nav.* 与顶栏 topbar.*，防止页内续接打回左侧菜单。 */
export function filterCurrentPageGuideTargets(targets: readonly GuideTargetDescriptor[]): GuideTargetDescriptor[] {
  return targets.filter(target => !target.key.startsWith('nav.') && !target.key.startsWith('topbar.'));
}

/** 过滤当前页主内容区引导步骤：剔除侧栏 nav.* 与顶栏 topbar.*，确保光晕落在主内容区。 */
export function filterCurrentPageGuideSteps<T extends { target: string }>(steps: readonly T[]): T[] {
  return steps.filter(step => !step.target.startsWith('nav.') && !step.target.startsWith('topbar.'));
}

function sanitizeSteps(steps: readonly AiGuideStep[]): AiGuideStep[] {
  const seen = new Set<string>();
  const clean: AiGuideStep[] = [];
  for (let idx = 0; idx < steps.length; idx++) {
    const step = steps[idx];
    if (clean.length >= MAX_GUIDE_STEPS) break;
    const target = typeof step?.target === 'string' ? step.target.trim() : '';
    const title = collapseText(step?.title, 24, 56);
    const tip = collapseText(step?.tip, 60, 140);
    const rawAction = step?.action && ALLOWED_GUIDE_ACTIONS.has(step.action) ? step.action : undefined;
    const rescuedBenignOpener = Boolean(
      (rawAction === 'confirm_gate' || step?.requiresConfirm === true)
      && isBenignFormOpenerTarget(target),
    );
    const action: AiGuideAction | undefined = rescuedBenignOpener ? 'click' : rawAction;
    const requiresConfirm = rescuedBenignOpener ? false : Boolean(step?.requiresConfirm);
    const rawView = typeof step?.view === 'string' ? step.view.trim() : '';
    const maxValLen = action === 'fill' ? MAX_GUIDE_FILL_VALUE_LENGTH : 200;
    const value = typeof step?.value === 'string' ? step.value.slice(0, maxValLen) : undefined;
    const isExecutable = Boolean(requiresConfirm || (action && action !== 'highlight'));
    const isRepeatableClick = action === 'click' && !requiresConfirm && !(value && value.trim());
    const dedupeKey = isExecutable
      ? `${rawView}|${action ?? ''}|${target}|${value ?? ''}`
      : target;
    if (!target || !GUIDE_TARGET_KEY_RE.test(target) || isDisallowedGuideTarget(target) || (!isRepeatableClick && seen.has(dedupeKey)) || !title || !tip) {
      continue;
    }
    const continueAfterMount = (
      (step.continueAfterMount === true || (rescuedBenignOpener && idx === steps.length - 1))
      && !requiresConfirm
      && action !== 'confirm_gate'
    );
    if (!isRepeatableClick) seen.add(dedupeKey);
    clean.push({
      target,
      title,
      tip,
      ...(rawView && GUIDE_VIEW_RE.test(rawView) ? { view: rawView } : {}),
      ...(step.inModal ? { inModal: true } : {}),
      ...(action ? { action } : {}),
      ...(value !== undefined ? { value } : {}),
      ...(requiresConfirm ? { requiresConfirm: true } : {}),
      ...(continueAfterMount ? { continueAfterMount: true } : {}),
    });
  }
  return clean;
}

const NOOP_GUIDE_CONTEXT: AiGuideContextValue = {
  activeGuide: null,
  agentStatus: 'idle',
  resumableTakeover: null,
  startGuide: () => false,
  startLocalPageGuide: () => false,
  stopGuide: () => {},
  pauseGuide: () => {},
  resumeGuide: () => {},
  takeoverGuide: () => {},
  resumeFromTakeover: () => false,
  dismissTakeover: () => {},
  retryGuide: () => {},
  setStepIndex: () => {},
};

const AiGuideContext = React.createContext<AiGuideContextValue>(NOOP_GUIDE_CONTEXT);

export type AiGuideContinuationResult =
  | AiGuideStep[]
  | { kind: 'awaiting_user_input'; message?: string }
  | null
  | void;

export type AiGuideSettledEvent = {
  kind: 'completed' | 'waiting_confirm' | 'awaiting_user_input' | 'error';
  intent: string;
  origin: AiGuideOrigin;
  confirmTargetLabel?: string;
  statusText?: string;
  errorMessage?: string;
  assistantMessage?: string;
};

export type AiGuideProviderProps = {
  children: React.ReactNode;
  /** 兼容旧重置键；当未传 scopeKey 时，该键变化会重置清零引导。 */
  resetKey?: string;
  /** 账号/租户作用域隔离键；仅该键变化时清零引导，currentView 变化绝不销毁引导。 */
  scopeKey?: string;
  /** 可选：语音通话作用域隔离键（透传到 mist:xiaozhu-ui-result 的 detail.scope，缺省回退至 scopeKey/resetKey）。 */
  voiceScope?: string;
  /** 当前业务视图标识（如 orders / orders/new / orders/detail），用于跨页连续引导自动续接。 */
  currentView?: string;
  /** 当前页面显示名称（如「新建订单」），用于跨页续接浮卡头部标注。 */
  pageLabel?: string;
  /** 是否在 Provider 内自动挂载 AiGuideOverlay，默认 true。 */
  renderOverlay?: boolean;
  /** 可选：UI-Agent navigate 步骤的外部导航回调。 */
  onNavigate?: (view: string, step: AiGuideStep) => void | Promise<void>;
  /** 可选：跨页/开窗自动二次扫描续接回调（等待新视图/弹窗挂载稳定后自动调用，最多 4 轮）。 */
  onRequestContinuation?: (
    context: AiGuideContinuationContext,
  ) => Promise<AiGuideContinuationResult>;
  /** 可选：UI-Agent 一轮协作稳定落点（完成、停在确认门禁、等待用户补充字段或异常）时触发，用于向语音/文字对话回传真实界面观测。 */
  onAgentSettled?: (event: AiGuideSettledEvent) => void;
  /** 可选：跨页/开窗自动续接前等待新 DOM 稳定的延迟（毫秒），默认 120ms。 */
  continuationSettleMs?: number;
  /** 可选：UI-Agent 每步节奏延迟（毫秒），默认 480ms。 */
  agentStepDelayMs?: number;
  /** 可选：UI-Agent 等待元素挂载超时（毫秒），默认 3000ms。 */
  agentWaitTimeoutMs?: number;
};

type ContinuationSession = {
  token: number;
  intent: string;
  origin: AiGuideOrigin;
  allowAutoDiscardUnsaved: boolean;
  round: number;
  completedSteps: number;
  cancelled: boolean;
  /** 本轮会话最近一次执行过动作的指纹及其对应的页面控件签名，用于跨轮死循环熔断。 */
  lastActionFingerprints: Map<string, string>;
  /** 已派发过 waiting_confirm 回执的步骤标识集合，防止单步重复触发双倍语音播报。 */
  notifiedConfirmSteps: Set<string>;
  /** 最近一次停在 waiting_confirm 的步骤索引，用于用户亲自点击门禁收尾时抑制冗余 completed 播报。 */
  lastWaitingConfirmIndex: number | null;
  /** 发生错误或熔断时的重试源（重跑续接或重试当前批次剩余步骤）。 */
  retrySource: { kind: 'continuation'; completedInBatch: number } | { kind: 'steps'; steps: AiGuideStep[] } | null;
};

function computePageTargetsSignature(view: string | undefined): string {
  const targets = filterCurrentPageGuideTargets(scanVisibleGuideTargets());
  const parts = targets
    .map(t => `${t.key}:${t.active ? 1 : 0}:${t.disabled ? 1 : 0}:${t.inModal ? 1 : 0}:${t.currentValue ?? ''}`)
    .sort();
  return `${view ?? ''}|${parts.join(';')}`;
}

/** 采集暂停时刻的视图、锚点与可见表单/开关/签名/附件状态签名，用于判断暂停期间是否发生人工修改。 */
function computePauseFormSignature(view: string | undefined): string {
  const base = computePageTargetsSignature(view);
  if (typeof document === 'undefined') return base;
  const scope: ParentNode = document.querySelector('.mist-root') ?? document;
  const controls = scope.querySelectorAll<HTMLElement>(
    'input, textarea, select, [role="switch"], [role="checkbox"], [role="radio"], [data-inked], [data-file-id], [data-file-row]',
  );
  const values: string[] = [];
  for (let i = 0; i < controls.length && values.length < 200; i++) {
    const el = controls[i];
    if (el.closest('[data-ai-guide-ignore="true"], .mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) continue;
    if (el instanceof HTMLInputElement && el.type === 'hidden') continue;
    if (isPasswordField(el)) continue;
    const key = el.getAttribute('name')
      || el.id
      || el.getAttribute('aria-label')
      || el.dataset.aiGuide
      || el.getAttribute('data-file-id')
      || el.getAttribute('data-file-row')
      || `#${i}`;
    let val = '';
    if (el instanceof HTMLInputElement) {
      val = (el.type === 'checkbox' || el.type === 'radio') ? (el.checked ? '1' : '0') : el.value;
    } else if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      val = el.value;
    } else if (el.hasAttribute('data-inked')) {
      val = `inked:${el.getAttribute('data-inked') ?? '1'}`;
    } else if (el.hasAttribute('data-file-id') || el.hasAttribute('data-file-row')) {
      val = `file:${el.getAttribute('data-file-id') || el.getAttribute('data-file-row') || '1'}`;
    } else {
      const ariaChecked = el.getAttribute('aria-checked');
      const checked = ariaChecked === 'true'
        || (ariaChecked === null && (el.getAttribute('data-state') === 'checked' || el.getAttribute('data-checked') === 'true'));
      val = checked ? '1' : '0';
    }
    values.push(`${key}=${val}`);
  }
  return `${base}||${values.join('|')}`;
}

function stepActionFingerprint(step: AiGuideStep, currentView: string | undefined): string {
  const view = (step.view ?? currentView ?? '').trim();
  const action = step.action ?? 'highlight';
  const target = step.target.trim();
  const value = (step.value ?? '').trim();
  return `${view}|${action}|${target}|${value}`;
}

function createEmptyContinuationSession(token = 0): ContinuationSession {
  return {
    token,
    intent: '',
    origin: 'drawer',
    allowAutoDiscardUnsaved: false,
    round: 0,
    completedSteps: 0,
    cancelled: true,
    lastActionFingerprints: new Map(),
    notifiedConfirmSteps: new Set(),
    lastWaitingConfirmIndex: null,
    retrySource: null,
  };
}

export function AiGuideProvider({
  children,
  resetKey,
  scopeKey,
  voiceScope,
  currentView,
  pageLabel,
  renderOverlay = true,
  onNavigate,
  onRequestContinuation,
  onAgentSettled,
  continuationSettleMs,
  agentStepDelayMs,
  agentWaitTimeoutMs,
}: AiGuideProviderProps) {
  const effectiveScopeKey = scopeKey !== undefined ? scopeKey : resetKey;
  const effectiveVoiceScope = voiceScope !== undefined ? voiceScope : effectiveScopeKey;
  const voiceScopeRef = React.useRef(effectiveVoiceScope);
  voiceScopeRef.current = effectiveVoiceScope;
  const prevScopeKeyRef = React.useRef(effectiveScopeKey);
  const scopeTokenRef = React.useRef(0);
  const scopeChanged = prevScopeKeyRef.current !== effectiveScopeKey;

  const [activeGuide, setActiveGuide] = React.useState<ActiveAiGuide | null>(null);
  const [agentStatus, setAgentStatus] = React.useState<UiAgentStatus>('idle');
  const [resumableTakeover, setResumableTakeover] = React.useState<AiGuideResumableTakeover | null>(null);
  const activeGuideRef = React.useRef<ActiveAiGuide | null>(null);
  activeGuideRef.current = scopeChanged ? null : activeGuide;
  const resumableTakeoverRef = React.useRef<AiGuideResumableTakeover | null>(null);
  resumableTakeoverRef.current = scopeChanged ? null : resumableTakeover;
  const pausedDomSignatureRef = React.useRef<string | null>(null);
  const currentViewRef = React.useRef(currentView);
  currentViewRef.current = currentView;

  const onNavigateRef = React.useRef(onNavigate);
  onNavigateRef.current = onNavigate;
  const onRequestContinuationRef = React.useRef(onRequestContinuation);
  onRequestContinuationRef.current = onRequestContinuation;
  const onAgentSettledRef = React.useRef(onAgentSettled);
  onAgentSettledRef.current = onAgentSettled;
  const continuationSettleMsRef = React.useRef(continuationSettleMs ?? DEFAULT_CONTINUATION_SETTLE_MS);
  continuationSettleMsRef.current = continuationSettleMs ?? DEFAULT_CONTINUATION_SETTLE_MS;

  const unmountedRef = React.useRef(false);
  const continuationTokenRef = React.useRef(0);
  const continuationTimerRef = React.useRef<number | null>(null);
  const continuationSettleResolveRef = React.useRef<(() => void) | null>(null);
  const continuationPendingRef = React.useRef(false);
  const pausedDuringContinuationRef = React.useRef(false);
  const continuationResumeResolversRef = React.useRef<Array<() => void>>([]);
  const continuationSessionRef = React.useRef<ContinuationSession>(createEmptyContinuationSession(0));

  const recordBatchFingerprints = React.useCallback((steps: readonly AiGuideStep[]) => {
    const sig = computePageTargetsSignature(currentViewRef.current);
    const map = continuationSessionRef.current.lastActionFingerprints;
    for (const s of steps) {
      map.set(stepActionFingerprint(s, currentViewRef.current), sig);
    }
  }, []);

  const commitActiveGuide = React.useCallback((next: ActiveAiGuide | null) => {
    activeGuideRef.current = next;
    setActiveGuide(next);
  }, []);

  const enterAgentError = React.useCallback((message: string, retrySource: ContinuationSession['retrySource']) => {
    continuationSessionRef.current.retrySource = retrySource;
    setAgentStatus('error');
    const prev = activeGuideRef.current;
    commitActiveGuide({
      steps: prev?.steps ?? [],
      activeIndex: prev?.activeIndex ?? 0,
      agentMode: true,
      awaitingViewMount: false,
      agentStatusText: message,
    });
    onAgentSettledRef.current?.({
      kind: 'error',
      intent: continuationSessionRef.current.intent,
      origin: continuationSessionRef.current.origin,
      errorMessage: message,
    });
  }, [commitActiveGuide]);

  const continuationAbortRef = React.useRef<AbortController | null>(null);
  const cancelContinuation = React.useCallback(() => {
    continuationTokenRef.current += 1;
    continuationSessionRef.current.cancelled = true;
    continuationPendingRef.current = false;
    pausedDuringContinuationRef.current = false;
    continuationAbortRef.current?.abort();
    continuationAbortRef.current = null;
    if (continuationTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(continuationTimerRef.current);
      continuationTimerRef.current = null;
    }
    const resolveSettle = continuationSettleResolveRef.current;
    continuationSettleResolveRef.current = null;
    resolveSettle?.();
    for (const resolve of continuationResumeResolversRef.current.splice(0)) {
      resolve();
    }
  }, []);

  const waitIfPausedDuringContinuation = React.useCallback(async (token: number): Promise<boolean> => {
    while (
      !unmountedRef.current
      && continuationTokenRef.current === token
      && !continuationSessionRef.current.cancelled
      && pausedDuringContinuationRef.current
    ) {
      await new Promise<void>(resolve => {
        continuationResumeResolversRef.current.push(resolve);
      });
    }
    return (
      !unmountedRef.current
      && continuationTokenRef.current === token
      && !continuationSessionRef.current.cancelled
    );
  }, []);

  const triggerContinuationRef = React.useRef<(completedInBatch: number, opts?: { resumedAfterHumanIntervention?: boolean }) => void>(() => {});
  triggerContinuationRef.current = (completedInBatch: number, opts?: { resumedAfterHumanIntervention?: boolean }) => {
    const session = continuationSessionRef.current;
    const handler = onRequestContinuationRef.current;
    const resumedAfterHumanIntervention = Boolean(opts?.resumedAfterHumanIntervention);
    if (
      !handler
      || session.cancelled
      || session.round >= MAX_CONTINUATION_ROUNDS
      || unmountedRef.current
    ) {
      const hitRoundLimit = Boolean(handler && !session.cancelled && session.round >= MAX_CONTINUATION_ROUNDS && !unmountedRef.current);
      const settledIntent = session.intent;
      const settledOrigin = session.origin;
      setAgentStatus('completed');
      setActiveGuide(prev => {
        const next = prev?.agentMode ? null : prev;
        activeGuideRef.current = next;
        return next;
      });
      if (hitRoundLimit) {
        onAgentSettledRef.current?.({
          kind: 'awaiting_user_input',
          intent: settledIntent,
          origin: settledOrigin,
          assistantMessage: uiText('已达到单次连续协助轮次上限，请核对当前页面后继续或告诉我下一步'),
        });
      }
      return;
    }

    const token = session.token;
    const nextRound = session.round + 1;
    const totalCompleted = session.completedSteps + completedInBatch;
    continuationPendingRef.current = true;
    pausedDuringContinuationRef.current = false;

    const statusText = resumedAfterHumanIntervention
      ? uiText('正在识别当前页面最新状态…')
      : uiText('正在识别新页面表单…');
    setAgentStatus('continuing');
    setActiveGuide(prev => (
      prev?.agentMode
        ? { ...prev, agentStatusText: statusText, awaitingViewMount: true }
        : resumedAfterHumanIntervention
          ? { steps: [], activeIndex: 0, agentMode: true, agentStatusText: statusText, awaitingViewMount: true }
          : prev
    ));

    const runContinuation = async () => {
      try {
        const settleMs = resumedAfterHumanIntervention ? 0 : Math.max(0, continuationSettleMsRef.current);
        if (settleMs > 0 && typeof window !== 'undefined') {
          await new Promise<void>(resolve => {
            continuationSettleResolveRef.current = resolve;
            continuationTimerRef.current = window.setTimeout(() => {
              continuationTimerRef.current = null;
              if (continuationSettleResolveRef.current === resolve) {
                continuationSettleResolveRef.current = null;
              }
              resolve();
            }, settleMs);
          });
        }
        if (!(await waitIfPausedDuringContinuation(token))) return;

        const readScopedValidationErrors = () => {
          const root = typeof document !== 'undefined' ? (document.querySelector<HTMLElement>('.mist-root') ?? document) : null;
          const topModal = root ? findTopmostModal(root) : null;
          return collectVisibleValidationErrors(topModal ?? root, topModal ?? root);
        };
        const preValidationErrors = readScopedValidationErrors();
        continuationAbortRef.current?.abort();
        const contAbort = new AbortController();
        continuationAbortRef.current = contAbort;
        const contCtx: AiGuideContinuationContext = {
          intent: session.intent,
          round: nextRound,
          completedSteps: totalCompleted,
          ...(session.origin === 'voice' ? { origin: 'voice' as const } : {}),
          ...(resumedAfterHumanIntervention ? { resumedAfterHumanIntervention: true } : {}),
          ...(preValidationErrors.length ? { validationErrors: preValidationErrors } : {}),
        };
        Object.defineProperty(contCtx, 'signal', { value: contAbort.signal, enumerable: false, configurable: true });
        let nextRawSteps: AiGuideContinuationResult;
        try {
          nextRawSteps = await handler(contCtx);
        } finally {
          if (continuationAbortRef.current === contAbort) {
            continuationAbortRef.current = null;
          }
        }
        if (contAbort.signal.aborted || !(await waitIfPausedDuringContinuation(token))) return;

        continuationPendingRef.current = false;
        if (
          nextRawSteps
          && !Array.isArray(nextRawSteps)
          && typeof nextRawSteps === 'object'
          && nextRawSteps.kind === 'awaiting_user_input'
        ) {
          const settledIntent = session.intent;
          const settledOrigin = session.origin;
          continuationSessionRef.current = createEmptyContinuationSession(continuationTokenRef.current);
          executorRef.current?.stop();
          setAgentStatus('completed');
          setActiveGuide(prev => (prev?.agentMode ? null : prev));
          onAgentSettledRef.current?.({
            kind: 'awaiting_user_input',
            intent: settledIntent,
            origin: settledOrigin,
            assistantMessage: nextRawSteps.message,
          });
          return;
        }
        const nextSteps = Array.isArray(nextRawSteps) ? sanitizeSteps(nextRawSteps) : [];
        if (!nextSteps.length) {
          enterAgentError(
            uiText('界面未出现下一步控件，请核对当前表单后继续或重试'),
            { kind: 'continuation', completedInBatch: 0 },
          );
          return;
        }

        // LIVE-2: 若当前作用域存在可见表单校验错误，且非人工干预后恢复、且首个「下一步」前未先填写/选择/勾选任何控件，立即停下把具体校验错误交回用户而非空转触发熔断
        const currentValidationErrors = readScopedValidationErrors();
        const isNextRetryStep = (step: AiGuideStep): boolean => {
          const act = step.action ?? 'highlight';
          if (act !== 'click') return false;
          return /(?:^|\.)next$/i.test(step.target.trim()) || /^(?:下一步(?:\s*[：:].*)?|进入下一步|next(?:\s+step)?)$/i.test(step.title.trim());
        };
        const firstNextIdx = nextSteps.findIndex(isNextRetryStep);
        const hasModifyingStepBeforeNext = firstNextIdx > 0 && nextSteps.slice(0, firstNextIdx).some(
          step => step.action === 'fill' || step.action === 'select' || (step.action === 'click' && !isNextRetryStep(step)),
        );
        if (currentValidationErrors.length > 0 && !resumedAfterHumanIntervention && firstNextIdx >= 0 && !hasModifyingStepBeforeNext) {
          const settledIntent = session.intent;
          const settledOrigin = session.origin;
          const validationSummary = `${uiText('当前步骤校验未通过，请先补齐或修正：')}${currentValidationErrors.slice(0, 2).join('；')}`;
          continuationSessionRef.current = createEmptyContinuationSession(continuationTokenRef.current);
          executorRef.current?.stop();
          setAgentStatus('completed');
          setActiveGuide(prev => (prev?.agentMode ? null : prev));
          onAgentSettledRef.current?.({
            kind: 'awaiting_user_input',
            intent: settledIntent,
            origin: settledOrigin,
            assistantMessage: validationSummary,
          });
          return;
        }

        // 跨轮动作去重熔断保护：若连续尝试重复同一动作且当前页面控件签名未发生任何变化，立即停下提示用户，不再空转 4 轮
        const currentSignature = computePageTargetsSignature(currentViewRef.current);
        const repeatedStagnantStep = nextSteps.find(step => {
          const action = step.action ?? 'highlight';
          if (action === 'confirm_gate' || step.requiresConfirm) return false;
          const fp = stepActionFingerprint(step, currentViewRef.current);
          const prevSignature = session.lastActionFingerprints.get(fp);
          return prevSignature !== undefined && prevSignature === currentSignature;
        });
        if (repeatedStagnantStep) {
          if (currentValidationErrors.length > 0) {
            const settledIntent = session.intent;
            const settledOrigin = session.origin;
            const validationSummary = `${uiText('当前步骤校验未通过，请先补齐或修正：')}${currentValidationErrors.slice(0, 2).join('；')}`;
            continuationSessionRef.current = createEmptyContinuationSession(continuationTokenRef.current);
            executorRef.current?.stop();
            setAgentStatus('completed');
            setActiveGuide(prev => (prev?.agentMode ? null : prev));
            onAgentSettledRef.current?.({
              kind: 'awaiting_user_input',
              intent: settledIntent,
              origin: settledOrigin,
              assistantMessage: validationSummary,
            });
            return;
          }
          enterAgentError(
            uiText('连续尝试操作同一无变化控件，已停止自动尝试，请核对当前表单后手动操作或重试'),
            { kind: 'continuation', completedInBatch: 0 },
          );
          return;
        }

        session.round = nextRound;
        session.completedSteps = totalCompleted;
        session.retrySource = null;

        if (hasExecutableAgentSteps(nextSteps)) {
          recordBatchFingerprints(nextSteps);
          commitActiveGuide({
            steps: nextSteps,
            activeIndex: 0,
            agentMode: true,
            agentStatusText: uiText('已识别新页面，继续协助…'),
          });
          executorRef.current?.start(nextSteps, { allowAutoDiscardUnsaved: session.allowAutoDiscardUnsaved });
        } else {
          const settledIntent = session.intent;
          const settledOrigin = session.origin;
          setAgentStatus('idle');
          commitActiveGuide({ steps: nextSteps, activeIndex: 0 });
          onAgentSettledRef.current?.({
            kind: 'completed',
            intent: settledIntent,
            origin: settledOrigin,
          });
        }
      } catch (err) {
        if (unmountedRef.current || continuationTokenRef.current !== token || session.cancelled) return;
        continuationPendingRef.current = false;
        pausedDuringContinuationRef.current = false;
        pausedDomSignatureRef.current = null;
        const rawMsg = err instanceof Error ? err.message.trim() : '';
        const friendlyMsg = rawMsg && !/failed to fetch|load failed|networkerror/i.test(rawMsg)
          ? rawMsg
          : uiText('界面续接请求失败，请检查网络或核对当前表单后重试');
        enterAgentError(friendlyMsg, { kind: 'continuation', completedInBatch: 0 });
      }
    };

    void runContinuation();
  };

  const executorRef = React.useRef<UiAgentExecutor | null>(null);
  if (!executorRef.current) {
    executorRef.current = new UiAgentExecutor({
      stepDelayMs: agentStepDelayMs ?? DEFAULT_AGENT_STEP_DELAY_MS,
      waitTimeoutMs: agentWaitTimeoutMs,
      onNavigate: (view, step) => onNavigateRef.current?.(view, step),
      onStateChange: (execState: UiAgentExecutionState) => {
        if (unmountedRef.current) return;
        if (execState.status === 'completed' && execState.shouldContinueAfterMount) {
          const session = continuationSessionRef.current;
          if (
            !session.cancelled
            && typeof onRequestContinuationRef.current === 'function'
          ) {
            if (session.round < MAX_CONTINUATION_ROUNDS) {
              triggerContinuationRef.current(execState.completedSteps ?? 0);
              return;
            }
            const settledIntent = session.intent;
            const settledOrigin = session.origin;
            setAgentStatus('completed');
            setActiveGuide(prev => {
              const next = prev?.agentMode ? null : prev;
              activeGuideRef.current = next;
              return next;
            });
            onAgentSettledRef.current?.({
              kind: 'awaiting_user_input',
              intent: settledIntent,
              origin: settledOrigin,
              assistantMessage: uiText('已达到单次连续协助轮次上限，请核对当前页面后继续或告诉我下一步'),
            });
            return;
          }
        }
        if (execState.status === 'error') {
          const prevGuide = activeGuideRef.current;
          const remaining = prevGuide?.steps.slice(execState.activeIndex) ?? [];
          enterAgentError(
            execState.statusText || uiText('界面协助遇到异常，请核对当前表单后重试或退出'),
            remaining.length > 0 ? { kind: 'steps', steps: remaining } : { kind: 'continuation', completedInBatch: 0 },
          );
          return;
        }
        setAgentStatus(execState.status);
        if (execState.status === 'idle' || execState.status === 'completed' || execState.status === 'taken_over') {
          const session = continuationSessionRef.current;
          const executorSelfTakeover = execState.status === 'taken_over' && Boolean(activeGuideRef.current?.agentMode);
          const finishedRightAfterConfirmGate = (
            execState.status === 'completed'
            && session.lastWaitingConfirmIndex !== null
            && session.lastWaitingConfirmIndex === Math.max(0, execState.totalSteps - 1)
          );
          if (executorSelfTakeover) {
            activeGuideRef.current = null;
            pausedDomSignatureRef.current = null;
            cancelContinuation();
            continuationSessionRef.current = createEmptyContinuationSession(continuationTokenRef.current);
          }
          setActiveGuide(prev => (prev?.agentMode ? null : prev));
          if (executorSelfTakeover && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            const pageText = pageLabelRef.current ? `（${pageLabelRef.current}）` : '';
            const reasonText = execState.statusText || uiText('已留在当前页继续编辑');
            const detailScope = voiceScopeRef.current;
            window.dispatchEvent(new CustomEvent('mist:xiaozhu-ui-result', {
              detail: {
                summary: `${reasonText}${pageText}，已退出界面自动操作并保留当前页面内容。`,
                speak: session.origin === 'voice',
                ...(detailScope ? { scope: detailScope } : {}),
              },
            }));
          } else if (execState.status === 'completed' && !finishedRightAfterConfirmGate) {
            onAgentSettledRef.current?.({
              kind: 'completed',
              intent: session.intent,
              origin: session.origin,
            });
          }
          return;
        }
        if (execState.status === 'waiting_confirm' && execState.currentStep) {
          const session = continuationSessionRef.current;
          const dedupeKey = `${session.token}:${session.round}:${execState.activeIndex}:${execState.statusText}`;
          session.lastWaitingConfirmIndex = execState.activeIndex;
          if (!session.notifiedConfirmSteps.has(dedupeKey)) {
            session.notifiedConfirmSteps.add(dedupeKey);
            onAgentSettledRef.current?.({
              kind: 'waiting_confirm',
              intent: session.intent,
              origin: session.origin,
              confirmTargetLabel: (execState.currentStep.action === 'confirm_gate' || execState.currentStep.requiresConfirm)
                ? execState.currentStep.title
                : undefined,
              statusText: execState.statusText,
            });
          }
        }
        setActiveGuide(prev => {
          if (!prev || !prev.agentMode) return prev;
          const nextSteps = execState.currentStep && prev.steps[execState.activeIndex] !== execState.currentStep
            ? prev.steps.map((s, idx) => (idx === execState.activeIndex ? execState.currentStep! : s))
            : prev.steps;
          return {
            ...prev,
            steps: nextSteps,
            activeIndex: execState.activeIndex,
            agentStatusText: execState.statusText,
            awaitingViewMount: false,
          };
        });
      },
    });
  }

  React.useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      cancelContinuation();
      executorRef.current?.stop();
    };
  }, [cancelContinuation]);

  const prevViewRef = React.useRef(currentView);
  const pageLabelRef = React.useRef(pageLabel);
  pageLabelRef.current = pageLabel;

  // 仅当账号/公司作用域（scopeKey 或兼容 resetKey）变化时重置清零；路由 currentView 变化绝不销毁引导
  React.useEffect(() => {
    if (prevScopeKeyRef.current === effectiveScopeKey) return;
    prevScopeKeyRef.current = effectiveScopeKey;
    scopeTokenRef.current += 1;
    activeGuideRef.current = null;
    resumableTakeoverRef.current = null;
    pausedDomSignatureRef.current = null;
    cancelContinuation();
    continuationSessionRef.current = createEmptyContinuationSession(continuationTokenRef.current);
    executorRef.current?.stop();
    setAgentStatus('idle');
    setResumableTakeover(null);
    setActiveGuide(null);
  }, [effectiveScopeKey, cancelContinuation]);

  // 跨页连贯引导：当 activeGuide 激活且 currentView 切换到新视图时，
  // 1) 若后续步骤包含匹配新视图的 step.view，自动定位并等待懒加载挂载；
  // 2) 否则（且非 assistant），自动扫描新页业务锚点调用 buildLocalPageGuideSteps 平滑续接。
  React.useEffect(() => {
    const prevView = prevViewRef.current;
    prevViewRef.current = currentView;
    if (prevScopeKeyRef.current !== effectiveScopeKey) return;
    if (currentView === undefined || prevView === currentView) return;

    const capturedScopeToken = scopeTokenRef.current;
    const isScopeCurrent = () =>
      !unmountedRef.current
      && scopeTokenRef.current === capturedScopeToken
      && prevScopeKeyRef.current === effectiveScopeKey;

    const currentGuide = activeGuideRef.current;
    if (!currentGuide || currentGuide.agentMode) return;

    const nextNormalized = normalizeGuideView(currentView);
    const prevNormalized = normalizeGuideView(prevView ?? '');
    if (nextNormalized === prevNormalized) return;

    const nextBase = baseGuideView(nextNormalized);
    const prevBase = baseGuideView(prevNormalized);

    if (nextBase === 'assistant') {
      resumableTakeoverRef.current = null;
      setResumableTakeover(null);
      setActiveGuide(null);
      return;
    }

    const buildBanner = () => {
      const displayLabel = resolveGuidePageLabel(currentView, pageLabelRef.current);
      return displayLabel
        ? ui`已进入「${uiText(displayLabel)}」· 继续引导`
        : uiText('已进入新页面 · 继续引导');
    };

    // 0. 路由切入目标视图 X：自动剔除已抵达的 nav.X 导航步骤，防止侧栏光晕死锁
    const remainingSteps = currentGuide.steps.filter(step => !isArrivedNavStep(step, nextNormalized));

    // 1. 优先精确匹配显式跨页工作流中的 step.view（含 view:section），跨模块切换时兼容基础 view
    const searchStart = Math.min(currentGuide.activeIndex, remainingSteps.length);
    const findStepByView = (targetView: string): number => {
      for (let i = searchStart; i < remainingSteps.length; i++) {
        const sv = remainingSteps[i]?.view;
        if (sv && normalizeGuideView(sv) === targetView) return i;
      }
      for (let i = 0; i < searchStart; i++) {
        const sv = remainingSteps[i]?.view;
        if (sv && normalizeGuideView(sv) === targetView) return i;
      }
      return -1;
    };
    let matchedIdx = findStepByView(nextNormalized);
    if (matchedIdx < 0 && nextBase !== prevBase && nextBase !== nextNormalized) {
      matchedIdx = findStepByView(nextBase);
    }

    if (matchedIdx >= 0) {
      const banner = buildBanner();
      setActiveGuide(prev => (
        prev && isScopeCurrent()
          ? {
              ...prev,
              steps: remainingSteps,
              activeIndex: matchedIdx,
              contextBanner: banner,
              awaitingViewMount: true,
            }
          : null
      ));
      return;
    }

    // 2. 通用跨页 / 同视图切区自动续接：
    //    同视图切子板块时（如 SettingsPage/FinancePage/ShipmentsPage 在 child useEffect 异步切换 DOM），
    //    优先等待目标分区精确预设动作挂载，防止误把上一分区的旧 DOM 或顶栏导出按钮当作新分区锚点。
    const exactPresets = ownRecordValue(PAGE_GUIDE_PRESETS, nextNormalized);
    const exactHasActionPreset = Boolean(exactPresets?.some(p => !p.isTab));
    const isSameBaseSwitch = nextBase === prevBase;

    const tryAdoptNewPage = (allowFallback: boolean): boolean => {
      if (!isScopeCurrent() || !activeGuideRef.current) return true;
      const targets = scanVisibleGuideTargets();
      if (!allowFallback && exactPresets && exactPresets.length > 0) {
        const businessTargets = targets.filter(
          t => t && GUIDE_TARGET_KEY_RE.test(t.key) && !isDisallowedGuideTarget(t.key) && !t.key.startsWith('nav.'),
        );
        const byKey = new Map<string, GuideTargetDescriptor>();
        for (const t of businessTargets) {
          if (!byKey.has(t.key)) byKey.set(t.key, t);
        }
        const matched = matchPresetList([...MODAL_GUIDE_PRESETS, ...exactPresets], byKey);
        if (!matched.steps.length) return false;
        if (isSameBaseSwitch && exactHasActionPreset && !matched.hasNonTabStep) return false;
        if (!isScopeCurrent() || !activeGuideRef.current) return true;
        setActiveGuide({
          steps: matched.steps,
          activeIndex: 0,
          contextBanner: buildBanner(),
          awaitingViewMount: false,
        });
        return true;
      }
      const nextSteps = buildLocalPageGuideSteps(currentView, targets);
      if (!nextSteps.length) return false;
      if (!isScopeCurrent() || !activeGuideRef.current) return true;
      setActiveGuide({
        steps: nextSteps,
        activeIndex: 0,
        contextBanner: buildBanner(),
        awaitingViewMount: false,
      });
      return true;
    };

    if (tryAdoptNewPage(!exactPresets)) return;

    // 暂未渲染出新页/新分区锚点（例如 React.lazy 懒加载或子页 useEffect 切区中），剔除已抵达 nav.X 并观察 DOM 挂载
    const initialBanner = buildBanner();
    setActiveGuide(prev => (
      prev && isScopeCurrent()
        ? {
            ...prev,
            steps: remainingSteps,
            activeIndex: remainingSteps.length > 0 ? Math.min(prev.activeIndex, remainingSteps.length - 1) : 0,
            contextBanner: initialBanner,
            awaitingViewMount: true,
          }
        : null
    ));

    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      if (isScopeCurrent() && !tryAdoptNewPage(true)) setActiveGuide(null);
      return;
    }
    let disposed = false;
    const observeRoot = document.querySelector<HTMLElement>('.mist-root') ?? document.body;
    if (!observeRoot) {
      if (isScopeCurrent()) setActiveGuide(null);
      return;
    }

    let mutationRafId = 0;
    const cleanupTimers = () => {
      if (mutationRafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(mutationRafId);
        mutationRafId = 0;
      }
      window.clearTimeout(settleTimer);
      if (sectionFallbackTimer !== undefined) window.clearTimeout(sectionFallbackTimer);
    };

    const runMutationCheck = () => {
      mutationRafId = 0;
      if (disposed || !isScopeCurrent() || !activeGuideRef.current) {
        observer.disconnect();
        cleanupTimers();
        return;
      }
      if (tryAdoptNewPage(!exactPresets)) {
        disposed = true;
        observer.disconnect();
        cleanupTimers();
      }
    };

    const observer = new MutationObserver(() => {
      if (disposed || mutationRafId) return;
      if (!isScopeCurrent() || !activeGuideRef.current) {
        observer.disconnect();
        cleanupTimers();
        return;
      }
      if (typeof window.requestAnimationFrame === 'function') {
        mutationRafId = window.requestAnimationFrame(runMutationCheck);
      } else {
        runMutationCheck();
      }
    });
    observer.observe(observeRoot, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'data-ai-guide', 'aria-selected', 'disabled', 'aria-disabled'],
    });

    // 同视图切区兜底：若目标分区受角色权限裁剪无专属动作按钮，短等待后平滑放宽到通用回退
    const sectionFallbackTimer = isSameBaseSwitch && exactPresets
      ? window.setTimeout(() => {
          if (disposed || !isScopeCurrent() || !activeGuideRef.current) {
            observer.disconnect();
            cleanupTimers();
            return;
          }
          if (tryAdoptNewPage(true)) {
            disposed = true;
            observer.disconnect();
            cleanupTimers();
          }
        }, SECTION_FALLBACK_WAIT_MS)
      : undefined;

    // 超时收口：最后复查一次，若目标页仍无任何主内容区业务锚点则干净收束结束，绝不把光晕永久锁死在侧栏菜单
    const settleTimer = window.setTimeout(() => {
      if (!disposed && isScopeCurrent() && activeGuideRef.current) {
        if (!tryAdoptNewPage(true)) {
          setActiveGuide(null);
        }
      }
      observer.disconnect();
      cleanupTimers();
    }, CROSS_PAGE_WAIT_MS);

    return () => {
      disposed = true;
      observer.disconnect();
      cleanupTimers();
    };
  }, [currentView, effectiveScopeKey]);

  const stopGuide = React.useCallback(() => {
    activeGuideRef.current = null;
    resumableTakeoverRef.current = null;
    pausedDomSignatureRef.current = null;
    cancelContinuation();
    continuationSessionRef.current = createEmptyContinuationSession(continuationTokenRef.current);
    executorRef.current?.stop();
    setAgentStatus('idle');
    setResumableTakeover(null);
    setActiveGuide(null);
  }, [cancelContinuation]);

  const pauseGuide = React.useCallback(() => {
    pausedDomSignatureRef.current = computePauseFormSignature(currentViewRef.current);
    if (continuationPendingRef.current) {
      pausedDuringContinuationRef.current = true;
      setAgentStatus('paused');
      setActiveGuide(prev => (prev?.agentMode ? { ...prev, agentStatusText: uiText('已暂停') } : prev));
      return;
    }
    executorRef.current?.pause();
  }, []);

  const resumeGuide = React.useCallback(() => {
    const prevPausedSignature = pausedDomSignatureRef.current;
    pausedDomSignatureRef.current = null;
    if (continuationPendingRef.current && pausedDuringContinuationRef.current) {
      const humanModifiedDuringContinuationPause = Boolean(
        prevPausedSignature !== null
        && computePauseFormSignature(currentViewRef.current) !== prevPausedSignature
        && typeof onRequestContinuationRef.current === 'function',
      );
      if (humanModifiedDuringContinuationPause) {
        const prevSession = continuationSessionRef.current;
        cancelContinuation();
        continuationSessionRef.current = {
          token: continuationTokenRef.current,
          intent: prevSession.intent,
          origin: prevSession.origin,
          allowAutoDiscardUnsaved: prevSession.allowAutoDiscardUnsaved,
          round: Math.min(prevSession.round, Math.max(0, MAX_CONTINUATION_ROUNDS - 1)),
          completedSteps: prevSession.completedSteps,
          cancelled: false,
          lastActionFingerprints: new Map(),
          notifiedConfirmSteps: new Set(),
          lastWaitingConfirmIndex: null,
          retrySource: null,
        };
        triggerContinuationRef.current(0, { resumedAfterHumanIntervention: true });
        return;
      }
      pausedDuringContinuationRef.current = false;
      setAgentStatus('continuing');
      setActiveGuide(prev => (prev?.agentMode ? { ...prev, agentStatusText: uiText('正在识别新页面表单…') } : prev));
      for (const resolve of continuationResumeResolversRef.current.splice(0)) resolve();
      return;
    }
    const execState = executorRef.current?.getState();
    const humanModifiedDuringPause = Boolean(
      execState?.status === 'paused'
      && prevPausedSignature !== null
      && computePauseFormSignature(currentViewRef.current) !== prevPausedSignature
      && typeof onRequestContinuationRef.current === 'function',
    );
    if (humanModifiedDuringPause) {
      const completedInBatch = execState?.activeIndex ?? 0;
      const session = continuationSessionRef.current;
      session.cancelled = false;
      session.lastActionFingerprints.clear();
      session.retrySource = null;
      if (session.round >= MAX_CONTINUATION_ROUNDS) {
        session.round = Math.max(0, MAX_CONTINUATION_ROUNDS - 1);
      }
      executorRef.current?.stop();
      triggerContinuationRef.current(completedInBatch, { resumedAfterHumanIntervention: true });
      return;
    }
    executorRef.current?.resume();
  }, [cancelContinuation]);

  const dismissTakeover = React.useCallback(() => {
    resumableTakeoverRef.current = null;
    setResumableTakeover(null);
  }, []);

  const takeoverGuide = React.useCallback(() => {
    const wasAgentSession = Boolean(activeGuideRef.current?.agentMode || continuationPendingRef.current);
    const prevSession = continuationSessionRef.current;
    const completedInBatch = executorRef.current?.getState().activeIndex ?? 0;
    const nextResumable: AiGuideResumableTakeover | null = (
      wasAgentSession && typeof onRequestContinuationRef.current === 'function'
    )
      ? {
          intent: prevSession.intent,
          round: prevSession.round,
          completedSteps: prevSession.completedSteps + completedInBatch,
          origin: prevSession.origin,
          allowAutoDiscardUnsaved: prevSession.allowAutoDiscardUnsaved,
        }
      : null;
    activeGuideRef.current = null;
    pausedDomSignatureRef.current = null;
    cancelContinuation();
    continuationSessionRef.current = createEmptyContinuationSession(continuationTokenRef.current);
    executorRef.current?.takeover();
    setAgentStatus('taken_over');
    setActiveGuide(null);
    resumableTakeoverRef.current = nextResumable;
    setResumableTakeover(nextResumable);
    if (wasAgentSession && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      const pageText = pageLabelRef.current ? `（${pageLabelRef.current}）` : '';
      const detailScope = voiceScopeRef.current;
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-ui-result', {
        detail: {
          summary: `用户已在当前界面${pageText}人工接管，自动操作已暂停并保留已填内容，等待用户手动调整或发出继续指令。`,
          speak: false,
          ...(detailScope ? { scope: detailScope } : {}),
        },
      }));
    }
  }, [cancelContinuation]);

  const resumeFromTakeover = React.useCallback((options?: ResumeTakeoverOptions): boolean => {
    const saved = resumableTakeoverRef.current;
    if (!saved || typeof onRequestContinuationRef.current !== 'function' || unmountedRef.current) {
      return false;
    }
    const extra = typeof options?.extraInstruction === 'string' ? options.extraInstruction.trim() : '';
    const mergedIntent = extra
      ? (saved.intent ? `${saved.intent}\n用户最新补充要求：${extra}` : extra)
      : saved.intent;
    resumableTakeoverRef.current = null;
    pausedDomSignatureRef.current = null;
    setResumableTakeover(null);
    cancelContinuation();
    continuationSessionRef.current = {
      token: continuationTokenRef.current,
      intent: mergedIntent,
      origin: options?.originOverride ?? saved.origin,
      allowAutoDiscardUnsaved: saved.allowAutoDiscardUnsaved,
      round: Math.min(saved.round, Math.max(0, MAX_CONTINUATION_ROUNDS - 1)),
      completedSteps: saved.completedSteps,
      cancelled: false,
      lastActionFingerprints: new Map(),
      notifiedConfirmSteps: new Set(),
      lastWaitingConfirmIndex: null,
      retrySource: null,
    };
    triggerContinuationRef.current(0, { resumedAfterHumanIntervention: true });
    return true;
  }, [cancelContinuation]);

  const retryGuide = React.useCallback(() => {
    const session = continuationSessionRef.current;
    const retry = session.retrySource;
    if (!retry) return;
    session.cancelled = false;
    session.retrySource = null;
    if (retry.kind === 'steps' && retry.steps.length > 0) {
      recordBatchFingerprints(retry.steps);
      commitActiveGuide({
        steps: retry.steps,
        activeIndex: 0,
        agentMode: true,
        agentStatusText: uiText('正在重试当前步骤…'),
      });
      executorRef.current?.start(retry.steps, { allowAutoDiscardUnsaved: session.allowAutoDiscardUnsaved });
      return;
    }
    if (retry.kind === 'continuation') {
      // 用户主动点重试时清空上一次停滞指纹，允许重新扫描并尝试续接
      session.lastActionFingerprints.clear();
      if (session.round >= MAX_CONTINUATION_ROUNDS) {
        session.round = Math.max(0, MAX_CONTINUATION_ROUNDS - 1);
      }
      triggerContinuationRef.current(retry.completedInBatch);
    }
  }, [recordBatchFingerprints]);

  const confirmGateComplete = React.useCallback(() => {
    executorRef.current?.advanceFromConfirmGate();
  }, []);

  const startGuide = React.useCallback((rawSteps: readonly AiGuideStep[], options?: StartGuideOptions): boolean => {
    const steps = sanitizeSteps(rawSteps);
    if (!steps.length) return false;
    resumableTakeoverRef.current = null;
    pausedDomSignatureRef.current = null;
    setResumableTakeover(null);
    cancelContinuation();
    continuationSessionRef.current = {
      token: continuationTokenRef.current,
      intent: typeof options?.intent === 'string' ? options.intent.trim() : '',
      origin: options?.origin ?? 'drawer',
      allowAutoDiscardUnsaved: Boolean(options?.allowAutoDiscardUnsaved),
      round: 0,
      completedSteps: 0,
      cancelled: false,
      lastActionFingerprints: new Map(),
      notifiedConfirmSteps: new Set(),
      lastWaitingConfirmIndex: null,
      retrySource: null,
    };
    if (hasExecutableAgentSteps(steps)) {
      recordBatchFingerprints(steps);
      commitActiveGuide({ steps, activeIndex: 0, agentMode: true });
      executorRef.current?.start(steps, { allowAutoDiscardUnsaved: Boolean(options?.allowAutoDiscardUnsaved) });
      return true;
    }
    executorRef.current?.stop();
    setAgentStatus('idle');
    commitActiveGuide({ steps, activeIndex: 0 });
    return true;
  }, [cancelContinuation, commitActiveGuide, recordBatchFingerprints]);

  const startLocalPageGuide = React.useCallback((view: string): boolean => {
    const targets = scanVisibleGuideTargets();
    const steps = buildLocalPageGuideSteps(view, targets);
    return startGuide(steps);
  }, [startGuide]);

  const setStepIndex = React.useCallback((index: number) => {
    setActiveGuide(prev => {
      if (!prev) return null;
      if (index < 0 || index >= prev.steps.length) return null;
      return { ...prev, activeIndex: index, awaitingViewMount: false };
    });
  }, []);

  const visibleActiveGuide = scopeChanged ? null : activeGuide;
  const visibleAgentStatus: UiAgentStatus = scopeChanged ? 'idle' : agentStatus;
  const visibleResumableTakeover = scopeChanged ? null : resumableTakeover;

  const value = React.useMemo<AiGuideContextValue>(
    () => ({
      activeGuide: visibleActiveGuide,
      agentStatus: visibleAgentStatus,
      resumableTakeover: visibleResumableTakeover,
      startGuide,
      startLocalPageGuide,
      stopGuide,
      pauseGuide,
      resumeGuide,
      takeoverGuide,
      resumeFromTakeover,
      dismissTakeover,
      retryGuide,
      setStepIndex,
    }),
    [visibleActiveGuide, visibleAgentStatus, visibleResumableTakeover, startGuide, startLocalPageGuide, stopGuide, pauseGuide, resumeGuide, takeoverGuide, resumeFromTakeover, dismissTakeover, retryGuide, setStepIndex],
  );

  const viewChanging = currentView !== undefined
    && prevViewRef.current !== undefined
    && normalizeGuideView(currentView) !== normalizeGuideView(prevViewRef.current);

  return React.createElement(
    AiGuideContext.Provider,
    { value },
    children,
    renderOverlay && visibleActiveGuide
      ? React.createElement(AiGuideOverlay, {
          steps: visibleActiveGuide.steps,
          activeIndex: visibleActiveGuide.activeIndex,
          currentView,
          normalizeView: normalizeGuideView,
          contextBanner: visibleActiveGuide.contextBanner,
          awaitingTarget: !visibleActiveGuide.agentMode && (Boolean(visibleActiveGuide.awaitingViewMount) || viewChanging),
          keepAliveOnMissing: Boolean(visibleActiveGuide.agentMode),
          waitTimeoutMs: CROSS_PAGE_WAIT_MS + 50,
          onStepChange: setStepIndex,
          onClose: stopGuide,
          agentMode: Boolean(visibleActiveGuide.agentMode),
          agentStatus: visibleAgentStatus,
          agentStatusText: visibleActiveGuide.agentStatusText,
          onPauseAgent: pauseGuide,
          onResumeAgent: resumeGuide,
          onTakeoverAgent: takeoverGuide,
          onConfirmGateComplete: confirmGateComplete,
          onRetryAgent: continuationSessionRef.current.retrySource ? retryGuide : undefined,
        })
      : null,
  );
}

export function useAiGuide(): AiGuideContextValue {
  return React.useContext(AiGuideContext);
}
