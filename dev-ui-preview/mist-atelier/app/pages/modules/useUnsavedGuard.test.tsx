// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { useUnsavedGuard } from './useUnsavedGuard';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement, root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function GuardHarness({
  onNavigate,
  onBack,
  onSubmit,
}: {
  onNavigate: () => void;
  onBack: () => void;
  onSubmit?: (release: () => void, restore: () => void) => void;
}) {
  const nav = usePageNavigationController();
  const [dirty, setDirty] = React.useState(false);

  function Form() {
    const unsaved = useUnsavedGuard({ dirty });
    return (
      <div>
        <button type="button" onClick={() => setDirty(true)}>标记已修改</button>
        <button type="button" onClick={() => setDirty(false)}>标记干净</button>
        <button type="button" onClick={() => unsaved.guard(onBack)}>返回按钮</button>
        <button type="button" onClick={() => nav.attempt(onNavigate)}>站内导航</button>
        <button type="button" onClick={() => onSubmit?.(unsaved.release, unsaved.restore)}>提交表单</button>
        {unsaved.dialog}
      </div>
    );
  }

  return (
    <MistRoot>
      <PageNavigationGuardContext.Provider value={nav.register}>
        <Form />
      </PageNavigationGuardContext.Provider>
    </MistRoot>
  );
}

describe('useUnsavedGuard', () => {
  it('allows back, in-app navigation and beforeunload without dialog when clean', async () => {
    const onNavigate = vi.fn(), onBack = vi.fn();
    await act(async () => root.render(<GuardHarness onNavigate={onNavigate} onBack={onBack} />));

    await act(async () => getByRole(host, 'button', { name: '返回按钮' }).click());
    await act(async () => getByRole(host, 'button', { name: '站内导航' }).click());
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });

  it('intercepts in-app navigation, back button and beforeunload when dirty, and proceeds on discard', async () => {
    const onNavigate = vi.fn(), onBack = vi.fn();
    await act(async () => root.render(<GuardHarness onNavigate={onNavigate} onBack={onBack} />));
    await act(async () => getByRole(host, 'button', { name: '标记已修改' }).click());

    // beforeunload prevented while dirty
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    // In-app navigation blocked -> continue editing stays on page
    await act(async () => getByRole(host, 'button', { name: '站内导航' }).click());
    const dialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    expect(dialog.textContent).toContain('当前未保存的填写内容将会丢失');
    expect(onNavigate).not.toHaveBeenCalled();

    await act(async () => getByRole(dialog, 'button', { name: '继续编辑' }).click());
    expect(queryByRole(document.body, 'dialog')).toBeNull();
    expect(onNavigate).not.toHaveBeenCalled();

    // Back button blocked -> discard runs callback without double prompting
    await act(async () => getByRole(host, 'button', { name: '返回按钮' }).click());
    const dialog2 = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => getByRole(dialog2, 'button', { name: '放弃更改离开' }).click());
    expect(queryByRole(document.body, 'dialog')).toBeNull();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('releases synchronously before post-submit navigation and supports restore on failure', async () => {
    const onNavigate = vi.fn(), onBack = vi.fn();
    let mode: 'fail' | 'succeed' = 'fail';
    await act(async () =>
      root.render(
        <GuardHarness
          onNavigate={onNavigate}
          onBack={onBack}
          onSubmit={(release, restore) => {
            release();
            if (mode === 'fail') {
              restore();
            } else {
              onNavigate();
            }
          }}
        />,
      ),
    );
    await act(async () => getByRole(host, 'button', { name: '标记已修改' }).click());

    // Failure calls restore -> still guarded
    await act(async () => getByRole(host, 'button', { name: '提交表单' }).click());
    await act(async () => getByRole(host, 'button', { name: '站内导航' }).click());
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());

    // Success calls release -> subsequent navigation & beforeunload are not blocked
    mode = 'succeed';
    await act(async () => getByRole(host, 'button', { name: '提交表单' }).click());
    expect(onNavigate).toHaveBeenCalledTimes(1);
    await act(async () => getByRole(host, 'button', { name: '站内导航' }).click());
    expect(onNavigate).toHaveBeenCalledTimes(2);
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });
});
