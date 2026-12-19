// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach, expect, it, vi} from 'vitest';
import {organizationLabel, useOrganizationContext} from './organizationContext';

const session=vi.hoisted(()=>({status:'authenticated',sessionKey:'a',user:{id:'a',department:'面料部'} as any,localMode:false}));
vi.mock('./auth',()=>({useMistSession:()=>session}));
vi.mock('../../../../services/authHeaders',()=>({getAuthHeaders:()=>({Authorization:'Bearer current'})}));
afterEach(()=>{vi.unstubAllGlobals();window.dispatchEvent(new Event('bambook:mist:session-cleared'));session.sessionKey='a';session.user={id:'a',department:'面料部'};});
it('prefers actual active groups, falls back to department and never invents one when several exist',()=>{
 expect(organizationLabel('面料部',[])).toEqual({name:'面料部',caption:'当前部门'});
 expect(organizationLabel('面料部',[{id:'1',name:'针织一组',status:'active'}])).toEqual({name:'针织一组',caption:'当前小组'});
 expect(organizationLabel('面料部',[{id:'1',name:'旧组',status:'dissolved'}]).name).toBe('面料部');
 expect(organizationLabel('面料部',[{id:'1',name:'一组'},{id:'2',name:'二组'}])).toEqual({name:'一组、二组',caption:'所属小组'});
 expect(organizationLabel(null,[]).name).toBe('部门未设置');
});
it('uses the own-membership endpoint and hides prior-account groups immediately',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 let finish!: (value:any)=>void;
 const fetcher=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({ok:true,teams:[{id:'1',name:'针织一组',status:'active'}]})}).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 vi.stubGlobal('fetch',fetcher);const host=document.createElement('div'),root=createRoot(host);
 function View(){const info=useOrganizationContext();return <div>{info.name} / {info.caption}</div>;}
 await act(async()=>root.render(<View/>));expect(host.textContent).toContain('针织一组');
 expect(fetcher).toHaveBeenCalledWith('/api/hr/teams/mine',expect.objectContaining({credentials:'include',headers:{Authorization:'Bearer current'}}));
 session.sessionKey='b';session.user.id='b';await act(async()=>root.render(<View/>));expect(host.textContent).not.toContain('针织一组');expect(host.textContent).toContain('面料部');
 await act(async()=>finish({ok:false}));expect(host.textContent).toContain('小组归属待核对');
 await act(async()=>root.unmount());expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
});
it('deduplicates concurrent mounts and does not abort an in-flight load on window focus',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 session.sessionKey='dedup';session.user={id:'dedup',department:'成衣部'};
 let finish!:(value:any)=>void;
 const fetcher=vi.fn().mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
 vi.stubGlobal('fetch',fetcher);
 const host=document.createElement('div'),root=createRoot(host);
 function Pair(){const a=useOrganizationContext(),b=useOrganizationContext();return <div>{a.name}|{b.name}|{a.caption}</div>;}
 await act(async()=>root.render(<Pair/>));
 expect(fetcher).toHaveBeenCalledTimes(1);
 window.dispatchEvent(new Event('focus'));
 expect(fetcher).toHaveBeenCalledTimes(1);
 expect(fetcher.mock.calls[0][1].signal.aborted).toBe(false);
 await act(async()=>finish({ok:true,json:async()=>({ok:true,teams:[{id:'t1',name:'成衣一组',status:'active'}]})}));
 expect(host.textContent).toBe('成衣一组|成衣一组|当前小组');
 await act(async()=>root.unmount());
});
it.each([
 ['a platform-only operator',{id:'p',platformRole:'platform_admin',roleIds:[]}],
 ['a platform operator managing a company',{id:'p',platformRole:'platform_admin',roleIds:['role-super-admin@c1'],platformCompany:{companyId:'c1',companyName:'雾织',startedAt:''}}],
 ['an account that must change its password first',{id:'a',department:'面料部',mustChangePassword:true}],
])('does not request own groups for %s and shows no loading state',async(_label,user)=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);session.user=user;
 const host=document.createElement('div'),root=createRoot(host);
 function View(){const info=useOrganizationContext();return <div>{info.caption}</div>;}
 await act(async()=>root.render(<View/>));
 expect(fetcher).not.toHaveBeenCalled();expect(host.textContent).not.toContain('正在读取小组');expect(host.textContent).not.toContain('待核对');
 await act(async()=>root.unmount());
});
it('releases and aborts an in-flight request started by window focus when unmounting',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const now=vi.spyOn(Date,'now').mockReturnValue(1_000_000);
 session.sessionKey='focus-cleanup';session.user={id:'focus-cleanup',department:'业务部'};
 let finishFocus!:(value:any)=>void;
 const fetcher=vi.fn()
  .mockResolvedValueOnce({ok:true,json:async()=>({ok:true,teams:[{id:'t1',name:'外贸一组',status:'active'}]})})
  .mockImplementationOnce(()=>new Promise(resolve=>{finishFocus=resolve;}));
 vi.stubGlobal('fetch',fetcher);
 const host=document.createElement('div'),root=createRoot(host);
 function View(){const info=useOrganizationContext();return <div>{info.name}</div>;}
 try{
  await act(async()=>root.render(<View/>));
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe('外贸一组');

  // Advance past 30s focus cooldown and trigger a focus refresh that stays in-flight
  now.mockReturnValue(1_031_000);
  await act(async()=>{window.dispatchEvent(new Event('focus'));});
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[1][1].signal.aborted).toBe(false);

  // Unmounting must release the focus-acquired ref and abort the in-flight request
  await act(async()=>root.unmount());
  expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
  finishFocus({ok:true,json:async()=>({ok:true,teams:[]})});
 }finally{
  now.mockRestore();
 }
});
it('isolates cached groups by companyId even when sessionKey and user id match',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 session.sessionKey='same-key';
 session.user={id:'u-shared',companyId:'co-alpha',department:'面料部'};
 const fetcher=vi.fn()
  .mockResolvedValueOnce({ok:true,json:async()=>({ok:true,teams:[{id:'t-a',name:'甲公司一组',status:'active'}]})})
  .mockResolvedValueOnce({ok:true,json:async()=>({ok:true,teams:[{id:'t-b',name:'乙公司二组',status:'active'}]})});
 vi.stubGlobal('fetch',fetcher);
 const host=document.createElement('div'),root=createRoot(host);
 function View(){const info=useOrganizationContext();return <div>{info.name}|{info.caption}</div>;}
 await act(async()=>root.render(<View/>));
 expect(fetcher).toHaveBeenCalledTimes(1);
 expect(host.textContent).toContain('甲公司一组');

 session.user={id:'u-shared',companyId:'co-beta',department:'成衣部'};
 await act(async()=>root.render(<View/>));
 expect(fetcher).toHaveBeenCalledTimes(2);
 expect(host.textContent).not.toContain('甲公司一组');
 expect(host.textContent).toContain('乙公司二组');
 await act(async()=>root.unmount());
});
it('aborts all in-flight requests and clears cached groups on bambook:mist:session-cleared',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 session.sessionKey='clear-test';
 session.user={id:'u-clear',companyId:'co-1',department:'面料部'};
 let finishSecond!:(value:any)=>void;
 const fetcher=vi.fn()
  .mockResolvedValueOnce({ok:true,json:async()=>({ok:true,teams:[{id:'t1',name:'清缓存一组',status:'active'}]})})
  .mockImplementationOnce(()=>new Promise(resolve=>{finishSecond=resolve;}));
 vi.stubGlobal('fetch',fetcher);
 const host=document.createElement('div'),root=createRoot(host);
 function View(){const info=useOrganizationContext();return <div>{info.name}|{info.caption}</div>;}
 await act(async()=>root.render(<View/>));
 expect(host.textContent).toContain('清缓存一组');

 // Dispatch session-cleared: cached result must be dropped immediately
 await act(async()=>{window.dispatchEvent(new Event('bambook:mist:session-cleared'));});
 expect(host.textContent).not.toContain('清缓存一组');
 expect(host.textContent).toContain('正在读取小组');

 // Remount starts a new in-flight request; session-cleared must abort it immediately
 await act(async()=>root.unmount());
 const root2=createRoot(host);
 await act(async()=>root2.render(<View/>));
 expect(fetcher).toHaveBeenCalledTimes(2);
 expect(fetcher.mock.calls[1][1].signal.aborted).toBe(false);
 await act(async()=>{window.dispatchEvent(new Event('bambook:mist:session-cleared'));});
 expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
 await act(async()=>{finishSecond({ok:true,json:async()=>({ok:true,teams:[{id:'t2',name:'不应出现',status:'active'}]})});await Promise.resolve();});
 expect(host.textContent).not.toContain('不应出现');
 await act(async()=>root2.unmount());
});
it('keeps a new retry entry isolated when an older cleared fetch settles later',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 session.sessionKey='clear-then-retry';
 session.user={id:'u-ctr',companyId:'co-ctr',department:'面料部'};
 let finishOld!:(value:any)=>void;
 let finishNew!:(value:any)=>void;
 const fetcher=vi.fn()
  .mockImplementationOnce(()=>new Promise(resolve=>{finishOld=resolve;}))
  .mockImplementationOnce(()=>new Promise(resolve=>{finishNew=resolve;}));
 vi.stubGlobal('fetch',fetcher);
 const host=document.createElement('div'),root=createRoot(host);
 let capturedRetry!:()=>void;
 function View(){
  const info=useOrganizationContext();
  capturedRetry=info.retry;
  return <div>{info.name}|{info.caption}</div>;
 }
 await act(async()=>root.render(<View/>));
 expect(fetcher).toHaveBeenCalledTimes(1);

 await act(async()=>{
  window.dispatchEvent(new Event('bambook:mist:session-cleared'));
  capturedRetry();
 });
 expect(fetcher).toHaveBeenCalledTimes(2);
 expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
 expect(fetcher.mock.calls[1][1].signal.aborted).toBe(false);

 // Old cleared fetch settling must neither write stale teams nor clear the active retry entry
 await act(async()=>{finishOld({ok:true,json:async()=>({ok:true,teams:[{id:'old',name:'旧租户组',status:'active'}]})});await Promise.resolve();});
 expect(host.textContent).not.toContain('旧租户组');
 expect(host.textContent).toContain('正在读取小组');

 // Subsequent retry must still deduplicate with the active second request (not cleared by old fetch)
 await act(async()=>{capturedRetry();});
 expect(fetcher).toHaveBeenCalledTimes(2);

 await act(async()=>{finishNew({ok:true,json:async()=>({ok:true,teams:[{id:'new',name:'新租户组',status:'active'}]})});await Promise.resolve();});
 expect(host.textContent).toContain('新租户组');
 await act(async()=>root.unmount());
});
it('recovers cleanly when fetch throws synchronously',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 session.sessionKey='sync-throw';
 session.user={id:'u-sync',companyId:'co-sync',department:'业务部'};
 const fetcher=vi.fn()
  .mockImplementationOnce(()=>{throw new Error('sync boom');})
  .mockResolvedValueOnce({ok:true,json:async()=>({ok:true,teams:[{id:'ok',name:'恢复小组',status:'active'}]})});
 vi.stubGlobal('fetch',fetcher);
 const host=document.createElement('div'),root=createRoot(host);
 let capturedRetry!:()=>void;
 function View(){
  const info=useOrganizationContext();
  capturedRetry=info.retry;
  return <div>{info.name}|{info.caption}</div>;
 }
 await act(async()=>root.render(<View/>));
 expect(host.textContent).toContain('小组归属待核对');
 await act(async()=>{capturedRetry();});
 expect(fetcher).toHaveBeenCalledTimes(2);
 expect(host.textContent).toContain('恢复小组');
 await act(async()=>root.unmount());
});
it('tracks retry requests so unmounting aborts them and stale retry callbacks are no-ops',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 session.sessionKey='retry-leak';
 session.user={id:'u-retry',companyId:'co-retry',department:'业务部'};
 let finishRetry!:(value:any)=>void;
 const fetcher=vi.fn()
  .mockResolvedValueOnce({ok:false})
  .mockImplementationOnce(()=>new Promise(resolve=>{finishRetry=resolve;}));
 vi.stubGlobal('fetch',fetcher);
 const host=document.createElement('div'),root=createRoot(host);
 let capturedRetry!:()=>void;
 function View(){
  const info=useOrganizationContext();
  capturedRetry=info.retry;
  return <div>{info.caption}</div>;
 }
 await act(async()=>root.render(<View/>));
 expect(fetcher).toHaveBeenCalledTimes(1);
 expect(host.textContent).toContain('小组归属待核对');

 // Calling retry twice while in-flight deduplicates to a single request
 await act(async()=>{capturedRetry();capturedRetry();});
 expect(fetcher).toHaveBeenCalledTimes(2);
 expect(fetcher.mock.calls[1][1].signal.aborted).toBe(false);

 // Unmounting while retry is in-flight must abort it cleanly
 await act(async()=>root.unmount());
 expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);

 // Calling a stale retry handle after unmount must not start a dangling fetch
 await act(async()=>{capturedRetry();});
 expect(fetcher).toHaveBeenCalledTimes(2);
 finishRetry({ok:true,json:async()=>({ok:true,teams:[]})});
});
