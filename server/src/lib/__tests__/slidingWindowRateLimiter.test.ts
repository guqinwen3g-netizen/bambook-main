import { describe, expect, it } from 'vitest';
import { createSlidingWindowRateLimiter } from '../slidingWindowRateLimiter';

describe('slidingWindowRateLimiter', () => {
  it('allows requests up to maxPerWindow and returns retryAfterSeconds once exceeded', () => {
    let clock = 1_000;
    const limiter = createSlidingWindowRateLimiter({
      maxPerWindow: 2,
      windowMs: 10_000,
      maxTrackedKeys: 10,
      now: () => clock,
    });
    expect(limiter.check('u1')).toEqual({ ok: true });
    expect(limiter.check('u1')).toEqual({ ok: true });
    expect(limiter.check('u1')).toEqual({ ok: false, retryAfterSeconds: 10 });
    expect(limiter.check('u2')).toEqual({ ok: true });

    clock += 10_001;
    expect(limiter.check('u1')).toEqual({ ok: true });
  });

  it('bounds tracked keys by evicting expired and oldest entries', () => {
    let clock = 1_000;
    const limiter = createSlidingWindowRateLimiter({
      maxPerWindow: 5,
      windowMs: 10_000,
      maxTrackedKeys: 2,
      now: () => clock,
    });
    expect(limiter.check('k1')).toEqual({ ok: true });
    clock += 1_000;
    expect(limiter.check('k2')).toEqual({ ok: true });
    clock += 1_000;
    expect(limiter.check('k3')).toEqual({ ok: true });
    expect(limiter.trackedKeys()).toBe(2);
    expect(limiter.check('k1')).toEqual({ ok: true });
    expect(limiter.trackedKeys()).toBe(2);
  });

  it('respects weight and handles disabled limits', () => {
    const limiter = createSlidingWindowRateLimiter({
      maxPerWindow: 3,
      windowMs: 10_000,
      maxTrackedKeys: 5,
      now: () => 1_000,
    });
    expect(limiter.check('u1', 2)).toEqual({ ok: true });
    expect(limiter.check('u1', 2)).toMatchObject({ ok: false, retryAfterSeconds: 10 });

    const disabled = createSlidingWindowRateLimiter({
      maxPerWindow: 0,
      windowMs: 10_000,
      maxTrackedKeys: 5,
    });
    expect(disabled.check('u1')).toEqual({ ok: true });
  });
});
