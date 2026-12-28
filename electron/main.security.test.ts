import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    buildEmbeddedServerEnv,
    buildLoadErrorHtml,
    clampAgentPetMoveDelta,
    clampBoundsToWorkArea,
    createNativeNotificationRateLimiter,
    createRenderProcessRecoveryController,
    ELECTRON_CHROME_CSS,
    ELECTRON_CHROME_STYLE_ID,
    escapeHtml,
    isAgentPetWindowSearch,
    isAllowedFilePathUrl,
    isAllowedPermissionCheck,
    isAllowedPermissionRequest,
    mergePackagedFallbackCspHeaders,
    PACKAGED_FALLBACK_CSP,
    isOpenBitFunStartAllowed,
    isTrustedAgentPetUrl,
    MAC_TRAFFIC_LIGHT_POSITION,
    MAX_ACTIVE_NATIVE_NOTIFICATIONS,
    MAX_AGENT_PET_HIT_REGIONS,
    MAX_AGENT_PET_MOVE_DELTA,
    MAX_NATIVE_NOTIFICATIONS_PER_WINDOW,
    MIST_WINDOW_BG_DARK,
    MIST_WINDOW_BG_LIGHT,
    NATIVE_NOTIFICATION_DEDUPE_MS,
    NATIVE_NOTIFICATION_WINDOW_MS,
    normalizeAgentPetHitRegions,
    RENDER_PROCESS_GONE_RECOVERY_REASON,
    resolveDevRendererUrl,
    resolveEnvSttModelDir,
    resolveElectronHostClasses,
    resolveMainWindowChromeOptions,
    resolveMainWindowWebPreferences,
    resolveWindowBackgroundColor,
    sanitizeNotificationLink,
    shouldRecoverRenderProcessGone,
    shouldRegisterDevGlobalShortcut,
    validateLoopbackHealthTarget,
} from './mainSecurity';
import { sanitizeLocalSttError } from './localSttGuard';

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

describe('Electron main security & UX hardening', () => {
    it('registers global hard-reload shortcut only in unpackaged dev mode with ELECTRON_RENDERER_URL', () => {
        expect(shouldRegisterDevGlobalShortcut('http://localhost:3000', false)).toBe(true);
        expect(shouldRegisterDevGlobalShortcut(undefined, false)).toBe(false);
        expect(shouldRegisterDevGlobalShortcut('', false)).toBe(false);
        expect(shouldRegisterDevGlobalShortcut('   ', false)).toBe(false);
        // Packaged production builds must never hijack Cmd/Ctrl+Shift+R even if env var is injected
        expect(shouldRegisterDevGlobalShortcut('http://localhost:3000', true)).toBe(false);
        expect(shouldRegisterDevGlobalShortcut(undefined, true)).toBe(false);
    });

    it('resolves Mist Atelier dark/light startup background color from OS theme', () => {
        expect(resolveWindowBackgroundColor(true)).toBe(MIST_WINDOW_BG_DARK);
        expect(resolveWindowBackgroundColor(false)).toBe(MIST_WINDOW_BG_LIGHT);
        expect(MIST_WINDOW_BG_DARK).not.toBe('#ffffff');
    });

    it('restricts server:health targets strictly to loopback hosts and integer ports 1..65535', () => {
        expect(validateLoopbackHealthTarget(undefined, undefined)).toEqual({ host: 'localhost', port: 8081 });
        expect(validateLoopbackHealthTarget('localhost', 8082)).toEqual({ host: 'localhost', port: 8082 });
        expect(validateLoopbackHealthTarget('LOCALHOST', 1)).toEqual({ host: 'localhost', port: 1 });
        expect(validateLoopbackHealthTarget('127.0.0.1', 65535)).toEqual({ host: '127.0.0.1', port: 65535 });
        expect(validateLoopbackHealthTarget('::1', 8081)).toEqual({ host: '::1', port: 8081 });
        expect(validateLoopbackHealthTarget('[::1]', 8081)).toEqual({ host: '::1', port: 8081 });

        const badHosts: unknown[] = [
            '',
            ' ',
            ' localhost',
            'localhost\r\n',
            '0.0.0.0',
            '127.0.0.2',
            '169.254.169.254',
            'evil.example',
            'localhost.evil.example',
            '127.0.0.1@evil.example',
            'localhost/admin?',
            'localhost:8081',
            '::ffff:127.0.0.1',
            null,
            12345,
        ];
        for (const host of badHosts) {
            expect(() => validateLoopbackHealthTarget(host, 8081), `host=${String(host)}`).toThrow();
        }

        const badPorts: unknown[] = [0, -1, 65536, 99999, 8081.5, Number.NaN, Infinity, '8081', '', null];
        for (const port of badPorts) {
            expect(() => validateLoopbackHealthTarget('localhost', port), `port=${String(port)}`).toThrow();
        }
    });

    it('allows only exact local renderer HTML or dev origin for agentPetWindow', () => {
        const rendererHtml = path.resolve('/Applications/Bambook.app/Contents/Resources/app/out/renderer/index.html');
        const expectedFileUrl = pathToFileURL(rendererHtml).href;

        // Production mode (no devUrl)
        expect(isTrustedAgentPetUrl(`${expectedFileUrl}?bambookAgentPet=1`, { rendererHtmlPath: rendererHtml })).toBe(true);
        expect(isTrustedAgentPetUrl(`${expectedFileUrl}?bambookAgentPet=1#top`, { rendererHtmlPath: rendererHtml })).toBe(true);
        for (const bad of [
            'https://bambook.sylway.cloud/?bambookAgentPet=1',
            'https://evil.example/',
            'http://localhost:3000/?bambookAgentPet=1',
            'file:///etc/passwd',
            'file://evil-host/share/index.html',
            `${pathToFileURL(path.resolve('/Applications/Bambook.app/Contents/Resources/app/out/renderer/other.html')).href}`,
            `${expectedFileUrl.replace('index.html', '../main/main.js')}`,
            'javascript:alert(1)',
            'data:text/html,<script>alert(1)</script>',
        ]) {
            expect(isTrustedAgentPetUrl(bad, { rendererHtmlPath: rendererHtml }), `prod url=${bad}`).toBe(false);
        }

        // Dev mode (devUrl set)
        const devUrl = 'http://localhost:3000/';
        expect(isTrustedAgentPetUrl('http://localhost:3000/?bambookAgentPet=1&hideViteOverlay=1', { rendererHtmlPath: rendererHtml, devUrl })).toBe(true);
        for (const bad of [
            `${expectedFileUrl}?bambookAgentPet=1`,
            'http://localhost:3001/?bambookAgentPet=1',
            'https://evil.example/',
            'http://user:pass@localhost:3000/',
            'javascript:alert(1)',
        ]) {
            expect(isTrustedAgentPetUrl(bad, { rendererHtmlPath: rendererHtml, devUrl }), `dev url=${bad}`).toBe(false);
        }
    });

    it('restricts file:// URLs strictly to the exact expected local file path', () => {
        const expectedPath = path.resolve('/tmp/bambook-local-page.html');
        const expectedUrl = pathToFileURL(expectedPath).href;

        expect(isAllowedFilePathUrl(expectedUrl, expectedPath)).toBe(true);
        expect(isAllowedFilePathUrl(`${expectedUrl}#page=1`, expectedPath)).toBe(true);

        for (const bad of [
            pathToFileURL(path.resolve('/tmp/bambook-other.html')).href,
            'file:///etc/passwd',
            'file:///tmp/bambook-local-page.html/../../etc/passwd',
            'file://evil-host/tmp/bambook-local-page.html',
            'https://evil.example/exfil',
            'http://127.0.0.1:8081/api/health',
            'data:text/html,<h1>spoof</h1>',
            'javascript:alert(1)',
            'about:blank',
        ]) {
            expect(isAllowedFilePathUrl(bad, expectedPath), `file url=${bad}`).toBe(false);
        }
    });

    it('hardens electron/main.ts IPC guards, window navigation locks, dev-only shortcut, and removes dead bambookInvoice bridge', () => {
        const mainSrc = fs.readFileSync(path.resolve(__dirname, 'main.ts'), 'utf8');
        const preloadSrc = fs.readFileSync(path.resolve(__dirname, 'preload.ts'), 'utf8');
        const securitySrc = fs.readFileSync(path.resolve(__dirname, 'mainSecurity.ts'), 'utf8');

        // 1. Every agent-os:* handler (handle or on) must validate trusted sender frame right at entry
        const agentOsHandlers = [...mainSrc.matchAll(/ipcMain\.(handle|on)\(\s*'(agent-os:[^']+)'[\s\S]*?\n\}\);/g)];
        expect(agentOsHandlers.length).toBeGreaterThanOrEqual(10);
        for (const match of agentOsHandlers) {
            const channel = match[2];
            const body = match[0];
            expect(
                body,
                `IPC handler ${channel} must validate trusted main or agentPet frame`,
            ).toMatch(/requireTrustedMainFrame|requireTrustedAgentPetFrame|requireTrustedMainOrPetFrame|trustedAgentPetFrame/);
        }
        // Unused fire-and-forget move-pet-window-by listener must stay removed
        expect(mainSrc).not.toContain("ipcMain.on('agent-os:move-pet-window-by'");

        // 1b. P1-5 & P2-14 gates in electron/main.ts
        expect(mainSrc).toContain('resolveDevRendererUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL)');
        expect(mainSrc).not.toMatch(/createAgentPetWindow\('1',\s*process\.env\.ELECTRON_RENDERER_URL\)/);
        // Legacy broken agent pet window IPC must stay disabled
        const openPetMatch = mainSrc.match(/ipcMain\.handle\(\s*'agent-os:open-pet-window'[\s\S]*?\n\}\);/);
        expect(openPetMatch).not.toBeNull();
        expect(openPetMatch![0]).toContain("return { ok: false, reason: 'disabled' };");
        expect(openPetMatch![0]).not.toContain('createAgentPetWindow(');
        expect(mainSrc).not.toContain("'npx'");
        expect(mainSrc).toContain('buildEmbeddedServerEnv(process.env');
        expect(mainSrc).toContain('process.kill(-pid');
        expect(mainSrc).toContain('isOpenBitFunStartAllowed(app.isPackaged, process.env)');
        expect(mainSrc).toContain("if (app.isPackaged) throw new Error('Embedded server is disabled in packaged builds')");
        expect(mainSrc).toContain("if (app.isPackaged) throw new Error('Hard reload IPC is disabled in packaged builds')");
        expect(mainSrc).toContain('sanitizeNotificationLink(payload?.link, TRUSTED_ORIGINS)');
        expect(mainSrc).toContain('clampAgentPetMoveDelta(delta)');
        expect(mainSrc).toContain('normalizeAgentPetHitRegions(regions, bounds)');
        expect(mainSrc).toContain('sendToTrustedWindow(window, \'agent-os:activity\'');
        expect(mainSrc).toContain("will-attach-webview");
        expect(mainSrc).toContain('setPermissionRequestHandler');
        expect(mainSrc).toContain('setPermissionCheckHandler');
        expect(mainSrc).toContain('isAllowedPermissionCheck(');
        expect(mainSrc).toContain('resolveEnvSttModelDir(app.isPackaged, process.env.BAMBOOK_STT_MODEL_DIR)');
        expect(mainSrc).toContain('clampBoundsToWorkArea(');
        expect(mainSrc).toContain('activeNotifications.add(notification)');
        expect(mainSrc).toContain("notification.once('close', releaseNotification)");
        expect(mainSrc).toContain("notification.once('failed', releaseNotification)");
        expect(mainSrc).toContain('activeNotifications.clear()');
        expect(mainSrc).toContain('createNativeNotificationRateLimiter()');
        expect(mainSrc).toContain('notificationRateLimiter.checkAndRecord(');
        expect(mainSrc).toContain('notificationRateLimiter.clear()');
        expect(mainSrc).toContain('clearActiveNotifications()');
        expect(mainSrc).toContain('NATIVE_NOTIFICATION_TTL_MS');
        expect(mainSrc).toContain('releaseTimer.unref?.()');
        expect(mainSrc).toContain('activeNotificationTimers.delete(notification)');
        expect(mainSrc).toContain("mainWindow.webContents.once('destroyed'");
        expect(mainSrc).toContain('notificationRateLimiter.clearSender(mainSenderId)');
        expect(mainSrc).toContain('JSON.stringify([title, body, link ?? \'\'])');
        expect(mainSrc).toContain('buildLoadErrorHtml({ heading, reason, retryUrl })');
        expect(mainSrc).not.toContain("onclick=\"location.href=");
        expect(mainSrc).not.toContain("value.replace(/[<>&\"'`]/g, '')");
        expect(mainSrc).toContain('clearAgentPetHitTestTimer()');
        expect(mainSrc).toContain('if (normalized.length > 0)');
        expect(mainSrc).toContain('if (hasSingleInstanceLock)');
        expect(mainSrc.indexOf("app.setPath('userData', path.join(app.getPath('appData'), BAMBOOK_UI_LAB_USER_DATA_DIR))"))
            .toBeGreaterThan(-1);
        expect(mainSrc.indexOf("app.setPath('userData', path.join(app.getPath('appData'), BAMBOOK_UI_LAB_USER_DATA_DIR))"))
            .toBeLessThan(mainSrc.indexOf('app.whenReady().then('));
        expect(preloadSrc).not.toContain('BambookDbBridge');
        expect(mainSrc).toContain('shell.openExternal(parsed.href)');
        expect(mainSrc).not.toContain('shell.openExternal(url)');
        expect(mainSrc).toContain('isTrustedAppUrl(candidateRetryUrl, TRUSTED_ORIGINS)');

        // 2. Global shortcut gated by dev-only helper
        expect(mainSrc).toContain("shouldRegisterDevGlobalShortcut(devUrl, app.isPackaged)");

        // 3. agentPetWindow navigation/subframe/window-open locks
        expect(mainSrc).toContain('isTrustedAgentPetUrl');
        expect((mainSrc.match(/setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/g) || []).length).toBeGreaterThanOrEqual(1);
        expect((mainSrc.match(/will-frame-navigate/g) || []).length).toBeGreaterThanOrEqual(1);

        // 4. Dead zero-caller bambookInvoice bridge & invoice:save-pdf IPC are completely removed
        expect(preloadSrc).not.toContain('bambookInvoice');
        expect(preloadSrc).not.toContain('BambookInvoiceBridge');
        expect(preloadSrc).not.toContain('invoice:save-pdf');
        expect(mainSrc).not.toContain('invoice:save-pdf');
        expect(mainSrc).not.toContain('bambook-invoice-');
        expect(mainSrc).not.toContain('isAllowedPrintWindowUrl');
        expect(mainSrc).not.toContain('printToPDF');
        expect(securitySrc).not.toContain('isAllowedPrintWindowUrl');

        // 5. server:health validates loopback target & avoids URL string interpolation
        expect(mainSrc).toContain('validateLoopbackHealthTarget(host, port)');
        expect(mainSrc).not.toContain('http://${host}:${port}/api/health');

        // 6. Dark startup background synced with nativeTheme
        expect(mainSrc).toContain('resolveWindowBackgroundColor(nativeTheme.shouldUseDarkColors)');
        expect(mainSrc).not.toContain("backgroundColor: '#ffffff'");

        // 7. Native window chrome & sandbox baseline wired without hidden-button traps
        expect(mainSrc).toContain('resolveMainWindowChromeOptions(process.platform)');
        expect(mainSrc).toContain('resolveMainWindowWebPreferences(');
        expect(mainSrc).not.toContain('setWindowButtonVisibility(false)');
        expect(mainSrc).not.toContain('sandbox: false');
        expect(mainSrc).toContain('mainWindow.setWindowButtonVisibility(true)');

        // Main BrowserWindow constructor block must never use bare `frame: false`
        const mainWinBlock = mainSrc.match(/mainWindow = new BrowserWindow\(\{[\s\S]*?\}\);/);
        expect(mainWinBlock).not.toBeNull();
        expect(mainWinBlock![0]).not.toContain('frame: false');

        // 8. render-process-gone crash recovery controller wired on mainWindow
        expect(mainSrc).toContain('createRenderProcessRecoveryController()');
        expect(mainSrc).toContain('RENDER_PROCESS_GONE_RECOVERY_REASON');
        expect(mainSrc).toContain('showLoadError(RENDER_PROCESS_GONE_RECOVERY_REASON');

        // 9. Sandboxed preload must never pull Node built-ins (`node:*`) or mainSecurity
        expect(preloadSrc).not.toMatch(/from\s+['"]node:/);
        expect(preloadSrc).not.toMatch(/from\s+['"]\.\/mainSecurity['"]/);
        expect(preloadSrc).toContain("from 'electron'");
    });

    it('resolves safe native window chrome across macOS, Windows, and Linux without bare frameless traps', () => {
        const macOpts = resolveMainWindowChromeOptions('darwin');
        expect(macOpts).toEqual({
            frame: true,
            titleBarStyle: 'hiddenInset',
            trafficLightPosition: { ...MAC_TRAFFIC_LIGHT_POSITION },
        });
        expect('titleBarStyle' in macOpts).toBe(true);
        if ('titleBarStyle' in macOpts) {
            expect(macOpts.titleBarStyle).toBe('hiddenInset');
            expect(macOpts.trafficLightPosition.x).toBeGreaterThan(0);
            expect(macOpts.trafficLightPosition.y).toBeGreaterThan(0);
            // Fits cleanly inside the 76px collapsed Mist sidebar (52px traffic lights + 2*x <= 76)
            expect(macOpts.trafficLightPosition.x * 2 + 52).toBeLessThanOrEqual(76);
        }

        for (const platform of ['win32', 'linux', 'freebsd'] as NodeJS.Platform[]) {
            const opts = resolveMainWindowChromeOptions(platform);
            expect(opts, `platform=${platform}`).toEqual({
                frame: true,
                autoHideMenuBar: true,
            });
            expect(opts.frame).toBe(true);
        }

        const prefs = resolveMainWindowWebPreferences('/app/out/preload/preload.js');
        expect(prefs).toEqual({
            preload: '/app/out/preload/preload.js',
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
        });
    });

    it('resolves Electron host classes, Agent Pet search guard, and drag/no-drag chrome CSS', () => {
        expect(resolveElectronHostClasses('darwin')).toEqual(['is-electron', 'is-electron-mac']);
        expect(resolveElectronHostClasses('win32')).toEqual(['is-electron', 'is-electron-win']);
        expect(resolveElectronHostClasses('linux')).toEqual(['is-electron', 'is-electron-linux']);

        expect(isAgentPetWindowSearch('?bambookAgentPet=1')).toBe(true);
        expect(isAgentPetWindowSearch('?foo=1&bambookAgentPet=classic')).toBe(true);
        expect(isAgentPetWindowSearch('')).toBe(false);
        expect(isAgentPetWindowSearch('?view=orders')).toBe(false);
        expect(isAgentPetWindowSearch('?bambookAgentPet=')).toBe(false);
        expect(isAgentPetWindowSearch(undefined)).toBe(false);

        // macOS traffic-light safe inset for .mist-brand & .mist-auth-brand
        expect(ELECTRON_CHROME_CSS).toContain('html.is-electron-mac .mist-side > .mist-brand');
        expect(ELECTRON_CHROME_CSS).toContain('html.is-electron-mac .mist-auth-brand');
        // Drag regions on topbar & brand
        expect(ELECTRON_CHROME_CSS).toContain('.mist-topbar');
        expect(ELECTRON_CHROME_CSS).toContain('.mist-brand');
        expect(ELECTRON_CHROME_CSS).toContain('-webkit-app-region: drag');
        // Strict no-drag on every interactive control & collapsed brand trigger
        expect(ELECTRON_CHROME_CSS).toContain('-webkit-app-region: no-drag');
        for (const selector of [
            '.mist-brand[role="button"]',
            'button',
            'a',
            'input',
            'select',
            'textarea',
            '[role="button"]',
            '[tabindex]',
            '.mist-search',
            '.mist-nav-item',
            '.mist-pill',
            '.mist-side-toggle',
        ]) {
            expect(ELECTRON_CHROME_CSS, `missing no-drag selector ${selector}`).toContain(selector);
        }
    });

    it('recovers abnormal render-process-gone crashes while ignoring clean-exit, destroyed windows, and crash loops', () => {
        expect(RENDER_PROCESS_GONE_RECOVERY_REASON).toBe('页面运行异常退出，请点击重试恢复');

        expect(shouldRecoverRenderProcessGone({ reason: 'clean-exit' })).toBe(false);
        expect(shouldRecoverRenderProcessGone({ reason: 'crashed' }, { isDestroyed: true })).toBe(false);
        expect(shouldRecoverRenderProcessGone(null)).toBe(false);
        expect(shouldRecoverRenderProcessGone(undefined)).toBe(false);
        expect(shouldRecoverRenderProcessGone({ reason: '' })).toBe(false);

        for (const reason of ['crashed', 'oom', 'killed', 'abnormal-exit', 'launch-failed', 'integrity-failure']) {
            expect(shouldRecoverRenderProcessGone({ reason }), `reason=${reason}`).toBe(true);
        }

        let nowMs = 1000;
        const controller = createRenderProcessRecoveryController({
            maxAttempts: 3,
            windowMs: 15_000,
            now: () => nowMs,
        });

        const recoverCalls: number[] = [];
        // clean-exit never triggers recovery
        expect(controller.attempt({ reason: 'clean-exit' }, false, () => recoverCalls.push(1))).toBe(false);
        // destroyed window never triggers recovery
        expect(controller.attempt({ reason: 'crashed' }, true, () => recoverCalls.push(2))).toBe(false);
        expect(recoverCalls).toEqual([]);

        // Synchronous re-entrancy is blocked
        let innerAttemptResult: boolean | null = null;
        expect(
            controller.attempt({ reason: 'crashed' }, false, () => {
                recoverCalls.push(10);
                innerAttemptResult = controller.attempt({ reason: 'crashed' }, false, () => recoverCalls.push(999));
            }),
        ).toBe(true);
        expect(innerAttemptResult).toBe(false);
        expect(recoverCalls).toEqual([10]);

        // Rapid burst up to maxAttempts=3 succeeds, 4th within window is suppressed
        nowMs += 500;
        expect(controller.attempt({ reason: 'oom' }, false, () => recoverCalls.push(20))).toBe(true);
        nowMs += 500;
        expect(controller.attempt({ reason: 'killed' }, false, () => recoverCalls.push(30))).toBe(true);
        nowMs += 500;
        expect(controller.attempt({ reason: 'crashed' }, false, () => recoverCalls.push(40))).toBe(false);
        expect(recoverCalls).toEqual([10, 20, 30]);

        // After window elapses, recovery is allowed again
        nowMs += 15_000;
        expect(controller.attempt({ reason: 'crashed' }, false, () => recoverCalls.push(50))).toBe(true);
        expect(recoverCalls).toEqual([10, 20, 30, 50]);

        // Explicit reset (after trusted did-finish-load) clears attempt history immediately
        controller.reset();
        expect(controller.attempt({ reason: 'crashed' }, false, () => recoverCalls.push(60))).toBe(true);
        expect(recoverCalls).toEqual([10, 20, 30, 50, 60]);
    });

    describe('preload.ts main-frame chrome style injection & Agent Pet isolation', () => {
        const originalIsMainFrame = Object.getOwnPropertyDescriptor(process, 'isMainFrame');
        const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
        const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');

        function createMockDom() {
            const htmlClasses = new Set<string>();
            const stylesById = new Map<string, { id: string; textContent: string }>();
            const appendedStyles: Array<{ id: string; textContent: string }> = [];

            const head = {
                appendChild(el: { id: string; textContent: string }) {
                    stylesById.set(el.id, el);
                    appendedStyles.push(el);
                    return el;
                },
            };

            const mockDocument = {
                documentElement: {
                    classList: {
                        add: (...tokens: string[]) => tokens.forEach((t) => htmlClasses.add(t)),
                        has: (token: string) => htmlClasses.has(token),
                    },
                    appendChild: head.appendChild,
                },
                body: {
                    classList: { add: vi.fn() },
                },
                head,
                getElementById: (id: string) => stylesById.get(id) ?? null,
                createElement: (tag: string) => ({ tagName: tag.toUpperCase(), id: '', textContent: '' }),
                querySelectorAll: () => [],
            };

            return { htmlClasses, stylesById, appendedStyles, mockDocument };
        }

        afterEach(() => {
            exposeInMainWorldMock.mockReset();
            ipcInvokeMock.mockReset();
            ipcOnMock.mockReset();
            ipcSendMock.mockReset();
            ipcRemoveListenerMock.mockReset();
            if (originalIsMainFrame) Object.defineProperty(process, 'isMainFrame', originalIsMainFrame);
            else delete (process as unknown as Record<string, unknown>).isMainFrame;
            if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
            if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
            else delete (globalThis as unknown as Record<string, unknown>).window;
            if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
            else delete (globalThis as unknown as Record<string, unknown>).document;
        });

        it('injects idempotent Electron chrome style matching ELECTRON_CHROME_CSS on main frame (macOS & Windows) and preserves bambookWindow API', async () => {
            for (const [platform, expectedPlatformClass] of [
                ['darwin', 'is-electron-mac'],
                ['win32', 'is-electron-win'],
                ['linux', 'is-electron-linux'],
            ] as const) {
                exposeInMainWorldMock.mockReset();
                const listeners = new Map<string, Array<() => void>>();
                const { htmlClasses, stylesById, appendedStyles, mockDocument } = createMockDom();

                Object.defineProperty(process, 'isMainFrame', { value: true, configurable: true, writable: true });
                Object.defineProperty(process, 'platform', { value: platform, configurable: true, writable: true });
                Object.defineProperty(globalThis, 'window', {
                    value: {
                        location: { search: '' },
                        addEventListener: (type: string, cb: () => void) => {
                            const list = listeners.get(type) ?? [];
                            list.push(cb);
                            listeners.set(type, list);
                        },
                    },
                    configurable: true,
                    writable: true,
                });
                Object.defineProperty(globalThis, 'document', {
                    value: mockDocument,
                    configurable: true,
                    writable: true,
                });

                vi.resetModules();
                await import('./preload');

                // Backward-compatible window.bambookWindow API stays intact
                const windowBridgeCall = exposeInMainWorldMock.mock.calls.find(([key]) => key === 'bambookWindow');
                expect(windowBridgeCall, `platform=${platform}`).toBeDefined();
                expect(Object.keys(windowBridgeCall![1] as Record<string, unknown>)).toEqual([
                    'setTrafficLights',
                    'minimize',
                    'toggleMaximize',
                    'close',
                    'isFullScreen',
                    'onFullScreenChange',
                ]);

                const domReadyHandlers = listeners.get('DOMContentLoaded') ?? [];
                expect(domReadyHandlers.length).toBeGreaterThanOrEqual(1);
                domReadyHandlers.forEach((fn) => fn());
                // Idempotent if fired again
                domReadyHandlers.forEach((fn) => fn());

                expect(htmlClasses.has('is-electron')).toBe(true);
                expect(htmlClasses.has(expectedPlatformClass)).toBe(true);
                expect(appendedStyles).toHaveLength(1);
                const injected = stylesById.get(ELECTRON_CHROME_STYLE_ID);
                expect(injected).toBeDefined();
                expect(injected!.textContent).toBe(ELECTRON_CHROME_CSS);
            }
        });

        it('does not inject main-window chrome style or is-electron classes inside Agent Pet window', async () => {
            const listeners = new Map<string, Array<() => void>>();
            const { htmlClasses, stylesById, appendedStyles, mockDocument } = createMockDom();

            Object.defineProperty(process, 'isMainFrame', { value: true, configurable: true, writable: true });
            Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true, writable: true });
            Object.defineProperty(globalThis, 'window', {
                value: {
                    location: { search: '?bambookAgentPet=1' },
                    addEventListener: (type: string, cb: () => void) => {
                        const list = listeners.get(type) ?? [];
                        list.push(cb);
                        listeners.set(type, list);
                    },
                },
                configurable: true,
                writable: true,
            });
            Object.defineProperty(globalThis, 'document', {
                value: mockDocument,
                configurable: true,
                writable: true,
            });
            // Provide minimal MutationObserver for installAgentPetRendererErrorBridge
            const origMutationObserver = globalThis.MutationObserver;
            (globalThis as unknown as Record<string, unknown>).MutationObserver = class {
                observe() {}
            };

            try {
                vi.resetModules();
                await import('./preload');
                (listeners.get('DOMContentLoaded') ?? []).forEach((fn) => fn());

                expect(htmlClasses.has('is-electron')).toBe(false);
                expect(htmlClasses.has('is-electron-mac')).toBe(false);
                expect(stylesById.get(ELECTRON_CHROME_STYLE_ID)).toBeUndefined();
                expect(appendedStyles).toHaveLength(0);
            } finally {
                if (origMutationObserver) globalThis.MutationObserver = origMutationObserver;
                else delete (globalThis as unknown as Record<string, unknown>).MutationObserver;
            }
        });
    });

    it('enforces P1-5 and P2-14 guards for dev URL, openbitfun, embedded env, links, pet bounds, permissions, and STT errors', () => {
        // resolveDevRendererUrl ignores env in packaged builds and rejects non-http(s)/userinfo
        expect(resolveDevRendererUrl(true, 'http://localhost:3000/')).toBeUndefined();
        expect(resolveDevRendererUrl(false, 'http://localhost:3000/')).toBe('http://localhost:3000/');
        expect(resolveDevRendererUrl(false, 'file:///etc/passwd')).toBeUndefined();
        expect(resolveDevRendererUrl(false, 'http://u:p@localhost:3000/')).toBeUndefined();

        // resolveEnvSttModelDir ignores BAMBOOK_STT_MODEL_DIR in packaged builds
        expect(resolveEnvSttModelDir(true, '/tmp/custom-stt')).toBeUndefined();
        expect(resolveEnvSttModelDir(false, '  /tmp/custom-stt  ')).toBe('/tmp/custom-stt');
        expect(resolveEnvSttModelDir(false, '   ')).toBeUndefined();
        expect(resolveEnvSttModelDir(false, '/tmp/bad\0path')).toBeUndefined();

        // openbitfun:start disabled in packaged builds unless explicitly opted in locally
        expect(isOpenBitFunStartAllowed(false, {})).toBe(true);
        expect(isOpenBitFunStartAllowed(true, {})).toBe(false);
        expect(isOpenBitFunStartAllowed(true, { BAMBOOK_ALLOW_PACKAGED_OPENBITFUN: '0' })).toBe(false);
        expect(isOpenBitFunStartAllowed(true, { BAMBOOK_ALLOW_PACKAGED_OPENBITFUN: '1' })).toBe(true);

        // buildEmbeddedServerEnv strips host secrets
        const env = buildEmbeddedServerEnv({ PATH: '/bin', HOME: '/h', AWS_SECRET_ACCESS_KEY: 'top-secret', JWT_SECRET: 'jwt', MIST_MAIL_CREDENTIAL_KEY: 'mail' });
        expect(env.PATH).toBe('/bin');
        expect(env.NODE_ENV).toBe('development');
        expect(env.PORT).toBe('8081');
        expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
        expect(env.JWT_SECRET).toBeUndefined();
        expect(env.MIST_MAIL_CREDENTIAL_KEY).toBeUndefined();

        // sanitizeNotificationLink allows relative, hash, and trusted origins only
        const allowed = ['https://bambook.sylway.cloud'];
        expect(sanitizeNotificationLink('/orders?id=1', allowed)).toBe('/orders?id=1');
        expect(sanitizeNotificationLink('#/approvals', allowed)).toBe('#/approvals');
        expect(sanitizeNotificationLink('https://bambook.sylway.cloud/mail', allowed)).toBe('https://bambook.sylway.cloud/mail');
        for (const bad of ['//evil.example', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'https://evil.example/', 'https://bambook.sylway.cloud/\r\n', 'x'.repeat(600)]) {
            expect(sanitizeNotificationLink(bad, allowed), `link=${bad}`).toBeUndefined();
        }

        // clampAgentPetMoveDelta clamps NaN/Infinity and extreme offsets
        expect(clampAgentPetMoveDelta({ dx: Number.NaN, dy: Number.POSITIVE_INFINITY })).toEqual({ dx: 0, dy: 0 });
        expect(clampAgentPetMoveDelta({ dx: 99999, dy: -99999 })).toEqual({ dx: MAX_AGENT_PET_MOVE_DELTA, dy: -MAX_AGENT_PET_MOVE_DELTA });

        // normalizeAgentPetHitRegions caps array length and filters invalid boxes
        const many = Array.from({ length: MAX_AGENT_PET_HIT_REGIONS + 20 }, (_, i) => ({ x: i, y: i, width: 10, height: 10 }));
        expect(normalizeAgentPetHitRegions(many, { x: 100, y: 200 })).toHaveLength(MAX_AGENT_PET_HIT_REGIONS);
        expect(normalizeAgentPetHitRegions([{ x: 0, y: 0, width: 0, height: 10 }, { x: Number.NaN, y: 0, width: 10, height: 10 }], { x: 0, y: 0 })).toEqual([]);

        // Permission request lockdown: audio-only media & sanitized clipboard on trusted main window only
        expect(isAllowedPermissionRequest('media', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: true, mediaTypes: ['audio'] })).toBe(true);
        expect(isAllowedPermissionRequest('media', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: true, mediaTypes: ['video'] })).toBe(false);
        expect(isAllowedPermissionRequest('media', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: true, mediaTypes: ['audio', 'video'] })).toBe(false);
        expect(isAllowedPermissionRequest('media', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: true, mediaTypes: [] })).toBe(false);
        expect(isAllowedPermissionRequest('media', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: true })).toBe(false);
        expect(isAllowedPermissionRequest('media', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: true, isMainFrame: false, mediaTypes: ['audio'] })).toBe(false);
        expect(isAllowedPermissionRequest('clipboard-sanitized-write', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: true, isMainFrame: true })).toBe(true);
        expect(isAllowedPermissionRequest('fullscreen', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: true, isMainFrame: true })).toBe(true);
        expect(isAllowedPermissionRequest('fullscreen', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: true, isMainFrame: false })).toBe(false);
        expect(isAllowedPermissionRequest('fullscreen', 'https://evil.example/', allowed, { isMainWindow: true, isMainFrame: true })).toBe(false);
        expect(isAllowedPermissionRequest('fullscreen', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: false, isMainFrame: true })).toBe(false);
        expect(isAllowedPermissionRequest('geolocation', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: true })).toBe(false);
        expect(isAllowedPermissionRequest('media', 'https://evil.example/', allowed, { isMainWindow: true, mediaTypes: ['audio'] })).toBe(false);
        expect(isAllowedPermissionRequest('media', 'https://bambook.sylway.cloud/', allowed, { isMainWindow: false, mediaTypes: ['audio'] })).toBe(false);

        // setPermissionCheckHandler policy: default deny, reuses strict allowlist
        expect(isAllowedPermissionCheck('media', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            requestingUrl: 'https://bambook.sylway.cloud/assistant',
            securityOrigin: 'https://bambook.sylway.cloud/',
            mediaType: 'audio',
        })).toBe(true);
        expect(isAllowedPermissionCheck('clipboard-sanitized-write', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            requestingUrl: 'https://bambook.sylway.cloud/',
        })).toBe(true);
        expect(isAllowedPermissionCheck('media', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            requestingUrl: 'https://bambook.sylway.cloud/',
        })).toBe(false);
        expect(isAllowedPermissionCheck('media', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            requestingUrl: 'https://bambook.sylway.cloud/',
            mediaType: 'video',
        })).toBe(false);
        expect(isAllowedPermissionCheck('media', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            requestingUrl: 'https://bambook.sylway.cloud/',
            mediaType: 'unknown',
        })).toBe(false);
        expect(isAllowedPermissionCheck('media', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: false,
            isMainFrame: true,
            requestingUrl: 'https://bambook.sylway.cloud/',
            mediaType: 'audio',
        })).toBe(false);
        expect(isAllowedPermissionCheck('media', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: false,
            requestingUrl: 'https://bambook.sylway.cloud/',
            mediaType: 'audio',
        })).toBe(false);
        expect(isAllowedPermissionCheck('media', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            requestingUrl: 'https://bambook.sylway.cloud/',
            embeddingOrigin: 'https://evil.example',
            mediaType: 'audio',
        })).toBe(false);
        expect(isAllowedPermissionCheck('media', 'https://evil.example', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            requestingUrl: 'https://bambook.sylway.cloud/',
            mediaType: 'audio',
        })).toBe(false);
        expect(isAllowedPermissionCheck('notifications', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            requestingUrl: 'https://bambook.sylway.cloud/',
        })).toBe(false);
        expect(isAllowedPermissionCheck('geolocation', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            requestingUrl: 'https://bambook.sylway.cloud/',
        })).toBe(false);
        expect(isAllowedPermissionCheck('media', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            requestingUrl: 'https://bambook.sylway.cloud/',
            securityOrigin: 'https://evil.example/',
            mediaType: 'audio',
        })).toBe(false);

        // clampBoundsToWorkArea clamps pet window movement within display work area bounds
        expect(clampBoundsToWorkArea({ x: 100, y: 120, width: 200, height: 180 }, { x: 0, y: 24, width: 1440, height: 876 }))
            .toEqual({ x: 100, y: 120, width: 200, height: 180 });
        expect(clampBoundsToWorkArea({ x: 1600, y: 1200, width: 200, height: 180 }, { x: 0, y: 24, width: 1440, height: 876 }))
            .toEqual({ x: 1240, y: 720, width: 200, height: 180 });
        expect(clampBoundsToWorkArea({ x: -300, y: -50, width: 200, height: 180 }, { x: 0, y: 24, width: 1440, height: 876 }))
            .toEqual({ x: 0, y: 24, width: 200, height: 180 });
        expect(clampBoundsToWorkArea({ x: -2500, y: -20, width: 300, height: 200 }, { x: -1920, y: 0, width: 1920, height: 1080 }))
            .toEqual({ x: -1920, y: 0, width: 300, height: 200 });
        expect(clampBoundsToWorkArea({ x: 100, y: 100, width: 1600, height: 1000 }, { x: 0, y: 24, width: 1440, height: 876 }))
            .toEqual({ x: 0, y: 24, width: 1600, height: 1000 });
        expect(clampBoundsToWorkArea({ x: Number.NaN, y: Number.POSITIVE_INFINITY, width: 200, height: 180 }, { x: 10, y: 24, width: 1440, height: 876 }))
            .toEqual({ x: 10, y: 24, width: 200, height: 180 });

        // sanitizeLocalSttError strips absolute paths and raw sherpa-onnx failures
        expect(sanitizeLocalSttError(new Error('Failed to load /Users/alice/models/encoder.int8.onnx'), '本地 STT 启动失败')).toBe('本地 STT 启动失败');
        expect(sanitizeLocalSttError(new Error('sherpa-onnx C++ runtime_error: bad tensor'), '本地 STT 启动失败')).toBe('本地 STT 启动失败');
        expect(sanitizeLocalSttError(new Error('本地 STT 会话不存在或已结束'), '本地 STT 启动失败')).toBe('本地 STT 会话不存在或已结束');
    });

    it('enforces native notification rate limits, dedupe window, and active concurrency cap per sender window', () => {
        let clock = 1_000_000;
        const limiter = createNativeNotificationRateLimiter({ now: () => clock });

        // Active concurrency cap blocks immediately
        expect(limiter.checkAndRecord({
            senderId: 1,
            activeCount: MAX_ACTIVE_NATIVE_NOTIFICATIONS,
            dedupeKey: 'cap-hit',
        })).toEqual({ allowed: false, reason: 'too-many-active' });

        // Duplicate notification inside dedupe window is rejected
        expect(limiter.checkAndRecord({ senderId: 1, activeCount: 0, dedupeKey: 'same' })).toEqual({ allowed: true });
        clock += 500;
        expect(limiter.checkAndRecord({ senderId: 1, activeCount: 1, dedupeKey: 'same' }))
            .toEqual({ allowed: false, reason: 'duplicate' });

        // Allowed again once dedupe window elapses
        clock += NATIVE_NOTIFICATION_DEDUPE_MS;
        expect(limiter.checkAndRecord({ senderId: 1, activeCount: 1, dedupeKey: 'same' })).toEqual({ allowed: true });

        // Fill remaining sliding window slots for sender 1
        for (let i = 2; i < MAX_NATIVE_NOTIFICATIONS_PER_WINDOW; i += 1) {
            expect(limiter.checkAndRecord({ senderId: 1, activeCount: 0, dedupeKey: `msg-${i}` })).toEqual({ allowed: true });
        }
        expect(limiter.checkAndRecord({ senderId: 1, activeCount: 0, dedupeKey: 'overflow' }))
            .toEqual({ allowed: false, reason: 'rate-limited' });

        // Independent sender window is not blocked by sender 1
        expect(limiter.checkAndRecord({ senderId: 2, activeCount: 0, dedupeKey: 'overflow' })).toEqual({ allowed: true });

        // Sliding window resets after NATIVE_NOTIFICATION_WINDOW_MS
        clock += NATIVE_NOTIFICATION_WINDOW_MS + 1;
        expect(limiter.checkAndRecord({ senderId: 1, activeCount: 0, dedupeKey: 'after-reset' })).toEqual({ allowed: true });

        // Clock rollback: future timestamps (ts > current) are pruned cleanly instead of locking out sender
        clock = 500;
        expect(limiter.checkAndRecord({ senderId: 1, activeCount: 0, dedupeKey: 'after-reset' })).toEqual({ allowed: true });

        // clearSender resets only target window; clear resets all
        limiter.clearSender(1);
        expect(limiter.checkAndRecord({ senderId: 1, activeCount: 0, dedupeKey: 'after-reset' })).toEqual({ allowed: true });
        limiter.clear();
        expect(limiter.checkAndRecord({ senderId: 2, activeCount: 0, dedupeKey: 'overflow' })).toEqual({ allowed: true });
    });

    it('escapes HTML entities strictly and removes inline onclick in buildLoadErrorHtml', () => {
        expect(escapeHtml(`<script>alert("x&y'z")</script>`))
            .toBe('&lt;script&gt;alert(&quot;x&amp;y&#39;z&quot;)&lt;/script&gt;');

        const html = buildLoadErrorHtml({
            heading: `<b>标题 & "引号" '单引'</b>`,
            reason: `<img src=x onerror="alert(1)">`,
            retryUrl: 'https://bambook.sylway.cloud/?a=1&b=2',
        });
        expect(html).toContain('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">');
        expect(html).toContain('&lt;b&gt;标题 &amp; &quot;引号&quot; &#39;单引&#39;&lt;/b&gt;');
        expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
        expect(html).toContain('<a data-retry href="https://bambook.sylway.cloud/?a=1&amp;b=2"');
        expect(html).not.toContain('onclick=');
        expect(html).not.toContain('<script');
        expect(html).not.toContain('<img ');

        // Defense-in-depth: non-http(s), credentialed, padded, or control-char URLs degrade to safe '#'
        for (const badUrl of [
            'javascript:alert(1)',
            'data:text/html,<script>1</script>',
            'file:///etc/passwd',
            'https://u:p@bambook.sylway.cloud/',
            ' https://bambook.sylway.cloud/',
            'https://bambook.sylway.cloud/ ',
            'https://bambook.sylway.cloud/\r\n',
            'https://bambook.sylway.cloud/\u0000',
        ]) {
            const safeHtml = buildLoadErrorHtml({ heading: 'err', reason: 'r', retryUrl: badUrl });
            expect(safeHtml, `badUrl=${badUrl}`).toContain('<a data-retry href="#"');
        }
    });

    it('Wave D1: wires macOS mic entitlements/TCC, will-prevent-unload, will-quit cleanup, and packaged CSP fallback', () => {
        const mainSrc = fs.readFileSync(path.resolve(__dirname, 'main.ts'), 'utf8');
        const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
        const entitlements = fs.readFileSync(path.resolve(__dirname, '../build/entitlements.mac.plist'), 'utf8');

        // macOS TCC mic description + Hardened Runtime audio-input entitlement
        expect(pkg.build.mac.hardenedRuntime).toBe(true);
        expect(pkg.build.mac.entitlements).toBe('build/entitlements.mac.plist');
        expect(pkg.build.mac.extendInfo.NSMicrophoneUsageDescription).toBeTruthy();
        expect(entitlements).toContain('com.apple.security.device.audio-input');
        expect(mainSrc).toContain("askForMediaAccess('microphone')");

        // Dirty-form unload confirmation & teardown moved from before-quit to will-quit
        expect(mainSrc).toContain("mainWindow.webContents.on('will-prevent-unload'");
        expect(mainSrc).toContain("app.on('will-quit'");
        expect(mainSrc).not.toContain("app.on('before-quit'");
        expect(mainSrc).toContain('Boolean(event.senderFrame)');
        expect(mainSrc).toContain('mergePackagedFallbackCspHeaders');

        // Packaged CSP fallback injects enforced header only for trusted origins lacking one
        const allowed = ['https://bambook.sylway.cloud'];
        const headers = { 'content-type': ['text/html'] };
        const merged = mergePackagedFallbackCspHeaders('https://bambook.sylway.cloud/', headers, allowed);
        expect(merged?.['Content-Security-Policy']).toEqual([PACKAGED_FALLBACK_CSP]);
        expect(PACKAGED_FALLBACK_CSP).not.toContain("'unsafe-eval'");
        expect(PACKAGED_FALLBACK_CSP).toContain("script-src 'self'");
        expect(PACKAGED_FALLBACK_CSP).not.toMatch(/script-src[^;]*'unsafe-inline'/);

        const existing = { 'content-security-policy': ["default-src 'self'"] };
        expect(mergePackagedFallbackCspHeaders('https://bambook.sylway.cloud/', existing, allowed)).toBe(existing);
        expect(mergePackagedFallbackCspHeaders('https://evil.example/', headers, allowed)).toBe(headers);
    });

    it('Wave Z1: Z1-07 honors macOS TCC microphone denied/restricted status & Z1-08 re-locks zoom on did-finish-load and zoom-changed', () => {
        const allowed = ['https://bambook.sylway.cloud'];
        expect(isAllowedPermissionCheck('media', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            mediaType: 'audio',
            macMicrophoneStatus: 'denied',
        })).toBe(false);
        expect(isAllowedPermissionCheck('media', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            mediaType: 'audio',
            macMicrophoneStatus: 'restricted',
        })).toBe(false);
        expect(isAllowedPermissionCheck('media', 'https://bambook.sylway.cloud', allowed, {
            isMainWindow: true,
            isMainFrame: true,
            mediaType: 'audio',
            macMicrophoneStatus: 'granted',
        })).toBe(true);

        const mainSrc = fs.readFileSync(path.resolve(__dirname, 'main.ts'), 'utf8');
        expect(mainSrc).toContain("systemPreferences.getMediaAccessStatus('microphone')");
        expect(mainSrc).toContain("window.webContents.on('did-finish-load', applyZoomLock)");
        expect(mainSrc).toContain("window.webContents.on('zoom-changed'");
    });
});
