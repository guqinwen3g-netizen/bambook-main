/**
 * Lightweight auth header helpers decoupled from the full apiService bundle.
 * Reads sdkApiKey (panda_system_config) and session JWT (bambook_auth_token),
 * keeping behavior identical to apiService.getAuthHeaders().
 */

export function getApiKey(): string {
  try {
    const saved = localStorage.getItem('panda_system_config');
    if (!saved) return '';
    return String(JSON.parse(saved)?.sdkApiKey || '').trim();
  } catch {
    return '';
  }
}

export function jsonHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const key = getApiKey();
  if (key) headers['X-Bambook-API-Key'] = key;
  return headers;
}

export function jwtAuthHeaders(): Record<string, string> {
  try {
    const token = localStorage.getItem('bambook_auth_token') || sessionStorage.getItem('bambook_auth_token');
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export function getAuthHeaders(): Record<string, string> {
  return { ...jsonHeaders(), ...jwtAuthHeaders() };
}
