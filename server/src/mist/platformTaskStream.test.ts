import { describe, expect, it } from 'vitest';
import { createFinishResultStreamer, platformTaskStream } from './platformTaskStream';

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
});
