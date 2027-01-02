// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole, queryByRole } from '@testing-library/dom';
import JSZip from 'jszip';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import type { PlatformClaim, PlatformClaimGoods } from '../../../../server/src/shared/mistPlatform';

const bridge = vi.hoisted(() => ({
  workspace: null as any,
  perms: new Set<string>(),
  userId: 'u1',
  sessionKey: 'cz1-sess',
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => bridge.workspace,
  useOptionalMistWorkspace: () => bridge.workspace ?? undefined,
}));

vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    sessionKey: bridge.sessionKey,
    user: { id: bridge.userId, platformRole: 'member' },
    canAccessView: () => true,
    hasPermission: (...ps: string[]) => ps.every(p => bridge.perms.has(p)),
  });
  return {
    useMistSession,
    useOptionalMistSession: useMistSession,
    requestMistAuthRecheck: vi.fn(),
  };
});

import { XiaozhuThread } from './modules/XiaozhuThread';
import { CustomerList } from './CustomerList';
import { Nav } from '../nav';
import { resolveCurrentAiSource } from '../WorkspaceApp';
import { workspaceFileBundle } from '../runtime/workspaceFileBundle';
import { developmentNoticeBundle } from './developmentNoticeBundle';
import { rfqLedgerExport, rfqLedgerRows } from './modules/SourcingRequests';
import { financeRecords } from './FinanceWorkspace';
import { confirmationEmailItem } from './ConfirmationEmailPicker';
import { CustomerStatementCard } from './modules/CustomerStatements';
import { ClaimRepairWork } from './modules/ClaimRepairWork';
import { ClaimReplacementWork } from './modules/ClaimReplacementWork';
import { quotationCostingDateErrors } from './modules/QuotationCostingPage';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';

const readAppFile = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

function buildPrivacyState(): MistState {
  const state = createMistState({ id: () => 'cz1-id', now: '2027-01-02T08:00:00Z', actorName: 'Tester' }, 'empty');
  state.customers = [{ id: 'c1', code: 'CUST-01', name: 'SecretBuyer' } as any];
  state.contacts = [{ id: 'ct1', customerId: 'c1', name: 'Alice', email: 'alice@secretbuyer.example' } as any];
  state.market.suppliers = [{
    id: 's1',
    code: 'SUPP-01',
    name: '隐秘印染厂',
    type: '印染厂',
    status: 'active',
    address: '绍兴市工业园88号',
    contacts: [{ id: 'sc1', name: 'Bob', email: 'bob@yinyan.example', primary: true }],
  } as any];
  state.market.relations = [
    { id: 'rel-c1', category: 'Customer', customerId: 'c1', name: 'SecretBuyer', contacts: [{ id: 'rc1', name: 'Alice', email: 'alice@secretbuyer.example' }] } as any,
    { id: 'rel-s1', category: 'Supplier', supplierId: 's1', name: '隐秘印染厂', contacts: [{ id: 'rs1', name: 'Bob', email: 'bob@yinyan.example' }] } as any,
  ];
  state.fulfillment.warehouses = [
    { id: 'wh-own', code: 'WH-01', name: '本公司杭州总仓', address: '杭州市余杭区1号', custodian: 'company', active: true } as any,
    { id: 'wh-sup', code: 'WH-02', name: '隐秘印染厂托管仓', address: '绍兴市工业园88号', custodian: 'supplier', supplierId: 's1', active: true } as any,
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
    governance: {
      status: 'approved',
      contract: {
        kind: 'standard',
        incoterm: 'FOB',
        deliveryPlace: '本公司杭州总仓 · 绍兴市工业园88号',
      },
    },
  } as any];
  state.email = {
    accounts: [{ id: 'acc-1', displayName: 'Ops', address: 'ops@co.test', kind: 'shared', connection: 'imap' } as any],
    messages: [
      {
        id: 'em-sup',
        accountId: 'acc-1',
        folder: 'inbox',
        unread: true,
        subject: '关于绍兴市工业园88号发货',
        from: { name: 'Bob', address: 'bob@yinyan.example' },
        to: [{ name: 'Ops', address: 'ops@co.test' }],
        cc: [],
        at: '2027-01-02T01:00:00Z',
        links: [{ kind: 'supplier', id: 's1' }],
      } as any,
      {
        id: 'em-open',
        accountId: 'acc-1',
        folder: 'inbox',
        unread: true,
        subject: '公共通知：发往绍兴市工业园88号 / 隐秘印染厂托管仓',
        from: { name: 'Ops', address: 'ops@public.test' },
        to: [],
        cc: [],
        at: '2027-01-02T02:00:00Z',
        links: [],
      } as any,
    ],
  } as any;
  state.calendar = [
    {
      id: 'cal-priv',
      title: '他人的私密日程',
      date: '2027-01-02',
      ownerId: 'other-user',
    } as any,
    {
      id: 'cal-mail',
      title: '跟进隐秘邮件',
      date: '2027-01-02',
      ownerId: 'u1',
      target: { view: 'emails', id: 'em-sup' },
    } as any,
  ];
  state.fulfillment.documents = [{
    id: 'doc-1',
    shipmentId: 'sh-1',
    type: 'CI',
    number: '',
    title: '发往绍兴市工业园88号 bob@yinyan.example',
    status: 'draft',
  } as any];
  state.devs = [{ id: 'dev-1', code: 'DEV-27-01', name: '隐秘印染厂 研发样' } as any];
  state.fulfillment.samples = [{ id: 'sam-1', code: 'SM-27-01', name: '隐秘印染厂 米样' } as any];
  return state;
}

describe('Wave CZ1 Frontend Hardening (CZ1-01..CZ1-10)', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    bridge.perms = new Set(['relations:read', 'orders:read', 'emails:read', 'invoices:read']);
    bridge.userId = 'u1';
    bridge.sessionKey = 'cz1-sess';
    bridge.workspace = {
      workspace: { id: 'ws-cz1', revision: 5, access: { hidden: [] } },
      state: buildPrivacyState(),
      saving: false,
      pending: null,
      pendingCreate: null,
      run: vi.fn(),
      downloadFile: vi.fn().mockResolvedValue(undefined),
      readFile: vi.fn(),
      fileUrl: (f: { id: string }) => `/api/files/${f.id}`,
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('CZ1-01: XiaozhuThread masks supplier name/address/hosted-warehouse/email across request, attachments, trail, result, produced files, streamingStatus, control error, questions & copy/draft/automate callbacks', async () => {
    // No suppliers:read
    const onCopy = vi.fn();
    const onDraft = vi.fn();
    const onAutomate = vi.fn();
    const onOpenFile = vi.fn();
    const task = {
      id: 't-cz1',
      name: '核对隐秘印染厂交期',
      instructions: '检查隐秘印染厂位于绍兴市工业园88号及隐秘印染厂托管仓并联系 bob@yinyan.example',
      state: 'running',
      streamingStatus: '正在核对隐秘印染厂托管仓与 bob@yinyan.example',
      version: 1,
      attachments: [{ id: 'att-1', name: '隐秘印染厂-绍兴市工业园88号-报价.pdf', size: 100, mimeType: 'application/pdf' }],
      trail: [{
        id: 'tr-1',
        kind: 'read',
        label: '读取隐秘印染厂托管仓',
        progress: '联系 bob@yinyan.example',
        detail: '厂址 绍兴市工业园88号',
        refs: [{ kind: 'purchase', id: 'p1', label: '隐秘印染厂 PO-1' }],
      }],
      result: '',
      checkpoint: '等待隐秘印染厂托管仓回执',
      questions: [{ id: 'q-1', question: '是否通知 bob@yinyan.example 发货至绍兴市工业园88号？', askedAt: '2027-01-02T08:00:00Z' }],
      waitingProposalIds: [],
      canControl: true,
      createdAt: '2027-01-02T08:00:00Z',
      updatedAt: '2027-01-02T08:05:00Z',
    } as any;
    const doneTask = {
      id: 't-cz1-done',
      name: '汇总隐秘印染厂报告',
      instructions: '完成隐秘印染厂（绍兴市工业园88号 / bob@yinyan.example）汇总',
      state: 'succeeded',
      version: 1,
      attachments: [],
      trail: [],
      result: '最终结果：隐秘印染厂（绍兴市工业园88号 / bob@yinyan.example）排期完成。',
      checkpoint: '',
      questions: [],
      waitingProposalIds: [],
      canControl: true,
      createdAt: '2027-01-02T08:10:00Z',
      updatedAt: '2027-01-02T08:12:00Z',
    } as any;
    const proposals = [{
      id: 'prop-1',
      taskId: 't-cz1-done',
      state: 'confirmed',
      command: { type: 'doc.gen', payload: {} },
      summary: ['生成文件'],
      produced: { fileId: 'f-prod', fileName: '隐秘印染厂-绍兴市工业园88号.xlsx' },
    }] as any[];

    await act(async () => {
      root.render(
        <MistRoot>
          <XiaozhuThread
            tasks={[task, doneTask]}
            index={[]}
            proposals={proposals}
            controls={{ 't-cz1': { error: '连接隐秘印染厂托管仓（绍兴市工业园88号）超时' } }}
            onOpenFile={onOpenFile}
            onAnswer={vi.fn()}
            onCancel={vi.fn()}
            onRetry={vi.fn()}
            onCopy={onCopy}
            onDraft={onDraft}
            onAutomate={onAutomate}
            onOpenRecord={vi.fn()}
            onProposal={vi.fn()}
          />
        </MistRoot>,
      );
    });

    const text = host.textContent || '';
    expect(text).toContain('.xlsx'); // ProducedFiles actually rendered
    for (const secret of ['隐秘印染厂', '绍兴市工业园88号', '隐秘印染厂托管仓', 'bob@yinyan.example']) {
      expect(text).not.toContain(secret);
    }

    await act(async () => {
      getByRole(host, 'button', { name: '复制' }).click();
      getByRole(host, 'button', { name: '保存草稿' }).click();
      getByRole(host, 'button', { name: '设为自动规则' }).click();
    });
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(onDraft).toHaveBeenCalledTimes(1);
    expect(onAutomate).toHaveBeenCalledTimes(1);
    for (const val of [onCopy.mock.calls[0][0], onDraft.mock.calls[0][0], onAutomate.mock.calls[0][0]] as string[]) {
      expect(val).not.toContain('隐秘印染厂');
      expect(val).not.toContain('绍兴市工业园88号');
      expect(val).not.toContain('bob@yinyan.example');
    }

    const assistantSrc = readAppFile('pages/modules/AssistantPage.tsx');
    expect(assistantSrc).toContain('collectHiddenTextTokens');
    expect(assistantSrc).toContain('hiddenSideContactData');
    expect(assistantSrc).toContain('stripPickerSearch');
    expect(assistantSrc).toContain('titleProtected');
  });

  it('CZ1-02: resolveCurrentAiSource blocks hidden-side emails, foreign private calendars, hidden-target calendars, hiddenSections, and single-pass masks visible labels', () => {
    const state = buildPrivacyState();
    const session = {
      user: { id: 'u1' },
      canAccessView: () => true,
      hasPermission: (...ps: string[]) => ps.every(p => p !== 'suppliers:read'),
    };
    // Hidden supplier email -> null
    expect(resolveCurrentAiSource({ view: 'emails', id: 'em-sup' }, state, session, new Set(), 'u1')).toBeNull();
    // Email hidden section -> null even for open email
    expect(resolveCurrentAiSource({ view: 'emails', id: 'em-open' }, state, session, new Set(['email']), 'u1')).toBeNull();
    // Foreign private calendar -> null
    expect(resolveCurrentAiSource({ view: 'calendar', id: 'cal-priv' }, state, session, new Set(), 'u1')).toBeNull();
    // Calendar targeting hidden supplier email -> null
    expect(resolveCurrentAiSource({ view: 'calendar', id: 'cal-mail' }, state, session, new Set(), 'u1')).toBeNull();
    // Hidden orders section -> null
    expect(resolveCurrentAiSource({ view: 'orders/detail', id: 'ord-1' }, state, session, new Set(['orders']), 'u1')).toBeNull();
    // Hidden products section blocks both development/detail and samples (MIST_READ_SECTIONS key is 'products')
    expect(resolveCurrentAiSource({ view: 'development/detail', id: 'dev-1' }, state, session, new Set(['products']), 'u1')).toBeNull();
    expect(resolveCurrentAiSource({ view: 'samples', id: 'sam-1' }, state, session, new Set(['products']), 'u1')).toBeNull();
    // Visible document (empty number -> title flows into maskLabel) with supplier address & email -> masked label
    const docSrc = resolveCurrentAiSource({ view: 'document-center', id: 'doc-1' }, state, session, new Set(), 'u1');
    expect(docSrc).not.toBeNull();
    expect(docSrc!.label).toContain('已隐藏');
    expect(docSrc!.label).not.toContain('绍兴市工业园88号');
    expect(docSrc!.label).not.toContain('bob@yinyan.example');
  });

  it('CZ1-03: workspaceFileBundle applies formatName to zip output name, zip entries, and error messages; DocumentCenterPage ports & blSpec hardened', async () => {
    const state = buildPrivacyState();
    const tokens = collectHiddenTextTokens(state, { canReadCustomers: true, canReadSuppliers: false }, hiddenSideContactData(state, true, false).hiddenTerms);
    const mask = (s: string) => replaceHiddenCounterpartyNames(s, tokens, '已隐藏');

    const files = [{ id: 'f1', name: '隐秘印染厂-绍兴市工业园88号.pdf', size: 4, mimeType: 'application/pdf', storageKey: 'k1', createdAt: '2027-01-02T00:00:00Z' }] as any[];
    const bundle = await workspaceFileBundle(
      [{ fileId: 'f1', name: '隐秘印染厂-bob@yinyan.example.pdf' }],
      files,
      async () => new Blob([new Uint8Array([1, 2, 3, 4])]),
      { name: '单据包-隐秘印染厂-绍兴市工业园88号', date: '2027-01-02T00:00:00Z', isCurrent: () => true, formatName: mask },
    );
    expect(bundle.name).not.toContain('隐秘印染厂');
    expect(bundle.name).not.toContain('绍兴市工业园88号');
    const zip = await JSZip.loadAsync(bundle.bytes);
    const entryNames = Object.keys(zip.files);
    expect(entryNames).toHaveLength(1);
    expect(entryNames[0]).not.toContain('隐秘印染厂');
    expect(entryNames[0]).not.toContain('bob@yinyan.example');

    await expect(
      workspaceFileBundle(
        [{ fileId: 'missing', name: '隐秘印染厂-缺失.pdf' }],
        files,
        async () => new Blob([]),
        { name: '包', date: '2027-01-02T00:00:00Z', isCurrent: () => true, formatName: mask },
      ),
    ).rejects.toThrow(/已隐藏-缺失\.pdf/);

    await expect(
      workspaceFileBundle(
        [{ fileId: 'f1', name: '绍兴市工业园88号-大小错.pdf' }],
        files,
        async () => new Blob([new Uint8Array([1])]),
        { name: '包', date: '2027-01-02T00:00:00Z', isCurrent: () => true, formatName: mask },
      ),
    ).rejects.toThrow(/已隐藏-大小错\.pdf/);

    const docSrc = readAppFile('pages/modules/DocumentCenterPage.tsx');
    expect(docSrc).toContain('collectHiddenTextTokens');
    expect(docSrc).toContain('maskSupplierLocation');
    expect(docSrc).toContain('/^[1-6]$/');
    expect(docSrc).toContain('formatName: maskDocText');
  });

  it('CZ1-04: developmentNoticeBundle forwards formatName and dev/order/trim/materials pages wire formatName & masked downloads', async () => {
    const state = buildPrivacyState();
    const tokens = collectHiddenTextTokens(state, { canReadCustomers: false, canReadSuppliers: true }, hiddenSideContactData(state, false, true).hiddenTerms);
    const mask = (s: string) => replaceHiddenCounterpartyNames(s, tokens, '已隐藏');

    const files = [{ id: 'f-att', name: 'SecretBuyer-alice@secretbuyer.example.pdf', size: 3, mimeType: 'application/pdf', storageKey: 'k2', createdAt: '2027-01-02T00:00:00Z' }] as any[];
    const res = await developmentNoticeBundle(
      { fileId: 'f-notice', noticeNo: 'DN-SecretBuyer-01', generatedAt: '2027-01-02T00:00:00Z', snapshot: { attachments: [{ fileId: 'f-att', name: 'SecretBuyer-alice@secretbuyer.example.pdf', kind: 'tech' as any }] } },
      files,
      async () => new Blob([new Uint8Array([9, 8, 7])]),
      () => true,
      mask,
    );
    expect(res.name).not.toContain('SecretBuyer');
    const zip = await JSZip.loadAsync(res.bytes);
    const names = Object.keys(zip.files);
    expect(names[0]).not.toContain('SecretBuyer');
    expect(names[0]).not.toContain('alice@secretbuyer.example');

    for (const rel of ['pages/DevCreatePage.tsx', 'pages/OrderCreatePage.tsx', 'pages/DevNotices.tsx', 'pages/GarmentTrimTasks.tsx', 'pages/GarmentMaterials.tsx', 'pages/DevRounds.tsx']) {
      const src = readAppFile(rel);
      expect(src).toContain('formatName=');
      expect(src).toContain('collectHiddenTextTokens');
    }
  });

  it('CZ1-05: rfqLedgerRows & rfqLedgerExport block own-warehouse prefix bypass and customer leak; ProcurementPage forwards canReadCustomers', () => {
    const state = buildPrivacyState();
    (state as any).rfqs = [{
      id: 'rfq-1',
      code: 'RFQ-27-01',
      domain: 'fabric',
      description: 'SecretBuyer 专供面料 alice@secretbuyer.example 发往绍兴市工业园88号',
      destination: '本公司杭州总仓 · 绍兴市工业园88号',
      quantity: 100,
      unit: '米',
      currency: 'CNY',
      due: '2027-02-01',
      deadline: '2027-01-15',
      state: 'open',
      supplierIds: ['s1'],
      quotes: [{ id: 'q1', supplierId: 's1', supplier: '隐秘印染厂', price: 32, currency: 'CNY', leadDays: 10, state: 'received' }],
    }];

    // Neither supplier nor customer read permission
    expect(rfqLedgerRows(state, 'fabric', '绍兴市工业园88号', undefined, false, false)).toHaveLength(0);
    expect(rfqLedgerRows(state, 'fabric', 'secretbuyer', undefined, false, false)).toHaveLength(0);
    expect(rfqLedgerRows(state, 'fabric', 'alice@secretbuyer.example', undefined, false, false)).toHaveLength(0);
    expect(rfqLedgerRows(state, 'fabric', '已隐藏', undefined, false, false)).toHaveLength(0);
    expect(rfqLedgerRows(state, 'fabric', 'rfq-27-01', undefined, false, false)).toHaveLength(1);

    const exported = rfqLedgerExport(state, 'fabric', '', '2027-01-02', undefined, true, false, false);
    const flat = exported.rows.flat().map(String).join(' | ');
    expect(flat).not.toContain('SecretBuyer');
    expect(flat).not.toContain('alice@secretbuyer.example');
    expect(flat).not.toContain('绍兴市工业园88号');
    expect(flat).not.toContain('隐秘印染厂');

    const procSrc = readAppFile('pages/modules/ProcurementPage.tsx');
    expect(procSrc).toContain('rfqLedgerRows(state||undefined,domain,needle,route.orderLineId,canReadSuppliers,canReadCustomers)');
    expect(procSrc).toContain('rfqLedgerExport(state,domain,needle,day,route.orderLineId,canSeePrice,canReadSuppliers,canReadCustomers)');
    expect(procSrc).toContain('collectHiddenTextTokens');
  });

  it('CZ1-06: ShipmentsPage, ShippingPlansPanel, CustomsDeclarationPanel eliminate own-warehouse prefix bypass & placeholder Search Oracle', () => {
    const state = buildPrivacyState();
    const mixedPlace = '本公司杭州总仓 · 绍兴市工业园88号';
    const tokens = collectHiddenTextTokens(state, { canReadCustomers: true, canReadSuppliers: false }, hiddenSideContactData(state, true, false).hiddenTerms);
    const afterLoc = maskSupplierLocation(mixedPlace, state, false);
    const afterSinglePass = replaceHiddenCounterpartyNames(afterLoc, tokens, '已隐藏');
    expect(afterSinglePass).not.toContain('绍兴市工业园88号');

    const shipSrc = readAppFile('pages/modules/ShipmentsPage.tsx');
    expect(shipSrc).toContain('collectHiddenTextTokens');
    expect(shipSrc).toContain('hiddenSideContactData');

    const planSrc = readAppFile('pages/modules/ShippingPlansPanel.tsx');
    expect(planSrc).toContain('collectHiddenTextTokens');
    expect(planSrc).toContain('stripHiddenCounterpartyNames(raw, hiddenCounterparties, { stripPlaceholders: !canReadCustomers || !canReadSuppliers })');

    const customsSrc = readAppFile('pages/modules/CustomsDeclarationPanel.tsx');
    expect(customsSrc).toContain('collectHiddenTextTokens');
    expect(customsSrc).toContain('hiddenSideContactData');
  });

  it('CZ1-07: SamplesPage, ProductionPage, ProductionIntakeEditor clear Placeholder Search Oracle, mask PageHeader & filter masked locationPresets', () => {
    const samplesSrc = readAppFile('pages/modules/SamplesPage.tsx');
    expect(samplesSrc).toContain('collectHiddenTextTokens');
    expect(samplesSrc).toContain('stripSampleSearch');
    expect(samplesSrc).toContain('maskSampleText(contextOrderLine.style)');
    expect(samplesSrc).toContain('maskSampleText(contextOrderLine.name)');

    const prodSrc = readAppFile('pages/ProductionPage.tsx');
    expect(prodSrc).toContain('collectHiddenTextTokens');
    expect(prodSrc).toContain('const cleaned=maskProdText(masked);return !cleaned||cleaned!==l');

    const intakeSrc = readAppFile('pages/ProductionIntakeEditor.tsx');
    expect(intakeSrc).toContain('collectHiddenTextTokens');
    expect(intakeSrc).toContain('hiddenSideContactData');
  });

  it('CZ1-08: financeRecords masks supplier address & email in mixed refs; FinancePage/Payables/Settlements/BankAccounts/Closeout hardened', () => {
    const state = buildPrivacyState();
    state.receipts = [{
      id: 'rec-1',
      code: 'REC-27-01',
      date: '2027-01-02',
      payer: 'SecretBuyer',
      amount: 500,
      remaining: 500,
      currency: 'USD',
      ref: '货款-本公司杭州总仓 · 绍兴市工业园88号-bob@yinyan.example',
    } as any];
    state.allocations = [{ id: 'a1', receiptId: 'rec-1', invoiceId: 'inv-1', amount: 100, currency: 'USD', createdAt: '2027-01-02', actor: 'Fin' } as any];

    const rows = financeRecords(state, { canReadSuppliers: false, canReadCustomers: true });
    expect(rows).toHaveLength(1);
    expect(rows[0].ref).not.toContain('绍兴市工业园88号');
    expect(rows[0].ref).not.toContain('bob@yinyan.example');
    expect(rows[0].refMasked).toBe(true);

    const fpSrc = readAppFile('pages/FinancePage.tsx');
    expect(fpSrc).toContain('stripFinanceSearch');
    expect(fpSrc).toContain('stripFinanceSearch(invoiceExternalRef(item))');

    const paySrc = readAppFile('pages/FinancePayables.tsx');
    expect(paySrc).toContain('maskPayableText(disposal.report)');
    expect(paySrc).toContain('maskPayableText(disposal.disposalEvidence)');
    expect(paySrc).toContain('maskPayableText(b.invoiceNo)');

    for (const rel of ['pages/FinanceWorkspace.tsx', 'pages/FinanceSettlements.tsx', 'pages/FinanceBankAccounts.tsx', 'pages/FinanceCloseout.tsx']) {
      expect(readAppFile(rel)).toContain('collectHiddenTextTokens');
    }
  });

  it('CZ1-09: confirmationEmailItem masks supplier address/hosted warehouse; CustomerStatementCard gates !relations:read & masks download filename; RelationsPage & CustomerList hardened', async () => {
    const state = buildPrivacyState();
    const item = confirmationEmailItem(state, 'em-open', 'c1', {
      canReadEmails: true,
      canReadCustomers: true,
      canReadSuppliers: false,
    });
    expect(item.subject).not.toContain('绍兴市工业园88号');
    expect(item.subject).not.toContain('隐秘印染厂托管仓');

    // CustomerStatementCard without relations:read hides statement numbers, totals, and partial lines
    state.customerStatements = [{
      id: 'st-1',
      customerId: 'c1',
      statementNo: 'SOA-27-0001',
      seq: 1,
      fileId: 'f-soa',
      fileName: 'SOA-27-0001-隐秘印染厂-绍兴市工业园88号.pdf',
      asOf: '2027-01-02',
      generatedAt: '2027-01-02T08:00:00Z',
      generatedBy: 'Fin',
      totals: [{ currency: 'USD', net: '999.00' }],
    } as any];
    state.partialStatements = [{
      id: 'pst-1',
      customerId: 'c1',
      statementNo: 'SOA-27-PART',
      asOf: '2027-01-02',
      hiddenCount: 1,
      sections: [{ currency: 'USD', lines: [{ invoiceId: 'i1', code: 'INV-PART-1', open: '321.00' }], hiddenCount: 1 }],
    } as any];
    state.files = [{
      id: 'f-soa',
      name: 'SOA-27-0001-隐秘印染厂-绍兴市工业园88号.pdf',
      mimeType: 'application/pdf',
      size: 20,
      storageKey: 'ws/f-soa',
      createdAt: '2027-01-02T08:00:00Z',
    }];
    bridge.workspace.state = state;
    bridge.perms = new Set(['invoices:read']); // NO relations:read, NO suppliers:read

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <CustomerStatementCard customerId="c1" />
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).not.toContain('SOA-27-0001');
    expect(host.textContent).not.toContain('999.00');
    expect(host.textContent).not.toContain('SOA-27-PART');
    expect(host.textContent).not.toContain('INV-PART-1');

    // With relations:read = true, suppliers:read = false -> download receives masked file.name
    bridge.perms = new Set(['relations:read', 'invoices:read']);
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <CustomerStatementCard customerId="c1" />
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('SOA-27-0001');
    await act(async () => {
      getByRole(host, 'button', { name: '下载' }).click();
    });
    expect(bridge.workspace.downloadFile).toHaveBeenCalledTimes(1);
    const dlArg = bridge.workspace.downloadFile.mock.calls[0][0] as { name: string };
    expect(dlArg.name).not.toContain('隐秘印染厂');
    expect(dlArg.name).not.toContain('绍兴市工业园88号');

    const relSrc = readAppFile('pages/modules/RelationsPage.tsx');
    expect(relSrc).toContain('nameProtected');
    expect(relSrc).toContain('addressProtected');
    expect(relSrc).toContain('stripHiddenCounterpartyNames');

    const custListSrc = readAppFile('pages/CustomerList.tsx');
    expect(custListSrc).toContain('maskCustomerExportText(c.terms)');
    expect(custListSrc).toContain('maskCustomerExportText(c.city)');

    // CustomerList masks hidden supplier address/email in table columns AND blocks Search Oracle
    const custListState = buildPrivacyState();
    custListState.customers[0].name = 'SecretBuyer（绍兴市工业园88号）';
    custListState.customers[0].city = 'bob@yinyan.example';
    bridge.perms = new Set(['relations:read', 'orders:read']);
    bridge.workspace.state = custListState;
    await act(async () => {
      root.render(
        <MistRoot>
          <CustomerList state={custListState} actions={null} onOpen={vi.fn()} />
        </MistRoot>,
      );
    });
    expect(host.textContent).not.toContain('绍兴市工业园88号');
    expect(host.textContent).not.toContain('bob@yinyan.example');
    const searchInput = host.querySelector('input[type="search"], input[placeholder*="搜索客户"]') as HTMLInputElement | null;
    expect(searchInput).not.toBeNull();
    await act(async () => {
      fireEvent.change(searchInput!, { target: { value: '绍兴市工业园88号' } });
    });
    expect(host.textContent).toContain('没有符合条件的客户');
  });

  it('CZ1-10: ClaimRepairWork masks address/email/recipient, ClaimReplacementWork blocks own-warehouse prefix prefill, BomPage clears Search Oracle, QuotationCostingPage validates dates', async () => {
    const state = buildPrivacyState();
    bridge.workspace.state = state;
    bridge.perms = new Set(['relations:read', 'aftersales:read', 'orders:write']); // NO suppliers:read

    const goods = {
      id: 'g-1',
      claimId: 'cl-1',
      repairDispatches: [{
        id: 'trip-1',
        receivedEventId: 'rcv-1',
        stockId: 'stk-1',
        batchNumber: 'LOT-CZ1',
        originWarehouseId: 'wh-own',
        originWarehouseName: '本公司杭州总仓',
        originLocation: '发往绍兴市工业园88号',
        quantity: 2,
        unit: '件',
        supplierId: 's1',
        supplierName: '隐秘印染厂',
        warehouseId: 'wh-sup',
        warehouseName: '隐秘印染厂托管仓',
        address: '绍兴市工业园88号',
        location: '修补区',
        date: '2027-01-01',
        recipient: 'Bob',
        reference: 'REF-1',
        basis: '送修 bob@yinyan.example',
        fileIds: [],
        at: '2027-01-01T08:00:00Z',
        actorId: 'u1',
        actor: 'Tester',
        movementId: 'mv-1',
        returned: {
          date: '2027-01-02',
          warehouseId: 'wh-own',
          warehouseName: '本公司杭州总仓',
          location: 'A区',
          recipient: 'bob@yinyan.example 签收',
          reference: 'RET-1',
          basis: '返库完成',
          fileIds: [],
          actor: 'Tester',
          actorId: 'u1',
          at: '2027-01-02T08:00:00Z',
          movementId: 'mv-2',
        },
      }],
      repairs: [],
    } as unknown as PlatformClaimGoods;

    await act(async () => {
      root.render(
        <Nav.Provider value={{ route: { view: 'claims', id: 'cl-1' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
          <MistRoot>
            <ToastProvider>
              <ClaimRepairWork goods={goods} state={state} busy={false} />
            </ToastProvider>
          </MistRoot>
        </Nav.Provider>,
      );
    });
    await act(async () => {
      getByRole(host, 'button', { name: '送修记录' }).click();
      getByRole(host, 'button', { name: '返库记录' }).click();
    });
    expect(host.textContent).not.toContain('绍兴市工业园88号');
    expect(host.textContent).not.toContain('bob@yinyan.example');
    expect(host.textContent).not.toContain('隐秘印染厂');

    // ClaimReplacementWork: own-warehouse prefix + supplier address must trigger deliveryPlaceHidden
    const claim = {
      id: 'cl-1',
      code: 'CLM-27-01',
      orderId: 'ord-1',
      state: 'Processing',
      fileIds: ['f-conf'],
      dispositions: [{ id: 'disp-1', kind: 'Replace', state: 'Executed', fileIds: [] }],
    } as unknown as PlatformClaim;
    state.files = [{ id: 'f-conf', name: 'confirm.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k', createdAt: '2027-01-02T00:00:00Z' }];
    const openSpy = vi.fn();
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <ClaimReplacementWork state={state} claim={claim} canCreate busy={false} open={openSpy} command={vi.fn()} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const genBtn = queryByRole(host, 'button', { name: '生成补发订单' });
    expect(genBtn).not.toBeNull();
    await act(async () => { genBtn!.click(); });
    expect(openSpy).toHaveBeenCalledTimes(1);
    const spec = openSpy.mock.calls[0][0];
    expect(spec.initialValues.deliveryPlace).toBe('');
    expect(spec.fields.find((f: any) => f.key === 'deliveryPlace')?.readonly).toBe(true);

    // QuotationCostingPage date validation
    expect(quotationCostingDateErrors('2027-02-30', '').sourceDate).toBeTruthy();
    expect(quotationCostingDateErrors('2027-02-15', '2027-04-31').sourceValidUntil).toBeTruthy();
    expect(quotationCostingDateErrors('2027-02-15', '2027-02-10').sourceValidUntil).toContain('不能早于来源日期');
    expect(quotationCostingDateErrors('2027-02-15', '2027-02-20')).toEqual({});

    // BomPage Placeholder Search Oracle cleared
    const bomSrc = readAppFile('pages/modules/BomPage.tsx');
    expect(bomSrc).toContain('stripHiddenCounterpartyNames(raw, hiddenCounterparties, { stripPlaceholders: !canReadCustomers || !canReadSuppliers })');
  });
});
