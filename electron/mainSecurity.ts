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
 * Navigation guard for `mainWindow.webContents.on('will-frame-navigate')`.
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
    details.preventDefault();
    if (details.isMainFrame === true && openMainFrameOutside) {
        openMainFrameOutside(details.url);
    }
    return false;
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
