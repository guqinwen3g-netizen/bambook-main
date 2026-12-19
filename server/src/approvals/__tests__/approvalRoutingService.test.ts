import {runWithCompanyContext} from '../../auth/requestCompanyContext';
import { describe, expect, it } from 'vitest';
import {
  createApprovalRoutingService,
  NO_REVIEWER_RESOLVED,
} from '../approvalRoutingService';

/**
 * DR-007 组织归属解析单测（全 mock prisma）：
 *   DR7-A1 正常 DEPT_HEAD
 *   DR7-A5/BASE-39 自申请阻断 → 上级部门主管 → ADMIN 兜底（FALLBACK_SELF_APPLY_SUPERVISOR）
 *   DR7-A4 head 空缺 → 本部门 SALES_MANAGER → ADMIN 兜底（FALLBACK_DEPT_HEAD_VACANT）
 *   无部门 → FALLBACK_ADMIN
 *   全落空 → 抛 NO_REVIEWER_RESOLVED（fail-closed，绝不允许 reviewerId=null）
 *   候选跳过申请人本人；唯一例外=全系统仅剩申请人可用
 *   BASE-39-A2 departmentSnapshotId = 创建时 requester.primaryDeptId（快照语义）
 */

type User = { id: string; status: string; deletedAt: null | number; primaryDeptId: string | null; companyMembers?: Array<{companyId:string;status:string}> };
type Dept = { id: string; status: string; headId: string | null; parentId: string | null; companyId?:string };
type Role = { id: string; name: string; companyId?:string; code?:string; isSystem?:boolean };
type UserRole = { userId: string; roleId: string; departmentId: string | null; createdAt: Date };

function makePrisma(data: {
  users?: User[];
  departments?: Dept[];
  roles?: Role[];
  userRoles?: UserRole[];
}) {
  const users = data.users ?? [];
  const departments = data.departments ?? [];
  const roles = data.roles ?? [];
  const userRoles = data.userRoles ?? [];

  const activeUser = (id: string) =>
    users.find((u) => u.id === id && u.status === 'active' && u.deletedAt === null) ?? null;

  const inCompany = (user: User | null | undefined, where: any) => !where?.companyMembers?.some ||
    !!user?.companyMembers?.some(member => member.companyId === where.companyMembers.some.companyId && member.status === where.companyMembers.some.status);

  const matchUserRole = (row: UserRole, where: any): boolean => {
    if (where.departmentId !== undefined && row.departmentId !== where.departmentId) return false;
    if (where.roleId?.in ? !where.roleId.in.includes(row.roleId) : where.roleId !== undefined && row.roleId !== where.roleId) return false;
    if (typeof where.userId === 'string' && row.userId !== where.userId) return false;
    if (where.userId?.not !== undefined && row.userId === where.userId.not) return false;
    if (where.user) {
      const u = users.find((x) => x.id === row.userId);
      if (!u || u.status !== where.user.status || u.deletedAt !== where.user.deletedAt || !inCompany(u, where.user) || (where.user.id?.in && !where.user.id.in.includes(u.id))) return false;
    }
    if (where.role) {
      const role = roles.find(role => role.id === row.roleId);
      if (!role || role.companyId !== where.role.companyId || (where.role.isSystem !== undefined && role.isSystem !== where.role.isSystem) ||
        (where.role.code?.in && !where.role.code.in.includes(role.code))) return false;
    }
    if (where.department) {
      const dept = departments.find(dept => dept.id === row.departmentId);
      if (!dept || dept.companyId !== where.department.companyId || dept.status !== where.department.status) return false;
    }
    if (where.OR) {
      const ok = where.OR.some((cond: any) => {
        if (cond.roleId?.in) return cond.roleId.in.includes(row.roleId);
        if (cond.role?.name?.contains) {
          const role = roles.find((r) => r.id === row.roleId);
          const needle = String(cond.role.name.contains).toLowerCase();
          return (role?.name ?? '').toLowerCase().includes(needle);
        }
        return false;
      });
      if (!ok) return false;
    }
    return true;
  };

  const prisma: any = {
    userAccount: {
      findFirst: async ({ where }: any) => {
        if (where.id && where.status === 'active' && where.deletedAt === null) {
          const found = activeUser(where.id);
          return !inCompany(found, where) || where.primaryDeptId !== undefined && found?.primaryDeptId !== where.primaryDeptId ? null : found;
        }
        return null;
      },
    },
    department: {
      findUnique: async ({ where }: any) => departments.find((d) => d.id === where.id) ?? null,
    },
    userRole: {
      findMany: async ({ where, take }: any) => {
        const rows = userRoles
          .filter((r) => matchUserRole(r, where))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        return rows.slice(0, take ?? rows.length).map((r) => ({ userId: r.userId, departmentId:r.departmentId }));
      },
    },
  };
  return prisma;
}

const u = (id: string, primaryDeptId: string | null = null, status = 'active'): User => ({
  id, status, deletedAt: null, primaryDeptId,
});
const d = (id: string, headId: string | null = null, parentId: string | null = null, status = 'active'): Dept => ({
  id, status, headId, parentId,
});
const ur = (userId: string, roleId: string, departmentId: string | null = null, createdAt = new Date('2026-01-01')): UserRole => ({
  userId, roleId, departmentId, createdAt,
});

const ADMIN_ROLES: Role[] = [
  { id: 'role-admin', name: '系统管理员' },
  { id: 'role-super-admin', name: '超级管理员' },
];

describe('order main organization authority (D10)',()=>{
 const company='main-company';
 const member=(id:string,dept:string|null='business',status='active'):User=>({...u(id,dept,status),companyMembers:[{companyId:company,status:'active'}]});
 const system=(id:string,code:string):Role=>({id,code,name:'Display name is not authority',companyId:company,isSystem:true});
 const bossRole=system('boss-role','role-super-admin'),managerRole=system('manager-role','role-sales-manager');
 function fixture(headId:string|null='head'){
  const data={users:[member('sales'),member('head'),member('manager-2'),member('boss','office')],departments:[{...d('business',headId,'root'),companyId:company},{...d('office',null,'root'),companyId:company},{...d('root'),companyId:company}],roles:[bossRole,managerRole],userRoles:[ur('head',managerRole.id,'business'),ur('manager-2',managerRole.id,'business'),ur('boss',bossRole.id,'office')]};
  const service=createApprovalRoutingService({prisma:makePrisma(data),companyId:company,eligibleReviewerIds:data.users.map(x=>x.id)});return{data,service};
 }
 it('returns the appointed department head and company leadership, without granting an ordinary requester',async()=>{
  const{service}=fixture();expect(await service.resolveOrderMainReviewers('sales')).toEqual({reviewerIds:['head','boss'],departmentSnapshotId:'business'});
 });
 it('keeps a qualified department requester in the main set while the ordinary independent-review route still goes upward',async()=>{
  const{service}=fixture();expect((await service.resolveOrderMainReviewers('head')).reviewerIds).toEqual(['head','boss']);expect((await service.resolveReviewerByDepartment('head')).reviewerId).toBe('boss');
 });
 it('lets the qualified company leader submit a main order without inventing a higher reviewer',async()=>{
  const{service}=fixture();expect((await service.resolveOrderMainReviewers('boss')).reviewerIds).toEqual(['boss']);
 });
 it('includes every qualified department manager when no appointed head exists, with leadership as backup',async()=>{
  const{service}=fixture(null);expect((await service.resolveOrderMainReviewers('head')).reviewerIds).toEqual(['head','manager-2','boss']);
 });
 it('filters a revoked head out through the server-owned candidate ceiling and uses the existing manager fallback',async()=>{
  const{data}=fixture();const service=createApprovalRoutingService({prisma:makePrisma(data),companyId:company,eligibleReviewerIds:['sales','manager-2','boss']});expect((await service.resolveOrderMainReviewers('sales')).reviewerIds).toEqual(['manager-2','boss']);
 });
 it.each(['disabled','departed','foreign','custom-name'])('does not turn a %s leader into main authority',async(condition)=>{
  const{data}=fixture(null);data.users=data.users.filter(x=>['sales','boss'].includes(x.id));data.userRoles=data.userRoles.filter(x=>x.userId==='boss');
  if(condition==='disabled')data.users.find(x=>x.id==='boss')!.status='disabled';
  if(condition==='departed')data.users.find(x=>x.id==='boss')!.companyMembers![0].status='suspended';
  if(condition==='foreign')data.users.find(x=>x.id==='boss')!.companyMembers![0].companyId='other-company';
  if(condition==='custom-name')data.roles=[{...bossRole,name:'老板',code:'custom-job',isSystem:false}];
  await expect(createApprovalRoutingService({prisma:makePrisma(data),companyId:company,eligibleReviewerIds:['sales','boss']}).resolveOrderMainReviewers('sales')).rejects.toMatchObject({code:NO_REVIEWER_RESOLVED});
 });
 it('does not cross a foreign ancestor and deduplicates a leader appointed at multiple levels',async()=>{
  const{data}=fixture();data.departments.find(x=>x.id==='root')!.headId='head';data.departments.find(x=>x.id==='root')!.parentId='foreign';data.departments.push({...d('foreign','outsider'),companyId:'other-company'});data.users.push({...member('outsider'),companyMembers:[{companyId:'other-company',status:'active'}]});const service=createApprovalRoutingService({prisma:makePrisma(data),companyId:company,eligibleReviewerIds:data.users.map(x=>x.id)});expect((await service.resolveOrderMainReviewers('sales')).reviewerIds).toEqual(['head','boss']);
 });
 it('requires an explicit company context for the new main organization path',async()=>{
  const{data}=fixture();await expect(createApprovalRoutingService({prisma:makePrisma(data),companyId:null}).resolveOrderMainReviewers('sales')).rejects.toMatchObject({code:NO_REVIEWER_RESOLVED});
 });
});

describe('approvalRoutingService: 索赔任意金额总领导路线', () => {
  it('普通部门 head/销售主管不能替代唯一真实 ADMIN 总领导', async () => {
    const prisma = makePrisma({ users: [u('u_sun', 'dept_a'), u('manager', 'dept_a'), u('leader')],
      departments: [d('dept_a', 'manager')], userRoles: [ur('manager', 'role-sales-manager', 'dept_a'), ur('leader', 'role-admin')] });
    expect(await createApprovalRoutingService({ prisma }).resolveClaimLeader('u_sun')).toEqual({ reviewerId: 'leader', route: 'CLAIM_GENERAL_LEADER', departmentSnapshotId: 'dept_a' });
  });

  it('多个 ADMIN 只接受所属部门明确且有效的 ADMIN head', async () => {
    const prisma = makePrisma({ users: [u('u_sun', 'dept_a'), u('leader', 'dept_a'), u('other')],
      departments: [d('dept_a', 'leader')], userRoles: [ur('leader', 'role-admin'), ur('other', 'role-admin')] });
    expect((await createApprovalRoutingService({ prisma }).resolveClaimLeader('u_sun')).reviewerId).toBe('leader');
  });

  it('多个 ADMIN 无明确有效部门 head → 配置冲突，不能任取最早用户', async () => {
    const prisma = makePrisma({ users: [u('u_sun'), u('leader'), u('other')],
      userRoles: [ur('leader', 'role-admin'), ur('other', 'role-admin')] });
    await expect(createApprovalRoutingService({ prisma }).resolveClaimLeader('u_sun')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
  });

  it('Boss 与角色名称不能自动冒充普通索赔总领导路线', async () => {
    const prisma = makePrisma({ users: [u('u_sun'), u('boss'), u('custom')], roles: [{ id: 'CUSTOM', name: 'Admin Owner' }],
      userRoles: [ur('boss', 'role-super-admin'), ur('custom', 'CUSTOM')] });
    await expect(createApprovalRoutingService({ prisma }).resolveClaimLeader('u_sun')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
  });

  it('传入 tx 时只从 tx 当前组织配置解析', async () => {
    const root = makePrisma({ users: [u('u_sun'), u('old')], userRoles: [ur('old', 'role-admin')] });
    const tx = makePrisma({ users: [u('u_sun'), u('current')], userRoles: [ur('current', 'role-admin')] });
    expect((await createApprovalRoutingService({ prisma: root }).resolveClaimLeader('u_sun', tx)).reviewerId).toBe('current');
  });
});

describe('approvalRoutingService: DR7-A1 正常部门主管路径', () => {
  it('部门 head active 且非申请人 → reviewerId=headId, route=DEPT_HEAD, snapshot=部门', async () => {
    const prisma = makePrisma({
      users: [u('u_sun', 'dept_garment'), u('u_li', 'dept_garment')],
      departments: [d('dept_garment', 'u_li')],
    });
    const svc = createApprovalRoutingService({ prisma });
    const res = await svc.resolveReviewerByDepartment('u_sun');
    expect(res).toEqual({
      reviewerId: 'u_li',
      route: 'DEPT_HEAD',
      departmentSnapshotId: 'dept_garment',
    });
  });
});

describe('approvalRoutingService: 自申请阻断（DR7-A5）', () => {
  it('申请人=本部门 head → 上级部门 head，route=FALLBACK_SELF_APPLY_SUPERVISOR', async () => {
    const prisma = makePrisma({
      users: [u('u_li', 'dept_garment'), u('u_wang', 'dept_parent')],
      departments: [
        d('dept_garment', 'u_li', 'dept_parent'),
        d('dept_parent', 'u_wang'),
      ],
    });
    const svc = createApprovalRoutingService({ prisma });
    const res = await svc.resolveReviewerByDepartment('u_li');
    expect(res).toEqual({
      reviewerId: 'u_wang',
      route: 'FALLBACK_SELF_APPLY_SUPERVISOR',
      departmentSnapshotId: 'dept_garment',
    });
  });

  it('上级 head 也是申请人 → 继续向上找到再上一级 head', async () => {
    const prisma = makePrisma({
      users: [u('u_li', 'dept_a'), u('u_boss', 'dept_root')],
      departments: [
        d('dept_a', 'u_li', 'dept_mid'),
        d('dept_mid', 'u_li', 'dept_root'), // 中级部门 head 也是申请人 → 跳过
        d('dept_root', 'u_boss'),
      ],
    });
    const svc = createApprovalRoutingService({ prisma });
    const res = await svc.resolveReviewerByDepartment('u_li');
    expect(res.reviewerId).toBe('u_boss');
    expect(res.route).toBe('FALLBACK_SELF_APPLY_SUPERVISOR');
  });

  it('无上级可解 → ADMIN 兜底，route 仍为 FALLBACK_SELF_APPLY_SUPERVISOR', async () => {
    const prisma = makePrisma({
      users: [u('u_li', 'dept_garment'), u('u_z')],
      departments: [d('dept_garment', 'u_li')], // 无 parent
      roles: ADMIN_ROLES,
      userRoles: [ur('u_z', 'role-admin')],
    });
    const svc = createApprovalRoutingService({ prisma });
    const res = await svc.resolveReviewerByDepartment('u_li');
    expect(res).toEqual({
      reviewerId: 'u_z',
      route: 'FALLBACK_SELF_APPLY_SUPERVISOR',
      departmentSnapshotId: 'dept_garment',
    });
  });
});

describe('approvalRoutingService: head 空缺兜底（DR7-A4）', () => {
  it('headId=null → 本部门 SALES_MANAGER，route=FALLBACK_DEPT_HEAD_VACANT', async () => {
    const prisma = makePrisma({
      users: [u('u_sun', 'dept_garment'), u('u_sm', 'dept_garment')],
      departments: [d('dept_garment', null)],
      userRoles: [ur('u_sm', 'role-sales-manager', 'dept_garment')],
    });
    const svc = createApprovalRoutingService({ prisma });
    const res = await svc.resolveReviewerByDepartment('u_sun');
    expect(res).toEqual({
      reviewerId: 'u_sm',
      route: 'FALLBACK_DEPT_HEAD_VACANT',
      departmentSnapshotId: 'dept_garment',
    });
  });

  it('head 用户已停用 → 视同空缺走 SALES_MANAGER 兜底', async () => {
    const prisma = makePrisma({
      users: [u('u_sun', 'dept_garment'), u('u_li', 'dept_garment', 'disabled'), u('u_sm', 'dept_garment')],
      departments: [d('dept_garment', 'u_li')],
      userRoles: [ur('u_sm', 'role-sales-manager', 'dept_garment')],
    });
    const svc = createApprovalRoutingService({ prisma });
    const res = await svc.resolveReviewerByDepartment('u_sun');
    expect(res.reviewerId).toBe('u_sm');
    expect(res.route).toBe('FALLBACK_DEPT_HEAD_VACANT');
  });

  it('head 空缺 + 本部门无 SM → ADMIN 兜底，route 仍为 FALLBACK_DEPT_HEAD_VACANT', async () => {
    const prisma = makePrisma({
      users: [u('u_sun', 'dept_garment'), u('u_z')],
      departments: [d('dept_garment', null)],
      roles: ADMIN_ROLES,
      userRoles: [ur('u_z', 'role-admin')],
    });
    const svc = createApprovalRoutingService({ prisma });
    const res = await svc.resolveReviewerByDepartment('u_sun');
    expect(res).toEqual({
      reviewerId: 'u_z',
      route: 'FALLBACK_DEPT_HEAD_VACANT',
      departmentSnapshotId: 'dept_garment',
    });
  });
});

describe('approvalRoutingService: 无部门 → FALLBACK_ADMIN', () => {
  it('primaryDeptId=null → ADMIN 兜底，snapshot=DEPT_NONE', async () => {
    const prisma = makePrisma({
      users: [u('u_sun'), u('u_z')],
      roles: ADMIN_ROLES,
      userRoles: [ur('u_z', 'role-admin')],
    });
    const svc = createApprovalRoutingService({ prisma });
    const res = await svc.resolveReviewerByDepartment('u_sun');
    expect(res).toEqual({
      reviewerId: 'u_z',
      route: 'FALLBACK_ADMIN',
      departmentSnapshotId: 'DEPT_NONE',
    });
  });

  it('Role.name 含 admin 的自定义角色不能冒充兜底领导', async () => {
    const prisma = makePrisma({
      users: [u('u_sun'), u('u_custom')],
      roles: [{ id: 'role_custom', name: 'Ops-Admin' }],
      userRoles: [ur('u_custom', 'role_custom')],
    });
    const svc = createApprovalRoutingService({ prisma });
    await expect(svc.resolveReviewerByDepartment('u_sun')).rejects.toMatchObject({ code: NO_REVIEWER_RESOLVED });
  });
});

describe('approvalRoutingService: fail-closed 与候选排除', () => {
  it('全落空（无任何候选）→ 抛 NO_REVIEWER_RESOLVED，绝不返回 null reviewerId', async () => {
    const prisma = makePrisma({
      users: [u('u_sun', 'dept_garment')],
      departments: [d('dept_garment', null)],
    });
    const svc = createApprovalRoutingService({ prisma });
    await expect(svc.resolveReviewerByDepartment('u_sun')).rejects.toMatchObject({
      code: NO_REVIEWER_RESOLVED,
    });
  });

  it('申请人不存在/已停用 → 抛 NO_REVIEWER_RESOLVED', async () => {
    const prisma = makePrisma({ users: [] });
    const svc = createApprovalRoutingService({ prisma });
    await expect(svc.resolveReviewerByDepartment('u_ghost')).rejects.toMatchObject({
      code: NO_REVIEWER_RESOLVED,
    });
  });

  it('ADMIN 候选跳过申请人本人（另有 admin 时选他人）', async () => {
    const prisma = makePrisma({
      users: [u('u_sun'), u('u_z')],
      roles: ADMIN_ROLES,
      userRoles: [
        ur('u_sun', 'role-admin', null, new Date('2026-01-01')), // 申请人更早成为 admin
        ur('u_z', 'role-admin', null, new Date('2026-02-01')),
      ],
    });
    const svc = createApprovalRoutingService({ prisma });
    const res = await svc.resolveReviewerByDepartment('u_sun');
    expect(res.reviewerId).toBe('u_z');
  });

  it('唯一例外：全系统仅剩申请人本人是管理员 → 返回其本人（decide 403 自审守卫兜底）', async () => {
    const prisma = makePrisma({
      users: [u('u_sun')],
      roles: ADMIN_ROLES,
      userRoles: [ur('u_sun', 'role-super-admin')],
    });
    const svc = createApprovalRoutingService({ prisma });
    const res = await svc.resolveReviewerByDepartment('u_sun');
    expect(res.reviewerId).toBe('u_sun');
    expect(res.route).toBe('FALLBACK_ADMIN');
  });

  it('本部门 SALES_MANAGER 候选同样跳过申请人本人', async () => {
    const prisma = makePrisma({
      users: [u('u_sun', 'dept_garment'), u('u_z')],
      departments: [d('dept_garment', null)],
      roles: ADMIN_ROLES,
      userRoles: [
        ur('u_sun', 'role-sales-manager', 'dept_garment'), // 申请人是本部门唯一 SM → 跳过
        ur('u_z', 'role-admin'),
      ],
    });
    const svc = createApprovalRoutingService({ prisma });
    const res = await svc.resolveReviewerByDepartment('u_sun');
    expect(res.reviewerId).toBe('u_z');
    expect(res.route).toBe('FALLBACK_DEPT_HEAD_VACANT');
  });
});

describe('approvalRoutingService: BASE-39-A2 部门快照语义', () => {
  it('departmentSnapshotId 恒等于解析时 requester.primaryDeptId（创建后不受后续调动影响）', async () => {
    const prisma = makePrisma({
      users: [u('u_sun', 'dept_garment'), u('u_li', 'dept_garment')],
      departments: [d('dept_garment', 'u_li')],
    });
    const svc = createApprovalRoutingService({ prisma });
    const before = await svc.resolveReviewerByDepartment('u_sun');
    expect(before.departmentSnapshotId).toBe('dept_garment');
    // 模拟申请人调动到面料部后，快照值来源仍是「当前」primaryDeptId；
    // 已落库的审批单快照在创建时固化（createOnce），由 approvalCreateService 写入保证
  });
});

describe('company approval routing',()=>{
 const member=(id:string,companyId='company-a',status='active'):User=>({...u(id),companyMembers:[{companyId,status}]});
 const role=(companyId:string,code='role-admin',id=`${code}@${companyId}`):Role=>({id,name:'显示名不决定审批权',code,companyId,isSystem:true});
 it('resolves the current company system role by code rather than a global role ID',async()=>{
  const admin=role('company-a'),other=role('company-b');
  const prisma=makePrisma({users:[member('requester'),member('leader'),member('outsider','company-b')],roles:[admin,other],userRoles:[ur('leader',admin.id),ur('outsider',other.id)]});
  expect((await createApprovalRoutingService({prisma,companyId:'company-a'} as any).resolveClaimLeader('requester')).reviewerId).toBe('leader');
  expect((await createApprovalRoutingService({prisma,companyId:'company-a'} as any).resolveReviewerByDepartment('requester')).reviewerId).toBe('leader');
 });
 it('never falls back to a foreign legacy administrator or suspended company member',async()=>{
  const admin=role('company-a');
  const prisma=makePrisma({users:[member('requester'),member('inactive','company-a','suspended'),member('foreign','company-b')],roles:[admin,{id:'role-admin',name:'历史管理员'}],userRoles:[ur('inactive',admin.id),ur('foreign','role-admin')]});
  await expect(createApprovalRoutingService({prisma,companyId:'company-a'} as any).resolveClaimLeader('requester')).rejects.toMatchObject({code:NO_REVIEWER_RESOLVED});
  await expect(createApprovalRoutingService({prisma,companyId:'company-a'} as any).resolveReviewerByDepartment('requester')).rejects.toMatchObject({code:NO_REVIEWER_RESOLVED});
 });
 it('does not promote a company boss or custom role name to the claim general leader',async()=>{
  const boss=role('company-a','role-super-admin'),custom={...role('company-a','role-admin','custom'),isSystem:false};
  const prisma=makePrisma({users:[member('requester'),member('boss'),member('custom')],roles:[boss,custom],userRoles:[ur('boss',boss.id),ur('custom',custom.id)]});
  await expect(createApprovalRoutingService({prisma,companyId:'company-a'} as any).resolveClaimLeader('requester')).rejects.toMatchObject({code:NO_REVIEWER_RESOLVED});
 });
 it('uses the unique department in the current company and never its foreign parent or head',async()=>{
  const admin=role('company-a'),sales=role('company-a','role-sales'),manager=role('company-a','role-sales-manager');
  const requester={...member('requester'),primaryDeptId:'foreign'},lead=member('leader'),head=member('head'),foreign=member('foreign-head','company-b');
  const prisma=makePrisma({users:[requester,lead,head,foreign],departments:[{...d('foreign','foreign-head'),companyId:'company-b'},{...d('current','head','foreign'),companyId:'company-a'}],roles:[admin,sales,manager],userRoles:[ur('requester',sales.id,'current'),ur('leader',admin.id),ur('head',manager.id,'current')]});
  expect(await createApprovalRoutingService({prisma,companyId:'company-a'} as any).resolveReviewerByDepartment('requester')).toMatchObject({reviewerId:'head',departmentSnapshotId:'current'});
 });
 it('keeps company scope when resolving with a transaction client and rejects an inactive requester membership',async()=>{
  const current=role('company-a'),prisma=makePrisma({users:[member('requester'),member('current')],roles:[current],userRoles:[ur('current',current.id)]});
  const root=makePrisma({users:[u('requester'),u('old')],userRoles:[ur('old','role-admin')]});
  expect((await createApprovalRoutingService({prisma:root,companyId:'company-a'} as any).resolveClaimLeader('requester',prisma)).reviewerId).toBe('current');
  await expect(createApprovalRoutingService({prisma,companyId:'company-b'} as any).resolveClaimLeader('requester')).rejects.toMatchObject({code:NO_REVIEWER_RESOLVED});
 });
});

it.each(['foreign-head','foreign-parent'])('never follows a %s outside the current company',async(branch)=>{
 const active=(id:string,companyId='company-a'):User=>({...u(id,'current'),companyMembers:[{companyId,status:'active'}]});
 const admin:Role={id:'admin-a',name:'负责人',companyId:'company-a',code:'role-admin',isSystem:true};
 const requester=active('requester'),leader={...active('leader'),primaryDeptId:null};
 const prisma=makePrisma({users:[requester,leader,active('foreign','company-b')],roles:[admin],departments:[{...d('current',branch==='foreign-head'?'foreign':'requester','other'),companyId:'company-a'},{...d('other','foreign'),companyId:'company-b'}],userRoles:[ur('leader',admin.id)]});
 expect((await createApprovalRoutingService({prisma,companyId:'company-a'}).resolveReviewerByDepartment('requester')).reviewerId).toBe('leader');
});

it('limits company leader candidates to the authoritative business access set, including an empty set',async()=>{
 const users=['requester','current','other-work'].map(id=>({...u(id),companyMembers:[{companyId:'company-a',status:'active'}]}));
 const admin:Role={id:'tenant-admin',name:'负责人',companyId:'company-a',code:'role-admin',isSystem:true};
 const prisma=makePrisma({users,roles:[admin],userRoles:[ur('current',admin.id),ur('other-work',admin.id)]});
 expect((await createApprovalRoutingService({prisma,companyId:'company-a',eligibleReviewerIds:['requester','current']} as any).resolveClaimLeader('requester')).reviewerId).toBe('current');
 await expect(createApprovalRoutingService({prisma,companyId:'company-a',eligibleReviewerIds:[]} as any).resolveClaimLeader('requester')).rejects.toMatchObject({code:NO_REVIEWER_RESOLVED});
});

it('does not bypass business access through a same-company ADMIN department head',async()=>{
 const active=(id:string,dept:string|null=null):User=>({...u(id,dept),companyMembers:[{companyId:'company-a',status:'active'}]});
 const admin:Role={id:'admin-a',name:'负责人',companyId:'company-a',code:'role-admin',isSystem:true};
 const prisma=makePrisma({users:[active('requester','dept'),active('inaccessible-head','dept'),active('current')],roles:[admin],departments:[{...d('dept','inaccessible-head'),companyId:'company-a'}],userRoles:[ur('inaccessible-head',admin.id),ur('current',admin.id)]});
 expect((await createApprovalRoutingService({prisma,companyId:'company-a',eligibleReviewerIds:['requester','current']}).resolveClaimLeader('requester')).reviewerId).toBe('current');
});

it('binds an implicit request company at operation time without sharing it between concurrent requests',async()=>{
 const member=(id:string,companyId:string):User=>({...u(id),companyMembers:[{companyId,status:'active'}]});
 const roles=['a','b'].map(companyId=>({id:`admin-${companyId}`,companyId,code:'role-admin',isSystem:true,name:'负责人'}));
 const prisma=makePrisma({users:[member('requester-a','a'),member('leader-a','a'),member('requester-b','b'),member('leader-b','b')],roles,userRoles:[ur('leader-a','admin-a'),ur('leader-b','admin-b')]});
 const service=createApprovalRoutingService({prisma});
 const results=await Promise.all(['a','b'].map(companyId=>runWithCompanyContext(companyId,()=>service.resolveClaimLeader(`requester-${companyId}`))));
 expect(results.map(row=>row.reviewerId)).toEqual(['leader-a','leader-b']);
 expect((await runWithCompanyContext('b',()=>createApprovalRoutingService({prisma,companyId:'a'}).resolveClaimLeader('requester-a'))).reviewerId).toBe('leader-a');
});

it.each(['active','inactive'])('prefers the current company job department over a stale %s global primary department',async status=>{
 const active=(id:string,dept:string|null=null):User=>({...u(id,dept),companyMembers:[{companyId:'company-a',status:'active'}]});
 const sales:Role={id:'sales-a',companyId:'company-a',code:'role-sales',isSystem:true,name:'业务员'},manager:Role={id:'manager-a',companyId:'company-a',code:'role-sales-manager',isSystem:true,name:'主管'},admin:Role={id:'admin-a',companyId:'company-a',code:'role-super-admin',isSystem:true,name:'总经理'};
 const prisma=makePrisma({users:[active('requester','old'),active('old-head','old'),active('head','current'),active('boss')],roles:[sales,manager,admin],departments:[{...d('old','old-head'),companyId:'company-a',status},{...d('current','head'),companyId:'company-a'}],userRoles:[ur('requester',sales.id,'current'),ur('head',manager.id,'current'),ur('old-head',manager.id,'old'),ur('boss',admin.id)]});
 const routing=createApprovalRoutingService({prisma,companyId:'company-a'});
 expect(await routing.resolveOrderMainReviewers('requester')).toEqual({reviewerIds:['head','boss'],departmentSnapshotId:'current'});
 expect((await routing.resolveReviewerByDepartment('requester')).reviewerId).toBe('head');
 expect(await routing.resolveRequesterDepartmentSnapshot('requester')).toEqual({departmentSnapshotId:'current'});
});
it('resolves a validated submitted department without reopening an ended requester, within the current company and candidate ceiling',async()=>{
 const member=(id:string):User=>({...u(id),companyMembers:[{companyId:'company-a',status:'active'}]}),admin:Role={id:'admin-a',companyId:'company-a',code:'role-super-admin',isSystem:true,name:'总经理'};
 const prisma=makePrisma({users:[member('head'),member('boss')],roles:[admin],departments:[{...d('original','head'),companyId:'company-a'},{...d('foreign','head'),companyId:'company-b'}],userRoles:[ur('boss',admin.id)]});
 const service=createApprovalRoutingService({prisma,companyId:'company-a',eligibleReviewerIds:['head','boss']});expect(await service.resolveSubmittedOrderMainReviewers('original')).toEqual({reviewerIds:['head','boss'],departmentSnapshotId:'original'});await expect(service.resolveSubmittedOrderMainReviewers('foreign')).rejects.toThrow('提交部门不可核验');
 await expect(createApprovalRoutingService({prisma,companyId:'company-a',eligibleReviewerIds:[]}).resolveSubmittedOrderMainReviewers('original')).rejects.toMatchObject({code:NO_REVIEWER_RESOLVED});
});
it('rejects multiple current company job departments even when the global primary department names one of them',async()=>{
 const member=(id:string,dept:string|null):User=>({...u(id,dept),companyMembers:[{companyId:'company-a',status:'active'}]}),sales:Role={id:'sales-a',companyId:'company-a',code:'role-sales',isSystem:true,name:'业务员'},second:Role={...sales,id:'second-job',isSystem:false};
 const prisma=makePrisma({users:[member('requester','one'),member('head-one','one'),member('head-two','two')],roles:[sales,second],departments:[{...d('one','head-one'),companyId:'company-a'},{...d('two','head-two'),companyId:'company-a'}],userRoles:[ur('requester',sales.id,'one'),ur('requester',second.id,'two')]});
 await expect(createApprovalRoutingService({prisma,companyId:'company-a'}).resolveOrderMainReviewers('requester')).rejects.toThrow('部门归属不唯一');
});

it('stops resolveUpstreamHead immediately when dirty department parents form a cycle', async () => {
  const basePrisma = makePrisma({
    users: [u('u_li', 'dept_a'), u('u_admin')],
    departments: [
      d('dept_a', 'u_li', 'dept_b'),
      d('dept_b', 'u_li', 'dept_a'), // 成环
    ],
    roles: ADMIN_ROLES,
    userRoles: [ur('u_admin', 'role-admin')],
  });
  let deptLookups = 0;
  const origFindUnique = basePrisma.department.findUnique;
  basePrisma.department.findUnique = async (args: any) => {
    deptLookups++;
    return origFindUnique(args);
  };
  const svc = createApprovalRoutingService({ prisma: basePrisma });
  const res = await svc.resolveReviewerByDepartment('u_li');
  expect(res).toEqual({
    reviewerId: 'u_admin',
    route: 'FALLBACK_SELF_APPLY_SUPERVISOR',
    departmentSnapshotId: 'dept_a',
  });
  // requesterSource 查 dept_a (1 次) + resolveUpstreamHead 查 dept_b、dept_a 各 1 次（成环即停，远小于 8 层重复查库）
  expect(deptLookups).toBe(3);
});

it('reads requesterSource only once during resolveReviewerChainByDepartment while preserving chain order', async () => {
  const basePrisma = makePrisma({
    users: [u('u_sales', 'dept_child'), u('u_head', 'dept_child'), u('u_vp', 'dept_root'), u('u_admin')],
    departments: [
      d('dept_child', 'u_head', 'dept_root'),
      d('dept_root', 'u_vp'),
    ],
    roles: ADMIN_ROLES,
    userRoles: [ur('u_admin', 'role-admin')],
  });
  let requesterLookups = 0;
  const origFindFirst = basePrisma.userAccount.findFirst;
  basePrisma.userAccount.findFirst = async (args: any) => {
    if (args?.where?.id === 'u_sales') requesterLookups++;
    return origFindFirst(args);
  };
  const svc = createApprovalRoutingService({ prisma: basePrisma });
  const chain = await svc.resolveReviewerChainByDepartment('u_sales');
  expect(requesterLookups).toBe(1);
  expect(chain).toEqual({
    reviewerId: 'u_head',
    route: 'DEPT_HEAD',
    departmentSnapshotId: 'dept_child',
    reviewerIds: ['u_head', 'u_vp', 'u_admin'],
  });
});

it('does not fetch an extra unused parent department when resolveReviewerChainByDepartment reaches MAX_UPSTREAM_DEPTH', async () => {
  // 构造 9 层部门链：dept_0 -> dept_1 -> ... -> dept_8（MAX_UPSTREAM_DEPTH = 8）
  const users = [
    u('u_sales', 'dept_0'),
    ...Array.from({ length: 9 }, (_, i) => u(`u_head_${i}`, `dept_${i}`)),
    u('u_admin'),
  ];
  const departments = Array.from({ length: 9 }, (_, i) =>
    d(`dept_${i}`, `u_head_${i}`, i < 8 ? `dept_${i + 1}` : null),
  );
  const basePrisma = makePrisma({
    users,
    departments,
    roles: ADMIN_ROLES,
    userRoles: [ur('u_admin', 'role-admin')],
  });
  const queriedDeptIds: string[] = [];
  const origFindUnique = basePrisma.department.findUnique;
  basePrisma.department.findUnique = async (args: any) => {
    if (args?.where?.id) queriedDeptIds.push(args.where.id);
    return origFindUnique(args);
  };

  const svc = createApprovalRoutingService({ prisma: basePrisma });
  const chain = await svc.resolveReviewerChainByDepartment('u_sales');

  expect(queriedDeptIds).not.toContain('dept_8');
  expect(chain).toEqual({
    reviewerId: 'u_head_0',
    route: 'DEPT_HEAD',
    departmentSnapshotId: 'dept_0',
    reviewerIds: [
      'u_head_0',
      'u_head_1',
      'u_head_2',
      'u_head_3',
      'u_head_4',
      'u_head_5',
      'u_head_6',
      'u_head_7',
      'u_admin',
    ],
  });
  // requesterSource 查 dept_0 (1 次) + resolveReviewerChainByDepartment 向上只查 dept_1..dept_7 (7 次)，不查 dept_8
  expect(queriedDeptIds).toEqual([
    'dept_0',
    'dept_1',
    'dept_2',
    'dept_3',
    'dept_4',
    'dept_5',
    'dept_6',
    'dept_7',
  ]);
});
