// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistDev, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { bindBusinessClock } from '../runtime/businessClock';
import { GarmentTrimTasks } from './GarmentTrimTasks';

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

describe('GarmentTrimTasks supplier status date gate & edit retention (W29 P1-5)', () => {
  it('enables creating with future-scheduled paused suppliers and retains bound blocked supplier when editing', async () => {
    let n = 0;
    const ctx: MistContext = { id: () => `gtt-${++n}`, actorName: '测试', now: '2026-10-14T04:00:00.000Z' };
    const state: MistState = createMistState(ctx, 'empty');
    state.market.suppliers.push(
      { id: 'sup-future-paused', code: 'S-1', name: '未来暂停拉链厂', type: '辅料供应商', capabilities: '拉链', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'paused', statusFrom: '2026-10-25', contacts: [{ id: 'c1', name: '林工', role: '销售', email: '', phone: '', primary: true }], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
      { id: 'sup-blocked-bound', code: 'S-2', name: '原绑定已停用厂', type: '辅料供应商', capabilities: '拉链', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'blocked', statusFrom: '2026-10-01', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
      { id: 'sup-blocked-other', code: 'S-3', name: '其他已停用厂', type: '辅料供应商', capabilities: '拉链', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'blocked', statusFrom: '2026-10-01', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
    );
    const dev = {
      id: 'dev-1',
      code: 'DEV-1',
      name: '风衣开发',
      versionIds: ['ver-1'],
      values: { domain: 'garment' },
      trimTasks: [{
        id: 'task-1',
        code: 'TRM-01',
        requirements: '金属拉链 5# 哑黑',
        supplierId: 'sup-blocked-bound',
        supplierName: '原绑定已停用厂',
        contact: '陈经理',
        quantity: '50',
        unit: '条',
        dueDate: '2026-11-01',
        fileIds: [],
        notices: [],
        createdAt: ctx.now,
        updatedAt: ctx.now,
      }],
    } as unknown as MistDev;
    bridge.current = { state, workspace: { id: 'w1', revision: 3 }, run: vi.fn(), saving: false, pending: null };

    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'development/detail', id: 'dev-1' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <GarmentTrimTasks dev={dev} />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    // 1. 新建入口因存在未来生效暂停供应商而可用，下拉仅列出有效供应商（含未来暂停）
    const createBtn = getByRole(host, 'button', { name: '安排辅料任务' }) as HTMLButtonElement;
    expect(createBtn.disabled).toBe(false);
    await act(async () => createBtn.click());
    let dlg = getByRole(document.body, 'dialog', { name: '安排辅料任务' });
    let supSelect = getByLabelText(dlg, '供应商') as HTMLSelectElement;
    expect([...supSelect.options].map(o => o.value).filter(Boolean)).toEqual(['sup-future-paused']);
    await act(async () => getByRole(dlg, 'button', { name: '取消' }).click());

    // 2. 编辑已有任务时保留原绑定已停用供应商，且不暴露其他已停用供应商
    await act(async () => getByRole(host, 'button', { name: '修改要求' }).click());
    dlg = getByRole(document.body, 'dialog', { name: '修改辅料任务' });
    supSelect = getByLabelText(dlg, '供应商') as HTMLSelectElement;
    expect([...supSelect.options].map(o => o.value).filter(Boolean)).toEqual(['sup-future-paused', 'sup-blocked-bound']);
    expect(supSelect.value).toBe('sup-blocked-bound');
  });
});
