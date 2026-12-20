import { describe, expect, it } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { dedupeProposalSummary, formatProposalDisplay, proposalCategoryLabel, summarizeProposalGroups } from './agentProposalDisplay';

describe('agentProposalDisplay', () => {
  const state = createMistState({ id: () => 'id', now: '2026-12-11T00:00:00Z', actorName: 'Tester' }, 'empty');
  state.customers.push({
    id: 'cust-1',
    code: 'C-01',
    name: 'Nordic Loom',
    country: 'SE',
    city: 'Stockholm',
    industry: 'Apparel',
    owner: '林舒',
    grade: 'A',
    currency: 'USD',
    terms: 'T/T 30%',
    incoterm: 'FOB Shanghai',
    categories: 'Fabric',
    creditLimit: 50000,
    since: '2026-01-01',
  });
  state.market.suppliers.push({
    id: 'sup-1',
    code: 'SUP-0001',
    name: '华鹿',
    type: '织造',
    country: 'CN',
    address: '绍兴',
    capabilities: '色织',
    capacity: 10000,
    capacityUnit: '米/月',
    leadDays: 20,
    status: 'active',
    blockReason: '',
    contacts: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    fileIds: [],
    note: '',
  });

  it('deduplicates repeated summary entries while keeping order', () => {
    expect(dedupeProposalSummary([
      '创建合并采购草稿 CG-F-26-001（共 3 项）',
      '创建合并采购草稿 CG-F-26-001（共 3 项）',
      '供应商：华鹿',
      '  创建合并采购草稿 CG-F-26-001（共 3 项） ',
      '',
    ])).toEqual([
      '创建合并采购草稿 CG-F-26-001（共 3 项）',
      '供应商：华鹿',
    ]);
  });

  it('builds distinguishable titles for order.create proposals with PO, amount and line count', () => {
    const d1 = formatProposalDisplay({
      summary: ['创建订单 SO-F-26-008'],
      command: {
        type: 'order.create',
        payload: {
          customerId: 'cust-1',
          currency: 'USD',
          governance: { poNumber: '4500160585' },
          lines: [{ qty: 10000, price: 4.45 }],
        },
      },
    }, state);
    const d2 = formatProposalDisplay({
      summary: ['创建订单 SO-F-26-008'],
      command: {
        type: 'order.create',
        payload: {
          customerId: 'cust-1',
          currency: 'USD',
          governance: { poNumber: '4500160599' },
          lines: [{ qty: 2000, price: 5 }, { qty: 1000, price: 3 }],
        },
      },
    }, state);

    expect(d1.title).toContain('创建订单草稿');
    expect(d1.title).toContain('Nordic Loom');
    expect(d1.title).toContain('PO#4500160585');
    expect(d1.title).toContain('44,500 USD（1 项）');
    expect(d2.title).toContain('PO#4500160599');
    expect(d2.title).toContain('13,000 USD（2 项）');
    expect(d1.title).not.toBe(d2.title);
  });

  it('builds distinguishable titles for single and batch procurement, shipping plan, and supplier proposals', () => {
    const single = formatProposalDisplay({
      summary: ['保存采购草稿'],
      command: {
        type: 'fulfillment.procurement.save',
        payload: {
          supplierId: 'sup-1',
          description: '144750 RD7302/PBLK',
          quantity: 5000,
          unit: '米',
          price: 12.5,
          currency: 'CNY',
        },
      },
    }, state);
    expect(single.title).toBe('保存采购草稿 · 华鹿 · 144750 RD7302/PBLK · 5,000 米 · 62,500 CNY');

    const batch = formatProposalDisplay({
      summary: [
        '创建合并采购草稿 CG-F-26-001（共 2 项）',
        '创建合并采购草稿 CG-F-26-001（共 2 项）',
        '创建合并采购草稿 CG-F-26-001（共 2 项）',
      ],
      command: {
        type: 'fulfillment.procurement.saveBatch',
        payload: {
          supplierId: 'sup-1',
          currency: 'CNY',
          items: [
            { quantity: 1000, price: 10 },
            { quantity: 2000, price: 15 },
          ],
        },
      },
    }, state);
    expect(batch.title).toBe('创建合并采购草稿 CG-F-26-001 · 华鹿 · 共 2 项 · 40,000 CNY');
    expect(batch.subtitleLines).toEqual([]);
    expect(batch.summaryLines).toEqual(['创建合并采购草稿 CG-F-26-001（共 2 项）']);

    const plan = formatProposalDisplay({
      summary: ['保存出运计划'],
      command: {
        type: 'fulfillment.shippingPlans.save',
        payload: {
          consignee: 'PT. DAESE',
          portOfDischarge: 'Jakarta',
          targetDate: '2026-10-15',
          lines: [{ orderId: 'o1', lineId: 'l1', quantity: 500 }],
        },
      },
    }, state);
    expect(plan.title).toBe('保存出运计划 · PT. DAESE · Jakarta · 2026-10-15（1 项）');

    const sup = formatProposalDisplay({
      summary: ['保存供应商'],
      command: {
        type: 'market.supplier.save',
        payload: {
          input: { name: '新盛染厂', type: '工厂', defaultCurrency: 'CNY' },
        },
      },
    }, state);
    expect(sup.title).toBe('保存供应商档案 · 新盛染厂 · 工厂 · CNY');

    const quote = formatProposalDisplay({
      summary: ['保存报价草稿'],
      command: {
        type: 'market.quotation.save',
        payload: {
          input: { customerId: 'cust-1', season: 'AW26', currency: 'USD', lines: [{ name: 'A' }, { name: 'B' }] },
        },
      },
    }, state);
    expect(quote.title).toBe('保存报价草稿 · Nordic Loom · AW26 · USD（2 项）');

    const dev = formatProposalDisplay({
      summary: ['保存开发草稿'],
      command: {
        type: 'development.saveDraft',
        payload: {
          values: { name: '双面羊绒大衣', style: 'ST-99', customer: 'Nordic Loom', season: 'AW26' },
        },
      },
    }, state);
    expect(dev.title).toBe('保存开发草稿 · 双面羊绒大衣 · ST-99 · Nordic Loom · AW26');

    expect(proposalCategoryLabel('order.create')).toBe('订单草稿');
    expect(proposalCategoryLabel('market.quotation.save')).toBe('报价草稿');
    expect(summarizeProposalGroups([
      { command: { type: 'order.create', payload: {} } },
      { command: { type: 'order.create', payload: {} } },
      { command: { type: 'fulfillment.procurement.save', payload: {} } },
      { command: { type: 'development.saveDraft', payload: {} } },
    ])).toEqual([
      { type: 'order.create', label: '订单草稿', count: 2 },
      { type: 'fulfillment.procurement.save', label: '采购草稿', count: 1 },
      { type: 'development.saveDraft', label: '开发草稿', count: 1 },
    ]);
  });

  it('guards proposalCategoryLabel against prototype keys', () => {
    for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(proposalCategoryLabel(key)).toBe('其他提议');
    }
  });
});
