// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistDev, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav, type Route } from '../nav';
import { bindBusinessClock } from '../runtime/businessClock';
import { GarmentTrimTasks } from './GarmentTrimTasks';
import { BomPage } from './modules/BomPage';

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

  it('filters out service suppliers and relation-held suppliers consistently on create and edit (W37)', async () => {
    let n = 0;
    const ctx: MistContext = { id: () => `gtt-w37-${++n}`, actorName: '测试', now: '2026-10-14T04:00:00.000Z' };
    const state: MistState = createMistState(ctx, 'empty');
    state.market.suppliers.push(
      { id: 'sup-service', code: 'S-SVC', name: '浦江货代服务商', type: '服务商', capabilities: '物流', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 0, status: 'active', blockReason: '', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
      { id: 'sup-held', code: 'S-HOLD', name: '冻结往来拉链厂', type: '辅料', capabilities: '拉链', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 7, status: 'active', blockReason: '', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
      { id: 'sup-ok', code: 'S-OK', name: '未来暂停有效扣厂', type: '辅料', capabilities: '纽扣', country: 'CN', address: '', capacity: 0, capacityUnit: '', leadDays: 5, status: 'paused', statusFrom: '2026-10-25', blockReason: '月底盘点', contacts: [], certificates: [], ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
    );
    state.market.relations.push({
      id: 'rel-held',
      name: '冻结往来拉链厂',
      category: 'Supplier',
      customerId: '',
      supplierId: 'sup-held',
      country: 'CN',
      address: '',
      aliases: [],
      status: 'active',
      hold: { reason: '合同复核', at: ctx.now, actor: '管理员' },
      contacts: [],
      fileIds: [],
      note: '',
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
    const dev = {
      id: 'dev-w37',
      code: 'DEV-W37',
      name: '夹克开发',
      versionIds: ['ver-1'],
      values: { domain: 'garment' },
      trimTasks: [],
    } as unknown as MistDev;
    bridge.current = { state, workspace: { id: 'w1', revision: 1 }, run: vi.fn(), saving: false, pending: null };

    const renderCard = async () => {
      await act(async () => {
        root!.render(
          <MistRoot>
            <ToastProvider>
              <Nav.Provider value={{ route: { view: 'development/detail', id: 'dev-w37' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
                <GarmentTrimTasks dev={dev} />
              </Nav.Provider>
            </ToastProvider>
          </MistRoot>,
        );
      });
    };

    await renderCard();
    const createBtn = getByRole(host, 'button', { name: '安排辅料任务' }) as HTMLButtonElement;
    expect(createBtn.disabled).toBe(false);
    await act(async () => createBtn.click());
    const dlg = getByRole(document.body, 'dialog', { name: '安排辅料任务' });
    const supSelect = getByLabelText(dlg, '供应商') as HTMLSelectElement;
    // 仅出现未来暂停但当前有效的生产供应商；服务商和冻结往来供应商一律不出现
    expect([...supSelect.options].map(o => o.value).filter(Boolean)).toEqual(['sup-ok']);
    await act(async () => getByRole(dlg, 'button', { name: '取消' }).click());

    // 若移除唯一有效供应商，仅剩服务商与冻结往来供应商时，新建入口禁用
    state.market.suppliers = state.market.suppliers.filter(s => s.id !== 'sup-ok');
    await renderCard();
    expect((getByRole(host, 'button', { name: '安排辅料任务' }) as HTMLButtonElement).disabled).toBe(true);

    // 编辑既有任务：原绑定为冻结往来生产供应商时保留并附原因标签；原绑定若为服务商则绝不放进下拉
    dev.trimTasks = [
      { id: 't-held', code: 'DEV-W37-TL01', requirements: '拉链', supplierId: 'sup-held', supplierName: '冻结往来拉链厂', contact: '', quantity: '10', unit: '条', dueDate: '2026-11-01', fileIds: [], notices: [] },
      { id: 't-svc', code: 'DEV-W37-TL02', requirements: '异常旧单', supplierId: 'sup-service', supplierName: '浦江货代服务商', contact: '', quantity: '10', unit: '条', dueDate: '2026-11-01', fileIds: [], notices: [] },
    ];
    await renderCard();
    const editButtons = getAllByRole(host, 'button', { name: '修改要求' });
    await act(async () => editButtons[0].click());
    let editDlg = getByRole(document.body, 'dialog', { name: '修改辅料任务' });
    let editSelect = getByLabelText(editDlg, '供应商') as HTMLSelectElement;
    expect([...editSelect.options].map(o => o.value).filter(Boolean)).toEqual(['sup-held']);
    expect([...editSelect.options].find(o => o.value === 'sup-held')?.textContent).toContain('原供应商');
    expect([...editSelect.options].find(o => o.value === 'sup-held')?.textContent).toContain('往来已冻结');
    await act(async () => getByRole(editDlg, 'button', { name: '取消' }).click());

    await act(async () => editButtons[1].click());
    editDlg = getByRole(document.body, 'dialog', { name: '修改辅料任务' });
    editSelect = getByLabelText(editDlg, '供应商') as HTMLSelectElement;
    expect([...editSelect.options].map(o => o.value).filter(Boolean)).toEqual([]);
    await act(async () => getByRole(editDlg, 'button', { name: '取消' }).click());
  });

  it('prevents same-tick double-click on generate and unconditionally releases lock on failure (W37)', async () => {
    let n = 0;
    const ctx: MistContext = { id: () => `gtt-lock-${++n}`, actorName: '测试', now: '2026-10-14T04:00:00.000Z' };
    const state: MistState = createMistState(ctx, 'empty');
    state.settings.companyProfile = { legalName: '测试公司', address: '上海', phone: '021' } as NonNullable<typeof state.settings.companyProfile>;
    let rejectFirst!: (err: Error) => void;
    const run = vi.fn()
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }))
      .mockResolvedValueOnce({ result: { fileId: 'pdf-2' } });
    const dev = {
      id: 'dev-lock',
      code: 'DEV-LOCK',
      name: '外套开发',
      versionIds: ['ver-1'],
      values: { domain: 'garment' },
      trimTasks: [{
        id: 'task-lock',
        code: 'DEV-LOCK-TL01',
        requirements: '金属四合扣',
        supplierId: 'sup-1',
        supplierName: '纽扣厂',
        contact: '王工',
        quantity: '100',
        unit: '套',
        dueDate: '2026-11-01',
        fileIds: [],
        notices: [],
      }],
    } as unknown as MistDev;
    bridge.current = { state, workspace: { id: 'w1', revision: 1 }, run, saving: false, pending: null };

    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'development/detail', id: 'dev-lock' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <GarmentTrimTasks dev={dev} />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    const genBtn = getByRole(host, 'button', { name: '生成辅料通知单' }) as HTMLButtonElement;
    // 同 tick 双击只发一次请求（即使 w.saving 尚未切换）
    await act(async () => {
      genBtn.click();
      genBtn.click();
    });
    expect(run).toHaveBeenCalledTimes(1);

    // 首次失败后展示错误并无条件释放同步锁，允许再次重试并成功
    await act(async () => {
      rejectFirst(new Error('PDF 服务暂时不可用'));
      await Promise.resolve();
    });
    expect(host.textContent).toContain('PDF 服务暂时不可用');

    await act(async () => {
      getByRole(host, 'button', { name: '生成辅料通知单' }).click();
    });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('BomPage W37 source anchor links & create/edit filter guard', () => {
  it('renders product, dev-version, and order links without false order-missing warnings, and filters new BOM options', async () => {
    let n = 0;
    const ctx: MistContext = { id: () => `bom-ui-${++n}`, actorName: '测试', now: '2026-10-14T04:00:00.000Z' };
    const state: MistState = createMistState(ctx, 'empty');
    state.orders.push(
      { id: 'ord-ok', code: 'SO-OK-01', type: 'garment', customerId: 'c1', customer: '正常客户', season: 'AW26', lines: 1, qty: 100, amount: 1000, currency: 'USD', due: '2026-12-01', progress: 0, state: '生产中', tone: 'neutral', owner: '测试', ownerId: 'buyer', img: 'coat', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now, governance: { status: 'approved', rounds: [], effectiveVersion: 1, contract: {} as any } },
      { id: 'ord-cancel', code: 'SO-CAN-01', type: 'garment', customerId: 'c1', customer: '取消客户', season: 'AW26', lines: 1, qty: 50, amount: 500, currency: 'USD', due: '2026-12-01', progress: 0, state: '已取消', tone: 'bad', owner: '测试', ownerId: 'buyer', img: 'coat', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now, governance: { status: 'cancelled', rounds: [], effectiveVersion: 1, contract: {} as any } },
      { id: 'ord-void', code: 'SO-VOID-01', type: 'garment', customerId: 'c1', customer: '作废客户', season: 'AW26', lines: 1, qty: 20, amount: 200, currency: 'USD', due: '2026-12-01', progress: 0, state: '已作废', tone: 'neutral', owner: '测试', ownerId: 'buyer', img: 'coat', checklist: [], handoffAt: null, createdAt: ctx.now, updatedAt: ctx.now, governance: { status: 'void', rounds: [], effectiveVersion: 0, contract: {} as any } },
    );
    state.orderLines.push(
      { id: 'line-ok', orderId: 'ord-ok', name: '风衣', style: 'ST-OK', img: 'coat', qty: 100, unit: '件', price: 10, made: 0, qc: 0 } as any,
      { id: 'line-cancel', orderId: 'ord-cancel', name: '取消款', style: 'ST-CAN', img: 'coat', qty: 50, unit: '件', price: 10, made: 0, qc: 0 } as any,
      { id: 'line-void', orderId: 'ord-void', name: '作废款', style: 'ST-VOID', img: 'coat', qty: 20, unit: '件', price: 10, made: 0, qc: 0 } as any,
    );
    state.market.products.push(
      { id: 'prod-ok', sku: 'SKU-OK', name: '在用羊毛大衣', category: 'garment', status: 'active', season: 'AW26', supplierId: '', supplierCode: '', composition: '', specification: '', color: '', unit: '件', cost: '100', currency: 'CNY', sourceDevId: '', sourceVersionId: '', fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
      { id: 'prod-arc', sku: 'SKU-ARC', name: '归档旧大衣', category: 'garment', status: 'archived', season: 'AW25', supplierId: '', supplierCode: '', composition: '', specification: '', color: '', unit: '件', cost: '90', currency: 'CNY', sourceDevId: '', sourceVersionId: '', fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now },
    );
    state.devs.push({ id: 'dev-1', code: 'DEV-001', name: '开发外套', versionIds: ['ver-1'], values: { domain: 'garment' } } as any);
    state.versions.push({ id: 'ver-1', devId: 'dev-1', label: 'V1 首样' } as any);
    state.platform.boms.push(
      { id: 'bom-prod', code: 'BOM-P1', orderId: '', productId: 'prod-ok', description: '产品档案参考成本', currency: 'CNY', lines: [{ description: '面料', quantity: 2, unit: '米', wastagePercent: 0, unitCost: 30 }], labor: 10, overhead: 0, total: 70, state: 'Draft', createdAt: ctx.now },
      { id: 'bom-ver', code: 'BOM-V1', orderId: '', devId: 'dev-1', versionId: 'ver-1', description: '开发版本参考成本', currency: 'CNY', lines: [{ description: '面料', quantity: 2, unit: '米', wastagePercent: 0, unitCost: 30 }], labor: 10, overhead: 0, total: 70, state: 'Draft', createdAt: ctx.now },
      { id: 'bom-line', code: 'BOM-L1', orderId: 'ord-ok', lineId: 'line-ok', description: '订单条目参考成本', currency: 'CNY', lines: [{ description: '面料', quantity: 2, unit: '米', wastagePercent: 0, unitCost: 30 }], labor: 10, overhead: 0, total: 70, state: 'Draft', createdAt: ctx.now },
      { id: 'bom-missing-prod', code: 'BOM-MP', orderId: '', productId: 'prod-gone', description: '丢失产品BOM', currency: 'CNY', lines: [], labor: 0, overhead: 0, total: 0, state: 'Confirmed', createdAt: ctx.now },
      { id: 'bom-missing-ver', code: 'BOM-MV', orderId: '', devId: 'dev-gone', versionId: 'ver-gone', description: '丢失版本BOM', currency: 'CNY', lines: [], labor: 0, overhead: 0, total: 0, state: 'Confirmed', createdAt: ctx.now },
      { id: 'bom-missing-ord', code: 'BOM-MO', orderId: 'ord-gone', description: '丢失订单BOM', currency: 'CNY', lines: [], labor: 0, overhead: 0, total: 0, state: 'Confirmed', createdAt: ctx.now },
      { id: 'bom-no-anchor', code: 'BOM-NA', orderId: '', description: '无锚点历史BOM', currency: 'CNY', lines: [], labor: 0, overhead: 0, total: 0, state: 'Confirmed', createdAt: ctx.now },
      { id: 'bom-hist-cancel', code: 'BOM-HC', orderId: 'ord-cancel', lineId: 'line-cancel', description: '历史已取消订单草稿', currency: 'CNY', lines: [{ description: '面料', quantity: 1, unit: '米', wastagePercent: 0, unitCost: 10 }], labor: 5, overhead: 0, total: 15, state: 'Draft', createdAt: ctx.now },
      { id: 'bom-hist-arc', code: 'BOM-HA', orderId: '', productId: 'prod-arc', description: '历史已归档产品草稿', currency: 'CNY', lines: [{ description: '面料', quantity: 1, unit: '米', wastagePercent: 0, unitCost: 10 }], labor: 5, overhead: 0, total: 15, state: 'Draft', createdAt: ctx.now },
    );

    const go = vi.fn();
    bridge.current = { state, workspace: { id: 'w1', revision: 1 }, loading: false, saving: false, pending: null, error: '', run: vi.fn(), refresh: vi.fn(), recover: vi.fn() };

    const renderBom = async (route: Route) => {
      await act(async () => {
        root!.render(
          <MistRoot>
            <ToastProvider>
              <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
                <BomPage />
              </Nav.Provider>
            </ToastProvider>
          </MistRoot>,
        );
      });
    };

    // 1. 产品档案锚定 BOM：渲染产品直达按钮，零「来源订单已不可见」误报
    await renderBom({ view: 'bom', id: 'bom-prod', section: 'reference', detail: 'full' });
    expect(host.textContent).not.toContain('来源订单已不可见');
    await act(async () => getByRole(host, 'button', { name: /SKU-OK · 在用羊毛大衣/ }).click());
    expect(go).toHaveBeenLastCalledWith('products', 'prod-ok', { detail: 'full' });

    // 2. 开发版本锚定 BOM：渲染开发版本直达按钮，零「来源订单已不可见」误报
    await renderBom({ view: 'bom', id: 'bom-ver', section: 'reference', detail: 'full' });
    expect(host.textContent).not.toContain('来源订单已不可见');
    await act(async () => getByRole(host, 'button', { name: /DEV-001 · V1 首样/ }).click());
    expect(go).toHaveBeenLastCalledWith('development/detail', 'dev-1', { versionId: 'ver-1' });

    // 3. 订单行锚定 BOM：渲染订单直达按钮并带 orderLineId
    await renderBom({ view: 'bom', id: 'bom-line', section: 'reference', detail: 'full' });
    expect(host.textContent).not.toContain('来源订单已不可见');
    await act(async () => getByRole(host, 'button', { name: /SO-OK-01 · ST-OK/ }).click());
    expect(go).toHaveBeenLastCalledWith('orders/detail', 'ord-ok', { orderLineId: 'line-ok' });

    // 4. 来源确实缺失时按对应类型提示，不误报「来源订单已不可见」
    await renderBom({ view: 'bom', id: 'bom-missing-prod', section: 'reference', detail: 'full' });
    expect(host.textContent).toContain('来源产品已不可见');
    expect(host.textContent).not.toContain('来源订单已不可见');

    await renderBom({ view: 'bom', id: 'bom-missing-ver', section: 'reference', detail: 'full' });
    expect(host.textContent).toContain('来源开发版本已不可见');
    expect(host.textContent).not.toContain('来源订单已不可见');

    await renderBom({ view: 'bom', id: 'bom-missing-ord', section: 'reference', detail: 'full' });
    expect(host.textContent).toContain('来源订单已不可见');

    await renderBom({ view: 'bom', id: 'bom-no-anchor', section: 'reference', detail: 'full' });
    expect(host.textContent).toContain('来源已不可见');
    expect(host.textContent).not.toContain('来源订单已不可见');

    // 5. 新建参考成本表单：过滤已取消订单、已作废订单及其条目、已归档产品
    await renderBom({ view: 'bom', section: 'reference' });
    await act(async () => getAllByRole(host, 'button', { name: '新建' })[0].click());
    let anchorSelect = getByLabelText(host, '适用于') as HTMLSelectElement;
    const newOptions = [...anchorSelect.options].map(o => o.value).filter(Boolean);
    expect(newOptions).toEqual(['o:ord-ok', 'l:ord-ok:line-ok', 'p:prod-ok', 'v:dev-1:ver-1']);
    expect(newOptions).not.toContain('o:ord-cancel');
    expect(newOptions).not.toContain('l:ord-cancel:line-cancel');
    expect(newOptions).not.toContain('o:ord-void');
    expect(newOptions).not.toContain('l:ord-void:line-void');
    expect(newOptions).not.toContain('p:prod-arc');

    // 6. 编辑历史草稿 BOM（原锚点为已取消订单 / 已归档产品）：保留原历史锚点且不暴露其他无效来源
    await renderBom({ view: 'bom', id: 'bom-hist-cancel', section: 'reference', detail: 'full' });
    expect(host.textContent).not.toContain('来源订单已不可见');
    await act(async () => getByRole(host, 'button', { name: '编辑' }).click());
    anchorSelect = getByLabelText(host, '适用于') as HTMLSelectElement;
    const editCancelOptions = [...anchorSelect.options].map(o => o.value).filter(Boolean);
    expect(anchorSelect.value).toBe('l:ord-cancel:line-cancel');
    expect(editCancelOptions).toContain('l:ord-cancel:line-cancel');
    expect(editCancelOptions).not.toContain('o:ord-void');
    expect(editCancelOptions).not.toContain('p:prod-arc');

    await renderBom({ view: 'bom', id: 'bom-hist-arc', section: 'reference', detail: 'full' });
    expect(host.textContent).toContain('SKU-ARC · 归档旧大衣（已归档）');
    expect(host.textContent).not.toContain('来源订单已不可见');
    await act(async () => getByRole(host, 'button', { name: '编辑' }).click());
    anchorSelect = getByLabelText(host, '适用于') as HTMLSelectElement;
    const editArcOptions = [...anchorSelect.options].map(o => o.value).filter(Boolean);
    expect(anchorSelect.value).toBe('p:prod-arc');
    expect(editArcOptions).toContain('p:prod-arc');
    expect(editArcOptions).not.toContain('o:ord-cancel');
    expect(editArcOptions).not.toContain('o:ord-void');
    expect(queryByRole(host, 'alert')).toBeNull();
  });
});

describe('GarmentTrimTasks expectedRevision locks (W149)', () => {
  it('locks opened expectedRevision (incl. 0, bump, retry, consumed revision, and notice generation) and closes editor on workspace switch', async () => {
    let n = 0;
    const ctx: MistContext = { id: () => `gtt149-${++n}`, actorName: '采购员', now: '2026-10-14T04:00:00.000Z' };
    const state: MistState = createMistState(ctx, 'empty');
    state.market.suppliers.push({
      id: 'sup-trim-149', code: 'S-149', name: '辅料厂', type: '辅料供应商', capabilities: '拉链', country: 'CN',
      address: '', capacity: 0, capacityUnit: '', leadDays: 5, status: 'active', contacts: [], certificates: [],
      ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
    });
    const dev = {
      id: 'dev-149', code: 'DEV-149', name: '夹克', versionIds: ['v1'], values: { domain: 'garment' },
      trimTasks: [{
        id: 't-149', code: 'TRM-149', requirements: '金属拉链', supplierId: 'sup-trim-149', supplierName: '辅料厂',
        contact: '陈经理', quantity: '20', unit: '条', dueDate: '2026-11-01', fileIds: [], notices: [],
        createdAt: ctx.now, updatedAt: ctx.now,
      }],
    } as unknown as MistDev;
    const run = vi.fn();
    bridge.current = { state, workspace: { id: 'w-149', revision: 0 }, run, saving: false, pending: null };
    const renderTrim = async () => {
      await act(async () => {
        root!.render(
          <MistRoot>
            <ToastProvider>
              <Nav.Provider value={{ route: { view: 'development/detail', id: 'dev-149' }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
                <GarmentTrimTasks dev={dev} />
              </Nav.Provider>
            </ToastProvider>
          </MistRoot>,
        );
      });
    };
    await renderTrim();

    // 1) notice generation locks revision 0, marks 0 consumed when receipt omits revision
    run.mockResolvedValueOnce({ result: {} });
    await act(async () => getByRole(host, 'button', { name: '生成辅料通知单' }).click());
    expect(run).toHaveBeenLastCalledWith(
      { type: 'development.trimTask.notice', payload: { devId: 'dev-149', taskId: 't-149' } },
      { expectedRevision: 0 },
    );
    // Same revision 0 still consumed -> omits expectedRevision
    run.mockResolvedValueOnce({ result: {} });
    await act(async () => getByRole(host, 'button', { name: '生成辅料通知单' }).click());
    expect(run).toHaveBeenLastCalledWith(
      { type: 'development.trimTask.notice', payload: { devId: 'dev-149', taskId: 't-149' } },
    );

    // 2) save dialog captures revision 3 (> 0) across bump to 8, retains on failure retry
    bridge.current.workspace = { id: 'w-149', revision: 3 };
    await renderTrim();
    await act(async () => getByRole(host, 'button', { name: '修改要求' }).click());
    const dlg = getByRole(document.body, 'dialog', { name: '修改辅料任务' });
    bridge.current.workspace = { id: 'w-149', revision: 8 };
    await renderTrim();
    run.mockRejectedValueOnce(new Error('版本冲突'));
    await act(async () => getByRole(dlg, 'button', { name: '保存任务' }).click());
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.trimTask.save', payload: expect.objectContaining({ devId: 'dev-149', taskId: 't-149' }) }),
      { expectedRevision: 3 },
    );
    expect(queryByRole(document.body, 'dialog', { name: '修改辅料任务' })).toBeTruthy();
    run.mockResolvedValueOnce({ result: {} });
    await act(async () => getByRole(dlg, 'button', { name: '保存任务' }).click());
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.trimTask.save', payload: expect.objectContaining({ devId: 'dev-149', taskId: 't-149' }) }),
      { expectedRevision: 3 },
    );

    // 3) workspace switch closes open editor
    await act(async () => getByRole(host, 'button', { name: '修改要求' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '修改辅料任务' })).toBeTruthy();
    bridge.current.workspace = { id: 'w-other', revision: 1 };
    await renderTrim();
    expect(queryByRole(document.body, 'dialog', { name: '修改辅料任务' })).toBeNull();
  });

  it('W149-R2 SF6: ignores late notice rejection after switching dev prop within the same workspace', async () => {
    let n = 0;
    const ctx: MistContext = { id: () => `gtt-sf6-${++n}`, actorName: '采购员', now: '2026-10-14T04:00:00.000Z' };
    const state: MistState = createMistState(ctx, 'empty');
    state.market.suppliers.push({
      id: 'sup-sf6', code: 'S-6', name: '辅料厂', type: '辅料供应商', capabilities: '拉链', country: 'CN',
      address: '', capacity: 0, capacityUnit: '', leadDays: 5, status: 'active', contacts: [], certificates: [],
      ratings: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
    });
    const mkDev = (id: string) => ({
      id, code: id.toUpperCase(), name: id, versionIds: ['v1'], values: { domain: 'garment' },
      trimTasks: [{
        id: 't-' + id, code: 'TRM-' + id, requirements: '拉链', supplierId: 'sup-sf6', supplierName: '辅料厂',
        contact: '', quantity: '10', unit: '条', dueDate: '2026-11-01', fileIds: [], notices: [],
        createdAt: ctx.now, updatedAt: ctx.now,
      }],
    } as unknown as MistDev);
    const devA = mkDev('dev-a');
    const devB = mkDev('dev-b');
    let rejectFirst!: (err: Error) => void;
    const run = vi.fn(() => new Promise((_resolve, reject) => { rejectFirst = reject; }));
    bridge.current = { state, workspace: { id: 'w-sf6', revision: 2 }, run, saving: false, pending: null };
    const renderDev = async (d: MistDev) => {
      await act(async () => {
        root!.render(
          <MistRoot>
            <ToastProvider>
              <Nav.Provider value={{ route: { view: 'development/detail', id: d.id }, go: vi.fn(), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
                <GarmentTrimTasks dev={d} />
              </Nav.Provider>
            </ToastProvider>
          </MistRoot>,
        );
      });
    };
    await renderDev(devA);
    await act(async () => getByRole(host, 'button', { name: '生成辅料通知单' }).click());
    expect(run).toHaveBeenCalledTimes(1);
    await renderDev(devB);
    await act(async () => { rejectFirst(new Error('dev-a 迟到失败')); });
    expect(host.textContent).not.toContain('dev-a 迟到失败');
  });
});
