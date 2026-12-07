// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest';
import { preferredDomain, rememberPreferredDomain } from './domainPreference';

beforeEach(() => {
  localStorage.clear();
});

it('returns null by default when no preference is stored and member has no single group', () => {
  expect(preferredDomain({ userId: 'u1', workspaceId: 'w1', state: null })).toBeNull();
});

it('remembers and restores the user preferred domain scoped by user and workspace', () => {
  rememberPreferredDomain('fabric', { userId: 'u1', workspaceId: 'w1' });
  expect(preferredDomain({ userId: 'u1', workspaceId: 'w1' })).toBe('fabric');
  expect(preferredDomain({ userId: 'u2', workspaceId: 'w1' })).toBeNull();
  expect(preferredDomain({ userId: 'u1', workspaceId: 'w2' })).toBeNull();

  rememberPreferredDomain('garment', { userId: 'u1', workspaceId: 'w1' });
  expect(preferredDomain({ userId: 'u1', workspaceId: 'w1' })).toBe('garment');
});

it('falls back to single-domain memberGroups when the user has not switched manually yet', () => {
  const state = {
    memberGroups: [
      { userId: 'fabric-sales', name: '面料业务员', groups: ['fabric'] as const, updatedAt: '', updatedBy: '' },
      { userId: 'both-sales', name: '全能业务员', groups: ['garment', 'fabric'] as const, updatedAt: '', updatedBy: '' },
    ],
  } as never;
  expect(preferredDomain({ userId: 'fabric-sales', workspaceId: 'w1', state })).toBe('fabric');
  expect(preferredDomain({ userId: 'both-sales', workspaceId: 'w1', state })).toBeNull();
  // Manual choice overrides memberGroups fallback.
  rememberPreferredDomain('garment', { userId: 'fabric-sales', workspaceId: 'w1' });
  expect(preferredDomain({ userId: 'fabric-sales', workspaceId: 'w1', state })).toBe('garment');
});
