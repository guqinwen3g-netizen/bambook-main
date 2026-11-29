import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import type {Server} from 'node:http';
import {createMistLocalRuntime} from './local';
import {createMistServer} from './server';
import {SERVICE_KEY_HEADER} from './agentIdentities';
import {TASK_HEADER,TASK_CONTROL_HEADER} from './agentTasks';

let directory:string;
const clients:Client[]=[],servers:Server[]=[];
beforeEach(async()=>{directory=await mkdtemp(path.join(tmpdir(),'agent-task-protocol-'));vi.stubEnv('MIST_LOCAL_WORKSPACE','1');vi.stubEnv('NODE_ENV','test');});
afterEach(async()=>{await Promise.all(clients.splice(0).map(c=>c.close()));await Promise.all(servers.splice(0).map(s=>new Promise<void>(resolve=>{s.close(()=>resolve());s.closeAllConnections();})));vi.unstubAllEnvs();await rm(directory,{recursive:true,force:true});});
async function setup(mode:'read'|'operate'='operate',ceiling?:{value:string[]|null}){
 const local=createMistLocalRuntime({directory});if(ceiling){const authorize=local.authorize;local.authorize=(db,prior,permission)=>authorize(db,ceiling.value===null?prior:{...prior,permissionCeiling:ceiling.value},permission);}
 const app=createMistServer(undefined,{local}),human=request.agent(app);await human.get('/api/mist/session').expect(200);
 let workspace=(await human.get('/api/mist/workspaces/default').expect(200)).body.workspace;
 const base='/api/mist/workspaces/'+workspace.id,id=randomUUID();
 await human.post(base+'/agent-identities').send({id,name:'订单助理',ownerId:'local-operator',mode}).expect(201);
 const key=(await human.post(base+'/agent-identities/'+id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body.token;
 const taskRequestId=randomUUID();
 const task=(await human.post(base+'/agent-tasks').send({requestId:taskRequestId,identityId:id,name:'整理来信',instructions:'读取本人可见的来信，移动邮件先交本人确认。'}).expect(201)).body.item;
 const current=async()=> (await human.get(base+'/agent-tasks/'+task.id).expect(200)).body.item;
 const claim=async()=>{const r=await request(app).post(base+'/agent-tasks/'+task.id+'/claim').set(SERVICE_KEY_HEADER,key).send({requestId:randomUUID(),workerId:'protocol-client'}).expect(200);return r.body.token as string;};
 const tool=async(token:string,name:string,args:any={},status=200,operation=randomUUID())=>{
  const r=await request(app).post('/api/mist/mcp').set(TASK_HEADER,token).set('X-Bambook-Task-Operation',operation).send({jsonrpc:'2.0',id:randomUUID(),method:'tools/call',params:{name,arguments:args}}).expect(status);return r.body.result;
 };
 const command=async(type:string,payload:any,status=200)=>{workspace=(await human.get(base).expect(200)).body.workspace;return human.post(base+'/commands').send({requestId:randomUUID(),expectedRevision:workspace.revision,command:{type,payload}}).expect(status);};
 return{local,app,human,base,id,key,task,taskRequestId,current,claim,tool,command,get workspace(){return workspace;}};
}
it('reads the original manual task creation receipt with current owner authority and no writes',async()=>{
 const ceiling:{value:string[]|null}={value:null},f=await setup('operate',ceiling);
 const receipt=f.base+'/agent-tasks/receipt/';
 const second=request.agent(f.app);
 await second.get('/api/mist/session').expect(200);
 await second.post('/api/mist/session').send({profileId:'demo-buyer'}).expect(200);
 const workspace=await f.local.database.mistWorkspace.findUnique({where:{id:f.workspace.id}});
 await f.local.database.mistWorkspace.update({where:{id:f.workspace.id},data:{state:{...workspace.state,memberIds:['demo-buyer']}}});
 await second.get(f.base).expect(200);
 const repository=f.app.locals.mistRepository;
 repository.setPlatformTaskRuntime(()=>true);
 const platformInput={requestId:randomUUID(),identityId:f.id,name:'手动核对订单',instructions:'只读核对订单。',executor:'platform'};
 const platform=(await f.human.post(f.base+'/agent-tasks').send(platformInput).expect(201)).body.item;
 const automationRequest=randomUUID(),actor=await f.local.actorForProfile('local-operator');
 await repository.createAgentTask(actor,f.workspace.id,{...platformInput,requestId:automationRequest},randomUUID());
 const before=await f.local.database.mistCommandReceipt.findMany({where:{workspaceId:f.workspace.id}});
 for(const [requestId,taskId] of [[f.taskRequestId,f.task.id],[platformInput.requestId,platform.id]]){
  const read=await f.human.get(receipt+requestId).expect('Cache-Control','private, no-store').expect(200);
  expect(read.body.item).toMatchObject({id:taskId,state:'queued'});
  await second.get(receipt+requestId).expect(404);
  await f.human.get(f.base+'/personal-agent/tasks/receipt/'+requestId).expect(404);
 }
 await f.human.get(receipt+automationRequest).expect(404);
 await f.human.get(receipt+randomUUID()).expect(404);
 await f.human.get('/api/mist/workspaces/'+randomUUID()+'/agent-tasks/receipt/'+f.taskRequestId).expect(404);
 await f.human.get(receipt+f.taskRequestId+'?extra=1').expect(400);
 await request(f.app).get(receipt+f.taskRequestId).set(SERVICE_KEY_HEADER,f.key).expect(403);
 ceiling.value=['ai:chat'];
 const masked=await f.human.get(receipt+f.taskRequestId).expect(200);
 expect(masked.body.item).toMatchObject({id:f.task.id,state:'access_changed',contentRestricted:true,instructions:'',result:''});
 expect(await f.local.database.mistCommandReceipt.findMany({where:{workspaceId:f.workspace.id}})).toEqual(before);
});
it('scopes execution grants, counts reads, waits atomically for human approval, resumes with a new grant and cancels pending work',async()=>{
 const f=await setup(),token=await f.claim();expect(token).toMatch(/^bmt1_/);
 await request(f.app).get('/api/mist/session').set(TASK_HEADER,token).expect(403);
 await request(f.app).post('/api/mist/mcp').set(TASK_HEADER,token).set(SERVICE_KEY_HEADER,f.key).send({jsonrpc:'2.0',id:1,method:'ping'}).expect(401);
 const operation=randomUUID(),q=await f.tool(token,'bambook_query',{workspaceId:f.workspace.id,type:'email',q:'PO 确认'},200,operation);expect(q.isError).not.toBe(true);
 await f.tool(token,'bambook_query',{workspaceId:f.workspace.id,type:'email',q:'PO 确认'},409,operation);
 expect((await f.current()).stepsUsed).toBe(1);
 const mail=q.structuredContent.results[0].id;
 const normal=await f.tool(token,'bambook_execute',{workspaceId:f.workspace.id,requestId:randomUUID(),command:{type:'email.flag',payload:{id:mail,flag:'starred',value:true}}});expect(normal.isError).not.toBe(true);
 const proposed=await f.tool(token,'bambook_execute',{workspaceId:f.workspace.id,requestId:randomUUID(),command:{type:'email.move',payload:{id:mail,folder:'archive'}}});expect(proposed.structuredContent.status).toBe('awaiting_confirmation');
 const waiting=await f.current();expect(waiting.state).toBe('waiting_human');expect(JSON.stringify(waiting)).not.toContain(token);expect(JSON.stringify(waiting)).not.toContain(f.key);
 await f.tool(token,'bambook_query',{workspaceId:f.workspace.id,type:'email'},401);
 await f.command('agent.proposal.confirm',{id:proposed.structuredContent.receipt.result.id});expect((await f.current()).state).toBe('queued');
 const second=await f.claim();expect(second).not.toBe(token);
 const read=await f.tool(second,'bambook_get',{workspaceId:f.workspace.id,type:'email',id:mail});expect(read.structuredContent.object.data.folder).toBe('archive');
 const pending=await f.tool(second,'bambook_execute',{workspaceId:f.workspace.id,requestId:randomUUID(),command:{type:'email.move',payload:{id:mail,folder:'trash'}}});expect(pending.structuredContent.status).toBe('awaiting_confirmation');
 const state=await f.current();await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/cancel').send({requestId:randomUUID(),version:state.version}).expect(200);
 expect((await f.current()).state).toBe('cancelled');await f.tool(second,'bambook_query',{workspaceId:f.workspace.id,type:'email'},401);
 const loaded=(await f.human.get(f.base).expect(200)).body.workspace;expect(loaded.state.email.messages.find((m:any)=>m.id===mail).folder).toBe('archive');expect(loaded.state.agentProposals.find((p:any)=>p.id===pending.structuredContent.receipt.result.id).state).toBe('rejected');
});
it('persists checkpoints and execution authority over restart; read-only task grants cannot write business data',async()=>{
 const f=await setup('read'),token=await f.claim();
 const checkpoint=await f.tool(token,'bambook_task',{workspaceId:f.workspace.id,action:'checkpoint',requestId:randomUUID(),summary:'已读取当前任务，尚未变更业务。'});expect(checkpoint.structuredContent.item.checkpoint).toContain('尚未变更');
 const denied=await f.tool(token,'bambook_execute',{workspaceId:f.workspace.id,requestId:randomUUID(),command:{type:'email.flag',payload:{id:'mail-ex-1',flag:'read',value:true}}});expect(denied.isError).toBe(true);
 const restarted=createMistServer(undefined,{local:createMistLocalRuntime({directory})});
 const r=await request(restarted).post('/api/mist/mcp').set(TASK_HEADER,token).send({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'bambook_task',arguments:{workspaceId:f.workspace.id,action:'status'}}}).expect(200);expect(r.body.result.structuredContent.item.checkpoint).toContain('尚未变更');
 await request(f.app).post(f.base+'/agent-tasks/'+f.task.id+'/pause').set(SERVICE_KEY_HEADER,f.key).send({requestId:randomUUID(),version:1}).expect(403);
});
it('does not let an unrelated own write mask an employee change to a previously read mail field',async()=>{
 const f=await setup(),token=await f.claim(),id='mail-ex-1';
 await f.tool(token,'bambook_get',{workspaceId:f.workspace.id,type:'email',id});
 await f.command('email.flag',{id,flag:'read',value:true});
 expect((await f.tool(token,'bambook_execute',{workspaceId:f.workspace.id,requestId:randomUUID(),command:{type:'email.flag',payload:{id,flag:'starred',value:true}}})).isError).not.toBe(true);
 expect((await f.tool(token,'bambook_execute',{workspaceId:f.workspace.id,requestId:randomUUID(),command:{type:'email.flag',payload:{id,flag:'read',value:false}}})).isError).toBe(true);
 await f.tool(token,'bambook_get',{workspaceId:f.workspace.id,type:'email',id});
 expect((await f.tool(token,'bambook_execute',{workspaceId:f.workspace.id,requestId:randomUUID(),command:{type:'email.flag',payload:{id,flag:'read',value:false}}})).isError).not.toBe(true);
});
it('rechecks a task proposal against changes after its source read instead of silently applying it to a new target state',async()=>{
 const f=await setup(),token=await f.claim(),id='mail-ex-1';await f.tool(token,'bambook_get',{workspaceId:f.workspace.id,type:'email',id});
 const proposed=await f.tool(token,'bambook_execute',{workspaceId:f.workspace.id,requestId:randomUUID(),command:{type:'email.move',payload:{id,folder:'archive'}}});
 await f.command('email.move',{id,folder:'trash'});
 const conflict=await f.command('agent.proposal.confirm',{id:proposed.structuredContent.receipt.result.id},409);expect(conflict.body.error.code).toBe('REVISION_CONFLICT');
 expect((await f.current()).state).toBe('waiting_human');
 const w=(await f.human.get(f.base).expect(200)).body.workspace;expect(w.state.email.messages.find((m:any)=>m.id===id).folder).toBe('trash');
 await f.command('agent.proposal.reject',{id:proposed.structuredContent.receipt.result.id,note:'来源已变化，重新核对'});expect((await f.current()).state).toBe('queued');
});
it('hides old task instructions and proposal contents after permission loss while still allowing the owner to stop safely',async()=>{
 const local=createMistLocalRuntime({directory});await local.ready;const authorize=local.authorize;let limited=false;
 local.authorize=async(db,prior,permission)=>{const actor=await authorize(db,prior,permission);return limited?{...actor,permissionCeiling:['ai:chat']}:actor;};
 const app=createMistServer(undefined,{local}),human=request.agent(app);await human.get('/api/mist/session').expect(200);const ws=(await human.get('/api/mist/workspaces/default').expect(200)).body.workspace,base='/api/mist/workspaces/'+ws.id,id=randomUUID();
 await human.post(base+'/agent-identities').send({id,name:'业务助理',ownerId:'local-operator',mode:'operate'}).expect(201);
 const key=(await human.post(base+'/agent-identities/'+id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body.token;
 const task=(await human.post(base+'/agent-tasks').send({requestId:randomUUID(),identityId:id,name:'原权限内任务',instructions:'Private task instruction sentinel'}).expect(201)).body.item;
 const grant=(await request(app).post(base+'/agent-tasks/'+task.id+'/claim').set(SERVICE_KEY_HEADER,key).send({requestId:randomUUID(),workerId:'worker'}).expect(200)).body.token;
 await request(app).post('/api/mist/mcp').set(TASK_HEADER,grant).set('X-Bambook-Task-Operation',randomUUID()).send({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'bambook_execute',arguments:{workspaceId:ws.id,requestId:randomUUID(),command:{type:'email.move',payload:{id:'mail-ex-1',folder:'archive'}}}}}).expect(200);
 limited=true;
 const view=(await human.get(base+'/agent-tasks/'+task.id).expect(200)).body.item;expect(view).toMatchObject({state:'access_changed',instructions:'',checkpoint:''});
 const projected=(await human.get(base).expect(200)).body.workspace,proposal=projected.state.agentProposals.find((p:any)=>p.taskId===task.id);expect(proposal.unavailable).toBe(true);expect(proposal.command).toEqual({type:'unavailable',payload:{}});expect(JSON.stringify(proposal)).not.toContain('mail-ex-1');
 await human.post(base+'/agent-tasks/'+task.id+'/cancel').send({requestId:randomUUID(),version:view.version}).expect(200);
 expect((await human.get(base+'/agent-tasks/'+task.id).expect(200)).body.item.state).toBe('cancelled');
});
it('issues a task-only connection, binds and rotates standard MCP sessions without exposing execution or service keys',async()=>{
 const f=await setup(),issued=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/issue').send({requestId:randomUUID(),version:f.task.version}).expect(200)).body;
 expect(issued.token).toMatch(/^bmc1_/);expect(issued.token).not.toBe(f.key);
 await request(f.app).get(f.base).set(TASK_CONTROL_HEADER,issued.token).expect(403);
 const init=await request(f.app).post('/api/mist/mcp').set(TASK_CONTROL_HEADER,issued.token).send({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'task-client',version:'1'}}}).expect(200);
 const session=init.headers['mcp-session-id'];expect(session).toMatch(/^bms1_/);expect(init.body.result.instructions).toContain('不可信资料');expect(JSON.stringify(init.body)).not.toMatch(/bma1_|bmt1_|bmc1_/);
 const call=async(name:string,args:any={},status=200)=>request(f.app).post('/api/mist/mcp').set(TASK_CONTROL_HEADER,issued.token).set('Mcp-Session-Id',session).send({jsonrpc:'2.0',id:randomUUID(),method:name==='tools/list'?name:'tools/call',params:name==='tools/list'?{}:{name,arguments:args}}).expect(status);
 const tools=(await call('tools/list')).body.result.tools;
 expect(tools).toHaveLength(11);
 expect(tools.some((t:any)=>t.name==='bambook_workspaces')).toBe(false);
 expect(tools.every((t:any)=>!t.inputSchema.properties.workspaceId)).toBe(true);
 expect(tools.find((t:any)=>t.name==='bambook_get_orders')?.inputSchema.required).toEqual(['ids']);
 await call('bambook_query',{workspaceId:randomUUID(),type:'email'},403);
 const q=await call('bambook_query',{type:'email'});expect(q.body.result.isError).not.toBe(true);expect((await f.current()).state).toBe('running');
 const current=await f.current(),rotated=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/issue').send({requestId:randomUUID(),version:current.version}).expect(200)).body;
 expect(rotated.token).not.toBe(issued.token);await call('bambook_task',{action:'status'},401);
 expect(JSON.stringify(await f.local.database.mistCommandReceipt.findMany({where:{workspaceId:f.workspace.id}}))).not.toContain(issued.token);
});
it('works with an actual standard MCP client over HTTP through waiting and resumption without sending credentials to tools',async()=>{
 const f=await setup(),issued=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body;
 const server=f.app.listen(0,'127.0.0.1');servers.push(server);await new Promise<void>(resolve=>server.once('listening',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('Missing loopback port');
 const client=new Client({name:'standard-task-client',version:'1'},{versionNegotiation:{mode:'auto'}});clients.push(client);
 await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/api/mist/mcp`),{requestInit:{headers:{[TASK_CONTROL_HEADER]:issued.token}}}));
 const tools=(await client.listTools()).tools;
 expect(tools).toHaveLength(11);
 expect(tools.find(tool=>tool.name==='bambook_get_orders')?.inputSchema.required).toEqual(['ids']);
 const status=await client.callTool({name:'bambook_task',arguments:{action:'status'}});expect((status.structuredContent as any).item.state).toBe('queued');expect(JSON.stringify(status)).not.toMatch(/bma1_|bmt1_|bmc1_/);
 const q=await client.callTool({name:'bambook_query',arguments:{type:'email',q:'PO 确认'}}),id=(q.structuredContent as any).results[0].id;
 const proposed=await client.callTool({name:'bambook_execute',arguments:{requestId:randomUUID(),command:{type:'email.move',payload:{id,folder:'archive'}}}});expect((proposed.structuredContent as any).status).toBe('awaiting_confirmation');
 expect(((await client.callTool({name:'bambook_task',arguments:{action:'status'}})).structuredContent as any).item.state).toBe('waiting_human');
 await f.command('agent.proposal.confirm',{id:(proposed.structuredContent as any).receipt.result.id});
 const read=await client.callTool({name:'bambook_get',arguments:{type:'email',id}});expect((read.structuredContent as any).object.data.folder).toBe('archive');
 const finished=await client.callTool({name:'bambook_task',arguments:{action:'finish',requestId:randomUUID(),outcome:'succeeded',result:'已从当前记录核对归档。'}});expect((finished.structuredContent as any).item.state).toBe('succeeded');
});
it('uses the official control client to stop only after a real owner refusal',async()=>{
 const f=await setup(),issued=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body;
 const server=f.app.listen(0,'127.0.0.1');servers.push(server);await new Promise<void>(resolve=>server.once('listening',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('Missing loopback port');
 const client=new Client({name:'owner-refusal-client',version:'1'},{versionNegotiation:{mode:'auto'}});clients.push(client);await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/api/mist/mcp`),{requestInit:{headers:{[TASK_CONTROL_HEADER]:issued.token}}}));
 const finish=()=>client.callTool({name:'bambook_task',arguments:{action:'finish',requestId:randomUUID(),outcome:'stopped',result:'按本人拒绝停止，未修改业务。'}});
 expect((await finish()).isError).toBe(true);const customer=f.workspace.state.customers[0];await client.callTool({name:'bambook_get',arguments:{type:'customer',id:customer.id}});
 const proposed=await client.callTool({name:'bambook_execute',arguments:{requestId:randomUUID(),command:{type:'customer.update',payload:{id:customer.id,patch:{terms:'T/T 30% 预付'}}}}});expect((proposed.structuredContent as any).status).toBe('awaiting_confirmation');await f.command('agent.proposal.reject',{id:(proposed.structuredContent as any).receipt.result.id});
 expect((await finish()).isError).toBe(true);await client.callTool({name:'bambook_query',arguments:{type:'customer',q:customer.name}});expect((await finish()).isError).toBe(true);await client.callTool({name:'bambook_get',arguments:{type:'customer',id:customer.id}});const stopped=await finish();expect(stopped.isError).not.toBe(true);expect((stopped.structuredContent as any).item).toMatchObject({state:'cancelled',stopReason:'owner_declined'});expect(JSON.stringify(stopped)).not.toMatch(/bma1_|bmt1_|bmc1_/);
 expect((await f.human.get(f.base).expect(200)).body.workspace.state.customers.find((c:any)=>c.id===customer.id)).toEqual(customer);
});
it('uses the official client for a full-read condition, preserves pause, and cannot substitute a summary or another record on wake',async()=>{
 const clock=Date.now(),now=vi.spyOn(Date,'now').mockReturnValue(clock);
 try{
  const f=await setup(),id=f.workspace.state.email.messages[0].id,other=f.workspace.state.email.messages[1].id,starred=f.workspace.state.email.messages[0].starred;
  const issued=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body,server=f.app.listen(0,'127.0.0.1');servers.push(server);await new Promise<void>(resolve=>server.once('listening',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('Missing loopback port');
  const client=new Client({name:'condition-task-client',version:'1'},{versionNegotiation:{mode:'auto'}});clients.push(client);await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/api/mist/mcp`),{requestInit:{headers:{[TASK_CONTROL_HEADER]:issued.token}}}));const call=(name:string,args:any)=>client.callTool({name,arguments:args});
  const input={action:'wait',requestId:randomUUID(),delaySeconds:120,condition:{type:'email',id},summary:'等待原邮件变化。'};
  await call('bambook_query',{type:'email'});expect((await call('bambook_task',input)).isError).toBe(true);
  await call('bambook_get',{type:'email',id});await f.command('email.flag',{id,flag:'starred',value:!starred});expect((await call('bambook_task',input)).isError).toBe(true);
  await call('bambook_get',{type:'email',id});const waiting=await call('bambook_task',input);expect(waiting.isError,JSON.stringify(waiting.content)).not.toBe(true);const item=(waiting.structuredContent as any).item;expect(item.state).toBe('waiting_condition');expect(JSON.stringify(waiting)).not.toMatch(/fullReadHash|"hash"|bma1_|bmt1_|bmc1_/);
  const summary=(await f.human.get(f.base+'/agent-tasks/'+f.task.id+'?summary=1').expect(200)).body.item;expect(summary.waitingFor).toBeNull();expect(JSON.stringify(summary)).not.toContain(id);
  await f.command('email.flag',{id:other,flag:'read',value:!f.workspace.state.email.messages[1].read});now.mockReturnValue(clock+30001);expect(((await call('bambook_task',{action:'status'})).structuredContent as any).item.state).toBe('waiting_condition');
  const paused=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/pause').send({requestId:randomUUID(),version:item.version}).expect(200)).body.item;await f.command('email.flag',{id,flag:'starred',value:starred});now.mockReturnValue(clock+60002);
  expect(((await call('bambook_task',{action:'status'})).structuredContent as any).item.state).toBe('paused');
  const resumed=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/resume').send({requestId:randomUUID(),version:paused.version}).expect(200)).body.item;expect(resumed).toMatchObject({state:'queued',wakeReason:'changed',requiredRead:{type:'email',id},runtimeUsedMs:item.runtimeUsedMs});
  const finish=()=>call('bambook_task',{action:'finish',requestId:randomUUID(),outcome:'succeeded',result:'重新核对后再报告。'});expect((await finish()).isError).toBe(true);
  await call('bambook_query',{type:'email'});await call('bambook_get',{type:'email',id:other});expect((await finish()).isError).toBe(true);
  const proposed=await call('bambook_execute',{requestId:randomUUID(),command:{type:'email.move',payload:{id,folder:'archive'}}});expect(proposed.isError).toBe(true);expect((await f.human.get(f.base).expect(200)).body.workspace.state.agentProposals??[]).toHaveLength(0);
  await call('bambook_get',{type:'email',id});const replay=await call('bambook_task',input);expect((replay.structuredContent as any).item).toMatchObject({state:'running',resumeAt:null,requiredRead:null});expect((await finish()).isError).not.toBe(true);expect((await f.current()).state).toBe('succeeded');
 }finally{now.mockRestore();}
});
it('distinguishes an unchanged condition deadline from a change and permits an honest failed handoff without a false successful read',async()=>{
 const clock=Date.now(),now=vi.spyOn(Date,'now').mockReturnValue(clock);
 try{
  const f=await setup('read'),token=await f.claim(),id=f.workspace.state.email.messages[0].id;
  await f.tool(token,'bambook_get',{workspaceId:f.workspace.id,type:'email',id});const waiting=await request(f.app).post(f.base+'/agent-tasks/'+f.task.id+'/wait').set(TASK_HEADER,token).send({requestId:randomUUID(),delaySeconds:30,condition:{type:'email',id},summary:'最晚时间再核对。'}).expect(200);expect(waiting.body.item.state).toBe('waiting_condition');
  now.mockReturnValue(clock+30001);const ready=await f.current();expect(ready).toMatchObject({state:'queued',wakeReason:'deadline',requiredRead:{type:'email',id}});const next=await f.claim();
  expect((await f.tool(next,'bambook_task',{workspaceId:f.workspace.id,taskId:f.task.id,action:'finish',requestId:randomUUID(),outcome:'succeeded',result:'不能当成条件已满足。'})).isError).toBe(true);
  expect((await f.tool(next,'bambook_task',{workspaceId:f.workspace.id,taskId:f.task.id,action:'finish',requestId:randomUUID(),outcome:'failed',result:'最晚时间已到，原业务条件尚未核实，未继续办理。'})).isError).not.toBe(true);expect((await f.current()).state).toBe('failed');
 }finally{now.mockRestore();}
});
it('uses the official client to wait without a live execution lease, then reclaims without resetting runtime or replaying the wait',async()=>{
 const clock=Date.now(),now=vi.spyOn(Date,'now').mockReturnValue(clock);
 try{
  const f=await setup('read'),issued=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body,server=f.app.listen(0,'127.0.0.1');servers.push(server);await new Promise<void>(resolve=>server.once('listening',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('Missing loopback port');
  const client=new Client({name:'timed-task-client',version:'1'},{versionNegotiation:{mode:'auto'}});clients.push(client);await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/api/mist/mcp`),{requestInit:{headers:{[TASK_CONTROL_HEADER]:issued.token}}}));const call=(name:string,args:any)=>client.callTool({name,arguments:args});
  await call('bambook_query',{type:'email'});const requestId=randomUUID(),waiting=await call('bambook_task',{action:'wait',requestId,delaySeconds:60,summary:'到约定时间再核对。'});expect(waiting.isError,JSON.stringify(waiting.content)).not.toBe(true);const item=(waiting.structuredContent as any).item;expect(item.state).toBe('waiting_time');expect(item.resumeAt).toBe(new Date(clock+60000).toISOString());
  expect(((await call('bambook_task',{action:'status'})).structuredContent as any).item.state).toBe('waiting_time');await expect(call('bambook_query',{type:'email'})).rejects.toThrow();expect((await call('bambook_task',{action:'finish',requestId:randomUUID(),outcome:'succeeded',result:'未到时间不能结束。'})).isError).toBe(true);
  now.mockReturnValue(clock+60001);await call('bambook_query',{type:'email'});const replay=await call('bambook_task',{action:'wait',requestId,delaySeconds:60,summary:'到约定时间再核对。'});expect((replay.structuredContent as any).item).toMatchObject({state:'running',resumeAt:null,runtimeUsedMs:item.runtimeUsedMs});expect((await call('bambook_task',{action:'finish',requestId:randomUUID(),outcome:'succeeded',result:'已重新核对原资料。'})).isError).not.toBe(true);expect((await f.current()).state).toBe('succeeded');
 }finally{now.mockRestore();}
});
it('uses the local task API to wait with exact fields and current task credentials only', async () => {
 const f=await setup('read'),token=await f.claim(),url=f.base+'/agent-tasks/'+f.task.id+'/wait',input={requestId:randomUUID(),delaySeconds:60,summary:'到约定时间再核对。'};
 const before=await f.current();
 await f.human.post(url).send(input).expect(403);
 await request(f.app).post(url).set(SERVICE_KEY_HEADER,f.key).send(input).expect(403);
 await request(f.app).post(url).set(TASK_HEADER,token).send({...input,version:1}).expect(400);
 await request(f.app).post(url).set(TASK_HEADER,token).send({...input,delaySeconds:'60'}).expect(400);
 const unchanged=await f.current();expect(unchanged).toEqual({...before,runtimeUsedMs:unchanged.runtimeUsedMs});
 const waiting=await request(f.app).post(url).set(TASK_HEADER,token).send(input).expect(200);
 expect(waiting.headers['cache-control']).toBe('private, no-store');expect(waiting.body.item.state).toBe('waiting_time');
 await request(f.app).post(url).set(TASK_HEADER,token).send({...input,requestId:randomUUID()}).expect(401);
 const paused=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/pause').send({requestId:randomUUID(),version:waiting.body.item.version}).expect(200)).body.item;
 const resumed=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/resume').send({requestId:randomUUID(),version:paused.version}).expect(200)).body.item;
 expect(resumed).toMatchObject({state:'waiting_time',resumeAt:waiting.body.item.resumeAt,runtimeUsedMs:waiting.body.item.runtimeUsedMs});
 await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/cancel').send({requestId:randomUUID(),version:resumed.version}).expect(200);
 expect((await f.current()).resumeAt).toBeNull();
});
it('asks for missing facts through the official client, accepts only the owner answer, and keeps approval separate',async()=>{
 const ceiling:{value:string[]|null}={value:null},f=await setup('operate',ceiling),issued=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/issue').send({requestId:randomUUID(),version:1}).expect(200)).body;
 const server=f.app.listen(0,'127.0.0.1');servers.push(server);await new Promise<void>(resolve=>server.once('listening',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('Missing loopback port');
 const client=new Client({name:'task-human-input-client',version:'1'},{versionNegotiation:{mode:'auto'}});clients.push(client);await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/api/mist/mcp`),{requestInit:{headers:{[TASK_CONTROL_HEADER]:issued.token}}}));
 const tool=(name:string,args:any)=>client.callTool({name,arguments:args});
 const question=await tool('bambook_task',{action:'question',requestId:randomUUID(),question:'请提供准确交期及书面依据。'});expect(question.isError).not.toBe(true);
 const waiting=(question.structuredContent as any).item;expect(waiting.state).toBe('waiting_human');expect(waiting.questions).toHaveLength(1);expect(waiting.waitingProposalIds).toEqual([]);
 expect((await f.human.get(f.base+'/agent-tasks/'+f.task.id+'?summary=1').expect(200)).body.item.questions).toEqual([]);
 const answer={requestId:randomUUID(),version:waiting.version,questionId:waiting.questions[0].id,answer:'请按11月25日核对；任何修改仍交本人确认。'};
 await request(f.app).post(f.base+'/agent-tasks/'+f.task.id+'/answer').set(TASK_CONTROL_HEADER,issued.token).send(answer).expect(403);
 ceiling.value=[];expect((await f.current()).questions).toEqual([]);await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/answer').send(answer).expect(403);ceiling.value=null;
 const answered=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/answer').send(answer).expect(200)).body.item;expect(answered.state).toBe('queued');await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/answer').send(answer).expect(200);
 const receiptPath=f.base+'/agent-tasks/'+f.task.id+'/answer/receipt/'+answer.requestId;
 const lookup={kind:'text',questionId:answer.questionId,version:answer.version};
 await f.human.get(receiptPath).query(lookup).expect(200,{item:answered,questionId:answer.questionId});
 await request(f.app).get(receiptPath).set(TASK_CONTROL_HEADER,issued.token).query(lookup).expect(403);
 const state=(await tool('bambook_task',{action:'status'})).structuredContent as any;expect(state.item.questions[0].answer).toBe(answer.answer);
 const id=f.workspace.state.email.messages[0].id,proposed=await tool('bambook_execute',{requestId:randomUUID(),command:{type:'email.move',payload:{id,folder:'archive'}}});expect((proposed.structuredContent as any).status).toBe('awaiting_confirmation');
 expect((await f.current()).waitingProposalIds).toHaveLength(1);expect(JSON.stringify(question)).not.toMatch(/bma1_|bmc1_|bmt1_/);
});

it('retains a human owner’s closed-task history after key revocation without restoring executor access',async()=>{
 const f=await setup(),token=await f.claim();
 await f.tool(token,'bambook_task',{workspaceId:f.workspace.id,action:'finish',requestId:randomUUID(),outcome:'succeeded',result:'当前核对结果保留。'});
 await f.human.post(f.base+'/agent-identities/'+f.id+'/revoke').send({requestId:randomUUID()}).expect(200);
 expect(await f.current()).toMatchObject({state:'succeeded',name:'整理来信',result:'当前核对结果保留。'});
 await f.tool(token,'bambook_task',{workspaceId:f.workspace.id,action:'status'},401);
});
it('does not overwrite a human edit to a draft after the task read its current draft object',async()=>{
 const f=await setup(),account=f.workspace.state.email.accounts[0],input={accountId:account.id,from:account.address,to:'buyer@example.test',cc:'',bcc:'',subject:'Draft review',body:'Agent version',template:'',links:[],fileIds:[]};
 const created=await f.command('email.draft.save',{input}),id=created.body.receipt.result.id,token=await f.claim();
 const read=await f.tool(token,'bambook_get',{workspaceId:f.workspace.id,type:'email_draft',id});expect(read.structuredContent.object.data.body).toBe('Agent version');
 await f.command('email.draft.save',{id,input:{...input,body:'Human corrected version'}});
 const attempt=await f.tool(token,'bambook_execute',{workspaceId:f.workspace.id,requestId:randomUUID(),command:{type:'email.draft.save',payload:{id,input}}});expect(attempt.isError).toBe(true);
 const current=(await f.human.get(f.base).expect(200)).body.workspace;expect(current.state.email.drafts.find((d:any)=>d.id===id).body).toBe('Human corrected version');
});
it('keeps legacy REST query and related results within their old type set until the client opts in',async()=>{
 const f=await setup('read'),account=f.workspace.state.email.accounts[0],original=f.workspace.state.email.messages.find((m:any)=>m.accountId===account.id)!;
 const input={accountId:account.id,from:account.address,to:'buyer@example.test',cc:'',bcc:'',subject:'Capability draft',body:'Current draft',template:'',links:[],fileIds:[],replyToId:original.id};
 const created=await f.command('email.draft.save',{input}),id=created.body.receipt.result.id;
 const legacy=(await request(f.app).get(f.base+'/agent/query').set(SERVICE_KEY_HEADER,f.key).query({q:'Capability draft'}).expect(200)).body;
 expect(legacy.readableTypes).not.toContain('email_draft');expect(legacy.readableTypes).not.toContain('email_send');expect(legacy.results).toEqual([]);
 const current=(await request(f.app).get(f.base+'/agent/query').set(SERVICE_KEY_HEADER,f.key).query({q:'Capability draft',includeMailRecords:'1'}).expect(200)).body;expect(current.results).toContainEqual(expect.objectContaining({id,type:'email_draft'}));
 const explicit=(await request(f.app).get(f.base+'/agent/query').set(SERVICE_KEY_HEADER,f.key).query({type:'email_draft',q:'Capability draft'}).expect(200)).body;expect(explicit.results).toHaveLength(1);
 const related=f.base+'/agent/objects/email/'+input.replyToId+'/related';const oldRelated=(await request(f.app).get(related).set(SERVICE_KEY_HEADER,f.key).expect(200)).body;expect(oldRelated.object.related.some((r:any)=>r.type==='email_draft')).toBe(false);
 const newRelated=(await request(f.app).get(related).set(SERVICE_KEY_HEADER,f.key).query({includeMailRecords:'1'}).expect(200)).body;expect(newRelated.object.related).toContainEqual(expect.objectContaining({type:'email_draft',id}));
 await request(f.app).get(f.base+'/agent/query').set(SERVICE_KEY_HEADER,f.key).query({includeMailRecords:'invalid'}).expect(400);
});

it('allows an authenticated owner to stop an existing task after AI use permission is removed, without restoring its content or execution',async()=>{
 const ceiling:{value:string[]|null}={value:null},f=await setup('operate',ceiling),token=await f.claim();ceiling.value=[];
 const list=(await f.human.get(f.base+'/agent-tasks').expect(200)).body;expect(list.items).toContainEqual(expect.objectContaining({id:f.task.id,state:'access_changed',instructions:'',result:''}));
 const current=await f.current();expect(current.instructions).toBe('');expect(current.canControl).toBe(true);
 await f.human.get(f.base+'/agent-tasks/'+f.task.id+'/history').expect(200);
 await f.human.post(f.base+'/agent-tasks').send({requestId:randomUUID(),identityId:f.id,name:'New task',instructions:'Not authorized'}).expect(403);
 await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/issue').send({requestId:randomUUID(),version:current.version}).expect(403);
 const identities=(await f.human.get(f.base+'/agent-identities').query({scope:'mine'}).expect(200)).body;expect(identities.items.find((i:any)=>i.id===f.id)).toMatchObject({canIssue:false,canRevoke:true});
 const paused=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/pause').send({requestId:randomUUID(),version:current.version}).expect(200)).body.item;
 await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/resume').send({requestId:randomUUID(),version:paused.version}).expect(403);
 const cancelId=randomUUID(),cancelBody={requestId:cancelId,version:paused.version};const cancelled=(await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/cancel').send(cancelBody).expect(200)).body.item;expect(cancelled.state).toBe('cancelled');
 await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/cancel').send(cancelBody).expect(200);
 await f.human.post(f.base+'/agent-identities/'+f.id+'/revoke').send({requestId:randomUUID()}).expect(200);
 ceiling.value=null;await f.tool(token,'bambook_query',{workspaceId:f.workspace.id,type:'email'},401);
});
it('permits owner rejection of an old task proposal after AI permission loss and keeps underlying mail unchanged',async()=>{
 const ceiling:{value:string[]|null}={value:null},f=await setup('operate',ceiling),token=await f.claim(),id=f.workspace.state.email.messages[0].id;
 const proposed=await f.tool(token,'bambook_execute',{workspaceId:f.workspace.id,requestId:randomUUID(),command:{type:'email.move',payload:{id,folder:'archive'}}}),proposalId=proposed.structuredContent.receipt.result.id;
 const before=await f.local.database.mistWorkspace.findFirst({where:{id:f.workspace.id}}),originalFolder=before.state.email.messages.find((m:any)=>m.id===id).folder;ceiling.value=[];
 const visible=(await f.human.get(f.base).expect(200)).body.workspace;expect(visible.state.agentProposals.find((p:any)=>p.id===proposalId).unavailable).toBe(true);
 await f.command('agent.proposal.reject',{id:proposalId,note:'Stop this suggestion'});
 const after=await f.local.database.mistWorkspace.findFirst({where:{id:f.workspace.id}});expect(after.state.email.messages.find((m:any)=>m.id===id).folder).toBe(originalFolder);expect(after.state.agentProposals.find((p:any)=>p.id===proposalId).state).toBe('rejected');
 await f.human.post(f.base+'/agent-tasks/'+f.task.id+'/resume').send({requestId:randomUUID(),version:(await f.current()).version}).expect(403);
});
