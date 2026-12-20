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
});
