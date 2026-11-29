import { useLayoutEffect, useRef } from 'react';
import type { AgentTaskView } from '../../../../server/src/shared/mistAgentTasks';
import type { TaskAttachment } from '../../../../server/src/shared/mistTaskAttachments';

export function useTaskAttachmentDownloads(
  scope: string,
  visibleTasks: readonly AgentTaskView[],
  download: (taskId: string, file: TaskAttachment, signal: AbortSignal) => Promise<void>,
) {
  const inFlight = useRef(new Map<string,{scope:string;taskId:string;fileId:string;controller:AbortController;promise:Promise<void>}>());

  // An accepted response can still be in transit when a report read confirms a revocation.
  useLayoutEffect(() => {
    for (const request of inFlight.current.values()) {
      if (request.scope !== scope || !visibleTasks.some(task => task.id === request.taskId
        && !task.contentRestricted && task.state !== 'access_changed'
        && task.attachments?.some(file => file.id === request.fileId))) request.controller.abort();
    }
  }, [scope, visibleTasks]);

  useLayoutEffect(() => () => {
    for (const request of inFlight.current.values()) request.controller.abort();
    inFlight.current.clear();
  }, []);

  return (taskId: string, file: TaskAttachment) => {
    const key = JSON.stringify([scope,taskId,file.id]);
    const current = inFlight.current.get(key);
    if (current && !current.controller.signal.aborted) return current.promise;

    const controller = new AbortController();
    const promise = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return download(taskId,file,controller.signal);
    }).catch(error => {
      if (!controller.signal.aborted) throw error;
    }).finally(() => {
      if (inFlight.current.get(key)?.controller === controller) inFlight.current.delete(key);
    });
    inFlight.current.set(key,{scope,taskId,fileId:file.id,controller,promise});
    return promise;
  };
}
