import React from 'react';
import type { AgentTaskActivity, AgentTaskView } from '../../../../server/src/shared/mistAgentTasks';
import { ui } from '../../../../services/interfaceLanguage';
import { withRequestDeadline } from './requestDeadline';
import { mistApiRequest } from './workspace';
import { observeXiaozhuServerClock, type XiaozhuServerClock } from './xiaozhuServerClock';

const ACTIVE_INTERVAL = 2500;
const IDLE_INTERVAL = 15_000;
const REQUEST_TIMEOUT = 5000;
const MODEL_QUOTA_WAIT_LABEL = '等待模型额度';
type ActivitySnapshot = {scope: string} & ({status: 'ready'; items: AgentTaskActivity[]} | {status: 'denied'});

export function xiaozhuPreparedMedia(task?:Pick<AgentTaskView,
  'contentRestricted'|'runnerStatus'|'state'|'executionStage'|'preparedImageCount'|'preparedPdfPageCount'>):string[] {
  if(!task||task.contentRestricted||task.runnerStatus||task.state!=='running'||task.executionStage!=='model')return [];
  return [
    task.preparedImageCount?ui`本轮已准备 ${task.preparedImageCount} 张图片`:'',
    task.preparedPdfPageCount?ui`本轮已准备 ${task.preparedPdfPageCount} 页 PDF 图像`:'',
  ].filter(Boolean);
}

export function isWaitingForModelQuota(task: Pick<AgentTaskView, 'state' | 'contentRestricted'> & { waitingForModelQuota?: true }) {
  return task.state === 'queued' && task.waitingForModelQuota === true && !task.contentRestricted;
}

export function useXiaozhuActivity(workspaceId: string | undefined, scope: string, enabled: boolean) {
  const [snapshot, setSnapshot] = React.useState<ActivitySnapshot>();
  const [observation, setObservation] = React.useState<{scope:string;clock?:XiaozhuServerClock}>();
  const path = workspaceId ? '/api/mist/workspaces/' + encodeURIComponent(workspaceId) + '/personal-agent/activity' : '';
  React.useEffect(() => {
    setSnapshot(undefined);
    if (!enabled || !path) {
      setObservation(undefined);
      return;
    }
    let live = true;
    let timer: number | undefined;
    let request: AbortController | undefined;
    const suspended = Symbol('activity suspended');
    let recheck = false;
    let recentlyActive = false;
    // Clear stale tasks without reopening an intent already invalidated by a denial or an empty list.
    const forgetDisplayedTasks = () => setSnapshot(current =>
      current?.scope === scope && (current.status === 'denied' || current.items.length === 0) ? current : undefined);
    const refresh = async () => {
      window.clearTimeout(timer);
      if (!live || document.hidden || !navigator.onLine || request) return;
      const controller = new AbortController();
      request = controller;
      let next = IDLE_INTERVAL;
      try {
        const { items, observedAt } = await withRequestDeadline(controller, REQUEST_TIMEOUT, '小竹状态读取超时', signal =>
          mistApiRequest(path, { signal, cache: 'no-store' }) as Promise<{ items: AgentTaskActivity[]; observedAt?:number }>);
        if (!live || controller.signal.aborted) return;
        if (!Array.isArray(items)) throw Error('小竹状态响应无效');
        setSnapshot({ scope, status: 'ready', items });
        const clock = observeXiaozhuServerClock(observedAt);
        setObservation(prior => clock || prior?.scope !== scope ? {scope,clock} : prior);
        recentlyActive = items.length > 0;
        if (recentlyActive) next = ACTIVE_INTERVAL;
      } catch (error) {
        if (!live || controller.signal.reason === suspended) return;
        const status = (error as {status?: number} | undefined)?.status;
        const transient = controller.signal.aborted || status === 0 || status === 408 || (status ?? 0) >= 500;
        if (recentlyActive && transient) next = ACTIVE_INTERVAL;
        recentlyActive = false;
        if (!document.hidden) {
          if (status === 401 || status === 403 || status === 404) setSnapshot({ scope, status: 'denied' });
          else forgetDisplayedTasks();
        }
      } finally {
        request = undefined;
        if (live && !document.hidden && navigator.onLine) timer = window.setTimeout(() => void refresh(), recheck ? 0 : next);
        recheck = false;
      }
    };
    const update = () => {
      if (document.hidden || !navigator.onLine) return;
      if (request) recheck = true;
      else void refresh();
    };
    const suspend = () => {
      window.clearTimeout(timer);
      recheck = false;
      request?.abort(suspended);
      forgetDisplayedTasks();
    };
    const wake = () => {
      if (document.hidden) suspend();
      else update();
    };
    window.addEventListener('bambook:agent-task-update', update);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('offline', suspend);
    window.addEventListener('online', update);
    void refresh();
    return () => {
      live = false;
      window.clearTimeout(timer);
      request?.abort();
      window.removeEventListener('bambook:agent-task-update', update);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('offline', suspend);
      window.removeEventListener('online', update);
    };
  }, [path, scope, enabled]);
  const current = enabled && snapshot?.scope === scope ? snapshot : undefined;
  return {
    items: current?.status === 'ready' ? current.items : [],
    status: !enabled || !path ? 'denied' : current?.status ?? 'unknown',
    clock: enabled ? (observation?.scope === scope ? observation.clock : null) : undefined,
  };
}

export function activeModelFallbackSince(task: Pick<AgentTaskView, 'state' | 'executionStage' | 'runnerStatus' | 'modelFallbackSince'>) {
  const since = task.modelFallbackSince;
  if (task.state === 'running' && task.executionStage === 'model' && !task.runnerStatus
    && typeof since === 'string' && Number.isFinite(Date.parse(since))) return since;
}

export function xiaozhuActivityLabel(task: AgentTaskActivity) {
  if (task.runnerStatus === 'heartbeat_stale') return '执行进度暂未更新';
  if (task.runnerStatus === 'awaiting_reclaim') return '待重新领取';
  const modelWait = xiaozhuModelWaitLabel(task);
  if (modelWait) return modelWait;
  if (task.retrying) return '等待模型重试';
  if (task.state === 'queued') return '待执行';
  return task.currentStep || '办理中';
}

type TaskModelProgress = Pick<AgentTaskView, 'state' | 'contentRestricted' | 'waitingForModelQuota' | 'runnerStatus' |
  'executionIssue' | 'executionStage' | 'modelFallbackSince' | 'preparingModel'>;

export function xiaozhuModelRetryAt(task: TaskModelProgress) {
  if (task.state === 'queued' && !task.contentRestricted && !task.runnerStatus && !isWaitingForModelQuota(task))
    return task.executionIssue?.retryAt;
}

export function xiaozhuModelWaitLabel(task: TaskModelProgress): string | undefined {
  if (isWaitingForModelQuota(task)) return MODEL_QUOTA_WAIT_LABEL;
  if (xiaozhuModelRetryAt(task)) {
    return task.executionIssue?.code === 'model_timeout' ? '模型响应超时，等待重试' : '等待模型重试';
  }
  if (task.state !== 'running' || task.executionStage !== 'model') return;
  if (task.preparingModel) return '正在准备资料';
  if (activeModelFallbackSince(task)) return '正在等待备用模型';
  return task.executionIssue ? '正在重试模型' : '正在等待模型';
}
