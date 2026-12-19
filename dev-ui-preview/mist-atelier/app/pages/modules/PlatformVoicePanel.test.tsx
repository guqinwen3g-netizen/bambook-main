// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
vi.mock('../../../../../services/apiService', () => ({ apiService: { getAuthHeaders: () => ({}) } }));
import { PlatformVoicePanel } from './PlatformVoicePanel';
let root: Root, host: HTMLDivElement;
const fetcher = vi.fn();
const view = { revision: 1, enabled: true, hasKey: true, configured: true, voice: 'zh_female_qingchezizi_uranus_bigtts', speed: 0, loudness: 0 };
const response = (value: unknown) => ({ ok: true, json: async () => value });
const flush = async () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const paint = (key = 'A') => act(() => root.render(<MistRoot><ToastProvider><PlatformVoicePanel sessionKey={key} /></ToastProvider></MistRoot>));
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; fetcher.mockReset(); vi.stubGlobal('fetch', fetcher); fetcher.mockResolvedValue(response(view));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
it('keeps the stored key out of the page and preserves it on an ordinary settings save', async () => {
  paint(); await flush(); expect((getByLabelText(host, '实时语音 API Key') as HTMLInputElement).value).toBe('');
  act(() => getByRole(host, 'button', { name: '保存', exact: true }).click()); await flush();
  const post = fetcher.mock.calls.find(([, init]) => init?.method === 'PUT')!;
  expect(JSON.parse(post[1].body)).toMatchObject({ revision: 1, enabled: true }); expect(JSON.parse(post[1].body)).not.toHaveProperty('apiKey');
});
it('removes the connection only after the explicit dialog action and disables speech with key removal', async () => {
  paint(); await flush(); act(() => getByRole(host, 'button', { name: '移除连接', exact: true }).click()); await flush();
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  const dialog = getByRole(document.body, 'dialog', { name: '移除语音连接？' });
  act(() => getByRole(dialog, 'button', { name: '移除', exact: true }).click()); await flush();
  const post = fetcher.mock.calls.find(([, init]) => init?.method === 'PUT')!;
  expect(JSON.parse(post[1].body)).toMatchObject({ enabled: false, clearKey: true });
});
it('ignores a previous account’s late response after the signed-in session changes', async () => {
  let finish!: (value: unknown) => void; fetcher.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  paint(); paint('B'); await flush();
  finish(response({ ...view, voice: 'previous-account-voice' })); await flush();
  expect((getByLabelText(host, '音色 ID') as HTMLInputElement).value).toBe(view.voice);
});
it('omits whitespace-only apiKey and trims non-empty apiKey on save (S7)', async () => {
  paint(); await flush();
  const keyInput = getByLabelText(host, '实时语音 API Key') as HTMLInputElement;
  const setInput = (value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(keyInput, value); keyInput.dispatchEvent(new Event('input', { bubbles: true })); });
  };
  setInput('   ');
  act(() => getByRole(host, 'button', { name: '保存', exact: true }).click()); await flush();
  let put = fetcher.mock.calls.find(([, init]) => init?.method === 'PUT')!;
  expect(JSON.parse(put[1].body)).not.toHaveProperty('apiKey');

  fetcher.mockClear();
  setInput('  trimmed-secret-key  ');
  act(() => getByRole(host, 'button', { name: '保存', exact: true }).click()); await flush();
  put = fetcher.mock.calls.find(([, init]) => init?.method === 'PUT')!;
  expect(JSON.parse(put[1].body)).toMatchObject({ apiKey: 'trimmed-secret-key' });
});
it('prevents stale GET from overwriting a newer saved revision and deduplicates double-click saves (S7)', async () => {
  let finishRefresh!: (value: unknown) => void;
  let finishSave!: (value: unknown) => void;
  paint(); await flush();
  fetcher.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
  act(() => getByRole(host, 'button', { name: '刷新', exact: true }).click());
  fetcher.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
  const saveBtn = getByRole(host, 'button', { name: '保存', exact: true });
  act(() => { saveBtn.click(); saveBtn.click(); });
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  finishSave(response({ ...view, revision: 2, voice: 'new_voice_v2' })); await flush();
  finishRefresh(response({ ...view, revision: 1, voice: 'stale_voice_v1' })); await flush();
  expect((getByLabelText(host, '音色 ID') as HTMLInputElement).value).toBe('new_voice_v2');
});
it('guards unsaved edits when refreshing (S7 NICE)', async () => {
  paint(); await flush();
  const voiceInput = getByLabelText(host, '音色 ID') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(voiceInput, 'edited_voice'); voiceInput.dispatchEvent(new Event('input', { bubbles: true })); });
  fetcher.mockClear();
  act(() => getByRole(host, 'button', { name: '刷新', exact: true }).click()); await flush();
  expect(fetcher).not.toHaveBeenCalled();
  const dialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
  act(() => getByRole(dialog, 'button', { name: '继续编辑', exact: true }).click()); await flush();
  expect(voiceInput.value).toBe('edited_voice');
});
it('keeps unsaved guard active after saving with no changes (R2)', async () => {
  paint(); await flush();
  // Save without modifying anything -> previously left suppressedRef stuck at true
  act(() => getByRole(host, 'button', { name: '保存', exact: true }).click()); await flush();
  const voiceInput = getByLabelText(host, '音色 ID') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(voiceInput, 'after_clean_save_edit'); voiceInput.dispatchEvent(new Event('input', { bubbles: true })); });
  fetcher.mockClear();
  act(() => getByRole(host, 'button', { name: '刷新', exact: true }).click()); await flush();
  expect(fetcher).not.toHaveBeenCalled();
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
});
