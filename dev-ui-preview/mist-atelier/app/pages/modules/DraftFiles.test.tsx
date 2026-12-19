// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getByRole} from '@testing-library/dom';
import {MistRoot} from '../../../../../components/mist';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({state:{files:[{id:'f1',name:'报价单.pdf'}]} as any,workspace:{id:'ws-1',revision:1} as {id:string;revision:number}|undefined,uploadFile:vi.fn(),downloadFile:vi.fn(),recover:vi.fn(),pending:null as any,saving:false}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store}));
import {DraftFiles,useRecordFileUpload} from './fulfillmentKit';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;
beforeEach(()=>{store.workspace={id:'ws-1',revision:1};store.pending=null;store.saving=false;store.recover.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);store.uploadFile.mockReset();});
afterEach(()=>{act(()=>root.unmount());host.remove();});
const render=(ids:string[],onChange:(ids:string[])=>void,disabled=false)=>act(()=>root.render(<MistRoot><DraftFiles ids={ids} onChange={onChange} disabled={disabled}/></MistRoot>));
it('uploads new files into the draft ids and removes attached ones',async()=>{
  const onChange=vi.fn();store.uploadFile.mockResolvedValue({id:'f2',name:'邮件.png'});render(['f1'],onChange);
  expect(host.textContent).toContain('报价单.pdf');
  const input=host.querySelector('input[type="file"]') as HTMLInputElement;
  const file=new File(['x'],'邮件.png',{type:'image/png'});Object.defineProperty(input,'files',{value:[file]});
  await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(store.uploadFile).toHaveBeenCalledWith(file);expect(onChange).toHaveBeenLastCalledWith(['f1','f2']);
  await act(async()=>getByRole(host,'button',{name:'移除'}).click());expect(onChange).toHaveBeenLastCalledWith([]);
});
it('is read-only when disabled',()=>{render(['f1'],vi.fn(),true);expect(host.querySelector('input[type="file"]')).toBeNull();expect(host.textContent).not.toContain('移除');});
it('W85-Fix-C: ignores late uploadFile resolution after workspace change or unmount',async()=>{
  const onChange=vi.fn();
  let resolveUpload!:(f:{id:string;name:string})=>void;
  store.uploadFile.mockImplementationOnce(()=>new Promise(resolve=>{resolveUpload=resolve;}));
  render(['f1'],onChange);
  const input=host.querySelector('input[type="file"]') as HTMLInputElement;
  const file=new File(['x'],'迟到.png',{type:'image/png'});Object.defineProperty(input,'files',{configurable:true,value:[file]});
  await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
  store.workspace={id:'ws-2',revision:1};
  render(['f1'],onChange);
  await act(async()=>{resolveUpload({id:'f-stale',name:'迟到.png'});});
  expect(onChange).not.toHaveBeenCalled();

  let resolveUnmount!:(f:{id:string;name:string})=>void;
  store.uploadFile.mockImplementationOnce(()=>new Promise(resolve=>{resolveUnmount=resolve;}));
  const input2=host.querySelector('input[type="file"]') as HTMLInputElement;
  const file2=new File(['y'],'卸载.png',{type:'image/png'});Object.defineProperty(input2,'files',{configurable:true,value:[file2]});
  await act(async()=>{input2.dispatchEvent(new Event('change',{bubbles:true}));});
  act(()=>root.unmount());
  await act(async()=>{resolveUnmount({id:'f-unmount',name:'卸载.png'});});
  expect(onChange).not.toHaveBeenCalled();
  root=createRoot(host);
});

it('W85-Fix-C SF1/SF2: notifies onBusyChange(false) on unmount mid-upload and warns instead of dropping concurrent batches',async()=>{
  const onBusyChange=vi.fn();
  const onChange=vi.fn();
  let resolveFirst!:(f:{id:string;name:string})=>void;
  store.uploadFile.mockImplementationOnce(()=>new Promise(resolve=>{resolveFirst=resolve;}));
  act(()=>root.render(<MistRoot><DraftFiles ids={['f1']} onChange={onChange} onBusyChange={onBusyChange}/></MistRoot>));
  const input=host.querySelector('input[type="file"]') as HTMLInputElement;
  const f1=new File(['a'],'first.png',{type:'image/png'});
  Object.defineProperty(input,'files',{configurable:true,value:[f1]});
  await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(onBusyChange).toHaveBeenLastCalledWith(true);

  const f2=new File(['b'],'second.png',{type:'image/png'});
  Object.defineProperty(input,'files',{configurable:true,value:[f2]});
  await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(store.uploadFile).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('正在上传附件，请稍候再试');

  act(()=>root.unmount());
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
  await act(async()=>{resolveFirst({id:'f-late',name:'first.png'});});
  expect(onChange).not.toHaveBeenCalled();
  root=createRoot(host);
});

it('W85-Fix-C B1/SF2: useRecordFileUpload cancels cross-workspace attachment, clears staged/lost/failure, and warns on concurrent upload',async()=>{
  const onAttach=vi.fn().mockResolvedValue({});
  let latest!:ReturnType<typeof useRecordFileUpload>;
  function Harness(){
    latest=useRecordFileUpload([],onAttach);
    return <div>{latest.failure}</div>;
  }
  const renderHarness=()=>act(()=>root.render(
    <MistRoot>
      <Nav.Provider value={{route:{view:'customs',id:'r1'},go:vi.fn(),theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}>
        <Harness/>
      </Nav.Provider>
    </MistRoot>
  ));

  let resolveUpload!:(f:{id:string;name:string})=>void;
  store.uploadFile.mockImplementationOnce(()=>new Promise(resolve=>{resolveUpload=resolve;}));
  renderHarness();
  let firstPromise!:Promise<void>;
  await act(async()=>{
    firstPromise=latest.add([new File(['a'],'a.png',{type:'image/png'})]);
  });
  await act(async()=>{
    await latest.add([new File(['b'],'b.png',{type:'image/png'})]);
  });
  expect(store.uploadFile).toHaveBeenCalledTimes(1);
  expect(latest.failure).toBe('正在上传附件，请稍候再试');

  store.workspace={id:'ws-2',revision:1};
  renderHarness();
  expect(latest.busy).toBe(false);
  expect(latest.staged).toEqual([]);
  expect(latest.failure).toBe('');
  await act(async()=>{
    resolveUpload({id:'f-ws1',name:'a.png'});
    await firstPromise;
  });
  expect(onAttach).not.toHaveBeenCalled();
});
