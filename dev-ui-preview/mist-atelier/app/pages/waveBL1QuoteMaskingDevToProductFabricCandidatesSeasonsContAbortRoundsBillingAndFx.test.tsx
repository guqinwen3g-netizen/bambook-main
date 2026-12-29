// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByLabelText, getByRole, getByText, queryByText } from '@testing-library/dom';
import fs from 'node:fs';
import path from 'node:path';
import { View } from '../../../../types';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  perms: new Set<string>(['*']),
  views: new Set<string>(),
  user: { id: 'u-1', displayName: '测试员', email: 'u1@demo.local', companyId: 'co-1' } as any,
  state: null as MistState | null,
  workspace: {
    id: 'ws-bl1',
    name: '演示公司',
    revision: 8,
    ownerId: 'owner-1',
    access: { role: 'member', canManageCompany: true, canManageMembers: false, companyLibrary: true, hidden: [] as any[], manageableCustomerIds: undefined as string[] | undefined },
  } as any,
  route: { view: 'quotations', section: undefined as string | undefined, id: undefined as string | undefined, customerId: undefined as string | undefined } as any,
  go: vi.fn(),
  run: vi.fn(async () => ({ revision: 9, result: { id: 'new-1' } })),
}));

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  const session = () => ({
    status: 'authenticated' as const,
    sessionKey: 'bl1-session',
    localMode: false,
    user: mocks.user,
    hasPermission: (...scopes: string[]) => mocks.perms.has('*') || scopes.some(s => mocks.perms.has(s)),
    hasRole: () => false,
    canAccessView: (v: View) => mocks.views.size === 0 || mocks.views.has(String(v)),
    refresh: vi.fn(async () => undefined),
  });
  return {
    ...actual,
    useMistSession: session,
    useOptionalMistSession: session,
  };
});

vi.mock('../runtime/workspace', () => {
  const ws = () => ({
    state: mocks.state,
    workspace: mocks.workspace,
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    error: '',
    refresh: vi.fn(async () => undefined),
    recover: vi.fn(async () => undefined),
    dismissError: vi.fn(),
    run: mocks.run,
    readFile: vi.fn(),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
  });
  return {
    useMistWorkspace: ws,
    useOptionalMistWorkspace: ws,
  };
});

vi.mock('../nav', async () => {
  const actual = await vi.importActual<typeof import('../nav')>('../nav');
  return {
    ...actual,
    useNav: () => ({
      route: mocks.route,
      go: mocks.go,
      theme: 'light' as const,
      setTheme: vi.fn(),
      search: '',
      setSearch: vi.fn(),
      openDetail: vi.fn(),
      closeDetail: vi.fn(),
    }),
  };
});

vi.mock('../runtime/businessClock', async () => {
  const actual = await vi.importActual<typeof import('../runtime/businessClock')>('../runtime/businessClock');
  return {
    ...actual,
    businessNow: () => new Date('2026-12-30T10:00:00+08:00'),
  };
});

import { QuotationPage } from './modules/QuotationModulePage';
import { DevDetailPage } from './DevDetailPage';
import { ToProductDialog, productConversionBlocker } from './DevVersionLinks';
import { FabricCandidates } from './FabricCandidates';
import { SeasonWorkbench } from './modules/SeasonsPage';
import { NewRoundDialog } from './DevRounds';
import { OrderLineFulfillment } from './OrderLineFulfillment';
import { DevBillingCard } from './DevBilling';
import { FxDialog } from './FinanceBankAccounts';

const NOW = '2026-12-30T10:00:00.000Z';

function makeDemoState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bl1-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };
  return createMistState(ctx, 'demo');
}

function mount(node: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<MistRoot><ToastProvider>{node}</ToastProvider></MistRoot>);
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('Wave BL1: quote masking/holds, dev-to-product, fabric candidates, seasons convert, abort leak, rounds, line closure, dev billing & FX', () => {
  beforeEach(() => {
    mocks.perms = new Set(['*']);
    mocks.views = new Set();
    mocks.route = { view: 'quotations', section: undefined, id: undefined, customerId: undefined };
    mocks.go.mockReset();
    mocks.run.mockReset();
    mocks.run.mockResolvedValue({ revision: 9, result: { id: 'new-1' } });
    mocks.state = makeDemoState();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('BL1-01: QuotationsPage gates fabric cost basis card and margin-floor breach pill on sensitive:profit and cost/admin scopes', () => {
    const s = mocks.state!;
    const q = s.market.quotations[0];
    const l = q.lines[0];
    l.price = '10';
    l.cost = '9.5';
    l.marginFloor = { minMarginPercent: '20', version: 1, domain: 'fabric', setAt: NOW } as any;
    l.pricingTrialId = 'pt-bl1';
    s.platform = s.platform || ({} as any);
    s.platform!.pricing = [{
      id: 'pt-bl1',
      quotationId: q.id,
      lineId: l.id,
      fabricCostSnapshotId: 'fcs-bl1',
      domain: 'fabric',
    } as any];
    s.platform!.fabricCostSnapshots = [{
      id: 'fcs-bl1',
      code: 'FCS-001',
      standardId: 'std-1',
      standardName: '内部精纺核价标准',
      standardVersion: 1,
      createdAt: NOW,
      createdBy: '管理员',
      input: { fabricName: '精纺羊毛', orderQtyMeters: 1000, weightGsm: 240, yarnCount: 60, compositions: [{ fiber: '羊毛', ratioPercent: 100 }] },
      result: {
        standardId: 'std-1', standardName: '内部精纺核价标准', standardVersion: 1,
        rawMaterialLines: [], rawMaterialCostCny: 28, baseProcessingFee: 10, totalProcessingFeeCny: 12,
        baseExFactoryPriceCny: 40, finalExFactoryPriceCny: 42, finalExFactoryPriceCnyExact: 42,
        fixedFinishFees: [], fixedFinishTotal: 0, percentFinishFees: [], percentFinishTotal: 0,
        customSpecialFees: [], customSpecialTotal: 0, specialBlendDetails: [], specialBlendFee: 0,
        orderTierAdjustment: 0, weightAdjustment: 0, selvedgeFee: 0, seriesFee: 0,
        primaryFiberRatioPercent: 100, baseFeeTierKind: 'high',
        matchedOrderTier: { id: 't1', label: '1000m', processingAdjustment: 0, normalYieldFactor: 1 },
        matchedYarnTier: { inputYarnCount: 60, matchedYarnCount: 60, exactMatch: true, cappedAtMax: false, tierKind: 'high', fee: 10 },
        notices: [], needsManualReview: false, reviewReasons: [],
      },
    } as any];
    mocks.route = { view: 'quotations', id: q.id, detail: 'full' };

    // Missing sensitive:profit -> both margin floor breach pill and fabric cost basis card hidden
    mocks.perms = new Set(['quotations:read', 'pricing:read', 'sensitive:cost']);
    const r1 = mount(<QuotationPage />);
    expect(r1.container.querySelector('[data-margin-floor-breach]')).toBeNull();
    expect(r1.container.querySelector('[data-quotation-fabric-cost-basis]')).toBeNull();
    r1.unmount();

    // Has sensitive:profit + pricing:read, but missing sensitive:cost & pricing:admin -> breach pill ok, fabric cost basis hidden
    mocks.perms = new Set(['quotations:read', 'pricing:read', 'sensitive:profit']);
    const r2 = mount(<QuotationPage />);
    expect(r2.container.querySelector('[data-margin-floor-breach]')).not.toBeNull();
    expect(r2.container.querySelector('[data-quotation-fabric-cost-basis]')).toBeNull();
    r2.unmount();

    // Has all permissions -> both render, unless trial.costMasked is true
    mocks.perms = new Set(['quotations:read', 'pricing:read', 'sensitive:profit', 'sensitive:cost']);
    const r3 = mount(<QuotationPage />);
    expect(r3.container.querySelector('[data-quotation-fabric-cost-basis]')).not.toBeNull();
    r3.unmount();

    (s.platform!.pricing[0] as any).costMasked = true;
    const r4 = mount(<QuotationPage />);
    expect(r4.container.querySelector('[data-quotation-fabric-cost-basis]')).toBeNull();
    r4.unmount();
  });

  it('BL1-02: QuotationsPage blocks revise on held customer while QuotationModulePage allows editing existing draft on held customer and blocks new quote on archived customer', () => {
    const s = mocks.state!;
    const cust = s.customers[0];
    s.market.relations = s.market.relations || [];
    let rel = s.market.relations.find(r => r.customerId === cust.id);
    if (!rel) {
      rel = { id: 'rel-bl1', kind: 'customer', customerId: cust.id, name: cust.name, status: 'active' } as any;
      s.market.relations.push(rel!);
    }
    (rel as any).hold = { reason: '超期冻结', at: NOW, by: '管理员' };

    const q = s.market.quotations[0];
    q.customerId = cust.id;
    q.status = 'Sent';
    mocks.route = { view: 'quotations', id: q.id, detail: 'full' };
    const r1 = mount(<QuotationPage />);
    const reviseBtn = getByRole(r1.container, 'button', { name: '新建版本' }) as HTMLButtonElement;
    expect(reviseBtn.disabled).toBe(true);
    expect(reviseBtn.title).toContain('冻结');
    r1.unmount();

    // Editing an existing Draft quote for the SAME held customer must remain allowed (matches mistMarket.ts:769)
    q.status = 'Draft';
    q.approval = null;
    const r2 = mount(<QuotationPage />);
    const editBtn = getByRole(r2.container, 'button', { name: '编辑草稿' });
    act(() => { fireEvent.click(editBtn); });
    const nextBtnEdit = getByRole(r2.container, 'button', { name: '下一步' }) as HTMLButtonElement;
    expect(nextBtnEdit.disabled).toBe(false);
    r2.unmount();

    // Creating a new quote for an archived customer must be blocked
    delete (rel as any).hold;
    rel!.status = 'archived';
    mocks.route = { view: 'quotations', section: 'new-for-customer', customerId: cust.id };
    const r3 = mount(<QuotationPage />);
    expect(queryByText(r3.container, '客户已停用，请先恢复客户档案')).not.toBeNull();
    const nextBtnNew = getByRole(r3.container, 'button', { name: '下一步' }) as HTMLButtonElement;
    expect(nextBtnNew.disabled).toBe(true);
    r3.unmount();
  });

  it('BL1-03: productConversionBlocker blocks cancelled dev and DevDetailPage/ToProductDialog omit supplierId/supplierCode when supplier is unavailable or unreadable', async () => {
    const s = mocks.state!;
    const dev = s.devs[0];
    const ver = s.versions.find(v => v.devId === dev.id)!;
    ver.qc = { result: 'pass', reviewer: 'QC员', reviewedAt: NOW, report: 'QC-1', opinion: '通过', measurements: [] };
    delete ver.qcDecision;

    expect(productConversionBlocker(ver, dev)).toBeNull();
    expect(productConversionBlocker(ver, { ...dev, closure: { id: 'c1', kind: 'cancelled', at: NOW, by: '管理员', reason: '取消' } })).toContain('已取消');

    // ToProductDialog disables supplierCode and emits empty supplierCode when canSupplierCode=false
    const onSubmit = vi.fn();
    const d1 = mount(
      <ToProductDialog open version={ver} busy={false} canSupplierCode={false} supplierNotice="原工厂暂停" failure="" onClose={() => {}} onSubmit={onSubmit} />,
    );
    expect(queryByText(document.body, '原工厂暂停')).not.toBeNull();
    const inputs = Array.from(document.body.querySelectorAll('input')) as HTMLInputElement[];
    expect(inputs[2].disabled).toBe(true);
    act(() => {
      fireEvent.change(inputs[0], { target: { value: '新品A' } });
      fireEvent.change(inputs[1], { target: { value: 'SKU-BL1-01' } });
    });
    act(() => { fireEvent.click(getByRole(document.body, 'button', { name: '建立产品档案' })); });
    expect(onSubmit).toHaveBeenCalledWith({ sku: 'SKU-BL1-01', name: '新品A', supplierCode: '' });
    d1.unmount();

    // DevDetailPage omits supplierId & supplierCode when version factory is paused
    const factory = s.market.suppliers.find(sup => sup.id === ver.factoryId) || s.market.suppliers[0];
    ver.factoryId = factory.id;
    factory.status = 'paused';
    s.market.products = s.market.products.filter(p => p.sourceVersionId !== ver.id);
    mocks.route = { view: 'development/detail', id: dev.id, versionId: ver.id };
    const r = mount(<DevDetailPage />);
    act(() => { fireEvent.click(getByRole(r.container, 'button', { name: '转为产品档案' })); });
    const dialogInputs = Array.from(document.body.querySelectorAll('[role="dialog"] input')) as HTMLInputElement[];
    expect(dialogInputs[2].disabled).toBe(true);
    act(() => {
      fireEvent.change(dialogInputs[0], { target: { value: '成衣新品' } });
      fireEvent.change(dialogInputs[1], { target: { value: 'GA-BL1-99' } });
    });
    await act(async () => { fireEvent.click(getByRole(document.body, 'button', { name: '建立产品档案' })); });
    expect(mocks.run).toHaveBeenCalled();
    const cmd = mocks.run.mock.calls[0][0] as any;
    expect(cmd.type).toBe('market.product.fromVersion');
    expect(cmd.payload.supplierId).toBeUndefined();
    expect(cmd.payload.supplierCode).toBeUndefined();
    r.unmount();
  });

  it('BL1-04: FabricCandidates filters unavailable/held suppliers, masks price/supplier without permission, and hides RFQ for unavailable/service suppliers', () => {
    const s = mocks.state!;
    const activeSup = s.market.suppliers[0];
    activeSup.status = 'active';
    activeSup.type = '面料厂';
    const pausedSup = { ...activeSup, id: 'sup-paused', code: 'SUP-P', name: '暂停面料厂', status: 'paused' as const };
    const serviceSup = { ...activeSup, id: 'sup-svc', code: 'SUP-S', name: '货代服务商', type: '服务商', status: 'active' as const };
    s.market.suppliers = [activeSup, pausedSup, serviceSup];

    // Edit mode dropdown excludes pausedSup when not already selected; per-row scoping does NOT leak row 0's pausedSup into row 1 (BL-A2)
    const r1 = mount(
      <FabricCandidates
        state={s}
        rows={[
          { supplierId: pausedSup.id, article: 'ART-0', price: '10', currency: 'CNY', moq: '', leadDays: '', note: '' },
          { supplierId: '', article: 'ART-1', price: '12', currency: 'CNY', moq: '', leadDays: '', note: '' },
        ]}
        saved={[]}
        chosen=""
        readOnly={false}
        onChange={() => {}}
        onChoose={() => {}}
        go={mocks.go}
      />,
    );
    const selects = Array.from(r1.container.querySelectorAll('select[aria-label="候选供应商"]')) as HTMLSelectElement[];
    const row0Opts = Array.from(selects[0].options).map(o => o.textContent || '');
    const row1Opts = Array.from(selects[1].options).map(o => o.textContent || '');
    expect(row0Opts.some(t => t.includes('暂停面料厂'))).toBe(true);
    expect(row1Opts.some(t => t.includes(activeSup.name))).toBe(true);
    expect(row1Opts.some(t => t.includes('暂停面料厂'))).toBe(false);
    r1.unmount();

    // Confirmed candidate with paused or service supplier hides RFQ button; missing price/supplier permissions masks values
    const saved = [
      { id: 'c1', supplierId: pausedSup.id, supplier: pausedSup.name, article: 'ART-P', price: '18.5', currency: 'CNY', moq: '100', leadDays: '10d', note: '' },
      { id: 'c2', supplierId: serviceSup.id, supplier: serviceSup.name, article: 'ART-S', price: '19.5', currency: 'CNY', moq: '100', leadDays: '10d', note: '' },
    ];
    const r2 = mount(
      <FabricCandidates state={s} rows={[]} saved={saved} chosen="c1" confirmedId="c1" readOnly={true} canEditSuppliers={false} canEditPrice={false} onChange={() => {}} onChoose={() => {}} go={mocks.go} />,
    );
    expect(queryByText(r2.container, '暂停面料厂')).toBeNull();
    expect(queryByText(r2.container, /18\.5/)).toBeNull();
    expect(queryByText(r2.container, '向供应商询价')).toBeNull();
    r2.unmount();

    // Service supplier also hides RFQ even with full perms
    const r3 = mount(
      <FabricCandidates state={s} rows={[]} saved={saved} chosen="c2" confirmedId="c2" readOnly={true} canEditSuppliers={true} canEditPrice={true} onChange={() => {}} onChoose={() => {}} go={mocks.go} />,
    );
    expect(queryByText(r3.container, '向供应商询价')).toBeNull();
    r3.unmount();
  });

  it('BL1-05: SeasonsPage convertSpec excludes archived customers and blocks creating duplicate over archived same-name customer', () => {
    const s = mocks.state!;
    const cust = s.customers[0];
    s.market.relations = s.market.relations || [];
    let rel = s.market.relations.find(r => r.customerId === cust.id);
    if (!rel) {
      rel = { id: 'rel-sea', kind: 'customer', customerId: cust.id, name: cust.name, status: 'archived' } as any;
      s.market.relations.push(rel!);
    } else {
      rel.status = 'archived';
    }
    const show = s.market.shows[0] || (() => {
      const sh = { id: 'show-1', name: '上海面料展', location: '上海', seasonId: '', startDate: '2026-10-01', endDate: '2026-10-03', booth: 'A1', attendees: '', cost: '0', currency: 'USD', status: 'Ongoing', note: '', fileIds: [], createdAt: NOW, updatedAt: NOW } as any;
      s.market.shows.push(sh);
      return sh;
    })();
    s.market.leads.push({
      id: 'lead-show-bl1',
      name: '张联系人',
      company: cust.name,
      email: 'z@demo.local',
      phone: '',
      demand: '秋冬羊绒大衣',
      source: 'show',
      parentId: show.id,
      customerId: '',
      status: 'New',
      followUpDate: '2027-01-05',
      estimatedValue: '5000',
      actualValue: '0',
      currency: 'USD',
      note: '',
      fileIds: [],
      convertedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    } as any);
    mocks.route = { view: 'seasons', section: 'shows', id: show.id, detail: 'full' };
    const r = mount(<SeasonWorkbench attachments={() => null} history={() => null} />);
    const convertBtn = getByRole(r.container, 'button', { name: '转入 CRM' });
    act(() => { fireEvent.click(convertBtn); });
    const customerSelect = getByLabelText(document.body, '客户') as HTMLSelectElement;
    const optionValues = Array.from(customerSelect.options).map(o => o.value);
    expect(optionValues).not.toContain(cust.id);
    const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
    const submitBtn = getByRole(dialog, 'button', { name: '转入 CRM' }) as HTMLButtonElement;
    if (!submitBtn.disabled) {
      act(() => { fireEvent.click(submitBtn); });
    }
    expect(dialog.textContent).toContain(`已有同名已停用客户「${cust.name}」`);
    expect(mocks.run).not.toHaveBeenCalled();
    r.unmount();
  });

  it('BL1-06: WorkspaceApp requestGuideContinuation cleans up callerSignal/controller on early return and races fetch against abort signal', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../WorkspaceApp.tsx'), 'utf8');
    const idx = src.indexOf('const requestGuideContinuation');
    const endIdx = src.indexOf('continuationHandlerRef.current = requestGuideContinuation');
    expect(idx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(idx);
    const fnSrc = src.slice(idx, endIdx);
    // Outer try starts before waitForGuideTargetsReady early return
    expect(fnSrc.indexOf('try {\n    const intentText')).toBeLessThan(fnSrc.indexOf('waitForGuideTargetsReady'));
    expect(fnSrc).toContain('if (controller.signal.aborted) {\n          attemptController.abort(controller.signal.reason);\n          break;\n        }');
    expect(fnSrc).toContain('response = await raceAbort(fetch(');
    expect(fnSrc).toContain("callerSignal?.removeEventListener('abort', onCallerSignalAbort);");
  });

  it('BL1-07: NewRoundDialog blocks unavailable factory immediately on step 2 when opened from resample', () => {
    const s = mocks.state!;
    const dev = s.devs[0];
    const ver = s.versions.find(v => v.devId === dev.id)!;
    const r = mount(
      <NewRoundDialog
        open
        state={s}
        dev={dev}
        busy={false}
        failure=""
        factoryOptions={[{ id: 'sup-paused', name: '停用工厂A', unavailable: true } as any]}
        initial={{ factories: ['sup-paused'], resampleFromVersionId: ver.id, requirements: '改袖长', targetDate: '2027-01-10' }}
        onClose={() => {}}
        onAddFactory={() => {}}
        onSubmit={() => {}}
        onUpload={async () => []}
      />,
    );
    const btn = getByRole(document.body, 'button', { name: /所选工厂已暂停、停用或冻结/ }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    r.unmount();

    // BL-A1: staged resample with paused upstream factory NOT present in factoryOptions is still blocked directly via state.market.suppliers
    const supA = { ...s.market.suppliers[0], id: 'sup-stage-paused', name: '前道暂停厂', status: 'paused' as const };
    const supB = { ...s.market.suppliers[0], id: 'sup-stage-ok', name: '后道正常厂', status: 'active' as const };
    s.market.suppliers = [supA, supB];
    const rStaged = mount(
      <NewRoundDialog
        open
        state={s}
        dev={dev}
        busy={false}
        failure=""
        factoryOptions={[{ id: supB.id, name: supB.name, unavailable: false } as any]}
        initial={{
          factories: [supA.id, supB.id],
          stages: [{ factoryId: supA.id, process: '织造' }, { factoryId: supB.id, process: '染整' }],
          resampleFromVersionId: ver.id,
          requirements: '分段改版',
          targetDate: '2027-01-10',
        }}
        onClose={() => {}}
        onAddFactory={() => {}}
        onSubmit={() => {}}
        onUpload={async () => []}
      />,
    );
    const stagedBtn = getByRole(document.body, 'button', { name: /前道暂停厂/ }) as HTMLButtonElement;
    expect(stagedBtn.disabled).toBe(true);
    rStaged.unmount();
  });

  it('BL1-08: OrderLineFulfillment disables line close button on pending changeDraft, pending overShip, and active planned shippingPlan', () => {
    const s = mocks.state!;
    const order = { ...s.orders[0], governance: { status: 'approved', contract: { kind: 'external' }, changeDraft: { status: 'pending' } } } as any;
    const line = { ...s.orderLines.find(l => l.orderId === order.id)! };
    s.fulfillment.shipments = [];
    s.fulfillment.shippingPlans = [];

    // Pending changeDraft
    const r1 = mount(<OrderLineFulfillment state={s} order={order} line={line} go={mocks.go} onCloseLine={async () => ({})} />);
    const btn1 = getByRole(r1.container, 'button', { name: '按实际完工结案' }) as HTMLButtonElement;
    expect(btn1.disabled).toBe(true);
    expect(btn1.title).toContain('待审批的变更');
    r1.unmount();

    // Pending overShip
    order.governance.changeDraft = undefined;
    (line as any).overShips = [{ id: 'os-1', status: 'pending', quantity: 120, max: 105, excess: 15, reason: '加量', requesterName: '测试员' }];
    const r2 = mount(<OrderLineFulfillment state={s} order={order} line={line} go={mocks.go} onCloseLine={async () => ({})} />);
    const btn2 = getByRole(r2.container, 'button', { name: '按实际完工结案' }) as HTMLButtonElement;
    expect(btn2.disabled).toBe(true);
    expect(btn2.title).toContain('超量出运申请');
    r2.unmount();

    // Active planned shippingPlan
    (line as any).overShips = [];
    s.fulfillment.shippingPlans = [{ id: 'sp-1', code: 'SP-BL1-01', state: 'planned', lines: [{ lineId: line.id, quantity: 10 }] } as any];
    const r3 = mount(<OrderLineFulfillment state={s} order={order} line={line} go={mocks.go} onCloseLine={async () => ({})} />);
    const btn3 = getByRole(r3.container, 'button', { name: '按实际完工结案' }) as HTMLButtonElement;
    expect(btn3.disabled).toBe(true);
    expect(btn3.title).toContain('SP-BL1-01');
    r3.unmount();
  });

  it('BL1-09: DevBillingCard disables billing actions on cancelled dev, missing versionIds, and makingFeeBlocker', () => {
    const s = mocks.state!;
    const dev = { ...s.devs[0], values: { ...s.devs[0].values, charged: true }, closure: { id: 'cl-1', kind: 'cancelled' as const, at: NOW, by: '管理员', reason: '客户取消' } };
    const r1 = mount(<DevBillingCard state={s} dev={dev} run={mocks.run} />);
    const addChargeBtn = getByRole(r1.container, 'button', { name: '添加收费项' }) as HTMLButtonElement;
    const invoiceBtn = getByRole(r1.container, 'button', { name: '开具发票' }) as HTMLButtonElement;
    expect(addChargeBtn.disabled).toBe(true);
    expect(addChargeBtn.title).toContain('已取消');
    expect(invoiceBtn.disabled).toBe(true);
    expect(invoiceBtn.title).toContain('已取消');
    r1.unmount();

    // Open dev with no versions disables 添加收费项
    const devNoVer = { ...s.devs[0], values: { ...s.devs[0].values, charged: true }, versionIds: [], closure: undefined };
    const r2 = mount(<DevBillingCard state={s} dev={devNoVer} run={mocks.run} />);
    const addChargeBtn2 = getByRole(r2.container, 'button', { name: '添加收费项' }) as HTMLButtonElement;
    expect(addChargeBtn2.disabled).toBe(true);
    expect(addChargeBtn2.title).toContain('请先建立开发版本');
    r2.unmount();
  });

  it('BL1-10: FxDialog filters future locks/accounts by date and validates same-currency and settleBy < date on lock submit', () => {
    const s = mocks.state!;
    s.bankAccounts = [
      { id: 'ba-usd', code: 'USD-01', bankName: '中行', accountName: '美元户', accountNo: '1111', currency: 'USD', openingBalance: 0, openingDate: '2026-01-01', closed: false } as any,
      { id: 'ba-cny', code: 'CNY-01', bankName: '中行', accountName: '人民币户', accountNo: '2222', currency: 'CNY', openingBalance: 0, openingDate: '2026-01-01', closed: false } as any,
      { id: 'ba-future', code: 'EUR-99', bankName: '中行', accountName: '未来欧元户', accountNo: '3333', currency: 'EUR', openingBalance: 0, openingDate: '2027-02-01', closed: false } as any,
    ];
    s.fxRecords = [
      { id: 'lk-past', code: 'FXL-1', kind: 'lock', date: '2026-12-01', bankName: '中行', currency: 'USD', amount: 1000, rate: '7.10', localCurrency: 'CNY', settleBy: '2027-03-01', ref: 'REF-PAST' } as any,
      { id: 'lk-future', code: 'FXL-2', kind: 'lock', date: '2027-01-20', bankName: '中行', currency: 'USD', amount: 1000, rate: '7.20', localCurrency: 'CNY', settleBy: '2027-04-01', ref: 'REF-FUT' } as any,
    ];

    const r1 = mount(
      <FxDialog
        state={s}
        draft={{ kind: 'settlement', date: '2026-12-30', bankName: '', currency: 'USD', amount: '', rate: '', localCurrency: 'CNY', settleBy: '', fromAccountId: 'ba-usd', toAccountId: 'ba-cny', localAmount: '', lockId: '', ref: '', note: '' }}
        onClose={() => {}}
      />,
    );
    const fromSelect = getByLabelText(document.body, '卖出账户') as HTMLSelectElement;
    expect(Array.from(fromSelect.options).map(o => o.value)).not.toContain('ba-future');
    const lockSelect = getByLabelText(document.body, '交割锁汇合同') as HTMLSelectElement;
    expect(Array.from(lockSelect.options).map(o => o.value)).toContain('lk-past');
    expect(Array.from(lockSelect.options).map(o => o.value)).not.toContain('lk-future');
    r1.unmount();

    // Lock dialog same-currency and settleBy < date checks
    const r2 = mount(
      <FxDialog
        state={s}
        draft={{ kind: 'lock', date: '2026-12-30', bankName: '中国银行', currency: 'USD', amount: '100', rate: '7.10', localCurrency: 'USD', settleBy: '2027-01-10', fromAccountId: '', toAccountId: '', localAmount: '', lockId: '', ref: 'CTR-1', note: '' }}
        onClose={() => {}}
      />,
    );
    act(() => { fireEvent.click(getByRole(document.body, 'button', { name: '保存锁汇' })); });
    expect(queryByText(document.body, '原币币种与本币币种不能相同。')).not.toBeNull();
    expect(mocks.run).not.toHaveBeenCalled();
    r2.unmount();

    const r3 = mount(
      <FxDialog
        state={s}
        draft={{ kind: 'lock', date: '2026-12-30', bankName: '中国银行', currency: 'USD', amount: '100', rate: '7.10', localCurrency: 'CNY', settleBy: '2026-12-15', fromAccountId: '', toAccountId: '', localAmount: '', lockId: '', ref: 'CTR-2', note: '' }}
        onClose={() => {}}
      />,
    );
    act(() => { fireEvent.click(getByRole(document.body, 'button', { name: '保存锁汇' })); });
    expect(queryByText(document.body, '交割截止日不能早于锁汇日期。')).not.toBeNull();
    expect(mocks.run).not.toHaveBeenCalled();
    r3.unmount();
  });
});
