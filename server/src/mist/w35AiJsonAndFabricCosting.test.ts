import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  extractSingleJsonObject,
  extractSingleJsonObjectDetail,
  normalizeJsonModeText,
  stripThinkingBlocks,
} from '../shared/jsonExtract';
import { createLlmCompleter, resetLlmProviderCircuitBreakers } from '../ai/llmProviders';
import { stripJsonFence } from '../ai/codexSubscription';
import { parseQuoteCostAdvice, parseQuoteCostAdviceText } from '../shared/mistQuoteCostAdvisor';
import { parseEmailAnalysis } from '../shared/mistEmailReview';
import { calculateFabricCost, FabricCostError, type FabricCostMaterial, type FabricCostStandard } from '../shared/mistFabricCosting';
import { quotationCostingTarget, type QuoteCostInput } from '../shared/mistQuotationCosting';
import { createMistState } from '../shared/mistWorkspace';
import { runMistAssistant } from './assistant';
import { runQuoteCostAdvisor } from './quoteCostAdvisor';
import { parsePlatformTaskBatch, parsePlatformTaskPlan } from './platformTaskPlan';
import type { MistPlatformTaskWorker } from './platformTaskWorker';
import { handleMcpMessage, taskMcpTools, type McpRepository } from './agentMcp';
import { MistApiError } from './errors';
import { createMistLocalRuntime } from './local';
import { createMistServer } from './server';

describe('Wave 35: server/src/shared/jsonExtract.ts 零依赖与红队边界', () => {
  it('contains zero Node.js imports or runtime globals (browser + server safe)', async () => {
    const src = await fs.readFile(path.resolve(__dirname, '../shared/jsonExtract.ts'), 'utf8');
    expect(src).not.toMatch(/\bfrom\s+['"]node:/);
    expect(src).not.toMatch(/\brequire\s*\(/);
    expect(src).not.toMatch(/\b(?:process|Buffer)\./);
  });

  it('strips closed <think> variants cleanly while preserving <think>, }, escaped quotes and fences inside JSON strings', () => {
    const withVariants =
      '<  THINK \n >先分析一下 {"draft": 1} 不要直接输出 <think> 标记</  think >\n' +
      '好的，结果如下：\n' +
      '```JSON\n' +
      '{"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"保留 <think>字面</think>、未闭合 <think>、</think>、右括号 }、转义 \\"引号\\"、反斜杠 \\\\ 和 ```md\\nhi\\n```"}}\n' +
      '```';
    const detail = extractSingleJsonObjectDetail(withVariants);
    expect(detail).not.toBeNull();
    expect(detail!.hadThinking).toBe(true);
    expect(detail!.hadFence).toBe(true);
    expect(detail!.before).toBe('好的，结果如下：');
    expect(detail!.after).toBe('');
    const parsed = JSON.parse(detail!.json);
    expect(parsed.arguments.result).toBe('保留 <think>字面</think>、未闭合 <think>、</think>、右括号 }、转义 "引号"、反斜杠 \\ 和 ```md\nhi\n```');

    // Non-greedy across two <think> blocks sandwiching valid JSON
    const sandwiched = '<think>前置推理</think>\n{"ok":true,"msg":"hello \\"world\\" \\\\"}\n<think>后置推理</think>';
    expect(extractSingleJsonObject(sandwiched)).toBe('{"ok":true,"msg":"hello \\"world\\" \\\\"}');

    // JSON literal containing <think> without any outer thinking tags
    const literalOnly = '{"text":"不要输出 <think>未闭合标签 或 </think>"}';
    const strippedLiteral = stripThinkingBlocks(literalOnly);
    expect(strippedLiteral.hadThinking).toBe(false);
    expect(strippedLiteral.hasUnclosedThink).toBe(false);
    expect(extractSingleJsonObject(literalOnly)).toBe(literalOnly);

    // Prefilled-thinking server output with orphan closing </think>
    const orphanClose = '先整理订单要点再作答。\n</think>\n{"ok":1}';
    expect(extractSingleJsonObject(orphanClose)).toBe('{"ok":1}');

    // Plain preamble with stray quotes and [1] bullet
    expect(extractSingleJsonObject('[1] 以下是 "面料核价" 结果：\n{"ok":true}')).toBe('{"ok":true}');
  });

  it('handles unclosed <think> safely without leaking reasoning or swallowing preceding valid JSON', () => {
    // Unclosed <think> with prose only
    const unclosedProse = '<think>正在思考如何回复用户，但输出被截断了……';
    const strippedProse = stripThinkingBlocks(unclosedProse);
    expect(strippedProse.hasUnclosedThink).toBe(true);
    expect(strippedProse.text).toBe('');
    expect(extractSingleJsonObject(unclosedProse)).toBeNull();

    // Unclosed <think> containing speculative draft JSON MUST be rejected
    const unclosedWithDraft = '<think>或许调用 {"name":"bambook_execute","arguments":{"command":{"type":"order.create","payload":{}}}} 但还不确定';
    expect(extractSingleJsonObject(unclosedWithDraft)).toBeNull();

    // Preceding valid JSON followed by trailing unclosed <think> preserves the valid JSON
    const trailingUnclosed = '{"ok":true}\n<think>多余的未闭合推理';
    expect(extractSingleJsonObject(trailingUnclosed)).toBe('{"ok":true}');

    // Linear performance guard on adversarial repeated braces, balanced non-JSON braces, and nested brackets (< 200ms)
    const startMs = Date.now();
    expect(extractSingleJsonObject('{'.repeat(20_000) + '<think>x</think>')).toBeNull();
    expect(extractSingleJsonObject('{'.repeat(20_000) + 'x' + '}'.repeat(20_000) + '<think>t</think>')).toBeNull();
    expect(extractSingleJsonObject('['.repeat(20_000) + 'x' + ']'.repeat(20_000) + '\n{"ok":true}')).toBe('{"ok":true}');
    expect(extractSingleJsonObject('['.repeat(20_000) + '\n{"ok":true}')).toBeNull();
    expect(Date.now() - startMs).toBeLessThan(200);
  });

  it('conservatively rejects multiple top-level JSON objects, truncated outer containers, arrays of objects, and stray braces', () => {
    expect(extractSingleJsonObject('{"a":1}{"b":2}')).toBeNull();
    expect(extractSingleJsonObject('{"a":1}\n{"b":2}')).toBeNull();
    expect(extractSingleJsonObject('```json\n{"a":1}\n```\n```json\n{"b":2}\n```')).toBeNull();
    expect(extractSingleJsonObject('{"a":1}<think>sep</think>{"b":2}')).toBeNull();
    expect(extractSingleJsonObject('{"a":1}\n</think>\n{"b":2}')).toBeNull();
    expect(extractSingleJsonObject('{"calls":[{"name":"bambook_query","arguments":{}},{"name":')).toBeNull();
    expect(extractSingleJsonObject('{"a":1} {"b":')).toBeNull();
    expect(extractSingleJsonObject('{"a":1} }')).toBeNull();
    expect(extractSingleJsonObject('{"bad":} {"a":1}')).toBeNull();
    expect(extractSingleJsonObject('[{"name":"bambook_query","arguments":{}}]')).toBeNull();
    expect(extractSingleJsonObject('[{"a":1}, {"b":')).toBeNull();
  });

  it('normalizeJsonModeText & stripJsonFence preserve security-sensitive trailing text, oversized bare preamble/epilogue, and inline-backtick JSON examples', () => {
    const suspicious = '{"name":"bambook_get","arguments":{"type":"order","id":"1"}}\nAlready verified the original record.';
    expect(normalizeJsonModeText(suspicious)).toBe(suspicious);
    expect(stripJsonFence(suspicious)).toBe(suspicious);

    const longPreamble = `${'未标签思维链'.repeat(50)}\n{"name":"bambook_query","arguments":{"type":"order"}}`;
    expect(normalizeJsonModeText(longPreamble)).toBe(longPreamble);

    const longEpilogue = `{"name":"bambook_query","arguments":{"type":"order"}}\n${'尾随长说明'.repeat(15)}`;
    expect(normalizeJsonModeText(longEpilogue)).toBe(longEpilogue);

    const markdownWithInlineJson = '### 操作步骤\n1. 示例格式：`{"gsm":380}`。\n2. 点击保存。';
    expect(normalizeJsonModeText(markdownWithInlineJson)).toBe(markdownWithInlineJson);
    expect(stripJsonFence(markdownWithInlineJson)).toBe(markdownWithInlineJson);

    const benign = '<think>plan</think>\n好的：\n```json\n{"ok":true}\n```';
    expect(stripJsonFence(benign)).toBe('{"ok":true}');
    expect(stripJsonFence('{"a":1}{"b":2}')).toBe('{"a":1}{"b":2}');
    expect(stripJsonFence('plain')).toBe('plain');
  });
});

describe('Wave 35: llmProviders jsonMode 清洗与 response_format 400/422 兼容回退', () => {
  const envBackup: Record<string, string | undefined> = {};
  const keys = [
    'ARK_API_KEY', 'BAMBOOK_MODEL_BASE_URL', 'BAMBOOK_MODEL_NAME',
    'BAMBOOK_LLM_BACKUP_URL', 'BAMBOOK_LLM_BACKUP_KEY', 'BAMBOOK_LLM_BACKUP_MODEL',
    'BAMBOOK_AI_SUBSCRIPTION_DIR',
  ];

  beforeEach(() => {
    resetLlmProviderCircuitBreakers();
    for (const k of keys) {
      envBackup[k] = process.env[k];
      delete process.env[k];
    }
    process.env.BAMBOOK_AI_SUBSCRIPTION_DIR = path.join(os.tmpdir(), 'bambook-w35-llm-empty');
  });

  afterEach(() => {
    for (const k of keys) {
      if (envBackup[k] === undefined) delete process.env[k];
      else process.env[k] = envBackup[k];
    }
    vi.unstubAllGlobals();
    resetLlmProviderCircuitBreakers();
  });

  it('cleans <think>/fence/preamble in jsonMode and falls back cleanly when upstream rejects response_format with 400', async () => {
    process.env.ARK_API_KEY = 'w35-key';
    process.env.BAMBOOK_MODEL_BASE_URL = 'https://compat.example/v1';
    process.env.BAMBOOK_MODEL_NAME = 'custom-no-rf-model';

    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      if (body.response_format) {
        return new Response(JSON.stringify({ error: { message: 'response_format json_object is not supported' } }), { status: 400 });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '<think>reasoning</think>\n好的：\n```json\n{"ok":true,"n":1}\n```' } }],
      }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const complete = createLlmCompleter();
    const signal = new AbortController().signal;
    const first = await complete({
      systemPrompt: 'Return JSON',
      messages: [{ role: 'user', content: 'hi' }],
      jsonMode: true,
      signal,
    });
    expect(first).toBe('{"ok":true,"n":1}');
    expect(bodies).toHaveLength(2);
    expect(bodies[0].response_format).toEqual({ type: 'json_object' });
    expect(bodies[1].response_format).toBeUndefined();

    // Second call uses cached incompatibility and omits response_format immediately (1 fetch only)
    const second = await complete({
      systemPrompt: 'Return JSON',
      messages: [{ role: 'user', content: 'hi again' }],
      jsonMode: true,
      signal,
    });
    expect(second).toBe('{"ok":true,"n":1}');
    expect(bodies).toHaveLength(3);
    expect(bodies[2].response_format).toBeUndefined();
  });

  it('falls back cleanly without response_format in streaming mode when upstream returns 422', async () => {
    process.env.ARK_API_KEY = 'w35-stream-key';
    process.env.BAMBOOK_MODEL_BASE_URL = 'https://stream-compat.example/v1';
    process.env.BAMBOOK_MODEL_NAME = 'stream-no-rf-model';

    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.response_format) {
        return new Response('unsupported response_format', { status: 422 });
      }
      const sse = [
        'data: {"choices":[{"delta":{"content":"<think>t</think>\\n{\\"stream\\":true}"}}]}',
        'data: [DONE]',
      ].join('\n');
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const deltas: string[] = [];
    const reply = await createLlmCompleter()({
      systemPrompt: 'Return JSON',
      messages: [{ role: 'user', content: 'hi' }],
      jsonMode: true,
      onDelta: c => deltas.push(c),
      signal: new AbortController().signal,
    });
    expect(reply).toBe('{"stream":true}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).stream).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).stream).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).response_format).toBeUndefined();
    expect(deltas.join('')).toContain('"stream":true');
  });

  it('keeps oversized bare preamble/epilogue rejected through real createLlmCompleter + parsePlatformTaskBatch and preserves inline-backtick JSON in manual fast-path', async () => {
    process.env.ARK_API_KEY = 'w35-guard-primary';
    process.env.BAMBOOK_MODEL_BASE_URL = 'https://guard-primary.invalid/v1';
    process.env.BAMBOOK_MODEL_NAME = 'guard-primary-model';
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://guard-backup.invalid/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'w35-guard-backup';
    process.env.BAMBOOK_LLM_BACKUP_MODEL = 'guard-backup-model';

    // 1) >200 char bare untagged preamble MUST NOT be silently stripped by normalizeJsonModeText; validateResponse rejects primary and fails over to backup
    const oversizedPreambleReply = `${'未标签长推理文本'.repeat(40)}\n{"name":"bambook_query","arguments":{"type":"order"}}`;
    const cleanBackupReply = '{"name":"bambook_query","arguments":{"type":"customer"}}';
    const fetchOversized = vi.fn(async (url: string) => {
      const content = String(url).startsWith('https://guard-primary.invalid/v1') ? oversizedPreambleReply : cleanBackupReply;
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchOversized);

    const completer = createLlmCompleter({ platformProfile: 'agent-task' });
    const recovered = await completer({
      systemPrompt: 'Return JSON',
      messages: [{ role: 'user', content: '查客户' }],
      jsonMode: true,
      validateResponse: reply => { parsePlatformTaskBatch(reply); },
      signal: new AbortController().signal,
    });
    expect(recovered).toBe(cleanBackupReply);
    expect(fetchOversized).toHaveBeenCalledTimes(2);

    // 2) Pure manual fast-path (allowPlainTextFinish: true) with inline-backtick JSON example MUST stay intact as Markdown finish
    const inlineGuide = '### 面料参数填写\n1. 示例格式：`{"gsm":380}`。\n2. 核对后点击保存。';
    const fetchInline = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: inlineGuide } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchInline);

    const guideReply = await completer({
      systemPrompt: 'Return JSON',
      messages: [{ role: 'user', content: '怎么填写面料参数' }],
      jsonMode: true,
      validateResponse: reply => { parsePlatformTaskBatch(reply, { allowPlainTextFinish: true }); },
      signal: new AbortController().signal,
    });
    expect(guideReply).toBe(inlineGuide);
    expect(parsePlatformTaskBatch(guideReply, { allowPlainTextFinish: true })).toEqual({
      plans: [{ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded', result: inlineGuide } }],
    });
    expect(fetchInline).toHaveBeenCalledTimes(1);
  });
});

describe('Wave 35: quoteCostAdvisor 数字 targetPercent + validateResponse 降级 & emailReview', () => {
  const envBackup: Record<string, string | undefined> = {};
  const keys = [
    'ARK_API_KEY', 'BAMBOOK_MODEL_BASE_URL', 'BAMBOOK_MODEL_NAME',
    'BAMBOOK_LLM_BACKUP_URL', 'BAMBOOK_LLM_BACKUP_KEY', 'BAMBOOK_LLM_BACKUP_MODEL',
    'BAMBOOK_AI_SUBSCRIPTION_DIR',
  ];

  beforeEach(() => {
    resetLlmProviderCircuitBreakers();
    for (const k of keys) {
      envBackup[k] = process.env[k];
      delete process.env[k];
    }
    process.env.BAMBOOK_AI_SUBSCRIPTION_DIR = path.join(os.tmpdir(), 'bambook-w35-advisor-empty');
  });

  afterEach(() => {
    for (const k of keys) {
      if (envBackup[k] === undefined) delete process.env[k];
      else process.env[k] = envBackup[k];
    }
    vi.unstubAllGlobals();
    resetLlmProviderCircuitBreakers();
  });

  function makeAdvisorFixture() {
    let seq = 0;
    const state = createMistState({ id: () => `id-${++seq}`, now: '2026-11-01T00:00:00Z', actorName: 'Sales', actorId: 'sales-1' }, 'demo');
    const quote = state.market.quotations.find(q => q.status === 'Draft' && !q.convertedOrderId && q.approval?.status !== 'pending')
      ?? (() => {
        const q = state.market.quotations[0];
        q.status = 'Draft';
        q.convertedOrderId = undefined;
        q.approval = undefined;
        return q;
      })();
    const line = quote.lines[0];
    const input: QuoteCostInput = {
      mode: 'breakdown',
      currency: quote.currency,
      unit: line.unit,
      sourceSpecification: '软件验收',
      supplierId: '',
      supplierPrice: '',
      sourceDate: '2026-10-25',
      sourceValidUntil: '',
      sourceTerms: '测试费用包含',
      basis: '基于本季最新原料报价单',
      fileIds: [],
      components: [
        {
          kind: 'cmt',
          description: '原料与加工',
          quantity: '1',
          unit: line.unit,
          unitPrice: '10',
          lossPercent: '0',
          basis: '供应商 10 月报价单',
          outsideSupplierPrice: false,
        },
      ],
      method: 'markup',
      targetPercent: '20',
      strategyBasis: '人工基准',
      proposedPrice: '12',
    };
    const workspace = {
      id: 'ws-w35',
      name: 'W35 测试公司',
      ownerId: 'sales-1',
      revision: 3,
      access: { role: 'owner' as const },
      state,
    } as any;
    const actor = {
      userId: 'sales-1',
      displayName: 'Sales',
      permissions: ['ai:chat', 'quotations:read', 'quotations:write', 'pricing:read', 'suppliers:read'],
    } as any;
    const sourceId = `quote-line:${quote.id}:${line.id}`;
    const body = {
      quotationId: quote.id,
      lineId: line.id,
      expectedTarget: quotationCostingTarget(quote, line),
      expectedRevision: workspace.revision,
      consent: true as const,
      input,
    };
    return { workspace, actor, body, sourceId };
  }

  it('normalizes numeric targetPercent and rejects out-of-range / non-finite / multi-JSON values', () => {
    const src = ['quote-line:q1:l1'];
    const base = {
      summary: '事实与判断分开说明',
      risks: ['交期偏紧'],
      questions: ['确认有效期限'],
      evidenceIds: src,
      strategy: { method: 'markup', targetPercent: 25, reason: '常规加价' },
    };
    const parsed = parseQuoteCostAdvice(base, src);
    expect(parsed.strategy?.targetPercent).toBe('25');

    const decimalParsed = parseQuoteCostAdviceText(
      `<think>计算加成</think>\n好的：\n\`\`\`json\n${JSON.stringify({ ...base, strategy: { method: 'margin', targetPercent: 18.5, reason: '合理毛利' } })}\n\`\`\``,
      src,
    );
    expect(decimalParsed.strategy?.targetPercent).toBe('18.5');
    expect(parseQuoteCostAdvice({ ...base, strategy: { method: 'markup', targetPercent: 0, reason: '平价' } }, src).strategy?.targetPercent).toBe('0');
    expect(parseQuoteCostAdvice({ ...base, strategy: { method: 'markup', targetPercent: 100, reason: '上限' } }, src).strategy?.targetPercent).toBe('100');

    for (const badPercent of [-1, Number.NaN, Number.POSITIVE_INFINITY, 100.01, 12.12345, '1e2']) {
      expect(() => parseQuoteCostAdvice({ ...base, strategy: { method: 'markup', targetPercent: badPercent as any, reason: 'r' } }, src)).toThrow();
    }
    expect(() => parseQuoteCostAdvice({ ...base, strategy: { method: 'margin', targetPercent: 100, reason: 'r' } }, src)).toThrow();
    expect(() => parseQuoteCostAdviceText(`${JSON.stringify(base)}${JSON.stringify(base)}`, src)).toThrow();
  });

  it('triggers backup provider failover via validateResponse in runQuoteCostAdvisor and succeeds with numeric targetPercent', async () => {
    process.env.ARK_API_KEY = 'primary-key';
    process.env.BAMBOOK_MODEL_BASE_URL = 'https://primary.invalid/v1';
    process.env.BAMBOOK_MODEL_NAME = 'primary-model';
    process.env.BAMBOOK_LLM_BACKUP_URL = 'https://backup.invalid/v1';
    process.env.BAMBOOK_LLM_BACKUP_KEY = 'backup-key';
    process.env.BAMBOOK_LLM_BACKUP_MODEL = 'backup-model';

    const f = makeAdvisorFixture();
    const backupPayload = {
      summary: '事实：单位成本 10.00。判断：建议 25% 加成复核。',
      risks: ['未含目的港清关费'],
      questions: ['请确认供应商报价有效期'],
      evidenceIds: [f.sourceId],
      strategy: { method: 'markup', targetPercent: 25, reason: '覆盖常规跟单与打样成本' },
    };

    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).startsWith('https://primary.invalid/v1')) {
        return new Response(JSON.stringify({ choices: [{ message: { content: '主模型跑偏输出非 JSON 文本' } }] }), { status: 200 });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: `<think>核对依据</think>\n好的：\n\`\`\`json\n${JSON.stringify(backupPayload)}\n\`\`\`` } }],
      }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await runQuoteCostAdvisor(
      { workspace: f.workspace, actor: f.actor, body: f.body },
      { subscription: () => null },
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain('https://primary.invalid/v1');
    expect(String(fetchMock.mock.calls[1][0])).toContain('https://backup.invalid/v1');
    expect(res.advice.strategy).toEqual({
      method: 'markup',
      targetPercent: '25',
      reason: '覆盖常规跟单与打样成本',
    });
    expect(res.scenario?.suggestedPrice).toBe('12.5000');

    // When ALL providers fail validation, returns 502 MIST_AI_INVALID_RESULT without leaking raw output
    const allBadFetch = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'RAW-PRIVATE-INVALID-TEXT' } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', allBadFetch);
    await expect(
      runQuoteCostAdvisor({ workspace: f.workspace, actor: f.actor, body: f.body }, { subscription: () => null }),
    ).rejects.toMatchObject({
      code: 'MIST_AI_INVALID_RESULT',
      status: 502,
      message: expect.not.stringContaining('RAW-PRIVATE-INVALID-TEXT'),
    });
    expect(allBadFetch).toHaveBeenCalledTimes(2);
  });

  it('parseEmailAnalysis strips <think>, preamble and fences while rejecting multi-JSON and unclosed <think>', () => {
    const mail = {
      subject: 'RFQ for Wool Coat',
      body: '我们需要双面羊毛大衣 1,500 件，目标交期 2027-03-15。',
    };
    const payload = {
      category: '询价',
      summary: '客户询价双面羊毛大衣，注意保留 <think>字面</think> 与 } 符号。',
      fields: [{ field: '数量', value: '1,500 件', source: 'body', quote: '双面羊毛大衣 1,500 件' }],
      warnings: ['尚未确认单价币种'],
    };
    const wrapped = `<THINK>先提取关键字段</THINK>\n好的，整理如下：\n\`\`\`json\n${JSON.stringify(payload)}\n\`\`\``;
    const parsed = parseEmailAnalysis(wrapped, mail);
    expect(parsed.category).toBe('询价');
    expect(parsed.summary).toContain('<think>字面</think>');
    expect(parsed.fields).toHaveLength(1);

    expect(() => parseEmailAnalysis(`${JSON.stringify(payload)}\n${JSON.stringify(payload)}`, mail)).toThrow('格式无效');
    expect(() => parseEmailAnalysis(`<think>未闭合 ${JSON.stringify(payload)}`, mail)).toThrow('格式无效');
  });
});

describe('Wave 35: assistant.ts pageTargets 拉丁上限对齐（120 / 200）', () => {
  it('accepts Latin label up to 120 and disabledReason up to 200, and rejects 121 / 201 and malformed payloads', async () => {
    let seq = 0;
    const state = createMistState({ id: () => `id-${++seq}`, now: '2026-11-01T00:00:00Z', actorName: 'Sales', actorId: 'sales-1' }, 'demo');
    const workspace = { id: 'ws-pt', name: 'EN Test', ownerId: 'sales-1', revision: 1, access: { role: 'owner' as const }, state } as any;
    const actor = { userId: 'sales-1', displayName: 'Sales', permissions: ['ai:chat', 'orders:read'] } as any;
    const complete = vi.fn(async () => 'Here are the next steps.');
    const deps = {
      complete,
      providers: () => [{ id: 'p', baseUrl: 'https://m.invalid/v1', apiKey: 'k', model: 'm' }],
      subscription: () => null,
    };

    // 96 / 180 (frontend aiGuide.ts Latin caps) and exact boundary 120 / 200 MUST pass
    for (const [labelLen, reasonLen] of [[96, 180], [120, 200]] as const) {
      const label = 'A'.repeat(labelLen);
      const disabledReason = 'B'.repeat(reasonLen);
      const res = await runMistAssistant({
        workspace,
        actor,
        body: {
          message: 'How do I mark departed?',
          locale: 'en-US',
          pageTargets: [{ key: 'shipment-detail.depart', label, kind: 'button', disabled: true, disabledReason }],
        },
      }, deps);
      expect(res.text).toBe('Here are the next steps.');
    }
    expect(complete).toHaveBeenCalledTimes(2);

    // 121 / 201 and non-string / oversized array MUST be rejected with 400 INVALID_INPUT
    const invalidBodies: unknown[] = [
      { message: 'Help', pageTargets: [{ key: 'shipment-detail.depart', label: 'A'.repeat(121), kind: 'button' }] },
      { message: 'Help', pageTargets: [{ key: 'shipment-detail.depart', label: 'Depart', kind: 'button', disabled: true, disabledReason: 'B'.repeat(201) }] },
      { message: 'Help', pageTargets: [{ key: 'shipment-detail.depart', label: 12345 }] },
      { message: 'Help', pageTargets: [{ key: 'shipment-detail.depart', label: '   ' }] },
      { message: 'Help', pageTargets: [{ key: 'shipment-detail.depart', label: 'Depart', disabledReason: { text: 'bad' } }] },
      { message: 'Help', pageTargets: Array.from({ length: 65 }, (_, i) => ({ key: `btn.${i}`, label: `Button ${i}` })) },
    ];
    for (const body of invalidBodies) {
      await expect(runMistAssistant({ workspace, actor, body }, deps)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        status: 400,
      });
    }
    expect(complete).toHaveBeenCalledTimes(2);
  });
});

describe('Wave 35: platformTaskPlan & platformTaskWorker 全链路 JSON 容错与单次零温度修复重试', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'w35-worker-'));
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
    vi.stubEnv('NODE_ENV', 'test');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('parsePlatformTaskPlan & parsePlatformTaskBatch strip <think> and bare preamble while keeping security boundaries', () => {
    const rawWithThinkAndPreamble =
      '<think>第一步需要查询所有订单</think>\n好的，我先查询订单：\n{"name":"bambook_query","arguments":{"type":"order"}}';
    expect(parsePlatformTaskPlan(rawWithThinkAndPreamble)).toEqual({
      name: 'bambook_query',
      arguments: { type: 'order' },
    });
    expect(parsePlatformTaskBatch(rawWithThinkAndPreamble)).toEqual({
      plans: [{ name: 'bambook_query', arguments: { type: 'order' } }],
    });

    // Security invariants remain strict
    const read = JSON.stringify({ name: 'bambook_get', arguments: { type: 'order', id: 'so-1' } });
    expect(() => parsePlatformTaskPlan(`${read}\nAlready verified the original record.`)).toThrow('MODEL_PLAN_INVALID');
    expect(() => parsePlatformTaskBatch(`${read}\n已核对完成`)).toThrow('MODEL_PLAN_INVALID');
    expect(() => parsePlatformTaskBatch(`${read}${read}`)).toThrow('MODEL_PLAN_INVALID');
    expect(() => parsePlatformTaskBatch('<think>未闭合推理 {"name":"bambook_task","arguments":{"action":"finish","outcome":"succeeded","result":"假"}}')).toThrow('MODEL_PLAN_INVALID');
    // Never turn unclosed <think> into plain-text finish even on manual fast path
    expect(() => parsePlatformTaskBatch('<think>这是一段很长的未闭合模型内部思考推理文字，绝不能泄露给员工。', { allowPlainTextFinish: true })).toThrow('MODEL_PLAN_INVALID');
    // Closed <think> + clean manual markdown answer strips private thinking
    expect(parsePlatformTaskBatch('<think>查手册确认路径</think>\n### 面料工艺核价\n1. 进入「定价与利润 → 面料工艺核价」。', { allowPlainTextFinish: true })).toEqual({
      plans: [{ name: 'bambook_task', arguments: { action: 'finish', outcome: 'succeeded', result: '### 面料工艺核价\n1. 进入「定价与利润 → 面料工艺核价」。' } }],
    });
  });

  async function workerFixture(complete: ReturnType<typeof vi.fn>) {
    const local = createMistLocalRuntime({ directory });
    await local.ready;
    const app = createMistServer(undefined, { local, agentTasks: { complete, tickMs: 3_600_000, pulseMs: 20 } });
    const human = request.agent(app);
    await human.get('/api/mist/session').expect(200);
    await human.post('/api/mist/session').send({ profileId: 'local-operator' }).expect(200);
    const workspace = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${workspace.id}`;
    const worker = app.locals.platformTaskWorker as MistPlatformTaskWorker;
    const drain = async () => {
      await worker.tick();
      await worker.settled();
    };
    const createTask = async (instructions: string) =>
      (await human.post(`${base}/personal-agent/tasks`).send({ requestId: randomUUID(), name: 'W35 测试任务', instructions }).expect(201)).body.item;
    const current = async (taskId: string) =>
      (await human.get(`${base}/agent-tasks/${taskId}`).expect(200)).body.item;
    return { worker, drain, createTask, current };
  }

  it('triggers single zero-temperature repair retry on turn 2+ plain-text conclusion and unclosed <think>, without infinite loops', async () => {
    // Scenario 1: Turn 1 queries orders -> Turn 2 forgets bambook_task JSON wrapper and outputs plain Chinese conclusion -> 1 zero-temp repair retry succeeds!
    const complete1 = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ name: 'bambook_query', arguments: { type: 'order' } }))
      .mockResolvedValueOnce('已核对当前订单列表，共有在手订单，详情已汇总完毕。')
      .mockResolvedValueOnce(JSON.stringify({
        name: 'bambook_task',
        arguments: { action: 'finish', outcome: 'succeeded', result: '已核对当前订单列表并完成汇总。' },
      }));
    const f1 = await workerFixture(complete1);
    f1.worker.start(3_600_000);
    const t1 = await f1.createTask('请查询本公司当前订单并做简要汇总。');
    await f1.drain();
    const done1 = await f1.current(t1.id);
    expect(done1.state).toBe('succeeded');
    expect(done1.result).toBe('已核对当前订单列表并完成汇总。');
    expect(complete1).toHaveBeenCalledTimes(3);
    expect(complete1.mock.calls[2][0].temperature).toBe(0);
    expect(complete1.mock.calls[2][0].jsonMode).toBe(true);
    await f1.worker.stop();

    // Scenario 2: Both initial call (unclosed <think>) and 1 repair retry fail -> stops after EXACTLY 2 calls (no infinite loop), records model_response_invalid
    const complete2 = vi.fn()
      .mockResolvedValueOnce('<think>只输出了未闭合思考')
      .mockResolvedValueOnce('依然没有按 JSON 输出');
    const f2 = await workerFixture(complete2);
    f2.worker.start(3_600_000);
    const t2 = await f2.createTask('请核对订单状态。');
    await f2.drain();
    const after2 = await f2.current(t2.id);
    expect(complete2).toHaveBeenCalledTimes(2);
    expect(after2.executionIssue).toMatchObject({ code: 'model_response_invalid' });
    expect(after2.state).toBe('queued');
    await f2.worker.stop();
  });
});

describe('Wave 35: 面料工艺核价 requiresBackingMaterialPrice 强制正数校验与 MCP 零权限码脱敏', () => {
  const standard: FabricCostStandard = {
    id: 'std-w35',
    supplierId: 'sup-w35',
    supplierName: '合成测试染织厂 W35',
    version: 1,
    active: true,
    effectiveFrom: '2026-10-01',
    orderTiers: [
      { id: 't1', label: '标准大货', colorCondition: { minColors: 1 }, minMeters: 100, processingAdjustment: 0, normalYieldFactor: 1.15 },
    ],
    baseFeeMatrix: {
      primaryFiberThreshold: 50,
      primaryFiberKeys: ['fiber_a'],
      yarnCountTiers: [{ yarnCount: 10, highTierFee: 20, blendTierFee: 16 }],
    },
    weightRules: { baseMinGsm: 300, baseMaxGsm: 600, heavyTiers: [] },
    seriesAddons: [],
    specialBlendAddons: [],
    finishAddons: [
      { id: 'fin-bond', name: '复合百分比整理', kind: 'percent', percent: 10, requiresBackingMaterialPrice: true },
      { id: 'fin-plain-pct', name: '常规百分比整理', kind: 'percent', percent: 5 },
    ],
    updatedAt: '2026-10-01T00:00:00Z',
    updatedBy: '测试',
  };
  const materials: FabricCostMaterial[] = [
    { id: 'mat-a', name: '主纤维 A', fiberKey: 'fiber_a', pricePerKg: 100, currency: 'CNY', updatedAt: '2026-10-01T00:00:00Z', updatedBy: '测试' },
  ];
  const baseCalc = {
    meterWeightGsm: 400,
    yarnCount: 10,
    colorCount: 1,
    orderMeters: 1000,
    compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
  };

  it('rejects undefined / null / 0 / negative / NaN / Infinity backing price when requiresBackingMaterialPrice is true', () => {
    const invalidCases = [
      { finishAddonIds: ['fin-bond'] },
      { finishAddonIds: ['fin-bond'], backingMaterialPrice: undefined },
      { finishAddonIds: ['fin-bond'], backingMaterialPrice: null as any },
      { finishAddonIds: ['fin-bond'], backingMaterialPrice: 0 },
      { finishAddonIds: ['fin-bond'], backingMaterialPrice: -8 },
      { finishAddonIds: ['fin-bond'], backingMaterialPrice: Number.NaN },
      { finishAddonIds: ['fin-bond'], backingMaterialPrice: Number.POSITIVE_INFINITY },
      // Explicit per-addon 0 MUST NOT silently fall back to positive global backingMaterialPrice
      { finishAddonIds: ['fin-bond'], backingMaterialPrice: 24, finishAddonBackingPrices: { 'fin-bond': 0 } },
      { finishAddonIds: ['fin-bond'], finishAddonBackingPrices: { 'fin-bond': -2 } },
    ];
    for (const patch of invalidCases) {
      let caught: unknown;
      try {
        calculateFabricCost(standard, materials, { ...baseCalc, ...patch });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(FabricCostError);
      expect((caught as FabricCostError).code).toBe('VALIDATION');
      expect((caught as FabricCostError).message).toBe('后整理“复合百分比整理”需填写大于零的复合材料价');
    }

    // Valid positive global or per-addon backing price succeeds cleanly
    // raw = 0.4 * 100 * 1.15 = 46, baseFee = 20 -> baseExFactory = 66
    // fin-bond 10% with backing 24 -> (66 + 24) * 10% = 9 -> final = 75
    const okGlobal = calculateFabricCost(standard, materials, {
      ...baseCalc,
      finishAddonIds: ['fin-bond'],
      backingMaterialPrice: 24,
    });
    expect(okGlobal.finalExFactoryPriceCny).toBe(75);
    expect(okGlobal.percentFinishFees).toEqual([
      { id: 'fin-bond', name: '复合百分比整理', percent: 10, backingMaterialPrice: 24, feePerMeter: 9 },
    ]);

    const okPerAddon = calculateFabricCost(standard, materials, {
      ...baseCalc,
      finishAddonIds: ['fin-bond'],
      finishAddonBackingPrices: { 'fin-bond': 24 },
    });
    expect(okPerAddon.finalExFactoryPriceCny).toBe(75);

    // Percent addon without requiresBackingMaterialPrice still allows omitting backingMaterialPrice (defaults to 0)
    // 66 * 5% = 3.3 -> 69.3
    const okNoReq = calculateFabricCost(standard, materials, {
      ...baseCalc,
      finishAddonIds: ['fin-plain-pct'],
    });
    expect(okNoReq.finalExFactoryPriceCny).toBe(69.3);
  });

  it('bambook_fabric_cost_calc enforces backing price validation, returns natural Chinese permission errors, and leaks zero internal permission codes in agentMcp.ts', async () => {
    const repo = {
      getForAgent: vi.fn(async (actor: any) => ({
        workspace: {
          id: 'ws-mcp-w35',
          name: '核价测试公司',
          revision: 5,
          state: { platform: { fabricCostStandards: [standard], fabricCostMaterials: materials } },
        },
        actor,
      })),
    } as unknown as McpRepository;
    const describeErr = (error: unknown) => (error instanceof MistApiError ? `${error.status} ${error.message}` : '未知错误');

    // 1. Tool catalog description contains natural Chinese and ZERO internal English scope codes
    const tools = taskMcpTools();
    const calcTool = tools.find(t => t.name === 'bambook_fabric_cost_calc')!;
    expect(calcTool.description).toContain('核价查看权限');
    for (const t of tools) {
      const serialized = JSON.stringify(t);
      expect(serialized).not.toMatch(/\b(?:pricing|orders|invoices|settings|audit|emails|ai):[a-z*]+/i);
    }

    // 2. 403 forbidden error uses natural Chinese without internal scope codes
    const denied = await handleMcpMessage(
      repo,
      { userId: 'u-no-pricing', permissions: ['orders:read'] } as any,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'bambook_fabric_cost_calc', arguments: { workspaceId: 'ws-mcp-w35', ...baseCalc } },
      },
      describeErr,
    ) as any;
    expect(denied.result.isError).toBe(true);
    expect(denied.result.content[0].text).toContain('核价查看权限');
    expect(denied.result.content[0].text).not.toMatch(/pricing:read/i);

    // 3. Missing / zero backingMaterialPrice for requiresBackingMaterialPrice addon returns explicit validation error
    const allowedActor = { userId: 'u-pricing', permissions: ['pricing:read'] } as any;
    const missingBacking = await handleMcpMessage(
      repo,
      allowedActor,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'bambook_fabric_cost_calc',
          arguments: { workspaceId: 'ws-mcp-w35', ...baseCalc, finishAddonIds: ['fin-bond'] },
        },
      },
      describeErr,
    ) as any;
    expect(missingBacking.result.isError).toBe(true);
    expect(missingBacking.result.content[0].text).toContain('后整理（fin-bond）需填写大于零的复合材料价');
    expect(missingBacking.result.content[0].text).not.toContain('复合百分比整理');

    // 4. Non-object finishAddonBackingPrices rejected explicitly
    const badMap = await handleMcpMessage(
      repo,
      allowedActor,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'bambook_fabric_cost_calc',
          arguments: { workspaceId: 'ws-mcp-w35', ...baseCalc, finishAddonIds: ['fin-bond'], finishAddonBackingPrices: ['bad'] },
        },
      },
      describeErr,
    ) as any;
    expect(badMap.result.isError).toBe(true);
    expect(badMap.result.content[0].text).toContain('finishAddonBackingPrices');

    // 5. Positive per-addon backing price via MCP succeeds accurately
    const okMcp = await handleMcpMessage(
      repo,
      allowedActor,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'bambook_fabric_cost_calc',
          arguments: { workspaceId: 'ws-mcp-w35', ...baseCalc, finishAddonIds: ['fin-bond'], finishAddonBackingPrices: { 'fin-bond': 24 } },
        },
      },
      describeErr,
    ) as any;
    expect(okMcp.result.isError).toBeUndefined();
    expect(okMcp.result.structuredContent.result.finalExFactoryPriceCny).toBe(75);

    // 6. Full-file static audit of agentMcp.ts: zero internal permission code literals outside hasScope() checks
    const mcpSource = await fs.readFile(path.resolve(__dirname, './agentMcp.ts'), 'utf8');
    const strippedHasScope = mcpSource.replace(/hasScope\([^)]+\)/g, '');
    expect(strippedHasScope).not.toMatch(/\b(?:pricing|orders|invoices|settings|audit|emails|customers|suppliers|quotations|production|shipments|development|ai):[a-z:*]+/i);
  });
});
