import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/tokenHelpers';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createOrganizationDepartment, retireOrganizationDepartment } from '../hr/organizationService';
import { createHrService } from '../hr/hrService';
import { createTeamShareService } from '../teams/teamShareService';
import {
  applyMistCommand,
  createMistState,
  getMistReviewTasks,
  mistCommandPermission,
  normalizeMistState,
  type MistContext,
} from '../shared/mistWorkspace';
import { applyDataScope, scopedHiddenFiles, scopedTargetViolation, type MistDataScope } from '../shared/mistDataScopeCore';
import { orderCancelBlockers } from '../shared/mistOrderGovernance';
import { applyOrderCostCommand } from '../shared/mistOrderCost';
import { applyStockOperation, MAX_STOCK_MOVEMENTS } from '../shared/mistStockOperations';
import { assertStockMovementCapacity } from '../shared/mistWorkspacePure';
import {
  collectCompanyBankMaskHints,
  maskSupplierBankTextWithHints,
  projectReviewTask,
  projectState,
} from './access';
import { agentGet } from './agentRead';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase } from './__tests__/support';

const NOW = '2026-10-15T08:00:00.000Z';
const COMPANY_UUID = '22222222-2222-4222-8222-222222222222';

function baseCtx(seqStart = 0): MistContext {
  let seq = seqStart;
  return {
    id: () => `ax2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: NOW,
    actorId: 'u-owner',
    actorName: 'Owner',
    members: [
      { id: 'u-owner', name: 'Owner', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-sales-a', name: 'Sales A', active: true, groups: ['fabric'] },
      { id: 'u-sales-b', name: 'Sales B', active: true, groups: ['fabric'] },
    ],
  };
}

function makeActor(overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-owner',
    displayName: 'Owner',
    roles: ['sales'],
    permissions: ['*'],
    departmentIds: [],
    companyId: COMPANY_UUID,
    ...overrides,
  };
}

async function withMistRepo(
  fn: (env: {
    repo: MistRepository;
    db: MemoryMistDatabase;
    owner: TokenPayload;
    wsId: string;
    seedState: (mutate: (state: ReturnType<typeof createMistState>) => void) => void;
  }) => Promise<void>,
) {
  const dir = await mkdtemp(path.join(tmpdir(), 'bambook-ax2-'));
  const prevLocal = process.env.MIST_LOCAL_WORKSPACE;
  process.env.MIST_LOCAL_WORKSPACE = '1';
  try {
    const db = new MemoryMistDatabase();
    const repo = new MistRepository(
      db,
      { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
      new MistPrivateFiles(dir),
      async (_tx, actor) => actor,
    );
    const owner = makeActor({
      userId: 'local-manager',
      displayName: 'Manager',
      roles: ['owner'],
      permissions: ['*'],
      companyId: undefined,
      mistLocal: true,
    } as any);
    const ws = await repo.create(owner, { name: 'AX2 Rebase Co', seed: 'demo' });
    const wsId = ws.id;
    const seedState = (mutate: (state: ReturnType<typeof createMistState>) => void) => {
      const row = db.workspaces.get(wsId)!;
      mutate(row.state);
    };
    await fn({ repo, db, owner, wsId, seedState });
  } finally {
    if (prevLocal === undefined) delete process.env.MIST_LOCAL_WORKSPACE;
    else process.env.MIST_LOCAL_WORKSPACE = prevLocal;
    await rm(dir, { recursive: true, force: true });
  }
}

describe('Wave AX2 backend 0-DDL scope, side-channel, rebase, order-cost, capacity & lock guards', () => {
  it('AX2-01: blocks out-of-scope costing historyReference, masks historyEvidence & approval/review details, keeps in-scope references', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.files.push(
      { id: 'file-secret-hist', name: 'secret.pdf', mime: 'application/pdf', size: 100, sha256: 'a', uploadedAt: NOW, uploadedBy: 'Sales B' } as any,
      { id: 'file-own-hist', name: 'own.pdf', mime: 'application/pdf', size: 100, sha256: 'b', uploadedAt: NOW, uploadedBy: 'Sales A' } as any,
    );
    state.customers.push(
      { id: 'c-a', code: 'C-A', name: 'Alpha Buyer', country: 'US', ownerId: 'u-sales-a', since: '2026-01-01' } as any,
      { id: 'c-b', code: 'C-B', name: 'Beta Buyer', country: 'DE', ownerId: 'u-sales-b', since: '2026-01-01' } as any,
    );
    state.market.quotations.push(
      {
        id: 'q-a-own',
        code: 'QT-A-OWN',
        customerId: 'c-a',
        ownerId: 'u-sales-a',
        currency: 'USD',
        status: 'sent',
        lines: [],
        createdAt: NOW,
        updatedAt: NOW,
      } as any,
      {
        id: 'q-b-secret',
        code: 'QT-B-SECRET',
        customerId: 'c-b',
        ownerId: 'u-sales-b',
        currency: 'USD',
        status: 'sent',
        lines: [],
        createdAt: NOW,
        updatedAt: NOW,
      } as any,
      {
        id: 'q-a-target',
        code: 'QT-A-TGT',
        customerId: 'c-a',
        ownerId: 'u-sales-a',
        currency: 'USD',
        status: 'pending',
        lines: [],
        costingSnapshots: [
          {
            id: 'cs-secret',
            createdAt: NOW,
            historyEvidence: {
              source: { quotationId: 'q-b-secret', customerId: 'c-b', quotationCode: 'QT-B-SECRET' },
              fileIds: ['file-secret-hist'],
            },
          },
          {
            id: 'cs-own',
            createdAt: NOW,
            historyEvidence: {
              source: { quotationId: 'q-a-own', customerId: 'c-a', quotationCode: 'QT-A-OWN' },
              fileIds: ['file-own-hist'],
            },
          },
        ],
        approval: {
          status: 'pending',
          details: [
            { label: '人工历史依据', value: 'cs-secret; 参考 Beta Buyer 历史单价 9.50 USD' },
            { label: '人工历史依据', value: 'cs-own; 参考 Alpha Buyer 历史单价 11.20 USD' },
            { label: '客户', value: 'Alpha Buyer' },
          ],
        },
        approvalHistory: [
          {
            status: 'submitted',
            details: [
              { label: '人工历史依据', value: 'cs-secret; 参考 Beta Buyer 历史单价 9.50 USD' },
              { label: '人工历史依据', value: 'cs-own; 参考 Alpha Buyer 历史单价 11.20 USD' },
            ],
          },
        ],
        createdAt: NOW,
        updatedAt: NOW,
      } as any,
    );

    const scopeA: MistDataScope = { actorId: 'u-sales-a', userIds: ['u-sales-a'], teamIds: [] };

    // Out-of-scope historyReference.quotationId is blocked on write
    const badWrite = scopedTargetViolation(state, scopeA, {
      type: 'market.quotation.costing.save',
      payload: { quotationId: 'q-a-target', historyReference: { quotationId: 'q-b-secret' } },
    });
    expect(badWrite).toEqual({ path: 'market.quotations', id: 'q-b-secret' });

    // In-scope historyReference.quotationId is allowed on write
    const okWrite = scopedTargetViolation(state, scopeA, {
      type: 'market.quotation.costing.save',
      payload: { quotationId: 'q-a-target', historyReference: { quotationId: 'q-a-own' } },
    });
    expect(okWrite).toBeNull();

    // applyDataScope strips out-of-scope historyEvidence, hides its files, and filters approval details
    const scoped = applyDataScope(state, scopeA, 'u-sales-a');
    const qTarget = scoped.market.quotations.find((q: any) => q.id === 'q-a-target') as any;
    expect(qTarget).toBeTruthy();
    const snapSecret = qTarget.costingSnapshots.find((s: any) => s.id === 'cs-secret');
    const snapOwn = qTarget.costingSnapshots.find((s: any) => s.id === 'cs-own');
    expect(snapSecret.historyEvidence).toBeUndefined();
    expect(snapSecret.historyEvidenceMasked).toBe(true);
    expect(snapOwn.historyEvidence?.source?.quotationId).toBe('q-a-own');
    expect(scopedHiddenFiles(scoped).has('file-secret-hist')).toBe(true);
    expect(scopedHiddenFiles(scoped).has('file-own-hist')).toBe(false);
    expect(qTarget.approval.details.some((d: any) => d.value.includes('cs-secret'))).toBe(false);
    expect(qTarget.approval.details.some((d: any) => d.value.includes('cs-own'))).toBe(true);
    expect(qTarget.approvalHistory[0].details.some((d: any) => d.value.includes('cs-secret'))).toBe(false);
    expect(qTarget.approvalHistory[0].details.some((d: any) => d.value.includes('cs-own'))).toBe(true);

    // projectReviewTask filters out-of-scope 人工历史依据 when scope is provided
    const salesAActor = makeActor({
      userId: 'u-sales-a',
      permissions: ['quotations:read', 'sensitive:cost', 'sensitive:profit'],
    });
    const reviewTask = projectReviewTask(
      state,
      {
        id: 'quotation:q-a-target',
        kind: 'quotation',
        entityId: 'q-a-target',
        title: 'QT-A-TGT',
        status: 'pending',
        details: [
          { label: '人工历史依据', value: 'cs-secret; 参考 Beta Buyer 历史单价 9.50 USD' },
          { label: '人工历史依据', value: 'cs-own; 参考 Alpha Buyer 历史单价 11.20 USD' },
        ],
      } as any,
      salesAActor,
      scopeA,
    );
    expect(reviewTask.details.some(d => d.value.includes('cs-secret'))).toBe(false);
    expect(reviewTask.details.some(d => d.value.includes('cs-own'))).toBe(true);
  });

  it('AX2-02: strips algebraic profit side-channels from platform.pricing, quote lines, costingSnapshots & agentGet when lacking sensitive:profit', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.platform.pricing.push({
      id: 'pt-ax2',
      orderId: 'o-1',
      currency: 'USD',
      fabricCostSnapshotId: 'fcs-1',
      purchaseCostCny: 68.5,
      refundRate: 13,
      exchangeRate: 7.2,
      profitMargin: 24.5,
      commissionRate: 3,
      basis: '成本 68.5 毛利 24.5%',
      netUsdCost: 8.42,
      profitAmount: 2.06,
      commissionAmount: 0.25,
      finalUnitPrice: 10.74,
      createdAt: NOW,
    });
    state.market.quotations.push({
      id: 'q-ax2',
      code: 'QT-AX2',
      customerId: 'c-1',
      ownerId: 'u-owner',
      currency: 'USD',
      status: 'sent',
      lines: [
        {
          id: 'ql-1',
          name: 'Cotton Twill',
          style: 'CT-01',
          qty: 1000,
          unit: '米',
          price: '10.74',
          cost: '8.42',
          pricingTrialId: 'pt-ax2',
        },
      ],
      costingSnapshots: [
        {
          id: 'cs-1',
          createdAt: NOW,
          input: { method: 'margin_floor', targetPercent: 25, strategyBasis: '按成本 8.42 毛利率 24.5% 推算' },
          result: {
            marginPercent: 24.5,
            profitMargin: 24.5,
            unitDifference: 2.32,
            suggestedPrice: 11.2,
            suggestedQuotePrice: 11.5,
          },
          historyEvidence: {
            source: {
              quotationId: 'q-hist',
              costing: {
                method: 'margin_floor',
                marginPercent: 22.1,
                unitDifference: 1.8,
                suggestedPrice: 10.9,
                suggestedQuotePrice: 11.1,
                strategyBasis: '历史毛利率 22.1%',
              },
            },
          },
        },
      ],
      createdAt: NOW,
      updatedAt: NOW,
    } as any);

    const costOnlyActor = makeActor({
      userId: 'u-cost-only',
      permissions: ['pricing:read', 'quotations:read', 'sensitive:cost'],
    });
    const empty = () => createMistState(baseCtx(50), 'empty');
    const projected = projectState(state, costOnlyActor, empty, 'u-owner').state;

    const pt = projected.platform.pricing[0] as any;
    expect(pt.fabricCostSnapshotId).toBeUndefined();
    expect(pt.refundRate).toBeUndefined();
    expect(pt.exchangeRate).toBeUndefined();
    expect(pt.commissionRate).toBeUndefined();
    expect(pt.profitMasked).toBe(true);
    expect(pt.finalUnitPrice).toBe(10.74);

    const quote = projected.market.quotations[0] as any;
    expect(quote.lines[0].pricingTrialId).toBeUndefined();
    expect(quote.lines[0].cost).toBe('');
    expect(quote.lines[0].costMasked).toBe(true);

    const snap = quote.costingSnapshots[0];
    expect(snap.input?.method).toBeUndefined();
    expect(snap.input?.targetPercent).toBeUndefined();
    expect(snap.result?.unitDifference).toBeUndefined();
    expect(snap.result?.suggestedPrice).toBeUndefined();
    expect(snap.result?.suggestedQuotePrice).toBeUndefined();
    expect(snap.historyEvidence?.source?.costing?.unitDifference).toBeUndefined();
    expect(snap.historyEvidence?.source?.costing?.suggestedPrice).toBeUndefined();
    expect(snap.historyEvidence?.source?.costing?.suggestedQuotePrice).toBeUndefined();
    expect(snap.historyEvidence?.source?.costing?.method).toBeUndefined();

    // agentGet aligns with projectState on quote line pricingTrialId & costingSnapshots
    const aQuote = agentGet(state, costOnlyActor, 'quotation', 'q-ax2').data as any;
    expect(aQuote.lines[0].pricingTrialId).toBeUndefined();
    expect(aQuote.lines[0].cost).toBe('');
    expect(aQuote.lines[0].costMasked).toBe(true);
    expect(aQuote.costingSnapshots[0].result?.unitDifference).toBeUndefined();
    expect(aQuote.costingSnapshots[0].result?.suggestedPrice).toBeUndefined();
  });

  it('AX2-05: collectCompanyBankMaskHints harvests frozen snapshot bank accounts and labeled fallback masks unhinted accounts', () => {
    const state = createMistState(baseCtx(), 'empty');
    (state.platform.credits as any).push({
      id: 'cr-1',
      printVersions: [
        {
          id: 'pv-1',
          snapshot: {
            issuer: {
              bankName: 'Historical Export Bank',
              bankAccount: '6222-9988-7766-5544',
              swift: 'HISTCNSHXXX',
            },
          },
        },
      ],
    });
    (state as any).customerStatements = [
      {
        id: 'st-1',
        snapshot: {
          sections: [
            {
              remit: [
                {
                  bankName: 'Legacy Settlement Bank',
                  accountNo: '4000-1122-3344-5566',
                  iban: 'DE89370400440532013000',
                  swift: 'LEGYCNSHXXX',
                },
              ],
            },
          ],
        },
      },
    ];

    const hints = collectCompanyBankMaskHints(state);
    expect(hints.accountNos).toContain('6222-9988-7766-5544');
    expect(hints.accountNos).toContain('4000-1122-3344-5566');
    expect(hints.accountNos).toContain('DE89370400440532013000');
    expect(hints.swifts).toContain('HISTCNSHXXX');
    expect(hints.swifts).toContain('LEGYCNSHXXX');

    const maskedFrozen = maskSupplierBankTextWithHints('请汇款至 6222-9988-7766-5544 或 4000-1122-3344-5566', hints.accountNos, hints.swifts);
    expect(maskedFrozen).not.toContain('6222-9988-7766-5544');
    expect(maskedFrozen).not.toContain('4000-1122-3344-5566');

    const maskedFallback = maskSupplierBankTextWithHints('收款账号：621483001122334455', [], []);
    expect(maskedFallback).not.toContain('621483001122334455');
  });

  it('AX2-03, AX2-06, AX2-07, AX2-08 & AX2-09: rebase conflict guards cover payable reversals, weekly archive, fx/period/invoice code, order governance pool/cost/claims, dev commands & qc reports', async () => {
    await withMistRepo(async ({ repo, db, owner, wsId, seedState }) => {
      // AX2-06: team.weekly.archive is non-rebasable
      const firstDev = db.workspaces.get(wsId)!.state.devs[0];
      const revBeforeArchive = db.workspaces.get(wsId)!.revision;
      await repo.execute(owner, wsId, {
        requestId: 'ax2-06-concurrent-dev',
        expectedRevision: revBeforeArchive,
        command: { type: 'development.update', payload: { devId: firstDev.id, patch: { note: 'concurrent-edit' } } } as any,
      });
      await expect(
        repo.execute(owner, wsId, {
          requestId: 'ax2-06-stale-archive',
          expectedRevision: revBeforeArchive,
          command: { type: 'team.weekly.archive', payload: { weekStart: '2026-10-12' } } as any,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // AX2-03: payable.prepayment.reverse conflicts when payables.reversals changes concurrently
      seedState(s => {
        const sup = s.market.suppliers[0];
        const po = s.fulfillment.purchases[0];
        s.payables.payments.push({
          id: 'pp-ax2-2',
          paymentId: 'pay-ax2-2',
          code: 'PAY-AX2-2',
          supplierId: sup?.id || 'sup-1',
          supplier: sup?.name || 'Mill',
          currency: po?.currency || 'CNY',
          amount: 500,
          date: '2026-10-10',
          reference: 'R-AX2-2',
          fileIds: [],
          note: '',
          createdAt: NOW,
          actor: 'Manager',
          purpose: 'bill',
        } as any);
        s.payables.prepaymentMoves.push({
          id: 'pm-ax2-1',
          code: 'PM-AX2-1',
          kind: 'refund',
          purchaseId: po?.id || 'po-1',
          purchaseCode: po?.code || 'PO-1',
          supplierId: sup?.id || 'sup-1',
          supplier: sup?.name || 'Mill',
          currency: po?.currency || 'CNY',
          amount: 200,
          date: '2026-10-10',
          reference: 'RF-1',
          fileIds: [],
          note: '',
          createdAt: NOW,
          actor: 'Manager',
        } as any);
      });
      const revPay = db.workspaces.get(wsId)!.revision;
      await repo.execute(owner, wsId, {
        requestId: 'ax2-03-concurrent-rev',
        expectedRevision: revPay,
        command: { type: 'payable.payment.reverse', payload: { supplierPaymentId: 'pp-ax2-2', reason: 'dup' } } as any,
      });
      await expect(
        repo.execute(owner, wsId, {
          requestId: 'ax2-03-stale-prepay-rev',
          expectedRevision: revPay,
          command: { type: 'payable.prepayment.reverse', payload: { id: 'pm-ax2-1', reason: 'test' } } as any,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // AX2-07: finance.reconcile resolves invoice by code AND conflicts on periodCloses mutation
      const rowRec = db.workspaces.get(wsId)!;
      const demoOrdForInv = rowRec.state.orders[0];
      const demoCust = rowRec.state.customers.find(c => c.id === demoOrdForInv.customerId) || rowRec.state.customers[0];
      const invCurrency = demoOrdForInv.currency || 'USD';
      const rcptId = 'rcpt-ax2-usd';
      rowRec.state.receipts.push({
        id: rcptId,
        code: 'RC-AX2-USD',
        currency: invCurrency,
        amount: 500,
        remaining: 500,
        receivedAt: '2026-10-12',
        date: '2026-10-12',
        payer: demoCust?.name || 'Alpha',
      } as any);
      rowRec.state.invoices.push({
        id: 'inv-ax2-code',
        code: 'INV-AX2-CODE',
        orderId: demoOrdForInv.id,
        customerId: demoCust?.id || 'c-1',
        customer: demoCust?.name || 'Alpha',
        currency: invCurrency,
        amount: 500,
        open: 500,
        due: '2026-11-10',
        issuedAt: '2026-10-10',
        financeStatus: 'confirmed',
      } as any);
      const revRec = rowRec.revision;
      await repo.execute(owner, wsId, {
        requestId: 'ax2-07-close-period',
        expectedRevision: revRec,
        command: { type: 'finance.period.close', payload: { month: '2026-09', note: 'close' } } as any,
      });
      await expect(
        repo.execute(owner, wsId, {
          requestId: 'ax2-07-stale-reconcile',
          expectedRevision: revRec,
          command: { type: 'finance.reconcile', payload: { receiptId: rcptId, invoiceId: 'INV-AX2-CODE', amount: 100 } } as any,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // AX2-08: order.governance.requestCancel conflicts when generic pool stock reservation for order changes
      const rowOrd = db.workspaces.get(wsId)!;
      const cancelOrdId = 'ord-ax2-cancel';
      rowOrd.state.orders.push({
        id: cancelOrdId,
        code: 'SO-AX2-CANCEL',
        customerId: rowOrd.state.customers[0].id,
        customer: rowOrd.state.customers[0].name,
        type: 'garment',
        currency: 'USD',
        amount: 1000,
        createdAt: NOW,
        due: '2026-12-01',
        progress: 10,
        state: '执行中',
        tone: 'accent',
        owner: 'Manager',
        ownerId: owner.userId,
        governance: { status: 'approved', contract: { kind: 'customer' }, approvedAt: NOW, approvedBy: 'Manager', revisions: [], cancelRequest: null },
      } as any);
      const poolStockId = 'stk-ax2-pool';
      rowOrd.state.fulfillment.stock.push({
        id: poolStockId,
        code: 'STK-AX2',
        orderId: '',
        lineId: '',
        name: 'Pool Fabric',
        unit: '米',
        available: 100,
        onHand: 100,
        locked: 0,
        location: 'A1',
        reservations: [{ id: 'res-ax2-1', orderId: cancelOrdId, lineId: '', quantity: 20, issued: 0, at: NOW, actor: 'Manager' }],
      } as any);
      const revOrd = rowOrd.revision;
      await repo.execute(owner, wsId, {
        requestId: 'ax2-08-release-pool-res',
        expectedRevision: revOrd,
        command: { type: 'fulfillment.stock.release', payload: { stockId: poolStockId, reservationId: 'res-ax2-1', reason: 'free' } } as any,
      });
      await expect(
        repo.execute(owner, wsId, {
          requestId: 'ax2-08-stale-cancel',
          expectedRevision: revOrd,
          command: { type: 'order.governance.requestCancel', payload: { orderId: cancelOrdId, reason: 'cancel' } } as any,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

      // AX2-09: development.recordSample conflicts when target dev changes concurrently
      const rowDev = db.workspaces.get(wsId)!;
      const demoDev = rowDev.state.devs.find(d => !d.closure && !d.billing?.request)!;
      const verAx2Id = 'ver-ax2-sample';
      rowDev.state.versions.push({
        id: verAx2Id,
        devId: demoDev.id,
        label: 'R9-A',
        createdAt: NOW,
        confirmations: [],
        fileIds: [],
      } as any);
      demoDev.versionIds.push(verAx2Id);
      const revDev = rowDev.revision;
      await repo.execute(owner, wsId, {
        requestId: 'ax2-09-concurrent-dev-note',
        expectedRevision: revDev,
        command: { type: 'development.update', payload: { devId: demoDev.id, patch: { note: 'updated-ax2' } } } as any,
      });
      await expect(
        repo.execute(owner, wsId, {
          requestId: 'ax2-09-stale-sample',
          expectedRevision: revDev,
          command: {
            type: 'development.recordSample',
            payload: {
              devId: demoDev.id,
              versionId: verAx2Id,
              sample: 'SMP-AX2-01',
              quantity: 2,
              form: '米样',
              unit: '米',
              returnedAt: '2026-10-14',
            },
          } as any,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
    });
  });

  it('AX2-10: orderCancelBlockers blocks unvoided expenses, declared customs & active claims; orderCost rejects cancelled orders', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.orders.push({
      id: 'ord-c1',
      code: 'SO-C1',
      customerId: 'c-1',
      ownerId: 'u-owner',
      type: 'garment',
      currency: 'USD',
      status: 'active',
    } as any);
    state.fulfillment.shipments.push({
      id: 'sh-c1',
      code: 'SH-C1',
      state: 'planned',
      lines: [{ orderId: 'ord-c1', lineId: 'ol-1', qty: 10 }],
    } as any);
    state.fulfillment.customs.push({
      id: 'cus-c1',
      code: 'CUS-C1',
      shipmentId: 'sh-c1',
      status: 'declared',
    } as any);
    (state as any).orderCosts = {
      expenses: [
        { id: 'exp-1', code: 'EXP-1', orderId: 'ord-c1', amount: 100, currency: 'CNY', shares: [{ orderId: 'ord-c1', amount: 100 }] },
      ],
    };
    state.platform.claims.push({
      id: 'clm-1',
      code: 'CLM-1',
      orderId: 'ord-c1',
      state: 'Open',
    } as any);

    const blockers = orderCancelBlockers(state, state.orders[0]);
    expect(blockers.some(b => b.includes('CUS-C1'))).toBe(true);
    expect(blockers.some(b => b.includes('未作废的订单费用'))).toBe(true);
    expect(blockers.some(b => b.includes('CLM-1'))).toBe(true);

    // Cancelled orders are terminated for both cost.expense.register and cost.expense.payable
    state.orders.push({
      id: 'ord-cancelled',
      code: 'SO-CANCELLED',
      customerId: 'c-1',
      ownerId: 'u-owner',
      type: 'garment',
      currency: 'USD',
      amount: 1000,
      status: 'cancelled',
      governance: { status: 'cancelled' },
    } as any);
    expect(() =>
      applyOrderCostCommand(
        state,
        {
          type: 'cost.expense.register',
          payload: {
            scope: 'orders',
            orderIds: ['ord-cancelled'],
            category: 'freight',
            basis: 'equal',
            date: '2026-10-15',
            amount: 500,
            currency: 'CNY',
            ref: 'FR-1',
          },
        } as any,
        baseCtx(),
      ),
    ).toThrow(/作废|取消/);

    (state as any).orderCosts.expenses.push({
      id: 'exp-cancelled',
      code: 'EXP-C',
      category: 'freight',
      date: '2026-10-10',
      currency: 'CNY',
      amount: 300,
      ref: 'INV-C',
      shares: [{ orderId: 'ord-cancelled', amount: 300 }],
    });
    expect(() =>
      applyOrderCostCommand(
        state,
        {
          type: 'cost.expense.payable',
          payload: { id: 'exp-cancelled', supplierId: 'sup-1', due: '2026-11-10' },
        },
        baseCtx(),
      ),
    ).toThrow(/已取消订单/);
  });

  it('AX2-04 & AX2-11: createOrganizationDepartment & retireOrganizationDepartment enforce Company -> Department (FOR UPDATE on retire) -> UserAccount lock order', async () => {
    const createCalls: string[] = [];
    const txCreate: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...vals: unknown[]) => {
        createCalls.push(strings.join('?') + '|' + JSON.stringify(vals));
        return [{ id: 'u-head' }];
      }),
      department: {
        findUnique: vi.fn(async () => ({ id: 'root-1', companyId: COMPANY_UUID, parentId: null, status: 'active' })),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: any) => data),
      },
      userAccount: { count: vi.fn(async () => 1) },
      employeeProfile: { findMany: vi.fn(async () => []) },
    };
    await runWithCompanyContext(COMPANY_UUID, () =>
      createOrganizationDepartment(
        { $transaction: vi.fn(async (fn: any) => fn(txCreate)) } as any,
        { name: 'New Dept', parentId: 'root-1', headId: 'u-head' },
        { canAssignHead: true },
      ),
    );
    expect(createCalls).toHaveLength(3);
    expect(createCalls[0]).toContain('FROM "Company"');
    expect(createCalls[1]).toContain('FROM "Department"');
    expect(createCalls[2]).toContain('FROM "UserAccount"');

    const retireCalls: string[] = [];
    const updatedAt = new Date('2026-10-15T08:00:00.000Z');
    const txRetire: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...vals: unknown[]) => {
        retireCalls.push(strings.join('?') + '|' + JSON.stringify(vals));
        return [];
      }),
      department: {
        findUnique: vi.fn(async ({ where }: any) =>
          where.id === 'dept-z'
            ? { id: 'dept-z', companyId: COMPANY_UUID, parentId: 'root-1', status: 'active', headId: 'u-z', updatedAt }
            : { id: 'dept-a', companyId: COMPANY_UUID, parentId: 'root-1', status: 'active', headId: null, updatedAt },
        ),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      team: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
      jobPosition: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
      userRole: {
        findMany: vi.fn(async () => [{ userId: 'u-a' }]),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 1 })) },
      userAccount: {
        count: vi.fn(async () => 1),
        findMany: vi.fn(async () => [{ id: 'u-a', metadata: {} }, { id: 'u-z', metadata: {} }]),
        updateMany: vi.fn(async () => ({ count: 2 })),
        update: vi.fn(async () => ({})),
      },
    };
    await runWithCompanyContext(COMPANY_UUID, () =>
      retireOrganizationDepartment(
        { $transaction: vi.fn(async (fn: any) => fn(txRetire)) } as any,
        'dept-z',
        { targetDepartmentId: 'dept-a', expectedUpdatedAt: updatedAt.toISOString() },
      ),
    );
    expect(retireCalls).toHaveLength(3);
    expect(retireCalls[0]).toContain('FROM "Company"');
    expect(retireCalls[1]).toContain('FROM "Department"');
    expect(retireCalls[1]).toContain('ORDER BY "id" ASC FOR UPDATE');
    expect(retireCalls[1]).toContain('["dept-a","dept-z"]');
    expect(retireCalls[2]).toContain('FROM "UserAccount"');
    expect(retireCalls[2]).toContain('ORDER BY "id" ASC FOR NO KEY UPDATE');
    expect(retireCalls[2]).toContain('["u-a","u-z"]');
  });

  it('AX2-12: teamShareService re-verifies team leader & relation write access inside transaction after FOR SHARE locks', async () => {
    const leaderActor = makeActor({
      userId: 'u-leader',
      roles: ['sales'],
      roleIds: ['role-sales'],
      permissions: ['relations:read'],
      departmentIds: ['dept-1'],
    });

    // 1. Concurrent demotion between pre-tx check and tx FOR SHARE lock blocks grantEntitiesToTeam
    const txDemoted: any = {
      $queryRaw: vi.fn(async () => []),
      team: {
        findFirst: vi.fn(async ({ where, select }: any) => {
          if (where?.leaderId && where.leaderId !== 'u-new-leader') return null;
          return select?.leaderId ? { leaderId: 'u-new-leader' } : { id: 't-1', deletedAt: null, status: 'active' };
        }),
      },
      teamMember: { findFirst: vi.fn(async () => null) },
      relation: { findFirst: vi.fn(async () => ({ id: 'rel-1', sensitivity: 'normal', ownerId: 'u-leader', departmentId: 'dept-1', salesRepIds: [] })) },
      teamDataGrant: { upsert: vi.fn(async () => ({})) },
    };
    const prismaGrantDemoted: any = {
      teamMember: { findFirst: vi.fn(async () => ({ id: 'tm-1' })) },
      team: {
        findFirst: vi.fn(async ({ select }: any) =>
          select?.leaderId ? { leaderId: 'u-leader' } : { id: 't-1', deletedAt: null, status: 'active' },
        ),
      },
      relation: { findFirst: vi.fn(async () => ({ id: 'rel-1', sensitivity: 'normal', ownerId: 'u-leader', departmentId: 'dept-1', salesRepIds: [] })) },
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-leader',
          status: 'active',
          deletedAt: null,
          primaryDeptId: 'dept-1',
          roles: [{
            roleId: 'role-sales',
            departmentId: 'dept-1',
            role: { id: 'role-sales', code: 'role-sales', isActive: true, permissions: [{ permission: { scope: 'relations:read' } }], dataScopeRules: { relations: { kind: 'self' } } },
          }],
        })),
        findMany: vi.fn(async () => []),
      },
      company: { findFirst: vi.fn(async () => ({ id: COMPANY_UUID, status: 'active', settings: {} })) },
      companyMember: { findFirst: vi.fn(async () => ({ companyId: COMPANY_UUID, status: 'active', company: { id: COMPANY_UUID, status: 'active', settings: {} } })) },
      department: { findMany: vi.fn(async () => []) },
      userRole: {
        findMany: vi.fn(async () => [{
          roleId: 'role-sales',
          departmentId: 'dept-1',
          role: { id: 'role-sales', code: 'role-sales', isActive: true, permissions: ['relations:read'], dataScopeRules: { relations: { kind: 'self' } } },
        }]),
      },
      role: { findMany: vi.fn(async () => []) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      auditLog: { create: vi.fn(async () => ({})) },
      $transaction: vi.fn(async (fn: any) => fn(txDemoted)),
    };
    const svc1 = createTeamShareService(prismaGrantDemoted);
    const grantRes = await svc1.grantEntitiesToTeam(leaderActor, 't-1', [
      { entityType: 'relation', entityId: 'rel-1', permission: 'read' },
    ]);
    expect(grantRes.ok).toBe(false);
    expect(grantRes.error?.code).toBe('FORBIDDEN');
    expect(txDemoted.teamDataGrant.upsert).not.toHaveBeenCalled();

    // 2. Concurrent customer handover between pre-tx check and tx FOR SHARE lock blocks grantEntitiesToTeam
    const txHandedOver: any = {
      $queryRaw: vi.fn(async () => []),
      team: {
        findFirst: vi.fn(async ({ select }: any) =>
          select?.leaderId ? { leaderId: 'u-leader' } : { id: 't-1', deletedAt: null, status: 'active' },
        ),
      },
      teamMember: { findFirst: vi.fn(async () => ({ id: 'tm-1' })) },
      relation: { findFirst: vi.fn(async () => ({ id: 'rel-1', sensitivity: 'normal', ownerId: 'u-other-sales', departmentId: 'dept-other', salesRepIds: [] })) },
      teamDataGrant: { upsert: vi.fn(async () => ({})) },
    };
    const prismaHandover: any = { ...prismaGrantDemoted, $transaction: vi.fn(async (fn: any) => fn(txHandedOver)) };
    const svcHandover = createTeamShareService(prismaHandover);
    const handoverRes = await svcHandover.grantEntitiesToTeam(leaderActor, 't-1', [
      { entityType: 'relation', entityId: 'rel-1', permission: 'read' },
    ]);
    expect(handoverRes.ok).toBe(false);
    expect(handoverRes.error?.code).toBe('GRANT_SCOPE_BLOCKED');
    expect(txHandedOver.teamDataGrant.upsert).not.toHaveBeenCalled();

    // 3. Concurrent team dissolve blocks revokeGrant inside transaction
    const txDissolved: any = {
      $queryRaw: vi.fn(async () => []),
      team: {
        findFirst: vi.fn(async () => ({ id: 't-1', deletedAt: BigInt(Date.now()), status: 'dissolved' })),
      },
      teamMember: { findFirst: vi.fn(async () => ({ id: 'tm-1' })) },
      teamDataGrant: { findUnique: vi.fn(async () => ({ id: 'g-1', revokedAt: null })), updateMany: vi.fn(async () => ({ count: 1 })) },
    };
    const prismaRevokeDissolved: any = {
      teamMember: { findFirst: vi.fn(async () => ({ id: 'tm-1' })) },
      team: { findFirst: vi.fn(async () => ({ leaderId: 'u-leader' })) },
      $transaction: vi.fn(async (fn: any) => fn(txDissolved)),
    };
    const svc2 = createTeamShareService(prismaRevokeDissolved);
    const revRes = await svc2.revokeGrant(leaderActor, 't-1', 'relation', 'rel-1', 'done');
    expect(revRes.ok).toBe(false);
    expect(revRes.error?.code).toBe('TEAM_DISSOLVED');
    expect(txDissolved.teamDataGrant.updateMany).not.toHaveBeenCalled();
  });

  it('AX2-04 & AX2-13: hrService Suspend disables account/leadership/approvals/overrides, locks Department->Team->UserAccount->EmployeeProfile, and Resume symmetrically re-enables', async () => {
    const lockOrder: string[] = [];
    const userState: any = {
      id: 'u-emp',
      displayName: 'Emp One',
      status: 'active',
      primaryDeptId: 'dept-1',
      metadata: { note: 'keep' },
    };
    const profileState: any = {
      id: 'ep-1',
      userId: 'u-emp',
      employmentStatus: 'Regular',
      deletedAt: null,
    };
    const approvalRevoke = vi.fn(async () => ({ count: 1 }));
    const overrideRevoke = vi.fn(async () => ({ count: 1 }));
    const teamClear = vi.fn(async () => ({ count: 1 }));
    const deptClear = vi.fn(async () => ({ count: 1 }));
    const leaveTeams = vi.fn(async () => ({ count: 1 }));

    const prisma: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('"Department"')) lockOrder.push('Department');
        else if (sql.includes('"Team"')) lockOrder.push('Team');
        else if (sql.includes('"JobPosition"')) lockOrder.push('JobPosition');
        else if (sql.includes('"UserAccount"')) lockOrder.push('UserAccount');
        else if (sql.includes('"EmployeeProfile"')) lockOrder.push('EmployeeProfile');
        return [];
      }),
      userAccount: {
        findUnique: vi.fn(async () => ({ ...userState })),
        update: vi.fn(async ({ data }: any) => {
          if (data.status !== undefined) userState.status = data.status;
          if (data.primaryDeptId !== undefined) userState.primaryDeptId = data.primaryDeptId;
          if (data.metadata !== undefined) userState.metadata = data.metadata;
          return userState;
        }),
      },
      employeeProfile: {
        findFirst: vi.fn(async () => ({ ...profileState })),
        update: vi.fn(async ({ data }: any) => {
          Object.assign(profileState, data);
          return profileState;
        }),
      },
      employmentEvent: { create: vi.fn(async ({ data }: any) => data) },
      teamMember: { updateMany: leaveTeams },
      team: { updateMany: teamClear },
      department: { updateMany: deptClear },
      orderApprovalAuthority: { updateMany: approvalRevoke },
      userPermissionOverrides: { updateMany: overrideRevoke },
      auditLog: { create: vi.fn(async () => ({})) },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };

    const hr = createHrService(prisma);
    const suspended = await hr.recordEmploymentEvent('u-hr', {
      userId: 'u-emp',
      type: 'Suspend',
      effectiveDate: '2026-10-15',
      reason: 'leave',
    });
    expect(lockOrder).toEqual(['Department', 'Team', 'UserAccount', 'EmployeeProfile']);
    expect(suspended.accountDisabled).toBe(true);
    expect(userState.status).toBe('disabled');
    expect(userState.metadata.disabledReason).toBe('suspension');
    expect(userState.metadata.sessionsRevokedAt).toBeTruthy();
    expect(leaveTeams).toHaveBeenCalled();
    expect(teamClear).toHaveBeenCalled();
    expect(deptClear).toHaveBeenCalled();
    expect(approvalRevoke).toHaveBeenCalledWith({ where: { userId: 'u-emp', active: true }, data: { active: false } });
    expect(overrideRevoke).toHaveBeenCalledWith({ where: { userId: 'u-emp', isActive: true }, data: { isActive: false } });

    const resumed = await hr.recordEmploymentEvent('u-hr', {
      userId: 'u-emp',
      type: 'Resume',
      effectiveDate: '2026-11-01',
    });
    expect(resumed.accountReenabled).toBe(true);
    expect(userState.status).toBe('active');
    expect(userState.metadata.disabledAt).toBeUndefined();
    expect(userState.metadata.disabledReason).toBeUndefined();
    expect(userState.metadata.disabledBy).toBeUndefined();
    expect(userState.metadata.resumedAt).toBeTruthy();
  });

  it('AX2-14: stockMovements capacity cap blocks positive producers at MAX_STOCK_MOVEMENTS while allowing corrective release', () => {
    const state = createMistState(baseCtx(), 'empty');
    state.orders.push({
      id: 'ord-cap',
      code: 'SO-CAP',
      customerId: 'c-1',
      ownerId: 'u-owner',
      type: 'garment',
      currency: 'USD',
      status: 'active',
    } as any);
    state.orderLines.push({
      id: 'ol-1',
      orderId: 'ord-cap',
      style: 'ST-1',
      name: 'Fabric Roll',
      qty: 100,
      unit: '米',
      price: '10',
    } as any);
    state.fulfillment.stock.push({
      id: 'stk-cap',
      code: 'STK-1',
      orderId: 'ord-cap',
      lineId: 'ol-1',
      name: 'Fabric Roll',
      unit: '米',
      quantity: 100,
      available: 100,
      onHand: 100,
      locked: 0,
      location: 'A1',
      reservations: [{ id: 'res-cap', orderId: 'ord-cap', lineId: 'ol-1', quantity: 50, issued: 0, at: NOW, actor: 'Owner' }],
    } as any);
    state.fulfillment.stockMovements = new Array(MAX_STOCK_MOVEMENTS).fill({ id: 'm' }) as any;

    // Shared capacity helper enforces multi-entry budget cleanly
    expect(() => assertStockMovementCapacity(state, 1)).toThrow(/库存流水数量已达上限/);
    state.fulfillment.stockMovements = new Array(MAX_STOCK_MOVEMENTS - 1).fill({ id: 'm' }) as any;
    expect(() => assertStockMovementCapacity(state, 2)).toThrow(/库存流水数量已达上限/);

    // Positive stock movement producer (fulfillment.stock.reserve) is blocked at MAX_STOCK_MOVEMENTS
    state.fulfillment.stockMovements = new Array(MAX_STOCK_MOVEMENTS).fill({ id: 'm' }) as any;
    expect(() =>
      applyStockOperation(
        state,
        {
          type: 'fulfillment.stock.reserve',
          payload: { stockId: 'stk-cap', orderId: 'ord-cap', lineId: 'ol-1', quantity: 10, purpose: '备料' },
        },
        baseCtx(),
      ),
    ).toThrow(/库存流水数量已达上限/);

    // Corrective release remains unblocked at MAX_STOCK_MOVEMENTS
    expect(() =>
      applyStockOperation(
        state,
        {
          type: 'fulfillment.stock.release',
          payload: { stockId: 'stk-cap', reservationId: 'res-cap', reason: 'cleanup' },
        },
        baseCtx(),
      ),
    ).not.toThrow();
    expect(state.fulfillment.stockMovements.length).toBe(MAX_STOCK_MOVEMENTS + 1);
  });
});
