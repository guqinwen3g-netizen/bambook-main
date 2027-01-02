// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { procurementCurrencyProblem } from '../../../../server/src/shared/mistProcurementCurrency';
import { relationHoldReason } from '../../../../server/src/shared/mistRelationHold';
import { sanitizeLocalReviewTask } from './ApprovalsPage';
import {
  confirmationEmailItem,
  syncedConfirmationEmails,
  ConfirmationEmailList,
  ConfirmationEmailPicker,
} from './ConfirmationEmailPicker';
import { mailProposalDetails, proposalAccountRows, proposalFieldChanges } from './AgentProposalDialog';
import { formatProposalDisplay } from '../runtime/agentProposalDisplay';
import { AdvanceRequestDialog, BackfillDialog, PlanLinkDialog, SettlementAdvance } from './FinancePayments';
import { BillLinkDialog, DeductionDialog, PrepaymentMoveDialog } from './FinanceCloseout';
import { SettlementConfirmDialog, SettlementSubmitDialog } from './FinanceSettlements';
import type { MistReviewTask } from '../../../../server/src/shared/mistReview';
import type { AgentProposal } from '../../../../server/src/shared/mistAgentProposals';
import type { PrepaymentPlanView, SettlementView, SupplierPaymentView, PayableBillView } from '../../../../server/src/shared/mistPayables';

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
    act(() => {
      mountedRoot!.unmount();
    });
    mountedRoot = null;
  }
  if (mountedHost) {
    mountedHost.remove();
    mountedHost = null;
  }
});

function makeState(): MistState {
  let seq = 1;
  const state = createMistState({ id: () => `cg1-${seq++}`, now: '2026-05-10T09:00:00Z', actorName: '测试员', actorId: 'u1' }, 'empty');
  state.customers = [
    {
      id: 'cust-cg1',
      code: 'C-CG1',
      name: '示例测试客户甲',
      country: 'US',
      currency: 'USD',
      creditLimit: 50000,
      status: 'active',
    } as MistState['customers'][number],
  ];
  state.contacts = [
    {
      id: 'ct-cg1',
      customerId: 'cust-cg1',
      name: '张联系人',
      email: 'buyer@example.test',
      phone: '13800000000',
      role: '采购',
    } as MistState['contacts'][number],
  ];
  state.market.suppliers = [
    {
      id: 'sup-cg1',
      code: 'S-CG1',
      name: '示例测试供应商甲',
      type: '面料厂',
      country: '中国',
      status: 'active',
      statusFrom: '2026-01-01',
      contacts: [],
      certificates: [],
      bankAccounts: [
        {
          id: 'sba-1',
          currency: 'CNY',
          accountName: '测试账户名',
          bankName: '测试开户行',
          accountNo: '622202000011223344',
          swift: 'TESTCNBJ',
          state: 'active',
          verifiedAt: '2026-01-01T00:00:00Z',
          verifiedBy: 'u1',
          verification: '核验通过',
        },
      ],
    } as unknown as MistState['market']['suppliers'][number],
  ];
  state.market.relations = [
    {
      id: 'rel-sup-cg1',
      kind: 'supplier',
      supplierId: 'sup-cg1',
      name: '示例测试供应商甲',
      status: 'active',
      hold: { reason: '质检整改中', by: 'u1', at: '2026-05-01T00:00:00Z' },
      contacts: [],
    } as unknown as MistState['market']['relations'][number],
    {
      id: 'rel-cust-cg1',
      kind: 'customer',
      customerId: 'cust-cg1',
      name: '示例测试客户甲',
      status: 'active',
      hold: { reason: '信用复核中', by: 'u1', at: '2026-05-01T00:00:00Z' },
      contacts: [],
    } as unknown as MistState['market']['relations'][number],
  ];
  state.email = {
    accounts: [{ id: 'acc-1', email: 'sales@example.test', label: '业务邮箱', connection: 'imap' } as never],
    messages: [
      {
        id: 'mail-cg1',
        accountId: 'acc-1',
        folder: 'inbox',
        subject: '机密合同确认邮件-CG1',
        from: { name: 'Buyer', address: 'buyer@example.test' },
        to: [{ name: 'Sales', address: 'sales@example.test' }],
        cc: [],
        at: '2026-05-10T09:00:00Z',
        links: [{ kind: 'customer', id: 'cust-cg1' }],
        read: true,
        submissions: [],
        analysis: {
          version: 1,
          category: 'order',
          fields: [{ field: '金额', value: '8888 USD', quote: 'Total 8888 USD' }],
          note: '确认邮件解析',
        },
      } as never,
    ],
  } as unknown as MistState['email'];
  return state;
}

describe('Wave CG1 前端隐私脱敏与权限竞态回归 (CG1-01..CG1-10)', () => {
  it('CG1-01: SourcingRequests.tsx 在无 suppliers:read 时屏蔽 available/invited/awardSpec/relationHoldReason 供应商名', () => {
    const src = fs.readFileSync(path.join(pagesDir, 'modules/SourcingRequests.tsx'), 'utf8');
    expect(src).toContain('const available = canReadSuppliers');
    expect(src).toContain('relationHoldReason(state, { supplierId: preset.id }, !canReadSuppliers)');
    expect(src).toContain('relationHoldReason(liveState, { supplierId: liveSup.id }, !canReadSuppliersRef.current)');
    expect(src).toContain("optionsOf: () => [emptyOption, ...invited(r)]");
    expect(src).toContain("canReadSuppliers ? row.quote.supplier : uiText('已隐藏')");
    expect(src).toContain("if (!canReadSuppliersRef.current) throw new Error('当前账号无权选择供应商')");
  });

  it('CG1-02: sanitizeLocalReviewTask 按 6 项权限对本地审批任务标题、客户、供应商、采购价、成本毛利与确认邮件脱敏', () => {
    const state = makeState();
    const orderTask: MistReviewTask = {
      id: 'order:r1',
      kind: 'order',
      entityId: 'ord-1',
      title: 'SO-001 订单主单审批 · 示例测试客户甲',
      requesterId: 'u-me',
      reviewerIds: ['u-mgr'],
      status: 'pending',
      submittedAt: '2026-05-10T10:00:00Z',
      requiredPermission: 'orders:write',
      target: { view: 'orders/detail', id: 'ord-1' },
      details: [
        { label: '客户', value: '示例测试客户甲' },
        { label: '确认邮件 1', value: '机密合同确认邮件-CG1 · buyer@example.test' },
      ],
    };
    const sanitizedOrder = sanitizeLocalReviewTask(
      orderTask,
      {
        canReadCustomers: false,
        canReadSuppliers: false,
        canReadProcurementPrice: false,
        canReadProfit: false,
        canReadCost: false,
        canReadEmails: false,
      },
      state,
    );
    expect(sanitizedOrder.title).not.toContain('示例测试客户甲');
    expect(sanitizedOrder.details.find(d => d.label === '客户')?.value).toBe('已隐藏');
    expect(sanitizedOrder.details.find(d => d.label === '确认邮件 1')?.value).toBe('已关联确认邮件（不可查看）');

    const procTask: MistReviewTask = {
      id: 'procurement-amendment:a1',
      kind: 'procurementAmendment',
      entityId: 'a1',
      title: 'PO-001 · 示例测试供应商甲 合同变更',
      requesterId: 'u-me',
      reviewerIds: ['u-mgr'],
      status: 'pending',
      submittedAt: '2026-05-10T10:00:00Z',
      requiredPermission: 'procurement:approve',
      target: { view: 'procurement', id: 'po-1' },
      details: [
        { label: '供应商', value: '示例测试供应商甲' },
        { label: '变更内容', value: '数量 100 → 120 米；单价 12.5 → 14.0 CNY' },
        { label: '合同金额', value: '1,250.00 → 1,680.00 CNY' },
      ],
    };
    const sanitizedProc = sanitizeLocalReviewTask(
      procTask,
      {
        canReadCustomers: true,
        canReadSuppliers: false,
        canReadProcurementPrice: false,
        canReadProfit: true,
        canReadCost: true,
        canReadEmails: true,
      },
      state,
    );
    expect(sanitizedProc.title).not.toContain('示例测试供应商甲');
    expect(sanitizedProc.details.find(d => d.label === '供应商')?.value).toBe('已隐藏');
    expect(sanitizedProc.details.find(d => d.label === '合同金额')?.value).toBe('已隐藏');
    expect(sanitizedProc.details.find(d => d.label === '变更内容')?.value).not.toContain('12.5');

    const quoteTask: MistReviewTask = {
      id: 'quote:q1',
      kind: 'quotation',
      entityId: 'q1',
      title: 'QT-001 报价审批',
      requesterId: 'u-me',
      reviewerIds: ['u-mgr'],
      status: 'pending',
      submittedAt: '2026-05-10T10:00:00Z',
      requiredPermission: 'quotations:approve',
      target: { view: 'quotations', id: 'q1' },
      details: [
        { label: '定价试算 · 第 1 行', value: '净成本 5.5000 USD/件；成本加成 20%；建议单价 7.0000 USD/件' },
        { label: '第 1 行', value: '净成本 5.50；最低毛利率 18%' },
      ],
    };
    const sanitizedQuote = sanitizeLocalReviewTask(
      quoteTask,
      {
        canReadCustomers: true,
        canReadSuppliers: true,
        canReadProcurementPrice: true,
        canReadProfit: false,
        canReadCost: false,
        canReadEmails: true,
      },
      state,
    );
    expect(sanitizedQuote.details[0].value).toBe('已隐藏');
    expect(sanitizedQuote.details[1].value).not.toContain('5.50');
    expect(sanitizedQuote.details[1].value).not.toContain('18%');
  });

  it('CG1-03: ProductsPage/InventoryPage/DevListPage 具备显式 searchText、CSV 客户编码脱敏及筛选撤销重置', () => {
    const prodSrc = fs.readFileSync(path.join(pagesDir, 'modules/ProductsPage.tsx'), 'utf8');
    expect(prodSrc).toContain('searchText={r => [');
    expect(prodSrc).toContain('if (!canReadSuppliers && supplierFilter !== \'all\') setSupplierFilter(\'all\')');
    expect(prodSrc).toContain("(!canReadSuppliers || supplierFilter === 'all' || p.supplierId === supplierFilter)");
    expect(prodSrc).toContain("canReadRelations ? (r.customerCodes || []).map");

    const invSrc = fs.readFileSync(path.join(pagesDir, 'modules/InventoryPage.tsx'), 'utf8');
    expect(invSrc).toContain('<ModuleWorkbench title="仓库目录"');
    expect(invSrc).toContain('searchText={row => [row.code, isSupplierHostedWarehouse(row) && !canReadSuppliers ? \'\' : row.name, isSupplierHostedWarehouse(row) && !canReadSuppliers ? \'\' : row.address');

    const devSrc = fs.readFileSync(path.join(pagesDir, 'DevListPage.tsx'), 'utf8');
    expect(devSrc).toContain("if(!canReadCustomers&&customer!=='all')setCustomer('all')");
    expect(devSrc).toContain("const effectiveCustomer=canReadCustomers?customer:'all'");
  });

  it('CG1-04: ConfirmationEmailPicker 与客户/供应商邮件面板强制校检 emails:read 与 relations:read', () => {
    const state = makeState();
    expect(syncedConfirmationEmails(state, 'cust-cg1', { canReadEmails: false, canReadCustomers: true })).toEqual([]);
    const maskedItem = confirmationEmailItem(state, 'mail-cg1', 'cust-cg1', { canReadEmails: false, canReadCustomers: true });
    expect(maskedItem.missing).toBe(true);
    expect(maskedItem.subject).not.toContain('机密合同确认邮件-CG1');

    // CV1-04 strengthened: customer-linked email is filtered out when !relations:read, while unlinked email remains selectable with customerMatch=false
    expect(syncedConfirmationEmails(state, 'cust-cg1', { canReadEmails: true, canReadCustomers: false })).toEqual([]);
    const unlinkedState = structuredClone(state);
    unlinkedState.email.messages.push({
      id: 'mail-cg1-unlinked',
      accountId: 'acc-1',
      folder: 'inbox',
      subject: '通用确认邮件',
      from: { name: 'External', address: 'external@other.test' },
      to: [{ name: 'Sales', address: 'sales@example.test' }],
      cc: [],
      at: '2026-05-10T09:05:00Z',
      links: [],
      read: true,
      submissions: [],
    } as never);
    const noCustMatch = syncedConfirmationEmails(unlinkedState, 'cust-cg1', { canReadEmails: true, canReadCustomers: false });
    expect(noCustMatch).toHaveLength(1);
    expect(noCustMatch[0].message.id).toBe('mail-cg1-unlinked');
    expect(noCustMatch[0].customerMatch).toBe(false);

    const custRelSrc = fs.readFileSync(path.join(pagesDir, 'CustomerRelations.tsx'), 'utf8');
    expect(custRelSrc).toContain("session.hasPermission('emails:read')");
    const supSrc = fs.readFileSync(path.join(pagesDir, 'modules/SuppliersPage.tsx'), 'utf8');
    expect(supSrc).toContain("session.hasPermission('emails:read')");
    const custPageSrc = fs.readFileSync(path.join(pagesDir, 'CustomerPage.tsx'), 'utf8');
    expect(custPageSrc).toContain("session.hasPermission('emails:read')");
    expect(typeof ConfirmationEmailList).toBe('function');
    expect(typeof ConfirmationEmailPicker).toBe('function');
  });

  it('CG1-05 & CG1-06: FinancePage 与 FinanceLedgers 对齐未关联到账/未归属付款与 claimsHidden/payablesHidden 四元 fail-closed', () => {
    const finSrc = fs.readFileSync(path.join(pagesDir, 'FinancePage.tsx'), 'utf8');
    expect(finSrc).toContain('customerLinkedReceiptIds');
    expect(finSrc).toContain('!customerLinkedReceiptIds.has(item.id) && (!canReadSuppliers || claimsHidden || !state?.platform)');
    expect(finSrc).toContain('const canShowUnassigned = canReadSuppliers && canReadCustomers && !claimsHidden && !payablesHidden');

    const ledSrc = fs.readFileSync(path.join(pagesDir, 'FinanceLedgers.tsx'), 'utf8');
    expect(ledSrc).toContain("const claimsHidden = !session.hasPermission('aftersales:read' as never)");
    expect(ledSrc).toContain("const payablesHidden = !session.hasPermission('invoices:read' as never) || !session.hasPermission('vouchers:read' as never) || Boolean(workspace?.access?.hidden?.some(s => s.key === 'payables'))");
    expect(ledSrc).toContain('canReadSuppliers && canReadCustomers && !claimsHidden && !payablesHidden');
    expect(ledSrc).toContain('claimsHidden, payablesHidden]');
  });

  it('CG1-07: SampleRequests 编辑态无 relations:read 掩码收件人/地址并保留原值，ClaimRepairWork 掩码客户接收人', () => {
    const srSrc = fs.readFileSync(path.join(pagesDir, 'modules/SampleRequests.tsx'), 'utf8');
    expect(srSrc).toContain('const maskContact = Boolean(r && !canReadCustomers)');
    expect(srSrc).toContain("relationHoldReason(s, { customerId: r.customerId }, !canReadCustomers)");
    expect(srSrc).toContain("relationHoldReason(state, { customerId: cid }, !canReadCustomers)");
    expect(srSrc).toContain("recipient: maskContact ? r!.recipient : text(v, 'recipient')");
    expect(srSrc).toContain("if (had && !canReadCustomers && editor.spec) editor.open(null)");

    const crwSrc = fs.readFileSync(path.join(pagesDir, 'modules/ClaimRepairWork.tsx'), 'utf8');
    expect(crwSrc).toContain("const canReadCustomers=!sessionCtx||sessionCtx.hasPermission('relations:read')");
    expect(crwSrc).toContain("canReadCustomers?maskText(job.handback.recipient):(job.handback.recipient?uiText('已隐藏'):'')");
  });

  it('CG1-08: procurementCurrencyProblem 与跨模块 relationHoldReason 在 hideName=true 时隐藏往来方原名', () => {
    const state = makeState();
    const currencyMsg = procurementCurrencyProblem({ name: '示例测试供应商甲', country: '中国' }, 'USD', true);
    expect(currencyMsg).toContain('该供应商');
    expect(currencyMsg).not.toContain('示例测试供应商甲');

    const supHold = relationHoldReason(state, { supplierId: 'sup-cg1' }, true);
    expect(supHold).toBeTruthy();
    expect(supHold).not.toContain('示例测试供应商甲');
    const custHold = relationHoldReason(state, { customerId: 'cust-cg1' }, true);
    expect(custHold).toBeTruthy();
    expect(custHold).not.toContain('示例测试客户甲');

    for (const relPath of [
      'FinancePayables.tsx',
      'FinancePayments.tsx',
      'OrderDetailPage.tsx',
      'DevDetailPage.tsx',
      'modules/ProcurementPage.tsx',
      'modules/DomesticInvoiceDialog.tsx',
      'modules/LetterOfCredits.tsx',
      'modules/QuotationsPage.tsx',
      'modules/QuotationFeedbackPage.tsx',
    ]) {
      const content = fs.readFileSync(path.join(pagesDir, relPath), 'utf8');
      const unmaskedCalls = content.match(/relationHoldReason\([^)]*\{[^}]+\}\s*\)/g) || [];
      expect(unmaskedCalls, `${relPath} should pass hideName to relationHoldReason`).toEqual([]);
    }
    expect(typeof SettlementAdvance).toBe('function');
  });

  it('CG1-09: 6 个应付弹窗在 busy 期间撤销权限不吞边沿，busy 结束后可靠自动关闭', () => {
    const state = makeState();
    const onClose = vi.fn();
    const noop = () => undefined;
    const plan: PrepaymentPlanView = {
      id: 'pl-1',
      code: 'PP-001',
      purchaseId: 'po-1',
      purchaseCode: 'PO-001',
      supplierId: 'sup-cg1',
      supplier: '示例测试供应商甲',
      stage: 'prepayment',
      currency: 'CNY',
      amount: 1000,
      trigger: '签约',
      basis: '合同条款',
      requested: 0,
      paid: 0,
      available: 1000,
      state: 'active',
      registeredBy: 'u1',
      registeredAt: '2026-05-01T00:00:00Z',
    };
    mountElement(
      <BackfillDialog
        state={state}
        plan={plan}
        busy={true}
        inFlight={true}
        allowed={true}
        failure=""
        onClose={onClose}
        execute={noop}
        onDone={noop}
      />,
    );
    // busy 期间权限被撤销 -> 不应立即关闭，也不应吞掉边沿
    mountElement(
      <BackfillDialog
        state={state}
        plan={plan}
        busy={true}
        inFlight={true}
        allowed={false}
        failure=""
        onClose={onClose}
        execute={noop}
        onDone={noop}
      />,
    );
    expect(onClose).not.toHaveBeenCalled();

    // busy 结束后 -> 必须自动关闭
    mountElement(
      <BackfillDialog
        state={state}
        plan={plan}
        busy={false}
        inFlight={false}
        allowed={false}
        failure=""
        onClose={onClose}
        execute={noop}
        onDone={noop}
      />,
    );
    expect(onClose).toHaveBeenCalledTimes(1);

    // 确认其余 5 个弹窗均把 if (closeBusy) return 置于 prevAllowedRef 更新前
    const paySrc = fs.readFileSync(path.join(pagesDir, 'FinancePayments.tsx'), 'utf8');
    const closeSrc = fs.readFileSync(path.join(pagesDir, 'FinanceCloseout.tsx'), 'utf8');
    expect((paySrc.match(/if \(closeBusy\) return;\s*const had = prevAllowedRef\.current;/g) || []).length).toBe(3);
    expect((closeSrc.match(/if \(closeBusy\) return;\s*const had = prevAllowedRef\.current;/g) || []).length).toBe(3);
    expect(typeof AdvanceRequestDialog).toBe('function');
    expect(typeof PlanLinkDialog).toBe('function');
    expect(typeof BillLinkDialog).toBe('function');
    expect(typeof DeductionDialog).toBe('function');
    expect(typeof PrepaymentMoveDialog).toBe('function');
  });

  it('CG1-09b: SettlementSubmitDialog 在无 canSettle 时禁用争议/说明并在撤权时自动关闭', () => {
    const state = makeState();
    const onClose = vi.fn();
    const noop = () => undefined;
    mountElement(
      <SettlementSubmitDialog
        open={true}
        state={state}
        busy={false}
        canSettle={true}
        failure=""
        onClose={onClose}
        execute={noop}
        onDone={noop}
      />,
    );
    const noteInput = document.querySelector('textarea[aria-label="结算说明"]') as HTMLTextAreaElement;
    expect(noteInput).not.toBeNull();
    expect(noteInput.disabled).toBe(false);

    mountElement(
      <SettlementSubmitDialog
        open={true}
        state={state}
        busy={true}
        inFlight={true}
        canSettle={false}
        failure=""
        onClose={onClose}
        execute={noop}
        onDone={noop}
      />,
    );
    expect((document.querySelector('textarea[aria-label="结算说明"]') as HTMLTextAreaElement).disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    mountElement(
      <SettlementSubmitDialog
        open={true}
        state={state}
        busy={false}
        inFlight={false}
        canSettle={false}
        failure=""
        onClose={onClose}
        execute={noop}
        onDone={noop}
      />,
    );
    expect(onClose).toHaveBeenCalledTimes(1);

    const settleSrc = fs.readFileSync(path.join(pagesDir, 'FinanceSettlements.tsx'), 'utf8');
    expect(settleSrc).toContain('const prevCanConfirmRef = React.useRef(canConfirm)');
    expect(typeof SettlementConfirmDialog).toBe('function');
  });

  it('CG1-10: QuotationCostingPage CSV 脱敏客户名 & AgentProposalDialog 校检 emails:read 与银行账号读权', () => {
    const state = makeState();
    const costingSrc = fs.readFileSync(path.join(pagesDir, 'modules/QuotationCostingPage.tsx'), 'utf8');
    expect(costingSrc).toContain('const canReadCustomers = session.hasPermission("relations:read")');
    expect(costingSrc).toContain('customerNameAtCapture: uiText("已隐藏")');

    const mailProposal: AgentProposal = {
      id: 'prop-mail-1',
      ownerId: 'u1',
      owner: '测试员',
      state: 'pending',
      createdAt: '2026-05-10T10:00:00Z',
      summary: ['整理确认邮件'],
      command: { type: 'email.extraction.review', payload: { id: 'mail-cg1', category: 'order', fields: [], note: '' } },
    } as unknown as AgentProposal;
    const blockedMail = mailProposalDetails(mailProposal, state, { canReadEmails: false });
    expect(blockedMail?.reason).toContain('无权');
    expect(blockedMail?.subject).toBe('');
    expect(blockedMail?.fields).toEqual([]);

    const orderProposalChanges = proposalFieldChanges(
      {
        type: 'order.create',
        payload: {
          customerId: 'cust-cg1',
          currency: 'USD',
          governance: { kind: 'external', confirmationEmailIds: ['mail-cg1'] },
          lines: [],
        },
      } as unknown as AgentProposal['command'],
      true,
      state,
      { canReadEmails: false, canReadCustomers: false },
    );
    const emailRow = orderProposalChanges.rows.find(r => r.path.includes('confirmationEmailIds'));
    expect(emailRow?.value).toBe('已关联确认邮件（不可查看）');
    expect(emailRow?.value).not.toContain('机密合同确认邮件-CG1');

    const bankRowsHidden = proposalAccountRows(
      {
        type: 'market.supplier.bank.save',
        payload: {
          supplierId: 'sup-cg1',
          currency: 'CNY',
          accountName: '新账户名',
          bankName: '新银行',
          accountNo: '622299998888777766',
          swift: 'NEWCNBJ',
          verification: '核验记录',
        },
      } as unknown as AgentProposal['command'],
      state,
      { canReadSuppliers: true, canReadBankAccount: false },
    );
    expect(bankRowsHidden).not.toBeNull();
    const accNoRow = bankRowsHidden!.find(r => r.label === '银行账号');
    expect(accNoRow?.before).toBeUndefined();
    expect(JSON.stringify(bankRowsHidden)).not.toContain('622202000011223344');
    expect(JSON.stringify(bankRowsHidden)).not.toContain('TESTCNBJ');
  });

  it('CG1-PartA (A-1..A-10): 红队复核 10 处前端细节全闭环（邮件摘要、公司/供应商银行分权、合并采购审批、订单变更、应付收款户与月度凭证）', () => {
    const state = makeState();
    (state as any).bankAccounts = [{
      id: 'ba-co-1',
      name: '公司主账户',
      bankName: '中国银行',
      accountNo: '6222888877776666',
      currency: 'USD',
      openingDate: '2026-01-01',
      openingBalance: 10000,
    }];
    (state as any).settings = {
      companyProfile: {
        bankName: '招商银行',
        bankAccount: '6225999900001111',
        swift: 'CMBCCNBS',
        bankAddress: '上海市测试路',
      },
    };

    // A-1: formatProposalDisplay & proposalFieldChanges 缺 emails:read 时脱敏邮件摘要和字段
    const emailProp: AgentProposal = {
      id: 'prop-email-send',
      ownerId: 'u1',
      owner: '测试员',
      state: 'pending',
      createdAt: '2026-05-10T10:00:00Z',
      summary: ['发送邮件：给秘密客户的机密主题', '正文摘录：秘密条款'],
      command: { type: 'email.send', payload: { to: 'secret@example.com', subject: '机密邮件主题', body: '机密正文内容' } },
    } as unknown as AgentProposal;
    const maskedEmailDisplay = formatProposalDisplay(emailProp, state, {
      canReadCustomers: true,
      canReadSuppliers: true,
      canReadProcurementPrice: true,
      canReadEmails: false,
    });
    expect(maskedEmailDisplay.title).toBe('办理邮件业务');
    expect(maskedEmailDisplay.subtitleLines).toEqual([]);
    expect(JSON.stringify(maskedEmailDisplay)).not.toContain('机密主题');

    const maskedEmailFields = proposalFieldChanges(emailProp.command, true, state, { canReadEmails: false });
    expect(JSON.stringify(maskedEmailFields)).not.toContain('机密邮件主题');
    expect(JSON.stringify(maskedEmailFields)).not.toContain('机密正文内容');
    expect(JSON.stringify(maskedEmailFields)).not.toContain('secret@example.com');

    // A-2: 公司银行账户仅 vouchers:write 可见（canReadCompanyBank=false 时不泄露 finance.account.save 与 settings.update 原值）
    const coBankRows = proposalAccountRows(
      {
        type: 'finance.account.save',
        payload: { id: 'ba-co-1', name: '新户', bankName: '新行', accountNo: '6222111122223333', currency: 'USD' },
      } as unknown as AgentProposal['command'],
      state,
      { canReadCompanyBank: false, canReadSupplierBank: true },
    );
    expect(JSON.stringify(coBankRows)).not.toContain('6222888877776666');
    const settingsBankRows = proposalAccountRows(
      {
        type: 'settings.update',
        payload: { companyProfile: { bankName: '新开户行' } },
      } as unknown as AgentProposal['command'],
      state,
      { canReadCompanyBank: false, canReadSupplierBank: true },
    );
    expect(JSON.stringify(settingsBankRows)).not.toContain('6225999900001111');
    expect(JSON.stringify(settingsBankRows)).not.toContain('CMBCCNBS');

    // A-3, A-4, A-5: ApprovalsPage 合并采购标题、合并总金额、明细行、收款账户银行权限、订单加价与 decision.note 脱敏
    const mergedProcTask: MistReviewTask = {
      id: 'rev-merged-proc',
      kind: 'procurement',
      entityId: 'po-grp-1',
      title: 'CG-26-001 · 历史改名供应厂（合并 2 项）',
      status: 'approved',
      requesterId: 'u1',
      reviewerIds: ['u2'],
      submittedAt: '2026-05-10T00:00:00Z',
      target: { view: 'procurement', id: 'po-grp-1' },
      details: [
        { label: '合并总金额', value: '50,000.00 CNY' },
        { label: '明细 1', value: 'PO-001 · 面料 100 米 × 88.5 = 8,850.00 CNY' },
      ],
      decision: { actor: '主管', at: '2026-05-10T02:00:00Z', note: '已与示例测试供应商甲核对，单价 88.5 元同意' },
    } as unknown as MistReviewTask;
    const maskedProc = sanitizeLocalReviewTask(mergedProcTask, {
      canReadCustomers: true,
      canReadSuppliers: false,
      canReadSupplierBank: false,
      canReadProcurementPrice: false,
      canReadProfit: true,
      canReadCost: true,
      canReadEmails: true,
    }, state);
    expect(maskedProc.title).toContain('CG-26-001 · 已隐藏（合并 2 项）');
    expect(maskedProc.title).not.toContain('历史改名供应厂');
    expect(maskedProc.details.find(d => d.label === '合并总金额')?.value).toBe('已隐藏');
    expect(maskedProc.details.find(d => d.label === '明细 1')?.value).not.toContain('88.5');
    expect(maskedProc.details.find(d => d.label === '明细 1')?.value).not.toContain('8,850.00');
    expect(maskedProc.decision?.note).not.toContain('示例测试供应商甲');
    expect(maskedProc.decision?.note).not.toContain('88.5');

    const payBankTask: MistReviewTask = {
      id: 'rev-pay-bank',
      kind: 'payment',
      entityId: 'pr-1',
      title: 'PR-1 · 示例测试供应商甲 · 1000 CNY',
      status: 'pending',
      requesterId: 'u1',
      reviewerIds: ['u2'],
      submittedAt: '2026-05-10T00:00:00Z',
      target: { view: 'payment-vouchers', id: 'pr-1' },
      details: [{ label: '收款账户', value: '示例测试供应商甲 · 622202000011223344 · SWIFT TESTCNBJ' }],
    } as unknown as MistReviewTask;
    const maskedBankOnly = sanitizeLocalReviewTask(payBankTask, {
      canReadCustomers: true,
      canReadSuppliers: true,
      canReadSupplierBank: false,
      canReadProcurementPrice: true,
      canReadProfit: true,
      canReadCost: true,
      canReadEmails: true,
    }, state);
    expect(maskedBankOnly.details[0].value).toBe('已隐藏');

    const orderMarkupTask: MistReviewTask = {
      id: 'rev-order-markup',
      kind: 'order',
      entityId: 'ord-1',
      title: 'SO-001 订单审批',
      status: 'approved',
      requesterId: 'u1',
      reviewerIds: ['u2'],
      submittedAt: '2026-05-10T00:00:00Z',
      target: { view: 'orders', id: 'ord-1' },
      details: [{ label: '内部加价比例', value: '12%' }],
      decision: { actor: '主管', at: '2026-05-10T02:00:00Z', note: '按内部加价比例 12% 核准' },
    } as unknown as MistReviewTask;
    const maskedOrder = sanitizeLocalReviewTask(orderMarkupTask, {
      canReadCustomers: true,
      canReadSuppliers: true,
      canReadSupplierBank: true,
      canReadProcurementPrice: true,
      canReadProfit: false,
      canReadCost: false,
      canReadEmails: true,
    }, state);
    expect(maskedOrder.details[0].value).toBe('已隐藏');
    expect(maskedOrder.decision?.note).not.toContain('12%');

    // A-6..A-10 源码契约回归守卫
    const ordDetailSrc = fs.readFileSync(path.join(pagesDir, 'OrderDetailPage.tsx'), 'utf8');
    expect(ordDetailSrc).toContain('confirmationEmailItem(state,id,undefined,emailVisibility)');
    expect(ordDetailSrc).toContain('orderChangeRows(governance,state?.files||[],state,!canViewProfit,{canReadEmails,canReadCustomers,canReadSuppliers},maskOrderText)');

    const procSrc = fs.readFileSync(path.join(pagesDir, 'modules/ProcurementPage.tsx'), 'utf8');
    expect(procSrc).toContain('canReadSuppliersRef.current');
    expect(procSrc).toContain('if (editor.spec) editor.open(null)');
    expect(procSrc).toContain('canReadSuppliers={canReadSuppliers}');

    const paySrc = fs.readFileSync(path.join(pagesDir, 'FinancePayables.tsx'), 'utf8');
    expect(paySrc).toContain("canReadSupplierBank = session.hasPermission('invoices:write') || session.hasPermission('vouchers:read') || session.hasPermission('vouchers:write')");
    expect(paySrc).toContain("(!canReadSuppliers || !canReadSupplierBank) ? uiText('已隐藏') : payeeText(");

    const ledSrc = fs.readFileSync(path.join(pagesDir, 'FinanceLedgers.tsx'), 'utf8');
    expect(ledSrc).toContain('const nextPayables = payablesHidden');
    expect(ledSrc).toContain('(!canReadSuppliers || claimsHidden || !canReadTaxBase) && state.payables');

    const srSrc = fs.readFileSync(path.join(pagesDir, 'modules/SampleRequests.tsx'), 'utf8');
    expect(srSrc).toContain('customerOptions.unshift({ value: r.customerId');
  });
});

// Prevent unused type import warnings
export type _UnusedCG1Types = SupplierPaymentView | PayableBillView | SettlementView;
