/**
 * M1（2026-11 安全审查）：不持有 sensitive:tax_base 的账号，任何读取路径都不能得到或推算出
 * 进项税额、退税计税金额、应退 / 核准 / 到账退税额。逐条覆盖读投影出口。
 */
import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from '../shared/mistWorkspace';
import { orderRebate } from '../shared/mistExportRebate';
import { orderActualCost } from '../shared/mistOrderCost';
import { canReadFile, projectState } from './access';
import { agentGet, agentQuery } from './agentRead';
import { createAgentCommandAudit } from './agentAudit';
import { projectAgentAudit } from './agentAuditRead';

const FIN = ['invoices:read', 'invoices:write', 'invoices:reconcile', 'vouchers:read', 'vouchers:write', 'tax:read', 'tax:write', 'tax:approve', 'orders:read', 'procurement:read', 'customs:read', 'shipments:read', 'reports:admin', 'audit:read'];
const actor = (permissions: string[], id = 'reader'): any => ({ userId: id, displayName: id, roles: [], departmentIds: [], authorizationLoaded: true, permissions });
const empty = () => createMistState({ id: () => 'x', now: '2026-10-17T04:00:00Z', actorName: 't' }, 'empty');

/** 一张 113000 / 13000 的专票配单申报、核准 19000、国库到账 18800 并结清。 */
function filed() {
  let n = 0; const ctx: MistContext = { id: () => `tb-${++n}`, now: '2026-10-17T04:00:00Z', actorName: '林舒', actorId: 'demo-finance' };
  let state = createMistState(ctx, 'demo');
  state.exportRebate = { rates: [], claims: [] }; state.payables!.bills = [];
  const order = state.orders.find(o => o.code === 'SO-G-2026-017')!, line = state.orderLines.find(l => l.orderId === order.id)!;
  const customs = state.fulfillment.customs.find(c => state.fulfillment.shipments.find(s => s.id === c.shipmentId)?.state === 'departed')!;
  const po = { ...state.fulfillment.purchases[0], id: 'po-017', code: 'PC-017', orderId: order.id, lineId: line.id, kind: 'finished' as const, state: 'approved' as const, quantity: 500 };
  state.fulfillment.purchases = state.fulfillment.purchases.filter(p => p.lineId !== line.id);
  state.fulfillment.purchases.push(po);
  state.files.push({ id: 'vat-original', name: 'vat.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'test/vat', createdAt: ctx.now } as any);
  state.payables!.bills.push({ invoiceType: 'vat-special', id: 'b1', code: 'AP-b1', supplierId: po.supplierId, supplier: po.supplier, invoiceNo: '0451001', invoiceDate: '2026-10-10', currency: 'CNY', amount: 113000, taxAmount: 13000, taxRate: '13%',
    lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: 'finished', amount: 113000 }], terms: [], due: '2026-11-10', dueBasis: '月结', fileIds: ['vat-original'], note: '', state: 'open', registeredAt: ctx.now, registeredBy: '林舒' });
  state.receipts.push({ id: 'r-tax', code: 'BR-TAX-01', date: '2026-10-16', payer: '国家金库上海分库', amount: 18800, remaining: 18800, currency: 'CNY', ref: '出口退税', state: 'unmatched' });
  const run = (command: MistCommand) => { const out = applyMistCommand(state, command, ctx); state = out.state; return out.result as { id: string }; };
  run({ type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2020-03-20', basis: '公告' } } as MistCommand);
  const id = run({ type: 'rebate.claim.file', payload: { customsId: customs.id, billIds: ['b1'], filedAt: '2026-10-16', batchRef: 'SB-01' } } as MistCommand).id;
  const approveCtx = { ...ctx, actorId: 'demo-director', actorName: '周敏' };
  const approveOut = applyMistCommand(state, { type: 'rebate.claim.approve', payload: { id, date: '2026-10-16', amount: 12000, ref: '核准 01', reason: '调减' } } as MistCommand, approveCtx); state = approveOut.state;
  run({ type: 'rebate.claim.receive', payload: { id, receiptId: 'r-tax', amount: 11800, settle: true, reason: '扣抵' } } as MistCommand);
  return { state, order, id };
}
const SECRETS = ['13000', '12000', '11800', '13%', '13,000', '12,000', '11,800'];
const leaks = (value: unknown) => { const text = JSON.stringify(value); return SECRETS.filter(secret => new RegExp(`(?<![\\d.,])${secret.replace(/[.%]/g, m => '\\' + m)}(?![\\d,])`).test(text)); };

describe('M1 计税依据掩码：逐条出口', () => {
  const { state, order, id } = filed();
  const masked = projectState(state, actor(FIN), empty).state, full = projectState(state, actor([...FIN, 'sensitive:tax_base']), empty).state;

  it('读投影：票据去掉税率，申报核准额与到账勾稽额置零', () => {
    expect(masked.payables!.bills[0]).toMatchObject({ amount: 113000, taxAmount: 0, taxRate: '', taxMasked: true });
    const claim = masked.exportRebate!.claims.find(c => c.id === id)!;
    expect(claim).toMatchObject({ taxable: 0, expected: 0, taxMasked: true, approved: { amount: 0, ref: '核准 01' } });
    expect(claim.receipts.every(r => r.amount === 0 && r.receiptId === '')).toBe(true);
    expect(JSON.stringify(masked.exportRebate)).not.toContain('r-tax');
    expect(full.exportRebate!.claims.find(c => c.id === id)!.receipts[0].receiptId).toBe('r-tax');
    expect(leaks(masked.payables)).toEqual([]); expect(leaks(masked.exportRebate)).toEqual([]);
    // 原状态不被改动；持码人看到原值
    expect(state.exportRebate!.claims.find(c => c.id === id)!.approved!.amount).toBe(12000);
    expect(full.exportRebate!.claims.find(c => c.id === id)!.approved!.amount).toBe(12000); expect(full.payables!.bills[0].taxRate).toBe('13%');
  });

  it('退税事件文字（含已入库的历史事件）在读投影时脱敏', () => {
    const raw = state.events.filter(e => e.entityType === 'rebate').map(e => e.text);
    expect(raw.some(text => /13000\.00 CNY/.test(text))).toBe(true);
    const shown = masked.events.filter(e => e.entityType === 'rebate').map(e => e.text);
    expect(shown.length).toBe(raw.length); expect(shown.some(text => text.includes('应退 已隐藏'))).toBe(true);
    expect(shown.filter(text => /\d[\d,.]*\s*CNY/.test(text))).toEqual([]);
    expect(full.events.filter(e => e.entityType === 'rebate').map(e => e.text)).toEqual(raw);
  });

  it('国库退税到账流水不下发，公司银行账户（余额可反推）一并隐藏', () => {
    expect(state.receipts.some(r => r.id === 'r-tax')).toBe(true);
    expect(masked.receipts.some(r => r.id === 'r-tax')).toBe(false);
    const result = projectState(state, actor([...FIN]), empty);
    expect(result.hidden.some(s => s.key === 'bankAccounts')).toBe(true); expect(result.state.bankAccounts).toEqual([]);
    expect(full.receipts.some(r => r.id === 'r-tax')).toBe(true);
  });

  it('订单退税与订单实际核算的汇总：按掩码后的投影计算不得出退税额', () => {
    expect(orderRebate(state, order.id)).toMatchObject({ expected: 13000, approved: 12000 });
    expect(orderRebate(masked, order.id)).toEqual({ expected: 0, approved: 0, received: 0 });
    const cost = orderActualCost(masked, order.id, 'period', '2026-10', '2026-10-17');
    expect(cost.rebate).toEqual({ expected: 0, approved: 0, received: 0, used: 0 });
  });

  it('标准 MCP / Agent 读取经同一读投影：票据与对象详情不含税额、税率', () => {
    const reader = actor(FIN);
    const bill = agentGet(masked, reader, 'payable_bill', 'b1');
    expect(bill.data).toMatchObject({ amount: 113000, taxAmount: 0, taxRate: '' }); expect(leaks(bill)).toEqual([]);
    expect(leaks(agentQuery(masked, reader, { type: 'payable_bill' }))).toEqual([]);
  });

  it('Agent 操作审计：原始填写中的税额、税率与核准额不回传；差异按掩码后的投影比对', async () => {
    const before = structuredClone(state), after = structuredClone(state);
    after.payables!.bills[0].note = '已核对';
    const register = createAgentCommandAudit({ workspaceId: 'w', requestId: 'op', at: '2026-10-17T04:00:00Z', actor: { id: 'reader', name: 'reader' }, source: 'agent', agentSessionId: 's', phase: 'executed',
      command: { type: 'payable.bill.register', payload: { supplierId: 's', invoiceNo: '0451001', amount: 113000, taxAmount: 13000, taxRate: '13%', lines: [] } }, requestedRevision: 0, baseRevision: 0, committedRevision: 1, before, after });
    const user = actor(FIN), project = (s: MistState) => projectState(s, user, empty).state;
    const view = (a: any, who = user) => projectAgentAudit(a, { actor: who, current: after, visible: project(after), project, permission: c => mistCommandPermission(c), unrestricted: true, offset: 0, limit: 50, includeCommand: true });
    const shown = view(register);
    expect(shown.command.payload).toMatchObject({ invoiceNo: '0451001', amount: 113000 }); expect(leaks(shown)).toEqual([]);
    const approveBefore = structuredClone(state), approveAfter = structuredClone(state); approveAfter.exportRebate!.claims[0].note = 'x';
    const approve = createAgentCommandAudit({ workspaceId: 'w', requestId: 'op2', at: '2026-10-17T04:00:00Z', actor: { id: 'reader', name: 'reader' }, source: 'agent', agentSessionId: 's', phase: 'proposed',
      command: { type: 'agent.proposal.create', payload: { command: { type: 'rebate.claim.approve', payload: { id, amount: 12000, ref: '核准 01' } } } }, requestedRevision: 0, baseRevision: 0, committedRevision: 1, before: approveBefore, after: approveAfter });
    expect(leaks(view(approve))).toEqual([]);
    // 提议说明（来自预演事件）随原始填写回传时按同一规则脱敏
    const reverse = createAgentCommandAudit({ workspaceId: 'w', requestId: 'op3', at: '2026-10-17T04:00:00Z', actor: { id: 'reader', name: 'reader' }, source: 'agent', agentSessionId: 's', phase: 'proposed',
      command: { type: 'agent.proposal.create', payload: { command: { type: 'rebate.claim.reverseReceipt', payload: { id, entryId: 'e', reason: '勾错' } }, summary: ['冲回退税到账勾稽 RC：流水 BR · 11800.00 CNY（勾错）'] } }, requestedRevision: 0, baseRevision: 0, committedRevision: 1, before: approveBefore, after: approveAfter });
    expect(leaks(view(reverse))).toEqual([]);
    const { maskTaxBaseInput } = await import('./access');
    expect(maskTaxBaseInput('agent.proposal.create', { command: { type: 'payable.x' }, summary: ['11800.00 CNY'] })).toEqual({ command: { type: 'payable.x' }, summary: ['11800.00 CNY'] });
    expect(maskTaxBaseInput('rebate.claim.reverseReceipt', { summary: ['冲回 11800.00 CNY'], amount: 11800, reason: 'x' })).toEqual({ summary: ['冲回 已隐藏'], reason: 'x' });
    // 持码人仍可看到原始填写
    const holder = actor([...FIN, 'sensitive:tax_base']), holderProject = (s: MistState) => projectState(s, holder, empty).state;
    const holderView = projectAgentAudit(register, { actor: holder, current: after, visible: holderProject(after), project: holderProject, permission: c => mistCommandPermission(c), unrestricted: true, offset: 0, limit: 50, includeCommand: true });
    expect(holderView.command.payload).toMatchObject({ taxAmount: 13000, taxRate: '13%' });
  });

  it('到账勾稽超额的错误提示不报出待到账金额（无 sensitive:tax_base 时）', () => {
    const { state: s0 } = filed(); const claim = s0.exportRebate!.claims[0];
    claim.state = 'approved'; claim.receipts = []; delete claim.settled; Object.assign(s0.receipts.find(r => r.id === 'r-tax')!, { amount: 99999, remaining: 99999 });
    const ctx = (can: string[]): MistContext => ({ id: () => 'e', now: '2026-10-17T04:00:00Z', actorName: 'x', actorId: 'x', can: scope => can.includes(scope) });
    const attempt = (can: string[]) => { try { applyMistCommand(structuredClone(s0), { type: 'rebate.claim.receive', payload: { id: claim.id, receiptId: 'r-tax', amount: 50000 } } as MistCommand, ctx(can)); return ''; } catch (e: any) { return String(e.message); } };
    expect(attempt([])).toContain('超过本申报待到账金额'); expect(leaks(attempt([]))).toEqual([]);
    expect(attempt(['sensitive:tax_base'])).toContain('12000.00 CNY');
  });

  it('读投影中所有提议（含 payable.bill.register / cost.expense.payable）都剥离 taxAmount/taxRate，退税说明脱敏，不改写原状态', () => {
    const s1 = structuredClone(state);
    s1.agentProposals = [
      { id: 'p1', ownerId: 'reader', state: 'pending', command: { type: 'rebate.claim.reverseReceipt', payload: { id: 'c-1', entryId: 'e-1', reason: '冲回 11800.00 CNY' } }, summary: ['冲回退税到账勾稽：11800.00 CNY'] } as any,
      { id: 'p-recv', ownerId: 'reader', state: 'pending', command: { type: 'rebate.claim.receive', payload: { id: 'c-1', receiptId: 'r-tax', amount: 11800, taxAmount: 13000, taxRate: '13%', reason: '到账 11800.00 CNY' } }, summary: ['退税到账：11800.00 CNY'] } as any,
      { id: 'p-bill', ownerId: 'reader', state: 'pending', command: { type: 'payable.bill.register', payload: { supplierId: 's-1', invoiceNo: '0451002', amount: 113000, taxAmount: 13000, taxRate: '13%', lines: [{ purchaseId: 'po-1', amount: 113000 }] } }, summary: ['登记专票 0451002'] } as any,
      { id: 'p-cost', ownerId: 'reader', state: 'pending', command: { type: 'cost.expense.payable', payload: { orderId: 'o-1', category: 'freight', amount: 113000, taxAmount: 13000, taxRate: '13%', invoiceNo: '0451003' } }, summary: ['费用转应付 0451003'] } as any,
      { id: 'p2', ownerId: 'reader', state: 'pending', command: { type: 'payable.settlement.confirm', payload: { amount: 110670 } }, summary: ['确认结算 110670.00 CNY'] } as any,
    ];
    const originalSnapshot = structuredClone(s1.agentProposals);
    const out = projectState(s1, actor(FIN), empty).state.agentProposals!;
    expect(out.find(p => p.id === 'p1')!.summary).toEqual(['冲回退税到账勾稽：已隐藏']);
    expect(out.find(p => p.id === 'p1')!.command.payload).toEqual({ id: 'c-1', entryId: 'e-1', reason: '冲回 已隐藏' });
    expect(out.find(p => p.id === 'p-recv')!.command.payload).toEqual({ id: 'c-1', reason: '到账 已隐藏' });
    expect(leaks(out.find(p => p.id === 'p-recv'))).toEqual([]);
    expect(out.find(p => p.id === 'p-bill')!.command.payload).toEqual({ invoiceNo: '0451002', amount: 113000, lines: [{ purchaseId: 'po-1', amount: 113000 }] });
    const outWithSup = projectState(s1, actor([...FIN, 'suppliers:read']), empty).state.agentProposals!;
    expect(outWithSup.find(p => p.id === 'p-bill')!.command.payload).toEqual({ supplierId: 's-1', invoiceNo: '0451002', amount: 113000, lines: [{ purchaseId: 'po-1', amount: 113000 }] });
    expect(out.find(p => p.id === 'p-bill')!.summary).toEqual(['登记专票 0451002']);
    expect(leaks(out.find(p => p.id === 'p-bill'))).toEqual([]);
    expect(out.find(p => p.id === 'p-cost')!.command.payload).toEqual({ orderId: 'o-1', category: 'freight', amount: 113000, invoiceNo: '0451003' });
    expect(out.find(p => p.id === 'p-cost')!.summary).toEqual(['费用转应付 0451003']);
    expect(leaks(out.find(p => p.id === 'p-cost'))).toEqual([]);
    expect(out.find(p => p.id === 'p2')!.summary).toEqual(['确认结算 110670.00 CNY']);
    expect(out.find(p => p.id === 'p2')!.command.payload).toEqual({ amount: 110670 });
    // 原状态绝不被改写
    expect(s1.agentProposals).toEqual(originalSnapshot);
    // 持码人仍能拿到完整提议说明与参数
    const fullProposals = projectState(s1, actor([...FIN, 'sensitive:tax_base']), empty).state.agentProposals!;
    expect(fullProposals.find(p => p.id === 'p1')!.summary[0]).toContain('11800.00 CNY');
    expect(fullProposals.find(p => p.id === 'p-recv')!.command.payload).toMatchObject({ receiptId: 'r-tax', amount: 11800 });
    expect(fullProposals.find(p => p.id === 'p-bill')!.command.payload).toMatchObject({ taxAmount: 13000, taxRate: '13%' });
    expect(fullProposals.find(p => p.id === 'p-cost')!.command.payload).toMatchObject({ taxAmount: 13000, taxRate: '13%' });
  });

  it('默认岗位中能申报、核准或勾稽退税的岗位都持有 sensitive:tax_base', async () => {
    const { DEFAULT_ROLE_PERMISSION_MATRIX } = await import('../_shared/rolePermissionMatrix');
    for (const [role, matrix] of Object.entries(DEFAULT_ROLE_PERMISSION_MATRIX)) {
      const m = matrix as Record<string, boolean>;
      if (m['tax:write'] || m['tax:approve'] || (m['invoices:reconcile'] && m['tax:read'])) expect([role, m['sensitive:tax_base']]).toEqual([role, true]);
    }
  });

  it('通知与待办：退税命令不产生含金额的通知或待办', () => {
    expect(leaks(masked.notifications)).toEqual([]); expect(leaks(masked.tasks)).toEqual([]);
  });
});


it('does not expose unredactable tax originals via file metadata, shared references or direct file access', () => {
  const { state } = filed();
  state.files.push({ ...state.files.find(file => file.id === 'vat-original')!, id: 'rebate-original', name: 'rebate-original.pdf', uploadedBy: 'reader' });
  state.exportRebate!.claims[0].fileIds = ['rebate-original'];
  // Even a second, shared reference must not launder an original tax document.
  state.market.products[0].fileIds = ['vat-original'];
  for (const scope of [undefined, { userIds: ['demo-buyer'], teamIds: [] }]) {
    const masked = projectState(state, actor(FIN), empty, 'reader', scope).state;
    expect(masked.files.some(file => file.id === 'vat-original')).toBe(false);
    expect(canReadFile(state, actor(FIN), 'vat-original', empty, 'reader', scope)).toBe(false);
    expect(masked.files.some(file => file.id === 'rebate-original')).toBe(false);
    expect(canReadFile(state, actor(FIN), 'rebate-original', empty, 'reader', scope)).toBe(false);
  }
  expect(canReadFile(state, actor([...FIN, 'sensitive:tax_base']), 'vat-original', empty)).toBe(true);
  expect(canReadFile(state, actor([...FIN, 'sensitive:tax_base']), 'rebate-original', empty)).toBe(true);
  expect(state.files.some(file => file.id === 'vat-original')).toBe(true);
});

it('W150: masks note, voided.reason and invoiceTypeHistory.reason for bills reclassified from vat-special to non-vat-special with taxAmount=0', () => {
  const { state } = filed();
  const bill = state.payables!.bills[0];
  bill.invoiceType = 'commercial';
  bill.taxAmount = 0;
  bill.taxRate = '';
  bill.note = '原专票税额 13000.00';
  bill.state = 'void';
  bill.voided = { at: '2026-10-18T00:00:00Z', actor: '林舒', reason: '冲销原税额 13000.00' };
  bill.invoiceTypeHistory = [
    { invoiceType: 'vat-special', fileIds: ['vat-original'], reason: '专票登记 13000', at: '2026-10-10T00:00:00Z', actor: '林舒' },
    { previousType: 'vat-special', invoiceType: 'commercial', fileIds: [], reason: '改核普通 13000', at: '2026-10-18T00:00:00Z', actor: '林舒' },
  ];
  const masked = projectState(state, actor(FIN), empty).state;
  const full = projectState(state, actor([...FIN, 'sensitive:tax_base']), empty).state;
  expect(masked.payables!.bills[0]).toMatchObject({ note: '', voided: { at: '2026-10-18T00:00:00Z', actor: '林舒', reason: '' } });
  expect(masked.payables!.bills[0].invoiceTypeHistory!.map(e => e.reason)).toEqual(['', '']);
  expect(leaks(masked.payables!.bills[0])).toEqual([]);
  expect(full.payables!.bills[0].note).toBe('原专票税额 13000.00');
  expect(full.payables!.bills[0].voided!.reason).toBe('冲销原税额 13000.00');
  expect(full.payables!.bills[0].invoiceTypeHistory!.map(e => e.reason)).toEqual(['专票登记 13000', '改核普通 13000']);
});

it('W153-P2-14: maskTaxBaseInput recursively unwraps agent.proposal.create with depth limit and protects audit reads', async () => {
  const { maskTaxBaseInput } = await import('./access');
  // 1) 单层包裹 rebate.claim.*
  const rebateWrapped = maskTaxBaseInput('agent.proposal.create', {
    command: {
      type: 'rebate.claim.receive',
      payload: { id: 'c-1', receiptId: 'r-tax', amount: 11800, taxAmount: 13000, taxRate: '13%', reason: '到账 11800.00 CNY' },
    },
    summary: ['退税到账 11800.00 CNY'],
    amount: 11800,
  });
  expect(rebateWrapped).toEqual({
    command: { type: 'rebate.claim.receive', payload: { id: 'c-1', reason: '到账 已隐藏' } },
    summary: ['退税到账 已隐藏'],
  });
  expect(leaks(rebateWrapped)).toEqual([]);

  // 2) 单层包裹 payable.bill.*（保留 invoiceNo 与 amount，剥离 taxAmount/taxRate，脱敏 note/summary）
  const billWrapped = maskTaxBaseInput('agent.proposal.create', {
    command: {
      type: 'payable.bill.register',
      payload: { invoiceNo: '0451009', amount: 113000, taxAmount: 13000, taxRate: '13%', note: '价税合计 113000；税额 13000 元；税率 13%' },
    },
    summary: ['登记专票 0451009，税额 13000.00 CNY'],
  });
  expect(billWrapped).toEqual({
    command: {
      type: 'payable.bill.register',
      payload: { invoiceNo: '0451009', amount: 113000, note: '价税合计 113000；已隐藏；已隐藏' },
    },
    summary: ['登记专票 0451009，已隐藏'],
  });
  expect(leaks(billWrapped)).toEqual([]);

  // 3) 多层嵌套 agent.proposal.create 仍完整递归脱敏
  const nestedRebate = maskTaxBaseInput('agent.proposal.create', {
    command: {
      type: 'agent.proposal.create',
      payload: {
        command: {
          type: 'rebate.claim.approve',
          payload: { id: 'c-2', amount: 12000, ref: '核准 01', reason: '核准 12000.00 CNY' },
        },
        summary: ['外层退税 12000.00 CNY'],
      },
    },
    summary: ['最外层 12000.00 CNY'],
  });
  expect(nestedRebate).toEqual({
    command: {
      type: 'agent.proposal.create',
      payload: {
        command: {
          type: 'rebate.claim.approve',
          payload: { id: 'c-2', ref: '核准 01', reason: '核准 已隐藏' },
        },
        summary: ['外层退税 已隐藏'],
      },
    },
    summary: ['最外层 已隐藏'],
  });
  expect(leaks(nestedRebate)).toEqual([]);

  // 4) 超出深度上限（10 层）触发 fail-closed，不爆栈且完整脱敏
  let deep: Record<string, unknown> = {
    command: {
      type: 'rebate.claim.receive',
      payload: { id: 'c-deep', receiptId: 'r-tax', amount: 11800, taxAmount: 13000, taxRate: '13%', note: '税额 13000；到账 11800.00 CNY' },
    },
  };
  for (let i = 0; i < 10; i++) {
    deep = { command: { type: 'agent.proposal.create', payload: deep }, summary: ['深层 12000.00 CNY；税额 13000'] };
  }
  const deepMasked = maskTaxBaseInput('agent.proposal.create', deep);
  expect(leaks(deepMasked)).toEqual([]);
  expect(JSON.stringify(deepMasked)).not.toContain('r-tax');

  // 5) projectAgentAudit：嵌套 agent.proposal.create fail-closed 不泄漏；单层 agent.proposal.create（payable.bill.* / rebate.claim.*）完整脱敏，持码人保留原值
  const { state, id } = filed();
  const after = structuredClone(state);
  const user = actor(FIN), project = (s: MistState) => projectState(s, user, empty).state;
  const holder = actor([...FIN, 'sensitive:tax_base']), holderProject = (s: MistState) => projectState(s, holder, empty).state;
  const billNestedAudit = createAgentCommandAudit({
    workspaceId: 'w', requestId: 'op-nested-bill', at: '2026-10-17T04:00:00Z',
    actor: { id: 'reader', name: 'reader' }, source: 'agent', agentSessionId: 's', phase: 'proposed',
    command: {
      type: 'agent.proposal.create',
      payload: {
        command: {
          type: 'agent.proposal.create',
          payload: {
            command: {
              type: 'payable.bill.register',
              payload: { supplierId: 's', invoiceNo: '0451001', amount: 113000, taxAmount: 13000, taxRate: '13%', note: '税额 13000' },
            },
            summary: ['专票税率 13%'],
          },
        },
        summary: ['顶层专票税额 13000 元'],
      },
    },
    requestedRevision: 0, baseRevision: 0, committedRevision: 1, before: state, after,
  });
  const maskedNestedView = projectAgentAudit(billNestedAudit, {
    actor: user, current: after, visible: project(after), project,
    permission: c => mistCommandPermission(c), unrestricted: true, offset: 0, limit: 50, includeCommand: true,
  });
  expect(maskedNestedView.commandAvailable).toBe(false);
  expect(maskedNestedView.command.payload).toBeUndefined();
  expect(leaks(maskedNestedView)).toEqual([]);

  // 单层 payable.bill.register 包裹审计（赋予 suppliers:read 以通过 referencesVisible，验证 payload 与顶层 summary 完整脱敏）
  const billSupplierId = state.payables!.bills[0].supplierId;
  const billReader = actor([...FIN, 'suppliers:read']), billReaderProject = (s: MistState) => projectState(s, billReader, empty).state;
  const billHolder = actor([...FIN, 'suppliers:read', 'sensitive:tax_base']), billHolderProject = (s: MistState) => projectState(s, billHolder, empty).state;
  const billWrapAudit = createAgentCommandAudit({
    workspaceId: 'w', requestId: 'op-wrap-bill', at: '2026-10-17T04:00:00Z',
    actor: { id: 'reader', name: 'reader' }, source: 'agent', agentSessionId: 's', phase: 'proposed',
    command: {
      type: 'agent.proposal.create',
      payload: {
        command: {
          type: 'payable.bill.register',
          payload: { supplierId: billSupplierId, invoiceNo: '0451001', amount: 113000, taxAmount: 13000, taxRate: '13%', note: '税额 13000' },
        },
        summary: ['顶层专票税额 13000 元，税率 13%'],
      },
    },
    requestedRevision: 0, baseRevision: 0, committedRevision: 1, before: state, after,
  });
  const maskedBillView = projectAgentAudit(billWrapAudit, {
    actor: billReader, current: after, visible: billReaderProject(after), project: billReaderProject,
    permission: c => mistCommandPermission(c), unrestricted: true, offset: 0, limit: 50, includeCommand: true,
  });
  expect(leaks(maskedBillView)).toEqual([]);
  expect(maskedBillView.command.payload).toEqual({
    command: {
      type: 'payable.bill.register',
      payload: { supplierId: billSupplierId, invoiceNo: '0451001', amount: 113000, note: '已隐藏' },
    },
    summary: ['顶层专票已隐藏，已隐藏'],
  });
  const holderBillView = projectAgentAudit(billWrapAudit, {
    actor: billHolder, current: after, visible: billHolderProject(after), project: billHolderProject,
    permission: c => mistCommandPermission(c), unrestricted: true, offset: 0, limit: 50, includeCommand: true,
  });
  expect((holderBillView.command.payload as any).command.payload).toMatchObject({ taxAmount: 13000, taxRate: '13%' });

  // 单层 rebate.claim.approve 包裹审计
  const rebateAudit = createAgentCommandAudit({
    workspaceId: 'w', requestId: 'op-rebate-wrap', at: '2026-10-17T04:00:00Z',
    actor: { id: 'reader', name: 'reader' }, source: 'agent', agentSessionId: 's', phase: 'proposed',
    command: {
      type: 'agent.proposal.create',
      payload: {
        command: { type: 'rebate.claim.approve', payload: { id, amount: 12000, ref: '核准 01' } },
        summary: ['核准退税 12000.00 CNY'],
      },
    },
    requestedRevision: 0, baseRevision: 0, committedRevision: 1, before: state, after,
  });
  const maskedRebateView = projectAgentAudit(rebateAudit, {
    actor: user, current: after, visible: project(after), project,
    permission: c => mistCommandPermission(c), unrestricted: true, offset: 0, limit: 50, includeCommand: true,
  });
  expect(leaks(maskedRebateView)).toEqual([]);
  expect((maskedRebateView.command.payload as any).summary).toEqual(['核准退税 已隐藏']);
  expect((maskedRebateView.command.payload as any).command.payload).toEqual({ id, ref: '核准 01' });

  // 6) 边界加固：null / 字符串 / 循环引用 / 非字符串 command.type / 外层 invoiceNo 不跳过脱敏
  expect(maskTaxBaseInput('agent.proposal.create', null as any)).toBeNull();
  expect(maskTaxBaseInput('agent.proposal.create', '税额 13000；到账 11800.00 CNY' as any)).toBe('已隐藏；到账 已隐藏');
  expect(maskTaxBaseInput('payable.bill.register', '税额 13000' as any)).toBe('已隐藏');

  const circularPayload: Record<string, unknown> = { note: '税额 13000', amount: 113000 };
  circularPayload.self = circularPayload;
  const circularArr: unknown[] = ['税额 13000'];
  circularArr.push(circularArr);
  circularPayload.list = circularArr;
  const circularMasked = maskTaxBaseInput('agent.proposal.create', {
    command: { type: 'payable.bill.register', payload: circularPayload },
    invoiceNo: '税额 13000',
  });
  expect(circularMasked).toEqual({
    command: {
      type: 'payable.bill.register',
      payload: { note: '已隐藏', amount: 113000, self: '[Circular]', list: ['已隐藏', '[Circular]'] },
    },
    invoiceNo: '已隐藏',
  });
  expect(leaks(circularMasked)).toEqual([]);

  const nonStringTypeMasked = maskTaxBaseInput('agent.proposal.create', {
    command: { type: { taxAmount: 13000, taxRate: '13%', label: 'x' }, payload: { taxAmount: 13000, ok: 1 } },
  });
  expect(nonStringTypeMasked).toEqual({
    command: { type: { label: 'x' }, payload: { ok: 1 } },
  });
  expect(leaks(nonStringTypeMasked)).toEqual([]);
});
