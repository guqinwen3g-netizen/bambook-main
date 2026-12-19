// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,it,expect,vi} from 'vitest';
import {getByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {AdminApprovalAuthorities} from './AdminApprovalAuthorities';
const bridge=vi.hoisted(()=>({assignments:[] as Array<{businessLine:string;userId:string}>,assigned:'',unavailable:'',supplierWriter:true,supplierCalls:0}));
vi.mock('../../runtime/auth',()=>({useMistSession:()=>({sessionKey:'company-admin',hasRole:()=>bridge.supplierWriter,hasPermission:()=>bridge.supplierWriter})}));
vi.mock('../../runtime/organization',()=>({organizationApi:{
 orderApprovalAuthorities:async()=>({users:[{id:'manager',displayName:'主管'}],assignments:bridge.assignments}),
 supplierApprovalAuthority:async(kind:string,family:string)=>{bridge.supplierCalls++;const key=kind+':'+family;if(key===bridge.unavailable)throw new Error('连接中断');return{item:{userIds:key===bridge.assigned?['manager']:[],version:1}};},
}}));
let host:HTMLDivElement,root:Root;
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;bridge.assignments=[];bridge.assigned='';bridge.unavailable='';bridge.supplierWriter=true;bridge.supplierCalls=0;host=document.createElement('div');document.body.append(host);root=createRoot(host);});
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
