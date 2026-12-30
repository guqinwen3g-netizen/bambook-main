// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByLabelText, getByRole, getByText, queryByRole, queryByText } from '@testing-library/dom';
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
    id: 'ws-bo1',
    name: '演示公司',
    revision: 12,
    ownerId: 'u-1',
    access: {
      role: 'member',
      canManageCompany: false,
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
    if (cmd?.type === 'market.quotation.feedback.add') {
      return { revision: mocks.workspace.revision, result: { id: cmd.payload.quotationId, feedbackId: `fb-${mocks.workspace.revision}` } };
    }
    if (cmd?.type === 'customer.save') {
      return { revision: mocks.workspace.revision, result: { id: `cus-${mocks.workspace.revision}`, customerId: `cus-${mocks.workspace.revision}` } };
    }
    return { revision: mocks.workspace.revision, result: { id: `res-${mocks.workspace.revision}` } };
  }),
  uploadFile: vi.fn(async (file: File) => {
    // Simulate real workspace.tsx behavior: pending is set while upload is in-flight
    mocks.pending = { kind: 'upload', name: file.name, expectedRevision: mocks.workspace.revision };
    mocks.rerenderHook?.();
    await Promise.resolve();
    mocks.workspace = { ...mocks.workspace, revision: (mocks.workspace.revision ?? 0) + 1 };
    const f = {
      id: `file-bo1-${mocks.workspace.revision}`,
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
}));

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  const session = () => ({
    status: 'authenticated' as const,
    sessionKey: 'bo1-session',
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
    refresh: vi.fn(async () => undefined),
    recover: vi.fn(async () => undefined),
    dismissError: mocks.dismissError,
    run: mocks.run,
    readFile: vi.fn(),
    uploadFile: mocks.uploadFile,
    downloadFile: vi.fn(),
    changeMember: vi.fn(async () => undefined),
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

import { DevListPage } from './DevListPage';
import { RelationWorkbench } from './modules/RelationsPage';
import { QuotationFeedbackPage } from './modules/QuotationFeedbackPage';
import { SampleRequests } from './modules/SampleRequests';
import { TrimCatalogDetails } from './modules/TrimCatalogDetails';
import { DevStageChainCard } from './DevStageChain';
import { linkRecords, recordIndex } from '../runtime/xiaozhuRecords';

const NOW = '2026-12-30T10:00:00.000Z';

function makeDemoState(): MistState {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `bo1-s-${++seq}`,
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

describe('Wave BO1: fabric sourcing self-upload lock, relation customer mask & owner lock, quotation feedback self-upload lock, sample request customer filter, trim maker filter, xiaozhu CRM opportunity links & stage chain revocation guard', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;
  let currentElement: React.ReactElement | null = null;

  const renderUi = async (el: React.ReactElement) => {
    currentElement = el;
    await act(async () => {
      root!.render(
        <MistRoot theme="light">
          <ToastProvider>{el}</ToastProvider>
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
      id: 'ws-bo1',
      name: '演示公司',
      revision: 12,
      ownerId: 'u-1',
      access: {
        role: 'member',
        canManageCompany: false,
        canManageMembers: false,
        companyLibrary: true,
        hidden: [],
        manageableCustomerIds: undefined,
        teamViews: undefined,
      },
    };
    mocks.route = { view: 'development', section: undefined, id: undefined };
    mocks.pending = null;
    mocks.go.mockReset();
    mocks.run.mockClear();
    mocks.uploadFile.mockClear();
    mocks.rerenderHook = () => {
      if (root && currentElement) {
        root.render(
          <MistRoot theme="light">
            <ToastProvider>{currentElement}</ToastProvider>
          </MistRoot>,
        );
      }
    };
  });

  afterEach(async () => {
    mocks.rerenderHook = null;
    currentElement = null;
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    host.remove();
    document.body.innerHTML = '';
  });

  it('BO1-01: DevListPage fabric sourcing answer upload advances expectedRevision without self-409 while preserving true concurrent-write detection', async () => {
    mocks.state!.fabrics = [
      {
        id: 'fab-bo1-1',
        code: 'SRC-2026-099',
        name: '高支精纺羊毛斜纹',
        sub: '待寻样答复',
        request: '克重 260g/m2，藏青色',
        owner: '张业务',
        ownerId: 'u-1',
        due: '2027-01-15',
        state: '寻样中',
        tone: 'accent',
        answer: '',
        fileIds: [],
        candidates: [],
      } as any,
    ];
    mocks.route = { view: 'development', section: 'sourcing' };
    await renderUi(<DevListPage />);

    // Open fabric dialog at revision 12
    await act(async () => {
      fireEvent.click(getByText(host, '高支精纺羊毛斜纹'));
    });

    const dialog = getByRole(document.body, 'dialog', { name: '面料寻样详情' });
    const fileInput = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    // Upload 1 answer attachment -> bumps revision 12 -> 13
    await act(async () => {
      fireEvent.change(fileInput, {
        target: { files: [new File(['swatch'], 'swatch.pdf', { type: 'application/pdf' })] },
      });
    });
    await renderUi(<DevListPage />);
    expect(mocks.workspace.revision).toBe(13);

    const answerInput = getByLabelText(document.body, '寻样答复');
    await act(async () => {
      fireEvent.change(answerInput, { target: { value: '已找到江阴精纺厂现货米样' } });
    });

    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '保存寻样答复' }));
    });
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'fabric.answer',
        payload: expect.objectContaining({ id: 'fab-bo1-1', fileIds: ['file-bo1-13'] }),
      }),
      { expectedRevision: 13 },
    );

    // Re-open dialog at revision 14, upload 1 file (14 -> 15), then simulate external concurrent write (15 -> 16)
    mocks.run.mockClear();
    await renderUi(<DevListPage />);
    await act(async () => {
      fireEvent.click(getByText(host, '高支精纺羊毛斜纹'));
    });
    const dialog2 = getByRole(document.body, 'dialog', { name: '面料寻样详情' });
    const fileInput2 = dialog2.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(fileInput2, {
        target: { files: [new File(['swatch2'], 'swatch2.pdf', { type: 'application/pdf' })] },
      });
    });
    // Concurrent external write bumps workspace revision from 15 to 16
    mocks.workspace = { ...mocks.workspace, revision: 16 };
    await renderUi(<DevListPage />);

    await act(async () => {
      fireEvent.change(getByLabelText(document.body, '寻样答复'), { target: { value: '并发写入核验' } });
    });
    await act(async () => {
      fireEvent.click(getByRole(document.body, 'button', { name: '保存寻样答复' }));
    });
    // Falls back to dialog-open revision (14) so server detects concurrent edit!
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'fabric.answer' }),
      { expectedRevision: 14 },
    );
  });

  it('BO1-02: RelationWorkbench blocks relations:admin from bypassing manageableCustomerIds on out-of-scope customer relations', async () => {
    mocks.perms = new Set(['relations:read', 'relations:write', 'relations:admin', 'customers:read', 'customers:write', 'customers:handover', 'suppliers:read', 'suppliers:write']);
    mocks.workspace.access.manageableCustomerIds = ['cus-own'];
    mocks.state!.customers = [
      { id: 'cus-own', code: 'CUS-OWN', name: '自有客户A', currency: 'USD', creditLimit: 0, owner: '张业务', ownerId: 'u-1' } as any,
      { id: 'cus-other', code: 'CUS-OTH', name: '跨组客户B', currency: 'USD', creditLimit: 0, owner: '李经理', ownerId: 'u-2' } as any,
    ];
    mocks.state!.market.relations = [
      { id: 'rel-other', name: '跨组客户B', category: 'Customer', customerId: 'cus-other', supplierId: '', country: 'US', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
    ];
    mocks.route = { view: 'relations', id: 'rel-other' };

    await renderUi(<RelationWorkbench attachments={() => null} history={() => null} />);

    expect(queryByRole(document.body, 'button', { name: '编辑资料' })).toBeNull();
    expect(queryByRole(document.body, 'button', { name: '冻结往来' })).toBeNull();
    expect(queryByRole(document.body, 'button', { name: '关联供应商身份' })).toBeNull();
    expect(queryByRole(document.body, 'button', { name: '在手业务交接' })).toBeNull();
  });

  it('BO1-03: RelationWorkbench Customer creation locks ownerId to current user when lacking relations:admin', async () => {
    mocks.perms = new Set(['relations:read', 'relations:write', 'customers:read', 'customers:write']);
    mocks.route = { view: 'relations' };

    await renderUi(<RelationWorkbench attachments={() => null} history={() => null} />);

    await act(async () => {
      fireEvent.click(getByRole(host, 'button', { name: '建立关系档案' }));
    });

    const catSelect = getByLabelText(document.body, '关系类别') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(catSelect, { target: { value: 'Customer' } });
    });

    const ownerSelect = getByLabelText(document.body, '客户经理') as HTMLSelectElement;
    expect(ownerSelect.disabled).toBe(true);
    const optionValues = Array.from(ownerSelect.options).map(o => o.value).filter(Boolean);
    expect(optionValues).toEqual(['u-1']);
  });

  it('BO1-04: QuotationFeedbackPage preserves base revision across transient upload pending and multiple sequential self-uploads without self-409', async () => {
    const q = mocks.state!.market.quotations[0];
    q.status = 'Sent';
    q.delivery = { sentOn: '2026-12-28', channel: '邮件', recipient: 'buyer@demo.local', evidence: '已发邮件', fileIds: [], recordedAt: NOW, recordedBy: '张业务' } as any;
    mocks.route = { view: 'quotations', id: q.id, section: 'feedback-new' };

    await renderUi(<QuotationFeedbackPage />);

    // Upload 2 files sequentially BEFORE typing any text (revision 12 -> 13 -> 14, with pending toggling during flight!)
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    await act(async () => {
      fireEvent.change(fileInput, {
        target: { files: [new File(['mail-1'], 'reply1.pdf', { type: 'application/pdf' })] },
      });
    });
    await renderUi(<QuotationFeedbackPage />);
    expect(mocks.workspace.revision).toBe(13);

    const fileInputAfterFirst = host.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(fileInputAfterFirst, {
        target: { files: [new File(['mail-2'], 'reply2.pdf', { type: 'application/pdf' })] },
      });
    });
    await renderUi(<QuotationFeedbackPage />);
    expect(mocks.workspace.revision).toBe(14);

    // Fill Step 0
    await act(async () => {
      fireEvent.change(getByLabelText(host, '反馈类型'), { target: { value: 'considering' } });
      fireEvent.change(getByLabelText(host, '反馈发生日期'), { target: { value: '2026-12-29' } });
      fireEvent.change(getByLabelText(host, '反馈渠道'), { target: { value: '邮件' } });
      fireEvent.change(getByLabelText(host, '反馈人及身份'), { target: { value: '买手总监 Anna' } });
      fireEvent.change(getByLabelText(host, '反馈事实与来源'), { target: { value: '客户邮件回复内部评审中，下周确认' } });
    });
    await act(async () => {
      fireEvent.click(getByRole(host, 'button', { name: '下一步' }));
    });

    // Fill Step 1
    await act(async () => {
      fireEvent.change(getByLabelText(host, '原因来源'), { target: { value: 'unknown' } });
      fireEvent.change(getByLabelText(host, '原因说明与已知范围'), { target: { value: '客户内部买手会尚未结束' } });
      fireEvent.change(getByLabelText(host, '下一步动作'), { target: { value: '下周二邮件跟进买手会结论' } });
    });
    await act(async () => {
      fireEvent.click(getByRole(host, 'button', { name: '下一步' }));
    });

    // Step 2: Submit
    await act(async () => {
      fireEvent.click(getByRole(host, 'button', { name: '确认追加反馈' }));
    });

    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'market.quotation.feedback.add',
        payload: expect.objectContaining({
          quotationId: q.id,
          input: expect.objectContaining({ fileIds: ['file-bo1-13', 'file-bo1-14'] }),
        }),
      }),
      { expectedRevision: 14 },
    );
  });

  it('BO1-05: SampleRequests filters customer picker by manageableCustomerIds union approved orders/quotations/opportunities and sanitizes unauthorized route.customerId', async () => {
    mocks.workspace.access.manageableCustomerIds = ['cus-own'];
    mocks.workspace.access.teamViews = { 'team-collab': [{ kind: 'order', id: 'ord-col' }] };
    mocks.state!.customers = [
      { id: 'cus-own', code: 'CUS-OWN', name: '本人负责客户', currency: 'USD', creditLimit: 0, owner: '张业务', ownerId: 'u-1' } as any,
      { id: 'cus-collab', code: 'CUS-COL', name: '可见订单协作客户', currency: 'USD', creditLimit: 0, owner: '李经理', ownerId: 'u-2' } as any,
      { id: 'cus-draft-quote', code: 'CUS-DRQ', name: '仅草稿报价客户', currency: 'USD', creditLimit: 0, owner: '李经理', ownerId: 'u-2' } as any,
      { id: 'cus-stranger', code: 'CUS-STR', name: '无权限外部客户', currency: 'USD', creditLimit: 0, owner: '李经理', ownerId: 'u-2' } as any,
    ];
    mocks.state!.orders = [
      { id: 'ord-col', code: 'SO-COL-1', customerId: 'cus-collab', customer: '可见订单协作客户', type: 'garment', currency: 'USD', amount: 1000, createdAt: NOW, due: '2027-02-01', progress: 0, state: '执行中', tone: 'accent', owner: '李经理', ownerId: 'u-2', governance: { status: 'approved', contract: { kind: 'customer' } } } as any,
    ];
    mocks.state!.market.quotations = [
      { id: 'q-draft', code: 'QT-DR-1', customerId: 'cus-draft-quote', customerName: '仅草稿报价客户', status: 'Draft', lines: [] } as any,
    ];
    mocks.state!.crm.opportunities = [];
    mocks.state!.market.relations = [];
    mocks.route = { view: 'samples', section: 'requests', customerId: 'cus-stranger' };

    await renderUi(<SampleRequests />);

    const createBtn = queryByRole(host, 'button', { name: /新建索样/ }) || getByText(host, /新建索样/);
    await act(async () => {
      fireEvent.click(createBtn);
    });

    const customerSelect = getByLabelText(document.body, '客户') as HTMLSelectElement;
    expect(customerSelect.value).toBe('');
    const labels = Array.from(customerSelect.options).map(o => o.textContent);
    expect(labels).toContain('本人负责客户');
    expect(labels).toContain('可见订单协作客户');
    expect(labels).not.toContain('仅草稿报价客户');
    expect(labels).not.toContain('无权限外部客户');
  });

  it('BO1-06: TrimCatalogDetails excludes out-of-scope dual-identity relations and hides supplier makers & supplierInformation without suppliers:read', async () => {
    mocks.perms = new Set(['products:read', 'products:write', 'relations:read']);
    mocks.workspace.access.manageableCustomerIds = ['cus-own'];
    mocks.state!.market.relations = [
      { id: 'rel-pure-sup', name: '纯供应商纽扣厂', category: 'Supplier', customerId: '', supplierId: 'sup-1', country: 'CN', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
      { id: 'rel-partner', name: '合规协作工作室', category: 'Partner', customerId: '', supplierId: '', country: 'CN', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
      { id: 'rel-own-dual', name: '本组客供一体厂', category: 'Customer', customerId: 'cus-own', supplierId: 'sup-2', country: 'CN', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
      { id: 'rel-other-dual', name: '跨组客供一体厂', category: 'Customer', customerId: 'cus-other', supplierId: 'sup-3', country: 'CN', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any,
    ];
    const trimProduct: any = {
      id: 'prd-trim-bo1',
      sku: 'TRM-01',
      name: '牛角扣',
      category: 'trimming',
      status: 'active',
      trimProfile: { category: 'other', parameters: { customName: '天然牛角' } },
    };

    await renderUi(<TrimCatalogDetails product={trimProduct} />);

    await act(async () => {
      fireEvent.click(getByRole(host, 'button', { name: '编辑辅料资料' }));
    });

    const makerSelect = getByLabelText(document.body, '生产厂家') as HTMLSelectElement;
    const labels = Array.from(makerSelect.options).map(o => o.textContent);
    expect(labels).toContain('合规协作工作室');
    expect(labels).not.toContain('纯供应商纽扣厂');
    expect(labels).not.toContain('本组客供一体厂');
    expect(labels).not.toContain('跨组客供一体厂');
    expect(queryByText(document.body, '供应信息')).toBeNull();
  });

  it('BO1-07: xiaozhuRecords links CRM opportunities to their parent customerId with opportunities section and skips orphan entries', () => {
    const idx = recordIndex({
      customers: [{ id: 'cus-88', code: 'CUS-88', name: 'Nordic Atelier' }],
      crm: {
        opportunities: [
          { id: 'opp-88', customerId: 'cus-88', code: 'OPP-2026-88', title: '北欧秋冬羊毛大衣企划' },
          { id: 'opp-orphan', customerId: '', code: 'OPP-ORPHAN', title: '无客户孤立商机' },
        ],
      },
    } as any);

    expect(idx.find(r => r.text === 'OPP-2026-88')).toEqual({
      text: 'OPP-2026-88',
      view: 'crm',
      id: 'cus-88',
      section: 'opportunities',
    });
    expect(idx.find(r => r.text === '北欧秋冬羊毛大衣企划')).toEqual({
      text: '北欧秋冬羊毛大衣企划',
      view: 'crm',
      id: 'cus-88',
      section: 'opportunities',
    });
    expect(idx.find(r => r.text === 'OPP-ORPHAN')).toBeUndefined();
    expect(linkRecords('请跟进 OPP-2026-88', idx)).toContain('bambook://r/');
  });

  it('BO1-08: DevStageChainCard disables inputs and auto-closes open handover form when canWrite is revoked', async () => {
    const version: any = {
      id: 'ver-stage-1',
      label: 'V1',
      stages: [
        { index: 0, process: '纺纱', factoryId: 'sup-1', factory: '一厂', completedAt: NOW },
        { index: 1, process: '织造', factoryId: 'sup-2', factory: '二厂' },
      ],
      stageHandovers: [],
    };
    const onHandover = vi.fn(async () => undefined);

    await renderUi(
      <DevStageChainCard
        version={version}
        today="2026-12-30"
        canWrite={true}
        busy={false}
        onHandover={onHandover}
      />,
    );

    await act(async () => {
      fireEvent.click(getByRole(host, 'button', { name: /登记 一厂 交接/ }));
    });
    const qtyInput = getByLabelText(host, '交接数量') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(qtyInput, { target: { value: '25' } });
    });
    expect(queryByText(host, '保存交接')).toBeTruthy();

    // Revoke canWrite -> form must auto-close cleanly
    await renderUi(
      <DevStageChainCard
        version={version}
        today="2026-12-30"
        canWrite={false}
        busy={false}
        onHandover={onHandover}
      />,
    );
    expect(queryByText(host, '保存交接')).toBeNull();
  });
});
