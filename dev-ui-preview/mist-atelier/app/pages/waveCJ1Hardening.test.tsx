// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import type { AgentProposal } from '../../../../server/src/shared/mistAgentProposals';
import { Nav } from '../nav';
import { formatProposalDisplay } from '../runtime/agentProposalDisplay';
import {
  isBatchConfirmableDraftProposal,
  proposalAccountRows,
  proposalFieldChanges,
} from './AgentProposalDialog';
import { mistDailyDigest, visibleMistNotifications } from '../runtime/notificationPreferences';
import { visibleWorkspaceEvents } from '../runtime/eventVisibility';
import {
  historyExport,
  quotationHistoryFacts,
  quotationHistoryRows,
} from './modules/QuotationHistory';
import { collectHiddenRiskNames } from './modules/RisksPage';
import { calendarWithDerivedMeta, canOpenCalendarTarget, derivedCalendarEvents } from '../runtime/derivedCalendar';
import {
  clearComposeIntent,
  composeIntentScope,
  setComposeIntent,
  takeComposeIntent,
} from '../runtime/composeIntent';

const mockSeam = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-cj1', revision: 12, name: '模拟公司', access: { hidden: [] as Array<{ key: string }> } } as any,
  user: { id: 'u-sales', displayName: '顾言', roleIds: ['sales'], platformRole: undefined as string | undefined, platformCompany: false },
  sessionKey: 'sess-cj1-v1',
  deniedPerms: new Set<string>(),
  deniedViews: new Set<string>(),
  route: { view: 'calendar', id: undefined as string | undefined, section: undefined as string | undefined } as any,
  go: vi.fn(),
  run: vi.fn(async () => ({ revision: 13, result: {} })),
  uploadFile: vi.fn(async () => ({ id: 'file-up-1', name: 'report.xlsx' })),
}));

vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    user: mockSeam.user,
    sessionKey: mockSeam.sessionKey,
    hasPermission: (perm: string) => !mockSeam.deniedPerms.has(perm),
    canAccessView: (view: string) => !mockSeam.deniedViews.has(view),
    hasRole: (...roles: string[]) => roles.some(r => mockSeam.user.roleIds.includes(r)),
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

vi.mock('../runtime/workspace', () => {
  const useMistWorkspace = () => ({
    state: mockSeam.state,
    workspace: mockSeam.workspace,
    loading: false,
    saving: false,
    error: '',
    pending: null,
    pendingCreate: null,
    run: mockSeam.run,
    refresh: vi.fn(async () => {}),
    recover: vi.fn(async () => null),
    uploadFile: mockSeam.uploadFile,
    getLiveRevision: () => mockSeam.workspace.revision,
    dismissError: vi.fn(),
  });
  return { useMistWorkspace, useOptionalMistWorkspace: useMistWorkspace };
});

import { SamplesPage } from './modules/SamplesPage';
import { CalendarPage } from './CalendarPage';
import { ClaimCoordinationPanel } from './modules/ClaimCoordination';
import { ReportSchedules } from './modules/ReportSchedules';
import { TeamBoard } from './modules/TeamBoard';
import { DashboardPage } from './modules/DashboardPage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function baseState(): MistState {
  let seq = 0;
  const st = createMistState(
    { id: () => `cj1-${++seq}`, now: '2026-12-31T02:00:00Z', actorName: '顾言', actorId: 'u-sales' } as any,
    'empty',
  );
  st.customers.push(
    { id: 'cust-secret', code: 'C-01', name: '海蓝秘密客户', currency: 'USD', creditLimit: 50000 } as any,
    { id: 'cust-other', code: 'C-02', name: '极光贸易客户', currency: 'USD', creditLimit: 40000 } as any,
  );
  st.market.suppliers.push(
    { id: 'sup-secret', code: 'S-01', name: '隐秘印染工厂', status: 'active', bankAccounts: [{ state: 'active', currency: 'USD', accountName: '隐秘印染', bankName: '保密银行', accountNo: '6222000011112222', swift: 'SECRCNSH' }] } as any,
  );
  st.files.push({ id: 'file-1', name: 'doc.pdf', mime: 'application/pdf', size: 120, createdAt: '2026-12-30T00:00:00Z' } as any);
  return st;
}

function renderNode(node: React.ReactNode) {
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: mockSeam.route, go: mockSeam.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            {node}
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
}

beforeEach(() => {
  mockSeam.state = baseState();
  mockSeam.workspace = { id: 'ws-cj1', revision: 12, name: '模拟公司', access: { hidden: [] } };
  mockSeam.user = { id: 'u-sales', displayName: '顾言', roleIds: ['sales'], platformRole: undefined, platformCompany: false };
  mockSeam.sessionKey = 'sess-cj1-v1';
  mockSeam.deniedPerms = new Set();
  mockSeam.deniedViews = new Set();
  mockSeam.route = { view: 'calendar' };
  mockSeam.go.mockReset();
  mockSeam.run.mockReset();
  mockSeam.run.mockResolvedValue({ revision: 13, result: {} });
  mockSeam.uploadFile.mockReset();
  mockSeam.uploadFile.mockResolvedValue({ id: 'file-up-1', name: 'report.xlsx' });
  clearComposeIntent();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  clearComposeIntent();
});

describe('Wave CJ1 Frontend Hardening (CJ1-01..CJ1-10 + TeamBoard)', () => {
  it('CJ1-01: masks profit, real platform cost prefixes, and after bank account/SWIFT in proposal display/fields/accounts', () => {
    const st = baseState();
    const pricingProposal: AgentProposal = {
      id: 'p-cost',
      state: 'pending',
      owner: '顾言',
      ownerId: 'u-sales',
      createdAt: '2026-12-31T01:00:00Z',
      summary: ['保存核价参数 · 纱线成本 18.50 USD', '毛利目标 28%'],
      command: { type: 'platform.pricing.save', payload: { unitCost: 18.5, targetMargin: 28, bomCost: 12.2 } } as any,
    };
    const displayNoCost = formatProposalDisplay(pricingProposal, st, { canReadCost: false, canReadProfit: false });
    expect(displayNoCost.title).toBe('办理成本与核价业务');
    expect(displayNoCost.subtitleLines).toEqual([]);

    const marginProposal: AgentProposal = {
      id: 'p-margin',
      state: 'pending',
      owner: '顾言',
      ownerId: 'u-sales',
      createdAt: '2026-12-31T01:00:00Z',
      summary: ['调整报价底线 · 成衣最低毛利 22%'],
      command: { type: 'market.marginFloor.save', payload: { value: 22, marginFloor: 22 } } as any,
    };
    expect(formatProposalDisplay(marginProposal, st, { canReadProfit: false }).title).toBe('维护报价底线');
    const marginFields = proposalFieldChanges(marginProposal.command, true, st, { canReadProfit: false });
    expect(marginFields.rows.every(r => !r.value.includes('22'))).toBe(true);

    const internalOrderProposal: AgentProposal = {
      id: 'p-int',
      state: 'pending',
      owner: '顾言',
      ownerId: 'u-sales',
      createdAt: '2026-12-31T01:00:00Z',
      summary: ['创建订单草稿', '内部供料加价 14.5%'],
      command: {
        type: 'order.create',
        payload: {
          customerId: 'cust-secret',
          currency: 'USD',
          lines: [{ qty: 100, price: 10 }],
          governance: { kind: 'internal', internalSupply: { markupPercent: 14.5 } },
        },
      } as any,
    };
    const orderDisplay = formatProposalDisplay(internalOrderProposal, st, { canReadProfit: false });
    expect(orderDisplay.subtitleLines.join(' ')).not.toContain('14.5');
    const orderFields = proposalFieldChanges(internalOrderProposal.command, true, st, { canReadProfit: false });
    const markupRow = orderFields.rows.find(r => r.path.endsWith('markupPercent'));
    expect(markupRow?.value).toBe('已隐藏');

    const bankCmd = {
      type: 'finance.account.save',
      payload: { name: '美元主户', bankName: 'HSBC HK', accountNo: '8888-9999-0000', currency: 'USD', openingBalance: 99999 },
    } as any;
    const maskedAccRows = proposalAccountRows(bankCmd, st, { canReadCompanyBank: false });
    expect(maskedAccRows?.some(r => r.after.includes('888899990000') || r.after.includes('HSBC'))).toBe(false);

    const supBankCmd = {
      type: 'market.supplier.bank.save',
      payload: { supplierId: 'sup-secret', currency: 'USD', accountName: '隐秘印染', bankName: '保密银行', accountNo: '622299998888', swift: 'NEWCSWIFT', verification: 'ok' },
    } as any;
    const maskedSupRows = proposalAccountRows(supBankCmd, st, { canReadSuppliers: false, canReadSupplierBank: false });
    expect(maskedSupRows?.some(r => r.after.includes('622299998888') || r.after.includes('NEWCSWIFT') || r.after.includes('隐秘印染'))).toBe(false);
  });

  it('CJ1-02: scopes mistDailyDigest to current user and filters/masks payables, claims, risk sources, and legacy factory names in visibleMistNotifications', () => {
    const st = baseState();
    st.settings.notifications.digest = true;
    st.platform.risks.push({
      id: 'rk-sup',
      title: '隐秘印染工厂 证书过期',
      signalKey: 'cert-expired:sup-secret',
      source: { kind: 'supplier', id: 'sup-secret', label: '隐秘印染工厂' },
      state: 'Open',
      level: 'warning',
      owner: '顾言',
      basis: '证书已过期',
      resolution: '',
      createdAt: '2026-12-30T00:00:00Z',
    } as any);
    st.notifications = [
      { id: 'n-pay', title: '付款待审', detail: '隐秘印染工厂 付款申请', at: '2026-12-31T01:00:00Z', readAt: null, category: 'general', target: { view: 'payables', id: 'pr-1' } } as any,
      { id: 'n-risk', title: '隐秘印染工厂 风险', detail: '证书过期', at: '2026-12-31T02:00:00Z', readAt: null, category: 'general', target: { view: 'risks', id: 'rk-sup' } } as any,
      { id: 'n-claim', title: 'CLM-9 · 新客诉待关注', detail: '业务员 顾言 已通知质检、跟单与工厂（隐秘印染工厂）配合核实；通知工厂不代表认定责任或答应客户金额。', at: '2026-12-31T03:00:00Z', readAt: null, category: 'general', target: { view: 'claims', id: 'clm-9' } } as any,
      { id: 'n-order', title: '海蓝秘密客户 订单交期变更', detail: '请联系 隐秘印染工厂', at: '2026-12-31T04:00:00Z', readAt: null, category: 'general', target: { view: 'orders/detail', id: 'ord-1' } } as any,
    ];
    const vis = visibleMistNotifications(st, () => true, [], {
      canReadCustomers: false,
      canReadSuppliers: false,
      payablesHidden: true,
      claimsHidden: false,
    });
    expect(vis.map(n => n.id)).toEqual(['n-order', 'n-claim']);
    expect(vis.find(n => n.id === 'n-claim')?.detail).toBe('顾言 · 已隐藏');
    expect(vis.find(n => n.id === 'n-order')?.title).not.toContain('海蓝秘密客户');
    expect(vis.find(n => n.id === 'n-order')?.detail).not.toContain('隐秘印染工厂');

    const visNoClaims = visibleMistNotifications(st, () => true, [], { claimsHidden: true });
    expect(visNoClaims.some(n => n.id === 'n-claim')).toBe(false);

    st.tasks = [
      { id: 't-mine', title: '跟进 海蓝秘密客户 确认样', kind: 'personal', due: '2026-12-31', done: false, assigneeIds: ['u-sales'], target: { view: 'orders/detail', id: 'ord-1' } } as any,
      { id: 't-other', title: '同事私密待办', kind: 'personal', due: '2026-12-31', done: false, assigneeIds: ['u-other'], target: { view: 'orders/detail', id: 'ord-2' } } as any,
    ];
    const digest = mistDailyDigest(st, '2026-12-31', () => true, {
      me: 'u-sales',
      canReadCustomers: false,
      canReadSuppliers: false,
    });
    expect(digest.map(d => d.id)).toEqual(['task:t-mine']);
    expect(digest[0].label).not.toContain('海蓝秘密客户');
  });

  it('CJ1-03: visibleWorkspaceEvents fails closed on unknown/unauthorized events and masks counterparty names', () => {
    const st = baseState();
    st.events = [
      { id: 'e-ok', at: '2026-12-31T01:00:00Z', actor: '顾言', entityType: 'order', entityId: 'o1', text: '海蓝秘密客户 订单已更新' },
      { id: 'e-gov', at: '2026-12-31T02:00:00Z', actor: '管理员', entityType: 'workspace', entityId: 'ws', text: '修改组织角色权限' },
      { id: 'e-bank', at: '2026-12-31T03:00:00Z', actor: '财务', entityType: 'bankAccount', entityId: 'b1', text: '新增美元账户' },
      { id: 'e-unknown', at: '2026-12-31T04:00:00Z', actor: '系统', entityType: 'secretModule', entityId: 'x1', text: '内部密钥同步' },
    ];
    const rows = visibleWorkspaceEvents(st.events, {
      state: st,
      hiddenKeys: new Set(['bankAccounts']),
      hasPermission: p => p === 'orders:read',
    });
    expect(rows.map(r => r.id)).toEqual(['e-ok']);
    expect(rows[0].text).not.toContain('海蓝秘密客户');
    expect(rows[0].text).toContain('已隐藏');
  });

  it('CJ1-04: allows batch confirmation when customers/suppliers are projection-pruned, while rejecting missing refs when permitted', () => {
    const st = baseState();
    st.customers = [];
    st.market.suppliers = [];
    st.orders.push({ id: 'o-1', code: 'SO-1' } as any);
    st.orderLines.push({ id: 'ol-1', orderId: 'o-1' } as any);
    const quoteProp: AgentProposal = {
      id: 'p-q',
      state: 'pending',
      owner: '顾言',
      ownerId: 'u-sales',
      createdAt: '2026-12-31T01:00:00Z',
      summary: ['保存报价草稿'],
      command: { type: 'market.quotation.save', payload: { input: { customerId: 'cust-pruned', currency: 'USD', lines: [] } } } as any,
    };
    expect(isBatchConfirmableDraftProposal(quoteProp, 'u-sales', st)).toBe(false);
    expect(isBatchConfirmableDraftProposal(quoteProp, 'u-sales', st, { canReadCustomers: false })).toBe(true);

    const poProp: AgentProposal = {
      id: 'p-po',
      state: 'pending',
      owner: '顾言',
      ownerId: 'u-sales',
      createdAt: '2026-12-31T01:00:00Z',
      summary: ['保存采购草稿'],
      command: { type: 'fulfillment.procurement.save', payload: { orderId: 'o-1', lineId: 'ol-1', supplierId: 'sup-pruned' } } as any,
    };
    expect(isBatchConfirmableDraftProposal(poProp, 'u-sales', st)).toBe(false);
    expect(isBatchConfirmableDraftProposal(poProp, 'u-sales', st, { canReadSuppliers: false })).toBe(true);
  });

  it('CJ1-05: disables same-customer filter, hides raw customerId/verdict, and masks hidden counterparty names in QuotationHistory', () => {
    const st = baseState();
    const curQuote: any = {
      id: 'q-cur', code: 'QT-2026-01', customerId: 'cust-secret', status: 'Draft', currency: 'USD',
      deliveryTerms: 'FOB 上海', paymentTerms: 'T/T 30', season: '26FW', validUntil: '2027-01-31', createdAt: '2026-12-30T00:00:00Z',
      lines: [{ id: 'l-cur', productId: 'prod-1', name: '全棉府绸', style: 'ST-1', specification: '规格', unit: 'm', qty: '1000', price: '4.50' }],
      costSnapshots: [{
        id: 'cs-1', lineId: 'l-cur', modelVersion: 'v1', active: true,
        input: { basis: '隐秘印染工厂 含税报价参考', sourceDate: '2026-12-20', sourceTerms: '隐秘印染工厂 交期 15 天', currency: 'USD', unit: 'm', strategyBasis: '核心策略' },
        result: { cost: '3.20' },
      }],
      feedback: [{
        id: 'fb-1',
        input: { kind: 'counter', reasonOrigin: 'customer', reasons: ['price'], evidence: '海蓝秘密客户 邮件还价', receivedOn: '2026-12-29', requestedTerms: '海蓝秘密客户 要求 60 天账期', lines: [{ lineId: 'l-cur', price: '4.2', quantity: '1000', conditions: '海蓝秘密客户 指定包材' }] },
      }],
    };
    const otherQuote: any = {
      id: 'q-other', code: 'QT-2026-02', customerId: 'cust-other', status: 'Sent', currency: 'USD',
      deliveryTerms: 'FOB 上海', paymentTerms: 'T/T 30', season: '26FW', validUntil: '2027-01-31', createdAt: '2026-12-28T00:00:00Z',
      lines: [{ id: 'l-other', productId: 'prod-1', name: '全棉府绸', style: 'ST-1', specification: '规格', unit: 'm', qty: '1000', price: '4.40' }],
    };
    st.market.quotations.push(curQuote, otherQuote);

    const rowsWhenHidden = quotationHistoryRows(st, curQuote, curQuote.lines[0], { source: 'same', customer: 'same', base: 'same', query: '' }, false);
    expect(rowsWhenHidden).toHaveLength(1);
    expect(rowsWhenHidden[0].quote.id).toBe('q-other');

    const facts = quotationHistoryFacts(st, curQuote, curQuote.lines[0], rowsWhenHidden[0], { canReadCustomers: false });
    const custFact = facts.find(f => f.label === '客户身份')!;
    expect(custFact.current).toBe('已隐藏');
    expect(custFact.historical).toBe('已隐藏');
    expect(custFact.result).toBe('待核对');

    const exported = JSON.stringify(historyExport(st, curQuote, curQuote.lines[0], rowsWhenHidden[0], { includeCost: true, canReadCustomers: false, canReadSuppliers: false }));
    expect(exported).not.toContain('cust-secret');
    expect(exported).not.toContain('cust-other');
    expect(exported).not.toContain('隐秘印染工厂');
    expect(exported).not.toContain('海蓝秘密客户');
  });

  it('CJ1-06: masks returnFactory/send person/destination and overdue/movement notes in SamplesPage', () => {
    const st = baseState();
    st.fulfillment.samples.push({
      id: 'smp-1', code: 'SMP-01', name: '全棉样品', category: '面料', form: '挂卡', unit: '块',
      quantity: 10, available: 5, location: 'A-1', color: '白', size: '', note: '', fileIds: [],
      createdAt: '2026-12-01T00:00:00Z',
      source: { kind: 'manual', description: '手工登记' },
    } as any);
    st.fulfillment.sampleMovements.push(
      { id: 'mv-loan', sampleId: 'smp-1', kind: 'lend', quantity: 2, at: '2026-12-05T00:00:00Z', actor: '顾言', person: '海蓝秘密客户 买手', expectedReturn: '2026-12-10', note: '给 隐秘印染工厂 对色' } as any,
      { id: 'mv-ret', sampleId: 'smp-1', kind: 'returnFactory', quantity: 1, at: '2026-12-12T00:00:00Z', actor: '顾言', person: '隐秘印染工厂', destination: '绍兴车间', note: '退给 隐秘印染工厂' } as any,
      { id: 'mv-send', sampleId: 'smp-1', kind: 'send', quantity: 2, at: '2026-12-15T00:00:00Z', actor: '顾言', person: '海蓝秘密客户', destination: '纽约总部', note: '寄给 海蓝秘密客户' } as any,
    );
    mockSeam.state = st;
    mockSeam.route = { view: 'samples', id: 'smp-1' };
    mockSeam.deniedPerms = new Set(['relations:read', 'suppliers:read']);

    renderNode(<SamplesPage />);
    const text = host.textContent || '';
    expect(text).not.toContain('海蓝秘密客户');
    expect(text).not.toContain('隐秘印染工厂');
    expect(text).not.toContain('绍兴车间');
    expect(text).not.toContain('纽约总部');
    expect(text).toContain('已隐藏');
  });

  it('CJ1-07: filters hidden-source risks in DashboardPage and collects extended hidden names in RisksPage', () => {
    const st = baseState();
    st.productions.push({ id: 'pr-1', orderId: 'o-1', factory: '生产隐蔽厂', closed: false } as any);
    expect(collectHiddenRiskNames(st, { canReadCustomers: true, canReadSuppliers: false })).toContain('生产隐蔽厂');

    st.platform.risks.push(
      { id: 'rk-s', title: '证书过期', signalKey: 'cert-expired:sup-secret', source: { kind: 'supplier', id: 'sup-secret', label: '隐秘印染工厂' }, state: 'Open', level: 'warning', owner: '顾言', basis: '', resolution: '', createdAt: '2026-12-30T00:00:00Z' } as any,
      { id: 'rk-o', title: '订单交期', source: { kind: 'order', id: 'o-1', label: 'SO-1' }, state: 'Open', level: 'warning', owner: '顾言', basis: '', resolution: '', createdAt: '2026-12-30T00:00:00Z' } as any,
    );
    mockSeam.state = st;
    mockSeam.route = { view: 'dashboard' };
    mockSeam.deniedPerms = new Set(['suppliers:read']);
    renderNode(<DashboardPage />);
    const riskCard = host.querySelector('[data-ai-guide="dashboard.risks"]');
    expect(riskCard?.textContent).toContain('1');
    expect(riskCard?.textContent).not.toContain('2');
  });

  it('CJ1-08: gates derived season/show events on seasons:read, filters inaccessible calendar targets, masks counterparty names, and omits raw originalTarget.id', () => {
    const st = baseState();
    st.market.seasons.push({ id: 'sea-1', name: '2027 春夏机密季', milestones: [{ label: '打样截止', date: '2026-12-31' }] } as any);
    st.calendar.push(
      { id: 'cal-sup', title: '拜访 隐秘印染工厂', date: '2026-12-31', time: '10:00', note: '看样', target: { view: 'suppliers', id: 'sup-secret' } } as any,
      { id: 'cal-ok', title: '复盘 海蓝秘密客户 需求', date: '2026-12-31', time: '11:00', note: '涉及 隐秘印染工厂', target: { view: 'orders/detail', id: 'o-1' } } as any,
    );
    expect(derivedCalendarEvents(st, { canReadSeasons: false })).toEqual([]);
    expect(calendarWithDerivedMeta(st, { rangeEnd: '2026-12-31', canReadSeasons: false }).events.some(e => e.id.startsWith('derived:'))).toBe(false);

    mockSeam.state = st;
    mockSeam.route = { view: 'calendar', section: '2026-12-31' };
    mockSeam.deniedPerms = new Set(['seasons:read', 'suppliers:read', 'relations:read']);
    renderNode(<CalendarPage />);
    const text = host.textContent || '';
    expect(text).not.toContain('2027 春夏机密季');
    expect(text).not.toContain('拜访');
    expect(text).not.toContain('海蓝秘密客户');
    expect(text).not.toContain('隐秘印染工厂');
    expect(text).toContain('复盘 已隐藏 需求');
  });

  it('CJ1-09: tracks write_suppliers permission for notify/openRecovery and live-masks settle receipt options via optionsOf', () => {
    const st = baseState();
    (st.bankAccounts ??= []).push({ id: 'ba-1', name: 'USD', currency: 'USD', closed: false } as any);
    st.receipts.push({ id: 'rc-1', code: 'REC-01', currency: 'USD', date: '2026-12-20', accountId: 'ba-1', payer: '海蓝秘密客户', amount: 500, remaining: 500 } as any);
    const claim: any = {
      id: 'clm-1', code: 'CLM-01', orderId: 'o-1', state: 'Processing', dispositions: [],
      coordination: {
        notices: [],
        recoveries: [{ id: 'rec-1', claimId: 'clm-1', supplierId: 'sup-secret', supplierName: '隐秘印染工厂', currency: 'USD', requested: 100, agreed: 100, method: 'payment', state: 'Agreed', settled: 0, settlements: [] }],
      },
    };
    const opened: Array<{ spec: any; perm: any }> = [];
    mockSeam.state = st;

    const renderPanel = () => renderNode(
      <ClaimCoordinationPanel
        claim={claim}
        state={st}
        actorId="u-sales"
        busy={false}
        can={{ write: true, qc: true, finance: true, approve: true }}
        command={vi.fn(async () => ({}))}
        openEditor={(spec, perm) => opened.push({ spec, perm })}
      />,
    );
    renderPanel();
    const notifyBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('记录通知'));
    expect(notifyBtn).toBeTruthy();
    act(() => { notifyBtn!.click(); });
    expect(opened[0].perm).toBe('write');
    expect(opened[0].spec.requiresSuppliersRead).toBe(true);

    const settleBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('对应到账'));
    expect(settleBtn).toBeTruthy();
    act(() => { settleBtn!.click(); });
    const receiptField = opened[1].spec.fields.find((f: any) => f.key === 'receiptId');
    expect(typeof receiptField.optionsOf).toBe('function');
    expect(receiptField.optionsOf().some((o: any) => o.label.includes('海蓝秘密客户'))).toBe(true);

    // Revoke relations:read -> dynamic optionsOf immediately masks payer without reopening dialog
    mockSeam.deniedPerms = new Set(['relations:read']);
    renderPanel();
    expect(receiptField.optionsOf().some((o: any) => o.label.includes('海蓝秘密客户'))).toBe(false);
    expect(receiptField.optionsOf().some((o: any) => o.label.includes('已隐藏'))).toBe(true);
  });

  it('CJ1-10: binds composeIntent to sessionKey and aborts ReportSchedules.send() when permissions are revoked mid-upload', async () => {
    const scopeV1 = composeIntentScope({ user: { id: 'u-sales' }, sessionKey: 'sess-v1' }, 'ws-cj1');
    const scopeV2 = composeIntentScope({ user: { id: 'u-sales' }, sessionKey: 'sess-v2' }, 'ws-cj1');
    setComposeIntent({ to: 'a@test.com', subject: 'V1 Draft' }, scopeV1);
    expect(takeComposeIntent(scopeV2)).toBeNull();
    expect(takeComposeIntent(scopeV1)).toBeNull();

    const st = baseState();
    (st as any).reportSchedules = [
      { id: 'rs-1', ownerId: 'u-sales', kind: 'sales', every: 'week', day: 1, to: 'boss@test.com', note: '', active: true, createdAt: '2026-12-01T00:00:00Z' },
    ];
    mockSeam.state = st;
    let resolveUpload!: (file: { id: string; name: string }) => void;
    mockSeam.uploadFile.mockImplementationOnce(() => new Promise(resolve => { resolveUpload = resolve; }));

    const renderSched = () => renderNode(<ReportSchedules state={st} asOf="2026-12-31" />);
    renderSched();
    const sendBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('生成并发送'));
    expect(sendBtn).toBeTruthy();
    await act(async () => { sendBtn!.click(); });
    await vi.waitFor(() => {
      expect(mockSeam.uploadFile).toHaveBeenCalledOnce();
    }, { timeout: 5000 });

    // Revoke relations:read while async upload is in-flight
    mockSeam.deniedPerms = new Set(['relations:read']);
    renderSched();
    await act(async () => { resolveUpload({ id: 'file-up-1', name: 'sales.xlsx' }); });
    expect(mockSeam.go).not.toHaveBeenCalledWith('emails');
    expect(takeComposeIntent(composeIntentScope(mockSeam, 'ws-cj1'))).toBeNull();
  });

  it('Bonus TeamBoard: gates opportunities on relations:read & crm:read and masks hidden counterparty names in tasks', () => {
    const st = baseState();
    st.tasks.push({
      id: 't-team-1', title: '跟进 海蓝秘密客户 样品反馈', kind: 'business', due: '2026-12-31', done: false,
      assigneeIds: ['u-rep'], target: { view: 'orders/detail', id: 'o-1' },
    } as any);
    st.crm.opportunities.push({
      id: 'opp-1', name: '海蓝秘密客户 2027 秋装大单', ownerId: 'u-rep', stage: 'Proposal', expectedClose: '2027-01-15',
    } as any);
    mockSeam.state = st;
    mockSeam.deniedPerms = new Set(['relations:read', 'crm:read']);

    renderNode(
      <TeamBoard
        state={st}
        members={[{ id: 'u-rep', name: '林晨', groups: ['garment'], owner: false } as any]}
        viewer={{ id: 'u-mgr', owner: true }}
        can={true}
        busy={false}
        run={mockSeam.run}
        go={mockSeam.go}
      />,
    );
    const rowBtn = [...host.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('林晨'));
    expect(rowBtn).toBeTruthy();
    act(() => { (rowBtn as HTMLElement).click(); });
    const drawerText = document.body.textContent || '';
    expect(drawerText).not.toContain('海蓝秘密客户');
    expect(drawerText).not.toContain('进行中商机');
    expect(drawerText).toContain('跟进 已隐藏 样品反馈');
    // A-9: TeamBoard hides 商机 column header when !canReadCustomers || !canReadCrm
    expect(host.textContent).not.toContain('商机');
  });

  it('CJ1-RedTeam A-1..A-10: covers calendar target/text-mask lock, split fabric/bom cost, supplier bank accountName/verification, pruned risk event fail-closed, search/oracle fix, and mid-upload orders:read revocation', async () => {
    const st = baseState();

    // A-2 & A-3: shared canOpenCalendarTarget enforces crm:read + relations:read for followups/opportunities, payables/receipts dual perms, and pruned risk fail-closed
    expect(canOpenCalendarTarget({ view: 'crm', id: 'c-1', section: 'followups' }, { state: st, hasPermission: p => p === 'relations:read' })).toBe(false);
    expect(canOpenCalendarTarget({ view: 'crm', id: 'c-1', section: 'followups' }, { state: st, hasPermission: p => p === 'relations:read' || p === 'crm:read' })).toBe(true);
    expect(canOpenCalendarTarget({ view: 'crm', id: 'c-1' }, { state: st, hasPermission: p => p === 'relations:read' })).toBe(true);
    expect(canOpenCalendarTarget({ view: 'payment-vouchers', section: 'payables', id: 'p-1' }, { state: st, hasPermission: p => p === 'vouchers:read' })).toBe(false);
    expect(canOpenCalendarTarget({ view: 'payment-vouchers', id: 'r-1' }, { state: st, hiddenSections: new Set(['receipts']), hasPermission: () => true })).toBe(false);
    expect(canOpenCalendarTarget({ view: 'risks', id: 'r-pruned-uuid' }, { state: st, canReadCustomers: true, canReadSuppliers: false, hasPermission: () => true })).toBe(false);

    // A-3: CalendarPage refuses to open masked calendar event into raw text inputs
    st.calendar.push({
      id: 'ev-masked-raw',
      title: '与 海蓝秘密客户 复核样衣',
      date: '2026-12-31',
      time: '15:00',
      note: '密级工厂 隐秘印染工厂 报价单',
    } as any);
    mockSeam.state = st;
    mockSeam.route = { view: 'calendar', section: '2026-12-31' };
    mockSeam.deniedPerms = new Set(['relations:read', 'suppliers:read']);
    renderNode(<CalendarPage />);
    expect(host.textContent).toContain('与 已隐藏 复核样衣');
    expect(host.textContent).not.toContain('海蓝秘密客户');
    expect(host.textContent).not.toContain('隐秘印染工厂');
    // Masked event title is rendered as non-editable span (no button to open editor)
    const maskedEditBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('与 已隐藏 复核样衣'));
    expect(maskedEditBtn).toBeUndefined();

    // A-4 & A-6: supplier bank accountName + verification masked when !canReadSuppliers; payable.* respects canReadSupplierBank; fabricCost/bom split from general canReadCost
    const supBankCmd: AgentProposal['command'] = {
      type: 'market.supplier.bank.save',
      payload: { supplierId: 's-secret', currency: 'CNY', accountName: '东阳保密工厂有限公司', bankName: '建行', accountNo: '62270011223344', verification: '东阳保密工厂财务张经理电话核实' },
    } as any;
    const rowsNoSup = proposalAccountRows(supBankCmd, st, { canReadSuppliers: false, canReadSupplierBank: true });
    expect(rowsNoSup?.find(r => r.label === '账户名称')?.after).toBe('已隐藏');
    expect(rowsNoSup?.find(r => r.label === '核实记录')?.after).toBe('已隐藏');

    const makeProposal = (overrides: { command: any; summary?: string[] }): AgentProposal => ({
      id: `prop-${Math.random().toString(36).slice(2)}`,
      ownerId: 'u-sales',
      owner: '顾言',
      state: 'pending',
      createdAt: '2026-12-31T01:00:00Z',
      summary: overrides.summary ?? ['测试提议'],
      command: overrides.command,
    } as any);

    const payableProp = makeProposal({
      command: { type: 'payable.request.create', payload: { supplierId: 'sup-secret', bankName: '招行', accountNo: '622588001122' } },
      summary: ['付款给 隐秘印染工厂 招行 622588001122'],
    });
    const payableDisp = formatProposalDisplay(payableProp, st, { canReadSuppliers: true, canReadProcurementPrice: true, canReadSupplierBank: false });
    expect(payableDisp.title).toBe('办理供应商应付');
    expect(payableDisp.subtitleLines).toEqual([]);

    const fabricCostProp = makeProposal({
      command: { type: 'platform.fabricCost.save', payload: { rate: 48.5, lossRate: 5 } },
      summary: ['面料核价 48.5 元/米'],
    });
    // General pricing:read (canReadCost=true) WITHOUT canReadFabricCost must still redact fabric cost
    const fcDisp = formatProposalDisplay(fabricCostProp, st, { canReadCost: true, canReadFabricCost: false, canReadProfit: true });
    expect(fcDisp.title).toBe('办理成本与核价业务');
    const fcChanges = proposalFieldChanges(fabricCostProp.command, true, st, { canReadCost: true, canReadFabricCost: false });
    expect(fcChanges.rows.every(r => r.value === '已隐藏')).toBe(true);

    const bomCostProp = makeProposal({
      command: { type: 'platform.bom.save', payload: { materialCost: 22.8 } },
      summary: ['BOM 材料成本 22.8'],
    });
    const bomChanges = proposalFieldChanges(bomCostProp.command, true, st, { canReadCost: true, canReadBomCost: false });
    expect(bomChanges.rows.every(r => r.value === '已隐藏')).toBe(true);

    // A-7: draftSaveSourceMissing & shippingPlanSourceMissing & procurementSourceMissing exempt hidden source sections
    const shipPlanProp = makeProposal({
      command: { type: 'fulfillment.shippingPlans.save', payload: { id: 'sp-pruned', lines: [{ orderId: 'o-pruned', lineId: 'l-pruned', productionId: 'pr-pruned' }] } },
    });
    expect(isBatchConfirmableDraftProposal(shipPlanProp, 'u-sales', st, { hiddenKeys: new Set(['shipments', 'orders', 'production']) })).toBe(true);
    const devDraftProp = makeProposal({
      command: { type: 'development.saveDraft', payload: { draftId: 'dr-pruned', values: { name: '测试开发' } } },
    });
    expect(isBatchConfirmableDraftProposal(devDraftProp, 'u-sales', st, { hiddenKeys: new Set(['products']) })).toBe(true);

    // A-5: eventVisibility fails closed on pruned risk event & unknown approval when sections hidden, and enforces invoices:read on payable
    const evList = [
      { id: 'ev-risk-pruned', entityType: 'risk', entityId: 'r-pruned-id', text: '敏感风险记录', at: '2026-12-31T01:00:00Z', actor: '系统' },
      { id: 'ev-pay', entityType: 'payable', entityId: 'p-1', text: '应付付款 500 USD', at: '2026-12-31T01:01:00Z', actor: '财务' },
      { id: 'ev-ap-pay', entityType: 'approval', entityId: 'paymentRequest:pr-1', text: '付款申请审批', at: '2026-12-31T01:02:00Z', actor: '财务' },
    ] as any;
    const visEv = visibleWorkspaceEvents(evList, {
      state: st,
      hiddenKeys: new Set(['payables']),
      hasPermission: p => p !== 'suppliers:read' && p !== 'invoices:read',
    });
    expect(visEv).toEqual([]);

    // A-5: notificationPreferences requires both invoices:read and vouchers:read for payables
    st.notifications.push({ id: 'n-pay-dual', title: '应付审批', detail: '付款', at: '2026-12-31T01:00:00Z', readAt: null, category: 'general', target: { view: 'payment-vouchers', section: 'payables', id: 'pr-1' } } as any);
    const visNoti = visibleMistNotifications(st, () => true, [], { can: p => p !== 'invoices:read' });
    expect(visNoti.some(n => n.id === 'n-pay-dual')).toBe(false);

    // A-8: quotationHistoryRows blocks hidden counterparty query oracle & maskedTextFact returns 待核对 when masked
    const qCur = { id: 'q-cur', code: 'Q-CUR', customerId: 'cust-secret', currency: 'USD', status: 'Draft', createdAt: '2026-12-31T00:00:00Z', deliveryTerms: 'FOB 隐秘印染工厂', paymentTerms: 'T/T', season: 'AW26', validUntil: '2027-01-31', lines: [{ id: 'ql-cur', name: '样衣', style: 'ST-1', productId: 'p-1', unit: 'pcs', qty: 100, price: 20, specification: '隐秘印染工厂专供面料' }] } as any;
    const qOld = { id: 'q-old', code: 'Q-OLD', customerId: 'cust-secret', currency: 'USD', status: 'Sent', createdAt: '2026-12-01T00:00:00Z', deliveryTerms: 'FOB 隐秘印染工厂', paymentTerms: 'T/T', season: 'AW26', validUntil: '2026-12-31', lines: [{ id: 'ql-old', name: '样衣', style: 'ST-1', productId: 'p-1', unit: 'pcs', qty: 100, price: 19, specification: '隐秘印染工厂专供面料' }] } as any;
    st.market.quotations.push(qCur, qOld);
    const searchOracle = quotationHistoryRows(st, qCur, qCur.lines[0], { source: 'all', customer: 'all', base: 'all', query: '隐秘印染工厂' }, true, false);
    expect(searchOracle).toHaveLength(0);
    const facts = quotationHistoryFacts(st, qCur, qCur.lines[0], { key: 'k', quote: qOld, line: qOld.lines[0] }, { canReadCustomers: true, hiddenNames: ['隐秘印染工厂'] });
    expect(facts.find(f => f.label === '规格原文')?.result).toBe('待核对');
    expect(facts.find(f => f.label === '贸易条件原文')?.result).toBe('待核对');

    // A-10: ReportSchedules.send aborts if orders:read is revoked mid-upload even before access.hidden refreshes
    mockSeam.deniedPerms = new Set();
    (st as any).reportSchedules = [
      { id: 'rs-ord', ownerId: 'u-sales', kind: 'orders', every: 'week', day: 1, to: 'boss@test.com', note: '', active: true, createdAt: '2026-12-01T00:00:00Z' },
    ];
    mockSeam.state = st;
    mockSeam.go.mockClear();
    mockSeam.uploadFile.mockClear();
    let resolveOrdUpload!: (file: { id: string; name: string }) => void;
    mockSeam.uploadFile.mockImplementationOnce(() => new Promise(resolve => { resolveOrdUpload = resolve; }));
    const renderOrdSched = () => renderNode(<ReportSchedules state={st} canAdmin asOf="2026-12-31" />);
    renderOrdSched();
    const ordSendBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('生成并发送'));
    expect(ordSendBtn).toBeTruthy();
    await act(async () => { ordSendBtn!.click(); });
    await vi.waitFor(() => {
      expect(mockSeam.uploadFile).toHaveBeenCalledOnce();
    }, { timeout: 5000 });
    mockSeam.deniedPerms = new Set(['orders:read']);
    renderOrdSched();
    await act(async () => { resolveOrdUpload({ id: 'file-ord-1', name: 'orders.xlsx' }); });
    expect(mockSeam.go).not.toHaveBeenCalledWith('emails');
  });
});
