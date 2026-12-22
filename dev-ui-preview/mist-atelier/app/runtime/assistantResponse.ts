/** Read-only /assistant 响应结构与来源身份校验（抽屉与完整版共用，防止前后端来源映射漂移）。 */

export type AssistantResponseSource = {
  id: string;
  label: string;
  view: string;
  entityId: string;
};

export type AssistantGuideAction =
  | 'highlight'
  | 'navigate'
  | 'click'
  | 'fill'
  | 'select'
  | 'confirm_gate';

export type AssistantGuideStep = {
  target: string;
  title: string;
  tip: string;
  view?: string;
  inModal?: boolean;
  action?: AssistantGuideAction;
  value?: string;
  requiresConfirm?: boolean;
  continueAfterMount?: boolean;
};

export type AssistantResponsePayload = {
  mode: 'read_only';
  text: string;
  revision: number;
  sources: AssistantResponseSource[];
  truncated?: boolean;
  guideSteps?: AssistantGuideStep[];
};

export const GUIDE_TARGET_KEY_RE = /^(?:field:[a-z0-9\u4e00-\u9fff._-]{1,64}(?:#\d{1,3})?|[a-z0-9][a-z0-9._-]{0,79})$/i;
const GUIDE_VIEW_RE = /^[a-z0-9/_:-]{1,80}$/i;
const DISALLOWED_GUIDE_TARGET_RE = /(?:^|\.)(?:manual|empty-manual|ask|assistant|help)(?:$|\.)/i;
const ALLOWED_BUSINESS_GUIDE_KEYS = new Set(['order-source.manual']);
const ALLOWED_GUIDE_ACTIONS = new Set<AssistantGuideAction>([
  'highlight',
  'navigate',
  'click',
  'fill',
  'select',
  'confirm_gate',
]);
const MAX_GUIDE_STEPS = 10;
const MAX_GUIDE_STEP_VALUE_LENGTH = 200;
const MAX_GUIDE_FILL_VALUE_LENGTH = 4000;
const MAX_GUIDE_TITLE_LENGTH = 40;
const MAX_GUIDE_TIP_LENGTH = 120;
const GUIDE_FENCE_KEYWORD = 'bambook-guide';
const GUIDE_FENCE_START_RE = /(?<!`)`{3,}[ \t]{0,16}bambook-guide(?=[ \t]*(?:\r?\n|$))/i;

function trailingGuideFenceHoldLength(text: string): number {
  const trailingTicks = text.match(/`{1,2}$/);
  if (trailingTicks && !text.endsWith('```')) {
    return trailingTicks[0].length;
  }
  const tailMatch = text.match(/`{3,}[ \t]{0,16}([a-z-]*)[ \t]*$/i);
  if (tailMatch) {
    const after = tailMatch[1].toLowerCase();
    if (
      (after.length < GUIDE_FENCE_KEYWORD.length && GUIDE_FENCE_KEYWORD.startsWith(after))
      || after === GUIDE_FENCE_KEYWORD
    ) {
      return tailMatch[0].length;
    }
  }
  return 0;
}

/**
 * 流式 SSE 缓冲过滤器：跨 chunk 精准识别并截断 ```bambook-guide 代码块，防止前端闪烁裸 JSON。
 */
export function createGuideBlockDeltaFilter(onDelta: (chunk: string) => void) {
  let pending = '';
  let suppressed = false;

  const push = (chunk: string) => {
    if (suppressed || !chunk) return;
    const buf = pending + chunk;
    const fenceMatch = GUIDE_FENCE_START_RE.exec(buf);
    if (fenceMatch) {
      const afterFence = buf.slice(fenceMatch.index + fenceMatch[0].length);
      if (/^[ \t]*\r?\n/.test(afterFence)) {
        const before = buf.slice(0, fenceMatch.index).replace(/\n+$/, '');
        if (before) onDelta(before);
        pending = '';
        suppressed = true;
        return;
      }
    }

    const hold = trailingGuideFenceHoldLength(buf);
    if (hold > 0) {
      const splitAt = buf.length - hold;
      const safe = buf.slice(0, splitAt).replace(/\n+$/, '');
      if (safe) onDelta(safe);
      pending = buf.slice(safe.length);
    } else {
      onDelta(buf);
      pending = '';
    }
  };

  const flush = () => {
    if (!suppressed && pending) {
      const fenceMatch = GUIDE_FENCE_START_RE.exec(pending);
      if (fenceMatch) {
        const before = pending.slice(0, fenceMatch.index).replace(/\n+$/, '');
        if (before) onDelta(before);
        suppressed = true;
      } else {
        onDelta(pending);
      }
      pending = '';
    }
  };

  return { push, flush };
}

function normalizeGuideCopy(raw: string, maxLen: number): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

export function hasExecutableGuideActions(
  steps?: readonly Pick<AssistantGuideStep, 'action'>[],
): boolean {
  return Boolean(
    steps?.some(step => Boolean(step.action && step.action !== 'highlight')),
  );
}

export function isDisallowedAssistantGuideTarget(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (!normalized || ALLOWED_BUSINESS_GUIDE_KEYS.has(normalized)) return false;
  return DISALLOWED_GUIDE_TARGET_RE.test(normalized);
}

export const VIEW_ALLOWED_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  'orders/detail': ['orders', 'internalDeliveries'],
  invoices: ['invoices'],
  risks: ['risks'],
  claims: ['claims'],
  crm: ['customers'],
  quotations: ['quotations'],
  procurement: ['purchases'],
  'production-board': ['productions'],
  samples: ['samples'],
  shipments: ['shipments', 'shippingPlans'],
  'payment-vouchers': ['payableBills', 'paymentRequests', 'receipts', 'bankAccounts'],
  'development/detail': ['developments'],
  emails: ['emails'],
  suppliers: ['suppliers'],
  products: ['products'],
  'qc-workbench': ['qcTasks'],
  inventory: ['stock'],
  pricing: ['fabricCostStandards'],
  customs: ['customs', 'exportRebate'],
  bom: ['boms'],
  approvals: ['pendingReviews'],
  cockpit: ['tasks'],
  'document-center': ['documents'],
  calendar: ['calendar'],
};

export function isValidAssistantSource(
  source: unknown,
  requestedSourceIds: readonly string[],
): source is AssistantResponseSource {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return false;
  const item = source as Record<string, unknown>;
  if (
    typeof item.id !== 'string' || !item.id.trim()
    || typeof item.label !== 'string'
    || typeof item.entityId !== 'string' || !item.entityId.trim()
    || typeof item.view !== 'string'
  ) {
    return false;
  }
  if (requestedSourceIds.length > 0 && !requestedSourceIds.includes(item.id)) return false;
  const prefixes = VIEW_ALLOWED_PREFIXES[item.view];
  if (!prefixes) return false;
  const colon = item.id.indexOf(':');
  if (colon <= 0) return false;
  const prefix = item.id.slice(0, colon);
  const rawId = item.id.slice(colon + 1);
  if (!rawId || !prefixes.includes(prefix)) return false;
  // internalDeliveries 跳回上级订单详情，其 entityId 为 orderId，id 为 internalDeliveries:<deliveryId>。
  if (prefix === 'internalDeliveries') return item.view === 'orders/detail';
  return rawId === item.entityId;
}

export function isValidAssistantGuideStep(step: unknown): step is AssistantGuideStep {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return false;
  const item = step as Record<string, unknown>;
  if (typeof item.target !== 'string' || !GUIDE_TARGET_KEY_RE.test(item.target.trim())) return false;
  if (typeof item.title !== 'string') return false;
  if (typeof item.tip !== 'string') return false;
  const title = item.title.trim();
  const tip = item.tip.trim();
  if (!title || !tip) return false;
  if (item.view !== undefined && (typeof item.view !== 'string' || !GUIDE_VIEW_RE.test(item.view.trim()))) return false;
  if (item.inModal !== undefined && typeof item.inModal !== 'boolean') return false;
  if (item.action !== undefined && (typeof item.action !== 'string' || !ALLOWED_GUIDE_ACTIONS.has(item.action.trim() as AssistantGuideAction))) return false;
  const action = typeof item.action === 'string' ? item.action.trim() : '';
  const maxValLen = action === 'fill' ? MAX_GUIDE_FILL_VALUE_LENGTH : MAX_GUIDE_STEP_VALUE_LENGTH;
  if (item.value !== undefined && (typeof item.value !== 'string' || item.value.length > maxValLen)) return false;
  if (item.requiresConfirm !== undefined && typeof item.requiresConfirm !== 'boolean') return false;
  if (item.continueAfterMount !== undefined && typeof item.continueAfterMount !== 'boolean') return false;
  return true;
}

export function isValidAssistantResult(
  result: unknown,
  requestedSourceIds: readonly string[],
): result is AssistantResponsePayload {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
  const payload = result as Record<string, unknown>;
  const validGuideSteps =
    payload.guideSteps === undefined
    || (
      Array.isArray(payload.guideSteps)
      && payload.guideSteps.length <= MAX_GUIDE_STEPS
      && payload.guideSteps.every(isValidAssistantGuideStep)
    );
  return (
    payload.mode === 'read_only'
    && typeof payload.text === 'string'
    && payload.text.trim().length > 0
    && Number.isSafeInteger(payload.revision)
    && Array.isArray(payload.sources)
    && payload.sources.every(source => isValidAssistantSource(source, requestedSourceIds))
    && validGuideSteps
  );
}

export function parseAssistantGuideSteps(payload: Pick<AssistantResponsePayload, 'guideSteps'>): AssistantGuideStep[] {
  if (!Array.isArray(payload.guideSteps)) return [];
  const seen = new Set<string>();
  const steps: AssistantGuideStep[] = [];
  for (const step of payload.guideSteps) {
    if (steps.length >= MAX_GUIDE_STEPS) break;
    if (!isValidAssistantGuideStep(step)) continue;
    const target = step.target.trim();
    if (isDisallowedAssistantGuideTarget(target)) continue;
    const rawView = typeof step.view === 'string' ? step.view.trim() : '';
    const rawAction = typeof step.action === 'string' ? (step.action.trim() as AssistantGuideAction) : undefined;
    const action = rawAction && ALLOWED_GUIDE_ACTIONS.has(rawAction) ? rawAction : undefined;
    const maxValLen = action === 'fill' ? MAX_GUIDE_FILL_VALUE_LENGTH : MAX_GUIDE_STEP_VALUE_LENGTH;
    const value = typeof step.value === 'string' ? step.value.trim().slice(0, maxValLen) : '';
    const isExecutable = Boolean(step.requiresConfirm === true || (action && action !== 'highlight'));
    const isRepeatableClick = action === 'click' && step.requiresConfirm !== true && !value;
    if (!isRepeatableClick) {
      const dedupeKey = isExecutable
        ? `${rawView}|${action ?? ''}|${target}|${value}`
        : target;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
    }
    const title = normalizeGuideCopy(step.title, MAX_GUIDE_TITLE_LENGTH);
    const tip = normalizeGuideCopy(step.tip, MAX_GUIDE_TIP_LENGTH);
    if (!title || !tip) continue;
    const continueAfterMount = step.continueAfterMount === true
      && step.requiresConfirm !== true
      && action !== 'confirm_gate';
    steps.push({
      target,
      title,
      tip,
      ...(rawView && GUIDE_VIEW_RE.test(rawView) ? { view: rawView } : {}),
      ...(step.inModal === true ? { inModal: true } : {}),
      ...(action ? { action } : {}),
      ...(value ? { value } : {}),
      ...(step.requiresConfirm === true ? { requiresConfirm: true } : {}),
      ...(continueAfterMount ? { continueAfterMount: true } : {}),
    });
  }
  return steps;
}
