import React from 'react';
import { Banner, Button } from '../../../../../components/mist';
import { uiText } from '../../../../../services/interfaceLanguage';
import { mistApiRequest } from '../../runtime/workspace';

export function XiaozhuRestoreOriginal({workspaceId,taskId,fileId,onRestored}: {workspaceId:string;taskId:string;fileId:string;onRestored?:(signal:AbortSignal)=>void}) {
  const picker=React.useRef<HTMLInputElement>(null);
  const active=React.useRef<AbortController|null>(null);
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),[restored,setRestored]=React.useState(false);
  React.useEffect(()=>()=>active.current?.abort(),[]);
  const restore=async(file:File)=>{
    if(active.current)return;
    const controller=new AbortController();
    active.current=controller;
    setBusy(true);setError('');
    const form=new FormData();
    form.append('attachment',file);
    const route='/api/mist/workspaces/'+encodeURIComponent(workspaceId)+'/agent-tasks/'+encodeURIComponent(taskId)
      +'/attachments/'+encodeURIComponent(fileId)+'/restore-original';
    try{
      const result=await mistApiRequest(route,{method:'POST',body:form,signal:controller.signal});
      if(result.restored!==true)throw new Error('没有收到可核对的操作结果');
      if(!controller.signal.aborted){setRestored(true);onRestored?.(controller.signal);}
    }catch(failure){
      if(!controller.signal.aborted)setError(failure instanceof Error?failure.message:'附件读取失败');
    }finally{
      active.current=null;
      if(!controller.signal.aborted)setBusy(false);
    }
  };
  return <div className="mist-col">
    {restored?<span role="status">{uiText('原件已补回')}</span>:<div className="mist-row">
      <Button size="sm" variant="quiet" disabled={busy} loading={busy} onClick={()=>picker.current?.click()}>{uiText('补回原件')}</Button>
      <input ref={picker} hidden type="file" data-restore-original onChange={event=>{
        const file=event.currentTarget.files?.[0];event.currentTarget.value='';
        if(file)void restore(file);
      }}/>
    </div>}
    {error&&<Banner tone="bad" title={uiText(error)}/>}
  </div>;
}
