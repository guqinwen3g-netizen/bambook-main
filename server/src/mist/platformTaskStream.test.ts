import { describe, expect, it } from 'vitest';
import { createFinishResultStreamer } from './platformTaskStream';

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
});
