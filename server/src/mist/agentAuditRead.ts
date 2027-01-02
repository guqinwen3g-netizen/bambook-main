import type { TokenPayload } from '../auth/service';
import { createHash } from 'node:crypto';
import { hasScope } from '../auth/permissionService';
import type { MistState } from '../shared/mistWorkspace';
import { MIST_LOGISTICS_DUTY } from '../shared/mistWorkspacePure';
import type { AgentAuditDetail, AgentAuditEntry, AgentAuditVisibleChange } from '../shared/mistAgentAudit';
import { AGENT_AUDIT_FIELD_LABELS, agentAuditActionLabel } from '../shared/mistAgentAudit';
import { MIST_READ_SECTIONS, canReadBomCost, canReadFabricCost, canReadSupplierBank, collectCompanyBankMaskHints, collectHiddenPartyNamesForActor, collectSupplierBankMaskHints, filterSupplierBankHintsForHuman, isAgentPrincipalLike, isPlainObject, maskAgentBankValue, maskExplicitSwiftLabels, maskKnownBankHintsOnly, maskLabeledBankAccounts, maskQuotationProfitText, maskSensitiveCommandInput, maskSupplierBankSummary, maskSupplierBankTextWithHints, projectBomRecord, replaceKnownPartyNames, unwrapProposalCommand } from './access';
import { sanitizeFabricReviewReason } from '../shared/mistFabricCosting';
import { AGENT_OBJECT_TYPES, maskFabricCostCalcResult } from './agentRead';
import { AGENT_AUDIT_FIELD, AGENT_AUDIT_HASH, agentAuditReceiptId, redactAgentAuditValue, type AgentCommandAudit, type AgentAuditChange } from './agentAudit';

const plain = (v: any): boolean => isPlainObject(v);
const own = (v: any, k: string) => plain(v) && Object.prototype.hasOwnProperty.call(v, k);
function same(a:any,b:any):boolean {
  if(a===b)return true;
  if(Array.isArray(a)&&Array.isArray(b))return a.length===b.length&&a.every((v,i)=>same(v,b[i]));
  if(plain(a)&&plain(b)){const keys=Object.keys(a);return keys.length===Object.keys(b).length&&keys.every(k=>own(b,k)&&same(a[k],b[k]));}
  return false;
}
/** A projected subtotal is not the original historical total. Keep only actual values still visible,
 * rather than presenting a newly derived partial value as a committed change. */
function visibleHistoricalValue(raw:any, projected:any):any {
  if(same(raw,projected))return projected;
  if(Array.isArray(raw)&&Array.isArray(projected))return projected.flatMap(item=>{
    const original=plain(item)&&typeof item.id==='string'?raw.find(v=>v?.id===item.id):raw.find(v=>same(v,item));
    if(original===undefined)return[];const value=visibleHistoricalValue(original,item);return value===undefined?[]:[value];
  });
  if(plain(raw)&&plain(projected))return Object.fromEntries(Object.keys(projected).flatMap(key=>{
    if(!own(raw,key))return[];const value=visibleHistoricalValue(raw[key],projected[key]);return value===undefined?[]:[[key,value]];
  }));
  return undefined;
}
const SYSTEM = new Set(['events', 'tasks', 'notifications', 'agentProposals', 'reviewerIds', 'schemaVersion']);
const PERSONAL = new Set(['calendar', 'files']);
const PRIMARY_TYPES:[string,string][]=[['payable.settlement.','payable_settlement'],['payable.bill.','payable_bill'],['payable.request.','payment_request'],['payable.payment.','supplier_payment'],['finance.domesticInvoice.','invoice'],['finance.invoice.','invoice'],['fulfillment.procurement.','purchase'],['market.quotation.','quotation'],['order.','order'],['production.','production'],['market.customer.','customer'],['customer.','customer'],['market.supplier.','supplier'],['development.','development'],['contact.','contact']];

/** Partial ledger projections deliberately live outside full collections. Reattach ONLY those
 * already-authorized header/line fields for delta comparison; never recreate hidden totals. */
function mergeAuditRows(rows: any[] | undefined, extra: any[]): any[] {
  const base = Array.isArray(rows) ? rows : [];
  if (!extra.length) return base;
  const seen = new Set(base.map((r: any) => r?.id));
  let out: any[] | undefined;
  for (const row of extra) {
    if (!seen.has(row.id)) {
      seen.add(row.id);
      (out ??= [...base]).push(row);
    }
  }
  return out ?? base;
}
function auditReadView(state:MistState):MistState {
  const bills=(state.partialPayableBills??[]).map(({hiddenCount,voided,...row})=>row);
  const expenses=(state.partialExpenses??[]).map(({hiddenCount,voided,...row})=>row);
  const receipts=(state.partialReceipts??[]).map(({hiddenCount,visibleAllocatedAmount,...row})=>row);
  const statements=(state.partialStatements??[]).map((row:any)=>({id:row.id,customerId:row.customerId,statementNo:row.statementNo,asOf:row.asOf,sections:row.sections.map((section:any)=>({currency:section.currency,lines:section.lines}))}));
  const lcs=(state.partialLettersOfCredit??[]).map(({hiddenCount,cancelled,...row})=>row);
  const next={...state} as any;
  next.payables={...next.payables,bills:mergeAuditRows(next.payables?.bills,bills)};
  next.orderCosts={...next.orderCosts,expenses:mergeAuditRows(next.orderCosts?.expenses,expenses)};
  next.receipts=mergeAuditRows(next.receipts,receipts);
  next.customerStatements=mergeAuditRows(next.customerStatements,statements);
  next.letterOfCredits=mergeAuditRows(next.letterOfCredits,lcs);
  return next;
}

/** For another actor, prove each original input value against this operation's visible primary
 * record. Unknown/ignored request fields are not company-wide business data. */
function evidencedInput(payload:Record<string,unknown>,contexts:any[]):Record<string,unknown>|undefined {
  const result:Record<string,unknown>={};
  for(const [key,value] of Object.entries(payload)){
    const values=contexts.flatMap(c=>[c,c?.confirmation,c?.approval,c?.reversed,c?.returned].filter(record=>own(record,key)).map(record=>record[key]));
    if(values.some(v=>same(v,value)))Object.defineProperty(result,key,{value,writable:true,enumerable:true,configurable:true});
    else if(['input','patch'].includes(key)&&plain(value)){const child=evidencedInput(value as Record<string,unknown>,contexts);if(child)Object.defineProperty(result,key,{value:child,writable:true,enumerable:true,configurable:true});}
  }
  return Object.keys(result).length?result:undefined;
}
const FIELDS=AGENT_AUDIT_FIELD_LABELS;
function unwrapAuditCommand(command: AgentCommandAudit['command']): { command: AgentCommandAudit['command']; ok: boolean } {
  const res = unwrapProposalCommand(command?.type, command?.payload);
  if (res.tooDeep || res.invalid || !res.targetPayload) {
    return { command: { type: '', payload: {} }, ok: false };
  }
  return { command: { type: res.targetType, payload: res.targetPayload }, ok: true };
}
const bodyOf = (a: AgentCommandAudit): AgentCommandAudit['command'] => unwrapAuditCommand(a.command).command;
export function agentAuditLabel(type: string) { return agentAuditActionLabel(type); }
export function auditFromReceipt(row: any, workspaceId: string): AgentCommandAudit | undefined {
  const a = row?.result?.[AGENT_AUDIT_FIELD];
  if (row?.workspaceId!==workspaceId || row?.inputHash !== AGENT_AUDIT_HASH || !plain(a) || a.schemaVersion !== 1 || a.workspaceId !== workspaceId || typeof a.requestId!=='string' || typeof a.actor?.name!=='string' || typeof a.actor?.id!=='string' || row.requestId !== agentAuditReceiptId(a.requestId) || row.actorId !== a.actor.id || !plain(a.command?.payload) || typeof a.command.type !== 'string' || !Array.isArray(a.changes) || typeof a.at!=='string' || !Number.isFinite(Date.parse(a.at))) return;
  if (a.command.type === 'agent.proposal.create') {
    const unwrapped = unwrapProposalCommand(a.command.type, a.command.payload);
    if (unwrapped.tooDeep || unwrapped.invalid || !unwrapped.targetPayload) return;
  }
  if (!['agent','human_confirmation','human_rejection'].includes(a.source) || !['executed','proposed','confirmed','rejected'].includes(a.phase) || ![a.requestedRevision,a.baseRevision,a.committedRevision].every(n => Number.isSafeInteger(n) && n >= 0)) return;
  if (a.changes.some((c: any) => !['add','remove','replace','reorder'].includes(c.operation) || !Array.isArray(c.path) || !c.path.length || c.path.length > 40 || c.path.some((p: any) => typeof p !== 'string' || !/^[ki]:.+/.test(p)))) return;
  return a;
}
export function auditMatchesParent(a:AgentCommandAudit,parent:any){return parent?.workspaceId===a.workspaceId&&parent.requestId===a.requestId&&parent.actorId===a.actor.id&&parent.expectedRevision===a.requestedRevision&&parent.result?.revision===a.committedRevision;}
export function auditEntry(a: AgentCommandAudit): AgentAuditEntry {
  const type = bodyOf(a).type;
  return { requestId:a.requestId,at:a.at,actor:a.actor,source:a.source,phase:a.phase,commandType:a.command.type,requestedCommandType:type,label:agentAuditLabel(type),agentSessionId:a.agentSessionId,...(a.agentIdentity?{agentIdentity:a.agentIdentity}:{}), ...(a.proposalId ? {proposalId:a.proposalId}:{}),requestedRevision:a.requestedRevision,baseRevision:a.baseRevision,committedRevision:a.committedRevision };
}
function read(root: any, path: string[]): any {
  let value = root;
  for (const part of path) {
    if (part.startsWith('k:')) value = own(value, part.slice(2)) ? value[part.slice(2)] : undefined;
    else value = Array.isArray(value) ? value.find(item => item?.id === part.slice(2)) : undefined;
  }
  return value;
}
const cloneLeaf=(v:any)=>(v!==null&&typeof v==='object')?structuredClone(v):v;
function define(root: any, path: string[], present: boolean, value: any, position?: number) {
  let parent = root;
  for (let index = 0; index < path.length; index++) {
    const part = path[index], last = index === path.length - 1;
    if (part.startsWith('k:')) {
      if (!plain(parent)) return;
      const key = part.slice(2);
      if (last) { if (!present) delete parent[key]; else Object.defineProperty(parent,key,{value:cloneLeaf(value),writable:true,enumerable:true,configurable:true}); return; }
      if (!own(parent,key) || !parent[key] || typeof parent[key] !== 'object') Object.defineProperty(parent,key,{value:path[index+1].startsWith('i:')?[]:{},writable:true,enumerable:true,configurable:true});
      parent = parent[key];
    } else {
      if (!Array.isArray(parent)) return;
      const id = part.slice(2), found = parent.findIndex(item => item?.id === id);
      if (last) {
        if (found >= 0) parent.splice(found,1);
        if (present) parent.splice(Number.isSafeInteger(position)?Math.min(Math.max(position!,0),parent.length):parent.length,0,cloneLeaf(value));
        return;
      }
      if (found < 0) { parent.push({id}); parent=parent[parent.length-1]; } else parent=parent[found];
    }
  }
}
function knownPermission(path: string[], actor: TokenPayload) {
  const keys = path.filter(p=>p.startsWith('k:')).map(p=>p.slice(2));
  const section = MIST_READ_SECTIONS.filter(s=>s.paths.some(prefix=>prefix.every((p,i)=>p===keys[i]))).sort((a,b)=>Math.max(...b.paths.map(p=>p.length))-Math.max(...a.paths.map(p=>p.length)))[0];
  if(section)return section.permissions.every(p=>hasScope(actor,p));
  if(PERSONAL.has(keys[0]))return true;
  if(keys[0]==='settings')return hasScope(actor,'settings:system:read');
  if(['members','memberIds','memberLog','memberGroups','teamScopes'].includes(keys[0]))return hasScope(actor,'hr:write');
  return false;
}
function currentlyHidden(path: string[], raw: MistState, visible: MistState) {
  for(let i=0;i<path.length;i++)if(path[i].startsWith('i:') && read(raw,path.slice(0,i+1))!==undefined && read(visible,path.slice(0,i+1))===undefined)return true;
  return false;
}
function ids(state: MistState, output = new Set<string>(), labels?:Map<string,string>,locations?:Map<string,string>) {
  const rows=(root:any,path:string[])=>{
    if(Array.isArray(root)){for(const item of root)rows(item,path);return;}
    if(!plain(root))return;
    // Only authoritative collection records establish visibility. A proposal payload or frozen
    // snapshot mentioning an id must not grant access to the record bearing that id.
    const id=typeof root.id==='string'?root.id:typeof root.userId==='string'?root.userId:undefined;
    if(id){output.add(id);locations?.set(JSON.stringify([...path,'i:'+id]),id);const label=[root.code,root.name,root.title,root.subject,root.displayName].find(v=>typeof v==='string'&&v.trim());if(label&&labels){const text=label.slice(0,120);if(!labels.has(id))labels.set(id,text);else if(labels.get(id)!==text)labels.set(id,'');}return;}
    for(const [key,value] of Object.entries(root))rows(value,[...path,'k:'+key]);
  };
  for(const path of [...MIST_READ_SECTIONS.flatMap(s=>s.paths),['files'],['calendar'],['members']]){const segments=path.map(k=>'k:'+k);rows(read(state,segments),segments);}
  return output;
}
function referencesVisible(value: any, known: Set<string>, visible: Set<string>,hidden:Set<string>, key=''): boolean {
  if(typeof value==='string')return !hidden.has(value)&&(!known.has(value)||visible.has(value)) && (!/(?:Id|Ids)$|^id$/.test(key)||known.has(value)&&visible.has(value));
  if(Array.isArray(value))return value.every(v=>referencesVisible(v,known,visible,hidden,key));
  if(plain(value))return Object.entries(value).every(([k,v])=>referencesVisible(v,known,visible,hidden,k));
  return true;
}
function scopeReadable(actor: TokenPayload, scope: string): boolean {
  if (scope === 'ai:chat' || scope.endsWith(':admin')) return hasScope(actor, scope as any);
  if (scope === MIST_LOGISTICS_DUTY) return hasScope(actor, 'shipments:read');
  return hasScope(actor, (scope.split(':')[0] + ':read') as any);
}
export function readableCommand(command: AgentCommandAudit['command'], actor: TokenPayload, permission: (c: any)=>string|readonly string[]|null) {
  if (!command || typeof command.type !== 'string') return false;
  let effective = command;
  if (command.type === 'agent.proposal.create') {
    const unwrapped = unwrapAuditCommand(command);
    if (!unwrapped.ok) return false;
    effective = unwrapped.command;
  }
  if(effective.type.startsWith('teamScope.'))return hasScope(actor,'hr:write');
  if(effective.type.startsWith('settings.'))return hasScope(actor,'settings:system:read');
  if(['finance.account.save','finance.account.close','finance.account.reopen'].includes(effective.type))return hasScope(actor,'vouchers:write');
  if(effective.type==='finance.account.assign')return hasScope(actor,'vouchers:write')&&hasScope(actor,'invoices:read');
  if(effective.type.startsWith('funding.'))return hasScope(actor,'finance:read')&&hasScope(actor,'invoices:read')&&hasScope(actor,'vouchers:read');
  const p = (effective.payload && typeof effective.payload === 'object' ? effective.payload : {}) as Record<string, unknown>;
  const pInput = (p.input && typeof p.input === 'object' ? p.input : {}) as Record<string, unknown>;
  if((effective.type.startsWith('payable.')||effective.type.startsWith('market.supplier.bank.')||effective.type.startsWith('cost.expense.')||effective.type.startsWith('finance.receipt.')||effective.type.startsWith('finance.payment.')||effective.type==='finance.reconcile'||effective.type.startsWith('finance.advance.')||effective.type==='finance.acceptSuggestions'||effective.type==='finance.importReceipts'||effective.type.startsWith('finance.allocation.')||effective.type.startsWith('finance.period.')||effective.type.startsWith('opening.payable.')) && (!hasScope(actor,'invoices:read')||!hasScope(actor,'vouchers:read')))return false;
  if((effective.type.startsWith('opening.payable.')||effective.type.startsWith('market.supplier.bank.')||effective.type.startsWith('market.product.source.')||effective.type.startsWith('rfq.')||effective.type.startsWith('development.trimTask.')||effective.type.startsWith('sourcing.purchase.')||effective.type==='fabric.answer'||effective.type==='fabric.confirm'||effective.type==='fulfillment.materials.deliver'||effective.type==='development.reference.dispatch'||effective.type==='development.reference.return'||effective.type==='development.incoming.dispatch'||effective.type==='development.incoming.return'||effective.type==='development.notice.generate'||effective.type==='platform.claim.notify'||effective.type.startsWith('platform.claim.recovery.')||['market.relation.linkSupplier','market.relation.linkCustomer','market.relation.unlinkSupplier','fulfillment.claimInventory.repair.dispatch','fulfillment.claimInventory.repair.return','fulfillment.claimInventory.repair.record'].includes(effective.type)) && !hasScope(actor,'suppliers:read'))return false;
  if(effective.type==='platform.fabricCost.standard.save'&&(Boolean(p.supplierId)||Boolean(pInput.supplierId))&&!hasScope(actor,'suppliers:read'))return false;
  if(effective.type==='fulfillment.claimInventory.warehouse.save'&&(p.custodian==='supplier'||pInput.custodian==='supplier'||p.kind==='supplier'||Boolean(p.supplierId)||pInput.kind==='supplier'||Boolean(pInput.supplierId))&&!hasScope(actor,'suppliers:read'))return false;
  if(effective.type.startsWith('market.relation.')&&(p.category==='Supplier'||Boolean(p.supplierId)||pInput.category==='Supplier'||Boolean(pInput.supplierId))&&!hasScope(actor,'suppliers:read'))return false;
  if((effective.type==='market.attachment.set'||effective.type==='market.contact.save'||effective.type==='market.contact.delete')&&(p.kind==='supplier'||pInput.kind==='supplier')&&!hasScope(actor,'suppliers:read'))return false;
  const pOffer = (p.offer && typeof p.offer === 'object' ? p.offer : (pInput.offer && typeof pInput.offer === 'object' ? pInput.offer : {})) as Record<string, unknown>;
  if(effective.type.startsWith('development.material.')&&(Boolean(p.offerSupplierId)||Boolean(p.manufacturerRelationId)||Boolean(p.manufacturerName)||Boolean(pInput.offerSupplierId)||Boolean(pInput.manufacturerRelationId)||Boolean(pInput.manufacturerName)||Boolean(pOffer.supplierId)||Boolean(pOffer.offerSupplierId))&&!hasScope(actor,'suppliers:read'))return false;
  if(effective.type==='market.import'&&((p.kind==='supplier'||pInput.kind==='supplier')&&!hasScope(actor,'suppliers:read')||(p.kind==='customer'||pInput.kind==='customer')&&!hasScope(actor,'relations:read')))return false;
  try { const scope=permission(effective);if(typeof scope==='string')return scopeReadable(actor,scope);if(Array.isArray(scope))return scope.some(item=>scopeReadable(actor,item));return /^(calendar\.|notification\.|task\.)/.test(effective.type)||effective.type==='review.escalate'||effective.type==='agent.proposal.reject'||effective.type==='agent.task.cancel'; } catch{return false;}
}

const FABRIC_COST_AUDIT_COLLECTIONS = new Set(['fabricCostStandards', 'fabricCostMaterials', 'fabricCostSnapshots']);
const FABRIC_COST_STD_SAFE_FIELDS = new Set(['id', 'version', 'active', 'effectiveFrom', 'seriesAddons', 'finishAddons']);
const FABRIC_COST_MAT_SAFE_FIELDS = new Set(['id', 'name', 'fiberKey', 'spec', 'isSpecialFiber']);
const FABRIC_COST_SNAP_HIDDEN_FIELDS = new Set([
  'supplierId', 'standardName', 'note',
  'backingMaterialPrice', 'finishAddonBackingPrices', 'overridePricePerKg',
  'rawMaterialLines', 'rawMaterialCostCny', 'baseProcessingFee', 'orderTierAdjustment',
  'weightAdjustment', 'matchedOrderTier', 'matchedYarnTier', 'finalExFactoryPriceCnyExact', 'notices',
]);

function redactFabricCostStandardRow(row: any) {
  if (!plain(row)) return undefined;
  return {
    id: row.id,
    version: row.version,
    active: Boolean(row.active),
    ...(typeof row.effectiveFrom === 'string' && row.effectiveFrom ? { effectiveFrom: row.effectiveFrom } : {}),
    ...(Array.isArray(row.seriesAddons)
      ? {
          seriesAddons: row.seriesAddons
            .filter((a: any) => plain(a) && typeof a.id === 'string')
            .map((a: any) => ({ id: a.id, ...(typeof a.name === 'string' ? { name: a.name } : {}) })),
        }
      : {}),
    ...(Array.isArray(row.finishAddons)
      ? {
          finishAddons: row.finishAddons
            .filter((a: any) => plain(a) && typeof a.id === 'string')
            .map((a: any) => ({
              id: a.id,
              ...(typeof a.name === 'string' ? { name: a.name } : {}),
              ...(a.requiresBackingMaterialPrice ? { requiresBackingMaterialPrice: true } : {}),
            })),
        }
      : {}),
    costCatalogRedacted: true,
  };
}

function redactFabricCostMaterialRow(row: any) {
  if (!plain(row)) return undefined;
  return {
    id: row.id,
    ...(typeof row.name === 'string' && row.name ? { name: row.name } : {}),
    ...(typeof row.fiberKey === 'string' && row.fiberKey ? { fiberKey: row.fiberKey } : {}),
    ...(typeof row.spec === 'string' && row.spec ? { spec: row.spec } : {}),
    ...(typeof row.isSpecialFiber === 'boolean' ? { isSpecialFiber: row.isSpecialFiber } : {}),
    costCatalogRedacted: true,
  };
}

function redactFabricCostSnapshotRow(row: any, canSeeSupplierQuote: boolean) {
  if (!plain(row)) return undefined;
  const rawInput = plain(row.input) ? row.input : undefined;
  const maskedInput = rawInput
    ? (() => {
        const {
          backingMaterialPrice: _b,
          finishAddonBackingPrices: _fb,
          compositions,
          customSpecialAddons,
          supplierQuoteCny,
          ...rest
        } = rawInput;
        return {
          ...rest,
          ...(canSeeSupplierQuote && supplierQuoteCny !== undefined ? { supplierQuoteCny } : {}),
          ...(Array.isArray(compositions)
            ? { compositions: compositions.map((c: any) => (plain(c) ? (({ overridePricePerKg: _o, ...cr }) => cr)(c) : c)) }
            : {}),
          ...(Array.isArray(customSpecialAddons)
            ? { customSpecialAddons: customSpecialAddons.map((a: any) => (plain(a) ? { name: a.name } : a)) }
            : {}),
        };
      })()
    : undefined;
  const { supplierId: _sid, standardName: _sn, note: _note, ...meta } = row;
  return {
    ...meta,
    ...(maskedInput !== undefined ? { input: maskedInput } : {}),
    ...(row.result !== undefined
      ? { result: maskFabricCostCalcResult(row.result, { includeQuoteComparison: canSeeSupplierQuote }) }
      : {}),
  };
}

function projectFabricCostAuditChangeValue(path: string[], value: any, actor: TokenPayload): any {
  if (value === undefined) return undefined;
  if (path[0] !== 'k:platform' || !path[1]?.startsWith('k:')) return value;
  const collection = path[1].slice(2);
  if (!FABRIC_COST_AUDIT_COLLECTIONS.has(collection)) return value;
  const canSeeSupplierQuote = hasScope(actor, 'suppliers:read');
  const keySegments = path.slice(2).filter(p => p.startsWith('k:')).map(p => p.slice(2));
  if (keySegments.length === 0) {
    const projectRow = collection === 'fabricCostStandards'
      ? redactFabricCostStandardRow
      : collection === 'fabricCostMaterials'
        ? redactFabricCostMaterialRow
        : (r: any) => redactFabricCostSnapshotRow(r, canSeeSupplierQuote);
    return Array.isArray(value) ? value.map(projectRow).filter((x: any) => x !== undefined) : projectRow(value);
  }
  const topField = keySegments[0];
  if (collection === 'fabricCostStandards') {
    if (!FABRIC_COST_STD_SAFE_FIELDS.has(topField)) return undefined;
    if (topField === 'seriesAddons' && keySegments.length > 1) {
      return ['id', 'name'].includes(keySegments[1]) ? value : undefined;
    }
    if (topField === 'finishAddons' && keySegments.length > 1) {
      return ['id', 'name', 'requiresBackingMaterialPrice'].includes(keySegments[1]) ? value : undefined;
    }
    if (topField === 'seriesAddons') {
      if (Array.isArray(value)) return value.filter((a: any) => plain(a) && typeof a.id === 'string').map((a: any) => ({ id: a.id, ...(typeof a.name === 'string' ? { name: a.name } : {}) }));
      if (plain(value)) return { ...(typeof value.id === 'string' ? { id: value.id } : {}), ...(typeof value.name === 'string' ? { name: value.name } : {}) };
      return undefined;
    }
    if (topField === 'finishAddons') {
      if (Array.isArray(value)) return value.filter((a: any) => plain(a) && typeof a.id === 'string').map((a: any) => ({ id: a.id, ...(typeof a.name === 'string' ? { name: a.name } : {}), ...(a.requiresBackingMaterialPrice ? { requiresBackingMaterialPrice: true } : {}) }));
      if (plain(value)) return { ...(typeof value.id === 'string' ? { id: value.id } : {}), ...(typeof value.name === 'string' ? { name: value.name } : {}), ...(value.requiresBackingMaterialPrice ? { requiresBackingMaterialPrice: true } : {}) };
      return undefined;
    }
    return value;
  }
  if (collection === 'fabricCostMaterials') {
    return FABRIC_COST_MAT_SAFE_FIELDS.has(topField) ? value : undefined;
  }
  // fabricCostSnapshots
  if (keySegments.some(k => FABRIC_COST_SNAP_HIDDEN_FIELDS.has(k))) return undefined;
  if (!canSeeSupplierQuote && keySegments.includes('supplierQuoteCny')) return undefined;
  if (topField === 'result') {
    if (keySegments.length === 1) return maskFabricCostCalcResult(value, { includeQuoteComparison: canSeeSupplierQuote });
    if (keySegments[1] === 'reviewReasons') {
      if (Array.isArray(value)) return value.map((r: unknown) => (typeof r === 'string' ? sanitizeFabricReviewReason(r) : r));
      return typeof value === 'string' ? sanitizeFabricReviewReason(value) : value;
    }
    const allowedResultFields = new Set(['standardId', 'standardVersion', 'finalExFactoryPriceCny', 'needsManualReview', 'reviewReasons', ...(canSeeSupplierQuote ? ['quoteComparison'] : [])]);
    return allowedResultFields.has(keySegments[1]) ? value : undefined;
  }
  if (topField === 'input' && keySegments.length === 1) {
    return plain(value) ? redactFabricCostSnapshotRow({ input: value }, canSeeSupplierQuote)?.input : undefined;
  }
  if (topField === 'input' && keySegments[1] === 'compositions') {
    if (keySegments.length > 2) return keySegments[2] === 'overridePricePerKg' ? undefined : value;
    if (Array.isArray(value)) return value.map((c: any) => (plain(c) ? (({ overridePricePerKg: _o, ...cr }) => cr)(c) : undefined)).filter((c: any) => c !== undefined);
    if (plain(value)) return (({ overridePricePerKg: _o, ...cr }) => cr)(value);
    return undefined;
  }
  if (topField === 'input' && keySegments[1] === 'customSpecialAddons') {
    if (keySegments.length > 2) return keySegments[2] === 'name' ? value : undefined;
    if (Array.isArray(value)) return value.map((a: any) => (plain(a) ? { ...(typeof a.name === 'string' ? { name: a.name } : {}) } : undefined)).filter((a: any) => a !== undefined);
    if (plain(value)) return { ...(typeof value.name === 'string' ? { name: value.name } : {}) };
    return undefined;
  }
  return value;
}

const QUOTE_PROFIT_AUDIT_KEYS = new Set([
  'targetPercent', 'marginPercent', 'profitMargin', 'markupPercent',
  'marginFloor', 'minMarginPercent', 'strategyBasis', 'pricingTrialId', 'pricingTrialRefs',
]);
const QUOTE_PROFIT_DETAIL_LABEL_RE = /(?:毛利|利润|加成|加价|底价|底线|核算依据|定价试算|margin|profit|markup)/i;

function stripQuotationProfitAuditNode(value: any, parentKey?: string): any {
  if (typeof value === 'string') return maskQuotationProfitText(value);
  if (Array.isArray(value)) {
    if (parentKey === 'details') {
      return value
        .filter((d: any) => !(plain(d) && typeof d.label === 'string' && QUOTE_PROFIT_DETAIL_LABEL_RE.test(d.label)))
        .map((d: any) => stripQuotationProfitAuditNode(d));
    }
    return value.map((item: any) => stripQuotationProfitAuditNode(item));
  }
  if (!plain(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (QUOTE_PROFIT_AUDIT_KEYS.has(k)) continue;
    out[k] = stripQuotationProfitAuditNode(v, k);
  }
  return out;
}

function projectQuotationProfitAuditChangeValue(path: string[], value: any): any {
  if (value === undefined) return undefined;
  if (path[0] !== 'k:market' || path[1] !== 'k:quotations') return value;
  const keySegments = path.slice(2).filter(p => p.startsWith('k:')).map(p => p.slice(2));
  if (keySegments.some(k => QUOTE_PROFIT_AUDIT_KEYS.has(k))) return undefined;
  const topField = keySegments[0];
  if ((topField === 'approval' || topField === 'approvalHistory') && keySegments[1] === 'details') {
    if (Array.isArray(value)) {
      return value
        .filter((d: any) => !(plain(d) && typeof d.label === 'string' && QUOTE_PROFIT_DETAIL_LABEL_RE.test(d.label)))
        .map((d: any) => stripQuotationProfitAuditNode(d));
    }
    if (plain(value) && typeof value.label === 'string' && QUOTE_PROFIT_DETAIL_LABEL_RE.test(value.label)) return undefined;
    return stripQuotationProfitAuditNode(value);
  }
  if (
    keySegments.length === 0
    || topField === 'costingSnapshots'
    || topField === 'lines'
    || topField === 'approval'
    || topField === 'approvalHistory'
    || topField === 'feedback'
  ) {
    return stripQuotationProfitAuditNode(value, keySegments.at(-1));
  }
  return value;
}

const BOM_COST_AUDIT_FIELDS = new Set(['labor', 'overhead', 'total', 'unitCost']);
function projectBomAuditChangeValue(path: string[], value: any): any {
  if (value === undefined) return undefined;
  if (path[0] !== 'k:platform' || path[1] !== 'k:boms') return value;
  const keySegments = path.slice(2).filter(p => p.startsWith('k:')).map(p => p.slice(2));
  if (keySegments.some(k => BOM_COST_AUDIT_FIELDS.has(k))) return undefined;
  if (keySegments.length === 0) {
    return Array.isArray(value)
      ? value.map((b: any) => projectBomRecord(b))
      : projectBomRecord(value);
  }
  if (keySegments[0] === 'lines') {
    if (Array.isArray(value)) return value.map((l: any) => (plain(l) ? { ...l, unitCost: 0 } : l));
    if (plain(value)) return { ...value, unitCost: 0 };
  }
  return value;
}

/** Project historical deltas with today's authority AND today's live-record visibility. Never return raw internal JSON. */
export function projectAgentAudit(a: AgentCommandAudit, input: { actor:TokenPayload; current:MistState; visible:MistState; project:(s:MistState)=>MistState; permission:(c:any)=>string|readonly string[]|null; unrestricted:boolean; offset:number; limit:number; includeCommand:boolean }): AgentAuditDetail {
  const {actor,current}=input,visible=auditReadView(input.visible),project=(s:MistState)=>auditReadView(input.project(s));
  const isAgent = isAgentPrincipalLike(actor);
  const hideFabricCost = !canReadFabricCost(actor);
  const hideBomCost = !canReadBomCost(actor);
  const hideQuoteProfit = !hasScope(actor, 'sensitive:profit' as any);
  const hasSnapshotChanges=a.changes.some(c=>c.operation!=='reorder' && !SYSTEM.has(c.path[0]?.slice(2)));
  const before=structuredClone(current),after=hasSnapshotChanges?structuredClone(current):before;
  if(hasSnapshotChanges){
    for(const c of a.changes)if(c.operation!=='reorder' && !SYSTEM.has(c.path[0]?.slice(2))){define(before,c.path,own(c,'before'),c.before,c.beforeIndex);define(after,c.path,own(c,'after'),c.after,c.afterIndex);}
  }
  const currentIds=new Set<string>(),currentLocations=new Map<string,string>();
  ids(current,currentIds,undefined,currentLocations);
  const known=new Set(currentIds);
  if(hasSnapshotChanges){ids(before,known);ids(after,known);}
  const old=project(before),next=hasSnapshotChanges?project(after):old, allowed:AgentAuditVisibleChange[]=[];
  let restricted=false, system=false;
  const needHumanSupplierBankMask = !isAgent && !canReadSupplierBank(actor);
  const hoistedCompBankHints = (isAgent || needHumanSupplierBankMask) ? collectCompanyBankMaskHints(current) : null;
  const hoistedSupBankHints = (isAgent || needHumanSupplierBankMask) ? collectSupplierBankMaskHints(current) : null;
  const hoistedAgentBankAccountNos = isAgent
    ? [...new Set([...(hoistedCompBankHints?.accountNos ?? []), ...(hoistedSupBankHints?.accountNos ?? [])])]
    : [];
  const hoistedAgentBankSwifts = isAgent
    ? [...new Set([...(hoistedCompBankHints?.swifts ?? []), ...(hoistedSupBankHints?.swifts ?? [])])]
    : [];
  const hoistedHumanSupBankHints = needHumanSupplierBankMask && hoistedSupBankHints
    ? filterSupplierBankHintsForHuman(hoistedSupBankHints, hoistedCompBankHints)
    : null;
  const hiddenPartiesForAudit = (!hasScope(actor, 'relations:read') || !hasScope(actor, 'suppliers:read'))
    ? collectHiddenPartyNamesForActor(current, actor)
    : null;
  const hiddenPartyTokensForAudit = hiddenPartiesForAudit
    ? [...hiddenPartiesForAudit.customerNames, ...hiddenPartiesForAudit.supplierNames]
    : [];
  const maskAuditStringLeaf = (raw: string, fieldKey?: string): string => {
    let out = raw;
    if (hiddenPartyTokensForAudit.length) out = replaceKnownPartyNames(out, hiddenPartyTokensForAudit);
    if (isAgent) {
      if (hoistedAgentBankAccountNos.length || hoistedAgentBankSwifts.length) {
        out = maskSupplierBankTextWithHints(out, hoistedAgentBankAccountNos, hoistedAgentBankSwifts);
      }
      out = maskSupplierBankSummary(out);
      const masked = maskAgentBankValue(out, fieldKey);
      return typeof masked === 'string' ? masked : out;
    }
    if (needHumanSupplierBankMask) {
      out = maskLabeledBankAccounts(
        maskExplicitSwiftLabels(
          maskKnownBankHintsOnly(out, hoistedHumanSupBankHints?.accountNos ?? [], hoistedHumanSupBankHints?.swifts ?? []),
          hoistedCompBankHints?.swifts ?? [],
        ),
        hoistedCompBankHints?.accountNos ?? [],
      );
    }
    return out;
  };
  const maskAuditText = (raw: string): string => maskAuditStringLeaf(raw);
  const maskAuditDeltaValue = (val: unknown, depth = 0, fieldKey?: string): unknown => {
    if (depth > 12) return '[RedactedObject]';
    const rootVal = depth === 0 && isAgent ? maskAgentBankValue(val, fieldKey) : val;
    if (typeof rootVal === 'string') return maskAuditStringLeaf(rootVal, fieldKey);
    if (Array.isArray(rootVal)) return rootVal.map(item => maskAuditDeltaValue(item, depth + 1, fieldKey));
    if (plain(rootVal)) {
      return Object.fromEntries(Object.entries(rootVal as Record<string, unknown>).map(([k, v]) => [k, maskAuditDeltaValue(v, depth + 1, k)]));
    }
    return rootVal;
  };
  for(const c of a.changes){
    if(SYSTEM.has(c.path[0]?.slice(2))){system=true;continue;}
    if(!knownPermission(c.path,actor)||currentlyHidden(c.path,current,visible)){restricted=true;continue;}
    const anchor=c.path.findIndex(p=>p.startsWith('i:'));
    if(anchor>=0 && read(current,c.path.slice(0,anchor+1))===undefined && !hasScope(actor,'audit:read')){restricted=true;continue;}
    const lastKey=c.path.at(-1)!.slice(2);
    const fieldLabel=Object.prototype.hasOwnProperty.call(FIELDS,lastKey)?FIELDS[lastKey]:undefined;
    const record:AgentAuditVisibleChange={path:c.path,label:fieldLabel??MIST_READ_SECTIONS.find(s=>s.paths.some(p=>p[0]===c.path[0]?.slice(2)))?.label??'其他信息',operation:c.operation};
    let hasValue=false;
    for(const side of ['before','after'] as const)if(own(c,side)){
      const snapshot=side==='before'?old:next;
      let projected=read(snapshot,c.path);
      if(c.operation==='reorder'){
        const rows=Array.isArray(projected)?projected:[];const kept=(c[side] as string[]).filter(id=>rows.some(r=>r.id===id));
        projected=kept.length?kept:undefined;
      } else projected=visibleHistoricalValue(isAgent ? maskAgentBankValue(c[side], lastKey) : c[side], projected);
      if(projected!==undefined&&hideFabricCost){
        projected=projectFabricCostAuditChangeValue(c.path,projected,actor);
      }
      if(projected!==undefined&&hideBomCost){
        projected=projectBomAuditChangeValue(c.path,projected);
      }
      if(projected!==undefined&&hideQuoteProfit){
        projected=projectQuotationProfitAuditChangeValue(c.path,projected);
      }
      if(projected!==undefined&&(isAgent||needHumanSupplierBankMask||hiddenPartyTokensForAudit.length>0)){
        projected=maskAuditDeltaValue(projected,0,lastKey);
      }
      if(projected===undefined){record[side+'Restricted' as 'beforeRestricted']=true;restricted=true;}
      else {record[side]=redactAgentAuditValue(projected);hasValue=true;if(!same(c[side],projected)){record[side+'Restricted' as 'beforeRestricted']=true;restricted=true;}}
    }
    if(hasValue)allowed.push(record);else restricted=true;
  }
  const unwrapped=unwrapAuditCommand(a.command),body=unwrapped.command,fullReader=input.unrestricted&&hasScope(actor,'audit:read')&&MIST_READ_SECTIONS.every(s=>s.permissions.every(p=>hasScope(actor,p)));
  const currentVisibleIds=new Set<string>(),names=new Map<string,string>(),visibleLocations=new Map<string,string>();
  ids(visible,currentVisibleIds,names,visibleLocations);
  const seen=new Set(currentVisibleIds),historicNames=hasScope(actor,'audit:read')?new Map<string,string>():undefined;
  ids(old,seen,historicNames);if(hasSnapshotChanges)ids(next,seen,historicNames);
  const hiddenIds=new Set([...currentLocations].filter(([key])=>!visibleLocations.has(key)).map(([,id])=>id));
  const canReadInput=unwrapped.ok&&readableCommand(body,actor,input.permission);
  const selfAgentControl=(a.command.type==='agent.proposal.reject'||a.command.type==='agent.task.cancel')&&(a.actor.id===actor.userId||fullReader);
  const payloadAllowed=!restricted&&(a.actor.id===actor.userId||fullReader)&&canReadInput&&(selfAgentControl||referencesVisible(body.payload,known,seen,hiddenIds));
  const primaryKind=PRIMARY_TYPES.find(([prefix])=>body.type.startsWith(prefix))?.[1],primaryDefinition=AGENT_OBJECT_TYPES.find(t=>t.type===primaryKind);
  const contexts:any[]=[];
  if(primaryDefinition){
    const prefix=primaryDefinition.path.map(k=>'k:'+k),subject=body.payload.id??body.payload.orderId??body.payload.quotationId;
    const subjectIds=new Set<string>(typeof subject==='string'?[subject]:[]);
    for(const change of allowed)if(prefix.every((p,i)=>change.path[i]===p)&&change.path[prefix.length]?.startsWith('i:'))subjectIds.add(change.path[prefix.length].slice(2));
    for(const id of subjectIds){
      const recordPath=[...prefix,'i:'+id],live=read(current,recordPath),shown=read(visible,recordPath);
      // A historical owner/association must never restore a live record hidden today.
      // Missing records require audit authority, just as historical delta values do.
      if(live!==undefined&&shown===undefined||live===undefined&&!hasScope(actor,'audit:read'))continue;
      for(const snapshot of [visible,old,next]){const record=read(snapshot,recordPath);if(record!==undefined)contexts.push(record);}
    }
  }
  let projectedPayload:Record<string,unknown>|undefined=payloadAllowed?a.command.payload:undefined;
  if(!projectedPayload&&canReadInput){
    let proven=evidencedInput(body.payload,contexts);
    if(body.type==='settings.update'&&hasScope(actor,'settings:system:read')){
      const settingsContexts=[visible.settings,old.settings,next.settings].filter(Boolean);
      const profileContexts=settingsContexts.map(s=>s?.companyProfile).filter(Boolean);
      const safeSettings:Record<string,unknown>={...(evidencedInput(body.payload,settingsContexts)||{})};
      if(plain(body.payload.companyProfile)){
        const candidateProfile = isAgent ? maskAgentBankValue(body.payload.companyProfile) : body.payload.companyProfile;
        const provenProfile = plain(candidateProfile) ? evidencedInput(candidateProfile as Record<string,unknown>,profileContexts) : undefined;
        if(provenProfile)safeSettings.companyProfile=provenProfile;
      }
      if(typeof body.payload.bankChangeReason==='string'){
        safeSettings.bankChangeReason=maskAuditText(body.payload.bankChangeReason);
      }
      if(Object.keys(safeSettings).length)proven={...(proven||{}),...safeSettings};
    }
    if(proven&&referencesVisible(proven,known,seen,hiddenIds))projectedPayload=a.command.type==='agent.proposal.create'?{command:{type:body.type,payload:proven}}:proven;
  }
  // 统一对原始输入与 agent.proposal.create 包装提议（含 summary）递归执行全部敏感权限掩码（计税依据、采购单价、内部加成率、报价成本、产品成本/来源价、面料核价、银行账户与共享邮箱）。
  if(projectedPayload){
    projectedPayload=maskSensitiveCommandInput(actor,a.command.type,projectedPayload,{state:current});
    // Agent/MCP 读取审计记录统一执行银行账号末 4 位与 SWIFT 掩码，与 agentRead.ts 一致。
    if(isAgent){
      const masked=maskAgentBankValue(projectedPayload);
      projectedPayload=plain(masked)?(masked as Record<string,unknown>):{};
    }
  }
  const commandRestricted=!projectedPayload||!same(projectedPayload,a.command.payload),commandAvailable=projectedPayload!==undefined;
  const selected=allowed.slice(input.offset,input.offset+input.limit),end=input.offset+selected.length;
  if(historicNames){for(const [id,name] of historicNames)if((!currentIds.has(id)||currentVisibleIds.has(id))&&!names.has(id))names.set(id,name);}
  const needed=new Set<string>();const collect=(v:any)=>{if(typeof v==='string'&&names.get(v)&&!hiddenIds.has(v))needed.add(v);else if(Array.isArray(v))v.forEach(collect);else if(plain(v))Object.values(v).forEach(collect);};selected.forEach(c=>{collect(c.before);collect(c.after);c.path.filter(p=>p.startsWith('i:')).forEach(p=>collect(p.slice(2)));});
  if(input.includeCommand&&projectedPayload)collect(projectedPayload);
  const references=Object.fromEntries([...needed].map(id=>[id,maskAuditText(names.get(id)!)]));
  const targets:AgentAuditDetail['targets']=[],targetKeys=new Set<string>(),targetRecords:any[]=[];
  const target=(type:string,id:unknown)=>{
    if(typeof id!=='string')return;const definition=AGENT_OBJECT_TYPES.find(t=>t.type===type);if(!definition||!hasScope(actor,definition.scope)||(definition.extraScopes?.some(s=>!hasScope(actor,s))??false))return;
    // Partial ledger aliases support delta comparison, not navigation into a full-record view.
    const rows=read(input.visible,definition.path.map(k=>'k:'+k));const record=Array.isArray(rows)?rows.find(r=>r.id===id):undefined;if(!record)return;
    const linkId=definition.linkId?definition.linkId(record):record.id,key=definition.view+':'+(definition.section??'')+':'+linkId;if(typeof linkId!=='string'||targetKeys.has(key))return;
    targetKeys.add(key);const rawLabel=(['supplier','customer','contact'].includes(type)?[record.name,record.code,record.title]:[record.code,record.name,record.title,record.subject,record.style]).find(v=>typeof v==='string'&&v.trim())??definition.label;
    const label=maskAuditText(rawLabel);
    targets.push({label:label.slice(0,120),view:definition.view,id:linkId,...(definition.section?{section:definition.section}:{})});targetRecords.push(record);
  };
  for(const change of allowed)for(const definition of AGENT_OBJECT_TYPES){const prefix=definition.path.map(k=>'k:'+k);if(prefix.every((p,i)=>change.path[i]===p)&&change.path[prefix.length]?.startsWith('i:'))target(definition.type,change.path[prefix.length].slice(2));}
  if(primaryKind)target(primaryKind,body.payload.id??body.payload.orderId??body.payload.quotationId);
  const referenceTypes:Record<string,string>={orderId:'order',purchaseId:'purchase',invoiceId:'invoice',customerId:'customer',supplierId:'supplier',settlementId:'payable_settlement'};
  // An otherwise public supplier/customer must not reveal its hidden association in a restricted
  // original command. Secondary links are taken from visible records, or from authorized input.
  for(const record of [...targetRecords])for(const [key,type] of Object.entries(referenceTypes))target(type,record[key]);
  if(payloadAllowed)for(const [key,type] of Object.entries(referenceTypes))if(!hiddenIds.has(String(body.payload[key])))target(type,body.payload[key]);
  const accessKey=createHash('sha256').update(JSON.stringify({allowed,projectedPayload,restricted,targets})).digest('hex');
  return {...auditEntry(a),command:{type:a.command.type,...(input.includeCommand&&projectedPayload?{payload:redactAgentAuditValue(projectedPayload)}:{})},commandRestricted,commandAvailable,changes:selected,detailsRestricted:restricted,systemChangesOmitted:system,offset:input.offset,totalChanges:allowed.length,nextOffset:end<allowed.length?end:null,references,accessKey,targets};
}
