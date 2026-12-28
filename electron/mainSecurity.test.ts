import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createMainFrameExternalOpener,
    handleMainWindowFrameNavigate,
    isSafeExternalHttpUrl,
    isTrustedAppUrl,
    MAX_EXTERNAL_URL_LENGTH,
    parseSafeExternalHttpUrl,
} from './mainSecurity';

const { exposeInMainWorldMock, ipcInvokeMock, ipcOnMock, ipcSendMock, ipcRemoveListenerMock } = vi.hoisted(() => ({
    exposeInMainWorldMock: vi.fn(),
    ipcInvokeMock: vi.fn(),
    ipcOnMock: vi.fn(),
    ipcSendMock: vi.fn(),
    ipcRemoveListenerMock: vi.fn(),
}));

vi.mock('electron', () => ({
    contextBridge: {
        exposeInMainWorld: exposeInMainWorldMock,
    },
    ipcRenderer: {
        invoke: ipcInvokeMock,
        on: ipcOnMock,
        send: ipcSendMock,
        removeListener: ipcRemoveListenerMock,
    },
}));

describe('Electron mainWindow subframe navigation & preload main-frame isolation', () => {
    const trustedOrigins = ['https://bambook.sylway.cloud', 'http://localhost:3000'];

    it('isTrustedAppUrl allows only exact trusted http(s) origins and rejects blob/file/data/look-alike URLs', () => {
        expect(isTrustedAppUrl('https://bambook.sylway.cloud/', trustedOrigins)).toBe(true);
        expect(isTrustedAppUrl('https://bambook.sylway.cloud/orders?id=1#detail', trustedOrigins)).toBe(true);
        expect(isTrustedAppUrl('https://bambook.sylway.cloud:443/app', trustedOrigins)).toBe(true);
        expect(isTrustedAppUrl('http://localhost:3000/?view=assistant', trustedOrigins)).toBe(true);

        const untrustedUrls = [
            '',
            ' https://bambook.sylway.cloud/',
            'https://bambook.sylway.cloud/\r\n',
            'https://bambook.sylway.cloud/\u0000',
            'https://evil.example/',
            'https://bambook.sylway.cloud.evil.example/',
            'http://bambook.sylway.cloud/',
            'https://bambook.sylway.cloud:8443/',
            'https://user:pass@bambook.sylway.cloud/',
            'https://user@bambook.sylway.cloud/',
            // Critical: URL.origin unwraps blob: URLs to the inner origin, so protocol check must reject it
            'blob:https://bambook.sylway.cloud/12345678-1234-1234-1234-1234567890ab',
            'blob:http://localhost:3000/1234',
            'file:///etc/passwd',
            'data:text/html,<script>alert(1)</script>',
            'javascript:alert(1)',
            'about:blank',
            'about:srcdoc',
            'chrome://settings',
            'devtools://devtools/bundled/inspector.html',
            'not-a-valid-url',
        ];

        for (const url of untrustedUrls) {
            expect(isTrustedAppUrl(url, trustedOrigins), `url=${url}`).toBe(false);
        }
        expect(isTrustedAppUrl('https://bambook.sylway.cloud/', [])).toBe(false);
    });

    it('isSafeExternalHttpUrl / parseSafeExternalHttpUrl allow only bounded http(s) URLs without userinfo or control chars', () => {
        expect(isSafeExternalHttpUrl('https://example.com/docs?a=1#top')).toBe(true);
        expect(isSafeExternalHttpUrl('http://localhost:3000/callback')).toBe(true);
        expect(parseSafeExternalHttpUrl('https://example.com/path')?.href).toBe('https://example.com/path');

        const atLimit = `https://example.com/${'a'.repeat(MAX_EXTERNAL_URL_LENGTH - 'https://example.com/'.length)}`;
        expect(atLimit.length).toBe(MAX_EXTERNAL_URL_LENGTH);
        expect(isSafeExternalHttpUrl(atLimit)).toBe(true);

        const overLimit = `${atLimit}x`;
        expect(isSafeExternalHttpUrl(overLimit)).toBe(false);

        for (const bad of [
            '',
            null,
            undefined,
            123,
            ' https://example.com/',
            'https://example.com/\r\n',
            'https://example.com/\u0000',
            'https://user:pass@example.com/',
            'https://user@example.com/',
            'https://:pass@example.com/',
            `https://example.com/${'é'.repeat(500)}`,
            'file:///etc/passwd',
            'javascript:alert(1)',
            'data:text/html,<script>alert(1)</script>',
            'blob:https://example.com/1234',
            'ftp://example.com/file',
            'not-a-url',
        ]) {
            expect(isSafeExternalHttpUrl(bad), `url=${String(bad)}`).toBe(false);
            expect(parseSafeExternalHttpUrl(bad), `parsed=${String(bad)}`).toBeNull();
        }
    });

    it('handleMainWindowFrameNavigate blocks untrusted subframe navigations without opening external browser', () => {
        const openOutside = vi.fn();

        // Trusted subframe navigation is allowed
        const trustedPrevent = vi.fn();
        expect(
            handleMainWindowFrameNavigate(
                { url: 'https://bambook.sylway.cloud/preview', isMainFrame: false, preventDefault: trustedPrevent },
                trustedOrigins,
                openOutside,
            ),
        ).toBe(true);
        expect(trustedPrevent).not.toHaveBeenCalled();
        expect(openOutside).not.toHaveBeenCalled();

        // Trusted same-origin subframe blob: URLs (PDF preview/print) are allowed
        for (const allowedBlob of [
            'blob:https://bambook.sylway.cloud/12345678-1234-1234-1234-1234567890ab',
            'blob:http://localhost:3000/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
            'blob:https://bambook.sylway.cloud/12345678-1234-1234-1234-1234567890ab#toolbar=1',
        ]) {
            const preventDefault = vi.fn();
            expect(
                handleMainWindowFrameNavigate(
                    { url: allowedBlob, isMainFrame: false, preventDefault },
                    trustedOrigins,
                    openOutside,
                ),
                `allowed subframe blob url=${allowedBlob}`,
            ).toBe(true);
            expect(preventDefault).not.toHaveBeenCalled();
            expect(openOutside).not.toHaveBeenCalled();
        }

        // Main-frame blob: navigation is ALWAYS rejected (even same-origin)
        const mainBlobPrevent = vi.fn();
        expect(
            handleMainWindowFrameNavigate(
                { url: 'blob:https://bambook.sylway.cloud/12345678-1234-1234-1234-1234567890ab', isMainFrame: true, preventDefault: mainBlobPrevent },
                trustedOrigins,
                openOutside,
            ),
        ).toBe(false);
        expect(mainBlobPrevent).toHaveBeenCalledTimes(1);
        expect(openOutside).toHaveBeenCalledTimes(1);
        openOutside.mockClear();

        // Untrusted subframe navigations are blocked and must NEVER spawn external browser tabs
        for (const badUrl of [
            'https://evil.example/phish',
            'blob:https://evil.example/12345678-1234-1234-1234-1234567890ab',
            'blob:http://bambook.sylway.cloud/downgraded',
            'blob:https://bambook.sylway.cloud:8443/wrong-port',
            'blob:https://user:pass@bambook.sylway.cloud/12345678-1234-1234-1234-1234567890ab',
            'blob:https://bambook.sylway.cloud/injected-svg',
            'blob: https://bambook.sylway.cloud/12345678-1234-1234-1234-1234567890ab',
            'BLOB:https://bambook.sylway.cloud/12345678-1234-1234-1234-1234567890ab',
            'blob:https://bambook.sylway.cloud/12345678-1234-1234-1234-1234567890ab?evil=1',
            'blob:https://bambook.sylway.cloud//evil.com',
            'blob:null/12345678-1234-1234-1234-1234567890ab',
            'blob:file:///etc/passwd',
            'blob:not-a-valid-url',
            'blob:',
            'data:text/html,<iframe src="x">',
            'file:///etc/passwd',
            'javascript:alert(1)',
        ]) {
            const preventDefault = vi.fn();
            expect(
                handleMainWindowFrameNavigate(
                    { url: badUrl, isMainFrame: false, preventDefault },
                    trustedOrigins,
                    openOutside,
                ),
                `blocked subframe url=${badUrl}`,
            ).toBe(false);
            expect(preventDefault).toHaveBeenCalledTimes(1);
        }
        expect(openOutside).not.toHaveBeenCalled();

        // Missing isMainFrame fails closed for blob: URLs
        const unknownFrameBlobPrevent = vi.fn();
        expect(
            handleMainWindowFrameNavigate(
                { url: 'blob:https://bambook.sylway.cloud/12345678-1234-1234-1234-1234567890ab', preventDefault: unknownFrameBlobPrevent },
                trustedOrigins,
                openOutside,
            ),
        ).toBe(false);
        expect(unknownFrameBlobPrevent).toHaveBeenCalledTimes(1);
        expect(openOutside).not.toHaveBeenCalled();

        // Untrusted main-frame navigation is blocked and handed off to external browser opener
        const mainPrevent = vi.fn();
        expect(
            handleMainWindowFrameNavigate(
                { url: 'https://external.example/docs', isMainFrame: true, preventDefault: mainPrevent },
                trustedOrigins,
                openOutside,
            ),
        ).toBe(false);
        expect(mainPrevent).toHaveBeenCalledTimes(1);
        expect(openOutside).toHaveBeenCalledTimes(1);
        expect(openOutside).toHaveBeenCalledWith('https://external.example/docs');
    });

    it('createMainFrameExternalOpener deduplicates back-to-back will-frame-navigate + will-navigate calls', () => {
        let nowMs = 1000;
        const openOutside = vi.fn();
        const opener = createMainFrameExternalOpener(openOutside, {
            dedupeWindowMs: 50,
            now: () => nowMs,
        });

        opener('https://external.example/report');
        nowMs += 5;
        opener('https://external.example/report');
        expect(openOutside).toHaveBeenCalledTimes(1);

        // Different URL opens immediately
        opener('https://external.example/other');
        expect(openOutside).toHaveBeenCalledTimes(2);

        // Same URL after dedupe window opens again
        nowMs += 60;
        opener('https://external.example/other');
        expect(openOutside).toHaveBeenCalledTimes(3);
    });

    describe('preload.ts non-main-frame zero exposure', () => {
        const originalIsMainFrame = Object.getOwnPropertyDescriptor(process, 'isMainFrame');
        const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

        afterEach(() => {
            exposeInMainWorldMock.mockReset();
            ipcInvokeMock.mockReset();
            ipcOnMock.mockReset();
            ipcSendMock.mockReset();
            ipcRemoveListenerMock.mockReset();
            if (originalIsMainFrame) {
                Object.defineProperty(process, 'isMainFrame', originalIsMainFrame);
            } else {
                delete (process as unknown as Record<string, unknown>).isMainFrame;
            }
            if (originalWindow) {
                Object.defineProperty(globalThis, 'window', originalWindow);
            } else {
                delete (globalThis as Record<string, unknown>).window;
            }
        });

        it('skips ALL contextBridge exposures and DOM listeners when process.isMainFrame is false', async () => {
            const addEventListenerMock = vi.fn();
            Object.defineProperty(globalThis, 'window', {
                value: {
                    location: { search: '' },
                    addEventListener: addEventListenerMock,
                },
                configurable: true,
                writable: true,
            });
            Object.defineProperty(process, 'isMainFrame', {
                value: false,
                configurable: true,
                writable: true,
            });

            vi.resetModules();
            await import('./preload');

            expect(exposeInMainWorldMock).not.toHaveBeenCalled();
            expect(addEventListenerMock).not.toHaveBeenCalled();
            expect(ipcOnMock).not.toHaveBeenCalled();
            expect(ipcSendMock).not.toHaveBeenCalled();
            expect(ipcInvokeMock).not.toHaveBeenCalled();
        });

        it('fails closed with zero exposure when process.isMainFrame is undefined', async () => {
            const addEventListenerMock = vi.fn();
            Object.defineProperty(globalThis, 'window', {
                value: {
                    location: { search: '' },
                    addEventListener: addEventListenerMock,
                },
                configurable: true,
                writable: true,
            });
            Object.defineProperty(process, 'isMainFrame', {
                value: undefined,
                configurable: true,
                writable: true,
            });

            vi.resetModules();
            await import('./preload');

            expect(exposeInMainWorldMock).not.toHaveBeenCalled();
            expect(addEventListenerMock).not.toHaveBeenCalled();
        });

        it('exposes the full bridge surface when process.isMainFrame is true', async () => {
            const addEventListenerMock = vi.fn();
            Object.defineProperty(globalThis, 'window', {
                value: {
                    location: { search: '' },
                    addEventListener: addEventListenerMock,
                },
                configurable: true,
                writable: true,
            });
            Object.defineProperty(process, 'isMainFrame', {
                value: true,
                configurable: true,
                writable: true,
            });

            vi.resetModules();
            await import('./preload');

            const exposedKeys = exposeInMainWorldMock.mock.calls.map(([key]) => key);
            expect(exposedKeys).toEqual([
                'bambook',
                'bambookWindow',
                'bambookNotification',
                'bambookOpenBitFun',
                'bambookServer',
                'bambookLocalSTT',
                'bambookAgent',
            ]);
            expect(addEventListenerMock).toHaveBeenCalledWith('DOMContentLoaded', expect.any(Function));
        });
    });

    it('wires mainWindow will-frame-navigate, isTrustedAppUrl, and STT lifecycle hooks in electron/main.ts', () => {
        const mainSrc = fs.readFileSync(path.resolve(__dirname, 'main.ts'), 'utf8');
        const preloadSrc = fs.readFileSync(path.resolve(__dirname, 'preload.ts'), 'utf8');

        // Both agentPetWindow and mainWindow attach will-frame-navigate
        expect((mainSrc.match(/will-frame-navigate/g) || []).length).toBeGreaterThanOrEqual(2);
        expect(mainSrc).toContain("mainWindow.webContents.on('will-frame-navigate'");
        expect(mainSrc).toContain('handleMainWindowFrameNavigate(details, TRUSTED_ORIGINS, openMainFrameOutside)');
        expect(mainSrc).toContain('isTrustedAppUrl(event.senderFrame.url, TRUSTED_ORIGINS)');

        // Local STT singleton manager and webContents/before-quit cleanup are wired
        expect(mainSrc).toContain('new LocalSttSessionManager(');
        expect(mainSrc).toContain('bindWebContentsSttCleanup(mainWindow.webContents, mainWindow, localSttManager)');
        expect(mainSrc).toContain('localSttManager.dispose()');

        // Preload guards entry with process.isMainFrame !== true before any exposeInMainWorld
        const mainFrameGuardIdx = preloadSrc.indexOf('if (process.isMainFrame !== true)');
        const firstExposeIdx = preloadSrc.indexOf('contextBridge.exposeInMainWorld');
        expect(mainFrameGuardIdx).toBeGreaterThan(-1);
        expect(firstExposeIdx).toBeGreaterThan(mainFrameGuardIdx);

        // No mistWorkspace value-import in electron
        expect(mainSrc).not.toContain('mistWorkspace');
        expect(preloadSrc).not.toContain('mistWorkspace');

        // Wave W1 P2-10: notification clicks queue a TTL-bounded pending link pulled on subscribe
        // instead of attaching an uncapped did-finish-load listener that races React mount.
        expect(mainSrc).toContain("ipcMain.handle('notification:consume-pending-link'");
        expect(mainSrc).toContain('PENDING_NOTIFICATION_LINK_TTL_MS');
        expect(preloadSrc).toContain("ipcRenderer.invoke('notification:consume-pending-link')");
        expect(mainSrc).not.toContain("created.webContents.on('did-finish-load', onLoaded)");
    });
});
