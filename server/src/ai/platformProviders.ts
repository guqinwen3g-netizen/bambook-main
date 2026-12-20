/**
 * 平台 API 提供方（平台管理员在「平台设置 › 平台 AI 模型」维护，对所有公司生效）。
 *
 * - 与平台 ChatGPT 订阅凭据同目录（BAMBOOK_AI_SUBSCRIPTION_DIR），目录 0700、文件 0600，原子写入。
 * - API Key 只写不读：对外视图只含尾 4 位提示，Key 只在服务端调用模型时使用。
 * - 调用顺序含特殊项 `chatgpt-subscription`（平台 ChatGPT 套餐），可与 API 提供方互相排序；
 *   服务器环境变量配置的提供方不在此存储，始终排在最后作兜底。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { withPrivateFileLock } from './ioHelpers';

export const SUBSCRIPTION_SLOT = 'chatgpt-subscription';
export const MAX_PLATFORM_PROVIDERS = 10;

export type PlatformApiProvider = { id: string; name: string; baseUrl: string; model: string; apiKey: string; enabled: boolean; createdAt: string; updatedAt: string };
export type PlatformApiProviderView = Omit<PlatformApiProvider, 'apiKey'> & { keyHint: string };
export type PlatformChainStep = { kind: 'subscription' } | { kind: 'api'; provider: PlatformApiProvider };
type Store = { version: 1; providers: PlatformApiProvider[]; order: string[] };

export class PlatformProviderError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message); }
}
const invalid = (message: string): never => { throw new PlatformProviderError('INVALID_INPUT', message); };

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) return invalid(`请填写${label}`);
  const v = value.trim();
  if (v.length > max) invalid(`${label}不能超过 ${max} 个字符`);
  return v;
}

export function isPrivateOrSpecialIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return true;
  const octets = parts.map((p) => Number(p));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / 云内网元数据（如 100.100.100.200）
  if (a === 169 && b === 254) return true; // Link-local / 云元数据（169.254.169.254）
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // Multicast & Reserved
  return false;
}

function parseIpv6Groups(raw: string): number[] | null {
  let addr = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);
  if (!addr) return null;

  // 处理尾部内嵌 IPv4（如 ::ffff:127.0.0.1、0:0:0:0:0:ffff:10.0.0.1、::ffff:0:127.0.0.1、64:ff9b::10.0.0.1）
  const lastColon = addr.lastIndexOf(':');
  if (lastColon >= 0 && addr.slice(lastColon + 1).includes('.')) {
    const ipv4 = addr.slice(lastColon + 1);
    if (net.isIP(ipv4) !== 4) return null;
    const parts = ipv4.split('.').map(Number);
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }

  if (net.isIP(addr) !== 6) return null;
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const full = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (full.length !== 8) return null;
  const groups: number[] = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

export function isPrivateOrSpecialIpv6(ip: string): boolean {
  const g = parseIpv6Groups(ip);
  if (!g) return true;
  // ::/128 (unspecified) & ::1/128 (loopback)
  if (g.slice(0, 7).every((v) => v === 0) && (g[7] === 0 || g[7] === 1)) return true;
  // IPv4-mapped (::ffff:0:0/96)、deprecated IPv4-compatible (::/96)、RFC 6052 NAT64 (64:ff9b::/96)
  const isV4Mapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff;
  const isV4Compat = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  const isWellKnownNat64 = g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  if (isV4Mapped || isV4Compat || isWellKnownNat64) {
    const ipv4 = `${(g[6] >> 8) & 0xff}.${g[6] & 0xff}.${(g[7] >> 8) & 0xff}.${g[7] & 0xff}`;
    return isPrivateOrSpecialIpv4(ipv4);
  }
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return true; // ::ffff:0:0:0/96 SIIT
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true; // 64:ff9b:1::/48 RFC 8215 Local-Use NAT64
  if (g[0] === 0x2002) return true; // 2002::/16 6to4
  if (g[0] === 0x2001 && g[1] === 0x0000) return true; // 2001::/32 Teredo
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  if (g[0] === 0x2001 && ((g[1] === 0x0002 && g[2] === 0) || (g[1] & 0xfff0) === 0x0010 || (g[1] & 0xfff0) === 0x0020)) return true; // benchmarking / ORCHID
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

/** 判断任意 IP 字面量（IPv4/IPv6，含 zone id / 内嵌 IPv4 写法）是否为内网、回环、链路本地或保留地址；非法 IP 按 fail-closed 拦截。 */
export function isPrivateOrSpecialIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx >= 0) {
    const withoutZone = clean.slice(0, zoneIdx);
    if (net.isIP(withoutZone) === 6) return isPrivateOrSpecialIpv6(withoutZone);
    return true;
  }
  const ipKind = net.isIP(clean);
  if (ipKind === 4) return isPrivateOrSpecialIpv4(clean);
  if (ipKind === 6) return isPrivateOrSpecialIpv6(clean);
  return true;
}

/**
 * 生产 SSRF 防护：判断目标主机名是否为内网 IP、回环地址、云元数据地址或内部域名。
 */
export function isForbiddenProductionHost(hostname: string): boolean {
  let clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!clean) return true;
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx >= 0) {
    const withoutZone = clean.slice(0, zoneIdx);
    if (net.isIP(withoutZone) === 6) return isPrivateOrSpecialIpv6(withoutZone);
    return true;
  }
  const ipKind = net.isIP(clean);
  if (ipKind === 4) return isPrivateOrSpecialIpv4(clean);
  if (ipKind === 6) return isPrivateOrSpecialIpv6(clean);
  // 拦截非规范数字/八进制/十六进制 IPv4 写法（如 0177.0.0.1、0x7f.0.0.1、127.1）
  if (clean.split('.').every((part) => /^(?:0x[0-9a-f]+|\d+)$/i.test(part))) return true;
  if (
    clean === 'localhost'
    || clean.endsWith('.localhost')
    || clean.endsWith('.local')
    || clean.endsWith('.internal')
    || clean.endsWith('.localdomain')
    || clean.endsWith('.home.arpa')
    || clean.endsWith('.svc')
    || clean === 'metadata.goog'
    || clean.endsWith('.metadata.goog')
    || clean === 'metadata.tencentyun.com'
    || clean.endsWith('.tencentyun.com')
    || clean === 'metadata.azure.com'
    || clean === 'metadata.nic.google'
    || !clean.includes('.')
  ) {
    return true;
  }
  return false;
}

/** OpenAI 兼容接口根地址：生产仅允许公网 https（禁止内网/回环/元数据地址防 SSRF）；非生产允许本机 http 便于本地调试。 */
export function normalizeBaseUrl(value: unknown, options: { production?: boolean } = {}): string {
  const raw = text(value, '接口地址', 300);
  let url: URL;
  try { url = new URL(raw); } catch { return invalid('接口地址不是有效网址'); }
  const isProduction = options.production ?? process.env.NODE_ENV === 'production';
  if (isProduction) {
    if (isForbiddenProductionHost(url.hostname)) {
      invalid('生产环境禁止配置内网或本机地址作为 AI 接口地址');
    }
    if (url.protocol !== 'https:') {
      invalid('生产环境接口地址须使用 https');
    }
  } else {
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) invalid('接口地址须使用 https（本机地址可用 http）');
  }
  if (url.username || url.password) invalid('接口地址不能包含账号或密码，请在 API Key 中填写');
  if (url.search || url.hash) invalid('接口地址不能包含查询参数');
  return url.toString().replace(/\/+$/, '');
}

function model(value: unknown): string {
  const v = text(value, '模型标识', 120);
  if (!/^[\w.:/@+-]+$/.test(v)) invalid('模型标识只能包含字母、数字及 . : / @ + - _');
  return v;
}

function apiKey(value: unknown): string {
  const v = text(value, 'API Key', 512);
  if (/\s/.test(v)) invalid('API Key 不能包含空格或换行');
  return v;
}

function exact(input: unknown, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('请求内容无效');
  const extra = Object.keys(input).filter(k => !allowed.includes(k));
  if (extra.length) invalid('请求包含不支持的字段：' + extra.join('、'));
  return input as Record<string, unknown>;
}

export const keyHint = (key: string) => {
  const chars = Array.from(key.trim());
  if (chars.length <= 8) return '••••';
  if (chars.length < 12) return '••••' + chars.slice(-2).join('');
  return '••••' + chars.slice(-4).join('');
};
const view = ({ apiKey: key, ...rest }: PlatformApiProvider): PlatformApiProviderView => ({ ...rest, keyHint: keyHint(key) });
const fileQueues = new Map<string, Promise<void>>();

function isValidProviderRecord(item: unknown): item is PlatformApiProvider {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const p = item as Record<string, unknown>;
  return typeof p.id === 'string' && p.id.length > 0
    && typeof p.name === 'string'
    && typeof p.baseUrl === 'string'
    && typeof p.model === 'string'
    && typeof p.apiKey === 'string'
    && typeof p.enabled === 'boolean'
    && typeof p.createdAt === 'string'
    && typeof p.updatedAt === 'string';
}

const PLATFORM_PROVIDERS_AAD = Buffer.from('ai-platform-providers', 'utf8');
const ENVELOPE_KEYS = new Set(['v', 'aad', 'iv', 'tag', 'data']);

function decodeStrictBase64(value: unknown, expectedBytes?: number): Buffer | null {
  if (typeof value !== 'string' || !value || value.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value) return null;
  if (expectedBytes !== undefined && buf.length !== expectedBytes) return null;
  return buf;
}

function parseAiCredentialKey(raw: string | undefined): Buffer | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, 'hex');
  const b64 = decodeStrictBase64(trimmed, 32);
  if (b64) return b64;
  throw new PlatformProviderError('INVALID_AI_CREDENTIAL_KEY', 'AI 凭据加密密钥格式无效（须为 32 字节 hex 或 base64）', 503);
}

function isEncryptedEnvelopeCandidate(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return 'v' in obj || 'aad' in obj || 'iv' in obj || 'tag' in obj || 'data' in obj;
}

function sealAiPayload(plaintext: string, key: Buffer, aad: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return JSON.stringify({
    v: 2,
    aad: true,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  });
}

function openAiEnvelope(obj: Record<string, unknown>, key: Buffer | null, aad: Buffer): string {
  if (!key) {
    throw new PlatformProviderError('AI_CREDENTIAL_KEY_MISSING', '缺少 AI 凭据解密密钥，无法读取加密配置', 503);
  }
  const iv = decodeStrictBase64(obj.iv, 12);
  const tag = decodeStrictBase64(obj.tag, 16);
  const data = decodeStrictBase64(obj.data);
  if (
    obj.v !== 2
    || obj.aad !== true
    || !iv
    || !tag
    || !data
    || Object.keys(obj).some((k) => !ENVELOPE_KEYS.has(k))
  ) {
    throw new PlatformProviderError('PROVIDER_CONFIG_UNAVAILABLE', '平台模型配置已损坏或格式无效，请检查服务器配置', 503);
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    throw new PlatformProviderError('PROVIDER_CONFIG_UNAVAILABLE', '平台模型配置无法解密，请检查密钥配置', 503);
  }
}

function ensurePrivateDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    const err = new Error('AI credential directory must not be a symlink') as NodeJS.ErrnoException;
    err.code = 'ELOOP';
    throw err;
  }
  fs.chmodSync(dir, 0o700);
}

function rejectSymlinkTarget(target: string) {
  try {
    if (fs.lstatSync(target).isSymbolicLink()) {
      const err = new Error('AI credential file must not be a symlink') as NodeJS.ErrnoException;
      err.code = 'ELOOP';
      throw err;
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

function readFileNoFollow(file: string): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      const err = new Error('AI credential path is not a regular file') as NodeJS.ErrnoException;
      err.code = 'EINVAL';
      throw err;
    }
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function writeAtomicNoFollow(dir: string, target: string, content: string) {
  ensurePrivateDir(dir);
  rejectSymlinkTarget(target);
  const temp = `${target}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  let renamed = false;
  try {
    fd = fs.openSync(
      temp,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      0o600,
    );
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, target);
    renamed = true;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore close error */ }
    }
    if (!renamed) {
      try { fs.unlinkSync(temp); } catch { /* Atomic rename already removed the temporary path. */ }
    }
  }
}

export function createPlatformProviderStore(options: { dir?: string; now?: () => Date; credentialKey?: string } = {}) {
  const dir = options.dir ?? (process.env.BAMBOOK_AI_SUBSCRIPTION_DIR?.trim() || path.resolve(__dirname, '../../private/ai-subscriptions'));
  const file = path.join(dir, 'platform-api-providers.json');
  const now = () => (options.now?.() ?? new Date()).toISOString();
  const queueKey = path.resolve(file);
  const credentialKey = () => parseAiCredentialKey(
    options.credentialKey !== undefined ? options.credentialKey : process.env.MIST_AI_CREDENTIAL_KEY,
  );

  const read = (): Store => {
    const key = credentialKey();
    let raw: string;
    try {
      raw = readFileNoFollow(file);
    } catch (e: any) {
      if (e?.code === 'ENOENT') return { version: 1, providers: [], order: [SUBSCRIPTION_SLOT] };
      throw new PlatformProviderError('PROVIDER_CONFIG_UNAVAILABLE', '平台模型配置无法读取，请检查服务器配置', 503);
    }
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new PlatformProviderError('PROVIDER_CONFIG_UNAVAILABLE', '平台模型配置无法读取，请检查服务器配置', 503);
    }
    let data: any;
    let loadedLegacyPlaintext = false;
    if (isEncryptedEnvelopeCandidate(parsed)) {
      const plaintext = openAiEnvelope(parsed, key, PLATFORM_PROVIDERS_AAD);
      try {
        data = JSON.parse(plaintext);
      } catch {
        throw new PlatformProviderError('PROVIDER_CONFIG_UNAVAILABLE', '平台模型配置内容已损坏，请检查服务器配置', 503);
      }
    } else {
      data = parsed;
      loadedLegacyPlaintext = Boolean(key);
    }
    if (data?.version !== 1 || !Array.isArray(data.providers) || !data.providers.every(isValidProviderRecord) || !Array.isArray(data.order)) {
      throw new PlatformProviderError('PROVIDER_CONFIG_UNAVAILABLE', '平台模型配置无法读取，请检查服务器配置', 503);
    }
    if (loadedLegacyPlaintext) {
      console.warn('[platformProviders] loaded legacy plaintext credential file; re-save with MIST_AI_CREDENTIAL_KEY to encrypt');
    }
    return { version: 1, providers: data.providers, order: normalizeOrder(data.order, data.providers) };
  };
  const readRawOrNull = (): string | null => {
    try {
      return readFileNoFollow(file);
    } catch (e: any) {
      if (e?.code === 'ENOENT') return null;
      throw new PlatformProviderError('PROVIDER_CONFIG_UNAVAILABLE', '平台模型配置无法读取，请检查服务器配置', 503);
    }
  };
  const writeRaw = (raw: string) => {
    writeAtomicNoFollow(dir, file, raw);
  };
  const write = (store: Store) => {
    const key = credentialKey();
    const plaintext = JSON.stringify(store);
    writeRaw(key ? sealAiPayload(plaintext, key, PLATFORM_PROVIDERS_AAD) : plaintext);
  };
  const withWriteLock = <T>(fn: () => T): T =>
    withPrivateFileLock(file, fn, () => new PlatformProviderError('WRITE_CONFLICT', '平台模型配置正在更新，请稍后重试', 409));
  const find = (store: Store, id: string) => store.providers.find(p => p.id === id) ?? (() => { throw new PlatformProviderError('NOT_FOUND', '该 API 服务已不存在，请刷新后重试', 404); })();

  return {
    /** 进程内串行队列（对齐 platformVoice.ts 模式，按文件路径共享），供需要跨 await 审计/回滚的调用方串行化写入。 */
    async runSerialized<T>(fn: () => Promise<T> | T): Promise<T> {
      const before = fileQueues.get(queueKey) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>(resolve => { release = resolve; });
      const tail = before.then(() => current);
      fileQueues.set(queueKey, tail);
      await before;
      try {
        return await fn();
      } finally {
        release();
        if (fileQueues.get(queueKey) === tail) fileQueues.delete(queueKey);
      }
    },
    snapshot(): string | null {
      return withWriteLock(() => readRawOrNull());
    },
    restore(raw: string | null, expectedCurrentRaw?: string | null): boolean {
      return withWriteLock(() => {
        if (expectedCurrentRaw !== undefined) {
          const currentRaw = readRawOrNull();
          if (currentRaw !== expectedCurrentRaw) {
            console.warn('[platformProviders] skipped rollback: config changed concurrently');
            return false;
          }
        }
        if (raw === null) {
          try { fs.unlinkSync(file); } catch (e: any) { if (e?.code !== 'ENOENT') throw e; }
          return true;
        }
        writeRaw(raw);
        return true;
      });
    },
    list(): { providers: PlatformApiProviderView[]; order: string[] } {
      const store = read();
      return { providers: store.order.filter(id => id !== SUBSCRIPTION_SLOT).map(id => view(find(store, id))), order: store.order };
    },
    /** 有序调用链（不含服务器环境变量兜底）；含 Key，仅供服务端调用模型。停用项不出现在链中。 */
    chain(): PlatformChainStep[] {
      const store = read();
      return store.order.flatMap((id): PlatformChainStep[] => {
        if (id === SUBSCRIPTION_SLOT) return [{ kind: 'subscription' }];
        const provider = store.providers.find(p => p.id === id);
        return provider?.enabled ? [{ kind: 'api', provider }] : [];
      });
    },
    get(id: string): PlatformApiProvider { return find(read(), id); },
    create(input: unknown): PlatformApiProviderView {
      const body = exact(input, ['name', 'baseUrl', 'model', 'apiKey']);
      const name = text(body.name, '名称', 60);
      const baseUrl = normalizeBaseUrl(body.baseUrl);
      const modelId = model(body.model);
      const key = apiKey(body.apiKey);
      return withWriteLock(() => {
        const store = read();
        if (store.providers.length >= MAX_PLATFORM_PROVIDERS) invalid(`最多添加 ${MAX_PLATFORM_PROVIDERS} 个 API 服务`);
        const at = now();
        const provider: PlatformApiProvider = { id: randomUUID(), name, baseUrl, model: modelId, apiKey: key, enabled: true, createdAt: at, updatedAt: at };
        write({ version: 1, providers: [...store.providers, provider], order: [...store.order, provider.id] });
        return view(provider);
      });
    },
    /** 留空或不传 apiKey 表示保留原 Key。 */
    update(id: string, input: unknown): { before: PlatformApiProviderView; after: PlatformApiProviderView } {
      const body = exact(input, ['name', 'baseUrl', 'model', 'apiKey', 'enabled']);
      if (body.enabled !== undefined && typeof body.enabled !== 'boolean') invalid('启用状态无效');
      const patch: Partial<Pick<PlatformApiProvider, 'name' | 'baseUrl' | 'model' | 'apiKey' | 'enabled'>> = {
        ...(body.name !== undefined ? { name: text(body.name, '名称', 60) } : {}),
        ...(body.baseUrl !== undefined ? { baseUrl: normalizeBaseUrl(body.baseUrl) } : {}),
        ...(body.model !== undefined ? { model: model(body.model) } : {}),
        ...(body.apiKey === undefined || body.apiKey === '' ? {} : { apiKey: apiKey(body.apiKey) }),
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
      };
      return withWriteLock(() => {
        const store = read(), current = find(store, id);
        const next: PlatformApiProvider = { ...current, ...patch, updatedAt: now() };
        write({ ...store, providers: store.providers.map(p => p.id === id ? next : p) });
        return { before: view(current), after: view(next) };
      });
    },
    remove(id: string): PlatformApiProviderView {
      return withWriteLock(() => {
        const store = read(), current = find(store, id);
        write({ version: 1, providers: store.providers.filter(p => p.id !== id), order: store.order.filter(o => o !== id) });
        return view(current);
      });
    },
    reorder(input: unknown): { before: string[]; after: string[] } {
      const body = exact(input, ['order']);
      return withWriteLock(() => {
        const store = read();
        const order = body.order;
        const expected = [SUBSCRIPTION_SLOT, ...store.providers.map(p => p.id)];
        if (!Array.isArray(order) || order.length !== expected.length || new Set(order).size !== order.length || !order.every(id => typeof id === 'string' && expected.includes(id)))
          throw new PlatformProviderError('CONFLICT', '调用顺序已变化，请刷新后重试', 409);
        write({ ...store, order: order as string[] });
        return { before: store.order, after: order as string[] };
      });
    },
  };
}

function normalizeOrder(order: unknown[], providers: PlatformApiProvider[]): string[] {
  const ids = new Set(providers.map(p => p.id));
  const out = order.filter((id, i): id is string => typeof id === 'string' && (id === SUBSCRIPTION_SLOT || ids.has(id)) && order.indexOf(id) === i);
  if (!out.includes(SUBSCRIPTION_SLOT)) out.unshift(SUBSCRIPTION_SLOT);
  for (const p of providers) if (!out.includes(p.id)) out.push(p.id);
  return out;
}

export type PlatformProviderStore = ReturnType<typeof createPlatformProviderStore>;
let shared: PlatformProviderStore | null = null;
export function platformProviders(): PlatformProviderStore { return shared ??= createPlatformProviderStore(); }
