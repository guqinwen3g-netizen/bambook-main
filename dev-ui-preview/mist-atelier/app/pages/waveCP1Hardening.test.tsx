import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { incomingProposalDetails } from './incomingProposalDetails';
import { proposalFieldChanges, proposalPartyBlocker } from './AgentProposalDialog';
import { maskQcLocation, maskSupplierLocation } from '../runtime/riskPrivacy';
import { groupTasks } from './modules/QcWorkbenchPage';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `cp1-${++seq}`, now: '2026-06-15T04:00:00Z', actorName: '测试员', actorId: 'u-cp1' };
  const s = createMistState(ctx, 'empty');
  s.customers = [
    { id: 'c-ok', code: 'C-OK', name: 'Nordic Apparel AB', country: 'Sweden', city: 'Stockholm', currency: 'USD', creditLimit: 0, owner: '测试员', ownerId: 'u-cp1' } as any,
    { id: 'c-held', code: 'C-HLD', name: 'Held Client Co', country: 'UK', city: 'London', currency: 'USD', creditLimit: 0, owner: '测试员', ownerId: 'u-cp1' } as any,
    { id: 'c-arch', code: 'C-ARC', name: 'Archived Client Co', country: 'US', city: 'NYC', currency: 'USD', creditLimit: 0, owner: '测试员', ownerId: 'u-cp1' } as any,
  ];
  s.market.suppliers = [
    { id: 's-ok', code: 'S-OK', name: '盛泽精纺厂', type: '面料厂', country: '中国', address: '盛泽织造工业区88号', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-held', code: 'S-HLD', name: '冻结织布厂', type: '面料厂', country: '中国', address: '柯桥轻纺城12号', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-paused', code: 'S-PAU', name: '暂停印染厂', type: '印染厂', country: '中国', address: '桐乡印染园6号', defaultCurrency: 'CNY', status: 'paused', statusFrom: '2026-05-01', blockReason: '整改暂停', contacts: [] } as any,
    { id: 's-svc', code: 'S-SVC', name: '华东三方物流', type: '服务商', country: '中国', address: '苏州工业园物流路1号', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c-ok', name: 'Nordic Apparel AB', category: 'Customer', customerId: 'c-ok', supplierId: '', status: 'active', aliases: [] } as any,
    { id: 'rel-c-held', name: 'Held Client Co', category: 'Customer', customerId: 'c-held', supplierId: '', status: 'active', hold: { reason: '逾期冻结', at: '2026-06-01T00:00:00Z', actor: '财务' }, aliases: [] } as any,
    { id: 'rel-c-arch', name: 'Archived Client Co', category: 'Customer', customerId: 'c-arch', supplierId: '', status: 'archived', aliases: [] } as any,
    { id: 'rel-s-ok', name: '盛泽精纺厂', category: 'Supplier', customerId: '', supplierId: 's-ok', status: 'active', aliases: [] } as any,
    { id: 'rel-s-held', name: '冻结织布厂', category: 'Supplier', customerId: '', supplierId: 's-held', status: 'active', hold: { reason: '质量冻结', at: '2026-06-01T00:00:00Z', actor: '品控' }, aliases: [] } as any,
  ];
  s.fulfillment.warehouses = [
    { id: 'wh-own', name: '本公司杭州总仓', custodian: 'company', active: true } as any,
    { id: 'wh-3pl', name: '华东三方仓', custodian: 'third_party', active: true } as any,
    { id: 'wh-sup', name: '盛泽托管原料仓', custodian: 'supplier', supplierId: 's-ok', active: true } as any,
  ];
  return s;
}

describe('Wave CP1 Frontend Hardening (CP1-01..CP1-10)', () => {
  it('CP1-01: incomingProposalDetails masks confidential factory name on blocked dispatch under !canReadSuppliers while keeping full name for suppliers:read', () => {
    const s = makeState();
    s.devs.push({
      id: 'dev-1', code: 'DEV-G-2026-001', name: '秋季风衣', customerId: 'c-ok', customer: 'Nordic Apparel AB',
      values: { domain: 'garment', initiator: 'customer', factories: ['s-held'] }, versionIds: ['v-1'],
    } as any);
    s.versions.push({
      id: 'v-1', devId: 'dev-1', label: 'V1', factoryId: 's-held', factory: '冻结织布厂',
    } as any);
    const cmd: any = {
      type: 'development.incoming.dispatch',
      payload: {
        devId: 'dev-1', taskVersionId: 'v-1',
        items: [{ sampleId: 'smp-1', quantity: 1 }],
        sentAt: '2026-06-15', returnExpected: false,
        delivery: { kind: 'hand', recipient: '张三', address: '柯桥', evidence: '面交' },
        postage: { amount: 0, currency: 'CNY', zeroReason: '自提' },
      },
    };
    const access = { readableDevIds: ['dev-1'], writableDevIds: ['dev-1'] };
    const masked = incomingProposalDetails(cmd, s, access, '2026-06-15T04:00:00Z', { canReadSuppliers: false, canReadCustomers: true });
    expect(masked?.reason).toMatch(/冻结/);
    expect(masked?.reason).not.toContain('冻结织布厂');

    const visible = incomingProposalDetails(cmd, s, access, '2026-06-15T04:00:00Z', { canReadSuppliers: true, canReadCustomers: true });
    expect(visible?.reason).toMatch(/冻结/);
    expect(visible?.reason).toContain('冻结织布厂');
  });

  it('CP1-02: proposalFieldChanges masks customs broker, supplier address/capabilities, hosted warehouse & supplier destinations; proposalPartyBlocker gates held/archived targets while preserving exemptions', () => {
    const s = makeState();
    const customsRows = proposalFieldChanges(
      { type: 'fulfillment.customs.save', payload: { broker: '盛泽精纺厂报关行', location: '盛泽托管原料仓' } } as any,
      true, s, { canReadSuppliers: false },
    ).rows;
    expect(customsRows.find(r => r.path === 'broker')?.value).toBe('已隐藏');
    expect(customsRows.find(r => r.path === 'location')?.value).toBe('已隐藏');

    const whRows = proposalFieldChanges(
      { type: 'fulfillment.stock.transfer', payload: { fromWarehouseId: 'wh-sup', toWarehouseId: 'wh-3pl', destination: '本公司杭州总仓' } } as any,
      true, s, { canReadSuppliers: false },
    ).rows;
    expect(whRows.find(r => r.path === 'fromWarehouseId')?.value).toBe('已隐藏');
    expect(whRows.find(r => r.path === 'toWarehouseId')?.value).toBe('华东三方仓');
    expect(whRows.find(r => r.path === 'destination')?.value).toBe('本公司杭州总仓');

    const supRows = proposalFieldChanges(
      { type: 'market.supplier.save', payload: { input: { name: '盛泽精纺厂', address: '盛泽织造工业区88号', capabilities: '高支精纺' } } } as any,
      true, s, { canReadSuppliers: false },
    ).rows;
    expect(supRows.find(r => r.path === 'input.address')?.value).toBe('已隐藏');
    expect(supRows.find(r => r.path === 'input.capabilities')?.value).toBe('已隐藏');

    // Held/archived target party blockers + exemptions (incl. red-team A-1..A-3)
    expect(proposalPartyBlocker({ type: 'order.create', payload: { customerId: 'c-held', governance: { kind: 'external' } } } as any, s, { canReadCustomers: false })).toMatch(/冻结/);
    expect(proposalPartyBlocker({ type: 'order.create', payload: { customerId: 'c-held', governance: { kind: 'internal' } } } as any, s)).toBe('');
    expect(proposalPartyBlocker({ type: 'rfq.quote', payload: { id: 'rfq-1', supplierId: 's-paused' } } as any, s)).toMatch(/暂停/);
    // A-1: declined rfq.quote is exempt even for paused/held supplier
    expect(proposalPartyBlocker({ type: 'rfq.quote', payload: { id: 'rfq-1', supplierId: 's-paused', declined: true } } as any, s)).toBe('');
    expect(proposalPartyBlocker({ type: 'rfq.unaward', payload: { id: 'rfq-1' } } as any, s)).toBe('');

    // A-2: development.submit checks archived vals.customer (exempting held & initiator === 'internal') + stages[].factoryId
    expect(proposalPartyBlocker({ type: 'development.submit', payload: { values: { initiator: 'customer', customer: 'c-arch' } } } as any, s)).toMatch(/归档/);
    expect(proposalPartyBlocker({ type: 'development.submit', payload: { values: { initiator: 'customer', customer: 'Archived Client Co' } } } as any, s)).toMatch(/归档/);
    expect(proposalPartyBlocker({ type: 'development.submit', payload: { values: { initiator: 'customer', customer: 'c-held' } } } as any, s)).toBe('');
    expect(proposalPartyBlocker({ type: 'development.submit', payload: { values: { initiator: 'internal', customer: 'c-arch' } } } as any, s)).toBe('');
    expect(proposalPartyBlocker({ type: 'development.submit', payload: { values: { initiator: 'customer', customer: 'c-ok', stages: [{ factoryId: 's-paused' }] } } } as any, s)).toMatch(/暂停/);

    // A-3: procurement.saveBatch checks items[].stageTerms.deliverToSupplierId; procurement.save draft edit retains archived/hold exemption but blocks paused/service
    expect(proposalPartyBlocker({ type: 'fulfillment.procurement.saveBatch', payload: { items: [{ supplierId: 's-ok', stageTerms: { deliverToSupplierId: 's-held' } }] } } as any, s)).toMatch(/冻结/);
    s.fulfillment.purchases.push(
      { id: 'po-held', supplierId: 's-held' } as any,
      { id: 'po-paused', supplierId: 's-paused' } as any,
    );
    expect(proposalPartyBlocker({ type: 'fulfillment.procurement.save', payload: { id: 'po-held', supplierId: 's-held' } } as any, s)).toBe('');
    expect(proposalPartyBlocker({ type: 'fulfillment.procurement.save', payload: { id: 'po-paused', supplierId: 's-paused' } } as any, s)).toMatch(/暂停/);

    // Existing quotation retaining original customerId is exempt
    s.market.quotations.push({ id: 'q-existing', customerId: 'c-held', code: 'QT-1' } as any);
    expect(proposalPartyBlocker({ type: 'market.quotation.save', payload: { id: 'q-existing', input: { customerId: 'c-held' } } } as any, s)).toBe('');
    expect(proposalPartyBlocker({ type: 'market.quotation.save', payload: { input: { customerId: 'c-held' } } } as any, s)).toMatch(/冻结/);
  });

  it('CP1-04 & CP1-05: maskQcLocation & maskSupplierLocation hide supplier addresses/names/hosted warehouses and factory sites while exempting own/3PL warehouses and internal sample room', () => {
    const s = makeState();
    const factoryTask = { id: 'qc-1', kind: 'production', source: { kind: 'orderLine', orderId: 'o-1', lineId: 'l-1' }, factory: '盛泽精纺厂', location: '盛泽织造工业区88号', state: 'pending', due: '2026-06-20', createdAt: '2026-06-15' } as any;
    const sampleRoomTask = { id: 'qc-2', kind: 'sample', source: { kind: 'orderLine', orderId: 'o-1', lineId: 'l-1' }, factory: '盛泽精纺厂', location: '公司样品间', state: 'pending', due: '2026-06-20', createdAt: '2026-06-15' } as any;
    const wh3plTask = { id: 'qc-3', kind: 'incoming', source: { kind: 'orderLine', orderId: 'o-1', lineId: 'l-1' }, factory: '盛泽精纺厂', location: '华东三方仓', state: 'pending', due: '2026-06-20', createdAt: '2026-06-15' } as any;
    const supWhTask = { id: 'qc-4', kind: 'incoming', source: { kind: 'orderLine', orderId: 'o-1', lineId: 'l-1' }, factory: '盛泽精纺厂', location: '盛泽托管原料仓', state: 'pending', due: '2026-06-20', createdAt: '2026-06-15' } as any;

    expect(maskQcLocation(factoryTask.location, factoryTask, s, false)).toBe('已隐藏');
    expect(maskQcLocation(supWhTask.location, supWhTask, s, false)).toBe('已隐藏');
    expect(maskQcLocation(sampleRoomTask.location, sampleRoomTask, s, false)).toBe('公司样品间');
    expect(maskQcLocation(wh3plTask.location, wh3plTask, s, false)).toBe('华东三方仓');
    expect(maskQcLocation(factoryTask.location, factoryTask, s, true)).toBe('盛泽织造工业区88号');

    // groupTasks merges hidden factory locations under a single masked bucket
    const grouped = groupTasks([factoryTask, supWhTask], s, false);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].factory).toBe('已隐藏');
    expect(grouped[0].location).toBe('已隐藏');

    // Material/Internal delivery location masking + red-team A-4 fixes
    expect(maskSupplierLocation('盛泽托管原料仓', s, false, { isFactorySite: false })).toBe('已隐藏');
    expect(maskSupplierLocation('柯桥外协车间', s, false, { isFactorySite: true })).toBe('已隐藏');
    expect(maskSupplierLocation('柯桥工厂样衣间', s, false, { isFactorySite: true })).toBe('已隐藏');
    expect(maskSupplierLocation('南通加工厂总仓', s, false, { isFactorySite: true })).toBe('已隐藏');
    expect(maskSupplierLocation('本公司杭州总仓', s, false, { isFactorySite: true })).toBe('本公司杭州总仓');
    expect(maskSupplierLocation('华东三方仓', s, false, { isFactorySite: false })).toBe('华东三方仓');
    // 3PL warehouse whose name contains the 3PL service provider name stays exempt
    s.fulfillment.warehouses.push({ id: 'wh-3pl-named', name: '华东三方物流仓', custodian: 'third_party', active: true } as any);
    expect(maskSupplierLocation('华东三方物流仓 A区', s, false, { isFactorySite: true })).toBe('华东三方物流仓 A区');
    // Server pre-masked sample QC task (factory === '已隐藏') still masks factory address while exempting internal sample room
    expect(maskQcLocation('柯桥轻纺城打样间', { kind: 'sample', factory: '已隐藏' }, s, false)).toBe('已隐藏');
    expect(maskQcLocation('公司样品间', { kind: 'sample', factory: '已隐藏' }, s, false)).toBe('公司样品间');
  });

  it('CP1-03 & CP1-06..CP1-10: structural hardening contracts are wired in costing, batch purchase, dev detail, trim tasks, relations, LC, and payables/payments/closeout', () => {
    const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8');

    // CP1-03: QuotationCostingPage cost-history passes state + profitHidden + supplierHidden, filters & validates supplier
    const costingSrc = read('./modules/QuotationCostingPage.tsx');
    expect(costingSrc).toContain('<Snapshot key={r.id} r={r} state={w.state} costHidden={snapCostHidden} profitHidden={profitHidden} supplierHidden={supplierHidden}');
    expect(costingSrc).toContain('productionSupplierUnavailableReason');
    expect(costingSrc).toContain('supplierRelationArchivedReason');
    expect(costingSrc).toContain('relationHoldReason');

    // CP1-06: BatchPurchaseEditor filters supplier warehouses, includes deliverToSupplierId deps, checks unavailable & 4-decimal precision
    const batchSrc = read('./modules/BatchPurchaseEditor.tsx');
    expect(batchSrc).toContain('canReadSuppliers, canDeliverToSupplier, deliverToSupplierId');
    expect(batchSrc).toContain('canReadSuppliers || (!w.supplierId && w.custodian !== \'supplier\')');
    expect(batchSrc).toContain('最多四位小数');

    // CP1-07: DevDetailPage strips archived/held supplier on convert; GarmentTrimTasks uses live refs & optionsOf
    const devSrc = read('./DevDetailPage.tsx');
    expect(devSrc).toContain('supplierRelationArchivedReason(state,supplier.id,!canReadSuppliers)');
    expect(devSrc).toContain('supplierRelationArchivedReason(state,versionProductSupplier.id,!canReadProductSuppliers)');
    const trimSrc = read('./GarmentTrimTasks.tsx');
    expect(trimSrc).toContain('liveStateRef');
    expect(trimSrc).toContain('optionsOf: () => buildRequestSupplierOptions()');

    // CP1-08: RelationsPage live credit/grade perms, 2-decimal credit, 0..365 leadDays, live link optionsOf, screening dates, archived supplier contacts lock
    const relSrc = read('./modules/RelationsPage.tsx');
    expect(relSrc).toContain("liveSession.hasPermission('relations:credit')");
    expect(relSrc).toContain("liveSession.hasPermission('relations:grade')");
    expect(relSrc).toContain('通常交付周期（天）须为 0–365 的整数');
    expect(relSrc).toContain('optionsOf: () => computeLinkableSuppliers');
    expect(relSrc).toContain('筛查日期不能晚于今日');
    expect(relSrc).toContain('!archived && canSupplier');

    // CP1-09 + A-7: LetterOfCredits date order, live customer hold/archive on create/amend/present, presentSpec optionsOf & dates, resultSpec prior date, usance <= 360
    const lcSrc = read('./modules/LetterOfCredits.tsx');
    expect(lcSrc).toContain('最晚装运日不能早于开证日');
    expect(lcSrc).toContain('修改书日期不能早于开证日');
    expect(lcSrc).toContain('修改书日期不能早于前次修改书日期');
    expect(lcSrc).toContain('远期天数不能超过 360 天');
    expect(lcSrc).toContain('optionsOf: () => buildPresentableOptions()');
    expect(lcSrc).toContain('交单日不能早于装运日');
    expect(lcSrc).toContain('银行通知日不能早于交单日');
    expect(lcSrc).toContain('银行通知日不能早于前序审单或不符点处理日期');

    // CP1-10 + A-5 + A-6: FinancePayables / FinancePayments / FinanceCloseout + QcWorkbench prefill masking
    const paySrc = read('./FinancePayables.tsx');
    expect(paySrc).toContain('billIsForeignCurrency');
    expect(paySrc).toContain('增值税专票须按人民币登记');
    expect(paySrc).toContain('付款日期不能早于付款申请批准日');
    const qcSrc = read('./modules/QcWorkbenchPage.tsx');
    expect(qcSrc).toContain('prefillReportLocation');
    const paymentSrc = read('./FinancePayments.tsx');
    expect(paymentSrc).toContain('补登金额不能超过该票据可补登余额');
    const closeSrc = read('./FinanceCloseout.tsx');
    expect(closeSrc).toContain('targets.some(t => t.id === target)');
  });
});
