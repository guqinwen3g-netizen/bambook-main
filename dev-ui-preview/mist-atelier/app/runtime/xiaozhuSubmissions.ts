import type { AgentTaskIntentRef } from '../../../../server/src/shared/mistAgentTasks';
import { TASK_HISTORY_TURNS } from '../../../../server/src/shared/mistTaskHistoryText';

export type PendingSubmission = {
  requestId: string;
  instructions: string;
  historyTaskIds?: string[];
  locale: string;
  draftKey: string;
  conversationId?: string;
  sourceConversationId?: string;
  hasAttachments: boolean;
  recoveredFromStorage?: boolean;
};

export const submissionDraftKey = (text: string, refs: readonly AgentTaskIntentRef[]) => JSON.stringify([text.trim(), refs]);
export async function submissionFingerprint(conversationId: string|undefined, text: string, refs: readonly AgentTaskIntentRef[],
  attachmentRefs: readonly {taskId:string;fileId:string}[], files: readonly File[]) {
  const fileIdentity = await Promise.all(files.map(async file => {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return [file.name,file.type,file.size,Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('')];
  }));
  return JSON.stringify([conversationId,text.trim(),refs,attachmentRefs,fileIdentity]);
}
/** Maps an in-memory session scope (e.g. `${sessionKey}:${workspaceId}`) to a stable persistence scope (`userId:workspaceId`). */
const submissionStorageScopes = new Map<string, string>();
export function bindSubmissionStorageScope(sessionScope: string, storageScope: string) {
  if (!sessionScope) return;
  submissionStorageScopes.set(sessionScope, storageScope);
}
function resolveStorageKey(scope: string): string | null {
  if (!scope) return null;
  if (submissionStorageScopes.has(scope)) {
    const mapped = submissionStorageScopes.get(scope);
    return mapped ? 'mist.xiaozhu.submissions:' + mapped : null;
  }
  return 'mist.xiaozhu.submissions:' + scope;
}

export function readPendingSubmissions(scope: string): Map<string, PendingSubmission> {
  const entries = new Map<string, PendingSubmission>();
  const key = resolveStorageKey(scope);
  if (!key) return entries;
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    if (!Array.isArray(stored)) return entries;
    for (const [entryKey, entry] of stored.filter(Array.isArray)) {
      if (typeof entryKey !== 'string' || typeof entry?.requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(entry.requestId)
        || typeof entry.instructions !== 'string' || typeof entry.locale !== 'string' || typeof entry.draftKey !== 'string'
        || typeof entry.hasAttachments !== 'boolean' || (entry.conversationId !== undefined && typeof entry.conversationId !== 'string')
        || (entry.historyTaskIds !== undefined && (!Array.isArray(entry.historyTaskIds) || entry.historyTaskIds.length > TASK_HISTORY_TURNS
          || entry.historyTaskIds.some((id: unknown) => typeof id !== 'string' || !id.length || id.length > 100)))
        || (entry.sourceConversationId !== undefined && typeof entry.sourceConversationId !== 'string')) continue;
      entries.set(entryKey, { ...entry, recoveredFromStorage: true });
    }
  } catch { /* The active page still supports in-memory retries. */ }
  return entries;
}

export function savePendingSubmissions(scope: string, entries: ReadonlyMap<string, PendingSubmission>) {
  const key = resolveStorageKey(scope);
  if (!key) return;
  try {
    if (entries.size) sessionStorage.setItem(key, JSON.stringify([...entries]));
    else sessionStorage.removeItem(key);
  } catch { /* The active page still supports in-memory retries. */ }
}
