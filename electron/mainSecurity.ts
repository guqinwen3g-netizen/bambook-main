import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTrustedOrigin } from './appOrigin';

/** Mist Atelier light/dark canvas background colors (synced with styles/mist/tokens.css). */
export const MIST_WINDOW_BG_LIGHT = '#F2F5F7';
export const MIST_WINDOW_BG_DARK = '#0C1629';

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
        return isTrustedOrigin(pageUrl, [devOrigin]);
    }
    return isAllowedFilePathUrl(pageUrl, options.rendererHtmlPath);
}

/**
 * Allowed URL predicate for the hidden invoice PDF print window:
 * only the exact temporary HTML file generated for that print job.
 */
export function isAllowedPrintWindowUrl(pageUrl: string, tempHtmlPath: string): boolean {
    return isAllowedFilePathUrl(pageUrl, tempHtmlPath);
}
