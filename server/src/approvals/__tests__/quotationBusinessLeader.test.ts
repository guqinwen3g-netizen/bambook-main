import {describe,it,expect,vi,beforeEach} from 'vitest';
import {resolveQuotationBusinessLeader,canSelfConfirmQuotation} from '../quotationBusinessLeader';
import {currentCompanyId,runWithCompanyContext} from '../../auth/requestCompanyContext';
const permission=vi.hoisted(()=>vi.fn());
vi.mock('../../auth/permissionService',()=>({createPermissionService:()=>({getUserPermissionContext:permission})}));
const COMP_A='11111111-1111-4111-8111-111111111111';
const COMP_B='22222222-2222-4222-8222-222222222222';
function db(family='Fabric',heads=['head']) { return {quotation:{findUnique:vi.fn(async()=>({id:'q',quotationType:family,ownerId:'head'}))},userAccount:{findFirst:vi.fn(async({where}:any)=>({id:where.id,primaryDeptId:'dept',status:'active'}))},team:{findMany:vi.fn(async()=>heads.map(leaderId=>({id:leaderId,leaderId,status:'active',deletedAt:null,department:{id:'dept',parentId:'company',status:'active',metadata:{businessAttributes:['fabric_business']}}})))}}; }
function scopedDb(opts:{
  quoteCompanyId?:string|null;
  quoteDeptId?:string|null;
  ownerPrimaryDeptId?:string|null;
  ownerMembers?:Array<{companyId:string;status:string}>;
  headMembers?:Array<{companyId:string;status:string}>;
  userRoles?:Array<{userId:string;companyId:string;departmentId:string|null}>;
  departments?:Record<string,{id:string;status:string;companyId:string|null;parentId?:string|null;metadata?:any}>;
  teams?:any[];
}={}) {
  const departments=opts.departments??{
    dept_a:{id:'dept_a',status:'active',companyId:COMP_A,parentId:'root_a',metadata:{businessAttributes:['fabric_business']}},
    dept_b:{id:'dept_b',status:'active',companyId:COMP_B,parentId:'root_b',metadata:{businessAttributes:['fabric_business']}},
    dept_old:{id:'dept_old',status:'active',companyId:COMP_A,parentId:'root_a',metadata:{businessAttributes:['garment_business']}},
  };
  const members:Record<string,Array<{companyId:string;status:string}>>={
    owner:opts.ownerMembers??[{companyId:COMP_A,status:'active'}],
    head:opts.headMembers??[{companyId:COMP_A,status:'active'}],
  };
  const roles=opts.userRoles??[{userId:'owner',companyId:COMP_A,departmentId:'dept_a'}];
  const teams=opts.teams??[{
    id:'team_a',leaderId:'head',status:'active',deletedAt:null,departmentId:'dept_a',
    department:departments.dept_a,members:[{userId:'owner',leftAt:null}],
  }];
  return {
    quotation:{findUnique:vi.fn(async()=>({
      id:'q1',quotationType:'Fabric',ownerId:'owner',
      ...(opts.quoteCompanyId!==undefined?{companyId:opts.quoteCompanyId}:{}),
      ...(opts.quoteDeptId!==undefined?{departmentId:opts.quoteDeptId}:{}),
    }))},
    userAccount:{findFirst:vi.fn(async({where}:any)=>{
      const id=where.id as string;
      const ms=members[id]??[];
      if(where.companyMembers?.some){
        const req=where.companyMembers.some;
        if(!ms.some(m=>m.companyId===req.companyId&&m.status===req.status)) return null;
      }
      return {id,primaryDeptId:id==='owner'?(opts.ownerPrimaryDeptId??'dept_old'):'dept_a',status:'active'};
    })},
    userRole:{findMany:vi.fn(async({where}:any)=>roles
      .filter(r=>r.userId===where.userId&&(!where.role?.companyId||r.companyId===where.role.companyId))
      .map(r=>({departmentId:r.departmentId})))},
    department:{findUnique:vi.fn(async({where}:any)=>departments[where.id]??null)},
    team:{findMany:vi.fn(async({where}:any)=>teams.filter(t=>
      (!where.departmentId||t.departmentId===where.departmentId)
      &&(!where.department?.companyId||t.department?.companyId===where.department.companyId)
      &&(!where.department?.status||t.department?.status===where.department.status)
    ))},
  };
}
beforeEach(()=>permission.mockResolvedValue({scopes:['quotations:write']}));
describe('quotation corresponding live business head',()=>{
 it('resolves actual team owner and requires primary department',async()=>{const d=db();expect((await resolveQuotationBusinessLeader(d,'q')).reviewerId).toBe('head');expect(d.team.findMany.mock.calls[0][0].where.departmentId).toBe('dept');});
 it('rejects missing/ambiguous head and wrong business family',async()=>{await expect(resolveQuotationBusinessLeader(db('Fabric',[]),'q')).rejects.toMatchObject({code:'NO_REVIEWER_RESOLVED'});await expect(resolveQuotationBusinessLeader(db('Fabric',['a','b']),'q')).rejects.toThrow('不唯一');await expect(resolveQuotationBusinessLeader(db('Garment'),'q')).rejects.toThrow('不唯一');});
 it('rejects inactive account and removed write permission',async()=>{const d=db();d.userAccount.findFirst.mockResolvedValue(null as any);await expect(resolveQuotationBusinessLeader(d,'q')).rejects.toThrow('停用');permission.mockResolvedValue({scopes:[]});await expect(resolveQuotationBusinessLeader(db(),'q')).rejects.toThrow('权限');});
 it('self confirmation is confined to own exact total approval by current head',async()=>{const own={actionType:'quotation:total_approve',targetType:'Quotation',targetId:'q',requesterId:'head',reviewerId:'head'};expect(await canSelfConfirmQuotation(db(),own,'head')).toBe(true);expect(await canSelfConfirmQuotation(db(),{...own,actionType:'order:approve'},'head')).toBe(false);expect(await canSelfConfirmQuotation(db(),{...own,requesterId:'business'},'head')).toBe(false);expect(await canSelfConfirmQuotation(db('Fabric',['new-head']),own,'head')).toBe(false);});
 it('uses company-scoped userRole.departmentId over shared primaryDeptId and filters teams and permission context by companyId',async()=>{
   let seenCompany:string|null|undefined;
   permission.mockImplementationOnce(async()=>{seenCompany=currentCompanyId();return {scopes:['quotations:write']};});
   const d=scopedDb({ownerPrimaryDeptId:'dept_old',quoteCompanyId:COMP_A,quoteDeptId:'dept_a'});
   const res=await resolveQuotationBusinessLeader(d,'q1',{companyId:COMP_A});
   expect(res).toMatchObject({reviewerId:'head',departmentSnapshotId:'dept_a',family:'fabric',quotationOwnerId:'owner'});
   expect(d.userAccount.findFirst.mock.calls[0][0].where.companyMembers).toEqual({some:{companyId:COMP_A,status:'active'}});
   expect(d.userAccount.findFirst.mock.calls[1][0].where.companyMembers).toEqual({some:{companyId:COMP_A,status:'active'}});
   expect(d.team.findMany.mock.calls[0][0].where).toMatchObject({departmentId:'dept_a',department:{companyId:COMP_A,status:'active'}});
   expect(seenCompany).toBe(COMP_A);
 });
 it('rejects explicit or context companyId mismatches, null/empty companyId, and foreign quote department',async()=>{
   await expect(resolveQuotationBusinessLeader(scopedDb({quoteCompanyId:COMP_B}),'q1',{companyId:COMP_A})).rejects.toMatchObject({code:'NO_REVIEWER_RESOLVED'});
   await expect(runWithCompanyContext(COMP_B,()=>resolveQuotationBusinessLeader(scopedDb({quoteCompanyId:COMP_A}),'q1'))).rejects.toMatchObject({code:'NO_REVIEWER_RESOLVED'});
   await expect(resolveQuotationBusinessLeader(scopedDb(),'q1',{companyId:null})).rejects.toMatchObject({code:'NO_REVIEWER_RESOLVED'});
   await expect(resolveQuotationBusinessLeader(scopedDb(),'q1',{companyId:'   '})).rejects.toMatchObject({code:'NO_REVIEWER_RESOLVED'});
   await expect(resolveQuotationBusinessLeader(scopedDb({quoteDeptId:'dept_b'}),'q1',{companyId:COMP_A})).rejects.toMatchObject({code:'NO_REVIEWER_RESOLVED'});
 });
 it('rejects owner or leader without active membership in target company',async()=>{
   await expect(resolveQuotationBusinessLeader(scopedDb({ownerMembers:[{companyId:COMP_B,status:'active'}]}),'q1',{companyId:COMP_A})).rejects.toMatchObject({code:'NO_REVIEWER_RESOLVED'});
   await expect(resolveQuotationBusinessLeader(scopedDb({headMembers:[{companyId:COMP_A,status:'left'}]}),'q1',{companyId:COMP_A})).rejects.toMatchObject({code:'NO_REVIEWER_RESOLVED'});
 });
 it('does not fall back to primaryDeptId when company userRole exists with null department, and rejects ambiguous departments',async()=>{
   await expect(resolveQuotationBusinessLeader(scopedDb({
     ownerPrimaryDeptId:'dept_a',
     userRoles:[{userId:'owner',companyId:COMP_A,departmentId:null}],
   }),'q1',{companyId:COMP_A})).rejects.toMatchObject({code:'NO_REVIEWER_RESOLVED'});
   await expect(resolveQuotationBusinessLeader(scopedDb({
     departments:{
       dept_a:{id:'dept_a',status:'active',companyId:COMP_A,parentId:'root_a',metadata:{businessAttributes:['fabric_business']}},
       dept_a2:{id:'dept_a2',status:'active',companyId:COMP_A,parentId:'root_a',metadata:{businessAttributes:['fabric_business']}},
     },
     userRoles:[
       {userId:'owner',companyId:COMP_A,departmentId:'dept_a'},
       {userId:'owner',companyId:COMP_A,departmentId:'dept_a2'},
     ],
   }),'q1',{companyId:COMP_A})).rejects.toMatchObject({code:'NO_REVIEWER_RESOLVED'});
 });
 it('rejects cross-tenant team even if returned by db mock, and derives companyId from quote when context is omitted',async()=>{
   const crossTeamDb=scopedDb({
     quoteCompanyId:COMP_A,
     teams:[{id:'t_foreign',leaderId:'head',status:'active',deletedAt:null,departmentId:'dept_a',
       department:{id:'dept_a',status:'active',companyId:COMP_B,parentId:'root_b',metadata:{businessAttributes:['fabric_business']}}}],
   });
   crossTeamDb.team.findMany.mockResolvedValueOnce([{id:'t_foreign',leaderId:'head',status:'active',deletedAt:null,departmentId:'dept_a',
     department:{id:'dept_a',status:'active',companyId:COMP_B,parentId:'root_b',metadata:{businessAttributes:['fabric_business']}}}]);
   await expect(resolveQuotationBusinessLeader(crossTeamDb,'q1')).rejects.toMatchObject({code:'NO_REVIEWER_RESOLVED'});
   const own={actionType:'quotation:total_approve',targetType:'Quotation',targetId:'q1',requesterId:'owner',reviewerId:'owner',companyId:COMP_B};
   expect(await canSelfConfirmQuotation(scopedDb({quoteCompanyId:COMP_A}),own,'owner',{companyId:COMP_A})).toBe(false);
 });
});
