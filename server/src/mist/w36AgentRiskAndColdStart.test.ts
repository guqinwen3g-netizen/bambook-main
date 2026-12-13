import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TokenPayload } from '../auth/service';
import { hasScope } from '../auth/permissionService';
import { COMPANY_ADMINISTRATION_SCOPES } from '../auth/companyAdministration';
import { DEFAULT_ROLE_PERMISSION_MATRIX, SYSTEM_ROLE_IDS, type PermissionScope } from '../_shared/rolePermissionMatrix';
import { applyMistCommand, createMistState, mistCommandPermission } from '../shared/mistWorkspace';
import {
  agentCommandRisk,
  agentProposalRisk,
  effectiveAgentCommandRisk,
  HIGH_RISK_PREFIXES,
} from '../shared/mistAgentProposals';
import { agentCommandSensitivity } from './agentMcp';
import { WORK_ASSISTANT_CEILING, type AgentActor } from './agentDelegation';
import { agentQuery } from './agentRead';
import { canMaintainCompany } from './companyLibrary';
import { MistRepository } from './repository';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';

const PERM_CODE_LEAK_RE = /[a-z]+:(read|write|admin|reconcile|chat|high|medium|low)/i;

function scopesOfRole(roleId: keyof typeof DEFAULT_ROLE_PERMISSION_MATRIX): PermissionScope[] {
  return Object.entries(DEFAULT_ROLE_PERMISSION_MATRIX[roleId])
    .filter(([, allowed]) => allowed === true)
    .map(([scope]) => scope as PermissionScope);
}

function makeActor(options: {
  userId?: string;
  roles?: string[];
  permissions?: string[];
  permissionCeiling?: string[];
}): TokenPayload {
  return {
    userId: options.userId ?? 'user-1',
    displayName: '测试成员',
    roleIds: [],
    roles: (options.roles ?? []) as TokenPayload['roles'],
    permissions: options.permissions ?? [],
    ...(options.permissionCeiling ? { permissionCeiling: options.permissionCeiling } : {}),
    authorizationLoaded: true,
  } as TokenPayload;
}

const MATERIAL_SAVE_CMD = {
  type: 'platform.fabricCost.material.save' as const,
  payload: { name: '美利奴羊毛 70S', fiberKey: 'wool', pricePerKg: 120 },
};

const STANDARD_SAVE_CMD = {
  type: 'platform.fabricCost.standard.save' as const,
  payload: {
    supplierName: '经纬染织一厂',
    active: true,
    effectiveFrom: '2026-01-01',
    orderTiers: [
      {
        id: 't1',
        label: '常规单色 500–2000m',
        colorCondition: { minColors: 1, maxColors: 3 },
        minMeters: 500,
        maxMeters: 2000,
        processingAdjustment: 0,
        normalYieldFactor: 1.15,
        specialDefaultYieldFactor: 1.25,
        specialFiberYieldFactors: {},
      },
    ],
    baseFeeMatrix: {
      primaryFiberThreshold: 60,
      primaryFiberKeys: ['wool'],
      yarnCountTiers: [{ yarnCount: 16, highTierFee: 24, blendTierFee: 20 }],
    },
    weightRules: {
      baseMinGsm: 400,
      baseMaxGsm: 600,
      heavyTiers: [{ minGsm: 600, maxGsm: 800, feeDelta: 4 }],
      manualReviewAboveGsm: 800,
    },
    seriesAddons: [],
    specialBlendAddons: [],
    finishAddons: [],
  },
};

describe('Wave 36 Track 4 · 全公司面料核价基线高风险 AI 提议门禁与密码复验', () => {
  it('将 4 条全公司面料核价基线管理命令升格为 high，且不误杀单笔核价快照 snapshot.save', () => {
    expect(HIGH_RISK_PREFIXES).toContain('platform.fabricCost.material.');
    expect(HIGH_RISK_PREFIXES).toContain('platform.fabricCost.standard.');

    const highBaselineCommands = [
      'platform.fabricCost.material.save',
      'platform.fabricCost.material.delete',
      'platform.fabricCost.standard.save',
      'platform.fabricCost.standard.status',
    ];
    for (const type of highBaselineCommands) {
      expect([type, agentCommandRisk(type)]).toEqual([type, 'high']);
      expect([type, effectiveAgentCommandRisk({ type, payload: {} })]).toEqual([type, 'high']);
      expect([type, agentCommandSensitivity(type)]).toEqual([type, 'confirm']);
      // 历史旧待确认提议即使落库了旧档位 risk: 'medium'，读投影/确认判定也必须升格回 high
      expect([
        type,
        agentProposalRisk({ command: { type, payload: {} }, risk: 'medium', state: 'pending' }),
      ]).toEqual([type, 'high']);
    }

    // 业务员单笔报价核价快照仍为 medium，不被误杀为 high
    expect(agentCommandRisk('platform.fabricCost.snapshot.save')).toBe('medium');
    expect(effectiveAgentCommandRisk({ type: 'platform.fabricCost.snapshot.save', payload: {} })).toBe('medium');
    expect(agentCommandSensitivity('platform.fabricCost.snapshot.save')).toBe('confirm');
    // 未传 state 时：常规客户档案改币种（服务端已校验无授信变更、落库 risk='medium'）不被误升为 high
    expect(
      agentProposalRisk({
        command: { type: 'market.customer.update', payload: { id: 'c1', patch: { currency: 'USD' } } },
        risk: 'medium',
        state: 'pending',
      }),
    ).toBe('medium');

    // 其他全公司定价基线维持 high，单笔试算维持 medium
    expect(agentCommandRisk('platform.pricingParams.set')).toBe('high');
    expect(agentCommandRisk('market.marginFloor.set')).toBe('high');
    expect(agentCommandRisk('platform.pricing.apply')).toBe('high');
    expect(agentCommandRisk('platform.pricing.save')).toBe('medium');
  });

  describe('MistRepository 真实确认链路：ai:write:high 门禁 + reauth.password 复验', () => {
    let directory: string;
    let db: MemoryMistDatabase;
    let repo: MistRepository;
    let auth: ReturnType<typeof testAuthority>;
    let workspaceId: string;
    let checkedUsers: string[];
    const PASSWORD = 'Fabric-Admin-Password-2026!';
    const pricingAdminActor = makeActor({ userId: 'pricing-admin', permissions: [] });
    const salesActor = makeActor({ userId: 'sales-1', permissions: [] });

    function setProposal(ownerId: string, command: { type: string; payload: Record<string, unknown> }, staleRisk?: 'medium' | 'high') {
      const ws = db.workspaces.get(workspaceId);
      ws.state.agentProposals = [
        {
          id: 'prop-1',
          ownerId,
          owner: ownerId,
          command,
          summary: ['Agent 面料核价基线提议'],
          createdAt: '2026-12-01T00:00:00Z',
          state: 'pending',
          ...(staleRisk ? { risk: staleRisk } : {}),
        },
      ];
    }

    function confirm(actor: TokenPayload, reauth?: { password: string }) {
      const ws = db.workspaces.get(workspaceId);
      return repo.execute(actor, workspaceId, {
        requestId: randomUUID(),
        expectedRevision: ws.revision,
        command: { type: 'agent.proposal.confirm', payload: { id: 'prop-1' } } as any,
        ...(reauth ? { reauth } : {}),
      });
    }

    beforeEach(async () => {
      directory = await mkdtemp(path.join(tmpdir(), 'mist-w36-fabric-risk-'));
      db = new MemoryMistDatabase();
      auth = testAuthority();
      checkedUsers = [];
      auth.users.set('pricing-admin', {
        active: true,
        permissions: ['ai:chat', 'pricing:read', 'pricing:write', 'pricing:admin', 'ai:write:low', 'ai:write:medium', 'ai:write:high'],
      });
      auth.users.set('sales-1', {
        active: true,
        permissions: ['ai:chat', 'pricing:read', 'pricing:write', 'ai:write:low', 'ai:write:medium'],
      });
      const state = createMistState(
        { id: randomUUID, now: '2026-12-01T00:00:00Z', actorId: 'pricing-admin', actorName: '核价主管' },
        'empty',
      );
      state.memberIds = ['pricing-admin', 'sales-1'];
      workspaceId = randomUUID();
      db.workspaces.set(workspaceId, {
        id: workspaceId,
        ownerId: 'pricing-admin',
        companyId: null,
        slug: 'w36-fabric',
        name: 'W36 Test',
        revision: 0,
        state,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      repo = new MistRepository(
        db,
        { createMistState, applyMistCommand, mistCommandPermission },
        new MistPrivateFiles(directory),
        auth.authorize,
        undefined,
        undefined,
        undefined,
        async (_db, userId, password) => {
          checkedUsers.push(userId);
          return password === PASSWORD;
        },
      );
    });

    afterEach(async () => {
      await rm(directory, { recursive: true, force: true });
    });

    it('4 条面料核价基线命令确认时强制要求 ai:write:high 与本人登录密码，且拒绝无密码/错密码/缺权限/Agent 直调', async () => {
      // 0. Agent 委托直调（绕过提议）一律 403
      const agentActor = {
        ...pricingAdminActor,
        actorKind: 'agent',
        agentSessionId: 'sess-w36-1',
        agentMode: 'operate',
      } as AgentActor;
      await expect(
        repo.execute(agentActor, workspaceId, {
          requestId: randomUUID(),
          expectedRevision: 0,
          command: MATERIAL_SAVE_CMD as any,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });

      // 1. platform.fabricCost.material.save：缺密码 / 错密码 / 缺 ai:write:high / 旧 pending risk='medium' 均被拦截；正确密码执行成功
      setProposal('pricing-admin', MATERIAL_SAVE_CMD, 'medium');
      await expect(confirm(pricingAdminActor)).rejects.toMatchObject({ code: 'REAUTH_REQUIRED', status: 403 });
      await expect(confirm(pricingAdminActor, { password: 'wrong-password' })).rejects.toMatchObject({ code: 'REAUTH_FAILED', status: 403 });
      expect(db.workspaces.get(workspaceId).state.platform.fabricCostMaterials ?? []).toHaveLength(0);

      // 移除 ai:write:high，即便密码正确也必须拒绝
      auth.users.get('pricing-admin')!.permissions = ['ai:chat', 'pricing:read', 'pricing:write', 'pricing:admin', 'ai:write:low', 'ai:write:medium'];
      await expect(confirm(pricingAdminActor, { password: PASSWORD })).rejects.toMatchObject({
        code: 'FORBIDDEN',
        status: 403,
        message: expect.stringContaining('ai:write:high'),
      });
      expect(db.workspaces.get(workspaceId).state.agentProposals[0].state).toBe('pending');

      // 恢复 ai:write:high 后提供正确密码确认成功
      auth.users.get('pricing-admin')!.permissions.push('ai:write:high');
      await confirm(pricingAdminActor, { password: PASSWORD });
      const savedMaterial = db.workspaces.get(workspaceId).state.platform.fabricCostMaterials[0];
      expect(savedMaterial).toMatchObject({ name: '美利奴羊毛 70S', fiberKey: 'wool', pricePerKg: 120 });

      // 2. platform.fabricCost.standard.save：无密码被拒，正确密码后执行成功
      setProposal('pricing-admin', STANDARD_SAVE_CMD);
      await expect(confirm(pricingAdminActor)).rejects.toMatchObject({ code: 'REAUTH_REQUIRED', status: 403 });
      await confirm(pricingAdminActor, { password: PASSWORD });
      const savedStandard = db.workspaces.get(workspaceId).state.platform.fabricCostStandards[0];
      expect(savedStandard).toMatchObject({ supplierName: '经纬染织一厂', active: true });

      // 3. platform.fabricCost.standard.status：无密码被拒，正确密码后停用成功
      setProposal('pricing-admin', {
        type: 'platform.fabricCost.standard.status',
        payload: { id: savedStandard.id, active: false },
      });
      await expect(confirm(pricingAdminActor)).rejects.toMatchObject({ code: 'REAUTH_REQUIRED', status: 403 });
      await confirm(pricingAdminActor, { password: PASSWORD });
      expect(db.workspaces.get(workspaceId).state.platform.fabricCostStandards[0].active).toBe(false);

      // 4. platform.fabricCost.material.delete：无密码被拒，正确密码后删除成功（标准已停用）
      setProposal('pricing-admin', {
        type: 'platform.fabricCost.material.delete',
        payload: { id: savedMaterial.id },
      });
      await expect(confirm(pricingAdminActor)).rejects.toMatchObject({ code: 'REAUTH_REQUIRED', status: 403 });
      await confirm(pricingAdminActor, { password: PASSWORD });
      expect(db.workspaces.get(workspaceId).state.platform.fabricCostMaterials).toHaveLength(0);
    });

    it('业务员确认单笔 platform.fabricCost.snapshot.save 维持 medium，不要求 ai:write:high 或密码复验', async () => {
      // 先由管理员预置原料与启用标准
      const ws = db.workspaces.get(workspaceId);
      const resMat = applyMistCommand(ws.state, MATERIAL_SAVE_CMD as any, {
        id: randomUUID,
        now: '2026-12-01T00:00:00Z',
        actorId: 'pricing-admin',
        actorName: '核价主管',
      });
      const resStd = applyMistCommand(resMat.state, STANDARD_SAVE_CMD as any, {
        id: randomUUID,
        now: '2026-12-01T00:00:00Z',
        actorId: 'pricing-admin',
        actorName: '核价主管',
      });
      ws.state = resStd.state;
      const standardId = resStd.result.id as string;

      setProposal('sales-1', {
        type: 'platform.fabricCost.snapshot.save',
        payload: {
          standardId,
          fabricName: '精纺纯毛呢 500g',
          input: {
            meterWeightGsm: 500,
            yarnCount: 16,
            colorCount: 1,
            orderMeters: 1000,
            compositions: [{ fiberKey: 'wool', ratioPercent: 100 }],
          },
        },
      });

      // sales-1 只有 pricing:write + ai:write:medium（无 pricing:admin、无 ai:write:high、不传密码）应顺利确认
      await confirm(salesActor);
      expect(checkedUsers).toEqual([]);
      expect(db.workspaces.get(workspaceId).state.platform.fabricCostSnapshots).toHaveLength(1);
      expect(db.workspaces.get(workspaceId).state.agentProposals[0].state).toBe('confirmed');
    });
  });
});

describe('Wave 36 Track 4 · 空白新租户 MCP buildColdStartHint 按操作人真实写权限过滤', () => {
  const newEmptyState = () =>
    createMistState({ id: () => 'id-empty', now: '2026-12-01T00:00:00Z', actorId: 'u-init', actorName: '初始化' }, 'empty');

  function assertNoPermissionCodeLeak(hint: unknown) {
    expect(JSON.stringify(hint)).not.toMatch(PERM_CODE_LEAK_RE);
  }

  /** 数学不变量：coldStartHint 推荐的每一条写命令都必须通过真实命令权限校验（杜绝连撞 403）。 */
  function assertEveryRecommendedCommandIsAuthorized(actor: TokenPayload, hint: any) {
    const isReadOnlyAgent = (actor as any).actorKind === 'agent' && (actor as any).agentMode !== 'operate';
    for (const item of hint.missingBaselines ?? []) {
      if (!item.recommendedCommand) continue;
      expect(isReadOnlyAgent).toBe(false);
      if (item.recommendedCommand === 'settings.update') {
        expect(canMaintainCompany(actor)).toBe(true);
      } else {
        const required = mistCommandPermission({ type: item.recommendedCommand, payload: {} } as any);
        expect(required).toBeTruthy();
        expect(hasScope(actor, required as PermissionScope)).toBe(true);
      }
    }
    if ((hint.recommendedPrefixes ?? []).includes('opening.')) {
      expect(isReadOnlyAgent).toBe(false);
      expect(hasScope(actor, 'invoices:write')).toBe(true);
    }
  }

  it('总经理（全权限公司管理员）获得完整 settings.update 与全模块建档推荐，且 0 权限码外泄', () => {
    const owner = makeActor({ userId: 'boss', roles: ['owner'] });
    const res = agentQuery(newEmptyState(), owner, {}) as any;
    const hint = res.coldStartHint;
    expect(hint).toBeDefined();
    expect(hint.emptyWorkspace).toBe(true);
    expect(hint.missingBaselines).toEqual([
      { key: 'company_settings', label: '公司基础资料与默认币种', commandPrefix: 'settings.', recommendedCommand: 'settings.update' },
      { key: 'customer', label: '客户档案', commandPrefix: 'market.', recommendedCommand: 'market.customer.create' },
      { key: 'supplier', label: '供应商档案', commandPrefix: 'market.', recommendedCommand: 'market.supplier.save' },
      { key: 'product', label: '产品档案', commandPrefix: 'market.', recommendedCommand: 'market.product.save' },
      { key: 'bank_account', label: '公司收款与银行账户', commandPrefix: 'finance.', recommendedCommand: 'finance.account.save' },
    ]);
    expect(hint.recommendedPrefixes).toEqual(['settings.', 'market.', 'finance.', 'opening.']);
    expect(hint.summary).not.toContain('请联系公司管理员');
    assertNoPermissionCodeLeak(hint);
    assertEveryRecommendedCommandIsAuthorized(owner, hint);
  });

  it('公司管理员（ADMIN_BASE：有 users:write，客商/产品/财务仅只读）仅推荐 settings.update，不推荐无写权的业务命令', () => {
    const admin = makeActor({ userId: 'admin-1', permissions: scopesOfRole(SYSTEM_ROLE_IDS.ADMIN) });
    const res = agentQuery(newEmptyState(), admin, {}) as any;
    const hint = res.coldStartHint;
    expect(hint.missingBaselines.find((b: any) => b.key === 'company_settings')).toEqual({
      key: 'company_settings',
      label: '公司基础资料与默认币种',
      commandPrefix: 'settings.',
      recommendedCommand: 'settings.update',
    });
    for (const key of ['customer', 'supplier', 'product']) {
      const item = hint.missingBaselines.find((b: any) => b.key === key);
      expect(item).toEqual({ key, label: expect.any(String) });
      expect(item.recommendedCommand).toBeUndefined();
      expect(item.commandPrefix).toBeUndefined();
    }
    expect(hint.recommendedPrefixes).toEqual(['settings.']);
    expect(hint.summary).not.toContain('请联系公司管理员');
    assertNoPermissionCodeLeak(hint);
    assertEveryRecommendedCommandIsAuthorized(admin, hint);
  });

  it('兼任公司管理员（通过 COMPANY_ADMINISTRATION_SCOPES 授予 users:write，无硬编码角色名）获得 settings.update 推荐', () => {
    const delegatedAdmin = makeActor({
      userId: 'sales-admin',
      permissions: [...new Set([...scopesOfRole(SYSTEM_ROLE_IDS.SALES), ...COMPANY_ADMINISTRATION_SCOPES])],
    });
    const res = agentQuery(newEmptyState(), delegatedAdmin, {}) as any;
    const hint = res.coldStartHint;
    expect(hint.missingBaselines.find((b: any) => b.key === 'company_settings')?.recommendedCommand).toBe('settings.update');
    expect(hint.recommendedPrefixes).toEqual(['settings.', 'market.']);
    assertNoPermissionCodeLeak(hint);
    assertEveryRecommendedCommandIsAuthorized(delegatedAdmin, hint);
  });

  it('普通业务员（SALES_BASE）绝不收到 settings.update 或 opening./finance.，仅推荐客商/产品建档并提示联系管理员', () => {
    const sales = makeActor({ userId: 'sales-1', permissions: scopesOfRole(SYSTEM_ROLE_IDS.SALES) });
    const res = agentQuery(newEmptyState(), sales, {}) as any;
    const hint = res.coldStartHint;
    expect(hint.missingBaselines.find((b: any) => b.key === 'company_settings')).toEqual({
      key: 'company_settings',
      label: '公司基础资料与默认币种',
    });
    expect(JSON.stringify(hint)).not.toContain('settings.update');
    expect(hint.missingBaselines.find((b: any) => b.key === 'customer')?.recommendedCommand).toBe('market.customer.create');
    expect(hint.missingBaselines.find((b: any) => b.key === 'supplier')?.recommendedCommand).toBe('market.supplier.save');
    expect(hint.missingBaselines.find((b: any) => b.key === 'product')?.recommendedCommand).toBe('market.product.save');
    expect(hint.recommendedPrefixes).toEqual(['market.']);
    expect(hint.summary).toContain('请联系公司管理员完成公司资料与抬头初始化');
    assertNoPermissionCodeLeak(hint);
    assertEveryRecommendedCommandIsAuthorized(sales, hint);
  });

  it('QC（QC_BASE：读产品/客户/供应商但无写权限）保留只读缺失事实但不推荐任何写命令（绝不推荐产品写命令或 settings.update）', () => {
    const qc = makeActor({ userId: 'qc-1', permissions: scopesOfRole(SYSTEM_ROLE_IDS.QC) });
    const res = agentQuery(newEmptyState(), qc, {}) as any;
    const hint = res.coldStartHint;
    expect(hint.missingBaselines.map((b: any) => b.key)).toEqual(['company_settings', 'customer', 'supplier', 'product']);
    for (const item of hint.missingBaselines) {
      expect(item.recommendedCommand).toBeUndefined();
      expect(item.commandPrefix).toBeUndefined();
    }
    expect(hint.recommendedPrefixes).toEqual([]);
    expect(JSON.stringify(hint)).not.toContain('settings.update');
    expect(JSON.stringify(hint)).not.toContain('market.product.save');
    expect(hint.summary).toContain('请联系公司管理员完成公司资料与抬头初始化');
    assertNoPermissionCodeLeak(hint);
    assertEveryRecommendedCommandIsAuthorized(qc, hint);
  });

  it('财务（FINANCE_BASE：读客商/产品、可写银行账户与期初台账）绝不收到 settings.update 或客户/供应商/产品写命令', () => {
    const finance = makeActor({ userId: 'fin-1', permissions: scopesOfRole(SYSTEM_ROLE_IDS.FINANCE) });
    const res = agentQuery(newEmptyState(), finance, {}) as any;
    const hint = res.coldStartHint;
    expect(hint.missingBaselines.map((b: any) => b.key)).toEqual([
      'company_settings',
      'customer',
      'supplier',
      'product',
      'bank_account',
    ]);
    for (const key of ['company_settings', 'customer', 'supplier', 'product']) {
      const item = hint.missingBaselines.find((b: any) => b.key === key);
      expect(item.recommendedCommand).toBeUndefined();
      expect(item.commandPrefix).toBeUndefined();
    }
    expect(hint.missingBaselines.find((b: any) => b.key === 'bank_account')).toEqual({
      key: 'bank_account',
      label: '公司收款与银行账户',
      commandPrefix: 'finance.',
      recommendedCommand: 'finance.account.save',
    });
    expect(hint.recommendedPrefixes).toEqual(['finance.', 'opening.']);
    expect(JSON.stringify(hint)).not.toContain('settings.update');
    expect(JSON.stringify(hint)).not.toContain('market.customer.create');
    expect(JSON.stringify(hint)).not.toContain('market.supplier.save');
    expect(hint.summary).toContain('请联系公司管理员完成公司资料与抬头初始化');
    assertNoPermissionCodeLeak(hint);
    assertEveryRecommendedCommandIsAuthorized(finance, hint);
  });

  it('物流（LOGISTICS_BASE：客商/产品/发票均只读）绝不收到 settings.update、market. 或 opening. 写命令', () => {
    const logistics = makeActor({ userId: 'log-1', permissions: scopesOfRole(SYSTEM_ROLE_IDS.LOGISTICS) });
    const res = agentQuery(newEmptyState(), logistics, {}) as any;
    const hint = res.coldStartHint;
    expect(hint.missingBaselines.map((b: any) => b.key)).toEqual(['company_settings', 'customer', 'supplier', 'product']);
    for (const item of hint.missingBaselines) {
      expect(item.recommendedCommand).toBeUndefined();
      expect(item.commandPrefix).toBeUndefined();
    }
    expect(hint.recommendedPrefixes).toEqual([]);
    expect(JSON.stringify(hint)).not.toContain('settings.update');
    expect(JSON.stringify(hint)).not.toContain('opening.');
    expect(hint.summary).toContain('请联系公司管理员完成公司资料与抬头初始化');
    assertNoPermissionCodeLeak(hint);
    assertEveryRecommendedCommandIsAuthorized(logistics, hint);
  });

  it('只读主管（仅持 invoices:read / orders:read / relations:read 等只读权限）绝不收到发票/期初写命令', () => {
    const readOnlySupervisor = makeActor({
      userId: 'sup-ro',
      permissions: ['orders:read', 'invoices:read', 'vouchers:read', 'relations:read', 'reports:read'],
    });
    const res = agentQuery(newEmptyState(), readOnlySupervisor, {}) as any;
    const hint = res.coldStartHint;
    expect(hint.missingBaselines.map((b: any) => b.key)).toEqual(['company_settings', 'customer']);
    for (const item of hint.missingBaselines) {
      expect(item.recommendedCommand).toBeUndefined();
      expect(item.commandPrefix).toBeUndefined();
    }
    expect(hint.recommendedPrefixes).toEqual([]);
    expect(JSON.stringify(hint)).not.toContain('opening.');
    expect(JSON.stringify(hint)).not.toContain('settings.update');
    expect(hint.summary).toContain('请联系公司管理员完成公司资料与抬头初始化');
    assertNoPermissionCodeLeak(hint);
    assertEveryRecommendedCommandIsAuthorized(readOnlySupervisor, hint);
  });

  it('仅持发票读写权（无银行账户与客商写权）时只推荐 opening. 前缀且文案通顺', () => {
    const billingClerk = makeActor({
      userId: 'bill-1',
      permissions: ['invoices:read', 'invoices:write'],
    });
    const res = agentQuery(newEmptyState(), billingClerk, {}) as any;
    const hint = res.coldStartHint;
    expect(hint.recommendedPrefixes).toEqual(['opening.']);
    expect(hint.summary).toContain('请联系公司管理员完成公司资料与抬头初始化');
    expect(hint.summary).toContain('opening.');
    assertNoPermissionCodeLeak(hint);
    assertEveryRecommendedCommandIsAuthorized(billingClerk, hint);
  });

  it('委托上限（permissionCeiling）与只读 Agent 连接（agentMode=read）严格拦截超界与写推荐', () => {
    // 1. 总经理被委托上限收窄到仅客户读写：绝不推荐 settings.update / finance. / opening.
    const narrowedOwner = makeActor({
      userId: 'boss-narrow',
      roles: ['owner'],
      permissionCeiling: ['relations:read', 'relations:write'],
    });
    const narrowedRes = agentQuery(newEmptyState(), narrowedOwner, {}) as any;
    expect(narrowedRes.coldStartHint.recommendedPrefixes).toEqual(['market.']);
    expect(narrowedRes.coldStartHint.missingBaselines.find((b: any) => b.key === 'company_settings')?.recommendedCommand).toBeUndefined();
    expect(narrowedRes.coldStartHint.missingBaselines.find((b: any) => b.key === 'customer')?.recommendedCommand).toBe('market.customer.create');
    assertNoPermissionCodeLeak(narrowedRes.coldStartHint);
    assertEveryRecommendedCommandIsAuthorized(narrowedOwner, narrowedRes.coldStartHint);

    // 2. 财务使用只读 Agent 连接（WORK_ASSISTANT_CEILING 虽含 vouchers:write 以读取 bankAccounts，但只读模式不可写）
    const readOnlyFinanceAgent = {
      ...makeActor({
        userId: 'fin-ro-agent',
        permissions: scopesOfRole(SYSTEM_ROLE_IDS.FINANCE),
        permissionCeiling: [...WORK_ASSISTANT_CEILING],
      }),
      actorKind: 'agent',
      agentSessionId: 'sess-ro-1',
      agentMode: 'read',
    } as AgentActor;
    const roRes = agentQuery(newEmptyState(), readOnlyFinanceAgent, {}) as any;
    expect(roRes.coldStartHint.recommendedPrefixes).toEqual([]);
    for (const item of roRes.coldStartHint.missingBaselines) {
      expect(item.recommendedCommand).toBeUndefined();
      expect(item.commandPrefix).toBeUndefined();
    }
    assertNoPermissionCodeLeak(roRes.coldStartHint);
    assertEveryRecommendedCommandIsAuthorized(readOnlyFinanceAgent, roRes.coldStartHint);
  });
});
