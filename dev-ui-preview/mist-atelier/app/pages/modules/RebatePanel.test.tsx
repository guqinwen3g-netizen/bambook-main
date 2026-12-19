// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getAllByRole, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { createMistState, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { ModuleEditorSpec } from './ModuleWorkbench';
import { RebateClaimBlock, RebateRatesCard } from './RebatePanel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function buildState(): MistState {
  let seq = 0;
  const state = createMistState({ id: () => `rb-ui-${++seq}`, now: '2026-10-18T02:00:00Z', actorId: 'fin', actorName: '财务' }, 'demo');
  const customs = state.fulfillment.customs[0];
  state.exportRebate = {
    rates: [
      { id: 'rate-1', code: 'TXR-1', hsCode: '620331', rate: '13', effectiveFrom: '2020-01-01', basis: '公告1', createdAt: '', actor: '财务' },
      { id: 'rate-2', code: 'TXR-2', hsCode: '620462', rate: '9', effectiveFrom: '2020-01-01', basis: '公告2', createdAt: '', actor: '财务' },
      { id: 'rate-3', code: 'TXR-3', hsCode: '540752', rate: '10', effectiveFrom: '2020-01-01', basis: '公告3', createdAt: '', actor: '财务' },
    ],
    claims: [{
      id: 'claim-1', code: 'RB-2026-0001', customsId: customs.id, customsCode: customs.code, declarationNo: customs.declarationNo,
      shipmentId: customs.shipmentId, shipmentCode: 'SHP-1', orderIds: ['SO-G-2026-017'],
      hsCode: '620331、620462', exportDate: '2026-10-13', rateId: 'rate-1', rate: '9/13', byItems: true, rateIds: ['rate-1', 'rate-2'],
      lines: [], taxable: 100000, expected: 13000, filedAt: '2026-10-16', batchRef: 'SB-1', fileIds: [], note: '',
      state: 'approved', approved: { date: '2026-10-17', amount: 13000, ref: '批复1', reason: '', at: '', actor: '财务' },
      receipts: [], createdAt: '', actor: '财务',
    }],
  };
  (state as MistState & { letterOfCredits?: unknown[] }).letterOfCredits = [{
    id: 'lc-cny', code: 'LC-2026-0010', lcNo: 'LCCNY10', customerId: 'customer-1', customer: 'Northwind',
    orderIds: ['SO-G-2026-017'], issuingBank: 'BOC', advisingBank: '', confirmed: false, availableBy: 'sight', usanceDays: 0,
    currency: 'CNY', amount: 50000, tolerancePct: 0, issueDate: '2026-09-20', latestShipmentDate: '2026-10-25', expiryDate: '2026-11-15',
    expiryPlace: '中国', presentationDays: 21, partialShipment: true, transhipment: false, documentsRequired: '', note: '', fileIds: [],
    amendments: [], createdAt: '', actor: '单证',
    presentations: [{
      id: 'p-cny', no: 1, shipmentId: customs.shipmentId, shipmentCode: 'SHP-1', shipmentDate: '2026-10-13',
      presentedAt: '2026-10-14', deadline: '2026-11-03', amount: 20000, documents: '发票', autoDiscrepancies: [], discrepancies: '',
      result: 'honoured', honouredAmount: 20000, receiptIds: ['r-cny-lc'], history: [], createdAt: '', actor: '单证',
    }],
  }];
  state.receipts = [
    { id: 'r-cny-lc', code: 'BR-LC', date: '2026-10-18', payer: '中国银行', amount: 20000, remaining: 20000, currency: 'CNY', ref: 'LC', state: 'unmatched' },
    { id: 'r-cny-funding', code: 'BR-FUND', date: '2026-10-18', payer: '某客户', amount: 20000, remaining: 20000, currency: 'CNY', ref: 'FUND', state: 'unmatched' },
    { id: 'r-cny-alloc', code: 'BR-ALLOC', date: '2026-10-18', payer: '某客户', amount: 20000, remaining: 10000, currency: 'CNY', ref: 'ALLOC', state: 'unmatched' },
    { id: 'r-cny-released', code: 'BR-REL', date: '2026-10-18', payer: '国家金库', amount: 15000, remaining: 15000, currency: 'CNY', ref: 'REL', state: 'unmatched' },
    { id: 'r-cny-tax', code: 'BR-TAX', date: '2026-10-18', payer: '国家金库', amount: 13000, remaining: 13000, currency: 'CNY', ref: 'TAX', state: 'unmatched' },
  ];
  state.orderFunding = {
    assignments: [
      { id: 'a-1', receiptId: 'r-cny-funding', customerId: 'customer-1', orderId: null, amount: 10000, currency: 'CNY', note: '预收', state: 'active', createdAt: '', updatedAt: '', actor: '财务', history: [] },
      { id: 'a-2', receiptId: 'r-cny-released', customerId: 'customer-1', orderId: null, amount: 5000, currency: 'CNY', note: '已释放', state: 'released', createdAt: '', updatedAt: '', actor: '财务', history: [] },
    ],
  };
  state.allocations = [
    { id: 'al-1', receiptId: 'r-cny-alloc', invoiceId: 'inv-1', amount: 10000, currency: 'CNY', date: '2026-10-18', actor: '财务' } as any,
  ];
  return state;
}

it('marks multi-item rateIds as used in RebateRatesCard and excludes LC/customer receipts from RebateClaimBlock picker', async () => {
  const state = buildState();
  const opened: ModuleEditorSpec[] = [];
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <RebateRatesCard state={state} canWrite={true} locked={false} open={spec => opened.push(spec)} run={vi.fn()} />
          <RebateClaimBlock state={state} customs={state.fulfillment.customs[0]} canWrite={true} canApprove={true} canReconcile={true} locked={false} open={spec => opened.push(spec)} run={vi.fn()} />
        </ToastProvider>
      </MistRoot>,
    );
  });

  // 1) RebateRatesCard：rate-1 和 rate-2（来自 rateIds）均为“已使用”且无“作废”按钮；rate-3 为“有效”且可作废
  const rateTable = getByRole(host, 'table', { name: '退税率版本' });
  const rows = getAllByRole(rateTable, 'row').slice(1);
  const row1 = rows.find(r => r.textContent?.includes('620331')) as HTMLElement;
  const row2 = rows.find(r => r.textContent?.includes('620462')) as HTMLElement;
  const row3 = rows.find(r => r.textContent?.includes('540752')) as HTMLElement;
  expect(row1.textContent).toContain('已使用');
  expect(queryByRole(row1, 'button', { name: '作废' })).toBeNull();
  expect(row2.textContent).toContain('已使用');
  expect(queryByRole(row2, 'button', { name: '作废' })).toBeNull();
  expect(row3.textContent).toContain('有效');
  expect(getByRole(row3, 'button', { name: '作废' })).toBeTruthy();

  // 2) RebateClaimBlock：勾稽到账下拉排除 L/C 已挂、客户预收、客户核销流水，仅保留可用 CNY 退税流水
  await act(async () => getByRole(host, 'button', { name: '勾稽到账', exact: true }).click());
  expect(opened).toHaveLength(1);
  const receiptField = opened[0].fields.find(f => f.key === 'receiptId')!;
  const values = (receiptField.options || []).map(o => o.value).filter(Boolean);
  expect(values).toEqual(['r-cny-released', 'r-cny-tax']);
});

it('W67-Fix-C: omits trailing separators when batchRef/approved.ref are empty and aligns rebate column cleanly', () => {
  const state = buildState();
  state.exportRebate!.claims[0].batchRef = '';
  state.exportRebate!.claims[0].approved!.ref = '';
  state.exportRebate!.claims[0].lines = [{
    billId: 'b-1', invoiceNo: 'FP-001', supplier: '供应商甲', taxable: 1000, rebate: 130, inputTaxCap: 130, taxLimited: true,
  } as any];
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateClaimBlock state={state} customs={state.fulfillment.customs[0]} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </ToastProvider></MistRoot>,
    );
  });
  expect(host.textContent).not.toContain('RB-2026-0001 · ');
  expect(host.textContent).not.toContain('13,000.00 CNY · ');
  const table = getByRole(host, 'table', { name: 'RB-2026-0001 配单专票' });
  const scrollWrap = table.closest('.mist-table-scroll') as HTMLElement;
  expect(scrollWrap?.getAttribute('style') ?? '').toContain('--mist-table-min: 760px');
  const pillParent = Array.from(table.querySelectorAll('.mist-col')).find(el => el.textContent?.includes('进项封顶')) as HTMLElement;
  expect(pillParent.getAttribute('style')).toContain('align-items: flex-end');
});

it('W82-Fix-B: disables TextLink actions with title while locked and rejects 3-decimal split taxable numbers via parseMoneyMinor', () => {
  const state = buildState();
  state.payables = {
    bills: [{ id: 'b-split', invoiceNo: 'FP-S1', amount: 113, taxAmount: 13, currency: 'CNY', state: 'open', lines: [], fileIds: [] }],
  } as any;
  state.exportRebate!.claims[0].lines = [{
    billId: 'b-split', invoiceNo: 'FP-S1', supplier: '供应商甲', taxable: 1.005, rebate: 0.13, isSplit: true, splitRatio: 0.5,
  } as any];
  state.exportRebate!.claims[0].receipts = [{
    id: 'rc-1', receiptId: 'r-1', receiptCode: 'BR-1', date: '2026-10-18', amount: 100, reversed: false,
  } as any];
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateRatesCard state={state} canWrite locked open={vi.fn()} run={vi.fn()} />
        <RebateClaimBlock state={state} customs={state.fulfillment.customs[0]} canWrite canApprove canReconcile locked open={vi.fn()} run={vi.fn()} />
      </ToastProvider></MistRoot>,
    );
  });
  for (const name of ['登记退税率', '作废', '冲回']) {
    const btn = getByRole(host, 'button', { name }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute('title')).toBe('正在提交，请稍候');
  }
  expect(host.textContent).not.toContain('专票剩余 99.00 CNY');
});

it('W87-Fix-C: hides split remaining figures when bill.taxMasked is true even if claim.taxMasked is false', () => {
  const state = buildState();
  state.payables = {
    bills: [{ id: 'b-masked', invoiceNo: 'FP-M1', amount: 0, taxAmount: 0, currency: 'CNY', state: 'open', lines: [], fileIds: [], taxMasked: true }],
  } as any;
  state.exportRebate!.claims[0].taxMasked = false;
  state.exportRebate!.claims[0].lines = [{
    billId: 'b-masked', invoiceNo: 'FP-M1', supplier: '供应商甲', taxable: 50, rebate: 6.5, isSplit: true, splitRatio: 0.5,
  } as any];
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateClaimBlock state={state} customs={state.fulfillment.customs[0]} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </ToastProvider></MistRoot>,
    );
  });
  expect(host.textContent).toContain('50%');
  expect(host.textContent).not.toContain('其他申报已用');
  expect(host.textContent).not.toContain('专票剩余');
});

it('W87-Fix-C: degrades gracefully without crashing on dirty bills or dirty claim totals', () => {
  // 1) Claimed state with dirty supplier bill and dirty claim expected amount
  const claimedState = buildState();
  claimedState.payables = {
    bills: [{ id: 'b-dirty', invoiceNo: 'FP-D1', amount: 1e15, taxAmount: -5, currency: 'CNY', state: 'open', lines: [], fileIds: [] }],
  } as any;
  claimedState.exportRebate!.claims[0].expected = 1e15;
  claimedState.exportRebate!.claims[0].approved = undefined;
  claimedState.exportRebate!.claims[0].lines = [{
    billId: 'b-dirty', invoiceNo: 'FP-D1', supplier: '供应商甲', taxable: 50, rebate: 6.5, isSplit: true, splitRatio: 0.5,
  } as any];
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateClaimBlock state={claimedState} customs={claimedState.fulfillment.customs[0]} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </ToastProvider></MistRoot>,
    );
  });
  expect(host.textContent).not.toContain('其他申报已用');
  expect(host.textContent).not.toContain('专票剩余');
  expect(host.textContent).toContain('已到账—');
  expect(host.textContent).toContain('待到账—');

  // 2) Unclaimed state with a dirty bill alongside normal bills
  const unclaimedState = buildState();
  unclaimedState.exportRebate!.claims = [];
  unclaimedState.payables = {
    bills: [
      { id: 'b-bad', invoiceNo: 'FP-BAD', amount: Number.NaN, taxAmount: 1.005, currency: 'CNY', state: 'open', invoiceType: 'vat-special', lines: [], fileIds: ['f-1'] },
    ],
  } as any;
  unclaimedState.files.push({ id: 'f-1', name: 'bad.pdf' } as any);
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateClaimBlock state={unclaimedState} customs={unclaimedState.fulfillment.customs[0]} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </ToastProvider></MistRoot>,
    );
  });
  expect(host.textContent).toContain('退税申报');
  expect(host.textContent).toContain('未申报');
});
