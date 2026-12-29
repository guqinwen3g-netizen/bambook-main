import {createContext,useCallback,useContext,useLayoutEffect,useMemo,useRef} from 'react';

export type PageNavigationGuard=((proceed:()=>void,onCancel?:()=>void)=>void)&{isActive?:()=>boolean;restore?:()=>void};
type RegisterGuard=(guard:PageNavigationGuard)=>()=>void;
export const PageNavigationGuardContext=createContext<RegisterGuard|undefined>(undefined);

const guardIsActive=(guard:PageNavigationGuard):boolean=>guard.isActive?guard.isActive():true;

type GuardEntry={guard:PageNavigationGuard;active:boolean};

/** Run all active guards in LIFO order; if any later guard cancels, restore earlier confirmed guards and invoke onCancel. */
export function runPageNavigationGuards(
  entries:Iterable<PageNavigationGuard|GuardEntry>,
  navigate:()=>void,
  onCancel?:()=>void,
){
  const normalized:GuardEntry[]=Array.from(entries,item=>typeof item==='function'?{guard:item,active:true}:item);
  const chain=normalized.filter(item=>item.active&&guardIsActive(item.guard)).reverse();
  const confirmed:GuardEntry[]=[];
  const cancelChain=()=>{
    for(const item of confirmed){if(item.active)item.guard.restore?.();}
    confirmed.length=0;
    onCancel?.();
  };
  const run=(index:number)=>{
    if(index>=chain.length){navigate();return;}
    const entry=chain[index]!;
    if(!entry.active||!guardIsActive(entry.guard)){run(index+1);return;}
    entry.guard(()=>{
      if(!entry.active)return;
      confirmed.push(entry);
      run(index+1);
    },cancelChain);
  };
  run(0);
}

/** Pages explicitly opt into guarding exits; completed writes and other pages keep normal navigation. */
export function usePageNavigationController(){
  const guards=useRef<GuardEntry[]>([]);
  const register=useCallback<RegisterGuard>(guard=>{
    const entry={guard,active:true};guards.current.push(entry);
    return()=>{entry.active=false;guards.current=guards.current.filter(item=>item!==entry);};
  },[]);
  const hasGuard=useCallback(()=>guards.current.some(item=>item.active&&guardIsActive(item.guard)),[]);
  const attempt=useCallback((navigate:()=>void,onCancel?:()=>void)=>{
    runPageNavigationGuards(guards.current,navigate,onCancel);
  },[]);
  return{register,attempt,hasGuard};
}

export function usePageNavigationGuard(guard:PageNavigationGuard,enabled:boolean){
  const register=useContext(PageNavigationGuardContext),current=useRef(guard);
  useLayoutEffect(()=>{current.current=guard;},[guard]);
  const invoke=useMemo<PageNavigationGuard>(()=>{
    const fn=((proceed:()=>void,onCancel?:()=>void)=>current.current(proceed,onCancel)) as PageNavigationGuard;
    fn.isActive=()=>guardIsActive(current.current);
    fn.restore=()=>{current.current.restore?.();};
    return fn;
  },[]);
  useLayoutEffect(()=>enabled?register?.(invoke):undefined,[register,invoke,enabled]);
}
