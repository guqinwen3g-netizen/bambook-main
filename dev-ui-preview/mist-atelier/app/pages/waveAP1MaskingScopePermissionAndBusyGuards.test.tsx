// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { purchaseAmendmentText } from '../../../../server/src/shared/mistFulfillment';
import { supplierSettlements } from '../../../../server/src/shared/mistPayables';

const mocks = vi.hoisted(() => ({
  session: {
    status: 'authenticated',
    sessionKey: 'sess-ap1-a',
    user: { id: 'u-1', displayName: 'Finance User', companyId: 'co-1' },
    hasPermission: (_p: string) => true,
    canAccessView: (_v: string) => true,
    localMode: false,
  } as any,
  workspace: {
    state: null as MistState | null,
    workspace: { id: 'ws-ap1', revision: 1, name: 'Test Co', access: { hidden: [] as any[] } },
    loading: false,
    saving: false,
    pending: null as any,
    pendingCreate: null as any,
    error: '',
    run: vi.fn(async () => ({ id: 'r1', revision: 2, result: {} })),
    refresh: vi.fn(async () => {}),
    mail: vi.fn(async () => ({ persisted: true })),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
    readFile: vi.fn(),
  } as any,
  nav: {
    route: { view: 'payment-vouchers' } as any,
    go: vi.fn(),
    back: vi.fn(),
    canBack: false,
  } as any,
}));

vi.mock('../runtime/auth', () => ({
  useMistSession: () => mocks.session,
  useOptionalMistSession: () => mocks.session,
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => mocks.workspace,
  useOptionalMistWorkspace: () => mocks.workspace,
}));

vi.mock('../nav', () => ({
  useNav: () => mocks.nav,
  Nav: React.createContext(null),
}));

vi.mock('./modules/XiaozhuLink', () => ({
  XiaozhuLink: () => <span />,
}));

import { SettlementDetail, SettlementSubmitDialog } from './FinanceSettlements';
import { termsPrepayment } from './FinancePayables';
import { FabricCandidates } from './FabricCandidates';
import { MailReviewPanel } from './modules/MailReviewPanel';
import { ClaimCoordinationPanel } from './modules/ClaimCoordination';
import { SupplierInvoiceTypeDialog } from './SupplierInvoiceTypeDialog';
import { DomesticInvoiceDialog } from './modules/DomesticInvoiceDialog';
import { CompanySealsSection } from './modules/CompanySeals';
import { AssistantConversationProvider } from '../runtime/assistantConversation';

function makeCtx(): MistContext {
  let n = 0;
  return {
    id: () => `ap1-${++n}`,
    consumeBusinessNumber: (p: string) => `${p}-2026-${String(++n).padStart(4, '0')}`,
    now: '2026-10-20T08:00:00Z',
    actorId: 'u-1',
    actorName: 'Finance User',
    members: [{ id: 'u-1', name: 'Finance User', active: true, groups: ['fabric', 'garment'] }],
  };
}

function makeState(): MistState {
  const ctx = makeCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-20T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.customers.push({
    id: 'cust-1', name: 'North Buyer', code: 'NB', country: 'CN', city: 'Shanghai', industry: 'Apparel',
    owner: 'Finance User', ownerId: 'u-1', grade: 'A', currency: 'CNY', terms: 'TT 30', incoterm: 'EXW',
    categories: '面料', creditLimit: 100000, since: '2026-01-01',
  });
  state.market.suppliers.push({
    id: 'sup-1', code: 'S1', name: 'Mill Alpha', type: '面料厂', country: 'CN', address: 'Zone A',
    capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 15, status: 'active',
    contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now, bankAccounts: [],
  } as any);
  state.orders.push({
    id: 'ord-dom', code: 'SO-DOM-1', customerId: 'cust-1', customer: 'North Buyer', type: 'fabric',
    season: 'AW26', currency: 'CNY', amount: 10000, qty: 100, due: '2026-12-01', owner: 'Finance User', ownerId: 'u-1',
    state: '生产中', tone: 'accent', progress: 20, createdAt: ctx.now, tradeScope: 'domestic',
    governance: {
      status: 'approved',
      contract: { kind: 'external', poNumber: 'DOM-PO-1', paymentMethod: 'TT', paymentNote: 'TT 30', preShipmentPercent: 0, incoterm: 'EXW', deliveryPlace: 'Shanghai', tolerancePercent: 5, confirmationFileIds: [] },
      approvedSnapshot: {
        orderId: 'ord-dom', code: 'SO-DOM-1', type: 'fabric', customerId: 'cust-1', customer: 'North Buyer',
        season: 'AW26', currency: 'CNY', due: '2026-12-01',
        contract: { kind: 'external', poNumber: 'DOM-PO-1', paymentMethod: 'TT', paymentNote: 'TT 30', preShipmentPercent: 0, incoterm: 'EXW', deliveryPlace: 'Shanghai', tolerancePercent: 5, confirmationFileIds: [] },
        lines: [{ id: 'line-dom', name: 'Cotton Twill', style: 'CT-1', img: 'fabric', qty: 100, unit: '米', price: 100 }],
      },
    },
  } as any);
  state.orderLines.push({ id: 'line-dom', orderId: 'ord-dom', name: 'Cotton Twill', style: 'CT-1', img: 'fabric', qty: 100, unit: '米', price: 100 } as any);
  return state;
}

let host: HTMLDivElement;
let root: Root;

function wrap(ui: React.ReactNode, onGuard?: (ctrl: ReturnType<typeof usePageNavigationController>) => void) {
  function Harness({ children }: { children: React.ReactNode }) {
    const ctrl = usePageNavigationController();
    onGuard?.(ctrl);
    return (
      <PageNavigationGuardContext.Provider value={ctrl}>
        <MistRoot>
          <ToastProvider>
            <AssistantConversationProvider scope={`${mocks.session.sessionKey}:${mocks.workspace.workspace.id}`}>
              {children}
            </AssistantConversationProvider>
          </ToastProvider>
        </MistRoot>
      </PageNavigationGuardContext.Provider>
    );
  }
  return <Harness>{ui}</Harness>;
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.session = {
    status: 'authenticated',
    sessionKey: 'sess-ap1-a',
    user: { id: 'u-1', displayName: 'Finance User', companyId: 'co-1' },
    hasPermission: () => true,
    canAccessView: () => true,
    localMode: false,
  };
  mocks.workspace = {
    state: makeState(),
    workspace: { id: 'ws-ap1', revision: 1, name: 'Test Co', access: { hidden: [] } },
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    error: '',
    run: vi.fn(async () => ({ id: 'r1', revision: 2, result: {} })),
    refresh: vi.fn(async () => {}),
    mail: vi.fn(async () => ({ persisted: true })),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
    readFile: vi.fn(),
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('Wave AP1 frontend masking, scope, permission & busy guards', () => {
  it('AP1-01/02/03/04: ceilingMasked settlement allows bill registration, masks contract unit price, guards termsPrepayment, and falls back price-only amendment text', async () => {
    const state = mocks.workspace.state!;
    state.fulfillment.purchases.push({
      id: 'po-mask', code: 'PO-M-1', orderId: 'ord-dom', lineId: 'line-dom', domain: 'fabric', kind: 'material',
      supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'Cotton Twill', quantity: 100, received: 50,
      unit: '米', price: 0, priceMasked: true, currency: 'CNY', due: '2026-11-15', terms: '30% 预付，余款月结',
      destination: '仓库', note: '', state: 'approved', fileIds: [], reviewerIds: [],
    } as any);
    state.payables = {
      bills: [], payments: [], allocations: [], plans: [], requests: [], reversals: [], deductions: [], prepaymentMoves: [],
      settlements: [{
        id: 'st-1', code: 'ST-2610-001', purchaseId: 'po-mask', purchaseCode: 'PO-M-1', supplierId: 'sup-1',
        supplier: 'Mill Alpha', currency: 'CNY', unit: '米', price: 50, quantity: 50, rejected: 0, amount: 2500,
        final: false, receiptIds: [], disputes: [], note: '', fileIds: [], state: 'confirmed',
        submitterId: 'u-sales', submittedBy: 'Sales', submittedAt: '2026-10-18T00:00:00Z',
        confirmation: { at: '2026-10-19T00:00:00Z', actor: 'Finance User', prepaymentApplied: 0, suggestedPrepayment: 0, note: '' },
      } as any],
    };
    const stView = supplierSettlements(state)[0]!;

    await act(async () => {
      root.render(wrap(
        <SettlementDetail
          settlement={stView}
          state={state}
          me="u-1"
          busy={false}
          canSettle={false}
          canConfirm={true}
          canBill={true}
          onConfirm={vi.fn()}
          onReason={vi.fn()}
          onBill={vi.fn()}
          onLinkBill={vi.fn()}
        />,
      ));
    });
    // AP1-01: bill button must stay visible even though purchaseSource.ceilingMasked === true (uninvoiced === 0)
    const billBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('按结算登记票据'));
    expect(billBtn).toBeTruthy();
    expect((billBtn as HTMLButtonElement).disabled).toBe(false);
    // AP1-02: SettlementContractContext renders 已隐藏 instead of fake 0.00
    const ctxBlock = host.querySelector('[data-settlement-contract-facts]')!;
    expect(ctxBlock.textContent).toContain('已隐藏');
    expect(ctxBlock.textContent).not.toContain('0.00 CNY');

    // AP1-02: SettlementSubmitDialog renders 已隐藏 for priceMasked PO & disables inputs when busy
    await act(async () => {
      root.render(wrap(
        <SettlementSubmitDialog
          open
          state={state}
          initialPurchaseId="po-mask"
          busy={true}
          canSettle={true}
          failure=""
          onClose={vi.fn()}
          execute={vi.fn()}
          onDone={vi.fn()}
        />,
      ));
    });
    expect(document.body.textContent).toContain('已隐藏');
    const noteBox = document.body.querySelector('textarea[aria-label="结算说明"]') as HTMLTextAreaElement;
    expect(noteBox.disabled).toBe(true);

    // AP1-03: termsPrepayment returns '' for priceMasked and for overflowing precision
    expect(termsPrepayment({ quantity: 100, price: 0, terms: '30% 预付', priceMasked: true })).toBe('');
    expect(termsPrepayment({ quantity: Number.MAX_SAFE_INTEGER, price: 999999, terms: '30% 预付' })).toBe('');

    // AP1-04: price-only amendment text on priceMasked PO falls back to explicit masked label
    expect(purchaseAmendmentText(
      { unit: '米', currency: 'CNY', priceMasked: true },
      { from: { quantity: 100, price: 0, due: '2026-11-15' }, to: { quantity: 100, price: 0, due: '2026-11-15' } },
    )).toBe('单价变更（已隐藏）');
  });

  it('AP1-05: FabricCandidates shows 已隐藏 for masked candidate prices and blocks candidate editing without suppliers:read', async () => {
    const state = mocks.workspace.state!;
    const saved = [{
      id: 'cand-1', supplierId: 'sup-1', supplier: 'Mill Alpha', article: 'TW-100',
      price: '', priceMasked: true, currency: 'CNY', moq: '300m', leadDays: '15d', note: '',
    }] as any[];

    mocks.session.hasPermission = (p: string) => p === 'products:write';
    await act(async () => {
      root.render(wrap(
        <FabricCandidates
          state={state}
          rows={[]}
          saved={saved}
          chosen="cand-1"
          readOnly={false}
          onChange={vi.fn()}
          onChoose={vi.fn()}
          go={vi.fn()}
        />,
      ));
    });
    expect(host.textContent).toContain('已隐藏');
    expect(host.querySelector('button')?.textContent || '').not.toContain('添加候选');
    const confirmSelect = host.querySelector('select[aria-label="确认采用的候选"]') as HTMLSelectElement;
    expect(confirmSelect).toBeTruthy();
    expect(confirmSelect.textContent).toContain('已隐藏');
  });

  it('AP1-07: MailReviewPanel marks persisted shared-mailbox analysis as masked read-only when lacking cost/price permissions', async () => {
    const state = mocks.workspace.state!;
    state.email.accounts.push({
      id: 'acc-shared', kind: 'shared', address: 'sales@example.test', displayName: 'Shared Sales',
      ownerId: 'u-other', ownerName: 'Other', memberIds: ['u-1'], memberNames: ['Finance User'],
      aliases: [], signature: '', status: 'connected', folders: [],
    } as any);
    const msg: any = {
      id: 'mail-shared-1', accountId: 'acc-shared', folder: 'inbox', source: 'imap',
      from: 'buyer@example.test', to: ['sales@example.test'], cc: [], subject: 'Quote Inquiry',
      body: 'Need price', at: '2026-10-19T00:00:00Z', read: true, attachments: [], links: [],
      extracted: [], submissions: [], example: false, contentMasked: true,
      analysis: { id: 'an-1', summary: 'Summary', warnings: [], category: '询价', fields: [{ id: 'f1', field: '交期', value: '2026-12-01', quote: 'Dec 1' }] },
    };
    mocks.session.hasPermission = (p: string) => p === 'emails:read' || p === 'emails:write';

    await act(async () => {
      root.render(wrap(<MailReviewPanel message={msg} state={state} can={true} locked={false} exec={vi.fn()} onOpen={vi.fn()} />));
    });
    expect(host.textContent).toContain('脱敏只读预览');
    const reviewBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('复核资料')) as HTMLButtonElement;
    expect(reviewBtn.disabled).toBe(true);
  });

  it('AP1-08: ClaimCoordinationPanel passes exact fine-grained permission keys (write / qc / finance / approve) to openEditor', async () => {
    const state = mocks.workspace.state!;
    const openEditor = vi.fn();
    const claim: any = {
      id: 'cl-1', code: 'CL-1', orderId: 'ord-dom', invoiceId: 'inv-1', customerId: 'cust-1',
      problem: 'Shade', state: 'Processing', createdAt: '2026-10-19T00:00:00Z', fileIds: [], dispositions: [],
      coordination: {
        notices: [], verifications: [],
        recoveries: [{
          id: 'rec-1', supplierId: 'sup-1', supplierName: 'Mill Alpha', currency: 'CNY',
          requested: 500, agreed: 500, method: 'payment', state: 'Agreed', basis: 'Shade',
          createdById: 'u-other', createdBy: 'Other', createdAt: '2026-10-19T00:00:00Z', events: [],
        }],
      },
    };
    await act(async () => {
      root.render(wrap(
        <ClaimCoordinationPanel
          claim={claim}
          state={state}
          actorId="u-1"
          busy={false}
          can={{ write: true, qc: true, finance: true, approve: true }}
          command={vi.fn(async () => ({}))}
          openEditor={openEditor}
        />,
      ));
    });
    const clickByText = (label: string) => {
      const btn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === label)!;
      expect(btn).toBeTruthy();
      fireEvent.click(btn);
    };
    await act(async () => clickByText('记录通知'));
    expect(openEditor).toHaveBeenLastCalledWith(expect.anything(), 'write');
    await act(async () => clickByText('记录质检核实'));
    expect(openEditor).toHaveBeenLastCalledWith(expect.anything(), 'qc');
    await act(async () => clickByText('对应到账'));
    expect(openEditor).toHaveBeenLastCalledWith(expect.anything(), 'finance');
    await act(async () => clickByText('批准放弃'));
    expect(openEditor).toHaveBeenLastCalledWith(expect.anything(), 'approve');
  });

  it('AP1-11/12/14: pending excludes unsaved guard in SupplierInvoiceTypeDialog & CompanySealsSection, and DomesticInvoiceDialog disables controls while submitting', async () => {
    let navCtrl: ReturnType<typeof usePageNavigationController> | null = null;
    const bill: any = { id: 'bill-1', invoiceType: '', fileIds: [] };
    mocks.workspace.pending = { kind: 'command', requestId: 'req-1' };
    await act(async () => {
      root.render(wrap(<SupplierInvoiceTypeDialog bill={bill} onClose={vi.fn()} />, c => { navCtrl = c; }));
    });
    const reasonBox = document.body.querySelector('textarea[aria-label="核对依据"]') as HTMLTextAreaElement;
    expect(reasonBox.disabled).toBe(true);
    expect(navCtrl!.hasGuard()).toBe(false);

    // AP1-12: DomesticInvoiceDialog disables Segmented & inputs during internal submitting
    mocks.workspace.pending = null;
    let resolveSubmit!: () => void;
    const onSubmit = vi.fn(() => new Promise<void>(r => { resolveSubmit = r; }));
    await act(async () => {
      root.render(wrap(
        <DomesticInvoiceDialog
          open={true}
          state={mocks.workspace.state!}
          busy={false}
          initialOrderId="ord-dom"
          onClose={vi.fn()}
          onSubmit={onSubmit}
        />,
      ));
    });
    const submitBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === '开具国内发票') as HTMLButtonElement;
    await act(async () => { fireEvent.click(submitBtn); });
    const amountInput = document.body.querySelector('input[aria-label="含税总额（CNY）"]') as HTMLInputElement;
    const vatButtons = Array.from(document.body.querySelectorAll('[aria-label="增值税率"] button')) as HTMLButtonElement[];
    expect(amountInput.disabled).toBe(true);
    expect(vatButtons.length).toBeGreaterThan(0);
    expect(vatButtons.every(b => b.disabled)).toBe(true);
    await act(async () => { resolveSubmit(); });

    // AP1-14: CompanySealsSection excludes pending from dirty guard
    mocks.workspace.pending = { kind: 'command', requestId: 'req-2' };
    await act(async () => {
      root.render(wrap(<CompanySealsSection canManage={true} />, c => { navCtrl = c; }));
    });
    expect(navCtrl!.hasGuard()).toBe(false);
  });
});
