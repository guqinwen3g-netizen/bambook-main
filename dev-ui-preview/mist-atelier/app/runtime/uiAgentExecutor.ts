import {
  resolveGuideElement,
  type AiGuideAction,
  type AiGuideStep,
  type UiAgentOverlayStatus,
} from '../../../../components/mist/AiGuideOverlay';
import { uiText } from '../../../../services/interfaceLanguage';

export type UiAgentStatus = UiAgentOverlayStatus;

export type UiAgentExecutionState = {
  status: UiAgentStatus;
  activeIndex: number;
  totalSteps: number;
  currentStep: AiGuideStep | null;
  statusText: string;
  safetyDowngraded?: boolean;
  errorMessage?: string;
};

export type UiAgentExecutorOptions = {
  /** 跨页导航回调；未提供时对安全导航元素（如 nav.*）退回点击触发。 */
  onNavigate?: (view: string, step: AiGuideStep) => void | Promise<void>;
  /** 获取扫描/定位根容器，默认 document / .mist-root。 */
  getRoot?: () => HTMLElement | Document | null;
  /** 状态变更监听回调。 */
  onStateChange?: (state: UiAgentExecutionState) => void;
  /** 每步动作前后展示脉冲与视觉停顿时间（毫秒），默认 360ms。 */
  stepDelayMs?: number;
  /** 等待目标元素挂载的最长时间（毫秒），默认 3000ms。 */
  waitTimeoutMs?: number;
};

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
      stepDelayMs: options.stepDelayMs ?? 360,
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

  private async waitForElement(target: string, token: number): Promise<HTMLElement | null> {
    const getRoot = () => this.options.getRoot?.() ?? null;
    const immediate = resolveGuideElement(target, getRoot());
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
        const found = resolveGuideElement(target, getRoot());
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
      timeoutTimer = window.setTimeout(() => finish(resolveGuideElement(target, getRoot())), this.options.waitTimeoutMs);
      this.cleanupWaiters.push(() => finish(null));
    });
  }

  private async runLoop(token: number): Promise<void> {
    for (let i = 0; i < this.steps.length; i++) {
      if (!(await this.waitIfPaused(token))) return;

      const step = this.steps[i];
      const action: AiGuideAction = step.requiresConfirm ? 'confirm_gate' : (step.action ?? 'highlight');

      this.emit({
        status: action === 'confirm_gate' || action === 'highlight' ? 'waiting_confirm' : 'running',
        activeIndex: i,
        totalSteps: this.steps.length,
        currentStep: step,
        statusText: defaultActionStatusText(action),
        safetyDowngraded: false,
        errorMessage: undefined,
      });

      if (action === 'navigate') {
        const targetView = (step.value || step.view || (step.target.startsWith('nav.') ? step.target.slice(4) : '')).trim();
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

        // 若存在下一步，等待下一步目标挂载就绪
        const nextStep = this.steps[i + 1];
        if (nextStep) {
          await this.waitForElement(nextStep.target, token);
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
        const ok = setReactControlValue(el, step.value ?? '');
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
      this.emit({
        status: 'completed',
        activeIndex: Math.max(0, this.steps.length - 1),
        currentStep: null,
        statusText: uiText('协助完成'),
      });
    }
  }
}
