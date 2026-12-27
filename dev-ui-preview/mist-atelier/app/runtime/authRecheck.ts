const AUTH_RECHECK_COOLDOWN_MS = 5_000;
let lastAuthRecheckDispatchedAt = 0;

/** 独立接口层（organizationApi / platformAdminApi / MailReceiving / 平台 AI 面板等）遇到 HTTP 401 时触发冷却去重的会话复核。 */
export function requestMistAuthRecheck(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  const now = Date.now();
  if (now - lastAuthRecheckDispatchedAt < AUTH_RECHECK_COOLDOWN_MS) return;
  lastAuthRecheckDispatchedAt = now;
  try { window.dispatchEvent(new Event('bambook:mist:auth-recheck')); } catch { /* ignore */ }
}

/** 仅用于测试重置 401 复核冷却窗口。 */
export function resetMistAuthRecheckCooldownForTest(): void {
  lastAuthRecheckDispatchedAt = 0;
}
