import { describe, expect, it, vi } from 'vitest';
import {
  createFinishResultStreamer,
  MAX_STREAM_BUFFER_CHARS,
  MAX_STREAM_KEYS,
  MAX_STREAM_SCAN_BUFFER_CHARS,
  platformTaskStream,
  STREAM_BUFFER_TTL_MS,
  STREAM_TOMBSTONE_TTL_MS,
} from './platformTaskStream';

describe('createFinishResultStreamer', () => {
  it('streams finish.result incrementally across arbitrary chunk boundaries and decodes JSON escapes', () => {
    const chunks: string[] = [];
    let discarded = false;
    const streamer = createFinishResultStreamer(
      chunk => chunks.push(chunk),
      () => { discarded = true; },
    );

    const payload = '{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"你好！\\n我是\\"小竹\\"\\u2728"}}';
    for (let i = 0; i < payload.length; i += 3) {
      streamer.push(payload.slice(i, i + 3));
    }
    streamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded' } });

    expect(discarded).toBe(false);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.join('')).toBe('你好！\n我是"小竹"✨');
  });

  it('discards streamed preview if action turns out not to be finish', () => {
    const chunks: string[] = [];
    let discarded = false;
    const streamer = createFinishResultStreamer(
      chunk => chunks.push(chunk),
      () => { discarded = true; },
    );

    streamer.push('{"name":"bambook_task","arguments":{"result":"草稿","action":"question"}}');
    expect(discarded).toBe(true);
    expect(chunks).toEqual([]);
  });

  it('discards immediately on batch calls payload and supports plan array in verifyFinal', () => {
    const chunks: string[] = [];
    let discarded = false;
    const streamer = createFinishResultStreamer(
      chunk => chunks.push(chunk),
      () => { discarded = true; },
    );

    streamer.push('{"calls":[{"name":"bambook_query","arguments":{"type":"customer"}},{"name":"bambook_query","arguments":{"type":"supplier"}}]}');
    expect(discarded).toBe(true);
    expect(chunks).toEqual([]);

    const finishChunks: string[] = [];
    let finishDiscarded = false;
    const okStreamer = createFinishResultStreamer(
      chunk => finishChunks.push(chunk),
      () => { finishDiscarded = true; },
    );
    okStreamer.push('{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"完成"}}');
    okStreamer.verifyFinal([{ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded' } }]);
    expect(finishDiscarded).toBe(false);
    expect(finishChunks.join('')).toBe('完成');
  });

  it('tracks and broadcasts live status updates until finish text streams or task completes', () => {
    const key = 'ws-status:task-status';
    const seen: Array<{ type: string; label?: string; chunk?: string }> = [];
    const unsubscribe = platformTaskStream.subscribe(key, ev => seen.push(ev as any));
    try {
      platformTaskStream.setStatus(key, '正在查阅使用手册…');
      platformTaskStream.setStatus(key, '正在查阅使用手册…');
      expect(platformTaskStream.statusSnapshot(key)).toBe('正在查阅使用手册…');
      platformTaskStream.append(key, '操作步骤：');
      expect(platformTaskStream.statusSnapshot(key)).toBe('');
      platformTaskStream.complete(key);
      expect(seen).toEqual([
        { type: 'status', label: '正在查阅使用手册…' },
        { type: 'delta', chunk: '操作步骤：' },
        { type: 'done' },
      ]);
    } finally {
      unsubscribe();
    }
  });

  it('atomically resets FinishResultStreamer state machine and platformTaskStream buffer so backup streams cleanly from char 1', () => {
    const key = 'ws-reset:task-reset';
    const events: Array<{ type: string; chunk?: string; label?: string }> = [];
    const unsubscribe = platformTaskStream.subscribe(key, ev => events.push(ev as any));
    const streamer = createFinishResultStreamer(
      chunk => platformTaskStream.append(key, chunk),
      () => platformTaskStream.clear(key),
    );
    try {
      // 1) Primary enters result and stops mid-unicode-surrogate escape (dirty partial state)
      streamer.push('{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"脏半截\\uD83D');
      expect(platformTaskStream.snapshot(key)).toBe('脏半截');

      // Atomic reset on failover
      streamer.reset();
      platformTaskStream.reset(key);
      expect(platformTaskStream.snapshot(key)).toBe('');

      // 2) Backup finishes cleanly — must not splice dirty prefix or corrupt surrogate
      const backupPayload = '{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"备用完整结果\\u2728"}}';
      for (let i = 0; i < backupPayload.length; i += 4) {
        streamer.push(backupPayload.slice(i, i + 4));
      }
      streamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded' } });
      expect(platformTaskStream.snapshot(key)).toBe('备用完整结果✨');

      // 3) Reset also clears finishedResult and discarded flags for subsequent attempts
      streamer.reset();
      platformTaskStream.reset(key);
      streamer.push('{"calls":[{"name":"bambook_query","arguments":{}}'); // sets discarded = true
      streamer.reset();
      platformTaskStream.reset(key);
      streamer.push('{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"再次干净输出"}}');
      expect(platformTaskStream.snapshot(key)).toBe('再次干净输出');

      platformTaskStream.complete(key);
      expect(events).toEqual([
        { type: 'delta', chunk: '脏半截' },
        { type: 'reset' },
        ...events.filter(e => e.type === 'delta' && e.chunk !== '脏半截' && e.chunk !== '再次干净输出'),
        { type: 'reset' },
        { type: 'reset' },
        { type: 'reset' },
        { type: 'delta', chunk: '再次干净输出' },
        { type: 'done' },
      ]);
    } finally {
      unsubscribe();
      platformTaskStream.complete(key);
    }
  });

  it('W44: streams shorthand finish/answer JSON without bambook_task wrapper and discards non-finish shorthand or tool calls', () => {
    const chunks: string[] = [];
    let discarded = false;
    const streamer = createFinishResultStreamer(
      chunk => chunks.push(chunk),
      () => { discarded = true; },
    );
    const shorthand = '{"action":"finish","outcome":"succeeded","result":"请进入「订单管理」点击「批量导入」。"}';
    for (let i = 0; i < shorthand.length; i += 4) {
      streamer.push(shorthand.slice(i, i + 4));
    }
    streamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded' } });
    expect(discarded).toBe(false);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.join('')).toBe('请进入「订单管理」点击「批量导入」。');

    // Non-finish shorthand (e.g. wait) and non-bambook_task tool call must emit 0 deltas and discard
    const leaked: string[] = [];
    let toolDiscarded = false;
    const toolStreamer = createFinishResultStreamer(
      chunk => leaked.push(chunk),
      () => { toolDiscarded = true; },
    );
    toolStreamer.push('{"name":"bambook_query","arguments":{"type":"order","q":"test"}}');
    expect(toolDiscarded).toBe(true);
    expect(leaked).toEqual([]);

    const waitLeaked: string[] = [];
    let waitDiscarded = false;
    const waitStreamer = createFinishResultStreamer(
      chunk => waitLeaked.push(chunk),
      () => { waitDiscarded = true; },
    );
    waitStreamer.push('{"action":"wait","summary":"等待确认"}');
    expect(waitDiscarded).toBe(true);
    expect(waitLeaked).toEqual([]);
  });

  it('W44: streams plain text incrementally after optional <think> blocks without leaking thinking or tool JSON', () => {
    const chunks: string[] = [];
    let discarded = false;
    const streamer = createFinishResultStreamer(
      chunk => chunks.push(chunk),
      () => { discarded = true; },
      { allowPlainTextFinish: true },
    );

    const stream = '  <thi' + 'nk>内部思考：先确认手册路径 {"result":"不该流出"}</thi' + 'nk>\n\n1. 打开「订单管理」。\n2. 点击「新建订单」。';
    for (let i = 0; i < stream.length; i += 3) {
      streamer.push(stream.slice(i, i + 3));
    }
    streamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded' } });
    expect(discarded).toBe(false);
    expect(chunks.length).toBeGreaterThan(2);
    const joined = chunks.join('');
    expect(joined).toBe('1. 打开「订单管理」。\n2. 点击「新建订单」。');
    expect(joined).not.toContain('think');
    expect(joined).not.toContain('不该流出');

    // When allowPlainTextFinish is enabled, tool JSON (raw or fenced ```json) must still never leak
    const toolChunks: string[] = [];
    let toolDiscarded = false;
    const toolStreamer = createFinishResultStreamer(
      chunk => toolChunks.push(chunk),
      () => { toolDiscarded = true; },
      { allowPlainTextFinish: true },
    );
    const fencedTool = '```json\n{"name":"bambook_query","arguments":{"type":"order"}}\n```';
    for (let i = 0; i < fencedTool.length; i += 4) {
      toolStreamer.push(fencedTool.slice(i, i + 4));
    }
    expect(toolDiscarded).toBe(true);
    expect(toolChunks).toEqual([]);

    // Mid-stream tool token leak in plain text triggers discard
    const leakChunks: string[] = [];
    let leakDiscarded = false;
    const leakStreamer = createFinishResultStreamer(
      chunk => leakChunks.push(chunk),
      () => { leakDiscarded = true; },
      { allowPlainTextFinish: true },
    );
    leakStreamer.push('好的，正在调用 ');
    leakStreamer.push('bambook_query 查询订单');
    expect(leakDiscarded).toBe(true);
  });

  it('P1-6 discards JSON finish.result stream when credentials (bma1_/Bearer/sk-) are split across chunks', () => {
    for (const token of ['bma1_secret_token_99', 'Bearer eyJhbGciOiJIUzI1NiJ9.abc_def', 'sk-proj-secret123456']) {
      const chunks: string[] = [];
      let discarded = false;
      const streamer = createFinishResultStreamer(
        chunk => chunks.push(chunk),
        () => { discarded = true; },
      );
      const payload = `{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"结果：${token} 完成"}}`;
      for (let i = 0; i < payload.length; i += 3) {
        streamer.push(payload.slice(i, i + 3));
      }
      streamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded' } });
      expect(discarded, token).toBe(true);
      expect(chunks.join(''), token).not.toContain(token);
    }
  });

  it('P2-13 caps per-task stream buffer size at MAX_STREAM_BUFFER_CHARS without splitting surrogate pairs and redacts append/setStatus', () => {
    const key = 'ws-cap:task-cap';
    try {
      platformTaskStream.reset(key);
      platformTaskStream.setStatus(key, '校验 sk-statuskey123456');
      expect(platformTaskStream.statusSnapshot(key)).not.toContain('sk-statuskey123456');
      expect(platformTaskStream.statusSnapshot(key)).toContain('<redacted>');

      platformTaskStream.append(key, 'A'.repeat(MAX_STREAM_BUFFER_CHARS - 1));
      platformTaskStream.append(key, '✨EXTRA');
      const snap = platformTaskStream.snapshot(key);
      expect(snap.length).toBeLessThanOrEqual(MAX_STREAM_BUFFER_CHARS);
      // Must not end with an unpaired UTF-16 high surrogate
      expect(/[\uD800-\uDBFF]$/.test(snap)).toBe(false);

      platformTaskStream.reset(key);
      platformTaskStream.append(key, 'token Bearer direct_secret_999');
      expect(platformTaskStream.snapshot(key)).toBe('token <redacted>');
    } finally {
      platformTaskStream.complete(key);
    }
  });

  it('W69-Fix-B P2-6 caps raw and decodedResult scanner buffers at MAX_STREAM_SCAN_BUFFER_CHARS', () => {
    const chunks: string[] = [];
    let discarded = false;
    const streamer = createFinishResultStreamer(
      chunk => chunks.push(chunk),
      () => { discarded = true; },
    );
    streamer.push('{"name":"bambook_task","arguments":{"action":"finish","result":"');
    streamer.push('A'.repeat(MAX_STREAM_SCAN_BUFFER_CHARS));
    expect(discarded).toBe(true);
    const countBefore = chunks.length;
    streamer.push('should-not-emit');
    expect(chunks.length).toBe(countBefore);
  });

  it('W89 P1-1 tracks truncation flag, enforces TTL/capacity eviction, and blocks resurrection via tombstones', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T00:00:00Z'));
    const baseKey = 'ws-w89-trunc:t1';
    try {
      // Exact fit is NOT truncated
      platformTaskStream.reset(baseKey);
      platformTaskStream.append(baseKey, 'A'.repeat(MAX_STREAM_BUFFER_CHARS));
      expect(platformTaskStream.isTruncated(baseKey)).toBe(false);
      expect(platformTaskStream.snapshotEntry(baseKey).truncated).toBe(false);

      // Overflow flips truncated = true and keeps it set on further appends
      platformTaskStream.append(baseKey, 'B');
      expect(platformTaskStream.isTruncated(baseKey)).toBe(true);
      expect(platformTaskStream.snapshot(baseKey).length).toBe(MAX_STREAM_BUFFER_CHARS);
      platformTaskStream.append(baseKey, 'C');
      expect(platformTaskStream.isTruncated(baseKey)).toBe(true);

      // Reset clears truncated flag
      platformTaskStream.reset(baseKey);
      expect(platformTaskStream.isTruncated(baseKey)).toBe(false);
      expect(platformTaskStream.snapshot(baseKey)).toBe('');

      // Terminal tombstone blocks late append/setStatus on complete() and abort()
      const seen: Array<{ type: string }> = [];
      const unsub = platformTaskStream.subscribe(baseKey, ev => seen.push(ev));
      try {
        platformTaskStream.complete(baseKey, 'succeeded');
        platformTaskStream.append(baseKey, 'stale-delta');
        platformTaskStream.setStatus(baseKey, 'stale-status');
        expect(platformTaskStream.snapshot(baseKey)).toBe('');
        expect(platformTaskStream.statusSnapshot(baseKey)).toBe('');
        expect(seen).toEqual([{ type: 'done', state: 'succeeded' }]);

        // After tombstone TTL expires, writes succeed again
        vi.advanceTimersByTime(STREAM_TOMBSTONE_TTL_MS + 1);
        platformTaskStream.append(baseKey, 'fresh');
        expect(platformTaskStream.snapshot(baseKey)).toBe('fresh');

        // abort() also places tombstone and blocks resurrection
        platformTaskStream.abort(baseKey, 'cancelled');
        platformTaskStream.append(baseKey, 'after-abort');
        platformTaskStream.setStatus(baseKey, 'status-after-abort');
        expect(platformTaskStream.snapshot(baseKey)).toBe('');
        expect(platformTaskStream.statusSnapshot(baseKey)).toBe('');

        // Explicit reset() lifts tombstone for a resumed run
        platformTaskStream.reset(baseKey);
        platformTaskStream.append(baseKey, 'resumed');
        expect(platformTaskStream.snapshot(baseKey)).toBe('resumed');
      } finally {
        unsub();
        platformTaskStream.complete(baseKey);
      }

      // TTL expiration cleans stale buffers and statuses
      const ttlKey = 'ws-w89-ttl:t1';
      platformTaskStream.reset(ttlKey);
      platformTaskStream.setStatus(ttlKey, 'working');
      platformTaskStream.append(ttlKey, 'hello');
      platformTaskStream.setStatus(ttlKey, 'still-working');
      expect(platformTaskStream.snapshot(ttlKey)).toBe('hello');
      expect(platformTaskStream.statusSnapshot(ttlKey)).toBe('still-working');
      vi.advanceTimersByTime(STREAM_BUFFER_TTL_MS + 1);
      expect(platformTaskStream.snapshot(ttlKey)).toBe('');
      expect(platformTaskStream.isTruncated(ttlKey)).toBe(false);
      expect(platformTaskStream.statusSnapshot(ttlKey)).toBe('');

      // Capacity cap evicts oldest keys first (and expired keys before live ones)
      const capPrefix = 'ws-w89-cap:';
      for (let i = 0; i < MAX_STREAM_KEYS + 5; i++) {
        platformTaskStream.append(`${capPrefix}${i}`, `v${i}`);
      }
      expect(platformTaskStream.snapshot(`${capPrefix}0`)).toBe('');
      expect(platformTaskStream.snapshot(`${capPrefix}4`)).toBe('');
      expect(platformTaskStream.snapshot(`${capPrefix}${MAX_STREAM_KEYS + 4}`)).toBe(`v${MAX_STREAM_KEYS + 4}`);
    } finally {
      platformTaskStream.closeAll();
      vi.useRealTimers();
    }
  });

  it('W89 P2-5 blocks split aft1./aft1_/AFT1./AFT1_ cursors without false-positive on draft1.0 and redacts direct hub writes', () => {
    for (const token of ['aft1.eyJ2IjoxfQ', 'aft1_cursor_99', 'AFT1.CURSOR_ABC', 'AFT1_CURSOR_DEF']) {
      // JSON finish stream
      const jsonChunks: string[] = [];
      let jsonDiscarded = false;
      const jsonStreamer = createFinishResultStreamer(
        chunk => jsonChunks.push(chunk),
        () => { jsonDiscarded = true; },
      );
      const payload = `{"name":"bambook_task","arguments":{"action":"finish","result":"游标 ${token} 结束"}}`;
      for (let i = 0; i < payload.length; i += 2) jsonStreamer.push(payload.slice(i, i + 2));
      jsonStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
      expect(jsonDiscarded, `json:${token}`).toBe(true);
      expect(jsonChunks.join(''), `json:${token}`).not.toContain('aft1');
      expect(jsonChunks.join(''), `json:${token}`).not.toContain('AFT1');

      // Plain text stream
      const plainChunks: string[] = [];
      let plainDiscarded = false;
      const plainStreamer = createFinishResultStreamer(
        chunk => plainChunks.push(chunk),
        () => { plainDiscarded = true; },
        { allowPlainTextFinish: true },
      );
      const plain = `请查看 ${token} 详情`;
      for (let i = 0; i < plain.length; i += 2) plainStreamer.push(plain.slice(i, i + 2));
      plainStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
      expect(plainDiscarded, `plain:${token}`).toBe(true);
      expect(plainChunks.join(''), `plain:${token}`).not.toContain('aft1');
      expect(plainChunks.join(''), `plain:${token}`).not.toContain('AFT1');
    }

    // Word-boundary check: "draft1.0" split across chunks must NOT trigger discard
    const okChunks: string[] = [];
    let okDiscarded = false;
    const okStreamer = createFinishResultStreamer(
      chunk => okChunks.push(chunk),
      () => { okDiscarded = true; },
    );
    const okPayload = '{"name":"bambook_task","arguments":{"action":"finish","result":"dr';
    okStreamer.push(okPayload);
    okStreamer.push('aft1.0 版本已就绪"}}');
    okStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
    expect(okDiscarded).toBe(false);
    expect(okChunks.join('')).toBe('draft1.0 版本已就绪');

    // Direct hub writes redact aft1 tokens
    const key = 'ws-w89-aft:t1';
    try {
      platformTaskStream.reset(key);
      platformTaskStream.setStatus(key, '读取 aft1.status_cursor_1');
      expect(platformTaskStream.statusSnapshot(key)).toBe('读取 <redacted>');
      platformTaskStream.append(key, '结果 AFT1_direct_2 完成');
      expect(platformTaskStream.snapshot(key)).toBe('结果 <redacted> 完成');
    } finally {
      platformTaskStream.complete(key);
    }
  });

  it('W89 P2-5 hardens tryLocateResultStart to top-level depth and handles large streams with sliding window', () => {
    // Nested objects/escaped literals with "calls":[ or "action":"wait" or "name":"other" must not mislead parser
    const nestedChunks: string[] = [];
    let nestedDiscarded = false;
    const nestedStreamer = createFinishResultStreamer(
      chunk => nestedChunks.push(chunk),
      () => { nestedDiscarded = true; },
    );
    const nestedPayload = JSON.stringify({
      name: 'bambook_task',
      arguments: {
        meta: { calls: [{ name: 'bambook_query' }], action: 'wait', result: 'WRONG' },
        note: '用户写了 "calls":[1] 和 "action":"finish"',
        action: 'finish',
        result: 'RIGHT',
      },
    });
    for (let i = 0; i < nestedPayload.length; i += 5) nestedStreamer.push(nestedPayload.slice(i, i + 5));
    nestedStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
    expect(nestedDiscarded).toBe(false);
    expect(nestedChunks.join('')).toBe('RIGHT');

    // Shorthand JSON with nested "name":"bambook_query" and "calls":[...] still streams real result
    const shortChunks: string[] = [];
    let shortDiscarded = false;
    const shortStreamer = createFinishResultStreamer(
      chunk => shortChunks.push(chunk),
      () => { shortDiscarded = true; },
    );
    const shortPayload = JSON.stringify({
      action: 'finish',
      meta: { name: 'bambook_query', calls: [{ id: 1 }] },
      result: 'OK_SHORT',
    });
    for (let i = 0; i < shortPayload.length; i += 4) shortStreamer.push(shortPayload.slice(i, i + 4));
    shortStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
    expect(shortDiscarded).toBe(false);
    expect(shortChunks.join('')).toBe('OK_SHORT');

    // Nested {"action":"finish"} inside a top-level wait payload must still discard
    const waitChunks: string[] = [];
    let waitDiscarded = false;
    const waitStreamer = createFinishResultStreamer(
      chunk => waitChunks.push(chunk),
      () => { waitDiscarded = true; },
    );
    waitStreamer.push('{"extra":[{"action":"finish","result":"NO"}],"action":"wait","summary":"wait"}');
    expect(waitDiscarded).toBe(true);
    expect(waitChunks).toEqual([]);

    // Plain-text split '"calls":' across chunk boundary is still caught by overlap window
    const plainLeakChunks: string[] = [];
    let plainLeakDiscarded = false;
    const plainLeakStreamer = createFinishResultStreamer(
      chunk => plainLeakChunks.push(chunk),
      () => { plainLeakDiscarded = true; },
      { allowPlainTextFinish: true },
    );
    plainLeakStreamer.push('好的 {"calls"');
    plainLeakStreamer.push(':[{"name":"bambook_query"}]}');
    expect(plainLeakDiscarded).toBe(true);

    // Large JSON finish stream (200KiB in small chunks) finishes cleanly via sliding window
    const bigBody = 'x'.repeat(200_000);
    const bigChunks: string[] = [];
    let bigDiscarded = false;
    const bigStreamer = createFinishResultStreamer(
      chunk => bigChunks.push(chunk),
      () => { bigDiscarded = true; },
    );
    const bigPayload = `{"name":"bambook_task","arguments":{"action":"finish","result":"${bigBody}"}}`;
    for (let i = 0; i < bigPayload.length; i += 128) bigStreamer.push(bigPayload.slice(i, i + 128));
    bigStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
    expect(bigDiscarded).toBe(false);
    expect(bigChunks.join('').length).toBe(bigBody.length);
  });

  it('W89-Neon prevents leading word-boundary forgery/corruption across chunk boundaries (JSON & plain)', () => {
    const cases: Array<[string, string]> = [
      ['dra', 'ft1.0 ready'],
      ['dr', 'aft1.0 ready'],
      ['my1s', 'k-abcdefgh1 ok'],
      ['foo1b', 'ma1_abc ok'],
      ['subB', 'earer 123456789012 ok'],
    ];
    for (const [first, second] of cases) {
      const expected = first + second;
      // JSON finish stream
      const jsonChunks: string[] = [];
      let jsonDiscarded = false;
      const jsonStreamer = createFinishResultStreamer(
        chunk => jsonChunks.push(chunk),
        () => { jsonDiscarded = true; },
      );
      jsonStreamer.push(`{"name":"bambook_task","arguments":{"action":"finish","result":"${first}`);
      jsonStreamer.push(`${second}"}}`);
      jsonStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
      expect(jsonDiscarded, `json:${expected}`).toBe(false);
      expect(jsonChunks.join(''), `json:${expected}`).toBe(expected);
      expect(jsonChunks.join(''), `json:${expected}`).not.toContain('redacted');

      // Plain text stream
      const plainChunks: string[] = [];
      let plainDiscarded = false;
      const plainStreamer = createFinishResultStreamer(
        chunk => plainChunks.push(chunk),
        () => { plainDiscarded = true; },
        { allowPlainTextFinish: true },
      );
      plainStreamer.push(first);
      plainStreamer.push(second);
      plainStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
      expect(plainDiscarded, `plain:${expected}`).toBe(false);
      expect(plainChunks.join(''), `plain:${expected}`).toBe(expected);
      expect(plainChunks.join(''), `plain:${expected}`).not.toContain('redacted');
    }
  });

  it('W89-Neon blocks split bms1_, <think>, bambook_execute, and bambook_file_text and guards active truncated streams under LRU pressure', () => {
    // Split bms1_ / BMS1_ in JSON & plain & direct hub writes
    for (const token of ['bms1_secret_token_42', 'BMS1_UPPER_TOKEN_77']) {
      const jsonChunks: string[] = [];
      let jsonDiscarded = false;
      const jsonStreamer = createFinishResultStreamer(
        chunk => jsonChunks.push(chunk),
        () => { jsonDiscarded = true; },
      );
      const payload = `{"name":"bambook_task","arguments":{"action":"finish","result":"令牌 ${token} 完成"}}`;
      for (let i = 0; i < payload.length; i += 2) jsonStreamer.push(payload.slice(i, i + 2));
      jsonStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
      expect(jsonDiscarded, `json:${token}`).toBe(true);
      expect(jsonChunks.join(''), `json:${token}`).not.toContain(token);

      const plainChunks: string[] = [];
      let plainDiscarded = false;
      const plainStreamer = createFinishResultStreamer(
        chunk => plainChunks.push(chunk),
        () => { plainDiscarded = true; },
        { allowPlainTextFinish: true },
      );
      const plain = `请保管 ${token} 勿泄露`;
      for (let i = 0; i < plain.length; i += 2) plainStreamer.push(plain.slice(i, i + 2));
      plainStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
      expect(plainDiscarded, `plain:${token}`).toBe(true);
      expect(plainChunks.join(''), `plain:${token}`).not.toContain(token);
    }

    const bmsKey = 'ws-w89-bms:t1';
    try {
      platformTaskStream.reset(bmsKey);
      platformTaskStream.setStatus(bmsKey, '校验 bms1_status_secret');
      expect(platformTaskStream.statusSnapshot(bmsKey)).toBe('校验 <redacted>');
      platformTaskStream.append(bmsKey, '输出 BMS1_body_secret 结束');
      expect(platformTaskStream.snapshot(bmsKey)).toBe('输出 <redacted> 结束');
    } finally {
      platformTaskStream.complete(bmsKey);
    }

    // Split <think>, bambook_execute, and bambook_file_text in plain text mode
    for (const [a, b] of [
      ['回答前 <th', 'ink>内部推理</think>'],
      ['正在执行 bam', 'book_execute 删除'],
      ['正在读取 bambook_', 'file_text 附件'],
    ]) {
      const chunks: string[] = [];
      let discarded = false;
      const streamer = createFinishResultStreamer(
        chunk => chunks.push(chunk),
        () => { discarded = true; },
        { allowPlainTextFinish: true },
      );
      streamer.push(a);
      streamer.push(b);
      expect(discarded, `${a}${b}`).toBe(true);
    }

    // Alpha-only Bearer fast-path resets on non-alpha chunk like ',xyz'
    const bearerChunks: string[] = [];
    let bearerDiscarded = false;
    const bearerStreamer = createFinishResultStreamer(
      chunk => bearerChunks.push(chunk),
      () => { bearerDiscarded = true; },
    );
    bearerStreamer.push('{"name":"bambook_task","arguments":{"action":"finish","result":"Bearer abcdefghijklmn');
    bearerStreamer.push(',xyz aft1.cursor_leak"}}');
    bearerStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
    expect(bearerDiscarded).toBe(true);
    expect(bearerChunks.join('')).not.toContain('aft1.');

    // Active truncated stream (with subscriber or abort listener) must NOT be evicted under MAX_STREAM_KEYS pressure
    const activeSubKey = 'ws-w89-lru:active-sub';
    const activeAbortKey = 'ws-w89-lru:active-abort';
    const unsub = platformTaskStream.subscribe(activeSubKey, () => {});
    const unregAbort = platformTaskStream.registerAbort(activeAbortKey, () => {});
    try {
      platformTaskStream.append(activeSubKey, 'A'.repeat(MAX_STREAM_BUFFER_CHARS) + 'OVERFLOW');
      platformTaskStream.append(activeAbortKey, 'B'.repeat(MAX_STREAM_BUFFER_CHARS) + 'OVERFLOW');
      expect(platformTaskStream.isTruncated(activeSubKey)).toBe(true);
      expect(platformTaskStream.isTruncated(activeAbortKey)).toBe(true);

      for (let i = 0; i < MAX_STREAM_KEYS + 20; i++) {
        platformTaskStream.append(`ws-w89-lru:orphan-${i}`, `v${i}`);
      }
      expect(platformTaskStream.isTruncated(activeSubKey)).toBe(true);
      expect(platformTaskStream.isTruncated(activeAbortKey)).toBe(true);
      expect(platformTaskStream.snapshot('ws-w89-lru:orphan-0')).toBe('');
      expect(platformTaskStream.snapshot(`ws-w89-lru:orphan-${MAX_STREAM_KEYS + 19}`)).toBe(`v${MAX_STREAM_KEYS + 19}`);
    } finally {
      unsub();
      unregAbort();
      platformTaskStream.closeAll();
    }
  });

  it('W89-Neon handles Unicode-escaped keys and result-before-action order in scanObjectHeader', () => {
    // Unicode-escaped \u0061ction with result before action -> finish streams cleanly
    const okChunks: string[] = [];
    let okDiscarded = false;
    const okStreamer = createFinishResultStreamer(
      chunk => okChunks.push(chunk),
      () => { okDiscarded = true; },
    );
    const okPayload = '{"name":"bambook_task","arguments":{"result":"先结果后动作","\\u0061ction":"finish"}}';
    for (let i = 0; i < okPayload.length; i += 3) okStreamer.push(okPayload.slice(i, i + 3));
    okStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish' } });
    expect(okDiscarded).toBe(false);
    expect(okChunks.join('')).toBe('先结果后动作');

    // Unicode-escaped \u0061ction with result before action -> question discards with 0 deltas
    const qChunks: string[] = [];
    let qDiscarded = false;
    const qStreamer = createFinishResultStreamer(
      chunk => qChunks.push(chunk),
      () => { qDiscarded = true; },
    );
    const qPayload = '{"name":"bambook_task","arguments":{"result":"草稿不应泄露","\\u0061ction":"question"}}';
    for (let i = 0; i < qPayload.length; i += 3) qStreamer.push(qPayload.slice(i, i + 3));
    expect(qDiscarded).toBe(true);
    expect(qChunks).toEqual([]);
  });

  it('W97 prioritizes abort-listener active keys over subscriber-only keys under MAX_STREAM_KEYS pressure while enforcing hard cap', () => {
    const unsubs: Array<() => void> = [];
    const abortKey = 'ws-w97-evict:worker-active';
    unsubs.push(platformTaskStream.registerAbort(abortKey, () => {}));
    try {
      platformTaskStream.append(abortKey, 'worker-data');
      // Fill remaining slots with subscriber-only keys (no abort listener)
      for (let i = 0; i < MAX_STREAM_KEYS - 1; i++) {
        const k = `ws-w97-evict:sub-${i}`;
        unsubs.push(platformTaskStream.subscribe(k, () => {}));
        platformTaskStream.append(k, `sub-${i}`);
      }
      // Insert one more key: oldest subscriber-only key must be evicted, active worker key must survive
      const extraKey = 'ws-w97-evict:sub-extra';
      unsubs.push(platformTaskStream.subscribe(extraKey, () => {}));
      platformTaskStream.append(extraKey, 'extra');
      expect(platformTaskStream.snapshot(abortKey)).toBe('worker-data');
      expect(platformTaskStream.snapshot('ws-w97-evict:sub-0')).toBe('');
      expect(platformTaskStream.snapshot(extraKey)).toBe('extra');

      // Tombstone eviction separates from lingering SSE listeners:
      // Simulate MAX_STREAM_KEYS older tombstones that still have lingering subscribe() listeners,
      // then abort a fresh key whose worker immediately calls unregisterAbort() in finally.
      // The fresh tombstone must NOT be evicted in favor of older lingering-listener tombstones.
      for (let i = 0; i < MAX_STREAM_KEYS; i++) {
        const k = `ws-w97-evict:tomb-${i}`;
        unsubs.push(platformTaskStream.subscribe(k, () => {}));
        platformTaskStream.complete(k, 'succeeded');
      }
      const freshAborted = 'ws-w97-evict:fresh-aborted';
      const unregFresh = platformTaskStream.registerAbort(freshAborted, () => {});
      platformTaskStream.abort(freshAborted, 'cancelled');
      unregFresh();
      platformTaskStream.append(freshAborted, 'resurrect-attempt');
      expect(platformTaskStream.snapshot(freshAborted)).toBe('');
      // Oldest lingering-listener tombstone (tomb-0) was evicted to make room for freshAborted
      platformTaskStream.append('ws-w97-evict:tomb-0', 'revived-after-evict');
      expect(platformTaskStream.snapshot('ws-w97-evict:tomb-0')).toBe('revived-after-evict');
    } finally {
      for (const fn of unsubs) fn();
      platformTaskStream.closeAll();
    }
  });

  it('W163-R2 intercepts underscore-adjacent credentials and display tokens across JSON and plain streaming chunks', () => {
    const jsonCases: Array<{ chunks: string[]; secretRe: RegExp }> = [
      {
        chunks: ['{"action":"finish","result":"COMP_', 'bma1_fake_secret_001', ' ok"}'],
        secretRe: /bma1_fake_secret_001/,
      },
      {
        chunks: ['{"action":"finish","result":"prefix_', 'aft1.fakeCursor123', ' ok"}'],
        secretRe: /aft1\.fakeCursor123/,
      },
      {
        chunks: ['{"action":"finish","result":"env_', 'bms1_fake_session_002', ' ok"}'],
        secretRe: /bms1_fake_session_002/,
      },
      {
        chunks: ['{"action":"finish","result":"KEY_', 'sk-proj-fakeAlphaNum99', ' ok"}'],
        secretRe: /sk-proj-fakeAlphaNum99/,
      },
      {
        chunks: ['{"action":"finish","result":"AUTH_', 'Bearer fake.jwt_token_1234', ' ok"}'],
        secretRe: /Bearer fake\.jwt_token_1234/,
      },
      {
        chunks: ['{"name":"bambook_task","arguments":{"action":"finish","result":"my_s', 'k-abcdefgh1 ok"}}'],
        secretRe: /sk-abcdefgh1/,
      },
      {
        chunks: ['{"name":"bambook_task","arguments":{"action":"finish","result":"foo_b', 'ma1_abc ok"}}'],
        secretRe: /bma1_abc/,
      },
    ];
    for (const tc of jsonCases) {
      let discarded = false;
      const emitted: string[] = [];
      const streamer = createFinishResultStreamer(
        chunk => emitted.push(chunk),
        () => { discarded = true; emitted.length = 0; },
      );
      for (const ch of tc.chunks) streamer.push(ch);
      expect(discarded, tc.chunks.join('')).toBe(true);
      expect(emitted.join(''), tc.chunks.join('')).not.toMatch(tc.secretRe);
    }

    const plainCases: Array<{ chunks: string[]; secretRe: RegExp }> = [
      { chunks: ['COMP_', 'bma1_fake_secret_001', ' ok'], secretRe: /bma1_fake_secret_001/ },
      { chunks: ['prefix_', 'aft1.fakeCursor123', ' ok'], secretRe: /aft1\.fakeCursor123/ },
      { chunks: ['env_', 'bms1_fake_session_002', ' ok'], secretRe: /bms1_fake_session_002/ },
      { chunks: ['KEY_', 'sk-proj-fakeAlphaNum99', ' ok'], secretRe: /sk-proj-fakeAlphaNum99/ },
      { chunks: ['AUTH_', 'Bearer fake.jwt_token_1234', ' ok'], secretRe: /Bearer fake\.jwt_token_1234/ },
    ];
    for (const tc of plainCases) {
      let discarded = false;
      const emitted: string[] = [];
      const streamer = createFinishResultStreamer(
        chunk => emitted.push(chunk),
        () => { discarded = true; emitted.length = 0; },
        { allowPlainTextFinish: true },
      );
      for (const ch of tc.chunks) streamer.push(ch);
      expect(discarded, `plain: ${tc.chunks.join('')}`).toBe(true);
      expect(emitted.join(''), `plain: ${tc.chunks.join('')}`).not.toMatch(tc.secretRe);
    }
  });

  it('P0-2: streams finish.result when arguments precedes name and discards if trailing name is not bambook_task', () => {
    // 1) Valid reversed key order: arguments before name -> streams incrementally and succeeds on verifyFinal
    const okChunks: string[] = [];
    let okDiscarded = false;
    const okStreamer = createFinishResultStreamer(
      chunk => okChunks.push(chunk),
      () => { okDiscarded = true; },
    );
    const reversedValid = '{"arguments":{"action":"finish","outcome":"succeeded","result":"已核对两张订单。\\n无逾期。"},"name":"bambook_task"}';
    for (let i = 0; i < reversedValid.length; i += 4) {
      okStreamer.push(reversedValid.slice(i, i + 4));
    }
    okStreamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded' } });
    expect(okDiscarded).toBe(false);
    expect(okChunks.length).toBeGreaterThan(2);
    expect(okChunks.join('')).toBe('已核对两张订单。\n无逾期。');

    // 2) Reversed key order with mismatched trailing name -> calls onDiscard() immediately when name arrives
    const badChunks: string[] = [];
    let badDiscarded = false;
    const badStreamer = createFinishResultStreamer(
      chunk => badChunks.push(chunk),
      () => { badDiscarded = true; badChunks.length = 0; },
    );
    const reversedBad = '{"arguments":{"action":"finish","outcome":"succeeded","result":"不应保留的预览"},"name":"bambook_execute"}';
    for (let i = 0; i < reversedBad.length; i += 5) {
      badStreamer.push(reversedBad.slice(i, i + 5));
    }
    expect(badDiscarded).toBe(true);
    expect(badChunks).toEqual([]);

    // 3) Reversed key order with non-finish action -> discards with 0 emitted chunks
    const qChunks: string[] = [];
    let qDiscarded = false;
    const qStreamer = createFinishResultStreamer(
      chunk => qChunks.push(chunk),
      () => { qDiscarded = true; },
    );
    qStreamer.push('{"arguments":{"action":"question","question":"缺数量"},"name":"bambook_task"}');
    expect(qDiscarded).toBe(true);
    expect(qChunks).toEqual([]);
  });

  it('W5-A P1-3 & P1-6: early-discards reversed-key leading prefix over 8KB without O(N^2) scan and exposes isTombstoned()', () => {
    const chunks: string[] = [];
    let discarded = false;
    const streamer = createFinishResultStreamer(
      ch => chunks.push(ch),
      () => { discarded = true; chunks.length = 0; },
    );
    // Feed >8KB of leading arguments payload before any result key appears
    const hugeLead = '{"arguments":{"payload":"' + 'A'.repeat(10_000) + '","action":"finish","outcome":"succeeded","result":"最终结果"},"name":"bambook_task"}';
    for (let i = 0; i < hugeLead.length; i += 256) {
      streamer.push(hugeLead.slice(i, i + 256));
    }
    expect(discarded).toBe(true);
    expect(chunks).toEqual([]);
    // verifyFinal remains a safe no-op after early discard
    expect(() => streamer.verifyFinal({ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded' } })).not.toThrow();

    // Public isTombstoned check for immediate SSE convergence
    const key = 'ws-w5:tomb-check-1';
    expect(platformTaskStream.isTombstoned(key)).toBe(false);
    platformTaskStream.complete(key, 'succeeded');
    expect(platformTaskStream.isTombstoned(key)).toBe(true);
  });
});
