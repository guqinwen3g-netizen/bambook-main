import { afterEach, describe, expect, it, vi } from 'vitest';
import { Semaphore } from '../ai/runtime';
import { resetDailyBriefShutdownForTests, scheduleDailyBriefGeneration, stopDailyBriefs } from './dailyBrief';
import { createGracefulShutdown } from '../healthRoute';

describe('Wave C2 backend memory, queue bounds, and graceful shutdown hardening', () => {
  afterEach(() => {
    resetDailyBriefShutdownForTests();
    vi.restoreAllMocks();
  });

  it('Semaphore rejects overflow with 503, times out stalled waiters, and immediately evicts aborted callers', async () => {
    const sem = new Semaphore('test-lane', 1, { maxQueue: 1, queueTimeoutMs: 60 });
    let releaseFirst!: () => void;
    const firstDone = new Promise<void>(r => { releaseFirst = r; });

    const p1 = sem.run(async () => { await firstDone; return 'one'; });
    const ac = new AbortController();
    const p2 = sem.run(async () => 'two', { signal: ac.signal });

    // Queue is now full (1 running + 1 queued == maxQueue 1)
    await expect(sem.run(async () => 'three')).rejects.toMatchObject({
      code: 'SEMAPHORE_QUEUE_FULL',
      statusCode: 503,
    });

    // Aborting queued caller p2 immediately frees the queue slot
    ac.abort();
    await expect(p2).rejects.toMatchObject({ name: 'AbortError' });
    expect(sem.snapshot().queued).toBe(0);

    // Next queued caller times out cleanly if p1 stays busy beyond queueTimeoutMs
    const pTimeout = sem.run(async () => 'four');
    await expect(pTimeout).rejects.toMatchObject({
      code: 'SEMAPHORE_QUEUE_TIMEOUT',
      statusCode: 503,
    });

    releaseFirst();
    await expect(p1).resolves.toBe('one');
    expect(sem.snapshot().running).toBe(0);
    expect(sem.snapshot().queued).toBe(0);
  });

  it('stopDailyBriefs blocks new schedules and awaits in-flight brief generation', async () => {
    let finish!: () => void;
    const gate = new Promise<void>(r => { finish = r; });
    let completed = false;
    const ok = scheduleDailyBriefGeneration('ws1:u1', async () => {
      await gate;
      completed = true;
    }, { tenantKey: 'ws1' });
    expect(ok).toBe(true);

    const stopping = stopDailyBriefs(1_000);
    // Once shutdown starts, new background schedules are refused immediately
    expect(scheduleDailyBriefGeneration('ws1:u2', async () => undefined, { tenantKey: 'ws1' })).toBe(false);
    expect(completed).toBe(false);
    finish();
    await stopping;
    expect(completed).toBe(true);
  });

  it('createGracefulShutdown runs onAfterShutdown strictly after disconnect completes', async () => {
    const order: string[] = [];
    const server = {
      close: (cb: (err?: Error) => void) => { order.push('server.close'); cb(); },
      closeIdleConnections: () => { order.push('server.closeIdle'); },
    };
    let done!: () => void;
    const exited = new Promise<void>(r => { done = r; });
    const stop = createGracefulShutdown({
      label: 'wavec-test',
      server,
      stopWorkers: async () => { order.push('stopWorkers'); },
      disconnect: async () => { order.push('disconnect'); },
      onAfterShutdown: () => { order.push('onAfterShutdown'); },
      exit: () => { order.push('exit'); done(); },
      log: () => undefined,
      logError: () => undefined,
    });
    stop('SIGTERM');
    await exited;
    expect(order.indexOf('disconnect')).toBeLessThan(order.indexOf('onAfterShutdown'));
    expect(order.indexOf('onAfterShutdown')).toBeLessThan(order.indexOf('exit'));
  });
});
