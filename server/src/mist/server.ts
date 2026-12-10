import { MistMailStateWorker } from './mail/stateWorker';
import { samePublicOrigin, publicOriginAllowed } from '../shared/bambookPublicOrigins';
import { createAuthRouter } from '../auth/route';
import {createCurrentSessionGuard} from '../auth/currentSessionRevocation';
import { createDbVerificationStore } from '../auth/verificationDb';
import { createEmailService } from '../auth/email';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import path from 'node:path';
import { createMistRouter } from './route';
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
import {
  resolveTrustProxy,
  createSecurityHeadersMiddleware,
  isLoopbackOrigin,
  withHealthTimeout,
  checkDirectoryWritable,
  resolveSafeBuildId,
  DEFAULT_HEALTH_DB_TIMEOUT_MS,
} from '../healthRoute';
export function createMistServer(prisma?: any,options:{local?:MistLocalRuntime;host?:string;mailTransport?:MailTransport;mailResolve?:(host:string)=>Promise<string[]>;mailReceive?:Pick<MailReceiverOptions,'tickMs'|'concurrency'>&{intervalMs?:number;leaseMs?:number;timeoutMs?:number};agentTasks?:Omit<PlatformTaskWorkerOptions,'makeCredential'>;voice?:VoiceOptions;healthDbTimeoutMs?:number;build?:string}={}) {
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
  const agentRuntime=(repository:MistRepository,delegation:AgentDelegation)=>{const worker=new MistPlatformTaskWorker(repository,{onError:code=>console.error('[platform-agent]',code),...options.agentTasks,makeCredential:delegation.makeTaskCredential});app.locals.platformTaskWorker=worker;app.locals.mistRepository=repository;app.locals.automationWorker=new MistAutomationWorker(repository,{make:delegation.makeServiceCredential,...(local?{localActor:local.actorForProfile}:{}),onError:code=>console.error('[agent-automation]',code)});repository.setPlatformTaskRuntime(()=>worker.available,delegation.hydrateServiceActor,()=>worker.wake());};
  const marketStore=createMarketStore(process.env.BAMBOOK_MARKET_DIR?.trim()||(local?path.join(local.database.directory,'market'):undefined));
  app.locals.marketStore=marketStore;app.locals.marketWorker=new MarketQuoteWorker(marketStore,{onError:code=>console.error('[market-quotes]',code)});
  const configured = new Set((local?'':process.env.MIST_CORS_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean));
  app.use((req, res, next) => cors({ credentials: true, origin(origin, callback) {
    const requestHost = String(req.headers.host ?? '');
    const isProduction = process.env.NODE_ENV === 'production';
    if (!publicOriginAllowed(requestHost, origin)) { callback(null, false); return; }
    if (!origin) { callback(null, true); return; }
    if (isProduction && isLoopbackOrigin(origin)) { callback(null, false); return; }
    if ((!isProduction && isLoopbackOrigin(origin)) || configured.has(origin) || samePublicOrigin(requestHost, origin)) callback(null, true);
    else callback(null, false);
  } })(req, res, next));
  app.use(express.json({ limit: '4mb' })); app.use(cookieParser());
  // Cloudflare Tunnel / 反向代理前缀兼容：剥离 /bambook 前缀（同 index.ts:201-206），保持 /api/* 路由契约统一。
  app.use((req, _res, next) => {
    if (req.url === '/bambook/api' || req.url.startsWith('/bambook/api/')) {
      req.url = req.url.slice('/bambook'.length);
    }
    next();
  });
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
          console.error('[mist-health] storage check failed', error instanceof Error ? error.message : error);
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
        console.error('[mist-health] storage check failed', error instanceof Error ? error.message : error);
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
      console.error('[mist-health] unexpected health check error', error instanceof Error ? error.message : error);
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
    app.use('/api/mist',createMistRouter({repository,marketStore,voice,voiceSettings,...mailRuntime(repository),authenticate:local.authenticate,delegation:local.agentDelegation,delegationGuard:local.requestGuard}));
  }else{
    if(!prisma)throw new Error('Mist server requires an explicit database outside local mode');
    app.use('/api',createCurrentSessionGuard(prisma));
    const requireEmailVerification = process.env.AUTH_REQUIRE_EMAIL_VERIFY ? !/^(0|false|no)$/i.test(process.env.AUTH_REQUIRE_EMAIL_VERIFY.trim()) : true;
    app.use('/api/auth', createAuthRouter({ prisma, email: createEmailService(), verification: createDbVerificationStore({ prisma }), requireEmailVerification }));
    // The local-identity session exists only in local mode. Clients that send X-Mist-Session-Probe: 2 get an explicit
    // non-error answer, so the web app shows account sign-in without a console 404. Older clients (cached pages,
    // desktop builds) read any 200 as a local session, so without the header they keep the legacy 404.
    app.get('/api/mist/session', (req, res, next) => { if (req.get('X-Mist-Session-Probe') !== '2') { next(); return; } res.set('Cache-Control', 'private, no-store').json({ ok: true, mode: 'remote' }); });
    app.all('/api/mist/session', (_req, res) => { res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Local workspace session is not available on this server' } }); });
    const repository=new MistRepository(prisma,mistContract as MistContract,new MistPrivateFiles(filesRoot));
    agentRuntime(repository,defaultAgentDelegation());
    app.use('/api/mist', createMistRouter({ prisma,repository,marketStore,voice,voiceSettings,...mailRuntime(repository),contract:mistContract as MistContract,filesRoot }));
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
    console.error('[mist-server] unhandled route error', {
      method: req.method,
      path: req.originalUrl,
      code: error?.code,
      message: error instanceof Error ? error.message : String(error),
    });
    return res.status(500).json({ ok: false, error: { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' } });
  });
  return app;
}
