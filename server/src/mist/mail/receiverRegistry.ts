import { createHash, randomUUID } from 'node:crypto';
import type { TokenPayload } from '../../auth/service';
import { hasScope } from '../../auth/permissionService';
import { emailAccountAccessible, type EmailAccount } from '../../shared/mistEmail';
import type { MailReceivingView } from '../../shared/mistMailReceiving';
import { fail } from '../errors';

export const RECEIVING_PREFIX = 'mist-revision:mail-receiving:';
export const RECEIVING_HASH = 'mist-mail-receiving:v1';
export const RECEIVING_FIELD = '__mailReceiving';
export const RECEIVE_INTERVAL_MS = 5 * 60_000;
export const RECEIVE_LEASE_MS = 120_000;
export const RECEIVE_MAX_FAILURES = 20;
const ALLOWED_RECEIVING_CEILING = new Set(['emails:read', 'emails:write', 'emails:admin']);
const canManageReceiving = (account: EmailAccount, actor: TokenPayload) =>
  !account.example && !account.removed && hasScope(actor, 'emails:write') && (actor.userId === account.ownerId || (account.kind === 'shared' && hasScope(actor, 'emails:admin')));
type Problem = { code: string; message: string };
export type ReceiveAuthority = {
  ownerId: string; companyId?: string; issuedAt: number;
  credentialVersion?: string; ceiling: string[];
};
export type MailSyncLease = {
  id: string; workspaceId: string; accountId: string; actorId: string;
  sourceHash: string; background: boolean; expiresAt: number; kind?: 'receive' | 'state'; stateOperationId?: string; stateCursor?: number;
};
export type MailSyncActor = TokenPayload & { mailSyncLease?: MailSyncLease };
export type ReceivingRecord = {
  schemaVersion: 1; workspaceId: string; accountId: string; ownerId: string;
  sourceHash: string; version: number; enabled: boolean; createdAt: string;
  authority?: ReceiveAuthority; lease?: MailSyncLease;
  nextRunAt: number; failures: number; pending: number;
  lastAttemptAt?: number; lastSuccessAt?: number; stateCursor?: number;
  blocked?: Problem; error?: Problem;
  lastRequestId?: string; lastExpectedVersion?: number; lastEnabled?: boolean; lastSourceGeneration?: number;
};
export type ReceivingJob = { workspaceId: string; accountId: string; version: number; authority: ReceiveAuthority };
const key = (accountId: string) => {
  if (!/^[A-Za-z0-9-]{1,120}$/.test(accountId)) fail('INVALID_INPUT', '邮箱编号无效', 400);
  return RECEIVING_PREFIX + accountId;
};
export function receiveSource(account: EmailAccount) {
  const t = account.transport;
  return createHash('sha256').update(JSON.stringify([
    account.ownerId, account.address.toLowerCase(), account.sourceGeneration || 1,
    t?.username, t?.imapHost, t?.imapPort, t?.imapSecure,
  ])).digest('hex');
}
const changed: Problem = { code: 'MAIL_SOURCE_CHANGED', message: '邮箱设置已变更，请重新开启自动收件' };
export async function receivingRecord(db: any, workspaceId: string, accountId: string) {
  const row = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId, requestId: key(accountId) } } });
  if (!row) return { row: null, value: null as ReceivingRecord | null };
  const value = row.result?.[RECEIVING_FIELD] as ReceivingRecord;
  if (row.inputHash !== RECEIVING_HASH || value?.schemaVersion !== 1 || value.workspaceId !== workspaceId || value.accountId !== accountId || row.actorId !== value.ownerId || !Number.isSafeInteger(value.version)) fail('MAIL_RECEIVING_INVALID', '自动收件登记无效，请联系维护人员', 409);
  return { row, value };
}
async function save(db: any, row: any, previous: ReceivingRecord | null, next: ReceivingRecord) {
  const result = { revision: 0, [RECEIVING_FIELD]: next };
  if (!row) {
    await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId: next.workspaceId, requestId: key(next.accountId), actorId: next.ownerId, inputHash: RECEIVING_HASH, expectedRevision: 0, result, createdAt: new Date(next.createdAt) } });
  } else {
    const update = await db.mistCommandReceipt.updateMany({ where: { id: row.id, workspaceId: next.workspaceId, inputHash: RECEIVING_HASH, result: { path: [RECEIVING_FIELD, 'version'], equals: previous!.version } }, data: { actorId: next.ownerId, result } });
    if (update.count !== 1) fail('MAIL_RECEIVING_CHANGED', '收件状态已变化，请核对后重试', 409);
  }
}
function base(workspaceId: string, account: EmailAccount, now: number): ReceivingRecord {
  return { schemaVersion: 1, workspaceId, accountId: account.id, ownerId: account.ownerId!, sourceHash: receiveSource(account), version: 0, enabled: false, createdAt: new Date(now).toISOString(), nextRunAt: 0, failures: 0, pending: 0 };
}
export function receivingView(value: ReceivingRecord | null, account: EmailAccount, actor: TokenPayload, now: number): MailReceivingView {
  const validSource = !value || (value.sourceHash === receiveSource(account) && (value.ownerId === account.ownerId || account.kind === 'shared'));
  const ready = !account.example && !account.removed && !!account.transport && !!account.credentialSet;
  const problem = !validSource ? changed : value?.blocked ?? null;
  const enabled = !!value?.enabled && validSource && ready;
  const manageable = canManageReceiving(account, actor);
  return { accountId: account.id, version: value?.version ?? 0, enabled,
    state: problem ? 'blocked' : !enabled ? 'off' : value?.lease && value.lease.kind !== 'state' && value.lease.expiresAt > now ? 'running' : value?.error ? 'retrying' : 'waiting',
    canEnable: ready && manageable,
    canDisable: manageable,
    lastAttemptAt: value?.lastAttemptAt ? new Date(value.lastAttemptAt).toISOString() : null,
    lastSuccessAt: value?.lastSuccessAt ? new Date(value.lastSuccessAt).toISOString() : null,
    nextRunAt: enabled && value?.nextRunAt ? new Date(value.nextRunAt).toISOString() : null,
    pending: value?.pending ?? 0, error: problem ?? value?.error ?? null,
    ...(manageable && value?.lastRequestId ? { lastChangeId: value.lastRequestId } : {}) };
}
async function event(db: any, value: ReceivingRecord, actorId: string, action: 'enabled' | 'disabled' | 'blocked', requestId: string, now: number) {
  const suffix = createHash('sha256').update(requestId).digest('hex').slice(0, 32);
  const id = `mist-revision:mail-receiving-event:${value.accountId}:${suffix}`;
  const prior = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId: value.workspaceId, requestId: id } } });
  if (prior) fail('CONFLICT', '操作编号已使用，请重新核对状态', 409);
  await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId: value.workspaceId, requestId: id, actorId, inputHash: 'mist-mail-receiving-event:v1', expectedRevision: 0, result: { revision: 0, accountId: value.accountId, action, at: new Date(now).toISOString(), ownerId: value.ownerId, version: value.version }, createdAt: new Date(now) } });
}
export async function setReceiving(db: any, actor: TokenPayload, workspaceId: string, account: EmailAccount, input: Record<string, unknown>, now: number, companyId?: string) {
  const adminShared = account.kind === 'shared' && hasScope(actor, 'emails:admin');
  if (account.example || account.removed || (actor.userId !== account.ownerId && !adminShared)) fail('FORBIDDEN', '只有邮箱接入人可以设置自动收件', 403);
  if (Object.keys(input).some(k => !['enabled', 'version', 'requestId','sourceGeneration'].includes(k)) || typeof input.enabled !== 'boolean' || !Number.isSafeInteger(input.version) || !Number.isSafeInteger(input.sourceGeneration) || Number(input.sourceGeneration)<1 || typeof input.requestId !== 'string' || !input.requestId || input.requestId.trim() !== input.requestId || input.requestId.length > 116) fail('INVALID_INPUT', '自动收件设置无效', 400);
  // 后台轮询与提交租约要求操作人具有该邮箱的访问成员身份；允许非成员 emails:admin 紧急停用，但开启须先成为邮箱成员。
  if (input.enabled && !emailAccountAccessible(account, actor.userId)) fail('FORBIDDEN', '请先加入该共享邮箱成员，或由邮箱成员开启自动收件', 403);
  const { row, value } = await receivingRecord(db, workspaceId, account.id), c = value ?? base(workspaceId, account, now);
  if (c.lastRequestId === input.requestId) {
    if (input.enabled !== c.lastEnabled || input.version !== c.lastExpectedVersion || input.sourceGeneration!==c.lastSourceGeneration) fail('CONFLICT', '操作编号已用于其他设置', 409);
    return receivingView(c, account, actor, now);
  }
  // A stop must not race with ordinary worker progress versions. Historical operation IDs
  // are still fenced by the immutable event receipt, so an old stop cannot undo a later re-enable.
  if (input.enabled&&input.version !== c.version) fail('MAIL_RECEIVING_CHANGED', '收件状态已变化，请核对后重试', 409);
  if(input.enabled&&input.sourceGeneration!==(account.sourceGeneration||1))fail('MAIL_SOURCE_CHANGED','邮箱设置已变化，请核对后重新开启',409);
  if (input.enabled && (!account.transport || !account.credentialSet)) fail('MAIL_CREDENTIAL_MISSING', '请先绑定邮箱凭据', 422);
  const ceiling = ['emails:read', 'emails:write', ...(adminShared ? ['emails:admin'] : [])].filter(p => hasScope(actor, p as any));
  const next: ReceivingRecord = { ...c, ownerId: actor.userId, sourceHash: receiveSource(account), version: c.version + 1, enabled: input.enabled, nextRunAt: input.enabled ? now : 0, failures: 0, pending: 0, blocked: undefined, error: undefined, lastRequestId: input.requestId as string, lastExpectedVersion: input.version as number, lastEnabled: input.enabled,lastSourceGeneration:input.sourceGeneration as number,
    authority: input.enabled ? { ownerId: actor.userId, ...(companyId ? { companyId } : {}), issuedAt: now, ...(actor.credentialVersion ? { credentialVersion: actor.credentialVersion } : {}), ceiling } : undefined,
    lease: c.lease?.background ? undefined : c.lease };
  await event(db, next, actor.userId, input.enabled ? 'enabled' : 'disabled', input.requestId as string, now);
  await save(db, row, value, next);
  return receivingView(next, account, actor, now);
}
export async function claimReceiving(db: any, actor: TokenPayload, workspaceId: string, account: EmailAccount, now: number, background: boolean, leaseMs: number, expected?: ReceivingJob, kind: 'receive' | 'state' = 'receive') {
  if (account.example || account.removed || !account.ownerId || !account.transport || !account.credentialSet) fail('MAIL_CREDENTIAL_MISSING', '请先绑定邮箱凭据', 422);
  const { row, value } = await receivingRecord(db, workspaceId, account.id), c = value ?? base(workspaceId, account, now), sourceHash = receiveSource(account);
  const sameSource = c.sourceHash === sourceHash && (c.ownerId === account.ownerId || account.kind === 'shared');
  const authorizedForBackground = actor.userId === account.ownerId || (account.kind === 'shared' && hasScope(actor, 'emails:admin'));
  if (background && (!sameSource || !c.enabled || !c.authority || c.authority.ownerId !== actor.userId || !authorizedForBackground || expected?.version !== c.version || c.nextRunAt > now)) fail('MAIL_RECEIVING_CHANGED', '自动收件授权已变化', 409);
  if (sameSource && c.lease && c.lease.expiresAt > now) fail('MAIL_BUSY', '该邮箱正在同步，请稍后核对', 409);
  const lease: MailSyncLease = { id: randomUUID(), workspaceId, accountId: account.id, actorId: actor.userId, sourceHash, background, expiresAt: now + leaseMs, kind, stateCursor: c.stateCursor || 0 };
  const next: ReceivingRecord = { ...c, ...(!sameSource ? { enabled: false, authority: undefined, blocked: changed, sourceHash, ownerId: account.ownerId } : {}), version: c.version + 1, lease, ...(kind === 'receive' ? {lastAttemptAt:now,nextRunAt:c.enabled && sameSource ? lease.expiresAt : 0} : {}) };
  await save(db, row, value, next); return lease;
}
/** Called under the business workspace lock before commit; touching the registry row fences a concurrent stop. */
export async function assertReceivingLease(db: any, actor: TokenPayload, lease: MailSyncLease, workspace: { id: string; state: { email?: { accounts: EmailAccount[] } } }, now: number, lock = false) {
  const { row, value: c } = await receivingRecord(db, lease.workspaceId, lease.accountId);
  const account = workspace.state.email?.accounts.find(a => a.id === lease.accountId);
  if (workspace.id !== lease.workspaceId || !account || account.removed || !account.credentialSet || account.example || !emailAccountAccessible(account, actor.userId) || !c?.lease || c.lease.id !== lease.id || c.lease.actorId !== actor.userId || c.lease.expiresAt <= now || receiveSource(account) !== lease.sourceHash || c.sourceHash !== lease.sourceHash || lease.background && !c.enabled) fail('MAIL_SYNC_STOPPED', '收件操作已停止或邮箱授权已变化', 409);
  if (lock) {
    const touched = await db.mistCommandReceipt.updateMany({ where: { id: row.id, workspaceId: lease.workspaceId, inputHash: RECEIVING_HASH, result: { path: [RECEIVING_FIELD, 'version'], equals: c.version } }, data: { result: { revision: 0, [RECEIVING_FIELD]: c } } });
    if (touched.count !== 1) fail('MAIL_SYNC_STOPPED', '收件操作已停止，请核对邮箱状态', 409);
  }
}
export async function finishReceiving(db: any, lease: MailSyncLease, outcome: { ok: boolean; pending?: number; error?: Problem; block?: boolean; stateCursor?: number }, now: number, intervalMs: number) {
  const { row, value: c } = await receivingRecord(db, lease.workspaceId, lease.accountId);
  if (!c || c.lease?.id !== lease.id) return;
  if (lease.kind === 'state') { await save(db, row, c, {...c,version:c.version+1,lease:undefined}); return; }
  const failures = outcome.ok ? 0 : c.failures + 1;
  const blockedByLimit = !outcome.ok && !outcome.block && failures >= RECEIVE_MAX_FAILURES;
  const shouldBlock = !!outcome.block || blockedByLimit;
  const blockProblem: Problem | undefined = shouldBlock
    ? blockedByLimit
      ? { code: outcome.error?.code || 'MAIL_RECEIVE_REPEATED_FAILURE', message: `连续收信失败已达 ${RECEIVE_MAX_FAILURES} 次，自动收件已暂停，请检查邮箱设置后重新开启` }
      : outcome.error ?? { code: 'MAIL_AUTH_CHANGED', message: '邮箱授权已失效，请重新绑定并开启自动收件' }
    : undefined;
  const delay = outcome.ok ? outcome.pending ? Math.min(intervalMs, 5000) : intervalMs : Math.min(30 * 60_000, intervalMs * 2 ** Math.min(failures - 1, 6));
  const next: ReceivingRecord = { ...c, version: c.version + 1, lease: undefined, failures, ...(outcome.stateCursor !== undefined ? {stateCursor:outcome.stateCursor} : {}), pending: outcome.pending ?? 0, ...(outcome.ok ? { lastSuccessAt: now, error: undefined } : { error: outcome.error ?? { code: 'MAIL_RECEIVE_FAILED', message: '暂时无法收信，将自动重试' } }),
    ...(shouldBlock ? { enabled: false, authority: undefined, blocked: blockProblem } : {}), nextRunAt: c.enabled && !shouldBlock ? now + delay : 0 };
  if (shouldBlock && c.enabled) await event(db, next, c.ownerId, 'blocked', lease.id, now);
  await save(db, row, c, next);
}
export async function blockReceiving(db: any, job: ReceivingJob, problem: Problem, now: number) {
  const { row, value: c } = await receivingRecord(db, job.workspaceId, job.accountId);
  if (!c || c.version !== job.version || !c.enabled) return;
  const next = { ...c, version: c.version + 1, enabled: false, authority: undefined, lease: undefined, blocked: problem, nextRunAt: 0 };
  await event(db, next, c.ownerId, 'blocked', 'blocked-' + c.version, now); await save(db, row, c, next);
}
export async function invalidateReceiving(db: any, workspaceId: string, accountId: string, now: number) {
  const { row, value: c } = await receivingRecord(db, workspaceId, accountId); if (!c) return;
  const next = { ...c, version: c.version + 1, enabled: false, authority: undefined, lease: undefined, nextRunAt: 0, blocked: undefined, error: undefined };
  if (c.enabled) await event(db, next, c.ownerId, 'disabled', 'disconnect-' + c.version, now);
  await save(db, row, c, next);
}
export type ReceivingScanCursor = { createdAt: string; id: string };
const RECEIVING_MAX_SCAN_PAGES = 5;
let receivingScanCursor: ReceivingScanCursor | undefined;

function toReceivingScanCursor(row: any): ReceivingScanCursor | undefined {
  if (!row || typeof row.id !== 'string' || !row.id) return undefined;
  const created = new Date(row.createdAt);
  if (!Number.isFinite(created.valueOf())) return undefined;
  return { createdAt: created.toISOString(), id: row.id };
}

export async function dueReceiving(db: any, now: number, take: number, after?: ReceivingScanCursor, skipKeys?: ReadonlySet<string>): Promise<ReceivingJob[]> {
  if (take <= 0) return [];
  const pageSize = Math.min(200, Math.max(take * 10, 20));
  const useCyclicCursor = after === undefined;
  let cursor = useCyclicCursor ? receivingScanCursor : after;
  let wrapped = !cursor;
  const seenRowIds = new Set<string>();
  const valid: Array<{ nextRunAt: number; lastAttemptAt: number; job: ReceivingJob }> = [];
  for (let page = 0; page < RECEIVING_MAX_SCAN_PAGES && valid.length < take; page++) {
    const rows = await db.mistCommandReceipt.findMany({
      where: {
        inputHash: RECEIVING_HASH,
        requestId: { startsWith: RECEIVING_PREFIX },
        AND: [
          { result: { path: [RECEIVING_FIELD, 'enabled'], equals: true } },
          { result: { path: [RECEIVING_FIELD, 'nextRunAt'], lte: now } },
          ...(cursor ? [{ OR: [{ createdAt: { gt: new Date(cursor.createdAt) } }, { createdAt: new Date(cursor.createdAt), id: { gt: cursor.id } }] }] : []),
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: pageSize,
    });
    if (!rows.length) {
      if (!useCyclicCursor || wrapped) { cursor = undefined; break; }
      cursor = undefined;
      wrapped = true;
      continue;
    }
    const nextCursor = rows.length === pageSize ? toReceivingScanCursor(rows[rows.length - 1]) : undefined;
    for (const row of rows) {
      const rowId = typeof row?.id === 'string' ? row.id : '';
      if (rowId && seenRowIds.has(rowId)) continue;
      if (rowId) seenRowIds.add(rowId);
      try {
        const c = row.result?.[RECEIVING_FIELD] as ReceivingRecord;
        if (c?.schemaVersion !== 1 || row.workspaceId !== c.workspaceId || row.actorId !== c.ownerId || typeof c.accountId !== 'string' || !/^[A-Za-z0-9-]{1,120}$/.test(c.accountId) || row.requestId !== key(c.accountId) || !c.enabled || !c.authority || c.authority.ownerId !== c.ownerId || !Number.isSafeInteger(c.version) || !Number.isFinite(c.authority.issuedAt) || c.authority.issuedAt > now + 30_000 || !Array.isArray(c.authority.ceiling) || !c.authority.ceiling.includes('emails:write') || c.authority.ceiling.some(s => !ALLOWED_RECEIVING_CEILING.has(s))) continue;
        if (c.lease && c.lease.expiresAt > now) continue;
        if (skipKeys?.has(c.workspaceId + ':' + c.accountId)) continue;
        const nextRunAt = typeof c.nextRunAt === 'number' && Number.isFinite(c.nextRunAt) ? c.nextRunAt : 0;
        const lastAttemptAt = typeof c.lastAttemptAt === 'number' && Number.isFinite(c.lastAttemptAt) ? c.lastAttemptAt : 0;
        valid.push({ nextRunAt, lastAttemptAt, job: { workspaceId: c.workspaceId, accountId: c.accountId, version: c.version, authority: c.authority } });
      } catch {
        console.warn('[mail-receiving] skipping invalid record', { workspaceId: row?.workspaceId, requestId: row?.requestId });
      }
    }
    cursor = nextCursor;
    if (!nextCursor) {
      if (!useCyclicCursor || wrapped || valid.length >= take) break;
      wrapped = true;
    }
  }
  if (useCyclicCursor) receivingScanCursor = cursor;
  valid.sort((a, b) => a.nextRunAt - b.nextRunAt || a.lastAttemptAt - b.lastAttemptAt);
  return valid.slice(0, take).map(item => item.job);
}
