import type { PrismaClient } from '@prisma/client';
import { currentCompanyId } from '../auth/requestCompanyContext';
import { CompanyAccessError } from '../auth/companyAccess';

const ORG_MODELS = new Set([
  'department',
  'role',
  'userAccount',
  'userRole',
  'team',
  'teamMember',
  'jobPosition',
  'teamDataGrant',
  'employeeProfile',
  'companyMember',
]);

/** Explicitly allowlisted operations permitted when a session has companyId === null. */
const UNSCOPED_ALLOWED_OPS: Readonly<Record<string, ReadonlySet<string>>> = {
  auditLog: new Set(['create']),
};

/** Enforce company ownership for the organizational models used by HR. */
export function companyHrClient(client: PrismaClient): PrismaClient {
  const wrap = (db: any): any => new Proxy(db, { get(target, key) {
    if (key === '$transaction') {
      if (typeof target.$transaction !== 'function') return undefined;
      return (work: any, options: any) => typeof work === 'function' ? target.$transaction((tx: any) => work(wrap(tx)), options) : target.$transaction(work, options);
    }
    const delegate = target[key];
    if (!delegate || typeof delegate !== 'object') return typeof delegate === 'function' ? delegate.bind(target) : delegate;
    return new Proxy(delegate, { get(model, operation) {
      const fn = model[operation];
      if (typeof fn !== 'function') return fn;
      return async (args: any = {}) => {
        const rawCompanyId = currentCompanyId();
        const companyId = typeof rawCompanyId === 'string' ? rawCompanyId.trim() : rawCompanyId;
        if (!companyId) {
          if (rawCompanyId === undefined) return fn.call(model, args);
          // Explicitly unscoped or blank/whitespace sessions fail closed unless allowlisted.
          if (ORG_MODELS.has(String(key))) {
            throw new CompanyAccessError('TENANT_ROUTE_UNAVAILABLE', '当前会话未绑定公司，无法访问组织数据。');
          }
          const modelName = String(key);
          if (!Object.prototype.hasOwnProperty.call(UNSCOPED_ALLOWED_OPS, modelName) || !UNSCOPED_ALLOWED_OPS[modelName].has(String(operation))) {
            throw new CompanyAccessError('TENANT_ROUTE_UNAVAILABLE', '当前会话未绑定公司，无法访问此人事数据。');
          }
          return fn.call(model, args);
        }
        const member = { status: 'active', deletedAt: null, companyMembers: { some: { companyId, status: 'active' } } };
        const scopes: Record<string, any> = {
          company: { id: companyId },
          department: { companyId }, role: { companyId }, userAccount: member,
          userRole: { role: { companyId } }, team: { department: { companyId } },
          teamMember: { team: { department: { companyId } } }, jobPosition: { department: { companyId } },
          teamDataGrant: { team: { department: { companyId } } },
          employeeProfile: { companyId },
          companyMember: { companyId },
        };
        const scope = scopes[String(key)];
        // HR reads company-scoped grants (via team.department.companyId) and revokes them while dissolving a team.
        // All other teamDataGrant operations (create/delete/update/findFirst/findUnique/etc.) remain unavailable.
        // company and companyMember are read-only scoped to the active company.
        if (
          !scope
          || (key === 'company' && operation !== 'findUnique' && operation !== 'findFirst')
          || (key === 'teamDataGrant' && operation !== 'updateMany' && operation !== 'findMany')
          || (key === 'companyMember' && operation !== 'findFirst' && operation !== 'findMany' && operation !== 'count')
        ) {
          if (key === 'auditLog' && operation === 'create') return fn.call(model, args);
          throw new CompanyAccessError('TENANT_ROUTE_UNAVAILABLE', '此人事接口尚未支持公司隔离。');
        }
        if (key === 'company') {
          if (args.where?.id !== undefined && args.where.id !== companyId) return null;
          return fn.call(model, { ...args, where: { ...args.where, id: companyId } });
        }
        const op = String(operation);
        const next = { ...args };
        const PLURAL_REL_FIELDS = new Set([
          'children', 'roles', 'userRoles', 'teams', 'members', 'teamMembers',
          'positions', 'jobPositions', 'grants', 'teamDataGrants',
          'employeeProfiles', 'companyMembers', 'departments', 'users',
        ]);
        const validateWriteRow = async (row: any, isCreate: boolean) => {
          if (!row || typeof row !== 'object') return row;
          for (const prop of Object.keys(row)) {
            if (PLURAL_REL_FIELDS.has(prop) && row[prop] && typeof row[prop] === 'object') {
              throw new CompanyAccessError('COMPANY_DATA_SCOPE_VIOLATION', '不支持嵌套集合关系写入。', 403);
            }
          }
          const resolvedUserId = row.userId ?? (row.user && typeof row.user === 'object' ? row.user.connect?.id : undefined);
          const resolvedPositionId = row.positionId ?? (row.position && typeof row.position === 'object' ? row.position.connect?.id : undefined);
          if (key === 'employeeProfile' && resolvedUserId && !resolvedPositionId && await db.companyMember.count({ where: { userId: resolvedUserId, companyId: { not: companyId }, status: 'active' } })) {
            throw new CompanyAccessError('COMPANY_POSITION_REQUIRED', '跨公司账号的员工档案必须指定本公司岗位。');
          }
          if (Object.prototype.hasOwnProperty.call(row, 'companyId') && row.companyId !== companyId) {
            throw new CompanyAccessError('NOT_FOUND', '记录不存在。', 404);
          }
          const patched = (key === 'department' || key === 'employeeProfile' || key === 'role') && isCreate
            ? { ...row, companyId }
            : row;
          for (const [field, relField, modelName, where] of [
            ['departmentId', 'department', 'department', { companyId }],
            ['parentId', 'parent', 'department', { companyId }],
            ['roleId', 'role', 'role', { companyId }],
            ['teamId', 'team', 'team', { department: { companyId } }],
            ['userId', 'user', 'userAccount', member],
            ['leaderId', 'leader', 'userAccount', member],
            ['headId', 'head', 'userAccount', member],
            ['positionId', 'position', 'jobPosition', { department: { companyId } }],
          ] as const) {
            const directId = patched[field];
            if (directId && !await db[modelName].findFirst({ where: { id: directId, ...where } })) {
              throw new CompanyAccessError('NOT_FOUND', '关联记录不属于当前公司。', 404);
            }
            const relObj = patched[relField];
            if (relObj && typeof relObj === 'object') {
              const relKeys = Object.keys(relObj);
              if (relKeys.some(k => k !== 'connect' && k !== 'disconnect')) {
                throw new CompanyAccessError('COMPANY_DATA_SCOPE_VIOLATION', '不支持嵌套创建或修改关联记录。', 403);
              }
              if (relObj.connect !== undefined) {
                const conn = relObj.connect;
                if (!conn || typeof conn !== 'object' || typeof conn.id !== 'string' || !conn.id.trim() || Object.keys(conn).some(k => k !== 'id')) {
                  throw new CompanyAccessError('COMPANY_DATA_SCOPE_VIOLATION', '关联连接必须仅使用有效主键 id。', 403);
                }
                if (!await db[modelName].findFirst({ where: { id: conn.id, ...where } })) {
                  throw new CompanyAccessError('NOT_FOUND', '关联记录不属于当前公司。', 404);
                }
              }
            }
          }
          return patched;
        };
        if (op === 'upsert') {
          next.create = await validateWriteRow(args.create, true);
          next.update = await validateWriteRow(args.update, false);
        } else if (['create', 'createMany', 'update', 'updateMany'].includes(op)) {
          const isCreate = op === 'create' || op === 'createMany';
          if (Array.isArray(args.data)) {
            const rows = [];
            for (const row of args.data) rows.push(await validateWriteRow(row, isCreate));
            next.data = rows;
          } else {
            next.data = await validateWriteRow(args.data, isCreate);
          }
        }
        if (!['create', 'createMany'].includes(op)) {
          const prevAnd = args.where?.AND;
          const andList = Array.isArray(prevAnd) ? prevAnd : prevAnd ? [prevAnd] : [];
          next.where = { ...args.where, AND: [...andList, scope] };
        }
        if (key === 'userAccount' && args.where?.primaryDeptId !== undefined) {
          delete next.where.primaryDeptId;
          next.where.AND.push({ roles: { some: { departmentId: args.where.primaryDeptId, role: { companyId } } } });
        }
        if (key === 'userAccount' && next.include?.roles) next.include = { ...next.include, roles: { ...next.include.roles, where: { role: { companyId } }, include: { ...next.include.roles.include, department: true } } };
        const result = await fn.call(model, next);
        if (key !== 'userAccount' || !result) return result;
        const needsDeptProjection = !next.select || Boolean(next.select.primaryDeptId || next.select.primaryDepartment);
        if (!needsDeptProjection) return result;
        const rows = Array.isArray(result) ? result : [result];
        const unloaded = [...new Set(rows.filter((row: any) => row && typeof row.id === 'string' && !row.roles).map((row: any) => row.id))];
        const COMPANY_USER_ROLE_CAP = 5000;
        const assignmentsByUser = new Map<string, any[]>();
        let totalAssignments = 0;
        for (let offset = 0; offset < unloaded.length; offset += 200) {
          const chunk = unloaded.slice(offset, offset + 200);
          const remaining = COMPANY_USER_ROLE_CAP - totalAssignments;
          const batch = await db.userRole.findMany({ where: { userId: { in: chunk }, role: { companyId } }, include: { department: true }, orderBy: { id: 'asc' }, take: remaining + 1 });
          if (Array.isArray(batch)) {
            totalAssignments += batch.length;
            if (totalAssignments > COMPANY_USER_ROLE_CAP) {
              throw Object.assign(new Error('公司成员角色投影查询超出上限，请缩小查询范围。'), { code: 'AUTHORIZATION_UNAVAILABLE', status: 503, statusCode: 503 });
            }
            for (const item of batch) {
              const list = assignmentsByUser.get(item.userId) ?? [];
              list.push(item);
              assignmentsByUser.set(item.userId, list);
            }
          }
        }
        const project = (row: any) => { const roles = row.roles ?? assignmentsByUser.get(row.id) ?? []; const department = roles.find((r: any) => r.department?.companyId === companyId)?.department ?? (row.primaryDepartment?.companyId === companyId ? row.primaryDepartment : null); return { ...row, primaryDeptId: department?.id ?? null, ...(row.primaryDepartment !== undefined ? { primaryDepartment: department } : {}) }; };
        return Array.isArray(result) ? result.map(project) : typeof result === 'object' ? project(result) : result;
      };
    } });
  } });
  return wrap(client);
}
