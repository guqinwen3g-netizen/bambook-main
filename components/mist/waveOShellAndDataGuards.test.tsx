// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileText } from 'lucide-react';
import { DataTable } from './data';
import { IdentityHeader, RelatedList } from './patterns';
import { Avatar, Mono, TextLink } from './primitives';
import { useHotkey } from './shell';
import { Dialog, ToastProvider, useToast } from './overlays';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../services/interfaceLanguage';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  setInterfaceLanguage('zh-CN');
  await act(async () => {
    root.unmount();
  });
  host.remove();
  document.body.innerHTML = '';
});

describe('Wave O1 壳体、表格实值保全、快捷键与浮层 Toast 焦点回归防护', () => {
  it('O1 P1-3: en-US 下 preserveCell / preserveTitle / preserveSub / preserveLabel / Avatar / Mono 不误翻真实业务值', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');

    const rows = [{ id: 'r1', customer: '标准', status: '已完成' }];
    await act(async () => {
      root.render(
        <>
          <DataTable
            columns={[
              { key: 'customer', header: '客户', preserveCell: true, render: r => r.customer },
              { key: 'status', header: '状态', render: r => r.status },
            ]}
            rows={rows}
            rowKey={r => r.id}
          />
          <IdentityHeader title="标准" preserveTitle />
          <RelatedList items={[{ icon: FileText, title: '客户', sub: '标准', preserveSub: true }]} />
          <TextLink preserveLabel>标准</TextLink>
          <Avatar name="标准" />
          <Mono>标准</Mono>
        </>,
      );
    });

    const cells = host.querySelectorAll('[role="cell"]');
    expect(cells[0]?.textContent).toBe('标准');
    expect(cells[1]?.textContent).not.toBe('已完成');
    expect(host.querySelector('.mist-idrow h1')?.textContent).toBe('标准');
    expect(host.querySelector('.mist-related small')?.textContent).toBe('标准');
    expect(host.querySelector('.mist-link')?.textContent).toBe('标准');
    expect(host.querySelector('.mist-avatar')?.getAttribute('title')).toBe('标准');
    expect(host.querySelector('.mist-mono')?.textContent).toBe('标准');
  });

  it('O1 P1-8: useHotkey 严格匹配修饰键，不劫持 Ctrl/Cmd+Shift+J/K 或普通字母键加 Cmd', async () => {
    const onMetaK = vi.fn();
    const onPlainF = vi.fn();
    function Harness() {
      useHotkey('k', onMetaK, { meta: true });
      useHotkey('f', onPlainF);
      return <div />;
    }
    await act(async () => {
      root.render(<Harness />);
    });

    // Cmd/Ctrl + Shift + K（DevTools 快捷键）不得被 { meta: true } 误拦截
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'K', metaKey: true, shiftKey: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'K', ctrlKey: true, shiftKey: true, cancelable: true }));
    expect(onMetaK).not.toHaveBeenCalled();

    // 纯 Cmd+K 正常命中
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true }));
    expect(onMetaK).toHaveBeenCalledTimes(1);

    // 未声明 meta 的单键快捷键不得劫持 Cmd+F / Ctrl+F
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true }));
    expect(onPlainF).not.toHaveBeenCalled();

    // 普通 f 正常命中
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', cancelable: true }));
    expect(onPlainF).toHaveBeenCalledTimes(1);
  });

  it('O1 P2-11: 弹窗打开期间允许聚焦并按 Esc 仅关闭错误 Toast，不抢焦也不误关弹窗', async () => {
    const onCloseDialog = vi.fn();
    function Harness() {
      const toast = useToast();
      return (
        <Dialog open onClose={onCloseDialog} title="编辑确认">
          <button type="button" id="trigger-err" onClick={() => toast('保存失败', 'bad')}>
            触发错误
          </button>
        </Dialog>
      );
    }
    await act(async () => {
      root.render(
        <ToastProvider>
          <Harness />
        </ToastProvider>,
      );
    });

    const trigger = document.body.querySelector('#trigger-err') as HTMLButtonElement;
    await act(async () => {
      trigger.click();
    });
    const toastEl = document.body.querySelector('.mist-toast') as HTMLElement | null;
    expect(toastEl).not.toBeNull();

    // 聚焦到 Toast 节点不应被 useModalFocus 强拉回弹窗
    await act(async () => {
      toastEl!.focus();
    });
    expect(document.activeElement).toBe(toastEl);

    // 焦点位于 Toast 内按 Esc 只关闭 Toast，不关闭底层 Dialog
    await act(async () => {
      toastEl!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('.mist-toast')).toBeNull();
    expect(onCloseDialog).not.toHaveBeenCalled();
  });
});
