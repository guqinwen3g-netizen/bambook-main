import { addToRecord } from './numericMap';
/**
 * 客户在手业务交接（2026-10-18）。业务员离职、调岗或客户重新分配时，由主管（relations:admin）把一个客户整体交给新负责人：
 * - 客户负责人改为新负责人；勾选的进行中订单与未结束商机一并改负责人（审批中的订单内容锁定，审批完成后再交接）；
 * - 这些对象上原负责人名下未完成的待办改派给新负责人；
 * - 给新负责人生成一条“接手客户”待办（3 天内核对在手订单、报价、未收款与联系人）；
 * - 交接记录（原负责人、新负责人、原因、清单）留在客户档案，关系智库与客户页均可追溯。
 * 报价没有单独的负责人字段，跟随客户负责人；未勾选的订单保留原负责人。
 */
import { MistCommandError } from './mistWorkspacePure';
import type { MistContext, MistCustomer, MistState } from './mistWorkspace';
import { MIST_BUSINESS_GROUPS, MIST_BUSINESS_GROUP_LABEL, accountOwnedObjects, resolveMember, type MistOwnedObject } from './mistAccounts';
import { reassignInternalDeliveryReceiver } from './mistInternalDelivery';
import { mistBusinessDate } from './mistBusinessClock';
import { riskSource, type RiskRecord } from './mistRisk';
import { mistInvoiceCustomerId } from './mistOpeningBalance';
import { emailAccountAccessible } from './mistEmail';

export type MistCustomerHandover = { id: string; at: string; actor: string; fromId: string; from: string; toId: string; to: string; reason: string; orders: string[]; opportunities: string[]; tasks: number };
/** 成员离职 / 调岗：按账号把名下全部负责对象一次交给新负责人（所有者在成员管理办理）。 */
export type MistAccountHandover = { id: string; at: string; actor: string; fromId: string; from: string; toId: string; to: string; reason: string; counts: Partial<Record<MistOwnedObject['kind'], number>>; objects: string[]; tasks: number };
export type HandoverCommand =
  | { type: 'handover.customer'; payload: { customerId: string; toUserId: string; reason: string; orderIds?: string[]; opportunityIds?: string[] } }
  | { type: 'handover.account'; payload: { fromUserId: string; toUserId: string; reason: string } };
/** 客户交接由主管办理；按账号整体交接涉及全部业务对象，权限 null 由仓储层限定为公司所有者（与成员授权一致）。 */
export const handoverCommandPermission = (c: HandoverCommand) => c.type === 'handover.account' ? null : 'relations:admin';
export const MIST_OWNED_KIND_LABEL: Record<MistOwnedObject['kind'], string> = { customer: '客户', order: '订单', development: '开发案', fabric: '面料寻样', opportunity: '商机', supplier: '供应商经手', internalReceiver: '内部面料接收' };

const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };
const ids = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(String))];
export const customerHandovers = (c: MistCustomer) => (c as MistCustomer & { handovers?: MistCustomerHandover[] }).handovers || [];

/** 可交接的在手对象：未履约完成且未作废/取消的订单（含待收尾款），未结束商机。 */
export function customerHandoverScope(root: MistState, customerId: string) {
  const orders = root.orders.filter(o => o.customerId === customerId && o.state !== '履约完成' && !['void', 'cancelled'].includes(o.governance?.status || ''));
  const opportunities = (root.crm?.opportunities || []).filter(o => o.customerId === customerId && o.stage !== 'won' && o.stage !== 'lost');
  const locked = (o: MistState['orders'][number]) => o.governance?.status === 'pending' || o.governance?.changeDraft?.status === 'pending' || o.governance?.cancellation?.status === 'pending' ? '审批中，审批完成后再交接' : '';
  return { orders, opportunities, locked };
}

const isOpenRisk = (r: RiskRecord) => r.state !== 'Resolved';
function isOpenSampleRequest(root: MistState, r: NonNullable<MistState['sampleRequests']>[number]): boolean {
  if (r.state === 'cancelled') return false;
  if (r.state === 'open') return true;
  // 已寄出的收费索样申请，若尚未开具或原样品费发票已作废，仍属于未闭环状态。
  return !!r.fee && !(r.fee.invoiceId && (root.invoices || []).some(i => i.id === r.fee!.invoiceId && !i.voidedAt));
}
const isPlannedShippingPlan = (p: NonNullable<MistState['fulfillment']['shippingPlans']>[number]) => p.state === 'planned';
function riskOrderId(root: MistState, r: RiskRecord): string | undefined {
  if (r.orderId) return r.orderId;
  const src = riskSource(root, r);
  if (!src) return undefined;
  if (src.kind === 'order') return src.id;
  if (src.kind === 'production') return (root.productions || []).find(p => p.id === src.id)?.orderId || undefined;
  if (src.kind === 'invoice') {
    const inv = (root.invoices || []).find(i => i.id === src.id);
    if (inv?.orderId) return inv.orderId;
    if (inv?.sampleRequestId) return (root.sampleRequests || []).find(sr => sr.id === inv.sampleRequestId)?.orderId || undefined;
  }
  return undefined;
}
function riskDirectCustomerId(root: MistState, r: RiskRecord): string | undefined {
  if (riskOrderId(root, r)) return undefined;
  const src = riskSource(root, r);
  if (!src) return undefined;
  if (src.kind === 'customer') return src.id;
  if (src.kind === 'relation') return (root.market?.relations || []).find(rel => rel.id === src.id)?.customerId || undefined;
  if (src.kind === 'invoice') {
    const inv = (root.invoices || []).find(i => i.id === src.id);
    if (!inv) return undefined;
    // handover.customer 不移交开发案：若开发费发票所属开发案已有明确负责人，不把该风险拆离给新客户负责人。
    if (inv.devId) {
      const dev = (root.devs || []).find(d => d.id === inv.devId);
      if (dev?.ownerId || dev?.owner) return undefined;
    }
    if (inv.sampleRequestId) {
      const sr = (root.sampleRequests || []).find(item => item.id === inv.sampleRequestId);
      if (sr?.orderId) return undefined;
    }
    const cid = mistInvoiceCustomerId(root, inv);
    if (cid) return cid;
    if (inv.sampleRequestId) return (root.sampleRequests || []).find(sr => sr.id === inv.sampleRequestId)?.customerId || undefined;
  }
  return undefined;
}

/** 账号名下的负责人显示名（取已有记录快照）。 */
function snapshotName(root: MistState, id: string) {
  return [...root.customers, ...root.orders, ...(root.devs || []), ...(root.fabrics || []), ...(root.crm?.opportunities || []), ...(root.platform?.risks || []), ...(root.market?.leads || [])].find(r => r.ownerId === id)?.owner
    || (root.market?.suppliers || []).flatMap(s => MIST_BUSINESS_GROUPS.map(g => s.handlers?.[g])).find(h => h?.id === id)?.name
    || (root.email?.accounts || []).find(a => !a.example && !a.removed && a.ownerId === id)?.ownerName
    || (root.platform?.fabricCostSnapshots || []).find(s => s.createdById === id)?.createdBy
    || (root.sampleRequests || []).find(r => r.requesterId === id)?.requester
    || (root.fulfillment?.shippingPlans || []).find(p => p.ownerId === id)?.ownerName
    || (root.fulfillment?.qcTasks || []).find(t => t.assigneeId === id)?.assignee
    || id;
}
const isOpenMarketLead = (l: NonNullable<NonNullable<MistState['market']>['leads']>[number]) => !['Converted', 'Lost'].includes(l.status);
const isOpenQcTask = (t: NonNullable<MistState['fulfillment']['qcTasks']>[number]) => t.state !== 'reported';
/** 业务记录中出现过的全部负责人账号（含已撤销授权的前成员），用于选择“原负责人”。 */
export function accountOwners(root: MistState): Array<{ id: string; name: string; count: number }> {
  const ids = new Set<string>();
  for (const r of [...root.customers, ...root.orders, ...(root.devs || []), ...(root.fabrics || []), ...(root.crm?.opportunities || [])]) if (r.ownerId) ids.add(r.ownerId);
  for (const o of root.orders || []) {
    const draftReceiverId = o.governance?.changeDraft?.contract?.internalSupply?.receiverId;
    if (draftReceiverId) ids.add(draftReceiverId);
  }
  for (const s of root.market?.suppliers || []) for (const g of MIST_BUSINESS_GROUPS) if (s.handlers?.[g]?.id) ids.add(s.handlers[g]!.id);
  const sharedMailAccounts = (root.email?.accounts || []).filter(a => !a.example && !a.removed && a.kind === 'shared' && a.ownerId);
  const openRisks = (root.platform?.risks || []).filter(r => isOpenRisk(r) && r.ownerId);
  const fabricSnapshots = (root.platform?.fabricCostSnapshots || []).filter(s => s.createdById);
  const openSampleRequests = (root.sampleRequests || []).filter(r => isOpenSampleRequest(root, r) && r.requesterId);
  const plannedShippingPlans = (root.fulfillment?.shippingPlans || []).filter(p => isPlannedShippingPlan(p) && p.ownerId);
  const openLeads = (root.market?.leads || []).filter(l => isOpenMarketLead(l) && l.ownerId);
  const openQcTasks = (root.fulfillment?.qcTasks || []).filter(t => isOpenQcTask(t) && t.assigneeId);
  for (const a of sharedMailAccounts) ids.add(a.ownerId!);
  for (const r of openRisks) ids.add(r.ownerId!);
  for (const s of fabricSnapshots) ids.add(s.createdById);
  for (const r of openSampleRequests) ids.add(r.requesterId);
  for (const p of plannedShippingPlans) ids.add(p.ownerId);
  for (const l of openLeads) ids.add(l.ownerId!);
  for (const t of openQcTasks) ids.add(t.assigneeId!);
  return [...ids].map(id => ({
    id,
    name: snapshotName(root, id),
    count: accountOwnedObjects(root, id).length
      + sharedMailAccounts.filter(a => a.ownerId === id).length
      + openRisks.filter(r => r.ownerId === id).length
      + fabricSnapshots.filter(s => s.createdById === id).length
      + openSampleRequests.filter(r => r.requesterId === id).length
      + plannedShippingPlans.filter(p => p.ownerId === id).length
      + openLeads.filter(l => l.ownerId === id).length
      + openQcTasks.filter(t => t.assigneeId === id).length,
  }));
}
/** 整体交接的阻断项：审批中的订单内容锁定（业务员通用，不再按业务组阻断）。 */
export function accountHandoverBlockers(root: MistState, fromId: string, to?: { id: string; name: string; groups: string[] }) {
  const out: string[] = [];
  for (const o of root.orders) if ((o.ownerId === fromId || o.governance?.contract?.internalSupply?.receiverId === fromId || o.governance?.changeDraft?.contract?.internalSupply?.receiverId === fromId) && (o.governance?.status === 'pending' || o.governance?.changeDraft?.status === 'pending' || o.governance?.cancellation?.status === 'pending')) out.push(`订单 ${o.code} 审批中，审批完成后再交接`);
  return out;
}
export const accountHandovers = (root: MistState) => (root as MistState & { memberHandovers?: MistAccountHandover[] }).memberHandovers || [];

function applyAccountHandover(root: MistState, p: Extract<HandoverCommand, { type: 'handover.account' }>['payload'], c: MistContext): { id: string } {
  const fromId = typeof p?.fromUserId === 'string' ? p.fromUserId.trim() : '';
  if (!fromId) fail('请选择原负责人');
  const to = resolveMember(c, p.toUserId, '新负责人');
  if (to.id === fromId) fail('新负责人不能与原负责人相同');
  const reason = typeof p.reason === 'string' ? p.reason.trim() : '';
  if (!reason) fail('请填写交接原因');
  if (reason.length > 1000) fail('交接原因过长');
  const owned = accountOwnedObjects(root, fromId);
  const sharedMailboxes = (root.email?.accounts || []).filter(a => !a.example && !a.removed && a.kind === 'shared' && a.ownerId === fromId);
  const handedOverSharedMailboxIds = new Set(sharedMailboxes.map(a => a.id));
  const openRisks = (root.platform?.risks || []).filter(r => isOpenRisk(r) && r.ownerId === fromId);
  const fabricSnapshots = (root.platform?.fabricCostSnapshots || []).filter(s => s.createdById === fromId);
  const openSampleRequests = (root.sampleRequests || []).filter(r => isOpenSampleRequest(root, r) && r.requesterId === fromId);
  const plannedShippingPlans = (root.fulfillment?.shippingPlans || []).filter(p => isPlannedShippingPlan(p) && p.ownerId === fromId);
  const openLeads = (root.market?.leads || []).filter(l => isOpenMarketLead(l) && l.ownerId === fromId);
  const openQcTasks = (root.fulfillment?.qcTasks || []).filter(t => isOpenQcTask(t) && t.assigneeId === fromId);
  const canHandoverTask = (t: MistState['tasks'][number]): boolean => {
    if (t.done || !t.assigneeIds.includes(fromId)) return false;
    // 私人待办与主管私密督办待办严禁通过整包交接泄露给继任者
    if (t.kind === 'personal' || t.kind === 'supervision') return false;
    // 邮件类待办仅在继任者交接后确实有权访问对应邮箱时改派，防止越权与永久死锁
    if (t.target?.view === 'emails') {
      const msg = t.target.id ? (root.email?.messages || []).find(m => m.id === t.target!.id) : undefined;
      const acc = msg ? (root.email?.accounts || []).find(a => a.id === msg.accountId) : undefined;
      if (!acc || acc.removed) return false;
      if (!handedOverSharedMailboxIds.has(acc.id) && !emailAccountAccessible(acc, to.id)) return false;
    }
    return true;
  };
  const pendingTasks = root.tasks.filter(canHandoverTask);
  if (!owned.length && !pendingTasks.length && !sharedMailboxes.length && !openRisks.length && !fabricSnapshots.length && !openSampleRequests.length && !plannedShippingPlans.length && !openLeads.length && !openQcTasks.length) fail('该账号名下没有负责对象或未完成待办，无需交接');
  const entry = c.members?.find(m => m.id === to.id);
  const blockers = accountHandoverBlockers(root, fromId, { id: to.id, name: to.name, groups: entry?.groups || [] });
  if (blockers.length) fail(blockers.join('；'), 'PRECONDITION');
  const from = snapshotName(root, fromId);
  const note = `成员交接 · 负责人：${from}→${to.name}：${reason}`;
  const event = (entityType: string, entityId: string) => root.events.unshift({ id: c.id(), entityType, entityId, actor: c.actorName, at: c.now, text: note, fileIds: [] });
  for (const r of root.customers) if (r.ownerId === fromId) { r.ownerId = to.id; r.owner = to.name; event('customer', r.id); }
  for (const r of root.orders) if (r.ownerId === fromId) { r.ownerId = to.id; r.owner = to.name; event('order', r.id); }
  for (const r of root.devs || []) if (r.ownerId === fromId) { r.ownerId = to.id; r.owner = to.name; event('development', r.id); }
  for (const r of root.fabrics || []) if (r.ownerId === fromId) { r.ownerId = to.id; r.owner = to.name; event('fabric', r.id); }
  for (const r of root.crm?.opportunities || []) if (r.ownerId === fromId) { r.ownerId = to.id; r.owner = to.name; }
  for (const s of root.market?.suppliers || []) { let changed = false; for (const g of MIST_BUSINESS_GROUPS) if (s.handlers?.[g]?.id === fromId) { s.handlers[g] = { id: to.id, name: to.name }; changed = true; } if (changed) event('supplier', s.id); }
  for (const r of openRisks) { r.ownerId = to.id; r.owner = to.name; r.updatedAt = c.now; event('risk', r.id); }
  for (const s of fabricSnapshots) { s.createdById = to.id; s.createdBy = to.name; event('pricing', s.id); }
  for (const r of openSampleRequests) { r.requesterId = to.id; r.requester = to.name; event('sampleRequest', r.id); }
  for (const p of plannedShippingPlans) { p.ownerId = to.id; p.ownerName = to.name; p.updatedAt = c.now; event('shippingPlan', p.id); }
  for (const l of openLeads) { l.ownerId = to.id; l.owner = to.name; l.updatedAt = c.now; event('lead', l.id); }
  for (const t of openQcTasks) { t.assigneeId = to.id; t.assignee = to.name; event('qc', t.id); }
  // The named receiver is a responsibility, not a commercial term: move it in the live contract, approved snapshot,
  // and any draft/rejected changeDraft together so the order stays consistent and no departed receiver lingers.
  for (const r of root.orders) {
    const g = r.governance;
    if (!g || !owned.some(o => o.kind === 'internalReceiver' && o.id === r.id)) continue;
    let movedReceiver = false;
    for (const contract of [g.contract, g.approvedSnapshot?.contract, g.changeDraft?.contract]) {
      if (contract?.internalSupply?.receiverId === fromId) {
        contract.internalSupply.receiverId = to.id;
        contract.receiver = `成衣 / ${to.name}`;
        movedReceiver = true;
      }
    }
    if (movedReceiver) event('order', r.id);
  }
  for (const t of pendingTasks) t.assigneeIds = [...new Set(t.assigneeIds.map(id => id === fromId ? to.id : id))];
  // Hand over shared mailbox ownership so departing staff do not leave company shared mailboxes orphaned.
  for (const mailbox of sharedMailboxes) {
    mailbox.ownerId = to.id;
    mailbox.ownerName = to.name;
    const nextMemberIds = (mailbox.memberIds || []).filter(id => id !== to.id && id !== fromId);
    mailbox.memberIds = nextMemberIds;
    mailbox.memberNames = nextMemberIds.map(id => (root.members || []).find(m => m.userId === id)?.name || c.members?.find(m => m.id === id)?.name || id);
    root.events.unshift({ id: c.id(), entityType: 'email', entityId: mailbox.id, actor: c.actorName, at: c.now, text: `成员交接 · 共享邮箱管理权：${from}→${to.name}：${reason}`, fileIds: [] });
  }
  // Internal deliveries name one exact receiver; reassign the still-open ones so the goods are not stranded.
  for (const moved of reassignInternalDeliveryReceiver(root, fromId, to, { at: c.now, actor: c.actorName, reason })) root.events.unshift({ id: c.id(), entityType: 'order', entityId: moved.orderId, actor: c.actorName, at: c.now, text: `内部交付接收人：${moved.from}→${to.name}：${reason}`, fileIds: [] });
  const counts: MistAccountHandover['counts'] = {};
  for (const o of owned) addToRecord(counts, o.kind, 1);
  const extraObjects = [
    ...sharedMailboxes.map(a => `共享邮箱管理权 ${a.displayName} (${a.address})`),
    ...openRisks.map(r => `风险负责人 ${r.title}`),
    ...fabricSnapshots.map(s => `面料核价快照 ${s.code}${s.fabricName ? ` · ${s.fabricName}` : ''}`),
    ...openSampleRequests.map(r => `索样申请人 ${r.code} · ${r.customer}`),
    ...plannedShippingPlans.map(p => `出运计划负责人 ${p.code} · ${p.customer}`),
    ...openLeads.map(l => `市场线索 ${l.company || l.name}`),
    ...openQcTasks.map(t => `QC 任务 ${t.code}`),
  ];
  const record: MistAccountHandover = { id: c.id(), at: c.now, actor: c.actorName, fromId, from, toId: to.id, to: to.name, reason, counts, objects: [...owned.map(o => `${o.role} ${o.label}`), ...extraObjects], tasks: pendingTasks.length };
  ((root as MistState & { memberHandovers?: MistAccountHandover[] }).memberHandovers ||= []).push(record);
  const summaryParts = Object.entries(counts).map(([k, n]) => `${MIST_OWNED_KIND_LABEL[k as MistOwnedObject['kind']]} ${n}`);
  if (sharedMailboxes.length) summaryParts.push(`共享邮箱 ${sharedMailboxes.length}`);
  if (openRisks.length) summaryParts.push(`未关闭风险 ${openRisks.length}`);
  if (fabricSnapshots.length) summaryParts.push(`面料核价快照 ${fabricSnapshots.length}`);
  if (openSampleRequests.length) summaryParts.push(`未结索样 ${openSampleRequests.length}`);
  if (plannedShippingPlans.length) summaryParts.push(`计划中出运计划 ${plannedShippingPlans.length}`);
  if (openLeads.length) summaryParts.push(`未结市场线索 ${openLeads.length}`);
  if (openQcTasks.length) summaryParts.push(`未完成 QC 任务 ${openQcTasks.length}`);
  const summary = summaryParts.join('、') || '无负责对象';
  root.events.unshift({ id: c.id(), entityType: 'workspace', entityId: fromId, actor: c.actorName, at: c.now, text: `成员交接：${from}→${to.name}；${summary}；改派待办 ${pendingTasks.length} 条。原因：${reason}`, fileIds: [] });
  const due = mistBusinessDate(new Date(Date.parse(c.now) + 3 * 86400000));
  root.tasks.unshift({ id: c.id(), title: `接手 ${from} 的业务（${summary}）：核对在手订单、报价、未收款与供应商`, due, done: false, kind: 'account-handover', target: { view: 'relations' }, assigneeIds: [to.id] });
  return { id: record.id };
}

export function applyHandoverCommand(root: MistState, command: HandoverCommand, c: MistContext): { id: string } {
  if (!command || typeof command.type !== 'string' || !command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) {
    throw new MistCommandError('VALIDATION', '请求参数格式无效');
  }
  if (command.type === 'handover.account') return applyAccountHandover(root, command.payload, c);
  if (command.type !== 'handover.customer') return fail('未知交接操作');
  const p = command.payload || ({} as Extract<HandoverCommand, { type: 'handover.customer' }>['payload']);
  const customer = root.customers.find(x => x.id === p.customerId) || fail('客户不存在', 'NOT_FOUND');
  if ((root.market?.relations || []).some(r => r.customerId === customer.id && r.status === 'archived')) {
    fail('客户已停用，请先恢复关系档案后再办理交接', 'PRECONDITION');
  }
  const to = resolveMember(c, p.toUserId, '新负责人');
  const reason = typeof p.reason === 'string' ? p.reason.trim() : '';
  if (!reason) fail('请填写交接原因');
  if (reason.length > 1000) fail('交接原因过长');
  const scope = customerHandoverScope(root, customer.id);
  const orders = ids(p.orderIds).map(id => scope.orders.find(o => o.id === id) || fail('订单不属于该客户或已完成，不能交接'));
  const opportunities = ids(p.opportunityIds).map(id => scope.opportunities.find(o => o.id === id) || fail('商机不属于该客户或已结束，不能交接'));
  for (const o of orders) { const why = scope.locked(o); if (why) fail(`订单 ${o.code} ${why}`, 'PRECONDITION'); }
  const changedOrders = orders.filter(o => o.ownerId !== to.id), changedOpps = opportunities.filter(o => o.ownerId !== to.id);
  if (customer.ownerId === to.id && !changedOrders.length && !changedOpps.length) fail(`${to.name} 已是该客户及所选业务的负责人`);
  const fromId = customer.ownerId, from = customer.owner;
  const customerChanging = fromId !== to.id;
  const selectedOrderIds = new Set(orders.map(o => o.id));
  // 改派指向这些对象、且由原负责人（客户或所交接订单/商机的负责人）处理的未完成待办。
  const relation = root.market?.relations?.find(r => r.customerId === customer.id);
  const previous = new Set([fromId, ...changedOrders.map(o => o.ownerId), ...changedOpps.map(o => o.ownerId)].filter(id => id && id !== to.id));
  const previousNames = new Set([from, ...changedOrders.map(o => o.owner), ...changedOpps.map(o => o.owner)].filter(name => !!name && name !== to.name));
  const changedRisks = (root.platform?.risks || []).filter(r => {
    if (!isOpenRisk(r) || r.ownerId === to.id) return false;
    const orderId = riskOrderId(root, r);
    const inScope = orderId ? selectedOrderIds.has(orderId) : (customerChanging && riskDirectCustomerId(root, r) === customer.id);
    if (!inScope) return false;
    return r.ownerId ? previous.has(r.ownerId) : (!!r.owner && previousNames.has(r.owner));
  });
  const changedSampleRequests = (root.sampleRequests || []).filter(sr => {
    if (!isOpenSampleRequest(root, sr) || sr.customerId !== customer.id || sr.requesterId === to.id) return false;
    const inScope = sr.orderId ? selectedOrderIds.has(sr.orderId) : customerChanging;
    if (!inScope) return false;
    return !!sr.requesterId && previous.has(sr.requesterId);
  });
  const changedShippingPlans = (root.fulfillment?.shippingPlans || []).filter(plan => {
    if (!isPlannedShippingPlan(plan) || plan.customerId !== customer.id || plan.ownerId === to.id) return false;
    const lines = plan.lines || [];
    const inScope = lines.length
      ? lines.some(l => selectedOrderIds.has(l.orderId))
        && lines.every(l => selectedOrderIds.has(l.orderId) || root.orders.find(o => o.id === l.orderId)?.ownerId === to.id)
      : customerChanging;
    if (!inScope) return false;
    return !!plan.ownerId && previous.has(plan.ownerId);
  });
  const objects = new Set([
    customer.id,
    ...(relation ? [relation.id] : []),
    ...changedOrders.map(o => o.id),
    ...changedOpps.map(o => o.id),
    ...changedRisks.map(r => r.id),
    ...changedSampleRequests.map(sr => sr.id),
    ...changedShippingPlans.map(plan => plan.id),
  ]);
  let tasks = 0;
  for (const t of root.tasks) {
    // customerId is a navigation anchor, not proof that a specific order/opportunity was selected.
    const targetId = t.target?.id || t.target?.customerId || '';
    if (t.done || t.kind === 'personal' || t.kind === 'supervision' || !objects.has(targetId)) continue;
    if (!t.assigneeIds.some(id => previous.has(id))) continue;
    t.assigneeIds = [...new Set(t.assigneeIds.map(id => previous.has(id) ? to.id : id))]; tasks++;
  }
  customer.ownerId = to.id; customer.owner = to.name;
  for (const o of changedOrders) { root.events.unshift({ id: c.id(), entityType: 'order', entityId: o.id, actor: c.actorName, at: c.now, text: `客户交接 · 负责人：${o.owner || '未指定'}→${to.name}：${reason}`, fileIds: [] }); o.owner = to.name; o.ownerId = to.id; }
  for (const o of changedOpps) { o.owner = to.name; o.ownerId = to.id; }
  for (const r of changedRisks) { root.events.unshift({ id: c.id(), entityType: 'risk', entityId: r.id, actor: c.actorName, at: c.now, text: `客户交接 · 负责人：${r.owner || '未指定'}→${to.name}：${reason}`, fileIds: [] }); r.owner = to.name; r.ownerId = to.id; r.updatedAt = c.now; }
  for (const sr of changedSampleRequests) { root.events.unshift({ id: c.id(), entityType: 'sampleRequest', entityId: sr.id, actor: c.actorName, at: c.now, text: `客户交接 · 申请人：${sr.requester || '未指定'}→${to.name}：${reason}`, fileIds: [] }); sr.requester = to.name; sr.requesterId = to.id; }
  for (const plan of changedShippingPlans) { root.events.unshift({ id: c.id(), entityType: 'shippingPlan', entityId: plan.id, actor: c.actorName, at: c.now, text: `客户交接 · 负责人：${plan.ownerName || '未指定'}→${to.name}：${reason}`, fileIds: [] }); plan.ownerName = to.name; plan.ownerId = to.id; plan.updatedAt = c.now; }
  const record: MistCustomerHandover = { id: c.id(), at: c.now, actor: c.actorName, fromId, from, toId: to.id, to: to.name, reason, orders: changedOrders.map(o => o.code), opportunities: changedOpps.map(o => o.title), tasks };
  ((customer as MistCustomer & { handovers?: MistCustomerHandover[] }).handovers ||= []).push(record);
  const heading=fromId===to.id?`在手业务交接给 ${to.name}`:`客户交接：${from || '未指定'}→${to.name}`;
  const extraCounts = [
    changedRisks.length ? `、未关闭风险 ${changedRisks.length} 条` : '',
    changedSampleRequests.length ? `、未结索样 ${changedSampleRequests.length} 笔` : '',
    changedShippingPlans.length ? `、计划中出运计划 ${changedShippingPlans.length} 份` : '',
  ].join('');
  const summary = `${heading}；订单 ${record.orders.length} 张${record.orders.length ? `（${record.orders.join('、')}）` : ''}、商机 ${record.opportunities.length} 个${extraCounts}、改派待办 ${tasks} 条。原因：${reason}`;
  for (const entityId of new Set([customer.id, relation?.id].filter(Boolean) as string[])) root.events.unshift({ id: c.id(), entityType: entityId === customer.id ? 'customer' : 'relation', entityId, actor: c.actorName, at: c.now, text: summary, fileIds: [] });
  const due = mistBusinessDate(new Date(Date.parse(c.now) + 3 * 86400000));
  root.tasks.unshift({ id: c.id(), title: `接手客户 · ${customer.name}`, due, done: false, kind: 'customer-handover', target: { view: 'relations', id: relation?.id || customer.id }, assigneeIds: [to.id] });
  return { id: record.id };
}
