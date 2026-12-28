// @vitest-environment jsdom
import React,{act} from 'react';import {createRoot,type Root} from 'react-dom/client';import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {getByRole,getAllByRole,getByLabelText,getByText,queryByRole} from '@testing-library/dom';import {MistRoot} from '../../../../components/mist';
const seam=vi.hoisted(()=>({api:vi.fn(),copy:vi.fn(),identity:'A',userId:'A'}));
vi.mock('../runtime/auth',()=>({useMistSession:()=>({sessionKey:seam.identity,user:{id:seam.userId}})}));
vi.mock('../runtime/workspace',()=>({mistApiRequest:(...args:any[])=>seam.api(...args),useMistWorkspace:()=>({workspace:{id:'workspace'}})}));
import {AgentConnections,agentConnectionEndpoint,agentClientConfig} from './AgentConnections';
let host:HTMLDivElement,root:Root;
const row=(version=1,state='active')=>({id:'connection',name:'采购助手',mode:'read',state,version,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+7200000).toISOString()});
const page=()=>({items:[row()],canConnect:true,nextCursor:null});
const paint=()=>root.render(<MistRoot><AgentConnections/></MistRoot>);
const flush=async()=>{await act(async()=>{await Promise.resolve();await Promise.resolve();});};
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;vi.clearAllMocks();seam.identity='A';seam.userId='A';localStorage.clear();sessionStorage.clear();Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:seam.copy.mockResolvedValue(undefined)}});host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
it('only copies HTTP business endpoints and does not invent a destination for packaged file origins',()=>{
 expect(agentConnectionEndpoint('null')).toBeNull();expect(agentConnectionEndpoint('file:///app/index.html')).toBeNull();expect(agentConnectionEndpoint('https://company.example/path')).toBeNull();expect(agentConnectionEndpoint('https://company.example')).toBe('https://company.example/api/mist/mcp');
});
it('creates through the real API contract, masks credentials and copies a usable remote MCP configuration',async()=>{
 seam.api.mockImplementation((url:string,init:any)=>Promise.resolve(init?.method==='POST'?{connection:row(),delegation:{token:'private-test-token',expiresAt:row().expiresAt}}:page()));
 act(paint);await flush();await act(async()=>getByRole(host,'button',{name:'新建连接'}).click());
 await act(async()=>{const input=getByLabelText(document.body,'连接名称') as HTMLInputElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'本机 MCP');input.dispatchEvent(new Event('input',{bubbles:true}));});
 await act(async()=>getByRole(document.body,'button',{name:'创建连接'}).click());await flush();
 const secret=getByLabelText(document.body,'连接凭据',{selector:'input'}) as HTMLInputElement;expect(secret.type).toBe('password');expect(secret.value).toBe('private-test-token');expect(document.body.textContent).not.toContain('private-test-token');
 await act(async()=>getByRole(document.body,'button',{name:'复制配置'}).click());const endpoint=new URL('/api/mist/mcp',location.origin).href;expect(seam.copy.mock.calls[0][0]).toBe(`claude mcp add --transport http bambook ${endpoint} --header "Authorization: Bearer private-test-token"`);
 await act(async()=>getAllByRole(document.body,'button',{name:'关闭',exact:true})[1].click());await act(async()=>getByRole(document.body,'button',{name:'确认关闭',exact:true}).click());expect(queryByRole(document.body,'dialog')).toBeNull();expect(document.body.innerHTML).not.toContain('private-test-token');expect(JSON.stringify(localStorage)).not.toContain('private-test-token');
});
it('retries a renewal with the same request id and version after an unknown network outcome',async()=>{
 let attempt=0;seam.api.mockImplementation((url:string,init:any)=>{if(init?.method!=='POST')return Promise.resolve(page());if(++attempt===1)return Promise.reject(new Error('网络超时'));return Promise.resolve({connection:row(2),delegation:{token:'rotated-token',expiresAt:row().expiresAt}});});
 act(paint);await flush();await act(async()=>getByRole(host,'button',{name:'续签',exact:true}).click());await act(async()=>getByRole(document.body,'button',{name:'确认续签'}).click());await flush();expect(document.body.textContent).toContain('网络超时');
 await act(async()=>getByRole(document.body,'button',{name:'确认续签'}).click());await flush();
 const posts=seam.api.mock.calls.filter(([,init])=>init?.method==='POST');expect(posts).toHaveLength(2);expect(posts[0][1].body).toBe(posts[1][1].body);expect(JSON.parse(posts[0][1].body).version).toBe(1);
});
it('discards an old-account credential response after account switching',async()=>{
 let finish!:(value:any)=>void;const delayed=new Promise(resolve=>finish=resolve);seam.api.mockImplementation((url:string,init:any)=>init?.method==='POST'?delayed:Promise.resolve(page()));
 act(paint);await flush();await act(async()=>getByRole(host,'button',{name:'续签',exact:true}).click());await act(async()=>getByRole(document.body,'button',{name:'确认续签'}).click());
 seam.identity='B';seam.userId='B';act(paint);await flush();await act(async()=>finish({connection:row(2),delegation:{token:'old-account-secret',expiresAt:row().expiresAt}}));await flush();
 expect(queryByRole(document.body,'dialog',{name:'连接凭据'})).toBeNull();expect(document.body.innerHTML).not.toContain('old-account-secret');
});
it('requires explicit revocation and displays terminal state without showing a credential',async()=>{
 let revoked=false;seam.api.mockImplementation((url:string,init:any)=>{if(init?.method==='POST'){revoked=true;return Promise.resolve({connection:row(2,'revoked')});}return Promise.resolve({...page(),items:[row(revoked?2:1,revoked?'revoked':'active')]});});
 act(paint);await flush();await act(async()=>getByRole(host,'button',{name:'撤销',exact:true}).click());expect(seam.api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(0);
 await act(async()=>getByRole(document.body,'button',{name:'确认撤销'}).click());await flush();expect(getByText(host,'已撤销')).toBeTruthy();expect(queryByRole(host,'button',{name:'续签',exact:true})).toBeNull();expect(queryByRole(document.body,'dialog')).toBeNull();
});

it('gives each client its own config, all sending the credential as a Bearer token with explicit HTTP transport',()=>{
 const url='https://bambook.example/api/mist/mcp';
 expect(agentClientConfig('claude-code',url,'tok')).toBe('claude mcp add --transport http bambook https://bambook.example/api/mist/mcp --header "Authorization: Bearer tok"');
 expect(agentClientConfig('codex',url,'tok')).toBe('[mcp_servers.bambook]\nurl = "https://bambook.example/api/mist/mcp"\nhttp_headers = { "Authorization" = "Bearer tok" }');
 expect(JSON.parse(agentClientConfig('cursor',url,'tok'))).toEqual({mcpServers:{bambook:{type:'http',url,headers:{Authorization:'Bearer tok'}}}});
 expect(JSON.parse(agentClientConfig('json',url,'tok'))).toEqual({mcpServers:{bambook:{type:'http',url,headers:{Authorization:'Bearer tok'}}}});
});

it('builds explicit HTTP MCP client configs for long-lived service keys using x-bambook-agent-key without Authorization',()=>{
 const url='https://bambook.example/api/mist/mcp';
 expect(agentClientConfig('claude-code',url,'bma1_key','agent-key')).toBe('claude mcp add --transport http bambook https://bambook.example/api/mist/mcp --header "x-bambook-agent-key: bma1_key"');
 expect(agentClientConfig('codex',url,'bma1_key','agent-key')).toBe('[mcp_servers.bambook]\nurl = "https://bambook.example/api/mist/mcp"\nhttp_headers = { "x-bambook-agent-key" = "bma1_key" }');
 expect(JSON.parse(agentClientConfig('cursor',url,'bma1_key','agent-key'))).toEqual({mcpServers:{bambook:{type:'http',url,headers:{'x-bambook-agent-key':'bma1_key'}}}});
 expect(JSON.parse(agentClientConfig('json',url,'bma1_key','agent-key'))).toEqual({mcpServers:{bambook:{type:'http',url,headers:{'x-bambook-agent-key':'bma1_key'}}}});
});

it('shows 连接读取失败 without claiming an empty list and preserves retry',async()=>{
  seam.api.mockRejectedValueOnce(new Error('本机读回暂不可用')).mockResolvedValueOnce({...page(),items:[]});
  act(paint);await flush();
  expect(host.textContent).toContain('连接读取失败');
  expect(host.textContent).not.toContain('暂无 Agent 连接');
  await act(async()=>getByRole(host,'button',{name:'重试',exact:true}).click());await flush();
  expect(host.textContent).toContain('暂无 Agent 连接');
  expect(seam.api.mock.calls.every(([,init])=>!init?.method||init.method==='GET')).toBe(true);
});

it('unlocks creation form inputs after an explicit 422 validation error so the user can edit and retry', async () => {
  seam.api.mockImplementation((_url: string, init: any) =>
    init?.method === 'POST'
      ? Promise.reject(Object.assign(new Error('连接名称重复'), { status: 422 }))
      : Promise.resolve(page()),
  );
  act(paint); await flush();
  await act(async () => getByRole(host, 'button', { name: '新建连接' }).click());
  const input = getByLabelText(document.body, '连接名称') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '重复名');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => getByRole(document.body, 'button', { name: '创建连接' }).click());
  await flush();
  expect(document.body.textContent).toContain('连接名称重复');
  expect((getByLabelText(document.body, '连接名称') as HTMLInputElement).disabled).toBe(false);
});

it('blocks dismissal while busy and confirms before discarding an issued connection token via Escape or backdrop', async () => {
  let finish!: (value: any) => void;
  const pending = new Promise(resolve => { finish = resolve; });
  seam.api.mockImplementation((_url: string, init: any) => init?.method === 'POST' ? pending : Promise.resolve(page()));
  act(paint); await flush();
  await act(async () => getByRole(host, 'button', { name: '新建连接' }).click());
  const input = getByLabelText(document.body, '连接名称') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '防护连接');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    getByRole(document.body, 'button', { name: '创建连接' }).click();
    getByRole(document.body, 'button', { name: '创建连接' }).click();
  });
  expect(seam.api.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(getByRole(document.body, 'dialog', { name: '新建 Agent 连接' })).toBeTruthy();
  await act(async () => finish({ connection: row(), delegation: { token: 'guarded-conn-token', expiresAt: row().expiresAt } }));
  await flush();
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(getByRole(document.body, 'dialog', { name: '关闭连接凭据？' })).toBeTruthy();
  expect((getByLabelText(document.body, '连接凭据', { selector: 'input' }) as HTMLInputElement).value).toBe('guarded-conn-token');
  await act(async () => getByRole(document.body, 'button', { name: '确认关闭' }).click());
  expect(queryByRole(document.body, 'dialog', { name: '连接凭据' })).toBeNull();
});
