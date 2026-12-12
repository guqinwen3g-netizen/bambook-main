import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, type MistContext } from './mistWorkspace';
import { relationBusiness } from './mistRelationBusiness';
/** mar30：还有在手业务时服务端拒绝归档关系档案，并写操作记录（智能体或接口不能绕过页面拦截）。 */
let n = 0;
const ctx = (): MistContext => ({ id: () => 'ra-' + (++n), now: '2026-10-14T02:00:00.000Z', actorName: '业务-王', actorId: '业务-王' } as MistContext);
const archive = (state: any, id: string, status: 'archived' | 'active' = 'archived') => applyMistCommand(state, { type: 'market.relation.status', payload: { id, status } } as any, ctx());
const err = (fn: () => unknown) => { try { fn(); return ''; } catch (e: any) { return `${e.code}:${e.message}`; } };
describe('关系档案归档：服务端拦截在手业务', () => {
  const state = createMistState(ctx(), 'demo');
  it('有在手业务的关系不能归档，状态不变', () => {
    const busy = state.market.relations.find(r => relationBusiness(state, r).total > 0)!;
    expect(busy).toBeTruthy();
    const e = err(() => archive(state, busy.id));
    expect(e).toContain('PRECONDITION'); expect(e).toContain('还有在手业务');
    expect(state.market.relations.find(r => r.id === busy.id)!.status).toBe('active');
  });
  it('没有在手业务的关系可以归档，并写一条操作记录；恢复同样留痕', () => {
    const idle = state.market.relations.find(r => r.status === 'active' && relationBusiness(state, r).total === 0)!;
    expect(idle).toBeTruthy();
    const done = archive(state, idle.id);
    expect(done.state.market.relations.find(r => r.id === idle.id)!.status).toBe('archived');
    expect(done.state.events[0]).toMatchObject({ entityType: 'relation', entityId: idle.id, actor: '业务-王', text: '归档关系档案 ' + idle.name });
    const back = archive(done.state, idle.id, 'active');
    expect(back.state.events[0].text).toBe('恢复关系档案 ' + idle.name);
    expect(err(() => archive(back.state, idle.id, 'active'))).toContain('CONFLICT');
  });

  it('Wave 28: 拦截已寄出待开票收费索样（含发票作废/驳回回退），但不误拦免费已寄出或已开有效发票并结清的索样', () => {
    const s = createMistState(ctx(), 'empty');
    s.customers.push({ id: 'c-sr', name: '索样测试客户', code: 'C-SR', country: 'CN', city: '上海', industry: '', owner: '业务-王', ownerId: '业务-王', grade: 'A', currency: 'USD', terms: '', incoterm: 'FOB', categories: '', creditLimit: 0, since: '' });
    const rel = { id: 'rel-sr', name: '索样测试客户', category: 'Customer' as const, customerId: 'c-sr', supplierId: '', country: 'CN', address: '上海', aliases: [], status: 'active' as const, contacts: [], fileIds: [], note: '', createdAt: '2026-10-14T00:00:00.000Z', updatedAt: '2026-10-14T00:00:00.000Z' };
    s.market.relations.push(rel);

    const makeSr = (patch: Record<string, unknown>) => ({
      id: 'sr-1', code: 'SR-26-001', customerId: 'c-sr', customer: '索样测试客户', description: '大货样',
      quantity: 2, unit: '件', recipient: '采购', address: '上海', neededBy: '2026-10-20', note: '',
      state: 'sent' as const, requesterId: '业务-王', requester: '业务-王', createdAt: '2026-10-14T00:00:00.000Z', shipments: [],
      ...patch,
    });

    // 1) 免费已寄出索样（无 fee 或 fee.amount === 0）及已取消收费索样：均不拦归档
    s.sampleRequests = [
      makeSr({ id: 'sr-free', code: 'SR-26-001', state: 'sent' }),
      makeSr({ id: 'sr-zero', code: 'SR-26-002', state: 'sent', fee: { amount: 0, currency: 'USD' } }),
      makeSr({ id: 'sr-cancelled', code: 'SR-26-003', state: 'cancelled', fee: { amount: 50, currency: 'USD' } }),
    ] as any;
    expect(relationBusiness(s, rel).sampleRequests).toEqual([]);
    expect(relationBusiness(s, rel).total).toBe(0);
    expect(archive(structuredClone(s), rel.id).state.market.relations[0].status).toBe('archived');

    // 2) 收费已寄出但未开票索样：拦截归档
    s.sampleRequests.push(makeSr({ id: 'sr-paid', code: 'SR-26-004', state: 'sent', fee: { amount: 80, currency: 'USD' } }) as any);
    expect(relationBusiness(s, rel).sampleRequests.map(x => x.id)).toEqual(['sr-paid']);
    expect(relationBusiness(s, rel).total).toBe(1);
    const blockedUnbilled = err(() => archive(s, rel.id));
    expect(blockedUnbilled).toContain('PRECONDITION');
    expect(blockedUnbilled).toContain('待处理索样 1');

    // 3) 开具样品费发票（待财务确认）：转由 invoices 拦截，不重复计入 sampleRequests
    s.sampleRequests[3].fee!.invoiceId = 'inv-sr-1';
    s.invoices.push({ id: 'inv-sr-1', code: 'SF-001', orderId: '', order: 'SR-26-004', sampleRequestId: 'sr-paid', customerId: 'c-sr', customer: '索样测试客户', due: '2026-11-14', amount: 80, open: 0, currency: 'USD', financeStatus: 'pending' } as any);
    expect(relationBusiness(s, rel).sampleRequests).toEqual([]);
    expect(relationBusiness(s, rel).invoices.map(i => i.id)).toEqual(['inv-sr-1']);
    expect(relationBusiness(s, rel).total).toBe(1);
    expect(err(() => archive(s, rel.id))).toContain('未收/待确认发票 1');

    // 4) 若该样品费发票被财务驳回（或作废）：索样重新进入待开票拦截，不能绕过归档
    s.invoices[0].financeStatus = 'rejected';
    expect(relationBusiness(s, rel).invoices).toEqual([]);
    expect(relationBusiness(s, rel).sampleRequests.map(x => x.id)).toEqual(['sr-paid']);
    expect(err(() => archive(s, rel.id))).toContain('待处理索样 1');

    s.invoices[0].financeStatus = 'confirmed';
    s.invoices[0].voidedAt = '2026-10-14T03:00:00.000Z';
    expect(relationBusiness(s, rel).sampleRequests.map(x => x.id)).toEqual(['sr-paid']);
    expect(err(() => archive(s, rel.id))).toContain('待处理索样 1');

    // 5) 补开有效样品费发票并财务确认：未收款前仍由 invoices 拦截，全额收款核销后不再阻塞、允许归档
    s.sampleRequests[3].fee!.invoiceId = 'inv-sr-2';
    s.invoices.push({ id: 'inv-sr-2', code: 'SF-002', orderId: '', order: 'SR-26-004', sampleRequestId: 'sr-paid', customerId: 'c-sr', customer: '索样测试客户', due: '2026-11-14', amount: 80, open: 80, currency: 'USD', financeStatus: 'confirmed' } as any);
    expect(relationBusiness(s, rel).sampleRequests).toEqual([]);
    expect(relationBusiness(s, rel).invoices.map(i => i.id)).toEqual(['inv-sr-2']);
    expect(err(() => archive(s, rel.id))).toContain('未收/待确认发票 1');

    s.receipts.push({ id: 'rec-sr-2', code: 'R-SR-2', date: '2026-10-14', payer: '索样测试客户', amount: 80, remaining: 0, currency: 'USD', ref: 'SAMPLE-FEE', state: 'matched' } as any);
    s.allocations.push({ id: 'alloc-sr-2', receiptId: 'rec-sr-2', invoiceId: 'inv-sr-2', amount: 80, currency: 'USD', createdAt: '2026-10-14T02:00:00.000Z', actor: '财务' } as any);
    s.invoices[1].open = 0;
    expect(relationBusiness(s, rel).sampleRequests).toEqual([]);
    expect(relationBusiness(s, rel).invoices).toEqual([]);
    expect(relationBusiness(s, rel).total).toBe(0);
    expect(archive(s, rel.id).state.market.relations[0].status).toBe('archived');
  });
});
