import {expect,it} from 'vitest';
import {createMistState} from '../shared/mistWorkspace';
import {AGENT_TASK_INTENT_KINDS,normalizeAgentTaskIntentRefs} from '../shared/mistAgentTasks';
import {taskIntentReadTargets,validateTaskIntentRefs,taskIntentRefsVisible,taskIntentCeilingAllows,nextTaskIntentRead} from './agentTaskIntentRefs';
import {AGENT_OBJECT_TYPES} from './agentRead';
const actor:any={userId:'owner',roles:[],departmentIds:[],authorizationLoaded:true,permissions:['orders:read','invoices:read']};
const state=()=>{const s=createMistState({id:()=>'',now:'2026-11-01T00:00:00Z',actorId:'owner',actorName:'owner'},'empty');s.orders.push({id:'order-A',code:'同名',ownerId:'owner'}as any);s.invoices.push({id:'invoice-A',code:'同名'}as any);return s;};
it('validates exact readable records and does not trust an unknown, hidden or foreign identity under a visible label',()=>{
 const visible=state();expect(validateTaskIntentRefs([{kind:'orders',id:'order-A'},{kind:'invoices',id:'invoice-A'}],actor,visible)).toEqual([{kind:'orders',id:'order-A'},{kind:'invoices',id:'invoice-A'}]);
 for(const id of['unknown','hidden-order','foreign-company-order'])expect(()=>validateTaskIntentRefs([{kind:'orders',id}],actor,visible)).toThrow('引用记录不存在');
 expect(taskIntentRefsVisible([{kind:'orders',id:'order-A'}],{...actor,permissions:['ai:chat']},visible)).toBe(false);expect(()=>validateTaskIntentRefs([{kind:'orders',id:'order-A'}],{...actor,permissions:[]},visible)).toThrow('引用记录不存在');
});
it('bounds and normalizes typed IDs without accepting labels, paths, empty IDs or other fields',()=>{
 expect(normalizeAgentTaskIntentRefs(undefined)).toEqual([]);expect(normalizeAgentTaskIntentRefs([{kind:'orders',id:'same'},{kind:'orders',id:'same'},{kind:'invoices',id:'same'}])).toEqual([{kind:'orders',id:'same'},{kind:'invoices',id:'same'}]);
 for(const value of[null,{},[{kind:'files',id:'f'}],[{kind:'orders',id:''}],[{kind:'orders',id:' x'}],[{kind:'orders',id:'x',label:'伪造显示名'}],Array.from({length:13},(_,i)=>({kind:'orders',id:String(i)}))])expect(()=>normalizeAgentTaskIntentRefs(value)).toThrow();
});
it('maps every allowed intent kind to a real existing get object type and checks the delegated read ceiling',()=>{
 const pairs=[['orders','order'],['invoices','invoice'],['customers','customer'],['purchases','purchase'],['shipments','shipment'],['developments','development'],['risks','risk']]as const;
 expect(taskIntentReadTargets(pairs.map(([kind])=>({kind,id:kind})))).toEqual(pairs.map(([kind,type])=>({type,id:kind})));expect(taskIntentCeilingAllows([{kind:'orders',id:'order-A'}],['orders:read'])).toBe(true);expect(taskIntentCeilingAllows([{kind:'orders',id:'order-A'}],['ai:chat'])).toBe(false);
 for(const [,type]of pairs)expect(AGENT_OBJECT_TYPES.some(t=>t.type===type)).toBe(true);
});
it('requires completed exact MCP gets and preserves failed and compacted read boundaries',()=>{
 const refs=[{kind:'orders',id:'A'},{kind:'invoices',id:'B'}]as const,step=(type:string,id:string,result?:unknown,compacted?:boolean)=>({id:'step',at:'2026-11-01T00:00:00Z',plan:{name:'bambook_get',arguments:{type,id}},result,compacted});
 expect(nextTaskIntentRead([...refs],[]).plan).toEqual({name:'bambook_get',arguments:{type:'order',id:'A'}});
 expect(nextTaskIntentRead([...refs],[step('order','A')]).plan?.arguments.id).toBe('A');expect(nextTaskIntentRead([...refs],[step('invoice','A',{object:{id:'A'}})]).plan?.arguments.type).toBe('order');
 expect(nextTaskIntentRead([...refs],[step('order','A',{object:{id:'other'}})])).toEqual({failed:true});expect(nextTaskIntentRead([...refs],[step('order','A',{error:true})])).toEqual({failed:true});
 expect(nextTaskIntentRead([...refs],[step('order','A',{object:{id:'A'},truncated:true})]).plan?.arguments).toEqual({type:'invoice',id:'B'});
 expect(nextTaskIntentRead([...refs],[step('order','A',{truncated:true},true)]).plan?.arguments.id).toBe('B');expect(nextTaskIntentRead([...refs],[step('order','A',{error:true},true)])).toEqual({failed:true});
});

it('Track C P1-5: supports all 15 @reference intent kinds and enforces pricing:read on fabricCostStandards', () => {
  expect(AGENT_TASK_INTENT_KINDS).toHaveLength(15);
  const allRefs = AGENT_TASK_INTENT_KINDS.map(kind => ({ kind, id: `id-${kind}` }));
  expect(normalizeAgentTaskIntentRefs(allRefs.slice(0, 12))).toHaveLength(12);
  const targets = taskIntentReadTargets(allRefs);
  expect(targets).toHaveLength(15);
  for (const target of targets) {
    expect(AGENT_OBJECT_TYPES.some(t => t.type === target.type), `missing type ${target.type}`).toBe(true);
  }

  const visible = state();
  visible.platform.fabricCostStandards = [{ id: 'fcs-1', name: '精纺标准' } as any];
  visible.fulfillment.qcTasks = [{ id: 'qc-1', code: 'QC-01' } as any];
  visible.fulfillment.shippingPlans = [{ id: 'sp-1', code: 'SP-01' } as any];

  const noPricing: any = { ...actor, permissions: ['qc:read', 'shipments:read'] };
  const pricingOnly: any = { ...actor, permissions: ['pricing:read', 'qc:read', 'shipments:read'] };
  const pricingAndCost: any = { ...actor, permissions: ['pricing:read', 'sensitive:cost', 'qc:read', 'shipments:read'] };

  // Without pricing:read, fabricCostStandards must be rejected / invisible / denied by ceiling
  expect(() => validateTaskIntentRefs([{ kind: 'fabricCostStandards', id: 'fcs-1' }], noPricing, visible)).toThrow('引用记录不存在');
  expect(taskIntentRefsVisible([{ kind: 'fabricCostStandards', id: 'fcs-1' }], noPricing, visible)).toBe(false);
  expect(taskIntentCeilingAllows([{ kind: 'fabricCostStandards', id: 'fcs-1' }], ['qc:read'])).toBe(false);

  // With pricing:read (even without sensitive:cost), sales can @reference fabricCostStandards (bambook_get returns redacted catalog)
  expect(validateTaskIntentRefs([{ kind: 'fabricCostStandards', id: 'fcs-1' }], pricingOnly, visible)).toHaveLength(1);
  expect(taskIntentRefsVisible([{ kind: 'fabricCostStandards', id: 'fcs-1' }], pricingOnly, visible)).toBe(true);
  expect(taskIntentCeilingAllows([{ kind: 'fabricCostStandards', id: 'fcs-1' }], ['pricing:read'])).toBe(true);

  // With both pricing:read and sensitive:cost, fabricCostStandards passes along with new kinds (qcTasks, shippingPlans)
  expect(validateTaskIntentRefs([
    { kind: 'fabricCostStandards', id: 'fcs-1' },
    { kind: 'qcTasks', id: 'qc-1' },
    { kind: 'shippingPlans', id: 'sp-1' },
  ], pricingAndCost, visible)).toHaveLength(3);
  expect(taskIntentRefsVisible([{ kind: 'fabricCostStandards', id: 'fcs-1' }], pricingAndCost, visible)).toBe(true);
  expect(taskIntentCeilingAllows([{ kind: 'fabricCostStandards', id: 'fcs-1' }], ['pricing:read', 'sensitive:cost'])).toBe(true);
});
