import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveBuildSha } from '../buildVersion';

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'bambook-build-version-')); });
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it('reports the packaged commit when no deployment override is provided', () => {
  const commit = 'a'.repeat(40);
  vi.stubEnv('BUILD_SHA', undefined);
  writeFileSync(path.join(root, 'build-version.json'), JSON.stringify({ commit }));
  expect(resolveBuildSha(root)).toBe(commit);
});

it('preserves the existing deployment override even with a valid release marker', () => {
  vi.stubEnv('BUILD_SHA', 'test-build');
  writeFileSync(path.join(root, 'build-version.json'), JSON.stringify({ commit: 'a'.repeat(40) }));
  expect(resolveBuildSha(root)).toBe('test-build');
});

it('reports unknown without a release marker, override or git checkout', () => {
  vi.stubEnv('BUILD_SHA', undefined);
  expect(resolveBuildSha(root)).toBe('unknown');
});
