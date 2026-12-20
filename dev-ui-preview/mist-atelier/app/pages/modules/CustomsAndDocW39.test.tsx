// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getAllByRole, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { applyMistCommand, createMistState, type MistCommand, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { FulfillmentCustoms, FulfillmentDocument, FulfillmentShipment } from '../../../../../server/src/shared/mistFulfillment';
import type { CustomsDeclarationItem } from '../../../../../server/src/shared/mistCustomsDeclaration';
import type { MistLetterOfCredit } from '../../../../../server/src/shared/mistLetterOfCredit';
import { Nav } from '../../nav';
import { MistPresentedErrorContext } from '../../runtime/errorPresentation';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';

const store = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'workspace', revision: 1 },
  loading: false,
  error: '',
  saving: false,
  pending: null,
  run: vi.fn(),
  refresh: vi.fn(),
  uploadFile: vi.fn(),
  downloadFile: vi.fn(),
  readFile: vi.fn(),
}));
const session = vi.hoisted(() => ({ denied: new Set<string>(), sessionKey: 'w39-session', userId: 'ops' }));

vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => store }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: session.userId, displayName: '单证 林' },
    sessionKey: session.sessionKey,
    hasPermission: (p: string) => !session.denied.has(p),
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

import { DocumentCenterPage, voidBlocker } from './DocumentCenterPage';
import { CustomsClassificationLedger, CustomsItemsBlock, safeCustomsItemMinor } from './CustomsDeclarationPanel';
import { LetterOfCreditLedger } from './LetterOfCredits';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

const makeShipment = (id: string, patch: Partial<FulfillmentShipment> = {}): FulfillmentShipment => ({
  id,
  code: id.toUpperCase(),
  customerId: 'c-1',
  customer: 'Northwind Atelier',
  domain: 'garment',
  consignee: 'Northwind DC',
  mode: 'sea',
  portOfLoading: '上海',
  portOfDischarge: 'Gothenburg',
  incoterm: 'FOB',
  plannedDate: '2026-10-25',
  booking: '',
  lines: [
    { orderId: 'o-1', lineId: 'l-1', productionId: 'p-1', quantity: 10, factoryConfirmedAt: '2026-10-09' },
    { orderId: 'o-2', lineId: 'l-2', productionId: 'p-2', quantity: 5, factoryConfirmedAt: '2026-10-09' },
  ],
  note: '',
  fileIds: [],
  state: 'preparing',
  requestedBy: '业务',
  requesterId: 'biz-1',
  createdAt: '2026-10-08T08:00:00Z',
  ...patch,
});

const makeDoc = (id: string, type: FulfillmentDocument['type'], patch: Partial<FulfillmentDocument> = {}): FulfillmentDocument => ({
  id,
  shipmentId: 's-1',
  orderId: type === 'CI' || type === 'DFT' ? 'o-1' : '',
  type,
  number: `${type}-${id}`,
  version: 1,
  title: `${type} 标题`,
  dueDate: type === 'CI' ? '2026-11-10' : '',
  content: '正文',
  fileIds: ['file-1'],
  status: 'issued',
  createdAt: '2026-10-10T08:00:00Z',
  issuedAt: '2026-10-11T08:00:00Z',
  actor: '单证 林',
  ...patch,
});

const makeCustomsItem = (no: number, amount: number, currency = 'USD'): CustomsDeclarationItem => ({
  no,
  classificationId: `hs-${no}`,
  lineKeys: [`l-${no}:p-${no}`],
  styles: [`ST-${no}`],
  hsCode: '6202930000',
  declaredName: `测试商品 ${no}`,
  elements: '0|0|机织|大衣|女式|100%涤纶|无品牌|货号ST',
  quantity: 10,
  unit: '件',
  legalQty: 10,
  legalUnit: '件',
  secondQty: 12,
  secondUnit: '千克',
  unitPrice: Number((amount / 10).toFixed(2)),
  amount,
  currency,
  origin: '中国',
  destination: '瑞典',
});

function baseState(): MistState {
  const s = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-18T02:00:00Z', actorName: '单证 林' }, 'empty');
  s.orders.push(
    { id: 'o-1', code: 'SO-W39-1', type: 'garment', customerId: 'c-1', customer: 'Northwind Atelier', currency: 'USD', governance: { status: 'approved', contract: { paymentMethod: 'LC' } } } as never,
    { id: 'o-2', code: 'SO-W39-2', type: 'garment', customerId: 'c-1', customer: 'Northwind Atelier', currency: 'USD', governance: { status: 'approved', contract: { paymentMethod: 'TT' } } } as never,
  );
  s.orderLines.push(
    { id: 'l-1', orderId: 'o-1', name: '羊毛大衣', style: 'ST-1', img: 'coat', qty: 10, unit: '件', price: 10, made: 10, qc: 10 } as never,
    { id: 'l-2', orderId: 'o-2', name: '风衣', style: 'ST-2', img: 'coat', qty: 5, unit: '件', price: 20, made: 5, qc: 5 } as never,
  );
  s.fulfillment.shipments.push(makeShipment('s-1'));
  s.fulfillment.packing.push(
    { id: 'pk-1', shipmentId: 's-1', lineId: 'l-1', productionId: 'p-1', carton: '1', quantity: 10, netWeight: 10, grossWeight: 12, volume: 0.2, note: '' },
    { id: 'pk-2', shipmentId: 's-1', lineId: 'l-2', productionId: 'p-2', carton: '2', quantity: 5, netWeight: 5, grossWeight: 6, volume: 0.1, note: '' },
  );
  s.fulfillment.customsClassifications = [
    {
      id: 'hs-1',
      code: 'HSC-0001',
      family: 'garment',
      hsCode: '6202930000',
      declaredName: '女式化纤制大衣',
      brandType: '0',
      preference: '0',
      elements: ['机织', '大衣', '女式', '100%涤纶', '无品牌'],
      legalUnit: '件',
      secondUnit: '千克',
      styles: ['ST-1', 'ST-2'],
      note: '',
      createdAt: '2026-10-10T00:00:00Z',
      actor: '单证 林',
    },
  ];
  return s;
}

function renderNode(node: React.ReactNode, route: { view: string; id?: string; section?: string } = { view: 'document-center' }) {
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <MistPresentedErrorContext.Provider value={undefined}>{node}</MistPresentedErrorContext.Provider>
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
}

beforeEach(() => {
  session.denied = new Set();
  store.state = baseState();
  store.workspace = { id: 'workspace', revision: 1 };
  store.error = '';
  store.loading = false;
  store.saving = false;
  store.pending = null;
  store.run.mockReset();
  store.run.mockResolvedValue({ result: {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('W39-2.1: DocumentCenterPage voidBlocker 与作废按钮前置提示', () => {
  it('blocks CI voiding upfront for issued same-order DFT, active claims, customer credits, and active credit applications', () => {
    const st = store.state!;
    const ci = makeDoc('ci-1', 'CI', { invoiceId: 'inv-1' });
    st.fulfillment.documents.push(ci);
    st.invoices.push({
      id: 'inv-1',
      code: 'CI-ci-1',
      orderId: 'o-1',
      order: 'SO-W39-1',
      customer: 'Northwind Atelier',
      due: '2026-11-10',
      amount: 100,
      open: 100,
      currency: 'USD',
    });

    // Clean CI -> allowed
    expect(voidBlocker(st, ci)).toBe('');

    // 1. Draft DFT or other-order issued DFT does NOT block
    const dftOther = makeDoc('dft-o2', 'DFT', { orderId: 'o-2', status: 'issued' });
    const dftDraft = makeDoc('dft-draft', 'DFT', { orderId: 'o-1', status: 'draft' });
    st.fulfillment.documents.push(dftOther, dftDraft);
    expect(voidBlocker(st, ci)).toBe('');

    // Issued same-order DFT -> blocks both helper and UI button
    const dftIssued = makeDoc('dft-1', 'DFT', { orderId: 'o-1', status: 'issued' });
    st.fulfillment.documents.push(dftIssued);
    expect(voidBlocker(st, ci)).toBe('该订单已有已签发汇票，请先作废对应汇票');
    renderNode(<DocumentCenterPage />, { view: 'document-center', id: 'ci-1' });
    let detail = host.querySelector('[data-document-detail="ci-1"]') as HTMLElement;
    expect((getByRole(detail, 'button', { name: '作废当前版本' }) as HTMLButtonElement).disabled).toBe(true);
    expect(detail.textContent).toContain('该订单已有已签发汇票，请先作废对应汇票');

    // Void DFT -> unblocked
    dftIssued.status = 'void';
    expect(voidBlocker(st, ci)).toBe('');

    // 2. Cancelled claim does NOT block, active claim DOES block
    st.platform.claims.push({
      id: 'cl-cancel',
      code: 'CLM-0',
      orderId: 'o-1',
      invoiceId: 'inv-1',
      customerId: 'c-1',
      problem: '旧误报',
      state: 'Cancelled',
      fileIds: [],
      createdAt: '2026-10-12T00:00:00Z',
    } as never);
    expect(voidBlocker(st, ci)).toBe('');

    st.platform.claims.push({
      id: 'cl-open',
      code: 'CLM-1',
      orderId: 'o-1',
      invoiceId: 'inv-1',
      customerId: 'c-1',
      problem: '品质索赔',
      state: 'Open',
      fileIds: [],
      createdAt: '2026-10-13T00:00:00Z',
    } as never);
    expect(voidBlocker(st, ci)).toBe('CI 已有索赔或贷项事实，请先走财务更正');
    store.state = { ...st };
    renderNode(<DocumentCenterPage />, { view: 'document-center', id: 'ci-1' });
    detail = host.querySelector('[data-document-detail="ci-1"]') as HTMLElement;
    expect((getByRole(detail, 'button', { name: '作废当前版本' }) as HTMLButtonElement).disabled).toBe(true);
    expect(detail.textContent).toContain('CI 已有索赔或贷项事实，请先走财务更正');

    // 3. Direct sourceInvoiceId customer credit blocks even if claim list has no active claim
    st.platform.claims = [];
    st.platform.credits.push({
      id: 'cr-1',
      code: 'CR-1',
      claimId: 'cl-gone',
      dispositionId: 'd-1',
      customerId: 'c-1',
      currency: 'USD',
      amount: 10,
      createdAt: '2026-10-14T00:00:00Z',
      sourceInvoiceId: 'inv-1',
    });
    expect(voidBlocker(st, ci)).toBe('CI 已有索赔或贷项事实，请先走财务更正');
    st.platform.credits = [];

    // 4. Active creditApplication blocks; reversed-payment creditApplication does NOT block
    st.platform.creditApplications.push({
      id: 'ca-1',
      creditId: 'cr-other',
      invoiceId: 'inv-1',
      amount: 15,
      at: '2026-10-14T00:00:00Z',
      actor: '财务',
    });
    expect(voidBlocker(st, ci)).toBe('CI 已有索赔或贷项事实，请先走财务更正');

    st.platform.creditApplications = [
      {
        id: 'ca-rev',
        creditId: 'cr-other',
        invoiceId: 'inv-1',
        paymentId: 'pay-1',
        amount: 15,
        at: '2026-10-14T00:00:00Z',
        actor: '财务',
      },
    ];
    st.payments.push({ id: 'pay-rev', reversalOf: 'pay-1', amount: -15, currency: 'USD' } as never);
    expect(voidBlocker(st, ci)).toBe('');

    // 5. Paid/allocated CI still reports payment blocker
    st.invoices[0].open = 60;
    expect(voidBlocker(st, ci)).toBe('CI 已有收款，请先走财务更正');
  });

  it('clears voided or unlinked siDocumentId end-to-end via applyMistCommand and never auto-reselects an unlinked SI on reopen', async () => {
    const st = store.state!;
    st.fulfillment.documents.push(
      makeDoc('si-void', 'SI', { status: 'void', number: 'SI-OLD' }),
      makeDoc('si-active', 'SI', { status: 'issued', number: 'SI-ACTIVE' }),
      makeDoc('bl-1', 'BL', {
        status: 'draft',
        number: 'BL-1',
        bl: { blNo: 'COSU001', kind: 'telex', originals: 0, siDocumentId: 'si-void', updatedAt: '2026-10-12T00:00:00Z', updatedBy: '单证 林' },
      }),
    );

    let seq = 0;
    store.run.mockImplementation(async (command: MistCommand) => {
      const applied = applyMistCommand(store.state!, command, {
        id: () => `w39-ui-${++seq}`,
        now: '2026-10-18T02:00:00Z',
        actorId: 'ops',
        actorName: '单证 林',
        can: () => true,
      });
      store.state = applied.state;
      return { result: applied.result };
    });

    // 1. Detail view hides voided SI number and shows 未关联; saving clears voided siDocumentId in real state
    renderNode(<DocumentCenterPage />, { view: 'document-center', id: 'bl-1' });
    let detail = host.querySelector('[data-document-detail="bl-1"]') as HTMLElement;
    expect(detail.textContent).not.toContain('SI-OLD');
    expect(detail.textContent).toContain('未关联');

    await act(async () => getByRole(detail, 'button', { name: '提单信息' }).click());
    let dialog = getByRole(document.body, 'dialog');
    expect((getByRole(dialog, 'combobox', { name: '提单补料' }) as HTMLSelectElement).value).toBe('');
    await act(async () => getByRole(dialog, 'button', { name: '保存' }).click());

    expect(store.run).toHaveBeenCalledTimes(1);
    expect(store.run.mock.calls[0][0]).toMatchObject({
      type: 'fulfillment.documents.bl',
      payload: { id: 'bl-1', blNo: 'COSU001', kind: 'telex', originals: 0, siDocumentId: '' },
    });
    expect(store.state!.fulfillment.documents.find(d => d.id === 'bl-1')!.bl?.siDocumentId).toBeUndefined();

    // 2. Bind active SI, then explicitly switch back to 未关联 -> real state clears it & reopen keeps it empty
    renderNode(<DocumentCenterPage />, { view: 'document-center', id: 'bl-1' });
    detail = host.querySelector('[data-document-detail="bl-1"]') as HTMLElement;
    await act(async () => getByRole(detail, 'button', { name: '提单信息' }).click());
    dialog = getByRole(document.body, 'dialog');
    const siSelect = getByRole(dialog, 'combobox', { name: '提单补料' }) as HTMLSelectElement;
    expect(siSelect.value).toBe('');
    act(() => fireEvent.change(siSelect, { target: { value: 'si-active' } }));
    await act(async () => getByRole(dialog, 'button', { name: '保存' }).click());
    expect(store.state!.fulfillment.documents.find(d => d.id === 'bl-1')!.bl?.siDocumentId).toBe('si-active');

    renderNode(<DocumentCenterPage />, { view: 'document-center', id: 'bl-1' });
    detail = host.querySelector('[data-document-detail="bl-1"]') as HTMLElement;
    expect(detail.textContent).toContain('SI-ACTIVE');
    await act(async () => getByRole(detail, 'button', { name: '提单信息' }).click());
    dialog = getByRole(document.body, 'dialog');
    const siSelect2 = getByRole(dialog, 'combobox', { name: '提单补料' }) as HTMLSelectElement;
    expect(siSelect2.value).toBe('si-active');
    act(() => fireEvent.change(siSelect2, { target: { value: '' } }));
    await act(async () => getByRole(dialog, 'button', { name: '保存' }).click());
    expect(store.run.mock.calls.at(-1)![0]).toMatchObject({
      type: 'fulfillment.documents.bl',
      payload: { id: 'bl-1', siDocumentId: '' },
    });
    expect(store.state!.fulfillment.documents.find(d => d.id === 'bl-1')!.bl?.siDocumentId).toBeUndefined();

    // Reopening the dialog MUST stay at '' (未关联) instead of auto-reselecting the single active SI
    renderNode(<DocumentCenterPage />, { view: 'document-center', id: 'bl-1' });
    detail = host.querySelector('[data-document-detail="bl-1"]') as HTMLElement;
    expect(detail.textContent).not.toContain('SI-ACTIVE');
    await act(async () => getByRole(detail, 'button', { name: '提单信息' }).click());
    dialog = getByRole(document.body, 'dialog');
    expect((getByRole(dialog, 'combobox', { name: '提单补料' }) as HTMLSelectElement).value).toBe('');
  });
});

describe('W39-2.2: CustomsDeclarationPanel 已申报锁、同步防双击锁与整数分总价', () => {
  it('locks per-row adjust and regenerate actions when customs status is submitted, matching cleared and backend rules', () => {
    const st = store.state!;
    const customs: FulfillmentCustoms = {
      id: 'cus-sub',
      shipmentId: 's-1',
      code: 'CUS-SUB',
      status: 'submitted',
      declarationNo: 'D-2026-001',
      broker: '上港报关',
      hsCode: '6202930000',
      origin: '中国',
      tradeMode: '一般贸易',
      declaredAt: '2026-10-15',
      clearedAt: '',
      evidence: '',
      fileIds: [],
      note: '',
      items: [makeCustomsItem(1, 100)],
      itemsAt: '2026-10-14T08:00:00Z',
      itemsBy: '单证 林',
    };
    const runMock = vi.fn().mockResolvedValue({});
    const openMock = vi.fn();

    renderNode(
      <CustomsItemsBlock
        record={customs}
        state={st}
        can
        locked={false}
        run={runMock}
        open={openMock}
        onClassify={vi.fn()}
      />,
      { view: 'customs' },
    );

    // Per-row adjust button MUST NOT be available on submitted customs
    expect(queryByRole(host, 'button', { name: '调整商品项 1' })).toBeNull();
    // Regenerate button MUST be disabled with explicit return-to-draft hint
    const regenBtn = getByRole(host, 'button', { name: '重新生成商品项' }) as HTMLButtonElement;
    expect(regenBtn.disabled).toBe(true);
    expect(host.textContent).toContain('已申报的报关记录不可改动，请先由后勤退回草稿');
    act(() => regenBtn.click());
    expect(runMock).not.toHaveBeenCalled();
  });

  it('prevents concurrent duplicate dispatches via sync token lockRef and unconditionally releases lock on resolve, reject, sync throw, and record switch', async () => {
    const st = store.state!;
    const makeDraftCustoms = (id: string): FulfillmentCustoms => ({
      id,
      shipmentId: 's-1',
      code: id.toUpperCase(),
      status: 'draft',
      declarationNo: '',
      broker: '上港报关',
      hsCode: '6202930000',
      origin: '中国',
      tradeMode: '一般贸易',
      declaredAt: '',
      clearedAt: '',
      evidence: '',
      fileIds: [],
      note: '',
      items: [makeCustomsItem(1, 100)],
      itemsAt: '2026-10-14T08:00:00Z',
      itemsBy: '单证 林',
    });

    let resolveFirst!: () => void;
    let rejectSecond!: (err: Error) => void;
    const runMock = vi
      .fn<(cmd: MistCommand) => Promise<unknown>>()
      .mockImplementationOnce(() => new Promise<void>(resolve => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectSecond = reject; }))
      .mockImplementationOnce(() => { throw new Error('同步校验失败'); })
      .mockResolvedValue({});

    const c1 = makeDraftCustoms('cus-1');
    renderNode(
      <CustomsItemsBlock record={c1} state={st} can locked={false} run={runMock} open={vi.fn()} onClassify={vi.fn()} />,
      { view: 'customs' },
    );

    // 1. Rapid synchronous double-click before React re-renders -> run called ONLY ONCE
    const regenBtn = getByRole(host, 'button', { name: '重新生成商品项' });
    act(() => {
      regenBtn.click();
      regenBtn.click();
    });
    expect(runMock).toHaveBeenCalledTimes(1);

    // Resolve first -> lock releases -> second click dispatches
    await act(async () => {
      resolveFirst();
      await Promise.resolve();
    });

    act(() => {
      getByRole(host, 'button', { name: '重新生成商品项' }).click();
    });
    expect(runMock).toHaveBeenCalledTimes(2);

    // 2. Reject second -> error banner shown & lock unconditionally released
    await act(async () => {
      rejectSecond(new Error('后端超时'));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('后端超时');

    // 3. Synchronous throw -> caught, error banner shown & lock released immediately
    await act(async () => {
      getByRole(host, 'button', { name: '重新生成商品项' }).click();
      await Promise.resolve();
    });
    expect(runMock).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain('同步校验失败');

    // 4. Subsequent click after sync throw succeeds
    await act(async () => {
      getByRole(host, 'button', { name: '重新生成商品项' }).click();
      await Promise.resolve();
    });
    expect(runMock).toHaveBeenCalledTimes(4);
    expect(host.textContent).not.toContain('同步校验失败');

    // 5. Switch record while a pending promise rejects later -> stale rejection does not leak into new record
    let rejectStale!: (err: Error) => void;
    runMock.mockImplementationOnce(() => new Promise<void>((_res, rej) => { rejectStale = rej; }));
    act(() => {
      getByRole(host, 'button', { name: '重新生成商品项' }).click();
    });
    const c2 = makeDraftCustoms('cus-2');
    renderNode(
      <CustomsItemsBlock record={c2} state={st} can locked={false} run={runMock} open={vi.fn()} onClassify={vi.fn()} />,
      { view: 'customs' },
    );
    await act(async () => {
      rejectStale(new Error('旧记录延迟报错'));
      await Promise.resolve();
    });
    expect(host.textContent).not.toContain('旧记录延迟报错');
    expect((getByRole(host, 'button', { name: '重新生成商品项' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('computes multi-currency declaration totals with integer cents (mistMoneyMinor) without float drift', () => {
    const st = store.state!;
    const customs: FulfillmentCustoms = {
      id: 'cus-sum',
      shipmentId: 's-1',
      code: 'CUS-SUM',
      status: 'draft',
      declarationNo: '',
      broker: '上港报关',
      hsCode: '6202930000',
      origin: '中国',
      tradeMode: '一般贸易',
      declaredAt: '',
      clearedAt: '',
      evidence: '',
      fileIds: [],
      note: '',
      items: [
        makeCustomsItem(1, 0.1, 'USD'),
        makeCustomsItem(2, 0.2, 'USD'),
        makeCustomsItem(3, 19.99, 'USD'),
        makeCustomsItem(4, 19.99, 'USD'),
        makeCustomsItem(5, 19.99, 'USD'),
        makeCustomsItem(6, 0.1, 'EUR'),
        makeCustomsItem(7, 0.2, 'EUR'),
      ],
      itemsAt: '2026-10-14T08:00:00Z',
      itemsBy: '单证 林',
    };
    renderNode(
      <CustomsItemsBlock record={customs} state={st} can locked={false} run={vi.fn()} open={vi.fn()} onClassify={vi.fn()} />,
      { view: 'customs' },
    );
    expect(host.textContent).toContain('USD 60.27 / EUR 0.30');
  });

  it('displays dashes instead of silent zeros when package/weight fields are missing or item amount is invalid', () => {
    const st = store.state!;
    const customs: FulfillmentCustoms = {
      id: 'cus-missing',
      shipmentId: 's-1',
      code: 'CUS-MISS',
      status: 'draft',
      declarationNo: '',
      broker: '上港报关',
      hsCode: '6202930000',
      origin: '中国',
      tradeMode: '一般贸易',
      declaredAt: '',
      clearedAt: '',
      evidence: '',
      fileIds: [],
      note: '',
      items: [
        makeCustomsItem(1, Number.NaN, 'USD'),
        makeCustomsItem(2, 12.5, 'EUR'),
      ],
      itemsAt: '2026-10-14T08:00:00Z',
      itemsBy: '单证 林',
    };
    renderNode(
      <CustomsItemsBlock record={customs} state={st} can locked={false} run={vi.fn()} open={vi.fn()} onClassify={vi.fn()} />,
      { view: 'customs' },
    );
    expect(host.textContent).toContain('件数—毛重—净重—总价USD — / EUR 12.50');
    expect(host.textContent).not.toContain('NaN');
    expect(host.textContent).not.toContain('0 kg');
  });

  it('W87-Fix-C: handles 999999999999.996, 1e12, negative/NaN/Infinity, mixed currency degradation, and 1.005 precision consistently across rows and totals', () => {
    expect(safeCustomsItemMinor(999999999999.996)).toBeNull();
    expect(safeCustomsItemMinor(1e12)).toBeNull();
    expect(safeCustomsItemMinor(-5)).toBeNull();
    expect(safeCustomsItemMinor(Number.NaN)).toBeNull();
    expect(safeCustomsItemMinor(Number.POSITIVE_INFINITY)).toBeNull();
    expect(safeCustomsItemMinor(1.005)).toBe(BigInt(101));
    expect(safeCustomsItemMinor(0.005)).toBe(BigInt(1));
    expect(safeCustomsItemMinor(999999999999.99)).toBe(BigInt('99999999999999'));
    expect(safeCustomsItemMinor(999999999999.994)).toBe(BigInt('99999999999999'));
    expect(safeCustomsItemMinor(1e-7)).toBe(BigInt(0));

    const st = store.state!;
    const customs: FulfillmentCustoms = {
      id: 'cus-w87-money',
      shipmentId: 's-1',
      code: 'CUS-W87',
      status: 'draft',
      declarationNo: '',
      broker: '上港报关',
      hsCode: '6202930000',
      origin: '中国',
      tradeMode: '一般贸易',
      declaredAt: '',
      clearedAt: '',
      evidence: '',
      fileIds: [],
      note: '',
      items: [
        makeCustomsItem(1, 10, 'USD'),
        makeCustomsItem(2, 999999999999.996, 'USD'),
        makeCustomsItem(3, 1e12, 'GBP'),
        makeCustomsItem(4, 1.005, 'EUR'),
        makeCustomsItem(5, 1.005, 'EUR'),
        makeCustomsItem(6, 999999999999.99, 'CNY'),
        makeCustomsItem(7, 999999999999.99, 'CNY'),
      ],
      itemsAt: '2026-10-14T08:00:00Z',
      itemsBy: '单证 林',
    };
    renderNode(
      <CustomsItemsBlock record={customs} state={st} can locked={false} run={vi.fn()} open={vi.fn()} onClassify={vi.fn()} />,
      { view: 'customs' },
    );
    expect(host.textContent).toContain('USD — / GBP — / EUR 2.02 / CNY 1,999,999,999,999.98');
    // Row amounts MUST match total validation (no contradictory row display for oversized values)
    expect(host.textContent).not.toContain('999,999,999,999.996');
    expect(host.textContent).not.toContain('1,000,000,000,000.00');
  });

  it('W87-Fix-C: keeps per-record in-flight lock across A -> B -> A switches, resets after failure, and unlocks ws-1 -> ws-2 -> ws-1', async () => {
    const st = store.state!;
    const origWorkspace = store.workspace;
    const makeDraft = (id: string): FulfillmentCustoms => ({
      id,
      shipmentId: 's-1',
      code: id.toUpperCase(),
      status: 'draft',
      declarationNo: '',
      broker: '上港报关',
      hsCode: '6202930000',
      origin: '中国',
      tradeMode: '一般贸易',
      declaredAt: '',
      clearedAt: '',
      evidence: '',
      fileIds: [],
      note: '',
      items: [makeCustomsItem(1, 100)],
      itemsAt: '2026-10-14T08:00:00Z',
      itemsBy: '单证 林',
    });

    let rejectA!: (err: Error) => void;
    let rejectWs1!: (err: Error) => void;
    const runMock = vi
      .fn<(cmd: MistCommand) => Promise<unknown>>()
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectA = reject; }))
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectWs1 = reject; }))
      .mockResolvedValue({});

    const recA = makeDraft('cus-a');
    const recB = makeDraft('cus-b');
    try {
      store.workspace = { id: 'ws-1', revision: 1 };
      renderNode(
        <CustomsItemsBlock record={recA} state={st} can locked={false} run={runMock} open={vi.fn()} onClassify={vi.fn()} />,
        { view: 'customs' },
      );

      // Start in-flight request on A
      act(() => {
        getByRole(host, 'button', { name: '重新生成商品项' }).click();
      });
      expect(runMock).toHaveBeenCalledTimes(1);
      expect((getByRole(host, 'button', { name: '重新生成商品项' }) as HTMLButtonElement).disabled).toBe(true);

      // Switch to B -> B must remain unlocked
      renderNode(
        <CustomsItemsBlock record={recB} state={st} can locked={false} run={runMock} open={vi.fn()} onClassify={vi.fn()} />,
        { view: 'customs' },
      );
      expect((getByRole(host, 'button', { name: '重新生成商品项' }) as HTMLButtonElement).disabled).toBe(false);

      // Switch back to A while A is still in-flight -> A MUST stay locked and ignore clicks
      renderNode(
        <CustomsItemsBlock record={recA} state={st} can locked={false} run={runMock} open={vi.fn()} onClassify={vi.fn()} />,
        { view: 'customs' },
      );
      const btnA = getByRole(host, 'button', { name: '重新生成商品项' }) as HTMLButtonElement;
      expect(btnA.disabled).toBe(true);
      act(() => { btnA.click(); });
      expect(runMock).toHaveBeenCalledTimes(1);

      // Reject A -> shows error Banner & releases lock on A
      await act(async () => {
        rejectA(new Error('A记录失败'));
        await Promise.resolve();
      });
      expect(host.textContent).toContain('A记录失败');
      expect((getByRole(host, 'button', { name: '重新生成商品项' }) as HTMLButtonElement).disabled).toBe(false);

      // Start in-flight request on ws-1/cus-a -> switch to ws-2 -> switch back to ws-1 -> settle unlocks ws-1
      act(() => {
        getByRole(host, 'button', { name: '重新生成商品项' }).click();
      });
      expect(runMock).toHaveBeenCalledTimes(2);
      store.workspace = { id: 'ws-2', revision: 1 };
      renderNode(
        <CustomsItemsBlock record={recA} state={st} can locked={false} run={runMock} open={vi.fn()} onClassify={vi.fn()} />,
        { view: 'customs' },
      );
      expect((getByRole(host, 'button', { name: '重新生成商品项' }) as HTMLButtonElement).disabled).toBe(false);

      // Return to ws-1 after workspaceScopeKey switch -> [S1] inFlightIdsRef was cleared on workspace switch so button is UNLOCKED immediately (prevents permanent lockup); stale pre-switch rejection neither releases a new lock nor leaks error
      store.workspace = { id: 'ws-1', revision: 1 };
      renderNode(
        <CustomsItemsBlock record={recA} state={st} can locked={false} run={runMock} open={vi.fn()} onClassify={vi.fn()} />,
        { view: 'customs' },
      );
      expect((getByRole(host, 'button', { name: '重新生成商品项' }) as HTMLButtonElement).disabled).toBe(false);

      // Start a fresh request on ws-1 with a new token; settling the stale pre-switch request MUST NOT clear the new lock or leak stale error
      let resolveFresh!: () => void;
      runMock.mockImplementationOnce(() => new Promise<void>(resolve => { resolveFresh = resolve; }));
      act(() => {
        getByRole(host, 'button', { name: '重新生成商品项' }).click();
      });
      expect(runMock).toHaveBeenCalledTimes(3);
      expect((getByRole(host, 'button', { name: '重新生成商品项' }) as HTMLButtonElement).disabled).toBe(true);

      await act(async () => {
        rejectWs1(new Error('旧工作空间错误'));
        await Promise.resolve();
      });
      expect((getByRole(host, 'button', { name: '重新生成商品项' }) as HTMLButtonElement).disabled).toBe(true);
      expect(host.textContent).not.toContain('旧工作空间错误');

      await act(async () => {
        resolveFresh();
        await Promise.resolve();
      });
      expect((getByRole(host, 'button', { name: '重新生成商品项' }) as HTMLButtonElement).disabled).toBe(false);
    } finally {
      store.workspace = origWorkspace;
    }
  });

  it('W146: locks opened expectedRevision in CustomsItemsBlock (executeAction & adjustItemSpec) and CustomsClassificationLedger, including 0 boundary, retry, missing revision, and scope isolation', async () => {
    const origWorkspace = store.workspace;
    try {
      const st = store.state!;
      const item: CustomsDeclarationItem = {
        no: 1, hsCode: '6202930000', declaredName: '大衣', elements: '机织|大衣|女式|100%涤纶|无品牌',
        quantity: 10, unit: '件', legalQty: 10, legalUnit: '件', secondQty: 5, secondUnit: '千克',
        unitPrice: 100, amount: 1000, currency: 'USD', origin: 'CHN', destination: 'DEU',
      } as any;
      const rec: FulfillmentCustoms = {
        id: 'cus-w146', code: 'CD-W146', shipmentId: 's-1', status: 'draft', declarationNo: '',
        broker: '', hsCode: '6202.9300.00', origin: 'CHN', tradeMode: '一般贸易', declaredAt: '', clearedAt: '',
        evidence: '', note: '', fileIds: [], items: [item], createdAt: '2026-10-13T00:00:00Z',
      } as any;

      const openMock = vi.fn();
      const runMock = vi.fn();

      // 1. Legacy mock without revision -> single-arg executeAction
      store.workspace = { id: 'ws-c0' } as any;
      renderNode(
        <CustomsItemsBlock record={rec} state={st} can locked={false} run={runMock} open={openMock} onClassify={vi.fn()} />,
        { view: 'customs' },
      );
      runMock.mockResolvedValueOnce({ result: {} });
      await act(async () => { getByRole(host, 'button', { name: '重新生成商品项' }).click(); });
      expect(runMock.mock.calls.at(-1)!.length).toBe(1);

      // 2. revision=0 boundary on executeAction & adjustItemSpec (background advance before submit)
      runMock.mockClear();
      openMock.mockClear();
      store.workspace = { id: 'ws-c1', revision: 0 };
      renderNode(
        <CustomsItemsBlock record={rec} state={st} can locked={false} run={runMock} open={openMock} onClassify={vi.fn()} />,
        { view: 'customs' },
      );
      await act(async () => { getByRole(host, 'button', { name: '调整商品项 1' }).click(); });
      const adjustSpec = openMock.mock.calls[0][0];
      store.workspace = { id: 'ws-c1', revision: 7 };
      renderNode(
        <CustomsItemsBlock record={rec} state={st} can locked={false} run={runMock} open={openMock} onClassify={vi.fn()} />,
        { view: 'customs' },
      );
      runMock.mockRejectedValueOnce(new Error('版本冲突'));
      await expect(adjustSpec.submit(adjustSpec.initialValues)).rejects.toThrow('版本冲突');
      expect(runMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'fulfillment.customs.item.adjust' }),
        { expectedRevision: 0 },
      );
      runMock.mockResolvedValueOnce({ result: {} });
      await adjustSpec.submit(adjustSpec.initialValues);
      expect(runMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'fulfillment.customs.item.adjust' }),
        { expectedRevision: 0 },
      );

      // Scope switch rejects stale dialog submission
      store.workspace = { id: 'ws-c2', revision: 3 };
      renderNode(
        <CustomsItemsBlock record={rec} state={st} can locked={false} run={runMock} open={openMock} onClassify={vi.fn()} />,
        { view: 'customs' },
      );
      await expect(adjustSpec.submit(adjustSpec.initialValues)).rejects.toThrow('报关资料已更新');

      // 2b. [N3] CD / CDA generation via executeAction carry opened expectedRevision (incl. 0)
      const prevCompanyProfile = st.settings.companyProfile;
      st.settings.companyProfile = { legalName: '测试出口公司' } as any;
      try {
        runMock.mockClear();
        store.workspace = { id: 'ws-c1', revision: 0 };
        renderNode(
          <CustomsItemsBlock record={rec} state={st} can locked={false} run={runMock} open={openMock} onClassify={vi.fn()} />,
          { view: 'customs' },
        );
        const cdBtn = getByRole(host, 'button', { name: '生成报关单草稿' }) as HTMLButtonElement;
        const cdaBtn = getByRole(host, 'button', { name: '生成报关委托书' }) as HTMLButtonElement;
        expect(cdBtn.disabled).toBe(false);
        expect(cdaBtn.disabled).toBe(false);
        runMock.mockResolvedValueOnce({ result: {}, revision: 1 });
        await act(async () => { cdBtn.click(); });
        expect(runMock).toHaveBeenLastCalledWith(
          { type: 'fulfillment.documents.generate', payload: { shipmentId: 's-1', type: 'CD' } },
          { expectedRevision: 0 },
        );
        runMock.mockResolvedValueOnce({ result: {}, revision: 2 });
        await act(async () => { cdaBtn.click(); });
        expect(runMock).toHaveBeenLastCalledWith(
          { type: 'fulfillment.documents.generate', payload: { shipmentId: 's-1', type: 'CDA' } },
          { expectedRevision: 1 },
        );
      } finally {
        st.settings.companyProfile = prevCompanyProfile;
      }

      // 3. CustomsClassificationLedger create + void dialogs lock opened expectedRevision and [S2] react to sessionKey switch
      const prevSessionKey = session.sessionKey;
      const stWithCls = structuredClone(st);
      stWithCls.fulfillment.customsClassifications = [
        { id: 'cls-w146', code: 'HS-W146', family: 'garment', hsCode: '6202930000', declaredName: '女大衣', styles: ['ST-1'], brandType: '0', preference: '0', elements: ['机织', '大衣', '女式', '100%涤纶', '无品牌'], legalUnit: '件', secondUnit: '千克', note: '', createdAt: '2026-10-13T00:00:00Z' } as any,
      ];
      try {
        openMock.mockClear();
        runMock.mockClear();
        session.sessionKey = 'hs-s1';
        store.workspace = { id: 'ws-hs', revision: 4 };
        renderNode(
          <CustomsClassificationLedger state={stWithCls} domain="garment" needle="" can locked={false} open={openMock} run={runMock} scopeKey="s1" />,
          { view: 'customs' },
        );
        await act(async () => { getAllByRole(host, 'button', { name: '新建归类' })[0].click(); });
        const clsSpec = openMock.mock.calls[0][0];
        store.workspace = { id: 'ws-hs', revision: 11 };
        renderNode(
          <CustomsClassificationLedger state={stWithCls} domain="garment" needle="" can locked={false} open={openMock} run={runMock} scopeKey="s1" />,
          { view: 'customs' },
        );
        runMock.mockResolvedValueOnce({ result: {} });
        await clsSpec.submit({ ...clsSpec.initialValues, hsCode: '6202930000', declaredName: '女大衣', styles: 'ST-1' });
        expect(runMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ type: 'fulfillment.customs.classify.save' }),
          { expectedRevision: 4 },
        );

        // [N3] classify.void locks opened expectedRevision (advances to 11 cleared consumed 4)
        openMock.mockClear();
        await act(async () => { getByRole(host, 'button', { name: '作废此条 HS-W146' }).click(); });
        const voidSpec = openMock.mock.calls[0][0];
        store.workspace = { id: 'ws-hs', revision: 15 };
        renderNode(
          <CustomsClassificationLedger state={stWithCls} domain="garment" needle="" can locked={false} open={openMock} run={runMock} scopeKey="s1" />,
          { view: 'customs' },
        );
        runMock.mockResolvedValueOnce({ result: {} });
        await voidSpec.submit({ reason: '编码停用' });
        expect(runMock).toHaveBeenLastCalledWith(
          { type: 'fulfillment.customs.classify.void', payload: { id: 'cls-w146', reason: '编码停用' } },
          { expectedRevision: 11 },
        );

        // [S2] sessionKey change (even with identical scopeKey prop) invalidates stale dialog submission
        openMock.mockClear();
        await act(async () => { getAllByRole(host, 'button', { name: '新建归类' })[0].click(); });
        const clsSpec2 = openMock.mock.calls[0][0];
        session.sessionKey = 'hs-s2';
        renderNode(
          <CustomsClassificationLedger state={stWithCls} domain="garment" needle="" can locked={false} open={openMock} run={runMock} scopeKey="s1" />,
          { view: 'customs' },
        );
        await expect(clsSpec2.submit({ ...clsSpec2.initialValues, hsCode: '6202930000', declaredName: '女大衣', styles: 'ST-1' })).rejects.toThrow('工作区已切换');
      } finally {
        session.sessionKey = prevSessionKey;
      }
    } finally {
      store.workspace = origWorkspace;
    }
  });
});

describe('W39-2.3: LetterOfCredits 不符点处理与关联水单并列展示及注销锁附件', () => {
  it('renders both discrepancyAction and linked bank receipt codes together in the follow-up column, and hides upload on cancelled L/C', async () => {
    const st = store.state!;
    const lcActive: MistLetterOfCredit = {
      id: 'lc-w39-1',
      code: 'LC-2026-0001',
      lcNo: 'LC-W39-BOTH',
      customerId: 'c-1',
      customer: 'Northwind Atelier',
      orderIds: ['o-1'],
      issuingBank: 'Nordea Bank',
      advisingBank: '中国银行',
      confirmed: false,
      availableBy: 'sight',
      usanceDays: 0,
      currency: 'USD',
      amount: 50000,
      tolerancePct: 0,
      issueDate: '2026-09-20',
      latestShipmentDate: '2026-10-25',
      expiryDate: '2026-11-15',
      expiryPlace: '中国',
      presentationDays: 21,
      partialShipment: true,
      transhipment: false,
      documentsRequired: '',
      note: '',
      fileIds: [],
      amendments: [],
      createdAt: '2026-09-20T00:00:00Z',
      actor: '单证 林',
      presentations: [
        {
          id: 'p-both',
          no: 1,
          shipmentId: 's-1',
          shipmentCode: 'S-1',
          shipmentDate: '2026-10-12',
          presentedAt: '2026-10-14',
          deadline: '2026-11-02',
          amount: 20000,
          documents: 'CI, PL, BL',
          autoDiscrepancies: [],
          discrepancies: '装箱单件数差异',
          discrepancyAction: {
            kind: 'waiverRequested',
            date: '2026-10-15',
            at: '2026-10-15T08:00:00Z',
            actor: '单证 林',
            note: '已联系申请人接受不符点',
          },
          result: 'honoured',
          honouredAmount: 19800,
          receiptIds: ['rec-1', 'rec-2'],
          history: [],
          createdAt: '2026-10-14T08:00:00Z',
          actor: '单证 林',
        },
        {
          id: 'p-only-receipt',
          no: 2,
          shipmentId: 's-2',
          shipmentCode: 'S-2',
          shipmentDate: '2026-10-15',
          presentedAt: '2026-10-16',
          deadline: '2026-11-05',
          amount: 10000,
          documents: 'CI, PL, BL',
          autoDiscrepancies: [],
          discrepancies: '',
          result: 'honoured',
          honouredAmount: 10000,
          receiptIds: ['rec-3'],
          history: [],
          createdAt: '2026-10-16T08:00:00Z',
          actor: '单证 林',
        },
      ],
    };
    const lcCancelled: MistLetterOfCredit = {
      ...lcActive,
      id: 'lc-w39-cancelled',
      code: 'LC-2026-0002',
      lcNo: 'LC-W39-CANCELLED',
      presentations: [],
      cancelled: { date: '2026-10-17', reason: '改用电汇', at: '2026-10-17T08:00:00Z', actor: '单证 林' },
    };
    (st as MistState & { letterOfCredits?: MistLetterOfCredit[] }).letterOfCredits = [lcActive, lcCancelled];
    st.receipts = [
      { id: 'rec-1', code: 'BR-W39-001', date: '2026-10-17', payer: 'Nordea Bank', amount: 10000, remaining: 10000, currency: 'USD', ref: 'R1', state: 'unmatched' },
      { id: 'rec-2', code: 'BR-W39-002', date: '2026-10-18', payer: 'Nordea Bank', amount: 9800, remaining: 9800, currency: 'USD', ref: 'R2', state: 'unmatched' },
      { id: 'rec-3', code: 'BR-W39-003', date: '2026-10-18', payer: 'Nordea Bank', amount: 10000, remaining: 10000, currency: 'USD', ref: 'R3', state: 'unmatched' },
    ];

    renderNode(
      <LetterOfCreditLedger
        state={st}
        domain="garment"
        needle=""
        can
        locked={false}
        loading={false}
        open={vi.fn()}
        run={vi.fn()}
        onOrder={vi.fn()}
        onShipment={vi.fn()}
      />,
      { view: 'customs' },
    );

    const ledger = getByRole(host, 'table', { name: '信用证台账' });
    const row1 = getAllByRole(ledger, 'row').slice(1).find(tr => tr.textContent?.includes('LC-W39-BOTH')) as HTMLElement;
    await act(async () => row1.click());

    const presTable = getByRole(host, 'table', { name: 'LC-W39-BOTH 交单记录' });
    const p1Row = getAllByRole(presTable, 'row').slice(1).find(tr => tr.textContent?.includes('第 1 次')) as HTMLElement;
    expect(p1Row.textContent).toContain('已请申请人接受 · 2026-10-15');
    expect(p1Row.textContent).toContain('BR-W39-001、BR-W39-002');

    const p2Row = getAllByRole(presTable, 'row').slice(1).find(tr => tr.textContent?.includes('第 2 次')) as HTMLElement;
    expect(p2Row.textContent).toContain('BR-W39-003');

    // Switch to cancelled LC -> no file upload button rendered in 附件 block
    const row2 = getAllByRole(ledger, 'row').slice(1).find(tr => tr.textContent?.includes('LC-W39-CANCELLED')) as HTMLElement;
    await act(async () => row2.click());
    const cancelledDetail = host.querySelector('[data-lc-detail="lc-w39-cancelled"]') as HTMLElement;
    expect(cancelledDetail.querySelector('input[type="file"]')).toBeNull();
  });

  it('W178: renders dynamic actionError verbatim inside Banner in en-US without double uiText wrapping', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    try {
      const st = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: '单证 林' }, 'empty');
      st.settings.companyProfile = { legalName: '竹语' } as any;
      st.orders.push({ id: 'o-178', code: 'SO-178', type: 'garment', customerId: 'c', customer: 'Cedar', currency: 'USD' } as any);
      st.orderLines.push({ id: 'l-178', orderId: 'o-178', name: '大衣', style: 'COAT-178', img: 'coat', qty: 10, unit: '件', price: 10, made: 10, qc: 10 } as any);
      st.fulfillment.shipments.push({ id: 's-178', code: 'S-178', customerId: 'c', customer: 'Cedar', domain: 'garment', consignee: 'Cedar', mode: 'sea', portOfLoading: '上海', portOfDischarge: 'Felixstowe', incoterm: 'FOB', plannedDate: '2099-01-01', booking: '', lines: [{ orderId: 'o-178', lineId: 'l-178', quantity: 10, factoryConfirmedAt: '2026-10-09' }], note: '', fileIds: [], state: 'preparing', requestedBy: '业务', requesterId: 'biz', createdAt: '2026-10-08T08:00:00Z' } as FulfillmentShipment);
      const rec: FulfillmentCustoms = { id: 'c-178', shipmentId: 's-178', code: 'CUS-178', status: 'draft', declarationNo: '', broker: '报关行', hsCode: '6202', origin: 'CN', tradeMode: '一般贸易', declaredAt: '', clearedAt: '', evidence: '', fileIds: [], note: '' };
      const runMock = vi.fn().mockRejectedValueOnce(new Error('确认关闭'));
      renderNode(<CustomsItemsBlock record={rec} state={st} can locked={false} run={runMock} open={vi.fn()} onClassify={vi.fn()} />, { view: 'customs' });
      await act(async () => {
        getByRole(host, 'button', { name: 'Generate customs draft' }).click();
      });
      const alert = getByRole(host, 'alert');
      expect(alert.textContent).toContain('确认关闭');
      expect(alert.textContent).not.toContain('Confirm close');
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});
