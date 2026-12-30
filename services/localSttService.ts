import { STT_CORRECTION_RULES } from '../data/sttCustomTerms';

type LocalSttStatus = 'idle' | 'preparing' | 'recording' | 'stopping' | 'error';

type LocalSttCallbacks = {
  onPartial: (text: string) => void;
  onFinal: (text: string) => void;
  onStatus?: (status: LocalSttStatus, detail?: string) => void;
};

type ActiveLocalSttSession = {
  sessionId: string;
  callbacks: LocalSttCallbacks;
  audioContext: AudioContext;
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  processor: ScriptProcessorNode;
  inputSampleRate: number;
  pendingSamples: Float32Array[];
  pendingLength: number;
  pushQueue: Promise<void>;
  stopped: boolean;
  cancelled: boolean;
  hadError: boolean;
  lastText: string;
};

const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SECONDS = 0.48;
const CHUNK_SAMPLE_COUNT = Math.floor(TARGET_SAMPLE_RATE * CHUNK_SECONDS);

const normalizeSpaces = (text: string) => text
  .replace(/\s+/g, ' ')
  .replace(/\s+([，。！？；：、])/g, '$1')
  .trim();

export const applySttCorrections = (text: string) => {
  let next = normalizeSpaces(text);
  for (const rule of STT_CORRECTION_RULES) {
    next = next.replace(new RegExp(rule.pattern, 'gi'), rule.replacement);
  }
  return next;
};

const concatFloat32 = (chunks: Float32Array[], totalLength: number) => {
  const out = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

const downsampleTo16k = (input: Float32Array, inputSampleRate: number) => {
  if (inputSampleRate === TARGET_SAMPLE_RATE) return input.slice();
  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j += 1) {
      sum += input[j];
      count += 1;
    }
    output[i] = count > 0 ? sum / count : input[start] || 0;
  }
  return output;
};

class LocalSttService {
  private active: ActiveLocalSttSession | null = null;
  private stopping: ActiveLocalSttSession | null = null;
  private epoch = 0;

  get isRecording() {
    return Boolean(this.active && !this.active.stopped);
  }

  async start(callbacks: LocalSttCallbacks) {
    const epoch = ++this.epoch;
    if (this.stopping) {
      this.stopping.stopped = true;
      this.stopping.cancelled = true;
      const staleStoppingId = this.stopping.sessionId;
      this.stopping = null;
      await window.bambookLocalSTT?.stop(staleStoppingId).catch(() => undefined);
      if (epoch !== this.epoch) return;
    }
    if (this.active) {
      const old = this.active;
      this.active = null;
      old.stopped = true;
      old.cancelled = true;
      old.processor.onaudioprocess = null;
      old.pendingSamples = [];
      old.pendingLength = 0;
      try {
        old.processor.disconnect();
        old.source.disconnect();
      } catch {
        // Audio nodes may already be disconnected.
      }
      old.stream.getTracks().forEach(track => track.stop());
      await old.audioContext.close().catch(() => undefined);
      await window.bambookLocalSTT?.stop(old.sessionId).catch(() => undefined);
      if (epoch !== this.epoch) return;
    }
    if (!window.bambookLocalSTT) {
      callbacks.onStatus?.('error', '当前环境不支持本地语音识别');
      throw new Error('Local STT bridge is not available');
    }

    callbacks.onStatus?.('preparing', '准备本地语音识别');
    const prepared = await window.bambookLocalSTT.prepare();
    if (epoch !== this.epoch) return;
    if (!prepared.ok) {
      callbacks.onStatus?.('error', prepared.error || '本地 STT 初始化失败');
      throw new Error(prepared.error || 'Local STT prepare failed');
    }

    const started = await window.bambookLocalSTT.start();
    if (epoch !== this.epoch) {
      if (started.ok && started.sessionId) {
        await window.bambookLocalSTT?.stop(started.sessionId).catch(() => undefined);
      }
      return;
    }
    if (!started.ok || !started.sessionId) {
      callbacks.onStatus?.('error', started.error || '本地 STT 会话启动失败');
      throw new Error(started.error || 'Local STT session failed');
    }

    let stream: MediaStream | null = null;
    let audioContext: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let processor: ScriptProcessorNode | null = null;
    const cleanupAttempt = async () => {
      try { processor?.disconnect(); } catch { /* best effort cleanup */ }
      try { source?.disconnect(); } catch { /* best effort cleanup */ }
      try { stream?.getTracks().forEach(track => { try { track.stop(); } catch { /* best effort cleanup */ } }); } catch { /* best effort cleanup */ }
      try { await audioContext?.close(); } catch { /* best effort cleanup */ }
      try { await window.bambookLocalSTT?.stop(started.sessionId); } catch { /* best effort cleanup */ }
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (epoch !== this.epoch) {
        await cleanupAttempt();
        return;
      }
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      audioContext = new AudioContextClass();
      source = audioContext.createMediaStreamSource(stream);
      processor = audioContext.createScriptProcessor(4096, 1, 1);
      if (epoch !== this.epoch) {
        await cleanupAttempt();
        return;
      }
    } catch (error: any) {
      await cleanupAttempt();
      if (epoch !== this.epoch) return;
      callbacks.onStatus?.('error', error?.message || '麦克风或音频上下文初始化失败');
      throw error;
    }

    const session: ActiveLocalSttSession = {
      sessionId: started.sessionId,
      callbacks,
      audioContext,
      stream,
      source,
      processor,
      inputSampleRate: audioContext.sampleRate,
      pendingSamples: [],
      pendingLength: 0,
      pushQueue: Promise.resolve(),
      stopped: false,
      cancelled: false,
      hadError: false,
      lastText: '',
    };

    const pushChunk = (chunk: Float32Array) => {
      session.pushQueue = session.pushQueue
        .then(async () => {
          if (session.cancelled || session.stopped || !window.bambookLocalSTT) return;
          const pcmBuffer = new Uint8Array(
            chunk.buffer,
            chunk.byteOffset,
            chunk.byteLength,
          ).slice().buffer;
          const result = await window.bambookLocalSTT.pushPcm(
            session.sessionId,
            pcmBuffer,
            TARGET_SAMPLE_RATE,
          );
          if (session.cancelled || session.stopped) return;
          if (!result.ok) throw new Error(result.error || '本地 STT 识别失败');
          const corrected = applySttCorrections(result.text || '');
          if (corrected && corrected !== session.lastText) {
            session.lastText = corrected;
            callbacks.onPartial(corrected);
          }
        })
        .catch((error) => {
          if (session.cancelled) return;
          session.hadError = true;
          callbacks.onStatus?.('error', error?.message || '本地 STT 识别失败');
        });
    };

    const drainPending = () => {
      while (session.pendingLength >= CHUNK_SAMPLE_COUNT) {
        const merged = concatFloat32(session.pendingSamples, session.pendingLength);
        const chunk = merged.slice(0, CHUNK_SAMPLE_COUNT);
        const rest = merged.slice(CHUNK_SAMPLE_COUNT);
        session.pendingSamples = rest.length ? [rest] : [];
        session.pendingLength = rest.length;
        pushChunk(chunk);
      }
    };

    processor.onaudioprocess = (event) => {
      if (session.stopped) return;
      const input = event.inputBuffer.getChannelData(0);
      const downsampled = downsampleTo16k(input, session.inputSampleRate);
      session.pendingSamples.push(downsampled);
      session.pendingLength += downsampled.length;
      drainPending();
    };

    source.connect(processor);
    processor.connect(audioContext.destination);
    this.active = session;
    callbacks.onStatus?.('recording', '正在听写');
  }

  async stop(callbacks?: Partial<LocalSttCallbacks>) {
    this.epoch += 1;
    return this.stopActive(callbacks);
  }

  private async stopActive(callbacks?: Partial<LocalSttCallbacks>) {
    const session = this.active;
    if (!session) return '';
    const stopEpoch = this.epoch;
    this.active = null;
    this.stopping = session;
    session.stopped = true;
    if (!session.hadError) callbacks?.onStatus?.('stopping', '正在收尾');

    session.processor.onaudioprocess = null;
    try {
      session.processor.disconnect();
      session.source.disconnect();
    } catch {
      // Audio nodes can already be disconnected during page teardown.
    }
    session.stream.getTracks().forEach(track => track.stop());

    let finalResult: { ok?: boolean; text?: string; error?: string } | undefined;
    try {
      try {
        const rest = concatFloat32(session.pendingSamples, session.pendingLength);
        session.pendingSamples = [];
        session.pendingLength = 0;
        if (rest.length && window.bambookLocalSTT) {
          session.pushQueue = session.pushQueue
            .then(async () => {
              if (session.cancelled || this.epoch !== stopEpoch) return;
              const result = await window.bambookLocalSTT?.pushPcm(
                session.sessionId,
                rest.buffer.slice(rest.byteOffset, rest.byteOffset + rest.byteLength),
                TARGET_SAMPLE_RATE,
              );
              if (result && !result.ok) throw new Error(result.error || '本地 STT 识别失败');
            })
            .catch((error) => {
              if (session.cancelled || this.epoch !== stopEpoch) return;
              session.hadError = true;
              callbacks?.onStatus?.('error', error?.message || '本地 STT 识别失败');
            });
        }

        await session.pushQueue;
      } finally {
        try {
          if (!session.cancelled && this.epoch === stopEpoch) {
            finalResult = await window.bambookLocalSTT?.finish(session.sessionId);
          }
        } finally {
          await session.audioContext.close().catch(() => undefined);
        }
      }
      if (session.cancelled || this.epoch !== stopEpoch) return '';
      if (finalResult && finalResult.ok === false && !session.hadError) {
        session.hadError = true;
        callbacks?.onStatus?.('error', finalResult.error || '本地 STT 识别失败');
        return '';
      }
      const finalText = applySttCorrections(finalResult?.text || session.lastText || '');
      if (!session.hadError) {
        callbacks?.onFinal?.(finalText);
        callbacks?.onStatus?.('idle');
      }
      return finalText;
    } finally {
      if (this.stopping === session) this.stopping = null;
    }
  }

  async cancel() {
    this.epoch += 1;
    const stopping = this.stopping;
    if (stopping) {
      stopping.stopped = true;
      stopping.cancelled = true;
      this.stopping = null;
      await window.bambookLocalSTT?.stop(stopping.sessionId).catch(() => undefined);
    }
    const session = this.active;
    if (!session) return;
    this.active = null;
    session.stopped = true;
    session.cancelled = true;
    session.processor.onaudioprocess = null;
    session.pendingSamples = [];
    session.pendingLength = 0;
    try {
      session.processor.disconnect();
      session.source.disconnect();
    } catch {
      // Best effort shutdown.
    }
    session.stream.getTracks().forEach(track => track.stop());
    await session.audioContext.close().catch(() => undefined);
    await window.bambookLocalSTT?.stop(session.sessionId).catch(() => undefined);
  }
}

export const localSttService = new LocalSttService();
