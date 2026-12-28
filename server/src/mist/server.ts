import { MistMailStateWorker } from './mail/stateWorker';
import { samePublicOrigin, publicOriginAllowed, publicEntryForHost, publicHostname } from '../shared/bambookPublicOrigins';
import { normalizeGuardPath } from '../auth/normalizeGuardPath';
import { createAuthRouter } from '../auth/route';
import { extractActorFromRequest } from '../auth/middleware';
import { createAccountStatusGuard } from '../auth/accountStatusGuard';
import { createAuthorizationSnapshotGuard } from '../auth/authorizationSnapshotGuard';
import { createPublicEntryHostGuard } from '../auth/publicEntryHostGuard';
import {createCurrentSessionGuard} from '../auth/currentSessionRevocation';
import { createDbVerificationStore } from '../auth/verificationDb';
import { createEmailService } from '../auth/email';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import path from 'node:path';
import zlib from 'node:zlib';
import { createMistRouter, type MistRouterRateLimits } from './route';
import type { MistAssistantDependencies } from './assistant';
import {SERVICE_KEY_HEADER} from './agentIdentities';
import {createMistLocalRuntime,mistLocalRequested,assertMistLocalMode,type MistLocalRuntime} from './local';
import {MistRepository,type MistContract} from './repository';
import {MistPrivateFiles} from './files';
import type {MailTransport} from './mail/transport';
import { MistMailService } from './mail/service';
import { MistMailCredentials } from './mail/credentials';
import { MistMailReceiver, type MailReceiverOptions } from './mail/receiverWorker';
import * as mistContract from '../shared/mistWorkspace';
import { AGENT_DELEGATION_HEADER } from './agentDelegation';
import { TASK_HEADER, TASK_CONTROL_HEADER } from './agentTasks';
import{MistPlatformTaskWorker,type PlatformTaskWorkerOptions}from'./platformTaskWorker';
import {MistAutomationWorker} from './agentAutomationWorker';
import { createMarketStore, MarketQuoteWorker } from '../ai/marketQuotes';
import{defaultAgentDelegation}from'./route';
import type{AgentDelegation}from'./agentDelegation';
import { MistVoiceService, type VoiceOptions } from './voice/service';
import { createPlatformVoiceStore } from '../ai/platformVoice';
import { logger } from '../lib/logger';
import { redactCredentials } from './redactCredentials';
import { formatSafeErrorWithUrls } from './redactLogError';
import {
  resolveTrustProxy,
  createSecurityHeadersMiddleware,
  isLoopbackOrigin,
  withHealthTimeout,
  checkDirectoryWritable,
  resolveSafeBuildId,
  DEFAULT_HEALTH_DB_TIMEOUT_MS,
} from '../healthRoute';
const GZIP_THRESHOLD_BYTES = 1024;

function acceptsGzip(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header.join(',') : (header ?? '');
  if (!raw) return false;
  for (const part of raw.split(',')) {
    const [encodingRaw, ...params] = part.trim().toLowerCase().split(';');
    const encoding = encodingRaw.trim();
    if (encoding !== 'gzip' && encoding !== 'x-gzip') continue;
    let q = 1;
    for (const param of params) {
      const [key, val] = param.trim().split('=');
      if (key?.trim() === 'q' && val !== undefined) {
        const parsed = Number(val.trim());
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (q > 0) return true;
  }
  return false;
}

function isCompressibleContentType(contentType: unknown): boolean {
  if (typeof contentType !== 'string') return false;
  const mediaType = contentType.split(';', 1)[0].trim().toLowerCase();
  if (!mediaType || mediaType === 'text/event-stream') return false;
  return (
    mediaType === 'application/json' ||
    mediaType.endsWith('+json') ||
    mediaType === 'text/plain' ||
    mediaType === 'text/html' ||
    mediaType === 'text/css' ||
    mediaType === 'text/javascript' ||
    mediaType === 'application/javascript' ||
    mediaType === 'image/svg+xml'
  );
}

/** 轻量零依赖 Gzip 压缩中间件：仅压缩 ≥1KB 的 JSON/文本响应，严格跳过 SSE 流、二进制下载、HEAD/204/304 及已编码响应。 */
export function createJsonGzipMiddleware(): express.RequestHandler {
  return (req, res, next) => {
    if (req.method === 'HEAD') {
      next();
      return;
    }
    const originalSend = res.send.bind(res);
    let bypassing = false;
    let compressing = false;
    res.send = ((body?: any) => {
      if (bypassing || res.headersSent) return originalSend(body);
      if (compressing) return res;
      const status = res.statusCode;
      if (status < 200 || status === 204 || status === 304) return originalSend(body);
      if (res.getHeader('Content-Encoding')) return originalSend(body);
      if (typeof body !== 'string' && !Buffer.isBuffer(body)) return originalSend(body);
      const contentType = res.getHeader('Content-Type');
      if (!isCompressibleContentType(contentType)) return originalSend(body);
      const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
      if (buffer.byteLength < GZIP_THRESHOLD_BYTES) return originalSend(body);
      res.vary('Accept-Encoding');
      if (!acceptsGzip(req.headers['accept-encoding'])) {
        bypassing = true;
        try { return originalSend(body); } finally { bypassing = false; }
      }
      if (typeof body === 'string' && typeof contentType === 'string' && !/;\s*charset=/i.test(contentType)) {
        res.setHeader('Content-Type', `${contentType}; charset=utf-8`);
      }
      compressing = true;
      zlib.gzip(buffer, (err, compressed) => {
        compressing = false;
        if (res.headersSent || res.writableEnded || res.destroyed) return;
        if (err || !compressed || compressed.byteLength >= buffer.byteLength) {
          bypassing = true;
          try { originalSend(body); } catch { /* 竞争写头或连接已关闭 */ } finally { bypassing = false; }
          return;
        }
        try {
          res.setHeader('Content-Encoding', 'gzip');
          res.removeHeader('Content-Length');
          res.setHeader('Content-Length', String(compressed.byteLength));
          res.end(compressed);
        } catch {
          // 防竞争写头抛出 ERR_HTTP_HEADERS_SENT 击穿 Mist 进程
        }
      });
      return res;
    }) as express.Response['send'];
    next();
  };
}

export function createMistServer(prisma?: any,options:{local?:MistLocalRuntime;host?:string;mailTransport?:MailTransport;mailResolve?:(host:string)=>Promise<string[]>;mailReceive?:Pick<MailReceiverOptions,'tickMs'|'concurrency'>&{intervalMs?:number;leaseMs?:number;timeoutMs?:number};agentTasks?:Omit<PlatformTaskWorkerOptions,'makeCredential'>;voice?:VoiceOptions;healthDbTimeoutMs?:number;build?:string;rateLimits?:MistRouterRateLimits;assistantDeps?:MistAssistantDependencies}={}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', resolveTrustProxy());
  app.use(createSecurityHeadersMiddleware());
  const host=options.host??process.env.MIST_HOST??'127.0.0.1';
  const local=options.local??(mistLocalRequested()?createMistLocalRuntime({host}):undefined);
  if(local)assertMistLocalMode(host);
  const voiceSettings = createPlatformVoiceStore(local ? { dir: path.join(local.database.directory, 'platform-ai') } : {});
  const voice = new MistVoiceService({ ...options.voice, config: options.voice?.config ?? voiceSettings.runtime }); app.locals.voice = voice;
  const mailRuntime=(repository:MistRepository)=>{
    const credentials=new MistMailCredentials(process.env.MIST_MAIL_CREDENTIAL_DIR||(local?path.join(local.database.directory,'mail-credentials'):path.resolve(__dirname,'../../private/mist-mail-credentials')));
    const mail=new MistMailService(repository,credentials,options.mailTransport,process.env,()=>new Date(),options.mailReceive,options.mailResolve);
    const stateWorker=new MistMailStateWorker(repository,mail,{tickMs:options.mailReceive?.tickMs,...(local?{localActor:local.actorForProfile}:{}),onError:code=>console.error('[mail-state]',code)});
    app.locals.mailStateWorker=stateWorker;repository.setMailStateWake(()=>stateWorker.wake());
    const mailReceiver=new MistMailReceiver(repository,mail,{...options.mailReceive,stateWorker,...(local?{localActor:local.actorForProfile}:{}),onError:code=>console.error('[mail-receiver]',code)});
    app.locals.mailReceiver=mailReceiver;
    return{mail,mailReceiver};
  };
  const agentRuntime=(repository:MistRepository,delegation:AgentDelegation)=>{const worker=new MistPlatformTaskWorker(repository,{onError:code=>console.error('[platform-agent]',code),...options.agentTasks,makeCredential:delegation.makeTaskCredential});app.locals.platformTaskWorker=worker;app.locals.mistRepository=repository;app.locals.automationWorker=new MistAutomationWorker(repository,{make:delegation.makeServiceCredential,...(local?{localActor:local.actorForProfile}:{}),onError:code=>console.error('[agent-automation]',code)});repository.setPlatformTaskRuntime(()=>worker.available,delegation.hydrateServiceActor,hint=>worker.wake(hint));};
  const marketStore=createMarketStore(process.env.BAMBOOK_MARKET_DIR?.trim()||(local?path.join(local.database.directory,'market'):undefined));
  app.locals.marketStore=marketStore;app.locals.marketWorker=new MarketQuoteWorker(marketStore,{onError:code=>console.error('[market-quotes]',code)});
  const configured = new Set((local?'':process.env.MIST_CORS_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean));
  const corsMiddleware = cors((req, done) => {
    const requestHost = String(req.headers.host ?? '');
    const isProduction = process.env.NODE_ENV === 'production';
    done(null, {
      credentials: true,
      origin(origin, callback) {
        if (!publicOriginAllowed(requestHost, origin)) { callback(null, false); return; }
        if (!origin) { callback(null, true); return; }
        if (isProduction && isLoopbackOrigin(origin)) { callback(null, false); return; }
        if ((!isProduction && isLoopbackOrigin(origin)) || configured.has(origin) || samePublicOrigin(requestHost, origin)) callback(null, true);
        else callback(null, false);
      },
    });
  });
  // Cloudflare Tunnel / 反向代理前缀兼容：最先剥离 /bambook/api 前缀（同 index.ts），保持后续预检、CORS 与 /api/* 路由契约统一。
  app.use((req, _res, next) => {
    if (req.url === '/bambook/api' || req.url.startsWith('/bambook/api/') || req.url.startsWith('/bambook/api?')) {
      req.url = req.url.slice('/bambook'.length);
    }
    next();
  });
  // 在 express.json({ limit: '4mb' }) 之前完成不依赖 actor 的 Host / Origin 预检，避免无效或跨入口请求先行缓冲解析大请求体。
  app.use((req, res, next) => {
    const requestHost = String(req.headers.host ?? '');
    if (requestHost && !publicHostname(requestHost)) {
      res.status(400).set('Cache-Control', 'no-store').json({ ok: false, error: { code: 'INVALID_HOST', message: '请求主机头无效' } });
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
      if (normPath !== '/api/health' && normPath !== '/api/mist/session' && normPath !== '/api/auth/logout') {
        if (entry === 'company' && /^\/api\/platform(?:\/|$)/.test(normPath)) {
          res.status(403).set('Cache-Control', 'no-store').json({ ok: false, error: 'PLATFORM_ENTRY_ONLY', message: '请从平台管理入口操作。' });
          return;
        }
        if (entry === 'platform') {
          const hasAgentHeader = [AGENT_DELEGATION_HEADER, SERVICE_KEY_HEADER, TASK_HEADER, TASK_CONTROL_HEADER].some(h => req.headers[h] !== undefined);
          if (/^\/api\/mist(?:\/|$)/.test(normPath)) {
            const isPlatformModelPath = (req.path === '/api/mist/ai/platform-model' || req.path.startsWith('/api/mist/ai/platform-model/')) && /^\/api\/mist\/ai\/platform-model(?:\/|$)/.test(normPath);
            if (!isPlatformModelPath || hasAgentHeader) {
              res.status(403).set('Cache-Control', 'no-store').json({ ok: false, error: 'COMPANY_ENTRY_ONLY', message: '请从公司入口操作。' });
              return;
            }
          } else if (/^\/api\/auth\/register(?:\/|$)/.test(normPath)) {
            res.status(403).set('Cache-Control', 'no-store').json({ ok: false, error: 'COMPANY_ENTRY_ONLY', message: '请从公司入口注册。' });
            return;
          }
        }
      }
    }
    next();
  });
  app.use(corsMiddleware);
  app.use(express.json({ limit: '4mb' })); app.use(cookieParser());
  app.use(createJsonGzipMiddleware());
  const filesRoot = local ? path.join(local.database.directory, 'files') : (process.env.MIST_FILES_DIR || path.resolve(__dirname, '../../private/mist-files'));
  const buildId = options.build ?? resolveSafeBuildId();
  const healthDbTimeoutMs = options.healthDbTimeoutMs ?? DEFAULT_HEALTH_DB_TIMEOUT_MS;
  app.get('/api/health', async (_req, res) => {
    try {
      const filesWritable = await checkDirectoryWritable(filesRoot);
      if (!filesWritable) {
        console.error('[mist-health] files directory is not writable');
      }
      if (local) {
        let storageOk = false;
        try {
          await withHealthTimeout((async () => { await local.ready; await local.database.health(); })(), healthDbTimeoutMs, 'mist local storage check');
          storageOk = true;
        } catch (error) {
          console.error('[mist-health] storage check failed', formatSafeErrorWithUrls(error));
        }
        const ok = storageOk && filesWritable;
        res.status(ok ? 200 : 503).json({
          status: ok ? 'ok' : 'error',
          service: 'mist-workspace',
          mode: 'local',
          build: buildId,
          storage: storageOk ? 'local-file' : 'unavailable',
          filesStorage: filesWritable ? 'ok' : 'unavailable',
        });
        return;
      }
      let dbOk = false;
      try {
        await withHealthTimeout(prisma.$queryRawUnsafe('SELECT 1'), healthDbTimeoutMs, 'mist database check');
        dbOk = true;
      } catch (error) {
        console.error('[mist-health] storage check failed', formatSafeErrorWithUrls(error));
      }
      const ok = dbOk && filesWritable;
      res.status(ok ? 200 : 503).json({
        status: ok ? 'ok' : 'error',
        service: 'mist-workspace',
        build: buildId,
        database: dbOk ? 'ok' : 'unavailable',
        filesStorage: filesWritable ? 'ok' : 'unavailable',
      });
    } catch (error) {
      console.error('[mist-health] unexpected health check error', formatSafeErrorWithUrls(error));
      if (!res.headersSent) {
        res.status(503).json({
          status: 'error',
          service: 'mist-workspace',
          build: buildId,
          database: 'unavailable',
          filesStorage: 'unavailable',
        });
      }
    }
  });
  if(local){
    app.locals.mistLocal=local;
    // 本地会话入口在 Mist router 之前；同样不能把委托头当本人登录 / 切换身份。
    app.all('/api/mist/session',(req,res,next)=>{
      if(req.headers[AGENT_DELEGATION_HEADER]===undefined&&req.headers[SERVICE_KEY_HEADER]===undefined&&req.headers[TASK_HEADER]===undefined&&req.headers[TASK_CONTROL_HEADER]===undefined){next();return;}
      res.status(403).set('Cache-Control','private, no-store').json({ok:false,error:{code:'AGENT_FORBIDDEN',message:'工作助手委托不能操作本人登录会话'}});
    });
    app.get('/api/mist/session',local.sessionGet);app.post('/api/mist/session',local.sessionPost);
    const repository=new MistRepository(local.database,mistContract as MistContract,new MistPrivateFiles(path.join(local.database.directory,'files')),local.authorize,undefined,undefined,undefined,(db,userId,password)=>local.verifyPassword(db,userId,password));
    agentRuntime(repository,local.agentDelegation);
    app.use('/api/mist',createMistRouter({repository,marketStore,voice,voiceSettings,...mailRuntime(repository),authenticate:local.authenticate,delegation:local.agentDelegation,delegationGuard:local.requestGuard,rateLimits:options.rateLimits,assistantDeps:options.assistantDeps}));
  }else{
    if(!prisma)throw new Error('Mist server requires an explicit database outside local mode');
    app.use('/api',createCurrentSessionGuard(prisma));
    // 独立 Mist 进程（8082）不承载 8081 的 auth/admin 写入口，关闭进程内 30s 状态缓存以杜绝双进程改密/复启/停用竞态。
    app.use('/api',createAccountStatusGuard(prisma, { cacheTtlMs: 0 }));
    // /api/mist/* 跨入口隔离已由上方的 pre-JSON 守卫（含放行 /api/mist/ai/platform-model*）与 mist/route.ts 认证后的 createPublicEntryHostGuard('mist') 完整承担；
    // 此处对 /api/auth/* 等非 Mist 路由对齐 8081：先按已验签 JWT 拦截明显跨入口请求，再经 authorizationSnapshotGuard 查库刷新实时身份并绑定 runWithCompanyContext，最后以最新 DB actor 复核入口。
    const authSnapshotGuard = createAuthorizationSnapshotGuard({ prisma });
    const authEntryGuard = createPublicEntryHostGuard('main');
    app.use('/api', (req, res, next) => {
      if (/^\/mist(?:\/|$)/.test(normalizeGuardPath(req.path))) {
        next();
        return;
      }
      if (!(req as any).actor) {
        const verified = extractActorFromRequest(req);
        if (verified) (req as any).actor = verified;
      }
      authEntryGuard(req, res, (entryErr?: unknown) => {
        if (entryErr) { next(entryErr); return; }
        void authSnapshotGuard(req, res, (snapErr?: unknown) => {
          if (snapErr) { next(snapErr); return; }
          authEntryGuard(req, res, next);
        });
      });
    });
    const requireEmailVerification = process.env.AUTH_REQUIRE_EMAIL_VERIFY ? !/^(0|false|no)$/i.test(process.env.AUTH_REQUIRE_EMAIL_VERIFY.trim()) : true;
    app.use('/api/auth', createAuthRouter({ prisma, email: createEmailService(), verification: createDbVerificationStore({ prisma }), requireEmailVerification }));
    // The local-identity session exists only in local mode. Clients that send X-Mist-Session-Probe: 2 get an explicit
    // non-error answer, so the web app shows account sign-in without a console 404. Older clients (cached pages,
    // desktop builds) read any 200 as a local session, so without the header they keep the legacy 404.
    app.get('/api/mist/session', (req, res, next) => { if (req.get('X-Mist-Session-Probe') !== '2') { next(); return; } res.set('Cache-Control', 'private, no-store').json({ ok: true, mode: 'remote' }); });
    app.all('/api/mist/session', (_req, res) => { res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Local workspace session is not available on this server' } }); });
    const repository=new MistRepository(prisma,mistContract as MistContract,new MistPrivateFiles(filesRoot));
    agentRuntime(repository,defaultAgentDelegation());
    app.use('/api/mist', createMistRouter({ prisma,repository,marketStore,voice,voiceSettings,...mailRuntime(repository),contract:mistContract as MistContract,filesRoot,rateLimits:options.rateLimits,assistantDeps:options.assistantDeps }));
  }
  app.use((error: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    if (error?.type === 'entity.too.large') {
      return res.status(413).json({ ok: false, error: { code: 'BODY_TOO_LARGE', message: '请求超过大小限制' } });
    }
    const isClientParseError =
      error?.type === 'entity.parse.failed' ||
      (error instanceof SyntaxError && (error as any)?.status === 400) ||
      (typeof error?.status === 'number' && error.status >= 400 && error.status < 500 && error?.expose === true);
    if (isClientParseError) {
      return res.status(Number(error?.status) || 400).json({ ok: false, error: { code: 'INVALID_REQUEST', message: '请求格式无效' } });
    }
    const safePath = redactCredentials(String(req.originalUrl ?? req.url ?? '').split(/[?#]/, 1)[0]);
    logger.error('[mist-server] unhandled route error', {
      component: 'MIST_SERVER',
      method: req.method,
      path: safePath,
      code: typeof error?.code === 'string' || typeof error?.code === 'number' ? error.code : undefined,
      errorMessage: redactCredentials(error instanceof Error ? error.message : String(error)),
    });
    return res.status(500).json({ ok: false, error: { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' } });
  });
  return app;
}
