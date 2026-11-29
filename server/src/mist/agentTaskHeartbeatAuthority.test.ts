import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { applyMistCommand, createMistState, mistCommandPermission } from '../shared/mistWorkspace';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { createAgentDelegation } from './agentDelegation';
import { SERVICE_KEY_HEADER } from './agentIdentities';
import { TASK_CONTROL_HEADER, TASK_HEADER, taskRecord } from './agentTasks';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { createMistRouter } from './route';

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'task-heartbeat-authority-')); });
afterEach(async () => { await rm(directory, {recursive:true,force:true}); });

class CompanyDatabase extends MemoryMistDatabase {
  override $transaction<T>(run:(db:any)=>Promise<T>):Promise<T> {
    return super.$transaction(db => {
      const findUnique = db.mistWorkspace.findUnique;
      db.mistWorkspace.findUnique = async (query:{ where:{id?:string}; select?:Record<string,boolean> }) => {
        const {where,select} = query;
        if (!where.id) return findUnique(query);
        const row = await db.mistWorkspace.findFirst({where});
        if (!row || !select) return row;
        return Object.fromEntries(Object.keys(select).filter(key=>select[key]).map(key=>[key,row[key]]));
      };
      return run(db);
    });
  }
}

async function setup() {
  const db = new CompanyDatabase();
  const auth = testAuthority();
  const companyId = randomUUID(), workspaceId = randomUUID();
  const actor: TokenPayload = {userId:'demo-sales',displayName:'业务员',roles:[],departmentIds:[],companyId,authorizationLoaded:true};
  auth.users.set(actor.userId, {active:true,permissions:['users:write','ai:chat','orders:read']});
  db.companyMembers.push({companyId,userId:actor.userId,status:'active'}, {companyId,userId:'another-user',status:'active'});

  const state = createMistState({id:randomUUID,now:'2026-11-01T00:00:00Z',actorName:'业务员'} as any,'demo');
  const [selected, other] = state.orders;
  selected.ownerId = actor.userId;
  other.ownerId = 'another-user';
  other.customerId = state.customers.find(customer => customer.ownerId !== actor.userId)!.id;
  db.workspaces.set(workspaceId,{id:workspaceId,companyId,ownerId:'boss',name:'模拟公司',slug:'company@'+companyId,
    revision:0,state,createdAt:new Date(),updatedAt:new Date()});

  const repository = new MistRepository(db,{createMistState,applyMistCommand,mistCommandPermission},new MistPrivateFiles(directory),auth.authorize);
  const delegation = createAgentDelegation({rootSecret:()=> 'test-task-heartbeat-authority',resolve:()=>actor});
  const app = express();
  app.use(express.json());
  app.use('/api/mist',createMistRouter({repository,delegation,authenticate:(req,_res,next)=>{
    (req as express.Request & {actor:TokenPayload}).actor=actor;
    next();
  }}));
  const client = request(app), base='/api/mist/workspaces/'+workspaceId;
  const identityId = randomUUID();
  await client.post(base+'/agent-identities').send({id:identityId,name:'订单助理',ownerId:actor.userId,mode:'read'}).expect(201);
  const serviceKey = (await client.post(base+'/agent-identities/'+identityId+'/issue')
    .send({requestId:randomUUID(),version:1}).expect(200)).body.token;
  const sample = '旧交期核对记录';
  const task = (await client.post(base+'/agent-tasks').send({identityId,requestId:randomUUID(),name:'核对交期',instructions:sample})
    .expect(201)).body.item;
  const taskPath = base+'/agent-tasks/'+task.id;
  const stored = async () => (await taskRecord(db,workspaceId,task.id)).value;
  const removeSourceAccess = async () => {
    const current = db.workspaces.get(workspaceId).state.orders.find((order:{id:string}) => order.id === selected.id);
    current.ownerId = other.ownerId;
    current.customerId = other.customerId;
    const visible = await repository.get(actor,workspaceId);
    expect(visible.state.orders.some(order=>order.id===selected.id)).toBe(false);
    expect(await repository.getAgentTask(actor,workspaceId,task.id)).toMatchObject({contentRestricted:true,instructions:''});
  };
  return {client,workspaceId,orderId:selected.id,serviceKey,taskPath,task,sample,stored,removeSourceAccess};
}

it('only returns and renews a company execution heartbeat while its observed record is visible', async () => {
  const f = await setup();
  const executionKey = (await f.client.post(f.taskPath+'/claim').set(SERVICE_KEY_HEADER,f.serviceKey)
    .send({requestId:randomUUID(),workerId:'heartbeat-test'}).expect(200)).body.token;
  const read = await f.client.post('/api/mist/mcp').set(TASK_HEADER,executionKey).set('X-Bambook-Task-Operation',randomUUID())
    .send({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'bambook_get',arguments:{workspaceId:f.workspaceId,type:'order',id:f.orderId}}})
    .expect(200);
  expect(read.body.result.structuredContent.object.id).toBe(f.orderId);
  const beat = (sequence:number) => f.client.post(f.taskPath+'/heartbeat').set(TASK_HEADER,executionKey).send({sequence});
  const initial = await beat(1).expect(200);
  expect(initial.body.item).toMatchObject({state:'running',instructions:f.sample});
  const before = await f.stored();
  expect(before.lease?.sequence).toBe(1);
  expect(before.sources).toEqual(expect.arrayContaining([expect.objectContaining({path:'orders',id:f.orderId})]));
  await beat(1).expect(200);
  expect(await f.stored()).toEqual(before);

  await f.removeSourceAccess();
  for (const sequence of [1,2]) {
    const denied = await beat(sequence).expect(403);
    expect(denied.body.error.code).toBe('AGENT_TASK_SCOPE_CHANGED');
    expect(denied.body).not.toHaveProperty('item');
  }
  expect(await f.stored()).toEqual(before);
});

it('only pulses a running company MCP task while its observed record is visible', async () => {
  const f = await setup();
  const controlKey = (await f.client.post(f.taskPath+'/issue').send({requestId:randomUUID(),version:f.task.version})
    .expect(200)).body.token;
  const mcp = () => f.client.post('/api/mist/mcp').set(TASK_CONTROL_HEADER,controlKey);
  const init = await mcp().send({jsonrpc:'2.0',id:1,method:'initialize',
    params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'heartbeat-test',version:'1'}}}).expect(200);
  const session = init.get('Mcp-Session-Id')!;
  const inSession = () => mcp().set('Mcp-Session-Id',session);
  const ping = () => inSession().send({jsonrpc:'2.0',id:3,method:'ping'});
  await ping().expect(200);
  expect((await f.stored()).lease).toBeUndefined();
  const read = await inSession().send({jsonrpc:'2.0',id:2,method:'tools/call',
    params:{name:'bambook_get',arguments:{type:'order',id:f.orderId}}}).expect(200);
  expect(read.body.result.structuredContent.object.id).toBe(f.orderId);
  const sequence = (await f.stored()).lease!.sequence;
  await ping().expect(200);
  const before = await f.stored();
  expect(before.lease?.sequence).toBe(sequence+1);

  await f.removeSourceAccess();
  const denied = await ping().expect(403);
  expect(denied.body.error.code).toBe('AGENT_TASK_SCOPE_CHANGED');
  expect(await f.stored()).toEqual(before);
});
