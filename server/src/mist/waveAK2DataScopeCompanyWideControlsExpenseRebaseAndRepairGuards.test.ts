import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as contract from '../shared/mistWorkspace';
import { createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { scopedTargetViolation, scopedWriteViolation, type MistDataScope } from '../shared/mistDataScopeCore';
import { applyClaimInventoryCommand, createClaimReturnReceipt } from '../shared/mistClaimInventory';
import type { PlatformClaimGoodsSource } from '../shared/mistPlatform';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';

const SCOPE_A: MistDataScope = { userIds: ['u-a'], teamIds: ['team-a'], companyId: 'co-ak2', role: 'member' };

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `ak2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'u-a',
    actorName: 'Alice',
    members: [
      { id: 'u-a', name: 'Alice', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-b', name: 'Bob', active: true, groups: ['fabric', 'garment'] },
    ],
    ...overrides,
  };
}

function makeBaseState(): MistState {
  const ctx = baseCtx();
  const state = createMistState(ctx, 'empty');
  state.customers.push(
    { id: 'cust-a', name: 'North Buyer', code: 'CA', country: 'SE', city: 'Stockholm', industry: 'Apparel', owner: 'Alice', ownerId: 'u-a', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
    { id: 'cust-b', name: 'South Buyer', code: 'CB', country: 'DE', city: 'Berlin', industry: 'Apparel', owner: 'Bob', ownerId: 'u-b', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
  );
  state.market.suppliers.push(
    { id: 'sup-1', code: 'S1', name: 'Mill Alpha', type: '面料厂', country: 'CN', address: 'Zone A', capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 20, status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'sup-blocked', code: 'S2', name: 'Mill Blocked', type: '面料厂', country: 'CN', address: 'Zone B', capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 20, status: 'blocked', statusEffectiveFrom: '2026-10-01', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
  );
  state.orders.push(
    { id: 'ord-a', code: 'SO-A', customerId: 'cust-a', customer: 'North Buyer', type: 'fabric', season: 'AW26', currency: 'USD', amount: 10000, qty: 100, due: '2026-12-01', owner: 'Alice', ownerId: 'u-a', state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now, governance: { status: 'approved', contract: { kind: 'external' } } } as any,
    { id: 'ord-b', code: 'SO-B', customerId: 'cust-b', customer: 'South Buyer', type: 'fabric', season: 'AW26', currency: 'USD', amount: 10000, qty: 100, due: '2026-12-01', owner: 'Bob', ownerId: 'u-b', state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now, governance: { status: 'approved', contract: { kind: 'external' } } } as any,
  );
  state.orderLines.push(
    { id: 'line-a', orderId: 'ord-a', name: 'Wool Twill', style: 'WT-A', qty: 100, unit: '米', price: 100, img: 'fabric' } as any,
    { id: 'line-b', orderId: 'ord-b', name: 'Wool Twill', style: 'WT-B', qty: 100, unit: '米', price: 100, img: 'fabric' } as any,
  );
  state.invoices.push(
    { id: 'inv-a', code: 'INV-A', orderId: 'ord-a', customerId: 'cust-a', customer: 'North Buyer', amount: 10000, open: 10000, currency: 'USD', state: '待收', due: '2026-12-15', issuedAt: '2026-10-01' } as any,
    { id: 'inv-b', code: 'INV-B', orderId: 'ord-b', customerId: 'cust-b', customer: 'South Buyer', amount: 10000, open: 10000, currency: 'USD', state: '待收', due: '2026-12-15', issuedAt: '2026-10-01' } as any,
  );
  return state;
}

describe('Wave AK2 — company-wide control scope isolation, expense rebase read keys, and direct repair supplier guards', () => {
  it('AK2-01, AK2-02, AK2-03, AK2-04, AK2-05, AK2-07, AK2-08, AK2-11: blocks restricted scope on company-wide controls and oracle paths', () => {
    const state = makeBaseState();

    // AK2-01: finance period close / reopen
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.period.close', payload: { month: '2026-09', note: 'close' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.period.reopen', payload: { month: '2026-09', reason: 'reopen' } })).not.toBeNull();

    // AK2-02: rebate rate save / void
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'rebate.rate.save', payload: { hsCode: '6203.31', rate: '13', effectiveFrom: '2026-10-01', basis: 'tax' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'rebate.rate.void', payload: { id: 'rate-1', reason: 'void' } })).not.toBeNull();

    // AK2-03: company-wide warehouse save
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'wh-1', active: false } })).not.toBeNull();

    // AK2-04: customs classification save / void
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.customs.classify.save', payload: { family: 'garment', styles: ['ST-1'] } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.customs.classify.void', payload: { id: 'cls-1', reason: 'void' } })).not.toBeNull();

    // AK2-05: pricing params, margin floors, confidential fabric costing master tables
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.pricingParams.set', payload: {} })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'market.marginFloor.set', payload: { domain: 'garment', floorPct: '0' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.fabricCost.material.save', payload: { id: 'mat-1' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.fabricCost.material.delete', payload: { id: 'mat-1' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.fabricCost.standard.save', payload: { id: 'std-1' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.fabricCost.standard.status', payload: { id: 'std-1', active: false } })).not.toBeNull();

    // AK2-07: shared company email templates & platform employee directory
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'email.template.save', payload: { id: 'tpl-1', name: 'Shipped' } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'platform.employee.save', payload: { id: 'emp-1', active: false } })).not.toBeNull();

    // AK2-08: company-wide bank receipt import oracle
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'finance.importReceipts', payload: { rows: [{ date: '2026-10-10', payer: 'South Buyer', amount: 50000, currency: 'USD', ref: 'WIRE-1' }] } })).not.toBeNull();

    // AK2-11: opening balance receivable & payable imports
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'opening.receivable.import', payload: { rows: [{ customer: 'CA', reference: 'CI-1', amount: 100, currency: 'USD', due: '2026-11-01' }] } })).not.toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'opening.payable.import', payload: { rows: [{ supplier: 'S1', invoiceNo: 'INV-1', amount: 100, currency: 'CNY', due: '2026-11-01' }] } })).not.toBeNull();
  });

  it('AK2-06: blocks market.product.fromVersion & market.product.save against non-writable/read-only upstream dev versions while permitting own dev versions and standalone products', () => {
    const state = makeBaseState();
    state.devs.push(
      { id: 'dev-a', code: 'DEV-A', name: 'Own Fabric', customerId: 'cust-a', customer: 'North Buyer', domain: 'fabric', owner: 'Alice', ownerId: 'u-a', status: 'approved', createdAt: '2026-10-01T00:00:00Z' } as any,
      { id: 'dev-b', code: 'DEV-B', name: 'Upstream Fabric', customerId: 'cust-b', customer: 'South Buyer', domain: 'fabric', owner: 'Bob', ownerId: 'u-b', status: 'approved', createdAt: '2026-10-01T00:00:00Z' } as any,
    );
    state.versions.push(
      { id: 'ver-a', devId: 'dev-a', label: 'V1', status: 'approved' } as any,
      { id: 'ver-b', devId: 'dev-b', label: 'V1', status: 'approved' } as any,
    );

    // Own dev/version -> allowed
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'market.product.fromVersion', payload: { devId: 'dev-a', versionId: 'ver-a', sku: 'OWN-1' } })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'market.product.save', payload: { input: { sourceDevId: 'dev-a', sourceVersionId: 'ver-a', sku: 'OWN-2' } } })).toBeNull();
    // Standalone shared product without dev/version binding -> allowed
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'market.product.save', payload: { input: { sku: 'STD-1', name: 'Standalone Trim' } } })).toBeNull();

    // Upstream/other-team dev/version -> blocked
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'market.product.fromVersion', payload: { devId: 'dev-b', versionId: 'ver-b', sku: 'HIJACK-1' } })).toEqual({ path: 'devs', id: 'dev-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'market.product.save', payload: { input: { sourceDevId: 'dev-b', sourceVersionId: 'ver-b', sku: 'HIJACK-2' } } })).toEqual({ path: 'devs', id: 'dev-b' });
  });

  it('AK2-12: blocks fulfillment.inventory.quarantine.* on out-of-scope movements and cross-team merged purchase groups both pre-write and post-write', () => {
    const state = makeBaseState();
    state.fulfillment.purchases.push(
      { id: 'po-a-merged', groupId: 'grp-shared', code: 'PO-M1', orderId: 'ord-a', lineId: 'line-a', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'A', quantity: 100, unit: '米', price: 50, currency: 'CNY', due: '2026-11-15', state: 'approved', received: 100 } as any,
      { id: 'po-b-merged', groupId: 'grp-shared', code: 'PO-M2', orderId: 'ord-b', lineId: 'line-b', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'B', quantity: 100, unit: '米', price: 50, currency: 'CNY', due: '2026-11-15', state: 'approved', received: 100 } as any,
      { id: 'po-a-solo', code: 'PO-S1', orderId: 'ord-a', lineId: 'line-a', domain: 'fabric', kind: 'material', supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'Solo', quantity: 50, unit: '米', price: 50, currency: 'CNY', due: '2026-11-15', state: 'approved', received: 50 } as any,
    );
    state.fulfillment.stock.push(
      { id: 'stk-merged', orderId: 'ord-a', lineId: 'line-a', purchaseId: 'po-a-merged', source: { kind: 'orderLine', orderId: 'ord-a', lineId: 'line-a' }, onHand: 10, available: 0, locked: 10, unit: '米' } as any,
      { id: 'stk-solo', orderId: 'ord-a', lineId: 'line-a', purchaseId: 'po-a-solo', source: { kind: 'orderLine', orderId: 'ord-a', lineId: 'line-a' }, onHand: 10, available: 0, locked: 10, unit: '米' } as any,
      { id: 'stk-b', orderId: 'ord-b', lineId: 'line-b', purchaseId: 'po-b-merged', source: { kind: 'orderLine', orderId: 'ord-b', lineId: 'line-b' }, onHand: 10, available: 0, locked: 10, unit: '米' } as any,
    );
    state.fulfillment.stockMovements.push(
      { id: 'mv-merged', stockId: 'stk-merged', kind: 'return', quantity: 10, unit: '米', at: '2026-10-14T00:00:00Z' } as any,
      { id: 'mv-solo', stockId: 'stk-solo', kind: 'return', quantity: 10, unit: '米', at: '2026-10-14T00:00:00Z' } as any,
      { id: 'mv-b', stockId: 'stk-b', kind: 'return', quantity: 10, unit: '米', at: '2026-10-14T00:00:00Z' } as any,
    );

    // Solo own stock quarantine -> allowed
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.inventory.quarantine.recovery', payload: { returnId: 'mv-solo', amount: 100, reason: 'deduct' } })).toBeNull();
    // Out-of-scope movement -> blocked
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.inventory.quarantine.recovery.revoke', payload: { returnId: 'mv-b', reason: 'probe' } })).toEqual({ path: 'fulfillment.stockMovements', id: 'mv-b' });
    // Cross-team merged purchase group quarantine -> blocked pre-write
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.inventory.quarantine.recovery', payload: { returnId: 'mv-merged', amount: 100, reason: 'deduct' } })).toEqual({ path: 'fulfillment.purchases', id: 'po-a-merged' });

    // Post-write guard also catches quarantineDisposition edit on cross-team merged purchase group
    const after = structuredClone(state);
    (after.fulfillment.stockMovements[0] as any).quarantineDisposition = { kind: 'recovery', amount: 100 };
    expect(scopedWriteViolation(state, after, SCOPE_A)).toEqual({ path: 'fulfillment.stockMovements', id: 'mv-merged' });
  });

  it('AK2-13: blocks fulfillment.procurement.save on non-writable orderId and crm.followUp.save on non-writable link target', () => {
    const state = makeBaseState();

    // fulfillment.procurement.save: own order allowed, non-writable order blocked
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.save', payload: { orderId: 'ord-a', lineId: 'line-a' } })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'fulfillment.procurement.save', payload: { orderId: 'ord-b', lineId: 'line-b' } })).toEqual({ path: 'orders', id: 'ord-b' });

    // crm.followUp.save: own invoice link allowed, non-writable invoice link blocked
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'crm.followUp.save', payload: { customerId: 'cust-a', link: { kind: 'invoice', id: 'inv-a' } } })).toBeNull();
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'crm.followUp.save', payload: { customerId: 'cust-a', link: { kind: 'invoice', id: 'inv-b' } } })).toEqual({ path: 'invoices', id: 'inv-b' });
    expect(scopedTargetViolation(state, SCOPE_A, { type: 'crm.followUp.save', payload: { customerId: 'cust-a', link: { kind: 'order', id: 'ord-b' } } })).toEqual({ path: 'orders', id: 'ord-b' });
  });

  it('AK2-10: fulfillment.claimInventory.repair.record enforces supplier blocked/paused status and relation hold on direct repair', () => {
    const ctx = baseCtx({ can: (s: string) => s === 'inventory:write' });
    let state = makeBaseState();
    state.files.push({ id: 'file-ev', name: 'ev.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k1', createdAt: ctx.now } as any);
    const source: PlatformClaimGoodsSource = {
      schemaVersion: 1, claimId: 'clm-1', dispositionId: 'disp-1', invoiceId: 'inv-a', documentId: 'doc-1',
      orderId: 'ord-a', lineId: 'line-a', shipmentId: 'shp-1', productionId: 'prod-1', customerId: 'cust-a',
      currency: 'USD', name: 'Wool Twill', style: 'WT-A', unit: '米', quantity: 5, unitPrice: 100, sourceQuantity: 10, sourceAmount: 1000, orderApprovedVersion: 1,
    };
    state.platform!.claims.push({
      id: 'clm-1', code: 'CLM-1', orderId: 'ord-a', invoiceId: 'inv-a', problem: 'Repair defect', fileIds: ['file-ev'], state: 'Processing', createdAt: ctx.now,
      dispositions: [{
        id: 'disp-1', kind: 'Repair', amount: 0, quantity: 5, unit: '米', returnDisposition: 'Repair', basis: 'Approved repair', fileIds: ['file-ev'],
        state: 'Executed', reviewDecision: 'approved', requesterId: 'u-a', reviewerId: 'u-b', submittedAt: ctx.now,
        goodsSource: structuredClone(source),
        snapshot: JSON.stringify({ kind: 'Repair', amount: 0, quantity: 5, unit: '米', destination: 'Repair', basis: 'Approved repair', goodsSource: source }),
        goodsId: 'cg-1',
      }],
    } as any);
    state.platform!.claimGoods.push({
      id: 'cg-1', claimId: 'clm-1', dispositionId: 'disp-1', orderId: 'ord-a', quantity: 5, unit: '米',
      destination: 'Repair', source: structuredClone(source), state: 'AwaitingReturn', events: [],
    } as any);
    const whRes = contract.applyMistCommand(state, { type: 'fulfillment.claimInventory.warehouse.save', payload: { code: 'WH-1', name: 'Main WH', address: 'Addr 1', active: true } }, ctx);
    state = whRes.state;
    const whId = whRes.result.id!;
    createClaimReturnReceipt(state, 'cg-1', whId, ctx);
    const recRes = contract.applyMistCommand(state, {
      type: 'fulfillment.claimInventory.receive',
      payload: { goodsId: 'cg-1', quantity: 5, unit: '米', warehouseId: whId, location: 'Q-1', batchNumber: 'B-1', ownership: 'Transferred', ownershipDate: '2026-10-12', ownershipEvidence: 'Client keeps title', receivedAt: '2026-10-12', basis: 'Received lot', fileIds: ['file-ev'] },
    }, ctx);
    state = recRes.state;
    const receivedEventId = recRes.result.receivedEventId!;

    // Blocked supplier rejected on direct repair
    expect(() => applyClaimInventoryCommand(state, {
      type: 'fulfillment.claimInventory.repair.record',
      payload: { goodsId: 'cg-1', receivedEventId, supplierId: 'sup-blocked', technician: 'Tech A', completedAt: '2026-10-14', basis: 'repair note', fileIds: ['file-ev'] },
    } as any, ctx)).toThrow(/停用|暂停|禁止/);

    // Active supplier with held relation rejected on direct repair
    state.market.relations.push({
      id: 'rel-sup-1', kind: 'supplier', partyId: 'sup-1', supplierId: 'sup-1', name: 'Mill Alpha',
      hold: { active: true, reason: '质量冻结', at: '2026-10-10T00:00:00Z', actor: 'Admin' },
    } as any);
    expect(() => applyClaimInventoryCommand(state, {
      type: 'fulfillment.claimInventory.repair.record',
      payload: { goodsId: 'cg-1', receivedEventId, supplierId: 'sup-1', technician: 'Tech A', completedAt: '2026-10-14', basis: 'repair note', fileIds: ['file-ev'] },
    } as any, ctx)).toThrow(/冻结/);
  });

  describe('AK2-09: cost.expense.register rejects stale rebase when shipment packing changes concurrently', () => {
    let root: string;
    let db: MemoryMistDatabase;
    let auth: ReturnType<typeof testAuthority>;
    let files: MistPrivateFiles;

    beforeEach(async () => {
      root = await mkdtemp(path.join(tmpdir(), 'mist-ak2-expense-rebase-'));
      db = new MemoryMistDatabase();
      auth = testAuthority();
      files = new MistPrivateFiles(root);
    });
    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it('returns 409 REVISION_CONFLICT instead of silently freezing altered shipment volume allocation', async () => {
      const owner = testActor('owner');
      const other = testActor('other');
      const all = ['*'];
      auth.users.get('owner')!.permissions = all;
      auth.users.get('other')!.permissions = all;

      const repo = new MistRepository(db as any, contract, files, auth.authorize);
      const created = await repo.create(owner, { name: 'AK2 Expense Concurrency', seed: 'empty' });

      const seeded = makeBaseState();
      seeded.memberIds = ['other'];
      seeded.settings.businessClock = { mode: 'fixed', at: '2026-10-15T08:00:00Z', timezone: 'Asia/Shanghai' };
      seeded.fulfillment.shipments.push({
        id: 'shp-1', code: 'SHP-1', domain: 'fabric', customerId: 'cust-a', customer: 'North Buyer',
        status: 'preparing', etd: '2026-10-20',
        lines: [
          { orderId: 'ord-a', lineId: 'line-a', quantity: 50, unit: '米' },
          { orderId: 'ord-b', lineId: 'line-b', quantity: 50, unit: '米' },
        ],
      } as any);
      seeded.fulfillment.packing.push(
        { id: 'pk-1', shipmentId: 'shp-1', lineId: 'line-a', carton: 'C1', quantity: 50, grossWeight: 100, netWeight: 90, volume: 10, note: '' } as any,
        { id: 'pk-2', shipmentId: 'shp-1', lineId: 'line-b', carton: 'C2', quantity: 50, grossWeight: 100, netWeight: 90, volume: 10, note: '' } as any,
      );
      db.workspaces.get(created.id).state = seeded;

      // User B updates packing volume concurrently (revision 0 -> 1)
      await repo.execute(other, created.id, {
        requestId: 'concurrent-packing-update',
        expectedRevision: 0,
        command: {
          type: 'fulfillment.shipments.pack',
          payload: {
            id: 'shp-1',
            lines: [
              { lineId: 'line-a', carton: 'C1', quantity: 50, grossWeight: 100, netWeight: 90, volume: 30, note: '' },
              { lineId: 'line-b', carton: 'C2', quantity: 50, grossWeight: 100, netWeight: 90, volume: 10, note: '' },
            ],
          },
        },
      } as any);

      // User A submits cost.expense.register based on stale revision 0 -> MUST reject with 409 REVISION_CONFLICT
      await expect(repo.execute(owner, created.id, {
        requestId: 'stale-expense-register',
        expectedRevision: 0,
        command: {
          type: 'cost.expense.register',
          payload: {
            scope: 'shipment',
            shipmentId: 'shp-1',
            category: 'freight',
            basis: 'volume',
            amount: 1000,
            currency: 'USD',
            date: '2026-10-15',
            vendor: 'Carrier One',
            note: 'Sea freight',
          },
        },
      } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });

      // Retrying with fresh revision 1 succeeds cleanly with the refreshed 30:10 split (750 / 250)
      const fresh = await repo.execute(owner, created.id, {
        requestId: 'fresh-expense-register',
        expectedRevision: 1,
        command: {
          type: 'cost.expense.register',
          payload: {
            scope: 'shipment',
            shipmentId: 'shp-1',
            category: 'freight',
            basis: 'volume',
            amount: 1000,
            currency: 'USD',
            date: '2026-10-15',
            vendor: 'Carrier One',
            note: 'Sea freight',
          },
        },
      } as any);
      const expense = (fresh.workspace.state as any).orderCosts.expenses[0];
      expect(expense.shares.find((s: any) => s.orderId === 'ord-a')?.amount).toBe(750);
      expect(expense.shares.find((s: any) => s.orderId === 'ord-b')?.amount).toBe(250);
    });
  });
});
