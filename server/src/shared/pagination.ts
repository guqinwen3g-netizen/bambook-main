export const DEFAULT_LIST_TAKE = 500;
export const MAX_LIST_TAKE = 1000;
/** 远低于 PostgreSQL INT4 上限（2147483647），避免大偏移引发数据库错误或深翻页拖垮查询。 */
export const MAX_LIST_SKIP = 100_000;

export type ParsedListPagination =
  | { ok: true; take: number; skip?: number }
  | { ok: false; message: string };

export function parseListPagination(
  query: Record<string, unknown>,
  defaultTake = DEFAULT_LIST_TAKE,
  maxTake = MAX_LIST_TAKE,
  maxSkip = MAX_LIST_SKIP,
): ParsedListPagination {
  const rawTake = query.take;
  let take = defaultTake;
  if (rawTake !== undefined && rawTake !== '') {
    if (typeof rawTake !== 'string' || !/^\d+$/.test(rawTake)) {
      return { ok: false, message: 'take 须为正整数。' };
    }
    const parsed = Number(rawTake);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      return { ok: false, message: 'take 须为正整数。' };
    }
    take = Math.min(parsed, maxTake);
  }
  const rawSkip = query.skip;
  if (rawSkip !== undefined && rawSkip !== '') {
    if (typeof rawSkip !== 'string' || !/^\d+$/.test(rawSkip)) {
      return { ok: false, message: 'skip 须为非负整数。' };
    }
    const parsed = Number(rawSkip);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > maxSkip) {
      return { ok: false, message: `skip 须为 0 至 ${maxSkip} 之间的整数。` };
    }
    return { ok: true, take, skip: parsed };
  }
  return { ok: true, take };
}

/** 配合查询层 take + 1 预取一行，零额外 COUNT 查询判断是否存在下一页。 */
export function slicePaginatedRows<T>(rows: T[], take: number, skip?: number) {
  const hasMore = rows.length > take;
  return {
    items: hasMore ? rows.slice(0, take) : rows,
    hasMore,
    pagination: { take, skip: skip ?? 0, hasMore },
  };
}
