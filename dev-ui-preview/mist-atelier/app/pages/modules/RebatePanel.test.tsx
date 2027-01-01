// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getAllByRole, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { Nav } from '../../nav';
import { createMistState, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { ModuleEditorSpec } from './ModuleWorkbench';
import { RebateClaimBlock, RebateDeadlinesCard, RebateRatesCard, customsCandidateTaxMasked } from './RebatePanel';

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
  expect(queryByRole(row1, 'button', { name: '作废此条' })).toBeNull();
  expect(row2.textContent).toContain('已使用');
  expect(queryByRole(row2, 'button', { name: '作废此条' })).toBeNull();
  expect(row3.textContent).toContain('有效');
  expect(getByRole(row3, 'button', { name: '作废此条' })).toBeTruthy();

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
  for (const name of ['登记退税率', '作废此条', '冲回']) {
    const btn = getByRole(host, 'button', { name }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute('title')).toBe('正在提交，请稍候');
  }
  expect(host.textContent).not.toContain('专票剩余 99.00 CNY');
});

it('W87-Fix-C: masks all claim line tax columns including parts/excluded/taxable/inputTaxCap/rebate when claim or bill is taxMasked', () => {
  const mkClaimLine = (billId: string) => ({
    billId,
    invoiceNo: 'FP-M1',
    supplier: '供应商甲',
    taxable: 500,
    rebate: 65,
    inputTaxCap: 65,
    billTotalTaxable: 1000,
    taxLimited: true,
    isSplit: true,
    splitRatio: 0.5,
    excluded: 88,
    parts: [{ purchaseId: 'p-1', purchaseCode: 'PO-1', itemNo: 1, hsCode: '620331', rateId: 'rate-1', rate: '13', taxable: 412, rebate: 53.56 }],
  });

  // 1) bill.taxMasked = true while claim.taxMasked = false
  const billMaskedState = buildState();
  billMaskedState.payables = {
    bills: [{ id: 'b-masked', invoiceNo: 'FP-M1', amount: 0, taxAmount: 0, currency: 'CNY', state: 'open', lines: [], fileIds: [], taxMasked: true }],
  } as any;
  billMaskedState.exportRebate!.claims[0].taxMasked = false;
  billMaskedState.exportRebate!.claims[0].byItems = true;
  billMaskedState.exportRebate!.claims[0].lines = [mkClaimLine('b-masked') as any];
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateClaimBlock state={billMaskedState} customs={billMaskedState.fulfillment.customs[0]} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </ToastProvider></MistRoot>,
    );
  });
  expect(host.textContent).toContain('50%');
  expect(host.textContent).toContain('已隐藏');
  for (const leaked of ['其他申报已用', '专票剩余', '500.00 CNY', '1,000.00 CNY', '65.00 CNY', '进项封顶', '412.00', '53.56', '88.00']) {
    expect(host.textContent).not.toContain(leaked);
  }

  // 2) claim.taxMasked = true while bill.taxMasked = false
  const claimMaskedState = buildState();
  claimMaskedState.payables = {
    bills: [{ id: 'b-open', invoiceNo: 'FP-M1', amount: 1130, taxAmount: 130, currency: 'CNY', state: 'open', lines: [], fileIds: [], taxMasked: false }],
  } as any;
  claimMaskedState.exportRebate!.claims[0].taxMasked = true;
  claimMaskedState.exportRebate!.claims[0].byItems = true;
  claimMaskedState.exportRebate!.claims[0].lines = [mkClaimLine('b-open') as any];
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateClaimBlock state={claimMaskedState} customs={claimMaskedState.fulfillment.customs[0]} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </ToastProvider></MistRoot>,
    );
  });
  expect(host.textContent).toContain('已隐藏');
  for (const leaked of ['其他申报已用', '专票剩余', '500.00 CNY', '1,000.00 CNY', '65.00 CNY', '进项封顶', '412.00', '53.56', '88.00']) {
    expect(host.textContent).not.toContain(leaked);
  }
});

it('W87-Fix-C: keeps healthy bills with skipped count, blocks filing on rebatePlan error with dashes, and guards RebateDeadlinesCard', () => {
  // 1) Coexisting healthy bill + dirty bill shows skipped count banner and keeps healthy bill
  const state = buildState();
  const customs = state.fulfillment.customs[0];
  customs.status = 'cleared';
  const shipment = state.fulfillment.shipments.find(s => s.id === customs.shipmentId)!;
  shipment.state = 'departed';
  shipment.departedAt = '2026-10-13T08:00:00Z';
  const orderId = shipment.lines[0].orderId;
  state.exportRebate!.claims = [];
  state.files.push({ id: 'f-ok', name: 'ok.pdf' } as any, { id: 'f-bad', name: 'bad.pdf' } as any);
  state.fulfillment.purchases = [
    { id: 'po-ok', code: 'PO-OK', orderId, amount: 1130, lines: [{ orderId, lineId: shipment.lines[0].lineId, quantity: 10, price: 113 }] },
  ] as any;
  state.payables = {
    bills: [
      { id: 'b-ok', code: 'B-OK', invoiceNo: 'FP-OK', supplier: '正常厂', amount: 1130, taxAmount: 130, currency: 'CNY', state: 'open', invoiceType: 'vat-special', lines: [{ purchaseId: 'po-ok', amount: 1130 }], fileIds: ['f-ok'] },
      { id: 'b-bad', code: 'B-BAD', invoiceNo: 'FP-BAD', supplier: '脏账单厂', amount: Number.NaN, taxAmount: 1.005, currency: 'CNY', state: 'open', invoiceType: 'vat-special', lines: [{ purchaseId: 'po-ok', amount: 100 }], fileIds: ['f-bad'] },
    ],
  } as any;
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateClaimBlock state={state} customs={customs} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </ToastProvider></MistRoot>,
    );
  });
  expect(host.textContent).toContain('FP-OK');
  expect(host.textContent).toContain('有 1 张专票金额异常，已跳过');

  // 2) rebatePlan throws (corrupt purchase line price) -> blocks filing button & renders '—' instead of 0.00 CNY
  const planErrState = structuredClone(state);
  planErrState.payables!.bills = [planErrState.payables!.bills[0]];
  // Force rebatePlan to throw via invalid purchase/bill linkage (non-finite line amount on bill)
  (planErrState.payables!.bills[0] as any).lines = [{ purchaseId: 'po-ok', amount: Number.NaN }];
  planErrState.fulfillment.customs[0].items = [{ no: 1, hsCode: '6203310000', declaredName: '西装', elements: '', quantity: 1, unit: '件', legalQty: 1, legalUnit: '件', unitPrice: 100, amount: 100, currency: 'USD', origin: '中国', destination: '德国', lineId: shipment.lines[0].lineId } as any];
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateClaimBlock state={planErrState} customs={planErrState.fulfillment.customs[0]} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </ToastProvider></MistRoot>,
    );
  });
  const fileBtn = getByRole(host, 'button', { name: '登记退税申报' }) as HTMLButtonElement;
  expect(fileBtn.disabled).toBe(true);
  expect(host.textContent).toContain('退税试算异常');
  expect(host.textContent).toContain('预计应退—');
  const candTable = getByRole(host, 'table', { name: `${planErrState.fulfillment.customs[0].code} 可配专票` });
  const candCells = getAllByRole(getAllByRole(candTable, 'row')[1], 'cell');
  expect(candCells[2].textContent).toBe('1,000.00 CNY');
  expect(candCells[3].textContent).toBe('—');
  expect(candCells[5].textContent).toBe('—');
  expect(host.textContent).not.toMatch(/(?<![\d,])0\.00 CNY/);

  // 3) Claimed state with dirty supplier bill and dirty claim expected amount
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

  // 4) RebateDeadlinesCard catches throw from rebateDeadlines when a departed customs sees a dirty VAT bill
  const badDeadlineState = structuredClone(state);
  badDeadlineState.payables!.bills = [badDeadlineState.payables!.bills[1]];
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateDeadlinesCard state={badDeadlineState} today="2026-10-18" />
      </ToastProvider></MistRoot>,
    );
  });
  expect(host.textContent).toContain('待申报退税计算异常');
});

it('W108: paginates RebateDeadlinesCard and RebateRatesCard at 20/page with scope reset and immutable clamp', async () => {
  const base = buildState();
  const baseCustoms = base.fulfillment.customs[0];
  const baseShipment = base.fulfillment.shipments.find(s => s.id === baseCustoms.shipmentId)!;
  const makeEntry = (i: number) => {
    const sid = `shp-rb-${i}`;
    const cid = `cus-rb-${i}`;
    return {
      shipment: {
        ...baseShipment,
        id: sid,
        code: `SHP-RB-${String(i).padStart(3, '0')}`,
        domain: 'garment' as const,
        state: 'departed' as const,
        departedAt: '2026-10-10',
        actualDeparture: '2026-10-10',
        lines: [],
      },
      customs: {
        ...baseCustoms,
        id: cid,
        code: `BG-RB-${String(i).padStart(3, '0')}`,
        shipmentId: sid,
        hsCode: '620331',
        declarationNo: '',
        fileIds: [],
      },
    };
  };
  const deadlineEntries = Array.from({ length: 22 }, (_, i) => makeEntry(i + 1));
  const rates = Array.from({ length: 22 }, (_, i) => ({
    id: `rate-pg-${i + 1}`,
    code: `TXR-PG-${i + 1}`,
    hsCode: String(620000 + i + 1),
    rate: '13',
    effectiveFrom: '2025-01-01',
    basis: `公告-${i + 1}`,
    createdAt: '',
    actor: '财务',
  }));
  const makeState = (deadCount: number, rateCount: number): MistState => ({
    ...base,
    fulfillment: {
      ...base.fulfillment,
      shipments: deadlineEntries.slice(0, deadCount).map(e => e.shipment),
      customs: deadlineEntries.slice(0, deadCount).map(e => e.customs),
    },
    exportRebate: { rates: rates.slice(0, rateCount), claims: [] },
    payables: { ...base.payables!, bills: [] },
  });
  const renderPanel = (st: MistState, scopeKey = 'ws-1', domain?: 'fabric' | 'garment') =>
    act(async () => root.render(
      <MistRoot><ToastProvider>
        <RebateDeadlinesCard state={st} today="2026-10-18" domain={domain} scopeKey={scopeKey} />
        <RebateRatesCard state={st} canWrite={true} locked={false} open={vi.fn()} run={vi.fn()} scopeKey={scopeKey} />
      </ToastProvider></MistRoot>,
    ));

  const deadTable = () => getByRole(host, 'table', { name: '待申报退税' });
  const rateTable = () => getByRole(host, 'table', { name: '退税率版本' });
  const dataRows = (el: HTMLElement) => getAllByRole(el, 'row').slice(1);

  await renderPanel(makeState(22, 22));
  expect(host.textContent).toContain('待申报退税 · 22');
  expect(host.textContent).toContain('退税率版本 · 22');
  expect(dataRows(deadTable())).toHaveLength(20);
  expect(deadTable().textContent).toContain('1 / 2');
  expect(dataRows(rateTable())).toHaveLength(20);
  expect(rateTable().textContent).toContain('1 / 2');

  // Turn both to 2/2 (2 rows each)
  await act(async () => getByRole(deadTable(), 'button', { name: '下一页' }).click());
  await act(async () => getByRole(rateTable(), 'button', { name: '下一页' }).click());
  expect(dataRows(deadTable())).toHaveLength(2);
  expect(deadTable().textContent).toContain('2 / 2');
  expect(dataRows(rateTable())).toHaveLength(2);
  expect(rateTable().textContent).toContain('2 / 2');

  // Switch scopeKey resets both to 1/2
  await renderPanel(makeState(22, 22), 'ws-2');
  expect(deadTable().textContent).toContain('1 / 2');
  expect(rateTable().textContent).toContain('1 / 2');

  // Immutable clamp: 2/2 -> shrink 22->20 (hide pager) -> grow 21 (stay 1/2)
  await act(async () => getByRole(deadTable(), 'button', { name: '下一页' }).click());
  await act(async () => getByRole(rateTable(), 'button', { name: '下一页' }).click());
  await renderPanel(makeState(20, 20), 'ws-2');
  expect(queryByRole(deadTable(), 'button', { name: '下一页' })).toBeNull();
  expect(queryByRole(rateTable(), 'button', { name: '下一页' })).toBeNull();
  await renderPanel(makeState(21, 21), 'ws-2');
  expect(dataRows(deadTable())).toHaveLength(20);
  expect(deadTable().textContent).toContain('1 / 2');
  expect(dataRows(rateTable())).toHaveLength(20);
  expect(rateTable().textContent).toContain('1 / 2');
});

it('W122 RT: shares customsCandidateTaxMasked between RebateClaimBlock and CustomsPage and excludes non-candidate masked bills', () => {
  const base = buildState();
  const sOpen = { ...base.fulfillment.shipments[0], id: 's-open', code: 'SHP-OPEN', lines: [{ orderId: 'o-open', lineId: 'l-open', quantity: 100, factoryConfirmedAt: '2026-10-10' }] };
  const cOpen = { ...base.fulfillment.customs[0], id: 'cus-open', code: 'CUS-OPEN', shipmentId: 's-open', declarationNo: 'DEC-OPEN', status: 'cleared' as const, hsCode: '6202.1300' };
  const st: MistState = {
    ...base,
    orders: [
      { id: 'o-open', code: 'ORD-OPEN', customerId: 'c1', customer: 'Alpha', type: 'garment', currency: 'USD' } as any,
      { id: 'o-other', code: 'ORD-OTHER', customerId: 'c2', customer: 'Beta', type: 'garment', currency: 'USD' } as any,
    ],
    files: [{ id: 'f-open', name: 'inv-open.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k', createdAt: '2026-10-10T00:00:00Z' }],
    fulfillment: {
      ...base.fulfillment,
      purchases: [
        { id: 'po-open', code: 'PO-OPEN', orderId: 'o-open', lineId: 'l-open', quantity: 100 } as any,
        { id: 'po-other', code: 'PO-OTHER', orderId: 'o-other', lineId: 'l-other', quantity: 100 } as any,
      ],
      shipments: [sOpen],
      customs: [cOpen],
    },
    exportRebate: {
      rates: [{ id: 'rt-1', code: 'RR-1', hsCode: '6202.13', rate: '13', effectiveFrom: '2020-03-20', basis: '公告', createdAt: '2026-10-01T00:00:00Z', actor: '财务' }],
      claims: [],
    },
    payables: {
      ...base.payables!,
      bills: [
        { id: 'b-open', code: 'AP-OPEN', supplierId: 'sup', supplier: 'Mill', invoiceType: 'vat-special', invoiceNo: 'FP-OPEN', invoiceDate: '2026-10-10', due: '2026-11-10', dueBasis: '', terms: [], currency: 'CNY', amount: 11300, taxAmount: 1300, taxRate: '13%', fileIds: ['f-open'], note: '', state: 'open', registeredAt: '2026-10-10T00:00:00Z', registeredBy: '财务', lines: [{ purchaseId: 'po-open', amount: 11300 }] } as any,
        { id: 'b-other-mask', code: 'AP-OTHER', supplierId: 'sup', supplier: 'Mill', invoiceType: 'vat-special', invoiceNo: 'FP-OTHER', invoiceDate: '2026-10-10', due: '2026-11-10', dueBasis: '', terms: [], currency: 'CNY', amount: 11300, taxAmount: 0, taxRate: '', taxMasked: true, fileIds: ['f-open'], note: '', state: 'open', registeredAt: '2026-10-10T00:00:00Z', registeredBy: '财务', lines: [{ purchaseId: 'po-other', amount: 11300 }] } as any,
      ],
    },
  };

  // Unrelated masked bill does NOT hide RebateClaimBlock preview or block filing
  expect(customsCandidateTaxMasked(st, 'cus-open', sOpen, [st.payables!.bills[0]])).toBe(false);
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateClaimBlock state={st} customs={cOpen} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </ToastProvider></MistRoot>,
    );
  });
  expect(host.textContent).toContain('1,300.00 CNY');
  expect(host.textContent).not.toContain('已隐藏');

  // Non-candidate masked variants (held, void, USD, missing file, fully claimed non-split) do NOT false-positive
  const makeBill = (patch: Record<string, unknown>) => ({
    id: 'b-m', code: 'AP-M', supplierId: 'sup', supplier: 'Mill', invoiceType: 'vat-special', invoiceNo: 'FP-M',
    invoiceDate: '2026-10-10', due: '2026-11-10', dueBasis: '', terms: [], currency: 'CNY',
    amount: 11300, taxAmount: 0, taxRate: '', taxMasked: true, fileIds: ['f-open'], note: '', state: 'open',
    registeredAt: '2026-10-10T00:00:00Z', registeredBy: '财务', lines: [{ purchaseId: 'po-open', amount: 11300 }], ...patch,
  }) as any;
  expect(customsCandidateTaxMasked({ ...st, payables: { ...st.payables!, bills: [makeBill({ lines: [{ purchaseId: 'po-open', amount: 11300, awaitingSettlement: true }] })] } }, 'cus-open', sOpen, [])).toBe(false);
  expect(customsCandidateTaxMasked({ ...st, payables: { ...st.payables!, bills: [makeBill({ state: 'void' })] } }, 'cus-open', sOpen, [])).toBe(false);
  expect(customsCandidateTaxMasked({ ...st, payables: { ...st.payables!, bills: [makeBill({ currency: 'USD' })] } }, 'cus-open', sOpen, [])).toBe(false);
  expect(customsCandidateTaxMasked({ ...st, payables: { ...st.payables!, bills: [makeBill({ fileIds: ['missing-file'] })] } }, 'cus-open', sOpen, [])).toBe(false);
  const fullClaimed = {
    ...st,
    payables: { ...st.payables!, bills: [makeBill({})] },
    exportRebate: { ...st.exportRebate!, claims: [{ id: 'cl-other', customsId: 'cus-other', state: 'filed', lines: [{ billId: 'b-m', isSplit: false }] } as any] },
  };
  expect(customsCandidateTaxMasked(fullClaimed, 'cus-open', sOpen, [])).toBe(false);

  // Split claim (isSplit: true) and withdrawn claim stay conservatively masked
  const splitClaimed = {
    ...st,
    payables: { ...st.payables!, bills: [makeBill({})] },
    exportRebate: { ...st.exportRebate!, claims: [{ id: 'cl-split', customsId: 'cus-other', state: 'filed', lines: [{ billId: 'b-m', isSplit: true }] } as any] },
  };
  expect(customsCandidateTaxMasked(splitClaimed, 'cus-open', sOpen, [])).toBe(true);
  const withdrawnClaimed = {
    ...st,
    payables: { ...st.payables!, bills: [makeBill({})] },
    exportRebate: { ...st.exportRebate!, claims: [{ id: 'cl-w', customsId: 'cus-other', state: 'withdrawn', lines: [{ billId: 'b-m', isSplit: false }] } as any] },
  };
  expect(customsCandidateTaxMasked(withdrawnClaimed, 'cus-open', sOpen, [])).toBe(true);

  // Drawer renders 已隐藏 and disables filing when the declaration's own bill is masked
  const ownMasked: MistState = {
    ...st,
    payables: { ...st.payables!, bills: [makeBill({})] },
  };
  act(() => {
    root.render(
      <MistRoot><ToastProvider>
        <RebateClaimBlock state={ownMasked} customs={cOpen} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </ToastProvider></MistRoot>,
    );
  });
  expect(host.textContent).toContain('已隐藏');
  expect((getByRole(host, 'button', { name: '登记退税申报' }) as HTMLButtonElement).disabled).toBe(true);
});

it('W145: captures opened expectedRevision across background bumps, merges signature, honours consumedRevisionRef, and preserves legacy calls', async () => {
  const state = buildState();
  const opened: ModuleEditorSpec[] = [];
  const run = vi.fn();
  const render = (workspaceRevision?: number, scopeKey = 'ws-a', claimState: 'filed' | 'approved' = 'filed') => {
    state.exportRebate!.claims[0].state = claimState;
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <RebateRatesCard state={state} canWrite locked={false} open={spec => opened.push(spec)} run={run} scopeKey={scopeKey} workspaceRevision={workspaceRevision} />
            <RebateClaimBlock state={state} customs={state.fulfillment.customs[0]} canWrite canApprove canReconcile locked={false} open={spec => opened.push(spec)} run={run} scopeKey={scopeKey} workspaceRevision={workspaceRevision} />
          </ToastProvider>
        </MistRoot>,
      );
    });
  };

  // 1) RebateRatesCard: 0 boundary + background bump + failure retains 0 + monotonic advance from receipt.revision
  render(0, 'ws-a', 'filed');
  await act(async () => getByRole(host, 'button', { name: '登记退税率' }).click());
  const addSpec = opened.at(-1)!;
  render(4, 'ws-a', 'filed');
  const validRateValues = (spec: ModuleEditorSpec) => ({ ...spec.initialValues, hsCode: '6109.10', basis: '公告' });
  run.mockRejectedValueOnce(new Error('冲突'));
  await expect(addSpec.submit(validRateValues(addSpec))).rejects.toThrow('冲突');
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'rebate.rate.save' }), { expectedRevision: 0 });
  run.mockResolvedValueOnce({ revision: 6 });
  await addSpec.submit(validRateValues(addSpec));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'rebate.rate.save' }), { expectedRevision: 0 });

  // RebateRatesCard prop regresses to 2 while ack is 6 -> void sends expectedRevision: 6, missing receipt sets consumed=6
  render(2, 'ws-a', 'filed');
  await act(async () => getByRole(host, 'button', { name: '作废此条' }).click());
  run.mockResolvedValueOnce({});
  await opened.at(-1)!.submit({ reason: '作废测试' });
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'rebate.rate.void' }), { expectedRevision: 6 });

  // While prop stays 6 (consumed), next open on RebateRatesCard omits expectedRevision
  render(6, 'ws-a', 'filed');
  await act(async () => getByRole(host, 'button', { name: '登记退税率' }).click());
  run.mockResolvedValueOnce({});
  await opened.at(-1)!.submit(validRateValues(opened.at(-1)!));
  expect(run.mock.calls.at(-1)).toHaveLength(1);

  // Strictly greater revision (7 > 6) clears consumedRevisionRef on RebateRatesCard
  render(7, 'ws-a', 'filed');
  await act(async () => getByRole(host, 'button', { name: '登记退税率' }).click());
  run.mockResolvedValueOnce({ revision: 8 });
  await opened.at(-1)!.submit(validRateValues(opened.at(-1)!));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'rebate.rate.save' }), { expectedRevision: 7 });

  // 2) RebateClaimBlock: approve merges signature + expectedRevision: 0 across bump, monotonic advance, consumedRevisionRef
  render(0, 'ws-c', 'filed');
  await act(async () => getByRole(host, 'button', { name: '登记税务核准' }).click());
  const approveSpec = opened.at(-1)!;
  render(3, 'ws-c', 'filed');
  run.mockResolvedValueOnce({ revision: 5 });
  await approveSpec.submit({ ...approveSpec.initialValues, signature: '<svg></svg>', ref: 'PF-1' });
  expect(run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'rebate.claim.approve' }),
    { signature: { svg: '<svg></svg>' }, expectedRevision: 0 },
  );

  // Prop regresses to 2 while ack is 5 -> withdraw sends expectedRevision: 5 and missing receipt sets consumed=5
  render(2, 'ws-c', 'approved');
  await act(async () => getByRole(host, 'button', { name: '撤回申报' }).click());
  run.mockResolvedValueOnce({});
  await opened.at(-1)!.submit({ reason: '撤回测试' });
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'rebate.claim.withdraw' }), { expectedRevision: 5 });

  // While prop stays 5 (consumed), next open omits expectedRevision
  render(5, 'ws-c', 'approved');
  await act(async () => getByRole(host, 'button', { name: '撤回申报' }).click());
  run.mockResolvedValueOnce({});
  await opened.at(-1)!.submit({ reason: '再次撤回' });
  expect(run.mock.calls.at(-1)).toHaveLength(1);

  // 3) Legacy mock without workspaceRevision keeps single-arg calls (and approve omits expectedRevision key)
  render(undefined, 'ws-b', 'approved');
  await act(async () => getByRole(host, 'button', { name: '撤回申报' }).click());
  run.mockResolvedValueOnce({});
  await opened.at(-1)!.submit({ reason: '兼容' });
  expect(run.mock.calls.at(-1)).toHaveLength(1);

  render(undefined, 'ws-d', 'filed');
  await act(async () => getByRole(host, 'button', { name: '登记税务核准' }).click());
  run.mockResolvedValueOnce({});
  await opened.at(-1)!.submit({ ...opened.at(-1)!.initialValues, signature: '<svg></svg>', ref: 'PF-NO-REV' });
  const approveLegacyOpts = run.mock.calls.at(-1)![1] as Record<string, unknown>;
  expect(approveLegacyOpts).toEqual({ signature: { svg: '<svg></svg>' } });
  expect('expectedRevision' in approveLegacyOpts).toBe(false);
});

it('W145 B1: advances from receipt 11 to external WorkspaceContext revision 14 when workspaceRevision prop is omitted', async () => {
  const { MistWorkspaceScope } = await import('../../runtime/workspace');
  const state = buildState();
  state.exportRebate!.claims[0].state = 'filed';
  const opened: ModuleEditorSpec[] = [];
  const run = vi.fn();
  const renderWithCtx = (revision: number, wsId = 'ws-ctx') => {
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <MistWorkspaceScope value={{ workspace: { id: wsId, revision } } as any}>
              <RebateRatesCard state={state} canWrite locked={false} open={spec => opened.push(spec)} run={run} />
              <RebateClaimBlock state={state} customs={state.fulfillment.customs[0]} canWrite canApprove canReconcile locked={false} open={spec => opened.push(spec)} run={run} />
            </MistWorkspaceScope>
          </ToastProvider>
        </MistRoot>,
      );
    });
  };

  // Start at revision 10 via context only (no workspaceRevision/scopeKey props)
  renderWithCtx(10);
  await act(async () => getByRole(host, 'button', { name: '登记退税率' }).click());
  run.mockResolvedValueOnce({ revision: 11 });
  await opened.at(-1)!.submit({ ...opened.at(-1)!.initialValues, hsCode: '6109.10', basis: '公告' });
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'rebate.rate.save' }), { expectedRevision: 10 });

  // External push advances context to 14 -> must clear ackRevisionRef (11) and send 14
  renderWithCtx(14);
  await act(async () => getByRole(host, 'button', { name: '登记退税率' }).click());
  run.mockResolvedValueOnce({ revision: 15 });
  await opened.at(-1)!.submit({ ...opened.at(-1)!.initialValues, hsCode: '6109.10', basis: '公告' });
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'rebate.rate.save' }), { expectedRevision: 14 });

  // Same check for RebateClaimBlock via context only
  await act(async () => getByRole(host, 'button', { name: '登记税务核准' }).click());
  run.mockResolvedValueOnce({ revision: 16 });
  await opened.at(-1)!.submit({ ...opened.at(-1)!.initialValues, signature: '<svg></svg>', ref: 'PF-CTX' });
  expect(run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'rebate.claim.approve' }),
    { signature: { svg: '<svg></svg>' }, expectedRevision: 14 },
  );

  renderWithCtx(19);
  await act(async () => getByRole(host, 'button', { name: '撤回申报' }).click());
  run.mockResolvedValueOnce({ revision: 20 });
  await opened.at(-1)!.submit({ reason: 'ctx推进' });
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'rebate.claim.withdraw' }), { expectedRevision: 19 });
});

it('W5-C: offers quiet finance shortcuts when rebate filing lacks VAT bills or reconciliation lacks CNY receipts', async () => {
  const go = vi.fn();
  const state = buildState();
  const c = state.fulfillment.customs[0];
  c.status = 'cleared';
  const s = state.fulfillment.shipments.find(x => x.id === c.shipmentId)!;
  s.state = 'departed';
  s.departedAt = '2026-10-14T08:00:00Z';

  // 1) Blocked by missing VAT special invoices -> quiet 前往应付核对专票
  state.exportRebate!.claims = [];
  state.payables.bills = [];
  act(() => {
    root.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'customs' }, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
        <RebateClaimBlock state={state} customs={c} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </Nav.Provider></ToastProvider></MistRoot>,
    );
  });
  await act(async () => getByRole(host, 'button', { name: '前往应付核对专票' }).click());
  expect(go).toHaveBeenCalledWith('payment-vouchers', undefined, { section: 'payables' });

  // 2) Approved claim blocked by no available CNY receipts -> quiet 前往登记退税到账
  const state2 = buildState();
  state2.exportRebate!.claims[0].state = 'approved';
  state2.receipts = [];
  go.mockClear();
  act(() => {
    root.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'customs' }, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
        <RebateClaimBlock state={state2} customs={state2.fulfillment.customs[0]} canWrite canApprove canReconcile locked={false} open={vi.fn()} run={vi.fn()} />
      </Nav.Provider></ToastProvider></MistRoot>,
    );
  });
  await act(async () => getByRole(host, 'button', { name: '前往登记退税到账' }).click());
  expect(go).toHaveBeenCalledWith('payment-vouchers');
});
