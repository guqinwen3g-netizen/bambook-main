// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { RealtimePcmPlayer } from './voiceAudio';
const sources: any[] = [];
class Audio {
  state = 'running'; currentTime = 0; sampleRate = 24000; destination = {};
  createAnalyser() { return { fftSize: 256, frequencyBinCount: 128, connect() {}, disconnect() {}, getByteFrequencyData() {} }; }
  createBuffer(_channels: number, length: number, rate: number) { return { duration: length / rate, copyToChannel() {} }; }
  createBufferSource() { const source = { buffer: null, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), addEventListener: vi.fn() }; sources.push(source); return source; }
  async resume() { this.state = 'running'; }
  async close() { this.state = 'closed'; }
}
beforeEach(() => { sources.length = 0; vi.stubGlobal('AudioContext', Audio); });
afterEach(() => vi.unstubAllGlobals());
it('plays a normal 45-second result streamed ahead of the output clock without dropping the call', async () => {
  const player = RealtimePcmPlayer.create(24000), second = btoa('\0'.repeat(48000));
  for (let i = 0; i < 45; i++) await expect(player.enqueue(second)).resolves.toBeUndefined();
  expect(sources.filter(source => source.buffer?.duration === 1)).toHaveLength(45);
  player.stop(); expect(sources.filter(source => source.stop.mock.calls.length)).toHaveLength(45);
  await player.close();
});
it('still bounds pathological queued playback and clears the queue on interruption', async () => {
  const player = RealtimePcmPlayer.create(24000), second = btoa('\0'.repeat(48000));
  for (let i = 0; i < 90; i++) await player.enqueue(second);
  await expect(player.enqueue(second)).rejects.toThrow('缓冲已满');
  player.stop(); await expect(player.enqueue(second)).resolves.toBeUndefined(); await player.close();
});

it('W58: throws clean Chinese errors for unavailable AudioContext, invalid sample rate, and blocked autoplay', async () => {
  const player = RealtimePcmPlayer.create(24000);
  expect(() => player.setSourceSampleRate(0)).toThrow('语音播放采样率参数异常');
  await player.close();

  class BlockedAudio extends Audio {
    state = 'suspended';
    async resume() { this.state = 'suspended'; }
  }
  vi.stubGlobal('AudioContext', BlockedAudio);
  const blocked = RealtimePcmPlayer.create(24000);
  await expect(blocked.enqueue(btoa('\0\0'))).rejects.toThrow('浏览器阻止了语音自动播放');

  vi.stubGlobal('AudioContext', undefined);
  vi.stubGlobal('webkitAudioContext', undefined);
  expect(() => RealtimePcmPlayer.create(24000)).toThrow('当前浏览器不支持语音播放');
});

it('W66 P2-19: re-checks queue buffer limit after awaiting resume for concurrent enqueues', async () => {
  let resolveResume!: () => void;
  class DelayedAudio extends Audio {
    state = 'suspended';
    async resume() {
      await new Promise<void>(resolve => { resolveResume = resolve; });
      this.state = 'running';
    }
  }
  vi.stubGlobal('AudioContext', DelayedAudio);
  const player = RealtimePcmPlayer.create(24000);
  const second = btoa('\0'.repeat(48000));
  const pending = Array.from({ length: 95 }, () => player.enqueue(second));
  resolveResume();
  const results = await Promise.allSettled(pending);
  const fulfilled = results.filter(r => r.status === 'fulfilled');
  const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  expect(fulfilled).toHaveLength(90);
  expect(rejected).toHaveLength(5);
  expect(rejected[0].reason.message).toContain('缓冲已满');
  await player.close();
});

it('W3-A P0-1: throws named VOICE_AUTOPLAY_BLOCKED error, supports unlock(), and emits playback listener transitions', async () => {
  let rejectResume = false;
  let resumeState: AudioContextState = 'suspended';
  class SafariAudio extends Audio {
    state: AudioContextState = 'suspended';
    async resume() {
      if (rejectResume) throw new DOMException('Autoplay blocked', 'NotAllowedError');
      this.state = resumeState;
    }
    createBufferSource() {
      const listeners: Array<() => void> = [];
      const source = {
        buffer: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        addEventListener: vi.fn((type: string, fn: () => void) => { if (type === 'ended') listeners.push(fn); }),
        finish: () => listeners.forEach(fn => fn()),
      };
      sources.push(source);
      return source;
    }
  }
  vi.stubGlobal('AudioContext', SafariAudio);
  const player = RealtimePcmPlayer.create(24000);
  const events: boolean[] = [];
  player.setPlaybackListener(playing => events.push(playing));

  // 1) Suspended after resume() -> VOICE_AUTOPLAY_BLOCKED
  await expect(player.enqueue(btoa('\0\0'))).rejects.toMatchObject({ code: 'VOICE_AUTOPLAY_BLOCKED' });

  // 2) NotAllowedError from resume() -> VOICE_AUTOPLAY_BLOCKED
  rejectResume = true;
  await expect(player.enqueue(btoa('\0\0'))).rejects.toMatchObject({ code: 'VOICE_AUTOPLAY_BLOCKED' });

  // 3) User gesture unlock() recovers running state and drives playback listener true -> false
  rejectResume = false;
  resumeState = 'running';
  await expect(player.unlock()).resolves.toBe(true);
  const beforeSources = sources.length;
  await expect(player.enqueue(btoa('\0\0'))).resolves.toBeUndefined();
  expect(events).toEqual([true]);
  sources[beforeSources].finish();
  expect(events).toEqual([true, false]);

  // 4) stop() also transitions playing -> false immediately
  await player.enqueue(btoa('\0\0'));
  expect(events).toEqual([true, false, true]);
  player.stop();
  expect(events).toEqual([true, false, true, false]);
  await player.close();
});
