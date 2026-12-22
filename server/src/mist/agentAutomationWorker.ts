/** 自动模式的调度：定时扫描已启用的规则，按规则所有者的当前权限判断并触发。没有人登录也能运行。 */
import type { TokenPayload } from '../auth/service';
import type { MakeServiceCredential } from './agentIdentities';
import type { AutomationAuthority } from './agentAutomations';
import type { MistRepository } from './repository';

export const DEFAULT_AUTOMATION_JOB_TIMEOUT_MS = 30_000;
export const DEFAULT_AUTOMATION_STOP_DRAIN_MS = 5_000;
export const MAX_GLOBAL_IN_FLIGHT = 8;
export const MAX_PER_TENANT_IN_FLIGHT = 2;

type InFlightEntry = {
  promise: Promise<'done' | 'error'>;
  controller: AbortController;
  workspaceId: string;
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
  private inFlightByTenant = new Map<string, number>();
  private activeWaitCancels = new Set<() => void>();
  private lastScannedId?: string;

  constructor(
    private repository: MistRepository,
    private options: {
      make: MakeServiceCredential;
      localActor?: (id: string) => Promise<TokenPayload> | TokenPayload;
      tickMs?: number;
      maxPages?: number;
      jobTimeoutMs?: number;
      stopDrainMs?: number;
      maxGlobalInFlight?: number;
      maxPerTenantInFlight?: number;
      onError?: (code: string) => void;
      now?: () => number;
    },
  ) {}

  private now() { return this.options.now?.() ?? Date.now(); }

  private tenantInFlightCount(workspaceId: string): number {
    return this.inFlightByTenant.get(workspaceId) ?? 0;
  }

  private incrementTenantInFlight(workspaceId: string): void {
    this.inFlightByTenant.set(workspaceId, (this.inFlightByTenant.get(workspaceId) ?? 0) + 1);
  }

  private decrementTenantInFlight(workspaceId: string): void {
    const remaining = (this.inFlightByTenant.get(workspaceId) ?? 1) - 1;
    if (remaining <= 0) this.inFlightByTenant.delete(workspaceId);
    else this.inFlightByTenant.set(workspaceId, remaining);
  }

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
    for (const cancel of [...this.activeWaitCancels]) {
      try {
        cancel();
      } catch {
        // Isolate synchronous abort listener errors so remaining jobs still abort and drain proceeds.
      }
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
      const maxPerTenantInFlight = Number.isFinite(this.options.maxPerTenantInFlight) && this.options.maxPerTenantInFlight! >= 1
        ? Math.max(1, Math.floor(this.options.maxPerTenantInFlight!))
        : MAX_PER_TENANT_IN_FLIGHT;
      const seenCursors = new Set<string>();
      let after: string | undefined = this.lastScannedId;
      let wrapped = false;
      let pages = 0;
      let saturationHit = false;
      do {
        if (this.stopped) break;
        const page = await this.repository.dueAutomations(50, after, this.now());
        if (pages === 0 && after !== undefined && page.jobs.length === 0 && !page.next && !wrapped) {
          this.lastScannedId = undefined;
          after = undefined;
          wrapped = true;
          continue;
        }
        pages++;
        const timeoutMs = Number.isFinite(this.options.jobTimeoutMs) && this.options.jobTimeoutMs! > 0
          ? Math.max(1, Math.floor(this.options.jobTimeoutMs!))
          : DEFAULT_AUTOMATION_JOB_TIMEOUT_MS;
        const pendingJobs = page.jobs.slice();
        const activeRunners = new Set<Promise<void>>();

        const launchJob = (job: typeof page.jobs[number], jobKey: string) => {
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
              this.decrementTenantInFlight(job.workspaceId);
            });
          this.inFlight.set(jobKey, { promise: settledPromise, controller, workspaceId: job.workspaceId });
          this.incrementTenantInFlight(job.workspaceId);

          let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
          let resolveWait: ((v: 'stopped') => void) | undefined;
          const waitCancelPromise = new Promise<'stopped'>(resolve => {
            resolveWait = resolve;
          });
          const cancelWait = () => {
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
          this.activeWaitCancels.add(cancelWait);

          const runner = (async () => {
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
              } else if (outcome === 'timeout') {
                abandonWait('timeout');
                this.options.onError?.('AUTOMATION_RUN_TIMEOUT');
              } else if (outcome === 'error') {
                this.options.onError?.('AUTOMATION_RUN_FAILED');
              }
            } finally {
              this.activeWaitCancels.delete(cancelWait);
              if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
            }
          })().finally(() => {
            activeRunners.delete(runner);
          });
          activeRunners.add(runner);
        };

        while (!this.stopped && (pendingJobs.length > 0 || activeRunners.size > 0)) {
          // Prune already in-flight jobs before filling bounded concurrency slots.
          for (let i = pendingJobs.length - 1; i >= 0; i--) {
            const jobKey = JSON.stringify([pendingJobs[i].workspaceId, pendingJobs[i].id]);
            if (this.inFlight.has(jobKey)) pendingJobs.splice(i, 1);
          }

          while (!this.stopped && pendingJobs.length > 0 && this.inFlight.size < maxGlobalInFlight) {
            const nextIdx = pendingJobs.findIndex(job => this.tenantInFlightCount(job.workspaceId) < maxPerTenantInFlight);
            if (nextIdx < 0) break;
            const [job] = pendingJobs.splice(nextIdx, 1);
            const jobKey = JSON.stringify([job.workspaceId, job.id]);
            if (this.inFlight.has(jobKey)) continue;
            launchJob(job, jobKey);
          }

          if (activeRunners.size > 0) {
            await Promise.race(activeRunners);
          } else if (pendingJobs.length > 0) {
            if (this.inFlight.size >= maxGlobalInFlight) {
              saturationHit = true;
              this.options.onError?.('AUTOMATION_GLOBAL_IN_FLIGHT_LIMIT');
            }
            // Global saturation stops the tick; per-tenant saturation only skips the remaining jobs on this page so later pages for other tenants still run.
            break;
          }
        }
        if (this.stopped && activeRunners.size > 0) {
          await Promise.allSettled(activeRunners);
        }
        if (saturationHit) {
          this.lastScannedId = after;
          break;
        }
        const next = page.next;
        if (!next) {
          this.lastScannedId = undefined;
          break;
        }
        if (next === after || seenCursors.has(next)) {
          this.options.onError?.('AUTOMATION_SCAN_CURSOR_LOOP');
          this.lastScannedId = undefined;
          break;
        }
        this.lastScannedId = next;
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
