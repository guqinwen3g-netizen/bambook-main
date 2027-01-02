import { createHash, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { TokenPayload } from '../auth/service';
import { CompanyAccessError } from '../auth/companyAccess';
import { loadUserWithRoles } from '../auth/tokenHelpers';
import { isTokenRevoked } from '../auth/sessionRevocation';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { companyAdministratorIds } from '../auth/companyAdministration';
import { resolveAuditActorId } from '../audit/routeAudit';
import { verifyPlatformAdminInTx } from './settings';
import { applyMistCommand, createMistState, MistCommandError, type MistCommand, type MistSettings, type MistState } from '../shared/mistWorkspace';
import { companySlug } from '../mist/companyLibrary';
import { mistChangeKeys, REVISION_MARKER_HASH, REVISION_MARKER_PREFIX } from '../mist/changeKeys';

export type CompanySettingsPatch = Pick<Extract<MistCommand, { type: 'settings.update' }>['payload'], 'workspaceName' | 'notifications' | 'companyProfile' | 'bankChangeReason'>;
export type CompanySettingsSnapshot = { companyId: string; workspaceId: string | null; ownerId: string | null; revision: number; settings: Pick<MistSettings, 'workspaceName' | 'companyProfile' | 'notifications'>; events: MistState['events'] };
const fail = (code: string, message: string, status = 400): never => { throw new CompanyAccessError(code, message, status); };
const stable = (value: any): string => value && typeof value === 'object'
  ? Array.isArray(value) ? `[${value.map(stable).join(',')}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
  : JSON.stringify(value);

/** The platform endpoint projects settings only; it never returns customer orders, mail, files or funds. */
export function createPlatformCompanySettings(prisma: PrismaClient) {
  async function authorize(db: any, prior: TokenPayload, companyId: string) {
    const user = await loadUserWithRoles(db, prior.userId);
    if (!user || user.status !== 'active' || user.deletedAt != null) return fail('FORBIDDEN', '需要平台管理员身份。', 403);
    const issuedAt = typeof prior.credentialIssuedAt === 'number' && Number.isFinite(prior.credentialIssuedAt)
      ? prior.credentialIssuedAt
      : typeof (prior as any).iat === 'number' && Number.isFinite((prior as any).iat)
        ? (prior as any).iat
        : undefined;
    if (isTokenRevoked(user.metadata, issuedAt, prior.credentialVersion)) fail('SESSION_REVOKED', '登录已失效，请重新登录。', 401);
    if ((user as any).companyMembers?.length || user.roles?.length) fail('PLATFORM_IDENTITY_ONLY', '客户公司账号不能作为平台人员账号使用。', 403);
    if ((user as any).companyMembers === undefined) {
      const membershipCheck = await db.userAccount.findFirst({
        where: { id: user.id, deletedAt: null },
        select: { companyMembers: { select: { id: true }, orderBy: { id: 'asc' }, take: 1 } },
      });
      if (membershipCheck?.companyMembers?.length) fail('PLATFORM_IDENTITY_ONLY', '客户公司账号不能作为平台人员账号使用。', 403);
    }
    if (user.platformRole !== 'platform_admin') return fail('FORBIDDEN', '需要平台管理员身份。', 403);
    if (prior.platformCompany && prior.platformCompany.companyId !== companyId) fail('PLATFORM_COMPANY_ACCESS_DENIED', '当前管理的公司不一致。', 403);
    const company = await db.company.findFirst({ where: { id: companyId } });
    if (!company) fail('NOT_FOUND', '公司不存在。', 404);
    return { user, company };
  }
  const context = (user: any) => ({ id: randomUUID, now: new Date().toISOString(), actorName: user.displayName || user.id, actorId: user.id, can: () => true });
  function initialCompanyProfile(company: any): MistSettings['companyProfile'] {
    const legalName = typeof company?.legalName === 'string' ? company.legalName.trim() : '';
    const englishName = typeof company?.englishName === 'string' ? company.englishName.trim() : '';
    if (!legalName && !englishName) return undefined;
    return { legalName, englishName, address: '', englishAddress: '', phone: '', email: '', taxId: '', customsCode: '', bankName: '', bankAccount: '', swift: '', defaultCurrency: '' };
  }
  function initialCompanyState(company: any, owner?: { userId: string; user?: { displayName?: string | null; email?: string | null } | null }): MistState {
    const ownerName = typeof owner?.user?.displayName === 'string' ? owner.user.displayName.trim() : '';
    const ownerEmail = typeof owner?.user?.email === 'string' ? owner.user.email.trim() : '';
    const state = createMistState({ id: randomUUID, now: new Date().toISOString(), actorName: ownerName, actorId: owner?.userId ?? '', can: () => true }, 'empty');
    state.settings.workspaceName = typeof company?.name === 'string' && company.name.trim() ? company.name.trim().slice(0, 120) : (company?.name ?? '');
    if (ownerEmail) state.settings.profileEmail = ownerEmail;
    const profile = initialCompanyProfile(company);
    if (profile) state.settings.companyProfile = profile;
    return state;
  }
  async function findWorkspace(db: any, companyId: string) {
    const WORKSPACE_CAP = 200;
    const rows = await db.mistWorkspace.findMany({ where: { companyId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: WORKSPACE_CAP + 1 });
    if (rows.length > WORKSPACE_CAP) fail('WORKSPACE_CAP_EXCEEDED', '公司业务空间数量超出安全上限，请联系管理员核对。', 503);
    return rows.find((row: any) => !row.state?.workspaceArchive) ?? rows.at(-1) ?? null;
  }
  function view(company: any, row: any): CompanySettingsSnapshot {
    const state = row?.state ?? initialCompanyState(company);
    return { companyId: company.id, workspaceId: row?.id ?? null, ownerId: row?.ownerId ?? null, revision: row?.revision ?? 0,
      settings: { workspaceName: state.settings.workspaceName, companyProfile: state.settings.companyProfile, notifications: state.settings.notifications },
      events: row ? state.events.filter((event: MistState['events'][number]) => event.entityType === 'settings').slice(0, 100) : [] };
  }
  return {
    read: (prior: TokenPayload, companyId: string) => prisma.$transaction(async db => {
      const { company } = await authorize(db, prior, companyId);
      return view(company, await findWorkspace(db, companyId));
    }),
    update: (prior: TokenPayload, companyId: string, input: { requestId: string; expectedRevision: number; patch: CompanySettingsPatch }, rawToken?: string) => prisma.$transaction(async db => {
      if (!input || Object.keys(input).some(key => !['requestId', 'expectedRevision', 'patch'].includes(key)) || typeof input.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,120}$/.test(input.requestId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) fail('VALIDATION_FAILED', '保存请求无效。');
      if (!input.patch || typeof input.patch !== 'object' || Array.isArray(input.patch) || Object.keys(input.patch).some(key => !['workspaceName', 'companyProfile', 'notifications', 'bankChangeReason'].includes(key))) fail('VALIDATION_FAILED', '公司设置字段无效。');
      if (input.patch.workspaceName !== undefined && (typeof input.patch.workspaceName !== 'string' || !input.patch.workspaceName.trim() || input.patch.workspaceName.trim().length > 120)) fail('VALIDATION_FAILED', '公司显示名称须为1至120字。');
      if (input.patch.notifications !== undefined && (!input.patch.notifications || typeof input.patch.notifications !== 'object' || Array.isArray(input.patch.notifications) || Object.entries(input.patch.notifications).some(([key, value]) => !['qc', 'shipping', 'suggestions', 'digest'].includes(key) || typeof value !== 'boolean'))) fail('VALIDATION_FAILED', '通知设置无效。');
      if (typeof (db as any).$executeRaw === 'function') {
        await (db as any).$executeRaw`SELECT pg_advisory_xact_lock(190019, 2)`;
      }
      const adminStatus = await verifyPlatformAdminInTx(db, { userId: prior.userId, payload: prior, rawToken }, rawToken);
      if (adminStatus === 'revoked') {
        fail('SESSION_REVOKED', '登录已失效，请重新登录。', 401);
      }
      if (adminStatus !== 'ok') {
        fail('PLATFORM_ADMIN_INACTIVE', '当前平台账号已停用或失效，请重新登录。', 403);
      }
      const { user, company } = await authorize(db, prior, companyId);
      // Lock the company before choosing or initializing its default workspace.
      // 使用 FOR NO KEY UPDATE（与 AuditLog_companyId_fkey 的 FOR KEY SHARE 兼容），消除 AB-BA 40P01 死锁。
      await db.$queryRawUnsafe('SELECT "id" FROM "Company" WHERE "id" = $1::uuid FOR NO KEY UPDATE', companyId);
      let row = await findWorkspace(db, companyId);
      const hash = createHash('sha256').update(stable({ actorId: user.id, companyId, revision: input.expectedRevision, patch: input.patch })).digest('hex');
      if (row) {
        await db.$queryRawUnsafe('SELECT "id" FROM "MistWorkspace" WHERE "id" = $1::uuid FOR NO KEY UPDATE', row.id);
        row = await db.mistWorkspace.findFirst({ where: { id: row.id, companyId } });
        const previous = await db.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId: row.id, requestId: input.requestId } } });
        if (previous) {
          if (previous.actorId !== user.id || previous.inputHash !== hash) fail('REQUEST_CONFLICT', '请求编号已用于其他操作。', 409);
          return { snapshot: view(company, row), receipt: previous.result, replayed: true };
        }
      }
      if ((row?.revision ?? 0) !== input.expectedRevision) fail('REVISION_CONFLICT', '公司设置已有更新，请重新读取后保存。', 409);
      let owner: { userId: string; user?: { displayName?: string | null; email?: string | null } | null } | null = null;
      if (!row) {
        owner = await db.companyMember.findFirst({
          where: { companyId, status: 'active', user: { status: 'active', deletedAt: null, platformRole: null }, OR: [{userId:{in:companyAdministratorIds(company.settings)}},{user:{roles:{some:{role:{companyId,OR:[{code:SYSTEM_ROLE_IDS.SUPER_ADMIN},{id:`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${companyId}`}]}}}}}] },
          select: { userId: true, user: { select: { displayName: true, email: true } } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        if (!owner) return fail('OWNER_REQUIRED', '请先为公司配置管理员。', 409);
      }
      const state: MistState = row?.state ?? initialCompanyState(company, owner!);
      let next: MistState;
      try { next = applyMistCommand(state, { type: 'settings.update', payload: input.patch }, context(user)).state; }
      catch (error) { if (error instanceof MistCommandError) fail('VALIDATION_FAILED', error.message); throw error; }
      // Only the settings command's changes are persisted. All unrelated state stays as read.
      const previousRevision = row?.revision ?? 0;
      const changeKeys = mistChangeKeys(state, next);
      if (!row) {
        row = await db.mistWorkspace.create({ data: { id: randomUUID(), companyId, ownerId: owner!.userId, slug: companySlug(companyId), name: next.settings.workspaceName, revision: 1, state: next as any } });
      } else {
        row = await db.mistWorkspace.update({ where: { id: row.id }, data: { name: next.settings.workspaceName, state: next as any, revision: row.revision + 1 } });
      }
      const receipt = { requestId: input.requestId, revision: row.revision, result: {} };
      await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId: row.id, requestId: input.requestId, actorId: user.id, inputHash: hash, expectedRevision: input.expectedRevision, result: receipt } });
      await db.mistCommandReceipt.create({ data: { id: randomUUID(), workspaceId: row.id, requestId: `${REVISION_MARKER_PREFIX}${row.revision}`, actorId: user.id, inputHash: REVISION_MARKER_HASH, expectedRevision: previousRevision, result: { revision: row.revision, keys: changeKeys } } });
      const { actorId: auditActorId, unknownClaim } = await resolveAuditActorId(db, user.id);
      await db.auditLog.create({ data: { id: randomUUID(), actorId: auditActorId, action: 'platform_company_settings_update', targetType: 'Company', targetId: companyId, companyId, detail: { fields: Object.keys(input.patch), requestId: input.requestId, revision: row.revision, ...(unknownClaim ? { unknownActorClaim: unknownClaim } : {}) } } });
      return { snapshot: view(company, row), receipt, replayed: false };
    }),
  };
}
