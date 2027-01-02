// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getAllByRole, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { createMistState, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { MistLetterOfCredit } from '../../../../../server/src/shared/mistLetterOfCredit';
import { Nav } from '../../nav';
import type { ModuleEditorSpec } from './ModuleWorkbench';

const wsMock = vi.hoisted(() => ({ state: null as MistState | null, workspace: { id: 'ws-1', revision: 1 } as { id: string; revision: number } | undefined, uploadFile: vi.fn(), downloadFile: vi.fn() }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => wsMock }));
import { LetterOfCreditLedger, safeLcAvailableMinor } from './LetterOfCredits';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  wsMock.workspace = { id: 'ws-1', revision: 1 };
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
  const state = createMistState({ id: () => `lc-ui-${++seq}`, now: '2026-10-18T02:00:00Z', actorId: 'docs', actorName: '单证 林' }, 'demo');
  for (const o of state.orders) {
    if (o.id === 'SO-G-2026-017') {
      (o as unknown as { governance: { contract: { paymentMethod: string } } }).governance.contract.paymentMethod = 'LC';
    }
  }
  const shipment = state.fulfillment.shipments[0];
  const lc1: MistLetterOfCredit = {
    id: 'lc-1', code: 'LC-2026-0001', lcNo: 'LC-UI-001', customerId: 'customer-1', customer: 'Northwind Atelier',
    orderIds: ['SO-G-2026-017'], issuingBank: 'Nordea Bank', advisingBank: '中国银行', confirmed: false,
    availableBy: 'sight', usanceDays: 0, currency: 'USD', amount: 50000, tolerancePct: 0,
    issueDate: '2026-09-20', latestShipmentDate: '2026-10-25', expiryDate: '2026-11-15', expiryPlace: '中国',
    presentationDays: 21, partialShipment: true, transhipment: false, documentsRequired: '', note: '', fileIds: [],
    amendments: [], createdAt: '2026-09-20T00:00:00Z', actor: '单证 林',
    presentations: [
      {
        id: 'p-1', no: 1, shipmentId: shipment.id, shipmentCode: shipment.code, shipmentDate: '2026-10-14',
        presentedAt: '2026-10-15', deadline: '2026-11-04', amount: 15000, documents: '提单',
        autoDiscrepancies: [], discrepancies: '', result: 'honoured', honouredAmount: 15000,
        receiptIds: ['r-other-pres'], history: [], createdAt: '2026-10-15T00:00:00Z', actor: '单证 林',
      },
      {
        id: 'p-2', no: 2, shipmentId: 'shp-other', shipmentCode: 'SHP-OTHER', shipmentDate: '2026-10-15',
        presentedAt: '2026-10-16', deadline: '2026-11-05', amount: 15000, documents: '提单',
        autoDiscrepancies: [], discrepancies: '', result: 'honoured', honouredAmount: 15000,
        receiptIds: [], history: [], createdAt: '2026-10-16T00:00:00Z', actor: '单证 林',
      },
    ],
  };
  const lc2: MistLetterOfCredit = {
    ...lc1,
    id: 'lc-2', code: 'LC-2026-0002', lcNo: 'LC-UI-002',
    presentations: [{
      id: 'p-lc2', no: 1, shipmentId: 'shp-lc2', shipmentCode: 'SHP-LC2', shipmentDate: '2026-10-15',
      presentedAt: '2026-10-16', deadline: '2026-11-05', amount: 10000, documents: '提单',
      autoDiscrepancies: [], discrepancies: '', result: 'honoured', honouredAmount: 10000,
      receiptIds: ['r-other-lc'], history: [], createdAt: '2026-10-16T00:00:00Z', actor: '单证 林',
    }],
  };
  (state as MistState & { letterOfCredits?: MistLetterOfCredit[] }).letterOfCredits = [lc1, lc2];
  state.receipts = [
    { id: 'r-other-pres', code: 'BR-P1', date: '2026-10-18', payer: 'Northwind Atelier', amount: 15000, remaining: 15000, currency: 'USD', ref: 'P1', state: 'unmatched' },
    { id: 'r-other-lc', code: 'BR-LC2', date: '2026-10-18', payer: 'Northwind Atelier', amount: 10000, remaining: 10000, currency: 'USD', ref: 'LC2', state: 'unmatched' },
    { id: 'r-rebate', code: 'BR-REB', date: '2026-10-18', payer: 'Northwind Atelier', amount: 5000, remaining: 0, currency: 'USD', ref: 'REB', state: 'matched' },
    { id: 'r-claim', code: 'BR-CLM', date: '2026-10-18', payer: 'Northwind Atelier', amount: 5000, remaining: 0, currency: 'USD', ref: 'CLM', state: 'matched' },
    { id: 'r-clean', code: 'BR-OK', date: '2026-10-18', payer: 'Northwind Atelier', amount: 15000, remaining: 15000, currency: 'USD', ref: 'OK', state: 'unmatched' },
  ];
  state.exportRebate = {
    rates: [],
    claims: [{ id: 'rc-1', state: 'received', receipts: [{ id: 'rr-1', receiptId: 'r-rebate', receiptCode: 'BR-REB', amount: 5000, date: '2026-10-18', at: '', actor: '' }] }] as any,
  };
  state.platform.claims.push({
    id: 'cl-1', orderId: 'SO-G-2026-017', customerId: 'customer-1', problem: '质量', state: 'Open', fileIds: [], createdAt: '',
    coordination: { notices: [], verifications: [], recoveries: [{ id: 'rec-1', settlements: [{ id: 's-1', kind: 'receipt', receiptId: 'r-claim', amount: 5000, date: '2026-10-18' }] }] },
  } as any);
  return state;
}

it('excludes shipments already presented under another active LC and filters unavailable receipts from lc.receipt.link picker', async () => {
  const state = buildState();
  wsMock.state = state;
  const opened: ModuleEditorSpec[] = [];
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'customs' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <LetterOfCreditLedger
              state={state}
              domain="garment"
              needle=""
              can={true}
              locked={false}
              loading={false}
              open={spec => opened.push(spec)}
              run={vi.fn()}
              onOrder={vi.fn()}
              onShipment={vi.fn()}
            />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });

  // 选中 LC-UI-002：出运 SHP-2610-001 已在 LC-UI-001 下交单，故 LC-UI-002 无可交单出运
  const table = getByRole(host, 'table', { name: '信用证台账' });
  const lc2Row = getAllByRole(table, 'row').slice(1).find(tr => tr.textContent?.includes('LC-UI-002')) as HTMLElement;
  await act(async () => lc2Row.click());
  const presentBtn = getByRole(host, 'button', { name: '登记交单', exact: true }) as HTMLButtonElement;
  expect(presentBtn.disabled).toBe(true);

  // 切换到 LC-UI-001，对第 2 次交单点击「关联到账」
  const lc1Row = getAllByRole(table, 'row').slice(1).find(tr => tr.textContent?.includes('LC-UI-001')) as HTMLElement;
  await act(async () => lc1Row.click());
  const presTable = getByRole(host, 'table', { name: 'LC-UI-001 交单记录' });
  const p1Row = getAllByRole(presTable, 'row').slice(1).find(tr => tr.textContent?.includes('第 1 次')) as HTMLElement;
  expect(p1Row.textContent).toContain('BR-P1');
  expect(p1Row.querySelector('[data-hide-sm="true"]')).toBeNull();
  expect(presTable.textContent).not.toContain('后续');
  const p2Row = getAllByRole(presTable, 'row').slice(1).find(tr => tr.textContent?.includes('第 2 次')) as HTMLElement;
  const linkBtn = getByRole(p2Row, 'button', { name: '关联到账', exact: true });
  await act(async () => linkBtn.click());

  expect(opened).toHaveLength(1);
  const receiptField = opened[0].fields.find(f => f.key === 'receiptId')!;
  const values = (receiptField.options || []).map(o => o.value).filter(Boolean);
  expect(values).toEqual(['r-clean']);
});

it('W68-Fix-C: rejects cleared or invalid amount and presentationDays in amendment and create specs', async () => {
  const state = buildState();
  wsMock.state = state;
  const opened: ModuleEditorSpec[] = [];
  const run = vi.fn().mockResolvedValue({ result: {} });
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'customs' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <LetterOfCreditLedger
              state={state}
              domain="garment"
              needle=""
              can={true}
              locked={false}
              loading={false}
              open={spec => opened.push(spec)}
              run={run}
              onOrder={vi.fn()}
              onShipment={vi.fn()}
            />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });

  const table = getByRole(host, 'table', { name: '信用证台账' });
  const lc1Row = getAllByRole(table, 'row').slice(1).find(tr => tr.textContent?.includes('LC-UI-001')) as HTMLElement;
  await act(async () => lc1Row.click());
  await act(async () => getByRole(host, 'button', { name: '登记修改书', exact: true }).click());
  const amendSpec = opened.at(-1)!;
  const base = amendSpec.initialValues;

  expect(() => amendSpec.submit({ ...base, amount: '' })).toThrow('信用证金额须为大于 0 的有效数字');
  expect(() => amendSpec.submit({ ...base, amount: '0' })).toThrow('信用证金额须为大于 0 的有效数字');
  expect(() => amendSpec.submit({ ...base, presentationDays: '' })).toThrow('交单期须为 1–365 的整数');
  expect(() => amendSpec.submit({ ...base, presentationDays: '1.5' })).toThrow('交单期须为 1–365 的整数');
  expect(() => amendSpec.submit({ ...base, tolerancePct: '' })).toThrow('金额容差比例须为 0–10 的整数');
  expect(() => amendSpec.submit({ ...base, tolerancePct: '   ' })).toThrow('金额容差比例须为 0–10 的整数');
  expect(() => amendSpec.submit({ ...base, tolerancePct: '-1' })).toThrow('金额容差比例须为 0–10 的整数');
  expect(() => amendSpec.submit({ ...base, tolerancePct: '1.5' })).toThrow('金额容差比例须为 0–10 的整数');
  expect(() => amendSpec.submit({ ...base, tolerancePct: '2.5' })).toThrow('金额容差比例须为 0–10 的整数');
  expect(() => amendSpec.submit({ ...base, tolerancePct: '11' })).toThrow('金额容差比例须为 0–10 的整数');
  expect(run).not.toHaveBeenCalled();

  await amendSpec.submit({ ...base, amount: '51000', tolerancePct: '0' });
  await amendSpec.submit({ ...base, tolerancePct: '10' });
  run.mockClear();

  await amendSpec.submit({ ...base, amount: '60000', presentationDays: '15' });
  expect(run).toHaveBeenCalledWith({
    type: 'lc.amend',
    payload: expect.objectContaining({
      id: 'lc-1',
      changes: { amount: '60000', presentationDays: '15' },
    }),
  });

  run.mockClear();
  await act(async () => getByRole(host, 'button', { name: '登记信用证', exact: true }).click());
  const createSpec = opened.at(-1)!;
  expect(() => createSpec.submit({ ...createSpec.initialValues, amount: '', availableBy: 'sight' })).toThrow('信用证金额须为大于 0 的有效数字');
  expect(() => createSpec.submit({ ...createSpec.initialValues, amount: '100', availableBy: 'usance', usanceDays: '0' })).toThrow('远期天数须为大于 0 的整数');
  expect(() => createSpec.submit({ ...createSpec.initialValues, amount: '100', availableBy: 'sight', tolerancePct: '-1' })).toThrow('金额容差比例须为 0–10 的整数');
  expect(() => createSpec.submit({ ...createSpec.initialValues, amount: '100', availableBy: 'sight', tolerancePct: '1.5' })).toThrow('金额容差比例须为 0–10 的整数');
  expect(() => createSpec.submit({ ...createSpec.initialValues, amount: '100', availableBy: 'sight', tolerancePct: '11' })).toThrow('金额容差比例须为 0–10 的整数');
  expect(run).not.toHaveBeenCalled();
});

it('W85-Fix-C: degrades safely on corrupt LC amounts, resets selection on domain/workspace switch, and sets title on locked row buttons', async () => {
  const state = buildState();
  const lcs = (state as MistState & { letterOfCredits?: MistLetterOfCredit[] }).letterOfCredits!;
  lcs[0].tolerancePct = 1.5;
  lcs[0].presentations.push({
    id: 'p-pending', no: 3, shipmentId: 'shp-p3', shipmentCode: 'SHP-P3', shipmentDate: '2026-10-16',
    presentedAt: '2026-10-17', deadline: '2026-11-06', amount: 100, documents: '提单',
    autoDiscrepancies: [], discrepancies: '', result: 'pending', history: [], createdAt: '2026-10-17T00:00:00Z', actor: '单证 林',
  });
  expect(safeLcAvailableMinor(lcs[0])).toBeNull();
  wsMock.state = state;

  const renderLedger = (domain: 'garment' | 'fabric' = 'garment', locked = false) => act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'customs' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <LetterOfCreditLedger
              state={state}
              domain={domain}
              needle=""
              can={true}
              locked={locked}
              loading={false}
              open={vi.fn()}
              run={vi.fn()}
              onOrder={vi.fn()}
              onShipment={vi.fn()}
            />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });

  renderLedger('garment', true);
  const table = getByRole(host, 'table', { name: '信用证台账' });
  const lc1Row = getAllByRole(table, 'row').slice(1).find(tr => tr.textContent?.includes('LC-UI-001')) as HTMLElement;
  expect(lc1Row.textContent).toContain('—');
  expect(lc1Row.textContent).toContain('金额数据异常');
  await act(async () => lc1Row.click());
  const detail = host.querySelector('[data-lc-detail="lc-1"]') as HTMLElement;
  expect(detail.textContent).toContain('—');
  const presentBtn = getByRole(detail, 'button', { name: '登记交单', exact: true }) as HTMLButtonElement;
  expect(presentBtn.disabled).toBe(true);
  const reviewBtn = getByRole(detail, 'button', { name: /登记第 3 次交单审单结果/ }) as HTMLButtonElement;
  expect(reviewBtn.disabled).toBe(true);
  expect(reviewBtn.title).toBe('正在保存，请稍候');
  const linkBtns = getAllByRole(detail, 'button', { name: '关联到账', exact: true }) as HTMLButtonElement[];
  expect(linkBtns.length).toBeGreaterThan(0);
  expect(linkBtns[0].disabled).toBe(true);
  expect(linkBtns[0].title).toBe('正在保存，请稍候');

  // Switch workspace resets picked & drawer
  wsMock.workspace = { id: 'ws-2', revision: 1 };
  renderLedger('garment', false);
  expect(host.querySelector('[data-lc-detail="lc-1"]')).toBeNull();

  // Select again then switch domain resets picked & drawer
  const table2 = getByRole(host, 'table', { name: '信用证台账' });
  await act(async () => (getAllByRole(table2, 'row').slice(1).find(tr => tr.textContent?.includes('LC-UI-001')) as HTMLElement).click());
  expect(host.querySelector('[data-lc-detail="lc-1"]')).toBeTruthy();
  renderLedger('fabric', false);
  expect(host.querySelector('[data-lc-detail="lc-1"]')).toBeNull();
});

it('W96 #14 & NICE: validates lc.present/lc.presentation.result amounts and guards empty usanceDays', async () => {
  const state = buildState();
  const lcs = (state as MistState & { letterOfCredits?: MistLetterOfCredit[] }).letterOfCredits!;
  lcs[0].availableBy = 'usance';
  lcs[0].usanceDays = undefined as unknown as number;
  lcs[0].presentations.push({
    id: 'p-pending-w96', no: 3, shipmentId: 'shp-p3', shipmentCode: 'SHP-P3', shipmentDate: '2026-10-16',
    presentedAt: '2026-10-17', deadline: '2026-11-06', amount: 1000, documents: '提单',
    autoDiscrepancies: [], discrepancies: '', result: 'pending', history: [], createdAt: '2026-10-17T00:00:00Z', actor: '单证 林',
  });
  state.fulfillment.shipments = [
    {
      id: 'shp-1', code: 'SHP-1', customerId: 'cust-1', customer: 'Nordic Wear', domain: 'garment',
      consignee: 'Nordic Wear', mode: 'sea', portOfLoading: '上海', portOfDischarge: '哥德堡', incoterm: 'FOB',
      plannedDate: '2026-10-20', booking: 'B1',
      lines: [{ orderId: 'SO-G-2026-017', lineId: 'l-1', quantity: 10 }],
      note: '', fileIds: [], state: 'departed', requestedBy: '单证 林', requesterId: 'ops', createdAt: '2026-10-15T00:00:00Z',
    },
  ] as any;
  wsMock.state = state;
  wsMock.workspace = { id: 'ws-1', revision: 1 };
  const opened: ModuleEditorSpec[] = [];
  const run = vi.fn(async () => undefined);

  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'customs' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <LetterOfCreditLedger
              state={state}
              domain="garment"
              needle=""
              can={true}
              locked={false}
              loading={false}
              open={spec => opened.push(spec)}
              run={run}
              onOrder={vi.fn()}
              onShipment={vi.fn()}
            />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });

  const table = getByRole(host, 'table', { name: '信用证台账' });
  const lc1Row = getAllByRole(table, 'row').slice(1).find(tr => tr.textContent?.includes('LC-UI-001')) as HTMLElement;
  await act(async () => lc1Row.click());
  const detail = host.querySelector('[data-lc-detail="lc-1"]') as HTMLElement;
  expect(detail.textContent).toContain('远期');
  expect(detail.textContent).not.toContain('undefined');

  await act(async () => getByRole(detail, 'button', { name: '登记交单', exact: true }).click());
  const presentSpec = opened.at(-1)!;
  expect(() => presentSpec.submit({ ...presentSpec.initialValues, amount: '' })).toThrow('交单金额须为大于零、最多两位小数的金额');
  expect(() => presentSpec.submit({ ...presentSpec.initialValues, amount: '-10' })).toThrow('交单金额须为大于零、最多两位小数的金额');
  expect(() => presentSpec.submit({ ...presentSpec.initialValues, amount: '0' })).toThrow('交单金额须为大于零、最多两位小数的金额');
  expect(() => presentSpec.submit({ ...presentSpec.initialValues, amount: 'Infinity' })).toThrow('交单金额须为大于零、最多两位小数的金额');
  expect(() => presentSpec.submit({ ...presentSpec.initialValues, amount: 'abc' })).toThrow('交单金额须为大于零、最多两位小数的金额');
  expect(() => presentSpec.submit({ ...presentSpec.initialValues, amount: '1e3' })).toThrow('交单金额须为大于零、最多两位小数的金额');
  expect(() => presentSpec.submit({ ...presentSpec.initialValues, amount: '+100' })).toThrow('交单金额须为大于零、最多两位小数的金额');
  expect(() => presentSpec.submit({ ...presentSpec.initialValues, amount: '10.123' })).toThrow('交单金额须为大于零、最多两位小数的金额');

  await act(async () => getByRole(detail, 'button', { name: /登记第 3 次交单审单结果/ }).click());
  const resultSpec = opened.at(-1)!;
  expect(() => resultSpec.submit({ ...resultSpec.initialValues, result: 'honoured', honouredAmount: '-5' })).toThrow('承付金额须为大于零、最多两位小数的金额');
  expect(() => resultSpec.submit({ ...resultSpec.initialValues, result: 'honoured', honouredAmount: 'Infinity' })).toThrow('承付金额须为大于零、最多两位小数的金额');
  expect(() => resultSpec.submit({ ...resultSpec.initialValues, result: 'honoured', honouredAmount: '0' })).toThrow('承付金额须为大于零、最多两位小数的金额');
  expect(() => resultSpec.submit({ ...resultSpec.initialValues, result: 'honoured', honouredAmount: '1e3' })).toThrow('承付金额须为大于零、最多两位小数的金额');
  expect(() => resultSpec.submit({ ...resultSpec.initialValues, result: 'honoured', honouredAmount: '+100' })).toThrow('承付金额须为大于零、最多两位小数的金额');
  expect(() => resultSpec.submit({ ...resultSpec.initialValues, result: 'honoured', honouredAmount: '10.123' })).toThrow('承付金额须为大于零、最多两位小数的金额');
  expect(() => resultSpec.submit({ ...resultSpec.initialValues, result: 'complying', honouredAmount: '-1' })).toThrow('承付金额须为非负、最多两位小数的金额');
  expect(() => resultSpec.submit({ ...resultSpec.initialValues, result: 'complying', honouredAmount: '1e3' })).toThrow('承付金额须为非负、最多两位小数的金额');
  expect(() => resultSpec.submit({ ...resultSpec.initialValues, result: 'complying', honouredAmount: '10.123' })).toThrow('承付金额须为非负、最多两位小数的金额');
  await resultSpec.submit({ ...resultSpec.initialValues, result: 'complying', honouredAmount: '0' });
  await resultSpec.submit({ ...resultSpec.initialValues, result: 'honoured', honouredAmount: '' });
  await resultSpec.submit({ ...resultSpec.initialValues, result: 'honoured', honouredAmount: '100.25' });
  expect(run).toHaveBeenCalledTimes(3);
});

it('W108: paginates LC ledger and LC-payment orders at 20/page with filter reset and immutable clamp', async () => {
  const baseState = buildState();
  const baseLc = (baseState as MistState & { letterOfCredits?: MistLetterOfCredit[] }).letterOfCredits![0];
  const baseOrder = baseState.orders.find(o => o.id === 'SO-G-2026-017')!;
  const makeLc = (i: number, group: string): MistLetterOfCredit => ({
    ...baseLc,
    id: `lc-pg-${group}-${i}`,
    code: `LC-2026-${String(i).padStart(4, '0')}`,
    lcNo: `LC-${group}-${String(i).padStart(3, '0')}`,
    customer: `${group}客户-${String(i).padStart(3, '0')}`,
    presentations: [],
  });
  const grpLcs = Array.from({ length: 22 }, (_, idx) => makeLc(idx + 1, 'GRP'));
  const othLcs = Array.from({ length: 20 }, (_, idx) => makeLc(idx + 23, 'OTH'));
  const lcOrders = Array.from({ length: 22 }, (_, idx) => ({
    ...baseOrder,
    id: `lc-ord-${idx + 1}`,
    code: `SO-LC-${String(idx + 1).padStart(3, '0')}`,
    type: 'garment' as const,
    customer: `LC买家-${String(idx + 1).padStart(3, '0')}`,
    governance: { ...baseOrder.governance!, contract: { ...baseOrder.governance!.contract, paymentMethod: 'LC' as const } },
  }));
  const state: MistState = {
    ...baseState,
    orders: [...baseState.orders.filter(o => o.governance?.contract.paymentMethod !== 'LC'), ...lcOrders],
  };
  (state as MistState & { letterOfCredits?: MistLetterOfCredit[] }).letterOfCredits = [...grpLcs, ...othLcs];

  const renderLedger = (nextState: MistState, needle = '', domain: 'garment' | 'fabric' = 'garment') => {
    wsMock.state = nextState;
    return act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'customs' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <LetterOfCreditLedger
                state={nextState}
                domain={domain}
                needle={needle}
                can={true}
                locked={false}
                loading={false}
                open={vi.fn()}
                run={vi.fn()}
                onOrder={vi.fn()}
                onShipment={vi.fn()}
              />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
  };

  await renderLedger(state);
  const lcTable = () => getByRole(host, 'table', { name: '信用证台账' });
  const ordTable = () => getByRole(host, 'table', { name: '信用证付款订单' });
  const dataRows = (el: HTMLElement) => getAllByRole(el, 'row').slice(1);

  expect(host.textContent).toContain('信用证台账 · 42');
  expect(dataRows(lcTable())).toHaveLength(20);
  expect(lcTable().textContent).toContain('1 / 3');
  await act(async () => getByRole(lcTable(), 'button', { name: '下一页' }).click());
  await act(async () => getByRole(lcTable(), 'button', { name: '下一页' }).click());
  expect(dataRows(lcTable())).toHaveLength(2);
  expect(lcTable().textContent).toContain('3 / 3');

  // Filter 42 -> 22: must reset to 1/2
  await renderLedger(state, 'lc-grp-');
  expect(dataRows(lcTable())).toHaveLength(20);
  expect(lcTable().textContent).toContain('1 / 2');

  // Immutable filter clamp: 2/2 -> shrink 22 -> 20 (hide pager) -> grow 21 (stay 1/2)
  await act(async () => getByRole(lcTable(), 'button', { name: '下一页' }).click());
  expect(lcTable().textContent).toContain('2 / 2');
  const lc20: MistState = { ...state };
  (lc20 as MistState & { letterOfCredits?: MistLetterOfCredit[] }).letterOfCredits = [...grpLcs.slice(0, 20), ...othLcs];
  await renderLedger(lc20, 'lc-grp-');
  expect(queryByRole(lcTable(), 'button', { name: '下一页' })).toBeNull();
  const lc21: MistState = { ...state };
  (lc21 as MistState & { letterOfCredits?: MistLetterOfCredit[] }).letterOfCredits = [...grpLcs.slice(0, 21), ...othLcs];
  await renderLedger(lc21, 'lc-grp-');
  expect(dataRows(lcTable())).toHaveLength(20);
  expect(lcTable().textContent).toContain('1 / 2');

  // LC-payment orders table: 22 -> 1/2 -> 2/2 (2 rows) -> 20 (hide) -> 21 (1/2)
  expect(dataRows(ordTable())).toHaveLength(20);
  expect(ordTable().textContent).toContain('1 / 2');
  await act(async () => getByRole(ordTable(), 'button', { name: '下一页' }).click());
  expect(dataRows(ordTable())).toHaveLength(2);
  expect(ordTable().textContent).toContain('2 / 2');
  const baseOthers = state.orders.filter(o => !o.id.startsWith('lc-ord-'));
  await renderLedger({ ...lc21, orders: [...baseOthers, ...lcOrders.slice(0, 20)] }, 'lc-grp-');
  expect(queryByRole(ordTable(), 'button', { name: '下一页' })).toBeNull();
  await renderLedger({ ...lc21, orders: [...baseOthers, ...lcOrders.slice(0, 21)] }, 'lc-grp-');
  expect(dataRows(ordTable())).toHaveLength(20);
  expect(ordTable().textContent).toContain('1 / 2');
});

it('W145: captures opened expectedRevision across background bumps, advances monotonically, honours consumedRevisionRef, and omits invalid/missing revisions', async () => {
  const state = buildState();
  wsMock.state = state;
  const opened: ModuleEditorSpec[] = [];
  const run = vi.fn();
  const render = (workspace: { id: string; revision: number } | undefined) => {
    wsMock.workspace = workspace;
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'customs' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <LetterOfCreditLedger
                state={state}
                domain="garment"
                needle=""
                can={true}
                locked={false}
                loading={false}
                open={spec => opened.push(spec)}
                run={run}
                onOrder={vi.fn()}
                onShipment={vi.fn()}
              />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
  };

  // Select lc-1 at revision 0, bump background to 5 -> lc.cancel sends expectedRevision: 0 and retains on failure
  render({ id: 'ws-lc-1', revision: 0 });
  const row = getAllByRole(getByRole(host, 'table', { name: '信用证台账' }), 'row').find(r => r.textContent?.includes('LC-UI-001'))!;
  await act(async () => row.click());
  await act(async () => getByRole(host, 'button', { name: '注销信用证', exact: true }).click());
  const cancelSpec = opened.at(-1)!;
  render({ id: 'ws-lc-1', revision: 5 });
  run.mockRejectedValueOnce(new Error('版本冲突'));
  await expect(cancelSpec.submit({ date: '2026-10-18', reason: '取消' })).rejects.toThrow('版本冲突');
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'lc.cancel' }), { expectedRevision: 0 });

  // Retry succeeds with receipt.revision: 7 while prop regresses to 2 -> next open sends 7
  run.mockResolvedValueOnce({ revision: 7 });
  await cancelSpec.submit({ date: '2026-10-18', reason: '取消' });
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'lc.cancel' }), { expectedRevision: 0 });

  render({ id: 'ws-lc-1', revision: 2 });
  await act(async () => getByRole(host, 'button', { name: '登记修改书', exact: true }).click());
  const amendSpec = opened.at(-1)!;
  run.mockResolvedValueOnce({});
  await amendSpec.submit({ ...amendSpec.initialValues, amount: '55000' });
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'lc.amend' }), { expectedRevision: 7 });

  // Missing receipt.revision consumed 7 -> while prop stays 7, next open omits expectedRevision (single-arg call)
  const withOrder = (spec: ModuleEditorSpec) => {
    const orderKey = spec.fields.find(f => f.key.startsWith('order:'))?.key;
    const baseDay = String(spec.initialValues.issueDate || '2026-10-18');
    return { ...spec.initialValues, ...(orderKey ? { [orderKey]: true } : {}), amount: '100', availableBy: 'sight', issueDate: baseDay, latestShipmentDate: baseDay, expiryDate: baseDay };
  };
  render({ id: 'ws-lc-1', revision: 7 });
  await act(async () => getByRole(host, 'button', { name: '登记信用证', exact: true }).click());
  const createSpec1 = opened.at(-1)!;
  run.mockResolvedValueOnce({});
  await createSpec1.submit(withOrder(createSpec1));
  expect(run.mock.calls.at(-1)).toHaveLength(1);

  // Strictly greater revision (8 > 7) clears consumedRevisionRef
  render({ id: 'ws-lc-1', revision: 8 });
  await act(async () => getByRole(host, 'button', { name: '登记信用证', exact: true }).click());
  const createSpec2 = opened.at(-1)!;
  run.mockResolvedValueOnce({ revision: 9 });
  await createSpec2.submit(withOrder(createSpec2));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'lc.save' }), { expectedRevision: 8 });

  // Invalid revision (-1) omits expectedRevision
  render({ id: 'ws-lc-2', revision: -1 });
  await act(async () => getByRole(host, 'button', { name: '登记信用证', exact: true }).click());
  run.mockResolvedValueOnce({});
  const createSpec3 = opened.at(-1)!;
  await createSpec3.submit(withOrder(createSpec3));
  expect(run.mock.calls.at(-1)).toHaveLength(1);
});
