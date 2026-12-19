// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,expect,it,vi} from 'vitest';
import {Kanban} from './patterns';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
let root:Root|undefined,host:HTMLDivElement;
function mount(onMove?: (id:string,column:string)=>void, onOpen?: (item:{id:string;name:string})=>void){
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 act(()=>root!.render(<Kanban columns={[{id:'working',title:'制作中',color:'var(--mist-accent)',items:[{id:'a',name:'任务A'},{id:'b',name:'任务B'}]},{id:'done',title:'待出运',color:'var(--mist-ok)',items:[]}]} itemKey={item=>item.id} renderCard={item=>item.name} onMove={onMove} onOpen={onOpen}/>));
 const cards=host.querySelectorAll<HTMLElement>('.mist-kb-card'),target=host.querySelectorAll<HTMLElement>('.mist-kb-col')[1];
 return {a:cards[0],b:cards[1],target};
}
function event(node:HTMLElement,type:string,init?:Record<string,unknown>){const e=new Event(type,{bubbles:true,cancelable:true});if(init)Object.assign(e,init);node.dispatchEvent(e);}
afterEach(()=>{act(()=>root?.unmount());root=undefined;host?.remove();});
it('delivers a synchronous fast drag before React renders the visual drag state',()=>{
 const onMove=vi.fn(),{a,target}=mount(onMove);
 act(()=>{event(a,'dragstart');event(target,'dragover');event(target,'drop');});
 expect(onMove).toHaveBeenCalledTimes(1);expect(onMove).toHaveBeenCalledWith('a','done');expect(a.hasAttribute('data-dragging')).toBe(false);
});

it('keeps visual dragging state while sending at most one move for repeated drops',()=>{
 const onMove=vi.fn(),{a,target}=mount(onMove);
 act(()=>event(a,'dragstart'));expect(a.dataset.dragging).toBe('true');
 act(()=>{event(target,'dragover');event(target,'drop');event(target,'drop');});
 expect(onMove).toHaveBeenCalledTimes(1);expect(onMove).toHaveBeenCalledWith('a','done');expect(a.hasAttribute('data-dragging')).toBe(false);expect(target.hasAttribute('data-over')).toBe(false);
});
it('clears the immediate drag identity when a drag ends without a drop',()=>{
 const onMove=vi.fn(),{a,target}=mount(onMove);
 act(()=>{event(a,'dragstart');event(a,'dragend');event(target,'drop');});
 expect(onMove).not.toHaveBeenCalled();expect(a.hasAttribute('data-dragging')).toBe(false);
});
it('uses the most recent drag identity even when multiple starts occur before rendering',()=>{
 const onMove=vi.fn(),{a,b,target}=mount(onMove);
 act(()=>{event(a,'dragstart');event(b,'dragstart');event(target,'drop');});
 expect(onMove).toHaveBeenCalledTimes(1);expect(onMove).toHaveBeenCalledWith('b','done');
});
it('does not flicker data-over when dragleave enters a descendant inside the column',()=>{
 const onMove=vi.fn(),{a,target}=mount(onMove);
 const sourceCol=host.querySelectorAll<HTMLElement>('.mist-kb-col')[0];
 act(()=>event(sourceCol,'dragover'));
 expect(sourceCol.dataset.over).toBe('true');
 act(()=>event(sourceCol,'dragleave',{relatedTarget:a}));
 expect(sourceCol.dataset.over).toBe('true');
 act(()=>event(sourceCol,'dragleave',{relatedTarget:target}));
 expect(sourceCol.hasAttribute('data-over')).toBe(false);
});
it('renders non-button cards without onOpen and button cards without nested controls when onOpen is provided',()=>{
 const onMove=vi.fn(),onOpen=vi.fn();
 const first=mount(onMove);
 expect(first.a.tagName).toBe('DIV');
 expect(host.querySelector('button button')).toBeNull();
 act(()=>root?.unmount());host.remove();
 const second=mount(onMove,onOpen);
 expect(second.a.tagName).toBe('BUTTON');
 expect(host.querySelector('button button')).toBeNull();
 const moveNext=host.querySelector<HTMLButtonElement>('[aria-label="移至 待出运"]')!;
 act(()=>moveNext.click());
 expect(onMove).toHaveBeenCalledExactlyOnceWith('a','done');
 expect(onOpen).not.toHaveBeenCalled();
 onMove.mockClear();
 act(()=>{second.a.focus();second.a.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true,cancelable:true}));});
 expect(onMove).toHaveBeenCalledExactlyOnceWith('a','done');
});

it('W76 P1-13: skips same-column drops and restores focus to the moved card after Shift+ArrowLeft/Right',()=>{
 const onMove=vi.fn(),{a}=mount(onMove);
 const sourceCol=host.querySelectorAll<HTMLElement>('.mist-kb-col')[0];
 act(()=>{event(a,'dragstart');event(sourceCol,'dragover');event(sourceCol,'drop');});
 expect(onMove).not.toHaveBeenCalled();
 expect(a.hasAttribute('data-dragging')).toBe(false);
 expect(sourceCol.hasAttribute('data-over')).toBe(false);

 act(()=>root?.unmount());host.remove();
 function StatefulBoard(){
  const [cols,setCols]=React.useState([{id:'working',title:'制作中',color:'var(--mist-accent)',items:[{id:'a',name:'任务A'}]},{id:'done',title:'待出运',color:'var(--mist-ok)',items:[] as Array<{id:string;name:string}>}]);
  const move=(key:string,to:string)=>setCols(prev=>{
   const found=prev.flatMap(c=>c.items).find(item=>item.id===key);
   if(!found)return prev;
   return prev.map(c=>c.id===to?{...c,items:[...c.items,found]}:{...c,items:c.items.filter(item=>item.id!==key)});
  });
  return <Kanban columns={cols} itemKey={item=>item.id} renderCard={item=>item.name} onMove={move} onOpen={()=>{}}/>;
 }
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 act(()=>root!.render(<StatefulBoard/>));
 const cardInFirst=host.querySelectorAll<HTMLElement>('.mist-kb-col')[0].querySelector<HTMLButtonElement>('.mist-kb-card')!;
 act(()=>{cardInFirst.focus();cardInFirst.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true,cancelable:true}));});
 const cardInSecond=host.querySelectorAll<HTMLElement>('.mist-kb-col')[1].querySelector<HTMLButtonElement>('.mist-kb-card')!;
 expect(cardInSecond.textContent).toBe('任务A');
 expect(document.activeElement).toBe(cardInSecond);

 act(()=>{cardInSecond.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',shiftKey:true,bubbles:true,cancelable:true}));});
 const cardBackInFirst=host.querySelectorAll<HTMLElement>('.mist-kb-col')[0].querySelector<HTMLButtonElement>('.mist-kb-card')!;
 expect(cardBackInFirst.textContent).toBe('任务A');
 expect(document.activeElement).toBe(cardBackInFirst);
});

it('W78 NOTE: expires pending focus after a rejected Shift+Arrow move so later unrelated moves do not steal focus', async () => {
 vi.useFakeTimers();
 try {
  let forceMove!: () => void;
  function RejectingBoard() {
   const [cols, setCols] = React.useState([
    { id: 'working', title: '制作中', color: 'var(--mist-accent)', items: [{ id: 'a', name: '任务A' }] },
    { id: 'done', title: '待出运', color: 'var(--mist-ok)', items: [] as Array<{ id: string; name: string }> },
   ]);
   forceMove = () => setCols([
    { id: 'working', title: '制作中', color: 'var(--mist-accent)', items: [] },
    { id: 'done', title: '待出运', color: 'var(--mist-ok)', items: [{ id: 'a', name: '任务A' }] },
   ]);
   return (
    <div>
     <button type="button" data-testid="elsewhere">其他控件</button>
     <Kanban columns={cols} itemKey={item => item.id} renderCard={item => item.name} onMove={() => { /* rejected */ }} onOpen={() => {}} />
    </div>
   );
  }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  act(() => root!.render(<RejectingBoard />));
  const card = host.querySelector<HTMLButtonElement>('.mist-kb-card')!;
  const elsewhere = host.querySelector<HTMLButtonElement>('[data-testid="elsewhere"]')!;
  act(() => {
   card.focus();
   card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
   elsewhere.focus();
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  act(() => { forceMove(); });
  expect(document.activeElement).toBe(elsewhere);
 } finally {
  vi.useRealTimers();
 }
});
