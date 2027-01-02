import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createOrganizationDepartment, retireOrganizationDepartment, updateOrganizationDepartment } from '../organizationService';
import { createHRRouter } from '../route';
import { runWithCompanyContext } from '../../auth/requestCompanyContext';
function database() {
  const tx = {
    department: { findUnique: vi.fn().mockResolvedValue({ id: 'department', parentId: 'company', status: 'active' }), findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockImplementation(async ({ data }) => data) },
    team: { findUnique: vi.fn().mockResolvedValue({ id: 'team', departmentId: 'department', status: 'active', deletedAt: null }) },
    userAccount: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockImplementation(async ({ data }) => data) },
    employeeProfile: { create: vi.fn().mockResolvedValue({}) }, teamMember: { create: vi.fn().mockResolvedValue({}) },
  };
  return { tx, prisma: { $transaction: vi.fn(async (fn: any) => fn(tx)) } as any };
}
const person = { displayName: 'New Person', departmentId: 'department', teamId: 'team', hireDate: '2026-10-08' };
describe('organization operations', () => {
  it('rejects second company/root creation', async () => {
    const { prisma } = database();
    await expect(createOrganizationDepartment(prisma, { name: 'Second company' })).rejects.toThrow('仅支持一个公司');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('creates department under company', async () => {
    const { prisma, tx } = database();
    tx.department.findUnique.mockResolvedValue({ id: 'company', parentId: null, status: 'active' });
    expect((await createOrganizationDepartment(prisma, { name: 'Marketing', parentId: 'company' })).parentId).toBe('company');
  });
  it('rejects department beneath noncompany', async () => {
    const { prisma, tx } = database();
    await expect(createOrganizationDepartment(prisma, { name: 'Invalid', parentId: 'department' })).rejects.toThrow('公司节点');
    expect(tx.department.create).not.toHaveBeenCalled();
  });
  it('rejects HR account creation without writing identity', async () => {
    const app = express(); app.use(express.json()); app.use('/hr', createHRRouter({ prisma: {} as any, requireAuth: false }));
    expect((await request(app).post('/hr/personnel').send(person)).status).toBe(410);
  });
  for (const path of ['/projects', '/projects/old', '/assignments', '/assignments/old']) {
    it(`retires ${path}`, async () => {
      const app = express(); app.use('/hr', createHRRouter({ prisma: {} as any, requireAuth: false }));
      expect((await request(app).get(`/hr${path}`)).status).toBe(410);
    });
  }
});

function headDatabase(){
 const current={id:'department',name:'面料部',companyId:'company-a',parentId:'company-root',headId:null as string|null,status:'active',metadata:{businessAttributes:['fabric_business']},updatedAt:new Date('2026-11-15T00:00:00.000Z')};
 const tx={department:{findUnique:vi.fn(async({where}:any)=>where.id==='company-root'?{...current,id:'company-root',parentId:null}:current),findUniqueOrThrow:vi.fn(async()=>current),findFirst:vi.fn(async()=>null),create:vi.fn(async({data}:any)=>data),update:vi.fn(async({data}:any)=>Object.assign(current,data)),updateMany:vi.fn(async({where,data}:any)=>{if(Object.prototype.hasOwnProperty.call(where,'headId')&&where.headId!==current.headId||where.updatedAt&&where.updatedAt.getTime()!==current.updatedAt.getTime())return{count:0};Object.assign(current,data);return{count:1};})},userAccount:{count:vi.fn(async()=>1)},employeeProfile:{findMany:vi.fn(async()=>[] as Array<{employmentStatus:string}>)} };
 const prisma={$transaction:vi.fn(async(work:any)=>work(tx)),department:tx.department} as any;
 const assign=(input:Parameters<typeof updateOrganizationDepartment>[2],allowed=true)=>runWithCompanyContext('company-a',()=>updateOrganizationDepartment(prisma,current.id,{expectedUpdatedAt:current.updatedAt.toISOString(),...input},{canAssignHead:allowed}));return{current,tx,prisma,assign};
}
describe('department head appointments',()=>{
 it('requires account and role administration even when HR editing is allowed',async()=>{
  const{assign,prisma}=headDatabase();await expect(assign({headId:'head',expectedHeadId:null},false)).rejects.toMatchObject({status:403});expect(prisma.$transaction).not.toHaveBeenCalled();
 });
 it('does not allow an unauthenticated HR route to appoint a head when ordinary route auth is disabled',async()=>{
  const{prisma,tx}=headDatabase(),app=express();app.use(express.json());app.use('/hr',createHRRouter({prisma,requireAuth:false}));
  expect((await request(app).patch('/hr/departments/department').send({headId:'head',expectedHeadId:null})).status).toBe(403);expect(tx.department.updateMany).not.toHaveBeenCalled();expect(tx.department.update).not.toHaveBeenCalled();
 });
 it('checks an active current-company account and keeps appointments independent of its primary department',async()=>{
  const{assign,tx,current}=headDatabase();await assign({headId:'head',expectedHeadId:null});expect(current.headId).toBe('head');
  expect(tx.userAccount.count).toHaveBeenCalledWith({where:{id:'head',status:'active',deletedAt:null,companyMembers:{some:{companyId:'company-a',status:'active'}}}});
  expect(tx.employeeProfile.findMany).toHaveBeenCalledWith({where:{companyId:'company-a',userId:'head',deletedAt:null},select:{employmentStatus:true},orderBy:{id:'asc'},take:51});
 });
 it('rejects an account excluded by active status, deletion or current-company membership',async()=>{
  const{assign,tx,current}=headDatabase();tx.userAccount.count.mockResolvedValue(0);await expect(assign({headId:'unavailable',expectedHeadId:null})).rejects.toThrow('本公司在职');expect(current.headId).toBeNull();expect(tx.department.updateMany).not.toHaveBeenCalled();
 });
 it.each(['Suspended','Resigned','Terminated'])('rejects a head whose current company employment is %s',async employmentStatus=>{
  const{assign,tx}=headDatabase();tx.employeeProfile.findMany.mockResolvedValue([{employmentStatus}]);await expect(assign({headId:'head',expectedHeadId:null})).rejects.toThrow('本公司在职');expect(tx.department.updateMany).not.toHaveBeenCalled();
 });
 it('accepts an active company employment alongside an ended appointment',async()=>{
  const{assign,tx,current}=headDatabase();tx.employeeProfile.findMany.mockResolvedValue([{employmentStatus:'Resigned'},{employmentStatus:'Regular'}]);await assign({headId:'head',expectedHeadId:null});expect(current.headId).toBe('head');
 });
 it('preserves the current head when a normal HR edit omits head fields',async()=>{
  const{assign,current,tx}=headDatabase();current.headId='head';await assign({name:'新部门名'},false);expect(current.headId).toBe('head');expect(current.name).toBe('新部门名');expect(tx.userAccount.count).not.toHaveBeenCalled();
 });
 it('clears an appointment explicitly without deleting any account or employment',async()=>{
  const{assign,current,tx}=headDatabase();current.headId='head';await assign({headId:null,expectedHeadId:'head'});expect(current.headId).toBeNull();expect(tx.userAccount.count).not.toHaveBeenCalled();expect(tx.employeeProfile.findMany).not.toHaveBeenCalled();
 });
 it('rejects an outdated or missing appointment snapshot before writing any field',async()=>{
  const{assign,current,tx}=headDatabase();current.headId='newer-head';await expect(assign({name:'stale name',headId:'old-editor-head',expectedHeadId:null})).rejects.toMatchObject({status:409});await expect(assign({headId:null})).rejects.toMatchObject({status:409});expect(current.name).toBe('面料部');expect(tx.department.updateMany).not.toHaveBeenCalled();
 });
 it('uses a database compare-and-set so a concurrent appointment cannot be overwritten after validation',async()=>{
  const{assign,tx}=headDatabase();tx.department.updateMany.mockResolvedValue({count:0});await expect(assign({headId:'head',expectedHeadId:null})).rejects.toMatchObject({status:409});expect(tx.department.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({id:'department',headId:null,status:'active',updatedAt:expect.any(Date)})}));expect(tx.department.update).not.toHaveBeenCalled();
 });
 it('requires the selected department to belong to the request company',async()=>{
  const{assign,current,tx}=headDatabase();current.companyId='other-company';await expect(assign({headId:'head',expectedHeadId:null})).rejects.toMatchObject({status:404});expect(tx.userAccount.count).not.toHaveBeenCalled();expect(tx.department.updateMany).not.toHaveBeenCalled();
 });
 it('does not accept a head appointment without an explicit company context',async()=>{
  const{prisma,tx}=headDatabase();await expect(updateOrganizationDepartment(prisma,'department',{headId:'head',expectedHeadId:null},{canAssignHead:true})).rejects.toMatchObject({status:404});expect(tx.department.updateMany).not.toHaveBeenCalled();
 });
 it('validates a new department head before creating the department',async()=>{
  const{prisma,tx}=headDatabase();tx.userAccount.count.mockResolvedValue(0);await expect(runWithCompanyContext('company-a',()=>createOrganizationDepartment(prisma,{name:'新部门',parentId:'company-root',headId:'unavailable'},{canAssignHead:true}))).rejects.toThrow('本公司在职');expect(tx.department.create).not.toHaveBeenCalled();
 });
 it('creates the department with its validated head in the same transaction',async()=>{
  const{prisma,tx}=headDatabase();const d=await runWithCompanyContext('company-a',()=>createOrganizationDepartment(prisma,{name:'新部门',parentId:'company-root',headId:'head'},{canAssignHead:true}));expect(d.headId).toBe('head');expect(tx.department.create).toHaveBeenCalledTimes(1);
 });
 it('rejects a name-only stale editor instead of restoring its old business attributes',async()=>{
  const{assign,current}=headDatabase(),original=current.updatedAt.toISOString();await assign({businessAttributes:['fabric_business','marketing']},false);const latest=structuredClone(current);await expect(assign({name:'旧表单名称',businessAttributes:['fabric_business'],expectedUpdatedAt:original},false)).rejects.toMatchObject({status:409});expect(current).toEqual(latest);
 });
 it('requires a usable department version even for ordinary HR edits',async()=>{
  const{prisma,tx}=headDatabase();for(const expectedUpdatedAt of[undefined,'invalid'])await expect(updateOrganizationDepartment(prisma,'department',{name:'新部门名',expectedUpdatedAt})).rejects.toMatchObject({status:409});expect(tx.department.updateMany).not.toHaveBeenCalled();
 });
  it('advances the version for separate edits even if the wall clock has not advanced a millisecond',async()=>{
   const{assign,current}=headDatabase(),clock=vi.spyOn(Date,'now').mockReturnValue(current.updatedAt.getTime()),initial=current.updatedAt.getTime();try{await assign({name:'第一次'},false);expect(current.updatedAt.getTime()).toBeGreaterThan(initial);const first=current.updatedAt.getTime();await assign({name:'第二次'},false);expect(current.updatedAt.getTime()).toBeGreaterThan(first);}finally{clock.mockRestore();}
  });
 });

describe('department tenant isolation and atomic retire (B1)', () => {
  function tenantDb() {
    const rootB = { id: 'root-b', name: '他司', companyId: 'company-b', parentId: null, headId: null, status: 'active', metadata: {}, updatedAt: new Date('2026-11-15T00:00:00.000Z') };
    const deptA = { id: 'dept-a', name: '本司部', companyId: 'company-a', parentId: 'root-a', headId: null, status: 'active', metadata: {}, updatedAt: new Date('2026-11-15T00:00:00.000Z') };
    const targetA = { id: 'target-a', name: '承接部', companyId: 'company-a', parentId: 'root-a', headId: null, status: 'active', metadata: {}, updatedAt: new Date('2026-11-15T00:00:00.000Z') };
    const deptB = { id: 'dept-b', name: '他司部', companyId: 'company-b', parentId: 'root-b', headId: null, status: 'active', metadata: {}, updatedAt: new Date('2026-11-15T00:00:00.000Z') };
    const rows = new Map<string, any>([[rootB.id, rootB], [deptA.id, deptA], [targetA.id, targetA], [deptB.id, deptB]]);
    const tx = {
      department: {
        findUnique: vi.fn(async ({ where }: any) => rows.get(where.id) ?? null),
        findUniqueOrThrow: vi.fn(async ({ where }: any) => rows.get(where.id)),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: any) => data),
        update: vi.fn(async () => { throw new Error('should use updateMany'); }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          const row = rows.get(where.id);
          if (!row || row.status !== where.status || (where.companyId && row.companyId !== where.companyId)) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        }),
      },
      team: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
      userAccount: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
      userRole: { findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })) },
      jobPosition: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
    };
    const prisma = { $transaction: vi.fn(async (work: any) => work(tx)) } as any;
    return { prisma, tx, deptA, deptB };
  }

  it('rejects cross-tenant create/update without headId and cross-tenant empty department retire with 404', async () => {
    const { prisma, tx, deptB } = tenantDb();
    await expect(runWithCompanyContext('company-a', () => createOrganizationDepartment(prisma, { name: '侵入', parentId: 'root-b' }))).rejects.toMatchObject({ status: 404 });
    await expect(runWithCompanyContext('company-a', () => updateOrganizationDepartment(prisma, 'dept-b', { name: '篡改', expectedUpdatedAt: deptB.updatedAt.toISOString() }))).rejects.toMatchObject({ status: 404 });
    await expect(runWithCompanyContext('company-a', () => retireOrganizationDepartment(prisma, 'dept-b', {}))).rejects.toMatchObject({ status: 404 });
    expect(tx.department.create).not.toHaveBeenCalled();
    expect(tx.department.updateMany).not.toHaveBeenCalled();
    expect(tx.department.update).not.toHaveBeenCalled();
  });

  it('rejects explicit null company context for create/update/retire even without headId', async () => {
    const { prisma, tx, deptA } = tenantDb();
    await expect(runWithCompanyContext(null, () => createOrganizationDepartment(prisma, { name: '无公司', parentId: 'root-a' }))).rejects.toMatchObject({ status: 404 });
    await expect(runWithCompanyContext(null, () => updateOrganizationDepartment(prisma, 'dept-a', { name: '无公司', expectedUpdatedAt: deptA.updatedAt.toISOString() }))).rejects.toMatchObject({ status: 404 });
    await expect(runWithCompanyContext(null, () => retireOrganizationDepartment(prisma, 'dept-a', {}))).rejects.toMatchObject({ status: 404 });
    expect(tx.department.findUnique).not.toHaveBeenCalled();
  });

  it('scopes populated retire updates by companyId and rejects concurrent retire TOCTOU with 409', async () => {
    const { prisma, tx } = tenantDb();
    tx.team.count.mockResolvedValue(1);
    tx.jobPosition.count.mockResolvedValue(1);
    const retired = await runWithCompanyContext('company-a', () => retireOrganizationDepartment(prisma, 'dept-a', { targetDepartmentId: 'target-a' }));
    expect(retired.retired).toBe(true);
    expect(tx.team.updateMany).toHaveBeenCalledWith({ where: { departmentId: 'dept-a', deletedAt: null, department: { companyId: 'company-a' } }, data: { departmentId: 'target-a' } });
    expect(tx.jobPosition.updateMany).toHaveBeenCalledWith({ where: { departmentId: 'dept-a', deletedAt: null, department: { companyId: 'company-a' } }, data: { departmentId: 'target-a' } });
    expect(tx.department.updateMany).toHaveBeenCalledWith({ where: { id: 'dept-a', status: 'active', companyId: 'company-a' }, data: { status: 'inactive', headId: null } });

    // 并发第二次裁撤（status 已非 active -> count === 0）
    const concurrentDb = tenantDb();
    concurrentDb.tx.department.updateMany.mockResolvedValue({ count: 0 });
    await expect(runWithCompanyContext('company-a', () => retireOrganizationDepartment(concurrentDb.prisma, 'dept-a', {}))).rejects.toMatchObject({ status: 409 });
  });

  it('locks source and target in sorted order before moving children, rejects concurrent target deactivation and cross-tenant target', async () => {
    // 1) 非空部门并发裁撤时源部门已被置 inactive -> 409 且不迁移子表
    const srcRace = tenantDb();
    srcRace.tx.team.count.mockResolvedValue(1);
    srcRace.tx.department.updateMany.mockImplementation(async ({ where }: any) => (where.id === 'dept-a' ? { count: 0 } : { count: 1 }));
    await expect(runWithCompanyContext('company-a', () => retireOrganizationDepartment(srcRace.prisma, 'dept-a', { targetDepartmentId: 'target-a' }))).rejects.toMatchObject({ status: 409 });
    expect(srcRace.tx.team.updateMany).not.toHaveBeenCalled();

    // 2) 承接部门 target 并发变为 inactive -> 409 且不迁移子表
    const targetRace = tenantDb();
    targetRace.tx.team.count.mockResolvedValue(1);
    targetRace.tx.department.updateMany.mockImplementation(async ({ where }: any) => (where.id === 'target-a' ? { count: 0 } : { count: 1 }));
    await expect(runWithCompanyContext('company-a', () => retireOrganizationDepartment(targetRace.prisma, 'dept-a', { targetDepartmentId: 'target-a' }))).rejects.toMatchObject({ status: 409 });
    expect(targetRace.tx.team.updateMany).not.toHaveBeenCalled();

    // 3) 跨租户 targetDepartmentId 被拒（含显式公司上下文与无上下文）
    const crossTenant = tenantDb();
    crossTenant.tx.team.count.mockResolvedValue(1);
    await expect(runWithCompanyContext('company-a', () => retireOrganizationDepartment(crossTenant.prisma, 'dept-a', { targetDepartmentId: 'dept-b' }))).rejects.toMatchObject({ status: 409 });
    await expect(retireOrganizationDepartment(crossTenant.prisma, 'dept-a', { targetDepartmentId: 'dept-b' })).rejects.toMatchObject({ status: 409 });
    expect(crossTenant.tx.team.updateMany).not.toHaveBeenCalled();
    expect(crossTenant.tx.department.updateMany).not.toHaveBeenCalled();

    // 4) 确定性字典序加锁（'dept-a' < 'target-a'）且迁移子表在锁之后执行
    const orderDb = tenantDb();
    const callOrder: string[] = [];
    orderDb.tx.team.count.mockResolvedValue(1);
    orderDb.tx.department.updateMany.mockImplementation(async ({ where }: any) => {
      callOrder.push(`dept:${where.id}`);
      return { count: 1 };
    });
    orderDb.tx.team.updateMany.mockImplementation(async () => {
      callOrder.push('team:move');
      return { count: 1 };
    });
    await runWithCompanyContext('company-a', () => retireOrganizationDepartment(orderDb.prisma, 'target-a', { targetDepartmentId: 'dept-a' }));
    expect(callOrder).toEqual(['dept:dept-a', 'dept:target-a', 'team:move']);
  });

  it('re-checks resource counts after locking an empty department and rolls back with 409 if resources appeared concurrently', async () => {
    const raceDb = tenantDb();
    let teamCalls = 0;
    raceDb.tx.team.count.mockImplementation(async () => (++teamCalls === 1 ? 0 : 1));
    await expect(runWithCompanyContext('company-a', () => retireOrganizationDepartment(raceDb.prisma, 'dept-a', {}))).rejects.toMatchObject({ status: 409 });
    expect(raceDb.tx.department.updateMany).toHaveBeenCalledTimes(1);
    expect(raceDb.tx.team.count).toHaveBeenCalledTimes(2);
  });

  it('W142 Pack C: enforces optional expectedUpdatedAt on retireOrganizationDepartment with strict ISO validation and conflict distinction', async () => {
    const ts = new Date('2026-11-15T00:00:00.000Z');
    const staleTs = '2026-11-14T00:00:00.000Z';

    // Invalid types, empty/null, missing tz, and V8 calendar rollovers -> 400 INVALID_INPUT with zero tx
    for (const bad of [null, '', 123, {}, [], 'invalid', '2026-02-31T00:00:00.000Z', '2026-02-29T00:00:00Z', '2026-11-15T00:00:00', '2026-11-15T25:00:00Z', '2026-11-15T00:00:00+24:00']) {
      const { prisma, tx } = tenantDb();
      await expect(runWithCompanyContext('company-a', () => retireOrganizationDepartment(prisma, 'dept-a', { expectedUpdatedAt: bad }))).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.department.updateMany).not.toHaveBeenCalled();
    }

    // Stale expectedUpdatedAt rejected BEFORE sub-resource check and without writes
    const staleDb = tenantDb();
    staleDb.tx.team.count.mockResolvedValue(2);
    await expect(runWithCompanyContext('company-a', () => retireOrganizationDepartment(staleDb.prisma, 'dept-a', { expectedUpdatedAt: staleTs }))).rejects.toMatchObject({ status: 409, code: 'ORG_VERSION_CONFLICT' });
    expect(staleDb.tx.team.count).not.toHaveBeenCalled();
    expect(staleDb.tx.department.updateMany).not.toHaveBeenCalled();

    // Matching expectedUpdatedAt succeeds for empty dept and includes updatedAt in CAS where
    const okEmpty = tenantDb();
    const resEmpty = await runWithCompanyContext('company-a', () => retireOrganizationDepartment(okEmpty.prisma, 'dept-a', { expectedUpdatedAt: ts.toISOString() }));
    expect(resEmpty.retired).toBe(true);
    expect(okEmpty.tx.department.updateMany).toHaveBeenCalledWith({
      where: { id: 'dept-a', status: 'active', companyId: 'company-a', updatedAt: ts },
      data: { status: 'inactive', headId: null },
    });

    // Matching expectedUpdatedAt succeeds for populated dept and includes updatedAt on source lock only
    const okPop = tenantDb();
    okPop.tx.team.count.mockResolvedValue(1);
    const resPop = await runWithCompanyContext('company-a', () => retireOrganizationDepartment(okPop.prisma, 'dept-a', { targetDepartmentId: 'target-a', expectedUpdatedAt: ts.toISOString() }));
    expect(resPop.retired).toBe(true);
    expect(okPop.tx.department.updateMany).toHaveBeenCalledWith({
      where: { id: 'dept-a', status: 'active', companyId: 'company-a', updatedAt: ts },
      data: { status: 'inactive', headId: null },
    });
    expect(okPop.tx.department.updateMany).toHaveBeenCalledWith({
      where: { id: 'target-a', status: 'active', companyId: 'company-a' },
      data: { updatedAt: ts },
    });

    // Concurrent edit (updateMany count=0 while still active) -> 409 ORG_VERSION_CONFLICT
    const emptyRace = tenantDb();
    emptyRace.tx.department.updateMany.mockResolvedValue({ count: 0 });
    await expect(runWithCompanyContext('company-a', () => retireOrganizationDepartment(emptyRace.prisma, 'dept-a', { expectedUpdatedAt: ts.toISOString() }))).rejects.toMatchObject({ status: 409, code: 'ORG_VERSION_CONFLICT' });

    const popRace = tenantDb();
    popRace.tx.team.count.mockResolvedValue(1);
    popRace.tx.department.updateMany.mockImplementation(async ({ where }: any) => (where.id === 'dept-a' ? { count: 0 } : { count: 1 }));
    await expect(runWithCompanyContext('company-a', () => retireOrganizationDepartment(popRace.prisma, 'dept-a', { targetDepartmentId: 'target-a', expectedUpdatedAt: ts.toISOString() }))).rejects.toMatchObject({ status: 409, code: 'ORG_VERSION_CONFLICT' });
    expect(popRace.tx.team.updateMany).not.toHaveBeenCalled();

    // Concurrent deactivation (latest status='inactive') -> 409 ORG_STATUS_CONFLICT
    const deactivatedRace = tenantDb();
    deactivatedRace.tx.department.updateMany.mockResolvedValue({ count: 0 });
    deactivatedRace.tx.department.findUnique
      .mockResolvedValueOnce({ ...deactivatedRace.deptA })
      .mockResolvedValueOnce({ id: 'dept-a', status: 'inactive', companyId: 'company-a' });
    const deactivatedErr = await runWithCompanyContext('company-a', () => retireOrganizationDepartment(deactivatedRace.prisma, 'dept-a', { expectedUpdatedAt: ts.toISOString() })).catch(e => e);
    expect(deactivatedErr).toMatchObject({ status: 409, code: 'ORG_STATUS_CONFLICT' });
    expect(deactivatedErr.message).toContain('部门状态已变更');

    // Route POST /hr/departments/:id/retire forwards req.body.expectedUpdatedAt and emits exact error code
    const routeDb = tenantDb();
    const app = express();
    app.use(express.json());
    app.use('/hr', createHRRouter({ prisma: routeDb.prisma, requireAuth: false }));
    const badRes = await request(app).post('/hr/departments/dept-a/retire').send({ expectedUpdatedAt: '2026-02-31T00:00:00Z' });
    expect(badRes.status).toBe(400);
    expect(badRes.body.error).toBe('INVALID_INPUT');
  });
});
