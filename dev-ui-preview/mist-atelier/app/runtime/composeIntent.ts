/**
 * Hand-off from a business page to the smart mailbox: the page stores what the mail should carry (recipients, subject,
 * body, attached business files, record links) and opens the mailbox, which starts a draft from it once. Nothing is sent
 * until the user sends from the mailbox; the intent lives only in this tab's memory.
 */
import type { EmailLink } from '../../../../server/src/shared/mistEmail';
import type { MistCommand } from '../../../../server/src/shared/mistWorkspace';
/** afterSent：邮件被服务器接受后由邮箱执行的业务登记（如报表订阅本期已发）；放弃或发送失败时不执行。 */
export type ComposeIntent = { to?: string; bcc?: string; subject: string; body?: string; fileIds?: string[]; links?: EmailLink[]; afterSent?: MistCommand };
let pending: { scope: string; intent: ComposeIntent } | null = null;

function normalizeScope(scope: string | null | undefined): string {
  if (typeof scope !== 'string') return '';
  const trimmed = scope.trim();
  const sep = trimmed.indexOf(':');
  if (sep <= 0 || sep >= trimmed.length - 1) return '';
  const userPart = trimmed.slice(0, sep).trim();
  const rest = trimmed.slice(sep + 1);
  const sep2 = rest.indexOf(':');
  const workspacePart = (sep2 >= 0 ? rest.slice(0, sep2) : rest).trim();
  const sessionPart = sep2 >= 0 ? rest.slice(sep2 + 1).trim() : '';
  if (!userPart || !workspacePart) return '';
  return sessionPart ? `${userPart}:${workspacePart}:${sessionPart}` : `${userPart}:${workspacePart}`;
}

export function composeIntentScope(
  session: { user?: { id?: string } | null; sessionKey?: string } | null | undefined,
  workspaceId?: string | null,
): string {
  const userId = session?.user?.id != null ? String(session.user.id).trim() : '';
  const wsId = workspaceId != null ? String(workspaceId).trim() : '';
  if (!userId || !wsId) return '';
  const sessionKey = typeof session?.sessionKey === 'string' ? session.sessionKey.trim() : '';
  return sessionKey ? `${userId}:${wsId}:${sessionKey}` : `${userId}:${wsId}`;
}

export function setComposeIntent(intent: ComposeIntent, scope: string) {
  const valid = normalizeScope(scope);
  if (!valid) {
    pending = null;
    return;
  }
  pending = { scope: valid, intent: { ...intent, fileIds: [...(intent.fileIds || [])], links: [...(intent.links || [])] } };
}

export function takeComposeIntent(expectedScope: string): ComposeIntent | null {
  const valid = normalizeScope(expectedScope);
  if (!valid) return null;
  const entry = pending;
  pending = null;
  if (!entry || entry.scope !== valid) return null;
  return entry.intent;
}

export function clearComposeIntent() {
  pending = null;
}
