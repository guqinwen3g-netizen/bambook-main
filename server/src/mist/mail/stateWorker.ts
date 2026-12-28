import { randomUUID } from 'node:crypto';
import type { TokenPayload } from '../../auth/service';
import type { MistRepository } from '../repository';
import type { MailStateObservation } from '../../shared/mistMailState';
import { sameRemote } from '../../shared/mistEmail';
import type { MistMailService } from './service';
import { receiveSource, type MailSyncActor } from './receiverRegistry';
import type { MailStateRecord, MailStateAttempt } from './stateQueue';
import type { MailImapSession } from './transport';
import { describeMailError } from './transport';
import { stateFolders, locateMail, rawMailHash } from './stateProtocol';
import { logger } from '../../lib/logger';

const PRE_CLAIM_BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000] as const;
const MAX_PRE_CLAIM_BACKOFF_ENTRIES = 512;

const problem = (code:string,message:string) => Object.assign(new Error(message),{code});
/** Runs explicit employee/Agent intents, even when automatic inbox receiving is off. */
export class MistMailStateWorker {
  private enabled=false;
  private timer?:ReturnType<typeof setInterval>;
  private wakeTimer?:ReturnType<typeof setTimeout>;
  private scanning=false;
  private scanDone:Promise<void>=Promise.resolve();
  private runs=new Map<string,{controller:AbortController;done:Promise<void>}>();
  private backoff=new Map<string,{attempts:number;retryAt:number}>();
  private readonly now:()=>number;
  constructor(private readonly repository:MistRepository,private readonly mail:MistMailService,private readonly options:{tickMs?:number;now?:()=>number;localActor?:(id:string)=>Promise<TokenPayload>;onError?:(code:string)=>void}={}) {
    this.now=options.now??Date.now;
  }
  get running(){return this.enabled;}
  start(){if(this.enabled)return;this.enabled=true;this.timer=setInterval(()=>void this.tick(),this.options.tickMs??5000);this.timer.unref?.();this.wake();}
  wake(){if(!this.enabled||this.wakeTimer)return;this.wakeTimer=setTimeout(()=>{this.wakeTimer=undefined;void this.tick();},0);this.wakeTimer.unref?.();}
  async stop(){this.enabled=false;clearInterval(this.timer);clearTimeout(this.wakeTimer);for(const r of this.runs.values())r.controller.abort();await this.scanDone;await Promise.allSettled([...this.runs.values()].map(r=>r.done));this.backoff.clear();}
  private recordBackoff(key:string){
    if(!this.enabled)return;
    const now=this.now();
    const prev=this.backoff.get(key);
    const attempts=(prev?.attempts??0)+1;
    const delay=PRE_CLAIM_BACKOFF_MS[Math.min(attempts-1,PRE_CLAIM_BACKOFF_MS.length-1)];
    if(prev)this.backoff.delete(key);
    if(this.backoff.size>=MAX_PRE_CLAIM_BACKOFF_ENTRIES){
      for(const[k,entry]of this.backoff){if(entry.retryAt<=now)this.backoff.delete(k);}
      while(this.backoff.size>=MAX_PRE_CLAIM_BACKOFF_ENTRIES){
        const oldest=this.backoff.keys().next().value;
        if(oldest===undefined)break;
        this.backoff.delete(oldest);
      }
    }
    this.backoff.set(key,{attempts,retryAt:now+delay});
  }
  private clearBackoff(key:string){this.backoff.delete(key);}
  private isBackedOff(key:string,now:number){const entry=this.backoff.get(key);return !!entry&&entry.retryAt>now;}
  async tick(){
    if(!this.enabled||this.scanning||this.runs.size>=2)return;
    const capacity=2-this.runs.size;
    this.scanning=true;let finish!:()=>void;this.scanDone=new Promise(resolve=>finish=resolve);const started:Promise<void>[]=[];
    try{
      const now=this.now();
      const skipKeys=new Set<string>();
      for(const[k,entry]of this.backoff)if(entry.retryAt>now)skipKeys.add(k);
      for(const job of await this.repository.dueMailState(now,capacity,skipKeys.size?skipKeys:undefined)){
        if(!this.enabled||started.length>=capacity)break;
        if(this.runs.has(job.id)||this.isBackedOff(job.id,this.now()))continue;
        const controller=new AbortController(),done=this.perform(job,controller.signal).finally(()=>{this.runs.delete(job.id);});
        this.runs.set(job.id,{controller,done});started.push(done);
      }
    }catch{this.options.onError?.('MAIL_STATE_SCAN_FAILED');}finally{this.scanning=false;finish();}
    await Promise.allSettled(started);
  }
  private async perform(initial:MailStateRecord,parent:AbortSignal){
    let job=initial,actor:MailSyncActor|undefined,session:MailImapSession|undefined;
    const controller=new AbortController(),abort=()=>controller.abort(),signal=controller.signal;
    parent.addEventListener('abort',abort,{once:true});if(parent.aborted)abort();
    const timeout=setTimeout(abort,90_000);timeout.unref?.();
    const wait=<T>(promise:Promise<T>)=>new Promise<T>((resolve,reject)=>{
      const stop=()=>reject(problem('MAIL_STATE_INTERRUPTED','邮件同步中断，请核对结果'));
      promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',stop));
      if(signal.aborted)stop();else signal.addEventListener('abort',stop,{once:true});
    });
    const check=async()=>{if(signal.aborted)throw problem('MAIL_STATE_INTERRUPTED','邮件同步已中断');if(actor)await this.repository.assertMailSync(actor,job.workspaceId);if(signal.aborted)throw problem('MAIL_STATE_INTERRUPTED','邮件同步已中断');};
    const close=()=>void session?.close(true).catch(()=>undefined);signal.addEventListener('abort',close,{once:true});
    let checking=false;
    const guard=setInterval(()=>{if(checking||!actor||signal.aborted)return;checking=true;void check().catch(()=>controller.abort()).finally(()=>checking=false);},15_000);guard.unref?.();
    try{
      if(signal.aborted)return;
      const base=this.options.localActor?await this.options.localActor(job.authority.userId):{userId:job.authority.userId,roles:[],permissions:[],departmentIds:[],authorizationLoaded:true as const};
      if(signal.aborted)return;
      const prior={...base,...job.authority,mailStateWorker:true};
      const claimed=await this.repository.claimMailState(prior,job);job=claimed.job;actor=claimed.actor;
      if(signal.aborted)throw problem('MAIL_STATE_INTERRUPTED','邮件同步已中断');
      const connecting=this.mail.openStateSession(actor,job.workspaceId,job.accountId,signal);
      void connecting.then(value=>{if(signal.aborted)void value.session.close(true);},()=>undefined);
      const connected=await wait(connecting);session=connected.session;
      const metadataFn=session.metadata?.bind(session);
      if(!metadataFn)throw problem('MAIL_STATE_UNSUPPORTED','邮箱服务器暂不支持状态同步');
      const account=connected.account??connected.state?.email?.accounts?.find(a=>a.id===job.accountId);
      if(account){
        if(account.removed||account.example||!account.transport||!account.credentialSet)throw problem('MAIL_CREDENTIAL_MISSING','请先绑定邮箱凭据');
        if((account.sourceGeneration||1)!==job.source||receiveSource(account)!==job.sourceHash)throw problem('MAIL_SOURCE_CHANGED','邮箱来源已变化，请在原邮箱核对');
      }
      const m=connected.state?.email?.messages?.find(msg=>msg.id===job.messageId&&msg.accountId===job.accountId);
      const remote=m?.remote;
      if(!m||!remote||!remote.folder||!Number.isSafeInteger(remote.uid))throw Object.assign(problem('MAIL_STATE_MESSAGE_GONE','邮件不存在或已移除'),{status:404});
      if((m.source||1)!==job.source)throw problem('MAIL_SOURCE_CHANGED','邮箱来源已变化，请在原邮箱核对');
      const folders=stateFolders(await wait(session.folders()));
      let result:MailStateObservation|undefined;
      // A stored result is a network fact, not permission to issue the operation again.
      if(job.attempt?.result&&!job.acceptRemote){
        result=job.attempt.result;
        if(!sameRemote(remote,result.expected)){
          const box=await wait(session.open(remote.folder));
          const metadata=await wait(metadataFn([remote.uid]));
          if(box.uidValidity!==remote.uidValidity||metadata.length!==1)throw problem('MAIL_STATE_MISSING','原邮箱位置已变化，请核对');
          result={id:m.id,expected:remote,remote,folder:m.remoteState?.folder||m.folder,read:metadata[0].seen,starred:metadata[0].starred};
        }
      }else if((job.attempt?.issued&&!job.attempt.confirmedNotApplied&&job.operation.kind==='move')||job.acceptRemote){
        const attempt=job.attempt;
        const origin=job.acceptRemote?remote:(attempt?.origin||remote);
        const box=await wait(session.open(origin.folder));
        const source=box.uidValidity===origin.uidValidity?await wait(metadataFn([origin.uid])):[];
        if(job.acceptRemote&&source.length===1)result={id:m.id,expected:remote,remote:origin,folder:folders.find(f=>f.remote===origin.folder)?.folder||m.remoteState?.folder||m.folder,read:source[0].seen,starred:source[0].starred};
        else if(attempt){
          const matches=await wait(locateMail(session,attempt,folders,check));
          if(!source.length&&matches.length===1&&(job.acceptRemote||matches[0].remote.folder===attempt.target?.path))result={id:m.id,expected:remote,...matches[0]};
          else if(source.length===1&&matches.filter(r=>r.remote.folder===attempt.target?.path).length===0){
            const verifiedBox=await wait(session.open(origin.folder)),raw=await wait(session.fetch([origin.uid]));
            if(verifiedBox.uidValidity===origin.uidValidity&&raw.length===1&&!raw[0].omitted&&rawMailHash(raw[0].raw)===attempt.hash)throw problem('MAIL_MOVE_NOT_APPLIED','原移动未完成，请重试或以原邮箱为准');
            throw problem('MAIL_STATE_AMBIGUOUS','原邮箱位置或副本不明确，请先人工核对');
          }
          else throw problem('MAIL_STATE_AMBIGUOUS','原邮箱位置或副本不明确，请先人工核对');
        }else throw problem('MAIL_STATE_MISSING','原邮箱中未找到邮件，请先核对');
      }else{
        const operation=job.operation;
        await check();const box=await wait(session.open(remote.folder,true));
        if(!Number.isSafeInteger(box.uidValidity)||box.uidValidity<1||box.uidValidity!==remote.uidValidity)throw problem('MAIL_STATE_SOURCE_CHANGED','原邮箱编号已变化，请先同步邮箱');
        const metadata=await wait(metadataFn([remote.uid]));
        if(metadata.length!==1)throw problem('MAIL_STATE_MISSING','原邮箱中未找到邮件，请先同步邮箱');
        let attempt:MailStateAttempt={id:randomUUID(),origin:remote,messageId:m.messageId||'',issued:false};
        if(operation.kind==='move'){
          const moveFn=session.move?.bind(session);
          if(!session.canMove?.()||!moveFn)throw problem('MAIL_MOVE_UNSUPPORTED','原邮箱不支持安全移动，请在原邮箱办理或以原邮箱为准');
          const target=folders.find(f=>f.folder===operation.folder);
          if(!target)throw problem('MAIL_TARGET_MISSING','原邮箱未提供目标文件夹，请在原邮箱配置后重试');
          if(target.remote===remote.folder){
            attempt.issued=true;job=await this.repository.planMailState(job,attempt);
            result={id:m.id,expected:remote,remote,folder:target.folder,read:metadata[0].seen,starred:metadata[0].starred};
          }else{
            const raw=await wait(session.fetch([remote.uid]));if(raw.length!==1)throw problem('MAIL_STATE_MISSING','原邮箱邮件已变化，请先同步邮箱');
            if(raw[0].omitted)throw problem('MAIL_MESSAGE_TOO_LARGE','邮件原件超过 64MiB 上限，请在原邮箱处理');
            attempt.hash=rawMailHash(raw[0].raw);if(remote.hash&&attempt.hash!==remote.hash)throw problem('MAIL_STATE_SOURCE_CHANGED','原邮箱原件不一致，请先核对');
            const targetBox=await wait(session.open(target.remote));if(!Number.isSafeInteger(targetBox.uidValidity)||targetBox.uidValidity<1||!Number.isSafeInteger(targetBox.uidNext)||targetBox.uidNext<1)throw problem('MAIL_STATE_SOURCE_CHANGED','原邮箱编号无效，请先核对');attempt.target={path:target.remote,folder:target.folder,...targetBox};
            const originBox=await wait(session.open(remote.folder,true));if(originBox.uidValidity!==remote.uidValidity)throw problem('MAIL_STATE_SOURCE_CHANGED','原邮箱编号已变化');
            attempt.issued=true;job=await this.repository.planMailState(job,attempt);await check();
            const uid=await wait(moveFn(remote.uid,target.remote));
            if(uid){
              const box=await wait(session.open(target.remote));const raw=await wait(session.fetch([uid]));
              if(box.uidValidity===targetBox.uidValidity&&raw.length===1&&!raw[0].omitted&&rawMailHash(raw[0].raw)===attempt.hash)result={id:m.id,expected:remote,remote:{folder:target.remote,uid,uidValidity:box.uidValidity,hash:attempt.hash},folder:target.folder,read:raw[0].seen,starred:!!raw[0].starred};
            }
            if(!result){const matches=await wait(locateMail(session,attempt,[target],check));if(matches.length===1)result={id:m.id,expected:remote,...matches[0]};}
            if(!result)throw problem('MAIL_STATE_AMBIGUOUS','移动结果待核对，请勿重复移动');
          }
        }else{
          if(!session.updateFlag)throw problem('MAIL_STATE_UNSUPPORTED','邮箱服务器暂不支持标记同步');
          attempt.issued=true;job=await this.repository.planMailState(job,attempt);await check();
          await wait(session.updateFlag(remote.uid,operation.flag,operation.value));
          const after=await wait(metadataFn([remote.uid]));if(after.length!==1||after[0][operation.flag==='read'?'seen':'starred']!==operation.value)throw problem('MAIL_STATE_REJECTED','原邮箱未保留该标记，将稍后重试');
          result={id:m.id,expected:remote,remote,folder:m.remoteState?.folder||folders.find(f=>f.remote===remote.folder)?.folder||m.folder,read:after[0].seen,starred:after[0].starred};
        }
      }
      if(!job.attempt?.issued){job=await this.repository.planMailState(job,{id:randomUUID(),origin:remote,messageId:m.messageId||'',issued:true});}
      const attemptId=job.attempt?.id;
      if(!attemptId||!result)throw problem('MAIL_STATE_AMBIGUOUS','原邮箱位置或副本不明确，请先人工核对');
      job=(await this.repository.rememberMailState(job,result))??job;await check();
      await this.repository.executeMail(actor,job.workspaceId,{type:'email.server.state',payload:{accountId:job.accountId,source:job.source,operationId:job.id,attemptId,observation:result}});
      this.clearBackoff(job.id);
    }catch(e:any){
      if(['MAIL_BUSY','MAIL_STATE_CHANGED'].includes(e?.code))return;
      if(!actor&&signal.aborted)return;
      const mailboxAuth=!!actor&&describeMailError(e,'imap').code==='MAIL_AUTH_FAILED';
      const taskStopped=typeof e?.code==='string'&&e.code.startsWith('AGENT_TASK_');
      const permission=taskStopped||mailboxAuth||[401,403,404].includes(e?.status)||['MAIL_SOURCE_CHANGED','MAIL_STATE_EXPIRED','MAIL_CREDENTIAL_MISSING','MAIL_STATE_MESSAGE_GONE','MAIL_HOST_NOT_ALLOWED','PRECONDITION'].includes(e?.code);
      const uncertain=e?.code==='MAIL_STATE_AMBIGUOUS'||(job.operation.kind==='move'&&!!job.attempt?.issued&&!job.attempt.confirmedNotApplied);
      const phase=permission?'blocked':e?.code==='MAIL_MOVE_NOT_APPLIED'?'failed':uncertain?'unknown':['MAIL_MOVE_UNSUPPORTED','MAIL_TARGET_MISSING','MAIL_STATE_UNSUPPORTED','MAIL_STATE_SOURCE_CHANGED','MAIL_STATE_MISSING','MAIL_MESSAGE_TOO_LARGE'].includes(e?.code)?'failed':'pending';
      const message=taskStopped?'原Agent任务不可继续，请本人核对后重试':mailboxAuth?'邮箱登录已失效，请接入人重新绑定凭据后重试':e?.code==='MAIL_STATE_MESSAGE_GONE'?e.message:permission?'账号或邮箱授权已变化，请重新核对后重试':typeof e?.code==='string'&&e.code.startsWith('MAIL_')?e.message:'原邮箱暂时无法连接，稍后重试';
      if(actor){
        try{await this.repository.failMailState(job,phase,message,this.now(),e?.code==='MAIL_MOVE_NOT_APPLIED');this.clearBackoff(job.id);}
        catch{this.recordBackoff(job.id);this.options.onError?.('MAIL_STATE_SAVE_FAILED');}
      }else if(permission){
        try{await this.repository.blockUnclaimedMailState(job,message);this.clearBackoff(job.id);}
        catch{this.recordBackoff(job.id);this.options.onError?.('MAIL_STATE_BLOCK_FAILED');}
      }else{
        this.recordBackoff(job.id);
        this.options.onError?.('MAIL_STATE_CLAIM_FAILED');
      }
    }finally{
      clearTimeout(timeout);clearInterval(guard);parent.removeEventListener('abort',abort);signal.removeEventListener('abort',close);
      await session?.close(signal.aborted).catch(()=>undefined);
      if(actor?.mailSyncLease)await this.repository.finishMailSync(actor.mailSyncLease,{ok:true}).catch((err:unknown)=>{logger.warn('[mist/mail] state finishMailSync failed',{workspaceId:actor!.mailSyncLease!.workspaceId,accountId:actor!.mailSyncLease!.accountId,code:(err as any)?.code});});
    }
  }
}
