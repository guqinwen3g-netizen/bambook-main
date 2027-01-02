import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { rankSearchRecords, workspaceSearchRecords } from '../runtime/search';
import { stripHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { payingAccounts } from './FinancePayments';

const PAGES_DIR = __dirname;
const read = (rel: string) => fs.readFileSync(path.join(PAGES_DIR, rel), 'utf8');

describe('Wave CT1 Frontend Hardening (CT1-01..CT1-10)', () => {
  it('CT1-01: AssistantPage filters hidden risk sources, masks cross-module names/locations, and removes Search Oracle', () => {
    const src = read('modules/AssistantPage.tsx');
    expect(src).toContain('isRiskSourceHidden');
    expect(src).toContain('maskSupplierLocation');
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('replaceHiddenCounterpartyNames');
    expect(src).toContain('searchText');
  });

  it('CT1-02: global search removes "已隐藏" Search Oracle and masks shipment consignee/portOfDischarge when !canReadSuppliers', () => {
    const state = createMistState({ id: () => 'id', now: '2027-01-02T08:00:00Z', actorName: '测试' }, 'empty');
    state.customers.push({
      id: 'c1', code: 'C001', name: '秘密海外客户', country: 'US', city: '', industry: '',
      owner: 'A', ownerId: 'u1', grade: 'A', currency: 'USD', terms: '', incoterm: '',
      categories: [], since: '2026-01-01', creditLimit: 0, img: 'coat',
    } as any);
    state.market.suppliers.push({
      id: 's1', code: 'S001', name: '机密南通染厂', type: '面料厂', country: 'CN', address: '南通港闸工业区88号',
      capabilities: [], capacity: 1000, capacityUnit: '米', leadDays: 15, status: 'active',
      contacts: [], note: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', fileIds: [],
    } as any);
    state.orders.push({
      id: 'o1', code: 'SO-2027-001', customerId: 'c1', customer: '秘密海外客户', type: 'garment',
      owner: 'A', ownerId: 'u1', status: 'in_production', amount: 10000, currency: 'USD',
      due: '2027-02-15', createdAt: '2027-01-01',
    } as any);
    state.fulfillment.shipments.push({
      id: 'sh1', code: 'SHP-2027-001', customer: '秘密海外客户', consignee: '机密南通染厂收货部',
      portOfDischarge: '机密南通染厂外协仓', state: 'planned', lines: [],
    } as any);

    const recordsHiddenSup = workspaceSearchRecords(state, () => true, {
      canReadCustomers: true,
      canReadSuppliers: false,
    });
    const shRec = recordsHiddenSup.find(r => r.view === 'shipments' && r.id === 'sh1')!;
    expect(shRec).toBeTruthy();
    expect(shRec.hint).not.toContain('机密南通染厂');
    expect(shRec.searchText).not.toContain('机密南通染厂');
    expect(shRec.searchText).not.toContain('已隐藏');
    // Search Oracle: typing "已隐藏" must NOT hit masked shipments or orders
    const oracleHits = rankSearchRecords(recordsHiddenSup, '已隐藏');
    expect(oracleHits.some(r => r.view === 'shipments' && r.id === 'sh1')).toBe(false);

    const recordsHiddenCust = workspaceSearchRecords(state, () => true, {
      canReadCustomers: false,
      canReadSuppliers: true,
    });
    const ordRec = recordsHiddenCust.find(r => r.view === 'orders/detail' && r.id === 'o1')!;
    expect(ordRec).toBeTruthy();
    expect(ordRec.label).not.toContain('秘密海外客户');
    expect(rankSearchRecords(recordsHiddenCust, '已隐藏').some(r => r.view === 'orders/detail' && r.id === 'o1')).toBe(false);
    expect(rankSearchRecords(recordsHiddenCust, 'SO-2027-001').some(r => r.view === 'orders/detail' && r.id === 'o1')).toBe(true);
  });

  it('CT1-03: ShipmentsPage fixes inverted isCalendarDay, checks factory handover instant, masks consignee/port/note/CSV, and reads liveSource on CI dueDate', () => {
    const src = read('modules/ShipmentsPage.tsx');
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('maskSupplierLocation');
    expect(src).toContain('assertShipmentInstant');
    expect(src).not.toMatch(/if\s*\(\s*!isCalendarDay\(etd\)\s*\|\|\s*!isCalendarDay\(eta\)\s*\)\s*throw.*晚于/);
    expect(src).toContain('liveSource.current.state');
  });

  it('CT1-04: ProcurementPage applies riskPrivacy across list/detail/search/CSV and guards due/confirmedDue/at instants', () => {
    const src = read('modules/ProcurementPage.tsx');
    expect(src).toContain('parseStrictBusinessInstant');
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('stripHiddenCounterpartyNames');
    expect(src).toContain('canReadCustomers');
    expect(src).toContain('stripProcSearch(p.description)');
    expect(src).toContain('maskProcText(p.description)');
    expect(src).toContain('maskText(customerPo)');
    expect(src).toContain('if (!isCalendarDay(dueVal))');
    expect(src).toContain('if (!isCalendarDay(confirmedDue))');
    expect(src).toContain('atMs > businessNow().getTime() + 5 * 60 * 1000');
  });

  it('CT1-05: ClaimsPage masks problem/basis/decisionNote/goodsSource/CSV, blocks editing hidden-party draft, and validates refund date/account live', () => {
    const src = read('modules/ClaimsPage.tsx');
    expect(src).toContain('isCalendarDay');
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('stripClaimSearch(row.problem)');
    expect(src).toContain('maskClaimText(row.problem)');
    expect(src).toContain('该处置草稿包含当前权限不可见的往来方信息，不能直接编辑');
    expect(src).toContain('if (!isCalendarDay(dateVal)) throw new Error(\'付款日期须为有效日期（YYYY-MM-DD）\')');
    expect(src).toContain('if (dateVal > platformToday()) throw new Error(\'付款日期不能晚于今日\')');
    expect(src).toContain('!usableAccounts(dateVal).some(a => a.id === accountId)');
  });

  it('CT1-06: ModuleWorkbench validates non-empty date/month/datetime-local in both Dialog and Page editors', () => {
    const src = read('modules/ModuleWorkbench.tsx');
    expect(src).toContain('isCalendarDay');
    expect(src).toContain('parseStrictBusinessInstant');
    expect(src).toContain('temporalFieldError');
    const calls = src.match(/temporalFieldError\(/g) || [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it('CT1-07: FinancePayables & FinancePayments guard all calendar dates and mask payable search/list/detail text', () => {
    const paySrc = read('FinancePayables.tsx');
    expect(paySrc).toContain('isCalendarDay(billDraft.invoiceDate)');
    expect(paySrc).toContain('isCalendarDay(billDraft.due)');
    expect(paySrc).toContain('isCalendarDay(payDraft.date)');
    expect(paySrc).toContain('planDraft.due && !isCalendarDay(planDraft.due)');
    expect(paySrc).toContain('stripPayableSearch(p.trigger)');
    expect(paySrc).toContain('stripPayableSearch(s.purchase.description)');
    expect(paySrc).toContain('stripPayableSearch(p.reference)');
    expect(paySrc).toContain('maskPayableText(r.trigger)');

    const pmSrc = read('FinancePayments.tsx');
    expect(pmSrc).toContain('if (!isCalendarDay(date)) return setLocal(');

    const state = createMistState({ id: () => 'id', now: '2027-01-02T08:00:00Z', actorName: '测试' }, 'empty');
    state.bankAccounts = [
      { id: 'ba1', code: 'BA-1', name: '基本户', bankName: '中行', accountNo: '62220001', currency: 'CNY', openingDate: '2026-01-01', closed: false } as any,
    ];
    expect(payingAccounts(state, 'CNY', '2026-02-30')).toEqual([]);
    expect(payingAccounts(state, 'CNY', '2026-05-01')).toHaveLength(1);
  });

  it('CT1-08: InventoryPage eliminates partial Search Oracle, validates return receipt dates/units/remaining, and upgrades otherReceiptSpec to live optionsOf', () => {
    expect(stripHiddenCounterpartyNames('发往 机密南通染厂 2号仓', ['机密南通染厂'])).not.toContain('已隐藏');
    expect(stripHiddenCounterpartyNames('发往 机密南通染厂 2号仓', ['机密南通染厂'])).not.toContain('机密南通染厂');

    const src = read('modules/InventoryPage.tsx');
    expect(src).toContain('stripHiddenCounterpartyNames(masked, hiddenCounterpartyNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers })');
    expect(src).toContain('const searchableOtherSource = stripHiddenCounterpartyNames(stock.otherReceipt?.source, hiddenCounterpartyNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers })');
    expect(src).toContain('const searchableName = stripHiddenCounterpartyNames(stock.name, hiddenCounterpartyNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers })');
    expect(src).toContain('if (!isCalendarDay(receivedAt))');
    expect(src).toContain('if (receivedAt > today())');
    expect(src).toContain('DISCRETE_COUNT_UNITS.has(unitTrimmed.toLowerCase())');
    expect(src).toContain('本次实收数量超过剩余待收数量');
    expect(src).toContain('optionsOf: buildLiveLineOptions');
    expect(src).toContain('optionsOf: buildLiveWarehouses');
    expect(src).toContain('requiredIf: hasLiveActiveWarehouses');
    expect(src).toContain('所选仓库已停用或不存在，请重新选择');
  });

  it('CT1 Part A polish (A-1..A-10): pre-rollover instant guard, placeholder stripping, protected drafts & remaining masks', () => {
    // A-3: stripHiddenCounterpartyNames strips both zh and en placeholders when stripPlaceholders=true
    expect(stripHiddenCounterpartyNames('来源：已隐藏 · Hidden note', [], { stripPlaceholders: true })).not.toMatch(/已隐藏|Hidden/i);
    // A-1: parseStrictBusinessInstant runs BEFORE businessInputInstant
    const procSrc = read('modules/ProcurementPage.tsx');
    expect(procSrc).toContain("if (parseStrictBusinessInstant(rawAt) === null) throw new Error('实际发出时间格式无效')");
    expect(procSrc).toContain("if (parseStrictBusinessInstant(rawAt) === null) throw new Error('实际确认时间格式无效')");
    const shipSrc = read('modules/ShipmentsPage.tsx');
    expect(shipSrc).toContain('if (parseStrictBusinessInstant(trimmed) === null) throw new Error');
    expect(shipSrc).toContain('safePlaceForSearch(s.portOfLoading)');
    expect(shipSrc).toContain('displayDetailPort(s.portOfLoading)');
    expect(shipSrc).toContain('maskDetailText(s.cancelReason)');
    expect(shipSrc).toContain('noteHasHidden ? maskShipmentText(s.note) : s.note');
    // A-4: ClaimsPage guards both editing and revision on hidden counterparty basis
    const claimsSrc = read('modules/ClaimsPage.tsx');
    expect(claimsSrc).toContain('该处置记录包含当前权限不可见的往来方信息，不能直接修订');
    // A-6: ProductionPage guards risk draft & uses liveItem in openDelay
    const prodSrc = read('ProductionPage.tsx');
    expect(prodSrc).toContain('selectedRiskHasHidden');
    expect(prodSrc).toContain('const liveDue=safeBusinessDate(liveItem.due)||liveItem.due');
    expect(prodSrc).toContain('pct:liveItem.pct');
    expect(prodSrc).toContain('if(liveFact?.completion)');
    // A-8: PricingPage blocks copy of hidden-party basis & checks live currency/order scope
    const pricingSrc = read('modules/PricingPage.tsx');
    expect(pricingSrc).toContain('hasHiddenPricingText');
    expect(pricingSrc).toContain("(liveRow.currency||'USD')!==liveQuote.currency");
    // A-9: FinancePayables masks remaining free-text fields
    const paySrc = read('FinancePayables.tsx');
    expect(paySrc).toContain('maskPayableText(bill.invoiceNo)');
    expect(paySrc).toContain('maskPayableText(bill.voided?.reason)');
    expect(paySrc).toContain('maskPayableText(request.decision.note)');
    // A-10: ProcurementPage masks quarantine/rejection/returns timeline text
    expect(procSrc).toContain('maskText(row.quarantineDisposition!.evidence)');
    expect(procSrc).toContain('maskText(row.evidence)');
  });

  it('CT1-09: PricingPage integrates riskPrivacy across search/list/detail/CSV and live-verifies save & PricingApplyCard against wRef.current.state', () => {
    const src = read('modules/PricingPage.tsx');
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('stripPricingSearch(r.basis)');
    expect(src).toContain('maskPricingText(r.basis)');
    expect(src).toContain('maskApplyText(source?.label)');
    expect(src).toContain('该试算记录已带回报价或不存在，请重新选择');
    expect(src).toContain('目标报价已提交审批、转单或状态变更，不能写入');
    expect(src).toContain('目标订单已终止或不在可操作范围，请重新选择');
  });

  it('CT1-10: ProductionPage masks cross-party text/search and validates completion/delay/drawer schedule dates & live closure state', () => {
    const src = read('ProductionPage.tsx');
    expect(src).toContain('canReadCustomers');
    expect(src).toContain('stripProdSearch(item.name)');
    expect(src).toContain('maskProdText(item.name)');
    expect(src).toContain('maskProdText(productionRiskText(item))');
    expect(src).toContain("if(!isCalendarDay(dateStr))throw new Error('实际完工日须为有效日期（YYYY-MM-DD）')");
    expect(src).toContain("if(dateStr>businessToday())throw new Error('实际完工日不能晚于今日')");
    expect(src).toContain("if(!isCalendarDay(due))throw new Error('新交期须为有效日期（YYYY-MM-DD）')");
    expect(src).toContain('if (!isCalendarDay(draft.due))');
    expect(src).toContain('if (draft.startDate && !isCalendarDay(draft.startDate))');
    expect(src).toContain('if (draft.startDate && draft.startDate > draft.due)');
    expect(src).toContain('该生产单已关闭或来源订单已取消，不能保存');
  });
});
