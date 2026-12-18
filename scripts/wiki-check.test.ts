import { describe, expect, it } from 'vitest';
import { snapshot } from './wiki-lib.mjs';
import {
  REGISTER_SHARED_SOURCES,
  findRelativeMdLinks,
  parsePlaybackArgs,
  pickMediaFailureStep,
} from './manual-playback-check.mjs';

describe('wiki-check snapshot & playback checker contracts', () => {
  it('keeps all 21 reference chapters verified with zero stale and zero unverified chapters', () => {
    const snap = snapshot();
    expect(snap.chapters.length).toBeGreaterThanOrEqual(21);
    const stale = snap.chapters.filter(c => c.verdict === 'stale');
    const unverified = snap.chapters.filter(c => c.verdict === 'unverified' || c.verdict === 'unknown-commit');
    expect(stale.map(c => c.slug), 'stale chapters').toEqual([]);
    expect(unverified.map(c => c.slug), 'unverified chapters').toEqual([]);
    expect(snap.badMedia).toEqual([]);
  }, 15000);

  it('tracks manual-embeds and wiki/roles in playback register sources and detects relative .md dead links', () => {
    expect(REGISTER_SHARED_SOURCES).toContain('scripts/manual-embeds.mjs');
    expect(REGISTER_SHARED_SOURCES).toContain('wiki/roles');
    expect(findRelativeMdLinks([
      '#sop-signatures-and-seals',
      'https://example.com/guide.md',
      '../sop/signatures-and-seals.md',
      './other.md#sec',
      'plain.md',
    ])).toEqual(['../sop/signatures-and-seals.md', './other.md#sec', 'plain.md']);
  });

  it('picks media failure step dynamically for any step count and parses --showcase mode cleanly', () => {
    expect(pickMediaFailureStep(1)).toBe(0);
    expect(pickMediaFailureStep(2)).toBe(1);
    expect(pickMediaFailureStep(3)).toBe(2);
    expect(pickMediaFailureStep(8)).toBe(2);

    expect(parsePlaybackArgs(['--showcase'])).toMatchObject({
      lessonId: '',
      showcaseTarget: 'role-logistics',
      doRegister: false,
    });
    expect(parsePlaybackArgs(['--showcase', '#role-sales'])).toMatchObject({
      lessonId: '',
      showcaseTarget: 'role-sales',
    });
    expect(parsePlaybackArgs(['tutorial-settlement', '--showcase', 'role-admin'])).toMatchObject({
      lessonId: 'tutorial-settlement',
      showcaseTarget: 'role-admin',
    });
  });
});
