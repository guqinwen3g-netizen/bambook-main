import { useLayoutEffect, useRef } from 'react';
import type { AgentTaskView } from '../../../../server/src/shared/mistAgentTasks';
import type { TaskAttachment } from '../../../../server/src/shared/mistTaskAttachments';

export function useTaskAttachmentAccessCheck(
  scope: string,
  visibleTasks: readonly AgentTaskView[],
  recheck: (taskId: string, signal: AbortSignal) => Promise<unknown>,
) {
  const current = useRef({ scope, visibleTasks, recheck });
  const checks = useRef(new Map<string, AbortController>());
  useLayoutEffect(() => {
    const previousScope = current.current.scope;
    current.current = { scope, visibleTasks, recheck };
    for (const [id, controller] of checks.current) {
      if (previousScope !== scope || !visibleReport(visibleTasks, id)) {
        checks.current.delete(id);
        controller.abort();
      }
    }
  }, [scope, visibleTasks, recheck]);
  useLayoutEffect(() => () => {
    for (const controller of checks.current.values()) controller.abort();
    checks.current.clear();
  }, []);

  return async <T>(taskId: string, signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> => {
    try { return await read(); }
    catch (error) {
      const status = Number((error as { status?: number })?.status);
      const active = current.current;
      // A 404 can mean an absent file, so only a fresh task read may confirm that the report is restricted.
      if ([401, 403, 404].includes(status) && !signal?.aborted && active.scope === scope
        && visibleReport(active.visibleTasks, taskId) && !checks.current.has(taskId)) {
        const controller = new AbortController();
        checks.current.set(taskId, controller);
        void Promise.resolve().then(() => {
          controller.signal.throwIfAborted();
          return current.current.recheck(taskId, controller.signal);
        }).catch(() => { /* The guarded task read handles permission changes; the original file error remains visible. */ })
          .finally(() => {
            if (checks.current.get(taskId) === controller) checks.current.delete(taskId);
          });
      }
      throw error;
    }
  };
}

const visibleReport = (tasks: readonly AgentTaskView[], taskId: string) =>
  tasks.some(task => task.id === taskId && !task.contentRestricted && task.state !== 'access_changed');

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
