/**
 * 统一凭据脱敏工具：识别平台任务令牌（bma1_/bmc1_/bmt1_）、Bearer 凭据与 sk- API Key。
 * 供助手问答、平台任务执行器与实时输出流共用，防止各处正则漂移导致凭据泄露。
 */
export const CREDENTIAL_PATTERN_SOURCE =
  '\\b(?:bma1|bmc1|bmt1)_[A-Za-z0-9_-]+|\\bBearer\\s+[A-Za-z0-9._~+/=-]{8,}|\\bsk-[A-Za-z0-9_-]{8,}';

const CREDENTIAL_TEST_RE = new RegExp(CREDENTIAL_PATTERN_SOURCE, 'i');
const CREDENTIAL_REPLACE_RE = new RegExp(CREDENTIAL_PATTERN_SOURCE, 'gi');
const CREDENTIAL_TAIL_RE =
  /(?:\b(?:b(?:m(?:[act](?:1(?:_[A-Za-z0-9_-]*)?)?)?)?|B(?:e(?:a(?:r(?:e(?:r(?:\s+[A-Za-z0-9._~+/=-]*)?)?)?)?)?)?|s(?:k(?:-[A-Za-z0-9_-]*)?)?))$/i;

export function containsCredential(text: string): boolean {
  if (!text) return false;
  return CREDENTIAL_TEST_RE.test(text);
}

export function redactCredentials(text: string): string {
  if (!text) return text;
  return text.replace(CREDENTIAL_REPLACE_RE, '<redacted>');
}

/** Recursively redact credential-like substrings in JSON-compatible values without mutating input. */
export function redactCredentialsDeep<T>(value: T): T {
  if (typeof value === 'string') return redactCredentials(value) as T;
  if (Array.isArray(value)) return value.map(item => redactCredentialsDeep(item)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactCredentialsDeep(item);
    }
    return out as T;
  }
  return value;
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
  return {
    push(chunk: string) {
      if (!chunk) return;
      const buf = pending + chunk;
      pending = '';
      const hold = credentialTailHoldLength(buf);
      const ready = hold > 0 ? buf.slice(0, buf.length - hold) : buf;
      pending = hold > 0 ? buf.slice(buf.length - hold) : '';
      if (ready) onDelta(redactCredentials(ready));
    },
    flush() {
      if (!pending) return;
      const tail = pending;
      pending = '';
      onDelta(redactCredentials(tail));
    },
    reset() {
      pending = '';
    },
  };
}
