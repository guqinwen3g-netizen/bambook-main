import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import * as contract from '../shared/mistWorkspace';
import {MistRepository} from './repository';
import {MistPrivateFiles} from './files';
import {MemoryMistDatabase,testActor,testAuthority} from './__tests__/support';
vi.mock('./context',()=>({mistApprovalAuthority:async()=>({supplier:{}})}));
const now='2026-11-13T12:00:00Z',bytes=Buffer.from('Invoice VAT 10123.89; gross88000.00');
let directory:string,db:MemoryMistDatabase,auth:ReturnType<typeof testAuthority>,files:MistPrivateFiles,repo:MistRepository,wid:string,original:any,copy:any,ordinary:any;
const core={...contract,getMistReviewTasks:(state:any)=>state.reviewTasks||[]};
const actor=(id='owner')=>({...testActor(id),roles:[]});
const state=()=>db.workspaces.get(wid).state as contract.MistState;
beforeEach(async()=>{
 directory=await mkdtemp(path.join(tmpdir(),'mist-file-private-repo-'));db=new MemoryMistDatabase();auth=testAuthority();
 auth.users.get('owner')!.permissions.push('products:read','invoices:read','vouchers:read');
 auth.users.set('reader',{active:true,permissions:['products:read','invoices:read','vouchers:read','approvals:write']});
 files=new MistPrivateFiles(directory);repo=new MistRepository(db,core,files,auth.authorize,()=>new Date(now));wid=(await repo.create(actor(),{name:'File privacy',seed:'empty'})).id;
 original=await files.write(wid,{bytes,name:'tax-source.txt',mimeType:'text/plain'},now);copy={...await files.write(wid,{bytes,name:'shared-proof.txt',mimeType:'text/plain'},now),uploadedBy:'owner'};ordinary=await files.write(wid,{bytes:Buffer.alloc(bytes.length,65),name:'contract.txt',mimeType:'text/plain'},now);
 const s=state();s.memberIds=['reader'];s.files=[original,copy,ordinary];s.market.products=[{id:'product',sku:'P',name:'Product',category:'garment',cost:'0',refPrice:'0',currency:'CNY',unit:'件',status:'active',supplierId:'',supplierCode:'',color:'',composition:'',specification:'',season:'',note:'',fileIds:[copy.id,ordinary.id],customerCodes:[],specs:{},createdAt:now,updatedAt:now}];
 s.payables!.bills=[{id:'bill',code:'AP',supplierId:'supplier',supplier:'Supplier',invoiceType:'vat-special',invoiceNo:'INV',invoiceDate:'2026-11-13',currency:'CNY',amount:88000,taxAmount:10123.89,taxRate:'13%',lines:[],terms:[],due:'2026-11-13',dueBasis:'Contract',fileIds:[original.id],note:'Tax10123.89',state:'open',registeredAt:now,registeredBy:'Finance'}];
 (s as any).reviewTasks=[{id:'review',kind:'quotation',entityId:'quote',title:'Review',requesterId:'owner',reviewerIds:['reader'],status:'pending',submittedAt:now,requiredPermission:'approvals:write',target:{view:'quotations',id:'quote'},details:[],fileIds:[copy.id,ordinary.id]}];(s as any).reviewerIds=['reader'];
});
afterEach(async()=>{await rm(directory,{recursive:true,force:true});});
it('denies the original and uploaded alias in metadata, download and text, including a new storage/repository instance',async()=>{
 const fresh=new MistRepository(db,core,new MistPrivateFiles(directory),auth.authorize,()=>new Date(now));
 for(const repository of [repo,fresh]){
  const view=await repository.get(actor('reader'),wid);expect(view.state.files.map(f=>f.id)).not.toContain(copy.id);expect(view.state.files.map(f=>f.id)).toContain(ordinary.id);
  await expect(repository.download(actor('reader'),wid,original.id)).rejects.toMatchObject({status:404});await expect(repository.download(actor('reader'),wid,copy.id)).rejects.toMatchObject({status:404});await expect(repository.fileText(actor('reader'),wid,copy.id)).rejects.toMatchObject({status:404});
  expect((await repository.download(actor('reader'),wid,ordinary.id)).bytes).toEqual(Buffer.alloc(bytes.length,65));
 }
 expect(db.workspaces.get(wid).revision).toBe(0);expect(state().payables!.bills[0].note).toBe('Tax10123.89');
});
it('applies the same restriction to an assigned review while preserving its ordinary evidence',async()=>{
 const rows=await repo.listReviews(actor('reader'));expect(rows[0].files.map(f=>f.id)).toEqual([ordinary.id]);await expect(repo.reviewFile(actor('reader'),wid,'review',copy.id)).rejects.toMatchObject({status:404});expect((await repo.reviewFile(actor('reader'),wid,'review',ordinary.id)).bytes).toEqual(Buffer.alloc(bytes.length,65));
 auth.users.get('reader')!.permissions.push('sensitive:tax_base');expect((await repo.listReviews(actor('reader')))[0].files.map(f=>f.id)).toContain(copy.id);expect((await repo.reviewFile(actor('reader'),wid,'review',copy.id)).bytes).toEqual(bytes);
});
it('rejects restricted duplicate uploads before writing and preserves authorized upload/read access after a current grant change',async()=>{
 const count=(await readdir(path.join(directory,wid))).length;
 await expect(repo.upload(actor(),wid,{requestId:'denied-copy',expectedRevision:0},{bytes,name:'new-name.txt',mimeType:'text/plain'})).rejects.toMatchObject({status:403});expect((await readdir(path.join(directory,wid))).length).toBe(count);expect(db.workspaces.get(wid).revision).toBe(0);
 auth.users.get('owner')!.permissions.push('sensitive:tax_base');const added=await repo.upload(actor(),wid,{requestId:'allowed-copy',expectedRevision:0},{bytes,name:'new-name.txt',mimeType:'text/plain'});expect((await repo.download(actor(),wid,added.receipt.result.fileId as string)).bytes).toEqual(bytes);
 auth.users.get('owner')!.permissions=auth.users.get('owner')!.permissions.filter(p=>p!=='sensitive:tax_base');await expect(repo.download(actor(),wid,copy.id)).rejects.toMatchObject({status:404});
});
it('honors a bounded agent ceiling on the standard text path even when its underlying owner has tax permission',async()=>{
 auth.users.get('owner')!.permissions.push('sensitive:tax_base');const agent={...actor(),actorKind:'agent',agentSessionId:'agent-session',agentMode:'read',agentWorkspaceId:wid,permissionCeiling:['products:read','invoices:read']} as any;
 await expect(repo.fileText(agent,wid,copy.id)).rejects.toMatchObject({status:404});expect((await repo.download(actor(),wid,copy.id)).bytes).toEqual(bytes);expect(db.workspaces.get(wid).revision).toBe(0);
});
it('W121: fails closed in privateTaskFiles when a task attachment lacks sha256 or has mismatched storageKey even at same size as a sensitive file',async()=>{
 auth.users.get('owner')!.permissions.push('ai:chat');
 repo.setPlatformTaskRuntime(()=>true,async a=>({...actor('owner'),...a,roles:[]}));
 const {createHash,randomUUID}=await import('node:crypto');
 const makeServiceCred=(w:string,i:string,k:string)=>`bma1_${w}_${i}_${k}_${'a'.repeat(43)}`;
 const makeTaskCred=(w:string,t:string,r:string,n:string)=>`bmt1_${w}_${t}_${r}_${createHash('sha256').update(n).digest('base64url')}`;
 const task=await repo.assignPersonalAgentTask(
  actor('owner'),wid,
  {requestId:randomUUID(),name:'Attachment check',instructions:'Read attached note'},
  makeServiceCred,undefined,
  [{bytes:Buffer.alloc(bytes.length,65),name:'note.txt',mimeType:'text/plain'}],
 );
 const [job]=await repo.duePlatformTasks(Date.now(),5);
 const leaseActor=await repo.claimPlatformTask(job,'worker-w121',makeTaskCred);
 expect(leaseActor).not.toBeNull();
 const fileId=task.attachments![0].id;
 const receiptKey=[...db.receipts.keys()].find(k=>k.endsWith(`:mist-revision:agent-task:${task.id}`))!;
 const originalAtt=structuredClone(db.receipts.get(receiptKey).result.__agentTask.attachments[0]);
 // Sanity check: valid ordinary attachment with matching sha256 and storageKey succeeds
 expect((await repo.fileText(leaseActor!,wid,fileId)).file.id).toBe(fileId);
 // 1) Missing sha256 at the same size as the sensitive VAT invoice must be rejected fail-closed with 403
 const {sha256:_drop,...withoutSha}=originalAtt;
 db.receipts.get(receiptKey).result.__agentTask.attachments=[withoutSha];
 await expect(repo.fileText(leaseActor!,wid,fileId)).rejects.toMatchObject({status:403,code:'FORBIDDEN'});
 // 2) Malformed sha256 must also be rejected fail-closed
 db.receipts.get(receiptKey).result.__agentTask.attachments=[{...originalAtt,sha256:'not-a-sha256'}];
 await expect(repo.fileText(leaseActor!,wid,fileId)).rejects.toMatchObject({status:403,code:'FORBIDDEN'});
 // 3) Mismatched storageKey must also be rejected fail-closed
 db.receipts.get(receiptKey).result.__agentTask.attachments=[{...originalAtt,storageKey:`other/${fileId}`}];
 await expect(repo.fileText(leaseActor!,wid,fileId)).rejects.toMatchObject({status:403,code:'FORBIDDEN'});
});
it('W122: denies procurement p.fileIds, revisionHistory, document snapshot contract.fileIds (even without persisted sha256) and sha256 copies across list/download/preview/text/review/upload while preserving authorized roles and receipt/QC photos',async()=>{
 const poBytes=Buffer.from('PO-CONTRACT-SECRET-PRICE-123.45');
 const revBytes=Buffer.from('PO-REVISION-SECRET-PRICE-129.00');
 const docSnapBytes=Buffer.from('PO-DOC-SNAPSHOT-ONLY-PRICE-131.50');
 const pngBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
 // Distinct 1x1 PNG (extra benign metadata byte) so thumb preview is solely tied to docSnapOnlyImg
 const docSnapPngBytes=Buffer.concat([pngBytes,Buffer.from([0])]);
 const poFile=await files.write(wid,{bytes:poBytes,name:'po-contract.txt',mimeType:'text/plain'},now);
 const poCopy={...await files.write(wid,{bytes:poBytes,name:'harmless-copy.txt',mimeType:'text/plain'},now),uploadedBy:'reader'};
 const revFile=await files.write(wid,{bytes:revBytes,name:'po-rev1.txt',mimeType:'text/plain'},now);
 const revImg=await files.write(wid,{bytes:pngBytes,name:'po-rev-scan.png',mimeType:'image/png'},now,{previews:false});
 const revImgCopy={...await files.write(wid,{bytes:pngBytes,name:'product-thumb.png',mimeType:'image/png'},now,{previews:false}),uploadedBy:'reader'};
 const docSnapOnly=await files.write(wid,{bytes:docSnapBytes,name:'po-doc-snap-only.txt',mimeType:'text/plain'},now);
 const docSnapOnlyImg=await files.write(wid,{bytes:docSnapPngBytes,name:'po-doc-snap-only.png',mimeType:'image/png'},now,{previews:false});
 // Remove persisted sha256 on docSnapOnly files to verify runtime content-hash enforcement from disk bytes
 delete (docSnapOnly as any).sha256;
 delete (docSnapOnlyImg as any).sha256;
 const receiptFile=await files.write(wid,{bytes:Buffer.alloc(poBytes.length,82),name:'receipt-slip.txt',mimeType:'text/plain'},now);
 const qcFile=await files.write(wid,{bytes:Buffer.alloc(revBytes.length,81),name:'qc-photo.txt',mimeType:'text/plain'},now);
 const s=state();
 s.files.push(poFile,poCopy,revFile,revImg,revImgCopy,docSnapOnly,docSnapOnlyImg,receiptFile,qcFile);
 s.market.products[0].fileIds.push(poCopy.id,revImgCopy.id);
 s.fulfillment.purchases=[{
  id:'po-w122',code:'PO-W122',orderId:'o-1',lineId:'l-1',kind:'material',domain:'fabric',supplierId:'sup-1',supplier:'Sup',
  description:'Fabric',quantity:100,unit:'m',price:123.45,currency:'USD',due:'2026-12-30',terms:'TT',destination:'WH',note:'',
  fileIds:[poFile.id],state:'approved',requesterId:'owner',createdBy:'owner',createdAt:now,reviewerIds:[],configVersions:{},received:0,
  revisionHistory:[{revision:1,submittedAt:now,requesterId:'owner',reviewerIds:[],configVersions:{},snapshot:{orderId:'o-1',lineId:'l-1',kind:'material',supplierId:'sup-1',supplier:'Sup',description:'Fabric',quantity:100,unit:'m',price:129,currency:'USD',due:'2026-12-30',terms:'TT',destination:'WH',note:'',fileIds:[revFile.id,revImg.id]}}],
  documents:[{
   id:'doc-w122',purchaseId:'po-w122',revision:1,fileId:poFile.id,fileName:'PO-W122-V1.pdf',sha256:'b'.repeat(64),bytes:poBytes.length,snapshotFingerprint:'fp-w122',generatedAt:now,generatedBy:'owner',
   snapshot:{
    purchaseId:'po-w122',code:'PO-W122',revision:1,templateVersion:1,date:'2026-11-13',
    issuer:{legalName:'',englishName:'',address:'',englishAddress:'',phone:'',email:'',taxId:''},
    supplier:{name:'Sup',address:''},orderCode:'SO-1',style:'S1',total:'12345.00',generatedAt:now,generatedBy:'owner',generatedById:'owner',
    contract:{orderId:'o-1',lineId:'l-1',kind:'material',supplierId:'sup-1',supplier:'Sup',description:'Fabric',quantity:100,unit:'m',price:131.5,currency:'USD',due:'2026-12-30',terms:'TT',destination:'WH',note:'',fileIds:[docSnapOnly.id,docSnapOnlyImg.id]},
   },
  }],
 } as any];
 s.fulfillment.receipts=[{id:'rc-w122',purchaseId:'po-w122',quantity:10,rejected:0,destination:'warehouse',location:'WH',date:'2026-11-13',evidence:'SLIP',fileIds:[receiptFile.id],actor:'wh',createdAt:now}];
 s.fulfillment.qcReports=[{id:'qc-w122',taskId:'t-1',result:'pass',report:'OK',opinion:'OK',measurements:[],fileIds:[qcFile.id],reviewer:'qc',reviewedAt:now}];
 (s as any).reviewTasks=[{id:'review-w122',kind:'procurement',entityId:'po-w122',title:'PO Review',requesterId:'owner',reviewerIds:['reader'],status:'pending',submittedAt:now,requiredPermission:'approvals:write',target:{view:'procurement',id:'po-w122'},details:[],fileIds:[poFile.id,poCopy.id,revFile.id,revImgCopy.id,docSnapOnly.id,docSnapOnlyImg.id,receiptFile.id]}];
 // Unauthorized read-only role (no procurement:write, no reports:admin)
 auth.users.set('reader',{active:true,permissions:['products:read','procurement:read','qc:read','inventory:read','approvals:write']});
 const fresh=new MistRepository(db,core,new MistPrivateFiles(directory),auth.authorize,()=>new Date(now));
 for(const repository of [repo,fresh]){
  const view=await repository.get(actor('reader'),wid);
  const listed=view.state.files.map(f=>f.id);
  expect((view.state.fulfillment.purchases[0] as any).documents[0]).toMatchObject({fileName:'',sha256:'',bytes:0,snapshotFingerprint:''});
  for(const deniedId of [poFile.id,poCopy.id,revFile.id,revImg.id,revImgCopy.id,docSnapOnly.id,docSnapOnlyImg.id]){
   expect(listed).not.toContain(deniedId);
   await expect(repository.download(actor('reader'),wid,deniedId)).rejects.toMatchObject({status:404});
   await expect(repository.fileText(actor('reader'),wid,deniedId)).rejects.toMatchObject({status:404});
  }
  await expect(repository.download(actor('reader'),wid,revImg.id,'thumb')).rejects.toMatchObject({status:404});
  await expect(repository.download(actor('reader'),wid,revImgCopy.id,'thumb')).rejects.toMatchObject({status:404});
  await expect(repository.download(actor('reader'),wid,docSnapOnlyImg.id,'thumb')).rejects.toMatchObject({status:404});
  expect(listed).toContain(receiptFile.id);
  expect(listed).toContain(qcFile.id);
  expect((await repository.download(actor('reader'),wid,receiptFile.id)).bytes).toEqual(Buffer.alloc(poBytes.length,82));
  expect((await repository.download(actor('reader'),wid,qcFile.id)).bytes).toEqual(Buffer.alloc(revBytes.length,81));
 }
 // Review route also strips procurement attachments and copies while keeping ordinary receipt evidence
 const reviews=await repo.listReviews(actor('reader'));
 expect(reviews.find(r=>r.id==='review-w122')!.files.map(f=>f.id)).toEqual([receiptFile.id]);
 await expect(repo.reviewFile(actor('reader'),wid,'review-w122',poFile.id)).rejects.toMatchObject({status:404});
 await expect(repo.reviewFile(actor('reader'),wid,'review-w122',revFile.id)).rejects.toMatchObject({status:404});
 await expect(repo.reviewFile(actor('reader'),wid,'review-w122',poCopy.id)).rejects.toMatchObject({status:404});
 await expect(repo.reviewFile(actor('reader'),wid,'review-w122',docSnapOnly.id)).rejects.toMatchObject({status:404});
 await expect(repo.reviewFile(actor('reader'),wid,'review-w122',docSnapOnlyImg.id)).rejects.toMatchObject({status:404});
 // Duplicate upload of p.fileIds, revisionHistory or documents[].snapshot.contract.fileIds content by unauthorized actor is rejected with 403 (keep products:write so the error comes from filePrivacy, not missing upload perm)
 auth.users.get('owner')!.permissions=['products:read','products:write','procurement:read','invoices:read','vouchers:read'];
 await expect(repo.upload(actor('owner'),wid,{requestId:'w122-dup-po',expectedRevision:0},{bytes:poBytes,name:'dup-po.txt',mimeType:'text/plain'})).rejects.toMatchObject({status:403,message:expect.stringContaining('受权限限制')});
 await expect(repo.upload(actor('owner'),wid,{requestId:'w122-dup-rev',expectedRevision:0},{bytes:revBytes,name:'dup-rev.txt',mimeType:'text/plain'})).rejects.toMatchObject({status:403,message:expect.stringContaining('受权限限制')});
 await expect(repo.upload(actor('owner'),wid,{requestId:'w122-dup-docsnap',expectedRevision:0},{bytes:docSnapBytes,name:'dup-docsnap.txt',mimeType:'text/plain'})).rejects.toMatchObject({status:403,message:expect.stringContaining('受权限限制')});
 await expect(repo.upload(actor('owner'),wid,{requestId:'w122-dup-docsnap-img',expectedRevision:0},{bytes:docSnapPngBytes,name:'dup-docsnap.png',mimeType:'image/png'})).rejects.toMatchObject({status:403,message:expect.stringContaining('受权限限制')});
 // Authorized roles: procurement:write and reports:admin (with suppliers:read) pass all 6 channels (get/download/thumb/fileText/reviewFile/upload)
 let expectedRev=0;
 for(const scope of ['procurement:write','reports:admin']){
  auth.users.set('reader',{active:true,permissions:['products:read','procurement:read','suppliers:read','qc:read','inventory:read','approvals:write',scope]});
  auth.users.get('owner')!.permissions=['products:read','products:write','procurement:read','suppliers:read','invoices:read','vouchers:read',scope];
  const view=await repo.get(actor('reader'),wid);
  const listed=view.state.files.map(f=>f.id);
  expect((view.state.fulfillment.purchases[0] as any).documents[0]).toMatchObject({fileName:'PO-W122-V1.pdf',sha256:'b'.repeat(64),bytes:poBytes.length,snapshotFingerprint:'fp-w122'});
  for(const id of [poFile.id,poCopy.id,revFile.id,revImgCopy.id,docSnapOnly.id,docSnapOnlyImg.id]){
   expect(listed).toContain(id);
  }
  expect((await repo.download(actor('reader'),wid,poFile.id)).bytes).toEqual(poBytes);
  expect((await repo.download(actor('reader'),wid,revFile.id)).bytes).toEqual(revBytes);
  expect((await repo.download(actor('reader'),wid,poCopy.id)).bytes).toEqual(poBytes);
  expect((await repo.download(actor('reader'),wid,docSnapOnly.id)).bytes).toEqual(docSnapBytes);
  expect((await repo.download(actor('reader'),wid,docSnapOnlyImg.id)).bytes).toEqual(docSnapPngBytes);
  expect((await repo.download(actor('reader'),wid,docSnapOnlyImg.id,'thumb')).bytes.length).toBeGreaterThan(0);
  expect((await repo.fileText(actor('reader'),wid,docSnapOnly.id)).text).toContain('PO-DOC-SNAPSHOT-ONLY-PRICE-131.50');
  expect((await repo.reviewFile(actor('reader'),wid,'review-w122',docSnapOnly.id)).bytes).toEqual(docSnapBytes);
  expect((await repo.reviewFile(actor('reader'),wid,'review-w122',docSnapOnlyImg.id)).bytes).toEqual(docSnapPngBytes);
  const uploaded=await repo.upload(actor('owner'),wid,{requestId:`w122-allow-docsnap-${scope}`,expectedRevision:expectedRev},{bytes:docSnapBytes,name:`allowed-docsnap-${scope}.txt`,mimeType:'text/plain'});
  expect((await repo.download(actor('owner'),wid,uploaded.receipt.result.fileId as string)).bytes).toEqual(docSnapBytes);
  expectedRev++;
 }
});
