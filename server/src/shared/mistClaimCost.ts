import { addToMap } from './numericMap';
import { createDomesticInvoiceAdjustmentTracker, isDomesticVatInvoice } from './mistDomesticTrade';
import { MistCommandError, mistMoneyMinor } from './mistWorkspacePure';
import type { MistState } from './mistWorkspace';
import {platformCreditEffectiveAmount} from './mistPlatform';

export type ClaimCostLine={kind:'credit'|'recovery';key:string;label:string;currency:string;amount:number};
/** Response-only financial totals; no claim, supplier, receipt, attachment or approval identifiers. */
export type OrderClaimCostBasis={orderId:string;credits:Array<{currency:string;amount:number}>;recoveries:Array<{currency:string;amount:number}>};

type ClaimRecord = NonNullable<NonNullable<MistState['platform']>['claims']>[number];
type CreditRecord = NonNullable<NonNullable<MistState['platform']>['credits']>[number];
type InvoiceRecord = NonNullable<MistState['invoices']>[number];

function computeOrderClaimCostLines(
  claims: ReadonlyArray<ClaimRecord>,
  claimById: ReadonlyMap<string, ClaimRecord>,
  credits: ReadonlyArray<CreditRecord>,
  invoicesById: ReadonlyMap<string, InvoiceRecord>,
): ClaimCostLine[] {
  const rows: ClaimCostLine[] = [];
  const invoiceTrackers = new Map<string, ReturnType<typeof createDomesticInvoiceAdjustmentTracker>>();
  const trackerForInvoice = (invoice: InvoiceRecord) => {
    let tracker = invoiceTrackers.get(invoice.id);
    if (!tracker) {
      tracker = createDomesticInvoiceAdjustmentTracker(
        invoice,
        `国内增值税发票 ${invoice.code || ''} 缺少有效税率，无法计算售后不含税成本`,
      );
      // 先按同口径计入该发票已生效的开票更正红冲，保证红冲+贷项联合末笔轧差与月度凭证完全一致。
      for (const w of (invoice.writeoffs || []).filter(item => !item.reversed && item.kind === 'correction')) {
        tracker.next(mistMoneyMinor(w.amount));
      }
      invoiceTrackers.set(invoice.id, tracker);
    }
    return tracker;
  };
  for (const credit of credits) {
    const claim = claimById.get(credit.claimId);
    if (!claim) continue;
    const rawAmount = platformCreditEffectiveAmount(credit);
    if (!(rawAmount > 0)) continue;
    const sourceInvoiceId = credit.sourceInvoiceId || claim.invoiceId;
    const sourceInvoice = sourceInvoiceId ? invoicesById.get(sourceInvoiceId) : undefined;
    // 国内含税发票的销售收入已按不含税口径入账，对应售后贷项同步按发票累计剥离销项税并末笔轧差，避免毛利核算重复扣税或尾差漂移。
    let amount = rawAmount;
    if (isDomesticVatInvoice(sourceInvoice) && sourceInvoice) {
      amount = trackerForInvoice(sourceInvoice).next(mistMoneyMinor(rawAmount)).netMinor / 100;
    }
    if (amount > 0) rows.push({ kind: 'credit', key: 'claim-credit:' + credit.id, label: credit.code + ' 客户贷项', currency: credit.currency, amount });
  }
  // Cash corresponds to an existing bank receipt. Do not count promises, reversed
  // allocations, noncash fulfilment or supplier-bill deductions again as income.
  for (const claim of claims) {
    for (const recovery of claim.coordination?.recoveries ?? []) {
      for (const entry of recovery.settlements ?? []) {
        if (entry.kind === 'receipt' && !entry.reversed && entry.amount > 0) {
          rows.push({ kind: 'recovery', key: 'claim-cash:' + entry.id, label: claim.code + ' 工厂补偿到账', currency: entry.currency, amount: entry.amount });
        }
      }
    }
  }
  return rows;
}

export function orderClaimCostLines(root:MistState,orderId:string,basis?:ReadonlyArray<OrderClaimCostBasis>|null):ClaimCostLine[]{
  if(basis===null)throw new MistCommandError('PRECONDITION','售后核算依据未读取');
  if(basis!==undefined){
    const matches=basis.filter(item=>item.orderId===orderId),row=matches[0];
    if(matches.length!==1)throw new MistCommandError('PRECONDITION','售后核算依据不完整');
    return (['credits','recoveries'] as const).flatMap(group=>{
      if(!Array.isArray(row[group])||row[group].some(item=>!item||typeof item!=='object')||new Set(row[group].map(item=>item.currency)).size!==row[group].length)throw new MistCommandError('VALIDATION','售后核算币种汇总无效');
      return row[group].map(item=>{
        if(!/^[A-Z]{3}$/.test(item.currency)||!Number.isFinite(item.amount)||item.amount<=0)throw new MistCommandError('VALIDATION','售后核算金额或币种无效');
        return {kind:group==='credits'?'credit' as const:'recovery' as const,key:'claim-basis:'+group+':'+item.currency,label:group==='credits'?'客户贷项':'工厂补偿到账',currency:item.currency,amount:item.amount};
      });
    });
  }
  const claims=(root.platform?.claims??[]).filter(claim=>claim.orderId===orderId&&claim.state!=='Cancelled');
  const claimById=new Map(claims.map(claim=>[claim.id,claim]));
  const invoicesById=new Map((root.invoices??[]).map(invoice=>[invoice.id,invoice]));
  return computeOrderClaimCostLines(claims,claimById,root.platform?.credits??[],invoicesById);
}

export function financialClaimCostBasis(root:MistState,orderIds:ReadonlySet<string>):OrderClaimCostBasis[]{
  if(!orderIds.size)return [];
  const claimsByOrder=new Map<string,ClaimRecord[]>();
  const activeClaimById=new Map<string,ClaimRecord>();
  for(const claim of root.platform?.claims??[]){
    if(claim.state==='Cancelled'||!orderIds.has(claim.orderId))continue;
    let bucket=claimsByOrder.get(claim.orderId);
    if(!bucket){bucket=[];claimsByOrder.set(claim.orderId,bucket);}
    bucket.push(claim);
    activeClaimById.set(claim.id,claim);
  }
  const creditsByOrder=new Map<string,CreditRecord[]>();
  for(const credit of root.platform?.credits??[]){
    const claim=activeClaimById.get(credit.claimId);
    if(!claim)continue;
    let bucket=creditsByOrder.get(claim.orderId);
    if(!bucket){bucket=[];creditsByOrder.set(claim.orderId,bucket);}
    bucket.push(credit);
  }
  const invoicesById=creditsByOrder.size>0?new Map((root.invoices??[]).map(invoice=>[invoice.id,invoice])):new Map<string,InvoiceRecord>();
  const emptyClaims:ClaimRecord[]=[],emptyCredits:CreditRecord[]=[];
  return [...orderIds].map(orderId=>{
    const claims=claimsByOrder.get(orderId)??emptyClaims;
    const credits=creditsByOrder.get(orderId)??emptyCredits;
    if(!claims.length)return {orderId,credits:[],recoveries:[]};
    const totals={credits:new Map<string,number>(),recoveries:new Map<string,number>()};
    for(const row of computeOrderClaimCostLines(claims,activeClaimById,credits,invoicesById)){const group=row.kind==='credit'?totals.credits:totals.recoveries;addToMap(group,row.currency,mistMoneyMinor(row.amount));}
    const amounts=(group:Map<string,number>)=>[...group].map(([currency,minor])=>({currency,amount:minor/100}));
    return {orderId,credits:amounts(totals.credits),recoveries:amounts(totals.recoveries)};
  });
}
