import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MistRepository } from './repository';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';
import { mistBusinessDate } from '../shared/mistBusinessClock';
import { applyMistCommand, createMistState, getMistReviewTasks, mistCommandPermission, mistMoneyMinor, normalizeMistState, type MistContext } from '../shared/mistWorkspace';
import { freeQuantity } from '../shared/mistFulfillment';
import { stockAgeDays } from '../shared/mistStockOperations';
import { monthlyVouchers } from '../shared/mistVoucherExport';
import { assertClosedPeriodsUntouched } from '../shared/mistPeriodClose';

function makeCtx(now: string, seqRef: { n: number }): MistContext {
  return {
    id: () => `p2tz-${++seqRef.n}`,
    now,
    actorName: '财务林',
    actorId: 'u-fin',
    can: () => true,
    authority: { orderReviewerIds: { garment: ['u-boss'], fabric: ['u-boss'] } },
  } as unknown as MistContext;
}

describe('Phase 2 Track C1: 跨时区边界（UTC 15:59:59Z vs 16:00:00Z / 北京时间零点跨月）全账务与库存口径一致性', () => {
  it('UTC 2026-10-31T15:59:59.999Z（北京 10-31 23:59:59）与 16:00:00.000Z（北京 11-01 00:00:00）全模块业务日、月结锁、汇率与库龄严格一致', () => {
    const beforeMidnightUtc = '2026-10-31T15:59:59.999Z';
    const atBeijingNov1Utc = '2026-10-31T16:00:00.000Z';
    const lateUtcStillOct31 = '2026-10-31T23:59:59.000Z';

    expect(mistBusinessDate(beforeMidnightUtc)).toBe('2026-10-31');
    expect(mistBusinessDate(atBeijingNov1Utc)).toBe('2026-11-01');
    expect(mistBusinessDate(lateUtcStillOct31)).toBe('2026-11-01');

    // 库龄跨北京时间零点精确 +1 天
    expect(stockAgeDays({ createdAt: '2026-10-31T15:59:59.999Z' }, beforeMidnightUtc)).toBe(0);
    expect(stockAgeDays({ createdAt: '2026-10-31T15:59:59.999Z' }, atBeijingNov1Utc)).toBe(1);

    const seq = { n: 0 };
    let state = createMistState(makeCtx('2026-10-15T04:00:00.000Z', seq), 'demo');
    for (const inv of state.invoices.filter(i => i.financeStatus === 'pending' && !i.voidedAt)) {
      state = applyMistCommand(state, { type: 'finance.receivable.confirm', payload: { invoiceId: inv.id, note: '确认' } }, makeCtx('2026-10-15T04:00:00.000Z', seq)).state;
    }

    // 1. 在 UTC 15:59:59Z（北京仍是 10-31）：
    //    - 导入 2026-11-01 到账应被视为未来日期拒绝；
    //    - 登记 2026-11 月末汇率应被视为未来月份拒绝；
    //    - 结账 2026-10 应被拒绝（10月尚未结束）。
    expect(() =>
      applyMistCommand(state, {
        type: 'finance.importReceipts',
        payload: { receipts: [{ date: '2026-11-01', payer: 'Test', amount: 100, currency: 'USD', ref: 'TZ-1' }] },
      }, makeCtx(beforeMidnightUtc, seq)),
    ).toThrow(/晚于今天/);

    expect(() =>
      applyMistCommand(state, {
        type: 'fxrate.period.save',
        payload: { month: '2026-11', currency: 'USD', rate: '7.2000', source: '测试' },
      }, makeCtx(beforeMidnightUtc, seq)),
    ).toThrow(/未来月份/);

    expect(() =>
      applyMistCommand(state, {
        type: 'finance.period.close',
        payload: { month: '2026-10', note: '提前结十月' },
      }, makeCtx(beforeMidnightUtc, seq)),
    ).toThrow();

    // 2. 1 毫秒后进入 UTC 16:00:00.000Z（北京时间 2026-11-01 00:00:00，UTC 仍是 10-31！）：
    //    - 允许导入 2026-11-01 到账（且拒绝 2026-11-02）；
    //    - 允许对 2026-10 结账；
    //    - 结账 2026-10 后，在 16:00:00Z 核销 2026-11-01 到账到 2026-10 的应收发票，核销归属 2026-11 月，绝不误触发 2026-10 结账锁！
    state = applyMistCommand(state, {
      type: 'finance.importReceipts',
      payload: { receipts: [{ date: '2026-11-01', payer: state.invoices[0]!.customer, amount: 500, currency: state.invoices[0]!.currency, ref: 'TZ-NOV1' }] },
    }, makeCtx(atBeijingNov1Utc, seq)).state;

    expect(() =>
      applyMistCommand(state, {
        type: 'finance.importReceipts',
        payload: { receipts: [{ date: '2026-11-02', payer: 'Test', amount: 100, currency: 'USD', ref: 'TZ-NOV2' }] },
      }, makeCtx(atBeijingNov1Utc, seq)),
    ).toThrow(/晚于今天/);

    state = applyMistCommand(state, {
      type: 'finance.period.close',
      payload: { month: '2026-10', note: '北京时间11月1日零点结十月账' },
    }, makeCtx(atBeijingNov1Utc, seq)).state;

    const openInv = state.invoices.find(i => !i.voidedAt && i.financeStatus !== 'pending' && i.financeStatus !== 'rejected' && i.open > 0)!;
    const novRec = state.receipts.find(r => r.ref === 'TZ-NOV1')!;
    const beforeReconcile = structuredClone(state);
    const afterReconcile = applyMistCommand(state, {
      type: 'finance.reconcile',
      payload: {
        receiptId: novRec.id,
        invoiceId: openInv.id,
        amount: Math.min(100, openInv.open),
        payerBasis: '跨时区零点核销',
        ...(openInv.currency !== novRec.currency ? { rate: '1.0000', rateBasis: '同价' } : {}),
      },
    }, makeCtx(atBeijingNov1Utc, seq)).state;

    // 2026-10 月结凭证账簿不受 16:00Z 核销污染，核销凭证准确归入 2026-11
    expect(() => assertClosedPeriodsUntouched(beforeReconcile, afterReconcile)).not.toThrow();
    const octBefore = monthlyVouchers(beforeReconcile, '2026-10');
    const octAfter = monthlyVouchers(afterReconcile, '2026-10');
    expect(octAfter).toEqual(octBefore);
    const novVouchers = monthlyVouchers(afterReconcile, '2026-11');
    expect(novVouchers.some(v => v.source === openInv.code || v.summary.includes(openInv.code))).toBe(true);
  });
});

describe('Phase 2 Track C2: MistRepository 高并发幂等重放、负载篡改与乐观锁资金/库存竞争守卫', () => {
  async function setupRepo() {
    const dir = await mkdtemp(path.join(tmpdir(), 'p2-conc-'));
    const db = new MemoryMistDatabase();
    const auth = testAuthority();
    const fullPerms = [
      'products:write', 'orders:write', 'orders:read', 'finance:write', 'vouchers:write',
      'invoices:reconcile', 'invoices:write', 'inventory:write', 'inventory:read',
    ];
    auth.users.set('owner', { active: true, permissions: fullPerms });
    auth.users.set('other', { active: true, permissions: fullPerms });
    db.accounts.set('other', { id: 'other', displayName: '同事乙', status: 'active', deletedAt: null });
    const contract = { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState };
    const repo = new MistRepository(db as any, contract as any, new MistPrivateFiles(dir), auth.authorize);
    const owner = { ...testActor('owner'), permissions: fullPerms };
    const other = { ...testActor('other'), permissions: fullPerms };
    const cleanup = () => rm(dir, { recursive: true, force: true });
    return { db, repo, owner, other, cleanup };
  }

  it('12 路并发相同 requestId 重放只执行 1 次零重复入账；同 requestId 改负载或换人立即 409 REQUEST_CONFLICT', async () => {
    const { db, repo, owner, other, cleanup } = await setupRepo();
    try {
      const ws = await repo.create(owner, { name: 'P2-Idem', seed: 'demo' });
      // Authorize 'other' as a workspace member so cross-actor replay tests REQUEST_CONFLICT (not 404)
      const row = db.workspaces.get(ws.id)!;
      row.state.memberIds = [...(row.state.memberIds || []), 'other'];
      const rev = ws.revision;
      const beforeReceipts = ws.state.receipts.length;

      const sharedReqId = randomUUID();
      const cmd = {
        type: 'finance.importReceipts' as const,
        payload: {
          receipts: [{ date: '2026-10-08', payer: 'Concurrent Corp', amount: 1234.56, currency: 'USD', ref: 'CONC-IDEM-1' }],
        },
      };

      const settled = await Promise.all(
        Array.from({ length: 12 }, () =>
          repo.execute(owner, ws.id, { requestId: sharedReqId, expectedRevision: rev, command: cmd }),
        ),
      );
      expect(settled.filter(r => !r.replayed).length).toBe(1);
      expect(settled.filter(r => r.replayed).length).toBe(11);
      expect(new Set(settled.map(r => r.receipt.revision)).size).toBe(1);

      const after = await repo.get(owner, ws.id);
      expect(after.state.receipts.length).toBe(beforeReceipts + 1);

      await expect(
        repo.execute(owner, ws.id, {
          requestId: sharedReqId,
          expectedRevision: rev,
          command: {
            type: 'finance.importReceipts',
            payload: {
              receipts: [{ date: '2026-10-08', payer: 'Concurrent Corp', amount: 9999.99, currency: 'USD', ref: 'CONC-IDEM-1' }],
            },
          },
        }),
      ).rejects.toMatchObject({ code: 'REQUEST_CONFLICT', status: 409 });

      await expect(
        repo.execute(other, ws.id, { requestId: sharedReqId, expectedRevision: rev, command: cmd }),
      ).rejects.toMatchObject({ code: 'REQUEST_CONFLICT', status: 409 });
    } finally {
      await cleanup();
    }
  });

  it('高并发同一笔 1000 USD 到账被 6 路不同请求同时核销到多张发票：最多 1 路成功，余额永不超扣', async () => {
    const { repo, owner, cleanup } = await setupRepo();
    try {
      let ws = await repo.create(owner, { name: 'P2-FinRace', seed: 'demo' });

      for (const inv of ws.state.invoices.filter(i => i.financeStatus === 'pending' && !i.voidedAt)) {
        ws = (await repo.execute(owner, ws.id, {
          requestId: randomUUID(),
          expectedRevision: ws.revision,
          command: { type: 'finance.receivable.confirm', payload: { invoiceId: inv.id, note: '确认' } },
        })).workspace;
      }
      const openUsdInvs = ws.state.invoices.filter(i => !i.voidedAt && i.financeStatus !== 'pending' && i.financeStatus !== 'rejected' && i.currency === 'USD' && i.open >= 1000);
      expect(openUsdInvs.length).toBeGreaterThanOrEqual(1);

      const imp = await repo.execute(owner, ws.id, {
        requestId: randomUUID(),
        expectedRevision: ws.revision,
        command: {
          type: 'finance.importReceipts',
          payload: { receipts: [{ date: '2026-10-08', payer: openUsdInvs[0]!.customer, amount: 1000, currency: 'USD', ref: 'RACE-1000' }] },
        },
      });
      ws = imp.workspace;
      const raceRec = ws.state.receipts.find(r => r.ref === 'RACE-1000')!;

      const results = await Promise.allSettled(
        Array.from({ length: 6 }, (_, idx) =>
          repo.execute(owner, ws.id, {
            requestId: randomUUID(),
            expectedRevision: ws.revision,
            command: {
              type: 'finance.reconcile',
              payload: {
                receiptId: raceRec.id,
                invoiceId: openUsdInvs[idx % openUsdInvs.length]!.id,
                amount: 1000,
                payerBasis: '并发竞争核销测试',
              },
            },
          }),
        ),
      );
      expect(results.filter(r => r.status === 'fulfilled').length).toBe(1);
      expect(results.filter(r => r.status === 'rejected').length).toBe(5);

      const finalWs = await repo.get(owner, ws.id);
      const finalRec = finalWs.state.receipts.find(r => r.id === raceRec.id)!;
      const totalAllocMinor = finalWs.state.allocations
        .filter(a => a.receiptId === raceRec.id)
        .reduce((s, a) => s + mistMoneyMinor(a.amount), 0);
      expect(totalAllocMinor).toBe(100000);
      expect(mistMoneyMinor(finalRec.remaining)).toBe(0);
    } finally {
      await cleanup();
    }
  });

  it('高并发同一库存批次（100 米）被 6 路请求同时抢占预留 60 米：最多 1 路成功，绝不超卖', async () => {
    const { repo, owner, cleanup } = await setupRepo();
    try {
      let ws = await repo.create(owner, { name: 'P2-InvRace', seed: 'demo' });
      const order = ws.state.orders.find(o => o.governance?.status === 'approved' || !o.governance)!;
      const line = ws.state.orderLines.find(l => l.orderId === order.id)!;
      const wh = ws.state.fulfillment.warehouses.find(w => w.active)!;

      const recRes = await repo.execute(owner, ws.id, {
        requestId: randomUUID(),
        expectedRevision: ws.revision,
        command: {
          type: 'fulfillment.stock.receiveOther',
          payload: {
            orderId: order.id,
            lineId: line.id,
            reason: 'other',
            source: 'RACE-SRC',
            name: '并发抢占测试面料',
            unit: '米',
            quantity: 100,
            warehouseId: wh.id,
            location: 'R-01',
            evidence: '竞态压测入库',
          },
        },
      });
      ws = recRes.workspace;
      const stockId = (recRes.receipt.result as any).id as string;

      const results = await Promise.allSettled(
        Array.from({ length: 6 }, (_, idx) =>
          repo.execute(owner, ws.id, {
            requestId: randomUUID(),
            expectedRevision: ws.revision,
            command: {
              type: 'fulfillment.stock.reserve',
              payload: {
                stockId,
                orderId: order.id,
                lineId: line.id,
                quantity: 60,
                purpose: `并发抢占-${idx}`,
              },
            },
          }),
        ),
      );
      expect(results.filter(r => r.status === 'fulfilled').length).toBe(1);
      expect(results.filter(r => r.status === 'rejected').length).toBe(5);

      const finalWs = await repo.get(owner, ws.id);
      const lot = finalWs.state.fulfillment.stock.find(s => s.id === stockId)!;
      expect(freeQuantity(lot)).toBe(40);
      expect((lot.reservations || []).filter(r => !r.releasedAt)).toHaveLength(1);
    } finally {
      await cleanup();
    }
  });

  it('不相关并发命令（待办保存 + 财务付款）基于同一 expectedRevision 并发执行：安全自动合并无丢写', async () => {
    const { repo, owner, cleanup } = await setupRepo();
    try {
      const ws = await repo.create(owner, { name: 'P2-DisjointRebase', seed: 'demo' });
      const baseRev = ws.revision;
      const [taskRes, payRes] = await Promise.all([
        repo.execute(owner, ws.id, {
          requestId: randomUUID(),
          expectedRevision: baseRev,
          command: { type: 'task.save', payload: { title: '并发任务A', due: '2026-10-20', note: '互不干扰' } },
        }),
        repo.execute(owner, ws.id, {
          requestId: randomUUID(),
          expectedRevision: baseRev,
          command: { type: 'finance.payment.save', payload: { date: '2026-10-08', payee: '并发收款方', amount: 88.88, currency: 'CNY', ref: 'DISJOINT-1' } },
        }),
      ]);
      expect(taskRes.receipt.revision).not.toBe(payRes.receipt.revision);
      const finalWs = await repo.get(owner, ws.id);
      expect(finalWs.state.tasks.some(t => t.title === '并发任务A')).toBe(true);
      expect(finalWs.state.payments.some(p => p.ref === 'DISJOINT-1')).toBe(true);
    } finally {
      await cleanup();
    }
  });
});
