/**
 * Shared order record creation used by `order.create` and approved claim replacement orders.
 * Kept separate from `mistWorkspace.ts` and `mistWorkspacePure.ts` so neither pulls the other
 * into frontend bundles or creates a circular value dependency with the full command engine.
 */
import { resolveMember } from './mistAccounts';
import { isCalendarDay, nextYearCode } from './mistBusinessClock';
import { normalizeGarmentFulfillment, normalizeInternalSupply } from './mistInternalFabric';
import { notifyMist } from './mistNotifications';
import { lineQuantityFromBreakdown } from './mistOrderBreakdown';
import {
  assertOrderConfirmationEmails,
  createOrderGovernance,
  normalizeOptionalOrderDate,
  normalizeOrderLineNameEn,
  normalizeOrderLineNote,
} from './mistOrderGovernance';
import { normalizeOrderLineSampleGate } from './mistOrderSampleGate';
import { assertOrderLineSource } from './mistOrderSource';
import { relationHoldReason } from './mistRelationHold';
import { MIST_ORDER_CHECKLIST, MistCommandError, lineAmount } from './mistWorkspacePure';
import type {
  MistCommandResult,
  MistContext,
  MistImage,
  MistNotification,
  MistOrder,
  MistOrderInput,
  MistOrderLine,
  MistState,
  MistTarget,
} from './mistWorkspace';

const text = (value: unknown, label: string, required = true, max = 8000): string => {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new MistCommandError('VALIDATION', label + '未填写或格式无效');
  }
  return value.trim();
};

const positive = (value: unknown, label: string, allowZero = false): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < (allowZero ? 0 : Number.MIN_VALUE) || value > 1e12) {
    throw new MistCommandError('VALIDATION', label + '必须为有效正数');
  }
  return value;
};

const MIST_GARMENT_IMAGES: readonly MistImage[] = ['coat', 'blazer', 'suit', 'clay'];
const normalizeGarmentImg = (img: unknown): MistImage =>
  typeof img === 'string' && (MIST_GARMENT_IMAGES as readonly string[]).includes(img) ? (img as MistImage) : 'coat';

const date = (value: unknown, label = '日期'): string => {
  const source = text(value, label, true, 40);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(source) || !Number.isFinite(Date.parse(source + 'T00:00:00Z')) || !isCalendarDay(source)) {
    throw new MistCommandError('VALIDATION', label + '格式无效');
  }
  return source;
};

const find = <T extends { id: string }>(items: T[], id: string, name: string): T => {
  const item = items.find(row => row.id === id);
  if (!item) throw new MistCommandError('NOT_FOUND', name + '不存在', 404);
  return item;
};

function recordOrderEvent(
  state: MistState,
  context: MistContext,
  entityType: string,
  entityId: string,
  message: string,
  target?: MistTarget,
  category: NonNullable<MistNotification['category']> = 'general',
  recipientIds: string[] = [],
) {
  state.events.unshift({
    id: context.id(),
    entityType,
    entityId,
    actor: context.actorName,
    at: context.auditNow ?? context.now,
    text: message,
    fileIds: [],
  });
  if (target) notifyMist(state, context, { title: message, detail: context.actorName, target, category }, recipientIds);
}

/** Shared record creation; approved source producers must apply their own authorization separately. */
export function createMistOrderRecords(state: MistState, p: MistOrderInput, context: MistContext, options?: { allowArchivedForReplacement?: boolean }): MistCommandResult {
  const governance = createOrderGovernance(context, p.governance);
  assertOrderConfirmationEmails(state, governance.contract, context, new Set());
  for (const fileId of governance.contract.confirmationFileIds || []) {
    if (!state.files.some(file => file.id === fileId)) {
      throw new MistCommandError('NOT_FOUND', '确认附件不存在');
    }
  }
  const c = governance.contract.kind === 'internal' ? null : find(state.customers, p.customerId, '客户');
  if (c) {
    const archived = (state.market?.relations || []).some(r => r.customerId === c.id && r.status === 'archived');
    if (archived) throw new MistCommandError('PRECONDITION', '客户已停用，不能创建订单');
    const held = relationHoldReason(state, { customerId: c.id });
    if (held) throw new MistCommandError('PRECONDITION', held);
  }
  if (!['garment', 'fabric'].includes(p.type) || !Array.isArray(p.lines) || !p.lines.length || p.lines.length > 200) {
    throw new MistCommandError('VALIDATION', '订单类型或条目无效');
  }
  if (p.tradeScope !== undefined && p.tradeScope !== 'export' && p.tradeScope !== 'domestic') {
    throw new MistCommandError('VALIDATION', '贸易类型无效');
  }
  if (p.tradeScope === 'domestic' && governance.contract.kind === 'internal') {
    throw new MistCommandError('VALIDATION', '内部用途订单不能标记为国内贸易');
  }
  const orderOwner = resolveMember(context, p.ownerId, '订单负责人');
  governance.contract = normalizeInternalSupply(governance.contract, { type: p.type, ownerId: orderOwner.id }, context);
  const id = context.id();
  const code = nextYearCode('SO-' + (p.type === 'fabric' ? 'F' : 'G'), state.orders.map(o => o.code), context.now, 3);
  const currency = text(p.currency, '币种', true, 3).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new MistCommandError('VALIDATION', '币种格式无效');
  if (p.tradeScope === 'domestic' && currency !== 'CNY') {
    throw new MistCommandError('VALIDATION', '纯内销订单币种须为人民币（CNY）');
  }
  for (const row of p.lines) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new MistCommandError('VALIDATION', '订单条目格式无效');
    }
  }
  const orderDate = normalizeOptionalOrderDate(p.orderDate, '下单日期');
  const order: MistOrder = {
    id,
    code,
    type: p.type,
    ...(p.tradeScope === 'domestic' ? { tradeScope: 'domestic' as const } : {}),
    ...(orderDate ? { orderDate } : {}),
    customerId: c?.id || '',
    customer: c?.name || governance.contract.receiver || '内部接收方待填写',
    governance,
    season: text(p.season, '季节'),
    lines: 0,
    qty: 0,
    amount: 0,
    currency,
    due: date(p.due),
    progress: 0,
    state: '订单草稿',
    tone: 'neutral',
    owner: orderOwner.name,
    ownerId: orderOwner.id,
    img: p.type === 'fabric' ? 'fabric' : normalizeGarmentImg(p.lines[0].img),
    checklist: MIST_ORDER_CHECKLIST.map((label, index) => ({ id: id + '-check-' + index, label, done: false, note: '' })),
    handoffAt: null,
    createdAt: context.now,
    updatedAt: context.now,
  };
  // BB-ORD-2：来源与条目同一命令写入，先全部校验再落库，任何一条不合规整单拒绝
  const scope = { type: p.type, customerId: c?.id || '', internal: governance.contract.kind === 'internal', ...(options?.allowArchivedForReplacement ? { allowArchivedForReplacement: true } : {}) };
  const rows = (p.lines as MistOrderInput['lines']).map((row, index) => {
    const name = text(row.name, '品名');
    const fromBreakdown = lineQuantityFromBreakdown(p.type, row, `条目「${name || index + 1}」`);
    const qty = fromBreakdown.qty ?? positive(row.qty, '数量');
    const price = positive(row.price, '单价', true);
    lineAmount(qty, price);
    const sampleGate = normalizeOrderLineSampleGate(p.type, row.sampleGate);
    const nameEn = normalizeOrderLineNameEn(row.nameEn);
    const lineDue = normalizeOptionalOrderDate(row.due, '条目交期');
    const lineNote = normalizeOrderLineNote(row.note);
    return {
      ...(p.type === 'garment' ? normalizeGarmentFulfillment(row, false) : {}),
      ...(fromBreakdown.breakdown ? { breakdown: fromBreakdown.breakdown } : {}),
      ...(sampleGate ? { sampleGate } : {}),
      ...(lineDue ? { due: lineDue } : {}),
      ...(lineNote ? { note: lineNote } : {}),
      name,
      ...(nameEn ? { nameEn } : {}),
      style: text(row.style, '款号'),
      img: p.type === 'fabric' ? 'fabric' : normalizeGarmentImg(row.img),
      qty,
      unit: text(row.unit, '单位', true, 20),
      price,
      source: assertOrderLineSource(state, scope, row, name || String(index + 1)),
    };
  });
  if (state.orders.length >= 20000) throw new MistCommandError('LIMIT_EXCEEDED', '订单台账已达上限（最多 20000 条），请联系管理员归档后再建');
  state.orders.unshift(order);
  for (const { source, ...row } of rows) {
    state.orderLines.push({ id: context.id(), orderId: id, ...row, made: 0, qc: 0, ...source } as MistOrderLine);
  }
  recordOrderEvent(state, context, 'order', id, '创建订单 ' + code, { view: 'orders/detail', id });
  return { id, orderId: id };
}
