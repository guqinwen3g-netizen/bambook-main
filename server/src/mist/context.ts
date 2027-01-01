import type { TokenPayload } from '../auth/service';
import { MistCommandError,type MistContext } from '../shared/mistWorkspace';
import {parseOrderMainApprovalSource,type SubmittedOrderMain} from '../shared/mistOrderApprovalSource';
import {CompanyAccessError} from '../auth/companyAccess';
import { COMPANY_ADMINISTRATION_SCOPES, isCompanyAdministrator } from '../auth/companyAdministration';
import { DEPARTMENT_HEAD_DERIVED_SCOPES } from '../_shared/rolePermissionMatrix';
import { departmentAuthorization } from '../auth/departmentAuthorization';
import { buildAuthTokenPayload, buildLoadedAuthTokenPayload, companyScopedUser, loadUserWithRoles } from '../auth/tokenHelpers';
import { hasScope } from '../auth/permissionService';
import { createApprovalRoutingService } from '../approvals/approvalRoutingService';
import type { PaymentTierAuthority } from '../shared/mistPayables';
/** Reload a proposed receiver's current company permissions; the caller also checks source visibility. */
export async function mistQcTransferAuthority(db:any,actor:TokenPayload,eligibleIds:readonly string[],id?:string){
  const allowed={garment:[] as string[],fabric:[] as string[]};
  const result:{qcAssigneeIds:typeof allowed;actor?:TokenPayload}={qcAssigneeIds:allowed};
  if(!id||!eligibleIds.includes(id))return result;
  let fresh:TokenPayload;
  if((actor as TokenPayload&{mistLocal?:boolean}).mistLocal===true&&process.env.MIST_LOCAL_WORKSPACE==='1'&&process.env.NODE_ENV!=='production'){
    // Resolve this local test identity only when its runtime is explicitly enabled.
    const{MIST_LOCAL_PROFILES,mistLocalPublicUser}=await import('./local');
    if(!MIST_LOCAL_PROFILES.some(profile=>profile.id===id))return result;
    const user=mistLocalPublicUser(id);
    fresh={...user,userId:id,roles:user.roles.includes('owner')?['owner']:[],authorizationLoaded:true};
  }else{
    const user=await loadUserWithRoles(db,id);if(!user||user.status!=='active'||user.deletedAt)return result;
    try{fresh=await buildLoadedAuthTokenPayload(db,user,actor.companyId??null);}catch(error){if(error instanceof CompanyAccessError)return result;throw error;}
  }
  for(const domain of ['garment','fabric'] as const)if(hasScope(fresh,'qc:read')&&hasScope(fresh,`qc:${domain}_chain:write`))allowed[domain].push(id);
  result.actor=fresh;
  return result;
}

/** Execution authority is rebuilt in the same DB transaction as the business command. */
export async function mistApprovalAuthority(db:any,actor:TokenPayload,kind:string,eligibleReviewerIds?:readonly string[],options?:{orderMain?:boolean;submittedOrderMain?:SubmittedOrderMain;excludedReviewerIds?:readonly string[];inactiveRequesterId?:string}):Promise<NonNullable<MistContext['authority']>>{
  const authority:NonNullable<MistContext['authority']>={supplier:{}};
  const inactiveRequesterId=typeof options?.inactiveRequesterId==='string'&&options.inactiveRequesterId.trim()?options.inactiveRequesterId.trim():undefined;
  const excludedSelfId=inactiveRequesterId??actor.userId;
  if(kind==='fulfillment.qc.transfer')return authority;
  // 风险处理权：按当前账号此刻的岗位权限重建（risk:write 不限来源；否则只认本人客户/订单 + 现有订单写/客户档案写权限）。
  if(kind.startsWith('platform.risk.'))authority.risk={all:hasScope(actor,'risk:write' as any),orders:hasScope(actor,'orders:write' as any),customers:hasScope(actor,'relations:write' as any)};
  if((actor as any).mistLocal===true && process.env.MIST_LOCAL_WORKSPACE==='1' && process.env.NODE_ENV!=='production'){
    // 演示经办人（demo-*）的审批主管是周敏（demo-reviewer，业务主管岗）；测试身份沿用本地审批员 / 业务主管测试身份。
    const demo=String(actor.userId||'').startsWith('demo-'),single=demo?'demo-reviewer':'local-reviewer',managers=demo?['demo-reviewer']:['local-manager','local-reviewer'];
    for(const contract of ['purchase','processing'])for(const family of ['fabric','garment'])authority.supplier[`supplierCommitment.approvers.${contract}.${family}`]={version:1,userIds:demo?managers:['local-reviewer','local-manager']};
    // 本地测试审批人：原全权限审批员 + 按现有岗位持有 procurement:approve / orders:write 的业务主管测试身份。
    authority.claimReviewerId=single===excludedSelfId?(demo?undefined:'local-manager'):single;
    authority.claimReviewerIds=[...new Set(managers.filter(id=>id!==excludedSelfId))];
    authority.businessReviewerId=single===excludedSelfId?(demo?undefined:'local-manager'):single;
    authority.businessReviewerIds=[...new Set(managers.filter(id=>id!==excludedSelfId))];
    const orderReviewers=demo?managers:['local-operator','local-reviewer','local-manager'];authority.orderReviewerIds={garment:[...orderReviewers],fabric:[...orderReviewers]};
    // 付款申请分档：业务主管岗只有 5 万元及以下档；5 万元以上与首笔付款加签由全权限审批员 / 公司管理员（总领导）办理。
    const leaders=demo?['demo-admin']:['local-reviewer'];
    authority.paymentTierReviewerIds={pay_lt5:[...managers],pay_gt5:leaders,pay_new_supplier:leaders};
    // 两级须不同的人签（H1）：本地测试身份里本地操作员同为全权限，作为 5 万元以上档与首笔加签的第二位审批人
    // （本地操作员自己提交 5 万元以上的首笔付款时没有第二位，提交被拒绝）。
    // 演示公司按岗位只有公司管理员陆衡持有 5 万元以上档与首笔加签（周敏是业务主管，只有 5 万元及以下档），
    // 没有第二位合格的人：演示中 5 万元及以下的首笔付款由周敏 + 陆衡各签一级；5 万元以上的首笔付款提交即被拒绝。
    if(!demo)(authority as PaymentTierAuthority).paymentTierAlternateIds={pay_lt5:[],pay_gt5:['local-operator'],pay_new_supplier:['local-operator']};
    // 风险申请：业务主管按岗位持有 risk:write；申请人本人由命令排除。
    if(kind.startsWith('platform.risk.'))authority.riskReviewerIds=[...managers];
    return authority;
  }
  const routing=createApprovalRoutingService({prisma:db,companyId:actor.companyId??null,eligibleReviewerIds});
  // 单次 mistApprovalAuthority 调用级候选人权限缓存 + 公司级批量预加载（消除采购/订单/付款/索赔/风险/报价审批中的逐员 N+1 SQL）。
  const candidatePayloadCache = new Map<string, Promise<TokenPayload | null>>();
  let batchLoaded: Promise<{
    activeMembers: Map<string, any>;
    users: Map<string, any>;
    overrides: Map<string, string[]>;
    ledDepts: Map<string, Array<{ id: string; metadata?: unknown }>>;
    canSynthesize: boolean;
  } | null> | undefined;
  const loadBatch = () => {
    if (batchLoaded !== undefined) return batchLoaded;
    const companyId = actor.companyId;
    const ids = eligibleReviewerIds?.length ? [...new Set(eligibleReviewerIds)] : [];
    if (!companyId || ids.length < 2 || typeof db.userAccount?.findMany !== 'function' || typeof db.companyMember?.findMany !== 'function') {
      batchLoaded = Promise.resolve(null);
      return batchLoaded;
    }
    batchLoaded = (async () => {
      const BATCH_CHUNK = 200;
      const RELATION_CAP = 2000;
      const memberships: any[] = [];
      for (let i = 0; i < ids.length; i += BATCH_CHUNK) {
        const chunk = ids.slice(i, i + BATCH_CHUNK);
        const chunkRows: any[] = await db.companyMember.findMany({
          where: { companyId, userId: { in: chunk }, status: 'active' },
          include: { company: true },
          orderBy: { id: 'asc' },
          take: chunk.length,
        });
        memberships.push(...chunkRows);
      }
      // 若内存测试适配器未实现 include:{company:true}，回退到逐员 loadUserWithRoles + buildLoadedAuthTokenPayload 以保证 100% 口径一致。
      if (memberships.some(m => m?.company === undefined)) return null;
      const activeMembers = new Map<string, any>();
      for (const m of memberships) {
        if (m?.userId && m.company?.id === companyId && m.company?.status === 'active') {
          activeMembers.set(m.userId, m);
        }
      }
      const activeIds = [...activeMembers.keys()];
      if (!activeIds.length) {
        return { activeMembers, users: new Map(), overrides: new Map(), ledDepts: new Map(), canSynthesize: true };
      }
      const userRows: any[] = [];
      for (let i = 0; i < activeIds.length; i += BATCH_CHUNK) {
        const chunk = activeIds.slice(i, i + BATCH_CHUNK);
        const chunkRows: any[] = await db.userAccount.findMany({
          where: { id: { in: chunk }, status: 'active', deletedAt: null },
          include: {
            roles: { include: { department: true, role: { include: { permissions: { include: { permission: true } } } } } },
            primaryDepartment: true,
          },
          orderBy: { id: 'asc' },
          take: chunk.length,
        });
        userRows.push(...chunkRows);
      }
      if (userRows.some(u => !Array.isArray(u?.roles) || u.roles.some((ur: any) => !Array.isArray(ur?.role?.permissions)))) {
        return null;
      }
      const users = new Map<string, any>(userRows.map(u => [u.id, u]));
      const overrides = new Map<string, string[]>();
      const ledDepts = new Map<string, Array<{ id: string; metadata?: unknown }>>();
      const hasOverrideBatch = typeof db.userPermissionOverrides?.findMany === 'function';
      const hasDeptBatch = typeof db.department?.findMany === 'function';
      if (hasOverrideBatch) {
        for (let i = 0; i < activeIds.length; i += BATCH_CHUNK) {
          const chunk = activeIds.slice(i, i + BATCH_CHUNK);
          const rows: Array<{ userId: string; scope: string }> = await db.userPermissionOverrides.findMany({
            where: {
              userId: { in: chunk },
              isActive: true,
              deletedAt: null,
              companyId,
              OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
            },
            select: { userId: true, scope: true },
            orderBy: { id: 'asc' },
            take: RELATION_CAP,
          });
          if (rows.length >= RELATION_CAP) return null;
          for (const r of rows) {
            if (!r.userId || !r.scope) continue;
            const list = overrides.get(r.userId);
            if (list) list.push(r.scope); else overrides.set(r.userId, [r.scope]);
          }
        }
      }
      if (hasDeptBatch) {
        for (let i = 0; i < activeIds.length; i += BATCH_CHUNK) {
          const chunk = activeIds.slice(i, i + BATCH_CHUNK);
          const depts: Array<{ id: string; headId: string | null; metadata?: unknown }> = await db.department.findMany({
            where: { companyId, headId: { in: chunk }, status: 'active', parentId: { not: null } },
            select: { id: true, headId: true, metadata: true },
            orderBy: { id: 'asc' },
            take: RELATION_CAP,
          });
          if (depts.length >= RELATION_CAP) return null;
          for (const d of depts) {
            if (!d.headId) continue;
            const list = ledDepts.get(d.headId);
            if (list) list.push(d); else ledDepts.set(d.headId, [d]);
          }
        }
      }
      return { activeMembers, users, overrides, ledDepts, canSynthesize: hasOverrideBatch && hasDeptBatch };
    })();
    return batchLoaded;
  };
  const resolveCandidatePayload = (id: string, requireCompanyMember = false): Promise<TokenPayload | null> => {
    const cacheKey = `${requireCompanyMember ? '1' : '0'}:${id}`;
    const existing = candidatePayloadCache.get(cacheKey);
    if (existing) return existing;
    const work = (async (): Promise<TokenPayload | null> => {
      const batch = await loadBatch();
      if (batch && eligibleReviewerIds?.includes(id)) {
        const membership = batch.activeMembers.get(id);
        if (!membership) return null;
        const user = batch.users.get(id);
        if (!user || user.status !== 'active' || user.deletedAt || user.platformRole === 'platform_admin') return null;
        if (batch.canSynthesize) {
          const companyId = actor.companyId!;
          const payload = buildAuthTokenPayload(user, companyId);
          const scopedUser = companyScopedUser(user, companyId);
          const scopes = new Set<string>(payload.permissions.filter(Boolean));
          for (const s of batch.overrides.get(id) ?? []) scopes.add(s);
          if (isCompanyAdministrator(membership, id)) {
            for (const s of COMPANY_ADMINISTRATION_SCOPES) scopes.add(s);
          }
          const led = batch.ledDepts.get(id) ?? [];
          if (led.length > 0) {
            const isBiz = led.some(dept => {
              const attrs = Array.isArray((dept.metadata as { businessAttributes?: unknown } | null)?.businessAttributes)
                ? ((dept.metadata as { businessAttributes: unknown[] }).businessAttributes.filter((v): v is string => typeof v === 'string'))
                : [];
              return attrs.includes('fabric_business') || attrs.includes('garment_business');
            });
            for (const s of DEPARTMENT_HEAD_DERIVED_SCOPES) {
              if (s === 'reports:admin' && !isBiz) continue;
              scopes.add(s);
            }
          }
          return {
            ...payload,
            ...departmentAuthorization(scopedUser, payload.roleIds || [], Array.from(scopes).sort(), companyId),
            authorizationLoaded: true,
          };
        }
        try { return await buildLoadedAuthTokenPayload(db, user, actor.companyId ?? null); }
        catch (error) { if (error instanceof CompanyAccessError) return null; throw error; }
      }
      if (requireCompanyMember && actor.companyId && db.companyMember?.findFirst && !await db.companyMember.findFirst({ where: { companyId: actor.companyId, userId: id, status: 'active' } })) {
        return null;
      }
      const user = await loadUserWithRoles(db, id);
      if (!user || user.status !== 'active' || user.deletedAt) return null;
      try { return await buildLoadedAuthTokenPayload(db, user, actor.companyId ?? null); }
      catch (error) { if (error instanceof CompanyAccessError) return null; throw error; }
    })();
    candidatePayloadCache.set(cacheKey, work);
    return work;
  };
  // The decision command also carries cancellation/quantity exceptions; only the server's real main task opts in.
  const orderMain=kind==='order.governance.submit'||kind==='order.governance.decide'&&options?.orderMain===true;
  const submitted=options?.submittedOrderMain,submittedSource=submitted&&parseOrderMainApprovalSource(submitted.source,{companyId:actor.companyId??''});
  if(submitted!==undefined&&(!orderMain||kind!=='order.governance.decide'||!actor.companyId||!submittedSource||!Array.isArray(submitted.reviewerIds)||!submitted.reviewerIds.length||submitted.reviewerIds.some(id=>typeof id!=='string'||!id||id!==id.trim())))throw new MistCommandError('PRECONDITION','订单审批归属不可核验',409);
  if(kind.startsWith('order.governance.') || kind.startsWith('fulfillment.production.intake') || kind==='fulfillment.qc.dispose' || kind==='fulfillment.qc.concession.decide' || kind==='fulfillment.stock.count' || kind==='fulfillment.stock.count.decide'){
    const {createOrderMainApprovalService}=await import('../orders/orderMainApprovalService');
    const service=createOrderMainApprovalService(db);authority.orderReviewerIds={garment:[],fabric:[]};
    let requesterSnapshot:Promise<{departmentSnapshotId:string}>|undefined;
    const rememberSource=async(domain:'garment'|'fabric',mode:'organization'|'explicit',snapshot?:string)=>{
      if(kind!=='order.governance.submit'||!actor.companyId)return;
      if(!snapshot){try{requesterSnapshot??=routing.resolveRequesterDepartmentSnapshot(actor.userId);snapshot=(await requesterSnapshot).departmentSnapshotId;}catch(error:any){if(error?.code==='NO_REVIEWER_RESOLVED')throw new MistCommandError('PRECONDITION','申请人的部门归属不可核验，请联系管理员',409);throw error;}}
      (authority.orderMainApprovalSources??={})[domain]={schemaVersion:1,mode,companyId:actor.companyId,businessLine:domain,requesterId:actor.userId,departmentSnapshotId:snapshot};
    };
    for(const domain of ['garment','fabric'] as const){
      if(submittedSource&&submittedSource.businessLine!==domain)continue;
      // 公司会话只取本公司显式配置的审批资格；未配置时下方按部门主管路由。
      let configured:string[]=[];try{configured=await service.resolveEligibleReviewerIds(db,domain,actor.companyId??null);}catch(error:any){if(error?.code!=='ORDER_APPROVAL_AUTHORITY_MISSING')throw error;}
      const current=async(id:string,checkDomain:boolean|'if_present'=false)=>{
        if(eligibleReviewerIds&&!eligibleReviewerIds.includes(id))return false;
        const fresh=await resolveCandidatePayload(id);
        if(!fresh)return false;
        const domainOk=!checkDomain
          || fresh.globalBusinessScope===true
          || (checkDomain==='if_present' && !Array.isArray(fresh.businessAttributes))
          || Boolean(fresh.businessAttributes?.includes(domain+'_business'));
        return hasScope({...fresh,roles:[]},'orders:write') && domainOk;
      };
      for(const id of configured){
        if(!await current(id,'if_present'))continue;
        authority.orderReviewerIds[domain].push(id);
        // DR007: a configured supervisor's own request needs the existing company leadership route;
        // higher-level leaders in the chain may always proactively approve.
        try{const chain=(await routing.resolveReviewerChainByDepartment(id)).reviewerIds;
          for(const leader of chain)if(leader&&leader!==id&&await current(leader,'if_present'))authority.orderReviewerIds[domain].push(leader);
        }catch(error:any){if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;}
      }
      if(authority.orderReviewerIds[domain].length)await rememberSource(domain,'explicit');
      // Company roles and department hierarchy are the authority when no usable legacy
      // domain assignment exists. Resolve from the original requester on both submit
      // and decide (the repository supplies reviewSubject for decisions).
      if(actor.companyId && !authority.orderReviewerIds[domain].length && eligibleReviewerIds){
        const candidates:string[]=[];
        const ids=submittedSource?.mode==='organization'?submitted!.reviewerIds:eligibleReviewerIds;
        for(const id of new Set(ids))if((orderMain||id!==excludedSelfId)&&await current(id,true))candidates.push(id);
        if(candidates.length){
          if(submittedSource?.mode==='organization'){
            // The assignment belongs to this submitted round. Head/department edits only affect new rounds;
            // membership, module permission, domain qualification and explicit overrides remain current.
            authority.orderReviewerIds[domain].push(...candidates);
            continue;
          }
          if(inactiveRequesterId&&!orderMain){
            // 原申请人已离职/停用且非主单审批：不再沿当前操作人部门链向上查找（会误排当前操作人并锁死顶级管理员），
            // 直接汇总本公司当前在职且具备该板块订单审批资格的候选人（已排除原申请人）。
            authority.orderReviewerIds[domain].push(...candidates);
            continue;
          }
          const companyRouting=createApprovalRoutingService({prisma:db,companyId:actor.companyId,eligibleReviewerIds:candidates});
          try{
            if(orderMain){
              const resolved=submittedSource?await companyRouting.resolveSubmittedOrderMainReviewers(submittedSource.departmentSnapshotId):await companyRouting.resolveOrderMainReviewers(actor.userId);
              authority.orderReviewerIds[domain].push(...resolved.reviewerIds.filter(id=>candidates.includes(id)));
              if(authority.orderReviewerIds[domain].length)await rememberSource(domain,'organization',resolved.departmentSnapshotId);
            }else{
              const chain=(await companyRouting.resolveReviewerChainByDepartment(actor.userId)).reviewerIds;
              for(const id of chain)if(id&&id!==excludedSelfId&&candidates.includes(id))authority.orderReviewerIds[domain].push(id);
            }
          }catch(error:any){if(error?.sourceFailure)throw new MistCommandError('PRECONDITION','申请人的部门归属不可核验，请联系管理员',409);if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;}
        }else if(submittedSource?.mode==='organization'){
          // 冻结名单全员失活防死锁：仅当原冻结名单中已无任何一位在职且仍持资格的有效审批人时，
          // 按申请人当前组织链（申请人也离职时按原提交部门快照）实时解析有效接替审批人，且严禁申请人自审。
          const fallbackCandidates:string[]=[];
          for(const id of new Set(eligibleReviewerIds))if(id!==submittedSource.requesterId&&await current(id,true))fallbackCandidates.push(id);
          if(fallbackCandidates.length){
            const companyRouting=createApprovalRoutingService({prisma:db,companyId:actor.companyId,eligibleReviewerIds:fallbackCandidates});
            let resolvedIds:string[]=[];
            try{
              resolvedIds=(await companyRouting.resolveOrderMainReviewers(submittedSource.requesterId)).reviewerIds;
            }catch(error:any){
              if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;
              try{resolvedIds=(await companyRouting.resolveSubmittedOrderMainReviewers(submittedSource.departmentSnapshotId)).reviewerIds;}
              catch(inner:any){if(inner?.code!=='NO_REVIEWER_RESOLVED')throw inner;}
            }
            for(const id of resolvedIds)if(id&&id!==submittedSource.requesterId&&fallbackCandidates.includes(id))authority.orderReviewerIds[domain].push(id);
          }
        }
      }
      authority.orderReviewerIds[domain]=[...new Set(authority.orderReviewerIds[domain])];
    }
  }
  // Only submission/decision consumes approval authority. Drafts, documents and
  // receipt records must not reload unrelated global reviewer accounts.
  if(['fulfillment.procurement.submit','fulfillment.procurement.decide','fulfillment.procurement.amend','fulfillment.procurement.amend.decide'].includes(kind)){
    const current=async(id:string,family:string,strictDomain=false)=>{
      if(id===excludedSelfId)return false;
      if(eligibleReviewerIds&&!eligibleReviewerIds.includes(id))return false;
      const fresh=await resolveCandidatePayload(id,true);
      if(!fresh)return false;
      const useStrict=strictDomain||Boolean(inactiveRequesterId);
      return hasScope(fresh,'procurement:approve' as any)&&(useStrict
        ? fresh.globalBusinessScope||fresh.businessAttributes?.includes(family+'_business')
        : fresh.globalBusinessScope||fresh.departmentIds.some(deptId=>actor.departmentIds.includes(deptId)));
    };
    for(const contract of ['purchase','processing'])for(const family of ['fabric','garment']){
      const key=`supplierCommitment.approvers.${contract}.${family}`;
      // 公司名单在 scope `company:<id>`；无公司会话沿用 global（与 supplierCommitmentAuthority 一致）。
      const row=await db.systemConfig?.findUnique({where:{id:`${actor.companyId?`company:${actor.companyId}`:'global'}::${key}`}});
      let value:any=row?.value;try{if(typeof value==='string')value=JSON.parse(value);}catch{value=null;}
      const valid=value?.schemaVersion===1&&Array.isArray(value.userIds)&&Number.isSafeInteger(row?.version);
      const userIds:string[]=[];
      for(const id of (valid?[...new Set(value.userIds.filter((id:any)=>typeof id==='string'))].slice(0,100):[]) as string[]){
        if(await current(id,family))userIds.push(id);
      }
      if(!userIds.length&&actor.companyId&&eligibleReviewerIds){
        const candidates:string[]=[];
        for(const id of eligibleReviewerIds)if(id!==excludedSelfId&&await current(id,family,true))candidates.push(id);
        if(candidates.length){
          if(inactiveRequesterId){
            userIds.push(...candidates);
          }else{
            const companyRouting=createApprovalRoutingService({prisma:db,companyId:actor.companyId,eligibleReviewerIds:candidates});
            try{
              const chain=(await companyRouting.resolveReviewerChainByDepartment(actor.userId)).reviewerIds;
              for(const id of chain)if(id&&id!==excludedSelfId&&candidates.includes(id))userIds.push(id);
            }catch(error:any){if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;}
          }
        }
      }else if(userIds.length&&actor.companyId&&eligibleReviewerIds){
        // 显式配置名单时，仍容许沿组织汇报链的更高层主管/总经理主动审批（保留原显式名单在前）。
        const candidates:string[]=[];
        for(const id of eligibleReviewerIds)if(id!==excludedSelfId&&!userIds.includes(id)&&await current(id,family,true))candidates.push(id);
        if(candidates.length){
          if(inactiveRequesterId){
            for(const id of candidates){
              const fresh=await resolveCandidatePayload(id,true);
              if(fresh?.globalBusinessScope===true)userIds.push(id);
            }
          }else{
            const companyRouting=createApprovalRoutingService({prisma:db,companyId:actor.companyId,eligibleReviewerIds:[...userIds,...candidates]});
            try{
              const chain=(await companyRouting.resolveReviewerChainByDepartment(actor.userId)).reviewerIds;
              for(const id of chain)if(id&&id!==excludedSelfId&&!userIds.includes(id)&&candidates.includes(id))userIds.push(id);
            }catch(error:any){if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;}
          }
        }
      }
      authority.supplier[key]={version:valid?row.version:0,userIds:[...new Set(userIds)]};
    }
  }
  if(kind==='platform.claim.submit'||kind==='platform.claim.decide'){
    authority.claimReviewerId=undefined;
    authority.claimReviewerIds=[];
    if(inactiveRequesterId&&eligibleReviewerIds){
      for(const id of new Set(eligibleReviewerIds)){
        if(id===excludedSelfId)continue;
        const fresh=await resolveCandidatePayload(id);
        const companyOk=!actor.companyId||fresh?.companyId===actor.companyId;
        const isLeader=Boolean(fresh&&(fresh.globalBusinessScope===true||fresh.roles?.some(r=>['admin','owner','super_admin'].includes(String(r).toLowerCase()))));
        if(fresh&&companyOk&&isLeader&&hasScope(fresh,'aftersales:approve'))authority.claimReviewerIds.push(id);
      }
      authority.claimReviewerIds=[...new Set(authority.claimReviewerIds)];
      authority.claimReviewerId=authority.claimReviewerIds[0];
    }else{
      try{const reviewerId=(await routing.resolveClaimLeader(actor.userId)).reviewerId;const user=reviewerId&&reviewerId!==excludedSelfId?await loadUserWithRoles(db,reviewerId):null;if(user&&user.status==='active'&&!user.deletedAt){let fresh:TokenPayload|null=null;try{fresh=await buildLoadedAuthTokenPayload(db,user,actor.companyId??null);}catch(error){if(!(error instanceof CompanyAccessError))throw error;}if(fresh&&hasScope(fresh,'aftersales:approve'))authority.claimReviewerId=reviewerId;}}catch(error:any){if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;}
      if(!authority.claimReviewerId&&actor.companyId&&eligibleReviewerIds){
        // Tenant general managers need not have the legacy ADMIN role. Require a
        // unique, currently granted company-wide approver; department supervisors
        // and ambiguous leadership must not become the claim leader by fallback.
        const candidates:string[]=[];
        for(const id of new Set(eligibleReviewerIds)){
          if(id===excludedSelfId)continue;
          const fresh=await resolveCandidatePayload(id);
          if(fresh&&fresh.companyId===actor.companyId&&fresh.globalBusinessScope===true&&hasScope({...fresh,roles:[]},'aftersales:approve'))candidates.push(id);
        }
        if(candidates.length===1){
          const companyRouting=createApprovalRoutingService({prisma:db,companyId:actor.companyId,eligibleReviewerIds:candidates});
          try{const id=(await companyRouting.resolveReviewerByDepartment(actor.userId))?.reviewerId;if(id&&candidates.includes(id))authority.claimReviewerId=id;}
          catch(error:any){if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;}
        }
      }
      if(authority.claimReviewerId)authority.claimReviewerIds=[authority.claimReviewerId];
    }
  }
  // 付款申请分档：每一档先找申请人所在部门主管，主管没有该档权限时上抬到总领导；
  // 审批人必须当前在职、同时持有付款申请审批权与该档权限，且不能是申请人本人。
  if(kind.startsWith('payable.request.')){
    const tiers={pay_lt5:'vouchers:approve:pay_lt5',pay_gt5:'vouchers:approve:pay_gt5',pay_new_supplier:'vouchers:approve:pay_new_supplier'} as const;
    const fresh=(id:string)=>{if(id===actor.userId||(eligibleReviewerIds&&!eligibleReviewerIds.includes(id)))return Promise.resolve(null);return resolveCandidatePayload(id);};
    const resolve=async(run:()=>Promise<{reviewerId:string}>)=>{try{return (await run()).reviewerId;}catch(error:any){if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;return undefined;}};
    const resolveChain=async(run:()=>Promise<{reviewerIds:string[]}>)=>{try{return (await run()).reviewerIds;}catch(error:any){if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;return [];}};
    const baseChain=await resolveChain(()=>routing.resolveReviewerChainByDepartment(actor.userId));let leader:string|undefined|null=null;
    authority.paymentTierReviewerIds={};
    for(const [level,scope] of Object.entries(tiers) as Array<[keyof typeof tiers,string]>){
      const qualified=async(id?:string)=>{const p=id?await fresh(id):null;return !!p&&hasScope(p,'finance:payment_request:approve' as any)&&hasScope(p,scope as any);};
      const tierIds:string[]=[];
      for(const id of baseChain)if(await qualified(id))tierIds.push(id);
      if(!tierIds.length){
        if(leader===null)leader=await resolve(()=>routing.resolveClaimLeader(actor.userId));
        if(await qualified(leader??undefined))tierIds.push(leader!);
      }
      if(!tierIds.length&&actor.companyId&&eligibleReviewerIds){
        // The legacy claim role route accepts ADMIN only; payment tiers also reach a qualified company general manager.
        // Keep the existing department/upper-manager rules, filtering by this tier before routing.
        const candidates:string[]=[];for(const id of eligibleReviewerIds)if(await qualified(id))candidates.push(id);
        if(candidates.length){
          const tierRouting=createApprovalRoutingService({prisma:db,companyId:actor.companyId,eligibleReviewerIds:candidates});
          const nextChain=await resolveChain(()=>tierRouting.resolveReviewerChainByDepartment(actor.userId));
          for(const id of nextChain)if(await qualified(id))tierIds.push(id);
        }
      }
      // 多级审批已签完一级后，若当前级原路由全部落在已签人身上，沿总领导/公司有效候选补充下一顺位接替人，防止剩余级死锁。
      const excludedSigners=options?.excludedReviewerIds?.length?new Set(options.excludedReviewerIds):undefined;
      if(excludedSigners&&tierIds.length>0&&tierIds.every(id=>excludedSigners.has(id))){
        if(leader===null)leader=await resolve(()=>routing.resolveClaimLeader(actor.userId));
        if(leader&&!excludedSigners.has(leader)&&await qualified(leader))tierIds.push(leader);
        if(!tierIds.some(id=>!excludedSigners.has(id))&&actor.companyId&&eligibleReviewerIds){
          const candidates:string[]=[];for(const id of eligibleReviewerIds)if(!excludedSigners.has(id)&&await qualified(id))candidates.push(id);
          if(candidates.length){
            const tierRouting=createApprovalRoutingService({prisma:db,companyId:actor.companyId,eligibleReviewerIds:candidates});
            const nextChain=await resolveChain(()=>tierRouting.resolveReviewerChainByDepartment(actor.userId));
            for(const id of nextChain)if(id&&!excludedSigners.has(id)&&await qualified(id))tierIds.push(id);
          }
        }
      }
      authority.paymentTierReviewerIds[level]=[...new Set(tierIds)];
    }
    // H1：首笔付款的金额档与首笔加签须由不同的人签。原路由让两级落到同一人时（主管没有该档、上抬到同一位总领导，
    // 或申请人本人就是主管），另给出本空间成员中当前合格持有该档权限的其他人（申请人已由 fresh 排除）；
    // 只在本次申请的两级确实冲突时由 mistPayables 并入该级名单，无冲突时原路由不变。决定时按原申请人重建，结果一致。
    const routed=authority.paymentTierReviewerIds,same=(a:string[]=[],b:string[]=[])=>a.length>0&&b.length>0&&new Set([...a,...b]).size<2;
    if(eligibleReviewerIds&&(same(routed.pay_lt5,routed.pay_new_supplier)||same(routed.pay_gt5,routed.pay_new_supplier))){
      const alternates:Partial<Record<keyof typeof tiers,string[]>>={};
      for(const [level,scope] of Object.entries(tiers) as Array<[keyof typeof tiers,string]>){
        alternates[level]=[];
        for(const id of eligibleReviewerIds){
          if((routed[level]||[]).includes(id))continue;
          const p=await fresh(id);if(p&&hasScope(p,'finance:payment_request:approve' as any)&&hasScope(p,scope as any))alternates[level]!.push(id);
        }
      }
      (authority as PaymentTierAuthority).paymentTierAlternateIds=alternates;
    }
  }
  // 风险关闭/豁免/带风险放行申请：直管上属优先待办，更高层主管/总经理始终容许主动审批；均须在职、持有风险处理权且非申请人本人。
  if(kind.startsWith('platform.risk.')){
    authority.riskReviewerIds=[];
    const qualifiedRisk=async(reviewerId:string)=>{
      if(!reviewerId||reviewerId===excludedSelfId)return false;
      const fresh=await resolveCandidatePayload(reviewerId);
      return !!fresh&&hasScope(fresh,'risk:write' as any);
    };
    if(inactiveRequesterId&&eligibleReviewerIds){
      for(const id of new Set(eligibleReviewerIds))if(await qualifiedRisk(id))authority.riskReviewerIds.push(id);
    }else{
      try{
        const chain=(await routing.resolveReviewerChainByDepartment(actor.userId)).reviewerIds;
        for(const reviewerId of chain)if(await qualifiedRisk(reviewerId))authority.riskReviewerIds.push(reviewerId);
      }catch(error:any){if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;}
      if(!authority.riskReviewerIds.length&&actor.companyId&&eligibleReviewerIds){
        const candidates:string[]=[];
        for(const id of new Set(eligibleReviewerIds))if(await qualifiedRisk(id))candidates.push(id);
        if(candidates.length){
          const companyRouting=createApprovalRoutingService({prisma:db,companyId:actor.companyId,eligibleReviewerIds:candidates});
          try{
            const chain=(await companyRouting.resolveReviewerChainByDepartment(actor.userId)).reviewerIds;
            for(const reviewerId of chain)if(reviewerId&&candidates.includes(reviewerId))authority.riskReviewerIds.push(reviewerId);
          }catch(error:any){if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;}
        }
      }
    }
    authority.riskReviewerIds=[...new Set(authority.riskReviewerIds)];
  }
  if(kind==='market.quotation.submit'||kind==='market.quotation.decide'){
    authority.businessReviewerIds=[];
    const qualifiedQuote=async(reviewerId:string)=>{
      if(!reviewerId||reviewerId===excludedSelfId)return false;
      const fresh=await resolveCandidatePayload(reviewerId);
      return !!fresh&&hasScope(fresh,'quotations:approve' as any);
    };
    if(inactiveRequesterId&&eligibleReviewerIds){
      for(const id of new Set(eligibleReviewerIds))if(await qualifiedQuote(id))authority.businessReviewerIds.push(id);
    }else{
      try{
        const resolved=await routing.resolveReviewerChainByDepartment(actor.userId);
        for(const reviewerId of resolved.reviewerIds)if(await qualifiedQuote(reviewerId))authority.businessReviewerIds.push(reviewerId);
      }catch(error:any){if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;}
      if(!authority.businessReviewerIds.length&&actor.companyId&&eligibleReviewerIds){
        const candidates:string[]=[];
        for(const id of new Set(eligibleReviewerIds))if(await qualifiedQuote(id))candidates.push(id);
        if(candidates.length){
          const companyRouting=createApprovalRoutingService({prisma:db,companyId:actor.companyId,eligibleReviewerIds:candidates});
          try{
            const chain=(await companyRouting.resolveReviewerChainByDepartment(actor.userId)).reviewerIds;
            for(const reviewerId of chain)if(reviewerId&&candidates.includes(reviewerId))authority.businessReviewerIds.push(reviewerId);
          }catch(error:any){if(error?.code!=='NO_REVIEWER_RESOLVED')throw error;}
        }
      }
    }
    authority.businessReviewerIds=[...new Set(authority.businessReviewerIds)];
    authority.businessReviewerId=authority.businessReviewerIds[0];
  }
  return authority;
}
