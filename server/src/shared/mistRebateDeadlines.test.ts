import { describe, expect, it } from 'vitest';
import { createMistState } from './mistWorkspace';
import { rebateDeadlineFor, rebateDeadlines } from './mistRebateDeadlines';

describe('rebate filing deadlines', () => {
  const demo = () => createMistState({ id: (() => { let n = 0; return () => `d-${++n}`; })(), now: '2026-10-17T04:00:00Z', actorName: '林舒' }, 'demo');
  it('deadline is 30 April of the year after export', () => {
    expect(rebateDeadlineFor('2026-10-13')).toBe('2027-04-30');
  });
  it('lists departed, unfiled customs with missing documents and days left', () => {
    const state = demo();
    const rows = rebateDeadlines(state, '2026-10-17');
    expect(rows.length).toBeGreaterThan(0);
    const ready = rows.find(r => !r.missing.length)!;
    expect(ready).toMatchObject({ deadline: '2027-04-30', state: 'ready' });
    state.payables!.bills = [];
    expect(rebateDeadlines(state, '2026-10-17').find(r => r.customsId === ready.customsId)!.missing).toContain('增值税专用发票');
    expect(rebateDeadlines(state, '2027-03-15').find(r => r.customsId === ready.customsId)!.state).toBe('due');
    expect(rebateDeadlines(state, '2027-05-01').find(r => r.customsId === ready.customsId)!.state).toBe('overdue');
  });

  it('excludes replacement-only shipments and 0% rebate-rate customs declarations', () => {
    const state = demo();
    const base = rebateDeadlines(state, '2026-10-17');
    expect(base.length).toBeGreaterThan(0);
    const target = base[0];
    const customs = state.fulfillment.customs.find(c => c.id === target.customsId)!;
    const shipment = state.fulfillment.shipments.find(s => s.id === customs.shipmentId)!;

    // 1) 0% 退税率报关单不进入退税时限提醒
    const zeroState = structuredClone(state);
    zeroState.exportRebate!.rates = [{
      id: 'rt-zero', code: 'RT-0', hsCode: customs.hsCode, rate: '0',
      effectiveFrom: '2020-01-01', basis: '取消出口退税公告', createdAt: '2020-01-01T00:00:00Z', actor: '财务',
    }];
    expect(rebateDeadlines(zeroState, '2026-10-17').some(r => r.customsId === customs.id)).toBe(false);

    // 2) 全为补发订单的报关单不进入退税时限提醒
    const repState = structuredClone(state);
    const orderIds = new Set(shipment.lines.map(l => l.orderId));
    for (const o of repState.orders) {
      if (orderIds.has(o.id)) (o as any).replacementSource = { schemaVersion: 1, claimId: 'cl-1', dispositionId: 'd-1' };
    }
    expect(rebateDeadlines(repState, '2026-10-17').some(r => r.customsId === customs.id)).toBe(false);
  });
});
