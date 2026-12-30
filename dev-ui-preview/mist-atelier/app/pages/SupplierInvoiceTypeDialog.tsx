import React from 'react';
import {Banner,Button,Dialog,Field,FormGrid,Select,TextArea} from '../../../../components/mist';
import {SUPPLIER_INVOICE_TYPES,type SupplierBill,type SupplierInvoiceType} from '../../../../server/src/shared/mistPayables';
import {stableJson} from '../../../../server/src/shared/stableJson';
import {uiText} from '../../../../services/interfaceLanguage';
import {useMistWorkspace} from '../runtime/workspace';
import {useOptionalMistSession} from '../runtime/auth';
import {DraftFiles} from './modules/fulfillmentKit';
import {isRevisionConflictError} from './modules/useRevisionLock';
import {useUnsavedGuard} from './modules/useUnsavedGuard';

const validRevision=(revision:unknown):number|undefined=>typeof revision==='number'&&Number.isSafeInteger(revision)&&revision>=0?revision:undefined;
const invoiceTypeSnapshot=(invoiceType:SupplierInvoiceType|'',reason:string,fileIds:string[])=>stableJson({invoiceType,reason,fileIds});

export function SupplierInvoiceTypeDialog({bill,onClose}:{bill:SupplierBill;onClose:()=>void}){
 const workspace=useMistWorkspace();
 const hasPending=Boolean(workspace.pending||workspace.pendingCreate);
 const session=useOptionalMistSession();
 const canBill=session?session.hasPermission('invoices:write'):true;
 const sessionScope=`${session?.sessionKey??''}:${session?.user?.id??''}`;
 const initialType:SupplierInvoiceType|''=bill.invoiceType||'';
 const initialFiles=[...bill.fileIds];
 const [invoiceType,setInvoiceType]=React.useState<SupplierInvoiceType|''>(initialType),[reason,setReason]=React.useState(''),[fileIds,setFileIds]=React.useState(initialFiles);
 const [initialSnapshot,setInitialSnapshot]=React.useState(()=>invoiceTypeSnapshot(initialType,'',initialFiles));
 const [working,setWorking]=React.useState(false),[uploading,setUploading]=React.useState(false),[failure,setFailure]=React.useState('');
 const live=React.useRef(true),lock=React.useRef(false);React.useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
 const workspaceRef=React.useRef(workspace);workspaceRef.current=workspace;
 const readLiveRevision=()=>{
  const ws=workspaceRef.current;
  const fromGetter=validRevision(ws.getLiveRevision?.());
  const fromProp=validRevision(ws.workspace?.revision);
  return fromGetter!==undefined&&fromProp!==undefined?Math.max(fromGetter,fromProp):(fromGetter??fromProp);
 };
 const openKey=`${sessionScope}:${workspace.workspace?.id??''}:${bill.id}`,openKeyRef=React.useRef(openKey),openRevisionRef=React.useRef<number|undefined>(readLiveRevision()),selfUploadStepsRef=React.useRef(0);
 if(openKeyRef.current!==openKey){
  openKeyRef.current=openKey;
  openRevisionRef.current=readLiveRevision();
  selfUploadStepsRef.current=0;
  lock.current=false;
 }
 React.useEffect(()=>{
  const nextType:SupplierInvoiceType|''=bill.invoiceType||'';
  const nextFiles=[...bill.fileIds];
  setInvoiceType(nextType);setReason('');setFileIds(nextFiles);setFailure('');setWorking(false);
  setInitialSnapshot(invoiceTypeSnapshot(nextType,'',nextFiles));
 },[bill.id,workspace.workspace?.id,sessionScope]);
 const unsaved=useUnsavedGuard({dirty:canBill&&!hasPending&&invoiceTypeSnapshot(invoiceType,reason,fileIds)!==initialSnapshot});
 const inFlight=working||uploading||workspace.saving;
 const busy=inFlight||hasPending;
 const prevCanBillRef=React.useRef(canBill);
 React.useEffect(()=>{
  const hadPerm=prevCanBillRef.current;
  prevCanBillRef.current=canBill;
  if(hadPerm&&!canBill&&!inFlight&&!lock.current){
   unsaved.release();
   onClose();
  }
 },[canBill,inFlight,unsaved.release,onClose]);
 const requestClose=()=>{if(!inFlight&&!lock.current)unsaved.guard(onClose);};
 const save=async()=>{
  if(!canBill||busy||lock.current||!invoiceType||!reason.trim())return;
  const capturedOpenKey=openKeyRef.current;
  const stillCurrent=()=>live.current&&openKeyRef.current===capturedOpenKey;
  lock.current=true;setWorking(true);setFailure('');
  unsaved.release();
  const command={type:'payable.bill.classify' as const,payload:{id:bill.id,invoiceType,reason:reason.trim(),fileIds}};
  const baseRevision=openRevisionRef.current;
  const liveRevision=readLiveRevision();
  let expectedRevision=baseRevision;
  if(baseRevision!==undefined&&selfUploadStepsRef.current>0&&liveRevision===baseRevision+selfUploadStepsRef.current){
   openRevisionRef.current=liveRevision;
   selfUploadStepsRef.current=0;
   expectedRevision=liveRevision;
  }
  try{
   await (expectedRevision!==undefined?workspaceRef.current.run(command,{expectedRevision}):workspaceRef.current.run(command));
   if(stillCurrent()){onClose();}
  }catch(error){
   if(stillCurrent()){
    if(isRevisionConflictError(error)){
     selfUploadStepsRef.current=0;
     const refreshed=readLiveRevision();
     if(refreshed!==undefined)openRevisionRef.current=refreshed;
    }
    unsaved.restore();setFailure(error instanceof Error?error.message:'票种未保存');
   }
  }finally{
   if(openKeyRef.current===capturedOpenKey)lock.current=false;
   if(stillCurrent())setWorking(false);
  }
 };
 return <><Dialog open title={uiText('核对票种')} onClose={requestClose} footer={<><Button disabled={inFlight} onClick={requestClose}>{uiText(hasPending?'关闭':'取消')}</Button><Button variant="primary" loading={working} disabled={busy||!canBill||!invoiceType||!reason.trim()||invoiceType==='vat-special'&&!fileIds.length} onClick={()=>void save()}>{uiText('保存')}</Button></>}>
  {failure&&<Banner tone="bad" title={uiText('票种未保存')}>{uiText(failure)}</Banner>}
  <FormGrid>
   <Field label={uiText('发票类型')} required><Select aria-label={uiText('发票类型')} value={invoiceType} disabled={busy||!canBill} onChange={event=>setInvoiceType(event.target.value as SupplierInvoiceType)} options={[{value:'',label:'请选择发票类型'},...Object.entries(SUPPLIER_INVOICE_TYPES).map(([value,label])=>({value,label}))]}/></Field>
   <Field label={uiText('核对依据')} required full><TextArea aria-label={uiText('核对依据')} value={reason} disabled={busy||!canBill} onChange={event=>setReason(event.target.value)}/></Field>
   <Field label={uiText('发票原件')} required={invoiceType==='vat-special'} full><DraftFiles ids={fileIds} onChange={setFileIds} onBusyChange={setUploading} onFilesUploaded={count=>{if(live.current&&openKeyRef.current===openKey&&count>0)selfUploadStepsRef.current+=count;}} disabled={busy||!canBill} hint="上传发票原件"/></Field>
  </FormGrid>
 </Dialog>{unsaved.dialog}</>;
}
