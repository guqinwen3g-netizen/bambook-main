/** Read-only /assistant 响应结构与来源身份校验（抽屉与完整版共用，防止前后端来源映射漂移）。 */

export type AssistantResponseSource = {
  id: string;
  label: string;
  view: string;
  entityId: string;
};

export type AssistantGuideStep = {
  target: string;
  title: string;
  tip: string;
};

export type AssistantResponsePayload = {
  mode: 'read_only';
  text: string;
  revision: number;
  sources: AssistantResponseSource[];
  truncated?: boolean;
  guideSteps?: AssistantGuideStep[];
};

const GUIDE_TARGET_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const MAX_GUIDE_STEPS = 6;

const VIEW_ALLOWED_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  'orders/detail': ['orders', 'internalDeliveries'],
  invoices: ['invoices'],
  risks: ['risks'],
  claims: ['claims'],
  crm: ['customers'],
  quotations: ['quotations'],
  procurement: ['purchases'],
  'production-board': ['productions'],
  samples: ['samples'],
  shipments: ['shipments'],
  'payment-vouchers': ['payableBills', 'paymentRequests', 'receipts'],
  'development/detail': ['developments'],
  emails: ['emails'],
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
  if (!title || title.length > 40) return false;
  if (!tip || tip.length > 120) return false;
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
    if (seen.has(target)) continue;
    seen.add(target);
    steps.push({ target, title: step.title.trim(), tip: step.tip.trim() });
  }
  return steps;
}
