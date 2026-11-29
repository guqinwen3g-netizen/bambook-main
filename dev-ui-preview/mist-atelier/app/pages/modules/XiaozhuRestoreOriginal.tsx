import React from 'react';
import { Banner, Button } from '../../../../../components/mist';
import { uiText } from '../../../../../services/interfaceLanguage';
import type { AgentTaskView } from '../../../../../server/src/shared/mistAgentTasks';
import { TASK_ATTACHMENT_BYTES } from '../../../../../server/src/shared/mistTaskAttachments';
import { taskUploadTimeoutMs, withRequestDeadline } from '../../runtime/requestDeadline';
import { mistApiRequest } from '../../runtime/workspace';

export function XiaozhuRestoreOriginal({workspaceId,taskId,fileId,onRestored,onAccessChanged}: {workspaceId:string;taskId:string;fileId:string;onRestored?:(signal:AbortSignal,item?:AgentTaskView)=>void;onAccessChanged:(item?:AgentTaskView)=>void}) {
  const picker=React.useRef<HTMLInputElement>(null);
  const active=React.useRef<AbortController|null>(null);
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),[restored,setRestored]=React.useState(false);
  React.useEffect(()=>()=>{active.current?.abort();active.current=null;},[]);
  const restore=async(file:File)=>{
    if(active.current)return;
    if(!file.size||file.size>TASK_ATTACHMENT_BYTES){setError('请选择一份不超过 8 MiB 的原件');return;}
    let controller=new AbortController();
    active.current=controller;
    setBusy(true);setError('');
    const form=new FormData();
    form.append('attachment',file);
    const taskPath='/api/mist/workspaces/'+encodeURIComponent(workspaceId)+'/agent-tasks/'+encodeURIComponent(taskId);
    const route=taskPath+'/attachments/'+encodeURIComponent(fileId)+'/restore-original';
    const current=()=>active.current===controller;
    const showSuccess=(item?:AgentTaskView)=>{
      if(!current())return;
      setRestored(true);onRestored?.(controller.signal,item);
    };
    try{
      const result=await withRequestDeadline(controller,taskUploadTimeoutMs(file.size),'补回原件超时',signal=>
        mistApiRequest(route,{method:'POST',body:form,signal}));
      if(result.restored!==true)throw new Error('没有收到可核对的操作结果');
      showSuccess();
    }catch(failure){
      if(!current())return;
      const {status,code}=(failure as {status?:number;code?:string})??{};
      if((status===403&&code==='AGENT_TASK_SCOPE_CHANGED')||(status===401&&code==='AGENT_TASK_ACCESS_CHANGED')){
        onAccessChanged();return;
      }
      if(status===undefined||status===0||status===408||status>=500){
        if(controller.signal.aborted){controller=new AbortController();active.current=controller;}
        try{
          const {item}=await withRequestDeadline(controller,8_000,'补回结果核对超时',signal=>
            mistApiRequest(taskPath,{signal,cache:'no-store'})) as {item?:AgentTaskView};
          if(current()&&item?.id===taskId&&item.contentRestricted){
            onAccessChanged(item);return;
          }
          if(item?.id===taskId&&item.state==='paused'&&!item.contentRestricted&&item.restoredOriginalId===fileId){
            showSuccess(item);return;
          }
        }catch{/* The original error remains visible when its result cannot be verified. */}
      }
      if(current())setError(failure instanceof Error?failure.message:'附件读取失败');
    }finally{
      if(current()){active.current=null;setBusy(false);}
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
