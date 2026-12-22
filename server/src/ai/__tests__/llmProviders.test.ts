/**
 * 批次 2a「LLM 网关备用 provider 配置化」测试
 *
 * 覆盖：
 *   A. resolveLlmProviderChain 链解析（主 provider / 备用启用与跳过 / 空链）
 *   B. createLlmCompleter 失败转移（主 500 → 备用成功 / 全链失败语义化 / AbortError 不转移）
 *   C. 同 provider 内流式失败降级非流式
 */
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolveLlmProviderChain, createLlmCompleter, testLlmProvider, resetLlmProviderCircuitBreakers, LLM_CIRCUIT_COOLDOWN_MS, LLM_INVALID_RESPONSE_REPLY } from '../llmProviders';

// 隔离本机开发目录 server/private/ai-subscriptions，避免本地平台模型配置污染纯单测断言
process.env.BAMBOOK_AI_SUBSCRIPTION_DIR = path.join(os.tmpdir(), 'bambook-llm-providers-test-empty');

const ENV_KEYS = [
  'ARK_API_KEY', 'VOLCENGINE_API_KEY', 'TENCENT_API_KEY', 'ZHIPU_API_KEY',
  'BAMBOOK_MODEL_BASE_URL', 'BAMBOOK_MODEL_NAME',
  'BAMBOOK_LLM_BACKUP_URL', 'BAMBOOK_LLM_BACKUP_KEY', 'BAMBOOK_LLM_BACKUP_MODEL',
  'BAMBOOK_LLM_BACKUP2_URL', 'BAMBOOK_LLM_BACKUP2_KEY', 'BAMBOOK_LLM_BACKUP2_MODEL',
];

const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  resetLlmProviderCircuitBreakers();
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.unstubAllGlobals();
});

const BASE_INPUT = {
  systemPrompt: 'sys',
  messages: [{ role: 'user' as const, content: 'hi' }],
  signal: new AbortController().signal,
};

function okCompletion(text: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
}

describe('A. resolveLlmProviderChain', () => {
  it('无任何 key → 空链', () => {
    expect(resolveLlmProviderChain()).toEqual([]);
  });

  it('仅主 key → 单 provider 链，id=primary', () => {
    process.env.ARK_API_KEY = 'k1';
    const chain = resolveLlmProviderChain();
    expect(chain).toHaveLength(1);
    expect(chain[0].id).toBe('primary');
    expect(chain[0].baseUrl).toBe('https://ark.cn-beijing.volces.com/api/coding/v3');
  });

  it('主 + backup + backup2 → 三级链按序', () => {
    process.env.ARK_API_KEY = 'k1';
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://b1/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'bk1';
    process.env.BAMBOOK_LLM_BACKUP_MODEL = 'm1';
    process.env.BAMBOOK_LLM_BACKUP2_URL = 'https://b2/v1';
    process.env.BAMBOOK_LLM_BACKUP2_KEY = 'bk2';
    const chain = resolveLlmProviderChain();
    expect(chain.map(p => p.id)).toEqual(['primary', 'backup', 'backup2']);
    expect(chain[1].model).toBe('m1');
    // backup2 未配 MODEL → 回落全局默认
    expect(chain[2].model).toBe('ark-code-latest');
  });

  it('备用缺 KEY → 跳过该备用', () => {
    process.env.ARK_API_KEY = 'k1';
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://b1/v1';
    const chain = resolveLlmProviderChain();
    expect(chain.map(p => p.id)).toEqual(['primary']);
  });

  it('无主 key 但配置备用 → 备用链可用', () => {
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://b1/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'bk1';
    const chain = resolveLlmProviderChain();
    expect(chain.map(p => p.id)).toEqual(['backup']);
  });
});

describe('B. createLlmCompleter 失败转移', () => {
  it('空链 → 报未配置错误（中性文案，不含旧主机名）', async () => {
    const complete = createLlmCompleter();
    await expect(complete(BASE_INPUT)).rejects.toThrow(/^Model API key is not configured$/);
  });

  it('主 provider 500 → 备用 provider 成功返回', async () => {
    process.env.ARK_API_KEY = 'k1';
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://b1/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'bk1';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"primary down"}}', { status: 500 }))
      .mockResolvedValueOnce(okCompletion('from-backup'));
    vi.stubGlobal('fetch', fetchMock);

    const complete = createLlmCompleter();
    const result = await complete(BASE_INPUT);
    expect(result).toBe('from-backup');
    // 第一次打主 baseUrl，第二次打备用 baseUrl
    expect(String(fetchMock.mock.calls[0][0])).toContain('ark.cn-beijing.volces.com');
    expect(String(fetchMock.mock.calls[1][0])).toContain('https://b1/v1');
  });

  it('全链失败 → LLM_ALL_PROVIDERS_FAILED 含逐 provider 摘要', async () => {
    process.env.ARK_API_KEY = 'k1';
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://b1/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'bk1';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      .mockResolvedValueOnce(new Response('boom', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const complete = createLlmCompleter();
    await expect(complete(BASE_INPUT)).rejects.toThrow(/LLM_ALL_PROVIDERS_FAILED.*primary.*backup/s);
  });

  it('AbortError 不转移，直接抛出', async () => {
    process.env.ARK_API_KEY = 'k1';
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://b1/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'bk1';
    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const fetchMock = vi.fn().mockRejectedValue(abortErr);
    vi.stubGlobal('fetch', fetchMock);

    const complete = createLlmCompleter();
    await expect(complete(BASE_INPUT)).rejects.toBe(abortErr);
    // 只调用过一次（主 provider），未尝试备用
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('C. 流式降级', () => {
  it('流式失败（500）→ 同 provider 降级非流式成功', async () => {
    process.env.ARK_API_KEY = 'k1';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('stream down', { status: 500 }))
      .mockResolvedValueOnce(okCompletion('non-stream-ok'));
    vi.stubGlobal('fetch', fetchMock);

    const complete = createLlmCompleter();
    const onDelta = vi.fn();
    const result = await complete({ ...BASE_INPUT, onDelta });
    expect(result).toBe('non-stream-ok');
    // 两次都打主 provider（无备用可转移）
    expect(String(fetchMock.mock.calls[0][0])).toContain('ark.cn-beijing.volces.com');
    expect(String(fetchMock.mock.calls[1][0])).toContain('ark.cn-beijing.volces.com');
  });

  it('流式成功 → 直接返回流式聚合文本', async () => {
    process.env.ARK_API_KEY = 'k1';
    const sseBody = [
      'data: {"choices":[{"delta":{"content":"你"}}]}',
      'data: {"choices":[{"delta":{"content":"好"}}]}',
      'data: [DONE]',
    ].join('\n');
    const streamRes = new Response(sseBody, { status: 200 });
    const fetchMock = vi.fn().mockResolvedValueOnce(streamRes);
    vi.stubGlobal('fetch', fetchMock);

    const complete = createLlmCompleter();
    const onDelta = vi.fn();
    const result = await complete({ ...BASE_INPUT, onDelta });
    expect(result).toBe('你好');
    expect(onDelta).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

it('sends task images as multimodal Chat Completions content', async () => {
  process.env.ARK_API_KEY = 'test-key';
  const fetchMock = vi.fn().mockResolvedValueOnce(okCompletion('result'));
  vi.stubGlobal('fetch', fetchMock);
  const imageUrl = 'data:image/jpeg;base64,AA==';
  await expect(createLlmCompleter()({...BASE_INPUT,images:[{name:'swatch.jpg',url:imageUrl}]})).resolves.toBe('result');
  const body = JSON.parse(fetchMock.mock.calls[0][1].body);
  expect(body.messages.at(-1)).toEqual({role:'user',content:[
    {type:'text',text:'swatch.jpg'}, {type:'image_url',image_url:{url:imageUrl}},
  ]});
});


describe('Ark Kimi K3.1 Chat Completions', () => {
  const variants = [
    { name: 'standard API', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'kimi-k3-1-pro-261024' },
    { name: 'Agent Plan', baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3', model: 'kimi-k3.1-pro' },
  ];

  it.each(variants)('uses the provider-required temperature in the $name connection test', async ({ baseUrl, model }) => {
    const fetchMock = vi.fn().mockResolvedValueOnce(okCompletion('OK'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(testLlmProvider({ id: 'probe', baseUrl, model, apiKey: 'test-key' }, BASE_INPUT.signal)).resolves.toBe('OK');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ model, temperature: 1, stream: false });
  });

  it.each(variants)('preserves the required temperature through $name streaming fallback', async ({ baseUrl, model }) => {
    process.env.ARK_API_KEY = 'test-key';
    process.env.BAMBOOK_MODEL_BASE_URL = baseUrl;
    process.env.BAMBOOK_MODEL_NAME = model;
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(okCompletion('OK'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(createLlmCompleter()({ ...BASE_INPUT, temperature: 0.1, onDelta: vi.fn() })).resolves.toBe('OK');
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body))).toMatchObject([
      { model, temperature: 1, stream: true },
      { model, temperature: 1, stream: false },
    ]);
  });

  it('retains the caller temperature for a different Ark model', async () => {
    process.env.ARK_API_KEY = 'test-key';
    process.env.BAMBOOK_MODEL_BASE_URL = variants[0].baseUrl;
    process.env.BAMBOOK_MODEL_NAME = 'test-other-model';
    const fetchMock = vi.fn().mockResolvedValueOnce(okCompletion('OK'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(createLlmCompleter()({ ...BASE_INPUT, temperature: 0.1 })).resolves.toBe('OK');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).temperature).toBe(0.1);
  });
});

describe('Agent model provider deadline', () => {
  function configure() {
    process.env.ARK_API_KEY = 'test-primary';
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'test-backup';
    const waitForAbort = (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const signal = init.signal!;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const fetchMock = vi.fn().mockImplementationOnce(waitForAbort).mockResolvedValueOnce(okCompletion('fallback reply'));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('tries the backup in the same turn when the primary exceeds 45 seconds', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = configure();
      const beforeFallback = vi.fn(async () => {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
      const answer = createLlmCompleter({ platformProfile: 'agent-task' })({ ...BASE_INPUT, beforeFallback });
      await vi.advanceTimersByTimeAsync(44_999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(beforeFallback).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(answer).resolves.toBe('fallback reply');
      expect(beforeFallback).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
      expect(String(fetchMock.mock.calls[1][0])).toBe('https://backup.example/v1/chat/completions');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not start a fallback after the parent task is cancelled', async () => {
    const fetchMock = configure(), stop = new AbortController();
    const answer = createLlmCompleter({ platformProfile: 'agent-task' })({ ...BASE_INPUT, signal: stop.signal });
    stop.abort();
    await expect(answer).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

it('tries the backup immediately when the primary cannot produce a valid Agent plan', async () => {
  process.env.ARK_API_KEY = 'test-primary';
  process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
  process.env.BAMBOOK_LLM_BACKUP_KEY = 'test-backup';
  const validReply = '{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded"}}';
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(okCompletion('not a plan'))
    .mockResolvedValueOnce(okCompletion(validReply));
  vi.stubGlobal('fetch', fetchMock);
  const validateResponse = (reply: string) => { JSON.parse(reply); };

  await expect(createLlmCompleter({ platformProfile: 'agent-task', validateResponse })(BASE_INPUT)).resolves.toBe(validReply);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(String(fetchMock.mock.calls[1][0])).toBe('https://backup.example/v1/chat/completions');
});

it('preserves an invalid-plan error when every provider fails', async () => {
  process.env.ARK_API_KEY = 'test-primary';
  const fetchMock = vi.fn().mockResolvedValueOnce(okCompletion('not a plan'));
  vi.stubGlobal('fetch', fetchMock);

  const validateResponse = () => { throw new Error('MODEL_PLAN_INVALID'); };
  await expect(createLlmCompleter({ platformProfile: 'agent-task', validateResponse })(BASE_INPUT)).rejects.toThrow('MODEL_PLAN_INVALID');
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('tries DeepSeek after a 25-second Kimi image wait and requests JSON on both Ark calls', async () => {
  vi.useFakeTimers();
  try {
    const fetchMock = vi.fn().mockImplementationOnce((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    })).mockResolvedValueOnce(okCompletion('{"result":"read"}'));
    vi.stubGlobal('fetch', fetchMock);
    const chain = () => ['kimi-k3.1-pro', 'deepseek-v4.1-flash'].map(model => ({
      kind: 'api' as const,
      provider: { id: model, name: model, baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3', model,
        apiKey: 'test-plan-key', enabled: true, createdAt: '', updatedAt: '' },
    }));
    const answer = createLlmCompleter({ platformProfile: 'agent-task', platformProviders: { chain } })({
      ...BASE_INPUT, jsonMode: true, images: [{ name: 'swatch.jpg', url: 'data:image/jpeg;base64,AA==' }],
    });
    await vi.advanceTimersByTimeAsync(24_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(answer).resolves.toBe('{"result":"read"}');
    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(bodies).toMatchObject([
      { model: 'kimi-k3.1-pro', temperature: 1, response_format: { type: 'json_object' } },
      { model: 'deepseek-v4.1-flash', response_format: { type: 'json_object' } },
    ]);
    expect(bodies[1].messages).toEqual(bodies[0].messages);
  } finally {
    vi.useRealTimers();
  }
});

describe('D. 流式超时降级、jsonMode 透传与熔断保护', () => {
  it('enforces the 45s agent-task deadline even when onDelta is supplied, and falls back to backup before any delta is emitted', async () => {
    vi.useFakeTimers();
    try {
      process.env.ARK_API_KEY = 'test-primary';
      process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
      process.env.BAMBOOK_LLM_BACKUP_KEY = 'test-backup';
      const sseOk = new Response('data: {"choices":[{"delta":{"content":"backup-stream"}}]}\ndata: [DONE]\n', { status: 200 });
      const waitForAbort = (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
      const fetchMock = vi.fn().mockImplementationOnce(waitForAbort).mockResolvedValueOnce(sseOk);
      vi.stubGlobal('fetch', fetchMock);

      const deltas: string[] = [];
      const answer = createLlmCompleter({
        platformProfile: 'agent-task',
        streamFirstByteTimeoutMs: 60_000,
      })({ ...BASE_INPUT, onDelta: c => deltas.push(c) });
      await vi.advanceTimersByTimeAsync(44_999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(answer).resolves.toBe('backup-stream');
      expect(deltas).toEqual(['backup-stream']);
      expect(String(fetchMock.mock.calls[1][0])).toBe('https://backup.example/v1/chat/completions');
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards jsonMode response_format on verified Ark Agent Plan streaming calls', async () => {
    const sseOk = new Response('data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"}}]}\ndata: [DONE]\n', { status: 200 });
    const fetchMock = vi.fn().mockResolvedValueOnce(sseOk);
    vi.stubGlobal('fetch', fetchMock);
    const chain = () => [{
      kind: 'api' as const,
      provider: {
        id: 'kimi', name: 'kimi', baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
        model: 'kimi-k3.1-pro', apiKey: 'plan-key', enabled: true, createdAt: '', updatedAt: '',
      },
    }];
    const reply = await createLlmCompleter({ platformProfile: 'agent-task', platformProviders: { chain } })({
      ...BASE_INPUT, jsonMode: true, onDelta: vi.fn(),
    });
    expect(reply).toBe('{"ok":true}');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      stream: true,
      response_format: { type: 'json_object' },
    });
  });

  it('does not fallback after partial streaming chunks were emitted to onDelta (prevents output splicing)', async () => {
    vi.useFakeTimers();
    try {
      process.env.ARK_API_KEY = 'test-primary';
      process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
      process.env.BAMBOOK_LLM_BACKUP_KEY = 'test-backup';
      const encoder = new TextEncoder();
      const hangingStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"半截"}}]}\n'));
          // never closes — triggers idle timeout
        },
      });
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response(hangingStream, { status: 200 }))
        .mockResolvedValueOnce(okCompletion('should-not-be-called'));
      vi.stubGlobal('fetch', fetchMock);

      const deltas: string[] = [];
      const pending = createLlmCompleter({ streamFirstByteTimeoutMs: 5_000, streamIdleTimeoutMs: 1_000 })({
        ...BASE_INPUT, onDelta: c => deltas.push(c),
      });
      const rejection = expect(pending).rejects.toThrow(/STREAM_IDLE_TIMEOUT/);
      await vi.advanceTimersByTimeAsync(1_050);
      await rejection;
      expect(deltas).toEqual(['半截']);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens circuit breaker for 60s after 3 consecutive 5xx/auth/timeout failures and recovers after cooldown', async () => {
    vi.useFakeTimers();
    try {
      process.env.ARK_API_KEY = 'test-primary';
      process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
      process.env.BAMBOOK_LLM_BACKUP_KEY = 'test-backup';
      const fetchMock = vi.fn(async (url: string) => {
        if (String(url).includes('ark.cn-beijing')) return new Response('down', { status: 503 });
        return okCompletion('from-backup');
      });
      vi.stubGlobal('fetch', fetchMock);
      const complete = createLlmCompleter();

      // 3 consecutive failures on primary → trips breaker
      for (let i = 0; i < 3; i++) {
        await expect(complete(BASE_INPUT)).resolves.toBe('from-backup');
      }
      const callsBeforeOpen = fetchMock.mock.calls.filter(([u]) => String(u).includes('ark.cn-beijing')).length;
      expect(callsBeforeOpen).toBe(3);

      // 4th call during cooldown skips primary completely
      await expect(complete(BASE_INPUT)).resolves.toBe('from-backup');
      expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('ark.cn-beijing')).length).toBe(3);

      // After 60s cooldown, primary is probed again and resets circuit on success
      await vi.advanceTimersByTimeAsync(LLM_CIRCUIT_COOLDOWN_MS + 1);
      fetchMock.mockImplementationOnce(async () => okCompletion('primary-recovered'));
      await expect(complete(BASE_INPUT)).resolves.toBe('primary-recovered');
      expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('ark.cn-beijing')).length).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Ark DeepSeek v4.1 Flash disableThinking', () => {
  const PLAN_URL = 'https://ark.cn-beijing.volces.com/api/plan/v3';
  const FLASH_MODEL = 'deepseek-v4.1-flash';

  it('sends thinking disabled for Ark Agent Plan deepseek-v4.1-flash in both non-stream and stream calls when disableThinking is true', async () => {
    process.env.ARK_API_KEY = 'test-key';
    process.env.BAMBOOK_MODEL_BASE_URL = PLAN_URL;
    process.env.BAMBOOK_MODEL_NAME = FLASH_MODEL;
    const sseBody = [
      'data: {"choices":[{"delta":{"content":"OK"}}]}',
      'data: [DONE]',
    ].join('\n');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okCompletion('OK'))
      .mockResolvedValueOnce(new Response(sseBody, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const complete = createLlmCompleter();
    await expect(complete({ ...BASE_INPUT, disableThinking: true })).resolves.toBe('OK');
    await expect(complete({ ...BASE_INPUT, disableThinking: true, onDelta: vi.fn() })).resolves.toBe('OK');

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      model: FLASH_MODEL,
      stream: false,
      thinking: { type: 'disabled' },
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      model: FLASH_MODEL,
      stream: true,
      thinking: { type: 'disabled' },
    });
  });

  it('omits thinking parameter when disableThinking is unset or false, or for non-DeepSeek/Doubao models or non-Ark endpoints', async () => {
    process.env.ARK_API_KEY = 'test-key';
    process.env.BAMBOOK_MODEL_BASE_URL = PLAN_URL;
    process.env.BAMBOOK_MODEL_NAME = FLASH_MODEL;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(okCompletion('default'))
      .mockResolvedValueOnce(okCompletion('explicit-false'))
      .mockResolvedValueOnce(okCompletion('other-model'))
      .mockResolvedValueOnce(okCompletion('other-url'));
    vi.stubGlobal('fetch', fetchMock);

    const complete = createLlmCompleter();
    await complete(BASE_INPUT);
    await complete({ ...BASE_INPUT, disableThinking: false });

    process.env.BAMBOOK_MODEL_NAME = 'kimi-k3.1-pro';
    await createLlmCompleter()({ ...BASE_INPUT, disableThinking: true });

    process.env.BAMBOOK_MODEL_BASE_URL = 'https://api.example.com/v1';
    process.env.BAMBOOK_MODEL_NAME = FLASH_MODEL;
    await createLlmCompleter()({ ...BASE_INPUT, disableThinking: true });

    for (const [, init] of fetchMock.mock.calls) {
      expect(JSON.parse(init.body)).not.toHaveProperty('thinking');
    }
  });

  it('broadens disableThinking across Ark endpoints for DeepSeek/Doubao models, passes maxTokens, and caches thinking fallback on 400/422', async () => {
    process.env.ARK_API_KEY = 'test-key';
    process.env.BAMBOOK_MODEL_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
    process.env.BAMBOOK_MODEL_NAME = 'doubao-seed-1-6-250615';
    const sseOk = () => new Response('data: {"choices":[{"delta":{"content":"OK-STREAM"}}]}\ndata: [DONE]\n', { status: 200 });
    const fetchMock = vi.fn()
      // 1) Non-stream Ark /api/v3 Doubao with maxTokens + disableThinking -> rejects thinking (400) -> retries without thinking
      .mockResolvedValueOnce(new Response('{"error":{"message":"InvalidParameter: thinking is not supported"}}', { status: 400 }))
      .mockResolvedValueOnce(okCompletion('recovered'))
      // 2) Subsequent call on same (baseUrl, model) remembers unsupported thinking and omits it on first try
      .mockResolvedValueOnce(sseOk());
    vi.stubGlobal('fetch', fetchMock);

    const beforeFallback = vi.fn(async () => {});
    const complete = createLlmCompleter();
    await expect(complete({ ...BASE_INPUT, disableThinking: true, maxTokens: 512, beforeFallback })).resolves.toBe('recovered');
    expect(beforeFallback).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      model: 'doubao-seed-1-6-250615',
      max_tokens: 512,
      thinking: { type: 'disabled' },
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).not.toHaveProperty('thinking');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ max_tokens: 512 });

    // Cached: next call omits thinking immediately without wasting a 400 round-trip
    await expect(complete({ ...BASE_INPUT, disableThinking: true, maxTokens: 256, onDelta: vi.fn() })).resolves.toBe('OK-STREAM');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).not.toHaveProperty('thinking');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toMatchObject({ max_tokens: 256, stream: true });
  });
});

describe('E. 流式快切与全链熔断半开自愈', () => {
  it('fails over immediately to backup on stream 429/401/first-byte timeout without wasting a non-stream retry on the same provider', async () => {
    process.env.ARK_API_KEY = 'primary-key';
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'backup-key';

    const sseOk = () => new Response('data: {"choices":[{"delta":{"content":"fast-backup"}}]}\ndata: [DONE]\n', { status: 200 });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(sseOk());
    vi.stubGlobal('fetch', fetchMock);

    const deltas: string[] = [];
    const reply = await createLlmCompleter()({ ...BASE_INPUT, onDelta: c => deltas.push(c) });
    expect(reply).toBe('fast-backup');
    expect(deltas).toEqual(['fast-backup']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain('ark.cn-beijing.volces.com');
    expect(String(fetchMock.mock.calls[1][0])).toBe('https://backup.example/v1/chat/completions');
  });

  it('probes the earliest-expiring provider half-open when every provider circuit is open instead of hard-failing for 60s', async () => {
    vi.useFakeTimers();
    try {
      process.env.ARK_API_KEY = 'only-primary';
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response('down', { status: 503 }))
        .mockResolvedValueOnce(new Response('down', { status: 503 }))
        .mockResolvedValueOnce(new Response('down', { status: 503 }))
        .mockResolvedValueOnce(okCompletion('half-open-recovered'));
      vi.stubGlobal('fetch', fetchMock);

      const complete = createLlmCompleter();
      for (let i = 0; i < 3; i++) {
        await expect(complete(BASE_INPUT)).rejects.toThrow(/LLM_ALL_PROVIDERS_FAILED/);
      }
      // All configured providers are now open, so the next call half-open probes the earliest one and recovers immediately
      await expect(complete(BASE_INPUT)).resolves.toBe('half-open-recovered');
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('F. 可撤回流 onAttemptReset 故障转移、防拼接污染与 assistant-chat 单次限时', () => {
  function sseResponse(chunks: string[]): Response {
    const body = [...chunks.map(c => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}`), 'data: [DONE]\n'].join('\n');
    return new Response(body, { status: 200 });
  }

  it('calls onAttemptReset and fails over to healthy backup after primary emits "{" then drops mid-stream (error & idle timeout)', async () => {
    vi.useFakeTimers();
    try {
      process.env.ARK_API_KEY = 'primary-secret-key';
      process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
      process.env.BAMBOOK_LLM_BACKUP_KEY = 'backup-secret-key';
      const encoder = new TextEncoder();

      // Case 1: Mid-stream network disconnect after emitting "{"
      const brokenStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{"}}]}\n'));
        },
        pull(controller) {
          controller.error(Object.assign(new Error('socket hang up'), { cause: { code: 'ECONNRESET' } }));
        },
      });
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response(brokenStream, { status: 200 }))
        .mockResolvedValueOnce(sseResponse(['{"ok":', '"from-backup"}']));
      vi.stubGlobal('fetch', fetchMock);

      let preview = '';
      const onAttemptReset = vi.fn(() => { preview = ''; });
      const reply1 = await createLlmCompleter({ platformProfile: 'agent-task' })({
        ...BASE_INPUT,
        onDelta: chunk => { preview += chunk; },
        onAttemptReset,
      });
      expect(reply1).toBe('{"ok":"from-backup"}');
      expect(preview).toBe('{"ok":"from-backup"}');
      expect(onAttemptReset).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1][0])).toBe('https://backup.example/v1/chat/completions');

      // Case 2: Stream idle timeout after emitting "{"
      const hangingAfterBrace = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{"}}]}\n'));
        },
      });
      const fetchMock2 = vi.fn()
        .mockResolvedValueOnce(new Response(hangingAfterBrace, { status: 200 }))
        .mockResolvedValueOnce(sseResponse(['{"ok":"after-idle"}']));
      vi.stubGlobal('fetch', fetchMock2);

      let preview2 = '';
      const onAttemptReset2 = vi.fn(() => { preview2 = ''; });
      const pending2 = createLlmCompleter({
        platformProfile: 'agent-task',
        streamFirstByteTimeoutMs: 5_000,
        streamIdleTimeoutMs: 1_000,
      })({
        ...BASE_INPUT,
        onDelta: chunk => { preview2 += chunk; },
        onAttemptReset: onAttemptReset2,
      });
      await vi.advanceTimersByTimeAsync(1_050);
      await expect(pending2).resolves.toBe('{"ok":"after-idle"}');
      expect(preview2).toBe('{"ok":"after-idle"}');
      expect(onAttemptReset2).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('calls onAttemptReset and fails over when primary emits "{" then hits agent-task per-attempt deadline', async () => {
    vi.useFakeTimers();
    try {
      process.env.ARK_API_KEY = 'primary-secret-key';
      process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
      process.env.BAMBOOK_LLM_BACKUP_KEY = 'backup-secret-key';
      const encoder = new TextEncoder();
      const slowAfterBrace = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"{"}}]}\n'));
        },
      });
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response(slowAfterBrace, { status: 200 }))
        .mockResolvedValueOnce(sseResponse(['{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"备用接管"}}']));
      vi.stubGlobal('fetch', fetchMock);

      let preview = '';
      const onAttemptReset = vi.fn(() => { preview = ''; });
      const pending = createLlmCompleter({
        platformProfile: 'agent-task',
        streamFirstByteTimeoutMs: 60_000,
        streamIdleTimeoutMs: 60_000,
      })({
        ...BASE_INPUT,
        onDelta: chunk => { preview += chunk; },
        onAttemptReset,
      });

      await vi.advanceTimersByTimeAsync(44_999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(preview).toBe('{');
      expect(onAttemptReset).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toContain('备用接管');
      expect(onAttemptReset).toHaveBeenCalledTimes(1);
      expect(preview).toBe('{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"备用接管"}}');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rolls back and fails over on validateResponse failure when onAttemptReset is supplied, but blocks silent splicing when omitted', async () => {
    process.env.ARK_API_KEY = 'primary-secret-key';
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'backup-secret-key';

    const validateJson = (reply: string) => {
      try { JSON.parse(reply); } catch { throw new Error('MODEL_PLAN_INVALID'); }
    };

    // 1) With onAttemptReset: truncated JSON fails validateResponse → reset + clean backup takeover
    const fetchWithReset = vi.fn()
      .mockResolvedValueOnce(sseResponse(['{"name":"bambook_task","arguments":{"action":"finish","result":"脏半截']))
      .mockResolvedValueOnce(sseResponse(['{"name":"bambook_task","arguments":{"action":"finish","result":"干净完整"}}']));
    vi.stubGlobal('fetch', fetchWithReset);

    let buf = '';
    const onAttemptReset = vi.fn(() => { buf = ''; });
    const okReply = await createLlmCompleter({ platformProfile: 'agent-task', validateResponse: validateJson })({
      ...BASE_INPUT,
      onDelta: c => { buf += c; },
      onAttemptReset,
    });
    expect(okReply).toBe('{"name":"bambook_task","arguments":{"action":"finish","result":"干净完整"}}');
    expect(buf).toBe(okReply);
    expect(onAttemptReset).toHaveBeenCalledTimes(1);
    expect(fetchWithReset).toHaveBeenCalledTimes(2);

    // 2) Without onAttemptReset: emittedDelta === true + validateResponse failure MUST NOT failover or splice backup output
    const fetchWithoutReset = vi.fn()
      .mockResolvedValueOnce(sseResponse(['已吐出的半截正文']))
      .mockResolvedValueOnce(sseResponse(['绝不应被拼接的备用正文']));
    vi.stubGlobal('fetch', fetchWithoutReset);

    const emitted: string[] = [];
    let caught: any;
    try {
      await createLlmCompleter({ platformProfile: 'assistant-chat', validateResponse: validateJson })({
        ...BASE_INPUT,
        onDelta: c => emitted.push(c),
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught.message).toBe('MODEL_PLAN_INVALID');
    expect(caught[LLM_INVALID_RESPONSE_REPLY]).toBe('已吐出的半截正文');
    expect(emitted).toEqual(['已吐出的半截正文']);
    expect(fetchWithoutReset).toHaveBeenCalledTimes(1);
  });

  it('enforces per-provider attempt deadline for assistant-chat before irreversible delta, and disarms it once delta starts flowing', async () => {
    vi.useFakeTimers();
    try {
      process.env.ARK_API_KEY = 'primary-secret-key';
      process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
      process.env.BAMBOOK_LLM_BACKUP_KEY = 'backup-secret-key';

      const waitForAbort = (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });

      // 1) Hanging primary (no irreversible delta emitted) switches to backup within 25s default cap
      const fetchHang = vi.fn()
        .mockImplementationOnce(waitForAbort)
        .mockResolvedValueOnce(sseResponse(['备用通道秒级接管']));
      vi.stubGlobal('fetch', fetchHang);

      const deltas1: string[] = [];
      const pending1 = createLlmCompleter({
        platformProfile: 'assistant-chat',
        streamFirstByteTimeoutMs: 30_000,
      })({ ...BASE_INPUT, onDelta: c => deltas1.push(c) });

      await vi.advanceTimersByTimeAsync(24_999);
      expect(fetchHang).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending1).resolves.toBe('备用通道秒级接管');
      expect(deltas1).toEqual(['备用通道秒级接管']);
      expect(fetchHang).toHaveBeenCalledTimes(2);
      expect(String(fetchHang.mock.calls[1][0])).toBe('https://backup.example/v1/chat/completions');

      // 2) With explicit 45s deadlineAt, primary gets fair budget split (22.5s) leaving 22.5s for backup
      resetLlmProviderCircuitBreakers();
      const fetchBudget = vi.fn()
        .mockImplementationOnce(waitForAbort)
        .mockResolvedValueOnce(sseResponse(['预算分摊切备用成功']));
      vi.stubGlobal('fetch', fetchBudget);

      const pending2 = createLlmCompleter({ platformProfile: 'assistant-chat', streamFirstByteTimeoutMs: 30_000 })({
        ...BASE_INPUT,
        deadlineAt: Date.now() + 45_000,
        onDelta: vi.fn(),
      });
      await vi.advanceTimersByTimeAsync(22_499);
      expect(fetchBudget).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending2).resolves.toBe('预算分摊切备用成功');
      expect(fetchBudget).toHaveBeenCalledTimes(2);

      // 3) Once primary emits an irreversible delta, attempt deadline is disarmed so healthy 30s stream completes cleanly
      resetLlmProviderCircuitBreakers();
      const encoder = new TextEncoder();
      const steadyLongStream = new ReadableStream<Uint8Array>({
        start(controller) {
          setTimeout(() => {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"首段"}}]}\n'));
          }, 1_000);
          setTimeout(() => {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"中段"}}]}\n'));
          }, 15_000);
          setTimeout(() => {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"尾段"}}]}\ndata: [DONE]\n'));
            controller.close();
          }, 29_000);
        },
      });
      const fetchSteady = vi.fn()
        .mockResolvedValueOnce(new Response(steadyLongStream, { status: 200 }))
        .mockResolvedValueOnce(sseResponse(['不应调用备用']));
      vi.stubGlobal('fetch', fetchSteady);

      const deltas3: string[] = [];
      const pending3 = createLlmCompleter({ platformProfile: 'assistant-chat' })({
        ...BASE_INPUT,
        deadlineAt: Date.now() + 45_000,
        onDelta: c => deltas3.push(c),
      });
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(pending3).resolves.toBe('首段中段尾段');
      expect(deltas3).toEqual(['首段', '中段', '尾段']);
      expect(fetchSteady).toHaveBeenCalledTimes(1);

      // 4) With only 1 healthy provider (no backup configured), assistant-chat must NOT shorten the 45s total deadline
      resetLlmProviderCircuitBreakers();
      delete process.env.BAMBOOK_LLM_BACKUP_URL;
      delete process.env.BAMBOOK_LLM_BACKUP_KEY;
      const fetchSingle = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
        const t = setTimeout(() => resolve(okCompletion('单通道35秒成功')), 35_000);
        init?.signal?.addEventListener('abort', () => { clearTimeout(t); reject(init.signal!.reason); }, { once: true });
      }));
      vi.stubGlobal('fetch', fetchSingle);

      const pending4 = createLlmCompleter({ platformProfile: 'assistant-chat' })({
        ...BASE_INPUT,
        deadlineAt: Date.now() + 45_000,
      });
      await vi.advanceTimersByTimeAsync(35_000);
      await expect(pending4).resolves.toBe('单通道35秒成功');
      expect(fetchSingle).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('G. 上游模型与网络错误中文映射防泄露', () => {
  const provider = { id: 'probe', baseUrl: 'https://api.example.test/v1', model: 'demo-model', apiKey: 'sk-test-secret' };

  it('maps 401/403/429/500 upstream English JSON errors into clean Chinese without raw details', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"Incorrect API key provided: sk-test-secret"}}', { status: 401 }))
      .mockResolvedValueOnce(new Response('{"error":{"message":"Rate limit exceeded for org"}}', { status: 429 }))
      .mockResolvedValueOnce(new Response('{"error":{"message":"Internal upstream traceback"}}', { status: 500 })));

    await expect(testLlmProvider(provider, BASE_INPUT.signal)).rejects.toThrow('模型服务认证失败，请检查密钥配置');
    await expect(testLlmProvider(provider, BASE_INPUT.signal)).rejects.toThrow('模型服务请求频率受限或额度不足，请稍后重试');
    await expect(testLlmProvider(provider, BASE_INPUT.signal)).rejects.toThrow('模型服务暂时不可用，请稍后重试');
  });

  it('maps ECONNREFUSED, ENOTFOUND, and ETIMEDOUT to clean Chinese messages without raw codes', async () => {
    const connRefused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const notFound = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    const timedOut = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT' } });
    vi.stubGlobal('fetch', vi.fn()
      .mockRejectedValueOnce(connRefused)
      .mockRejectedValueOnce(notFound)
      .mockRejectedValueOnce(timedOut));

    await expect(testLlmProvider(provider, BASE_INPUT.signal)).rejects.toThrow('无法连接到模型服务，请检查服务地址与网络设置');
    await expect(testLlmProvider(provider, BASE_INPUT.signal)).rejects.toThrow('无法解析接口域名，请检查接口地址是否正确');
    await expect(testLlmProvider(provider, BASE_INPUT.signal)).rejects.toThrow('连接模型服务超时，请检查网络或服务地址');
  });
});

describe('H. 响应体上限、超时信号、json_object 重试鉴权与熔断容量', () => {
  it('enforces bounded body reads in non-stream (>2 MiB) and streaming (>1 MiB) responses and cancels reader', async () => {
    process.env.ARK_API_KEY = 'k-limit';
    let nonStreamCanceled = false;
    const hugeNonStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"choices":[{"message":{"content":"' + 'x'.repeat(2 * 1024 * 1024 + 64) + '"}}]}'));
      },
      cancel() { nonStreamCanceled = true; },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(hugeNonStream, { status: 200 })));
    await expect(createLlmCompleter()(BASE_INPUT)).rejects.toThrow('模型服务返回内容过大');
    expect(nonStreamCanceled).toBe(true);

    let streamCanceled = false;
    const hugeSse = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: ' + 'y'.repeat(1024 * 1024 + 64)));
      },
      cancel() { streamCanceled = true; },
    });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(hugeSse, { status: 200 }))
      .mockResolvedValueOnce(okCompletion('fallback-after-oversize-stream')));
    await expect(createLlmCompleter()({ ...BASE_INPUT, onDelta: vi.fn() })).resolves.toBe('fallback-after-oversize-stream');
    expect(streamCanceled).toBe(true);
  });

  it('passes an AbortSignal timeout on non-stream calls and cancels delayed streaming response bodies after abort', async () => {
    process.env.ARK_API_KEY = 'k-timeout';
    const nonStreamFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return okCompletion('ok');
    });
    vi.stubGlobal('fetch', nonStreamFetch);
    await expect(createLlmCompleter()(BASE_INPUT)).resolves.toBe('ok');

    let resolveLate!: (res: Response) => void;
    let lateCanceled = false;
    const lateBody = new ReadableStream<Uint8Array>({
      start() {},
      cancel() { lateCanceled = true; },
    });
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { resolveLate = resolve; })));
    const pending = createLlmCompleter()({ ...BASE_INPUT, signal: controller.signal, onDelta: vi.fn() });
    await Promise.resolve();
    controller.abort(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    resolveLate(new Response(lateBody, { status: 200 }));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(lateCanceled).toBe(true);
  });

  it('invokes beforeFallback before retrying without json_object on 400/422 responses', async () => {
    process.env.ARK_API_KEY = 'k-json-retry';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"response_format unsupported"}}', { status: 400 }))
      .mockResolvedValueOnce(okCompletion('{"ok":true}'));
    vi.stubGlobal('fetch', fetchMock);
    const beforeFallback = vi.fn(async () => {});
    const reply = await createLlmCompleter()({ ...BASE_INPUT, jsonMode: true, beforeFallback });
    expect(reply).toBe('{"ok":true}');
    expect(beforeFallback).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('W74-Fix-B: never exposes raw 400/422 upstream bodies on ProviderHttpError while preserving json_object retry classification', async () => {
    const { inspect } = await import('node:util');
    const sentinel = 'UPSTREAM_400_SECRET_SENTINEL';
    const provider = { id: 'probe', baseUrl: 'https://api.example.test/v1', model: 'demo-model', apiKey: 'sk-test-secret' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: `InvalidParameter.Model ${sentinel}` } }), { status: 400 })));
    let directErr: unknown;
    try {
      await testLlmProvider(provider, BASE_INPUT.signal);
    } catch (err) {
      directErr = err;
    }
    expect(directErr).toBeInstanceOf(Error);
    expect(JSON.stringify(directErr)).not.toContain(sentinel);
    expect(inspect(directErr, { showHidden: true, depth: 5 })).not.toContain(sentinel);
    expect(Object.keys(directErr as object)).not.toContain('rawDetail');
    expect(Object.getOwnPropertyNames(directErr as object)).not.toContain('rawDetail');
    expect((directErr as any).retryableWithoutJsonObject).toBe(false);

    // InvalidParameter.Model must NOT trigger a retry without json_object
    process.env.ARK_API_KEY = 'k-no-raw-detail';
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: `InvalidParameter.Model ${sentinel}` } }), { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);
    let wrappedErr: unknown;
    try {
      await createLlmCompleter()({ ...BASE_INPUT, jsonMode: true });
    } catch (err) {
      wrappedErr = err;
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((wrappedErr as Error)?.message)).not.toContain(sentinel);
  });

  it('bounds providerCircuits growth across many distinct failing provider keys', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    const complete = createLlmCompleter();
    for (let i = 0; i < 220; i++) {
      process.env.BAMBOOK_MODEL_NAME = `model-${i}`;
      process.env.ARK_API_KEY = `key-${i}`;
      await expect(complete(BASE_INPUT)).rejects.toThrow('LLM_ALL_PROVIDERS_FAILED');
    }
    // Recent key continues to operate normally after eviction kicks in.
    process.env.BAMBOOK_MODEL_NAME = 'model-final';
    process.env.ARK_API_KEY = 'key-final';
    await expect(complete(BASE_INPUT)).rejects.toThrow('LLM_ALL_PROVIDERS_FAILED');
  });
});

describe('I. W118 链尾限时、流式 5xx/断连快切与受限非流式降级', () => {
  const sseOk = (text: string) =>
    new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\ndata: [DONE]\n`, { status: 200 });

  it('bounds the tail provider node by deadlineAt instead of hanging indefinitely', async () => {
    vi.useFakeTimers();
    try {
      process.env.ARK_API_KEY = 'only-primary';
      const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }));
      vi.stubGlobal('fetch', fetchMock);

      const pending = createLlmCompleter({ platformProfile: 'assistant-chat' })({
        ...BASE_INPUT,
        deadlineAt: Date.now() + 5_000,
      });
      const rejection = expect(pending).rejects.toThrow(/PROVIDER_ATTEMPT_TIMEOUT/);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await rejection;
      expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails over immediately to backup on stream 500/503 and network disconnects without retrying non-stream on the failing node', async () => {
    process.env.ARK_API_KEY = 'primary-key';
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'backup-key';

    const cases: Array<() => Promise<Response>> = [
      async () => new Response('server error', { status: 500 }),
      async () => new Response('unavailable', { status: 503 }),
      async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); },
      async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(Object.assign(new Error('socket hang up'), { cause: { code: 'ECONNRESET' } }));
        },
      }), { status: 200 }),
    ];

    for (const primaryBehavior of cases) {
      resetLlmProviderCircuitBreakers();
      const fetchMock = vi.fn()
        .mockImplementationOnce(primaryBehavior)
        .mockResolvedValueOnce(sseOk('backup-stream-ok'));
      vi.stubGlobal('fetch', fetchMock);

      const reply = await createLlmCompleter({ platformProfile: 'assistant-chat' })({
        ...BASE_INPUT,
        deadlineAt: Date.now() + 45_000,
        onDelta: vi.fn(),
      });
      expect(reply).toBe('backup-stream-ok');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[0][0])).toContain('ark.cn-beijing.volces.com');
      expect(String(fetchMock.mock.calls[1][0])).toBe('https://backup.example/v1/chat/completions');
    }
  });

  it('allows bounded non-stream fallback on stream-unsupported statuses (405/501), skips fallback when budget is insufficient, and caps single-node 500 fallback at 20s', async () => {
    vi.useFakeTimers();
    try {
      process.env.ARK_API_KEY = 'primary-key';
      process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
      process.env.BAMBOOK_LLM_BACKUP_KEY = 'backup-key';

      // 1) 405 & 501 with sufficient budget fall back to non-stream on the same node
      for (const status of [405, 501]) {
        resetLlmProviderCircuitBreakers();
        const fetchMock = vi.fn()
          .mockResolvedValueOnce(new Response('method not allowed', { status }))
          .mockResolvedValueOnce(okCompletion(`non-stream-${status}-ok`));
        vi.stubGlobal('fetch', fetchMock);

        const reply = await createLlmCompleter({ platformProfile: 'assistant-chat' })({
          ...BASE_INPUT,
          deadlineAt: Date.now() + 45_000,
          onDelta: vi.fn(),
        });
        expect(reply).toBe(`non-stream-${status}-ok`);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(String(fetchMock.mock.calls[0][0])).toContain('ark.cn-beijing.volces.com');
        expect(String(fetchMock.mock.calls[1][0])).toContain('ark.cn-beijing.volces.com');
        expect(JSON.parse(fetchMock.mock.calls[1][1].body).stream).toBe(false);
      }

      // 2) 405 with insufficient remaining budget (< 1.5s) skips non-stream retry and fails over directly
      resetLlmProviderCircuitBreakers();
      const fetchLowBudget = vi.fn()
        .mockResolvedValueOnce(new Response('method not allowed', { status: 405 }))
        .mockResolvedValueOnce(sseOk('backup-low-budget'));
      vi.stubGlobal('fetch', fetchLowBudget);

      const lowBudgetReply = await createLlmCompleter({ platformProfile: 'assistant-chat' })({
        ...BASE_INPUT,
        deadlineAt: Date.now() + 1_000,
        onDelta: vi.fn(),
      });
      expect(lowBudgetReply).toBe('backup-low-budget');
      expect(fetchLowBudget).toHaveBeenCalledTimes(2);
      expect(String(fetchLowBudget.mock.calls[1][0])).toBe('https://backup.example/v1/chat/completions');

      // 3) Single-node 500 fallback is capped at 20s instead of waiting 60s
      resetLlmProviderCircuitBreakers();
      delete process.env.BAMBOOK_LLM_BACKUP_URL;
      delete process.env.BAMBOOK_LLM_BACKUP_KEY;
      const fetchCap = vi.fn()
        .mockResolvedValueOnce(new Response('stream down', { status: 500 }))
        .mockImplementationOnce((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        }));
      vi.stubGlobal('fetch', fetchCap);

      const pendingCap = createLlmCompleter({ platformProfile: 'assistant-chat' })({
        ...BASE_INPUT,
        deadlineAt: Date.now() + 45_000,
        onDelta: vi.fn(),
      });
      const capRejection = expect(pendingCap).rejects.toThrow(/LLM_ALL_PROVIDERS_FAILED/);
      await vi.advanceTimersByTimeAsync(19_999);
      expect(fetchCap).toHaveBeenCalledTimes(2);
      expect(fetchCap.mock.calls[1][1].signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await capRejection;
      expect(fetchCap.mock.calls[1][1].signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('W118 R2: skips fetch and circuit-breaker trips when deadlineAt is already expired, handles external abort without ETIMEDOUT, and blocks non-stream fallback on partial deltas or 502/504/422/404/terminated/oversized with backup', async () => {
    process.env.ARK_API_KEY = 'primary-key';

    // 1) Already-expired deadlineAt performs 0 fetches and does not trip the circuit breaker
    const fetchMockExpired = vi.fn().mockResolvedValue(okCompletion('recovered'));
    vi.stubGlobal('fetch', fetchMockExpired);
    const complete = createLlmCompleter({ platformProfile: 'assistant-chat' });
    for (let i = 0; i < 4; i++) {
      await expect(complete({ ...BASE_INPUT, deadlineAt: Date.now() })).rejects.toThrow(/PROVIDER_ATTEMPT_TIMEOUT/);
    }
    expect(fetchMockExpired).toHaveBeenCalledTimes(0);
    // Next healthy call still hits primary immediately (circuit was NOT opened)
    await expect(complete({ ...BASE_INPUT, deadlineAt: Date.now() + 10_000 })).resolves.toBe('recovered');
    expect(fetchMockExpired).toHaveBeenCalledTimes(1);

    // 2) Partial delta followed by mid-stream disconnect (without onAttemptReset) throws directly with no fallback
    resetLlmProviderCircuitBreakers();
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'backup-key';
    const encoder = new TextEncoder();
    const partialBroken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"半段"}}]}\n'));
      },
      pull(controller) {
        controller.error(new TypeError('terminated'));
      },
    });
    const fetchPartial = vi.fn()
      .mockResolvedValueOnce(new Response(partialBroken, { status: 200 }))
      .mockResolvedValueOnce(okCompletion('must-not-run'));
    vi.stubGlobal('fetch', fetchPartial);
    const deltas: string[] = [];
    await expect(createLlmCompleter({ platformProfile: 'assistant-chat' })({
      ...BASE_INPUT,
      deadlineAt: Date.now() + 30_000,
      onDelta: c => deltas.push(c),
    })).rejects.toThrow();
    expect(deltas).toEqual(['半段']);
    expect(fetchPartial).toHaveBeenCalledTimes(1);

    // 3) External signal abort during sendNonStream is not misclassified as ETIMEDOUT
    resetLlmProviderCircuitBreakers();
    const stop = new AbortController();
    const abortReason = Object.assign(new Error('user cancelled'), { name: 'AbortError' });
    const fetchAbort = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(init.signal?.reason), { once: true });
    }));
    vi.stubGlobal('fetch', fetchAbort);
    const abortPending = createLlmCompleter({ platformProfile: 'assistant-chat' })({
      ...BASE_INPUT,
      signal: stop.signal,
      deadlineAt: Date.now() + 30_000,
    });
    await Promise.resolve();
    stop.abort(abortReason);
    await expect(abortPending).rejects.toBe(abortReason);

    // 4) 502 / 504 / 422 / 404 / no-cause TypeError('terminated') / oversized SSE with backup all failover directly (2 calls, not 3)
    const directFailoverCases: Array<() => Promise<Response>> = [
      async () => new Response('bad gateway', { status: 502 }),
      async () => new Response('gateway timeout', { status: 504 }),
      async () => new Response('{"error":{"message":"invalid payload"}}', { status: 422 }),
      async () => new Response('not found', { status: 404 }),
      async () => { throw new TypeError('terminated'); },
      async () => new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: ' + 'z'.repeat(1024 * 1024 + 64)));
        },
      }), { status: 200 }),
    ];
    for (const primaryFn of directFailoverCases) {
      resetLlmProviderCircuitBreakers();
      const fetchDirect = vi.fn()
        .mockImplementationOnce(primaryFn)
        .mockResolvedValueOnce(sseOk('backup-direct'));
      vi.stubGlobal('fetch', fetchDirect);
      const reply = await createLlmCompleter({ platformProfile: 'assistant-chat' })({
        ...BASE_INPUT,
        deadlineAt: Date.now() + 30_000,
        onDelta: vi.fn(),
      });
      expect(reply).toBe('backup-direct');
      expect(fetchDirect).toHaveBeenCalledTimes(2);
      expect(String(fetchDirect.mock.calls[1][0])).toBe('https://backup.example/v1/chat/completions');
    }

    // 5) 400 with explicit stream-unsupported hint still falls back to non-stream cleanly without leaking raw body
    resetLlmProviderCircuitBreakers();
    const fetchStreamUnsup = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"stream is not supported for this model"}}', { status: 400 }))
      .mockResolvedValueOnce(okCompletion('non-stream-after-400-unsupported'));
    vi.stubGlobal('fetch', fetchStreamUnsup);
    const unsupReply = await createLlmCompleter({ platformProfile: 'assistant-chat' })({
      ...BASE_INPUT,
      deadlineAt: Date.now() + 30_000,
      onDelta: vi.fn(),
    });
    expect(unsupReply).toBe('non-stream-after-400-unsupported');
    expect(fetchStreamUnsup).toHaveBeenCalledTimes(2);
    expect(String(fetchStreamUnsup.mock.calls[1][0])).toContain('ark.cn-beijing.volces.com');
  });

  it('tightens default first-byte stream timeout to 15_000ms when backup exists and keeps 30_000ms for last provider', async () => {
    vi.useFakeTimers();
    try {
      process.env.ARK_API_KEY = 'primary-key';
      process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
      process.env.BAMBOOK_LLM_BACKUP_KEY = 'backup-key';

      const hangUntilAbort = (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          }, { once: true });
        });
      const sseOk = (text: string) =>
        new Response(`data: {"choices":[{"delta":{"content":"${text}"}}]}\ndata: [DONE]\n`, { status: 200 });

      // 1) With backup available, congested primary times out at 15_000ms and switches to backup
      const fetchWithBackup = vi.fn()
        .mockImplementationOnce(hangUntilAbort)
        .mockResolvedValueOnce(sseOk('fast-15s-backup'));
      vi.stubGlobal('fetch', fetchWithBackup);
      const pending = createLlmCompleter()({ ...BASE_INPUT, onDelta: vi.fn() });
      await vi.advanceTimersByTimeAsync(14_999);
      expect(fetchWithBackup).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toBe('fast-15s-backup');
      expect(fetchWithBackup).toHaveBeenCalledTimes(2);

      // 2) Without backup, sole provider waits the full 30_000ms before timing out
      delete process.env.BAMBOOK_LLM_BACKUP_URL;
      delete process.env.BAMBOOK_LLM_BACKUP_KEY;
      resetLlmProviderCircuitBreakers();
      const fetchSolo = vi.fn().mockImplementationOnce(hangUntilAbort);
      vi.stubGlobal('fetch', fetchSolo);
      const soloPending = createLlmCompleter()({ ...BASE_INPUT, onDelta: vi.fn() });
      const soloCatch = soloPending.catch(err => err);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(fetchSolo).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      const err = await soloCatch;
      expect(String(err?.message ?? err)).toContain('STREAM_FIRST_BYTE_TIMEOUT');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['summary', 'quote-review'] as const)(
    'W4-B P0-4: splits deadlineAt fairly across primary and backup for %s profile instead of letting a hung primary burn the whole deadline',
    async (profile) => {
      vi.useFakeTimers();
      try {
        process.env.ARK_API_KEY = 'primary-key';
        process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.example/v1';
        process.env.BAMBOOK_LLM_BACKUP_KEY = 'backup-key';

        const hangUntilAbort = (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(init.signal?.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
            }, { once: true });
          });

        const fetchMock = vi.fn()
          .mockImplementationOnce(hangUntilAbort)
          .mockResolvedValueOnce(okCompletion(`{"ok":"${profile}"}`));
        vi.stubGlobal('fetch', fetchMock);

        const deadlineAt = Date.now() + 20_000;
        const pending = createLlmCompleter({ platformProfile: profile })({
          ...BASE_INPUT,
          deadlineAt,
          jsonMode: true,
          disableThinking: true,
        });

        // 2 providers with 20_000ms remaining -> fair slice is floor(20_000 / 2) = 10_000ms (capped well before 20_000ms)
        await vi.advanceTimersByTimeAsync(9_999);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        await expect(pending).resolves.toBe(`{"ok":"${profile}"}`);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(String(fetchMock.mock.calls[1][0])).toBe('https://backup.example/v1/chat/completions');
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('W7-B1 P0-3: streams deltas via SSE with multimodal image content blocks preserved', async () => {
    process.env.ARK_API_KEY = 'primary-key';
    const encoder = new TextEncoder();
    const sseBody = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"看到色卡"}}]}\n\n'));
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"编号 A12"}}]}\n\n'));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(sseBody, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const deltas: string[] = [];
    const result = await createLlmCompleter()({
      ...BASE_INPUT,
      images: [{ name: 'swatch.png', url: 'data:image/png;base64,iVBORw0KGgo=' }],
      onDelta: chunk => deltas.push(chunk),
    });

    expect(result).toBe('看到色卡编号 A12');
    expect(deltas).toEqual(['看到色卡', '编号 A12']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const reqBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body ?? '{}'));
    expect(reqBody.stream).toBe(true);
    const lastMsg = reqBody.messages.at(-1);
    expect(lastMsg.role).toBe('user');
    expect(lastMsg.content).toEqual([
      { type: 'text', text: 'swatch.png' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
    ]);
  });

  it('W7-B1 P0-3: falls back to non-stream with image content blocks intact when multimodal stream fails before first delta', async () => {
    process.env.ARK_API_KEY = 'primary-key';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"streaming not supported"}}', { status: 400 }))
      .mockResolvedValueOnce(okCompletion('fallback-vision-ok'));
    vi.stubGlobal('fetch', fetchMock);

    const result = await createLlmCompleter()({
      ...BASE_INPUT,
      images: [{ name: 'po-scan.jpg', url: 'data:image/jpeg;base64,/9j/4AAQ' }],
      onDelta: vi.fn(),
    });

    expect(result).toBe('fallback-vision-ok');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const streamReq = JSON.parse(String(fetchMock.mock.calls[0][1]?.body ?? '{}'));
    const fallbackReq = JSON.parse(String(fetchMock.mock.calls[1][1]?.body ?? '{}'));
    expect(streamReq.stream).toBe(true);
    expect(fallbackReq.stream).toBe(false);
    expect(fallbackReq.messages.at(-1).content).toEqual([
      { type: 'text', text: 'po-scan.jpg' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/4AAQ' } },
    ]);
  });
});
