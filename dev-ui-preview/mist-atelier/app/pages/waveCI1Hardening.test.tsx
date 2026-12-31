// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { collectHiddenCounterpartyNames, isRiskSourceHidden, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { moduleSearchRecords } from '../runtime/search';
import { mistMyTasks, mistWorkQueue } from '../runtime/workQueue';
import { sanitizeLocalReviewTask } from './ApprovalsPage';
import { maskRevalLineRef } from './FinanceBankAccounts';
import { monthlyVouchers } from '../../../../server/src/shared/mistVoucherExport';
import type { MistReviewTask } from '../../../../server/src/shared/mistReview';

const pagesDir = path.resolve(__dirname);

function makeState(): MistState {
  const s = createMistState({ id: () => 'ci1', now: '2026-06-15T00:00:00Z', actorName: '测试员', actorId: 'u1' }, 'empty');
  s.customers = [
    { id: 'c1', code: 'C-01', name: '示例隐秘客户甲', country: 'US', city: 'NY', currency: 'USD', creditLimit: 0, status: 'active' } as any,
  ];
  s.market.suppliers = [
    { id: 's1', code: 'S-01', name: '示例隐秘工厂乙', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c', name: '示例隐秘客户甲', category: 'Customer', customerId: 'c1', status: 'active', aliases: ['甲别名'] } as any,
    { id: 'rel-s', name: '示例隐秘工厂乙', category: 'Supplier', supplierId: 's1', status: 'active', aliases: ['乙别名'] } as any,
    { id: 'rel-dual', name: '示例双身份往来丙', category: 'Customer', customerId: 'c2', supplierId: 's2', status: 'active', aliases: [] } as any,
  ];
  s.orders = [
    { id: 'o1', code: 'SO-001', customerId: 'c1', customer: '示例隐秘客户甲', type: 'fabric', currency: 'USD', amount: 1000, due: '2026-07-01', owner: '测试员', ownerId: 'u1', state: '执行中' } as any,
  ];
  return s;
}

describe('Wave CI1 前端权限脱敏、风控与交互闭环回归 (CI1-01..CI1-10)', () => {
  it('CI1-01: FinanceLedgers 调汇凭证预览/导出脱敏客户与供应商，并在 payablesHidden 时隐藏应付页签且切回凭证页签', () => {
    const state = makeState();
    state.fxRevaluations = [
      {
        id: 'fxr-1',
        code: 'FXR-2026-06',
        month: '2026-06',
        monthEnd: '2026-06-30',
        at: '2026-06-30T10:00:00Z',
        actor: '测试财务',
        baseCurrency: 'CNY',
        rates: { USD: 7.2 },
        totalDiff: 45,
        lines: [
          { kind: 'receivable', ref: 'INV-001 · 示例隐秘客户甲', currency: 'USD', amount: 100, bookRate: 7.1, closingRate: 7.2, diff: 10 },
          { kind: 'payable', ref: 'AP-001 · 示例隐秘工厂乙', currency: 'USD', amount: 200, bookRate: 7.1, closingRate: 7.2, diff: -20 },
          { kind: 'unapplied', ref: 'REC-001 · 示例隐秘工厂乙', currency: 'USD', amount: 50, bookRate: 7.1, closingRate: 7.2, diff: 5 },
          { kind: 'bank', ref: 'BA-01 · 美元主户', currency: 'USD', amount: 500, bookRate: 7.1, closingRate: 7.2, diff: 50 },
        ],
      } as any,
    ];
    const maskedState = {
      ...state,
      fxRevaluations: state.fxRevaluations.map(entry => ({
        ...entry,
        lines: (entry.lines || []).map(line => ({
          ...line,
          ref: maskRevalLineRef(line, { canReadCustomers: false, canReadSuppliers: false, claimsHidden: true, payablesHidden: true }),
        })),
      })),
    };
    const vouchers = monthlyVouchers(maskedState, '2026-06');
    const summaryText = vouchers.map(v => `${v.summary} ${v.debit} ${v.credit}`).join('\n');
    expect(summaryText).not.toContain('示例隐秘客户甲');
    expect(summaryText).not.toContain('示例隐秘工厂乙');
    expect(summaryText).toContain('BA-01 · 美元主户');

    const src = fs.readFileSync(path.join(pagesDir, 'FinanceLedgers.tsx'), 'utf8');
    expect(src).toContain('maskRevalLineRef(l, { canReadCustomers, canReadSuppliers, claimsHidden, payablesHidden })');
    expect(src).toContain("(payablesHidden && tab !== 'vouchers')) setTab('vouchers')");
  });

  it('CI1-02: ApprovalsPage 利润/成本权限严格对齐后端，覆盖 orderChange 并在无权时脱敏关联对象名', () => {
    const state = makeState();
    state.invoices = [{ id: 'inv-1', code: 'INV-1', customer: '示例隐秘客户甲', amount: 100, open: 100, currency: 'USD', state: 'issued' } as any];
    state.payables.bills = [{ id: 'bill-1', code: 'AP-1', supplier: '示例隐秘工厂乙', amount: 50, open: 50, currency: 'CNY', state: 'open' } as any];

    const task: MistReviewTask = {
      id: 'oc-1',
      kind: 'order',
      entityId: 'o1',
      title: '订单变更 · 示例隐秘客户甲 · 示例隐秘工厂乙 · 毛利率 22% · 净成本 10',
      requesterId: 'u2',
      reviewerIds: ['u1'],
      status: 'pending',
      submittedAt: '2026-06-15T00:00:00Z',
      requiredPermission: 'orders:approve',
      target: { view: 'orders/detail', id: 'o1' },
      details: [
        { label: '定价试算', value: '净成本 10 USD · 毛利率 25%' },
        { label: '报价底价线', value: '18%' },
        { label: '核算依据', value: '面料单价 30' },
        { label: '说明', value: '示例隐秘客户甲 与 示例隐秘工厂乙，参考成本 88，毛利 18%，内部加价比例 12%\n其他可见备注' },
      ],
      decision: { actor: '主管', at: '2026-06-15T01:00:00Z', note: '示例隐秘客户甲 成本价 88 毛利率 18%' },
    };

    const sanitized = sanitizeLocalReviewTask(task, {
      canReadCustomers: false,
      canReadSuppliers: false,
      canReadProcurementPrice: false,
      canReadProfit: false,
      canReadCost: false,
      canReadEmails: false,
    }, state);

    expect(sanitized.title).not.toContain('示例隐秘客户甲');
    expect(sanitized.title).not.toContain('示例隐秘工厂乙');
    expect(sanitized.title).not.toContain('22%');
    expect(sanitized.title).not.toContain('净成本');
    expect(sanitized.details[0].value).toBe('已隐藏');
    expect(sanitized.details[1].value).toBe('已隐藏');
    expect(sanitized.details[2].value).toBe('已隐藏');
    expect(sanitized.details[3].value).not.toContain('88');
    expect(sanitized.details[3].value).not.toContain('18%');
    expect(sanitized.details[3].value).not.toContain('12%');
    expect(sanitized.details[3].value).toContain('其他可见备注');
    expect(sanitized.details[3].value).not.toContain('示例隐秘客户甲');
    expect(sanitized.details[3].value).not.toContain('示例隐秘工厂乙');
    expect(sanitized.decision?.note).not.toContain('示例隐秘客户甲');
    expect(sanitized.decision?.note).not.toContain('88');
    expect(sanitized.decision?.note).not.toContain('18%');

    const src = fs.readFileSync(path.join(pagesDir, 'ApprovalsPage.tsx'), 'utf8');
    expect(src).toContain("const canReadProfit = hasPerm('sensitive:profit');");
    expect(src).not.toContain("canReadProfit = hasPerm('sensitive:profit') || hasPerm('pricing:admin')");
    expect(src).toContain("hasPerm('sensitive:cost') || hasPerm('pricing:read') || hasPerm('reports:admin') || hasPerm('quotations:approve')");
  });

  it('CI1-03: moduleSearchRecords 按 suppliers:read 过滤供应商、隐藏无权来源风险并脱敏风险标题与关键词', () => {
    const state = makeState();
    state.platform.risks = [
      { id: 'rk-sup', code: 'RK-1', title: '示例隐秘工厂乙 交期预警', state: 'Open', level: 'warning', ownerId: 'u1', source: { kind: 'supplier', id: 's1', label: '示例隐秘工厂乙' }, createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' } as any,
      { id: 'rk-cust', code: 'RK-2', title: '示例隐秘客户甲 信用预警', state: 'Open', level: 'warning', ownerId: 'u1', source: { kind: 'customer', id: 'c1', label: '示例隐秘客户甲' }, createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' } as any,
      { id: 'rk-ord', code: 'RK-3', title: 'SO-001 示例隐秘客户甲 / 示例隐秘工厂乙 协同风险', state: 'Open', level: 'warning', ownerId: 'u1', source: { kind: 'order', id: 'o1', label: 'SO-001' }, createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' } as any,
    ];

    const noSupNoCust = moduleSearchRecords(
      state,
      () => true,
      { canReadSuppliers: false, canReadCustomers: false },
    );
    expect(noSupNoCust.some(r => r.view === 'suppliers')).toBe(false);
    expect(noSupNoCust.some(r => r.id === 'rk-sup')).toBe(false);
    expect(noSupNoCust.some(r => r.id === 'rk-cust')).toBe(false);
    const ordRisk = noSupNoCust.find(r => r.id === 'rk-ord');
    expect(ordRisk).toBeTruthy();
    expect(ordRisk!.label).not.toContain('示例隐秘客户甲');
    expect(ordRisk!.label).not.toContain('示例隐秘工厂乙');
    expect(ordRisk!.keywords).not.toContain('示例隐秘客户甲');
    expect(ordRisk!.keywords).not.toContain('示例隐秘工厂乙');

    const custOnly = moduleSearchRecords(
      state,
      () => true,
      { canReadSuppliers: false, canReadCustomers: true },
    );
    expect(custOnly.some(r => r.id === 'rel-c')).toBe(true);
    expect(custOnly.some(r => r.id === 'rel-dual')).toBe(false);
    expect(custOnly.some(r => r.id === 'rk-sup')).toBe(false);
    expect(custOnly.some(r => r.id === 'rk-cust')).toBe(true);
  });

  it('CI1-04: mistWorkQueue 跳过无权来源风险并对剩余风险标题与来源标签执行客户/供应商脱敏', () => {
    const state = makeState();
    state.platform.risks = [
      { id: 'rk-sup', code: 'RK-1', title: '示例隐秘工厂乙 交期风险', state: 'Open', level: 'warning', ownerId: 'u1', source: { kind: 'supplier', id: 's1', label: '示例隐秘工厂乙' }, createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' } as any,
      { id: 'rk-cust', code: 'RK-2', title: '示例隐秘客户甲 账期风险', state: 'Open', level: 'warning', ownerId: 'u1', source: { kind: 'customer', id: 'c1', label: '示例隐秘客户甲' }, createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' } as any,
      { id: 'rk-ord', code: 'RK-3', title: 'SO-001 示例隐秘客户甲 · 示例隐秘工厂乙 进度风险', state: 'Open', level: 'warning', ownerId: 'u1', source: { kind: 'order', id: 'o1', label: 'SO-001 · 示例隐秘客户甲' }, createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' } as any,
    ];

    const queue = mistWorkQueue(state, {
      canRead: () => true,
      me: 'u1',
      today: '2026-06-15',
      canReadCustomers: false,
      canReadSuppliers: false,
    });
    expect(queue.some(i => i.id === 'risk:rk-sup')).toBe(false);
    expect(queue.some(i => i.id === 'risk:rk-cust')).toBe(false);
    const ordItem = queue.find(i => i.id === 'risk:rk-ord');
    expect(ordItem).toBeTruthy();
    expect(ordItem!.title).not.toContain('示例隐秘客户甲');
    expect(ordItem!.title).not.toContain('示例隐秘工厂乙');
    expect(ordItem!.meta).not.toContain('示例隐秘客户甲');
    expect(ordItem!.meta).toContain('SO-001');

    // A-5: customer-handover 在 !canReadCustomers 且 state.customers 裁剪为空时不泄露原客户名
    state.customers = [];
    state.tasks.push({
      id: 't-handover',
      title: '接手客户 示例隐秘客户甲 的业务',
      due: '2026-06-20',
      done: false,
      kind: 'customer-handover',
      assigneeIds: ['u1'],
      target: { view: 'relations', id: 'rel-c' },
    } as any);
    const myTasks = mistMyTasks(state, {
      me: 'u1',
      can: () => true,
      canRead: () => true,
      canReadCustomers: false,
      canReadSuppliers: false,
    });
    const handoverTask = myTasks.find(t => t.id === 't-handover');
    expect(handoverTask).toBeTruthy();
    expect(handoverTask!.title).not.toContain('示例隐秘客户甲');
    expect(handoverTask!.title).toContain('已隐藏');
  });

  it('CI1-05: QuoteMarginFloorPanel 与 PricingParamsPanel 实时按 sensitive:profit 隐藏底价毛利率与原因', () => {
    const floorSrc = fs.readFileSync(path.join(pagesDir, 'modules/QuoteMarginFloorPanel.tsx'), 'utf8');
    const paramsSrc = fs.readFileSync(path.join(pagesDir, 'modules/PricingParamsPanel.tsx'), 'utf8');
    expect(floorSrc).toContain("const canReadProfit = session.hasPermission('sensitive:profit');");
    expect(floorSrc).toContain("hasFloorValue(r) ? `${r.minMarginPercent}%` : uiText('已隐藏')");
    expect(floorSrc).toContain("hasFloorValue(cur) ? `${cur.minMarginPercent}%` : uiText('已隐藏')");
    expect(floorSrc).toContain("hasFloorValue(r) ? r.reason : uiText('已隐藏')");
    expect(paramsSrc).toContain("const canReadProfit = session.hasPermission('sensitive:profit');");
    expect(paramsSrc).toContain('canReadProfit && !r.profitMasked');
  });

  it('CI1-06: QuotationsPage 与 MarketingModulePage 在 !canReadCustomers 裁剪 state.customers 时不误报客户不存在/已停用', () => {
    const qSrc = fs.readFileSync(path.join(pagesDir, 'modules/QuotationsPage.tsx'), 'utf8');
    const mSrc = fs.readFileSync(path.join(pagesDir, 'modules/MarketingModulePage.tsx'), 'utf8');
    expect(qSrc).toContain('!canReadCustomers');
    expect(mSrc).toContain('!canReadCustomers');
    expect(qSrc).toContain("status === 'archived'");
    expect(mSrc).toContain("status === 'archived'");
  });

  it('CI1-07: DevIncomingSamples 按 canReadCustomers 脱敏客户来样提供方与联系人，且保留内部需求方可见', () => {
    const src = fs.readFileSync(path.join(pagesDir, 'DevIncomingSamples.tsx'), 'utf8');
    expect(src).toContain("canReadCustomers=!session||typeof session.hasPermission!=='function'||session.hasPermission('relations:read')===true");
    expect(src).toContain("(chosen.incoming.providerKind==='internal'||canReadCustomers)?chosen.incoming.providerName:uiText('已隐藏')");
    expect(src).toContain("(chosen.incoming.providerKind==='internal'||canReadCustomers)?chosen.incoming.contact:uiText('已隐藏')");
  });

  it('CI1-08: OrderActualCostPanel 按 canReadSuppliers 门控转应付入口、供应商候选并撤权自关弹窗', () => {
    const src = fs.readFileSync(path.join(pagesDir, 'modules/OrderActualCostPanel.tsx'), 'utf8');
    expect(src).toContain("const canReadSuppliers = !optionalSession || optionalSession.hasPermission('suppliers:read');");
    expect(src).toContain('const payingWritable = !paying || (canReadSuppliers && isExpenseWritable(paying));');
    expect(src).toContain('const eligibleSuppliers = canReadSuppliers ? (state.market?.suppliers || [])');
    expect(src).toContain('open={!!paying && canReadSuppliers}');
  });

  it('CI1-09: LetterOfCredits 含 claimsHidden 收款方脱敏与动态候选刷新，FinanceMultiAllocate 在 !canReadCustomers 禁用同客户反推', () => {
    const lcSrc = fs.readFileSync(path.join(pagesDir, 'modules/LetterOfCredits.tsx'), 'utf8');
    const maSrc = fs.readFileSync(path.join(pagesDir, 'FinanceMultiAllocate.tsx'), 'utf8');
    expect(lcSrc).toContain("const claimsHidden = !session ? false : (!session.hasPermission('aftersales:read' as never)");
    expect(lcSrc).toContain('liveLinkStateRef');
    expect(lcSrc).toContain('optionsOf:');
    expect(maSrc).toContain('if (!canReadCustomers) return false;');
    expect(maSrc).toContain("if (!canReadCustomers && scope === 'only') setScope('prefer');");
  });

  it('CI1-10: CustomerStatements 按 canReadCustomers 隔离作用域并撤权中止，HomePage 兜底动态按权限过滤且脱敏', () => {
    const csSrc = fs.readFileSync(path.join(pagesDir, 'modules/CustomerStatements.tsx'), 'utf8');
    expect(csSrc).toContain("const statementScopeKey = `${session.sessionKey}:${w.workspace?.id || ''}:${canReadCustomers ? '1' : '0'}`;");
    expect(csSrc).toContain('if (!canReadCustomers) abortPendingOpens();');
    const hpSrc = fs.readFileSync(path.join(pagesDir, 'HomePage.tsx'), 'utf8');
    const evSrc = fs.readFileSync(path.join(pagesDir, '../runtime/eventVisibility.ts'), 'utf8');
    expect(hpSrc).toContain('collectHiddenCounterpartyNames(state, { canReadCustomers, canReadSuppliers })');
    expect(hpSrc).toContain('visibleWorkspaceEvents(state?.events');
    expect(evSrc).toContain('replaceHiddenCounterpartyNames(event.text, hiddenNames)');
    expect(evSrc).toContain('canOpenMistView');

    // riskPrivacy 纯函数对双身份双向豁免、大小写不敏感与 signalKey 判定核验 (A-2)
    const state = makeState();
    state.customers.push({ id: 'c-acme', code: 'C-A', name: 'Acme Textile', country: 'US', city: 'NY', currency: 'USD', creditLimit: 0, status: 'active' } as any);
    const namesNoSup = collectHiddenCounterpartyNames(state, { canReadCustomers: true, canReadSuppliers: false });
    expect(namesNoSup).toContain('示例隐秘工厂乙');
    expect(namesNoSup).not.toContain('示例隐秘客户甲');
    expect(namesNoSup).not.toContain('示例双身份往来丙');
    const namesNoCust = collectHiddenCounterpartyNames(state, { canReadCustomers: false, canReadSuppliers: true });
    expect(namesNoCust).toContain('Acme Textile');
    expect(namesNoCust).not.toContain('示例双身份往来丙');
    expect(replaceHiddenCounterpartyNames('涉及 ACME TEXTILE 订单', namesNoCust)).toBe('涉及 已隐藏 订单');
    expect(replaceHiddenCounterpartyNames('涉及 示例隐秘工厂乙 延误', namesNoSup)).toBe('涉及 已隐藏 延误');
    expect(isRiskSourceHidden(state, undefined, { canReadCustomers: false, canReadSuppliers: true }, 'credit-over:c1')).toBe(true);
    expect(isRiskSourceHidden(state, undefined, { canReadCustomers: true, canReadSuppliers: false }, 'over-loss:po1')).toBe(true);
    expect(isRiskSourceHidden(state, { kind: 'relation', id: 'rel-s' }, { canReadCustomers: true, canReadSuppliers: false })).toBe(true);
    expect(isRiskSourceHidden(state, { kind: 'relation', id: 'rel-c' }, { canReadCustomers: true, canReadSuppliers: false })).toBe(false);
    expect(isRiskSourceHidden(state, { kind: 'relation', id: 'rel-dual' }, { canReadCustomers: true, canReadSuppliers: false })).toBe(false);
    expect(isRiskSourceHidden(state, { kind: 'relation', id: 'rel-dual' }, { canReadCustomers: false, canReadSuppliers: false })).toBe(true);

    // A-1: eventVisibility 事件映射 fail-closed、无非法 View 名、对齐 MIST_READ_SECTIONS
    expect(evSrc).toContain("default:\n      return { blocked: true };");
    expect(evSrc).not.toContain("view: 'tax-rebate'");
    expect(evSrc).not.toContain("view: 'email-hub'");
    expect(evSrc).not.toContain("view: 'customers'");
    expect(evSrc).toContain("hiddenKey: 'exportRebate'");
    expect(evSrc).toContain("hiddenKey: 'bankAccounts'");
    expect(evSrc).toContain("hiddenKey: 'treasury'");
    // A-3: FinanceMultiAllocate 无同客户侧信道
    const maSrc2 = fs.readFileSync(path.join(pagesDir, 'FinanceMultiAllocate.tsx'), 'utf8');
    expect(maSrc2).toContain('if (payerIsMasked || isCustomerMasked(invoice)) return false;');
    expect(maSrc2).toContain('showOptionalPayerBasis');
    // A-6/A-7/bonus
    const ledSrc = fs.readFileSync(path.join(pagesDir, 'FinanceLedgers.tsx'), 'utf8');
    expect(ledSrc).toContain("const activeTab: Tab = payablesHidden ? 'vouchers' : tab;");
    const bankSrc = fs.readFileSync(path.join(pagesDir, 'FinanceBankAccounts.tsx'), 'utf8');
    expect(bankSrc).toContain("(!session.hasPermission('vouchers:read') && !session.hasPermission('vouchers:write'))");
  });
});
