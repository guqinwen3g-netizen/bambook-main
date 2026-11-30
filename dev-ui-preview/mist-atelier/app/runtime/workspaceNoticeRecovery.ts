import type {MistWorkspaceContext} from './workspace';

export function recoverFromWorkspaceNotice(
  {pending,recover}:Pick<MistWorkspaceContext,'pending'|'recover'>,onMissingDraftReceipt:()=>void,
){
  if(pending?.kind==='command'&&pending.command?.type==='platform.assistant.saveDraft'){
    return recover({requestId:pending.requestId,receiptOnly:true,onMissingReceipt:onMissingDraftReceipt});
  }
  return recover();
}
