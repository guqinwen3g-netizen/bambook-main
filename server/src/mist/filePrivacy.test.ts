import {beforeEach,afterEach,it,expect} from 'vitest';
import {mkdtemp,readdir,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import type {TokenPayload} from '../auth/service';
import {createMistState} from '../shared/mistWorkspace';
import {MistPrivateFiles} from './files';
import {prepareFilePrivacy,procurementDocumentFileIds,restrictedSensitiveFiles,restrictedUploadContent,taxOriginalFileIds} from './filePrivacy';
import {projectState} from './access';
let directory:string,files:MistPrivateFiles;const workspaceId=randomUUID(),now='2026-11-13T12:00:00Z';
const actor=(id='reader',tax=false):TokenPayload=>({userId:id,displayName:id,roles:[],departmentIds:[],permissions:['products:read','invoices:read','vouchers:read',...(tax?['sensitive:tax_base']:[])]} as TokenPayload);
const empty=()=>createMistState({id:randomUUID,now,actorName:'owner'} as any,'empty');
beforeEach(async()=>{directory=await mkdtemp(path.join(tmpdir(),'mist-file-privacy-'));files=new MistPrivateFiles(directory);});
afterEach(async()=>{await rm(directory,{recursive:true,force:true});});
it('computes new file identity from actual bytes, ignores a caller digest and retains it across a cold store',async()=>{
 const bytes=Buffer.from('ordinary source'),sha256=createHash('sha256').update(bytes).digest('hex');
 const file=await files.write(workspaceId,{bytes,name:'proof.txt',mimeType:'text/plain',sha256:'0'.repeat(64)} as any,now);
 expect(file.sha256).toBe(sha256);const cold=new MistPrivateFiles(directory);
 expect(await cold.digest(workspaceId,file)).toBe(sha256);expect(await cold.read(workspaceId,file)).toEqual(bytes);
});
it('rejects same-size source tampering before returning original bytes',async()=>{
 const file=await files.write(workspaceId,{bytes:Buffer.from('original'),name:'proof.txt',mimeType:'text/plain'},now);
 await writeFile(path.join(directory,workspaceId,file.id),'tampered');
 await expect(new MistPrivateFiles(directory).read(workspaceId,file)).rejects.toMatchObject({status:404,code:'FILE_NOT_FOUND'});
});
async function fixture(){
 const state=empty(),bytes=Buffer.from('VAT amount 10123.89; source invoice');
 const original=await files.write(workspaceId,{bytes,name:'vat.txt',mimeType:'text/plain'},now),copy=await files.write(workspaceId,{bytes,name:'payment-proof.pdf',mimeType:'application/pdf'},now),ordinary=await files.write(workspaceId,{bytes:Buffer.alloc(bytes.length,65),name:'contract.txt',mimeType:'text/plain'},now);
 const seal=await files.write(workspaceId,{bytes:Buffer.from('seal-image'),name:'seal.png',mimeType:'application/octet-stream'},now),sealCopy=await files.write(workspaceId,{bytes:Buffer.from('seal-image'),name:'logo.png',mimeType:'application/octet-stream'},now);
 state.files=[original,{...copy,uploadedBy:'reader'},ordinary,seal,sealCopy];state.market.products=[{id:'product',fileIds:[copy.id,ordinary.id,sealCopy.id]} as any];
 state.payables!.bills=[{id:'bill',code:'AP',supplierId:'supplier',supplier:'Supplier',invoiceType:'vat-special',invoiceNo:'INV',invoiceDate:'2026-11-13',currency:'CNY',amount:88000,taxAmount:10123.89,taxRate:'13%',lines:[],terms:[],due:'2026-11-13',dueBasis:'Contract',fileIds:[original.id],note:'Tax10123.89',state:'open',registeredAt:now,registeredBy:'Finance',invoiceTypeHistory:[{invoiceType:'vat-special',fileIds:[original.id],reason:'Tax10123.89',at:now,actor:'Finance',actorId:'finance'}]}];
 state.seals=[{id:'seal',fileId:seal.id,userIds:['signer'],name:'Company',kind:'company',status:'active',createdAt:now,createdBy:'owner'} as any];
 return{state,bytes,original,copy,ordinary,seal,sealCopy};
}
it('denies byte-identical renamed copies despite a visible reference/uploader, keeps unrelated same-size data, and does not rewrite state',async()=>{
 const f=await fixture();for(const file of f.state.files)delete file.sha256;
 const before=structuredClone(f.state),cold=new MistPrivateFiles(directory),privacy=await prepareFilePrivacy(cold,workspaceId,f.state);
 const projected=projectState(f.state,actor(),empty,'owner',undefined,privacy).state;
 expect(projected.files.map(x=>x.id)).not.toContain(f.original.id);expect(projected.files.map(x=>x.id)).not.toContain(f.copy.id);expect(projected.files.map(x=>x.id)).toContain(f.ordinary.id);
 expect(projected.payables!.bills[0]).toMatchObject({amount:88000,taxAmount:0,taxRate:'',note:'',taxMasked:true});expect(projected.payables!.bills[0].invoiceTypeHistory![0].reason).toBe('');expect(f.state).toEqual(before);
 expect(restrictedUploadContent(f.state,actor(),'owner',privacy,privacy.digests.get(f.copy.id)!,f.copy.size)).toBe(true);
 expect(restrictedUploadContent(f.state,actor(),'owner',privacy,privacy.digests.get(f.ordinary.id)!,f.ordinary.size)).toBe(false);
});
it('preserves authorized tax access and applies a lower current ceiling without caching a permission decision',async()=>{
 const f=await fixture(),privacy=await prepareFilePrivacy(files,workspaceId,f.state),finance=actor('finance',true);
 expect(restrictedSensitiveFiles(f.state,finance,'owner',privacy).has(f.copy.id)).toBe(false);
 expect(projectState(f.state,finance,empty,'owner',undefined,privacy).state.payables!.bills[0].note).toBe('Tax10123.89');
 expect(restrictedSensitiveFiles(f.state,{...finance,permissionCeiling:['products:read','invoices:read']},'owner',privacy).has(f.copy.id)).toBe(true);
});
it('inherits original-seal restrictions for copies, keeps designated users/maintainers, and never serves raw seals through an agent or review route',async()=>{
 const f=await fixture(),privacy=await prepareFilePrivacy(files,workspaceId,f.state);
 expect(restrictedSensitiveFiles(f.state,actor(),'owner',privacy).has(f.sealCopy.id)).toBe(true);
 expect(restrictedSensitiveFiles(f.state,actor('signer'),'owner',privacy).has(f.sealCopy.id)).toBe(false);
 expect(restrictedSensitiveFiles(f.state,actor('owner'),'owner',privacy).has(f.sealCopy.id)).toBe(false);
 expect(restrictedSensitiveFiles(f.state,{...actor('owner',true),actorKind:'agent'} as any,'owner',privacy).has(f.sealCopy.id)).toBe(true);
 expect(restrictedSensitiveFiles(f.state,actor('owner',true),'owner',privacy,true).has(f.sealCopy.id)).toBe(true);
});
it('uses current sensitivity when projecting older source snapshots',async()=>{
 const f=await fixture(),prior=structuredClone(f.state);prior.payables!.bills=[];prior.seals=[];
 const privacy=await prepareFilePrivacy(files,workspaceId,f.state);
 expect(restrictedSensitiveFiles(prior,actor(),'owner',{...privacy,current:f.state}).has(f.copy.id)).toBe(true);
});
it('hides tax-specific free-text explanations while retaining ordinary bill notes and operation identities',async()=>{
 const f=await fixture(),s=f.state;s.payables!.bills[0].state='void';s.payables!.bills[0].voided={at:now,actor:'Finance',reason:'Tax10123.89'};
 s.payables!.bills.push({...s.payables!.bills[0],id:'ordinary-bill',invoiceType:'commercial',taxAmount:0,taxRate:'',fileIds:[],invoiceTypeHistory:undefined,note:'Delivery checked',voided:undefined});
 s.exportRebate={rates:[],claims:[{id:'claim',code:'RC',note:'Tax10123.89',taxable:77876.11,expected:10123.89,fileIds:[],lines:[],receipts:[],approved:{date:'2026-11-13',amount:10123.89,ref:'REF',reason:'Tax10123.89',at:now,actor:'Finance'},state:'approved'} as any]};
 const before=structuredClone(s),privacy=await prepareFilePrivacy(files,workspaceId,s),reader={...actor(),permissions:[...actor().permissions,'tax:read']};
 const next=projectState(s,reader,empty,'owner',undefined,privacy).state;
 expect(next.payables!.bills[0].voided).toEqual({at:now,actor:'Finance',reason:''});expect(next.payables!.bills[1].note).toBe('Delivery checked');
 expect(next.exportRebate!.claims[0]).toMatchObject({note:'',taxable:0,expected:0,approved:{amount:0,reason:'',actor:'Finance',ref:'REF'}});expect(s).toEqual(before);
});
it('does not fail open when a needed original cannot be verified, and does not deny different-size ordinary data',async()=>{
 const f=await fixture();for(const file of f.state.files)delete file.sha256;
 await files.remove(workspaceId,f.original);const cold=new MistPrivateFiles(directory),privacy=await prepareFilePrivacy(cold,workspaceId,f.state),denied=restrictedSensitiveFiles(f.state,actor(),'owner',privacy);
 expect(privacy.unavailable.has(f.original.id)).toBe(true);expect(denied.has(f.copy.id)).toBe(true);expect(denied.has(f.ordinary.id)).toBe(true);
 const small=await cold.write(workspaceId,{bytes:Buffer.from('ordinary'),name:'other.txt',mimeType:'text/plain'},now);f.state.files.push(small);expect(restrictedSensitiveFiles(f.state,actor(),'owner',privacy).has(small.id)).toBe(false);
});
it('W89 P2#11: previewReady and readPreview EEXIST branch refuse symlinks',async()=>{
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
 const file=await files.write(workspaceId,{bytes:png,name:'dot.png',mimeType:'image/png'},now,{previews:false});
 const secretPath=path.join(directory,'secret.txt');
 await writeFile(secretPath,'DO-NOT-LEAK-SYMLINK-TARGET');
 const previewFile=path.join(directory,workspaceId,`${file.id}.preview-thumb.webp`);
 await symlink(secretPath,previewFile);

 expect(await files.previewReady(workspaceId,file,'thumb')).toBe(false);
 await expect(files.readPreview(workspaceId,file,'thumb')).rejects.toMatchObject({code:'ELOOP'});

 // Also verify EEXIST branch directly when writePreview loses a race to a symlink
 const file2=await files.write(workspaceId,{bytes:png,name:'dot2.png',mimeType:'image/png'},now,{previews:false});
 const previewFile2=path.join(directory,workspaceId,`${file2.id}.preview-thumb.webp`);
 (files as any).writePreview=async()=>{await symlink(secretPath,previewFile2);throw Object.assign(new Error('exists'),{code:'EEXIST'});};
 await expect(files.readPreview(workspaceId,file2,'thumb')).rejects.toMatchObject({code:'ELOOP'});

 // Also verify realpath parent-directory check in previewReady and readPreview
 const outsideDir=await mkdtemp(path.join(tmpdir(),'mist-file-outside-'));
 const escapedWs=randomUUID();
 const escapedFile={...file,id:randomUUID(),storageKey:`${escapedWs}/${file.id}`};
 escapedFile.storageKey=`${escapedWs}/${escapedFile.id}`;
 await writeFile(path.join(outsideDir,`${escapedFile.id}.preview-thumb.webp`),'outside-preview');
 await symlink(outsideDir,path.join(directory,escapedWs));
 try{
  expect(await files.previewReady(escapedWs,escapedFile,'thumb')).toBe(false);
  await expect(files.readPreview(escapedWs,escapedFile,'thumb')).rejects.toMatchObject({code:'INVALID_FILE_PATH',status:404});
 }finally{
  await rm(outsideDir,{recursive:true,force:true});
 }
});
it('treats red-credit negative finite taxAmount bills as tax-sensitive while ignoring zero and non-finite values',()=>{
 const state=empty();
 state.payables!.bills=[
  {id:'b-pos',invoiceType:'commercial',taxAmount:100,fileIds:['f-pos']} as any,
  {id:'b-neg',invoiceType:'commercial',taxAmount:-50.25,fileIds:['f-neg']} as any,
  {id:'b-zero',invoiceType:'commercial',taxAmount:0,fileIds:['f-zero']} as any,
  {id:'b-nan',invoiceType:'commercial',taxAmount:Number.NaN,fileIds:['f-nan']} as any,
  {id:'b-inf',invoiceType:'commercial',taxAmount:Number.POSITIVE_INFINITY,fileIds:['f-inf']} as any,
  {id:'b-undef',invoiceType:'commercial',taxAmount:undefined,fileIds:['f-undef']} as any,
  {id:'b-vat-zero',invoiceType:'vat-special',taxAmount:0,fileIds:['f-vat-zero']} as any,
 ];
 const ids=taxOriginalFileIds(state);
 expect([...ids].sort()).toEqual(['f-neg','f-pos','f-vat-zero']);
});
it('W121: masks note, voided.reason and invoiceTypeHistory.reason for non-vat-special red-credit negative taxAmount bills',async()=>{
 const state=empty();
 state.payables!.bills=[
  {id:'b-red',code:'AP-RED',supplierId:'s1',supplier:'Supplier',invoiceType:'commercial',invoiceNo:'INV-R',invoiceDate:'2026-11-13',currency:'CNY',amount:-1000,taxAmount:-115.04,taxRate:'13%',lines:[],terms:[],due:'2026-11-13',dueBasis:'Contract',fileIds:[],note:'Red tax -115.04',state:'void',registeredAt:now,registeredBy:'Finance',voided:{at:now,actor:'Finance',reason:'Reverse tax -115.04'},invoiceTypeHistory:[{invoiceType:'commercial',fileIds:[],reason:'Check tax -115.04',at:now,actor:'Finance',actorId:'finance'}]},
  {id:'b-zero',code:'AP-ZERO',supplierId:'s1',supplier:'Supplier',invoiceType:'commercial',invoiceNo:'INV-Z',invoiceDate:'2026-11-13',currency:'CNY',amount:500,taxAmount:0,taxRate:'',lines:[],terms:[],due:'2026-11-13',dueBasis:'Contract',fileIds:[],note:'Ordinary commercial bill',state:'void',registeredAt:now,registeredBy:'Finance',voided:{at:now,actor:'Finance',reason:'Duplicate entry'},invoiceTypeHistory:[{invoiceType:'commercial',fileIds:[],reason:'Confirmed ordinary',at:now,actor:'Finance',actorId:'finance'}]},
 ];
 const before=structuredClone(state),privacy=await prepareFilePrivacy(files,workspaceId,state),reader={...actor(),permissions:[...actor().permissions,'tax:read']};
 const next=projectState(state,reader,empty,'owner',undefined,privacy).state;
 expect(next.payables!.bills[0]).toMatchObject({taxAmount:0,taxRate:'',taxMasked:true,note:'',voided:{at:now,actor:'Finance',reason:''}});
 expect(next.payables!.bills[0].invoiceTypeHistory![0].reason).toBe('');
 expect(next.payables!.bills[1]).toMatchObject({note:'Ordinary commercial bill',voided:{at:now,actor:'Finance',reason:'Duplicate entry'}});
 expect(next.payables!.bills[1].invoiceTypeHistory![0].reason).toBe('Confirmed ordinary');
 expect(state).toEqual(before);
});
it('fails closed when a candidate lacks sha256 with the same size as a known sensitive original, while allowing different-size files',async()=>{
 const f=await fixture(),privacy=await prepareFilePrivacy(files,workspaceId,f.state);
 const noDigestSameSize={...f.ordinary,id:'no-digest-same-size',sha256:undefined};
 const noDigestDiffSize={...f.ordinary,id:'no-digest-diff-size',size:f.original.size+7,sha256:undefined};
 f.state.files.push(noDigestSameSize,noDigestDiffSize);
 const denied=restrictedSensitiveFiles(f.state,actor(),'owner',privacy);
 expect(denied.has(noDigestSameSize.id)).toBe(true);
 expect(denied.has(noDigestDiffSize.id)).toBe(false);
 expect(restrictedUploadContent(f.state,actor(),'owner',privacy,'',f.original.size)).toBe(true);
 expect(restrictedUploadContent(f.state,actor(),'owner',privacy,'',f.original.size+7)).toBe(false);
});
it('W122: includes p.fileIds, revisionHistory[].snapshot.fileIds and document snapshot contract.fileIds while excluding ordinary receipt/QC photos',()=>{
 const state=empty();
 state.fulfillment.purchases=[{
  id:'po-1',code:'PO-1',fileIds:['f-po'],
  revisionHistory:[{revision:1,snapshot:{fileIds:['f-rev']}}],
  documents:[{id:'d-1',fileId:'f-doc',snapshot:{contract:{fileIds:['f-doc-snap']}}}],
  offlineSend:{fileIds:['f-send']},
  supplierConfirmation:{fileIds:['f-confirm']},
  amendments:[{id:'a-1',fileIds:['f-amend']}],
 } as any];
 state.rfqs=[{id:'rfq-1',quotes:[{id:'q-1',fileIds:['f-quote']},{id:'q-old',supersededAt:now,fileIds:['f-quote-old']}]} as any];
 state.fulfillment.receipts=[{id:'rc-1',purchaseId:'po-1',fileIds:['f-receipt']} as any];
 state.fulfillment.qcReports=[{id:'qc-1',taskId:'t-1',fileIds:['f-qc']} as any];
 state.fulfillment.samples=[{id:'smp-1',fileIds:['f-sample']} as any];
 const ids=procurementDocumentFileIds(state);
 expect([...ids].sort()).toEqual(['f-amend','f-confirm','f-doc','f-doc-snap','f-po','f-quote','f-quote-old','f-rev','f-send']);
 expect(ids.has('f-receipt')).toBe(false);
 expect(ids.has('f-qc')).toBe(false);
 expect(ids.has('f-sample')).toBe(false);
});
it('W122: blocks p.fileIds, revisionHistory snapshot fileIds and sha256 copies for unauthorized readers while keeping authorized access and receipt/QC photos',async()=>{
 const state=empty();
 const poBytes=Buffer.from('PO contract unit price 88.50 USD');
 const revBytes=Buffer.from('PO rev1 quoted price 91.00 USD');
 const docSnapBytes=Buffer.from('PO doc snapshot price 88.50 EUR');
 const poFile=await files.write(workspaceId,{bytes:poBytes,name:'po-contract.txt',mimeType:'text/plain'},now);
 const poCopy=await files.write(workspaceId,{bytes:poBytes,name:'renamed-spec.txt',mimeType:'text/plain'},now);
 const revFile=await files.write(workspaceId,{bytes:revBytes,name:'po-rev1.txt',mimeType:'text/plain'},now);
 const revCopy=await files.write(workspaceId,{bytes:revBytes,name:'product-photo.txt',mimeType:'text/plain'},now);
 const docSnapFile=await files.write(workspaceId,{bytes:docSnapBytes,name:'doc-snap.txt',mimeType:'text/plain'},now);
 const receiptPhoto=await files.write(workspaceId,{bytes:Buffer.alloc(poBytes.length,82),name:'receipt-photo.txt',mimeType:'text/plain'},now);
 const qcPhoto=await files.write(workspaceId,{bytes:Buffer.alloc(revBytes.length,81),name:'qc-photo.txt',mimeType:'text/plain'},now);
 state.files=[poFile,{...poCopy,uploadedBy:'reader'},revFile,{...revCopy,uploadedBy:'reader'},docSnapFile,receiptPhoto,qcPhoto];
 state.market.products=[{id:'prod',fileIds:[poCopy.id,revCopy.id]} as any];
 state.fulfillment.purchases=[{
  id:'po-1',code:'PO-1',orderId:'o-1',lineId:'l-1',kind:'material',domain:'fabric',supplierId:'s-1',supplier:'Sup',
  description:'Fabric',quantity:100,unit:'m',price:88.5,currency:'USD',due:'2026-12-30',terms:'TT',destination:'WH',note:'',
  fileIds:[poFile.id],state:'approved',requesterId:'owner',createdBy:'owner',createdAt:now,reviewerIds:[],configVersions:{},received:0,
  revisionHistory:[{revision:1,submittedAt:now,requesterId:'owner',reviewerIds:[],configVersions:{},snapshot:{orderId:'o-1',lineId:'l-1',kind:'material',supplierId:'s-1',supplier:'Sup',description:'Fabric',quantity:100,unit:'m',price:91,currency:'USD',due:'2026-12-30',terms:'TT',destination:'WH',note:'',fileIds:[revFile.id]}}],
  documents:[{id:'d-1',purchaseId:'po-1',revision:1,fileId:docSnapFile.id,fileName:'PO-1.pdf',sha256:'',bytes:0,snapshotFingerprint:'fp',generatedAt:now,generatedBy:'owner',snapshot:{purchaseId:'po-1',code:'PO-1',revision:1,templateVersion:1,date:'2026-11-13',issuer:{legalName:'',englishName:'',address:'',englishAddress:'',phone:'',email:'',taxId:''},supplier:{name:'Sup',address:''},orderCode:'SO-1',style:'S1',total:'88.50',generatedAt:now,generatedBy:'owner',generatedById:'owner',contract:{orderId:'o-1',lineId:'l-1',kind:'material',supplierId:'s-1',supplier:'Sup',description:'Fabric',quantity:100,unit:'m',price:88.5,currency:'EUR',due:'2026-12-30',terms:'TT',destination:'WH',note:'',fileIds:[docSnapFile.id]}}}],
 } as any];
 state.fulfillment.receipts=[{id:'rc-1',purchaseId:'po-1',quantity:10,rejected:0,destination:'warehouse',location:'WH',date:'2026-11-13',evidence:'SLIP',fileIds:[receiptPhoto.id],actor:'wh',createdAt:now}];
 state.fulfillment.qcReports=[{id:'qc-1',taskId:'t-1',result:'pass',report:'OK',opinion:'OK',measurements:[],fileIds:[qcPhoto.id],reviewer:'qc',reviewedAt:now}];
 // Also verify when a distinct orphan file exists only in document.snapshot.contract.fileIds
 const orphanSnapFile=await files.write(workspaceId,{bytes:Buffer.from('Orphan contract snapshot price 77.00'),name:'orphan-snap.txt',mimeType:'text/plain'},now);
 state.files.push(orphanSnapFile);
 state.fulfillment.purchases[0].documents![0].snapshot.contract.fileIds=[orphanSnapFile.id];
 // Clear stored sha256 to prove content hash is computed from actual bytes
 for(const file of state.files)delete file.sha256;
 const privacy=await prepareFilePrivacy(new MistPrivateFiles(directory),workspaceId,state);
 const qcReader={...actor('reader'),permissions:['products:read','procurement:read','qc:read','inventory:read']} as TokenPayload;
 const projected=projectState(state,qcReader,empty,'owner',undefined,privacy).state;
 const visibleIds=projected.files.map(x=>x.id);
 expect(visibleIds).not.toContain(poFile.id);
 expect(visibleIds).not.toContain(poCopy.id);
 expect(visibleIds).not.toContain(revFile.id);
 expect(visibleIds).not.toContain(revCopy.id);
 expect(visibleIds).not.toContain(docSnapFile.id);
 expect(visibleIds).not.toContain(orphanSnapFile.id);
 expect(visibleIds).toContain(receiptPhoto.id);
 expect(visibleIds).toContain(qcPhoto.id);
 expect(restrictedUploadContent(state,qcReader,'owner',privacy,privacy.digests.get(poCopy.id)!,poCopy.size)).toBe(true);
 expect(restrictedUploadContent(state,qcReader,'owner',privacy,privacy.digests.get(revCopy.id)!,revCopy.size)).toBe(true);
 expect(restrictedUploadContent(state,qcReader,'owner',privacy,privacy.digests.get(receiptPhoto.id)!,receiptPhoto.size)).toBe(false);
 // Authorized roles: procurement:write / reports:admin together with suppliers:read (CO2-06)
 for(const scope of ['procurement:write','reports:admin']){
  const allowed={...qcReader,permissions:[...qcReader.permissions,'suppliers:read',scope]} as TokenPayload;
  const denied=restrictedSensitiveFiles(state,allowed,'owner',privacy);
  expect(denied.has(poFile.id)).toBe(false);
  expect(denied.has(poCopy.id)).toBe(false);
  expect(denied.has(revFile.id)).toBe(false);
  expect(denied.has(revCopy.id)).toBe(false);
  expect(denied.has(orphanSnapFile.id)).toBe(false);
  // Bounded permission ceiling revokes access
  const ceilingDenied=restrictedSensitiveFiles(state,{...allowed,permissionCeiling:['products:read','procurement:read']},'owner',privacy);
  expect(ceilingDenied.has(poFile.id)).toBe(true);
  expect(ceilingDenied.has(revCopy.id)).toBe(true);
 }
});
it('W150: protects historical vat-special originals after classify to non-vat-special with taxAmount=0 without mislabeling new commercial uploads',async()=>{
 const state=empty();
 const vatBytes=Buffer.from('Historical VAT special invoice tax 130.00');
 const vatOrig=await files.write(workspaceId,{bytes:vatBytes,name:'vat-orig.txt',mimeType:'text/plain'},now);
 const vatCopy=await files.write(workspaceId,{bytes:vatBytes,name:'renamed-copy.txt',mimeType:'text/plain'},now);
 const commNew=await files.write(workspaceId,{bytes:Buffer.alloc(vatBytes.length,67),name:'commercial-new.txt',mimeType:'text/plain'},now);
 state.files=[vatOrig,{...vatCopy,uploadedBy:'reader'},commNew];
 state.market.products=[{id:'prod',fileIds:[vatCopy.id,commNew.id]} as any];
 // Simulate register as vat-special -> classify to commercial -> taxAmount reset to 0
 state.payables!.bills=[{
  id:'bill-hist',code:'AP-HIST',supplierId:'s1',supplier:'Supplier',
  invoiceType:'commercial',invoiceNo:'INV-H',invoiceDate:'2026-11-13',currency:'CNY',
  amount:1000,taxAmount:0,taxRate:'',lines:[],terms:[],due:'2026-11-13',dueBasis:'Contract',
  fileIds:[vatOrig.id,commNew.id],note:'',state:'open',registeredAt:now,registeredBy:'Finance',
  invoiceTypeHistory:[
   {invoiceType:'vat-special',fileIds:[vatOrig.id],reason:'票据登记',at:now,actor:'Finance',actorId:'finance'},
   {previousType:'vat-special',invoiceType:'commercial',fileIds:[commNew.id],reason:'改核商业发票',at:now,actor:'Finance',actorId:'finance'},
  ],
 }];
 const ids=taxOriginalFileIds(state);
 expect(ids.has(vatOrig.id)).toBe(true);
 expect(ids.has(commNew.id)).toBe(false);

 for(const file of state.files)delete file.sha256;
 const privacy=await prepareFilePrivacy(new MistPrivateFiles(directory),workspaceId,state);
 const projected=projectState(state,actor(),empty,'owner',undefined,privacy).state;
 expect(projected.files.map(x=>x.id)).not.toContain(vatOrig.id);
 expect(projected.files.map(x=>x.id)).not.toContain(vatCopy.id);
 expect(projected.files.map(x=>x.id)).toContain(commNew.id);
 expect(restrictedUploadContent(state,actor(),'owner',privacy,privacy.digests.get(vatCopy.id)!,vatCopy.size)).toBe(true);
 expect(restrictedUploadContent(state,actor(),'owner',privacy,privacy.digests.get(commNew.id)!,commNew.size)).toBe(false);

 // Authorized tax viewer still has access
 expect(restrictedSensitiveFiles(state,actor('finance',true),'owner',privacy).has(vatOrig.id)).toBe(false);

 // Reverse flow: commercial F0 -> vat-special F1 -> commercial F2 with taxAmount=0 protects only F1
 const reverseState=empty();
 reverseState.payables!.bills=[{
  id:'bill-rev',code:'AP-REV',supplierId:'s1',supplier:'Supplier',
  invoiceType:'commercial',invoiceNo:'INV-REV',invoiceDate:'2026-11-13',currency:'CNY',
  amount:1000,taxAmount:0,taxRate:'',lines:[],terms:[],due:'2026-11-13',dueBasis:'Contract',
  fileIds:['F0','F1','F2'],note:'Historical tax 130.00',state:'void',registeredAt:now,registeredBy:'Finance',
  voided:{at:now,actor:'Finance',reason:'Void tax 130.00'},
  invoiceTypeHistory:[
   {invoiceType:'commercial',fileIds:['F0'],reason:'初始登记',at:now,actor:'Finance',actorId:'finance'},
   {previousType:'commercial',invoiceType:'vat-special',fileIds:['F1'],reason:'补核专票 130.00',at:now,actor:'Finance',actorId:'finance'},
   {previousType:'vat-special',invoiceType:'commercial',fileIds:['F2'],reason:'改核普通 130.00',at:now,actor:'Finance',actorId:'finance'},
  ],
 }];
 const reverseIds=taxOriginalFileIds(reverseState);
 expect(reverseIds.has('F1')).toBe(true);
 expect(reverseIds.has('F0')).toBe(false);
 expect(reverseIds.has('F2')).toBe(false);
 const reverseMasked=projectState(reverseState,actor(),empty,'owner',undefined,privacy).state;
 expect(reverseMasked.payables!.bills[0]).toMatchObject({note:'',voided:{at:now,actor:'Finance',reason:''}});
 expect(reverseMasked.payables!.bills[0].invoiceTypeHistory!.map(e=>e.reason)).toEqual(['','','']);

 // Fail-closed fallbacks for partial/missing historical VAT evidence:
 const fallbackState=empty();
 fallbackState.payables!.bills=[
  // (1) vat-special history entry with empty fileIds alongside other files in bill.fileIds
  {id:'bill-empty-vat-entry',invoiceType:'commercial',taxAmount:0,fileIds:['f-a','f-b'],invoiceTypeHistory:[
   {invoiceType:'vat-special',fileIds:[],reason:'legacy',at:now,actor:'Finance'},
   {previousType:'vat-special',invoiceType:'commercial',fileIds:['f-b'],reason:'changed',at:now,actor:'Finance'},
  ]} as any,
  // (2) previousType === 'vat-special' without any prior vat-special entry carrying non-empty fileIds
  {id:'bill-orphan-prev',invoiceType:'commercial',taxAmount:0,fileIds:['f-prev-a','f-prev-b'],invoiceTypeHistory:[
   {previousType:'vat-special',invoiceType:'commercial',fileIds:['f-prev-b'],reason:'legacy',at:now,actor:'Finance'},
  ]} as any,
  // (3) unattributed initial file in bill.fileIds (e.g. registered without invoiceType) + later vat-special F1 -> commercial F2
  {id:'bill-unattributed',invoiceType:'commercial',taxAmount:0,fileIds:['f-init','f-vat-1','f-comm-2'],invoiceTypeHistory:[
   {invoiceType:'vat-special',fileIds:['f-vat-1'],reason:'classify vat',at:now,actor:'Finance'},
   {previousType:'vat-special',invoiceType:'commercial',fileIds:['f-comm-2'],reason:'classify comm',at:now,actor:'Finance'},
  ]} as any,
 ];
 const fallbackIds=taxOriginalFileIds(fallbackState);
 for(const id of ['f-a','f-b','f-prev-a','f-prev-b','f-init','f-vat-1','f-comm-2']){
  expect(fallbackIds.has(id)).toBe(true);
 }
});

it('Wave 151 Pack A R2: protects byte-identical copies of product quoteTerms/materialUses offer terms and costingSnapshot files',async()=>{
 const state=empty();
 const offerBytes=Buffer.from('supplier-trim-offer-terms-secret');
 const costBytes=Buffer.from('internal-costing-workbook-secret');
 const pubBytes=Buffer.from('public-quote-attachment-visible!');
 const offerOrig=await files.write(workspaceId,{bytes:offerBytes,name:'offer.txt',mimeType:'text/plain'},now);
 const offerCopy=await files.write(workspaceId,{bytes:offerBytes,name:'renamed-offer.txt',mimeType:'text/plain'},now);
 const costOrig=await files.write(workspaceId,{bytes:costBytes,name:'cost.txt',mimeType:'text/plain'},now);
 const costCopy=await files.write(workspaceId,{bytes:costBytes,name:'renamed-cost.txt',mimeType:'text/plain'},now);
 const pubFile=await files.write(workspaceId,{bytes:pubBytes,name:'quote.txt',mimeType:'text/plain'},now);
 state.files=[offerOrig,{...offerCopy,uploadedBy:'qc'},costOrig,{...costCopy,uploadedBy:'qc'},pubFile];
 state.market.suppliers=[{id:'sup-1',code:'S1',name:'S1'} as any];
 state.market.products=[{
  id:'p-1',fileIds:[offerCopy.id,costCopy.id,pubFile.id],
  sources:[{supplierId:'sup-1',quoteTerms:{date:'2026-11-01',unit:'米',fileIds:[offerOrig.id]}}],
  materialUses:[{offer:{supplierId:'sup-1',terms:{date:'2026-11-01',unit:'米',fileIds:[offerOrig.id]}}}],
 } as any];
 state.market.quotations=[{
  id:'q-1',fileIds:[pubFile.id],
  costingSnapshots:[{id:'cs-1',input:{fileIds:[costOrig.id,pubFile.id]}}],
 } as any];
 const privacy=await prepareFilePrivacy(files,workspaceId,state);
 const qc:TokenPayload={userId:'qc',displayName:'qc',roles:[],departmentIds:[],permissions:['products:read','suppliers:read','quotations:read','qc:read']} as TokenPayload;
 const denied=restrictedSensitiveFiles(state,qc,'owner',privacy);
 expect(denied.has(offerOrig.id)).toBe(true);
 expect(denied.has(offerCopy.id)).toBe(true);
 expect(denied.has(costOrig.id)).toBe(true);
 expect(denied.has(costCopy.id)).toBe(true);
 // 挂载在 q.fileIds 上的公开报价附件不被误封
 expect(denied.has(pubFile.id)).toBe(false);
 const sales:TokenPayload={userId:'sales',displayName:'sales',roles:[],departmentIds:[],permissions:['products:read','suppliers:read','quotations:read','pricing:read']} as TokenPayload;
 const salesDenied=restrictedSensitiveFiles(state,sales,'owner',privacy);
 expect(salesDenied.has(offerCopy.id)).toBe(false);
 expect(salesDenied.has(costCopy.id)).toBe(false);
});

it('W158 P2-4: enqueueCutout uses bitmap MIME allowlist and remove validates directory realpath against symlink traversal',async()=>{
 const queueDir=await mkdtemp(path.join(tmpdir(),'mist-cutout-q-'));
 const outsideDir=await mkdtemp(path.join(tmpdir(),'mist-remove-outside-'));
 const qFiles=new MistPrivateFiles(directory,queueDir);
 try{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
  const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');
  const pngFile=await qFiles.write(workspaceId,{bytes:png,name:'ok.png',mimeType:'image/png'},now,{previews:false});
  const svgFile=await qFiles.write(workspaceId,{bytes:svg,name:'bad.svg',mimeType:'image/svg+xml'},now,{previews:false});

  await qFiles.readPreview(workspaceId,pngFile,'cutout-thumb');
  await expect(qFiles.readPreview(workspaceId,svgFile,'cutout-thumb')).rejects.toMatchObject({status:415,code:'INVALID_IMAGE'});
  const queued=await readdir(queueDir);
  expect(queued).toEqual([`${workspaceId}.${pngFile.id}.json`]);

  // GIF is not in the bitmap cutout allowlist either
  const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
  const gifFile=await qFiles.write(workspaceId,{bytes:gif,name:'anim.gif',mimeType:'image/gif'},now,{previews:false});
  await qFiles.readPreview(workspaceId,gifFile,'cutout-thumb');
  expect(await readdir(queueDir)).toEqual([`${workspaceId}.${pngFile.id}.json`]);

  // remove refuses symlinked workspace directory without deleting outside target
  const escapedWs=randomUUID();
  const escapedId=randomUUID();
  const outsideTarget=path.join(outsideDir,escapedId);
  await writeFile(outsideTarget,'precious-outside-data');
  await symlink(outsideDir,path.join(directory,escapedWs));
  const escapedMeta={id:escapedId,name:'x.txt',mimeType:'text/plain',size:21,storageKey:`${escapedWs}/${escapedId}`,createdAt:now};
  await expect(qFiles.remove(escapedWs,escapedMeta)).rejects.toMatchObject({code:'INVALID_FILE_PATH',status:404});
  expect(await readdir(outsideDir)).toEqual([escapedId]);

  // remove refuses dangling symlinked workspace directory with 404
  const danglingWs=randomUUID();
  const danglingId=randomUUID();
  await symlink(path.join(outsideDir,'does-not-exist-target'),path.join(directory,danglingWs));
  await expect(qFiles.remove(danglingWs,{...escapedMeta,id:danglingId,storageKey:`${danglingWs}/${danglingId}`})).rejects.toMatchObject({code:'INVALID_FILE_PATH',status:404});

  // remove on missing workspace directory is an idempotent no-op
  const missingWs=randomUUID();
  const missingId=randomUUID();
  await expect(qFiles.remove(missingWs,{...escapedMeta,id:missingId,storageKey:`${missingWs}/${missingId}`})).resolves.toBeUndefined();
 }finally{
  await rm(queueDir,{recursive:true,force:true});
  await rm(outsideDir,{recursive:true,force:true});
 }
});
