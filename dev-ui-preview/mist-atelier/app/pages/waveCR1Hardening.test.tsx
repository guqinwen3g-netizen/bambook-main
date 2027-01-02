import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { financeRecords } from './FinanceWorkspace';
import { rfqLedgerExport, rfqLedgerRows } from './modules/SourcingRequests';

const PAGES_DIR = __dirname;
const read = (rel: string) => fs.readFileSync(path.join(PAGES_DIR, rel), 'utf8');

describe('Wave CR1 Frontend Hardening (CR1-01..CR1-10)', () => {
  it('CR1-01: FinanceWorkspace masks receipt/payment ref, general payment payee, search oracle, and payerBasis', () => {
    const state = createMistState({ id: () => 'id', now: '2027-01-01T08:00:00Z', actorName: '测试' }, 'empty');
    state.customers.push({ id: 'c1', code: 'C001', name: '隐秘客户服饰', country: 'US', city: '', industry: '', owner: 'A', ownerId: 'u1', grade: 'A', currency: 'USD', terms: '', incoterm: '', categories: [], since: '2026-01-01', creditLimit: 0, img: 'coat' } as any);
    state.market.suppliers.push({ id: 's1', code: 'S001', name: '机密面料染厂', type: '面料厂', country: 'CN', address: '绍兴柯桥东路88号', capabilities: [], capacity: 1000, capacityUnit: '米', leadDays: 15, status: 'active', contacts: [], note: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', fileIds: [] } as any);
    state.receipts.push(
      { id: 'r1', code: 'RC-1', date: '2026-12-01', payer: '隐秘客户服饰', amount: 1000, remaining: 500, currency: 'USD', ref: 'TT from 隐秘客户服饰 REF998', accountId: 'ba1', createdAt: '2026-12-01T00:00:00Z', actor: '财务' } as any,
      { id: 'r2', code: 'RC-2', date: '2026-12-04', payer: '某待归属付款方', amount: 300, remaining: 300, currency: 'USD', ref: '未归属流水 某待归属付款方', accountId: 'ba1', createdAt: '2026-12-04T00:00:00Z', actor: '财务' } as any,
    );
    state.allocations.push({ id: 'al1', receiptId: 'r1', invoiceId: 'inv1', amount: 500, currency: 'USD', createdAt: '2026-12-01', actor: '财务' } as any);
    state.payments.push(
      { id: 'p1', code: 'PAY-1', date: '2026-12-02', payee: '机密面料染厂', amount: 500, currency: 'CNY', ref: '付机密面料染厂加工费', accountId: 'ba1', createdAt: '2026-12-02T00:00:00Z', actor: '财务' } as any,
      { id: 'p2', code: 'PAY-2', date: '2026-12-03', payee: '某一般收款方', amount: 200, currency: 'CNY', ref: '冲回 PAY-0001', accountId: 'ba1', createdAt: '2026-12-03T00:00:00Z', actor: '财务' } as any,
    );
    // 无 suppliers:read 时，即使 state.payables 已初始化，一般付款收款方也须隐藏，且含供应商名附言脱敏，纯冲回凭证号保留
    const rowsNoSup = financeRecords(state, { canReadSuppliers: false, canReadCustomers: true, claimsHidden: false, payablesHidden: false });
    const pay1 = rowsNoSup.find(r => r.id === 'p1')!;
    const pay2 = rowsNoSup.find(r => r.id === 'p2')!;
    const rec1 = rowsNoSup.find(r => r.id === 'r1')!;
    const rec2 = rowsNoSup.find(r => r.id === 'r2')!;
    expect(pay1.party).toBe('已隐藏');
    expect(pay1.partyMasked).toBe(true);
    expect(pay1.ref).not.toContain('机密面料染厂');
    expect(pay1.refMasked).toBe(true);
    expect(pay2.party).toBe('已隐藏');
    expect(pay2.ref).toBe('冲回 PAY-0001');
    expect(pay2.refMasked).toBeFalsy();
    // 已核销归属客户的收款在客户侧全可见时附言可读；未归属收款在无 suppliers:read 时保守脱敏
    expect(rec1.ref).toContain('隐秘客户服饰');
    expect(rec2.party).toBe('已隐藏');
    expect(rec2.ref).not.toContain('某待归属付款方');

    // 无 customers:read 时，客户收款附言脱敏且标记 refMasked
    const rowsNoCust = financeRecords(state, { canReadSuppliers: true, canReadCustomers: false, claimsHidden: false, payablesHidden: false });
    const recMasked = rowsNoCust.find(r => r.id === 'r1')!;
    expect(recMasked.party).toBe('已隐藏');
    expect(recMasked.ref).not.toContain('隐秘客户服饰');
    expect(recMasked.refMasked).toBe(true);

    const fwSrc = read('FinanceWorkspace.tsx');
    expect(fwSrc).toContain('r.refMasked ? \'\' : stripRecordSearch(r.ref)');
    expect(fwSrc).toContain('maskAllocationBasis(a.payerBasis)');
    expect(fwSrc).toContain('!(canReadSuppliers && canReadCustomers && !claimsHidden && !payablesHidden)');
  });

  it('CR1-02..CR1-05: RelationsPage, DevIncomingSamples, DevSampleForms, and SampleRequests privacy & live validation guards', () => {
    const relSrc = read('modules/RelationsPage.tsx');
    expect(relSrc).toContain('const visibleAliases =');
    expect(relSrc).toContain('r.supplierRelationSource ? r.supplierRelationSource.customerAliases : r.aliases');
    expect(relSrc).toContain('maskRelationText(selected.hold.reason)');
    expect(relSrc).toContain('maskRelationText(r.hold?.reason)');
    expect(relSrc).toContain('maskDetailText(r.hold.reason)');
    expect(relSrc).toContain('maskDetailText(r.note)');

    const incSrc = read('DevIncomingSamples.tsx');
    expect(incSrc).toContain('maskSupplierLocation');
    expect(incSrc).toContain('maskIncomingLoc(p.location)');
    expect(incSrc).toContain('maskIncomingText(group.transfer.delivery.evidence)');
    expect(incSrc).toContain('实际收样日不能晚于今天');
    expect(incSrc).toContain('实际寄送日不能早于来样收样日');
    expect(incSrc).toContain('预计归还日不能早于实际寄送日');
    expect(incSrc).toContain('实际退回日不能早于实际寄送日');

    const formsSrc = read('DevSampleForms.tsx');
    expect(formsSrc).toContain('maskSampleLoc(sample.location)');
    expect(formsSrc).toContain('maskSampleLoc(item.location)');
    expect(formsSrc).toContain('maskDispatchRecipient(row)');
    expect(formsSrc).toContain('maskSampleText(row.receipt.feedback)');
    expect(formsSrc).toContain('签收日期不能晚于今天');
    expect(formsSrc).toContain('签收日期不能早于寄出日期');
    expect(formsSrc).toContain("dispatch.purpose !== 'testing' && dispatch.purpose !== 'rework'");

    const srSrc = read('modules/SampleRequests.tsx');
    expect(srSrc).toContain('liveStateRef');
    expect(srSrc).toContain('maskSupplierLocation(position.location, liveState, canReadSuppliersRef.current)');
    expect(srSrc).toContain('optionsOf: () => buildSampleOptions()');
    expect(srSrc).toContain("optionsOf: values => buildPositionOptions(text(values, 'sampleId'))");
    expect(srSrc).toContain('累计寄出数量不能超过申请数量');
    expect(srSrc).toContain('请上传发票原件');
    expect(srSrc).toContain('到期日不能早于开票日期');
    expect(srSrc).toContain('发票编号已使用');
  });

  it('CR1-06: SourcingRequests masks search/export/destinations and enforces live validation', () => {
    const state = createMistState({ id: () => 'id', now: '2027-01-01T08:00:00Z', actorName: '测试' }, 'empty');
    state.market.suppliers.push({ id: 's1', code: 'S1', name: '绝密印染集团', type: '面料厂', country: 'CN', address: '盛泽西环路99号', capabilities: [], capacity: 1000, capacityUnit: '米', leadDays: 10, status: 'active', contacts: [], note: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', fileIds: [] } as any);
    state.fulfillment.warehouses.push(
      { id: 'w-own', code: 'WH-OWN', name: '自有总仓', kind: 'own', custodian: 'company', active: true } as any,
      { id: 'w-sup', code: 'WH-SUP', name: '外协寄售仓', kind: 'supplier', custodian: 'supplier', supplierId: 's1', active: true } as any,
    );
    (state as any).rfqs = [
      {
        id: 'rfq1', code: 'RFQ-2026-001', orderId: '', lineId: '', devId: 'd1', kind: 'material', domain: 'fabric',
        description: '定制坯布（绝密印染集团工艺）', quantity: 500, unit: '米', currency: 'CNY', due: '2027-02-01',
        destination: '盛泽西环路99号', deadline: '2027-01-15', supplierIds: ['s1'], quotes: [], note: '', state: 'open',
        createdAt: '2027-01-01', actor: '采购',
      },
      {
        id: 'rfq2', code: 'RFQ-2026-002', orderId: '', lineId: '', devId: 'd1', kind: 'material', domain: 'fabric',
        description: '纯棉斜纹布', quantity: 300, unit: '米', currency: 'CNY', due: '2027-02-01',
        destination: '自有总仓', deadline: '2027-01-15', supplierIds: ['s1'], quotes: [], note: '', state: 'open',
        createdAt: '2027-01-01', actor: '采购',
      },
    ];
    // Search oracle blocked when !canReadSuppliers
    expect(rfqLedgerRows(state, 'fabric', '绝密印染集团', undefined, false, true)).toHaveLength(0);
    // Export masks supplier name & address, while keeping own warehouse exempt
    const exp = rfqLedgerExport(state, 'fabric', '', '2027-01-01', undefined, true, false, true);
    const row1 = exp.rows.find(r => r[0] === 'RFQ-2026-001')!;
    const row2 = exp.rows.find(r => r[0] === 'RFQ-2026-002')!;
    expect(String(row1[2])).not.toContain('绝密印染集团');
    expect(row1[6]).toBe('已隐藏');
    expect(row2[6]).toBe('自有总仓');

    const src = read('modules/SourcingRequests.tsx');
    expect(src).toContain('liveWsRef');
    expect(src).toContain('请至少邀请两家供应商报价');
    expect(src).toContain('报价截止日不能早于今天');
    expect(src).toContain('报价有效期不能早于今天');
    expect(src).toContain('承诺交期不能早于今天');
  });

  it('CR1-07..CR1-10: LetterOfCredits, DomesticInvoiceDialog, CustomerRelations, and QcWorkbenchPage guards', () => {
    const lcSrc = read('modules/LetterOfCredits.tsx');
    expect(lcSrc).toContain('还有未承付或未拒付的交单，不能注销');
    expect(lcSrc).toContain('注销日不能早于');
    expect(lcSrc).toContain('处理日不能早于不符点通知日');
    expect(lcSrc).toContain('信用证已过有效期，不能重新交单');
    expect(lcSrc).toContain('if (!live.canLinkReceipt)');
    expect(lcSrc).toContain('所选到账流水当前不可用于关联');

    const domSrc = read('modules/DomesticInvoiceDialog.tsx');
    expect(domSrc).toContain('canIssueInvoiceRef');
    expect(domSrc).toContain('到期日不能早于开票日期');
    expect(domSrc).toContain('开票日期不能晚于今天');
    expect(domSrc).toContain('不能早于发运日期');
    expect(domSrc).toContain('不能早于订单日期');
    expect(domSrc).toContain('该税务发票号已被其他有效发票使用');
    expect(domSrc).toContain('max={businessToday()}');

    const crmSrc = read('CustomerRelations.tsx');
    expect(crmSrc).toContain('canVoidRowLive(row)');
    expect(crmSrc).toContain('optionsOf: () => buildFollowUpLinkOptions()');
    expect(crmSrc).toContain('跟进时间须为已发生的实际时间');
    expect(crmSrc).toContain('下次跟进日不能早于今天');
    expect(crmSrc).toContain('canChangeOwnerRef.current');
    expect(crmSrc).toContain('预计成交日格式无效');
    expect(crmSrc).toContain('关联订单须存在至少一笔有效且已批准的订单');

    const qcSrc = read('modules/QcWorkbenchPage.tsx');
    expect(qcSrc).toContain('cleanQcSearch(fulfillmentSourceObjectTitle');
    expect(qcSrc).toContain('optionsOf: () => buildAssigneeOptions()');
    expect(qcSrc).toContain('optionsOf: () => buildPatrolProductionOptions()');
    expect(qcSrc).toContain('新检查日不能早于今天');
    expect(qcSrc).toContain('新检查日与原检查日相同');
    expect(qcSrc).toContain('实际检查时间不能晚于当前时间');
    expect(qcSrc).toContain('所选生产分支已关闭、未放行或不在当前板块可维护范围内');
    expect(qcSrc).toContain('parseStrictBusinessInstant(businessInputInstant(at))');
    expect(qcSrc).toContain('businessNow().getTime() + 1000');
    expect(qcSrc).toContain('当前账号没有本板块 QC 写入权限');
    expect(qcSrc).toContain('预计检查日格式无效');
    expect(qcSrc).toContain('所选接收 QC 不在当前可选成员列表中');

    // Red-team Part A polish regressions (A-1..A-15)
    const relSrc = read('modules/RelationsPage.tsx');
    expect(relSrc).toContain('aliasesProtected');
    expect(relSrc).toContain('noteProtected');
    expect(relSrc).toContain('aliasesProtected ? (current.aliases || [])');
    expect(relSrc).toContain('noteProtected ? (current.note || \'\')');
    expect(relSrc).toContain('searchableAliases');
    expect(relSrc).toContain('maskDetailText(x.basis)');
    expect(relSrc).toContain('maskDetailText(h.reason)');
    expect(relSrc).toContain("canReadSuppliers ? r : { ...r, supplierId: '' }");

    expect(crmSrc).toContain('allLinkedOrdersVisible');
    expect(crmSrc).toContain('parseStrictBusinessInstant(atIso)');
    expect(crmSrc).toContain('optionsOf: () => buildOwnerOptions()');

    const srSrc = read('modules/SampleRequests.tsx');
    expect(srSrc).toContain("optionsOf: values => buildPositionOptions(text(values, 'sampleId'))");
    expect(srSrc).toContain('样品寄出后才能开具样品费');
    expect(srSrc).toContain('样品费已开票');

    const rfqSrc = read('modules/SourcingRequests.tsx');
    expect(rfqSrc).toContain('optionsOf: () => buildSourceOptions()');
    expect(rfqSrc).toContain('报价已过有效期，请重新报价后再定标');
    expect(rfqSrc).toContain('maskRfqDestination(state, r.destination, canReadSuppliers, canReadCustomers');

    expect(lcSrc).toContain('信用证条款未发生变化');
    expect(lcSrc).toContain('信用证已取消，不能登记不符点处理');
    expect(lcSrc).toContain('当前交单状态不是不符点，不能登记不符点处理');
    expect(lcSrc).toContain('该信用证不在当前账号可操作范围内');

    const devSampleSrc = read('DevSampleForms.tsx');
    expect(devSampleSrc).not.toContain('if (!canReadCustomers && !canReadSuppliers) return uiText');

    expect(domSrc).toContain('所选发运记录已失效，请重新选择');
  });

  it('A-7: rfqLedgerExport masks direct-to-customer destination when customer read scope is absent while keeping company warehouse visible', () => {
    const state = createMistState({ id: () => 'id', now: '2027-01-01T08:00:00Z', actorName: '测试' }, 'empty');
    state.customers.push({ id: 'c1', code: 'C1', name: '机密服装品牌' } as any);
    state.fulfillment.warehouses.push({ id: 'w1', name: '上海自有总仓', custodian: 'company', active: true } as any);
    state.rfqs = [
      {
        id: 'rfq-c',
        code: 'RFQ-C',
        domain: 'fabric',
        description: '斜纹面料',
        quantity: 100,
        unit: '米',
        currency: 'CNY',
        due: '2027-02-01',
        deadline: '2027-01-15',
        destination: '直发机密服装品牌总部仓',
        supplierIds: ['s1'],
        quotes: [],
        state: 'open',
      } as any,
      {
        id: 'rfq-w',
        code: 'RFQ-W',
        domain: 'fabric',
        description: '斜纹面料2',
        quantity: 100,
        unit: '米',
        currency: 'CNY',
        due: '2027-02-01',
        deadline: '2027-01-16',
        destination: '上海自有总仓',
        supplierIds: ['s1'],
        quotes: [],
        state: 'open',
      } as any,
    ];
    const exported = rfqLedgerExport(state, 'fabric', '', '2027-01-01', undefined, true, true, false);
    const destByCode = Object.fromEntries(exported.rows.map(row => [row[0], row[6]]));
    expect(String(destByCode['RFQ-C'])).not.toContain('机密服装品牌');
    expect(destByCode['RFQ-W']).toBe('上海自有总仓');
  });
});
