import { describe, expect, it } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { setupItems } from './SetupChecklist';

describe('SetupChecklist permission filtering and department onboarding', () => {
  const emptyState = () => {
    const state = createMistState({ id: () => 'id', now: '2026-11-30T00:00:00Z', actorName: '张岚' }, 'empty');
    state.members = [{ id: 'admin-1', name: '张岚', role: '管理员' } as any];
    return state;
  };

  it('hides inaccessible business links from a pure company administrator and guides department setup', () => {
    const pureAdminViews = new Set(['cockpit', 'calendar', 'hr', 'settings', 'admin-panel']);
    const items = setupItems(emptyState(), undefined, view => pureAdminViews.has(view));
    const ids = items.map(i => i.id);
    expect(ids).toEqual(['profile', 'departments', 'accounts', 'groups']);
    expect(ids).not.toContain('mail');
    expect(ids).not.toContain('bank');
    expect(ids).not.toContain('opening');
  });

  it('includes mail, bank and opening-balance items when the administrator has business view access', () => {
    const items = setupItems(emptyState(), undefined, () => true);
    expect(items.map(i => i.id)).toEqual(['profile', 'departments', 'accounts', 'groups', 'mail', 'bank', 'opening']);
  });
});
