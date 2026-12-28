import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTrustedOrigin } from './appOrigin';

/** Mist Atelier light/dark canvas background colors (synced with styles/mist/tokens.css). */
export const MIST_WINDOW_BG_LIGHT = '#F2F5F7';
export const MIST_WINDOW_BG_DARK = '#0C1629';

/**
 * macOS traffic-light origin inside the inset title bar.
 * Native traffic lights span ~52px wide × 12px tall, so `x: 12, y: 14` centers
 * symmetrically inside the 76px collapsed Mist sidebar (`12 + 52 + 12 = 76`)
 * while leaving clean vertical clearance above `.mist-brand`.
 */
export const MAC_TRAFFIC_LIGHT_POSITION = { x: 12, y: 14 } as const;

export const ELECTRON_CHROME_STYLE_ID = 'bambook-electron-chrome';
export const RENDER_PROCESS_GONE_RECOVERY_REASON = '页面运行异常退出，请点击重试恢复';

export type MainWindowChromeOptions =
    | {
          frame: true;
          titleBarStyle: 'hiddenInset';
          trafficLightPosition: { x: number; y: number };
      }
    | {
          frame: true;
          autoHideMenuBar: true;
      };

export type MainWindowSecurityWebPreferences = {
    preload: string;
    contextIsolation: true;
    nodeIntegration: false;
    sandbox: true;
    webSecurity: true;
};

export type RenderProcessGoneLike = {
    reason?: string;
    exitCode?: number;
};

/**
 * Resolve platform-safe native window chrome for the main BrowserWindow.
 * - macOS: inset title bar with native traffic lights always visible by default.
 * - Windows / Linux: native OS window frame (`frame: true`) with auto-hidden
 *   legacy menu bar, guaranteeing clear minimize/maximize/close controls with
 *   zero overlap against Mist top-right actions or drawers.
 */
export function resolveMainWindowChromeOptions(platform: NodeJS.Platform): MainWindowChromeOptions {
    if (platform === 'darwin') {
        return {
            frame: true,
            titleBarStyle: 'hiddenInset',
            trafficLightPosition: { ...MAC_TRAFFIC_LIGHT_POSITION },
        };
    }
    return {
        frame: true,
        autoHideMenuBar: true,
    };
}

/**
 * Hardened BrowserWindow `webPreferences` baseline shared across Electron windows.
 * Renderer code can never access Node directly and runs inside Chromium's OS sandbox.
 */
export function resolveMainWindowWebPreferences(preloadPath: string): MainWindowSecurityWebPreferences {
    return {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
    };
}

/**
 * Resolve the `<html>` classes applied by preload inside the main Electron window.
 */
export function resolveElectronHostClasses(platform: NodeJS.Platform): string[] {
    const classes = ['is-electron'];
    if (platform === 'darwin') classes.push('is-electron-mac');
    else if (platform === 'win32') classes.push('is-electron-win');
    else if (platform === 'linux') classes.push('is-electron-linux');
    return classes;
}

/**
 * Returns true when `window.location.search` identifies the auxiliary Agent Pet
 * window (`?bambookAgentPet=...`), which must not receive main-window chrome CSS.
 */
export function isAgentPetWindowSearch(search: string | null | undefined): boolean {
    if (typeof search !== 'string' || !search) return false;
    try {
        const value = new URLSearchParams(search).get('bambookAgentPet');
        return Boolean(value && value.trim().length > 0);
    } catch {
        return false;
    }
}

/**
 * Lightweight Electron-only CSS injected into the main window document by preload
 * (`<style id="bambook-electron-chrome">`), keeping Web pixels and `styles/mist/patterns.css`
 * completely untouched:
 * - macOS: reserves top clearance above `.mist-brand` (both expanded & collapsed
 *   sidebar states) and `.mist-auth-brand` so traffic lights never obscure logo/toggle.
 * - All Electron main windows: enables `-webkit-app-region: drag` on `.mist-topbar`,
 *   `.mist-brand`, and `.mist-auth-brand` while explicitly keeping every interactive
 *   control (`button`, `a`, `input`, `select`, `textarea`, `[role="button"]`, `[tabindex]`,
 *   `.mist-search`, `.mist-nav-item`, `.mist-pill`, etc.) as `no-drag`.
 */
export const ELECTRON_CHROME_CSS = [
    'html.is-electron-mac .mist-side { padding-top: 0; }',
    'html.is-electron-mac .mist-side > .mist-brand { padding-top: 42px; height: auto; min-height: 78px; }',
    'html.is-electron-mac .mist-auth-brand { padding-top: max(clamp(24px, 4vw, 48px), 48px); }',
    '@media (max-width: 760px) { html.is-electron-mac .mist-topbar { padding-left: 84px; } }',
    'html.is-electron .mist-topbar, html.is-electron .mist-brand, html.is-electron .mist-auth-brand { -webkit-app-region: drag; }',
    'html.is-electron .mist-brand[role="button"], html.is-electron .mist-brand[tabindex], html.is-electron :is(.mist-topbar, .mist-brand, .mist-auth-brand) :is(button, a, input, select, textarea, label, summary, [role="button"], [role="link"], [role="menuitem"], [role="combobox"], [role="tab"], [tabindex], [contenteditable="true"], .mist-search, .mist-nav-item, .mist-pill, .mist-ask, .mist-sync, .mist-top-actions, .mist-side-toggle, .mist-side-close, .mist-crumbs .mist-mono) { -webkit-app-region: no-drag; }',
].join('\n');

/**
 * Returns true only when `render-process-gone` represents an abnormal termination
 * on a non-destroyed BrowserWindow (`clean-exit` never triggers crash recovery).
 */
export function shouldRecoverRenderProcessGone(
    details: RenderProcessGoneLike | null | undefined,
    options: { isDestroyed?: boolean } = {},
): boolean {
    if (options.isDestroyed) return false;
    const reason = details?.reason;
    if (typeof reason !== 'string' || reason.trim().length === 0) return false;
    return reason !== 'clean-exit';
}

/**
 * Loop-safe controller for main-window `render-process-gone` self-rescue:
 * - Skips `clean-exit` and destroyed windows.
 * - Blocks synchronous re-entrancy while a recovery navigation is starting.
 * - Caps rapid crash bursts (`maxAttempts` within `windowMs`) to avoid an infinite
 *   reload loop if Chromium repeatedly crashes while opening the fallback page.
 */
export function createRenderProcessRecoveryController(
    options: { maxAttempts?: number; windowMs?: number; now?: () => number } = {},
) {
    const maxAttempts = options.maxAttempts ?? 3;
    const windowMs = options.windowMs ?? 15_000;
    const now = options.now ?? (() => Date.now());
    let recovering = false;
    let recentAttemptTimestamps: number[] = [];

    return {
        attempt(
            details: RenderProcessGoneLike | null | undefined,
            isDestroyed: boolean,
            onRecover: () => void,
        ): boolean {
            if (recovering) return false;
            if (!shouldRecoverRenderProcessGone(details, { isDestroyed })) return false;

            const current = now();
            recentAttemptTimestamps = recentAttemptTimestamps.filter((ts) => current - ts < windowMs);
            if (recentAttemptTimestamps.length >= maxAttempts) {
                return false;
            }

            recentAttemptTimestamps.push(current);
            recovering = true;
            try {
                onRecover();
            } finally {
                recovering = false;
            }
            return true;
        },
        reset(): void {
            recentAttemptTimestamps = [];
            recovering = false;
        },
    };
}

const ALLOWED_LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export type LoopbackHealthTarget = {
    host: 'localhost' | '127.0.0.1' | '::1';
    port: number;
};

/**
 * Only register the global Cmd/Ctrl+Shift+R dev reload shortcut when running
 * against a dev renderer URL in an unpackaged development build.
 * Production builds must never hijack the system-wide hard-reload shortcut.
 */
export function shouldRegisterDevGlobalShortcut(devUrl: string | undefined, isPackaged: boolean): boolean {
    return Boolean(!isPackaged && typeof devUrl === 'string' && devUrl.trim().length > 0);
}

/**
 * Ignore `BAMBOOK_STT_MODEL_DIR` in packaged builds so production apps only load bundled STT models.
 */
export function resolveEnvSttModelDir(isPackaged: boolean, rawDir: string | undefined): string | undefined {
    if (isPackaged || typeof rawDir !== 'string') return undefined;
    const trimmed = rawDir.trim();
    if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
    return trimmed;
}

/**
 * Only accept `ELECTRON_RENDERER_URL` in unpackaged dev builds and only for bare http(s) URLs without userinfo.
 */
export function resolveDevRendererUrl(isPackaged: boolean, rawDevUrl: string | undefined): string | undefined {
    if (isPackaged || typeof rawDevUrl !== 'string') return undefined;
    const trimmed = rawDevUrl.trim();
    if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
    try {
        const parsed = new URL(trimmed);
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || parsed.origin === 'null') {
            return undefined;
        }
        return parsed.href;
    } catch {
        return undefined;
    }
}

/**
 * Explicit local safety gate for `openbitfun:start`:
 * - Unpackaged dev builds remain callable from the trusted main frame.
 * - Packaged builds reject remote web-page starts unless explicitly opted in locally via env flag.
 */
export function isOpenBitFunStartAllowed(isPackaged: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
    if (!isPackaged) return true;
    return env.BAMBOOK_ALLOW_PACKAGED_OPENBITFUN === '1';
}

export const MAX_NOTIFICATION_LINK_LENGTH = 512;
export const MAX_ACTIVE_NATIVE_NOTIFICATIONS = 5;
export const MAX_NATIVE_NOTIFICATIONS_PER_WINDOW = 10;
export const NATIVE_NOTIFICATION_WINDOW_MS = 60_000;
export const NATIVE_NOTIFICATION_DEDUPE_MS = 3_000;
export const NATIVE_NOTIFICATION_TTL_MS = 45_000;

export type NativeNotificationLimitReason = 'too-many-active' | 'rate-limited' | 'duplicate';

export type NativeNotificationLimitDecision =
    | { allowed: true }
    | { allowed: false; reason: NativeNotificationLimitReason };

/**
 * Per-window sliding-window rate limiter, deduper, and active-count cap for
 * `notification:show-native` so a malfunctioning renderer cannot flood the OS
 * notification center.
 */
export function createNativeNotificationRateLimiter(
    options: {
        maxActive?: number;
        maxPerWindow?: number;
        windowMs?: number;
        dedupeWindowMs?: number;
        now?: () => number;
    } = {},
) {
    const maxActive = options.maxActive ?? MAX_ACTIVE_NATIVE_NOTIFICATIONS;
    const maxPerWindow = options.maxPerWindow ?? MAX_NATIVE_NOTIFICATIONS_PER_WINDOW;
    const windowMs = options.windowMs ?? NATIVE_NOTIFICATION_WINDOW_MS;
    const dedupeWindowMs = options.dedupeWindowMs ?? NATIVE_NOTIFICATION_DEDUPE_MS;
    const now = options.now ?? (() => performance.now());
    const windows = new Map<number, { timestamps: number[]; recentByKey: Map<string, number> }>();

    const pruneState = (state: { timestamps: number[]; recentByKey: Map<string, number> }, current: number) => {
        state.timestamps = state.timestamps.filter((ts) => ts <= current && current - ts < windowMs);
        for (const [key, ts] of state.recentByKey.entries()) {
            if (ts > current || current - ts >= dedupeWindowMs) {
                state.recentByKey.delete(key);
            }
        }
    };

    return {
        checkAndRecord(input: {
            senderId: number;
            activeCount: number;
            dedupeKey: string;
        }): NativeNotificationLimitDecision {
            const current = now();
            if (input.activeCount >= maxActive) {
                return { allowed: false, reason: 'too-many-active' };
            }

            let state = windows.get(input.senderId);
            if (!state) {
                state = { timestamps: [], recentByKey: new Map() };
                windows.set(input.senderId, state);
            }
            pruneState(state, current);

            if (state.timestamps.length >= maxPerWindow) {
                return { allowed: false, reason: 'rate-limited' };
            }
            if (state.recentByKey.has(input.dedupeKey)) {
                return { allowed: false, reason: 'duplicate' };
            }

            state.timestamps.push(current);
            state.recentByKey.set(input.dedupeKey, current);
            return { allowed: true };
        },
        clearSender(senderId: number): void {
            windows.delete(senderId);
        },
        clear(): void {
            windows.clear();
        },
    };
}

/**
 * Strict HTML entity escaping for dynamic text interpolated into HTML templates
 * or attribute values (`&`, `<`, `>`, `"`, `'`).
 */
export function escapeHtml(value: string): string {
    return String(value).replace(/[&<>"']/g, (ch) => {
        switch (ch) {
            case '&': return '&amp;';
            case '<': return '&lt;';
            case '>': return '&gt;';
            case '"': return '&quot;';
            case "'": return '&#39;';
            default: return ch;
        }
    });
}

/**
 * Builds the minimal sandbox-safe self-rescue error page for mainWindow load/crash
 * failures with strict HTML entity escaping, a restrictive CSP (`script-src` blocked
 * by `default-src 'none'`), and a plain `<a data-retry href="...">` link instead of
 * inline `onclick` JavaScript.
 */
export function buildLoadErrorHtml(options: {
    heading: string;
    reason: string;
    retryUrl: string;
}): string {
    let safeHref = '#';
    if (
        typeof options.retryUrl === 'string'
        && options.retryUrl.length > 0
        && options.retryUrl.trim() === options.retryUrl
        && !/[\u0000-\u001f\u007f]/.test(options.retryUrl)
    ) {
        try {
            const parsed = new URL(options.retryUrl);
            if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) {
                safeHref = escapeHtml(parsed.href);
            }
        } catch {
            safeHref = '#';
        }
    }
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">`
        + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`
        + `<title>Bambook</title></head>`
        + `<body style="-webkit-app-region:drag;margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;font:14px -apple-system,system-ui,sans-serif;color:#1d2a33;background:#f4f6f7">`
        + `<div style="font-size:16px;font-weight:600">${escapeHtml(options.heading)}</div>`
        + `<div style="color:#5b6b75">${escapeHtml(options.reason)}</div>`
        + `<a data-retry href="${safeHref}" style="-webkit-app-region:no-drag;display:inline-block;text-decoration:none;color:inherit;padding:7px 18px;border-radius:8px;border:1px solid #c5cfd4;background:#fff;font:inherit;cursor:pointer">重试</a>`
        + `</body></html>`;
}

/**
 * Validates `notification:show-native` links before storing or sending them back on click:
 * allows only same-app relative paths (`/orders?id=1`, never `//host`), hash routes (`#/orders`),
 * or absolute URLs matching `allowedOrigins` (returning canonical `parsed.href`).
 */
export function sanitizeNotificationLink(raw: unknown, allowedOrigins: readonly string[]): string | undefined {
    if (typeof raw !== 'string') return undefined;
    if (!raw || raw.trim() !== raw || raw.length > MAX_NOTIFICATION_LINK_LENGTH || /[\u0000-\u001f\u007f\\]/.test(raw)) {
        return undefined;
    }
    if (raw.startsWith('/')) {
        return raw.startsWith('//') ? undefined : raw;
    }
    if (raw.startsWith('#')) {
        return raw;
    }
    if (!isTrustedAppUrl(raw, allowedOrigins)) return undefined;
    return new URL(raw).href;
}

export const MAX_AGENT_PET_MOVE_DELTA = 2000;
export function clampAgentPetMoveDelta(delta: { dx?: unknown; dy?: unknown } | null | undefined): { dx: number; dy: number } {
    const clamp = (value: unknown) => {
        const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
        return Math.max(-MAX_AGENT_PET_MOVE_DELTA, Math.min(MAX_AGENT_PET_MOVE_DELTA, Math.round(n)));
    };
    return { dx: clamp(delta?.dx), dy: clamp(delta?.dy) };
}

export type WindowBounds = {
    x: number;
    y: number;
    width: number;
    height: number;
};

/**
 * Clamp a moved window's top-left origin so it stays within `workArea`.
 * If the window is larger than `workArea` on an axis, anchor it to `workArea`'s start edge.
 */
export function clampBoundsToWorkArea(bounds: WindowBounds, workArea: WindowBounds): WindowBounds {
    const maxX = workArea.x + Math.max(0, workArea.width - bounds.width);
    const maxY = workArea.y + Math.max(0, workArea.height - bounds.height);
    const x = Math.max(workArea.x, Math.min(maxX, Number.isFinite(bounds.x) ? Math.round(bounds.x) : workArea.x));
    const y = Math.max(workArea.y, Math.min(maxY, Number.isFinite(bounds.y) ? Math.round(bounds.y) : workArea.y));
    return {
        ...bounds,
        x,
        y,
    };
}

export const MAX_AGENT_PET_HIT_REGIONS = 64;
const MAX_AGENT_PET_COORD = 100_000;
export function normalizeAgentPetHitRegions(
    regions: unknown,
    bounds: { x: number; y: number },
): Array<{ x: number; y: number; width: number; height: number }> {
    if (!Array.isArray(regions)) return [];
    const clampOffset = (value: unknown): number | null => {
        if (typeof value !== 'number' || !Number.isFinite(value)) return null;
        return Math.max(-MAX_AGENT_PET_COORD, Math.min(MAX_AGENT_PET_COORD, Math.round(value)));
    };
    const clampSize = (value: unknown): number | null => {
        if (typeof value !== 'number' || !Number.isFinite(value)) return null;
        return Math.max(0, Math.min(MAX_AGENT_PET_COORD, Math.round(value)));
    };
    const out: Array<{ x: number; y: number; width: number; height: number }> = [];
    for (const raw of regions.slice(0, MAX_AGENT_PET_HIT_REGIONS)) {
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as Record<string, unknown>;
        const rx = clampOffset(r.x);
        const ry = clampOffset(r.y);
        const rw = clampSize(r.width);
        const rh = clampSize(r.height);
        if (rx === null || ry === null || rw === null || rh === null || rw <= 0 || rh <= 0) continue;
        out.push({ x: Math.round(bounds.x + rx), y: Math.round(bounds.y + ry), width: rw, height: rh });
    }
    return out;
}

/**
 * Default-deny permission request policy for Electron sessions:
 * only explicit audio capture (`media` with non-empty `mediaTypes` containing solely `audio`),
 * `clipboard-sanitized-write`, and `fullscreen` (for in-app `<video controls>` preview)
 * are granted, strictly for the trusted main window origin and main frame.
 */
export function isAllowedPermissionRequest(
    permission: string,
    requestUrl: string,
    allowedOrigins: readonly string[],
    options: { isMainWindow: boolean; isMainFrame?: boolean; mediaTypes?: readonly string[] },
): boolean {
    if (!options.isMainWindow) return false;
    if (options.isMainFrame === false) return false;
    if (!isTrustedAppUrl(requestUrl, allowedOrigins)) return false;
    if (permission === 'clipboard-sanitized-write') return true;
    if (permission === 'fullscreen') return true;
    if (permission === 'media') {
        const types = options.mediaTypes;
        if (Array.isArray(types) && types.length > 0) {
            return types.every((t) => t === 'audio');
        }
        return false;
    }
    return false;
}

/**
 * Default-deny policy for `session.defaultSession.setPermissionCheckHandler`,
 * reusing `isAllowedPermissionRequest` for the exact same allowlist and origin checks.
 */
export function isAllowedPermissionCheck(
    permission: string,
    requestingOrigin: string,
    allowedOrigins: readonly string[],
    options: {
        isMainWindow: boolean;
        isMainFrame?: boolean;
        requestingUrl?: string;
        securityOrigin?: string;
        embeddingOrigin?: string;
        mediaType?: string;
        macMicrophoneStatus?: string;
    },
): boolean {
    if (options.isMainFrame !== true) return false;
    if (options.embeddingOrigin) return false;
    if (requestingOrigin && !isTrustedAppUrl(requestingOrigin, allowedOrigins)) return false;
    if (options.securityOrigin && !isTrustedAppUrl(options.securityOrigin, allowedOrigins)) return false;
    if (
        permission === 'media'
        && (!options.mediaType || options.mediaType === 'audio')
        && (options.macMicrophoneStatus === 'denied' || options.macMicrophoneStatus === 'restricted')
    ) {
        return false;
    }
    const candidateUrl = options.requestingUrl || requestingOrigin || options.securityOrigin || '';
    const mediaTypes = typeof options.mediaType === 'string' && options.mediaType.length > 0
        ? [options.mediaType]
        : undefined;
    return isAllowedPermissionRequest(permission, candidateUrl, allowedOrigins, {
        isMainWindow: options.isMainWindow,
        isMainFrame: options.isMainFrame,
        mediaTypes,
    });
}

/**
 * Builds a minimal scrubbed environment for the unpackaged dev-only embedded server
 * so host credentials, SSH agent sockets, and cloud tokens are never inherited.
 */
export function buildEmbeddedServerEnv(hostEnv: NodeJS.ProcessEnv = process.env, fallbackHome = ''): NodeJS.ProcessEnv {
    const out: NodeJS.ProcessEnv = {
        PATH: hostEnv.PATH || '',
        HOME: hostEnv.HOME || fallbackHome,
        LANG: hostEnv.LANG || 'en_US.UTF-8',
        PORT: '8081',
        NODE_ENV: 'development',
    };
    for (const key of ['TMPDIR', 'USER', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'APPDATA', 'LOCALAPPDATA'] as const) {
        if (typeof hostEnv[key] === 'string' && hostEnv[key]) out[key] = hostEnv[key];
    }
    return out;
}

/**
 * Sync the initial Electron BrowserWindow background with OS light/dark theme
 * to prevent a cold-start white flash in dark mode.
 */
export function resolveWindowBackgroundColor(shouldUseDarkColors: boolean): string {
    return shouldUseDarkColors ? MIST_WINDOW_BG_DARK : MIST_WINDOW_BG_LIGHT;
}

/**
 * Strict loopback-only host + integer port validator for `server:health` IPC
 * to prevent SSRF to arbitrary hosts, metadata IPs, or malformed URLs.
 */
export function validateLoopbackHealthTarget(host: unknown, port: unknown): LoopbackHealthTarget {
    const rawHost = host === undefined ? 'localhost' : host;
    const rawPort = port === undefined ? 8081 : port;

    if (typeof rawHost !== 'string') {
        throw new Error('Invalid health check host');
    }
    const lowerHost = rawHost.toLowerCase();
    if (!ALLOWED_LOOPBACK_HOSTS.has(lowerHost)) {
        throw new Error('Health check host must be a loopback address');
    }
    const normalizedHost = (lowerHost === '[::1]' ? '::1' : lowerHost) as LoopbackHealthTarget['host'];

    if (typeof rawPort !== 'number' || !Number.isSafeInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
        throw new Error('Health check port must be an integer between 1 and 65535');
    }

    return { host: normalizedHost, port: rawPort };
}

/**
 * True only when `pageUrl` is a local `file://` URL resolving to the exact
 * expected local file path (ignoring query/hash, rejecting UNC hosts, userinfo,
 * null bytes, and path traversal).
 */
export function isAllowedFilePathUrl(pageUrl: string, expectedFilePath: string): boolean {
    if (typeof pageUrl !== 'string' || !pageUrl || typeof expectedFilePath !== 'string' || !expectedFilePath) {
        return false;
    }
    try {
        const parsed = new URL(pageUrl);
        if (parsed.protocol !== 'file:' || parsed.username || parsed.password) {
            return false;
        }
        if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') {
            return false;
        }
        const cleanUrl = new URL(parsed.href);
        cleanUrl.search = '';
        cleanUrl.hash = '';
        const actualPath = fileURLToPath(cleanUrl);
        if (actualPath.includes('\0')) return false;
        return path.resolve(actualPath) === path.resolve(expectedFilePath);
    } catch {
        return false;
    }
}

/**
 * Allowed URL predicate for mainWindow navigations (main frame, subframes, redirects, and IPC):
 * strictly requires an exact match against the trusted http(s) origins list, rejecting
 * blob:, file:, data:, javascript:, about:, userinfo credentials, control characters, and look-alike hosts.
 */
export function isTrustedAppUrl(pageUrl: string, allowedOrigins: readonly string[]): boolean {
    if (
        typeof pageUrl !== 'string'
        || !pageUrl
        || pageUrl.trim() !== pageUrl
        || /[\u0000-\u001f\u007f]/.test(pageUrl)
        || !Array.isArray(allowedOrigins)
        || allowedOrigins.length === 0
    ) {
        return false;
    }
    try {
        const parsed = new URL(pageUrl);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return false;
        }
        if (parsed.username || parsed.password) {
            return false;
        }
        return isTrustedOrigin(parsed.href, allowedOrigins);
    } catch {
        return false;
    }
}

export const MAX_EXTERNAL_URL_LENGTH = 2048;

/**
 * Parses and validates an external URL safe to hand off to `shell.openExternal`:
 * enforces a bounded length, forbids surrounding whitespace or control characters,
 * allows only `http:` / `https:`, and rejects embedded userinfo credentials.
 */
export function parseSafeExternalHttpUrl(raw: unknown): URL | null {
    if (
        typeof raw !== 'string'
        || !raw
        || raw.length > MAX_EXTERNAL_URL_LENGTH
        || raw.trim() !== raw
        || /[\u0000-\u001f\u007f]/.test(raw)
    ) {
        return null;
    }
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        if (parsed.username || parsed.password) {
            return null;
        }
        if (parsed.href.length > MAX_EXTERNAL_URL_LENGTH) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

export function isSafeExternalHttpUrl(raw: unknown): boolean {
    return parseSafeExternalHttpUrl(raw) !== null;
}

/**
 * Deduplicates external-browser opens when Electron emits both `will-frame-navigate`
 * (with `isMainFrame: true`) and `will-navigate` back-to-back for the same link click.
 */
export function createMainFrameExternalOpener(
    openOutside: (url: string) => void,
    options: { dedupeWindowMs?: number; now?: () => number } = {},
): (url: string) => void {
    const dedupeWindowMs = options.dedupeWindowMs ?? 50;
    const now = options.now ?? (() => Date.now());
    let lastUrl: string | null = null;
    let lastOpenedAt = -Infinity;
    return (url: string) => {
        const current = now();
        if (lastUrl === url && current - lastOpenedAt < dedupeWindowMs) {
            return;
        }
        lastUrl = url;
        lastOpenedAt = current;
        openOutside(url);
    };
}

export type MainWindowFrameNavigateDetails = {
    url: string;
    isMainFrame?: boolean;
    preventDefault: () => void;
};

/**
 * Allows `blob:` navigation strictly for trusted same-origin embedded subframes
 * (e.g. in-app PDF preview/print iframes created via `URL.createObjectURL`).
 * Rejects `blob:null/...`, `blob:file://...`, userinfo credentials, control chars,
 * foreign origins, and malformed `blob:` URLs.
 */
const BLOB_UUID_PATH_RE = /^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isAllowedSubframeBlobUrl(pageUrl: string, allowedOrigins: readonly string[]): boolean {
    if (
        typeof pageUrl !== 'string'
        || !pageUrl
        || /\s/.test(pageUrl)
        || /[\u0000-\u001f\u007f]/.test(pageUrl)
        || !pageUrl.startsWith('blob:')
        || !Array.isArray(allowedOrigins)
        || allowedOrigins.length === 0
    ) {
        return false;
    }
    const embedded = pageUrl.slice(5);
    if (!embedded || embedded.includes('\\')) return false;
    try {
        const parsed = new URL(embedded);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return false;
        }
        if (parsed.username || parsed.password || parsed.search || parsed.pathname.includes('//')) {
            return false;
        }
        if (!BLOB_UUID_PATH_RE.test(parsed.pathname)) {
            return false;
        }
        return isTrustedOrigin(parsed.href, allowedOrigins);
    } catch {
        return false;
    }
}

/**
 * Navigation guard for `mainWindow.webContents.on('will-frame-navigate')`.
 * Allows trusted app origins and same-origin subframe `blob:` URLs (PDF preview/print).
 * Blocks any untrusted frame (main frame or embedded iframe/subframe) via `preventDefault()`.
 * Only top-level main-frame navigations may be handed off to the external system browser;
 * blocked subframes are silently denied so embedded content cannot spam external URLs.
 */
export function handleMainWindowFrameNavigate(
    details: MainWindowFrameNavigateDetails,
    allowedOrigins: readonly string[],
    openMainFrameOutside?: (url: string) => void,
): boolean {
    if (isTrustedAppUrl(details.url, allowedOrigins)) {
        return true;
    }
    if (details.isMainFrame === false && isAllowedSubframeBlobUrl(details.url, allowedOrigins)) {
        return true;
    }
    details.preventDefault();
    if (details.isMainFrame === true && openMainFrameOutside) {
        openMainFrameOutside(details.url);
    }
    return false;
}

/**
 * Download guard for `session.defaultSession.on('will-download')`.
 * Requires a non-empty URL chain where every hop is either a trusted app origin
 * or a same-origin `blob:` URL (CSV/XLSX/PDF exports), blocking `<a download>`
 * or `data:` exfiltration/dropper downloads that bypass `will-navigate`.
 */
export function isAllowedDownloadUrlChain(
    urls: readonly unknown[],
    allowedOrigins: readonly string[],
): boolean {
    if (!Array.isArray(urls) || urls.length === 0 || !Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
        return false;
    }
    return urls.every((url) =>
        typeof url === 'string'
        && (isTrustedAppUrl(url, allowedOrigins) || isAllowedSubframeBlobUrl(url, allowedOrigins)),
    );
}

/**
 * Allowed URL predicate for the Agent Pet auxiliary window:
 * - In dev mode (`devUrl` set): exact origin match against `devUrl`.
 * - In prod mode: exact local `file://` match against the bundled renderer HTML.
 */
export function isTrustedAgentPetUrl(
    pageUrl: string,
    options: {
        rendererHtmlPath: string;
        devUrl?: string;
    },
): boolean {
    if (typeof pageUrl !== 'string' || !pageUrl) return false;
    if (options.devUrl) {
        let devOrigin: string;
        try {
            const parsedDev = new URL(options.devUrl);
            if (parsedDev.username || parsedDev.password) return false;
            devOrigin = parsedDev.origin;
        } catch {
            return false;
        }
        return isTrustedAppUrl(pageUrl, [devOrigin]);
    }
    return isAllowedFilePathUrl(pageUrl, options.rendererHtmlPath);
}

/**
 * Enforced fallback Content-Security-Policy applied in packaged Electron builds
 * for trusted-origin HTML documents whenever the origin does not already send an
 * enforced `Content-Security-Policy` header (e.g. while web Nginx is in Report-Only).
 * Disallows inline scripts, eval, and data: script/worklet URLs while preserving
 * same-origin modules/worklets, blob: PDF/media previews, and Cloudflare beacon.
 */
export const PACKAGED_FALLBACK_CSP =
    "default-src 'self'; base-uri 'self'; object-src 'none'; frame-src 'self' blob:; frame-ancestors 'self'; form-action 'self'; img-src 'self' data: blob: https:; media-src 'self' blob:; worker-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' https://static.cloudflareinsights.com; connect-src 'self' https: wss:";

export function mergePackagedFallbackCspHeaders(
    url: string,
    responseHeaders: Record<string, string[]> | undefined,
    allowedOrigins: readonly string[],
): Record<string, string[]> | undefined {
    if (!responseHeaders || !isTrustedAppUrl(url, allowedOrigins)) {
        return responseHeaders;
    }
    const hasEnforcedCsp = Object.keys(responseHeaders).some(
        (key) => key.toLowerCase() === 'content-security-policy',
    );
    if (hasEnforcedCsp) {
        return responseHeaders;
    }
    return {
        ...responseHeaders,
        'Content-Security-Policy': [PACKAGED_FALLBACK_CSP],
    };
}
