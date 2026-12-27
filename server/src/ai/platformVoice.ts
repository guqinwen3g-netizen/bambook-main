/** Platform-owned speech connection. Provider secrets are write-only to callers. */
import path from 'node:path';
import { voiceConfig, type VoiceConfig } from '../mist/voice/protocol';
import { MistApiError } from '../mist/errors';
import { withPrivateFileLock } from './ioHelpers';
import {
  isEncryptedEnvelopeCandidate,
  openAiEnvelope,
  parseAiCredentialKey,
  readFileNoFollow,
  sealAiPayload,
  unlinkSafeNoFollow,
  writeAtomicNoFollow,
} from './credentialStorage';

const VOICE_CREDENTIAL_AAD = Buffer.from('ai-platform-voice:v1', 'utf8');

type Stored = { schema: 1; revision: number; enabled: boolean; apiKey: string; voice: string; speed: number; loudness: number };
export type PlatformVoiceView = { revision: number; enabled: boolean; hasKey: boolean; configured: boolean; voice: string; speed: number; loudness: number };
const fileQueues = new Map<string, Promise<void>>();
export function createPlatformVoiceStore(options: { dir?: string; env?: NodeJS.ProcessEnv } = {}) {
  const env = options.env ?? process.env;
  const dir = options.dir ?? (env.BAMBOOK_AI_SUBSCRIPTION_DIR?.trim() || path.resolve(__dirname, '../../private/ai-subscriptions'));
  const file = path.join(dir, 'platform-voice.json');
  const queueKey = path.resolve(file);
  let pending: Stored | null | undefined;
  const withWriteLock = <T>(fn: () => T): T =>
    withPrivateFileLock(file, fn, () => new MistApiError('VOICE_CONFIG_BUSY', '实时语音配置正在更新，请稍后重试', 409));
  const read = (): Stored | null => {
    let raw: string;
    try { raw = readFileNoFollow(file); }
    catch (e: any) { if (e?.code === 'ENOENT') return null; throw new MistApiError('VOICE_CONFIG_UNAVAILABLE', '实时语音配置无法读取，请检查服务器配置', 503); }
    let parsed: unknown;
    try { parsed = JSON.parse(raw); }
    catch { throw new MistApiError('VOICE_CONFIG_UNAVAILABLE', '实时语音配置无法读取，请检查服务器配置', 503); }
    let data: any = parsed;
    if (isEncryptedEnvelopeCandidate(parsed)) {
      try {
        const key = parseAiCredentialKey(env.MIST_AI_CREDENTIAL_KEY);
        data = JSON.parse(openAiEnvelope(parsed, key, VOICE_CREDENTIAL_AAD));
      } catch {
        throw new MistApiError('VOICE_CONFIG_UNAVAILABLE', '实时语音配置无法读取，请检查服务器配置', 503);
      }
    }
    if (data?.schema !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 1 || typeof data.enabled !== 'boolean' || typeof data.apiKey !== 'string' || !/^[\x21-\x7e]{0,1024}$/.test(data.apiKey) || !/^[a-zA-Z0-9_-]{1,100}$/.test(data.voice) || ![data.speed, data.loudness].every((n: unknown) => Number.isInteger(n) && Number(n) >= -50 && Number(n) <= 100)) throw new MistApiError('VOICE_CONFIG_UNAVAILABLE', '实时语音配置无法读取，请检查服务器配置', 503);
    return data;
  };
  const config = (stored: Stored | null) => stored ? stored.enabled && stored.apiKey ? { apiKey: stored.apiKey, voice: stored.voice, speed: stored.speed, loudness: stored.loudness } : null : voiceConfig(env);
  const view = (stored: Stored | null): PlatformVoiceView => {
    const fallback = voiceConfig(env), active = config(stored);
    return { revision: stored?.revision ?? 0, enabled: stored?.enabled ?? !!fallback, hasKey: !!(stored ? stored.apiKey : fallback?.apiKey), configured: !!active, voice: stored?.voice ?? fallback?.voice ?? 'zh_female_qingchezizi_uranus_bigtts', speed: stored?.speed ?? fallback?.speed ?? 0, loudness: stored?.loudness ?? fallback?.loudness ?? 0 };
  };
  const write = (next: Stored) => {
    const key = parseAiCredentialKey(env.MIST_AI_CREDENTIAL_KEY);
    const serialized = JSON.stringify(next);
    const payload = key ? sealAiPayload(serialized, key, VOICE_CREDENTIAL_AAD) : serialized;
    writeAtomicNoFollow(dir, file, payload);
  };
  const saveUnlocked = (input: Record<string, unknown>, old: Stored | null) => {
    if (!input || Object.keys(input).some(k => !['revision', 'enabled', 'apiKey', 'clearKey', 'voice', 'speed', 'loudness'].includes(k))) throw new MistApiError('INVALID_INPUT', '语音配置字段无效', 400);
    const current = view(old);
    if (!Number.isSafeInteger(input.revision) || input.revision !== current.revision) throw new MistApiError('VOICE_CONFIG_CHANGED', '语音配置已变化，请刷新后重试', 409);
    if (typeof input.enabled !== 'boolean' || typeof input.voice !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.voice) || ![input.speed, input.loudness].every(n => Number.isInteger(n) && Number(n) >= -50 && Number(n) <= 100) || input.clearKey !== undefined && typeof input.clearKey !== 'boolean' || input.apiKey !== undefined && (typeof input.apiKey !== 'string' || !/^[\x20-\x7e]{0,1024}$/.test(input.apiKey))) throw new MistApiError('INVALID_INPUT', '请核对音色、语速、音量和 API Key', 400);
    if (input.clearKey && input.apiKey) throw new MistApiError('INVALID_INPUT', '不能同时填写和移除 API Key', 400);
    const apiKey = input.clearKey ? '' : typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : old?.apiKey ?? voiceConfig(env)?.apiKey ?? '';
    if (apiKey && !/^[\x21-\x7e]{1,1024}$/.test(apiKey)) throw new MistApiError('INVALID_INPUT', 'API Key 格式无效', 400);
    if (input.enabled && !apiKey) throw new MistApiError('INVALID_INPUT', '请先填写豆包实时语音 API Key', 400);
    const next: Stored = { schema: 1, revision: current.revision + 1, enabled: input.enabled, apiKey, voice: input.voice, speed: Number(input.speed), loudness: Number(input.loudness) };
    write(next);
    return view(next);
  };
  const store = {
    view: () => view(pending !== undefined ? pending : read()),
    runtime: (): VoiceConfig | null => { try { return config(pending !== undefined ? pending : read()); } catch { return null; } },
    save(input: Record<string, unknown>) {
      return withWriteLock(() => saveUnlocked(input, read()));
    },
    async update(input: Record<string, unknown>, audit: (view: PlatformVoiceView) => Promise<void>) {
      const before = fileQueues.get(queueKey) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>(resolve => { release = resolve; });
      const tail = before.then(() => current);
      fileQueues.set(queueKey, tail);
      await before;
      let old: Stored | null = null, nextRevision: number | null = null, written = false;
      try {
        const next = withWriteLock(() => {
          old = read(); pending = old;
          const saved = saveUnlocked(input, old);
          nextRevision = saved.revision;
          written = true;
          return saved;
        });
        await audit(next); return next;
      } catch (error) {
        if (written) {
          try {
            withWriteLock(() => {
              const currentStored = read();
              if (currentStored?.revision !== nextRevision) {
                console.warn('[platformVoice] skipped rollback: revision changed concurrently', {
                  expectedRevision: nextRevision,
                  actualRevision: currentStored?.revision ?? null,
                });
                return;
              }
              if (old) write(old);
              else {
                unlinkSafeNoFollow(dir, file);
              }
            });
          } catch (rollbackError) {
            console.error('[platformVoice] rollback failed after audit error', {
              code: (rollbackError as any)?.code ?? 'UNKNOWN',
              name: rollbackError instanceof Error ? rollbackError.name : 'Error',
            });
          }
        }
        throw error;
      } finally {
        pending = undefined;
        release();
        if (fileQueues.get(queueKey) === tail) fileQueues.delete(queueKey);
      }
    },
  };
  return store;
}
export type PlatformVoiceStore = ReturnType<typeof createPlatformVoiceStore>;
