/**
 * 统一凭据脱敏工具：识别平台任务令牌（bma1_/bmc1_/bms1_/bmt1_）、Bearer 凭据与 sk- API Key。
 * 供助手问答、平台任务执行器与实时输出流共用，防止各处正则漂移导致凭据泄露。
 */
export const CREDENTIAL_PATTERN_SOURCE =
  '(?<![A-Za-z0-9])(?:[Bb][Mm][Aa]1|[Bb][Mm][Cc]1|[Bb][Mm][Ss]1|[Bb][Mm][Tt]1)_[A-Za-z0-9_-]+|(?<![A-Za-z0-9])[Bb][Ee][Aa][Rr][Ee][Rr]\\s+(?=[A-Za-z0-9._~+/=-]*[0-9._~+/=-])[A-Za-z0-9._~+/=-]{12,}|(?<![A-Za-z0-9])sk-(?:proj-|ant-|live-|test-)?(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{8,}';

/**
 * 面向用户/模型展示文本的令牌检测规则：在真实凭据之外，额外拦截内部附件续读游标（aft1. / aft1_）。
 * 不并入 CREDENTIAL_PATTERN_SOURCE，避免 platformTaskWorker 对 bambook_file_text 分页 nextCursor 误报拦截。
 */
export const DISPLAY_TOKEN_PATTERN_SOURCE =
  `${CREDENTIAL_PATTERN_SOURCE}|(?<![A-Za-z0-9])[Aa][Ff][Tt]1[._][A-Za-z0-9_-]+`;

const CREDENTIAL_TEST_RE = new RegExp(CREDENTIAL_PATTERN_SOURCE);
const CREDENTIAL_REPLACE_RE = new RegExp(CREDENTIAL_PATTERN_SOURCE, 'g');
const CREDENTIAL_SCAN_RE = new RegExp(CREDENTIAL_PATTERN_SOURCE, 'g');
export const DISPLAY_TOKEN_RE = new RegExp(DISPLAY_TOKEN_PATTERN_SOURCE);
const CREDENTIAL_TAIL_RE =
  /(?:(?<![A-Za-z0-9])(?:[Bb](?:[Mm](?:[AaCcSsTt](?:1(?:_[A-Za-z0-9_-]*)?)?)?)?|[Bb](?:[Ee](?:[Aa](?:[Rr](?:[Ee](?:[Rr](?:\s+[A-Za-z0-9._~+/=-]*)?)?)?)?)?)?|s(?:k(?:-[A-Za-z0-9_-]*)?)?))$/;

export function containsCredential(text: string): boolean {
  if (!text) return false;
  return CREDENTIAL_TEST_RE.test(text);
}

export function containsDisplayToken(text: string): boolean {
  if (!text) return false;
  return DISPLAY_TOKEN_RE.test(text);
}

export function redactCredentials(text: string): string {
  if (!text) return text;
  return text.replace(CREDENTIAL_REPLACE_RE, '<redacted>');
}

/** Recursively redact credential-like substrings in JSON-compatible plain values without mutating input. */
function redactCredentialsDeepInner<T>(value: T, seen: WeakMap<object, unknown>): T {
  if (typeof value === 'string') return redactCredentials(value) as T;
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value) as T;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) out.push(redactCredentialsDeepInner(item, seen));
    return out as unknown as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const redactedKey = redactCredentials(key);
    let safeKey = redactedKey;
    if (safeKey !== key && Object.prototype.hasOwnProperty.call(out, safeKey)) {
      let suffix = 2;
      while (Object.prototype.hasOwnProperty.call(out, `${redactedKey}#${suffix}`)) suffix++;
      safeKey = `${redactedKey}#${suffix}`;
    }
    Object.defineProperty(out, safeKey, {
      value: redactCredentialsDeepInner(item, seen),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out as T;
}

export function redactCredentialsDeep<T>(value: T): T {
  return redactCredentialsDeepInner(value, new WeakMap<object, unknown>());
}

/** Trailing prefix length that may grow into a credential token in subsequent streaming chunks. */
export function credentialTailHoldLength(text: string): number {
  if (!text) return 0;
  const match = CREDENTIAL_TAIL_RE.exec(text);
  return match ? match[0].length : 0;
}

/** Streaming delta filter that holds back partial credential prefixes and redacts complete tokens. */
export function createCredentialDeltaFilter(onDelta: (chunk: string) => void) {
  let pending = '';
  let prevIsAlnum = false;
  return {
    push(chunk: string) {
      if (!chunk) return;
      const buf = pending + chunk;
      pending = '';
      const prefix = prevIsAlnum ? '0' : '';
      const full = prefix + buf;
      const rawHold = credentialTailHoldLength(full);
      let split = full.length - rawHold;
      // Never split inside an already-complete credential (e.g. "bma1_Bearer " where tail regex matches "Bearer ").
      if (rawHold > 0 && split > prefix.length) {
        CREDENTIAL_SCAN_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = CREDENTIAL_SCAN_RE.exec(full)) !== null) {
          const mStart = match.index;
          const mEnd = mStart + match[0].length;
          if (mStart < split && mEnd > split) {
            split = mEnd;
          } else if (mStart >= split) {
            break;
          }
        }
      }
      const hold = Math.max(0, Math.min(buf.length, full.length - split));
      const ready = hold > 0 ? buf.slice(0, buf.length - hold) : buf;
      pending = hold > 0 ? buf.slice(buf.length - hold) : '';
      if (ready) {
        const safeOut = redactCredentials(prefix + ready).slice(prefix.length);
        prevIsAlnum = safeOut.length > 0 ? /[A-Za-z0-9]/.test(safeOut[safeOut.length - 1]) : false;
        onDelta(safeOut);
      }
    },
    flush() {
      if (!pending) return;
      const tail = pending;
      pending = '';
      const prefix = prevIsAlnum ? '0' : '';
      const safeOut = redactCredentials(prefix + tail).slice(prefix.length);
      prevIsAlnum = safeOut.length > 0 ? /[A-Za-z0-9]/.test(safeOut[safeOut.length - 1]) : false;
      onDelta(safeOut);
    },
    reset() {
      pending = '';
      prevIsAlnum = false;
    },
  };
}
