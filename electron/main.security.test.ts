import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    isAllowedFilePathUrl,
    isTrustedAgentPetUrl,
    MIST_WINDOW_BG_DARK,
    MIST_WINDOW_BG_LIGHT,
    resolveWindowBackgroundColor,
    shouldRegisterDevGlobalShortcut,
    validateLoopbackHealthTarget,
} from './mainSecurity';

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
        expect(agentOsHandlers.length).toBeGreaterThanOrEqual(11);
        for (const match of agentOsHandlers) {
            const channel = match[2];
            const body = match[0];
            expect(
                body,
                `IPC handler ${channel} must validate trusted main or agentPet frame`,
            ).toMatch(/requireTrustedMainFrame|requireTrustedAgentPetFrame|requireTrustedMainOrPetFrame|trustedAgentPetFrame/);
        }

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
    });
});
