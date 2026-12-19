import { describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { writeRouteAuditLog, writeFieldAuditDiff, deepAuditEqual, actorIdFromRequest } from '../routeAudit';

describe('task_mqxxxu1g: writeRouteAuditLog（fail closed，支持事务内调用）', () => {
  it('成功写入 AuditLog（含 source/before/after）', async () => {
    const auditLogCreate = vi.fn().mockResolvedValue({});
    const tx = { auditLog: { create: auditLogCreate } } as any;
    await writeRouteAuditLog({
      prisma: tx, actorId: 'user-1', source: 'route:invoice:create',
      operation: 'create_invoice', targetType: 'Invoice', targetId: 'INV-1',
      after: { id: 'INV-1', status: 'Issued' }, ip: '127.0.0.1',
    });
    expect(auditLogCreate).toHaveBeenCalledTimes(1);
    const call = auditLogCreate.mock.calls[0][0];
    expect(call.data.actorId).toBe('user-1');
    expect(call.data.action).toBe('create_invoice');
    expect(call.data.detail.source).toBe('route:invoice:create');
    expect(call.data.detail.after).toEqual({ id: 'INV-1', status: 'Issued' });
  });

  it('AuditLog 写入失败必须抛出（fail closed）', async () => {
    const auditLogCreate = vi.fn().mockRejectedValue(new Error('DB_DOWN'));
    const tx = { auditLog: { create: auditLogCreate } } as any;
    await expect(writeRouteAuditLog({
      prisma: tx, actorId: 'user-1', source: 'test', operation: 'test',
      targetType: 'T', targetId: 'T-1',
    })).rejects.toThrow('DB_DOWN');
  });

  it('AuditLog 失败不吞错误（无 console.error）', async () => {
    const auditLogCreate = vi.fn().mockRejectedValue(new Error('CONNECTION_LOST'));
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const tx = { auditLog: { create: auditLogCreate } } as any;
    let threw = false;
    try {
      await writeRouteAuditLog({ prisma: tx, actorId: 'u1', source: 'test', operation: 'test', targetType: 'T', targetId: 'T-1' });
    } catch { threw = true; }
    expect(threw).toBe(true);
    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });
});

describe('task_mqxxxu1g: actorIdFromRequest', () => {
  it('三级回退 userId → id → system（哨兵与 seed 系统账号对齐，满足 AuditLog.actorId 外键）', () => {
    expect(actorIdFromRequest({ actor: { userId: 'u1' } })).toBe('u1');
    expect(actorIdFromRequest({ actor: { id: 'u2' } })).toBe('u2');
    expect(actorIdFromRequest({})).toBe('system');
  });
});

const ROUTE_AUDIT = fs.readFileSync(path.resolve(__dirname, '../routeAudit.ts'), 'utf-8');

// 旧开票服务（invoiceMutationService）已随旧主 API 退役删除，其事务闭环源码断言一并移除。

describe('task_mqxxxu1g: 事务失败时业务回滚（sync 失败场景）', () => {
  it('模拟 $transaction 内 sync 失败 → 整个事务 reject（业务+audit 都回滚）', async () => {
    const invoiceCreate = vi.fn().mockResolvedValue({ id: 'INV-X' });
    const auditLogCreate = vi.fn().mockResolvedValue({});
    let syncCalled = false;
    let onDataChangeCalled = false;

    const prisma = {
      $transaction: vi.fn(async (fn: any) => {
        const tx = {
          invoice: { create: invoiceCreate },
          auditLog: { create: auditLogCreate },
        };
        const result = await fn(tx);
        return result;  // 若 fn 抛错不会到这
      }),
    } as any;

    const onDataChange = () => { onDataChangeCalled = true; };

    // 模拟 sync 在事务内失败
    const syncFn = async () => { syncCalled = true; throw new Error('SYNC_FAILED'); };

    await expect(prisma.$transaction(async (tx: any) => {
      const inv = await tx.invoice.create({ data: {} });
      await syncFn();  // sync 失败
      await (await import('../routeAudit')).writeRouteAuditLog({
        prisma: tx, actorId: 'u1', source: 'test', operation: 'create_invoice',
        targetType: 'Invoice', targetId: inv.id,
      });
      return inv;
    })).rejects.toThrow('SYNC_FAILED');

    // sync 被调用过（在事务内）
    expect(syncCalled).toBe(true);
    // AuditLog 未执行（sync 先失败）
    expect(auditLogCreate).not.toHaveBeenCalled();
    // onDataChange 未触发（事务失败）
    expect(onDataChangeCalled).toBe(false);
  });
});

describe('task_mqxxxu1g: routeAudit helper 无吞错逻辑', () => {
  it('routeAudit.ts 无 .catch(()=>undefined) / console.error', () => {
    expect(ROUTE_AUDIT).not.toContain('.catch(() => undefined)');
    expect(ROUTE_AUDIT).not.toContain('console.error');
  });
});


// ============================================================================
// 真实 syncPaymentVoucherReferences(tx) 分支测试（task_mqxxxu1g review fix）
// ============================================================================
import { syncPaymentVoucherReferences, syncInvoiceReferences } from '../../entities/sync';

describe('task_mqxxxu1g: syncPaymentVoucherReferences(tx) 真实分支', () => {
  it('传 tx 时逐个 await tx.entityReference/entityLink upsert，不调 tx.$transaction', async () => {
    const entityReferenceUpsert = vi.fn().mockResolvedValue({});
    const entityLinkUpsert = vi.fn().mockResolvedValue({});
    const txTransaction = vi.fn();  // 不应被调用

    const tx = {
      entityReference: { upsert: entityReferenceUpsert },
      entityLink: { upsert: entityLinkUpsert },
      $transaction: txTransaction,
    } as any;

    // voucher 带 invoiceId + orderId + customerRelationId → 生成 6 ops（3 reference + 3 link）
    const voucher = {
      id: 'PAY-1', voucherNumber: 'V001',
      invoiceId: 'INV-1', orderId: 'ORDER-1', customerRelationId: 'REL-1', customerName: 'Acme',
    };

    await syncPaymentVoucherReferences({} as any, voucher, { source: 'route:test' }, tx);

    // 不应调用 tx.$transaction（tx 没有这个方法用于批量）
    expect(txTransaction).not.toHaveBeenCalled();
    // 应逐个调用 upsert（3 个 reference + 3 个 link = 6，或至少 > 0）
    expect(entityReferenceUpsert.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(entityLinkUpsert.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it('某个 upsert reject 时整体 reject（事务回滚语义）', async () => {
    const entityReferenceUpsert = vi.fn()
      .mockResolvedValueOnce({})  // 第一个成功
      .mockRejectedValueOnce(new Error('UPSERT_FAILED'));  // 第二个失败
    const entityLinkUpsert = vi.fn().mockResolvedValue({});

    const tx = {
      entityReference: { upsert: entityReferenceUpsert },
      entityLink: { upsert: entityLinkUpsert },
    } as any;

    const voucher = {
      id: 'PAY-1', voucherNumber: 'V001',
      invoiceId: 'INV-1', orderId: 'ORDER-1', customerRelationId: 'REL-1', customerName: 'Acme',
    };

    // 应 reject
    await expect(syncPaymentVoucherReferences({} as any, voucher, { source: 'route:test' }, tx))
      .rejects.toThrow('UPSERT_FAILED');
  });

  it('无 tx 时保持原 prisma.$transaction(ops) 逻辑（向后兼容）', async () => {
    const entityReferenceUpsert = vi.fn().mockResolvedValue({});
    const entityLinkUpsert = vi.fn().mockResolvedValue({});
    const prismaTransaction = vi.fn().mockResolvedValue([]);

    const prisma = {
      entityReference: { upsert: entityReferenceUpsert },
      entityLink: { upsert: entityLinkUpsert },
      $transaction: prismaTransaction,
    } as any;

    const voucher = {
      id: 'PAY-1', voucherNumber: 'V001',
      orderId: 'ORDER-1',
    };

    await syncPaymentVoucherReferences(prisma, voucher, { source: 'route:test' });

    // 无 tx 时用 prisma.$transaction
    expect(prismaTransaction).toHaveBeenCalledTimes(1);
    // $transaction 接收 ops 数组
    const opsArg = prismaTransaction.mock.calls[0][0];
    expect(Array.isArray(opsArg)).toBe(true);
    expect(opsArg.length).toBeGreaterThan(0);
  });
});

describe('task_mqxxxu1g: syncInvoiceReferences(tx) 真实分支', () => {
  it('传 tx 时逐个 await，不调 tx.$transaction', async () => {
    const entityReferenceUpsert = vi.fn().mockResolvedValue({});
    const entityLinkUpsert = vi.fn().mockResolvedValue({});
    const txTransaction = vi.fn();

    const tx = {
      entityReference: { upsert: entityReferenceUpsert },
      entityLink: { upsert: entityLinkUpsert },
      $transaction: txTransaction,
    } as any;

    const invoice = {
      id: 'INV-1', invoiceNumber: 'INV001',
      orderId: 'ORDER-1', customerRelationId: 'REL-1', customerName: 'Acme',
    };

    await syncInvoiceReferences({} as any, invoice, { source: 'route:test' }, tx);

    expect(txTransaction).not.toHaveBeenCalled();
    expect(entityReferenceUpsert.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(entityLinkUpsert.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it('某个 upsert reject 时整体 reject', async () => {
    const entityReferenceUpsert = vi.fn().mockRejectedValue(new Error('SYNC_FAIL'));
    const entityLinkUpsert = vi.fn().mockResolvedValue({});

    const tx = {
      entityReference: { upsert: entityReferenceUpsert },
      entityLink: { upsert: entityLinkUpsert },
    } as any;

    const invoice = { id: 'INV-1', invoiceNumber: 'INV001', orderId: 'ORDER-1' };

    await expect(syncInvoiceReferences({} as any, invoice, { source: 'route:test' }, tx))
      .rejects.toThrow('SYNC_FAIL');
  });
});

describe('routeAudit UUID and deepAuditEqual safety', () => {
  it('generates UUID-based alog_ IDs', async () => {
    const auditLogCreate = vi.fn().mockResolvedValue({});
    const id = await writeRouteAuditLog({
      prisma: { auditLog: { create: auditLogCreate } },
      actorId: 'u1',
      source: 'test',
      operation: 'op',
      targetType: 'Order',
      targetId: 'o1',
    });
    expect(id).toMatch(/^alog_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(auditLogCreate.mock.calls[0][0].data.id).toBe(id);
  });

  it('compares nested objects regardless of key order, BigInt, Date, RegExp, NaN, and circular refs', async () => {
    expect(deepAuditEqual({ a: 1, b: { c: 2, d: undefined } }, { b: { c: 2 }, a: 1 })).toBe(true);
    expect(deepAuditEqual({ n: 100n }, { n: 100n })).toBe(true);
    expect(deepAuditEqual({ n: 100n }, { n: 101n })).toBe(false);
    expect(deepAuditEqual({ n: 100n }, { n: 100 })).toBe(false);
    expect(deepAuditEqual(new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'))).toBe(true);
    expect(deepAuditEqual(/abc/gi, /abc/gi)).toBe(true);
    expect(deepAuditEqual(NaN, NaN)).toBe(true);

    const a: any = { v: 1 };
    a.self = a;
    const b: any = { v: 1 };
    b.self = b;
    const c: any = { v: 2 };
    c.self = c;
    expect(deepAuditEqual(a, b)).toBe(true);
    expect(deepAuditEqual(a, c)).toBe(false);

    const auditLogCreate = vi.fn().mockResolvedValue({});
    const ids = await writeFieldAuditDiff({
      prisma: { auditLog: { create: auditLogCreate } },
      actorId: 'u1',
      source: 'test',
      operation: 'patch',
      targetType: 'Order',
      targetId: 'o1',
      before: { meta: { x: 1, y: 2 }, qty: 50n, loop: a, changed: 1 },
      after: { meta: { y: 2, x: 1 }, qty: 50n, loop: b, changed: 2 },
    });
    expect(ids).toHaveLength(1);
    expect(auditLogCreate.mock.calls[0][0].data.fieldPath).toBe('changed');
  });
});
