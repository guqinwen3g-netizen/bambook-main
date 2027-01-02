import type { MistState, MistTarget } from '../../../../server/src/shared/mistWorkspace';
import { canOpenMistView } from '../routeAccess';
import type { View } from '../../../../types';
import { collectHiddenTextTokens, isRiskSourceHidden, replaceHiddenCounterpartyNames } from './riskPrivacy';
import { hiddenSideContactData, messageTouchesHiddenSide } from '../pages/ConfirmationEmailPicker';

const ADMIN_GOVERNANCE_ENTITY_TYPES = new Set(['workspace', 'teamScope', 'settings', 'company', 'seal', 'hr', 'department', 'role', 'user', 'admin']);
const ADMIN_GOVERNANCE_EVENT_RE = /^(?:启用|停用|修改)印章|管理业务线|调整小组「|成员交接：|更新公司资料|配置审批资格|新增成员|停用成员|启用成员/;
export function isAdminGovernanceEvent(event: { entityType?: string; text?: string }): boolean {
  return ADMIN_GOVERNANCE_ENTITY_TYPES.has(event.entityType || '') || ADMIN_GOVERNANCE_EVENT_RE.test(event.text || '');
}

export type WorkspaceEventRow = MistState['events'][number];

export type EventVisibilityContext = {
  state: MistState | null | undefined;
  hiddenKeys: ReadonlySet<string>;
  canAccessView?: (view: View) => boolean;
  hasPermission: (permission: string) => boolean;
  hasRole?: (...roles: string[]) => boolean;
  platformOperator?: boolean;
  platformCompany?: boolean;
  manageableTaskIds?: ReadonlySet<string>;
  canAI?: boolean;
};

export type EventAccessMeta = {
  target?: MistTarget;
  hiddenKey?: string;
  blocked?: boolean;
  governance?: boolean;
};

export function canSeeWorkspaceGovernanceEvents(ctx: Pick<EventVisibilityContext, 'hasPermission' | 'hasRole'>): boolean {
  return ctx.hasPermission('users:admin') || Boolean(ctx.hasRole?.('owner', 'admin'));
}

export function workspaceEventAccessMeta(
  event: { entityType?: string; entityId?: string },
  ctx: EventVisibilityContext,
): EventAccessMeta {
  const { state, hiddenKeys, hasPermission } = ctx;
  const canReadCustomers = hasPermission('relations:read');
  const canReadSuppliers = hasPermission('suppliers:read');
  const canReadCost = hasPermission('sensitive:cost') || hasPermission('pricing:read') || hasPermission('pricing:admin') || hasPermission('reports:admin') || hasPermission('quotations:approve');
  const canReadBomCost = hasPermission('sensitive:cost') || hasPermission('bom:write') || hasPermission('bom:admin') || hasPermission('reports:admin');
  const canReadFabricCost = hasPermission('sensitive:cost') || hasPermission('pricing:admin');
  const canReadProfit = hasPermission('sensitive:profit');
  const claimsHidden = hiddenKeys.has('claims') || !hasPermission('aftersales:read');
  const canAI = ctx.canAI ?? (hasPermission('ai:chat') && !ctx.platformOperator && !ctx.platformCompany);

  switch (event.entityType) {
    case 'order':
      return { target: { view: 'orders/detail', id: event.entityId }, hiddenKey: 'orders', blocked: !hasPermission('orders:read') };
    case 'orderFunding':
      return {
        target: { view: 'payment-vouchers', id: event.entityId },
        hiddenKey: 'funding',
        blocked: !hasPermission('finance:read') || !hasPermission('invoices:read') || !hasPermission('vouchers:read'),
      };
    case 'production':
      return { target: { view: 'production-board', id: event.entityId }, hiddenKey: 'production', blocked: !hasPermission('production:read') };
    case 'procurement':
    case 'purchase':
    case 'rfq':
      return { target: { view: 'procurement', id: event.entityId }, hiddenKey: 'procurement', blocked: !hasPermission('procurement:read') };
    case 'qc':
      return { target: { view: 'qc-workbench', id: event.entityId }, hiddenKey: 'qc', blocked: !hasPermission('qc:read') };
    case 'development':
    case 'product':
    case 'fabric':
      return { target: { view: 'development/detail', id: event.entityId }, hiddenKey: 'products', blocked: !hasPermission('products:read') };
    case 'sample':
    case 'sampleRequest':
      return { target: { view: 'samples', id: event.entityId }, hiddenKey: 'products', blocked: !hasPermission('products:read') };
    case 'shipment':
    case 'packing':
    case 'shippingPlan':
      return { target: { view: 'shipments', id: event.entityId }, hiddenKey: 'shipments', blocked: !hasPermission('shipments:read') };
    case 'customs':
    case 'letterOfCredit':
      return { target: { view: 'customs', id: event.entityId }, hiddenKey: 'customs', blocked: !hasPermission('customs:read') };
    case 'document':
      return { target: { view: 'document-center', id: event.entityId }, hiddenKey: 'customs', blocked: !hasPermission('customs:read') };
    case 'inventory':
    case 'stock':
      return { target: { view: 'inventory', id: event.entityId }, hiddenKey: 'inventory', blocked: !hasPermission('inventory:read') };
    case 'invoice':
    case 'customerStatement':
      return { target: { view: 'invoices', id: event.entityId }, hiddenKey: 'receivables', blocked: !hasPermission('invoices:read') };
    case 'finance':
    case 'receipt':
      return {
        target: { view: 'payment-vouchers', id: event.entityId },
        hiddenKey: 'receipts',
        blocked: !hasPermission('invoices:read') || !hasPermission('vouchers:read'),
      };
    case 'payment':
      return {
        target: { view: 'payment-vouchers', id: event.entityId },
        hiddenKey: 'payments',
        blocked: !hasPermission('vouchers:read'),
      };
    case 'bankAccount':
      return {
        target: { view: 'payment-vouchers', id: event.entityId },
        hiddenKey: 'bankAccounts',
        blocked: !hasPermission('vouchers:write'),
      };
    case 'fx':
      return {
        target: { view: 'payment-vouchers', id: event.entityId },
        hiddenKey: 'treasury',
        blocked: !hasPermission('vouchers:read'),
      };
    case 'payable':
      return {
        target: { view: 'payment-vouchers', id: event.entityId, section: 'payables' },
        hiddenKey: 'payables',
        blocked: !hasPermission('invoices:read') || !hasPermission('vouchers:read'),
      };
    case 'rebate':
      return {
        target: { view: 'customs', id: event.entityId },
        hiddenKey: 'exportRebate',
        blocked: !hasPermission('tax:read'),
      };
    case 'cost':
      return {
        target: { view: 'orders', id: event.entityId },
        hiddenKey: 'orderCosts',
        blocked: !hasPermission('invoices:read') || !hasPermission('vouchers:read') || !canReadCost,
      };
    case 'bom':
      return { target: { view: 'bom', id: event.entityId }, hiddenKey: 'bom', blocked: !hasPermission('bom:read') || !canReadBomCost };
    case 'pricing':
      return { target: { view: 'pricing', id: event.entityId }, hiddenKey: 'pricing', blocked: !hasPermission('pricing:read') || !canReadFabricCost || !canReadProfit };
    case 'claim':
    case 'credit':
      return { target: { view: 'claims', id: event.entityId }, hiddenKey: 'claims', blocked: claimsHidden };
    case 'risk': {
      const riskRow = event.entityId ? (state?.platform?.risks || []).find(r => r.id === event.entityId) : undefined;
      const riskHidden = riskRow
        ? isRiskSourceHidden(state, riskRow.source, { canReadCustomers, canReadSuppliers }, riskRow.signalKey)
        : (Boolean(event.entityId && isRiskSourceHidden(state, undefined, { canReadCustomers, canReadSuppliers }, event.entityId)) || !canReadCustomers || !canReadSuppliers);
      return {
        target: { view: 'risks', id: event.entityId },
        hiddenKey: 'risks',
        blocked: !hasPermission('risk:read') || riskHidden,
      };
    }
    case 'customer':
      return { target: { view: 'relations', id: event.entityId }, hiddenKey: 'relations', blocked: !canReadCustomers };
    case 'crm':
      return { target: { view: 'crm', id: event.entityId }, hiddenKey: 'crm', blocked: !canReadCustomers || !hasPermission('crm:read') };
    case 'supplier':
      return { target: { view: 'suppliers', id: event.entityId }, hiddenKey: 'suppliers', blocked: !canReadSuppliers };
    case 'relation':
    case 'market.relation': {
      const rel = event.entityId ? (state?.market?.relations || []).find(r => r.id === event.entityId) : undefined;
      const isSup = Boolean(rel && (rel.supplierId || rel.category === 'Supplier'));
      const isCust = Boolean(rel && (rel.customerId || rel.category === 'Customer'));
      const isSupOnly = isSup && !isCust;
      const blocked = !rel
        ? (!canReadCustomers || !canReadSuppliers)
        : isSupOnly
          ? !canReadSuppliers
          : isCust && !isSup
            ? !canReadCustomers
            : (!canReadCustomers && !canReadSuppliers);
      return {
        target: { view: isSupOnly ? 'suppliers' : 'relations', id: event.entityId },
        hiddenKey: isSupOnly ? 'suppliers' : 'relations',
        blocked,
      };
    }
    case 'quotation':
      return { target: { view: 'quotations', id: event.entityId }, hiddenKey: 'quotations', blocked: !hasPermission('quotations:read') };
    case 'campaign':
      return { target: { view: 'marketing', id: event.entityId }, hiddenKey: 'marketing', blocked: !hasPermission('marketing:read') };
    case 'lead':
    case 'lookbook':
      return { target: { view: 'marketing', id: event.entityId }, hiddenKey: 'marketing', blocked: !hasPermission('marketing:read') || !canReadCustomers };
    case 'season':
    case 'trend':
    case 'show':
      return { target: { view: 'seasons', id: event.entityId }, hiddenKey: 'seasons', blocked: !hasPermission('seasons:read') };
    case 'email': {
      if (!hasPermission('emails:read')) {
        return { target: { view: 'emails', id: event.entityId }, hiddenKey: 'email', blocked: true };
      }
      if (!canReadCustomers || !canReadSuppliers) {
        const hiddenSide = hiddenSideContactData(state, canReadCustomers, canReadSuppliers);
        const msg = event.entityId ? (state?.email?.messages || []).find(m => m.id === event.entityId) : undefined;
        if (msg) {
          if (messageTouchesHiddenSide(state, msg, canReadCustomers, canReadSuppliers, hiddenSide)) {
            return { target: { view: 'emails', id: event.entityId }, hiddenKey: 'email', blocked: true };
          }
        } else {
          const isKnownAccountOrTemplate = Boolean(
            event.entityId && (
              (state?.email?.accounts || []).some(a => a.id === event.entityId)
              || (state?.email?.templates || []).some(t => t.id === event.entityId)
            ),
          );
          if (!isKnownAccountOrTemplate) {
            return { target: { view: 'emails', id: event.entityId }, hiddenKey: 'email', blocked: true };
          }
        }
      }
      return { target: { view: 'emails', id: event.entityId }, hiddenKey: 'email', blocked: false };
    }
    case 'employee':
      return { target: { view: 'hr', id: event.entityId }, hiddenKey: 'employees', blocked: !hasPermission('hr:read') };
    case 'assistant':
      return { target: { view: 'assistant', id: event.entityId }, hiddenKey: 'assistant', blocked: !canAI };
    case 'approval': {
      const rawId = typeof event.entityId === 'string' ? event.entityId : '';
      const sep = rawId.indexOf(':');
      const kind = sep > 0 ? rawId.slice(0, sep) : '';
      const refId = sep > 0 ? rawId.slice(sep + 1) : '';
      if (kind === 'order') return { target: { view: 'approvals', id: event.entityId }, hiddenKey: 'orders', blocked: !hasPermission('orders:read') };
      if (kind === 'quotation') return { target: { view: 'approvals', id: event.entityId }, hiddenKey: 'quotations', blocked: !hasPermission('quotations:read') };
      if (kind === 'procurement' || kind === 'purchase') return { target: { view: 'approvals', id: event.entityId }, hiddenKey: 'procurement', blocked: !hasPermission('procurement:read') };
      if (kind === 'payment' || kind === 'paymentRequest' || kind === 'payable') return { target: { view: 'approvals', id: event.entityId }, hiddenKey: 'payables', blocked: !hasPermission('invoices:read') || !hasPermission('vouchers:read') };
      if (kind === 'claim' || kind === 'credit') return { target: { view: 'approvals', id: event.entityId }, hiddenKey: 'claims', blocked: claimsHidden };
      if (kind === 'customer') return { target: { view: 'approvals', id: event.entityId }, hiddenKey: 'relations', blocked: !canReadCustomers };
      if (kind === 'supplier') return { target: { view: 'approvals', id: event.entityId }, hiddenKey: 'suppliers', blocked: !canReadSuppliers };
      if (kind === 'risk') {
        const riskRow = refId ? (state?.platform?.risks || []).find(r => r.id === refId) : undefined;
        const riskHidden = riskRow
          ? isRiskSourceHidden(state, riskRow.source, { canReadCustomers, canReadSuppliers }, riskRow.signalKey)
          : (Boolean(refId && isRiskSourceHidden(state, undefined, { canReadCustomers, canReadSuppliers }, refId)) || !canReadCustomers || !canReadSuppliers);
        return { target: { view: 'approvals', id: event.entityId }, hiddenKey: 'risks', blocked: !hasPermission('risk:read') || riskHidden };
      }
      return { target: { view: 'approvals', id: event.entityId }, blocked: hiddenKeys.size > 0 || !canReadCustomers || !canReadSuppliers };
    }
    case 'reportSchedule':
      return { target: { view: 'reports', id: event.entityId }, hiddenKey: 'reportSchedules', blocked: !hasPermission('reports:read') };
    case 'task':
      return {
        blocked: !ctx.manageableTaskIds || !event.entityId || !ctx.manageableTaskIds.has(event.entityId),
      };
    case 'workspace':
    case 'teamScope':
    case 'settings':
    case 'company':
    case 'seal':
    case 'hr':
    case 'department':
    case 'role':
    case 'user':
    case 'admin':
      return { governance: true };
    default:
      return { blocked: true };
  }
}

export function isWorkspaceEventVisible(
  event: WorkspaceEventRow,
  ctx: EventVisibilityContext,
): boolean {
  const canSeeGovernance = canSeeWorkspaceGovernanceEvents(ctx);
  if (!canSeeGovernance && isAdminGovernanceEvent(event)) return false;
  const meta = workspaceEventAccessMeta(event, ctx);
  if (meta.governance) return canSeeGovernance;
  if (meta.blocked) return false;
  if (meta.hiddenKey && ctx.hiddenKeys.has(meta.hiddenKey)) return false;
  if (!meta.target) return true;
  return canOpenMistView(
    meta.target,
    {
      canAccessView: view => !ctx.canAccessView || ctx.canAccessView(view),
      platformOperator: Boolean(ctx.platformOperator),
      platformCompany: Boolean(ctx.platformCompany),
      hasPermission: ctx.hasPermission,
    },
    false,
  );
}

/** 过滤并脱敏工作区事件流：无权对象或未知事件类型默认隐藏（fail-closed），自由文本中的隐藏客商名、联系人邮箱与供应商地点统一脱敏。 */
export function visibleWorkspaceEvents(
  events: readonly WorkspaceEventRow[] | null | undefined,
  ctx: EventVisibilityContext,
): WorkspaceEventRow[] {
  if (!events?.length) return [];
  const canReadCustomers = ctx.hasPermission('relations:read');
  const canReadSuppliers = ctx.hasPermission('suppliers:read');
  const hiddenContactTerms = hiddenSideContactData(ctx.state, canReadCustomers, canReadSuppliers).hiddenTerms;
  const hiddenNames = collectHiddenTextTokens(ctx.state, { canReadCustomers, canReadSuppliers }, hiddenContactTerms);
  const out: WorkspaceEventRow[] = [];
  for (const event of events) {
    if (!isWorkspaceEventVisible(event, ctx)) continue;
    const maskedText = hiddenNames.length ? replaceHiddenCounterpartyNames(event.text, hiddenNames) : event.text;
    out.push(maskedText === event.text ? event : { ...event, text: maskedText });
  }
  return out;
}

export type EntityEventVisibility = {
  canReadCustomers: boolean;
  canReadSuppliers: boolean;
};

/** 详情页单实体时间线统一脱敏与过滤入口：按实体匹配规则过滤后，统一对自由文本中的隐藏客户/供应商名称、联系人邮箱与供应商地点脱敏。 */
export function visibleEntityEvents(
  state: MistState | null | undefined,
  matcher: (event: WorkspaceEventRow) => boolean,
  vis: EntityEventVisibility,
): WorkspaceEventRow[] {
  const events = state?.events;
  if (!events?.length) return [];
  const hiddenContactTerms = hiddenSideContactData(state, vis.canReadCustomers, vis.canReadSuppliers).hiddenTerms;
  const hiddenNames = collectHiddenTextTokens(state, vis, hiddenContactTerms);
  const out: WorkspaceEventRow[] = [];
  for (const event of events) {
    if (!matcher(event)) continue;
    const maskedText = hiddenNames.length ? replaceHiddenCounterpartyNames(event.text, hiddenNames) : event.text;
    out.push(maskedText === event.text ? event : { ...event, text: maskedText });
  }
  return out;
}
