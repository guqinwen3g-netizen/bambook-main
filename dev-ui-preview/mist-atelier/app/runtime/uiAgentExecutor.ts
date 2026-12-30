import {
  FLOATING_DROPDOWN_SELECTOR,
  computeFieldGuideKey,
  findTopmostModal,
  isFloatingRoleOverlay,
  isOverlayNodeVisible,
  resolveGuideElement,
  type AiGuideAction,
  type AiGuideStep as OverlayAiGuideStep,
  type UiAgentOverlayStatus,
} from '../../../../components/mist/AiGuideOverlay';
import { uiText } from '../../../../services/interfaceLanguage';
import { businessDate, businessInputValue, businessNow } from './businessClock';
import { normalizeCompareViewPath } from './viewAliases';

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
  /** 本步骤触发并阻断流程的表单可见校验提示（如点击「下一步」未前进）。 */
  validationErrors?: string[];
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

const SENSITIVE_ZH_RE = /(?:提交|保存|批准|通过|确认|确定|执行|核准|签字|结算|转单|下单|结案|解冻|解除|清空|导入|导出|上传|删除|作废|付款|打款|收款|开票|发送|发信|重发|放行|冲回|红冲|冲正|冲抵|整体交接|提级上报|退出登录|全部标为已读|断开连接|存档|存为草稿|取消寻样|设为主图|同步(?:已返样|原邮箱)|销户|注销|停用|冻结|撤销|撤回|退回|离港|移交|放弃|拒收|重置密码|登记出库|登记扣款|登记退款|结账|反结账|核销|签发|拒绝|退款|退货|归档|驳回|移除|写入|认领|接手|重新生成|授权进入|验证并绑定|发起.{0,6}申请|完成(?:单证|发货)准备|一键建|生成\s*(?:正式|草稿|(?:合并)?(?:采购单|加工合同)|报关|申报|画册|对账单|通知单|辅料通知单|CI|PL)|取消(?:计划|订单|合同|发票|出运|采购|申请|审批|单据|核销|收款|付款|排期|报关|报价|开发|质检|索赔|任务|委外|入库|出库|交付|发运|结算|放行))/;
const SENSITIVE_EN_RE = /(?:^|[\s._:/-])(submit|save|approve|confirm|execute|delete|remove|void|pay|payment|send|resend|release|reconcile|settle|revoke|disable|freeze|unfreeze|clear|import|export|upload|sign|depart|cancel|reverse|reopen|return|reset|reject|refund|issue|close|writeoff|write[\s_-]?off|deduct|post|archive|withdraw)(?:$|[\s._:/-])/i;
const BENIGN_DISMISS_TEXT_RE = /^(?:field:)?(?:(?:dialog|modal|drawer|popover|sheet|panel|confirm|editor|form|overlay)[._:/-])?(?:取消|关闭|cancel|close)(?:\s+(?:dialog|modal|drawer|popover|panel|window))?$/i;
const BENIGN_OPENER_TEXT_RE = /^(?:(?:基于本版)?直接下单|凭证导出|批量导入(?:订单|原料参考价)?|(?:\+\s*)?(?:新建|手工新建|从.*新建|导入.*模板|下载.*模板))/;
const BENIGN_READONLY_VIEW_TEXT_RE = /^(?:查看|浏览|预览|展开|收起|筛选|回到|返回|前往|切换至?|跳转到?|去处理|去查看)[^，,。；;]{0,24}$/;
const COMPOUND_WRITE_VERB_RE = /(?:(?:并|且|后|然后|再|立即|直接|马上|顺便)\s*(?:提交|保存|批准|通过|确认|删除|作废|付款|打款|收款|开票|发送|发信|放行|核销|结账|退回|驳回|签发|归档|撤销|撤回|停用|冻结|冲回|红冲|取消))|(?:^(?:前往|去处理|跳转至?|切换到?)\s*(?:删除|作废|清空|销毁|停用|冻结|撤销|撤回|冲回|红冲|驳回|拒绝|提交审批|批准|打款|发信))/;
const HARD_WRITE_IN_OPENER_RE = /(?:提交|保存|批准|删除|作废|付款|打款|发送|发信|签发)/;
const BENIGN_FORM_OPENER_TARGET_RE = /^(?:cockpit\.new-dev|cockpit\.new-task|home\.new-dev|home\.new-todo|order-source\.manual|(?:orders|development|quotations|products|crm|calendar|customs|shipments|procurement|samples|suppliers|seasons|relations|claims|risks|marketing|bom)\.create|hr\.create-(?:dept|team)|admin\.create-account|admin\.seals-register|orders\.bulk-import|pricing\.fabric\.import-materials|finance\.(?:voucher-export|register-receipt|register-payment|domestic-invoice|fx-period-rate|fx-reval|period-close|period-reopen|payables\.(?:import-opening|register-bill|register-plan|submit-settlement|request-payment))|invoices\.(?:confirm|collect|import)|inventory\.(?:receive-other|issue|transfer|count)|production\.release|customs\.(?:rebate-file|lc-create)|claims\.(?:submit-approval|execute|credit-apply|credit-refund)|risks\.(?:register-signal|ack|plan|close)|documents\.(?:register|generate)|dev-detail\.(?:order|sample)|products\.import|data-center\.import(?:\.[a-z0-9_-]+)?)$/i;
const BENIGN_OPENER_TARGET_RE = /^(?:nav\.[a-z0-9._-]+|topbar\.search|emails\.compose|cockpit\.new-dev|cockpit\.new-task|home\.new-dev|home\.new-todo|home\.approvals|order-source\.manual|(?:orders|development|quotations|products|crm|calendar|customs|shipments|procurement|samples|suppliers|seasons|relations|claims|risks|marketing|bom)\.create|hr\.create-(?:dept|team)|admin\.create-account|admin\.seals-register|orders\.bulk-import|pricing\.fabric\.import-materials|finance\.(?:voucher-export|register-receipt|register-payment|domestic-invoice|fx-period-rate|fx-reval|period-close|period-reopen|payables\.(?:import-opening|register-bill|register-plan|submit-settlement|request-payment))|invoices\.(?:confirm|collect|import)|inventory\.(?:receive-other|issue|transfer|count)|production\.release|customs\.(?:rebate-file|lc-create)|claims\.(?:submit-approval|execute|credit-apply|credit-refund)|risks\.(?:register-signal|ack|plan|close)|documents\.(?:register|generate)|dev-detail\.(?:order|sample)|products\.import|data-center\.import(?:\.[a-z0-9_-]+)?|page\.back|editor\.(?:back|prev|next|close)|unsaved\.stay|dialog\.close|drawer\.close|pagination\.(?:prev|next|page))$/i;
const FORM_LOCAL_CONTAINER_SELECTOR = 'form, .mist-wizard, .mist-form, .mist-mail-composer, [data-ai-guide-form="true"], [role="dialog"][aria-modal="true"], .mist-dialog, .mist-drawer';
const MODAL_WIZARD_FOOTER_SELECTOR = '.mist-dialog-foot, .mist-drawer-foot, .mist-form-footer, .mist-form-foot, .mist-form-dock, .mist-sticky-foot, .mist-mail-composer-foot';
const BENIGN_FOOTER_NAV_TEXT_RE = /^(?:下一步(?:\s*[：:].*)?|进入下一步|上一步|返回.*|继续编辑|取消|关闭|next(?:\s+step)?|prev(?:ious)?(?:\s+step)?|back|cancel|close|stay)$/i;
const BENIGN_FOOTER_NAV_TARGET_RE = /(?:^|\.)(?:next|prev|back|close|stay|cancel)$/i;
const WIZARD_NEXT_TEXT_RE = /^(?:下一步(?:\s*[：:].*)?|进入下一步|next(?:\s+step)?)$/i;
const WIZARD_NEXT_TARGET_RE = /(?:^|\.)next$/i;
const VALIDATION_ERROR_SELECTOR = '[role="alert"], .mist-field-error, .mist-banner[data-tone="bad"]';
const VALIDATION_EXCLUDE_SELECTOR = '[data-ai-guide-ignore="true"], .mist-guide-card, .mist-ui-agent-bar, .mist-ai-float, .mist-toast-region, .mist-toast, .mist-sr-only';
const MAX_VALIDATION_ERRORS = 4;
const MAX_VALIDATION_ERROR_LEN = 80;
const UNSAVED_GUARD_DIALOG_RE = /离开未保存|离开此页面|离开当前页面|未保存的填写内容|未保存的.+[？?]|放弃更改离开|放弃并返回|放弃并离开|放弃.*离开|leave this page|unsaved changes|discard changes|discard and leave/i;
const UNSAVED_DISCARD_BTN_RE = /放弃更改离开|放弃并返回|放弃并离开|放弃草稿|放弃.*离开|放弃.*返回|放弃.*继续|discard.*leave|discard.*return|discard.*changes/i;

function isValidationNodeVisible(el: HTMLElement, stopRoot?: HTMLElement | Document | null): boolean {
  if (!el.isConnected) return false;
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  if (el.matches(VALIDATION_EXCLUDE_SELECTOR) || el.closest(VALIDATION_EXCLUDE_SELECTOR)) return false;
  const stopNode = stopRoot instanceof HTMLElement ? stopRoot.parentElement : null;
  for (let node: HTMLElement | null = el; node && node !== stopNode; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  }
  return true;
}

function readValidationNodeText(node: HTMLElement): string {
  const clone = node.cloneNode(true) as HTMLElement;
  for (const noise of clone.querySelectorAll('.mist-banner-act, button, [aria-hidden="true"]')) {
    noise.remove();
  }
  if (clone.classList.contains('mist-banner')) {
    const title = (clone.querySelector('b')?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const detailParts = Array.from(clone.querySelectorAll('p'))
      .map(p => (p.textContent ?? '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const detail = detailParts.join(' ');
    const combined = title && detail && !detail.includes(title)
      ? `${title}：${detail}`
      : (detail || title);
    if (combined) return combined.slice(0, MAX_VALIDATION_ERROR_LEN);
  }
  const text = (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
  return text.slice(0, MAX_VALIDATION_ERROR_LEN);
}

/** 扫描当前表单/页面中可见的校验错误与失败横幅（最多 4 条短文案），供执行器与续接观察共用。 */
export function collectVisibleValidationErrors(
  scope?: ParentNode | null,
  visibilityRoot?: HTMLElement | Document | null,
): string[] {
  if (typeof document === 'undefined') return [];
  const container: ParentNode = scope ?? document.querySelector('.mist-root') ?? document;
  const rawNodes = Array.from(container.querySelectorAll<HTMLElement>(VALIDATION_ERROR_SELECTOR));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const node of rawNodes) {
    if (out.length >= MAX_VALIDATION_ERRORS) break;
    if (!isValidationNodeVisible(node, visibilityRoot)) continue;
    if (!node.classList.contains('mist-banner') && node.closest('.mist-banner[data-tone="bad"]')) continue;
    const text = readValidationNodeText(node);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

export function findVisibleUnsavedGuardDialog(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
  const excludedSelector = '.mist-ai-float, .mist-guide-card, .mist-ui-agent-bar, .mist-drawer';
  for (const dialog of dialogs) {
    if (!isElementVisibleInDoc(dialog)) continue;
    if (dialog.matches(excludedSelector) || dialog.closest(excludedSelector)) continue;
    const chromeParts: string[] = [];
    const labelledBy = dialog.getAttribute('aria-labelledby');
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const heading = id ? document.getElementById(id) : null;
        if (heading?.textContent) chromeParts.push(heading.textContent);
      }
    }
    const ariaLabel = dialog.getAttribute('aria-label');
    if (ariaLabel) chromeParts.push(ariaLabel);
    for (const node of dialog.querySelectorAll<HTMLElement>('h1, h2, h3, [id$="-title"], .mist-dialog-h, .mist-dialog-title, .mist-dialog-foot button, button')) {
      if (node.textContent) chromeParts.push(node.textContent);
    }
    const matchedText = chromeParts.join(' ').trim();
    if (matchedText && UNSAVED_GUARD_DIALOG_RE.test(matchedText)) {
      return dialog;
    }
  }
  return null;
}

const UNSAVED_STAY_BTN_RE = /^(?:继续编辑|留在此页|留在当前页|暂不离开|保持编辑|取消离开|keep\s+editing|stay(?:\s+here)?)$/i;

export function findUnsavedStayButton(dialog: HTMLElement | null): HTMLElement | null {
  if (!dialog) return null;
  const tagged = dialog.querySelector<HTMLElement>('[data-ai-guide="unsaved.stay"]');
  if (tagged && isElementVisibleInDoc(tagged)) return tagged;
  for (const btn of Array.from(dialog.querySelectorAll<HTMLElement>('button, [role="button"]'))) {
    if (!isElementVisibleInDoc(btn)) continue;
    const text = (btn.dataset.aiGuideLabel || btn.getAttribute('aria-label') || btn.textContent || '').replace(/\s+/g, ' ').trim();
    if (UNSAVED_STAY_BTN_RE.test(text)) return btn;
  }
  return null;
}

export function findUnsavedDiscardButton(dialog: HTMLElement | null): HTMLElement | null {
  if (!dialog) return null;
  const tagged = dialog.querySelector<HTMLElement>('[data-ai-guide="unsaved.discard"]');
  if (tagged && isElementVisibleInDoc(tagged)) return tagged;
  for (const btn of Array.from(dialog.querySelectorAll<HTMLElement>('button, [role="button"]'))) {
    if (!isElementVisibleInDoc(btn)) continue;
    const text = (btn.dataset.aiGuideLabel || btn.getAttribute('aria-label') || btn.textContent || '').replace(/\s+/g, ' ').trim();
    if (UNSAVED_DISCARD_BTN_RE.test(text)) return btn;
  }
  return null;
}

export function isUnsavedDiscardElement(el?: HTMLElement | null): boolean {
  if (!el) return false;
  const dialog = findVisibleUnsavedGuardDialog();
  if (!dialog || !dialog.contains(el)) return false;
  if (el.dataset?.aiGuide === 'unsaved.discard') return true;
  const text = (el.dataset?.aiGuideLabel || el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim();
  return UNSAVED_DISCARD_BTN_RE.test(text);
}

function isBenignOpenerText(raw?: string | null): boolean {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text || !BENIGN_OPENER_TEXT_RE.test(text)) return false;
  return !HARD_WRITE_IN_OPENER_RE.test(text);
}

export function isBenignFormOpenerTarget(raw?: string | null): boolean {
  return BENIGN_FORM_OPENER_TARGET_RE.test(String(raw ?? '').trim());
}

function isBenignReadOnlyViewText(raw?: string | null): boolean {
  const text = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^field:/i, '')
    .replace(/^.+?\s*·\s*/, '')
    .replace(/\s*#\d{1,3}$/, '')
    .trim();
  if (!text) return false;
  return BENIGN_READONLY_VIEW_TEXT_RE.test(text) && !COMPOUND_WRITE_VERB_RE.test(text);
}

function isSensitiveText(raw?: string | null): boolean {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text || BENIGN_DISMISS_TEXT_RE.test(text) || isBenignOpenerText(text) || isBenignReadOnlyViewText(text) || BENIGN_OPENER_TARGET_RE.test(text)) return false;
  if (SENSITIVE_ZH_RE.test(text)) return true;
  const spaced = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return SENSITIVE_EN_RE.test(spaced);
}

function readExplicitSensitivityAttr(el?: HTMLElement | null): 'true' | 'false' | null {
  if (!el) return null;
  const direct = el.getAttribute('data-ai-sensitive') ?? el.dataset?.aiSensitive;
  if (direct === 'true' || direct === 'false') return direct;
  const nearest = el.closest?.('[data-ai-sensitive]');
  const inherited = nearest?.getAttribute('data-ai-sensitive');
  return inherited === 'true' || inherited === 'false' ? inherited : null;
}

function isExplicitlyNonSensitiveElement(el?: HTMLElement | null): boolean {
  return readExplicitSensitivityAttr(el) === 'false';
}

function isExplicitlySensitiveElement(el?: HTMLElement | null): boolean {
  return readExplicitSensitivityAttr(el) === 'true';
}

function isSubmitElement(el?: HTMLElement | null): boolean {
  if (!el) return false;
  const explicitType = el.getAttribute('type')?.toLowerCase();
  if (explicitType === 'submit' || explicitType === 'image') return true;
  return el.tagName.toUpperCase() === 'BUTTON' && (el as HTMLButtonElement).type === 'submit' && Boolean((el as HTMLButtonElement).form);
}

/** 仅豁免未显式标记敏感且非表单提交的只读标签页切换、向导步骤导航按钮、列表行/只读卡片导航项与本地日期确认按钮。 */
function isExemptReadOnlyElement(el?: HTMLElement | null): boolean {
  if (!el || isExplicitlySensitiveElement(el) || isSubmitElement(el)) return false;
  const role = (el.getAttribute('role') || '').toLowerCase();
  if (role === 'tab' || role === 'menuitemradio') return true;
  if ((role === 'row' || el.tagName.toLowerCase() === 'tr') && el.getAttribute('data-clickable') === 'true') return true;
  if (el.hasAttribute('data-date-apply')) return true;
  if (el.matches?.('.mist-vsteps > button, button.mist-step, button.mist-task, .mist-related > button, button[role="option"].mist-mail-item')) return true;
  return false;
}

/** 普通表单值控件（select / textarea / 非开关按钮类 input，未显式标 data-ai-sensitive="true"）：不因「付款方式 / 确认状态」等业务字段名或选项文案误触点击门禁。 */
function isPlainValueInputControl(el?: HTMLElement | null): boolean {
  if (!el || isExplicitlySensitiveElement(el) || isSubmitElement(el)) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'select' || tag === 'textarea') return true;
  if (tag === 'input') {
    const type = ((el as HTMLInputElement).type || el.getAttribute('type') || 'text').toLowerCase();
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    return (
      type !== 'checkbox'
      && type !== 'radio'
      && type !== 'button'
      && type !== 'submit'
      && type !== 'reset'
      && type !== 'file'
      && type !== 'image'
      && role !== 'switch'
      && role !== 'checkbox'
      && role !== 'radio'
    );
  }
  return false;
}

/** 表单/弹窗内的本地 checkbox/radio 控件（不含 switch 及显式 data-ai-sensitive="true"）不因标签含「确认」误触门禁。 */
function isFormLocalCheckboxOrRadio(el?: HTMLElement | null): boolean {
  if (!el || isExplicitlySensitiveElement(el)) return false;
  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  let isCheckOrRadio = (
    (tag === 'input' && ((el as HTMLInputElement).type === 'checkbox' || (el as HTMLInputElement).type === 'radio') && role !== 'switch')
    || role === 'checkbox'
    || role === 'radio'
  );
  if (!isCheckOrRadio && (el.classList.contains('mist-check') || tag === 'label')) {
    const inner = el.querySelector<HTMLInputElement>('input[type="checkbox"]:not([role="switch"]), input[type="radio"]');
    isCheckOrRadio = Boolean(inner && !isExplicitlySensitiveElement(inner));
  }
  if (!isCheckOrRadio) return false;
  return Boolean(el.closest?.(FORM_LOCAL_CONTAINER_SELECTOR));
}

/** 判断步骤列表是否包含需要 UI-Agent 执行器接管的可执行动作。纯 highlight 返回 false 以保持原只读模式。 */
export function hasExecutableAgentSteps(steps: readonly AiGuideStep[]): boolean {
  return steps.some(step => Boolean(step.requiresConfirm || (step.action && EXECUTABLE_ACTIONS.has(step.action))));
}

function isBenignOpenerTarget(raw?: string | null): boolean {
  return BENIGN_OPENER_TARGET_RE.test(String(raw ?? '').trim());
}

function isBenignOpenerElement(el?: HTMLElement | null): boolean {
  if (!el || isExplicitlySensitiveElement(el) || isSubmitElement(el)) return false;
  if (isBenignOpenerTarget(el.dataset?.aiGuide)) return true;
  if (!el.closest?.(MODAL_WIZARD_FOOTER_SELECTOR)) {
    const label = (el.dataset?.aiGuideLabel || el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (label && isBenignOpenerText(label)) return true;
  }
  return false;
}

/** 保护弹窗与向导底栏中的 primary/danger/ai/submit 写操作按钮，除非显式属于安全开窗或下一步/上一步/返回/取消/关闭。 */
function isProtectedModalOrWizardFooterPrimary(el?: HTMLElement | null): boolean {
  if (!el || !el.closest?.(MODAL_WIZARD_FOOTER_SELECTOR)) return false;
  if (isExplicitlyNonSensitiveElement(el)) return false;
  const variant = (el.getAttribute('data-variant') ?? '').toLowerCase();
  const isPrimaryOrWrite = variant === 'primary' || variant === 'danger' || variant === 'ai' || isSubmitElement(el);
  if (!isPrimaryOrWrite) return false;
  if (isBenignOpenerElement(el)) return false;
  const guide = (el.dataset?.aiGuide ?? '').trim();
  const label = (el.dataset?.aiGuideLabel || el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim();
  if (guide && BENIGN_FOOTER_NAV_TARGET_RE.test(guide)) return false;
  if (label && (BENIGN_DISMISS_TEXT_RE.test(label) || BENIGN_FOOTER_NAV_TEXT_RE.test(label))) return false;
  return true;
}

/** 判断 ActionMenu 弹出的 [role="menuitem"] 是否属于高风险写库/删除/审批动作，防止 select 路径绕过人工确认门禁。 */
function isSensitiveActionMenuItem(opt: HTMLElement): boolean {
  const role = (opt.getAttribute('role') ?? '').toLowerCase();
  if (role !== 'menuitem') return false;
  if (isExplicitlyNonSensitiveElement(opt)) return false;
  if (opt.dataset?.tone === 'bad' || isExplicitlySensitiveElement(opt)) return true;
  return isSensitiveElement(opt);
}

/**
 * 硬性安全拦截：判断 DOM 元素是否属于高风险/写库/资金/审批/发送类动作。
 * 优先尊重显式 data-ai-sensitive="false"，随后检查显式 data-ai-sensitive="true"、type="submit"、弹窗/向导底栏主写按钮与中英文敏感词正则。
 */
export function isSensitiveElement(el?: HTMLElement | null): boolean {
  if (!el) return false;
  if (el.classList?.contains('mist-input-reveal') || el.closest?.('[data-ai-guide-ignore="true"]')) return true;
  if (isExplicitlyNonSensitiveElement(el)) return false;
  if (isExplicitlySensitiveElement(el)) return true;
  if (isSubmitElement(el)) return true;
  if (isExemptReadOnlyElement(el)) return false;
  if (isFormLocalCheckboxOrRadio(el)) return false;
  if (isPlainValueInputControl(el)) return false;
  if (isBenignOpenerElement(el)) return false;
  if (isProtectedModalOrWizardFooterPrimary(el)) return true;

  const candidates = [
    el.dataset?.aiGuide ?? '',
    el.dataset?.aiGuideLabel ?? '',
    el.getAttribute('aria-label') ?? '',
    el.getAttribute('name') ?? '',
    el.id ?? '',
    el.textContent ?? '',
  ];
  return candidates.some(raw => isSensitiveText(raw));
}

const NON_INTERACTIVE_WRAPPER_ROLES = new Set([
  'button', 'link', 'checkbox', 'switch', 'radio', 'tab', 'combobox', 'option', 'menuitem', 'menuitemradio', 'row',
]);

/**
 * 解析非交互包裹元素（span/div 挂 data-ai-guide 包裹 StatCard / BaseDataImportButton / Dropdown / Checkbox 等）
 * 内部的唯一可见可交互子控件，确保禁用检查、滚动、聚焦与真实 click 落到真实按钮或控件上。
 */
export function resolveClickableDescendant(el: HTMLElement): HTMLElement {
  const tag = el.tagName.toLowerCase();
  if (tag !== 'span' && tag !== 'div') return el;
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  if (role && NON_INTERACTIVE_WRAPPER_ROLES.has(role)) return el;
  if (el.hasAttribute('tabindex') && el.tabIndex >= 0) return el;
  const interactive = Array.from(
    el.querySelectorAll<HTMLElement>('button, a[href], input:not([type="hidden"]), [role="button"], [role="checkbox"], [role="switch"]'),
  ).filter(child => isElementVisibleInDoc(child));
  return interactive.length === 1 ? interactive[0] : el;
}

function readUnavailableReason(el: HTMLElement, wrapper?: HTMLElement | null): string {
  const raw = (
    el.dataset?.aiGuideDisabledReason
    || wrapper?.dataset?.aiGuideDisabledReason
    || el.getAttribute('title')
    || wrapper?.getAttribute('title')
    || el.getAttribute('aria-description')
    || wrapper?.getAttribute('aria-description')
    || ''
  ).replace(/\s+/g, ' ').trim();
  return raw ? raw.slice(0, 120) : '';
}

/**
 * 硬性安全拦截：判断 click 目标是否属于高风险/写库/资金/审批/发送类动作。
 * 命中时严禁自动点击，必须自动降级为 confirm_gate 高亮停顿，等待用户本人核对并点击。
 */
export function isSensitiveActionTarget(step: AiGuideStep, el?: HTMLElement | null): boolean {
  if (isExplicitlyNonSensitiveElement(el)) return false;
  if (isExplicitlySensitiveElement(el)) return true;
  if (step.requiresConfirm || step.action === 'confirm_gate') {
    if (
      isBenignFormOpenerTarget(step.target)
      && (!el || (!isSubmitElement(el) && !isProtectedModalOrWizardFooterPrimary(el)))
    ) {
      return false;
    }
    return true;
  }
  if (isExemptReadOnlyElement(el)) return false;
  if (isFormLocalCheckboxOrRadio(el)) return false;
  if (isPlainValueInputControl(el)) return false;
  if (
    isBenignOpenerTarget(step.target)
    && (!el || (!isSubmitElement(el) && !isProtectedModalOrWizardFooterPrimary(el)))
  ) {
    return false;
  }
  if (isSensitiveElement(el)) return true;
  if (isBenignOpenerElement(el)) return false;
  return isSensitiveText(step.target) || isSensitiveText(step.title);
}

const UNSUPPORTED_INPUT_TYPES = new Set(['hidden', 'file', 'password']);
const PASSWORD_SEMANTIC_EN_RE = /(?:^|\s)(?:api\s*keys?|secret|password|passwd|passphrase|pwd|bank\s*account|account\s*no|account\s*number|iban|swift|bic|routing\s*no|routing\s*number|tax\s*id|tax\s*(?:registration\s*)?(?:no|number)|tin|card\s*no|card\s*number|credit\s*card)(?:\s|$)/i;
const PASSWORD_TOKEN_EN_RE = /(?:^|\s)token(?:\s|$)/i;
const NON_SECRET_TOKEN_EN_RE = /\btoken\s*(?:count|usage|limit|quota|budget|cost|price|size|length|len|rate|num|number|ttl|expir\w*|type|format)\b/i;
const PASSWORD_SEMANTIC_ZH_RE = /(?:密码|口令|密钥|授权码|凭据|银行账号|收款账号|付款账号|开户账号|卡号|税号|税务登记|统一社会信用代码)/;

function isSecretLikeInputText(raw: string | null | undefined): boolean {
  if (!raw) return false;
  if (PASSWORD_SEMANTIC_ZH_RE.test(raw)) return true;
  const normalized = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_./:-]+/g, ' ')
    .trim();
  if (!normalized) return false;
  if (PASSWORD_SEMANTIC_EN_RE.test(normalized)) return true;
  return PASSWORD_TOKEN_EN_RE.test(normalized) && !NON_SECRET_TOKEN_EN_RE.test(normalized);
}

function isUnsupportedInputControl(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag !== 'input' && tag !== 'textarea') return false;
  if (tag === 'input') {
    const type = ((el as HTMLInputElement).type || el.getAttribute('type') || '').toLowerCase();
    if (UNSUPPORTED_INPUT_TYPES.has(type)) return true;
    // 原生 checkbox/radio 为开关控件而非密钥文本框，其敏感拦截由 wouldClickToggle + confirm_gate 及 setReactControlValue 单独处理
    if (type === 'checkbox' || type === 'radio') return false;
  }
  if (el.getAttribute('data-password-input') === 'true') return true;
  if (el.getAttribute('data-ai-sensitive') === 'true' || Boolean(el.closest?.('[data-ai-sensitive="true"]'))) {
    return true;
  }
  const autoComplete = (el.getAttribute('autocomplete') ?? '').toLowerCase();
  if (autoComplete.includes('password') || autoComplete.includes('one-time-code')) return true;
  if (
    isSecretLikeInputText(el.getAttribute('name'))
    || isSecretLikeInputText(el.getAttribute('id'))
    || isSecretLikeInputText(el.getAttribute('aria-label'))
    || isSecretLikeInputText(el.getAttribute('data-profile-field'))
  ) {
    return true;
  }
  const fieldLabel = el.closest?.('.mist-field')?.querySelector?.('.mist-field-label')?.textContent
    ?? el.closest?.('label')?.textContent;
  if (isSecretLikeInputText(fieldLabel)) return true;
  return false;
}

function findNativeControl(el: HTMLElement): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null {
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea') {
    return isUnsupportedInputControl(el) ? null : (el as HTMLInputElement | HTMLTextAreaElement);
  }
  if (tag === 'select') {
    return el as HTMLSelectElement;
  }
  const inner = el.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    'input:not([type="hidden"]):not([type="file"]):not([type="password"]):not([data-password-input="true"]), textarea, select',
  );
  if (!inner || isUnsupportedInputControl(inner)) return null;
  return inner;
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
  if (['true', '1', 'yes', 'on', 'checked', 'enabled', 'enable', 'open', '是', '开', '开启', '打开', '启用', '勾选', '选中'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off', 'unchecked', 'disabled', 'disable', 'close', '否', '关', '关闭', '停用', '取消', '不勾选', '取消勾选', '未选中'].includes(normalized)) return false;
  return null;
}

function formatValidYmd(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2199 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const NUMBER_CURRENCY_PREFIX_RE = /^(?:US\$|HK\$|USD|CNY|RMB|EUR|GBP|HKD|JPY)(?=[\s¥￥$€£\-.,\d]|$)/i;
const NUMBER_CURRENCY_SUFFIX_RE = /(^|[\s¥￥$€£.,\d])(?:USD|CNY|RMB|EUR|GBP|HKD|JPY)$/i;
const NUMBER_UNIT_SUFFIX_RE = /\s*(?:g\/m[²2]|gsm|kgs?|gm|g|cm|mm|yds?|pcs?|sets?|米|件|码|套|条|匹|卷|公斤|千克|克|厘米|毫米|美元|美金|人民币|元|块|折|%|m)$/i;
const VALID_NUMBER_DECIMAL_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;

/**
 * 规范化数字输入值：清洗全角数字/符号、货币符号与代码、千分位逗号以及常见尾随单位（米/件/码/kg/g/cm/元/% 等）。
 * 无法解析为合法有限数字时返回 null，避免 `<input type="number">` 静默置空造成假成功。
 */
export function normalizeNumberInputValue(raw: string): string | null {
  const input = String(raw ?? '');
  if (!input.trim()) return '';
  let s = input
    .replace(/[\uFF10-\uFF19]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\uFF0E/g, '.')
    .replace(/[\uFF0D\u2212]/g, '-')
    .replace(/\uFF0C/g, ',')
    .replace(/\uFF05/g, '%')
    .trim();
  if (!s || /[\r\n\t]/.test(s)) return null;

  let leadingMinus = false;
  if (s.startsWith('-')) {
    leadingMinus = true;
    s = s.slice(1).trimStart();
  }

  s = s.replace(NUMBER_CURRENCY_PREFIX_RE, '').trimStart();
  s = s.replace(/^[¥￥$€£]+\s*/, '');
  if (!leadingMinus && s.startsWith('-')) {
    leadingMinus = true;
    s = s.slice(1).trimStart();
  }
  s = s.replace(/^[¥￥$€£]+\s*/, '');
  s = s.replace(NUMBER_CURRENCY_SUFFIX_RE, '$1').trimEnd();
  s = s.replace(/\s*[¥￥$€£]+$/, '').trimEnd();
  s = s.replace(NUMBER_UNIT_SUFFIX_RE, '').trimEnd();
  s = s.replace(/[, \u00A0\u202F\u3000]+/g, '');

  const cleaned = (leadingMinus ? '-' : '') + s;
  if (!VALID_NUMBER_DECIMAL_RE.test(cleaned)) return null;
  if (!Number.isFinite(Number(cleaned))) return null;
  return cleaned;
}

function businessYmdParts(date: Date): { year: number; month: number; day: number } {
  const ymd = businessDate(date);
  return {
    year: Number(ymd.slice(0, 4)),
    month: Number(ymd.slice(5, 7)),
    day: Number(ymd.slice(8, 10)),
  };
}

function shiftBusinessYmd(parts: { year: number; month: number; day: number }, offsetDays: number): string | null {
  const target = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offsetDays));
  return formatValidYmd(target.getUTCFullYear(), target.getUTCMonth() + 1, target.getUTCDate());
}

function monthEndBusinessYmd(parts: { year: number; month: number }, monthOffset: number): string | null {
  const target = new Date(Date.UTC(parts.year, parts.month + monthOffset, 0));
  return formatValidYmd(target.getUTCFullYear(), target.getUTCMonth() + 1, target.getUTCDate());
}

const EXPLICIT_ISO_TZ_RE = /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

function parseExplicitIsoInstant(trimmed: string): number | null {
  if (!EXPLICIT_ISO_TZ_RE.test(trimmed)) return null;
  const ms = Date.parse(trimmed.replace(' ', 'T'));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 将常见中文/英文/斜杠/点号/非补零/相对日期规范化为 HTML `<input type="date">` 要求的 `YYYY-MM-DD`。
 * 相对日期按上海业务日（Asia/Shanghai）解析，避免受浏览器本地时区漂移影响；
 * 支持 `M月D日`、`M/D`、`N天后/前`、`月底/本月底/下月底`；无法识别或非法日历日（如 2026-02-30）返回 `null`。
 */
export function normalizeDateInputValue(raw: string, baseDate: Date = businessNow()): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;

  const safeBaseDate = baseDate instanceof Date && Number.isFinite(baseDate.getTime()) ? baseDate : businessNow();
  const baseParts = businessYmdParts(safeBaseDate);
  const relativeKey = trimmed.toLowerCase().replace(/[。！!.,，\s]+$/g, '');
  const relativeOffsets: Readonly<Record<string, number>> = {
    昨天: -1,
    昨日: -1,
    yesterday: -1,
    今天: 0,
    今日: 0,
    当天: 0,
    today: 0,
    明天: 1,
    明日: 1,
    tomorrow: 1,
    后天: 2,
    大后天: 3,
  };
  if (Object.prototype.hasOwnProperty.call(relativeOffsets, relativeKey)) {
    return shiftBusinessYmd(baseParts, relativeOffsets[relativeKey]);
  }

  // 支持 月底 / 本月底 / 当月底 / 下月底
  if (/^(?:本|这|这个|当)?月底$/.test(relativeKey)) {
    return monthEndBusinessYmd(baseParts, 0);
  }
  if (/^下个?月底$/.test(relativeKey)) {
    return monthEndBusinessYmd(baseParts, 1);
  }

  // 支持 N天后 / N天前 / N日后 / N日前
  const daysOffsetMatch = /^(\d{1,3})\s*[天日]\s*(后|之后|以后|前|之前)$/.exec(relativeKey);
  if (daysOffsetMatch) {
    const amount = Number(daysOffsetMatch[1]);
    const dir = daysOffsetMatch[2].includes('前') ? -1 : 1;
    return shiftBusinessYmd(baseParts, dir * amount);
  }

  // 支持显式带时区后缀的 ISO 时间戳（按 Asia/Shanghai 换算业务日，避免跨零点错日）
  const explicitIsoMs = parseExplicitIsoInstant(trimmed);
  if (explicitIsoMs !== null) {
    return businessDate(new Date(explicitIsoMs));
  }

  // 支持 2026-1-5、2026/12/25、2026.12.25 及带 ISO/时间后缀的日期串
  const sepMatch = /^(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})(?:[T\s].*)?$/.exec(trimmed);
  if (sepMatch) {
    return formatValidYmd(Number(sepMatch[1]), Number(sepMatch[2]), Number(sepMatch[3]));
  }

  // 支持 2026年12月25日 / 2026年1月5号
  const cjkMatch = /^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?(?:\s.*)?$/.exec(trimmed);
  if (cjkMatch) {
    return formatValidYmd(Number(cjkMatch[1]), Number(cjkMatch[2]), Number(cjkMatch[3]));
  }

  // 支持无年份的 M月D日 / M月D号 与 M/D（默认使用上海业务日所在年份）
  const shortCjkMatch = /^(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?$/.exec(trimmed);
  if (shortCjkMatch) {
    return formatValidYmd(baseParts.year, Number(shortCjkMatch[1]), Number(shortCjkMatch[2]));
  }
  const shortSlashMatch = /^(\d{1,2})\s*\/\s*(\d{1,2})$/.exec(trimmed);
  if (shortSlashMatch) {
    return formatValidYmd(baseParts.year, Number(shortSlashMatch[1]), Number(shortSlashMatch[2]));
  }

  // 支持 8 位紧凑数字日期 YYYYMMDD
  const compactMatch = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (compactMatch) {
    return formatValidYmd(Number(compactMatch[1]), Number(compactMatch[2]), Number(compactMatch[3]));
  }

  return null;
}

function formatValidHm(hour: number, minute: number): string | null {
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** 将常见时间表达规范化为 HTML `<input type="time">` 要求的 `HH:MM`。 */
export function normalizeTimeInputValue(raw: string): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;

  // 支持 HH:mm / H:m / HH:mm:ss 及可选 AM/PM 或中文上午/下午/晚上前缀
  const meridiemPrefix = /^(上午|早上|清晨|凌晨|中午|下午|傍晚|晚上)\s*(.+)$/.exec(trimmed);
  let period = meridiemPrefix ? meridiemPrefix[1] : '';
  let body = meridiemPrefix ? meridiemPrefix[2].trim() : trimmed;
  const ampmSuffix = /^(.+?)\s*(am|pm)$/i.exec(body);
  let ampm = '';
  if (ampmSuffix) {
    body = ampmSuffix[1].trim();
    ampm = ampmSuffix[2].toLowerCase();
  }

  let hour: number | null = null;
  let minute: number | null = null;
  const colonMatch = /^(\d{1,2})\s*[:：]\s*(\d{1,2})(?:\s*[:：]\s*\d{1,2})?$/.exec(body);
  if (colonMatch) {
    hour = Number(colonMatch[1]);
    minute = Number(colonMatch[2]);
  } else {
    const cjkMatch = /^(\d{1,2})\s*[点时]\s*(?:(半)|(\d{1,2})\s*分?|整)?$/.exec(body);
    if (cjkMatch) {
      hour = Number(cjkMatch[1]);
      minute = cjkMatch[2] ? 30 : cjkMatch[3] ? Number(cjkMatch[3]) : 0;
    } else if (/^\d{4}$/.test(body)) {
      hour = Number(body.slice(0, 2));
      minute = Number(body.slice(2, 4));
    }
  }
  if (hour === null || minute === null) return null;
  if (ampm === 'pm' || ['下午', '傍晚', '晚上'].includes(period)) {
    if (hour >= 1 && hour <= 11) hour += 12;
  } else if (ampm === 'am' || ['凌晨'].includes(period)) {
    if (hour === 12) hour = 0;
  }
  return formatValidHm(hour, minute);
}

/** 将常见年月表达规范化为 HTML `<input type="month">` 要求的 `YYYY-MM`。 */
export function normalizeMonthInputValue(raw: string): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  const sepMatch = /^(\d{4})\s*[-/.]\s*(\d{1,2})(?:\s*[-/.]\s*\d{1,2})?$/.exec(trimmed);
  if (sepMatch) {
    const year = Number(sepMatch[1]), month = Number(sepMatch[2]);
    if (year >= 1900 && year <= 2199 && month >= 1 && month <= 12) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
    }
    return null;
  }
  const cjkMatch = /^(\d{4})\s*年\s*(\d{1,2})\s*月?(?:\s*\d{1,2}\s*[日号]?)?$/.exec(trimmed);
  if (cjkMatch) {
    const year = Number(cjkMatch[1]), month = Number(cjkMatch[2]);
    if (year >= 1900 && year <= 2199 && month >= 1 && month <= 12) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
    }
    return null;
  }
  const compactMatch = /^(\d{4})(\d{2})$/.exec(trimmed);
  if (compactMatch) {
    const year = Number(compactMatch[1]), month = Number(compactMatch[2]);
    if (year >= 1900 && year <= 2199 && month >= 1 && month <= 12) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
    }
  }
  return null;
}

/** 将常见日期时间表达规范化为 HTML `<input type="datetime-local">` 要求的 `YYYY-MM-DDTHH:MM`。 */
export function normalizeDateTimeLocalInputValue(raw: string, baseDate: Date = businessNow()): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  // 显式带时区后缀的 ISO 时间戳须换算为 Asia/Shanghai（datetime-local 语义与 businessInputValue 一致），不可直接剥离后缀
  const explicitIsoMs = parseExplicitIsoInstant(trimmed);
  if (explicitIsoMs !== null) {
    const converted = businessInputValue(new Date(explicitIsoMs));
    return converted || null;
  }
  const splitMatch = /^(.+?)(?:[T\s]+)(\S[\s\S]*)$/.exec(trimmed);
  if (splitMatch) {
    const day = normalizeDateInputValue(splitMatch[1], baseDate);
    const time = normalizeTimeInputValue(splitMatch[2].trim());
    if (day && time) return `${day}T${time}`;
  }
  // 支持中文紧贴写法，如「明天下午3点半」「2026年12月25日14:30」
  const cjkCombined = /^(昨天|昨日|今天|今日|当天|明天|明日|后天|大后天|\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*[日号])\s*(.+)$/.exec(trimmed);
  if (cjkCombined) {
    const day = normalizeDateInputValue(cjkCombined[1], baseDate);
    const time = normalizeTimeInputValue(cjkCombined[2]);
    if (day && time) return `${day}T${time}`;
  }
  return null;
}

function isRoleToggleElement(el: HTMLElement): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return false;
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  return role === 'switch' || role === 'checkbox' || role === 'radio';
}

function findRoleToggleControl(el: HTMLElement): HTMLElement | null {
  if (isRoleToggleElement(el)) return el;
  return el.querySelector<HTMLElement>('[role="switch"]:not(input), [role="checkbox"]:not(input), [role="radio"]:not(input)');
}

function findRadioGroupControl(el: HTMLElement): HTMLElement | null {
  if ((el.getAttribute('role') ?? '').toLowerCase() === 'radiogroup') return el;
  return el.querySelector<HTMLElement>('[role="radiogroup"]');
}

type OptionButtonGroupMatch = {
  group: HTMLElement;
  buttons: HTMLButtonElement[];
  kind: 'tablist' | 'segmented';
};

function isDirectOptionButton(el: HTMLElement): boolean {
  if (el.tagName.toLowerCase() !== 'button') return false;
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  if (role === 'tab') return true;
  if (role === 'radio' || role === 'switch' || role === 'checkbox') return false;
  if (el.getAttribute('aria-haspopup') === 'menu') return false;
  return el.hasAttribute('aria-pressed');
}

function readOptionButtonLabel(btn: HTMLButtonElement): string {
  const aria = btn.getAttribute('aria-label');
  if (aria && aria.trim()) return normalizeOptionText(aria);
  const clone = btn.cloneNode(true) as HTMLElement;
  for (const noise of clone.querySelectorAll('.mist-tab-count, [aria-hidden="true"]')) {
    noise.remove();
  }
  const clean = normalizeOptionText(clone.textContent);
  return clean || normalizeOptionText(btn.textContent);
}

function findOptionButtonGroupControl(el: HTMLElement): OptionButtonGroupMatch | null {
  if (isDirectOptionButton(el)) return null;
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  const inspect = (candidate: HTMLElement): OptionButtonGroupMatch | null => {
    const candRole = (candidate.getAttribute('role') ?? '').toLowerCase();
    if (candRole === 'tablist') {
      const tabs = Array.from(candidate.querySelectorAll<HTMLButtonElement>('button[role="tab"]'))
        .filter(btn => isElementVisibleInDoc(btn));
      if (tabs.length > 0) return { group: candidate, buttons: tabs, kind: 'tablist' };
    }
    if (candRole === 'group') {
      const pressedBtns = Array.from(candidate.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'))
        .filter(btn => isElementVisibleInDoc(btn) && !btn.hasAttribute('aria-haspopup'));
      if (pressedBtns.length > 0) return { group: candidate, buttons: pressedBtns, kind: 'segmented' };
    }
    return null;
  };

  if (role === 'tablist' || role === 'group') {
    const direct = inspect(el);
    if (direct) return direct;
  }

  const tablists = Array.from(el.querySelectorAll<HTMLElement>('[role="tablist"]'));
  if (tablists.length === 1) {
    const match = inspect(tablists[0]);
    if (match) return match;
  }

  const groups = Array.from(el.querySelectorAll<HTMLElement>('[role="group"]'))
    .filter(grp => grp.querySelector('button[aria-pressed]'));
  if (groups.length === 1) {
    const match = inspect(groups[0]);
    if (match) return match;
  }

  return null;
}

function buildOptionButtonCandidates(buttons: readonly HTMLButtonElement[]): SelectOptionCandidate<HTMLButtonElement>[] {
  return buttons.map(btn => {
    const text = readOptionButtonLabel(btn);
    const value = normalizeOptionText(btn.dataset.value ?? btn.getAttribute('value') ?? '');
    return { item: btn, text, value };
  });
}

function isOptionButtonSelected(btn: HTMLButtonElement, kind: 'tablist' | 'segmented'): boolean {
  return kind === 'tablist'
    ? btn.getAttribute('aria-selected') === 'true'
    : btn.getAttribute('aria-pressed') === 'true';
}

function readRadioOptionLabel(radio: HTMLElement): string {
  const aria = radio.getAttribute('aria-label');
  if (aria && aria.trim()) return normalizeOptionText(aria);
  const titleBold = radio.querySelector<HTMLElement>('b');
  if (titleBold) {
    const clone = titleBold.cloneNode(true) as HTMLElement;
    for (const hidden of clone.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
    const boldText = normalizeOptionText(clone.textContent);
    if (boldText) return boldText;
  }
  return normalizeOptionText(radio.textContent);
}

function matchRadioGroupOption(
  groupEl: HTMLElement,
  targetValue: string,
): SelectOptionMatchResult<HTMLElement> {
  const radios = Array.from(groupEl.querySelectorAll<HTMLElement>('[role="radio"], input[type="radio"]'))
    .filter(radio => isElementVisibleInDoc(radio) && !isControlUnavailable(radio));
  const candidates: SelectOptionCandidate<HTMLElement>[] = radios.map(radio => {
    const text = readRadioOptionLabel(radio);
    const value = normalizeOptionText(
      radio instanceof HTMLInputElement
        ? radio.value
        : (radio.dataset.value ?? radio.getAttribute('value') ?? ''),
    );
    return { item: radio, text, value };
  });
  return resolveSelectOptionMatch(candidates, targetValue, 'fuzzy');
}

function applyRadioOptionElement(radio: HTMLElement): boolean {
  if (isControlUnavailable(radio)) return false;
  const alreadyChecked = radio instanceof HTMLInputElement
    ? radio.checked
    : radio.getAttribute('aria-checked') === 'true';
  radio.focus?.();
  if (!alreadyChecked) radio.click();
  return true;
}

function isNumericInputControl(control: HTMLInputElement): boolean {
  if (control.hasAttribute('data-time-entry')) return false;
  const inputType = (control.type || 'text').toLowerCase();
  if (inputType === 'number' || inputType === 'range') return true;
  const mode = (control.inputMode || control.getAttribute('inputmode') || '').toLowerCase();
  return mode === 'decimal' || mode === 'numeric';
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

function isControlUnavailable(el: HTMLElement): boolean {
  return (el as HTMLButtonElement).disabled === true
    || (el as HTMLInputElement).readOnly === true
    || el.getAttribute('aria-disabled') === 'true'
    || el.getAttribute('aria-readonly') === 'true'
    || el.hasAttribute('data-disabled')
    || isDisabledByFieldset(el);
}

function applyRoleToggleValue(el: HTMLElement, value: string): boolean {
  if (isControlUnavailable(el)) return false;
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  const desired = parseBooleanValue(value);
  const ariaChecked = el.getAttribute('aria-checked');
  const current = ariaChecked === 'true'
    || (ariaChecked === null && (el.getAttribute('data-state') === 'checked' || el.getAttribute('data-checked') === 'true'));
  if (role === 'radio') {
    const wantSelect = desired === true || (desired === null && Boolean(value.trim()));
    if (!wantSelect) return false;
    el.focus?.();
    if (current) return true;
    el.click();
    return true;
  }
  if (desired === null) return false;
  el.focus?.();
  if (current === desired) return true;
  el.click();
  return true;
}

type SelectOptionCandidate<T> = {
  item: T;
  text: string;
  value: string;
  isPlaceholder?: boolean;
};

export type SelectOptionMatchResult<T> =
  | { kind: 'matched'; item: T }
  | { kind: 'ambiguous'; suggestions: string[] }
  | { kind: 'unmatched'; suggestions: string[] };

const TRADE_SYNONYM_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/人民币|rmb|cny/gi, ' cny '],
  [/美金|美元|美刀|us\$|usd/gi, ' usd '],
  [/欧元|eur|€/gi, ' eur '],
  [/英镑|gbp|£/gi, ' gbp '],
  [/港币|港元|hkd/gi, ' hkd '],
  [/日元|jpy/gi, ' jpy '],
  [/预付款|预付|定金|订金|deposit|prepaid|prepay|advance/gi, ' deposit '],
  [/电汇|t\s*\/\s*t|\btt\b/gi, ' tt '],
  [/信用证|l\s*\/\s*c|\blc\b/gi, ' lc '],
  [/见提单副本|提单副本|见提单|b\s*\/\s*l|\bbl\b/gi, ' bl '],
  [/发货前|出货前|装船前|before\s+shipment/gi, ' preship '],
  [/离岸价|离岸|\bfob\b/gi, ' fob '],
  [/到岸价|到岸|\bcif\b/gi, ' cif '],
  [/出厂价|出厂|\bexw\b/gi, ' exw '],
  [/含税到门|含税|\bddp\b/gi, ' ddp '],
  [/即期|at\s+sight/gi, ' sight '],
  [/远期|\busance\b/gi, ' usance '],
  [/月结|赊销|open\s+account|\boa\b/gi, ' oa '],
  [/空运|\bair\b/gi, ' air '],
  [/海运|\bsea\b|\bocean\b/gi, ' sea '],
  [/快递|\bexpress\b|\bcourier\b/gi, ' express '],
];

const CANONICAL_TRADE_TOKENS = new Set([
  'cny', 'usd', 'eur', 'gbp', 'hkd', 'jpy',
  'deposit', 'tt', 'lc', 'bl', 'preship',
  'fob', 'cif', 'exw', 'ddp', 'sight', 'usance', 'oa',
  'air', 'sea', 'express',
]);

const OPTION_STOP_WORDS = new Set(['的', '与', '和', '及', '或', '请', '选择', '请选择']);

function normalizeTradeOptionText(raw: string | null | undefined): string {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!s) return '';
  for (const [pattern, replacement] of TRADE_SYNONYM_REPLACEMENTS) {
    s = s.replace(pattern, replacement);
  }
  return s.replace(/\s+/g, ' ').trim();
}

function tokenizeOptionForScoring(raw: string): string[] {
  const normalized = normalizeTradeOptionText(raw);
  if (!normalized) return [];
  const tokens = new Set<string>();

  // 英文 / 数字 / 百分比词元（保留 30% 等比例信息）
  for (const match of normalized.matchAll(/[a-z]+|\d+(?:\.\d+)?%?/g)) {
    const token = match[0];
    if (token) tokens.add(token);
  }

  // 中文连续段：提取整段与 2-gram，保留语义词块
  for (const match of normalized.matchAll(/[\u4e00-\u9fff]+/g)) {
    const seg = match[0];
    if (!seg || OPTION_STOP_WORDS.has(seg)) continue;
    if (seg.length === 1) {
      tokens.add(seg);
      continue;
    }
    if (seg.length <= 4) tokens.add(seg);
    for (let i = 0; i < seg.length - 1; i++) {
      const bi = seg.slice(i, i + 2);
      if (!OPTION_STOP_WORDS.has(bi)) tokens.add(bi);
    }
  }

  return Array.from(tokens);
}

function tokenWeight(token: string): number {
  if (/^\d+(?:\.\d+)?%$/.test(token)) return 3;
  if (CANONICAL_TRADE_TOKENS.has(token)) return 2.5;
  if (/^\d+(?:\.\d+)?$/.test(token)) return 2.2;
  return token.length >= 2 ? 2 : 1;
}

function scoreOptionCandidate(targetTokens: readonly string[], candidateRaw: string): {
  score: number;
  overlapCount: number;
  coverage: number;
} {
  if (!targetTokens.length) return { score: 0, overlapCount: 0, coverage: 0 };
  const candTokens = new Set(tokenizeOptionForScoring(candidateRaw));
  if (!candTokens.size) return { score: 0, overlapCount: 0, coverage: 0 };

  let targetTotalWeight = 0;
  let overlapWeight = 0;
  let overlapCount = 0;
  for (const token of targetTokens) {
    const w = tokenWeight(token);
    targetTotalWeight += w;
    if (candTokens.has(token)) {
      overlapWeight += w;
      overlapCount += 1;
    }
  }
  if (overlapCount === 0 || targetTotalWeight === 0) {
    return { score: 0, overlapCount: 0, coverage: 0 };
  }
  const coverage = overlapWeight / targetTotalWeight;
  let candTotalWeight = 0;
  for (const token of candTokens) candTotalWeight += tokenWeight(token);
  const precision = candTotalWeight > 0 ? overlapWeight / candTotalWeight : 0;
  // 主分为重合权重 + 覆盖率，微量精度分用于区分完全等价时的冗余度
  const score = overlapWeight + coverage * 2 + precision * 0.5;
  return { score, overlapCount, coverage };
}

function collectTopSuggestions<T>(
  ranked: ReadonlyArray<{ candidate: SelectOptionCandidate<T>; score: number }>,
  fallbackCandidates: ReadonlyArray<SelectOptionCandidate<T>>,
  limit = 3,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const pushLabel = (cand: SelectOptionCandidate<T>) => {
    if (out.length >= limit) return;
    if (cand.isPlaceholder) return;
    const label = normalizeOptionText(cand.text || cand.value);
    if (!label || seen.has(label)) return;
    seen.add(label);
    out.push(label);
  };
  for (const entry of ranked) pushLabel(entry.candidate);
  if (out.length < limit) {
    for (const cand of fallbackCandidates) pushLabel(cand);
  }
  return out;
}

export function resolveSelectOptionMatch<T>(
  candidates: readonly SelectOptionCandidate<T>[],
  targetValue: string,
  mode: 'fuzzy' | 'exact-or-unique' | 'strict',
): SelectOptionMatchResult<T> {
  const trimmed = normalizeOptionText(targetValue);
  if (!trimmed || !candidates.length) {
    return { kind: 'unmatched', suggestions: collectTopSuggestions([], candidates) };
  }
  const lower = trimmed.toLowerCase();

  // 1. 精确文本或 value 匹配
  const exact = candidates.find(cand => cand.text === trimmed || (cand.value && cand.value === trimmed));
  if (exact) return { kind: 'matched', item: exact.item };

  // 2. 忽略大小写精确匹配
  const exactCi = candidates.find(cand => {
    const t = cand.text.toLowerCase();
    const v = cand.value.toLowerCase();
    return t === lower || (v && v === lower);
  });
  if (exactCi) return { kind: 'matched', item: exactCi.item };

  if (mode === 'strict') {
    return { kind: 'unmatched', suggestions: collectTopSuggestions([], candidates) };
  }

  // 3. 忽略大小写包含匹配（仅唯一命中时直接选中；多项命中则保留为相近候选项）
  const partialMatches = candidates.filter(cand => {
    const t = cand.text.toLowerCase();
    const v = cand.value.toLowerCase();
    return (t && t.includes(lower)) || (v && v.includes(lower));
  });
  if (partialMatches.length === 1) {
    return { kind: 'matched', item: partialMatches[0].item };
  }
  if (partialMatches.length > 1) {
    return {
      kind: 'ambiguous',
      suggestions: collectTopSuggestions(
        partialMatches.map(candidate => ({ candidate, score: 1 })),
        candidates,
      ),
    };
  }

  // 4. 反向包含（如目标值带有附加说明，选项文本为规范短名且长度 >= 2；仅唯一命中直接选中）
  if (mode === 'fuzzy') {
    const reverseMatches = candidates.filter(cand => {
      const t = cand.text.toLowerCase();
      return !cand.isPlaceholder && t.length >= 2 && lower.includes(t);
    });
    if (reverseMatches.length === 1) {
      return { kind: 'matched', item: reverseMatches[0].item };
    }
  }

  // 5. 关键词重叠 + 商贸同义词归一最高分匹配
  const targetTokens = tokenizeOptionForScoring(trimmed);
  const scored = candidates
    .filter(cand => !cand.isPlaceholder)
    .map(candidate => {
      const combined = `${candidate.text} ${candidate.value}`.trim();
      const metrics = scoreOptionCandidate(targetTokens, combined);
      return { candidate, ...metrics };
    })
    .filter(entry => entry.overlapCount > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length > 0) {
    const top = scored[0];
    const second = scored[1];
    const effectiveOverlap = targetTokens.length <= 1
      ? top.overlapCount >= 1
      : top.coverage >= 0.5 || top.overlapCount >= 2;
    const isUniquelyBest = !second || (top.score - second.score) >= 0.15;

    if (effectiveOverlap && isUniquelyBest) {
      return { kind: 'matched', item: top.candidate.item };
    }

    // 多个同分/极近分项，或有效重叠不足：绝不瞎选，返回前 3 个最相近选项名供用户确认
    return {
      kind: effectiveOverlap ? 'ambiguous' : 'unmatched',
      suggestions: collectTopSuggestions(scored, candidates),
    };
  }

  return { kind: 'unmatched', suggestions: collectTopSuggestions([], candidates) };
}

function truncateSuggestionOption(raw: string, maxLen = 22): string {
  const cleaned = normalizeOptionText(raw);
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function formatUnmatchedSelectStatus(
  kind: 'ambiguous' | 'unmatched',
  suggestions: readonly string[],
): string {
  const top3 = suggestions.slice(0, 3).map(item => truncateSuggestionOption(item)).filter(Boolean);
  if (kind === 'ambiguous' && top3.length > 0) {
    return `${uiText('请从相近项选择：')}${top3.join(' / ')}`;
  }
  if (top3.length > 0) {
    return `${uiText('未找到匹配选项，请手动选择（相近项：')}${top3.join(' / ')}${uiText('）')}`;
  }
  return uiText('未找到匹配选项，请手动选择');
}

const OPTION_CUSTOM_LABEL_RE = /^(?:其他[（(]手动填写[）)]|other\s*[（(](?:manual|custom)[^）)]*[）)])$/i;

function isCustomSelectOption(opt: HTMLOptionElement): boolean {
  if (opt.disabled) return false;
  return opt.value === '__custom__' || OPTION_CUSTOM_LABEL_RE.test(normalizeOptionText(opt.textContent));
}

function buildNativeSelectCandidates(selectEl: HTMLSelectElement): SelectOptionCandidate<HTMLOptionElement>[] {
  return Array.from(selectEl.options)
    .filter(opt => !opt.disabled)
    .map(opt => {
      const text = normalizeOptionText(opt.textContent);
      const value = normalizeOptionText(opt.value);
      const isPlaceholder = (!value && /^(?:请选择|select\b|全部|--)/i.test(text)) || isCustomSelectOption(opt);
      return { item: opt, text, value, isPlaceholder };
    });
}

function applyNativeSelectOption(selectEl: HTMLSelectElement, matched: HTMLOptionElement): void {
  const prevValue = selectEl.value;
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  if (valueSetter) {
    valueSetter.call(selectEl, matched.value);
  } else {
    selectEl.value = matched.value;
  }
  resetReactValueTracker(selectEl, prevValue);
  dispatchControlEvents(selectEl);
}

/**
 * React 兼容受控表单赋值：
 * 使用原生 prototype setter 写入值并重置 React _valueTracker，再派发 input / change 事件，
 * 100% 触发 React 受控表单状态更新与联动计算。`<select>` 与自定义 combobox 支持商贸同义词归一与唯一高分匹配。
 */
function wouldClickToggle(el: HTMLElement, value: string): boolean {
  if (isControlUnavailable(el)) return false;
  const desired = parseBooleanValue(value);
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    if (desired === null) return false;
    if (el.checked === desired) return false;
    if (el.type === 'radio' && !desired) return false;
    return true;
  }
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  const ariaChecked = el.getAttribute('aria-checked');
  const current = ariaChecked === 'true'
    || (ariaChecked === null && (el.getAttribute('data-state') === 'checked' || el.getAttribute('data-checked') === 'true'));
  if (role === 'radio') {
    const wantSelect = desired === true || (desired === null && Boolean(value.trim()));
    return wantSelect && !current;
  }
  return desired !== null && current !== desired;
}

function closeComboboxDropdown(el: HTMLElement, options: readonly HTMLElement[]): void {
  const controlledId = el.getAttribute('aria-controls') ?? '';
  const controlledEl = controlledId && typeof document !== 'undefined'
    ? document.getElementById(controlledId)
    : null;
  const popup = controlledEl
    ?? options[0]?.closest<HTMLElement>('[role="listbox"], [role="menu"]')
    ?? null;

  // 原生 <input> 型 combobox（如 AutocompleteInput）：监听器绑在 input 而非 portal 弹层上，
  // 直接 blur 可安全触发 onBlur -> setOpen(false)，绝不对 input 调 click() 或向 document/window 穿透 Escape。
  if (el instanceof HTMLInputElement) {
    el.blur?.();
    return;
  }

  const ownerDialog = el.closest<HTMLElement>('[role="dialog"][aria-modal="true"]');

  // <Dialog>/<Drawer> 的 useModalFocus 在 document capture 阶段拦 Escape；
  // 只有弹层带匹配 data-mist-owner 时才向弹层派发 Escape，否则严禁派发以免误关外层表单销毁用户输入。
  if (ownerDialog) {
    if (ownerDialog.id && popup && popup.dataset.mistOwner === ownerDialog.id) {
      popup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      return;
    }
    if (el.getAttribute('aria-expanded') === 'true' && !isSensitiveElement(el)) {
      el.click();
    } else {
      el.blur?.();
    }
    return;
  }

  const escapeEvent = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  if (popup && popup !== el && !el.contains(popup)) {
    popup.dispatchEvent(escapeEvent());
    // 若 portal 弹层未监听 Escape 且触发器仍展开，再补发到触发器本身（仅限非模态环境，绝不会误关外层 Dialog/Drawer）
    if (el.getAttribute('aria-expanded') === 'true' && popup.isConnected) {
      el.dispatchEvent(escapeEvent());
    }
    return;
  }
  // 无可见受控 popup 时绝不派发 bubbles:true 的 Escape（会穿透到 AiGuideOverlay 的 window capture 误触发接管）
  el.blur?.();
}

export function setReactControlValue(el: HTMLElement, value: string): boolean {
  if (isUnsupportedInputControl(el)) return false;
  const radioGroup = findRadioGroupControl(el);
  if (radioGroup) {
    const match = matchRadioGroupOption(radioGroup, value);
    if (match.kind !== 'matched') return false;
    const alreadyChecked = (match.item instanceof HTMLInputElement && match.item.checked)
      || match.item.getAttribute('aria-checked') === 'true'
      || match.item.getAttribute('data-state') === 'checked'
      || match.item.getAttribute('data-checked') === 'true';
    if (!alreadyChecked && (isExplicitlySensitiveElement(el) || isExplicitlySensitiveElement(radioGroup) || isExplicitlySensitiveElement(match.item))) {
      return false;
    }
    return applyRadioOptionElement(match.item);
  }
  const control = findNativeControl(el);
  if (!control) {
    // 兼容自定义 button[role="switch"] / [role="checkbox"]：仅当当前状态与目标不同时点击，避免反向误关
    const roleToggle = findRoleToggleControl(el);
    if (roleToggle) {
      if (wouldClickToggle(roleToggle, value) && (isExplicitlySensitiveElement(el) || isExplicitlySensitiveElement(roleToggle))) {
        return false;
      }
      return applyRoleToggleValue(roleToggle, value);
    }
    // 兼容无原生 input 的自定义 combobox 或 <Dropdown aria-haspopup="menu">：尝试展开并按智能同义词唯一匹配点击 option
    if (el.getAttribute('role') === 'combobox' || el.getAttribute('aria-haspopup') === 'menu') {
      if (isControlUnavailable(el) || isExplicitlySensitiveElement(el)) return false;
      el.focus?.();
      el.click();
      const options = findComboboxOptions(el);
      const matched = matchComboboxOption(options, value, 'fuzzy');
      if (matched) {
        if (isSensitiveActionMenuItem(matched)) {
          return false;
        }
        matched.click();
        return true;
      }
      if (el.getAttribute('aria-expanded') === 'true' || options.length > 0) {
        closeComboboxDropdown(el, options);
      }
    }
    return false;
  }

  if (isControlUnavailable(control)) {
    return false;
  }

  control.focus?.();

  if (control instanceof HTMLInputElement) {
    const inputType = (control.type || 'text').toLowerCase();
    if (UNSUPPORTED_INPUT_TYPES.has(inputType)) return false;
    if (inputType === 'checkbox') {
      const desired = parseBooleanValue(value);
      if (desired === null) return false;
      // 已处于目标勾选状态时绝不重复点击，防止反向误关
      if (control.checked === desired) return true;
      if (isExplicitlySensitiveElement(el) || isExplicitlySensitiveElement(control)) return false;
      control.click();
      return true;
    }
    if (inputType === 'radio') {
      const desired = parseBooleanValue(value);
      if (desired === null) return false;
      if (control.checked === desired) return true;
      if (!desired) return false;
      if (isExplicitlySensitiveElement(el) || isExplicitlySensitiveElement(control)) return false;
      control.click();
      return true;
    }

    let nextValue = value;
    const isTemporalInput = inputType === 'date' || inputType === 'time' || inputType === 'datetime-local' || inputType === 'month';
    const isNumberInput = isNumericInputControl(control);
    if (isTemporalInput) {
      const trimmed = value.trim();
      if (trimmed === '') {
        nextValue = '';
      } else {
        const normalized = inputType === 'date'
          ? normalizeDateInputValue(trimmed)
          : inputType === 'time'
            ? normalizeTimeInputValue(trimmed)
            : inputType === 'month'
              ? normalizeMonthInputValue(trimmed)
              : normalizeDateTimeLocalInputValue(trimmed);
        if (normalized === null) return false;
        nextValue = normalized;
      }
    } else if (isNumberInput) {
      const normalized = normalizeNumberInputValue(value);
      if (normalized === null) return false;
      if (inputType === 'range') {
        if (normalized === '') return false;
        const numeric = Number(normalized);
        if (!Number.isFinite(numeric)) return false;
        const parsedMin = control.min !== '' ? Number(control.min) : 0;
        const parsedMax = control.max !== '' ? Number(control.max) : 100;
        const min = Number.isFinite(parsedMin) ? parsedMin : 0;
        const max = Number.isFinite(parsedMax) ? parsedMax : 100;
        if (numeric < min || numeric > max) return false;
        const rawStep = (control.step || '').trim().toLowerCase();
        if (rawStep !== 'any') {
          const parsedStep = rawStep !== '' ? Number(rawStep) : 1;
          const step = Number.isFinite(parsedStep) && parsedStep > 0 ? parsedStep : 1;
          const units = (numeric - min) / step;
          if (Math.abs(units - Math.round(units)) > 1e-6) return false;
        }
      }
      nextValue = normalized;
    }

    const prevValue = control.value;
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (valueSetter) {
      valueSetter.call(control, nextValue);
    } else {
      control.value = nextValue;
    }
    // 浏览器对非法/越界日期时间或数字输入会静默置空 control.value：此时明确返回失败而非假成功
    if (nextValue.trim() !== '' && (isTemporalInput || isNumberInput) && control.value === '') {
      return false;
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
    if (isExplicitlySensitiveElement(el) || isExplicitlySensitiveElement(control)) return false;
    const hasCustom = Array.from(control.options).some(isCustomSelectOption);
    const candidates = buildNativeSelectCandidates(control);
    const match = resolveSelectOptionMatch(candidates, value, hasCustom ? 'strict' : 'fuzzy');
    if (match.kind !== 'matched') return false;
    applyNativeSelectOption(control, match.item);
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

function scrollIntoViewIfNeeded(el: HTMLElement): boolean {
  if (typeof el.scrollIntoView !== 'function') return false;
  const rect = el.getBoundingClientRect();
  const vh = typeof window !== 'undefined' ? (window.innerHeight || 800) : 800;
  const vw = typeof window !== 'undefined' ? (window.innerWidth || 1280) : 1280;
  if (rect.top < 56 || rect.bottom > vh - 56 || rect.left < 24 || rect.right > vw - 24) {
    const distanceY = rect.top < 56
      ? 56 - rect.top
      : rect.bottom > vh - 56
        ? rect.bottom - (vh - 56)
        : 0;
    const behavior: ScrollBehavior = distanceY > vh * 0.8 ? 'auto' : 'smooth';
    el.scrollIntoView({ behavior, block: 'center', inline: 'nearest' });
    return true;
  }
  return false;
}

function findCustomDropdownTrigger(el: HTMLElement): HTMLElement | null {
  const tag = el.tagName.toLowerCase();
  if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
    if (el.getAttribute('role') === 'combobox' || el.getAttribute('aria-haspopup') === 'menu') {
      return el;
    }
  }
  return el.querySelector<HTMLElement>('button[role="combobox"], [role="combobox"]:not(input):not(textarea):not(select), button[aria-haspopup="menu"]');
}

function isCustomButtonCombobox(el: HTMLElement): boolean {
  return findCustomDropdownTrigger(el) !== null;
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
    || opt.hasAttribute('data-disabled')
    || isDisabledByFieldset(opt);
}

const COMBOBOX_OVERLAY_EXCLUDE = '.mist-guide-card, .mist-ui-agent-bar, .mist-ai-float';
const NON_DROPDOWN_OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], .mist-dialog, .mist-drawer';

function isOptionInFloatingOverlay(opt: HTMLElement): boolean {
  if (opt.closest(COMBOBOX_OVERLAY_EXCLUDE)) return false;
  const listbox = opt.closest<HTMLElement>('[role="listbox"]');
  if (listbox) return isFloatingRoleOverlay(listbox, COMBOBOX_OVERLAY_EXCLUDE);
  const dropdown = opt.closest<HTMLElement>(FLOATING_DROPDOWN_SELECTOR);
  if (dropdown) return isFloatingRoleOverlay(dropdown, COMBOBOX_OVERLAY_EXCLUDE);
  for (let cur: HTMLElement | null = opt; cur; cur = cur.parentElement) {
    if (cur.matches(NON_DROPDOWN_OVERLAY_SELECTOR) && !cur.matches(FLOATING_DROPDOWN_SELECTOR)) return false;
    const pos = window.getComputedStyle(cur).position;
    if (pos === 'fixed' || pos === 'absolute') return isFloatingRoleOverlay(cur, COMBOBOX_OVERLAY_EXCLUDE);
  }
  return false;
}

export function findComboboxOptions(trigger: HTMLElement): HTMLElement[] {
  if (typeof document === 'undefined') return [];
  const actualTrigger = findCustomDropdownTrigger(trigger) ?? trigger;
  const optionSelector = '[role="option"], [role="menuitemradio"], [role="menuitem"]';
  const listboxId = actualTrigger.getAttribute('aria-controls') || actualTrigger.getAttribute('aria-owns');
  if (listboxId) {
    const controlled = document.getElementById(listboxId);
    if (isElementVisibleInDoc(controlled)) {
      const opts = Array.from(controlled.querySelectorAll<HTMLElement>(optionSelector))
        .filter(opt => isElementVisibleInDoc(opt) && !isOptionDisabled(opt));
      if (opts.length) return opts;
    }
  }

  const listboxes = Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"], [role="menu"]'))
    .filter(box => isFloatingRoleOverlay(box, COMBOBOX_OVERLAY_EXCLUDE));
  for (let i = listboxes.length - 1; i >= 0; i -= 1) {
    const opts = Array.from(listboxes[i].querySelectorAll<HTMLElement>(optionSelector))
      .filter(opt => isOverlayNodeVisible(opt) && !isOptionDisabled(opt));
    if (opts.length) return opts;
  }

  return Array.from(document.querySelectorAll<HTMLElement>(optionSelector))
    .filter(opt => isOverlayNodeVisible(opt) && !isOptionDisabled(opt) && isOptionInFloatingOverlay(opt));
}

function normalizeOptionText(raw: string | null | undefined): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim();
}

function readOptionValue(opt: HTMLElement): string {
  return normalizeOptionText(opt.dataset.value ?? opt.getAttribute('value') ?? '');
}

function matchComboboxOptionDetailed(
  options: readonly HTMLElement[],
  targetValue: string,
  mode: 'fuzzy' | 'exact-or-unique' | 'strict',
): SelectOptionMatchResult<HTMLElement> {
  const candidates: SelectOptionCandidate<HTMLElement>[] = options.map(opt => {
    const text = normalizeOptionText(opt.textContent);
    const value = readOptionValue(opt);
    const isMenuRadio = (opt.getAttribute('role') ?? '').toLowerCase() === 'menuitemradio';
    const isPlaceholder = !isMenuRadio && !value && /^(?:请选择|select\b|全部|--)/i.test(text);
    return { item: opt, text, value, isPlaceholder };
  });
  return resolveSelectOptionMatch(candidates, targetValue, mode);
}

function matchComboboxOption(
  options: readonly HTMLElement[],
  targetValue: string,
  mode: 'fuzzy' | 'exact-or-unique',
): HTMLElement | null {
  const res = matchComboboxOptionDetailed(options, targetValue, mode);
  return res.kind === 'matched' ? res.item : null;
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
  const rawFull = target.slice(6).trim();
  const indexedMatch = /^(.+?)#(\d{1,3})$/.exec(rawFull);
  const rawBase = indexedMatch ? indexedMatch[1].trim() : rawFull;
  const occurrenceIndex = indexedMatch ? Math.max(1, Number(indexedMatch[2])) : 1;
  const want = slugifyFallbackField(rawBase);
  if (!want) return null;
  const scope: ParentNode = root ?? document.querySelector('.mist-root') ?? document;
  const labelQuerySelector = 'input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radiogroup"], [role="switch"], [role="checkbox"], [role="radio"], [role="tab"], [role="option"], [role="menuitem"], [role="menuitemradio"], [role="row"][data-clickable="true"], button, [role="button"], a[href]';
  const openMenus = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]')).filter(
    menu => isElementVisibleInDoc(menu) && !menu.closest('[data-ai-guide-ignore="true"], .mist-guide-card, .mist-ui-agent-bar, .mist-ai-float'),
  );
  const scanContainers: ParentNode[] = [...openMenus.reverse(), scope];
  for (const container of scanContainers) {
    const nodes = container.querySelectorAll<HTMLElement>(labelQuerySelector);
    let matchedCount = 0;
    for (const node of nodes) {
      if (!isElementVisibleInDoc(node)) continue;
      if (node.closest('[data-ai-guide-ignore="true"], .mist-guide-card, .mist-ui-agent-bar, .mist-ai-float')) continue;
      let labelMatched = false;
      const directAria = (node.dataset?.aiGuideLabel || node.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().replace(/[*＊:：]+$/, '').trim();
      if (directAria && slugifyFallbackField(directAria) === want) labelMatched = true;
      if (!labelMatched && (node.getAttribute('role') === 'menuitem' || node.getAttribute('role') === 'menuitemradio')) {
        const menuText = (node.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/[*＊:：]+$/, '').trim();
        if (menuText && slugifyFallbackField(menuText) === want) labelMatched = true;
      }
      const labelledBy = !labelMatched ? node.getAttribute('aria-labelledby')?.trim() : undefined;
      if (labelledBy) {
        const text = labelledBy
          .split(/\s+/)
          .map(id => document.getElementById(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '')
          .filter(Boolean)
          .join(' ')
          .replace(/[*＊:：]+$/, '')
          .trim();
        if (text && slugifyFallbackField(text) === want) labelMatched = true;
      }
      if (!labelMatched) {
        const fieldWrap = node.closest('.mist-field, .mist-form-row, [data-field]');
        if (fieldWrap) {
          const labelEl = fieldWrap.querySelector<HTMLElement>('.mist-field-label, .mist-label');
          if (labelEl && !labelEl.contains(node)) {
            const text = (labelEl.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/[*＊:：]+$/, '').trim();
            if (text && slugifyFallbackField(text) === want) labelMatched = true;
          }
        }
      }
      if (labelMatched) {
        matchedCount += 1;
        if (matchedCount === occurrenceIndex) return node;
      }
    }
  }
  return null;
}

function isWizardNextButton(step: AiGuideStep, el: HTMLElement, clickTarget: HTMLElement): boolean {
  if (WIZARD_NEXT_TARGET_RE.test(step.target.trim())) return true;
  if (WIZARD_NEXT_TARGET_RE.test((clickTarget.dataset?.aiGuide || el.dataset?.aiGuide || '').trim())) return true;
  const label = (
    clickTarget.dataset?.aiGuideLabel
    || el.dataset?.aiGuideLabel
    || clickTarget.getAttribute('aria-label')
    || clickTarget.textContent
    || step.title
    || ''
  ).replace(/\s+/g, ' ').trim();
  return WIZARD_NEXT_TEXT_RE.test(label);
}

function captureWizardStepSignature(anchorEl: HTMLElement | null, root: HTMLElement | Document | null): string {
  const scope: ParentNode = root ?? document.querySelector('.mist-root') ?? document;
  const wizard = anchorEl?.closest<HTMLElement>('.mist-wizard, [data-ai-guide-form="true"]')
    ?? scope.querySelector<HTMLElement>('.mist-wizard, [data-ai-guide-form="true"]');
  if (!wizard) return '';
  const activeStepBtn = wizard.querySelector<HTMLElement>('.mist-vsteps [aria-current="step"], .mist-vsteps [data-active="true"], .mist-step[aria-current="step"]');
  const activeStepText = (activeStepBtn?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const wizardLabel = (wizard.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
  const sectionHeading = (
    wizard.querySelector<HTMLElement>('.mist-form-section-h .mist-h2, .mist-form-section h2')?.textContent ?? ''
  ).replace(/\s+/g, ' ').trim();
  const stepCounter = (
    wizard.querySelector<HTMLElement>('.mist-form-footer .mist-note, .mist-form-foot .mist-note')?.textContent ?? ''
  ).replace(/\s+/g, ' ').trim();
  const sig = `${activeStepText}|${wizardLabel}|${sectionHeading}|${stepCounter}`;
  return sig === '|||' ? '' : sig;
}

function getCurrentRouteKey(): string {
  return typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '';
}

/**
 * 类 Playwright 的前端受控 UI-Agent 协同执行引擎。
 * 遵循「可帮填、可帮开窗、绝不替点高风险提交/确认/资金/删除」铁律，随时支持暂停、继续与接管。
 */
export class UiAgentExecutor {
  private readonly options: Required<Pick<UiAgentExecutorOptions, 'stepDelayMs' | 'waitTimeoutMs'>> & UiAgentExecutorOptions;
  private steps: AiGuideStep[] = [];
  private runToken = 0;
  private allowAutoDiscardUnsaved = false;
  private state: UiAgentExecutionState = {
    status: 'idle',
    activeIndex: 0,
    totalSteps: 0,
    currentStep: null,
    statusText: '',
  };

  private pauseResolvers: Array<() => void> = [];
  private confirmResolvers: Array<() => void> = [];
  private cleanupWaiters = new Set<() => void>();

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
    const waiters = Array.from(this.cleanupWaiters);
    this.cleanupWaiters.clear();
    for (const fn of waiters) {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    }
    for (const resolve of this.pauseResolvers.splice(0)) resolve();
    for (const resolve of this.confirmResolvers.splice(0)) resolve();
  }

  start(rawSteps: readonly AiGuideStep[], runOptions?: { allowAutoDiscardUnsaved?: boolean }): void {
    this.clearActiveWaiters();
    this.runToken += 1;
    const token = this.runToken;
    this.allowAutoDiscardUnsaved = Boolean(runOptions?.allowAutoDiscardUnsaved);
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
    if (ms <= 0 || this.isCancelled(token)) return !this.isCancelled(token);
    await new Promise<void>(resolve => {
      let timer: number | undefined;
      const finish = () => {
        this.cleanupWaiters.delete(finish);
        if (timer !== undefined) {
          window.clearTimeout(timer);
          timer = undefined;
        }
        resolve();
      };
      timer = window.setTimeout(finish, ms);
      this.cleanupWaiters.add(finish);
    });
    return !this.isCancelled(token);
  }

  private async waitAnimationFrame(token: number): Promise<boolean> {
    if (this.isCancelled(token)) return false;
    if (this.options.stepDelayMs <= 0 || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      await Promise.resolve();
      return !this.isCancelled(token);
    }
    await new Promise<void>(resolve => {
      let rafId: number | null = null;
      const finish = () => {
        this.cleanupWaiters.delete(finish);
        if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        resolve();
      };
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        finish();
      });
      this.cleanupWaiters.add(finish);
    });
    return !this.isCancelled(token);
  }

  private async waitFramesForUiCommit(token: number): Promise<boolean> {
    if (this.isCancelled(token)) return false;
    await Promise.resolve();
    await Promise.resolve();
    if (this.isCancelled(token)) return false;
    if (this.options.stepDelayMs > 0) {
      if (!(await this.waitAnimationFrame(token))) return false;
      if (!(await this.waitAnimationFrame(token))) return false;
      return !this.isCancelled(token);
    }
    // stepDelayMs === 0（单测模式）：让 React 19 调度器有 1 个极短宏任务拍点提交 Portal / 条件输入挂载
    return await this.delay(4, token);
  }

  private async waitForConfirmGate(token: number): Promise<boolean> {
    if (this.isCancelled(token)) return false;
    await new Promise<void>(resolve => {
      this.confirmResolvers.push(resolve);
    });
    return !this.isCancelled(token);
  }

  private async waitForUnsavedDialogDecision(
    unsavedDialog: HTMLElement,
    token: number,
    beforeRouteKey: string,
  ): Promise<'confirmed' | 'stayed' | 'cancelled'> {
    if (this.isCancelled(token)) return 'cancelled';
    return await new Promise<'confirmed' | 'stayed' | 'cancelled'>(resolve => {
      let settled = false;
      let confirmedViaGate = false;
      let stayClicked = false;
      let discardClicked = false;
      let verifyScheduled = false;
      let observer: MutationObserver | null = null;

      const isDialogGone = () => !unsavedDialog.isConnected || !isElementVisibleInDoc(unsavedDialog);

      const finish = (outcome: 'confirmed' | 'stayed' | 'cancelled') => {
        if (settled) return;
        settled = true;
        observer?.disconnect();
        unsavedDialog.removeEventListener('click', onDialogClick, true);
        this.cleanupWaiters.delete(onCancel);
        const idx = this.confirmResolvers.indexOf(onGateAdvance);
        if (idx >= 0) this.confirmResolvers.splice(idx, 1);
        resolve(outcome);
      };

      const onCancel = () => finish('cancelled');
      const onGateAdvance = () => {
        confirmedViaGate = true;
        finish(this.isCancelled(token) ? 'cancelled' : 'confirmed');
      };

      const runVerify = async () => {
        if (settled) return;
        if (this.options.stepDelayMs > 0) {
          if (!(await this.waitFramesForUiCommit(token))) {
            finish('cancelled');
            return;
          }
        } else {
          await Promise.resolve();
          await Promise.resolve();
          if (this.isCancelled(token)) {
            finish('cancelled');
            return;
          }
        }
        verifyScheduled = false;
        if (settled) return;
        if (confirmedViaGate) {
          finish('confirmed');
          return;
        }
        const routeChanged = getCurrentRouteKey() !== beforeRouteKey;
        if (isDialogGone()) {
          if (stayClicked && !discardClicked && !routeChanged) {
            finish('stayed');
            return;
          }
          if (discardClicked || routeChanged) {
            finish('confirmed');
          } else {
            finish('stayed');
          }
        }
      };

      const scheduleVerify = () => {
        if (settled || verifyScheduled) return;
        verifyScheduled = true;
        void runVerify();
      };

      const onDialogClick = (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const stayBtn = findUnsavedStayButton(unsavedDialog);
        if (
          (stayBtn && (target === stayBtn || stayBtn.contains(target)))
          || Boolean(target.closest('[data-ai-guide="unsaved.stay"]'))
        ) {
          stayClicked = true;
          scheduleVerify();
          return;
        }
        const discardBtn = findUnsavedDiscardButton(unsavedDialog);
        if (
          (discardBtn && (target === discardBtn || discardBtn.contains(target)))
          || Boolean(target.closest('[data-ai-guide="unsaved.discard"]'))
        ) {
          discardClicked = true;
          scheduleVerify();
        }
      };

      this.confirmResolvers.push(onGateAdvance);
      this.cleanupWaiters.add(onCancel);
      unsavedDialog.addEventListener('click', onDialogClick, true);

      if (typeof MutationObserver !== 'undefined') {
        const observeRoot = document.body ?? document.documentElement;
        if (observeRoot) {
          observer = new MutationObserver(() => {
            if (isDialogGone()) scheduleVerify();
          });
          observer.observe(observeRoot, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['hidden', 'style', 'class', 'aria-hidden', 'open'],
          });
        }
      }

      if (isDialogGone()) scheduleVerify();
    });
  }

  private resolveTarget(target: string): HTMLElement | null {
    const root = this.options.getRoot?.() ?? null;
    const topModal = findTopmostModal(root);
    const strictTopModal = Boolean(topModal && !target.trim().startsWith('nav.'));
    const direct = resolveGuideElement(target, root, { strictTopModal })
      ?? resolveFieldByEnhancedLabel(target, strictTopModal ? topModal : root);
    if (direct) return direct;
    // 兼容挂载在 document.body 顶层 Portal 的未保存确认弹窗（如无 .mist-root 时）
    const unsavedDialog = findVisibleUnsavedGuardDialog();
    if (unsavedDialog) {
      return resolveGuideElement(target, unsavedDialog) ?? resolveFieldByEnhancedLabel(target, unsavedDialog);
    }
    return null;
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

      const cancelWaiter = () => finish(null);
      const finish = (el: HTMLElement | null) => {
        if (settled) return;
        settled = true;
        this.cleanupWaiters.delete(cancelWaiter);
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
      this.cleanupWaiters.add(cancelWaiter);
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

      const cancelWaiter = () => finish([]);
      const finish = (opts: HTMLElement[]) => {
        if (settled) return;
        settled = true;
        this.cleanupWaiters.delete(cancelWaiter);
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
      this.cleanupWaiters.add(cancelWaiter);
    });
  }

  private hasVisibleCanvasLoading(): boolean {
    if (typeof document === 'undefined') return false;
    const root = this.options.getRoot?.() ?? document.querySelector('.mist-root') ?? document;
    const canvas: ParentNode | null = root instanceof HTMLElement
      ? (root.matches('.mist-canvas') ? root : root.querySelector('.mist-canvas'))
      : document.querySelector('.mist-canvas');
    if (!canvas) return false;
    const loaders = canvas.querySelectorAll<HTMLElement>('.mist-skel, .mist-skeleton, [aria-busy="true"]');
    for (const node of loaders) {
      if (isElementVisibleInDoc(node)) return true;
    }
    return false;
  }

  private async waitForCanvasSettled(token: number, maxWaitMs = 3500): Promise<boolean> {
    if (this.isCancelled(token)) return false;
    if (maxWaitMs <= 0 || typeof document === 'undefined') {
      return !this.isCancelled(token);
    }
    // 两阶段防抖：即便当前瞬时无骨架，也等待 100ms 稳定窗口确认新挂载页的 useEffect 数据请求未立即拉起 .mist-skel / aria-busy
    const quietWindowMs = Math.min(100, Math.max(40, Math.floor(maxWaitMs / 10)));
    if (!this.hasVisibleCanvasLoading()) {
      if (!(await this.delay(quietWindowMs, token))) return false;
      if (!this.hasVisibleCanvasLoading()) {
        return !this.isCancelled(token);
      }
    }

    await new Promise<void>(resolve => {
      let settled = false;
      let observer: MutationObserver | null = null;
      let pollTimer: number | null = null;
      let quietTimer: number | null = null;
      let timeoutTimer: number | null = null;

      const clearQuiet = () => {
        if (quietTimer !== null) {
          window.clearTimeout(quietTimer);
          quietTimer = null;
        }
      };

      const finish = () => {
        if (settled) return;
        settled = true;
        this.cleanupWaiters.delete(finish);
        observer?.disconnect();
        clearQuiet();
        if (pollTimer !== null) window.clearInterval(pollTimer);
        if (timeoutTimer !== null) window.clearTimeout(timeoutTimer);
        resolve();
      };

      const check = () => {
        if (this.isCancelled(token)) {
          finish();
          return;
        }
        if (this.hasVisibleCanvasLoading()) {
          clearQuiet();
          return;
        }
        if (quietTimer === null) {
          quietTimer = window.setTimeout(() => {
            quietTimer = null;
            if (this.isCancelled(token) || !this.hasVisibleCanvasLoading()) {
              finish();
            }
          }, quietWindowMs);
        }
      };

      if (typeof MutationObserver !== 'undefined') {
        const root = this.options.getRoot?.() ?? document.querySelector('.mist-root') ?? document.body;
        const observeRoot = root instanceof HTMLElement ? root : document.body;
        if (observeRoot) {
          observer = new MutationObserver(check);
          observer.observe(observeRoot, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['style', 'class', 'hidden', 'inert', 'aria-busy'],
          });
        }
      }

      pollTimer = window.setInterval(check, 60);
      timeoutTimer = window.setTimeout(finish, maxWaitMs);
      this.cleanupWaiters.add(finish);
      check();
    });

    return !this.isCancelled(token);
  }

  private closeCustomButtonCombobox(el: HTMLElement, options: readonly HTMLElement[]): void {
    closeComboboxDropdown(el, options);
  }

  private async selectCustomButtonCombobox(
    el: HTMLElement,
    value: string,
    token: number,
  ): Promise<
    | { outcome: 'selected' | 'cancelled' | 'unavailable' }
    | { outcome: 'sensitive'; item: HTMLElement }
    | { outcome: 'ambiguous' | 'unmatched'; suggestions: string[] }
  > {
    if (isControlUnavailable(el)) {
      return { outcome: 'unavailable' };
    }

    if (el.getAttribute('aria-expanded') !== 'true') {
      el.focus?.();
      el.click();
    }

    const waitMs = Math.min(Math.max(this.options.waitTimeoutMs, 200), 1200);
    const options = await this.waitForComboboxOptions(el, token, waitMs);
    if (this.isCancelled(token)) return { outcome: 'cancelled' };

    const match = matchComboboxOptionDetailed(options, value, 'fuzzy');
    if (match.kind !== 'matched') {
      // 未匹配或歧义时安全收起弹层防遮挡，且绝不误关外层模态表单
      this.closeCustomButtonCombobox(el, options);
      return { outcome: match.kind, suggestions: match.suggestions };
    }

    if (isSensitiveActionMenuItem(match.item)) {
      match.item.focus?.();
      return { outcome: 'sensitive', item: match.item };
    }

    match.item.click();
    if (this.options.stepDelayMs > 0) {
      if (!(await this.delay(Math.min(this.options.stepDelayMs, 100), token))) return { outcome: 'cancelled' };
    } else {
      await Promise.resolve();
      if (this.isCancelled(token)) return { outcome: 'cancelled' };
    }

    // 确认下拉已收起；若部分自定义实现未自动收起，复用安全收起逻辑避免误关外层 Dialog/Drawer
    if (el.getAttribute('aria-expanded') === 'true') {
      this.closeCustomButtonCombobox(el, findComboboxOptions(el));
    }
    return { outcome: 'selected' };
  }

  private async typeTextVisibly(
    el: HTMLElement,
    value: string,
    token: number,
  ): Promise<boolean> {
    if (this.options.stepDelayMs <= 0 || value.length <= 1) {
      return setReactControlValue(el, value);
    }
    const targetControl = findNativeControl(el) ?? el;
    const isPlainTextInput = (
      (
        targetControl instanceof HTMLInputElement
        && !['number', 'date', 'datetime-local', 'month', 'time', 'week', 'range', 'color', 'checkbox', 'radio', 'file', 'password', 'hidden'].includes(targetControl.type)
        && !isNumericInputControl(targetControl)
      )
      || targetControl instanceof HTMLTextAreaElement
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
      if (!setReactControlValue(targetControl, current)) return false;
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
    action: 'fill' | 'select' = 'fill',
  ): Promise<
    | { outcome: 'selected' | 'filled' | 'cancelled' | 'failed' }
    | { outcome: 'ambiguous' | 'unmatched'; suggestions: string[] }
  > {
    if (isControlUnavailable(el) || isUnsupportedInputControl(el) || isExplicitlySensitiveElement(el)) return { outcome: 'failed' };
    const isExplicitStrict = el.dataset.strict === 'true'
      || el.getAttribute('data-ai-strict') === 'true';
    const isFreeText = !isExplicitStrict && (
      el.dataset.aiFreeText === 'true'
      || el.getAttribute('data-ai-free-text') === 'true'
    );
    const isStrictChoice = isExplicitStrict || (!isFreeText && action === 'select');

    // 先聚焦并读取完整候选列表（避免直接写入不匹配文本后过滤为空导致无法给出相近项提示）
    el.focus?.();
    if (this.options.stepDelayMs > 0) {
      if (!(await this.delay(Math.min(this.options.stepDelayMs, 80), token))) return { outcome: 'cancelled' };
    } else {
      await Promise.resolve();
      if (this.isCancelled(token)) return { outcome: 'cancelled' };
    }

    const readKnownStrictCandidates = (): SelectOptionCandidate<string>[] => {
      const listId = el.getAttribute('list');
      const datalist = listId && typeof document !== 'undefined' ? document.getElementById(listId) as HTMLDataListElement | null : null;
      const knownCandidates: SelectOptionCandidate<string>[] = Array.from(datalist?.options ?? [])
        .filter(opt => !opt.disabled && Boolean(opt.value))
        .map(opt => {
          const text = normalizeOptionText(opt.label || opt.textContent || opt.value);
          const val = normalizeOptionText(opt.value);
          return { item: val, text, value: val };
        });
      if (!knownCandidates.length && el.dataset.aiGuideOptions) {
        try {
          const parsed = JSON.parse(el.dataset.aiGuideOptions);
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              const label = normalizeOptionText(typeof item === 'string' ? item : String(item ?? ''));
              if (label) knownCandidates.push({ item: label, text: label, value: label });
            }
          }
        } catch {
          // ignore malformed option cache
        }
      }
      return knownCandidates;
    };

    const prevValue = el.value;
    const restorePrevValue = () => {
      if (el.isConnected && el.value !== prevValue) {
        setReactControlValue(el, prevValue);
      }
    };
    const restoreAndClose = () => {
      restorePrevValue();
      closeComboboxDropdown(el, findComboboxOptions(el));
    };

    const initialOptions = findComboboxOptions(el);
    let bestUnmatched: { kind: 'ambiguous' | 'unmatched'; suggestions: string[] } | null = null;
    if (isStrictChoice && initialOptions.length > 0) {
      const initialMatch = matchComboboxOptionDetailed(initialOptions, value, 'fuzzy');
      if (initialMatch.kind === 'matched') {
        initialMatch.item.click();
        return { outcome: 'selected' };
      }
      bestUnmatched = { kind: initialMatch.kind, suggestions: initialMatch.suggestions };

      // 预填值可能把 AutocompleteInput 列表过滤成仅剩旧项：先清空查询重读全量候选项，再尝试匹配或输入目标词筛选
      if (prevValue.trim() !== '') {
        setReactControlValue(el, '');
        if (!(await this.waitFramesForUiCommit(token))) {
          restoreAndClose();
          return { outcome: 'cancelled' };
        }
        const clearedOptions = findComboboxOptions(el);
        if (clearedOptions.length > 0) {
          const clearedMatch = matchComboboxOptionDetailed(clearedOptions, value, 'fuzzy');
          if (clearedMatch.kind === 'matched') {
            clearedMatch.item.click();
            return { outcome: 'selected' };
          }
          if (clearedMatch.suggestions.length > 0) {
            bestUnmatched = { kind: clearedMatch.kind, suggestions: clearedMatch.suggestions };
          }
        }
      }

      // 仍未命中时输入目标值触发筛选重查，再决定匹配或回滚原值
      const typedOk = isExplicitStrict
        ? setReactControlValue(el, value)
        : await this.typeTextVisibly(el, value, token);
      if (this.isCancelled(token)) {
        restoreAndClose();
        return { outcome: 'cancelled' };
      }
      if (typedOk) {
        if (!(await this.waitFramesForUiCommit(token))) {
          restoreAndClose();
          return { outcome: 'cancelled' };
        }
        const filteredOptions = findComboboxOptions(el);
        if (filteredOptions.length > 0) {
          const filteredMatch = matchComboboxOptionDetailed(filteredOptions, value, 'fuzzy');
          if (filteredMatch.kind === 'matched') {
            filteredMatch.item.click();
            return { outcome: 'selected' };
          }
          if (!bestUnmatched?.suggestions.length && filteredMatch.suggestions.length > 0) {
            bestUnmatched = { kind: filteredMatch.kind, suggestions: filteredMatch.suggestions };
          }
        }
      }

      const knownFallback = readKnownStrictCandidates();
      if (knownFallback.length > 0) {
        const knownMatch = resolveSelectOptionMatch(knownFallback, value, 'fuzzy');
        if (knownMatch.kind === 'matched') {
          setReactControlValue(el, knownMatch.item);
          closeComboboxDropdown(el, findComboboxOptions(el));
          return { outcome: 'selected' };
        }
        if (!bestUnmatched?.suggestions.length && knownMatch.suggestions.length > 0) {
          bestUnmatched = { kind: knownMatch.kind, suggestions: knownMatch.suggestions };
        }
      }

      restoreAndClose();
      return {
        outcome: bestUnmatched.kind,
        suggestions: bestUnmatched.suggestions,
      };
    }

    // 仅显式严格控件（data-strict / data-ai-strict）在无初始 DOM 选项时先等待异步下拉，避免写入非法自由文本；
    // 截断的 data-ai-guide-options 仅在匹配命中时早退，不抢跑返回 unmatched，确保真实 DOM 候选优先核验。
    if (isExplicitStrict) {
      const knownBeforeWait = readKnownStrictCandidates();
      if (knownBeforeWait.length > 0) {
        const match = resolveSelectOptionMatch(knownBeforeWait, value, 'fuzzy');
        if (match.kind === 'matched') {
          setReactControlValue(el, match.item);
          return { outcome: 'selected' };
        }
      }
      const strictWaitMs = this.options.stepDelayMs > 0
        ? Math.min(Math.max(this.options.stepDelayMs, 160), 400)
        : Math.min(Math.max(this.options.waitTimeoutMs, 0), 80);
      const lateOptions = strictWaitMs > 0
        ? await this.waitForComboboxOptions(el, token, strictWaitMs)
        : (await Promise.resolve(), findComboboxOptions(el));
      if (this.isCancelled(token)) return { outcome: 'cancelled' };
      if (lateOptions.length > 0) {
        const match = matchComboboxOptionDetailed(lateOptions, value, 'fuzzy');
        if (match.kind === 'matched') {
          match.item.click();
          return { outcome: 'selected' };
        }
        closeComboboxDropdown(el, lateOptions);
        return { outcome: match.kind, suggestions: match.suggestions };
      }
      const knownAfterWait = readKnownStrictCandidates();
      if (knownAfterWait.length > 0) {
        const match = resolveSelectOptionMatch(knownAfterWait, value, 'fuzzy');
        if (match.kind === 'matched') {
          setReactControlValue(el, match.item);
          return { outcome: 'selected' };
        }
        return { outcome: match.kind, suggestions: match.suggestions };
      }
      return { outcome: 'unmatched', suggestions: [] };
    }

    // 非显式严格控件（含仅 action === 'select' 的搜索型 combobox）：允许输入触发真实候选列表筛选；
    // 若中途取消/失败，或 select 模式最终未匹配/有歧义，恢复原有值避免覆盖已有有效表单内容。
    const ok = await this.typeTextVisibly(el, value, token);
    if (this.isCancelled(token)) {
      restoreAndClose();
      return { outcome: 'cancelled' };
    }
    if (!ok) {
      restoreAndClose();
      return { outcome: 'failed' };
    }

    const waitMs = this.options.stepDelayMs > 0 ? Math.min(this.options.stepDelayMs, 160) : 0;
    const options = waitMs > 0
      ? await this.waitForComboboxOptions(el, token, waitMs)
      : (await Promise.resolve(), findComboboxOptions(el));
    if (this.isCancelled(token)) {
      restoreAndClose();
      return { outcome: 'cancelled' };
    }

    if (options.length > 0) {
      const matchMode = isStrictChoice ? 'fuzzy' : isFreeText ? 'strict' : 'exact-or-unique';
      const match = matchComboboxOptionDetailed(options, value, matchMode);
      if (match.kind === 'matched') {
        match.item.click();
        return { outcome: 'selected' };
      }
      if (isStrictChoice) {
        restoreAndClose();
        return { outcome: match.kind, suggestions: match.suggestions };
      }
      if (isFreeText) {
        closeComboboxDropdown(el, options);
      }
      return { outcome: 'filled' };
    }

    if (isStrictChoice) {
      const knownCandidates = readKnownStrictCandidates();
      if (knownCandidates.length > 0) {
        const match = resolveSelectOptionMatch(knownCandidates, value, 'fuzzy');
        if (match.kind === 'matched') {
          setReactControlValue(el, match.item);
          return { outcome: 'selected' };
        }
        restoreAndClose();
        return { outcome: match.kind, suggestions: match.suggestions };
      }
      restoreAndClose();
      return { outcome: 'unmatched', suggestions: [] };
    }

    return { outcome: 'filled' };
  }

  private findUnsavedGuardDialog(): HTMLElement | null {
    return findVisibleUnsavedGuardDialog();
  }

  private async runLoop(token: number): Promise<void> {
    let lastStepSafetyDowngraded = false;
    let rescuedBenignOpenerLastStep = false;
    let didFillOrSelect = false;
    const confirmStatusText = () => (
      didFillOrSelect ? uiText('已填好，请核对后点击确认') : uiText('请核对后点击确认')
    );
    let prefetchedNext: { target: string; el: HTMLElement | null; routeKey: string } | null = null;
    const isPureMultiPageTour = this.steps.length >= 2
      && this.steps.every(s => (s.action ?? 'highlight') === 'navigate' && !s.requiresConfirm);
    const findPageDeniedNode = (): HTMLElement | null => {
      if (typeof document === 'undefined') return null;
      const root = this.options.getRoot?.() ?? document;
      const node = root.querySelector<HTMLElement>('[data-ai-page-denied="true"]')
        ?? (root !== document ? document.querySelector<HTMLElement>('[data-ai-page-denied="true"]') : null);
      return node && isElementVisibleInDoc(node) ? node : null;
    };
    const handleUnsavedGuardDialog = async (
      unsavedDialog: HTMLElement,
      step: AiGuideStep,
      i: number,
      navCheck?: { targetView: string; beforeViewParam: string },
    ): Promise<'discarded' | 'confirmed' | 'stayed' | 'cancelled'> => {
      let activeUnsavedDialog = unsavedDialog;
      let discardBtn = findUnsavedDiscardButton(activeUnsavedDialog);
      let resolvedDiscardTarget = discardBtn
        ? (discardBtn.dataset.aiGuide || computeFieldGuideKey(discardBtn))
        : '';
      if (this.allowAutoDiscardUnsaved && discardBtn && !isControlUnavailable(discardBtn)) {
        const seenDialogs = new Set<HTMLElement>();
        for (let chain = 0; chain < 3 && activeUnsavedDialog; chain++) {
          if (seenDialogs.has(activeUnsavedDialog)) break;
          seenDialogs.add(activeUnsavedDialog);
          const chainBtn = chain === 0 ? discardBtn : findUnsavedDiscardButton(activeUnsavedDialog);
          if (!chainBtn || isControlUnavailable(chainBtn)) break;
          const chainTarget = chainBtn.dataset.aiGuide || computeFieldGuideKey(chainBtn);
          const discardStep: AiGuideStep = {
            target: chainTarget || 'unsaved.discard',
            title: uiText('放弃更改离开'),
            tip: uiText('已按你的要求放弃未保存草稿并切换页面'),
            action: 'click',
            inModal: true,
          };
          this.emit({
            status: 'running',
            activeIndex: i,
            currentStep: discardStep,
            statusText: uiText('正在确认放弃草稿并离开…'),
          });
          chainBtn.focus?.();
          if (this.options.stepDelayMs > 0) {
            if (!(await this.delay(Math.min(this.options.stepDelayMs, 360), token))) return 'cancelled';
            if (!(await this.waitIfPaused(token))) return 'cancelled';
          }
          chainBtn.click();
          if (this.options.stepDelayMs > 0) {
            if (!(await this.delay(60, token))) return 'cancelled';
          } else {
            await Promise.resolve();
            await Promise.resolve();
            if (this.isCancelled(token)) return 'cancelled';
          }
          const nextDialog = this.findUnsavedGuardDialog();
          if (!nextDialog) return 'discarded';
          activeUnsavedDialog = nextDialog;
        }
        discardBtn = findUnsavedDiscardButton(activeUnsavedDialog);
        resolvedDiscardTarget = discardBtn
          ? (discardBtn.dataset.aiGuide || computeFieldGuideKey(discardBtn))
          : '';
      }
      const beforeRouteKey = getCurrentRouteKey();
      const spotlightStep: AiGuideStep = resolvedDiscardTarget
        ? {
            target: resolvedDiscardTarget,
            title: uiText('放弃更改离开'),
            tip: uiText('当前页面有未保存内容，请确认是否放弃并离开'),
            action: 'confirm_gate',
            requiresConfirm: true,
            inModal: true,
          }
        : { ...step, action: 'highlight', tip: uiText('当前页面有未保存内容，请确认是否放弃并离开') };
      this.emit({
        status: 'waiting_confirm',
        activeIndex: i,
        currentStep: spotlightStep,
        statusText: uiText('当前页面有未保存内容，请确认是否放弃并离开'),
      });
      const decision = await this.waitForUnsavedDialogDecision(activeUnsavedDialog, token, beforeRouteKey);
      if (decision === 'cancelled') return 'cancelled';
      if (decision === 'stayed') {
        this.emit({
          status: 'taken_over',
          activeIndex: i,
          currentStep: null,
          statusText: uiText('已留在当前页继续编辑'),
          shouldContinueAfterMount: false,
        });
        return 'stayed';
      }
      if (this.options.stepDelayMs > 0) {
        if (!(await this.waitFramesForUiCommit(token))) return 'cancelled';
      } else {
        await Promise.resolve();
        await Promise.resolve();
        if (this.isCancelled(token)) return 'cancelled';
      }
      let didNotLeavePage = Boolean(this.findUnsavedGuardDialog());
      if (!didNotLeavePage && navCheck?.targetView && navCheck.beforeViewParam && typeof window !== 'undefined') {
        const afterViewParam = (new URLSearchParams(window.location.search).get('view') ?? '').trim().toLowerCase() || 'cockpit';
        const normalizedTargetPath = normalizeCompareViewPath(navCheck.targetView);
        const normalizedBeforePath = normalizeCompareViewPath(navCheck.beforeViewParam);
        const normalizedAfterPath = normalizeCompareViewPath(afterViewParam);
        if (
          normalizedAfterPath === normalizedBeforePath
          && normalizedTargetPath
          && normalizedTargetPath !== normalizedBeforePath
        ) {
          didNotLeavePage = true;
        }
      }
      if (didNotLeavePage) {
        lastStepSafetyDowngraded = true;
        this.emit({
          status: 'taken_over',
          activeIndex: i,
          currentStep: null,
          statusText: uiText('已留在当前页继续编辑'),
          shouldContinueAfterMount: false,
        });
        return 'stayed';
      }
      return 'confirmed';
    };
    const verifyPostNavigation = async (
      targetView: string,
      beforeViewParam: string,
      step: AiGuideStep,
      i: number,
    ): Promise<'ok' | 'cancelled'> => {
      if (this.options.stepDelayMs > 0) {
        if (!(await this.delay(48, token))) return 'cancelled';
      } else {
        await Promise.resolve();
        if (this.isCancelled(token)) return 'cancelled';
      }
      if (findPageDeniedNode()) {
        const deniedMsg = uiText('当前账号没有查看该页面的权限');
        this.emit({
          status: 'error',
          activeIndex: i,
          currentStep: step,
          statusText: deniedMsg,
          errorMessage: deniedMsg,
        });
        return 'cancelled';
      }
      const unsavedDialog = this.findUnsavedGuardDialog();
      if (unsavedDialog) {
        const outcome = await handleUnsavedGuardDialog(unsavedDialog, step, i, { targetView, beforeViewParam });
        if (outcome === 'cancelled' || outcome === 'stayed') return 'cancelled';
        if (findPageDeniedNode()) {
          const deniedMsg = uiText('当前账号没有查看该页面的权限');
          this.emit({
            status: 'error',
            activeIndex: i,
            currentStep: step,
            statusText: deniedMsg,
            errorMessage: deniedMsg,
          });
          return 'cancelled';
        }
      } else if (targetView && beforeViewParam && typeof window !== 'undefined') {
        const afterViewParam = (new URLSearchParams(window.location.search).get('view') ?? '').trim().toLowerCase() || 'cockpit';
        const normalizedTargetPath = normalizeCompareViewPath(targetView);
        const normalizedBeforePath = normalizeCompareViewPath(beforeViewParam);
        const normalizedAfterPath = normalizeCompareViewPath(afterViewParam);
        if (
          normalizedAfterPath === normalizedBeforePath
          && normalizedTargetPath
          && normalizedTargetPath !== normalizedBeforePath
        ) {
          if (i === this.steps.length - 1) {
            lastStepSafetyDowngraded = true;
          }
          this.emit({
            status: 'waiting_confirm',
            activeIndex: i,
            currentStep: { ...step, action: 'highlight', tip: uiText('页面未能自动切换，请确认后再继续') },
            statusText: uiText('页面未能自动切换，请确认后再继续'),
          });
          if (!(await this.waitForConfirmGate(token))) return 'cancelled';
          const recheckViewParam = (new URLSearchParams(window.location.search).get('view') ?? '').trim().toLowerCase() || 'cockpit';
          const normalizedRecheckPath = normalizeCompareViewPath(recheckViewParam);
          if (
            Boolean(this.findUnsavedGuardDialog())
            || (normalizedRecheckPath === normalizedBeforePath && normalizedTargetPath !== normalizedBeforePath)
          ) {
            lastStepSafetyDowngraded = true;
            this.emit({
              status: 'taken_over',
              activeIndex: i,
              currentStep: null,
              statusText: uiText('已留在当前页继续编辑'),
              shouldContinueAfterMount: false,
            });
            return 'cancelled';
          }
        }
      }
      return 'ok';
    };

    for (let i = 0; i < this.steps.length; i++) {
      if (!(await this.waitIfPaused(token))) return;

      const step = this.steps[i];
      const action: AiGuideAction = step.requiresConfirm ? 'confirm_gate' : (step.action ?? 'highlight');
      if (i === this.steps.length - 1) {
        lastStepSafetyDowngraded = false;
        rescuedBenignOpenerLastStep = false;
      }

      // 定位到真实目标控件前统一发 running，仅在确认目标就绪并进入门禁等待时才发 waiting_confirm，杜绝单步双倍触发与未挂载误报
      this.emit({
        status: 'running',
        activeIndex: i,
        totalSteps: this.steps.length,
        currentStep: step,
        statusText: defaultActionStatusText(action),
        safetyDowngraded: false,
        errorMessage: undefined,
        validationErrors: undefined,
        shouldContinueAfterMount: false,
      });

      if (action === 'navigate') {
        prefetchedNext = null;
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

        const beforeViewParam = typeof window !== 'undefined'
          ? ((new URLSearchParams(window.location.search).get('view') ?? '').trim().toLowerCase() || 'cockpit')
          : '';

        if (targetView && this.options.onNavigate) {
          try {
            await this.options.onNavigate(targetView, step);
          } catch (err) {
            if (this.isCancelled(token)) return;
            const rawMsg = err instanceof Error ? err.message.trim() : '';
            const localizedMsg = rawMsg && !/^[A-Za-z0-9\s:._-]+$/.test(rawMsg) ? rawMsg : uiText('页面跳转失败');
            this.emit({
              status: 'error',
              statusText: localizedMsg,
              errorMessage: localizedMsg,
            });
            return;
          }
        } else {
          const navEl = await this.waitForElement(step.target, token);
          if (this.isCancelled(token)) return;
          if (!navEl) {
            this.emit({
              status: 'error',
              statusText: uiText('未找到目标导航入口，请手动切换'),
              errorMessage: `${uiText('未找到目标导航入口')}（${step.target}）`,
            });
            return;
          }
          const navClickTarget = resolveClickableDescendant(navEl);
          if (isSensitiveActionTarget(step, navEl) || (navClickTarget !== navEl && isSensitiveElement(navClickTarget))) {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'confirm_gate', requiresConfirm: true },
              statusText: confirmStatusText(),
              safetyDowngraded: true,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          if (isControlUnavailable(navEl) || isControlUnavailable(navClickTarget)) {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            const reason = readUnavailableReason(navClickTarget, navClickTarget !== navEl ? navEl : null);
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight', ...(reason ? { tip: reason } : {}) },
              statusText: reason || uiText('无法自动切换此选项，请手动确认'),
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          if (scrollIntoViewIfNeeded(navClickTarget)) {
            if (!(await this.waitAnimationFrame(token))) return;
          }
          navClickTarget.click();
        }

        // 切页后先给弹窗/路由状态一个渲染拍点，若检测到未保存离开确认弹窗或真实 URL 视图未切换，立即暂停等待用户确认而非在旧页盲续跑
        if ((await verifyPostNavigation(targetView, beforeViewParam, step, i)) === 'cancelled') return;

        // 切页后若存在 .mist-skel 骨架屏或 aria-busy 加载态（含两阶段路由+数据加载），先等待真实业务页面稳定渲染完成（最多 3500ms），再开始巡览停留计时
        if (this.options.stepDelayMs > 0) {
          if (!(await this.waitForCanvasSettled(token, 3500))) return;
          if (!(await this.waitIfPaused(token))) return;
        }

        const nextStep = this.steps[i + 1];
        const isMultiPageTourNext = Boolean(
          nextStep && (
            nextStep.action === 'navigate'
            || nextStep.target.startsWith('nav.')
          ),
        );
        if (isMultiPageTourNext || (!nextStep && isPureMultiPageTour)) {
          // 多页导览场景：在真实页面数据渲染稳定后再完整停留阅读，杜绝刚看到占位条就切走，末站也留足阅读时间
          const dwellMs = this.options.stepDelayMs > 0 ? Math.max(this.options.stepDelayMs * 4, 1500) : 0;
          if (dwellMs > 0) {
            if (!(await this.delay(dwellMs, token))) return;
            if (!(await this.waitIfPaused(token))) return;
          }
        } else if (nextStep) {
          const waitedEl = await this.waitForElement(nextStep.target, token);
          if (this.isCancelled(token)) return;
          prefetchedNext = { target: nextStep.target, el: waitedEl, routeKey: getCurrentRouteKey() };
          if (this.options.stepDelayMs > 0) {
            if (!(await this.delay(Math.min(this.options.stepDelayMs, 260), token))) return;
          }
        } else {
          await this.delay(this.options.stepDelayMs, token);
        }
        if (this.isCancelled(token)) return;
        continue;
      }

      let el: HTMLElement | null = null;
      if (prefetchedNext && prefetchedNext.target === step.target) {
        const cached = prefetchedNext.el;
        const cachedRouteKey = prefetchedNext.routeKey;
        prefetchedNext = null;
        const sameRoute = cachedRouteKey === getCurrentRouteKey();
        if (sameRoute && cached && isElementVisibleInDoc(cached)) {
          el = cached;
        } else if (sameRoute && cached === null) {
          el = this.resolveTarget(step.target);
        } else {
          // 缓存元素已不可见/detached 或路由已变化：回退完整 waitForElement
          el = await this.waitForElement(step.target, token);
        }
      } else {
        prefetchedNext = null;
        el = await this.waitForElement(step.target, token);
      }
      if (this.isCancelled(token)) return;

      if (!el && action === 'click' && step.target.startsWith('nav.') && this.options.onNavigate) {
        const navView = step.target.slice(4).trim();
        if (navView && /^[a-z0-9/_:-]{1,80}$/i.test(navView)) {
          const beforeNavView = typeof window !== 'undefined'
            ? ((new URLSearchParams(window.location.search).get('view') ?? '').trim().toLowerCase() || 'cockpit')
            : '';
          try {
            await this.options.onNavigate(navView, step);
          } catch (err) {
            if (this.isCancelled(token)) return;
            const rawMsg = err instanceof Error ? err.message.trim() : '';
            const localizedMsg = rawMsg && !/^[A-Za-z0-9\s:._-]+$/.test(rawMsg) ? rawMsg : uiText('页面跳转失败');
            this.emit({
              status: 'error',
              statusText: localizedMsg,
              errorMessage: localizedMsg,
            });
            return;
          }
          if ((await verifyPostNavigation(navView, beforeNavView, step, i)) === 'cancelled') return;
          if (this.options.stepDelayMs > 0) {
            if (!(await this.waitForCanvasSettled(token, 3500))) return;
            if (!(await this.waitIfPaused(token))) return;
          }
          continue;
        }
      }

      if (!el) {
        this.emit({
          status: 'error',
          statusText: uiText('未找到目标控件，请手动继续'),
          errorMessage: `${uiText('未找到目标控件')}（${step.target}）`,
        });
        return;
      }

      if (!(await this.waitIfPaused(token))) return;
      const scrollTarget = action === 'click' ? resolveClickableDescendant(el) : el;
      if (scrollIntoViewIfNeeded(scrollTarget)) {
        if (!(await this.waitAnimationFrame(token))) return;
      }

      let effectiveAction: AiGuideAction = action;
      if (effectiveAction === 'confirm_gate') {
        const clickCandidate = resolveClickableDescendant(el);
        const canRescueBenignOpener = (
          !isExplicitlySensitiveElement(el)
          && !isExplicitlySensitiveElement(clickCandidate)
          && !isSubmitElement(el)
          && !isSubmitElement(clickCandidate)
          && !isProtectedModalOrWizardFooterPrimary(el)
          && !isProtectedModalOrWizardFooterPrimary(clickCandidate)
          && (
            isExplicitlyNonSensitiveElement(el)
            || isExplicitlyNonSensitiveElement(clickCandidate)
            || isBenignFormOpenerTarget(step.target)
            || isBenignOpenerElement(el)
            || isBenignOpenerElement(clickCandidate)
          )
        );
        if (canRescueBenignOpener) {
          effectiveAction = 'click';
          const isFormOpener = isBenignFormOpenerTarget(step.target)
            || isBenignOpenerText(el.dataset?.aiGuideLabel || el.getAttribute('aria-label') || el.textContent || step.title);
          if (i === this.steps.length - 1 && isFormOpener) {
            rescuedBenignOpenerLastStep = true;
          }
        }
      }

      if (effectiveAction === 'highlight' || effectiveAction === 'confirm_gate') {
        this.emit({
          status: 'waiting_confirm',
          activeIndex: i,
          currentStep: step,
          statusText: effectiveAction === 'confirm_gate'
            ? confirmStatusText()
            : uiText('请按提示操作'),
        });
        if (!(await this.waitForConfirmGate(token))) return;
        continue;
      }

      if (effectiveAction === 'click') {
        const clickTarget = resolveClickableDescendant(el);
        // 允许在用户明确指令离开/放弃本地未保存草稿时直接点击「离开此页面？」弹窗中的放弃按钮；其余高风险动作一律强制降级 confirm_gate
        const authorizedUnsavedDiscard = Boolean(
          this.allowAutoDiscardUnsaved
          && (isUnsavedDiscardElement(el) || (clickTarget !== el && isUnsavedDiscardElement(clickTarget))),
        );
        const wrapperIsBenignOpener = (
          clickTarget !== el
          && isBenignOpenerElement(el)
          && !isExplicitlySensitiveElement(clickTarget)
          && !isSubmitElement(clickTarget)
          && !isProtectedModalOrWizardFooterPrimary(clickTarget)
        );
        const explicitNonSensitive = (
          (isExplicitlyNonSensitiveElement(el) || isExplicitlyNonSensitiveElement(clickTarget))
          && !isExplicitlySensitiveElement(el)
          && !isExplicitlySensitiveElement(clickTarget)
        );
        const sensitiveClick = explicitNonSensitive
          ? false
          : wrapperIsBenignOpener
            ? Boolean(step.requiresConfirm && !isBenignFormOpenerTarget(step.target))
            : (isSensitiveActionTarget(step, el) || (clickTarget !== el && isSensitiveActionTarget(step, clickTarget)));
        if (!authorizedUnsavedDiscard && sensitiveClick) {
          if (i === this.steps.length - 1) {
            lastStepSafetyDowngraded = true;
          }
          this.emit({
            status: 'waiting_confirm',
            activeIndex: i,
            currentStep: { ...step, action: 'confirm_gate', requiresConfirm: true },
            statusText: confirmStatusText(),
            safetyDowngraded: true,
          });
          if (!(await this.waitForConfirmGate(token))) return;
          continue;
        }

        if (isControlUnavailable(el) || isControlUnavailable(clickTarget)) {
          if (i === this.steps.length - 1) {
            lastStepSafetyDowngraded = true;
          }
          const reason = readUnavailableReason(clickTarget, clickTarget !== el ? el : null);
          this.emit({
            status: 'waiting_confirm',
            activeIndex: i,
            currentStep: { ...step, action: 'highlight', ...(reason ? { tip: reason } : {}) },
            statusText: reason || uiText('无法自动切换此选项，请手动确认'),
          });
          if (!(await this.waitForConfirmGate(token))) return;
          continue;
        }

        clickTarget.focus?.();
        if (!(await this.delay(this.options.stepDelayMs, token))) return;
        if (!(await this.waitIfPaused(token))) return;
        if (isControlUnavailable(el) || isControlUnavailable(clickTarget)) {
          if (i === this.steps.length - 1) {
            lastStepSafetyDowngraded = true;
          }
          const reason = readUnavailableReason(clickTarget, clickTarget !== el ? el : null);
          this.emit({
            status: 'waiting_confirm',
            activeIndex: i,
            currentStep: { ...step, action: 'highlight', ...(reason ? { tip: reason } : {}) },
            statusText: reason || uiText('无法自动切换此选项，请手动确认'),
          });
          if (!(await this.waitForConfirmGate(token))) return;
          continue;
        }
        const beforeClickRouteKey = getCurrentRouteKey();
        const beforeClickNavView = step.target.startsWith('nav.') && typeof window !== 'undefined'
          ? ((new URLSearchParams(window.location.search).get('view') ?? '').trim().toLowerCase() || 'cockpit')
          : '';
        const hadUnsavedBefore = Boolean(this.findUnsavedGuardDialog());
        const isNextStepClick = isWizardNextButton(step, el, clickTarget);
        const execRoot = this.options.getRoot?.() ?? null;
        const beforeWizardSig = isNextStepClick ? captureWizardStepSignature(clickTarget, execRoot) : '';
        clickTarget.click();
        let waitedClickCommit = false;
        if (isNextStepClick && beforeWizardSig) {
          if (!(await this.waitFramesForUiCommit(token))) return;
          waitedClickCommit = true;
          const afterWizardSig = captureWizardStepSignature(clickTarget.isConnected ? clickTarget : null, execRoot);
          const alertScope: ParentNode = (
            (clickTarget.isConnected ? clickTarget.closest<HTMLElement>('.mist-canvas, [role="dialog"][aria-modal="true"]') : null)
            ?? (execRoot instanceof HTMLElement ? execRoot.querySelector<HTMLElement>('.mist-canvas') ?? execRoot : null)
            ?? document.querySelector<HTMLElement>('.mist-canvas')
            ?? document
          );
          const validationErrors = collectVisibleValidationErrors(alertScope, execRoot);
          if (validationErrors.length > 0 && afterWizardSig && afterWizardSig === beforeWizardSig) {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            const joined = validationErrors.slice(0, 2).join('；');
            const statusMsg = `${uiText('当前步骤校验未通过：')}${joined}`;
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight', tip: `${uiText('请先处理：')}${joined}` },
              statusText: statusMsg,
              validationErrors,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
        }
        if (step.target.startsWith('nav.')) {
          if ((await verifyPostNavigation(step.target.slice(4).trim(), beforeClickNavView, step, i)) === 'cancelled') return;
          if (this.options.stepDelayMs > 0) {
            if (!(await this.waitForCanvasSettled(token, 3500))) return;
            if (!(await this.waitIfPaused(token))) return;
          }
        } else if (step.target === 'unsaved.discard' || authorizedUnsavedDiscard) {
          if (this.options.stepDelayMs > 0) {
            if (!(await this.delay(60, token))) return;
            if (!(await this.waitForCanvasSettled(token, 3500))) return;
            if (!(await this.waitIfPaused(token))) return;
          }
        } else {
          if (this.options.stepDelayMs > 0) {
            if (!(await this.waitFramesForUiCommit(token))) return;
          } else {
            await Promise.resolve();
            await Promise.resolve();
            if (this.isCancelled(token)) return;
          }
          const poppedUnsaved = !hadUnsavedBefore ? this.findUnsavedGuardDialog() : null;
          if (poppedUnsaved) {
            const outcome = await handleUnsavedGuardDialog(poppedUnsaved, step, i);
            if (outcome === 'cancelled' || outcome === 'stayed') return;
            if ((outcome === 'discarded' || outcome === 'confirmed') && this.options.stepDelayMs > 0) {
              if (!(await this.waitForCanvasSettled(token, 3500))) return;
              if (!(await this.waitIfPaused(token))) return;
            }
          } else {
            const routeChangedByClick = getCurrentRouteKey() !== beforeClickRouteKey;
            if (routeChangedByClick) {
              if (findPageDeniedNode()) {
                const deniedMsg = uiText('当前账号没有查看该页面的权限');
                this.emit({
                  status: 'error',
                  activeIndex: i,
                  currentStep: step,
                  statusText: deniedMsg,
                  errorMessage: deniedMsg,
                });
                return;
              }
              if (this.options.stepDelayMs > 0) {
                if (!(await this.waitForCanvasSettled(token, 3500))) return;
                if (!(await this.waitIfPaused(token))) return;
              }
            } else if (!(await this.delay(Math.min(this.options.stepDelayMs, 240), token))) {
              return;
            }
          }
        }
        continue;
      }

      if (action === 'fill' || action === 'select') {
        el.focus?.();
        if (!(await this.delay(Math.min(this.options.stepDelayMs, 260), token))) return;
        if (!(await this.waitIfPaused(token))) return;

        const customTrigger = findCustomDropdownTrigger(el);
        if (customTrigger) {
          if (
            isExplicitlySensitiveElement(el)
            || isExplicitlySensitiveElement(customTrigger)
            || step.requiresConfirm
            || step.action === 'confirm_gate'
          ) {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'confirm_gate', requiresConfirm: true },
              statusText: confirmStatusText(),
              safetyDowngraded: true,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          const result = await this.selectCustomButtonCombobox(customTrigger, step.value ?? '', token);
          if (result.outcome === 'cancelled' || this.isCancelled(token)) return;
          if (result.outcome === 'sensitive') {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            const itemLabel = (result.item.textContent ?? step.value ?? '').replace(/\s+/g, ' ').trim();
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: {
                ...step,
                action: 'confirm_gate',
                requiresConfirm: true,
                ...(itemLabel ? { tip: `${uiText('涉及敏感操作「')}${itemLabel}${uiText('」，请本人核对后点击确认')}` } : {}),
              },
              statusText: confirmStatusText(),
              safetyDowngraded: true,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          if (result.outcome === 'unavailable') {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight' },
              statusText: uiText('当前下拉不可编辑，请手动确认'),
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          if (result.outcome === 'ambiguous' || result.outcome === 'unmatched') {
            if (i === this.steps.length - 1) lastStepSafetyDowngraded = true;
            const promptText = formatUnmatchedSelectStatus(result.outcome, result.suggestions);
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight', tip: promptText },
              statusText: promptText,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          didFillOrSelect = true;
          if (!(await this.delay(this.options.stepDelayMs, token))) return;
          continue;
        }

        const radioGroup = findRadioGroupControl(el);
        if (radioGroup) {
          const match = matchRadioGroupOption(radioGroup, step.value ?? '');
          if (match.kind !== 'matched') {
            if (i === this.steps.length - 1) lastStepSafetyDowngraded = true;
            const promptText = formatUnmatchedSelectStatus(match.kind, match.suggestions);
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight', tip: promptText },
              statusText: promptText,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          if (
            isExplicitlySensitiveElement(el)
            || isExplicitlySensitiveElement(radioGroup)
            || isExplicitlySensitiveElement(match.item)
            || step.requiresConfirm
            || step.action === 'confirm_gate'
          ) {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'confirm_gate', requiresConfirm: true },
              statusText: confirmStatusText(),
              safetyDowngraded: true,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          applyRadioOptionElement(match.item);
          didFillOrSelect = true;
          if (!(await this.delay(this.options.stepDelayMs, token))) return;
          continue;
        }

        if (action === 'select') {
          const optionBtnGroup = findOptionButtonGroupControl(el);
          if (optionBtnGroup) {
            const candidates = buildOptionButtonCandidates(optionBtnGroup.buttons);
            const match = resolveSelectOptionMatch(candidates, step.value ?? '', 'exact-or-unique');
            if (match.kind !== 'matched') {
              if (i === this.steps.length - 1) lastStepSafetyDowngraded = true;
              const promptText = formatUnmatchedSelectStatus(match.kind, match.suggestions);
              this.emit({
                status: 'waiting_confirm',
                activeIndex: i,
                currentStep: { ...step, action: 'highlight', tip: promptText },
                statusText: promptText,
              });
              if (!(await this.waitForConfirmGate(token))) return;
              continue;
            }
            if (isControlUnavailable(match.item)) {
              if (i === this.steps.length - 1) {
                lastStepSafetyDowngraded = true;
              }
              this.emit({
                status: 'waiting_confirm',
                activeIndex: i,
                currentStep: { ...step, action: 'highlight' },
                statusText: uiText('当前选项不可操作，请手动确认'),
              });
              if (!(await this.waitForConfirmGate(token))) return;
              continue;
            }
            if (
              isExplicitlySensitiveElement(el)
              || isExplicitlySensitiveElement(optionBtnGroup.group)
              || isSensitiveElement(match.item)
              || isSubmitElement(match.item)
              || isProtectedModalOrWizardFooterPrimary(match.item)
              || step.requiresConfirm
              || step.action === 'confirm_gate'
            ) {
              if (i === this.steps.length - 1) {
                lastStepSafetyDowngraded = true;
              }
              this.emit({
                status: 'waiting_confirm',
                activeIndex: i,
                currentStep: { ...step, action: 'confirm_gate', requiresConfirm: true },
                statusText: confirmStatusText(),
                safetyDowngraded: true,
              });
              if (!(await this.waitForConfirmGate(token))) return;
              continue;
            }
            match.item.focus?.();
            if (!isOptionButtonSelected(match.item, optionBtnGroup.kind)) {
              match.item.click();
            }
            didFillOrSelect = true;
            if (!(await this.delay(this.options.stepDelayMs, token))) return;
            continue;
          }
        }

        const nativeControl = findNativeControl(el);
        const roleToggle = nativeControl ? null : findRoleToggleControl(el);
        if (roleToggle || (nativeControl instanceof HTMLInputElement && (nativeControl.type === 'checkbox' || nativeControl.type === 'radio'))) {
          const toggleTarget = roleToggle ?? nativeControl!;
          if (wouldClickToggle(toggleTarget, step.value ?? '') && (isSensitiveActionTarget(step, el) || isSensitiveElement(toggleTarget))) {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'confirm_gate', requiresConfirm: true },
              statusText: confirmStatusText(),
              safetyDowngraded: true,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          if (isControlUnavailable(el) || isControlUnavailable(toggleTarget)) {
            if (i === this.steps.length - 1) lastStepSafetyDowngraded = true;
            const reason = readUnavailableReason(toggleTarget, toggleTarget !== el ? el : null);
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight', ...(reason ? { tip: reason } : {}) },
              statusText: reason || uiText('当前选项不可修改，请手动确认'),
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          const ok = setReactControlValue(el, step.value ?? '');
          if (!ok) {
            this.emit({
              status: 'error',
              statusText: uiText('无法自动切换此选项，请手动确认'),
              errorMessage: `${uiText('无法自动切换此选项')}（${step.target}）`,
            });
            return;
          }
          didFillOrSelect = true;
          if (!(await this.delay(this.options.stepDelayMs, token))) return;
          continue;
        }

        if (action === 'select' && isDirectOptionButton(el)) {
          const directBtn = el as HTMLButtonElement;
          const kind = (directBtn.getAttribute('role') ?? '').toLowerCase() === 'tab' ? 'tablist' : 'segmented';
          if (isControlUnavailable(directBtn)) {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight' },
              statusText: uiText('当前选项不可操作，请手动确认'),
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          if (
            isSensitiveElement(directBtn)
            || isSubmitElement(directBtn)
            || isProtectedModalOrWizardFooterPrimary(directBtn)
            || step.requiresConfirm
            || step.action === 'confirm_gate'
          ) {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'confirm_gate', requiresConfirm: true },
              statusText: confirmStatusText(),
              safetyDowngraded: true,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          const rawTargetValue = (step.value ?? '').trim();
          const boolTarget = rawTargetValue ? parseBooleanValue(rawTargetValue) : null;
          const alreadySelected = isOptionButtonSelected(directBtn, kind);
          if (boolTarget === false) {
            if (kind === 'segmented' && alreadySelected) {
              directBtn.focus?.();
              directBtn.click();
              if (isOptionButtonSelected(directBtn, kind)) {
                if (i === this.steps.length - 1) {
                  lastStepSafetyDowngraded = true;
                }
                this.emit({
                  status: 'waiting_confirm',
                  activeIndex: i,
                  currentStep: { ...step, action: 'highlight' },
                  statusText: uiText('当前选项不可取消，请手动切换其他项'),
                });
                if (!(await this.waitForConfirmGate(token))) return;
                continue;
              }
            }
            didFillOrSelect = true;
            if (!(await this.delay(this.options.stepDelayMs, token))) return;
            continue;
          }
          const selfMatches = !rawTargetValue
            || boolTarget === true
            || resolveSelectOptionMatch(buildOptionButtonCandidates([directBtn]), rawTargetValue, 'exact-or-unique').kind === 'matched';
          if (!selfMatches) {
            if (i === this.steps.length - 1) lastStepSafetyDowngraded = true;
            const promptText = formatUnmatchedSelectStatus('unmatched', [readOptionButtonLabel(directBtn)]);
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight', tip: promptText },
              statusText: promptText,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          directBtn.focus?.();
          if (!alreadySelected) {
            directBtn.click();
          }
          didFillOrSelect = true;
          if (!(await this.delay(this.options.stepDelayMs, token))) return;
          continue;
        }
        if (nativeControl instanceof HTMLSelectElement) {
          if (
            isExplicitlySensitiveElement(el)
            || isExplicitlySensitiveElement(nativeControl)
            || step.requiresConfirm
            || step.action === 'confirm_gate'
          ) {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'confirm_gate', requiresConfirm: true },
              statusText: confirmStatusText(),
              safetyDowngraded: true,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          if (isControlUnavailable(nativeControl)) {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight' },
              statusText: uiText('当前下拉不可编辑，请手动确认'),
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          const rawTargetValue = step.value ?? '';
          const customOpt = rawTargetValue.trim()
            ? Array.from(nativeControl.options).find(isCustomSelectOption)
            : undefined;
          const match = resolveSelectOptionMatch(
            buildNativeSelectCandidates(nativeControl),
            rawTargetValue,
            customOpt ? 'strict' : 'fuzzy',
          );
          if (match.kind !== 'matched') {
            // OptionInput __custom__（其他（手动填写））支持：仅精确匹配预设，未命中或歧义时自动切换 __custom__ 并填入新挂载输入框
            if ((match.kind === 'unmatched' || match.kind === 'ambiguous') && customOpt) {
              nativeControl.focus?.();
              applyNativeSelectOption(nativeControl, customOpt);
              if (!(await this.waitFramesForUiCommit(token))) return;
              const optionHost = nativeControl.closest<HTMLElement>('.mist-col')
                ?? nativeControl.closest<HTMLElement>('.mist-field, .mist-form-row, [data-field]')
                ?? nativeControl.parentElement?.parentElement;
              const customField = optionHost?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
                'input:not([type="hidden"]):not([type="file"]):not([type="password"]), textarea',
              ) ?? null;
              if (customField && !isControlUnavailable(customField) && !isUnsupportedInputControl(customField)) {
                const customOk = await this.typeTextVisibly(customField, rawTargetValue, token);
                if (this.isCancelled(token)) return;
                if (customOk) {
                  didFillOrSelect = true;
                  if (!(await this.delay(this.options.stepDelayMs, token))) return;
                  continue;
                }
              }
            }
            if (i === this.steps.length - 1) lastStepSafetyDowngraded = true;
            const promptText = formatUnmatchedSelectStatus(match.kind, match.suggestions);
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight', tip: promptText },
              statusText: promptText,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          nativeControl.focus?.();
          applyNativeSelectOption(nativeControl, match.item);
          didFillOrSelect = true;
          if (!(await this.delay(this.options.stepDelayMs, token))) return;
          continue;
        }

        const comboboxInput = isInputCombobox(el)
          ? el
          : (nativeControl && isInputCombobox(nativeControl) ? nativeControl : null);
        if (comboboxInput) {
          if (
            isExplicitlySensitiveElement(el)
            || isExplicitlySensitiveElement(comboboxInput)
            || isUnsupportedInputControl(comboboxInput)
            || step.requiresConfirm
            || step.action === 'confirm_gate'
          ) {
            if (i === this.steps.length - 1) {
              lastStepSafetyDowngraded = true;
            }
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'confirm_gate', requiresConfirm: true },
              statusText: confirmStatusText(),
              safetyDowngraded: true,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          const result = await this.fillInputCombobox(comboboxInput, step.value ?? '', token, action);
          if (result.outcome === 'cancelled' || this.isCancelled(token)) return;
          if (result.outcome === 'ambiguous' || result.outcome === 'unmatched') {
            if (i === this.steps.length - 1) lastStepSafetyDowngraded = true;
            const promptText = formatUnmatchedSelectStatus(result.outcome, result.suggestions);
            this.emit({
              status: 'waiting_confirm',
              activeIndex: i,
              currentStep: { ...step, action: 'highlight', tip: promptText },
              statusText: promptText,
            });
            if (!(await this.waitForConfirmGate(token))) return;
            continue;
          }
          if (result.outcome === 'failed') {
            this.emit({
              status: 'error',
              statusText: uiText('无法自动填写此项，请手动输入'),
              errorMessage: `${uiText('无法自动填写此项')}（${step.target}）`,
            });
            return;
          }
          didFillOrSelect = true;
          if (!(await this.delay(this.options.stepDelayMs, token))) return;
          continue;
        }

        if (
          isExplicitlySensitiveElement(el)
          || isExplicitlySensitiveElement(nativeControl)
          || step.requiresConfirm
          || step.action === 'confirm_gate'
        ) {
          if (i === this.steps.length - 1) {
            lastStepSafetyDowngraded = true;
          }
          this.emit({
            status: 'waiting_confirm',
            activeIndex: i,
            currentStep: { ...step, action: 'confirm_gate', requiresConfirm: true },
            statusText: confirmStatusText(),
            safetyDowngraded: true,
          });
          if (!(await this.waitForConfirmGate(token))) return;
          continue;
        }

        if (isControlUnavailable(el) || (nativeControl && isControlUnavailable(nativeControl))) {
          if (i === this.steps.length - 1) lastStepSafetyDowngraded = true;
          const targetControl = nativeControl ?? el;
          const isReadOnlyControl = (targetControl as HTMLInputElement).readOnly === true || targetControl.getAttribute('aria-readonly') === 'true';
          const reason = readUnavailableReason(targetControl, el !== targetControl ? el : null)
            || (isReadOnlyControl ? uiText('该字段为只读字段，不可直接修改') : uiText('当前字段不可编辑，请手动核对'));
          this.emit({
            status: 'waiting_confirm',
            activeIndex: i,
            currentStep: { ...step, action: 'highlight', tip: reason },
            statusText: reason,
          });
          if (!(await this.waitForConfirmGate(token))) return;
          continue;
        }

        let ok = false;
        try {
          ok = await this.typeTextVisibly(el, step.value ?? '', token);
        } catch {
          ok = false;
        }
        if (this.isCancelled(token)) return;
        if (!ok) {
          const inputType = nativeControl instanceof HTMLInputElement ? (nativeControl.type || '').toLowerCase() : '';
          const isTemporal = ['date', 'time', 'datetime-local', 'month'].includes(inputType);
          const isNumber = nativeControl instanceof HTMLInputElement && isNumericInputControl(nativeControl);
          const fillErrText = isTemporal
            ? uiText('日期或时间格式无效，请手动输入')
            : isNumber
              ? uiText('数字格式无效，请核对后手动输入')
              : uiText('无法自动填写此项，请手动输入');
          this.emit({
            status: 'error',
            statusText: fillErrText,
            errorMessage: `${fillErrText}（${step.target}）`,
          });
          return;
        }
        didFillOrSelect = true;
        if (!(await this.delay(this.options.stepDelayMs, token))) return;
        continue;
      }
    }

    if (!this.isCancelled(token)) {
      const lastStep = this.steps[this.steps.length - 1] ?? null;
      const shouldContinueAfterMount = Boolean(
        !isPureMultiPageTour
        && !lastStepSafetyDowngraded
        && (
          rescuedBenignOpenerLastStep
          || (
            lastStep?.continueAfterMount
            && !lastStep.requiresConfirm
            && lastStep.action !== 'confirm_gate'
          )
        ),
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
