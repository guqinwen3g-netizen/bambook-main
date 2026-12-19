/**
 * sup19: money owed back by the supplier on a goods return (deduction plus supplier-borne return freight), not yet carried by a
 * pending or confirmed settlement of the purchase. Cancelled or returned settlements release them again, like QC chargebacks.
 */
import { MistCommandError, mistMoneyMinor } from './mistWorkspacePure';
import type { MistState } from './mistWorkspace';

export type ReturnCharge = { id: string; receiptId: string; description: string; amount: number };
function returnChargeMinor(value: number | undefined, label: string): bigint {
  if (value === undefined) return BigInt(0);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new MistCommandError('VALIDATION', `${label}须为非负有效金额`);
  }
  return BigInt(mistMoneyMinor(value));
}
export function openReturnCharges(root: MistState, purchaseId: string): ReturnCharge[] {
  const carried = new Set((root.payables?.settlements || []).filter(s => s.purchaseId === purchaseId && (s.state === 'pending' || s.state === 'confirmed')).flatMap(s => s.disputes.map(d => d.returnId).filter(Boolean)));
  const out: ReturnCharge[] = [];
  for (const receipt of root.fulfillment?.receipts || []) {
    if (receipt.purchaseId !== purchaseId || receipt.reversed) continue;
    for (const r of receipt.returns || []) {
      if (r.reversed || carried.has(r.id)) continue;
      const deductionMinor = returnChargeMinor(r.deduction, '退货扣款');
      const freightMinor = r.freightBy === 'supplier' ? returnChargeMinor(r.freight, '供应商承担退货运费') : BigInt(0);
      const totalMinor = deductionMinor + freightMinor;
      if (totalMinor <= BigInt(0)) continue;
      if (totalMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new MistCommandError('VALIDATION', '退货扣款与运费合计超出支持范围');
      }
      const amount = Number(totalMinor) / 100;
      const parts = [deductionMinor > BigInt(0) ? `扣款 ${r.deduction}` : '', freightMinor > BigInt(0) ? `运费 ${r.freight}` : ''].filter(Boolean).join(' + ');
      out.push({ id: r.id, receiptId: receipt.id, amount, description: `退货${r.returnNo ? ' ' + r.returnNo : ''} ${r.quantity}：${parts}` });
    }
  }
  return out;
}
