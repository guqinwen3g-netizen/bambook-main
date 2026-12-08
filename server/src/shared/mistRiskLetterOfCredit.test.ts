import { describe, it, expect } from 'vitest';
import { applyMistCommand, createMistState, type MistContext, type MistState } from './mistWorkspace';
import { RISK_TYPES, riskSignals, riskType, type RiskRecord } from './mistRisk';
import type { MistLcPresentation, MistLetterOfCredit } from './mistLetterOfCredit';

const DAY = '2026-12-09';
const CUSTOMER = 'Alder & Loom London Ltd.';

/** 一张已核销到账、合同约定信用证付款、但系统内没有来证的订单（审计 H5 的实机状态）。 */
function fixture() {
  let seq = 0;
  const c = { id: () => `lc-risk-${++seq}`, now: `${DAY}T02:00:00.000Z`, actorId: 'id-顾言', actorName: '顾言', authority: { supplier: {}, risk: { all: true, orders: true, customers: true }, riskReviewerIds: ['id-周经理'] } } as unknown as MistContext;
  const state = createMistState(c, 'empty');
  state.customers = [{ id: 'customer-1', name: CUSTOMER, owner: '顾言', ownerId: 'id-顾言' }] as unknown as MistState['customers'];
  state.orders = [{ id: 'order-1', code: 'SO-G-2026-0001', type: 'garment', customerId: 'customer-1', customer: CUSTOMER, currency: 'USD', amount: 34000, owner: '顾言', ownerId: 'id-顾言', governance: { contract: { paymentMethod: 'LC' } } }] as unknown as MistState['orders'];
  state.invoices = [{ id: 'invoice-1', code: 'CI-2026-00002', orderId: 'order-1', order: 'SO-G-2026-0001', customer: CUSTOMER, due: '2027-01-31', amount: 34000, open: 0, currency: 'USD' }] as unknown as MistState['invoices'];
  state.receipts = [{ id: 'receipt-1', code: 'LC-NEG-20261202-001', date: '2026-12-02', payer: CUSTOMER, amount: 34000, remaining: 0, currency: 'USD', ref: '', state: 'matched' }] as unknown as MistState['receipts'];
  state.allocations = [{ id: 'allocation-1', receiptId: 'receipt-1', invoiceId: 'invoice-1', amount: 34000, currency: 'USD', createdAt: '2026-12-02T02:00:00.000Z', actor: '林舒' }] as unknown as MistState['allocations'];
  return { c, state };
}
const lc = (patch: Partial<MistLetterOfCredit> = {}): MistLetterOfCredit => ({
  id: 'lc-1', code: 'LC-2026-0001', lcNo: 'LC26NW0412', customerId: 'customer-1', customer: CUSTOMER, orderIds: ['order-1'], issuingBank: 'Nordea Bank Abp, Stockholm', advisingBank: '中国银行上海分行', confirmed: false,
  availableBy: 'sight', usanceDays: 0, currency: 'USD', amount: 34000, tolerancePct: 0, issueDate: '2026-11-01', latestShipmentDate: '2026-12-20', expiryDate: '2026-12-31', expiryPlace: '中国',
  presentationDays: 21, partialShipment: true, transhipment: false, documentsRequired: '', note: '', fileIds: [], amendments: [], presentations: [], createdAt: '2026-11-01T02:00:00.000Z', actor: '单证 林', ...patch,
});
const presentation = (patch: Partial<MistLcPresentation> = {}): MistLcPresentation => ({
  id: 'p-1', no: 1, shipmentId: 'shipment-1', shipmentCode: 'SHP-2611-001', shipmentDate: '2026-11-01', presentedAt: '2026-11-10', deadline: '2026-11-22', amount: 34000, documents: '商业发票、提单、装箱单',
  autoDiscrepancies: [], discrepancies: '', result: 'pending', history: [], createdAt: '2026-11-10T02:00:00.000Z', actor: '单证 林', ...patch,
});
const shipment = (patch: Record<string, unknown> = {}) => ({ id: 'shipment-1', code: 'SHP-2611-001', state: 'departed', departedAt: '2026-11-01T02:00:00.000Z', lines: [{ orderId: 'order-1' }], ...patch }) as unknown as MistState['fulfillment']['shipments'][number];
const cancelled = { date: '2026-12-05', reason: '客户改为电汇', at: '2026-12-05T02:00:00.000Z', actor: '单证 林' };
const lcSignals = (state: MistState) => riskSignals(state, DAY).filter(s => s.key.startsWith('lc-'));

describe('信用证类风险预警', () => {
  it('合同约定信用证付款、已核销到账却没有来证：给出可执行预警；登记来证后消失，注销后重现', () => {
    const { state } = fixture(), before = JSON.stringify(state);
    const sig = riskSignals(state, DAY).find(s => s.key === 'lc-unregistered-received:order-1:USD')!;
    expect(sig).toMatchObject({ type: 'compliance', level: 'warning', orderId: 'order-1', source: { kind: 'order', id: 'order-1', label: `SO-G-2026-0001 · ${CUSTOMER}` }, since: '2026-12-02' });
    expect(sig.basis).toContain('34000.00 USD'); expect(sig.basis).toContain('CI-2026-00002');
    expect(JSON.stringify(state)).toBe(before); // 预警只读，不改来源记录
    state.letterOfCredits = [lc()];
    expect(lcSignals(state).some(s => s.key.startsWith('lc-unregistered-received'))).toBe(false);
    state.letterOfCredits = [lc({ cancelled })];
    expect(lcSignals(state).some(s => s.key.startsWith('lc-unregistered-received'))).toBe(true);
  });
  it('付款方式不是信用证、发票已作废或没有核销到账时不预警', () => {
    const { state } = fixture();
    (state.orders[0] as unknown as { governance: { contract: { paymentMethod: string } } }).governance.contract.paymentMethod = 'TT';
    expect(lcSignals(state)).toEqual([]);
    const { state: voided } = fixture();
    voided.invoices[0].voidedAt = '2026-12-03T02:00:00.000Z';
    expect(lcSignals(voided)).toEqual([]);
    const { state: unpaid } = fixture();
    unpaid.allocations = [];
    expect(lcSignals(unpaid)).toEqual([]);
  });
  it('效期：已过有效期为严重、临期为警告、宽裕与已注销不预警', () => {
    const { state } = fixture();
    state.letterOfCredits = [lc({ expiryDate: '2026-12-01' })];
    const expired = riskSignals(state, DAY).find(s => s.key === 'lc-expired:lc-1')!;
    expect(expired).toMatchObject({ type: 'compliance', level: 'critical', orderId: 'order-1', since: '2026-12-01' });
    expect(expired.basis).toContain('34000.00 USD');
    state.letterOfCredits = [lc({ expiryDate: '2026-12-14' })];
    expect(riskSignals(state, DAY).find(s => s.key === 'lc-expiring:lc-1')).toMatchObject({ level: 'warning', title: '信用证 LC26NW0412 距有效期 5 天' });
    state.letterOfCredits = [lc()];
    expect(lcSignals(state)).toEqual([]);
    // 已注销的来证不再覆盖订单：效期类预警不生成，未登记来证预警重现。
    state.letterOfCredits = [lc({ expiryDate: '2026-12-01', cancelled })];
    expect(lcSignals(state).map(s => s.key)).toEqual(['lc-unregistered-received:order-1:USD']);
  });
  it('交单期：已实际出运未交单按出运日推算截止，逾期为严重、临期为警告；未出运或已交单不预警', () => {
    const { state } = fixture();
    state.letterOfCredits = [lc()];
    state.fulfillment.shipments = [shipment()];
    const overdue = riskSignals(state, DAY).find(s => s.key === 'lc-presentation-overdue:lc-1:shipment-1')!;
    expect(overdue).toMatchObject({ type: 'compliance', level: 'critical', since: '2026-11-22' });
    expect(overdue.basis).toContain('2026-11-22');
    state.fulfillment.shipments = [shipment({ departedAt: '2026-11-25T02:00:00.000Z' })];
    expect(riskSignals(state, DAY).find(s => s.key === 'lc-presentation-due:lc-1:shipment-1')).toMatchObject({ level: 'warning', title: '信用证 LC26NW0412 · SHP-2611-001 距交单截止 7 天' });
    state.fulfillment.shipments = [shipment({ state: 'ready' })];
    expect(lcSignals(state).some(s => s.key.startsWith('lc-presentation'))).toBe(false);
    state.fulfillment.shipments = [shipment()];
    state.letterOfCredits = [lc({ presentations: [presentation()] })];
    expect(lcSignals(state).some(s => s.key.startsWith('lc-presentation'))).toBe(false);
  });
  it('交单存在不符点：列明不符点与系统识别项；承付后不预警', () => {
    const { state } = fixture();
    state.letterOfCredits = [lc({ presentations: [presentation({ result: 'discrepant', discrepancies: '提单未注明运费已付', autoDiscrepancies: ['迟交单：交单日 2026-11-10 晚于交单期截止 2026-11-08'], resultAt: '2026-11-12' })] })];
    const sig = riskSignals(state, DAY).find(s => s.key === 'lc-discrepant:lc-1:p-1')!;
    expect(sig).toMatchObject({ type: 'compliance', level: 'warning', since: '2026-11-12' });
    expect(sig.basis).toContain('提单未注明运费已付'); expect(sig.basis).toContain('迟交单');
    state.letterOfCredits = [lc({ presentations: [presentation({ result: 'honoured', honouredAmount: 34000, resultAt: '2026-11-12' })] })];
    expect(lcSignals(state)).toEqual([]);
  });
  it('预警键唯一、不改写来源记录；来证对应订单不在可见范围时不生成回不到原记录的预警', () => {
    const { state } = fixture();
    state.letterOfCredits = [lc({ expiryDate: '2026-12-14', presentations: [presentation({ result: 'discrepant', discrepancies: '发票抬头拼写' })] })];
    state.fulfillment.shipments = [shipment()];
    const before = JSON.stringify(state), signals = riskSignals(state, DAY);
    expect(new Set(signals.map(s => s.key)).size).toBe(signals.length);
    expect(JSON.stringify(state)).toBe(before);
    const { state: hidden } = fixture();
    hidden.orders = [];
    hidden.letterOfCredits = [lc({ expiryDate: '2026-12-01' })];
    expect(lcSignals(hidden)).toEqual([]);
  });
});

describe('风险类型 fx', () => {
  it('fx 不在现行类型表：不能再按汇率登记风险，旧记录按其他显示', () => {
    expect(RISK_TYPES).not.toContain('fx');
    const { state, c } = fixture();
    expect(() => applyMistCommand(state, { type: 'platform.risk.save', payload: { orderId: 'order-1', title: '汇率波动', level: 'warning', basis: '美元收款未锁汇', owner: '顾言', type: 'fx' } } as never, c)).toThrow(/风险类型无效/);
    expect(riskType({ type: 'fx' } as unknown as RiskRecord)).toBe('other');
    expect(riskType({ type: 'credit' } as unknown as RiskRecord)).toBe('credit');
    expect(riskType({} as RiskRecord)).toBe('other');
  });
});
