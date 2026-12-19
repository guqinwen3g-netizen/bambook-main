/**
 * Normalize Express `req.path` for security guard matching:
 * Express routing is case-insensitive and tolerant of repeated/trailing slashes.
 */
export function normalizeGuardPath(path: string): string {
  const withoutQuery = (path || '/').split('?')[0] || '/';
  const collapsed = withoutQuery.toLowerCase().replace(/\/{2,}/g, '/');
  const trimmed = collapsed.replace(/\/+$/, '');
  return trimmed || '/';
}
