import { describe, expect, it } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { createMistState } from '../shared/mistWorkspace';
import { agentGet, agentQuery } from './agentRead';
import { projectState } from './access';

function actorWith(permissions: string[]): TokenPayload {
  return {
    userId: 'user-w44',
    username: 'finance-reader',
    displayName: '财务核对',
    role: 'finance',
    permissions: permissions as any,
    tenantId: 'tenant-1',
  };
}

function emptyState() {
  return createMistState(
    { id: () => 'id-w44', now: '2026-12-13T00:00:00Z', actorId: 'user-w44', actorName: '财务核对' },
    'empty',
  );
}

describe('w44 agentRead invoice balance alignment with mistWorkspace recalculate', () => {
  it('breaks down allocations, credit applications, bank charges, and writeoffs in integer cents for both bambook_get and bambook_query', () => {
    const state = emptyState();
    (state.invoices as any[]).push({
      id: 'inv-full',
      code: 'CI-2026-0101',
      orderId: 'ord-1',
      order: 'SO-2026-0101',
      customer: 'Nordic Apparel',
      due: '2027-01-15',
      amount: 1000.55,
      // 故意省略 open，验证回退计算严格按整数分扣除全部四项
      currency: 'USD',
      financeStatus: 'confirmed',
      bankCharges: [
        { id: 'bc-1', receiptId: 'rec-1', amount: 25.1, currency: 'USD', reason: '中间行扣费', at: '2026-12-10T00:00:00Z', actor: '财务' },
        { id: 'bc-rev', receiptId: 'rec-1', amount: 10, currency: 'USD', reason: '已冲回扣费', at: '2026-12-10T01:00:00Z', actor: '财务', reversed: { at: '2026-12-10T02:00:00Z', actor: '财务', reason: '误录' } },
      ],
      writeoffs: [
        { id: 'wo-1', kind: 'difference', amount: 15.2, currency: 'USD', reason: '尾差核销', at: '2026-12-11T00:00:00Z', actor: '财务' },
        { id: 'wo-rev', kind: 'badDebt', amount: 30, currency: 'USD', reason: '已冲回核销', at: '2026-12-11T01:00:00Z', actor: '财务', reversed: { at: '2026-12-11T02:00:00Z', actor: '财务', reason: '撤销' } },
      ],
    });
    (state.allocations as any[]).push(
      { id: 'al-1', receiptId: 'rec-1', invoiceId: 'inv-full', amount: 400.1, currency: 'USD', createdAt: '2026-12-10T00:00:00Z', actor: '财务' },
      { id: 'al-2', receiptId: 'rec-2', invoiceId: 'inv-full', amount: 100.05, currency: 'USD', createdAt: '2026-12-10T00:00:00Z', actor: '财务' },
    );
    (state.platform.creditApplications as any[]).push(
      { id: 'ca-1', creditNoteId: 'cn-1', invoiceId: 'inv-full', amount: 120.1, currency: 'USD', at: '2026-12-10T00:00:00Z', actor: '财务' },
      // 关联已冲回付款的贷项应用不应计入
      { id: 'ca-reversed-pay', creditNoteId: 'cn-2', invoiceId: 'inv-full', paymentId: 'pay-rev-1', amount: 50, currency: 'USD', at: '2026-12-10T00:00:00Z', actor: '财务' },
    );
    (state as any).financeReversals = [{ id: 'rev-pay-1', kind: 'payment', targetId: 'pay-rev-1', at: '2026-12-10T05:00:00Z', actor: '财务', reason: '冲回' }];

    const actor = actorWith(['invoices:read']);
    // 1000.55 - 500.15 (allocated) - 120.10 (credited) - 25.10 (bankCharges) - 15.20 (writtenOff) = 340.00
    const expectedBalance = {
      amount: 1000.55,
      allocated: 500.15,
      credited: 120.1,
      bankCharges: 25.1,
      writtenOff: 15.2,
      open: 340,
      financeStatus: 'confirmed',
      voided: false,
    };

    const detail = agentGet(state, actor, 'invoice', 'inv-full');
    expect(detail.balance).toEqual(expectedBalance);
    expect(detail.data).not.toHaveProperty('balance');

    const queried = agentQuery(state, actor, { type: 'invoice', q: 'CI-2026-0101' });
    expect(queried.results).toHaveLength(1);
    expect(queried.results[0].summary).toMatchObject({
      code: 'CI-2026-0101',
      amount: 1000.55,
      allocated: 500.15,
      credited: 120.1,
      bankCharges: 25.1,
      writtenOff: 15.2,
      open: 340,
      financeStatus: 'confirmed',
      voided: false,
    });

    // 确保输出中 0 内部英文权限码泄露
    const serialized = JSON.stringify({ detail, queried });
    expect(serialized).not.toMatch(/[a-z]+:(read|write|approve|handle)/);
  });

  it('reports open=0 with explicit financeStatus=pending and voided=false for pending invoices (never misleads as paid)', () => {
    const state = emptyState();
    (state.invoices as any[]).push({
      id: 'inv-pending',
      code: 'CI-2026-0102',
      orderId: 'ord-2',
      order: 'SO-2026-0102',
      customer: 'Acme',
      due: '2027-02-01',
      amount: 5000,
      // 即使未设 open，待财务确认应收在工作区真源中 open 恒为 0
      currency: 'USD',
      financeStatus: 'pending',
    });

    const actor = actorWith(['invoices:read']);
    const expected = {
      amount: 5000,
      allocated: 0,
      credited: 0,
      bankCharges: 0,
      writtenOff: 0,
      open: 0,
      financeStatus: 'pending',
      voided: false,
    };

    const detail = agentGet(state, actor, 'invoice', 'inv-pending');
    expect(detail.balance).toEqual(expected);

    const queried = agentQuery(state, actor, { type: 'invoice', q: 'CI-2026-0102' });
    expect(queried.results).toHaveLength(1);
    expect(queried.results[0].summary).toMatchObject({
      allocated: 0,
      credited: 0,
      bankCharges: 0,
      writtenOff: 0,
      open: 0,
      financeStatus: 'pending',
      voided: false,
    });
  });

  it('reports open=0 and voided=true for voided and rejected invoices even if open is absent or stale', () => {
    const state = emptyState();
    (state.invoices as any[]).push(
      {
        id: 'inv-void',
        code: 'CI-2026-0103',
        orderId: 'ord-3',
        order: 'SO-2026-0103',
        customer: 'Acme',
        due: '2027-02-01',
        amount: 8800,
        open: 8800, // 模拟未重算的脏 open，仍应与真源一致返回 0
        currency: 'USD',
        voidedAt: '2026-12-12T10:00:00Z',
        voidReason: '作废重开',
      },
      {
        id: 'inv-rejected',
        code: 'CI-2026-0104',
        orderId: 'ord-4',
        order: 'SO-2026-0104',
        customer: 'Acme',
        due: '2027-02-01',
        amount: 3200,
        currency: 'USD',
        financeStatus: 'rejected',
        voidedAt: '2026-12-12T11:00:00Z',
        financeRejectReason: '金额有误',
      },
    );

    const actor = actorWith(['invoices:read']);

    const voidDetail = agentGet(state, actor, 'invoice', 'inv-void');
    expect(voidDetail.balance).toEqual({
      amount: 8800,
      allocated: 0,
      credited: 0,
      bankCharges: 0,
      writtenOff: 0,
      open: 0,
      financeStatus: 'confirmed',
      voided: true,
    });

    const voidQuery = agentQuery(state, actor, { type: 'invoice', q: 'CI-2026-0103' });
    expect(voidQuery.results[0].summary).toMatchObject({
      open: 0,
      financeStatus: 'confirmed',
      voided: true,
    });

    const rejectedDetail = agentGet(state, actor, 'invoice', 'inv-rejected');
    expect(rejectedDetail.balance).toEqual({
      amount: 3200,
      allocated: 0,
      credited: 0,
      bankCharges: 0,
      writtenOff: 0,
      open: 0,
      financeStatus: 'rejected',
      voided: true,
    });

    const rejectedQuery = agentQuery(state, actor, { type: 'invoice', q: 'CI-2026-0104' });
    expect(rejectedQuery.results[0].summary).toMatchObject({
      open: 0,
      financeStatus: 'rejected',
      voided: true,
    });
  });

  it('clamps fallback open at 0 when deductions exceed face amount and preserves zero permission-code leakage on forbidden read', () => {
    const state = emptyState();
    (state.invoices as any[]).push({
      id: 'inv-over',
      code: 'CI-2026-0105',
      orderId: 'ord-5',
      order: 'SO-2026-0105',
      customer: 'Acme',
      due: '2027-02-01',
      amount: 100,
      currency: 'USD',
      bankCharges: [{ id: 'bc-over', receiptId: 'rec-1', amount: 20, currency: 'USD', reason: '扣费', at: '2026-12-12T00:00:00Z', actor: '财务' }],
    });
    (state.allocations as any[]).push({ id: 'al-over', receiptId: 'rec-1', invoiceId: 'inv-over', amount: 90, currency: 'USD', createdAt: '2026-12-12T00:00:00Z', actor: '财务' });

    const reader = actorWith(['invoices:read']);
    expect(agentGet(state, reader, 'invoice', 'inv-over').balance).toEqual({
      amount: 100,
      allocated: 90,
      credited: 0,
      bankCharges: 20,
      writtenOff: 0,
      open: 0,
      financeStatus: 'confirmed',
      voided: false,
    });

    const denied = actorWith(['orders:read']);
    expect(() => agentGet(state, denied, 'invoice', 'inv-over')).toThrow(/无权读取发票/);
    try {
      agentGet(state, denied, 'invoice', 'inv-over');
    } catch (err: any) {
      expect(String(err.message)).not.toMatch(/[a-z]+:(read|write|approve|handle)/);
    }
  });

  it('omits credited and marks partial when credit applications are hidden by projection, so MCP never reports a misleading 0 credit', () => {
    const state = emptyState();
    (state.invoices as any[]).push({
      id: 'inv-credit', code: 'CI-2026-0106', orderId: 'ord-6', order: 'SO-2026-0106', customer: 'Acme', due: '2027-02-01',
      amount: 1000, open: 300, currency: 'USD', financeStatus: 'confirmed',
    });
    (state.allocations as any[]).push({ id: 'al-c', receiptId: 'rec-c', invoiceId: 'inv-credit', amount: 500, currency: 'USD', createdAt: '2026-12-10T00:00:00Z', actor: '财务' });
    (state.platform.creditApplications as any[]).push({ id: 'ca-c', creditNoteId: 'cn-c', invoiceId: 'inv-credit', amount: 200, currency: 'USD', at: '2026-12-10T00:00:00Z', actor: '财务' });

    // 有售后读权限：贷项完整可见，拆解对得上账
    const full = actorWith(['invoices:read', 'vouchers:read', 'aftersales:read']);
    expect(agentGet(state, full, 'invoice', 'inv-credit').balance).toMatchObject({ allocated: 500, credited: 200, open: 300 });
    expect(agentGet(state, full, 'invoice', 'inv-credit').balance).not.toHaveProperty('partial');

    // 有收款读权限、无售后读权限：经真实投影后贷项被剥离，核销仍可见
    const reader = actorWith(['invoices:read', 'vouchers:read']);
    const visible = projectState(state, reader, emptyState).state;
    expect(visible.platform.creditApplications).toEqual([]);
    expect(visible.allocations).toHaveLength(1);
    const detail = agentGet(visible, reader, 'invoice', 'inv-credit');
    expect(detail.balance).toMatchObject({ amount: 1000, allocated: 500, open: 300, partial: true });
    expect(detail.balance).not.toHaveProperty('credited');
    const summary = agentQuery(visible, reader, { type: 'invoice', q: 'CI-2026-0106' }).results[0].summary;
    expect(summary).toMatchObject({ allocated: 500, open: 300, partial: true });
    expect(summary).not.toHaveProperty('credited');

    // 仅应收读权限：核销与贷项都被剥离，两项都不给出误导性 0
    const invoiceOnly = actorWith(['invoices:read']);
    const narrow = projectState(state, invoiceOnly, emptyState).state;
    const narrowBalance = agentGet(narrow, invoiceOnly, 'invoice', 'inv-credit').balance;
    expect(narrowBalance).toMatchObject({ amount: 1000, open: 300, partial: true });
    expect(narrowBalance).not.toHaveProperty('allocated');
    expect(narrowBalance).not.toHaveProperty('credited');

    // 贷项行级不可见（权限齐全但可见贷项不足）同样标记 partial
    const rowScoped = structuredClone(state);
    rowScoped.platform.creditApplications = [];
    const rowBalance = agentGet(rowScoped, full, 'invoice', 'inv-credit').balance;
    expect(rowBalance).toMatchObject({ allocated: 500, open: 300, partial: true });
    expect(rowBalance).not.toHaveProperty('credited');
    const serialized = JSON.stringify({ detail, summary });
    expect(serialized).not.toMatch(/cn-c|ca-c|creditNoteId/);
  });
});
