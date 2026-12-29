/** Platform market reference quotes (Bank of China settlement rates, domestic spot materials). Reference values only. */
import React from 'react';
import { getAuthHeaders } from '../../../../services/authHeaders';
import { requestMistAuthRecheck } from './authRecheck';
import type { MarketSnapshot } from '../../../../server/src/ai/marketQuotes';

const MARKET_QUOTES_TIMEOUT_MS = 15_000;
let cache: { at: number; value: MarketSnapshot } | null = null;
let sessionEpoch = 0;
let inflight: { epoch: number; promise: Promise<MarketSnapshot | null>; controller: AbortController } | null = null;

function clearCacheAndInflight() {
  sessionEpoch += 1;
  cache = null;
  if (inflight) {
    inflight.controller.abort();
    inflight = null;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('bambook:mist:session-cleared', clearCacheAndInflight);
}
export function __resetMarketQuotesCacheForTest(): void { clearCacheAndInflight(); }

function fetchMarketQuotesSingleflight(): Promise<MarketSnapshot | null> {
  const epoch = sessionEpoch;
  if (inflight && inflight.epoch === epoch) return inflight.promise;
  const ctrl = new AbortController();
  const timer = typeof window !== 'undefined' ? window.setTimeout(() => ctrl.abort(), MARKET_QUOTES_TIMEOUT_MS) : undefined;
  const promise = fetch('/api/mist/market/quotes', { headers: getAuthHeaders(), credentials: 'include', signal: ctrl.signal })
    .then(r => {
      if (r.status === 401 && epoch === sessionEpoch && !ctrl.signal.aborted) requestMistAuthRecheck();
      if (!r.ok) {
        if (inflight?.promise === promise) inflight = null;
        return null;
      }
      return r.json();
    })
    .then(body => {
      if (inflight?.promise === promise) inflight = null;
      if (epoch !== sessionEpoch || ctrl.signal.aborted) return null;
      const latest = (body?.latest ?? null) as MarketSnapshot | null;
      // 仅在接口成功且返回有效行情快照时缓存，严禁把 401/503 瞬时故障负缓存 5 分钟。
      if (latest) {
        cache = { at: Date.now(), value: latest };
      }
      return latest;
    })
    .catch(() => {
      if (inflight?.promise === promise) inflight = null;
      return null;
    })
    .finally(() => {
      if (timer !== undefined) window.clearTimeout(timer);
      if (inflight?.promise === promise) inflight = null;
    });
  inflight = { epoch, promise, controller: ctrl };
  return promise;
}

export function useMarketQuotes(): MarketSnapshot | null {
  const [value, setValue] = React.useState<MarketSnapshot | null>(cache?.value ?? null);
  const [epochTick, setEpochTick] = React.useState(0);
  React.useEffect(() => {
    const onClear = () => {
      setValue(null);
      setEpochTick(t => t + 1);
    };
    if (typeof window !== 'undefined') window.addEventListener('bambook:mist:session-cleared', onClear);
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('bambook:mist:session-cleared', onClear);
    };
  }, []);
  React.useEffect(() => {
    if (cache && Date.now() - cache.at < 5 * 60 * 1000) {
      setValue(cache.value);
      return;
    }
    let live = true;
    const capturedEpoch = sessionEpoch;
    void fetchMarketQuotesSingleflight().then(latest => {
      if (live && latest && capturedEpoch === sessionEpoch) setValue(latest);
    });
    return () => { live = false; };
  }, [epochTick]);
  return value;
}
