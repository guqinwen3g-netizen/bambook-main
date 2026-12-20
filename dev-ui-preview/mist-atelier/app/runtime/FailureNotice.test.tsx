// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dialog, MistRoot } from '../../../../components/mist';
import { setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { FailureNotice } from './FailureNotice';
import { usePageFailureHost, usePageFailures } from './errorPresentation';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

function Shell({ children }: { children: React.ReactNode }) {
  usePageFailureHost();
  const failures = usePageFailures();
  return <><div data-page>{children}</div><div data-shell-card>{failures.map(item => <p key={item.id}>{item.title} · {item.detail}{item.retry ? <button data-retry onClick={item.retry}>{item.retryLabel ?? '重试'}</button> : null}</p>)}</div></>;
}
const render = (node: React.ReactNode) => act(() => root.render(<MistRoot>{node}</MistRoot>));

it('sends a page failure to the shell card instead of the page', () => {
  render(<Shell><FailureNotice title="库存读取未完成" detail="网络中断" /></Shell>);
  expect(host.querySelector('[data-page]')!.textContent).toBe('');
  expect(host.querySelector('[data-shell-card]')!.textContent).toContain('库存读取未完成 · 网络中断');
});

it('keeps the failure inside an open dialog, behind which the shell card would be hidden', () => {
  render(<Shell><Dialog open onClose={vi.fn()} title="登记出库"><FailureNotice title="出库未保存" detail="数量超过可用" /></Dialog></Shell>);
  expect(document.querySelector('.mist-dialog')!.textContent).toContain('数量超过可用');
  expect(host.querySelector('[data-shell-card]')!.textContent).toBe('');
});

it('stays in place without a shell and withdraws from the card when the failure clears', () => {
  render(<FailureNotice title="票据读取未完成" detail="服务器无响应" />);
  expect(host.textContent).toContain('服务器无响应');
  render(<Shell><FailureNotice title="票据读取未完成" detail="服务器无响应" /></Shell>);
  expect(host.querySelector('[data-shell-card]')!.textContent).toContain('服务器无响应');
  render(<Shell>{null}</Shell>);
  expect(host.querySelector('[data-shell-card]')!.textContent).toBe('');
});

it('W163: forwards retryLabel to the shell failure and updates when retryLabel changes', () => {
  const retry = vi.fn();
  render(<Shell><FailureNotice title="审批未完成" detail="状态冲突" retry={retry} retryLabel="知道了" /></Shell>);
  const card = host.querySelector('[data-shell-card]')!;
  expect(card.querySelector('[data-retry]')?.textContent).toBe('知道了');
  expect(card.textContent).not.toContain('重试');
  act(() => (card.querySelector('[data-retry]') as HTMLButtonElement).click());
  expect(retry).toHaveBeenCalledTimes(1);

  render(<Shell><FailureNotice title="审批未完成" detail="状态冲突" retry={retry} retryLabel="重新读取" /></Shell>);
  expect(card.querySelector('[data-retry]')?.textContent).toBe('重新读取');

  render(<Shell><FailureNotice title="审批未完成" detail="状态冲突" retry={retry} /></Shell>);
  expect(card.querySelector('[data-retry]')?.textContent).toBe('重试');

  render(<Shell><FailureNotice title="审批未完成" detail="状态冲突" retry={retry} retryLabel="   " /></Shell>);
  expect(card.querySelector('[data-retry]')?.textContent).toBe('重试');

  render(<FailureNotice title="审批未完成" detail="状态冲突" retry={retry} retryLabel="" />);
  expect(host.querySelector('button')?.textContent).toBe('重试');
});

it('W152: translates string titles automatically in en-US and keeps non-string ReactNode titles intact', () => {
  try {
    act(() => setInterfaceLanguage('en-US'));
    render(<FailureNotice title="Agent连接读取失败" detail="timeout" retry={vi.fn()} />);
    expect(host.textContent).toContain('Failed to load Agent connections');
    expect(host.textContent).toContain('timeout');

    // Toggle language in place on the mounted component without re-rendering
    act(() => setInterfaceLanguage('zh-CN'));
    expect(host.textContent).toContain('Agent连接读取失败');
    act(() => setInterfaceLanguage('en-US'));
    expect(host.textContent).toContain('Failed to load Agent connections');

    render(<Shell><Dialog open onClose={vi.fn()} title="Task"><FailureNotice title="任务详情读取失败" detail="502" /></Dialog></Shell>);
    expect(document.querySelector('.mist-dialog')!.textContent).toContain('Failed to load task details');

    render(<FailureNotice title={<span data-custom-title>Custom <strong>Node</strong></span>} detail="fallback" />);
    expect(host.querySelector('[data-custom-title]')?.textContent).toBe('Custom Node');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
  }
});
