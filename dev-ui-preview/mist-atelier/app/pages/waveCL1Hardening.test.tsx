// @vitest-environment jsdom
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { View } from '../../../../types';
import { deriveRecordStatusSummary, resolveCurrentAiSource } from '../WorkspaceApp';
import { canOpenMistView } from '../routeAccess';
import { recordIndex } from '../runtime/xiaozhuRecords';
import { mistWorkQueue } from '../runtime/workQueue';
import { FilePreview } from '../../../../components/mist/filePreview';

let seq = 0;
const makeCtx = (): MistContext => ({
  id: () => `cl1-${++seq}`,
  now: '2027-01-01T08:00:00Z',
  actorId: 'u-1',
  actorName: 'CL1Tester',
});

function makeBaseState(): MistState {
  const s = createMistState(makeCtx(), 'empty');
  s.customers = [
    { id: 'c1', code: 'CUS-01', name: 'SecretCustomerAlpha', country: 'US', city: 'NY', currency: 'USD', status: 'active' } as any,
  ];
  s.market.suppliers = [
    { id: 's1', code: 'SUP-01', name: 'SecretMillBeta', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c1', name: 'SecretCustomerAlpha', category: 'Customer', customerId: 'c1', status: 'active', aliases: [], contacts: [] } as any,
    { id: 'rel-s1', name: 'SecretMillBeta', category: 'Supplier', supplierId: 's1', status: 'active', aliases: [], contacts: [] } as any,
  ];
  return s;
}

describe('Wave CL1 — Frontend Privacy, Cache Invalidation, CRM Hold/Perm & Numeric Bounds Hardening (CL1-01..CL1-10)', () => {
  it('CL1-01: resolveCurrentAiSource hides supplier/hidden sections & redacts counterparties; deriveRecordStatusSummary gates by module read scopes', () => {
    const s = makeBaseState();
    s.platform.fabricCostStandards = [{ id: 'fcs-1', version: 2, supplierName: 'SecretMillBeta' } as any];
    s.platform.risks = [{ id: 'rk-1', title: 'SecretMillBeta 认证过期', source: { kind: 'supplier', id: 's1' } } as any];
    s.payables.bills = [{ id: 'ap-1', code: 'AP-27-001', state: 'open' } as any];
    s.orders = [{ id: 'o1', code: 'SO-27-001', customerId: 'c1', due: '2027-02-01', progress: 50, governance: { status: 'approved' } } as any];
    s.fulfillment.qcTasks = [{ id: 'qt-1', state: 'blocked', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' }, reportIds: [] } as any];
    s.invoices = [{ id: 'inv-1', orderId: 'o1', open: 100, due: '2026-12-01' } as any];

    const noSupSession = {
      canAccessView: () => true,
      hasPermission: (p: string) => ['pricing:read', 'sensitive:cost', 'risk:read', 'orders:read', 'invoices:read', 'vouchers:read', 'aftersales:read'].includes(p),
    };
    const pricingSrc = resolveCurrentAiSource({ view: 'pricing', id: 'fcs-1' }, s, noSupSession);
    expect(pricingSrc?.label).toBe('核价标准 v2');
    expect(pricingSrc?.label).not.toContain('SecretMillBeta');

    const hiddenRisk = resolveCurrentAiSource({ view: 'risks', id: 'rk-1' }, s, noSupSession);
    expect(hiddenRisk).toBeNull();

    const hiddenPayable = resolveCurrentAiSource({ view: 'payment-vouchers', id: 'ap-1' }, s, noSupSession, new Set(['payables']));
    expect(hiddenPayable).toBeNull();

    // Without qc:read and invoices:read, order status summary must not leak QC or overdue receivable state
    const orderOnlySummary = deriveRecordStatusSummary(s, { view: 'orders/detail', id: 'o1' }, '2027-01-01', p => p === 'orders:read');
    expect(orderOnlySummary).toBe('');
    const withQcSummary = deriveRecordStatusSummary(s, { view: 'orders/detail', id: 'o1' }, '2027-01-01', p => p === 'orders:read' || p === 'qc:read');
    expect(withQcSummary).toBe('QC 待整改/处置');
  });

  it('CL1-02: FilePreview invalidates Blob cache when load/cacheScope changes and clears cached entry on retry', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      const files = [{ id: 'f1', name: 'note.txt', mimeType: 'text/plain', size: 12 }];
      const loadA = vi.fn(async () => new Blob(['session-A'], { type: 'text/plain' }));
      const loadB = vi.fn(async () => Promise.reject(new Error('403 无权读取')));

      await act(async () => {
        root.render(<FilePreview files={files} index={0} onIndex={() => {}} onClose={() => {}} load={loadA} />);
      });
      expect(loadA).toHaveBeenCalledTimes(1);

      // Switching load function (session/permission change) must bust cache and invoke loadB
      await act(async () => {
        root.render(<FilePreview files={files} index={0} onIndex={() => {}} onClose={() => {}} load={loadB} />);
      });
      expect(loadB).toHaveBeenCalledTimes(1);

      // Clicking retry must clear cache and re-invoke loadB
      const retryBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('重试'));
      expect(retryBtn).toBeTruthy();
      await act(async () => {
        retryBtn!.click();
      });
      expect(loadB).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => { root.unmount(); });
      host.remove();
    }
  });

  it('CL1-03: GarmentTrimTasks guards notice generation with canEditRequest, avoids empty-string loading lock, fixes duplicate key, and blocks archived suppliers', () => {
    const src = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/GarmentTrimTasks.tsx'), 'utf8');
    expect(src).toContain('supplierRelationArchivedReason(srcState, row.id, hideSup)');
    expect(src).toContain('key={notice.fileId || `${notice.noticeNo}:${index}`}');
    expect(src).toContain('loading={Boolean(packaging) && packaging === notice.fileId}');
    expect(src).toContain('disabled={!canReadSuppliers || !notice.fileId || !!packaging || !!generating || !notice.snapshot.attachments.length}');
    expect(src).toContain("{canEditRequest && !task.confirmed && !current && <Button size=\"sm\" loading={generating === task.id}");
  });

  it('CL1-04 & CL1-05: CustomerPage/CustomerRelations/CustomerList enforce archived & hold guards (exempting lost/void), visibleEntityEvents, and crm:read tab gating', () => {
    const pageSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/CustomerPage.tsx'), 'utf8');
    expect(pageSrc).toContain("const canReadCrm = session.hasPermission('crm:read');");
    expect(pageSrc).toContain('visibleEntityEvents(');
    expect(pageSrc).toContain("const effectiveTab = !canReadCrm && (tab === 'followups' || tab === 'opportunities') ? 'overview' : tab;");
    expect(pageSrc).toContain('disabled={!!customerArchived}');

    const relSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/CustomerRelations.tsx'), 'utf8');
    expect(relSrc).toContain('const customerHold = relationHoldReason(state, { customerId: customer.id });');
    expect(relSrc).toContain("if (stage !== 'lost')");
    expect(relSrc).toContain("if (stage === 'won')");
    expect(relSrc).toContain('<Button icon={XCircle} disabled={busy} onClick={() => onStage(\'lost\')}>');

    const listSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/CustomerList.tsx'), 'utf8');
    expect(listSrc).toContain("const canReadCrm = !session || session.hasPermission('crm:read');");
    expect(listSrc).toContain("const effectiveView: 'customers' | 'opportunities' = canReadCrm ? view : 'customers';");
  });

  it('CL1-06: canOpenMistView & xiaozhuRecords.recordIndex enforce section-level permissions for payables, prepaymentMoves, exportRebate, and crm opportunities', () => {
    const s = makeBaseState();
    s.crm = { opportunities: [{ id: 'op-1', customerId: 'c1', code: 'OPP-27-001', title: '欧洲大衣商机' } as any], followUps: [] };
    s.payables.bills = [{ id: 'ap-1', code: 'AP-27-001' } as any];
    s.payables.prepaymentMoves = [{ id: 'pm-1', code: 'PM-27-001', purchaseId: 'po-1' } as any];
    s.exportRebate = { claims: [{ id: 'rb-1', code: 'RB-27-001' } as any] } as any;

    const invoicesOnlyCanOpen = (ref: { view: string; id?: string; section?: string }) =>
      canOpenMistView(
        ref,
        {
          canAccessView: () => true,
          platformOperator: false,
          hasPermission: p => ['invoices:read', 'customs:read', 'relations:read', 'procurement:read'].includes(p),
        },
        false,
      );
    const idx = recordIndex(s, invoicesOnlyCanOpen);
    const texts = idx.map(r => r.text);
    expect(texts).not.toContain('AP-27-001');
    expect(texts).not.toContain('PM-27-001');
    expect(texts).not.toContain('RB-27-001');
    expect(texts).not.toContain('OPP-27-001');
    expect(texts).toContain('CUS-01');

    // Hidden payables section also blocks AP & PM even with vouchers:read
    const hiddenPayablesCanOpen = (ref: { view: string; id?: string; section?: string }) =>
      canOpenMistView(
        ref,
        {
          canAccessView: () => true,
          platformOperator: false,
          hasPermission: () => true,
          hiddenSections: new Set(['payables']),
        },
        false,
      );
    const idxHidden = recordIndex(s, hiddenPayablesCanOpen);
    expect(idxHidden.map(r => r.text)).not.toContain('AP-27-001');
    expect(idxHidden.map(r => r.text)).not.toContain('PM-27-001');
  });

  it('CL1-07: workQueue suppresses payables items when payablesHidden=true and masks hidden counterparty names in quarantine & sample-return items', () => {
    const s = makeBaseState();
    s.payables.requests = [{
      id: 'pr-1', code: 'PR-27-001', purpose: 'bill', state: 'rejected', requesterId: 'u-1',
      supplierId: 's1', supplier: 'SecretMillBeta', currency: 'CNY', amount: 500, submittedAt: '2027-01-01T00:00:00Z',
      decision: { actor: '主管', at: '2027-01-01T01:00:00Z', note: '退回核对' }, lines: [],
    } as any];
    s.fulfillment.stock = [{ id: 'stk-1', name: 'SecretMillBeta 全毛坯布', unit: '米', available: 10, purchaseId: '' } as any];
    s.fulfillment.stockMovements = [{ id: 'mv-1', stockId: 'stk-1', quarantinedQuantity: 5, at: '2027-01-01T00:00:00Z' } as any];
    s.fulfillment.samples = [{ id: 'smp-1', name: 'SecretMillBeta 样卡', unit: '张' } as any];
    s.fulfillment.sampleMovements = [{ id: 'smv-1', kind: 'lend', sampleId: 'smp-1', quantity: 1, borrowerId: 'u-1', person: 'CL1Tester', at: '2027-01-01T00:00:00Z', expectedReturn: '2027-01-05' } as any];

    const items = mistWorkQueue(s, {
      canRead: () => true,
      can: () => true,
      canReadSuppliers: false,
      payablesHidden: true,
      me: 'u-1',
      today: '2027-01-01',
    });
    expect(items.some(i => i.id.startsWith('finance:'))).toBe(false);
    const qItem = items.find(i => i.id === 'quarantine:mv-1');
    expect(qItem).toBeTruthy();
    expect(qItem!.meta).not.toContain('SecretMillBeta');
    const smpItem = items.find(i => i.id === 'sample-return:smv-1');
    expect(smpItem).toBeTruthy();
    expect(smpItem!.title).not.toContain('SecretMillBeta');
  });

  it('CL1-08: RebatePanel, InventoryPage & OrderSplitMerge enforce positive/bounds/business pre-validation', () => {
    const rebateSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/modules/RebatePanel.tsx'), 'utf8');
    expect(rebateSrc).toContain("field('amount', '核准退税额（CNY）', 'number'), min: 0.01, step: '0.01'");
    expect(rebateSrc).toContain("field('amount', '勾稽金额（CNY）', 'number'), min: 0.01, step: '0.01'");
    expect(rebateSrc).toContain('勾稽金额不能超过待到账余额');

    const invSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/modules/InventoryPage.tsx'), 'utf8');
    expect(invSrc.match(/min: 0\.0001, step: 'any'/g)?.length ?? 0).toBeGreaterThanOrEqual(5);
    expect(invSrc).toContain("min: 0, step: 'any'");

    const splitSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/OrderSplitMerge.tsx'), 'utf8');
    expect(splitSrc).toContain("min: 0, max: l.qty, step: CONTINUOUS_UNITS.has(l.unit) ? 'any' : 1");
    expect(splitSrc).toContain('移出数量不能超过原条目数量');
    expect(splitSrc).toContain('不能将全部条目整单移出');
    expect(splitSrc).toContain('部分移出数量须为整数');
    expect(splitSrc).toContain('最多支持四位小数');
  });

  it('CL1-09: SeasonsPage passes canReadCustomers in trendCols & summary; DataCenterPage hides view action when step.hidden', () => {
    const seasonsSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/modules/SeasonsPage.tsx'), 'utf8');
    expect(seasonsSrc).not.toMatch(/trendCustomers\(state,\s*(?:t|selTrend)\)/);
    expect(seasonsSrc).toContain('trendCustomers(state, t, { canReadCustomers })');
    expect(seasonsSrc).toContain('trendCustomers(state, selTrend, { canReadCustomers })');

    const dcSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/modules/DataCenterPage.tsx'), 'utf8');
    expect(dcSrc).toContain('!step.hidden && w.session.canAccessView?.(step.view)');
  });

  it('CL1-10: LinkedEmailsBlock filters extraLinks by counterparty read scopes and redacts hidden counterparty names in subject/party', () => {
    const src = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/modules/LinkedEmailsBlock.tsx'), 'utf8');
    expect(src).toContain("(item.kind !== 'customer' || canReadCustomers) && (item.kind !== 'supplier' || canReadSuppliers)");
    expect(src).toContain('emailLinkTarget(state, item, { canReadCustomers, canReadSuppliers })');
    expect(src).toContain('replaceHiddenCounterpartyNames(value, hiddenNames)');
    expect(src).toContain("const safeSubject = defaultSubject && maskText(defaultSubject) !== defaultSubject ? '' : defaultSubject;");
  });

  it('Part A FE polish (A-FE-01..A-FE-07): AssistantPage stable cacheScope/load, CustomerPage effectiveTab, WorkspaceVoiceShell hiddenSections, routeAccess followups/risks/customs/invoices, OpportunityPanel dialogKind, RebatePanel exact cents', () => {
    const asstSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/modules/AssistantPage.tsx'), 'utf8');
    expect(asstSrc).toContain('cacheScope={`${attachmentScope}|${previewTask.id}`}');
    expect(asstSrc).toContain('load={loadPreviewAttachment}');

    const custSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/CustomerPage.tsx'), 'utf8');
    expect(custSrc).toContain("{effectiveTab === 'overview' && <Banner");
    expect(custSrc).toContain("{(effectiveTab === 'overview' || effectiveTab === 'orders') &&");
    expect(custSrc).toContain("{(effectiveTab === 'overview' || effectiveTab === 'dev') &&");

    const wsSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/WorkspaceApp.tsx'), 'utf8');
    expect(wsSrc).toContain('resolveCurrentAiSource(route, workspace.state, session, voiceHiddenSections)');
    expect(wsSrc).toContain('deriveRecordStatusSummary(state, route, platformBusinessDate(businessNow()), permission => session.hasPermission(permission), hiddenSections)');

    const relSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/CustomerRelations.tsx'), 'utf8');
    expect(relSrc).toContain("if (customerArchived && dialogKind !== 'stage-lost')");
    expect(relSrc).toContain("if (customerHold && (dialogKind === 'reopen' || dialogKind === 'stage-won'))");

    const rebSrc = readFileSync(resolve(process.cwd(), 'dev-ui-preview/mist-atelier/app/pages/modules/RebatePanel.tsx'), 'utf8');
    expect(rebSrc).toContain('const parseRebateCents');
    expect(rebSrc).toContain('核准退税额不能超过应退额');
  });
});
