/** Public product addresses; credentials and infrastructure identifiers never belong here. */
export const BAMBOOK_PUBLIC_ORIGINS = {
  company: 'https://bambook.sylway.cloud',
  platform: 'https://bambook-admin.sylway.cloud',
  customer: 'https://bambook-customer.sylway.cloud',
  supplier: 'https://bambook-supplier.sylway.cloud',
} as const;
export type PublicEntry = 'company' | 'platform';

const DEFAULT_COMPANY_HOSTS = [
  BAMBOOK_PUBLIC_ORIGINS.company.slice('https://'.length),
  'bambook-dev.sylway.cloud',
] as const;

const DEFAULT_PLATFORM_HOSTS = [
  BAMBOOK_PUBLIC_ORIGINS.platform.slice('https://'.length),
] as const;

function readRuntimeEnv(key: string): string {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return typeof proc?.env?.[key] === 'string' ? proc.env[key]! : '';
}

function parseConfiguredHosts(raw: string): Set<string> {
  const hosts = new Set<string>();
  for (const part of raw.split(/[\s,;]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    let candidate = trimmed;
    if (/^https?:\/\//i.test(candidate)) {
      try {
        const parsed = new URL(candidate);
        if (parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) continue;
        candidate = parsed.hostname;
      } catch {
        continue;
      }
    }
    const normalized = publicHostname(candidate);
    if (!normalized || normalized.includes('*') || normalized === 'localhost' || /^127\./.test(normalized) || normalized === '::1') {
      continue;
    }
    hosts.add(normalized);
  }
  return hosts;
}

export function publicHostname(host: string): string {
  if (!host || /[\s/@\\?#]/.test(host)) return '';
  try { return new URL('http://' + host).hostname.toLowerCase().replace(/\.$/, ''); }
  catch { return ''; }
}
export function publicEntryForHost(host: string): PublicEntry | null {
  const name = publicHostname(host);
  if (!name) return null;
  const platformHosts = parseConfiguredHosts(readRuntimeEnv('BAMBOOK_PUBLIC_ADMIN_HOSTS'));
  if ((DEFAULT_PLATFORM_HOSTS as readonly string[]).includes(name) || platformHosts.has(name)) {
    return 'platform';
  }
  const companyHosts = parseConfiguredHosts(readRuntimeEnv('BAMBOOK_PUBLIC_COMPANY_HOSTS'));
  if ((DEFAULT_COMPANY_HOSTS as readonly string[]).includes(name) || companyHosts.has(name)) {
    return 'company';
  }
  return null;
}
export function loginEntryForHost(host: string, view: string): PublicEntry {
  return publicEntryForHost(host) ?? (view.startsWith('platform') ? 'platform' : 'company');
}
export function samePublicOrigin(host: string, origin?: string): boolean {
  if (!origin || !publicEntryForHost(host)) return false;
  try { const url = new URL(origin); return url.origin === origin && url.protocol === 'https:' && url.hostname === publicHostname(host) && !url.port; }
  catch { return false; }
}
function parseConfiguredHttpsOrigins(raw: string): Set<string> {
  const origins = new Set<string>();
  for (const part of raw.split(/[\s,;]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin !== trimmed || parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
      const host = parsed.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
      if (!host || host === 'localhost' || host === '::1' || /^127\./.test(host)) continue;
      if (publicEntryForHost(host) === 'platform') continue;
      origins.add(parsed.origin);
    } catch {
      continue;
    }
  }
  return origins;
}

/** Public company and admin origins only grant credentialed browser access to their own exact HTTPS origin
 *  (company entry also honors explicitly configured non-loopback HTTPS origins in MIST_CORS_ORIGINS / BAMBOOK_CORS_ORIGINS). */
export function publicOriginAllowed(host: string, origin?: string): boolean {
  if (!origin) return true;
  const entry = publicEntryForHost(host);
  if (!entry) return true;
  if (samePublicOrigin(host, origin)) return true;
  if (entry === 'company') {
    const extra = parseConfiguredHttpsOrigins(
      [readRuntimeEnv('MIST_CORS_ORIGINS'), readRuntimeEnv('BAMBOOK_CORS_ORIGINS')].filter(Boolean).join(','),
    );
    return extra.has(origin);
  }
  return false;
}
