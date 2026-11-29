// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {fireEvent,waitFor} from '@testing-library/dom';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {XiaozhuRestoreOriginal} from './XiaozhuRestoreOriginal';

const api=vi.hoisted(()=>vi.fn());
vi.mock('../../runtime/workspace',()=>({mistApiRequest:api}));
let node:HTMLDivElement,root:Root;
const taskPath='/api/mist/workspaces/workspace/agent-tasks/task';
beforeEach(()=>{
  api.mockReset();
  node=document.createElement('div');
  document.body.append(node);
  root=createRoot(node);
});
afterEach(()=>{
  act(()=>root.unmount());
  node.remove();
});
async function upload(onRestored:()=>void,onAccessChanged=vi.fn(),file=new File(['test'],'delivery.docx')){
  await act(async()=>root.render(<XiaozhuRestoreOriginal workspaceId="workspace" taskId="task" fileId="second" onRestored={onRestored} onAccessChanged={onAccessChanged}/>));
  await act(async()=>fireEvent.change(node.querySelector('input')!,{target:{files:[file]}}));
}

it('rechecks an uncertain restore response and shows an already restored original without uploading again',async()=>{
  api.mockRejectedValueOnce(Object.assign(new Error('模拟响应断开'),{status:503}))
    .mockResolvedValueOnce({item:{id:'task',state:'paused',restoredOriginalId:'second'}});
  const onRestored=vi.fn();
  await upload(onRestored);
  await waitFor(()=>expect(node.textContent).toContain('原件已补回'));
  expect(api.mock.calls).toHaveLength(2);
  expect(api.mock.calls[0][1].method).toBe('POST');
  expect(api.mock.calls[1]).toEqual([taskPath,expect.objectContaining({cache:'no-store'})]);
  expect(onRestored).toHaveBeenCalledOnce();
});

it('does not treat a different restored attachment as confirmation',async()=>{
  api.mockRejectedValueOnce(Object.assign(new Error('模拟响应断开'),{status:0}))
    .mockResolvedValueOnce({item:{id:'task',state:'paused',restoredOriginalId:'first'}});
  const onRestored=vi.fn();
  await upload(onRestored);
  await waitFor(()=>expect(node.textContent).toContain('模拟响应断开'));
  expect(api.mock.calls).toHaveLength(2);
  expect(node.textContent).not.toContain('原件已补回');
  expect(onRestored).not.toHaveBeenCalled();
});

it('keeps a verified upload rejection without issuing a status read',async()=>{
  api.mockRejectedValueOnce(Object.assign(new Error('所选文件与原件不同'),{status:422}));
  const onRestored=vi.fn();
  await upload(onRestored);
  await waitFor(()=>expect(node.textContent).toContain('所选文件与原件不同'));
  expect(api).toHaveBeenCalledOnce();
  expect(onRestored).not.toHaveBeenCalled();
});

it('lets the user try again when the status check times out',async()=>{
  api.mockRejectedValueOnce(Object.assign(new Error('模拟响应断开'),{status:503}))
    .mockImplementationOnce(()=>new Promise(()=>{}));
  const onRestored=vi.fn();
  vi.useFakeTimers();
  try{
    await upload(onRestored);
    await act(async()=>vi.advanceTimersByTimeAsync(8_000));
    expect(node.textContent).toContain('模拟响应断开');
    expect(node.querySelector<HTMLButtonElement>('button')?.disabled).toBe(false);
    expect(api.mock.calls).toHaveLength(2);
    expect(onRestored).not.toHaveBeenCalled();
  }finally{vi.useRealTimers();}
});


it('notifies the task surface when status readback confirms access changed',async()=>{
  const restricted={id:'task',state:'access_changed',contentRestricted:true};
  api.mockRejectedValueOnce(Object.assign(new Error('模拟响应断开'),{status:503}))
    .mockResolvedValueOnce({item:restricted});
  const onRestored=vi.fn(),onAccessChanged=vi.fn();
  await upload(onRestored,onAccessChanged);
  await waitFor(()=>expect(onAccessChanged).toHaveBeenCalledExactlyOnceWith(restricted));
  expect(onRestored).not.toHaveBeenCalled();
  expect(api.mock.calls).toHaveLength(2);
});


it('gives the upload time for its bytes, then uses a fresh status read instead of uploading again',async()=>{
  api.mockImplementationOnce(()=>new Promise(()=>{}))
    .mockResolvedValueOnce({item:{id:'task',state:'paused',restoredOriginalId:'second'}});
  const restored=vi.fn();
  vi.useFakeTimers();
  try{
    await upload(restored,vi.fn(),new File([new Uint8Array(512*1024)],'delivery.docx'));
    await act(async()=>vi.advanceTimersByTimeAsync(52_999));
    expect(api).toHaveBeenCalledOnce();
    expect(node.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true);
    await act(async()=>vi.advanceTimersByTimeAsync(1));
    expect(api.mock.calls).toHaveLength(2);
    expect(api.mock.calls[0][1].signal.aborted).toBe(true);
    expect(api.mock.calls[1][1].signal.aborted).toBe(false);
    expect(node.textContent).toContain('原件已补回');
    expect(restored).toHaveBeenCalledOnce();
  }finally{vi.useRealTimers();}
});

it('cancels the original upload on close without starting another read',async()=>{
  api.mockImplementationOnce(()=>new Promise(()=>{}));
  const restored=vi.fn();
  await upload(restored);
  const uploadSignal=api.mock.calls[0][1].signal;
  await act(async()=>root.unmount());
  root=createRoot(node);
  expect(uploadSignal.aborted).toBe(true);
  expect(api).toHaveBeenCalledOnce();
  expect(restored).not.toHaveBeenCalled();
});


it('applies an explicit source-scope rejection without another read',async()=>{
  api.mockRejectedValueOnce(Object.assign(new Error('任务可见范围已变化'),{status:403,code:'AGENT_TASK_SCOPE_CHANGED'}));
  const onRestored=vi.fn(),onAccessChanged=vi.fn();
  await upload(onRestored,onAccessChanged);
  expect(onAccessChanged).toHaveBeenCalledOnce();
  expect(onRestored).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledOnce();
});
