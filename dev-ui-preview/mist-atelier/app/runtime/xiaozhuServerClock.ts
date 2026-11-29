import { createContext } from 'react';

export type XiaozhuServerClock = { observedAt: number; receivedAt: number };
export const XiaozhuServerClockContext = createContext<XiaozhuServerClock | null | undefined>(undefined);

export function observeXiaozhuServerClock(observedAt: unknown): XiaozhuServerClock | undefined {
  if (typeof observedAt !== 'number' || !Number.isSafeInteger(observedAt) || observedAt <= 0) return;
  return { observedAt, receivedAt: performance.now() };
}

export function xiaozhuNow(clock?: XiaozhuServerClock) {
  return clock ? clock.observedAt + Math.max(0, performance.now() - clock.receivedAt) : Date.now();
}
