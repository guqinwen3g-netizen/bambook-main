/** 业务板块偏好记忆（成衣 / 面料）：
 * - 按账号 + 公司维度记住用户最近手动选择的业务板块（写入 localStorage）。
 * - 首次尚未手动切换时，若当前账号在成员业务组（memberGroups）中仅归属单一板块，则自动默认该板块。
 * - 无记录且非单一板块成员时返回 null，由各页面回退原有默认逻辑（不干扰无痕环境或单元测试）。 */
import type { MistState } from '../../../../server/src/shared/mistWorkspace';

export type BusinessDomain = 'garment' | 'fabric';

export interface DomainPreferenceScope {
  userId?: string | null;
  workspaceId?: string | null;
  state?: Pick<MistState, 'memberGroups'> | null;
}

const PREFIX = 'bambook.mist.domain-pref:';
const isDomain = (value: unknown): value is BusinessDomain => value === 'garment' || value === 'fabric';
const storageKey = (scope: { userId?: string | null; workspaceId?: string | null }) =>
  `${PREFIX}${scope.userId || 'anon'}:${scope.workspaceId || 'default'}`;

type StoredPref = { last: BusinessDomain; counts: Record<BusinessDomain, number>; updatedAt: number };

function readStored(scope: { userId?: string | null; workspaceId?: string | null }): StoredPref | null {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey(scope));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPref>;
    if (!isDomain(parsed?.last)) return null;
    const g = Number(parsed.counts?.garment) || 0;
    const f = Number(parsed.counts?.fabric) || 0;
    return { last: parsed.last, counts: { garment: g, fabric: f }, updatedAt: Number(parsed.updatedAt) || 0 };
  } catch {
    return null;
  }
}

export function rememberPreferredDomain(
  domain: BusinessDomain,
  scope: { userId?: string | null; workspaceId?: string | null },
): void {
  if (!isDomain(domain)) return;
  try {
    const prev = readStored(scope);
    const counts: Record<BusinessDomain, number> = {
      garment: prev?.counts.garment ?? 0,
      fabric: prev?.counts.fabric ?? 0,
    };
    counts[domain] += 1;
    const next: StoredPref = { last: domain, counts, updatedAt: Date.now() };
    globalThis.localStorage?.setItem(storageKey(scope), JSON.stringify(next));
  } catch {
    // 存储不可用时静默降级，不影响业务交互。
  }
}

export function preferredDomain(scope: DomainPreferenceScope): BusinessDomain | null {
  const stored = readStored(scope);
  if (stored) return stored.last;
  if (scope.userId && scope.state?.memberGroups?.length) {
    const row = scope.state.memberGroups.find(item => item.userId === scope.userId);
    const groups = (row?.groups || []).filter(isDomain);
    if (groups.length === 1) return groups[0];
  }
  return null;
}
