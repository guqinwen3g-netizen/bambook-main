import { describe, expect, it } from 'vitest';
import {
  applyMistCommand,
  createMistState,
  type MistCommand,
  type MistContext,
  type MistState,
} from './mistWorkspace';
import { readLetterOfCredits } from './mistLetterOfCredit';

function makeDocFixture() {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `w39-doc-${++seq}`,
    now: '2026-10-18T02:00:00Z',
    actorId: 'ops-1',
    actorName: '单证 林',
    can: () => true,
  };
  let state = createMistState(ctx, 'empty');
  const run = (command: MistCommand, override?: Partial<MistContext>) => {
    const res = applyMistCommand(state, command, { ...ctx, ...override });
    state = res.state;
    return res.result as { id: string; invoiceId?: string; presentationId?: string };
  };

  state.customers.push({
    id: 'cust-w39',
    name: 'Northwind Atelier',
    country: 'Sweden',
    city: 'Stockholm',
    currency: 'USD',
  } as never);

  const order1 = {
    id: 'SO-W39-1',
    code: 'SO-W39-1',
    type: 'garment' as const,
    customerId: 'cust-w39',
    customer: 'Northwind Atelier',
    currency: 'USD',
    amount: 2000,
    due: '2026-11-30',
    governance: {
      status: 'approved',
      contract: { kind: 'external', paymentMethod: 'TT', incoterm: 'FOB', overPercent: 5, shortPercent: 5 },
    },
  };
  const order2 = {
    id: 'SO-W39-2',
    code: 'SO-W39-2',
    type: 'garment' as const,
    customerId: 'cust-w39',
    customer: 'Northwind Atelier',
    currency: 'USD',
    amount: 3000,
    due: '2026-11-30',
    governance: {
      status: 'approved',
      contract: { kind: 'external', paymentMethod: 'TT', incoterm: 'FOB', overPercent: 5, shortPercent: 5 },
    },
  };
  state.orders.push(order1 as never, order2 as never);

  const line1 = { id: 'line-w39-1', orderId: order1.id, name: '羊毛大衣', style: 'ST-W39-1', img: 'coat', qty: 20, unit: '件', price: 100, made: 20, qc: 20 };
  const line2 = { id: 'line-w39-2', orderId: order2.id, name: '风衣', style: 'ST-W39-2', img: 'coat', qty: 30, unit: '件', price: 100, made: 30, qc: 30 };
  state.orderLines.push(line1 as never, line2 as never);
  const attachApprovedSnapshot = (order: typeof order1, line: typeof line1) => {
    (order.governance as Record<string, unknown>).approvedSnapshot = {
      orderId: order.id,
      code: order.code,
      type: order.type,
      customerId: order.customerId,
      customer: order.customer,
      season: (order as { season?: string }).season,
      currency: order.currency,
      due: order.due,
      contract: structuredClone(order.governance.contract),
      lines: [{ id: line.id, name: line.name, style: line.style, img: line.img, qty: line.qty, unit: line.unit, price: line.price }],
    };
  };
  attachApprovedSnapshot(order1, line1);
  attachApprovedSnapshot(order2, line2);

  state.files.push(
    { id: 'f-ci-1', name: 'ci-1.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'ws/f-ci-1', createdAt: ctx.now },
    { id: 'f-ci-2', name: 'ci-2.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'ws/f-ci-2', createdAt: ctx.now },
    { id: 'f-dft-1', name: 'dft-1.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'ws/f-dft-1', createdAt: ctx.now },
    { id: 'f-dft-2', name: 'dft-2.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'ws/f-dft-2', createdAt: ctx.now },
    { id: 'f-si-1', name: 'si-1.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'ws/f-si-1', createdAt: ctx.now },
    { id: 'f-si-2', name: 'si-2.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'ws/f-si-2', createdAt: ctx.now },
    { id: 'f-bl-1', name: 'bl-1.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'ws/f-bl-1', createdAt: ctx.now },
  );

  const shipmentId = 'shp-w39-open';
  const shipment2Id = 'shp-w39-other';
  state.fulfillment.shipments.push(
    {
      id: shipmentId,
      code: 'SHP-W39-001',
      customerId: order1.customerId,
      customer: order1.customer,
      domain: 'garment',
      consignee: 'Northwind DC',
      mode: 'sea',
      portOfLoading: '上海',
      portOfDischarge: 'Gothenburg',
      incoterm: 'FOB',
      plannedDate: '2026-10-25',
      booking: '',
      lines: [
        { orderId: order1.id, lineId: line1.id, productionId: 'prod-w39-1', quantity: 2, factoryConfirmedAt: '2026-10-12' },
        { orderId: order2.id, lineId: line2.id, productionId: 'prod-w39-2', quantity: 2, factoryConfirmedAt: '2026-10-12' },
      ],
      note: '',
      fileIds: [],
      state: 'preparing',
      requestedBy: '业务',
      requesterId: 'sales-1',
      createdAt: '2026-10-10T08:00:00Z',
    },
    {
      id: shipment2Id,
      code: 'SHP-W39-002',
      customerId: order1.customerId,
      customer: order1.customer,
      domain: 'garment',
      consignee: 'Northwind DC',
      mode: 'sea',
      portOfLoading: '上海',
      portOfDischarge: 'Gothenburg',
      incoterm: 'FOB',
      plannedDate: '2026-10-28',
      booking: '',
      lines: [
        { orderId: order1.id, lineId: line1.id, productionId: 'prod-w39-3', quantity: 1, factoryConfirmedAt: '2026-10-12' },
      ],
      note: '',
      fileIds: [],
      state: 'preparing',
      requestedBy: '业务',
      requesterId: 'sales-1',
      createdAt: '2026-10-10T08:00:00Z',
    },
  );

  // Ensure both orders use fixed due date (no conditional due terms) for straightforward CI testing
  for (const o of [order1, order2]) {
    if (o.governance?.contract) {
      delete (o.governance.contract as { paymentTrigger?: unknown }).paymentTrigger;
    }
  }

  return {
    get state() {
      return state as MistState;
    },
    run,
    shipmentId,
    shipment2Id,
    order1Id: order1.id,
    order2Id: order2.id,
  };
}

function makeLcFixture() {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `w39-lc-${++seq}`,
    now: '2026-10-18T02:00:00Z',
    actorId: 'docs-1',
    actorName: '单证 林',
    can: () => true,
  };
  let state = createMistState(ctx, 'demo');
  for (const o of state.orders) {
    if (o.id === 'SO-G-2026-017' || o.id === 'SO-G-2026-009') {
      (o as unknown as { governance: { contract: { paymentMethod: string } } }).governance.contract.paymentMethod = 'LC';
    }
  }
  state.files.push(
    { id: 'lc-file-1', name: 'lc-orig.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'ws/lc-1', createdAt: ctx.now },
    { id: 'lc-file-2', name: 'lc-amend.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'ws/lc-2', createdAt: ctx.now },
  );
  const run = (command: MistCommand) => {
    const res = applyMistCommand(state, command, ctx);
    state = res.state;
    return res.result as { id: string; presentationId?: string };
  };
  const lcInput = (patch: Record<string, unknown> = {}) => ({
    lcNo: 'LCW39001',
    orderIds: ['SO-G-2026-017'],
    issuingBank: 'Nordea Bank Abp',
    advisingBank: '中国银行上海分行',
    availableBy: 'sight',
    currency: 'USD',
    amount: '50000',
    tolerancePct: '5',
    issueDate: '2026-09-20',
    latestShipmentDate: '2026-10-25',
    expiryDate: '2026-11-15',
    expiryPlace: '中国',
    presentationDays: '21',
    partialShipment: true,
    documentsRequired: 'CI; PL; BL',
    ...patch,
  });
  return {
    get state() {
      return state as MistState;
    },
    get lc() {
      return readLetterOfCredits(state)[0];
    },
    run,
    saveCmd: (patch: Record<string, unknown> = {}) => ({ type: 'lc.save', payload: { input: lcInput(patch) } }) as MistCommand,
  };
}

describe('W39-2.1: 商业发票 CI 作废联锁汇票 DFT 与提单过滤作废 SI', () => {
  it('blocks voiding an issued CI while a same-shipment same-order issued DFT exists, and succeeds after voiding the DFT', () => {
    const f = makeDocFixture();
    const ci1 = f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: f.shipmentId,
        orderId: f.order1Id,
        type: 'CI',
        number: 'CI-W39-1',
        title: 'CI Order 1',
        dueDate: '2026-11-10',
        content: 'CI正文',
        fileIds: ['f-ci-1'],
      },
    }).id;
    const { invoiceId } = f.run({ type: 'fulfillment.documents.issue', payload: { id: ci1 } });
    expect(invoiceId).toBeTruthy();

    // Draft DFT must NOT block voiding CI — create DFT draft, then issue it
    const dft1 = f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: f.shipmentId,
        orderId: f.order1Id,
        type: 'DFT',
        number: 'DFT-W39-1',
        title: '汇票 Order 1',
        dueDate: '',
        content: '汇票正文',
        fileIds: ['f-dft-1'],
      },
    }).id;
    f.run({ type: 'fulfillment.documents.issue', payload: { id: dft1 } });

    // A draft V2 CI can still be voided while V1 CI + V1 DFT are issued
    const ci1v2Draft = f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: f.shipmentId,
        orderId: f.order1Id,
        type: 'CI',
        number: 'CI-W39-1-V2',
        title: 'CI Order 1 V2',
        dueDate: '2026-11-10',
        content: 'CI正文 V2',
        fileIds: ['f-ci-1'],
      },
    }).id;
    f.run({ type: 'fulfillment.documents.void', payload: { id: ci1v2Draft, reason: '草稿取消' } });
    expect(f.state.fulfillment.documents.find(d => d.id === ci1v2Draft)!.status).toBe('void');

    // Attempt to void issued CI1 while issued DFT1 exists -> MUST be rejected with state untouched
    const beforeVoidFail = structuredClone(f.state);
    expect(() =>
      f.run({ type: 'fulfillment.documents.void', payload: { id: ci1, reason: '修改单价重签' } }),
    ).toThrow('该订单已有已签发汇票，请先作废对应汇票');
    expect(f.state).toEqual(beforeVoidFail);

    // Another order on the SAME shipment (order2) has NO issued DFT -> its issued CI CAN be voided
    const ci2 = f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: f.shipmentId,
        orderId: f.order2Id,
        type: 'CI',
        number: 'CI-W39-2',
        title: 'CI Order 2',
        dueDate: '2026-11-10',
        content: 'CI Order 2 正文',
        fileIds: ['f-ci-2'],
      },
    }).id;
    f.run({ type: 'fulfillment.documents.issue', payload: { id: ci2 } });
    f.run({ type: 'fulfillment.documents.void', payload: { id: ci2, reason: '单独重开 Order 2' } });
    expect(f.state.fulfillment.documents.find(d => d.id === ci2)!.status).toBe('void');

    // Same order on a DIFFERENT shipment (shipment2) with NO issued DFT on shipment2 -> CAN be voided
    const ciOtherShip = f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: f.shipment2Id,
        orderId: f.order1Id,
        type: 'CI',
        number: 'CI-W39-SHP2',
        title: 'CI Ship 2',
        dueDate: '2026-11-10',
        content: 'CI Ship 2 正文',
        fileIds: ['f-ci-2'],
      },
    }).id;
    f.run({ type: 'fulfillment.documents.issue', payload: { id: ciOtherShip } });
    f.run({ type: 'fulfillment.documents.void', payload: { id: ciOtherShip, reason: '另一票单独作废' } });
    expect(f.state.fulfillment.documents.find(d => d.id === ciOtherShip)!.status).toBe('void');

    // Now void DFT1 first -> then voiding CI1 MUST succeed and void its invoice
    f.run({ type: 'fulfillment.documents.void', payload: { id: dft1, reason: '随商业发票重签作废汇票' } });
    expect(f.state.fulfillment.documents.find(d => d.id === dft1)!.status).toBe('void');

    f.run({ type: 'fulfillment.documents.void', payload: { id: ci1, reason: '汇票已作废，现作废商业发票' } });
    expect(f.state.fulfillment.documents.find(d => d.id === ci1)!.status).toBe('void');
    expect(f.state.invoices.find(i => i.id === invoiceId)!.voidedAt).toBeTruthy();
  });

  it('allows voiding an issued CI when the only same-order DFT is still a draft, and blocks when invoice has direct sourceInvoiceId credit', () => {
    const f = makeDocFixture();
    const ci1 = f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: f.shipmentId,
        orderId: f.order1Id,
        type: 'CI',
        number: 'CI-W39-DRAFT-DFT',
        title: 'CI Draft DFT',
        dueDate: '2026-11-10',
        content: 'CI正文',
        fileIds: ['f-ci-1'],
      },
    }).id;
    const { invoiceId } = f.run({ type: 'fulfillment.documents.issue', payload: { id: ci1 } });

    // Create a DRAFT DFT only
    f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: f.shipmentId,
        orderId: f.order1Id,
        type: 'DFT',
        number: 'DFT-DRAFT',
        title: '草稿汇票',
        dueDate: '',
        content: '汇票草稿',
        fileIds: ['f-dft-1'],
      },
    });

    // Attach a direct customer credit referencing sourceInvoiceId -> blocks void
    f.state.platform.credits.push({
      id: 'cr-direct-1',
      code: 'CR-W39-1',
      claimId: 'claim-orphan',
      dispositionId: 'disp-1',
      customerId: f.state.orders.find(o => o.id === f.order1Id)!.customerId,
      currency: 'USD',
      amount: 100,
      createdAt: '2026-10-18T00:00:00Z',
      sourceInvoiceId: invoiceId,
    });
    expect(() =>
      f.run({ type: 'fulfillment.documents.void', payload: { id: ci1, reason: '尝试绕过贷项' } }),
    ).toThrow('CI已有收款、索赔或贷项事实');

    // Remove the credit -> draft DFT does NOT block voiding CI
    f.state.platform.credits = f.state.platform.credits.filter(c => c.id !== 'cr-direct-1');
    f.run({ type: 'fulfillment.documents.void', payload: { id: ci1, reason: '仅草稿汇票允许作废 CI' } });
    expect(f.state.fulfillment.documents.find(d => d.id === ci1)!.status).toBe('void');
  });

  it('rejects linking a voided SI in fulfillment.documents.bl, while allowing active SI and clearing siDocumentId', () => {
    const f = makeDocFixture();
    const siVoid = f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: f.shipmentId,
        orderId: '',
        type: 'SI',
        number: 'SI-VOID-1',
        title: '旧补料',
        dueDate: '',
        content: '旧提单补料',
        fileIds: ['f-si-1'],
      },
    }).id;
    f.run({ type: 'fulfillment.documents.void', payload: { id: siVoid, reason: '信息有误作废' } });

    const siActive = f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: f.shipmentId,
        orderId: '',
        type: 'SI',
        number: 'SI-OK-2',
        title: '新补料',
        dueDate: '',
        content: '有效提单补料',
        fileIds: ['f-si-2'],
      },
    }).id;

    const siOtherShipment = f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: f.shipment2Id,
        orderId: '',
        type: 'SI',
        number: 'SI-OTHER',
        title: '他票补料',
        dueDate: '',
        content: '他票补料',
        fileIds: ['f-si-2'],
      },
    }).id;

    const blId = f.run({
      type: 'fulfillment.documents.save',
      payload: {
        shipmentId: f.shipmentId,
        orderId: '',
        type: 'BL',
        number: 'BL-W39-1',
        title: '提单',
        dueDate: '',
        content: '海运提单',
        fileIds: ['f-bl-1'],
      },
    }).id;

    const beforeVoidSiAttempt = structuredClone(f.state);
    expect(() =>
      f.run({
        type: 'fulfillment.documents.bl',
        payload: { id: blId, blNo: 'COSUW39001', kind: 'telex', originals: 0, siDocumentId: siVoid },
      }),
    ).toThrow('补料须为本票有效提单补料单');
    expect(f.state).toEqual(beforeVoidSiAttempt);

    // Other shipment SI also rejected
    expect(() =>
      f.run({
        type: 'fulfillment.documents.bl',
        payload: { id: blId, blNo: 'COSUW39001', kind: 'telex', originals: 0, siDocumentId: siOtherShipment },
      }),
    ).toThrow('补料须为本票有效提单补料单');

    // Active same-shipment SI succeeds
    f.run({
      type: 'fulfillment.documents.bl',
      payload: { id: blId, blNo: 'COSUW39001', kind: 'telex', originals: 0, siDocumentId: siActive },
    });
    expect(f.state.fulfillment.documents.find(d => d.id === blId)!.bl?.siDocumentId).toBe(siActive);

    // Explicit empty string clears siDocumentId
    f.run({
      type: 'fulfillment.documents.bl',
      payload: { id: blId, blNo: 'COSUW39001', kind: 'telex', originals: 0, siDocumentId: '' },
    });
    expect(f.state.fulfillment.documents.find(d => d.id === blId)!.bl?.siDocumentId).toBeUndefined();
  });
});

describe('W39-2.3: 信用证注销锁附件、客户冻结拦截、改证日期单调与容差/交单期严校', () => {
  it('blocks lc.files on a cancelled L/C while permitting file append on an active L/C', () => {
    const f = makeLcFixture();
    const { id } = f.run(f.saveCmd());
    f.run({ type: 'lc.files', payload: { id, fileIds: ['lc-file-1'] } } as MistCommand);
    expect(f.lc.fileIds).toEqual(['lc-file-1']);

    f.run({ type: 'lc.cancel', payload: { id, date: '2026-10-18', reason: '客户取消信用证' } } as MistCommand);
    const before = structuredClone(f.state);
    expect(() =>
      f.run({ type: 'lc.files', payload: { id, fileIds: ['lc-file-1', 'lc-file-2'] } } as MistCommand),
    ).toThrow('已注销的信用证不能追加附件');
    expect(f.state).toEqual(before);
  });

  it('blocks lc.save when the customer relation is on hold, and permits saving after release', () => {
    const f = makeLcFixture();
    const customerId = f.state.orders.find(o => o.id === 'SO-G-2026-017')!.customerId;
    const rel = f.state.market.relations.find(r => r.customerId === customerId)!;
    rel.hold = { reason: '逾期未结清货款', at: '2026-10-15T00:00:00Z', actor: '风控主管' };

    const before = structuredClone(f.state);
    expect(() => f.run(f.saveCmd())).toThrow('往来已冻结：逾期未结清货款');
    expect(f.state).toEqual(before);

    // Unfreeze relation -> lc.save succeeds
    delete rel.hold;
    const { id } = f.run(f.saveCmd());
    expect(readLetterOfCredits(f.state).some(lc => lc.id === id)).toBe(true);
  });

  it('enforces amendment date monotonicity against issueDate and previous amendments', () => {
    const f = makeLcFixture();
    const { id } = f.run(f.saveCmd({ issueDate: '2026-09-20' }));

    // Earlier than issueDate
    expect(() =>
      f.run({ type: 'lc.amend', payload: { id, date: '2026-09-19', changes: { amount: '55000' } } } as MistCommand),
    ).toThrow('修改书日期须在开证日与今天之间');

    // Amendment #1 on 2026-10-12 succeeds
    f.run({ type: 'lc.amend', payload: { id, date: '2026-10-12', changes: { amount: '55000' } } } as MistCommand);
    expect(f.lc.amendments).toHaveLength(1);

    // Amendment #2 on 2026-10-11 (earlier than previous amendment 2026-10-12) -> rejected
    const before = structuredClone(f.state);
    expect(() =>
      f.run({ type: 'lc.amend', payload: { id, date: '2026-10-11', changes: { amount: '56000' } } } as MistCommand),
    ).toThrow('修改书日期不能早于前次修改书日期 2026-10-12');
    expect(f.state).toEqual(before);

    // Amendment #2 on the SAME day (2026-10-12) succeeds
    f.run({ type: 'lc.amend', payload: { id, date: '2026-10-12', changes: { amount: '56000' } } } as MistCommand);
    expect(f.lc.amendments).toHaveLength(2);

    // Amendment #3 on a later day (2026-10-15) succeeds
    f.run({ type: 'lc.amend', payload: { id, date: '2026-10-15', changes: { amount: '57000' } } } as MistCommand);
    expect(f.lc.amendments).toHaveLength(3);
  });

  it('rejects empty string and invalid tolerancePct / presentationDays in lc.amend instead of falling back, while preserving undefined fields', () => {
    const f = makeLcFixture();
    const { id } = f.run(f.saveCmd({ tolerancePct: '5', presentationDays: '15' }));
    expect(f.lc.tolerancePct).toBe(5);
    expect(f.lc.presentationDays).toBe(15);

    // Empty string / whitespace / null / boolean / float / out-of-range MUST be rejected for tolerancePct
    for (const bad of ['', '   ', null, true, false, '1.5', -1, 11, '1e1', []]) {
      const before = structuredClone(f.state);
      expect(() =>
        f.run({ type: 'lc.amend', payload: { id, date: '2026-10-12', changes: { tolerancePct: bad } } } as MistCommand),
      ).toThrow('金额容差比例须为 0–10 的整数');
      expect(f.state).toEqual(before);
    }

    // Empty string / whitespace / null / boolean / zero / out-of-range MUST be rejected for presentationDays
    for (const bad of ['', '   ', null, true, false, '0', 0, '21.5', 366, '1e2', {}]) {
      const before = structuredClone(f.state);
      expect(() =>
        f.run({ type: 'lc.amend', payload: { id, date: '2026-10-12', changes: { presentationDays: bad } } } as MistCommand),
      ).toThrow('交单期须为 1–365 的整数');
      expect(f.state).toEqual(before);
    }

    // Undefined fields preserve original values while valid change applies
    f.run({
      type: 'lc.amend',
      payload: {
        id,
        date: '2026-10-12',
        changes: { amount: '52000', tolerancePct: undefined, presentationDays: undefined },
      },
    } as MistCommand);
    expect(f.lc.amount).toBe(52000);
    expect(f.lc.tolerancePct).toBe(5);
    expect(f.lc.presentationDays).toBe(15);

    // Valid explicit updates succeed (including explicit '0' for tolerancePct)
    f.run({
      type: 'lc.amend',
      payload: { id, date: '2026-10-13', changes: { tolerancePct: '0', presentationDays: '21' } },
    } as MistCommand);
    expect(f.lc.tolerancePct).toBe(0);
    expect(f.lc.presentationDays).toBe(21);

    // Even when current values match old fallbacks (0 and 21), passing '' MUST still be rejected
    expect(() =>
      f.run({ type: 'lc.amend', payload: { id, date: '2026-10-14', changes: { tolerancePct: '' } } } as MistCommand),
    ).toThrow('金额容差比例须为 0–10 的整数');
    expect(() =>
      f.run({ type: 'lc.amend', payload: { id, date: '2026-10-14', changes: { presentationDays: '' } } } as MistCommand),
    ).toThrow('交单期须为 1–365 的整数');
  });
});
