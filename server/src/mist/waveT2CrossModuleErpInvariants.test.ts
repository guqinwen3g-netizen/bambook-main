import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TokenPayload } from '../auth/service';
import * as contract from '../shared/mistWorkspace';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { rebatePlan } from '../shared/mistExportRebate';
import { assertOpenFxRevaluationsUntouched, fxOrderActual, fxRevaluationPreview } from '../shared/mistFxRates';
import { approvedOverShip, lineShipLimit } from '../shared/mistOrderClosure';
import { purchaseTransferBlocker } from '../shared/mistSourcing';
import { MistCommandError } from '../shared/mistWorkspacePure';
import { projectState } from './access';
import { MistPrivateFiles } from './files';
import { MistRepository, type MistContract } from './repository';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';

function makeActor(userId: string, permissions: string[], roles: string[] = ['sales']): TokenPayload {
  return { userId, displayName: userId, roles, departmentIds: [], permissions };
}

function ctxOf(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 1;
  return {
    actorId: 'u-fin',
    actorName: '财务',
    now: '2026-10-15T08:00:00Z',
    id: () => `wt2-${seq++}`,
    members: [
      { id: 'u-fin', name: '财务', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-sales', name: '业务', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-mgr', name: '主管', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      claimReviewerId: 'u-mgr',
      orderReviewerIds: { fabric: ['u-mgr'], garment: ['u-mgr'] },
    },
    ...overrides,
  };
}

describe('Wave T2 跨模块 ERP、出口退税、并发 readKeys、期末调汇与权限脱敏守卫', () => {
  let tmpDir: string;
  let db: MemoryMistDatabase;
  let files: MistPrivateFiles;
  let auth: ReturnType<typeof testAuthority>;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), 'mist-wave-t2-'));
    db = new MemoryMistDatabase();
    files = new MistPrivateFiles(tmpDir);
    auth = testAuthority();
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('T2 P0-1: 出口退税材料采购行按来源订单出口进度分摊，部分出运不超报、整票含耗不截留', () => {
    const setupCase = (purchaseQty: number, shippedQty: number) => {
      const state = createMistState(ctxOf(), 'empty');
      state.orders.push({
        id: 'ord-1', code: 'SO-G-1', type: 'garment', customerId: 'cust-1', customer: 'Buyer',
        season: 'SS26', currency: 'USD', lines: 1, qty: 1000, amount: 20000, due: '2026-12-01',
        progress: 100, state: '已出运', tone: 'ok', checklist: [], createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
      } as any);
      state.orderLines.push({
        id: 'line-1', orderId: 'ord-1', name: '夹克', style: 'JK-01', qty: 1000, unit: '件', price: 20, made: 1000, qc: 1000,
      } as any);
      state.fulfillment.purchases.push({
        id: 'po-mat', code: 'CG-M-1', domain: 'garment', kind: 'material', materialKind: 'fabric',
        orderId: 'ord-1', lineId: 'line-1', supplierId: 'sup-1', supplier: 'Mill',
        description: '大身/里布面料', quantity: purchaseQty, received: purchaseQty, unit: '米', price: 10, currency: 'CNY',
        due: '2026-09-20', destination: '工厂', state: 'approved', createdAt: '2026-09-01T00:00:00Z',
      } as any);
      state.fulfillment.shipments.push({
        id: 'shp-1', code: 'SHP-1', customerId: 'cust-1', customer: 'Buyer', domain: 'garment',
        consignee: 'Buyer', mode: 'sea', portOfLoading: '上海', portOfDischarge: '鹿特丹', incoterm: 'FOB',
        plannedDate: '2026-10-01', booking: 'BK-1', state: 'departed', departedAt: '2026-10-01T08:00:00Z',
        lines: [{ orderId: 'ord-1', lineId: 'line-1', quantity: shippedQty }],
        note: '', fileIds: [], requestedBy: '业务', requesterId: 'u-sales', createdAt: '2026-09-25T00:00:00Z',
      } as any);
      const customs = {
        id: 'cus-1', code: 'BG-1', shipmentId: 'shp-1', declarationNo: 'DEC-001',
        status: 'cleared', clearedAt: '2026-10-02T08:00:00Z', hsCode: '6201930000',
      } as any;
      state.fulfillment.customs.push(customs);
      state.exportRebate = {
        rates: [{ id: 'rr-1', hsCode: '6201930000', rate: '13', effectiveFrom: '2026-01-01', source: '税则', createdAt: '2026-01-01T00:00:00Z', actor: '财务' }],
        claims: [],
      } as any;
      const bill = {
        id: 'bill-1', code: 'AP-1', supplierId: 'sup-1', supplier: 'Mill', invoiceNo: 'VAT-001',
        invoiceType: 'vat-special', invoiceDate: '2026-09-25', registeredAt: '2026-09-25T08:00:00Z',
        currency: 'CNY', amount: 11300, taxAmount: 1300, taxRate: '13%', due: '2026-10-25', dueBasis: '月结',
        state: 'open', lines: [{ purchaseId: 'po-mat', amount: 11300 }], fileIds: [],
      } as any;
      state.payables = { bills: [bill], payments: [], allocations: [], requests: [], plans: [], settlements: [], deductions: [], prepaymentMoves: [], reversals: [] } as any;
      return rebatePlan(state, customs, '2026-10-02', [bill]);
    };

    // 路径 A：1000 件成衣配 400 米里布，首票仅出 500 件 -> 只能按 500/1000 = 50% 分摊，绝不按 500 >= 400 超报 100%
    const partial = setupCase(400, 500);
    expect(partial.taxable).toBe(500000);
    expect(partial.rebate).toBe(65000);

    // 路径 B：1000 件成衣配 2000 米大身面料，整票发齐 1000 件 -> 必须按 100% 申领，不按 1000/2000 截留腰斩
    const full = setupCase(2000, 1000);
    expect(full.taxable).toBe(1000000);
    expect(full.rebate).toBe(130000);
  });

  it('T2 P0-2 + P1-3: 并发改供应商收款账户拦截 payable.request.submit、AI 提议不绕过 NON_REBASABLE_COMMAND、pricing.apply 需 quotations:write', async () => {
    auth.users.set('u-owner', { active: true, permissions: ['*'] });
    auth.users.set('u-pricing-only', { active: true, permissions: ['pricing:read', 'pricing:write', 'quotations:read'] });
    const origTx = db.$transaction.bind(db);
    (db as any).$transaction = (run: any) => origTx((tx: any) => {
      const approverUser = {
        id: 'u-approver',
        displayName: '主管',
        status: 'active',
        deletedAt: null,
        roles: [{
          roleId: 'role-admin',
          role: {
            code: 'ADMIN',
            permissions: [
              { permission: { scope: 'finance:read' } },
              { permission: { scope: 'finance:payment_request:approve' } },
              { permission: { scope: 'vouchers:approve:pay_lt5' } },
            ],
          },
        }],
        permissionOverrides: [],
      };
      tx.userAccount = {
        ...tx.userAccount,
        findFirst: async () => approverUser,
        findMany: async () => [approverUser],
      };
      tx.userPermissionOverrides ||= { findMany: async () => [] };
      tx.orderApprovalAuthority ||= { findMany: async () => [] };
      tx.role ||= { findMany: async () => [] };
      tx.userRole = {
        ...tx.userRole,
        findMany: async () => [{ userId: 'u-approver', role: { code: 'ADMIN' }, user: { id: 'u-approver', displayName: '主管', status: 'active', deletedAt: null } }],
      };
      return run(tx);
    });
    const repo = new MistRepository(db as any, contract as MistContract, files, auth.authorize);
    const owner = makeActor('u-owner', ['*'], ['owner']);
    const ws = await repo.create(owner, { name: '并发审计公司', seed: 'empty' });
    const rawState = db.workspaces.get(ws.id).state as MistState;
    rawState.memberIds = ['u-pricing-only', 'u-approver'];
    rawState.settings.paymentApproverIds = ['u-approver'];
    rawState.settings.paymentApprovalTiers = { tier1: ['u-approver'], tier2: ['u-approver'], tier3: ['u-approver'] } as any;
    rawState.market.suppliers.push({
      id: 'sup-1', code: 'SUP-1', name: '甲工厂', type: '成衣厂', country: '中国', address: '苏州',
      capabilities: '梭织成衣', capacity: 10000, capacityUnit: '件', leadDays: 15,
      status: 'active', blockReason: '', contacts: [],
      bankAccounts: [{ id: 'sba-1', state: 'active', currency: 'CNY', accountName: '甲工厂', bankName: '工行', accountNo: '62220001', addedAt: '2026-10-01T00:00:00Z', addedBy: '财务' }],
    } as any);
    rawState.payables = {
      bills: [{
        id: 'bill-1', code: 'AP-1', supplierId: 'sup-1', supplier: '甲工厂', invoiceNo: 'INV-1',
        invoiceType: 'vat-special', invoiceDate: '2026-10-01', registeredAt: '2026-10-01T00:00:00Z',
        currency: 'CNY', amount: 1000, taxAmount: 115.04, taxRate: '13%', due: '2026-10-31', dueBasis: '月结',
        state: 'open', lines: [{ purchaseId: 'po-1', amount: 1000 }], fileIds: [],
      }],
      payments: [{
        id: 'old-pay', paymentId: 'old-v', code: 'SP-OLD', supplierId: 'sup-1', supplier: '甲工厂',
        date: '2026-09-01', amount: 1, currency: 'CNY', reference: 'OLD', fileIds: [], note: '',
        createdAt: '2026-09-01T00:00:00Z', actor: '财务', backfill: true,
      }], allocations: [], requests: [], plans: [], settlements: [], deductions: [], prepaymentMoves: [], reversals: [],
    } as any;
    rawState.fulfillment.purchases.push({
      id: 'po-1', code: 'CG-1', domain: 'garment', kind: 'finished', orderId: 'o-1', lineId: 'l-1',
      supplierId: 'sup-1', supplier: '甲工厂', description: '成衣', quantity: 100, received: 100, unit: '件',
      price: 10, currency: 'CNY', due: '2026-10-15', destination: '仓库', state: 'approved', createdAt: '2026-10-01T00:00:00Z',
    } as any);
    rawState.market.quotations.push({
      id: 'q-1', code: 'QT-1', customerId: 'c-1', customer: 'Client', currency: 'USD', status: 'draft',
      lines: [{ id: 'ql-1', name: 'T恤', style: 'T-01', qty: 100, unit: '件', price: 10, amount: 1000 }],
      total: 1000, validUntil: '2026-12-31', createdAt: '2026-10-01T00:00:00Z',
    } as any);
    rawState.platform.pricing.push({
      id: 'pr-1', orderId: '', quotationId: 'q-1', lineId: 'ql-1', currency: 'USD',
      purchaseCostCny: 50, refundRate: 13, exchangeRate: 7.2, profitMargin: 20, commissionRate: 0,
      basis: '测试依据', netUsdCost: 6.1456, profitAmount: 1.2291, commissionAmount: 0, finalUnitPrice: 7.3747,
      createdAt: '2026-10-01T00:00:00Z',
    } as any);

    // 1) P1-3: 仅持 pricing:write（缺 quotations:write）调用 platform.pricing.apply 必须 403 拒绝
    const pricingOnly = makeActor('u-pricing-only', ['pricing:read', 'pricing:write', 'quotations:read']);
    await expect(repo.execute(pricingOnly, ws.id, {
      requestId: 'req-pricing-apply-no-quote-write',
      expectedRevision: ws.revision,
      command: { type: 'platform.pricing.apply', payload: { id: 'pr-1', note: '越权写回报价' } },
    })).rejects.toMatchObject({ status: 403 });

    // 2) P0-2A: 并发修改供应商（k:market/k:suppliers/i:sup-1）后，基于旧版本的 payable.request.submit 必须 409 拒绝
    const baseRev = ws.revision;
    const revAfterSupplierEdit = await repo.execute(owner, ws.id, {
      requestId: 'req-edit-sup',
      expectedRevision: baseRev,
      command: {
        type: 'market.supplier.save',
        payload: { id: 'sup-1', input: { name: '甲工厂', type: '成衣厂', country: '中国', address: '苏州', capabilities: '梭织成衣', capacity: 10000, capacityUnit: '件', leadDays: 15 } },
      },
    });
    expect(revAfterSupplierEdit.receipt.revision).toBe(baseRev + 1);

    await expect(repo.execute(owner, ws.id, {
      requestId: 'req-pay-stale-supplier',
      expectedRevision: baseRev,
      command: {
        type: 'payable.request.submit',
        payload: { purpose: 'bill', supplierId: 'sup-1', currency: 'CNY', lines: [{ billId: 'bill-1', amount: 1000 }], reason: '货款申请' },
      },
    })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

    // 3) P0-2B: AI 提议人类确认 NON_REBASABLE_COMMAND（fulfillment.stock.count）在 sourceRevision 落后时禁止绕过合并
    const storedWs = db.workspaces.get(ws.id);
    storedWs.state.fulfillment.stock.push({
      id: 'stk-1', code: 'LOT-1', name: '全棉府绸', spec: '140cm', domain: 'fabric',
      onHand: 100, available: 100, reserved: 0, unit: '米', location: 'A-01', lot: 'LOT-1',
      positions: [{ location: 'A-01', available: 100 }],
    } as any);
    const propCmd = { type: 'fulfillment.stock.count', payload: { lines: [{ stockId: 'stk-1', location: 'A-01', counted: 100 }], note: '例行盘点' } };
    storedWs.state.agentProposals = [{
      id: 'prop-non-rebasable',
      ownerId: 'u-owner',
      ownerName: 'u-owner',
      state: 'pending',
      title: '盘点库存',
      summary: '例行盘点',
      command: propCmd,
      sourceRevision: revAfterSupplierEdit.receipt.revision,
      createdAt: '2026-10-15T08:00:00Z',
    }] as any;
    const afterUnrelated = await repo.execute(owner, ws.id, {
      requestId: 'req-unrelated-note',
      expectedRevision: revAfterSupplierEdit.receipt.revision,
      command: { type: 'calendar.save', payload: { title: '会议', date: '2026-10-16', time: '09:00', kind: 'meeting', note: '' } },
    });
    await expect(repo.execute(owner, ws.id, {
      requestId: 'req-confirm-stale-non-rebasable',
      expectedRevision: afterUnrelated.receipt.revision,
      command: { type: 'agent.proposal.confirm', payload: { id: 'prop-non-rebasable' } },
    })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
  });

  it('T2 P0-3 + P1-1 + P2-1: 跨月外币补偿触发已过账调汇锁、candidateMonths 捕获暂挂关联月、fxOrderActual 守历史截止日口径', () => {
    const state = createMistState(ctxOf(), 'empty');
    state.bankAccounts = [
      { id: 'acc-usd', code: 'BK-USD', name: '美元户', bankName: 'BOC', accountNo: '1111', currency: 'USD', openingBalance: 0, openingDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', actor: '财务' },
    ];
    state.receipts = [
      { id: 'r-sep', code: 'RC-SEP', date: '2026-09-20', payer: 'Factory', amount: 1000, remaining: 1000, currency: 'USD', ref: 'COMP-1', accountId: 'acc-usd', state: 'pending' },
    ];
    state.fxPeriodRates = [
      { id: 'fxr-08', code: 'FX-08', month: '2026-08', currency: 'USD', rate: '7.10', source: '人行', createdAt: '2026-08-31T00:00:00Z', actor: '财务' },
      { id: 'fxr-09', code: 'FX-09', month: '2026-09', currency: 'USD', rate: '7.20', source: '人行', createdAt: '2026-09-30T00:00:00Z', actor: '财务' },
      { id: 'fxr-01', code: 'FX-01', month: '2026-01', currency: 'USD', rate: '7.00', source: '人行', createdAt: '2026-01-31T00:00:00Z', actor: '财务' },
      { id: 'fxr-02', code: 'FX-02', month: '2026-02', currency: 'USD', rate: '7.05', source: '人行', createdAt: '2026-02-28T00:00:00Z', actor: '财务' },
      { id: 'fxr-03', code: 'FX-03', month: '2026-03', currency: 'USD', rate: '7.08', source: '人行', createdAt: '2026-03-31T00:00:00Z', actor: '财务' },
      { id: 'fxr-04', code: 'FX-04', month: '2026-04', currency: 'USD', rate: '7.12', source: '人行', createdAt: '2026-04-30T00:00:00Z', actor: '财务' },
    ];
    state.fxRevaluations = [{
      id: 'rv-sep', code: 'FXR-2026-09', month: '2026-09', monthEnd: '2026-09-30',
      unrealized: 0, realized: 0, total: 0, lines: [], createdAt: '2026-09-30T10:00:00Z', actor: '财务',
    }];

    // P0-3: 10 月 5 日将 9 月 20 日 USD 到账勾稽为工厂补偿 -> 必须被 9 月未作废调汇锁拦截
    const afterRecovery = structuredClone(state);
    afterRecovery.platform.claims.push({
      id: 'cl-1', code: 'CLM-1', orderId: 'o-1', invoiceId: 'i-1', problem: '质量', state: 'Processing', fileIds: [], dispositions: [],
      coordination: {
        recoveries: [{
          id: 'rec-1', supplierId: 'sup-1', supplierName: 'Factory', currency: 'USD', requested: 1000, agreed: 1000, method: 'payment', settled: 1000, status: 'settled',
          settlements: [{ id: 'rs-1', kind: 'receipt', receiptId: 'r-sep', amount: 1000, currency: 'USD', date: '2026-09-20', at: '2026-10-05T08:00:00Z', actor: '财务', reference: 'COMP-1' }],
        }],
      },
    } as any);
    expect(() => assertOpenFxRevaluationsUntouched(state, afterRecovery)).toThrow(/已有未作废期末调汇/);

    // P1-1: 1 月已调汇，1 月暂挂外币票据于 3 月关联结算（linkedAt = 2026-03-10）-> 4 月调汇必须检测到 3 月漏调
    const gapState = createMistState(ctxOf(), 'empty');
    gapState.fxPeriodRates = state.fxPeriodRates;
    gapState.fxRevaluations = [{
      id: 'rv-jan', code: 'FXR-2026-01', month: '2026-01', monthEnd: '2026-01-31',
      unrealized: 0, realized: 0, total: 0, lines: [], createdAt: '2026-01-31T10:00:00Z', actor: '财务',
    }];
    gapState.payables = {
      bills: [{
        id: 'bill-fx', code: 'AP-FX', supplierId: 'sup-1', supplier: 'Overseas', invoiceNo: 'OV-1',
        invoiceType: 'overseas', invoiceDate: '2026-01-10', registeredAt: '2026-01-10T08:00:00Z',
        currency: 'USD', amount: 500, taxAmount: 0, taxRate: '0%', due: '2026-04-30', dueBasis: 'Net 90',
        state: 'open', lines: [{ purchaseId: 'po-fx', amount: 500, settlementId: 'st-fx', linkedAt: '2026-03-10T04:00:00Z' }], fileIds: [],
      }],
      payments: [], allocations: [], requests: [], plans: [], settlements: [], deductions: [], prepaymentMoves: [], reversals: [],
    } as any;
    const previewApr = fxRevaluationPreview(gapState, '2026-04', '2026-04-30');
    expect(previewApr.blockers.some(b => b.includes('2026-03'))).toBe(true);

    // P2-1: fxOrderActual 排除截止日后核销，保留截止日后才冲回的历史核销
    const actState = createMistState(ctxOf(), 'empty');
    actState.fxPeriodRates = state.fxPeriodRates;
    actState.receipts = [
      { id: 'r1', code: 'RC-1', date: '2026-09-25', payer: 'Buyer', amount: 1000, remaining: 0, currency: 'USD', ref: 'TT-1', accountId: 'acc-usd', state: 'matched' },
      { id: 'r2', code: 'RC-2', date: '2026-09-25', payer: 'Buyer', amount: 1000, remaining: 1000, currency: 'USD', ref: 'TT-2', accountId: 'acc-usd', state: 'pending' },
    ];
    actState.fxRecords = [
      { id: 'fx-s1', code: 'FXS-1', kind: 'settlement', date: '2026-09-28', bankName: 'BOC', currency: 'USD', localCurrency: 'CNY', amount: 2000, localAmount: 14600, rate: '7.30', ref: 'S-1', fromAccountId: 'acc-usd', toAccountId: 'acc-cny', receipts: [{ receiptId: 'r1', amount: 1000 }, { receiptId: 'r2', amount: 1000 }], createdAt: '2026-09-28T08:00:00Z', actor: '财务' } as any,
    ];
    actState.invoices = [{ id: 'inv-1', code: 'INV-1', orderId: 'ord-1', customerId: 'c-1', customer: 'Buyer', currency: 'USD', amount: 1000, open: 0, due: '2026-10-25', financeStatus: 'confirmed', issuedAt: '2026-09-20' } as any];
    actState.allocations = [
      { id: 'al-late', receiptId: 'r1', invoiceId: 'inv-1', amount: 500, currency: 'USD', createdAt: '2026-10-05T08:00:00Z', actor: '财务' },
    ];
    actState.financeReversals = [
      { id: 'rev-1', kind: 'allocation', targetId: 'al-sep', at: '2026-10-05T08:00:00Z', actor: '财务', reason: '十月调整', allocation: { id: 'al-sep', receiptId: 'r2', invoiceId: 'inv-1', amount: 400, currency: 'USD', createdAt: '2026-09-28T08:00:00Z', actor: '财务' } } as any,
    ];
    const actualSep = fxOrderActual(actState, { id: 'ord-1', currency: 'USD', amount: 1000 }, '2026-09', '2026-09-30');
    expect(actualSep?.settledMinor).toBe(40000);
    expect(actualSep?.settledCnyMinor).toBe(292000);
  });

  it('T2 P1-2: 无 sensitive:profit 时 projectState 剥离 platform.pricing 与 platform.pricingParams 利润/加成敏感字段', () => {
    const state = createMistState(ctxOf(), 'empty');
    state.platform.pricingParams.push({
      id: 'pp-1', family: 'garment', version: 1, profitMargin: 28.5, commissionRate: 3,
      effectiveFrom: '2026-09-01', reason: '董事会核心利润目标', createdAt: '2026-09-01T00:00:00Z', createdBy: '总经理', createdById: 'u-gm',
    });
    state.platform.pricing.push({
      id: 'pt-1', orderId: 'o-1', currency: 'USD', purchaseCostCny: 68.5, refundRate: 13, exchangeRate: 7.2,
      profitMargin: 24.5, commissionRate: 3, basis: '成本基准', netUsdCost: 8.4211, profitAmount: 2.0632,
      commissionAmount: 0.3145, finalUnitPrice: 10.7988, createdAt: '2026-10-01T00:00:00Z',
      deviationReason: '战略大客特批让利',
      params: { id: 'pp-1', family: 'garment', version: 1, profitMargin: 28.5, commissionRate: 3, effectiveFrom: '2026-09-01' },
    });

    const empty = () => createMistState(ctxOf(), 'empty');
    const restricted = projectState(state, makeActor('u-viewer', ['pricing:read']), empty, 'owner').state;
    const dump = JSON.stringify(restricted.platform);
    expect(dump).not.toContain('28.5');
    expect(dump).not.toContain('24.5');
    expect(dump).not.toContain('8.4211');
    expect(dump).not.toContain('2.0632');
    expect(dump).not.toContain('68.5');
    expect(dump).not.toContain('董事会核心利润目标');
    expect(dump).not.toContain('战略大客特批让利');
    expect(restricted.platform.pricing[0].finalUnitPrice).toBe(10.7988);
    expect(restricted.platform.pricing[0].profitMasked).toBe(true);
    expect(restricted.platform.pricing[0].costMasked).toBe(true);
    expect(restricted.platform.pricingParams[0].profitMasked).toBe(true);

    const boss = projectState(state, makeActor('u-boss', ['pricing:read', 'sensitive:profit', 'sensitive:cost']), empty, 'owner').state;
    expect(boss.platform.pricing[0].profitMargin).toBe(24.5);
    expect(boss.platform.pricing[0].netUsdCost).toBe(8.4211);
    expect(boss.platform.pricingParams[0].profitMargin).toBe(28.5);
  });

  it('T2 P1-4/5/6/7 + P2-2: 减单超量基线失效、余量计划禁跨客改写、采购取消/转移阻断悬挂引用、51 笔争议不死锁与畸形输入 422 防护', () => {
    // P1-4: 减单后旧 overShip 不再生效
    const line: any = { id: 'l-1', orderId: 'o-1', name: '外套', style: 'CT-1', qty: 60, unit: '件', price: 10, made: 0, qc: 0, overShips: [{ id: 'os-1', ordered: 100, quantity: 120, max: 105, excess: 15, status: 'approved' }] };
    expect(approvedOverShip(line)).toBe(0);
    expect(lineShipLimit(line, { overPercent: 5, shortPercent: 5 }).limit).toBe(63);

    // P1-5: 余量出运计划禁止跨客户/跨板块改写
    let spState = createMistState(ctxOf(), 'empty');
    spState.files.push({ id: 'f-1', name: 'po.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k', createdAt: '2026-10-01T00:00:00Z' } as any);
    spState.customers.push(
      { id: 'c-a', code: 'C-A', name: '客户A', status: 'active' } as any,
      { id: 'c-b', code: 'C-B', name: '客户B', status: 'active' } as any,
    );
    const createdOrd = applyMistCommand(spState, {
      type: 'order.create',
      payload: {
        type: 'fabric',
        customerId: 'c-b',
        season: 'SS26',
        currency: 'USD',
        due: '2026-12-01',
        ownerId: 'u-sales',
        lines: [{ name: '面料B', style: 'FB-1', qty: 100, unit: '米', price: 10 }],
      },
    } as any, ctxOf({ actorId: 'u-sales' }));
    spState = createdOrd.state;
    const ordBId = String(createdOrd.result.id);
    const lineBId = spState.orderLines.find(l => l.orderId === ordBId)!.id;
    spState = applyMistCommand(spState, {
      type: 'order.governance.saveDraft',
      payload: {
        orderId: ordBId,
        input: { kind: 'external', poNumber: 'PO-B', paymentMethod: 'TT', depositPercent: 0, preShipmentPercent: 0, paymentNote: 'TT', incoterm: 'FOB', deliveryPlace: '上海', confirmationFileIds: ['f-1'], internalPurpose: '', receiver: '' },
      },
    }, ctxOf({ actorId: 'u-sales' })).state;
    spState = applyMistCommand(spState, { type: 'order.governance.submit', payload: { orderId: ordBId } }, ctxOf({ actorId: 'u-sales' })).state;
    spState = applyMistCommand(spState, { type: 'order.governance.decide', payload: { id: ordBId, decision: 'approved', note: '同意' } }, ctxOf({ actorId: 'u-mgr' })).state;
    spState.fulfillment.shippingPlans = [{
      id: 'spl-rem', code: 'SPL-02', customerId: 'c-a', customer: '客户A', domain: 'garment',
      targetDate: '2026-11-15', lines: [], state: 'planned', sourcePlanId: 'spl-1', sourcePlanCode: 'SPL-01',
      ownerId: 'u-sales', ownerName: '业务', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    }];
    expect(() => applyMistCommand(spState, {
      type: 'fulfillment.shippingPlans.save',
      payload: { id: 'spl-rem', targetDate: '2026-11-20', lines: [{ orderId: ordBId, lineId: lineBId, quantity: 50 }] },
    }, ctxOf())).toThrow(/余量出运计划不能跨客户或跨业务板块改写/);

    // P1-6: 采购取消 & 换厂阻断活跃出运计划、待审承接与未结 QC 扣款
    const cancelState = createMistState(ctxOf(), 'empty');
    const po: any = { id: 'po-1', code: 'CG-1', domain: 'garment', kind: 'finished', orderId: 'o-1', lineId: 'l-1', supplierId: 'sup-1', supplier: '甲厂', description: '成衣', quantity: 100, received: 0, unit: '件', price: 10, currency: 'CNY', due: '2026-11-01', destination: '仓库', state: 'approved', createdAt: '2026-10-01T00:00:00Z' };
    cancelState.fulfillment.purchases = [po];
    cancelState.productions = [{ id: 'pr-1', code: 'PR-1', orderId: 'o-1', lineId: 'l-1', sourcePurchaseId: 'po-1', factory: '甲厂', qty: 100, pct: 0, stage: '待开始', due: '2026-11-01' } as any];
    cancelState.fulfillment.shippingPlans = [{ id: 'sp-1', code: 'SPL-1', customerId: 'c-1', customer: '客户', domain: 'garment', targetDate: '2026-11-10', state: 'planned', lines: [{ orderId: 'o-1', lineId: 'l-1', productionId: 'pr-1', quantity: 50 }], ownerId: 'u-sales', ownerName: '业务', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' }];
    expect(purchaseTransferBlocker(cancelState, po)).toContain('出运计划');
    expect(() => applyMistCommand(cancelState, { type: 'payable.purchase.cancel', payload: { purchaseId: 'po-1', reason: '不再采购' } }, ctxOf())).toThrow(/出运计划/);

    // P1-7: 51 笔争议结算单确认不触发 >50 格式拦截死锁
    const stState = createMistState(ctxOf(), 'empty');
    stState.fulfillment.purchases = [{ id: 'po-st', code: 'CG-ST', domain: 'garment', kind: 'finished', orderId: 'o-1', lineId: 'l-1', supplierId: 'sup-1', supplier: '甲厂', description: '成衣', quantity: 100, received: 100, unit: '件', price: 100, currency: 'CNY', due: '2026-11-01', destination: '仓库', state: 'approved', createdAt: '2026-10-01T00:00:00Z' } as any];
    stState.fulfillment.receipts = [{ id: 'rc-st', purchaseId: 'po-st', quantity: 100, rejected: 0, destination: 'warehouse', location: '主仓', date: '2026-10-10', evidence: '收货', fileIds: [], actor: '仓管', createdAt: '2026-10-10T00:00:00Z' } as any];
    const disputes = Array.from({ length: 51 }, (_, i) => ({ id: `st-1-D${i + 1}`, description: `扣款项 ${i + 1}`, amount: 1 }));
    stState.payables = {
      bills: [], payments: [], allocations: [], requests: [], plans: [], deductions: [], prepaymentMoves: [], reversals: [],
      settlements: [{
        id: 'st-1', code: 'ST-1', purchaseId: 'po-st', purchaseCode: 'CG-ST', supplierId: 'sup-1', supplier: '甲厂',
        currency: 'CNY', unit: '件', price: 100, receiptIds: ['rc-st'], quantity: 100, rejected: 0, amount: 10000,
        final: true, disputes, note: '总结算', fileIds: [], state: 'pending', submitterId: 'u-sales', submittedBy: '业务', submittedAt: '2026-10-12T00:00:00Z',
      }],
    } as any;
    expect(() => applyMistCommand(stState, {
      type: 'payable.settlement.confirm',
      payload: {
        id: 'st-1',
        deductionAmount: 0,
        prepaymentApplied: 0,
        note: '全部不采纳',
        disputeDecisions: disputes.map(d => ({ disputeId: d.id, decision: 'declined', reason: '免扣' })),
      },
    }, ctxOf({ actorId: 'u-fin' }))).not.toThrow();

    // P2-2A: pickQuoteLines 拒绝超 200 条或非字符串元素
    const qState = createMistState(ctxOf(), 'empty');
    qState.market.quotations.push({ id: 'q-dos', code: 'QT-DOS', customerId: 'c-1', customer: 'Client', currency: 'USD', status: 'Accepted', lines: [{ id: 'ql-1', name: '面料', style: 'F-1', qty: 10, unit: '米', price: 5, amount: 50 }], total: 50, validUntil: '2026-12-31', createdAt: '2026-10-01T00:00:00Z' } as any);
    expect(() => applyMistCommand(qState, {
      type: 'market.quotation.skipLines',
      payload: { id: 'q-dos', lineIds: Array.from({ length: 201 }, () => 'ql-1'), reason: '测试' },
    } as any, ctxOf())).toThrow(/最多选择 200/);

    // P2-2B: order.split 畸形元素 [null] 抛出 422 MistCommandError 而非未捕获 TypeError
    const splitState = createMistState(ctxOf(), 'empty');
    splitState.orders.push({ id: 'ord-s', code: 'SO-F-S', type: 'fabric', customerId: 'c-1', customer: 'Client', season: 'SS26', currency: 'USD', lines: 1, qty: 10, amount: 100, due: '2026-12-01', progress: 0, state: '订单草稿', tone: 'neutral', checklist: [], governance: { status: 'draft', effectiveVersion: 0, rounds: [], contract: { kind: 'external', poNumber: '', paymentMethod: 'TT', depositPercent: null, preShipmentPercent: null, paymentNote: '', incoterm: '', deliveryPlace: '', confirmationFileIds: [] } } } as any);
    splitState.orderLines.push({ id: 'ls-1', orderId: 'ord-s', name: '棉布', style: 'C-1', qty: 10, unit: '米', price: 10, made: 0, qc: 0 } as any);
    try {
      applyMistCommand(splitState, { type: 'order.split', payload: { orderId: 'ord-s', lines: [null], reason: '拆分' } } as any, ctxOf());
      throw new Error('expected validation error');
    } catch (err) {
      expect(err).toBeInstanceOf(MistCommandError);
      expect(err).not.toBeInstanceOf(TypeError);
      expect((err as MistCommandError).code).toBe('VALIDATION');
    }
  });
});
