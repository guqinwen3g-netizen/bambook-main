import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyMarketCommand } from '../shared/mistMarket';
import { applyOpeningCommand } from '../shared/mistOpeningBalance';
import { mistImportEach } from '../shared/mistImport';
import { MistCommandError } from '../shared/mistWorkspacePure';
import { materialReadKeys } from '../shared/mistGarmentMaterials';
import { trimTaskReadKeys } from '../shared/mistGarmentTrimTasks';
import { projectState } from './access';
import { restrictedSensitiveFiles } from './filePrivacy';
import { erpReadKeys, shipmentReadKeys, qcReportReadKeys } from './repository';
import { runMistAssistant } from './assistant';
import { buildDailyBriefFacts, computeDailyBriefScopeHash } from './dailyBrief';
import { createRelationServiceV2 } from '../relations/relationServiceV2';
import { createRelation, updateRelation } from '../relations/relationMutationService';
import { createDataDictionaryService } from '../dictionaries/dataDictionaryService';
import { createSequenceService } from '../sequence/sequenceService';
import { createTeamShareService } from '../teams/teamShareService';
import { createApprovalCreateService } from '../approvals/approvalCreateService';
import { createMoqResolutionService } from '../moq/moqResolutionService';
import { buildActualMoqLines } from '../moq/moqApprovalBasis';
import { evaluateOrderConfirmGates } from '../orders/orderLifecycleService';

const NOW = '2026-10-20T09:00:00.000Z';
function makeCtx(actorId = 'u-owner', actorName = 'Owner'): MistContext {
  let seq = 1;
  return {
    id: (prefix = 'id') => `${prefix}-bq2-${seq++}`,
    now: NOW,
    actorId,
    actorName,
    members: [
      { id: 'u-owner', name: 'Owner', groups: ['fabric', 'garment'] },
      { id: 'u-sales', name: 'Sales', groups: ['garment'] },
    ],
  };
}
const emptyFactory = () => createMistState(makeCtx(), 'empty');

describe('Wave BQ2: Claim/Rebate/Warehouse/FilePrivacy supplier isolation, Relation credit atomicity, ReadKeys guards, Assistant/DailyBrief supplier redaction, Import atomicity, DataDictionary, Sequence, Audit FK gate & MOQ soft-delete guards', () => {
  it('BQ2-01 [P0]: projectState redacts supplier identity across claims.coordination, claimGoods, claim events/notifications/tasks when lacking suppliers:read', () => {
    const state = createMistState(makeCtx(), 'seed');
    const supName = 'Secret Knitting Factory Ltd';
    state.market.suppliers.push({
      id: 'sup-clm-1', code: 'SUP-CLM-1', name: supName, type: '成衣', country: 'CN', address: '绍兴柯桥路 88 号',
      capabilities: '针织', capacity: 5000, capacityUnit: '件/月', leadDays: 30, status: 'active', blockReason: '',
      contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW,
    } as any);
    const order = state.orders[0];
    state.platform!.claims = [{
      id: 'clm-1', code: 'CLM-001', orderId: order.id, invoiceId: state.invoices[0]?.id || '',
      state: 'Processing', problem: '缝线脱开', fileIds: [], dispositions: [], createdAt: NOW, updatedAt: NOW,
      coordination: {
        notices: [{ id: 'cn-1', at: NOW, by: 'QC', byId: 'u-owner', supplierId: 'sup-clm-1', supplierName: supName, factoryChannel: '电话', note: `已致电 ${supName} 厂长`, internalNote: `${supName} 待确认` }],
        verifications: [{ id: 'cv-1', at: NOW, by: 'QC', byId: 'u-owner', result: 'confirmed', scope: '50 件', affectedQuantity: 50, unit: '件', goodsLocation: 'factory', mitigation: '返修', factoryResponse: `${supName} 承认车缝漏检`, safety: false, fileIds: [] }],
        recoveries: [{ id: 'cr-1', supplierId: 'sup-clm-1', supplierName: supName, currency: 'CNY', requested: 3000, basis: `与 ${supName} 协议扣款`, state: 'Agreed', agreed: 3000, method: 'deduction', agreedNote: `${supName} 签字同意`, waiveReason: `${supName} 折抵`, createdAt: NOW, createdBy: 'Owner', createdById: 'u-owner', events: [{ at: NOW, by: 'Owner', action: '发起', note: `向 ${supName} 发起追偿` }] }],
      },
    } as any];
    state.platform!.claimGoods = [{
      id: 'cg-1', claimId: 'clm-1', dispositionId: 'd-1', returnReceiptId: 'rt-1',
      repairDispatches: [{
        id: 'rd-1', at: NOW, actorId: 'u-owner', actor: 'Owner', receivedEventId: 'rv-1', stockId: 'st-1', batchNumber: 'B1',
        originWarehouseId: 'wh-1', originWarehouseName: '总仓', originLocation: 'A1', quantity: 10, unit: '件',
        supplierId: 'sup-clm-1', supplierName: supName, warehouseId: 'wh-sup', warehouseName: `${supName} 托管仓`,
        address: `${supName} 厂区二楼`, location: 'R1', date: '2026-10-20', recipient: `${supName} 李主管`,
        reference: 'SF-123', basis: `退回 ${supName} 返修`, fileIds: [], movementId: 'mv-1',
      }],
      repairs: [{
        id: 'rp-1', at: NOW, actorId: 'u-owner', actor: 'Owner', receivedEventId: 'rv-1', stockId: 'st-1', batchNumber: 'B1',
        quantity: 10, unit: '件', domain: 'garment', warehouseId: 'wh-sup', place: `${supName} 车间`,
        supplierId: 'sup-clm-1', supplierName: supName, technician: `${supName} 王师傅`, completedAt: '2026-10-20',
        basis: `${supName} 完成返修`, fileIds: [],
      }],
    } as any];
    state.events.unshift({ id: 'ev-clm-1', entityType: 'claim', entityId: 'clm-1', at: NOW, actor: 'Owner', text: `通知工厂 ${supName} 配合核实`, fileIds: [] });
    state.notifications.unshift({ id: 'nt-clm-1', title: `客诉追偿 · ${supName}`, detail: `已向 ${supName} 发起追偿`, at: NOW, read: false, target: { view: 'claims', id: 'clm-1' } } as any);
    state.tasks.unshift({ id: 'tk-clm-1', title: `跟进 ${supName} 追偿落实`, due: '2026-10-25', done: false, kind: 'claim-recovery', target: { view: 'claims', id: 'clm-1' }, assigneeIds: ['u-sales'] } as any);

    const actor: TokenPayload = {
      userId: 'u-sales', displayName: 'Sales', roles: [], departmentIds: [],
      permissions: ['orders:read', 'aftersales:read', 'inventory:read'], // NO suppliers:read
    } as any;
    const projected = projectState(state, actor, emptyFactory, 'u-owner').state;
    const dump = JSON.stringify({
      claims: projected.platform?.claims,
      claimGoods: projected.platform?.claimGoods,
      events: projected.events.filter(e => e.id === 'ev-clm-1'),
      notifications: projected.notifications.filter(n => n.id === 'nt-clm-1'),
      tasks: projected.tasks.filter(t => t.id === 'tk-clm-1'),
    });
    expect(dump).not.toContain(supName);
    expect(dump).not.toContain('sup-clm-1');
    expect(projected.platform!.claims[0].coordination!.notices[0].supplierName).toBe('已隐藏');
    expect(projected.platform!.claims[0].coordination!.recoveries[0].supplierName).toBe('已隐藏');
    expect(projected.platform!.claimGoods[0].repairDispatches![0].supplierName).toBe('已隐藏');
    expect(projected.platform!.claimGoods[0].repairs![0].supplierName).toBe('已隐藏');
  });

  it('BQ2-02 [P0]: projectState & restrictedSensitiveFiles hide exportRebate line supplier, supplier warehouses, and unprivileged supplier file originals without suppliers:read', () => {
    const state = createMistState(makeCtx(), 'seed');
    const supName = 'Confidential Dyeing Works';
    state.market.suppliers.push({
      id: 'sup-rb-1', code: 'SUP-RB-1', name: supName, type: '印染', country: 'CN', address: '柯桥印染园',
      capabilities: '染色', capacity: 10000, capacityUnit: '米/月', leadDays: 15, status: 'active', blockReason: '',
      contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW,
    } as any);
    state.files.push(
      { id: 'f-po-orig', name: 'po.pdf', mimeType: 'application/pdf', size: 0, storageKey: 'w/f-po-orig', createdAt: NOW } as any,
      { id: 'f-bill-orig', name: 'bill.pdf', mimeType: 'application/pdf', size: 0, storageKey: 'w/f-bill-orig', createdAt: NOW } as any,
    );
    state.fulfillment.warehouses = [
      { id: 'wh-co', code: 'WH-01', name: '公司主仓', address: '上海松江', active: true, custodian: 'company', createdAt: NOW, updatedAt: NOW },
      { id: 'wh-sup', code: 'WH-02', name: `${supName} 代管仓`, address: `${supName} 二号库`, active: true, custodian: 'supplier', supplierId: 'sup-rb-1', createdAt: NOW, updatedAt: NOW },
    ];
    state.exportRebate = {
      rates: [],
      claims: [{
        id: 'rb-1', code: 'RB-2026-01', customsId: 'cd-1', customsCode: 'CD-1', declarationNo: 'DEC-1',
        shipmentId: 'sh-1', shipmentCode: 'SH-1', orderIds: [state.orders[0].id], hsCode: '6203', exportDate: '2026-10-15',
        rateId: 'rt-1', rate: '0.13', taxable: 100000, expected: 13000, filedAt: '2026-10-18', batchRef: 'B1',
        fileIds: [], note: '', state: 'filed', receipts: [], createdAt: NOW, actor: 'Fin',
        lines: [{ billId: 'b-1', billCode: 'AP-1', invoiceNo: 'INV-1', supplier: supName, invoiceDate: '2026-10-10', taxable: 100000, rebate: 13000 }],
      }],
    };
    state.fulfillment.purchases = [{
      id: 'po-rb-1', code: 'CG-RB-1', orderId: state.orders[0].id, lineId: state.orderLines[0].id,
      kind: 'material', domain: 'fabric', supplierId: 'sup-rb-1', supplier: supName, description: '染色布',
      quantity: 500, unit: '米', price: 20, currency: 'CNY', due: '2026-10-30', terms: '月结', destination: '主仓',
      note: '', fileIds: ['f-po-orig'], state: 'approved', requesterId: 'u-owner', createdBy: 'Owner', createdAt: NOW,
      reviewerIds: [], configVersions: {}, received: 0,
    } as any];
    state.payables!.bills = [{
      id: 'b-1', code: 'AP-1', supplierId: 'sup-rb-1', supplier: supName, invoiceType: 'commercial',
      invoiceNo: 'INV-1', invoiceDate: '2026-10-10', currency: 'CNY', amount: 10000, taxAmount: 0, taxRate: '',
      lines: [], terms: [], due: '2026-11-10', dueBasis: '月结', fileIds: ['f-bill-orig'], note: '', state: 'open',
      registeredAt: NOW, registeredBy: 'Fin',
    }];

    const actor: TokenPayload = {
      userId: 'u-sales', displayName: 'Sales', roles: [], departmentIds: [],
      permissions: ['tax:read', 'sensitive:tax_base', 'inventory:read', 'procurement:read'], // NO suppliers:read, NO procurement:write, NO vouchers:read
    } as any;
    const projected = projectState(state, actor, emptyFactory, 'u-owner').state;
    expect(projected.exportRebate!.claims[0].lines[0].supplier).toBe('已隐藏');
    const supWh = projected.fulfillment.warehouses!.find(w => w.id === 'wh-sup')!;
    expect(supWh.supplierId).toBe('');
    expect(supWh.name).not.toContain(supName);
    expect(supWh.address).not.toContain(supName);
    expect(projected.fulfillment.purchases[0].fileIds).toEqual([]);
    const denied = restrictedSensitiveFiles(state, actor, 'u-owner');
    expect(denied.has('f-po-orig')).toBe(true);

    const unprivPayablesActor: TokenPayload = {
      userId: 'u-sales', displayName: 'Sales', roles: [], departmentIds: [],
      permissions: ['invoices:read', 'procurement:read'], // NO sensitive:tax_base, NO vouchers:read, NO procurement:write, NO invoices:reconcile
    } as any;
    expect(restrictedSensitiveFiles(state, unprivPayablesActor, 'u-owner').has('f-bill-orig')).toBe(true);
    const agentPayablesActor: TokenPayload = {
      userId: 'u-agent', displayName: 'Agent', actorKind: 'agent', roles: [], departmentIds: [],
      permissions: ['invoices:read', 'vouchers:read', 'suppliers:read'],
    } as any;
    const agentProjected = projectState(state, agentPayablesActor, emptyFactory, 'u-owner').state;
    expect(agentProjected.payables!.bills[0].fileIds).toEqual([]);
    expect(restrictedSensitiveFiles(state, agentPayablesActor, 'u-owner').has('f-bill-orig')).toBe(true);
  });

  it('BQ2-03 [P0]: RelationServiceV2 blocks creditLimit changes when Frozen/Revoked without split-brain update, and RelationMutationService guards NaN/0 creditLimit and duplicate create overwrite', async () => {
    const relationUpdate = vi.fn();
    const mockPrisma: any = {
      relation: {
        findFirst: vi.fn(async () => ({ id: 'REL-1', name: 'Buyer A', ownerId: 'u-1', creditLimit: 50000, sensitivity: 'normal', deletedAt: null })),
        update: relationUpdate,
      },
      creditLimit: {
        findFirst: vi.fn(async () => ({ id: 'CL-FROZEN', status: 'Frozen' })),
      },
      userAccount: {
        findUnique: vi.fn(async () => ({
          id: 'u-1',
          status: 'active',
          deletedAt: null,
          primaryDeptId: null,
          roles: [{ departmentId: null, role: { id: 'role-super-admin', permissions: [] } }],
        })),
        findMany: vi.fn(async () => [{ id: 'u-1' }]),
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      companyMember: { findFirst: vi.fn(async () => null) },
      department: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
      dataDictionaryItem: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
      $transaction: vi.fn(async (fn: any) => fn(mockPrisma)),
    };
    const svc = createRelationServiceV2(mockPrisma);
    const adminActor: TokenPayload = { userId: 'u-1', roles: ['super_admin'], permissions: ['*'], departmentIds: [] } as any;

    // Both zeroing (0) and raising (100000) a Frozen customer's creditLimit MUST reject with CREDIT_FROZEN_OR_REVOKED before touching relation.update
    const resZero = await svc.updateRelation(adminActor, 'REL-1', { creditLimit: 0 });
    expect(resZero.ok).toBe(false);
    expect(resZero.error?.code).toBe('CREDIT_FROZEN_OR_REVOKED');
    expect(relationUpdate).not.toHaveBeenCalled();

    const resRaise = await svc.updateRelation(adminActor, 'REL-1', { creditLimit: 100000 });
    expect(resRaise.ok).toBe(false);
    expect(resRaise.error?.code).toBe('CREDIT_FROZEN_OR_REVOKED');
    expect(relationUpdate).not.toHaveBeenCalled();

    // relationMutationService: NaN creditLimit -> VALIDATION_FAILED; duplicate create -> CONFLICT (no silent overwrite); unexpected DB error -> sanitized message
    const mutTx: any = {
      relation: {
        findUnique: vi.fn(async ({ where }: any) => (where.id === 'REL-DUP' ? { id: 'REL-DUP', deletedAt: null } : null)),
        create: vi.fn(async () => { throw new Error('RAW_PG_SECRET_CONNECTION_STRING_LEAK'); }),
        update: vi.fn(),
      },
      entityLink: { updateMany: vi.fn(), upsert: vi.fn() },
      auditLog: { create: vi.fn() },
    };
    const mutPrisma: any = { $transaction: (fn: any) => fn(mutTx) };

    const nanRes = await createRelation({ prisma: mutPrisma, input: { id: 'REL-NAN', name: 'Bad', category: 'Customer', creditLimit: 'not-a-number' } });
    expect(nanRes).toEqual({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'creditLimit must be a non-negative finite number' } });

    const negUpd = await updateRelation({ prisma: mutPrisma, relationId: 'REL-DUP', input: { creditLimit: -5 } });
    expect(negUpd).toEqual({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'creditLimit must be a non-negative finite number' } });

    const dupRes = await createRelation({ prisma: mutPrisma, input: { id: 'REL-DUP', name: 'Overwrite Attempt', category: 'Customer' } });
    expect(dupRes).toEqual({ ok: false, error: { code: 'CONFLICT', message: 'relation already exists' } });

    const dbErrRes = await createRelation({ prisma: mutPrisma, input: { id: 'REL-NEW', name: 'Valid', category: 'Customer', creditLimit: 0 } });
    expect(dbErrRes.ok).toBe(false);
    expect(dbErrRes.error?.code).toBe('CREATE_FAILED');
    expect(dbErrRes.error?.message).not.toContain('RAW_PG_SECRET');
  });

  it('BQ2-04 [P1]: materialReadKeys, trimTaskReadKeys, shipmentReadKeys, qcReportReadKeys survive malformed payloads and erpReadKeys covers 7 missing commands', () => {
    const state = createMistState(makeCtx(), 'seed');
    for (const badPayload of [null, undefined, 'str', 123, []]) {
      expect(() => materialReadKeys(state, { type: 'development.material.add', payload: badPayload })).not.toThrow();
      expect(() => trimTaskReadKeys(state, { type: 'development.trimTask.save', payload: badPayload })).not.toThrow();
      expect(() => shipmentReadKeys(state, { type: 'fulfillment.shipments.sourceTerms', payload: badPayload } as any)).not.toThrow();
      expect(() => shipmentReadKeys(state, { type: 'fulfillment.procurement.sendWarehouse', payload: badPayload } as any)).not.toThrow();
      expect(() => qcReportReadKeys(state, { type: 'fulfillment.qc.report', payload: badPayload } as any)).not.toThrow();
      expect(() => erpReadKeys(state, { type: 'order.files.add', payload: badPayload } as any)).not.toThrow();
    }
    expect(erpReadKeys(state, { type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'wh-1', supplierId: 'sup-1' } } as any))
      .toContainEqual(['k:market', 'k:suppliers', 'i:sup-1']);
    expect(erpReadKeys(state, { type: 'market.lookbook.document', payload: { id: 'lb-1' } } as any))
      .toContainEqual(['k:market', 'k:lookbooks', 'i:lb-1']);
    expect(erpReadKeys(state, { type: 'market.quotation.feedback.add', payload: { quotationId: 'qt-1' } } as any))
      .toContainEqual(['k:market', 'k:quotations', 'i:qt-1']);
    expect(erpReadKeys(state, { type: 'market.season.void', payload: { id: 'sea-1' } } as any))
      .toContainEqual(['k:market', 'k:seasons', 'i:sea-1']);
    expect(erpReadKeys(state, { type: 'order.files.add', payload: { orderId: 'ord-1', fileIds: ['f-1'] } } as any))
      .toEqual([['k:orders', 'i:ord-1'], ['k:files', 'i:f-1']]);
    expect(erpReadKeys(state, { type: 'platform.claim.attachFiles', payload: { id: 'clm-1', fileIds: ['f-2'] } } as any))
      .toEqual([['k:platform', 'k:claims', 'i:clm-1'], ['k:files', 'i:f-2']]);
    expect(erpReadKeys(state, { type: 'market.supplier.certificate.save', payload: { supplierId: 'sup-1', input: { fileIds: ['f-3'] } } } as any))
      .toContainEqual(['k:market', 'k:suppliers', 'i:sup-1']);
  });

  it('BQ2-05 [P1]: assistant & dailyBrief redact supplier/factory names without suppliers:read and computeDailyBriefScopeHash separates human vs agent actorKind', async () => {
    const state = createMistState(makeCtx(), 'seed');
    const secretFactory = 'Hidden Garment Mill Co';
    state.fulfillment.purchases = [{
      id: 'po-a1', code: 'CG-A1', orderId: state.orders[0].id, lineId: state.orderLines[0].id,
      kind: 'processing', domain: 'garment', supplierId: 'sup-h1', supplier: secretFactory,
      description: '成衣加工', quantity: 200, unit: '件', price: 0, priceMasked: true, currency: 'CNY',
      due: '2026-10-10', terms: '', destination: '主仓', note: '', fileIds: [], state: 'pending',
      requesterId: 'u-owner', createdBy: 'Owner', createdAt: NOW, reviewerIds: [], configVersions: {}, received: 0,
    } as any];
    state.productions = [{
      id: 'prd-a1', code: 'PRD-A1', orderId: state.orders[0].id, order: state.orders[0].code,
      lineId: state.orderLines[0].id, name: '羊毛外套', factory: secretFactory, qty: '200 件',
      due: '2026-10-01', pct: 40, col: 'sewing',
    } as any];
    state.fulfillment.qcTasks = [{
      id: 'qct-a1', code: 'QC-A1', kind: 'inline', domain: 'garment', factory: secretFactory,
      location: '车间', due: '2026-10-18', assignee: 'QC', state: 'pending',
      source: { kind: 'orderLine', orderId: state.orders[0].id, lineId: state.orderLines[0].id }, reportIds: [], dispositions: [],
    } as any];

    const noSupActor: TokenPayload = {
      userId: 'u-qc', displayName: 'QC', roles: [], departmentIds: [], authorizationLoaded: true,
      permissions: ['ai:chat', 'orders:read', 'procurement:read', 'production:read', 'qc:read', 'invoices:read', 'vouchers:read'],
    } as any;

    // 1) DailyBrief facts omit secretFactory and scopeHash differentiates human vs agent
    const briefFacts = buildDailyBriefFacts({ id: 'ws-a1', ownerId: 'u-qc', name: 'Demo', revision: 1, state } as any, noSupActor, '2026-10-20', 'zh-CN');
    expect(JSON.stringify(briefFacts)).not.toContain(secretFactory);
    const humanHash = computeDailyBriefScopeHash(noSupActor, 'zh-CN');
    const agentHash = computeDailyBriefScopeHash({ ...noSupActor, actorKind: 'agent' } as any, 'zh-CN');
    expect(humanHash).not.toBe(agentHash);

    // 2) Assistant LLM prompt facts redact supplier/factory to '已隐藏' and block supplier-name matchKeys probe
    let capturedFactsMsg = '';
    await runMistAssistant({
      actor: noSupActor,
      workspace: { id: 'ws-a1', ownerId: 'u-qc', name: 'Demo', revision: 1, state } as any,
      body: { message: '查询 CG-A1 PRD-A1 QC-A1 的进度', sourceIds: ['purchases:po-a1', 'productions:prd-a1', 'qcTasks:qct-a1'] },
    }, {
      providers: () => [{ id: 'primary', baseUrl: 'https://model.invalid/v1', apiKey: 'server-only-test-secret', model: 'test-model' }],
      complete: async (req) => {
        capturedFactsMsg = req.messages[0]?.content || '';
        return '已核对采购、生产与质检记录。';
      },
    });
    expect(capturedFactsMsg).toContain('CG-A1');
    expect(capturedFactsMsg).toContain('"supplier":"已隐藏"');
    expect(capturedFactsMsg).toContain('"factory":"已隐藏"');
    expect(capturedFactsMsg).not.toContain(secretFactory);

    // 3) Probing by secretFactory name with empty sourceIds cannot distinguish CG-A1 from sibling CG-B2 when lacking suppliers:read
    state.fulfillment.purchases.push({
      id: 'po-b2', code: 'CG-B2', orderId: state.orders[1].id, lineId: state.orderLines[1].id,
      kind: 'processing', domain: 'garment', supplierId: 'sup-h2', supplier: 'Unrelated Alpha Sewing Co',
      description: '成衣加工', quantity: 100, unit: '件', price: 0, priceMasked: true, currency: 'CNY',
      due: '2026-10-12', terms: '', destination: '主仓', note: '', fileIds: [], state: 'pending',
      requesterId: 'u-owner', createdBy: 'Owner', createdAt: NOW, reviewerIds: [], configVersions: {}, received: 0,
    } as any);
    let probeFactsMsg = '';
    await runMistAssistant({
      actor: noSupActor,
      workspace: { id: 'ws-a1', ownerId: 'u-qc', name: 'Demo', revision: 1, state } as any,
      body: { message: `核对 ${secretFactory} 对应的单据编号`, sourceIds: [] },
    }, {
      providers: () => [{ id: 'primary', baseUrl: 'https://model.invalid/v1', apiKey: 'server-only-test-secret', model: 'test-model' }],
      complete: async (req) => {
        probeFactsMsg = req.messages[0]?.content || '';
        return '未查到相关记录。';
      },
    });
    expect(probeFactsMsg).not.toContain(secretFactory);
    expect(probeFactsMsg).not.toContain('CG-A1');
    expect(probeFactsMsg).not.toContain('PRD-A1');
    expect(probeFactsMsg).not.toContain('QC-A1');
  });

  it('BQ2-06 [P1]: mistImportEach rethrows FORBIDDEN/LIMIT_EXCEEDED and market.import / applyOpeningCommand roll back partial rows on row-2 failure', () => {
    // 1) FORBIDDEN is rethrown immediately, not wrapped as 422 VALIDATION
    expect(() =>
      mistImportEach('product', [{ sku: 'P1', name: '布', category: '面料', unit: '米' }], () => {
        throw new MistCommandError('FORBIDDEN', '导入关联供应商需要供应商查看权限', 403);
      }, msg => { throw new MistCommandError('VALIDATION', msg); }),
    ).toThrowError(expect.objectContaining({ code: 'FORBIDDEN', status: 403 }));

    // 2) market.import row-2 failure leaves zero partial customers/relations/events
    const sMarket = createMistState(makeCtx(), 'empty');
    const prevCustCount = sMarket.customers.length;
    const prevRelCount = sMarket.market.relations.length;
    const prevEventCount = sMarket.events.length;
    expect(() =>
      applyMarketCommand(sMarket, {
        type: 'market.import',
        payload: {
          kind: 'customer',
          rows: [
            { name: 'Valid Row 1 Buyer', currency: 'USD' },
            { name: 'Bad Row 2 Buyer', currency: 'INVALID_CCY' },
          ],
        },
      }, makeCtx()),
    ).toThrow();
    expect(sMarket.customers.length).toBe(prevCustCount);
    expect(sMarket.market.relations.length).toBe(prevRelCount);
    expect(sMarket.events.length).toBe(prevEventCount);

    // 3) opening.receivable.import row-2 failure leaves zero partial invoices/events
    const sOpen = createMistState(makeCtx(), 'seed');
    const custCode = sOpen.customers[0].code;
    const prevInvCount = sOpen.invoices.length;
    const prevOpenEvents = sOpen.events.length;
    expect(() =>
      applyOpeningCommand(sOpen, {
        type: 'opening.receivable.import',
        payload: {
          rows: [
            { customer: custCode, reference: 'OPEN-OK-1', issuedAt: '2026-09-01', due: '2026-10-01', currency: 'USD', amount: '1000' },
            { customer: custCode, reference: 'OPEN-BAD-2', issuedAt: '2026-10-15', due: '2026-09-01', currency: 'USD', amount: '500' },
          ],
        },
      }, makeCtx()),
    ).toThrow();
    expect(sOpen.invoices.length).toBe(prevInvCount);
    expect(sOpen.events.length).toBe(prevOpenEvents);
  });

  it('BQ2-07 [P1]: dataDictionaryService normalizes malformed entry fields, reuses legacy row id on upsert, invalidates tenant fallback caches, and filters enabledOnly in listDictionaries', async () => {
    const store = new Map<string, any>();
    const legacyRow = {
      id: 'LEGACY_DICT_CURRENCY',
      code: 'currency',
      name: '币种',
      category: 'finance',
      scope: 'global',
      isSystem: false,
      version: 1,
      entries: [
        { key: 'USD', label: '美元', order: 'not-a-number', disabled: 0, extraTag: 'ok' },
        { key: 'EUR', label: '欧元', order: 2, disabled: true },
      ],
      updatedAt: BigInt(1),
    };
    store.set(legacyRow.id, legacyRow);
    const db: any = {
      dataDictionary: {
        findUnique: vi.fn(async ({ where }: any) => {
          if (where.id) return store.get(where.id) ?? null;
          if (where.code) return [...store.values()].find(r => r.code === where.code && r.scope === 'global') ?? null;
          return null;
        }),
        findFirst: vi.fn(async ({ where }: any) => [...store.values()].find(r => r.code === where.code && r.scope === where.scope) ?? null),
        findMany: vi.fn(async ({ where }: any) => [...store.values()].filter(r => (!where?.code || r.code === where.code) && (!where?.scope || r.scope === where.scope))),
        upsert: vi.fn(async ({ where, create, update }: any) => {
          const cur = store.get(where.id);
          const next = cur ? { ...cur, ...update } : create;
          store.set(where.id, next);
          return next;
        }),
      },
    };
    const svc = createDataDictionaryService(db);

    // 1) Tenant fallback caches under currency::co-1; toEntries normalizes order:'not-a-number' -> 0 and disabled:0 -> false
    const tenantEntriesBefore = await svc.getEntries('currency', { scope: 'co-1', enabledOnly: false });
    expect(tenantEntriesBefore[0]).toMatchObject({ key: 'USD', order: 0, disabled: false, extraTag: 'ok' });

    // 2) listDictionaries({ enabledOnly: true }) filters out disabled EUR
    const listedEnabled = await svc.listDictionaries({ enabledOnly: true });
    expect(listedEnabled[0].entries.map(e => e.key)).toEqual(['USD']);

    // 3) Upserting global 'currency' reuses LEGACY_DICT_CURRENCY (no duplicate row) and invalidates currency::co-1 cache!
    await svc.upsert({
      code: 'currency',
      name: '币种',
      category: 'finance',
      scope: 'global',
      entries: [{ key: 'USD', label: '美元（更新）', order: 1 }],
    });
    expect(store.size).toBe(1);
    expect(store.has('LEGACY_DICT_CURRENCY')).toBe(true);
    const tenantEntriesAfter = await svc.getEntries('currency', { scope: 'co-1' });
    expect(tenantEntriesAfter[0].label).toBe('美元（更新）');
  });

  it('BQ2-08 [P1]: sequenceService honors overrideStartSeq on first allocation & peekNextNumber, trims and keys markVoided by seqType_number, and rejects invalid dates in listVoided', async () => {
    let regRow: any = null;
    const voidedMap = new Map<string, any>();
    const db: any = {
      sequenceRegister: {
        upsert: vi.fn(async ({ create }: any) => {
          if (!regRow) regRow = { ...create };
          return regRow;
        }),
        update: vi.fn(async ({ data }: any) => {
          regRow.currentSeq += data.currentSeq.increment;
          return regRow;
        }),
        findUnique: vi.fn(async () => regRow),
      },
      voidedNumber: {
        upsert: vi.fn(async ({ where, create, update }: any) => {
          const k = `${where.seqType_number.seqType}:${where.seqType_number.number}`;
          const cur = voidedMap.get(k);
          const next = cur ? { ...cur, ...update } : create;
          voidedMap.set(k, next);
          return next;
        }),
        findUnique: vi.fn(async ({ where }: any) => voidedMap.get(`${where.seqType_number.seqType}:${where.seqType_number.number}`) ?? null),
        findMany: vi.fn(async () => []),
        count: vi.fn(async () => 0),
      },
    };
    const svc = createSequenceService({} as any);

    // 1) overrideStartSeq: 100 allocates CUS-00100 on first nextNumber
    const first = await svc.nextNumber(db, 'customer', { overrideStartSeq: 100 });
    expect(first).toBe('CUS-00100');

    // 2) peekNextNumber respects startSeq > currentSeq
    regRow = { currentSeq: 0, startSeq: 50, prefix: 'SUP', padding: 5, formatTemplate: '{prefix}-{seq:05}' };
    const peeked = await svc.peekNextNumber(db, 'supplier');
    expect(peeked).toBe('SUP-00050');

    // 3) markVoided trims whitespace and keys by seqType_number
    const voided = await svc.markVoided(db, { seqType: 'order', number: '  SO-202610-008  ', reason: '作废测试' });
    expect(voided.number).toBe('SO-202610-008');
    expect(await svc.isVoided(db, 'order', 'SO-202610-008')).toBe(true);

    // 4) listVoided rejects malformed dates instead of passing Invalid Date to Prisma
    await expect(svc.listVoided(db, { fromDate: 'not-a-date' })).rejects.toThrow(/无效的日期格式/);
  });

  it('BQ2-09 [P1]: teamShareService & approvalCreateService downgrade missing UserAccount actorIds to system via resolveAuditActorId while preserving rawActorId in detail', async () => {
    const createdAudits: any[] = [];
    const teamPrisma: any = {
      userAccount: { count: vi.fn(async () => 0) }, // deleted/missing user in UserAccount
      userRole: { findMany: vi.fn(async () => [{ role: { code: 'super_admin' } }]) },
      team: {
        findUnique: vi.fn(async () => ({ id: 'tm-1', deletedAt: null, updatedAt: new Date(), department: { companyId: 'co-1' } })),
        findFirst: vi.fn(async () => ({ id: 'tm-1', deletedAt: null, updatedAt: new Date(), department: { companyId: 'co-1' } })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      teamDataGrant: { updateMany: vi.fn(async () => ({ count: 2 })) },
      auditLog: { create: vi.fn(async ({ data }: any) => { createdAudits.push(data); return data; }) },
      $transaction: async (fn: any) => fn(teamPrisma),
    };
    const teamSvc = createTeamShareService(teamPrisma);
    const ghostAdmin: TokenPayload = { userId: 'ghost-deleted-admin', roles: ['super_admin'], permissions: ['*'], departmentIds: [], companyId: 'co-1' } as any;
    const disRes = await teamSvc.dissolveTeam(ghostAdmin, 'tm-1');
    expect(disRes.ok).toBe(true);
    expect(createdAudits[0].actorId).toBe('system');
    expect(createdAudits[0].detail).toMatchObject({
      operatorId: 'ghost-deleted-admin',
      rawActorId: 'ghost-deleted-admin',
      unknownActorClaim: 'ghost-deleted-admin',
    });

    // approvalCreateService writeIgnoredReviewerAudit also downgrades missing requesterId to 'system'
    const appAudits: any[] = [];
    const appPrisma: any = {
      userAccount: { count: vi.fn(async () => 0) },
      approvalRequest: {
        findMany: vi.fn(async () => []),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: any) => data),
      },
      auditLog: { create: vi.fn(async ({ data }: any) => { appAudits.push(data); return data; }) },
    };
    const appSvc = createApprovalCreateService({
      prisma: appPrisma,
      routingService: {
        resolveReviewerByDepartment: vi.fn(async () => ({ reviewerId: 'u-boss', route: 'department_manager', departmentSnapshotId: 'dept-1' })),
        resolveClaimLeader: vi.fn(),
      } as any,
    });
    await appSvc.createBusinessApproval({
      requesterId: 'ghost-requester',
      actionType: 'order:moq-exemption',
      targetType: 'Order',
      targetId: 'ord-1',
      payload: { reason: 'test' },
      clientSuppliedReviewerId: 'spoofed-reviewer',
    });
    expect(appAudits[0].actorId).toBe('system');
    expect(appAudits[0].detail).toMatchObject({
      suppliedReviewerId: 'spoofed-reviewer',
      rawActorId: 'ghost-requester',
      unknownActorClaim: 'ghost-requester',
    });
  });

  it('BQ2-10 [P2]: MOQ resolution & buildActualMoqLines ignore soft-deleted profiles/assets/relations and checkOrderConfirmGates succeeds on compliant orders when actor user row is missing', async () => {
    const moqPrisma: any = {
      moqThresholdConfig: { findFirst: vi.fn(async () => null) },
      garmentProfile: {
        findFirst: vi.fn(async ({ where }: any) => {
          expect(where).toMatchObject({ deletedAt: null, productAsset: { deletedAt: null } });
          return null;
        }),
      },
      relation: {
        findFirst: vi.fn(async ({ where }: any) => {
          expect(where).toMatchObject({ id: 'rel-soft-del', deletedAt: null });
          return null; // soft-deleted relation filtered out!
        }),
      },
      customerTier: { findFirst: vi.fn(async () => null) },
      productAsset: {
        findFirst: vi.fn(async ({ where }: any) => {
          expect(where).toMatchObject({ id: 'asset-soft-del', deletedAt: null });
          return null;
        }),
        findMany: vi.fn(async () => []),
      },
    };
    const configSvc = {
      buildSnapshot: vi.fn(async () => ({
        fabricDefaultMoq: 500,
        garmentDefaultMoq: 300,
        capsuleMoq: 50,
        snapshotAt: NOW,
        configId: null,
        source: 'fallback_constant' as const,
      })),
    } as any;
    const resSvc = createMoqResolutionService({ prisma: moqPrisma, configService: configSvc });
    const resolved = await resSvc.resolveEffectiveMoq({
      businessLine: 'garment',
      productAssetId: 'asset-soft-del',
      customerRelationId: 'rel-soft-del',
    });
    expect(resolved.source).toBe('fallback_constant');
    expect(resolved.effectiveMoq).toBe(300);

    const actualLines = await buildActualMoqLines(moqPrisma, [{
      quantity: 400,
      unit: 'PCS',
      confirmedSourceType: 'Asset',
      confirmedSourceId: 'asset-soft-del',
    }], 'garment');
    expect(actualLines[0].productAssetId).toBeNull();

    // evaluateOrderConfirmGates with missing userAccount row (loadUserWithRoles -> null) still passes compliant 400 PCS >= 300 PCS without crashing!
    const gatePrisma: any = {
      ...moqPrisma,
      fabricProfile: { findFirst: vi.fn(async () => null) },
      order: {
        findUnique: vi.fn(async () => ({
          id: 'ord-compliant',
          status: 'Pending',
          type: 'garment',
          businessLine: 'garment',
          paymentInstrument: 'TT',
          customerRelationId: null,
          capsuleExemption: false,
          moqSnapshot: null,
          deletedAt: null,
        })),
        findFirst: vi.fn(async () => ({
          id: 'ord-compliant',
          status: 'Pending',
          type: 'garment',
          businessLine: 'garment',
          paymentInstrument: 'TT',
          customerRelationId: null,
          capsuleExemption: false,
          moqSnapshot: null,
          deletedAt: null,
        })),
      },
      orderLine: {
        findMany: vi.fn(async () => [{ id: 'ol-1', lineNumber: 1, quantity: 400, unit: 'PCS' }]),
      },
      userAccount: { findUnique: vi.fn(async () => null), findFirst: vi.fn(async () => null) },
      $transaction: vi.fn(),
    };
    const gateRes = await evaluateOrderConfirmGates({
      prisma: gatePrisma,
      orderId: 'ord-compliant',
      actorId: 'api-automation',
      operator: 'api-automation',
      autoCreateApprovals: false,
      companyId: 'co-1',
    });
    expect(gateRes.allowed).toBe(true);
  });

  it('BQ2-11 [P0]: Red-Team catches — QC with suppliers:read stripped of PO/fabric/chargeback files, stock/claimGoods.events/inventory-tasks redacted without suppliers:read, USD credit currency & Frozen mutation guard, sequence startSeq=50 catch-up, and dictionary cross-scope conflict', async () => {
    const state = createMistState(makeCtx(), 'seed');
    const supName = 'Shadow Finishing Plant';
    const supWhName = `${supName} 托管二仓`;
    state.market.suppliers.push({
      id: 'sup-rt', code: 'SUP-RT', name: supName, type: '染整', country: 'CN', address: '柯桥',
      capabilities: '整理', capacity: 8000, capacityUnit: '米/月', leadDays: 12, status: 'active', blockReason: '',
      contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW,
    } as any);
    state.fulfillment.warehouses = [
      { id: 'wh-rt', code: 'WH-RT', name: supWhName, address: '柯桥', active: true, custodian: 'supplier', supplierId: 'sup-rt', createdAt: NOW, updatedAt: NOW },
    ];
    state.fulfillment.purchases = [{
      id: 'po-rt', code: 'CG-RT', orderId: state.orders[0].id, lineId: state.orderLines[0].id,
      kind: 'material', domain: 'fabric', supplierId: 'sup-rt', supplier: supName, description: '染色',
      quantity: 100, unit: '米', price: 18, currency: 'CNY', due: '2026-10-30', terms: '', destination: '主仓',
      note: '', fileIds: ['f-po-rt'], state: 'approved', requesterId: 'u-owner', createdBy: 'Owner', createdAt: NOW,
      reviewerIds: [], configVersions: {}, received: 0,
      documents: [{ id: 'doc-rt', version: 1, fileId: 'f-po-doc', createdAt: NOW, createdBy: 'Owner', snapshot: { contract: { fileIds: ['f-po-snap'] } } }],
    } as any];
    state.fabrics = [{ id: 'fab-rt', code: 'FAB-RT', name: '精纺呢', supplier: supName, fileIds: ['f-fab-rt'] } as any];
    state.fulfillment.qcTasks = [{
      id: 'qct-rt', code: 'QC-RT', kind: 'final', domain: 'fabric', factory: supName, location: '仓', due: '2026-10-20',
      assignee: 'QC', state: 'completed', source: { kind: 'orderLine', orderId: state.orders[0].id, lineId: state.orderLines[0].id },
      reportIds: [], dispositions: [{ id: 'disp-rt', kind: 'chargeback', fileIds: ['f-cb-rt'], note: '' }],
    } as any];
    state.platform!.claimGoods = [{
      id: 'cg-rt', claimId: 'clm-rt', dispositionId: 'd-rt', returnReceiptId: 'rr-rt',
      repairDispatches: [], repairs: [],
      events: [{ id: 'cgev-1', at: NOW, actor: 'QC', kind: 'repair', basis: `移交 ${supName} 外修` }],
    } as any];
    state.fulfillment.stock = [{
      id: 'stk-rt', batchNumber: 'B-RT', name: '退回布', domain: 'fabric', quantity: 50, available: 50, reserved: 0,
      unit: '米', location: `${supWhName} · A区`, positions: [{ warehouseId: 'wh-rt', location: `${supWhName} · A区`, quantity: 50 }],
    } as any];
    state.fulfillment.stockMovements = [{
      id: 'mv-rt', stockId: 'stk-rt', kind: 'out', quantity: 10, unit: '米', at: NOW,
      location: `${supWhName} · A区`, person: `${supName} 赵厂长`, note: `发往 ${supName} 返修`,
    } as any];
    state.tasks.unshift({
      id: 'tk-inv-rt', title: `跟进 ${supName} 外修返库`, due: '2026-10-28', done: false,
      kind: 'claim-repair-return', target: { view: 'inventory', id: 'stk-rt' }, assigneeIds: ['u-sales'],
    } as any);

    // 1) QC WITH suppliers:read (but NO procurement:write) still gets PO / fabric / chargeback fileIds stripped!
    const qcWithSup: TokenPayload = {
      userId: 'u-qc', displayName: 'QC', roles: [], departmentIds: [],
      permissions: ['suppliers:read', 'procurement:read', 'qc:read', 'products:read'],
    } as any;
    const qcProj = projectState(state, qcWithSup, emptyFactory, 'u-owner').state;
    expect(qcProj.fulfillment.purchases[0].fileIds).toEqual([]);
    expect(qcProj.fulfillment.purchases[0].documents![0].fileId).toBe('');
    expect(qcProj.fabrics[0].fileIds).toEqual([]);
    expect(qcProj.fulfillment.qcTasks[0].dispositions[0].fileIds).toEqual([]);

    // 2) Sales WITHOUT suppliers:read gets claimGoods.events[].basis, stock.location, stockMovements, and inventory task redacted!
    const salesNoSup: TokenPayload = {
      userId: 'u-sales', displayName: 'Sales', roles: [], departmentIds: [],
      permissions: ['aftersales:read', 'inventory:read'],
    } as any;
    const salesProj = projectState(state, salesNoSup, emptyFactory, 'u-owner').state;
    const salesLeakScan = JSON.stringify({
      claimGoods: salesProj.platform?.claimGoods,
      stock: salesProj.fulfillment.stock,
      movements: salesProj.fulfillment.stockMovements,
      invTask: salesProj.tasks.find(t => t.id === 'tk-inv-rt'),
    });
    expect(salesLeakScan).not.toContain(supName);

    // 3) relationMutationService rejects array creditLimit ([100]) and blocks creditLimit edits on Frozen customer
    const frozenTx: any = {
      relation: {
        findUnique: vi.fn(async () => ({ id: 'REL-FRZ', name: 'Frozen Buyer', creditLimit: 20000, currency: 'USD', deletedAt: null })),
        update: vi.fn(),
      },
      creditLimit: { findFirst: vi.fn(async () => ({ id: 'CL-FRZ', status: 'Frozen' })) },
    };
    const arrRes = await updateRelation({ prisma: { $transaction: (fn: any) => fn(frozenTx) } as any, relationId: 'REL-FRZ', input: { creditLimit: [100] } });
    expect(arrRes.ok).toBe(false);
    expect(arrRes.error?.code).toBe('VALIDATION_FAILED');

    const frzMutRes = await updateRelation({ prisma: { $transaction: (fn: any) => fn(frozenTx) } as any, relationId: 'REL-FRZ', input: { creditLimit: 50000 } });
    expect(frzMutRes.ok).toBe(false);
    expect(frzMutRes.error?.code).toBe('CREDIT_FROZEN_OR_REVOKED');
    expect(frozenTx.relation.update).not.toHaveBeenCalled();

    // 4) sequenceService: pre-registered rule with currentSeq=0, startSeq=50 allocates 50 (matching peekNextNumber)
    let regRow: any = { id: 'SEQREG_supplier_GLOBAL', currentSeq: 0, startSeq: 50, formatTemplate: '{prefix}-{seq}', padding: 5, prefix: 'SUP' };
    const seqDb: any = {
      sequenceRegister: {
        findUnique: vi.fn(async () => regRow),
        upsert: vi.fn(async () => regRow),
        update: vi.fn(async ({ data }: any) => {
          regRow = { ...regRow, currentSeq: data.currentSeq?.increment ? regRow.currentSeq + data.currentSeq.increment : data.currentSeq };
          return regRow;
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          if (regRow.currentSeq < where.currentSeq.lt) {
            regRow = { ...regRow, currentSeq: data.currentSeq };
            return { count: 1 };
          }
          return { count: 0 };
        }),
      },
      voidedNumber: { findUnique: vi.fn(async () => null) },
    };
    const seqSvc = createSequenceService();
    const peeked = await seqSvc.peekNextNumber(seqDb, 'supplier');
    const allocated = await seqSvc.nextNumber(seqDb, 'supplier');
    expect(peeked).toBe('SUP-00050');
    expect(allocated).toBe('SUP-00050');

    // 5) dataDictionaryService.upsert rejects malformed null entry with 400 and cross-scope duplicate code with 409 CONFLICT
    const dictSvc = createDataDictionaryService({
      dataDictionary: {
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async ({ where }: any) => (where.scope ? null : { id: 'DICT_global_payment_terms', code: 'payment_terms', scope: 'global' })),
        upsert: vi.fn(),
      },
    } as any);
    await expect(dictSvc.upsert({ code: 'd1', name: 'D1', category: 'c', entries: [null as any] }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', statusCode: 400 });
    await expect(dictSvc.upsert({ code: 'payment_terms', name: 'PT', category: 'c', scope: 'co-1', entries: [{ key: 'TT', label: 'T/T' }] }))
      .rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
  });
});
