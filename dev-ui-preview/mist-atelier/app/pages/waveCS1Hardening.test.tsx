import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { costEvidenceRows } from './modules/CostEvidence';
import { developmentCsv } from './DevListPage';

const PAGES_DIR = __dirname;
const read = (rel: string) => fs.readFileSync(path.join(PAGES_DIR, rel), 'utf8');

describe('Wave CS1 Frontend Hardening (CS1-01..CS1-10)', () => {
  it('CS1-01: EmailsPage blocks hidden-counterparty draft edit/send, removes Search Oracle & DOM email leak, and validates follow-up due day', () => {
    const src = read('modules/EmailsPage.tsx');
    expect(src).toContain('stripHiddenForSearch');
    expect(src).toContain('draftHasHiddenCounterparty');
    expect(src).toContain('maskMailTextWithEmails');
    expect(src).toContain('maskMailAddr');
    expect(src).toContain('isCalendarDay(due.trim())');
    expect(src).not.toContain('data-recipient={item.address}');
    expect(src).toMatch(/draftHasHiddenCounterparty\(d\)[\s\S]*editDraft|if \(draftHasHiddenCounterparty\(d\)\)/);
  });

  it('CS1-02: ShippingPlansPanel masks consignee/port/note, eliminates Search Oracle, and aligns all 5 server guards', () => {
    const src = read('modules/ShippingPlansPanel.tsx');
    expect(src).toContain('maskSupplierLocation');
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('replaceHiddenCounterpartyNames');
    expect(src).toContain('const CONTINUOUS_PLAN_UNITS = new Set([\'米\', \'码\', \'公斤\'])');
    expect(src).toContain('consigneeProtected');
    expect(src).toContain('portProtected');
    expect(src).toContain('noteProtected');
    expect(src).toContain('isCalendarDay(trimmedTargetDate)');
    expect(src).toContain('shipmentTradeScopeConflict(liveState, cleanedOrderIds)');
    expect(src).toContain('补发货物与销售货物请分开排期');
    expect(src).toContain('shippingPlanLineStats(liveState, lineId, plan?.id)');
    expect(src).toContain('const exposureIncreased =');
    expect(src).toContain('relationHoldReason(liveState, { customerId: firstOrder.customerId }, !canReadCustomers)');
  });

  it('CS1-03: DocumentCenterPage guards supplier privacy on drafts, clears Search Oracle, and validates instant/calendarDay/live seals', () => {
    const src = read('modules/DocumentCenterPage.tsx');
    expect(src).toContain('stripDocHiddenForSearch');
    expect(src).toContain('(!canReadCustomers || !canReadSuppliers)');
    expect(src).toContain('(hadCust && !canReadCustomers) || (hadSup && !canReadSuppliers)');
    expect(src).toContain('isLiveConditionalDueOrder');
    expect(src).toContain('!isCalendarDay(rawDueDate)');
    expect(src).toContain('parseStrictBusinessInstant(rawAt)');
    expect(src).toContain('atMs > businessNow().getTime() + 1000');
    expect(src).toContain('optionsOf: () => sealSelectOptions(liveCdIssue.current.state)');
    expect(src).toContain('usableSeals(checked.state, session.user?.id).some(seal => seal.id === chosenSealId)');
  });

  it('CS1-04: CostEvidence masks unassigned payment refs (preserving pure reversal), BOM/purchase/pricing text, and clears Search Oracle', () => {
    const state = createMistState({ id: () => 'id', now: '2027-01-02T08:00:00Z', actorName: '测试' }, 'empty');
    state.customers.push({
      id: 'c1', code: 'C001', name: '隐秘服饰客户', country: 'US', city: '', industry: '',
      owner: 'A', ownerId: 'u1', grade: 'A', currency: 'USD', terms: '', incoterm: '',
      categories: [], since: '2026-01-01', creditLimit: 0, img: 'coat',
    } as any);
    state.market.suppliers.push({
      id: 's1', code: 'S001', name: '机密染整厂', type: '面料厂', country: 'CN', address: '',
      capabilities: [], capacity: 1000, capacityUnit: '米', leadDays: 15, status: 'active',
      contacts: [], note: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', fileIds: [],
    } as any);
    state.payments.push(
      { id: 'pay-1', code: 'PAY-001', date: '2026-12-10', payee: '未建档神秘加工厂', amount: 800, currency: 'CNY', ref: '付未建档神秘加工厂样布费', accountId: 'ba1', createdAt: '2026-12-10', actor: '财务' } as any,
      { id: 'pay-2', code: 'PAY-002', date: '2026-12-11', payee: '普通收款人', amount: -800, currency: 'CNY', ref: '冲回 PAY-001', accountId: 'ba1', createdAt: '2026-12-11', actor: '财务' } as any,
    );
    state.platform.boms.push({
      id: 'bom-1', code: 'BOM-001', state: 'Confirmed', description: '隐秘服饰客户 专供 · 机密染整厂 坯布',
      currency: 'CNY', lines: [], labor: 10, overhead: 5, total: 15, orderId: '', productId: '',
    } as any);
    state.platform.pricing.push({
      id: 'pr-1', code: 'PRC-001', basis: '隐秘服饰客户 比价 机密染整厂',
      currency: 'USD', finalUnitPrice: 12.5, purchaseCostCny: 60, refundRate: 13, exchangeRate: 7.2,
      profitMargin: 15, commissionRate: 0, orderId: '', createdAt: '2026-12-12',
    } as any);

    const rowsHidden = costEvidenceRows(state, { canReadSuppliers: false, canReadCustomers: false });
    const pay1 = rowsHidden.find(r => r.id === 'unassigned:pay-1')!;
    const pay2 = rowsHidden.find(r => r.id === 'unassigned:pay-2')!;
    const bom1 = rowsHidden.find(r => r.id === 'reference:bom-1')!;
    const pr1 = rowsHidden.find(r => r.id === 'pricing:pr-1')!;

    expect(pay1.description).not.toContain('未建档神秘加工厂');
    expect(pay1.searchDescription).not.toContain('未建档神秘加工厂');
    expect(pay1.searchDescription).not.toContain('已隐藏');
    expect(pay2.description).toContain('冲回 PAY-001');
    expect(bom1.description).not.toContain('隐秘服饰客户');
    expect(bom1.description).not.toContain('机密染整厂');
    expect(bom1.searchDescription).not.toContain('已隐藏');
    expect(pr1.description).not.toContain('隐秘服饰客户');
    expect(pr1.description).not.toContain('机密染整厂');
    expect(pr1.searchDescription).not.toContain('已隐藏');

    // 持双读权完整可见
    const rowsVisible = costEvidenceRows(state, { canReadSuppliers: true, canReadCustomers: true });
    expect(rowsVisible.find(r => r.id === 'unassigned:pay-1')!.description).toContain('付未建档神秘加工厂样布费');
    expect(rowsVisible.find(r => r.id === 'reference:bom-1')!.description).toContain('隐秘服饰客户');

    const costPageSrc = read('modules/CostPage.tsx');
    expect(costPageSrc).toContain('r.searchDescription');
  });

  it('CS1-05: FinanceCloseout & FinanceSettlements mask transfer/cancellation/evidence/dispute text and use shared maskSupplierLocation', () => {
    const closeoutSrc = read('FinanceCloseout.tsx');
    expect(closeoutSrc).toContain('isCalendarDay(date)');
    expect(closeoutSrc).toContain('maskCloseoutText(t.description)');
    expect(closeoutSrc).toContain('maskResidualText(r.cancelled.reason)');
    expect(closeoutSrc).toContain('maskResidualText(m.reference)');
    expect(closeoutSrc).toContain('maskRef(d.reference)');

    const settlementSrc = read('FinanceSettlements.tsx');
    expect(settlementSrc).toContain('maskSupplierLocation(r.location, state, canReadSuppliers');
    expect(settlementSrc).toContain('maskText(st.note)');
    expect(settlementSrc).toContain('maskText(st.confirmation.adjustReason)');
    expect(settlementSrc).toContain('maskText(st.returned.reason)');
    expect(settlementSrc).toContain('maskText(r.evidence)');
    expect(settlementSrc).toContain('maskSubmitText(r.evidence.trim())');
    expect(settlementSrc).toContain('maskConfirmText(row.description)');
  });

  it('CS1-06: DevBilling masks factory postage labels & charge descriptions and validates calendarDay, customer blocker, pending request, and invoice code uniqueness', () => {
    const src = read('DevBilling.tsx');
    expect(src).toContain('maskBillingText(row.label)');
    expect(src).toContain('maskBillingText(row.description)');
    expect(src).toContain("action === 'charge' && developmentInitiator(dev.values) !== 'internal'");
    expect(src).toContain("liveDev?.billing?.request?.state === 'pending'");
    expect(src).toContain('!isCalendarDay(trimmedDate)');
    expect(src).toContain('!inv.voidedAt && inv.code.trim().toUpperCase() === numberKey');
  });

  it('CS1-07: BomPage integrates riskPrivacy, blocks masked draft editing, clears Search Oracle, and resolves live anchor options', () => {
    const src = read('modules/BomPage.tsx');
    expect(src).toContain('collectHiddenCounterpartyNames');
    expect(src).toContain('stripBomHiddenForSearch');
    expect(src).toContain('isBomProtected');
    expect(src).toContain('optionsOf: () => [{ value: \'\', label: \'请选择\' }, ...anchorEntriesFor(r, wRef.current.state)');
    expect(src).toContain('const anchorChanged = !r || selectedAnchor !== initialAnchor');
    expect(src).toContain('anchorEntriesFor(r, liveState, true)');
    expect(src).toContain('所选适用对象已不可用或不存在，请重新选择');
    expect(src).toContain('所选订单已终止或不存在，请重新选择');
    expect(src).toContain('所选产品已归档或不存在，请重新选择');
    expect(src).toContain('所选开发案已取消或不存在，请重新选择');
    expect(src).toContain('<BomSourceAnchors row={r} maskText={maskBomText} />');
  });

  it('CS1-08: QuotationsPage masks detail/banners/evidence/export, clears Search Oracle, and adds live submit & convert guards', () => {
    const src = read('modules/QuotationsPage.tsx');
    expect(src).toContain('stripQuoteHiddenForSearch');
    expect(src).toContain('maskDetailText(q.note)');
    expect(src).toContain('maskDetailText(q.deliveryEvidence)');
    expect(src).toContain('maskDetailText(q.responseEvidence)');
    expect(src).toContain('maskDetailText(l.name)');
    expect(src).toContain('maskQuoteText(q.deliveryTerms)');
    expect(src).toContain('maskConvertText(c.line.name)');
    expect(src).toContain('!isCalendarDay(due.trim())');
    expect(src).toContain('c.family && c.family !== type');
    expect(src).toContain('已有新版本 ${newer.code}，请基于最新版本转订单');
    expect(src).toContain('报价已不存在或无权查看，请刷新后核对');
    expect(src).toContain('liveQuoteRef.current');
  });

  it('CS1-09: DevListPage masks dev/draft/fabric lists & CSV, prevents protected overwrite, validates due calendarDay, and checks supplier/product status on approve', () => {
    const csvHidden = developmentCsv(
      [{ id: 'd1', code: 'DEV-1', name: '隐秘客户服饰 联名风衣', style: 'ST-机密染厂', customer: '隐秘客户服饰', owner: '张三', due: '2026-12-01', stage: 1, state: '打样中', ver: 'V1', factory: '机密染厂' }],
      false,
      false,
      ['隐秘客户服饰', '机密染厂'],
    );
    expect(csvHidden).not.toContain('隐秘客户服饰');
    expect(csvHidden).not.toContain('机密染厂');

    const csvVisible = developmentCsv(
      [{ id: 'd1', code: 'DEV-1', name: '隐秘客户服饰 联名风衣', style: 'ST-机密染厂', customer: '隐秘客户服饰', owner: '张三', due: '2026-12-01', stage: 1, state: '打样中', ver: 'V1', factory: '机密染厂' }],
      true,
      true,
      [],
    );
    expect(csvVisible).toContain('隐秘客户服饰');
    expect(csvVisible).toContain('机密染厂');

    const src = read('DevListPage.tsx');
    expect(src).toContain('stripDevHiddenForSearch');
    expect(src).toContain('isFabricProtected');
    expect(src).toContain("(action==='create'||action==='update')&&!isCalendarDay(trimmedDue)");
    expect(src).toContain('寻样任务状态已更新，请刷新后核对');
    expect(src).toContain('所选候选供应商已停用或不可用，不能确认寻样结果');
    expect(src).toContain('所选候选面料档案已归档或不存在，不能确认寻样结果');
  });

  it('CS1-10: OrderCreatePage fixes inverted isCalendarDay guard & OrderDetailPage adds edit validations and applies maskOrderText', () => {
    const createSrc = read('OrderCreatePage.tsx');
    expect(createSrc).toContain("!isCalendarDay(form.due.trim())");
    expect(createSrc).toContain("form.orderDate.trim() && !isCalendarDay(form.orderDate.trim())");
    expect(createSrc).toContain("line.due?.trim() && !isCalendarDay(line.due.trim())");

    const detailSrc = read('OrderDetailPage.tsx');
    expect(detailSrc).toContain('requiresIntegerGarmentQty(order.type,line.unit)');
    expect(detailSrc).toContain('!isCalendarDay(values.due.trim())');
    expect(detailSrc).toContain('!isCalendarDay(nextDue)');
    expect(detailSrc).toContain('nextOrderDate&&!isCalendarDay(nextOrderDate)');
    expect(detailSrc).toContain('出运前累计收款比例不得低于定金比例');
    expect(detailSrc).toContain('maskOrderText(line.name)');
    expect(detailSrc).toContain('maskOrderText(line.style)');
    expect(detailSrc).toContain('maskOrderText(line.note)');
    expect(detailSrc).toContain('maskOrderText(governance.changeDraft.reason)');
    expect(detailSrc).toContain('maskOrderText(round.note||round.reason)');
  });
});
