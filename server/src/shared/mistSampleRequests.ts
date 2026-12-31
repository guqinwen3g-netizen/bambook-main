/**
 * ord19 客户索样申请 / ord18 独立样品费（2026-11-04）。
 * 业务员按客户提单（要什么样、多少、寄到哪里、何时要、是否收费）→ 样品间据单从库存寄出（复用样品寄出流水，
 * 寄出用途为客户确认以外时须写明用途）→ 收费的申请在寄出后由业务员开具样品费发票，进入应收待财务确认。
 * 样品费发票没有订单，回链客户与申请单（invoice.sampleRequestId），核销走开发费同一条“无订单应收”通道。
 */
import { MistCommandError } from './mistWorkspacePure';
import type { MistContext, MistInvoice, MistState } from './mistWorkspace';
import { isCalendarDay, nextYearCode } from './mistBusinessClock';
import { applyFulfillmentSampleMove } from './mistFulfillment';
import { mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { sampleUnitAllowsDecimal } from './mistDevelopmentDomain';
import { relationHoldReason } from './mistRelationHold';
import { assertMistOrderOpen } from './mistOrderGovernance';

export type MistSampleRequestFee = { amount: number; currency: string; invoiceId?: string; invoiceCode?: string };
export type MistSampleRequestShipment = { sampleId: string; sampleCode: string; movementId: string; quantity: number; unit: string; carrier: string; trackingNo: string; at: string; actor: string };
export type MistSampleRequest = {
  id: string; code: string; customerId: string; customer: string; orderId?: string; description: string; quantity: number; unit: string;
  recipient: string; address: string; neededBy: string; note: string; fee?: MistSampleRequestFee;
  state: 'open' | 'sent' | 'cancelled'; requesterId: string; requester: string; createdAt: string;
  shipments: MistSampleRequestShipment[]; cancelled?: { reason: string; at: string; actor: string };
};
export type SampleRequestCommand =
  | { type: 'sample.request.save'; payload: { id?: string; customerId: string; orderId?: string; description: string; quantity: number; unit: string; recipient: string; address: string; neededBy: string; note?: string; feeAmount?: number; feeCurrency?: string } }
  | { type: 'sample.request.fulfill'; payload: { id: string; sampleId?: string; quantity: number; carrier?: string; trackingNo?: string; sourceLocation?: string; complete: boolean } }
  | { type: 'sample.request.cancel'; payload: { id: string; reason: string } }
  | { type: 'sample.request.invoice'; payload: { id: string; number: string; due: string; fileIds: string[] } };
type Root = MistState & { sampleRequests?: MistSampleRequest[] };

const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };
const text = (v: unknown, label: string, required = true, max = 2000) => { const s = typeof v === 'string' ? v.trim() : ''; if (required && !s) fail(`请填写${label}`); if (s.length > max) fail(`${label}过长`); return s; };
const day = (v: unknown, label: string) => { const s = text(v, label, true, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !isCalendarDay(s)) fail(`${label}格式无效`); return s; };
const positive = (v: unknown, label: string) => typeof v === 'number' && Number.isFinite(v) && v >= 0.0001 && v <= 1e9 && Math.abs(v * 10000 - Math.round(v * 10000)) < 1e-6 && Math.round(v * 10000) > 0 ? v : fail(`${label}须为大于零的数字（最多四位小数）`);
const round2 = (n: number) => Math.round(n * 100) / 100;
/** mar18：客户停用即其关系档案归档。 */
const customerArchived = (root: MistState, customerId: string) => (root.market?.relations || []).some(r => r.status === 'archived' && r.customerId === customerId);

const QTY_SCALE = 10000;
const qtyScaled = (n: number) => Math.round(n * QTY_SCALE);
export const SAMPLE_REQUEST_FULFILL_ROOM_SCOPE = 'sample:room:write';
export function sampleRequestCommandPermission(command: SampleRequestCommand): string {
  switch (command.type) {
    case 'sample.request.save':
    case 'sample.request.fulfill':
    case 'sample.request.cancel':
    case 'sample.request.invoice':
      return 'products:write';
  }
  throw new MistCommandError('VALIDATION', '未知索样操作');
}
export function sampleRequestCommandExtraPermissions(command: { type: string }): string[] {
  return command.type === 'sample.request.fulfill' ? [SAMPLE_REQUEST_FULFILL_ROOM_SCOPE] : [];
}
export const readSampleRequests = (root: Pick<Root, 'sampleRequests'>) => root.sampleRequests || [];
export const SAMPLE_REQUEST_STATE_LABEL: Record<MistSampleRequest['state'], string> = { open: '待寄出', sent: '已寄出', cancelled: '已取消' };
export const sampleRequestSent = (r: Pick<MistSampleRequest, 'shipments'>) =>
  r.shipments.reduce((n, s) => n + qtyScaled(s.quantity), 0) / QTY_SCALE;

export function applySampleRequestCommand(root: Root, command: SampleRequestCommand, c: MistContext): { id: string; invoiceId?: string } {
  if (!command || typeof command.type !== 'string' || !command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) fail('请求参数格式无效');
  const existingList = root.sampleRequests || [], p = command.payload as Record<string, unknown>;
  const find = (id: unknown) => existingList.find(r => r.id === id) || fail('索样申请不存在', 'NOT_FOUND');
  switch (command.type) {
    case 'sample.request.save': {
      const existing = p.id ? find(p.id) : undefined;
      if (existing && existing.state !== 'open') fail('已寄出或已取消的申请不能修改', 'PRECONDITION');
      if (existing?.shipments.length) fail('已部分寄出的申请不能修改', 'PRECONDITION');
      const customer = root.customers.find(x => x.id === p.customerId) || fail('客户不存在', 'NOT_FOUND');
      const customerChanged = !existing || existing.customerId !== customer.id;
      const orderId = typeof p.orderId === 'string' && p.orderId.trim() ? p.orderId.trim() : undefined;
      const orderChanged = !existing || existing.orderId !== orderId;
      if (orderId) {
        const order = root.orders.find(o => o.id === orderId) || fail('订单不存在', 'NOT_FOUND');
        if (order.customerId !== customer.id) fail('订单不属于该客户');
        if (orderChanged) assertMistOrderOpen(root, order.id);
      }
      const unit = text(p.unit, '单位', true, 20), quantity = positive(p.quantity, '数量');
      if (!sampleUnitAllowsDecimal(unit) && !Number.isInteger(quantity)) fail(`按${unit}计的样品须为整数`);
      let fee: MistSampleRequestFee | undefined;
      if (p.feeAmount !== undefined && p.feeAmount !== null && p.feeAmount !== 0) {
        const currency = text(p.feeCurrency, '样品费币种', true, 3).toUpperCase();
        if (!/^[A-Z]{3}$/.test(currency)) fail('样品费币种须为三位英文字母');
        const rawFee = p.feeAmount;
        if (typeof rawFee !== 'number' || !Number.isFinite(rawFee) || rawFee <= 0 || rawFee > 1e9) return fail('样品费须为大于零的数字');
        if (Math.abs(rawFee * 100 - Math.round(rawFee * 100)) > 1e-6) return fail('样品费最多保留两位小数');
        const feeMinor = Math.round(rawFee * 100);
        if (feeMinor <= 0) return fail('样品费须大于零');
        fee = { amount: feeMinor / 100, currency };
      }
      const exposureIncreased = !existing
        || customerChanged
        || quantity > existing.quantity
        || unit !== existing.unit
        || Boolean(existing.fee && fee && fee.currency !== existing.fee.currency)
        || (fee?.amount ?? 0) > (existing.fee?.amount ?? 0);
      if (exposureIncreased && customerArchived(root, customer.id)) {
        fail(existing ? '客户已停用，不能关联索样申请' : '客户已停用，不能新建索样申请', 'PRECONDITION');
      }
      if (exposureIncreased) {
        const held = relationHoldReason(root, { customerId: customer.id });
        if (held) fail(held, 'PRECONDITION');
      }
      const actorId = c.actorId?.trim() || '';
      const row: MistSampleRequest = {
        id: existing?.id || c.id(), code: existing?.code || nextYearCode('SR', existingList.map(x => x.code), c.now, 3), customerId: customer.id, customer: customer.name, ...(orderId ? { orderId } : {}),
        description: text(p.description, '样品要求'), quantity, unit, recipient: text(p.recipient, '收件人', true, 200), address: text(p.address, '寄送地址', true, 500), neededBy: day(p.neededBy, '需要日期'), note: text(p.note, '备注', false),
        ...(fee ? { fee } : {}), state: 'open', requesterId: existing?.requesterId || actorId, requester: existing?.requester || c.actorName, createdAt: existing?.createdAt || c.now, shipments: [],
      };
      if (!existing && existingList.length >= 10000) fail('索样申请台账已达上限（最多 10000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
      if (existing) Object.assign(existing, row); else (root.sampleRequests ||= []).unshift(row);
      if (existing && !fee) delete existing.fee;
      if (existing && !orderId) delete existing.orderId;
      root.events.unshift({ id: c.id(), entityType: 'sampleRequest', entityId: row.id, actor: c.actorName, at: c.now, text: `${existing ? '修改' : '提交'}索样申请 ${row.code}：${customer.name} · ${row.description} ${quantity} ${unit}`, fileIds: [] });
      if (!existing) root.tasks.unshift({ id: c.id(), title: `索样 ${row.code} · ${customer.name}：${row.description} ${quantity} ${unit}，${row.neededBy} 前寄出`, due: row.neededBy, done: false, kind: `sample-request:${row.id}`, target: { view: 'samples', section: 'requests', id: row.id }, assigneeIds: actorId ? [actorId] : [] });
      return { id: row.id };
    }
    case 'sample.request.fulfill': {
      if (!c.can?.('products:write') || !c.can?.(SAMPLE_REQUEST_FULFILL_ROOM_SCOPE)) {
        throw new MistCommandError('FORBIDDEN', '据单寄出索样需要产品开发编辑与样品间办理权限', 403);
      }
      const r = find(p.id);
      if (r.state !== 'open') fail('该申请已寄出或已取消', 'PRECONDITION');
      if (p.complete === true && p.quantity === 0 && r.shipments.length > 0) {
        r.state = 'sent';
        for (const t of root.tasks) if (t.kind === `sample-request:${r.id}` && !t.done) { t.done = true; t.doneAt = c.now; t.doneBy = c.actorName; }
        root.events.unshift({ id: c.id(), entityType: 'sampleRequest', entityId: r.id, actor: c.actorName, at: c.now, text: `索样 ${r.code} 按已寄出数量完成申请`, fileIds: [] });
        if (r.fee && !r.fee.invoiceId && r.requesterId) root.tasks.unshift({ id: c.id(), title: `索样 ${r.code} 已寄出，开具样品费 ${r.fee.amount} ${r.fee.currency}`, due: platformBusinessDate(c.now), done: false, kind: `sample-request-fee:${r.id}`, target: { view: 'samples', section: 'requests', id: r.id }, assigneeIds: [r.requesterId] });
        return { id: r.id };
      }
      const customer = root.customers.find(x => x.id === r.customerId) || fail('客户不存在', 'NOT_FOUND');
      if (customerArchived(root, customer.id)) fail('客户已停用，不能寄出索样', 'PRECONDITION');
      const held = relationHoldReason(root, { customerId: customer.id });
      if (held) fail(held, 'PRECONDITION');
      if (r.orderId) {
        const order = root.orders.find(o => o.id === r.orderId) || fail('订单不存在', 'NOT_FOUND');
        if (order.customerId !== customer.id) fail('订单不属于该客户', 'PRECONDITION');
        assertMistOrderOpen(root, order.id);
      }
      const sample = root.fulfillment.samples.find(s => s.id === p.sampleId) || fail('样品不存在', 'NOT_FOUND');
      if (sample.unit !== r.unit) fail(`所选样品按${sample.unit}计，申请按${r.unit}计，请选择同单位的样品`);
      const quantity = positive(p.quantity, '寄出数量');
      if (!sampleUnitAllowsDecimal(r.unit) && !Number.isInteger(quantity)) fail(`按${r.unit}计的样品须为整数`);
      const alreadySentScaled = r.shipments.reduce((n, s) => n + qtyScaled(s.quantity), 0);
      const sentScaled = alreadySentScaled + qtyScaled(quantity);
      if (sentScaled > qtyScaled(r.quantity)) {
        const remaining = (qtyScaled(r.quantity) - alreadySentScaled) / QTY_SCALE;
        fail(`累计寄出数量不能超过申请数量（剩余待寄 ${Math.max(0, remaining)} ${r.unit}）`);
      }
      const completesRequest = p.complete === true || sentScaled >= qtyScaled(r.quantity);
      if (!completesRequest && r.shipments.length >= 200) fail('单张索样申请寄出记录已达上限（最多 200 条）', 'LIMIT_EXCEEDED');
      const before = root.fulfillment.sampleMovements.length;
      applyFulfillmentSampleMove(root, { id: sample.id, kind: 'send', sendPurpose: 'other', quantity, person: r.recipient, location: '', destination: r.address, carrier: text(p.carrier, '快递公司', false, 120), trackingNo: text(p.trackingNo, '运单号', false, 120), note: `索样 ${r.code} · ${r.customer}`, ...(typeof p.sourceLocation === 'string' ? { sourceLocation: p.sourceLocation } : {}) }, c);
      const movement = root.fulfillment.sampleMovements.slice(before).find(m => m.sampleId === sample.id && m.kind === 'send') || fail('寄出未登记');
      r.shipments.push({ sampleId: sample.id, sampleCode: sample.code, movementId: movement.id, quantity, unit: sample.unit, carrier: movement.carrier || '', trackingNo: movement.trackingNo || '', at: c.now, actor: c.actorName });
      if (completesRequest) r.state = 'sent';
      if (r.state === 'sent') for (const t of root.tasks) if (t.kind === `sample-request:${r.id}` && !t.done) { t.done = true; t.doneAt = c.now; t.doneBy = c.actorName; }
      root.events.unshift({ id: c.id(), entityType: 'sampleRequest', entityId: r.id, actor: c.actorName, at: c.now, text: `索样 ${r.code} 寄出 ${sample.code} ${quantity} ${sample.unit}${movement.trackingNo ? ' · 运单 ' + movement.trackingNo : ''}${r.state === 'sent' ? '，申请完成' : ''}`, fileIds: [] });
      if (r.state === 'sent' && r.fee && !r.fee.invoiceId && r.requesterId) root.tasks.unshift({ id: c.id(), title: `索样 ${r.code} 已寄出，开具样品费 ${r.fee.amount} ${r.fee.currency}`, due: platformBusinessDate(c.now), done: false, kind: `sample-request-fee:${r.id}`, target: { view: 'samples', section: 'requests', id: r.id }, assigneeIds: [r.requesterId] });
      return { id: r.id };
    }
    case 'sample.request.cancel': {
      const r = find(p.id);
      if (r.state !== 'open') fail('该申请已寄出或已取消', 'PRECONDITION');
      if (r.shipments.length) fail('已部分寄出，请按已寄出数量完成申请', 'PRECONDITION');
      const reason = text(p.reason, '取消原因', true, 500);
      r.state = 'cancelled'; r.cancelled = { reason, at: c.now, actor: c.actorName };
      for (const t of root.tasks) if (t.kind === `sample-request:${r.id}` && !t.done) { t.done = true; t.doneAt = c.now; t.doneBy = c.actorName; }
      root.events.unshift({ id: c.id(), entityType: 'sampleRequest', entityId: r.id, actor: c.actorName, at: c.now, text: `取消索样申请 ${r.code}：${r.cancelled.reason}`, fileIds: [] });
      return { id: r.id };
    }
    case 'sample.request.invoice': {
      const r = find(p.id);
      if (r.state !== 'sent') fail('样品寄出后才能开具样品费', 'PRECONDITION');
      if (!r.fee || !(r.fee.amount > 0)) fail('该申请不收样品费或样品费金额无效', 'PRECONDITION');
      if (r.fee!.invoiceId && root.invoices.some(i => i.id === r.fee!.invoiceId && !i.voidedAt)) fail('样品费已开票', 'CONFLICT');
      if (customerArchived(root, r.customerId)) fail('客户已停用，不能开具样品费发票', 'PRECONDITION');
      const held = relationHoldReason(root, { customerId: r.customerId });
      if (held) fail(held, 'PRECONDITION');
      const number = text(p.number, '发票编号', true, 60), due = day(p.due, '到期日');
      const issuedAt = platformBusinessDate(c.now);
      if (due < issuedAt) fail('到期日不能早于开票日期');
      const numberKey = number.trim().toUpperCase();
      if (root.invoices.some(i => !i.voidedAt && i.code.trim().toUpperCase() === numberKey)) fail('发票编号已使用', 'CONFLICT');
      if (!Array.isArray(p.fileIds) || p.fileIds.length > 50) throw new MistCommandError('VALIDATION', '附件格式无效');
      const fileIds = [...new Set((p.fileIds as unknown[]).map(id => {
        if (typeof id !== 'string' || !id.trim() || id.length > 200) throw new MistCommandError('VALIDATION', '附件格式无效');
        const value = id.trim();
        const f = root.files.find(x => x.id === value) || fail('附件不存在', 'NOT_FOUND');
        return f.id;
      }))];
      if (!fileIds.length) fail('请上传核对后的发票原件', 'PRECONDITION');
      const id = c.id();
      if (root.invoices.length >= 20000) throw new MistCommandError('LIMIT_EXCEEDED', '发票台账已达上限（最多 20000 条），请联系管理员归档后再开票', 409);
      const actorId = c.actorId?.trim() || undefined;
      const invoice: MistInvoice = { id, code: number, orderId: '', order: r.code, customer: r.customer, customerId: r.customerId, due, amount: r.fee!.amount, open: 0, currency: r.fee!.currency, fileIds, issuedById: actorId, issuedAt, financeStatus: 'pending', sampleRequestId: r.id };
      root.invoices.push(invoice);
      r.fee = { ...r.fee!, invoiceId: id, invoiceCode: number };
      for (const t of root.tasks) if (t.kind === `sample-request-fee:${r.id}` && !t.done) { t.done = true; t.doneAt = c.now; t.doneBy = c.actorName; }
      root.events.unshift({ id: c.id(), entityType: 'invoice', entityId: id, actor: c.actorName, at: c.now, text: `开具样品费发票 ${number}（索样 ${r.code}），待财务确认`, fileIds: [] });
      root.events.unshift({ id: c.id(), entityType: 'sampleRequest', entityId: r.id, actor: c.actorName, at: c.now, text: `开具样品费发票 ${number}`, fileIds: [] });
      return { id: r.id, invoiceId: id };
    }
  }
  return fail('未知索样操作');
}
