import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyMistCommand,
  createMistState,
  getMistReviewTasks,
  mistCommandPermission,
  normalizeMistState,
  type MistContext,
  type MistState,
} from '../shared/mistWorkspace';
import { projectState } from './access';
import { erpReadKeys, MistRepository } from './repository';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase } from './__tests__/support';
import { developmentIncomingReadKeys } from '../shared/mistDevelopmentIncoming';
import type { TokenPayload } from '../auth/tokenService';

const NOW = '2026-12-29T09:00:00.000Z';
const COMPANY_A = '99999999-9999-4999-8999-999999999991';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bf2-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW };
  return createMistState(ctx, 'empty');
}

function makeActor(id: string, permissions: string[], overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: id,
    email: `${id}@demo.local`,
    displayName: id,
    companyId: COMPANY_A,
    roles: ['member'],
    departmentIds: [],
    permissions: permissions as any,
    ...overrides,
  } as TokenPayload;
}

function makeRepo(db: MemoryMistDatabase) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf2-files-'));
  const files = new MistPrivateFiles(dir);
  return new MistRepository(
    db as any,
    { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
    files,
    async (_db, prior) => prior,
    () => new Date(NOW),
  );
}

describe('Wave BF2: handover scope, supplier privacy, archived/supplier contacts, JSONB sanitization, rebase keys, create caps & malformed array guards', () => {
  it('BF2-01 (P1): handover.customer rejects out-of-scope toUserId for restricted managers via MistRepository.execute', async () => {
    const db = new MemoryMistDatabase();
    const state = makeState();
    state.customers.push({
      id: 'c-a', code: 'CUS-0001', name: '客户A', country: 'US', city: 'NYC', industry: '',
      owner: '部门A员工', ownerId: 'u-a', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: '', creditLimit: 0, since: '2026-01-01',
    });
    const wsId = '77777777-7777-4777-8777-777777777771';
    db.companies.push({ id: COMPANY_A, name: '演示公司' });
    db.departments.push(
      { id: 'dept-a', companyId: COMPANY_A, parentId: null, headId: 'u-mgr', status: 'active' },
      { id: 'dept-b', companyId: COMPANY_A, parentId: null, headId: 'u-mgr-b', status: 'active' },
    );
    db.accounts.set('u-mgr', { displayName: '部门A主管', status: 'active' });
    db.accounts.set('u-a', { displayName: '部门A员工', status: 'active' });
    db.accounts.set('u-b', { displayName: '部门B员工', status: 'active' });
    db.userDepartments.set('u-mgr', 'dept-a');
    db.userDepartments.set('u-a', 'dept-a');
    db.userDepartments.set('u-b', 'dept-b');
    db.companyMembers.push(
      { companyId: COMPANY_A, userId: 'u-mgr', status: 'active' },
      { companyId: COMPANY_A, userId: 'u-a', status: 'active' },
      { companyId: COMPANY_A, userId: 'u-b', status: 'active' },
    );
    db.workspaces.set(wsId, {
      id: wsId, companyId: COMPANY_A, ownerId: 'owner-1', slug: 'company', name: '演示公司',
      revision: 1, state, createdAt: new Date(NOW), updatedAt: new Date(NOW),
    });

    const repo = makeRepo(db);
    const mgrActor = makeActor('u-mgr', ['relations:admin', 'relations:read', 'relations:write', 'orders:read', 'orders:write'], {
      departmentIds: ['dept-a'],
      roles: ['sales_manager'],
    });
    await expect(
      repo.execute(mgrActor, wsId, {
        requestId: 'req-bf2-01',
        expectedRevision: 1,
        command: {
          type: 'handover.customer',
          payload: { customerId: 'c-a', toUserId: 'u-b', reason: '越权交接给B部门' },
        } as any,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  it('BF2-02 & BF2-03 (P1): redacts development rfq.award supplier & garment material catalog.supplierCode without suppliers:read; blocks blind supplier trimProfile binding & tracks relationCustomerIds', () => {
    const state = makeState();
    state.market.suppliers.push({ id: 'sup-secret', code: 'SUP-9001', name: '保密印染厂', type: '面料厂', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '', leadDays: 10, status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW });
    state.market.relations.push(
      { id: 'rel-sup', name: '保密印染厂', category: 'Supplier', customerId: '', supplierId: 'sup-secret', country: 'CN', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW },
      { id: 'rel-cust', name: '客户B', category: 'Customer', customerId: 'c-b', supplierId: '', country: 'US', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW },
    );
    state.market.products.push({
      id: 'p-trim', sku: 'TRM-001', name: '牛角扣', category: 'trimming', status: 'active', season: 'AW26',
      supplierId: 'sup-secret', supplierCode: 'SECRET-SUP-CODE', composition: '', specification: '', color: '', unit: '颗', cost: '0.5', currency: 'CNY',
      sourceDevId: '', sourceVersionId: '', fileIds: [], note: '', createdAt: NOW, updatedAt: NOW,
    } as any);
    state.versions.push({
      id: 'v-1', devId: 'd-1', label: 'R1-A', factoryId: '', factory: '', sample: '', sampleQuantity: 1, size: 'M', fabric: '', img: 'coat', fileIds: [],
      returnedAt: null, qc: null, confirmations: [], archivedAt: null, note: '',
      materialUses: [{
        id: 'mu-1', nature: 'existing', position: '门襟', usage: '6 颗', note: '', selectedAt: NOW, selectedBy: '管理员',
        catalog: { productId: 'p-trim', sku: 'TRM-001', name: '牛角扣', supplierCode: 'SECRET-SUP-CODE', color: '', specification: '', unit: '颗' },
      }],
    } as any);
    state.events.unshift({
      id: 'ev-award', entityType: 'development', entityId: 'd-1', actor: '采购', at: NOW,
      text: '询价 RFQ-2026-001 定标 保密印染厂：12.50 CNY/米', fileIds: [],
    });

    const noSupplierActor = makeActor('u-1', ['products:read', 'products:write', 'relations:read']);
    const projected = projectState(state, noSupplierActor, makeState, 'owner-1').state;

    // BF2-02: development rfq.award event supplier name is masked
    const ev = projected.events.find(e => e.id === 'ev-award')!;
    expect(ev.text).not.toContain('保密印染厂');
    expect(ev.text).toContain('询价 RFQ-2026-001 定标');

    // BF2-03 A: frozen catalog.supplierCode stripped
    expect(projected.versions[0].materialUses![0].catalog.supplierCode).toBe('');

    // BF2-03 B: saveTrimProfile rejects binding supplier relation without suppliers:read with same uniform error (no existence oracle)
    const ctxNoSup: MistContext = { id: () => 'x', actorId: 'u-1', actorName: '成员', now: NOW, can: s => ['products:write', 'relations:read'].includes(s) };
    let errMissing = '', errSupplier = '';
    try {
      applyMistCommand(state, { type: 'market.product.trimProfile.save', payload: { productId: 'p-trim', category: 'button', manufacturerRelationId: 'rel-nonexistent', parameters: {} } } as any, ctxNoSup);
    } catch (e: any) { errMissing = e.message; }
    try {
      applyMistCommand(state, { type: 'market.product.trimProfile.save', payload: { productId: 'p-trim', category: 'button', manufacturerRelationId: 'rel-sup', parameters: {} } } as any, ctxNoSup);
    } catch (e: any) { errSupplier = e.message; }
    expect(errSupplier).toBeTruthy();
    expect(errSupplier).toBe(errMissing);

    // BF2-03 B (repo relationCustomerIds): tracks manufacturerRelationId for scope checks
    const repo = makeRepo(new MemoryMistDatabase());
    const relCustIds = (repo as any).relationCustomerIds(state, {
      type: 'market.product.trimProfile.save',
      payload: { productId: 'p-trim', manufacturerRelationId: 'rel-cust' },
    });
    expect(relCustIds).toContain('c-b');
  });

  it('BF2-04 (P1): blocks contacts on archived relations, enforces suppliers:write on category=Supplier without supplierId, and enforces create-only contact caps', () => {
    const state = makeState();
    state.customers.push({
      id: 'c-arch', code: 'CUS-0001', name: '归档客户', country: 'US', city: 'LA', industry: '',
      owner: '管理员', ownerId: 'owner-1', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: '', creditLimit: 0, since: '2026-01-01',
    });
    state.market.relations.push(
      { id: 'rel-arch', name: '归档客户', category: 'Customer', customerId: 'c-arch', supplierId: '', country: 'US', address: '', aliases: [], status: 'archived', contacts: [{ id: 'ct-1', name: '老联系人', role: '', email: '', phone: '', primary: true }], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW },
      { id: 'rel-sup-only', name: '无ID供应商', category: 'Supplier', customerId: '', supplierId: '', country: 'CN', address: '', aliases: [], status: 'active', contacts: [{ id: 'ct-2', name: '张工', role: '', email: '', phone: '', primary: true }], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW },
    );
    state.contacts.push({ id: 'ct-1', customerId: 'c-arch', name: '老联系人', role: '', email: '', phone: '', tone: 'accent' });

    const ctxFull: MistContext = { id: () => 'id-1', actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
    const ctxRelOnly: MistContext = { id: () => 'id-2', actorId: 'u-1', actorName: '成员', now: NOW, can: s => s === 'relations:write' || s === 'relations:read' };

    expect(() => applyMistCommand(state, { type: 'market.contact.save', payload: { kind: 'relation', parentId: 'rel-arch', name: '新联系人', role: '', email: '', phone: '', primary: false } }, ctxFull)).toThrow(/归档/);
    expect(() => applyMistCommand(state, { type: 'market.contact.delete', payload: { kind: 'relation', parentId: 'rel-arch', id: 'ct-1' } }, ctxFull)).toThrow(/归档/);
    expect(() => applyMistCommand(state, { type: 'contact.save', payload: { customerId: 'c-arch', name: '新联系人', role: '', email: '', phone: '' } }, ctxFull)).toThrow(/归档/);
    expect(() => applyMistCommand(state, { type: 'contact.delete', payload: { id: 'ct-1' } }, ctxFull)).toThrow(/归档/);

    expect(() => applyMistCommand(state, { type: 'market.contact.save', payload: { kind: 'relation', parentId: 'rel-sup-only', name: '李工', role: '', email: '', phone: '', primary: false } }, ctxRelOnly)).toThrow(/供应商编辑权限/);
    expect(() => applyMistCommand(state, { type: 'market.contact.delete', payload: { kind: 'relation', parentId: 'rel-sup-only', id: 'ct-2' } }, ctxRelOnly)).toThrow(/供应商编辑权限/);

    for (let i = 0; i < 199; i++) state.market.relations[1].contacts.push({ id: `ct-x-${i}`, name: `人${i}`, role: '', email: '', phone: '', primary: false });
    expect(() => applyMistCommand(state, { type: 'market.contact.save', payload: { kind: 'relation', parentId: 'rel-sup-only', name: '超限人', role: '', email: '', phone: '', primary: false } }, ctxFull)).toThrow(/上限/);
    expect(() => applyMistCommand(state, { type: 'market.contact.save', payload: { kind: 'relation', parentId: 'rel-sup-only', id: 'ct-2', name: '张工改', role: '', email: '', phone: '', primary: true } }, ctxFull)).not.toThrow();
    expect(() => applyMistCommand(state, { type: 'market.contact.delete', payload: { kind: 'relation', parentId: 'rel-sup-only', id: 'ct-2' } }, ctxFull)).not.toThrow();
  });

  it('BF2-05 & BF2-08 (P1/P2): sanitizes saveConfirmationDraft & dev rfq.save materialKind, and rejects malformed [null] array items with VALIDATION (never TypeError)', () => {
    const state = makeState();
    state.devs.push({ id: 'd-1', code: 'DEV-G-26-001', name: '大衣', style: 'ST-1', owner: '管理员', ownerId: 'owner-1', due: '2026-12-31', dueRel: '', stage: 0, state: '开发计划', tone: 'neutral', ver: 'R1-A', fac: 0, img: 'coat', factory: '', sample: '', fabric: '', goal: '', customer: '', customerId: '', currentVersionId: 'v-1', versionIds: ['v-1'], values: { domain: 'garment', name: '大衣', style: 'ST-1', factories: [], due: '2026-12-31' } as any, fileIds: [], createdAt: NOW, updatedAt: NOW });
    state.versions.push({ id: 'v-1', devId: 'd-1', label: 'R1-A', factoryId: '', factory: '', sample: '', sampleQuantity: 1, size: 'M', fabric: '', img: 'coat', fileIds: [], returnedAt: null, qc: null, confirmations: [], archivedAt: null, note: '' });
    state.market.suppliers.push(
      { id: 's-1', code: 'SUP-0001', name: '厂1', type: '面料厂', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '', leadDays: 10, status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW },
      { id: 's-2', code: 'SUP-0002', name: '厂2', type: '面料厂', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '', leadDays: 10, status: 'active', blockReason: '', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW },
    );
    state.fabrics.push({ id: 'fab-1', code: 'SR-F-26-001', name: '毛呢', request: '找布', owner: '管理员', ownerId: 'owner-1', due: '2026-12-31', state: '寻样中', tone: 'warn', sub: '', answer: '', confirmed: false, fileIds: [] });
    state.orders.push({ id: 'o-1', code: 'SO-G-26-001', type: 'garment', customerId: 'c-1', customer: '买家', governance: { status: 'draft', contract: { kind: 'customer', currency: 'USD', deliveryTerms: 'FOB', paymentTerms: 'TT', confirmationFileIds: [], confirmationEmailIds: [] } } as any, season: 'AW26', lines: 1, qty: 10, amount: 100, currency: 'USD', due: '2027-01-31', progress: 0, state: '订单草稿', tone: 'neutral', owner: '管理员', ownerId: 'owner-1', img: 'coat', checklist: [], handoffAt: null, createdAt: NOW, updatedAt: NOW });

    const ctx: MistContext = { id: () => 'id-bf2', actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };

    // BF2-05 A: rejects non-object draft & strips injected arbitrary keys
    expect(() => applyMistCommand(state, { type: 'development.saveConfirmationDraft', payload: { devId: 'd-1', versionId: 'v-1', draft: 'not-an-object' as any } }, ctx)).toThrow(/格式无效/);
    const saved = applyMistCommand(state, {
      type: 'development.saveConfirmationDraft',
      payload: {
        devId: 'd-1',
        versionId: 'v-1',
        draft: { result: 'approved', confirmer: '买手', organization: 'Org', confirmedAt: '', basis: 'OK', originalText: '', evilNested: { blob: 'x'.repeat(100) } } as any,
      },
    }, ctx);
    expect(saved.state.versions[0].confirmationDraft?.result).toBe('approved');
    expect((saved.state.versions[0].confirmationDraft as any).evilNested).toBeUndefined();

    // BF2-05 B: dev rfq.save rejects invalid materialKind object/string
    expect(() => applyMistCommand(state, {
      type: 'rfq.save',
      payload: { input: { devId: 'd-1', kind: 'material', materialKind: { injected: true } as any, description: '询价', quantity: 10, unit: '米', currency: 'CNY', due: '2027-01-20', deadline: '2027-01-10', destination: '上海', supplierIds: ['s-1', 's-2'], note: '' } },
    }, ctx)).toThrow(/物料类别无效/);

    // BF2-08: malformed [null] in fabric.answer and order.governance.saveDraft throw MistCommandError VALIDATION (not TypeError)
    let fabErr: any;
    try { applyMistCommand(state, { type: 'fabric.answer', payload: { id: 'fab-1', answer: '答复', candidates: [null] as any, fileIds: [] } }, ctx); } catch (e) { fabErr = e; }
    expect(fabErr?.code).toBe('VALIDATION');

    let ordErr: any;
    try { applyMistCommand(state, { type: 'order.governance.saveDraft', payload: { orderId: 'o-1', lines: [null] as any } }, ctx); } catch (e) { ordErr = e; }
    expect(ordErr?.code).toBe('VALIDATION');
  });

  it('BF2-06 (P1): emits complete rebase read keys for order.governance, 8 cross-entity market.* writes, and development.incoming.dispatch', () => {
    const state = makeState();
    state.orders.push({
      id: 'o-1', code: 'SO-G-26-001', type: 'garment', customerId: 'c-1', customer: '买家',
      governance: { status: 'pending', contract: { confirmationFileIds: ['f-conf'], confirmationEmailIds: ['em-conf'] } } as any,
      season: '', lines: 1, qty: 10, amount: 100, currency: 'USD', due: '2027-01-31', progress: 0, state: '', tone: 'neutral', owner: '', ownerId: 'owner-1', img: 'coat', checklist: [], handoffAt: null, createdAt: NOW, updatedAt: NOW,
    });
    state.orderLines.push({ id: 'l-1', orderId: 'o-1', name: '风衣', style: 'ST-1', img: 'coat', qty: 10, unit: '件', price: 10, made: 0, qc: 0 });
    state.invoices.push({ id: 'inv-1', code: 'CI-1', orderId: 'o-1', order: 'SO-G-26-001', customer: '买家', customerId: 'c-1', due: '2027-02-01', amount: 100, open: 100, currency: 'USD' });
    state.allocations.push({ id: 'al-1', receiptId: 'r-1', invoiceId: 'inv-1', amount: 50, date: '2026-12-29' });
    state.fulfillment.samples.push({ id: 'smp-1', code: 'SMP-1', name: '样衣', category: '成衣', form: '产前样', unit: '件', quantity: 1, available: 1, size: 'M', color: '', location: '', source: { kind: 'orderLine', orderId: 'o-1', lineId: 'l-1' }, fileIds: [], note: '', createdAt: NOW });
    state.fulfillment.sampleMovements.push({ id: 'mv-1', sampleId: 'smp-1', kind: 'lend', quantity: 1, person: '厂', location: '厂', at: NOW, actor: '管理员', note: '' } as any);

    const hasKey = (keys: string[][], target: string[]) => keys.some(k => JSON.stringify(k) === JSON.stringify(target));

    const decideKeys = erpReadKeys(state, { type: 'order.governance.decide', payload: { id: 'o-1', decision: 'approved', note: 'OK' } } as any);
    expect(hasKey(decideKeys, ['k:allocations', 'i:al-1'])).toBe(true);
    expect(hasKey(decideKeys, ['k:fulfillment', 'k:samples', 'i:smp-1'])).toBe(true);
    expect(hasKey(decideKeys, ['k:files', 'i:f-conf'])).toBe(true);
    expect(hasKey(decideKeys, ['k:email', 'k:messages', 'i:em-conf'])).toBe(true);
    expect(hasKey(decideKeys, ['k:email', 'k:accounts'])).toBe(true);

    const submitKeys = erpReadKeys(state, { type: 'order.governance.submit', payload: { orderId: 'o-1' } } as any);
    expect(hasKey(submitKeys, ['k:allocations', 'i:al-1'])).toBe(true);
    expect(hasKey(submitKeys, ['k:files', 'i:f-conf'])).toBe(true);
    expect(hasKey(submitKeys, ['k:email', 'k:messages', 'i:em-conf'])).toBe(true);

    state.market.campaigns.push({ id: 'camp-1', productIds: ['prod-1'] } as any);
    state.market.relations.push({ id: 'rel-s1', supplierId: 'sup-1', customerId: '' } as any);
    for (const [cmd, expectedKey] of [
      [{ type: 'market.product.save', payload: { input: { supplierId: 'sup-1', sourceDevId: 'd-1' } } }, ['k:market', 'k:suppliers', 'i:sup-1']],
      [{ type: 'market.campaign.status', payload: { id: 'camp-1', status: 'Active' } }, ['k:market', 'k:products', 'i:prod-1']],
      [{ type: 'market.lookbook.save', payload: { input: { productIds: ['prod-1'] } } }, ['k:market', 'k:products', 'i:prod-1']],
      [{ type: 'market.trend.save', payload: { input: { seasonId: 'sea-1', productIds: ['prod-1'] } } }, ['k:market', 'k:seasons', 'i:sea-1']],
      [{ type: 'market.campaign.save', payload: { input: { showId: 'sh-1', productIds: ['prod-1'] } } }, ['k:market', 'k:shows', 'i:sh-1']],
      [{ type: 'market.relation.save', payload: { input: { customerId: 'c-1' } } }, ['k:customers', 'i:c-1']],
      [{ type: 'market.supplier.save', payload: { id: 'sup-1', input: {} } }, ['k:market', 'k:relations', 'i:rel-s1']],
      [{ type: 'market.lead.save', payload: { input: { source: 'campaign', parentId: 'camp-1', customerId: 'c-1' } } }, ['k:market', 'k:campaigns', 'i:camp-1']],
    ] as const) {
      expect(hasKey(erpReadKeys(state, cmd as any), [...expectedKey])).toBe(true);
    }

    const dispatchKeys = developmentIncomingReadKeys(state, {
      type: 'development.incoming.dispatch',
      payload: { devId: 'd-1', taskVersionId: 'v-1', items: [{ sampleId: 'smp-1', quantity: 1 }], sentAt: '2026-12-29', delivery: {} as any, postage: { amount: 0, currency: 'CNY' }, returnExpected: true },
    } as any);
    expect(hasKey(dispatchKeys, ['k:devs', 'i:d-1', 'k:versionIds'])).toBe(true);
    expect(hasKey(dispatchKeys, ['k:fulfillment', 'k:sampleMovements', 'i:mv-1'])).toBe(true);
  });

  it('BF2-07 (P2): enforces create/append-only JSONB caps on sample.request.invoice, market.*, devs/drafts, and team.nudge without blocking edits', () => {
    const state = makeState();
    const ctx: MistContext = { id: () => 'cap-id', actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };

    // 1) sample.request.invoice respects root.invoices 20,000 cap
    state.files.push({ id: 'f-1', name: 'inv.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k-1', createdAt: NOW });
    state.sampleRequests ||= [];
    state.sampleRequests.push({
      id: 'sr-1', code: 'SR-26-001', customerId: 'c-1', customer: '买家', item: '样布', qty: 1, unit: '米',
      state: 'sent', fee: { charged: true, amount: 50, currency: 'USD' }, ownerId: 'owner-1', owner: '管理员', createdAt: NOW, updatedAt: NOW,
    } as any);
    state.invoices = Array.from({ length: 20000 }, (_, i) => ({ id: `inv-${i}`, code: `INV-${i}`, orderId: '', order: '', customer: '', customerId: '', due: '2027-01-01', amount: 1, open: 0, currency: 'USD' }));
    expect(() => applyMistCommand(state, { type: 'sample.request.invoice', payload: { id: 'sr-1', number: 'SMP-INV-1', issuedAt: '2026-12-29', due: '2027-01-10', fileIds: ['f-1'] } }, ctx)).toThrow(/上限/);

    // 2) market.product.save blocks create at 20,000 but still allows edit & archive!
    state.market.products = Array.from({ length: 20000 }, (_, i) => ({
      id: `p-${i}`, sku: `SKU-${i}`, name: `品${i}`, category: 'fabric', status: 'active', season: '', supplierId: '', supplierCode: '',
      composition: '', specification: '', color: '', unit: '米', cost: '1', currency: 'USD', sourceDevId: '', sourceVersionId: '', fileIds: [], note: '', createdAt: NOW, updatedAt: NOW,
    }));
    expect(() => applyMistCommand(state, { type: 'market.product.save', payload: { input: { sku: 'SKU-NEW', name: '新', category: 'fabric', unit: '米', cost: '1', currency: 'USD' } as any } }, ctx)).toThrow(/上限/);
    expect(() => applyMistCommand(state, { type: 'market.product.save', payload: { id: 'p-0', input: { sku: 'SKU-0', name: '改名', category: 'fabric', season: '', supplierId: '', supplierCode: '', composition: '', specification: '', color: '', unit: '米', cost: '1', currency: 'USD', fileIds: [], note: '' } as any } }, ctx)).not.toThrow();
    expect(() => applyMistCommand(state, { type: 'market.product.status', payload: { id: 'p-0', status: 'archived' } }, ctx)).not.toThrow();

    // 3) development.saveDraft blocks new draft at 2,000 but allows updating existing draft
    state.drafts = Array.from({ length: 2000 }, (_, i) => ({ id: `dr-${i}`, values: { name: `草稿${i}` } as any, fileIds: [], updatedAt: NOW }));
    expect(() => applyMistCommand(state, { type: 'development.saveDraft', payload: { values: { name: '超限草稿' } as any, fileIds: [] } }, ctx)).toThrow(/上限/);
    expect(() => applyMistCommand(state, { type: 'development.saveDraft', payload: { draftId: 'dr-0', values: { name: '更新草稿' } as any, fileIds: [] } }, ctx)).not.toThrow();

    // 4) team.nudge enforces per-member supervision cap (500)
    state.orders.push({ id: 'o-nudge', code: 'SO-G-26-099', type: 'garment', customerId: 'c-1', customer: '买家', season: '', lines: 1, qty: 10, amount: 100, currency: 'USD', due: '2027-01-31', progress: 0, state: '生产中', tone: 'neutral', owner: '成员', ownerId: 'u-2', img: 'coat', checklist: [], handoffAt: null, createdAt: NOW, updatedAt: NOW });
    state.tasks = Array.from({ length: 500 }, (_, i) => ({ id: `sup-${i}`, title: `督办${i}`, due: '2027-01-01', done: false, kind: 'supervision', target: { view: 'orders/detail', id: `other-${i}` }, assigneeIds: ['u-2'] }));
    const ctxNudge: MistContext = {
      ...ctx,
      members: [{ id: 'owner-1', name: '管理员', active: true }, { id: 'u-2', name: '成员', active: true }],
    };
    expect(() => applyMistCommand(state, { type: 'team.nudge', payload: { assigneeId: 'u-2', title: '跟进打样进度', due: '2027-01-10', note: '', target: { view: 'orders/detail', id: 'o-nudge' } } }, ctxNudge)).toThrow(/上限/);
  });

  it('BF2-09 / BG2-01 (P0): freezeQuotationHistoryEvidence never persists unmasked trial cost or hidden customer name for restricted actors and read projections strip costFromPricingTrial & customerNameAtCapture', async () => {
    const { quotationCostingTarget } = await import('../shared/mistQuotationCosting');
    const { quotationHistorySource } = await import('../shared/mistQuotationHistoryEvidence');
    const state = makeState();
    state.customers.push({
      id: 'c-secret', code: 'CUS-9001', name: '保密大客户', country: 'US', city: 'NYC', industry: '',
      owner: '管理员', ownerId: 'owner-1', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: '', creditLimit: 0, since: '2026-01-01',
    });
    const histLine: any = {
      id: 'hl-sec', productId: '', sourceDevId: '', sourceVersionId: '', name: '风衣', style: 'ST-99', specification: '100% Cotton',
      qty: '100', unit: '件', price: '40.00', amount: '4000.00', cost: '21.75', costBasis: 'pricing', pricingTrialId: 'tr-secret',
    };
    const histQuote: any = {
      id: 'q-hist-sec', code: 'QT-2026-901', customerId: 'c-secret', currency: 'USD', season: 'AW26', validUntil: '2027-12-31',
      deliveryTerms: 'FOB', paymentTerms: 'TT', status: 'Sent', lines: [histLine], total: '4000.00',
      deliveryEvidence: '已发出', responseEvidence: '', approval: null, approvalHistory: [], requiresApproval: false,
      costingSnapshots: [], feedback: [], convertedOrderId: null, fileIds: [], note: '', createdAt: NOW, updatedAt: NOW,
    };
    const draftLine: any = { ...histLine, id: 'dl-sec', pricingTrialId: 'tr-draft', cost: '22.00' };
    const draftQuote: any = { ...histQuote, id: 'q-draft-sec', code: 'QT-2026-902', status: 'Draft', lines: [draftLine] };
    state.market.quotations.push(histQuote, draftQuote);

    // 1) Restricted actor (NO sensitive:profit, NO relations:read) saves costing referencing q-hist-sec -> persisted snapshot MUST NOT contain secret trial cost or customer name!
    const lowActor = makeActor('u-low', ['quotations:read', 'quotations:write', 'pricing:read']);
    const projectedForLow = projectState(state, lowActor, makeState, 'owner-1').state;
    const pDraft = projectedForLow.market.quotations.find(q => q.id === 'q-draft-sec')!;
    const pHist = projectedForLow.market.quotations.find(q => q.id === 'q-hist-sec')!;
    const expectedTarget = quotationCostingTarget(pDraft, pDraft.lines[0]);
    const expectedSource = JSON.stringify(quotationHistorySource(projectedForLow, pHist, pHist.lines[0]));
    const lowCtx: MistContext = {
      id: () => 'snap-low', actorId: 'u-low', actorName: '成员', now: NOW,
      can: s => ['quotations:read', 'quotations:write', 'pricing:read'].includes(s),
    };
    const afterLow = applyMistCommand(state, {
      type: 'market.quotation.costing.save',
      payload: {
        quotationId: 'q-draft-sec', lineId: 'dl-sec', expectedTarget, applyPrice: false,
        input: {
          mode: 'breakdown', currency: 'USD', unit: '件', sourceSpecification: '100% Cotton', supplierId: '', supplierPrice: '',
          sourceDate: '2026-12-29', sourceValidUntil: '2027-01-31', sourceTerms: 'FOB', basis: '工艺单', fileIds: [],
          components: [{ kind: 'fabric', description: '面料', quantity: '1', unit: '件', lossPercent: '0', unitPrice: '20.00', basis: '估算', outsideSupplierPrice: true }],
          method: 'margin', targetPercent: '25', strategyBasis: '常规', proposedPrice: '30.00',
        },
        historyReference: { quotationId: 'q-hist-sec', lineId: 'hl-sec', expectedSource, reason: '参考核对', confirmed: true },
      },
    }, lowCtx).state;
    const lowSnap = afterLow.market.quotations.find(q => q.id === 'q-draft-sec')!.costingSnapshots![0];
    expect(lowSnap.historyEvidence!.source.line.cost).toBe('');
    expect(lowSnap.historyEvidence!.source.customerNameAtCapture).toBe('');

    // 2) Privileged actor (WITH sensitive:profit & relations:read) saves costing -> persisted snapshot tags costFromPricingTrial: true, and read projection for lowActor strips BOTH trial cost & customer name!
    const fullCtx: MistContext = { id: () => 'snap-full', actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
    const afterFull = applyMistCommand(state, {
      type: 'market.quotation.costing.save',
      payload: {
        quotationId: 'q-draft-sec', lineId: 'dl-sec',
        expectedTarget: quotationCostingTarget(draftQuote, draftLine),
        applyPrice: false,
        input: {
          mode: 'breakdown', currency: 'USD', unit: '件', sourceSpecification: '100% Cotton', supplierId: '', supplierPrice: '',
          sourceDate: '2026-12-29', sourceValidUntil: '2027-01-31', sourceTerms: 'FOB', basis: '工艺单', fileIds: [],
          components: [{ kind: 'fabric', description: '面料', quantity: '1', unit: '件', lossPercent: '0', unitPrice: '20.00', basis: '估算', outsideSupplierPrice: true }],
          method: 'margin', targetPercent: '25', strategyBasis: '常规', proposedPrice: '30.00',
        },
        historyReference: { quotationId: 'q-hist-sec', lineId: 'hl-sec', expectedSource: JSON.stringify(quotationHistorySource(state, histQuote, histLine)), reason: '高权冻结', confirmed: true },
      },
    }, fullCtx).state;
    const fullSnap = afterFull.market.quotations.find(q => q.id === 'q-draft-sec')!.costingSnapshots![0];
    expect((fullSnap.historyEvidence!.source.line as any).costFromPricingTrial).toBe(true);
    const readByLow = projectState(afterFull, lowActor, makeState, 'owner-1').state;
    const projectedSnap = readByLow.market.quotations.find(q => q.id === 'q-draft-sec')!.costingSnapshots![0];
    expect(projectedSnap.historyEvidence!.source.line.cost).toBe('');
    expect((projectedSnap.historyEvidence!.source.line as any).costMasked).toBe(true);
    expect(projectedSnap.historyEvidence!.source.customerNameAtCapture).toBe('');
  });
});
