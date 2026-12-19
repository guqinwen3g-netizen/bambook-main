import { describe, expect, it } from 'vitest';
import { createFinishResultStreamer, MAX_STREAM_BUFFER_CHARS, MAX_STREAM_SCAN_BUFFER_CHARS, platformTaskStream } from './platformTaskStream';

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
});
