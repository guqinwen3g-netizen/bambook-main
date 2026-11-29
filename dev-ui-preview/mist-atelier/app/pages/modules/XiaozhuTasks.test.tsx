// @vitest-environment jsdom
import React,{act} from 'react';import {createRoot,type Root} from 'react-dom/client';import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {MistRoot} from '../../../../../components/mist';
const seam=vi.hoisted(()=>({api:vi.fn(),chat:true,routed:false}));
vi.mock('../../runtime/auth',()=>({useMistSession:()=>({sessionKey:'A',user:{id:'sales'},hasPermission:()=>seam.chat})}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>({workspace:{id:'ws'}}),mistApiRequest:(...a:any[])=>seam.api(...a)}));
vi.mock('../../nav',()=>({useNav:()=>({go:vi.fn(),route:{view:'assistant',section:'tasks'}})}));
vi.mock('../AgentTasks',async()=>{
 const {Drawer}=await import('../../../../../components/mist');
 return {AgentTasks:()=>seam.routed?<Drawer open title="原任务报告" onClose={()=>{}}><button>原引用</button></Drawer>:<div>任务列表</div>};
});
import {XiaozhuTasks} from './XiaozhuTasks';
import {bindBusinessClock} from '../../runtime/businessClock';
let host:HTMLDivElement,root:Root;
const paint=()=>act(async()=>root.render(<MistRoot><XiaozhuTasks open onClose={()=>undefined}/></MistRoot>));
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;seam.chat=true;seam.routed=false;seam.api.mockReset();seam.api.mockResolvedValue({month:'2026-11',scope:'mine',items:[{ownerId:'sales',ownerName:'顾言',tasks:2,modelTurns:5,runtimeMs:0}]});host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();bindBusinessClock(undefined);vi.useRealTimers();});
it('lists the delegated tasks and this month usage',async()=>{await paint();await act(async()=>{await Promise.resolve();});expect(document.body.textContent).toContain('任务列表');expect(document.body.textContent).toContain('模型调用 5 次');expect(seam.api.mock.calls[0][0]).toContain('/personal-agent/usage?month=');});
it('reads nothing without AI permission',async()=>{seam.chat=false;await paint();expect(document.body.textContent).toContain('无 AI 使用权限');expect(seam.api).not.toHaveBeenCalled();});
it.each([true,false])('shows actual Shanghai-month usage across the UTC month boundary (fixed=%s)',async fixed=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-10-31T16:30:00Z'));
 bindBusinessClock(fixed?{mode:'fixed',at:'2026-10-08T00:18:00.000Z',timezone:'Asia/Shanghai'}:undefined);
 seam.api.mockImplementation((url:string)=>Promise.resolve({month:url.split('month=')[1],scope:'mine',items:url.endsWith('month=2026-11')?[{ownerId:'sales',ownerName:'顾言',tasks:2,modelTurns:5,runtimeMs:0}]:[]}));
 await paint();expect(seam.api.mock.calls[0][0]).toBe('/api/mist/workspaces/ws/personal-agent/usage?month=2026-11');expect(document.body.textContent).toContain('模型调用 5 次');expect(document.body.textContent).not.toContain('本月还没有用量');
});

it('keeps routed task details above the task drawer when both open on return',async()=>{
  seam.routed=true;
  const render=(open:boolean)=>root.render(<MistRoot><XiaozhuTasks open={open} onClose={()=>{}}/></MistRoot>);
    await act(async()=>render(false));
    await act(async()=>render(true));
    const [list,detail]=[...host.querySelectorAll('[role=dialog]')].sort((left,right)=>
      Number(left.textContent?.includes('原引用'))-Number(right.textContent?.includes('原引用')));
    expect(list.hasAttribute('inert')).toBe(true);
    expect(detail.hasAttribute('inert')).toBe(false);
    expect(detail.contains(document.activeElement)).toBe(true);
});
