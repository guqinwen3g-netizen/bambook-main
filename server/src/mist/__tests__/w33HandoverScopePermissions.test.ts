import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TokenPayload } from '../../auth/service';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS } from '../../_shared/rolePermissionMatrix';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from '../../shared/mistWorkspace';
import { accountHandovers } from '../../shared/mistHandover';
import { MIST_READ_SECTIONS, projectState } from '../access';
import { MistRepository, type MistContract } from '../repository';
import { MistPrivateFiles } from '../files';
import { MemoryMistDatabase, testAuthority } from './support';

const NOW = '2026-10-20T04:00:00Z';
const COMPANY = '11111111-1111-4111-8111-111111111111';
const ALL_READ_SCOPES = [...new Set(MIST_READ_SECTIONS.flatMap(section => section.permissions))];
const emptyState = () => createMistState({ id: () => 'empty-id', now: NOW, actorName: 'system' }, 'empty');

const scopedActor = (userId: string, permissions: string[]): TokenPayload => ({
  userId,
  displayName: userId,
  roles: [],
  permissions,
  authorizationLoaded: true,
  departmentIds: [],
  companyId: COMPANY,
} as unknown as TokenPayload);

describe('Wave 33 Track 2: 多小组范围下离职交接档案 6 类对象读投影与跨组隔离', () => {
  function buildMultiTeamHandoverState() {
    let seq = 0;
    const members = [
      { id: 'departing', name: '离职业务', active: true, groups: ['garment', 'fabric'] as const },
      { id: 'successor', name: '接手业务', active: true, groups: ['garment', 'fabric'] as const },
      { id: 'teammate-a', name: '同组同事', active: true, groups: ['garment'] as const },
      { id: 'team-b-owner', name: '他组负责人', active: true, groups: ['fabric'] as const },
      { id: 'team-b-departing', name: '他组离职', active: true, groups: ['fabric'] as const },
    ];
    const ctx = {
      id: () => `w33-ho-${++seq}`,
      now: NOW,
      actorId: 'boss',
      actorName: '老板',
      members,
    } as unknown as MistContext;
    const state = createMistState(ctx, 'empty');
    state.members = members.map(m => ({ userId: m.id, name: m.name }));
    state.customers = [
      { id: 'cust-a', code: 'C-A', name: 'Alpha Apparel', country: 'US', city: '', industry: '服装', owner: '离职业务', ownerId: 'departing', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: '大衣', creditLimit: 0, since: '2026-01-01' },
      { id: 'cust-b', code: 'C-B', name: 'Beta Textiles', country: 'DE', city: '', industry: '面料', owner: '他组负责人', ownerId: 'team-b-owner', grade: 'B', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: '面料', creditLimit: 0, since: '2026-01-01' },
    ];
    state.orders = [
      {
        id: 'ord-a', code: 'SO-A-001', customerId: 'cust-a', customer: 'Alpha Apparel', type: 'garment', season: 'AW26',
        currency: 'USD', amount: 10000, due: '2026-12-01', state: '生产中', tone: 'info', owner: '离职业务', ownerId: 'departing',
        governance: { status: 'approved', contract: { kind: 'external' } },
      } as any,
      {
        id: 'ord-f-a', code: 'SO-F-A-001', customerId: 'cust-a', customer: '内部供料 A', type: 'fabric', season: 'AW26',
        currency: 'CNY', amount: 5000, due: '2026-11-15', state: '生产中', tone: 'info', owner: '接手业务', ownerId: 'successor',
        governance: {
          status: 'approved',
          contract: { kind: 'internal', receiver: '成衣 / 离职业务', internalSupply: { group: 'garment', receiverId: 'departing' } },
          approvedSnapshot: { contract: { kind: 'internal', receiver: '成衣 / 离职业务', internalSupply: { group: 'garment', receiverId: 'departing' } } },
        },
      } as any,
      {
        id: 'ord-f-b', code: 'SO-F-B-999', customerId: 'cust-b', customer: '他组内部供料 B', type: 'fabric', season: 'AW26',
        currency: 'CNY', amount: 8000, due: '2026-11-20', state: '生产中', tone: 'info', owner: '他组负责人', ownerId: 'team-b-owner',
        governance: {
          status: 'approved',
          contract: { kind: 'internal', receiver: '成衣 / 离职业务', internalSupply: { group: 'garment', receiverId: 'departing' } },
          approvedSnapshot: { contract: { kind: 'internal', receiver: '成衣 / 离职业务', internalSupply: { group: 'garment', receiverId: 'departing' } } },
        },
      } as any,
      {
        id: 'ord-b', code: 'SO-B-999', customerId: 'cust-b', customer: 'Beta Textiles', type: 'garment', season: 'AW26',
        currency: 'USD', amount: 20000, due: '2026-12-10', state: '生产中', tone: 'info', owner: '他组负责人', ownerId: 'team-b-owner',
        governance: { status: 'approved', contract: { kind: 'external' } },
      } as any,
    ];
    state.orderLines = [
      { id: 'line-a', orderId: 'ord-a', style: 'ST-A', name: '羊毛大衣', qty: 100, unit: '件', price: 100 } as any,
      { id: 'line-b', orderId: 'ord-b', style: 'ST-B', name: '他组大衣', qty: 200, unit: '件', price: 100 } as any,
    ];
    state.platform.risks = [
      { id: 'risk-a', orderId: 'ord-a', title: 'A组订单交期预警', level: 'warning', basis: '面料晚到', owner: '离职业务', ownerId: 'departing', state: 'InProgress', resolution: '', createdAt: NOW, source: { kind: 'order', id: 'ord-a', label: 'SO-A-001' } },
      { id: 'risk-b', orderId: 'ord-b', title: 'B组机密风险', level: 'critical', basis: '他组违约', owner: '离职业务', ownerId: 'departing', state: 'Open', resolution: '', createdAt: NOW, source: { kind: 'order', id: 'ord-b', label: 'SO-B-999' } },
    ];
    state.platform.fabricCostSnapshots = [
      { id: 'fc-a-1', code: 'FC-A-001', standardId: 'std-1', standardName: '标准A', standardVersion: 1, fabricName: '精纺羊毛呢', input: {} as any, result: {} as any, createdAt: NOW, createdBy: '离职业务', createdById: 'departing' },
      { id: 'fc-a-2', code: 'FC-A-002', standardId: 'std-1', standardName: '标准A', standardVersion: 1, fabricName: '', input: {} as any, result: {} as any, createdAt: NOW, createdBy: '离职业务', createdById: 'departing' },
      { id: 'fc-b-1', code: 'FC-B-999', standardId: 'std-1', standardName: '标准B', standardVersion: 1, fabricName: '他组机密面料', input: {} as any, result: {} as any, createdAt: NOW, createdBy: '他组负责人', createdById: 'team-b-owner' },
    ];
    state.teamScopes = [
      {
        teamId: 'team-a',
        teamName: 'A 组',
        conditions: [{ id: 'cond-a', customerId: 'cust-a' }],
        picks: [],
        exclusions: [],
        updatedAt: NOW,
        updatedById: 'boss',
        updatedBy: '老板',
        history: [],
      },
      {
        teamId: 'team-b',
        teamName: 'B 组',
        conditions: [{ id: 'cond-b', customerId: 'cust-b' }],
        picks: [],
        exclusions: [],
        updatedAt: NOW,
        updatedById: 'boss',
        updatedBy: '老板',
        history: [],
      },
    ];
    state.sampleRequests = [
      { id: 'sr-a', code: 'SR-A-001', customerId: 'cust-a', customer: 'Alpha Apparel', orderId: 'ord-a', description: '大衣产前样', quantity: 2, unit: '件', recipient: 'Alice', address: 'NYC', neededBy: '2026-10-30', note: '', state: 'open', requesterId: 'departing', requester: '离职业务', createdAt: NOW, shipments: [] },
      { id: 'sr-b', code: 'SR-B-999', customerId: 'cust-b', customer: 'Beta Textiles', orderId: 'ord-b', description: '他组样品', quantity: 1, unit: '件', recipient: 'Bob', address: 'BER', neededBy: '2026-10-30', note: '', state: 'open', requesterId: 'team-b-departing', requester: '他组离职', createdAt: NOW, shipments: [] },
    ];
    state.fulfillment.shippingPlans = [
      { id: 'sp-a', code: 'SPL-A-001', customerId: 'cust-a', customer: 'Alpha Apparel', domain: 'garment', targetDate: '2026-11-25', lines: [{ orderId: 'ord-a', lineId: 'line-a', quantity: 50 }], state: 'planned', ownerId: 'departing', ownerName: '离职业务', createdAt: NOW, updatedAt: NOW },
      { id: 'sp-b', code: 'SPL-B-999', customerId: 'cust-b', customer: 'Beta Textiles', domain: 'garment', targetDate: '2026-11-28', lines: [{ orderId: 'ord-b', lineId: 'line-b', quantity: 50 }], state: 'planned', ownerId: 'departing', ownerName: '离职业务', createdAt: NOW, updatedAt: NOW },
    ];
    state.email.accounts = [
      {
        id: 'mb-a', address: 'orders-a@company.test', displayName: 'A组订单共享邮箱', kind: 'shared',
        ownerId: 'departing', ownerName: '离职业务', memberIds: ['teammate-a'], memberNames: ['同组同事'],
        aliases: [], signature: '', connection: 'connected', lastSyncAt: null, failedFolders: [], example: false, credentialSet: true,
      },
      {
        id: 'mb-b', address: 'secret-b@company.test', displayName: 'B组机密共享邮箱', kind: 'shared',
        ownerId: 'team-b-departing', ownerName: '他组离职', memberIds: ['team-b-owner'], memberNames: ['他组负责人'],
        aliases: [], signature: '', connection: 'connected', lastSyncAt: null, failedFolders: [], example: false, credentialSet: true,
      },
    ];

    // 1. 离职交接：departing -> successor（混有 A 组可见对象 + B 组不可见对象 ord-f-b / risk-b / sp-b）
    let nextState = applyMistCommand(state, {
      type: 'handover.account',
      payload: { fromUserId: 'departing', toUserId: 'successor', reason: '离职全量交接 PRIVATE-REASON-A' },
    } as MistCommand, ctx).state;

    // 2. 他组交接：team-b-departing -> team-b-owner（验证不同组交接记录完全隔离）
    nextState = applyMistCommand(nextState, {
      type: 'handover.account',
      payload: { fromUserId: 'team-b-departing', toUserId: 'team-b-owner', reason: '他组离职 PRIVATE-REASON-B' },
    } as MistCommand, ctx).state;

    // 额外在第一条交接记录里注入一条对 successor 不可见的 B 组共享邮箱与 B 组快照条目，模拟历史共享邮箱转出/他组条目
    const firstHandover = accountHandovers(nextState).find(h => h.fromId === 'departing')!;
    firstHandover.objects.push('共享邮箱管理权 B组机密共享邮箱 (secret-b@company.test)');
    firstHandover.objects.push('面料核价快照 FC-B-999 · 他组机密面料');
    firstHandover.objects.push('索样申请人 SR-B-999 · Beta Textiles');

    return nextState;
  }

  it('开启多小组数据范围后完整保留接手人可见的 6 类对象与 counts，同时严格隔离不可见的他组对象', () => {
    const state = buildMultiTeamHandoverState();
    const raw = structuredClone(state);
    const successorView = projectState(
      state,
      scopedActor('successor', ALL_READ_SCOPES),
      emptyState,
      'boss',
      { actorId: 'successor', userIds: ['successor'], teamIds: ['team-a'] },
    ).state;

    const handovers = accountHandovers(successorView);
    expect(handovers).toHaveLength(1);
    const rec = handovers[0];
    expect(rec.fromId).toBe('departing');
    expect(rec.toId).toBe('successor');

    // 6 类新映射对象（含无 fabricName 的快照）在接手人可见范围内全部保留
    expect(rec.objects).toEqual(expect.arrayContaining([
      '客户负责人 C-A · Alpha Apparel',
      '订单负责人 SO-A-001 · Alpha Apparel',
      '内部面料接收人 SO-F-A-001 · 内部供料 A',
      '风险负责人 A组订单交期预警',
      '面料核价快照 FC-A-001 · 精纺羊毛呢',
      '面料核价快照 FC-A-002',
      '索样申请人 SR-A-001 · Alpha Apparel',
      '出运计划负责人 SPL-A-001 · Alpha Apparel',
      '共享邮箱管理权 A组订单共享邮箱 (orders-a@company.test)',
    ]));

    // 他组不可见对象必须严格裁剪隐藏，绝不泄漏到 objects 或 counts
    expect(rec.objects).not.toContain('内部面料接收人 SO-F-B-999 · 他组内部供料 B');
    expect(rec.objects).not.toContain('风险负责人 B组机密风险');
    expect(rec.objects).not.toContain('出运计划负责人 SPL-B-999 · Beta Textiles');
    expect(rec.objects).not.toContain('共享邮箱管理权 B组机密共享邮箱 (secret-b@company.test)');
    expect(rec.objects).not.toContain('面料核价快照 FC-B-999 · 他组机密面料');
    expect(rec.objects).not.toContain('索样申请人 SR-B-999 · Beta Textiles');
    expect(JSON.stringify(successorView)).not.toContain('PRIVATE-REASON-B');

    // counts 与保留的 objects 逐类精确对应
    expect(rec.counts).toMatchObject({
      customer: 1,
      order: 1,
      internalReceiver: 1,
      risk: 1,
      fabricCostSnapshot: 2,
      sampleRequest: 1,
      shippingPlan: 1,
      sharedMailbox: 1,
    });
    expect(Object.values(rec.counts).reduce((sum, n) => sum + (n || 0), 0)).toBe(rec.objects.length);

    // 原始状态零污染
    expect(state).toEqual(raw);
  });

  it('交出人失权后与无关同组同事均不可见已转出的 6 类对象，且共享邮箱交接事件不泄漏私密原因', () => {
    const state = buildMultiTeamHandoverState();

    // 交出人 departing：所有 6 类对象均已移交 successor（含共享邮箱 ownerId 已转移且 departing 已不在 memberIds）
    const fromView = projectState(
      state,
      scopedActor('departing', ALL_READ_SCOPES),
      emptyState,
      'boss',
      { actorId: 'departing', userIds: ['departing'], teamIds: [] },
    ).state;
    const fromHandovers = accountHandovers(fromView);
    expect(fromHandovers).toHaveLength(1);
    // 客户档案是公司共享档案仍可见，其余已转出的订单/内部面料接收人/风险/核价快照/索样/出运计划/共享邮箱全部裁剪
    expect(fromHandovers[0].objects).toEqual(['客户负责人 C-A · Alpha Apparel']);
    expect(fromHandovers[0].counts).toEqual({ customer: 1 });

    // 同组同事 teammate-a（共享邮箱 A 的授权成员，但既非交出人也非接手人）：看不到交接档案，且共享邮箱事件已剥离交接原因
    const mateView = projectState(
      state,
      scopedActor('teammate-a', ALL_READ_SCOPES),
      emptyState,
      'boss',
      { actorId: 'teammate-a', userIds: ['teammate-a'], teamIds: ['team-a'] },
    ).state;
    expect(accountHandovers(mateView)).toEqual([]);
    const mailHandoverEvent = mateView.events.find(e => e.entityType === 'email' && e.entityId === 'mb-a');
    expect(mailHandoverEvent?.text).toBe('成员交接 · 共享邮箱管理权：离职业务→接手业务');
    expect(JSON.stringify(mateView)).not.toContain('PRIVATE-REASON-A');
  });

  it.each([
    ['risk:read', '风险负责人 A组订单交期预警', 'risk'],
    ['pricing:read', '面料核价快照 FC-A-001 · 精纺羊毛呢', 'fabricCostSnapshot'],
    ['products:read', '索样申请人 SR-A-001 · Alpha Apparel', 'sampleRequest'],
    ['shipments:read', '出运计划负责人 SPL-A-001 · Alpha Apparel', 'shippingPlan'],
    ['orders:read', '内部面料接收人 SO-F-A-001 · 内部供料 A', 'internalReceiver'],
    ['emails:read', '共享邮箱管理权 A组订单共享邮箱 (orders-a@company.test)', 'sharedMailbox'],
  ] as const)('接手人缺少 %s 模块读权限时，交接档案中同步隐藏对应对象且不暴露计数', (missingScope, hiddenText, countKey) => {
    const state = buildMultiTeamHandoverState();
    const perms = ALL_READ_SCOPES.filter(s => s !== missingScope);
    const view = projectState(
      state,
      scopedActor('successor', perms),
      emptyState,
      'boss',
      { actorId: 'successor', userIds: ['successor'], teamIds: [] },
    ).state;
    const rec = accountHandovers(view)[0];
    expect(rec.objects).not.toContain(hiddenText);
    expect((rec.counts as Record<string, number | undefined>)[countKey]).toBeUndefined();
    expect(Object.values(rec.counts).reduce((sum, n) => sum + (n || 0), 0)).toBe(rec.objects.length);
  });
});

describe('Wave 33 Track 2: 交接写侧 4 类新对象接手人模块岗位权限校验与无对象放行', () => {
  const contract: MistContract = { createMistState, applyMistCommand, mistCommandPermission };
  let rootDir: string;
  let db: MemoryMistDatabase;
  let auth: ReturnType<typeof testAuthority>;
  let repo: MistRepository;
  let workspaceId: string;

  const ownerActor = () => ({ userId: 'boss', displayName: '老板', roles: ['owner'], departmentIds: [], companyId: COMPANY } as any);
  const recipientActor = (permissions: string[]) => ({
    userId: 'successor',
    displayName: '接手业务',
    roles: [],
    roleIds: [`${SYSTEM_ROLE_IDS.SALES}@${COMPANY}`],
    permissions,
    authorizationLoaded: true,
    departmentIds: [],
    companyId: COMPANY,
  } as any);

  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'mist-w33-handover-'));
    db = new MemoryMistDatabase();
    auth = testAuthority();
    auth.users.set('boss', { active: true, permissions: getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN) });
    auth.users.set('departing', { active: true, permissions: getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES) });
    auth.users.set('successor', { active: true, permissions: getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES) });
    auth.users.set('other', { active: true, permissions: getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES) });
    for (const userId of ['boss', 'departing', 'successor', 'other']) {
      db.companyMembers.push({ companyId: COMPANY, userId, status: 'active' });
    }
    const state: any = createMistState({ id: () => 'seed-id', now: NOW, actorName: 'boss' } as any, 'empty');
    state.memberIds = ['boss', 'departing', 'successor', 'other'];
    state.members = [
      { userId: 'boss', name: '老板' },
      { userId: 'departing', name: '离职业务' },
      { userId: 'successor', name: '接手业务' },
      { userId: 'other', name: '其他同事' },
    ];
    state.customers = [
      { id: 'cust-1', code: 'C01', name: 'Acme', country: 'US', city: '', industry: '服装', owner: '离职业务', ownerId: 'departing', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB', categories: '大衣', creditLimit: 0, since: '2026-01-01' },
    ];
    state.orders = [
      { id: 'ord-1', code: 'SO-001', customerId: 'cust-1', customer: 'Acme', type: 'garment', season: 'AW26', currency: 'USD', amount: 5000, due: '2026-12-01', state: '生产中', tone: 'info', owner: '离职业务', ownerId: 'departing', governance: { status: 'approved', contract: { kind: 'external' } } },
      { id: 'ord-2', code: 'SO-002', customerId: 'cust-1', customer: 'Acme', type: 'garment', season: 'AW26', currency: 'USD', amount: 3000, due: '2026-12-10', state: '生产中', tone: 'info', owner: '其他同事', ownerId: 'other', governance: { status: 'approved', contract: { kind: 'external' } } },
    ];
    state.orderLines = [
      { id: 'l-1', orderId: 'ord-1', style: 'S1', name: '款1', qty: 50, unit: '件', price: 100 },
      { id: 'l-2', orderId: 'ord-2', style: 'S2', name: '款2', qty: 30, unit: '件', price: 100 },
    ];
    state.market.suppliers = [
      { id: 'sup-1', code: 'SUP-01', name: '华盛工厂', type: '成衣加工', handlers: {} },
    ];
    workspaceId = randomUUID();
    db.workspaces.set(workspaceId, { id: workspaceId, ownerId: 'boss', companyId: COMPANY, slug: `company@${COMPANY}`, name: '测试公司', revision: 0, state, createdAt: new Date(), updatedAt: new Date() });
    repo = new MistRepository(db, contract, new MistPrivateFiles(rootDir), auth.authorize, () => new Date(NOW));
  });

  afterEach(async () => { await rm(rootDir, { recursive: true, force: true }); });

  const wsState = () => db.workspaces.get(workspaceId)!.state as MistState;
  const mockRecipient = (perms: string[]) => vi.spyOn(repo as any, 'reviewSubject').mockResolvedValue(recipientActor(perms));
  const exec = (command: MistCommand, requestId = randomUUID()) =>
    repo.execute(ownerActor(), workspaceId, { requestId, expectedRevision: db.workspaces.get(workspaceId)!.revision, command } as any);

  describe('1. 未关闭风险（risk:read / risk:write 精确域规则）', () => {
    it('handover.account 含客户/订单未关闭风险时：缺 risk:read 拦截且原子不落库；普通业务员（risk:read + 客户/订单读写，无 risk:write）正常放行', async () => {
      wsState().platform.risks.push({
        id: 'r-ord', orderId: 'ord-1', title: '订单交期风险', level: 'warning', basis: '延期', owner: '离职业务', ownerId: 'departing',
        state: 'InProgress', resolution: '', createdAt: NOW, source: { kind: 'order', id: 'ord-1', label: 'SO-001' },
      });
      const cmd: MistCommand = { type: 'handover.account', payload: { fromUserId: 'departing', toUserId: 'successor', reason: '离职' } } as any;
      const base = ['relations:read', 'relations:write', 'orders:read', 'orders:write'];
      const spy = mockRecipient(base); // 缺 risk:read
      const before = structuredClone(db.workspaces.get(workspaceId));
      await expect(exec(cmd)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });
      expect(db.workspaces.get(workspaceId)).toEqual(before);
      expect(db.receipts.size).toBe(0);

      // 普通业务员权限（含 risk:read + orders/relations 读写，无需 risk:write）放行
      spy.mockResolvedValue(recipientActor([...base, 'risk:read']));
      await expect(exec(cmd)).resolves.toMatchObject({ workspace: { revision: 1 } });
      expect(wsState().platform.risks.find(r => r.id === 'r-ord')?.ownerId).toBe('successor');
    });

    it('handover.account 含供应商未关闭风险时：仅有 risk:read 无 risk:write 拦截防死锁；补齐 risk:write 后放行', async () => {
      wsState().platform.risks.push({
        id: 'r-sup', orderId: '', title: '供应商证书过期', level: 'critical', basis: 'BSCI 过期', owner: '离职业务', ownerId: 'departing',
        state: 'Open', resolution: '', createdAt: NOW, source: { kind: 'supplier', id: 'sup-1', label: '华盛工厂' },
      });
      const cmd: MistCommand = { type: 'handover.account', payload: { fromUserId: 'departing', toUserId: 'successor', reason: '离职' } } as any;
      const salesPerms = ['relations:read', 'relations:write', 'orders:read', 'orders:write', 'suppliers:read', 'suppliers:write', 'risk:read'];
      const spy = mockRecipient(salesPerms); // 无 risk:write
      const before = structuredClone(db.workspaces.get(workspaceId));
      await expect(exec(cmd)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });
      expect(db.workspaces.get(workspaceId)).toEqual(before);
      expect(db.receipts.size).toBe(0);

      spy.mockResolvedValue(recipientActor([...salesPerms, 'risk:write']));
      await expect(exec(cmd)).resolves.toMatchObject({ workspace: { revision: 1 } });
      expect(wsState().platform.risks.find(r => r.id === 'r-sup')?.ownerId).toBe('successor');
    });

    it('handover.account 含非接手人来源的他人订单未关闭风险时：仅有 risk:read 无 risk:write 拦截防 403 死锁；补齐 risk:write 后放行', async () => {
      wsState().customers[0].ownerId = 'other';
      wsState().orders[0].ownerId = 'other';
      wsState().platform.risks.push({
        id: 'r-other-ord', orderId: 'ord-2', title: '他人订单交期风险', level: 'warning', basis: '延期', owner: '离职业务', ownerId: 'departing',
        state: 'Open', resolution: '', createdAt: NOW, source: { kind: 'order', id: 'ord-2', label: 'SO-002' },
      });
      const cmd: MistCommand = { type: 'handover.account', payload: { fromUserId: 'departing', toUserId: 'successor', reason: '离职转交他人订单风险' } } as any;
      const salesPerms = ['relations:read', 'relations:write', 'orders:read', 'orders:write', 'risk:read'];
      const spy = mockRecipient(salesPerms);
      const before = structuredClone(db.workspaces.get(workspaceId));
      await expect(exec(cmd)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });
      expect(db.workspaces.get(workspaceId)).toEqual(before);

      spy.mockResolvedValue(recipientActor([...salesPerms, 'risk:write']));
      await expect(exec(cmd)).resolves.toMatchObject({ workspace: { revision: 1 } });
      expect(wsState().platform.risks.find(r => r.id === 'r-other-ord')?.ownerId).toBe('successor');
    });

    it('handover.customer 含范围内未关闭客户/订单风险或已闭环索样独立发票风险时校验 risk:read；仅存在已关闭或未选订单风险时不误拦', async () => {
      wsState().platform.risks.push(
        { id: 'r-closed', orderId: 'ord-1', title: '历史已关闭风险', level: 'warning', basis: '已结', owner: '离职业务', ownerId: 'departing', state: 'Resolved', resolution: 'ok', createdAt: NOW, source: { kind: 'order', id: 'ord-1', label: 'SO-001' } },
        { id: 'r-unselected', orderId: 'ord-2', title: '未选订单风险', level: 'warning', basis: '延期', owner: '其他同事', ownerId: 'other', state: 'Open', resolution: '', createdAt: NOW, source: { kind: 'order', id: 'ord-2', label: 'SO-002' } },
      );
      const base = ['relations:read', 'relations:write', 'orders:read', 'orders:write']; // 无 risk:read / risk:write
      const spy = mockRecipient(base);

      // 无待移交未关闭风险 -> 绝不误拦
      const noRiskCmd: MistCommand = { type: 'handover.customer', payload: { customerId: 'cust-1', toUserId: 'successor', reason: '仅移交订单', orderIds: ['ord-1'] } } as any;
      // 先插一条真正范围内的未关闭风险验证拦截
      wsState().platform.risks.push({
        id: 'r-cust-open', orderId: '', title: '客户授信风险', level: 'warning', basis: '超额', owner: '离职业务', ownerId: 'departing',
        state: 'Open', resolution: '', createdAt: NOW, source: { kind: 'customer', id: 'cust-1', label: 'Acme' },
      });
      await expect(exec(noRiskCmd)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });

      // 移走该未关闭风险（仅留已关闭和未选订单风险），不具备 risk 权限也应放行
      wsState().platform.risks = wsState().platform.risks.filter(r => r.id !== 'r-cust-open');
      await expect(exec(noRiskCmd)).resolves.toMatchObject({ workspace: { revision: 1 } });

      // 再验证已闭环收费索样单的独立客户发票风险随客户交接：缺 risk:read 拦截，有 risk:read + relations 读写（无 risk:write）放行
      wsState().customers[0].ownerId = 'departing';
      wsState().customers[0].owner = '离职业务';
      wsState().sampleRequests = [{
        id: 'sr-closed', code: 'SR-CLOSED', customerId: 'cust-1', customer: 'Acme', description: '已开票样', quantity: 1, unit: '件',
        recipient: 'Bob', address: 'NYC', neededBy: '2026-10-25', note: '', fee: { amount: 80, currency: 'USD', invoiceId: 'inv-sr', invoiceCode: 'INV-SR' },
        state: 'sent', requesterId: 'departing', requester: '离职业务', createdAt: NOW, shipments: [],
      }];
      wsState().invoices.push({
        id: 'inv-sr', code: 'INV-SR', orderId: '', order: 'SR-CLOSED', customer: 'Acme', customerId: 'cust-1', due: '2026-09-01',
        amount: 80, open: 80, currency: 'USD', financeStatus: 'confirmed', sampleRequestId: 'sr-closed',
      } as any);
      wsState().platform.risks.push({
        id: 'r-sr-inv', orderId: '', title: '样品费逾期风险', level: 'warning', basis: '逾期', owner: '离职业务', ownerId: 'departing',
        state: 'InProgress', resolution: '', createdAt: NOW, source: { kind: 'invoice', id: 'inv-sr', label: 'INV-SR · Acme' },
      });
      const srInvCmd: MistCommand = { type: 'handover.customer', payload: { customerId: 'cust-1', toUserId: 'successor', reason: '客户含样品费风险交接' } } as any;
      spy.mockResolvedValue(recipientActor(['relations:read', 'relations:write']));
      await expect(exec(srInvCmd)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });

      spy.mockResolvedValue(recipientActor(['relations:read', 'relations:write', 'risk:read']));
      await expect(exec(srInvCmd)).resolves.toMatchObject({ workspace: { revision: 2 } });
      expect(wsState().platform.risks.find(r => r.id === 'r-sr-inv')?.ownerId).toBe('successor');
    });
  });

  describe('2. 独立面料核价快照（pricing:read）', () => {
    it('handover.account 仅含面料核价快照时：缺 pricing:read 拦截且原子不变；仅持 pricing:read 放行', async () => {
      // 清空客户和订单归属，让 departing 仅持有 1 条独立面料核价快照
      wsState().customers[0].ownerId = 'other';
      wsState().orders[0].ownerId = 'other';
      wsState().platform.fabricCostSnapshots = [{
        id: 'fc-1', code: 'FC-001', standardId: 'std-1', standardName: '标准1', standardVersion: 1, fabricName: '精纺羊毛',
        input: {} as any, result: {} as any, createdAt: NOW, createdBy: '离职业务', createdById: 'departing',
      }];
      const cmd: MistCommand = { type: 'handover.account', payload: { fromUserId: 'departing', toUserId: 'successor', reason: '离职交接核价快照' } } as any;
      const spy = mockRecipient(['relations:read', 'relations:write', 'orders:read', 'orders:write']); // 缺 pricing:read
      const before = structuredClone(db.workspaces.get(workspaceId));
      await expect(exec(cmd)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });
      expect(db.workspaces.get(workspaceId)).toEqual(before);
      expect(db.receipts.size).toBe(0);

      spy.mockResolvedValue(recipientActor(['pricing:read']));
      await expect(exec(cmd)).resolves.toMatchObject({ workspace: { revision: 1 } });
      expect(wsState().platform.fabricCostSnapshots![0].createdById).toBe('successor');
    });

    it('handover.account 无待移交面料核价快照时，缺 pricing:read 不误拦', async () => {
      wsState().platform.fabricCostSnapshots = [{
        id: 'fc-other', code: 'FC-OTHER', standardId: 'std-1', standardName: '标准1', standardVersion: 1, fabricName: '他人快照',
        input: {} as any, result: {} as any, createdAt: NOW, createdBy: '其他同事', createdById: 'other',
      }];
      mockRecipient(['relations:read', 'relations:write', 'orders:read', 'orders:write']); // 无 pricing:read
      const cmd: MistCommand = { type: 'handover.account', payload: { fromUserId: 'departing', toUserId: 'successor', reason: '无快照正常交接' } } as any;
      await expect(exec(cmd)).resolves.toMatchObject({ workspace: { revision: 1 } });
    });
  });

  describe('3. 未结索样申请（products:read / products:write）', () => {
    it.each(['products:read', 'products:write'] as const)('handover.account 含未结索样申请时，缺 %s 拦截，补齐后放行', async missing => {
      wsState().sampleRequests = [{
        id: 'sr-open', code: 'SR-001', customerId: 'cust-1', customer: 'Acme', description: '大衣样', quantity: 1, unit: '件',
        recipient: 'Bob', address: 'NYC', neededBy: '2026-10-30', note: '', state: 'open', requesterId: 'departing', requester: '离职业务', createdAt: NOW, shipments: [],
      }];
      const full = ['relations:read', 'relations:write', 'orders:read', 'orders:write', 'products:read', 'products:write'];
      const spy = mockRecipient(full.filter(p => p !== missing));
      const cmd: MistCommand = { type: 'handover.account', payload: { fromUserId: 'departing', toUserId: 'successor', reason: '离职含索样' } } as any;
      const before = structuredClone(db.workspaces.get(workspaceId));
      await expect(exec(cmd)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });
      expect(db.workspaces.get(workspaceId)).toEqual(before);

      spy.mockResolvedValue(recipientActor(full));
      await expect(exec(cmd)).resolves.toMatchObject({ workspace: { revision: 1 } });
      expect(wsState().sampleRequests![0].requesterId).toBe('successor');
    });

    it('handover.customer 含范围内收费未开票索样时校验 products 读写；仅含已取消或未选订单索样时不误拦', async () => {
      wsState().sampleRequests = [
        {
          id: 'sr-paid-uninvoiced', code: 'SR-002', customerId: 'cust-1', customer: 'Acme', orderId: 'ord-1', description: '收费未开票样',
          quantity: 1, unit: '件', recipient: 'Bob', address: 'NYC', neededBy: '2026-10-30', note: '', fee: { amount: 50, currency: 'USD' },
          state: 'sent', requesterId: 'departing', requester: '离职业务', createdAt: NOW, shipments: [],
        },
        {
          id: 'sr-cancelled', code: 'SR-003', customerId: 'cust-1', customer: 'Acme', description: '已取消样',
          quantity: 1, unit: '件', recipient: 'Bob', address: 'NYC', neededBy: '2026-10-30', note: '',
          state: 'cancelled', requesterId: 'departing', requester: '离职业务', createdAt: NOW, shipments: [],
        },
      ];
      const base = ['relations:read', 'relations:write', 'orders:read', 'orders:write']; // 无 products:*
      const spy = mockRecipient(base);

      // 未勾选 ord-1 -> sr-paid-uninvoiced 不在本次交接范围，sr-cancelled 不移交 -> 绝不误拦
      await expect(exec({ type: 'handover.customer', payload: { customerId: 'cust-1', toUserId: 'successor', reason: '仅交接客户', orderIds: [] } } as any))
        .resolves.toMatchObject({ workspace: { revision: 1 } });

      // 勾选 ord-1 -> sr-paid-uninvoiced 随单移交 -> 缺 products 读写被拦截
      const withOrdCmd: MistCommand = { type: 'handover.customer', payload: { customerId: 'cust-1', toUserId: 'successor', reason: '交接含索样订单', orderIds: ['ord-1'] } } as any;
      await expect(exec(withOrdCmd)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });

      spy.mockResolvedValue(recipientActor([...base, 'products:read', 'products:write']));
      await expect(exec(withOrdCmd)).resolves.toMatchObject({ workspace: { revision: 2 } });
      expect(wsState().sampleRequests!.find(r => r.id === 'sr-paid-uninvoiced')?.requesterId).toBe('successor');
    });
  });

  describe('4. 计划中出运计划（shipments:read 且 orders:write 或 logistics:handle）', () => {
    it('handover.account 含计划中出运计划时：缺 shipments:read 拦截；仅有 shipments:read + shipments:write 但无 orders:write/logistics:handle 时拦截；业务员或后勤接手均放行', async () => {
      // 清空客户与订单归属，让 departing 仅持有计划中出运计划，验证后勤（无 orders:write）与业务员（无 logistics:handle）均可接手
      wsState().customers[0].ownerId = 'other';
      wsState().orders[0].ownerId = 'other';
      wsState().fulfillment.shippingPlans = [{
        id: 'sp-planned', code: 'SPL-001', customerId: 'cust-1', customer: 'Acme', domain: 'garment', targetDate: '2026-11-20',
        lines: [{ orderId: 'ord-1', lineId: 'l-1', quantity: 20 }], state: 'planned', ownerId: 'departing', ownerName: '离职业务', createdAt: NOW, updatedAt: NOW,
      }];
      const cmd: MistCommand = { type: 'handover.account', payload: { fromUserId: 'departing', toUserId: 'successor', reason: '离职含出运计划' } } as any;

      // 缺 shipments:read -> 422 拦截且原子不变
      const spy = mockRecipient(['orders:write', 'logistics:handle']);
      const before = structuredClone(db.workspaces.get(workspaceId));
      await expect(exec(cmd)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });
      expect(db.workspaces.get(workspaceId)).toEqual(before);

      // 有 shipments:read + shipments:write 但既无 orders:write 也无 logistics:handle -> 422 拦截
      spy.mockResolvedValue(recipientActor(['shipments:read', 'shipments:write']));
      await expect(exec(cmd)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });
      expect(db.workspaces.get(workspaceId)).toEqual(before);

      // 后勤（shipments:read + logistics:handle，无 orders:write）-> 放行
      spy.mockResolvedValue(recipientActor(['shipments:read', 'logistics:handle']));
      await expect(exec(cmd)).resolves.toMatchObject({ workspace: { revision: 1 } });
      expect(wsState().fulfillment.shippingPlans![0].ownerId).toBe('successor');

      // 业务员（shipments:read + orders:write，无 logistics:handle）接手新计划 -> 放行
      wsState().fulfillment.shippingPlans![0].ownerId = 'departing';
      wsState().fulfillment.shippingPlans![0].ownerName = '离职业务';
      spy.mockResolvedValue(recipientActor(['shipments:read', 'orders:write']));
      await expect(exec(cmd)).resolves.toMatchObject({ workspace: { revision: 2 } });
      expect(wsState().fulfillment.shippingPlans![0].ownerId).toBe('successor');
    });

    it('handover.customer 含范围内计划中出运计划时校验 shipments:read 且 (orders:write || logistics:handle)；仅含已转换/已取消/混单未移交计划时不误拦', async () => {
      wsState().fulfillment.shippingPlans = [
        {
          id: 'sp-converted', code: 'SPL-DONE', customerId: 'cust-1', customer: 'Acme', domain: 'garment', targetDate: '2026-11-01',
          lines: [{ orderId: 'ord-1', lineId: 'l-1', quantity: 10 }], state: 'converted', shipmentId: 'shp-1', ownerId: 'departing', ownerName: '离职业务', createdAt: NOW, updatedAt: NOW,
        },
        {
          id: 'sp-mixed', code: 'SPL-MIX', customerId: 'cust-1', customer: 'Acme', domain: 'garment', targetDate: '2026-11-15',
          lines: [{ orderId: 'ord-1', lineId: 'l-1', quantity: 10 }, { orderId: 'ord-2', lineId: 'l-2', quantity: 10 }], state: 'planned', ownerId: 'departing', ownerName: '离职业务', createdAt: NOW, updatedAt: NOW,
        },
      ];
      const base = ['relations:read', 'relations:write', 'orders:read', 'orders:write']; // 无 shipments:read
      const spy = mockRecipient(base);

      // 仅有已转换与跨单混装（不移交）的计划 -> 绝不误拦
      await expect(exec({ type: 'handover.customer', payload: { customerId: 'cust-1', toUserId: 'successor', reason: '无待移交出运计划', orderIds: ['ord-1'] } } as any))
        .resolves.toMatchObject({ workspace: { revision: 1 } });

      // 再新增一条范围内 planned 出运计划，由原负责人移交给 successor -> 缺 shipments:read 被拦截
      wsState().customers[0].ownerId = 'departing';
      wsState().customers[0].owner = '离职业务';
      wsState().orders[0].ownerId = 'departing';
      wsState().orders[0].owner = '离职业务';
      wsState().fulfillment.shippingPlans.push({
        id: 'sp-in-scope', code: 'SPL-IN', customerId: 'cust-1', customer: 'Acme', domain: 'garment', targetDate: '2026-11-25',
        lines: [{ orderId: 'ord-1', lineId: 'l-1', quantity: 20 }], state: 'planned', ownerId: 'departing', ownerName: '离职业务', createdAt: NOW, updatedAt: NOW,
      });
      const cmd: MistCommand = { type: 'handover.customer', payload: { customerId: 'cust-1', toUserId: 'successor', reason: '含范围内出运计划', orderIds: ['ord-1'] } } as any;
      await expect(exec(cmd)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });

      // 补齐 shipments:read（已有 orders:write，无需 shipments:write）即放行
      spy.mockResolvedValue(recipientActor([...base, 'shipments:read']));
      await expect(exec(cmd)).resolves.toMatchObject({ workspace: { revision: 2 } });
      expect(wsState().fulfillment.shippingPlans.find(p => p.id === 'sp-in-scope')?.ownerId).toBe('successor');
    });
  });
});
