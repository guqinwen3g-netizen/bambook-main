// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => vi.fn());
vi.mock('./workspace', () => ({ mistApiRequest: (...args: any[]) => api(...args) }));
import { splitRequest, formatTaskQuestion, useXiaozhuCowork, FOREGROUND_FALLBACK_POLL_MS, WAITING_POLL_INTERVAL_MS, SSE_IDLE_TIMEOUT_MS } from './xiaozhuCowork';
import { composeTaskInstructions as composeInstructions } from '../../../../server/src/shared/mistTaskHistoryText';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const task=(over:any={})=>({id:'t',instructions:'上一个问题',state:'succeeded',result:'上一个答复',...over}) as any;
it('sends a first message as is, and carries recent answers as context afterwards',()=>{
 expect(composeInstructions([],'核对订单 SO-1')).toBe('核对订单 SO-1');
 const text=composeInstructions([task(),task({instructions:'再问',result:'再答'}),task({state:'failed',result:''})],'继续');
 expect(text).toContain('【此前对话】');expect(text).toContain('我：上一个问题');expect(text).toContain('小竹：再答');expect(text.endsWith('【本次请求】\n继续')).toBe(true);
 expect(splitRequest(text)).toBe('继续');expect(splitRequest('无上下文')).toBe('无上下文');
});

it('does not truncate a full-length question to make room for history or reference labels',()=>{
 const tail='最后只核对交期';
 const question='甲'.repeat(4000-tail.length)+tail;
 const text=formatTaskQuestion(question,[{label:'SO-F-2026-0001 · Cedar & Crown'}]);
 expect(text).toBe(question);
 expect(composeInstructions([task()],text)).toBe(question);
 expect(()=>composeInstructions([],question+'甲')).toThrow('问题超过 4000 字');
});

it('keeps the latest context and preserves a delimiter written in the current question',()=>{
 const question='我的格式如下\n【本次请求】\n请保留前文';
 const latest=task({instructions:'新问题\n【本次请求】\n示例',result:'最近答复'});
 expect(splitRequest(question)).toBe(question);
 const text=composeInstructions([task({instructions:'旧'.repeat(3900)}),latest],question);
 expect(text).toContain('最近答复');
 expect(text).toContain('新问题');
 expect(splitRequest(text)).toBe(question);
 expect(text.length).toBeLessThanOrEqual(4000);
});
it('keeps the current request whole and the total within the task limit',()=>{
 const long=task({instructions:'问'.repeat(500),result:'答'.repeat(2000)});
 const text=composeInstructions([long,long,long],'本次请求原文');
 expect(text.length).toBeLessThanOrEqual(4000);expect(splitRequest(text)).toBe('本次请求原文');
});

describe('Wave 23 Track 1: SSE-aware foreground polling and waiting_* load reduction', () => {
 let root: Root | undefined;
 let host: HTMLDivElement | undefined;
 let cowork!: ReturnType<typeof useXiaozhuCowork>;
 const encoder = new TextEncoder();

 function Probe({ conversationId }: { conversationId?: string }) {
  cowork = useXiaozhuCowork('workspace', 'actor:workspace', true, conversationId);
  return null;
 }

 function createControlledSseResponse() {
  let pendingRead: ((result: { done: boolean; value?: Uint8Array }) => void) | undefined;
  let pendingReject: ((err: Error) => void) | undefined;
  const queued: Array<{ done: boolean; value?: Uint8Array }> = [];
  const push = (chunk: string) => {
   const frame = { done: false, value: encoder.encode(chunk) };
   if (pendingRead) { const resolve = pendingRead; pendingRead = undefined; pendingReject = undefined; resolve(frame); }
   else queued.push(frame);
  };
  const close = () => {
   const frame = { done: true, value: undefined };
   if (pendingRead) { const resolve = pendingRead; pendingRead = undefined; pendingReject = undefined; resolve(frame); }
   else queued.push(frame);
  };
  const fail = (err = new Error('stream dropped')) => {
   if (pendingReject) { const reject = pendingReject; pendingRead = undefined; pendingReject = undefined; reject(err); }
  };
  const response = {
   ok: true,
   status: 200,
   headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
   body: {
    getReader: () => ({
     cancel: vi.fn().mockResolvedValue(undefined),
     read: () => {
      if (queued.length) return Promise.resolve(queued.shift()!);
      return new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
       pendingRead = resolve;
       pendingReject = reject;
      });
     },
    }),
   },
  };
  return { response, push, close, fail };
 }

 afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  api.mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
 });

 it('pauses foreground 600ms polling while SSE is healthy, then fetches once on done', async () => {
  vi.useFakeTimers();
  const running = {
   id: 'fg-sse', identityId: 'personal', executor: 'platform', conversationId: 'conv-1', state: 'running',
   instructions: '核对交期', result: '', version: 1, createdAt: '2026-12-12T00:00:00Z', updatedAt: '2026-12-12T00:00:00Z',
  };
  const doneTask = { ...running, state: 'succeeded', result: '已完成核对', version: 2, updatedAt: '2026-12-12T00:00:10Z' };
  const sse = createControlledSseResponse();
  const fetchSpy = vi.fn().mockResolvedValue(sse.response);
  vi.stubGlobal('fetch', fetchSpy);

  let taskPolls = 0;
  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
   if (url.endsWith('/agent-tasks/fg-sse')) { taskPolls++; return { item: doneTask }; }
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   throw new Error('unexpected url: ' + url);
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-1' })));
  expect(fetchSpy).toHaveBeenCalledTimes(1);

  // SSE 健康连接期间推进 10 秒，前台绝不再发 600ms 轮询
  await act(async () => { sse.push(': keepalive\n\nevent: delta\ndata: {"chunk":"正在汇总"}\n\n'); });
  expect(cowork.tasks[0]?.streamingResult).toBe('正在汇总');
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(taskPolls).toBe(0);

  // 收到 done 后拉取 1 次终态任务并结束流式缓冲
  await act(async () => { sse.push('event: done\ndata: {"state":"succeeded"}\n\n'); });
  expect(taskPolls).toBe(1);
  expect(cowork.tasks[0]).toMatchObject({ id: 'fg-sse', state: 'succeeded', result: '已完成核对' });
 });

 it('falls back to >= 3000ms polling when SSE drops and pauses polling again after reconnect', async () => {
  vi.useFakeTimers();
  expect(FOREGROUND_FALLBACK_POLL_MS).toBeGreaterThanOrEqual(3000);
  const running = {
   id: 'fg-drop', identityId: 'personal', executor: 'platform', conversationId: 'conv-2', state: 'running',
   instructions: '跟踪报价', result: '', version: 1, createdAt: '2026-12-12T00:00:00Z', updatedAt: '2026-12-12T00:00:00Z',
  };
  const firstSse = createControlledSseResponse();
  const secondSse = createControlledSseResponse();
  const fetchSpy = vi.fn()
   .mockResolvedValueOnce(firstSse.response)
   .mockRejectedValueOnce(new Error('reconnect attempt 1 failed'))
   .mockResolvedValueOnce(secondSse.response);
  vi.stubGlobal('fetch', fetchSpy);

  let taskPolls = 0;
  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
   if (url.endsWith('/agent-tasks/fg-drop')) { taskPolls++; return { item: running }; }
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   throw new Error('unexpected url: ' + url);
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-2' })));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(taskPolls).toBe(0);

  // SSE 断流：立即兜底同步 1 次；后续重连（1s 失败，2s 成功）前严格保持 >= 3000ms 间隔
  await act(async () => { firstSse.fail(new Error('connection reset')); });
  expect(taskPolls).toBe(1);

  // 推进 1000ms：第 1 次重连失败，但兜底轮询未满 3000ms 不触发第 2 次轮询
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(fetchSpy).toHaveBeenCalledTimes(2);
  expect(taskPolls).toBe(1);

  // 再推进 1900ms（累计 2900ms < 3000ms）：仍不触发轮询
  await act(async () => { await vi.advanceTimersByTimeAsync(1900); });
  expect(taskPolls).toBe(1);

  // 再推进 100ms（累计 3000ms）：到达 2s 退避后重连成功恢复 SSE 健康，且未在 600ms 狂刷
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(fetchSpy).toHaveBeenCalledTimes(3);
  const pollsAtReconnect = taskPolls;
  expect(pollsAtReconnect).toBeLessThanOrEqual(2);

  // 重连恢复健康后，再推进 10 秒：前台轮询再次完全暂停
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(taskPolls).toBe(pollsAtReconnect);
 });

 it('falls back to >= 3000ms polling when browser lacks fetch/SSE support', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', undefined);
  const running = {
   id: 'fg-nosse', identityId: 'personal', executor: 'platform', conversationId: 'conv-3', state: 'queued',
   instructions: '无SSE环境', result: '', version: 1, createdAt: '2026-12-12T00:00:00Z', updatedAt: '2026-12-12T00:00:00Z',
  };
  let taskPolls = 0;
  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
   if (url.endsWith('/agent-tasks/fg-nosse')) { taskPolls++; return { item: running }; }
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   throw new Error('unexpected url: ' + url);
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-3' })));
  expect(taskPolls).toBe(1);

  await act(async () => { await vi.advanceTimersByTimeAsync(2900); });
  expect(taskPolls).toBe(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(taskPolls).toBe(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(taskPolls).toBe(3);
 });

 it('excludes waiting_time, waiting_condition and waiting_human from 3s polling and refreshes them on bambook:agent-task-update', async () => {
  vi.useFakeTimers();
  const baseTask = {
   identityId: 'personal', executor: 'platform', instructions: '长周期任务', result: '', version: 1,
   createdAt: '2026-12-12T00:00:00Z', updatedAt: '2026-12-12T00:00:00Z',
  };
  const waitingTasks = [
   { ...baseTask, id: 'wait-time', conversationId: 'conv-w', state: 'waiting_time' },
   { ...baseTask, id: 'wait-cond', conversationId: 'conv-other', state: 'waiting_condition' },
   { ...baseTask, id: 'wait-human', conversationId: 'conv-w', state: 'waiting_human' },
  ];
  const polled: string[] = [];
  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: waitingTasks, nextCursor: null };
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   const match = /\/agent-tasks\/(wait-[a-z]+)$/.exec(url);
   if (match) {
    polled.push(match[1]);
    const orig = waitingTasks.find(t => t.id === match[1])!;
    return { item: { ...orig, state: 'succeeded', result: '事件刷新完成', version: 2, updatedAt: '2026-12-12T00:01:00Z' } };
   }
   throw new Error('unexpected url: ' + url);
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-w' })));

  // 推进 12 秒（原 3s 周期本会轮询 4 轮共 12 次）：3 个 waiting_* 任务 0 次高频轮询
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
  expect(polled).toEqual([]);

  // 外部派发 bambook:agent-task-update 时按事件驱动刷新一次
  await act(async () => { window.dispatchEvent(new Event('bambook:agent-task-update')); });
  expect(polled.slice().sort()).toEqual(['wait-cond', 'wait-human', 'wait-time']);
  expect(cowork.tasks.every(t => t.state === 'succeeded' && t.result === '事件刷新完成')).toBe(true);
 });

 it('automatically refreshes waiting_time within <=15s (and on resumeAt) so resumed tasks enter foreground SSE', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-12T00:00:00.000Z'));
  expect(WAITING_POLL_INTERVAL_MS).toBe(15_000);
  const waiting = {
   id: 'wait-resume', identityId: 'personal', executor: 'platform', conversationId: 'conv-resume', state: 'waiting_time',
   instructions: '定时续办', result: '', version: 1, createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T00:00:00.000Z',
  };
  const resumed = { ...waiting, state: 'running', version: 2, updatedAt: '2026-12-12T00:00:15.000Z' };
  const sse = createControlledSseResponse();
  const fetchSpy = vi.fn().mockResolvedValue(sse.response);
  vi.stubGlobal('fetch', fetchSpy);

  let polls = 0;
  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [waiting], nextCursor: null };
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   if (url.endsWith('/agent-tasks/wait-resume')) { polls++; return { item: resumed }; }
   throw new Error('unexpected url: ' + url);
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-resume' })));
  expect(fetchSpy).not.toHaveBeenCalled();

  // 12s 内不按 3s 高频轮询
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
  expect(polls).toBe(0);

  // 到 15s 低频兜底触发：识别服务端转 running 并自动打开前台 SSE 流
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  expect(polls).toBe(1);
  expect(cowork.tasks[0].state).toBe('running');
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(String(fetchSpy.mock.calls[0][0])).toContain('/agent-tasks/wait-resume/stream');

  // 另验带 resumeAt 的任务在到点时一次性提前唤醒（无需苦等完整 15s）
  await act(async () => root!.unmount());
  fetchSpy.mockClear();
  polls = 0;
  const timed = { ...waiting, id: 'wait-exact', resumeAt: '2026-12-12T00:00:20.000Z' };
  const timedRunning = { ...timed, state: 'running', version: 2, updatedAt: '2026-12-12T00:00:20.000Z' };
  const sse2 = createControlledSseResponse();
  fetchSpy.mockResolvedValue(sse2.response);
  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [timed], nextCursor: null };
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   if (url.endsWith('/agent-tasks/wait-exact')) { polls++; return { item: timedRunning }; }
   throw new Error('unexpected url: ' + url);
  });
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-resume' })));
  await act(async () => { await vi.advanceTimersByTimeAsync(4_900); });
  expect(polls).toBe(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(polls).toBe(1);
  expect(cowork.tasks[0].state).toBe('running');
  expect(fetchSpy).toHaveBeenCalledTimes(1);
 });

 it('trips the 45s SSE idle watchdog on half-open silent streams and restores >=3s fallback polling', async () => {
  vi.useFakeTimers();
  expect(SSE_IDLE_TIMEOUT_MS).toBe(45_000);
  const running = {
   id: 'fg-zombie', identityId: 'personal', executor: 'platform', conversationId: 'conv-z', state: 'running',
   instructions: '半开断链测试', result: '', version: 1, createdAt: '2026-12-12T00:00:00Z', updatedAt: '2026-12-12T00:00:00Z',
  };
  const stalledSse = createControlledSseResponse();
  const fetchSpy = vi.fn()
   .mockResolvedValueOnce(stalledSse.response)
   .mockRejectedValue(new Error('network unreachable'));
  vi.stubGlobal('fetch', fetchSpy);

  let taskPolls = 0;
  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
   if (url.endsWith('/agent-tasks/fg-zombie')) { taskPolls++; return { item: running }; }
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   throw new Error('unexpected url: ' + url);
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-z' })));

  // 服务端每 15s 发送 keepalive 时重置看门狗，保持健康不轮询
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  await act(async () => { stalledSse.push(': keepalive\n\n'); });
  await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
  expect(taskPolls).toBe(0);

  // 距上次收到字节再过 20s（累计 45s 无任何字节）：看门狗中止半开连接 → degraded 立即恢复 3s 兜底轮询
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(taskPolls).toBe(1);

  await act(async () => { await vi.advanceTimersByTimeAsync(2_900); });
  expect(taskPolls).toBe(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(taskPolls).toBe(2);
 });

 it.each([401, 403, 404])('stops SSE retries and fallback polling on terminal HTTP %s', async (status) => {
  vi.useFakeTimers();
  const running = {
   id: `fg-term-${status}`, identityId: 'personal', executor: 'platform', conversationId: 'conv-term', state: 'running',
   instructions: '终止状态测试', result: '', version: 1, createdAt: '2026-12-12T00:00:00Z', updatedAt: '2026-12-12T00:00:00Z',
  };
  const fetchSpy = vi.fn().mockResolvedValue({ ok: false, status, headers: { get: () => null } });
  vi.stubGlobal('fetch', fetchSpy);
  let taskPolls = 0;
  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
   if (url.endsWith(`/agent-tasks/fg-term-${status}`)) { taskPolls++; return { item: running }; }
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   throw new Error('unexpected url: ' + url);
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-term' })));
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(taskPolls).toBe(0);
 });

 it('cancels active SSE reader on unmount, clears streamed state on scope change, accepts server-assigned conversationId, and compares updatedAt via Date.parse', async () => {
  const running = {
   id: 'fg-clean', identityId: 'personal', executor: 'platform', conversationId: 'conv-clean', state: 'running',
   instructions: '流清理测试', result: '', version: 1, createdAt: '2026-12-19T10:00:00.000Z', updatedAt: '2026-12-19T10:00:00.000Z',
  };
  let currentScopeTasks: any[] = [running];
  let pushDelta: ((chunk: string) => void) | undefined;
  const cancelSpy = vi.fn().mockResolvedValue(undefined);
  const sse = {
   ok: true,
   status: 200,
   headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
   body: {
    getReader: () => ({
     cancel: cancelSpy,
     read: () => new Promise<{ done: boolean; value?: Uint8Array }>(resolve => {
      pushDelta = (chunk: string) => resolve({ done: false, value: encoder.encode(chunk) });
     }),
    }),
   },
  };
  const fetchSpy = vi.fn().mockResolvedValue(sse);
  vi.stubGlobal('fetch', fetchSpy);
  api.mockImplementation(async (url: string, init?: RequestInit) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: currentScopeTasks, nextCursor: null };
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   if (url.endsWith('/personal-agent/tasks') && init?.method === 'POST') {
    return { item: { id: 'created-srv', identityId: 'personal', executor: 'platform', conversationId: 'c_srv_assigned', state: 'queued', instructions: '新会话', result: '', version: 1, createdAt: '2026-12-19T10:01:00.000Z', updatedAt: '2026-12-19T10:01:00.000Z' } };
   }
   throw new Error('unexpected url: ' + url);
  });

  function ScopedProbe({ scope, conversationId }: { scope: string; conversationId?: string }) {
   cowork = useXiaozhuCowork('workspace', scope, true, conversationId);
   return null;
  }

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(ScopedProbe, { scope: 'user-a:ws', conversationId: 'conv-clean' })));
  await act(async () => { pushDelta?.('event: delta\ndata: {"chunk":"流式草稿"}\n\n'); });
  expect(cowork.tasks.find(t => t.id === 'fg-clean')?.streamingResult).toBe('流式草稿');

  // Sending without conversationId accepts the server-assigned conversationId
  let sent: any;
  await act(async () => { sent = await cowork.send('无预设会话测试'); });
  expect(sent?.id).toBe('created-srv');
  expect(sent?.conversationId).toBe('c_srv_assigned');

  // Timezone-offset timestamp 09:59:59-01:00 (10:59:59Z) is LATER than 10:00:00.000Z
  await act(async () => {
   cowork.applyTaskUpdate({ ...running, result: '时区较新结果', updatedAt: '2026-12-19T09:59:59-01:00' });
  });
  expect(cowork.tasks.find(t => t.id === 'fg-clean')?.result).toBe('时区较新结果');

  // Scope switch cancels active SSE reader cleanly with zero spurious cross-scope SSE fetch
  currentScopeTasks = [];
  await act(async () => root!.render(React.createElement(ScopedProbe, { scope: 'user-b:ws', conversationId: 'conv-clean' })));
  expect(cancelSpy).toHaveBeenCalledTimes(1);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(cowork.tasks).toEqual([]);
 });

 it('W75-Fix-A: hides and evicts streamedResult/streamedStatus on permission revocation and blocks late SSE chunks', async () => {
  const running = {
   id: 'fg-perm', identityId: 'personal', executor: 'platform', conversationId: 'conv-perm', state: 'running',
   instructions: '机密任务', result: '', version: 1, createdAt: '2026-12-19T11:00:00.000Z', updatedAt: '2026-12-19T11:00:00.000Z',
  };
  let restricted = false;
  let pushSse: ((chunk: string) => void) | undefined;
  let resolveNextRead: ((res: { done: boolean; value?: Uint8Array }) => void) | undefined;
  const sseAbortSignals: AbortSignal[] = [];
  const sse = {
   ok: true,
   status: 200,
   headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
   body: {
    getReader: () => ({
     cancel: vi.fn().mockResolvedValue(undefined),
     read: () => new Promise<{ done: boolean; value?: Uint8Array }>(resolve => {
      resolveNextRead = resolve;
      pushSse = (chunk: string) => resolve({ done: false, value: encoder.encode(chunk) });
     }),
    }),
   },
  };
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
   if (init?.signal) sseAbortSignals.push(init.signal);
   return sse;
  }));
  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
   if (url.endsWith('/agent-tasks/fg-perm')) return { item: { ...running, result: '', updatedAt: '2026-12-19T11:01:00.000Z' } };
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: restricted ? ['fg-perm'] : [] };
   throw new Error('unexpected url: ' + url);
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-perm' })));

  // Receive status and delta while authorized
  await act(async () => { pushSse?.('event: status\ndata: {"label":"机密阶段"}\n\n'); });
  expect(cowork.tasks.find(t => t.id === 'fg-perm')?.streamingStatus).toBe('机密阶段');
  await act(async () => { pushSse?.('event: delta\ndata: {"chunk":"机密草稿"}\n\n'); });
  expect(cowork.tasks.find(t => t.id === 'fg-perm')?.streamingResult).toBe('机密草稿');

  // Revoke permission via task-access poll
  restricted = true;
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  const masked = cowork.tasks.find(t => t.id === 'fg-perm');
  expect(masked?.contentRestricted).toBe(true);
  expect(masked?.streamingResult).toBeUndefined();
  expect(masked?.streamingStatus).toBeUndefined();
  // W78 S2: SSE stream must be aborted immediately once contentRestricted flips true
  expect(sseAbortSignals[0]?.aborted).toBe(true);

  // Late SSE status/delta after revocation must not surface
  await act(async () => { pushSse?.('event: status\ndata: {"label":"迟到阶段"}\n\n'); });
  await act(async () => { pushSse?.('event: delta\ndata: {"chunk":"迟到机密正文"}\n\n'); });
  expect(cowork.tasks.find(t => t.id === 'fg-perm')?.streamingResult).toBeUndefined();
  expect(cowork.tasks.find(t => t.id === 'fg-perm')?.streamingStatus).toBeUndefined();

  // Even after access is restored with empty result, prior streamed buffers stay evicted
  restricted = false;
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  const restored = cowork.tasks.find(t => t.id === 'fg-perm');
  expect(restored?.contentRestricted).toBeUndefined();
  expect(restored?.streamingResult).toBeUndefined();
  expect(restored?.streamingStatus).toBeUndefined();

  // Also ensure direct contentRestricted update via applyTaskUpdate suppresses any cached stream overlay
  await act(async () => { pushSse?.('event: delta\ndata: {"chunk":"新草稿"}\n\n'); });
  expect(cowork.tasks.find(t => t.id === 'fg-perm')?.streamingResult).toBe('新草稿');
  await act(async () => {
   cowork.applyTaskUpdate({ ...running, contentRestricted: true, updatedAt: '2026-12-19T11:02:00.000Z' });
  });
  const directMasked = cowork.tasks.find(t => t.id === 'fg-perm');
  expect(directMasked?.contentRestricted).toBe(true);
  expect(directMasked?.streamingResult).toBeUndefined();
  expect(directMasked?.streamingStatus).toBeUndefined();
  // W78 S2: SSE stream must be aborted immediately once contentRestricted flips true
  expect(sseAbortSignals.at(-1)?.aborted).toBe(true);
  await act(async () => { resolveNextRead?.({ done: true }); });
 });

 it.each([401, 403, 404])('W78 S2: evicts cached streamedResult/streamedStatus when SSE responds with terminal HTTP %s', async (status) => {
  vi.useFakeTimers();
  const running = {
   id: `fg-evict-${status}`, identityId: 'personal', executor: 'platform', conversationId: 'conv-evict', state: 'running',
   instructions: '流缓存清理测试', result: '', version: 1, createdAt: '2026-12-19T12:00:00.000Z', updatedAt: '2026-12-19T12:00:00.000Z',
  };
  const encoder = new TextEncoder();
  let attempt = 0;
  let pushFirst: ((chunk: string) => void) | undefined;
  let resolveNextRead: ((v: ReadableStreamReadResult<Uint8Array>) => void) | undefined;
  const fetchSpy = vi.fn().mockImplementation(async () => {
   attempt++;
   if (attempt === 1) {
    return {
     ok: true,
     status: 200,
     headers: { get: (k: string) => k.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null },
     body: {
      getReader: () => ({
       read: () => new Promise<ReadableStreamReadResult<Uint8Array>>(resolve => {
        resolveNextRead = resolve;
        pushFirst = (chunk: string) => resolve({ done: false, value: encoder.encode(chunk) });
       }),
       cancel: vi.fn(async () => undefined),
      }),
     },
    };
   }
   return { ok: false, status, headers: { get: () => null } };
  });
  vi.stubGlobal('fetch', fetchSpy);
  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   return { item: running };
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-evict' })));
  await act(async () => { pushFirst?.('event: status\ndata: {"label":"生成中"}\n\n'); });
  expect(cowork.tasks.find(t => t.id === `fg-evict-${status}`)?.streamingStatus).toBe('生成中');
  await act(async () => { pushFirst?.('event: delta\ndata: {"chunk":"未落库草稿"}\n\n'); });
  expect(cowork.tasks.find(t => t.id === `fg-evict-${status}`)?.streamingResult).toBe('未落库草稿');

  // Drop first stream -> reconnect gets terminal 401/403/404 -> streamed buffers must be evicted immediately
  await act(async () => { resolveNextRead?.({ done: true }); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_200); });
  expect(attempt).toBe(2);
  expect(cowork.tasks.find(t => t.id === `fg-evict-${status}`)?.streamingResult).toBeUndefined();
  expect(cowork.tasks.find(t => t.id === `fg-evict-${status}`)?.streamingStatus).toBeUndefined();
 });

 it('W122 BLOCKER-1: allows concurrent send() across distinct conversations while gating duplicates per conversation', async () => {
  const pending = new Map<string, { resolve: (val: unknown) => void; signal?: AbortSignal | null }>();
  api.mockImplementation(async (url: string, init?: RequestInit) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [], nextCursor: null };
   if (init?.method === 'POST' && url.endsWith('/personal-agent/tasks')) {
    const body = JSON.parse(String(init.body));
    return new Promise(resolve => { pending.set(body.conversationId, { resolve, signal: init.signal }); });
   }
   return { items: [], nextCursor: null };
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);

  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-a' })));
  let sendA!: Promise<any>;
  await act(async () => { sendA = cowork.send('来自A', [], 'conv-a'); });
  expect(pending.has('conv-a')).toBe(true);
  expect(cowork.busy).toBe(true);

  // Duplicate send on the same conversation is blocked
  const dup = await cowork.send('来自A重复', [], 'conv-a');
  expect(dup).toBeNull();

  // Switch to conv-b: busy is false and concurrent send succeeds without aborting conv-a
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-b' })));
  expect(cowork.busy).toBe(false);
  expect(pending.get('conv-a')?.signal?.aborted).toBe(false);

  let sendB!: Promise<any>;
  await act(async () => { sendB = cowork.send('来自B', [], 'conv-b'); });
  expect(pending.has('conv-b')).toBe(true);
  expect(cowork.busy).toBe(true);

  await act(async () => {
   pending.get('conv-a')!.resolve({ item: task({ id: 't-a', conversationId: 'conv-a', executor: 'platform', identityId: 'personal', instructions: '来自A', state: 'queued', result: '' }) });
   pending.get('conv-b')!.resolve({ item: task({ id: 't-b', conversationId: 'conv-b', executor: 'platform', identityId: 'personal', instructions: '来自B', state: 'queued', result: '' }) });
   await Promise.all([sendA, sendB]);
  });
  expect(cowork.busy).toBe(false);
  expect(cowork.tasks.map(t => t.id).sort()).toEqual(['t-a', 't-b']);
 });

 it('Track C P0-4 & P0-1: keeps streamedResult during done RTT without blank flash, exposes clearSendError, and unwraps floating drawer carryover prefix', async () => {
  expect(splitRequest('【此前悬浮对话】\n我：看下订单\n小竹：共3张\n【本次继续要求】\n按交期排序')).toBe('按交期排序');

  const running = {
   id: 'fg-noflash', identityId: 'personal', executor: 'platform', conversationId: 'conv-nf', state: 'running',
   instructions: '核对无白闪', result: '', version: 1, createdAt: '2026-12-20T00:00:00Z', updatedAt: '2026-12-20T00:00:00Z',
  };
  const doneTask = { ...running, state: 'succeeded', result: '已落库的最终结论', version: 2, updatedAt: '2026-12-20T00:00:05Z' };
  const sse = createControlledSseResponse();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sse.response));

  let resolveTaskRead!: (val: any) => void;
  api.mockImplementation(async (url: string, init?: RequestInit) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
   if (url.endsWith('/agent-tasks/fg-noflash')) return new Promise(resolve => { resolveTaskRead = resolve; });
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   if (init?.method === 'POST' && url.endsWith('/personal-agent/tasks')) throw Object.assign(new Error('并发任务已达上限'), { status: 429 });
   throw new Error('unexpected url: ' + url);
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-nf' })));

  // Receive streaming chunks and then SSE done while readCoworkTask is still pending
  await act(async () => {
   sse.push('event: delta\ndata: {"chunk":"流式正在输出的完整内容"}\n\n');
   sse.push('event: done\ndata: {"state":"succeeded"}\n\n');
  });
  // MUST retain streamingResult during the readCoworkTask RTT (zero blank flash!)
  expect(cowork.tasks[0]?.streamingResult).toBe('流式正在输出的完整内容');

  // Once readCoworkTask resolves with persisted result, merged result takes over and streamingResult clears
  await act(async () => {
   resolveTaskRead({ item: doneTask });
   await Promise.resolve();
  });
  expect(cowork.tasks[0]?.state).toBe('succeeded');
  expect(cowork.tasks[0]?.result).toBe('已落库的最终结论');
  expect(cowork.tasks[0]?.streamingResult).toBeUndefined();

  // clearSendError dismisses sendError cleanly
  await act(async () => { await cowork.send('触发发送错误', [], 'conv-nf'); });
  expect(cowork.sendError).toContain('并发任务已达上限');
  await act(async () => { cowork.clearSendError(); });
  expect(cowork.sendError).toBe('');
 });

 it('W3-A P0-4: merges inline done.item directly without redundant GET /agent-tasks/:taskId', async () => {
  const running = {
   id: 'fg-inline-done', identityId: 'personal', executor: 'platform', conversationId: 'conv-inline', state: 'running',
   instructions: '直推终态', result: '', version: 1, createdAt: '2026-12-21T00:00:00Z', updatedAt: '2026-12-21T00:00:00Z',
  };
  const doneTask = { ...running, state: 'succeeded', result: 'SSE直达结果', version: 2, updatedAt: '2026-12-21T00:00:05Z' };
  const sse = createControlledSseResponse();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sse.response));

  let taskGets = 0;
  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
   if (url.endsWith('/agent-tasks/fg-inline-done')) { taskGets++; return { item: doneTask }; }
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   throw new Error('unexpected url: ' + url);
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-inline' })));

  await act(async () => {
   sse.push('event: delta\ndata: {"chunk":"SSE直达"}\n\n');
   sse.push(`event: done\ndata: ${JSON.stringify({ state: 'succeeded', item: doneTask })}\n\n`);
  });

  expect(taskGets).toBe(0);
  expect(cowork.tasks[0]).toMatchObject({ id: 'fg-inline-done', state: 'succeeded', result: 'SSE直达结果' });
  expect(cowork.tasks[0]?.streamingResult).toBeUndefined();
 });

 it('W3-A P1-4: rebuilds degraded SSE on window.online & visibilitychange and atomically replaces streamedResults on reconnect without blank flash', async () => {
  vi.useFakeTimers();
  const running = {
   id: 'fg-online', identityId: 'personal', executor: 'platform', conversationId: 'conv-online', state: 'running',
   instructions: '断线无闪重连', result: '', version: 1, createdAt: '2026-12-21T00:00:00Z', updatedAt: '2026-12-21T00:00:00Z',
  };
  const firstSse = createControlledSseResponse();
  const recoveredSse = createControlledSseResponse();
  const visibilitySse = createControlledSseResponse();
  const fetchSpy = vi.fn()
   .mockResolvedValueOnce(firstSse.response) // attempt 0
   .mockRejectedValueOnce(new Error('offline 1')) // attempt 1
   .mockRejectedValueOnce(new Error('offline 2')) // attempt 2
   .mockRejectedValueOnce(new Error('offline 3')) // attempt 3 -> enters exhausted degraded wait
   .mockResolvedValueOnce(recoveredSse.response) // rebuilt by window.online!
   .mockRejectedValueOnce(new Error('offline 4'))
   .mockRejectedValueOnce(new Error('offline 5'))
   .mockRejectedValueOnce(new Error('offline 6'))
   .mockResolvedValueOnce(visibilitySse.response); // rebuilt by visibilitychange!
  vi.stubGlobal('fetch', fetchSpy);

  api.mockImplementation(async (url: string) => {
   if (url.includes('/agent-identities')) return { items: [{ id: 'personal', kind: 'personal', state: 'active' }] };
   if (url.endsWith('/agent-task-capabilities')) return { platformAvailable: true };
   if (url.endsWith('/agent-tasks')) return { items: [running], nextCursor: null };
   if (url.endsWith('/agent-tasks/fg-online')) return { item: running };
   if (url.includes('/personal-agent/task-access')) return { restrictedIds: [] };
   throw new Error('unexpected url: ' + url);
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { conversationId: 'conv-online' })));

  // Stream initial partial text, then exhaust all 4 attempts -> degraded
  await act(async () => { firstSse.push('event: delta\ndata: {"chunk":"首段内容"}\n\n'); });
  expect(cowork.tasks[0]?.streamingResult).toBe('首段内容');
  await act(async () => { firstSse.fail(new Error('net down')); });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(fetchSpy).toHaveBeenCalledTimes(4);
  // Existing streamedResult stays intact while degraded (no blank flash!)
  expect(cowork.tasks[0]?.streamingResult).toBe('首段内容');

  // Fire window.online -> immediately resets retry counter and reconnects SSE
  await act(async () => {
   window.dispatchEvent(new Event('online'));
   await Promise.resolve();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(5);
  // Receiving response headers + keepalive MUST NOT clear streamedResults (zero blank flash!)
  await act(async () => { recoveredSse.push(': keepalive\n\n'); });
  expect(cowork.tasks[0]?.streamingResult).toBe('首段内容');

  // First delta after reconnect atomically replaces snapshot (no duplication!) and subsequent deltas append
  await act(async () => { recoveredSse.push('event: delta\ndata: {"chunk":"首段内容，续写第二段"}\n\n'); });
  expect(cowork.tasks[0]?.streamingResult).toBe('首段内容，续写第二段');
  await act(async () => {
    recoveredSse.push('event: delta\ndata: {"chunk":"完毕"}\n\n');
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(cowork.tasks[0]?.streamingResult).toBe('首段内容，续写第二段完毕');

  // Drop again -> exhaust 3 retries -> document visibilitychange='visible' also rebuilds SSE!
  await act(async () => { recoveredSse.fail(new Error('net down 2')); });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(fetchSpy).toHaveBeenCalledTimes(8);
  await act(async () => {
   Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
   document.dispatchEvent(new Event('visibilitychange'));
   await Promise.resolve();
  });
  expect(fetchSpy).toHaveBeenCalledTimes(9);
  expect(cowork.tasks[0]?.streamingResult).toBe('首段内容，续写第二段完毕');

  // Reconnect receiving reset clears buffer cleanly
  await act(async () => { visibilitySse.push('event: reset\ndata: {}\n\n'); });
  expect(cowork.tasks[0]?.streamingResult).toBeUndefined();
 });
});
