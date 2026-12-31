// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByLabelText, getByRole, getByText, queryByRole } from '@testing-library/dom';
import { View } from '../../../../types';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  perms: new Set<string>(['*']),
  views: new Set<string>(),
  user: { id: 'u-1', displayName: '张业务', email: 'u1@demo.local', companyId: 'co-1' } as any,
  state: null as MistState | null,
  workspace: {
    id: 'ws-bp1',
    name: '演示公司',
    revision: 20,
    ownerId: 'u-1',
    supportsSignedSettlementAllowance: true,
    access: {
      role: 'member',
      canManageCompany: true,
      canManageMembers: false,
      companyLibrary: true,
      hidden: [] as any[],
      manageableCustomerIds: undefined as string[] | undefined,
    },
  } as any,
  route: {
    view: 'development',
    section: undefined as string | undefined,
    id: undefined as string | undefined,
    customerId: undefined as string | undefined,
    versionId: undefined as string | undefined,
    detail: undefined as string | undefined,
    productionId: undefined as string | undefined,
  } as any,
  pending: null as any,
  go: vi.fn(),
  rerenderHook: null as (() => void) | null,
  run: vi.fn(async (cmd: any) => {
    mocks.workspace = { ...mocks.workspace, revision: (mocks.workspace.revision ?? 0) + 1 };
    if (cmd?.type === 'market.quotation.costing.save') {
      return {
        revision: mocks.workspace.revision,
        result: {
          id: cmd.payload.quotationId,
          lineId: cmd.payload.lineId,
          snapshotId: `snap-${mocks.workspace.revision}`,
        },
      };
    }
    return { revision: mocks.workspace.revision, result: { id: `res-${mocks.workspace.revision}` } };
  }),
  uploadFile: vi.fn(async (file: File) => {
    mocks.pending = { kind: 'upload', name: file.name, expectedRevision: mocks.workspace.revision };
    mocks.rerenderHook?.();
    await Promise.resolve();
    mocks.workspace = { ...mocks.workspace, revision: (mocks.workspace.revision ?? 0) + 1 };
    const f = {
      id: `file-bp1-${mocks.workspace.revision}`,
      name: file.name,
      mime: file.type || 'application/pdf',
      mimeType: file.type || 'application/pdf',
      size: file.size || 16,
      storageKey: `k-${mocks.workspace.revision}`,
      createdAt: '2026-12-30T10:00:00.000Z',
      uploadedAt: '2026-12-30T10:00:00.000Z',
      uploadedBy: '张业务',
    };
    if (mocks.state) mocks.state.files = [...mocks.state.files, f as any];
    mocks.pending = null;
    mocks.rerenderHook?.();
    return f;
  }),
  dismissError: vi.fn(),
  readFile: vi.fn(async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })),
  downloadFile: vi.fn(),
  refresh: vi.fn(async () => undefined),
  recover: vi.fn(async () => undefined),
  changeMember: vi.fn(async () => undefined),
}));

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  const session = () => ({
    status: 'authenticated' as const,
    sessionKey: 'bp1-session',
    localMode: false,
    user: mocks.user,
    hasPermission: (...scopes: string[]) => mocks.perms.has('*') || scopes.some(s => mocks.perms.has(s)),
    hasRole: () => true,
    canAccessView: (v: View) => mocks.views.size === 0 || mocks.views.has(String(v)),
    refresh: vi.fn(async () => undefined),
  });
  return { ...actual, useMistSession: session, useOptionalMistSession: session };
});

vi.mock('../runtime/workspace', () => {
  const ws = () => ({
    state: mocks.state,
    workspace: mocks.workspace,
    loading: false,
    saving: false,
    pending: mocks.pending,
    pendingCreate: null,
    error: '',
    refresh: mocks.refresh,
    recover: mocks.recover,
    dismissError: mocks.dismissError,
    run: mocks.run,
    readFile: mocks.readFile,
    uploadFile: mocks.uploadFile,
    downloadFile: mocks.downloadFile,
    changeMember: mocks.changeMember,
  });
  return { useMistWorkspace: ws, useOptionalMistWorkspace: ws };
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

import { CompanySealsSection } from './modules/CompanySeals';
import { ClaimReplacementWork } from './modules/ClaimReplacementWork';
import { QcDispositionPanel } from './modules/QcDispositionPanel';
import { SupplierInvoiceTypeDialog } from './SupplierInvoiceTypeDialog';
import { FinancePayables } from './FinancePayables';
import { ProcurementPage } from './modules/ProcurementPage';
import { RfqLedger } from './modules/SourcingRequests';
import { ShipmentDepartureDialog } from './modules/ShipmentDepartureDialog';
import { ProductionIntakeEditor } from './ProductionIntakeEditor';
import { QuotationCostingPage } from './modules/QuotationCostingPage';
import { GarmentTrimTasks } from './GarmentTrimTasks';
import { RisksPage } from './modules/RisksPage';
import { DevCreatePage } from './DevCreatePage';
import { SamplesPage } from './modules/SamplesPage';
import { manualLinkFields } from './modules/SampleManualLinks';
import { ModuleEditorDialog, type ModuleEditorSpec } from './modules/ModuleWorkbench';
import { platformAdminApi } from '../runtime/platformAdmin';

const NOW = '2026-12-30T10:00:00.000Z';

function makeDemoState(): MistState {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `bp1-s-${++seq}`,
    actorId: 'u-1',
    actorName: '张业务',
    now: NOW,
    can: () => true,
  };
  const s = createMistState(ctx, 'demo');
  s.members = [
    { userId: 'u-1', name: '张业务', role: '业务员', active: true, groups: ['garment', 'fabric'] } as any,
    { userId: 'u-2', name: '李经理', role: '业务经理', active: true, groups: ['garment', 'fabric'] } as any,
  ];
  return s;
}

describe('Wave BP1: self-upload revision locks across seals, claim replacement, QC disposition, VAT classification, payables/settlements, procurement/RFQ, shipment departure/intake, costing/trim/sources/samples, plus risk & dev/sample customer scope guards and platformAdmin message safety', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;
  let currentFactory: (() => React.ReactElement) | null = null;

  const renderUi = async (elOrFactory: React.ReactElement | (() => React.ReactElement)) => {
    currentFactory = typeof elOrFactory === 'function' ? elOrFactory : () => React.cloneElement(elOrFactory);
    await act(async () => {
      root!.render(
        <MistRoot theme="light">
          <ToastProvider>{currentFactory!()}</ToastProvider>
        </MistRoot>,
      );
    });
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.perms = new Set(['*']);
    mocks.views = new Set();
    mocks.user = { id: 'u-1', displayName: '张业务', email: 'u1@demo.local', companyId: 'co-1' };
    mocks.state = makeDemoState();
    mocks.workspace = {
      id: 'ws-bp1',
      name: '演示公司',
      revision: 20,
      ownerId: 'u-1',
      supportsSignedSettlementAllowance: true,
      access: {
        role: 'member',
        canManageCompany: true,
        canManageMembers: false,
        companyLibrary: true,
        hidden: [],
        manageableCustomerIds: undefined,
        teamViews: undefined,
      },
    };
    mocks.route = { view: 'development', section: undefined, id: undefined, customerId: undefined, versionId: undefined, detail: undefined, productionId: undefined };
    mocks.pending = null;
    mocks.go.mockReset();
    mocks.run.mockClear();
    mocks.uploadFile.mockClear();
    mocks.rerenderHook = () => {
      if (root && currentFactory) {
        root.render(
          <MistRoot theme="light">
            <ToastProvider>{currentFactory()}</ToastProvider>
          </MistRoot>,
        );
      }
    };
  });

  afterEach(async () => {
    mocks.rerenderHook = null;
    currentFactory = null;
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    host.remove();
  });

  it('BP1-01: CompanySealsSection advances expectedRevision after mandatory PNG upload during seal creation', async () => {
    await renderUi(() => <CompanySealsSection canManage />);

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: /登记印章/ }));
    });
    fireEvent.change(getByLabelText(document.body, '印章名称'), { target: { value: '合同专用章' } });

    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    await act(async () => {
      fireEvent.change(fileInput, {
        target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'seal.png', { type: 'image/png' })] },
      });
    });
    expect(mocks.workspace.revision).toBe(21);

    const memberCheck = Array.from(document.body.querySelectorAll('input[type="checkbox"]'))[0] as HTMLInputElement;
    expect(memberCheck).toBeTruthy();
    fireEvent.click(memberCheck);

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '保存' }));
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'seal.save', payload: expect.objectContaining({ name: '合同专用章' }) }),
      { expectedRevision: 21 },
    );
  }, 15000);

  it('BP1-02: ClaimReplacementWork advances expectedRevision after mandatory attachment upload', async () => {
    const order = mocks.state!.orders[0]!;
    const line = mocks.state!.orderLines.find(l => l.orderId === order.id)!;
    const claim: any = {
      id: 'clm-bp1-1',
      code: 'CLM-BP1-001',
      orderId: order.id,
      customerId: order.customerId,
      customer: order.customer,
      state: 'InProgress',
      fileIds: [],
      dispositions: [
        {
          id: 'disp-rep-1',
          kind: 'Replace',
          state: 'Executed',
          quantity: 5,
          unit: line.unit,
          goodsSource: { lineId: line.id, name: line.name, style: line.style },
          fileIds: [],
        },
      ],
    };

    function ClaimHarness() {
      const [spec, setSpec] = React.useState<ModuleEditorSpec | null>(null);
      return (
        <>
          <ClaimReplacementWork state={mocks.state!} claim={claim} canCreate busy={false} open={setSpec} command={mocks.run} />
          <ModuleEditorDialog spec={spec} onClose={() => setSpec(null)} />
        </>
      );
    }

    await renderUi(() => <ClaimHarness />);
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '上传案件事实附件' }));
    });

    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(fileInput, {
        target: { files: [new File(['proof'], 'confirm.pdf', { type: 'application/pdf' })] },
      });
    });
    expect(mocks.workspace.revision).toBe(21);

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '保存' }));
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'platform.claim.attachFiles', payload: expect.objectContaining({ id: 'clm-bp1-1' }) }),
      { expectedRevision: 21 },
    );
  });

  it('BP1-03: QcDispositionPanel advances expectedRevision after mandatory concession attachment upload', async () => {
    const prod = mocks.state!.productions[0]!;
    mocks.state!.fulfillment.qcReports.push({
      id: 'qcr-bp1-1',
      taskId: 'qct-bp1-1',
      result: 'reject',
      defects: '色差',
      opinion: '不合格',
      at: NOW,
      inspector: 'QC员',
      fileIds: [],
    } as any);
    const task: any = {
      id: 'qct-bp1-1',
      code: 'QC-BP1-001',
      kind: 'production',
      state: 'blocked',
      factory: prod.factory,
      source: { kind: 'orderLine', orderId: prod.orderId, lineId: prod.lineId, productionId: prod.id },
      reportIds: ['qcr-bp1-1'],
      dispositions: [],
    };
    mocks.state!.fulfillment.qcTasks.push(task);

    await renderUi(<QcDispositionPanel task={task} state={mocks.state!} canDispose locked={false} />);

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '选择处置方式' }));
    });
    await act(async () => {
      fireEvent.click(getByText(document.body, '让步接收'));
    });

    fireEvent.change(getByLabelText(document.body, '让步范围'), { target: { value: '本批 50 件' } });
    fireEvent.change(getByLabelText(document.body, '客户书面同意依据'), { target: { value: '客户邮件确认接收' } });
    fireEvent.change(getByLabelText(document.body, '处置说明'), { target: { value: '按客户邮件让步放行' } });

    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(fileInput, {
        target: { files: [new File(['mail'], 'buyer-ok.pdf', { type: 'application/pdf' })] },
      });
    });
    expect(mocks.workspace.revision).toBe(21);

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '提交审批' }));
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'fulfillment.qc.dispose',
        payload: expect.objectContaining({ id: 'qct-bp1-1', kind: 'concession' }),
      }),
      { expectedRevision: 21 },
    );
  });

  it('BP1-04: SupplierInvoiceTypeDialog advances expectedRevision after mandatory VAT-special original upload', async () => {
    const bill: any = {
      id: 'bill-bp1-vat',
      code: 'AP-BP1-VAT',
      supplierId: 'sup-1',
      supplier: '精纺厂',
      currency: 'CNY',
      amount: 1000,
      fileIds: [],
    };
    const onClose = vi.fn();
    await renderUi(<SupplierInvoiceTypeDialog bill={bill} onClose={onClose} />);

    fireEvent.change(getByLabelText(document.body, '发票类型'), { target: { value: 'vat-special' } });
    fireEvent.change(getByLabelText(document.body, '核对依据'), { target: { value: '增值税专票抵扣联已核验' } });

    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(fileInput, {
        target: { files: [new File(['vat'], 'vat-special.pdf', { type: 'application/pdf' })] },
      });
    });
    expect(mocks.workspace.revision).toBe(21);

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '保存' }));
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'payable.bill.classify',
        payload: expect.objectContaining({ id: 'bill-bp1-vat', invoiceType: 'vat-special' }),
      }),
      { expectedRevision: 21 },
    );
  });

  it('BP1-05: FinancePayables advances dialogRevisions after DraftFiles upload in prepayment request dialog', async () => {
    const sup = mocks.state!.market.suppliers[0]!;
    sup.bankAccounts = [
      {
        id: 'sba-1',
        state: 'active',
        bankName: '工商银行',
        accountName: sup.name,
        accountNo: '622202100111222',
        currency: 'CNY',
        addedAt: '2026-10-01T00:00:00.000Z',
        verifiedAt: NOW,
        verifiedBy: '财务',
      } as any,
    ];
    const po = mocks.state!.fulfillment.purchases.find(p => p.state === 'approved') || (() => {
      const p = {
        id: 'po-bp1-ap',
        code: 'PO-BP1-AP',
        orderId: mocks.state!.orders[0]!.id,
        lineId: mocks.state!.orderLines[0]!.id,
        domain: 'garment',
        kind: 'material',
        materialKind: 'fabric',
        supplierId: sup.id,
        supplier: sup.name,
        description: '面料合同',
        quantity: 100,
        received: 0,
        rejected: 0,
        unit: '米',
        price: 20,
        currency: 'CNY',
        due: '2027-01-10',
        terms: '预付30%',
        destination: '上海',
        note: '',
        state: 'approved',
        fileIds: [],
      };
      mocks.state!.fulfillment.purchases.push(p as any);
      return p as any;
    })();
    po.supplierId = sup.id;
    po.supplier = sup.name;
    po.currency = 'CNY';

    const payables = (mocks.state!.payables ||= { bills: [], payments: [], allocations: [], plans: [], requests: [], reversals: [], settlements: [], deductions: [], prepaymentMoves: [] } as any);
    payables.plans.push({
      id: 'plan-bp1-1',
      code: 'PP-BP1-001',
      stage: 'prepayment',
      purchaseId: po.id,
      purchaseCode: po.code,
      supplierId: sup.id,
      supplier: sup.name,
      currency: 'CNY',
      amount: 600,
      due: '2026-12-31',
      trigger: '合同回签',
      basis: '预付30%',
      state: 'active',
      note: '',
      createdAt: NOW,
      actor: '财务',
    } as any);
    mocks.route = { view: 'payment-vouchers', id: 'plan-bp1-1', section: 'payables' };

    await renderUi(<FinancePayables />);
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '申请预付款' }));
    });

    fireEvent.change(getByLabelText(document.body, '付款依据'), { target: { value: '合同已双签，申请预付款' } });
    const fileInputs = Array.from(document.body.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    const dialogFileInput = fileInputs[fileInputs.length - 1]!;
    await act(async () => {
      fireEvent.change(dialogFileInput, {
        target: { files: [new File(['contract'], 'signed-po.pdf', { type: 'application/pdf' })] },
      });
    });
    expect(mocks.workspace.revision).toBe(21);

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '提交审批' }));
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'payable.request.submit' }),
      expect.objectContaining({ expectedRevision: 21 }),
    );
  });

  it('BP1-06: ProcurementPage sendSpec and SourcingRequests declineSpec advance expectedRevision after attachment upload', async () => {
    const sup = mocks.state!.market.suppliers[0]!;
    const po: any = {
      id: 'po-bp1-send',
      code: 'PO-BP1-SEND',
      orderId: mocks.state!.orders[0]!.id,
      lineId: mocks.state!.orderLines[0]!.id,
      domain: 'garment',
      kind: 'material',
      materialKind: 'fabric',
      supplierId: sup.id,
      supplier: sup.name,
      description: '采购面料',
      quantity: 100,
      received: 0,
      rejected: 0,
      unit: '米',
      price: 25,
      currency: 'CNY',
      due: '2027-01-15',
      terms: '月结30天',
      destination: '上海仓',
      note: '',
      state: 'approved',
      decision: { decision: 'approved', actor: '主管', at: NOW, note: '同意' },
      fileIds: [],
    };
    mocks.state!.fulfillment.purchases = [po];
    mocks.route = { view: 'procurement', id: po.id, detail: 'full' };

    await renderUi(() => <ProcurementPage />);
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: /登记合同线下发出/ }));
    });

    fireEvent.change(getByLabelText(document.body, '发出方式与依据'), { target: { value: '邮件发送已盖章扫描件' } });
    const poFileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(poFileInput, {
        target: { files: [new File(['po'], 'sent-po.pdf', { type: 'application/pdf' })] },
      });
    });
    expect(mocks.workspace.revision).toBe(21);

    const submitButtons = Array.from(document.body.querySelectorAll('button')).filter(b => b.textContent?.trim() === '登记发出');
    await act(async () => {
      fireEvent.click(submitButtons[submitButtons.length - 1]!);
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'fulfillment.procurement.send', payload: expect.objectContaining({ id: 'po-bp1-send' }) }),
      expect.objectContaining({ expectedRevision: 21 }),
    );

    // SourcingRequests declineSpec
    mocks.run.mockClear();
    mocks.state!.rfqs = [
      {
        id: 'rfq-bp1-1',
        code: 'RFQ-BP1-001',
        domain: 'garment',
        orderId: mocks.state!.orders[0]!.id,
        lineId: mocks.state!.orderLines[0]!.id,
        kind: 'processing',
        description: '成衣缝制询价',
        quantity: 200,
        unit: '件',
        currency: 'CNY',
        due: '2027-01-20',
        destination: '上海',
        deadline: '2027-01-05',
        note: '',
        state: 'open',
        supplierIds: [sup.id],
        quotes: [],
        createdAt: NOW,
        actor: '采购',
      } as any,
    ];

    function RfqHarness() {
      const [spec, setSpec] = React.useState<ModuleEditorSpec | null>(null);
      return (
        <>
          <RfqLedger
            state={mocks.state || undefined}
            domain="garment"
            day="2026-12-30"
            can
            locked={false}
            loading={false}
            needle=""
            selectedId="rfq-bp1-1"
            open={setSpec}
            run={mocks.run}
            onPurchase={vi.fn()}
          />
          <ModuleEditorDialog spec={spec} onClose={() => setSpec(null)} />
        </>
      );
    }

    const baseRev = mocks.workspace.revision;
    await renderUi(() => <RfqHarness />);
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '登记谢绝' }));
    });
    fireEvent.change(getByLabelText(document.body, '供应商'), { target: { value: sup.id } });
    fireEvent.change(getByLabelText(document.body, '谢绝原因'), { target: { value: '档期已满无法承接' } });
    const rfqFileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(rfqFileInput, {
        target: { files: [new File(['decline'], 'decline.pdf', { type: 'application/pdf' })] },
      });
    });
    expect(mocks.workspace.revision).toBe(baseRev + 1);

    const declineBtns = Array.from(document.body.querySelectorAll('button')).filter(b => b.textContent?.trim() === '登记谢绝');
    await act(async () => {
      fireEvent.click(declineBtns[declineBtns.length - 1]!);
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'rfq.quote', payload: expect.objectContaining({ id: 'rfq-bp1-1', declined: true }) }),
      { expectedRevision: baseRev + 1 },
    );
  });

  it('BP1-07: ShipmentDepartureDialog and ProductionIntakeEditor advance expectedRevision after DraftFiles upload', async () => {
    const shp: any = {
      id: 'shp-bp1-1',
      code: 'SHP-BP1-001',
      customerId: mocks.state!.customers[0]!.id,
      customer: mocks.state!.customers[0]!.name,
      domain: 'garment',
      tradeScope: 'domestic',
      mode: 'domestic',
      state: 'booked',
      lines: [],
      fileIds: [],
    };
    mocks.state!.fulfillment.shipments.push(shp);

    await renderUi(<ShipmentDepartureDialog shipment={shp} domestic onClose={vi.fn()} />);
    fireEvent.change(getByLabelText(document.body, '实际发货依据'), { target: { value: '顺丰大件已揽收' } });
    const shpFileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(shpFileInput, {
        target: { files: [new File(['waybill'], 'waybill.pdf', { type: 'application/pdf' })] },
      });
    });
    expect(mocks.workspace.revision).toBe(21);

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '登记发货' }));
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'fulfillment.shipments.depart', payload: expect.objectContaining({ id: 'shp-bp1-1' }) }),
      { expectedRevision: 21 },
    );

    // ProductionIntakeEditor
    mocks.run.mockClear();
    const prd = mocks.state!.productions[0]!;
    const baseRev = mocks.workspace.revision;
    await renderUi(<ProductionIntakeEditor productionId={prd.id} initial={false} onClose={vi.fn()} />);

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '下一步' }));
    });
    fireEvent.change(getByLabelText(document.body, '资料来源'), { target: { value: '驻厂跟单日报' } });
    fireEvent.change(getByLabelText(document.body, '事实依据'), { target: { value: '缝制车间实点完成60%' } });

    const intakeFileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(intakeFileInput, {
        target: { files: [new File(['photo'], 'workshop.pdf', { type: 'application/pdf' })] },
      });
    });
    expect(mocks.workspace.revision).toBe(baseRev + 1);

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '下一步' }));
    });
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '保存实际进度' }));
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'fulfillment.production.observe', payload: expect.objectContaining({ productionId: prd.id }) }),
      { expectedRevision: baseRev + 1 },
    );
  });

  it('BP1-08: QuotationCostingPage upload-first sequential uploads and GarmentTrimTasks advance expectedRevision without self-409', async () => {
    const sup = mocks.state!.market.suppliers[0]!;
    const cust = mocks.state!.customers[0]!;
    mocks.state!.market.quotations.push({
      id: 'qt-bp1-cost',
      code: 'QT-BP1-001',
      customerId: cust.id,
      customerName: cust.name,
      currency: 'USD',
      status: 'Draft',
      validUntil: '2027-02-01',
      deliveryTerms: 'FOB Shanghai',
      paymentTerms: 'T/T 30 days',
      total: '1200.00',
      note: '',
      fileIds: [],
      createdAt: NOW,
      updatedAt: NOW,
      lines: [
        {
          id: 'ql-bp1-1',
          style: 'ST-BP1',
          name: '羊毛西装外套',
          specification: '100% Wool',
          qty: '100',
          unit: '件',
          price: '12.00',
          cost: '',
          amount: '1200.00',
        } as any,
      ],
    } as any);
    mocks.route = { view: 'quotations', id: 'qt-bp1-cost', section: 'costing:ql-bp1-1' };

    await renderUi(() => <QuotationCostingPage />);

    // Upload TWO files sequentially FIRST before editing any text fields (20 -> 21 -> 22)
    const costFileInput1 = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    expect(costFileInput1).toBeTruthy();
    await act(async () => {
      fireEvent.change(costFileInput1, {
        target: { files: [new File(['q1'], 'quote1.pdf', { type: 'application/pdf' })] },
      });
    });
    const costFileInput2 = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    expect(costFileInput2).toBeTruthy();
    await act(async () => {
      fireEvent.change(costFileInput2, {
        target: { files: [new File(['q2'], 'quote2.pdf', { type: 'application/pdf' })] },
      });
    });
    expect(mocks.workspace.revision).toBe(22);

    fireEvent.change(getByLabelText(document.body, '来源日期'), { target: { value: '2026-12-28' } });
    fireEvent.change(getByLabelText(document.body, '来源供应商'), { target: { value: sup.id } });
    fireEvent.change(getByLabelText(document.body, '供应商成品单价'), { target: { value: '8.50' } });
    fireEvent.change(getByLabelText(document.body, '来源交付与费用包含条件'), { target: { value: '含包装出厂价' } });
    fireEvent.change(getByLabelText(document.body, '成本来源依据'), { target: { value: '工厂正式报价单两份' } });

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '下一步' }));
    });
    fireEvent.change(getByLabelText(document.body, '目标百分比'), { target: { value: '30' } });
    fireEvent.change(getByLabelText(document.body, '人工拟报价'), { target: { value: '12.00' } });
    fireEvent.change(getByLabelText(document.body, '本次报价策略依据'), { target: { value: '对标大货毛利目标' } });

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '下一步' }));
    });
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '保存核算' }));
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'market.quotation.costing.save' }),
      { expectedRevision: 22 },
    );

    // GarmentTrimTasks
    mocks.run.mockClear();
    const baseTrimRev = mocks.workspace.revision;
    const baseDev = mocks.state!.devs[0]!;
    const dev = { ...baseDev, closure: undefined, values: { ...baseDev.values, domain: 'garment' as const } };
    await renderUi(() => <GarmentTrimTasks dev={dev} />);
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '安排辅料任务' }));
    });
    fireEvent.change(getByLabelText(document.body, '开发要求'), { target: { value: '定制牛角扣打样' } });
    fireEvent.change(getByLabelText(document.body, '供应商'), { target: { value: sup.id } });
    fireEvent.change(getByLabelText(document.body, '数量'), { target: { value: '50' } });
    fireEvent.change(getByLabelText(document.body, '单位'), { target: { value: '粒' } });
    fireEvent.change(getByLabelText(document.body, '交期'), { target: { value: '2027-01-10' } });

    const trimFileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(trimFileInput, {
        target: { files: [new File(['spec'], 'button-spec.pdf', { type: 'application/pdf' })] },
      });
    });
    expect(mocks.workspace.revision).toBe(baseTrimRev + 1);

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '保存任务' }));
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'development.trimTask.save' }),
      { expectedRevision: baseTrimRev + 1 },
    );
  });

  it('BP1-09: RisksPage enforces manageableCustomerIds and hides supplier manual risk source for row-scoped risk:write actors', async () => {
    mocks.state!.customers = [
      { id: 'cus-own', name: '本组客户Alpha', owner: '张业务', ownerId: 'u-1', currency: 'USD' } as any,
      { id: 'cus-other', name: '他组客户Beta', owner: '王他组', ownerId: 'u-9', currency: 'USD' } as any,
    ];
    mocks.state!.orders = [];
    mocks.state!.crm.opportunities = [];
    mocks.state!.market.quotations = [];
    mocks.workspace.access.manageableCustomerIds = ['cus-own'];
    mocks.perms = new Set(['risk:read', 'risk:write', 'relations:read', 'relations:write']);

    await renderUi(() => <RisksPage />);
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '手工登记' }));
    });

    const kindSelect = getByLabelText(document.body, '来源类型') as HTMLSelectElement;
    const kindValues = Array.from(kindSelect.options).map(o => o.value);
    expect(kindValues).not.toContain('supplier');

    fireEvent.change(kindSelect, { target: { value: 'customer' } });
    const custSelect = getByLabelText(document.body, '来源客户') as HTMLSelectElement;
    const custValues = Array.from(custSelect.options).map(o => o.value).filter(Boolean);
    expect(custValues).toEqual(['cus-own']);
  });

  it('BP1-10: DevCreatePage & manualLinkFields filter customers by manageableCustomerIds and platformAdminApi guards non-string error messages', async () => {
    mocks.state!.customers = [
      { id: 'cus-other', name: '他组首客', owner: '王他组', ownerId: 'u-9', currency: 'USD' } as any,
      { id: 'cus-own', name: '本组客户', owner: '张业务', ownerId: 'u-1', currency: 'USD' } as any,
    ];
    mocks.workspace.access.manageableCustomerIds = ['cus-own'];
    mocks.route = { view: 'development/new', customerId: 'cus-other' };

    await renderUi(<DevCreatePage />);
    expect(document.body.textContent).toContain('指定客户不在当前账号可管理范围内');

    const fields = manualLinkFields(mocks.state, true, false, undefined, '2026-12-30', ['cus-own']);
    const custField = fields.find(f => f.key === 'customerId')!;
    expect(custField.options?.map(o => o.value).filter(Boolean)).toEqual(['cus-own']);

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ ok: false, error: 'BAD_PAYLOAD', message: { detail: 'object-not-string' } }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as any;
    try {
      await expect(platformAdminApi.settings()).rejects.toThrow('操作未完成，请重试。');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('BP-A1 & BP-A2: RisksPage filters out-of-scope supplier/relation signals and DevCreatePage blocks reassigned draft customers & out-of-scope return route', async () => {
    mocks.state!.customers = [
      { id: 'cus-own', name: '本组客户Alpha', owner: '张业务', ownerId: 'u-1', currency: 'USD', creditLimit: 0 } as any,
      { id: 'cus-other', name: '他组客户Beta', owner: '王他组', ownerId: 'u-9', currency: 'USD', creditLimit: 100 } as any,
    ];
    mocks.state!.market.suppliers = [
      { id: 'sup-unscoped', name: '全局未认证染厂', kind: 'factory', domain: 'fabric', status: 'active', certificates: [] } as any,
    ];
    mocks.state!.market.relations = [
      {
        id: 'rel-other',
        name: '他组冻结客户组织',
        customerId: 'cus-other',
        status: 'active',
        hold: { reason: '超期冻结', actor: '财务', at: NOW },
      } as any,
    ];
    mocks.state!.orders = [];
    mocks.state!.crm.opportunities = [];
    mocks.state!.market.quotations = [];
    mocks.workspace.access.manageableCustomerIds = ['cus-own'];
    mocks.perms = new Set(['risk:read', 'risk:write', 'relations:read', 'relations:write', 'suppliers:read', 'products:write']);

    await renderUi(() => <RisksPage />);
    expect(document.body.textContent).not.toContain('全局未认证染厂');
    expect(document.body.textContent).not.toContain('他组冻结客户组织');

    // BP-A2: DevCreatePage with draft referencing reassigned customer cus-other and route.customerId=cus-other
    mocks.state!.drafts = [
      {
        id: 'drf-reassigned',
        ownerId: 'u-1',
        updatedAt: NOW,
        fileIds: [],
        values: {
          domain: 'garment',
          name: '移交客户草稿',
          initiator: 'customer',
          customer: 'cus-other',
          requestType: 'new_season',
          charged: true,
          style: 'ST-01',
          season: '2027AW',
          category: '外套',
          kind: 'new',
          fabric: '待寻样',
          color: '黑色',
          target: '15',
          sizeBase: 'M',
          goal: '头样确认',
          factories: [],
          collaborators: [],
          sampleQuantity: 1,
        } as any,
      },
    ];
    mocks.route = { view: 'development/new', id: 'drf-reassigned', customerId: 'cus-other' };
    mocks.go.mockClear();

    await renderUi(() => <DevCreatePage />);
    expect(document.body.textContent).toContain('指定客户不在当前账号可管理范围内');
    const custSelect = document.body.querySelector('select[data-ai-guide="dev-create.customer"]') as HTMLSelectElement;
    expect(custSelect.value).toBe('');
    expect(Array.from(custSelect.options).map(o => o.value).filter(Boolean)).toEqual(['cus-own']);
    expect(document.body.textContent).not.toContain('返回客户档案');
  });

  it('BP-A3 & BP-A4: ProductionIntakeEditor & QuotationCostingPage recover upload receipts advancing selfUploadSteps, and SamplesPage allows collaborating order customers', async () => {
    const prd = mocks.state!.productions[0]!;
    mocks.pending = { kind: 'upload', name: 'timeout-photo.pdf', expectedRevision: 20 };
    mocks.recover.mockImplementationOnce(async () => {
      mocks.workspace = { ...mocks.workspace, revision: 21 };
      const f = {
        id: 'file-recovered-21',
        name: 'timeout-photo.pdf',
        mime: 'application/pdf',
        mimeType: 'application/pdf',
        size: 32,
        storageKey: 'k-21',
        createdAt: NOW,
        uploadedAt: NOW,
        uploadedBy: '张业务',
      };
      mocks.state!.files = [...mocks.state!.files, f as any];
      mocks.pending = null;
      return { revision: 21, result: { fileId: 'file-recovered-21' } } as any;
    });

    await renderUi(() => <ProductionIntakeEditor productionId={prd.id} initial={false} onClose={vi.fn()} />);
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '核对原请求' }));
    });
    mocks.rerenderHook?.();

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '下一步' }));
    });
    fireEvent.change(getByLabelText(document.body, '资料来源'), { target: { value: '驻厂检验单' } });
    fireEvent.change(getByLabelText(document.body, '事实依据'), { target: { value: '大货裁剪完成' } });
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '下一步' }));
    });
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '保存实际进度' }));
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'fulfillment.production.observe',
        payload: expect.objectContaining({ fileIds: ['file-recovered-21'] }),
      }),
      { expectedRevision: 21 },
    );

    // BP-A4: SamplesPage includes customer from collaborating approved order even when manageableCustomerIds=[]
    mocks.state!.customers = [
      { id: 'cus-collab', name: '协作已批订单客户', owner: '李业务', ownerId: 'u-2', currency: 'USD' } as any,
      { id: 'cus-unrelated', name: '无关他组客户', owner: '王他组', ownerId: 'u-9', currency: 'USD' } as any,
    ];
    mocks.state!.orders = [
      {
        ...mocks.state!.orders[0]!,
        id: 'ord-collab',
        customerId: 'cus-collab',
        customer: '协作已批订单客户',
        governance: { status: 'approved' } as any,
      },
    ];
    mocks.state!.crm.opportunities = [];
    mocks.state!.market.quotations = [];
    mocks.workspace.access.manageableCustomerIds = [];
    mocks.workspace.access.teamViews = { 'team-collab': [{ kind: 'order', id: 'ord-collab' }] };
    mocks.route = { view: 'samples' };

    await renderUi(() => <SamplesPage />);
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '新建样品' }));
    });
    const linkCustSelect = getByLabelText(document.body, '关联客户') as HTMLSelectElement;
    const linkCustValues = Array.from(linkCustSelect.options).map(o => o.value).filter(Boolean);
    expect(linkCustValues).toEqual(['cus-collab']);
  });
});
