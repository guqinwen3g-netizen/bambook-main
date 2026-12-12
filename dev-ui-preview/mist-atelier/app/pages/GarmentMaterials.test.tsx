// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistDev, type MistState, type MistVersion } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { bindBusinessClock } from '../runtime/businessClock';
import { GarmentMaterials } from './GarmentMaterials';

const bridge = vi.hoisted(() => ({ current: null as any }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current }));
vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'buyer', displayName: '采购员' },
    hasPermission: () => true,
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  bindBusinessClock({ mode: 'fixed', at: '2026-10-14T04:00:00.000Z', timezone: 'Asia/Shanghai' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  bindBusinessClock(undefined);
});

describe('GarmentMaterials supplier status date gate (W29 P1-5)', () => {
  it('allows future-scheduled paused supplier quotes and excludes already-effective paused/blocked quotes', async () => {
    let n = 0;
    const ctx: MistContext = { id: () => `gm-${++n}`, actorName: '测试', now: '2026-10-14T04:00:00.000Z' };
    const state: MistState = createMistState(ctx, 'empty');
    state.market.suppliers.push(
      { id: 'sup-active', code: 'S-1', name: '在用纽扣厂', type: '辅料供应商', capabilities: '纽扣', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'active', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
      { id: 'sup-future-paused', code: 'S-2', name: '未来暂停辅料厂', type: '辅料供应商', capabilities: '纽扣', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'paused', statusFrom: '2026-10-20', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
      { id: 'sup-effective-paused', code: 'S-3', name: '已生效暂停辅料厂', type: '辅料供应商', capabilities: '纽扣', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'paused', statusFrom: '2026-10-14', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
    );
    state.market.products.push({
      id: 'trim-1',
      sku: 'TRM-BTN-01',
      name: '牛角扣',
      category: 'trimming',
      season: 'AW26',
      supplierId: 'sup-active',
      supplierCode: '',
      composition: '',
      specification: '20L',
      color: '深棕',
      unit: '颗',
      currency: 'CNY',
      cost: '1.2',
      refPrice: '1.5',
      status: 'active',
      fileIds: [],
      sourceDevId: '',
      sourceVersionId: '',
      sources: [
        { supplierId: 'sup-active', supplierCode: '', price: '1.20', currency: 'CNY', moq: '100', leadDays: 7, quoteTerms: { date: '2026-10-10', unit: '颗', moqUnit: '颗', conditions: '', fileIds: [] } },
        { supplierId: 'sup-future-paused', supplierCode: '', price: '1.10', currency: 'CNY', moq: '100', leadDays: 5, quoteTerms: { date: '2026-10-11', unit: '颗', moqUnit: '颗', conditions: '', fileIds: [] } },
        { supplierId: 'sup-effective-paused', supplierCode: '', price: '1.00', currency: 'CNY', moq: '100', leadDays: 5, quoteTerms: { date: '2026-10-12', unit: '颗', moqUnit: '颗', conditions: '', fileIds: [] } },
      ],
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
    const dev = { id: 'dev-1', code: 'DEV-1', name: '风衣开发', versionIds: ['ver-1'], values: { domain: 'garment' }, trimTasks: [] } as unknown as MistDev;
    const version = { id: 'ver-1', devId: 'dev-1', label: 'R1-A', factory: '成衣厂', materialUses: [], confirmations: [] } as unknown as MistVersion;
    bridge.current = { state, workspace: { id: 'w1', revision: 1 }, run: vi.fn(), saving: false, pending: null };

    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'development/detail', id: 'dev-1' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <GarmentMaterials dev={dev} version={version} />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    await act(async () => {
      getByRole(host, 'button', { name: '选用辅料' }).click();
    });
    const dlg = getByRole(document.body, 'dialog', { name: '选用辅料' });
    const prodSelect = getByLabelText(dlg, '选用辅料') as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(prodSelect, 'trim-1');
      prodSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const quoteSelect = getByLabelText(dlg, '供应报价') as HTMLSelectElement;
    const values = [...quoteSelect.options].map(o => o.value);
    expect(values).toContain('sup-active');
    expect(values).toContain('sup-future-paused');
    expect(values).not.toContain('sup-effective-paused');
  });
});
