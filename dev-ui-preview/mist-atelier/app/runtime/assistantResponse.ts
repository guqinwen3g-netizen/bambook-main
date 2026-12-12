/** Read-only /assistant 响应结构与来源身份校验（抽屉与完整版共用，防止前后端来源映射漂移）。 */

export type AssistantResponseSource = {
  id: string;
  label: string;
  view: string;
  entityId: string;
};

export type AssistantResponsePayload = {
  mode: 'read_only';
  text: string;
  revision: number;
  sources: AssistantResponseSource[];
  truncated?: boolean;
};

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

export function isValidAssistantResult(
  result: unknown,
  requestedSourceIds: readonly string[],
): result is AssistantResponsePayload {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
  const payload = result as Record<string, unknown>;
  return (
    payload.mode === 'read_only'
    && typeof payload.text === 'string'
    && payload.text.trim().length > 0
    && Number.isSafeInteger(payload.revision)
    && Array.isArray(payload.sources)
    && payload.sources.every(source => isValidAssistantSource(source, requestedSourceIds))
  );
}
