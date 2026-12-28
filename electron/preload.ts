// Bambook — Electron preload bridge.
//
// Runs in an isolated world between the main process and the renderer.
// Anything the renderer needs from Node/Electron must be explicitly exposed
// here via contextBridge — never relax contextIsolation/nodeIntegration to
// avoid this step.
//
// At B1 we expose only a tiny diagnostic surface so the renderer can confirm
// it is actually running inside Electron (used by B1f smoke check). Real IPC
// handlers (database queries, Express endpoints replaced by ipcMain.handle,
// file dialogs, etc.) land in B8.

import { contextBridge, ipcRenderer } from 'electron';

// Sandboxed preload (`sandbox: true`) must never pull Node built-ins (`node:path`, `node:url`, etc.).
// Keep these chrome constants strictly self-contained and parity-tested against `electron/mainSecurity.ts`.
const ELECTRON_CHROME_STYLE_ID = 'bambook-electron-chrome';
const ELECTRON_CHROME_CSS = [
    'html.is-electron-mac .mist-side { padding-top: 0; }',
    'html.is-electron-mac .mist-side > .mist-brand { padding-top: 42px; height: auto; min-height: 78px; }',
    'html.is-electron-mac .mist-auth-brand { padding-top: max(clamp(24px, 4vw, 48px), 48px); }',
    '@media (max-width: 760px) { html.is-electron-mac .mist-topbar { padding-left: 84px; } }',
    'html.is-electron .mist-topbar, html.is-electron .mist-brand, html.is-electron .mist-auth-brand { -webkit-app-region: drag; }',
    'html.is-electron .mist-brand[role="button"], html.is-electron .mist-brand[tabindex], html.is-electron :is(.mist-topbar, .mist-brand, .mist-auth-brand) :is(button, a, input, select, textarea, label, summary, [role="button"], [role="link"], [role="menuitem"], [role="combobox"], [role="tab"], [tabindex], [contenteditable="true"], .mist-search, .mist-nav-item, .mist-pill, .mist-ask, .mist-sync, .mist-top-actions, .mist-side-toggle, .mist-side-close, .mist-crumbs .mist-mono) { -webkit-app-region: no-drag; }',
].join('\n');

function resolvePreloadHostClasses(platform: NodeJS.Platform): string[] {
    const classes = ['is-electron'];
    if (platform === 'darwin') classes.push('is-electron-mac');
    else if (platform === 'win32') classes.push('is-electron-win');
    else if (platform === 'linux') classes.push('is-electron-linux');
    return classes;
}

function isPreloadAgentPetSearch(search: string | null | undefined): boolean {
    if (typeof search !== 'string' || !search) return false;
    try {
        const value = new URLSearchParams(search).get('bambookAgentPet');
        return Boolean(value && value.trim().length > 0);
    } catch {
        return false;
    }
}

function initPreloadBridges(): void {
    // Only the top-level main frame may receive Electron preload bridges or DOM hooks.
    // Embedded iframes / subframes must never receive any contextBridge APIs.
    if (process.isMainFrame !== true) {
        return;
    }

    contextBridge.exposeInMainWorld('bambook', {
        // Read-only metadata. No function that triggers side effects yet.
        platform: process.platform,
        versions: {
            electron: process.versions.electron,
            chrome: process.versions.chrome,
            node: process.versions.node,
        },
    });

    // Window-control bridge — used by components/WindowControls.tsx to drive
    // the hover-revealed traffic-light / min-max-close buttons in the
    // frameless window. Each method is a thin wrapper around the matching
    // ipcMain.handle in electron/main.ts. Kept separate from the `bambook`
    // namespace so the surface area is obvious during security review.
    contextBridge.exposeInMainWorld('bambookWindow', {
        setTrafficLights: (visible: boolean) =>
            ipcRenderer.invoke('window:set-traffic-lights', visible),
        minimize: () => ipcRenderer.invoke('window:minimize'),
        toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
        close: () => ipcRenderer.invoke('window:close'),
        isFullScreen: () =>
            ipcRenderer.invoke('window:is-fullscreen') as Promise<boolean>,
        onFullScreenChange: (cb: (fs: boolean) => void) => {
            const handler = (_e: unknown, fs: boolean) => cb(fs);
            ipcRenderer.on('window:fullscreen-changed', handler);
            // Returns an unsubscribe so the renderer can clean up on unmount.
            return () => ipcRenderer.removeListener('window:fullscreen-changed', handler);
        },
    });

    // D2 主动提醒引擎 — 桌面原生推送桥。渲染进程在窗口不可见且收到
    // warning/critical 预警时调用 showNative；点击 OS 通知后主进程回发
    // notification:open-link，渲染端订阅后执行路由跳转。
    contextBridge.exposeInMainWorld('bambookNotification', {
        showNative: (payload: { title: string; body?: string; link?: string }) =>
            ipcRenderer.invoke('notification:show-native', payload) as Promise<{ ok: boolean; reason?: string }>,
        onOpenLink: (cb: (link: string) => void) => {
            let disposed = false;
            const handler = (_e: unknown, link: string) => {
                if (!disposed) cb(link);
            };
            ipcRenderer.on('notification:open-link', handler);
            void Promise.resolve(ipcRenderer.invoke('notification:consume-pending-link'))
                .then((pending: unknown) => {
                    if (!disposed && typeof pending === 'string' && pending) cb(pending);
                })
                .catch(() => undefined);
            return () => {
                disposed = true;
                ipcRenderer.removeListener('notification:open-link', handler);
            };
        },
    });

    // 后端健康检查 & 内嵌启动（给前端设置页用）
    // Top-level main frame verified above; expose runtime/server/STT/agent bridges.
    // Packaged security boundaries are enforced in main.ts (`openbitfun:start` requires local opt-in;
    // `server:start-embedded` / `server:stop-embedded` are dev-only).
    contextBridge.exposeInMainWorld('bambookOpenBitFun', {
        start: () => ipcRenderer.invoke('openbitfun:start'),
        status: () => ipcRenderer.invoke('openbitfun:status'),
    });

    contextBridge.exposeInMainWorld('bambookServer', {
        health: (host: string, port: number) =>
            ipcRenderer.invoke('server:health', host, port) as Promise<{ ok: boolean; ms?: number }>,
        startEmbedded: () =>
            ipcRenderer.invoke('server:start-embedded') as Promise<{ started: boolean }>,
        stopEmbedded: () =>
            ipcRenderer.invoke('server:stop-embedded') as Promise<{ stopped: boolean }>,
    });

    contextBridge.exposeInMainWorld('bambookLocalSTT', {
        status: () =>
            ipcRenderer.invoke('stt:local-status') as Promise<LocalSttStatusResult>,
        prepare: () =>
            ipcRenderer.invoke('stt:local-prepare') as Promise<LocalSttPrepareResult>,
        start: () =>
            ipcRenderer.invoke('stt:local-start') as Promise<LocalSttStartResult>,
        pushPcm: (sessionId: string, pcm: ArrayBuffer, sampleRate: number) =>
            ipcRenderer.invoke('stt:local-push-pcm', { sessionId, pcm, sampleRate }) as Promise<LocalSttPushResult>,
        finish: (sessionId: string) =>
            ipcRenderer.invoke('stt:local-finish', sessionId) as Promise<LocalSttFinishResult>,
        stop: (sessionId: string) =>
            ipcRenderer.invoke('stt:local-stop', sessionId) as Promise<{ ok: boolean; error?: string }>,
    });

    installAgentPetRendererErrorBridge();

    contextBridge.exposeInMainWorld('bambookAgent', {
        getActivity: () =>
            ipcRenderer.invoke('agent-os:get-activity') as Promise<AgentActivitySnapshot>,
        publishActivity: (snapshot: AgentActivitySnapshot) =>
            ipcRenderer.invoke('agent-os:publish-activity', snapshot) as Promise<AgentActivitySnapshot>,
        openPetWindow: () =>
            ipcRenderer.invoke('agent-os:open-pet-window') as Promise<{ ok: boolean; reason?: string }>,
        focusView: (view: 'assistant' | 'system-settings') =>
            ipcRenderer.invoke('agent-os:focus-view', view) as Promise<{ ok: boolean }>,
        setPetMenuOpen: (open: boolean) =>
            ipcRenderer.invoke('agent-os:set-pet-menu-open', open) as Promise<{ ok: boolean; offsetX?: number; offsetY?: number }>,
        setPetMousePassthrough: (passthrough: boolean) =>
            ipcRenderer.invoke('agent-os:set-pet-mouse-passthrough', passthrough) as Promise<{ ok: boolean }>,
        setPetMouseCapture: (capture: boolean) =>
            ipcRenderer.invoke('agent-os:set-pet-mouse-capture', capture) as Promise<{ ok: boolean }>,
        setPetHitRegions: (regions: Array<{ x: number; y: number; width: number; height: number }>) =>
            ipcRenderer.invoke('agent-os:set-pet-hit-regions', regions) as Promise<{ ok: boolean }>,
        movePetWindowBy: (delta: { dx: number; dy: number }) =>
            ipcRenderer.invoke('agent-os:move-pet-window-by', delta) as Promise<{ ok: boolean }>,
        onFocusView: (cb: (view: 'assistant' | 'system-settings') => void) => {
            const handler = (_e: unknown, view: 'assistant' | 'system-settings') => cb(view);
            ipcRenderer.on('agent-os:focus-view', handler);
            return () => ipcRenderer.removeListener('agent-os:focus-view', handler);
        },
        onActivity: (cb: (snapshot: AgentActivitySnapshot) => void) => {
            const handler = (_e: unknown, snapshot: AgentActivitySnapshot) => cb(snapshot);
            ipcRenderer.on('agent-os:activity', handler);
            return () => ipcRenderer.removeListener('agent-os:activity', handler);
        },
        onPetRendererError: (cb: (payload: AgentPetRendererErrorPayload) => void) => {
            const handler = (_e: unknown, payload: AgentPetRendererErrorPayload) => cb(payload);
            ipcRenderer.on('agent-os:pet-renderer-error', handler);
            return () => ipcRenderer.removeListener('agent-os:pet-renderer-error', handler);
        },
    });

    // Tag <html> with Electron host classes and inject minimal Electron-only
    // chrome CSS (`<style id="bambook-electron-chrome">`) for macOS traffic-light
    // clearance and topbar/brand drag regions while keeping interactive controls
    // strictly `no-drag`. Skipped for the auxiliary Agent Pet overlay window.
    window.addEventListener('DOMContentLoaded', () => {
        if (isPreloadAgentPetSearch(window.location?.search)) return;
        if (typeof document === 'undefined' || !document.documentElement) return;

        const html = document.documentElement;
        for (const cls of resolvePreloadHostClasses(process.platform)) {
            html.classList.add(cls);
        }

        if (!document.getElementById(ELECTRON_CHROME_STYLE_ID)) {
            const style = document.createElement('style');
            style.id = ELECTRON_CHROME_STYLE_ID;
            style.textContent = ELECTRON_CHROME_CSS;
            (document.head || html).appendChild(style);
        }
    });
}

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

function readAgentPetRendererErrorFromOverlay(overlay: Element): AgentPetRendererErrorPayload {
    const root = overlay.shadowRoot || overlay;
    const text = (root.textContent || '').replace(/\s+/g, ' ').trim();
    return {
        message: text || 'Agent 浮窗渲染错误',
        source: 'vite-error-overlay',
    };
}

function reportAgentPetRendererError(payload: AgentPetRendererErrorPayload) {
    ipcRenderer.send('agent-os:pet-renderer-error', {
        ...payload,
        message: String(payload.message || 'Agent 浮窗渲染错误').slice(0, 600),
        stack: payload.stack ? String(payload.stack).slice(0, 1800) : undefined,
        source: payload.source ? String(payload.source).slice(0, 80) : undefined,
    });
}

function installAgentPetRendererErrorBridge() {
    if (new URLSearchParams(window.location.search).get('bambookAgentPet') !== '1') return;

    const applyPetHostClass = () => {
        document.documentElement?.classList.add('bambook-agent-pet-host');
        document.body?.classList.add('bambook-agent-pet-host');
    };

    applyPetHostClass();

    window.addEventListener('error', (event) => {
        reportAgentPetRendererError({
            message: event.message || event.error?.message || 'Agent 浮窗运行错误',
            stack: event.error?.stack,
            source: 'window.error',
        });
    });

    window.addEventListener('unhandledrejection', (event) => {
        const reason = event.reason;
        reportAgentPetRendererError({
            message: reason?.message || String(reason || 'Agent 浮窗异步错误'),
            stack: reason?.stack,
            source: 'unhandledrejection',
        });
    });

    const handleOverlay = (overlay: Element) => {
        (overlay as HTMLElement).style.display = 'none';
        reportAgentPetRendererError(readAgentPetRendererErrorFromOverlay(overlay));
    };

    const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            mutation.addedNodes.forEach((node) => {
                if (!(node instanceof Element)) return;
                if (node.tagName.toLowerCase() === 'vite-error-overlay') {
                    handleOverlay(node);
                    return;
                }
                node.querySelectorAll?.('vite-error-overlay').forEach(handleOverlay);
            });
        }
    });

    window.addEventListener('DOMContentLoaded', () => {
        applyPetHostClass();
        document.querySelectorAll('vite-error-overlay').forEach(handleOverlay);
        observer.observe(document.documentElement, { childList: true, subtree: true });
    });
}

initPreloadBridges();

// Type augmentation for renderer code (kept here so the preload contract and
// the renderer-visible shape never drift). Imported via `electron/preload.d.ts`
// reference if/when the renderer starts using `window.bambook`.
export type BambookBridge = {
    platform: NodeJS.Platform;
    versions: { electron: string; chrome: string; node: string };
};

export type BambookWindowBridge = {
    setTrafficLights: (visible: boolean) => Promise<void>;
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<void>;
    close: () => Promise<void>;
    isFullScreen: () => Promise<boolean>;
    onFullScreenChange: (cb: (fs: boolean) => void) => () => void;
};

export type BambookNotificationBridge = {
    showNative: (payload: { title: string; body?: string; link?: string }) => Promise<{ ok: boolean; reason?: string }>;
    onOpenLink: (cb: (link: string) => void) => () => void;
};

export type BambookServerBridge = {
    health: (host: string, port: number) => Promise<{ ok: boolean; ms?: number }>;
    startEmbedded: () => Promise<{ started: boolean }>;
    stopEmbedded: () => Promise<{ stopped: boolean }>;
};



export type LocalSttModelStatus = {
    exists: boolean;
    dir: string;
    files?: Record<string, string>;
};

export type LocalSttStatusResult = {
    ok: boolean;
    platform: NodeJS.Platform;
    arch: string;
    sherpaVersion?: string;
    activeSessions: number;
    model: LocalSttModelStatus;
    error?: string;
};

export type LocalSttPrepareResult = {
    ok: boolean;
    sherpaVersion?: string;
    model?: Pick<LocalSttModelStatus, 'dir' | 'exists'>;
    error?: string;
};

export type LocalSttStartResult = {
    ok: boolean;
    sessionId?: string;
    sampleRate?: number;
    error?: string;
};

export type LocalSttPushResult = {
    ok: boolean;
    text?: string;
    isEndpoint?: boolean;
    isFinal?: boolean;
    error?: string;
};

export type LocalSttFinishResult = {
    ok: boolean;
    text?: string;
    isFinal?: boolean;
    error?: string;
};

export type BambookLocalSTTBridge = {
    status: () => Promise<LocalSttStatusResult>;
    prepare: () => Promise<LocalSttPrepareResult>;
    start: () => Promise<LocalSttStartResult>;
    pushPcm: (sessionId: string, pcm: ArrayBuffer, sampleRate: number) => Promise<LocalSttPushResult>;
    finish: (sessionId: string) => Promise<LocalSttFinishResult>;
    stop: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
};

export type BambookAgentBridge = {
    getActivity: () => Promise<AgentActivitySnapshot>;
    publishActivity: (snapshot: AgentActivitySnapshot) => Promise<AgentActivitySnapshot>;
    openPetWindow: () => Promise<{ ok: boolean; reason?: string }>;
    focusView: (view: 'assistant' | 'system-settings') => Promise<{ ok: boolean }>;
    setPetMenuOpen: (open: boolean) => Promise<{ ok: boolean; offsetX?: number; offsetY?: number }>;
    setPetMousePassthrough: (passthrough: boolean) => Promise<{ ok: boolean }>;
    setPetMouseCapture: (capture: boolean) => Promise<{ ok: boolean }>;
    setPetHitRegions: (regions: Array<{ x: number; y: number; width: number; height: number }>) => Promise<{ ok: boolean }>;
    movePetWindowBy: (delta: { dx: number; dy: number }) => Promise<{ ok: boolean }>;
    onFocusView: (cb: (view: 'assistant' | 'system-settings') => void) => () => void;
    onActivity: (cb: (snapshot: AgentActivitySnapshot) => void) => () => void;
    onPetRendererError: (cb: (payload: AgentPetRendererErrorPayload) => void) => () => void;
};
