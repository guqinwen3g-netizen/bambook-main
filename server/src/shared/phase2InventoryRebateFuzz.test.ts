import { describe, it, expect } from 'vitest';
import { applyMistCommand, createMistState, mistMoneyMinor, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { applyFulfillmentCommand, freeQuantity, fulfillmentPositions } from './mistFulfillment';
import {
  issueWarehouseShipment,
  reverseWarehouseShipmentIssue,
  stockInTransit,
} from './mistStockOperations';
import {
  readRebate,
  rebateBillClaimedUsage,
  rebateBillTaxableMinor,
  rebateReceiptUsedMinor,
} from './mistExportRebate';
import type { SupplierBill } from './mistPayables';
import { stableJson } from './stableJson';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function scale4(v: number): bigint {
  return BigInt(Math.round(v * 10000));
}

describe('Phase 2 Track B1: 库存物权、4位小数精度、跨仓调拨、盘点审批与出运发料状态机模糊压测', () => {
  it('5 组确定性随机种子 × 160 步全仓库物权演化：4位小数物理总量绝对守恒、库位汇总零漂移、异常零脏写', () => {
    const seeds = [202601, 202602, 202603, 202604, 202605];
    let totalAccepted = 0;
    let totalRejected = 0;

    for (const seed of seeds) {
      const rng = mulberry32(seed);
      let seq = 0;
      const now = '2026-11-05T03:00:00.000Z';
      const mkCtx = (actorId: string, actorName: string): MistContext => ({
        id: () => `p2inv-${seed}-${++seq}`,
        now,
        actorName,
        actorId,
        can: () => true,
        authority: { supplier: {}, orderReviewerIds: { garment: ['u-rev'], fabric: ['u-rev'] } },
      } as unknown as MistContext);

      const warehouseCtx = () => mkCtx('u-wh', '仓库陈');
      const reviewerCtx = () => mkCtx('u-rev', '主管林');

      let state = createMistState(warehouseCtx(), 'empty');
      state.customers.push({ id: 'c1', name: '测试客户', code: 'C-1' } as any);
      state.orders.push(
        { id: 'o1', code: 'SO-F-1', type: 'fabric', customerId: 'c1', currency: 'USD', due: '2026-12-01', state: '生产中' } as any,
        { id: 'o2', code: 'SO-F-2', type: 'fabric', customerId: 'c1', currency: 'USD', due: '2026-12-10', state: '生产中' } as any,
      );
      state.orderLines.push(
        { id: 'l1', orderId: 'o1', name: '全毛精纺呢', unit: '米', qty: 2000, price: 20 } as any,
        { id: 'l2', orderId: 'o2', name: '羊绒混纺呢', unit: '米', qty: 2000, price: 35 } as any,
      );
      state.fulfillment.warehouses.push(
        { id: 'w1', code: 'SH', name: '上海仓', address: '上海', active: true } as any,
        { id: 'w2', code: 'NB', name: '宁波仓', address: '宁波', active: true } as any,
        { id: 'w3', code: 'SZ', name: '苏州仓', address: '苏州', active: true } as any,
      );
      state.fulfillment.purchases.push(
        { id: 'po1', code: 'PC-1', orderId: 'o1', lineId: 'l1', unit: '米', kind: 'finished', state: 'approved' } as any,
      );
      state.productions.push(
        { id: 'prod1', sourcePurchaseId: 'po1', orderId: 'o1', lineId: 'l1' } as any,
      );
      state.fulfillment.stock.push({
        id: 'lot-init',
        purchaseId: 'po1',
        orderId: 'o1',
        lineId: 'l1',
        name: '全毛精纺呢',
        unit: '米',
        quantity: 250.3333,
        available: 250.3333,
        warehouseId: 'w1',
        location: 'A-01',
        positions: [
          { location: 'A-01', available: 150.1111 },
          { location: 'A-02', available: 100.2222 },
        ],
        owner: '公司',
        createdAt: '2026-10-01T02:00:00.000Z',
      } as any);

      // Track exact physical custody delta (scale4 BigInt) across all operations
      let expectedPhysicalScale4 = scale4(250.3333);

      const assertInventoryInvariants = (label: string) => {
        let actualAvailableScale4 = BigInt(0);
        let actualInTransitScale4 = BigInt(0);
        for (const s of state.fulfillment.stock) {
          const avail4 = scale4(s.available);
          expect(avail4 >= BigInt(0), `${label} stock ${s.id} available >= 0`).toBe(true);
          expect(scale4(s.locked ?? 0) >= BigInt(0), `${label} stock ${s.id} locked >= 0`).toBe(true);
          expect(scale4(freeQuantity(s)) >= BigInt(0), `${label} stock ${s.id} freeQuantity >= 0`).toBe(true);
          const posSum4 = fulfillmentPositions(s).reduce((acc, p) => {
            expect(scale4(p.available) >= BigInt(0), `${label} stock ${s.id} pos ${p.location} >= 0`).toBe(true);
            return acc + scale4(p.available);
          }, BigInt(0));
          expect(posSum4, `${label} stock ${s.id} sum(positions) === available`).toBe(avail4);
          actualAvailableScale4 += avail4;
          actualInTransitScale4 += scale4(stockInTransit(state, s.id));
        }
        expect(
          actualAvailableScale4 + actualInTransitScale4,
          `${label} global physical custody conservation (avail=${actualAvailableScale4}, inTransit=${actualInTransitScale4}, expected=${expectedPhysicalScale4})`,
        ).toBe(expectedPhysicalScale4);
      };

      assertInventoryInvariants(`seed=${seed} init`);

      const execCmd = (step: number, cmd: any, actorCtx = warehouseCtx(), deltaPhysical4 = BigInt(0)) => {
        const beforeSnap = stableJson(state);
        const working = structuredClone(state);
        try {
          applyFulfillmentCommand(working, cmd, actorCtx);
          state = working;
          expectedPhysicalScale4 += deltaPhysical4;
          totalAccepted++;
          assertInventoryInvariants(`seed=${seed} step=${step} ${cmd.type}`);
          return true;
        } catch (err: any) {
          expect(err?.name, `seed=${seed} step=${step} ${cmd.type} unexpected error ${err?.stack || err}`).toBe('MistCommandError');
          expect(stableJson(state), `seed=${seed} step=${step} ${cmd.type} state untouched`).toBe(beforeSnap);
          totalRejected++;
          return false;
        }
      };

      const fracQtys = [0.0001, 0.3333, 1.25, 7.7777, 15.5, 33.3333, 50];
      const whIds = ['w1', 'w2', 'w3'] as const;
      const locs = ['A-01', 'A-02', 'B-01', 'C-09'];

      for (let step = 0; step < 160; step++) {
        const action = randInt(rng, 0, 8);

        if (action === 0) {
          // Receive other stock with 4-decimal precision (including roll manifest conservation)
          const q1 = pick(rng, fracQtys);
          const q2 = pick(rng, fracQtys);
          const total = Number((scale4(q1) + scale4(q2))) / 10000;
          execCmd(
            step,
            {
              type: 'fulfillment.stock.receiveOther',
              payload: {
                orderId: pick(rng, ['o1', 'o2']),
                lineId: 'l1', // occasionally mismatches o2 -> tests rejection atomicity!
                reason: pick(rng, ['customer', 'sample', 'other']),
                source: `SRC-${step}`,
                name: `面料批次-${step}`,
                unit: '米',
                quantity: total,
                warehouseId: pick(rng, whIds),
                location: pick(rng, locs),
                evidence: '模糊入库凭证',
                rolls: [
                  { roll: `R-${step}-1`, quantity: q1 },
                  { roll: `R-${step}-2`, quantity: q2 },
                ],
              },
            },
            warehouseCtx(),
            scale4(total),
          );
        } else if (action === 1) {
          // Reserve stock (both valid and adversarial over-reservation)
          const lot = pick(rng, state.fulfillment.stock);
          const free4 = scale4(freeQuantity(lot));
          const want4 = rng() < 0.25 ? free4 + BigInt(10000) : BigInt(randInt(rng, 1, Math.max(1, Number(free4 > BigInt(500000) ? BigInt(500000) : free4))));
          execCmd(step, {
            type: 'fulfillment.stock.reserve',
            payload: {
              stockId: lot.id,
              orderId: 'o2',
              lineId: 'l2',
              quantity: Number(want4) / 10000,
              purpose: `预留-${step}`,
            },
          });
        } else if (action === 2) {
          // Release active reservation
          const lotsWithRes = state.fulfillment.stock.filter(s => (s.reservations || []).some(r => !r.releasedAt && !r.shipmentId));
          if (!lotsWithRes.length) continue;
          const lot = pick(rng, lotsWithRes);
          const res = (lot.reservations || []).find(r => !r.releasedAt && !r.shipmentId)!;
          execCmd(step, {
            type: 'fulfillment.stock.release',
            payload: { stockId: lot.id, reservationId: res.id, reason: '释放预留' },
          });
        } else if (action === 3) {
          // Transfer across warehouses
          const lot = pick(rng, state.fulfillment.stock);
          const positions = fulfillmentPositions(lot).filter(p => p.available > 0);
          if (!positions.length) continue;
          const pos = pick(rng, positions);
          const max4 = scale4(Math.min(pos.available, freeQuantity(lot)));
          const want = max4 > BigInt(0) && rng() < 0.8
            ? Number(BigInt(randInt(rng, 1, Number(max4)))) / 10000
            : pick(rng, fracQtys);
          execCmd(step, {
            type: 'fulfillment.stock.transfer',
            payload: {
              stockId: lot.id,
              quantity: want,
              sourceLocation: pos.location,
              toWarehouseId: pick(rng, whIds),
              toLocation: pick(rng, locs),
              carrier: '顺丰冷链',
              note: `调拨-${step}`,
            },
          });
        } else if (action === 4) {
          // Receive in-transit transfer
          const inTransit = (state.fulfillment.stockTransfers || []).filter(t => t.state === 'inTransit');
          if (!inTransit.length) continue;
          const trf = pick(rng, inTransit);
          execCmd(step, {
            type: 'fulfillment.stock.transfer.receive',
            payload: { id: trf.id, note: '到仓清点无误' },
          });
        } else if (action === 5) {
          // Move or issue inventory within warehouse
          const lot = pick(rng, state.fulfillment.stock);
          const positions = fulfillmentPositions(lot).filter(p => p.available > 0);
          if (!positions.length) continue;
          const pos = pick(rng, positions);
          const kind = pick(rng, ['move', 'issue'] as const);
          const max4 = scale4(Math.min(pos.available, freeQuantity(lot)));
          if (max4 <= BigInt(0)) continue;
          const q4 = BigInt(randInt(rng, 1, Number(max4 > BigInt(200000) ? BigInt(200000) : max4)));
          const q = Number(q4) / 10000;
          execCmd(
            step,
            {
              type: 'fulfillment.inventory.move',
              payload: {
                id: lot.id,
                kind,
                quantity: q,
                sourceLocation: pos.location,
                location: kind === 'move' ? pick(rng, locs) : '生产车间发料',
                person: '仓管',
                note: `库存操作-${step}`,
              },
            },
            warehouseCtx(),
            kind === 'issue' ? -q4 : BigInt(0),
          );
        } else if (action === 6) {
          // Submit stock count (gain, loss, or exact match)
          const lot = pick(rng, state.fulfillment.stock);
          const positions = fulfillmentPositions(lot);
          if (!positions.length) continue;
          const pos = pick(rng, positions);
          const delta = pick(rng, [-5, -0.3333, 0, 0.25, 3.3333]);
          const counted = Math.max(0, Number(scale4(pos.available) + scale4(delta)) / 10000);
          execCmd(step, {
            type: 'fulfillment.stock.count',
            payload: {
              lines: [{ stockId: lot.id, location: pos.location, counted }],
              note: `盘点-${step}`,
            },
          });
        } else if (action === 7) {
          // Decide pending stock count (sometimes self-approval attack, usually reviewer approve/reject)
          const pending = (state.fulfillment.stockCounts || []).filter(c => c.state === 'pending');
          if (!pending.length) continue;
          const cnt = pick(rng, pending);
          const isSelfAttack = rng() < 0.2;
          const decision = rng() < 0.75 ? 'approved' : 'rejected';
          const netDiff4 = decision === 'approved'
            ? cnt.lines.reduce((acc, l) => acc + scale4(l.difference), BigInt(0))
            : BigInt(0);
          execCmd(
            step,
            {
              type: 'fulfillment.stock.count.decide',
              payload: { id: cnt.id, decision, note: '盘点复核意见' },
            },
            isSelfAttack ? warehouseCtx() : reviewerCtx(),
            netDiff4,
          );
        } else if (action === 8) {
          // Warehouse shipment issue + immediate or deferred reverse
          const lot = state.fulfillment.stock.find(s => s.orderId === 'o1' && s.lineId === 'l1' && freeQuantity(s) >= 2);
          if (!lot) continue;
          const shp: any = {
            id: `shp-${seed}-${step}`,
            code: `SHP-${step}`,
            state: 'preparing',
            lines: [{ orderId: 'o1', lineId: 'l1', quantity: 1.5, stockId: lot.id }],
            warehouseIssues: [],
          };
          state.fulfillment.shipments.push(shp);
          const beforeSnap = stableJson(state);
          const working = structuredClone(state);
          const workingShp = working.fulfillment.shipments.find(s => s.id === shp.id)!;
          try {
            issueWarehouseShipment(working, workingShp, lot.id, warehouseCtx(), '出运备货出库');
            state = working;
            expectedPhysicalScale4 -= scale4(1.5);
            totalAccepted++;
            assertInventoryInvariants(`seed=${seed} step=${step} warehouseIssue`);
            // 50% immediately reverse warehouse issue to test lossless restoration across split warehouses
            if (rng() < 0.5) {
              const revWorking = structuredClone(state);
              const revShp = revWorking.fulfillment.shipments.find(s => s.id === shp.id)!;
              reverseWarehouseShipmentIssue(revWorking, revShp, lot.id, warehouseCtx(), '出运取消回库');
              state = revWorking;
              expectedPhysicalScale4 += scale4(1.5);
              totalAccepted++;
              assertInventoryInvariants(`seed=${seed} step=${step} warehouseIssue.reverse`);
            }
          } catch (err: any) {
            expect(err?.name).toBe('MistCommandError');
            expect(stableJson(state)).toBe(beforeSnap);
            totalRejected++;
          }
        }
      }
    }

    expect(totalAccepted).toBeGreaterThan(200);
    expect(totalRejected).toBeGreaterThan(30);
  });
});

describe('Phase 2 Track B2: 出口退税一票多报关拆分、进项税上限、核准到账冲回与撤回释放模糊压测', () => {
  it.each(['header', 'items'] as const)('4 组随机种子 × 90 步多票多报关退税演化（%s 模式）：跨票计税额与进项税绝对守恒、零超退、零流水负余', mode => {
    const seeds = [9001, 9002, 9003, 9004];
    let totalAccepted = 0;
    let totalRejected = 0;

    for (const seed of seeds) {
      const rng = mulberry32(seed);
      let seq = 0;
      const baseCtx = (actorId = 'u-fin', actorName = '财务林'): MistContext => ({
        id: () => `p2rb-${seed}-${++seq}`,
        now: '2026-10-20T04:00:00.000Z',
        actorName,
        actorId,
        can: () => true,
      } as unknown as MistContext);

      let state = createMistState(baseCtx(), 'demo');
      state.exportRebate = { rates: [], claims: [] };
      state.payables!.bills = [];

      const order = state.orders.find(o => o.code === 'SO-G-2026-017')!;
      const line = state.orderLines.find(l => l.orderId === order.id)!;
      const templateCustoms = state.fulfillment.customs.find(c => state.fulfillment.shipments.find(s => s.id === c.shipmentId)?.state === 'departed')!;
      const templateShipment = state.fulfillment.shipments.find(s => s.id === templateCustoms.shipmentId)!;

      // Single finished purchase of 500 pcs split across 4 departed shipments/customs (200 + 150 + 100 + 50 = 500)
      const po = { ...state.fulfillment.purchases[0]!, id: 'po-rb', code: 'PC-RB', orderId: order.id, lineId: line.id, kind: 'finished' as const, state: 'approved' as const, quantity: 500 };
      state.fulfillment.purchases = state.fulfillment.purchases.filter(p => p.lineId !== line.id);
      state.fulfillment.purchases.push(po);

      const qtys = [200, 150, 100, 50];
      const customsList: typeof state.fulfillment.customs = [];
      state.fulfillment.shipments = [];
      state.fulfillment.customs = [];

      qtys.forEach((q, idx) => {
        const shpId = `shp-rb-${idx + 1}`;
        const cusId = `cus-rb-${idx + 1}`;
        state.fulfillment.shipments.push({
          ...structuredClone(templateShipment),
          id: shpId,
          code: `SHP-RB-${idx + 1}`,
          state: 'departed',
          departedAt: `2026-10-${String(10 + idx).padStart(2, '0')}T04:00:00.000Z`,
          lines: [{ lineId: line.id, orderId: order.id, quantity: q, factoryConfirmedAt: '2026-10-08' }],
        });
        const cus: any = {
          ...structuredClone(templateCustoms),
          id: cusId,
          code: `DEC-RB-${idx + 1}`,
          declarationNo: `220120260000010${idx + 1}`,
          shipmentId: shpId,
          status: 'cleared',
          clearedAt: `2026-10-${String(10 + idx).padStart(2, '0')}`,
        };
        if (mode === 'items') {
          cus.items = [{ no: 1, hsCode: templateCustoms.hsCode, lineKeys: [`${line.id}:lot-${idx + 1}`] }];
        } else {
          delete cus.items;
        }
        state.fulfillment.customs.push(cus);
        customsList.push(cus);
      });

      state.files.push({ id: 'vat-pdf', name: 'vat.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k/vat', createdAt: '2026-10-10T00:00:00Z' });
      const makeBill = (id: string, invoiceNo: string, amount: number, taxAmount: number, taxRate: string): SupplierBill => ({
        invoiceType: 'vat-special',
        id,
        code: `AP-${id}`,
        supplierId: po.supplierId,
        supplier: po.supplier,
        invoiceNo,
        invoiceDate: '2026-10-09',
        currency: 'CNY',
        amount,
        taxAmount,
        taxRate,
        lines: [{ purchaseId: po.id, purchaseCode: po.code, kind: 'finished', amount }],
        terms: [],
        due: '2026-11-10',
        dueBasis: '月结',
        fileIds: ['vat-pdf'],
        note: '',
        state: 'open',
        registeredAt: '2026-10-10T00:00:00Z',
        registeredBy: '财务林',
      });
      // Odd-cent 13% VAT bill, 13% VAT bill, and low-rate 3% VAT bill (tests inputTaxCap enforcement)
      state.payables!.bills.push(
        makeBill('vb1', 'VAT-001', 113001.13, 13000.13, '13%'),
        makeBill('vb2', 'VAT-002', 56500.07, 6500.07, '13%'),
        makeBill('vb3', 'VAT-003', 10300.00, 300.00, '3%'),
      );

      state.receipts.push(
        { id: 'rec-tax-1', code: 'BR-TAX-1', date: '2026-10-18', payer: '国家金库', amount: 15000, remaining: 15000, currency: 'CNY', ref: '出口退税1', state: 'unmatched' },
        { id: 'rec-tax-2', code: 'BR-TAX-2', date: '2026-10-19', payer: '国家金库', amount: 15000, remaining: 15000, currency: 'CNY', ref: '出口退税2', state: 'unmatched' },
      );

      state = applyMistCommand(
        state,
        { type: 'rebate.rate.save', payload: { hsCode: templateCustoms.hsCode, rate: '13', effectiveFrom: '2020-01-01', basis: '税则库' } },
        baseCtx(),
      ).state;

      const assertRebateInvariants = (label: string) => {
        // 1. Cross-customs bill taxable & inputTaxCap conservation across ALL live claims
        for (const b of state.payables!.bills) {
          const totalTaxable = rebateBillTaxableMinor(b);
          const totalInputTax = mistMoneyMinor(b.taxAmount);
          const used = rebateBillClaimedUsage(state, b.id);
          expect(used.taxableMinor <= totalTaxable, `${label} bill ${b.id} taxable ${used.taxableMinor} <= ${totalTaxable}`).toBe(true);
          expect(used.inputTaxCapMinor <= totalInputTax, `${label} bill ${b.id} inputTax ${used.inputTaxCapMinor} <= ${totalInputTax}`).toBe(true);
        }
        // 2. Per-claim internal totals & receipt caps
        for (const cl of readRebate(state).claims) {
          if (cl.state === 'withdrawn') continue;
          const capSum = cl.lines.reduce((s, l) => s + (l.inputTaxCap !== undefined ? mistMoneyMinor(l.inputTaxCap) : mistMoneyMinor(l.rebate)), 0);
          expect(mistMoneyMinor(cl.expected) <= capSum, `${label} claim ${cl.code} expected <= inputTaxCap`).toBe(true);
          if (cl.approved) {
            expect(mistMoneyMinor(cl.approved.amount) <= capSum, `${label} claim ${cl.code} approved <= inputTaxCap`).toBe(true);
            const recSum = (cl.receipts || []).filter(r => !r.reversed).reduce((s, r) => s + mistMoneyMinor(r.amount), 0);
            expect(recSum <= mistMoneyMinor(cl.approved.amount), `${label} claim ${cl.code} received <= approved`).toBe(true);
          }
        }
        // 3. Receipt remaining conservation
        for (const r of state.receipts.filter(x => x.id.startsWith('rec-tax-'))) {
          const used = rebateReceiptUsedMinor(state, r.id);
          expect(used <= mistMoneyMinor(r.amount), `${label} receipt ${r.code} used <= amount`).toBe(true);
          expect(mistMoneyMinor(r.remaining), `${label} receipt ${r.code} remaining conservation`).toBe(mistMoneyMinor(r.amount) - used);
        }
      };

      const execStep = (step: number, cmd: MistCommand, actorId = 'u-fin', actorName = '财务林') => {
        const beforeSnap = stableJson(state);
        try {
          state = applyMistCommand(state, cmd, baseCtx(actorId, actorName)).state;
          totalAccepted++;
          assertRebateInvariants(`mode=${mode} seed=${seed} step=${step} ${cmd.type}`);
          return true;
        } catch (err: any) {
          expect(err?.name, `mode=${mode} seed=${seed} step=${step} ${cmd.type} unexpected ${err?.stack || err}`).toBe('MistCommandError');
          expect(stableJson(state), `mode=${mode} seed=${seed} step=${step} ${cmd.type} mutated on throw`).toBe(beforeSnap);
          totalRejected++;
          return false;
        }
      };

      const allBillIds = ['vb1', 'vb2', 'vb3'];
      for (let step = 0; step < 90; step++) {
        const action = randInt(rng, 0, 5);
        const liveClaims = readRebate(state).claims.filter(c => c.state !== 'withdrawn');

        if (action === 0 || action === 1) {
          // File a claim on a random customs with 1..3 bills
          const cus = pick(rng, customsList);
          const subset = allBillIds.filter(() => rng() < 0.65);
          const billIds = subset.length ? subset : [pick(rng, allBillIds)];
          execStep(step, {
            type: 'rebate.claim.file',
            payload: {
              customsId: cus.id,
              billIds,
              filedAt: '2026-10-18',
              batchRef: `BATCH-${seed}-${step}`,
              fileIds: ['vat-pdf'],
            },
          });
        } else if (action === 2) {
          // Approve a filed claim (20% adversarial self-approval or over-cap amount)
          const filed = liveClaims.filter(c => c.state === 'filed');
          if (!filed.length) continue;
          const cl = pick(rng, filed);
          const selfAtk = rng() < 0.2;
          const overAtk = rng() < 0.2;
          const amt = overAtk ? cl.expected + 5000 : Math.max(0.01, Math.round(cl.expected * (0.85 + rng() * 0.15) * 100) / 100);
          execStep(
            step,
            {
              type: 'rebate.claim.approve',
              payload: {
                id: cl.id,
                date: '2026-10-19',
                amount: amt,
                ref: `APP-${seed}-${step}`,
                ...(amt !== cl.expected ? { reason: '税局核定微调' } : {}),
              },
            },
            selfAtk ? 'u-fin' : 'u-tax-approver',
            selfAtk ? '财务林' : '税务复核陈',
          );
        } else if (action === 3) {
          // Receive tax refund (partial or full or over-receive attack)
          const approved = liveClaims.filter(c => c.state === 'approved');
          if (!approved.length) continue;
          const cl = pick(rng, approved);
          const received = (cl.receipts || []).filter(r => !r.reversed).reduce((s, r) => s + mistMoneyMinor(r.amount), 0);
          const left = mistMoneyMinor(cl.approved!.amount) - received;
          const rec = pick(rng, state.receipts.filter(r => r.id.startsWith('rec-tax-')));
          const wantCents = rng() < 0.2 ? left + 500 : Math.max(1, Math.min(left, randInt(rng, 1, Math.max(1, left))));
          execStep(step, {
            type: 'rebate.claim.receive',
            payload: { id: cl.id, receiptId: rec.id, amount: wantCents / 100 },
          });
        } else if (action === 4) {
          // Reverse an active rebate receipt
          const withRec = liveClaims.filter(c => (c.receipts || []).some(r => !r.reversed));
          if (!withRec.length) continue;
          const cl = pick(rng, withRec);
          const entry = (cl.receipts || []).find(r => !r.reversed)!;
          execStep(step, {
            type: 'rebate.claim.reverseReceipt',
            payload: { id: cl.id, entryId: entry.id, reason: '银行退票冲回' },
          });
        } else if (action === 5) {
          // Withdraw a filed/approved claim to test bill quota release & re-filing
          const withdrawable = liveClaims.filter(c => c.state === 'filed' || c.state === 'approved');
          if (!withdrawable.length) continue;
          const cl = pick(rng, withdrawable);
          execStep(step, {
            type: 'rebate.claim.withdraw',
            payload: { id: cl.id, reason: '重新配单撤回' },
          });
        }
      }
    }

    expect(totalAccepted).toBeGreaterThan(80);
    expect(totalRejected).toBeGreaterThan(20);
  });
});
