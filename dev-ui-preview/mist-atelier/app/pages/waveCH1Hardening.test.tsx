// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { financeRecords } from './FinanceWorkspace';
import { maskRevalLineRef } from './FinanceBankAccounts';
import { costEvidenceRows } from './modules/CostEvidence';
import { sanitizeRiskRecordForDisplay, sanitizeRiskSignalForDisplay } from './modules/RisksPage';
import { buildFabricCostPricingBasis, FabricCostSnapshotDetailCard } from './modules/FabricCostingPanel';
import type { FabricCostSnapshot } from '../../../../server/src/shared/mistFabricCosting';
import type { RiskRecord, RiskSignal } from '../../../../server/src/shared/mistRisk';

const pagesDir = path.resolve(__dirname);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;
let mountedHost: HTMLDivElement | null = null;

function mountElement(el: React.ReactElement) {
  if (!mountedHost) {
    mountedHost = document.createElement('div');
    document.body.appendChild(mountedHost);
    mountedRoot = createRoot(mountedHost);
  }
  act(() => {
    mountedRoot!.render(el);
  });
}

afterEach(() => {
  if (mountedRoot) {
    act(() => { mountedRoot!.unmount(); });
    mountedRoot = null;
  }
  if (mountedHost) {
    mountedHost.remove();
    mountedHost = null;
  }
});

function makeBaseState(): MistState {
  const s = createMistState({ id: () => 'id-ch1', now: '2026-05-10T00:00:00Z', actorName: '测试员', actorId: 'u1' }, 'empty');
  s.customers = [{ id: 'c1', code: 'C-01', name: '示例秘密客户甲', country: 'US', city: 'NY', currency: 'USD', creditLimit: 0, status: 'active' } as any];
  s.market.suppliers = [{ id: 's1', code: 'S-01', name: '示例秘密工厂乙', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any];
  s.orders = [{ id: 'o1', code: 'SO-001', customerId: 'c1', customer: '示例秘密客户甲', type: 'fabric', currency: 'USD', amount: 1000, due: '2026-06-01', owner: '测试员', ownerId: 'u1', state: '执行中' } as any];
  return s;
}

describe('Wave CH1 前端权限脱敏与交互边界回归 (CH1-01..CH1-10)', () => {
  it('CH1-01: financeRecords 在 claimsHidden/payablesHidden 或未关联流水下严格 fail-closed 脱敏', () => {
    const state = makeBaseState();
    state.receipts = [
      { id: 'rc-cust', code: 'REC-1', date: '2026-05-01', payer: '示例秘密客户甲', amount: 500, remaining: 0, currency: 'USD', ref: 'R1', state: 'matched' } as any,
      { id: 'rc-unlinked', code: 'REC-2', date: '2026-05-02', payer: '示例秘密工厂乙', amount: 300, remaining: 300, currency: 'CNY', ref: 'R2', state: 'unmatched' } as any,
    ];
    state.allocations = [{ id: 'al-1', receiptId: 'rc-cust', invoiceId: 'inv-1', amount: 500, currency: 'USD', createdAt: '2026-05-01', actor: 'u1' } as any];
    state.payments = [
      { id: 'pm-gen', code: 'PAY-1', date: '2026-05-03', payee: '示例秘密工厂乙', amount: 200, currency: 'CNY', ref: '一般付款' } as any,
    ];

    // 即使 state.platform 存在但 claims 被裁剪(claimsHidden=true) 或无 suppliers:read，未关联收款与一般付款必须脱敏且标 partyMasked
    const maskedNoSup = financeRecords(state, { canReadSuppliers: false, canReadCustomers: true, claimsHidden: true, payablesHidden: false });
    expect(maskedNoSup.find(r => r.id === 'rc-cust')?.party).toBe('示例秘密客户甲');
    expect(maskedNoSup.find(r => r.id === 'rc-cust')?.partyMasked).toBeUndefined();
    expect(maskedNoSup.find(r => r.id === 'rc-unlinked')?.party).toBe('已隐藏');
    expect(maskedNoSup.find(r => r.id === 'rc-unlinked')?.partyMasked).toBe(true);
    expect(maskedNoSup.find(r => r.id === 'pm-gen')?.party).toBe('已隐藏');
    expect(maskedNoSup.find(r => r.id === 'pm-gen')?.partyMasked).toBe(true);

    const maskedPayablesHidden = financeRecords(state, { canReadSuppliers: true, canReadCustomers: true, claimsHidden: false, payablesHidden: true });
    expect(maskedPayablesHidden.find(r => r.id === 'pm-gen')?.party).toBe('已隐藏');
    expect(maskedPayablesHidden.find(r => r.id === 'pm-gen')?.partyMasked).toBe(true);

    const wsSrc = fs.readFileSync(path.join(pagesDir, 'FinanceWorkspace.tsx'), 'utf8');
    expect(wsSrc).toContain('financeRecords(state, { canReadSuppliers, canReadCustomers, claimsHidden, payablesHidden })');
    expect(wsSrc).toContain('!claimsHidden && Boolean(state?.platform)');
    expect(wsSrc).toContain("r.partyMasked ? '' : stripRecordSearch(r.party)");
    expect(wsSrc).toContain('supplierPayment = (!payablesHidden && canReadSuppliers)');
    expect(wsSrc).toContain('factoryUses=(!claimsHidden && canReadSuppliers && current?.receipt)');
  });

  it('CH1-02: maskRevalLineRef 按项目类型脱敏调汇预览与历史明细中的客户/供应商/到账付款方', () => {
    expect(maskRevalLineRef({ kind: 'receivable', ref: 'INV-001 · 示例秘密客户甲' }, { canReadCustomers: false })).toBe('INV-001 · 已隐藏');
    expect(maskRevalLineRef({ kind: 'payable', ref: 'AP-001 · 示例秘密工厂乙' }, { canReadSuppliers: false })).toBe('AP-001 · 已隐藏');
    expect(maskRevalLineRef({ kind: 'supplierUnapplied', ref: 'SP-001 · 示例秘密工厂乙' }, { canReadSuppliers: false })).toBe('SP-001 · 已隐藏');
    expect(maskRevalLineRef({ kind: 'unapplied', ref: 'REC-002 · 示例秘密工厂乙' }, { canReadCustomers: true, canReadSuppliers: false })).toBe('REC-002 · 已隐藏');
    expect(maskRevalLineRef({ kind: 'unapplied', ref: 'REC-002 · 示例秘密客户甲' }, { canReadCustomers: true, canReadSuppliers: true, claimsHidden: true })).toBe('REC-002 · 已隐藏');
    expect(maskRevalLineRef({ kind: 'payable', ref: 'AP-001 · 示例秘密工厂乙' }, { canReadSuppliers: true, payablesHidden: true })).toBe('AP-001 · 已隐藏');
    expect(maskRevalLineRef({ kind: 'supplierUnapplied', ref: 'SP-001 · 示例秘密工厂乙' }, { canReadSuppliers: true, payablesHidden: true })).toBe('SP-001 · 已隐藏');
    expect(maskRevalLineRef({ kind: 'bank', ref: 'BA-01 · 美元主户' }, { canReadCustomers: false, canReadSuppliers: false })).toBe('BA-01 · 美元主户');

    const bankSrc = fs.readFileSync(path.join(pagesDir, 'FinanceBankAccounts.tsx'), 'utf8');
    expect((bankSrc.match(/visibility=\{revalVisibility\}/g) || []).length).toBe(2);
    expect((bankSrc.match(/const revalVisibility: RevalLineVisibility/g) || []).length).toBe(1);
  });

  it('CH1-03: costEvidenceRows 按实时权限脱敏定价依据/BOM 成本并跳过隐藏定价/采购/付款节', () => {
    const state = makeBaseState();
    state.platform.boms = [{ id: 'bom-1', code: 'BOM-1', orderId: 'o1', description: '参考成本', currency: 'CNY', total: 88.5, state: 'Confirmed' } as any];
    state.platform.pricing = [{ id: 'pr-1', orderId: 'o1', basis: '原料 50 + 工费 20 + 利润 18%', currency: 'USD', finalUnitPrice: 15, createdAt: '2026-05-01' } as any];
    state.payments = [{ id: 'pm-1', code: 'PAY-1', date: '2026-05-02', payee: '示例秘密工厂乙', amount: 100, currency: 'CNY', ref: '备注' } as any];

    state.fulfillment.purchases = [{ id: 'po-1', code: 'PO-1', orderId: 'o1', supplier: '示例秘密工厂乙', description: '', quantity: 10, price: 20, currency: 'CNY', state: 'approved' } as any];
    state.invoices = [{ id: 'inv-1', code: 'INV-1', orderId: 'o1', customer: '示例秘密客户甲', amount: 500, open: 500, currency: 'USD', state: 'issued' } as any];

    const masked = costEvidenceRows(state, {
      canReadSuppliers: false,
      canReadCustomers: false,
      canReadBomCost: false,
      canReadPricingCost: false,
      canReadProfit: false,
      paymentsHidden: true,
    });
    const bomRow = masked.find(r => r.kind === 'reference');
    expect(bomRow?.costMasked).toBe(true);
    expect(bomRow?.amount).toBe(0);
    const pricingRow = masked.find(r => r.kind === 'pricing');
    expect(pricingRow?.description).toBe('已隐藏');
    expect(pricingRow?.descriptionMasked).toBe(true);
    const commitRow = masked.find(r => r.kind === 'commitment');
    expect(commitRow?.description).toBe('已隐藏');
    expect(commitRow?.descriptionMasked).toBe(true);
    const recRow = masked.find(r => r.kind === 'receivable');
    expect(recRow?.description).toBe('已隐藏');
    expect(recRow?.descriptionMasked).toBe(true);
    expect(masked.find(r => r.kind === 'unassigned')).toBeUndefined();

    const invHiddenRows = costEvidenceRows(state, { invoicesHidden: true });
    expect(invHiddenRows.find(r => r.kind === 'receivable')).toBeUndefined();

    const pricingHiddenRows = costEvidenceRows(state, { pricingHidden: true });
    expect(pricingHiddenRows.find(r => r.kind === 'pricing')).toBeUndefined();

    const costPageSrc = fs.readFileSync(path.join(pagesDir, 'modules/CostPage.tsx'), 'utf8');
    expect(costPageSrc).toContain("r.descriptionMasked?'':r.description");
    expect(costPageSrc).toContain('canReadBomCost,canReadPricingCost,canReadProfit');
    expect(costPageSrc).toContain('invoicesHidden');
  });

  it('CH1-04: PricingPage 与 FabricCostSnapshotDetailCard 在无成本/利润权限时脱敏 basis、佣金率与含税出厂价', () => {
    const pricingSrc = fs.readFileSync(path.join(pagesDir, 'modules/PricingPage.tsx'), 'utf8');
    expect(pricingSrc).toContain("rowSensitiveMasked(r)?'':stripPricingSearch(r.basis)");
    expect(pricingSrc).toContain("masked?uiText('已隐藏'):maskPricingText(r.basis)");
    expect(pricingSrc).toContain("masked||r.params?.profitMasked?uiText('已隐藏'):(r.params?.commissionRate??'')");
    expect(pricingSrc).toContain("const linkedFabricMasked=Boolean(costDenied||linkedFabricSnapshot?.result?.costBreakdownMasked)");

    const maskedSnap: FabricCostSnapshot = {
      id: 'fcs-1',
      code: 'FCS-001',
      standardId: 'std-1',
      standardName: '内部工厂标准',
      standardVersion: 1,
      createdAt: '2026-05-01T00:00:00Z',
      createdBy: 'u1',
      input: { meterWeightGsm: 240, yarnCount: 40, colorCount: 2, orderMeters: 500, fibers: [], fixedFinishIds: [], percentFinishIds: [], customSpecialFees: [] } as any,
      result: {
        costBreakdownMasked: true,
        finalExFactoryPriceCny: 68.42,
        rawMaterialCostCny: 30,
        totalProcessingFeeCny: 25,
        needsManualReview: false,
        reviewReasons: [],
      } as any,
    };
    mountElement(<FabricCostSnapshotDetailCard snapshot={maskedSnap} collapsible defaultExpanded />);
    expect(mountedHost!.textContent).toContain('已隐藏');
    expect(mountedHost!.textContent).not.toContain('68.42');

    // A-3: buildFabricCostPricingBasis 在无成本读权或 costBreakdownMasked 时绝不拼接含税出厂价
    const maskedBasis = buildFabricCostPricingBasis(
      { supplierName: '内部工厂标准', version: 1 },
      maskedSnap.input,
      maskedSnap.result,
      'FCS-001',
      '精纺羊绒',
      false,
      false,
    );
    expect(maskedBasis).not.toContain('68.42');
    expect(maskedBasis).not.toContain('内部工厂标准');

    // A-4: PricingPage 无利润权限不自动回填标准佣金率且隐藏标准参数佣金率
    expect(pricingSrc).toContain('formatStandardParamsText(standard,maskedStandard)');
    expect(pricingSrc).toContain('std&&!std.profitMasked&&!profitDenied&&!input.commissionRate.trim()');
  });

  it('CH1-05: RelationsPage 过滤纯供应商关系、RelationDetail 隔离供应商、跳过脱敏客户联系人检索并修复 PreviewSummary 反转三元', () => {
    const relSrc = fs.readFileSync(path.join(pagesDir, 'modules/RelationsPage.tsx'), 'utf8');
    expect(relSrc).toContain("const canReadSuppliers = session.hasPermission('suppliers:read');");
    expect(relSrc).toContain('const supplier = (r: MarketRelation) => (canReadSuppliers ? state?.market.suppliers.find(s => s.id === r.supplierId) : undefined);');
    expect(relSrc).toContain('supplier = canReadSuppliers ? state.market.suppliers.find(s => s.id === r.supplierId) : undefined');
    expect(relSrc).toContain('contacts = customerMasked ? [] : relationContacts(state, r)');
    expect(relSrc).toContain('(isCustomerMasked(r) ? [] : relationContacts(state, r))');
    expect(relSrc).toContain("{ label: '主联系人', value: isCustomerMasked(selected) ? uiText('仅负责人及同组可见') : main ?");
  });

  it('CH1-06: RisksPage 脱敏预警/台账/CSV 对方名称并动态化手工登记下拉选项与实时撤权关窗', () => {
    const state = makeBaseState();
    const signal: RiskSignal = {
      key: 'sig-1',
      type: 'credit',
      level: 'warning',
      title: '示例秘密客户甲 信用超限',
      basis: '客户 示例秘密客户甲 应收超限，关联供应商 示例秘密工厂乙',
      since: '2026-05-01',
      source: { kind: 'customer', id: 'c1', label: '示例秘密客户甲' },
    };
    const maskedSig = sanitizeRiskSignalForDisplay(signal, state, { canReadCustomers: false, canReadSuppliers: false });
    expect(maskedSig.title).not.toContain('示例秘密客户甲');
    expect(maskedSig.basis).not.toContain('示例秘密客户甲');
    expect(maskedSig.basis).not.toContain('示例秘密工厂乙');
    expect(maskedSig.source.label).toBe('已隐藏');

    const record: RiskRecord = {
      id: 'rk-1',
      title: '示例秘密工厂乙 交期延期',
      level: 'critical',
      state: 'InProgress',
      owner: '测试员',
      basis: '供应商 示例秘密工厂乙 延迟发运',
      plan: '督促 示例秘密工厂乙 补交',
      resolution: '',
      source: { kind: 'supplier', id: 's1' },
      createdAt: '2026-05-01T00:00:00Z',
      updatedAt: '2026-05-01T00:00:00Z',
    } as unknown as RiskRecord;
    const maskedRec = sanitizeRiskRecordForDisplay(record, state, { canReadCustomers: true, canReadSuppliers: false });
    expect(maskedRec.title).not.toContain('示例秘密工厂乙');
    expect(maskedRec.basis).not.toContain('示例秘密工厂乙');
    expect(maskedRec.plan).not.toContain('示例秘密工厂乙');

    const riskSrc = fs.readFileSync(path.join(pagesDir, 'modules/RisksPage.tsx'), 'utf8');
    expect(riskSrc).toContain('optionsOf: () => manualOptionsRef.current.customerOptions');
    expect(riskSrc).toContain('if (dialog && ((prev.canReadCustomers && !canReadCustomers) || (prev.canReadSuppliers && !canReadSuppliers)))');
    expect(riskSrc).toContain("initialValues: s ? { title: maskedSource ? '' : s.title");
    expect(riskSrc).toContain("initialValues: { plan: maskedPlan ? '' : (r.plan || '')");
  });

  it('CH1-07: ShippingPlansPanel 收货方仅在权限边沿跃迁时清空（不逐字拦截输入）且重置 factoryFilter', () => {
    const spSrc = fs.readFileSync(path.join(pagesDir, 'modules/ShippingPlansPanel.tsx'), 'utf8');
    expect(spSrc).toContain("if (!canReadSuppliers && factoryFilter !== 'all') setFactoryFilter('all');");
    expect(spSrc).toContain('if (!prev && consigneeProtected) {');
    expect(spSrc).not.toContain('if (!canReadCustomers) {\n      if (consignee !==');
  });

  it('CH1-08: ShipmentsPage Step 2 遮蔽收货方、无写权锁死编辑向导、筛选守卫与 forwarders 门禁', () => {
    const shSrc = fs.readFileSync(path.join(pagesDir, 'modules/ShipmentsPage.tsx'), 'utf8');
    expect(shSrc).toContain("{ label:'收货方', value:displayCustomer(effectiveConsignee) }");
    expect(shSrc).toContain('const blocked = !state || !canWriteOrders || busy || saving || hasPending || invalidSource;');
    expect(shSrc).toContain("if (!hasOrderContext && canReadCustomers && customerFilter !== 'all' && s.customerId !== customerFilter) return false;");
    expect(shSrc).toContain("const forwarders = !canReadCustomers ? [] : (state?.market.relations || [])");
    expect(shSrc).toContain("s.transport?.forwarderRelationId && !liveOpts.some(f => f.value === s.transport?.forwarderRelationId)");
  });

  it('CH1-09: ProductParts 脱敏客户专属款号、不因无 relations:read 误判停用、撤权自动关闭供应报价弹窗', () => {
    const ppSrc = fs.readFileSync(path.join(pagesDir, 'modules/ProductParts.tsx'), 'utf8');
    expect(ppSrc).toContain("value: !canReadCustomers ? uiText('已隐藏') : c.code");
    expect(ppSrc).toContain("const isCustomerActive = (cid: string) => canReadCustomers");
    expect(ppSrc).toContain("relationHoldReason(w.state, { customerId: boundCustomerId }, !canReadCustomers)");
    expect(ppSrc).toContain('if(!canSeeSourcePrice||!canReadSuppliers)setViewingTerms(null);');
  });

  it('CH1-10: OrderCreatePage 确认提交页脱敏确认邮件与冻结原因 & OrderSourceDialog 无 relations:read 不误杀在用客户开发版本', () => {
    const ocSrc = fs.readFileSync(path.join(pagesDir, 'OrderCreatePage.tsx'), 'utf8');
    expect(ocSrc).toContain("session.hasPermission('emails:read')");
    expect(ocSrc).toContain('confirmationEmailLabel(state,id,{canReadEmails,canReadCustomers,canReadSuppliers})');
    expect(ocSrc).toContain('relationHoldReason(state,{customerId:form.customerId},!canReadCustomers)');
    expect(ocSrc).toContain('!canReadCustomers && form.customerId && !selectableCustomers.some');

    const osSrc = fs.readFileSync(path.join(pagesDir, 'OrderSourceDialog.tsx'), 'utf8');
    expect(osSrc).toContain("if (!canReadCustomers) return id ? uiText('已隐藏') : uiText('客户不可用');");
    expect(osSrc).toContain("const customerActive = canReadCustomers");
    expect(osSrc).toContain("rel.customerId === dev.customerId && rel.status === 'archived'");
  });
});
