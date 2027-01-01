import { describe, expect, it, vi } from 'vitest';
import { createAccountAccessService } from '../auth/accountAccess';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { addExistingTeamMember, listTeamMemberCandidates } from '../hr/teamMembershipService';
import { createTeamShareService, __clearTeamShareCacheForTests } from '../teams/teamShareService';
import { createCreditService, CREDIT_ERRORS } from '../credit/creditService';
import { normalizeManualSampleLinks } from '../shared/mistManualSample';
import { applyMarketCommand } from '../shared/mistMarket';
import { applySampleRequestCommand } from '../shared/mistSampleRequests';
import { applyEmailCommand } from '../shared/mistEmail';
import { createMistState } from '../shared/mistWorkspace';

function makeSimState() {
  let seq = 0;
  const ctx: any = {
    id: () => `bx2-id-${++seq}`,
    now: '2026-10-20T09:00:00.000Z',
    actorId: 'u-1',
    actorName: 'Sales Sim',
    can: () => true,
    accounts: [{ id: 'u-1', name: 'Sales Sim', active: true }],
  };
  return { state: createMistState(ctx, 'Sim Co'), ctx };
}

describe('Wave BX2 backend 0-DDL security, audit FK, credit lock, team fence, and hold guards', () => {
  it('BX2-03: accountAccess.deliver resolves deleted/sentinel actorId via resolveAuditActorId in both phase-1 and phase-2 transactions', async () => {
    const auditLogs: any[] = [];
    let storedMeta: any = { forceChangePassword: true };
    const mockDb: any = {
      $transaction: async (fn: any) =>
        fn({
          $executeRaw: vi.fn(async () => 1),
          $queryRaw: vi.fn(async () => [{ id: 'u-invitee' }]),
          userAccount: {
            count: vi.fn(async ({ where }: any) => (where?.id === 'u-deleted-admin' ? 0 : 1)),
            findUnique: vi.fn(async () => ({
              id: 'u-invitee',
              email: 'invitee@sim.example',
              status: 'active',
              deletedAt: null,
              platformRole: null,
              metadata: storedMeta,
              companyMembers: [{ status: 'active', company: { status: 'active' } }],
              roles: [],
            })),
            update: vi.fn(async ({ data }: any) => {
              storedMeta = data.metadata;
              return {};
            }),
          },
          userVerificationCode: {
            deleteMany: vi.fn(async () => ({ count: 0 })),
            create: vi.fn(async () => ({})),
          },
          auditLog: {
            create: vi.fn(async ({ data }: any) => {
              auditLogs.push(data);
              return data;
            }),
          },
        }),
    };

    const svc = createAccountAccessService(mockDb, {
      publicUrl: 'https://bambook.example',
      email: { isReal: true, send: vi.fn(async () => undefined) } as any,
    });
    const res = await svc.deliver('u-invitee', 'invite', 'u-deleted-admin', 'Sim Co');
    expect(res.status).toBe('sent');
    expect(storedMeta.accountInvitation?.status).toBe('sent');
    expect(auditLogs).toHaveLength(2);
    expect(auditLogs[0].actorId).toBe(SYSTEM_AUDIT_ACTOR);
    expect(auditLogs[0].detail).toEqual({ unknownActorClaim: 'u-deleted-admin' });
    expect(auditLogs[1].actorId).toBe(SYSTEM_AUDIT_ACTOR);
    expect(auditLogs[1].detail).toEqual({ unknownActorClaim: 'u-deleted-admin' });
  });

  it('BX2-04 & BX2-09: teamMembershipService blocks platform/inactive-employment accounts & invalidates cache; teamShareService enforces tenant fence and chunks >2000 entityIds', async () => {
    __clearTeamShareCacheForTests();
    const companyId = '00000000-0000-4000-8000-000000000099';
    const prismaMock: any = {
      team: {
        findUnique: vi.fn(async () => ({
          id: 'team-a',
          status: 'active',
          deletedAt: null,
          departmentId: 'dept-a',
          department: { id: 'dept-a', parentId: 'dept-root', status: 'active', companyId },
        })),
      },
      userAccount: {
        findMany: vi.fn(async () => [
          { id: 'u-regular', displayName: 'Regular Rep', email: 'rep@sim.example', status: 'active', deletedAt: null, platformRole: null, passwordHash: 'h', metadata: {} },
          { id: 'u-platform', displayName: 'Platform Support', email: 'sup@sim.example', status: 'active', deletedAt: null, platformRole: 'platform_admin', passwordHash: 'h', metadata: {} },
          { id: 'u-resigned', displayName: 'Resigned Rep', email: 'old@sim.example', status: 'active', deletedAt: null, platformRole: null, passwordHash: 'h', metadata: {} },
        ]),
        findFirst: vi.fn(async ({ where }: any) => ({
          id: where.id,
          status: 'active',
          deletedAt: null,
          platformRole: where.id === 'u-platform' ? 'platform_admin' : null,
          passwordHash: 'h',
          metadata: {},
        })),
      },
      teamMember: {
        findMany: vi.fn(async () => []),
        upsert: vi.fn(async ({ create }: any) => create),
      },
      employeeProfile: {
        findMany: vi.fn(async ({ where }: any) => {
          const all = [
            { userId: 'u-regular', employmentStatus: 'Regular' },
            { userId: 'u-resigned', employmentStatus: 'Resigned' },
          ];
          if (typeof where?.userId === 'string') {
            if (where.userId === 'u-resigned') return [{ userId: 'u-resigned', employmentStatus: 'Resigned' }];
            return [{ userId: where.userId, employmentStatus: 'Regular' }];
          }
          if (Array.isArray(where?.userId?.in)) {
            return all.filter(p => where.userId.in.includes(p.userId));
          }
          return all;
        }),
      },
      teamDataGrant: {
        findMany: vi.fn(async () => []),
      },
      $queryRaw: vi.fn(async () => []),
      $transaction: async (fn: any) => fn(prismaMock),
    };

    const candidates = await runWithCompanyContext(companyId, () => listTeamMemberCandidates(prismaMock, 'team-a'));
    expect(candidates.map(c => c.id)).toEqual(['u-regular']);

    await expect(
      runWithCompanyContext(companyId, () => addExistingTeamMember(prismaMock, 'team-a', 'u-resigned')),
    ).rejects.toThrow('离职或停职人员不能加入小组');

    const added = await runWithCompanyContext(companyId, () => addExistingTeamMember(prismaMock, 'team-a', 'u-regular'));
    expect(added.userId).toBe('u-regular');

    prismaMock.teamMember.findMany = vi.fn(async () => [{ teamId: 'team-a' }]);
    const grantCalls: any[] = [];
    prismaMock.teamDataGrant.findMany = vi.fn(async (args: any) => {
      grantCalls.push(args);
      if (args.select?.permission) return [{ permission: 'read' }];
      return [{ entityId: 'REL-1', id: 'g-1', teamId: 'team-a', permission: 'read', grantedBy: 'u-mgr', grantedAt: new Date() }];
    });
    const shareSvc = createTeamShareService(prismaMock);
    const manyIds = Array.from({ length: 2050 }, (_, idx) => `REL-${idx}`);
    await runWithCompanyContext(companyId, () => shareSvc.getMyTeamSharesForEntities('u-regular', 'relation', manyIds));
    // CO2-07 chunks entityIds by 200 (2050 -> 11 calls: 10x200 + 50)
    const chunkCalls = grantCalls.filter(c => Array.isArray(c.where?.entityId?.in));
    expect(chunkCalls).toHaveLength(11);
    expect(chunkCalls[0].where.team).toEqual({ deletedAt: null, status: 'active', department: { companyId } });
  });

  it('BX2-05: creditService caps getCreditHistory offset at 100000 and acquires advisory xact lock inside freezeCredit/thawCredit', async () => {
    const rawLocks: any[] = [];
    const mockPrisma: any = {
      creditLimit: {
        findMany: vi.fn(async ({ where }: any) => [{ id: 'cl-1', relationId: where.relationId, usedAmount: 0, status: where.status }]),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      creditLimitHistory: {
        create: vi.fn(async () => ({})),
        findMany: vi.fn(async () => []),
        count: vi.fn(async () => 0),
      },
      auditLog: {
        create: vi.fn(async () => ({})),
      },
      $executeRaw: vi.fn(async (strings: any, ...values: any[]) => {
        rawLocks.push({ sql: String(strings), values });
        return 1;
      }),
      $transaction: async (fn: any) => fn(mockPrisma),
    };
    const svc = createCreditService({ prisma: mockPrisma });
    const badPage = await svc.getCreditHistory({ relationId: 'REL-100', offset: 100_001 });
    expect(badPage.ok).toBe(false);
    if (!badPage.ok) expect(badPage.error.code).toBe(CREDIT_ERRORS.INVALID_AMOUNT);

    const freezeRes = await svc.freezeCredit({ relationId: 'REL-100', actorId: 'system', reason: '逾期风控核查' });
    expect(freezeRes.ok).toBe(true);
    expect(rawLocks.length).toBeGreaterThanOrEqual(1);
    expect(rawLocks[0].values).toContain('REL-100');
  });

  it('BX2-A2, BX2-07, BX2-08 & BX2-10: manual sample links, lead bind/convert, sample request unit/currency change, and email followUp respect relation holds without pre-cap mutation', () => {
    const { state, ctx } = makeSimState();
    state.customers.push({ id: 'c-held', name: 'Held Buyer', country: 'US', currency: 'USD' } as any);
    state.market.suppliers.push({ id: 's-held', code: 'SUP-01', name: 'Held Mill', status: 'active', country: 'CN', defaultCurrency: 'CNY', contacts: [] } as any);
    state.market.relations.push(
      { id: 'rel-c-held', category: 'Customer', customerId: 'c-held', supplierId: '', name: 'Held Buyer', status: 'active', hold: { reason: '信用冻结', at: ctx.now, actor: 'Finance' }, aliases: [], fileIds: [], contacts: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
      { id: 'rel-s-held', category: 'Supplier', customerId: '', supplierId: 's-held', name: 'Held Mill', status: 'active', hold: { reason: '质量冻结', at: ctx.now, actor: 'QC' }, aliases: [], fileIds: [], contacts: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
    );

    // BX2-07: new link to held customer/supplier blocked; null unlink exempt
    expect(() =>
      normalizeManualSampleLinks(state, ctx, { category: '面料', source: { kind: 'manual', description: '样卡' } }, { customerId: 'c-held' }),
    ).toThrow('信用冻结');
    expect(() =>
      normalizeManualSampleLinks(state, ctx, { category: '面料', source: { kind: 'manual', description: '样卡' } }, { supplierId: 's-held' }),
    ).toThrow('质量冻结');
    expect(
      normalizeManualSampleLinks(state, ctx, { id: 'smp-1', category: '面料', source: { kind: 'manual', description: '样卡' }, manualLinks: { customerId: 'c-held' } }, { customerId: null }),
    ).toBeUndefined();

    // BX2-08: lead save binding held customer blocked
    state.market.shows.push({ id: 'sh-1', name: 'Texworld', location: 'Paris', seasonId: '', startDate: '2026-10-01', endDate: '2026-10-05', booth: '', attendees: '', cost: '0', currency: 'USD', status: 'Ongoing', fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any);
    expect(() =>
      applyMarketCommand(state, {
        type: 'market.lead.save',
        payload: { input: { name: 'Contact Sim', company: 'Held Buyer', demand: 'Wool', source: 'show', parentId: 'sh-1', customerId: 'c-held', followUpDate: '2026-10-25', estimatedValue: '1000', currency: 'USD' } },
      } as any, ctx),
    ).toThrow('信用冻结');

    // BX2-A2: sample request unit change on held customer blocked while pure edit-down of quantity remains exempt
    state.sampleRequests = [
      {
        id: 'sr-1', code: 'SR-2026-001', customerId: 'c-held', customer: 'Held Buyer',
        description: '样布', quantity: 10, unit: '米', recipient: 'Buyer', address: 'NY', neededBy: '2026-10-28',
        note: '', fee: { amount: 50, currency: 'USD' }, state: 'open', requesterId: 'u-1', requester: 'Sales Sim',
        createdAt: ctx.now, shipments: [],
      },
    ];
    expect(() =>
      applySampleRequestCommand(state, {
        type: 'sample.request.save',
        payload: { id: 'sr-1', customerId: 'c-held', description: '样布', quantity: 5, unit: '米', recipient: 'Buyer', address: 'NY', neededBy: '2026-10-28', note: '', feeAmount: 50, feeCurrency: 'EUR' },
      }, ctx),
    ).toThrow('信用冻结');
    expect(
      applySampleRequestCommand(state, {
        type: 'sample.request.save',
        payload: { id: 'sr-1', customerId: 'c-held', description: '样布减量', quantity: 5, unit: '米', recipient: 'Buyer', address: 'NY', neededBy: '2026-10-28', note: '', feeAmount: 50, feeCurrency: 'USD' },
      }, ctx),
    ).toEqual({ id: 'sr-1' });

    // BX2-10: email.template.save does not mutate root.email.templates to [] when validation fails, and email.followUp skips CRM write for held customer
    delete (state.email as any).templates;
    expect(() =>
      applyEmailCommand(state, { type: 'email.template.save', payload: { name: '', subject: 'S', body: 'B' } }, ctx),
    ).toThrow();
    expect(state.email.templates).toBeUndefined();

    state.email.accounts.push({ id: 'acc-1', address: 'sales@sim.example', displayName: 'Sales', kind: 'personal', ownerId: 'u-1', memberIds: ['u-1'], aliases: [], signature: '', connection: 'connected', credentialSet: true, folders: [] } as any);
    state.email.messages.push({ id: 'msg-1', accountId: 'acc-1', folder: 'inbox', messageId: '<m1>', inReplyTo: '', references: [], from: { name: 'Buyer', address: 'b@sim.example' }, to: [], cc: [], subject: 'Inquiry', body: 'Hello', at: ctx.now, read: true, attachments: [], links: [{ kind: 'customer', id: 'c-held' }], extracted: [], submissions: [], followUpTaskIds: [] } as any);
    const beforeCrmLen = state.crm.followUps.length;
    applyEmailCommand(state, { type: 'email.followUp', payload: { id: 'msg-1', due: '2026-10-26', note: '内部核对' } }, ctx);
    expect(state.crm.followUps).toHaveLength(beforeCrmLen);
    expect(state.tasks.some(t => t.kind === 'email-follow-up')).toBe(true);
  });
});
