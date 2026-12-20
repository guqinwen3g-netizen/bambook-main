// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {MistRoot} from '../../../../components/mist';
import {internalDeliveryFixture} from '../../../../server/src/mist/__tests__/internalDelivery';
import {MemberHandover} from './MemberHandover';
const seam=vi.hoisted(()=>({workspace:{run:vi.fn(),pending:false} as any}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>seam.workspace}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;
beforeEach(()=>{host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});

it('previews the open internal deliveries a departing receiver still has to count',()=>{
 const f=internalDeliveryFixture();f.send(6);
 const directory=f.context.members!.map(m=>({id:m.id,name:m.name,groups:m.groups})) as any;
 act(()=>root.render(<MistRoot><MemberHandover state={f.state} directory={directory} busy={false}/></MistRoot>));
 const from=host.querySelector('select[aria-label="交接原负责人"]') as HTMLSelectElement;
 expect([...from.options].map(o=>o.value)).toContain('warehouse');
 act(()=>{from.value='warehouse';from.dispatchEvent(new Event('change',{bubbles:true}));});
 expect(host.querySelector('[data-handover-preview]')!.textContent).toContain('待接收内部交付 1 笔');
});

it('renders failure notice between handover reason field and submit button row',async()=>{
 const f=internalDeliveryFixture();f.send(6);
 const directory=f.context.members!.map(m=>({id:m.id,name:m.name,groups:m.groups})) as any;
 const target=directory.find((m:any)=>m.id!=='warehouse');
 seam.workspace.run.mockRejectedValueOnce(new Error('交接校验未通过'));
 act(()=>root.render(<MistRoot><MemberHandover state={f.state} directory={directory} busy={false}/></MistRoot>));
 const from=host.querySelector('select[aria-label="交接原负责人"]') as HTMLSelectElement;
 const to=host.querySelector('select[aria-label="交接新负责人"]') as HTMLSelectElement;
 const reason=host.querySelector('textarea[aria-label="成员交接原因"]') as HTMLTextAreaElement;
 act(()=>{
  from.value='warehouse';from.dispatchEvent(new Event('change',{bubbles:true}));
  to.value=target.id;to.dispatchEvent(new Event('change',{bubbles:true}));
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(reason,'成员调岗');
  reason.dispatchEvent(new Event('input',{bubbles:true}));
 });
 const submitBtn=[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='整体交接')!;
 await act(async()=>submitBtn.click());
 const reasonField=reason.closest('.mist-field')!;
 const submitRow=host.querySelector('[data-handover-reason]')!.closest('.mist-row')!;
 const notice=reasonField.nextElementSibling as HTMLElement;
 expect(notice).toBeTruthy();
 expect(notice.textContent).toContain('交接未完成');
 expect(notice.textContent).toContain('交接校验未通过');
 expect(notice.nextElementSibling).toBe(submitRow);
});

it('W148: locks expectedRevision on handover.account with 0 boundary, consumed/anti-regression, legacy undefined mock, and scope switch reset',async()=>{
 const f=internalDeliveryFixture();f.send(6);
 const directory=f.context.members!.map(m=>({id:m.id,name:m.name,groups:m.groups})) as any;
 const target=directory.find((m:any)=>m.id!=='warehouse');
 const fill=()=>{
  const from=host.querySelector('select[aria-label="交接原负责人"]') as HTMLSelectElement;
  const to=host.querySelector('select[aria-label="交接新负责人"]') as HTMLSelectElement;
  const reason=host.querySelector('textarea[aria-label="成员交接原因"]') as HTMLTextAreaElement;
  act(()=>{
   from.value='warehouse';from.dispatchEvent(new Event('change',{bubbles:true}));
   to.value=target.id;to.dispatchEvent(new Event('change',{bubbles:true}));
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(reason,'调岗交接');
   reason.dispatchEvent(new Event('input',{bubbles:true}));
  });
 };
 seam.workspace={run:vi.fn(),pending:false,workspace:{id:'ws-h1',revision:0}};
 act(()=>root.render(<MistRoot><MemberHandover state={f.state} directory={directory} busy={false}/></MistRoot>));
 fill();
 seam.workspace.run.mockRejectedValueOnce(new Error('临时故障'));
 await act(async()=>{[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='整体交接')!.click();});
 expect(seam.workspace.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'handover.account'}),{expectedRevision:0});
 seam.workspace.run.mockResolvedValueOnce({result:{}});
 await act(async()=>{[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='整体交接')!.click();});
 expect(seam.workspace.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'handover.account'}),{expectedRevision:0});
 // 0 consumed -> next call omits expectedRevision
 fill();
 seam.workspace.run.mockResolvedValueOnce({revision:7});
 await act(async()=>{[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='整体交接')!.click();});
 expect(seam.workspace.run.mock.calls.at(-1)).toHaveLength(1);
 // Monotonic anti-regression: receipt 7 holds against prop 3
 seam.workspace={...seam.workspace,workspace:{id:'ws-h1',revision:3}};
 act(()=>root.render(<MistRoot><MemberHandover state={f.state} directory={directory} busy={false}/></MistRoot>));
 fill();
 seam.workspace.run.mockResolvedValueOnce({result:{}});
 await act(async()=>{[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='整体交接')!.click();});
 expect(seam.workspace.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'handover.account'}),{expectedRevision:7});
 // Scope switch resets form and clears lock
 seam.workspace={run:vi.fn().mockResolvedValue({result:{}}),pending:false,workspace:{id:'ws-h2'}};
 act(()=>root.render(<MistRoot><MemberHandover state={f.state} directory={directory} busy={false}/></MistRoot>));
 expect((host.querySelector('textarea[aria-label="成员交接原因"]') as HTMLTextAreaElement).value).toBe('');
 fill();
 await act(async()=>{[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='整体交接')!.click();});
 expect(seam.workspace.run.mock.calls.at(-1)).toHaveLength(1);
});

it('W148-R2 BLOCKER-2: captures draftRevisionRef when selecting fromId/editing and retains expectedRevision 1 across rev 5 background bump and retry',async()=>{
 const f=internalDeliveryFixture();f.send(6);
 const directory=f.context.members!.map(m=>({id:m.id,name:m.name,groups:m.groups})) as any;
 const target=directory.find((m:any)=>m.id!=='warehouse');
 seam.workspace={run:vi.fn(),pending:false,workspace:{id:'ws-hb',revision:1}};
 act(()=>root.render(<MistRoot><MemberHandover state={f.state} directory={directory} busy={false}/></MistRoot>));
 const from=host.querySelector('select[aria-label="交接原负责人"]') as HTMLSelectElement;
 const to=host.querySelector('select[aria-label="交接新负责人"]') as HTMLSelectElement;
 const reason=host.querySelector('textarea[aria-label="成员交接原因"]') as HTMLTextAreaElement;
 act(()=>{
  from.value='warehouse';from.dispatchEvent(new Event('change',{bubbles:true}));
  to.value=target.id;to.dispatchEvent(new Event('change',{bubbles:true}));
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(reason,'跨部门调岗');
  reason.dispatchEvent(new Event('input',{bubbles:true}));
 });
 seam.workspace={...seam.workspace,workspace:{id:'ws-hb',revision:5}};
 act(()=>root.render(<MistRoot><MemberHandover state={f.state} directory={directory} busy={false}/></MistRoot>));
 seam.workspace.run.mockRejectedValueOnce(new Error('暂时冲突'));
 await act(async()=>{[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='整体交接')!.click();});
 expect(seam.workspace.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'handover.account'}),{expectedRevision:1});
 seam.workspace.run.mockResolvedValueOnce({revision:6});
 await act(async()=>{[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()==='整体交接')!.click();});
 expect(seam.workspace.run).toHaveBeenLastCalledWith(expect.objectContaining({type:'handover.account'}),{expectedRevision:1});
});
