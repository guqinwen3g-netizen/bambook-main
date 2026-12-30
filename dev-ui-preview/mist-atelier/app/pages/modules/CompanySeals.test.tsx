// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { createMistState } from '../../../../../server/src/shared/mistWorkspace';
import { usableSeals } from './CompanySeals';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const store = vi.hoisted(() => ({ workspaceId: 'ws', revision: undefined as number | undefined, state: null as any, loading: false, run: vi.fn(), uploadFile: vi.fn(), readFile: vi.fn() }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => ({ state: store.state, loading: store.loading, workspace: { id: store.workspaceId, revision: store.revision, ownerId: 'owner', access: { companyLibrary: true } }, run: store.run, uploadFile: store.uploadFile, readFile: store.readFile, saving: false, pending: null }) }));
vi.mock('../../runtime/auth', () => ({ useOptionalMistSession: () => ({ user: { id: 'owner', displayName: '陆衡' } }) }));
import { CompanySealsSection } from './CompanySeals';

let root: Root | undefined, host: HTMLDivElement;
const seal = { id: 'seal-1', name: '雾织贸易公章', kind: 'company', fileId: 'seal-file', userIds: ['u-li'], status: 'active', createdAt: '2026-11-01T00:00:00Z', createdBy: '陆衡', updatedAt: '2026-11-01T00:00:00Z' };
beforeEach(() => {
  const state = createMistState({ id: () => crypto.randomUUID(), now: '2026-11-05T00:00:00.000Z', actorName: 'test' }, 'empty') as any;
  state.members = [{ userId: 'u-li', name: '陈晓', addedBy: '', addedByName: '', addedAt: '' }, { userId: 'u-gu', name: '顾言', addedBy: '', addedByName: '', addedAt: '' }];
  state.files.push({ id: 'seal-file', name: '公章.png', mimeType: 'image/png', size: 10, storageKey: 'k', createdAt: '' });
  state.seals = [seal, { ...seal, id: 'seal-2', name: '旧合同章', kind: 'contract', status: 'disabled', userIds: ['u-gu'] }];
  state.sealUses = [{ id: 'use-1', sealId: 'seal-1', sealName: '雾织贸易公章', documentKind: 'CI', documentId: 'd', documentNumber: 'CI-2026-1110', fileId: 'f', actorId: 'u-li', actor: '陈晓', at: '2026-11-05T06:00:00Z', reason: 'CI 对外签发' }];
  store.workspaceId = 'ws'; store.state = state; store.loading = false; store.run.mockReset().mockResolvedValue({ result: {} }); store.readFile.mockReset().mockResolvedValue(new Blob(['x'], { type: 'image/png' }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); host.remove(); document.body.innerHTML = ''; });
const render = async (canManage: boolean) => act(async () => root!.render(<MistRoot><ToastProvider><CompanySealsSection canManage={canManage} /></ToastProvider></MistRoot>));
const click = async (el: Element) => act(async () => { (el as HTMLElement).click(); });
function mockImageUrls() {
  const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn(() => 'blob:seal-preview'); URL.revokeObjectURL = vi.fn();
  return () => { URL.createObjectURL = create; URL.revokeObjectURL = revoke; };
}

it('keeps each authorized seal user independently named inside its group',async()=>{
  const restore=mockImageUrls();try{await render(true);await click(getByRole(host,'button',{name:'编辑',exact:true}));const dialog=getByRole(document.body,'dialog',{name:'编辑印章'});expect(getByRole(dialog,'checkbox',{name:'陈晓',exact:true})).toBeTruthy();expect(getByRole(dialog,'checkbox',{name:'顾言',exact:true})).toBeTruthy();expect(store.run).not.toHaveBeenCalled();}finally{restore();}
});
it('hides the seal image replace action when editing an active seal and shows guidance',async()=>{
  const restore=mockImageUrls();try{await render(true);await click(getByRole(host,'button',{name:'编辑',exact:true}));const dialog=getByRole(document.body,'dialog',{name:'编辑印章'});expect(queryByRole(dialog,'button',{name:'更换',exact:true})).toBeNull();expect(dialog.textContent).toContain('更换印章图片请停用原章后新建');expect(store.run).not.toHaveBeenCalled();}finally{restore();}
});

it('waits for company loading to finish even when its file and reader identities stay the same', async () => {
  const restore = mockImageUrls(); store.state.seals = [seal]; store.loading = true;
  store.readFile.mockImplementation(async () => { if (store.loading) throw new Error('公司已切换，请在本公司重新操作'); return new Blob(['seal'], { type: 'image/png' }); });
  try {
    await render(true); expect(store.readFile).not.toHaveBeenCalled();
    store.loading = false; await render(true);
    expect(getByRole(host, 'img', { name: '印章图片' }).getAttribute('src')).toBe('blob:seal-preview'); expect(store.readFile).toHaveBeenCalledTimes(1);
  } finally { if (root) { await act(async () => root!.unmount()); root = undefined; } restore(); }
});

it('retries the same seal file after the company-bound reader becomes ready', async () => {
  const restore = mockImageUrls(), reader = store.readFile; store.state.seals = [seal];
  try {
    reader.mockRejectedValue(new Error('公司已切换，请在本公司重新操作')); await render(true);
    expect(queryByRole(host, 'img', { name: '印章图片' })).toBeNull();
    store.readFile = vi.fn().mockResolvedValue(new Blob(['seal'], { type: 'image/png' })); await render(true);
    expect(getByRole(host, 'img', { name: '印章图片' }).getAttribute('src')).toBe('blob:seal-preview'); expect(store.readFile).toHaveBeenCalledTimes(1);
  } finally { if (root) { await act(async () => root!.unmount()); root = undefined; } store.readFile = reader; restore(); }
});

it('removes a loaded seal preview when the image is no longer in the authorized file list', async () => {
  const restore = mockImageUrls(); store.state.seals = [seal];
  try {
    await render(true); expect(getByRole(host, 'img', { name: '印章图片' })).toBeTruthy();
    store.state = { ...store.state, files: [] }; await render(true);
    expect(queryByRole(host, 'img', { name: '印章图片' })).toBeNull(); expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:seal-preview');
  } finally { if (root) { await act(async () => root!.unmount()); root = undefined; } restore(); }
});

it('only active seals that list the user are usable', () => {
  expect(usableSeals(store.state, 'u-li').map(s => s.id)).toEqual(['seal-1']);
  expect(usableSeals(store.state, 'u-gu')).toEqual([]);
  expect(usableSeals(store.state, undefined)).toEqual([]);
});

it('members see seals and use records but no management actions', async () => {
  await render(false);
  expect(host.textContent).toContain('雾织贸易公章'); expect(host.textContent).toContain('CI-2026-1110'); expect(host.textContent).toContain('已停用');
  expect(queryByRole(host, 'button', { name: '登记印章' })).toBeNull(); expect(queryByRole(host, 'button', { name: '停用' })).toBeNull();
});

it('a maintainer registers a seal only with an image and at least one designated user', async () => {
  store.uploadFile.mockResolvedValue({ id: 'new-file', name: 'seal.png', mimeType: 'image/png', size: 10, storageKey: 'k', createdAt: '' });
  await render(true);
  await click(getByRole(host, 'button', { name: '登记印章' }));
  const dialog = getByRole(document.body, 'dialog');
  const name = getByRole(dialog, 'textbox', { name: '印章名称' }) as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, '合同专用章'); name.dispatchEvent(new Event('input', { bubbles: true })); });
  await click(getByRole(dialog, 'button', { name: '保存' }));
  expect(dialog.textContent).toContain('请上传印章图片'); expect(store.run).not.toHaveBeenCalled();
  const input = dialog.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'seal.png', { type: 'image/png' })] });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  await click(getByRole(dialog, 'button', { name: '保存' }));
  expect(dialog.textContent).toContain('请至少指定一名用印人');
  await click([...dialog.querySelectorAll('label.mist-check')].find(l => l.textContent === '陈晓')!.querySelector('input')!);
  await click(getByRole(dialog, 'button', { name: '保存' }));
  expect(store.run).toHaveBeenCalledWith({ type: 'seal.save', payload: { name: '合同专用章', kind: 'company', fileId: 'new-file', userIds: ['u-li'] } });
});

it('disabling a seal requires a reason', async () => {
  await render(true);
  await click(getByRole(host, 'button', { name: '停用' }));
  const dialog = getByRole(document.body, 'dialog');
  await click(getByRole(dialog, 'button', { name: '停用' }));
  expect(dialog.textContent).toContain('请填写停用原因'); expect(store.run).not.toHaveBeenCalled();
  const area = getByRole(dialog, 'textbox', { name: '停用原因' }) as HTMLTextAreaElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '印章遗失'); area.dispatchEvent(new Event('input', { bubbles: true })); });
  await click(getByRole(dialog, 'button', { name: '停用' }));
  expect(store.run).toHaveBeenCalledWith({ type: 'seal.disable', payload: { id: 'seal-1', reason: '印章遗失' } });
});

function archivedSealPdf(){
 const file={id:'f',name:'CI-2026-1110-sealed.pdf',mimeType:'application/pdf',size:20,storageKey:'old-stamped',createdAt:''};
 store.state.seals=[{...seal,fileId:undefined,status:'disabled'}];
 store.state.files=[file,{...file,id:'newer-file',name:'newer-generation.pdf'}];
 store.state.fulfillment.documents=[{id:'d',type:'CI',fileIds:['newer-file']}];
 store.readFile.mockResolvedValue(new Blob(['%PDF-1.4\n%%EOF'],{type:'application/pdf'}));
 return file;
}
it('opens the archived stamped file recorded by the use, and closes back to its ledger entry without a command',async()=>{
 const restore=mockImageUrls(),file=archivedSealPdf();
 try{await render(false);const entry=getByRole(host,'button',{name:'CI-2026-1110',exact:true});entry.focus();await click(entry);
  expect(store.readFile).toHaveBeenCalledWith(file, expect.objectContaining({ signal: expect.any(AbortSignal) }));expect(document.querySelector('[data-file-preview="f"]')).toBeTruthy();expect(store.readFile).not.toHaveBeenCalledWith(expect.objectContaining({id:'newer-file'}));
  await click(getByRole(document.body,'button',{name:'关闭',exact:true}));expect(document.querySelector('[data-file-preview]')).toBeNull();expect(document.activeElement).toBe(entry);expect(store.run).not.toHaveBeenCalled();
 }finally{restore();}
});
it.each(['hidden-reference','missing-file','image-not-pdf']as const)('keeps seal use metadata noninteractive for %s',async kind=>{
 archivedSealPdf();if(kind==='hidden-reference')delete store.state.sealUses[0].fileId;if(kind==='missing-file')store.state.files=[];if(kind==='image-not-pdf')store.state.files[0].mimeType='image/png';
 await render(false);expect(host.textContent).toContain('CI-2026-1110');expect(queryByRole(host,'button',{name:'CI-2026-1110',exact:true})).toBeNull();expect(store.readFile).not.toHaveBeenCalled();expect(store.run).not.toHaveBeenCalled();
});
it('closes the archived-file preview and removes its entry while company data is loading',async()=>{
 const restore=mockImageUrls();archivedSealPdf();
 try{await render(false);await click(getByRole(host,'button',{name:'CI-2026-1110',exact:true}));expect(document.querySelector('[data-file-preview="f"]')).toBeTruthy();
  store.loading=true;await render(false);expect(queryByRole(host,'button',{name:'CI-2026-1110',exact:true})).toBeNull();expect(document.querySelector('[data-file-preview]')).toBeNull();
  store.loading=false;await render(false);expect(getByRole(host,'button',{name:'CI-2026-1110',exact:true})).toBeTruthy();expect(document.querySelector('[data-file-preview]')).toBeNull();expect(store.run).not.toHaveBeenCalled();
 }finally{restore();}
});
it('exposes admin.seals-register anchor when canManage is true',async()=>{
 await render(true);
 expect(host.querySelector('[data-ai-guide="admin.seals-register"]')).toBeTruthy();
});

it('W82-Fix-B: guards seal save/disable against synchronous double-clicks and resets dialogs on workspace switch', async () => {
  const restore = mockImageUrls();
  try {
    let finishRun!: (v: unknown) => void;
    store.run.mockImplementation(() => new Promise(resolve => { finishRun = resolve; }));
    await render(true);

    // Double-click save
    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    const editDialog = getByRole(document.body, 'dialog', { name: '编辑印章' });
    const saveBtn = getByRole(editDialog, 'button', { name: '保存' });
    await act(async () => { saveBtn.click(); saveBtn.click(); });
    expect(store.run).toHaveBeenCalledTimes(1);

    // Switching workspace closes dialog and resets state
    store.workspaceId = 'ws-other';
    await render(true);
    expect(queryByRole(document.body, 'dialog')).toBeNull();
    await act(async () => { finishRun({ result: {} }); });

    // Double-click disable
    store.run.mockClear();
    store.run.mockImplementation(() => new Promise(resolve => { finishRun = resolve; }));
    await click(getByRole(host, 'button', { name: '停用', exact: true }));
    const disableDialog = getByRole(document.body, 'dialog', { name: '停用印章' });
    const area = getByRole(disableDialog, 'textbox', { name: '停用原因' }) as HTMLTextAreaElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '作废测试'); area.dispatchEvent(new Event('input', { bubbles: true })); });
    const confirmBtn = getByRole(disableDialog, 'button', { name: '停用' });
    await act(async () => { confirmBtn.click(); confirmBtn.click(); });
    expect(store.run).toHaveBeenCalledTimes(1);
    await act(async () => { finishRun({ result: {} }); });
  } finally {
    restore();
  }
});

it('W82-RT BLOCKER-2: isolates ws-a -> ws-b -> ws-a ABA so stale seal save cannot release new save lock or close new dialog', async () => {
  const restore = mockImageUrls();
  try {
    let finishOld!: (v: unknown) => void;
    let finishNew!: (v: unknown) => void;
    store.run
      .mockImplementationOnce(() => new Promise(r => { finishOld = r; }))
      .mockImplementationOnce(() => new Promise(r => { finishNew = r; }));
    await render(true);

    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    await click(getByRole(getByRole(document.body, 'dialog', { name: '编辑印章' }), 'button', { name: '保存' }));
    expect(store.run).toHaveBeenCalledTimes(1);

    // A -> B -> A
    store.workspaceId = 'ws-b';
    await render(true);
    store.workspaceId = 'ws';
    await render(true);

    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    const newDialog = getByRole(document.body, 'dialog', { name: '编辑印章' });
    const newSaveBtn = getByRole(newDialog, 'button', { name: '保存' });
    await act(async () => { newSaveBtn.click(); });
    expect(store.run).toHaveBeenCalledTimes(2);

    // Stale save finishes: must NOT close new dialog or unlock busyRef
    await act(async () => { finishOld({ result: {} }); });
    expect(getByRole(document.body, 'dialog', { name: '编辑印章' })).toBeTruthy();
    await act(async () => { newSaveBtn.click(); });
    expect(store.run).toHaveBeenCalledTimes(2);

    await act(async () => { finishNew({ result: {} }); });
    expect(queryByRole(document.body, 'dialog', { name: '编辑印章' })).toBeNull();
  } finally {
    restore();
  }
});

it('W92-S6: blocks oversized PNG upload before uploadFile, keeps replace when registering, and hides raw IDs for removed users', async () => {
  const restore = mockImageUrls();
  try {
    store.uploadFile.mockClear();
    store.state.seals = [{ ...seal, userIds: ['u-li', 'removed-secret-id', 'u-former'] }];
    store.state.memberGroups = [{ userId: 'u-former', name: '离职张三', groups: [] }];
    await render(true);
    expect(host.textContent).not.toContain('removed-secret-id');
    expect(host.textContent).toContain('已移除成员');
    expect(host.textContent).toContain('离职张三（已移除）');

    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    const editDialog = getByRole(document.body, 'dialog', { name: '编辑印章' });
    expect(editDialog.textContent).not.toContain('removed-secret-id');
    expect(getByRole(editDialog, 'checkbox', { name: '已移除成员' })).toBeTruthy();
    expect(getByRole(editDialog, 'checkbox', { name: '离职张三（已移除）' })).toBeTruthy();
    await click(getByRole(editDialog, 'button', { name: '取消' }));

    await click(getByRole(host, 'button', { name: '登记印章' }));
    const createDialog = getByRole(document.body, 'dialog', { name: '登记印章' });
    const input = createDialog.querySelector('input[type=file]') as HTMLInputElement;
    const hugePng = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { configurable: true, value: [hugePng] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(store.uploadFile).not.toHaveBeenCalled();
    expect(createDialog.textContent).toContain('不超过 2 MB');

    store.uploadFile.mockResolvedValueOnce({ id: 'draft-file', name: 'small.png', mimeType: 'image/png', size: 10, storageKey: 'k', createdAt: '' });
    const smallPng = new File(['ok'], 'small.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { configurable: true, value: [smallPng] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(getByRole(createDialog, 'button', { name: '更换', exact: true })).toBeTruthy();
  } finally {
    restore();
  }
});

it('W148: locks expectedRevision on open for seal.save and seal.disable across background bumps, retries, 0 boundary, consumed/anti-regression, and scope switch', async () => {
  const restore = mockImageUrls();
  try {
    store.revision = 5;
    store.run.mockReset();
    store.run.mockRejectedValueOnce(new Error('网络抖动'));
    await render(true);

    // Edit dialog captures rev 5 at open; background bump to 6 still sends 5
    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    store.revision = 6;
    await render(true);
    let dialog = getByRole(document.body, 'dialog', { name: '编辑印章' });
    await click(getByRole(dialog, 'button', { name: '保存' }));
    expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'seal.save' }), { expectedRevision: 5 });
    // Failure keeps dialog open and retries with the same rev 5
    expect(getByRole(document.body, 'dialog', { name: '编辑印章' })).toBeTruthy();
    store.run.mockResolvedValueOnce({ result: {} }); // no receipt.revision -> consumes 5
    await click(getByRole(dialog, 'button', { name: '保存' }));
    expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'seal.save' }), { expectedRevision: 5 });
    expect(queryByRole(document.body, 'dialog', { name: '编辑印章' })).toBeNull();

    // Prop still 5 -> consumed 5 blocks reuse (single-arg call)
    store.revision = 5;
    await render(true);
    await click(getByRole(host, 'button', { name: '停用', exact: true }));
    dialog = getByRole(document.body, 'dialog', { name: '停用印章' });
    const reasonEl = getByRole(dialog, 'textbox', { name: '停用原因' }) as HTMLTextAreaElement;
    act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reasonEl, '测试停用'); reasonEl.dispatchEvent(new Event('input', { bubbles: true })); });
    store.run.mockResolvedValueOnce({ revision: 8 });
    await click(getByRole(dialog, 'button', { name: '停用' }));
    expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'seal.disable' }));
    expect(store.run.mock.calls.at(-1)).toHaveLength(1);

    // Receipt revision 8 holds monotonically against prop regression to 6
    store.revision = 6;
    await render(true);
    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    dialog = getByRole(document.body, 'dialog', { name: '编辑印章' });
    store.run.mockResolvedValueOnce({ result: {} });
    await click(getByRole(dialog, 'button', { name: '保存' }));
    expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'seal.save' }), { expectedRevision: 8 });

    // Scope switch resets locks and closes dialog; revision 0 is valid
    store.workspaceId = 'ws-b';
    store.revision = 0;
    await render(true);
    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    dialog = getByRole(document.body, 'dialog', { name: '编辑印章' });
    store.run.mockResolvedValueOnce({ result: {} });
    await click(getByRole(dialog, 'button', { name: '保存' }));
    expect(store.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'seal.save' }), { expectedRevision: 0 });

    // 0 consumed -> single-arg until strictly > 0
    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    dialog = getByRole(document.body, 'dialog', { name: '编辑印章' });
    store.run.mockResolvedValueOnce({ result: {} });
    await click(getByRole(dialog, 'button', { name: '保存' }));
    expect(store.run.mock.calls.at(-1)).toHaveLength(1);

    // Switch ws-b -> ws-c closes open dialog and clears lock
    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    expect(getByRole(document.body, 'dialog', { name: '编辑印章' })).toBeTruthy();
    store.workspaceId = 'ws-c';
    store.revision = undefined;
    await render(true);
    expect(queryByRole(document.body, 'dialog', { name: '编辑印章' })).toBeNull();
    // Legacy mock without revision -> single-arg call
    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    dialog = getByRole(document.body, 'dialog', { name: '编辑印章' });
    store.run.mockResolvedValueOnce({ result: {} });
    await click(getByRole(dialog, 'button', { name: '保存' }));
    expect(store.run.mock.calls.at(-1)).toHaveLength(1);

    // NIT-2 / BP1-01: uploadFile inside open register dialog advances expectedRevision by exact self-upload step (4 -> 5),
    // while still keeping open-time expectedRevision when a concurrent external write also bumped revision (4 -> 6).
    store.workspaceId = 'ws-upload';
    store.revision = 4;
    await render(true);
    await click(getByRole(host, 'button', { name: '登记印章' }));
    dialog = getByRole(document.body, 'dialog', { name: '登记印章' });
    const nameInput = getByRole(dialog, 'textbox', { name: '印章名称' }) as HTMLInputElement;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, '合同章'); nameInput.dispatchEvent(new Event('input', { bubbles: true })); });
    store.uploadFile.mockResolvedValueOnce({ id: 'png-up-1', name: 'seal.png', mimeType: 'image/png', size: 10, storageKey: 'k', createdAt: '' });
    const fileInput = dialog.querySelector('input[type=file]') as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [new File(['png'], 'seal.png', { type: 'image/png' })] });
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
    await click(getByRole(dialog, 'checkbox', { name: '陈晓' }));
    store.revision = 5;
    await render(true);
    store.run.mockResolvedValueOnce({ result: {} });
    await click(getByRole(dialog, 'button', { name: '保存' }));
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'seal.save', payload: expect.objectContaining({ name: '合同章', fileId: 'png-up-1' }) }),
      { expectedRevision: 5 },
    );

    // Concurrent external bump alongside self-upload (base 6 + 1 upload != live 8) keeps base expectedRevision: 6
    store.revision = 6;
    await render(true);
    await click(getByRole(host, 'button', { name: '登记印章' }));
    dialog = getByRole(document.body, 'dialog', { name: '登记印章' });
    const nameInput2 = getByRole(dialog, 'textbox', { name: '印章名称' }) as HTMLInputElement;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput2, '财务章'); nameInput2.dispatchEvent(new Event('input', { bubbles: true })); });
    store.uploadFile.mockResolvedValueOnce({ id: 'png-up-2', name: 'seal2.png', mimeType: 'image/png', size: 10, storageKey: 'k2', createdAt: '' });
    const fileInput2 = dialog.querySelector('input[type=file]') as HTMLInputElement;
    Object.defineProperty(fileInput2, 'files', { configurable: true, value: [new File(['png'], 'seal2.png', { type: 'image/png' })] });
    await act(async () => { fileInput2.dispatchEvent(new Event('change', { bubbles: true })); });
    await click(getByRole(dialog, 'checkbox', { name: '陈晓' }));
    store.revision = 8;
    await render(true);
    store.run.mockResolvedValueOnce({ result: {} });
    await click(getByRole(dialog, 'button', { name: '保存' }));
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'seal.save', payload: expect.objectContaining({ name: '财务章', fileId: 'png-up-2' }) }),
      { expectedRevision: 6 },
    );
  } finally {
    store.revision = undefined;
    store.workspaceId = 'ws';
    restore();
  }
});

it('W152: CompanySealsSection guards dirty register/edit and disable dialogs, keeps clean close smooth, retains on failure, and re-arms after save/disable', async () => {
  const restore = mockImageUrls();
  const navSpy = vi.fn();
  function Guarded() {
    const controller = usePageNavigationController();
    return (
      <MistRoot>
        <ToastProvider>
          <PageNavigationGuardContext.Provider value={controller.register}>
            <button onClick={() => controller.attempt(() => navSpy('leave'))}>离开测试</button>
            <CompanySealsSection canManage />
          </PageNavigationGuardContext.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  const draw = () => act(async () => root!.render(<Guarded />));
  try {
    await draw();

    // 1) Clean edit dialog closes smoothly without confirmation
    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    await click(getByRole(getByRole(document.body, 'dialog', { name: '编辑印章' }), 'button', { name: '取消' }));
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    // 2) Dirty edit -> revert to baseline -> closes smoothly
    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    const editDialog1 = getByRole(document.body, 'dialog', { name: '编辑印章' });
    const nameInput1 = getByRole(editDialog1, 'textbox', { name: '印章名称' }) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput1, '临时章名');
      nameInput1.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput1, seal.name);
      nameInput1.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(getByRole(editDialog1, 'button', { name: '取消' }));
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    // 3) Dirty edit -> cancel / Escape intercepted, Escape on confirm only closes confirm, failure keeps guard, save releases
    await click(getByRole(host, 'button', { name: '编辑', exact: true }));
    const editDialog2 = getByRole(document.body, 'dialog', { name: '编辑印章' });
    const nameInput2 = getByRole(editDialog2, 'textbox', { name: '印章名称' }) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput2, '修改后公章');
      nameInput2.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect(getByRole(document.body, 'dialog', { name: '编辑印章' })).toBeTruthy();
    expect(nameInput2.value).toBe('修改后公章');

    store.run.mockRejectedValueOnce(new Error('保存印章失败'));
    await click(getByRole(editDialog2, 'button', { name: '保存' }));
    await click(getByRole(editDialog2, 'button', { name: '取消' }));
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await click(getByRole(document.body, 'button', { name: '继续编辑' }));

    store.run.mockResolvedValueOnce({ result: {} });
    await click(getByRole(editDialog2, 'button', { name: '保存' }));
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    // 4) Reopen disable dialog -> clean close, dirty intercept, failure retains, discard closes
    await click(getByRole(host, 'button', { name: '停用', exact: true }));
    await click(getByRole(getByRole(document.body, 'dialog', { name: '停用印章' }), 'button', { name: '取消' }));
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    await click(getByRole(host, 'button', { name: '停用', exact: true }));
    const disableDialog = getByRole(document.body, 'dialog', { name: '停用印章' });
    const reasonEl = getByRole(disableDialog, 'textbox', { name: '停用原因' }) as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reasonEl, '印章磨损更换');
      reasonEl.dispatchEvent(new Event('input', { bubbles: true }));
    });
    store.run.mockRejectedValueOnce(new Error('停用失败'));
    await click(getByRole(disableDialog, 'button', { name: '停用' }));
    await click(getByRole(disableDialog, 'button', { name: '取消' }));
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await click(getByRole(document.body, 'button', { name: '放弃更改离开' }));
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    // 5) Scope switch releases dirty register guard
    await click(getByRole(host, 'button', { name: '登记印章' }));
    const createDialog = getByRole(document.body, 'dialog', { name: '登记印章' });
    const createName = getByRole(createDialog, 'textbox', { name: '印章名称' }) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(createName, '未完成新章');
      createName.dispatchEvent(new Event('input', { bubbles: true }));
    });
    store.workspaceId = 'ws-guard-b';
    await draw();
    expect(queryByRole(document.body, 'dialog')).toBeNull();
    await click(getByRole(host, 'button', { name: '离开测试' }));
    expect(navSpy).toHaveBeenCalledTimes(1);

    // 6) Active file upload without text changes guards navigation and beforeunload
    let finishUpload!: (v: unknown) => void;
    store.uploadFile.mockImplementationOnce(() => new Promise(res => { finishUpload = res; }));
    await click(getByRole(host, 'button', { name: '登记印章' }));
    const upDialog = getByRole(document.body, 'dialog', { name: '登记印章' });
    const upInput = upDialog.querySelector('input[type=file]') as HTMLInputElement;
    Object.defineProperty(upInput, 'files', { configurable: true, value: [new File(['png'], 'uploading.png', { type: 'image/png' })] });
    await act(async () => { upInput.dispatchEvent(new Event('change', { bubbles: true })); });
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);
    await click(getByRole(host, 'button', { name: '离开测试' }));
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await click(getByRole(document.body, 'button', { name: '继续编辑' }));
    await act(async () => { finishUpload({ id: 'uploaded-seal-png', name: 'uploading.png', mimeType: 'image/png', size: 10, storageKey: 'k', createdAt: '' }); });
  } finally {
    store.workspaceId = 'ws';
    restore();
  }
});
