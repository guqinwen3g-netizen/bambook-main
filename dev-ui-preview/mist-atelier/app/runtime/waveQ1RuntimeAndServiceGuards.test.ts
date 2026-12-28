import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { mistWorkQueue } from './workQueue';
import { normalizeDateInputValue, normalizeDateTimeLocalInputValue } from './uiAgentExecutor';
import { dropStoredSignatures } from './auth';
import { rankSearchRecords } from './search';
import { getEnglishBundle } from '../../../../services/locales/en-US-bundle';
import { ensureEnglishCatalogue, setInterfaceLanguage, uiText } from '../../../../services/interfaceLanguage';
import { requestJson } from '../../../../services/apiService';
import { normalizeDataCenterEndpoint } from '../../../../services/apiBase';
import { formatYmd } from '../../../../lib/dateFormat';
import { ttsService } from '../../../../services/ttsService';

describe('Wave Q1 前端运行时、服务层与安全边界防护', () => {
  afterEach(() => {
    setInterfaceLanguage('zh-CN');
    vi.restoreAllMocks();
    ttsService.stop();
  });

  it('Q1 #1: 日历提醒窗口支持提前 1 天（1440 分钟）与跨零点重复日程提醒', () => {
    const state = createMistState({ actorId: 'u-1', actorName: '业务甲', now: '2026-10-15T08:00:00Z', id: () => 'cal-1' }, 'empty');
    state.calendar.push(
      {
        id: 'ev-tomorrow-1d',
        title: '次日客户视频会议',
        date: '2026-10-16',
        time: '09:00',
        ownerId: 'u-1',
        remindMinutes: 1440,
      } as any,
      {
        id: 'ev-midnight-repeat',
        title: '跨零点发运截单',
        date: '2026-10-09',
        time: '00:15',
        ownerId: 'u-1',
        remindMinutes: 60,
        repeat: { every: 'week', until: '2026-10-30' },
      } as any,
    );
    // 2026-10-15 23:30 +08:00：同时命中次日 09:00（提前 1 天）与次日 00:15（提前 1 小时，重复展开实例）
    const queue = mistWorkQueue(state, {
      canRead: () => true,
      me: 'u-1',
      today: '2026-10-15',
      now: '2026-10-15T23:30:00+08:00',
    });
    const ids = queue.filter(q => q.source === 'calendar').map(q => q.id);
    expect(ids).toContain('calendar:ev-tomorrow-1d');
    expect(ids).toContain('calendar:ev-midnight-repeat@2026-10-16');
  });

  it('Q1 #2: UI-Agent 规范化显式带时区 ISO 时间戳按 Asia/Shanghai 换算而非剥离后缀', () => {
    expect(normalizeDateTimeLocalInputValue('2026-10-15T06:30:00Z')).toBe('2026-10-15T14:30');
    expect(normalizeDateTimeLocalInputValue('2026-10-15T18:00:00Z')).toBe('2026-10-16T02:00');
    expect(normalizeDateInputValue('2026-10-15T18:00:00Z')).toBe('2026-10-16');
    // 无时区后缀的本地时间维持原解析
    expect(normalizeDateTimeLocalInputValue('2026-10-15T06:30')).toBe('2026-10-15T06:30');
  });

  it('Q1 #3: en-US-bundle 排除相邻通配符模板，超长/多分隔符恶意输入在英文模式下零 ReDoS 回溯', async () => {
    const bundle = getEnglishBundle();
    // 所有编译到 patterns 中的规则均不含相邻占位符 {n}{m}
    const adjacent = Object.keys(bundle.catalogue).filter(k => /\{\d+\}\{\d+\}/.test(k));
    expect(adjacent.length).toBeGreaterThan(0);
    expect(bundle.patterns.every(p => !/\(\[\\s\\S\]\*\?\)\(\[\\s\\S\]\*\?\)/.test(p.expression.source))).toBe(true);

    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    const evil = ' · '.repeat(120) + '批准' + 'x'.repeat(200) + ' / 已收' + 'y'.repeat(200) + '!';
    const t0 = performance.now();
    expect(uiText(evil)).toBe(evil);
    expect(performance.now() - t0).toBeLessThan(100);
  });

  it('Q1 #4: dropStoredSignatures 单条损坏 JSON 记录不中断其余合法记录的签字清除', () => {
    const store = new Map<string, string>([
      ['bambook.mist.pending:a', JSON.stringify({ signature: 'data:image/svg+xml,SECRET-A', id: '1' })],
      ['bambook.mist.pending:corrupted', '{"signature": BROKEN_JSON'],
      ['bambook.mist.review-pending:b', JSON.stringify({ signature: 'data:image/svg+xml,SECRET-B', id: '2' })],
    ]);
    const fakeStorage = {
      get length() { return store.size; },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
    } as Storage;

    dropStoredSignatures(fakeStorage);
    expect(JSON.parse(store.get('bambook.mist.pending:a')!).signature).toBeUndefined();
    expect(JSON.parse(store.get('bambook.mist.review-pending:b')!).signature).toBeUndefined();
  });

  it('Q1 #5: ttsService 停止并立即开启新会话时，旧源异步 onended 不得误杀新会话', () => {
    const fakeSources: Array<{ onended: null | (() => void); stop: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn>; buffer: any }> = [];
    const fakeCtx: any = {
      currentTime: 1,
      state: 'running',
      destination: {},
      resume: vi.fn().mockResolvedValue(undefined),
      createBufferSource: () => {
        const src = { onended: null, stop: vi.fn(), disconnect: vi.fn(), start: vi.fn(), connect: vi.fn(), buffer: null };
        fakeSources.push(src);
        return src;
      },
      createGain: () => ({
        gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      }),
    };
    ttsService._audioContext = fakeCtx;
    ttsService.beginStreaming();
    const firstEpoch = ttsService._playbackEpoch;
    ttsService._scheduleAudioBuffer({ duration: 1 } as AudioBuffer, fakeCtx, true, firstEpoch);
    expect(fakeSources).toHaveLength(1);
    const oldOnended = fakeSources[0].onended;

    // 停止并立即开新会话
    ttsService.beginStreaming();
    expect(fakeSources[0].onended).toBeNull();
    expect(fakeSources[0].disconnect).toHaveBeenCalledTimes(1);
    expect(ttsService._isPlaying).toBe(true);

    // 即使旧闭包异步触发，也不应把新会话的 _isPlaying 置为 false
    oldOnended?.();
    expect(ttsService._isPlaying).toBe(true);
  });

  it('Q1 #6: requestJson 传入 FormData 时自动移除 Content-Type 头避免破坏 multipart boundary', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    const fd = new FormData();
    fd.append('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt');
    await requestJson('/api/test-upload', { method: 'POST', body: fd });
    const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
    expect(Object.keys(headers).some(k => k.toLowerCase() === 'content-type')).toBe(false);
  });

  it('Q1 #8: rankSearchRecords 保持 label 全词命中 (50) 高于 hint 命中 (40) 且安全处理缺失 label', () => {
    const hits = rankSearchRecords([
      { id: '1', label: '羊毛 大衣', hint: '客户备注 羊毛 大衣', group: '产品', target: { view: 'products' } } as any,
      { id: '2', label: '其他款', hint: '羊毛 大衣', group: '产品', target: { view: 'products' } } as any,
      { id: '3', label: undefined as any, hint: '羊毛 大衣', group: '产品', target: { view: 'products' } } as any,
    ], '羊毛 大衣');
    expect(hits[0].id).toBe('1');
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
    expect(hits.map(h => h.id)).toContain('3');
  });

  it('Q1 #11: apiBase 正确归一化 IPv6 [::1] 方括号主机名', () => {
    // DEV 模式下显式 [::1] 识别为本机并保留 origin
    expect(normalizeDataCenterEndpoint('http://[::1]:8081')).toBe('http://[::1]:8081');
  });

  it('Q1 #12: lib/dateFormat.formatYmd 原样保留合法 YYYY-MM-DD 并按 Asia/Shanghai 格式化时间戳', () => {
    expect(formatYmd('2026-10-15')).toBe('2026-10-15');
    // UTC 2026-10-15T18:00:00Z 在上海为次日 2026-10-16 02:00
    expect(formatYmd('2026-10-15T18:00:00Z')).toBe('2026-10-16');
  });
});
