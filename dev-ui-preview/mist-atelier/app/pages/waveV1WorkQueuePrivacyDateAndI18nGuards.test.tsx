import { afterEach, describe, expect, it } from 'vitest';
import { mistWorkQueue } from '../runtime/workQueue';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { formatProposalDisplay } from '../runtime/agentProposalDisplay';
import { manualNavigationRuntime } from '../../../../scripts/manual-navigation.mjs';

afterEach(() => {
  setInterfaceLanguage('zh-CN');
});

describe('Wave V1 workQueue, Beijing business-date, uiUnit, and manual-navigation guards', () => {
  it('excludes higher_standby reviews from mistWorkQueue, converts UTC timestamps to Asia/Shanghai dates, and uses uiUnit', () => {
    setInterfaceLanguage('en-US');
    const state = createMistState({ id: () => 'v1-id', now: '2026-10-15T00:00:00Z', actorName: 'Tester' }, 'empty');
    state.fulfillment.shipments.push({
      id: 'shp-v1',
      code: 'SHP-V1',
      customer: 'Acme',
      state: 'departed',
      plannedDate: '2026-10-10',
      // 2026-10-14T18:00:00Z is 2026-10-15 02:00 Asia/Shanghai
      departedAt: '2026-10-14T18:00:00Z',
      lines: [],
      mode: 'sea',
    } as any);
    state.fulfillment.samples.push({
      id: 'smp-v1',
      name: 'Wool Swatch',
      unit: '米',
      quantity: 5,
      available: 3,
      location: 'Rack A',
    } as any);
    state.fulfillment.sampleMovements.push({
      id: 'sm-v1',
      sampleId: 'smp-v1',
      kind: 'lend',
      quantity: 2,
      borrowerId: 'u-1',
      person: 'Tester',
      at: '2026-10-14T18:00:00Z',
      expectedReturn: '2026-10-20',
    } as any);

    const queue = mistWorkQueue(state, {
      canRead: () => true,
      can: () => true,
      me: 'u-1',
      today: '2026-10-15',
      workspaceId: 'ws-1',
      reviews: [
        { id: 'rev-primary', workspaceId: 'ws-1', workspaceName: 'Co', status: 'pending', canDecide: true, queueRole: 'primary', title: 'Primary Review', submittedAt: '2026-10-14T18:00:00Z', target: { view: 'orders/detail', id: 'o1' } } as any,
        { id: 'rev-standby', workspaceId: 'ws-1', workspaceName: 'Co', status: 'pending', canDecide: true, queueRole: 'higher_standby', title: 'Standby Review', submittedAt: '2026-10-14T18:00:00Z', target: { view: 'orders/detail', id: 'o2' } } as any,
      ],
    });

    expect(queue.some(item => item.id === 'review:ws-1|rev-primary')).toBe(true);
    expect(queue.some(item => item.id === 'review:ws-1|rev-standby')).toBe(false);
    const shpItem = queue.find(item => item.id === 'shipping:shp-v1');
    expect(shpItem?.meta).toContain('2026-10-15');
    expect(shpItem?.meta).not.toContain('2026-10-14');
    const smpItem = queue.find(item => item.id === 'sample-return:sm-v1');
    expect(smpItem?.meta).not.toContain('米');
  });

  it('localizes procurement proposal unit via uiUnit and guards manual-navigation LEGACY_ALIASES against prototype keys', () => {
    setInterfaceLanguage('en-US');
    const display = formatProposalDisplay({
      id: 'p-1',
      command: { type: 'fulfillment.procurement.save', payload: { supplier: 'Mill A', description: 'Cotton Twill', quantity: 500, unit: '米', price: 10, currency: 'CNY' } },
      summary: [],
      risk: 'low',
      state: 'pending',
    } as any);
    expect(display.title).not.toContain('米');
    expect(manualNavigationRuntime).toContain('Object.prototype.hasOwnProperty.call(LEGACY_ALIASES,raw)');
  });
});
