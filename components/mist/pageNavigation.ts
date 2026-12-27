import {createContext,useCallback,useContext,useLayoutEffect,useMemo,useRef} from 'react';

export type PageNavigationGuard=((proceed:()=>void)=>void)&{isActive?:()=>boolean};
type RegisterGuard=(guard:PageNavigationGuard)=>()=>void;
export const PageNavigationGuardContext=createContext<RegisterGuard|undefined>(undefined);

const guardIsActive=(guard:PageNavigationGuard):boolean=>guard.isActive?guard.isActive():true;

/** Pages explicitly opt into guarding exits; completed writes and other pages keep normal navigation. */
export function usePageNavigationController(){
  const guards=useRef<Array<{guard:PageNavigationGuard;active:boolean}>>([]);
  const register=useCallback<RegisterGuard>(guard=>{
    const entry={guard,active:true};guards.current.push(entry);
    return()=>{entry.active=false;guards.current=guards.current.filter(item=>item!==entry);};
  },[]);
  const hasGuard=useCallback(()=>guards.current.some(item=>item.active&&guardIsActive(item.guard)),[]);
  const attempt=useCallback((navigate:()=>void)=>{
    for(let i=guards.current.length-1;i>=0;i--){
      const entry=guards.current[i]!;
      if(entry.active&&guardIsActive(entry.guard)){
        entry.guard(()=>{if(entry.active)navigate();});
        return;
      }
    }
    navigate();
  },[]);
  return{register,attempt,hasGuard};
}

export function usePageNavigationGuard(guard:PageNavigationGuard,enabled:boolean){
  const register=useContext(PageNavigationGuardContext),current=useRef(guard);
  useLayoutEffect(()=>{current.current=guard;},[guard]);
  const invoke=useMemo<PageNavigationGuard>(()=>{
    const fn=((proceed:()=>void)=>current.current(proceed)) as PageNavigationGuard;
    fn.isActive=()=>guardIsActive(current.current);
    return fn;
  },[]);
  useLayoutEffect(()=>enabled?register?.(invoke):undefined,[register,invoke,enabled]);
}
