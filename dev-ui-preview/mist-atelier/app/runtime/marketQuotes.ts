/** Platform market reference quotes (Bank of China settlement rates, domestic spot materials). Reference values only. */
import React from 'react';
import { getAuthHeaders } from '../../../../services/authHeaders';
import type { MarketSnapshot } from '../../../../server/src/ai/marketQuotes';

const MARKET_QUOTES_TIMEOUT_MS = 15_000;
let cache: { at: number; value: MarketSnapshot } | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('bambook:mist:session-cleared', () => { cache = null; });
}
export function __resetMarketQuotesCacheForTest(): void { cache = null; }

export function useMarketQuotes(): MarketSnapshot | null {
  const [value, setValue] = React.useState<MarketSnapshot | null>(cache?.value ?? null);
  React.useEffect(() => {
    const onClear = () => { cache = null; setValue(null); };
    if (typeof window !== 'undefined') window.addEventListener('bambook:mist:session-cleared', onClear);
    if (cache && Date.now() - cache.at < 5 * 60 * 1000) {
      return () => { if (typeof window !== 'undefined') window.removeEventListener('bambook:mist:session-cleared', onClear); };
    }
    let live = true;
    const ctrl = new AbortController();
    const timer = typeof window !== 'undefined' ? window.setTimeout(() => ctrl.abort(), MARKET_QUOTES_TIMEOUT_MS) : undefined;
    fetch('/api/mist/market/quotes', { headers: getAuthHeaders(), credentials: 'include', signal: ctrl.signal })
      .then(r => (r.ok ? r.json() : null))
      .then(body => {
        const latest = (body?.latest ?? null) as MarketSnapshot | null;
        // 仅在接口成功且返回有效行情快照时缓存，严禁把 401/503 瞬时故障负缓存 5 分钟。
        if (latest) {
          cache = { at: Date.now(), value: latest };
          if (live) setValue(latest);
        }
      })
      .catch(() => undefined)
      .finally(() => { if (timer !== undefined) window.clearTimeout(timer); });
    return () => {
      live = false;
      ctrl.abort();
      if (timer !== undefined) window.clearTimeout(timer);
      if (typeof window !== 'undefined') window.removeEventListener('bambook:mist:session-cleared', onClear);
    };
  }, []);
  return value;
}
