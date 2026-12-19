import { describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMarketStore, exaCall, fetchMarketSnapshot, MarketQuoteWorker, MATERIALS, parseBocFx, parseExaHits, pickMaterial, sanitizeMarketMissingEntry } from './marketQuotes';

const boc = `| 货币名称 | 现汇买入价 | 现钞买入价 | 现汇卖出价 | 现钞卖出价 | 中行折算价 | 发布日期 | 发布时间 |
| 欧元 | 743.9 | 743.9 | 749.35 | 749.35 | 747.6 | 2026/11/03 17:19:19 | 17:19:19 |
| 日元 | 4.2052 | 4.2052 | 4.2377 | 4.2377 | 4.2357 | 2026/11/03 17:19:19 | 17:19:19 |
| 美元 | 666.03 | 666.03 | 668.83 | 668.83 | 671.5 | 2026/11/03 17:19:19 | 17:19:19 |`;
const sse = (text: string) => `event: message\ndata: ${JSON.stringify({ result: { content: [{ type: 'text', text }] } })}\n`;

describe('market reference quotes', () => {
  it('reads the Bank of China settlement (现汇买入) rate per unit, keeping the central reference apart', () => {
    const fx = parseBocFx(boc);
    expect(fx.find(q => q.currency === 'USD')).toMatchObject({ settlementBuy: 6.6603, centralReference: 6.715, publishedAt: '2026-11-03T17:19:19+08:00' });
    expect(fx.find(q => q.currency === 'JPY')!.settlementBuy).toBe(0.042052);
    expect(fx.some(q => q.currency === 'GBP')).toBe(false);
  });
  it('takes material prices only from dated pages that state a transaction price', () => {
    const hits = parseExaHits(['Title: 旧闻\nURL: https://a/1\nPublished: 2026-10-01T00:00:00.000Z\n3128B棉花价格指数报 15000 元/吨', 'Title: 今日\nURL: https://a/2\nPublished: 2026-11-03T00:00:00.000Z\n3128B棉花价格指数报 16773 元/吨', 'Title: 期货\nURL: https://a/3\nPublished: 2026-11-03T00:00:00.000Z\n棉花期货主力合约收报 13600'].join('\n---\n'));
    expect(pickMaterial(hits, MATERIALS[0], '2026-11-03')).toMatchObject({ price: 16773, date: '2026-11-03', url: 'https://a/2' });
    expect(pickMaterial(hits.slice(0, 1), MATERIALS[0], '2026-11-03')).toBeNull();
  });
  it('records missing values instead of guessing when a source fails', async () => {
    const calls: string[] = [];
    const fake = (async (_url: string, init: RequestInit) => { const body = JSON.parse(String(init.body)); calls.push(body.params.name); return new Response(body.params.name === 'web_fetch_exa' ? sse(boc) : sse('Title: x\nURL: https://x\nPublished: 2026-11-03\n无价格'), { status: 200 }); }) as typeof fetch;
    const snap = await fetchMarketSnapshot(new Date('2026-11-03T03:00:00Z'), fake);
    expect(snap.fx.map(q => q.currency).sort()).toEqual(['EUR', 'JPY', 'USD']);
    expect(snap.missing).toEqual(expect.arrayContaining(['GBP 现汇买入价', '棉花 3128B 现货成交价']));
    expect(calls[0]).toBe('web_fetch_exa');
    await expect(exaCall('web_fetch_exa', {}, (async () => new Response('', { status: 502 })) as typeof fetch)).rejects.toThrow('EXA_HTTP_502');
  });
  it('refreshes once per Beijing day after the morning quotation and keeps history in a private file', async () => {
    const store = createMarketStore(mkdtempSync(path.join(tmpdir(), 'market-')));
    let now = new Date('2026-11-03T01:00:00Z'), fetched = 0;
    const fake = (async (_u: string, init: RequestInit) => { fetched++; const b = JSON.parse(String(init.body)); return new Response(b.params.name === 'web_fetch_exa' ? sse(boc) : sse(''), { status: 200 }); }) as typeof fetch;
    const worker = new MarketQuoteWorker(store, { now: () => now, fetchImpl: fake });
    await worker.tick(); expect(fetched).toBe(0);
    now = new Date('2026-11-03T03:00:00Z'); await worker.tick(); expect(store.latest()!.fx.length).toBe(3);
    const before = fetched; await worker.tick(); expect(fetched).toBe(before);
    now = new Date('2026-11-04T03:00:00Z'); await worker.tick(); expect(store.history().length).toBe(2);
  });

  it('sanitizes Exa rate-limit, timeout, and upstream errors into natural Chinese during live fetch and cached reads', async () => {
    // 1. Pure sanitizer checks
    expect(
      sanitizeMarketMissingEntry("涤纶短纤：EXA_TOOL_ERROR: You've hit Exa's free MCP rate limit. Please try again later."),
    ).toBe('涤纶短纤：行情数据源暂达查询限额，请稍后再试');
    expect(sanitizeMarketMissingEntry('中国银行外汇牌价：EXA_HTTP_429')).toBe('中国银行外汇牌价：行情数据源暂达查询限额，请稍后再试');
    expect(sanitizeMarketMissingEntry('棉花：Request timed out after 10000ms')).toBe('棉花：行情数据源响应超时，请稍后再试');
    expect(sanitizeMarketMissingEntry('中国银行外汇牌价：EXA_HTTP_502')).toBe('中国银行外汇牌价：外部行情数据源暂不可用');
    expect(sanitizeMarketMissingEntry('EXA_ERROR: service unavailable')).toBe('外部行情数据源暂不可用');
    // Normal Chinese missing notes stay intact
    expect(sanitizeMarketMissingEntry('GBP 现汇买入价')).toBe('GBP 现汇买入价');
    expect(sanitizeMarketMissingEntry('棉花 3128B 现货成交价')).toBe('棉花 3128B 现货成交价');

    // 2. Live fetchMarketSnapshot masks Exa tool error / timeout / HTTP 502 without leaking raw English or EXA_* codes
    let searchIdx = 0;
    const failingFetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.params.name === 'web_fetch_exa') {
        return new Response('', { status: 502 });
      }
      searchIdx++;
      if (searchIdx === 1) {
        return new Response(JSON.stringify({
          result: { isError: true, content: [{ type: 'text', text: "You've hit Exa's free MCP rate limit. Please upgrade." }] },
        }), { status: 200 });
      }
      throw new Error('AbortError: request timed out');
    }) as typeof fetch;

    const liveSnap = await fetchMarketSnapshot(new Date('2026-12-18T03:00:00Z'), failingFetch);
    expect(liveSnap.missing).toContain('中国银行外汇牌价：外部行情数据源暂不可用');
    expect(liveSnap.missing).toContain('棉花：行情数据源暂达查询限额，请稍后再试');
    expect(liveSnap.missing).toContain('涤纶短纤：行情数据源响应超时，请稍后再试');
    for (const item of liveSnap.missing) {
      expect(item).not.toMatch(/EXA_|rate limit|timed out|AbortError|MCP/i);
    }

    // 3. Cached legacy snapshots already on disk are sanitized on latest() and history() reads immediately
    const dir = mkdtempSync(path.join(tmpdir(), 'market-legacy-'));
    const legacyPayload = {
      version: 1,
      snapshots: [
        {
          fetchedAt: '2026-12-17T03:00:00.000Z',
          fx: [],
          materials: [],
          missing: [
            "涤纶短纤：EXA_TOOL_ERROR: You've hit Exa's free MCP rate limit",
            '中国银行外汇牌价：EXA_HTTP_503',
            'GBP 现汇买入价',
          ],
        },
        {
          fetchedAt: '2026-12-18T03:00:00.000Z',
          fx: [],
          materials: [],
          missing: [
            "涤纶短纤：EXA_TOOL_ERROR: You've hit Exa's free MCP rate limit...",
            '棉花：ETIMEDOUT connecting to upstream',
          ],
        },
      ],
    };
    writeFileSync(path.join(dir, 'market-quotes.json'), JSON.stringify(legacyPayload), 'utf8');
    const store = createMarketStore(dir);
    const latest = store.latest();
    expect(latest?.missing).toEqual([
      '涤纶短纤：行情数据源暂达查询限额，请稍后再试',
      '棉花：行情数据源响应超时，请稍后再试',
    ]);
    const hist = store.history(10);
    expect(hist[0]?.missing).toEqual([
      '涤纶短纤：行情数据源暂达查询限额，请稍后再试',
      '中国银行外汇牌价：外部行情数据源暂不可用',
      'GBP 现汇买入价',
    ]);
    for (const snap of hist) {
      for (const item of snap.missing) {
        expect(item).not.toMatch(/EXA_|rate limit|ETIMEDOUT|MCP/i);
      }
    }
  });

  it('ignores future-dated material quotes, handles limit<=0, allows retry after all-failed fetch, and fails closed on corrupt store', async () => {
    // 1. Future-dated hit must not outrank today's quote
    const hits = parseExaHits([
      'Title: 未来\nURL: https://a/future\nPublished: 2026-11-10T00:00:00.000Z\n3128B棉花价格指数报 19999 元/吨',
      'Title: 今日\nURL: https://a/today\nPublished: 2026-11-03T00:00:00.000Z\n3128B棉花价格指数报 16800 元/吨',
    ].join('\n---\n'));
    expect(pickMaterial(hits, MATERIALS[0], '2026-11-03')).toMatchObject({ price: 16800, date: '2026-11-03', url: 'https://a/today' });

    // 2. exaCall passes redirect:error, credentials:omit, AbortSignal timeout, and rejects oversized body
    let seenInit: RequestInit | undefined;
    await expect(exaCall('web_fetch_exa', {}, (async (_url: string, init?: RequestInit) => {
      seenInit = init;
      return new Response('x'.repeat(1024 * 1024 + 64), { status: 200 });
    }) as typeof fetch)).rejects.toThrow('EXA_ERROR: response too large');
    expect(seenInit?.redirect).toBe('error');
    expect(seenInit?.credentials).toBe('omit');
    expect(seenInit?.signal).toBeInstanceOf(AbortSignal);

    // 3. history(0) / history(-1) return [] instead of all snapshots; file/dir permissions are private
    const dir = mkdtempSync(path.join(tmpdir(), 'market-hardening-'));
    const store = createMarketStore(dir);
    store.add({ fetchedAt: '2026-11-03T03:00:00.000Z', fx: [{ currency: 'USD', settlementBuy: 6.7, centralReference: null, publishedAt: '2026-11-03T10:00:00+08:00', source: '中行', url: 'https://www.boc.cn' }], materials: [], missing: [] });
    expect(store.history(0)).toEqual([]);
    expect(store.history(-5)).toEqual([]);
    expect(store.history(1)).toHaveLength(1);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(dir, 'market-quotes.json')).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).filter(f => f.endsWith('.tmp') || f.endsWith('.lock'))).toEqual([]);

    // 4. All-failed snapshot is not persisted, so MarketQuoteWorker retries on next tick
    const retryDir = mkdtempSync(path.join(tmpdir(), 'market-retry-'));
    const retryStore = createMarketStore(retryDir);
    const errors: string[] = [];
    let attempt = 0;
    const flakeFetch = (async (_url: string, init?: RequestInit) => {
      attempt++;
      if (attempt <= 3) return new Response('', { status: 502 });
      const body = JSON.parse(String(init?.body));
      return new Response(body.params.name === 'web_fetch_exa' ? sse(boc) : sse(''), { status: 200 });
    }) as typeof fetch;
    const worker = new MarketQuoteWorker(retryStore, {
      now: () => new Date('2026-11-03T03:00:00Z'),
      fetchImpl: flakeFetch,
      onError: code => errors.push(code),
    });
    await worker.tick();
    expect(retryStore.latest()).toBeNull();
    expect(errors).toContain('MARKET_FETCH_EMPTY');
    await worker.tick();
    expect(retryStore.latest()?.fx.length).toBe(3);

    // 5. Corrupt JSON throws instead of being silently overwritten by add()
    const corruptDir = mkdtempSync(path.join(tmpdir(), 'market-corrupt-'));
    const corruptFile = path.join(corruptDir, 'market-quotes.json');
    writeFileSync(corruptFile, '{not-json', 'utf8');
    const corruptStore = createMarketStore(corruptDir);
    expect(() => corruptStore.latest()).toThrow('MARKET_STORE_CORRUPT');
    expect(() => corruptStore.add({ fetchedAt: '2026-11-03T03:00:00.000Z', fx: [], materials: [], missing: [] })).toThrow('MARKET_STORE_CORRUPT');
    expect(readFileSync(corruptFile, 'utf8')).toBe('{not-json');
  });
});
