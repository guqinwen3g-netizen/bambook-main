// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { clearPrivateImages, prefetchPrivateImages, schedulePrivateImagePrefetch, usePrivateImage } from './usePrivateImage';

const login = vi.hoisted(() => ({ sessionKey: 'one', user: { id: 'one' } }));
vi.mock('./auth', () => ({ useMistSession: () => login }));
vi.mock('../../../../services/authHeaders', () => ({ getAuthHeaders: () => ({ Authorization: 'Bearer private' }) }));
afterEach(() => { clearPrivateImages(); vi.unstubAllGlobals(); vi.restoreAllMocks(); login.sessionKey = 'one'; login.user.id = 'one'; });

it('authenticates images, hides previous-account content and retains only the current session after unmount', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  let finish!: (response: Response) => void;
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: true, blob: async () => new Blob(['first']) })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  vi.stubGlobal('fetch', fetcher);
  URL.createObjectURL = vi.fn(() => 'blob:private'); URL.revokeObjectURL = vi.fn();
  const host = document.createElement('div'), root = createRoot(host);
  function View() { const src = usePrivateImage('/private/image'); return src ? <img src={src} /> : null; }
  await act(async () => root.render(<View />));
  expect(fetcher).toHaveBeenCalledWith('/private/image', expect.objectContaining({ headers: { Authorization: 'Bearer private' }, credentials: 'include' }));
  expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:private');
  login.sessionKey = 'two'; login.user.id = 'two';
  await act(async () => root.render(<View />));
  expect(host.querySelector('img')).toBeNull();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:private');
  await act(async () => root.unmount());
  await act(async () => finish({ ok: true, blob: async () => new Blob(['late']) } as Response));
  expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[1][1].signal.aborted).toBe(false);
});

it('shares one authenticated image request across thumbnails and reuses it after reopening',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const fetcher=vi.fn().mockResolvedValue({ok:true,blob:async()=>new Blob(['image'])});vi.stubGlobal('fetch',fetcher);
 URL.createObjectURL=vi.fn(()=>'blob:shared');URL.revokeObjectURL=vi.fn();
 login.sessionKey='shared';
 const host=document.createElement('div'),root=createRoot(host);
 function Image(){const src=usePrivateImage('/private/shared');return src?<img src={src}/>:null;}
 await act(async()=>root.render(<><Image/><Image/></>));expect(fetcher).toHaveBeenCalledTimes(1);expect(host.querySelectorAll('img')).toHaveLength(2);
 await act(async()=>root.render(null));await act(async()=>root.render(<Image/>));expect(fetcher).toHaveBeenCalledTimes(1);
 login.sessionKey='after-shared';await act(async()=>root.render(<Image/>));expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:shared');expect(fetcher).toHaveBeenCalledTimes(2);
 await act(async()=>root.unmount());
});

it('prefetches detail previews once and lets a later detail view render without another request',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const fetcher=vi.fn().mockResolvedValue({ok:true,blob:async()=>new Blob(['prefetched'])});vi.stubGlobal('fetch',fetcher);
 URL.createObjectURL=vi.fn(()=> 'blob:prefetched');URL.revokeObjectURL=vi.fn();login.sessionKey='prefetch';
 const scope='prefetch:one:workspace-a',path='/private/product?preview=display';
 await prefetchPrivateImages(scope,[path,path],2);expect(fetcher).toHaveBeenCalledTimes(1);
 const host=document.createElement('div'),root=createRoot(host);
 function Detail(){const src=usePrivateImage(path,'workspace-a');return src?<img src={src}/>:null;}
 await act(async()=>root.render(<Detail/>));expect(host.querySelector('img')?.src).toContain('blob:prefetched');expect(fetcher).toHaveBeenCalledTimes(1);
 await act(async()=>root.unmount());
});

it('uses low priority for background images and stops the queue when cancelled', async () => {
 let finish!: (value: Response) => void;
 const fetcher = vi.fn().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
 vi.stubGlobal('fetch', fetcher);
 URL.createObjectURL = vi.fn(() => 'blob:background'); URL.revokeObjectURL = vi.fn();
 const controller = new AbortController();
 const task = prefetchPrivateImages('background:one:workspace-a', ['/private/one', '/private/two'], 1, controller.signal);
 expect(fetcher).toHaveBeenCalledWith('/private/one', expect.objectContaining({ priority: 'low' }));
 controller.abort();
 finish({ ok: true, blob: async () => new Blob(['image']) } as Response);
 await task;
 expect(fetcher).toHaveBeenCalledTimes(1);
});

it('keeps a shared foreground image available when background prefetch is cancelled', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 let finish!: (value: Response) => void;
 const fetcher = vi.fn().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
 vi.stubGlobal('fetch', fetcher); URL.createObjectURL = vi.fn(() => 'blob:visible'); URL.revokeObjectURL = vi.fn();
 login.sessionKey = 'during';
 const controller = new AbortController(), path = '/private/shared-background';
 const task = prefetchPrivateImages('during:one:workspace-a', [path, '/private/other'], 1, controller.signal);
 const host = document.createElement('div'), root = createRoot(host);
 function Image() { const src = usePrivateImage(path, 'workspace-a'); return src ? <img src={src} /> : null; }
 await act(async () => root.render(<Image />));
 controller.abort();
 await act(async () => { finish({ ok: true, blob: async () => new Blob(['image']) } as Response); await task; });
 expect(host.querySelector('img')?.src).toContain('blob:visible');
 expect(fetcher).toHaveBeenCalledTimes(1);
 await act(async () => root.unmount()); host.remove();
});

it('pauses background images when hidden and resumes the remaining queue', async () => {
 vi.useFakeTimers(); vi.stubGlobal('requestIdleCallback', undefined);
 const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
 let finish!: (value: Response) => void;
 const fetcher = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
   .mockResolvedValue({ ok: true, blob: async () => new Blob(['image']) });
 vi.stubGlobal('fetch', fetcher); URL.createObjectURL = vi.fn(() => 'blob:idle'); URL.revokeObjectURL = vi.fn();
 const stop = schedulePrivateImagePrefetch('idle:one:workspace-a', ['/private/one', '/private/two']);
 try {
  await vi.advanceTimersByTimeAsync(300); expect(fetcher).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(true); document.dispatchEvent(new Event('visibilitychange'));
  hidden.mockReturnValue(false); document.dispatchEvent(new Event('visibilitychange'));
  finish({ ok: true, blob: async () => new Blob(['image']) } as Response);
  await vi.advanceTimersByTimeAsync(300);
  expect(fetcher).toHaveBeenCalledTimes(2);
 } finally { stop(); vi.useRealTimers(); }
});

it('does not prefetch private images when data saving is requested', () => {
 vi.stubGlobal('navigator', { connection: { saveData: true } });
 const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
 const stop = schedulePrivateImagePrefetch('save:one:workspace-a', ['/private/one']);
 expect(fetcher).not.toHaveBeenCalled(); stop();
});

it('shows the original fallback while AI cutout is pending, then replaces it after the worker finishes',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;vi.useFakeTimers();
 const fetcher=vi.fn().mockResolvedValueOnce({ok:true,headers:{get:()=> 'pending'},blob:async()=>new Blob(['original'])}).mockResolvedValueOnce({ok:true,headers:{get:()=> 'ready'},blob:async()=>new Blob(['cutout'])});vi.stubGlobal('fetch',fetcher);
 URL.createObjectURL=vi.fn().mockReturnValueOnce('blob:original').mockReturnValueOnce('blob:cutout');URL.revokeObjectURL=vi.fn();login.sessionKey='worker';
 const host=document.createElement('div'),root=createRoot(host);function Image(){const src=usePrivateImage('/private/cutout','workspace-a');return src?<img src={src}/>:null;}
 try{await act(async()=>root.render(<Image/>));expect(host.querySelector('img')?.src).toContain('blob:original');await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});expect(fetcher).toHaveBeenCalledTimes(2);expect(host.querySelector('img')?.src).toContain('blob:cutout');}
 finally{await act(async()=>root.unmount());vi.useRealTimers();}
});

it('does not revoke a pending cutout blob URL while sibling images still use it during retry', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 vi.useFakeTimers();
 let finishReady!: (response: Response) => void;
 const fetcher = vi.fn()
  .mockResolvedValueOnce({ ok: true, headers: { get: () => 'pending' }, blob: async () => new Blob(['original']) })
  .mockImplementationOnce(() => new Promise(resolve => { finishReady = resolve; }));
 vi.stubGlobal('fetch', fetcher);
 URL.createObjectURL = vi.fn().mockReturnValueOnce('blob:original-shared').mockReturnValueOnce('blob:cutout-shared');
 const revokeSpy = vi.fn();
 URL.revokeObjectURL = revokeSpy;
 login.sessionKey = 'sibling-cutout';
 const host = document.createElement('div'), root = createRoot(host);
 function Image() { const src = usePrivateImage('/private/cutout-shared', 'workspace-a'); return src ? <img src={src} /> : null; }
 try {
  await act(async () => root.render(<><Image /><Image /></>));
  expect(host.querySelectorAll('img')).toHaveLength(2);
  expect(Array.from(host.querySelectorAll('img')).map(el => el.getAttribute('src'))).toEqual(['blob:original-shared', 'blob:original-shared']);

  // Timer fires while refetch is still in flight: blob URL must NOT be revoked while users > 0
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(revokeSpy).not.toHaveBeenCalledWith('blob:original-shared');

  // Once the replacement finishes and both siblings switch over, the stale blob URL is revoked cleanly
  await act(async () => { finishReady({ ok: true, headers: { get: () => 'ready' }, blob: async () => new Blob(['cutout']) } as Response); });
  expect(Array.from(host.querySelectorAll('img')).map(el => el.getAttribute('src'))).toEqual(['blob:cutout-shared', 'blob:cutout-shared']);
  expect(revokeSpy).toHaveBeenCalledWith('blob:original-shared');
 } finally {
  await act(async () => root.unmount());
  vi.useRealTimers();
 }
});

it('W165: caps pending cutout polling at 10 retries with 3s -> 5s -> 8s backoff', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 vi.useFakeTimers();
 const fetcher = vi.fn().mockImplementation(async () => ({
  ok: true,
  headers: { get: () => 'pending' },
  blob: async () => new Blob(['original']),
 }));
 vi.stubGlobal('fetch', fetcher);
 let blobSeq = 0;
 URL.createObjectURL = vi.fn(() => `blob:pending-${++blobSeq}`);
 URL.revokeObjectURL = vi.fn();
 login.sessionKey = 'backoff:local:1';
 login.user.id = 'actor-backoff';
 const host = document.createElement('div'), root = createRoot(host);
 function Image() { const src = usePrivateImage('/private/cutout-forever', 'workspace-a'); return src ? <img src={src} /> : null; }
 try {
  await act(async () => root.render(<Image />));
  expect(fetcher).toHaveBeenCalledTimes(1);

  // 1st retry at 3s
  await act(async () => { await vi.advanceTimersByTimeAsync(2999); });
  expect(fetcher).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(fetcher).toHaveBeenCalledTimes(2);

  // 2nd retry at 5s
  await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
  expect(fetcher).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(fetcher).toHaveBeenCalledTimes(3);

  // 3rd retry at 8s
  await act(async () => { await vi.advanceTimersByTimeAsync(7999); });
  expect(fetcher).toHaveBeenCalledTimes(3);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(fetcher).toHaveBeenCalledTimes(4);

  // Advance well beyond remaining retries (7 * 8s = 56s + extra minute)
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  expect(fetcher).toHaveBeenCalledTimes(11);
  expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:pending-11');
 } finally {
  await act(async () => root.unmount());
  vi.useRealTimers();
 }
});

it('W165: keeps caches and in-flight requests alive across different scopeHints in the same session, and clears when user/session changes', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 const resolvers = new Map<string, (r: Response) => void>();
 const fetcher = vi.fn().mockImplementation((url: string) => new Promise<Response>(resolve => { resolvers.set(url, resolve); }));
 vi.stubGlobal('fetch', fetcher);
 URL.createObjectURL = vi.fn((blob: Blob) => `blob:${blob.size}`);
 const revokeSpy = vi.fn();
 URL.revokeObjectURL = revokeSpy;
 // Realistic colon-containing sessionKey matching auth.tsx local mode
 login.sessionKey = 'inst:local:1';
 login.user.id = 'user-1';
 const host = document.createElement('div'), root = createRoot(host);
 function Dual() {
  const a = usePrivateImage('/private/a', 'ws-a');
  const b = usePrivateImage('/private/b', 'ws-b');
  return <>{a && <img data-id="a" src={a} />}{b && <img data-id="b" src={b} />}</>;
 }
 try {
  await act(async () => root.render(<Dual />));
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(false);
  expect(fetcher.mock.calls[1][1].signal.aborted).toBe(false);

  await act(async () => {
   resolvers.get('/private/a')!({ ok: true, blob: async () => new Blob(['a']) } as Response);
   resolvers.get('/private/b')!({ ok: true, blob: async () => new Blob(['bb']) } as Response);
  });
  expect(host.querySelector('[data-id="a"]')?.getAttribute('src')).toBe('blob:1');
  expect(host.querySelector('[data-id="b"]')?.getAttribute('src')).toBe('blob:2');
  expect(revokeSpy).not.toHaveBeenCalled();

  // Switching user within same sessionKey prefix clears both scopeHints
  login.user.id = 'user-2';
  await act(async () => root.render(<Dual />));
  expect(revokeSpy).toHaveBeenCalledWith('blob:1');
  expect(revokeSpy).toHaveBeenCalledWith('blob:2');
 } finally {
  await act(async () => root.unmount());
 }
});

it('W165: handles missing cancelIdleCallback cleanly when stopping scheduled prefetch', async () => {
 vi.useFakeTimers();
 const ric = vi.fn(() => 42);
 vi.stubGlobal('requestIdleCallback', ric);
 vi.stubGlobal('cancelIdleCallback', undefined);
 const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
 const stop = schedulePrivateImagePrefetch('idle-no-cancel:u1:ws1', ['/private/x']);
 try {
  await vi.advanceTimersByTimeAsync(300);
  expect(ric).toHaveBeenCalledTimes(1);
  expect(() => stop()).not.toThrow();
 } finally {
  hidden.mockRestore();
  vi.useRealTimers();
 }
});

it('W165-R2: honors explicit sessionScope in prefetchPrivateImages even when scopeHint contains colons', async () => {
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
 const fetcher = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['img']) });
 vi.stubGlobal('fetch', fetcher);
 URL.createObjectURL = vi.fn(() => 'blob:explicit');
 URL.revokeObjectURL = vi.fn();
 login.sessionKey = 'inst:local:2';
 login.user.id = 'actor-explicit';
 const sessionScope = `${login.sessionKey}:${login.user.id}`;
 const path = '/private/colon-hint';
 await prefetchPrivateImages(`${sessionScope}:ws:sub`, [path], 1, undefined, sessionScope);
 expect(fetcher).toHaveBeenCalledTimes(1);
 const host = document.createElement('div'), root = createRoot(host);
 function View() { const src = usePrivateImage(path, 'ws:sub'); return src ? <img src={src} /> : null; }
 try {
  await act(async () => root.render(<View />));
  expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:explicit');
  expect(fetcher).toHaveBeenCalledTimes(1);
 } finally {
  await act(async () => root.unmount());
 }
});
