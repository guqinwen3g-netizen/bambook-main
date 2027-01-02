// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';

const bridge = vi.hoisted(() => ({
  workspace: null as any,
  perms: new Set<string>(),
  userId: 'u1',
  sessionKey: 'da1-sess',
  route: { view: 'assistant', id: undefined as string | undefined, section: undefined as string | undefined } as any,
  go: vi.fn(),
  apiMock: vi.fn(),
  composeIntent: null as any,
  exportedCsv: [] as Array<{ name: string; headers: string[]; rows: unknown[][] }>,
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => bridge.workspace,
  useOptionalMistWorkspace: () => bridge.workspace ?? undefined,
  mistApiRequest: (...args: unknown[]) => bridge.apiMock(...args),
}));

vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    sessionKey: bridge.sessionKey,
    user: { id: bridge.userId, displayName: 'Tester', platformRole: 'member' },
    canAccessView: () => true,
    hasPermission: (...ps: string[]) => ps.every(p => bridge.perms.has(p)),
  });
  return {
    useMistSession,
    useOptionalMistSession: useMistSession,
    requestMistAuthRecheck: vi.fn(),
  };
});

vi.mock('../runtime/composeIntent', () => ({
  composeIntentScope: () => 'scope-da1',
  setComposeIntent: (intent: unknown) => { bridge.composeIntent = intent; },
  readComposeIntent: () => bridge.composeIntent,
  clearComposeIntent: () => { bridge.composeIntent = null; },
}));

vi.mock('./modules/ModuleWorkbench', async importOriginal => {
  const actual = await importOriginal<typeof import('./modules/ModuleWorkbench')>();
  return {
    ...actual,
    downloadModuleCsv: (name: string, headers: string[], rows: unknown[][]) => {
      bridge.exportedCsv.push({ name, headers, rows });
    },
    downloadModuleXlsx: (name: string, sheets: Array<{ name: string; headers: string[]; rows: unknown[][] }>) => {
      for (const s of sheets) bridge.exportedCsv.push({ name: `${name}:${s.name}`, headers: s.headers, rows: s.rows });
    },
  };
});

import { Nav } from '../nav';
import { XiaozhuNav, XiaozhuProposalList } from './modules/XiaozhuNav';
import { XiaozhuAutomations } from './modules/XiaozhuAutomations';
import { XiaozhuComposer, XiaozhuEmpty } from './modules/XiaozhuShell';
import { recordIndex } from '../runtime/xiaozhuRecords';
import { BatchPurchaseEditor, supplierBatchDefaults } from './modules/BatchPurchaseEditor';
import { groupTasks, QcReportEditor, QcWorkbenchPage } from './modules/QcWorkbenchPage';
import { InvoicePage } from './modules/InvoicePage';
import { FinanceLedgers } from './FinanceLedgers';
import { CustomsPage } from './modules/CustomsPage';
import { SampleRequests } from './modules/SampleRequests';
import { DevIncomingSamplesCard } from './DevIncomingSamples';
import { DevSampleFormsCard } from './DevSampleForms';
import { ProductProfile } from './modules/ProductParts';
import { quotationHistoryRows, historyExport } from './modules/QuotationHistory';
import { QuotationHistoryPage } from './modules/QuotationHistoryPage';
import { costEvidenceRows } from './modules/CostEvidence';
import { LeadPool } from './modules/LeadPool';
import { CampaignWorkbench } from './modules/MarketingPage';
import { SeasonWorkbench } from './modules/SeasonsPage';
import { InventoryPage } from './modules/InventoryPage';
import { DraftFiles, RecordFiles, sourceOptions } from './modules/fulfillmentKit';
import { DevCompareCard } from './DevCompare';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function buildDa1State(): MistState {
  const state = createMistState({ id: () => 'da1-id', now: '2027-01-02T08:00:00Z', actorName: 'Tester' }, 'empty');
  state.customers = [{ id: 'c1', code: 'CUST-01', name: 'SecretBuyer', currency: 'USD', terms: 'T/T 30天' } as any];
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
    { id: 'rel-c1', category: 'Customer', customerId: 'c1', name: 'SecretBuyer', status: 'active', contacts: [{ id: 'rc1', name: 'Alice', email: 'alice@secretbuyer.example' }] } as any,
    { id: 'rel-s1', category: 'Supplier', supplierId: 's1', name: '隐秘印染厂', status: 'active', contacts: [{ id: 'rs1', name: 'Bob', email: 'bob@yinyan.example' }] } as any,
  ];
  state.fulfillment.warehouses = [
    { id: 'wh-own', code: 'WH-01', name: '本公司杭州总仓', address: '杭州市余杭区1号', custodian: 'company', active: true } as any,
    { id: 'wh-sup', code: 'WH-02', name: '隐秘印染厂托管仓', address: '绍兴市工业园88号', custodian: 'supplier', supplierId: 's1', active: true } as any,
    { id: 'wh-leak', code: 'WH-03', name: '自建分仓-SecretBuyer', address: '联系 alice@secretbuyer.example', custodian: 'company', active: true } as any,
  ];
  state.files = [
    { id: 'f-sup', name: '报价单-bob@yinyan.example-绍兴市工业园88号.pdf', mimeType: 'application/pdf', size: 1024, storageKey: 'k1', createdAt: '2027-01-02T00:00:00Z' },
    { id: 'f-cust', name: '客户单-alice@secretbuyer.example-SecretBuyer.pdf', mimeType: 'application/pdf', size: 1024, storageKey: 'k2', createdAt: '2027-01-02T00:00:00Z' },
  ];
  state.orders = [{
    id: 'ord-1',
    code: 'SO-27-01',
    type: 'fabric',
    customerId: 'c1',
    customer: 'SecretBuyer',
    currency: 'USD',
    amount: 5000,
    due: '2027-03-01',
    owner: 'Tester',
    ownerId: 'u1',
    state: '生产中',
    season: 'SS27',
    progress: 10,
    governance: { status: 'approved', contract: { kind: 'standard', incoterm: 'FOB', deliveryPlace: 'Shanghai' } },
  } as any];
  state.orderLines = [
    {
      id: 'ol-1',
      orderId: 'ord-1',
      style: 'ST-01',
      name: '条纹面料 SecretBuyer alice@secretbuyer.example',
      qty: 100,
      unit: '米',
      price: 50,
      currency: 'USD',
      due: '2027-03-01',
    } as any,
    {
      id: 'ol-2',
      orderId: 'ord-1',
      style: 'ST-02',
      name: '纯色斜纹面料',
      qty: 200,
      unit: '米',
      price: 45,
      currency: 'USD',
      due: '2027-03-05',
    } as any,
  ];
  state.productions = [{
    id: 'prod-1',
    orderId: 'ord-1',
    lineId: 'ol-1',
    code: 'PR-01',
    factory: '隐秘印染厂',
    factoryId: 's1',
    stage: '染整',
    due: '2027-02-20',
    qty: 100,
    closed: false,
  } as any];
  return state;
}

describe('Wave DA1 FE hardening', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    bridge.perms = new Set();
    bridge.route = { view: 'assistant' };
    bridge.go = vi.fn();
    bridge.apiMock = vi.fn();
    bridge.composeIntent = null;
    bridge.exportedCsv = [];
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
  });

  function mount(node: React.ReactNode) {
    return act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: bridge.route, go: bridge.go, back: vi.fn(), canBack: false } as any}>
              {node}
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
  }

  it('DA1-01: masks XiaozhuNav, XiaozhuProposalList, XiaozhuAutomations (incl. 409 protected conflict), XiaozhuShell/XiaozhuEmpty, and recordIndex', async () => {
    const state = buildDa1State();
    state.crm = {
      opportunities: [{
        id: 'opp-1',
        code: 'OPP-01',
        customerId: 'c1',
        title: '高支面料 bob@yinyan.example',
        stage: 'proposal',
        amount: '1000',
        currency: 'USD',
      }],
    } as any;
    bridge.perms = new Set(['relations:read', 'assistant:read', 'assistant:write']);
    bridge.workspace = {
      state,
      workspace: { id: 'ws-1', revision: 1 },
      run: vi.fn(),
      saving: false,
      loading: false,
      downloadFile: vi.fn(),
      uploadFile: vi.fn(),
    };

    const convs = Array.from({ length: 7 }, (_, i) => ({
      id: `conv-${i}`,
      title: i === 0 ? '联系 隐秘印染厂 bob@yinyan.example 面料核对' : `日常对话 ${i}`,
      lastAt: '2027-01-02T08:00:00Z',
      active: false,
      tasks: i === 0 ? [{ id: 't0', instructions: '寄样到 绍兴市工业园88号', result: '已回复 bob@yinyan.example' }] : [],
    })) as any[];

    await mount(
      <div>
        <XiaozhuNav
          conversations={convs}
          activeId="conv-0"
          onSelect={vi.fn()}
          onNew={vi.fn()}
          confirmCount={1}
          runningCount={0}
          ruleCount={1}
          draftCount={0}
          onOpenConfirm={vi.fn()}
          onOpenTasks={vi.fn()}
          onOpenRules={vi.fn()}
          onOpenDrafts={vi.fn()}
          onRename={vi.fn()}
          onRemove={vi.fn()}
        />
        <XiaozhuProposalList
          proposals={[{
            id: 'prop-1',
            taskId: 'task-1',
            commandType: 'order.note',
            summary: '跟进确认',
            status: 'pending',
            createdAt: '2027-01-02T08:00:00Z',
            command: { type: 'order.note', payload: {} },
          } as any]}
          tasks={[{ id: 'task-1', name: '任务 bob@yinyan.example 绍兴市工业园88号', automationId: 'rule-1' }]}
          automationRules={[{ id: 'rule-1', name: '规则 隐秘印染厂' }]}
          onOpen={vi.fn()}
        />
        <XiaozhuEmpty
          name="Tester"
          briefHeadline="今日关注 隐秘印染厂 bob@yinyan.example 进度"
          suggestions={['查看待办']}
          onPick={vi.fn()}
        >
          <XiaozhuComposer
            value=""
            onChange={vi.fn()}
            onSend={vi.fn()}
            ready
            busy={false}
            sources={[{ id: 's-1', label: '参考 绍兴市工业园88号' }]}
            onRemoveSource={vi.fn()}
            onAttach={vi.fn()}
            files={[]}
            onRemoveFile={vi.fn()}
            attachmentRefs={[{ fileId: 'f-sup', name: '报价单-bob@yinyan.example.pdf' } as any]}
            onRemoveAttachmentRef={vi.fn()}
            voice={{
              state: 'listening',
              muted: false,
              transcript: '发给 bob@yinyan.example',
              reply: '已记录 绍兴市工业园88号',
              error: '',
              start: vi.fn(),
              stop: vi.fn(),
              toggleMute: vi.fn(),
            } as any}
            voiceAvailable
            field={React.createRef<HTMLTextAreaElement>()}
            placeholder="输入"
          />
        </XiaozhuEmpty>
      </div>,
    );

    expect(host.textContent).toContain('今日关注');
    expect(host.textContent).not.toContain('隐秘印染厂');
    expect(host.textContent).not.toContain('bob@yinyan.example');
    expect(host.textContent).not.toContain('绍兴市工业园88号');
    expect(host.querySelector('[title*="bob@yinyan.example"]')).toBeNull();
    expect(host.querySelector('[aria-label*="bob@yinyan.example"]')).toBeNull();

    const searchInput = host.querySelector('input[type="search"]') as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    for (const secret of ['bob@yinyan.example', '绍兴市工业园88号', '隐秘印染厂', '已隐藏']) {
      await act(async () => { fireEvent.change(searchInput, { target: { value: secret } }); });
      expect(host.textContent).toContain('没有匹配的对话');
    }
    await act(async () => { fireEvent.change(searchInput, { target: { value: '面料核对' } }); });
    expect(host.textContent).not.toContain('没有匹配的对话');

    const idx = recordIndex(state, undefined, { canReadCustomers: true, canReadSuppliers: false });
    expect(idx.some(item => item.text === 'OPP-01')).toBe(true);
    expect(idx.some(item => item.text.includes('bob@yinyan.example'))).toBe(false);

    // XiaozhuAutomations: 1) protected rule disables edit; 2) 409 conflict whose latest version became protected auto-exits edit mode
    let rulesResp = [{
      id: 'rule-clean',
      name: '每日汇总',
      trigger: 'daily' as const,
      time: '09:00',
      instructions: '检查待办',
      enabled: true,
      version: 1,
      runs: [{ at: '2027-01-02T01:00:00Z', taskId: 'tk1', detail: '回执 bob@yinyan.example' }],
      halted: { code: 'ERR', message: '失败于 绍兴市工业园88号' },
    }];
    bridge.apiMock.mockImplementation(async (_url: string, init?: { method?: string }) => {
      if (init?.method === 'PUT') {
        rulesResp = [{
          ...rulesResp[0],
          version: 2,
          name: '通知 隐秘印染厂',
          instructions: '发邮件给 bob@yinyan.example',
        }];
        throw Object.assign(new Error('conflict'), { status: 409 });
      }
      return { items: rulesResp };
    });
    await mount(
      <XiaozhuAutomations open onClose={vi.fn()} workspaceId="ws-1" scopeKey="da1" storageScope="da1" />,
    );
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    expect(document.body.textContent).not.toContain('bob@yinyan.example');
    expect(document.body.textContent).not.toContain('绍兴市工业园88号');

    const editBtn = document.body.querySelector('button[aria-label="编辑 每日汇总"]') as HTMLButtonElement;
    expect(editBtn).not.toBeNull();
    expect(editBtn.disabled).toBe(false);
    await act(async () => { fireEvent.click(editBtn); });
    const saveBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === '保存') as HTMLButtonElement;
    expect(saveBtn).toBeDefined();
    await act(async () => { fireEvent.click(saveBtn); });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    // After 409 reloads protected v2, edit form must auto-exit & never leak secret into inputs
    expect(document.body.querySelector('[data-automation-form]')).toBeNull();
    expect(document.body.textContent).not.toContain('隐秘印染厂');
    expect(document.body.textContent).not.toContain('bob@yinyan.example');
  });

  it('DA1-02: BatchPurchaseEditor masks customer tokens, blocks invalid calendar date 2027-02-30, and submits raw protected description intact on valid date', async () => {
    const state = buildDa1State();
    state.fulfillment.purchases = [{
      id: 'po-hist',
      code: 'PO-HIST',
      kind: 'material',
      state: 'approved',
      supplierId: 's1',
      supplier: '隐秘印染厂',
      currency: 'CNY',
      terms: '给 SecretBuyer 专用条款',
      createdAt: '2027-01-01T00:00:00Z',
    } as any];
    bridge.perms = new Set(['procurement:write', 'suppliers:read']);
    bridge.workspace = { state, workspace: { id: 'ws-1', revision: 1 }, saving: false, loading: false };
    const run = vi.fn().mockResolvedValue({ result: { id: 'po-new' }, revision: 2 });

    expect(supplierBatchDefaults(state, 's1', ['SecretBuyer', 'alice@secretbuyer.example']).terms).toBeUndefined();

    await mount(
      <BatchPurchaseEditor
        state={state}
        domain="fabric"
        entry="order"
        day="2027-01-02"
        initialOrderId="ord-1"
        run={run}
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    );

    expect(host.textContent).toContain('SO-27-01');
    expect(host.textContent).not.toContain('SecretBuyer');
    expect(host.textContent).not.toContain('alice@secretbuyer.example');
    expect(host.querySelector('[aria-label*="SecretBuyer"]')).toBeNull();
    expect(host.querySelector('[aria-label*="alice@secretbuyer.example"]')).toBeNull();

    const descInput = host.querySelector('input[aria-label^="SO-27-01"][aria-label$="品名"]') as HTMLInputElement;
    expect(descInput).not.toBeNull();
    expect(descInput.readOnly || descInput.disabled).toBe(true);

    const searchInput = host.querySelector('input[type="search"], input[placeholder*="搜索"]') as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    for (const secret of ['SecretBuyer', 'alice@secretbuyer.example', '已隐藏']) {
      await act(async () => { fireEvent.change(searchInput, { target: { value: secret } }); });
      expect(host.textContent).toContain('没有匹配的订单条目');
    }
    await act(async () => { fireEvent.change(searchInput, { target: { value: '' } }); });
    expect(host.textContent).toContain('SO-27-01');

    // Fill all required fields for BOTH order lines
    const kindSelect = host.querySelector('select[aria-label="采购内容"]') as HTMLSelectElement;
    const supSelect = host.querySelector('select[aria-label="供应商"]') as HTMLSelectElement;
    const dueInput = host.querySelector('input[aria-label="要求交期"]') as HTMLInputElement;
    const destInput = host.querySelector('input[aria-label="主要交付地点"]') as HTMLInputElement;
    expect(kindSelect).not.toBeNull();
    expect(supSelect).not.toBeNull();
    expect(dueInput).not.toBeNull();
    expect(destInput).not.toBeNull();
    await act(async () => { fireEvent.change(kindSelect, { target: { value: 'finished' } }); });
    await act(async () => { fireEvent.change(supSelect, { target: { value: 's1' } }); });
    // Re-query terms select AFTER supplierId changes because OptionInput re-keys on supplierId
    const termsSelect = host.querySelector('select[aria-label="付款条件"]') as HTMLSelectElement;
    expect(termsSelect).not.toBeNull();
    await act(async () => { fireEvent.change(termsSelect, { target: { value: '月结 30 天' } }); });
    await act(async () => { fireEvent.change(destInput, { target: { value: '本公司杭州总仓' } }); });

    // Ensure both rows are checked and have positive quantity & price
    const checkboxes = Array.from(host.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    expect(checkboxes.length).toBeGreaterThanOrEqual(2);
    for (const cb of checkboxes) {
      if (!cb.checked) await act(async () => { fireEvent.click(cb); });
    }
    const priceInputs = Array.from(host.querySelectorAll('input[aria-label^="SO-27-01"][aria-label*="单价"]')) as HTMLInputElement[];
    expect(priceInputs.length).toBe(2);
    for (const pi of priceInputs) {
      await act(async () => { fireEvent.change(pi, { target: { value: '25' } }); });
    }

    const form = host.querySelector('form') as HTMLFormElement;
    expect(form).not.toBeNull();

    // 1) Invalid date 2027-02-30 must be rejected before run()
    await act(async () => { fireEvent.change(dueInput, { target: { value: '2027-02-30' } }); });
    await act(async () => { fireEvent.submit(form); });
    expect(run).not.toHaveBeenCalled();

    // 2) Valid date 2027-02-28 submits cleanly and preserves raw hidden description on ol-1
    await act(async () => { fireEvent.change(dueInput, { target: { value: '2027-02-28' } }); });
    await act(async () => { fireEvent.submit(form); });
    expect(run).toHaveBeenCalledTimes(1);
    const submittedItems = run.mock.calls[0][0].payload.items;
    expect(submittedItems).toHaveLength(2);
    expect(submittedItems[0].description).toBe('ST-01 条纹面料 SecretBuyer alice@secretbuyer.example');
  });

  it('DA1-03: groupTasks, QcWorkbenchPage (incl. QcBusinessHistory & QcReportCard), and QcReportEditor mask all supplier secrets & close search oracle', async () => {
    const state = buildDa1State();
    const report = {
      id: 'qcr-1',
      taskId: 'qc-1',
      report: 'RPT-27-01',
      result: 'conditional' as const,
      reviewer: 'Inspector',
      reviewedAt: '2027-01-02T03:00:00Z',
      location: '本公司杭州总仓 · 绍兴市工业园88号 · bob@yinyan.example',
      opinion: '建议 隐秘印染厂 bob@yinyan.example 返工',
      aql: {
        lotSize: 100,
        inspected: 20,
        critical: 0,
        major: 1,
        minor: 0,
        outcome: { sampleSize: 20, result: 'pass', major: { accept: 1 }, minor: { accept: 2 } },
        defects: '纬斜 绍兴市工业园88号',
      },
      garmentChecks: { note: '洗标联系 bob@yinyan.example' },
      measurements: [],
      fileIds: [],
    };
    const task = {
      id: 'qc-1',
      code: 'QC-27-01',
      domain: 'fabric',
      kind: 'production',
      state: 'reported',
      source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'ol-1', productionId: 'prod-1' },
      factory: '隐秘印染厂',
      factoryId: 's1',
      location: '本公司杭州总仓 · 绍兴市工业园88号 · bob@yinyan.example',
      contact: 'Bob bob@yinyan.example',
      due: '2027-02-10',
      createdAt: '2027-01-02T01:00:00Z',
      reportIds: ['qcr-1'],
      businessConfirmation: { result: 'rejected', actor: 'Tester', at: '2027-01-02T04:00:00Z', note: '请转告 隐秘印染厂 bob@yinyan.example 重做' },
      businessHistory: [{
        id: 'bh-1',
        reportId: 'qcr-1',
        reason: 'new_report',
        archivedBy: 'Tester',
        archivedAt: '2027-01-02T04:30:00Z',
        confirmation: { result: 'rejected', actor: 'Tester', at: '2027-01-02T04:00:00Z', note: '历史确认 隐秘印染厂 bob@yinyan.example' },
        continued: { actor: 'Tester', at: '2027-01-02T04:20:00Z', note: '历史继续 绍兴市工业园88号' },
      }],
    } as any;
    state.fulfillment.qcTasks = [task];
    state.fulfillment.qcReports = [report as any];

    const groups = groupTasks([task], state, false, true);
    expect(groups).toHaveLength(1);
    expect(groups[0].location).not.toContain('绍兴市工业园88号');
    expect(groups[0].location).not.toContain('bob@yinyan.example');
    expect(groups[0].contacts.join(' ')).not.toContain('bob@yinyan.example');

    bridge.perms = new Set(['qc:read', 'qc:fabric_chain:write', 'relations:read']);
    bridge.route = { view: 'qc-workbench', id: 'qc-1', section: 'production', detail: 'full' };
    bridge.workspace = { state, workspace: { id: 'ws-1', revision: 1 }, saving: false, loading: false, run: vi.fn(), refresh: vi.fn() };
    await mount(<QcWorkbenchPage />);
    expect(host.textContent).toContain('QC-27-01');
    expect(host.textContent).toContain('RPT-27-01');
    expect(host.textContent).not.toContain('隐秘印染厂');
    expect(host.textContent).not.toContain('绍兴市工业园88号');
    expect(host.textContent).not.toContain('bob@yinyan.example');

    // List mode search oracle check
    bridge.route = { view: 'qc-workbench', id: 'qc-1', section: 'production' };
    await mount(<QcWorkbenchPage />);
    expect(host.textContent).toContain('QC-27-01');
    const searchInput = host.querySelector('input[type="search"], input[placeholder*="搜索"]') as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    for (const secret of ['绍兴市工业园88号', 'bob@yinyan.example', '已隐藏']) {
      await act(async () => { fireEvent.change(searchInput, { target: { value: secret } }); });
      expect(host.textContent).toContain('没有符合条件的QC任务');
    }

    // QcReportEditor must NOT prefill mixed-secret location and must mask CardHeader & contact
    await mount(<QcReportEditor task={task} onClose={vi.fn()} />);
    const locInput = host.querySelector('input[aria-label*="检查地点"], input[placeholder*="地点"]') as HTMLInputElement | null;
    if (locInput) expect(locInput.value).toBe('');
    expect(host.textContent).toContain('QC-27-01');
    expect(host.textContent).not.toContain('隐秘印染厂');
    expect(host.textContent).not.toContain('绍兴市工业园88号');
    expect(host.textContent).not.toContain('bob@yinyan.example');
  });

  it('DA1-04: InvoicePage masks externalRef/search/CSV/receivableDueCondition.terms; FinanceLedgers renders statement, masks ref, suppresses deductions & disables export when claimsHidden', async () => {
    const state = buildDa1State();
    state.invoices = [{
      id: 'inv-1',
      code: 'INV-27-01',
      orderId: 'ord-1',
      customerId: 'c1',
      customer: 'SecretBuyer',
      externalRef: 'EXT-隐秘印染厂-bob@yinyan.example',
      receivableDueCondition: { kind: 'deliveryAcceptance', days: 30, terms: '验收条款 绍兴市工业园88号 bob@yinyan.example' },
      currency: 'USD',
      amount: 1000,
      paid: 0,
      open: 1000,
      issuedAt: '2027-01-02',
      due: '2027-02-01',
      status: 'issued',
    } as any];
    state.payables = {
      bills: [{
        id: 'pb-1',
        code: 'PB-01',
        invoiceNo: 'FP-SecretBuyer-alice@secretbuyer.example',
        supplierId: 's1',
        supplier: '隐秘印染厂',
        currency: 'CNY',
        amount: 2000,
        invoiceDate: '2027-01-01',
        registeredAt: '2027-01-01T01:00:00Z',
        due: '2027-01-31',
        state: 'open',
        lines: [],
        disputes: [],
      }],
      deductions: [{
        id: 'ded-1',
        code: 'DED-CLAIM-01',
        reference: 'SecretBuyer 索赔扣款',
        supplierId: 's1',
        supplier: '隐秘印染厂',
        currency: 'CNY',
        amount: 300,
        at: '2027-01-02T01:00:00Z',
        reversed: false,
      }],
      payments: [],
      requests: [],
      allocations: [],
      plans: [],
      settlements: [],
      prepaymentMoves: [],
      reversals: [],
    } as any;

    // 1) InvoicePage without suppliers:read
    bridge.perms = new Set(['invoices:read', 'invoices:write', 'relations:read']);
    bridge.route = { view: 'invoices', id: 'inv-1' };
    bridge.workspace = { state, workspace: { id: 'ws-1', revision: 1 }, saving: false, loading: false, run: vi.fn(), refresh: vi.fn() };
    await mount(<InvoicePage />);
    expect(host.textContent).toContain('INV-27-01');
    expect(host.textContent).not.toContain('隐秘印染厂');
    expect(host.textContent).not.toContain('bob@yinyan.example');
    expect(host.textContent).not.toContain('绍兴市工业园88号');

    // Back to list view & verify CSV export + search oracle
    bridge.route = { view: 'invoices' };
    await mount(<InvoicePage />);
    expect(host.textContent).toContain('INV-27-01');
    const invSearch = host.querySelector('input[type="search"], input[placeholder*="搜索"]') as HTMLInputElement;
    expect(invSearch).not.toBeNull();
    for (const secret of ['bob@yinyan.example', '隐秘印染厂', '已隐藏']) {
      await act(async () => { fireEvent.change(invSearch, { target: { value: secret } }); });
      expect(host.textContent).not.toContain('INV-27-01');
    }
    await act(async () => { fireEvent.change(invSearch, { target: { value: '' } }); });
    const exportBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('导出')) as HTMLButtonElement;
    expect(exportBtn).toBeDefined();
    await act(async () => { fireEvent.click(exportBtn); });
    expect(bridge.exportedCsv.length).toBeGreaterThan(0);
    const invCsvText = JSON.stringify(bridge.exportedCsv);
    expect(invCsvText).toContain('INV-27-01');
    expect(invCsvText).not.toContain('绍兴市工业园88号');
    expect(invCsvText).not.toContain('bob@yinyan.example');

    // 2) FinanceLedgers without relations:read & with claims hidden
    bridge.perms = new Set(['vouchers:read', 'invoices:read', 'suppliers:read']);
    bridge.route = { view: 'finance' };
    bridge.workspace = {
      state,
      workspace: { id: 'ws-1', revision: 1, access: { hidden: [{ key: 'claims', reason: 'no permission' }] } },
      saving: false,
      loading: false,
      run: vi.fn(),
      refresh: vi.fn(),
    };
    await mount(<FinanceLedgers />);
    const statementTab = Array.from(host.querySelectorAll('button, [role="tab"]')).find(b => b.textContent?.includes('供应商对账单')) as HTMLElement;
    expect(statementTab).toBeDefined();
    await act(async () => { fireEvent.click(statementTab); });
    const supSelect = host.querySelector('select[aria-label="对账供应商"]') as HTMLSelectElement;
    expect(supSelect).not.toBeNull();
    await act(async () => { fireEvent.change(supSelect, { target: { value: 's1' } }); });
    expect(host.textContent).toContain('PB-01');
    expect(host.textContent).not.toContain('SecretBuyer');
    expect(host.textContent).not.toContain('alice@secretbuyer.example');
    expect(host.textContent).not.toContain('DED-CLAIM-01');
    const xlsxBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('导出 Excel')) as HTMLButtonElement;
    expect(xlsxBtn).toBeDefined();
    expect(xlsxBtn.disabled).toBe(true);
  });

  it('DA1-05: CustomsPage & LetterOfCredits render real records, mask portOfLoading/declarationNo/expiryPlace, and block search oracle', async () => {
    const state = buildDa1State();
    state.fulfillment.shipments = [{
      id: 'shp-1',
      code: 'SHP-27-01',
      domain: 'fabric',
      customerId: 'c1',
      customer: 'SecretBuyer',
      mode: 'sea',
      state: 'preparing',
      portOfLoading: '本公司杭州总仓 · 绍兴市工业园88号',
      portOfDischarge: 'Rotterdam · bob@yinyan.example',
      incoterm: 'FOB',
      lines: [{ id: 'sl-1', orderId: 'ord-1', lineId: 'ol-1', quantity: 100, unit: '米' }],
      createdAt: '2027-01-02T01:00:00Z',
    } as any];
    state.fulfillment.customs = [{
      id: 'cus-1',
      code: 'CUS-27-01',
      declarationNo: 'DEC-隐秘印染厂-bob@yinyan.example',
      shipmentId: 'shp-1',
      status: 'draft',
      origin: '绍兴市工业园88号',
      tradeMode: 'FOB bob@yinyan.example',
      note: '联系 bob@yinyan.example',
      fileIds: [],
      createdAt: '2027-01-02T01:00:00Z',
    } as any];
    (state as any).letterOfCredits = [{
      id: 'lc-1',
      code: 'LC-27-01',
      lcNo: 'LC-27-01',
      domain: 'fabric',
      orderIds: ['ord-1'],
      customerId: 'c1',
      customer: 'SecretBuyer',
      status: 'active',
      currency: 'USD',
      amount: 5000,
      issuingBank: 'HSBC',
      expiryDate: '2027-04-01',
      expiryPlace: '本公司杭州总仓 · 绍兴市工业园88号',
      note: '单证 bob@yinyan.example',
      presentations: [],
      amendments: [],
      fileIds: [],
      createdAt: '2027-01-02T01:00:00Z',
    }];

    bridge.perms = new Set(['customs:read', 'customs:write', 'relations:read']);
    bridge.route = { view: 'customs', id: 'cus-1' };
    bridge.workspace = { state, workspace: { id: 'ws-1', revision: 1 }, saving: false, loading: false, run: vi.fn(), refresh: vi.fn() };
    await mount(<CustomsPage />);
    expect(host.textContent).toContain('CUS-27-01');
    expect(host.textContent).not.toContain('隐秘印染厂');
    expect(host.textContent).not.toContain('绍兴市工业园88号');
    expect(host.textContent).not.toContain('bob@yinyan.example');

    const cusSearch = host.querySelector('input[type="search"], input[placeholder*="搜索"]') as HTMLInputElement;
    expect(cusSearch).not.toBeNull();
    for (const secret of ['绍兴市工业园88号', 'bob@yinyan.example', '已隐藏']) {
      await act(async () => { fireEvent.change(cusSearch, { target: { value: secret } }); });
      expect(host.textContent).toContain('没有符合条件的报关记录');
    }
    await act(async () => { fireEvent.change(cusSearch, { target: { value: '' } }); });

    // Switch to LC tab and switch domain to fabric
    bridge.route = { view: 'customs', section: 'lc' };
    await mount(<CustomsPage />);
    const fabricSeg = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('面料业务'));
    if (fabricSeg) await act(async () => { fireEvent.click(fabricSeg); });
    expect(host.textContent).toContain('LC-27-01');
    expect(host.textContent).not.toContain('绍兴市工业园88号');
    expect(host.textContent).not.toContain('bob@yinyan.example');
  });

  it('DA1-06: SampleRequests (top-level state.sampleRequests) + DevIncomingSamplesCard & DevSampleFormsCard mask mixed-prefix location and safe receive prefill', async () => {
    const state = buildDa1State();
    const dev = {
      id: 'dev-1',
      code: 'DEV-27-01',
      name: '新品 隐秘印染厂 bob@yinyan.example',
      style: 'ST-DEV-01',
      customerId: 'c1',
      customer: 'SecretBuyer',
      values: { domain: 'fabric', initiator: 'customer' },
      versionIds: ['ver-1'],
    } as any;
    const version = {
      id: 'ver-1',
      devId: 'dev-1',
      label: 'V1',
      factory: '隐秘印染厂',
      factoryId: 's1',
      returnedAt: '2027-01-01',
      dispatches: [],
    } as any;
    state.devs = [dev];
    state.versions = [version];
    state.fulfillment.samples = [
      {
        id: 'smp-inc-1',
        code: 'SMP-INC-01',
        name: '原样',
        form: '色卡',
        quantity: 2,
        available: 2,
        unit: '米',
        location: '本公司杭州总仓 · 绍兴市工业园88号 · bob@yinyan.example',
        source: { kind: 'developmentIncoming', devId: 'dev-1', receiptId: 'rec-1' },
        receivedAt: '2027-01-01',
        fileIds: [],
      } as any,
      {
        id: 'smp-ver-1',
        code: 'SMP-VER-01',
        name: '回样',
        form: '米样',
        quantity: 3,
        available: 3,
        unit: '米',
        location: '本公司杭州总仓 · 绍兴市工业园88号',
        source: { kind: 'version', devId: 'dev-1', versionId: 'ver-1' },
        receivedAt: '2027-01-01',
      } as any,
    ];
    state.sampleRequests = [{
      id: 'sr-1',
      code: 'SR-27-01',
      customerId: 'c1',
      customer: 'SecretBuyer',
      description: '寄送 绍兴市工业园88号 bob@yinyan.example',
      recipient: 'Alice',
      address: 'NYC',
      quantity: 2,
      unit: '米',
      neededBy: '2027-02-01',
      requester: 'Tester',
      state: 'open',
      note: '内部备注 隐秘印染厂',
      shipments: [],
      createdAt: '2027-01-02T01:00:00Z',
    } as any];

    bridge.perms = new Set(['products:read', 'products:write', 'relations:read', 'samples:read']);
    bridge.route = { view: 'samples', id: 'sr-1', section: 'requests' };
    bridge.workspace = {
      state,
      workspace: {
        id: 'ws-1',
        revision: 1,
        developmentIncomingAccess: { readableDevIds: ['dev-1'], writableDevIds: ['dev-1'] },
      },
      saving: false,
      loading: false,
      run: vi.fn(),
      refresh: vi.fn(),
    };

    await mount(<SampleRequests />);
    expect(host.textContent).toContain('SR-27-01');
    expect(host.textContent).not.toContain('绍兴市工业园88号');
    expect(host.textContent).not.toContain('bob@yinyan.example');
    expect(host.textContent).not.toContain('隐秘印染厂');

    const srSearch = host.querySelector('input[type="search"], input[placeholder*="搜索"]') as HTMLInputElement;
    expect(srSearch).not.toBeNull();
    for (const secret of ['绍兴市工业园88号', 'bob@yinyan.example', '已隐藏']) {
      await act(async () => { fireEvent.change(srSearch, { target: { value: secret } }); });
      expect(host.textContent).toContain('没有符合条件的申请');
    }

    await mount(
      <div>
        <DevSampleFormsCard state={state} dev={dev} version={version} run={vi.fn()} />
        <DevIncomingSamplesCard state={state} dev={dev} access={{ readableDevIds: ['dev-1'], writableDevIds: ['dev-1'] }} />
      </div>,
    );
    expect(host.textContent).toContain('SMP-VER-01');
    expect(host.textContent).toContain('SMP-INC-01');
    expect(host.textContent).not.toContain('绍兴市工业园88号');
    expect(host.textContent).not.toContain('bob@yinyan.example');

    const receiveBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('登记来样')) as HTMLButtonElement;
    expect(receiveBtn).toBeDefined();
    await act(async () => { fireEvent.click(receiveBtn); });
    const nameInput = document.body.querySelector('input[aria-label="来样名称"]') as HTMLInputElement;
    expect(nameInput).not.toBeNull();
    expect(nameInput.value).toBe('');
  });

  it('DA1-07: ProductSources with suppliers:read & NO relations:read renders supplier row while masking hidden customer conditions & FileName', async () => {
    const state = buildDa1State();
    const product = {
      id: 'prod-a',
      sku: 'SKU-01',
      name: '全棉斜纹',
      category: 'trimming',
      status: 'active',
      currency: 'CNY',
      unit: '米',
      sources: [{
        supplierId: 's1',
        price: '18.5',
        currency: 'CNY',
        quoteTerms: {
          date: '2027-01-01',
          unit: '米',
          conditions: '专供 SecretBuyer alice@secretbuyer.example',
          fileIds: ['f-cust'],
        },
      }],
    } as any;
    state.market.products = [product];

    // User HAS suppliers:read (so supplier quote section actually renders!) and LACKS relations:read
    bridge.perms = new Set(['products:read', 'products:write', 'suppliers:read', 'procurement:write']);
    bridge.workspace = { state, workspace: { id: 'ws-1', revision: 1 }, saving: false, loading: false, run: vi.fn(), downloadFile: vi.fn(), fileUrl: () => '/api/file' };
    await mount(<ProductProfile product={product} />);
    expect(host.textContent).toContain('隐秘印染厂');
    expect(host.textContent).not.toContain('SecretBuyer');
    expect(host.textContent).not.toContain('alice@secretbuyer.example');
  });

  it('DA1-08: quotationHistoryRows, historyExport, QuotationHistoryPage, and costEvidenceRows mask hidden supplier tokens and close search oracle', async () => {
    const state = buildDa1State();
    const q1 = {
      id: 'q1',
      code: 'QT-01',
      customerId: 'c1',
      status: 'Draft',
      currency: 'USD',
      createdAt: '2027-01-02T00:00:00Z',
      lines: [{ id: 'ql1', productId: 'prod-hist-1', name: '全棉', style: 'ST-A', qty: '100', unit: '米', price: '5', amount: '500', specification: '规格' }],
    } as any;
    const q2 = {
      id: 'q2',
      code: 'QT-02',
      customerId: 'c1',
      status: 'Sent',
      currency: 'USD',
      deliveryTerms: 'FOB 绍兴市工业园88号',
      paymentTerms: 'T/T',
      createdAt: '2027-01-01T00:00:00Z',
      lines: [{ id: 'ql2', productId: 'prod-hist-1', name: '全棉 bob@yinyan.example', style: 'ST-bob@yinyan.example', qty: '100', unit: '米', price: '5', amount: '500', specification: '地址 绍兴市工业园88号' }],
    } as any;
    state.market.quotations = [q1, q2];
    state.platform.boms = [{
      id: 'bom-1',
      code: 'BOM-01',
      orderId: 'ord-1',
      description: '印染工艺 绍兴市工业园88号 bob@yinyan.example',
      currency: 'CNY',
      total: 120,
      state: 'Confirmed',
    } as any];

    for (const secret of ['bob@yinyan.example', '绍兴市工业园88号', '已隐藏']) {
      const hits = quotationHistoryRows(state, q1, q1.lines[0], { source: 'all', customer: 'all', base: 'all', query: secret }, true, false);
      expect(hits).toHaveLength(0);
    }
    const allHits = quotationHistoryRows(state, q1, q1.lines[0], { source: 'all', customer: 'all', base: 'all', query: '' }, true, false);
    expect(allHits).toHaveLength(1);
    const exported = JSON.stringify(historyExport(state, q1, q1.lines[0], allHits[0], { canReadCustomers: true, canReadSuppliers: false }));
    expect(exported).not.toContain('bob@yinyan.example');
    expect(exported).not.toContain('绍兴市工业园88号');

    bridge.perms = new Set(['quotations:read', 'relations:read']);
    bridge.route = { view: 'quotations', id: 'q1', section: 'compare:ql1' };
    bridge.workspace = { state, workspace: { id: 'ws-1', revision: 1 }, saving: false, loading: false, run: vi.fn(), refresh: vi.fn() };
    await mount(<QuotationHistoryPage />);
    expect(host.textContent).toContain('QT-02');
    expect(host.textContent).not.toContain('bob@yinyan.example');
    expect(host.textContent).not.toContain('绍兴市工业园88号');

    const evidence = costEvidenceRows(state, { canReadCustomers: true, canReadSuppliers: false });
    const bomEv = evidence.find(e => e.id === 'reference:bom-1');
    expect(bomEv?.description).not.toContain('bob@yinyan.example');
    expect(bomEv?.description).not.toContain('绍兴市工业园88号');
    expect(bomEv?.searchDescription).not.toContain('bob@yinyan.example');
  });

  it('DA1-09: LeadPool blocks supplier email search oracle, MarketingPage filters hidden supplier emails from BCC, and SeasonsPage ShowDetail masks lead email & blocks editing', async () => {
    const state = buildDa1State();
    state.market.campaigns = [{
      id: 'cmp-1',
      code: 'CMP-01',
      name: '春季推广',
      type: '邮件推广',
      status: 'Active',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      target: '欧美买家',
      budget: '1000',
      actualCost: '0',
      currency: 'USD',
      owner: 'Tester',
      productIds: [],
      fileIds: [],
      note: '',
    } as any];
    state.market.seasons = [{
      id: 'sea-1',
      code: 'SS27',
      name: '27春夏',
      status: 'Active',
      startDate: '2027-01-01',
      endDate: '2027-06-30',
      milestones: [],
      fileIds: [],
    } as any];
    state.market.shows = [{
      id: 'shw-1',
      seasonId: 'sea-1',
      name: '法兰克福面料展',
      location: 'Frankfurt',
      startDate: '2027-01-10',
      endDate: '2027-01-12',
      status: 'Active',
      currency: 'USD',
      cost: '1000',
      fileIds: [],
    } as any];
    state.market.leads = [
      {
        id: 'lead-1',
        source: 'campaign',
        parentId: 'cmp-1',
        name: '李明',
        company: '测试贸易',
        email: 'bob@yinyan.example',
        phone: '',
        demand: '全棉面料',
        status: 'New',
        followUpDate: '2027-01-10',
        estimatedValue: '500',
        actualValue: '0',
        currency: 'USD',
        note: '',
        fileIds: [],
      } as any,
      {
        id: 'lead-2',
        source: 'campaign',
        parentId: 'cmp-1',
        name: '张华',
        company: '正常买家',
        email: 'clean@buyer.example',
        phone: '',
        demand: '斜纹布',
        status: 'New',
        followUpDate: '2027-01-12',
        estimatedValue: '800',
        actualValue: '0',
        currency: 'USD',
        note: '',
        fileIds: [],
      } as any,
      {
        id: 'lead-show-1',
        source: 'show',
        parentId: 'shw-1',
        name: '展会线索甲',
        company: '展会贸易',
        email: 'bob@yinyan.example',
        phone: '',
        demand: '色织布',
        status: 'New',
        followUpDate: '2027-01-15',
        estimatedValue: '600',
        actualValue: '0',
        currency: 'USD',
        note: '',
        fileIds: [],
      } as any,
    ];

    bridge.perms = new Set(['marketing:read', 'marketing:write', 'seasons:read', 'seasons:write', 'relations:read', 'emails:write']);
    bridge.route = { view: 'marketing', id: 'cmp-1' };
    bridge.workspace = { state, workspace: { id: 'ws-1', revision: 1 }, saving: false, loading: false, run: vi.fn(), command: vi.fn(), refresh: vi.fn() };

    await mount(<LeadPool state={state} today="2027-01-02" onOpen={vi.fn()} canReadCustomers canReadSuppliers={false} />);
    expect(host.textContent).toContain('李明');
    const search = host.querySelector('input[type="search"], input[placeholder*="搜索"], input') as HTMLInputElement;
    expect(search).not.toBeNull();
    await act(async () => { fireEvent.change(search, { target: { value: 'bob@yinyan.example' } }); });
    expect(host.textContent).not.toContain('李明');

    await mount(
      <CampaignWorkbench
        tabs={<div />}
        input={() => ({ title: '编辑', fields: [], initialValues: {}, submit: vi.fn() })}
        onEdit={vi.fn()}
        products={() => null}
        attachments={() => null}
        history={() => null}
      />,
    );
    const sendBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('发送推广邮件')) as HTMLButtonElement;
    expect(sendBtn).toBeDefined();
    expect(sendBtn.disabled).toBe(false);
    await act(async () => { fireEvent.click(sendBtn); });
    expect(bridge.composeIntent).not.toBeNull();
    expect(bridge.composeIntent.bcc).toBe('clean@buyer.example');
    expect(bridge.composeIntent.bcc).not.toContain('bob@yinyan.example');

    // SeasonWorkbench ShowDetail masks hidden supplier email on show lead and disables editing that lead
    bridge.route = { view: 'seasons', id: 'shw-1', section: 'shows', detail: 'full' };
    await mount(<SeasonWorkbench attachments={() => null} history={() => null} />);
    expect(host.textContent).toContain('法兰克福面料展');
    expect(host.textContent).toContain('展会线索甲');
    expect(host.textContent).not.toContain('bob@yinyan.example');
    const leadEditBtn = Array.from(host.querySelectorAll('[data-show-leads] button')).find(b => b.textContent?.trim() === '编辑') as HTMLButtonElement;
    expect(leadEditBtn).toBeDefined();
    expect(leadEditBtn.disabled).toBe(true);
  });

  it('DA1-10: InventoryPage StockDetail (state.fulfillment.stock), RecordFiles/DraftFiles, sourceOptions, DevCompareCard mask hidden tokens & 0 legacy collectHiddenCounterpartyNames remain', async () => {
    const state = buildDa1State();
    state.fulfillment.stock = [{
      id: 'stk-1',
      orderId: 'ord-1',
      lineId: 'ol-1',
      name: '斜纹坯布 SecretBuyer',
      warehouseId: 'wh-leak',
      location: '自建分仓-SecretBuyer',
      sourceKind: 'other',
      otherReceipt: { source: '退货来源 SecretBuyer', reason: 'return', evidence: '凭据 alice@secretbuyer.example' },
      quantity: 10,
      onHand: 10,
      available: 0,
      locked: 10,
      unit: '米',
      batchNumber: 'B-01',
      owner: 'Tester',
      createdAt: '2027-01-01T00:00:00Z',
      claimId: 'clm-1',
      goodsId: 'gd-1',
    } as any];
    state.fulfillment.reservations = [{
      id: 'res-1',
      stockId: 'stk-1',
      orderId: 'ord-1',
      lineId: 'ol-1',
      quantity: 2,
      released: 0,
      purpose: '备货 SecretBuyer alice@secretbuyer.example',
    } as any];
    state.fulfillment.receivedRecords = [{
      id: 'rr-1',
      stockId: 'stk-1',
      source: { shipmentId: 'shp-1' },
      fileIds: [],
      disposal: { actor: 'Tester', at: '2027-01-02T01:00:00Z', basis: '客户 SecretBuyer alice@secretbuyer.example 同意报废', fileIds: [] },
    } as any];
    state.fulfillment.stockMovements = [{
      id: 'mv-1',
      stockId: 'stk-1',
      kind: 'issue',
      quantity: 2,
      person: '接收人 SecretBuyer',
      location: '自建分仓-SecretBuyer',
      note: '出库 alice@secretbuyer.example',
      actor: 'Tester',
      at: '2027-01-02T02:00:00Z',
      shipmentLinkHistory: [{
        shipmentId: 'shp-1',
        unlinkedBy: 'Tester',
        unlinkedAt: '2027-01-02T03:00:00Z',
        unlinkReason: '客户 SecretBuyer 改期',
        evidence: '邮件 alice@secretbuyer.example',
        correctionEvidence: '确认函 SecretBuyer',
      }],
    } as any];

    // InventoryPage StockDetail without relations:read
    bridge.perms = new Set(['inventory:read', 'suppliers:read']);
    bridge.route = { view: 'inventory', id: 'stk-1' };
    bridge.workspace = { state, workspace: { id: 'ws-1', revision: 1 }, saving: false, loading: false, run: vi.fn(), refresh: vi.fn(), downloadFile: vi.fn(), uploadFile: vi.fn() };
    await mount(<InventoryPage />);
    expect(host.textContent).toContain('B-01');
    expect(host.textContent).not.toContain('SecretBuyer');
    expect(host.textContent).not.toContain('alice@secretbuyer.example');

    // RecordFiles & DraftFiles without suppliers:read
    bridge.perms = new Set(['relations:read']);
    await mount(
      <div>
        <RecordFiles ids={['f-sup']} />
        <DraftFiles ids={['f-sup']} onChange={vi.fn()} />
      </div>,
    );
    expect(host.textContent).not.toContain('bob@yinyan.example');
    expect(host.textContent).not.toContain('绍兴市工业园88号');

    // sourceOptions & DevCompareCard without suppliers:read
    state.orderLines[0].name = '斜纹面料 bob@yinyan.example';
    const opts = sourceOptions(state, true, false, true);
    expect(JSON.stringify(opts)).not.toContain('bob@yinyan.example');
    expect(JSON.stringify(opts)).not.toContain('隐秘印染厂');

    const dev = {
      id: 'dev-c1',
      code: 'DEV-CMP-01',
      name: '比样面料',
      style: 'ST-CMP',
      values: { domain: 'fabric', initiator: 'internal' },
      versionIds: ['vc1', 'vc2'],
    } as any;
    state.devs = [dev];
    state.versions = [
      { id: 'vc1', devId: 'dev-c1', label: 'V1', factory: '隐秘印染厂', fabric: '联系 bob@yinyan.example', size: '150cm', confirmations: [] } as any,
      { id: 'vc2', devId: 'dev-c1', label: 'V2', factory: '隐秘印染厂', fabric: '地址 绍兴市工业园88号', size: '150cm', confirmations: [] } as any,
    ];
    await mount(<DevCompareCard state={state} dev={dev} versionIds={['vc1', 'vc2']} canReadSuppliers={false} onOpen={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain('V1');
    expect(host.textContent).not.toContain('bob@yinyan.example');
    expect(host.textContent).not.toContain('绍兴市工业园88号');
    expect(host.textContent).not.toContain('隐秘印染厂');

    // Static invariant: 0 remaining calls to collectHiddenCounterpartyNames outside riskPrivacy.ts & tests
    const appDir = path.resolve(__dirname, '..');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) { walk(full); continue; }
        if (!/\.(ts|tsx)$/.test(ent.name) || /\.test\.(ts|tsx)$/.test(ent.name) || ent.name === 'riskPrivacy.ts') continue;
        const src = fs.readFileSync(full, 'utf8');
        if (src.includes('collectHiddenCounterpartyNames')) hits.push(path.relative(appDir, full));
      }
    };
    walk(appDir);
    expect(hits).toEqual([]);
  });
});
