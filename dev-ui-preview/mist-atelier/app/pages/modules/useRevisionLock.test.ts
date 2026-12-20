// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRevisionLock, validRevision } from './useRevisionLock';

type LockApi = ReturnType<typeof useRevisionLock>;

function mountHook(initialScope: string, initialRevision: number | undefined, onScopeChange?: () => void) {
  let latest!: LockApi;
  let host: HTMLDivElement | null = document.createElement('div');
  document.body.append(host);
  const root: Root = createRoot(host);

  function Harness({ scope, rev, cb }: { scope: string; rev: number | undefined; cb?: () => void }) {
    renderCount += 1;
    latest = useRevisionLock(scope, rev, cb);
    return null;
  }

  let renderCount = 0;

  const render = async (scope: string, rev: number | undefined, cb = onScopeChange) => {
    await act(async () => {
      root.render(
        React.createElement(
          React.StrictMode,
          null,
          React.createElement(Harness, { scope, rev, cb }),
        ),
      );
    });
  };

  const unmount = async () => {
    await act(async () => {
      root.unmount();
    });
    host?.remove();
    host = null;
  };

  return {
    get lock() {
      return latest;
    },
    get renderCount() {
      return renderCount;
    },
    mount: () => render(initialScope, initialRevision, onScopeChange),
    rerender: render,
    unmount,
  };
}

describe('validRevision', () => {
  it('accepts zero and non-negative safe integers only', () => {
    expect(validRevision(0)).toBe(0);
    expect(validRevision(1)).toBe(1);
    expect(validRevision(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);

    expect(validRevision(-1)).toBeUndefined();
    expect(validRevision(NaN)).toBeUndefined();
    expect(validRevision(Infinity)).toBeUndefined();
    expect(validRevision(-Infinity)).toBeUndefined();
    expect(validRevision(1.5)).toBeUndefined();
    expect(validRevision(Number.MAX_SAFE_INTEGER + 1)).toBeUndefined();
    expect(validRevision('1')).toBeUndefined();
    expect(validRevision(null)).toBeUndefined();
    expect(validRevision(undefined)).toBeUndefined();
    expect(validRevision({})).toBeUndefined();
  });
});

describe('useRevisionLock', () => {
  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('keeps callbacks stable and isCurrent true under StrictMode double-effect', async () => {
    const h = mountHook('ws-a', 3);
    await h.mount();

    const firstSnap = h.lock.capture();
    expect(firstSnap).toEqual({ scope: 'ws-a', epoch: 0, expectedRevision: 3 });
    expect(h.lock.isCurrent(firstSnap.scope, firstSnap.epoch)).toBe(true);

    const prevFns = {
      isCurrent: h.lock.isCurrent,
      resolveRevision: h.lock.resolveRevision,
      capture: h.lock.capture,
      recordReceipt: h.lock.recordReceipt,
    };

    await h.rerender('ws-a', 4);
    expect(h.lock.isCurrent).toBe(prevFns.isCurrent);
    expect(h.lock.resolveRevision).toBe(prevFns.resolveRevision);
    expect(h.lock.capture).toBe(prevFns.capture);
    expect(h.lock.recordReceipt).toBe(prevFns.recordReceipt);
    expect(h.lock.capture().expectedRevision).toBe(4);

    await h.unmount();
    expect(h.lock.isCurrent(firstSnap.scope, firstSnap.epoch)).toBe(false);
  });

  it('advances ackRevision monotonically and ignores regressive or invalid receipts', async () => {
    const h = mountHook('ws-a', 2);
    await h.mount();

    const s0 = h.lock.capture();
    expect(s0.expectedRevision).toBe(2);

    await act(async () => {
      h.lock.recordReceipt(s0.expectedRevision, { revision: 5 }, s0.scope, s0.epoch);
    });
    expect(h.lock.capture().expectedRevision).toBe(5);
    expect(h.lock.resolveRevision(3)).toBe(5);
    expect(h.lock.resolveRevision(7)).toBe(7);

    // Lower receipt must never regress ackRevision.
    await act(async () => {
      h.lock.recordReceipt(5, { revision: 4 }, s0.scope, s0.epoch);
    });
    expect(h.lock.capture().expectedRevision).toBe(5);

    // Non-numeric / negative receipt must not corrupt ackRevision or consume sentRevision if invalid.
    await act(async () => {
      h.lock.recordReceipt(-1, { revision: NaN }, s0.scope, s0.epoch);
    });
    expect(h.lock.capture().expectedRevision).toBe(5);

    await h.unmount();
  });

  it('tracks consumedRevision on receipt without revision until live revision advances past it', async () => {
    const h = mountHook('ws-a', 5);
    await h.mount();

    const s0 = h.lock.capture();
    expect(s0.expectedRevision).toBe(5);

    await act(async () => {
      h.lock.recordReceipt(5, { ok: true }, s0.scope, s0.epoch);
    });
    // Live revision is still lagging at 5, so expectedRevision is cleared.
    expect(h.lock.capture().expectedRevision).toBeUndefined();
    expect(h.lock.resolveRevision(5)).toBeUndefined();
    expect(h.lock.resolveRevision(4)).toBeUndefined();
    expect(h.lock.resolveRevision(6)).toBe(6);

    // When renderedRevision advances to 6, consumedRevision clears automatically.
    await h.rerender('ws-a', 6);
    expect(h.lock.capture().expectedRevision).toBe(6);
    expect(h.lock.resolveRevision(6)).toBe(6);

    await h.unmount();
  });

  it('clears ackRevision when a receipt without revision consumes the acked revision', async () => {
    const h = mountHook('ws-a', 2);
    await h.mount();

    const s0 = h.lock.capture();
    await act(async () => {
      h.lock.recordReceipt(s0.expectedRevision, { revision: 6 }, s0.scope, s0.epoch);
    });
    expect(h.lock.capture().expectedRevision).toBe(6);

    await act(async () => {
      h.lock.recordReceipt(6, undefined, s0.scope, s0.epoch);
    });
    expect(h.lock.capture().expectedRevision).toBeUndefined();
    expect(h.lock.resolveRevision(6)).toBeUndefined();
    expect(h.lock.resolveRevision(7)).toBe(7);

    // A later receipt strictly higher than consumed clears consumed and restores ack.
    await act(async () => {
      h.lock.recordReceipt(undefined, { revision: 8 }, s0.scope, s0.epoch);
    });
    expect(h.lock.capture().expectedRevision).toBe(8);

    await h.unmount();
  });

  it('sanitizes invalid renderedRevision values and invalid resolveRevision inputs', async () => {
    const h = mountHook('ws-a', -1);
    await h.mount();

    expect(h.lock.capture().expectedRevision).toBeUndefined();
    expect(h.lock.resolveRevision(NaN)).toBeUndefined();
    expect(h.lock.resolveRevision(-5)).toBeUndefined();
    expect(h.lock.resolveRevision(0)).toBe(0);

    await h.rerender('ws-a', 0);
    expect(h.lock.capture().expectedRevision).toBe(0);

    await h.rerender('ws-a', NaN);
    expect(h.lock.capture().expectedRevision).toBeUndefined();

    await h.unmount();
  });

  it('increments epoch on A -> B -> A switch, invokes onScopeChange, and rejects stale receipts', async () => {
    const onScopeChange = vi.fn();
    const h = mountHook('scope-A', 10, onScopeChange);
    await h.mount();

    const snapA1 = h.lock.capture();
    expect(snapA1).toEqual({ scope: 'scope-A', epoch: 0, expectedRevision: 10 });
    expect(onScopeChange).not.toHaveBeenCalled();

    await act(async () => {
      h.lock.recordReceipt(10, { revision: 12 }, snapA1.scope, snapA1.epoch);
    });
    expect(h.lock.capture().expectedRevision).toBe(12);

    // Switch A -> B
    await h.rerender('scope-B', 1);
    const snapB = h.lock.capture();
    expect(snapB).toEqual({ scope: 'scope-B', epoch: 1, expectedRevision: 1 });
    expect(onScopeChange).toHaveBeenCalledTimes(1);
    expect(h.lock.isCurrent(snapA1.scope, snapA1.epoch)).toBe(false);

    // Switch B -> A
    await h.rerender('scope-A', 10);
    const snapA2 = h.lock.capture();
    expect(snapA2).toEqual({ scope: 'scope-A', epoch: 2, expectedRevision: 10 });
    expect(onScopeChange).toHaveBeenCalledTimes(2);
    expect(h.lock.isCurrent(snapA1.scope, snapA1.epoch)).toBe(false);
    expect(h.lock.isCurrent(snapA2.scope, snapA2.epoch)).toBe(true);

    // Late receipt from first A epoch must be ignored even though scope name matches.
    await act(async () => {
      h.lock.recordReceipt(10, { revision: 99 }, snapA1.scope, snapA1.epoch);
    });
    expect(h.lock.capture().expectedRevision).toBe(10);

    await h.unmount();
  });

  it('ignores late receipts after unmount', async () => {
    const h = mountHook('ws-a', 3);
    await h.mount();

    const s0 = h.lock.capture();
    expect(s0.expectedRevision).toBe(3);
    await h.unmount();

    expect(h.lock.isCurrent(s0.scope, s0.epoch)).toBe(false);
    // Should be a safe no-op with no state update error and expectedRevision unchanged.
    expect(() => {
      h.lock.recordReceipt(3, { revision: 10 }, s0.scope, s0.epoch);
    }).not.toThrow();
    expect(h.lock.capture().expectedRevision).toBe(3);
  });

  it('ignores stale receipts at or below consumedRevision without overwriting ack or re-rendering', async () => {
    const h = mountHook('ws-a', 5);
    await h.mount();

    const s0 = h.lock.capture();
    expect(s0.expectedRevision).toBe(5);

    // Receipt without revision consumes sentRevision=5.
    await act(async () => {
      h.lock.recordReceipt(5, {}, s0.scope, s0.epoch);
    });
    expect(h.lock.capture().expectedRevision).toBeUndefined();

    const rendersBeforeStale = h.renderCount;
    await act(async () => {
      h.lock.recordReceipt(5, { revision: 4 }, s0.scope, s0.epoch);
      h.lock.recordReceipt(5, { revision: 5 }, s0.scope, s0.epoch);
    });
    expect(h.renderCount).toBe(rendersBeforeStale);
    expect(h.lock.capture().expectedRevision).toBeUndefined();

    // A genuinely newer receipt advances ack and clears consumed.
    await act(async () => {
      h.lock.recordReceipt(5, { revision: 6 }, s0.scope, s0.epoch);
    });
    expect(h.lock.capture().expectedRevision).toBe(6);

    await h.unmount();
  });

  it('consumes sentRevision=0 when receipt omits revision', async () => {
    const h = mountHook('ws-a', 0);
    await h.mount();

    const s0 = h.lock.capture();
    expect(s0.expectedRevision).toBe(0);

    await act(async () => {
      h.lock.recordReceipt(0, {}, s0.scope, s0.epoch);
    });
    expect(h.lock.capture().expectedRevision).toBeUndefined();

    // Advancing past 0 clears the consumed lock.
    await h.rerender('ws-a', 1);
    expect(h.lock.capture().expectedRevision).toBe(1);

    await h.unmount();
  });

  it('invokes the latest onScopeChange closure when scope changes in the same render', async () => {
    const cb1 = vi.fn();
    const cb2 = vi.fn();
    const h = mountHook('scope-A', 1, cb1);
    await h.mount();

    await h.rerender('scope-B', 2, cb2);
    expect(cb1).not.toHaveBeenCalled();
    expect(cb2).toHaveBeenCalledTimes(1);

    await h.unmount();
  });
});
