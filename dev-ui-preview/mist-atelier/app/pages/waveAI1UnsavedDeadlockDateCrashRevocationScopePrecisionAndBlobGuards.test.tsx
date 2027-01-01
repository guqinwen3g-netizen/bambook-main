// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { View } from '../../../../types';
import { Nav, type Route } from '../nav';
import { flushPendingDownloadBlobs } from '../runtime/exportRequests';
import { usePdfPreviewPrint } from '../runtime/pdfPreviewPrint';

const env = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-ai1', revision: 1, ownerId: 'user-ai1', access: { companyLibrary: true, hidden: [] } } as any,
  loading: false,
  saving: false,
  pending: null as any,
  pendingCreate: null as any,
  error: '',
  dailyBrief: null as any,
  agentTaskNotices: null as any,
  commandRecovery: null as any,
  run: vi.fn(),
  refresh: vi.fn(),
  recover: vi.fn(),
  dismissError: vi.fn(),
  uploadFile: vi.fn(),
  downloadFile: vi.fn(),
  readFile: vi.fn(),
  fileUrl: vi.fn(() => ''),
  user: { id: 'user-ai1', displayName: 'AI1 Tester' },
  sessionKey: 'ai1-session',
  localMode: false,
  platformOperator: false,
  permissions: new Set<string>(),
  deniedViews: new Set<View>(),
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => env,
  useOptionalMistWorkspace: () => env,
  mistApiRequest: vi.fn(),
}));
vi.mock('../runtime/auth', () => {
  const session = () => ({
    user: env.user,
    sessionKey: env.sessionKey,
    localMode: env.localMode,
    platformOperator: env.platformOperator,
    hasPermission: (p: string) => env.permissions.has(p),
    hasRole: () => false,
    canAccessView: (view: View) => !env.deniedViews.has(view),
  });
  return { useMistSession: session, useOptionalMistSession: session };
});
vi.mock('../runtime/reviews', () => ({ useOptionalMistReviews: () => null }));

import { DevDetailPage } from './DevDetailPage';
import { InlineDevelopmentFactoryDialog } from './DevCreatePage';
import { CustomerPage } from './CustomerPage';
import { CustomerMailPanel } from './CustomerRelations';
import { CustomerList } from './CustomerList';
import { OrderActualCostPanel } from './modules/OrderActualCostPanel';
import { factoryDueFor } from './modules/ProcurementPage';
import { ShipmentsPage } from './modules/ShipmentsPage';
import { GarmentTrimTasks } from './GarmentTrimTasks';
import { NewRoundDialog } from './DevRounds';
import { HomePage } from './HomePage';
import { OrderCreatePage } from './OrderCreatePage';
import { SettingsPage } from './SettingsPage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let ctx: MistContext;
const go = vi.fn();
const openAI = vi.fn();

const setVal = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

function GuardHarness({
  route,
  onReady,
  children,
}: {
  route: Route;
  onReady: (guardNavigate: (action: () => void) => void) => void;
  children: React.ReactNode;
}) {
  const navCtrl = usePageNavigationController();
  React.useEffect(() => {
    onReady(navCtrl.attempt);
  }, [navCtrl.attempt, onReady]);
  return (
    <MistRoot>
      <ToastProvider>
        <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI } as any}>
          <PageNavigationGuardContext.Provider value={navCtrl.register}>
            {children}
          </PageNavigationGuardContext.Provider>
        </Nav.Provider>
      </ToastProvider>
    </MistRoot>
  );
}

beforeEach(() => {
  setInterfaceLanguage('zh-CN');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  let seq = 1;
  ctx = { id: (p = 'id') => `${p}-${seq++}`, now: '2026-10-15T10:00:00Z', actorName: 'AI1 Tester', actorId: 'user-ai1' };
  env.state = createMistState(ctx);
  env.workspace = { id: 'ws-ai1', revision: 1, ownerId: 'user-ai1', access: { companyLibrary: true, hidden: [] } };
  env.loading = false;
  env.saving = false;
  env.pending = null;
  env.pendingCreate = null;
  env.error = '';
  env.dailyBrief = null;
  env.agentTaskNotices = null;
  env.commandRecovery = null;
  env.localMode = false;
  env.platformOperator = false;
  env.permissions = new Set<string>();
  env.deniedViews = new Set<View>();
  env.run.mockReset().mockResolvedValue({ revision: 2, result: { id: 'sup-new' } });
  env.refresh.mockReset().mockResolvedValue(undefined);
  env.recover.mockReset().mockResolvedValue(undefined);
  env.dismissError.mockReset();
  env.uploadFile.mockReset();
  env.downloadFile.mockReset();
  env.readFile.mockReset();
  go.mockReset();
  openAI.mockReset();
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  flushPendingDownloadBlobs();
  vi.restoreAllMocks();
});

describe('Wave AI1 FE guards: unsaved deadlocks, calendar dates, revocation, view gates, precision & blob cleanup', () => {
  it('AI1-01 + AI1-12: DevDetailPage releases dialog unsaved guard when dev disappears and gates CRM back link', async () => {
    const state = env.state!;
    env.permissions = new Set(['products:read', 'products:write']);
    env.deniedViews = new Set([View.CRM]);
    state.devs.push({
      id: 'dev-ai1',
      code: 'DEV-AI1',
      name: 'Merino Coat',
      customer: 'Harbor Co',
      customerId: 'cust-1',
      style: 'ST-01',
      fabric: 'Wool',
      owner: 'AI1 Tester',
      ownerId: 'user-ai1',
      due: '2026-11-20',
      goal: 'Initial goal',
      stage: 1,
      state: '打样中',
      tone: 'accent',
      img: 'coat',
      fileIds: [],
      versionIds: ['ver-ai1'],
      currentVersionId: 'ver-ai1',
      values: {
        initiator: 'customer',
        name: 'Merino Coat',
        customer: 'cust-1',
        style: 'ST-01',
        season: 'AW26',
        category: '大衣',
        fabric: 'Wool',
        color: 'Grey',
        target: '40',
        factories: [],
        due: '2026-11-20',
        kind: 'new',
        goal: 'Initial goal',
        sizeBase: 'M',
        collaborators: [],
        sampleQuantity: 2,
      },
    } as any);
    state.versions.push({
      id: 'ver-ai1',
      devId: 'dev-ai1',
      label: 'V1A',
      factoryId: 'sup-1',
      factory: 'Atelier Mill',
      sample: '',
      sampleQuantity: 2,
      size: 'M',
      fabric: 'Wool',
      fileIds: [],
      confirmations: [],
    } as any);

    let guardNav!: (fn: () => void) => void;
    const route: Route = { view: 'development/detail', id: 'dev-ai1', customerId: 'cust-1' };
    await act(async () => {
      root.render(<GuardHarness route={route} onReady={fn => { guardNav = fn; }}><DevDetailPage /></GuardHarness>);
    });

    // AI1-12: CRM is denied, so BackLink shows 开发与寻样 and does not navigate to crm.
    const backBtn = getByRole(host, 'button', { name: /开发与寻样/ });
    expect(queryByRole(host, 'button', { name: /返回客户档案/ })).toBeNull();
    await act(async () => { backBtn.click(); });
    expect(go).toHaveBeenCalledWith('development', undefined, { section: 'garment' });

    // Open 编辑开发计划 and dirty the goal textarea so dialogDirty is true.
    await act(async () => { getByRole(host, 'button', { name: '更多' }).click(); });
    await act(async () => { getByRole(host, 'button', { name: '编辑开发计划' }).click(); });
    const goalArea = host.querySelector('textarea') as HTMLTextAreaElement;
    await setVal(goalArea, 'Updated unsaved goal');

    // Now dev vanishes from state -> component early-returns before {unsaved.dialog}.
    env.state = { ...state, devs: [] };
    await act(async () => {
      root.render(<GuardHarness route={route} onReady={fn => { guardNav = fn; }}><DevDetailPage /></GuardHarness>);
    });

    const proceeded = vi.fn();
    await act(async () => { guardNav(proceeded); });
    expect(proceeded).toHaveBeenCalledTimes(1);
  });

  it('AI1-02 + AI1-12 + AI1-14: CustomerPage exact currency totals, calendar back gate, and unsaved release when customer disappears', async () => {
    const state = env.state!;
    env.localMode = true;
    env.permissions = new Set(['relations:read', 'relations:write', 'relations:admin']);
    env.deniedViews = new Set([View.Calendar]);
    const year = new Date().getUTCFullYear();
    state.customers.push({
      id: 'cust-ai1',
      code: 'C-AI1',
      name: 'Fjord Retail',
      country: 'SE',
      city: 'Stockholm',
      industry: 'Apparel',
      owner: 'AI1 Tester',
      ownerId: 'user-ai1',
      grade: 'A',
      currency: 'USD',
      terms: 'TT 30',
      incoterm: 'FOB Shanghai',
      categories: 'Coat',
      creditLimit: 50000,
      since: '2024-01-01',
    });
    state.orders.push(
      { id: 'o-1', code: 'SO-1', customerId: 'cust-ai1', customer: 'Fjord Retail', type: 'garment', season: 'AW26', currency: 'USD', amount: 1.005, due: `${year}-12-01`, owner: 'AI1 Tester', ownerId: 'user-ai1', state: '生产中', tone: 'accent', progress: 10, createdAt: `${year}-05-10T08:00:00Z` } as any,
      { id: 'o-2', code: 'SO-2', customerId: 'cust-ai1', customer: 'Fjord Retail', type: 'garment', season: 'AW26', currency: 'USD', amount: Number.NaN, due: `${year}-12-01`, owner: 'AI1 Tester', ownerId: 'user-ai1', state: '生产中', tone: 'accent', progress: 10, createdAt: `${year}-05-11T08:00:00Z` } as any,
    );

    let guardNav!: (fn: () => void) => void;
    const route: Route = {
      view: 'crm',
      id: 'cust-ai1',
      customerId: 'cust-ai1',
      sourcePosition: { view: 'calendar', scope: 'ai1-session:ws-ai1' } as any,
    };
    await act(async () => {
      root.render(<GuardHarness route={route} onReady={fn => { guardNav = fn; }}><CustomerPage /></GuardHarness>);
    });

    // AI1-14: exact decimal minor rounds 1.005 -> 1.01 and skips NaN.
    expect(host.textContent).toContain('1.01');
    expect(host.textContent).not.toContain('NaN');
    // AI1-12: View.Calendar denied -> does not render 返回日历.
    expect(queryByRole(host, 'button', { name: '返回日历' })).toBeNull();
    expect(getByRole(host, 'button', { name: '客户列表' })).toBeTruthy();

    // AI1-02: Open 编辑客户资料, dirty name, then remove customer -> guard must release cleanly.
    await act(async () => { getByRole(host, 'button', { name: '编辑客户资料' }).click(); });
    const nameInput = host.querySelector('input[value="Fjord Retail"]') as HTMLInputElement;
    await setVal(nameInput, 'Fjord Retail Renamed');

    env.state = { ...state, customers: [] };
    await act(async () => {
      root.render(<GuardHarness route={route} onReady={fn => { guardNav = fn; }}><CustomerPage /></GuardHarness>);
    });
    const proceeded = vi.fn();
    await act(async () => { guardNav(proceeded); });
    expect(proceeded).toHaveBeenCalledTimes(1);
  });

  it('AI1-03: OrderActualCostPanel releases void unsaved guard when cost basis turns null', async () => {
    const state = env.state!;
    state.orders.push({
      id: 'ord-cost',
      code: 'SO-COST',
      customerId: 'c1',
      customer: 'Buyer A',
      type: 'fabric',
      season: 'AW26',
      currency: 'USD',
      amount: 1000,
      due: '2026-12-01',
      owner: 'AI1 Tester',
      ownerId: 'user-ai1',
      state: '生产中',
      tone: 'accent',
      progress: 50,
      createdAt: '2026-10-01T00:00:00Z',
      governance: { status: 'approved', contract: { kind: 'external' } },
    } as any);
    (state as any).orderCosts = {
      expenses: [
        {
          id: 'exp-1',
          code: 'EXP-1',
          category: 'freight',
          vendor: 'Port Logistics',
          ref: 'REF-1',
          date: '2026-10-10',
          currency: 'USD',
          amount: 200,
          note: '',
          scope: 'orders',
          basis: 'equal',
          shares: [{ orderId: 'ord-cost', orderCode: 'SO-COST', amount: 200 }],
          createdAt: '2026-10-10T00:00:00Z',
          createdBy: 'AI1 Tester',
        },
      ],
    };

    let guardNav!: (fn: () => void) => void;
    const renderPanel = (basis: any) =>
      root.render(
        <GuardHarness route={{ view: 'reports' }} onReady={fn => { guardNav = fn; }}>
          <OrderActualCostPanel
            state={state}
            asOf="2026-10-15"
            canWrite
            busy={false}
            run={env.run}
            materialCostBasis={basis}
            claimCostBasis={[]}
            initialOrderId="ord-cost"
          />
        </GuardHarness>,
      );

    await act(async () => { renderPanel([]); });
    await act(async () => { getByRole(host, 'button', { name: '作废此条 EXP-1' }).click(); });
    const reasonInput = getByRole(host, 'textbox', { name: '作废原因' }) as HTMLInputElement;
    await setVal(reasonInput, 'Duplicate entry');

    // Basis becomes null -> early-return before {voidUnsaved.dialog}.
    await act(async () => { renderPanel(null); });
    const proceeded = vi.fn();
    await act(async () => { guardNav(proceeded); });
    expect(proceeded).toHaveBeenCalledTimes(1);
  });

  it('AI1-04: factoryDueFor never throws RangeError on invalid calendar dates', () => {
    expect(factoryDueFor('2026-13-45', '2026-10-15')).toBe('2026-10-15');
    expect(factoryDueFor('2026-02-30', '2026-10-15')).toBe('2026-10-15');
    expect(factoryDueFor('2026-11-25', '2026-10-15')).toBe('2026-11-15');
    expect(factoryDueFor('2026-10-18', '2026-10-15')).toBe('2026-10-15');
  });

  it('AI1-05: ShipmentsPage ShipmentEditor releases unsaved guard when orders:write is revoked (preserving W109 in-place denial)', async () => {
    env.permissions = new Set(['shipments:read', 'orders:write']);
    let guardNav!: (fn: () => void) => void;
    const renderShipments = () =>
      root.render(
        <GuardHarness route={{ view: 'shipments' }} onReady={fn => { guardNav = fn; }}>
          <ShipmentsPage />
        </GuardHarness>,
      );

    await act(async () => { renderShipments(); });
    await act(async () => { getByRole(host, 'button', { name: '新建出运' }).click(); });
    expect(host.textContent).toContain('来源与数量');
    const qtyInput = host.querySelector('input[type="number"]') as HTMLInputElement;
    if (qtyInput) await setVal(qtyInput, '99');

    // Revoke orders:write while not saving -> ShipmentEditor releases unsaved navigation guard immediately.
    env.permissions = new Set(['shipments:read']);
    await act(async () => { renderShipments(); });
    const proceeded = vi.fn();
    await act(async () => { guardNav(proceeded); });
    expect(proceeded).toHaveBeenCalledTimes(1);
  });

  it('AI1-06: InlineDevelopmentFactoryDialog keeps in-flight save alive on revocation and auto-closes when idle', async () => {
    env.permissions = new Set(['suppliers:write']);
    const onClose = vi.fn();
    const onCreated = vi.fn();
    let resolveSave!: (value: any) => void;
    env.run.mockImplementationOnce(() => new Promise(res => { resolveSave = res; }));

    const renderDlg = (open: boolean) =>
      root.render(
        <GuardHarness route={{ view: 'development/new' }} onReady={() => {}}>
          <InlineDevelopmentFactoryDialog open={open} onClose={onClose} onCreated={onCreated} domain="garment" />
        </GuardHarness>,
      );

    await act(async () => { renderDlg(true); });
    await setVal(getByRole(host, 'textbox', { name: '供应商编码' }) as HTMLInputElement, 'FAC-01');
    await setVal(getByRole(host, 'textbox', { name: '供应商名称' }) as HTMLInputElement, 'Alpha Garment');
    await setVal(getByRole(host, 'textbox', { name: '实际制作能力' }) as HTMLInputElement, '大衣缝制');

    // Start in-flight save, then revoke suppliers:write mid-flight.
    await act(async () => { getByRole(host, 'button', { name: '保存并选择' }).click(); });
    env.permissions = new Set();
    await act(async () => { renderDlg(true); });
    expect(onClose).not.toHaveBeenCalled();

    // Finish in-flight save -> calls onCreated and onClose.
    await act(async () => { resolveSave({ revision: 2, result: { id: 'sup-alpha' } }); });
    expect(onCreated).toHaveBeenCalledWith('Alpha Garment', 'sup-alpha');
    expect(onClose).toHaveBeenCalledTimes(1);

    // Idle revocation closes immediately.
    onClose.mockClear();
    env.permissions = new Set(['suppliers:write']);
    await act(async () => { renderDlg(false); });
    await act(async () => { renderDlg(true); });
    env.permissions = new Set();
    await act(async () => { renderDlg(true); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('AI1-08: GarmentTrimTasks gates catalog product link on View.Products and keeps in-flight editor mounted', async () => {
    const state = env.state!;
    env.permissions = new Set(['products:write', 'suppliers:read']);
    env.deniedViews = new Set([View.Products]);
    state.market.products.push({ id: 'prod-trim', sku: 'TR-01', name: 'Horn Button', category: 'trimming', status: 'active' } as any);
    state.market.suppliers.push({ id: 'sup-trim', code: 'ST', name: 'Trim Mill', type: '辅料', capabilities: '纽扣', status: 'active' } as any);

    const devWithTask = {
      id: 'dev-trim',
      code: 'DEV-T1',
      name: 'Jacket',
      values: { domain: 'garment' },
      trimTasks: [
        {
          id: 'tt-1',
          code: 'TT-1',
          requirements: '20mm matte',
          supplierId: 'sup-trim',
          supplierName: 'Trim Mill',
          contact: 'Pat',
          quantity: '100',
          unit: '颗',
          dueDate: '2026-11-01',
          fileIds: [],
          notices: [],
          confirmed: { name: 'Horn Button', specification: '20mm', color: 'Brown', by: 'AI1 Tester', at: '2026-10-12T00:00:00Z', fileIds: [] },
          catalogProductId: 'prod-trim',
        },
      ],
    } as any;

    await act(async () => {
      root.render(<GuardHarness route={{ view: 'development/detail', id: 'dev-trim' }} onReady={() => {}}><GarmentTrimTasks dev={devWithTask} /></GuardHarness>);
    });
    expect(host.textContent).toContain('TR-01 · Horn Button');
    expect(queryByRole(host, 'button', { name: /TR-01 · Horn Button/ })).toBeNull();

    // With 0 tasks, open 安排辅料任务, mark saving=true, revoke suppliers:read -> dialog stays mounted!
    const devEmpty = { id: 'dev-empty', code: 'DEV-E', name: 'Empty', values: { domain: 'garment' }, trimTasks: [] } as any;
    await act(async () => {
      root.render(<GuardHarness route={{ view: 'development/detail', id: 'dev-empty' }} onReady={() => {}}><GarmentTrimTasks dev={devEmpty} /></GuardHarness>);
    });
    await act(async () => { getByRole(host, 'button', { name: '安排辅料任务' }).click(); });
    expect(getByRole(host, 'dialog')).toBeTruthy();

    env.saving = true;
    env.permissions = new Set(['products:write']);
    await act(async () => {
      root.render(<GuardHarness route={{ view: 'development/detail', id: 'dev-empty' }} onReady={() => {}}><GarmentTrimTasks dev={devEmpty} /></GuardHarness>);
    });
    expect(getByRole(host, 'dialog')).toBeTruthy();
  });

  it('AI1-09: NewRoundDialog ignores stale upload completions after close/reopen and handles rejections safely', async () => {
    const state = env.state!;
    const dev = {
      id: 'dev-rnd',
      code: 'DEV-R',
      name: 'Coat',
      due: '2026-11-30',
      versionIds: ['v1'],
      values: { domain: 'garment', factories: [] },
    } as any;
    state.versions.push({ id: 'v1', devId: 'dev-rnd', label: 'V1A', factoryId: 'f1', factory: 'Factory A', fileIds: [], confirmations: [] } as any);
    state.files.push({ id: 'f-stale', name: 'stale.pdf', size: 100, mime: 'application/pdf', at: '2026-10-15T00:00:00Z' } as any);

    let resolveUpload!: (ids: string[]) => void;
    const onUpload = vi.fn(() => new Promise<string[]>(res => { resolveUpload = res; }));
    const renderRnd = (open: boolean) =>
      root.render(
        <GuardHarness route={{ view: 'development/detail', id: 'dev-rnd' }} onReady={() => {}}>
          <NewRoundDialog
            open={open}
            initial={{ resampleFromVersionId: 'v1', requirements: 'Fix collar' }}
            state={state}
            dev={dev}
            busy={false}
            failure=""
            factoryOptions={[]}
            onClose={vi.fn()}
            onAddFactory={vi.fn()}
            onSubmit={vi.fn()}
            onUpload={onUpload}
          />
        </GuardHarness>,
      );

    await act(async () => { renderRnd(true); });
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    const mockFile = new File(['abc'], 'stale.pdf', { type: 'application/pdf' });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [mockFile] } });
    });
    expect(onUpload).toHaveBeenCalledTimes(1);

    // Close and reopen before upload settles.
    await act(async () => { renderRnd(false); });
    await act(async () => { renderRnd(true); });
    await act(async () => { resolveUpload(['f-stale']); });
    expect(host.textContent).not.toContain('stale.pdf');
  });

  it('AI1-10: CustomerMailPanel and OpportunityBoard tolerate malformed fields and use exact decimal sums', async () => {
    env.permissions.add('emails:read');
    env.permissions.add('relations:read');
    env.permissions.add('crm:read');
    const state = env.state!;
    const customer = { id: 'cust-m', code: 'CM', name: 'Harbor Co', currency: 'USD' } as any;
    state.customers.push(customer);
    state.email = {
      accounts: [{ id: 'acc-1', address: 'team@example.com' }] as any,
      messages: [
        { id: 'm-1', folder: 'inbox', subject: 'Malformed Mail', links: undefined, from: undefined, to: undefined, at: undefined } as any,
        { id: 'm-2', folder: 'inbox', subject: 'Linked Mail', links: [{ kind: 'customer', id: 'cust-m' }], from: { address: 'buyer@example.com' }, to: [], at: '2026-10-15T09:00:00Z' } as any,
      ],
    } as any;
    state.crm = {
      followUps: [],
      opportunities: [
        { id: 'opp-1', customerId: 'cust-m', title: 'Opp 1', stage: 'intent', amount: 0.1, currency: 'USD', expectedDate: undefined as any, ownerId: 'u1', owner: 'Sales A', history: [] } as any,
        { id: 'opp-2', customerId: 'cust-m', title: 'Opp 2', stage: 'intent', amount: 0.2, currency: 'USD', expectedDate: '2026-11-10', ownerId: 'u1', owner: 'Sales A', history: [] } as any,
      ],
    } as any;

    await act(async () => {
      root.render(
        <GuardHarness route={{ view: 'crm' }} onReady={() => {}}>
          <>
            <CustomerMailPanel customer={customer} state={state} />
            <CustomerList state={state} actions={null} onOpen={vi.fn()} />
          </>
        </GuardHarness>,
      );
    });
    expect(host.textContent).toContain('Linked Mail');
    await act(async () => { getByRole(host, 'tab', { name: /商机总览/ }).click(); });
    expect(host.textContent).toContain('0.30 USD');
    expect(host.textContent).not.toContain('0.30000000000000004');
  });

  it('AI1-11 + AI1-12: HomePage, OrderCreatePage, and SettingsPage enforce canAccessView gates', async () => {
    const state = env.state!;
    env.permissions = new Set(['ai:chat', 'relations:write', 'hr:write', 'users:admin', 'settings:write']);
    env.deniedViews = new Set([View.Orders, View.Calendar, View.CRM, View.HR]);
    env.dailyBrief = {
      canRefresh: false,
      generating: false,
      refreshing: false,
      brief: {
        generatedAt: '2026-10-15T08:00:00Z',
        items: [{ strong: '订单提醒', text: '查看 SO-99', target: { view: 'orders', id: 'o-99' } }],
      },
    };

    await act(async () => {
      root.render(<GuardHarness route={{ view: 'cockpit' }} onReady={() => {}}><HomePage /></GuardHarness>);
    });
    // Calendar link hidden when View.Calendar is denied.
    expect(queryByRole(host, 'button', { name: '日历' })).toBeNull();
    // Clicking brief item whose target view is denied falls back to openAI instead of go('orders').
    const briefBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('订单提醒'));
    expect(briefBtn).toBeTruthy();
    await act(async () => { briefBtn!.click(); });
    expect(go).not.toHaveBeenCalledWith('orders', 'o-99', expect.anything());
    expect(openAI).toHaveBeenCalledTimes(1);

    // OrderCreatePage hides 去建立客户 when View.CRM is denied.
    await act(async () => {
      root.render(<GuardHarness route={{ view: 'orders/new' }} onReady={() => {}}><OrderCreatePage /></GuardHarness>);
    });
    expect(queryByRole(host, 'button', { name: '去建立客户' })).toBeNull();

    // SettingsPage teams section hides return-to-HR button when View.HR is denied.
    state.platform.teams = [{ id: 'team-1', name: 'Group A', memberIds: [] } as any];
    await act(async () => {
      root.render(<GuardHarness route={{ view: 'settings', id: 'team-1', section: 'teams' }} onReady={() => {}}><SettingsPage /></GuardHarness>);
    });
    expect(queryByRole(host, 'button', { name: /返回人事管理|返回小组/ })).toBeNull();
  });

  it('AI1-13: usePdfPreviewPrint revokes popup blob URLs on resetKey switch and session-cleared event', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:pdf-1').mockReturnValueOnce('blob:pdf-2');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const mockPopup = { closed: false, location: { href: '' }, close: vi.fn() } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(mockPopup);

    let openFn!: ReturnType<typeof usePdfPreviewPrint>['open'];
    function Harness({ resetKey }: { resetKey: string }) {
      const ctrl = usePdfPreviewPrint(resetKey);
      openFn = ctrl.open;
      return <>{ctrl.dialog}</>;
    }

    await act(async () => { root.render(<Harness resetKey="tenant-a" />); });
    const mode1 = await act(async () => openFn({ title: 'Doc 1', loadBlob: async () => new Blob(['%PDF-1'], { type: 'application/pdf' }) }));
    expect(mode1).toBe('window');
    expect(createUrl).toHaveBeenCalledTimes(1);

    // Switching resetKey revokes tenant-a popup blob immediately.
    await act(async () => { root.render(<Harness resetKey="tenant-b" />); });
    expect(revokeUrl).toHaveBeenCalledWith('blob:pdf-1');

    const mode2 = await act(async () => openFn({ title: 'Doc 2', loadBlob: async () => new Blob(['%PDF-2'], { type: 'application/pdf' }) }));
    expect(mode2).toBe('window');

    // Dispatching session-cleared revokes tenant-b popup blob immediately.
    window.dispatchEvent(new Event('bambook:mist:session-cleared'));
    expect(revokeUrl).toHaveBeenCalledWith('blob:pdf-2');
  });
});
