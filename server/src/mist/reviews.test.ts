import {getPlatformReviews} from '../shared/mistPlatform';
import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import path from 'node:path';
import {MistRepository} from './repository';import {MistPrivateFiles} from './files';import {MemoryMistDatabase,testActor,testAuthority,testContract} from './__tests__/support';
import { TEST_SIGNATURE } from './__tests__/signature';
import {CompanyAccessError} from '../auth/companyAccess';
const observed=vi.hoisted(()=>({requester:'',orderMain:undefined as boolean|undefined,calls:0,submitted:[] as any[],byDepartment:new Map<string,string[]>(),mainReviewers:['reviewer'],fabricReviewers:null as string[]|null,unavailable:new Set<string>(),companyDenied:new Set<string>(),buildFailure:null as Error|null,failure:null as Error|null}));
vi.mock('../auth/tokenHelpers',()=>({loadUserWithRoles:async(_db:any,id:string)=>observed.unavailable.has(id)?null:({id,status:'active',deletedAt:null}),buildLoadedAuthTokenPayload:async(_db:any,u:any)=>{if(observed.buildFailure)throw observed.buildFailure;if(observed.companyDenied.has(u.id))throw new CompanyAccessError('COMPANY_ACCESS_DENIED','成员已离开');return{userId:u.id,permissions:['approvals:write'],roles:[],departmentIds:[]};}}));
vi.mock('./context',()=>({mistApprovalAuthority:async(_db:any,actor:any,_kind?:string,_members?:string[],options?:{orderMain?:boolean;submittedOrderMain?:any})=>{
 observed.requester=actor.userId;observed.orderMain=options?.orderMain;observed.calls++;if(observed.failure)throw observed.failure;
 observed.submitted.push(options?.submittedOrderMain);const scoped=options?.submittedOrderMain&&observed.byDepartment.get(options.submittedOrderMain.source.departmentSnapshotId);
 const family=options?.submittedOrderMain?.source?.businessLine;
 return {supplier:{},businessReviewerId:'reviewer',orderReviewerIds:{garment:family&&family!=='garment'?[]:[...(scoped??observed.mainReviewers)],fabric:family&&family!=='fabric'?[]:[...(observed.fabricReviewers??scoped??observed.mainReviewers)]}};
}}));
let db:MemoryMistDatabase,auth:ReturnType<typeof testAuthority>,repo:MistRepository,dir:string,wid:string;
const task=()=>({id:'review-1',kind:'quotation' as const,entityId:'quote-1',title:'报价复核',requesterId:'owner',reviewerIds:['reviewer'],status:'pending' as const,submittedAt:'2026-10-13',requiredPermission:'approvals:write',target:{view:'quotations',id:'quote-1'},details:[{label:'金额',value:'100 USD'}],fileIds:[] as string[]});
beforeEach(async()=>{
 observed.mainReviewers=['reviewer'];observed.calls=0;observed.submitted=[];observed.byDepartment.clear();observed.fabricReviewers=null;observed.unavailable.clear();observed.companyDenied.clear();observed.buildFailure=null;observed.failure=null;
 dir=await mkdtemp(path.join(tmpdir(),'mist-review-'));db=new MemoryMistDatabase();auth=testAuthority();auth.users.set('reviewer',{active:true,permissions:['approvals:write']});
 const contract:any={...testContract,mistCommandPermission:(command:any)=>command.type==='order.governance.decide'?'orders:write':testContract.mistCommandPermission(command),getMistReviewTasks:(state:any)=>state.reviewTasks||[],applyMistCommand:(state:any,command:any,context:any)=>{if(!['market.quotation.decide','order.governance.decide'].includes(command.type))return testContract.applyMistCommand(state,command,context);const row=state.reviewTasks.find((t:any)=>t.entityId===command.payload.id&&t.status==='pending');if(context.actorId!=='reviewer'||(row.kind==='order'?!context.authority.orderReviewerIds.garment.includes('reviewer'):context.authority.businessReviewerId!=='reviewer'))throw new Error('Wrong authority');if(row.kind==='order'&&command.type!=='order.governance.decide')throw new Error('Wrong order decision command');row.status=command.payload.decision;row.details.push({label:'意见',value:command.payload.note});return{state,result:{id:command.payload.id}};}};
 repo=new MistRepository(db,contract,new MistPrivateFiles(dir),auth.authorize);const w=await repo.create(testActor(),{name:'Private'});wid=w.id;db.workspaces.get(wid).state.reviewTasks=[task()];db.workspaces.get(wid).state.reviewerIds=['reviewer'];
});
afterEach(async()=>{await rm(dir,{recursive:true,force:true});});
function seedMainReview(){
 auth.users.get('reviewer')!.permissions.push('orders:write');const row=db.workspaces.get(wid);
 row.state.orders=[{id:'order-1',type:'garment'}];row.state.reviewTasks=[{...task(),id:'order:round-1',kind:'order',entityId:'order-1',requiredPermission:'orders:write',target:{view:'orders/detail',id:'order-1'}}];return row;
}
function seedSubmittedMain(){
 const row=seedMainReview();row.companyId='company-a';db.companyMembers.push({companyId:'company-a',userId:'reviewer',status:'active'});
 const source={schemaVersion:1,mode:'organization',companyId:'company-a',businessLine:'garment',requesterId:'owner',departmentSnapshotId:'original-department'};
 row.state.orders[0].governance={rounds:[{id:'round-1',status:'pending',requesterId:'owner',reviewerIds:['reviewer'],approvalSource:source}]};return{row,source,actor:{...testActor('reviewer'),companyId:'company-a'}};
}
describe('server-bound submitted main provenance',()=>{
 it('keeps an old unversioned task read-only when the requester account exists but its company membership ended',async()=>{
  const{row,actor}=seedSubmittedMain();delete row.state.orders[0].governance.rounds[0].approvalSource;observed.companyDenied.add('owner');expect((await repo.listReviews(actor))[0].canDecide).toBe(false);await expect(repo.decideReview(actor,wid,'order:round-1',{requestId:'legacy-ended-member',expectedRevision:0,decision:'rejected',note:'不得执行'})).rejects.toMatchObject({code:'REQUESTER_UNAVAILABLE',status:409});expect(db.workspaces.get(wid).state.reviewTasks[0].status).toBe('pending');
 });
 it('does not mask a real requester directory failure as an ended membership',async()=>{
  const{row,actor}=seedSubmittedMain();delete row.state.orders[0].governance.rounds[0].approvalSource;observed.buildFailure=new Error('requester directory database unavailable');await expect(repo.listReviews(actor)).rejects.toThrow('requester directory database unavailable');
 });
 it('keeps an assigned pending task decidable after the original requester is unavailable',async()=>{
  const{actor,source}=seedSubmittedMain();observed.unavailable.add('owner');const list=await repo.listReviews(actor);expect(list[0].canDecide).toBe(true);expect(observed.submitted[0]).toEqual({source,reviewerIds:['reviewer']});expect(observed.requester).toBe('reviewer');
 });
 it.each(['review','command'])('passes the exact stored provenance through the %s decision entry without reloading an ended requester',async entry=>{
  const{actor,source}=seedSubmittedMain();observed.unavailable.add('owner');
  if(entry==='review')await repo.decideReview(actor,wid,'order:round-1',{requestId:'source-decision',expectedRevision:0,decision:'rejected',note:'请补充确认'});
  else await repo.execute(actor,wid,{requestId:'source-command',expectedRevision:0,command:{type:'order.governance.decide',payload:{id:'order-1',decision:'rejected',note:'请补充确认'}}});
  expect(observed.submitted.at(-1)).toEqual({source,reviewerIds:['reviewer']});expect(db.workspaces.get(wid).state.reviewTasks[0].status).toBe('rejected');
 });
 it('does not share authority between submissions from different original departments by the same requester',async()=>{
  const{row,source,actor}=seedSubmittedMain();row.state.orders.push({id:'order-2',type:'garment',governance:{rounds:[{id:'round-2',status:'pending',requesterId:'owner',reviewerIds:['reviewer'],approvalSource:{...source,departmentSnapshotId:'second-department'}}]}});row.state.reviewTasks.push({...row.state.reviewTasks[0],id:'order:round-2',entityId:'order-2'});observed.byDepartment.set('original-department',['reviewer']);observed.byDepartment.set('second-department',[]);
  const list=await repo.listReviews(actor);expect(list.find(r=>r.entityId==='order-1')?.canDecide).toBe(true);expect(list.find(r=>r.entityId==='order-2')?.canDecide).toBe(false);expect(observed.calls).toBe(2);
 });
 it('keeps the same requester and department separate when submitted reviews belong to different business lines',async()=>{
  const{row,source,actor}=seedSubmittedMain();row.state.orders.push({id:'fabric-order',type:'fabric',governance:{rounds:[{id:'fabric-round',status:'pending',requesterId:'owner',reviewerIds:['reviewer'],approvalSource:{...source,businessLine:'fabric'}}]}});row.state.reviewTasks.push({...row.state.reviewTasks[0],id:'order:fabric-round',entityId:'fabric-order'});const list=await repo.listReviews(actor);expect(list.every(r=>r.canDecide)).toBe(true);expect(observed.calls).toBe(2);
 });
 it.each([{companyId:'company-b'},{requesterId:'someone-else'},{businessLine:'fabric'},{schemaVersion:2}])('keeps invalid stored source %j read-only and rejects its decision without writes',async patch=>{
  const{row,actor}=seedSubmittedMain();Object.assign(row.state.orders[0].governance.rounds[0].approvalSource,patch);const before=structuredClone(row);expect((await repo.listReviews(actor))[0].canDecide).toBe(false);expect(observed.calls).toBe(0);await expect(repo.decideReview(actor,wid,'order:round-1',{requestId:'bad-source',expectedRevision:0,decision:'rejected',note:'不得执行'})).rejects.toMatchObject({status:409});expect(db.workspaces.get(wid)).toEqual(before);
 });
 it('does not treat a source supplied in the command payload as stored provenance',async()=>{
  const{row,actor}=seedSubmittedMain();delete row.state.orders[0].governance.rounds[0].approvalSource;observed.unavailable.add('owner');await expect(repo.execute(actor,wid,{requestId:'forged-source',expectedRevision:0,command:{type:'order.governance.decide',payload:{id:'order-1',decision:'rejected',note:'不得执行',approvalSource:{schemaVersion:1,mode:'organization',companyId:'company-a',businessLine:'garment',requesterId:'owner',departmentSnapshotId:'forged'}}}} as any)).rejects.toMatchObject({status:409});expect(db.workspaces.get(wid).state.reviewTasks[0].status).toBe('pending');
 });
});
it('makes a frozen main review read-only after current approval qualification is revoked, and allows a later valid restoration',async()=>{
 const row=seedMainReview(),before=structuredClone(row),receipts=db.receipts.size;
 expect((await repo.listReviews(testActor('reviewer')))[0].canDecide).toBe(true);
 observed.mainReviewers=[];const revoked=await repo.listReviews(testActor('reviewer'));
 expect(revoked[0]).toMatchObject({canDecide:false,reviewerIds:['reviewer'],status:'pending'});expect(observed.requester).toBe('owner');
 observed.mainReviewers=['reviewer'];expect((await repo.listReviews(testActor('reviewer')))[0].canDecide).toBe(true);
 expect(db.workspaces.get(wid)).toEqual(before);expect(db.receipts.size).toBe(receipts);
});
it('keeps an explicitly qualified main requester able to decide their own review',async()=>{
 const row=seedMainReview();row.state.reviewTasks[0].requesterId='reviewer';
 expect((await repo.listReviews(testActor('reviewer')))[0].canDecide).toBe(true);expect(observed.requester).toBe('reviewer');
});
it('uses the underlying order business line when current qualification differs between fabric and garment',async()=>{
 const row=seedMainReview();observed.fabricReviewers=[];row.state.orders.push({id:'fabric-order',type:'fabric'});row.state.reviewTasks.push({...row.state.reviewTasks[0],id:'order:fabric-round',entityId:'fabric-order',target:{view:'orders/detail',id:'fabric-order'}});
 const rows=await repo.listReviews(testActor('reviewer'));expect(rows.find(r=>r.entityId==='order-1')?.canDecide).toBe(true);expect(rows.find(r=>r.entityId==='fabric-order')?.canDecide).toBe(false);expect(observed.calls).toBe(1);
});
it.each(['missing-order','unavailable-requester'])('does not offer a pending main decision with %s',async(reason)=>{
 const row=seedMainReview();if(reason==='missing-order')row.state.orders=[];else observed.unavailable.add('owner');
 expect((await repo.listReviews(testActor('reviewer')))[0]).toMatchObject({canDecide:false,status:'pending'});
});
it('preserves processed main history without reauthorizing an unavailable old requester',async()=>{
 const row=seedMainReview();row.state.reviewTasks[0].status='approved';observed.unavailable.add('owner');observed.failure=new Error('must not resolve completed history');
 expect((await repo.listReviews(testActor('reviewer')))[0]).toMatchObject({canDecide:false,status:'approved',reviewerIds:['reviewer']});
});
it('does not turn an unexpected main qualification database failure into an ordinary read-only review',async()=>{
 seedMainReview();observed.failure=new Error('qualification database unavailable');
 await expect(repo.listReviews(testActor('reviewer'))).rejects.toThrow('qualification database unavailable');
});
it.each(['review','command'])('routes a new main amendment from its pending requester through the %s entry',async(entry)=>{
 const row=seedMainReview(),pending={...row.state.reviewTasks[0],requesterId:'new-owner'};
 row.state.reviewTasks=[{...pending,id:'order:old-round',status:'approved',requesterId:'old-owner'},pending];observed.unavailable.add('old-owner');
 if(entry==='review')await repo.decideReview(testActor('reviewer'),wid,pending.id,{requestId:'new-round-only',expectedRevision:0,decision:'approved',note:'Approve the current submitted amendment',signature:TEST_SIGNATURE});
 else{row.ownerId='reviewer';await repo.execute(testActor('reviewer'),wid,{requestId:'new-round-command',expectedRevision:0,command:{type:'order.governance.decide',payload:{id:'order-1',decision:'approved',note:'Approve the current submitted amendment'}},signature:TEST_SIGNATURE} as any);}
 expect(observed.requester).toBe('new-owner');expect(observed.orderMain).toBe(true);expect(db.workspaces.get(wid).state.reviewTasks.map((x:any)=>x.status)).toEqual(['approved','approved']);
});
describe('scoped cross-account Mist review',()=>{
 it('routes an order snapshot decision through the order command and replays it once across accounts',async()=>{auth.users.get('reviewer')!.permissions.push('orders:write');const row=db.workspaces.get(wid);row.state.orders=[{id:'order-1',type:'garment'}];row.state.reviewTasks=[{...task(),id:'order:round-1',kind:'order',entityId:'order-1',requiredPermission:'orders:write',target:{view:'orders/detail',id:'order-1'}}];const input={requestId:'order-decision',expectedRevision:0,decision:'approved' as const,note:'核对订单冻结条款',signature:TEST_SIGNATURE};const visible=await repo.listReviews(testActor('reviewer'));expect(visible[0]).toMatchObject({kind:'order',canDecide:true,target:{view:'orders/detail',id:'order-1'}});await repo.decideReview(testActor('reviewer'),wid,'order:round-1',input);expect((await repo.decideReview(testActor('reviewer'),wid,'order:round-1',input)).replayed).toBe(true);expect(db.workspaces.get(wid).state.reviewTasks[0].status).toBe('approved');expect(db.workspaces.get(wid).revision).toBe(1);await expect(repo.get(testActor('reviewer'),wid)).rejects.toMatchObject({status:404});});
 it('lists only assigned snapshots without exposing workspace state',async()=>{const list=await repo.listReviews(testActor('reviewer'));expect(list).toHaveLength(1);expect(list[0].details[0].value).toBe('100 USD');expect(list[0]).not.toHaveProperty('state');expect(await repo.listReviews(testActor('other'))).toEqual([]);});
 it('allows the assigned real actor to decide with authority anchored to requester',async()=>{const r=await repo.decideReview(testActor('reviewer'),wid,'review-1',{requestId:'decision-1',expectedRevision:0,decision:'approved',note:'同意当前冻结金额'});expect(r.receipt.revision).toBe(1);expect(observed.requester).toBe('owner');expect(db.workspaces.get(wid).state.reviewTasks[0].status).toBe('approved');});
 it('rejects unassigned actor and revoked approve scope',async()=>{const input={requestId:'one',expectedRevision:0,decision:'approved' as const,note:'同意'};await expect(repo.decideReview(testActor('other'),wid,'review-1',input)).rejects.toMatchObject({status:404});auth.users.get('reviewer')!.permissions=[];await expect(repo.decideReview(testActor('reviewer'),wid,'review-1',input)).rejects.toMatchObject({status:403});expect(db.workspaces.get(wid).revision).toBe(0);});
 it('replays the same decision exactly once and rejects altered input',async()=>{const input={requestId:'one',expectedRevision:0,decision:'approved' as const,note:'同意'};await repo.decideReview(testActor('reviewer'),wid,'review-1',input);expect((await repo.decideReview(testActor('reviewer'),wid,'review-1',input)).replayed).toBe(true);await expect(repo.decideReview(testActor('reviewer'),wid,'review-1',{...input,note:'变更意见'})).rejects.toMatchObject({status:409});expect(db.workspaces.get(wid).revision).toBe(1);});
 it('preserves the submitted snapshot after stale revision or receipt failure',async()=>{await expect(repo.decideReview(testActor('reviewer'),wid,'review-1',{requestId:'stale',expectedRevision:3,decision:'approved',note:'同意'})).rejects.toMatchObject({status:409});db.failReceipt=true;await expect(repo.decideReview(testActor('reviewer'),wid,'review-1',{requestId:'failed',expectedRevision:0,decision:'approved',note:'同意'})).rejects.toThrow();expect(db.workspaces.get(wid).state.reviewTasks[0].status).toBe('pending');});
 it('stale reviewer view merges after unrelated saves but refuses when the reviewed record itself changed',async()=>{
  db.workspaces.get(wid).state.notes=[];
  await repo.execute(testActor(),wid,{requestId:'unrelated',expectedRevision:0,command:{type:'notes.add',payload:{text:'别的记录'}} as any});
  const decided=await repo.decideReview(testActor('reviewer'),wid,'review-1',{requestId:'stale-ok',expectedRevision:0,decision:'approved',note:'同意'});
  expect(decided.receipt.revision).toBe(2);expect(db.workspaces.get(wid).state.reviewTasks[0].status).toBe('approved');
  expect(db.receipts.get(`${wid}:mist-revision:2`)).toMatchObject({result:{revision:2,keys:expect.any(Array)}});
  // 审批落库后，之前打开页面的人基于旧版本保存别的记录照样能合并（审批也记下了写入位置）。
  await expect(repo.execute(testActor(),wid,{requestId:'after',expectedRevision:1,command:{type:'notes.add',payload:{text:'再一条'}} as any})).resolves.toMatchObject({receipt:{revision:3}});
  db.workspaces.get(wid).state.reviewTasks.push({...task(),id:'review-2',entityId:'quote-2',target:{view:'quotations',id:'quote-2'}});
  db.workspaces.get(wid).state.reviewTasks[1].details=[{label:'金额',value:'120 USD'}];
  await repo.execute(testActor(),wid,{requestId:'touch',expectedRevision:3,command:{type:'notes.add',payload:{text:'x'}} as any});
  const row=db.workspaces.get(wid);row.state.reviewTasks[1].status='approved';row.revision=5;db.receipts.set(`${wid}:mist-revision:5`,{workspaceId:wid,requestId:'mist-revision:5',inputHash:'mist-revision-change-keys:v1',result:{revision:5,keys:[['k:reviewTasks','i:review-2']]}});
  row.state.reviewTasks[1].status='pending';
  await expect(repo.decideReview(testActor('reviewer'),wid,'review-2',{requestId:'stale-same',expectedRevision:4,decision:'approved',note:'同意'})).rejects.toMatchObject({code:'REVISION_CONFLICT',status:409});
 });
 it('returns only a decision actor own receipt',async()=>{await repo.decideReview(testActor('reviewer'),wid,'review-1',{requestId:'receipt',expectedRevision:0,decision:'rejected',note:'需要修改'});expect((await repo.reviewReceipt(testActor('reviewer'),wid,'receipt')).result.reviewId).toBe('review-1');await expect(repo.reviewReceipt(testActor('other'),wid,'receipt')).rejects.toMatchObject({status:404});});
 it('restricts evidence to frozen attachment IDs and assigned current permission',async()=>{const uploaded=await repo.upload(testActor(),wid,{requestId:'upload',expectedRevision:0},{bytes:Buffer.from('frozen evidence'),name:'evidence.txt',mimeType:'text/plain'});const id=uploaded.receipt.result.fileId||uploaded.receipt.result.id;db.workspaces.get(wid).state.reviewTasks[0].fileIds=[id];expect((await repo.reviewFile(testActor('reviewer'),wid,'review-1',id)).bytes.toString()).toBe('frozen evidence');await expect(repo.reviewFile(testActor('other'),wid,'review-1',id)).rejects.toMatchObject({status:404});await expect(repo.reviewFile(testActor('reviewer'),wid,'review-1','not-in-snapshot')).rejects.toMatchObject({status:404});});
});

it('uses the dedicated claim approval scope for assigned reviewers without granting the underlying business workspace',async()=>{
 const reviewerActor={...testActor('reviewer'),roles:[],authorizationLoaded:true};
 const snapshot=JSON.stringify({case:'CLM-2026-0001',kind:'ReturnRefund',amount:20,currency:'USD',quantity:1,unit:'件',destination:'Scrap',basis:'客户退件依据'});
 const tasks=getPlatformReviews({platform:{claims:[{id:'claim',code:'CLM-2026-0001',state:'Processing',dispositions:[{id:'disposition',kind:'ReturnRefund',state:'pending',reviewerId:'reviewer',requesterId:'owner',submittedAt:'2026-10-13',snapshot,fileIds:[]}]}],risks:[]}} as any);
 db.workspaces.get(wid).state.reviewTasks=tasks;auth.users.get('reviewer')!.permissions=['aftersales:approve'];
 const rows=await repo.listReviews(reviewerActor);expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({requiredPermission:'aftersales:approve',canDecide:true,title:'CLM-2026-0001 · 退货退款'});await expect(repo.get(reviewerActor,wid)).rejects.toMatchObject({status:404});
 auth.users.get('reviewer')!.permissions=['aftersales:write'];expect(await repo.listReviews(reviewerActor)).toEqual([]);
});

it('[Wave G2 P1-3] keeps a pending non-main review decidable via active reviewer fallback when the original requester leaves',async()=>{
 observed.unavailable.add('owner');
 const list=await repo.listReviews(testActor('reviewer'));
 expect(list).toHaveLength(1);
 expect(list[0]).toMatchObject({id:'review-1',kind:'quotation',canDecide:true});
 const decided=await repo.decideReview(testActor('reviewer'),wid,'review-1',{requestId:'fallback-non-main',expectedRevision:0,decision:'approved',note:'原申请人离职后由现审批人接续通过'});
 expect(decided.receipt.revision).toBe(1);
 expect(db.workspaces.get(wid).state.reviewTasks[0].status).toBe('approved');
});

it('[Wave G2 P1-4] blocks a revoked frozen reviewer from downloading pending reviewFile attachments while preserving completed history access',async()=>{
 seedMainReview();
 const uploaded=await repo.upload(testActor('owner'),wid,{requestId:'upload-rev-file',expectedRevision:0},{bytes:Buffer.from('confidential-order-pdf'),name:'po.pdf',mimeType:'application/pdf'});
 const fileId=String(uploaded.receipt.result.fileId||uploaded.receipt.result.id);
 db.workspaces.get(wid).state.reviewTasks[0].fileIds=[fileId];
 // Active main reviewer still allowed
 expect((await repo.reviewFile(testActor('reviewer'),wid,'order:round-1',fileId)).bytes.toString()).toBe('confidential-order-pdf');
 // Revoke main approval authority -> pending reviewFile must be denied (404)
 observed.mainReviewers=[];
 await expect(repo.reviewFile(testActor('reviewer'),wid,'order:round-1',fileId)).rejects.toMatchObject({status:404});
 // Once decided, frozen reviewerIds audit trail remains readable
 db.workspaces.get(wid).state.reviewTasks[0].status='approved';
 expect((await repo.reviewFile(testActor('reviewer'),wid,'order:round-1',fileId)).bytes.toString()).toBe('confidential-order-pdf');
});
