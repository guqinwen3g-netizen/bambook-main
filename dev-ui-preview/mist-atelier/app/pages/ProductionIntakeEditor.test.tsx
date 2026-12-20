// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';

const store = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-prod', revision: 0 } as { id: string; revision?: number },
  saving: false,
  pending: null as any,
  pendingCreate: null as any,
  run: vi.fn(),
  recover: vi.fn(),
  uploadFile: vi.fn(),
}));
const auth = vi.hoisted(() => ({
  user: { id: 'merchandiser-1', displayName: '跟单' },
  sessionKey: 'prod-session-1',
  hasPermission: vi.fn(() => true),
}));

vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => store }));
vi.mock('../runtime/auth', () => ({ useMistSession: () => auth, useOptionalMistSession: () => auth }));

import { ProductionIntakeEditor } from './ProductionIntakeEditor';
import { Nav } from '../nav';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const state = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T00:00:00Z', actorName: '跟单' }, 'empty');
  state.orders.push({ id: 'o-p1', code: 'SO-P1', type: 'garment', customerId: 'c1', customer: 'Buyer', state: '已下单', due: '2026-12-30', currency: 'USD', amount: 1000, fileIds: [], createdAt: '2026-10-01T00:00:00Z' } as any);
  state.orderLines.push({ id: 'l-p1', orderId: 'o-p1', style: 'ST-1', name: '夹克', qty: 100, unit: '件', price: 10 } as any);
  state.productions.push({ id: 'prod-1', code: 'MO-1', orderId: 'o-p1', lineId: 'l-p1', factory: '常熟工厂', qty: 100, pct: 0, state: '进行中' } as any);
  store.state = state;
  store.workspace = { id: 'ws-prod', revision: 0 };
  store.saving = false;
  store.pending = null;
  store.pendingCreate = null;
  store.run.mockReset();
  store.recover.mockReset();
  auth.sessionKey = 'prod-session-1';
  auth.user = { id: 'merchandiser-1', displayName: '跟单' };
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function render(productionId = 'prod-1', onClose = vi.fn()) {
  act(() => root.render(
    <Nav.Provider value={{ route: { view: 'production' }, go: vi.fn(), back: vi.fn(), canBack: false } as any}>
      <MistRoot>
        <ToastProvider>
          <ProductionIntakeEditor productionId={productionId} initial={false} onClose={onClose} />
        </ToastProvider>
      </MistRoot>
    </Nav.Provider>,
  ));
  return onClose;
}

it('W146: locks opened expectedRevision (incl. 0), retries with original revision on failure, supports legacy mock without revision, and resets on scope switch', async () => {
  // 1. Capture revision 0, advance to 6 before submit, fail keeps form and retries with 0
  const onClose = render('prod-1');
  setValue(getByLabelText(host, '进度截至日') as HTMLInputElement, '2026-10-15');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  setValue(getByLabelText(host, '资料来源') as HTMLInputElement, '工厂邮件');
  setValue(getByLabelText(host, '事实依据') as HTMLTextAreaElement, '已完成裁剪 30 件');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());

  store.workspace = { id: 'ws-prod', revision: 6 };
  render('prod-1', onClose);
  store.run.mockRejectedValueOnce(new Error('版本冲突'));
  await act(async () => getByRole(host, 'button', { name: '保存实际进度' }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.production.observe', payload: expect.objectContaining({ productionId: 'prod-1' }) }),
    { expectedRevision: 0 },
  );
  expect(onClose).not.toHaveBeenCalled();

  store.run.mockResolvedValueOnce({ result: {}, revision: 1 });
  await act(async () => getByRole(host, 'button', { name: '保存实际进度' }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.production.observe' }),
    { expectedRevision: 0 },
  );
  expect(onClose).toHaveBeenCalledTimes(1);

  // 2. Scope switch resets form and captures new workspace revision (5), ignoring later advance to 9
  const onClose2 = vi.fn();
  store.workspace = { id: 'ws-prod-2', revision: 5 };
  auth.sessionKey = 'prod-session-2';
  render('prod-1', onClose2);
  setValue(getByLabelText(host, '进度截至日') as HTMLInputElement, '2026-10-16');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  setValue(getByLabelText(host, '资料来源') as HTMLInputElement, '微信截图');
  setValue(getByLabelText(host, '事实依据') as HTMLTextAreaElement, '缝制 50%');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  store.workspace = { id: 'ws-prod-2', revision: 9 };
  render('prod-1', onClose2);
  store.run.mockResolvedValueOnce({ result: {} });
  await act(async () => getByRole(host, 'button', { name: '保存实际进度' }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'fulfillment.production.observe' }),
    { expectedRevision: 5 },
  );
  expect(onClose2).toHaveBeenCalledTimes(1);

  // 3. Legacy workspace without revision keeps single-arg call
  const onClose3 = vi.fn();
  store.workspace = { id: 'ws-prod-legacy' };
  auth.sessionKey = 'prod-session-3';
  render('prod-1', onClose3);
  setValue(getByLabelText(host, '进度截至日') as HTMLInputElement, '2026-10-17');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  setValue(getByLabelText(host, '资料来源') as HTMLInputElement, '电话');
  setValue(getByLabelText(host, '事实依据') as HTMLTextAreaElement, '质检中');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  store.run.mockResolvedValueOnce({ result: {} });
  await act(async () => getByRole(host, 'button', { name: '保存实际进度' }).click());
  expect(store.run.mock.calls.at(-1)!.length).toBe(1);
});

it('W146 [B2]: keeps monotonic receipt revision on same-workspace productionId switch and advances/omits on repeated saves in same mount', async () => {
  store.state!.productions.push({ id: 'prod-2', code: 'MO-2', orderId: 'o-p1', lineId: 'l-p1', factory: '杭州工厂', qty: 80, pct: 0, state: '进行中' } as any);
  store.workspace = { id: 'ws-b2', revision: 10 };
  auth.sessionKey = 'prod-b2';
  const fillAndSave = async (prodId: string, source: string) => {
    const onClose = vi.fn();
    render(prodId, onClose);
    setValue(getByLabelText(host, '进度截至日') as HTMLInputElement, '2026-10-18');
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    setValue(getByLabelText(host, '资料来源') as HTMLInputElement, source);
    setValue(getByLabelText(host, '事实依据') as HTMLTextAreaElement, '已核对');
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    await act(async () => getByRole(host, 'button', { name: '保存实际进度' }).click());
    return onClose;
  };

  // Save #1 at rev=10, receipt advances to 11 while store.workspace.revision stays 10
  store.run.mockResolvedValueOnce({ result: {}, revision: 11 });
  const c1 = await fillAndSave('prod-1', '邮件1');
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ payload: expect.objectContaining({ productionId: 'prod-1' }) }),
    { expectedRevision: 10 },
  );
  expect(c1).toHaveBeenCalledTimes(1);

  // Switch productionId in SAME workspace (store.workspace.revision still stale at 10) -> MUST use 11, NOT regress to 10
  store.run.mockResolvedValueOnce({ result: {} });
  await act(async () => {
    render('prod-2', vi.fn());
  });
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  setValue(getByLabelText(host, '资料来源') as HTMLInputElement, '邮件2');
  setValue(getByLabelText(host, '事实依据') as HTMLTextAreaElement, '已核对2');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  await act(async () => getByRole(host, 'button', { name: '保存实际进度' }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ payload: expect.objectContaining({ productionId: 'prod-2' }) }),
    { expectedRevision: 11 },
  );

  // Previous save returned NO receipt revision -> 11 is consumed while workspace still <=11 -> next save in same mount MUST omit expectedRevision
  store.run.mockResolvedValueOnce({ result: {} });
  await act(async () => getByRole(host, 'button', { name: '保存实际进度' }).click());
  expect(store.run.mock.calls.at(-1)!.length).toBe(1);
});

it('W150: guards dirty values and fileIds across BackLink, cancel, in-app navigation, and beforeunload, and releases on submit', async () => {
  store.state!.files.push({ id: 'file-po-1', name: 'po.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'po.pdf', createdAt: '2026-10-01T00:00:00Z' } as any);
  store.state!.orders[0].fileIds = ['file-po-1'];
  store.workspace = { id: 'ws-w150', revision: 3 };
  auth.sessionKey = 'prod-w150';

  const onClose = vi.fn();
  const onLeaveRoute = vi.fn();
  let attemptNav!: (fn: () => void) => void;
  function Harness() {
    const nav = usePageNavigationController();
    attemptNav = nav.attempt;
    return (
      <PageNavigationGuardContext.Provider value={nav.register}>
        <Nav.Provider value={{ route: { view: 'production' }, go: vi.fn(), back: vi.fn(), canBack: false } as any}>
          <MistRoot>
            <ToastProvider>
              <ProductionIntakeEditor
                productionId="prod-1"
                initial={false}
                onClose={() => {
                  onClose();
                  nav.attempt(onLeaveRoute);
                }}
              />
            </ToastProvider>
          </MistRoot>
        </Nav.Provider>
      </PageNavigationGuardContext.Provider>
    );
  }
  await act(async () => root.render(<Harness />));

  // 1) Clean state exits directly via BackLink, cancel, and navigation
  await act(async () => getByRole(host, 'button', { name: '返回生产单' }).click());
  await act(async () => getByRole(host, 'button', { name: '取消' }).click());
  await act(async () => attemptNav(onLeaveRoute));
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(onLeaveRoute).toHaveBeenCalledTimes(3);
  expect(queryByRole(document.body, 'dialog')).toBeNull();

  // 2) Dirty via fileIds selection intercepts BackLink, cancel, nav, and beforeunload
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  const fileBox = getByLabelText(host, 'po.pdf') as HTMLInputElement;
  await act(async () => fileBox.click());
  expect(fileBox.checked).toBe(true);

  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);

  await act(async () => getByRole(host, 'button', { name: '返回生产单' }).click());
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(fileBox.checked).toBe(true);

  await act(async () => attemptNav(onLeaveRoute));
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());
  expect(onLeaveRoute).toHaveBeenCalledTimes(3);

  // Fill required source/evidence, fail submit -> guard remains active
  setValue(getByLabelText(host, '资料来源') as HTMLInputElement, '工厂来电');
  setValue(getByLabelText(host, '事实依据') as HTMLTextAreaElement, '已完成缝制 40 件');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  store.run.mockRejectedValueOnce(new Error('保存失败'));
  await act(async () => getByRole(host, 'button', { name: '保存实际进度' }).click());
  await act(async () => getByRole(host, 'button', { name: '取消' }).click());
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());

  // Successful submit releases guard synchronously so onClose + immediate route leave succeed
  store.run.mockResolvedValueOnce({ result: {}, revision: 4 });
  await act(async () => getByRole(host, 'button', { name: '保存实际进度' }).click());
  expect(onClose).toHaveBeenCalledTimes(3);
  expect(onLeaveRoute).toHaveBeenCalledTimes(4);
  expect(queryByRole(document.body, 'dialog')).toBeNull();
});

it('W150: DraftFiles upload triggers dirty guard and removing the uploaded file restores clean exit', async () => {
  store.workspace = { id: 'ws-w150-upload', revision: 1 };
  auth.sessionKey = 'prod-w150-upload';
  store.uploadFile.mockImplementation(async (file: File) => {
    const uploaded = { id: 'file-up-1', name: file.name, mimeType: file.type || 'text/plain', size: file.size || 1, storageKey: 'up-1', createdAt: '2026-10-01T00:00:00Z' };
    store.state = { ...store.state!, files: [...store.state!.files, uploaded] };
    return uploaded;
  });

  const onClose = render('prod-1');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect(fileInput).toBeTruthy();

  const file = new File(['proof'], 'receipt.txt', { type: 'text/plain' });
  await act(async () => {
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  expect(store.uploadFile).toHaveBeenCalledTimes(1);

  // Uploaded file makes form dirty
  const unloadDirty = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unloadDirty);
  expect(unloadDirty.defaultPrevented).toBe(true);
  await act(async () => getByRole(host, 'button', { name: '返回生产单' }).click());
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await act(async () => getByRole(document.body, 'button', { name: '继续编辑' }).click());
  expect(onClose).not.toHaveBeenCalled();

  // Removing uploaded file clears dirty -> exits cleanly without dialog
  await act(async () => getByRole(host, 'button', { name: '移除' }).click());
  const unloadClean = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unloadClean);
  expect(unloadClean.defaultPrevented).toBe(false);
  await act(async () => getByRole(host, 'button', { name: '返回生产单' }).click());
  expect(queryByRole(document.body, 'dialog')).toBeNull();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('W180-C: applies DraftFiles uploaded fileIds cleanly under React.StrictMode and still drops stale upload across A->B->A scope switch', async () => {
  store.state!.productions.push({ id: 'prod-b', code: 'MO-B', orderId: 'o-p1', lineId: 'l-p1', factory: '杭州工厂', qty: 60, pct: 0, state: '进行中' } as any);
  store.workspace = { id: 'ws-strict', revision: 2 };
  auth.sessionKey = 'prod-strict-session';
  const uploadedFile = { id: 'file-strict-1', name: 'strict-proof.txt', mimeType: 'text/plain', size: 5, storageKey: 'strict-1', createdAt: '2026-10-01T00:00:00Z' };
  store.uploadFile.mockReset();
  store.uploadFile.mockImplementationOnce(async () => {
    store.state = { ...store.state!, files: [...store.state!.files, uploadedFile] };
    return uploadedFile;
  });

  const onClose = vi.fn();
  const renderStrict = (productionId: string) => act(() => root.render(
    <React.StrictMode>
      <Nav.Provider value={{ route: { view: 'production' }, go: vi.fn(), back: vi.fn(), canBack: false } as any}>
        <MistRoot>
          <ToastProvider>
            <ProductionIntakeEditor productionId={productionId} initial={false} onClose={onClose} />
          </ToastProvider>
        </MistRoot>
      </Nav.Provider>
    </React.StrictMode>,
  ));

  // 1) Under StrictMode mount->unmount->remount, uploading a file applies fileIds and submits with them
  renderStrict('prod-1');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  setValue(getByLabelText(host, '资料来源') as HTMLInputElement, '工厂邮件');
  setValue(getByLabelText(host, '事实依据') as HTMLTextAreaElement, 'StrictMode 上传凭据');
  const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(['proof'], 'strict-proof.txt', { type: 'text/plain' });
  await act(async () => {
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  expect(store.uploadFile).toHaveBeenCalledTimes(1);
  // Uploaded file must be rendered in DraftFiles list (proving onChange was NOT dropped)
  expect(getByRole(host, 'button', { name: '移除' })).toBeTruthy();

  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  store.run.mockResolvedValueOnce({ result: {}, revision: 3 });
  await act(async () => getByRole(host, 'button', { name: '保存实际进度' }).click());
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: 'fulfillment.production.observe',
      payload: expect.objectContaining({ productionId: 'prod-1', fileIds: ['file-strict-1'] }),
    }),
    { expectedRevision: 2 },
  );
  expect(onClose).toHaveBeenCalledTimes(1);

  // 2) Switching A -> B -> A bumps epoch in useLayoutEffect, drops late upload from first A,
  //    and still applies a fresh upload on the second A (capturedRenderEpoch matches bumped epoch).
  store.run.mockReset();
  let resolveStale!: (v: any) => void;
  store.uploadFile.mockImplementationOnce(() => new Promise(resolve => { resolveStale = resolve; }));
  renderStrict('prod-b');
  renderStrict('prod-1');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  const fileInputA = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const staleFile = new File(['stale'], 'stale.txt', { type: 'text/plain' });
  await act(async () => {
    Object.defineProperty(fileInputA, 'files', { value: [staleFile], configurable: true });
    fileInputA.dispatchEvent(new Event('change', { bubbles: true }));
  });

  renderStrict('prod-b');
  renderStrict('prod-1');
  await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
  const staleUploaded = { id: 'file-stale-a', name: 'stale.txt', mimeType: 'text/plain', size: 5, storageKey: 'stale-a', createdAt: '2026-10-01T00:00:00Z' };
  store.state = { ...store.state!, files: [...store.state!.files, staleUploaded] };
  await act(async () => { resolveStale(staleUploaded); await Promise.resolve(); });
  // Stale upload from first A must NOT appear on second A
  expect(queryByRole(host, 'button', { name: '移除' })).toBeNull();

  const freshUploaded = { id: 'file-fresh-a2', name: 'fresh.txt', mimeType: 'text/plain', size: 5, storageKey: 'fresh-a2', createdAt: '2026-10-01T00:00:00Z' };
  store.uploadFile.mockImplementationOnce(async () => {
    store.state = { ...store.state!, files: [...store.state!.files, freshUploaded] };
    return freshUploaded;
  });
  const fileInputA2 = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const freshFile = new File(['fresh'], 'fresh.txt', { type: 'text/plain' });
  await act(async () => {
    Object.defineProperty(fileInputA2, 'files', { value: [freshFile], configurable: true });
    fileInputA2.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  expect(getByRole(host, 'button', { name: '移除' })).toBeTruthy();
  expect(host.textContent).toContain('fresh.txt');
  expect(host.textContent).not.toContain('stale.txt');
});
