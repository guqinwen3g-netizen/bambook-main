import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as mistContract from '../shared/mistWorkspace';
import { createMistState } from '../shared/mistWorkspace';
import { createPlatformCompanySettings } from './companySettings';
import { MistRepository, mistChangeKeys, REVISION_MARKER_HASH } from '../mist/repository';
import { MistPrivateFiles } from '../mist/files';
import { MemoryMistDatabase, testAuthority } from '../mist/__tests__/support';
import { SYSTEM_ROLE_IDS, getDefaultScopeListForRole } from '../_shared/rolePermissionMatrix';
import type { TokenPayload } from '../auth/service';

const prior: TokenPayload = { userId: 'platform', roles: [], permissions: [], departmentIds: [], platformOnly: true };
function fixture() {
  const ctx = { id: () => crypto.randomUUID(), now: '2026-10-26T00:00:00Z', actorId: 'owner', actorName: '负责人', can: () => true };
  let row: any = { id: 'workspace', ownerId: 'owner', companyId: 'c1', revision: 3, state: createMistState(ctx, 'demo') };
  const user: any = { id: 'platform', displayName: '平台人员', status: 'active', platformRole: 'platform_admin', deletedAt: null, roles: [], metadata: {} };
  const receipts = new Map<string, any>();
  const db: any = {
    $queryRawUnsafe: vi.fn(async () => []),
    userAccount: { findFirst: vi.fn(async () => user) },
    company: { findFirst: vi.fn(async ({ where }: any) => where.id === 'c1' ? { id: 'c1', name: '雾织', status: 'suspended' } : null) },
    companyMember: { findFirst: vi.fn(async () => ({ userId: 'owner' })) },
    mistWorkspace: {
      findMany: vi.fn(async () => row ? [row] : []), findFirst: vi.fn(async () => row),
      update: vi.fn(async ({ data }: any) => row = { ...row, ...data }),
      create: vi.fn(async ({ data }: any) => row = data),
    },
    mistCommandReceipt: { findUnique: vi.fn(async ({ where }: any) => receipts.get(where.workspaceId_requestId.requestId) ?? null), create: vi.fn(async ({ data }: any) => { receipts.set(data.requestId, data); return data; }) },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  db.$transaction = async (work: any) => { const old = structuredClone(row), saved = new Map(receipts); try { return await work(db); } catch (e) { row = old; receipts.clear(); for (const [key, value] of saved) receipts.set(key, value); throw e; } };
  return { db, user, receipts, get row() { return row; }, clear: () => { row = null; }, service: createPlatformCompanySettings(db) };
}
const input = { requestId: 'settings-request-001', expectedRevision: 3, patch: { workspaceName: '雾织贸易' } };

describe('platform company settings', () => {
  it('reads a suspended company without membership and returns no business state', async () => {
    const f = fixture(), snapshot = await f.service.read(prior, 'c1');
    expect(snapshot.settings.workspaceName).toBeTruthy();
    expect(snapshot).not.toHaveProperty('state'); expect(snapshot).not.toHaveProperty('orders');
    expect(snapshot.events.every(event => event.entityType === 'settings')).toBe(true);
    expect(f.db.companyMember.findFirst).not.toHaveBeenCalled();
  });
  it('saves only settings with the platform actor and replays the same request once', async () => {
    const f = fixture(), before = structuredClone(f.row.state);
    const first = await f.service.update(prior, 'c1', input), again = await f.service.update(prior, 'c1', input);
    expect(first.snapshot.revision).toBe(4); expect(again.replayed).toBe(true);
    expect(f.db.mistWorkspace.update).toHaveBeenCalledTimes(1);
    for (const key of Object.keys(before).filter(key => !['settings', 'events'].includes(key))) expect(f.row.state[key]).toEqual(before[key]);
    expect(f.row.ownerId).toBe('owner');
    expect(f.db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ actorId: 'platform', targetId: 'c1', action: 'platform_company_settings_update' }) }));
  });
  it('rejects stale versions, reused requests and fields outside company configuration', async () => {
    const f = fixture();
    await expect(f.service.update(prior, 'c1', { ...input, expectedRevision: 1 })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    await expect(f.service.update(prior, 'c1', { ...input, patch: { businessClock: {} } as any })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await f.service.update(prior, 'c1', input);
    await expect(f.service.update(prior, 'c1', { ...input, patch: { workspaceName: '另一名称' } })).rejects.toMatchObject({ code: 'REQUEST_CONFLICT' });
  });
  it('rejects company users, withdrawn platform access and a different selected company', async () => {
    const f = fixture(); f.user.platformRole = null;
    await expect(f.service.read(prior, 'c1')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    f.user.platformRole = 'platform_admin';
    await expect(f.service.read({ ...prior, platformCompany: { companyId: 'c2', companyName: '另一公司', startedAt: '2026-10-26' } }, 'c1')).rejects.toMatchObject({ code: 'PLATFORM_COMPANY_ACCESS_DENIED' });
    f.user.status = 'disabled'; await expect(f.service.update(prior, 'c1', input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('rolls back a write if its platform audit cannot be stored', async () => {
    const f = fixture(), before = structuredClone(f.row);
    f.db.auditLog.create.mockRejectedValue(new Error('audit unavailable'));
    await expect(f.service.update(prior, 'c1', input)).rejects.toThrow('audit unavailable');
    expect(f.row).toEqual(before);
  });
  it('reads an unopened company without creating data, then initializes under its real member', async () => {
    const f = fixture(); f.clear();
    expect((await f.service.read(prior, 'c1')).workspaceId).toBeNull(); expect(f.row).toBeNull();
    await f.service.update(prior, 'c1', { ...input, expectedRevision: 0 });
    expect(f.row.ownerId).toBe('owner'); expect(f.row.companyId).toBe('c1'); expect(f.row.slug).toBe('company@c1');
    expect(f.row.state.settings.profileName).not.toBe('平台人员');
  });

  it('backfills registered legalName/englishName on unopened read and initializes with owner identity instead of platform operator name', async () => {
    const f = fixture(); f.clear();
    f.db.company.findFirst.mockImplementation(async ({ where }: any) => where.id === 'c1'
      ? { id: 'c1', name: '雾织', legalName: '雾织纺织有限公司', englishName: 'Mist Textile Co., Ltd.', status: 'active' }
      : null);
    f.db.companyMember.findFirst.mockResolvedValue({
      userId: 'owner',
      user: { displayName: '林青老板', email: 'boss@mist.test' },
    });

    const before = await f.service.read(prior, 'c1');
    expect(before.workspaceId).toBeNull();
    expect(before.settings.workspaceName).toBe('雾织');
    expect(before.settings.companyProfile).toMatchObject({
      legalName: '雾织纺织有限公司',
      englishName: 'Mist Textile Co., Ltd.',
    });

    const updated = await f.service.update(prior, 'c1', {
      requestId: 'preconfigure-notifications-01',
      expectedRevision: 0,
      patch: { notifications: { digest: true } },
    });
    expect(f.row.slug).toBe('company@c1');
    expect(f.row.ownerId).toBe('owner');
    expect(f.row.state.settings.profileName).toBe('林青老板');
    expect(f.row.state.settings.profileEmail).toBe('boss@mist.test');
    expect(f.row.state.settings.profileName).not.toBe('平台人员');
    expect(f.row.state.settings.companyProfile).toMatchObject({
      legalName: '雾织纺织有限公司',
      englishName: 'Mist Textile Co., Ltd.',
    });
    expect(updated.snapshot.settings.notifications.digest).toBe(true);
    expect(updated.snapshot.events[0]?.actor).toBe('平台人员');
  });

  it('backfills englishName alone on unopened company read and update without dropping it', async () => {
    const f = fixture(); f.clear();
    f.db.company.findFirst.mockImplementation(async ({ where }: any) => where.id === 'c1'
      ? { id: 'c1', name: 'Mist Only EN', legalName: null, englishName: 'Mist Only EN Ltd.', status: 'active' }
      : null);
    f.db.companyMember.findFirst.mockResolvedValue({
      userId: 'owner',
      user: { displayName: 'Alex Chen', email: 'alex@mist.test' },
    });

    const snap = await f.service.read(prior, 'c1');
    expect(snap.settings.companyProfile).toMatchObject({ legalName: '', englishName: 'Mist Only EN Ltd.' });

    await f.service.update(prior, 'c1', {
      requestId: 'preconfigure-en-only-01',
      expectedRevision: 0,
      patch: { companyProfile: { address: 'Shanghai' } },
    });
    expect(f.row.state.settings.companyProfile).toMatchObject({
      legalName: '',
      englishName: 'Mist Only EN Ltd.',
      address: 'Shanghai',
    });
  });
  it('maintains settings for an archived workspace without restoring or duplicating it', async () => {
    const f = fixture(); f.row.state.workspaceArchive = { at: '2026-10-01', actorId: 'owner', actorName: '负责人' };
    await f.service.update(prior, 'c1', input);
    expect(f.row.state.workspaceArchive.at).toBe('2026-10-01'); expect(f.db.mistWorkspace.create).not.toHaveBeenCalled();
  });
  it('does not grant workspace ownership to an arbitrary company member', async () => {
    const f = fixture(); f.clear(); f.db.companyMember.findFirst.mockResolvedValue(null);
    await expect(f.service.update(prior, 'c1', { ...input, expectedRevision: 0 })).rejects.toMatchObject({ code: 'OWNER_REQUIRED' });
    const where=f.db.companyMember.findFirst.mock.calls[0][0].where;
    expect(where.user).toMatchObject({status:'active',deletedAt:null,platformRole:null});
    expect(where.OR[0]).toEqual({userId:{in:[]}});
    expect(where.OR[1].user.roles.some.role.companyId).toBe('c1');
    expect(f.db.mistWorkspace.create).not.toHaveBeenCalled();
  });

  it('writes a mist-revision:<next> change-keys receipt in the same transaction and rolls it back on failure', async () => {
    const f = fixture(), beforeState = structuredClone(f.row.state);
    const saved = await f.service.update(prior, 'c1', input);
    expect(saved.snapshot.revision).toBe(4);
    const marker = f.receipts.get('mist-revision:4');
    expect(marker).toMatchObject({
      workspaceId: 'workspace',
      requestId: 'mist-revision:4',
      actorId: 'platform',
      inputHash: REVISION_MARKER_HASH,
      expectedRevision: 3,
      result: {
        revision: 4,
        keys: expect.arrayContaining([['k:settings', 'k:workspaceName']]),
      },
    });
    expect(marker.result.keys).toEqual(mistChangeKeys(beforeState, f.row.state));

    // 审计失败回滚时，版本变更键回执一并回滚
    f.db.auditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(f.service.update(prior, 'c1', { requestId: 'settings-request-002', expectedRevision: 4, patch: { workspaceName: '回滚名称' } })).rejects.toThrow('audit unavailable');
    expect(f.receipts.has('mist-revision:5')).toBe(false);
  });

  it('allows pending AI proposals created before a platform settings update to rebase cleanly while still rejecting conflicting settings writes', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'platform-settings-rebase-'));
    try {
      const companyId = '11111111-1111-4111-8111-111111111111';
      const workspaceId = randomUUID();
      const db = new MemoryMistDatabase();
      const auth = testAuthority();
      const ownerPerms = [...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN), 'ai:chat', 'ai:write:low', 'ai:write:medium', 'ai:write:high'];
      auth.users.set('owner', { active: true, permissions: ownerPerms });
      db.companies.push({ id: companyId, name: '雾织' });
      db.companyMembers.push({ companyId, userId: 'owner', status: 'active' });
      const ctx = { id: randomUUID, now: '2026-10-26T00:00:00Z', actorId: 'owner', actorName: '负责人', can: () => true };
      const initialState = createMistState(ctx, 'empty');
      initialState.customers.push({ id: 'cust-1', name: '客户甲', ownerId: 'owner', status: 'active' } as any);
      initialState.agentProposals = [{
        id: 'prop-1',
        ownerId: 'owner',
        owner: '负责人',
        command: { type: 'contact.save', payload: { customerId: 'cust-1', name: '林联系人', role: '采购', email: 'lin@client.test', phone: '' } },
        summary: ['新增客户联系人 林联系人'],
        createdAt: '2026-10-26T00:00:00Z',
        sourceRevision: 3,
        state: 'pending',
      }];
      db.workspaces.set(workspaceId, {
        id: workspaceId,
        companyId,
        ownerId: 'owner',
        slug: `company@${companyId}`,
        name: initialState.settings.workspaceName,
        revision: 3,
        state: initialState,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const platformUser = { id: 'platform', displayName: '平台人员', status: 'active', platformRole: 'platform_admin', deletedAt: null, roles: [], metadata: {} };
      const settingsDb: any = {
        $transaction: (work: any) => db.$transaction(tx => work({
          ...tx,
          userAccount: { ...tx.userAccount, findFirst: vi.fn(async () => platformUser) },
          company: { findFirst: vi.fn(async ({ where }: any) => where.id === companyId ? { id: companyId, name: '雾织', status: 'active' } : null) },
          companyMember: { ...tx.companyMember, findFirst: vi.fn(async () => ({ userId: 'owner' })) },
          auditLog: { create: vi.fn(async () => ({})) },
        })),
      };

      // 1. 平台后台更新公司设置（revision 3 -> 4），同步写入 mist-revision:4 变更键回执
      const settingsService = createPlatformCompanySettings(settingsDb);
      const updated = await settingsService.update(prior, companyId, {
        requestId: 'platform-settings-rebase-001',
        expectedRevision: 3,
        patch: { workspaceName: '雾织国际' },
      });
      expect(updated.snapshot.revision).toBe(4);
      expect(db.receipts.get(`${workspaceId}:mist-revision:4`)).toMatchObject({
        inputHash: REVISION_MARKER_HASH,
        result: { revision: 4, keys: expect.arrayContaining([['k:settings', 'k:workspaceName']]) },
      });

      // 2. 公司负责人在不知道平台更新的情况下，基于旧版本确认先前待确认的小竹 AI 提议（sourceRevision: 3）→ 自动 rebase 成功！
      const repo = new MistRepository(db, mistContract, new MistPrivateFiles(dir), auth.authorize);
      const ownerActor: TokenPayload = {
        userId: 'owner',
        companyId,
        displayName: '负责人',
        roles: ['owner'],
        roleIds: [`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${companyId}`],
        permissions: ownerPerms,
        departmentIds: [],
        authorizationLoaded: true,
      };
      const confirmed = await repo.execute(ownerActor, workspaceId, {
        requestId: 'confirm-ai-proposal-after-platform-settings',
        expectedRevision: 3,
        command: { type: 'agent.proposal.confirm', payload: { id: 'prop-1' } },
      });
      expect(confirmed.receipt.revision).toBe(5);
      const currentRow = db.workspaces.get(workspaceId);
      expect(currentRow.state.settings.workspaceName).toBe('雾织国际');
      expect(currentRow.state.agentProposals.find((p: any) => p.id === 'prop-1')?.state).toBe('confirmed');
      expect(currentRow.state.contacts.some((c: any) => c.name === '林联系人')).toBe(true);

      // 3. 冲突写（基于 revision 3 同样修改 settings.workspaceName）仍准确报 409 REVISION_CONFLICT，不覆盖平台修改
      await expect(repo.execute(ownerActor, workspaceId, {
        requestId: 'conflicting-stale-settings-update',
        expectedRevision: 3,
        command: { type: 'settings.update', payload: { workspaceName: '旧页面覆盖名' } },
      })).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
      expect(db.workspaces.get(workspaceId).state.settings.workspaceName).toBe('雾织国际');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
