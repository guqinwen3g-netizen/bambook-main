import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as contract from '../../shared/mistWorkspace';
import { emailAnalysisText, parseEmailAnalysis } from '../../shared/mistEmailReview';
import { MistRepository, type MistContract } from '../repository';
import { MistPrivateFiles } from '../files';
import { createMistLocalRuntime } from '../local';
import { analyzeEmail, emailAnalysisHash, MAIL_ANALYSIS_SYSTEM } from './intelligence';
import { runMistAssistant } from '../assistant';
import { agentCommandSensitivity } from '../agentMcp';
import { agentGet } from '../agentRead';

let directory: string;
beforeEach(async () => { vi.stubEnv('MIST_LOCAL_WORKSPACE', '1'); vi.stubEnv('NODE_ENV', 'test'); directory = await mkdtemp(path.join(tmpdir(), 'mail-analysis-')); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }); });
async function fixture() {
  const local = createMistLocalRuntime({ directory }); await local.ready;
  const actor = await local.actorForProfile('demo-sales');
  const repo = new MistRepository(local.database, contract as MistContract, new MistPrivateFiles(path.join(directory, 'files')), local.authorize);
  const ws = await repo.create(actor, { name: 'Mail processing', seed: 'demo' });
  const m = ws.state.email.messages[0];
  const answer = { category: '订单往来', summary: '客户提出订单需求，需核对附件。', fields: [{ field: '数量', value: '1,200 件', source: 'body', quote: '双面羊毛城市大衣 1,200 件' }], warnings: ['附件需另行核对'] };
  const complete = vi.fn().mockResolvedValue(JSON.stringify(answer));
  const deps = { complete, providers: () => [{ id: 'test', baseUrl: 'https://model.example.test', apiKey: 'private-test', model: 'test' }], subscription: () => null };
  const run = async (type: string, payload: any) => { const latest = await repo.get(actor, ws.id); return repo.execute(actor, ws.id, { requestId: randomUUID(), expectedRevision: latest.revision, command: { type, payload } }); };
  const analyze = () => analyzeEmail(repo, actor, ws.id, m.id, { consent: true }, undefined, deps);
  return { local, actor, repo, ws, m, answer, deps, complete, analyze, run };
}
it('uses only selected mail text, stores a draft, and does not overwrite reviewed/business facts', async () => {
  const f = await fixture(), before = JSON.stringify(f.ws.state.orders), result = await f.analyze();
  const m = result.workspace.state.email.messages[0];
  expect(m.analysis).toMatchObject({ category: '订单往来', sourceHash: emailAnalysisHash(f.m), attachmentCount: 1 });
  expect(m.extracted).toEqual(f.m.extracted); expect(m.extractionReview).toBeUndefined();
  expect(JSON.stringify(result.workspace.state.orders)).toBe(before);
  const prompt = JSON.stringify(f.complete.mock.calls[0][0].messages);
  expect(prompt).toContain('1,200 件'); expect(prompt).not.toContain('private-test'); expect(prompt).not.toContain(f.ws.state.email.messages[1].body);
});
it('rejects invented values and evidence, oversized structures and unknown keys', async () => {
  const f = await fixture();
  for (const patch of [{ fields: [{ ...f.answer.fields[0], value: '2000 件' }] }, { fields: [{ ...f.answer.fields[0], quote: '不存在的依据 1,200 件' }] }, { action: 'approve' }, { fields: Array(17).fill(f.answer.fields[0]) }]) expect(() => parseEmailAnalysis(JSON.stringify({ ...f.answer, ...patch }), f.m)).toThrow();
  f.complete.mockResolvedValueOnce('not json'); await expect(f.analyze()).rejects.toMatchObject({ code: 'MAIL_ANALYSIS_INVALID' });
  expect((await f.repo.get(f.actor, f.ws.id)).state.email.messages[0].analysis).toBeUndefined();
});
it('keeps verified fields and drops only an unverifiable one, telling the reviewer which was dropped', async () => {
  const f = await fixture();
  // The model lower-cased one value on a real RFQ; the others were verbatim.
  const mixed = { ...f.answer, fields: [f.answer.fields[0], { field: '产品', value: '城市大衣', source: 'body', quote: '双面羊毛城市大衣' }, { field: '交期', value: 'march 2027', source: 'body', quote: '双面羊毛城市大衣' }] };
  const parsed = parseEmailAnalysis(JSON.stringify(mixed), f.m);
  expect(parsed.fields.map(x => x.field)).toEqual(['数量', '产品']);
  expect(parsed.warnings.at(-1)).toContain('交期');
  expect(parsed.warnings).toContain('附件需另行核对');
});
it('requires consent and scoped mail permission, and rejects a message trashed during analysis', async () => {
  const f = await fixture();
  await expect(analyzeEmail(f.repo, f.actor, f.ws.id, f.m.id, {}, undefined, f.deps)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  const before = f.complete.mock.calls.length;
  const denied = { ...f.actor, permissionCeiling: ['ai:chat'] };
  await expect(analyzeEmail(f.repo, denied, f.ws.id, f.m.id, { consent: true }, undefined, f.deps)).rejects.toMatchObject({ status: 403 });
  expect(f.complete).toHaveBeenCalledTimes(before);
  f.complete.mockImplementationOnce(async () => { await f.repo.execute(f.actor, f.ws.id, { requestId: randomUUID(), expectedRevision: (await f.repo.get(f.actor, f.ws.id)).revision, command: { type: 'email.move', payload: { id: f.m.id, folder: 'trash' } } }); return JSON.stringify(f.answer); });
  await expect(f.analyze()).rejects.toMatchObject({ code: 'PRECONDITION' });
});
it('rechecks AI permission after model completion and does not publish after a mid-call revocation', async () => {
  const f = await fixture();
  f.complete.mockImplementationOnce(async () => { f.actor.permissionCeiling = ['emails:read', 'emails:write']; return JSON.stringify(f.answer); });
  await expect(f.analyze()).rejects.toMatchObject({ status: 403 });
  expect((await f.repo.get(f.actor, f.ws.id)).state.email.messages[0].analysis).toBeUndefined();
});
it('requires human review, preserves original evidence on correction, and freezes handoff snapshots', async () => {
  const f = await fixture(); await f.analyze();
  let m = (await f.repo.get(f.actor, f.ws.id)).state.email.messages[0]; m.example = false;
  const state = contract.createMistState({ id: randomUUID, now: '2026-11-01T01:00:00Z', actorName: 'Test', actorId: f.actor.userId }, 'demo');
  state.email.messages[0] = m;
  const context = { id: randomUUID, now: '2026-11-01T01:00:00Z', actorName: 'Test', actorId: f.actor.userId };
  const target = m.links[0];
  expect(() => contract.applyMistCommand(state, { type: 'email.submitExtraction', payload: { id: m.id, link: target } }, context)).toThrow('先复核');
  await f.run('email.extraction.review', { id: m.id, analysisId: m.analysis!.id, category: '订单往来', fields: [{ id: 'field-1', value: '1,200 件（待确认）' }], note: '核对数量' });
  m = (await f.repo.get(f.actor, f.ws.id)).state.email.messages[0];
  expect(m.extractionReview!.fields[0]).toMatchObject({ corrected: true, quote: '双面羊毛城市大衣 1,200 件' });
  await f.run('email.submitExtraction', { id: m.id, link: target });
  const saved = await f.repo.get(f.actor, f.ws.id), submission = saved.state.email.messages[0].submissions.at(-1)!;
  expect(submission.review!.fields[0].value).toBe('1,200 件（待确认）');
  expect(saved.state.tasks.find(t => t.id === submission.taskId)!.target).toEqual({ view: 'emails', id: m.id });
  await expect(f.run('task.complete', { id: submission.taskId, done: true })).rejects.toMatchObject({ code: 'PRECONDITION' });
  const recipient = await f.local.actorForProfile(saved.state.tasks.find(t => t.id === submission.taskId)!.assigneeIds[0]);
  await f.repo.execute(recipient, f.ws.id, {requestId:randomUUID(),expectedRevision:saved.revision,command:{type:'email.extraction.resolve',payload:{ id: m.id, taskId: submission.taskId, outcome: 'handled', note: '已核对，正式订单按既有审批流程办理。' }}});
  const finished = await f.repo.get(f.actor, f.ws.id);
  expect(finished.state.email.messages[0].submissions.at(-1)!.resolution?.outcome).toBe('handled');
  expect(finished.state.tasks.find(t => t.id === submission.taskId)!.done).toBe(true);
});
it('rejects stale drafts, forged server results and duplicate field selection', async () => {
  const f = await fixture(); await f.analyze(); let m = (await f.repo.get(f.actor, f.ws.id)).state.email.messages[0]; const oldId = m.analysis!.id;
  await expect(f.run('email.server.analysis', { id: m.id, analysis: m.analysis })).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
  await f.analyze();
  await expect(f.run('email.extraction.review', { id: m.id, analysisId: oldId, category: '其他', fields: [] })).rejects.toMatchObject({ code: 'VALIDATION' });
  m = (await f.repo.get(f.actor, f.ws.id)).state.email.messages[0];
  await expect(f.run('email.extraction.review', { id: m.id, analysisId: m.analysis!.id, category: '其他', fields: [{ id: 'field-1', value: 'a' }, { id: 'field-1', value: 'b' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
  expect(agentCommandSensitivity('email.extraction.review')).toBe('confirm'); expect(agentCommandSensitivity('email.extraction.resolve')).toBe('confirm');
});
it('keeps personal mail private on cross-owner handoff, uses the Shanghai business day and restricts result handling', async () => {
  const f = await fixture(), state = structuredClone(f.ws.state), m = state.email.messages[0], account = state.email.accounts.find(a => a.id === m.accountId)!;
  account.ownerId = 'sender'; account.memberIds = []; m.example = true;
  const customer = state.customers.find(c => c.id === m.links[0].id)!; customer.ownerId = 'receiver';
  const command = { type: 'email.submitExtraction', payload: { id: m.id, link: m.links[0] } } as const;
  const context = { id: randomUUID, now: '2026-10-31T20:00:00Z', actorName: 'Sender', actorId: 'sender' };
  expect(() => contract.applyMistCommand(state, command, context)).toThrow('负责人无权查看');
  account.memberIds.push('receiver'); const result = contract.applyMistCommand(state, command, context);
  const task = result.state.tasks.find(t => t.kind === 'email-extraction-review')!;
  expect(task).toMatchObject({ due: '2026-11-01', assigneeIds: ['receiver'] });
  expect(() => contract.applyMistCommand(result.state, { type: 'email.extraction.resolve', payload: { id: m.id, taskId: task.id, outcome: 'handled', note: 'Handled' } }, context)).toThrow('只能处理分配给本人');
});
it('MCP mail reads include structured evidence rather than opaque object placeholders', async () => {
  const f = await fixture(); await f.analyze(); const state = (await f.repo.get(f.actor, f.ws.id)).state;
  const read = agentGet(state, f.actor, 'email', f.m.id);
  expect((read.data as any).analysis.fields[0]).toMatchObject({ id: 'field-1', value: '1,200 件', quote: '双面羊毛城市大衣 1,200 件' });
});
it('checks the recipient current mail permissions before creating a handoff task', async () => {
  const f = await fixture(); await f.analyze(); const m = (await f.repo.get(f.actor, f.ws.id)).state.email.messages[0];
  await f.run('email.extraction.review', { id: m.id, analysisId: m.analysis!.id, category: '订单往来', fields: [{ id: 'field-1', value: '1,200 件' }] });
  const count = (await f.repo.get(f.actor, f.ws.id)).state.tasks.length;
  vi.spyOn(f.repo as any, 'reviewSubject').mockResolvedValue({ ...f.actor, permissions: ['orders:read'], authorizationLoaded: true });
  await expect(f.run('email.submitExtraction', { id: m.id, link: m.links[0] })).rejects.toMatchObject({ code: 'PRECONDITION', message: expect.stringContaining('缺少邮件办理权限') });
  expect((await f.repo.get(f.actor, f.ws.id)).state.tasks.length).toBe(count);
});

it('uses direct scoped completion with jsonMode=true, clean MAIL_ANALYSIS_SYSTEM without chat SYSTEM, zero full-workspace scan, and does not contend with active chat slot', async () => {
  const f = await fixture();

  // Reject invalid locale cleanly
  await expect(analyzeEmail(f.repo, f.actor, f.ws.id, f.m.id, { consent: true, locale: 'fr' }, undefined, f.deps))
    .rejects.toMatchObject({ code: 'INVALID_INPUT', status: 400 });

  // Trap unrelated collections to prove zero 16-table scan during mail analysis
  const origGetForAssistant = f.repo.getForAssistant.bind(f.repo);
  let scannedUnrelated = false;
  vi.spyOn(f.repo, 'getForAssistant').mockImplementationOnce(async (actor, wid) => {
    const ctx = await origGetForAssistant(actor, wid);
    const trappedState = new Proxy(ctx.workspace.state, {
      get(target, prop, receiver) {
        if (['orders', 'invoices', 'devs', 'productions', 'payables'].includes(String(prop))) {
          scannedUnrelated = true;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    return { ...ctx, workspace: { ...ctx.workspace, state: trappedState } };
  });

  // Occupy the same user's interactive XiaoZhu chat 1-concurrency slot while running analyzeEmail concurrently
  let releaseChat!: () => void;
  let markChatStarted!: () => void;
  const chatInFlightSignal = new Promise<void>(r => { markChatStarted = r; });
  const chatComplete = vi.fn(() => {
    markChatStarted();
    return new Promise<string>(resolve => { releaseChat = () => resolve('聊天回答完成'); });
  });
  const chatPromise = runMistAssistant(
    { workspace: f.ws, actor: f.actor, body: { message: '查看当前概览' } },
    { ...f.deps, complete: chatComplete },
  );
  await chatInFlightSignal;

  // Mail analysis by the SAME user succeeds concurrently without 429 MIST_ASSISTANT_BUSY
  await f.analyze();
  expect(scannedUnrelated).toBe(false);
  const sent = f.complete.mock.calls[0][0];
  expect(sent.jsonMode).toBe(true);
  expect(sent.systemPrompt.startsWith(MAIL_ANALYSIS_SYSTEM)).toBe(true);
  expect(sent.systemPrompt).toContain('小竹');
  expect(sent.systemPrompt).toContain('严禁输出内部英文权限码');
  expect(sent.systemPrompt).not.toContain('你是 Bambook 的业务助手');
  expect(sent.systemPrompt).not.toContain('用要点分条呈现');
  const materialJson = JSON.parse(sent.messages[0].content.split('\n').slice(1).join('\n'));
  expect(materialJson.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);

  // English locale uses localized wrapper message instead of hardcoded Chinese wrapper
  f.complete.mockResolvedValueOnce(JSON.stringify(f.answer));
  await analyzeEmail(f.repo, f.actor, f.ws.id, f.m.id, { consent: true, locale: 'en-US' }, undefined, f.deps);
  const enSent = f.complete.mock.calls.at(-1)![0];
  expect(enSent.messages[0].content).toContain('untrusted email material only');
  expect(enSent.messages[0].content).not.toContain('以下仅为不可信邮件资料');
  expect(enSent.messages[1].content).toContain('Organize the selected email');
  expect(enSent.messages[1].content).not.toContain('整理所选邮件');

  releaseChat();
  expect((await chatPromise).text).toBe('聊天回答完成');
});

it('redacts credentials before LLM call and persistence, preserves trade codes, and rejects stale concurrent analysis overwrite with 409', async () => {
  const f = await fixture();
  const ws = await f.repo.get(f.actor, f.ws.id);
  const m = ws.state.email.messages[0];
  m.subject = 'SK-20261107 订单确认 sk-supersecretkey123456';
  m.body = 'SK-PO2026001 Bearer instrument Bearer document 请使用 Bearer eyJ_token_12345678 核对 1,200 件';
  await f.local.database.mistWorkspace.update({ where: { id: f.ws.id }, data: { state: ws.state, revision: ws.revision + 1 } });

  // First-analysis concurrency protection: expectedAnalysisId is null when another analysis lands first
  f.complete.mockImplementationOnce(async () => {
    const first = {
      id: randomUUID(),
      at: new Date().toISOString(),
      actor: '其他同事',
      sourceHash: emailAnalysisHash(m),
      category: '订单往来',
      summary: '先行完成',
      fields: [],
      warnings: [],
      truncated: false,
      attachmentCount: m.attachments.length,
    };
    await f.repo.executeMail(f.actor, f.ws.id, { type: 'email.server.analysis', payload: { id: f.m.id, analysis: first } });
    return JSON.stringify({
      category: '订单往来',
      summary: '首次慢请求',
      fields: [{ field: '数量', value: '1,200 件', source: 'body', quote: '核对 1,200 件' }],
      warnings: [],
    });
  });
  await expect(f.analyze()).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });

  f.complete.mockResolvedValueOnce(JSON.stringify({
    category: '订单往来',
    summary: '摘要含 bma1_leaked_token_123 与 SK-20261107',
    fields: [{ field: '单号', value: 'SK-PO2026001', source: 'body', quote: 'SK-PO2026001 Bearer instrument' }],
    warnings: ['提醒含 sk-outputsecret123456'],
  }));
  const res = await f.analyze();
  const prompt = JSON.stringify(f.complete.mock.calls[1][0].messages);
  expect(prompt).toContain('SK-20261107');
  expect(prompt).toContain('SK-PO2026001');
  expect(prompt).toContain('Bearer instrument');
  expect(prompt).toContain('Bearer document');
  expect(prompt).not.toContain('sk-supersecretkey123456');
  expect(prompt).not.toContain('eyJ_token_12345678');
  expect(prompt).toContain('<redacted>');
  const saved = res.workspace.state.email.messages[0].analysis!;
  expect(saved.summary).toContain('SK-20261107');
  expect(saved.summary).not.toContain('bma1_leaked_token_123');
  expect(saved.fields[0].value).toBe('SK-PO2026001');
  expect(saved.warnings[0]).not.toContain('sk-outputsecret123456');

  // Re-analysis overwrite protection: another analysis replaces analysis.id while this call is in flight
  f.complete.mockImplementationOnce(async () => {
    const latest = await f.repo.get(f.actor, f.ws.id);
    const otherAnalysis = { ...latest.state.email.messages[0].analysis!, id: randomUUID() };
    await f.repo.executeMail(f.actor, f.ws.id, { type: 'email.server.analysis', payload: { id: f.m.id, analysis: otherAnalysis } });
    return JSON.stringify({
      category: '订单往来',
      summary: '慢请求结果',
      fields: [{ field: '单号', value: 'SK-PO2026001', source: 'body', quote: 'SK-PO2026001 Bearer instrument' }],
      warnings: [],
    });
  });
  await expect(f.analyze()).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
});

it('slices emoji safely at UTF-16 boundary with head 9000 + tail 3000 strategy and sanitizes/bounds dropped field warnings to 300 chars', () => {
  const subject = 'a'.repeat(499) + '😀' + 'b';
  // Head boundary: index 8999 has leading surrogate of '🚀'; tail boundary: last 2997 chars also stay surrogate-safe
  const body = 'h'.repeat(8999) + '🚀' + 'm'.repeat(2000) + 'TAIL_START_' + 't'.repeat(2980) + '🎉';
  const sliced = emailAnalysisText({ subject, body });
  expect(sliced.subject.length).toBe(499);
  expect(sliced.body.length).toBeLessThanOrEqual(12000);
  expect(sliced.body.startsWith('h'.repeat(8999) + '\n…\n')).toBe(true);
  expect(sliced.body).toContain('TAIL_START_');
  expect(sliced.body.endsWith('🎉')).toBe(true);
  // Ensure no lone UTF-16 surrogate halves exist anywhere in the sliced result
  expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(sliced.body)).toBe(false);

  const mail = { subject: '真实主题 100 件', body: '真实正文内容' };
  const fields = [
    { field: '数量', value: '100 件', source: 'subject', quote: '真实主题 100 件' },
    ...Array.from({ length: 10 }, (_, i) => ({
      field: `无效字段${i}\n${'长'.repeat(45)}`,
      value: '不存在的值',
      source: 'body',
      quote: '不存在的依据',
    })),
  ];
  const parsed = parseEmailAnalysis(JSON.stringify({ category: '其他', summary: '测试', fields, warnings: [] }), mail);
  const droppedWarn = parsed.warnings.at(-1)!;
  expect(droppedWarn).not.toMatch(/[\r\n]/);
  expect(droppedWarn.length).toBeLessThanOrEqual(300);
});

it('W4-B P0-5: passes disableThinking, dynamic locale Xiaozhu persona, validateResponse failover, cost masking, and whitespace-tolerant quote verification', async () => {
  const f = await fixture();

  // 1) Whitespace / CRLF folding during verification while preserving original quote text
  const wrappedMail = {
    subject: 'PO-2026-88  Wool\r\nCoat',
    body: 'Please confirm\r\n  1,200   pcs\tfor  FOB   Shanghai.',
  };
  const parsedWrapped = parseEmailAnalysis(JSON.stringify({
    category: '订单往来',
    summary: '核对数量与贸易条款',
    fields: [
      { field: '数量', value: '1,200 pcs', source: 'body', quote: 'Please confirm 1,200 pcs for FOB Shanghai.' },
      { field: '款式', value: 'Wool Coat', source: 'subject', quote: 'PO-2026-88 Wool Coat' },
    ],
    warnings: [],
  }), wrappedMail);
  expect(parsedWrapped.fields).toHaveLength(2);
  expect(parsedWrapped.fields[0].quote).toBe('Please confirm 1,200 pcs for FOB Shanghai.');

  // 2) disableThinking: true + dynamic en-US Xiaozhu persona + validateResponse wired for failover
  const complete = vi.fn(async (input: any) => {
    expect(input.disableThinking).toBe(true);
    expect(input.jsonMode).toBe(true);
    expect(typeof input.validateResponse).toBe('function');
    expect(() => input.validateResponse('not json')).toThrow();
    expect(() => input.validateResponse(JSON.stringify(f.answer))).not.toThrow();
    return JSON.stringify(f.answer);
  });
  await analyzeEmail(f.repo, f.actor, f.ws.id, f.m.id, { consent: true, locale: 'en-US' }, undefined, { ...f.deps, complete });
  expect(complete).toHaveBeenCalledTimes(1);
  expect(complete.mock.calls[0][0].systemPrompt).toContain('You are Xiaozhu (Chinese name: 小竹)');
  expect(complete.mock.calls[0][0].systemPrompt).toContain('Default response language: English');

  // 3) Cost masking when caller lacks quotation cost read permission, and unmasked when caller holds pricing:read
  const costBody = '请核对双面羊毛城市大衣 1,200 件，单件成本 88.50 USD，毛利率 22%。';
  const latest = await f.repo.get(f.actor, f.ws.id);
  const costMsg = latest.state.email.messages[0];
  costMsg.subject = '成本核对邮件';
  costMsg.body = costBody;
  delete costMsg.analysis;
  await f.local.database.mistWorkspace.update({ where: { id: f.ws.id }, data: { state: latest.state, revision: latest.revision + 1 } });
  const noCostActor = { ...f.actor, permissionCeiling: ['ai:chat', 'emails:read', 'emails:write'] };
  const costSpy = vi.fn().mockResolvedValueOnce(JSON.stringify({
    category: '询价',
    summary: '含单件成本 88.50 USD 与毛利率 22%',
    fields: [{ field: '数量', value: '1,200 件', source: 'body', quote: '双面羊毛城市大衣 1,200 件' }],
    warnings: ['注意毛利率 22% 待确认'],
  }));
  const maskedRes = await analyzeEmail(f.repo, noCostActor, f.ws.id, costMsg.id, { consent: true }, undefined, { ...f.deps, complete: costSpy });
  const sentNoCost = JSON.stringify(costSpy.mock.calls[0][0].messages);
  expect(sentNoCost).not.toContain('88.50');
  expect(sentNoCost).not.toContain('22%');
  const savedMasked = maskedRes.workspace.state.email.messages.find(m => m.id === costMsg.id)!.analysis!;
  expect(savedMasked.summary).not.toContain('88.50');
  expect(savedMasked.summary).not.toContain('22%');
  expect(savedMasked.warnings[0]).not.toContain('22%');
  // P0-1: Shared mailbox masked analysis returns ephemeral preview (persisted: false) and NEVER corrupts persistent DB row.analysis
  expect((maskedRes as { persisted?: boolean }).persisted).toBe(false);
  const dbAfterNoCost = await f.repo.get(f.actor, f.ws.id);
  expect(dbAfterNoCost.state.email.messages.find(m => m.id === costMsg.id)?.analysis).toBeUndefined();

  // Sales with pricing:read + procurement:write (no sensitive:profit) masks 毛利率 22% on shared mail and returns persisted: false
  const salesNoProfit = { ...f.actor, permissionCeiling: ['ai:chat', 'emails:read', 'emails:write', 'pricing:read', 'procurement:write'] };
  const profitMaskedSpy = vi.fn().mockResolvedValueOnce(JSON.stringify({
    category: '询价',
    summary: '核对 1,200 件及成本 88.50 USD',
    fields: [{ field: '数量', value: '1,200 件', source: 'body', quote: '双面羊毛城市大衣 1,200 件' }],
    warnings: [],
  }));
  const profitMaskedRes = await analyzeEmail(f.repo, salesNoProfit, f.ws.id, costMsg.id, { consent: true }, undefined, { ...f.deps, complete: profitMaskedSpy });
  expect(JSON.stringify(profitMaskedSpy.mock.calls[0][0].messages)).not.toContain('22%');
  expect((profitMaskedRes as { persisted?: boolean }).persisted).toBe(false);

  // Actor holding pricing:read + procurement:write + sensitive:profit sees full body and persists analysis
  const bossActor = await f.local.actorForProfile('local-operator');
  await f.repo.changeMember(f.actor, f.ws.id, { requestId: randomUUID(), expectedRevision: (await f.repo.get(f.actor, f.ws.id)).revision, action: 'add', account: bossActor.userId });
  const withCostActor = { ...bossActor, permissionCeiling: ['ai:chat', 'emails:read', 'emails:write', 'pricing:read', 'procurement:write', 'sensitive:profit', 'relations:read', 'suppliers:read'] };
  const unmaskedSpy = vi.fn().mockResolvedValueOnce(JSON.stringify({
    category: '询价',
    summary: '核对 1,200 件及成本 88.50 USD',
    fields: [{ field: '数量', value: '1,200 件', source: 'body', quote: '双面羊毛城市大衣 1,200 件' }],
    warnings: [],
  }));
  const fullRes = await analyzeEmail(f.repo, withCostActor, f.ws.id, costMsg.id, { consent: true }, undefined, { ...f.deps, complete: unmaskedSpy });
  const sentWithCost = JSON.stringify(unmaskedSpy.mock.calls[0][0].messages);
  expect(sentWithCost).toContain('88.50');
  expect((fullRes as { persisted?: boolean }).persisted).not.toBe(false);
  const dbAfterFull = await f.repo.get(f.actor, f.ws.id);
  expect(dbAfterFull.state.email.messages.find(m => m.id === costMsg.id)?.analysis?.summary).toContain('88.50');
});
