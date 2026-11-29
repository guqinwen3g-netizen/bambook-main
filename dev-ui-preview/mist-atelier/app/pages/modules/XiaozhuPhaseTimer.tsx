import React from 'react';
import type { AgentTaskActivity } from '../../../../../server/src/shared/mistAgentTasks';
import { ui } from '../../../../../services/interfaceLanguage';
import { activeModelFallbackSince, xiaozhuModelRetryAt } from '../../runtime/xiaozhuActivity';
import { XiaozhuServerClockContext, xiaozhuNow } from '../../runtime/xiaozhuServerClock';

export function XiaozhuActivityTimer({ task }: { task: AgentTaskActivity }) {
  const retryAt = xiaozhuModelRetryAt(task);
  if (retryAt) return <> <XiaozhuPhaseTimer at={retryAt} countdown /></>;
  if (task.state !== 'running' || task.runnerStatus) return null;
  const since = activeModelFallbackSince(task) ??
    (task.executionStage === 'model' || task.currentStep ? task.executionStageSince : undefined);
  return since ? <> <XiaozhuPhaseTimer at={since} /></> : null;
}

export function XiaozhuPhaseTimer({ at, countdown = false }: { at: string; countdown?: boolean }) {
  const clock = React.useContext(XiaozhuServerClockContext);
  const [, tick] = React.useReducer(value => value+1, 0);
  const target = Date.parse(at);
  const now = clock === null ? undefined : xiaozhuNow(clock);
  React.useEffect(() => {
    if (clock === null || !Number.isFinite(target) || (countdown && xiaozhuNow(clock) >= target)) return;
    const timer = window.setInterval(() => {
      tick();
      if (countdown && xiaozhuNow(clock) >= target) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [target, countdown, clock]);
  if (now === undefined || !Number.isFinite(target)) return null;
  const seconds = countdown ? Math.ceil((target - now) / 1000) : Math.max(0, Math.floor((now - target) / 1000));
  if (countdown && seconds <= 0) return null;
  return <span className="mist-xz-elapsed" role="timer" aria-live="off">· {countdown ? ui`最早 ${seconds} 秒后重试` : ui`${seconds} 秒`}</span>;
}
