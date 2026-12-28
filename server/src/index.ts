import { createPublicEntryHostGuard } from './auth/publicEntryHostGuard';
import { normalizeGuardPath } from './auth/normalizeGuardPath';
import { samePublicOrigin, publicOriginAllowed, publicEntryForHost, publicHostname } from './shared/bambookPublicOrigins';
import { tenantSurfaceGuard } from './auth/tenantSurfaceGuard';
import { liveApiSurface } from './http/liveApiSurface';
// Load env BEFORE Prisma is initialized.
// Local dev overrides come from .env.local (gitignored); .env is the fallback (e.g. cloud creds).
import dotenv from 'dotenv';
import path from 'path';
const SERVER_ROOT = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(SERVER_ROOT, '.env.local'), override: true });
dotenv.config({ path: path.join(SERVER_ROOT, '.env') });
import {
  createHealthHandler,
  resolveTrustProxy,
  createSecurityHeadersMiddleware,
  createGracefulShutdown,
  isLoopbackOrigin,
  resolveSafeBuildId,
} from './healthRoute';
import { redactCredentials } from './mist/redactCredentials';
import { assertBusinessClockConfiguration } from './shared/businessClock';

import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { PrismaClient, Prisma } from '@prisma/client';
import { createAccountStatusGuard } from './auth/accountStatusGuard';
import {createCurrentSessionGuard} from './auth/currentSessionRevocation';
import { createAuthorizationSnapshotGuard } from './auth/authorizationSnapshotGuard';
import { createSupplierApprovalAuthorityRouter } from './procurement/supplierApprovalAuthorityRoute';
import { logger } from './lib/logger';
import { loadAgentApiKeyActors, setDefaultAgentApiKeyActors } from './auth/agentPrincipal';
import { attachPrismaSlowQueryLogger, createRequestTimingMiddleware } from './lib/requestTiming';
import { globalErrorHandler, registerUnhandledRejectionGuard } from './lib/asyncHandler';
import { prewarmMeloTts, getMeloPrewarmStatus } from './ai/tts';
import { ensureDefaultAgentTools } from './agent/tools';
import { createAuthRouter } from './auth/route';
import { createDevPanelRouter } from './devPanel/route';
import { DEV_COMPANIES } from './devPanel/companies';
import { dbUrlFor, getActiveDb, isDualMode } from './devPanel/activeDb';
import { createAdminRouter } from './admin/route';
import { createPlatformRouter } from './platform/route';
import { createHRRouter } from './hr/route';
import { TokenPayload } from './auth/service';
import { partitionApiKeys, redactKey } from './auth/apiKeySafety';
import { createEmailService } from './auth/email';
import { createVerificationStore } from './auth/verification';
import { createDbVerificationStore } from './auth/verificationDb';
import { describeRuntimeDataSource } from './dataSource';
// ★★ 删实体时统一清引用（修 2026-09-18 发现的根因：`server/src` 里引用表只 upsert 不 delete ✗）
import { installEntityRefPurge } from './entities/entityRefPurgeMiddleware';
import { installAuditCompanyStamp } from './audit/auditCompanyStamp';

// Prisma (Bambook 数据) — 开启 query 事件以支撑慢查询日志（Phase 1 · 任务 1.2）
// DEV 双库模式：启动期即建立两个演示库的连接池，用 Proxy 把每次 prisma.xxx 调用
// 动态委托给「当前激活库」的客户端，实现切库零重启（翻转 activeDb 指针即可）。
// 非双库模式（生产 / 未开 BAMBOOK_DEV_PANEL）维持原单例行为，零改动。
assertBusinessClockConfiguration();
let prisma: PrismaClient;
const prismaClientsToDisconnect: PrismaClient[] = [];
if (isDualMode()) {
  const baseUrl = process.env.DATABASE_URL || '';
  const clients = new Map<string, PrismaClient>();
  for (const c of DEV_COMPANIES) {
    const url = dbUrlFor(c.dbName, baseUrl);
    const client = new PrismaClient({ datasources: { db: { url } }, log: [{ emit: 'event', level: 'query' }] });
    // ★★ 每个库客户端都装「删实体清引用」中间件（2026-09-18 · 根因修复 ✓）
    installEntityRefPurge(client as unknown as Parameters<typeof installEntityRefPurge>[0]);
    installAuditCompanyStamp(client as any);
    clients.set(c.dbName, client);
    prismaClientsToDisconnect.push(client);
  }
  const dualFallback = clients.get(getActiveDb()) ?? clients.values().next().value!;
  prisma = new Proxy(dualFallback, {
    get(_target, prop) {
      const client = clients.get(getActiveDb()) ?? dualFallback;
      // 动态委托到当前激活库客户端（@ts-ignore：属性在运行期才解析到具体子对象）
      return (client as any)[prop];
    },
  }) as unknown as PrismaClient;
} else {
  prisma = new PrismaClient({
    log: [{ emit: 'event', level: 'query' }],
  });
  prismaClientsToDisconnect.push(prisma);
  // ★★ 装「删实体清引用」中间件（2026-09-18 · 根因修复 ✓）
  installEntityRefPurge(prisma as unknown as Parameters<typeof installEntityRefPurge>[0]);
  // 审计日志按请求公司上下文补 companyId（公司后台只看本公司审计）。
  installAuditCompanyStamp(prisma as any);
}
attachPrismaSlowQueryLogger(prisma as unknown as Parameters<typeof attachPrismaSlowQueryLogger>[0]);
const runtimeDataSource = describeRuntimeDataSource();
if (runtimeDataSource.warning) {
    logger.warn(`[data-source] ${runtimeDataSource.warning}`);
}
logger.info(`[data-source] kind=${runtimeDataSource.kind} host=${runtimeDataSource.host} database=${runtimeDataSource.name} businessTruth=${runtimeDataSource.isBusinessTruth}`);
// /api/admin 的工具权限页读取 AgentTool 与系统角色，启动时幂等补齐默认项。
ensureDefaultAgentTools(prisma).catch(error => {
    logger.error('[agent-tools] failed to ensure default tools', { error: error?.message || String(error) });
});
// 主 API 只保留 auth / admin / platform / hr / dev 与供应商审批名单（见 http/liveApiSurface.ts）。
// 旧业务路由、通知事件绑定、业务联动、工作流、PDML 同步、AI 运行时与旧定时任务已于 2026-11-06 删除；
// HR 发布的业务事件只在进程内分发，不再落 AgentJob。Mist 的工作器由 src/mist/standalone.ts 启动。

// ── API Key 卫生自检（完整论证见 auth/apiKeySafety.ts 顶部）────────────────
// VITE_ 前缀变量按 Vite 契约会内联进客户端产物，因此**不再**作为服务端密钥来源。
// 另做一次交叉自检：若某个待接受的密钥同时出现在任意 VITE_* 变量中，说明它已经
// （或即将）被打进前端产物 → 剔除并告警（fail-closed）。
// 这里选择「剔除密钥」而非「进程退出」：一把配错的 key 不该拖垮整个服务，
// 员工 JWT 登录不受影响，仅 API-Key 通道对该 key 立即失效。
const SDK_KEY_PARTITION = partitionApiKeys([
    process.env.BAMBOOK_SDK_KEY,
    process.env.BAMBOOK_API_KEY,
]);
if (SDK_KEY_PARTITION.rejected.length > 0) {
    logger.error(
        `[SECURITY] 已拒绝 ${SDK_KEY_PARTITION.rejected.length} 个「同时出现在 VITE_* 变量中」的 API Key`
        + `（VITE_ 变量会被 Vite 内联进前端产物，等同于公开）：`
        + SDK_KEY_PARTITION.rejected.map(redactKey).join('、')
        + `。请将 BAMBOOK_SDK_KEY / BAMBOOK_API_KEY 轮换为未出现在任何 VITE_ 变量中的新值；`
        + `员工 JWT 登录不受影响，仅 API-Key 通道对该 key 失效。`,
    );
}

const SDK_CONFIG = {
    apiKeys: new Set(SDK_KEY_PARTITION.accepted),
    requireAuth: process.env.BAMBOOK_REQUIRE_AUTH === 'true' || process.env.NODE_ENV === 'production',
};

/**
 * §10.4.1（2026-09-12 定案）：**把 AI 当员工看**——AI 与员工只是入口不同（UI vs MCP/API），
 * 权限一律取决于它自己的账号与身份。因此 API Key 必须绑定到真实 UserAccount，
 * 角色/权限/部门全部从 DB 该账号读取（见 auth/agentPrincipal.ts），不再由环境变量写死。
 *
 * 配置（二选一，均未配 = 不启用 Agent 主体，API-Key 请求 403 AGENT_PRINCIPAL_REQUIRED）：
 * - BAMBOOK_AGENT_API_KEY_MAP="key1=userId1,key2=userId2"  多主体（多个 AI 各自身份）
 * - BAMBOOK_AGENT_API_KEY_ACTOR_ID=userId                  单主体（全部 SDK key 共用）
 *
 * 容器在启动后异步填充（守卫按请求时查表，持有同一 Map 引用即可，无需重启）。
 */
const AGENT_API_KEY_ACTORS: Map<string, TokenPayload> = new Map();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', resolveTrustProxy());
const PORT = process.env.PORT || 8081;

// 进程级 unhandledRejection 兜底（Express 4 async 错误三件套之一）：
// Express 4 不捕获 async handler 的 rejection，任何未包装的 async 路由 reject
// 都会打崩进程（Node 15+ 默认 throw）。此处只记日志不退出——路由层应优先经
// asyncHandler → globalErrorHandler 管道处理，走到这里的是漏网调用点。
const disposeUnhandledRejectionGuard = registerUnhandledRejectionGuard();

// Middlewares
app.use(createSecurityHeadersMiddleware());
// 最先归一化隧道前缀（在 Host 预检 / liveApiSurface / CORS / express.json 之前）。
app.use((req, _res, next) => {
    if (req.url === '/bambook/api' || req.url.startsWith('/bambook/api/') || req.url.startsWith('/bambook/api?')) {
        req.url = req.url.slice('/bambook'.length);
    }
    next();
});
// 在 express.json 之前完成不依赖 actor 的 Host / Origin 预检，避免无效主机头或跨入口请求先行缓冲大请求体。
app.use((req, res, next) => {
    const requestHost = String(req.headers.host ?? '');
    if (requestHost && !publicHostname(requestHost)) {
        res.status(400).set('Cache-Control', 'no-store').json({ ok: false, error: 'INVALID_HOST', message: '请求主机头无效。' });
        return;
    }
    const entry = publicEntryForHost(requestHost);
    if (entry) {
        const hasOrigin = typeof req.headers.origin === 'string' && req.headers.origin.length > 0;
        const methodUpper = req.method.toUpperCase();
        const stateChanging = methodUpper !== 'GET' && methodUpper !== 'HEAD' && methodUpper !== 'OPTIONS';
        const refererOrigin = !hasOrigin && stateChanging && typeof req.headers.referer === 'string' && req.headers.referer.length > 0
            ? (() => { try { return new URL(req.headers.referer).origin; } catch { return 'null'; } })()
            : undefined;
        if (!publicOriginAllowed(requestHost, req.headers.origin) || (refererOrigin !== undefined && !publicOriginAllowed(requestHost, refererOrigin))) {
            res.status(403).set('Cache-Control', 'no-store').json({ ok: false, error: 'PUBLIC_ORIGIN_DENIED', message: '请从当前入口操作。' });
            return;
        }
        const normPath = normalizeGuardPath(req.path);
        if (normPath !== '/api/health' && normPath !== '/api/auth/logout') {
            if (entry === 'company' && /^\/api\/platform(?:\/|$)/.test(normPath)) {
                res.status(403).set('Cache-Control', 'no-store').json({ ok: false, error: 'PLATFORM_ENTRY_ONLY', message: '请从平台管理入口操作。' });
                return;
            }
            if (entry === 'platform') {
                // /api/admin/* 与 /api/hr/* 需放行至鉴权后的 createPublicEntryHostGuard，按 actor.platformCompany 精确放行并拒绝普通公司令牌。
                if (/^\/api\/(?:v1|dev)(?:\/|$)/.test(normPath)) {
                    res.status(403).set('Cache-Control', 'no-store').json({ ok: false, error: 'COMPANY_ENTRY_ONLY', message: '请从公司入口操作。' });
                    return;
                }
                if (/^\/api\/auth\/register(?:\/|$)/.test(normPath)) {
                    res.status(403).set('Cache-Control', 'no-store').json({ ok: false, error: 'COMPANY_ENTRY_ONLY', message: '请从公司入口注册。' });
                    return;
                }
            }
        }
    }
    next();
});
// 主 API 只保留在用路径，其余旧接口在 CORS、JSON 解析与查库之前直接 404（见 http/liveApiSurface.ts）。
app.use('/api', liveApiSurface);
// CORS 显式白名单（P2 / P0-5 安全收紧）：
// - 生产环境（NODE_ENV === 'production'）严禁 localhost / 127.0.0.1 跨域携带凭证；
// - 非生产环境允许本地开发前端源，避免影响本地调试；
// - 无 Origin 的请求（curl / Electron 原生 fetch / 同源隧道）放行。
const EXTRA_CORS_ORIGINS = (process.env.BAMBOOK_CORS_ORIGINS || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
const PROD_ALLOWED_ORIGINS = new Set<string>([
    'https://bambook.sylway.cloud', // 正式生产 SaaS 公司端
    'https://bambook-dev.sylway.cloud', // 内部发布校验兼容入口
    ...EXTRA_CORS_ORIGINS,
]);
const DEV_LOCAL_ORIGINS = new Set<string>([
    'http://localhost:3000', // 本地 dev 前端（vite）
    'http://127.0.0.1:3000',
    'http://localhost:3001', // Mist 本地 dev 端口
    'http://localhost:4173', // vite preview
    'http://localhost:3005', // 客户门户 dev（customer-portal）
    'http://localhost:8081', // dev 后端自身
]);
const corsWithCredentials: express.RequestHandler = (req, res, next) => cors({
    origin(origin, cb) {
        const host = String(req.headers.host ?? '');
        const isProduction = process.env.NODE_ENV === 'production';
        if (!publicOriginAllowed(host, origin)) return cb(null, false);
        if (!origin) return cb(null, true);
        if (isProduction && isLoopbackOrigin(origin)) return cb(null, false);
        const allowed =
            PROD_ALLOWED_ORIGINS.has(origin)
            || (!isProduction && DEV_LOCAL_ORIGINS.has(origin))
            || samePublicOrigin(host, origin);
        cb(null, allowed);
    },
    credentials: true,
})(req, res, next);
app.use(corsWithCredentials);
app.use(express.json({ limit: '4mb' }));
app.use(cookieParser());
app.use('/api', createCurrentSessionGuard(prisma));
// REQ2-13（DR-056-③）：停用账号即时失效——置于 liveApiSurface 与会话撤销校验之后，避免 404 或已撤销令牌多查库
//（30s TTL 缓存；停用/交接路径调用 invalidateAccountStatusCache 同进程即时失效）
app.use('/api', createAccountStatusGuard(prisma));
app.use('/api', createAuthorizationSnapshotGuard({ prisma, apiKeys: SDK_CONFIG.apiKeys, apiKeyActors: AGENT_API_KEY_ACTORS }));
app.use('/api', createPublicEntryHostGuard());
app.use('/api', tenantSurfaceGuard);
// 请求耗时日志：5xx→error / 慢请求→warn / 其余→debug（Phase 1 · 任务 1.2）
app.use(createRequestTimingMiddleware());

// Serialization helper for BigInt
// @ts-ignore
BigInt.prototype.toJSON = function () {
    return Number(this);
};

// Serialization helper for Prisma.Decimal — ensures JSON output is number, not string
// @ts-ignore
if (Prisma.Decimal.prototype.toJSON === undefined || Prisma.Decimal.prototype.toJSON.name !== 'decimalToNumberJSON') {
    const _origToJSON = Prisma.Decimal.prototype.toJSON;
    // @ts-ignore
    Prisma.Decimal.prototype.toJSON = function decimalToNumberJSON() {
        return Number(this);
    };
}

// Health Check
const BUILD_SHA = resolveSafeBuildId();

// 公开健康检查：响应只含状态字段，错误原文只写服务端日志（见 healthRoute.ts）。
app.get('/api/health', createHealthHandler({ prisma, build: BUILD_SHA, authRequired: SDK_CONFIG.requireAuth, tts: getMeloPrewarmStatus }));

const emailService = createEmailService();
// B5-1：验证码持久化——落库版（重启不丢/多实例可用）；测试环境（无 DB 依赖的用例）回退内存版
const verificationStore = process.env.NODE_ENV === 'test'
  ? createVerificationStore()
  : createDbVerificationStore({ prisma });
const requireEmailVerification = process.env.AUTH_REQUIRE_EMAIL_VERIFY
  ? !/^(0|false|no)$/i.test(process.env.AUTH_REQUIRE_EMAIL_VERIFY.trim())
  : true;
logger.info(`[auth] email transport: ${emailService.describe()}; verification ${requireEmailVerification ? 'required' : 'optional'}`);

app.use('/api/auth', createAuthRouter({
  prisma,
  email: emailService,
  verification: verificationStore,
  requireEmailVerification,
}));

// 开发调试面板（公司切换 / 账号一键登录 / 环境信息）。仅当 BAMBOOK_DEV_PANEL=1 且非 production 时生效，否则路由返回 404。
app.use('/api/dev', createDevPanelRouter({ prisma }));

app.use('/api/admin', createAdminRouter({ prisma, email: emailService,
    requireAuth: SDK_CONFIG.requireAuth, apiKeys: SDK_CONFIG.apiKeys }));
// 平台后台：跨公司运营入口，仅 platformRole='platform_admin' 可访问。
app.use('/api/platform', createPlatformRouter({ prisma }));

app.use('/api/hr', createHRRouter({ prisma, requireAuth: SDK_CONFIG.requireAuth, apiKeys: SDK_CONFIG.apiKeys }));

// 公司「审批资格」页使用的供应商承诺审批名单（旧 /api/v1/procurement 其余接口已删除）。
app.use('/api/v1/procurement/contracts/approval-authority', createSupplierApprovalAuthorityRouter({
    prisma, requireAuth: SDK_CONFIG.requireAuth, apiKeys: SDK_CONFIG.apiKeys,
}));

// ── 全局 4 参错误中间件（Express 4 async 错误三件套之二）────────────
// 挂在全部路由之后：asyncHandler 包装的路由 reject → next(err)
// 统一在此落日志并映射响应（body-parser 4xx 透传 / P2025 404 / 其余 500 不外泄细节）。
// 注意必须在 listen 之前注册，且任何后续新增路由都要插在本中间件之前。
app.use(globalErrorHandler);

// ── Agent 服务主体装载（§10.4.1：AI = 员工账号）────────────────────
// 先解析完主体再开端口，避免启动瞬间 API-Key 请求被误判为未绑定主体。
loadAgentApiKeyActors(prisma, SDK_CONFIG.apiKeys)
    .then((actors) => {
        for (const [key, actor] of actors) AGENT_API_KEY_ACTORS.set(key, actor as any);
        // 同时注入进程级默认：25+ 个模块路由不接 apiKeyActors 入参，统一从这里取主体
        setDefaultAgentApiKeyActors(actors);
        if (actors.size > 0) {
            logger.info(`[agentPrincipal] 已装载 ${actors.size} 个 Agent 主体（API Key → 员工账号）`);
        } else {
            logger.warn('[agentPrincipal] 未配置 Agent 主体（BAMBOOK_AGENT_API_KEY_MAP / ACTOR_ID），API-Key 调用将被 403');
        }
    })
    .catch((error) => {
        logger.warn(`[agentPrincipal] 装载失败：${error?.message || error}（API-Key 调用将被 403）`);
    })
    .finally(() => {
        // BAMBOOK_HOST 显式指定监听地址（开发服务器只监听回环，由 nginx/隧道转入）；未设置时行为不变。
        const listenHost = process.env.BAMBOOK_HOST?.trim() || (process.env.BAMBOOK_ACCEPTANCE_SANDBOX ? '127.0.0.1' : undefined);
        const server = app.listen({ port: Number(PORT), ...(listenHost ? { host: listenHost } : {}) }, () => {
            logger.info(`Sovereign Neural Core Online on port ${PORT}`);
            logger.info('Database Connection: Postgres via Prisma');
            logger.info(`SDK API: ${SDK_CONFIG.requireAuth ? 'Protected (API Key Required)' : 'Open (Local Access)'}`);
            if (process.env.BAMBOOK_MELO_PREWARM_ON_START === 'true') {
                prewarmMeloTts()
                    .then(result => {
                        if (!result.skipped) {
                            logger.info(`[tts] Melo prewarmed in ${result.elapsedMs}ms`);
                        }
                    })
                    .catch(error => {
                        logger.warn(`[tts] Melo prewarm failed: ${error?.message || error}`);
                    });
            }
        });
        server.on('error', (error: unknown) => {
            logger.error('[main-api] http server error', {
                error: redactCredentials(error instanceof Error ? error.message : String(error)),
            });
            process.exit(1);
        });
        // Node 默认 keepAliveTimeout=5s 低于反代常见空闲超时；按要求保持 keepAliveTimeout < headersTimeout。
        // requestTimeout 仅约束接收请求头+请求体的时长（不截断 SSE 响应流），留足大文件上传余量。
        server.keepAliveTimeout = 61_000;
        server.headersTimeout = 65_000;
        server.requestTimeout = 300_000;
        const onUncaughtException = (error: unknown) => {
            logger.error('[main-api] uncaughtException (exiting)', {
                error: redactCredentials(error instanceof Error ? error.message : String(error)),
                stack: error instanceof Error && error.stack ? redactCredentials(error.stack) : undefined,
            });
            process.exit(1);
        };
        process.on('uncaughtException', onUncaughtException);
        const shutdown = createGracefulShutdown({
            label: 'main-api',
            server,
            disconnect: () => Promise.allSettled(prismaClientsToDisconnect.map((client) => client.$disconnect())),
            onAfterShutdown: () => {
                process.off('uncaughtException', onUncaughtException);
                disposeUnhandledRejectionGuard();
            },
            log: (msg) => logger.info(msg),
            logError: (msg) => logger.error(msg),
        });
        process.once('SIGINT', () => shutdown('SIGINT'));
        process.once('SIGTERM', () => shutdown('SIGTERM'));
    });
