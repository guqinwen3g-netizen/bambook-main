// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  confirmLogoutCapability,
  pendingLogoutCapabilities,
  queueLogoutCapability,
  storeLogoutCapability,
} from './logoutCapabilities';

describe('logoutCapabilities key bounding', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('hashes dot-less long tickets into bounded storage keys while preserving round-trip confirmation', () => {
    const base = 'https://example.test/api';
    const rawTicket = 'opaque-secret-' + 'x'.repeat(500);
    storeLogoutCapability(base, rawTicket, 'u-1');
    const queued = queueLogoutCapability(base, 'u-1');
    expect(queued).toEqual({ ticket: rawTicket, userId: 'u-1' });

    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) keys.push(key);
    }
    expect(keys).toHaveLength(1);
    expect(keys[0].length).toBeLessThan(120);
    expect(keys[0]).not.toContain('opaque-secret-');

    expect(pendingLogoutCapabilities(base)).toEqual([{ ticket: rawTicket, userId: 'u-1' }]);
    confirmLogoutCapability(base, queued!);
    expect(pendingLogoutCapabilities(base)).toEqual([]);
  });

  it('keeps dotted short ticket suffixes readable and hashes overly long suffixes', () => {
    const base = 'https://example.test/api';
    storeLogoutCapability(base, 'purpose.logout.shortId', 'u-1');
    queueLogoutCapability(base, 'u-1');
    storeLogoutCapability(base, 'purpose.logout.' + 'y'.repeat(300), 'u-2');
    queueLogoutCapability(base, 'u-2');

    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) keys.push(key);
    }
    expect(keys.some(k => k.endsWith(':shortId'))).toBe(true);
    expect(keys.every(k => k.length < 120)).toBe(true);
    expect(pendingLogoutCapabilities(base)).toHaveLength(2);
  });
});
