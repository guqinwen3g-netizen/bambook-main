import { describe, expect, it, vi } from 'vitest';
import { createTeamShareService } from '../teams/teamShareService';
import { mistImportEach } from '../shared/mistImport';
import { createExceptionService } from '../exceptions/exceptionService';
import { createCrmService } from '../crm/crmService';
import { createClaimCase, addDisposition, cancelClaimCase } from '../claims/claimCaseService';
import { createDataDictionaryService } from '../dictionaries/dataDictionaryService';
import { deleteOrder, transitionOrderStatus } from '../orders/orderLifecycleService';
import { erpReadKeys } from './repository';
import { createMistState, applyMistCommand, type MistContext } from '../shared/mistWorkspace';
import { applySampleRequestCommand } from '../shared/mistSampleRequests';
import { applyMarketCommand } from '../shared/mistMarket';
import { applyCrmCommand } from '../shared/mistCrm';
import { applyHandoverCommand } from '../shared/mistHandover';
import { applySealCommand } from '../shared/mistSeals';
import { applyTeamCommand } from '../shared/mistTeam';
import { applyTeamScopeCommand } from '../shared/mistTeamScope';
import { applyOpeningCommand } from '../shared/mistOpeningBalance';
import { applyInternalDeliveryCommand } from '../shared/mistInternalDelivery';
import { applyDocumentGeneration } from '../shared/mistDocumentGeneration';
import { applyDevelopmentReferenceCommand } from '../shared/mistDevelopmentSampleReferences';
import { MistCommandError } from '../shared/mistWorkspacePure';
import { runWithCompanyContext } from '../auth/requestCompanyContext';

function makeMistCtx(): MistContext {
  let seq = 0;
  return {
    now: '2026-10-20T08:00:00.000Z',
    actorId: 'u-1',
    actorName: 'Sales Sim',
    id: () => `bu2-id-${++seq}`,
    can: () => true,
    members: [
      { id: 'u-1', name: 'Sales Sim', role: 'admin', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-2', name: 'Colleague Sim', role: 'member', active: true, groups: ['fabric', 'garment'] },
    ],
  };
}

describe('Wave BU2 — B30/B33 ratchet zero, exception/contact/claim/dictionary/order CAS & bounds, erpReadKeys, hold/archive guards & remaining apply* guards', () => {
  it('BU2-01: teamShareService.dissolveTeam returns controlled FORBIDDEN message without e.message echo, and mistImportEach preserves MistCommandError while redacting unexpected internal runtime messages', async () => {
    const mockTeamPrisma: any = {
      team: {
        findFirst: vi.fn(async () => ({ id: 't-1', deletedAt: null, updatedAt: new Date(), department: { companyId: 'comp-1' } })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      teamDataGrant: { updateMany: vi.fn(async () => ({ count: 0 })) },
      userAccount: { findUnique: vi.fn(async () => ({ id: 'u-1' })) },
      auditLog: { create: vi.fn(async () => ({})) },
      $transaction: async (fn: any) => fn(mockTeamPrisma),
    };
    const svc = createTeamShareService(mockTeamPrisma);
    const actor: any = { userId: 'u-1', roles: ['manager'], companyId: 'comp-1' };
    const denied = await runWithCompanyContext({ companyId: 'comp-1' }, () =>
      svc.dissolveTeam(actor, 't-1', null, undefined, async () => ({
        ok: false,
        code: 'FORBIDDEN',
        message: '仅本部门主管可解散该小组',
      })),
    );
    expect(denied.ok).toBe(false);
    expect(denied.error?.code).toBe('FORBIDDEN');
    expect(denied.error?.message).toBe('仅本部门主管可解散该小组');

    // mistImportEach: controlled MistCommandError is surfaced; unexpected TypeError is redacted
    expect(() =>
      mistImportEach(
        'customer',
        [{ name: '模拟客户', currency: 'USD' }],
        () => {
          throw new MistCommandError('VALIDATION', '币种不在支持范围');
        },
        msg => {
          throw new MistCommandError('VALIDATION', msg);
        },
      ),
    ).toThrow('第 2 行：币种不在支持范围');

    let thrownMsg = '';
    try {
      mistImportEach(
        'customer',
        [{ name: '模拟客户', currency: 'USD' }],
        () => {
          throw new TypeError("Cannot read properties of undefined (reading 'secretInternalColumn')");
        },
        msg => {
          throw new MistCommandError('VALIDATION', msg);
        },
      );
    } catch (e: any) {
      thrownMsg = e.message;
    }
    expect(thrownMsg).toContain('第 2 行：导入数据格式异常');
    expect(thrownMsg).not.toContain('secretInternalColumn');
  });

  it('BU2-02: exceptionService clamps NaN/negative/float limit and validates plain-object input & bypassedApprovalIds array bounds', async () => {
    const findManyCalls: any[] = [];
    const mockPrisma: any = {
      companyMember: { findMany: vi.fn(async () => [{ userAccountId: 'u-1' }]) },
      dr013ExceptionRequest: {
        findMany: vi.fn(async (args: any) => {
          findManyCalls.push(args);
          return [];
        }),
      },
    };
    const svc = createExceptionService({ prisma: mockPrisma });

    const badInput = await svc.createExceptionRequest(null as any);
    expect(badInput.ok).toBe(false);
    expect(badInput.error?.statusCode).toBe(400);

    const badBypass = await svc.createExceptionRequest({
      exceptionCategory: 'CreditLimit',
      bypassedApprovalIds: 'not-an-array' as any,
    } as any);
    expect(badBypass.ok).toBe(false);
    expect(badBypass.error?.statusCode).toBe(400);

    const overCapBypass = await svc.createExceptionRequest({
      exceptionCategory: 'CreditLimit',
      bypassedApprovalIds: Array.from({ length: 51 }, (_, i) => `ap-${i}`),
    } as any);
    expect(overCapBypass.ok).toBe(false);
    expect(overCapBypass.error?.statusCode).toBe(400);

    await svc.listExceptions({ limit: Number.NaN, companyId: 'comp-1' });
    await svc.listExceptions({ limit: -15, companyId: 'comp-1' });
    await svc.listExceptionsReadonly({ limit: 25.9, companyId: 'comp-1' });
    expect(findManyCalls[0]?.take).toBe(100);
    expect(findManyCalls[1]?.take).toBe(1);
    expect(findManyCalls[2]?.take).toBe(25);
  });

  it('BU2-03: crmService validates plain-object input on contacts and enforces deletedAt: null updateMany CAS', async () => {
    let casCount = 0;
    const mockPrisma: any = {
      $transaction: async (fn: any) => fn(mockPrisma),
      userAccount: { findUnique: vi.fn(async () => ({ id: 'u-1' })) },
      contact: {
        findFirst: vi.fn(async () => ({ id: 'ctc-1', relationId: 'rel-1', name: 'Old', isPrimary: false, deletedAt: null })),
        updateMany: vi.fn(async () => ({ count: casCount })),
        findMany: vi.fn(async () => []),
      },
      relation: { update: vi.fn(async () => ({})) },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const crm = createCrmService(mockPrisma);

    await expect(crm.createContact('rel-1', null as any, 'u-1')).rejects.toMatchObject({ statusCode: 400 });
    await expect(crm.updateContact('ctc-1', [] as any, 'u-1')).rejects.toMatchObject({ statusCode: 400 });

    // CAS count === 0 on concurrent soft-delete -> 404 NOT_FOUND
    await expect(crm.updateContact('ctc-1', { name: 'New' }, 'u-1')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
    await expect(crm.deleteContact('ctc-1', 'u-1')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
  });

  it('BU2-04: claimCaseService validates input & calendar reportedAt, logs create-claim-case audit, sanitizes 5xx to INTERNAL_ERROR, and enforces CAS on cancelClaimCase', async () => {
    const auditLogs: any[] = [];
    let shouldFailDb = false;
    let dispCasCount = 1;
    const mockPrisma: any = {
      $transaction: async (fn: any) => fn(mockPrisma),
      userAccount: { findUnique: vi.fn(async () => ({ id: 'u-1' })) },
      relation: { findFirst: vi.fn(async () => ({ id: 'rel-1', name: '模拟客户', deletedAt: null })) },
      sequenceRule: { findUnique: vi.fn(async () => null), upsert: vi.fn(async () => ({ currentSeq: 1, prefix: 'CLM', dateFormat: 'YYYYMM', padding: 4 })) },
      claimCase: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async (args: any) => {
          if (shouldFailDb) throw new Error('FATAL: connection terminated unexpectedly at 10.0.0.5');
          return { ...args.data };
        }),
        findUnique: vi.fn(async () => ({ id: 'case-1', status: 'Registered', deletedAt: null, notes: '' })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      claimDisposition: {
        findMany: vi.fn(async () => [{ id: 'disp-1', status: 'Draft' }]),
        updateMany: vi.fn(async () => ({ count: dispCasCount })),
      },
      approvalRequest: {
        findMany: vi.fn(async () => []),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      auditLog: {
        create: vi.fn(async (args: any) => {
          auditLogs.push(args.data);
          return args.data;
        }),
      },
    };

    const badObj = await createClaimCase(mockPrisma, null as any, 'u-1');
    expect(badObj.ok).toBe(false);
    expect(badObj.error?.code).toBe('VALIDATION_FAILED');

    const badDate = await createClaimCase(mockPrisma, {
      customerRelationId: 'rel-1',
      problemDesc: '色差超标',
      reportedAt: '2026-02-30',
    }, 'u-1');
    expect(badDate.ok).toBe(false);
    expect(badDate.error?.code).toBe('VALIDATION_FAILED');

    const created = await createClaimCase(mockPrisma, {
      customerRelationId: 'rel-1',
      problemDesc: '色差超标',
      reportedAt: '2026-10-20',
    }, 'u-1');
    expect(created.ok).toBe(true);
    expect(auditLogs.some(a => a.action === 'create-claim-case' && a.targetType === 'ClaimCase')).toBe(true);

    shouldFailDb = true;
    const dbErr = await createClaimCase(mockPrisma, {
      customerRelationId: 'rel-1',
      problemDesc: '色差超标',
    }, 'u-1');
    expect(dbErr.ok).toBe(false);
    expect(dbErr.error?.code).toBe('INTERNAL_ERROR');
    expect(dbErr.error?.message).not.toContain('10.0.0.5');

    // Concurrent disposition execution during cancelClaimCase -> CAS mismatch refused cleanly
    dispCasCount = 0;
    const cancelRace = await cancelClaimCase(mockPrisma, 'case-1', '客户撤诉', 'u-1');
    expect(cancelRace.ok).toBe(false);
    expect(cancelRace.error?.code).toBe('INVALID_STATE');
  });

  it('BU2-05 & BU2-06: dataDictionaryService.upsert attaches statusCode, rejects duplicate keys & version CAS conflict; orderLifecycleService enforces delete/transition CAS', async () => {
    const dictPrisma: any = {
      dataDictionary: {
        findUnique: vi.fn(async () => ({ id: 'DICT_global_test', code: 'test', name: 'Test', category: 'custom', scope: 'global', isSystem: false, version: 3, entries: [{ key: 'a', label: 'A', order: 1 }] })),
        findFirst: vi.fn(async () => null),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      dataDictionaryHistory: { create: vi.fn(async () => ({})) },
    };
    const dictSvc = createDataDictionaryService(dictPrisma);

    await expect(dictSvc.upsert({ code: '', name: 'X', category: 'custom', entries: [] })).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      dictSvc.upsert({
        code: 'test',
        name: 'Test',
        category: 'custom',
        entries: [
          { key: 'dup', label: 'One', order: 1 },
          { key: 'dup', label: 'Two', order: 2 },
        ],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', statusCode: 400 });
    await expect(
      dictSvc.upsert({
        code: 'test',
        name: 'Test',
        category: 'custom',
        entries: [{ key: 'a', label: 'A2', order: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });

    // orderLifecycleService input guard + CAS
    const badDel = await deleteOrder({ prisma: {} as any, orderId: '   ', actorId: 'u-1' });
    expect(badDel.ok).toBe(false);
    expect(badDel.error?.code).toBe('INVALID_INPUT');

    const orderPrisma: any = {
      $transaction: async (fn: any) => fn(orderPrisma),
      order: {
        findUnique: vi.fn(async () => ({ id: 'ord-1', status: 'Pending', deletedAt: null, lines: [] })),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      invoice: { count: vi.fn(async () => 0) },
      invoiceOrderAllocation: { count: vi.fn(async () => 0) },
      shipment: { count: vi.fn(async () => 0) },
      shipmentOrderAllocation: { count: vi.fn(async () => 0) },
      paymentVoucher: { count: vi.fn(async () => 0) },
      orderShipmentBatch: { count: vi.fn(async () => 0) },
      approvalRequest: { findFirst: vi.fn(async () => null) },
    };
    const delRace = await deleteOrder({ prisma: orderPrisma, orderId: 'ord-1', actorId: 'u-1' });
    expect(delRace.ok).toBe(false);
    expect(delRace.error?.code).toBe('ORDER_ALREADY_DELETED');

    const transRace = await transitionOrderStatus({ prisma: orderPrisma, orderId: 'ord-1', toStatus: 'Alert', actorId: 'u-1' });
    expect(transRace.ok).toBe(false);
    expect(transRace.error?.code).toBe('ORDER_LIFECYCLE_GUARDED');
  });

  it('BU2-07..10: erpReadKeys covers market/fabric/sample-invoice, hold/archive guards block new trade actions while allowing opportunity lost closure, and all 8 remaining apply* entrypoints reject non-object payloads', () => {
    const ctx = makeMistCtx();
    const state = createMistState(ctx, 'empty');

    const createdCust = applyMarketCommand(
      state,
      {
        type: 'market.customer.create',
        payload: {
          input: {
            name: '模拟贸易客户',
            country: 'US',
            city: 'NYC',
            industry: 'Apparel',
            ownerId: 'u-1',
            grade: 'A',
            currency: 'USD',
            terms: 'T/T 30',
            incoterm: 'FOB',
            categories: '成衣',
            creditLimit: 20000,
            since: '2026-01-01',
          },
        },
      } as any,
      ctx,
    ) as { customerId: string; relationId: string };

    const createdSup = applyMarketCommand(
      state,
      {
        type: 'market.supplier.save',
        payload: {
          input: {
            name: '模拟织造厂',
            type: '面料',
            country: 'CN',
            address: '绍兴',
            capabilities: '精纺',
            capacity: 50000,
            capacityUnit: '米/月',
            leadDays: 20,
            status: 'active',
          },
        },
      } as any,
      ctx,
    ) as { id: string };
    // BU2-07: erpReadKeys
    expect(erpReadKeys(state, { type: 'market.customer.create', payload: {} } as any)).toEqual([['k:customers'], ['k:market', 'k:relations']]);
    expect(erpReadKeys(state, { type: 'market.customer.update', payload: { customerId: createdCust.customerId, patch: { city: 'LA' } } } as any)).toContainEqual(['k:market', 'k:relations', 'i:' + createdCust.relationId]);
    expect(erpReadKeys(state, { type: 'market.season.save', payload: { input: { fileIds: ['f-1'] } } } as any)).toEqual([['k:market', 'k:seasons'], ['k:files', 'i:f-1']]);
    expect(erpReadKeys(state, { type: 'market.import', payload: { kind: 'customer' } } as any)).toEqual([['k:customers'], ['k:contacts'], ['k:market', 'k:relations']]);
    expect(erpReadKeys(state, { type: 'fabric.create', payload: {} } as any)).toEqual([['k:fabrics']]);

    // Create an active opportunity & sent sample request BEFORE freezing customer
    const oppRes = applyCrmCommand(
      state,
      {
        type: 'crm.opportunity.save',
        payload: {
          input: {
            customerId: createdCust.customerId,
            title: '秋冬成衣商机',
            domain: 'garment',
            amount: '30000',
            currency: 'USD',
            expectedDate: '2026-12-01',
            ownerId: 'u-1',
            note: '',
          },
        },
      },
      ctx,
    );
    state.files.push({ id: 'f-inv', name: 'inv.pdf', mimeType: 'application/pdf', size: 1024, createdAt: ctx.now, uploadedBy: 'Sales Sim' } as any);
    state.sampleRequests = [
      {
        id: 'sr-1',
        code: 'SR-2026-001',
        customerId: createdCust.customerId,
        customer: '模拟贸易客户',
        requesterId: 'u-1',
        requester: 'Sales Sim',
        state: 'sent',
        items: [{ name: '样衣', quantity: 1, unit: '件' }],
        shipments: [{ id: 'ss-1', quantity: 1, carrier: 'DHL', trackingNo: '123', sentAt: ctx.now, actor: 'Sales Sim' }],
        fee: { amount: 120, currency: 'USD' },
        createdAt: ctx.now,
        updatedAt: ctx.now,
      } as any,
    ];
    const srKeys = erpReadKeys(state, { type: 'sample.request.invoice', payload: { id: 'sr-1', fileIds: ['f-inv'] } } as any);
    expect(srKeys).toContainEqual(['k:periodCloses']);
    expect(srKeys).toContainEqual(['k:market', 'k:relations', 'i:' + createdCust.relationId]);
    expect(srKeys).toContainEqual(['k:files', 'i:f-inv']);

    // Freeze customer relation and archive supplier relation
    const custRelObj = state.market.relations.find(r => r.id === createdCust.relationId)!;
    custRelObj.hold = { reason: '风控暂缓交易', at: ctx.now, actor: 'Admin' };
    const supRelObj = state.market.relations.find(r => r.supplierId === createdSup.id)!;
    supRelObj.status = 'archived';

    // BU2-08: sample.request.invoice & development.billing.issue blocked on held customer
    expect(() =>
      applySampleRequestCommand(state, { type: 'sample.request.invoice', payload: { id: 'sr-1', number: 'SMP-INV-1', due: '2026-11-01', fileIds: ['f-inv'] } } as any, ctx),
    ).toThrow(/暂缓|冻结/);
    const devCreated = applyMistCommand(
      state,
      {
        type: 'development.submit',
        payload: {
          fileIds: [],
          values: {
            name: '新开发案',
            style: 'ST-01',
            domain: 'garment',
            initiator: 'customer',
            requestType: 'design',
            charged: true,
            customer: '模拟贸易客户',
            customerId: createdCust.customerId,
            category: '外套',
            kind: 'new',
            fabric: '羊毛',
            goal: '打样',
            due: '2026-12-01',
            factories: [],
          },
        },
      } as any,
      ctx,
    );
    const devObj = devCreated.state.devs.find(d => d.id === devCreated.result.devId)!;
    devObj.billing = {
      makingFees: [],
      charges: [{ id: 'chg-1', kind: 'fee', label: '打样费', amount: 200, currency: 'USD', at: ctx.now, actor: 'Sales Sim' } as any],
    };
    expect(() =>
      applyMistCommand(devCreated.state, { type: 'development.billing.issue', payload: { devId: devObj.id, chargeIds: ['chg-1'], number: 'DEV-INV-1', due: '2026-11-01', fileIds: ['f-inv'] } } as any, ctx),
    ).toThrow(/暂缓|冻结/);

    // BU2-09: product binding to archived supplier relation is blocked; archived customer blocks advancing/editing opportunity while allowing 'lost' closure, and blocks handover.customer
    expect(() =>
      applyMarketCommand(state, { type: 'market.product.save', payload: { input: { sku: 'P-ARCH', name: '面料A', category: 'fabric', unit: '米', supplierId: createdSup.id, supplierCode: '', season: '', composition: '', specification: '', color: '', note: '', fileIds: [], cost: '10', currency: 'CNY' } } } as any, ctx),
    ).toThrow(/归档/);
    delete custRelObj.hold;
    custRelObj.status = 'archived';
    expect(() =>
      applyCrmCommand(state, { type: 'crm.opportunity.stage', payload: { id: oppRes.id, stage: 'sampling', note: '推进打样' } }, ctx),
    ).toThrow(/停用/);
    // Closing as 'lost' MUST remain unblocked!
    expect(() =>
      applyCrmCommand(state, { type: 'crm.opportunity.stage', payload: { id: oppRes.id, stage: 'lost', note: '客户停用终止洽谈' } }, ctx),
    ).not.toThrow();
    expect(() =>
      applyHandoverCommand(state, { type: 'handover.customer', payload: { customerId: createdCust.customerId, toUserId: 'u-2', reason: '调岗交接', orderIds: [], opportunityIds: [] } } as any, ctx),
    ).toThrow(/停用/);

    // BU2-10: all 8 apply* entrypoints reject non-object payloads with VALIDATION before mutating state
    const fns: Array<(s: any, cmd: any, c: any) => unknown> = [
      applySealCommand,
      applyTeamCommand,
      applyTeamScopeCommand,
      applyOpeningCommand,
      applyHandoverCommand,
      applyInternalDeliveryCommand,
      applyDocumentGeneration,
      applyDevelopmentReferenceCommand,
    ];
    for (const fn of fns) {
      const cleanRoot = createMistState(ctx, 'empty');
      delete (cleanRoot as any).seals;
      expect(() => fn(cleanRoot, { type: 'any.cmd', payload: [] }, ctx)).toThrowError(MistCommandError);
      expect((cleanRoot as any).seals).toBeUndefined();
    }
  });
});
