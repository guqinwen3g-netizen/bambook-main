// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { View } from '../../../../types';
import { Nav, type Route } from '../nav';
import { mistMyWork } from '../runtime/workQueue';

const env = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-aj1', revision: 1, ownerId: 'user-aj1', access: { companyLibrary: true, hidden: [] }, members: [{ id: 'user-aj1', name: 'AJ1 Tester', active: true }] } as any,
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
  user: { id: 'user-aj1', displayName: 'AJ1 Tester', companyId: 'co-aj1' },
  sessionKey: 'aj1-session',
  localMode: false,
  platformOperator: false,
  permissions: new Set<string>(),
  deniedViews: new Set<View>(),
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => env,
  useOptionalMistWorkspace: () => env,
  mistApiRequest: vi.fn().mockResolvedValue({ items: [], nextCursor: null, receivers: [] }),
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

import { CalendarPage } from './CalendarPage';
import { OrderTerminationButton } from './OrderTermination';
import { OrderSplitMerge } from './OrderSplitMerge';
import { InternalFabricPanel, sumMetres } from './InternalFabricPanel';
import { TeamBoard } from './modules/TeamBoard';
import { XiaozhuLink } from './modules/XiaozhuLink';
import { CompanyProfileSection } from './CompanyProfileSection';
import { MailReviewPanel } from './modules/MailReviewPanel';
import { FabricCostCalculatorPanel } from './modules/FabricCostingPanel';
import { DevIncomingSamplesCard } from './DevIncomingSamples';
import { DevReferenceSamplesCard } from './DevReferenceSamples';
import { exactSignedMinor } from './FinanceWorkspace';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let ctx: MistContext;
const go = vi.fn();

const setVal = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

function Harness({
  route = { view: 'calendar' },
  onGuardReady,
  children,
}: {
  route?: Route;
  onGuardReady?: (ctrl: ReturnType<typeof usePageNavigationController>) => void;
  children: React.ReactNode;
}) {
  const ctrl = usePageNavigationController();
  React.useEffect(() => { onGuardReady?.(ctrl); }, [ctrl, onGuardReady]);
  return (
    <MistRoot theme="light">
      <ToastProvider>
        <PageNavigationGuardContext.Provider value={ctrl.register}>
          <Nav.Provider value={{ route, go, back: vi.fn(), openAI: vi.fn(), openManual: vi.fn() } as any}>
            {children}
          </Nav.Provider>
        </PageNavigationGuardContext.Provider>
      </ToastProvider>
    </MistRoot>
  );
}

beforeEach(() => {
  setInterfaceLanguage('zh-CN');
  let seq = 0;
  ctx = { id: () => `aj1-${++seq}`, now: '2026-10-15T08:00:00Z', actorId: 'user-aj1', actorName: 'AJ1 Tester' };
  env.state = createMistState(ctx, 'empty');
  env.loading = false;
  env.saving = false;
  env.pending = null;
  env.pendingCreate = null;
  env.error = '';
  env.permissions = new Set([
    'orders:read', 'orders:write', 'products:read', 'products:write',
    'pricing:read', 'pricing:write', 'emails:read', 'emails:write',
    'ai:chat', 'settings:write',
  ]);
  env.deniedViews = new Set();
  env.run.mockReset().mockResolvedValue({ result: {}, revision: 2 });
  go.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

describe('Wave AJ1 frontend unsaved deadlock, revocation, view-gate, date & precision guards', () => {
  it('AJ1-01: FabricCostingPanel releases unsaved guard when activeStandards becomes empty mid-edit', async () => {
    env.state!.platform!.fabricCostStandards = [{
      id: 'std-1', supplierName: 'Mill A', version: 1, active: true, updatedAt: ctx.now, updatedBy: 'Admin',
      baseProcessingFees: { high: [{ maxYarnCount: 40, fee: 5 }], low: [{ maxYarnCount: 40, fee: 4 }] },
      orderTiers: [{ id: 't1', label: 'Standard', minColors: 1, maxColors: 10, minMeters: 1, maxMeters: 10000, processingAdjustment: 0, normalYieldFactor: 1.05, specialDefaultYieldFactor: 1.1 }],
      weightAdjustments: [], seriesAddons: [], finishAddons: [], selvedgeFeePerMeter: 0.5,
    } as any];
    env.state!.platform!.fabricCostMaterials = [{ id: 'mat-1', name: 'Cotton', fiberKey: 'cotton', pricePerKg: 30, currency: 'CNY', updatedAt: ctx.now, updatedBy: 'Admin' } as any];

    let navCtrl: ReturnType<typeof usePageNavigationController> | null = null;
    await act(async () => {
      root.render(<Harness onGuardReady={c => { navCtrl = c; }}><FabricCostCalculatorPanel /></Harness>);
    });
    const nameInput = host.querySelector('input[placeholder*="品名"], input[aria-label*="品名"]') as HTMLInputElement | null;
    if (nameInput) await setVal(nameInput, 'Draft Fabric');

    // Now standards become empty -> empty state renders without calcUnsaved.dialog -> guard MUST be released.
    env.state = { ...env.state!, platform: { ...env.state!.platform!, fabricCostStandards: [] } };
    await act(async () => {
      root.render(<Harness onGuardReady={c => { navCtrl = c; }}><FabricCostCalculatorPanel /></Harness>);
    });
    expect(navCtrl!.hasGuard()).toBe(false);
  });

  it('AJ1-06: OrderTerminationButton stays mounted during in-flight submit on orders:write revocation and shows error instead of unmounting', async () => {
    let rejectRun!: (err: Error) => void;
    const run = vi.fn().mockImplementation(() => new Promise((_, rej) => { rejectRun = rej; }));
    const order = {
      id: 'ord-1', code: 'SO-1', customerId: 'c1', customer: 'North', type: 'fabric', currency: 'USD', amount: 100, due: '2026-12-01', owner: 'AJ1 Tester', ownerId: 'user-aj1', state: '草稿', tone: 'neutral', progress: 0, createdAt: ctx.now,
      governance: { status: 'draft', contract: { kind: 'external' } },
    } as any;
    env.state!.orders.push(order);

    await act(async () => {
      root.render(<Harness><OrderTerminationButton state={env.state!} order={order} busy={false} run={run} go={go} /></Harness>);
    });
    const trigger = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('作废订单'))!;
    await act(async () => { fireEvent.click(trigger); });
    const textarea = document.body.querySelector('textarea') as HTMLTextAreaElement;
    await setVal(textarea, '客户取消需求');
    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('确认作废'))!;
    await act(async () => { fireEvent.click(confirmBtn); });

    // Revoke orders:write while request is in flight!
    env.permissions.delete('orders:write');
    await act(async () => {
      root.render(<Harness><OrderTerminationButton state={env.state!} order={order} busy={false} run={run} go={go} /></Harness>);
    });
    expect(document.body.textContent).toContain('作废订单 · SO-1');

    // Reject in-flight promise -> failure banner remains visible instead of disappearing.
    await act(async () => { rejectRun(new Error('权限已被管理员收回')); });
    expect(document.body.textContent).toContain('权限已被管理员收回');
  });

  it('AJ1-07: MailReviewPanel closes idle editing drawer and releases unsaved guard when can flips false', async () => {
    let navCtrl: ReturnType<typeof usePageNavigationController> | null = null;
    const msg: any = {
      id: 'm-1', accountId: 'acc-1', folder: 'inbox', subject: 'Sample PO', from: { address: 'buyer@example.com' }, to: [], cc: [],
      at: ctx.now, read: true, starred: false, links: [], attachments: [], submissions: [], extracted: [],
      analysis: { id: 'an-1', summary: 'PO summary', warnings: [], category: '订单', fields: [{ id: 'f-1', field: '交期', value: '2026-12-01', quote: 'Dec 1' }] },
    };
    const renderPanel = (can: boolean) => (
      <Harness onGuardReady={c => { navCtrl = c; }}>
        <MailReviewPanel state={env.state!} message={msg} can={can} locked={false} exec={vi.fn().mockResolvedValue(true)} onOpen={vi.fn()} />
      </Harness>
    );

    await act(async () => { root.render(renderPanel(true)); });
    const reviewBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('复核'))!;
    await act(async () => { fireEvent.click(reviewBtn); });
    const noteArea = document.body.querySelector('textarea[aria-label="复核备注"]') as HTMLTextAreaElement;
    await setVal(noteArea, '修改备注');
    expect(navCtrl!.hasGuard()).toBe(true);

    // Revoke email write permission while idle -> drawer closes and unsaved guard releases.
    await act(async () => { root.render(renderPanel(false)); });
    expect(navCtrl!.hasGuard()).toBe(false);
    expect(document.body.querySelector('textarea[aria-label="复核备注"]')).toBeNull();
  });

  it('AJ1-09: OrderSplitMerge rejects split submit on revoked orders:write and InternalFabricPanel handles malformed / >4-decimal metres safely', async () => {
    const order = {
      id: 'ord-s', code: 'SO-S', customerId: 'c1', customer: 'North', type: 'fabric', currency: 'USD', amount: 100, due: '2026-12-01', owner: 'AJ1 Tester', ownerId: 'user-aj1', state: '草稿', tone: 'neutral', progress: 0, createdAt: ctx.now,
      governance: { status: 'draft', contract: { kind: 'internal', internalSupply: { receiverId: 'user-aj1' }, receiver: 'AJ1 Tester' } },
    } as any;
    const line = { id: 'ln-s', orderId: 'ord-s', name: 'Twill', style: 'TW-1', qty: 100, unit: '米', price: 10, img: 'fabric' } as any;
    env.state!.orders.push(order);
    env.state!.orderLines.push(line);
    env.state!.internalFabricAllocations = [
      { id: 'al-1', orderId: 'ord-g', lineId: 'ln-g', fabricOrderId: 'ord-s', fabricLineId: 'ln-s', metres: '1.1234', status: 'active', revision: 1 } as any,
    ];

    // sumMetres must not throw on malformed strings or produce 10x error on >4 decimals.
    expect(sumMetres(['1.12345', 'invalid-num', '', '-5', '0.0001'])).toBe('1.1236');
    await act(async () => {
      root.render(<Harness><InternalFabricPanel order={order} line={line} go={go} /></Harness>);
    });
    expect(host.textContent).toContain('1.1234 米');

    // OrderSplitMerge hides buttons when orders:write is revoked.
    const extOrder = { ...order, id: 'ord-e', code: 'SO-E', governance: { status: 'draft', contract: { kind: 'external' } } };
    env.state!.orders.push(extOrder);
    env.state!.orderLines.push({ ...line, id: 'ln-e', orderId: 'ord-e' });
    env.permissions.delete('orders:write');
    await act(async () => {
      root.render(<Harness><OrderSplitMerge state={env.state!} order={extOrder} busy={false} run={env.run} go={go} /></Harness>);
    });
    expect(host.textContent).not.toContain('拆分订单');
  });

  it('AJ1-10, AJ1-11, AJ1-12: gates unauthorized view links in TeamBoard, XiaozhuLink and CompanyProfileSection', async () => {
    env.deniedViews = new Set([View.Assistant, View.Quotations, View.SystemSettings, View.AdminPanel, View.Orders, View.Development, View.CRM]);
    await act(async () => {
      root.render(
        <Harness route={{ view: 'company-settings', id: 'q-return' }}>
          <XiaozhuLink question="帮我查订单" />
          <CompanyProfileSection member={false} />
          <TeamBoard
            state={env.state!}
            members={[]}
            viewer={{ id: 'user-aj1', owner: true }}
            can={false}
            busy={false}
            run={env.run}
            go={go}
          />
        </Harness>,
      );
    });
    expect(host.textContent).not.toContain('完整版');
    expect(host.textContent).not.toContain('返回报价');
    expect(host.textContent).not.toContain('前往公司设置');
  });

  it('AJ1-13: CalendarPage safely falls back instead of crashing on corrupted sourcePosition.date and mode', async () => {
    const corruptRoute: Route = {
      view: 'calendar',
      sourcePosition: { view: 'calendar', scope: `${env.sessionKey}:${env.workspace.id}`, date: 'not-a-valid-date', mode: 'corrupt' as any, mineOnly: false },
    };
    await act(async () => {
      root.render(<Harness route={corruptRoute}><CalendarPage /></Harness>);
    });
    expect(host.textContent).toContain('日历');
    expect(host.textContent).not.toContain('Invalid Date');
  });

  it('AJ1-14: mistMyWork and exactSignedMinor compute exact minor amounts without IEEE-754 float rounding loss', () => {
    expect(exactSignedMinor(1.005)).toBe(101);
    expect(exactSignedMinor(-1.005)).toBe(-101);
    env.state!.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-1', orderId: 'ord-1', lineId: 'ln-1', domain: 'fabric', kind: 'material',
      supplierId: 'sup-1', supplier: 'Mill A', requesterId: 'user-aj1', currency: 'USD', quantity: 1, unit: '米', price: 19.99, state: 'approved', received: 1,
    } as any);
    env.state!.payables!.bills.push({
      id: 'bill-1', code: 'AP-1', supplierId: 'sup-1', supplier: 'Mill A', currency: 'USD', amount: 19.99,
      invoiceDate: '2026-10-01', due: '2026-10-20', state: 'open', registeredAt: ctx.now,
      lines: [{ id: 'bl-1', purchaseId: 'po-1', amount: 19.99 }],
    } as any);
    const items = mistMyWork(env.state!, {
      canRead: () => true,
      me: 'user-aj1',
      today: '2026-10-15',
      can: () => true,
    });
    const billItem = items.find(i => i.id === 'bill-request:bill-1');
    expect(billItem).toBeDefined();
    expect(billItem!.meta).toContain('19.99');
  });

  it('AJ1-15: DevIncomingSamplesCard and DevReferenceSamplesCard stay mounted during saving when readable capability flips false', async () => {
    const dev: any = { id: 'dev-1', code: 'D-1', name: 'Coat', customer: 'North', values: { domain: 'garment' }, sampleReferences: [] };
    env.state!.devs.push(dev);
    const accessOk = { readableDevIds: ['dev-1'], writableDevIds: ['dev-1'], writableSampleIds: [], referencesByDev: { 'dev-1': [] }, candidateSamples: [] } as any;
    const accessRevoked = { readableDevIds: [], writableDevIds: [], writableSampleIds: [], referencesByDev: {}, candidateSamples: [] } as any;

    await act(async () => {
      root.render(
        <Harness>
          <DevIncomingSamplesCard state={env.state!} dev={dev} access={accessOk} />
          <DevReferenceSamplesCard state={env.state!} dev={dev} access={accessOk} />
        </Harness>,
      );
    });
    expect(host.textContent).toContain('开发来样');
    expect(host.textContent).toContain('参考实物');

    // Open a dialog inside DevReferenceSamplesCard before capability revokes while saving.
    const addRefBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('引用已有实物'))!;
    await act(async () => { fireEvent.click(addRefBtn); });
    expect(document.body.textContent).toContain('引用参考实物');

    env.saving = true;
    await act(async () => {
      root.render(
        <Harness>
          <DevIncomingSamplesCard state={env.state!} dev={dev} access={accessRevoked} />
          <DevReferenceSamplesCard state={env.state!} dev={dev} access={accessRevoked} />
        </Harness>,
      );
    });
    // Both outer cards AND the open dialog inside ReadableReferenceSamplesCard stay mounted while saving!
    expect(host.textContent).toContain('开发来样');
    expect(host.textContent).toContain('参考实物');
    expect(document.body.textContent).toContain('引用参考实物');
  });
});
