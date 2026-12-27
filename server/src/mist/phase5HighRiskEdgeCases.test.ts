import { describe, expect, it } from 'vitest';
import {
  htmlToPlainText,
  isInternalAddress,
  orphanedEmailFileIds,
  pickMailFolders,
  sanitizeMailAttachmentName,
} from './mail/service';
import {
  buildDailyBriefFacts,
  buildRuleDailyBrief,
  computeDailyBriefScopeHash,
  isDailyBriefInFailureBackoff,
  normalizeDailyBriefLocale,
  recordDailyBriefFailure,
  resetDailyBriefProcessStateForTests,
} from './dailyBrief';
import {
  AUTOMATION_RETRY_BACKOFF_MS,
  automationRetryBackoffMs,
  clearAutomationSkip,
  getAutomationSkip,
  isAutomationInRetryBackoff,
  recordAutomationSkip,
  resetAutomationSkipCacheForTests,
} from './agentAutomations';
import {
  calculateFabricCost,
  FabricCostError,
  sanitizeFabricReviewReason,
  type FabricCostMaterial,
  type FabricCostStandard,
} from '../shared/mistFabricCosting';
import { createMistState } from '../shared/mistWorkspace';
import type { TokenPayload } from '../auth/service';

describe('Phase 5 High-Risk Backend Edge Cases: Mail Service Security & Normalization', () => {
  it('sanitizes traversal, control-char, and overlong mail attachment names while preserving extension', () => {
    expect(sanitizeMailAttachmentName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeMailAttachmentName('C:\\Windows\\System32\\evil.exe')).toBe('evil.exe');
    expect(sanitizeMailAttachmentName('..')).toBe('未命名附件');
    expect(sanitizeMailAttachmentName('.')).toBe('未命名附件');
    expect(sanitizeMailAttachmentName('\u0000\r\n   ')).toBe('未命名附件');
    const longName = `${'报价明细表'.repeat(50)}.xlsx`;
    const sanitized = sanitizeMailAttachmentName(longName, 60);
    expect(sanitized.length).toBeLessThanOrEqual(60);
    expect(sanitized.endsWith('.xlsx')).toBe(true);
  });

  it('blocks loopback, RFC1918, CGNAT, link-local, metadata, IPv6 ULA/mapped, and malformed IPs in isInternalAddress', () => {
    const blocked = [
      '',
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.5',
      '192.168.1.10',
      '100.64.0.1',
      '169.254.169.254',
      '0.0.0.0',
      '::1',
      '[::1]',
      'fe80::1%eth0',
      'fc00::1',
      'fd12:3456::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      'not-an-ip-host.local',
    ];
    for (const addr of blocked) {
      expect(isInternalAddress(addr), addr).toBe(true);
    }
    expect(isInternalAddress('8.8.8.8')).toBe(false);
    expect(isInternalAddress('1.1.1.1')).toBe(false);
    expect(isInternalAddress('2606:4700:4700::1111')).toBe(false);
  });

  it('strips scripts/styles and decodes entities safely in htmlToPlainText without ReDoS', () => {
    const html = '<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><p>PO&nbsp;#100 &amp; &lt;urgent&gt;</p><div>第二行</div></body></html>';
    const plain = htmlToPlainText(html);
    expect(plain).toContain('PO #100 & <urgent>');
    expect(plain).toContain('第二行');
    expect(plain).not.toContain('alert(1)');
    expect(plain).not.toContain('color:red');
  });

  it('identifies orphaned email attachments precisely without deleting files still referenced elsewhere', () => {
    const ctx = { id: () => 'id-1', actorName: 'tester', now: '2026-10-14T00:00:00Z' };
    const before = createMistState(ctx, 'empty');
    before.files.push(
      { id: 'f-orphan', name: 'old.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k1', createdAt: '2026-10-14T00:00:00Z' },
      { id: 'f-kept-order', name: 'po.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k2', createdAt: '2026-10-14T00:00:00Z' },
    );
    before.email.messages.push({
      id: 'm1',
      accountId: 'acc1',
      folder: 'inbox',
      subject: 'test',
      from: { name: 'a', address: 'a@example.test' },
      to: [],
      cc: [],
      date: '2026-10-14T00:00:00Z',
      text: 'hi',
      unread: false,
      attachments: [
        { fileId: 'f-orphan', name: 'old.pdf', mimeType: 'application/pdf', size: 100 },
        { fileId: 'f-kept-order', name: 'po.pdf', mimeType: 'application/pdf', size: 100 },
      ],
      links: [],
    } as any);
    const after = structuredClone(before);
    after.email.messages = [];
    after.files = [];
    after.orders.push({ id: 'o1', code: 'SO-1', fileIds: ['f-kept-order'] } as any);
    expect(orphanedEmailFileIds(before, after)).toEqual(['f-orphan']);

    const folders = pickMailFolders([
      { path: 'INBOX', attribs: ['\\Inbox'] },
      { path: 'Sent Messages', attribs: ['\\Sent'] },
      { path: 'Trash', attribs: ['\\Trash'] },
    ] as any);
    // pickMailFolders intentionally syncs inbox + sent and excludes Trash
    expect(folders.map(f => f.folder)).toEqual(['inbox', 'sent']);
  });
});

describe('Phase 5 High-Risk Backend Edge Cases: DailyBrief Scope Isolation & Backoff', () => {
  it('isolates daily-brief facts strictly by actor permissions and detects scope-hash drift', () => {
    resetDailyBriefProcessStateForTests();
    const ctx = { id: () => 'db-1', actorName: 'demo', now: '2026-10-14T02:00:00Z' };
    const state = createMistState(ctx, 'demo');
    const baseActor = (perms: string[]) => ({
      userId: 'u-brief',
      companyId: 'co-1',
      roles: [],
      permissions: perms,
      authorizationLoaded: true,
      departmentIds: [],
    } as unknown as TokenPayload);

    const restricted = baseActor(['ai:chat']);
    const rich = baseActor(['ai:chat', 'orders:read', 'invoices:read', 'finance:read', 'approvals:read', 'risk:read']);

    const h1 = computeDailyBriefScopeHash(restricted, 'co-1');
    const h2 = computeDailyBriefScopeHash(rich, 'co-1');
    expect(h1).not.toBe(h2);

    const workspace = { id: 'ws-brief', ownerId: 'u-brief', name: '测试公司', revision: 1, state };
    const restrictedFacts = buildDailyBriefFacts(workspace, restricted, '2026-10-14', 'zh-CN');
    const brief = buildRuleDailyBrief(restrictedFacts, '2026-10-14T02:00:00Z');
    expect(brief.source).toBe('rule');
    // Restricted user without finance/order scopes must not see receivables/order alerts
    expect(restrictedFacts.counts.overdueOrders ?? 0).toBe(0);
    expect(restrictedFacts.counts.overdueInvoices ?? 0).toBe(0);

    expect(normalizeDailyBriefLocale('en-US')).toBe('en-US');
    expect(normalizeDailyBriefLocale('fr-FR')).toBe('zh-CN');

    const key = 'ws:u-brief:2026-10-14:zh-CN';
    expect(isDailyBriefInFailureBackoff(key, 10_000)).toBe(false);
    recordDailyBriefFailure(key, 10_000);
    expect(isDailyBriefInFailureBackoff(key, 20_000)).toBe(true);
    expect(isDailyBriefInFailureBackoff(key, 80_000)).toBe(false);
  });
});

describe('Phase 5 High-Risk Backend Edge Cases: Automations Backoff & Skip Cache', () => {
  it('enforces bounded exponential retry backoff and workspace-scoped skip tracking', () => {
    resetAutomationSkipCacheForTests();
    expect(automationRetryBackoffMs(1)).toBe(AUTOMATION_RETRY_BACKOFF_MS[0]);
    expect(automationRetryBackoffMs(2)).toBe(AUTOMATION_RETRY_BACKOFF_MS[1]);
    expect(automationRetryBackoffMs(99)).toBe(AUTOMATION_RETRY_BACKOFF_MS[AUTOMATION_RETRY_BACKOFF_MS.length - 1]);

    const now = Date.parse('2026-10-14T02:00:00.000Z');
    expect(isAutomationInRetryBackoff({ failures: undefined }, now)).toBe(false);
    expect(isAutomationInRetryBackoff({ failures: { count: 1, windowStartAt: now - 30_000, nextRetryAt: now + 30_000 } }, now)).toBe(true);
    expect(isAutomationInRetryBackoff({ failures: { count: 1, windowStartAt: now - 90_000, nextRetryAt: now - 1_000 } }, now)).toBe(false);

    recordAutomationSkip('ws-1', 'rule-1', { at: '2026-10-14T02:00:00Z', code: 'ACCESS_CHANGED', message: '权限已变更' });
    expect(getAutomationSkip('ws-1', 'rule-1')?.code).toBe('ACCESS_CHANGED');
    expect(getAutomationSkip('ws-2', 'rule-1')).toBeUndefined();
    clearAutomationSkip('ws-1', 'rule-1');
    expect(getAutomationSkip('ws-1', 'rule-1')).toBeUndefined();
  });
});

describe('Phase 5 High-Risk Backend Edge Cases: Fabric Costing Boundary Validation & Redaction', () => {
  const material: FabricCostMaterial = {
    id: 'mat-cotton',
    code: 'M-COT',
    name: '精梳棉',
    category: '棉',
    pricePerTonCny: 24000,
    active: true,
    updatedAt: '2026-10-01T00:00:00Z',
    updatedBy: 'admin',
  };
  const standard: FabricCostStandard = {
    id: 'std-1',
    version: 1,
    name: '2026 标准版',
    effectiveFrom: '2026-01-01',
    active: true,
    factoryName: '机密染厂A',
    exchangeRate: 7.2,
    taxRefundRate: 0.13,
    defaultLossRate: 0.08,
    orderTiers: [{ id: 't1', label: '标准单', minMeters: 1000, maxMeters: null, surchargePerKgCny: 0 }],
    yarnCountTiers: [{ id: 'y1', label: '32S', minCount: 20, maxCount: 40, baseFeePerKgCny: 12 }],
    baseFeeMatrix: { weavingPerKgCny: 8, dyeingPerKgCny: 10 },
    weightRules: {
      lightTiers: [],
      heavyTiers: [],
    },
    seriesAddons: [],
    specialBlendRules: [],
    finishAddons: [{ id: 'fin-bond', name: '机密复合工艺', pricePerMeterCny: 5, requireCompositePrice: true, active: true } as any],
    updatedAt: '2026-10-01T00:00:00Z',
    updatedBy: 'admin',
  } as any;

  it('rejects zero/negative gsm, width, and fiber ratio != 100%, and masks factory rates/thresholds in review reason', () => {
    expect(() => calculateFabricCost(standard, [material], {
      gsm: 0,
      widthCm: 150,
      orderMeters: 1500,
      fibers: [{ materialId: material.id, ratioPercent: 100 }],
    } as any)).toThrow(FabricCostError);

    expect(() => calculateFabricCost(standard, [material], {
      gsm: 220,
      widthCm: -10,
      orderMeters: 1500,
      fibers: [{ materialId: material.id, ratioPercent: 100 }],
    } as any)).toThrow(FabricCostError);

    expect(() => calculateFabricCost(standard, [material], {
      gsm: 220,
      widthCm: 150,
      orderMeters: 1500,
      fibers: [{ materialId: material.id, ratioPercent: 80 }],
    } as any)).toThrow(FabricCostError);

    // Composite finishing addon missing composite price must reject cleanly with redacted name when requested
    let caught: unknown;
    try {
      calculateFabricCost(standard, [material], {
        gsm: 220,
        widthCm: 150,
        orderMeters: 1500,
        fibers: [{ materialId: material.id, ratioPercent: 100 }],
        finishAddonIds: ['fin-bond'],
      } as any, { redactSensitiveNames: true });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(FabricCostError);
    expect((caught as Error).message).not.toContain('机密复合工艺');

    expect(sanitizeFabricReviewReason('纱支 80 超过最高配置档位（60 支），按顶档核算')).not.toContain('60 支');
    expect(sanitizeFabricReviewReason('「羊绒特种」次纤维占比 12.5% 落于非精确档位')).not.toContain('羊绒特种');
    expect(sanitizeFabricReviewReason('特殊工艺加价（每米 18.5 元）')).not.toContain('18.5');
  });
});
