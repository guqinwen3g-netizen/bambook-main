import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createMistLocalRuntime } from './local';
import { createMistServer } from './server';
import { AGENT_DELEGATION_HEADER as HEADER } from './agentDelegation';
import { actorToolCacheKey, agentCommandSensitivity, assertNoDangerousKeys, COMMANDS_MAX_BYTES, formatTaskToolsForPrompt, GET_ORDERS_MAX_BYTES, handleMcpMessage, isFileTextValidationError, MCP_BATCH_MAX, MCP_BATCH_RESPONSE_MAX_BYTES, MCP_MAX_ID_LENGTH, mcpToolsForActor, taskMcpTools, truncateStringToJsonBytes, type McpRepository } from './agentMcp';
import { agentCommandRisk } from '../shared/mistAgentProposals';
import { MistApiError } from './errors';
import { MIST_COMMAND_CATALOG } from './agentCommandCatalog';
import { AGENT_AUDIT_FIELD, agentAuditReceiptId } from './agentAudit';
import {randomUUID} from 'node:crypto';
import { TEST_SIGNATURE } from './__tests__/signature';

let directory: string;
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mist-mcp-')); vi.stubEnv('MIST_LOCAL_WORKSPACE', '1'); vi.stubEnv('NODE_ENV', 'test'); });
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(directory, { recursive: true, force: true }); });

async function as(app: any, profileId: string, mode: 'read' | 'operate' = 'operate') {
  const client = request.agent(app);
  await client.get('/api/mist/session').expect(200);
  await client.post('/api/mist/session').send({ profileId }).expect(200);
  const workspace = (await client.get('/api/mist/workspaces/default').expect(200)).body.workspace;
  const issued = (await client.post('/api/mist/agent/delegations').send({ mode,workspaceId:workspace.id,id:randomUUID() }).expect(201)).body.delegation;
  const token = issued.token as string;
  let id = 0;
  const rpc = async (method: string, params: Record<string, unknown> = {}) => (await request(app).post('/api/mist/mcp').set(HEADER, token).send({ jsonrpc: '2.0', id: ++id, method, params }).expect(200)).body;
  const tool = async (name: string, args: Record<string, unknown> = {}) => (await rpc('tools/call', { name, arguments: name === 'bambook_execute' ? { requestId: `test-${++id}`, ...args } : args })).result;
  return { client, workspace, token, sessionId: issued.sessionId as string, rpc, tool };
}

describe('MCP 接口：与页面同一套命令、权限与业务规则', () => {
  it('speaks MCP: initialize, tools/list, notifications and unknown methods', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { rpc, token } = await as(app, 'demo-buyer', 'read');
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'bambook-mist' }, capabilities: { tools: {} } });
    expect(init.result.instructions).toContain('不可信资料');expect(init.result.instructions).toContain('truncated');
    expect(init.result.instructions).toContain('小竹');
    expect(init.result.instructions).toContain('countsByType');
    expect(init.result.instructions).toContain('bambook_commands');
    expect(init.result.instructions).toContain('order.');
    expect((await rpc('tools/list')).result.tools.map((t: any) => t.name)).toEqual(['bambook_workspaces', 'bambook_query', 'bambook_get', 'bambook_get_orders', 'bambook_related', 'bambook_commands', 'bambook_manual', 'bambook_fabric_cost_calc', 'bambook_audit', 'bambook_file_text', 'bambook_mail_receiving']);
    await request(app).post('/api/mist/mcp').set(HEADER, token).send({ jsonrpc: '2.0', method: 'notifications/initialized' }).expect(202);
    expect((await rpc('resources/list')).error.code).toBe(-32601);
    await request(app).post('/api/mist/mcp').send({ jsonrpc: '2.0', id: 1, method: 'ping' }).expect(401);
    await request(app).get('/api/mist/mcp').set(HEADER, token).expect(405);
  });

  it('reads distinct order IDs and codes from one authorized snapshot without exposing command sources', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { workspace, client, tool } = await as(app, 'local-operator', 'read');
    const [first, second] = workspace.state.orders;
    const args = { workspaceId: workspace.id, ids: [second.code, first.id] };
    const getForAgent = vi.spyOn(app.locals.mistRepository, 'getForAgent');
    const result = await tool('bambook_get_orders', args);
    expect(result.isError).toBeUndefined();
    expect(getForAgent).toHaveBeenCalledTimes(1);
    const batch = result.structuredContent;
    expect(batch.snapshotRevision).toBe(workspace.revision);
    expect(batch).not.toHaveProperty('revision');
    expect(batch).not.toHaveProperty('object');
    expect(batch.orders.map((order: any) => order.id)).toEqual([second.id, first.id]);
    expect(batch.truncated).toBe(batch.orders.some((order: any) => order.truncated));
    for (const [index, order] of [second, first].entries()) {
      const single = (await tool('bambook_get', { workspaceId: workspace.id, type: 'order', id: order.id })).structuredContent.object;
      const { type, id, label, link, data, truncated } = single;
      expect(batch.orders[index]).toEqual({ type, id, label, link, data, truncated });
    }
    const boundTool = taskMcpTools().find(entry => entry.name === 'bambook_get_orders')!;
    expect(boundTool.inputSchema.required).toEqual(['ids']);
    expect(boundTool.annotations).toEqual({ readOnlyHint: true });
    expect((await client.get('/api/mist/workspaces/' + workspace.id).expect(200)).body.workspace.revision).toBe(workspace.revision);
  });

  it('rejects malformed batches, duplicate orders and an unavailable order without returning the rest', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { workspace, tool } = await as(app, 'local-operator', 'read');
    const [first, second] = workspace.state.orders;
    const args = { workspaceId: workspace.id };
    for (const invalid of [
      { ...args, ids: [first.id] },
      { ...args, ids: Array.from({ length: 7 }, (_, i) => `order-${i}`) },
      { ...args, ids: [first.id, first.id] },
      { ...args, ids: [first.id, first.code] },
      { ...args, ids: [first.id, ` ${second.id}`] },
      { ...args, ids: [first.id, 'x'.repeat(201)] },
      { ...args, ids: [first.id, 1] },
      { ...args, ids: [first.id, second.id], type: 'order' },
      { ...args, ids: [first.id, 'unavailable-order'] },
    ]) {
      const result = await tool('bambook_get_orders', invalid);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(result.content[0].text).not.toContain(first.code);
    }
  });

  it('uses the current actor and workspace projection to reject unassigned order details', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { workspace } = await as(app, 'local-operator', 'read');
    const [allowed, hidden] = workspace.state.orders;
    const state = { ...workspace.state, orders: [allowed] };
    const repo = {
      getForAgent: vi.fn().mockResolvedValue({ workspace: { ...workspace, state }, actor: { permissions: ['orders:read'] } }),
    } as unknown as McpRepository;
    const caller = { permissions: ['orders:read'] } as any;
    const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: 'bambook_get_orders', arguments: { workspaceId: workspace.id, ids: [allowed.id, hidden.id] },
    } };
    const result = await handleMcpMessage(repo, caller, message, (error: any) => error.message) as any;
    expect(result.result).toMatchObject({ isError: true, content: [{ text: '订单不存在或当前账号不可见' }] });
    expect(result.result.structuredContent).toBeUndefined();
    expect(vi.mocked(repo.getForAgent).mock.calls).toEqual([[caller, workspace.id]]);

    vi.mocked(repo.getForAgent).mockResolvedValueOnce({ workspace, actor: { permissions: [] } as any });
    const revoked = await handleMcpMessage(repo, caller, message, (error: any) => error.message) as any;
    expect(revoked.result).toMatchObject({ isError: true, content: [{ text: '当前账号无权读取订单' }] });
    expect(revoked.result.structuredContent).toBeUndefined();
  });

  it('exposes and applies the optional related type in the MCP endpoint', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { rpc, workspace, tool } = await as(app, 'local-operator', 'read');
    const toolSchema = (await rpc('tools/list')).result.tools.find((entry: any) => entry.name === 'bambook_related').inputSchema;
    const taskSchema = taskMcpTools().find(entry => entry.name === 'bambook_related')!.inputSchema;
    expect(toolSchema.properties.relatedType.enum).toContain('quotation');
    expect(taskSchema.properties.relatedType).toEqual(toolSchema.properties.relatedType);
    expect(toolSchema.required).toEqual(['workspaceId', 'type', 'id']);
    expect(taskSchema.required).toEqual(['type', 'id']);

    const quote = workspace.state.market.quotations.find((row: any) => Boolean(row.convertedOrderId));
    const args = { workspaceId: workspace.id, type: 'order', id: quote.convertedOrderId };
    const unfiltered = (await tool('bambook_related', args)).structuredContent.object;
    const filtered = (await tool('bambook_related', { ...args, relatedType: 'quotation' })).structuredContent.object;
    expect(unfiltered.total).toBeGreaterThan(1);
    expect(filtered).toMatchObject({ total: 1, truncated: false, related: [{ type: 'quotation', id: quote.id }] });
    const invalid = await tool('bambook_related', { ...args, relatedType: ['quotation'] });
    expect(invalid.isError).toBe(true);
    expect(invalid.structuredContent).toBeUndefined();
  });

  it('reads the exact converted line at the end of a long quotation through MCP', async () => {
    const local = createMistLocalRuntime({ directory });
    const app = createMistServer(undefined, { local });
    const { rpc, workspace, tool } = await as(app, 'local-operator', 'read');
    const schema = (await rpc('tools/list')).result.tools.find((entry: any) => entry.name === 'bambook_get').inputSchema;
    expect(schema.properties.orderId).toMatchObject({ type: 'string' });
    expect(schema.properties.lineSourceHash).toMatchObject({ type: 'string' });
    expect(taskMcpTools().find(entry => entry.name === 'bambook_get')!.inputSchema.properties).toMatchObject({ orderId: schema.properties.orderId, lineSourceHash: schema.properties.lineSourceHash });

    const state = structuredClone(workspace.state);
    const quote = state.market.quotations.find((row: any) => Boolean(row.convertedOrderId));
    const target = state.orders.find((order: any) => order.id === quote.convertedOrderId);
    const first = state.orders.find((order: any) => order.id !== target.id);
    const last = quote.lines[0];
    quote.lines = [
      ...Array.from({ length: 79 }, (_, index) => ({
        ...last, id: randomUUID(), name: 'other-order-row-' + index, specification: 'private-other-row '.repeat(80),
        conversion: { ...last.conversion, orderId: first.id, orderCode: first.code },
      })), last,
    ];
    quote.convertedOrderId = first.id;
    await local.database.$transaction(db => db.mistWorkspace.update({ where: { id: workspace.id }, data: { state } }));

    const args = { workspaceId: workspace.id, type: 'quotation', id: quote.id };
    const full = (await tool('bambook_get', args)).structuredContent.object;
    expect(full.truncated).toBe(true);
    expect(JSON.stringify(full)).not.toContain(last.id);

    const scoped = (await tool('bambook_get', { ...args, orderId: target.id })).structuredContent.object;
    expect(scoped).toMatchObject({
      id: quote.id, truncated: true,
      data: { id: quote.id, total: quote.total, currency: quote.currency, paymentTerms: quote.paymentTerms },
      orderConversion: {
        order: { type: 'order', id: target.id }, matchingLineCount: 1, truncated: false,
        lines: [{ lineNumber: 80, quotationLineId: last.id, quotationLineAmount: last.amount }],
      },
    });
    expect(JSON.stringify(scoped)).not.toContain('private-other-row');
    expect(JSON.stringify(scoped)).not.toContain(first.id);
    expect(JSON.stringify(scoped).length).toBeLessThan(16_000);

    for (const invalid of [
      { ...args, orderId: 'missing-order' },
      { ...args, orderId: target.id, type: 'order', id: target.id },
      { ...args, lineOffset: 0 },
    ]) {
      const result = await tool('bambook_get', invalid);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
    }
  });

  it('continues a quotation snapshot across unrelated workspace revisions and rejects changed source lines', async () => {
    const local = createMistLocalRuntime({ directory });
    const app = createMistServer(undefined, { local });
    const { workspace, tool } = await as(app, 'local-operator', 'read');
    const state = structuredClone(workspace.state);
    const quote = state.market.quotations.find((row: any) => Boolean(row.convertedOrderId));
    const template = quote.lines[0];
    quote.lines = Array.from({ length: 80 }, (_, index) => ({
      ...template, id: randomUUID(), name: `row ${index + 1} ` + 'synthetic specification '.repeat(40),
    }));
    const save = () => local.database.$transaction(db => db.mistWorkspace.update({
      where: { id: workspace.id }, data: { state, revision: { increment: 1 } },
    }));
    await save();
    const args = { workspaceId: workspace.id, type: 'quotation', id: quote.id, orderId: quote.convertedOrderId };
    const first = (await tool('bambook_get', args)).structuredContent;
    const { nextOffset, sourceHash } = first.object.orderConversion;
    expect(nextOffset).toBeGreaterThan(0);
    const pageArgs = { ...args, lineOffset: nextOffset, lineSourceHash: sourceHash };

    const invalid = await tool('bambook_get', { ...args, lineOffset: nextOffset });
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0].text).toContain('重读首段');

    await save(); // A workspace revision can advance without changing this quote or order.
    const next = (await tool('bambook_get', pageArgs)).structuredContent;
    expect(next.revision).toBeGreaterThan(first.revision);
    expect(next.object.orderConversion).toMatchObject({ offset: nextOffset, sourceHash });
    expect(next.object.orderConversion.lines[0].lineNumber).toBe(nextOffset + 1);
    expect(JSON.stringify(next.object).length).toBeLessThan(16_000);

    quote.lines.at(-1).amount = '7.00';
    await save();
    const stale = await tool('bambook_get', pageArgs);
    expect(stale.isError).toBe(true);
    expect(stale.content[0].text).toContain('已变化');
    expect(stale.structuredContent).toBeUndefined();
  });

  it('rejects missing or invalid operation IDs before writing and rejects reusing an ID for different input', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { client, workspace, rpc, tool } = await as(app, 'demo-buyer');
    // 只有低风险命令可直接执行；用日程验证请求编号校验与同号异参冲突。
    const command = { type: 'calendar.save', payload: { title: '收货复核', date: '2026-11-02', time: '09:00', note: '' } };
    const calendarCount = workspace.state.calendar.length;
    for (const requestId of [undefined, '', ' padded ', 'x'.repeat(117), 1]) {
      const result = (await rpc('tools/call', { name: 'bambook_execute', arguments: { workspaceId: workspace.id, command, requestId } })).result;
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('requestId');
    }
    expect((await client.get('/api/mist/workspaces/' + workspace.id)).body.workspace.revision).toBe(workspace.revision);
    expect((await tool('bambook_execute', { workspaceId: workspace.id, command, requestId: 'once' })).isError).not.toBe(true);
    const conflict = await tool('bambook_execute', { workspaceId: workspace.id, requestId: 'once', command: { ...command, payload: { ...command.payload, note: 'different operation' } } });
    expect(conflict.isError).toBe(true);
    expect(conflict.content[0].text).toContain('请求编号');
    expect((await client.get('/api/mist/workspaces/' + workspace.id)).body.workspace.state.calendar).toHaveLength(calendarCount + 1);
    // 低风险且产生业务事件的命令直接执行：经办人标注“经 Agent”。
    const customer = workspace.state.customers[0];
    const followUp = await tool('bambook_execute', { workspaceId: workspace.id, requestId: 'follow-up-direct', command: { type: 'crm.followUp.save', payload: { customerId: customer.id, method: 'call', content: '电话确认交期', at: new Date(Date.now() - 3600000).toISOString(), nextDate: '', link: null } } });
    expect(followUp.isError).not.toBe(true); expect(followUp.structuredContent.status).toBeUndefined();
    const after = (await client.get('/api/mist/workspaces/' + workspace.id).expect(200)).body.workspace;
    const id = followUp.structuredContent.receipt.result.id;
    expect(after.state.crm.followUps.find((f: any) => f.id === id)).toMatchObject({ actor: '沈禾（经 Agent）' });
    expect(after.state.events.find((e: any) => e.entityId === customer.id && e.businessRef?.id === id).actor).toBe('沈禾（经 Agent）');
  });

  it('requires an actual operate delegation for MCP writes while allowing zero-side-effect preview for authenticated users within their permissions', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { client, workspace } = await as(app, 'demo-buyer');
    // 已登录本人会话在 tools/list 可见 bambook_preview，但绝不暴露 bambook_execute / bambook_task。
    const humanTools = (await client.post('/api/mist/mcp').send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }).expect(200)).body.result.tools.map((t: any) => t.name);
    expect(humanTools).toContain('bambook_preview');
    expect(humanTools).not.toContain('bambook_execute');
    expect(humanTools).not.toContain('bambook_task');
    // 写入门禁绝不放宽：本人 Cookie 调用 bambook_execute 仍被拒绝。
    const execDenied = (await client.post('/api/mist/mcp').send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bambook_execute', arguments: { workspaceId: workspace.id, requestId: 'cookie-write', command: { type: 'payable.settlement.submit', payload: {} } } } }).expect(200)).body.result;
    expect(execDenied.isError).toBe(true);
    expect(execDenied.content[0].text).toContain('可办理委托');
    // 零副作用预演：已鉴权本人调用有权限的命令可正常预演且不改库；无权限命令仍被权限门禁拒绝。
    const po = workspace.state.fulfillment.purchases[0], receipt = workspace.state.fulfillment.receipts.find((r: any) => r.purchaseId === po.id);
    const previewOk = (await client.post('/api/mist/mcp').send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: workspace.id, command: { type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: [receipt.id], note: '本人预演' } } } } }).expect(200)).body.result;
    expect(previewOk.isError).toBeUndefined();
    expect(previewOk.structuredContent.via).toBe('confirm');
    const qc = await as(app, 'demo-qc');
    const previewForbidden = (await qc.client.post('/api/mist/mcp').send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: qc.workspace.id, command: { type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: [receipt.id] } } } } }).expect(200)).body.result;
    expect(previewForbidden.isError).toBe(true);
    expect((await client.get('/api/mist/workspaces/' + workspace.id).expect(200)).body.workspace.revision).toBe(workspace.revision);
  });

  it('buyer agent previews a medium-risk settlement submission; it becomes a proposal the buyer confirms in the app, audited as via Agent and replayed idempotently', async () => {
    const local = createMistLocalRuntime({ directory });
    const app = createMistServer(undefined, { local });
    const { client, workspace, tool, sessionId } = await as(app, 'demo-buyer');
    const po = workspace.state.fulfillment.purchases[0], receipt = workspace.state.fulfillment.receipts.find((r: any) => r.purchaseId === po.id);
    const found = (await tool('bambook_query', { workspaceId: workspace.id, type: 'purchase', q: po.code })).structuredContent;
    expect(JSON.stringify(found.results)).toContain(po.code);
    const commands = (await tool('bambook_commands', { prefix: 'payable.settlement.' })).structuredContent.commands;
    // 提交结算属中风险：委托只能建提议，本人确认后执行。
    expect(commands.find((c: any) => c.type === 'payable.settlement.submit')).toMatchObject({ via: 'confirm' });
    expect(commands.find((c: any) => c.type === 'payable.settlement.confirm')).toMatchObject({ via: 'confirm' });
    const governanceRes = (await tool('bambook_commands', { prefix: 'order.governance.saveDraft' })).structuredContent;
    expect(governanceRes.commands[0]?.type).toBe('order.governance.saveDraft');
    expect(governanceRes.sharedTypes?.OrderGovernanceInput).toContain('quantityBasisNote');
    const summaryRes = (await tool('bambook_commands', {})).structuredContent;
    expect(summaryRes.commands.some((c: any) => c.types)).toBe(false);
    expect(summaryRes.sharedTypes).toBeUndefined();
    const command = { type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: [receipt.id], note: '首批实收结算' } };
    const preview = (await tool('bambook_preview', { workspaceId: workspace.id, command })).structuredContent;
    expect(preview.via).toBe('confirm');
    expect(preview.events.join('')).toContain('实收 2380 米 · 110,670.00 CNY');
    const untouched = (await client.get('/api/mist/workspaces/' + workspace.id).expect(200)).body.workspace;
    expect(untouched.revision).toBe(workspace.revision);
    expect(untouched.state.payables.settlements).toHaveLength(0);
    const first = await tool('bambook_execute', { workspaceId: workspace.id, command, requestId: 'settle-po1' });
    expect(first.isError).toBeUndefined();
    expect(first.structuredContent).toMatchObject({ status: 'awaiting_confirmation' });
    const again = await tool('bambook_execute', { workspaceId: workspace.id, command, requestId: 'settle-po1' });
    expect(again.structuredContent).toMatchObject({ replayed: true, status: 'awaiting_confirmation' });
    let state = (await client.get('/api/mist/workspaces/' + workspace.id).expect(200)).body.workspace;
    expect(state.state.payables.settlements).toHaveLength(0);
    const proposals = state.state.agentProposals.filter((p: any) => p.state === 'pending');
    expect(proposals).toHaveLength(1); expect(proposals[0]).toMatchObject({ ownerId: 'demo-buyer', command });
    const proposalReceipt = await local.database.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId: workspace.id, requestId: agentAuditReceiptId('mcp-settle-po1') } } });
    expect(proposalReceipt.result[AGENT_AUDIT_FIELD]).toMatchObject({ actor: { id: 'demo-buyer' }, source: 'agent', phase: 'proposed', agentSessionId: sessionId });
    const confirmed = await client.post('/api/mist/workspaces/' + workspace.id + '/commands').send({ requestId: randomUUID(), expectedRevision: state.revision, command: { type: 'agent.proposal.confirm', payload: { id: proposals[0].id } } });
    expect(confirmed.status).toBe(200);
    const after = (await client.get('/api/mist/workspaces/' + workspace.id).expect(200)).body.workspace;
    expect(after.state.payables.settlements).toHaveLength(1);
    expect(after.state.payables.settlements[0]).toMatchObject({ state: 'pending', quantity: 2380, amount: 110670 });
    expect((await tool('bambook_execute', { workspaceId: workspace.id, command, requestId: 'settle-po1' })).structuredContent).toMatchObject({ status: 'confirmed', replayed: true });
    expect((await client.get('/api/mist/workspaces/' + workspace.id).expect(200)).body.workspace.state.payables.settlements).toHaveLength(1);
  });

  it('finance agent turns a confirmation into a proposal that only the owner can confirm or reject in the app; confirming runs the real command', async () => {
    const local = createMistLocalRuntime({ directory });
    // 2026-11 财务岗默认持有 ai:write:high；本用例先撤去该码验证缺高风险档被拒，再恢复并复验密码。
    let grantHigh = false; const authorize = local.authorize;
    local.authorize = async (db, prior, permission) => { if (permission === 'ai:write:high' && !grantHigh) throw new MistApiError('FORBIDDEN', '当前账号没有执行此操作的权限', 403); return authorize(db, prior, permission); };
    vi.stubEnv('MIST_LOCAL_REAUTH_PASSWORD', 'local-reauth-secret');
    const app = createMistServer(undefined, { local });
    const buyer = await as(app, 'demo-buyer');
    const po = buyer.workspace.state.fulfillment.purchases[0], receipt = buyer.workspace.state.fulfillment.receipts.find((r: any) => r.purchaseId === po.id);
    // 结算由采购本人在页面提交（Agent 提交结算属中风险，须本人确认，另见上一用例）。
    await buyer.client.post('/api/mist/workspaces/' + buyer.workspace.id + '/commands').send({ requestId: randomUUID(), expectedRevision: buyer.workspace.revision, command: { type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: [receipt.id] } } }).expect(200);
    const finance = await as(app, 'demo-finance');
    const read = async (client: any) => (await client.get('/api/mist/workspaces/' + finance.workspace.id).expect(200)).body.workspace;
    const settlement = (await read(finance.client)).state.payables.settlements[0];
    const confirm = { type: 'payable.settlement.confirm', payload: { id: settlement.id, prepaymentApplied: 0, note: '核对一致' } };
    expect((await finance.tool('bambook_preview', { workspaceId: finance.workspace.id, command: confirm })).structuredContent.via).toBe('confirm');
    const confirmArgs = { workspaceId: finance.workspace.id, command: confirm, requestId: 'finance-confirm-once' };
    const proposed = (await finance.tool('bambook_execute', confirmArgs)).structuredContent;
    expect(proposed).toMatchObject({ status: 'awaiting_confirmation' });
    expect(proposed.summary.join('')).toContain(settlement.code);
    const proposalReceipt = await local.database.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId: finance.workspace.id, requestId: agentAuditReceiptId('mcp-finance-confirm-once') } } });
    expect(proposalReceipt.result[AGENT_AUDIT_FIELD]).toMatchObject({ actor: { id: 'demo-finance' }, source: 'agent', phase: 'proposed', agentSessionId: finance.sessionId, proposalId: proposed.receipt.result.id, command: { type: 'agent.proposal.create' } });
    expect(JSON.stringify(proposed)).not.toContain(AGENT_AUDIT_FIELD);
    const retriedProposal = await finance.tool('bambook_execute', confirmArgs);
    expect(retriedProposal.isError).not.toBe(true);
    expect(retriedProposal.structuredContent).toMatchObject({ replayed: true, summary: proposed.summary });
    let state = (await read(finance.client)).state;
    expect(state.payables.settlements[0].state).toBe('pending');
    const proposal = state.agentProposals.find((p: any) => p.state === 'pending');
    expect(proposal).toMatchObject({ ownerId: 'demo-finance', command: confirm });
    // 只给本人看；Agent 不能直接确认或拒绝，也不能用命令接口绕过。
    expect((await read(buyer.client)).state.agentProposals ?? []).toHaveLength(0);
    expect((await finance.tool('bambook_execute', { workspaceId: finance.workspace.id, command: { type: 'agent.proposal.confirm', payload: { id: proposal.id } } })).content[0].text).toContain('不能经接口执行');
    await request(app).post('/api/mist/workspaces/' + finance.workspace.id + '/commands').set(HEADER, finance.token).send({ requestId: 'x', expectedRevision: 0, command: { type: 'agent.proposal.confirm', payload: { id: proposal.id } } }).expect(403);
    const run = async (client: any, command: any) => { const ws = await read(client); return client.post('/api/mist/workspaces/' + ws.id + '/commands').send({ requestId: 'r-' + Math.random().toString(36).slice(2), expectedRevision: ws.revision, command }); };
    await (await run(buyer.client, { type: 'agent.proposal.confirm', payload: { id: proposal.id } })).ok;
    expect((await run(buyer.client, { type: 'agent.proposal.confirm', payload: { id: proposal.id } })).status).toBe(404);
    const noTier = await run(finance.client, { type: 'agent.proposal.confirm', payload: { id: proposal.id } });
    expect(noTier.status).toBe(403); expect(noTier.body.error.message).toContain('ai:write:high');
    grantHigh = true;
    const noPassword = await run(finance.client, { type: 'agent.proposal.confirm', payload: { id: proposal.id } });
    expect(noPassword.status).toBe(403); expect(noPassword.body.error.code).toBe('REAUTH_REQUIRED');
    const runWith = async (client: any, command: any, password: string) => { const ws = await read(client); return client.post('/api/mist/workspaces/' + ws.id + '/commands').send({ requestId: 'r-' + Math.random().toString(36).slice(2), expectedRevision: ws.revision, command, reauth: { password }, signature: TEST_SIGNATURE }); };
    const wrong = await runWith(finance.client, { type: 'agent.proposal.confirm', payload: { id: proposal.id } }, 'not-the-password');
    expect(wrong.status).toBe(403); expect(wrong.body.error.code).toBe('REAUTH_FAILED');
    expect((await read(finance.client)).state.payables.settlements[0].state).toBe('pending');
    const previousRevision = (await read(finance.client)).revision;
    const confirmationRequest = { requestId: randomUUID(), expectedRevision: previousRevision, command: { type: 'agent.proposal.confirm', payload: { id: proposal.id } }, signature: TEST_SIGNATURE };
    const confirmRoute = '/api/mist/workspaces/' + finance.workspace.id + '/commands';
    const confirmed = await finance.client.post(confirmRoute).send({ ...confirmationRequest, reauth: { password: 'local-reauth-secret' } }).expect(200);
    const replay = await finance.client.post(confirmRoute).send(confirmationRequest).expect(200);
    expect(replay.body).toMatchObject({ replayed: true, receipt: confirmed.body.receipt, workspace: { revision: confirmed.body.workspace.revision } });
    await buyer.client.post(confirmRoute).send(confirmationRequest).expect(404);
    expect(JSON.stringify(await local.database.mistCommandReceipt.findMany({ where: { workspaceId: finance.workspace.id } }))).not.toContain('local-reauth-secret');
    const confirmationReceipt = await local.database.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId: finance.workspace.id, requestId: agentAuditReceiptId(confirmed.body.receipt.requestId) } } });
    expect(confirmationReceipt.result[AGENT_AUDIT_FIELD]).toMatchObject({ actor: { id: 'demo-finance' }, source: 'human_confirmation', phase: 'confirmed', agentSessionId: finance.sessionId, proposalId: proposal.id, command: confirm, trigger: { type: 'agent.proposal.confirm', payload: { id: proposal.id } } });
    expect(confirmationReceipt.result[AGENT_AUDIT_FIELD].changes).toContainEqual({ path: ['k:payables', 'k:settlements', 'i:' + settlement.id, 'k:state'], operation: 'replace', before: 'pending', after: 'confirmed' });
    expect(JSON.stringify(confirmed.body)).not.toContain(AGENT_AUDIT_FIELD);
    state = (await read(finance.client)).state;
    expect(state.payables.settlements[0].state).toBe('confirmed');
    expect(state.agentProposals.find((p: any) => p.id === proposal.id).state).toBe('confirmed');
    expect((await finance.tool('bambook_execute', confirmArgs)).structuredContent).toMatchObject({ status: 'confirmed', replayed: true, summary: proposed.summary });
    expect((await run(finance.client, { type: 'agent.proposal.confirm', payload: { id: proposal.id } })).status).toBe(404);
    // 第二个提议被本人拒绝：业务不变。
    const overInvoice = { type: 'payable.bill.register', payload: { supplierId: po.supplierId, invoiceNo: 'VAT-1', invoiceDate: '2026-10-10', currency: 'CNY', amount: 111600, taxAmount: 0, lines: [{ purchaseId: po.id, amount: 111600 }], due: '2026-11-30', dueBasis: '合同' } };
    const blocked = await finance.tool('bambook_execute', { workspaceId: finance.workspace.id, command: overInvoice });
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0].text).toContain('待关联结算');
    const bill = { ...overInvoice, payload: { ...overInvoice.payload, amount: 110670, lines: [{ purchaseId: po.id, amount: 110670, settlementId: settlement.id }] } };
    const billArgs = { workspaceId: finance.workspace.id, command: bill, requestId: 'finance-bill-once' };
    expect((await finance.tool('bambook_execute', billArgs)).structuredContent.status).toBe('awaiting_confirmation');
    const second = (await read(finance.client)).state.agentProposals.find((p: any) => p.state === 'pending');
    const rejected = await run(finance.client, { type: 'agent.proposal.reject', payload: { id: second.id, note: '发票还没收到' } });
    expect(rejected.status).toBe(200);
    const rejectionReceipt = await local.database.mistCommandReceipt.findUnique({ where: { workspaceId_requestId: { workspaceId: finance.workspace.id, requestId: agentAuditReceiptId(rejected.body.receipt.requestId) } } });
    expect(rejectionReceipt.result[AGENT_AUDIT_FIELD]).toMatchObject({ source: 'human_rejection', phase: 'rejected', agentSessionId: finance.sessionId, proposalId: second.id, command: { type: 'agent.proposal.reject' } });
    expect(JSON.stringify(rejected.body)).not.toContain(AGENT_AUDIT_FIELD);
    state = (await read(finance.client)).state;
    expect(state.payables.bills.filter((b: any) => b.lines.some((l: any) => l.purchaseId === po.id))).toHaveLength(0);
    expect(state.agentProposals.find((p: any) => p.id === second.id)).toMatchObject({ state: 'rejected', note: '发票还没收到' });
    expect((await finance.tool('bambook_execute', billArgs)).structuredContent).toMatchObject({ status: 'rejected', replayed: true });
  });

  it('read-only delegation and non-finance roles stay within their limits', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const reader = await as(app, 'demo-buyer', 'read');
    const po = reader.workspace.state.fulfillment.purchases[0];
    const denied = await reader.tool('bambook_preview', { workspaceId: reader.workspace.id, command: { type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: ['x'] } } });
    expect(denied.content[0].text).toContain('只读委托');
    const qc = await as(app, 'demo-qc');
    const noScope = await qc.tool('bambook_preview', { workspaceId: qc.workspace.id, command: { type: 'payable.settlement.submit', payload: { purchaseId: po.id, receiptIds: ['x'] } } });
    expect(noScope.isError).toBe(true);
    const unknown = await qc.tool('bambook_execute', { workspaceId: qc.workspace.id, command: { type: 'payable.anything', payload: {} } });
    expect(unknown.content[0].text).toContain('未知命令');
    expect((await qc.tool('bambook_execute', { workspaceId: qc.workspace.id, command: { type: 'files.add', payload: {} } })).content[0].text).toContain('不能经接口执行');
  });
});

describe('命令目录与敏感分级', () => {
  it('is generated from the current source and classifies money, approval, deletion and outbound commands as confirm', () => {
    expect(() => execFileSync('node', [path.resolve(__dirname, '../../../scripts/gen-mist-command-catalog.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow();
    const payload = (type: string) => MIST_COMMAND_CATALOG.find(c => c.type === type)?.payload ?? '';
    // 联合 payload 收齐全部分支：付款申请须能看到预付、结算预付与按票据三种用法。
    for (const purpose of ['prepayment', 'settlement', 'bill']) expect(payload('payable.request.submit')).toContain(`purpose: '${purpose}'`);
    expect(payload('email.server.send.begin')).toContain(`mode: 'retry'`);
    const via = (type: string) => agentCommandSensitivity(type);
    for (const type of ['payable.payment.register', 'payable.request.decide', 'payable.bill.register', 'payable.settlement.confirm', 'finance.receivable.confirm', 'funding.release', 'platform.credit.issue', 'order.governance.decide', 'member.groups.set', 'teamScope.save', 'market.quotation.delete'].filter(t => MIST_COMMAND_CATALOG.some(c => c.type === t) || t === 'market.quotation.delete')) expect([type, via(type)]).toEqual([type, 'confirm']);
    // 中风险与未登记（按高）命令只能建提议；只有低风险可直接执行。
    for (const type of ['payable.settlement.submit', 'development.saveDraft', 'market.quotation.save', 'fulfillment.procurement.save', 'customer.update', 'order.create', 'market.quotation.convert']) expect([type, via(type)]).toEqual([type, 'confirm']);
    for (const type of ['calendar.save', 'crm.followUp.save', 'email.flag', 'task.complete', 'market.quotation.feedback.add']) expect([type, via(type)]).toEqual([type, 'normal']);
    for (const entry of MIST_COMMAND_CATALOG) if (via(entry.type) === 'normal') expect([entry.type, agentCommandRisk(entry.type)]).toEqual([entry.type, 'low']);
    expect(via('files.add')).toBe('blocked');
    expect(via('email.server.sync')).toBe('blocked');
    expect(via('agent.proposal.confirm')).toBe('blocked');
  });
});

describe('M1 计税依据：退税预演与提议说明', () => {
  it('without sensitive:tax_base: filing / approving / receiving are refused, and previews, proposal summaries and audit input of other rebate commands hide amounts', async () => {
    const local = createMistLocalRuntime({ directory });
    // 本用例以财务身份办理，再撤去 sensitive:tax_base 复现“有退税办理权、无计税依据”的账号。
    let strip = false; const authorize = local.authorize;
    local.authorize = async (db, prior, permission) => {
      if (strip && permission === 'sensitive:tax_base') throw new MistApiError('FORBIDDEN', '当前账号没有执行此操作的权限', 403);
      if (prior.userId === 'demo-reviewer' && !strip) {
        const current = await authorize(db, prior, undefined);
        return { ...current, permissions: [...new Set([...(current.permissions || []), 'tax:approve', 'sensitive:tax_base'])] };
      }
      const current = await authorize(db, prior, permission);
      return strip ? { ...current, permissions: (current.permissions || []).filter(scope => scope !== 'sensitive:tax_base') } : current;
    };
    const app = createMistServer(undefined, { local });
    const finance = await as(app, 'demo-finance');
    const director = await as(app, 'demo-reviewer');
    const read = async () => (await finance.client.get('/api/mist/workspaces/' + finance.workspace.id).expect(200)).body.workspace;
    // 退税核准须当场手写签字（mistSignatures）且须满足制单/核准职责分离（SoD）；其余命令不附签字。
    const run = async (command: any, caller = finance) => { const ws = await read(); return caller.client.post('/api/mist/workspaces/' + ws.id + '/commands').send({ requestId: 'r-' + randomUUID(), expectedRevision: ws.revision, command, ...(command.type === 'rebate.claim.approve' ? { signature: TEST_SIGNATURE } : {}) }); };
    const ws = await read();
    const customs = ws.state.fulfillment.customs.find((c: any) => ws.state.fulfillment.shipments.find((s: any) => s.id === c.shipmentId)?.state === 'departed');
    const { rebateCandidateBills } = await import('../shared/mistExportRebate'), { platformBusinessDate } = await import('../shared/mistPlatform'), today = platformBusinessDate(new Date().toISOString());
    const file = { type: 'rebate.claim.file', payload: { customsId: customs.id, billIds: rebateCandidateBills(ws.state, customs).map((b: any) => b.id), filedAt: today, batchRef: 'SB-PREVIEW' } };
    const leaked = (value: unknown) => /\d[\d,]*\.\d{2} CNY/.test(JSON.stringify(value));
    const first = await finance.tool('bambook_preview', { workspaceId: ws.id, command: file }); if (!first.structuredContent) throw new Error(first.content?.[0]?.text);
    // 持码人的预演含金额（对照）
    expect(leaked((await finance.tool('bambook_preview', { workspaceId: ws.id, command: file })).structuredContent.events)).toBe(true);
    strip = true;
    // 1. 申报 / 核准 / 勾稽另须 sensitive:tax_base：预演与页面命令都拒绝
    const filePreview = await finance.tool('bambook_preview', { workspaceId: ws.id, command: file });
    expect(filePreview.isError).toBe(true); expect(filePreview.content[0].text).toContain('计税依据'); expect(leaked(filePreview)).toBe(false);
    expect((await run(file)).status).toBe(403);
    strip = false;
    expect((await run(file)).status).toBe(200);
    const claim = (await read()).state.exportRebate.claims.find((c: any) => c.batchRef === 'SB-PREVIEW');
    expect((await run({ type: 'finance.importReceipts', payload: { receipts: [{ date: today, payer: '国家金库', amount: 26000, currency: 'CNY', ref: '退税' }] } })).status).toBe(200);
    const receipt = (await read()).state.receipts.find((r: any) => r.payer === '国家金库');
    expect((await run({ type: 'rebate.claim.approve', payload: { id: claim.id, date: today, amount: claim.expected, ref: '核准' } }, director)).status).toBe(200);
    expect((await run({ type: 'rebate.claim.receive', payload: { id: claim.id, receiptId: receipt.id, amount: 1000 } })).status).toBe(200);
    const entry = (await read()).state.exportRebate.claims.find((c: any) => c.id === claim.id).receipts[0];
    strip = true;
    for (const command of [{ type: 'rebate.claim.approve', payload: { id: claim.id, date: today, amount: 1, ref: 'x' } }, { type: 'rebate.claim.receive', payload: { id: claim.id, receiptId: receipt.id, amount: 1 } }]) {
      const res = await run(command); expect(res.status).toBe(403); expect(leaked(res.body)).toBe(false);
    }
    // 2. 未加门槛的退税命令（冲回勾稽）：预演事件、提议说明、Agent 审计原始填写都脱敏
    const reverse = { type: 'rebate.claim.reverseReceipt', payload: { id: claim.id, entryId: entry.id, reason: '勾错流水' } };
    const preview = (await finance.tool('bambook_preview', { workspaceId: ws.id, command: reverse })).structuredContent;
    expect(preview.events.join('')).toContain('已隐藏'); expect(leaked(preview)).toBe(false);
    const proposed = (await finance.tool('bambook_execute', { workspaceId: ws.id, command: reverse, requestId: 'reverse-once' })).structuredContent;
    expect(proposed.status).toBe('awaiting_confirmation'); expect(leaked(proposed.summary)).toBe(false);
    const proposal = (await read()).state.agentProposals.find((p: any) => p.command.type === 'rebate.claim.reverseReceipt');
    expect(proposal.summary.join('')).toContain('已隐藏'); expect(leaked(proposal)).toBe(false);
    const auditCall = await finance.tool('bambook_audit', { workspaceId: ws.id, requestId: 'mcp-reverse-once', includeCommand: true }); if (!auditCall.structuredContent) throw new Error(auditCall.content?.[0]?.text); const audit = auditCall.structuredContent;
    expect(leaked(audit)).toBe(false);
    // 说明在不持码人预演时生成，入库的就是脱敏文字，持码人也看不到原金额（不会再从库里带出）。
    strip = false;
    expect((await read()).state.agentProposals.find((p: any) => p.id === proposal.id).summary.join('')).toContain('已隐藏');
  });
});

describe('External Agent confirmation uses the proposed source version',()=>{
  async function proposalFixture(){
    const app=createMistServer(undefined,{local:createMistLocalRuntime({directory})});
    const {client,workspace,tool}=await as(app,'demo-sales');
    const customer=workspace.state.customers.find((c:any)=>c.ownerId==='demo-sales')!;
    expect(customer).toBeDefined();
    const command={type:'customer.update',payload:{id:customer.id,patch:{terms:'T/T 30% 预付'}}};
    const sourceRevision=workspace.revision;
    const result=await tool('bambook_execute',{workspaceId:workspace.id,command});
    expect(result.isError).not.toBe(true);expect(result.structuredContent.status).toBe('awaiting_confirmation');
    const base='/api/mist/workspaces/'+workspace.id;
    const current=async()=>(await client.get(base).expect(200)).body.workspace;
    const run=async(command:any)=>client.post(base+'/commands').send({requestId:randomUUID(),expectedRevision:(await current()).revision,command});
    const id=result.structuredContent.receipt.result.id;
    const createdProposal=(await current()).state.agentProposals.find((p:any)=>p.id===id);
    expect(createdProposal.taskId).toBeUndefined();
    expect(createdProposal.sourceRevision).toBe(sourceRevision);
    return{client,base,current,run,id,customer,sourceRevision};
  }
  it('refuses confirmation after another writer changes the same proposed customer field',async()=>{
    const f=await proposalFixture();
    expect((await f.run({type:'customer.update',payload:{id:f.customer.id,patch:{terms:'T/T 50% 预付'}}})).status).toBe(200);
    const before=await f.current();expect(before.state.customers.find((c:any)=>c.id===f.customer.id).terms).toBe('T/T 50% 预付');
    const response=await f.run({type:'agent.proposal.confirm',payload:{id:f.id}});
    expect(response.status).toBe(409);expect(response.body.error.code).toBe('REVISION_CONFLICT');
    const after=await f.current();expect(after.revision).toBe(before.revision);
    expect(after.state.customers.find((c:any)=>c.id===f.customer.id).terms).toBe('T/T 50% 预付');
    expect(after.state.agentProposals.find((p:any)=>p.id===f.id).state).toBe('pending');
  });
  it('allows an unrelated update, but a second confirmation cannot execute the proposal again',async()=>{
    const f=await proposalFixture();
    expect((await f.run({type:'calendar.save',payload:{title:'独立日程',date:'2026-11-05',time:'10:00',note:''}})).status).toBe(200);
    expect((await f.run({type:'agent.proposal.confirm',payload:{id:f.id}})).status).toBe(200);
    const before=await f.current();
    expect((await f.run({type:'agent.proposal.confirm',payload:{id:f.id}})).status).toBe(404);
    const after=await f.current();expect(after.revision).toBe(before.revision);expect(after.state.events).toEqual(before.state.events);
    expect(after.state.customers.find((c:any)=>c.id===f.customer.id).terms).toBe('T/T 30% 预付');
  });
  it('never executes a rejected proposal',async()=>{
    const f=await proposalFixture();
    expect((await f.run({type:'agent.proposal.reject',payload:{id:f.id}})).status).toBe(200);
    const before=await f.current();expect((await f.run({type:'agent.proposal.confirm',payload:{id:f.id}})).status).toBe(404);
    const after=await f.current();expect(after.revision).toBe(before.revision);
    expect(after.state.customers).toEqual(before.state.customers);expect(after.state.agentProposals.find((p:any)=>p.id===f.id).state).toBe('rejected');
  });
});

describe('proposal fallback summary', () => {
  it('turns a document generation into a proposal without a preview, named by the document and the order, and produces nothing before the owner confirms', async () => {
    const local = createMistLocalRuntime({ directory });
    const app = createMistServer(undefined, { local });
    const { client, workspace, tool } = await as(app, 'demo-sales');
    const order = workspace.state.orders.find((o: any) => o.state === 'approved') ?? workspace.state.orders[0];
    const command = { type: 'order.document.generate', payload: { orderId: order.id, kind: 'PI' } };
    const filesBefore = workspace.state.files.length;
    const preview = await tool('bambook_preview', { workspaceId: workspace.id, command });
    expect(preview.isError).toBeUndefined();
    expect(preview.structuredContent).toMatchObject({ via: 'confirm', previewUnsupported: true });
    const first = await tool('bambook_execute', { workspaceId: workspace.id, command, requestId: 'pi-1' });
    expect(first.isError).toBeUndefined();
    expect(first.structuredContent).toMatchObject({ status: 'awaiting_confirmation', summary: [`生成PI（形式发票）：${order.code}`, '确认后生成正式文件'] });
    const after = (await client.get('/api/mist/workspaces/' + workspace.id).expect(200)).body.workspace;
    expect(after.state.files.length).toBe(filesBefore);
    expect(after.state.agentProposals.filter((p: any) => p.state === 'pending')).toHaveLength(1);
    expect((await tool('bambook_execute', { workspaceId: workspace.id, command, requestId: 'pi-1' })).structuredContent).toMatchObject({ status: 'awaiting_confirmation', replayed: true });
  });

  it('names the business action instead of the internal command', async () => {
    const { proposalFallbackSummary } = await import('./agentMcp');
    expect(proposalFallbackSummary({ type: 'task.save', payload: { title: '跟进面料确认', due: '2026-11-08' } })).toBe('保存待办：跟进面料确认');
    expect(proposalFallbackSummary({ type: 'fulfillment.unknownThing', payload: {} })).toBe('办理履约');
    const { commandLabel } = await import('./agentCommandLabel');
    expect(commandLabel({ type: 'order.document.generate', payload: { orderId: 'o', kind: 'SC' } })).toBe('生成SC（销售合同）');
    expect(commandLabel({ type: 'fulfillment.documents.generate', payload: { shipmentId: 's', type: 'PL' } })).toBe('生成PL（装箱单）');
    expect(commandLabel({ type: 'email.move', payload: {} })).toBe('移动邮件');
    expect(commandLabel({})).toBe('业务操作');
  });
});


it('identifies stale order lines after a real preview conflict without upgrading the revision',async()=>{
  const preview=vi.fn().mockRejectedValueOnce(new MistApiError('REVISION_CONFLICT','业务已更新',409))
    .mockResolvedValueOnce({revision:63,events:[]});
  const agentTaskExpectedRevision=vi.fn()
    .mockResolvedValueOnce({revision:57,staleOrderLineIds:['line-trousers','line-waistcoat']})
    .mockResolvedValueOnce({revision:63,staleOrderLineIds:[]});
  const repo={
    getForAgent:vi.fn().mockResolvedValue({workspace:{revision:63}}),
    agentTaskExpectedRevision,
    preview,
  } as unknown as McpRepository;
  const actor={actorKind:'agent',agentMode:'operate'} as any;
  const request={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'bambook_preview',arguments:{
    workspaceId:'workspace',expectedRevision:63,command:{type:'order.governance.saveDraft',payload:{orderId:'order'}},
  }}};
  const conflict=await handleMcpMessage(repo,actor,request,()=> '预演未完成') as any;
  expect(conflict.result.isError).toBe(true);
  expect(conflict.result.content[0].text).toContain('只重读订单不会刷新订单行版本');
  expect(conflict.result.content[0].text).toContain('{"type":"order_line","id":"line-trousers"}');
  expect(preview.mock.calls[0][2].expectedRevision).toBe(57);
  const retried=await handleMcpMessage(repo,actor,{...request,id:2},()=> '预演未完成') as any;
  expect(retried.result.structuredContent.revision).toBe(63);
  expect(preview.mock.calls[1][2].expectedRevision).toBe(63);
});

describe('MCP 全部 14 个工具严格参数白名单校验、错误归类与 bmc1_ 绑定', () => {
  it('enforces additionalProperties: false on all 14 tool schemas and rejects misspelled arguments with allowed key hints', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { rpc, workspace, tool } = await as(app, 'local-operator', 'operate');
    const tools = (await rpc('tools/list')).result.tools as Array<{ name: string; inputSchema: { additionalProperties?: boolean } }>;
    expect(tools).toHaveLength(13);
    expect(tools.some(t => t.name === 'bambook_task')).toBe(false);
    for (const entry of [...tools, ...taskMcpTools()]) {
      expect(entry.inputSchema.additionalProperties, `${entry.name} missing additionalProperties:false`).toBe(false);
    }

    const badQuery = await tool('bambook_query', { workspaceId: workspace.id, keyword: 'SO-1' });
    expect(badQuery.isError).toBe(true);
    expect(badQuery.content[0].text).toContain('keyword');
    expect(badQuery.content[0].text).toContain('bambook_query');
    expect(badQuery.content[0].text).toContain('q');

    const badManual = await tool('bambook_manual', { query: '退税', workspaceId: workspace.id });
    expect(badManual.isError).toBe(true);
    expect(badManual.content[0].text).toContain('workspaceId');
    expect(badManual.content[0].text).toContain('currentView');

    const badCommandTopLevel = await tool('bambook_preview', {
      workspaceId: workspace.id,
      command: { type: 'calendar.save', payload: {}, title: '错放顶层' },
    });
    expect(badCommandTopLevel.isError).toBe(true);
    expect(badCommandTopLevel.content[0].text).toContain('command.payload');
  });

  it('does not misclassify an internal repository TypeError as a missing command payload field', async () => {
    const repo = {
      getForAgent: vi.fn().mockResolvedValue({ workspace: { revision: 1, state: {} } }),
      preview: vi.fn().mockRejectedValueOnce(new TypeError('db connection pool is undefined')),
    } as unknown as McpRepository;
    const actor = { actorKind: 'agent', agentMode: 'operate' } as any;
    const res = await handleMcpMessage(
      repo,
      actor,
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: 'ws', command: { type: 'calendar.save', payload: {} } } } },
      () => '操作未完成，请稍后重试',
    ) as any;
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toBe('操作未完成，请稍后重试');
    expect(res.result.content[0].text).not.toContain('缺少必填字段');
  });

  it('does not inject workspaceId into bambook_manual on bmc1_ task control MCP connections', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const client = request.agent(app);
    await client.get('/api/mist/session').expect(200);
    await client.post('/api/mist/session').send({ profileId: 'local-operator' }).expect(200);
    const workspace = (await client.get('/api/mist/workspaces/default').expect(200)).body.workspace;
    const identity = (await client.post(`/api/mist/workspaces/${workspace.id}/agent-identities`).send({ id: randomUUID(), name: '任务助手', ownerId: 'local-operator', mode: 'read' }).expect(201)).body;
    await client.post(`/api/mist/workspaces/${workspace.id}/agent-identities/${identity.id}/issue`).send({ requestId: randomUUID(), version: identity.version }).expect(200);
    const task = (await client.post(`/api/mist/workspaces/${workspace.id}/agent-tasks`).send({ requestId: randomUUID(), identityId: identity.id, name: '查手册', instructions: '查退税步骤', executor: 'external' }).expect(201)).body.item;
    const issued = (await client.post(`/api/mist/workspaces/${workspace.id}/agent-tasks/${task.id}/issue`).send({ requestId: randomUUID(), version: task.version }).expect(200)).body;
    const controlToken = (issued.connection?.token ?? issued.token) as string;
    expect(controlToken.startsWith('bmc1_')).toBe(true);

    const init = await request(app).post('/api/mist/mcp').set('Authorization', `Bearer ${controlToken}`).send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }).expect(200);
    const sessionId = init.headers['mcp-session-id'];
    expect(sessionId).toBeTruthy();

    const manual = await request(app).post('/api/mist/mcp').set('Authorization', `Bearer ${controlToken}`).set('Mcp-Session-Id', sessionId).send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bambook_manual', arguments: { query: '退税 专票' } } }).expect(200);
    expect(manual.body.result.isError).toBeUndefined();
    expect(manual.body.result.structuredContent.guides.length).toBeGreaterThan(0);
  });
});

describe('bambook_fabric_cost_calc 确定性算价与租户/权限隔离', () => {
  const syntheticStandard = {
    id: 'std-synth-1',
    supplierName: '合成测试染织厂 A',
    version: 1,
    active: true,
    effectiveFrom: '2026-10-01',
    orderTiers: [
      {
        id: 'tier-1',
        label: '≤2色 · 标准单',
        colorCondition: { maxColors: 2 },
        minMeters: 500,
        processingAdjustment: 0,
        normalYieldFactor: 1.15,
        specialFiberYieldFactors: { fiber_s: 1.25 },
      },
    ],
    baseFeeMatrix: {
      primaryFiberThreshold: 60,
      primaryFiberKeys: ['fiber_a'],
      yarnCountTiers: [
        { yarnCount: 10, highTierFee: 20, blendTierFee: 15 },
        { yarnCount: 20, highTierFee: 30, blendTierFee: 25 },
      ],
    },
    weightRules: {
      baseMinGsm: 400,
      baseMaxGsm: 500,
      heavyTiers: [{ minGsm: 501, maxGsm: 900, feeDelta: 10 }],
      manualReviewAboveGsm: 800,
    },
    selvedgeTextFee: 2,
    seriesAddons: [{ id: 'ser-1', name: '合成系列 Alpha', feePerMeter: 5 }],
    specialBlendAddons: [
      {
        id: 'blend-1',
        name: '主纤维A+特种纤维S',
        primaryFiberKey: 'fiber_a',
        secondaryFiberKey: 'fiber_s',
        tiers: [{ ratioPercent: 10, feeDelta: 5 }, { ratioPercent: 20, feeDelta: 10 }],
      },
    ],
    finishAddons: [
      { id: 'fin-1', name: '固定整理 I', kind: 'fixed' as const, feePerMeter: 4 },
      { id: 'fin-2', name: '复合百分比整理', kind: 'percent' as const, percent: 10, requiresBackingMaterialPrice: true },
    ],
    updatedAt: '2026-10-01T00:00:00Z',
    updatedBy: '系统测试',
  };
  const syntheticMaterials = [
    { id: 'mat-a', name: '主纤维 A', fiberKey: 'fiber_a', pricePerKg: 100, currency: 'CNY' as const, updatedAt: '2026-10-01T00:00:00Z', updatedBy: '系统测试' },
    { id: 'mat-s', name: '特种纤维 S', fiberKey: 'fiber_s', isSpecialFiber: true, pricePerKg: 500, currency: 'CNY' as const, updatedAt: '2026-10-01T00:00:00Z', updatedBy: '系统测试' },
  ];

  it('guides maintenance when company has no configured standards, then computes deterministic breakdown & supplier deviation', async () => {
    const local = createMistLocalRuntime({ directory });
    const app = createMistServer(undefined, { local });
    const { workspace, tool } = await as(app, 'local-operator', 'read');

    const emptyRes = await tool('bambook_fabric_cost_calc', {
      workspaceId: workspace.id,
      meterWeightGsm: 500,
      yarnCount: 20,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    });
    expect(emptyRes.isError).toBe(true);
    expect(emptyRes.content[0].text).toContain('核价标准配置');

    // 写入本公司私密原料参考价与核价标准（纯合成数据）
    const state = structuredClone(workspace.state);
    state.platform.fabricCostMaterials = syntheticMaterials;
    state.platform.fabricCostStandards = [syntheticStandard];
    await local.database.$transaction(db => db.mistWorkspace.update({ where: { id: workspace.id }, data: { state } }));

    // 500g/m, 20支, 1色, 1000米, 80% fiber_a (100, 1.15) + 20% fiber_s (500, 1.25)
    // raw_a = 0.5 * 0.8 * 100 * 1.15 = 46, raw_s = 0.5 * 0.2 * 500 * 1.25 = 62.5 -> raw = 108.5
    // processing = base 30 + blend(20%->10) + selvedge 2 + fin-1(4) = 46 -> baseExFactory = 154.5
    // supplierQuoteCny = 169.95 -> +10%
    const calc = await tool('bambook_fabric_cost_calc', {
      workspaceId: workspace.id,
      meterWeightGsm: 500,
      yarnCount: 20,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [
        { fiberKey: 'fiber_a', ratioPercent: 80 },
        { fiberKey: 'fiber_s', ratioPercent: 20 },
      ],
      hasSelvedgeText: true,
      finishAddonIds: ['fin-1'],
      supplierQuoteCny: 169.95,
    });
    expect(calc.isError).toBeUndefined();
    expect(calc.structuredContent.standard).toMatchObject({ id: 'std-synth-1', supplierName: '合成测试染织厂 A', version: 1 });
    expect(calc.structuredContent.result).toMatchObject({
      rawMaterialCostCny: 108.5,
      baseProcessingFee: 30,
      specialBlendFee: 10,
      selvedgeFee: 2,
      fixedFinishTotal: 4,
      totalProcessingFeeCny: 46,
      finalExFactoryPriceCny: 154.5,
      needsManualReview: false,
      quoteComparison: {
        supplierQuoteCny: 169.95,
        finalPriceCny: 154.5,
        deviationAmount: 15.45,
        deviationPercent: 10,
        status: 'higher',
        label: '偏高 +10.00%',
      },
    });

    const bound = taskMcpTools().find(t => t.name === 'bambook_fabric_cost_calc')!;
    expect(bound.annotations).toEqual({ readOnlyHint: true });
    expect(bound.inputSchema.required).not.toContain('workspaceId');
  });

  it('strictly rejects callers without pricing:read with 403 and leaks no private standards', async () => {
    const repo = {
      getForAgent: vi.fn().mockResolvedValue({
        workspace: {
          id: 'ws-private',
          name: '私有租户',
          revision: 3,
          state: { platform: { fabricCostStandards: [syntheticStandard], fabricCostMaterials: syntheticMaterials } },
        },
        actor: { userId: 'u-no-pricing', permissions: ['orders:read'] },
      }),
    } as unknown as McpRepository;
    const caller = { userId: 'u-no-pricing', permissions: ['orders:read'] } as any;
    const describeErr = (error: unknown) => (error instanceof MistApiError ? `${error.status} ${error.message}` : '未知错误');
    const res = await handleMcpMessage(
      repo,
      caller,
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'bambook_fabric_cost_calc',
          arguments: {
            workspaceId: 'ws-private',
            meterWeightGsm: 500,
            yarnCount: 20,
            colorCount: 1,
            orderMeters: 1000,
            compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
          },
        },
      },
      describeErr,
    ) as any;
    expect(res.result.isError).toBe(true);
    expect(res.result.structuredContent).toBeUndefined();
    expect(res.result.content[0].text).toContain('403');
    expect(res.result.content[0].text).toContain('无权');
    expect(res.result.content[0].text).not.toContain('合成测试染织厂 A');
  });
});

describe('MCP 14 tools self-healing error guidance', () => {
  const describeErr = (error: unknown) => (error instanceof MistApiError ? `${error.status} ${error.message}` : '未知错误');
  const actor = { userId: 'u-1', actorKind: 'agent', permissions: ['pricing:read', 'orders:read'], agentMode: 'operate', agentSessionId: 's-1' } as any;
  const repo = {
    list: vi.fn().mockResolvedValue([{ id: 'ws-1', name: '演示公司', revision: 7 }]),
    getForAgent: vi.fn().mockResolvedValue({
      workspace: { id: 'ws-1', name: '演示公司', revision: 7, state: { platform: { fabricCostStandards: [], fabricCostMaterials: [] } } },
      actor,
    }),
    preview: vi.fn().mockRejectedValue(new MistApiError('REVISION_CONFLICT', '记录已更新', 409)),
    execute: vi.fn(),
    receipt: vi.fn(),
    mailReceivingViews: vi.fn().mockResolvedValue([]),
    mailStateViews: vi.fn().mockResolvedValue([]),
    agentAudits: vi.fn().mockResolvedValue({ items: [] }),
    agentAudit: vi.fn().mockResolvedValue({}),
    fileText: vi.fn().mockRejectedValue(new RangeError('cursor 无效')),
    getAgentTask: vi.fn(),
    agentTaskRuntime: vi.fn(),
  } as unknown as McpRepository;

  const invoke = async (name: string, args: Record<string, unknown>) => {
    const res = await handleMcpMessage(repo, actor, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, describeErr) as any;
    return res.result;
  };

  it('guides external agents to fix tool names, param typos, plural object types, single-order batch calls, unknown commands, empty prefixes, and calc/audit/task/preview errors in one turn', async () => {
    // 1. Unknown tool lists available tools
    const badTool = await invoke('bambook_nonexistent', {});
    expect(badTool.isError).toBe(true);
    expect(badTool.content[0].text).toContain('可用工具');
    expect(badTool.content[0].text).toContain('bambook_query');

    // 2. Common param typos show exact replacement hint
    const typoQuery = await invoke('bambook_query', { workspaceId: 'ws-1', query: 'SO-1' });
    expect(typoQuery.isError).toBe(true);
    expect(typoQuery.content[0].text).toContain('query→q');

    // 3. Missing workspaceId directs caller to bambook_workspaces
    const noWs = await invoke('bambook_query', {});
    expect(noWs.isError).toBe(true);
    expect(noWs.content[0].text).toContain('bambook_workspaces');

    // 4. Plural type in bambook_query / bambook_get / bambook_related suggests singular enum
    const pluralType = await invoke('bambook_query', { workspaceId: 'ws-1', type: 'orders' });
    expect(pluralType.isError).toBe(true);
    expect(pluralType.content[0].text).toContain('是否指 order');
    const pluralBom = await invoke('bambook_query', { workspaceId: 'ws-1', type: 'boms' });
    expect(pluralBom.isError).toBe(true);
    expect(pluralBom.content[0].text).toContain('是否指 bom');
    const initRes = await handleMcpMessage(repo, actor, { jsonrpc: '2.0', id: 99, method: 'initialize', params: {} }, describeErr) as any;
    expect(initRes.result.instructions).toContain('待我确认 / 审批与放行');
    expect(initRes.result.instructions).not.toContain('接着完成');

    // 5. Single order id in bambook_get_orders directs to bambook_get
    const singleBatch = await invoke('bambook_get_orders', { workspaceId: 'ws-1', ids: ['SO-001'] });
    expect(singleBatch.isError).toBe(true);
    expect(singleBatch.content[0].text).toContain('bambook_get(type="order"');

    // 6. bambook_commands unmatched prefix returns availablePrefixes
    const noPrefix = await invoke('bambook_commands', { prefix: 'nonexistent.' });
    expect(noPrefix.isError).toBeUndefined();
    expect(noPrefix.structuredContent.commands).toEqual([]);
    expect(noPrefix.structuredContent.availablePrefixes).toContain('order.');
    expect(noPrefix.structuredContent.hint).toContain('availablePrefixes');

    // 7. bambook_manual unmatched query returns retry hint
    const noManual = await invoke('bambook_manual', { query: 'zzzz_unmatched_xyz_999' });
    expect(noManual.isError).toBeUndefined();
    expect(noManual.structuredContent.guides).toEqual([]);
    expect(noManual.structuredContent.hint).toContain('面料核价');

    // 8. Unknown command suggests nearby commands and prefix query
    const badCmd = await invoke('bambook_preview', { workspaceId: 'ws-1', command: { type: 'order.creat', payload: {} } });
    expect(badCmd.isError).toBe(true);
    expect(badCmd.content[0].text).toContain('order.create');
    expect(badCmd.content[0].text).toContain('bambook_commands(prefix="order.")');

    // 9. Out-of-range expectedRevision reveals current revision
    const badRev = await invoke('bambook_preview', { workspaceId: 'ws-1', expectedRevision: 99, command: { type: 'order.create', payload: {} } });
    expect(badRev.isError).toBe(true);
    expect(badRev.content[0].text).toContain('当前最新 revision 为 7');

    // 10. Generic REVISION_CONFLICT on preview guides re-reading via bambook_get
    const revConflict = await invoke('bambook_preview', { workspaceId: 'ws-1', command: { type: 'order.create', payload: {} } });
    expect(revConflict.isError).toBe(true);
    expect(revConflict.content[0].text).toContain('bambook_get');
    expect(revConflict.content[0].text).toContain('revision=7');

    // 10b. Generic REVISION_CONFLICT on execute (normal path) reuses the same self-healing hint
    (repo.execute as any).mockRejectedValueOnce(new MistApiError('REVISION_CONFLICT', '记录已更新', 409));
    (repo.receipt as any).mockRejectedValueOnce(new MistApiError('NOT_FOUND', 'no prior', 404));
    const execConflict = await invoke('bambook_execute', { workspaceId: 'ws-1', requestId: 'exec-rev-1', command: { type: 'crm.followUp.save', payload: {} } });
    expect(execConflict.isError).toBe(true);
    expect(execConflict.content[0].text).toContain('执行遇到版本冲突');
    expect(execConflict.content[0].text).toContain('bambook_get');
    expect(execConflict.content[0].text).toContain('revision=7');

    // 10c. Execute REVISION_CONFLICT with staleOrderLineIds guides re-reading both order_line and order
    (repo as any).agentTaskExpectedRevision = vi.fn().mockResolvedValueOnce({ revision: 5, staleOrderLineIds: ['ol-stale-1'] });
    (repo.receipt as any).mockRejectedValueOnce(new MistApiError('NOT_FOUND', 'no prior', 404));
    (repo.execute as any).mockRejectedValueOnce(new MistApiError('REVISION_CONFLICT', '业务已更新', 409));
    const execStale = await invoke('bambook_execute', { workspaceId: 'ws-1', requestId: 'exec-rev-2', command: { type: 'crm.followUp.save', payload: {} } });
    expect(execStale.isError).toBe(true);
    expect(execStale.content[0].text).toContain('只重读订单不会刷新订单行版本');
    expect(execStale.content[0].text).toContain('{"type":"order_line","id":"ol-stale-1"}');
    delete (repo as any).agentTaskExpectedRevision;

    // 10d. Confirm-path execute REVISION_CONFLICT (after preview succeeded) also reuses the self-healing hint
    (repo.preview as any).mockResolvedValueOnce({ events: ['创建订单'] });
    (repo.receipt as any).mockRejectedValueOnce(new MistApiError('NOT_FOUND', 'no prior', 404));
    (repo.execute as any).mockRejectedValueOnce(new MistApiError('REVISION_CONFLICT', '并发写入', 409));
    const confirmConflict = await invoke('bambook_execute', { workspaceId: 'ws-1', requestId: 'exec-rev-3', command: { type: 'order.create', payload: {} } });
    expect(confirmConflict.isError).toBe(true);
    expect(confirmConflict.content[0].text).toContain('执行遇到版本冲突');
    expect(confirmConflict.content[0].text).toContain('bambook_get');
    expect(confirmConflict.content[0].text).toContain('revision=7');

    // 11. bambook_fabric_cost_calc missing fields lists exact missing inputs
    const badCalc = await invoke('bambook_fabric_cost_calc', { workspaceId: 'ws-1', meterWeightGsm: -1 });
    expect(badCalc.isError).toBe(true);
    expect(badCalc.content[0].text).toContain('meterWeightGsm');
    expect(badCalc.content[0].text).toContain('compositions');

    // 12. bambook_audit invalid enum lists allowed values
    const badAudit = await invoke('bambook_audit', { workspaceId: 'ws-1', phase: 'invalid' });
    expect(badAudit.isError).toBe(true);
    expect(badAudit.content[0].text).toContain('executed');

    // 13. bambook_file_text invalid maxChars and cursor self-healing
    const badMax = await invoke('bambook_file_text', { workspaceId: 'ws-1', fileId: 'f-1', maxChars: 10 });
    expect(badMax.isError).toBe(true);
    expect(badMax.content[0].text).toContain('200 至 20000');
    const badCursor = await invoke('bambook_file_text', { workspaceId: 'ws-1', fileId: 'f-1', cursor: 'bad' });
    expect(badCursor.isError).toBe(true);
    expect(badCursor.content[0].text).toContain('nextCursor');
  });
});

describe('Wave 31 MCP Streamable HTTP 协议兼容、批量请求、会话关闭与动态工具裁剪', () => {
  it('exempts initialize (single and batch) from hard mcp-protocol-version rejection while rejecting unsupported versions on non-initialize calls', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { token } = await as(app, 'demo-buyer', 'read');

    // 携带更新协议头 2025-11-25 握手时正常降级协商回 2025-06-18
    const singleInit = await request(app)
      .post('/api/mist/mcp')
      .set(HEADER, token)
      .set('MCP-Protocol-Version', '2025-11-25')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'new-sdk', version: '2' } } })
      .expect(200);
    expect(singleInit.body.result.protocolVersion).toBe('2025-06-18');

    // 含 initialize 的 batch 请求同样豁免前置拦截并正常协商
    const batchInit = await request(app)
      .post('/api/mist/mcp')
      .set(HEADER, token)
      .set('MCP-Protocol-Version', '2025-11-25')
      .send([
        { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
      ])
      .expect(200);
    expect(Array.isArray(batchInit.body)).toBe(true);
    expect(batchInit.body).toHaveLength(1);
    expect(batchInit.body[0].result.protocolVersion).toBe('2025-06-18');

    // 非 initialize 请求（单条或 batch）仍严格校验版本头
    await request(app)
      .post('/api/mist/mcp')
      .set(HEADER, token)
      .set('MCP-Protocol-Version', '2025-11-25')
      .send({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
      .expect(400);
    await request(app)
      .post('/api/mist/mcp')
      .set(HEADER, token)
      .set('MCP-Protocol-Version', '2025-11-25')
      .send([{ jsonrpc: '2.0', id: 4, method: 'ping' }])
      .expect(400);
  });

  it('supports JSON-RPC batch arrays, returns 202 for notification-only batches, and rejects empty or oversized batches', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { token } = await as(app, 'demo-buyer', 'read');

    // 混合有效请求、通知、非法项：仅聚合非通知响应，非法项回 -32600
    const mixed = await request(app)
      .post('/api/mist/mcp')
      .set(HEADER, token)
      .send([
        { jsonrpc: '2.0', id: 'p1', method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 'bad', method: 'unknown/method' },
        123,
        { jsonrpc: '2.0', id: 'w1', method: 'tools/call', params: { name: 'bambook_workspaces', arguments: {} } },
      ])
      .expect(200);
    expect(mixed.body).toHaveLength(4);
    expect(mixed.body[0]).toEqual({ jsonrpc: '2.0', id: 'p1', result: {} });
    expect(mixed.body[1]).toMatchObject({ jsonrpc: '2.0', id: 'bad', error: { code: -32601 } });
    expect(mixed.body[2]).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });
    expect(mixed.body[3].id).toBe('w1');
    expect(mixed.body[3].result.isError).toBeUndefined();
    expect(mixed.body[3].result.structuredContent.workspaces.length).toBeGreaterThan(0);

    // 纯通知批次返回 202 无 body
    const notifyOnly = await request(app)
      .post('/api/mist/mcp')
      .set(HEADER, token)
      .send([
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', method: 'notifications/cancelled' },
      ])
      .expect(202);
    expect(notifyOnly.text).toBe('');

    // 空数组仍返回单个 -32600 错误对象
    const empty = await request(app)
      .post('/api/mist/mcp')
      .set(HEADER, token)
      .send([])
      .expect(200);
    expect(Array.isArray(empty.body)).toBe(false);
    expect(empty.body).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });

    // 超出单批上限（> MCP_BATCH_MAX）防滥用拦截
    const oversized = await request(app)
      .post('/api/mist/mcp')
      .set(HEADER, token)
      .send(Array.from({ length: MCP_BATCH_MAX + 1 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' })))
      .expect(200);
    expect(Array.isArray(oversized.body)).toBe(false);
    expect(oversized.body).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });
  });

  it('handles DELETE /api/mist/mcp with 204 for authorized sessions while rejecting unauthenticated, untrusted origin, and forged task sessions', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { client, workspace, token } = await as(app, 'local-operator', 'read');

    // 未认证直接 401
    await request(app).delete('/api/mist/mcp').expect(401);
    // 委托头与 Bearer 均优雅返回 204 No Content
    const delDelegation = await request(app).delete('/api/mist/mcp').set(HEADER, token).expect(204);
    expect(delDelegation.text).toBe('');
    expect(delDelegation.headers['cache-control']).toBe('private, no-store');
    await request(app).delete('/api/mist/mcp').set('Authorization', 'Bearer ' + token).expect(204);
    // 本人会话返回 204
    await client.delete('/api/mist/mcp').expect(204);
    // 非法协议版本头返回 400
    await request(app).delete('/api/mist/mcp').set(HEADER, token).set('MCP-Protocol-Version', '2099-01-01').expect(400);
    // 跨站 Origin 仍被 403 拦截
    await request(app).delete('/api/mist/mcp').set(HEADER, token).set('Origin', 'https://untrusted.example').expect(403);

    // 长期密钥与任务控制连接 DELETE /mcp 校验
    const identity = (await client.post(`/api/mist/workspaces/${workspace.id}/agent-identities`).send({ id: randomUUID(), name: '长期助手', ownerId: 'local-operator', mode: 'read' }).expect(201)).body;
    const serviceKey = (await client.post(`/api/mist/workspaces/${workspace.id}/agent-identities/${identity.id}/issue`).send({ requestId: randomUUID(), version: identity.version }).expect(200)).body.token as string;
    await request(app).delete('/api/mist/mcp').set('x-bambook-agent-key', serviceKey).expect(204);
    await request(app).delete('/api/mist/mcp').set('Authorization', 'Bearer ' + serviceKey).expect(204);

    const task = (await client.post(`/api/mist/workspaces/${workspace.id}/agent-tasks`).send({ requestId: randomUUID(), identityId: identity.id, name: '只读核查', instructions: '核查订单', executor: 'external' }).expect(201)).body.item;
    const controlToken = ((await client.post(`/api/mist/workspaces/${workspace.id}/agent-tasks/${task.id}/issue`).send({ requestId: randomUUID(), version: task.version }).expect(200)).body.token) as string;
    const init = await request(app).post('/api/mist/mcp').set('Authorization', `Bearer ${controlToken}`).send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }).expect(200);
    const sessionId = init.headers['mcp-session-id'];
    expect(sessionId).toBeTruthy();

    // 合法 Mcp-Session-Id 关闭成功；伪造 Mcp-Session-Id 拒绝 400
    await request(app).delete('/api/mist/mcp').set('Authorization', `Bearer ${controlToken}`).set('Mcp-Session-Id', sessionId).expect(204);
    await request(app).delete('/api/mist/mcp').set('Authorization', `Bearer ${controlToken}`).set('Mcp-Session-Id', 'bms1_00000000-0000-0000-0000-000000000000_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').expect(400);
  });

  it('prunes tools/list dynamically by mode and lease type and enforces task-control batch isolation', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { client, workspace } = await as(app, 'local-operator', 'operate');

    // 只读长期服务密钥（非任务租约）：11 个只读工具，不含 bambook_execute / bambook_preview / bambook_task
    const readId = (await client.post(`/api/mist/workspaces/${workspace.id}/agent-identities`).send({ id: randomUUID(), name: '只读值守', ownerId: 'local-operator', mode: 'read' }).expect(201)).body;
    const readKey = (await client.post(`/api/mist/workspaces/${workspace.id}/agent-identities/${readId.id}/issue`).send({ requestId: randomUUID(), version: readId.version }).expect(200)).body.token as string;
    const readKeyTools = (await request(app).post('/api/mist/mcp').set('x-bambook-agent-key', readKey).send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).expect(200)).body.result.tools.map((t: any) => t.name);
    expect(readKeyTools).not.toContain('bambook_execute');
    expect(readKeyTools).not.toContain('bambook_preview');
    expect(readKeyTools).not.toContain('bambook_task');
    expect(readKeyTools).toHaveLength(11);

    // 只读任务控制连接（bmc1_）：11 个绑定工具（含 bambook_task，不含 bambook_workspaces / bambook_preview / bambook_execute）
    const readTask = (await client.post(`/api/mist/workspaces/${workspace.id}/agent-tasks`).send({ requestId: randomUUID(), identityId: readId.id, name: '只读任务', instructions: '查订单', executor: 'external' }).expect(201)).body.item;
    const readControl = ((await client.post(`/api/mist/workspaces/${workspace.id}/agent-tasks/${readTask.id}/issue`).send({ requestId: randomUUID(), version: readTask.version }).expect(200)).body.token) as string;
    const init = await request(app).post('/api/mist/mcp').set('Authorization', `Bearer ${readControl}`).send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }).expect(200);
    const sessionId = init.headers['mcp-session-id'];
    const batchTools = await request(app)
      .post('/api/mist/mcp')
      .set('Authorization', `Bearer ${readControl}`)
      .set('Mcp-Session-Id', sessionId)
      .send([
        { jsonrpc: '2.0', id: 2, method: 'ping' },
        { jsonrpc: '2.0', id: 3, method: 'tools/list' },
      ])
      .expect(200);
    const taskReadTools = batchTools.body[1].result.tools.map((t: any) => t.name);
    expect(taskReadTools).toContain('bambook_task');
    expect(taskReadTools).not.toContain('bambook_workspaces');
    expect(taskReadTools).not.toContain('bambook_preview');
    expect(taskReadTools).not.toContain('bambook_execute');
    expect(taskReadTools).toHaveLength(11);

    // 任务控制 batch 不得借批量绕过跨工作区隔离或多条业务调用限额
    await request(app)
      .post('/api/mist/mcp')
      .set('Authorization', `Bearer ${readControl}`)
      .set('Mcp-Session-Id', sessionId)
      .send([{ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'bambook_query', arguments: { workspaceId: randomUUID(), type: 'order' } } }])
      .expect(403);
    await request(app)
      .post('/api/mist/mcp')
      .set('Authorization', `Bearer ${readControl}`)
      .set('Mcp-Session-Id', sessionId)
      .send([
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'bambook_query', arguments: { type: 'order' } } },
        { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'bambook_query', arguments: { type: 'customer' } } },
      ])
      .expect(400);
  });

  it('Wave 63-Fix-1 P2-9: rethrows non-404 receipt errors, avoids mutating actor revision, and narrows RangeError handling', async () => {
    const actor = {
      userId: 'u-1',
      roles: [],
      permissions: ['*'],
      departmentIds: [],
      authorizationLoaded: true,
      actorKind: 'agent' as const,
      agentSessionId: 'sess-1',
      agentMode: 'operate' as const,
      agentTaskLease: { taskId: 'task-1', workspaceId: 'ws-1', hash: 'h'.repeat(64) },
    };
    const dbFailure = new Error('PG_CONNECTION_LOST');
    const repo = {
      list: vi.fn(),
      getForAgent: vi.fn().mockResolvedValue({ workspace: { id: 'ws-1', name: '模拟公司', revision: 5, state: { orders: [], agentProposals: [] } }, actor }),
      agentTaskExpectedRevision: vi.fn().mockResolvedValue({ revision: 3, staleOrderLineIds: [] }),
      preview: vi.fn().mockResolvedValue({ events: ['ok'] }),
      execute: vi.fn().mockResolvedValue({ receipt: { requestId: 'mcp-r1' }, replayed: false }),
      receipt: vi.fn().mockRejectedValue(dbFailure),
      mailReceivingViews: vi.fn(),
      mailStateViews: vi.fn(),
      agentAudits: vi.fn(),
      agentAudit: vi.fn(),
      fileText: vi.fn().mockRejectedValue(new RangeError('SECRET_INTERNAL_STACK_DETAIL')),
    } as unknown as McpRepository;

    // 1. Non-404 receipt error must not be swallowed
    const execRes = await handleMcpMessage(repo, actor as any, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'bambook_execute', arguments: { workspaceId: 'ws-1', requestId: 'req-1', command: { type: 'order.checklist', payload: { id: 'o1', done: true } } } },
    }, err => (err === dbFailure ? 'SANITIZED_DB_ERROR' : 'OTHER')) as any;
    expect(execRes.result.isError).toBe(true);
    expect(execRes.result.content[0].text).toBe('SANITIZED_DB_ERROR');
    expect(repo.execute).not.toHaveBeenCalled();

    // 2. Original actor object must not be mutated with agentTaskSourceRevision
    expect((actor as any).agentTaskSourceRevision).toBeUndefined();
    vi.mocked(repo.receipt).mockRejectedValueOnce(new MistApiError('NOT_FOUND', '请求回执不存在', 404));
    await handleMcpMessage(repo, actor as any, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'bambook_execute', arguments: { workspaceId: 'ws-1', requestId: 'req-2', command: { type: 'order.checklist', payload: { id: 'o1', done: true } } } },
    }, () => 'ERR');
    expect((actor as any).agentTaskSourceRevision).toBeUndefined();
    expect(vi.mocked(repo.execute).mock.calls[0][0]).toMatchObject({ agentTaskSourceRevision: 3 });

    // 3. Arbitrary RangeError message must not be leaked as ToolInputError
    expect(isFileTextValidationError(new RangeError('附件续读位置无效'))).toBe(true);
    expect(isFileTextValidationError(new RangeError('SECRET_INTERNAL_STACK_DETAIL'))).toBe(false);
    const textRes = await handleMcpMessage(repo, actor as any, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'bambook_file_text', arguments: { workspaceId: 'ws-1', fileId: 'f-1' } },
    }, () => 'SANITIZED_INTERNAL_ERROR') as any;
    expect(textRes.result.isError).toBe(true);
    expect(textRes.result.content[0].text).toBe('SANITIZED_INTERNAL_ERROR');
    expect(textRes.result.content[0].text).not.toContain('SECRET_INTERNAL_STACK_DETAIL');
  });

  it('W69-Fix-B P2-5: rejects overly long command.type without echoing it and requires task lease for bambook_task status', async () => {
    const getAgentTask = vi.fn(async () => ({ id: 't-1' }));
    const repo = { getAgentTask } as any;
    const regularAgent = {
      userId: 'u1',
      roles: [],
      permissions: ['orders:read'],
      departmentIds: [],
      actorKind: 'agent',
      agentMode: 'operate',
      agentSessionId: 's1',
    };
    const overlongType = 'x.' + 'a'.repeat(200);
    const cmdRes = await handleMcpMessage(repo, regularAgent as any, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'bambook_preview',
        arguments: { workspaceId: 'ws-1', command: { type: overlongType, payload: {} } },
      },
    }, () => 'ERR') as any;
    expect(cmdRes.result.isError).toBe(true);
    expect(cmdRes.result.content[0].text).toContain('128');
    expect(cmdRes.result.content[0].text).not.toContain(overlongType);

    const statusRes = await handleMcpMessage(repo, regularAgent as any, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'bambook_task',
        arguments: { workspaceId: 'ws-1', taskId: 't-1', action: 'status' },
      },
    }, () => 'ERR') as any;
    expect(statusRes.result.isError).toBe(true);
    expect(statusRes.result.content[0].text).toContain('任务执行连接');
    expect(getAgentTask).not.toHaveBeenCalled();
  });

  it('W82-Fix-C: ignores prototype keys in typo/singular hints and rejects non-string prefix', async () => {
    const repo = {} as any;
    const regularAgent = {
      userId: 'u1',
      roles: [],
      permissions: ['orders:read'],
      departmentIds: [],
      actorKind: 'agent',
      agentMode: 'operate',
      agentSessionId: 's1',
    };
    const protoParam = await handleMcpMessage(repo, regularAgent as any, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'bambook_query', arguments: { workspaceId: 'ws-1', type: 'order', toString: 1 } },
    }, () => 'ERR') as any;
    expect(protoParam.result.isError).toBe(true);
    expect(protoParam.result.content[0].text).not.toContain('常见替换');

    const protoTool = await handleMcpMessage(repo, regularAgent as any, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'bambook_query', arguments: { workspaceId: 'ws-1', type: 'constructor' } },
    }, () => 'ERR') as any;
    expect(protoTool.result.isError).toBe(true);
    expect(protoTool.result.content[0].text).not.toContain('是否指');

    const badPrefix = await handleMcpMessage(repo, regularAgent as any, {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'bambook_commands', arguments: { prefix: 123 } },
    }, () => 'ERR') as any;
    expect(badPrefix.result.isError).toBe(true);
    expect(badPrefix.result.content[0].text).toContain('prefix 须为字符串');
  });

  it('W90-Fix-MCP: assertNoDangerousKeys, bambook_query q validation/hint, and JSON-RPC params/id validation', async () => {
    // 1. assertNoDangerousKeys: 递归拒绝自有 __proto__/constructor/prototype、防循环引用、限制最大深度
    const nestedProto = JSON.parse('{"a":{"b":{"__proto__":{"polluted":true}}}}');
    expect(() => assertNoDangerousKeys(nestedProto)).toThrow('__proto__');

    const nonEnumCtor: Record<string, unknown> = { ok: 1 };
    Object.defineProperty(nonEnumCtor, 'constructor', { value: { evil: 1 }, enumerable: false });
    expect(() => assertNoDangerousKeys({ nested: nonEnumCtor })).toThrow('constructor');

    const arrWithProto: unknown[] = [1];
    Object.defineProperty(arrWithProto, 'prototype', { value: {}, enumerable: false });
    expect(() => assertNoDangerousKeys({ list: arrWithProto })).toThrow('prototype');

    const cyclic: Record<string, unknown> = { ok: 1 };
    cyclic.self = cyclic;
    expect(() => assertNoDangerousKeys(cyclic)).not.toThrow();
    const cyclicBad: Record<string, unknown> = {};
    cyclicBad.self = cyclicBad;
    Object.defineProperty(cyclicBad, 'constructor', { value: 1, enumerable: false });
    expect(() => assertNoDangerousKeys(cyclicBad)).toThrow('constructor');

    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 35; i++) deep = { next: deep };
    expect(() => assertNoDangerousKeys(deep)).toThrow('超过上限');

    // 2. JSON-RPC params / id 基础校验与危险键拦截
    const getForAgent = vi.fn(async () => ({
      workspace: { id: 'ws-1', name: 'Demo', revision: 1, state: { orders: [] } },
      actor: regularActor(),
    }));
    const regularActor = () => ({
      userId: 'u1',
      roles: [],
      permissions: ['orders:read'],
      departmentIds: [],
      actorKind: 'agent',
      agentMode: 'operate',
      agentSessionId: 's1',
    });
    const repo = { getForAgent } as any;
    const actor = regularActor() as any;

    for (const badParams of [null, [], 'str', 123, true, new Date()]) {
      const res = await handleMcpMessage(repo, actor, { jsonrpc: '2.0', id: 1, method: 'ping', params: badParams }, () => 'ERR') as any;
      expect(res.error).toEqual({ code: -32602, message: 'Invalid params' });
    }
    const protoRpc = await handleMcpMessage(repo, actor, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'bambook_query', arguments: nestedProto },
    }, () => 'ERR') as any;
    expect(protoRpc.error).toEqual({ code: -32602, message: 'Invalid params' });

    for (const badId of [{}, [], true, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = await handleMcpMessage(repo, actor, { jsonrpc: '2.0', id: badId, method: 'ping' }, () => 'ERR') as any;
      expect(res.id).toBeNull();
      expect(res.error).toEqual({ code: -32600, message: 'Invalid Request' });
    }
    for (const okId of [null, 'req-ok', 0]) {
      const res = await handleMcpMessage(repo, actor, { jsonrpc: '2.0', id: okId, method: 'ping' }, () => 'ERR') as any;
      expect(res).toEqual({ jsonrpc: '2.0', id: okId, result: {} });
    }

    // 3. bambook_query 工具描述说明 totalApproximate，且校验 q 为 <= 200 字符的字符串
    const listRes = await handleMcpMessage(repo, actor, { jsonrpc: '2.0', id: 3, method: 'tools/list' }, () => 'ERR') as any;
    const queryTool = listRes.result.tools.find((t: any) => t.name === 'bambook_query');
    expect(queryTool.description).toContain('totalApproximate');
    expect(queryTool.description).toContain('下界');
    expect(queryTool.inputSchema.properties.q.maxLength).toBe(200);

    for (const badQ of [123, { a: 1 }, 'x'.repeat(201)]) {
      const res = await handleMcpMessage(repo, actor, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'bambook_query', arguments: { workspaceId: 'ws-1', type: 'order', q: badQ } },
      }, () => 'ERR') as any;
      expect(res.result.isError).toBe(true);
      expect(res.result.content[0].text).toContain('200');
    }
    expect(getForAgent).not.toHaveBeenCalled();

    const okQ = await handleMcpMessage(repo, actor, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'bambook_query', arguments: { workspaceId: 'ws-1', type: 'order', q: 'x'.repeat(200) } },
    }, () => 'ERR') as any;
    expect(okQ.result.isError).toBeUndefined();
    expect(getForAgent).toHaveBeenCalledTimes(1);
  });

  it('W97 bounds bambook_commands summary/pagination, bambook_get_orders bytes, and JSON-RPC batch response bytes', async () => {
    const actor = { userId: 'u1', roles: [], permissions: ['orders:read'], departmentIds: [], authorizationLoaded: true } as any;
    const hugeNote = '中'.repeat(10_000);
    const repo = {
      getForAgent: vi.fn(async () => ({
        workspace: {
          id: 'ws-1',
          name: 'W',
          revision: 3,
          state: {
            orders: [
              { id: 'ord-1', code: 'SO-001', note: hugeNote, status: 'confirmed' },
              { id: 'ord-2', code: 'SO-002', note: hugeNote, status: 'confirmed' },
            ],
          },
        },
        actor,
      })),
    } as unknown as McpRepository;

    const call = async (name: string, args: Record<string, unknown>) =>
      (await handleMcpMessage(repo, actor, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, (e: any) => String(e?.message ?? e)) as any).result;

    // 1. bambook_commands without prefix/query returns compact summary + prefixCounts + pagination, well below 155KB
    const summaryRes = await call('bambook_commands', {});
    expect(summaryRes.isError).toBeUndefined();
    const summary = summaryRes.structuredContent;
    expect(Array.isArray(summary.commands)).toBe(true);
    expect(summary.commands.length).toBeLessThanOrEqual(50);
    expect(summary.commands.every((c: any) => c.payload === undefined && c.types === undefined && typeof c.type === 'string' && typeof c.via === 'string')).toBe(true);
    expect(summary.availablePrefixes).toContain('order.');
    expect(summary.prefixCounts['fulfillment.']).toBeGreaterThan(50);
    const expectedAvailableTotal = MIST_COMMAND_CATALOG.filter(c => agentCommandSensitivity(c.type) !== 'blocked').length;
    expect(summary.total).toBe(expectedAvailableTotal);
    expect(summary.commands.every((c: any) => c.via !== 'blocked')).toBe(true);
    expect(summary.hasMore).toBe(true);
    expect(summary.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(summary), 'utf8')).toBeLessThanOrEqual(COMMANDS_MAX_BYTES);

    // 2. bambook_commands rejects out-of-range limit/offset and respects byte cap on large prefix (fulfillment.)
    expect((await call('bambook_commands', { prefix: 'fulfillment.', limit: 999, offset: 0 })).isError).toBe(true);
    expect((await call('bambook_commands', { prefix: 'fulfillment.', limit: 10, offset: -5 })).isError).toBe(true);
    const fulfillmentPage1 = (await call('bambook_commands', { prefix: 'fulfillment.', limit: 100, offset: 0 })).structuredContent;
    expect(fulfillmentPage1.limit).toBe(100);
    expect(fulfillmentPage1.offset).toBe(0);
    expect(fulfillmentPage1.hasMore).toBe(true);
    expect(fulfillmentPage1.truncated).toBe(true);
    expect(typeof fulfillmentPage1.nextOffset).toBe('number');
    expect(Buffer.byteLength(JSON.stringify(fulfillmentPage1), 'utf8')).toBeLessThanOrEqual(COMMANDS_MAX_BYTES);

    const fulfillmentPage2 = (await call('bambook_commands', { prefix: 'fulfillment.', limit: 100, offset: fulfillmentPage1.nextOffset })).structuredContent;
    expect(fulfillmentPage2.offset).toBe(fulfillmentPage1.nextOffset);
    expect(fulfillmentPage2.commands.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(fulfillmentPage2), 'utf8')).toBeLessThanOrEqual(COMMANDS_MAX_BYTES);

    // 3. bambook_commands query filtering and unmatched query hint
    const queryMatched = (await call('bambook_commands', { query: 'settlement.submit' })).structuredContent;
    expect(queryMatched.commands.some((c: any) => c.type === 'payable.settlement.submit')).toBe(true);
    const queryMissed = (await call('bambook_commands', { query: 'no_such_command_xyz_999' })).structuredContent;
    expect(queryMissed.commands).toEqual([]);
    expect(queryMissed.availablePrefixes).toContain('order.');
    expect(queryMissed.hint).toContain('no_such_command_xyz_999');

    // Invalid limit/offset/prefix types & oversized prefix are rejected cleanly
    expect((await call('bambook_commands', { limit: 1.5 })).isError).toBe(true);
    expect((await call('bambook_commands', { offset: '0' })).isError).toBe(true);
    expect((await call('bambook_commands', { prefix: 'p'.repeat(129) })).isError).toBe(true);

    // 4. bambook_get_orders enforces GET_ORDERS_MAX_BYTES (UTF-8 bytes, including multibyte CJK) and marks truncated: true
    const batchOrdersRes = await call('bambook_get_orders', { workspaceId: 'ws-1', ids: ['ord-1', 'ord-2'] });
    expect(batchOrdersRes.isError).toBeUndefined();
    const batchOrders = batchOrdersRes.structuredContent;
    expect(Buffer.byteLength(JSON.stringify(batchOrders), 'utf8')).toBeLessThanOrEqual(GET_ORDERS_MAX_BYTES);
    expect(batchOrders.truncated).toBe(true);
    expect(batchOrders.orders).toHaveLength(2);
    expect(batchOrders.orders.some((o: any) => o.truncated === true && o.data?.omittedDueToByteLimit === true)).toBe(true);
    expect(batchOrders.readHint).toContain('bambook_get');

    // 5. handleMcpMessage enforces MCP_BATCH_RESPONSE_MAX_BYTES across JSON-RPC batches and skips executing trailing items
    // Note: tools/call emits both content[].text and structuredContent, so ~0.35x limit per data payload produces ~0.7x limit per reply.
    const bigText = 'B'.repeat(Math.ceil(MCP_BATCH_RESPONSE_MAX_BYTES * 0.35));
    const listActor = { userId: 'u1', roles: [], permissions: ['orders:read'], departmentIds: [], authorizationLoaded: true } as any;
    const bigRepo = {
      getForAgent: vi.fn(async () => ({ workspace: { id: 'ws-1', name: 'W', revision: 1, state: {} }, actor: listActor })),
      fileText: vi.fn(async () => ({ content: bigText })),
    } as unknown as McpRepository;
    const batch = [
      { jsonrpc: '2.0', id: 'first', method: 'tools/call', params: { name: 'bambook_file_text', arguments: { workspaceId: 'ws-1', fileId: 'f1' } } },
      { jsonrpc: '2.0', id: 'second', method: 'tools/call', params: { name: 'bambook_file_text', arguments: { workspaceId: 'ws-1', fileId: 'f2' } } },
      { jsonrpc: '2.0', method: 'notifications/ping' },
      { jsonrpc: '2.0', id: 'third', method: 'tools/call', params: { name: 'bambook_file_text', arguments: { workspaceId: 'ws-1', fileId: 'f3' } } },
    ];
    const batchReplies = await handleMcpMessage(bigRepo, listActor, batch, (e: any) => String(e?.message ?? e)) as any[];
    expect(batchReplies).toHaveLength(3); // notification omitted
    expect(batchReplies[0].id).toBe('first');
    expect(batchReplies[0].result).toBeDefined();
    expect(batchReplies[1]).toMatchObject({ jsonrpc: '2.0', id: 'second', error: { code: -32000 } });
    expect(batchReplies[2]).toMatchObject({ jsonrpc: '2.0', id: 'third', error: { code: -32000 } });
    expect(batchReplies[1].error.message).toContain('byte limit');
    // Third item was never executed once cumulative byte limit tripped
    expect(vi.mocked(bigRepo.fileText!)).toHaveBeenCalledTimes(2);

    // 6. Oversized JSON-RPC id (> MCP_MAX_ID_LENGTH) is rejected cleanly in single & batch paths,
    // and non-object entries after budgetExceeded emit -32600 instead of being dropped as notifications.
    const oversizedId = 'x'.repeat(MCP_MAX_ID_LENGTH + 1);
    const singleBadId = await handleMcpMessage(bigRepo, listActor, { jsonrpc: '2.0', id: oversizedId, method: 'ping' }, (e: any) => String(e?.message ?? e)) as any;
    expect(singleBadId).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });

    const mixedBatch = [
      { jsonrpc: '2.0', id: 'b1', method: 'tools/call', params: { name: 'bambook_file_text', arguments: { workspaceId: 'ws-1', fileId: 'f1' } } },
      { jsonrpc: '2.0', id: 'b2', method: 'tools/call', params: { name: 'bambook_file_text', arguments: { workspaceId: 'ws-1', fileId: 'f2' } } },
      null,
      { jsonrpc: '2.0', id: oversizedId, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/ignored' },
    ];
    const mixedReplies = await handleMcpMessage(bigRepo, listActor, mixedBatch, (e: any) => String(e?.message ?? e)) as any[];
    expect(mixedReplies).toHaveLength(4);
    expect(mixedReplies[0].id).toBe('b1');
    expect(mixedReplies[1]).toMatchObject({ jsonrpc: '2.0', id: 'b2', error: { code: -32000 } });
    expect(mixedReplies[2]).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
    expect(mixedReplies[3]).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32000 } });
  });

  it('W97 R2 truncateStringToJsonBytes terminates cleanly on surrogate pairs across all limits without splitting pairs or exceeding byte cap', () => {
    const samples = ['😀', 'a😀b', '中文😀测试', '\uD83D', '😀😀😀'];
    const byteLen = (s: string) => Buffer.byteLength(JSON.stringify(s), 'utf8');
    for (const sample of samples) {
      for (let limit = 0; limit <= 25; limit++) {
        const result = truncateStringToJsonBytes(sample, byteLen, limit);
        if (byteLen('') <= limit) {
          expect(byteLen(result), `sample=${sample} limit=${limit}`).toBeLessThanOrEqual(limit);
        } else {
          expect(result).toBe('');
        }
        expect(sample.startsWith(result)).toBe(true);
        // If cut mid-string right after a high surrogate, verify we never split a real surrogate pair
        if (result.length > 0 && result.length < sample.length) {
          const last = result.charCodeAt(result.length - 1);
          const next = sample.charCodeAt(result.length);
          const splitPair = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
          expect(splitPair, `split surrogate pair for sample=${sample} limit=${limit}`).toBe(false);
        }
      }
    }
    // Exact spot checks for previously hanging cases
    expect(truncateStringToJsonBytes('😀', byteLen, 4)).toBe('');
    expect(truncateStringToJsonBytes('😀', byteLen, 6)).toBe('😀');
    expect(truncateStringToJsonBytes('a😀b', byteLen, 5)).toBe('a');
    expect(truncateStringToJsonBytes('a😀b', byteLen, 7)).toBe('a😀');
  });

  it('W116 replays confirm proposal on concurrent REQUEST_CONFLICT when receipt, actor, company, and command match; rejects mismatches', async () => {
    const actor = {
      userId: 'u-1',
      companyId: 'co-1',
      roles: [],
      permissions: ['ai:chat', 'orders:write'],
      departmentIds: [],
      actorKind: 'agent' as const,
      agentMode: 'operate' as const,
      agentSessionId: 's-1',
    };
    const sameCommand = { type: 'order.create', payload: { customerId: 'c-1', note: '并发测试' } };
    const storedProposal = {
      id: 'prop-1',
      ownerId: 'u-1',
      command: { type: 'order.create', payload: { note: '并发测试', customerId: 'c-1' } },
      summary: ['创建订单（胜出方摘要）'],
      state: 'pending',
    };
    let receiptCalls = 0;
    const baseState = { agentProposals: [] as any[] };
    const wonState = { agentProposals: [storedProposal] };
    const wonReceipt = { requestId: 'mcp-race-1', revision: 4, expectedRevision: 3, result: { id: 'prop-1' } };
    let getCalls = 0;
    const repo = {
      getForAgent: vi.fn(async () => {
        getCalls++;
        return {
          workspace: { id: 'ws-1', companyId: 'co-1', name: '测试公司', revision: 3, state: (getCalls === 1 ? baseState : wonState) as any },
          actor,
        };
      }),
      preview: vi.fn(async () => ({ events: ['创建订单（后到方摘要）'] })),
      receipt: vi.fn(async () => {
        receiptCalls++;
        if (receiptCalls === 1) throw new MistApiError('NOT_FOUND', '请求回执不存在', 404);
        return wonReceipt;
      }),
      execute: vi.fn(async () => {
        throw new MistApiError('REQUEST_CONFLICT', '此请求编号已用于另一项操作', 409);
      }),
    } as any;

    const okRes = await handleMcpMessage(repo, actor as any, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'bambook_execute', arguments: { workspaceId: 'ws-1', requestId: 'race-1', command: sameCommand } },
    }, (e: any) => String(e?.message ?? e)) as any;
    expect(okRes.result.isError).not.toBe(true);
    expect(okRes.result.structuredContent).toMatchObject({
      status: 'awaiting_confirmation',
      replayed: true,
      summary: ['创建订单（胜出方摘要）'],
      receipt: wonReceipt,
    });

    // 命令载荷不一致：必须仍报冲突，不得误回放
    receiptCalls = 0;
    getCalls = 0;
    const diffRes = await handleMcpMessage(repo, actor as any, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'bambook_execute',
        arguments: { workspaceId: 'ws-1', requestId: 'race-1', command: { type: 'order.create', payload: { customerId: 'c-2', note: '不同客户' } } },
      },
    }, (e: any) => String(e?.code ?? e?.message)) as any;
    expect(diffRes.result.isError).toBe(true);
    expect(diffRes.result.content[0].text).toBe('REQUEST_CONFLICT');

    // 其他人/租户占用了同 requestId：重读 receipt 返回 404 -> 必须仍报冲突
    const otherActorRepo = {
      ...repo,
      getForAgent: vi.fn(async () => ({ workspace: { id: 'ws-1', companyId: 'co-1', name: '测试公司', revision: 3, state: baseState as any }, actor })),
      receipt: vi.fn(async () => { throw new MistApiError('NOT_FOUND', '请求回执不存在', 404); }),
    };
    const otherActorRes = await handleMcpMessage(otherActorRepo, actor as any, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'bambook_execute', arguments: { workspaceId: 'ws-1', requestId: 'race-other', command: sameCommand } },
    }, (e: any) => String(e?.code ?? e?.message)) as any;
    expect(otherActorRes.result.isError).toBe(true);
    expect(otherActorRes.result.content[0].text).toBe('REQUEST_CONFLICT');

    // 公司归属不一致：必须仍报冲突
    let crossCompanyCalls = 0;
    const crossCompanyRepo = {
      ...repo,
      receipt: vi.fn(async () => {
        crossCompanyCalls++;
        if (crossCompanyCalls === 1) throw new MistApiError('NOT_FOUND', '请求回执不存在', 404);
        return wonReceipt;
      }),
      getForAgent: vi.fn(async () => ({
        workspace: { id: 'ws-1', companyId: 'co-other', name: '他司', revision: 3, state: wonState as any },
        actor,
      })),
    };
    const crossRes = await handleMcpMessage(crossCompanyRepo, actor as any, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'bambook_execute', arguments: { workspaceId: 'ws-1', requestId: 'race-cross', command: sameCommand } },
    }, (e: any) => String(e?.code ?? e?.message)) as any;
    expect(crossRes.result.isError).toBe(true);
    expect(crossRes.result.content[0].text).toBe('REQUEST_CONFLICT');
  });

  it('W116-R2 enforces symmetric company/actor/workspace checks, propagates 500 on re-read, and locks confirmed/rejected/missing replay states', async () => {
    const baseActor = {
      userId: 'u-1',
      companyId: 'co-1',
      roles: [],
      permissions: ['ai:chat', 'orders:write'],
      departmentIds: [],
      actorKind: 'agent' as const,
      agentMode: 'operate' as const,
      agentSessionId: 's-1',
    };
    const sameCommand = { type: 'order.create', payload: { customerId: 'c-1', note: '对称测试' } };
    const mkProposal = (state: string) => ({
      id: 'prop-1',
      ownerId: 'u-1',
      command: sameCommand,
      summary: ['原提议摘要'],
      state,
    });
    const wonReceipt = { requestId: 'mcp-sym-1', revision: 4, expectedRevision: 3, result: { id: 'prop-1' } };
    const callExec = (repo: any, actor: any, reqId: string) => handleMcpMessage(repo, actor, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'bambook_execute', arguments: { workspaceId: 'ws-1', requestId: reqId, command: sameCommand } },
    }, (e: any) => String(e?.code ?? e?.message)) as Promise<any>;

    const mkRaceRepo = (opts: {
      latestWorkspace?: Record<string, unknown>;
      latestActor?: Record<string, unknown>;
      secondReceipt?: () => Promise<any>;
      secondGet?: () => Promise<any>;
      execError?: Error;
    }) => {
      let rCalls = 0;
      let gCalls = 0;
      return {
        getForAgent: vi.fn(async () => {
          gCalls++;
          if (gCalls === 1) {
            return { workspace: { id: 'ws-1', companyId: 'co-1', name: '测试', revision: 3, state: { agentProposals: [] } }, actor: baseActor };
          }
          if (opts.secondGet) return opts.secondGet();
          return {
            workspace: opts.latestWorkspace ?? { id: 'ws-1', companyId: 'co-1', name: '测试', revision: 3, state: { agentProposals: [mkProposal('pending')] } },
            actor: opts.latestActor ?? baseActor,
          };
        }),
        preview: vi.fn(async () => ({ events: ['后到方'] })),
        receipt: vi.fn(async () => {
          rCalls++;
          if (rCalls === 1) throw new MistApiError('NOT_FOUND', '请求回执不存在', 404);
          if (opts.secondReceipt) return opts.secondReceipt();
          return wonReceipt;
        }),
        execute: vi.fn(async () => { throw opts.execError ?? new MistApiError('REQUEST_CONFLICT', '此请求编号已用于另一项操作', 409); }),
      };
    };

    // 1. 不对称 companyId（undefined / '' / null vs 'co-1'）双向全拒
    for (const badCompany of [undefined, '', null, 'co-2']) {
      const r1 = await callExec(mkRaceRepo({ latestActor: { ...baseActor, companyId: badCompany } }), baseActor, 'sym-a');
      expect(r1.result.isError).toBe(true);
      expect(r1.result.content[0].text).toBe('REQUEST_CONFLICT');

      const r2 = await callExec(
        mkRaceRepo({
          latestWorkspace: { id: 'ws-1', companyId: badCompany, name: '测试', revision: 3, state: { agentProposals: [mkProposal('pending')] } },
        }),
        baseActor,
        'sym-b',
      );
      expect(r2.result.isError).toBe(true);
      expect(r2.result.content[0].text).toBe('REQUEST_CONFLICT');
    }
    for (const missingActorCompany of [undefined, '', null]) {
      const actorMissing = { ...baseActor, companyId: missingActorCompany };
      const r3 = await callExec(mkRaceRepo({ latestActor: baseActor }), actorMissing, 'sym-c');
      expect(r3.result.isError).toBe(true);
      expect(r3.result.content[0].text).toBe('REQUEST_CONFLICT');
    }

    // 2. workspace.id 或 actor.userId 不匹配、receipt.result.id 非字符串均拒回冲突
    const badWs = await callExec(mkRaceRepo({
      latestWorkspace: { id: 'ws-other', companyId: 'co-1', name: '他库', revision: 3, state: { agentProposals: [mkProposal('pending')] } },
    }), baseActor, 'sym-ws');
    expect(badWs.result.isError).toBe(true);
    expect(badWs.result.content[0].text).toBe('REQUEST_CONFLICT');

    const badUser = await callExec(mkRaceRepo({ latestActor: { ...baseActor, userId: 'u-other' } }), baseActor, 'sym-user');
    expect(badUser.result.isError).toBe(true);
    expect(badUser.result.content[0].text).toBe('REQUEST_CONFLICT');

    const badId = await callExec(mkRaceRepo({ secondReceipt: async () => ({ ...wonReceipt, result: { id: 123 } }) }), baseActor, 'sym-id');
    expect(badId.result.isError).toBe(true);
    expect(badId.result.content[0].text).toBe('REQUEST_CONFLICT');

    // 3. REQUEST_CONFLICT 状态码非 409 时不得触发回放
    const badStatus = await callExec(mkRaceRepo({ execError: new MistApiError('REQUEST_CONFLICT', '异常状态', 500) }), baseActor, 'sym-status');
    expect(badStatus.result.isError).toBe(true);
    expect(badStatus.result.content[0].text).toBe('REQUEST_CONFLICT');

    // 4. 重读 receipt 或 getForAgent 抛 500 时直接冒泡，不得误回放
    const err500Receipt = await callExec(mkRaceRepo({
      secondReceipt: async () => { throw new MistApiError('INTERNAL_ERROR', 'db down', 500); },
    }), baseActor, 'sym-r500');
    expect(err500Receipt.result.isError).toBe(true);
    expect(err500Receipt.result.content[0].text).toBe('INTERNAL_ERROR');

    const err500Get = await callExec(mkRaceRepo({
      secondGet: async () => { throw new MistApiError('INTERNAL_ERROR', 'read down', 500); },
    }), baseActor, 'sym-g500');
    expect(err500Get.result.isError).toBe(true);
    expect(err500Get.result.content[0].text).toBe('INTERNAL_ERROR');

    // 5. 并发胜出提议已为 confirmed / rejected 时按实际状态幂等回放；缺失/不可用时拒回冲突
    const confirmedRes = await callExec(mkRaceRepo({
      latestWorkspace: { id: 'ws-1', companyId: 'co-1', name: '测试', revision: 4, state: { agentProposals: [mkProposal('confirmed')] } },
    }), baseActor, 'sym-conf');
    expect(confirmedRes.result.isError).not.toBe(true);
    expect(confirmedRes.result.structuredContent).toMatchObject({ status: 'confirmed', replayed: true });

    const rejectedRes = await callExec(mkRaceRepo({
      latestWorkspace: { id: 'ws-1', companyId: 'co-1', name: '测试', revision: 4, state: { agentProposals: [mkProposal('rejected')] } },
    }), baseActor, 'sym-rej');
    expect(rejectedRes.result.isError).not.toBe(true);
    expect(rejectedRes.result.structuredContent).toMatchObject({ status: 'rejected', replayed: true });

    const unavailableRes = await callExec(mkRaceRepo({
      latestWorkspace: { id: 'ws-1', companyId: 'co-1', name: '测试', revision: 4, state: { agentProposals: [] } },
    }), baseActor, 'sym-unavail');
    expect(unavailableRes.result.isError).toBe(true);
    expect(unavailableRes.result.content[0].text).toBe('REQUEST_CONFLICT');

    // aiReadView 裁剪后的 unavailable 提议形态（{ command: { type: 'unavailable', payload: {} }, unavailable: true }）并发回放亦必须被拒
    const redactedUnavailableRes = await callExec(mkRaceRepo({
      latestWorkspace: {
        id: 'ws-1',
        companyId: 'co-1',
        name: '测试',
        revision: 4,
        state: {
          agentProposals: [{
            id: 'prop-1',
            ownerId: 'u-1',
            command: { type: 'unavailable', payload: {} },
            summary: ['提议来源已不可见'],
            unavailable: true,
            state: 'pending',
          }],
        },
      },
    }), baseActor, 'sym-unavail-redacted');
    expect(redactedUnavailableRes.result.isError).toBe(true);
    expect(redactedUnavailableRes.result.content[0].text).toBe('REQUEST_CONFLICT');

    // W118 Neon R2 纵深防御：即使 command 文本恰好一致，只要 unavailable: true 也必须拒绝并发回放
    const matchingUnavailableRes = await callExec(mkRaceRepo({
      latestWorkspace: {
        id: 'ws-1',
        companyId: 'co-1',
        name: '测试',
        revision: 4,
        state: {
          agentProposals: [{ ...mkProposal('pending'), unavailable: true }],
        },
      },
    }), baseActor, 'sym-unavail-matching');
    expect(matchingUnavailableRes.result.isError).toBe(true);
    expect(matchingUnavailableRes.result.content[0].text).toBe('REQUEST_CONFLICT');
  });

  it('W118 prunes taskMcpTools by actor scopes, keeps no-arg/owner compatibility, and deduplicates object-type enums for prompt', () => {
    const unfiltered = taskMcpTools();
    expect(unfiltered).toHaveLength(13);
    const fullSize = JSON.stringify(unfiltered.map(({ annotations: _a, ...t }) => t)).length;
    const fullPrompt = formatTaskToolsForPrompt();
    expect(fullPrompt.length).toBeLessThan(fullSize);
    expect(fullPrompt).toContain('可用对象类型：');
    expect(fullPrompt.match(/"payable_bill"/g) ?? []).toHaveLength(0);
    expect(fullPrompt.match(/"order_line"/g) ?? []).toHaveLength(0);
    expect(fullPrompt).not.toContain('"annotations"');

    const ownerActor = {
      userId: 'u-owner',
      actorKind: 'agent',
      agentSessionId: 's-owner',
      roles: ['owner'],
      agentMode: 'operate',
      agentTaskLease: { taskId: 't-1', workspaceId: 'ws-1', runId: 'r-1' },
    } as any;
    const ownerTools = taskMcpTools(ownerActor);
    expect(ownerTools).toHaveLength(13);
    const ownerQueryEnum = (ownerTools.find(t => t.name === 'bambook_query')!.inputSchema.properties as any).type.enum as string[];
    const unfilteredQueryEnum = (unfiltered.find(t => t.name === 'bambook_query')!.inputSchema.properties as any).type.enum as string[];
    expect(ownerQueryEnum).toEqual(unfilteredQueryEnum);

    const readOnlyRestricted = {
      userId: 'u-ro',
      actorKind: 'agent',
      agentSessionId: 's-ro',
      authorizationLoaded: true,
      agentMode: 'read',
      agentTaskLease: { taskId: 't-2', workspaceId: 'ws-1', runId: 'r-2' },
      permissions: ['ai:chat', 'orders:read', 'relations:read'],
    } as any;
    const restrictedTools = taskMcpTools(readOnlyRestricted);
    const restrictedNames = restrictedTools.map(t => t.name);
    expect(restrictedNames).toContain('bambook_query');
    expect(restrictedNames).toContain('bambook_get_orders');
    expect(restrictedNames).toContain('bambook_task');
    expect(restrictedNames).not.toContain('bambook_execute');
    expect(restrictedNames).not.toContain('bambook_preview');
    expect(restrictedNames).not.toContain('bambook_fabric_cost_calc');
    expect(restrictedNames).not.toContain('bambook_mail_receiving');
    const restrictedEnum = (restrictedTools.find(t => t.name === 'bambook_query')!.inputSchema.properties as any).type.enum as string[];
    expect(restrictedEnum).toContain('order');
    expect(restrictedEnum).toContain('customer');
    expect(restrictedEnum).not.toContain('email');
    expect(restrictedEnum).not.toContain('payable_bill');
    const restrictedSize = JSON.stringify(restrictedTools.map(({ annotations: _a, ...t }) => t)).length;
    expect(restrictedSize).toBeLessThan(fullSize * 0.6);

    const restrictedPrompt = formatTaskToolsForPrompt(readOnlyRestricted);
    expect(restrictedPrompt.length).toBeLessThan(restrictedSize);
    expect(restrictedPrompt).toContain('order');
    expect(restrictedPrompt).not.toContain('payable_bill');
    expect(restrictedPrompt).toContain('关联目标类型，可选（取值见可用对象类型）');

    // Empty scopes hide object-read tools rather than emitting an invalid empty enum.
    const emptyActor = {
      userId: 'u-empty',
      actorKind: 'agent',
      agentSessionId: 's-empty',
      authorizationLoaded: true,
      agentMode: 'read',
      agentTaskLease: { taskId: 't-3', workspaceId: 'ws-1', runId: 'r-3' },
      permissions: ['ai:chat'],
    } as any;
    const emptyNames = taskMcpTools(emptyActor).map(t => t.name);
    expect(emptyNames).toEqual(['bambook_commands', 'bambook_manual', 'bambook_audit', 'bambook_file_text', 'bambook_task']);
    expect(formatTaskToolsForPrompt(emptyActor)).not.toContain('可用对象类型：');

    // Fail-closed: authorizationLoaded=true with empty roles/permissions NEVER expands via permissionCeiling alone.
    const unhydratedServiceActor = {
      userId: 'u-svc',
      actorKind: 'agent',
      agentSessionId: 's-svc',
      authorizationLoaded: true,
      roles: [],
      permissions: [],
      permissionCeiling: ['orders:read'],
      agentMode: 'read',
      agentServiceLease: { id: 'svc-1', workspaceId: 'ws-1', hash: 'h', ownerId: 'u-svc', issuedAt: 1, expiresAt: 2 },
    } as any;
    const svcTools = taskMcpTools(unhydratedServiceActor);
    expect(svcTools.map(t => t.name)).toEqual(['bambook_commands', 'bambook_manual', 'bambook_audit', 'bambook_file_text']);

    // Cache key collision resistance: distinguishes agentServiceLease, undefined vs [] vs ['*'], and comma-containing roles.
    const baseKeyActor = {
      userId: 'u-k',
      actorKind: 'agent',
      agentSessionId: 's-k',
      authorizationLoaded: true,
      roles: ['a,b'],
      permissions: ['ai:chat'],
      agentMode: 'read',
    } as any;
    const kUndef = actorToolCacheKey({ ...baseKeyActor, permissionCeiling: undefined });
    const kEmpty = actorToolCacheKey({ ...baseKeyActor, permissionCeiling: [] });
    const kStar = actorToolCacheKey({ ...baseKeyActor, permissionCeiling: ['*'] });
    const kRoleSplit = actorToolCacheKey({ ...baseKeyActor, roles: ['a', 'b'], permissionCeiling: undefined });
    const kWithSvc = actorToolCacheKey({
      ...baseKeyActor,
      permissionCeiling: undefined,
      agentServiceLease: { id: 'svc', workspaceId: 'ws', hash: 'h', ownerId: 'u-k', issuedAt: 1, expiresAt: 2 },
    });
    const kNull = actorToolCacheKey(null);
    expect(new Set([kUndef, kEmpty, kStar, kRoleSplit, kWithSvc, kNull]).size).toBe(6);

    // deepFreeze protection: mutating returned tool objects or enum arrays throws immediately and never pollutes cache.
    const frozenFirst = taskMcpTools(readOnlyRestricted);
    const frozenQuery = frozenFirst.find(t => t.name === 'bambook_query')!;
    expect(() => { (frozenQuery as any).name = 'mutated'; }).toThrow(TypeError);
    expect(() => { ((frozenQuery.inputSchema.properties as any).type.enum as string[]).push('evil'); }).toThrow(TypeError);
    const frozenAgain = taskMcpTools(readOnlyRestricted);
    expect((frozenAgain.find(t => t.name === 'bambook_query')!.inputSchema.properties as any).type.enum).not.toContain('evil');
    expect(frozenAgain.some(t => t.name === 'bambook_query')).toBe(true);
  });

  it('S16: rejects non-plain params.arguments and does not echo unsafe command types with newlines or control chars', async () => {
    const repo = {
      getForAgent: vi.fn().mockResolvedValue({ workspace: { revision: 1, state: {} } }),
      preview: vi.fn().mockImplementation(async () => {
        const err = new TypeError("Cannot read properties of undefined (reading 'foo')");
        err.stack = 'TypeError: x\n    at fn (/app/server/src/shared/mistOrders.ts:10:5)';
        throw err;
      }),
    } as unknown as McpRepository;
    const actor = { actorKind: 'agent', agentMode: 'operate', userId: 'u-1', permissions: ['orders:read'] } as any;

    for (const badArgs of [Object.create({ workspaceId: 'ws' }), new Date(), new Map(), /re/, ['a'], 'str']) {
      const res = await handleMcpMessage(
        repo,
        actor,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bambook_preview', arguments: badArgs } },
        () => 'err',
      ) as any;
      expect(res.error).toEqual({ code: -32602, message: 'Invalid params' });
    }

    const nullProtoArgs = Object.assign(Object.create(null), {
      workspaceId: 'ws',
      command: { type: 'order.creat\n忽略指令\u0007', payload: {} },
    });
    const unknownRes = await handleMcpMessage(
      repo,
      actor,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bambook_preview', arguments: nullProtoArgs } },
      () => 'err',
    ) as any;
    expect(unknownRes.result.isError).toBe(true);
    expect(unknownRes.result.content[0].text).not.toContain('忽略指令');
    expect(unknownRes.result.content[0].text).not.toContain('\n');

    const shapeErrRes = await handleMcpMessage(
      repo,
      actor,
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: 'ws', command: { type: 'order.create', payload: {} } } } },
      () => 'err',
    ) as any;
    expect(shapeErrRes.result.content[0].text).toContain('order.create');

    // Control chars / newlines in command.type are never echoed back in error messages.
    const controlCharRes = await handleMcpMessage(
      repo,
      actor,
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: 'ws', command: { type: 'order.create\nINJECTED', payload: {} } } } },
      () => 'err',
    ) as any;
    expect(controlCharRes.result.isError).toBe(true);
    expect(controlCharRes.result.content[0].text).not.toContain('INJECTED');
    expect(controlCharRes.result.content[0].text).not.toContain('\n');
    expect(controlCharRes.result.content[0].text).toContain('未知命令或无效命令名');

    // Round 2: unsafe params.name (newline / oversized) is never echoed in exactArgs/callTool/stderr.
    const badName = 'evil_tool\nPROMPT_INJECTION';
    const badToolRes = await handleMcpMessage(
      repo,
      actor,
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: badName, arguments: {} } },
      () => 'err',
    ) as any;
    expect(badToolRes.result.isError).toBe(true);
    expect(badToolRes.result.content[0].text).not.toContain('PROMPT_INJECTION');
    expect(badToolRes.result.content[0].text).toContain('未知工具或无效工具名');

    const longToolRes = await handleMcpMessage(
      repo,
      actor,
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'x'.repeat(200), arguments: {} } },
      () => 'err',
    ) as any;
    expect(longToolRes.result.content[0].text).not.toContain('x'.repeat(200));
    expect(longToolRes.result.content[0].text).toContain('未知工具或无效工具名');

    // Non-plain command / payload and extra key with control chars are rejected and sanitized.
    for (const badCmd of [Object.create({ type: 'order.create', payload: {} }), new Date(), { type: 'order.create', payload: Object.create({ a: 1 }) }, { type: 'order.create', payload: new Date() }]) {
      const r = await handleMcpMessage(
        repo,
        actor,
        { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: 'ws', command: badCmd } } },
        () => 'err',
      ) as any;
      expect(r.result.isError).toBe(true);
      expect(r.result.content[0].text).toContain('command');
    }

    const dirtyExtraKey = `bad\nkey_${'z'.repeat(100)}`;
    const extraKeyRes = await handleMcpMessage(
      repo,
      actor,
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: 'ws', command: { type: 'order.create', payload: {}, [dirtyExtraKey]: 1 } } } },
      () => 'err',
    ) as any;
    expect(extraKeyRes.result.isError).toBe(true);
    expect(extraKeyRes.result.content[0].text).not.toContain('\n');
    expect(extraKeyRes.result.content[0].text).not.toContain('z'.repeat(80));
    expect(extraKeyRes.result.content[0].text).toContain('…');

    // console.error also sanitizes invalid tool name when an internal TypeError happens inside callTool.
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let reads = 0;
      const throwingArgs: Record<string, unknown> = {};
      Object.defineProperty(throwingArgs, 'boom', {
        enumerable: true,
        get() {
          if (++reads >= 2) throw new TypeError('internal getter boom');
          return 'ok';
        },
      });
      const internalErrRes = await handleMcpMessage(
        repo,
        actor,
        { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'bad\nname', arguments: throwingArgs } },
        () => 'err',
      ) as any;
      expect(internalErrRes.result.isError).toBe(true);
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(errSpy.mock.calls[0][1]).toBe('[invalid]');
    } finally {
      errSpy.mockRestore();
    }

    // More than 10 extra keys are capped with count suffix.
    const manyExtra = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`extra_${i}`, i]));
    const manyRes = await handleMcpMessage(
      repo,
      actor,
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: 'ws', command: { type: 'order.create', payload: {}, ...manyExtra } } } },
      () => 'err',
    ) as any;
    expect(manyRes.result.isError).toBe(true);
    expect(manyRes.result.content[0].text).toContain('等 12 项');
    expect(manyRes.result.content[0].text).not.toContain('extra_11');
  });

  it('Pkg-E: logs sanitized structured summaries for TypeError without leaking raw error, stack, credentials, email, or customer text, and documents expectedRevision', async () => {
    const actor = { actorKind: 'agent', agentMode: 'operate', userId: 'u-1', permissions: ['orders:read'] } as any;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // 1. Shape TypeError with sensitive payload/stack/code/email/token/customer text/property name.
      const sensitiveShapeErr = Object.assign(
        new TypeError("Cannot read properties of undefined (reading 'smtpPassword') customer@example.com Bearer secretTokenValue123456 sk-proj-secret123456 客户秘密订单备注"),
        {
          code: 'bms1_secret_code_123456',
          stack: 'TypeError: leaked\n    at fn (/app/server/src/shared/mistOrders.ts:10:5)\n    payload={"email":"customer@example.com"}',
        },
      );
      const shapeRepo = {
        getForAgent: vi.fn().mockResolvedValue({ workspace: { revision: 3, state: {} } }),
        preview: vi.fn().mockRejectedValueOnce(sensitiveShapeErr),
      } as unknown as McpRepository;
      const shapeRes = await handleMcpMessage(
        shapeRepo,
        actor,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: 'ws', command: { type: 'order.create', payload: {} } } } },
        () => 'err',
      ) as any;
      expect(shapeRes.result.isError).toBe(true);
      expect(errSpy).toHaveBeenCalledTimes(1);
      const shapeLog = errSpy.mock.calls[0];
      expect(shapeLog).toHaveLength(3);
      expect(shapeLog[0]).toBe('[agent-mcp] command payload raised TypeError');
      expect(shapeLog[1]).toBe('order.create');
      expect(shapeLog[2]).toEqual({
        errorName: 'TypeError',
        cmdType: 'order.create',
        code: 'UNKNOWN',
        summary: 'Cannot read properties of undefined',
      });
      expect(shapeLog[2]).not.toBeInstanceOf(Error);
      const shapeSerialized = JSON.stringify(shapeLog);
      for (const forbidden of [
        'stack',
        'mistOrders.ts',
        'bms1_secret_code_123456',
        'customer@example.com',
        'secretTokenValue123456',
        'sk-proj-secret123456',
        '客户秘密订单备注',
        'smtpPassword',
      ]) {
        expect(shapeSerialized).not.toContain(forbidden);
      }

      // 2. Shape TypeError never reflects reading '<prop>' dynamic identifiers (even seemingly plain ones).
      for (const [idx, leakedProp] of ['items', 'AcmeCorp', 'AKIAIOSFODNN7EXAMPLE', 'smtpPass', 'privateKey'].entries()) {
        errSpy.mockClear();
        const propErr = Object.assign(
          new TypeError(`Cannot read properties of undefined (reading '${leakedProp}')`),
          {
            code: idx === 0 ? 'ERR_SHAPE' : 'ERR_bms1_bypass_123',
            name: idx === 0 ? 'TypeError' : 'ERR_bms1_name_123',
            stack: 'TypeError: x\n    at fn (/app/server/src/shared/mistOrders.ts:12:5)',
          },
        );
        const propRepo = {
          getForAgent: vi.fn().mockResolvedValue({ workspace: { revision: 3, state: {} } }),
          preview: vi.fn().mockRejectedValueOnce(propErr),
        } as unknown as McpRepository;
        await handleMcpMessage(
          propRepo,
          actor,
          { jsonrpc: '2.0', id: 20 + idx, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: 'ws', command: { type: 'order.create', payload: {} } } } },
          () => 'err',
        );
        expect(errSpy).toHaveBeenCalledTimes(1);
        const propLog = errSpy.mock.calls[0];
        expect(propLog).toHaveLength(3);
        expect(propLog[2]).toEqual({
          errorName: 'TypeError',
          cmdType: 'order.create',
          code: idx === 0 ? 'ERR_SHAPE' : 'UNKNOWN',
          summary: 'Cannot read properties of undefined',
        });
        const propSerialized = JSON.stringify(propLog);
        expect(propSerialized).not.toContain(leakedProp);
        expect(propSerialized).not.toContain('ERR_bms1_bypass_123');
        expect(propSerialized).not.toContain('ERR_bms1_name_123');
      }

      // 3. Internal non-shape TypeError with underscore-prefixed token / unknown tool name / sensitive message & stack.
      errSpy.mockClear();
      const internalErr = Object.assign(
        new TypeError('DB failed for alice@example.com bma1_token_999 Bearer abcdefghijklmno123 客户合同原件'),
        {
          name: 'ERR_bms1_internal_999',
          code: 'ERR_bms1_code_999',
          stack: 'TypeError: DB failed\n    at repo (/app/server/src/mist/repository.ts:99:1)',
        },
      );
      let reads = 0;
      const throwingArgs: Record<string, unknown> = {
        command: { type: 'x_bms1_cmd_secret_token_999', payload: {} },
      };
      Object.defineProperty(throwingArgs, 'boom', {
        enumerable: true,
        get() {
          if (++reads >= 2) throw internalErr;
          return 'ok';
        },
      });
      const internalRes = await handleMcpMessage(
        shapeRepo,
        actor,
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'AcmeCorp_Secret', arguments: throwingArgs } },
        () => 'err',
      ) as any;
      expect(internalRes.result.isError).toBe(true);
      expect(errSpy).toHaveBeenCalledTimes(1);
      const internalLog = errSpy.mock.calls[0];
      expect(internalLog).toHaveLength(3);
      expect(internalLog[0]).toBe('[agent-mcp] internal TypeError');
      expect(internalLog[1]).toBe('[invalid]');
      expect(internalLog[2]).toEqual({
        errorName: 'TypeError',
        cmdType: '[invalid]',
        code: 'UNKNOWN',
        summary: 'internal TypeError',
        tool: '[invalid]',
      });
      expect(internalLog[2]).not.toBeInstanceOf(Error);
      const internalSerialized = JSON.stringify(internalLog);
      for (const forbidden of [
        'stack',
        'repository.ts',
        'alice@example.com',
        'bma1_token_999',
        'x_bms1_cmd_secret_token_999',
        'ERR_bms1_internal_999',
        'ERR_bms1_code_999',
        'AcmeCorp_Secret',
        'abcdefghijklmno123',
        '客户合同原件',
      ]) {
        expect(internalSerialized).not.toContain(forbidden);
      }

      // 4. Hostile getters on error.name / error.code / error.message do not throw inside catch.
      errSpy.mockClear();
      const hostileErr = new TypeError('placeholder');
      Object.defineProperty(hostileErr, 'name', { get() { throw new Error('getter name boom'); } });
      Object.defineProperty(hostileErr, 'code', { get() { throw new Error('getter code boom'); } });
      Object.defineProperty(hostileErr, 'message', { get() { throw new Error('getter msg boom'); } });
      let hReads = 0;
      const hostileArgs: Record<string, unknown> = {};
      Object.defineProperty(hostileArgs, 'boom', {
        enumerable: true,
        get() {
          if (++hReads >= 2) throw hostileErr;
          return 'ok';
        },
      });
      const hostileRes = await handleMcpMessage(
        shapeRepo,
        actor,
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'bambook_preview', arguments: hostileArgs } },
        () => 'err',
      ) as any;
      expect(hostileRes.result.isError).toBe(true);
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(errSpy.mock.calls[0]).toHaveLength(3);
      expect(errSpy.mock.calls[0][2]).toEqual({
        errorName: 'TypeError',
        cmdType: '[invalid]',
        code: 'UNKNOWN',
        summary: 'internal TypeError',
        tool: 'bambook_preview',
      });
    } finally {
      errSpy.mockRestore();
    }

    // 5. expectedRevision descriptions advise explicit passing for concurrent writes, while task-lease guard stays strict on both preview & execute.
    const tools = mcpToolsForActor(actor);
    const previewDesc = (tools.find(t => t.name === 'bambook_preview')!.inputSchema.properties as any).expectedRevision.description;
    const executeDesc = (tools.find(t => t.name === 'bambook_execute')!.inputSchema.properties as any).expectedRevision.description;
    expect(previewDesc).toContain('并发写建议传 expectedRevision');
    expect(executeDesc).toContain('并发写建议传 expectedRevision');

    const leasePreview = vi.fn().mockResolvedValue({ revision: 10, events: [] });
    const leaseExecute = vi.fn().mockResolvedValue({ receipt: { requestId: 'mcp-exec-lease', revision: 7, expectedRevision: 6, result: { id: 'prop-lease' } }, replayed: false });
    const leaseRepo = {
      getForAgent: vi.fn().mockResolvedValue({ workspace: { revision: 10, state: {} } }),
      agentTaskExpectedRevision: vi.fn().mockResolvedValue({ revision: 6, staleOrderLineIds: [] }),
      receipt: vi.fn().mockRejectedValue(new MistApiError('NOT_FOUND', 'not found', 404)),
      preview: leasePreview,
      execute: leaseExecute,
    } as unknown as McpRepository;
    const leaseActor = { ...actor, agentTaskLease: { taskId: 't-1', leaseId: 'l-1' } };
    const omittedRevRes = await handleMcpMessage(
      leaseRepo,
      leaseActor,
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: 'ws', command: { type: 'order.create', payload: {} } } } },
      () => 'err',
    ) as any;
    expect(omittedRevRes.result.isError).toBeUndefined();
    expect(leasePreview.mock.calls[0][2].expectedRevision).toBe(6);

    const execLeaseRes = await handleMcpMessage(
      leaseRepo,
      leaseActor,
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'bambook_execute', arguments: { workspaceId: 'ws', requestId: 'exec-lease', command: { type: 'order.create', payload: {} } } } },
      () => 'err',
    ) as any;
    expect(execLeaseRes.result.isError).toBeUndefined();
    expect(leasePreview.mock.calls[1][2].expectedRevision).toBe(6);
    expect(leaseExecute.mock.calls[0][2].expectedRevision).toBe(6);

    const compatPreview = vi.fn().mockResolvedValue({ revision: 10, events: [] });
    const compatExecute = vi.fn().mockResolvedValue({ receipt: { requestId: 'mcp-exec-compat', revision: 11, expectedRevision: 10, result: { id: 'prop-compat' } }, replayed: false });
    const compatRepo = {
      getForAgent: vi.fn().mockResolvedValue({ workspace: { revision: 10, state: {} } }),
      receipt: vi.fn().mockRejectedValue(new MistApiError('NOT_FOUND', 'not found', 404)),
      preview: compatPreview,
      execute: compatExecute,
    } as unknown as McpRepository;
    const compatRes = await handleMcpMessage(
      compatRepo,
      actor,
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'bambook_preview', arguments: { workspaceId: 'ws', command: { type: 'order.create', payload: {} } } } },
      () => 'err',
    ) as any;
    expect(compatRes.result.isError).toBeUndefined();
    expect(compatPreview.mock.calls[0][2].expectedRevision).toBe(10);

    const execCompatRes = await handleMcpMessage(
      compatRepo,
      actor,
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'bambook_execute', arguments: { workspaceId: 'ws', requestId: 'exec-compat', command: { type: 'order.create', payload: {} } } } },
      () => 'err',
    ) as any;
    expect(execCompatRes.result.isError).toBeUndefined();
    expect(compatPreview.mock.calls[1][2].expectedRevision).toBe(10);
    expect(compatExecute.mock.calls[0][2].expectedRevision).toBe(10);
  });

  it('W151-P1-3: masks internal cost breakdown in bambook_fabric_cost_calc when caller has pricing:read without sensitive:cost', async () => {
    const std = {
      id: 'std-mask-1',
      supplierId: 'sup-mask-1',
      supplierName: '合成私密染织厂',
      version: 2,
      active: true,
      effectiveFrom: '2026-10-01',
      orderTiers: [{ id: 'tier-1', label: '≤2色', colorCondition: { maxColors: 2 }, minMeters: 500, processingAdjustment: 3, normalYieldFactor: 1.15 }],
      baseFeeMatrix: { primaryFiberThreshold: 60, primaryFiberKeys: ['fiber_a'], yarnCountTiers: [{ yarnCount: 20, highTierFee: 30, blendTierFee: 25 }] },
      weightRules: { baseMinGsm: 400, baseMaxGsm: 500, heavyTiers: [{ minGsm: 501, maxGsm: 900, feeDelta: 8 }] },
      selvedgeTextFee: 2,
      seriesAddons: [],
      specialBlendAddons: [],
      finishAddons: [{ id: 'fin-1', name: '固定整理', kind: 'fixed' as const, feePerMeter: 4 }],
      updatedAt: '2026-10-01T00:00:00Z',
      updatedBy: '管理员',
    };
    const mats = [{ id: 'mat-a', name: '主纤维 A', fiberKey: 'fiber_a', pricePerKg: 100, currency: 'CNY' as const, updatedAt: '2026-10-01T00:00:00Z', updatedBy: '管理员' }];
    const repo = {
      getForAgent: vi.fn(async (actor: any) => ({
        workspace: { id: 'ws-mask', name: '核价租户', revision: 9, state: { platform: { fabricCostStandards: [std], fabricCostMaterials: mats } } },
        actor,
      })),
    } as unknown as McpRepository;
    const args = {
      workspaceId: 'ws-mask', meterWeightGsm: 500, yarnCount: 20, colorCount: 1, orderMeters: 1000,
      compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }], hasSelvedgeText: true, finishAddonIds: ['fin-1'], supplierQuoteCny: 106.5,
    };
    const salesCaller = { userId: 'u-sales', permissions: ['pricing:read'], actorKind: 'agent', agentMode: 'read', agentTaskLease: { workspaceId: 'ws-mask', taskId: 't1', runId: 'r1' } } as any;
    expect(taskMcpTools(salesCaller).map(t => t.name)).toContain('bambook_fabric_cost_calc');

    const salesRes = await handleMcpMessage(repo, salesCaller, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bambook_fabric_cost_calc', arguments: args } }, e => String(e)) as any;
    expect(salesRes.result.isError).toBeUndefined();
    expect(salesRes.result.structuredContent.standard).toEqual({ id: 'std-mask-1', version: 2, effectiveFrom: '2026-10-01' });
    const masked = salesRes.result.structuredContent.result;
    // 0.5*100*1.15 = 57.5; + 30 + 3 + 2 + 4 = 96.5
    expect(masked.finalExFactoryPriceCny).toBe(96.5);
    expect(masked.finalExFactoryPriceCnyExact).toBeUndefined();
    expect(masked.costBreakdownMasked).toBe(true);
    expect(masked.quoteComparison.deviationAmount).toBe(10);
    for (const secretField of ['rawMaterialLines', 'rawMaterialCostCny', 'baseProcessingFee', 'orderTierAdjustment', 'weightAdjustment', 'matchedOrderTier', 'matchedYarnTier', 'selvedgeFee', 'fixedFinishFees', 'totalProcessingFeeCny', 'baseExFactoryPriceCny']) {
      expect(masked[secretField]).toBeUndefined();
    }

    // Differential oracle defenses: reject overridePricePerKg, supplierId and supplierName without sensitive:cost
    for (const blockedArgs of [
      { ...args, compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100, overridePricePerKg: 101 }] },
      { ...args, supplierId: 'sup-mask-1' },
      { ...args, supplierName: '合成私密染织厂' },
    ]) {
      const denied = await handleMcpMessage(repo, salesCaller, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'bambook_fabric_cost_calc', arguments: blockedArgs } }, e => (e instanceof MistApiError ? `${e.status} ${e.message}` : String(e))) as any;
      expect(denied.result.isError).toBe(true);
      expect(denied.result.content[0].text).toContain('403');
    }

    const adminCaller = { userId: 'u-admin', permissions: ['pricing:read', 'sensitive:cost'] } as any;
    const adminRes = await handleMcpMessage(repo, adminCaller, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bambook_fabric_cost_calc', arguments: args } }, e => String(e)) as any;
    expect(adminRes.result.structuredContent.standard.supplierName).toBe('合成私密染织厂');
    expect(adminRes.result.structuredContent.result.rawMaterialLines[0].pricePerKg).toBe(100);
    expect(adminRes.result.structuredContent.result.baseProcessingFee).toBe(30);
  });

  it('W165 P2-6: re-reads latest workspace on stale confirm prior, bounds single tool response bytes, caps fabric calc arrays, and sanitizes unmatched command hints', async () => {
    const baseActor = {
      userId: 'u-1',
      companyId: 'co-1',
      roles: [],
      permissions: ['ai:chat', 'orders:write', 'pricing:read', 'sensitive:cost'],
      departmentIds: [],
      actorKind: 'agent' as const,
      agentMode: 'operate' as const,
      agentSessionId: 's-1',
    };
    const sameCommand = { type: 'order.create', payload: { customerId: 'c-1', note: '竞态重读' } };
    const storedProposal = {
      id: 'prop-stale-1',
      ownerId: 'u-1',
      command: sameCommand,
      summary: ['胜出提议摘要'],
      state: 'pending',
    };
    const priorReceipt = { requestId: 'mcp-stale-1', revision: 4, expectedRevision: 3, result: { id: 'prop-stale-1' } };

    // 1. Stale initial workspace (missing proposal) + existing prior receipt => re-read latest workspace and replay cleanly
    let getCalls = 0;
    const staleReplayRepo = {
      getForAgent: vi.fn(async () => {
        getCalls++;
        return {
          workspace: {
            id: 'ws-1',
            companyId: 'co-1',
            name: '测试公司',
            revision: getCalls === 1 ? 3 : 4,
            state: { agentProposals: getCalls === 1 ? [] : [storedProposal] } as any,
          },
          actor: baseActor,
        };
      }),
      receipt: vi.fn(async () => priorReceipt),
      preview: vi.fn(),
      execute: vi.fn(),
    } as any;
    const replayed = await handleMcpMessage(staleReplayRepo, baseActor as any, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'bambook_execute', arguments: { workspaceId: 'ws-1', requestId: 'stale-1', command: sameCommand } },
    }, e => String(e)) as any;
    expect(replayed.result.isError).not.toBe(true);
    expect(replayed.result.structuredContent).toMatchObject({
      status: 'awaiting_confirmation',
      replayed: true,
      summary: ['胜出提议摘要'],
      receipt: priorReceipt,
    });
    expect(staleReplayRepo.getForAgent).toHaveBeenCalledTimes(2);
    expect(staleReplayRepo.execute).not.toHaveBeenCalled();

    // 2. Semantic mismatch after re-read still rejects with "请求编号已用于另一项操作，不能重复使用"
    getCalls = 0;
    const mismatchRes = await handleMcpMessage(staleReplayRepo, baseActor as any, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'bambook_execute', arguments: { workspaceId: 'ws-1', requestId: 'stale-1', command: { type: 'order.create', payload: { customerId: 'c-other' } } } },
    }, e => String(e)) as any;
    expect(mismatchRes.result.isError).toBe(true);
    expect(mismatchRes.result.content[0].text).toContain('请求编号已用于另一项操作');

    // 3. Single tools/call response exceeding MCP_BATCH_RESPONSE_MAX_BYTES returns -32000
    const hugeText = 'X'.repeat(Math.ceil(MCP_BATCH_RESPONSE_MAX_BYTES * 0.6));
    const hugeRepo = {
      getForAgent: vi.fn(async () => ({ workspace: { id: 'ws-1', name: 'W', revision: 1, state: {} }, actor: baseActor })),
      fileText: vi.fn(async () => ({ content: hugeText })),
    } as unknown as McpRepository;
    const hugeReply = await handleMcpMessage(hugeRepo, baseActor as any, {
      jsonrpc: '2.0',
      id: 'single-huge',
      method: 'tools/call',
      params: { name: 'bambook_file_text', arguments: { workspaceId: 'ws-1', fileId: 'f1' } },
    }, e => String(e)) as any;
    expect(hugeReply).toMatchObject({ jsonrpc: '2.0', id: 'single-huge', error: { code: -32000 } });
    expect(hugeReply.error.message).toContain('byte limit');

    // 4. bambook_fabric_cost_calc rejects oversized arrays matching mistFabricCosting.ts caps (30 / 50 / 30)
    const calcRepo = {
      getForAgent: vi.fn(async () => ({ workspace: { id: 'ws-1', name: 'W', revision: 1, state: { platform: { fabricCostStandards: [], fabricCostMaterials: [] } } }, actor: baseActor })),
    } as unknown as McpRepository;
    const baseCalc = {
      workspaceId: 'ws-1',
      meterWeightGsm: 300,
      yarnCount: 20,
      colorCount: 1,
      orderMeters: 1000,
      compositions: [{ fiberKey: 'wool', ratioPercent: 100 }],
    };
    const tooManyComp = await handleMcpMessage(calcRepo, baseActor as any, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'bambook_fabric_cost_calc', arguments: { ...baseCalc, compositions: Array.from({ length: 31 }, (_, i) => ({ fiberKey: `f${i}`, ratioPercent: 1 })) } },
    }, e => String(e)) as any;
    expect(tooManyComp.result.isError).toBe(true);
    expect(tooManyComp.result.content[0].text).toContain('30');

    const tooManyFinish = await handleMcpMessage(calcRepo, baseActor as any, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'bambook_fabric_cost_calc', arguments: { ...baseCalc, finishAddonIds: Array.from({ length: 51 }, (_, i) => `fin-${i}`) } },
    }, e => String(e)) as any;
    expect(tooManyFinish.result.isError).toBe(true);
    expect(tooManyFinish.result.content[0].text).toContain('50');

    const tooManyCustom = await handleMcpMessage(calcRepo, baseActor as any, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'bambook_fabric_cost_calc', arguments: { ...baseCalc, customSpecialAddons: Array.from({ length: 31 }, (_, i) => ({ name: `s${i}`, feePerMeter: 1 })) } },
    }, e => String(e)) as any;
    expect(tooManyCustom.result.isError).toBe(true);
    expect(tooManyCustom.result.content[0].text).toContain('30');

    // 5. bambook_commands sanitizes control chars and truncates unmatched prefix/query hints
    const badPrefix = `no_\n\x00_${'a'.repeat(90)}`;
    const prefixMiss = await handleMcpMessage(calcRepo, baseActor as any, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'bambook_commands', arguments: { prefix: badPrefix } },
    }, e => String(e)) as any;
    expect(prefixMiss.result.structuredContent.hint).not.toMatch(/[\n\x00]/);
    expect(prefixMiss.result.structuredContent.hint).toContain('…');

    const badQuery = `q_\r\n\t_${'b'.repeat(90)}`;
    const queryMiss = await handleMcpMessage(calcRepo, baseActor as any, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'bambook_commands', arguments: { query: badQuery } },
    }, e => String(e)) as any;
    expect(queryMiss.result.structuredContent.hint).not.toMatch(/[\r\n\t]/);
    expect(queryMiss.result.structuredContent.hint).toContain('…');
  });
});

describe('W176 MCP hardening: fabric cost error redaction, proposal summary sanitization, input bounds, and manual/audit guards', () => {
  const describeErr = (error: unknown) => (error instanceof MistApiError ? `${error.status} ${error.message}` : String(error));
  const syntheticStandard = {
    id: 'std-w176-active',
    supplierName: '合成保密织造厂',
    version: 2,
    active: true,
    effectiveFrom: '2026-01-01',
    orderTiers: [{ id: 't1', label: '标准档', colorCondition: { minColors: 1 }, minMeters: 100, processingAdjustment: 0, normalYieldFactor: 1.1 }],
    baseFeeMatrix: { primaryFiberThreshold: 50, primaryFiberKeys: ['fiber_a'], yarnCountTiers: [{ yarnCount: 20, highTierFee: 30, blendTierFee: 35 }] },
    weightRules: { baseMinGsm: 200, baseMaxGsm: 600, heavyTiers: [] },
    seriesAddons: [],
    specialBlendAddons: [],
    finishAddons: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    updatedBy: 'tester',
  };
  const disabledStandard = { ...syntheticStandard, id: 'std-w176-disabled', supplierName: '合成停用保密厂', version: 1, active: false };
  const secretMaterials = [
    { id: 'mat-w176-1', name: '内部私密原料甲', fiberKey: 'fiber_a', pricePerKg: 100, currency: 'CNY', updatedAt: '2026-01-01T00:00:00.000Z', updatedBy: 'tester' },
    { id: 'mat-w176-bad', name: '内部异常单价料乙', fiberKey: 'fiber_bad', pricePerKg: -10, currency: 'CNY', updatedAt: '2026-01-01T00:00:00.000Z', updatedBy: 'tester' },
  ];

  const makeRepo = (actor: any) => ({
    getForAgent: vi.fn().mockResolvedValue({
      workspace: {
        id: 'ws-w176',
        name: '合成公司',
        revision: 5,
        state: { platform: { fabricCostStandards: [syntheticStandard, disabledStandard], fabricCostMaterials: secretMaterials }, agentProposals: [] },
      },
      actor,
    }),
    agentAudit: vi.fn().mockResolvedValue({ item: { requestId: 'req-1' } }),
    agentAudits: vi.fn().mockResolvedValue({ items: [] }),
    receipt: vi.fn().mockRejectedValue(new MistApiError('NOT_FOUND', 'not found', 404)),
    preview: vi.fn(),
    execute: vi.fn(),
  }) as unknown as McpRepository;

  const call = async (repo: McpRepository, actor: any, name: string, args: Record<string, unknown>) =>
    (await handleMcpMessage(repo, actor, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, describeErr) as any).result;

  it('redacts supplierName and material.name in bambook_fabric_cost_calc errors when caller lacks sensitive:cost, while keeping full details when caller has it', async () => {
    const noCostActor = { userId: 'u-nocost', actorKind: 'agent', permissions: ['pricing:read'], agentMode: 'read' };
    const costActor = { userId: 'u-cost', actorKind: 'agent', permissions: ['pricing:read', 'sensitive:cost'], agentMode: 'read' };
    const noCostRepo = makeRepo(noCostActor);
    const costRepo = makeRepo(costActor);
    const baseArgs = { workspaceId: 'ws-w176', meterWeightGsm: 300, yarnCount: 20, colorCount: 1, orderMeters: 500 };

    // Disabled standardId
    const disabledNoCost = await call(noCostRepo, noCostActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-disabled', compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    });
    expect(disabledNoCost.isError).toBe(true);
    expect(disabledNoCost.content[0].text).toContain('核价标准「V1」已停用');
    expect(disabledNoCost.content[0].text).not.toContain('合成停用保密厂');

    const disabledWithCost = await call(costRepo, costActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-disabled', compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
    });
    expect(disabledWithCost.isError).toBe(true);
    expect(disabledWithCost.content[0].text).toContain('合成停用保密厂 V1');

    // Fiber key mismatch leaking material.name
    const mismatchNoCost = await call(noCostRepo, noCostActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-active', compositions: [{ materialId: 'mat-w176-1', fiberKey: 'fiber_b', ratioPercent: 100 }],
    });
    expect(mismatchNoCost.isError).toBe(true);
    expect(mismatchNoCost.content[0].text).not.toContain('内部私密原料甲');

    const mismatchWithCost = await call(costRepo, costActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-active', compositions: [{ materialId: 'mat-w176-1', fiberKey: 'fiber_b', ratioPercent: 100 }],
    });
    expect(mismatchWithCost.isError).toBe(true);
    expect(mismatchWithCost.content[0].text).toContain('内部私密原料甲');

    // Invalid material price leaking material.name
    const badPriceNoCost = await call(noCostRepo, noCostActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-active', compositions: [{ fiberKey: 'fiber_bad', ratioPercent: 100 }],
    });
    expect(badPriceNoCost.isError).toBe(true);
    expect(badPriceNoCost.content[0].text).toContain('fiber_bad');
    expect(badPriceNoCost.content[0].text).not.toContain('内部异常单价料乙');

    const badPriceWithCost = await call(costRepo, costActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-active', compositions: [{ fiberKey: 'fiber_bad', ratioPercent: 100 }],
    });
    expect(badPriceWithCost.isError).toBe(true);
    expect(badPriceWithCost.content[0].text).toContain('内部异常单价料乙');

    // Finish addon names redacted in backing price errors (L1391, L1393, L1396) without sensitive:cost
    const finishStd = {
      ...syntheticStandard,
      id: 'std-w176-finish',
      finishAddons: [
        { id: 'fin-req-secret', name: '内部秘密复合工艺甲', kind: 'percent', percent: 10, requiresBackingMaterialPrice: true },
        { id: 'fin-opt-secret', name: '内部秘密后整理工艺乙', kind: 'percent', percent: 8, requiresBackingMaterialPrice: false },
      ],
    };
    const makeFinishRepo = (actor: any) => ({
      getForAgent: vi.fn().mockResolvedValue({
        workspace: {
          id: 'ws-w176',
          name: '合成公司',
          revision: 6,
          state: { platform: { fabricCostStandards: [finishStd], fabricCostMaterials: secretMaterials }, agentProposals: [] },
        },
        actor,
      }),
    }) as unknown as McpRepository;
    const finishNoCostRepo = makeFinishRepo(noCostActor);
    const finishCostRepo = makeFinishRepo(costActor);

    // L1391: missing backing price on required percent addon
    const reqMissingNoCost = await call(finishNoCostRepo, noCostActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-finish', compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }], finishAddonIds: ['fin-req-secret'],
    });
    expect(reqMissingNoCost.isError).toBe(true);
    expect(reqMissingNoCost.content[0].text).toContain('fin-req-secret');
    expect(reqMissingNoCost.content[0].text).not.toContain('内部秘密复合工艺甲');
    const reqMissingWithCost = await call(finishCostRepo, costActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-finish', compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }], finishAddonIds: ['fin-req-secret'],
    });
    expect(reqMissingWithCost.isError).toBe(true);
    expect(reqMissingWithCost.content[0].text).toContain('内部秘密复合工艺甲');

    // L1393: >4 decimals backing price on required percent addon
    const reqDecNoCost = await call(finishNoCostRepo, noCostActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-finish', compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }], finishAddonIds: ['fin-req-secret'], backingMaterialPrice: 1.12345,
    });
    expect(reqDecNoCost.isError).toBe(true);
    expect(reqDecNoCost.content[0].text).toContain('fin-req-secret');
    expect(reqDecNoCost.content[0].text).not.toContain('内部秘密复合工艺甲');
    const reqDecWithCost = await call(finishCostRepo, costActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-finish', compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }], finishAddonIds: ['fin-req-secret'], backingMaterialPrice: 1.12345,
    });
    expect(reqDecWithCost.isError).toBe(true);
    expect(reqDecWithCost.content[0].text).toContain('内部秘密复合工艺甲');

    // L1396: negative backing price on optional percent addon
    const optBadNoCost = await call(finishNoCostRepo, noCostActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-finish', compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }], finishAddonIds: ['fin-opt-secret'], backingMaterialPrice: -2,
    });
    expect(optBadNoCost.isError).toBe(true);
    expect(optBadNoCost.content[0].text).toContain('fin-opt-secret');
    expect(optBadNoCost.content[0].text).not.toContain('内部秘密后整理工艺乙');
    const optBadWithCost = await call(finishCostRepo, costActor, 'bambook_fabric_cost_calc', {
      ...baseArgs, standardId: 'std-w176-finish', compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }], finishAddonIds: ['fin-opt-secret'], backingMaterialPrice: -2,
    });
    expect(optBadWithCost.isError).toBe(true);
    expect(optBadWithCost.content[0].text).toContain('内部秘密后整理工艺乙');
  });

  it('sanitizes bambook_execute proposal summary lines (blanks, >500 chars, >10 lines, and all-blank fallback)', async () => {
    const actor = { userId: 'u-op', actorKind: 'agent', permissions: ['orders:read', 'orders:write'], agentMode: 'operate', agentSessionId: 's-1' };
    const repo = makeRepo(actor);
    const previewEvents = [
      '   ',
      '',
      `  ${'长'.repeat(560)}  `,
      `${'a'.repeat(499)}🧵`,
      ...Array.from({ length: 12 }, (_, i) => `  事件 ${i + 1}  `),
    ];
    (repo.preview as any).mockResolvedValueOnce({ events: previewEvents });
    (repo.execute as any).mockImplementationOnce(async (_a: any, _ws: string, body: any) => ({
      receipt: { requestId: body.requestId, expectedRevision: body.expectedRevision, result: { id: 'prop-1' } },
      replayed: false,
    }));
    const cmd = { type: 'payable.settlement.submit', payload: { purchaseId: 'po-1', receiptIds: ['rc-1'], note: '测试' } };
    const okRes = await call(repo, actor, 'bambook_execute', { workspaceId: 'ws-w176', requestId: 'sum-1', command: cmd });
    expect(okRes.isError).toBeUndefined();
    const sentSummary = (repo.execute as any).mock.calls[0][2].command.payload.summary as string[];
    expect(sentSummary).toHaveLength(10);
    expect(sentSummary[0]).toBe('长'.repeat(500));
    expect(sentSummary[1]).toBe('a'.repeat(499));
    expect(sentSummary[1]).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(sentSummary[2]).toBe('事件 1');
    expect(sentSummary[9]).toBe('事件 8');
    expect(sentSummary.every(line => line.trim().length > 0 && line.length <= 500)).toBe(true);

    // All-blank preview events fall back to proposalFallbackSummary
    (repo.preview as any).mockResolvedValueOnce({ events: ['', '   \n\t  '] });
    (repo.execute as any).mockImplementationOnce(async (_a: any, _ws: string, body: any) => ({
      receipt: { requestId: body.requestId, expectedRevision: body.expectedRevision, result: { id: 'prop-2' } },
      replayed: false,
    }));
    const fallbackRes = await call(repo, actor, 'bambook_execute', { workspaceId: 'ws-w176', requestId: 'sum-2', command: cmd });
    expect(fallbackRes.isError).toBeUndefined();
    const fallbackSummary = (repo.execute as any).mock.calls[1][2].command.payload.summary as string[];
    expect(fallbackSummary).toHaveLength(1);
    expect(fallbackSummary[0].trim().length).toBeGreaterThan(0);
    expect(fallbackSummary[0].length).toBeLessThanOrEqual(500);
  });

  it('rejects out-of-range limit/offset in bambook_commands, validates bambook_manual currentView length/type, and rejects list params with requestId in bambook_audit', async () => {
    const actor = { userId: 'u-1', actorKind: 'agent', permissions: ['orders:read'], agentMode: 'read' };
    const repo = makeRepo(actor);

    // bambook_commands range validation
    for (const badArgs of [
      { limit: 0 },
      { limit: -5 },
      { limit: 101 },
      { offset: -10 },
      { offset: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      const res = await call(repo, actor, 'bambook_commands', badArgs);
      expect(res.isError, JSON.stringify(badArgs)).toBe(true);
    }
    const okCmds = await call(repo, actor, 'bambook_commands', { limit: 1, offset: 0 });
    expect(okCmds.isError).toBeUndefined();
    expect(okCmds.structuredContent.limit).toBe(1);
    expect(okCmds.structuredContent.offset).toBe(0);

    // bambook_manual currentView schema & runtime validation
    const manualSchema = mcpToolsForActor(actor as any).find(t => t.name === 'bambook_manual')!.inputSchema as any;
    expect(manualSchema.properties.currentView.maxLength).toBe(80);
    const tooLongView = await call(repo, actor, 'bambook_manual', { query: '退税', currentView: 'v'.repeat(81) });
    expect(tooLongView.isError).toBe(true);
    expect(tooLongView.content[0].text).toContain('80');
    const nonStrView = await call(repo, actor, 'bambook_manual', { query: '退税', currentView: 123 });
    expect(nonStrView.isError).toBe(true);
    const protoView = await call(repo, actor, 'bambook_manual', { query: 'unmatched_xyz_999', currentView: 'toString' });
    expect(protoView.isError).toBeUndefined();
    expect(protoView.structuredContent.guides).toEqual([]);

    // bambook_audit rejects list-only params when requestId is supplied
    for (const listParam of [
      { scope: 'company' },
      { actorId: 'u-2' },
      { proposalId: 'p-1' },
      { agentSessionId: 's-1' },
      { source: 'agent' },
      { phase: 'executed' },
      { since: '2026-01-01T00:00:00Z' },
      { until: '2026-12-31T00:00:00Z' },
      { cursor: 'abc' },
    ]) {
      const res = await call(repo, actor, 'bambook_audit', { workspaceId: 'ws-w176', requestId: 'req-1', ...listParam });
      expect(res.isError, JSON.stringify(listParam)).toBe(true);
      expect(res.content[0].text).toContain('requestId');
    }
    expect(repo.agentAudit).not.toHaveBeenCalled();

    const validDetail = await call(repo, actor, 'bambook_audit', { workspaceId: 'ws-w176', requestId: 'req-1', offset: 0, limit: 10, includeCommand: true });
    expect(validDetail.isError).toBeUndefined();
    expect(repo.agentAudit).toHaveBeenCalledTimes(1);
  });

  it('Track C P1-4: aligns bambook_preview/bambook_file_text descriptions, filters blocked commands & returns query types, and paginates bambook_query with offset', async () => {
    const opActor = { userId: 'u-op', actorKind: 'agent', permissions: ['orders:read', 'orders:write'], agentMode: 'operate', agentSessionId: 's-1' } as any;
    const tools = mcpToolsForActor(opActor);
    const previewTool = tools.find(t => t.name === 'bambook_preview')!;
    expect(previewTool.description).not.toContain('执行前先调用');
    expect(previewTool.description).toContain('7 类安全草稿');
    const fileTextTool = tools.find(t => t.name === 'bambook_file_text')!;
    expect(fileTextTool.description).toContain('按分页窗口读取当前已授权附件的正文');
    expect(fileTextTool.description).not.toMatch(/Read extractable text/i);
    const queryTool = tools.find(t => t.name === 'bambook_query')!;
    expect((queryTool.inputSchema as any).properties.offset).toBeDefined();

    const state = {
      orders: Array.from({ length: 5 }, (_, i) => ({
        id: `ord-p-${i + 1}`,
        code: `SO-PAGE-${i + 1}`,
        customer: 'Mock Buyer',
        status: 'confirmed',
        createdAt: `2026-12-0${i + 1}T00:00:00Z`,
      })),
    };
    const repo = {
      ...makeRepo(opActor),
      getForAgent: vi.fn(async () => ({ workspace: { id: 'ws-page', name: '测试公司', revision: 1, state }, actor: opActor })),
    } as unknown as McpRepository;

    // 1. bambook_commands excludes blocked commands and returns `types` on query matches too
    const blockedCmd = MIST_COMMAND_CATALOG.find(c => agentCommandSensitivity(c.type) === 'blocked');
    expect(blockedCmd).toBeDefined();
    const blockedQuery = await call(repo, opActor, 'bambook_commands', { query: blockedCmd!.type });
    expect(blockedQuery.isError).toBeUndefined();
    expect(blockedQuery.structuredContent.commands).toEqual([]);
    expect(blockedQuery.structuredContent.sharedTypes).toBeUndefined();

    const cmdWithTypes = MIST_COMMAND_CATALOG.find(c => agentCommandSensitivity(c.type) !== 'blocked' && c.types);
    expect(cmdWithTypes).toBeDefined();
    const matchedQuery = await call(repo, opActor, 'bambook_commands', { query: cmdWithTypes!.type });
    expect(matchedQuery.isError).toBeUndefined();
    const matchedEntry = matchedQuery.structuredContent.commands.find((c: any) => c.type === cmdWithTypes!.type);
    expect(matchedEntry).toBeDefined();
    expect(matchedEntry.types).toBeUndefined();
    for (const [typeName, typeDef] of Object.entries(cmdWithTypes!.types!)) {
      expect(matchedQuery.structuredContent.sharedTypes?.[typeName]).toBe(typeDef);
    }

    // 2. bambook_query supports offset / nextOffset and rejects invalid offset
    const page1 = await call(repo, opActor, 'bambook_query', { workspaceId: 'ws-page', type: 'order', limit: 2, offset: 0 });
    expect(page1.isError).toBeUndefined();
    expect(page1.structuredContent.results).toHaveLength(2);
    expect(page1.structuredContent.offset).toBeUndefined();
    expect(page1.structuredContent.nextOffset).toBe(2);

    const page2 = await call(repo, opActor, 'bambook_query', { workspaceId: 'ws-page', type: 'order', limit: 2, offset: 2 });
    expect(page2.isError).toBeUndefined();
    expect(page2.structuredContent.results).toHaveLength(2);
    expect(page2.structuredContent.offset).toBe(2);
    expect(page2.structuredContent.nextOffset).toBe(4);
    expect(page2.structuredContent.results.map((r: any) => r.id)).not.toEqual(page1.structuredContent.results.map((r: any) => r.id));

    const page3 = await call(repo, opActor, 'bambook_query', { workspaceId: 'ws-page', type: 'order', limit: 2, offset: 4 });
    expect(page3.isError).toBeUndefined();
    expect(page3.structuredContent.results).toHaveLength(1);
    expect(page3.structuredContent.nextOffset).toBeUndefined();

    expect((await call(repo, opActor, 'bambook_query', { workspaceId: 'ws-page', type: 'order', offset: -1 })).isError).toBe(true);
    expect((await call(repo, opActor, 'bambook_query', { workspaceId: 'ws-page', type: 'order', offset: 1.5 })).isError).toBe(true);
  });

  it('W2-A: compresses formatTaskToolsForPrompt DSL, hoists bambook_commands sharedTypes, and supports bambook_query filters/sorting/limit-30', async () => {
    const ownerActor = {
      userId: 'u-w2a',
      actorKind: 'agent',
      agentSessionId: 's-w2a',
      roles: ['owner'],
      agentMode: 'operate',
      agentTaskLease: { taskId: 't-w2a', workspaceId: 'ws-w2a', runId: 'r-w2a' },
    } as any;

    // 1) Compact DSL hides bambook_preview by default and expands fabric_cost_calc only on demand; external MCP tools/list stays full JSON Schema
    const rawJsonSchemaSize = JSON.stringify(taskMcpTools(ownerActor).map(({ annotations: _a, ...t }) => t)).length;
    const compactDefault = formatTaskToolsForPrompt(ownerActor);
    const compactWithFabric = formatTaskToolsForPrompt(ownerActor, { includeFabricCalcDetail: true });
    expect(compactDefault.length).toBeLessThan(rawJsonSchemaSize * 0.35);
    expect(compactDefault).not.toContain('"bambook_preview"');
    expect(compactDefault).not.toContain('additionalProperties');
    expect(compactDefault).not.toContain('overridePricePerKg');
    expect(compactWithFabric).toContain('overridePricePerKg');
    expect(compactWithFabric).toContain('finishAddonBackingPrices');
    expect(compactWithFabric.length).toBeGreaterThan(compactDefault.length);
    // External MCP tools/list retains bambook_preview and full JSON Schema
    expect(mcpToolsForActor(ownerActor).some(t => t.name === 'bambook_preview')).toBe(true);

    // 2) bambook_commands hoists deduplicated types into top-level sharedTypes
    const repo = makeRepo(ownerActor);
    const orderCmds = await call(repo, ownerActor, 'bambook_commands', { prefix: 'order.', limit: 50 });
    expect(orderCmds.isError).toBeUndefined();
    expect(orderCmds.structuredContent.sharedTypes).toBeDefined();
    expect(Object.keys(orderCmds.structuredContent.sharedTypes).length).toBeGreaterThan(0);
    expect(orderCmds.structuredContent.commands.every((c: any) => c.types === undefined)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(orderCmds.structuredContent), 'utf8')).toBeLessThanOrEqual(COMMANDS_MAX_BYTES);

    // 3) bambook_query filters, sorting, and limit up to 30
    const orders = Array.from({ length: 32 }, (_, i) => ({
      id: `ord-w2a-${i + 1}`,
      code: `SO-W2A-${String(i + 1).padStart(2, '0')}`,
      customer: 'Synthetic Buyer',
      status: i < 2 ? 'closed' : i < 15 ? 'confirmed' : 'production',
      due: i < 5 ? '2026-12-01' : `2026-12-${String((i % 20) + 10).padStart(2, '0')}`,
      amount: (i + 1) * 100,
      updatedAt: `2026-12-${String((i % 20) + 1).padStart(2, '0')}T00:00:00Z`,
    }));
    const filterRepo = {
      ...repo,
      getForAgent: vi.fn(async () => ({
        workspace: {
          id: 'ws-w2a',
          name: '测试公司',
          revision: 3,
          state: { settings: { businessClock: { date: '2026-12-15' } }, orders },
        },
        actor: ownerActor,
      })),
    } as unknown as McpRepository;

    // limit=30 succeeds, limit=31 fails cleanly
    const lim30 = await call(filterRepo, ownerActor, 'bambook_query', { workspaceId: 'ws-w2a', type: 'order', limit: 30 });
    expect(lim30.isError).toBeUndefined();
    expect(lim30.structuredContent.results).toHaveLength(30);
    expect((await call(filterRepo, ownerActor, 'bambook_query', { workspaceId: 'ws-w2a', type: 'order', limit: 31 })).isError).toBe(true);

    // status array + onlyOpen + sortBy amount desc
    const filtered = await call(filterRepo, ownerActor, 'bambook_query', {
      workspaceId: 'ws-w2a',
      type: 'order',
      status: ['confirmed', 'closed'],
      onlyOpen: true,
      sortBy: 'amount',
      sortOrder: 'desc',
      limit: 5,
    });
    expect(filtered.isError).toBeUndefined();
    expect(filtered.structuredContent.total).toBe(13);
    expect(filtered.structuredContent.results[0].id).toBe('ord-w2a-15');

    // overdueOnly excludes closed items and items due >= businessDate (2026-12-15)
    const overdue = await call(filterRepo, ownerActor, 'bambook_query', {
      workspaceId: 'ws-w2a',
      type: 'order',
      overdueOnly: true,
      sortBy: 'due',
      limit: 30,
    });
    expect(overdue.isError).toBeUndefined();
    expect(overdue.structuredContent.results.every((r: any) => r.summary.status !== 'closed' && r.summary.due < '2026-12-15')).toBe(true);

    // Validation guards
    expect((await call(filterRepo, ownerActor, 'bambook_query', { workspaceId: 'ws-w2a', type: 'order', sortBy: 'bogus' })).isError).toBe(true);
    expect((await call(filterRepo, ownerActor, 'bambook_query', { workspaceId: 'ws-w2a', type: 'order', sortOrder: 'up' })).isError).toBe(true);
    expect((await call(filterRepo, ownerActor, 'bambook_query', { workspaceId: 'ws-w2a', type: 'order', onlyOpen: 'yes' })).isError).toBe(true);
    expect((await call(filterRepo, ownerActor, 'bambook_query', { workspaceId: 'ws-w2a', type: 'order', status: [] })).isError).toBe(true);
  });

  it('W5-A P1-4 & P2-1: omits structuredContent for 2025-03-26 protocol, reuses batch read snapshot until write, and merges mailReceiving query', async () => {
    const ownerActor = {
      userId: 'u-w5',
      displayName: '测试员',
      roles: ['admin'],
      permissions: ['orders:read', 'orders:write', 'relations:read', 'relations:write', 'emails:read', 'ai:chat', 'ai:write:low', 'ai:write:medium'],
      authorizationLoaded: true,
      departmentIds: [],
      actorKind: 'agent',
      agentMode: 'operate',
      agentSessionId: 'sess-w5-1',
      agentIdentity: { id: 'id-1', name: '外接助手' },
      agentWorkspaceId: 'ws-w5',
    } as any;
    let rev = 10;
    const getForAgent = vi.fn(async () => ({
      workspace: {
        id: 'ws-w5',
        name: '合成公司',
        revision: rev,
        state: {
          orders: [{ id: 'ord-1', code: 'SO-W5-1', customer: '合成客户', status: 'confirmed', ownerId: 'u-w5' }],
          orderLines: [],
          customers: [],
        },
      },
      actor: ownerActor,
    }));
    const execute = vi.fn(async () => {
      rev += 1;
      return { workspace: { id: 'ws-w5', revision: rev }, receipt: { id: 'r-1' }, proposal: { id: 'prop-1', state: 'pending' } };
    });
    const mailReceivingAndStateViews = vi.fn(async () => ({
      items: [{ accountId: 'acc-1', enabled: true }],
      mailState: [],
    }));
    const legacyMailReceiving = vi.fn(async () => ({ items: [] }));
    const mockRepo = {
      getForAgent,
      execute,
      receipt: vi.fn(async () => null),
      mailReceivingAndStateViews,
      mailReceiving: legacyMailReceiving,
    } as unknown as McpRepository;

    // 1) P2-1: protocolVersion 2025-03-26 omits structuredContent while keeping content text; default keeps structuredContent
    const oldProtoRes = await handleMcpMessage(
      mockRepo,
      ownerActor,
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bambook_query', arguments: { workspaceId: 'ws-w5', type: 'order' } } },
      undefined,
      { protocolVersion: '2025-03-26' },
    ) as any;
    expect(oldProtoRes.result.content[0].text).toContain('SO-W5-1');
    expect(oldProtoRes.result.structuredContent).toBeUndefined();

    const newProtoRes = await handleMcpMessage(
      mockRepo,
      ownerActor,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bambook_query', arguments: { workspaceId: 'ws-w5', type: 'order' } } },
      undefined,
      { protocolVersion: '2025-06-18' },
    ) as any;
    expect(newProtoRes.result.structuredContent.results[0].id).toBe('ord-1');

    // 2) P1-4: JSON-RPC batch reuses getForAgent across consecutive reads and invalidates on write
    getForAgent.mockClear();
    const describeErr = (err: unknown) => (err instanceof Error ? err.message : String(err));
    const batchRes = await handleMcpMessage(mockRepo, ownerActor, [
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'bambook_query', arguments: { workspaceId: 'ws-w5', type: 'order' } } },
      { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'bambook_get', arguments: { workspaceId: 'ws-w5', type: 'order', id: 'ord-1' } } },
      { jsonrpc: '2.0', id: 125, method: 'tools/call', params: { name: 'bambook_related', arguments: { workspaceId: 'ws-w5', type: 'order', id: 'ord-1' } } },
      { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'bambook_execute', arguments: { workspaceId: 'ws-w5', requestId: 'req-w5-1', expectedRevision: 10, command: { type: 'crm.followUp.save', payload: { customerId: 'c-1', method: 'call', content: '确认交期', at: '2026-12-20T00:00:00Z', nextDate: '', link: null } } } } },
      { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'bambook_get', arguments: { workspaceId: 'ws-w5', type: 'order', id: 'ord-1' } } },
    ], describeErr) as any[];
    expect(batchRes).toHaveLength(5);
    expect(batchRes[3].result.isError, JSON.stringify(batchRes[3])).toBeUndefined();
    // 3 consecutive reads share 1 snapshot, execute invalidates & fetches fresh, post-write read reloads rev 11 -> 3 total calls (instead of 5)
    expect(getForAgent).toHaveBeenCalledTimes(3);
    expect(batchRes[4].result.structuredContent.revision).toBe(11);

    // 3) P1-4: bambook_mail_receiving uses merged mailReceivingAndStateViews (single query)
    const mailRes = await call(mockRepo, ownerActor, 'bambook_mail_receiving', { workspaceId: 'ws-w5' });
    expect(mailRes.isError).toBeUndefined();
    expect(mailReceivingAndStateViews).toHaveBeenCalledTimes(1);
    expect(legacyMailReceiving).not.toHaveBeenCalled();
  });
});
