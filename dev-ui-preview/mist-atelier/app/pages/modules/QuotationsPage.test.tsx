// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKET_PAGES } from './MarketPages';
import { QuotationWorkbench, quotationDomain, quotationFlags, quotationStage, quotationStageLabel } from './QuotationsPage';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { Nav } from '../../nav';
import { createMistState, type MistContext, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';

const bridge = vi.hoisted(() => ({ current: null as any, actorId: 'demo-sales', permissions: null as string[] | null, reviews: null as any }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current }));
vi.mock('../../runtime/reviews', () => ({ useOptionalMistReviews: () => bridge.reviews }));
vi.mock('../../runtime/auth', () => { const useMistSession = () => ({ user: { id: bridge.actorId, displayName: '顾言' }, hasPermission: (scope: string) => bridge.permissions === null || bridge.permissions.includes(scope), hasRole: () => false, canAccessView: () => true }); return { useMistSession, useOptionalMistSession: useMistSession }; });
let host: HTMLDivElement, root: Root | undefined, state: MistState; const go = vi.fn();
const code = (c: string) => state.market.quotations.find(q => q.code === c)!;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; go.mockReset();bridge.actorId='demo-sales';bridge.permissions=null;bridge.reviews=null;
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-14T04:00:00Z'));
  let n = 0; const ctx: MistContext = { id: () => `q-test-${++n}`, actorName: '演示', now: '2026-10-14T02:00:00.000Z' };
  state = createMistState(ctx, 'demo');
  bridge.current = { state, run: vi.fn(async () => ({ result: { id: 'saved' } })), error: '', refresh: vi.fn(), loading: false, saving: false, pending: null, upload: vi.fn() };
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; host?.remove(); vi.useRealTimers(); });
async function mount(id?: string) { host = document.createElement('div'); document.body.append(host); root = createRoot(host); const Page = MARKET_PAGES.quotations; await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'quotations', id, ...(id ? { detail: 'full' as const } : {}) }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><Page /></Nav.Provider>)); }
const button = (label: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
async function click(label: string) { const b = button(label); expect(b, label).toBeTruthy(); await act(async () => b!.click()); }

it.each([true,false])('does not expose zero quotation stages or creation before data is read (loading %s)',async loading=>{
 bridge.current={...bridge.current,state:null,loading,error:loading?'':'读取失败'};await mount();expect(host.textContent).toContain(loading?'正在读取报价资料':'报价资料未读取');expect(host.textContent).not.toContain('成衣业务 · 0');expect(host.textContent).not.toContain('还没有成衣报价');expect(button('导出')?.disabled).toBe(true);for(const b of [...document.body.querySelectorAll('button')].filter(b=>b.textContent?.trim()==='新建报价'))expect(b.disabled).toBe(true);expect(bridge.current.run).not.toHaveBeenCalled();
});

describe('报价管理', () => {
  it('blocks accepting an overdue sent offer while keeping customer feedback available',async()=>{
    const q=code('QT-26-005');for(const relation of state.market.relations)if(relation.customerId===q.customerId)delete relation.hold;q.validUntil='2026-10-13';await mount(q.id);
    expect(button('客户接受')?.disabled).toBe(true);expect(host.textContent).toContain('报价已过有效期，请新建版本后重新确认');
    expect(button('客户未接受')?.disabled).toBe(false);expect(button('查看客户反馈')?.disabled).toBe(false);
    expect(button('查看客户反馈')?.closest('.mist-row')).not.toBeNull();
  });
  it('does not present an unverified zero cost as a 100 percent margin',async()=>{
    const quote=code('QT-26-003-V2');quote.lines=quote.lines.slice(0,1);quote.lines[0].cost='0';quote.lines[0].costBasis='unverified';
    await mount(quote.id);const detail=host.querySelector('[data-quotation-detail]')!;
    expect(detail.textContent).toContain('成本待核');expect(detail.textContent).not.toContain('毛利 100%');
  });
  it('指定主管使用岗位报价审批权限可以办理当前待审报价', async () => {
    bridge.actorId='demo-reviewer';bridge.permissions=['quotations:read','quotations:approve'];
    await mount(code('QT-26-003-V2').id);
    expect(button('批准')?.disabled).toBe(false);
  });
  it('演示数据按成衣 / 面料分板块，阶段与提醒由真实记录推出', () => {
    const fabric = state.market.quotations.filter(q => quotationDomain(state, q) === 'fabric').map(q => q.code).sort();
    expect(fabric).toEqual(['QT-26-001', 'QT-26-002', 'QT-26-004']);
    expect(quotationStage(code('QT-26-002'))).toBe('converted');
    expect(quotationStage(code('QT-26-003-V2'))).toBe('pending');
    expect(quotationStage(code('QT-26-001'))).toBe('closed');
    const all = state.market.quotations;
    expect(quotationFlags(all, code('QT-26-005'), '2026-10-14').map(f => f.label)).toContain('4 天后到期');
    expect(quotationFlags(all, code('QT-26-003'), '2026-10-14').map(f => f.label)).toContain('已有新版本 QT-26-003-V2');
    expect(quotationFlags(all, code('QT-26-003-V2'), '2026-10-14').map(f => f.key)).toContain('belowCost');
  });
  it('列表默认成衣板块，不混排面料报价，并显示临期提醒', async () => {
    await mount();
    expect(host.textContent).toMatch(/成衣业务\s*3/); expect(host.textContent).toMatch(/面料业务\s*3/);
    expect(host.textContent).toContain('QT-26-005'); expect(host.textContent).not.toContain('QT-26-002');
    expect(host.textContent).toContain('4 天后到期');
    await click('面料业务3');
    expect(host.textContent).toContain('QT-26-002'); expect(host.textContent).not.toContain('QT-26-005');
  });
  it('待审批的新版本：显示版本链，非指定审批人不能决定，并说明原因', async () => {
    await mount(code('QT-26-003-V2').id);
    const detail = host.querySelector('[data-quotation-detail]')!;
    expect(detail.textContent).toContain('待业务审批');
    expect(host.querySelector('[data-quotation-versions]')!.textContent).toMatch(/V1.*客户未接受.*V2.*待审批/);
    expect(button('批准')!.disabled).toBe(true);
    expect(detail.textContent).toContain('仅本次指定的业务审批人可决定');
    expect(button('登记已发送')).toBeUndefined();
    expect(detail.textContent).toContain('毛利 -2.44%');
  });
  it('已有新版本的旧报价不能再出版本；已转单报价可直接打开订单', async () => {
    await mount(code('QT-26-003').id);
    expect(button('新建版本')!.disabled).toBe(true);
    expect(host.textContent).toContain('新建版本：已有新版本 QT-26-003-V2');
    await act(async () => root!.unmount()); root = undefined; host.remove();
    const converted = code('QT-26-002');
    await mount(converted.id);
    await click('打开订单');
    expect(go).toHaveBeenCalledWith('orders/detail', converted.convertedOrderId, undefined);
  });
  it('基于已发送报价新建版本：沿用客户与条目，保存时带上来源版本，不改写原报价', async () => {
    const near = code('QT-26-005');
    // The demo holds this customer (no new quotations); release it so the version can be saved.
    for (const relation of state.market.relations) if (relation.customerId === near.customerId) delete relation.hold;
    await mount(near.id);
    await click('新建版本');
    expect(host.textContent).toContain('新建版本 V2 · QT-26-005');
    const customer = host.querySelector('[aria-label="客户"]') as HTMLSelectElement | null;
    if (customer) expect(customer.disabled).toBe(true);
    const valid = host.querySelector('[aria-label="有效期"]') as HTMLInputElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(valid, '2026-11-30'); valid.dispatchEvent(new Event('input', { bubbles: true })); });
    await click('下一步'); await click('下一步'); await click('保存报价草稿');
    expect(bridge.current.run).toHaveBeenCalledWith({ type: 'market.quotation.save', payload: { id: undefined, input: expect.objectContaining({ previousId: near.id, customerId: near.customerId, validUntil: '2026-11-30', lines: [expect.objectContaining({ productId: near.lines[0].productId, qty: '1200', price: '29.80' })] }) } });
    expect(near.status).toBe('Sent');
  });
  it('冻结客户不能基于原报价新建版本或接受报价', async () => {
    const near = code('QT-26-005');
    await mount(near.id);
    const reviseBtn = button('新建版本')!;
    expect(reviseBtn.disabled).toBe(true);
    expect(button('客户接受')!.disabled).toBe(true);
    expect(host.textContent).toContain('往来已冻结');
    expect(bridge.current.run).not.toHaveBeenCalled();
  });
  it('已过有效期的已发送报价才能标记失效；未到期时说明原因', async () => {
    const near = code('QT-26-005');
    for (const relation of state.market.relations) if (relation.customerId === near.customerId) delete relation.hold;
    await mount(near.id);
    expect(button('标记已失效')!.disabled).toBe(true);
    expect(host.textContent).toContain('有效期至 2026-10-18，到期后才能标记');
    await click('客户接受');
    expect(document.body.textContent).toContain('登记客户接受 QT-26-005');
  });
});
it('labels an approved draft as ready to send instead of a plain draft', () => {
  const base = { status: 'Draft', lines: [] } as any;
  expect(quotationStageLabel(base)).toBe('草稿');
  expect(quotationStageLabel({ ...base, approval: { status: 'approved' } })).toBe('已批准待发送');
  expect(quotationStageLabel({ ...base, approval: { status: 'rejected' } })).toBe('草稿');
});

it('keeps single primary action on sent quotations, marks void draft as danger, and exposes AI guide anchors', async () => {
  await mount();
  expect(host.querySelector('[data-ai-guide="quotations.create"]')).not.toBeNull();
  expect(host.querySelector('[data-ai-guide="quotations.search"]')).not.toBeNull();
  await act(async () => root!.unmount()); root = undefined; host.remove();

  // stage === 'sent'：仅「客户接受」为 primary，「用邮箱发送」不得同屏 primary
  const sent = code('QT-26-005');
  await mount(sent.id);
  expect(button('客户接受')?.getAttribute('data-variant')).toBe('primary');
  expect(button('用邮箱发送')?.getAttribute('data-variant')).toBeNull();
  await act(async () => root!.unmount()); root = undefined; host.remove();

  // stage === 'draft'：「作废草稿」为 danger 且提交审批挂锚点；打开作废弹窗确认按钮为 danger
  const draft = { ...code('QT-26-005'), id: 'qt-draft-w11', code: 'QT-26-W11', status: 'Draft' as const, approval: null };
  state.market.quotations.push(draft);
  await mount(draft.id);
  expect(button('作废草稿')?.getAttribute('data-variant')).toBe('danger');
  expect(host.querySelector('[data-ai-guide="quotations.submit-approval"]')).not.toBeNull();
  await click('作废草稿');
  expect(button('确认作废')?.getAttribute('data-variant')).toBe('danger');
  await act(async () => root!.unmount()); root = undefined; host.remove();

  // stage === 'accepted'：转订单挂锚点 quotations.convert
  const accepted = { ...code('QT-26-005'), id: 'qt-acc-w11', code: 'QT-26-ACC', status: 'Accepted' as const };
  state.market.quotations.push(accepted);
  await mount(accepted.id);
  expect(host.querySelector('[data-ai-guide="quotations.convert"]')).not.toBeNull();
});

it('W25: closes pre-opened blank print tab on both fetch network rejection and HTTP error', async () => {
  const q = code('QT-26-005');
  (q as any).documents = [{ id: 'doc-print', revision: 1, draft: false, fileId: 'file-print', fileName: 'QT-26-005.pdf', generatedAt: '2026-10-14T02:00:00Z', generatedBy: '顾言' }];
  state.files.push({ id: 'file-print', name: 'QT-26-005.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'private', createdAt: '2026-10-14T02:00:00Z' });
  bridge.current = { ...bridge.current, state: { ...state }, fileUrl: () => '/api/files/file-print' };

  const fakeWin1 = { close: vi.fn(), location: { href: '' } } as unknown as Window;
  const fakeWin2 = { close: vi.fn(), location: { href: '' } } as unknown as Window;
  const openSpy = vi.spyOn(window, 'open').mockReturnValueOnce(fakeWin1).mockReturnValueOnce(fakeWin2);
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(new Response(null, { status: 500 }));
  try {
    await mount(q.id);
    await click('打印');
    expect(fakeWin1.close).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Failed to fetch');

    await click('打印');
    expect(fakeWin2.close).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('报价单文件读取失败');
  } finally {
    openSpy.mockRestore();
    fetchSpy.mockRestore();
  }
});

it('W25: keeps indexed quotation flags and list copy fresh when switching interface language', async () => {
  try {
    setInterfaceLanguage('zh-CN');
    await mount();
    expect(host.textContent).toContain('报价管理');
    expect(host.textContent).toContain('已出新版本');

    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    expect(host.textContent).not.toContain('报价管理');
    expect(host.textContent).not.toContain('已出新版本');

    await act(async () => {
      setInterfaceLanguage('zh-CN');
    });
    expect(host.textContent).toContain('报价管理');
    expect(host.textContent).toContain('已出新版本');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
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
    const q1 = state.market.quotations[0];
    const q2 = state.market.quotations[1];
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const Page = MARKET_PAGES.quotations;
    const renderList = async (id?: string) => {
      await act(async () => {
        root!.render(
          <Nav.Provider value={{ route: { view: 'quotations', id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <Page />
          </Nav.Provider>,
        );
      });
    };
    await renderList(q1.id);
    const dlg1 = document.body.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg1).toBeTruthy();
    expect(dlg1.textContent).toContain(q1.code);
    await act(async () => (dlg1.querySelector('button[aria-label="关闭"]') as HTMLButtonElement).click());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    await renderList(q2.id);
    const dlg2 = document.body.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg2).toBeTruthy();
    expect(dlg2.textContent).toContain(q2.code);
  } finally {
    window.matchMedia = originalMatchMedia;
  }
});

it('W37: renders direct open buttons for every converted order when a multi-line quotation splits into multiple orders', async () => {
  const base = code('QT-26-005');
  const order1 = { ...state.orders[0], id: 'ord-split-1', code: 'SO-SPLIT-01' };
  const order2 = { ...state.orders[0], id: 'ord-split-2', code: 'SO-SPLIT-02' };
  state.orders.push(order1, order2);

  // 1) Fully converted into 2 orders -> both buttons visible; only first is primary
  const multiConverted = {
    ...base,
    id: 'qt-multi-conv',
    code: 'QT-MULTI-CONV',
    status: 'Accepted' as const,
    convertedOrderId: order1.id,
    lines: [
      { ...base.lines[0], id: 'ql-m1', conversion: { orderId: order1.id, orderCode: order1.code, at: '2026-10-14T02:00:00Z', by: '顾言', byId: 'demo-sales' } },
      { ...base.lines[0], id: 'ql-m2', name: '第二款式', style: 'ST-02', conversion: { orderId: order2.id, orderCode: order2.code, at: '2026-10-14T03:00:00Z', by: '顾言', byId: 'demo-sales' } },
    ],
  };
  state.market.quotations.push(multiConverted);
  await mount(multiConverted.id);

  const btn1 = button('打开订单 SO-SPLIT-01');
  const btn2 = button('打开订单 SO-SPLIT-02');
  expect(btn1).toBeTruthy();
  expect(btn2).toBeTruthy();
  expect(btn1!.getAttribute('data-variant')).toBe('primary');
  expect(btn2!.getAttribute('data-variant')).toBeNull();

  await click('打开订单 SO-SPLIT-01');
  expect(go).toHaveBeenCalledWith('orders/detail', 'ord-split-1', undefined);
  await click('打开订单 SO-SPLIT-02');
  expect(go).toHaveBeenCalledWith('orders/detail', 'ord-split-2', undefined);

  // 2) Partially converted (2 orders already created + 1 line still pending) -> 转剩余条目 is the sole primary, both converted order buttons are secondary
  await act(async () => root!.unmount()); root = undefined; host.remove();
  const multiPartial = {
    ...multiConverted,
    id: 'qt-multi-partial',
    code: 'QT-MULTI-PART',
    lines: [
      ...multiConverted.lines,
      { ...base.lines[0], id: 'ql-m3', name: '待转第三款', style: 'ST-03' },
    ],
  };
  state.market.quotations.push(multiPartial);
  await mount(multiPartial.id);

  expect(button('转剩余条目')?.getAttribute('data-variant')).toBe('primary');
  expect(button('打开订单 SO-SPLIT-01')?.getAttribute('data-variant')).toBeNull();
  expect(button('打开订单 SO-SPLIT-02')?.getAttribute('data-variant')).toBeNull();
});

it('W46 Track C: missing company issuer link opens settings company profile carrying quotation id for return', async () => {
  state.settings.companyProfile = undefined;
  bridge.current = { ...bridge.current, workspace: { id: 'ws-1', access: { canManageCompany: true } } };
  const q = code('QT-26-005');
  await mount(q.id);
  expect(host.querySelector('[data-quote-company-missing]')).toBeTruthy();
  await click('去维护公司资料');
  expect(go).toHaveBeenCalledWith('settings', q.id, { section: 'company' });
});

it('W68: prevents double submission in QuotationConvertDialog and drops stale errors after unmount', async () => {
  state.market.relations = [];
  const base = code('QT-26-005');
  const accepted = {
    ...base,
    id: 'qt-w68-conv',
    code: 'QT-W68-CONV',
    status: 'Accepted' as const,
    convertedOrderId: null,
    lines: [{ ...base.lines[0], id: 'ql-w68', sourceDevId: '', sourceVersionId: '', productId: 'prod-w68' }],
  };
  state.market.quotations.push(accepted);
  let rejectConvert!: (e: Error) => void;
  bridge.current = { ...bridge.current, workspace: { id: 'ws-w68', ownerId: 'demo-sales' } };
  bridge.current.run.mockReturnValueOnce(new Promise((_, r) => { rejectConvert = r; }));
  await mount(accepted.id);
  await click('核对并转订单');
  const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
  expect(dialog).toBeTruthy();
  expect(dialog.textContent).toContain('从 QT-W68-CONV 创建订单');

  const dueInput = dialog.querySelector('input[aria-label="本次订单交期"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(dueInput, '2026-12-20');
    dueInput.dispatchEvent(new Event('input', { bubbles: true }));
    dueInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const ownerSelect = dialog.querySelector('select[aria-label="业务负责人"]') as HTMLSelectElement;
  if (!ownerSelect.value && ownerSelect.options.length > 1) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(ownerSelect, ownerSelect.options[1].value);
      ownerSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  const lineCheckbox = dialog.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
  if (lineCheckbox && !lineCheckbox.checked) {
    await act(async () => { lineCheckbox.click(); });
  }
  const submitBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent?.trim() === '创建订单草稿') as HTMLButtonElement;
  await act(async () => {
    submitBtn.click();
    submitBtn.click();
  });
  expect(bridge.current.run, dialog.textContent || '').toHaveBeenCalledTimes(1);
  expect(bridge.current.run.mock.calls[0][0].type).toBe('market.quotation.convert');

  // 卸载后 reject 不应报错或更新状态
  await act(async () => root!.unmount());
  root = undefined;
  host.remove();
  await act(async () => {
    rejectConvert(new Error('卸载后的过期错误'));
  });
});

it('W81-Fix-A: exposes returned quote flag in list/filter/detail, shows specific sendReason and decidedByName, supports fallback reviewer via review queue, and mounts AI guide anchors', async () => {
  const q = code('QT-26-005');
  q.status = 'Draft';
  q.approval = {
    id: 'qa-rej-1',
    requesterId: 'demo-sales',
    reviewerId: 'demo-reviewer',
    reviewerIds: ['demo-reviewer'],
    status: 'rejected',
    submittedAt: '2026-10-12T02:00:00.000Z',
    decidedAt: '2026-10-13T04:00:00.000Z',
    decidedBy: 'demo-reviewer',
    decidedByName: '周审批',
    note: '价格需复核',
    details: [{ label: '金额', value: `${q.currency} ${q.total}` }, { label: '有效期', value: q.validUntil }],
    fileIds: [],
  };

  await mount();
  expect(host.querySelector('[data-ai-guide="quotations.flag-filter"]')).toBeTruthy();
  expect(host.textContent).toContain('审批退回');
  const filterSelect = host.querySelector('[data-ai-guide="quotations.flag-filter"] select') as HTMLSelectElement | null;
  if (filterSelect) {
    expect([...filterSelect.options].some(o => o.value === 'returned')).toBe(true);
  }
  await act(async () => root!.unmount()); root = undefined; host.remove();

  await mount(q.id);
  const detail = host.querySelector('[data-quotation-detail]') as HTMLElement;
  expect(detail.textContent).toContain('审批退回');
  expect(host.querySelector('[data-ai-guide="quotations.returned-banner"]')).toBeTruthy();
  expect(host.querySelector('[data-ai-guide="quotations.edit"]')).toBeTruthy();
  expect(host.querySelector('[data-ai-guide="quotations.approval-history"]')).toBeTruthy();
  expect(host.querySelector('[data-ai-guide="quotations.approval-history"]')?.textContent).toContain('周审批');
  expect(button('登记已发送')?.disabled).toBe(true);
  expect(button('登记已发送')?.title).toBe('审批已退回，请修订并重提审批');
  await act(async () => root!.unmount()); root = undefined; host.remove();

  // 待审态：模拟原审批人失活，后端 resolveEffectiveReviewers 回退给 fallback-mgr（canDecide: true）
  const pendingQuote = code('QT-26-003-V2');
  bridge.actorId = 'fallback-mgr';
  bridge.permissions = ['quotations:read', 'quotations:approve'];
  bridge.reviews = {
    loaded: true,
    readError: '',
    rows: [{
      id: pendingQuote.approval!.id,
      kind: 'quotation',
      entityId: pendingQuote.id,
      workspaceId: '',
      status: 'pending',
      canDecide: true,
      local: false,
    }],
  };
  await mount(pendingQuote.id);
  const approveBtn = host.querySelector('[data-ai-guide="quotations.approve"]') as HTMLButtonElement;
  const returnBtn = host.querySelector('[data-ai-guide="quotations.return"]') as HTMLButtonElement;
  expect(approveBtn).toBeTruthy();
  expect(returnBtn).toBeTruthy();
  expect(approveBtn.disabled).toBe(false);
  expect(returnBtn.disabled).toBe(false);
  await act(async () => root!.unmount()); root = undefined; host.remove();

  // Red-team: stale prior-round review task with same entityId must NOT grant decision rights
  bridge.reviews = {
    loaded: true,
    readError: '',
    rows: [{
      id: 'stale-old-round-id',
      kind: 'quotation',
      entityId: pendingQuote.id,
      workspaceId: '',
      status: 'pending',
      canDecide: true,
      local: false,
    }],
  };
  await mount(pendingQuote.id);
  expect((host.querySelector('[data-ai-guide="quotations.approve"]') as HTMLButtonElement).disabled).toBe(true);
  expect((host.querySelector('[data-ai-guide="quotations.return"]') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => root!.unmount()); root = undefined; host.remove();

  // Red-team: requester self-approval is always blocked even if review queue claims canDecide: true
  bridge.actorId = pendingQuote.approval!.requesterId;
  bridge.reviews = {
    loaded: true,
    readError: '',
    rows: [{
      id: pendingQuote.approval!.id,
      kind: 'quotation',
      entityId: pendingQuote.id,
      workspaceId: '',
      status: 'pending',
      canDecide: true,
      local: false,
    }],
  };
  await mount(pendingQuote.id);
  expect((host.querySelector('[data-ai-guide="quotations.approve"]') as HTMLButtonElement).disabled).toBe(true);
  expect((host.querySelector('[data-ai-guide="quotations.return"]') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => root!.unmount()); root = undefined; host.remove();

  // Red-team NOTE-3: whitespace-only decidedByName omits trailing separator
  q.approval!.decidedByName = '   ';
  bridge.actorId = 'demo-sales';
  bridge.reviews = null;
  await mount(q.id);
  const historyText = host.querySelector('[data-ai-guide="quotations.approval-history"]')?.textContent || '';
  expect(historyText).toContain('已退回');
  expect(historyText).toMatch(/已退回\s*·\s*2026\//);
  expect(historyText).not.toMatch(/已退回\s*·\s*·/);
});

it('W91: renders approval timeline avatars with real person initials, semantic ok/bad/accent tones, and formatted amounts', async () => {
  const q = bridge.current.state.market.quotations[0];
  q.status = 'Draft';
  q.currency = 'USD';
  q.total = '73000.00';
  q.approvalHistory = [
    {
      id: 'ap-rej-1',
      requesterId: 'demo-sales',
      reviewerId: 'demo-leader',
      reviewerIds: ['demo-leader'],
      status: 'rejected',
      submittedAt: '2026-11-10T02:00:00.000Z',
      decidedAt: '2026-11-10T03:00:00.000Z',
      decidedByName: '周敏',
      note: '毛利偏低请重算',
      fileIds: [],
      details: [{ label: '金额', value: 'USD 70300.00' }, { label: '有效期', value: '2026-12-31' }],
    },
    {
      id: 'ap-ok-2',
      requesterId: 'demo-sales',
      reviewerId: 'demo-leader',
      reviewerIds: ['demo-leader'],
      status: 'approved',
      submittedAt: '2026-11-11T02:00:00.000Z',
      decidedAt: '2026-11-11T03:00:00.000Z',
      decidedByName: '周敏',
      note: '核对无误',
      fileIds: [],
      details: [{ label: '金额', value: 'USD 73000.00' }, { label: '有效期', value: '2026-12-31' }],
    },
  ];
  q.approval = {
    id: 'ap-pen-3',
    requesterId: 'demo-sales',
    reviewerId: 'demo-leader',
    reviewerIds: ['demo-leader'],
    status: 'pending',
    submittedAt: '2026-11-12T02:00:00.000Z',
    fileIds: [],
    details: [{ label: '金额', value: 'USD 73000.00' }],
  };
  bridge.current.state.members = [{ userId: 'demo-sales', name: '林澈', role: 'member' } as any];
  await mount(q.id);
  const items = host.querySelectorAll('[data-ai-guide="quotations.approval-history"] .mist-tl');
  expect(items.length).toBe(3);

  // Reversed order: pending -> approved -> rejected
  const pendingAvatar = items[0].querySelector<HTMLElement>('.mist-avatar')!;
  expect(pendingAvatar.getAttribute('data-tone')).toBe('accent');
  expect(pendingAvatar.textContent).toBe('林');
  expect(pendingAvatar.style.backgroundColor).toBe('');

  const approvedAvatar = items[1].querySelector<HTMLElement>('.mist-avatar')!;
  expect(approvedAvatar.getAttribute('data-tone')).toBe('ok');
  expect(approvedAvatar.textContent).toBe('周');
  expect(approvedAvatar.style.backgroundColor).toBe('');
  expect(items[1].textContent).toContain('已批准 · 周敏');
  expect(items[1].textContent).toContain('金额 USD 73,000.00');

  const rejectedAvatar = items[2].querySelector<HTMLElement>('.mist-avatar')!;
  expect(rejectedAvatar.getAttribute('data-tone')).toBe('bad');
  expect(rejectedAvatar.textContent).toBe('周');
  expect(rejectedAvatar.style.backgroundColor).toBe('');
  expect(items[2].textContent).toContain('已退回 · 周敏');
  expect(items[2].textContent).toContain('金额 USD 70,300.00');
});

it('W91 R2: handles formatDisplayAmount edge cases linearly and falls back timeline avatars cleanly when names are missing', async () => {
  const { formatDisplayAmount } = await import('./pageKit');
  expect(formatDisplayAmount('-73000.00')).toBe('-73,000.00');
  expect(formatDisplayAmount('USD -73000.00')).toBe('USD -73,000.00');
  expect(formatDisplayAmount('0')).toBe('0');
  expect(formatDisplayAmount('73000')).toBe('73,000');
  expect(formatDisplayAmount('USD 1234.567')).toBe('USD 1,234.567');
  expect(formatDisplayAmount('USD 1234.5678')).toBe('USD 1,234.5678');
  expect(formatDisplayAmount('73000.00 USD')).toBe('73,000.00 USD');
  expect(formatDisplayAmount('USD 73,000.00')).toBe('USD 73,000.00');
  expect(formatDisplayAmount('USD 999999999999999999999999999999.00')).toBe('USD 999,999,999,999,999,999,999,999,999,999.00');
  expect(formatDisplayAmount('USD 73000.00 EUR')).toBe('USD 73000.00 EUR');
  expect(formatDisplayAmount(null as unknown as string)).toBe('');
  expect(formatDisplayAmount(undefined as unknown as string)).toBe('');
  expect(formatDisplayAmount(123 as unknown as string)).toBe('');

  const longLeadingZeros = '0'.repeat(50_000) + '1';
  const t0 = performance.now();
  expect(formatDisplayAmount(longLeadingZeros)).toBe(longLeadingZeros);
  expect(performance.now() - t0).toBeLessThan(50);

  const q = bridge.current.state.market.quotations[0];
  q.status = 'Draft';
  q.currency = 'USD';
  q.lines = [{ ...q.lines[0], qty: '100', price: '123.00', amount: '12300.00' }];
  q.total = '12300.00';
  q.approvalHistory = [
    {
      id: 'ap-rej-noname',
      requesterId: 'unknown-user',
      reviewerId: 'demo-leader',
      reviewerIds: ['demo-leader'],
      status: 'rejected',
      submittedAt: '2026-11-10T02:00:00.000Z',
      decidedAt: '2026-11-10T03:00:00.000Z',
      note: '无姓名退回',
      fileIds: [],
      details: [{ label: '金额', value: 'USD 70300.00' }],
    },
    {
      id: 'ap-ok-noname',
      requesterId: 'unknown-user',
      reviewerId: 'demo-leader',
      reviewerIds: ['demo-leader'],
      status: 'approved',
      submittedAt: '2026-11-11T02:00:00.000Z',
      decidedAt: '2026-11-11T03:00:00.000Z',
      note: '无姓名批准',
      fileIds: [],
      details: [{ label: '金额', value: 'USD 73000.00' }],
    },
  ];
  q.approval = {
    id: 'ap-pen-noname',
    requesterId: 'missing-requester',
    reviewerId: 'demo-leader',
    reviewerIds: ['demo-leader'],
    status: 'pending',
    submittedAt: '2026-11-12T02:00:00.000Z',
    fileIds: [],
    details: [{ label: '金额', value: 'USD 12300.00' }],
  };
  bridge.current.state.members = [];
  await mount(q.id);

  const lineListText = host.querySelector('[role="list"]')?.textContent || '';
  expect(lineListText).toContain('USD 12,300.00');
  expect(lineListText).not.toContain('USD 12300.00');

  const items = host.querySelectorAll('[data-ai-guide="quotations.approval-history"] .mist-tl');
  expect(items.length).toBe(3);

  const pendingAvatar = items[0].querySelector<HTMLElement>('.mist-avatar')!;
  expect(pendingAvatar.getAttribute('data-tone')).toBe('accent');
  expect(pendingAvatar.textContent).toBe('等');
  expect(pendingAvatar.style.backgroundColor).toBe('');

  const approvedAvatar = items[1].querySelector<HTMLElement>('.mist-avatar')!;
  expect(approvedAvatar.getAttribute('data-tone')).toBe('ok');
  expect(approvedAvatar.textContent).toBe('已');
  expect(approvedAvatar.style.backgroundColor).toBe('');

  const rejectedAvatar = items[2].querySelector<HTMLElement>('.mist-avatar')!;
  expect(rejectedAvatar.getAttribute('data-tone')).toBe('bad');
  expect(rejectedAvatar.textContent).toBe('已');
  expect(rejectedAvatar.style.backgroundColor).toBe('');
});

it('W104: paginates quotations list at 20 rows per page, keeps page when opening detail on page 2, resets on >=21 match, and clamps stale page', async () => {
  const base = code('QT-26-005');
  const origQuotes = [...state.market.quotations];
  const extras = Array.from({ length: 20 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return {
      ...base,
      id: `q-pg-${n}`,
      code: `QT-PG-${n}`,
      status: 'Draft' as const,
      approval: undefined,
      validUntil: `2026-12-${n}`,
      lines: base.lines.map(l => ({ ...l, id: `${l.id}-pg-${n}` })),
    };
  });
  state.market.quotations = [...origQuotes, ...extras];
  const Page = MARKET_PAGES.quotations;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const renderPage = (id?: string, quotes = state.market.quotations) => {
    bridge.current = { ...bridge.current, state: { ...state, market: { ...state.market, quotations: quotes } } };
    return act(async () => root!.render(
      <Nav.Provider value={{ route: { view: 'quotations', id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        <Page />
      </Nav.Provider>,
    ));
  };
  await renderPage();
  const table = () => host.querySelector<HTMLElement>('[role="table"][aria-label="成衣报价列表"]')!;
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
  expect(table().textContent).toContain('1 / 2');

  const nextBtn = () => [...table().querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === '下一页');
  await act(async () => nextBtn()!.click());
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(3);
  expect(table().textContent).toContain('2 / 2');

  const lastRow = table().querySelectorAll<HTMLElement>('.mist-tr[role="row"]')[0];
  const clickedCode = lastRow.textContent!.match(/QT-[A-Z0-9-]+/)![0];
  await act(async () => lastRow.click());
  const clickedQuote = state.market.quotations.find(q => q.code === clickedCode)!;
  expect(go).toHaveBeenCalledWith('quotations', clickedQuote.id, {}, { keepScroll: true });
  await renderPage(clickedQuote.id);
  expect(table().textContent).toContain('2 / 2');

  // Scenario 1: page=2 -> search matching all 23 garment quotes (pages stays 2) must reset to 1 / 2.
  const search = host.querySelector<HTMLInputElement>('input[aria-label="搜索报价号、客户、款号或季节"]')!;
  const setSearch = (val: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, val);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  setSearch('QT-');
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
  expect(table().textContent).toContain('1 / 2');

  // Scenario 3 (clamp): on page=2, shrink garment quotes 23 -> 20 (pages=1), then regrow -> 21 (pages=2) -> stays 1 / 2.
  setSearch('');
  await act(async () => nextBtn()!.click());
  expect(table().textContent).toContain('2 / 2');
  await renderPage(undefined, [...origQuotes, ...extras.slice(0, 17)]);
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
  expect(nextBtn()).toBeUndefined();
  await renderPage(undefined, [...origQuotes, ...extras.slice(0, 18)]);
  expect(table().querySelectorAll('.mist-tr[role="row"]').length).toBe(20);
  expect(table().textContent).toContain('1 / 2');
});

it('W120: guards QuotationConvertDialog against losing unsaved changes, stays armed while submit/upload is in flight, keeps guard on failure, and releases directly on success', async () => {
  state.market.relations = [];
  state.members = [{ userId: 'demo-sales', name: '顾言' } as any];
  let resolveUpload!: (v: { id: string }) => void;
  bridge.current.uploadFile = vi.fn(() => new Promise<{ id: string }>(resolve => { resolveUpload = resolve; }));
  const accepted = code('QT-26-005');
  accepted.status = 'Accepted';
  accepted.validUntil = '2026-12-31';
  accepted.lines[0].unit = '个';

  let attemptNav: ((proceed: () => void) => void) | undefined;
  function GuardedPage() {
    const nav = usePageNavigationController();
    React.useEffect(() => { attemptNav = nav.attempt; }, [nav.attempt]);
    const Page = MARKET_PAGES.quotations;
    return (
      <PageNavigationGuardContext.Provider value={nav.register}>
        <Nav.Provider value={{ route: { view: 'quotations', id: accepted.id, detail: 'full' as const }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
          <Page />
        </Nav.Provider>
      </PageNavigationGuardContext.Provider>
    );
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<GuardedPage />));

  // Open dialog -> clean close without confirmation
  await click('核对并转订单');
  expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(1);
  expect(document.body.textContent).toContain('转入：');
  await click('取消');
  expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(0);

  // Reopen -> edit due date -> Cancel prompts confirmation -> "继续编辑" keeps draft
  await click('核对并转订单');
  const dueInput = document.body.querySelector<HTMLInputElement>('input[aria-label="本次订单交期"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(dueInput, '2026-12-20');
    dueInput.dispatchEvent(new Event('input', { bubbles: true }));
    dueInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('取消');
  expect(document.body.textContent).toContain('离开此页面？');
  await click('继续编辑');
  expect(document.body.textContent).not.toContain('离开此页面？');
  expect(document.body.querySelector<HTMLInputElement>('input[aria-label="本次订单交期"]')?.value).toBe('2026-12-20');

  // Escape also triggers unsaved confirmation
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(document.body.textContent).toContain('离开此页面？');
  await click('放弃更改离开');
  expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(0);

  // Reopen -> uploading blocks close via Escape and disables Cancel
  await click('核对并转订单');
  const fileInput = document.body.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => {
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [new File(['po'], 'po.pdf', { type: 'application/pdf' })] });
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(button('取消')?.disabled).toBe(true);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(1);
  expect(document.body.textContent).not.toContain('离开此页面？');
  await act(async () => { resolveUpload({ id: 'file-po-1' }); });
  expect(button('取消')?.disabled).toBe(false);

  // Dirty edit -> pending submit (in-flight): beforeunload AND in-app nav guard must STILL block
  let rejectConvert!: (e: Error) => void;
  bridge.current.run.mockReturnValueOnce(new Promise((_, reject) => { rejectConvert = reject; }));
  const dueFail = document.body.querySelector<HTMLInputElement>('input[aria-label="本次订单交期"]')!;
  const poFail = document.body.querySelector<HTMLInputElement>('input[aria-label="PO / 合同号"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(dueFail, '2026-12-22');
    dueFail.dispatchEvent(new Event('input', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(poFail, 'PO-FAIL-1');
    poFail.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('创建订单草稿');
  const beforeUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(beforeUnload);
  expect(beforeUnload.defaultPrevented).toBe(true);
  const proceedSpy = vi.fn();
  await act(async () => { attemptNav!(proceedSpy); });
  expect(proceedSpy).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('离开此页面？');
  await click('继续编辑');

  // In-flight request fails -> error shown and guard stays active
  await act(async () => { rejectConvert(new Error('转单失败')); });
  expect(document.body.textContent).toContain('转单失败');
  await click('取消');
  expect(document.body.textContent).toContain('离开此页面？');
  await click('继续编辑');

  // Submit succeeds -> releases guard and closes directly without confirmation
  bridge.current.run.mockResolvedValueOnce({ result: { orderId: 'ord-new-1' } });
  await click('创建订单草稿');
  expect(document.body.textContent).not.toContain('离开此页面？');
  expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(0);
  expect(go).toHaveBeenCalledWith('orders/detail', 'ord-new-1');
});

it('W120: renders uiUnit and localized half-width colon in en-US without dangling spaces for empty units', async () => {
  state.market.relations = [];
  const accepted = code('QT-26-005');
  accepted.status = 'Accepted';
  accepted.validUntil = '2026-12-31';
  accepted.lines[0].unit = '个';
  accepted.lines[0].qty = '50';
  const emptyLine = { ...accepted.lines[0], id: `${accepted.lines[0].id}-empty`, name: '无单位样', unit: '', qty: '12' };
  accepted.lines = [accepted.lines[0], emptyLine];

  const single = code('QT-26-003-V2');
  single.lines = [{ ...single.lines[0], qty: '50', unit: '个' }];
  const singleEmpty = code('QT-26-003');
  singleEmpty.lines = [{ ...singleEmpty.lines[0], qty: '0', unit: '' }];

  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    // List view: single-line '个' -> 'pcs', empty unit with qty '0' keeps '0' with no trailing space
    await mount();
    const listRows = [...host.querySelectorAll<HTMLElement>('[role="table"] .mist-tr[role="row"]')];
    const pcsRow = listRows.find(row => row.textContent?.includes('V2'))!;
    expect(pcsRow.querySelector('[data-col="1"] small.mist-muted')?.textContent).toBe('50 pcs');
    const zeroRow = listRows.find(row => row.textContent?.includes('QT-26-003') && !row.textContent?.includes('V2'))!;
    expect(zeroRow.querySelector('[data-col="1"] small.mist-muted')?.textContent).toBe('0');
    await act(async () => root!.unmount());
    root = undefined;
    host.remove();

    await mount(accepted.id);
    const detail = host.querySelector('[data-quotation-detail]')!;
    expect(detail.textContent).toContain('50 pcs ×');
    expect(detail.textContent).toContain('12 ×');
    expect(detail.textContent).not.toContain('12  ×');

    await click('Verify and transfer order');
    const dialogEl = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialogEl.textContent).toContain('Include: ');
    expect(dialogEl.textContent).not.toContain('Include：');
    expect(dialogEl.textContent).toContain('50 pcs ×');
    expect(dialogEl.textContent).toContain('12 ×');
    expect(dialogEl.textContent).not.toContain('12  ×');
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W135: captures expectedRevision at dialog open and inline action render despite background revision bumps', async () => {
  const draft = code('QT-26-001');
  draft.status = 'Draft';
  draft.approval = undefined;
  draft.validUntil = '2026-12-31';

  await mount(draft.id);
  const route = { view: 'quotations', id: draft.id, detail: 'full' as const };
  bridge.current = { ...bridge.current, workspace: { id: 'ws-rev', revision: 5 } };
  await act(async () => {
    root!.render(<MistRoot><ToastProvider><Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}><QuotationWorkbench onCreate={vi.fn()} onEdit={vi.fn()} onRevise={vi.fn()} attachments={() => null} history={() => null} /></Nav.Provider></ToastProvider></MistRoot>);
  });

  await click('作废草稿');
  // Simulate background revision advance while dialog is open
  bridge.current = { ...bridge.current, workspace: { id: 'ws-rev', revision: 12 } };
  await act(async () => {
    root!.render(<MistRoot><ToastProvider><Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}><QuotationWorkbench onCreate={vi.fn()} onEdit={vi.fn()} onRevise={vi.fn()} attachments={() => null} history={() => null} /></Nav.Provider></ToastProvider></MistRoot>);
  });

  const reasonInput = document.body.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reasonInput, '测试并发锁');
    reasonInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  bridge.current.run.mockResolvedValueOnce({ result: { id: draft.id } });
  await click('确认作废');
  expect(bridge.current.run).toHaveBeenCalledWith(
    { type: 'market.quotation.void', payload: { id: draft.id, reason: '测试并发锁' } },
    { expectedRevision: 5 },
  );

  bridge.current.run.mockClear();
  bridge.current.run.mockResolvedValueOnce({ result: { id: draft.id } });
  await click('提交业务审批');
  expect(bridge.current.run).toHaveBeenCalledWith(
    { type: 'market.quotation.submit', payload: { id: draft.id } },
    { expectedRevision: 12 },
  );
});

it('W135: QuotationConvertDialog guards dirty quotation switch and drops newly blocked lines on refresh without wiping valid choices', async () => {
  const { QuotationConvertDialog } = await import('./QuotationsPage');
  const q1 = code('QT-26-005');
  for (const relation of bridge.current.state!.market.relations) if (relation.customerId === q1.customerId) delete relation.hold;
  q1.status = 'Accepted';
  q1.validUntil = '2026-12-31';
  q1.lines = [
    { ...q1.lines[0], id: 'line-a', name: '条目A', qty: '10', unit: '件', price: '100', amount: '1000' },
    { ...q1.lines[0], id: 'line-b', name: '条目B', qty: '20', unit: '件', price: '50', amount: '1000' },
  ];
  const q2 = code('QT-26-001');
  q2.status = 'Accepted';
  q2.validUntil = '2026-12-31';
  q2.lines = [{ ...q2.lines[0], id: 'line-c', name: '条目C', qty: '30', unit: '件', price: '80', amount: '2400' }];

  const blockedSet = new Set<string>();
  const lineChoices = (q: typeof q1) => q.lines.map(line => ({
    line,
    family: 'garment' as const,
    blocked: blockedSet.has(line.id) ? '开发版本尚未认可' : '',
  }));
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  const state = bridge.current.state;
  const members = [{ userId: 'demo-sales', name: '林晨', email: 'lin@example.com' }];

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const renderDialog = (quotation: typeof q1 | null, openedRevision?: number, currentRevision?: number) => act(async () => {
    root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'quotations' }, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <QuotationConvertDialog
              quotation={quotation}
              openedRevision={openedRevision}
              currentRevision={currentRevision}
              state={state}
              members={members as any}
              defaultOwnerId="demo-sales"
              domainOf={() => 'garment'}
              lineChoices={lineChoices}
              locked={false}
              uploadFile={vi.fn()}
              onClose={onClose}
              onSubmit={onSubmit}
            />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });

  await renderDialog(q1, 8, 8);
  const dueInput = document.body.querySelector<HTMLInputElement>('input[aria-label="本次订单交期"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(dueInput, '2026-12-25');
    dueInput.dispatchEvent(new Event('input', { bubbles: true }));
  });

  // Same-quotation refresh makes line-b blocked and bumps currentRevision to 11
  blockedSet.add('line-b');
  await renderDialog({ ...q1 }, 8, 11);
  const checkboxes = [...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(checkboxes).toHaveLength(2);
  expect(checkboxes[0].checked).toBe(true);
  expect(checkboxes[1].checked).toBe(false);
  expect(checkboxes[1].disabled).toBe(true);

  // Switching to q2 while dirty asks for confirmation
  await renderDialog(q2, 11, 11);
  expect(document.body.textContent).toContain('离开此页面？');
  await click('继续编辑');
  expect(document.body.textContent).toContain(q1.code);
  expect(document.body.querySelector<HTMLInputElement>('input[aria-label="本次订单交期"]')?.value).toBe('2026-12-25');

  // Submitting still sends openedRevision=8 and only unblocked line-a
  await click('创建订单草稿');
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit.mock.calls[0][0]).toMatchObject({ id: q1.id, lineIds: ['line-a'], due: '2026-12-25' });
  expect(onSubmit.mock.calls[0][2]).toBe(8);
});

it('W135-fix: untouched QuotationConvertDialog stays clean when refresh blocks a line, and QuotationWorkbench clears dialogs on scope switch', async () => {
  const { QuotationConvertDialog } = await import('./QuotationsPage');
  const q1 = code('QT-26-005');
  for (const relation of bridge.current.state!.market.relations) if (relation.customerId === q1.customerId) delete relation.hold;
  q1.status = 'Accepted';
  q1.validUntil = '2026-12-31';
  q1.lines = [
    { ...q1.lines[0], id: 'line-a', name: '条目A', qty: '10', unit: '件', price: '100', amount: '1000' },
    { ...q1.lines[0], id: 'line-b', name: '条目B', qty: '20', unit: '件', price: '50', amount: '1000' },
  ];
  const blockedSet = new Set<string>();
  const lineChoices = (q: typeof q1) => q.lines.map(line => ({
    line,
    family: 'garment' as const,
    blocked: blockedSet.has(line.id) ? '开发版本尚未认可' : '',
  }));
  const onClose = vi.fn();
  const state = bridge.current.state;
  const members = [{ userId: 'demo-sales', name: '林晨', email: 'lin@example.com' }];

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const renderDialog = (quotation: typeof q1 | null, openedRevision?: number, currentRevision?: number) => act(async () => {
    root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'quotations' }, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <QuotationConvertDialog
              quotation={quotation}
              openedRevision={openedRevision}
              currentRevision={currentRevision}
              state={state}
              members={members as any}
              defaultOwnerId="demo-sales"
              domainOf={() => 'garment'}
              lineChoices={lineChoices}
              locked={false}
              uploadFile={vi.fn()}
              onClose={onClose}
              onSubmit={vi.fn()}
            />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });

  await renderDialog(q1, 0, 0);
  // Untouched refresh blocks line-b -> must uncheck line-b without falsely flagging dirty
  blockedSet.add('line-b');
  await renderDialog({ ...q1 }, 0, 2);
  const checkboxes = [...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(checkboxes[0].checked).toBe(true);
  expect(checkboxes[1].checked).toBe(false);
  expect(checkboxes[1].disabled).toBe(true);
  await click('取消');
  expect(document.body.textContent).not.toContain('离开此页面？');
  expect(onClose).toHaveBeenCalledTimes(1);

  // Scope switch clears open dialog & convertDialog in QuotationWorkbench
  const draft = code('QT-26-001');
  draft.status = 'Draft';
  draft.approval = undefined;
  draft.validUntil = '2026-12-31';
  const wbRoute = { view: 'quotations', id: draft.id, detail: 'full' as const };
  const renderWb = () => act(async () => {
    root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: wbRoute, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <QuotationWorkbench onCreate={vi.fn()} onEdit={vi.fn()} onRevise={vi.fn()} attachments={() => null} history={() => null} />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
  bridge.current = { ...bridge.current, workspace: { id: 'ws-scope-a', revision: 4 } };
  await renderWb();
  await click('作废草稿');
  expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(1);
  bridge.current = { ...bridge.current, workspace: { id: 'ws-scope-b', revision: 9 } };
  await renderWb();
  expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(0);
});

it('W178: locks act() against double-click, drops A->B->A stale failures, and aborts printDocument fetch on scope switch/unmount', async () => {
  const q = code('QT-26-001');
  q.status = 'Draft';
  q.approval = undefined;
  q.validUntil = '2026-12-31';
  state.settings.companyProfile = { legalName: '模拟纺织公司' } as any;
  const docFile = {
    id: 'quote-pdf-1',
    name: 'QT-26-001.pdf',
    mimeType: 'application/pdf',
    size: 123,
    storageKey: 'w/quote-pdf-1',
    createdAt: '2026-10-14T00:00:00Z',
  };
  state.files.push(docFile);
  q.documents = [
    {
      id: 'qdoc-1',
      quotationId: q.id,
      revision: q.revision || 1,
      draft: true,
      fileId: docFile.id,
      fileName: docFile.name,
      sha256: 'abc',
      bytes: 123,
      templateVersion: 1,
      snapshotFingerprint: 'fp',
      snapshot: {} as any,
      generatedAt: '2026-10-14T02:00:00Z',
      generatedBy: '顾言',
      generatedById: 'demo-sales',
    },
  ];

  let resolveGen!: () => void;
  const run = vi.fn(() => new Promise(resolve => { resolveGen = () => resolve({ result: { id: q.id } }); }));
  let rejectDl!: (e: Error) => void;
  const downloadFile = vi.fn(() => new Promise<void>((_, reject) => { rejectDl = reject; }));
  let resolveNewDl!: () => void;
  const capturedSignals: AbortSignal[] = [];
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url: any, init?: any) => {
    const signal: AbortSignal | undefined = init?.signal;
    if (signal) capturedSignals.push(signal);
    return new Promise((_resolve, reject) => {
      if (!signal) return;
      const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  });
  const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);

  bridge.current = {
    ...bridge.current,
    workspace: { id: 'ws-a', revision: 1 },
    run,
    downloadFile,
    fileUrl: (f: { id: string }) => `/api/files/${f.id}`,
  };

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const wbRoute = { view: 'quotations', id: q.id, detail: 'full' as const };
  const renderWb = () => act(async () => {
    root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: wbRoute, go, theme: 'light', toggleTheme: vi.fn(), openAI: vi.fn(), openPalette: vi.fn() }}>
            <QuotationWorkbench onCreate={vi.fn()} onEdit={vi.fn()} onRevise={vi.fn()} attachments={() => null} history={() => null} />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });

  try {
    await renderWb();

    // 1) Double-click generateDocument fires run only once
    const genBtn = button('生成草稿水印版')!;
    expect(genBtn).toBeTruthy();
    await act(async () => { genBtn.click(); genBtn.click(); });
    expect(run).toHaveBeenCalledTimes(1);
    await act(async () => { resolveGen(); });

    // 2) Double-click downloadDocument fires downloadFile only once; A->B->A stale rejection does not surface or unlock new action
    const dlBtn = button('下载')!;
    expect(dlBtn).toBeTruthy();
    await act(async () => { dlBtn.click(); dlBtn.click(); });
    expect(downloadFile).toHaveBeenCalledTimes(1);
    bridge.current = { ...bridge.current, workspace: { id: 'ws-b', revision: 2 } };
    await renderWb();
    bridge.current = { ...bridge.current, workspace: { id: 'ws-a', revision: 3 } };
    await renderWb();
    downloadFile.mockImplementationOnce(() => new Promise<void>(resolve => { resolveNewDl = resolve; }));
    await act(async () => { dlBtn.click(); });
    expect(downloadFile).toHaveBeenCalledTimes(2);
    await act(async () => { rejectDl(new Error('公司A迟到下载失败')); });
    expect(document.body.textContent).not.toContain('公司A迟到下载失败');
    await act(async () => { dlBtn.click(); });
    expect(downloadFile).toHaveBeenCalledTimes(2);
    await act(async () => { resolveNewDl(); });

    // 3) printDocument passes AbortSignal and aborts with AbortError on scope switch without showing error
    const printBtn = button('打印')!;
    expect(printBtn).toBeTruthy();
    await act(async () => { printBtn.click(); });
    expect(capturedSignals.length).toBe(1);
    expect(capturedSignals[0].aborted).toBe(false);
    bridge.current = { ...bridge.current, workspace: { id: 'ws-b', revision: 4 } };
    await renderWb();
    expect(capturedSignals[0].aborted).toBe(true);
    expect(document.body.textContent).not.toContain('Aborted');
    expect(document.body.textContent).not.toContain('报价操作未完成');

    // 4) printDocument aborts on unmount
    await act(async () => { printBtn.click(); });
    expect(capturedSignals.length).toBe(2);
    expect(capturedSignals[1].aborted).toBe(false);
    await act(async () => { root!.unmount(); });
    root = undefined;
    expect(capturedSignals[1].aborted).toBe(true);
    expect(document.body.textContent).not.toContain('Aborted');
  } finally {
    fetchSpy.mockRestore();
    openSpy.mockRestore();
  }
});
