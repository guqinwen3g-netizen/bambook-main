import { httpStatusOfCode } from '../shared/errorCodes';
import type { TokenPayload } from '../auth/service';
import { CompanyAccessError } from '../auth/companyAccess';
import { currentCompanyId } from '../auth/requestCompanyContext';
import { buildLoadedAuthTokenPayload, loadUserWithRoles } from '../auth/tokenHelpers';
import { isTokenRevoked } from '../auth/sessionRevocation';
import { isCurrentSessionRevoked } from '../auth/currentSessionRevocation';
import { createPermissionService, hasScope } from '../auth/permissionService';
import { buildScopeWhereFromResolver } from '../auth/dataScopeWhere';
import { isAgentActor } from '../mist/agentDelegation';
import { createTeamShareService } from '../teams/teamShareService';

/** DR-042 §5.1/5.3: business subtrees inherit actual customer L2 visibility.
 * Module permission is a separate route gate; a known name is never a customer FK.
 * DB faults cannot be presented as a successfully empty customer/work queue.
 */
export class ClaimVisibilityError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'VALIDATION_FAILED' | 'DEPENDENCY_CHECK_FAILED' | 'ACCOUNT_DISABLED' | 'FORBIDDEN' | 'SESSION_REVOKED',
    message: string) { super(message); this.statusCode = httpStatusOfCode(code); }
  readonly statusCode: number;
}
const missing = () => new ClaimVisibilityError('NOT_FOUND', '记录不存在或不在当前业务范围内');
const invalid = (message: string) => new ClaimVisibilityError('VALIDATION_FAILED', message);
const unavailable = () => new ClaimVisibilityError('DEPENDENCY_CHECK_FAILED', '暂时无法核验售后业务来源和数据范围，请稍后重试');
const MAX_CLAIM_OFFSET = 100_000;
const MAX_CLAIM_SCOPE_IDS = 10_000;
const MAX_CLAIM_SCOPE_PAGES = 5;
async function collectBoundedScopedIds(
  queryPage: (cursorId?: string) => Promise<Array<{ id: string }>>,
): Promise<string[]> {
  const out: string[] = [];
  let cursorId: string | undefined;
  for (let page = 0; page < MAX_CLAIM_SCOPE_PAGES; page++) {
    const batch = await queryPage(cursorId);
    for (const row of batch) out.push(row.id);
    if (batch.length < MAX_CLAIM_SCOPE_IDS) return out;
    cursorId = batch[batch.length - 1]?.id;
    if (!cursorId) return out;
  }
  throw unavailable();
}
function parseClaimPageInt(raw: unknown, fallback: number): number | null {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'number') return Number.isSafeInteger(raw) ? raw : null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}
function assertCandidateFilter(filter: unknown): Record<string, unknown> {
  if (filter === undefined) return {};
  if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) {
    throw invalid('筛选参数格式无效');
  }
  const obj = filter as Record<string, unknown>;
  if (obj.search !== undefined && obj.search !== null) {
    if (typeof obj.search !== 'string' || obj.search.trim().length > 200) {
      throw invalid('搜索关键词须为不超过 200 字的字符串');
    }
  }
  return obj;
}
export function claimPage(input: { offset?: unknown; limit?: unknown } = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw invalid('分页参数格式无效');
  }
  const limit = parseClaimPageInt(input.limit, 100);
  const offset = parseClaimPageInt(input.offset, 0);
  if (limit === null || limit < 1 || limit > 500 || offset === null || offset < 0 || offset > MAX_CLAIM_OFFSET) {
    throw invalid(`limit 须为 1–500 的整数，offset 须为 0–${MAX_CLAIM_OFFSET} 的整数`);
  }
  return { limit, offset };
}
async function checked<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (error) {
    if (error instanceof ClaimVisibilityError) throw error;
    if (error instanceof CompanyAccessError) throw new ClaimVisibilityError('FORBIDDEN', error.message || '当前账号无权访问该公司售后案件');
    throw unavailable();
  }
}
function sourceId(value: unknown, field: string): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value) throw invalid(`${field} 须为准确的记录 ID`);
  return value;
}
const ids = (rows: any[]) => rows.map(row => row.id);

/** Structural validation also runs inside create's business transaction.
 * DR-016 permits a distinct invoice billTo only when the actual order link proves
 * the source; the complaint customer remains the order's business customer.
 */
export async function validateClaimSourceFacts(tx: any, input: any) {
  return checked(async () => {
    let customerRelationId = sourceId(input.customerRelationId, 'customerRelationId');
    const sourceOrderId = sourceId(input.sourceOrderId, 'sourceOrderId');
    const sourceInvoiceId = sourceId(input.sourceInvoiceId, 'sourceInvoiceId');
    const order = sourceOrderId ? await tx.order.findFirst({ where: { id: sourceOrderId, deletedAt: null } }) : null;
    const invoice = sourceInvoiceId ? await tx.invoice.findFirst({ where: { id: sourceInvoiceId, deletedAt: null, type: 'Receivable' } }) : null;
    if (sourceOrderId && !order || sourceInvoiceId && !invoice) throw missing();
    if (order) {
      if (customerRelationId && customerRelationId !== (order.customerRelationId ?? null)) throw invalid('案件客户与真实来源订单的业务客户不一致');
      customerRelationId = order.customerRelationId ?? null;
      if (invoice && invoice.orderId !== order.id) {
        const allocation = await tx.invoiceOrderAllocation.findFirst({ where: { invoiceId: invoice.id, orderId: order.id, deletedAt: null } });
        if (!allocation) throw invalid('发票与来源订单没有真实有效的关联');
      }
    } else if (invoice) {
      if (!invoice.customerRelationId || customerRelationId && customerRelationId !== invoice.customerRelationId) throw invalid('未关联订单时，案件客户须为真实来源发票的开票对象');
      customerRelationId = invoice.customerRelationId;
    }
    const customer = customerRelationId ? await tx.relation.findFirst({ where: { id: customerRelationId, deletedAt: null, category: 'Customer' } }) : null;
    if (customerRelationId && !customer) throw missing();
    return { customerRelationId, sourceOrderId, sourceInvoiceId,
      customerName: customer ? customer.name : input.customerName ?? null, customer, order, invoice };
  });
}

export function createClaimVisibility(prisma: any, inputActor: TokenPayload) {
  let contextPromise: Promise<any> | undefined;
  async function context() {
    if (!contextPromise) contextPromise = checked(async () => {
      // Re-read identity, role tree and personal grants. Keep credential ceilings.
      if (isAgentActor(inputActor)) {
        throw new ClaimVisibilityError('FORBIDDEN', 'Agent 会话不能访问售后案件');
      }
      if (inputActor.platformOnly === true) {
        throw new ClaimVisibilityError('FORBIDDEN', '请先选择公司再访问售后案件');
      }
      if (inputActor.companyId === null || (typeof inputActor.companyId === 'string' && !inputActor.companyId.trim())) {
        throw new ClaimVisibilityError('FORBIDDEN', '公司上下文无效，拒绝访问售后案件');
      }
      const rawCtxCompanyId = currentCompanyId();
      if (rawCtxCompanyId === null || (typeof rawCtxCompanyId === 'string' && !rawCtxCompanyId.trim())) {
        throw new ClaimVisibilityError('FORBIDDEN', '请求公司上下文无效，拒绝访问售后案件');
      }
      const ctxCompanyId = rawCtxCompanyId === undefined ? undefined : (typeof rawCtxCompanyId === 'string' ? rawCtxCompanyId.trim() : rawCtxCompanyId);
      const inputCompanyId = inputActor.companyId === undefined
        ? undefined
        : typeof inputActor.companyId === 'string'
          ? inputActor.companyId.trim()
          : inputActor.companyId;
      if (ctxCompanyId !== undefined && inputCompanyId !== undefined && ctxCompanyId !== inputCompanyId) {
        throw new ClaimVisibilityError('FORBIDDEN', '跨公司上下文禁止访问售后案件');
      }
      const normCompanyId = inputCompanyId !== undefined ? inputCompanyId : ctxCompanyId;
      const user = await loadUserWithRoles(prisma, inputActor.userId);
      if (!user || user.status !== 'active' || user.deletedAt != null) throw new ClaimVisibilityError('ACCOUNT_DISABLED', '当前账号不可用');
      const issuedAt = typeof inputActor.credentialIssuedAt === 'number' && Number.isFinite(inputActor.credentialIssuedAt)
        ? inputActor.credentialIssuedAt
        : typeof (inputActor as any)?.iat === 'number' && Number.isFinite((inputActor as any).iat)
          ? (inputActor as any).iat
          : undefined;
      if ((issuedAt !== undefined || inputActor.credentialVersion !== undefined) && isTokenRevoked((user as any).metadata, issuedAt, inputActor.credentialVersion)) {
        throw new ClaimVisibilityError('SESSION_REVOKED', '登录已失效，请重新登录。');
      }
      if (inputActor.sessionId && typeof prisma?.authSessionRevocation?.findUnique === 'function') {
        let revoked = false;
        try {
          revoked = await isCurrentSessionRevoked(prisma, inputActor);
        } catch {
          throw unavailable();
        }
        if (revoked) throw new ClaimVisibilityError('SESSION_REVOKED', '当前设备已退出，请重新登录。');
      }
      const matchingPlatformCompany = normCompanyId && inputActor.platformCompany?.companyId === normCompanyId
        ? inputActor.platformCompany
        : undefined;
      const actor = matchingPlatformCompany
        ? await buildLoadedAuthTokenPayload(prisma, user, normCompanyId, matchingPlatformCompany)
        : await buildLoadedAuthTokenPayload(prisma, user, normCompanyId);
      if (inputActor.permissionCeiling !== undefined) actor.permissionCeiling = [...inputActor.permissionCeiling];
      // The existing general resolver has compatibility fallbacks on team-query
      // faults. Observe both teamMember and teamDataGrant queries instead of inventing a role map.
      let resolverFault = false;
      const strictPrisma = new Proxy(prisma, { get(target, key) {
        if (key !== 'teamMember' && key !== 'teamDataGrant') return Reflect.get(target, key);
        const delegate = Reflect.get(target, key);
        if (!delegate) { resolverFault = true; throw unavailable(); }
        return new Proxy(delegate, { get(inner, method) {
          if (method !== 'findMany' && method !== 'findFirst') return Reflect.get(inner, method);
          return async (...args: any[]) => { try { return await inner[method](...args); } catch (error) { resolverFault = true; throw error; } };
        } });
      } });
      const permission = createPermissionService({ prisma: strictPrisma });
      const resolve = async (module: string) => {
        const result = await permission.getDataScopeResolver(actor, module);
        if (resolverFault) throw unavailable();
        return result;
      };
      const caseResolver = await resolve('aftersales');
      const orderResolver = await resolve('orders');
      const financeResolver = await resolve('finance');
      const visibleRelationIds = caseResolver.rule.kind === 'all' ? null
        : await createTeamShareService(strictPrisma).resolveVisibleRelationIds(actor, { fresh: true });
      if (resolverFault) throw unavailable();
      const relationWhere = visibleRelationIds === null ? {} : { id: { in: visibleRelationIds } };
      const orderWhere = orderResolver.rule.kind === 'all' ? {} : { OR: [
        { customerRelationId: { in: visibleRelationIds ?? await createTeamShareService(strictPrisma).resolveVisibleRelationIds(actor, { fresh: true }) } },
        { AND: [{ customerRelationId: null }, { ownerId: actor.userId }] },
      ] };
      const invoiceWhere = buildScopeWhereFromResolver(financeResolver, actor.userId);
      return { actor, caseResolver, orderResolver, financeResolver, relationWhere, orderWhere, invoiceWhere, visibleRelationIds };
    });
    return contextPromise;
  }
  let caseWherePromise: Promise<any> | undefined;
  async function caseScopeWhere() {
    if (!caseWherePromise) caseWherePromise = checked(async () => {
      const ctx = await context();
      // A module-wide case view is not authority over other module anchors.
      // Preserve the existing unrestricted-history path only when every
      // independently resolved source module is itself unrestricted.
      if ([ctx.caseResolver, ctx.orderResolver, ctx.financeResolver].every(resolver => resolver.rule.kind === 'all')) return {};
      const [orderIds, invoiceIds] = await Promise.all([
        collectBoundedScopedIds(cursorId =>
          prisma.order.findMany({
            where: { deletedAt: null, AND: [ctx.orderWhere] },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: MAX_CLAIM_SCOPE_IDS,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
          }),
        ),
        collectBoundedScopedIds(cursorId =>
          prisma.invoice.findMany({
            where: { deletedAt: null, type: 'Receivable', AND: [ctx.invoiceWhere] },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: MAX_CLAIM_SCOPE_IDS,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
          }),
        ),
      ]);
      return { OR: [
        { AND: [
          ...(ctx.visibleRelationIds === null ? [] : [{ OR: [{ customerRelationId: null }, { customerRelationId: { in: ctx.visibleRelationIds } }] }]),
          { OR: [{ sourceOrderId: null }, { sourceOrderId: { in: orderIds } }] },
          { OR: [{ sourceInvoiceId: null }, { sourceInvoiceId: { in: invoiceIds } }] },
          { OR: [{ customerRelationId: { not: null } }, { sourceOrderId: { not: null } }, { sourceInvoiceId: { not: null } }] },
        ] },
        { customerRelationId: null, sourceOrderId: null, sourceInvoiceId: null,
          ...(ctx.caseResolver.rule.kind === 'all' ? {} : { reportedBy: { in: ctx.caseResolver.allowedUserIds ?? [ctx.actor.userId] } }) },
      ] };
    });
    return caseWherePromise;
  }
  async function requireCase(id: string) {
    return checked(async () => {
      const row = await prisma.claimCase.findFirst({ where: { id, deletedAt: null, AND: [await caseScopeWhere()] } });
      if (!row) throw missing();
      return row;
    });
  }
  async function requireChild(kind: 'disposition' | 'returnReceipt' | 'returnLine' | 'repair' | 'shipment', id: string) {
    return checked(async () => {
      let row: any;
      if (kind === 'shipment') {
        const [dispositions, repairs] = await Promise.all([
          prisma.claimDisposition.findMany({ where: { replacementShipmentId: id, deletedAt: null }, orderBy: { id: 'asc' }, take: 2 }),
          prisma.repairWorkOrder.findMany({ where: { reshipmentId: id, deletedAt: null }, orderBy: { id: 'asc' }, take: 2 }),
        ]);
        if (dispositions.length + repairs.length !== 1) throw missing();
        row = dispositions[0] ?? repairs[0];
      } else if (kind === 'returnLine') {
        row = await prisma.returnReceiptLine.findUnique({ where: { id } });
        if (!row) throw missing();
        const [receipt, disposition] = await Promise.all([
          prisma.returnReceipt.findFirst({ where: { id: row.returnReceiptId, deletedAt: null } }),
          prisma.claimDisposition.findFirst({ where: { id: row.claimDispositionId, deletedAt: null } }),
        ]);
        if (!receipt || !disposition || receipt.claimCaseId !== disposition.claimCaseId) throw missing();
        row = { ...row, claimCaseId: receipt.claimCaseId };
      } else {
        const model = kind === 'disposition' ? prisma.claimDisposition : kind === 'repair' ? prisma.repairWorkOrder : prisma.returnReceipt;
        row = await model.findFirst({ where: { id, deletedAt: null } });
      }
      if (!row?.claimCaseId) throw missing();
      await requireCase(row.claimCaseId);
      return row;
    });
  }
  async function creditNoteScopeWhere() {
    return checked(async () => {
      const ctx = await context();
      if ([ctx.caseResolver, ctx.orderResolver, ctx.financeResolver].every(resolver => resolver.rule.kind === 'all')) return {};
      const caseWhere = await caseScopeWhere();
      const [caseIds, invoiceIds] = await Promise.all([
        collectBoundedScopedIds(cursorId =>
          prisma.claimCase.findMany({
            where: { deletedAt: null, AND: [caseWhere] },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: MAX_CLAIM_SCOPE_IDS,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
          }),
        ),
        collectBoundedScopedIds(cursorId =>
          prisma.invoice.findMany({
            where: { deletedAt: null, type: 'Receivable', AND: [ctx.invoiceWhere] },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: MAX_CLAIM_SCOPE_IDS,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
          }),
        ),
      ]);
      return { OR: [
        { AND: [
          { OR: [{ claimCaseId: null }, { claimCaseId: { in: caseIds } }] },
          { OR: [{ logicalClaimCaseId: null }, { logicalClaimCaseId: { in: caseIds } }] },
          { OR: [{ claimCaseId: { not: null } }, { logicalClaimCaseId: { not: null } }] },
          { OR: [{ sourceInvoiceId: null }, { sourceInvoiceId: { in: invoiceIds } }] },
        ] },
        { claimCaseId: null, logicalClaimCaseId: null, AND: [
          ...(ctx.visibleRelationIds === null ? [] : [{ OR: [{ customerRelationId: null }, { customerRelationId: { in: ctx.visibleRelationIds } }] }]),
          { OR: [{ sourceInvoiceId: null }, { sourceInvoiceId: { in: invoiceIds } }] },
          ...(ctx.caseResolver.rule.kind === 'all' ? [] : [{ OR: [{ customerRelationId: { not: null } }, { sourceInvoiceId: { not: null } }] }]),
        ] },
      ] };
    });
  }
  async function requireCreditNote(id: string) {
    return checked(async () => {
      const note = await prisma.creditNote.findFirst({ where: { id, deletedAt: null, AND: [await creditNoteScopeWhere()] } });
      if (!note) throw missing();
      if (note.claimCaseId && note.logicalClaimCaseId && note.claimCaseId !== note.logicalClaimCaseId) throw missing();
      if (note.claimCaseId || note.logicalClaimCaseId) {
        const claim = await requireCase(note.claimCaseId || note.logicalClaimCaseId);
        if ((note.customerRelationId ?? null) !== (claim.customerRelationId ?? null)) throw missing();
      }
      return note;
    });
  }
  async function requireInvoice(id: string) {
    return checked(async () => {
      const ctx = await context();
      const row = await prisma.invoice.findFirst({ where: { id, deletedAt: null, type: 'Receivable', AND: [ctx.invoiceWhere] } });
      if (!row) throw missing();
      return row;
    });
  }
  async function assertCreateSources(input: any) {
    return checked(async () => {
      const ctx = await context();
      if (!hasScope(ctx.actor, 'aftersales:write')) throw new ClaimVisibilityError('FORBIDDEN', '当前权限不可登记售后案件');
      // Establish visibility before reporting consistency errors, so a guessed
      // private source cannot reveal its existence via a different error code.
      const customerId = sourceId(input.customerRelationId, 'customerRelationId');
      const orderId = sourceId(input.sourceOrderId, 'sourceOrderId');
      const invoiceId = sourceId(input.sourceInvoiceId, 'sourceInvoiceId');
      if (customerId && !await prisma.relation.findFirst({ where: { id: customerId, category: 'Customer', deletedAt: null, AND: [ctx.relationWhere] }, select: { id: true } })) throw missing();
      if (orderId && !await prisma.order.findFirst({ where: { id: orderId, deletedAt: null, AND: [ctx.orderWhere] }, select: { id: true } })) throw missing();
      if (invoiceId) await requireInvoice(invoiceId);
      const facts = await validateClaimSourceFacts(prisma, input);
      if (facts.customer && !await prisma.relation.findFirst({ where: { id: facts.customer.id, deletedAt: null, AND: [ctx.relationWhere] }, select: { id: true } })) throw missing();
      if (facts.order && !await prisma.order.findFirst({ where: { id: facts.order.id, deletedAt: null, AND: [ctx.orderWhere] }, select: { id: true } })) throw missing();
      return facts;
    });
  }
  async function candidateCustomers(filter: any = {}) {
    return checked(async () => {
      const safeFilter = assertCandidateFilter(filter);
      const ctx = await context(), page = claimPage(safeFilter);
      const search = typeof safeFilter.search === 'string' ? safeFilter.search.trim() : '';
      const where = { deletedAt: null, category: 'Customer', AND: [ctx.relationWhere,
        ...(search ? [{ name: { contains: search, mode: 'insensitive' } }] : [])] };
      const [items, total] = await Promise.all([
        prisma.relation.findMany({ where, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: page.offset, take: page.limit }),
        prisma.relation.count({ where }),
      ]);
      return { items, total, ...page };
    });
  }
  async function candidateOrders(filter: any = {}) {
    return checked(async () => {
      const safeFilter = assertCandidateFilter(filter);
      const ctx = await context(), page = claimPage(safeFilter);
      const where = { deletedAt: null, ...(safeFilter.customerRelationId ? { customerRelationId: String(safeFilter.customerRelationId) } : {}), AND: [ctx.orderWhere] };
      const [items, total] = await Promise.all([
        prisma.order.findMany({ where, select: { id: true, code: true, poNumber: true, customerRelationId: true, customer: true }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: page.offset, take: page.limit }),
        prisma.order.count({ where }),
      ]);
      return { items: items.map((row: any) => ({ id: row.id, code: row.code, poNumber: row.poNumber,
        customerRelationId: row.customerRelationId, customerName: row.customer })), total, ...page };
    });
  }
  async function candidateInvoices(filter: any = {}) {
    return checked(async () => {
      const safeFilter = assertCandidateFilter(filter);
      const ctx = await context(), page = claimPage(safeFilter);
      let sourceWhere: any = safeFilter.customerRelationId ? { customerRelationId: String(safeFilter.customerRelationId) } : {};
      if (safeFilter.sourceOrderId) {
        const order = await prisma.order.findFirst({ where: { id: String(safeFilter.sourceOrderId), deletedAt: null, AND: [ctx.orderWhere] } });
        if (!order) throw missing();
        if (safeFilter.customerRelationId && safeFilter.customerRelationId !== order.customerRelationId) throw invalid('筛选客户与来源订单不一致');
        const allocations = await prisma.invoiceOrderAllocation.findMany({
          where: { orderId: order.id, deletedAt: null },
          select: { invoiceId: true },
          orderBy: { id: 'asc' },
          take: 2001,
        });
        if (allocations.length > 2000) throw unavailable();
        const allocInvIds: string[] = Array.from(new Set(allocations.map((row: any) => String(row.invoiceId)).filter(Boolean)));
        const invChunks: any[] = [];
        for (let i = 0; i < allocInvIds.length; i += 200) {
          invChunks.push({ id: { in: allocInvIds.slice(i, i + 200) } });
        }
        sourceWhere = { OR: [{ orderId: order.id }, ...invChunks] };
      }
      const where = { deletedAt: null, type: 'Receivable', AND: [ctx.invoiceWhere, sourceWhere] };
      const [rows, total] = await Promise.all([
        prisma.invoice.findMany({ where, select: { id: true, invoiceNumber: true, currency: true, customerRelationId: true, customerName: true, orderId: true }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: page.offset, take: page.limit }),
        prisma.invoice.count({ where }),
      ]);
      const allocations: Array<{ invoiceId: string; orderId: string }> = [];
      const rowIds = ids(rows);
      for (let i = 0; i < rowIds.length; i += 200) {
        const chunk = rowIds.slice(i, i + 200);
        const remaining = 2000 - allocations.length;
        const batch = await prisma.invoiceOrderAllocation.findMany({
          where: { invoiceId: { in: chunk }, deletedAt: null },
          select: { invoiceId: true, orderId: true },
          orderBy: { id: 'asc' },
          take: remaining + 1,
        });
        for (const row of batch) allocations.push(row);
        if (allocations.length > 2000) throw unavailable();
      }
      // Only IDs from visible source orders, not every neighbour on a consolidated invoice.
      const orderIds = Array.from(new Set([...rows.map((row: any) => row.orderId), ...allocations.map((row: any) => row.orderId)].filter(Boolean)));
      const visibleOrders: Array<{ id: string }> = [];
      for (let i = 0; i < orderIds.length; i += 200) {
        const chunk = orderIds.slice(i, i + 200);
        const remaining = 2000 - visibleOrders.length;
        const batch = await prisma.order.findMany({
          where: { id: { in: chunk }, deletedAt: null, AND: [ctx.orderWhere] },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: remaining + 1,
        });
        for (const row of batch) visibleOrders.push(row);
        if (visibleOrders.length > 2000) throw unavailable();
      }
      const visibleSet = new Set(ids(visibleOrders));
      const items = rows.map((row: any) => ({ id: row.id, invoiceNumber: row.invoiceNumber, currency: row.currency,
        customerRelationId: row.customerRelationId, billTo: { id: row.customerRelationId, name: row.customerName },
        sourceOrderIds: Array.from(new Set([row.orderId, ...allocations.filter((allocation: any) => allocation.invoiceId === row.id).map((allocation: any) => allocation.orderId)].filter(id => visibleSet.has(id)))) }));
      return { items, total, ...page };
    });
  }
  return { caseScopeWhere, requireCase, requireChild, creditNoteScopeWhere, requireCreditNote, requireInvoice,
    assertCreateSources, candidateCustomers, candidateOrders, candidateInvoices, currentActor: async () => (await context()).actor as TokenPayload };
}

/** Mandatory callback for actual CN refund services. Never accept caller IDs in lieu of this parent. */
export async function assertClaimCreditNoteVisibility(tx: any, note: any, actor: TokenPayload): Promise<void> {
  if (!note?.id || !actor?.userId) throw unavailable();
  await createClaimVisibility(tx, actor).requireCreditNote(note.id);
}
