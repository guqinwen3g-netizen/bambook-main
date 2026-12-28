// @vitest-environment jsdom
import React,{act} from 'react';import {createRoot,type Root} from 'react-dom/client';import {beforeEach,afterEach,it,expect,vi} from 'vitest';import {getByRole,getByLabelText,queryByRole,getByText,getAllByRole} from '@testing-library/dom';
import {MistRoot} from '../../../../components/mist';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../services/interfaceLanguage';
const seam=vi.hoisted(()=>({api:vi.fn(),copy:vi.fn(),identity:'A',userId:'finance'}));
vi.mock('../runtime/auth',()=>({useMistSession:()=>({sessionKey:seam.identity,user:{id:seam.userId}})}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>({workspace:{id:'workspace'}}),mistApiRequest:(...args:any[])=>seam.api(...args)}));
import {AgentIdentities} from './AgentIdentities';
let host:HTMLDivElement,root:Root;
const row=(own=true)=>({id:'identity',name:'财务值守',ownerId:'finance',ownerName:'林舒',mode:'read',version:1,state:'pending',createdAt:new Date().toISOString(),canManage:!own,canIssue:own});
const page=(own=true)=>({items:[row(own)],canManage:!own,owners:own?[]:[{id:'finance',name:'林舒'}],nextCursor:null});
const paint=(management=false)=>root.render(<MistRoot><AgentIdentities management={management}/></MistRoot>);
const flush=async()=>{await act(async()=>{await Promise.resolve();await Promise.resolve();});};
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;vi.clearAllMocks();seam.identity='A';seam.userId='finance';localStorage.clear();Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:seam.copy.mockResolvedValue(undefined)}});host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
it('lets the real owner issue a long credential and copy only the Agent-key authentication scheme',async()=>{
 const expiresAt=new Date(Date.now()+90*86400000).toISOString();seam.api.mockImplementation((url:string,init:any)=>Promise.resolve(init?.method==='POST'?{identity:{...row(),state:'active',version:2,expiresAt},token:'private-long-key'}:page()));
 act(()=>paint());await flush();await act(async()=>getByRole(host,'button',{name:'启用凭据',exact:true}).click());expect(seam.api.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(0);
 await act(async()=>getByRole(document.body,'button',{name:'生成长期密钥'}).click());await flush();
 const field=getByLabelText(document.body,'长期密钥',{selector:'input'}) as HTMLInputElement;expect(field.type).toBe('password');expect(field.value).toBe('private-long-key');expect(document.body.textContent).not.toContain('private-long-key');
 await act(async()=>getByRole(document.body,'button',{name:'复制配置'}).click());const config=JSON.parse(seam.copy.mock.calls[0][0]);expect(config.mcpServers.bambook.type).toBe('http');expect(config.mcpServers.bambook.headers).toEqual({'x-bambook-agent-key':'private-long-key'});expect(JSON.stringify(config)).not.toContain('Authorization');
 const select=getByLabelText(document.body,'客户端') as HTMLSelectElement;
 await act(async()=>{select.value='cursor';select.dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>getByRole(document.body,'button',{name:'复制配置'}).click());
 expect(JSON.parse(seam.copy.mock.calls[1][0]).mcpServers.bambook).toMatchObject({type:'http',headers:{'x-bambook-agent-key':'private-long-key'}});
 await act(async()=>{select.value='claude-code';select.dispatchEvent(new Event('change',{bubbles:true}));});
 await act(async()=>getByRole(document.body,'button',{name:'复制配置'}).click());
 expect(seam.copy.mock.calls[2][0]).toContain('claude mcp add --transport http bambook ');
 expect(seam.copy.mock.calls[2][0]).toContain('--header "x-bambook-agent-key: private-long-key"');
 await act(async()=>getAllByRole(document.body,'button',{name:'关闭',exact:true})[1].click());await act(async()=>getByRole(document.body,'button',{name:'确认关闭',exact:true}).click());expect(document.body.innerHTML).not.toContain('private-long-key');expect(JSON.stringify(sessionStorage)).not.toContain('private-long-key');
});
it('gives company managers configuration controls without an issue control for another owner',async()=>{
 seam.userId='admin';seam.api.mockResolvedValue(page(false));act(()=>paint(true));await flush();expect(getByRole(host,'button',{name:'新建Agent身份'})).toBeTruthy();expect(getByRole(host,'button',{name:'配置',exact:true})).toBeTruthy();expect(queryByRole(host,'button',{name:'启用凭据'})).toBeNull();expect(seam.api.mock.calls[0][0]).toContain('scope=company');
});
it('drops a delayed credential result after the logged-in user changes',async()=>{
 let finish!:(value:any)=>void;const slow=new Promise(resolve=>finish=resolve);seam.api.mockImplementation((url:string,init:any)=>init?.method==='POST'?slow:Promise.resolve(page()));
 act(()=>paint());await flush();await act(async()=>getByRole(host,'button',{name:'启用凭据',exact:true}).click());await act(async()=>getByRole(document.body,'button',{name:'生成长期密钥'}).click());
 seam.identity='B';seam.userId='other';act(()=>paint());await flush();await act(async()=>finish({identity:{...row(),expiresAt:new Date(Date.now()+86400000).toISOString()},token:'old-owner-secret'}));await flush();expect(queryByRole(document.body,'dialog',{name:'长期Agent凭据'})).toBeNull();expect(document.body.innerHTML).not.toContain('old-owner-secret');
});
it('makes inactive states explicit instead of claiming that a background Agent is running',async()=>{
 seam.api.mockResolvedValue({...page(),items:[{...row(),state:'disabled',canIssue:false}]});act(()=>paint());await flush();expect(getByText(host,'已停用')).toBeTruthy();expect(queryByRole(host,'button',{name:'启用凭据'})).toBeNull();expect(host.textContent).not.toContain('运行中');
});
it('shows lifecycle history without implying that a revoked key is enabled',async()=>{
 seam.api.mockImplementation((url:string)=>Promise.resolve(url.includes('/history')?{items:[{action:'revoked',actor:{id:'finance',name:'林舒'},at:new Date().toISOString(),version:3,ownerId:'finance',ownerName:'林舒',mode:'read',enabled:true}],nextCursor:null}:page()));
 act(()=>paint());await flush();await act(async()=>getByRole(host,'button',{name:'操作记录',exact:true}).click());await flush();
 const dialog=getByRole(document.body,'dialog',{name:'操作记录'});expect(getByText(dialog,'撤销密钥 · 林舒')).toBeTruthy();expect(dialog.textContent).not.toContain('身份启用');expect(dialog.textContent).not.toContain('长期密钥');
});
it('lets the owner revoke an issued key after AI access is lost without exposing issuance',async()=>{
 const lost={...row(),state:'invalid',canManage:false,canIssue:false,canRevoke:true,activatedAt:'2026-11-01T00:00:00Z',expiresAt:'2027-01-30T00:00:00Z'};
 seam.api.mockImplementation((url:string,init:any)=>Promise.resolve(init?.method==='POST'?{identity:{...lost,state:'revoked',canRevoke:false}}:{...page(),items:[lost]}));
 act(()=>paint());await flush();expect(queryByRole(host,'button',{name:'轮换密钥'})).toBeNull();expect(queryByRole(host,'button',{name:'启用凭据'})).toBeNull();
 await act(async()=>getByRole(host,'button',{name:'撤销',exact:true}).click());await flush();await act(async()=>getByRole(document.body,'button',{name:'确认撤销'}).click());await flush();
 const writes=seam.api.mock.calls.filter(([,init])=>init?.method==='POST');expect(writes).toHaveLength(1);expect(writes[0][0]).toMatch(/\/agent-identities\/identity\/revoke$/);expect(JSON.parse(writes[0][1].body)).toEqual({requestId:expect.any(String),version:1});
});

it('shows Agent身份读取失败 without claiming an empty list and preserves retry',async()=>{
  seam.api.mockRejectedValueOnce(new Error('本机读回暂不可用')).mockResolvedValueOnce({...page(),items:[]});
  act(()=>paint());await flush();
  expect(host.textContent).toContain('Agent身份读取失败');
  expect(host.textContent).not.toContain('暂无分配给你的Agent身份');
  await act(async()=>getByRole(host,'button',{name:'重试',exact:true}).click());await flush();
  expect(host.textContent).toContain('暂无分配给你的Agent身份');
  expect(seam.api.mock.calls.every(([,init])=>!init?.method||init.method==='GET')).toBe(true);
});

it('exposes accessible Switch ariaLabel when configuring and protects one-time credentials from Escape/backdrop dismissal',async()=>{
  seam.userId='admin';
  seam.api.mockResolvedValue(page(false));
  act(()=>paint(true));await flush();
  await act(async()=>getByRole(host,'button',{name:'配置',exact:true}).click());
  expect(getByRole(document.body,'switch',{name:'启用Agent身份'})).toBeTruthy();

  // 提交中阻塞 close() 与重复提交
  let finish!:(value:any)=>void;
  const pending=new Promise(resolve=>{finish=resolve;});
  seam.api.mockImplementation((_url:string,init:any)=>init?.method==='POST'?pending:Promise.resolve(page(false)));
  await act(async()=>{
    getByRole(document.body,'button',{name:'保存'}).click();
    getByRole(document.body,'button',{name:'保存'}).click();
  });
  expect(seam.api.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
  await act(async()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));});
  expect(queryByRole(document.body,'dialog',{name:'配置Agent身份'})).toBeTruthy();
  await act(async()=>finish({identity:{...row(false),version:2}}));await flush();

  // 长期密钥弹窗 Escape / 遮罩点击需二次确认，不直接丢弃密钥
  seam.userId='finance';
  const expiresAt=new Date(Date.now()+86400000).toISOString();
  seam.api.mockImplementation((_url:string,init:any)=>Promise.resolve(init?.method==='POST'?{identity:{...row(),state:'active',version:2,expiresAt},token:'secret-guard-key'}:page()));
  act(()=>paint(false));await flush();
  await act(async()=>getByRole(host,'button',{name:'启用凭据',exact:true}).click());
  await act(async()=>getByRole(document.body,'button',{name:'生成长期密钥'}).click());await flush();
  await act(async()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));});
  expect(getByRole(document.body,'dialog',{name:'关闭长期凭据？'})).toBeTruthy();
  expect((getByLabelText(document.body,'长期密钥',{selector:'input'}) as HTMLInputElement).value).toBe('secret-guard-key');
  await act(async()=>getByRole(document.body,'button',{name:'确认关闭'}).click());
  expect(queryByRole(document.body,'dialog',{name:'长期Agent凭据'})).toBeNull();
  expect(document.body.innerHTML).not.toContain('secret-guard-key');
});

it('W130: preserves dynamic owner names in AgentIdentities select under en-US while translating placeholder',async()=>{
  seam.userId='admin';
  seam.api.mockResolvedValue({...page(false),owners:[{id:'u-1',name:'订单管理'},{id:'u-2',name:'采购管理'}]});
  try{
    await act(async()=>{setInterfaceLanguage('en-US');await ensureEnglishCatalogue();});
    act(()=>paint(true));await flush();
    await act(async()=>getByRole(host,'button',{name:'New Agent identity'}).click());
    const ownerSelect=getByLabelText(document.body,'Responsible person',{selector:'select'}) as HTMLSelectElement;
    expect([...ownerSelect.options].map(o=>o.textContent)).toEqual(['Please select','订单管理','采购管理']);
  }finally{
    act(()=>{setInterfaceLanguage('zh-CN');});
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W140: sends positive integer version on revoke and omits missing or invalid version for legacy mocks',async()=>{
  const withVersion=(version:unknown)=>({...row(),version,state:'active',canRevoke:true,activatedAt:'2026-11-01T00:00:00Z',expiresAt:'2027-01-30T00:00:00Z'});
  seam.api.mockImplementation((_url:string,init:any)=>Promise.resolve(init?.method==='POST'?{identity:{...withVersion(6),state:'revoked',canRevoke:false}}:{...page(),items:[withVersion(5)]}));
  act(()=>paint());await flush();
  await act(async()=>getByRole(host,'button',{name:'撤销',exact:true}).click());
  await act(async()=>getByRole(document.body,'button',{name:'确认撤销'}).click());await flush();
  let writes=seam.api.mock.calls.filter(([,init])=>init?.method==='POST');
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0][1].body)).toEqual({requestId:expect.any(String),version:5});

  for(const badVersion of [undefined,0,-2,1.5,NaN]){
    seam.api.mockClear();
    seam.api.mockImplementation((_url:string,init:any)=>Promise.resolve(init?.method==='POST'?{identity:{...withVersion(1),state:'revoked',canRevoke:false}}:{...page(),items:[withVersion(badVersion)]}));
    act(()=>root.unmount());host.remove();host=document.createElement('div');document.body.append(host);root=createRoot(host);
    act(()=>paint());await flush();
    await act(async()=>getByRole(host,'button',{name:'撤销',exact:true}).click());
    await act(async()=>getByRole(document.body,'button',{name:'确认撤销'}).click());await flush();
    writes=seam.api.mock.calls.filter(([,init])=>init?.method==='POST');
    expect(writes).toHaveLength(1);
    const payload=JSON.parse(writes[0][1].body);
    expect(payload).toEqual({requestId:expect.any(String)});
    expect('version' in payload).toBe(false);
  }
});

it('W140: retains revoke dialog, error, and captured version on 409 conflict, then reloads latest version after cancel',async()=>{
  const baseRow=(version:number)=>({...row(),version,state:'active',canRevoke:true,activatedAt:'2026-11-01T00:00:00Z',expiresAt:'2027-01-30T00:00:00Z'});
  let serverVersion=2;
  const conflict=Object.assign(new Error('Agent身份已更新，请刷新重试'),{status:409,code:'AGENT_IDENTITY_CHANGED'});
  seam.api.mockImplementation((_url:string,init:any)=>{
    if(init?.method==='POST'){
      const body=JSON.parse(init.body);
      if(body.version!==serverVersion)return Promise.reject(conflict);
      return Promise.resolve({identity:{...baseRow(serverVersion+1),state:'revoked',canRevoke:false}});
    }
    return Promise.resolve({...page(),items:[baseRow(serverVersion)]});
  });
  act(()=>paint());await flush();
  await act(async()=>getByRole(host,'button',{name:'撤销',exact:true}).click());
  serverVersion=4;
  await act(async()=>getByRole(document.body,'button',{name:'确认撤销'}).click());await flush();
  const dialog=getByRole(document.body,'dialog',{name:'撤销密钥'});
  expect(dialog.textContent).toContain('Agent身份已更新，请刷新重试');

  await act(async()=>getByRole(document.body,'button',{name:'确认撤销'}).click());await flush();
  let writes=seam.api.mock.calls.filter(([,init])=>init?.method==='POST').map(([,init])=>JSON.parse(init.body));
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual({requestId:expect.any(String),version:2});
  expect(writes[1]).toEqual(writes[0]);

  await act(async()=>getByRole(dialog,'button',{name:'取消'}).click());await flush();
  expect(queryByRole(document.body,'dialog',{name:'撤销密钥'})).toBeNull();

  await act(async()=>getByRole(host,'button',{name:'撤销',exact:true}).click());
  await act(async()=>getByRole(document.body,'button',{name:'确认撤销'}).click());await flush();
  writes=seam.api.mock.calls.filter(([,init])=>init?.method==='POST').map(([,init])=>JSON.parse(init.body));
  expect(writes).toHaveLength(3);
  expect(writes[2]).toEqual({requestId:expect.any(String),version:4});
  expect(writes[2].requestId).not.toBe(writes[0].requestId);
  expect(queryByRole(document.body,'dialog',{name:'撤销密钥'})).toBeNull();
});

it('W140: uses refreshed identity version when revoke dialog has not yet been opened',async()=>{
  const baseRow=(version:number)=>({...row(),version,state:'active',canRevoke:true,activatedAt:'2026-11-01T00:00:00Z',expiresAt:'2027-01-30T00:00:00Z'});
  let currentVersion=3;
  seam.api.mockImplementation((_url:string,init:any)=>Promise.resolve(
    init?.method==='POST'?{identity:{...baseRow(currentVersion+1),state:'revoked',canRevoke:false}}:{...page(),items:[baseRow(currentVersion)]},
  ));
  act(()=>paint());await flush();
  currentVersion=7;
  await act(async()=>getByRole(host,'button',{name:'刷新',exact:true}).click());await flush();
  await act(async()=>getByRole(host,'button',{name:'撤销',exact:true}).click());
  await act(async()=>getByRole(document.body,'button',{name:'确认撤销'}).click());await flush();
  const writes=seam.api.mock.calls.filter(([,init])=>init?.method==='POST').map(([,init])=>JSON.parse(init.body));
  expect(writes).toHaveLength(1);
  expect(writes[0]).toEqual({requestId:expect.any(String),version:7});
});
