// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,it,expect,vi} from 'vitest';
import {getByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
import {AdminApprovalAuthorities} from './AdminApprovalAuthorities';
const bridge=vi.hoisted(()=>({
 sessionKey:'company-admin',
 assignments:[] as Array<{businessLine:string;userId:string}>,
 assigned:'',
 unavailable:'',
 supplierWriter:true,
 supplierCalls:0,
 orderImpl:null as null|(()=>Promise<any>),
 supplierImpl:null as null|((kind:string,family:string)=>Promise<any>),
 setOrderImpl:null as null|((line:string,userIds:string[])=>Promise<any>),
 setSupplierImpl:null as null|((kind:string,family:string,payload:any)=>Promise<any>),
}));
vi.mock('../../runtime/auth',()=>({useMistSession:()=>({sessionKey:bridge.sessionKey,hasRole:()=>bridge.supplierWriter,hasPermission:()=>bridge.supplierWriter})}));
vi.mock('../../runtime/organization',()=>({organizationApi:{
 orderApprovalAuthorities:async()=>bridge.orderImpl?bridge.orderImpl():({users:[{id:'manager',displayName:'主管'}],assignments:bridge.assignments}),
 supplierApprovalAuthority:async(kind:string,family:string)=>{bridge.supplierCalls++;if(bridge.supplierImpl)return bridge.supplierImpl(kind,family);const key=kind+':'+family;if(key===bridge.unavailable)throw new Error('连接中断');return{item:{userIds:key===bridge.assigned?['manager']:[],version:1}};},
 setOrderApprovalAuthorities:async(line:string,userIds:string[])=>bridge.setOrderImpl?bridge.setOrderImpl(line,userIds):({ok:true}),
 setSupplierApprovalAuthority:async(kind:string,family:string,payload:any)=>bridge.setSupplierImpl?bridge.setSupplierImpl(kind,family,payload):({ok:true}),
}}));
let host:HTMLDivElement,root:Root;
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;bridge.sessionKey='company-admin';bridge.assignments=[];bridge.assigned='';bridge.unavailable='';bridge.supplierWriter=true;bridge.supplierCalls=0;bridge.orderImpl=null;bridge.supplierImpl=null;bridge.setOrderImpl=null;bridge.setSupplierImpl=null;host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
async function mount(){await act(async()=>root.render(<MistRoot><ToastProvider><AdminApprovalAuthorities/></ToastProvider></MistRoot>));}
it('does not claim order submission is blocked when the order uses default organization routing',async()=>{
 await mount();expect(host.textContent).not.toContain('在配置前无法提交审批');
 expect(getByRole(host,'row',{name:/成衣订单/}).textContent).toContain('按组织审批');
 expect(getByRole(host,'row',{name:/面料订单/}).textContent).toContain('按组织审批');
});
it('does not mark default supplier routing as missing, while keeping an explicitly assigned list visible',async()=>{
 bridge.assigned='purchase:garment';await mount();expect(host.textContent).not.toContain('审批资格未配置');
 const assigned=getByRole(host,'row',{name:/成衣采购合同/});expect(assigned.textContent).toContain('主管');expect(assigned.textContent).toContain('已配置');
 expect(getByRole(host,'row',{name:/面料采购合同/}).textContent).toContain('按组织审批');
});
it('keeps an explicit order assignee and an unavailable supplier list distinct from default routing',async()=>{
 bridge.assignments=[{businessLine:'garment',userId:'manager'}];bridge.unavailable='processing:garment';await mount();
 const order=getByRole(host,'row',{name:/成衣订单/});expect(order.textContent).toContain('主管');expect(order.textContent).toContain('已配置');
 const supplier=getByRole(host,'row',{name:/成衣加工合同/});expect(supplier.textContent).toContain('不可读取');expect(supplier.textContent).not.toContain('按组织审批');
});
it('skips forbidden supplier authority fetches when the current actor lacks supplier config rights',async()=>{
 bridge.supplierWriter=false;await mount();
 expect(bridge.supplierCalls).toBe(0);
 const supplier=getByRole(host,'row',{name:/面料采购合同/});
 expect(supplier.textContent).toContain('仅老板或持数据字典写入权限的管理员可查看和调整');
});
it('W82-Fix-B: adds disabled title on unavailable row and aria-label on supplier reason textarea',async()=>{
 bridge.supplierWriter=false;await mount();
 const supplier=getByRole(host,'row',{name:/面料采购合同/});
 const btn=getByRole(supplier,'button',{name:'调整面料采购合同审批人'}) as HTMLButtonElement;
 expect(btn.disabled).toBe(true);
 expect(btn.getAttribute('title')).toBe('仅老板或持数据字典写入权限的管理员可查看和调整');

 bridge.supplierWriter=true;await mount();
 const editableRow=getByRole(host,'row',{name:/成衣采购合同/});
 await act(async()=>getByRole(editableRow,'button',{name:'调整成衣采购合同审批人'}).click());
 expect(getByRole(document.body,'textbox',{name:'配置理由'})).toBeTruthy();
});
it('W93 S8: resets draft state on session switch and ignores stale load/save responses',async()=>{
 let resolveOldSupplier!:(v:any)=>void;
 let call=0;
 bridge.supplierImpl=async()=>{
  if(bridge.sessionKey==='session-a'&&++call===1){
   return new Promise(r=>{resolveOldSupplier=r;});
  }
  return {item:{userIds:bridge.sessionKey==='session-b'?['manager']:[],version:bridge.sessionKey==='session-b'?2:1}};
 };
 bridge.sessionKey='session-a';
 await mount();
 bridge.sessionKey='session-b';
 await mount();
 // Session B row shows manager
 expect(getByRole(host,'row',{name:/面料采购合同/}).textContent).toContain('主管');
 // Old session A supplier response resolves late and must not overwrite session B data
 await act(async()=>{resolveOldSupplier({item:{userIds:[],version:9}});await new Promise(r=>setTimeout(r,0));});
 expect(getByRole(host,'row',{name:/面料采购合同/}).textContent).toContain('主管');

 // Open drawer in session B, start a save, then switch to session C before save resolves
 let resolveSave!:(v:any)=>void;
 bridge.setSupplierImpl=async()=>new Promise(r=>{resolveSave=r;});
 const editableRow=getByRole(host,'row',{name:/成衣采购合同/});
 await act(async()=>getByRole(editableRow,'button',{name:'调整成衣采购合同审批人'}).click());
 const reasonBox=getByRole(document.body,'textbox',{name:'配置理由'}) as HTMLTextAreaElement;
 await act(async()=>{
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(reasonBox,'Old session reason');
  reasonBox.dispatchEvent(new Event('input',{bubbles:true}));
 });
 await act(async()=>getByRole(document.body,'button',{name:'保存'}).click());

 bridge.sessionKey='session-c';
 await mount();
 expect(document.body.querySelector('[role="dialog"]')).toBeNull();
 const loadCallsBefore=bridge.supplierCalls;
 await act(async()=>{resolveSave({ok:true});await new Promise(r=>setTimeout(r,0));});
 expect(bridge.supplierCalls).toBe(loadCallsBefore);
 expect(document.body.textContent).not.toContain('审批人已保存');
});
it('W175 P2: enforces backend reason maxLength (2000) and avoids translating dynamic formError and user displayName in en-US',async()=>{
 try{
  setInterfaceLanguage('en-US');
  await ensureEnglishCatalogue();
  bridge.orderImpl=async()=>({users:[{id:'u-stat',displayName:'状态',assignments:[]}],assignments:[]});
  bridge.setSupplierImpl=async()=>{throw new Error('保存');};
  await mount();
  const editableRow=getByRole(host,'row',{name:/Garment purchase contract/i});
  await act(async()=>getByRole(editableRow,'button').click());
  const dialog=getByRole(document.body,'dialog');
  // Dynamic user displayName ('状态') must not be translated to 'Status'
  expect(dialog.querySelector('label.mist-check')?.textContent).toContain('状态');
  expect(dialog.querySelector('label.mist-check')?.textContent).not.toContain('Status');
  const reasonBox=dialog.querySelector('textarea') as HTMLTextAreaElement;
  expect(reasonBox.maxLength).toBe(2000);
  await act(async()=>{
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(reasonBox,'Adjust approvers');
   reasonBox.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await act(async()=>getByRole(dialog,'button',{name:'Save'}).click());
  // Dynamic Error.message ('保存') must not be translated to 'Save'
  expect(dialog.querySelector('.mist-banner p')?.textContent).toBe('保存');
 }finally{
  await act(async()=>{setInterfaceLanguage('zh-CN');});
 }
});
