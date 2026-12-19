import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createMistLocalRuntime } from '../local';
import { createMistServer } from '../server';
import { MistApiError } from '../errors';
import type { MailTransport } from './transport';
import {SERVICE_KEY_HEADER} from '../agentIdentities';
import {TASK_HEADER} from '../agentTasks';
/** Test mail hosts are fakes behind a stub transport; resolve them to a documentation-range public address. */
const publicMailHost = async () => ['93.184.216.34'];

type Row={uid:number;raw:Buffer;seen:boolean;starred:boolean};
class Mailbox {
  boxes:Record<string,Row[]>={INBOX:[],Archive:[],Trash:[],Sent:[]};
  next:Record<string,number>={INBOX:1,Archive:1,Trash:1,Sent:1};
  validity=7;moves=0;flags=0;moveSupported=true;dropReply=false;failBeforeMove=false;failFlag=false;failLogin=false;logins=0;
  gate?:Promise<void>;
  put(){const row={uid:this.next.INBOX++,raw:Buffer.from(`From: Buyer <buyer@example.test>\r\nTo: staff@example.test\r\nSubject: Incoming\r\nMessage-ID: <${randomUUID()}@example.test>\r\nDate: Sun, 1 Nov 2026 01:00:00 +0000\r\n\r\nOrder update`),seen:false,starred:false};this.boxes.INBOX.push(row);return row;}
  relocate(from:string,uid:number,to:string){const row=this.boxes[from].find(r=>r.uid===uid)!;this.boxes[from]=this.boxes[from].filter(r=>r!==row);const copy={...row,uid:this.next[to]++};this.boxes[to].push(copy);return copy.uid;}
  transport:MailTransport={
    imap:async()=>{this.logins++;if(this.failLogin)throw Object.assign(Error('authentication invalid'),{code:'EAUTH'});let folder='INBOX';return{
      folders:async()=>Object.keys(this.boxes).map(p=>({path:p,attribs:p==='INBOX'?[]:['\\'+p]})),
      open:async p=>{folder=p;return{uidValidity:this.validity,uidNext:this.next[p]};},
      uidsAfter:async after=>this.boxes[folder].filter(r=>r.uid>after).map(r=>r.uid),
      fetch:async ids=>this.boxes[folder].filter(r=>ids.includes(r.uid)),
      metadata:async ids=>this.boxes[folder].filter(r=>ids.includes(r.uid)).map(r=>({uid:r.uid,seen:r.seen,starred:r.starred})),
      updateFlag:async(uid,flag,value)=>{this.flags++;if(this.gate)await this.gate;if(this.failFlag)throw Object.assign(Error('offline'),{code:'ECONNRESET'});const row=this.boxes[folder].find(r=>r.uid===uid)!;row[flag==='read'?'seen':'starred']=value;},
      canMove:()=>this.moveSupported,
      move:async(uid,to)=>{this.moves++;if(this.gate)await this.gate;if(this.failBeforeMove){this.failBeforeMove=false;throw Object.assign(Error('connection lost before move'),{code:'ECONNRESET'});}const id=this.relocate(folder,uid,to);if(this.dropReply){this.dropReply=false;throw Object.assign(Error('reply lost'),{code:'ECONNRESET'});}return id;},
      searchMessageId:async id=>this.boxes[folder].filter(r=>r.raw.includes(id)).map(r=>r.uid),
      hasMessageId:async id=>this.boxes[folder].some(r=>r.raw.includes(id)),append:async()=>{},close:async()=>{},
    };},smtpVerify:async()=>{},smtpSend:async()=>{throw Error('No outbound mail');},
  };
}
let directory:string;
const workers:Array<{stop():Promise<void>}>=[];
beforeEach(async()=>{directory=await mkdtemp(path.join(tmpdir(),'mist-mail-state-'));vi.stubEnv('MIST_LOCAL_WORKSPACE','1');vi.stubEnv('NODE_ENV','test');vi.useFakeTimers({toFake:['Date']});vi.setSystemTime('2026-11-01T01:00:00Z');});
afterEach(async()=>{await Promise.all(workers.splice(0).map(w=>w.stop()));vi.useRealTimers();vi.unstubAllEnvs();await rm(directory,{recursive:true,force:true});});
async function fixture(box=new Mailbox(),customize?:(local:ReturnType<typeof createMistLocalRuntime>)=>void){
  const local=createMistLocalRuntime({directory});customize?.(local);
  const app=createMistServer(undefined,{local,mailResolve:publicMailHost,mailTransport:box.transport,mailReceive:{tickMs:3_600_000}}),client=request.agent(app);
  const worker=app.locals.mailStateWorker;workers.push(worker);vi.spyOn(worker,'wake').mockImplementation(()=>{});worker.start();
  await client.get('/api/mist/session');await client.post('/api/mist/session').send({profileId:'demo-sales'}).expect(200);
  const read=async()=>(await client.get('/api/mist/workspaces/default').expect(200)).body.workspace;
  const command=async(type:string,payload:any,status=200)=>{const w=await read();return client.post(`/api/mist/workspaces/${w.id}/commands`).send({requestId:randomUUID(),expectedRevision:w.revision,command:{type,payload}}).expect(status);};
  const created=await command('email.account.save',{input:{address:'staff@example.test',displayName:'业务',kind:'personal',memberIds:[],aliases:[],signature:'',transport:{imapHost:'mail.test',imapPort:993,imapSecure:true,smtpHost:'mail.test',smtpPort:465,smtpSecure:true,username:'staff@example.test'}}});
  const accountId=created.body.receipt.result.id,workspaceId=created.body.workspace.id,base=`/api/mist/workspaces/${workspaceId}/email`;
  await client.put(`${base}/accounts/${accountId}/credential`).send({password:'synthetic'}).expect(200);
  box.put();await client.post(`${base}/accounts/${accountId}/sync`).send({}).expect(200);
  const message=async()=>(await read()).state.email.messages.find((m:any)=>m.accountId===accountId);
  const states=async()=>(await client.get(base+'/states').expect(200)).body.items;
  return{app,client,local,worker,box,read,command,accountId,workspaceId,base,message,states};
}
async function taskConnection(f:Awaited<ReturnType<typeof fixture>>){
  const base='/api/mist/workspaces/'+f.workspaceId,id=randomUUID();
  const admin=request.agent(f.app);await admin.get('/api/mist/session').expect(200);await admin.post('/api/mist/session').send({profileId:'demo-admin'}).expect(200);
  await admin.post(base+'/agent-identities').send({id,name:'邮件助理',ownerId:'demo-sales',mode:'operate'}).expect(201);
  const key=(await f.client.post(base+'/agent-identities/'+id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body.token;
  const task=(await f.client.post(base+'/agent-tasks').send({requestId:randomUUID(),identityId:id,name:'核对来信',instructions:'核对本人邮箱的来信并保存准确状态。'}).expect(201)).body.item;
  let grant=(await request(f.app).post(base+'/agent-tasks/'+task.id+'/claim').set(SERVICE_KEY_HEADER,key).send({requestId:randomUUID(),workerId:'mail-client'}).expect(200)).body.token;
  const reclaim=async()=>{grant=(await request(f.app).post(base+'/agent-tasks/'+task.id+'/claim').set(SERVICE_KEY_HEADER,key).send({requestId:randomUUID(),workerId:'mail-client'}).expect(200)).body.token;};
  const tool=async(name:string,args:any)=>{const r=await request(f.app).post('/api/mist/mcp').set(TASK_HEADER,grant).set('X-Bambook-Task-Operation',randomUUID()).send({jsonrpc:'2.0',id:randomUUID(),method:'tools/call',params:{name,arguments:{workspaceId:f.workspaceId,...args}}}).expect(200);return r.body.result;};
  return{base,task,grant,tool,reclaim};
}
describe('Durable bidirectional mailbox state',()=>{
  it('retains task observers when a human replaces an unissued flag intent with a newer value',async()=>{
    const f=await fixture(),m=await f.message(),task=await taskConnection(f);await task.tool('bambook_execute',{requestId:randomUUID(),command:{type:'email.flag',payload:{id:m.id,flag:'read',value:true}}});await f.command('email.flag',{id:m.id,flag:'read',value:false});
    const waiting=await task.tool('bambook_task',{action:'wait',requestId:randomUUID(),delaySeconds:60,summary:'等待约定时间再核对。'});expect(waiting.isError).toBe(true);expect(JSON.stringify(waiting)).toContain('请先核对待同步的邮箱操作');
    expect((await f.client.get(task.base+'/agent-tasks/'+task.task.id).expect(200)).body.item.state).toBe('running');
    expect((await task.tool('bambook_task',{action:'finish',requestId:randomUUID(),outcome:'succeeded',result:'已核对。'})).isError).toBe(true);const records=await f.local.database.mistCommandReceipt.findMany({where:{workspaceId:f.workspaceId}}),intent=records.map((r:any)=>r.result?.__mailState).find((r:any)=>r?.phase==='pending');expect(intent.sourceTasks[task.task.id]).toBe(true);expect(intent.authority.agentTaskLease).toBeUndefined();await f.worker.tick();expect(await f.states()).toEqual([]);
  });
  it('keeps human-approved mail work linked for task completion without retaining Agent authority',async()=>{
    const f=await fixture(),m=await f.message(),task=await taskConnection(f),proposal=await task.tool('bambook_execute',{requestId:randomUUID(),command:{type:'email.move',payload:{id:m.id,folder:'archive'}}});
    await f.command('agent.proposal.confirm',{id:proposal.structuredContent.receipt.result.id});await task.reclaim();
    const premature=await task.tool('bambook_task',{action:'finish',requestId:randomUUID(),outcome:'succeeded',result:'Done'});expect(premature.isError).toBe(true);
    const records=await f.local.database.mistCommandReceipt.findMany({where:{workspaceId:f.workspaceId}}),intent=records.map((r:any)=>r.result?.__mailState).find((r:any)=>r?.sourceTaskId===task.task.id);expect(intent).toBeTruthy();expect(intent.authority.agentTaskLease).toBeUndefined();
    await f.worker.tick();expect(f.box.moves).toBe(1);expect(await f.states()).toEqual([]);const ended=await task.tool('bambook_task',{action:'finish',requestId:randomUUID(),outcome:'succeeded',result:'原邮箱移动已核对。'});expect(ended.structuredContent.item.state).toBe('succeeded');
  });
  it('does not cancel a separate human-approved mail move when its originating Agent task is stopped',async()=>{
    const f=await fixture(),m=await f.message(),task=await taskConnection(f),proposal=await task.tool('bambook_execute',{requestId:randomUUID(),command:{type:'email.move',payload:{id:m.id,folder:'archive'}}});
    await f.command('agent.proposal.confirm',{id:proposal.structuredContent.receipt.result.id});const current=(await f.client.get(task.base+'/agent-tasks/'+task.task.id).expect(200)).body.item;await f.client.post(task.base+'/agent-tasks/'+task.task.id+'/cancel').send({requestId:randomUUID(),version:current.version}).expect(200);
    await f.worker.tick();expect(f.box.moves).toBe(1);expect(await f.states()).toEqual([]);
  });
  it('keeps a task mail intent within its original task grant and waits for remote completion before human-wait or success',async()=>{
    const f=await fixture(),m=await f.message(),task=await taskConnection(f);
    const queued=await task.tool('bambook_execute',{requestId:randomUUID(),command:{type:'email.flag',payload:{id:m.id,flag:'read',value:true}}});expect(queued.structuredContent.receipt.result.remoteQueued).toBe(true);
    expect((await task.tool('bambook_task',{action:'finish',requestId:randomUUID(),outcome:'succeeded',result:'Done'})).isError).toBe(true);
    expect((await task.tool('bambook_task',{action:'question',requestId:randomUUID(),question:'请补充准确资料。'})).isError).toBe(true);
    expect((await task.tool('bambook_execute',{requestId:randomUUID(),command:{type:'email.move',payload:{id:m.id,folder:'archive'}}})).isError).toBe(true);
    await f.worker.tick();expect(f.box.flags).toBe(1);expect(f.box.boxes.INBOX[0].seen).toBe(true);expect(await f.states()).toEqual([]);
    const ended=await task.tool('bambook_task',{action:'finish',requestId:randomUUID(),outcome:'succeeded',result:'原邮箱状态已核对。'});expect(ended.structuredContent.item.state).toBe('succeeded');
  });
  it('does not perform queued mail I/O after task cancellation, while an explicit human retry can reconcile the saved intent',async()=>{
    const f=await fixture(),m=await f.message(),task=await taskConnection(f);
    const queued=await task.tool('bambook_execute',{requestId:randomUUID(),command:{type:'email.flag',payload:{id:m.id,flag:'read',value:true}}});expect(queued.isError).not.toBe(true);
    const current=(await f.client.get(task.base+'/agent-tasks/'+task.task.id).expect(200)).body.item;
    await f.client.post(task.base+'/agent-tasks/'+task.task.id+'/cancel').send({requestId:randomUUID(),version:current.version}).expect(200);
    await f.worker.tick();expect(f.box.flags).toBe(0);expect((await f.states())[0]).toMatchObject({state:'blocked'});
    expect(JSON.stringify(await f.local.database.mistCommandReceipt.findMany({where:{workspaceId:f.workspaceId}}))).not.toContain(task.grant);
    await f.command('email.state.retry',{id:m.id});await f.worker.tick();expect(f.box.flags).toBe(1);expect(await f.states()).toEqual([]);
  });
  it('lets the next UI action use the visible revision after background acknowledgement of another field',async()=>{
    const f=await fixture(),m=await f.message();const marked=await f.command('email.flag',{id:m.id,flag:'read',value:true});
    const visibleRevision=marked.body.workspace.revision;await f.worker.tick();
    await f.client.post(`/api/mist/workspaces/${f.workspaceId}/commands`).send({requestId:randomUUID(),expectedRevision:visibleRevision,command:{type:'email.move',payload:{id:m.id,folder:'archive'}}}).expect(200);
    await f.worker.tick();expect((await f.message()).remote.folder).toBe('Archive');
  });
  it('still rejects a stale overwrite of the same user-controlled mail field',async()=>{
    const f=await fixture(),m=await f.message(),before=await f.read();await f.command('email.flag',{id:m.id,flag:'starred',value:true});
    await f.client.post(`/api/mist/workspaces/${f.workspaceId}/commands`).send({requestId:randomUUID(),expectedRevision:before.revision,command:{type:'email.flag',payload:{id:m.id,flag:'starred',value:false}}}).expect(409);
  });
  it('queues a local mark atomically, updates the original UID and clears status only after readback',async()=>{
    const f=await fixture(),m=await f.message();await f.command('email.flag',{id:m.id,flag:'read',value:true});
    expect((await f.states())[0]).toMatchObject({state:'pending',fields:['read']});expect(f.box.boxes.INBOX[0].seen).toBe(false);
    await f.worker.tick();expect(f.box.boxes.INBOX[0].seen).toBe(true);expect(await f.states()).toEqual([]);expect((await f.message()).remoteState.read).toBe(true);
  });
  it('coalesces superseded flags and resumes queued work in a fresh process without an open page',async()=>{
    const f=await fixture(),m=await f.message();await f.command('email.flag',{id:m.id,flag:'starred',value:true});await f.command('email.flag',{id:m.id,flag:'starred',value:false});await f.worker.stop();
    const local=createMistLocalRuntime({directory}),app=createMistServer(undefined,{local,mailResolve:publicMailHost,mailTransport:f.box.transport,mailReceive:{tickMs:3_600_000}}),worker=app.locals.mailStateWorker;workers.push(worker);vi.spyOn(worker,'wake').mockImplementation(()=>{});worker.start();await worker.tick();
    expect(f.box.flags).toBe(1);expect(f.box.boxes.INBOX[0].starred).toBe(false);expect(await f.states()).toEqual([]);
  });
  it('lets a newer mark supersede an in-flight flag without publishing a stale acknowledgement',async()=>{
    const f=await fixture(),m=await f.message();let release!:()=>void;f.box.gate=new Promise(resolve=>release=resolve);
    await f.command('email.flag',{id:m.id,flag:'read',value:true});const running=f.worker.tick();
    for(let n=0;n<100&&!f.box.flags;n++)await new Promise(resolve=>setTimeout(resolve,5));expect(f.box.flags).toBe(1);
    await f.command('email.flag',{id:m.id,flag:'read',value:false});f.box.gate=undefined;release();await running;
    expect((await f.message()).read).toBe(false);expect((await f.states())[0].state).toBe('pending');
    await f.worker.tick();expect(await f.states()).toEqual([]);expect(f.box.boxes.INBOX[0].seen).toBe(false);
  });
  it('moves through archive, trash and restore with exact UID replacement while retaining local links and files',async()=>{
    const f=await fixture(),m=await f.message();
    for(const target of ['archive','trash','restore']){await f.command('email.move',{id:m.id,folder:target});await f.worker.tick();}
    const after=await f.message();expect(after.id).toBe(m.id);expect(after.folder).toBe('archive');expect(after.remote.folder).toBe('Archive');expect(after.links).toEqual(m.links);expect(after.attachments).toEqual(m.attachments);expect(f.box.moves).toBe(3);expect(await f.states()).toEqual([]);
  });
  it('recovers a successful MOVE whose reply was lost without issuing MOVE a second time',async()=>{
    const f=await fixture(),m=await f.message();f.box.dropReply=true;await f.command('email.move',{id:m.id,folder:'archive'});await f.worker.tick();
    expect((await f.states())[0].state).toBe('unknown');expect(f.box.moves).toBe(1);
    await f.command('email.move',{id:m.id,folder:'trash'},409);
    await f.command('email.state.retry',{id:m.id});await f.worker.tick();expect(f.box.moves).toBe(1);expect(await f.states()).toEqual([]);expect((await f.message()).remote.folder).toBe('Archive');
  });
  it('permits a fresh explicit attempt only after a lost MOVE is proven not to have happened',async()=>{
    const f=await fixture(),m=await f.message();f.box.failBeforeMove=true;
    await f.command('email.move',{id:m.id,folder:'archive'});await f.worker.tick();expect((await f.states())[0].state).toBe('unknown');expect(f.box.moves).toBe(1);
    await f.command('email.state.retry',{id:m.id});await f.worker.tick();expect((await f.states())[0].state).toBe('failed');expect(f.box.moves).toBe(1);
    await f.command('email.state.retry',{id:m.id});await f.worker.tick();expect(await f.states()).toEqual([]);expect(f.box.moves).toBe(2);expect((await f.message()).remote.folder).toBe('Archive');
  });
  it('never enters unsafe COPY/EXPUNGE fallback and lets the employee retain original mailbox state',async()=>{
    const f=await fixture(),m=await f.message();f.box.moveSupported=false;await f.command('email.move',{id:m.id,folder:'archive'});await f.worker.tick();
    expect((await f.states())[0].state).toBe('failed');expect(f.box.moves).toBe(0);expect((await f.message()).folder).toBe('archive');
    await f.command('email.state.retry',{id:m.id,acceptRemote:true});await f.worker.tick();expect((await f.message()).folder).toBe('inbox');expect(await f.states()).toEqual([]);
  });
  it('resolves the displayed unknown move before older failed flags and accepts the latest actual UID',async()=>{
    const f=await fixture(),m=await f.message();f.box.failFlag=true;
    await f.command('email.flag',{id:m.id,flag:'read',value:true});await f.worker.tick();
    await f.command('email.flag',{id:m.id,flag:'starred',value:true});await f.worker.tick();
    f.box.dropReply=true;await f.command('email.move',{id:m.id,folder:'archive'});await f.worker.tick();
    expect((await f.states())[0].state).toBe('unknown');const writes=f.box.flags;
    await f.command('email.state.retry',{id:m.id,acceptRemote:true});await f.worker.tick();expect((await f.message()).remote.folder).toBe('Archive');
    for(let n=0;n<2;n++){await f.command('email.state.retry',{id:m.id,acceptRemote:true});await f.worker.tick();}
    expect(await f.states()).toEqual([]);expect(f.box.flags).toBe(writes);expect(f.box.moves).toBe(1);
    expect(await f.message()).toMatchObject({folder:'archive',read:false,starred:false});
  });
  it('pulls original read/star state and recognises an externally moved byte-identical message without duplicates',async()=>{
    const f=await fixture(),m=await f.message();f.box.boxes.INBOX[0].seen=true;f.box.boxes.INBOX[0].starred=true;
    await f.client.post(`${f.base}/accounts/${f.accountId}/sync`).send({}).expect(200);expect(await f.message()).toMatchObject({read:true,starred:true});
    f.box.relocate('INBOX',m.remote.uid,'Archive');await f.client.post(`${f.base}/accounts/${f.accountId}/sync`).send({}).expect(200);
    const w=await f.read(),rows=w.state.email.messages.filter((r:any)=>r.accountId===f.accountId);expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({id:m.id,folder:'archive',remote:{folder:'Archive'}});
  });
  it('preserves a newer unsent intent during inbound refresh and backs off temporary failures',async()=>{
    const f=await fixture(),m=await f.message();f.box.failFlag=true;await f.command('email.flag',{id:m.id,flag:'read',value:true});await f.worker.tick();
    const calls=f.box.flags;await f.worker.tick();expect(f.box.flags).toBe(calls);expect((await f.states())[0].state).toBe('failed');
    await f.client.post(`${f.base}/accounts/${f.accountId}/sync`).send({}).expect(200);expect((await f.message()).read).toBe(true);
    f.box.failFlag=false;vi.setSystemTime(Date.now()+5*60_000);await f.worker.tick();expect(await f.states()).toEqual([]);expect(f.box.boxes.INBOX[0].seen).toBe(true);
  });
  it('blocks lost authority before remote writes without exposing saved authorization to a reader',async()=>{
    let allowed=true;const f=await fixture(new Mailbox(),local=>{const original=local.authorize;local.authorize=async(db,actor,p)=>{if(!allowed&&(actor as any).mailStateWorker)throw new MistApiError('FORBIDDEN','Withdrawn',403);return original(db,actor,p);};});
    const m=await f.message();await f.command('email.flag',{id:m.id,flag:'starred',value:true});allowed=false;await f.worker.tick();expect(f.box.flags).toBe(0);
    const states=await f.states();expect(states[0].state).toBe('blocked');expect(JSON.stringify(states)).not.toMatch(/authority|credentialVersion|permissionCeiling|synthetic/);
  });
  it('pauses revoked mailbox credentials instead of retrying them as a network failure',async()=>{
    const f=await fixture(),m=await f.message();f.box.failLogin=true;await f.command('email.flag',{id:m.id,flag:'starred',value:true});await f.worker.tick();
    expect((await f.states())[0].state).toBe('blocked');const attempts=f.box.logins;vi.setSystemTime(Date.now()+31*60_000);await f.worker.tick();expect(f.box.logins).toBe(attempts);expect(f.box.flags).toBe(0);
    f.box.failLogin=false;await f.command('email.state.retry',{id:m.id});await f.worker.tick();expect(await f.states()).toEqual([]);expect(f.box.boxes.INBOX[0].starred).toBe(true);
  });
  it('keeps missing original mail as a local copy instead of deleting it',async()=>{
    const f=await fixture(),m=await f.message();f.box.boxes.INBOX=[];await f.client.post(`${f.base}/accounts/${f.accountId}/sync`).send({}).expect(200);expect(await f.message()).toMatchObject({id:m.id,remoteMissing:true,body:m.body});
  });
  it('does not let a changed receive source execute an older queued operation',async()=>{
    const f=await fixture(),m=await f.message();await f.command('email.flag',{id:m.id,flag:'starred',value:true});
    const account=(await f.read()).state.email.accounts.find((a:any)=>a.id===f.accountId);
    await f.command('email.account.save',{id:f.accountId,input:{...account,transport:{...account.transport,username:'different@example.test'}}});
    await f.worker.tick();expect(f.box.flags).toBe(0);expect((await f.states())[0]).toMatchObject({state:'blocked',canRetry:false});
  });
  it('never recognises a moved message solely from a duplicate Message-ID with different content',async()=>{
    const f=await fixture(),m=await f.message(),row=f.box.boxes.INBOX[0];
    f.box.boxes.INBOX=[];f.box.boxes.Archive.push({...row,uid:f.box.next.Archive++,raw:Buffer.concat([row.raw,Buffer.from('different contents')])});
    await f.client.post(`${f.base}/accounts/${f.accountId}/sync`).send({}).expect(200);
    expect(await f.message()).toMatchObject({id:m.id,remoteMissing:true,folder:'inbox'});
    expect((await f.read()).state.email.messages.filter((r:any)=>r.accountId===f.accountId)).toHaveLength(2);
  });
  it('does not rebind a reset UID generation to different content with the same Message-ID',async()=>{
    const f=await fixture(),m=await f.message();f.box.validity=8;f.box.boxes.INBOX[0].raw=Buffer.concat([f.box.boxes.INBOX[0].raw,Buffer.from('changed after reset')]);
    await f.client.post(`${f.base}/accounts/${f.accountId}/sync`).send({}).expect(200);
    const rows=(await f.read()).state.email.messages.filter((r:any)=>r.accountId===f.accountId);expect(rows).toHaveLength(2);
    expect(rows.find((r:any)=>r.id===m.id)).toMatchObject({body:m.body,remote:{uidValidity:7},remoteMissing:true});
    expect(rows.find((r:any)=>r.id!==m.id)).toMatchObject({remote:{uidValidity:8}});
  });
  it('rechecks an Agent connection when processing its intent and allows a current human to recover it',async()=>{
    const f=await fixture(),m=await f.message();
    const delegated=(await f.client.post('/api/mist/agent/delegations').send({mode:'operate',workspaceId:f.workspaceId,id:randomUUID()}).expect(201)).body.delegation;
    const rpc=async(name:string,args:any)=>(await request(f.app).post('/api/mist/mcp').set('x-bambook-delegation',delegated.token).send({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}).expect(200)).body.result;
    const found=await rpc('bambook_query',{workspaceId:f.workspaceId,type:'email',q:'Incoming'});expect(found.isError).not.toBe(true);expect(found.structuredContent.results[0]).toMatchObject({id:m.id,label:'Incoming'});
    const detail=await rpc('bambook_get',{workspaceId:f.workspaceId,type:'email',id:m.id});expect(detail.structuredContent.object.data.body).toContain('Order update');
    const other=request.agent(f.app);await other.get('/api/mist/session');await other.post('/api/mist/session').send({profileId:'demo-buyer'}).expect(200);
    const readToken=(await other.post('/api/mist/agent/delegations').send({mode:'read',workspaceId:f.workspaceId,id:randomUUID()}).expect(201)).body.delegation.token;
    const hidden=(await request(f.app).post('/api/mist/mcp').set('x-bambook-delegation',readToken).send({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'bambook_query',arguments:{workspaceId:f.workspaceId,type:'email',q:'Incoming'}}}).expect(200)).body.result;
    expect(hidden.structuredContent.results).toEqual([]);
    const preview=await rpc('bambook_preview',{workspaceId:f.workspaceId,command:{type:'email.flag',payload:{id:m.id,flag:'starred',value:true}}});expect(preview.isError).not.toBe(true);expect(await f.states()).toEqual([]);
    const result=await rpc('bambook_execute',{workspaceId:f.workspaceId,requestId:randomUUID(),command:{type:'email.flag',payload:{id:m.id,flag:'starred',value:true}}});expect(result.isError).not.toBe(true);
    vi.setSystemTime(Date.parse(delegated.expiresAt)+1);await f.worker.tick();expect(f.box.flags).toBe(0);expect((await f.states())[0].state).toBe('blocked');
    await f.command('email.state.retry',{id:m.id});await f.worker.tick();expect(f.box.boxes.INBOX[0].starred).toBe(true);expect(await f.states()).toEqual([]);
  });
  it('enqueues email.bulk flag and move operations only for changed remote messages and syncs them to IMAP',async()=>{
    const f=await fixture();f.box.put();
    await f.client.post(`${f.base}/accounts/${f.accountId}/sync`).send({}).expect(200);
    const msgs=(await f.read()).state.email.messages.filter((m:any)=>m.accountId===f.accountId);
    expect(msgs).toHaveLength(2);
    // Mark first read already, then bulk read both -> only second actually changed and queues!
    await f.command('email.flag',{id:msgs[0].id,flag:'read',value:true});await f.worker.tick();
    const bulkRead=await f.command('email.bulk',{ids:msgs.map((m:any)=>m.id),action:'read'});
    expect(bulkRead.body.receipt.result.remoteQueued).toBe(true);
    expect((await f.states()).map((s:any)=>s.messageId)).toEqual([msgs[1].id]);
    await f.worker.tick();
    expect(await f.states()).toEqual([]);
    expect(f.box.boxes.INBOX.every(r=>r.seen)).toBe(true);
    // Bulk archive queues move for both and moves both to Archive
    const bulkArchive=await f.command('email.bulk',{ids:msgs.map((m:any)=>m.id),action:'archive'});
    expect(bulkArchive.body.receipt.result.remoteQueued).toBe(true);
    expect(await f.states()).toHaveLength(2);
    await f.worker.tick();await f.worker.tick();
    expect(await f.states()).toEqual([]);
    expect(f.box.boxes.INBOX).toHaveLength(0);
    expect(f.box.boxes.Archive).toHaveLength(2);
  });
  it('prevents corrupt head-of-queue records from starving healthy accounts and blocks after 20 consecutive failures',async()=>{
    const {dueMailState,MAIL_STATE_HASH,MAIL_STATE_PREFIX,MAIL_STATE_FIELD,MAIL_STATE_MAX_FAILURES}=await import('./stateQueue');
    const f=await fixture(),m=await f.message();
    // Insert 2 corrupt head-of-queue rows with older createdAt
    for(const badId of ['corrupt-1','corrupt-2']){
      await f.local.database.mistCommandReceipt.create({
        data:{id:randomUUID(),workspaceId:f.workspaceId,requestId:MAIL_STATE_PREFIX+badId,actorId:'wrong-actor',inputHash:MAIL_STATE_HASH,expectedRevision:0,createdAt:new Date('2020-01-01T00:00:00Z'),result:{revision:0,[MAIL_STATE_FIELD]:{schemaVersion:1,id:badId,workspaceId:f.workspaceId,accountId:'x',messageId:'m',phase:'pending',nextRunAt:0,version:1,initiatorId:'other'}}},
      });
    }
    f.box.failFlag=true;
    await f.command('email.flag',{id:m.id,flag:'starred',value:true});
    const due=await dueMailState(f.local.database,Date.now(),2);
    expect(due.map(d=>d.messageId)).toEqual([m.id]);
    for(let i=0;i<MAIL_STATE_MAX_FAILURES;i++){
      await f.worker.tick();
      const s=(await f.states())[0];
      if(i<MAIL_STATE_MAX_FAILURES-1){
        expect(s.state).toBe('failed');
        vi.setSystemTime(Date.now()+31*60_000);
      }else{
        expect(s.state).toBe('blocked');
        expect(s.error).toContain(`${MAIL_STATE_MAX_FAILURES}`);
      }
    }
  });

  it('keeps an unclaimed job pending for retry on transient claim errors (e.g. Postgres P2034 / pool timeout / non-IMAP auth wording) instead of permanently blocking it',async()=>{
    const {MistMailStateWorker}=await import('./stateWorker');
    const f=await fixture(),m=await f.message();
    await f.worker.stop();
    const repo=f.app.locals.mistRepository;
    const onError=vi.fn();
    const customWorker=new MistMailStateWorker(repo,(f.worker as any).mail,{localActor:f.local.actorForProfile,onError});
    workers.push(customWorker);
    vi.spyOn(customWorker,'wake').mockImplementation(()=>{});
    customWorker.start();

    await f.command('email.flag',{id:m.id,flag:'starred',value:true});
    const blockSpy=vi.spyOn(repo,'blockUnclaimedMailState');
    const claimSpy=vi.spyOn(repo,'claimMailState')
      .mockRejectedValueOnce(Object.assign(new Error('Transaction failed due to a write conflict or a deadlock'),{code:'P2034'}))
      .mockRejectedValueOnce(Object.assign(new Error('Timed out fetching a new connection from the connection pool'),{code:'P2024'}))
      .mockRejectedValueOnce(new Error('pgBouncer password auth failed during failover'));

    const backoffWindows = [30_000, 120_000, 600_000];
    for(let i=0;i<3;i++){
      await customWorker.tick();
      expect(blockSpy).not.toHaveBeenCalled();
      expect((await f.states())[0]).toMatchObject({messageId:m.id,state:'pending'});
      // Immediate retry inside backoff window must be skipped without re-invoking claimMailState.
      const callsAfterFail = claimSpy.mock.calls.length;
      await customWorker.tick();
      expect(claimSpy.mock.calls.length).toBe(callsAfterFail);
      vi.setSystemTime(Date.now()+backoffWindows[i]);
    }
    expect(onError).toHaveBeenCalledTimes(3);
    expect(onError).toHaveBeenNthCalledWith(1,'MAIL_STATE_CLAIM_FAILED');
    expect(onError).toHaveBeenNthCalledWith(2,'MAIL_STATE_CLAIM_FAILED');
    expect(onError).toHaveBeenNthCalledWith(3,'MAIL_STATE_CLAIM_FAILED');
    expect(f.box.flags).toBe(0);

    // Once the transient DB error clears and the backoff window elapses, the next tick claims and syncs normally.
    claimSpy.mockRestore();
    await customWorker.tick();
    expect(await f.states()).toEqual([]);
    expect(f.box.flags).toBe(1);
    expect(f.box.boxes.INBOX[0].starred).toBe(true);
  });

  it('returns silently without blocking or reporting error when claimMailState throws during graceful shutdown (signal.aborted)',async()=>{
    const {MistMailStateWorker}=await import('./stateWorker');
    const f=await fixture(),m=await f.message();
    await f.worker.stop();
    const repo=f.app.locals.mistRepository;
    const onError=vi.fn();
    const customWorker=new MistMailStateWorker(repo,(f.worker as any).mail,{localActor:f.local.actorForProfile,onError});
    workers.push(customWorker);
    vi.spyOn(customWorker,'wake').mockImplementation(()=>{});
    customWorker.start();

    await f.command('email.flag',{id:m.id,flag:'read',value:true});
    let releaseClaim!:()=>void;
    let enteredClaim!:()=>void;
    const claimStarted=new Promise<void>(resolve=>{enteredClaim=resolve;});
    const blockSpy=vi.spyOn(repo,'blockUnclaimedMailState');
    const claimSpy=vi.spyOn(repo,'claimMailState').mockImplementationOnce(async()=>{
      enteredClaim();
      await new Promise<void>(resolve=>{releaseClaim=resolve;});
      throw new MistApiError('FORBIDDEN','shutdown teardown',403);
    });

    const ticking=customWorker.tick();
    await claimStarted;
    const stopping=customWorker.stop();
    releaseClaim();
    await Promise.all([ticking,stopping]);

    expect(blockSpy).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect((await f.states())[0]).toMatchObject({messageId:m.id,state:'pending'});

    // A fresh worker after restart picks up the still-pending job and completes it.
    claimSpy.mockRestore();
    const restarted=new MistMailStateWorker(repo,(f.worker as any).mail,{localActor:f.local.actorForProfile,onError});
    workers.push(restarted);
    vi.spyOn(restarted,'wake').mockImplementation(()=>{});
    restarted.start();
    await restarted.tick();
    expect(await f.states()).toEqual([]);
    expect(f.box.boxes.INBOX[0].seen).toBe(true);
  });

  it('still blocks an unclaimed job on definitive authorization/configuration failures when not shutting down',async()=>{
    const {MistMailStateWorker}=await import('./stateWorker');
    const f=await fixture(),m=await f.message();
    await f.worker.stop();
    const repo=f.app.locals.mistRepository;
    const onError=vi.fn();
    const customWorker=new MistMailStateWorker(repo,(f.worker as any).mail,{localActor:f.local.actorForProfile,onError});
    workers.push(customWorker);
    vi.spyOn(customWorker,'wake').mockImplementation(()=>{});
    customWorker.start();

    await f.command('email.flag',{id:m.id,flag:'starred',value:true});
    const blockSpy=vi.spyOn(repo,'blockUnclaimedMailState');
    vi.spyOn(repo,'claimMailState').mockRejectedValueOnce(new MistApiError('MAIL_CREDENTIAL_MISSING','请先绑定邮箱凭据',422));

    await customWorker.tick();
    expect(blockSpy).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect((await f.states())[0]).toMatchObject({messageId:m.id,state:'blocked'});
  });

  it('W88-Fix-E P1-3: enforces bounded exponential backoff (30s -> 2m -> 10m -> 30m) without starving healthy jobs and clears on stop()',async()=>{
    const {MistMailStateWorker}=await import('./stateWorker');
    let now=Date.parse('2026-11-01T01:00:00Z');
    const makeJob=(id:string)=>({id,workspaceId:'ws-1',accountId:'acc-1',messageId:'msg-'+id,source:1,sourceHash:'h',operation:{kind:'flag',flag:'read',value:true},authority:{userId:'u-1',roles:[],permissions:[],departmentIds:[],authorizationLoaded:true}}) as any;
    const jobs=[makeJob('bad'),makeJob('good')];
    const claimed:string[]=[];
    let badShouldFail=true;
    const repo={
      dueMailState:vi.fn(async(_now:number,take:number,skipKeys?:ReadonlySet<string>)=>jobs.filter(j=>!skipKeys?.has(j.id)).slice(0,take)),
      claimMailState:vi.fn(async(_prior:any,job:any)=>{
        claimed.push(job.id);
        if(job.id==='bad'&&badShouldFail)throw Object.assign(new Error('pool timeout'),{code:'P2024'});
        throw Object.assign(new Error('already claimed'),{code:'MAIL_STATE_CHANGED'});
      }),
      blockUnclaimedMailState:vi.fn(async()=>undefined),
    } as any;
    const onError=vi.fn();
    const worker=new MistMailStateWorker(repo,{} as any,{now:()=>now,onError});
    workers.push(worker);
    vi.spyOn(worker,'wake').mockImplementation(()=>{});
    worker.start();

    const count=(id:string)=>claimed.filter(x=>x===id).length;
    await worker.tick();
    expect(count('bad')).toBe(1);
    expect(count('good')).toBe(1);

    // Inside 30s window: bad skipped, good still scanned.
    now+=15_000;
    await worker.tick();
    expect(count('bad')).toBe(1);
    expect(count('good')).toBe(2);

    // Escalate 30s -> 2m -> 10m -> 30m.
    now+=15_000;
    await worker.tick();
    expect(count('bad')).toBe(2);
    now+=119_999;
    await worker.tick();
    expect(count('bad')).toBe(2);
    now+=1;
    await worker.tick();
    expect(count('bad')).toBe(3);
    now+=599_999;
    await worker.tick();
    expect(count('bad')).toBe(3);
    now+=1;
    await worker.tick();
    expect(count('bad')).toBe(4);
    now+=1_799_999;
    await worker.tick();
    expect(count('bad')).toBe(4);
    now+=1;
    await worker.tick();
    expect(count('bad')).toBe(5);

    // Verify bounded capacity cap (512 entries).
    for(let i=0;i<600;i++)(worker as any).recordBackoff('cap-'+i);
    expect((worker as any).backoff.size).toBe(512);

    await worker.stop();
    expect((worker as any).backoff.size).toBe(0);
    badShouldFail=false;
    expect(onError).toHaveBeenCalledTimes(5);
  });

  it('W88-Fix-E red-team: 50 backed-off state jobs do not starve 20 healthy jobs via skipKeys, capacity evicts expired first, and stop() race leaves empty backoff',async()=>{
    const {MistMailStateWorker}=await import('./stateWorker');
    const {dueMailState,MAIL_STATE_HASH,MAIL_STATE_PREFIX,MAIL_STATE_FIELD}=await import('./stateQueue');
    const now=Date.parse('2026-11-01T01:00:00Z');
    const rows:any[]=[];
    for(let i=0;i<70;i++){
      const id=i<50?`bad-${i}`:`good-${i-50}`;
      rows.push({
        id:`row-${i}`,
        workspaceId:'ws-starve',
        actorId:'u-1',
        inputHash:MAIL_STATE_HASH,
        requestId:MAIL_STATE_PREFIX+id,
        createdAt:new Date(now-(100-i)*1000),
        result:{
          revision:0,
          [MAIL_STATE_FIELD]:{
            schemaVersion:1,id,workspaceId:'ws-starve',accountId:`acc-${i}`,messageId:`msg-${i}`,
            phase:'pending',nextRunAt:now-1000,createdAt:new Date(now-(100-i)*1000).toISOString(),
            version:1,initiatorId:'u-1',source:1,sourceHash:'h',authorizedAt:now-1000,
            operation:{kind:'flag',flag:'read',value:true},
            authority:{userId:'u-1',roles:[],permissions:[],departmentIds:[],authorizationLoaded:true},
          },
        },
      });
    }
    const db={
      mistCommandReceipt:{
        findMany:vi.fn(async({where,take}:{where:any;take:number})=>{
          const cursorClause=where.AND.find((c:any)=>Array.isArray(c.OR)&&c.OR[0]?.createdAt?.gt)?.OR?.[0]?.createdAt?.gt as Date|undefined;
          const filtered=cursorClause?rows.filter(r=>r.createdAt.getTime()>cursorClause.getTime()):rows;
          return filtered.slice(0,take);
        }),
      },
    };
    const skip=new Set(Array.from({length:50},(_,i)=>`bad-${i}`));
    const healthy=await dueMailState(db,now,2,{createdAt:new Date(0).toISOString(),id:''},skip);
    expect(healthy.map(j=>j.id)).toEqual(['good-0','good-1']);

    // Capacity bound evicts expired entries before active ones.
    const worker=new MistMailStateWorker({dueMailState:vi.fn(async()=>[])} as any,{} as any,{now:()=>now});
    workers.push(worker);
    vi.spyOn(worker,'wake').mockImplementation(()=>{});
    worker.start();
    const map:Map<string,{attempts:number;retryAt:number}>=(worker as any).backoff;
    for(let i=0;i<256;i++)map.set(`exp-${i}`,{attempts:1,retryAt:now-1});
    for(let i=0;i<256;i++)map.set(`act-${i}`,{attempts:1,retryAt:now+60_000});
    (worker as any).recordBackoff('new-1');
    expect(map.size).toBe(257);
    expect(map.has('exp-0')).toBe(false);
    expect(map.has('act-0')).toBe(true);
    expect(map.has('new-1')).toBe(true);

    // stop() waits for in-flight failing claim and leaves backoff empty.
    let release!:()=>void;
    let entered!:()=>void;
    const started=new Promise<void>(r=>{entered=r;});
    const raceWorker=new MistMailStateWorker(
      {
        dueMailState:vi.fn(async()=>[{id:'race-1',workspaceId:'ws-1',accountId:'acc-1',messageId:'m-1',source:1,sourceHash:'h',operation:{kind:'flag',flag:'read',value:true},authority:{userId:'u-1',roles:[],permissions:[],departmentIds:[],authorizationLoaded:true}}]),
        claimMailState:vi.fn(async()=>{entered();await new Promise<void>(r=>{release=r;});throw Object.assign(new Error('pool timeout'),{code:'P2024'});}),
        blockUnclaimedMailState:vi.fn(async()=>undefined),
      } as any,
      {} as any,
      {now:()=>now,onError:vi.fn()},
    );
    vi.spyOn(raceWorker,'wake').mockImplementation(()=>{});
    raceWorker.start();
    const ticking=raceWorker.tick();
    await started;
    const stopping=raceWorker.stop();
    release();
    await Promise.all([ticking,stopping]);
    expect((raceWorker as any).backoff.size).toBe(0);
  });

  it('W109 scans mailStateRecords via monotonic id cursor pagination, preserves createdAt order, skips corrupt rows, and fails closed on bad cursors or scan overflow',async()=>{
    const {mailStateRecords,MAIL_STATE_HASH,MAIL_STATE_PREFIX,MAIL_STATE_FIELD}=await import('./stateQueue');
    const ws='00000000-0000-4000-8000-000000000010';
    const baseMs=Date.parse('2026-11-01T00:00:00.000Z');
    const makeRow=(index:number,corrupt=false)=>{
      const id=`00000000-0000-4000-8000-${String(index).padStart(12,'0')}`;
      // createdAt 故意与 id 反序，验证扫描后仍按 createdAt 升序输出
      const createdAt=new Date(baseMs+(300-index)*1000).toISOString();
      return {
        id,
        workspaceId:ws,
        requestId:MAIL_STATE_PREFIX+id,
        actorId:corrupt?'wrong-actor':'u-1',
        inputHash:MAIL_STATE_HASH,
        result:{
          revision:0,
          [MAIL_STATE_FIELD]:{
            schemaVersion:1,
            id,
            workspaceId:ws,
            accountId:'acc-1',
            messageId:'msg-'+index,
            source:1,
            sourceHash:'h',
            initiatorId:'u-1',
            authority:{userId:'u-1',roles:[],permissions:[],departmentIds:[],authorizationLoaded:true},
            authorizedAt:baseMs,
            operation:{kind:'flag',flag:'read',value:true},
            phase:'pending',
            version:1,
            createdAt,
            nextRunAt:0,
            failures:0,
          },
        },
      };
    };

    const rows=Array.from({length:235},(_,i)=>makeRow(i+1,i===10));
    const calls:any[]=[];
    const pagedDb={
      mistCommandReceipt:{
        findMany:async(args:any)=>{
          calls.push(args);
          const gt=args.where?.id?.gt;
          const filtered=gt?rows.filter(r=>r.id>gt):rows;
          return filtered.slice(0,args.take);
        },
      },
    };
    const warnSpy=vi.spyOn(console,'warn').mockImplementation(()=>{});
    try{
      const result=await mailStateRecords(pagedDb,ws);
      expect(result).toHaveLength(234);
      expect(calls).toHaveLength(2);
      expect(calls[0]).toMatchObject({orderBy:{id:'asc'},take:200,select:{id:true,workspaceId:true,requestId:true,actorId:true,inputHash:true,result:true}});
      expect(calls[1].where.id).toEqual({gt:rows[199].id});
      expect(result[0].messageId).toBe('msg-235');
      expect(result[result.length-1].messageId).toBe('msg-1');
    }finally{
      warnSpy.mockRestore();
    }

    // 重复/停滞游标 fail-closed（独立错误码 MAIL_STATE_SCAN_LIMIT）
    await expect(mailStateRecords({mistCommandReceipt:{findMany:async()=>[makeRow(1),makeRow(1)]}},ws)).rejects.toMatchObject({code:'MAIL_STATE_SCAN_LIMIT',status:503});

    // 恰好 50 * 200 条且 probe 为空时正常放行；probe 非空时 fail-closed 抛 MAIL_STATE_SCAN_LIMIT
    let pageSeq=0;
    const makeFullPageDb=(hasExtra:boolean)=>({
      mistCommandReceipt:{
        findMany:async(args:any)=>{
          if(args.take===1)return hasExtra?[{id:'ffffffff-ffff-4fff-8fff-ffffffffffff'}]:[];
          const start=pageSeq*200;
          pageSeq++;
          return Array.from({length:200},(_,i)=>makeRow(start+i+1));
        },
      },
    });
    pageSeq=0;
    const exactMax=await mailStateRecords(makeFullPageDb(false),ws);
    expect(exactMax).toHaveLength(10_000);
    pageSeq=0;
    await expect(mailStateRecords(makeFullPageDb(true),ws)).rejects.toMatchObject({code:'MAIL_STATE_SCAN_LIMIT',status:503});

    // 10,500 条（21 个员工邮箱 × 500）场景下：pendingMailFields 与 email.purge 逃生路径不被全 workspace 上限阻断
    const {pendingMailFields,enqueueMailState}=await import('./stateQueue');
    const targetAcc='acc-21';
    const targetMsg='msg-target-1';
    const targetRow=makeRow(10_501);
    targetRow.result[MAIL_STATE_FIELD].accountId=targetAcc;
    targetRow.result[MAIL_STATE_FIELD].messageId=targetMsg;
    targetRow.result[MAIL_STATE_FIELD].createdAt='invalid-date';
    const scopedCalls:any[]=[];
    let supersededCount=0;
    const liveDb={
      mistCommandReceipt:{
        findMany:async(args:any)=>{
          scopedCalls.push(args);
          expect(args.where.workspaceId).toBe(ws);
          if(args.where.AND?.length){
            const matchesMsg=JSON.stringify(args.where.AND).includes(targetMsg);
            const matchesAcc=JSON.stringify(args.where.AND).includes(targetAcc);
            if(matchesMsg||matchesAcc)return args.where.id?.gt?[]:[structuredClone(targetRow)];
          }
          return[];
        },
        findUnique:async()=>structuredClone(targetRow),
        updateMany:async()=>{supersededCount++;return{count:1};},
      },
    };
    const pending=await pendingMailFields(liveDb,ws,undefined,{accountId:targetAcc,messageIds:[targetMsg]});
    expect(pending).toEqual({[targetMsg]:['read']});
    expect(scopedCalls[0].where.workspaceId).toBe(ws);
    expect(scopedCalls[0].where.AND).toBeTruthy();

    await enqueueMailState(
      liveDb,
      {id:ws,state:{email:{accounts:[{id:targetAcc,sourceGeneration:1,credentialSet:true}],messages:[{id:targetMsg,accountId:targetAcc,folder:'trash',remote:{folder:'Trash',uid:1,uidValidity:1},source:1}]}} as any},
      {email:{accounts:[{id:targetAcc,sourceGeneration:1,credentialSet:true}],messages:[]}} as any,
      {type:'email.purge',payload:{ids:[targetMsg]}},
      {userId:'u-1',roles:[],permissions:[],departmentIds:[],authorizationLoaded:true} as any,
      {userId:'u-1',roles:[],permissions:[],departmentIds:[],authorizationLoaded:true} as any,
      baseMs,
    );
    expect(supersededCount).toBe(1);

    // 即使目标账号/无过滤条件自身超过 50 页（10,200 条），pendingMailFields 也不抛 503
    let bigPage=0;
    const hugeTargetDb={
      mistCommandReceipt:{
        findMany:async()=>{
          if(bigPage>=51)return[];
          const start=bigPage*200;
          bigPage++;
          return Array.from({length:200},(_,i)=>makeRow(start+i+1));
        },
      },
    };
    const hugePending=await pendingMailFields(hugeTargetDb,ws,undefined,{accountId:'acc-1'});
    expect(Object.keys(hugePending)).toHaveLength(10_200);
  });
});
