// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {Sparkles} from 'lucide-react';
import {AIBrief, ObjectStage} from './patterns';
import {Button} from './primitives';
import {ensureEnglishCatalogue, setInterfaceLanguage} from '../../services/interfaceLanguage';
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
it('links disabled button reason via aria-describedby and supports keyboard focus, Escape and touch toggle',async()=>{
  const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
  await act(async()=>root.render(<Button disabled title="请先完成前置审批">提交</Button>));
  const wrap=host.querySelector('.mist-tip-wrap') as HTMLElement;
  const button=host.querySelector('button') as HTMLButtonElement;
  const describedBy=button.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  expect(document.getElementById(describedBy!)?.textContent).toBe('请先完成前置审批');
  expect(wrap.tabIndex).toBe(0);
  await act(async()=>{wrap.focus();});
  expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe('请先完成前置审批');
  await act(async()=>{wrap.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));});
  expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
  await act(async()=>{wrap.blur();});
  const touchDown=new Event('pointerdown',{bubbles:true,cancelable:true});
  Object.assign(touchDown,{pointerType:'touch'});
  await act(async()=>{wrap.dispatchEvent(touchDown);wrap.focus();wrap.click();});
  expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe('请先完成前置审批');
  const touchDown2=new Event('pointerdown',{bubbles:true,cancelable:true});
  Object.assign(touchDown2,{pointerType:'touch'});
  await act(async()=>{wrap.dispatchEvent(touchDown2);wrap.click();});
  expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
  await act(async()=>root.unmount());host.remove();
});
it('W168: ObjectStage translates alt by default and preserves business alt when preserveAlt is set',async()=>{
  const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
  try{
    await act(async()=>{
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
      root.render(<><ObjectStage src="/a.png" alt="确认关闭"/><ObjectStage src="/b.png" alt="确认关闭" preserveAlt/></>);
    });
    const imgs=host.querySelectorAll('img');
    expect(imgs[0]?.getAttribute('alt')).toBe('Confirm close');
    expect(imgs[1]?.getAttribute('alt')).toBe('确认关闭');
  }finally{
    await act(async()=>root.unmount());
    host.remove();
    act(()=>setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});
