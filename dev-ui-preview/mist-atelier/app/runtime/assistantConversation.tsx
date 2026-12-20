import React from 'react';
import type { TaskAttachment, TaskAttachmentRef } from '../../../../server/src/shared/mistTaskAttachments';

export type AssistantReply = {
  role: 'user' | 'assistant'; content: string;
  sources?: Array<{ id: string; label: string; view: string; entityId: string }>;
  revision?: number; truncated?: boolean;
};
export type AssistantAttachmentRef = TaskAttachmentRef & Pick<TaskAttachment, 'name' | 'size'>;
export type ComposerDraft = {
  question: string;
  selected: Array<{ id: string; label: string }>;
  files: File[];
  attachmentRefs: AssistantAttachmentRef[];
};
const draftsEqual = (a: ComposerDraft, b: ComposerDraft): boolean =>
  a.question === b.question
  && a.selected.length === b.selected.length && a.selected.every((s, i) => s.id === b.selected[i].id)
  && a.files.length === b.files.length && a.files.every((f, i) => f === b.files[i])
  && a.attachmentRefs.length === b.attachmentRefs.length && a.attachmentRefs.every((r, i) => r.taskId === b.attachmentRefs[i].taskId && r.fileId === b.attachmentRefs[i].fileId);
type Conversation = ComposerDraft & {
  messages: AssistantReply[];
  inactiveDrafts: Map<string, ComposerDraft>;
};
const emptyDraft = (): ComposerDraft => ({ question: '', selected: [], files: [], attachmentRefs: [] });
const empty = (): Conversation => ({ ...emptyDraft(), messages: [], inactiveDrafts: new Map() });
/** 持久化存储键使用稳定账号+公司标识（与 sessionKey 内存失效令牌解耦），避免刷新后 useId 复用导致跨账号串数据。 */
export function stableAssistantStorageScope(userId: string | null | undefined, workspaceId: string | null | undefined): string {
  const uid = typeof userId === 'string' ? userId.trim() : '';
  const wid = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  return uid && wid ? `${encodeURIComponent(uid)}:${encodeURIComponent(wid)}` : '';
}
/** fin50：对话按账号与公司（storageScope）存本标签页 sessionStorage，切页与刷新后保留；退出登录或关标签即清空。 */
const KEY = (storageScope: string) => 'mist.assistant.conversation:' + storageScope;
function load(storageScope: string): Conversation {
  if (!storageScope) return empty();
  try { const raw = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(KEY(storageScope)); if (!raw) return empty(); const v = JSON.parse(raw) as Conversation; return Array.isArray(v?.messages) ? { ...empty(), question: String(v.question || ''), selected: Array.isArray(v.selected) ? v.selected : [], messages: v.messages.slice(-40) } : empty(); } catch { return empty(); }
}
function save(storageScope: string, { question, selected, messages }: Conversation) {
  if (!storageScope) return;
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(KEY(storageScope), JSON.stringify({ question, selected, messages })); } catch { /* storage full or blocked: keep in memory only */ }
}

function useConversationState(scope: string, storageScope?: string) {
  const persistScope = storageScope ?? '';
  const token = `${scope}\0${persistScope}`;
  const [entry, setEntry] = React.useState(() => ({ scope, storageScope: persistScope, value: load(persistScope) }));
  React.useEffect(() => { if (entry.scope === scope && entry.storageScope === persistScope) save(persistScope, entry.value); }, [entry, scope, persistScope]);
  const live = React.useRef(token);
  live.current = token;
  const fresh = React.useMemo(empty, [token]);
  React.useLayoutEffect(() => {
    setEntry(previous => previous.scope === scope && previous.storageScope === persistScope ? previous : { scope, storageScope: persistScope, value: load(persistScope) });
  }, [scope, persistScope]);
  const update = React.useCallback(<K extends keyof Conversation>(key: K, action: React.SetStateAction<Conversation[K]>) => {
    if (live.current !== token) return;
    setEntry(previous => {
      if (live.current !== token) return previous;
      const value = previous.scope === scope && previous.storageScope === persistScope ? previous.value : empty();
      const next = typeof action === 'function'
        ? (action as (old: Conversation[K]) => Conversation[K])(value[key]) : action;
      return { scope, storageScope: persistScope, value: { ...value, [key]: key === 'messages' ? (next as AssistantReply[]).slice(-40) : next } };
    });
  }, [scope, persistScope, token]);
  const setQuestion = React.useCallback<React.Dispatch<React.SetStateAction<string>>>(value => update('question', value), [update]);
  const setSelected = React.useCallback<React.Dispatch<React.SetStateAction<Conversation['selected']>>>(value => update('selected', value), [update]);
  const setMessages = React.useCallback<React.Dispatch<React.SetStateAction<AssistantReply[]>>>(value => update('messages', value), [update]);
  const setFiles = React.useCallback<React.Dispatch<React.SetStateAction<File[]>>>(value => update('files', value), [update]);
  const setAttachmentRefs = React.useCallback<React.Dispatch<React.SetStateAction<AssistantAttachmentRef[]>>>(value => update('attachmentRefs', value), [update]);
  const switchDraft = React.useCallback((from: string, to: string) => {
    if (from === to || live.current !== token) return;
    setEntry(previous => {
      if (previous.scope !== scope || previous.storageScope !== persistScope || live.current !== token) return previous;
      const { question, selected, files, attachmentRefs, inactiveDrafts } = previous.value;
      const drafts = new Map(inactiveDrafts);
      const incoming = drafts.get(to) ?? emptyDraft();
      drafts.delete(to);
      if (question || selected.length || files.length || attachmentRefs.length) drafts.set(from, { question, selected, files, attachmentRefs });
      return { scope, storageScope: persistScope, value: { ...previous.value, ...incoming, inactiveDrafts: drafts } };
    });
  }, [scope, persistScope, token]);
  const clearDraft = React.useCallback((id: string, activeId: string, expected?: ComposerDraft) => {
    if (live.current !== token) return;
    setEntry(previous => {
      if (previous.scope !== scope || previous.storageScope !== persistScope || live.current !== token) return previous;
      if (id === activeId) {
        if (expected && !draftsEqual(previous.value, expected)) return previous;
        return { scope, storageScope: persistScope, value: { ...previous.value, ...emptyDraft() } };
      }
      const stored = previous.value.inactiveDrafts.get(id);
      if (!stored) return previous;
      if (expected && !draftsEqual(stored, expected)) return previous;
      const inactiveDrafts = new Map(previous.value.inactiveDrafts);
      inactiveDrafts.delete(id);
      return { scope, storageScope: persistScope, value: { ...previous.value, inactiveDrafts } };
    });
  }, [scope, persistScope, token]);
  return { scope, storageScope: persistScope, ...(entry.scope === scope && entry.storageScope === persistScope ? entry.value : fresh), setQuestion, setSelected, setMessages, setFiles, setAttachmentRefs, switchDraft, clearDraft };
}

const Context = React.createContext<ReturnType<typeof useConversationState> | null>(null);

/** `scope` is the in-memory invalidation key (may include sessionKey). `storageScope` must be stable `userId:workspaceId` (or empty to disable persistence). */
export function AssistantConversationProvider({ scope, storageScope, children }: { scope: string; storageScope?: string; children: React.ReactNode }) {
  const value = useConversationState(scope, storageScope);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useAssistantConversation(scope: string, storageScope?: string) {
  const shared = React.useContext(Context);
  // Standalone reference pages have no workspace provider and retain page-local behavior.
  const scoped = shared?.scope === scope && (storageScope === undefined || shared.storageScope === storageScope) ? shared : undefined;
  const local = useConversationState(scoped ? '' : scope, scoped ? '' : storageScope);
  return scoped ?? local;
}
