/** Company accounts and organization live in the main API (UserAccount / Department / Team), not in a Mist workspace. */
import { getAuthHeaders } from '../../../../services/authHeaders';
import { interfaceLocale } from '../../../../services/interfaceLanguage';
import { requestMistAuthRecheck } from './auth';

export const BUSINESS_ATTRIBUTES = [
  { value: 'fabric_business', label: '面料业务' }, { value: 'garment_business', label: '成衣业务' },
  { value: 'fabric_qc', label: '面料 QC' }, { value: 'garment_qc', label: '成衣 QC' },
  { value: 'finance', label: '财务' }, { value: 'logistics', label: '后勤单证' }, { value: 'marketing', label: '营销' },
  { value: 'support', label: '综合支持' }, { value: 'management', label: '管理' },
] as const;
export type BusinessAttribute = typeof BUSINESS_ATTRIBUTES[number]['value'];
export const attributeLabel = (value: string) => BUSINESS_ATTRIBUTES.find(a => a.value === value)?.label ?? value;

export const ACCOUNT_STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'neutral' | 'bad' }> = {
  active: { label: '已启用', tone: 'ok' }, pending: { label: '待审批', tone: 'warn' }, disabled: { label: '已停用', tone: 'neutral' }, rejected: { label: '已拒绝', tone: 'bad' },
};
export const EMPLOYMENT_STATUS: Record<string, string> = { Probation: '试用期', Regular: '正式', Suspended: '停职', Resigned: '已离职', Terminated: '已解除' };
export const CONTRACT_TYPES = [{ value: 'FixedTerm', label: '固定期限' }, { value: 'OpenEnded', label: '无固定期限' }, { value: 'PartTime', label: '非全日制' }, { value: 'Intern', label: '实习' }];

export interface OrgDepartment { id: string; name: string; parentId: string | null; headId?:string|null; updatedAt?:string; status?: string; businessAttributes?: BusinessAttribute[] }
/** 邀请邮件发送结果；只有 sent 表示已提交给邮件服务，不代表对方已收到。 */
export type AccountInvitation = { status: 'sent' | 'unconfirmed' | 'unavailable' | 'cooldown'; message: string };
export interface AdminAccount { id: string; displayName: string; email: string; status: string; roles: string[]; roleIds: string[]; departmentId: string | null; department: string | null; lastLoginAt: string | null; createdAt: string; metadata?: Record<string, unknown> | null; identityEditable?: boolean }
export interface AdminRole { id: string; name: string; description: string | null; isSystem: boolean; permissions: string[] }
export interface AuditLogRow { id: string; actorId: string; action: string; targetType: string; targetId: string | null; createdAt: string; ip?: string | null }
export interface OrgPerson { id: string; displayName: string; email: string; status: string; roles: string[]; roleIds?: string[]; departmentId: string | null; department: string | null; lastLoginAt: string | null }
export interface OrgTeam { id: string; name: string; description: string | null; leaderId: string | null; departmentId: string; department: string | null; businessAttributes: BusinessAttribute[]; status: string; memberCount: number; members: Array<{ id: string; userId: string; role: string; leftAt: string | null }>; updatedAt?: string }
export interface EmployeeProfile { userId: string; employeeNo: string; displayName: string | null; departmentId?: string | null; department?: string | null; positionId: string | null; position: string | null; hireDate: string | null; regularDate: string | null; contractType: string | null; contractEnd: string | null; employmentStatus: string; phone: string | null; emergencyContact: string | null; workLocation: string | null; notes: string | null }
/** 公司岗位即权限角色（AdminRole）；人事页只需名称。 */
export interface OrgJob { id: string; name: string }
export interface EmploymentEvent { id: string; userId: string; type: string; effectiveDate: string; fromStatus?: string | null; toStatus?: string | null; fromDeptId: string | null; toDeptId: string | null; fromPositionId: string | null; toPositionId: string | null; reason: string | null; operatorId: string | null; createdAt: string }

/** 在职变动（与服务端 hrService EVENT_ALLOWED_FROM 同口径；服务端仍是最终校验）。 */
export const EMPLOYMENT_EVENTS: Array<{ value: string; label: string; from: string[]; terminal?: boolean; position?: boolean }> = [
  { value: 'Regularize', label: '转正', from: ['Probation'] },
  { value: 'Transfer', label: '调岗', from: ['Probation', 'Regular'], position: true },
  { value: 'Promote', label: '晋升', from: ['Probation', 'Regular'], position: true },
  { value: 'Suspend', label: '停职', from: ['Probation', 'Regular'] },
  { value: 'Resume', label: '复职', from: ['Suspended'] },
  { value: 'Resign', label: '离职', from: ['Probation', 'Regular', 'Suspended'], terminal: true },
  { value: 'Terminate', label: '解除劳动关系', from: ['Probation', 'Regular', 'Suspended'], terminal: true },
  { value: 'Onboard', label: '返聘', from: ['Resigned', 'Terminated'] },
];
export const eventLabel = (type: string, fromStatus?: string | null) => type === 'Onboard' ? fromStatus === undefined ? '入职 / 返聘' : fromStatus === null ? '入职' : '返聘' : EMPLOYMENT_EVENTS.find(e => e.value === type)?.label ?? type;
export const ACTIVE_EMPLOYMENT = ['Probation', 'Regular', 'Suspended'];

export type ApprovalBusinessLine = 'fabric' | 'garment';
export type SupplierAuthorityKind = 'purchase' | 'processing';
export type ApprovalCandidate = { id: string; displayName: string; email: string; status?: string; isOwner?: boolean };
export type OrderApprovalAssignment = { businessLine: ApprovalBusinessLine; userId: string; user?: { id: string; displayName: string; email: string } };

export class OrganizationRequestError extends Error { constructor(message: string, public status: number, public code?: string) { super(message); } }

const ORG_SCOPE_LEAK_RE = /INSUFFICIENT_SCOPE|\b[a-z][a-z0-9_]*:(?:read|write|admin|approve|export|delete|handle|salary)\b/i;
const ORG_NETWORK_ERROR_RE = /Failed to fetch|NetworkError|Load failed|fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|EHOSTUNREACH/i;

function isOrgNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  return error instanceof Error && ORG_NETWORK_ERROR_RE.test(error.message);
}

function sanitizeOrgMessage(raw: unknown, status: number): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (status === 403 && (!text || ORG_SCOPE_LEAK_RE.test(text))) {
    return '当前账号没有这项操作的权限';
  }
  if (status === 401 && (!text || /Not logged in|Token expired|Account disabled|Login \(JWT|API key insufficient/i.test(text))) {
    return '登录已失效，请重新登录';
  }
  if (!text || ORG_SCOPE_LEAK_RE.test(text) || ORG_NETWORK_ERROR_RE.test(text)) {
    return status === 403 ? '当前账号没有这项操作的权限' : status === 401 ? '登录已失效，请重新登录' : '请求未完成，请重试';
  }
  return text;
}

const ORG_REQUEST_TIMEOUT_MS = 30_000;

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    const err = signal.reason instanceof Error ? signal.reason : Object.assign(new Error('Aborted'), { name: 'AbortError' });
    return Promise.reject(err);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      const err = signal.reason instanceof Error ? signal.reason : Object.assign(new Error('Aborted'), { name: 'AbortError' });
      reject(err);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      reason => { signal.removeEventListener('abort', onAbort); reject(reason); },
    );
  });
}

async function call<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort(init.signal?.reason);
  if (init.signal) {
    if (init.signal.aborted) controller.abort(init.signal.reason);
    else init.signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, init.timeoutMs ?? ORG_REQUEST_TIMEOUT_MS);
  let response: Response;
  let data: any;
  try {
    response = await fetch('/api' + path, {
      method: init.method ?? 'GET', credentials: 'include', cache: 'no-store', signal: controller.signal,
      headers: { ...getAuthHeaders(), 'X-Bambook-Locale': interfaceLocale(), ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    if (response.status === 401 && !init.signal?.aborted) requestMistAuthRecheck();
    data = await raceAbort(
      response.json().catch(() => null),
      controller.signal,
    );
  } catch (error) {
    if (init.signal?.aborted) {
      throw error;
    }
    if (timedOut || (error instanceof Error && error.name === 'AbortError')) {
      throw new OrganizationRequestError('请求超时，请检查网络后重试', 0, 'TIMEOUT');
    }
    if (isOrgNetworkError(error)) {
      throw new OrganizationRequestError('无法连接到服务器，请检查网络后重试', 0, 'NETWORK_ERROR');
    }
    if (error instanceof OrganizationRequestError) {
      throw new OrganizationRequestError(sanitizeOrgMessage(error.message, error.status), error.status, error.code);
    }
    throw new OrganizationRequestError(sanitizeOrgMessage(error instanceof Error ? error.message : '', 0), 0);
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', onCallerAbort);
  }
  if (!response.ok || data?.ok === false) {
    // 供应商合同接口以 { error: 中文说明, code } 返回；其余接口以 { error: 代码, message } 返回。
    const supplierShape = typeof data?.error === 'string' && typeof data?.code === 'string';
    const code = supplierShape ? data.code : typeof data?.error === 'string' ? data.error : data?.error?.code;
    const rawMessage = data?.message || data?.error?.message || (supplierShape ? data.error : '');
    const message = sanitizeOrgMessage(rawMessage, response.status);
    throw new OrganizationRequestError(message, response.status, code);
  }
  if (data === null || typeof data !== 'object') {
    throw new OrganizationRequestError('服务器返回格式异常，请稍后重试', response.status, 'INVALID_RESPONSE');
  }
  return data as T;
}
const id = (value: string) => encodeURIComponent(value);

export const organizationApi = {
  // 管理后台（owner / admin）
  listAccounts: (signal?: AbortSignal) => call<{ users: AdminAccount[]; departments: OrgDepartment[]; capabilities?: { canAppointInitialGeneralManager: boolean } }>('/admin/users', { signal }),
  listRoles: (signal?: AbortSignal) => call<{ roles: AdminRole[] }>('/admin/roles', { signal }),
  listPermissions: (signal?: AbortSignal) => call<{ permissions: Array<{ id: string; scope: string; description: string | null }> }>('/admin/permissions', { signal }),
  createRole: (body: { name: string; description: string; permissions: string[] }) => call<{ role: AdminRole }>('/admin/roles', { method: 'POST', body }),
  updateRole: (roleId: string, body: { name: string; description: string }) => call<{ ok: true }>('/admin/roles/' + id(roleId), { method: 'PATCH', body }),
  deleteRole: (roleId: string) => call<{ ok: true }>('/admin/roles/' + id(roleId), { method: 'DELETE' }),
  updateRolePermissions: (roleId: string, body: { addPermissions: string[]; removePermissions: string[] }) => call<{ ok: true }>('/admin/roles/' + id(roleId) + '/permissions', { method: 'PATCH', body }),
  createAccount: (body: { displayName: string; email: string; deliveryMode: 'password' | 'invite'; password?: string; roles: string[]; departmentId: string | null; appointInitialGeneralManager?: boolean }) => call<{ userId: string; reactivated: boolean; invitation?: AccountInvitation }>('/admin/users', { method: 'POST', body }),
  updateAccount: (userId: string, body: { displayName?: string; email?: string; departmentId?: string | null; status?: string }) => call<{ ok: true }>('/admin/users/' + id(userId), { method: 'PATCH', body }),
  setRoles: (userId: string, roles: string[], departmentId: string | null) => call<{ ok: true }>('/admin/users/' + id(userId) + '/roles', { method: 'PATCH', body: { roles, departmentId } }),
  saveAccountAssignment: (userId: string, body: { roles: string[]; departmentId: string | null; displayName?: string; email?: string }) => call<{ ok: true }>('/admin/users/' + id(userId) + '/roles', { method: 'PATCH', body }),
  approve: (userId: string, roles: string[], departmentId: string | null) => call<{ emailStatus?: string }>('/admin/users/' + id(userId) + '/approve', { method: 'POST', body: { roles, departmentId } }),
  reject: (userId: string, reason: string) => call<{ ok: true }>('/admin/users/' + id(userId) + '/reject', { method: 'POST', body: { reason } }),
  disable: (userId: string) => call<{ ok: true }>('/admin/users/' + id(userId) + '/disable-account', { method: 'POST', body: {} }),
  resetPassword: (userId: string) => call<{ temporaryPassword?: string }>('/admin/users/' + id(userId) + '/reset-password', { method: 'POST', body: {} }),
  // 审批资格：订单主审批负责人（users:admin）与供应商承诺审批人（老板/管理员 + dictionary:write）。
  orderApprovalAuthorities: (signal?: AbortSignal) => call<{ assignments: OrderApprovalAssignment[]; users: ApprovalCandidate[] }>('/admin/order-approval-authorities', { signal }),
  setOrderApprovalAuthorities: (businessLine: ApprovalBusinessLine, userIds: string[]) => call<{ assignments: OrderApprovalAssignment[] }>('/admin/order-approval-authorities/' + id(businessLine), { method: 'PUT', body: { userIds } }),
  supplierApprovalAuthority: (kind: SupplierAuthorityKind, family: ApprovalBusinessLine, signal?: AbortSignal) => call<{ item: { key: string; version: number; userIds: string[] } }>('/v1/procurement/contracts/approval-authority/' + id(kind) + '/' + id(family), { signal }),
  setSupplierApprovalAuthority: (kind: SupplierAuthorityKind, family: ApprovalBusinessLine, body: { requestKey: string; userIds: string[]; expectedConfigVersion: number; reason: string }) => call<unknown>('/v1/procurement/contracts/approval-authority/' + id(kind) + '/' + id(family), { method: 'PUT', body }),
  auditLogs: (query: { limit?: number; offset?: number; action?: string; targetType?: string }, signal?: AbortSignal) => {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]));
    return call<{ logs: AuditLogRow[]; total: number }>('/admin/audit-logs' + (q.size ? '?' + q : ''), { signal });
  },
  /** 审计日志导出（audit:export）：服务端按同一筛选返回 CSV。 */
  exportAuditLogs: async (query: { targetType?: string }, signal?: AbortSignal) => {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]));
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, ORG_REQUEST_TIMEOUT_MS);
    let response: Response;
    let blob: Blob;
    try {
      response = await fetch('/api/admin/audit-logs/export' + (q.size ? '?' + q : ''), {
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal,
        headers: { ...getAuthHeaders(), 'X-Bambook-Locale': interfaceLocale() },
      });
      if (response.status === 401 && !signal?.aborted) requestMistAuthRecheck();
      if (!response.ok) throw new Error(response.status === 403 ? '当前账号没有导出审计日志的权限' : '审计日志导出未完成，请重试');
      blob = await raceAbort(response.blob(), controller.signal);
    } catch (error) {
      if (signal?.aborted && !timedOut) throw error;
      if (timedOut || (error instanceof Error && error.name === 'AbortError')) {
        throw new Error('请求超时，审计日志导出失败，请检查网络后重试');
      }
      if (isOrgNetworkError(error)) {
        throw new Error('无法连接到服务器，审计日志导出失败，请检查网络后重试');
      }
      if (error instanceof Error && (error.message === '当前账号没有导出审计日志的权限' || error.message === '审计日志导出未完成，请重试')) {
        throw error;
      }
      throw new Error(sanitizeOrgMessage(error instanceof Error ? error.message : '', 0));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
    return blob;
  },
  // 人事（hr:read / hr:write）
  personnel: (signal?: AbortSignal) => call<{ personnel: OrgPerson[]; departments: OrgDepartment[]; jobs: OrgJob[]; positionNames: Record<string, string> }>('/hr/personnel', { signal }),
  teams: (signal?: AbortSignal) => call<{ teams: OrgTeam[] }>('/hr/teams', { signal }),
  createDepartment: (body: { name: string; parentId: string; businessAttributes: BusinessAttribute[];headId?:string|null }) => call<{ department: OrgDepartment }>('/hr/departments', { method: 'POST', body }),
  updateDepartment: (departmentId: string, body: { name?: string; businessAttributes?: BusinessAttribute[];expectedUpdatedAt:string;headId?:string|null;expectedHeadId?:string|null }) => call<unknown>('/hr/departments/' + id(departmentId), { method: 'PATCH', body }),
  retireDepartment: (departmentId: string, targetDepartmentId?: string, expectedUpdatedAt?: string) => {
    const body: { targetDepartmentId?: string; expectedUpdatedAt?: string } = {};
    if (targetDepartmentId) body.targetDepartmentId = targetDepartmentId;
    if (expectedUpdatedAt !== undefined) body.expectedUpdatedAt = expectedUpdatedAt;
    return call<unknown>('/hr/departments/' + id(departmentId) + '/retire', { method: 'POST', body });
  },
  createTeam: (body: { name: string; departmentId: string; description?: string }) => call<{ team: OrgTeam }>('/hr/teams', { method: 'POST', body }),
  updateTeam: (teamId: string, body: { name?: string; departmentId?: string; description?: string; expectedUpdatedAt?: string }) => call<unknown>('/hr/teams/' + id(teamId), { method: 'PATCH', body }),
  dissolveTeam: (teamId: string, expectedUpdatedAt?: string) => call<unknown>('/hr/teams/' + id(teamId) + '/dissolve', { method: 'POST', body: expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {} }),
  memberCandidates: (teamId: string, signal?: AbortSignal) => call<{ users: Array<{ id: string; displayName: string; email: string }> }>('/hr/teams/' + id(teamId) + '/member-candidates', { signal }),
  addMember: (teamId: string, userId: string) => call<unknown>('/hr/teams/' + id(teamId) + '/members', { method: 'POST', body: { userId } }),
  removeMember: (teamId: string, userId: string) => call<unknown>('/hr/teams/' + id(teamId) + '/members/' + id(userId), { method: 'DELETE' }),
  profile: async (userId: string, signal?: AbortSignal): Promise<EmployeeProfile | null> => {
    try { return (await call<{ profile: EmployeeProfile }>('/hr/employees/' + id(userId), { signal })).profile; }
    catch (error) { if (error instanceof OrganizationRequestError && error.status === 404) return null; throw error; }
  },
  employees: (signal?: AbortSignal) => call<{ employees: EmployeeProfile[] }>('/hr/employees', { signal }),
  employmentEvents: (userId: string, signal?: AbortSignal) => call<{ events: EmploymentEvent[] }>('/hr/employment-events?userId=' + id(userId) + '&limit=50', { signal }),
  recordEvent: (body: { userId: string; type: string; effectiveDate: string; fromDeptId?: string | null; toDeptId?: string | null; fromPositionId?: string | null; toPositionId?: string | null; toRoleId?: string | null; reason?: string | null }) => call<{ event: EmploymentEvent; accountDisabled?: boolean; leftTeams?: number; jobChanged?: boolean }>('/hr/employment-events', { method: 'POST', body }),
  saveProfile: (userId: string, body: Partial<Pick<EmployeeProfile, 'hireDate' | 'regularDate' | 'contractType' | 'contractEnd' | 'phone' | 'emergencyContact' | 'workLocation' | 'notes'>>) => call<{ profile: EmployeeProfile }>('/hr/employees/' + id(userId), { method: 'PUT', body }),
};

/** Keep every active descendant selectable; the path distinguishes nested departments. */
export function departmentOptions(departments: OrgDepartment[], { includeRoot = false } = {}) {
  const active = departments.filter(d => !d.status || d.status === 'active');
  const roots = active.filter(d => !d.parentId), visited = new Set<string>();
  const options: Array<{ value: string; label: string; preserveLabel: true }> = [];
  const walk = (parentId: string, path: string[]) => {
    for (const department of active.filter(d => d.parentId === parentId).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))) {
      if (visited.has(department.id)) continue;
      visited.add(department.id);
      const names = [...path, department.name];
      options.push({ value: department.id, label: names.join(' / '), preserveLabel: true });
      walk(department.id, names);
    }
  };
  for (const root of roots) {
    visited.add(root.id);
    if (includeRoot) options.push({ value: root.id, label: root.name, preserveLabel: true });
    walk(root.id, roots.length > 1 || includeRoot ? [root.name] : []);
  }
  return options;
}
