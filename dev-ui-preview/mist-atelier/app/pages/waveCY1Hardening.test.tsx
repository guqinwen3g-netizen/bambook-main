import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { workspaceSearchRecords } from '../runtime/search';
import { formatProposalDisplay } from '../runtime/agentProposalDisplay';
import { mistDailyDigest, visibleMistNotifications } from '../runtime/notificationPreferences';
import { mistMyTasks, mistWorkQueue } from '../runtime/workQueue';
import { canOpenCalendarTarget } from '../runtime/derivedCalendar';
import { recordIndex } from '../runtime/xiaozhuRecords';
import {
  collectHiddenRiskNames,
  sanitizeRiskRecordForDisplay,
  sanitizeRiskSignalForDisplay,
} from './modules/RisksPage';
import { projectedReviewEvidence, sanitizeLocalReviewTask } from './ApprovalsPage';

const readAppFile = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

function buildPrivacyState() {
  const state = createMistState({ id: () => 'cy1-id', now: '2027-01-02T00:00:00Z', actorName: 'Tester' }, 'empty');
  state.customers = [{ id: 'c1', code: 'CUST-01', name: 'SecretBuyer' } as any];
  state.contacts = [{ id: 'ct1', customerId: 'c1', name: 'Alice', email: 'alice@secretbuyer.example' } as any];
  state.market.suppliers = [{
    id: 's1',
    code: 'SUPP-01',
    name: '隐秘印染厂',
    type: '印染厂',
    status: 'active',
    address: '绍兴市隐秘印染厂工业园88号',
    contacts: [{ id: 'sc1', name: 'Bob', email: 'bob@yinyan.example', primary: true }],
  } as any];
  state.market.relations = [
    { id: 'rel-c1', category: 'Customer', customerId: 'c1', name: 'SecretBuyer', contacts: [{ id: 'rc1', name: 'Alice', email: 'alice@secretbuyer.example' }] } as any,
    { id: 'rel-s1', category: 'Supplier', supplierId: 's1', name: '隐秘印染厂', contacts: [{ id: 'rs1', name: 'Bob', email: 'bob@yinyan.example' }] } as any,
  ];
  state.fulfillment.warehouses = [
    { id: 'wh-own', code: 'WH-01', name: '本公司杭州总仓', address: '杭州市余杭区1号', custodian: 'company', active: true } as any,
    { id: 'wh-sup', code: 'WH-02', name: '隐秘印染厂托管仓', address: '绍兴市隐秘印染厂工业园88号', custodian: 'supplier', supplierId: 's1', active: true } as any,
  ];
  state.orders = [{
    id: 'ord-1',
    code: 'SO-27-01',
    type: 'fabric',
    customerId: 'c1',
    customer: 'SecretBuyer',
    currency: 'USD',
    amount: 1000,
    due: '2027-02-01',
    owner: 'Tester',
    ownerId: 'u1',
    state: '生产中',
    season: 'SS27',
    progress: 10,
  } as any];
  state.fulfillment.shipments = [{
    id: 'sh-1',
    code: 'SHP-27-01',
    orderId: 'ord-1',
    customer: 'SecretBuyer',
    consignee: 'SecretBuyer',
    portOfLoading: '本公司杭州总仓 · 绍兴市隐秘印染厂工业园88号',
    portOfDischarge: '本公司杭州总仓 · 隐秘印染厂托管仓',
    state: 'planned',
    lines: [],
  } as any];
  state.email = {
    accounts: [{ id: 'acc-1', displayName: 'Ops', address: 'ops@co.test', kind: 'shared' } as any],
    messages: [
      {
        id: 'em-sup',
        accountId: 'acc-1',
        folder: 'inbox',
        unread: true,
        subject: '关于绍兴市隐秘印染厂工业园88号发货',
        from: { name: 'Bob', address: 'bob@yinyan.example' },
        to: [{ name: 'Ops', address: 'ops@co.test' }],
        cc: [],
        at: '2027-01-02T01:00:00Z',
        links: [{ kind: 'supplier', id: 's1' }],
        body: '已发至隐秘印染厂托管仓',
        attachments: [],
        extracted: [],
        submissions: [],
      } as any,
      {
        id: 'em-cust',
        accountId: 'acc-1',
        folder: 'inbox',
        unread: true,
        subject: 'Inquiry from alice@secretbuyer.example',
        from: { name: 'Alice', address: 'alice@secretbuyer.example' },
        to: [{ name: 'Ops', address: 'ops@co.test' }],
        cc: [],
        at: '2027-01-02T02:00:00Z',
        links: [{ kind: 'customer', id: 'c1' }],
        body: 'Please confirm PO',
        attachments: [],
        extracted: [],
        submissions: [],
      } as any,
    ],
    drafts: [],
    sends: [],
  } as any;
  state.tasks = [
    { id: 't-1', title: '核对绍兴市隐秘印染厂工业园88号与隐秘印染厂托管仓', due: '2027-01-02', done: false, assigneeIds: ['u1'], target: { view: 'orders/detail', id: 'ord-1' } } as any,
    { id: 't-em-sup', title: '跟进供应商邮件', due: '2027-01-02', done: false, assigneeIds: ['u1'], target: { view: 'emails', id: 'em-sup' } } as any,
    { id: 't-rel-sup', title: '跟进供应商组织', due: '2027-01-02', done: false, assigneeIds: ['u1'], target: { view: 'relations', id: 'rel-s1' } } as any,
  ];
  state.notifications = [
    { id: 'n-1', at: '2027-01-02T03:00:00Z', read: false, tone: 'warn', title: '发往绍兴市隐秘印染厂工业园88号', detail: '联系 bob@yinyan.example · 隐秘印染厂托管仓', target: { view: 'orders/detail', id: 'ord-1' } } as any,
    { id: 'n-em-sup', at: '2027-01-02T03:05:00Z', read: false, tone: 'neutral', title: '新邮件', detail: '供应商来信', target: { view: 'emails', id: 'em-sup' } } as any,
    { id: 'n-rel-sup', at: '2027-01-02T03:10:00Z', read: false, tone: 'neutral', title: '组织更新', detail: '供应商资料', target: { view: 'relations', id: 'rel-s1' } } as any,
  ];
  return state;
}

describe('Wave CY1 Frontend Hardening (CY1-01..CY1-10)', () => {
  it('CY1-01: workspaceSearchRecords & proposalDisplay redact supplier addresses/warehouses/emails in single pass and prevent Search Oracle & prefix bypass', () => {
    const state = buildPrivacyState();
    const records = workspaceSearchRecords(state, () => true, { canReadCustomers: true, canReadSuppliers: false });

    // Anti-Search Oracle: supplier address, hosted warehouse, and hidden supplier email are absent from searchText & display fields
    const allSearchText = records.map(r => r.searchText || '').join(' ');
    expect(allSearchText).not.toContain('工业园88号');
    expect(allSearchText).not.toContain('托管仓');
    expect(allSearchText).not.toContain('yinyan.example');

    const shRec = records.find(r => r.view === 'shipments' && r.id === 'sh-1');
    expect(shRec).toBeDefined();
    const serialized = JSON.stringify(shRec);
    expect(serialized).not.toContain('工业园88号');
    expect(serialized).not.toContain('托管仓');

    // Proposal display single-pass redaction + portOfDischarge prefix bypass prevention
    const prop = {
      id: 'prop-1',
      command: {
        type: 'fulfillment.shipment.create',
        payload: {
          orderId: 'ord-1',
          portOfDischarge: '本公司杭州总仓 · 绍兴市隐秘印染厂工业园88号',
          note: '交付至隐秘印染厂托管仓 / alice@secretbuyer.example',
        },
      },
      summary: '发往绍兴市隐秘印染厂工业园88号，联系人 bob@yinyan.example',
      state: 'pending',
    } as any;
    const disp = formatProposalDisplay(prop, state, { canReadCustomers: false, canReadSuppliers: false });
    const dispText = JSON.stringify(disp);
    expect(dispText).not.toContain('工业园88号');
    expect(dispText).not.toContain('托管仓');
    expect(dispText).not.toContain('yinyan.example');
    expect(dispText).not.toContain('secretbuyer.example');
  });

  it('CY1-02: notifications, daily digest, my tasks, work queue & derived calendar block hidden-side emails & supplier-only relations and mask single-pass tokens', () => {
    const state = buildPrivacyState();
    const canPerm = (p: string) => p !== 'suppliers:read';

    const notifs = visibleMistNotifications(state, () => true, [], { canReadCustomers: true, canReadSuppliers: false, can: canPerm });
    expect(notifs.map(n => n.id)).toEqual(['n-1']);
    expect(notifs[0].title).not.toContain('工业园88号');
    expect(notifs[0].detail).not.toContain('yinyan.example');
    expect(notifs[0].detail).not.toContain('托管仓');
    expect(notifs[0].searchText).not.toContain('工业园88号');
    expect(notifs[0].searchText).not.toContain('yinyan.example');

    const digest = mistDailyDigest(state, '2027-01-02', () => true, { canReadCustomers: true, canReadSuppliers: false, can: canPerm });
    expect(JSON.stringify(digest)).not.toContain('工业园88号');
    expect(JSON.stringify(digest)).not.toContain('yinyan.example');
    expect(JSON.stringify(digest)).not.toContain('托管仓');

    const tasks = mistMyTasks(state, { me: 'u1', can: canPerm, canRead: () => true, canReadCustomers: true, canReadSuppliers: false });
    expect(tasks.map(t => t.id)).toEqual(['t-1']);
    expect(tasks[0].title).not.toContain('工业园88号');
    expect(tasks[0].title).not.toContain('托管仓');

    const queue = mistWorkQueue(state, { me: 'u1', can: canPerm, canRead: () => true, today: '2027-01-02', canReadCustomers: true, canReadSuppliers: false });
    expect(JSON.stringify(queue)).not.toContain('工业园88号');
    expect(JSON.stringify(queue)).not.toContain('em-sup');
    expect(JSON.stringify(queue)).not.toContain('rel-s1');

    const calCtx = { canAccessView: () => true, hasPermission: canPerm, state };
    expect(canOpenCalendarTarget({ view: 'emails', id: 'em-sup' }, calCtx)).toBe(false);
    expect(canOpenCalendarTarget({ view: 'relations', id: 'rel-s1' }, calCtx)).toBe(false);
    expect(canOpenCalendarTarget({ view: 'relations', id: 'rel-c1' }, calCtx)).toBe(true);
    expect(canOpenCalendarTarget({ view: 'emails', id: 'em-cust' }, calCtx)).toBe(true);

    // Part A A-05: fail-closed when server projection already omitted hidden email/relation rows, plus dual-role hiddenSet check
    const omittedState = buildPrivacyState();
    omittedState.email.messages = omittedState.email.messages.filter(m => m.id !== 'em-sup');
    omittedState.market.relations = omittedState.market.relations.filter(r => r.id !== 'rel-s1');
    omittedState.market.relations.push({ id: 'rel-dual', category: 'Customer', customerId: 'c1', supplierId: 's1', name: 'DualCo', contacts: [] } as any);
    omittedState.notifications.push({ id: 'n-dual', at: '2027-01-02T03:15:00Z', read: false, tone: 'neutral', title: '双身份', detail: '变更', target: { view: 'relations', id: 'rel-dual' } } as any);
    expect(mistMyTasks(omittedState, { me: 'u1', can: canPerm, canRead: () => true, canReadCustomers: true, canReadSuppliers: false }).map(t => t.id)).toEqual(['t-1']);
    expect(canOpenCalendarTarget({ view: 'relations', id: 'rel-s1' }, { canAccessView: () => true, hasPermission: canPerm, state: omittedState })).toBe(false);
    expect(visibleMistNotifications(omittedState, () => true, [], { canReadCustomers: true, canReadSuppliers: false, can: canPerm }).map(n => n.id)).toEqual(['n-dual', 'n-1']);
    expect(visibleMistNotifications(omittedState, () => true, [], { canReadCustomers: true, canReadSuppliers: true, hiddenSections: ['relations', 'suppliers'] }).map(n => n.id)).toEqual(['n-em-sup', 'n-1']);
  });

  it('CY1-03: ApprovalsPage redacts local review snapshots, escalation.reason, subjectless hidden confirmation emails, location labels, evidence filenames, and search index', () => {
    const state = buildPrivacyState();
    state.files = [{ id: 'f-sec', name: '报价单-隐秘印染厂-bob@yinyan.example.pdf', size: 120, mime: 'application/pdf', uploadedAt: '2027-01-02T00:00:00Z', uploadedBy: 'Tester' } as any];
    state.email.messages.push({
      id: 'em-sup-nosubj',
      accountId: 'acc-1',
      folder: 'inbox',
      unread: true,
      subject: '',
      from: { name: 'Bob', address: 'bob@yinyan.example' },
      to: [{ name: 'Ops', address: 'ops@co.test' }],
      cc: [],
      at: '2027-01-02T01:30:00Z',
      links: [{ kind: 'supplier', id: 's1' }],
      body: '无主题来信',
      attachments: [],
      extracted: [],
      submissions: [],
    } as any);
    const task = {
      id: 'rv-1',
      kind: 'order',
      status: 'pending',
      title: '订单审批 · 绍兴市隐秘印染厂工业园88号',
      requesterId: 'u1',
      requesterName: 'Tester',
      reviewerIds: ['u2'],
      submittedAt: '2027-01-02T02:00:00Z',
      target: { view: 'orders/detail', id: 'ord-1' },
      fileIds: ['f-sec'],
      details: [
        { label: '交付地点', value: '本公司杭州总仓 · 绍兴市隐秘印染厂工业园88号' },
        { label: '确认邮件 1', value: '（无主题） · bob@yinyan.example · 2027-01-02' },
      ],
      escalation: {
        escalatedById: 'u1',
        escalatedByName: 'Tester',
        escalatedAt: '2027-01-02T02:30:00Z',
        reason: '请复核隐秘印染厂托管仓及 bob@yinyan.example 交期',
      },
    } as any;
    const sanitized = sanitizeLocalReviewTask(task, {
      canReadCustomers: true,
      canReadSuppliers: false,
      canReadSupplierBank: false,
      canReadProcurementPrice: false,
      canReadProfit: false,
      canReadCost: false,
      canReadEmails: true,
    }, state);
    expect(sanitized.title).not.toContain('工业园88号');
    expect(sanitized.details[0].value).not.toContain('工业园88号');
    expect(sanitized.details[1].value).toContain('不可查看');
    expect(sanitized.details[1].value).not.toContain('yinyan.example');
    expect(sanitized.escalation?.reason).not.toContain('托管仓');
    expect(sanitized.escalation?.reason).not.toContain('yinyan.example');

    const ev = projectedReviewEvidence(sanitized, state, [sanitized], undefined, name => name.replace(/隐秘印染厂|bob@yinyan\.example/g, '已隐藏'));
    expect(ev.files[0]?.name).not.toContain('隐秘印染厂');
    expect(ev.files[0]?.name).not.toContain('yinyan.example');

    const src = readAppFile('pages/ApprovalsPage.tsx');
    expect(src).toContain('projectedReviewEvidence(sanitized, state, tasks, current.signatureReviewBindings, maskApprovalFileName)');
    expect(src).toContain('maskApprovalFileName(selected.escalation.reason)');
    expect(src).toContain('reviews.download(selected, { ...f, name: safeName })');
    expect(src).toContain('stripHiddenCounterpartyNames');
  });

  it('CY1-04: RisksPage redacts supplier addresses/warehouses/emails in single pass (preventing raw prefill) and re-checks manualOptionsRef on submit', () => {
    const state = buildPrivacyState();
    const vis = { canReadCustomers: false, canReadSuppliers: false };
    const tokens = collectHiddenRiskNames(state, vis);
    expect(tokens).toContain('绍兴市隐秘印染厂工业园88号');
    expect(tokens).toContain('隐秘印染厂托管仓');
    expect(tokens).toContain('alice@secretbuyer.example');

    const rawSignal = {
      key: 'sig-1',
      type: 'delivery',
      level: 'warning',
      title: '发往绍兴市隐秘印染厂工业园88号延误',
      basis: '联系 alice@secretbuyer.example 及隐秘印染厂托管仓',
      since: '2027-01-01',
      source: { kind: 'order', id: 'ord-1', label: 'SO-27-01 · SecretBuyer' },
    } as any;
    const safeSignal = sanitizeRiskSignalForDisplay(rawSignal, state, vis, tokens);
    expect(safeSignal.title).not.toContain('工业园88号');
    expect(safeSignal.basis).not.toContain('secretbuyer.example');
    expect(safeSignal.basis).not.toContain('托管仓');
    expect(safeSignal.title).not.toBe(rawSignal.title);

    const rawRisk = {
      id: 'rk-1',
      type: 'delivery',
      level: 'warning',
      state: 'InProgress',
      title: '隐秘印染厂托管仓异常',
      basis: 'alice@secretbuyer.example 催促',
      plan: '改发至绍兴市隐秘印染厂工业园88号',
      resolution: '',
      owner: 'Tester',
      createdAt: '2027-01-01T00:00:00Z',
      updatedAt: '2027-01-01T00:00:00Z',
      source: { kind: 'order', id: 'ord-1' },
    } as any;
    const safeRisk = sanitizeRiskRecordForDisplay(rawRisk, state, vis, tokens);
    expect(safeRisk.plan).not.toContain('工业园88号');
    expect(safeRisk.plan).not.toBe(rawRisk.plan);

    const src = readAppFile('pages/modules/RisksPage.tsx');
    expect(src).toContain('所选风险来源已不可用，请重新选择');
    expect(src).toContain('manualOptionsRef.current');
    expect(src).toContain('opts.canAll ? String(v.owner ?? \'\') : opts.me');
    expect(src).not.toContain('collectHiddenCounterpartyNames');
  });

  it('CY1-05: InventoryPage masks CSV export & count location labels, validates count & inspect due date, and makes shipment link/correct options live', () => {
    const src = readAppFile('pages/modules/InventoryPage.tsx');
    expect(src).toContain('collectHiddenTextTokens');
    expect(src).toContain('maskInvText(fulfillmentSourceLabel(');
    expect(src).toContain('按件计量的库存实盘数量须为非负整数');
    expect(src).toContain("if(!isCalendarDay(due))throw new Error('预计检查日无效')");
    expect(src).toContain('optionsOf:()=>[emptyOption,...buildShipmentOptions()]');
    expect(src).toContain("if(!shipmentId||!buildShipmentOptions().some(o=>o.value===shipmentId))throw new Error('所选出运单已不可关联，请重新选择')");
    expect(src).toContain("optionsOf:()=>[{value:'',label:'暂未确认'},...buildCorrectOptions()]");
    expect(src).toContain("if(shipmentId&&!buildCorrectOptions().some(o=>o.value===shipmentId))throw new Error('所选出运单已不可更正，请重新选择')");
  });

  it('CY1-06: EmailsPage, MailReviewPanel & LinkedEmailsBlock use single-pass collectHiddenTextTokens and mask attachment previews & downloads', () => {
    const mailSrc = readAppFile('pages/modules/EmailsPage.tsx');
    expect(mailSrc).toContain('collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, [...hiddenCounterpartyEmails, ...(hiddenSide?.hiddenTerms || [])])');
    expect(mailSrc).toContain('downloadFile({ ...file, name: maskMailTextWithEmails(file.name) })');
    expect(mailSrc).toContain('label={safeFileName} formatName={maskText}');
    expect(mailSrc).toContain('label={maskText(f.name)} formatName={maskText}');
    expect(mailSrc).toContain('cleanFileSearch(file.name).toLowerCase().includes(fileNeedle)');
    expect(mailSrc).toContain('label={<span>{safeFileName(file.name)}</span>}');
    expect(mailSrc).toContain('stripHiddenCounterpartyNames(raw, hiddenMailTokens');

    const reviewSrc = readAppFile('pages/modules/MailReviewPanel.tsx');
    expect(reviewSrc).toContain('collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSide.hiddenTerms)');

    const linkedSrc = readAppFile('pages/modules/LinkedEmailsBlock.tsx');
    expect(linkedSrc).toContain('collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSide.hiddenTerms)');
  });

  it('CY1-07: QcWorkbench, QcDisposition, LocalMes, Invoice, platformShared & CompanySeals mask attachment filenames, labels, locations & seal reasons', () => {
    const qcSrc = readAppFile('pages/modules/QcWorkbenchPage.tsx');
    expect(qcSrc).toContain('qcSourceDisplayLabel(state, task.source, maskReportText)');
    expect(qcSrc).toContain('formatName={maskReportText}');
    expect(qcSrc).toContain('downloadFile({ ...f, name: maskReportText(f.name) })');
    expect(qcSrc).toContain('aria-label={ui`移除 ${maskReportText(f?.name) || id}`}');
    expect(qcSrc).not.toContain('collectHiddenCounterpartyNames');

    const dispSrc = readAppFile('pages/modules/QcDispositionPanel.tsx');
    expect(dispSrc).toContain('collectHiddenTextTokens');
    expect(dispSrc).toContain('formatName={maskText}');
    expect(dispSrc).toContain('downloadFile({ ...f, name: maskText(f.name) })');

    const mesSrc = readAppFile('pages/modules/LocalMesPage.tsx');
    expect(mesSrc).toContain('collectHiddenTextTokens');

    const invSrc = readAppFile('pages/modules/InvoicePage.tsx');
    expect(invSrc).toContain('collectHiddenTextTokens');
    expect(invSrc).toContain('formatName={maskInvoiceText}');
    expect(invSrc).toContain('downloadFile({ ...file, name: maskInvoiceText(file.name) })');

    const sharedSrc = readAppFile('pages/modules/platformShared.tsx');
    expect(sharedSrc).toContain('formatName={maskName}');
    expect(sharedSrc).toContain('downloadFile({ ...file, name: maskName(file.name) })');

    const sealSrc = readAppFile('pages/modules/CompanySeals.tsx');
    expect(sealSrc).toContain('formatName={maskSealText}');
    expect(sealSrc).toContain('maskSealText(u.reason)');
  });

  it('CY1-08: OrderDetail, DevDetail, Quotations, QuotationCosting, Suppliers mask attachments/single-pass text and OrderExcelImportDialog validates defaults.due', () => {
    const ordSrc = readAppFile('pages/OrderDetailPage.tsx');
    expect(ordSrc).toContain('formatName={maskContractFileName}');
    expect(ordSrc).toContain('w.downloadFile({...file,name:maskContractFileName(file.name)})');
    expect(ordSrc).toContain('workspace.downloadFile({ ...file, name: maskOrderText(file.name) })');
    expect(ordSrc).toContain('label={maskOrderText(file.name)} formatName={maskOrderText}');
    expect(ordSrc).not.toContain('collectHiddenCounterpartyNames');

    const devSrc = readAppFile('pages/DevDetailPage.tsx');
    expect(devSrc).toContain('downloadFile({...file,name:maskDevText(file.name)})');
    expect(devSrc).toContain('label={maskDevText(file!.name)} formatName={maskDevText}');
    expect(devSrc).toContain('label={uiText("预览本版报告")} formatName={maskDevText}');
    expect(devSrc).not.toContain('collectHiddenCounterpartyNames');

    const qSrc = readAppFile('pages/modules/QuotationsPage.tsx');
    expect(qSrc).toContain('collectHiddenTextTokens');
    expect(qSrc).toContain('downloadFile({ ...file, name: maskQuoteText(file.name) })');
    expect(qSrc).toContain('<FileName file={file} formatName={maskConvertText} />');
    expect(qSrc).toContain('label={maskDetailText(d.fileName)} formatName={maskDetailText}');
    expect(qSrc).toContain('formatName={maskDetailText} />');

    const qcCostSrc = readAppFile('pages/modules/QuotationCostingPage.tsx');
    expect(qcCostSrc).toContain('collectHiddenTextTokens');

    const supSrc = readAppFile('pages/modules/SuppliersPage.tsx');
    expect(supSrc).toContain('formatName={formatName}');
    expect(supSrc).toContain('formatName={maskCustomerText}');
    expect(supSrc).not.toContain('collectHiddenCounterpartyNames');

    const impSrc = readAppFile('pages/OrderExcelImportDialog.tsx');
    expect(impSrc).toContain('isCalendarDay');
    expect(impSrc).toContain("uiText('默认交期无效')");
  });

  it('CY1-09: FinanceLedgers & OrderActualCostPanel validate calendar dates and upgrade masking to single-pass collectHiddenTextTokens', () => {
    const flSrc = readAppFile('pages/FinanceLedgers.tsx');
    expect(flSrc).toContain('isCalendarDay');
    expect(flSrc).toContain('collectHiddenTextTokens');
    expect(flSrc).toContain('hiddenSideContactData');
    expect(flSrc).toContain('fromTrim');
    expect(flSrc).toContain("'对账日期无效'");

    const acSrc = readAppFile('pages/modules/OrderActualCostPanel.tsx');
    expect(acSrc).toContain('collectHiddenTextTokens');
    expect(acSrc).toContain('!isCalendarDay(payDueTrimmed)');
    expect(acSrc).toContain("'付款到期日无效'");
  });

  it('CY1-10: AgentTasks, AssistantPage & WorkspaceApp forward recordIndex visibility, re-verify live identityId, and apply client fallback redaction', () => {
    const state = buildPrivacyState();
    const idxNoCust = recordIndex(state, () => true, { canReadCustomers: false, canReadSuppliers: true });
    expect(idxNoCust.some(r => r.text === 'CUST-01' || r.text === 'SecretBuyer')).toBe(false);
    expect(idxNoCust.some(r => r.text === 'SUPP-01')).toBe(true);

    const idxNoSup = recordIndex(state, () => true, { canReadCustomers: true, canReadSuppliers: false });
    expect(idxNoSup.some(r => r.text === 'SUPP-01' || r.text === '隐秘印染厂')).toBe(false);
    expect(idxNoSup.some(r => r.text === 'CUST-01')).toBe(true);

    const taskSrc = readAppFile('pages/AgentTasks.tsx');
    expect(taskSrc).toContain('{canReadCustomers,canReadSuppliers}');
    expect(taskSrc).toContain("if(plan.kind==='create'&&!uncertain){");
    expect(taskSrc).toContain("liveIdentitiesRef.current.find(i=>i.state==='active'&&i.id===plan.identityId)");
    expect(taskSrc).toContain('maskTaskText(detail.instructions)');
    expect(taskSrc).toContain('maskTaskText(detail.checkpoint)');
    expect(taskSrc).toContain('maskTaskText(detail.result)');
    expect(taskSrc).toContain('value:maskTaskText(credential.item.name)');

    const asstSrc = readAppFile('pages/modules/AssistantPage.tsx');
    expect(asstSrc).toContain('{ canReadCustomers: canReadIndexCustomers, canReadSuppliers: canReadIndexSuppliers }');

    const appSrc = readAppFile('WorkspaceApp.tsx');
    expect(appSrc).toContain('{ canReadCustomers: canReadDrawerCustomers, canReadSuppliers: canReadDrawerSuppliers }');
  });
});
