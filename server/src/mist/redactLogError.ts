import { redactCredentials } from './redactCredentials';

/**
 * 面向服务端日志的错误文本脱敏：
 * 1. 按 RFC 3986 authority 边界（空白、`/`、`?`、`#` 之前）将 URL `://[user]:password@` 贪婪脱敏至最后一个 `@`，避免密码含 `@` 时截断泄露；
 * 2. 将 `Bearer ` 凭据（含中间 `=`）掩码为 `Bearer ***`；
 * 3. 再经 `redactCredentials(...)` 覆盖 `sk-`、`bma1_/bmc1_/bms1_/bmt1_` 等已知令牌格式。
 */
export function formatSafeErrorWithUrls(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? 'unknown error');
  return redactCredentials(
    raw
      .replace(/(:\/\/[^:\s/@]*:)[^\s/?#]+@/g, '$1***@')
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***'),
  );
}
