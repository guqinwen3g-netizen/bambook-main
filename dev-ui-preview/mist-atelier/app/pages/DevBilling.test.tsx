// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, getByText } from '@testing-library/dom';
import { DevBillingCard } from './DevBilling';
import { Nav } from '../nav';
import type { MistDev, MistState } from '../../../../server/src/shared/mistWorkspace';

vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => ({ workspace: {} }) }));
vi.mock('../runtime/auth', () => ({
  useOptionalMistSession: () => ({ user: { id: 'sales-1', displayName: '顾言' }, hasPermission: () => true }),
}));

let root: Root | undefined, host: HTMLDivElement;
const go = vi.fn();

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  go.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

function fixture() {
  const dev = {
    id: 'dev-1',
    code: 'DEV-001',
    name: '测试打样案',
    versionIds: ['v1'],
    values: { initiator: 'customer', charged: true },
    billing: {
      charges: [
        {
          id: 'ch-unbilled',
          versionIds: ['v1'],
          description: '制版及头样加急打样费用（共 2)',
          amount: 150,
          currency: 'USD',
          evidence: '邮件确认',
          at: '2026-10-16T08:00:00Z',
          actor: '顾言',
        },
        {
          id: 'ch-billed',
          versionIds: ['v1'],
          description: '面料色样打样费',
          amount: 80,
          currency: 'USD',
          evidence: '合同约定',
          invoiceId: 'inv-1',
          at: '2026-10-15T08:00:00Z',
          actor: '顾言',
        },
      ],
      makingFees: [{ sampleId: 'smp-1', versionId: 'v1', sampleCode: 'SMP-001', form: '头样', amount: 320, currency: 'CNY', recordedAt: '2026-10-14T08:00:00Z', recordedBy: '顾言' }],
      expenses: [{ id: 'exp-1', versionId: 'v1', description: '顺丰加急寄样运费', amount: 45, currency: 'CNY', date: '2026-10-14', at: '2026-10-14T08:00:00Z', actor: '顾言' }],
      invoices: [{ invoiceId: 'inv-1', chargeIds: ['ch-billed'], lines: [], fileIds: [], at: '2026-10-15T08:00:00Z', actor: '顾言' }],
    },
  } as unknown as MistDev;
  const state = {
    devs: [dev],
    versions: [{ id: 'v1', devId: 'dev-1', label: 'V1', sampleIds: ['smp-1'] }],
    invoices: [{
      id: 'inv-1',
      code: 'DI-2026-0001',
      devId: 'dev-1',
      kind: 'development',
      amount: 80,
      open: 80,
      currency: 'USD',
      financeStatus: 'pending',
    }],
    fulfillment: {
      samples: [{ id: 'smp-1', source: { kind: 'version', devId: 'dev-1', versionId: 'v1' }, code: 'SMP-001', form: '头样' }],
      sampleMovements: [],
    },
  } as unknown as MistState;
  return { dev, state };
}

describe('DevBillingCard row layout polish', () => {
  it('prevents wrapping currency and truncating status pill on unbilled charge, billed charge, invoice and expense rows', async () => {
    const { dev, state } = fixture();
    await act(async () => {
      root!.render(
        <Nav.Provider value={{ route: { view: 'development/detail', id: dev.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
          <DevBillingCard state={state} dev={dev} run={vi.fn(async () => undefined)} />
        </Nav.Provider>,
      );
    });

    const unbilledLabel = getByRole(host, 'checkbox', { name: '制版及头样加急打样费用（共 2)' });
    const unbilledRow = unbilledLabel.closest('.mist-row') as HTMLElement;
    const descWrap = unbilledLabel.closest('.mist-check')!.parentElement as HTMLElement;
    const unbilledAmount = getByText(unbilledRow, '150.00 USD') as HTMLElement;
    const unbilledPill = getByText(unbilledRow, '未开票').closest('.mist-pill') as HTMLElement;
    const metaGroup = unbilledAmount.parentElement as HTMLElement;
    const voidBtn = getByRole(unbilledRow, 'button', { name: '作废' });

    expect(unbilledRow.style.flexWrap).toBe('wrap');
    expect(descWrap.style.flex).toBe('1 1 180px');
    expect(descWrap.style.display).toBe('flex');
    expect(descWrap.style.alignItems).toBe('center');
    expect(descWrap.style.minWidth).toBe('0px');
    expect(descWrap.style.overflowWrap).toBe('anywhere');
    expect(metaGroup.contains(unbilledPill)).toBe(true);
    expect(metaGroup.contains(voidBtn)).toBe(true);
    expect(metaGroup.style.display).toBe('flex');
    expect(metaGroup.style.flexShrink).toBe('0');
    expect(metaGroup.style.maxWidth).toBe('100%');
    expect(metaGroup.style.flexWrap).toBe('wrap');
    expect(unbilledAmount.style.whiteSpace).toBe('nowrap');
    expect(unbilledPill.parentElement!.style.flexShrink).toBe('0');
    expect(unbilledPill.parentElement!.style.maxWidth).toBe('100%');

    // 已开票收费行与开发发票行同样保持金额与状态标签防换行防截断
    const billedRow = getByText(host, '面料色样打样费').closest('.mist-row') as HTMLElement;
    const billedMeta = getByText(billedRow, '80.00 USD').parentElement as HTMLElement;
    expect(billedRow.style.flexWrap).toBe('wrap');
    expect(billedMeta.style.maxWidth).toBe('100%');
    expect(getByText(billedRow, '80.00 USD').style.whiteSpace).toBe('nowrap');
    expect(getByText(billedRow, '已开票').closest('.mist-pill')!.parentElement!.style.flexShrink).toBe('0');

    const invoiceRow = getByText(host, 'DI-2026-0001').closest('.mist-row') as HTMLElement;
    const invoiceMeta = getByText(invoiceRow, '80.00 USD').parentElement as HTMLElement;
    expect(invoiceRow.style.flexWrap).toBe('wrap');
    expect(invoiceMeta.style.maxWidth).toBe('100%');
    expect(getByText(invoiceRow, '80.00 USD').style.whiteSpace).toBe('nowrap');
    expect(getByText(invoiceRow, '待财务确认').closest('.mist-pill')!.parentElement!.style.flexShrink).toBe('0');

    // 展开本案支出后核对制作费行与额外费用金额不折行
    await act(async () => getByRole(host, 'button', { name: /本案支出/ }).click());
    const sampleRow = getByText(host, 'SMP-001').closest('.mist-row') as HTMLElement;
    expect(sampleRow.style.flexWrap).toBe('wrap');
    expect(getByText(sampleRow, '320.00 CNY').style.whiteSpace).toBe('nowrap');
    const extraAmount = getByText(host, '45.00 CNY') as HTMLElement;
    expect(extraAmount.style.whiteSpace).toBe('nowrap');
    expect(extraAmount.parentElement!.style.overflowWrap).toBe('anywhere');
  });
});
