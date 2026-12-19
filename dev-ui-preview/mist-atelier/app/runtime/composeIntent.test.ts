import { afterEach, describe, expect, it } from 'vitest';
import { clearComposeIntent, setComposeIntent, takeComposeIntent } from './composeIntent';

describe('composeIntent scope isolation', () => {
  afterEach(() => {
    clearComposeIntent();
  });

  it('delivers intent only to matching user:workspace scope', () => {
    setComposeIntent({ to: 'a@example.com', subject: 'Quote A', fileIds: ['f1'], links: [{ kind: 'customer', id: 'c1' }] }, 'user-a:ws-1');
    expect(takeComposeIntent('user-a:ws-1')).toEqual({
      to: 'a@example.com',
      subject: 'Quote A',
      fileIds: ['f1'],
      links: [{ kind: 'customer', id: 'c1' }],
    });
    expect(takeComposeIntent('user-a:ws-1')).toBeNull();
  });

  it('prevents User B or another workspace from taking User A intent and discards it', () => {
    setComposeIntent({ to: 'secret@example.com', subject: 'Private Quote' }, 'user-a:ws-1');
    expect(takeComposeIntent('user-b:ws-1')).toBeNull();
    // Discarded on mismatch so subsequent reads also return null.
    expect(takeComposeIntent('user-a:ws-1')).toBeNull();

    setComposeIntent({ to: 'secret@example.com', subject: 'Workspace 1 Quote' }, 'user-a:ws-1');
    expect(takeComposeIntent('user-a:ws-2')).toBeNull();
    expect(takeComposeIntent('user-a:ws-1')).toBeNull();
  });

  it('fails closed on empty or incomplete scope and clears on logout', () => {
    setComposeIntent({ subject: 'No user' }, ':ws-1');
    expect(takeComposeIntent(':ws-1')).toBeNull();
    setComposeIntent({ subject: 'No workspace' }, 'user-a:');
    expect(takeComposeIntent('user-a:')).toBeNull();
    setComposeIntent({ subject: 'Empty' }, '');
    expect(takeComposeIntent('')).toBeNull();

    setComposeIntent({ subject: 'Before logout' }, 'user-a:ws-1');
    clearComposeIntent();
    expect(takeComposeIntent('user-a:ws-1')).toBeNull();
  });

  it('W78 NOTE: returns null without wiping pending intent when expectedScope is invalid', () => {
    setComposeIntent({ to: 'keep@example.com', subject: 'Keep Me' }, 'user-a:ws-1');
    expect(takeComposeIntent('')).toBeNull();
    expect(takeComposeIntent(':ws-1')).toBeNull();
    expect(takeComposeIntent('user-a:')).toBeNull();
    expect(takeComposeIntent('user-a:ws-1')).toEqual({
      to: 'keep@example.com',
      subject: 'Keep Me',
      fileIds: [],
      links: [],
    });
  });
});
