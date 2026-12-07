// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {Sparkles} from 'lucide-react';
import {AIBrief} from './patterns';
import {Button} from './primitives';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
it('keeps summary rows static when they have no action',async()=>{const host=document.createElement('div'),root=createRoot(host);document.body.append(host);await act(async()=>root.render(<AIBrief icon={Sparkles} items={[{strong:'最新动态',text:'订单已交付'}]}/>));expect(host.textContent).toContain('订单已交付');expect(host.querySelector('button')).toBeNull();await act(async()=>root.unmount());host.remove();});
it('preserves source and question actions when supplied',async()=>{const host=document.createElement('div'),root=createRoot(host),open=vi.fn(),ask=vi.fn();document.body.append(host);await act(async()=>root.render(<AIBrief icon={Sparkles} items={[{strong:'订单',text:'查看来源',onClick:open}]} onAsk={ask}/>));const buttons=host.querySelectorAll('button');await act(async()=>{buttons[0].click();buttons[1].click();});expect(open).toHaveBeenCalledOnce();expect(ask).toHaveBeenCalledOnce();await act(async()=>root.unmount());host.remove();});
it('shows an immediate floating tooltip on hover for a disabled button with a reason',async()=>{
  const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
  await act(async()=>root.render(<Button disabled title="该样品已关联 QC 任务，请先取消 QC">删除</Button>));
  const wrap=host.querySelector('.mist-tip-wrap') as HTMLElement;
  expect(wrap).not.toBeNull();
  expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
  await act(async()=>{wrap.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));});
  expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe('该样品已关联 QC 任务，请先取消 QC');
  await act(async()=>{wrap.dispatchEvent(new MouseEvent('mouseout',{bubbles:true}));});
  expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
  await act(async()=>root.unmount());host.remove();
});
