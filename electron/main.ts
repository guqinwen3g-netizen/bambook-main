// Bambook — Electron main process entry.
//
// Responsibilities at this stage (B1):
//   • Create a single BrowserWindow with hardened defaults.
//   • In dev, load the Vite dev server URL injected by electron-vite as
//     `process.env.ELECTRON_RENDERER_URL`.
//   • In prod, load the built renderer from `out/renderer/index.html`.
//   • Standard macOS lifecycle (re-create window on activate, quit on
//     window-all-closed except darwin).
//
// The Express backend (server/) and IPC handlers will be wired in B5/B8.
// This file deliberately stays minimal so the skeleton is auditable.

import { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeTheme, Notification, screen, session, shell, systemPreferences, type Rectangle } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { OpenBitFunRuntime, WORKBENCH_URL } from '../scripts/openbitfun-runtime.mjs';
import { resolveBambookIconPath } from './brandAssets';
import { desktopAppOrigin, trustedOrigins } from './appOrigin';
import {
    buildEmbeddedServerEnv,
    buildLoadErrorHtml,
    clampAgentPetMoveDelta,
    clampBoundsToWorkArea,
    createMainFrameExternalOpener,
    createNativeNotificationRateLimiter,
    createRenderProcessRecoveryController,
    handleMainWindowFrameNavigate,
    isAllowedDownloadUrlChain,
    isAllowedPermissionCheck,
    isAllowedPermissionRequest,
    isOpenBitFunStartAllowed,
    isTrustedAgentPetUrl,
    isTrustedAppUrl,
    mergePackagedFallbackCspHeaders,
    NATIVE_NOTIFICATION_TTL_MS,
    normalizeAgentPetHitRegions,
    parseSafeExternalHttpUrl,
    RENDER_PROCESS_GONE_RECOVERY_REASON,
    resolveDevRendererUrl,
    resolveEnvSttModelDir,
    resolveMainWindowChromeOptions,
    resolveMainWindowWebPreferences,
    resolveWindowBackgroundColor,
    sanitizeNotificationLink,
    shouldRecoverRenderProcessGone,
    shouldRegisterDevGlobalShortcut,
    validateLoopbackHealthTarget,
} from './mainSecurity';
import {
    bindWebContentsSttCleanup,
    LOCAL_STT_DEFAULT_SAMPLE_RATE,
    LocalSttSessionManager,
    type LocalSttRecognizerConfig,
    type SherpaOnlineRecognizer,
} from './localSttGuard';

let openbitfunRuntime: OpenBitFunRuntime | null = null;


type SherpaOnnxModule = {
    createOnlineRecognizer: (config: Record<string, unknown>) => SherpaOnlineRecognizer;
    version?: string;
};

const LOCAL_STT_MODEL_RELATIVE_DIR = path.join('models', 'stt', 'paraformer-zh-en-int8');
let sherpaOnnxModule: SherpaOnnxModule | null = null;

function loadSherpaOnnx(): SherpaOnnxModule {
    if (!sherpaOnnxModule) {
        sherpaOnnxModule = require('sherpa-onnx') as SherpaOnnxModule;
    }
    return sherpaOnnxModule;
}

function resolveLocalSttModelDir(): string {
    const envModelDir = resolveEnvSttModelDir(app.isPackaged, process.env.BAMBOOK_STT_MODEL_DIR);
    const candidates = [
        ...(envModelDir ? [envModelDir] : []),
        path.join(process.resourcesPath, LOCAL_STT_MODEL_RELATIVE_DIR),
        path.resolve(app.getAppPath(), LOCAL_STT_MODEL_RELATIVE_DIR),
        path.resolve(__dirname, '../../', LOCAL_STT_MODEL_RELATIVE_DIR),
    ];
    for (const candidate of candidates) {
        if (
            fsSync.existsSync(path.join(candidate, 'encoder.int8.onnx')) &&
            fsSync.existsSync(path.join(candidate, 'decoder.int8.onnx')) &&
            fsSync.existsSync(path.join(candidate, 'tokens.txt'))
        ) {
            return candidate;
        }
    }
    return candidates[0];
}

function getLocalSttModelStatus() {
    const modelDir = resolveLocalSttModelDir();
    const files = {
        encoder: path.join(modelDir, 'encoder.int8.onnx'),
        decoder: path.join(modelDir, 'decoder.int8.onnx'),
        tokens: path.join(modelDir, 'tokens.txt'),
    };
    return {
        modelDir,
        files,
        exists: Object.values(files).every(file => fsSync.existsSync(file)),
    };
}

function createLocalSttRecognizer(config: LocalSttRecognizerConfig): SherpaOnlineRecognizer {
    const sherpa = loadSherpaOnnx();
    return sherpa.createOnlineRecognizer({
        featConfig: {
            sampleRate: config.sampleRate,
            featureDim: 80,
        },
        modelConfig: {
            paraformer: {
                encoder: config.encoder,
                decoder: config.decoder,
            },
            tokens: config.tokens,
            numThreads: Math.max(1, Math.min(4, os.cpus().length || 1)),
            provider: 'cpu',
            debug: 0,
            modelType: 'paraformer',
            modelingUnit: 'cjkchar',
        },
        decodingMethod: 'greedy_search',
        enableEndpoint: 1,
        rule1MinTrailingSilence: 1.2,
        rule2MinTrailingSilence: 0.8,
        rule3MinUtteranceLength: 20,
    });
}

const localSttManager = new LocalSttSessionManager({
    createRecognizer: createLocalSttRecognizer,
});



let mainWindow: BrowserWindow | null = null;
let agentPetWindow: BrowserWindow | null = null;

const AGENT_PET_HIT_TEST_INTERVAL_MS = 50;

type AgentActivitySnapshot = {
    active: boolean;
    source?: 'assistant' | 'pet-preview' | 'system';
    label?: string;
    detail?: string;
};

type AgentPetRendererErrorPayload = {
    message: string;
    stack?: string;
    source?: string;
};

let agentActivitySnapshot: AgentActivitySnapshot = {
    active: false,
    source: 'system',
    label: 'Agent OS 待命',
};
const agentPetHitRegions = new WeakMap<BrowserWindow, Rectangle[]>();
const agentPetMousePinned = new WeakMap<BrowserWindow, boolean>();
const activeNotifications = new Set<Notification>();
const activeNotificationTimers = new Map<Notification, NodeJS.Timeout>();
const notificationRateLimiter = createNativeNotificationRateLimiter();
const PENDING_NOTIFICATION_LINK_TTL_MS = 60_000;
let pendingNotificationLink: { link: string; expiresAt: number } | null = null;
const setPendingNotificationLink = (link: string) => {
    pendingNotificationLink = { link, expiresAt: Date.now() + PENDING_NOTIFICATION_LINK_TTL_MS };
};
const consumePendingNotificationLink = (): string | null => {
    const current = pendingNotificationLink;
    pendingNotificationLink = null;
    if (!current || Date.now() > current.expiresAt) return null;
    return current.link;
};
const clearActiveNotifications = () => {
    for (const timer of activeNotificationTimers.values()) {
        clearTimeout(timer);
    }
    activeNotificationTimers.clear();
    activeNotifications.clear();
    pendingNotificationLink = null;
};
let agentPetHitTestTimer: NodeJS.Timeout | null = null;

function restoreBambookAppPresence() {
    if (process.platform !== 'darwin') return;
    const isUiLabElectron = process.env[BAMBOOK_UI_LAB_ELECTRON_FLAG] === '1';
    app.setName(isUiLabElectron ? BAMBOOK_UI_LAB_TITLE : BAMBOOK_APP_TITLE);
    app.setActivationPolicy('regular');
    app.dock?.show();
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setSkipTaskbar(false);
        mainWindow.setAlwaysOnTop(false);
    }
}

export const BAMBOOK_OS_WINDOW_MIN_WIDTH = 1080;
export const BAMBOOK_OS_WINDOW_MIN_HEIGHT = 760;
export const BAMBOOK_UI_LAB_ELECTRON_FLAG = 'BAMBOOK_ELECTRON_UI_LAB';
export const BAMBOOK_UI_LAB_ICON_PATH = path.resolve(__dirname, '../../build/ui-lab-icon.png');
export const BAMBOOK_UI_LAB_TITLE = 'Bambook UI Lab';
export const BAMBOOK_UI_LAB_USER_DATA_DIR = 'bambook-ui-lab';
export const BAMBOOK_APP_TITLE = 'Bambook';
let serverProcess: ChildProcess | null = null;

// 热更新预览（npm run electron:hmr）：独立名称与用户数据目录，不与已安装的 Bambook 抢单实例锁，也不读写它的数据。
if (process.env.BAMBOOK_DEV_PREVIEW === '1') {
    app.setName('Bambook Dev');
    app.setPath('userData', path.join(app.getPath('appData'), 'bambook-dev-preview'));
}

// UI Lab 模式：必须在 app.whenReady() 前切换名称与用户数据目录，避免缓存/会话落到正式目录。
if (process.env[BAMBOOK_UI_LAB_ELECTRON_FLAG] === '1') {
    app.setName(BAMBOOK_UI_LAB_TITLE);
    app.setPath('userData', path.join(app.getPath('appData'), BAMBOOK_UI_LAB_USER_DATA_DIR));
}

let hasSingleInstanceLock = true;
if (process.env[BAMBOOK_UI_LAB_ELECTRON_FLAG] !== '1') {
    hasSingleInstanceLock = app.requestSingleInstanceLock();
    if (!hasSingleInstanceLock) {
        app.quit();
    } else {
        app.on('second-instance', () => {
            if (!mainWindow || mainWindow.isDestroyed()) {
                if (app.isReady()) createWindow();
            } else {
                focusMainWindow();
            }
            if (agentPetWindow && !agentPetWindow.isDestroyed()) {
                agentPetMousePinned.set(agentPetWindow, false);
                updateAgentPetMousePassthrough(agentPetWindow);
                agentPetWindow.showInactive();
                restoreBambookAppPresence();
            }
        });
    }
}

function lockRendererZoom(window: BrowserWindow) {
    const applyZoomLock = () => {
        if (window.isDestroyed()) return;
        window.webContents.setZoomFactor(1);
        window.webContents.setVisualZoomLevelLimits(1, 1).catch((err: any) => {
            process.stderr.write(`[renderer] failed to lock visual zoom: ${err?.message || err}\n`);
        });
    };
    applyZoomLock();
    window.webContents.on('did-finish-load', applyZoomLock);
    window.webContents.on('zoom-changed', () => {
        if (!window.isDestroyed()) window.webContents.setZoomFactor(1);
    });
    window.webContents.on('before-input-event', (event, input) => {
        const key = input.key.toLowerCase();
        const isZoomShortcut = (input.control || input.meta) && ['+', '=', '-', '_', '0'].includes(key);
        if (!isZoomShortcut) return;

        event.preventDefault();
        window.webContents.setZoomFactor(1);
    });
}

function normalizeAgentActivity(snapshot: unknown): AgentActivitySnapshot {
    const data = snapshot && typeof snapshot === 'object' ? (snapshot as Partial<AgentActivitySnapshot>) : {};
    return {
        active: Boolean(data.active),
        source: data.source === 'assistant' || data.source === 'pet-preview' || data.source === 'system'
            ? data.source
            : 'system',
        label: typeof data.label === 'string' ? data.label.slice(0, 120) : undefined,
        detail: typeof data.detail === 'string' ? data.detail.slice(0, 180) : undefined,
    };
}

function sendToTrustedMainWindow(channel: string, ...args: unknown[]): boolean {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return false;
    if (!isTrustedAppUrl(mainWindow.webContents.getURL(), TRUSTED_ORIGINS)) return false;
    mainWindow.webContents.send(channel, ...args);
    return true;
}

function sendToTrustedWindow(win: BrowserWindow, channel: string, ...args: unknown[]): boolean {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return false;
    const url = win.webContents.getURL();
    const trusted = win === mainWindow
        ? isTrustedAppUrl(url, TRUSTED_ORIGINS)
        : win === agentPetWindow
            ? isTrustedAgentPetUrl(url, { rendererHtmlPath: AGENT_PET_RENDERER_HTML_PATH, devUrl: DEV_RENDERER_URL })
            : false;
    if (!trusted) return false;
    win.webContents.send(channel, ...args);
    return true;
}

function broadcastAgentActivity(snapshot: Partial<AgentActivitySnapshot>) {
    agentActivitySnapshot = normalizeAgentActivity(snapshot);
    BrowserWindow.getAllWindows().forEach((window) => {
        sendToTrustedWindow(window, 'agent-os:activity', agentActivitySnapshot);
    });
    return agentActivitySnapshot;
}

function normalizeAgentPetRendererError(payload: unknown): AgentPetRendererErrorPayload {
    const data = payload && typeof payload === 'object' ? (payload as Partial<AgentPetRendererErrorPayload>) : {};
    return {
        message: typeof data.message === 'string' && data.message.trim()
            ? data.message.trim().slice(0, 600)
            : 'Agent 浮窗渲染错误',
        stack: typeof data.stack === 'string' ? data.stack.slice(0, 1800) : undefined,
        source: typeof data.source === 'string' ? data.source.slice(0, 80) : undefined,
    };
}

function reportAgentPetRendererError(window: BrowserWindow | null, payload: Partial<AgentPetRendererErrorPayload>) {
    const normalized = normalizeAgentPetRendererError(payload);
    process.stderr.write(`[agent-pet] renderer error: ${normalized.message}\n`);
    if (normalized.stack) process.stderr.write(`${normalized.stack}\n`);

    if (window && !window.isDestroyed()) {
        window.setIgnoreMouseEvents(true, { forward: true });
        window.hide();
    }

    sendToTrustedMainWindow('agent-os:pet-renderer-error', normalized);
    broadcastAgentActivity({
        active: false,
        source: 'pet-preview',
        label: 'Agent 浮窗渲染错误',
        detail: normalized.message,
    });
    focusMainWindow();

    if (window && !window.isDestroyed()) {
        setTimeout(() => {
            if (!window.isDestroyed()) window.close();
        }, 0);
    }
}

function focusMainWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (process.platform === 'darwin') {
        app.setActivationPolicy('regular');
        app.dock?.show();
    }
    mainWindow.show();
    mainWindow.focus();
}

function loadAgentPetRenderer(window: BrowserWindow, version: '1' | 'classic', devUrl?: string) {
    if (devUrl) {
        const url = new URL(devUrl);
        url.searchParams.set('bambookAgentPet', version);
        url.searchParams.set('hideViteOverlay', '1');
        window.loadURL(url.toString());
        return;
    }

    window.loadFile(path.join(__dirname, '../renderer/index.html'), {
        query: { bambookAgentPet: version },
    });
}

function pointInRectangle(point: { x: number; y: number }, rect: Rectangle): boolean {
    return point.x >= rect.x
        && point.x <= rect.x + rect.width
        && point.y >= rect.y
        && point.y <= rect.y + rect.height;
}

function updateAgentPetMousePassthrough(window: BrowserWindow) {
    if (window.isDestroyed()) return;
    if (agentPetMousePinned.get(window)) return;
    const cursor = screen.getCursorScreenPoint();
    const regions = agentPetHitRegions.get(window) || [];
    const insideInteractiveRegion = regions.some((region) => pointInRectangle(cursor, region));
    if (insideInteractiveRegion) {
        window.setIgnoreMouseEvents(false);
    } else {
        window.setIgnoreMouseEvents(true, { forward: true });
    }
}

function clearAgentPetHitTestTimer() {
    if (agentPetHitTestTimer) {
        clearInterval(agentPetHitTestTimer);
        agentPetHitTestTimer = null;
    }
}

function ensureAgentPetHitTesting() {
    if (agentPetHitTestTimer) return;
    agentPetHitTestTimer = setInterval(() => {
        const windows = [agentPetWindow].filter(
            (window): window is BrowserWindow => Boolean(window && !window.isDestroyed()),
        );

        if (windows.length === 0 || !windows.some((window) => (agentPetHitRegions.get(window)?.length ?? 0) > 0)) {
            clearAgentPetHitTestTimer();
            return;
        }

        const cursor = screen.getCursorScreenPoint();
        windows.forEach((window) => {
            if (agentPetMousePinned.get(window)) return;
            const regions = agentPetHitRegions.get(window) || [];
            const insideInteractiveRegion = regions.some((region) => pointInRectangle(cursor, region));
            if (insideInteractiveRegion) window.setIgnoreMouseEvents(false);
            else window.setIgnoreMouseEvents(true, { forward: true });
        });
    }, AGENT_PET_HIT_TEST_INTERVAL_MS);
}

function expandAgentPetWindowToDisplay(window: BrowserWindow) {
    const display = screen.getDisplayMatching(window.getBounds());
    const { x, y, width, height } = display.bounds;
    window.setMinimumSize(1, 1);
    window.setMaximumSize(width, height);
    window.setBounds({ x, y, width, height }, false);
}

function createAgentPetWindow(version: '1', devUrl?: string): void {
    if (process.env[BAMBOOK_UI_LAB_ELECTRON_FLAG] === '1') return;
    
    let win = agentPetWindow;
    const targetDisplay = mainWindow
        ? screen.getDisplayMatching(mainWindow.getBounds())
        : screen.getPrimaryDisplay();
    const { x, y, width, height } = targetDisplay.workArea;
    const initialBounds = { x, y, width, height };
    
    if (win && !win.isDestroyed()) {
        agentPetMousePinned.set(win, false);
        win.setResizable(true);
        win.setMinimumSize(1, 1);
        win.setMaximumSize(width, height);
        win.setBounds(initialBounds, false);
        win.setSize(width, height, false);
        win.setContentSize(width, height, false);
        win.setIgnoreMouseEvents(true, { forward: true });
        win.showInactive();
        restoreBambookAppPresence();
        setTimeout(restoreBambookAppPresence, 0);
        return;
    }

    win = new BrowserWindow({
        ...initialBounds,
        title: 'Bambook Agent',
        frame: false,
        transparent: true,
        resizable: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: false,
        backgroundColor: '#00000000',
        show: false,
        acceptFirstMouse: true,
        movable: true,
        webPreferences: resolveMainWindowWebPreferences(path.join(__dirname, '../preload/preload.js')),
    });
    win.setMinimumSize(1, 1);
    win.setMaximumSize(width, height);
    win.setBounds(initialBounds, false);
    win.setSize(width, height, false);
    win.setContentSize(width, height, false);
    agentPetMousePinned.set(win, false);
    win.setIgnoreMouseEvents(true, { forward: true });

    if (version === '1') agentPetWindow = win;

    if (process.platform === 'darwin') {
        win.setAlwaysOnTop(true, 'floating');
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        restoreBambookAppPresence();
    }

    win.once('ready-to-show', () => {
        win?.showInactive();
        restoreBambookAppPresence();
        setTimeout(restoreBambookAppPresence, 0);
        broadcastAgentActivity({
            active: true,
            source: 'pet-preview',
            label: 'Agent OS 演示运行中',
            detail: '熊猫浮窗已连接主程序',
        });
    });
    win.on('closed', () => {
        agentPetHitRegions.delete(win);
        agentPetMousePinned.delete(win);
        if (version === '1') agentPetWindow = null;
        clearAgentPetHitTestTimer();
        broadcastAgentActivity({
            active: false,
            source: 'pet-preview',
            label: 'Agent OS 待命',
            detail: '宠物浮窗已关闭',
        });
        restoreBambookAppPresence();
    });
    win.webContents.on('will-attach-webview', (event) => {
        event.preventDefault();
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
        if (isTrustedAgentPetUrl(url, { rendererHtmlPath: AGENT_PET_RENDERER_HTML_PATH, devUrl })) return;
        event.preventDefault();
    });
    win.webContents.on('will-frame-navigate', (details) => {
        if (isTrustedAgentPetUrl(details.url, { rendererHtmlPath: AGENT_PET_RENDERER_HTML_PATH, devUrl })) return;
        details.preventDefault();
    });
    win.webContents.on('will-redirect', (details) => {
        if (isTrustedAgentPetUrl(details.url, { rendererHtmlPath: AGENT_PET_RENDERER_HTML_PATH, devUrl })) return;
        details.preventDefault();
    });
    win.webContents.on('did-fail-load', (_event, code, desc, url) => {
        reportAgentPetRendererError(win, {
            message: `Agent 浮窗加载失败 (${code}): ${desc}`,
            source: url,
        });
    });
    win.webContents.on('render-process-gone', (_event, details) => {
        reportAgentPetRendererError(win, {
            message: `Agent 浮窗进程异常退出: ${details.reason}`,
            stack: JSON.stringify(details),
            source: 'render-process-gone',
        });
    });
    loadAgentPetRenderer(win, version, devUrl);
}

// ── 内嵌后端：Electron 启动时自动拉起 Express ─────────────────
// 如果 /api 请求连不上外部服务器（Mac mini 等），就在本机起一个。
// Mac mini 上跑的 Bambook 也会自带这个，launchd 管的就是它。
const SERVER_DIR = path.resolve(__dirname, '../../server');
const SERVER_ENTRY = path.join(SERVER_DIR, 'src/index.ts');

function startEmbeddedServer() {
    if (app.isPackaged) throw new Error('Embedded server is disabled in packaged builds');
    // 已经在跑就不重复起
    if (serverProcess) return;

    const tsNode = path.join(SERVER_DIR, 'node_modules', '.bin', 'ts-node');
    if (!fsSync.existsSync(tsNode)) {
        throw new Error('Local ts-node binary not found for embedded dev server');
    }

    const args = [SERVER_ENTRY];
    const scrubbedEnv = buildEmbeddedServerEnv(process.env, os.homedir());

    process.stderr.write(`[bambook-server] starting: ${tsNode} ${args.join(' ')}\n`);
    const child = spawn(tsNode, args, {
        cwd: SERVER_DIR,
        env: scrubbedEnv,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProcess = child;
    child.on('error', (err) => {
        process.stderr.write(`[bambook-server] failed: ${err?.message}\n`);
        if (serverProcess === child) serverProcess = null;
    });
    child.on('exit', (code, signal) => {
        if (code !== 0 && code !== null) process.stderr.write(`[bambook-server] exited: code=${code} signal=${signal ?? ''}\n`);
        if (serverProcess === child) serverProcess = null;
    });
    child.stdout?.on('data', (d: Buffer) => process.stderr.write(d));
    child.stderr?.on('data', (d: Buffer) => process.stderr.write(d));
}

function terminateEmbeddedServer(proc: ChildProcess, force: boolean) {
    if (proc.exitCode !== null) return;
    const pid = proc.pid;
    if (process.platform === 'win32') {
        if (pid && force) {
            try {
                spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
                return;
            } catch {
                // Fall back to direct kill below.
            }
        }
        try {
            proc.kill(force ? 'SIGKILL' : 'SIGTERM');
        } catch {
            // already exited
        }
        return;
    }
    const signal = force ? 'SIGKILL' : 'SIGTERM';
    if (pid) {
        try {
            process.kill(-pid, signal);
            return;
        } catch {
            // Process group may already have exited; fall back to direct termination.
        }
    }
    try {
        proc.kill(signal);
    } catch {
        // already exited
    }
}

function stopEmbeddedServer(): ChildProcess | null {
    const proc = serverProcess;
    serverProcess = null;
    if (!proc || proc.exitCode !== null) return null;
    terminateEmbeddedServer(proc, false);
    return proc;
}

// 检测后端是否可连（给前端 IPC 用，严格限制仅回环地址 + 合法端口防 SSRF）
async function checkServerHealth(host: unknown, port: unknown): Promise<{ ok: boolean; ms?: number }> {
    const target = validateLoopbackHealthTarget(host, port);
    return new Promise((resolve) => {
        let settled = false;
        const finish = (result: { ok: boolean; ms?: number }) => {
            if (settled) return;
            settled = true;
            resolve(result);
        };
        const start = Date.now();
        const req = http.get(
            {
                protocol: 'http:',
                hostname: target.host,
                port: target.port,
                path: '/api/health',
                timeout: 3000,
            },
            (res) => {
                finish({ ok: res.statusCode === 200, ms: Date.now() - start });
                res.resume();
            },
        );
        req.on('error', () => finish({ ok: false }));
        req.on('timeout', () => { req.destroy(); finish({ ok: false }); });
    });
}

// ── Window-control IPC handlers ─────────────────────────────────────────
// The frameless window has no native title bar. The renderer (see
// components/WindowControls.tsx) draws / triggers buttons via these
// handlers. Registered ONCE at module load (handlers are idempotent and
// scoped to whichever BrowserWindow is currently `mainWindow`).
// Main-window pages come from the company HTTPS site (or the electron-vite dev server). A page from any other
// origin, e.g. after a redirect or a navigated link, must not reach privileged bridges.
const APP_ORIGIN = desktopAppOrigin(process.env, app.isPackaged);
const DEV_RENDERER_URL = resolveDevRendererUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL);
const TRUSTED_ORIGINS = trustedOrigins(APP_ORIGIN, DEV_RENDERER_URL);
const AGENT_PET_RENDERER_HTML_PATH = path.resolve(__dirname, '../renderer/index.html');
function trustedMainFrame(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
    return !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
        && Boolean(event.senderFrame) && event.senderFrame === mainWindow.webContents.mainFrame
        && isTrustedAppUrl(event.senderFrame.url, TRUSTED_ORIGINS);
}
function requireTrustedMainFrame(event: Electron.IpcMainInvokeEvent): void {
    if (!trustedMainFrame(event)) throw new Error('Untrusted caller');
}
function trustedAgentPetFrame(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
    return !!agentPetWindow
        && !agentPetWindow.isDestroyed()
        && event.sender === agentPetWindow.webContents
        && Boolean(event.senderFrame)
        && event.senderFrame === agentPetWindow.webContents.mainFrame
        && isTrustedAgentPetUrl(event.senderFrame.url, {
            rendererHtmlPath: AGENT_PET_RENDERER_HTML_PATH,
            devUrl: DEV_RENDERER_URL,
        });
}
function requireTrustedAgentPetFrame(event: Electron.IpcMainInvokeEvent): BrowserWindow {
    if (!trustedAgentPetFrame(event) || !agentPetWindow) throw new Error('Untrusted caller');
    return agentPetWindow;
}
function requireTrustedMainOrPetFrame(event: Electron.IpcMainInvokeEvent): void {
    if (!trustedMainFrame(event) && !trustedAgentPetFrame(event)) throw new Error('Untrusted caller');
}

ipcMain.handle('window:set-traffic-lights', (event, visible: boolean) => {
    requireTrustedMainFrame(event);
    // macOS only — toggles native red/yellow/green circle visibility. No-op
    // on Windows/Linux where there are no traffic lights to show/hide.
    if (process.platform === 'darwin' && mainWindow) {
        mainWindow.setWindowButtonVisibility(mainWindow.isFullScreen() ? true : Boolean(visible));
    }
});
ipcMain.handle('window:minimize', (event) => { requireTrustedMainFrame(event); return mainWindow?.minimize(); });
ipcMain.handle('window:toggle-maximize', (event) => {
    requireTrustedMainFrame(event);
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
});
ipcMain.handle('window:close', (event) => { requireTrustedMainFrame(event); return mainWindow?.close(); });
// Fullscreen state — pulled by the renderer once on mount, then pushed
// via `window:fullscreen-changed` whenever it flips.
ipcMain.handle('window:is-fullscreen', (event) => { requireTrustedMainFrame(event); return Boolean(mainWindow?.isFullScreen()); });
ipcMain.handle('agent-os:get-activity', (event) => {
    requireTrustedMainOrPetFrame(event);
    return agentActivitySnapshot;
});
ipcMain.handle('agent-os:publish-activity', (event, snapshot: Partial<AgentActivitySnapshot>) => {
    requireTrustedMainFrame(event);
    return broadcastAgentActivity(snapshot);
});
ipcMain.handle('agent-os:open-pet-window', (event) => {
    requireTrustedMainFrame(event);
    return { ok: false, reason: 'disabled' };
});
ipcMain.handle('agent-os:focus-view', (event, view: 'assistant' | 'system-settings') => {
    requireTrustedMainOrPetFrame(event);
    if (view !== 'assistant' && view !== 'system-settings') {
        throw new Error('Invalid agent view');
    }
    focusMainWindow();
    const sent = sendToTrustedMainWindow('agent-os:focus-view', view);
    return { ok: sent };
});

ipcMain.handle('notification:consume-pending-link', (event) => {
    requireTrustedMainFrame(event);
    return consumePendingNotificationLink();
});

// D2 主动提醒引擎 — 桌面原生推送：warning/critical 预警在窗口不可见时
// 通过 OS 通知中心触达；点击回到主窗口并跳转到通知携带的业务链接。
ipcMain.handle('notification:show-native', (event, payload: { title?: string; body?: string; link?: string }) => {
    requireTrustedMainFrame(event);
    if (!Notification.isSupported()) return { ok: false, reason: 'unsupported' };
    const title = typeof payload?.title === 'string' ? payload.title.slice(0, 120) : '';
    const body = typeof payload?.body === 'string' ? payload.body.slice(0, 300) : '';
    const link = sanitizeNotificationLink(payload?.link, TRUSTED_ORIGINS);
    if (!title) return { ok: false, reason: 'missing-title' };

    const gate = notificationRateLimiter.checkAndRecord({
        senderId: event.sender?.id ?? 0,
        activeCount: activeNotifications.size,
        dedupeKey: JSON.stringify([title, body, link ?? '']),
    });
    if (!gate.allowed) {
        return { ok: false, reason: gate.reason };
    }

    const notification = new Notification({ title, body });
    let released = false;
    const releaseNotification = () => {
        if (released) return;
        released = true;
        const timer = activeNotificationTimers.get(notification);
        if (timer) {
            clearTimeout(timer);
            activeNotificationTimers.delete(notification);
        }
        activeNotifications.delete(notification);
    };
    const releaseTimer = setTimeout(releaseNotification, NATIVE_NOTIFICATION_TTL_MS);
    releaseTimer.unref?.();
    activeNotifications.add(notification);
    activeNotificationTimers.set(notification, releaseTimer);
    notification.on('click', () => {
        releaseNotification();
        if ((!mainWindow || mainWindow.isDestroyed()) && app.isReady()) {
            if (link) setPendingNotificationLink(link);
            createWindow();
            return;
        }
        focusMainWindow();
        if (link) {
            if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed() || mainWindow.webContents.isLoadingMainFrame() || !sendToTrustedMainWindow('notification:open-link', link)) {
                setPendingNotificationLink(link);
            } else {
                pendingNotificationLink = null;
            }
        }
    });
    notification.once('close', releaseNotification);
    notification.once('failed', releaseNotification);
    try {
        notification.show();
    } catch (err) {
        releaseNotification();
        throw err;
    }
    return { ok: true };
});

function moveAgentPetWindowBy(sourceWindow: BrowserWindow | null, delta: { dx?: number; dy?: number }) {
    if (!sourceWindow || sourceWindow.isDestroyed()) return { ok: false, reason: 'missing-window' };
    const { dx, dy } = clampAgentPetMoveDelta(delta);
    if (dx === 0 && dy === 0) return { ok: true };
    sourceWindow.setMovable(true);
    const bounds = sourceWindow.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const nextBounds = clampBoundsToWorkArea(
        {
            ...bounds,
            x: Math.round(bounds.x + dx),
            y: Math.round(bounds.y + dy),
        },
        display.workArea,
    );
    sourceWindow.setBounds(nextBounds, false);
    const movedBounds = sourceWindow.getBounds();
    return { ok: true, bounds: movedBounds };
}

ipcMain.handle('agent-os:move-pet-window-by', (event, delta: { dx?: number; dy?: number }) => {
    const petWindow = requireTrustedAgentPetFrame(event);
    return moveAgentPetWindowBy(petWindow, delta);
});

ipcMain.handle('agent-os:set-pet-menu-open', (event, open: boolean) => {
    const sourceWindow = requireTrustedAgentPetFrame(event);

    if (open) {
        return {
            ok: true,
            bounds: sourceWindow.getBounds(),
            offsetX: 0,
            offsetY: 0,
        };
    }

    return { ok: true };
});

ipcMain.handle('agent-os:set-pet-mouse-passthrough', (event, passthrough: boolean) => {
    const sourceWindow = requireTrustedAgentPetFrame(event);
    if (passthrough) {
        agentPetMousePinned.set(sourceWindow, false);
        sourceWindow.setIgnoreMouseEvents(true, { forward: true });
    } else {
        agentPetMousePinned.set(sourceWindow, true);
        sourceWindow.setIgnoreMouseEvents(false);
    }
    return { ok: true };
});

ipcMain.handle('agent-os:set-pet-mouse-capture', (event, capture: boolean) => {
    const sourceWindow = requireTrustedAgentPetFrame(event);
    if (capture) {
        agentPetMousePinned.set(sourceWindow, true);
        sourceWindow.setIgnoreMouseEvents(false);
    } else {
        agentPetMousePinned.set(sourceWindow, false);
        updateAgentPetMousePassthrough(sourceWindow);
    }
    return { ok: true };
});

ipcMain.handle('agent-os:set-pet-hit-regions', (event, regions: Rectangle[]) => {
    const sourceWindow = requireTrustedAgentPetFrame(event);
    const bounds = sourceWindow.getBounds();
    const normalized = normalizeAgentPetHitRegions(regions, bounds);
    agentPetHitRegions.set(sourceWindow, normalized);
    if (normalized.length > 0) {
        ensureAgentPetHitTesting();
    } else {
        clearAgentPetHitTestTimer();
    }
    if (!agentPetMousePinned.get(sourceWindow)) {
        updateAgentPetMousePassthrough(sourceWindow);
    }
    return { ok: true };
});
ipcMain.on('agent-os:pet-renderer-error', (event, payload: Partial<AgentPetRendererErrorPayload>) => {
    if (!trustedAgentPetFrame(event) || !agentPetWindow) return;
    reportAgentPetRendererError(agentPetWindow, payload);
});

// ── 后端健康检查 & 自动启动 ─────────────────────────────────────
ipcMain.handle('server:health', async (event, host: unknown, port: unknown) => {
    requireTrustedMainFrame(event);
    if (app.isPackaged) throw new Error('Server health probe IPC is disabled in packaged builds');
    return checkServerHealth(host, port);
});

ipcMain.handle('server:start-embedded', (event) => {
    requireTrustedMainFrame(event);
    if (app.isPackaged) throw new Error('Embedded server is disabled in packaged builds');
    startEmbeddedServer();
    return { started: true };
});

ipcMain.handle('server:stop-embedded', (event) => {
    requireTrustedMainFrame(event);
    if (app.isPackaged) throw new Error('Embedded server is disabled in packaged builds');
    stopEmbeddedServer();
    return { stopped: true };
});

function createWindow(): void {
    const isMac = process.platform === 'darwin';
    const isUiLabElectron = process.env[BAMBOOK_UI_LAB_ELECTRON_FLAG] === '1';
    const devUrl = DEV_RENDERER_URL;
    const uiLabDevUrl = devUrl ? new URL('/archive/ui-lab/dev-ui-lab.html', devUrl).toString() : undefined;
    const iconPath = resolveBambookIconPath({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, mainDirectory: __dirname });
    const iconExists = fsSync.existsSync(iconPath);
    const dockTitle = isUiLabElectron ? BAMBOOK_UI_LAB_TITLE : BAMBOOK_APP_TITLE;

    app.setName(dockTitle);
    if (isMac) {
        app.setActivationPolicy('regular');
        app.dock?.show();
        if (iconExists) {
            app.dock?.setIcon(iconPath);
        }
    }

    mainWindow = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: BAMBOOK_OS_WINDOW_MIN_WIDTH,
        minHeight: BAMBOOK_OS_WINDOW_MIN_HEIGHT,
        title: isUiLabElectron ? BAMBOOK_UI_LAB_TITLE : BAMBOOK_APP_TITLE,
        backgroundColor: resolveWindowBackgroundColor(nativeTheme.shouldUseDarkColors),
        show: false,
        ...(iconExists ? { icon: iconPath } : {}),
        skipTaskbar: false,
        alwaysOnTop: false,
        // Native OS window chrome:
        // - macOS: `titleBarStyle: 'hiddenInset'` with visible native traffic lights
        //   positioned cleanly inside the sidebar inset (`MAC_TRAFFIC_LIGHT_POSITION`).
        // - Windows / Linux: native window frame (`frame: true`, `autoHideMenuBar: true`)
        //   so min/max/close controls are always clear and never overlap top-right UI.
        ...resolveMainWindowChromeOptions(process.platform),
        webPreferences: resolveMainWindowWebPreferences(path.join(__dirname, '../preload/preload.js')),
    });
    mainWindow.setSkipTaskbar(false);
    mainWindow.setAlwaysOnTop(false);
    lockRendererZoom(mainWindow);

    // macOS only — keep native traffic lights explicitly visible on startup and
    // across fullscreen transitions so users always have close/min/zoom buttons.
    if (isMac) {
        mainWindow.setWindowButtonVisibility(true);
    }

    mainWindow.on('enter-full-screen', () => {
        if (isMac) mainWindow?.setWindowButtonVisibility(true);
        sendToTrustedMainWindow('window:fullscreen-changed', true);
    });
    mainWindow.on('leave-full-screen', () => {
        if (isMac) mainWindow?.setWindowButtonVisibility(true);
        sendToTrustedMainWindow('window:fullscreen-changed', false);
    });

    mainWindow.once('ready-to-show', () => {
        mainWindow?.show();
    });

    // Deny all <webview> attachments in renderer windows.
    mainWindow.webContents.on('will-attach-webview', (event) => {
        event.preventDefault();
    });

    // Keep external links in the user's default browser instead of a new
    // BrowserWindow or navigating the main window away — prevents a hostile/redirected
    // link from running with Electron privileges.
    const openOutside = (url: string) => {
        const parsed = parseSafeExternalHttpUrl(url);
        if (parsed) void shell.openExternal(parsed.href);
    };
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        openOutside(url);
        return { action: 'deny' };
    });
    // Offline / unreachable site or crashed renderer: show a minimal self-rescue page with a retry button
    // instead of an invisible or blank window. The page uses no bridges, so the trusted-origin IPC gate
    // stays sealed; retry navigates back to the trusted app origin.
    const showLoadError = (reason: string, heading = '无法连接 Bambook') => {
        if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
        const candidateRetryUrl = devUrl
            ? (isUiLabElectron && uiLabDevUrl ? uiLabDevUrl : devUrl)
            : `${APP_ORIGIN}/`;
        const retryUrl = isTrustedAppUrl(candidateRetryUrl, TRUSTED_ORIGINS)
            ? new URL(candidateRetryUrl).href
            : `${APP_ORIGIN}/`;
        const html = buildLoadErrorHtml({ heading, reason, retryUrl });
        mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => undefined);
        if (isMac) mainWindow.setWindowButtonVisibility(true);
        mainWindow.show();
    };
    const renderRecovery = createRenderProcessRecoveryController();

    // Keep the main window on the company site; anything else opens in the system browser instead.
    const openMainFrameOutside = createMainFrameExternalOpener(openOutside);
    // A link or script navigating away: stay on the current page and open the target in the system browser.
    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (isTrustedAppUrl(url, TRUSTED_ORIGINS)) return;
        event.preventDefault();
        openMainFrameOutside(url);
    });
    // Block untrusted subframe (and frame) navigations so embedded iframes cannot load arbitrary origins.
    mainWindow.webContents.on('will-frame-navigate', (details) => {
        handleMainWindowFrameNavigate(details, TRUSTED_ORIGINS, openMainFrameOutside);
    });
    // The company site redirecting elsewhere (e.g. a captive portal): never follow it, show the retry page instead.
    mainWindow.webContents.on('will-redirect', (details) => {
        if (isTrustedAppUrl(details.url, TRUSTED_ORIGINS)) return;
        details.preventDefault();
        if (details.isMainFrame) showLoadError('网络被重定向到其他站点');
    });
    // Dirty-form `beforeunload` handlers silently block Electron window close unless we surface a native confirm dialog.
    mainWindow.webContents.on('will-prevent-unload', (event) => {
        if (!mainWindow || mainWindow.isDestroyed()) {
            event.preventDefault();
            return;
        }
        const choice = dialog.showMessageBoxSync(mainWindow, {
            type: 'question',
            buttons: ['继续编辑', '放弃更改并离开'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
            title: '尚有未保存更改',
            message: '当前页面仍有未保存的更改，确定要放弃更改并关闭吗？',
        });
        if (choice === 1) {
            event.preventDefault();
        }
    });
    // Reclaim any local STT native streams immediately on reload/cross-document navigation,
    // renderer crash, webContents destruction, or window close.
    bindWebContentsSttCleanup(mainWindow.webContents, mainWindow, localSttManager);
    const mainSenderId = mainWindow.webContents.id;
    mainWindow.webContents.once('destroyed', () => {
        notificationRateLimiter.clearSender(mainSenderId);
    });
    mainWindow.on('closed', () => {
        mainWindow = null;
        if (agentPetWindow && !agentPetWindow.isDestroyed()) {
            agentPetWindow.close();
        }
    });

    // electron-vite injects ELECTRON_RENDERER_URL during `electron-vite dev`.
    // In prod it is undefined and we load the bundled renderer.
    if (devUrl) {
        mainWindow.loadURL(isUiLabElectron && uiLabDevUrl ? uiLabDevUrl : devUrl).catch(() => undefined);
        mainWindow.webContents.openDevTools({ mode: 'detach' });
        // Reminder banner so dev-mode jank (StrictMode double-render +
        // unminified JS + sourcemap overhead) is never confused with a real
        // production performance issue. Fires once per launch in the main
        // process stderr — visible in the launcher terminal.
        process.stderr.write(
            '\n' +
            '════════════════════════════════════════════════════════\n' +
            '  Electron DEV mode — performance is NOT representative.\n' +
            '  Dashboard globe may stutter (React.StrictMode + dev\n' +
            '  bundle overhead). Production preview / DMG runs full 60fps.\n' +
            '════════════════════════════════════════════════════════\n\n'
        );
    } else {
        // The workspace runtime needs a real HTTP(S) origin (same-origin /api calls, delegation binding), so the
        // packaged app (UI-lab included) opens the company site rather than the bundled file:// renderer.
        // Failures surface through did-fail-load below.
        mainWindow.loadURL(APP_ORIGIN + '/').catch(() => undefined);
    }

    // Always surface load failures and renderer crashes to main-process
    // stderr — these would otherwise produce a silent white window in
    // production. (Cheap; no DevTools window is opened.)
    mainWindow.webContents.on('did-finish-load', () => {
        if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
        if (isTrustedAppUrl(mainWindow.webContents.getURL(), TRUSTED_ORIGINS)) {
            renderRecovery.reset();
        }
    });
    mainWindow.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
        process.stderr.write(`[renderer] did-fail-load ${code} ${desc} ${url}\n`);
        // -3 is ERR_ABORTED (navigation replaced or blocked on purpose); that case is handled where it happens.
        // Users see a plain reason; the network error code stays in the log above.
        if (isMainFrame && code !== -3) showLoadError('请检查网络后重试');
    });
    mainWindow.webContents.on('render-process-gone', (_e, details) => {
        process.stderr.write(`[renderer] render-process-gone ${JSON.stringify(details)}\n`);
        const windowDestroyed = !mainWindow || mainWindow.isDestroyed();
        const recovered = renderRecovery.attempt(details, windowDestroyed, () => {
            showLoadError(RENDER_PROCESS_GONE_RECOVERY_REASON, 'Bambook 页面异常退出');
        });
        if (!recovered && !windowDestroyed && shouldRecoverRenderProcessGone(details, { isDestroyed: false })) {
            if (isMac) mainWindow?.setWindowButtonVisibility(true);
            process.stderr.write('[renderer] render-process-gone recovery suppressed to prevent crash loop\n');
        }
    });
}



ipcMain.handle('stt:local-status', (event) => {
    requireTrustedMainFrame(event);
    const model = getLocalSttModelStatus();
    return {
        ok: true,
        platform: process.platform,
        arch: process.arch,
        sherpaVersion: sherpaOnnxModule?.version,
        activeSessions: localSttManager.getActiveSessionCount(),
        model: {
            exists: model.exists,
            dir: model.exists ? path.basename(model.modelDir) : '',
            files: {
                encoder: path.basename(model.files.encoder),
                decoder: path.basename(model.files.decoder),
                tokens: path.basename(model.files.tokens),
            },
        },
    };
});

ipcMain.handle('stt:local-prepare', async (event) => {
    requireTrustedMainFrame(event);
    try {
        const model = getLocalSttModelStatus();
        if (!model.exists) {
            return { ok: false, error: '本地 STT 模型不完整', model: { exists: false, dir: '' } };
        }
        const sherpa = loadSherpaOnnx();
        return {
            ok: true,
            sherpaVersion: sherpa.version,
            model: {
                dir: path.basename(model.modelDir),
                exists: model.exists,
            },
        };
    } catch (err: any) {
        process.stderr.write(`[stt:local-prepare] error: ${err?.message}\n`);
        return { ok: false, error: '本地 STT 初始化失败' };
    }
});

ipcMain.handle('stt:local-start', async (event) => {
    requireTrustedMainFrame(event);
    try {
        const model = getLocalSttModelStatus();
        if (!model.exists) {
            return { ok: false, error: '本地 STT 模型不完整' };
        }
        const result = localSttManager.startSession(event.sender.id, {
            modelDir: model.modelDir,
            encoder: model.files.encoder,
            decoder: model.files.decoder,
            tokens: model.files.tokens,
            sampleRate: LOCAL_STT_DEFAULT_SAMPLE_RATE,
        });
        if (!result.ok) {
            process.stderr.write(`[stt:local-start] error: ${result.error}\n`);
        }
        return result;
    } catch (err: any) {
        process.stderr.write(`[stt:local-start] error: ${err?.message}\n`);
        return { ok: false, error: '本地 STT 启动失败' };
    }
});

ipcMain.handle('stt:local-push-pcm', async (event, payload: unknown) => {
    requireTrustedMainFrame(event);
    try {
        const result = localSttManager.pushPcm(event.sender.id, payload);
        if (!result.ok) {
            process.stderr.write(`[stt:local-push-pcm] error: ${result.error}\n`);
        }
        return result;
    } catch (err: any) {
        process.stderr.write(`[stt:local-push-pcm] error: ${err?.message}\n`);
        return { ok: false, error: '本地 STT 识别失败' };
    }
});

ipcMain.handle('stt:local-finish', async (event, sessionId: unknown) => {
    requireTrustedMainFrame(event);
    try {
        const result = localSttManager.finishSession(event.sender.id, sessionId);
        if (!result.ok) {
            process.stderr.write(`[stt:local-finish] error: ${result.error}\n`);
        }
        return result;
    } catch (err: any) {
        process.stderr.write(`[stt:local-finish] error: ${err?.message}\n`);
        return { ok: false, error: '本地 STT 收尾失败' };
    }
});

ipcMain.handle('stt:local-stop', async (event, sessionId: unknown) => {
    requireTrustedMainFrame(event);
    return localSttManager.stopSession(event.sender.id, sessionId);
});

// ── 刷新窗口的 IPC 通道 + 全局快捷键 ──
// 当 Vite HMR 不工作时，用户可通过 Cmd+Shift+R 或 IPC 调用强制刷新（仅开发态可用）
ipcMain.handle('dev:hard-reload', (event) => {
    requireTrustedMainFrame(event);
    if (app.isPackaged) throw new Error('Hard reload IPC is disabled in packaged builds');
    BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) win.webContents.reload();
    });
    return { ok: true };
});

function getOpenBitFunRuntime() {
    if (!openbitfunRuntime) {
        openbitfunRuntime = new OpenBitFunRuntime({
            bundleRoot: app.isPackaged
                ? path.join(process.resourcesPath, 'openbitfun')
                : path.join(app.getAppPath(), 'tmp/openbitfun-runtime'),
            // Development windows share the same registered owner as npm run dev.
            // Packaged installations retain their existing persistent workspace.
            workspace: app.isPackaged
                ? path.join(app.getPath('userData'), 'agent-workspace')
                : path.join(app.getAppPath(), 'tmp/openbitfun-workspace'),
            webDevRoot: app.isPackaged ? undefined : path.join(app.getAppPath(), 'tmp/upstream/OpenBitFun/src/web-ui'),
            // This module is bundled into out/main; its import.meta path is not
            // the source scripts directory. Pass the Node entry explicitly.
            webDevEntry: app.isPackaged ? undefined : path.join(app.getAppPath(), 'scripts/openbitfun-web-dev.mjs'),
        });
    }
    return openbitfunRuntime;
}

for (const operation of ['start', 'status'] as const) {
    ipcMain.handle(`openbitfun:${operation}`, async (event) => {
        // The embedded workbench (and other windows) cannot use this bridge.
        if (!trustedMainFrame(event)) {
            throw new Error('Untrusted Agent runtime caller');
        }
        if (!isOpenBitFunStartAllowed(app.isPackaged, process.env)) {
            if (operation === 'status') {
                return { state: 'stopped', url: WORKBENCH_URL };
            }
            throw new Error('OpenBitFun runtime start is disabled in packaged builds unless explicitly enabled locally');
        }
        return getOpenBitFunRuntime()[operation]();
    });
}

let devGlobalShortcutRegistered = false;

nativeTheme.on('updated', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setBackgroundColor(resolveWindowBackgroundColor(nativeTheme.shouldUseDarkColors));
    }
});

app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => {
        event.preventDefault();
    });
});

if (hasSingleInstanceLock) {
    app.whenReady().then(() => {
        session.defaultSession.on('will-download', (event, item, webContents) => {
            const isMainWindow = Boolean(mainWindow && !mainWindow.isDestroyed() && webContents === mainWindow.webContents);
            const pageUrl = typeof webContents?.getURL === 'function' ? webContents.getURL() : '';
            const chain = typeof item.getURLChain === 'function' ? item.getURLChain() : [];
            const effectiveUrls = chain.length > 0 ? chain : (typeof item.getURL === 'function' ? [item.getURL()] : []);
            if (!isMainWindow || !isTrustedAppUrl(pageUrl, TRUSTED_ORIGINS) || !isAllowedDownloadUrlChain(effectiveUrls, TRUSTED_ORIGINS)) {
                event.preventDefault();
                item.cancel();
            }
        });
        session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
            const requestUrl = details?.requestingUrl || webContents.getURL();
            const isMainWindow = Boolean(mainWindow && !mainWindow.isDestroyed() && webContents === mainWindow.webContents);
            const mediaTypes = details && 'mediaTypes' in details ? details.mediaTypes : undefined;
            const securityOrigin = details && 'securityOrigin' in details ? details.securityOrigin : undefined;
            const securityOriginAllowed = !securityOrigin || isTrustedAppUrl(securityOrigin, TRUSTED_ORIGINS);
            const allowed = securityOriginAllowed
                && isAllowedPermissionRequest(permission, requestUrl, TRUSTED_ORIGINS, {
                    isMainWindow,
                    isMainFrame: details?.isMainFrame === true,
                    mediaTypes,
                });
            if (!allowed) {
                callback(false);
                return;
            }
            if (permission === 'media' && process.platform === 'darwin' && typeof systemPreferences?.getMediaAccessStatus === 'function') {
                const status = systemPreferences.getMediaAccessStatus('microphone');
                if (status === 'denied' || status === 'restricted') {
                    callback(false);
                    return;
                }
                if (status === 'not-determined' && typeof systemPreferences.askForMediaAccess === 'function') {
                    void systemPreferences.askForMediaAccess('microphone').then(
                        (granted) => callback(Boolean(granted)),
                        () => callback(false),
                    );
                    return;
                }
            }
            callback(true);
        });
        if (!DEV_RENDERER_URL) {
            session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
                if (details.resourceType !== 'mainFrame' && details.resourceType !== 'subFrame') {
                    callback({});
                    return;
                }
                const merged = mergePackagedFallbackCspHeaders(details.url, details.responseHeaders, TRUSTED_ORIGINS);
                callback(merged && merged !== details.responseHeaders ? { responseHeaders: merged } : {});
            });
        }
        session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
            const isMainWindow = Boolean(mainWindow && !mainWindow.isDestroyed() && webContents === mainWindow.webContents);
            const macMicrophoneStatus = process.platform === 'darwin'
                && permission === 'media'
                && typeof systemPreferences?.getMediaAccessStatus === 'function'
                ? systemPreferences.getMediaAccessStatus('microphone')
                : undefined;
            return isAllowedPermissionCheck(permission, requestingOrigin, TRUSTED_ORIGINS, {
                isMainWindow,
                isMainFrame: details?.isMainFrame,
                requestingUrl: details?.requestingUrl,
                securityOrigin: details?.securityOrigin,
                embeddingOrigin: details?.embeddingOrigin,
                mediaType: details?.mediaType,
                macMicrophoneStatus,
            });
        });
        const devUrl = DEV_RENDERER_URL;
        if (shouldRegisterDevGlobalShortcut(devUrl, app.isPackaged)) {
            // 仅开发模式注册全局快捷键 Cmd+Shift+R → 刷新所有窗口；生产打包态不劫持系统快捷键
            const registered = globalShortcut.register('CommandOrControl+Shift+R', () => {
                BrowserWindow.getAllWindows().forEach((win) => {
                    if (!win.isDestroyed()) win.webContents.reload();
                });
            });
            devGlobalShortcutRegistered = registered;
            if (!registered) {
                process.stderr.write('[globalShortcut] Cmd+Shift+R registration failed — may be taken by another app\n');
            }
        }
        if (process.platform === 'darwin') {
            app.setActivationPolicy('regular');
            app.dock?.show();
        }
        createWindow();

        app.on('activate', () => {
            // macOS: re-create a window when the dock icon is clicked and there
            // are no other windows open.
            if (BrowserWindow.getAllWindows().length === 0) createWindow();
        });
    });
}

app.on('window-all-closed', () => {
    // macOS apps typically stay alive until Cmd+Q. Quit on every other OS.
    if (process.platform !== 'darwin') app.quit();
});

// 清理：在所有窗口确认关闭（will-quit，不会被脏表单 beforeunload 取消）后再释放 STT/快捷键与子进程，
// 并对运行中的开发子进程做有界优雅等待后兜底强杀，避免僵尸进程滞留。
let didWillQuitCleanup = false;
let drainingSubprocesses = false;
app.on('will-quit', (event) => {
    if (didWillQuitCleanup) return;
    didWillQuitCleanup = true;
    if (devGlobalShortcutRegistered) {
        globalShortcut.unregisterAll();
        devGlobalShortcutRegistered = false;
    }
    clearAgentPetHitTestTimer();
    clearActiveNotifications();
    notificationRateLimiter.clear();
    localSttManager.dispose();
    const hadOpenBitFun = Boolean(openbitfunRuntime?.hasOwnedProcess?.());
    openbitfunRuntime?.stop();
    const embeddedProc = stopEmbeddedServer();
    if ((embeddedProc && embeddedProc.exitCode === null) || hadOpenBitFun) {
        if (!drainingSubprocesses) {
            drainingSubprocesses = true;
            event.preventDefault();
            let finished = false;
            const finishExit = () => {
                if (finished) return;
                finished = true;
                clearTimeout(killTimer);
                if (embeddedProc && embeddedProc.exitCode === null) {
                    terminateEmbeddedServer(embeddedProc, true);
                }
                app.exit(0);
            };
            const killTimer = setTimeout(finishExit, 1200);
            if (embeddedProc && embeddedProc.exitCode === null && !hadOpenBitFun) {
                embeddedProc.once('exit', finishExit);
            }
        }
    }
});
