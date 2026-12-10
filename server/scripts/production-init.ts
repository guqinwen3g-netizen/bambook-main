/**
 * production-init.ts — 生产库初始化脚本（B5-3，上线日执行；幂等可重复跑）。
 *
 * 用途：空库/新生产库在首次对外服务前，一次性完成安全初始化：
 *   1. 停用全部演示账号（bambook.local、bambook.example.invalid、sylway.local、portal.demo、test.local、example.com、wp-owner 等），
 *      停用时同步写入 sessionsRevokedAt 与新 credentialVersion 使历史会话立即失效；
 *   2. 检查所有活跃管理员/owner 账号密码非演示默认值（只提醒不代改——密码哈希单向）；
 *   3. 清理测试残留（含 E2E 注册 @example.com pending 账号、一次性验证码行）；
 *   4. 输出安全核对报告（JWT_SECRET / MIST_MAIL_CREDENTIAL_KEY / MIST_FILES_DIR / BAMBOOK_DEV_PANEL / 邮件通道）；
 *   5. 遇到任何未解高危项返回非零退出码（exit 2），可直接作为上线前门禁。
 *
 * 用法：
 *   cd server && npx ts-node scripts/production-init.ts            # dry-run：只出报告
 *   npx ts-node scripts/production-init.ts --apply                 # 实际执行停用/清理
 *
 * 安全护栏：
 *   - 默认拒绝在 DATABASE_URL 含 panda_hub_local / panda_hub_empty 的库上 --apply
 *     （演示/彩排库不是生产库；确需演练请用 PROD_INIT_ALLOW_DEMO=1 显式放行）。
 */
import path from 'node:path';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { revokeAllSessions } from '../src/auth/sessionRevocation';
import {
  jwtSecretProblems,
  hasFatalSecretProblem,
  validateMistProductionConfig,
} from '../src/auth/secretPolicy';

export const DEMO_EMAIL_PATTERNS = [
  '%@bambook.local',           // 演示员工账号
  '%@bambook.example.invalid', // 演示/种子隔离账号
  '%@sylway.local',            // 本地/测试 sylway 账号
  '%@portal.demo%',            // 客户门户演示账号
  '%@test.local%',             // 测试域账号
  '%@example.com%',            // E2E 注册残留
  'wp-owner@%',                // 工作区演示 owner
] as const;

export const DEMO_DEFAULT_PASSWORD = 'Bambook@2026';

export function buildDemoEmailWhere() {
  return {
    OR: DEMO_EMAIL_PATTERNS.map((p) => ({
      email: {
        contains: p.replace(/^%|%$/g, ''),
        mode: 'insensitive' as const,
      },
    })),
  };
}

export type ProductionInitLogger = {
  log: (msg: string) => void;
  error: (msg: string) => void;
};

export type ProductionInitOptions = {
  prisma: any;
  apply?: boolean;
  env?: NodeJS.ProcessEnv;
  serverRoot?: string;
  now?: Date;
  logger?: ProductionInitLogger;
};

export type ProductionInitResult = {
  exitCode: number;
  refusedDemoDb: boolean;
  disabledInternalCount: number;
  deactivatedMemberCount: number;
  disabledPortalCount: number;
  cleanedPendingCount: number;
  deletedCodeCount: number;
  ownersChecked: number;
  ownersWithDefaultPassword: string[];
  highRiskIssues: string[];
  warnings: string[];
};

export async function runProductionInit(options: ProductionInitOptions): Promise<ProductionInitResult> {
  const {
    prisma,
    apply = false,
    env = process.env,
    serverRoot = path.resolve(__dirname, '..'),
    now = new Date(),
    logger = console,
  } = options;

  const allowDemo = env.PROD_INIT_ALLOW_DEMO === '1';
  const url = env.DATABASE_URL ?? '';
  const isDemoDb = /panda_hub_local|panda_hub_empty/.test(url);
  const masked = url.replace(/:[^:@/]+@/, ':***@');
  const highRiskIssues: string[] = [];
  const warnings: string[] = [];

  logger.log(`[prod-init] target db: ${masked}`);
  logger.log(`[prod-init] mode: ${apply ? 'APPLY' : 'DRY-RUN'}${isDemoDb ? ' (演示库!)' : ''}`);
  if (isDemoDb && apply && !allowDemo) {
    logger.error('[prod-init] ✗ 拒绝在演示库上 --apply。确需演练设 PROD_INIT_ALLOW_DEMO=1。');
    return {
      exitCode: 1,
      refusedDemoDb: true,
      disabledInternalCount: 0,
      deactivatedMemberCount: 0,
      disabledPortalCount: 0,
      cleanedPendingCount: 0,
      deletedCodeCount: 0,
      ownersChecked: 0,
      ownersWithDefaultPassword: [],
      highRiskIssues: ['拒绝在演示库上直接 --apply'],
      warnings,
    };
  }

  // ── 1. 演示账号与 @example.com pending 残留清点/停用 ──
  const demoWhere = buildDemoEmailWhere();
  const pendingUsers: Array<{ id: string; email: string | null; status: string; metadata?: unknown }> =
    await prisma.userAccount.findMany({
      where: {
        status: 'pending',
        email: { contains: '@example.com', mode: 'insensitive' },
        deletedAt: null,
      },
      select: { id: true, email: true, status: true, metadata: true },
    });

  const demoUsers: Array<{ id: string; email: string | null; status: string; metadata?: unknown }> =
    await prisma.userAccount.findMany({
      where: { ...demoWhere, deletedAt: null, status: { not: 'disabled' } },
      select: { id: true, email: true, status: true, metadata: true },
    });

  const portalDemoWhere = {
    OR: [
      ...demoWhere.OR,
      { email: { contains: 'portal.demo', mode: 'insensitive' as const } },
    ],
    deletedAt: null,
    status: { not: 'disabled' },
  };
  const portalDemo: Array<{ id: string; email: string; status: string }> =
    await prisma.customerUser.findMany({
      where: portalDemoWhere,
      select: { id: true, email: true, status: true },
    });

  logger.log(`[prod-init] 内部演示账号待停用: ${demoUsers.length}`);
  for (const u of demoUsers) logger.log(`  - ${u.email} (${u.status})`);
  logger.log(`[prod-init] 门户演示账号待停用: ${portalDemo.length}`);
  for (const u of portalDemo) logger.log(`  - ${u.email} (${u.status})`);

  let disabledInternalCount = 0;
  let deactivatedMemberCount = 0;
  let disabledPortalCount = 0;
  let cleanedPendingCount = 0;
  const handledPendingIds = new Set<string>();
  const disabledInternalIds: string[] = [];

  if (apply) {
    const deletedAtMs = BigInt(now.getTime());
    for (const u of pendingUsers) {
      await prisma.userAccount.update({
        where: { id: u.id },
        data: {
          status: 'disabled',
          deletedAt: deletedAtMs,
          metadata: revokeAllSessions(u.metadata, now) as any,
        },
      });
      handledPendingIds.add(u.id);
      disabledInternalIds.push(u.id);
      cleanedPendingCount += 1;
    }

    for (const u of demoUsers) {
      if (handledPendingIds.has(u.id)) continue;
      await prisma.userAccount.update({
        where: { id: u.id },
        data: {
          status: 'disabled',
          metadata: revokeAllSessions(u.metadata, now) as any,
        },
      });
      disabledInternalIds.push(u.id);
      disabledInternalCount += 1;
    }

    if (disabledInternalIds.length > 0 && typeof prisma.companyMember?.updateMany === 'function') {
      const rMem = await prisma.companyMember.updateMany({
        where: { userId: { in: disabledInternalIds }, status: { not: 'inactive' } },
        data: { status: 'inactive' },
      });
      deactivatedMemberCount = rMem?.count ?? 0;
    }

    if (portalDemo.length > 0) {
      const r2 = await prisma.customerUser.updateMany({
        where: portalDemoWhere,
        data: { status: 'disabled' },
      });
      disabledPortalCount = r2.count;
    }
    logger.log(
      `[prod-init] ✓ 已停用 内部 ${disabledInternalCount} + 门户 ${disabledPortalCount}，停用公司成员关系 ${deactivatedMemberCount}，清理 pending 残留 ${cleanedPendingCount}`,
    );
  } else {
    if (demoUsers.length > 0) {
      highRiskIssues.push(`仍有 ${demoUsers.length} 个未停用的内部演示账号（请使用 --apply 执行停用）`);
    }
    if (portalDemo.length > 0) {
      highRiskIssues.push(`仍有 ${portalDemo.length} 个未停用的门户演示账号（请使用 --apply 执行停用）`);
    }
    if (pendingUsers.length > 0) {
      highRiskIssues.push(`仍有 ${pendingUsers.length} 个 @example.com pending 注册残留（请使用 --apply 清理）`);
    }
  }

  // ── 2. 全部活跃 owner / 管理员账号默认密码检查 ──
  const owners: Array<{ id: string; email: string | null; passwordHash: string; status: string }> =
    await prisma.userAccount.findMany({
      where: {
        deletedAt: null,
        status: { not: 'disabled' },
        OR: [
          { email: { startsWith: 'owner@', mode: 'insensitive' } },
          { platformRole: 'platform_admin' },
          { roles: { some: { roleId: { startsWith: 'role-super-admin' } } } },
          { roles: { some: { roleId: { startsWith: 'role-admin' } } } },
          { roles: { some: { roleId: { in: ['owner', 'admin'] } } } },
        ],
      },
      select: { id: true, email: true, passwordHash: true, status: true },
    });

  const ownersWithDefaultPassword: string[] = [];
  if (owners.length > 0) {
    const bcrypt = await import('bcryptjs');
    for (const owner of owners) {
      const isDemoDefault = owner.passwordHash
        ? await bcrypt.compare(DEMO_DEFAULT_PASSWORD, owner.passwordHash)
        : false;
      const label = owner.email || owner.id;
      logger.log(`[prod-init] 管理员账号 ${label}: 演示默认密码=${isDemoDefault ? '是 ⚠ 必须改' : '否 ✓'}`);
      if (isDemoDefault) {
        ownersWithDefaultPassword.push(label);
        highRiskIssues.push(`活跃管理员账号 ${label} 仍使用演示默认密码，上线前必须修改密码`);
      }
    }
  } else {
    const msg = '未找到活跃管理员/owner 账号——生产库需先创建正式管理员';
    warnings.push(msg);
    logger.log(`[prod-init] ⚠ ${msg}`);
  }

  // ── 3. 测试残留清理（一次性验证码行 & @example.com pending 报告） ──
  const staleCodes: number = await prisma.userVerificationCode.count();
  let deletedCodeCount = 0;
  logger.log(`[prod-init] 一次性验证码残留: ${staleCodes} 行${staleCodes > 0 && apply ? ' → 已清' : ''}`);
  if (pendingUsers.length) {
    logger.log(
      `[prod-init] example.com pending 注册残留: ${pendingUsers.length}${apply ? ' → 已停用并软删' : ''}`,
    );
    for (const u of pendingUsers) logger.log(`  - ${u.email}`);
  }
  if (apply && staleCodes > 0) {
    const r = await prisma.userVerificationCode.deleteMany({});
    deletedCodeCount = r.count;
    logger.log(`[prod-init] ✓ 已清验证码 ${r.count} 行`);
  }

  // ── 4. 安全核对报告（复用 secretPolicy.ts 统一生产规则） ──
  const jwtProblems = jwtSecretProblems(env.JWT_SECRET, { production: true });
  const jwtOk = !hasFatalSecretProblem(jwtProblems);
  const configProblems = validateMistProductionConfig(env, {
    forceProduction: true,
    serverRoot,
    requireMistStorage: true,
    requireMailCredentialKey: true,
  });
  for (const p of configProblems) {
    if (p.level === 'fatal') highRiskIssues.push(`[${p.code}] ${p.message}`);
    else warnings.push(`[${p.code}] ${p.message}`);
  }

  const emailConfigured = !!(
    env.RESEND_API_KEY?.trim() || (env.SMTP_HOST?.trim() && env.SMTP_USER?.trim())
  );
  if (!emailConfigured) {
    warnings.push('邮件通道未配置（注册验证与密码找回邮件不可用）');
  }

  const devPanelVal = (env.BAMBOOK_DEV_PANEL ?? '').trim();
  const devPanelOn = devPanelVal.length > 0 && !/^(0|false|no|off)$/i.test(devPanelVal);
  const filesDirOk = !configProblems.some((p) => p.level === 'fatal' && p.message.includes('MIST_FILES_DIR'));
  const mailKeyOk = !configProblems.some((p) => p.level === 'fatal' && p.message.includes('MIST_MAIL_CREDENTIAL_KEY'));

  logger.log('───────── 安全核对 ─────────');
  logger.log(`JWT_SECRET 强随机(≥32位): ${jwtOk ? '✓' : '✗ ' + jwtProblems.map((p) => p.message).join('；')}`);
  logger.log(`MIST_MAIL_CREDENTIAL_KEY: ${mailKeyOk ? '✓' : '✗ 未配或强度不足（≥32位随机串）'}`);
  logger.log(`MIST_FILES_DIR 持久目录: ${filesDirOk ? '✓' : '✗ 未配或位于发布目录/相对路径'}`);
  logger.log(`BAMBOOK_DEV_PANEL: ${devPanelOn ? '✗ 生产必须关闭/不设' : '✓ 未启'}`);
  logger.log(`邮件通道: ${emailConfigured ? '✓ 已配' : '⚠ 未配（注册/找回密码邮件不可用）'}`);

  if (highRiskIssues.length > 0) {
    logger.error(`[prod-init] ✗ 发现 ${highRiskIssues.length} 项未解高危项：`);
    for (const issue of highRiskIssues) logger.error(`  - ${issue}`);
    return {
      exitCode: 2,
      refusedDemoDb: false,
      disabledInternalCount,
      deactivatedMemberCount,
      disabledPortalCount,
      cleanedPendingCount,
      deletedCodeCount,
      ownersChecked: owners.length,
      ownersWithDefaultPassword,
      highRiskIssues,
      warnings,
    };
  }

  logger.log('[prod-init] ✓ 安全核对全部通过。');
  return {
    exitCode: 0,
    refusedDemoDb: false,
    disabledInternalCount,
    deactivatedMemberCount,
    disabledPortalCount,
    cleanedPendingCount,
    deletedCodeCount,
    ownersChecked: owners.length,
    ownersWithDefaultPassword,
    highRiskIssues,
    warnings,
  };
}

async function main() {
  // 仅在外部未预设环境变量时从 server/.env 补齐（dotenv 默认 override: false），不影响调用方显式传参。
  dotenv.config({ path: path.resolve(__dirname, '../.env') });
  const prisma = new PrismaClient();
  const apply = process.argv.includes('--apply');
  try {
    const result = await runProductionInit({ prisma, apply });
    if (result.exitCode !== 0) process.exitCode = result.exitCode;
  } finally {
    await prisma.$disconnect();
  }
}

const isDirectRun =
  typeof require !== 'undefined' && typeof module !== 'undefined'
    ? require.main === module
    : Boolean(process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('scripts', 'production-init.ts')));

if (isDirectRun) {
  main().catch((e) => {
    console.error('[prod-init] failed:', e);
    process.exit(1);
  });
}
