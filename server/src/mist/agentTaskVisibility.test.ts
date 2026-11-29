import { expect,it } from 'vitest';
import {createMistState} from '../shared/mistWorkspace';
import {randomUUID} from 'node:crypto';
import {collectTaskSources,prepareTaskSourceVisibility,taskScopeHash,taskSourcesVisible} from './agentTaskVisibility';
const state=()=>createMistState({id:randomUUID,actorName:'Test',now:'2026-11-01T00:00:00Z'},'empty');
it('preserves current full-object access across ordinary values and new optional fields, but not after source removal',()=>{
 const s=state();s.orders.push({id:'order',code:'SO-1',amount:10} as any);const refs=collectTaskSources({object:{type:'order',id:'order',data:s.orders[0]}},s,[]);
 s.orders[0].amount=20;(s.orders[0]as any).newReview={state:'reviewed'};expect(taskSourcesVisible(refs,taskScopeHash(),s,s)).toBe(true);
 s.orders=[];expect(taskSourcesVisible(refs,taskScopeHash(),s,s)).toBe(false);
});
it('retains only the recorded historical read of a removed line while its parent remains visible',()=>{
 const raw=state();
 raw.orders.push({id:'order',code:'SO-1'} as any);
 const historical={path:'orderLines',id:'line',partial:false,coverage:[],removedFromOrderId:'order'};
 const scopeHash=taskScopeHash();
 expect(taskSourcesVisible([historical],scopeHash,raw,raw)).toBe(true);
 expect(taskSourcesVisible([historical],scopeHash,{...raw,orders:[]},raw)).toBe(false);
 const recreated={...raw,orderLines:[{id:'line',orderId:'different-order'} as any]};
 expect(taskSourcesVisible([historical],scopeHash,raw,recreated)).toBe(false);
 expect(taskSourcesVisible([{...historical,removedFromOrderId:undefined}],scopeHash,raw,raw)).toBe(false);
 expect(taskSourcesVisible([historical,{path:'customers',id:'unrelated',partial:false,coverage:[]}],scopeHash,raw,raw)).toBe(false);
});

it('rejects changed team/department data boundaries even when module permissions are unchanged',()=>{
 const s=state(),old={userIds:['u'],teamIds:['a']};expect(taskSourcesVisible([],taskScopeHash(old,s),s,s,{userIds:['u'],teamIds:['b']})).toBe(false);
});
it('never restores an old complete ledger through a partial view, and partial source coverage may only stay or grow',()=>{
 const s=state();(s as any).orderCosts={expenses:[{id:'expense',amount:'100',shares:[{orderId:'a',amount:'50'},{orderId:'b',amount:'50'}]}]};
 const full=collectTaskSources({id:'expense'},s,[]),p=state();(p as any).partialExpenses=[{id:'expense',shares:[{orderId:'a',amount:'50'}],hiddenCount:1}];
 expect(taskSourcesVisible(full,taskScopeHash(),p,s)).toBe(false);
 const partial=collectTaskSources({id:'expense'},p,[]);(p as any).partialExpenses[0].shares[0].amount='60';expect(taskSourcesVisible(partial,taskScopeHash(),p,s)).toBe(true);
 (p as any).partialExpenses[0].shares.push({orderId:'c',amount:'10'});expect(taskSourcesVisible(partial,taskScopeHash(),p,s)).toBe(true);
 (p as any).partialExpenses[0].shares=[{orderId:'c',amount:'10'}];expect(taskSourcesVisible(partial,taskScopeHash(),p,s)).toBe(false);
});
it('does not confuse incidental old IDs in a visible private email with permission to the business record',()=>{
 const s=state();s.email.messages.push({id:'mail',links:[{kind:'order',id:'hidden-order'}]} as any);
 const refs=collectTaskSources({object:{type:'email',id:'mail',data:s.email.messages[0]}},s,[]);expect(refs.map(r=>r.id)).toEqual(['mail']);
 expect(()=>collectTaskSources({object:{type:'order',id:'hidden-order'}},s,[])).toThrow('来源已不可见');
});

it('builds one source lookup for the current activity response and checks each task separately',()=>{
 const raw=state(),projected=state(),scope={userIds:['operator'],teamIds:['sales']};
 const shown={id:'visible',code:'SO-1'} as (typeof raw.orders)[number];
 const hidden={id:'hidden',code:'SO-2'} as (typeof raw.orders)[number];
 raw.orders=[shown,hidden];
 let reads=0;
 Object.defineProperty(projected,'orders',{get:()=>{reads++;return [shown];}});
 const check=prepareTaskSourceVisibility(projected,raw,scope),scopeHash=taskScopeHash(scope,raw);
 const reference=(id:string)=>[{path:'orders',id,partial:false,coverage:[]}];
 expect(check([],scopeHash)).toBe(true);
 expect(check(reference('visible'),taskScopeHash({userIds:['operator'],teamIds:['other']},raw))).toBe(false);
 expect(reads).toBe(0);
 expect(check(reference('visible'),scopeHash)).toBe(true);
 expect(check(reference('hidden'),scopeHash)).toBe(false);
 expect(check(reference('visible'),scopeHash)).toBe(true);
 expect(reads).toBe(1);
 expect(prepareTaskSourceVisibility({...projected,orders:[]},raw,scope)(reference('visible'),scopeHash)).toBe(false);
});
