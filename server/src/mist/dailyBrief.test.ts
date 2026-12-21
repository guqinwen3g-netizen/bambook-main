import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createMistLocalRuntime } from './local';
import { createMistServer } from './server';
import { SERVICE_KEY_HEADER } from './agentIdentities';
import { waitDailyBriefInFlightForTests } from './dailyBrief';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'daily-brief-'));
  vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
  vi.stubEnv('NODE_ENV', 'test');
});

afterEach(async () => {
  await waitDailyBriefInFlightForTests();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

describe('backend AI daily brief (per user × day × scopeHash)', () => {
  it('returns instant rule brief on first visit, upgrades silently via cached AI brief without changing revision, validates ref whitelist, enforces cooldown, and invalidates on scope change', async () => {
    const complete = vi.fn(async () => JSON.stringify({
      headline: '今天优先盯紧在途开发与待办，其余业务平稳推进。',
      items: [
        { ref: 'R1', strong: '优先跟进重点', text: '先核对第一条核心事项的进展与交期。', urgency: 'high' },
        { ref: 'R999', strong: '无目标补充项', text: '不存在的 ref 应被安全忽略。', urgency: 'info' },
      ],
      followUp: '今天最需要我先拍板的是哪一项？',
    }));

    const local = createMistLocalRuntime({ directory });
    const ceiling: { value: string[] | null } = { value: null };
    const origAuthorize = local.authorize;
    local.authorize = (db, prior, permission) =>
      origAuthorize(db, ceiling.value === null ? prior : { ...prior, permissionCeiling: ceiling.value }, permission);

    const app = createMistServer(undefined, { local, assistantDeps: { complete } });
    const human = request.agent(app);
    await human.get('/api/mist/session').expect(200);
    const wsBefore = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${wsBefore.id}`;

    // 1. 首访立即返回确定性 rule 简报并后台触发一次异步 AI 升级
    const first = (await human.get(`${base}/daily-brief?locale=zh-CN`).expect(200)).body;
    expect(first.brief.source).toBe('rule');
    expect(first.brief.headline).toBeTruthy();
    expect(first.brief.items.length).toBeGreaterThan(0);
    expect(first.generating).toBe(true);

    await waitDailyBriefInFlightForTests();
    expect(complete).toHaveBeenCalledTimes(1);

    // 2. 再次访问直接命中当日 AI 缓存（0 额外模型调用），且业务 revision 未变、不产生任务通知
    const second = (await human.get(`${base}/daily-brief?locale=zh-CN`).expect(200)).body;
    expect(second.brief.source).toBe('ai');
    expect(second.brief.headline).toBe('今天优先盯紧在途开发与待办，其余业务平稳推进。');
    expect(second.brief.items).toHaveLength(2);
    expect(second.brief.items[0].target).toBeDefined();
    expect(second.brief.items[1].target).toBeUndefined(); // R999 幻觉链接已被白名单剔除
    expect(second.generating).toBe(false);
    expect(complete).toHaveBeenCalledTimes(1);

    const wsAfter = (await human.get(base).expect(200)).body.workspace;
    expect(wsAfter.revision).toBe(wsBefore.revision);
    expect((await human.get(`${base}/agent-task-notices`).expect(200)).body.items).toEqual([]);

    // 3. 15 分钟冷却内手动刷新不会重复调模型，且不报错
    const cooled = (await human.post(`${base}/daily-brief/refresh`).send({ locale: 'zh-CN' }).expect(200)).body;
    expect(cooled.brief.source).toBe('ai');
    expect(cooled.canRefresh).toBe(false);
    expect(cooled.brief.cooldownUntil).toBeTruthy();
    expect(complete).toHaveBeenCalledTimes(1);

    // 4. 权限范围缩小后 scopeHash 变化 -> 自动失效旧 AI 简报，不泄露高权限缓存
    ceiling.value = ['orders:read'];
    const restricted = (await human.get(`${base}/daily-brief?locale=zh-CN`).expect(200)).body;
    expect(restricted.brief.source).toBe('rule');
    expect(restricted.generating).toBe(false); // 缺少 ai:chat，不触发模型生成
    expect(restricted.brief.headline).not.toBe('今天优先盯紧在途开发与待办，其余业务平稳推进。');

    // 5. Agent 服务密钥不可直接访问个人简报
    ceiling.value = null;
    const identityId = randomUUID();
    await human.post(`${base}/agent-identities`).send({ id: identityId, name: '只读助理', ownerId: 'local-operator', mode: 'read' }).expect(201);
    const key = (await human.post(`${base}/agent-identities/${identityId}/issue`).send({ requestId: randomUUID(), version: 1 }).expect(200)).body.token;
    await request(app).get(`${base}/daily-brief`).set(SERVICE_KEY_HEADER, key).expect(403);
  });
});
