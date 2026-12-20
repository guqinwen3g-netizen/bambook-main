// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole } from '@testing-library/dom';
import { Nav } from '../nav';
import { SearchPage } from './SearchPage';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';

const bridge = vi.hoisted(() => ({ state: null as any, can: (_: string) => true }));
vi.mock('../runtime/auth', () => { const useMistSession = () => ({ canAccessView: (v: string) => bridge.can(v) }); return { useMistSession, useOptionalMistSession: useMistSession }; });
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => ({ state: bridge.state, workspace: bridge.state ? { name: '真实空间' } : null }) }));
let root: Root | undefined, host: HTMLDivElement; const go = vi.fn();
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; go.mockReset(); bridge.can = () => true;
  bridge.state = { devs: [], drafts: [], customers: [{ id: 'c1', name: 'Panda Trading', code: 'C1' }], orders: Array.from({ length: 10 }, (_, i) => ({ id: 'o' + i, code: 'SO-' + i, customer: 'Panda Trading' })), invoices: [], market: {}, fulfillment: {}, platform: {} };
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; host?.remove(); });
async function render(section?: string) {
  if (!root) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); }
  await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'search', section }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() } as any}><SearchPage /></Nav.Provider>));
}
it('groups results, previews eight per group and opens a record at its route', async () => {
  await render('panda');
  expect(host.textContent).toContain('全部11');
  expect(host.querySelectorAll('[aria-label="订单"] [role="listitem"]')).toHaveLength(8);
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '显示全部 10 条')!.click());
  expect(host.querySelectorAll('[aria-label="订单"] [role="listitem"]')).toHaveLength(10);
  await act(async () => getByRole(getByRole(host, 'list', { name: '客户' }), 'button', { name: 'Panda Trading C1' }).click());
  expect(go).toHaveBeenCalledWith('crm', 'c1', { customerId: 'c1' });
});
it('hides records from pages the account cannot enter and says so when nothing matches', async () => {
  bridge.can = v => v !== 'orders' && v !== 'crm';
  await render('panda');
  expect(host.textContent).toContain('没有找到「panda」');
});
it('exposes search results as named actions inside their result list', async () => {
  await render('SO-3');
  const orders = getByRole(host, 'list', { name: '订单' });
  const open = getByRole(orders, 'button', { name: 'SO-3 Panda Trading' });
  await act(async () => open.click());
  expect(go).toHaveBeenCalledWith('orders/detail', 'o3', undefined);
});
it('submits a new query through the route', async () => {
  await render();
  expect(host.textContent).toContain('输入关键词开始搜索');
  const input = host.querySelector('.mist-toolbar > .mist-input > input[data-search-page-input]') as HTMLInputElement;
  expect(input).not.toBeNull();
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, ' SO-3 '); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(go).toHaveBeenCalledWith('search', undefined, { section: 'SO-3' });
});
it('renders search tabs, group headings, and counts in en-US with zero CJK remnants', async () => {
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    bridge.state = {
      devs: [{ id: 'd1', name: 'Panda Coat', code: 'DEV-1' }],
      drafts: [],
      customers: [{ id: 'c1', name: 'Panda Trading', code: 'C1' }],
      orders: Array.from({ length: 10 }, (_, i) => ({ id: 'o' + i, code: 'SO-' + i, customer: 'Panda Trading' })),
      invoices: [{ id: 'i1', code: 'INV-Panda', customer: 'Panda Trading' }],
      market: {
        products: [{ id: 'p1', name: 'Panda Wool', sku: 'SKU-1' }],
        suppliers: [{ id: 's1', name: 'Panda Mill', code: 'SUP-1' }],
        relations: [{ id: 'rel1', name: 'Panda Logistics', category: 'Forwarder' }],
        quotations: [{ id: 'q1', code: 'QT-Panda', status: 'draft' }],
        campaigns: [{ id: 'm1', name: 'Panda Campaign', code: 'CMP-1' }],
        seasons: [{ id: 'se1', name: 'Panda SS27', code: 'SS27' }],
      },
      fulfillment: {
        samples: [{ id: 'sm1', name: 'Panda Sample', code: 'SMP-1' }],
        qcTasks: [{ id: 'qc1', code: 'QC-Panda', factory: 'Mill' }],
        purchases: [{ id: 'po1', code: 'PO-Panda', supplier: 'Mill' }],
        shipments: [{ id: 'sh1', code: 'SH-Panda', customer: 'Panda Trading' }],
        documents: [{ id: 'doc1', title: 'Panda Doc', number: 'DOC-1' }],
      },
      platform: {
        boms: [{ id: 'b1', name: 'Panda BOM', code: 'BOM-1' }],
        risks: [{ id: 'r1', title: 'Panda Risk', state: 'open' }],
        claims: [{ id: 'cl1', title: 'Panda Claim', code: 'CLM-1' }],
      },
    };
    await render('panda');
    const text = host.textContent || '';
    expect(text).toContain('Orders');
    expect(text).toContain('Customer');
    expect(text).toContain('Development Case');
    expect(text).toContain('Relationship records');
    expect(text).toContain('Claims');
    expect(text).toContain('All');
    expect(text).toContain('Show all 10');
    expect(text).not.toMatch(/[\u4e00-\u9fff]/);
    const tabLabels = [...host.querySelectorAll('[role="tab"]')].map(el => el.textContent || '');
    expect(tabLabels.join(' ')).not.toMatch(/[\u4e00-\u9fff]/);
    const cardHeadings = [...host.querySelectorAll('.mist-card-h b')].map(el => el.textContent || '');
    expect(cardHeadings.join(' ')).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});
it('keeps business hit label and hint verbatim in en-US even when matching UI catalogue keys', async () => {
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    bridge.state = {
      devs: [
        { id: 'd1', name: '金额无效 样本案', code: '确认关闭' },
        { id: 'd2', name: '财务报表金额无效', code: '申请或确认关闭' },
      ],
      drafts: [],
      customers: [],
      orders: [],
      invoices: [],
      market: {},
      fulfillment: {},
      platform: {},
    };
    await render('金额无效');
    const list = getByRole(host, 'list', { name: 'Development Case' });
    const buttons = [...list.querySelectorAll('button')].map(b => b.textContent || '');
    expect(buttons).toContain('金额无效 样本案 确认关闭');
    expect(buttons).toContain('财务报表金额无效 申请或确认关闭');
    expect(host.textContent).not.toContain('Invalid financial report amount');
    expect(host.textContent).not.toContain('Request or confirm closure');
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});
it('paginates expanded search groups at 20 rows per page', async () => {
  bridge.state = {
    devs: [],
    drafts: [],
    customers: [],
    orders: Array.from({ length: 25 }, (_, i) => ({ id: 'o' + i, code: `SO-${String(i).padStart(2, '0')}`, customer: 'Panda Trading' })),
    invoices: [],
    market: {},
    fulfillment: {},
    platform: {},
  };
  await render('panda');
  expect(host.querySelectorAll('[aria-label="订单"] [role="listitem"]')).toHaveLength(8);
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '显示全部 25 条')!.click());
  expect(host.querySelectorAll('[aria-label="订单"] [role="listitem"]')).toHaveLength(20);
  expect(host.textContent).toContain('1 / 2');
  await act(async () => getByRole(host, 'button', { name: '下一页' }).click());
  expect(host.querySelectorAll('[aria-label="订单"] [role="listitem"]')).toHaveLength(5);
  expect(host.textContent).toContain('2 / 2');
  await act(async () => getByRole(host, 'button', { name: '上一页' }).click());
  expect(host.querySelectorAll('[aria-label="订单"] [role="listitem"]')).toHaveLength(20);
  expect(host.textContent).toContain('1 / 2');
});
it('recomputes group search results when switching interface language via useInterfaceLanguage', async () => {
  try {
    setInterfaceLanguage('zh-CN');
    await render('Orders');
    expect(host.textContent).toContain('没有找到「Orders」');
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    expect(host.textContent).toContain('Orders');
    expect(host.querySelectorAll('[aria-label="Orders"] [role="listitem"]')).toHaveLength(8);
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});
