/** Adapted from OpenBitFun (0f1f1708, MIT, Copyright (c) 2026 CWing). See docs/licenses/openbitfun-voice.txt. */
export function decodePcm16Base64(pcm16Base64: string): Float32Array {
  const binary = window.atob(pcm16Base64);
  const sampleCount = Math.floor(binary.length / 2);
  const samples = new Float32Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    const low = binary.charCodeAt(index * 2);
    const high = binary.charCodeAt(index * 2 + 1);
    const unsigned = low | (high << 8);
    const signed = unsigned >= 0x8000 ? unsigned - 0x10000 : unsigned;
    // The Volcengine duplex demo writes signed little-endian PCM16 directly
    // to a 24 kHz paInt16 stream. Dividing every sample by 32768 mirrors that
    // conversion exactly in Web Audio.
    samples[index] = signed / 0x8000;
  }
  return samples;
}

export const VOICE_AUTOPLAY_BLOCKED_CODE = 'VOICE_AUTOPLAY_BLOCKED';
const NON_GESTURE_RESUME_TIMEOUT_MS = 250;
const MAX_BLOCKED_AUDIO_CHUNKS = 300;

export class RealtimePcmPlayer {
  private readonly context: AudioContext;
  private sourceSampleRate: number;
  private nextStartTime = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private resumeInFlight: Promise<void> | null = null;
  private readonly analyser: AnalyserNode;
  private readonly frequencyData: Uint8Array<ArrayBuffer>;
  private playbackStartedAt = Infinity;
  private playbackEpoch = 0;
  private playbackListener: ((playing: boolean) => void) | null = null;
  private lastReportedPlaying = false;
  private blockedQueue: Array<{ epoch: number; samples: Float32Array; enqueuedAt: number; overflowError?: Error }> = [];

  private constructor(context: AudioContext, sampleRate: number) {
    this.context = context;
    this.sourceSampleRate = sampleRate;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 256;
    this.frequencyData = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.connect(context.destination);
  }

  static create(sampleRate: number): RealtimePcmPlayer {
    const AudioContextCtor = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) {
      throw new Error('当前浏览器不支持语音播放');
    }
    // Match the duplex demo's persistent 24 kHz output stream. The microphone
    // recorder reuses this same context, avoiding the competing AudioContexts
    // that WKWebView may suspend when capture starts.
    let context: AudioContext;
    try {
      context = new AudioContextCtor({ sampleRate, latencyHint: 'interactive' });
    } catch {
      // Older WebKit builds may reject a requested rate. AudioBuffer retains
      // the provider's rate, so the context can still resample it to hardware.
      context = new AudioContextCtor({ latencyHint: 'interactive' });
    }
    const player = new RealtimePcmPlayer(context, sampleRate);
    player.unlockFromUserGesture();
    return player;
  }

  setSourceSampleRate(sampleRate: number): void {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
      throw new Error('语音播放采样率参数异常，请刷新后重试');
    }
    this.sourceSampleRate = sampleRate;
  }

  getAudioContext(): AudioContext {
    return this.context;
  }

  setPlaybackListener(listener: ((playing: boolean) => void) | null): void {
    this.playbackListener = listener;
  }

  private emitPlaybackState(playing: boolean): void {
    if (this.lastReportedPlaying === playing) return;
    this.lastReportedPlaying = playing;
    try {
      this.playbackListener?.(playing);
    } catch {
      // Never let UI listener errors disrupt audio playback.
    }
  }

  async unlock(): Promise<boolean> {
    if (this.context.state === 'closed') return false;
    try {
      this.unlockFromUserGesture();
      await this.ensureRunning({ fromUserGesture: true });
      if (this.currentState() !== 'running') return false;
      this.drainBlockedQueue();
      return true;
    } catch {
      return false;
    }
  }

  /** Uses the output clock, so queued packets and provider completion are not speech. */
  isPlaying(): boolean {
    return this.context.state === 'running'
      && this.sources.size > 0
      && this.context.currentTime >= this.playbackStartedAt
      && this.context.currentTime < this.nextStartTime;
  }

  readFrequencyData(): Uint8Array<ArrayBuffer> | null {
    if (!this.isPlaying()) return null;
    this.analyser.getByteFrequencyData(this.frequencyData);
    return this.frequencyData;
  }

  private unlockFromUserGesture(): void {
    if (this.context.state !== 'running' && this.context.state !== 'closed') {
      void this.ensureRunning({ fromUserGesture: true }).catch(() => undefined);
    }

    // Starting a silent source while the click activation is still live keeps
    // WebKit from treating later streamed audio as autoplay.
    const buffer = this.context.createBuffer(1, 1, this.context.sampleRate);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    source.addEventListener('ended', () => source.disconnect(), { once: true });
    source.start();
  }

  private async ensureRunning(options?: { fromUserGesture?: boolean }): Promise<void> {
    if (this.context.state === 'closed') {
      throw new Error('语音播放通道已关闭，请重新开启语音');
    }
    if (this.context.state === 'running') return;
    const fromUserGesture = options?.fromUserGesture === true;
    // Always invoke context.resume() freshly inside a live user gesture stack so
    // an older non-gesture hanging resume() Promise can never deadlock iOS Safari.
    if (fromUserGesture || !this.resumeInFlight) {
      const pending = Promise.resolve(this.context.resume()).finally(() => {
        if (this.resumeInFlight === pending) this.resumeInFlight = null;
      });
      this.resumeInFlight = pending;
    }
    const activeResume = this.resumeInFlight;
    try {
      if (fromUserGesture) {
        await activeResume;
      } else {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            activeResume,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => {
                if (this.resumeInFlight === activeResume) this.resumeInFlight = null;
                reject(Object.assign(new Error('浏览器阻止了语音自动播放，请点击页面后重试'), { code: VOICE_AUTOPLAY_BLOCKED_CODE }));
              }, NON_GESTURE_RESUME_TIMEOUT_MS);
            }),
          ]);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      }
    } catch (err) {
      if ((err as { code?: string })?.code === VOICE_AUTOPLAY_BLOCKED_CODE) throw err;
      const name = (err as { name?: string })?.name;
      if (name === 'NotAllowedError' || this.currentState() !== 'running') {
        throw Object.assign(new Error('浏览器阻止了语音自动播放，请点击页面后重试'), { code: VOICE_AUTOPLAY_BLOCKED_CODE });
      }
      throw err;
    }
    const resumedState = this.currentState();
    if (resumedState !== 'running') {
      throw Object.assign(new Error('浏览器阻止了语音自动播放，请点击页面后重试'), { code: VOICE_AUTOPLAY_BLOCKED_CODE });
    }
  }

  private currentState(): AudioContextState {
    return this.context.state;
  }

  private scheduleSamples(samples: Float32Array): void {
    if (this.nextStartTime - this.context.currentTime > 90) throw new Error('语音播放缓冲已满');
    const buffer = this.context.createBuffer(1, samples.length, this.sourceSampleRate);
    buffer.copyToChannel(samples, 0);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    // Keep a small lead just like the official browser demo so network-sized
    // PCM chunks form one continuous output stream without overlapping.
    const startAt = this.nextStartTime > this.context.currentTime
      ? this.nextStartTime
      : this.context.currentTime + 0.04;
    this.nextStartTime = startAt + buffer.duration;
    if (!this.sources.size) this.playbackStartedAt = startAt;
    this.sources.add(source);
    source.addEventListener('ended', () => {
      source.disconnect();
      this.sources.delete(source);
      if (!this.sources.size) {
        this.playbackStartedAt = Infinity;
        this.emitPlaybackState(false);
      }
    }, { once: true });
    source.start(startAt);
    if (this.currentState() === 'running') this.emitPlaybackState(true);
  }

  private pushBlockedSamples(epoch: number, samples: Float32Array): { epoch: number; samples: Float32Array; enqueuedAt: number; overflowError?: Error } | null {
    if (epoch !== this.playbackEpoch || this.currentState() === 'closed') return null;
    if (this.blockedQueue.length >= MAX_BLOCKED_AUDIO_CHUNKS) {
      this.blockedQueue.shift();
    }
    const entry = { epoch, samples, enqueuedAt: Date.now() };
    this.blockedQueue.push(entry);
    return entry;
  }

  private drainBlockedQueue(): void {
    if (!this.blockedQueue.length || this.currentState() !== 'running') return;
    const items = this.blockedQueue;
    this.blockedQueue = [];
    const now = Date.now();
    for (const item of items) {
      if (item.epoch !== this.playbackEpoch || this.currentState() !== 'running') break;
      if (now - item.enqueuedAt > 15_000) continue;
      try {
        this.scheduleSamples(item.samples);
      } catch (err) {
        item.overflowError = err instanceof Error ? err : new Error(String(err));
      }
    }
  }

  /** 当外部 statechange/健康检查成功将 AudioContext 恢复至 running 时，立即排空此前暂存的音频帧，防止静默与跨轮错播。 */
  flushBlockedIfRunning(): boolean {
    if (this.currentState() !== 'running') return false;
    this.drainBlockedQueue();
    return true;
  }

  async enqueue(pcm16Base64: string): Promise<void> {
    const epoch = this.playbackEpoch;
    const samples = decodePcm16Base64(pcm16Base64);
    if (!samples.length || this.context.state === 'closed') {
      return;
    }
    // Provider synthesis can arrive faster than playback. Keep a bounded queue
    // large enough for a normal spoken result, including a slower voice setting.
    if (this.nextStartTime - this.context.currentTime > 90) throw new Error('语音播放缓冲已满');
    if (this.currentState() !== 'running') {
      // 先严格按到达序同步入队，再触发单飞 resume()，避免多帧并发等待恢复时乱序调度。
      const entry = this.pushBlockedSamples(epoch, samples);
      await this.ensureRunning();
      if (epoch !== this.playbackEpoch || this.currentState() === 'closed') return;
      this.drainBlockedQueue();
      if (entry?.overflowError) throw entry.overflowError;
      return;
    }
    if (epoch !== this.playbackEpoch || this.currentState() === 'closed') return;
    this.drainBlockedQueue();
    this.scheduleSamples(samples);
  }

  stop(): void {
    this.playbackEpoch += 1;
    this.blockedQueue = [];
    this.sources.forEach(source => {
      try {
        source.stop();
      } catch {
        // The source may have ended between iteration and stop().
      }
      source.disconnect();
    });
    this.sources.clear();
    this.nextStartTime = this.context.currentTime;
    this.playbackStartedAt = Infinity;
    this.emitPlaybackState(false);
  }

  async close(): Promise<void> {
    this.stop();
    this.playbackListener = null;
    this.analyser.disconnect();
    if (this.context.state !== 'closed') {
      await this.context.close();
    }
  }
}
