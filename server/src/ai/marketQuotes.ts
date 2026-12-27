/**
 * Platform market reference data (2026-11-03 user decision): part of the automated platform AI, fetched daily on the server
 * through the Exa MCP endpoint (same public endpoint and JSON-RPC calls OpenBitFun uses), shared by all companies as reference.
 *
 * What is fetched, and why these and not others:
 * - FX: Bank of China foreign exchange quotation page, **现汇买入价** (the bank buys the foreign currency = what an exporter
 *   receives on settlement). Quoted per 100 units; stored per 1 unit. The PBOC central parity is kept only as a comparison,
 *   never as the settlement rate. Cash rates and selling rates are not used.
 * - Raw materials: domestic spot transaction prices (cotton CC Index 3128B, polyester staple fibre benchmark), with market,
 *   grade, unit and the page they came from. Futures, mill list prices and enquiries are not transaction prices.
 * Values are reference only: they prefill pricing and quotations; accounting rates are still registered and confirmed by finance.
 * When a value cannot be read with its source and time, it is recorded as missing instead of being guessed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mistBusinessDate } from '../shared/mistBusinessClock';
import { readResponseTextLimited, ResponseBodyTooLargeError, withPrivateFileLock } from './ioHelpers';

const EXA_REQUEST_TIMEOUT_MS = 20_000;
const MAX_EXA_RESPONSE_BYTES = 1024 * 1024;

export const EXA_MCP_URL = 'https://mcp.exa.ai/mcp';
export const BOC_FX_URL = 'https://www.boc.cn/sourcedb/whpj/';
export const FX_CURRENCIES: Record<string, string> = { USD: '美元', EUR: '欧元', GBP: '英镑', JPY: '日元', HKD: '港币', AUD: '澳大利亚元', CAD: '加拿大元' };
export type FxQuote = { currency: string; settlementBuy: number; centralReference: number | null; publishedAt: string; source: string; url: string };
export type MaterialQuote = { key: string; name: string; market: string; spec: string; unit: string; price: number; date: string; source: string; url: string; basis: string };
export type MarketSnapshot = { fetchedAt: string; fx: FxQuote[]; materials: MaterialQuote[]; missing: string[] };
export type MarketStoreFile = { version: 1; snapshots: MarketSnapshot[] };

/** One JSON-RPC tools/call to the Exa MCP endpoint; returns the joined text content. Responses may be JSON or an SSE stream. */
export async function exaCall(tool: 'web_fetch_exa' | 'web_search_exa', args: Record<string, unknown>, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<string> {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const key = process.env.EXA_API_KEY?.trim(); if (key) headers['x-api-key'] = key;
  const timeoutSignal = AbortSignal.timeout(EXA_REQUEST_TIMEOUT_MS);
  const effectiveSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const res = await fetchImpl(EXA_MCP_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
    redirect: 'error',
    credentials: 'omit',
    signal: effectiveSignal,
  });
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    throw new Error(`EXA_HTTP_${res.status}`);
  }
  let body: string;
  try {
    body = await readResponseTextLimited(res, MAX_EXA_RESPONSE_BYTES, { signal: effectiveSignal });
  } catch (err) {
    if (err instanceof ResponseBodyTooLargeError) throw new Error('EXA_ERROR: response too large');
    throw err;
  }
  const payloads = body.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6));
  for (const raw of payloads.length ? payloads : [body.trim()]) {
    let data: { result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean }; error?: { message?: string } };
    try { data = JSON.parse(raw); } catch { continue; }
    if (data.error) throw new Error('EXA_ERROR: ' + String(data.error.message || '').slice(0, 200));
    const text = (data.result?.content || []).filter(c => c.type === 'text').map(c => c.text || '').join('\n');
    if (data.result?.isError) throw new Error('EXA_TOOL_ERROR: ' + text.slice(0, 200));
    if (text.trim()) return text;
  }
  throw new Error('EXA_EMPTY');
}

/** Bank of China quotation table (markdown as returned by Exa): rows `| 美元 | 现汇买入 | 现钞买入 | 现汇卖出 | 现钞卖出 | 中行折算价 | 发布日期 | 时间 |`. */
export function parseBocFx(text: string, sourceUrl = BOC_FX_URL): FxQuote[] {
  const out: FxQuote[] = [];
  for (const [code, name] of Object.entries(FX_CURRENCIES)) {
    const row = text.split('\n').find(line => new RegExp(`^\\|\\s*${name}\\s*\\|`).test(line));
    if (!row) continue;
    const cells = row.split('|').slice(1, -1).map(c => c.trim());
    const buy = Number(cells[1]), mid = Number(cells[5]), published = cells[6] || '';
    const at = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(published);
    if (!(buy > 0) || !at) continue;
    // Published in Beijing time; per 100 units of foreign currency.
    out.push({ currency: code, settlementBuy: Math.round(buy / 100 * 1e6) / 1e6, centralReference: mid > 0 ? Math.round(mid / 100 * 1e6) / 1e6 : null, publishedAt: `${at[1]}-${at[2]}-${at[3]}T${at[4]}+08:00`, source: '中国银行外汇牌价 · 现汇买入价', url: sourceUrl });
  }
  return out;
}

type Hit = { title: string; url: string; published: string; text: string };
export function parseExaHits(text: string): Hit[] {
  return text.split(/\n---\n/).map(block => ({
    title: /Title: (.*)/.exec(block)?.[1]?.trim() || '', url: /URL: (.*)/.exec(block)?.[1]?.trim() || '',
    published: /Published(?: Date)?: (\d{4}-\d{2}-\d{2})/.exec(block)?.[1] || '', text: block,
  })).filter(h => h.url);
}
/** Material definitions: what to search for and the exact phrase that carries a transaction price in yuan per tonne. */
export const MATERIALS = [
  { key: 'cotton-3128B', name: '棉花', market: '中国棉花价格指数（CC Index）', spec: '3128B', unit: '元/吨', basis: '国内现货成交价格指数，含税到厂', query: '中国棉花价格指数 CC Index 3128B 今日 报价 元/吨', pattern: /3128B[^0-9]{0,30}?(\d{5})\s*元\/吨/ },
  { key: 'psf-1.4D', name: '涤纶短纤', market: '生意社基准价', spec: '1.4D×38mm 直纺', unit: '元/吨', basis: '国内现货成交基准价', query: '生意社 涤纶短纤基准价 今日 元/吨', pattern: /涤纶短纤基准价为\s*(\d{4,5}(?:\.\d+)?)\s*元\/吨/ },
] as const;
/** Pick a dated hit whose text states the price; the newest dated hit wins, and only hits within maxAgeDays count. */
export function pickMaterial(hits: Hit[], def: typeof MATERIALS[number], today: string, maxAgeDays = 7): MaterialQuote | null {
  const todayMs = Date.parse(today);
  const fresh = hits
    .filter(h => {
      if (!h.published) return false;
      const publishedMs = Date.parse(h.published);
      if (!Number.isFinite(publishedMs) || !Number.isFinite(todayMs)) return false;
      const age = (todayMs - publishedMs) / 86400000;
      return age >= 0 && age <= maxAgeDays;
    })
    .sort((a, b) => b.published.localeCompare(a.published));
  for (const h of fresh) {
    const m = def.pattern.exec(h.text);
    if (m && Number(m[1]) > 0) return { key: def.key, name: def.name, market: def.market, spec: def.spec, unit: def.unit, price: Number(m[1]), date: h.published, source: h.title.slice(0, 120), url: h.url, basis: def.basis };
  }
  return null;
}

const EXA_RAW_ERROR_PREFIX_RE = /^(?:EXA_TOOL_ERROR|EXA_ERROR|EXA_HTTP_\d+|EXA_EMPTY)\b/i;

function classifyMarketErrorReason(rawReason: string): string {
  const text = rawReason.replace(/\s+/g, ' ').trim();
  const lower = text.toLowerCase();
  if (!text) return '外部行情数据源暂不可用';
  if (
    /(?:^|[^0-9])429(?:$|[^0-9])/.test(lower)
    || /rate[\s_-]*limit|too many requests|quota|exceeded|hit exa|free mcp/i.test(lower)
  ) {
    return '行情数据源暂达查询限额，请稍后再试';
  }
  if (
    /(?:^|[^0-9])(?:408|504)(?:$|[^0-9])/.test(lower)
    || /timeout|timed out|abort|etimedout|econnreset|econnaborted|deadline/i.test(lower)
  ) {
    return '行情数据源响应超时，请稍后再试';
  }
  if (
    /EXA_(?:TOOL_ERROR|ERROR|HTTP_\d+|EMPTY)/i.test(text)
    || /(?:fetch failed|network|socket|econnrefused|enotfound|bad gateway|service unavailable|unauthorized|forbidden|internal server error|error:|exception|stack)/i.test(lower)
    || /[a-z]{4,}\s+[a-z]{3,}/i.test(text)
  ) {
    return '外部行情数据源暂不可用';
  }
  return text;
}

/**
 * 将外部行情抓取 missing 条目中的原始英文限流、HTTP/MCP 报错或堆栈清洗为面向员工的自然中文短句；
 * 对正常的中文缺失说明（如「GBP 现汇买入价」「棉花 3128B 现货成交价」）保持原样。
 */
export function sanitizeMarketMissingEntry(raw: string): string {
  const trimmed = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';
  if (EXA_RAW_ERROR_PREFIX_RE.test(trimmed)) {
    return classifyMarketErrorReason(trimmed);
  }
  const sepMatch = /^([^：:]{1,40})[：:]\s*(.+)$/.exec(trimmed);
  if (sepMatch) {
    const label = sepMatch[1].trim();
    const detail = sepMatch[2].trim();
    if (EXA_RAW_ERROR_PREFIX_RE.test(label)) {
      return classifyMarketErrorReason(trimmed);
    }
    return `${label}：${classifyMarketErrorReason(detail)}`;
  }
  if (
    /EXA_(?:TOOL_ERROR|ERROR|HTTP_\d+|EMPTY)/i.test(trimmed)
    || /rate[\s_-]*limit|too many requests|timeout|timed out|fetch failed|bad gateway|service unavailable/i.test(trimmed)
  ) {
    return classifyMarketErrorReason(trimmed);
  }
  return trimmed;
}

function sanitizeMarketSnapshot(snapshot: MarketSnapshot): MarketSnapshot {
  const rawMissing = Array.isArray(snapshot.missing) ? snapshot.missing : [];
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const item of rawMissing) {
    const entry = sanitizeMarketMissingEntry(item);
    if (!entry || seen.has(entry)) continue;
    seen.add(entry);
    cleaned.push(entry);
  }
  return { ...snapshot, missing: cleaned };
}

export async function fetchMarketSnapshot(now: Date, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<MarketSnapshot> {
  const missing: string[] = [], today = mistBusinessDate(now);
  let fx: FxQuote[] = [];
  try { fx = parseBocFx(await exaCall('web_fetch_exa', { urls: [BOC_FX_URL], maxCharacters: 20000 }, fetchImpl, signal)); } catch (e) { missing.push(sanitizeMarketMissingEntry('中国银行外汇牌价：' + (e instanceof Error ? e.message : '外部行情数据源暂不可用'))); }
  for (const code of Object.keys(FX_CURRENCIES)) if (!fx.some(q => q.currency === code)) missing.push(`${code} 现汇买入价`);
  const materials: MaterialQuote[] = [];
  for (const def of MATERIALS) {
    try { const q = pickMaterial(parseExaHits(await exaCall('web_search_exa', { query: def.query, numResults: 6 }, fetchImpl, signal)), def, today); if (q) materials.push(q); else missing.push(`${def.name} ${def.spec} 现货成交价`); }
    catch (e) { missing.push(sanitizeMarketMissingEntry(`${def.name}：${e instanceof Error ? e.message : '外部行情数据源暂不可用'}`)); }
  }
  return sanitizeMarketSnapshot({ fetchedAt: now.toISOString(), fx, materials, missing });
}

/** Kept beside the platform AI settings so a release swap never discards history. */
export function createMarketStore(dir = process.env.BAMBOOK_MARKET_DIR?.trim() || (process.env.BAMBOOK_AI_SUBSCRIPTION_DIR?.trim() ? path.join(path.dirname(process.env.BAMBOOK_AI_SUBSCRIPTION_DIR.trim()), 'market') : path.resolve(__dirname, '../../private/market'))) {
  const file = path.join(dir, 'market-quotes.json');
  const read = (): MarketStoreFile => {
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (e: any) {
      if (e?.code === 'ENOENT') return { version: 1, snapshots: [] };
      throw new Error('MARKET_STORE_UNAVAILABLE');
    }
    let d: any;
    try {
      d = JSON.parse(raw);
    } catch {
      throw new Error('MARKET_STORE_CORRUPT');
    }
    if (d?.version !== 1 || !Array.isArray(d.snapshots)) {
      throw new Error('MARKET_STORE_CORRUPT');
    }
    return d;
  };
  return {
    latest(): MarketSnapshot | null {
      const snap = read().snapshots.at(-1);
      return snap ? sanitizeMarketSnapshot(snap) : null;
    },
    history(limit = 30): MarketSnapshot[] {
      if (!Number.isFinite(limit) || limit <= 0) return [];
      return read().snapshots.slice(-Math.floor(limit)).map(sanitizeMarketSnapshot);
    },
    add(snapshot: MarketSnapshot) {
      withPrivateFileLock(file, () => {
        const store = read();
        store.snapshots = [...store.snapshots, sanitizeMarketSnapshot(snapshot)].slice(-120);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.chmodSync(dir, 0o700);
        const temp = `${file}.${randomUUID()}.tmp`;
        try {
          fs.writeFileSync(temp, JSON.stringify(store), { mode: 0o600 });
          fs.renameSync(temp, file);
        } finally {
          try { fs.unlinkSync(temp); } catch { /* Atomic rename already removed the temporary path. */ }
        }
      }, () => new Error('MARKET_STORE_BUSY'));
    },
  };
}
export type MarketStore = ReturnType<typeof createMarketStore>;

/** Daily refresh after the Bank of China morning quotation; also on start if today's snapshot is missing. */
export class MarketQuoteWorker {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private inflight: Promise<void> | null = null;
  private stopController: AbortController | null = null;
  constructor(private readonly store: MarketStore, private readonly options: { now?: () => Date; fetchImpl?: typeof fetch; hourBeijing?: number; onError?: (code: string) => void } = {}) {}
  private due(now: Date) {
    const last = this.store.latest(), beijing = new Date(now.getTime() + 8 * 3600000), day = mistBusinessDate(now);
    const lastDay = last ? mistBusinessDate(last.fetchedAt) : '';
    return lastDay !== day && beijing.getUTCHours() >= (this.options.hourBeijing ?? 10);
  }
  async tick() {
    if (this.running) return;
    const now = this.options.now?.() ?? new Date();
    if (!this.due(now)) return;
    this.running = true;
    const controller = new AbortController();
    this.stopController = controller;
    const run = (async () => {
      try {
        if (controller.signal.aborted) return;
        const snapshot = await fetchMarketSnapshot(now, this.options.fetchImpl, controller.signal);
        if (controller.signal.aborted) return;
        if (snapshot.fx.length === 0 && snapshot.materials.length === 0) {
          this.options.onError?.('MARKET_FETCH_EMPTY');
          return;
        }
        this.store.add(snapshot);
      } catch (e) {
        if (controller.signal.aborted) return;
        this.options.onError?.(e instanceof Error ? e.message : 'MARKET_FETCH_FAILED');
      } finally {
        this.running = false;
        if (this.stopController === controller) this.stopController = null;
      }
    })();
    this.inflight = run;
    try {
      await run;
    } finally {
      if (this.inflight === run) this.inflight = null;
    }
  }
  start(intervalMs = 15 * 60 * 1000) { if (this.timer || process.env.BAMBOOK_MARKET_FETCH === '0') return; void this.tick(); this.timer = setInterval(() => void this.tick(), intervalMs); this.timer.unref?.(); }
  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.stopController?.abort();
    if (this.inflight) await this.inflight.catch(() => undefined);
  }
}
