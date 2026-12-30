import React from 'react';

export const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export const maxValidRevision = (...revisions: unknown[]): number | undefined => {
  let best: number | undefined;
  for (const rev of revisions) {
    const v = validRevision(rev);
    if (v !== undefined && (best === undefined || v > best)) best = v;
  }
  return best;
};

export const isRevisionConflictError = (err: unknown): boolean => {
  const o = err as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
  if (!o || typeof o !== 'object') return false;
  if (o.code === 'REVISION_CONFLICT') return true;
  return (o.status === 409 || o.statusCode === 409) && !o.code;
};

export type RevisionLockSnapshot = {
  scope: string;
  epoch: number;
  expectedRevision: number | undefined;
};

/**
 * Tracks a monotonically advancing optimistic-concurrency revision lock scoped to `scopeKey`.
 *
 * - Sanitizes `renderedRevision` with `validRevision` (non-negative safe integers only).
 * - Increments `epoch` and resets ack/consumed state whenever `scopeKey` changes, then invokes `onScopeChange`.
 * - Keeps memoized callbacks (`isCurrent`, `resolveRevision`, `capture`, `recordReceipt`) safe under React StrictMode.
 */
export function useRevisionLock(
  scopeKey: string,
  renderedRevision: number | undefined,
  onScopeChange?: () => void,
  getLiveRevision?: () => number | undefined,
) {
  const [, bump] = React.useState(0);
  const mountedRef = React.useRef(true);
  const activeScopeRef = React.useRef(scopeKey);
  const prevScopeRef = React.useRef(scopeKey);
  const latestScopeRef = React.useRef(scopeKey);
  const latestRenderedRef = React.useRef<number | undefined>(validRevision(renderedRevision));
  latestScopeRef.current = scopeKey;
  latestRenderedRef.current = validRevision(renderedRevision);
  const scopeEpochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(validRevision(renderedRevision));
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const onScopeChangeRef = React.useRef(onScopeChange);
  const getLiveRevisionRef = React.useRef(getLiveRevision);
  getLiveRevisionRef.current = getLiveRevision;

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useLayoutEffect(() => {
    onScopeChangeRef.current = onScopeChange;
  });

  React.useLayoutEffect(() => {
    const cleanRev = validRevision(renderedRevision);
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = cleanRev;
      onScopeChangeRef.current?.();
      return;
    }
    renderedRevisionRef.current = cleanRev;
    if (
      consumedRevisionRef.current !== undefined &&
      cleanRev !== undefined &&
      cleanRev > consumedRevisionRef.current
    ) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision]);

  const isCurrent = React.useCallback(
    (boundScope: string, capturedEpoch: number) =>
      mountedRef.current &&
      activeScopeRef.current === boundScope &&
      scopeEpochRef.current === capturedEpoch,
    [],
  );

  const resolveRevision = React.useCallback((liveInput: number | undefined): number | undefined => {
    const live = validRevision(liveInput);
    const consumed = consumedRevisionRef.current;
    const activeConsumed =
      consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate =
      live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) {
      return undefined;
    }
    return candidate;
  }, []);

  const capture = React.useCallback(
    (): RevisionLockSnapshot => {
      const sameScope = activeScopeRef.current === latestScopeRef.current;
      if (!sameScope) {
        return {
          scope: latestScopeRef.current,
          epoch: scopeEpochRef.current + 1,
          expectedRevision: validRevision(getLiveRevisionRef.current?.()) ?? latestRenderedRef.current,
        };
      }
      const liveNow = maxValidRevision(getLiveRevisionRef.current?.(), renderedRevisionRef.current, latestRenderedRef.current);
      return {
        scope: activeScopeRef.current,
        epoch: scopeEpochRef.current,
        expectedRevision: resolveRevision(liveNow),
      };
    },
    [resolveRevision],
  );

  const refreshOnConflict = React.useCallback(
    (snap: RevisionLockSnapshot, err: unknown, liveOverride?: number | undefined): boolean => {
      if (!isRevisionConflictError(err) || !isCurrent(snap.scope, snap.epoch) || activeScopeRef.current !== latestScopeRef.current) return false;
      consumedRevisionRef.current = undefined;
      const liveNow = maxValidRevision(liveOverride, getLiveRevisionRef.current?.(), renderedRevisionRef.current, latestRenderedRef.current);
      if (liveNow !== undefined) renderedRevisionRef.current = liveNow;
      snap.expectedRevision = resolveRevision(liveNow);
      return true;
    },
    [isCurrent, resolveRevision],
  );

  const recordReceipt = React.useCallback(
    (
      sentRevision: number | undefined,
      receipt: unknown,
      boundScope: string,
      capturedEpoch: number,
    ) => {
      if (!isCurrent(boundScope, capturedEpoch)) return;
      const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
      const cleanSent = validRevision(sentRevision);
      let changed = false;
      if (nextRev !== undefined) {
        const prevAck = ackRevisionRef.current;
        const effective = prevAck !== undefined && prevAck > nextRev ? prevAck : nextRev;
        if (consumedRevisionRef.current !== undefined && effective <= consumedRevisionRef.current) {
          return;
        }
        if (ackRevisionRef.current !== effective) {
          ackRevisionRef.current = effective;
          changed = true;
        }
        if (consumedRevisionRef.current !== undefined && effective > consumedRevisionRef.current) {
          consumedRevisionRef.current = undefined;
          changed = true;
        }
      } else if (cleanSent !== undefined) {
        const nextConsumed =
          consumedRevisionRef.current !== undefined
            ? Math.max(consumedRevisionRef.current, cleanSent)
            : cleanSent;
        if (consumedRevisionRef.current !== nextConsumed) {
          consumedRevisionRef.current = nextConsumed;
          changed = true;
        }
        if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= nextConsumed) {
          ackRevisionRef.current = undefined;
          changed = true;
        }
      }
      if (changed) bump((n) => n + 1);
    },
    [isCurrent],
  );

  return { isCurrent, resolveRevision, capture, recordReceipt, refreshOnConflict };
}
