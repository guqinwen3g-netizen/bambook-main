// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent, getByLabelText, getByRole, getByTestId, getByText, queryByRole, waitFor } from '@testing-library/dom';
import { MoreHorizontal } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageLoadBoundary } from '../PageLoading';
import { ActionMenu, CommandPalette, CodeInput, Field, Select, SignaturePad } from '../../../../components/mist';
import { __resetMarketQuotesCacheForTest, useMarketQuotes } from './marketQuotes';
import { organizationApi } from './organization';
import { ensureEnglishCatalogue, setInterfaceLanguage, ui, uiText } from '../../../../services/interfaceLanguage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(node: React.ReactElement): HTMLDivElement {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => {
    root!.render(node);
  });
  return host;
}

function unmount() {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
}

describe('Wave F2 frontend resilience, mobile, a11y, IME & i18n guards', () => {
  beforeEach(() => {
    setInterfaceLanguage('zh-CN');
    __resetMarketQuotesCacheForTest();
  });

  afterEach(() => {
    unmount();
    setInterfaceLanguage('zh-CN');
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('PageLoadBoundary resets error state when resetKey changes and retries non-chunk errors in place', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let shouldThrow = true;
    const FlakyPage = ({ id }: { id: string }) => {
      if (shouldThrow) throw new Error(`render boom ${id}`);
      return <div data-testid="recovered">ok:{id}</div>;
    };
    const fallback = (retry: () => void) => <button type="button" onClick={retry}>重新加载</button>;

    const el = mount(
      <PageLoadBoundary resetKey="u1:w1:orders/detail:o1:" fallback={fallback}>
        <FlakyPage id="o1" />
      </PageLoadBoundary>,
    );

    shouldThrow = false;
    act(() => {
      fireEvent.click(getByRole(el, 'button', { name: '重新加载' }));
    });
    expect(getByTestId(el, 'recovered').textContent).toBe('ok:o1');

    // Trigger error again on o1, then switch to o2 via resetKey (same view, different id).
    shouldThrow = true;
    mount(
      <PageLoadBoundary resetKey="u1:w1:orders/detail:o1:err" fallback={fallback}>
        <FlakyPage id="o1" />
      </PageLoadBoundary>,
    );
    expect(getByRole(el, 'button', { name: '重新加载' })).toBeTruthy();

    shouldThrow = false;
    mount(
      <PageLoadBoundary resetKey="u1:w1:orders/detail:o2:" fallback={fallback}>
        <FlakyPage id="o2" />
      </PageLoadBoundary>,
    );
    expect(getByTestId(el, 'recovered').textContent).toBe('ok:o2');
    consoleError.mockRestore();
  });

  it('useMarketQuotes does not negatively cache transient failures and clears cache on session-cleared', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 503 }));

    function Probe() {
      const q = useMarketQuotes();
      return <div data-testid="quote-date">{q?.date ?? 'none'}</div>;
    }

    const el1 = mount(<Probe />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(getByTestId(el1, 'quote-date').textContent).toBe('none');
    unmount();

    const payload = { latest: { date: '2026-12-28', fx: [], currencies: { USD: { settlementBuy: 7.12, publishedAt: '2026-12-28T09:00:00+08:00' } } } };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    const el2 = mount(<Probe />);
    await waitFor(() => expect(getByTestId(el2, 'quote-date').textContent).toBe('2026-12-28'));
    unmount();

    window.dispatchEvent(new CustomEvent('bambook:mist:session-cleared'));
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ latest: { date: '2026-12-29', fx: [], currencies: {} } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

    const el3 = mount(<Probe />);
    await waitFor(() => expect(getByTestId(el3, 'quote-date').textContent).toBe('2026-12-29'));
  });

  it('organizationApi sends X-Bambook-Locale and dispatches auth-recheck on 401 for both API calls and audit export', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');

    const recheckSpy = vi.fn();
    window.addEventListener('bambook:mist:auth-recheck', recheckSpy);
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    let nowMs = Date.now() + 10_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } }));
    await expect(organizationApi.listAccounts()).rejects.toThrow();
    expect(recheckSpy).toHaveBeenCalledTimes(1);
    const headers = (fetchMock.mock.calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
    expect(headers['X-Bambook-Locale']).toBe('en-US');

    // Within 5s cooldown, duplicate 401 is deduplicated.
    fetchMock.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
    await expect(organizationApi.exportAuditLogs({})).rejects.toThrow();
    expect(recheckSpy).toHaveBeenCalledTimes(1);
    const exportHeaders = (fetchMock.mock.calls[1]?.[1]?.headers ?? {}) as Record<string, string>;
    expect(exportHeaders['X-Bambook-Locale']).toBe('en-US');

    // After 5s cooldown expires, 401 dispatches auth-recheck again.
    nowMs += 6_000;
    fetchMock.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
    await expect(organizationApi.exportAuditLogs({})).rejects.toThrow();
    expect(recheckSpy).toHaveBeenCalledTimes(2);

    window.removeEventListener('bambook:mist:auth-recheck', recheckSpy);
  });

  it('Field group around SignaturePad does not forward label clicks to the undo button', () => {
    const el = mount(
      <Field label="批准签字" required group>
        <SignaturePad ariaLabel="批准签字" onChange={() => undefined} />
      </Field>,
    );
    expect(el.querySelector('[role="group"]')).toBeTruthy();
    expect(el.querySelector('label.mist-field')).toBeNull();
    act(() => {
      fireEvent.click(getByText(el, '批准签字'));
    });
    expect(document.activeElement?.tagName).not.toBe('BUTTON');
  });

  it('Select suppresses accidental opening when touch pointer drags more than 8px during scrolling', () => {
    const el = mount(
      <Select
        aria-label="测试下拉"
        value="a"
        onChange={() => undefined}
        options={[{ value: 'a', label: '选项 A' }, { value: 'b', label: '选项 B' }]}
      />,
    );
    const select = getByRole(el, 'combobox', { name: '测试下拉' });

    act(() => {
      fireEvent.pointerDown(select, { pointerType: 'touch', clientX: 10, clientY: 10 });
      fireEvent.pointerMove(select, { pointerType: 'touch', clientX: 10, clientY: 30 });
      fireEvent.click(select);
    });
    expect(queryByRole(document.body, 'listbox')).toBeNull();

    act(() => {
      fireEvent.pointerDown(select, { pointerType: 'touch', clientX: 10, clientY: 10 });
      fireEvent.pointerMove(select, { pointerType: 'touch', clientX: 11, clientY: 12 });
      fireEvent.click(select);
    });
    expect(queryByRole(document.body, 'listbox')).toBeTruthy();
  });

  it('CommandPalette guards Enter immediately after compositionend (Safari IME window)', () => {
    const onSelect = vi.fn();
    mount(
      <CommandPalette
        open
        onClose={() => undefined}
        items={[{ id: '1', group: '导航', label: '订单管理', onSelect }]}
      />,
    );
    const input = getByRole(document.body, 'combobox');
    act(() => {
      fireEvent.compositionStart(input);
      fireEvent.compositionEnd(input);
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('ActionMenu bounds height with overflowY auto and closes cleanly on Tab without trapping focus', async () => {
    const el = mount(
      <div>
        <ActionMenu
          label="更多操作"
          icon={MoreHorizontal}
          items={[{ label: '查看详情', onSelect: () => undefined }]}
        />
        <button type="button">下一个按钮</button>
      </div>,
    );
    const trigger = getByRole(el, 'button', { name: '更多操作' });
    act(() => {
      fireEvent.click(trigger);
    });
    const menu = getByRole(document.body, 'menu');
    expect(menu.style.maxHeight).toContain('100dvh');
    expect(menu.style.overflowY).toBe('auto');

    act(() => {
      fireEvent.keyDown(menu, { key: 'Tab' });
    });
    await waitFor(() => expect(queryByRole(document.body, 'menu')).toBeNull());
  });

  it('CodeInput and newly added Wave F2 EN dictionary entries render clean English without mixed CJK', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');

    const el = mount(<CodeInput value="" onChange={() => undefined} />);
    const firstDigit = getByLabelText(el, /Verification code.*1/i);
    expect(firstDigit.getAttribute('aria-label')).not.toMatch(/[\u4e00-\u9fff]/);

    for (const rendered of [
      ui`字母 ${'A'}`,
      ui`标准 V${2} · 建议含税出厂价 ${'32.50'} CNY/米`,
      ui`「${'Acme Textile'}」已开通公司账户 · `,
      ui`添加${uiText('客户')}`,
      ui`${'Acme'}（允许每票单独指定）`,
      ui`${3} 笔待复核`,
      ui`含预付 ${'1,200.00'}`,
      uiText('语音连接超时，请重试'),
      uiText('已批待付款'),
      uiText('合同总额'),
      uiText('来料 QC 已放行'),
      uiText('撤回误登记客户签收'),
      uiText('放弃待导入流水？'),
      uiText('发送邀请邮件'),
    ]) {
      expect(rendered).not.toMatch(/[\u4e00-\u9fff]/);
    }
  });
});
