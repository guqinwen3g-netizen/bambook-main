import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { readSampleRequests } from './mistSampleRequests';
import { orderFundingReconciliationLimit } from './mistOrderFunding';

function fixture() {
  let n = 0; const ctx: MistContext = { id: () => `sr-${++n}`, now: '2026-11-04T02:00:00Z', actorName: '业务-王', actorId: 'sales', can: scope => scope === 'products:write' || scope === 'sample:room:write', members: [{ id: 'sales', name: '业务-王', active: true, groups: ['fabric', 'garment'] }] } as MistContext;
  let state: MistState = createMistState(ctx, 'empty');
  state.customers.push({ id: 'c1', name: 'Nordic Wear AB', code: 'C1', country: 'SE', city: '', industry: '', owner: '业务-王', ownerId: 'sales', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' });
  state.files.push({ id: 'inv-file', name: 'inv.pdf', mimeType: 'application/pdf', size: 1, storageKey: 'x', createdAt: ctx.now });
  const run = (command: { type: string; payload: unknown }, actor: Partial<MistContext> = {}) => { const r = applyMistCommand(state, command as MistCommand, { ...ctx, ...actor }); state = r.state; return r.result as any; };
  const sampleId = run({ type: 'fulfillment.samples.create', payload: { name: '羊毛双面呢', category: '面料', form: '剪样', quantity: 5, unit: '份', location: 'A1', size: '', color: 'Navy', source: { kind: 'manual', description: '库存样' }, fileIds: [], note: '' } }).id;
  return { run, sampleId, get state() { return state; } };
}
const request = (over: Record<string, unknown> = {}) => ({ type: 'sample.request.save', payload: { customerId: 'c1', description: '羊毛双面呢 Navy 剪样', quantity: 2, unit: '份', recipient: 'Anna Berg', address: 'Stockholm', neededBy: '2026-11-10', feeAmount: 30, feeCurrency: 'usd', ...over } });

describe('ord19 客户索样申请 / ord18 样品费', () => {
  it('requires an exact position for multi-location stock and deducts only the chosen position atomically',()=>{
    const f=fixture(),sample=f.state.fulfillment.samples.find(s=>s.id===f.sampleId)!;sample.positions=[{location:'A1',available:3},{location:'B2',available:2}];sample.location='多个位置';
    const id=f.run(request()).id,before=structuredClone(f.state);
    expect(()=>f.run({type:'sample.request.fulfill',payload:{id,sampleId:f.sampleId,quantity:2,complete:true}})).toThrow('请选择本次实际出库位置');expect(f.state).toEqual(before);
    f.run({type:'sample.request.fulfill',payload:{id,sampleId:f.sampleId,sourceLocation:'B2',quantity:2,complete:true}});
    expect(f.state.fulfillment.samples.find(s=>s.id===f.sampleId)).toMatchObject({available:3,positions:[{location:'A1',available:3},{location:'B2',available:0}]});expect(f.state.fulfillment.sampleMovements.at(-1)).toMatchObject({kind:'send',quantity:2,sourceLocation:'B2'});
  });
  it('提单进样品间待办，据单从库存寄出并扣减，寄完自动完成并提醒开样品费', () => {
    const f = fixture();
    expect(mistCommandPermission({ type: 'sample.request.save', payload: {} } as any)).toBe('products:write');
    expect(mistCommandPermission({ type: 'sample.request.invoice', payload: {} } as any)).toBe('products:write');
    expect(mistCommandPermission({ type: 'finance.receivable.confirm', payload: {} } as any)).toBe('invoices:write');
    expect(() => f.run(request({ quantity: 1.5 }))).toThrow('整数');
    const id = f.run(request()).id;
    const r = () => readSampleRequests(f.state).find(x => x.id === id)!;
    expect(r()).toMatchObject({ code: 'SR-26-001', state: 'open', fee: { amount: 30, currency: 'USD' } });
    expect(f.state.tasks.find(t => t.kind === 'sample-request:' + id)).toMatchObject({ done: false, assigneeIds: ['sales'], target: { view: 'samples', section: 'requests' } });
    expect(() => f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-1', due: '2026-12-01', fileIds: ['inv-file'] } })).toThrow('寄出后');
    f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 1, carrier: 'DHL', trackingNo: '123', complete: false } }, { actorName: '样品间-李', actorId: 'room' });
    expect(r().state).toBe('open');
    f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 1, complete: false } }, { actorName: '样品间-李', actorId: 'room' });
    expect(r()).toMatchObject({ state: 'sent', shipments: [{ quantity: 1, carrier: 'DHL', trackingNo: '123' }, { quantity: 1 }] });
    expect(f.state.fulfillment.samples.find(s => s.id === f.sampleId)!.available).toBe(3);
    expect(f.state.fulfillment.sampleMovements.filter(m => m.kind === 'send').map(m => m.person)).toEqual(['Anna Berg', 'Anna Berg']);
    expect(f.state.tasks.find(t => t.kind === 'sample-request:' + id)!.done).toBe(true);
    expect(f.state.tasks.find(t => t.kind === 'sample-request-fee:' + id)).toMatchObject({ done: false, assigneeIds: ['sales'] });
    expect(() => f.run({ type: 'sample.request.cancel', payload: { id, reason: '客户取消' } })).toThrow('已寄出');
  });
  it('样品费开票进待财务确认的无订单应收，可核销；财务驳回后可重开', () => {
    const f = fixture(), id = f.run(request()).id;
    f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } });
    expect(() => f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-1', due: '2026-12-01', fileIds: [] } })).toThrow('发票原件');
    const invoiceId = f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-1', due: '2026-12-01', fileIds: ['inv-file'] } }).invoiceId;
    expect(f.state.invoices.find(i => i.id === invoiceId)).toMatchObject({ orderId: '', customerId: 'c1', amount: 30, currency: 'USD', financeStatus: 'pending', sampleRequestId: id });
    expect(() => f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-2', due: '2026-12-01', fileIds: ['inv-file'] } })).toThrow('已开票');
    f.run({ type: 'finance.receivable.reject', payload: { invoiceId, reason: '金额与约定不符' } }, { actorName: '财务-林', actorId: 'fin' });
    expect(readSampleRequests(f.state)[0].fee!.invoiceId).toBeUndefined();
    const again = f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-2', due: '2026-12-01', fileIds: ['inv-file'] } }).invoiceId;
    f.run({ type: 'finance.receivable.confirm', payload: { invoiceId: again } }, { actorName: '财务-林', actorId: 'fin' });
    expect(f.state.invoices.find(i => i.id === again)!.open).toBe(30);
    f.state.receipts.push({ id: 'r1', code: 'RCV-1', date: '2026-11-04', payer: 'Nordic Wear AB', amount: 30, remaining: 30, currency: 'USD', ref: '', state: 'unmatched' } as any);
    expect(orderFundingReconciliationLimit(f.state as any, 'r1', again)).toBe(30);
  });
  it('借出未还的实物不可报废，归还后可报废且不能再据索样单寄出', () => {
    const f = fixture(), id = f.run(request()).id;
    const loanId = f.run({ type: 'fulfillment.samples.move', payload: { id: f.sampleId, kind: 'lend', quantity: 5, person: '样品借用人', location: '', note: '展示借样' } }).id;
    const borrowed = JSON.stringify(f.state);
    expect(() => f.run({ type: 'fulfillment.samples.move', payload: { id: f.sampleId, kind: 'scrap', quantity: 5, person: '', location: '', note: '损坏' } })).toThrow('可用样品不足');
    expect(JSON.stringify(f.state)).toBe(borrowed);
    f.run({ type: 'fulfillment.samples.move', payload: { id: f.sampleId, kind: 'return', loanId, quantity: 5, person: '样品借用人', location: 'A1', note: '归还' } });
    f.run({ type: 'fulfillment.samples.move', payload: { id: f.sampleId, kind: 'scrap', quantity: 5, person: '', location: '', note: '归还后确认损坏' } });
    const scrapped = JSON.stringify(f.state);
    expect(() => f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } })).toThrow('可用样品不足');
    expect(JSON.stringify(f.state)).toBe(scrapped);
    expect(readSampleRequests(f.state)[0]).toMatchObject({ state: 'open', shipments: [] });
  });
  it('未寄出前可修改或取消；订单须属于该客户', () => {
    const f = fixture(), id = f.run(request({ feeAmount: undefined })).id;
    expect(readSampleRequests(f.state)[0].fee).toBeUndefined();
    expect(() => f.run(request({ orderId: 'missing' }))).toThrow('订单不存在');
    f.run(request({ id, quantity: 3 }));
    expect(readSampleRequests(f.state)[0]).toMatchObject({ quantity: 3, code: 'SR-26-001' });
    f.run({ type: 'sample.request.cancel', payload: { id, reason: '客户改为看实物' } });
    expect(readSampleRequests(f.state)[0]).toMatchObject({ state: 'cancelled', cancelled: { reason: '客户改为看实物' } });
    expect(f.state.tasks.find(t => t.kind === 'sample-request:' + id)!.done).toBe(true);
  });

  it('Wave 69-Fix-C (P2-9): 寄出拦截非可计量单位小数与累计超申请数量', () => {
    const f = fixture();
    const id = f.run(request({ quantity: 2, unit: '份' })).id;
    const before = structuredClone(f.state);
    expect(() => f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 0.5, complete: false } })).toThrow('整数');
    expect(() => f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 3, complete: false } })).toThrow(/累计寄出数量不能超过申请数量/);
    expect(f.state).toEqual(before);

    f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 1, complete: false } });
    const afterFirst = structuredClone(f.state);
    expect(() => f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: false } })).toThrow(/剩余待寄 1 份/);
    expect(f.state).toEqual(afterFirst);
  });

  it('Wave 99 Track B: c.can 未提供时 sample.request.fulfill fail-closed 抛 FORBIDDEN 403 且不修改状态', () => {
    const f = fixture();
    const id = f.run(request({ quantity: 2, unit: '份' })).id;
    const before = structuredClone(f.state);
    expect(() =>
      f.run(
        { type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 1, complete: false } },
        { can: undefined },
      ),
    ).toThrow(expect.objectContaining({ code: 'FORBIDDEN', status: 403 }));
    expect(f.state).toEqual(before);
  });

  it('W114: sample.request.invoice rejects invalid, non-array, blank or oversized fileIds with VALIDATION', () => {
    const f = fixture();
    const id = f.run(request()).id;
    f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } });
    const before = structuredClone(f.state);
    for (const bad of ['inv-file', 123, null, {}, Array(51).fill('inv-file'), [123], [''], ['   '], ['a'.repeat(201)]]) {
      expect(() =>
        f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-BAD', due: '2026-12-01', fileIds: bad } }),
      ).toThrow(expect.objectContaining({ code: 'VALIDATION' }));
    }
    expect(() =>
      f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-EMPTY', due: '2026-12-01', fileIds: [] } }),
    ).toThrow(expect.objectContaining({ code: 'PRECONDITION' }));
    expect(() =>
      f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-MISS', due: '2026-12-01', fileIds: ['missing'] } }),
    ).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() =>
      f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-EARLY', due: '2026-11-03', fileIds: ['inv-file'] } }),
    ).toThrow('到期日不能早于开票日期');
    expect(f.state).toEqual(before);

    const invoiceId = f.run({
      type: 'sample.request.invoice',
      payload: { id, number: 'SF-OK', due: '2026-12-01', fileIds: [' inv-file ', 'inv-file'] },
    }).invoiceId;
    expect(f.state.invoices.find(i => i.id === invoiceId)?.fileIds).toEqual(['inv-file']);
  });

  it('W160: sample.request.invoice checks case-insensitive duplicate numbers and trims actorId', () => {
    const f = fixture();
    const id = f.run(request(), { actorId: '  sales-trim  ' }).id;
    expect(readSampleRequests(f.state).find(r => r.id === id)?.requesterId).toBe('sales-trim');
    expect(f.state.tasks.find(t => t.kind === 'sample-request:' + id)?.assigneeIds).toEqual(['sales-trim']);
    f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } });
    const invId = f.run({ type: 'sample.request.invoice', payload: { id, number: 'sf-dup-01', due: '2026-11-04', fileIds: ['inv-file'] } }, { actorId: '  sales-trim  ' }).invoiceId;
    expect(f.state.invoices.find(i => i.id === invId)?.issuedById).toBe('sales-trim');
    const id2 = f.run(request()).id;
    f.run({ type: 'sample.request.fulfill', payload: { id: id2, sampleId: f.sampleId, quantity: 2, complete: true } });
    expect(() =>
      f.run({ type: 'sample.request.invoice', payload: { id: id2, number: 'SF-DUP-01', due: '2026-12-01', fileIds: ['inv-file'] } }),
    ).toThrow(expect.objectContaining({ code: 'CONFLICT', message: '发票编号已使用' }));
  });
});
