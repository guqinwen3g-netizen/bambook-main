import { describe, it, expect } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from './mistWorkspace';
import { applyRiskCommand, riskSignals, pendingEscalation, getRiskReviews, riskEffectiveLevel, riskBusinessOwner, riskHandleBlocker } from './mistRisk';
import { fabricStagedFixture } from '../mist/__tests__/fabricStaged';
import { platformCommandPermission } from './mistPlatform';
import { platformBusinessDate } from './mistPlatform';

type Access = { all?: boolean; orders?: boolean; customers?: boolean; reviewers?: string[] };
/** 默认是持风险写权限的处理人（主管 / 财务）；业务员用 all:false 并只给订单 / 客户写权限。 */
function ctx(actorName = '顾言', now = '2026-10-14T02:00:00.000Z', access: Access = {}): MistContext {
  let n = 0;
  return { id: () => `risk-${actorName}-${++n}`, now, actorName, actorId: 'id-' + actorName, authority: { supplier: {}, risk: { all: access.all ?? true, orders: access.orders ?? true, customers: access.customers ?? true }, riskReviewerIds: access.reviewers ?? ['id-周经理'] } } as MistContext;
}
const sales = (name: string, access: Access = {}) => ctx(name, undefined, { all: false, orders: true, customers: true, ...access });
const run = (s: MistState, command: any, c: MistContext) => applyMistCommand(s, command, c);
function demo() { const c = ctx(); return { c, state: createMistState(c, 'demo'), day: platformBusinessDate(c.now) }; }

describe('风险预警只从真实记录推出', () => {
  it('演示公司：逾期应收、往来冻结、认证过期都能识别，且不改来源记录', () => {
    const { state, day } = demo(); const before = JSON.stringify(state);
    const s = riskSignals(state, day);
    expect(s.some(x => x.type === 'credit' && x.source.kind === 'relation')).toBe(true);
    expect(s.some(x => x.type === 'compliance' && x.key.startsWith('cert-expired:'))).toBe(true);
    expect(new Set(s.map(x => x.key)).size).toBe(s.length);
    expect(JSON.stringify(state)).toBe(before);
  });
  it('发票逾期按原币写依据，超过 30 天为严重', () => {
    const { state } = demo(); const inv = state.invoices.find(i => i.open > 0)!; expect(inv).toBeTruthy();
    inv.due = '2026-09-01';
    const sig = riskSignals(state, '2026-10-14').find(x => x.key === 'invoice-overdue:' + inv.id)!;
    expect(sig.level).toBe('critical'); expect(sig.basis).toContain(inv.currency); expect(sig.orderId).toBe(inv.orderId);
    inv.open = 0; expect(riskSignals(state, '2026-10-14').some(x => x.key === 'invoice-overdue:' + inv.id)).toBe(false);
  });
});

describe('预警覆盖：交期无法核对、认证未登记、授信超限、委外超耗、样品逾期未还、客诉未处置', () => {
  const day = '2026-10-14';
  const production = (state: MistState, due: string, risk = '') => state.productions.push({ id: 'p-due', code: 'PR-DUE', orderId: state.orders[0].id, lineId: '', order: state.orders[0].code, name: '面料', factory: '染厂', qty: 100, due, pct: 30, img: 'fabric', col: 'sew', risk } as MistState['productions'][number]);
  it('交期不是有效日期时不再静默：给出「交期无法核对」，不算逾期，且保留生产风险说明', () => {
    const { state } = demo(); production(state, '2026/11/01', '工厂排期紧张');
    const keys = () => riskSignals(state, day).map(x => x.key);
    const invalid = riskSignals(state, day).find(x => x.key === 'production-due-invalid:p-due')!;
    expect(invalid).toMatchObject({ type: 'delivery', level: 'warning', source: { kind: 'production', id: 'p-due' } }); expect(invalid.basis).toContain('2026/11/01');
    expect(keys()).toContain('production-risk:p-due'); expect(keys()).not.toContain('production-late:p-due');
    state.productions.find(p => p.id === 'p-due')!.due = '2026-02-30';
    expect(keys()).toContain('production-due-invalid:p-due');
    state.productions.find(p => p.id === 'p-due')!.due = '2026-10-01';
    expect(keys()).toContain('production-late:p-due'); expect(keys()).not.toContain('production-due-invalid:p-due');
  });
  it('生产进度已达 100% 且未标记完工仍逾期时，依据区分“待尾检/待完工确认”而不改触发规则', () => {
    const { state } = demo();
    state.productions.push({ id: 'p-100', code: 'PR-100', orderId: state.orders[0].id, lineId: '', order: state.orders[0].code, name: '外套大货', factory: '成衣厂', qty: 200, due: '2026-10-10', pct: 100, img: 'coat', col: 'pack', risk: '' } as MistState['productions'][number]);
    state.productions.push({ id: 'p-30', code: 'PR-30', orderId: state.orders[0].id, lineId: '', order: state.orders[0].code, name: '衬衣大货', factory: '成衣厂', qty: 200, due: '2026-10-10', pct: 30, img: 'shirt', col: 'sew', risk: '' } as MistState['productions'][number]);
    const sig100 = riskSignals(state, day).find(x => x.key === 'production-late:p-100')!;
    const sig30 = riskSignals(state, day).find(x => x.key === 'production-late:p-30')!;
    expect(sig100).toMatchObject({ type: 'delivery', level: 'warning', title: '外套大货 超过工厂交期 4 天' });
    expect(sig100.basis).toContain('进度已达 100%，待尾检/待完工确认');
    expect(sig30.basis).toContain('进度 30%');
    expect(sig30.basis).not.toContain('待尾检');
    state.productions.find(p => p.id === 'p-100')!.col = 'done';
    expect(riskSignals(state, day).find(x => x.key === 'production-late:p-100')).toBeUndefined();
    state.productions.push({ id: 'p-nan', code: 'PR-NAN', orderId: state.orders[0].id, lineId: '', order: state.orders[0].code, name: '脏进度单', factory: '成衣厂', qty: 100, due: '2026-10-10', pct: Number.NaN, img: 'coat', col: 'sew', risk: '' } as MistState['productions'][number]);
    const sigNan = riskSignals(state, day).find(x => x.key === 'production-late:p-nan')!;
    expect(sigNan.basis).toContain('进度未记录');
    expect(sigNan.basis).not.toContain('NaN');
  });
  it('合作中未登记任何认证可见：有业务为警告、无业务为提示；登记认证或服务商不报', () => {
    const { state } = demo();
    const supplier = (id: string, type: string) => state.market!.suppliers.push({ id, code: id, name: id, type, country: '中国', address: '', capabilities: '', capacity: 0, capacityUnit: '', leadDays: 0, status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' } as MistState['market']['suppliers'][number]);
    supplier('sup-nocert', '染整'); supplier('sup-service', '服务商');
    const signal = (id: string) => riskSignals(state, day).find(x => x.key === 'cert-missing:' + id);
    expect(signal('sup-nocert')).toMatchObject({ type: 'compliance', level: 'info', source: { kind: 'supplier', id: 'sup-nocert' } });
    expect(signal('sup-service')).toBeUndefined();
    state.fulfillment!.purchases.push({ id: 'po-nocert', supplierId: 'sup-nocert', state: 'approved', quantity: 100, received: 40 } as MistState['fulfillment']['purchases'][number]);
    expect(signal('sup-nocert')).toMatchObject({ level: 'warning' }); expect(signal('sup-nocert')!.basis).toContain('在手采购 1 张');
    state.market!.suppliers.find(s => s.id === 'sup-nocert')!.certificates = [{ id: 'cert-1', name: 'GOTS', number: 'G-1', issuer: 'CU', validUntil: '2027-10-01', fileIds: [], updatedAt: '2026-10-01T00:00:00Z' }];
    expect(signal('sup-nocert')).toBeUndefined();
  });
  it('客户授信超限：只比同币种已确认应收；额度内、跨币种与待财务确认票据不计', () => {
    const { state } = demo();
    state.customers.push({ id: 'c-credit', name: '授信客户', code: 'CC', country: '', city: '', industry: '', owner: '顾言', ownerId: 'id-顾言', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 1000, since: '' });
    const invoice = (id: string, open: number, currency = 'USD', extra: Record<string, unknown> = {}) => state.invoices.push({ id, code: id, orderId: '', order: '', customer: '授信客户', customerId: 'c-credit', due: '2026-12-01', amount: open, open, currency, ...extra } as MistState['invoices'][number]);
    const over = () => riskSignals(state, day).find(x => x.key === 'credit-over:c-credit');
    invoice('inv-1', 600); invoice('inv-2', 500); invoice('inv-cny', 9000, 'CNY'); invoice('inv-pending', 900, 'USD', { financeStatus: 'pending' });
    expect(over()).toMatchObject({ type: 'credit', level: 'warning', source: { kind: 'customer', id: 'c-credit' } });
    expect(over()!.basis).toContain('USD 1100.00'); expect(over()!.basis).toContain('超出 100.00');
    state.invoices.find(i => i.id === 'inv-2')!.open = 300;
    expect(over()).toBeUndefined();
    state.customers.find(c => c.id === 'c-credit')!.creditLimit = 0;
    expect(over()).toBeUndefined();
  });
  it('委外超耗未带入结算时预警；约定内不报，争议已带入待复核结算后不重复报警', () => {
    type Staged = ReturnType<typeof fabricStagedFixture>;
    const count = (f: Staged) => f.run({ type: 'fulfillment.materials.confirm', payload: { kind: 'direct', id: f.deliver(), acceptedQuantity: 3800, rejectedQuantity: 0, expectedReceivingRevision: 0, evidence: '染厂验坯' } });
    const receive = (f: Staged, quantity: number) => f.run({ type: 'fulfillment.procurement.receive', payload: { id: f.dyeing, quantity, rejected: 0, destination: 'warehouse', location: '上海仓', date: '2026-10-13', evidence: '码单', fileIds: [] } }).id!;
    const over = (f: Staged) => riskSignals(f.state, '2026-10-13').find(x => x.key === 'over-loss:' + f.dyeing);
    const within = fabricStagedFixture({ lossPercent: 5 }); count(within); within.release(); receive(within, 3610);
    expect(over(within)).toBeUndefined();
    const f = fabricStagedFixture({ lossPercent: 5 }); count(f); f.release();
    const receiptId = receive(f, 3550);
    expect(over(f)).toMatchObject({ type: 'quality', level: 'warning', source: { kind: 'supplier', id: 'dyer' } }); expect(over(f)!.basis).toContain('516.00');
    f.run({ type: 'payable.settlement.submit', payload: { purchaseId: f.dyeing, receiptIds: [receiptId], final: true } });
    expect(f.state.payables!.settlements!.some(x => x.purchaseId === f.dyeing && x.disputes.some(d => d.overLoss))).toBe(true);
    expect(over(f)).toBeUndefined();
  });
  it('样品逾期未还：预计归还日已过且仍有未还量才报；还清或非订单来源不报', () => {
    const { state } = demo(); const order = state.orders[0];
    const sample = (id: string, source: unknown) => state.fulfillment!.samples.push({ id, code: id, name: '先锋样', category: '面料', form: '米样', unit: '米', quantity: 5, available: 0, location: '版房', size: '', color: '', source, fileIds: [], note: '', createdAt: '2026-10-01T00:00:00Z' } as MistState['fulfillment']['samples'][number]);
    const lend = (id: string, sampleId: string, expectedReturn: string) => state.fulfillment!.sampleMovements.push({ id, sampleId, kind: 'lend', quantity: 5, person: '沈禾', location: '版房', note: '', at: '2026-10-01T02:00:00Z', actor: '顾言', expectedReturn } as MistState['fulfillment']['sampleMovements'][number]);
    const overdue = (id: string) => riskSignals(state, day).find(x => x.key === 'sample-overdue:' + id);
    sample('smp-1', { kind: 'orderLine', orderId: order.id, lineId: '' }); lend('lend-1', 'smp-1', '2026-10-05');
    expect(overdue('lend-1')).toMatchObject({ type: 'other', level: 'warning', source: { kind: 'order', id: order.id } }); expect(overdue('lend-1')!.basis).toContain('5 米');
    state.fulfillment!.sampleMovements.push({ id: 'ret-1', sampleId: 'smp-1', kind: 'return', loanId: 'lend-1', quantity: 5, person: '沈禾', location: '版房', note: '', at: '2026-10-10T02:00:00Z', actor: '顾言' } as MistState['fulfillment']['sampleMovements'][number]);
    expect(overdue('lend-1')).toBeUndefined();
    sample('smp-2', { kind: 'manual', description: '客户来样' }); lend('lend-2', 'smp-2', '2026-10-05');
    expect(overdue('lend-2')).toBeUndefined();
  });
  it('客诉已登记但尚无处置才报；形成处置后消失', () => {
    const { state } = demo(); const order = state.orders[0];
    state.platform!.claims.push({ id: 'clm-1', code: 'CLM-1', orderId: order.id, invoiceId: '', problem: '色差超标', fileIds: [], state: 'Registered', createdAt: '2026-10-01T02:00:00Z', dispositions: [] } as MistState['platform']['claims'][number]);
    const unhandled = () => riskSignals(state, day).find(x => x.key === 'claim-unhandled:clm-1');
    expect(unhandled()).toMatchObject({ type: 'other', level: 'warning', source: { kind: 'order', id: order.id } }); expect(unhandled()!.basis).toContain('色差超标');
    state.platform!.claims[0].dispositions.push({ id: 'd-1', state: 'Draft' } as never);
    expect(unhandled()).toBeUndefined();
  });
});

describe('风险登记与处理闭环', () => {
  it('本人登记绑定账号，指派他人姓名不猜账号，接手后绑定实际处理人', () => {
    const { state, order, owner } = owned(), me = sales(owner), manager = ctx('周经理');
    const mine = run(state, save(order.id, owner), me).state;
    expect(mine.platform.risks[0]).toMatchObject({ owner, ownerId: me.actorId });
    const assigned = run(state, { ...save(order.id, owner), payload: { ...save(order.id, owner).payload, ownerId: 'forged-account' } }, manager).state;
    expect(assigned.platform.risks[0].ownerId).toBeUndefined();
    const id = assigned.platform.risks[0].id;
    const accepted = run(assigned, { type: 'platform.risk.transition', payload: { id, state: 'Acknowledged', resolution: '' } }, me).state;
    expect(accepted.platform.risks[0]).toMatchObject({ owner, ownerId: me.actorId });
    const taken = run(assigned, { type: 'platform.risk.transition', payload: { id, state: 'Acknowledged', resolution: '' } }, manager).state;
    expect(taken.platform.risks[0]).toMatchObject({ owner: manager.actorName, ownerId: manager.actorId });
  });
  it('没有账号的上下文不按姓名产生账号绑定', () => {
    const { state, order, owner } = owned(), c = ctx(owner); delete c.actorId;
    const risks = state.platform!.risks;
    applyRiskCommand(state, risks, save(order.id, owner), c);
    expect(risks[0].ownerId).toBeUndefined();
  });
  it('同一预警只允许一条未关闭风险；关闭后可再次登记', () => {
    const { state, c, day } = demo(); const sig = riskSignals(state, day).find(x => x.level !== 'critical' && !state.platform!.risks.some(r => r.signalKey === x.key))!;
    const save = { type: 'platform.risk.save', payload: { title: sig.title, level: sig.level, basis: sig.basis, owner: '顾言', type: sig.type, source: { kind: sig.source.kind, id: sig.source.id }, signalKey: sig.key } };
    const a = run(state, save, c); const id = a.result.id!;
    const row = a.state.platform!.risks.find(r => r.id === id)!;
    expect(row.source?.label).toBe(sig.source.label); expect(row.orderId).toBe(sig.orderId); expect(row.state).toBe('Open'); expect(row.ownerId).toBe(c.actorId);
    expect(() => run(a.state, save, c)).toThrow(/已登记/);
    let s = run(a.state, { type: 'platform.risk.transition', payload: { id, state: 'Acknowledged', resolution: '' } }, c).state;
    s = run(s, { type: 'platform.risk.transition', payload: { id, state: 'Resolved', resolution: '客户已付款，银行水单已核对' } }, c).state;
    expect(s.platform!.risks.find(r => r.id === id)!.closedBy).toBe('顾言');
    expect(() => run(s, save, c)).not.toThrow();
  });
});

/** 演示订单：负责人即业务员；另一位业务员不负责该订单。 */
/** 合成订单：负责人已绑定稳定账号（服务端在负责人本人建单 / 改为本人时绑定，见 bindSourceOwners）。 */
function owned() {
  const { state } = demo(); const order = state.orders.find(o => o.owner)!; const owner = order.owner, other = '另一业务员';
  expect(order).toBeTruthy(); expect(state.orders.some(o => o.owner === other)).toBe(false);
  order.ownerId = 'id-' + owner;
  return { state, order, owner, other };
}
const save = (orderId: string, owner: string, level = 'warning') => ({ type: 'platform.risk.save', payload: { orderId, title: level === 'critical' ? '尾款逾期严重' : '交期风险', level, basis: '厂方回复延误', owner, type: 'delivery' } });
function inProgress(s: MistState, id: string, c: MistContext) {
  s = run(s, { type: 'platform.risk.transition', payload: { id, state: 'Acknowledged', resolution: '我来跟' } }, c).state;
  return run(s, { type: 'platform.risk.plan', payload: { id, plan: '与客户确认付款计划', planDue: '2026-10-20' } }, c).state;
}

describe('风险分级权限：业务员只管理本人客户 / 订单的风险', () => {
  it('业务员可登记、接手、推进并直接关闭本人订单的低风险', () => {
    const { state, order, owner } = owned(), me = sales(owner);
    let s = run(state, save(order.id, owner), me).state; const id = s.platform!.risks[0].id;
    s = inProgress(s, id, me);
    s = run(s, { type: 'platform.risk.transition', payload: { id, state: 'Resolved', resolution: '工厂加班追回交期，客户确认' } }, me).state;
    expect(s.platform!.risks[0]).toMatchObject({ state: 'Resolved', closedBy: owner }); expect(s.platform!.risks[0].disposition).toBeUndefined();
  });
  it('他人订单、缺少订单写权限、指定他人为负责人、无客户主线的供应商来源，都在服务端拒绝', () => {
    const { state, order, owner, other } = owned();
    expect(() => run(state, save(order.id, other), sales(other))).toThrow(/本人负责/);
    expect(() => run(state, save(order.id, owner), sales(owner, { orders: false }))).toThrow(/本人负责/);
    expect(() => run(state, save(order.id, other), sales(owner))).toThrow(/负责人须为本人/);
    const supplier = state.market!.suppliers[0];
    expect(() => run(state, { type: 'platform.risk.save', payload: { title: '供应商认证', level: 'warning', basis: 'x', owner, source: { kind: 'supplier', id: supplier.id } } }, sales(owner))).toThrow(/本人负责/);
    // 主管登记后，他人不能接手抢走、推进或关闭本人以外订单的风险。
    let s = run(state, save(order.id, owner), ctx('周经理')).state; const id = s.platform!.risks[0].id;
    for (const cmd of [{ type: 'platform.risk.transition', payload: { id, state: 'Acknowledged', resolution: '' } }, { type: 'platform.risk.plan', payload: { id, plan: 'x' } }]) expect(() => run(s, cmd, sales(other))).toThrow(/本人负责/);
    s = inProgress(s, id, sales(owner));
    for (const cmd of [{ type: 'platform.risk.transition', payload: { id, state: 'Resolved', resolution: 'x' } }, { type: 'platform.risk.escalate', payload: { id, action: 'waive', reason: 'x' } }]) expect(() => run(s, cmd, sales(other))).toThrow(/本人负责/);
    expect(s.platform!.risks[0].owner).toBe(owner);
  });
  it('客户来源按客户负责人判断，需要客户档案写权限', () => {
    const { state } = demo(); const cu = state.customers.find(x => x.owner)!; cu.ownerId = 'id-' + cu.owner;
    const cmd = { type: 'platform.risk.save', payload: { title: '客户信用', level: 'warning', basis: 'x', owner: cu.owner, type: 'credit', source: { kind: 'customer', id: cu.id } } };
    expect(run(state, cmd, sales(cu.owner)).state.platform!.risks[0].source).toMatchObject({ kind: 'customer', id: cu.id });
    expect(() => run(state, cmd, sales(cu.owner, { customers: false }))).toThrow(/本人负责/);
  });
});

describe('高风险关闭、豁免、带风险放行走部门主管审批，结果回到原风险', () => {
  const setup = () => { const { state, order, owner } = owned(), me = sales(owner); let s = run(state, save(order.id, owner, 'critical'), me).state; const id = s.platform!.risks[0].id; s = inProgress(s, id, me); return { s, id, me, owner }; };
  it('高风险不能直接关闭（业务员和主管都不行），申请不能指定审批人、不能没有主管、不能自审', () => {
    const { s, id, me } = setup();
    expect(() => run(s, { type: 'platform.risk.transition', payload: { id, state: 'Resolved', resolution: 'x' } }, me)).toThrow(/高风险/);
    expect(() => run(s, { type: 'platform.risk.transition', payload: { id, state: 'Resolved', resolution: 'x' } }, ctx('周经理'))).toThrow(/高风险/);
    expect(() => run(s, { type: 'platform.risk.escalate', payload: { id, action: 'close', reason: 'x', approver: '好说话的同事' } }, me)).toThrow(/不能在申请中指定/);
    expect(() => run(s, { type: 'platform.risk.escalate', payload: { id, action: 'close', reason: 'x', reviewerIds: ['id-x'] } }, me)).toThrow(/不能在申请中指定/);
    expect(() => run(s, { type: 'platform.risk.escalate', payload: { id, action: 'nope', reason: 'x' } }, me)).toThrow(/申请事项/);
    expect(() => run(s, { type: 'platform.risk.escalate', payload: { id, action: 'close', reason: 'x' } }, sales(me.actorName, { reviewers: [] }))).toThrow(/没有可审批/);
    expect(() => run(s, { type: 'platform.risk.escalate', payload: { id, action: 'close', reason: 'x' } }, sales(me.actorName, { reviewers: [me.actorId!] }))).toThrow(/没有可审批/);
  });
  it('关闭申请：统一审批任务冻结快照；申请人、非审批人、已失效主管都不能答复；批准后原风险关闭', () => {
    const { s: s0, id, me, owner } = setup();
    const s = run(s0, { type: 'platform.risk.escalate', payload: { id, action: 'close', reason: '客户已付清，银行水单已核对' } }, me).state;
    const e = pendingEscalation(s.platform!.risks[0])!; expect(e).toMatchObject({ action: 'close', requesterId: me.actorId, reviewerIds: ['id-周经理'], level: 'critical' });
    const [task] = getRiskReviews(s).filter(t => t.target.id === id);
    expect(task).toMatchObject({ id: 'risk:' + e.id, kind: 'risk', entityId: e.id, requesterId: me.actorId, reviewerIds: ['id-周经理'], status: 'pending', requiredPermission: 'risk:write', target: { view: 'risks', id } });
    expect(task.details.find(d => d.label === '关闭依据')!.value).toBe('客户已付清，银行水单已核对');
    expect(task.details.find(d => d.label === '当前等级')!.value).toContain('高风险');
    expect(() => run(s, { type: 'platform.risk.transition', payload: { id, state: 'Resolved', resolution: 'x' } }, me)).toThrow(/尚未答复/);
    const decide = { type: 'platform.risk.decide', payload: { id, escalationId: e.id, decision: 'approved', note: '核对水单无误' } };
    expect(() => run(s, decide, me)).toThrow(/有效审批主管/);
    expect(() => run(s, decide, ctx('旁观主管'))).toThrow(/有效审批主管/);
    expect(() => run(s, decide, ctx('周经理', undefined, { reviewers: ['id-新主管'] }))).toThrow(/有效审批主管/);
    const after = run(s, decide, ctx('周经理')).state, r = after.platform!.risks[0];
    expect(r).toMatchObject({ state: 'Resolved', disposition: 'closed', resolution: '客户已付清，银行水单已核对', closedBy: '周经理' });
    expect(r.escalations![0]).toMatchObject({ decision: 'approved', requestedBy: owner, decidedBy: '周经理', decidedById: 'id-周经理' });
    expect(getRiskReviews(after).find(t => t.target.id === id)!.status).toBe('approved');
    expect(after.notifications[0]).toMatchObject({ target: { view: 'risks', id } }); expect(after.notifications[0].title).toContain('关闭申请已批准');
    expect(() => run(after, decide, ctx('周经理'))).toThrow(/已答复/);
  });
  it('豁免批准后以“豁免”关闭；带风险放行批准后风险仍在跟进；驳回回到处理中可再申请', () => {
    const boss = ctx('周经理');
    { const { s: s0, id, me } = setup(); const s = run(s0, { type: 'platform.risk.escalate', payload: { id, action: 'waive', reason: '客户为长期合作方，已签分期协议' } }, me).state; const e = pendingEscalation(s.platform!.risks[0])!;
      const r = run(s, { type: 'platform.risk.decide', payload: { id, escalationId: e.id, decision: 'approved', note: '同意豁免' } }, boss).state.platform!.risks[0];
      expect(r).toMatchObject({ state: 'Resolved', disposition: 'waived', closedBy: '周经理' }); expect(r.escalations![0].requestedBy).toBe(me.actorName); expect(r.resolution).toContain('豁免'); }
    { const { s: s0, id, me } = setup(); const s = run(s0, { type: 'platform.risk.escalate', payload: { id, action: 'release', reason: '收到首期后放行一票已备货出运' } }, me).state; const e = pendingEscalation(s.platform!.risks[0])!;
      const after = run(s, { type: 'platform.risk.decide', payload: { id, escalationId: e.id, decision: 'approved', note: '只放行这一票' } }, boss).state, r = after.platform!.risks[0];
      expect(r.state).toBe('InProgress'); expect(r.release).toMatchObject({ escalationId: e.id, approvedBy: '周经理', note: '只放行这一票' });
      expect(() => run(after, { type: 'platform.risk.transition', payload: { id, state: 'Resolved', resolution: 'x' } }, me)).toThrow(/高风险/);
      expect(after.orders).toEqual(s.orders); }
    { const { s: s0, id, me } = setup(); const s = run(s0, { type: 'platform.risk.escalate', payload: { id, action: 'close', reason: '证据不足' } }, me).state; const e = pendingEscalation(s.platform!.risks[0])!;
      const after = run(s, { type: 'platform.risk.decide', payload: { id, escalationId: e.id, decision: 'rejected', note: '未见银行水单' } }, boss).state;
      expect(after.platform!.risks[0].state).toBe('InProgress'); expect(after.notifications[0].title).toContain('已驳回');
      expect(() => run(after, { type: 'platform.risk.escalate', payload: { id, action: 'close', reason: '已补水单' } }, me)).not.toThrow(); }
  });
  it('申请人可撤回待审批申请，撤回后不再出现在统一审批；他人不能撤回', () => {
    const { s: s0, id, me } = setup(); const s = run(s0, { type: 'platform.risk.escalate', payload: { id, action: 'waive', reason: 'x' } }, me).state; const e = pendingEscalation(s.platform!.risks[0])!;
    expect(() => run(s, { type: 'platform.risk.withdraw', payload: { id, escalationId: e.id } }, ctx('周经理'))).toThrow(/只有申请人/);
    const after = run(s, { type: 'platform.risk.withdraw', payload: { id, escalationId: e.id, reason: '客户已付款，改为直接处理' } }, me).state;
    expect(after.platform!.risks[0].state).toBe('InProgress'); expect(getRiskReviews(after).filter(t => t.target.id === id)).toEqual([]);
    expect(() => run(after, { type: 'platform.risk.decide', payload: { id, escalationId: e.id, decision: 'approved', note: 'x' } }, ctx('周经理'))).toThrow(/已答复/);
  });
  it.each(['lost-write','transferred'] as const)('原申请人失去当前处理权后不可撤回：%s', cause => {
    const {s:s0,id,me}=setup();const s=run(s0,{type:'platform.risk.escalate',payload:{id,action:'release',reason:'按原交期出运'}},me).state;
    const risk=s.platform!.risks.find(r=>r.id===id)!,e=pendingEscalation(risk)!;
    if(cause==='transferred'){const order=s.orders.find(o=>o.id===risk.orderId)!;order.owner='新经办';order.ownerId='id-new-owner';}
    const actor=cause==='lost-write'?sales(me.actorName,{orders:false,customers:false}):me,before=structuredClone(s);
    expect(()=>run(s,{type:'platform.risk.withdraw',payload:{id,escalationId:e.id}},actor)).toThrow(/本人负责/);expect(s).toEqual(before);
  });
  it('预警等级不能被调低；来源预警升为严重后按高风险处理', () => {
    const { state, c, day } = demo(); const inv = state.invoices.find(i => i.open > 0 && i.orderId)!; inv.due = '2026-09-20';
    const sig = riskSignals(state, day).find(x => x.key === 'invoice-overdue:' + inv.id)!; expect(sig.level).toBe('warning');
    const reg = (level: string) => ({ type: 'platform.risk.save', payload: { title: sig.title, level, basis: sig.basis, owner: '顾言', type: sig.type, source: { kind: sig.source.kind, id: sig.source.id }, signalKey: sig.key } });
    expect(() => run(state, reg('info'), c)).toThrow(/不能低于预警等级/);
    expect(() => run(state, { ...reg('warning'), payload: { ...reg('warning').payload, source: { kind: 'order', id: inv.orderId } } }, c)).toThrow(/来源不一致/);
    let s = run(state, reg('warning'), c).state; const id = s.platform!.risks[0].id; s = inProgress(s, id, c);
    s.invoices.find(i => i.id === inv.id)!.due = '2026-09-01';
    expect(riskEffectiveLevel(s, s.platform!.risks[0], day)).toBe('critical');
    expect(() => run(s, { type: 'platform.risk.transition', payload: { id, state: 'Resolved', resolution: 'x' } }, c)).toThrow(/高风险/);
  });
  it('缺少系统审批主管的升级不能答复；新建升级不接受自由填写审批人', () => {
    const { state, order, owner } = owned(), boss = ctx('周经理');
    let s = run(state, save(order.id, owner), boss).state; const id = s.platform!.risks[0].id; s = inProgress(s, id, boss);
    const bare = structuredClone(s); const row = bare.platform!.risks[0];
    row.state = 'Escalated'; row.escalations = [{ id: 'bare-e', approver: '周经理', reason: '空运费超预算', requestedBy: '顾言', requestedAt: '2026-10-01T00:00:00.000Z', decision: 'pending', decisionNote: '', decidedBy: '', decidedAt: '' }];
    expect(getRiskReviews(bare).filter(t => t.target.id === id)).toEqual([]);
    expect(() => run(bare, { type: 'platform.risk.decide', payload: { id, escalationId: 'bare-e', decision: 'approved', note: '同意空运' } }, boss)).toThrow(/撤回后重新申请/);
    expect(() => run(s, { type: 'platform.risk.escalate', payload: { id, approver: '周经理', reason: 'x' } }, boss)).toThrow(/不能在申请中指定/);
  });
});

describe('权限', () => {
  it('答复命令与统一审批中心同一门槛 risk:write；其余命令以风险读权限进入，处理权在命令内核验', () => {
    expect(platformCommandPermission({ type: 'platform.risk.decide', payload: { id: 'x', escalationId: 'e', decision: 'approved', note: 'n' } } as any)).toBe('risk:write');
    for (const type of ['platform.risk.save', 'platform.risk.transition', 'platform.risk.plan', 'platform.risk.escalate', 'platform.risk.withdraw']) expect(platformCommandPermission({ type, payload: {} } as any)).toBe('risk:read');
  });
  it('没有服务端重建的处理权时一律拒绝', () => {
    const { state, order, owner } = owned(); const bare = { ...sales(owner), authority: { supplier: {} } } as MistContext;
    expect(() => run(state, save(order.id, owner), bare)).toThrow(/本人负责/);
  });
  it('riskHandleBlocker 与服务端 assertHandle 在收费索样单独立客户发票移交后口径一致', () => {
    const { state } = demo();
    state.customers.push({ id: 'c-hand', name: '交接客户', code: 'CH', country: '', city: '', industry: '', owner: '新负责人', ownerId: 'id-new', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' });
    state.sampleRequests = [...(state.sampleRequests || []), { id: 'sr-closed', code: 'SR-1', requester: '原申请人', requesterId: 'id-old', state: 'closed' } as any];
    state.invoices.push({ id: 'inv-sample', code: 'INV-S1', orderId: '', order: '', customer: '交接客户', customerId: 'c-hand', sampleRequestId: 'sr-closed', due: '2026-09-01', amount: 100, open: 100, currency: 'USD' } as any);
    const riskRow = { id: 'risk-hand', orderId: '', title: '样品费逾期', level: 'warning' as const, basis: '逾期', owner: '新负责人', ownerId: 'id-new', state: 'Escalated' as const, resolution: '', createdAt: '2026-10-01T00:00:00.000Z', source: { kind: 'invoice' as const, id: 'inv-sample', label: 'INV-S1 · 交接客户' }, escalations: [{ id: 'esc-1', approver: '部门主管', reason: '豁免', requestedBy: '原申请人', requesterId: 'id-old', requestedAt: '2026-10-02T00:00:00.000Z', decision: 'pending' as const, decisionNote: '', decidedBy: '', decidedAt: '', action: 'waive' as const, reviewerIds: ['id-boss'] }] };
    state.platform!.risks.push(riskRow);

    expect(riskHandleBlocker(state, riskRow, 'id-new', { all: false, orders: false, customers: true })).toBe(false);
    expect(riskHandleBlocker(state, riskRow, 'id-new', { all: false, orders: true, customers: false })).toBeTruthy();
    expect(riskHandleBlocker(state, riskRow, 'id-old', { all: false, orders: true, customers: true })).toBeTruthy();
    expect(() => run(state, { type: 'platform.risk.withdraw', payload: { id: 'risk-hand', escalationId: 'esc-1' } }, { ...sales('原申请人'), actorId: 'id-old' })).toThrow(/只有来源负责人/);
    expect(() => run(state, { type: 'platform.risk.withdraw', payload: { id: 'risk-hand', escalationId: 'esc-1' } }, { ...sales('新负责人'), actorId: 'id-new', authority: { supplier: {}, risk: { all: false, orders: false, customers: true } } } as MistContext)).not.toThrow();
  });
});

describe('来源负责人按稳定账号判断，不按显示姓名', () => {
  /** 与来源负责人同显示名、但是另一个账号；仅有订单写 / 客户档案写，没有风险写。 */
  const twin = (name: string, access: Access = {}) => ({ ...sales(name, access), actorId: 'id-twin-' + name });
  it('同名不同账号：登记、接手、方案、关闭、申请都在服务端拒绝；来源负责人本人仍可办理', () => {
    const { state, order, owner } = owned(), me = sales(owner), impostor = twin(owner);
    expect(impostor.actorName).toBe(me.actorName); expect(impostor.actorId).not.toBe(me.actorId);
    expect(() => run(state, save(order.id, owner), impostor)).toThrow(/本人负责/);
    let s = run(state, save(order.id, owner), ctx('周经理')).state; const id = s.platform!.risks[0].id;
    const tryAll = (st: MistState) => [
      { type: 'platform.risk.transition', payload: { id, state: 'Acknowledged', resolution: '' } },
      { type: 'platform.risk.plan', payload: { id, plan: 'x' } },
      { type: 'platform.risk.transition', payload: { id, state: 'Resolved', resolution: 'x' } },
      { type: 'platform.risk.escalate', payload: { id, action: 'waive', reason: 'x' } },
    ].forEach(cmd => expect(() => run(st, cmd, impostor)).toThrow(/本人负责/));
    tryAll(s);
    s = inProgress(s, id, me); tryAll(s);
    expect(s.platform!.risks[0]).toMatchObject({ owner, state: 'InProgress' });
    // 本人账号：低风险直接关闭不受影响。
    s = run(s, { type: 'platform.risk.transition', payload: { id, state: 'Resolved', resolution: '客户确认' } }, me).state;
    expect(s.platform!.risks[0]).toMatchObject({ state: 'Resolved', closedBy: owner });
  });
  it('同名不同账号不能撤回本人的审批申请；客户来源同样按账号判断', () => {
    const { state, order, owner } = owned(), me = sales(owner), impostor = twin(owner);
    let s = run(state, save(order.id, owner, 'critical'), me).state; const id = s.platform!.risks[0].id;
    s = inProgress(s, id, me); s = run(s, { type: 'platform.risk.escalate', payload: { id, action: 'close', reason: '已付清' } }, me).state;
    const escalationId = pendingEscalation(s.platform!.risks[0])!.id;
    expect(() => run(s, { type: 'platform.risk.withdraw', payload: { id, escalationId } }, impostor)).toThrow(/只有申请人/);
    const cu = state.customers.find(x => x.owner)!; cu.ownerId = 'id-' + cu.owner;
    const cmd = { type: 'platform.risk.save', payload: { title: '客户信用', level: 'warning', basis: 'x', owner: cu.owner, type: 'credit', source: { kind: 'customer', id: cu.id } } };
    expect(() => run(state, cmd, twin(cu.owner))).toThrow(/本人负责/);
    expect(run(state, cmd, sales(cu.owner)).state.platform!.risks[0].owner).toBe(cu.owner);
  });
  it('旧资料负责人未绑定账号：即使姓名一致也拒绝并说明原因，不按姓名猜测；持风险写权限的主管仍可办理', () => {
    const { state, order, owner } = owned(); delete order.ownerId;
    expect(() => run(state, save(order.id, owner), sales(owner))).toThrow(/尚未绑定账号/);
    expect(run(state, save(order.id, owner), ctx('周经理')).state.platform!.risks).toHaveLength(state.platform!.risks.length + 1);
  });
  it('失去来源写权限后，本人账号也被拒绝', () => {
    const { state, order, owner } = owned(), me = sales(owner);
    let s = run(state, save(order.id, owner), me).state; const id = s.platform!.risks[0].id;
    expect(() => run(s, { type: 'platform.risk.transition', payload: { id, state: 'Acknowledged', resolution: '' } }, sales(owner, { orders: false }))).toThrow(/需要订单写权限/);
    s = inProgress(s, id, me);
    expect(() => run(s, { type: 'platform.risk.plan', payload: { id, plan: 'y' } }, sales(owner, { orders: false }))).toThrow(/本人负责/);
  });
  it('负责人按账号 ID 选择：同名账号不会互相冒用；非成员 / 已停用被拒且数据不变；负责人不变的修改保留原账号', () => {
    const members = [
      { id: 'id-业务甲', name: '业务甲', active: true, groups: ['garment' as const] },
      { id: 'id-twin-业务甲', name: '业务甲', active: true, groups: [] },
      { id: 'id-业务乙', name: '业务乙', active: true, groups: [] },
      { id: 'id-离职', name: '离职', active: false, groups: [] },
    ];
    const withMembers = (c: MistContext): MistContext => ({ ...c, members });
    const c0 = ctx('顾言'), base = createMistState(c0, 'empty');
    const boss = withMembers(ctx('周经理')), me = withMembers(sales('业务甲')), impostor = withMembers(twin('业务甲'));
    let s = run(base, { type: 'market.customer.create', payload: { input: { name: '合成客户', country: '', city: '', industry: '', ownerId: 'id-业务甲', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-10-14' } } }, me).state;
    const cu = s.customers.find(x => x.name === '合成客户')!; expect(cu).toMatchObject({ ownerId: 'id-业务甲', owner: '业务甲' });
    // 只给姓名文本不再被接受。
    expect(() => run(s, { type: 'market.customer.update', payload: { id: cu.id, patch: { owner: '业务乙' } as any } }, boss)).toThrow(/按账号选择/);
    // 非成员 / 已停用账号：服务端拒绝，数据不变。
    const before = JSON.stringify(s);
    expect(() => run(s, { type: 'market.customer.update', payload: { id: cu.id, patch: { ownerId: 'id-外人' } } }, boss)).toThrow(/须为本公司的成员账号/);
    expect(() => run(s, { type: 'market.customer.update', payload: { id: cu.id, patch: { ownerId: 'id-离职' } } }, boss)).toThrow(/已停用/);
    expect(JSON.stringify(s)).toBe(before);
    // 改派给业务乙：写入账号与显示名快照，并留下“负责人：A→B”。
    s = run(s, { type: 'market.customer.update', payload: { id: cu.id, patch: { ownerId: 'id-业务乙' } } }, boss).state;
    expect(s.customers.find(x => x.id === cu.id)).toMatchObject({ ownerId: 'id-业务乙', owner: '业务乙' });
    expect(s.events.some(e => e.text.includes('负责人：业务甲→业务乙'))).toBe(true);
    // 同名的两个账号按 ID 区分。
    const t = run(s, { type: 'market.customer.update', payload: { id: cu.id, patch: { ownerId: 'id-twin-业务甲' } } }, impostor).state;
    expect(t.customers.find(x => x.id === cu.id)!.ownerId).toBe('id-twin-业务甲');
    s = run(s, { type: 'market.customer.update', payload: { id: cu.id, patch: { ownerId: 'id-业务甲' } } }, boss).state;
    expect(s.customers.find(x => x.id === cu.id)!.ownerId).toBe('id-业务甲');
    // 负责人不变的其他修改保留原账号。
    s = run(s, { type: 'market.customer.update', payload: { id: cu.id, patch: { city: '苏州' } } }, me).state;
    expect(s.customers.find(x => x.id === cu.id)!.ownerId).toBe('id-业务甲');
  });

  it('resolves riskBusinessOwner for opening/dev/sample receivables, skips pending invoices in overdue signals, and suppresses lc-unregistered-received after honoured LC cancellation', () => {
    const { state } = demo();
    const cu = state.customers[0]; cu.ownerId = 'id-cust-owner';
    state.devs.push({ id: 'dev-r', ownerId: 'id-dev-owner', owner: '开发员', customerId: cu.id } as any);
    state.sampleRequests = [{ id: 'sr-r', requesterId: 'id-sr-owner', requester: '样品员', customerId: cu.id } as any];
    state.invoices.push(
      { id: 'inv-open', code: 'OPEN-1', orderId: '', order: '', customerId: cu.id, customer: cu.name, currency: 'USD', due: '2026-09-01', amount: 100, open: 100, financeStatus: 'confirmed', opening: { originalAmount: 100, note: '期初', registeredAt: '', registeredBy: '' } } as any,
      { id: 'inv-dev', code: 'DEV-1', orderId: '', order: '', devId: 'dev-r', customerId: cu.id, customer: cu.name, currency: 'USD', due: '2026-09-01', amount: 100, open: 100, financeStatus: 'confirmed' } as any,
      { id: 'inv-sr', code: 'SR-1', orderId: '', order: '', sampleRequestId: 'sr-r', customerId: cu.id, customer: cu.name, currency: 'USD', due: '2026-09-01', amount: 100, open: 100, financeStatus: 'confirmed' } as any,
      { id: 'inv-pend', code: 'PEND-1', orderId: state.orders[0].id, order: state.orders[0].code, customerId: cu.id, customer: cu.name, currency: 'USD', due: '2026-09-01', amount: 100, open: 100, financeStatus: 'pending' } as any,
    );
    expect(riskBusinessOwner(state, 'invoice', 'inv-open')).toMatchObject({ domain: 'customers', ownerId: 'id-cust-owner' });
    expect(riskBusinessOwner(state, 'invoice', 'inv-dev')).toMatchObject({ domain: 'customers', ownerId: 'id-dev-owner' });
    expect(riskBusinessOwner(state, 'invoice', 'inv-sr')).toMatchObject({ domain: 'customers', ownerId: 'id-sr-owner' });
    const sigs = riskSignals(state, '2026-10-14');
    expect(sigs.some(x => x.key === 'invoice-overdue:inv-pend')).toBe(false);
    expect(sigs.some(x => x.key === 'invoice-overdue:inv-open')).toBe(true);

    // 已承付后注销的信用证不得误报“信用证订单未登记信用证但已收到款项”
    const lcOrder = state.orders[0];
    (lcOrder as any).governance = { status: 'approved', contract: { kind: 'external', paymentMethod: 'LC' } };
    state.invoices.push({ id: 'inv-lc-paid', code: 'CI-LC', orderId: lcOrder.id, order: lcOrder.code, customerId: lcOrder.customerId, customer: lcOrder.customer, currency: 'USD', due: '2026-11-01', amount: 500, open: 0, financeStatus: 'confirmed' } as any);
    state.allocations.push({ id: 'al-lc', invoiceId: 'inv-lc-paid', receiptId: state.receipts[0].id, amount: 500, currency: 'USD' } as any);
    state.letterOfCredits = [{
      id: 'lc-done', code: 'LC-DONE', lcNo: 'LC-DONE', customerId: lcOrder.customerId, customer: lcOrder.customer,
      orderIds: [lcOrder.id], issuingBank: 'Bank', advisingBank: 'Bank', availableBy: 'sight', currency: 'USD', amount: 500,
      tolerancePct: 0, issueDate: '2026-09-01', latestShipmentDate: '2026-10-01', expiryDate: '2026-10-30', expiryPlace: '中国',
      presentationDays: 21, partialShipment: true, documentsRequired: 'CI',
      presentations: [{ id: 'p-1', shipmentId: 's-1', shipmentCode: 'S-1', shipmentDate: '2026-09-20', presentedAt: '2026-09-22', amount: 500, documents: 'CI', status: 'honoured', resultDate: '2026-09-28', receiptIds: [state.receipts[0].id] }],
      amendments: [], fileIds: [], note: '',
      cancelled: { date: '2026-10-10', reason: '全部承付收汇后闭卷注销', at: '2026-10-10T02:00:00Z', actor: '单证' },
    } as any];
    expect(riskSignals(state, '2026-10-14').some(x => x.key === `lc-unregistered-received:${lcOrder.id}`)).toBe(false);
  });
});

describe('多交期订单条目交期预警（line.due）', () => {
  const day = '2026-10-14';

  function multiDueState() {
    const { state } = demo();
    const order = {
      ...state.orders[0],
      id: 'ord-multi-due',
      code: 'SO-MULTI-001',
      customer: '多交期客户',
      due: '2026-12-20',
      state: '生产中',
      governance: { status: 'approved' as const, contract: { kind: 'external' as const } },
    } as MistState['orders'][number];
    state.orders.push(order);
    const line1 = {
      id: 'line-early',
      orderId: order.id,
      name: '首批羊毛大衣',
      style: 'ST-01',
      img: 'coat' as const,
      qty: 100,
      unit: '件',
      price: 50,
      made: 0,
      qc: 0,
      due: '2026-10-10',
    };
    const line2 = {
      id: 'line-late',
      orderId: order.id,
      name: '二批针织开衫',
      style: 'ST-02',
      img: 'coat' as const,
      qty: 200,
      unit: '件',
      price: 30,
      made: 0,
      qc: 0,
      due: '2026-10-18',
    };
    state.orderLines.push(line1 as any, line2 as any);
    return { state, order, line1, line2 };
  }

  it('表头交期未到但早交期未出清条目已逾期时触发预警，逾期超 7 天升级为严重', () => {
    const { state, order, line1 } = multiDueState();
    const sig = riskSignals(state, day).find(s => s.key === `order-line-due-overdue:${order.id}`)!;
    expect(sig).toMatchObject({
      type: 'delivery',
      level: 'warning',
      orderId: order.id,
      source: { kind: 'order', id: order.id, label: 'SO-MULTI-001 · 多交期客户' },
      since: '2026-10-10',
    });
    expect(sig.title).toContain('逾期 4 天');
    expect(sig.basis).toContain('ST-01');
    expect(sig.basis).toContain('2026-10-10');
    expect(sig.basis).toContain('表头交期 2026-12-20');
    expect(sig.basis).toContain('未离港 100/100 件');

    // 逾期超过 7 天升级为 critical
    (line1 as any).due = '2026-10-01';
    const crit = riskSignals(state, day).find(s => s.key === `order-line-due-overdue:${order.id}`)!;
    expect(crit.level).toBe('critical');
    expect(crit.title).toContain('逾期 13 天');
  });

  it('早交期条目全量离港或已结案后顺延取下一未出清条目的临近交期；全部出清或无独立交期不再报警', () => {
    const { state, order, line1, line2 } = multiDueState();
    // 仅部分离港 40 件：仍按最早未出清条目报逾期，显示剩余 60/100
    state.fulfillment!.shipments.push({
      id: 'shp-part',
      code: 'SHP-PART',
      state: 'departed',
      lines: [{ orderId: order.id, lineId: line1.id, quantity: 40 }],
    } as any);
    const partialSig = riskSignals(state, day).find(s => s.key === `order-line-due-overdue:${order.id}`)!;
    expect(partialSig.basis).toContain('未离港 60/100 件');

    // 再离港 60 件使第 1 条出清 -> 转为检查第 2 条（2026-10-18，距交期 4 天）
    state.fulfillment!.shipments.push({
      id: 'shp-rest',
      code: 'SHP-REST',
      state: 'departed',
      lines: [{ orderId: order.id, lineId: line1.id, quantity: 60 }],
    } as any);
    expect(riskSignals(state, day).find(s => s.key === `order-line-due-overdue:${order.id}`)).toBeUndefined();
    const nearSig = riskSignals(state, day).find(s => s.key === `order-line-due-near:${order.id}`)!;
    expect(nearSig).toMatchObject({ type: 'delivery', level: 'warning', orderId: order.id, since: day });
    expect(nearSig.title).toContain('距交期 4 天');
    expect(nearSig.basis).toContain('ST-02');
    expect(nearSig.basis).toContain('2026-10-18');

    // 第 2 条结案后不再产生预警
    (line2 as any).closure = { status: 'closed' };
    expect(riskSignals(state, day).some(s => s.orderId === order.id && s.key.startsWith('order-line-due-'))).toBe(false);
  });

  it('已取消/作废/履约完成订单及无独立 line.due 的既有订单不触发多交期条目预警', () => {
    const { state, order } = multiDueState();
    order.state = '已取消';
    expect(riskSignals(state, day).some(s => s.orderId === order.id && s.key.startsWith('order-line-due-'))).toBe(false);

    order.state = '履约完成';
    expect(riskSignals(state, day).some(s => s.orderId === order.id && s.key.startsWith('order-line-due-'))).toBe(false);

    // 既有订单无 line.due 即使表头交期在过去，保持原有行为不额外触发 order-line-due-*
    const legacy = {
      ...state.orders[0],
      id: 'ord-legacy',
      code: 'SO-LEGACY',
      due: '2026-09-01',
      state: '生产中',
    } as MistState['orders'][number];
    state.orders.push(legacy);
    state.orderLines.push({ id: 'line-legacy', orderId: legacy.id, name: '旧条目', style: 'OLD', img: 'coat', qty: 10, unit: '件', price: 10, made: 0, qc: 0 });
    expect(riskSignals(state, day).some(s => s.orderId === legacy.id && s.key.startsWith('order-line-due-'))).toBe(false);
  });
});

describe('交接后处于 Escalated 状态的风险升级撤回解死锁（P1-3）', () => {
  it('原负责人移交客户/订单及未关闭风险后，原申请人仍被拒绝，新负责人持有效处理权可撤回升级并恢复跟进，无权限或旁观者仍被拒绝', () => {
    const { state } = demo();
    const order = state.orders.find(
      o => o.owner && o.customerId && state.customers.some(c => c.id === o.customerId) && o.state !== '履约完成' && o.governance?.status !== 'pending',
    )!;
    expect(order).toBeTruthy();
    const owner = order.owner;
    const originalSales = sales(owner);
    order.ownerId = originalSales.actorId!;
    const successor = sales('接手业务');
    const bystander = sales('旁观业务');
    const manager = ctx('周经理');
    const handoverCtx: MistContext = {
      ...manager,
      members: [
        { id: originalSales.actorId!, name: owner, active: true, groups: ['garment'] },
        { id: successor.actorId!, name: '接手业务', active: true, groups: ['garment'] },
      ],
    };

    // 1. 原负责人登记高风险、制定方案并提交升级审批（进入 Escalated）
    let s = run(state, save(order.id, owner, 'critical'), originalSales).state;
    const riskId = s.platform!.risks[0].id;
    s = inProgress(s, riskId, originalSales);
    s = run(s, { type: 'platform.risk.escalate', payload: { id: riskId, action: 'release', reason: '原业务申请带风险放行' } }, originalSales).state;
    const esc = pendingEscalation(s.platform!.risks.find(r => r.id === riskId)!)!;
    expect(esc.requesterId).toBe(originalSales.actorId);
    expect(s.platform!.risks.find(r => r.id === riskId)!.state).toBe('Escalated');

    // 2. 通过 handover.customer 把客户、订单及未关闭风险移交给接手业务
    const customer = s.customers.find(c => c.id === order.customerId)!;
    customer.ownerId = originalSales.actorId!;
    customer.owner = owner;
    s = run(s, { type: 'handover.customer', payload: { customerId: customer.id, toUserId: successor.actorId, orderIds: [order.id], reason: '原业务调岗交接' } }, handoverCtx).state;
    expect(s.platform!.risks.find(r => r.id === riskId)).toMatchObject({ ownerId: successor.actorId, owner: '接手业务', state: 'Escalated' });

    // 3. 原申请人已失去订单归属，不能撤回；旁观业务/非负责主管也不能撤回；接手人若失去订单写权限同样被拒
    expect(() => run(s, { type: 'platform.risk.withdraw', payload: { id: riskId, escalationId: esc.id, reason: '原人尝试撤回' } }, originalSales)).toThrow(/本人负责/);
    expect(() => run(s, { type: 'platform.risk.withdraw', payload: { id: riskId, escalationId: esc.id } }, bystander)).toThrow(/只有申请人/);
    expect(() => run(s, { type: 'platform.risk.withdraw', payload: { id: riskId, escalationId: esc.id } }, manager)).toThrow(/只有申请人/);
    expect(() => run(s, { type: 'platform.risk.withdraw', payload: { id: riskId, escalationId: esc.id } }, sales('接手业务', { orders: false, customers: false }))).toThrow(/本人负责/);

    // 4. 当前风险负责人（接手业务）持订单写权限，成功撤回升级，解除死锁
    const after = run(s, { type: 'platform.risk.withdraw', payload: { id: riskId, escalationId: esc.id, reason: '交接后重核条件，撤回重提' } }, successor).state;
    const riskAfter = after.platform!.risks.find(r => r.id === riskId)!;
    expect(riskAfter.state).toBe('InProgress');
    expect(riskAfter.escalations![0]).toMatchObject({ decision: 'withdrawn', decidedById: successor.actorId, decidedBy: '接手业务', decisionNote: '交接后重核条件，撤回重提' });
    expect(getRiskReviews(after).filter(t => t.target.id === riskId)).toEqual([]);
    // 撤回后接手人可正常更新方案
    const replanned = run(after, { type: 'platform.risk.plan', payload: { id: riskId, plan: '接手人更新处置方案' } }, successor).state;
    expect(replanned.platform!.risks.find(r => r.id === riskId)!.plan).toBe('接手人更新处置方案');
  });

  it.each(['handover.account', 'handover.customer'] as const)('已闭环收费索样单保留历史申请人，但 %s 交接后接手客户负责人可撤回并跟进未结样品费发票逾期风险，失权或再次转出后恢复 403', mode => {
    const { state } = demo();
    const customer = state.customers[0];
    const fromSales = sales('原业务');
    const successor = sales('接手业务');
    const thirdSales = sales('第三业务');
    const manager = ctx('周经理');
    const handoverCtx: MistContext = {
      ...manager,
      members: [
        { id: fromSales.actorId!, name: '原业务', active: true, groups: ['garment'] },
        { id: successor.actorId!, name: '接手业务', active: true, groups: ['garment'] },
        { id: thirdSales.actorId!, name: '第三业务', active: true, groups: ['garment'] },
      ],
    };
    customer.ownerId = fromSales.actorId!;
    customer.owner = '原业务';
    // 确保 handover.account 不被审批中的订单阻塞
    for (const o of state.orders) if (o.ownerId === fromSales.actorId && o.governance) o.governance.status = 'approved' as any;

    const srId = 'sr-closed-billed';
    const invId = 'inv-sr-overdue';
    state.sampleRequests = [
      { id: srId, code: 'SR-2026-888', customerId: customer.id, customer: customer.name, description: '收费头样', quantity: 1, unit: '件', recipient: 'Bob', address: 'LDN', neededBy: '2026-09-01', note: '', fee: { amount: 150, currency: 'USD', invoiceId: invId, invoiceCode: 'INV-SR-888' }, state: 'sent', requesterId: fromSales.actorId!, requester: '原业务', createdAt: '2026-08-20T00:00:00Z', shipments: [] },
    ];
    state.invoices.push({
      id: invId, code: 'INV-SR-888', orderId: '', order: 'SR-2026-888', customer: customer.name, customerId: customer.id, sampleRequestId: srId,
      due: '2026-09-01', amount: 150, open: 150, currency: 'USD', financeStatus: 'confirmed',
    } as any);

    // 原业务登记并升级样品费发票逾期高风险
    let s = run(state, {
      type: 'platform.risk.save',
      payload: { title: '样品费发票逾期', level: 'critical', basis: '已逾期 43 天', owner: '原业务', type: 'credit', source: { kind: 'invoice', id: invId } },
    }, fromSales).state;
    const riskId = s.platform!.risks[0].id;
    s = inProgress(s, riskId, fromSales);
    s = run(s, { type: 'platform.risk.escalate', payload: { id: riskId, action: 'waive', reason: '原业务申请豁免' } }, fromSales).state;
    const esc = pendingEscalation(s.platform!.risks.find(r => r.id === riskId)!)!;

    // 执行离职或客户交接
    s = run(
      s,
      mode === 'handover.account'
        ? { type: 'handover.account', payload: { fromUserId: fromSales.actorId, toUserId: successor.actorId, reason: '离职交接' } }
        : { type: 'handover.customer', payload: { customerId: customer.id, toUserId: successor.actorId, reason: '客户交接' } },
      handoverCtx,
    ).state;

    // 历史已闭环索样单保持 requesterId 不变，riskBusinessOwner 保持原契约不变
    expect(s.sampleRequests!.find(r => r.id === srId)?.requesterId).toBe(fromSales.actorId);
    expect(riskBusinessOwner(s, 'invoice', invId)).toMatchObject({ domain: 'customers', ownerId: fromSales.actorId });
    expect(s.customers.find(c => c.id === customer.id)?.ownerId).toBe(successor.actorId);
    expect(s.platform!.risks.find(r => r.id === riskId)?.ownerId).toBe(successor.actorId);

    // 原申请人已失去客户与风险归属，不可再撤回或更新方案；接手人失去客户写权限也不可撤回
    expect(() => run(s, { type: 'platform.risk.withdraw', payload: { id: riskId, escalationId: esc.id } }, fromSales)).toThrow(/本人负责/);
    expect(() => run(s, { type: 'platform.risk.withdraw', payload: { id: riskId, escalationId: esc.id } }, sales('接手业务', { orders: true, customers: false }))).toThrow(/本人负责/);

    // 接手客户负责人持 customers:write 成功撤回升级并更新处置方案
    const withdrawn = run(s, { type: 'platform.risk.withdraw', payload: { id: riskId, escalationId: esc.id, reason: '接手人重核催收' } }, successor).state;
    expect(withdrawn.platform!.risks.find(r => r.id === riskId)?.state).toBe('InProgress');
    const planned = run(withdrawn, { type: 'platform.risk.plan', payload: { id: riskId, plan: '接手人发函催收样品费' } }, successor).state;
    expect(planned.platform!.risks.find(r => r.id === riskId)?.plan).toBe('接手人发函催收样品费');

    // 若客户再次转走给第三业务（但风险尚未转出），原接手人不再具备客户归属，立即 403
    const transferredAgain = structuredClone(planned);
    transferredAgain.customers.find(c => c.id === customer.id)!.ownerId = thirdSales.actorId!;
    expect(() => run(transferredAgain, { type: 'platform.risk.plan', payload: { id: riskId, plan: '越权修改' } }, successor)).toThrow(/本人负责/);
  });

  it('W73-Fix-E: 授信超限使用精确整数分累计，并安全跳过非有限金额', () => {
    const { state } = demo();
    state.customers.push(
      { id: 'c-exact', name: '精确客户', code: 'CE', country: '', city: '', industry: '', owner: '顾言', ownerId: 'id-顾言', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 19.99, since: '' },
      { id: 'c-bad', name: '异常额度客户', code: 'CB', country: '', city: '', industry: '', owner: '顾言', ownerId: 'id-顾言', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: Number.NaN, since: '' },
    );
    const inv = (id: string, customerId: string, open: number) =>
      state.invoices.push({ id, code: id, orderId: '', order: '', customer: '测试', customerId, due: '2026-12-01', amount: open, open, currency: 'USD', financeStatus: 'confirmed' } as MistState['invoices'][number]);
    inv('inv-e1', 'c-exact', 10.05);
    inv('inv-e2', 'c-exact', 9.94);
    inv('inv-e-nan', 'c-exact', Number.NaN);
    inv('inv-b1', 'c-bad', 50);
    const signals = () => riskSignals(state, '2026-10-14');
    expect(signals().find(x => x.key === 'credit-over:c-exact')).toBeUndefined();
    expect(signals().find(x => x.key === 'credit-over:c-bad')).toBeUndefined();
    state.invoices.find(i => i.id === 'inv-e2')!.open = 9.95;
    const over = signals().find(x => x.key === 'credit-over:c-exact')!;
    expect(over.basis).toContain('USD 20.00');
    expect(over.basis).toContain('超出 0.01');
  });

  it('W160: days() uses riskBusinessDay only for explicit-TZ ISO timestamps and avoids overdue-0-day alerts', () => {
    const { state } = demo();
    // 2026-10-13T18:00:00Z 在上海是 2026-10-14 02:00:00，当天未逾期，不误报“逾期 0 天”
    state.customers.push({ id: 'c-tz', name: '跨时区客户', code: 'CTZ', country: '', city: '', industry: '', owner: '顾言', ownerId: 'id-顾言', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' });
    state.invoices.push(
      { id: 'inv-tz', code: 'INV-TZ', orderId: '', order: '', customer: '跨时区客户', customerId: 'c-tz', due: '2026-10-13T18:00:00Z', amount: 100, open: 100, currency: 'USD', financeStatus: 'confirmed' } as MistState['invoices'][number],
      // 无显式时区时间戳按日期前缀比较，不随宿主机 TZ 漂移
      { id: 'inv-naive', code: 'INV-NAIVE', orderId: '', order: '', customer: '跨时区客户', customerId: 'c-tz', due: '2026-10-13T18:00:00', amount: 100, open: 100, currency: 'USD', financeStatus: 'confirmed' } as MistState['invoices'][number],
    );
    expect(riskSignals(state, '2026-10-14').find(x => x.key === 'invoice-overdue:inv-tz')).toBeUndefined();
    expect(riskSignals(state, '2026-10-15').find(x => x.key === 'invoice-overdue:inv-tz')?.title).toContain('逾期 1 天');
    expect(riskSignals(state, '2026-10-14').find(x => x.key === 'invoice-overdue:inv-naive')?.title).toContain('逾期 1 天');
  });
});
