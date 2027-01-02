/** Evidence projections, not accounting recognition or a new profit formula. */
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { isRecognizedMistInvoice, purchaseLineAmount } from '../../../../../server/src/shared/mistWorkspacePure';
import { safeBusinessDate } from '../../runtime/businessClock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { uiText } from '../../../../../services/interfaceLanguage';
import {financeCurrencyTotals} from '../FinanceWorkspace';
export type CostEvidenceKind='reference'|'commitment'|'receivable'|'pricing'|'unassigned';
export type CostEvidence={id:string;sourceId:string;orderId:string;kind:CostEvidenceKind;code:string;description:string;searchDescription?:string;descriptionMasked?:boolean;currency:string;amount:number;costMasked?:boolean;unit:string;state:string;view:string;section?:string;reason:string};
const PURE_REVERSAL_REF_RE = /^冲回\s+[A-Z0-9-]+$/i;
const safePurchaseLineAmount = (qty: number, price: number): number => {
  try { return purchaseLineAmount(qty, price); } catch { return Number.NaN; }
};
export type CostEvidenceVisibility = boolean | {
  canReadSuppliers?: boolean;
  canReadCustomers?: boolean;
  canReadBomCost?: boolean;
  canReadPricingCost?: boolean;
  canReadProfit?: boolean;
  claimsHidden?: boolean;
  payablesHidden?: boolean;
  pricingHidden?: boolean;
  procurementHidden?: boolean;
  paymentsHidden?: boolean;
  invoicesHidden?: boolean;
};
export function costEvidenceRows(state:MistState|null,visibility:CostEvidenceVisibility=true):CostEvidence[]{
 if(!state)return [];
 const canReadSuppliers=typeof visibility==='boolean'?visibility:(visibility?.canReadSuppliers??true);
 const canReadCustomers=typeof visibility==='boolean'?true:(visibility?.canReadCustomers??true);
 const canReadBomCost=typeof visibility==='boolean'?true:(visibility?.canReadBomCost??true);
 const canReadPricingCost=typeof visibility==='boolean'?true:(visibility?.canReadPricingCost??true);
 const canReadProfit=typeof visibility==='boolean'?true:(visibility?.canReadProfit??true);
 const claimsHidden=typeof visibility==='boolean'?false:(visibility?.claimsHidden??false);
 const payablesHidden=typeof visibility==='boolean'?false:(visibility?.payablesHidden??false);
 const pricingHidden=typeof visibility==='boolean'?false:(visibility?.pricingHidden??false);
 const procurementHidden=typeof visibility==='boolean'?false:(visibility?.procurementHidden??false);
 const paymentsHidden=typeof visibility==='boolean'?false:(visibility?.paymentsHidden??false);
 const invoicesHidden=typeof visibility==='boolean'?false:(visibility?.invoicesHidden??false);
 const canShowUnassignedPayee=canReadSuppliers&&canReadCustomers&&!claimsHidden&&!payablesHidden;
 const hiddenNames = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms);
 const maskFreeText = (raw: string | undefined, extra?: string[]) => {
   const s = raw || '';
   if (!s) return '';
   const tokens = extra?.length ? [...new Set([...hiddenNames, ...extra.filter(t => t.trim().length >= 2)])].sort((a, b) => b.length - a.length) : hiddenNames;
   return tokens.length ? replaceHiddenCounterpartyNames(s, tokens, uiText('已隐藏')) : s;
 };
 const cleanSearchText = (raw: string | undefined, extra?: string[]) => {
   const s = raw || '';
   if (!s) return '';
   const tokens = extra?.length ? [...new Set([...hiddenNames, ...extra.filter(t => t.trim().length >= 2)])].sort((a, b) => b.length - a.length) : hiddenNames;
   return tokens.length ? replaceHiddenCounterpartyNames(s, tokens, '') : s;
 };
 const linkedPayablePaymentIds=new Set<string>(),linkedPayableCodes=new Set<string>();
 for(const p of state.payables?.payments||[]){if(p.paymentId)linkedPayablePaymentIds.add(p.paymentId);if(p.code)linkedPayableCodes.add(p.code);}
 for(const m of state.payables?.prepaymentMoves||[]){if(m.paymentId)linkedPayablePaymentIds.add(m.paymentId);}
 for(const r of state.payments||[]){const hit=/^冲回 (\S+)/.exec(r.ref||'');if(hit&&linkedPayableCodes.has(hit[1]))linkedPayablePaymentIds.add(r.id);}
 let expanded=true;
 while(expanded){expanded=false;for(const r of state.payments||[]){if(r.reversalOf&&linkedPayablePaymentIds.has(r.reversalOf)&&!linkedPayablePaymentIds.has(r.id)){linkedPayablePaymentIds.add(r.id);expanded=true;}}}
 return [
  ...state.platform.boms.map(r=>{const masked=Boolean(r.costMasked||!canReadBomCost);const desc=maskFreeText(r.description);const descMasked=desc!==(r.description||'');return {id:'reference:'+r.id,sourceId:r.id,orderId:r.orderId,kind:'reference' as const,code:r.code,description:desc,searchDescription:cleanSearchText(r.description),...(descMasked?{descriptionMasked:true}:{}),currency:r.currency,amount:masked?0:r.total,...(masked?{costMasked:true}:{}),unit:'参考单位成本（单位见依据）',state:r.state==='Confirmed'?'已确认参考':r.state==='Archived'?'已归档参考':'参考草稿',view:'bom',section:'reference',reason:'仅单位参考；不乘订单数量，不作为实际耗用。历史协议未冻结成品计价单位及准确订单行。'};}),
  ...(procurementHidden?[]:state.fulfillment.purchases.filter(r=>r.state==='approved').map(r=>{const masked=Boolean((r as {priceMasked?:boolean}).priceMasked);const amt=masked?0:safePurchaseLineAmount(r.quantity,r.price);const rawDesc=r.description||'';const desc=rawDesc?maskFreeText(rawDesc):(canReadSuppliers?r.supplier:(r.supplier?uiText('已隐藏'):''));const searchDescription=rawDesc?cleanSearchText(rawDesc):(canReadSuppliers?(r.supplier||''):'');const descMasked=rawDesc?(desc!==rawDesc):(!canReadSuppliers&&Boolean(r.supplier));return {id:'commitment:'+r.id,sourceId:r.id,orderId:r.orderId,kind:'commitment' as const,code:r.code,description:desc,searchDescription,...(descMasked?{descriptionMasked:true}:{}),currency:r.currency,amount:amt,...(masked?{costMasked:true}:{}),unit:'合同总额',state:masked?'价格已隐藏':Number.isFinite(amt)?'已批准承诺':'金额待核对',view:'procurement',reason:'批准合同不是已发生或已付款成本；耗用、余料、结算及费用归属尚待核对。'};})),
  ...(invoicesHidden?[]:state.invoices.filter(isRecognizedMistInvoice).map(r=>{const descMasked=!canReadCustomers&&Boolean(r.customer);return {id:'receivable:'+r.id,sourceId:r.id,orderId:r.orderId,kind:'receivable' as const,code:r.code,description:canReadCustomers?r.customer:(r.customer?uiText('已隐藏'):''),searchDescription:canReadCustomers?(r.customer||''):'',...(descMasked?{descriptionMasked:true}:{}),currency:r.currency,amount:r.amount,unit:'原币票面',state:r.open>0?'未结应收':'已结应收',view:'invoices',reason:'票面及核销是应收事实，不等同经营收入确认；未将收款当利润。'};})),
  ...(pricingHidden?[]:state.platform.pricing.map(r=>{const orderCode=r.orderId?state.orders.find(o=>o.id===r.orderId)?.code:undefined;const quoteCode=r.quotationId?state.market.quotations.find(q=>q.id===r.quotationId)?.code:undefined;const readable=orderCode?`${orderCode} 定价试算`:quoteCode?`${quoteCode} 定价试算`:`定价试算 · ${safeBusinessDate(r.createdAt)||r.id.slice(0,8)}`;const masked=Boolean(r.costMasked||r.profitMasked||!canReadPricingCost||!canReadProfit);const desc=masked?uiText('已隐藏'):maskFreeText(r.basis);const descMasked=masked||desc!==(r.basis||'');return{id:'pricing:'+r.id,sourceId:r.id,orderId:r.orderId,kind:'pricing' as const,code:readable,description:desc,searchDescription:masked?'':cleanSearchText(r.basis),...(descMasked?{descriptionMasked:true}:{}),currency:r.currency||'USD',amount:r.finalUnitPrice,unit:'试算单价（单位见依据）',state:'定价试算',view:'pricing',section:'snapshots',reason:'不是已对客报价或实际利润；不改写订单。'};})),
  ...(paymentsHidden?[]:state.payments.filter(r=>!linkedPayablePaymentIds.has(r.id)).map(r=>{const rawRef=(r.ref||'').trim();const isPureReversal=PURE_REVERSAL_REF_RE.test(rawRef);const payeeText=canShowUnassignedPayee?r.payee:(r.payee?uiText('已隐藏'):'');const refText=canShowUnassignedPayee?r.ref:(!rawRef?'':isPureReversal?rawRef:uiText('已隐藏'));const searchDescription=canShowUnassignedPayee?`${r.payee||''} ${r.ref||''}`.trim():(isPureReversal?rawRef:'');return {id:'unassigned:'+r.id,sourceId:r.id,orderId:'',kind:'unassigned' as const,code:r.code,description:`${payeeText} · ${refText}`,searchDescription,...(!canShowUnassignedPayee?{descriptionMasked:true}:{}),currency:r.currency,amount:r.amount,unit:'登记付款金额',state:'待归属核对',view:'payment-vouchers',section:'records',reason:'当前付款协议没有准确订单 / 应付 / 成本归属，不按收款方、附言或同名供应商猜配。'};})),
 ];
}
export function costOrderEvidence(state:MistState|null,visibility:CostEvidenceVisibility=true){
 const sources=costEvidenceRows(state,visibility);
 return (state?.orders||[]).map(order=>{const evidence=sources.filter(r=>r.orderId===order.id);const commitRows=evidence.filter(r=>r.kind==='commitment');const commitmentMasked=commitRows.some(r=>r.costMasked);return {...order,evidence,commitmentMasked,commitments:commitmentMasked?[]:financeCurrencyTotals(commitRows.filter(r=>Number.isFinite(r.amount)).map(r=>({currency:r.currency,amount:r.amount}))),referenceCount:evidence.filter(r=>r.kind==='reference'&&r.state==='已确认参考').length,receivableCount:evidence.filter(r=>r.kind==='receivable').length};});
}
