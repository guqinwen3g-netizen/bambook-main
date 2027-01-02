import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import type { TokenPayload } from '../../auth/service';
import { hasScope } from '../../auth/permissionService';
import type { MistState } from '../../shared/mistWorkspace';
import type { MailRemoteRef, MailStateField, MailStateObservation, MailStateView } from '../../shared/mistMailState';
import type { EmailMessageFolder } from '../../shared/mistEmail';
import { fail } from '../errors';
import { receiveSource } from './receiverRegistry';
import type{AgentActor}from'../agentDelegation';

export const MAIL_STATE_PREFIX = 'mist-revision:mail-state:';
export const MAIL_STATE_HASH = 'mist-mail-state:v1';
export const MAIL_STATE_FIELD = '__mailState';
export type MailStateOperation = { kind: 'flag'; flag: 'read' | 'starred'; value: boolean } | { kind: 'move'; folder: EmailMessageFolder };
export type MailStateAttempt = { id: string; origin: MailRemoteRef; target?: { path: string; folder: EmailMessageFolder; uidValidity: number; uidNext: number }; messageId: string; hash?: string; issued: boolean; confirmedNotApplied?: boolean; result?: MailStateObservation };
export type MailStateRecord = {
  schemaVersion: 1; id: string; workspaceId: string; accountId: string; messageId: string; source: number; sourceHash: string;
  initiatorId: string; authority: TokenPayload; authorizedAt: number; operation: MailStateOperation;
  /** Observation link only: human-confirmed work keeps human authority after an Agent stops. */
  sourceTaskId?:string;
  sourceTasks?:Record<string,true>;
  phase: 'pending' | 'running' | 'failed' | 'unknown' | 'blocked' | 'done' | 'superseded';
  version: number; createdAt: string; nextRunAt: number; failures: number; error?: string;
  leaseId?: string; attempt?: MailStateAttempt; acceptRemote?: boolean; retries?: Array<{ actorId: string; at: number }>;
};
export const mailStateField = (r: MailStateRecord): MailStateField => r.operation.kind === 'move' ? 'folder' : r.operation.flag;
const active = (r: MailStateRecord) => !['done', 'superseded'].includes(r.phase);
const authority = (actor: TokenPayload, prior: TokenPayload) => {
  // No bearer token or role cache is saved. Current role/account/company and delegated lease
  // are rechecked before network access and publication, with a mail-only issuance ceiling.
  const issued = typeof prior.credentialIssuedAt === 'number'
    ? prior.credentialIssuedAt
    : (typeof (prior as any).iat === 'number' ? (prior as any).iat : undefined);
  const sessionId = typeof actor.sessionId === 'string' && actor.sessionId
    ? actor.sessionId
    : (typeof prior.sessionId === 'string' && prior.sessionId ? prior.sessionId : undefined);
  const out: any = { userId: actor.userId, ...(actor.companyId ? { companyId: actor.companyId } : {}),
    ...(issued !== undefined ? { iat: issued, credentialIssuedAt: issued } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(actor.credentialVersion ? { credentialVersion: actor.credentialVersion } : {}),
    permissionCeiling: ['emails:read', 'emails:write'].filter(p => hasScope(actor, p as any)) };
  for (const k of ['actorKind', 'agentSessionId', 'agentMode', 'agentWorkspaceId', 'agentLease', 'agentServiceLease', 'agentIdentity', 'agentTaskLease', 'agentTaskOperation']) if ((prior as any)[k] !== undefined) out[k] = structuredClone((prior as any)[k]);
  return out as TokenPayload;
};
function value(row: any): MailStateRecord {
  const r = row?.result?.[MAIL_STATE_FIELD];
  if (!r || row.inputHash !== MAIL_STATE_HASH || r.schemaVersion !== 1 || r.workspaceId !== row.workspaceId || row.requestId !== MAIL_STATE_PREFIX + r.id || row.actorId !== r.initiatorId || !Number.isSafeInteger(r.version)) fail('MAIL_STATE_INVALID', '邮件同步登记无效', 409);
  return r;
}
export async function readMailState(db: any, workspaceId: string, id: string) {
  const row = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId, requestId: MAIL_STATE_PREFIX + id } } });
  if (!row) fail('NOT_FOUND', '邮件同步操作不存在', 404);
  return { row, record: value(row) };
}
async function save(db: any, row: any, r: MailStateRecord, patch: Partial<MailStateRecord>) {
  const next = { ...r, ...patch, version: r.version + 1 };
  const update = await db.mistCommandReceipt.updateMany({ where: { id: row.id, workspaceId: r.workspaceId, inputHash: MAIL_STATE_HASH, result: { path: [MAIL_STATE_FIELD, 'version'], equals: r.version } }, data: { result: { revision: 0, [MAIL_STATE_FIELD]: next } } });
  if (update.count !== 1) fail('MAIL_STATE_CHANGED', '邮件同步状态已变化，请重试', 409);
  return next;
}
const MAIL_STATE_SCAN_PAGE_SIZE = 200;
const MAIL_STATE_SCAN_MAX_PAGES = 50;
const MAIL_STATE_SCAN_SELECT = {
  id: true,
  workspaceId: true,
  requestId: true,
  actorId: true,
  inputHash: true,
  result: true,
};
const timestampOf = (iso: string) => {
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : 0;
};
const compareId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

type MailStateScanFilter = {
  accountId?: string;
  accountIds?: string[];
  messageIds?: string[];
  failOnOverflow?: boolean;
};

async function scanMailStateRecords(db: any, workspaceId: string, filter: MailStateScanFilter = {}): Promise<MailStateRecord[]> {
  const extraAnd: any[] = [];
  if (filter.accountId !== undefined) {
    extraAnd.push({ result: { path: [MAIL_STATE_FIELD, 'accountId'], equals: filter.accountId } });
  } else if (filter.accountIds) {
    if (!filter.accountIds.length) return [];
    const uniqueAccounts = [...new Set(filter.accountIds)];
    extraAnd.push(uniqueAccounts.length === 1
      ? { result: { path: [MAIL_STATE_FIELD, 'accountId'], equals: uniqueAccounts[0] } }
      : { OR: uniqueAccounts.map(accountId => ({ result: { path: [MAIL_STATE_FIELD, 'accountId'], equals: accountId } })) });
  }
  if (filter.messageIds) {
    if (!filter.messageIds.length) return [];
    const uniqueMessages = [...new Set(filter.messageIds)];
    extraAnd.push(uniqueMessages.length === 1
      ? { result: { path: [MAIL_STATE_FIELD, 'messageId'], equals: uniqueMessages[0] } }
      : { OR: uniqueMessages.map(messageId => ({ result: { path: [MAIL_STATE_FIELD, 'messageId'], equals: messageId } })) });
  }
  const baseWhere: Record<string, unknown> = {
    workspaceId,
    inputHash: MAIL_STATE_HASH,
    requestId: { startsWith: MAIL_STATE_PREFIX },
    OR: ['pending', 'running', 'failed', 'unknown', 'blocked'].map(phase => ({ result: { path: [MAIL_STATE_FIELD, 'phase'], equals: phase } })),
    ...(extraAnd.length ? { AND: extraAnd } : {}),
  };
  const failOnOverflow = filter.failOnOverflow !== false;
  const out: MailStateRecord[] = [];
  const seenIds = new Set<string>();
  let after: string | undefined;
  let lastNormId: string | undefined;
  let reachedEnd = false;
  for (let page = 0; !failOnOverflow || page < MAIL_STATE_SCAN_MAX_PAGES; page++) {
    const where = after === undefined ? baseWhere : { ...baseWhere, id: { gt: after } };
    const rows: any[] = await db.mistCommandReceipt.findMany({
      where,
      orderBy: { id: 'asc' },
      take: MAIL_STATE_SCAN_PAGE_SIZE,
      select: MAIL_STATE_SCAN_SELECT,
    });
    if (!rows.length) { reachedEnd = true; break; }
    if (rows.length > MAIL_STATE_SCAN_PAGE_SIZE) fail('MAIL_STATE_SCAN_LIMIT', '待同步邮件记录超出安全扫描上限，请先处理同步异常', 503);
    let pageLastId = after;
    let pageLastNormId = lastNormId;
    for (const row of rows) {
      const rowId = typeof row?.id === 'string' && row.id ? row.id : undefined;
      const normId = rowId?.toLowerCase();
      if (!rowId || !normId || seenIds.has(normId) || (pageLastNormId !== undefined && normId <= pageLastNormId)) {
        fail('MAIL_STATE_SCAN_LIMIT', '待同步邮件记录游标异常，已拒绝漏扫', 503);
      }
      seenIds.add(normId);
      pageLastId = rowId;
      pageLastNormId = normId;
      try {
        const record = value(row);
        if (active(record)) out.push(record);
      } catch {
        console.warn('[mail-state] skipping invalid record', { workspaceId, requestId: row?.requestId });
      }
    }
    if (rows.length < MAIL_STATE_SCAN_PAGE_SIZE) { reachedEnd = true; break; }
    if (pageLastId === undefined || pageLastId === after) {
      fail('MAIL_STATE_SCAN_LIMIT', '待同步邮件记录游标停滞，已拒绝漏扫', 503);
    }
    after = pageLastId;
    lastNormId = pageLastNormId;
  }
  if (failOnOverflow && !reachedEnd) {
    const probe: any[] = await db.mistCommandReceipt.findMany({
      where: { ...baseWhere, id: { gt: after } },
      orderBy: { id: 'asc' },
      take: 1,
      select: { id: true },
    });
    if (probe.length > 0) fail('MAIL_STATE_SCAN_LIMIT', '待同步邮件记录超出安全扫描上限，请先处理同步异常', 503);
  }
  return out.sort((a, b) => timestampOf(a.createdAt) - timestampOf(b.createdAt) || compareId(a.id, b.id));
}

export async function mailStateRecords(db: any, workspaceId: string): Promise<MailStateRecord[]> {
  return scanMailStateRecords(db, workspaceId, { failOnOverflow: true });
}
export async function taskHasPendingMail(db:any,workspaceId:string,taskId:string){
  const rows=await db.mistCommandReceipt.findMany({where:{workspaceId,inputHash:MAIL_STATE_HASH,AND:[{OR:[{result:{path:[MAIL_STATE_FIELD,'sourceTasks',taskId],equals:true}},{result:{path:[MAIL_STATE_FIELD,'sourceTaskId'],equals:taskId}},{result:{path:[MAIL_STATE_FIELD,'authority','agentTaskLease','taskId'],equals:taskId}}]},{OR:['pending','running','failed','unknown','blocked'].map(phase=>({result:{path:[MAIL_STATE_FIELD,'phase'],equals:phase}}))}]},orderBy:{id:'asc'},take:1});return rows.length>0;
}
function taskObservers(taskId:string|undefined,previous:MailStateRecord[]=[]){
  const ids=new Set<string>(taskId?[taskId]:[]);
  for(const r of previous){for(const id of Object.keys(r.sourceTasks??{}))ids.add(id);if(r.sourceTaskId)ids.add(r.sourceTaskId);const legacy=(r.authority as AgentActor).agentTaskLease?.taskId;if(legacy)ids.add(legacy);}
  if(ids.size>64)fail('MAIL_STATE_LIMIT','关联任务过多，请先核对原邮箱操作',409);
  return{sourceTaskId:previous.find(r=>r.sourceTaskId)?.sourceTaskId??taskId,sourceTasks:ids.size?Object.fromEntries([...ids].map(id=>[id,true as const])):undefined};
}
export async function pendingMailFields(db: any, workspaceId: string, exclude?: string, target?: { accountId?: string; messageIds?: string[] }) {
  const out: Record<string, MailStateField[]> = {};
  const records = await scanMailStateRecords(db, workspaceId, {
    ...(target?.accountId !== undefined ? { accountId: target.accountId } : {}),
    ...(target?.messageIds !== undefined ? { messageIds: target.messageIds } : {}),
    failOnOverflow: false,
  });
  for (const r of records) if (r.id !== exclude) {
    const fields = out[r.messageId] || (out[r.messageId] = []), field = mailStateField(r);
    if (!fields.includes(field)) fields.push(field);
  }
  return out;
}
export const MAIL_STATE_MAX_FAILURES = 20;
export const MAIL_STATE_LIMIT = 500;

async function supersedeRecord(db: any, workspaceId: string, id: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { row, record } = await readMailState(db, workspaceId, id);
    if (!active(record)) return false;
    const next: MailStateRecord = { ...record, phase: 'superseded', nextRunAt: 0, leaseId: undefined, version: record.version + 1 };
    const update = await db.mistCommandReceipt.updateMany({
      where: { id: row.id, workspaceId: record.workspaceId, inputHash: MAIL_STATE_HASH, result: { path: [MAIL_STATE_FIELD, 'version'], equals: record.version } },
      data: { result: { revision: 0, [MAIL_STATE_FIELD]: next } },
    });
    if (update.count === 1) return true;
  }
  fail('MAIL_STATE_CHANGED', '邮件同步状态已变化，请重试', 409);
}

async function supersedePurgedMailState(db: any, workspace: { id: string; state: MistState }, after: MistState, command: any) {
  const requested = new Set<string>(
    Array.isArray(command?.payload?.ids) ? command.payload.ids.map((id: unknown) => String(id)) : [],
  );
  if (!requested.size) return 0;
  const remaining = new Set((after.email?.messages || []).map(m => m.id));
  const purged = new Map<string, string>();
  for (const m of workspace.state.email?.messages || []) {
    if (requested.has(m.id) && !remaining.has(m.id)) purged.set(m.id, m.accountId);
  }
  if (!purged.size) return 0;
  // Targeted batched scan without the workspace-wide cap so email.purge always releases quota.
  const messageIds = [...purged.keys()];
  let count = 0;
  for (let offset = 0; offset < messageIds.length; offset += 50) {
    const batch = messageIds.slice(offset, offset + 50);
    const records = await scanMailStateRecords(db, workspace.id, { messageIds: batch, failOnOverflow: false });
    for (const candidate of records) {
      const purgedAccountId = purged.get(candidate.messageId);
      if (!purgedAccountId || candidate.accountId !== purgedAccountId) continue;
      if (await supersedeRecord(db, workspace.id, candidate.id)) count++;
    }
  }
  return count;
}

function getCount(map: Map<string, number>, id: string): number {
  const current = map.get(id);
  return current === undefined ? 0 : current;
}

async function enqueueSingleOperation(
  db: any,
  workspaceId: string,
  a: MistState['email']['accounts'][number],
  m: MistState['email']['messages'][number],
  operation: MailStateOperation,
  records: MailStateRecord[],
  accountCounts: Map<string, number>,
  actor: TokenPayload,
  prior: TokenPayload,
  now: number,
  observedTaskId?: string,
) {
  const rows = records.filter(r => r.messageId === m.id);
  const field = operation.kind === 'move' ? 'folder' : operation.flag;
  const superseded: MailStateRecord[] = [];
  for (const candidate of rows.filter(r => mailStateField(r) === field)) {
    const current = await readMailState(db, workspaceId, candidate.id), old = current.record;
    if (!active(old)) continue;
    if (field === 'folder' && (old.phase === 'running' || old.phase === 'unknown' || (old.attempt?.issued && !old.attempt.confirmedNotApplied) || old.attempt?.result)) fail('MAIL_STATE_PENDING', '先核对上一项移动的结果，再继续移动', 409);
    superseded.push(old);
    await save(db, current.row, current.record, { phase: 'superseded', nextRunAt: 0 });
    const idx = records.findIndex(r => r.id === old.id);
    if (idx >= 0) records.splice(idx, 1);
    accountCounts.set(a.id, Math.max(0, getCount(accountCounts, a.id) - 1));
  }
  if (getCount(accountCounts, a.id) >= MAIL_STATE_LIMIT && !rows.length) fail('MAIL_STATE_LIMIT', '待同步操作过多，请先处理同步异常', 409);
  const id = randomUUID(), source = m.source || 1, valid = source === (a.sourceGeneration || 1) && !!a.credentialSet;
  const r: MailStateRecord = { schemaVersion: 1, id, workspaceId, accountId: a.id, messageId: m.id, source, sourceHash: receiveSource(a), initiatorId: actor.userId,
    authority: authority(actor, prior), authorizedAt: now, ...taskObservers(observedTaskId, superseded), operation, phase: valid ? 'pending' : 'blocked', version: 1, createdAt: new Date(now).toISOString(), nextRunAt: valid ? now : 0, failures: 0,
    ...(!valid ? { error: source !== (a.sourceGeneration || 1) ? '这是旧来源邮件，请在原邮箱处理' : '邮箱未连接，请重新绑定凭据' } : {}) };
  await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId, requestId: MAIL_STATE_PREFIX + id, actorId: r.initiatorId, inputHash: MAIL_STATE_HASH, expectedRevision: 0, createdAt: new Date(r.createdAt), result: { revision: 0, [MAIL_STATE_FIELD]: r } } });
  records.push(r);
  accountCounts.set(a.id, getCount(accountCounts, a.id) + 1);
}

export async function enqueueMailState(db: any, workspace: { id: string; state: MistState }, after: MistState, command: any, actor: TokenPayload, prior: TokenPayload, now: number, originTaskId?: string) {
  if (command?.type === 'email.purge') {
    await supersedePurgedMailState(db, workspace, after, command);
    return false;
  }
  if (!['email.flag', 'email.move', 'email.bulk', 'email.state.retry'].includes(command?.type)) return false;
  const observedTaskId = originTaskId ?? (prior as AgentActor).agentTaskLease?.taskId;
  if (command.type === 'email.bulk') {
    const action = command.payload?.action;
    if (!['read', 'unread', 'archive', 'trash', 'restore'].includes(action)) return false;
    const rawIds: unknown[] = Array.isArray(command.payload?.ids) ? command.payload.ids : [];
    const ids: string[] = [...new Set<string>(rawIds.map(x => String(x)))];
    if (!ids.length) return false;
    const beforeMap = new Map((workspace.state.email?.messages || []).map(m => [m.id, m]));
    const targetAccountIds = [...new Set(ids.map(id => after.email.messages.find(row => row.id === id)?.accountId).filter((id): id is string => typeof id === 'string' && id.length > 0))];
    if (!targetAccountIds.length) return false;
    const records = await scanMailStateRecords(db, workspace.id, { accountIds: targetAccountIds, failOnOverflow: false });
    const accountCounts = new Map<string, number>();
    for (const r of records) accountCounts.set(r.accountId, getCount(accountCounts, r.accountId) + 1);
    let queued = 0;
    for (const id of ids) {
      const m = after.email.messages.find(row => row.id === id), a = m && after.email.accounts.find(acc => acc.id === m.accountId);
      if (!m || !a || m.example || a.example || !m.remote) continue;
      const beforeMsg = beforeMap.get(id);
      let operation: MailStateOperation;
      if (action === 'read' || action === 'unread') {
        if (beforeMsg && beforeMsg.read === m.read) continue;
        operation = { kind: 'flag', flag: 'read', value: m.read };
      } else {
        if (beforeMsg && beforeMsg.folder === m.folder) continue;
        operation = { kind: 'move', folder: m.folder };
      }
      await enqueueSingleOperation(db, workspace.id, a, m, operation, records, accountCounts, actor, prior, now, observedTaskId);
      queued++;
    }
    return queued > 0;
  }
  const m = after.email.messages.find(m => m.id === command.payload.id), a = m && after.email.accounts.find(a => a.id === m.accountId);
  if (!m || !a || m.example || a.example || !m.remote) return false;
  const records = await scanMailStateRecords(db, workspace.id, { accountId: a.id, failOnOverflow: false });
  const rows = records.filter(r => r.messageId === m.id);
  if (command.type === 'email.state.retry') {
    const retry = rows.find(r=>r.phase==='unknown') || rows.find(r=>r.phase==='blocked') || rows.find(r=>r.phase==='failed'||r.phase==='pending'&&r.error);
    if (!retry) return false;
    if ((m.source || 1) !== (a.sourceGeneration || 1) || receiveSource(a) !== retry.sourceHash) fail('MAIL_SOURCE_CHANGED', '这是旧来源邮件，请在原邮箱处理', 409);
    if (!a.credentialSet) fail('MAIL_CREDENTIAL_MISSING', '请先重新连接邮箱', 422);
    const current = await readMailState(db, workspace.id, retry.id);
    if (current.record.phase === 'running' || !active(current.record)) return false;
    await save(db, current.row, current.record, { phase: 'pending', acceptRemote:command.payload.acceptRemote===true, authority: authority(actor, prior), authorizedAt: now,...taskObservers(observedTaskId,[current.record]), nextRunAt: now, failures: 0, error: undefined, retries: [...(retry.retries || []), { actorId: actor.userId, at: now }].slice(-20) });
    return true;
  }
  if (command.type === 'email.flag' && command.payload.flag === 'important') return false;
  const operation: MailStateOperation = command.type === 'email.flag' ? { kind: 'flag', flag: command.payload.flag, value: !!command.payload.value } : { kind: 'move', folder: m.folder };
  const accountCounts = new Map<string, number>();
  for (const r of records) accountCounts.set(r.accountId, getCount(accountCounts, r.accountId) + 1);
  await enqueueSingleOperation(db, workspace.id, a, m, operation, records, accountCounts, actor, prior, now, observedTaskId);
  return true;
}
export async function mailStateViews(db: any, workspaceId: string, state: MistState, actor: TokenPayload): Promise<MailStateView[]> {
  const visible = new Map(state.email.messages.map(m => [m.id, m])), groups = new Map<string, MailStateRecord[]>();
  if (!visible.size) return [];
  const accountIds = [...new Set(state.email.messages.map(m => m.accountId).filter(Boolean))];
  const records = await scanMailStateRecords(db, workspaceId, { accountIds, failOnOverflow: false });
  for (const r of records) if (visible.has(r.messageId)) groups.set(r.messageId, [...(groups.get(r.messageId) || []), r]);
  return [...groups].map(([messageId, rows]) => {
    const worst = rows.find(r => r.phase === 'unknown') || rows.find(r => r.phase === 'blocked') || rows.find(r => r.error) || rows.find(r => r.phase === 'running') || rows[0];
    const m = visible.get(messageId)!, a = state.email.accounts.find(a => a.id === m.accountId);
    return { messageId, state: worst.phase === 'pending' && worst.error ? 'failed' : worst.phase as MailStateView['state'], fields: [...new Set(rows.map(mailStateField))],
      canRetry: rows.some(r => ['failed', 'blocked', 'unknown'].includes(r.phase) || !!r.error) && !!a?.credentialSet && (m.source || 1) === (a.sourceGeneration || 1) && hasScope(actor, 'emails:write') && (actor as any).actorKind !== 'agent', ...(worst.error ? { error: worst.error } : {}) };
  });
}
export type MailStateScanCursor = { createdAt: string; id: string };
const MAIL_STATE_MAX_SCAN_PAGES = 5;
let mailStateScanCursor: MailStateScanCursor | undefined;

function toMailStateScanCursor(row: any): MailStateScanCursor | undefined {
  if (!row || typeof row.id !== 'string' || !row.id) return undefined;
  const created = new Date(row.createdAt);
  if (!Number.isFinite(created.valueOf())) return undefined;
  return { createdAt: created.toISOString(), id: row.id };
}

export async function dueMailState(db: any, now: number, take = 2, after?: MailStateScanCursor, skipKeys?: ReadonlySet<string>): Promise<MailStateRecord[]> {
  if (take <= 0) return [];
  const pageSize = Math.min(200, Math.max(take * 10, 20));
  const useCyclicCursor = after === undefined;
  let cursor = useCyclicCursor ? mailStateScanCursor : after;
  let wrapped = !cursor;
  const seenRowIds = new Set<string>();
  const valid: MailStateRecord[] = [];
  for (let page = 0; page < MAIL_STATE_MAX_SCAN_PAGES && valid.length < take; page++) {
    const rows = await db.mistCommandReceipt.findMany({
      where: {
        inputHash: MAIL_STATE_HASH,
        requestId: { startsWith: MAIL_STATE_PREFIX },
        AND: [
          { OR: [{ result: { path: [MAIL_STATE_FIELD, 'phase'], equals: 'pending' } }, { result: { path: [MAIL_STATE_FIELD, 'phase'], equals: 'running' } }] },
          { result: { path: [MAIL_STATE_FIELD, 'nextRunAt'], lte: now } },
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
    const nextCursor = rows.length === pageSize ? toMailStateScanCursor(rows[rows.length - 1]) : undefined;
    for (const row of rows) {
      const rowId = typeof row?.id === 'string' ? row.id : '';
      if (rowId && seenRowIds.has(rowId)) continue;
      if (rowId) seenRowIds.add(rowId);
      try {
        const record = value(row);
        if (skipKeys?.has(record.id)) continue;
        if (['pending', 'running'].includes(record.phase) && record.nextRunAt <= now) valid.push(record);
      } catch {
        console.warn('[mail-state] skipping invalid record', { workspaceId: row?.workspaceId, requestId: row?.requestId });
      }
    }
    cursor = nextCursor;
    if (!nextCursor) {
      if (!useCyclicCursor || wrapped || valid.length >= take) break;
      wrapped = true;
    }
  }
  if (useCyclicCursor) mailStateScanCursor = cursor;
  valid.sort((a, b) => a.nextRunAt - b.nextRunAt || a.createdAt.localeCompare(b.createdAt));
  // Prefer distinct accounts in one batch so a busy/failing account never starves other accounts.
  const picked: MailStateRecord[] = [], seenAccounts = new Set<string>(), deferred: MailStateRecord[] = [];
  for (const record of valid) {
    const accountKey = `${record.workspaceId}:${record.accountId}`;
    if (!seenAccounts.has(accountKey)) { seenAccounts.add(accountKey); picked.push(record); if (picked.length >= take) return picked; }
    else deferred.push(record);
  }
  for (const record of deferred) { picked.push(record); if (picked.length >= take) break; }
  return picked;
}
export async function claimMailState(db: any, job: MailStateRecord, leaseId: string, expiresAt: number, now: number) {
  const { row, record } = await readMailState(db, job.workspaceId, job.id);
  if (record.version !== job.version || !['pending', 'running'].includes(record.phase) || record.nextRunAt > now) fail('MAIL_STATE_CHANGED', '邮件同步已被其他任务处理', 409);
  return save(db, row, record, { phase: 'running', leaseId, nextRunAt: expiresAt, error: undefined });
}
export async function planMailState(db: any, job: MailStateRecord, attempt: MailStateAttempt) {
  const { row, record } = await readMailState(db, job.workspaceId, job.id);
  if (record.phase !== 'running' || record.leaseId !== job.leaseId) fail('MAIL_STATE_CHANGED', '邮件同步任务已变化', 409);
  return save(db, row, record, { attempt });
}
export async function rememberMailState(db: any, job: MailStateRecord, observation: MailStateObservation) {
  const { row, record } = await readMailState(db, job.workspaceId, job.id);
  if (record.phase !== 'running' || record.leaseId !== job.leaseId || !record.attempt?.issued || record.attempt.id !== job.attempt?.id) {
    fail('MAIL_STATE_CHANGED', '邮件同步任务已变化', 409);
  }
  return save(db, row, record, { attempt: { ...record.attempt, result: observation } });
}
export async function failMailState(db: any, job: MailStateRecord, phase: 'pending' | 'failed' | 'unknown' | 'blocked', error: string, now: number, confirmedNotApplied = false) {
  const { row, record } = await readMailState(db, job.workspaceId, job.id);
  if (!active(record) || record.leaseId !== job.leaseId) return;
  const failures = record.failures + 1;
  const blockedByLimit = phase === 'pending' && failures >= MAIL_STATE_MAX_FAILURES;
  const nextPhase = blockedByLimit ? 'blocked' : phase;
  const nextError = blockedByLimit ? `连续同步失败已达 ${MAIL_STATE_MAX_FAILURES} 次，已暂停同步，请核对后重试（${error}）` : error;
  return save(db, row, record, { phase: nextPhase, error: nextError, failures, ...(confirmedNotApplied && record.attempt ? {attempt:{...record.attempt,confirmedNotApplied:true}} : {}), leaseId: undefined, nextRunAt: nextPhase === 'pending' ? now + Math.min(30 * 60_000, 5 * 60_000 * 2 ** Math.min(failures - 1, 3)) : 0 });
}
export async function completeMailState(db: any, workspaceId: string, operationId: string, attemptId: string, observation: MailStateObservation, leaseId: string) {
  const { row, record } = await readMailState(db, workspaceId, operationId);
  if (record.phase !== 'running' || record.leaseId !== leaseId || record.attempt?.id !== attemptId || !isDeepStrictEqual(record.attempt.result,JSON.parse(JSON.stringify(observation)))) fail('MAIL_STATE_CHANGED', '邮件同步结果未获当前任务确认', 409);
  await save(db, row, record, { phase: 'done', nextRunAt: 0, leaseId: undefined, error: undefined });
}
