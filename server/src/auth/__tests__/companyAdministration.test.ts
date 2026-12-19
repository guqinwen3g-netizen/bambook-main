import {expect,it,vi} from 'vitest';
import {buildLoadedAuthTokenPayload} from '../tokenHelpers';
import {hasScope} from '../permissionService';
import {companyDataScope,companyWideActor} from '../../mist/companyLibrary';
import {COMPANY_ADMINISTRATION_SCOPES,companyAdministratorIds,isCompanyAdministrator} from '../companyAdministration';
import {DEPARTMENT_HEAD_DERIVED_SCOPES} from '../../_shared/rolePermissionMatrix';

const companyId='company-a',userId='business-operator';
function fixture(administrator=true,code='role-sales'){
 const department={id:'sales-dept',companyId,parentId:'company',status:'active',metadata:{businessAttributes:['garment_business']}};
 const role={id:code+'@'+companyId,code,companyId,name:'业务员',permissions:[{permission:{scope:'orders:read'}},{permission:{scope:'orders:write'}}]};
 const user={id:userId,status:'active',deletedAt:null,displayName:'业务员',platformRole:null,metadata:{},primaryDepartment:department,primaryDeptId:department.id,roles:[{roleId:role.id,role,department,departmentId:department.id}]};
 const membership={userId,companyId,status:'active',company:{id:companyId,status:'active',name:'模拟测试公司',slug:'simulation-test',settings:administrator?{administratorIds:[userId]}:{}}};
 const db:any={companyMember:{findFirst:vi.fn(async()=>membership)},userPermissionOverrides:{findMany:vi.fn(async()=>[])},teamMember:{findMany:vi.fn(async()=>[])},department:{findMany:vi.fn(async()=>[])}};
 return {db,user,membership};
}
it('adds system management responsibility without making a salesperson a business leader',async()=>{
 const f=fixture(),actor=await buildLoadedAuthTokenPayload(f.db,f.user,companyId);
 for(const scope of COMPANY_ADMINISTRATION_SCOPES)expect(actor.permissions).toContain(scope);
 expect(actor.globalBusinessScope).toBe(false);expect(companyWideActor(actor)).toBe(false);expect(actor.roles).not.toContain('owner');
 for(const scope of ['invoices:write','vouchers:write','qc:inspect','orders:approve','shipments:write','vouchers:approve:pay_gt5'])expect(hasScope(actor,scope as any),scope).toBe(false);
 const scope=await companyDataScope(f.db,{companyId,state:{memberIds:[userId]} as any},actor);expect(scope?.userIds).toEqual([userId]);
});
it('does not infer administration from a simulation-like company or a mailbox',async()=>{
 const f=fixture(false);f.user.displayName='公司管理员';(f.user as any).email='owner@simulation.example.invalid';
 const actor=await buildLoadedAuthTokenPayload(f.db,f.user,companyId);expect(hasScope(actor,'users:admin' as any)).toBe(false);expect(actor.globalBusinessScope).toBe(false);
});
it('keeps explicit general-manager business authority separate',async()=>{
 const f=fixture(false,'role-super-admin'),actor=await buildLoadedAuthTokenPayload(f.db,f.user,companyId);
 expect(actor.globalBusinessScope).toBe(true);expect(companyWideActor(actor)).toBe(true);expect(hasScope(actor,'orders:approve' as any)).toBe(true);
});
it('requires a matching active membership and explicit administrator configuration',()=>{
 const f=fixture();expect(isCompanyAdministrator(f.membership,userId)).toBe(true);
 expect(isCompanyAdministrator({...f.membership,userId:'another'},userId)).toBe(false);
 expect(isCompanyAdministrator({...f.membership,status:'left'},userId)).toBe(false);
 expect(companyAdministratorIds({administratorIds:[null,userId,userId,3]})).toEqual([userId]);
});
it('automatically derives department-head supervisory scopes for an active department head without granting company-wide owner access',async()=>{
 const f=fixture(false,'role-sales');
 f.db.department.findMany=vi.fn(async({where}:any)=>where.companyId===companyId&&where.headId===userId&&where.status==='active'&&where.parentId?.not===null?[{id:'sales-dept',metadata:{businessAttributes:['garment_business']}}]:[]);
 const actor=await buildLoadedAuthTokenPayload(f.db,f.user,companyId);
 // 派生的是主管增量权限；QC 双链写入仍按部门业务属性门禁收窄（成衣业务部负责人不派生面料链）。
 for(const scope of DEPARTMENT_HEAD_DERIVED_SCOPES) if(scope!=='qc:fabric_chain:write')expect(actor.permissions,scope).toContain(scope);
 expect(actor.permissions).toContain('qc:garment_chain:write');
 expect(actor.permissions).not.toContain('qc:fabric_chain:write');
 expect(hasScope(actor,'relations:admin')).toBe(true);
 expect(hasScope(actor,'quotations:approve')).toBe(true);
 expect(actor.globalBusinessScope).toBe(false);
 expect(hasScope(actor,'vouchers:approve:pay_gt5')).toBe(false);
 // 面料业务部负责人反向同理：派生面料链、不派生成衣链（是部门门禁收窄，不是派生实现漏授）。
 const fabric={...f.user.primaryDepartment,metadata:{businessAttributes:['fabric_business']}};
 f.db.department.findMany=vi.fn(async()=>[{id:'sales-dept',metadata:{businessAttributes:['fabric_business']}}]);
 const fabricActor=await buildLoadedAuthTokenPayload(f.db,{...f.user,primaryDepartment:fabric,roles:[{...f.user.roles[0],department:fabric}]},companyId);
 expect(fabricActor.permissions).toContain('qc:fabric_chain:write');
 expect(fabricActor.permissions).not.toContain('qc:garment_chain:write');
});
it('does not derive reports:admin for a department head without explicit business attributes',async()=>{
 const f=fixture(false,'role-sales');
 f.db.department.findMany=vi.fn(async()=>[{id:'ops-dept',metadata:{businessAttributes:[]}}]);
 const actor=await buildLoadedAuthTokenPayload(f.db,f.user,companyId);
 expect(actor.permissions).not.toContain('reports:admin');
 expect(hasScope(actor,'quotations:approve')).toBe(true);
 // 同时兼任空属性部门与明确业务部门时，findMany 仍应识别业务部门并派生 reports:admin。
 f.db.department.findMany=vi.fn(async()=>[{id:'ops-dept',metadata:{businessAttributes:[]}},{id:'sales-dept',metadata:{businessAttributes:['fabric_business']}}]);
 const dualActor=await buildLoadedAuthTokenPayload(f.db,f.user,companyId);
 expect(dualActor.permissions).toContain('reports:admin');
});
it('does not derive department-head scopes when the user is no longer an active business department head',async()=>{
 const f=fixture(false,'role-sales');
 f.db.department.findMany=vi.fn(async()=>[]);
 const actor=await buildLoadedAuthTokenPayload(f.db,f.user,companyId);
 expect(hasScope(actor,'relations:admin')).toBe(false);
 expect(hasScope(actor,'quotations:approve')).toBe(false);
});
