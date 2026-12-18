import {
  resolveGuideElement,
  type AiGuideAction,
  type AiGuideStep as OverlayAiGuideStep,
  type UiAgentOverlayStatus,
} from '../../../../components/mist/AiGuideOverlay';
import { uiText } from '../../../../services/interfaceLanguage';

export type AiGuideStep = OverlayAiGuideStep & {
  /** 可选：该步为跨页导航或安全开窗点击，且需等新视图/弹窗挂载后自动二次扫描续接后续填表步骤。 */
  continueAfterMount?: boolean;
};

export type UiAgentStatus = UiAgentOverlayStatus | 'continuing';

export type UiAgentExecutionState = {
  status: UiAgentStatus;
  activeIndex: number;
  totalSteps: number;
  currentStep: AiGuideStep | null;
  statusText: string;
  safetyDowngraded?: boolean;
  errorMessage?: string;
  /** 当前批次顺利执行完毕时，是否由最后一步请求跨页/开窗自动二次扫描续接。 */
  shouldContinueAfterMount?: boolean;
  /** 本批次已执行完成的步骤总数。 */
  completedSteps?: number;
};

export type UiAgentExecutorOptions = {
  /** 跨页导航回调；未提供时对安全导航元素（如 nav.*）退回点击触发。 */
  onNavigate?: (view: string, step: AiGuideStep) => void | Promise<void>;
  /** 获取扫描/定位根容器，默认 document / .mist-root。 */
  getRoot?: () => HTMLElement | Document | null;
  /** 状态变更监听回调。 */
  onStateChange?: (state: UiAgentExecutionState) => void;
  /** 每步动作前后展示脉冲与视觉停顿时间（毫秒），默认 480ms。 */
  stepDelayMs?: number;
  /** 等待目标元素挂载的最长时间（毫秒），默认 3000ms。 */
  waitTimeoutMs?: number;
};

export const DEFAULT_AGENT_STEP_DELAY_MS = 480;

const EXECUTABLE_ACTIONS = new Set<AiGuideAction>(['navigate', 'click', 'fill', 'select', 'confirm_gate']);

const SENSITIVE_ZH_RE = /(?:提交|保存|批准|通过|确认|删除|作废|付款|打款|收款|开票|发送|放行|签发|结账|核销|退货|退款|归档|撤回|驳回|拒绝)/;
const SENSITIVE_EN_RE = /(?:^|[\s._:/-])(submit|save|approve|confirm|delete|remove|void|pay|payment|send|release|issue|post|reconcile|refund|archive|reject|withdraw)(?:$|[\s._:/-])/i;

/** 判断步骤列表是否包含需要 UI-Agent 执行器接管的可执行动作。纯 highlight 返回 false 以保持原只读模式。 */
export function hasExecutableAgentSteps(steps: readonly AiGuideStep[]): boolean {
  return steps.some(step => Boolean(step.requiresConfirm || (step.action && EXECUTABLE_ACTIONS.has(step.action))));
}

/**
 * 硬性安全拦截：判断 click 目标是否属于高风险/写库/资金/审批/发送类动作。
 * 命中时严禁自动点击，必须自动降级为 confirm_gate 高亮停顿，等待用户本人核对并点击。
 */
export function isSensitiveActionTarget(step: AiGuideStep, el?: HTMLElement | null): boolean {
  if (step.requiresConfirm || step.action === 'confirm_gate') return true;

  const explicitType = el?.getAttribute('type')?.toLowerCase();
  if (explicitType === 'submit') return true;

  const candidates = [
    step.target,
    step.title,
    el?.dataset?.aiGuide ?? '',
    el?.dataset?.aiGuideLabel ?? '',
    el?.getAttribute('aria-label') ?? '',
    el?.getAttribute('name') ?? '',
    el?.id ?? '',
    el?.textContent ?? '',
  ];

  for (const raw of candidates) {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (SENSITIVE_ZH_RE.test(text) || SENSITIVE_EN_RE.test(text)) {
      return true;
    }
  }
  return false;
}

function findNativeControl(el: HTMLElement): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null {
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  }
  const inner = el.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    'input:not([type="hidden"]), textarea, select',
  );
  return inner ?? null;
}

function resetReactValueTracker(el: HTMLElement, prevValue: string) {
  const tracker = (el as unknown as { _valueTracker?: { setValue?: (v: string) => void } })._valueTracker;
  if (tracker && typeof tracker.setValue === 'function') {
    tracker.setValue(prevValue);
  }
}

function dispatchControlEvents(el: HTMLElement) {
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function parseBooleanValue(value: string): boolean | null {
  const normalized = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'on', 'checked', '是', '开启', '勾选'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off', 'unchecked', '否', '关闭', '取消'].includes(normalized)) return false;
  return null;
}

/**
 * React 兼容受控表单赋值：
 * 使用原生 prototype setter 写入值并重置 React _valueTracker，再派发 input / change 事件，
 * 100% 触发 React 受控表单状态更新与联动计算。`<select>` 支持 value 或可见文本匹配。
 */
export function setReactControlValue(el: HTMLElement, value: string): boolean {
  const control = findNativeControl(el);
  if (!control) {
    // 兼容无原生 input 的自定义 combobox：尝试展开并按可见文本点击匹配 option
    if (el.getAttribute('role') === 'combobox') {
      el.focus?.();
      el.click();
      const targetText = value.trim().toLowerCase();
      const listboxId = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
      const scope: ParentNode = (listboxId && document.getElementById(listboxId)) || document;
      const options = Array.from(scope.querySelectorAll<HTMLElement>('[role="option"]'));
      const matched = options.find(opt => (opt.textContent ?? '').trim().toLowerCase() === targetText)
        ?? options.find(opt => (opt.textContent ?? '').trim().toLowerCase().includes(targetText));
      if (matched) {
        matched.click();
        return true;
      }
    }
    return false;
  }

  if ((control as HTMLInputElement).disabled || (control as HTMLInputElement).readOnly) {
    return false;
  }

  control.focus?.();

  if (control instanceof HTMLInputElement) {
    const inputType = (control.type || 'text').toLowerCase();
    if (inputType === 'checkbox' || inputType === 'radio') {
      const desired = parseBooleanValue(value);
      if (desired === null) return false;
      const prevChecked = String(control.checked);
      const checkedSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
      if (checkedSetter) {
        checkedSetter.call(control, desired);
      } else {
        control.checked = desired;
      }
      resetReactValueTracker(control, prevChecked);
      control.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      dispatchControlEvents(control);
      return true;
    }

    const prevValue = control.value;
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (valueSetter) {
      valueSetter.call(control, value);
    } else {
      control.value = value;
    }
    resetReactValueTracker(control, prevValue);
    dispatchControlEvents(control);
    return true;
  }

  if (control instanceof HTMLTextAreaElement) {
    const prevValue = control.value;
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (valueSetter) {
      valueSetter.call(control, value);
    } else {
      control.value = value;
    }
    resetReactValueTracker(control, prevValue);
    dispatchControlEvents(control);
    return true;
  }

  if (control instanceof HTMLSelectElement) {
    const options = Array.from(control.options);
    const trimmed = value.trim();
    const lower = trimmed.toLowerCase();
    const matched =
      options.find(opt => !opt.disabled && opt.value === trimmed)
      ?? options.find(opt => !opt.disabled && opt.value.toLowerCase() === lower)
      ?? options.find(opt => !opt.disabled && (opt.textContent ?? '').trim() === trimmed)
      ?? options.find(opt => !opt.disabled && (opt.textContent ?? '').trim().toLowerCase() === lower)
      ?? options.find(opt => !opt.disabled && (opt.textContent ?? '').trim().toLowerCase().includes(lower));
    if (!matched) return false;

    const prevValue = control.value;
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
    if (valueSetter) {
      valueSetter.call(control, matched.value);
    } else {
      control.value = matched.value;
    }
    resetReactValueTracker(control, prevValue);
    dispatchControlEvents(control);
    return true;
  }

  return false;
}

function defaultActionStatusText(action: AiGuideAction | undefined): string {
  switch (action) {
    case 'navigate':
      return uiText('正在前往目标页面…');
    case 'click':
      return uiText('正在打开…');
    case 'fill':
      return uiText('正在填写…');
    case 'select':
      return uiText('正在选择…');
    case 'confirm_gate':
      return uiText('已填好，请核对后点击确认');
    default:
      return uiText('请按提示操作');
  }
}

function scrollIntoViewIfNeeded(el: HTMLElement) {
  if (typeof el.scrollIntoView !== 'function') return;
  const rect = el.getBoundingClientRect();
  const vh = typeof window !== 'undefined' ? (window.innerHeight || 800) : 800;
  const vw = typeof window !== 'undefined' ? (window.innerWidth || 1280) : 1280;
  if (rect.top < 56 || rect.bottom > vh - 56 || rect.left < 24 || rect.right > vw - 24) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
  }
}

function isCustomButtonCombobox(el: HTMLElement): boolean {
  if (el.getAttribute('role') !== 'combobox') return false;
  const tag = el.tagName.toLowerCase();
  return tag !== 'input' && tag !== 'textarea' && tag !== 'select';
}

function isInputCombobox(el: HTMLElement): el is HTMLInputElement {
  return el instanceof HTMLInputElement && el.getAttribute('role') === 'combobox';
}

function isElementVisibleInDoc(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest('[hidden], [inert]')) return false;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function isOptionDisabled(opt: HTMLElement): boolean {
  return (opt as HTMLButtonElement).disabled === true
    || opt.getAttribute('aria-disabled') === 'true'
    || opt.hasAttribute('data-disabled');
}

function findComboboxOptions(trigger: HTMLElement): HTMLElement[] {
  if (typeof document === 'undefined') return [];
  const listboxId = trigger.getAttribute('aria-controls') || trigger.getAttribute('aria-owns');
  if (listboxId) {
    const controlled = document.getElementById(listboxId);
    if (isElementVisibleInDoc(controlled)) {
      const opts = Array.from(controlled.querySelectorAll<HTMLElement>('[role="option"]'))
        .filter(opt => isElementVisibleInDoc(opt) && !isOptionDisabled(opt));
      if (opts.length) return opts;
    }
  }

  const listboxes = Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"]'))
    .filter(box => isElementVisibleInDoc(box) && !box.closest('.mist-guide-card, .mist-ui-agent-bar, .mist-ai-float'));
  for (let i = listboxes.length - 1; i >= 0; i -= 1) {
    const opts = Array.from(listboxes[i].querySelectorAll<HTMLElement>('[role="option"]'))
      .filter(opt => isElementVisibleInDoc(opt) && !isOptionDisabled(opt));
    if (opts.length) return opts;
  }

  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
    .filter(opt => isElementVisibleInDoc(opt) && !isOptionDisabled(opt) && !opt.closest('.mist-guide-card, .mist-ui-agent-bar, .mist-ai-float'));
}

function normalizeOptionText(raw: string | null | undefined): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim();
}

function readOptionValue(opt: HTMLElement): string {
  return normalizeOptionText(opt.dataset.value ?? opt.getAttribute('value') ?? '');
}

function matchComboboxOption(
  options: readonly HTMLElement[],
  targetValue: string,
  mode: 'fuzzy' | 'exact-or-unique',
): HTMLElement | null {
  const trimmed = normalizeOptionText(targetValue);
  if (!trimmed || !options.length) return null;
  const lower = trimmed.toLowerCase();

  // 1. 精确文本或 value 匹配
  const exact = options.find(opt => {
    const text = normalizeOptionText(opt.textContent);
    const val = readOptionValue(opt);
    return text === trimmed || (val && val === trimmed);
  });
  if (exact) return exact;

  // 2. 忽略大小写精确匹配
  const exactCi = options.find(opt => {
    const text = normalizeOptionText(opt.textContent).toLowerCase();
    const val = readOptionValue(opt).toLowerCase();
    return text === lower || (val && val === lower);
  });
  if (exactCi) return exactCi;

  // 3. 忽略大小写包含匹配
  const partialMatches = options.filter(opt => {
    const text = normalizeOptionText(opt.textContent).toLowerCase();
    const val = readOptionValue(opt).toLowerCase();
    return (text && text.includes(lower)) || (val && val.includes(lower));
  });
  if (mode === 'exact-or-unique') {
    return partialMatches.length === 1 ? partialMatches[0] : null;
  }
  if (partialMatches.length > 0) return partialMatches[0];

  // 4. 反向包含（如目标值带有附加说明，选项文本为规范短名且长度 >= 2）
  const reverseMatch = options.find(opt => {
    const text = normalizeOptionText(opt.textContent).toLowerCase();
    return text.length >= 2 && lower.includes(text);
  });
  return reverseMatch ?? null;
}

function slugifyFallbackField(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s/\\|:,;()（）[\]【】{}<>!?！？'"`~@#$%^&*+=]+/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fff._-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 64);
}

function resolveFieldByEnhancedLabel(target: string, root: HTMLElement | Document | null): HTMLElement | null {
  if (!target.startsWith('field:') || typeof document === 'undefined') return null;
  const want = slugifyFallbackField(target.slice(6));
  if (!want) return null;
  const scope: ParentNode = root ?? document.querySelector('.mist-root') ?? document;
  const nodes = scope.querySelectorAll<HTMLElement>(
    'input:not([type="hidden"]), textarea, select, [role="combobox"], button, [role="button"]',
  );
  for (const node of nodes) {
    if (!isElementVisibleInDoc(node)) continue;
    if (node.closest('.mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) continue;
    const labelledBy = node.getAttribute('aria-labelledby')?.trim();
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map(id => document.getElementById(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '')
        .filter(Boolean)
        .join(' ')
        .replace(/[*＊:：]+$/, '')
        .trim();
      if (text && slugifyFallbackField(text) === want) return node;
    }
    const fieldWrap = node.closest('.mist-field, .mist-form-row, [data-field]');
    if (fieldWrap) {
      const labelEl = fieldWrap.querySelector<HTMLElement>('.mist-field-label, .mist-label');
      if (labelEl && !labelEl.contains(node)) {
        const text = (labelEl.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/[*＊:：]+$/, '').trim();
        if (text && slugifyFallbackField(text) === want) return node;
      }
    }
  }
  return null;
}

/**
 * 类 Playwright 的前端受控 UI-Agent 协同执行引擎。
 * 遵循「可帮填、可帮开窗、绝不替点高风险提交/确认/资金/删除」铁律，随时支持暂停、继续与接管。
 */
export class UiAgentExecutor {
  private readonly options: Required<Pick<UiAgentExecutorOptions, 'stepDelayMs' | 'waitTimeoutMs'>> & UiAgentExecutorOptions;
  private steps: AiGuideStep[] = [];
  private runToken = 0;
  private state: UiAgentExecutionState = {
    status: 'idle',
    activeIndex: 0,
    totalSteps: 0,
    currentStep: null,
    statusText: '',
  };

  private pauseResolvers: Array<() => void> = [];
  private confirmResolvers: Array<() => void> = [];
  private cleanupWaiters: Array<() => void> = [];

  constructor(options: UiAgentExecutorOptions = {}) {
    this.options = {
      stepDelayMs: options.stepDelayMs ?? DEFAULT_AGENT_STEP_DELAY_MS,
      waitTimeoutMs: options.waitTimeoutMs ?? 3000,
      ...options,
    };
  }

  getState(): UiAgentExecutionState {
    return { ...this.state };
  }

  private emit(patch: Partial<UiAgentExecutionState>) {
    this.state = { ...this.state, ...patch };
    this.options.onStateChange?.(this.getState());
  }

  private clearActiveWaiters() {
    for (const fn of this.cleanupWaiters.splice(0)) {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    }
    for (const resolve of this.pauseResolvers.splice(0)) resolve();
    for (const resolve of this.confirmResolvers.splice(0)) resolve();
  }

  start(rawSteps: readonly AiGuideStep[]): void {
    this.clearActiveWaiters();
    this.runToken += 1;
    const token = this.runToken;
    this.steps = rawSteps.map(step => ({ ...step }));

    if (!this.steps.length) {
      this.emit({
        status: 'idle',
        activeIndex: 0,
        totalSteps: 0,
        currentStep: null,
        statusText: '',
        safetyDowngraded: false,
        errorMessage: undefined,
        shouldContinueAfterMount: false,
        completedSteps: 0,
      });
      return;
    }

    this.emit({
      status: 'running',
      activeIndex: 0,
      totalSteps: this.steps.length,
      currentStep: this.steps[0],
      statusText: defaultActionStatusText(this.steps[0].action),
      safetyDowngraded: false,
      errorMessage: undefined,
      shouldContinueAfterMount: false,
      completedSteps: 0,
    });

    void this.runLoop(token);
  }

  pause(): void {
    if (this.state.status !== 'running') return;
    this.emit({
      status: 'paused',
      statusText: uiText('已暂停'),
    });
  }

  resume(): void {
    if (this.state.status === 'waiting_confirm') {
      this.advanceFromConfirmGate();
      return;
    }
    if (this.state.status !== 'paused') return;
    const step = this.steps[this.state.activeIndex] ?? null;
    this.emit({
      status: 'running',
      statusText: defaultActionStatusText(step?.action),
    });
    for (const resolve of this.pauseResolvers.splice(0)) resolve();
  }

  /** 用户主动接管（按 Esc 或点「我来接管」）：立即停止后续动作，完整保留已填写的表单值。 */
  takeover(): void {
    this.runToken += 1;
    this.clearActiveWaiters();
    this.emit({
      status: 'taken_over',
      statusText: uiText('已由你接管'),
    });
  }

  /** 彻底停止并重置为 idle。 */
  stop(): void {
    this.runToken += 1;
    this.clearActiveWaiters();
    this.steps = [];
    this.emit({
      status: 'idle',
      activeIndex: 0,
      totalSteps: 0,
      currentStep: null,
      statusText: '',
      safetyDowngraded: false,
      errorMessage: undefined,
      shouldContinueAfterMount: false,
      completedSteps: 0,
    });
  }

  /** 当用户在 confirm_gate / highlight 步骤亲自点击完成后，推进到下一步或收尾。 */
  advanceFromConfirmGate(): void {
    if (this.state.status !== 'waiting_confirm') return;
    for (const resolve of this.confirmResolvers.splice(0)) resolve();
  }

  private isCancelled(token: number): boolean {
    return this.runToken !== token;
  }

  private async waitIfPaused(token: number): Promise<boolean> {
    while (!this.isCancelled(token) && this.state.status === 'paused') {
      await new Promise<void>(resolve => {
        this.pauseResolvers.push(resolve);
      });
    }
    return !this.isCancelled(token);
  }

  private async delay(ms: number, token: number): Promise<boolean> {
    if (ms <= 0) return !this.isCancelled(token);
    await new Promise<void>(resolve => {
      const timer = window.setTimeout(() => {
        cleanup();
        resolve();
      }, ms);
      const cleanup = () => {
        window.clearTimeout(timer);
      };
      this.cleanupWaiters.push(() => {
        cleanup();
        resolve();
      });
    });
    return !this.isCancelled(token);
  }

  private async waitForConfirmGate(token: number): Promise<boolean> {
    if (this.isCancelled(token)) return false;
    await new Promise<void>(resolve => {
      this.confirmResolvers.push(resolve);
    });
    return !this.isCancelled(token);
  }

  private resolveTarget(target: string): HTMLElement | null {
    const root = this.options.getRoot?.() ?? null;
    return resolveGuideElement(target, root) ?? resolveFieldByEnhancedLabel(target, root);
  }

  private async waitForElement(target: string, token: number): Promise<HTMLElement | null> {
    const getRoot = () => this.options.getRoot?.() ?? null;
    const immediate = this.resolveTarget(target);
    if (immediate) return immediate;

    if (this.options.waitTimeoutMs <= 0 || typeof document === 'undefined') {
      return null;
    }

    return await new Promise<HTMLElement | null>(resolve => {
      let settled = false;
      let observer: MutationObserver | null = null;
      let pollTimer: number | null = null;
      let timeoutTimer: number | null = null;

      const finish = (el: HTMLElement | null) => {
        if (settled) return;
        settled = true;
        observer?.disconnect();
        if (pollTimer !== null) window.clearInterval(pollTimer);
        if (timeoutTimer !== null) window.clearTimeout(timeoutTimer);
        resolve(el);
      };

      const check = () => {
        if (this.isCancelled(token)) {
          finish(null);
          return;
        }
        const found = this.resolveTarget(target);
        if (found) finish(found);
      };

      if (typeof MutationObserver !== 'undefined') {
        const root = getRoot();
        const observeRoot = root instanceof HTMLElement ? root : document.body;
        if (observeRoot) {
          observer = new MutationObserver(check);
          observer.observe(observeRoot, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['style', 'class', 'hidden', 'inert', 'data-ai-guide', 'aria-modal'],
          });
        }
      }

      pollTimer = window.setInterval(check, 60);
      timeoutTimer = window.setTimeout(() => finish(this.resolveTarget(target)), this.options.waitTimeoutMs);
      this.cleanupWaiters.push(() => finish(null));
    });
  }

  private async waitForComboboxOptions(
    trigger: HTMLElement,
    token: number,
    timeoutMs: number,
  ): Promise<HTMLElement[]> {
    const immediate = findComboboxOptions(trigger);
    if (immediate.length) return immediate;
    if (timeoutMs <= 0 || typeof document === 'undefined') return [];

    return await new Promise<HTMLElement[]>(resolve => {
      let settled = false;
      let observer: MutationObserver | null = null;
      let pollTimer: number | null = null;
      let timeoutTimer: number | null = null;

      const finish = (opts: HTMLElement[]) => {
        if (settled) return;
        settled = true;
        observer?.disconnect();
        if (pollTimer !== null) window.clearInterval(pollTimer);
        if (timeoutTimer !== null) window.clearTimeout(timeoutTimer);
        resolve(opts);
      };

      const check = () => {
        if (this.isCancelled(token)) {
          finish([]);
          return;
        }
        const opts = findComboboxOptions(trigger);
        if (opts.length) finish(opts);
      };

      if (typeof MutationObserver !== 'undefined' && document.body) {
        observer = new MutationObserver(check);
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'hidden', 'inert', 'aria-expanded', 'aria-controls', 'role'],
        });
      }

      pollTimer = window.setInterval(check, 40);
      timeoutTimer = window.setTimeout(() => finish(findComboboxOptions(trigger)), timeoutMs);
      this.cleanupWaiters.push(() => finish([]));
    });
  }

  private async selectCustomButtonCombobox(
    el: HTMLElement,
    value: string,
    token: number,
  ): Promise<'selected' | 'unmatched' | 'cancelled'> {
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') {
      return 'unmatched';
    }

    if (el.getAttribute('aria-expanded') !== 'true') {
      el.focus?.();
      el.click();
    }

    const waitMs = Math.min(Math.max(this.options.waitTimeoutMs, 200), 1200);
    const options = await this.waitForComboboxOptions(el, token, waitMs);
    if (this.isCancelled(token)) return 'cancelled';

    const matched = matchComboboxOption(options, value, 'fuzzy');
    if (!matched) {
      return 'unmatched';
    }

    matched.click();
    if (this.options.stepDelayMs > 0) {
      if (!(await this.delay(Math.min(this.options.stepDelayMs, 100), token))) return 'cancelled';
    } else {
      await Promise.resolve();
      if (this.isCancelled(token)) return 'cancelled';
    }

    // 确认下拉已收起；若部分自定义实现未自动收起，发送 Escape 协助收起
    if (el.getAttribute('aria-expanded') === 'true') {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }
    return 'selected';
  }

  private async typeTextVisibly(
    el: HTMLElement,
    value: string,
    token: number,
  ): Promise<boolean> {
    if (this.options.stepDelayMs <= 0 || value.length <= 1) {
      return setReactControlValue(el, value);
    }
    const isPlainTextInput = (
      (el instanceof HTMLInputElement && !['number', 'date', 'datetime-local', 'month', 'time', 'week', 'range', 'color'].includes(el.type))
      || el instanceof HTMLTextAreaElement
    );
    if (!isPlainTextInput) {
      return setReactControlValue(el, value);
    }
    const chars = Array.from(value);
    const maxSteps = 16;
    const chunkSize = Math.max(1, Math.ceil(chars.length / maxSteps));
    const perStepMs = Math.max(18, Math.min(36, Math.floor(480 / Math.ceil(chars.length / chunkSize))));
    let current = '';
    for (let idx = 0; idx < chars.length; idx += chunkSize) {
      if (this.isCancelled(token)) return false;
      current += chars.slice(idx, idx + chunkSize).join('');
      if (!setReactControlValue(el, current)) return false;
      if (idx + chunkSize < chars.length) {
        if (!(await this.delay(perStepMs, token))) return false;
      }
    }
    return true;
  }

  private async fillInputCombobox(
    el: HTMLInputElement,
    value: string,
    token: number,
  ): Promise<boolean> {
    const ok = await this.typeTextVisibly(el, value, token);
    if (!ok) return false;

    if (this.options.stepDelayMs > 0) {
      if (!(await this.delay(Math.min(this.options.stepDelayMs, 120), token))) return true;
    } else {
      await Promise.resolve();
      if (this.isCancelled(token)) return true;
    }

    const options = findComboboxOptions(el);
    if (options.length) {
      const matched = matchComboboxOption(options, value, 'exact-or-unique');
      if (matched) {
        matched.click();
      }
    }
    return true;
  }

  private async runLoop(token: number): Promise<void> {
    let lastStepSafetyDowngraded = false;
    for (let i = 0; i < this.steps.length; i++) {
      if (!(await this.waitIfPaused(token))) return;

      const step = this.steps[i];
      const action: AiGuideAction = step.requiresConfirm ? 'confirm_gate' : (step.action ?? 'highlight');
      if (i === this.steps.length - 1) {
        lastStepSafetyDowngraded = false;
      }

      this.emit({
        status: action === 'confirm_gate' || action === 'highlight' ? 'waiting_confirm' : 'running',
        activeIndex: i,
        totalSteps: this.steps.length,
        currentStep: step,
        statusText: defaultActionStatusText(action),
        safetyDowngraded: false,
        errorMessage: undefined,
        shouldContinueAfterMount: false,
      });

      if (action === 'navigate') {
        const routeRe = /^[a-z0-9/_:-]{1,80}$/i;
        const candidates = [step.view, step.value, step.target.startsWith('nav.') ? step.target.slice(4) : ''];
        const targetView = candidates
          .map(v => (typeof v === 'string' ? v.trim() : ''))
          .find(v => Boolean(v && routeRe.test(v))) ?? '';

        // 切页前先给极光指针留出飞向菜单的视觉节奏
        if (this.options.stepDelayMs > 0) {
          if (!(await this.delay(Math.min(this.options.stepDelayMs, 360), token))) return;
          if (!(await this.waitIfPaused(token))) return;
        }

        if (targetView && this.options.onNavigate) {
          try {
            await this.options.onNavigate(targetView, step);
          } catch (err) {
            if (this.isCancelled(token)) return;
            this.emit({
              status: 'error',
              statusText: uiText('页面跳转失败'),
              errorMessage: err instanceof Error ? err.message : String(err),
            });
            return;
          }
        } else {
          const navEl = await this.waitForElement(step.target, token);
          if (this.isCancelled(token)) return;
          if (navEl && !isSensitiveActionTarget(step, navEl)) {
            scrollIntoViewIfNeeded(navEl);
            navEl.click();
          }
        }

        const nextStep = this.steps[i + 1];
        const isMultiPageTourNext = Boolean(
          nextStep && (
            nextStep.action === 'navigate'
            || nextStep.target.startsWith('nav.')
          ),
        );
        if (isMultiPageTourNext) {
          // 多页导览场景：绝不因为下一个侧边栏按钮已存在就 0ms 瞬切到底，停留足够时间展示当前页与讲解
          const dwellMs = this.options.stepDelayMs > 0 ? Math.max(this.options.stepDelayMs * 3.5, 1800) : 0;
          if (dwellMs > 0) {
            if (!(await this.delay(dwellMs, token))) return;
            if (!(await this.waitIfPaused(token))) return;
          }
        } else if (nextStep) {
          await this.waitForElement(nextStep.target, token);
          if (this.options.stepDelayMs > 0) {
            if (!(await this.delay(Math.min(this.options.stepDelayMs, 260), token))) return;
          }
        } else {
          await this.delay(this.options.stepDelayMs, token);
        }
        if (this.isCancelled(token)) return;
        continue;
      }

      const el = await this.waitForElement(step.target, token);
      if (this.isCancelled(token)) return;

      if (!el) {
        this.emit({
          status: 'error',
          statusText: uiText('未找到目标控件，请手动继续'),
          errorMessage: `Target not found: ${step.target}`,
        });
        return;
      }

      if (!(await this.waitIfPaused(token))) return;
      scrollIntoViewIfNeeded(el);

      if (action === 'highlight' || action === 'confirm_gate') {
        this.emit({
          status: 'waiting_confirm',
          activeIndex: i,
          currentStep: step,
          statusText: action === 'confirm_gate'
            ? uiText('已填好，请核对后点击确认')
            : uiText('请按提示操作'),
        });
        if (!(await this.waitForConfirmGate(token))) return;
        continue;
      }

      if (action === 'click') {
        // 硬性安全拦截：高风险提交/保存/审批/确认/删除/资金/发送动作严禁自动点击，强制降级为 confirm_gate
        if (isSensitiveActionTarget(step, el)) {
          if (i === this.steps.length - 1) {
            lastStepSafetyDowngraded = true;
          }
          this.emit({
            status: 'waiting_confirm',
            activeIndex: i,
            currentStep: { ...step, action: 'confirm_gate', requiresConfirm: true },
            statusText: uiText('已填好，请核对后点击确认'),
            safetyDowngraded: true,
          });
          if (!(await this.waitForConfirmGate(token))) return;
          continue;
        }

        el.focus?.();
        if (!(await this.delay(this.options.stepDelayMs, token))) return;
        if (!(await this.waitIfPaused(token))) return;
        el.click();
        if (!(await this.delay(Math.min(this.options.stepDelayMs, 240), token))) return;
        continue;
      }

      if (action === 'fill' || action === 'select') {
        el.focus?.();
        if (!(await this.delay(Math.min(this.options.stepDelayMs, 260), token))) return;
        if (!(await this.waitIfPaused(token))) return;

        if (isCustomButtonCombobox(el)) {
          const outcome = await this.selectCustomButtonCombobox(el, step.value ?? '', token);
          if (outcome === 'cancelled' || this.isCancelled(token)) return;
          if (outcome === 'unmatched') {
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight' },
              statusText: uiText('未找到匹配选项，请手动选择'),
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          if (!(await this.delay(this.options.stepDelayMs, token))) return;
          continue;
        }

        if (isInputCombobox(el)) {
          const ok = await this.fillInputCombobox(el, step.value ?? '', token);
          if (this.isCancelled(token)) return;
          if (!ok) {
            this.emit({
              status: 'error',
              statusText: uiText('无法自动填写此项，请手动输入'),
              errorMessage: `Failed to ${action} target: ${step.target}`,
            });
            return;
          }
          if (!(await this.delay(this.options.stepDelayMs, token))) return;
          continue;
        }

        const ok = await this.typeTextVisibly(el, step.value ?? '', token);
        if (!ok) {
          this.emit({
            status: 'error',
            statusText: uiText('无法自动填写此项，请手动输入'),
            errorMessage: `Failed to ${action} target: ${step.target}`,
          });
          return;
        }
        if (!(await this.delay(this.options.stepDelayMs, token))) return;
        continue;
      }
    }

    if (!this.isCancelled(token)) {
      const lastStep = this.steps[this.steps.length - 1] ?? null;
      const shouldContinueAfterMount = Boolean(
        lastStep?.continueAfterMount
        && !lastStep.requiresConfirm
        && lastStep.action !== 'confirm_gate'
        && !lastStepSafetyDowngraded,
      );
      this.emit({
        status: 'completed',
        activeIndex: Math.max(0, this.steps.length - 1),
        currentStep: null,
        statusText: shouldContinueAfterMount ? uiText('正在识别新页面表单…') : uiText('协助完成'),
        shouldContinueAfterMount,
        completedSteps: this.steps.length,
      });
    }
  }
}
