import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { developmentCsv } from './DevListPage';
import { DevRoundsCard } from './DevRounds';
import { DevCompareCard } from './DevCompare';
import { groupTasks } from './modules/QcWorkbenchPage';
import { buildWritableProductCustomerSet } from './modules/ProductParts';
import { isOrderWritableInScope } from './modules/PricingPage';

const emptyState = () =>
  createMistState(
    {
      id: (() => {
        let n = 0;
        return () => `id-${++n}`;
      })(),
      now: '2026-12-20T08:00:00.000Z',
      actorId: 'u-collab',
      actorName: '周桐',
    } as any,
    'empty',
  );

describe('Wave BZ1 — Order/Prod/QC/Inv/Dev/Product/Invoice/Payable/Cost scope & supplier masking guards', () => {
  it('BZ1-03: masks factory names and collapses factory grouping in QC groupTasks when suppliers:read is absent', () => {
    const tasks: any[] = [
      {
        id: 'qc-1',
        code: 'QC-2612-001',
        domain: 'garment',
        kind: 'inline',
        source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'ln-1' },
        factory: '晨光纺织一厂',
        location: '苏州盛泽',
        state: 'pending',
        due: '2026-12-22',
        reportIds: [],
        createdAt: '2026-12-20T01:00:00.000Z',
      },
      {
        id: 'qc-2',
        code: 'QC-2612-002',
        domain: 'garment',
        kind: 'final',
        source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'ln-1' },
        factory: '云梭印染二厂',
        location: '苏州盛泽',
        state: 'pending',
        due: '2026-12-23',
        reportIds: [],
        createdAt: '2026-12-20T02:00:00.000Z',
      },
    ];

    const unmasked = groupTasks(tasks, undefined, true);
    expect(unmasked).toHaveLength(2);
    expect(unmasked.map(g => g.factory).sort()).toEqual(['云梭印染二厂', '晨光纺织一厂']);

    const masked = groupTasks(tasks, undefined, false);
    expect(masked).toHaveLength(1);
    expect(masked[0]?.factory).toBe('已隐藏');
    expect(masked[0]?.tasks).toHaveLength(2);
  });

  it('BZ1-05: masks factory names in developmentCsv, DevRoundsCard, and DevCompareCard when canReadSuppliers is false', () => {
    const csvRows: any[] = [
      {
        id: 'dev-1',
        code: 'DEV-2612-001',
        name: '高支精梳衬衫',
        style: 'ST-01',
        customer: '北辰服饰',
        owner: '周桐',
        due: '2026-12-28',
        stage: 2,
        state: '打样中',
        ver: 'V1',
        factory: '东海成衣加工厂',
      },
    ];

    expect(developmentCsv(csvRows, true)).toContain('东海成衣加工厂');
    const maskedCsv = developmentCsv(csvRows, false);
    expect(maskedCsv).not.toContain('东海成衣加工厂');
    expect(maskedCsv).toContain('已隐藏');

    const state = emptyState();
    const dev: any = {
      id: 'dev-1',
      code: 'DEV-2612-001',
      name: '高支精梳衬衫',
      versionIds: ['v-1', 'v-2'],
      values: {},
    };
    state.devs.push(dev);
    state.rounds.push({
      id: 'r-1',
      devId: 'dev-1',
      number: 1,
      roundNumber: 1,
      requirements: '门襟平整',
      targetDate: '2026-12-25',
      factories: ['东海成衣加工厂', '南岸精品制衣厂'],
      versionIds: ['v-1', 'v-2'],
      referenceVersionIds: [],
      fileIds: [],
      createdAt: '2026-12-18T00:00:00.000Z',
      createdBy: '周桐',
    } as any);
    state.versions.push(
      {
        id: 'v-1',
        devId: 'dev-1',
        roundId: 'r-1',
        roundNumber: 1,
        factoryLetter: 'A',
        label: 'A1',
        factory: '东海成衣加工厂',
        date: '2026-12-19',
        note: '版型首样',
        fileIds: [],
        confirmations: [],
        values: {},
        handovers: [
          {
            id: 'h-1',
            stageIndex: 0,
            fromStage: '织造',
            toStage: '染整',
            fromFactory: '东海织造厂',
            toFactory: '海川染整厂',
            quantity: 120,
            unit: '米',
            date: '2026-12-19',
            actor: '周桐',
          },
        ],
        active: true,
      } as any,
      {
        id: 'v-2',
        devId: 'dev-1',
        roundId: 'r-1',
        roundNumber: 1,
        factoryLetter: 'B',
        label: 'B1',
        factory: '南岸精品制衣厂',
        date: '2026-12-20',
        note: '对比打样',
        fileIds: [],
        confirmations: [],
        values: {},
        active: false,
      } as any,
    );

    const roundsHtml = renderToStaticMarkup(
      <DevRoundsCard
        state={state}
        dev={dev}
        busy={false}
        canReadSuppliers={false}
        onSelect={() => {}}
      />,
    );
    expect(roundsHtml).not.toContain('东海成衣加工厂');
    expect(roundsHtml).not.toContain('东海织造厂');
    expect(roundsHtml).not.toContain('海川染整厂');
    expect(roundsHtml).toContain('已隐藏');

    const compareHtml = renderToStaticMarkup(
      <DevCompareCard
        state={state}
        dev={dev}
        versionIds={['v-1', 'v-2']}
        canReadSuppliers={false}
        onOpen={() => {}}
        onClose={() => {}}
      />,
    );
    expect(compareHtml).not.toContain('东海成衣加工厂');
    expect(compareHtml).not.toContain('南岸精品制衣厂');
    expect(compareHtml).toContain('已隐藏');
  });

  it('BZ1-06 & BZ1-07: aligns buildWritableProductCustomerSet with writableScopeCustomers and collaboration trade scope while excluding read-only records', () => {
    const state = emptyState();
    state.customers.push(
      { id: 'cust-own', name: '自营客户', ownerId: 'u-collab', status: 'active' } as any,
      { id: 'cust-opp', name: '协作商机客户', ownerId: 'u-other', status: 'active' } as any,
      { id: 'cust-dev', name: '协作开发客户', ownerId: 'u-other', status: 'active' } as any,
      { id: 'cust-ro', name: '上游只读客户', ownerId: 'u-other', status: 'active' } as any,
    );
    state.crm.opportunities.push(
      { id: 'opp-collab', customerId: 'cust-opp', ownerId: 'u-other', title: '共享商机' } as any,
      { id: 'opp-ro', customerId: 'cust-ro', ownerId: 'u-other', title: '他人只读商机' } as any,
    );
    state.devs.push(
      { id: 'dev-collab', customerId: 'cust-dev', ownerId: 'u-collab', code: 'DEV-1', name: '本人开发案', values: {} } as any,
      { id: 'dev-ro', customerId: 'cust-ro', ownerId: 'u-other', code: 'DEV-2', name: '只读开发案', values: {} } as any,
    );
    state.orders.push(
      { id: 'ord-ro', customerId: 'cust-ro', ownerId: 'u-other', code: 'SO-RO', type: 'garment', governance: { status: 'approved' } } as any,
    );

    const access: any = {
      manageableCustomerIds: ['cust-own'],
      teamViews: { 'team-1': [{ kind: 'opportunity', id: 'opp-collab' }] },
    };

    expect(isOrderWritableInScope(state.orders[0], state, access, 'u-collab')).toBe(false);

    const codeSet = buildWritableProductCustomerSet(state, access, 'u-collab', { forCustomerCodes: true });
    expect(codeSet).not.toBeNull();
    expect(codeSet!.has('cust-own')).toBe(true);
    expect(codeSet!.has('cust-opp')).toBe(true);
    expect(codeSet!.has('cust-ro')).toBe(false);
    expect(codeSet!.has('cust-dev')).toBe(false);

    const tradeSet = buildWritableProductCustomerSet(state, access, 'u-collab', { forCustomerCodes: false });
    expect(tradeSet).not.toBeNull();
    expect(tradeSet!.has('cust-own')).toBe(true);
    expect(tradeSet!.has('cust-opp')).toBe(true);
    expect(tradeSet!.has('cust-dev')).toBe(true);
    expect(tradeSet!.has('cust-ro')).toBe(false);
  });
});
