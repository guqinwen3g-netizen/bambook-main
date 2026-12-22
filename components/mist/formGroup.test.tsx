// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {Checkbox,ChoiceCards,Field,sanitizePastedNumber,SearchField,TextInput,UploadZone} from './form';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../services/interfaceLanguage';
import {getAllByRole,getByRole} from '@testing-library/dom';

it('moves and selects radio cards with arrow keys and keeps a single Tab stop',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);const changed:string[]=[];
 function Example(){const[value,setValue]=React.useState('fabric');return <Field group label="业务类型"><ChoiceCards ariaLabel="业务类型" value={value} onChange={next=>{changed.push(next);setValue(next);}} options={[{value:'fabric',title:'面料'},{value:'garment',title:'成衣'},{value:'service',title:'服务'}]}/></Field>;}
 const key=async(name:string)=>act(async()=>{document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true}));});
 try{await act(async()=>root.render(<Example/>));let radios=getAllByRole(host,'radio');expect(radios.map(r=>r.tabIndex)).toEqual([0,-1,-1]);radios[0].focus();await key('ArrowRight');radios=getAllByRole(host,'radio');expect(document.activeElement).toBe(radios[1]);expect(radios[1].getAttribute('aria-checked')).toBe('true');expect(radios.map(r=>r.tabIndex)).toEqual([-1,0,-1]);await key('ArrowUp');expect(document.activeElement).toBe(radios[0]);await key('ArrowLeft');expect(document.activeElement).toBe(radios[2]);await key('Home');expect(document.activeElement).toBe(radios[0]);await key('End');expect(document.activeElement).toBe(radios[2]);expect(changed).toEqual(['garment','fabric','service','fabric','service']);const event=new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true});document.activeElement!.dispatchEvent(event);expect(event.defaultPrevented).toBe(false);
 }finally{act(()=>root.unmount());host.remove();}
});
it('offers the first unselected radio card on Tab and leaves disabled cards inert',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);const changed:string[]=[];const options=[{value:'a',title:'客户要求'},{value:'b',title:'内部需求'}];
 try{await act(async()=>root.render(<ChoiceCards ariaLabel="发起方" value="" options={options} onChange={v=>changed.push(v)}/>));expect(getAllByRole(host,'radio').map(r=>r.tabIndex)).toEqual([0,-1]);await act(async()=>root.render(<ChoiceCards ariaLabel="发起方" value="a" options={options} disabled onChange={v=>changed.push(v)}/>));const radio=getByRole(host,'radio',{name:'客户要求'});await act(async()=>{radio.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));});expect(getAllByRole(host,'radio').map(r=>r.tabIndex)).toEqual([-1,-1]);expect(changed).toEqual([]);
 }finally{act(()=>root.unmount());host.remove();}
});

it('gives a multi-checkbox group its own name without changing individual control labels or toggling them from the group caption',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);let changes=0;
 try{await act(async()=>root.render(<Field group label="业务属性" full hint="影响本部门全部成员"><Checkbox checked onChange={()=>changes++} label="面料业务"/><Checkbox checked={false} onChange={()=>changes++} label="成衣业务"/></Field>));const group=host.querySelector('[role="group"]')!,caption=document.getElementById(group.getAttribute('aria-labelledby')!)!;expect(caption.textContent).toBe('业务属性');expect(group.hasAttribute('data-full')).toBe(true);const controls=[...host.querySelectorAll('input')];expect(controls.map(c=>[...c.labels!].map(l=>l.textContent))).toEqual([['面料业务'],['成衣业务']]);await act(async()=>caption.click());expect(changes).toBe(0);await act(async()=>controls[0].click());expect(changes).toBe(1);
 }finally{act(()=>root.unmount());host.remove();}
});
it('keeps the ordinary implicit single-input label and required marker',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{await act(async()=>root.render(<Field label="客户名称" required><TextInput defaultValue="Pine Studio"/></Field>));const input=host.querySelector('input')!;expect(input.labels).toHaveLength(1);expect(input.labels![0].tagName).toBe('LABEL');expect(input.labels![0].querySelector('.mist-field-label')?.textContent).toBe('客户名称*');expect(host.querySelector('[role="group"]')).toBeNull();
 }finally{act(()=>root.unmount());host.remove();}
});
it('keeps separate labelled groups distinct and retains the existing error and layout attributes',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 try{await act(async()=>root.render(<><Field group label="面料" error="请选择" full><Checkbox checked={false} label="塔丝隆" onChange={()=>{}}/></Field><Field group label="成衣" hint="可选提示"><Checkbox checked={false} label="外套" onChange={()=>{}}/></Field></>));const groups=[...host.querySelectorAll('[role="group"]')];expect(new Set(groups.map(g=>g.getAttribute('aria-labelledby'))).size).toBe(2);expect(groups.map(g=>document.getElementById(g.getAttribute('aria-labelledby')!)?.textContent)).toEqual(['面料','成衣']);expect(groups[0].getAttribute('data-error')).toBe('true');expect(groups[0].className).toBe('mist-field');expect(groups[0].querySelector('.mist-field-hint')?.getAttribute('role')).toBe('alert');expect(groups[1].querySelector('.mist-field-hint')?.getAttribute('role')).toBeNull();
 }finally{act(()=>root.unmount());host.remove();}
});

it('shows a clear button on non-empty enabled SearchField, clears and refocuses input, and hides when empty or disabled',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 const changes:string[]=[];
 function Example({initial='',disabled=false}:{initial?:string;disabled?:boolean}){
  const[q,setQ]=React.useState(initial);
  return <SearchField value={q} disabled={disabled} onChange={v=>{changes.push(v);setQ(v);}} placeholder="搜索订单"/>;
 }
 try{
  await act(async()=>root.render(<Example/>));
  expect(host.querySelector('label.mist-search')).not.toBeNull();
  expect(host.querySelector('button[aria-label="清除搜索"]')).toBeNull();

  await act(async()=>root.render(<Example key="filled" initial="SO-001"/>));
  const input=host.querySelector<HTMLInputElement>('input')!;
  const clearBtn=host.querySelector<HTMLButtonElement>('button[aria-label="清除搜索"]')!;
  expect(clearBtn).not.toBeNull();
  await act(async()=>{clearBtn.click();});
  expect(changes).toEqual(['']);
  expect(input.value).toBe('');
  expect(document.activeElement).toBe(input);
  expect(host.querySelector('button[aria-label="清除搜索"]')).toBeNull();

  await act(async()=>root.render(<Example key="disabled" initial="SO-002" disabled/>));
  expect(host.querySelector('button[aria-label="清除搜索"]')).toBeNull();
 }finally{act(()=>root.unmount());host.remove();}
});

it('prevents page scroll on Space in UploadZone and resets input value after onChange so re-uploading the same filename fires again',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 const received:string[][]=[];
 try{
  await act(async()=>root.render(<UploadZone onFiles={files=>received.push(files.map(f=>f.name))}/>));
  const zone=host.querySelector<HTMLElement>('.mist-upload')!;
  const input=host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const clickSpy=vi.spyOn(input,'click').mockImplementation(()=>{});

  const spaceEvent=new KeyboardEvent('keydown',{key:' ',bubbles:true,cancelable:true});
  await act(async()=>{zone.dispatchEvent(spaceEvent);});
  expect(spaceEvent.defaultPrevented).toBe(true);
  expect(clickSpy).toHaveBeenCalledTimes(1);

  const file=new File(['v1'],'quote.pdf',{type:'application/pdf'});
  Object.defineProperty(input,'files',{configurable:true,value:[file]});
  let trackedValue='C:\\fakepath\\quote.pdf';
  Object.defineProperty(input,'value',{configurable:true,get:()=>trackedValue,set:(v:string)=>{trackedValue=v;}});
  await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
  expect(received).toEqual([['quote.pdf']]);
  expect(trackedValue).toBe('');
 }finally{act(()=>root.unmount());host.remove();}
});

it('W66 P1-10: filters UploadZone dropped files by accept and truncates to 1 when multiple is false',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 const received:string[][]=[];
 const drop=(zone:HTMLElement,files:File[])=>{
  const evt=new Event('drop',{bubbles:true,cancelable:true});
  Object.defineProperty(evt,'dataTransfer',{value:{files}});
  zone.dispatchEvent(evt);
 };
 try{
  await act(async()=>root.render(<UploadZone accept=".pdf,image/*,text/csv" multiple={false} onFiles={files=>received.push(files.map(f=>f.name))}/>));
  const zone=host.querySelector<HTMLElement>('.mist-upload')!;
  const bad=new File(['x'],'notes.txt',{type:'text/plain'});
  const pdf=new File(['p'],'invoice.pdf',{type:'application/pdf'});
  const img=new File(['i'],'photo.png',{type:'image/png'});
  const csv=new File(['c'],'items.csv',{type:'text/csv'});

  await act(async()=>drop(zone,[bad]));
  expect(received).toEqual([]);

  await act(async()=>drop(zone,[bad,pdf,img,csv]));
  expect(received).toEqual([['invoice.pdf']]);

  await act(async()=>root.render(<UploadZone accept=".pdf,image/*,text/csv" multiple onFiles={files=>received.push(files.map(f=>f.name))}/>));
  await act(async()=>drop(zone,[bad,img,csv]));
  expect(received).toEqual([['invoice.pdf'],['photo.png','items.csv']]);
 }finally{act(()=>root.unmount());host.remove();}
});

it('sanitizes pasted currency, thousand-separated, and fullwidth numbers while preserving pure numbers and rejecting invalid text',()=>{
 expect(sanitizePastedNumber('¥1,234.56')).toBe('1234.56');
 expect(sanitizePastedNumber('￥ 1,234.56')).toBe('1234.56');
 expect(sanitizePastedNumber('$1,234.50')).toBe('1234.50');
 expect(sanitizePastedNumber('€ 99,500.00')).toBe('99500.00');
 expect(sanitizePastedNumber('£1,200')).toBe('1200');
 expect(sanitizePastedNumber('1,234.56 ¥')).toBe('1234.56');
 expect(sanitizePastedNumber('USD 1,234.56')).toBe('1234.56');
 expect(sanitizePastedNumber('USD1,234.56')).toBe('1234.56');
 expect(sanitizePastedNumber('1,234.56 CNY')).toBe('1234.56');
 expect(sanitizePastedNumber('RMB 88.50')).toBe('88.50');
 expect(sanitizePastedNumber('EUR 250')).toBe('250');
 expect(sanitizePastedNumber('GBP 45.2')).toBe('45.2');
 expect(sanitizePastedNumber('HKD 10,000')).toBe('10000');
 expect(sanitizePastedNumber('usd 1,000')).toBe('1000');
 expect(sanitizePastedNumber('-¥1,234.56')).toBe('-1234.56');
 expect(sanitizePastedNumber('¥-1,234.56')).toBe('-1234.56');
 expect(sanitizePastedNumber('USD -1,234.56')).toBe('-1234.56');
 expect(sanitizePastedNumber('-USD 1,234.56')).toBe('-1234.56');
 expect(sanitizePastedNumber('１２３４．５６')).toBe('1234.56');
 expect(sanitizePastedNumber('－１，２３４．５６')).toBe('-1234.56');
 expect(sanitizePastedNumber('  1 234.56\n')).toBe('1234.56');
 expect(sanitizePastedNumber('  42  ')).toBe('42');

 // 纯数字返回 null，不破坏原生粘贴与选区行为
 expect(sanitizePastedNumber('1234.56')).toBeNull();
 expect(sanitizePastedNumber('-123.45')).toBeNull();
 expect(sanitizePastedNumber('.5')).toBeNull();
 expect(sanitizePastedNumber('0')).toBeNull();

 // 非法文本/冲突货币/非有限数返回 null
 expect(sanitizePastedNumber('')).toBeNull();
 expect(sanitizePastedNumber('   ')).toBeNull();
 expect(sanitizePastedNumber('abc')).toBeNull();
 expect(sanitizePastedNumber('USD')).toBeNull();
 expect(sanitizePastedNumber('¥')).toBeNull();
 expect(sanitizePastedNumber('12.34.56')).toBeNull();
 expect(sanitizePastedNumber('$1,234.')).toBeNull();
 expect(sanitizePastedNumber('USD 1,234.')).toBeNull();
 expect(sanitizePastedNumber('100\t200')).toBeNull();
 expect(sanitizePastedNumber('100\n200')).toBeNull();
 expect(sanitizePastedNumber('¥100\r\n¥200')).toBeNull();
 expect(sanitizePastedNumber('$100¥')).toBeNull();
 expect(sanitizePastedNumber('-¥-123')).toBeNull();
 expect(sanitizePastedNumber('USD 100 EUR')).toBeNull();
 expect(sanitizePastedNumber('12$34')).toBeNull();
 expect(sanitizePastedNumber('USDX 100')).toBeNull();
 expect(sanitizePastedNumber('9'.repeat(400))).toBeNull();
});

it('cleans pasted noisy numbers into controlled and uncontrolled number TextInput and blurs focused number inputs on wheel',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host);
 document.body.append(host);
 const controlledChanges:string[]=[];
 const uncontrolledChanges:string[]=[];
 const customPaste=vi.fn((e:React.ClipboardEvent<HTMLInputElement>)=>e.preventDefault());
 const customWheel=vi.fn((e:React.WheelEvent<HTMLInputElement>)=>e.preventDefault());

 function makePaste(text:string){
  const event=new Event('paste',{bubbles:true,cancelable:true}) as Event&{clipboardData:{getData:(type:string)=>string}};
  Object.defineProperty(event,'clipboardData',{value:{getData:(type:string)=>(type==='text/plain'||type==='text'?text:'')}});
  return event;
 }

 function Example(){
  const[val,setVal]=React.useState('10');
  const[roVal,setRoVal]=React.useState('50');
  const[textVal,setTextVal]=React.useState('');
  return <>
   <TextInput aria-label="受控单价" type="number" value={val} onChange={e=>{controlledChanges.push(e.target.value);setVal(e.target.value);}}/>
   <TextInput aria-label="非受控数量" type="number" defaultValue="5" onChange={e=>uncontrolledChanges.push(e.target.value)}/>
   <TextInput aria-label="只读额度" type="number" readOnly value={roVal} onChange={e=>setRoVal(e.target.value)}/>
   <TextInput aria-label="自定义拦截" type="number" defaultValue="1" onPaste={customPaste} onWheel={customWheel}/>
   <TextInput aria-label="普通文本" type="text" value={textVal} onChange={e=>setTextVal(e.target.value)}/>
  </>;
 }

 try{
  await act(async()=>root.render(<Example/>));
  const controlled=host.querySelector<HTMLInputElement>('input[aria-label="受控单价"]')!;
  const uncontrolled=host.querySelector<HTMLInputElement>('input[aria-label="非受控数量"]')!;
  const readonlyInput=host.querySelector<HTMLInputElement>('input[aria-label="只读额度"]')!;
  const customInput=host.querySelector<HTMLInputElement>('input[aria-label="自定义拦截"]')!;
  const textInput=host.querySelector<HTMLInputElement>('input[aria-label="普通文本"]')!;

  // 1. 受控数字框粘贴带货币与千分位 -> preventDefault 并触发 React onChange 更新受控状态
  const noisyPaste=makePaste('¥1,234.56');
  await act(async()=>{controlled.dispatchEvent(noisyPaste);});
  expect(noisyPaste.defaultPrevented).toBe(true);
  expect(controlled.value).toBe('1234.56');
  expect(controlledChanges).toEqual(['1234.56']);

  // 2. 粘贴纯数字 -> 不阻止默认行为
  const purePaste=makePaste('88.5');
  await act(async()=>{controlled.dispatchEvent(purePaste);});
  expect(purePaste.defaultPrevented).toBe(false);
  expect(controlledChanges).toEqual(['1234.56']);

  // 3. 粘贴非法文本、尾随孤立小数点、多行/多列 Excel 复制 -> 不阻止默认行为且不清空原值/不合并放大
  for(const rejected of ['不是数字','$1,234.','100\t200','100\n200','$100¥']){
   const badPaste=makePaste(rejected);
   await act(async()=>{controlled.dispatchEvent(badPaste);});
   expect(badPaste.defaultPrevented).toBe(false);
  }
  expect(controlled.value).toBe('1234.56');
  expect(controlledChanges).toEqual(['1234.56']);

  // 4. 非受控数字框粘贴全角/货币代码 -> 更新 DOM 值并触发 onChange
  const fullwidthPaste=makePaste('USD ２，５００．７５');
  await act(async()=>{uncontrolled.dispatchEvent(fullwidthPaste);});
  expect(fullwidthPaste.defaultPrevented).toBe(true);
  expect(uncontrolled.value).toBe('2500.75');
  expect(uncontrolledChanges).toEqual(['2500.75']);

  // 5. 只读数字框不被粘贴篡改
  const roPaste=makePaste('¥9,999');
  await act(async()=>{readonlyInput.dispatchEvent(roPaste);});
  expect(roPaste.defaultPrevented).toBe(false);
  expect(readonlyInput.value).toBe('50');

  // 6. 外部 onPaste / onWheel 已 preventDefault 时尊重外部控制
  customInput.focus();
  const blockedPaste=makePaste('¥100');
  await act(async()=>{customInput.dispatchEvent(blockedPaste);});
  expect(customPaste).toHaveBeenCalledTimes(1);
  expect(customInput.value).toBe('1');
  await act(async()=>{customInput.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:100}));});
  expect(customWheel).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(customInput);

  // 7. 聚焦数字框滚轮触发 blur 防止静默改值；非数字文本框不受影响
  controlled.focus();
  expect(document.activeElement).toBe(controlled);
  await act(async()=>{controlled.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:120}));});
  expect(document.activeElement).not.toBe(controlled);

  textInput.focus();
  expect(document.activeElement).toBe(textInput);
  const textPaste=makePaste('¥1,234.56');
  await act(async()=>{textInput.dispatchEvent(textPaste);});
  expect(textPaste.defaultPrevented).toBe(false);
  await act(async()=>{textInput.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:120}));});
  expect(document.activeElement).toBe(textInput);
 }finally{act(()=>root.unmount());host.remove();}
});

it('W58: sanitizes pasted numbers on inputMode="decimal" and inputMode="numeric" TextInput controls',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host);
 document.body.append(host);
 const decChanges:string[]=[],numChanges:string[]=[];
 function makePaste(text:string){
  const event=new Event('paste',{bubbles:true,cancelable:true}) as Event&{clipboardData:{getData:(type:string)=>string}};
  Object.defineProperty(event,'clipboardData',{value:{getData:(type:string)=>(type==='text/plain'||type==='text'?text:'')}});
  return event;
 }
 function Example(){
  const[dec,setDec]=React.useState('');
  const[num,setNum]=React.useState('');
  return <>
   <TextInput aria-label="小数输入" inputMode="decimal" value={dec} onChange={e=>{decChanges.push(e.target.value);setDec(e.target.value);}}/>
   <TextInput aria-label="整数输入" inputMode="numeric" value={num} onChange={e=>{numChanges.push(e.target.value);setNum(e.target.value);}}/>
  </>;
 }
 try{
  await act(async()=>root.render(<Example/>));
  const decInput=host.querySelector<HTMLInputElement>('input[aria-label="小数输入"]')!;
  const numInput=host.querySelector<HTMLInputElement>('input[aria-label="整数输入"]')!;
  const p1=makePaste('$12.50');
  await act(async()=>{decInput.dispatchEvent(p1);});
  expect(p1.defaultPrevented).toBe(true);
  expect(decInput.value).toBe('12.50');
  expect(decChanges).toEqual(['12.50']);

  const p2=makePaste('１，５００');
  await act(async()=>{numInput.dispatchEvent(p2);});
  expect(p2.defaultPrevented).toBe(true);
  expect(numInput.value).toBe('1500');
  expect(numChanges).toEqual(['1500']);
 }finally{act(()=>root.unmount());host.remove();}
});

it('W156 Pack3: sets UploadZone aria-label fallback and announces rejected dropped files matching accept',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host);document.body.append(host);
 const drop=(zone:HTMLElement,files:File[])=>{
  const evt=new Event('drop',{bubbles:true,cancelable:true});
  Object.defineProperty(evt,'dataTransfer',{value:{files}});
  zone.dispatchEvent(evt);
 };
 try{
  await act(async()=>root.render(<UploadZone accept=".pdf" onFiles={()=>{}}/>));
  const zone=host.querySelector<HTMLElement>('.mist-upload')!;
  expect(zone.getAttribute('aria-label')).toBe('拖拽文件到这里，或点击上传');
  expect(host.querySelector('[role="alert"]')).toBeNull();

  await act(async()=>drop(zone,[new File(['x'],'notes.txt',{type:'text/plain'})]));
  // Alert MUST live outside role="button" container as a sibling
  expect(zone.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('此文件类型暂不支持');

  await act(async()=>drop(zone,[new File(['p'],'ok.pdf',{type:'application/pdf'})]));
  expect(host.querySelector('[role="alert"]')).toBeNull();

  await act(async()=>root.render(<UploadZone title={undefined} ariaLabel="上传附件" accept=".pdf" onFiles={()=>{}}/>));
  expect(host.querySelector<HTMLElement>('.mist-upload')?.getAttribute('aria-label')).toBe('上传附件');
 }finally{act(()=>root.unmount());host.remove();}
});

it('W5-B: forwards normalized accept to UploadZone file input and skips uiText on Checkbox preserveLabel',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host);
 document.body.append(host);
 await ensureEnglishCatalogue();
 setInterfaceLanguage('en-US');
 try{
  await act(async()=>root.render(<>
   <UploadZone accept=" .xlsx,.xls,.csv " onFiles={()=>{}}/>
   <UploadZone accept="   " onFiles={()=>{}}/>
   <Checkbox checked={false} onChange={()=>{}} label="审批" preserveLabel/>
   <Checkbox checked={false} onChange={()=>{}} label="审批"/>
  </>));
  const inputs=Array.from(host.querySelectorAll<HTMLInputElement>('input[type="file"]'));
  expect(inputs[0].getAttribute('accept')).toBe('.xlsx,.xls,.csv');
  expect(inputs[1].hasAttribute('accept')).toBe(false);
  const labels=Array.from(host.querySelectorAll<HTMLLabelElement>('.mist-check'));
  expect(labels[0].textContent).toBe('审批');
  expect(labels[1].textContent).not.toBe('审批');
 }finally{
  setInterfaceLanguage('zh-CN');
  act(()=>root.unmount());
  host.remove();
 }
});

it('W7-A P1-9: ignores UploadZone dragleave when moving onto a child element and clears over state when leaving outside',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
 const host=document.createElement('div'),root=createRoot(host);
 const outside=document.createElement('div');
 document.body.append(host,outside);
 try{
  await act(async()=>root.render(<UploadZone onFiles={()=>{}}/>));
  const zone=host.querySelector<HTMLElement>('.mist-upload')!;
  const child=zone.querySelector<HTMLElement>('b')!;
  await act(async()=>{
   const over=new Event('dragover',{bubbles:true,cancelable:true});
   zone.dispatchEvent(over);
  });
  expect(zone.getAttribute('data-over')).toBe('true');

  // Moving pointer over a child element fires dragleave with relatedTarget inside zone -> keep data-over
  await act(async()=>{
   const leaveChild=new MouseEvent('dragleave',{bubbles:true,cancelable:true,relatedTarget:child});
   zone.dispatchEvent(leaveChild);
  });
  expect(zone.getAttribute('data-over')).toBe('true');

  // Leaving outside the zone -> clear data-over
  await act(async()=>{
   const leaveOutside=new MouseEvent('dragleave',{bubbles:true,cancelable:true,relatedTarget:outside});
   zone.dispatchEvent(leaveOutside);
  });
  expect(zone.getAttribute('data-over')).toBeNull();
 }finally{
  act(()=>root.unmount());
  host.remove();
  outside.remove();
 }
});
