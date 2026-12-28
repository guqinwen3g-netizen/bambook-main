/**
 * 小竹对话列表的本人设置：改名、从列表移除。对话本身由带 conversationId 的任务组成，任务记录照常留存审计；
 * 这里只存一份按人按公司的小表（回执表一行），不进业务状态，也不经 MCP 或业务命令改动。
 */
import { createHash, randomUUID } from 'node:crypto';
import type { TokenPayload } from '../auth/service';
import { fail } from './errors';

export const CONVERSATION_PREFIX = 'mist-revision:agent-conversation:';
export const CONVERSATION_HASH = 'mist-agent-conversation:v1';
const FIELD = '__agentConversations', LIMIT = 300, HIDDEN_LIMIT = 1000, TITLE_LIMIT = 60;
export type ConversationMeta = { title?: string; hidden?: true; at: string };
type Record_ = { schemaVersion: 1; workspaceId: string; ownerId: string; version: number; items: Record<string, ConversationMeta> };
export type ConversationMetaView = { id: string; title?: string; hidden?: true; updatedAt?: string };
const TITLE_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const conversationWriteQueues = new Map<string, Promise<void>>();

/** 同工作区同用户的对话元数据写入串行排队，避免不同对话并发改名/隐藏误撞 409。 */
export function runConversationWriteSerialized<T>(workspaceId: string, ownerId: string, work: () => Promise<T>): Promise<T> {
  const queueKey = `${workspaceId}:${ownerId}`;
  const prior = conversationWriteQueues.get(queueKey) ?? Promise.resolve();
  const next = prior.then(work, work);
  const tail = next.then(() => undefined, () => undefined);
  conversationWriteQueues.set(queueKey, tail);
  void tail.finally(() => {
    if (conversationWriteQueues.get(queueKey) === tail) conversationWriteQueues.delete(queueKey);
  });
  return next;
}

const RESERVED_CONVERSATION_IDS = new Set([
  '__proto__', 'prototype', 'constructor', 'toString', 'valueOf',
  'hasOwnProperty', 'toLocaleString', 'isPrototypeOf', 'propertyIsEnumerable',
]);
const key = (ownerId: string) => CONVERSATION_PREFIX + createHash('sha256').update(ownerId).digest('hex').slice(0, 32);
export const validConversationId = (id: unknown): id is string =>
  typeof id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(id) && !RESERVED_CONVERSATION_IDS.has(id);

async function read(db: any, workspaceId: string, ownerId: string) {
  const row = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId, requestId: key(ownerId) } } });
  const value = row?.result?.[FIELD] as Record_ | undefined;
  if (!row) return { row: null, value: { schemaVersion: 1, workspaceId, ownerId, version: 0, items: {} } as Record_ };
  if (row.inputHash !== CONVERSATION_HASH || value?.schemaVersion !== 1 || value.workspaceId !== workspaceId || value.ownerId !== ownerId) fail('CONFLICT', '对话设置记录无效', 409);
  return { row, value };
}

export async function listConversationMeta(db: any, workspaceId: string, ownerId: string): Promise<ConversationMetaView[]> {
  const { value } = await read(db, workspaceId, ownerId);
  return Object.entries(value.items).map(([id, m]) => ({ id, ...(m.title ? { title: m.title } : {}), ...(m.hidden ? { hidden: true as const } : {}), updatedAt: m.at }));
}

/** input: { title?: string | null（null 恢复默认标题）, hidden?: boolean } */
export async function saveConversationMeta(db: any, actor: TokenPayload, workspaceId: string, id: string, input: Record<string, unknown>, now: number): Promise<ConversationMetaView> {
  if (!validConversationId(id)) fail('INVALID_INPUT', '对话编号无效', 400);
  if (!Object.keys(input).length || Object.keys(input).some(k => !['title', 'hidden'].includes(k))) fail('INVALID_INPUT', '对话设置字段无效', 400);
  let title: string | undefined | null;
  if ('title' in input) {
    if (input.title === null) title = null;
    else if (typeof input.title === 'string' && TITLE_CONTROL_CHAR_RE.test(input.title)) fail('INVALID_INPUT', '标题不能包含控制字符或换行', 400);
    else if (typeof input.title === 'string' && input.title.trim() && input.title.trim().length <= TITLE_LIMIT) title = input.title.trim();
    else fail('INVALID_INPUT', `标题须为 1–${TITLE_LIMIT} 字`, 400);
  }
  if ('hidden' in input && typeof input.hidden !== 'boolean') fail('INVALID_INPUT', '对话设置字段无效', 400);
  // 跨进程行锁：若底层数据库支持 FOR UPDATE，先锁住本用户的单行回执，避免跨对话并发改名/隐藏冲突。
  if (typeof db.$queryRawUnsafe === 'function') {
    await db.$queryRawUnsafe(
      'SELECT "id" FROM "MistCommandReceipt" WHERE "workspaceId" = $1::uuid AND "requestId" = $2 FOR UPDATE',
      workspaceId,
      key(actor.userId),
    );
  }
  const { row, value } = await read(db, workspaceId, actor.userId);
  const prev = Object.prototype.hasOwnProperty.call(value.items, id) ? value.items[id] : undefined;
  const at = new Date(now).toISOString();
  const nextMeta: ConversationMeta = { at, ...(prev?.title && title === undefined ? { title: prev.title } : {}), ...(title ? { title } : {}), ...((input.hidden ?? prev?.hidden) ? { hidden: true as const } : {}) };
  const items: Record<string, ConversationMeta> = Object.assign(Object.create(null), value.items);
  if (!nextMeta.title && !nextMeta.hidden) delete items[id]; else items[id] = nextMeta;
  // hidden 记录与仅 title 记录分开管控，避免超过 300 条重命名后把已隐藏对话挤出滑窗静默复活。
  const sorted = Object.entries(items).sort((a, b) => b[1].at.localeCompare(a[1].at));
  const hiddenKept = sorted.filter(([, meta]) => meta.hidden).slice(0, HIDDEN_LIMIT);
  const titleOnlyKept = sorted.filter(([, meta]) => !meta.hidden).slice(0, LIMIT);
  const kept = [...hiddenKept, ...titleOnlyKept].sort((a, b) => b[1].at.localeCompare(a[1].at));
  const next: Record_ = { ...value, version: value.version + 1, items: Object.fromEntries(kept) };
  if (!row) {
    // Do not catch inside a transaction: swallowing P2002 puts PostgreSQL into 25P02 aborted state.
    // Let P2002 bubble to connectionTransaction for a fresh transaction retry, and fail fast on other DB errors.
    await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId, requestId: key(actor.userId), actorId: actor.userId, inputHash: CONVERSATION_HASH, expectedRevision: 0, createdAt: new Date(now), result: { revision: 0, [FIELD]: next } } });
  } else {
    const update = await db.mistCommandReceipt.updateMany({ where: { id: row.id, workspaceId, inputHash: CONVERSATION_HASH, result: { path: [FIELD, 'version'], equals: value.version } }, data: { result: { revision: 0, [FIELD]: next } } });
    // Under Serializable isolation, re-reading inside the same transaction only sees the old snapshot;
    // fail immediately with 409 CONFLICT so callers can retry on a fresh snapshot.
    if (update.count !== 1) fail('CONFLICT', '对话设置已变化，请重试', 409);
  }
  const saved = next.items[id];
  return { id, ...(saved?.title ? { title: saved.title } : {}), ...(saved?.hidden ? { hidden: true as const } : {}), updatedAt: saved?.at ?? at };
}
