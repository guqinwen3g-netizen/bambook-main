import { useLayoutEffect, useRef } from 'react';
import type { AgentTaskView } from '../../../../server/src/shared/mistAgentTasks';
import type { TaskAttachment } from '../../../../server/src/shared/mistTaskAttachments';

export function useTaskAttachmentDownloads(
  scope: string,
  visibleTasks: readonly AgentTaskView[],
  download: (taskId: string, file: TaskAttachment, signal: AbortSignal) => Promise<void>,
) {
  const inFlight = useRef(new Set<{scope:string;taskId:string;fileId:string;controller:AbortController}>());

  // An accepted response can still be in transit when a report read confirms a revocation.
  useLayoutEffect(() => {
    for (const request of inFlight.current) {
      if (request.scope !== scope || !visibleTasks.some(task => task.id === request.taskId
        && !task.contentRestricted && task.state !== 'access_changed'
        && task.attachments?.some(file => file.id === request.fileId))) request.controller.abort();
    }
  }, [scope, visibleTasks]);

  useLayoutEffect(() => () => {
    for (const request of inFlight.current) request.controller.abort();
    inFlight.current.clear();
  }, []);

  return async (taskId: string, file: TaskAttachment) => {
    const request = {scope, taskId, fileId:file.id, controller:new AbortController()};
    inFlight.current.add(request);
    try {
      await download(taskId, file, request.controller.signal);
    } catch (error) {
      if (!request.controller.signal.aborted) throw error;
    } finally {
      inFlight.current.delete(request);
    }
  };
}
