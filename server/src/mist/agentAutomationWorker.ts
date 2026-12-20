/** 自动模式的调度：定时扫描已启用的规则，按规则所有者的当前权限判断并触发。没有人登录也能运行。 */
import type { TokenPayload } from '../auth/service';
import type { MakeServiceCredential } from './agentIdentities';
import type { AutomationAuthority } from './agentAutomations';
import type { MistRepository } from './repository';

export const DEFAULT_AUTOMATION_JOB_TIMEOUT_MS = 30_000;
export const MAX_GLOBAL_IN_FLIGHT = 8;

export class MistAutomationWorker {
  private timer?: ReturnType<typeof setInterval>;
  private scanning = false;
  private stopped = false;
  private scanDone: Promise<void> = Promise.resolve();
  private inFlight = new Set<string>();
  private cancelActiveWait?: () => void;

  constructor(
    private repository: MistRepository,
    private options: { make: MakeServiceCredential; localActor?: (id: string) => Promise<TokenPayload> | TokenPayload; tickMs?: number; maxPages?: number; jobTimeoutMs?: number; maxGlobalInFlight?: number; onError?: (code: string) => void; now?: () => number },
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
    this.cancelActiveWait?.();
    await this.scanDone;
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
          this.inFlight.add(jobKey);
          let timedOut = false;
          const runPromise = (async () => {
            const actor = await this.actor(job.authority);
            if (this.stopped || timedOut) return;
            await this.repository.runAutomation(actor, job.workspaceId, job.id, this.options.make, this.now(), job.version);
          })();
          const settledPromise = runPromise
            .then(
              () => 'done' as const,
              () => 'error' as const,
            )
            .finally(() => {
              this.inFlight.delete(jobKey);
            });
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
            resolveWait?.('stopped');
          };
          try {
            const timeoutPromise = new Promise<'timeout'>(resolve => {
              timeoutTimer = setTimeout(() => resolve('timeout'), timeoutMs);
              (timeoutTimer as { unref?: () => void }).unref?.();
            });
            const outcome = await Promise.race([settledPromise, timeoutPromise, waitCancelPromise]);
            if (outcome === 'stopped') {
              timedOut = true;
              break;
            } else if (outcome === 'timeout') {
              timedOut = true;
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
