// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { Nav } from '../nav';
import { FinanceMultiAllocate } from './FinanceMultiAllocate';
import { DevSampleFormsCard } from './DevSampleForms';
import { QuotationConvertDialog } from './modules/QuotationsPage';
import { reportSheet } from './modules/ReportSchedules';
import { OpportunityPanel } from './CustomerRelations';

const seam = vi.hoisted(() => ({
  workspace: { id: 'ws-aa1', revision: 1 } as { id: string; revision?: number } | null,
  userId: 'u-1',
  sessionKey: 'sess-aa1',
  saving: false,
  pending: null as any,
  run: vi.fn(async () => ({ result: { id: 'ok' } })),
  uploadFile: vi.fn(async () => ({ id: 'f-1' })),
  go: vi.fn(),
  deny: new Set<string>(),
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => seam,
  useOptionalMistWorkspace: () => seam,
}));
vi.mock('../runtime/auth', () => ({
  useMistSession: () => ({
    user: { id: seam.userId, displayName: 'Tester', companyId: 'cmp-aa1' },
    sessionKey: seam.sessionKey,
    hasPermission: (p: string) => !seam.deny.has(p),
  }),
  useOptionalMistSession: () => ({
    user: { id: seam.userId, displayName: 'Tester', companyId: 'cmp-aa1' },
    sessionKey: seam.sessionKey,
    hasPermission: (p: string) => !seam.deny.has(p),
  }),
}));

let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  seam.workspace = { id: 'ws-aa1', revision: 1 };
  seam.userId = 'u-1';
  seam.sessionKey = 'sess-aa1';
  seam.saving = false;
  seam.pending = null;
  seam.run.mockClear();
  seam.uploadFile.mockClear();
  seam.go.mockClear();
  seam.deny.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  act(() => setInterfaceLanguage('zh-CN'));
  localStorage.removeItem('bambook.device.locale');
});

function buildState(): MistState {
  const s = createMistState({ id: () => '', now: '2026-12-28T04:00:00Z', actorName: '财务' }, 'empty');
  s.customers = [{ id: 'c-1', code: 'C-1', name: 'Nordic Apparel', country: 'SE' } as any];
  s.orders = [
    { id: 'o-1', code: 'SO-AA1-1', customerId: 'c-1', customer: 'Nordic Apparel', type: 'garment', qty: 100, amount: 1000, currency: 'USD', createdAt: '2026-12-01T00:00:00Z', due: '2026-12-30', progress: 50, state: '生产中', tone: 'neutral', governance: { status: 'approved' } } as any,
  ];
  s.invoices = [
    {
      id: 'inv-1', code: 'CI-AA1-1', orderId: 'o-1', order: 'SO-AA1-1', customerId: 'c-1', customer: 'Nordic Apparel',
      currency: 'USD', amount: 1000, open: 850, due: '2026-12-30', issuedAt: '2026-12-10', financeStatus: 'confirmed',
      bankCharges: [{ id: 'bc-1', amount: 50, currency: 'USD', date: '2026-12-12', reason: 'bank fee', at: '2026-12-12T00:00:00Z', actor: '财务' }],
      writeoffs: [{ id: 'wo-1', kind: 'correction', amount: 100, currency: 'USD', reason: 'allowance', at: '2026-12-13T00:00:00Z', actor: '财务' }],
    } as any,
  ];
  s.receipts = [
    { id: 'r-1', code: 'RC-AA1-1', payer: 'Nordic Apparel', currency: 'USD', amount: 500, remaining: 500, date: '2026-12-15', ref: 'WIRE-1' } as any,
  ];
  return s;
}

describe('Wave AA1 Frontend Deadlocks, Permissions, Scope & i18n Guards', () => {
  it('AA1-01 & AA1-07: FinanceMultiAllocateDialog can close while workspace pending is active and auto-closes when canFund drops to false', () => {
    const state = buildState();
    const onClose = vi.fn();
    const onSubmit = vi.fn(async () => undefined);
    const wrap = (canFund: boolean, busy: boolean, inFlight: boolean) => (
      <MistRoot>
        <ToastProvider>
          <FinanceMultiAllocate
            receipt={state.receipts[0] as any}
            invoices={state.invoices as any}
            state={state}
            busy={busy}
            inFlight={inFlight}
            canFund={canFund}
            onClose={onClose}
            onSubmit={onSubmit}
          />
        </ToastProvider>
      </MistRoot>
    );

    // Even when workspace busy/pending is true (not inFlight), Close MUST be clickable (no deadlock!)
    act(() => root!.render(wrap(true, true, false)));
    const footerClose = Array.from(host.querySelectorAll('.mist-dialog-foot button')).find(b => b.textContent?.trim() === '关闭') as HTMLButtonElement | undefined;
    expect(footerClose).toBeTruthy();
    expect(footerClose!.disabled).toBe(false);
    act(() => { fireEvent.click(footerClose!); });
    expect(onClose).toHaveBeenCalledTimes(1);

    // When canFund flips to false, dialog auto-closes!
    onClose.mockClear();
    act(() => root!.render(wrap(false, false, false)));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('AA1-04: reportSheet aligns sales 非现金冲减 and cash 结汇转入/结汇转出 columns', () => {
    const state = buildState();
    const sales = reportSheet(state, 'sales', '2026-12-28');
    expect(sales.headers).toEqual(['客户', '币种', '订单数', '订单金额', '已开票', '已收', '非现金冲减', '未收']);
    expect(sales.rows[0][6]).toBe(150); // bankCharges 50 + writeoffs 100
    expect(sales.rows[0][7]).toBe(850);

    const cash = reportSheet(state, 'cash', '2026-12-28');
    expect(cash.headers).toContain('结汇转入');
    expect(cash.headers).toContain('结汇转出');
  });

  it('AA1-07: DevSampleFormsCard closes open dialog when external disabled flips to true', () => {
    const state = buildState();
    const dev: any = { id: 'dev-1', code: 'DEV-1', values: { domain: 'fabric', color: 'Navy' }, versions: [] };
    const version: any = {
      id: 'v-1', label: 'V1', sampleColor: 'Navy',
      dispatches: [{ id: 'disp-1', form: '米样', sampleCode: 'SMP-1', quantity: 2, unit: '米', recipient: 'Nordic', purpose: 'confirmation' }],
    };
    const renderCard = (disabled: boolean) => (
      <MistRoot>
        <ToastProvider>
          <DevSampleFormsCard state={state} dev={dev} version={version} disabled={disabled} run={seam.run} />
        </ToastProvider>
      </MistRoot>
    );

    act(() => root!.render(renderCard(false)));
    const feeLink = getByRole(host, 'button', { name: '补登费用' });
    act(() => { fireEvent.click(feeLink); });
    expect(getByRole(host, 'dialog')).toBeTruthy();

    // Flip disabled -> true: open dialog must close cleanly
    act(() => root!.render(renderCard(true)));
    expect(queryByRole(host, 'dialog')).toBeNull();
  });

  it('AA1-07: QuotationConvertDialog auto-closes when canOrder drops to false', () => {
    const state = buildState();
    const onClose = vi.fn();
    const quote: any = {
      id: 'q-1', code: 'QT-1', customerId: 'c-1', currency: 'USD', deliveryTerms: 'FOB',
      lines: [{ id: 'ql-1', name: 'Coat', style: 'ST-1', qty: '10', unit: '件', price: '100', amount: '1000' }],
    };
    const renderConvert = (canOrder: boolean) => (
      <MistRoot>
        <ToastProvider>
          <QuotationConvertDialog
            quotation={quote}
            state={state}
            members={[{ id: 'u-1', name: 'Tester', active: true, owner: true, groups: ['garment'], roles: ['role-super-admin'] }]}
            defaultOwnerId="u-1"
            domainOf={() => 'garment'}
            lineChoices={q => q.lines.map(line => ({ line, family: 'garment' as const, blocked: '' }))}
            locked={false}
            canOrder={canOrder}
            uploadFile={seam.uploadFile}
            onClose={onClose}
            onSubmit={vi.fn(async () => undefined)}
          />
        </ToastProvider>
      </MistRoot>
    );

    act(() => root!.render(renderConvert(true)));
    expect(getByRole(host, 'dialog')).toBeTruthy();
    act(() => root!.render(renderConvert(false)));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('AA1-11: CustomerRelations OpportunityDetail preserves dynamic business link labels in en-US without double-translating', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    const state = buildState();
    (state as any).crm = {
      opportunities: [{
        id: 'opp-1', customerId: 'c-1', title: '2026 AW Shell Coat', domain: 'garment', stage: 'negotiation',
        amount: '1000.00', currency: 'USD', expectedDate: '2026-12-30', owner: 'Tester',
        updatedAt: '2026-12-20T00:00:00Z', devIds: [], quotationIds: [], orderIds: ['o-1'], history: [],
      }],
    };
    act(() => root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'crm', id: 'c-1' }, go: seam.go, back: vi.fn() } as any}>
            <OpportunityPanel customer={state.customers[0]} state={state} can />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    ));
    const rows = Array.from(host.querySelectorAll('[role="row"]')).filter(el => el.textContent?.includes('2026 AW Shell Coat'));
    expect(rows.length).toBeGreaterThan(0);
    act(() => { fireEvent.click(rows[0]!); });
    expect(host.textContent).toContain('SO-AA1-1');
  });
});
