import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createPlatformVoiceStore } from './platformVoice';
let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'bambook-voice-config-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const input = { revision: 0, enabled: true, voice: 'zh_female_qingchezizi_uranus_bigtts', speed: 0, loudness: 0, apiKey: 'test-only-private-voice-key' };
it('stores the key privately, returns only configuration status and survives a new process/store instance', async () => {
  const store = createPlatformVoiceStore({ dir, env: {} });
  const saved = store.save(input);
  expect(saved).toMatchObject({ revision: 1, enabled: true, configured: true, hasKey: true });
  expect(JSON.stringify(saved)).not.toContain(input.apiKey);
  expect(createPlatformVoiceStore({ dir, env: {} }).runtime()?.apiKey).toBe(input.apiKey);
  expect((await stat(path.join(dir, 'platform-voice.json'))).mode & 0o777).toBe(0o600);
  expect((await stat(dir)).mode & 0o777).toBe(0o700);
  expect(JSON.parse(await readFile(path.join(dir, 'platform-voice.json'), 'utf8')).revision).toBe(1);
});
it('rejects a stale save and preserves the current key when the administrator leaves it blank', () => {
  const store = createPlatformVoiceStore({ dir, env: {} }); store.save(input);
  expect(() => store.save(input)).toThrow('语音配置已变化');
  store.save({ ...input, revision: 1, apiKey: '', speed: 10 });
  expect(store.runtime()).toMatchObject({ apiKey: input.apiKey, speed: 10 });
});
it('disables and removes the connection without silently reviving the environment fallback', () => {
  const store = createPlatformVoiceStore({ dir, env: { BAMBOOK_VOICE_API_KEY: 'environment-private-key' } });
  expect(store.view()).toMatchObject({ configured: true, revision: 0 });
  store.save({ ...input, enabled: false, clearKey: true, apiKey: undefined });
  expect(store.runtime()).toBeNull(); expect(store.view()).toMatchObject({ configured: false, hasKey: false });
  expect(() => store.save({ ...input, revision: 1, apiKey: '' })).toThrow('请先填写');
});
it('fails closed on a damaged configuration and rejects invalid header/control values', async () => {
  const store = createPlatformVoiceStore({ dir, env: { BAMBOOK_VOICE_API_KEY: 'environment-private-key' } });
  expect(() => store.save({ ...input, apiKey: 'x\r\ny' })).toThrow('请核对');
  expect(() => store.save({ ...input, loudness: 101 })).toThrow('请核对');
  expect(() => store.save({ ...input, endpoint: 'http://internal.invalid' })).toThrow('字段无效');
  await writeFile(path.join(dir, 'platform-voice.json'), 'broken');
  expect(store.runtime()).toBeNull(); expect(() => store.view()).toThrow('无法读取');
});
it('keeps the old runtime during audit and restores it if durable audit fails', async () => {
  const store = createPlatformVoiceStore({ dir, env: {} }); store.save(input);
  await expect(store.update({ ...input, revision: 1, apiKey: 'rotated-private-key' }, async next => {
    expect(next.revision).toBe(2); expect(store.runtime()?.apiKey).toBe(input.apiKey); expect(store.view().revision).toBe(1);
    throw new Error('audit unavailable');
  })).rejects.toThrow('audit unavailable');
  expect(store.runtime()?.apiKey).toBe(input.apiKey); expect(store.view().revision).toBe(1);
  expect(createPlatformVoiceStore({ dir, env: {} }).runtime()?.apiKey).toBe(input.apiKey);
});
it('removes the newly written file on first-time audit failure and does not mask the audit error if unlink fails (S2)', async () => {
  const store = createPlatformVoiceStore({ dir, env: {} });
  const file = path.join(dir, 'platform-voice.json');
  await expect(store.update(input, async () => { throw new Error('first audit failed'); })).rejects.toThrow('first audit failed');
  expect(fs.existsSync(file)).toBe(false);
  expect(store.view().revision).toBe(0);

  const realUnlink = fs.unlinkSync;
  const unlinkSpy = vi.spyOn(fs, 'unlinkSync').mockImplementation((target) => {
    if (String(target) === file) throw new Error('unlink permission denied');
    return realUnlink(target);
  });
  try {
    await expect(store.update(input, async () => { throw new Error('primary audit error'); })).rejects.toThrow('primary audit error');
  } finally {
    unlinkSpy.mockRestore();
  }
});
it('fails closed with 409 when another process holds the private file lock (S2)', async () => {
  const store = createPlatformVoiceStore({ dir, env: {} });
  const lockFile = path.join(dir, 'platform-voice.json.lock');
  await writeFile(lockFile, `99999:other-token:${Date.now()}`);
  try {
    expect(() => store.save(input)).toThrow('正在更新');
    await expect(store.update(input, async () => {})).rejects.toThrow('正在更新');
  } finally {
    await rm(lockFile, { force: true });
  }
});
it('skips rollback if another writer updated revision during audit and serializes across store instances (R2)', async () => {
  const storeA = createPlatformVoiceStore({ dir, env: {} });
  const storeB = createPlatformVoiceStore({ dir, env: {} });
  storeA.save(input); // revision 1
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await expect(storeA.update({ ...input, revision: 1, voice: 'v2_pending' }, async () => {
      // Simulate another process committing revision 3 before audit throws
      storeB.save({ ...input, revision: 2, voice: 'v3_committed', apiKey: 'newer-key-v3' });
      throw new Error('audit failed after external update');
    })).rejects.toThrow('audit failed after external update');
  } finally {
    warnSpy.mockRestore();
  }
  expect(storeB.view()).toMatchObject({ revision: 3, voice: 'v3_committed' });
  expect(storeB.runtime()?.apiKey).toBe('newer-key-v3');

  // Module-level queue serializes concurrent update() across storeA and storeB on same dir
  const order: string[] = [];
  const p1 = storeA.update({ ...input, revision: 3, voice: 'v4_from_a' }, async () => {
    order.push('a-start');
    await new Promise(resolve => setTimeout(resolve, 20));
    order.push('a-end');
  });
  const p2 = storeB.update({ ...input, revision: 4, voice: 'v5_from_b' }, async () => {
    order.push('b-start');
    order.push('b-end');
  });
  await Promise.all([p1, p2]);
  expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end']);
  expect(storeA.view()).toMatchObject({ revision: 5, voice: 'v5_from_b' });
});
