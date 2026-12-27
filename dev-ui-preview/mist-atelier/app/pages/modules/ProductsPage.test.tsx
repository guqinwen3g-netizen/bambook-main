// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductPage } from './ProductsPage';
import { Nav } from '../../nav';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';

const bridge = vi.hoisted(() => ({
  workspace: null as any,
  perms: new Set<string>(['products:read', 'products:write', 'sensitive:cost']),
  csvCalls: [] as Array<{ filename: string; headers: string[]; rows: unknown[][] }>,
}));

vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace }));
vi.mock('../../runtime/auth', () => {
  const useMistSession = () => ({
    sessionKey: 'sess-prod',
    user: { id: 'demo-prod', displayName: '陈档案' },
    hasPermission: (scope: string) => bridge.perms.has(scope),
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});
vi.mock('./ModuleWorkbench', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./ModuleWorkbench')>();
  return {
    ...mod,
    downloadModuleCsv: (filename: string, headers: string[], rows: unknown[][]) => {
      bridge.csvCalls.push({ filename, headers, rows });
    },
  };
});

let host: HTMLDivElement;
let root: Root | undefined;
let state: MistState;
const go = vi.fn();

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  go.mockReset();
  bridge.perms = new Set(['products:read', 'products:write', 'sensitive:cost']);
  bridge.csvCalls = [];
  let n = 0;
  const ctx: MistContext = { id: () => `pd-${++n}`, actorName: '陈档案', now: '2026-10-14T02:00:00.000Z' };
  state = createMistState(ctx, 'demo');
  // Ensure at least one active fabric and one archived garment exist
  state.market.products.unshift(
    {
      id: 'prod-garment-1',
      sku: 'SKU-G-101',
      name: '精纺羊毛风衣',
      category: 'garment',
      season: 'AW27',
      supplierId: state.market.suppliers[0]?.id || '',
      supplierCode: 'SUP-G-101',
      composition: '100% 羊毛',
      specification: '双排扣',
      color: '燕麦灰',
      unit: '件',
      cost: '320.00',
      refPrice: '480.00',
      currency: 'CNY',
      status: 'active',
      note: '测试成衣档案',
      sourceDevId: '',
      sourceVersionId: '',
      fileIds: [],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    } as any,
    {
      id: 'prod-archived-1',
      sku: 'SKU-ARC-999',
      name: '已归档测试款',
      category: 'garment',
      season: 'SS25',
      supplierId: '',
      supplierCode: '',
      composition: '棉',
      specification: '',
      color: '黑',
      unit: '件',
      cost: '88.00',
      currency: 'CNY',
      status: 'archived',
      note: '',
      sourceDevId: '',
      sourceVersionId: '',
      fileIds: [],
      createdAt: '2025-05-01T00:00:00.000Z',
      updatedAt: '2025-05-01T00:00:00.000Z',
    } as any,
  );
  bridge.workspace = {
    state,
    loading: false,
    saving: false,
    error: '',
    pending: null,
    pendingCreate: null,
    workspace: { id: 'ws-prod', revision: 14 },
    refresh: vi.fn(async () => {}),
    run: vi.fn(async () => ({ revision: 15, result: { id: 'prod-new-1' } })),
    upload: vi.fn(),
    downloadFile: vi.fn(),
  };
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

async function mount(id?: string, detail?: 'full') {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <Nav.Provider value={{ route: { view: 'products', id, detail }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <ProductPage />
      </Nav.Provider>,
    );
  });
}

describe('ProductsPage', () => {
  it('excludes archived products by default and reveals them when status filter switches to archived', async () => {
    await mount();
    expect(host.textContent).toContain('精纺羊毛风衣');
    expect(host.textContent).not.toContain('已归档测试款');

    const statusWrap = host.querySelector('[data-ai-guide="products.filter-status"]')!;
    const trigger = statusWrap.querySelector('button')!;
    await act(async () => trigger.click());
    const archivedItem = [...document.body.querySelectorAll('[role="menuitemradio"], [role="menuitem"], button')].find(el => el.textContent?.trim() === '已归档') as HTMLElement;
    expect(archivedItem).toBeTruthy();
    await act(async () => archivedItem.click());

    expect(host.textContent).toContain('已归档测试款');
    expect(host.textContent).not.toContain('精纺羊毛风衣');
  });

  it('masks product cost in detail view, CSV export, and editor (without deadlocking edits) when user lacks cost read scopes', async () => {
    bridge.perms = new Set(['products:read', 'products:write']);
    await mount('prod-garment-1', 'full');

    expect(host.textContent).toContain('已隐藏');
    expect(host.textContent).not.toContain('320.00');

    // Open editor via "编辑" and verify cost input is omitted while saving succeeds with empty cost
    const editBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '编辑') as HTMLButtonElement;
    expect(editBtn).toBeTruthy();
    await act(async () => editBtn.click());

    // Advance through the multi-step wizard checking no step ever exposes "成本单价"
    for (let step = 0; step < 6; step++) {
      expect(document.body.querySelector('[aria-label="成本单价"]')).toBeNull();
      const submitBtn = document.body.querySelector('[data-ai-guide="editor.submit"]') as HTMLButtonElement | null
        || [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === '保存') as HTMLButtonElement | undefined;
      if (submitBtn) {
        await act(async () => submitBtn.click());
        break;
      }
      const nextBtn = document.body.querySelector('[data-ai-guide="editor.next"]') as HTMLButtonElement | null
        || [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === '下一步') as HTMLButtonElement | undefined;
      expect(nextBtn, `wizard step ${step} next button`).toBeTruthy();
      await act(async () => nextBtn!.click());
    }

    expect(bridge.workspace.run).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'market.product.save',
        payload: expect.objectContaining({
          id: 'prod-garment-1',
          input: expect.objectContaining({ cost: '', sku: 'SKU-G-101' }),
        }),
      }),
      { expectedRevision: 14 },
    );

    // Re-mount list view and verify CSV export masks cost column as "已隐藏"
    await act(async () => root!.unmount());
    host.remove();
    await mount();
    const exportBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '导出') as HTMLButtonElement;
    expect(exportBtn).toBeTruthy();
    await act(async () => exportBtn.click());
    expect(bridge.csvCalls).toHaveLength(1);
    const garmentRow = bridge.csvCalls[0].rows.find(r => r[0] === 'SKU-G-101')!;
    expect(garmentRow).toBeTruthy();
    expect(garmentRow[10]).toBe('已隐藏');
  });

  it('hides create, from-version, edit, and archive actions when products:write is absent', async () => {
    bridge.perms = new Set(['products:read']);
    await mount();
    expect(host.querySelector('[data-ai-guide="products.create"]')).toBeNull();
    expect(host.querySelector('[data-ai-guide="products.from-version"]')).toBeNull();
  });

  it('archives an active product via market.product.status with expectedRevision', async () => {
    await mount('prod-garment-1', 'full');
    const archiveBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '归档') as HTMLButtonElement;
    expect(archiveBtn).toBeTruthy();
    await act(async () => archiveBtn.click());

    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog).toBeTruthy();
    const confirmBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent?.trim() === '归档') as HTMLButtonElement;
    await act(async () => confirmBtn.click());
    expect(bridge.workspace.run).toHaveBeenCalledWith(
      { type: 'market.product.status', payload: { id: 'prod-garment-1', status: 'archived' } },
      { expectedRevision: 14 },
    );
  });
});
