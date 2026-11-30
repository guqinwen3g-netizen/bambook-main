import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** A packaged release carries the commit even when git is unavailable on the host. */
export function resolveBuildSha(serverRoot = path.resolve(__dirname, '..')): string {
  if (process.env.BUILD_SHA) return process.env.BUILD_SHA;
  try {
    const version = JSON.parse(readFileSync(path.join(serverRoot, 'build-version.json'), 'utf8'));
    if (typeof version?.commit === 'string' && /^[a-f0-9]{40}$/.test(version.commit)) return version.commit;
  } catch {
    // Source checkouts do not have a generated release marker.
  }
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: serverRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || 'unknown';
  } catch {
    return 'unknown';
  }
}
