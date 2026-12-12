// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot } from '../../../../components/mist';
import { ExportConfirmHost } from './ExportConfirmHost';
import { requestGeneratedExport } from './exportRequests';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderHost(scope = 'company-a') {
  act(() => {
    root.render(
      <MistRoot>
        <ExportConfirmHost scope={scope} />
      </MistRoot>,
    );
  });
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it('keeps dialog open while async export is pending, blocks double clicks and accidental dismissal, and closes on resolve', async () => {
  renderHost();
  const task = deferred<void>();
  const run = vi.fn(() => task.promise);

  act(() => {
    requestGeneratedExport({ filename: '财务凭证.xlsx', rowCount: 12, run });
  });

  const dialog = getByRole(host, 'dialog', { name: '确认导出' });
  const exportBtn = getByRole(dialog, 'button', { name: '导出' }) as HTMLButtonElement;
  const cancelBtn = getByRole(dialog, 'button', { name: '取消' }) as HTMLButtonElement;
  const closeIcon = getByRole(dialog, 'button', { name: '关闭' }) as HTMLButtonElement;

  act(() => {
    exportBtn.click();
    exportBtn.click();
  });

  expect(run).toHaveBeenCalledTimes(1);
  expect(queryByRole(host, 'dialog', { name: '确认导出' })).not.toBeNull();
  expect(exportBtn.disabled).toBe(true);
  expect(exportBtn.getAttribute('aria-busy')).toBe('true');
  expect(cancelBtn.disabled).toBe(true);

  // 导出进行中阻止误关：取消按钮、关闭图标、遮罩层、Escape 均不能关闭弹窗
  act(() => {
    cancelBtn.click();
    closeIcon.click();
    (host.querySelector('.mist-scrim') as HTMLElement).click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(queryByRole(host, 'dialog', { name: '确认导出' })).not.toBeNull();
  expect(run).toHaveBeenCalledTimes(1);

  await act(async () => {
    task.resolve();
    await task.promise;
  });

  expect(queryByRole(host, 'dialog', { name: '确认导出' })).toBeNull();
});

it('retains dialog with bad Banner on async reject, supports retry to success, and allows cancel after failure', async () => {
  renderHost();
  const firstAttempt = deferred<void>();
  const secondAttempt = deferred<void>();
  const run = vi
    .fn<() => Promise<void>>()
    .mockImplementationOnce(() => firstAttempt.promise)
    .mockImplementationOnce(() => secondAttempt.promise);

  act(() => {
    requestGeneratedExport({ filename: '订单核算.xlsx', rowCount: 5, run });
  });

  const dialog = getByRole(host, 'dialog', { name: '确认导出' });
  const exportBtn = getByRole(dialog, 'button', { name: '导出' }) as HTMLButtonElement;
  const cancelBtn = getByRole(dialog, 'button', { name: '取消' }) as HTMLButtonElement;

  act(() => exportBtn.click());
  expect(exportBtn.disabled).toBe(true);

  await act(async () => {
    firstAttempt.reject(new Error('工作表模块加载失败'));
    await firstAttempt.promise.catch(() => undefined);
  });

  expect(queryByRole(host, 'dialog', { name: '确认导出' })).not.toBeNull();
  const alert = getByRole(dialog, 'alert');
  expect(alert.classList.contains('mist-banner')).toBe(true);
  expect(alert.getAttribute('data-tone')).toBe('bad');
  expect(alert.textContent).toContain('导出未能开始，请重试');
  expect(alert.textContent).toContain('工作表模块加载失败');
  expect(exportBtn.disabled).toBe(false);
  expect(cancelBtn.disabled).toBe(false);

  // 重试并成功关闭
  act(() => exportBtn.click());
  expect(run).toHaveBeenCalledTimes(2);
  expect(queryByRole(dialog, 'alert')).toBeNull();
  expect(exportBtn.disabled).toBe(true);

  await act(async () => {
    secondAttempt.resolve();
    await secondAttempt.promise;
  });
  expect(queryByRole(host, 'dialog', { name: '确认导出' })).toBeNull();

  // 再次发起导出，失败后允许取消关闭
  const failOnly = vi.fn(() => Promise.reject(new Error('网络中断')));
  act(() => {
    requestGeneratedExport({ filename: '对账单.xlsx', rowCount: 3, run: failOnly });
  });
  const dialog2 = getByRole(host, 'dialog', { name: '确认导出' });
  await act(async () => {
    getByRole(dialog2, 'button', { name: '导出' }).click();
    await Promise.resolve();
  });
  expect(getByRole(dialog2, 'alert').textContent).toContain('网络中断');
  act(() => getByRole(dialog2, 'button', { name: '取消' }).click());
  expect(queryByRole(host, 'dialog', { name: '确认导出' })).toBeNull();
});

it('handles synchronous throws with bad Banner and prevents synchronous double execution', () => {
  renderHost();
  const syncFail = vi.fn(() => {
    throw new Error('磁盘写入失败');
  });
  act(() => {
    requestGeneratedExport({ filename: '报关清单.csv', rowCount: 2, run: syncFail });
  });

  const dialog = getByRole(host, 'dialog', { name: '确认导出' });
  act(() => getByRole(dialog, 'button', { name: '导出' }).click());

  const alert = getByRole(dialog, 'alert');
  expect(alert.classList.contains('mist-banner')).toBe(true);
  expect(alert.getAttribute('data-tone')).toBe('bad');
  expect(alert.textContent).toContain('导出未能开始，请重试');
  expect(alert.textContent).toContain('磁盘写入失败');

  // 同步成功场景：同一 tick 双击仅执行一次并同步关闭
  const syncOk = vi.fn();
  act(() => {
    requestGeneratedExport({ filename: '客户列表.csv', rowCount: 4, run: syncOk });
  });
  const dialog2 = getByRole(host, 'dialog', { name: '确认导出' });
  const btn2 = getByRole(dialog2, 'button', { name: '导出' }) as HTMLButtonElement;
  act(() => {
    btn2.click();
    btn2.click();
  });
  expect(syncOk).toHaveBeenCalledTimes(1);
  expect(queryByRole(host, 'dialog', { name: '确认导出' })).toBeNull();
});

it('does not update state after unmount or scope change while async export is in flight', async () => {
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  renderHost('company-a');

  // 1) scope 变化丢弃进行中的异步导出，迟到的 reject 不得重新写入错误或抛未处理拒绝
  const scopedTask = deferred<void>();
  act(() => {
    requestGeneratedExport({ filename: '切租户导出.xlsx', rowCount: 1, run: () => scopedTask.promise });
  });
  const dialog = getByRole(host, 'dialog', { name: '确认导出' });
  act(() => getByRole(dialog, 'button', { name: '导出' }).click());
  renderHost('company-b');
  expect(queryByRole(host, 'dialog', { name: '确认导出' })).toBeNull();
  await act(async () => {
    scopedTask.reject(new Error('late scope failure'));
    await scopedTask.promise.catch(() => undefined);
  });
  expect(queryByRole(host, 'dialog', { name: '确认导出' })).toBeNull();

  // 2) 组件卸载后迟到的 reject / resolve 不触发 setState 警告
  const unmountTask = deferred<void>();
  act(() => {
    requestGeneratedExport({ filename: '卸载导出.xlsx', rowCount: 1, run: () => unmountTask.promise });
  });
  const dialog2 = getByRole(host, 'dialog', { name: '确认导出' });
  act(() => getByRole(dialog2, 'button', { name: '导出' }).click());
  act(() => root.unmount());
  await act(async () => {
    unmountTask.reject(new Error('unmounted failure'));
    await unmountTask.promise.catch(() => undefined);
  });
  expect(errorSpy).not.toHaveBeenCalled();

  // Re-initialize root so afterEach unmount stays valid
  root = createRoot(host);
});
