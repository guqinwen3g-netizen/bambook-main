// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKET_PAGES } from './MarketPages';
import { relationBusiness, relationIdentities } from './RelationsPage';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Nav } from '../../nav';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';

const bridge = vi.hoisted(() => ({ current: null as any, write:true, admin:true }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current }));
vi.mock('../../runtime/auth', () => { const useMistSession = () => ({ user: { id: 'demo-buyer', displayName: '沈禾' }, hasPermission: (scope:string) => scope==='relations:write'?bridge.write:scope==='relations:admin'?bridge.admin:true, hasRole: () => false, canAccessView: () => true }); return { useMistSession, useOptionalMistSession: useMistSession }; });
let host: HTMLDivElement, root: Root | undefined, state: MistState; const go = vi.fn();
const named = (n: string) => state.market.relations.find(r => r.name.includes(n))!;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; go.mockReset();bridge.write=true;bridge.admin=true;
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-14T04:00:00Z'));
  let n = 0; const ctx: MistContext = { id: () => `r-test-${++n}`, actorName: '演示', now: '2026-10-14T02:00:00.000Z' };
  state = createMistState(ctx, 'demo');
  bridge.current = { state, run: vi.fn(async () => ({ result: { id: 'saved' } })), error: '', refresh: vi.fn(), loading: false, saving: false, pending: null, upload: vi.fn() };
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; host?.remove(); vi.useRealTimers(); });
async function mount(id?: string, mode: 'full' | 'list' = id ? 'full' : 'list') { const detail = mode === 'full' ? mode : undefined; host = document.createElement('div'); document.body.append(host); root = createRoot(host); const Page = MARKET_PAGES.relations; await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'relations', id, detail }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>)); }
const button = (label: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
async function click(label: string) { const b = button(label); expect(b, label).toBeTruthy(); await act(async () => b!.click()); }
async function repaint(id?: string) { const Page = MARKET_PAGES.relations; await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'relations', id, detail: id ? 'full' : undefined }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>)); }
async function fillProfile(label: string, value: string) {
  const dialog = document.body.querySelector('[role="dialog"]')!;
  const input = dialog.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLTextAreaElement;
  await act(async () => { Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
}

it.each([true, false])('does not present an unread workspace as an empty editable organization list (loading %s)', async loading => {
  bridge.current = { ...bridge.current, state: null, loading, error: loading ? '' : '读取失败', workspace: { id: 'workspace', revision: 7 } }; await mount();
  expect(button('建立关系档案')!.disabled).toBe(true); expect(button('导出')!.disabled).toBe(true); expect(host.textContent).not.toContain('还没有关系档案'); expect(host.querySelector('.mist-pipeline')).toBeNull();
  if (!loading) { expect(host.textContent).toContain('关系资料未读取'); await click('重试'); expect(bridge.current.refresh).toHaveBeenCalledOnce(); }
  bridge.current = { ...bridge.current, state, loading: false, error: '' }; await repaint(); expect(button('建立关系档案')!.disabled).toBe(false); expect(button('导出')!.disabled).toBe(false);
});

it('keeps a new organization draft without posting when only workspace metadata remains available', async () => {
  bridge.current.workspace = { id: 'workspace', revision: 7 }; await mount(); await click('建立关系档案'); await fillProfile('组织名称', '沅海物流');
  bridge.current = { ...bridge.current, state: null, workspace: { id: 'workspace', revision: 8 }, error: '读取失败' }; await repaint(); await click('保存');
  expect(bridge.current.run).not.toHaveBeenCalled(); expect(document.body.textContent).toContain('关系档案不可用，请重新读取后核对'); expect((document.querySelector('[aria-label="组织名称"]') as HTMLInputElement).value).toBe('沅海物流');
});

it('shows a real empty state and enables creation after an empty workspace was actually read', async () => {
  state.market.relations = []; bridge.current.workspace = { id: 'workspace', revision: 7 }; await mount(); expect(host.textContent).toContain('还没有关系档案'); expect(button('建立关系档案')!.disabled).toBe(false); expect(host.textContent).not.toContain('关系资料未读取');
});

it.each(['customer-code', 'supplier-code', 'customer-name', 'customer-email', 'customer-phone', 'supplier-name', 'supplier-email', 'supplier-phone'])('finds a dual-identity organization by its readable identifiers: %s', async kind => {
  const relation = named('博远'), customer = state.customers.find(r => r.id === relation.customerId)!, supplier = state.market.suppliers.find(r => r.id === relation.supplierId)!, c = { id: 'search-customer-contact', customerId: relation.customerId, name: '', role: '', email: '', phone: '', tone: 'accent' as const }, s = supplier.contacts[0];
  state.contacts.push(c);
  customer.code = 'CID-901'; supplier.code = 'SID-902'; Object.assign(c, { name: '客户独立联络', email: 'customer.unique@example.invalid', phone: '0000-010101' }); Object.assign(s, { name: '供方独立联络', email: 'supplier.unique@example.invalid', phone: '0000-020202' });
  const queries: Record<string, string> = { 'customer-code': customer.code, 'supplier-code': supplier.code, 'customer-name': c.name, 'customer-email': c.email, 'customer-phone': c.phone, 'supplier-name': s.name, 'supplier-email': s.email, 'supplier-phone': s.phone };
  await mount(); const input = host.querySelector<HTMLInputElement>('.mist-search input')!;
  expect(input).toBeTruthy();
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, queries[kind]); input.dispatchEvent(new Event('input', { bubbles: true })); });
  const rows = [...host.querySelectorAll('[role="row"][tabindex]')]; expect(rows).toHaveLength(1); expect(rows[0].textContent).toContain(relation.name);
});

it.each(['customer', 'supplier'] as const)('keeps linked location read-only while allowing relationship notes: %s', async kind => {
  const relation = state.market.relations.find(r => kind === 'customer' ? r.customerId && !r.supplierId : r.supplierId && !r.customerId)!; await mount(relation.id); await click('编辑档案');
  expect((document.querySelector('[aria-label="国家地区"]') as HTMLSelectElement).disabled).toBe(true); expect((document.querySelector('[aria-label="地址"]') as HTMLInputElement).disabled).toBe(true); expect((document.querySelector('[aria-label="偏好与备注"]') as HTMLTextAreaElement).disabled).toBe(false);
});

it.each(['customer', 'supplier'] as const)('includes readable canonical contact history and excludes unrelated financial history: %s', async kind => {
  const relation = named('博远'), id = kind === 'customer' ? relation.customerId : relation.supplierId, marker = kind === 'customer' ? '客户历史标识' : '供方历史标识';
  state.events.unshift({ id: 'contact-history', entityType: kind === 'customer' ? 'customer' : 'relation', entityId: id, actor: '经办人', at: '2026-10-14T02:00:00Z', text: '保存联系人 ' + marker, fileIds: [] }, { id: 'unrelated-history', entityType: 'supplier', entityId: id, actor: '其他岗位', at: '2026-10-14T02:00:00Z', text: '不应纳入的供方资金记录', fileIds: [] }, { id: 'other-customer-history', entityType: 'customer', entityId: 'another-customer', actor: '其他岗位', at: '2026-10-14T02:00:00Z', text: '其他客户私有记录', fileIds: [] });
  await mount(relation.id); expect(host.textContent).toContain(marker); expect(host.textContent).not.toContain('不应纳入的供方资金记录'); expect(host.textContent).not.toContain('其他客户私有记录'); expect(bridge.current.run).not.toHaveBeenCalled();
});

describe('relation profile concurrency', () => {
  it.each(['address', 'note', 'aliases', 'status', 'supplierId', 'removed'])('keeps the draft and refuses a changed source: %s', async field => {
    const relation = named('Cedar'); bridge.current.workspace = { id: 'workspace', revision: 7 };
    await mount(relation.id); await click('编辑档案'); await fillProfile('别名', '新别名');
    const changed = { ...relation, ...(field === 'aliases' ? { aliases: ['同事别名'] } : { [field]: field === 'status' ? 'archived' : '同事更新' }) };
    state = { ...state, market: { ...state.market, relations: field === 'removed' ? state.market.relations.filter(r => r.id !== relation.id) : state.market.relations.map(r => r.id === relation.id ? changed : r) } } as MistState;
    bridge.current = { ...bridge.current, state, workspace: { id: 'workspace', revision: 8 } }; await repaint(relation.id); await click('保存');
    expect(bridge.current.run).not.toHaveBeenCalled(); expect(document.body.textContent).toContain('关系档案已更新，请重新打开后核对');
    expect([...document.body.querySelectorAll<HTMLInputElement>('input')].some(input => input.value === '新别名')).toBe(true);
  });
  it('uses the checked revision and preserves newer attachments and contacts outside the profile fields', async () => {
    const relation = named('Cedar'); bridge.current.workspace = { id: 'workspace', revision: 7 };
    await mount(relation.id); await click('编辑档案'); await fillProfile('别名', '新别名');
    const current = { ...relation, updatedAt: '2026-10-14T03:00:00Z', fileIds: ['peer-file'], contacts: [...relation.contacts, { id: 'peer', name: '同事', role: '', email: '', phone: '', primary: false }] };
    state = { ...state, market: { ...state.market, relations: state.market.relations.map(r => r.id === relation.id ? current : r) } };
    bridge.current = { ...bridge.current, state, workspace: { id: 'workspace', revision: 9 } }; await repaint(relation.id); await click('保存');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'market.relation.save', payload: expect.objectContaining({ input: expect.objectContaining({ aliases: ['新别名'], fileIds: ['peer-file'] }) }) }), { expectedRevision: 9 });
  });
  it('keeps the form when a later server revision rejects the checked request', async () => {
    const relation = named('Cedar'); bridge.current.workspace = { id: 'workspace', revision: 7 };
    bridge.current.run.mockRejectedValue(new Error('资料版本已变化'));
    await mount(relation.id); await click('编辑档案'); await fillProfile('别名', '保留输入'); await click('保存');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'market.relation.save' }), { expectedRevision: 7 });
    expect(document.body.textContent).toContain('资料版本已变化'); expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  });
  it.each(['workspace', 'missingRevision', 'invalidRevision'])('does not submit without the bound workspace and a usable revision: %s', async change => {
    const relation = named('Cedar'); bridge.current.workspace = { id: 'workspace', revision: 7 };
    await mount(relation.id); await click('编辑档案'); await fillProfile('别名', '保留输入');
    bridge.current = { ...bridge.current, workspace: { id: change === 'workspace' ? 'elsewhere' : 'workspace', revision: change === 'missingRevision' ? undefined : change === 'invalidRevision' ? -1 : 8 } }; await repaint(relation.id);
    if (change === 'workspace') {
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(bridge.current.run).not.toHaveBeenCalled();
      return;
    }
    await click('保存');
    expect(bridge.current.run).not.toHaveBeenCalled(); expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  });
});

describe('relation contact concurrency', () => {
  const contact = { id: 'contact-a', name: '周诚', role: '经理', email: 'zhou@example.invalid', phone: '0000', primary: false };
  function agent() {
    const relation = { ...named('Cedar'), id: 'agent-contact-fixture', name: '远帆物流', category: 'Agent' as const, customerId: '', supplierId: '', contacts: [{ ...contact }] };
    state.market.relations.push(relation); bridge.current.workspace = { id: 'workspace', revision: 7 }; return relation;
  }
  async function editContact(name = contact.name) { const row = [...document.querySelectorAll('.mist-quote-line')].find(row => row.textContent?.includes(name))!; await act(async () => (row.querySelector('button') as HTMLButtonElement).click()); await fillProfile('岗位', '单证经理'); }
  it.each(['name', 'role', 'email', 'phone', 'primary', 'removed'])('refuses an updated or removed contact without dropping the draft: %s', async field => {
    const relation = agent(); await mount(relation.id); await editContact();
    const changed = { ...relation, contacts: field === 'removed' ? [] : [{ ...contact, [field]: field === 'primary' ? true : '同事更新' }] };
    state = { ...state, market: { ...state.market, relations: state.market.relations.map(r => r.id === relation.id ? changed : r) } } as MistState;
    bridge.current = { ...bridge.current, state, workspace: { id: 'workspace', revision: 8 } }; await repaint(relation.id); await click('保存');
    expect(bridge.current.run).not.toHaveBeenCalled(); expect(document.body.textContent).toContain('联系人资料已更新，请重新打开后核对'); expect((document.querySelector('[aria-label="岗位"]') as HTMLInputElement).value).toBe('单证经理');
  });
  it('does not delete a contact updated by a colleague after this deletion form opened', async () => {
    const relation = agent(); await mount(relation.id); await editContact(); await act(async () => (document.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement).click());
    state = { ...state, market: { ...state.market, relations: state.market.relations.map(r => r.id === relation.id ? { ...r, contacts: [{ ...contact, phone: '0001' }] } : r) } }; bridge.current = { ...bridge.current, state, workspace: { id: 'workspace', revision: 8 } }; await repaint(relation.id); await click('保存'); expect(bridge.current.run).not.toHaveBeenCalled();
  });
  it('reads linked customer contact fields from the canonical customer collection', async () => {
    const relation = named('Cedar'), c = state.contacts.find(c => c.customerId === relation.customerId)!; bridge.current.workspace = { id: 'workspace', revision: 7 }; await mount(relation.id); await editContact(c.name);
    state = { ...state, contacts: state.contacts.map(row => row.id === c.id ? { ...row, phone: '0001' } : row) }; bridge.current = { ...bridge.current, state, workspace: { id: 'workspace', revision: 8 } }; await repaint(relation.id); await click('保存'); expect(bridge.current.run).not.toHaveBeenCalled(); expect(document.body.textContent).toContain('联系人资料已更新，请重新打开后核对');
  });
  it('checks the independent supplier contact source in a dual-identity organization', async () => {
    const relation = named('博远'), supplier = state.market.suppliers.find(s => s.id === relation.supplierId)!, c = supplier.contacts[0]; bridge.current.workspace = { id: 'workspace', revision: 7 }; await mount(relation.id); await editContact(c.name);
    state = { ...state, market: { ...state.market, suppliers: state.market.suppliers.map(row => row.id === supplier.id ? { ...row, contacts: row.contacts.map(x => x.id === c.id ? { ...x, phone: '0001' } : x) } : row) } }; bridge.current = { ...bridge.current, state, workspace: { id: 'workspace', revision: 8 } }; await repaint(relation.id); await click('保存'); expect(bridge.current.run).not.toHaveBeenCalled();
  });
  it('preserves unrelated profile and contact changes and submits the checked current revision', async () => {
    const relation = agent(); await mount(relation.id); await editContact();
    state = { ...state, market: { ...state.market, relations: state.market.relations.map(r => r.id === relation.id ? { ...r, note: '同事备注', fileIds: ['peer-file'], contacts: [...r.contacts, { ...contact, id: 'contact-b', name: '李晴' }] } : r) } }; bridge.current = { ...bridge.current, state, workspace: { id: 'workspace', revision: 9 } }; await repaint(relation.id); await click('保存');
    expect(bridge.current.run).toHaveBeenCalledWith({ type: 'market.contact.save', payload: { kind: 'relation', parentId: relation.id, ...contact, role: '单证经理' } }, { expectedRevision: 9 });
  });
  it('requires a fresh view before replacing a primary contact assigned by a colleague', async () => {
    const relation = agent(); relation.contacts.push({ ...contact, id: 'contact-b', name: '李晴' }); await mount(relation.id); await editContact(); await act(async () => (document.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
    state = { ...state, market: { ...state.market, relations: state.market.relations.map(r => r.id === relation.id ? { ...r, contacts: r.contacts.map(c => c.id === 'contact-b' ? { ...c, primary: true } : c) } : r) } }; bridge.current = { ...bridge.current, state, workspace: { id: 'workspace', revision: 8 } }; await repaint(relation.id); await click('保存'); expect(bridge.current.run).not.toHaveBeenCalled(); expect(document.body.textContent).toContain('主联系人已更新，请重新打开后核对');
  });
});

it.each([false, true])('shows only a designated primary contact in the organization preview (%s)', async designated => {
  const relation = { ...named('Cedar'), id: 'primary-preview', name: '远帆物流', category: 'Agent' as const, customerId: '', supplierId: '', contacts: [{ id: 'first', name: '周诚', role: '业务经理', email: '', phone: '', primary: false }, { id: 'second', name: '李晴', role: '单证专员', email: '', phone: '', primary: designated }] };
  state.market.relations.push(relation); await mount(relation.id, 'list');
  const label = [...host.querySelectorAll('.mist-facts small')].find(row => row.textContent === '主联系人')!;
  expect(label.nextElementSibling?.textContent).toBe(designated ? '李晴 · 单证专员' : '未指定');
});

it('returns to the surviving customer organization after linking from its supplier identity', async () => {
  const supplier = state.market.relations.find(r => r.supplierId && !r.customerId && !r.hold)!, target = named('Cedar'); bridge.current.workspace = { id: 'workspace', revision: 7 }; bridge.current.run.mockResolvedValue({ result: { id: target.id } });
  await mount(supplier.id); await click('关联客户身份'); const select = document.querySelector('select[aria-label="客户"]') as HTMLSelectElement;
  await act(async () => { select.value = target.customerId; select.dispatchEvent(new Event('change', { bubbles: true })); }); await click('关联');
  expect(go).toHaveBeenCalledWith('relations', target.id, { detail: 'full' });
});

it('does not navigate away from another route when a former identity-link operation finishes late', async () => {
  const supplier = state.market.relations.find(r => r.supplierId && !r.customerId && !r.hold)!, target = named('Cedar'); bridge.current.workspace = { id: 'workspace', revision: 7 }; let resolve!: (value: any) => void; bridge.current.run.mockImplementation(() => new Promise(done => { resolve = done; }));
  await mount(supplier.id); await click('关联客户身份'); const select = document.querySelector('select[aria-label="客户"]') as HTMLSelectElement;
  await act(async () => { select.value = target.customerId; select.dispatchEvent(new Event('change', { bubbles: true })); }); await click('关联'); await repaint(target.id); await act(async () => resolve({ result: { id: target.id } })); expect(go).not.toHaveBeenCalled();
});


describe('关系智库', () => {
  it('同一组织同时是客户和供应商；冻结与在手业务由记录推出', () => {
    const boyuan = named('博远');
    expect(relationIdentities(boyuan)).toEqual(['customer', 'supplier']);
    expect(state.market.relations.filter(r => r.name.includes('博远')).length).toBe(1);
    const lune = state.market.relations.find(r => r.hold)!;
    expect(lune.hold!.reason).toContain('尾款逾期');
    expect(relationBusiness(state, lune).total).toBeGreaterThan(0);
  });
  it('列表预览只显示摘要，打开组织档案进入独立详情页，返回关系智库', async () => {
    const id = named('博远').id; await mount(id, 'list');
    const preview = host.querySelector('aside.mist-preview')!;
    expect(preview.textContent).toContain('博远'); expect(preview.querySelector('[data-relation-detail]')).toBeNull();
    await click('打开组织档案'); expect(go).toHaveBeenLastCalledWith('relations', id, { detail: 'full' });
    await act(async () => root!.unmount()); host.remove(); await mount(id, 'full');
    expect(host.querySelector('[data-list-detail-page] [data-relation-detail]')).not.toBeNull(); expect(host.querySelector('[role="row"]')).toBeNull();
    await click('返回关系智库'); expect(go).toHaveBeenLastCalledWith('relations', id, {}, { keepScroll: true });
  });
  it('列表把冻结的组织排在最前，按身份计数（双重身份两边都计）', async () => {
    await mount();
    const rows = [...host.querySelectorAll<HTMLElement>('[role="row"][tabindex]')];
    expect(rows[0].textContent).toContain('已冻结');
    expect(host.textContent).toMatch(/客户\s*6/); expect(host.textContent).toMatch(/供应商\s*6/);
  });
  it('冻结的客户：显示原因与影响，只能解冻；有在手业务时不能归档', async () => {
    const lune = state.market.relations.find(r => r.hold)!;
    await mount(lune.id);
    const detail = host.querySelector('[data-relation-detail]')!;
    expect(detail.textContent).toContain('往来已冻结');
    expect(detail.textContent).toContain(lune.hold!.reason);
    expect(button('解冻')).toBeTruthy(); expect(button('冻结往来')).toBeUndefined();
    expect(button('关联供应商身份')!.disabled).toBe(true);
    expect(button('归档')!.disabled).toBe(true);
    expect(detail.textContent).toMatch(/还有在手业务 \d+ 项/);
  });
  it('双重身份：客户联系人与供应商联系人分开维护，不再提供关联', async () => {
    await mount(named('博远').id);
    const detail = host.querySelector('[data-relation-detail]')!;
    expect([...detail.querySelectorAll('.mist-pill')].map(row=>row.textContent)).toEqual(expect.arrayContaining(['客户','供应商']));
    expect(detail.textContent).toMatch(/供应商联系人 · 1.*何静/);
    expect(button('关联供应商身份')).toBeUndefined();
    expect(button('打开供应商')).toBeTruthy(); expect(button('打开客户业务')).toBeTruthy();
  });
  it('普通客户可关联供应商身份；主管可交接在手业务（默认勾选在手订单与商机，选新负责人并写原因）', async () => {
    bridge.current.workspace = { ownerId: 'demo-sales' }; (state as any).members = [{ userId: 'demo-new', name: '林舟' }];
    await mount(named('Cedar').id);
    expect(button('关联供应商身份')!.disabled).toBe(false);
    expect(host.querySelector('[data-relation-detail]')!.textContent).toMatch(/联系人 · 3.*Emma Clarke/);
    await click('在手业务交接');
    const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain('当前负责人 顾言');
    const owner = dialog.querySelector('select') as HTMLSelectElement;
    expect([...owner.options].map(o => o.value)).toEqual(['', 'demo-new']);
    // f8247e8d moved the open AW27 opportunity to Cedar & Crown (same customer as its development), so it is offered and preselected too.
    const openOpportunities = state.crm.opportunities.filter(o => o.customerId === named('Cedar').customerId && o.stage !== 'won' && o.stage !== 'lost');
    expect(openOpportunities.length).toBeGreaterThan(0);
    expect([...dialog.querySelectorAll('input[type="checkbox"]')].map(c => (c as HTMLInputElement).checked)).toEqual(Array(3 + openOpportunities.length).fill(true));
    await act(async () => { owner.value = 'demo-new'; owner.dispatchEvent(new Event('change', { bubbles: true })); });
    const reason = dialog.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reason, '顾言调岗'); reason.dispatchEvent(new Event('input', { bubbles: true })); });
    await click('确认交接');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'handover.customer', payload: expect.objectContaining({ customerId: named('Cedar').customerId, toUserId: 'demo-new', reason: '顾言调岗', orderIds: state.orders.filter(o => o.customerId === named('Cedar').customerId && o.state !== '履约完成').map(o => o.id), opportunityIds: openOpportunities.map(o => o.id) }) }));
    bridge.current.run.mockClear();
    await click('冻结往来');
    expect(document.body.textContent).toContain('出运须逐票批准');expect(document.body.textContent).not.toContain('不受影响，继续执行');
    expect(bridge.current.run).not.toHaveBeenCalled();
  });
});

it.each([{write:true,held:true},{write:true,held:false},{write:false,held:true}])('hides hold controls from a non-admin archive reader/editor ($write, $held)',async({write,held})=>{
 bridge.write=write;bridge.admin=false;await mount(state.market.relations.find(row=>row.customerId&&!!row.hold===held)!.id);expect(button('解冻')).toBeUndefined();expect(button('冻结往来')).toBeUndefined();expect(button('在手业务交接')).toBeUndefined();expect(!!button('编辑档案')).toBe(write);expect(document.body.textContent).not.toContain('没有关系档案写权限');expect(button('打开客户业务')).toBeTruthy();expect(bridge.current.run).not.toHaveBeenCalled();
});
it('lets relation administration restore a hold without implying archive edit permission',async()=>{
 bridge.write=false;bridge.admin=true;const relation=state.market.relations.find(row=>row.hold)!;await mount(relation.id);expect(button('编辑档案')).toBeUndefined();expect(button('解冻')!.disabled).toBe(false);await click('解冻');const input=document.body.querySelector('textarea')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(input,'原回款已核销');input.dispatchEvent(new Event('input',{bubbles:true}));});await act(async()=>{[...document.body.querySelector('[role="dialog"]')!.querySelectorAll<HTMLButtonElement>('button')].find(row=>row.textContent?.trim()==='解冻')!.click();});expect(bridge.current.run).toHaveBeenCalledWith({type:'market.relation.hold',payload:{id:relation.id,frozen:false,reason:'原回款已核销'}});
});

it('closes an administrative hold form after authority is revoked and does not resurrect it',async()=>{
 const relation=state.market.relations.find(row=>row.hold)!;await mount(relation.id);await click('解冻');expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();const Page=MARKET_PAGES.relations;
 const paint=()=>root!.render(<Nav.Provider value={{route:{view:'relations',id:relation.id,detail:'full'},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><Page/></Nav.Provider>);
 bridge.admin=false;await act(async()=>paint());expect(document.body.querySelector('[role="dialog"]')).toBeNull();expect(button('解冻')).toBeUndefined();bridge.admin=true;await act(async()=>paint());expect(document.body.querySelector('[role="dialog"]')).toBeNull();expect(bridge.current.run).not.toHaveBeenCalled();
});

it('offers the current customer owner when selected in-progress orders still belong to another member',async()=>{
 const relation=named('Cedar'),customer=state.customers.find(row=>row.id===relation.customerId)!,orders=state.orders.filter(row=>row.customerId===customer.id&&row.state!=='履约完成');expect(orders.length).toBeGreaterThan(0);for(const order of orders){order.ownerId=customer.ownerId;order.owner=customer.owner;if(order.governance)order.governance.status='approved';}const selected=orders[0];selected.ownerId='demo-buyer';selected.owner='沈禾';bridge.current.workspace={ownerId:customer.ownerId};(state as any).members=[{userId:'demo-buyer',name:'沈禾'}];await mount(relation.id);await click('在手业务交接');const dialog=document.body.querySelector('[role="dialog"]')!,select=dialog.querySelector('select')!;expect([...select.options].map(row=>row.value)).toContain(customer.ownerId);expect(dialog.textContent).toContain('负责人 沈禾');
 await act(async()=>{select.value=customer.ownerId;select.dispatchEvent(new Event('change',{bubbles:true}));for(const input of [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].slice(1))if(input.checked)input.click();const reason=dialog.querySelector('textarea')!;Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(reason,'原成衣单由现客户负责人接续');reason.dispatchEvent(new Event('input',{bubbles:true}));});await click('确认交接');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'handover.customer',payload:expect.objectContaining({customerId:customer.id,toUserId:customer.ownerId,orderIds:[selected.id],opportunityIds:[]})}));
});

it('keeps a 100-percent order in current business until fulfilled and excludes void/cancelled records',async()=>{
 const relation=state.market.relations.find(row=>row.hold)!,order=state.orders.find(row=>row.customerId===relation.customerId)!;order.progress=100;order.state='已批准待履约';if(order.governance)order.governance.status='approved';
 for(const [id,status,label] of [['void-row','void','已作废'],['cancelled-row','cancelled','已取消'],['fulfilled-row','approved','履约完成']] as const){state.orders.push({...structuredClone(order),id,code:id,progress:status==='approved'?100:0,state:label,governance:{...structuredClone(order.governance!),status}});}
 expect(relationBusiness(state,relation).orders.map(row=>row.id)).toContain(order.id);for(const id of ['void-row','cancelled-row','fulfilled-row'])expect(relationBusiness(state,relation).orders.map(row=>row.id)).not.toContain(id);
 await mount(relation.id);const detail=host.querySelector('[data-relation-detail]')!;expect(detail.textContent).toContain(order.code);await click('打开');expect(go.mock.calls.at(-1)?.slice(0,2)).toEqual(['orders/detail',order.id]);
});

describe('relation aliases', () => {
  it('keeps commas inside English company names and splits only on 、 or new lines', async () => {
    const { splitRelationAliases } = await import('./RelationsPage');
    expect(splitRelationAliases('BeiAn Apparel Co., Ltd.、北岸\nNorth Bank Inc.')).toEqual(['BeiAn Apparel Co., Ltd.', '北岸', 'North Bank Inc.']);
  });
});

describe('unified customer and supplier creation inside RelationsPage', () => {
  it('creates a customer from the relation creation dialog and navigates to its synced relation', async () => {
    bridge.current.workspace = { id: 'workspace', ownerId: 'demo-buyer', revision: 7 };
    (state as any).members = [{ userId: 'demo-buyer', name: '沈禾' }];
    bridge.current.run.mockResolvedValueOnce({ result: { id: 'cus-new', customerId: 'cus-new', relationId: 'rel-new' } });
    await mount();
    await click('建立关系档案');
    const dialog = document.body.querySelector('[role="dialog"]')!;
    const select = dialog.querySelector<HTMLSelectElement>('select[aria-label="关系类别"]')!;
    await act(async () => { select.value = 'Customer'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await fillProfile('组织名称', '新面料客户');
    expect((dialog.querySelector('input[aria-label="信用额度（结算币种）"]') as HTMLInputElement).value).toBe('');
    await click('保存');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'market.customer.create', payload: { input: expect.objectContaining({ name: '新面料客户', ownerId: 'demo-buyer', creditLimit: 0 }) } }), { expectedRevision: 7 });
    expect(go).toHaveBeenCalledWith('relations', 'rel-new');
  });

  it('omits blank supplier capacity/leadDays instead of sending 0 and preserves explicit 0', async () => {
    bridge.current.workspace = { id: 'workspace', ownerId: 'u1', revision: 7 };
    bridge.current.run.mockResolvedValue({ result: { id: 'sup-new' } });
    await mount();
    await click('建立关系档案');
    const dialog = document.body.querySelector('[role="dialog"]')!;
    const select = dialog.querySelector<HTMLSelectElement>('select[aria-label="关系类别"]')!;
    await act(async () => { select.value = 'Supplier'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await fillProfile('组织名称', '空白数值工厂');
    await click('保存');
    const blankPayload = bridge.current.run.mock.calls[0][0].payload.input;
    expect(blankPayload).not.toHaveProperty('capacity');
    expect(blankPayload).not.toHaveProperty('leadDays');

    bridge.current.run.mockClear();
    await click('建立关系档案');
    const dlg2 = document.body.querySelector('[role="dialog"]')!;
    const sel2 = dlg2.querySelector<HTMLSelectElement>('select[aria-label="关系类别"]')!;
    await act(async () => { sel2.value = 'Supplier'; sel2.dispatchEvent(new Event('change', { bubbles: true })); });
    await fillProfile('组织名称', '显式零工厂');
    await fillProfile('月产能', '0');
    await fillProfile('通常交付周期（天）', '0');
    await click('保存');
    const zeroPayload = bridge.current.run.mock.calls[0][0].payload.input;
    expect(zeroPayload.capacity).toBe(0);
    expect(zeroPayload.leadDays).toBe(0);
  });

  it('creates a supplier from the relation creation dialog via market.supplier.save', async () => {
    bridge.current.workspace = { id: 'workspace', ownerId: 'u1', revision: 7 };
    bridge.current.run.mockResolvedValueOnce({ result: { id: 'sup-new' } });
    await mount();
    await click('建立关系档案');
    const dialog = document.body.querySelector('[role="dialog"]')!;
    const select = dialog.querySelector<HTMLSelectElement>('select[aria-label="关系类别"]')!;
    await act(async () => { select.value = 'Supplier'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await fillProfile('组织名称', '新面料工厂');
    await click('保存');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'market.supplier.save', payload: { input: expect.objectContaining({ name: '新面料工厂' }) } }), { expectedRevision: 7 });
  });

  it('shows read-only hint for viewers on full detail and truncates long alias lists with native title', async () => {
    bridge.write = false; bridge.admin = false;
    const relation = named('Cedar');
    const longAliases = ['Alpha Textile Group International', 'Beta Garment Holdings', 'Gamma Apparel Sourcing Co., Ltd.', 'Delta Knitwear Europe'];
    relation.aliases = longAliases;
    await mount(relation.id, 'full');
    expect(host.textContent).toContain('只读查看');
    const clamped = host.querySelector<HTMLElement>('.mist-facts .mist-clamp-2');
    expect(clamped).not.toBeNull();
    expect(clamped!.getAttribute('title')).toBe(longAliases.join('、'));
  });

  it('W29: reopens detail drawer on compact viewport when route.id changes after closing', async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(max-width: 1180px)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as typeof window.matchMedia;
    try {
      const r1 = state.market.relations[0];
      const r2 = state.market.relations[1];
      await mount(r1.id, 'list');
      const dlg1 = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(dlg1).toBeTruthy();
      expect(dlg1.textContent).toContain(r1.name);
      await act(async () => (dlg1.querySelector('button[aria-label="关闭"]') as HTMLButtonElement).click());
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      const Page = MARKET_PAGES.relations;
      await act(async () => {
        root!.render(
          <Nav.Provider value={{ route: { view: 'relations', id: r2.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <Page />
          </Nav.Provider>,
        );
      });
      const dlg2 = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(dlg2).toBeTruthy();
      expect(dlg2.textContent).toContain(r2.name);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('W92-S11: uses actor for handover and hold timeline avatars and reuses EN handover template', async () => {
    const rel = state.market.relations.find(r => r.customerId)!;
    const customer = state.customers.find(c => c.id === rel.customerId)!;
    (customer as typeof customer & { handovers?: unknown[] }).handovers = [
      { id: 'ho-0', at: '2026-10-10T02:00:00Z', actor: '   ', fromId: '', from: '', toId: '', to: '林舟', reason: 'Legacy empty ids', orders: [], opportunities: [], tasks: 0 },
      { id: 'ho-1', at: '2026-10-12T02:00:00Z', actor: '顾言', fromId: 'u1', from: '', toId: 'u2', to: '林舟', reason: 'Assign owner', orders: [], opportunities: ['opp-1'], tasks: 2 },
      { id: 'ho-2', at: '2026-10-14T02:00:00Z', actor: '沈禾', fromId: 'u2', from: '林舟', toId: 'u2', to: '林舟', reason: 'Open items', orders: ['SO-1', 'SO-2'], opportunities: [], tasks: 0 },
    ];
    rel.holdHistory = [
      { action: 'freeze', reason: 'Overdue check', at: '2026-10-11T02:00:00Z', actor: '周明' },
      { action: 'release', reason: 'Paid', at: '2026-10-13T02:00:00Z', actor: '陆敏' },
    ];
    await mount(rel.id, 'full');
    const avatars = [...host.querySelectorAll('.mist-timeline .mist-avatar')] as HTMLElement[];
    expect(avatars.some(a => a.getAttribute('title') === '沈禾' && a.textContent === '沈')).toBe(true);
    expect(avatars.some(a => a.getAttribute('title') === '顾言' && a.textContent === '顾')).toBe(true);
    expect(avatars.some(a => a.getAttribute('title') === '陆敏' && a.textContent === '陆')).toBe(true);
    expect(avatars.some(a => a.getAttribute('title') === '周明' && a.textContent === '周')).toBe(true);
    expect(avatars.some(a => a.getAttribute('title') === '未指定 → 林舟' && a.textContent === '未')).toBe(true);
    expect(host.textContent).toContain('在手业务 → 林舟');
    expect(host.textContent).toContain('未指定 → 林舟');
    expect(host.textContent).toContain('订单 SO-1、SO-2');
    expect(host.textContent).toContain('商机 1 个');
    expect(host.textContent).toContain('改派待办 2 条');
    expect(host.textContent).toContain('冻结');
    expect(host.textContent).toContain('解冻');

    // Double-empty fromId/toId must not fall into the same-owner "在手业务 →" branch.
    const sameOwnerHits = host.textContent!.split('在手业务 → 林舟').length - 1;
    expect(sameOwnerHits).toBe(1);

    try {
      await ensureEnglishCatalogue();
      act(() => setInterfaceLanguage('en-US'));
      await repaint(rel.id);
      expect(host.textContent).toContain('Business handover → 林舟');
      expect(host.textContent).toContain('Not specified → 林舟');
      expect(host.textContent).toContain('Order SO-1, SO-2');
      expect(host.textContent).toContain('Unfreeze');
      const enAvatars = [...host.querySelectorAll('.mist-timeline .mist-avatar')] as HTMLElement[];
      expect(enAvatars.some(a => a.getAttribute('title') === '沈禾')).toBe(true);
      expect(enAvatars.some(a => a.getAttribute('title') === '陆敏')).toBe(true);
      expect(enAvatars.some(a => a.getAttribute('title') === 'Not specified → 林舟')).toBe(true);
    } finally {
      act(() => setInterfaceLanguage('zh-CN'));
      localStorage.removeItem('bambook.device.locale');
    }
  });
});

describe('W145 Pack A: RelationsPage optimistic locking', () => {
  it('captures open-time expectedRevision for hold/archive/screening/link/handover, retries with original version, and handles 0 and missing revision', async () => {
    const relation = named('Cedar');
    bridge.current.workspace = { id: 'ws-rel', revision: 5 };
    await mount(relation.id, 'full');

    // Open freeze dialog at revision 5, background advances to 8
    await click('冻结往来');
    await fillProfile('冻结原因', '逾期核查');
    bridge.current.workspace = { id: 'ws-rel', revision: 8 };
    await repaint(relation.id);
    bridge.current.run.mockRejectedValueOnce(new Error('临时网络失败'));
    const dlg = document.body.querySelector('[role="dialog"]')!;
    await act(async () => { [...dlg.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '冻结')!.click(); });
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.relation.hold', payload: { id: relation.id, frozen: true, reason: '逾期核查' } },
      { expectedRevision: 5 },
    );
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();

    // Retry still sends captured 5, now succeeds with monotonic receipt revision 10
    bridge.current.run.mockResolvedValueOnce({ revision: 10, result: { id: relation.id } });
    await act(async () => { [...dlg.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '冻结')!.click(); });
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.relation.hold', payload: { id: relation.id, frozen: true, reason: '逾期核查' } },
      { expectedRevision: 5 },
    );

    // Lagging refresh to revision 7 must NOT regress below ack 10
    bridge.current.workspace = { id: 'ws-rel', revision: 7 };
    await repaint(relation.id);
    await click('登记合规筛查');
    await fillProfile('筛查日期', '2026-10-14');
    await fillProfile('下次复查日', '2027-10-14');
    await fillProfile('依据（名单来源与查询结果）', '年度检查');
    bridge.current.run.mockResolvedValueOnce({ result: { id: relation.id } }); // missing receipt.revision -> consumes 10
    await click('登记');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.relation.screening' }),
      { expectedRevision: 10 },
    );

    // Lagging refreshes <= 10 must omit expectedRevision (single-arg)
    bridge.current.workspace = { id: 'ws-rel', revision: 10 };
    await repaint(relation.id);
    await click('登记合规筛查');
    await fillProfile('筛查日期', '2026-10-15');
    await fillProfile('下次复查日', '2027-10-15');
    await fillProfile('依据（名单来源与查询结果）', '复核');
    await click('登记');
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

    // Strictly newer revision 11 clears consumedRevisionRef and sends 11
    bridge.current.workspace = { id: 'ws-rel', revision: 11 };
    await repaint(relation.id);
    await click('登记合规筛查');
    await fillProfile('筛查日期', '2026-10-16');
    await fillProfile('下次复查日', '2027-10-16');
    await fillProfile('依据（名单来源与查询结果）', '再次复核');
    await click('登记');
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.relation.screening' }),
      { expectedRevision: 11 },
    );
  });

  it('supports revision 0 and legacy workspace without revision, and drops stale A->B->A linkCustomer completions', async () => {
    const relation = named('Cedar');
    // revision === 0
    bridge.current.workspace = { id: 'ws-zero', revision: 0 };
    await mount(relation.id, 'full');
    await click('冻结往来');
    await fillProfile('冻结原因', '零版本测试');
    const dlg0 = document.body.querySelector('[role="dialog"]')!;
    await act(async () => { [...dlg0.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '冻结')!.click(); });
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      { type: 'market.relation.hold', payload: { id: relation.id, frozen: true, reason: '零版本测试' } },
      { expectedRevision: 0 },
    );

    // No revision on workspace -> single-arg call
    bridge.current.workspace = { id: 'ws-norev' };
    await repaint(relation.id);
    await click('冻结往来');
    await fillProfile('冻结原因', '旧测试兼容');
    const dlg1 = document.body.querySelector('[role="dialog"]')!;
    await act(async () => { [...dlg1.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '冻结')!.click(); });
    expect(bridge.current.run.mock.calls.at(-1)).toHaveLength(1);

    // A -> B -> A while linkCustomer is in flight drops stale go() and receipt
    const supRel = state.market.relations.find(r => r.supplierId && !r.customerId)!;
    let resolveLink!: (v: unknown) => void;
    bridge.current.workspace = { id: 'ws-A', revision: 3 };
    await repaint(supRel.id);
    await click('关联客户身份');
    const linkDlg = document.body.querySelector('[role="dialog"]')!;
    const cusSelect = linkDlg.querySelector('select')!;
    const targetCustomerId = state.customers.find(c => !state.market.relations.some(r => r.customerId === c.id && r.supplierId))!.id;
    await act(async () => { cusSelect.value = targetCustomerId; cusSelect.dispatchEvent(new Event('change', { bubbles: true })); });
    bridge.current.run.mockImplementationOnce(() => new Promise(res => { resolveLink = res; }));
    await click('关联');

    bridge.current.workspace = { id: 'ws-B', revision: 9 };
    await repaint(supRel.id);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    bridge.current.workspace = { id: 'ws-A', revision: 3 };
    await repaint(supRel.id);

    go.mockClear();
    await act(async () => { resolveLink({ revision: 99, result: { id: 'merged-rel' } }); });
    expect(go).not.toHaveBeenCalled();

    // Subsequent action in ws-A must NOT use dropped revision 99
    await click('冻结往来');
    await fillProfile('冻结原因', '验证未污染');
    const dlg2 = document.body.querySelector('[role="dialog"]')!;
    await act(async () => { [...dlg2.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '冻结')!.click(); });
    expect(bridge.current.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'market.relation.hold' }),
      { expectedRevision: 3 },
    );
  });
});
