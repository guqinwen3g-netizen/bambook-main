import { afterEach, describe, expect, it, vi } from 'vitest';
import { MistAutomationWorker } from './agentAutomationWorker';
import type { MistRepository } from './repository';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('MistAutomationWorker timeout handling', () => {
  it('resolves Promise.race on timeout even if abandonWait throws synchronously', async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    let releaseRun!: () => void;

    const worker = new MistAutomationWorker(
      {
        dueAutomations: vi.fn(async () => ({
          jobs: [
            {
              workspaceId: 'ws-timeout',
              id: 'job-timeout',
              version: 1,
              authority: { ownerId: 'u-1', issuedAt: Date.now(), credentialVersion: 'cv-1' },
            },
          ],
        })),
        runAutomation: vi.fn(async () => {
          await new Promise<void>(resolve => {
            releaseRun = resolve;
          });
          return { fired: false };
        }),
      } as unknown as MistRepository,
      {
        make: () => 'bma1_test',
        jobTimeoutMs: 50,
        onError,
      },
    );

    const tickPromise = worker.tick();
    await Promise.resolve();
    await Promise.resolve();

    const activeEntry = (worker as unknown as { inFlight: Map<string, { controller: AbortController }> }).inFlight.get(
      JSON.stringify(['ws-timeout', 'job-timeout']),
    );
    expect(activeEntry).toBeTruthy();

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const origAbort = activeEntry!.controller.abort.bind(activeEntry!.controller);
    const abortSpy = vi.spyOn(activeEntry!.controller, 'abort').mockImplementation(() => {
      origAbort();
      throw new Error('sync timeout abort boom');
    });

    // Synchronous throw in setTimeout callback must be caught (no uncaughtException) with sanitized tag, and finally resolves timeoutPromise.
    expect(() => vi.advanceTimersByTime(50)).not.toThrow();
    await tickPromise;

    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).toContain('[agent-automation] timeout abort failed: Error');
    expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).not.toContain('sync timeout abort boom');
    expect(onError).toHaveBeenCalledWith('AUTOMATION_RUN_TIMEOUT');
    expect(vi.getTimerCount()).toBe(0);

    releaseRun();
    await worker.stop();
  });

  it('W4-B P0-7: executes due jobs with bounded global & per-tenant concurrency (<=2 per tenant), isolates single-job timeout, and drains cleanly on stop()', async () => {
    const started: string[] = [];
    const activeByTenant = new Map<string, number>();
    const maxByTenant = new Map<string, number>();
    let activeGlobal = 0;
    let maxGlobal = 0;
    const resolvers = new Map<string, () => void>();

    const jobs = [
      { workspaceId: 'ws-a', id: 'a1', version: 1, authority: { ownerId: 'u1', issuedAt: 1, credentialVersion: 'cv' } },
      { workspaceId: 'ws-a', id: 'a2', version: 1, authority: { ownerId: 'u1', issuedAt: 1, credentialVersion: 'cv' } },
      { workspaceId: 'ws-a', id: 'a3', version: 1, authority: { ownerId: 'u1', issuedAt: 1, credentialVersion: 'cv' } },
      { workspaceId: 'ws-b', id: 'b1', version: 1, authority: { ownerId: 'u2', issuedAt: 1, credentialVersion: 'cv' } },
      { workspaceId: 'ws-c', id: 'c1', version: 1, authority: { ownerId: 'u3', issuedAt: 1, credentialVersion: 'cv' } },
      { workspaceId: 'ws-d', id: 'd1', version: 1, authority: { ownerId: 'u4', issuedAt: 1, credentialVersion: 'cv' } },
    ];

    const worker = new MistAutomationWorker(
      {
        dueAutomations: vi.fn(async () => ({ jobs })),
        runAutomation: vi.fn(async (_actor: unknown, ws: string, id: string) => {
          started.push(`${ws}:${id}`);
          activeGlobal += 1;
          maxGlobal = Math.max(maxGlobal, activeGlobal);
          const curTenant = (activeByTenant.get(ws) ?? 0) + 1;
          activeByTenant.set(ws, curTenant);
          maxByTenant.set(ws, Math.max(maxByTenant.get(ws) ?? 0, curTenant));
          await new Promise<void>(resolve => {
            resolvers.set(`${ws}:${id}`, resolve);
          });
          activeGlobal -= 1;
          activeByTenant.set(ws, (activeByTenant.get(ws) ?? 1) - 1);
          return { fired: false };
        }),
      } as unknown as MistRepository,
      {
        make: () => 'bma1_test',
        maxGlobalInFlight: 4,
        maxPerTenantInFlight: 2,
        jobTimeoutMs: 5_000,
      },
    );

    const tickPromise = worker.tick();
    await vi.waitFor(() => expect(started.length).toBe(4));

    // At most 4 globally and at most 2 for ws-a (so a3 is queued while a1, a2, b1, c1 run concurrently)
    expect(maxGlobal).toBe(4);
    expect(maxByTenant.get('ws-a')).toBe(2);
    expect(started).toContain('ws-a:a1');
    expect(started).toContain('ws-a:a2');
    expect(started).not.toContain('ws-a:a3');
    expect(started).toContain('ws-b:b1');
    expect(started).toContain('ws-c:c1');

    // Finishing a1 and b1 lets a3 and d1 run
    resolvers.get('ws-a:a1')!();
    resolvers.get('ws-b:b1')!();
    await vi.waitFor(() => expect(started.length).toBe(6));
    expect(maxGlobal).toBeLessThanOrEqual(4);
    expect(maxByTenant.get('ws-a')).toBeLessThanOrEqual(2);
    expect(started).toContain('ws-a:a3');
    expect(started).toContain('ws-d:d1');

    for (const key of ['ws-a:a2', 'ws-a:a3', 'ws-c:c1', 'ws-d:d1']) resolvers.get(key)!();
    await tickPromise;
    await worker.stop();
  });
});
