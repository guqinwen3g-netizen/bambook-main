import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import request from 'supertest';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import path from 'node:path';
import {createMistLocalRuntime} from './local';import {createMistServer} from './server';
import type {MistPlatformTaskWorker} from './platformTaskWorker';
import {MistRepository} from './repository';
import {MistPrivateFiles} from './files';
import {testActor,testContract} from './__tests__/support';
import {CONVERSATION_HASH} from './agentConversations';

let directory:string;const workers:MistPlatformTaskWorker[]=[];
beforeEach(async()=>{directory=await mkdtemp(path.join(tmpdir(),'mist-agent-conversations-'));vi.stubEnv('MIST_LOCAL_WORKSPACE','1');vi.stubEnv('NODE_ENV','test');});
afterEach(async()=>{await Promise.all(workers.splice(0).map(w=>w.stop()));vi.unstubAllEnvs();await rm(directory,{recursive:true,force:true});});
async function human(app:any,profileId:string){const client=request.agent(app);await client.get('/api/mist/session').expect(200);await client.post('/api/mist/session').send({profileId}).expect(200);const workspace=(await client.get('/api/mist/workspaces/default').expect(200)).body.workspace;return{client,base:'/api/mist/workspaces/'+workspace.id};}

it('keeps conversation names and removals per person, and rejects bad input',async()=>{
 const local=createMistLocalRuntime({directory}),app=createMistServer(undefined,{local,agentTasks:{complete:async()=>'',tickMs:3_600_000,pulseMs:20}});workers.push(app.locals.platformTaskWorker as MistPlatformTaskWorker);
 const sales=await human(app,'demo-sales'),buyer=await human(app,'demo-buyer');
 const list=async(h:typeof sales)=>(await h.client.get(h.base+'/agent-conversations').expect(200)).body.items;
 expect(await list(sales)).toEqual([]);
 expect((await sales.client.put(sales.base+'/agent-conversations/c_0001abcd').send({title:'  交期核对 '}).expect(200)).body.item).toEqual({id:'c_0001abcd',title:'交期核对',updatedAt:expect.any(String)});
 await sales.client.put(sales.base+'/agent-conversations/legacy_1234-abcd').send({hidden:true}).expect(200);
 expect(await list(sales)).toEqual(expect.arrayContaining([{id:'c_0001abcd',title:'交期核对',updatedAt:expect.any(String)},{id:'legacy_1234-abcd',hidden:true,updatedAt:expect.any(String)}]));
 // 改名保留移除状态；标题为 null 恢复默认；取消移除且无标题时整条清掉
 await sales.client.put(sales.base+'/agent-conversations/legacy_1234-abcd').send({title:'旧对话'}).expect(200);
 expect((await list(sales)).find((c:any)=>c.id==='legacy_1234-abcd')).toEqual({id:'legacy_1234-abcd',title:'旧对话',hidden:true,updatedAt:expect.any(String)});
 await sales.client.put(sales.base+'/agent-conversations/legacy_1234-abcd').send({title:null,hidden:false}).expect(200);
 expect(await list(sales)).toEqual([{id:'c_0001abcd',title:'交期核对',updatedAt:expect.any(String)}]);
 // 别人看不到，也改不到本人的设置
 expect(await list(buyer)).toEqual([]);
 await buyer.client.put(buyer.base+'/agent-conversations/c_0001abcd').send({hidden:true}).expect(200);
 expect(await list(sales)).toEqual([{id:'c_0001abcd',title:'交期核对',updatedAt:expect.any(String)}]);
 // 无效输入
 await sales.client.put(sales.base+'/agent-conversations/bad:id').send({title:'x'}).expect(400);
 await sales.client.put(sales.base+'/agent-conversations/c_0001abcd').send({title:'   '}).expect(400);
 await sales.client.put(sales.base+'/agent-conversations/c_0001abcd').send({title:'长'.repeat(61)}).expect(400);
 await sales.client.put(sales.base+'/agent-conversations/c_0001abcd').send({hidden:'yes'}).expect(400);
 await sales.client.put(sales.base+'/agent-conversations/c_0001abcd').send({ownerId:'demo-buyer'}).expect(400);
 await sales.client.put(sales.base+'/agent-conversations/c_0001abcd').send({}).expect(400);
});

it('bubbles P2002 out of the aborted tx so connectionTransaction retries cleanly instead of triggering 25P02, and does not swallow non-retryable DB errors',async()=>{
 const actor=testActor();
 const workspaceId='00000000-0000-4000-8000-000000000001';
 const workspaceRow={id:workspaceId,ownerId:actor.userId,companyId:null,slug:'default',name:'测试公司',revision:0,state:testContract.createMistState({now:'2026-11-01T00:00:00.000Z',actorName:actor.displayName!,id:()=>'id-1'},'empty'),createdAt:new Date('2026-11-01T00:00:00.000Z'),updatedAt:new Date('2026-11-01T00:00:00.000Z')};
 const receipts=new Map<string,any>();
 let txCount=0;
 let injectP2002=true;
 let injectFatal:Error|undefined;
 const fakeDb={
  $transaction:async(fn:(tx:any)=>Promise<any>)=>{
   const attempt=++txCount;
   let aborted=false;
   const assertAlive=()=>{if(aborted)throw Object.assign(new Error('current transaction is aborted, commands ignored until end of transaction block'),{code:'25P02'});};
   const tx={
    $queryRawUnsafe:async()=>{assertAlive();return[];},
    mistWorkspace:{
     findUnique:async()=>{assertAlive();return structuredClone(workspaceRow);},
     findFirst:async()=>{assertAlive();return structuredClone(workspaceRow);},
    },
    mistCommandReceipt:{
     findUnique:async({where}:any)=>{
      assertAlive();
      const key=`${where.workspaceId_requestId.workspaceId}:${where.workspaceId_requestId.requestId}`;
      return receipts.has(key)?structuredClone(receipts.get(key)):null;
     },
     create:async({data}:any)=>{
      assertAlive();
      if(injectFatal){aborted=true;throw injectFatal;}
      if(injectP2002){
       injectP2002=false;
       // 模拟并发事务已抢先提交同一用户的对话设置行，当前事务进入 aborted 状态
       receipts.set(`${data.workspaceId}:${data.requestId}`,{
        id:'existing-row-id',
        workspaceId:data.workspaceId,
        requestId:data.requestId,
        actorId:data.actorId,
        inputHash:CONVERSATION_HASH,
        expectedRevision:0,
        result:{
         revision:0,
         __agentConversations:{
          schemaVersion:1,
          workspaceId:data.workspaceId,
          ownerId:data.actorId,
          version:1,
          items:{c_0001abcd:{hidden:true,at:'2026-11-01T00:00:00.000Z'}},
         },
        },
       });
       aborted=true;
       throw Object.assign(new Error('Unique constraint failed'),{code:'P2002'});
      }
      receipts.set(`${data.workspaceId}:${data.requestId}`,structuredClone(data));
      return structuredClone(data);
     },
     updateMany:async({where,data}:any)=>{
      assertAlive();
      for(const [key,row] of receipts.entries()){
       if(row.id===where.id&&row.workspaceId===where.workspaceId&&row.inputHash===where.inputHash&&row.result?.__agentConversations?.version===where.result?.equals){
        receipts.set(key,{...row,result:structuredClone(data.result)});
        return{count:1};
       }
      }
      return{count:0};
     },
    },
   };
   expect(attempt).toBeLessThanOrEqual(3);
   return fn(tx);
  },
 };
 const repo=new MistRepository(fakeDb as any,testContract,new MistPrivateFiles(path.join(directory,'files')),async(_db,a)=>a);
 const saved=await repo.saveConversation(actor,workspaceId,'c_0001abcd',{title:'并发保存'});
 expect(saved).toEqual({id:'c_0001abcd',title:'并发保存',hidden:true,updatedAt:expect.any(String)});
 expect(txCount).toBe(2);

 // 非并发 DB 错误必须直接抛出且不得重试（只开 1 次事务）
 receipts.clear();
 txCount=0;
 injectFatal=Object.assign(new Error('connection terminated unexpectedly'),{code:'08006'});
 await expect(repo.saveConversation(actor,workspaceId,'c_0002abcd',{title:'断连'})).rejects.toMatchObject({code:'08006'});
 expect(txCount).toBe(1);
});

it('fails fast with 409 CONFLICT when updateMany affects 0 rows instead of re-reading stale Serializable snapshot (W159)',async()=>{
 const actor=testActor();
 const workspaceId='00000000-0000-4000-8000-000000000001';
 const workspaceRow={id:workspaceId,ownerId:actor.userId,companyId:null,slug:'default',name:'测试公司',revision:0,state:testContract.createMistState({now:'2026-11-01T00:00:00.000Z',actorName:actor.displayName!,id:()=>'id-1'},'empty'),createdAt:new Date('2026-11-01T00:00:00.000Z'),updatedAt:new Date('2026-11-01T00:00:00.000Z')};
 const findUnique=vi.fn(async({where}:any)=>({
  id:'row-1',
  workspaceId:where.workspaceId_requestId.workspaceId,
  requestId:where.workspaceId_requestId.requestId,
  actorId:actor.userId,
  inputHash:CONVERSATION_HASH,
  expectedRevision:0,
  result:{
   revision:0,
   __agentConversations:{schemaVersion:1,workspaceId,ownerId:actor.userId,version:1,items:{}},
  },
 }));
 const updateMany=vi.fn(async()=>({count:0}));
 const fakeDb={
  $transaction:async(fn:(tx:any)=>Promise<any>)=>fn({
   mistWorkspace:{findFirst:async()=>structuredClone(workspaceRow)},
   mistCommandReceipt:{findUnique,updateMany},
  }),
 };
 const repo=new MistRepository(fakeDb as any,testContract,new MistPrivateFiles(path.join(directory,'files-conflict')),async(_db,a)=>a);
 await expect(repo.saveConversation(actor,workspaceId,'c_0003abcd',{title:'冲突'})).rejects.toMatchObject({code:'CONFLICT',status:409});
 expect(findUnique).toHaveBeenCalledTimes(1);
 expect(updateMany).toHaveBeenCalledTimes(1);
});

it('W165 P2-7: retains hidden conversations separately from the 300-item title-only sliding window',async()=>{
 const actor=testActor();
 const workspaceId='00000000-0000-4000-8000-000000000002';
 const workspaceRow={id:workspaceId,ownerId:actor.userId,companyId:null,slug:'default',name:'测试公司',revision:0,state:testContract.createMistState({now:'2026-11-01T00:00:00.000Z',actorName:actor.displayName!,id:()=>'id-1'},'empty'),createdAt:new Date('2026-11-01T00:00:00.000Z'),updatedAt:new Date('2026-11-01T00:00:00.000Z')};
 const receipts=new Map<string,any>();
 const fakeDb={
  $transaction:async(fn:(tx:any)=>Promise<any>)=>fn({
   $queryRawUnsafe:async()=>[],
   mistWorkspace:{findUnique:async()=>structuredClone(workspaceRow),findFirst:async()=>structuredClone(workspaceRow)},
   mistCommandReceipt:{
    findUnique:async({where}:any)=>{
     const k=`${where.workspaceId_requestId.workspaceId}:${where.workspaceId_requestId.requestId}`;
     return receipts.has(k)?structuredClone(receipts.get(k)):null;
    },
    create:async({data}:any)=>{
     receipts.set(`${data.workspaceId}:${data.requestId}`,structuredClone(data));
     return structuredClone(data);
    },
    updateMany:async({where,data}:any)=>{
     for(const [k,row] of receipts.entries()){
      if(row.id===where.id&&row.workspaceId===where.workspaceId&&row.inputHash===where.inputHash&&row.result?.__agentConversations?.version===where.result?.path?.reduce((o:any,p:string)=>o?.[p],row.result)){
       receipts.set(k,{...row,result:structuredClone(data.result)});
       return{count:1};
      }
      if(row.id===where.id&&row.workspaceId===where.workspaceId&&row.inputHash===where.inputHash&&row.result?.__agentConversations?.version===where.result?.equals){
       receipts.set(k,{...row,result:structuredClone(data.result)});
       return{count:1};
      }
     }
     return{count:0};
    },
   },
  }),
 };
 const repo=new MistRepository(fakeDb as any,testContract,new MistPrivateFiles(path.join(directory,'files-hidden')),async(_db,a)=>a);
 vi.useFakeTimers();
 try{
  const base=Date.parse('2026-11-01T00:00:00.000Z');
  vi.setSystemTime(base);
  await repo.saveConversation(actor,workspaceId,'conv_hidden_01',{hidden:true});
  for(let i=0;i<310;i++){
   vi.setSystemTime(base+(i+1)*1000);
   await repo.saveConversation(actor,workspaceId,`conv_title_${String(i).padStart(3,'0')}`,{title:`标题${i}`});
  }
 }finally{
  vi.useRealTimers();
 }
 const {items}=await repo.listConversations(actor,workspaceId);
 expect(items.find(item=>item.id==='conv_hidden_01')).toEqual({id:'conv_hidden_01',hidden:true,updatedAt:'2026-11-01T00:00:00.000Z'});
 expect(items.filter(item=>!item.hidden)).toHaveLength(300);
 expect(items.find(item=>item.id==='conv_title_000')).toBeUndefined();
 expect(items.find(item=>item.id==='conv_title_309')).toEqual({id:'conv_title_309',title:'标题309',updatedAt:expect.any(String)});
});

it('W5-A P1-7 & P2-4: rejects control chars, persists createdAt, serializes concurrent saves without 409, and uses lightweight taskAccess on company workspaces',async()=>{
 const companyId='00000000-0000-4000-8000-000000000099';
 const workspaceId='00000000-0000-4000-8000-000000000003';
 const actor={...testActor(),companyId};
 const receipts=new Map<string,any>();
 let createdRowData:any=null;
 const workspaceSelectArgs:any[]=[];
 let forUpdateLocks=0;
 const fakeDb={
  $transaction:async(fn:(tx:any)=>Promise<any>)=>fn({
   $queryRawUnsafe:async(sql:string)=>{if(sql.includes('FOR UPDATE'))forUpdateLocks++;return[];},
   mistWorkspace:{
    findFirst:async(args:any)=>{
     workspaceSelectArgs.push(args?.select);
     return{id:workspaceId,companyId,ownerId:actor.userId};
    },
   },
   mistCommandReceipt:{
    findUnique:async({where}:any)=>{
     const k=`${where.workspaceId_requestId.workspaceId}:${where.workspaceId_requestId.requestId}`;
     return receipts.has(k)?structuredClone(receipts.get(k)):null;
    },
    create:async({data}:any)=>{
     createdRowData=structuredClone(data);
     receipts.set(`${data.workspaceId}:${data.requestId}`,structuredClone(data));
     return structuredClone(data);
    },
    updateMany:async({where,data}:any)=>{
     for(const [k,row] of receipts.entries()){
      if(row.id===where.id&&row.workspaceId===where.workspaceId&&row.inputHash===where.inputHash&&row.result?.__agentConversations?.version===where.result?.equals){
       receipts.set(k,{...row,result:structuredClone(data.result)});
       return{count:1};
      }
     }
     return{count:0};
    },
   },
  }),
 };
 const repo=new MistRepository(fakeDb as any,testContract,new MistPrivateFiles(path.join(directory,'files-w5')),async(_db,a)=>a);

 // 1) Control chars rejected (NUL, LF, TAB, DEL)
 for(const bad of ['含空字节\u0000标题','换行\n标题','制表\t标题','控制符\u007f标题']){
  await expect(repo.saveConversation(actor,workspaceId,'conv_ctrl_001',{title:bad})).rejects.toMatchObject({code:'INVALID_INPUT',status:400});
 }

 // 2) Concurrent rapid saves across different conversations succeed cleanly without 409, persist createdAt, and acquire FOR UPDATE
 const results=await Promise.all([
  repo.saveConversation(actor,workspaceId,'conv_conc_001',{title:'对话一'}),
  repo.saveConversation(actor,workspaceId,'conv_conc_002',{title:'对话二'}),
  repo.saveConversation(actor,workspaceId,'conv_conc_003',{hidden:true}),
 ]);
 expect(results).toHaveLength(3);
 expect(results.every(r=>typeof r.updatedAt==='string')).toBe(true);
 expect(createdRowData?.createdAt).toBeInstanceOf(Date);
 expect(forUpdateLocks).toBe(3);

 // 3) Lightweight taskAccess queries only metadata select (never state JSON)
 const listed=await repo.listConversations(actor,workspaceId);
 expect(listed.items).toHaveLength(3);
 expect(workspaceSelectArgs.every(sel=>sel&&!sel.state&&sel.id===true&&sel.companyId===true)).toBe(true);
});
