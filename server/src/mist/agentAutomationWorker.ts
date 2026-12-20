/** 自动模式的调度：定时扫描已启用的规则，按规则所有者的当前权限判断并触发。没有人登录也能运行。 */
import type { TokenPayload } from '../auth/service';
import type { MakeServiceCredential } from './agentIdentities';
import type { AutomationAuthority } from './agentAutomations';
import type { MistRepository } from './repository';

export const DEFAULT_AUTOMATION_JOB_TIMEOUT_MS = 30_000;
export const DEFAULT_AUTOMATION_STOP_DRAIN_MS = 5_000;
export const MAX_GLOBAL_IN_FLIGHT = 8;

type InFlightEntry = {
  promise: Promise<'done' | 'error'>;
  controller: AbortController;
};

function safeErrorTag(error: unknown): string {
  const raw = error && typeof error === 'object'
    ? (typeof (error as { code?: unknown }).code === 'string' && (error as { code: string }).code)
      || (typeof (error as { name?: unknown }).name === 'string' && (error as { name: string }).name)
      || 'Error'
    : typeof error;
  return /^[A-Za-z0-9_.-]{1,64}$/.test(raw) ? raw : 'unknown';
}

export class MistAutomationWorker {
  private timer?: ReturnType<typeof setInterval>;
  private scanning = false;
  private stopped = false;
  private scanDone: Promise<void> = Promise.resolve();
  private inFlight = new Map<string, InFlightEntry>();
  private cancelActiveWait?: () => void;

  constructor(
    private repository: MistRepository,
    private options: { make: MakeServiceCredential; localActor?: (id: string) => Promise<TokenPayload> | TokenPayload; tickMs?: number; maxPages?: number; jobTimeoutMs?: number; stopDrainMs?: number; maxGlobalInFlight?: number; onError?: (code: string) => void; now?: () => number },
  ) {}

  private now() { return this.options.now?.() ?? Date.now(); }

  async actor(grant: AutomationAuthority): Promise<TokenPayload> {
    const base = this.options.localActor ? await this.options.localActor(grant.ownerId) : { userId: grant.ownerId, roles: [], permissions: [], departmentIds: [], authorizationLoaded: true as const };
    return { ...base, ...(grant.companyId ? { companyId: grant.companyId } : {}), iat: Math.floor(grant.issuedAt / 1000), credentialVersion: grant.credentialVersion } as TokenPayload;
  }

  start(tickMs = this.options.tickMs ?? 30_000) {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => void this.tick(), tickMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    try {
      this.cancelActiveWait?.();
    } catch {
      // Isolate synchronous abort listener errors so remaining jobs still abort and drain proceeds.
    }
    for (const entry of this.inFlight.values()) {
      try {
        entry.controller.abort();
      } catch {
        // Isolate synchronous abort listener errors so remaining jobs still abort and drain proceeds.
      }
    }
    await this.scanDone;
    if (this.inFlight.size === 0) return;
    const drainMs = Number.isFinite(this.options.stopDrainMs) && this.options.stopDrainMs! >= 0
      ? Math.floor(this.options.stopDrainMs!)
      : DEFAULT_AUTOMATION_STOP_DRAIN_MS;
    if (drainMs === 0) return;
    const pending = [...this.inFlight.values()].map(entry => entry.promise);
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise<void>(resolve => {
          drainTimer = setTimeout(resolve, drainMs);
          (drainTimer as { unref?: () => void }).unref?.();
        }),
      ]);
    } finally {
      if (drainTimer !== undefined) clearTimeout(drainTimer);
    }
  }

  async tick() {
    if (this.scanning || this.stopped) return this.scanDone;
    this.scanning = true;
    let end!: () => void;
    this.scanDone = new Promise<void>(resolve => { end = resolve; });
    try {
      const maxPages = Number.isFinite(this.options.maxPages) ? Math.max(1, Math.floor(this.options.maxPages!)) : 100;
      const maxGlobalInFlight = Number.isFinite(this.options.maxGlobalInFlight) && this.options.maxGlobalInFlight! >= 1
        ? Math.max(1, Math.floor(this.options.maxGlobalInFlight!))
        : MAX_GLOBAL_IN_FLIGHT;
      const seenCursors = new Set<string>();
      let after: string | undefined;
      let pages = 0;
      let saturationHit = false;
      do {
        if (this.stopped) break;
        const page = await this.repository.dueAutomations(50, after);
        pages++;
        const timeoutMs = Number.isFinite(this.options.jobTimeoutMs) && this.options.jobTimeoutMs! > 0
          ? Math.max(1, Math.floor(this.options.jobTimeoutMs!))
          : DEFAULT_AUTOMATION_JOB_TIMEOUT_MS;
        for (const job of page.jobs) {
          if (this.stopped) break;
          const jobKey = JSON.stringify([job.workspaceId, job.id]);
          if (this.inFlight.has(jobKey)) continue;
          if (this.inFlight.size >= maxGlobalInFlight) {
            saturationHit = true;
            this.options.onError?.('AUTOMATION_GLOBAL_IN_FLIGHT_LIMIT');
            break;
          }
          const controller = new AbortController();
          let waitAbandoned: 'timeout' | 'stop' | undefined;
          let jobSettled = false;
          const abandonWait = (reason: 'timeout' | 'stop') => {
            if (waitAbandoned) return;
            waitAbandoned = reason;
            if (!jobSettled && !controller.signal.aborted) controller.abort();
          };
          const runPromise = (async () => {
            const actor = await this.actor(job.authority);
            if (this.stopped || waitAbandoned || controller.signal.aborted) return;
            await this.repository.runAutomation(actor, job.workspaceId, job.id, this.options.make, this.now(), job.version, controller.signal);
          })();
          const settledPromise = runPromise
            .then(
              () => {
                jobSettled = true;
                return 'done' as const;
              },
              (error: unknown) => {
                jobSettled = true;
                if (waitAbandoned) {
                  console.warn(`[agent-automation] late rejection after ${waitAbandoned}: ${safeErrorTag(error)}`);
                }
                return 'error' as const;
              },
            )
            .finally(() => {
              this.inFlight.delete(jobKey);
            });
          this.inFlight.set(jobKey, { promise: settledPromise, controller });
          let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
          let resolveWait: ((v: 'stopped') => void) | undefined;
          const waitCancelPromise = new Promise<'stopped'>(resolve => {
            resolveWait = resolve;
          });
          this.cancelActiveWait = () => {
            if (timeoutTimer !== undefined) {
              clearTimeout(timeoutTimer);
              timeoutTimer = undefined;
            }
            try {
              abandonWait('stop');
            } finally {
              resolveWait?.('stopped');
            }
          };
          try {
            const timeoutPromise = new Promise<'timeout'>(resolve => {
              timeoutTimer = setTimeout(() => {
                try {
                  abandonWait('timeout');
                } catch (error) {
                  console.warn(`[agent-automation] timeout abort failed: ${safeErrorTag(error)}`);
                } finally {
                  resolve('timeout');
                }
              }, timeoutMs);
              (timeoutTimer as { unref?: () => void }).unref?.();
            });
            const outcome = await Promise.race([settledPromise, timeoutPromise, waitCancelPromise]);
            if (outcome === 'stopped') {
              abandonWait('stop');
              break;
            } else if (outcome === 'timeout') {
              abandonWait('timeout');
              this.options.onError?.('AUTOMATION_RUN_TIMEOUT');
            } else if (outcome === 'error') {
              this.options.onError?.('AUTOMATION_RUN_FAILED');
            }
          } finally {
            this.cancelActiveWait = undefined;
            if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
          }
        }
        if (saturationHit) break;
        const next = page.next;
        if (!next) break;
        if (next === after || seenCursors.has(next)) {
          this.options.onError?.('AUTOMATION_SCAN_CURSOR_LOOP');
          break;
        }
        if (pages >= maxPages) {
          this.options.onError?.('AUTOMATION_SCAN_PAGE_LIMIT');
          break;
        }
        seenCursors.add(next);
        after = next;
      } while (!this.stopped);
    } catch {
      this.options.onError?.('AUTOMATION_SCAN_FAILED');
    } finally {
      this.scanning = false;
      end();
    }
  }
}
