import { describe, expect, it } from 'vitest';
import type { FulfillmentSample } from '../../../../../server/src/shared/mistFulfillment';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { manualLinkFields } from './SampleManualLinks';

describe('SampleManualLinks supplier status date gate (W29 P1-5)', () => {
  it('includes future-scheduled paused/blocked suppliers and retains bound blocked supplier on edit', () => {
    let n = 0;
    const ctx: MistContext = { id: () => `sml-${++n}`, actorName: '测试', now: '2026-10-14T04:00:00.000Z' };
    const state: MistState = createMistState(ctx, 'empty');
    state.market.suppliers.push(
      { id: 'sup-active', code: 'S-1', name: '在用厂', type: '面料工厂', capabilities: '织造', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'active', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
      { id: 'sup-future-paused', code: 'S-2', name: '未来暂停厂', type: '面料工厂', capabilities: '织造', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'paused', statusFrom: '2026-10-15', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
      { id: 'sup-effective-paused', code: 'S-3', name: '已生效暂停厂', type: '面料工厂', capabilities: '织造', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'paused', statusFrom: '2026-10-14', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
      { id: 'sup-blocked-bound', code: 'S-4', name: '已停用旧绑定厂', type: '面料工厂', capabilities: '织造', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'blocked', statusFrom: '2026-10-01', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
    );

    const createFields = manualLinkFields(state, false, true, undefined, '2026-10-14');
    const supplierField = createFields.find(f => f.key === 'supplierId')!;
    const createValues = (supplierField.options as Array<{ value: string }>).map(o => o.value);
    expect(createValues).toEqual(['', 'sup-active', 'sup-future-paused']);

    const sample = {
      id: 'smp-1',
      category: '面料',
      source: { kind: 'manual', description: '手工登记' },
      manualLinks: { supplierId: 'sup-blocked-bound' },
    } as unknown as FulfillmentSample;
    const editFields = manualLinkFields(state, false, true, sample, '2026-10-14');
    const editSupplierField = editFields.find(f => f.key === 'supplierId')!;
    const editValues = (editSupplierField.options as Array<{ value: string }>).map(o => o.value);
    expect(editValues).toEqual(['', 'sup-active', 'sup-future-paused', 'sup-blocked-bound']);
  });

  it('W5-C: sets preserveLabel: true on archive, product, customer, and supplier Select options', () => {
    let n = 0;
    const ctx: MistContext = { id: () => `sml-pl-${++n}`, actorName: '测试', now: '2026-10-14T04:00:00.000Z' };
    const state: MistState = createMistState(ctx, 'empty');
    state.fulfillment.samples.push({ id: 'arc-1', code: 'SM-1', name: '保存', category: '面料', source: { kind: 'manual', description: '手工' } } as any);
    state.customers.push({ id: 'cust-1', name: '状态' } as any);
    state.market.suppliers.push({ id: 'sup-1', code: 'S-1', name: '取消', status: 'active' } as any);
    state.market.products.push(
      { id: 'p-1', sku: 'SKU-1', name: '新建', category: 'fabric', status: 'active' } as any,
      { id: 'p-2', sku: 'SKU-2', name: '关闭', category: 'garment', status: 'active' } as any,
    );

    const fields = manualLinkFields(state, true, true, undefined, '2026-10-14');
    for (const key of ['archiveId', 'fabricProductId', 'garmentProductId', 'customerId', 'supplierId']) {
      const f = fields.find(item => item.key === key)!;
      const nonEmpty = (f.options as Array<{ value: string; preserveLabel?: boolean }>).filter(o => o.value !== '');
      expect(nonEmpty.length).toBeGreaterThan(0);
      expect(nonEmpty.every(o => o.preserveLabel === true)).toBe(true);
    }
  });
});
