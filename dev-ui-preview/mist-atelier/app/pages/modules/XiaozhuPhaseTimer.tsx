import React from 'react';
import { ui } from '../../../../../services/interfaceLanguage';
import { XiaozhuServerClockContext, xiaozhuNow } from '../../runtime/xiaozhuServerClock';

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
