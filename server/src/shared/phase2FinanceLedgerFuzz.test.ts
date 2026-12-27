import { describe, it, expect } from 'vitest';
import {
  applyMistCommand,
  createMistState,
  mistBankAccountBalances,
  mistMoneyMinor,
  type MistContext,
  type MistState,
} from './mistWorkspace';
import {
  isRecognizedMistInvoice,
  mistAllocationReceiptMinor,
  mistInvoiceBankChargeMinor,
  mistInvoiceWriteoffMinor,
  platformCreditAppliedMinor,
  rebateReceiptUsedMinor,
} from './mistWorkspacePure';
import {
  billDeductedMinor,
  billOpenMinor,
  billPaidMinor,
  purchasePrepaymentAvailableMinor,
  settlementNetMinor,
} from './mistPayables';
import { assertClosedPeriodsUntouched } from './mistPeriodClose';
import { monthlyVouchers } from './mistVoucherExport';
import { stableJson } from './stableJson';
import { claimRecoveryReceiptUsedMinor } from './mistClaimRecoveryReceipts';

/** Deterministic PRNG (Mulberry32) so any counterexample is 100% reproducible from its seed. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function randMoney(rng: () => number, minCents: number, maxCents: number): number {
  const c = randInt(rng, minCents, Math.max(minCents, maxCents));
  return c / 100;
}

function makeCtx(now: string, seqRef: { n: number }, actor = '财务主管'): MistContext {
  return {
    id: () => `p2fin-${++seqRef.n}`,
    now,
    actorName: actor,
    actorId: actor === '财务主管' ? 'u-fin-mgr' : 'u-fin-staff',
    can: () => true,
    authority: {
      orderReviewerIds: { garment: ['u-boss'], fabric: ['u-boss'] },
      paymentTierReviewerIds: {
        pay_lt5: ['u-fin-mgr'],
        pay_gt5: ['u-boss'],
        pay_new_supplier: ['u-boss'],
      },
      settlementReviewerIds: ['u-fin-mgr', 'u-boss'],
    },
  } as unknown as MistContext;
}

function signedMinorBig(v: number): bigint {
  if (v === 0) return BigInt(0);
  return v < 0 ? -BigInt(mistMoneyMinor(-v)) : BigInt(mistMoneyMinor(v));
}

function assertAllFinanceInvariants(state: MistState, label: string) {
  // I2: Un-clamped BigInt Receivable Conservation
  for (const inv of state.invoices || []) {
    if (!isRecognizedMistInvoice(inv)) {
      expect(inv.open, `${label} unrecognized invoice ${inv.code} open`).toBe(0);
      continue;
    }
    const amt = BigInt(mistMoneyMinor(inv.amount));
    const alloc = (state.allocations || [])
      .filter(a => a.invoiceId === inv.id)
      .reduce((s, a) => s + BigInt(mistMoneyMinor(a.amount)), BigInt(0));
    const credit = BigInt(platformCreditAppliedMinor(state, inv.id));
    const bankCharge = BigInt(mistInvoiceBankChargeMinor(inv));
    const writeoff = BigInt(mistInvoiceWriteoffMinor(inv));
    const used = alloc + credit + bankCharge + writeoff;
    expect(used <= amt, `${label} invoice ${inv.code} over-settled: used=${used} > amt=${amt}`).toBe(true);
    const open = BigInt(mistMoneyMinor(inv.open));
    expect(open, `${label} invoice ${inv.code} open conservation`).toBe(amt - used);
  }

  // I3: Un-clamped BigInt Receipt Conservation
  for (const r of state.receipts || []) {
    const amt = BigInt(mistMoneyMinor(r.amount));
    const alloc = (state.allocations || [])
      .filter(a => a.receiptId === r.id)
      .reduce((s, a) => s + BigInt(mistAllocationReceiptMinor(a)), BigInt(0));
    const rebate = BigInt(rebateReceiptUsedMinor(state, r.id));
    const claimRec = BigInt(claimRecoveryReceiptUsedMinor(state, r.id));
    const used = alloc + rebate + claimRec;
    expect(used <= amt, `${label} receipt ${r.code} over-allocated: used=${used} > amt=${amt}`).toBe(true);
    const rem = BigInt(mistMoneyMinor(r.remaining));
    expect(rem, `${label} receipt ${r.code} remaining conservation`).toBe(amt - used);
  }

  // I4: Exact Bank Account Balance Conservation
  const balances = mistBankAccountBalances(state);
  for (const acc of state.bankAccounts || []) {
    let expected = signedMinorBig(acc.openingBalance);
    for (const r of state.receipts || []) {
      if (r.accountId === acc.id) expected += BigInt(mistMoneyMinor(r.amount));
    }
    for (const p of state.payments || []) {
      if (p.accountId === acc.id) expected -= signedMinorBig(p.amount);
    }
    for (const fx of state.fxRecords || []) {
      if (fx.reversed || fx.kind !== 'settlement') continue;
      if (fx.fromAccountId === acc.id) expected -= BigInt(mistMoneyMinor(fx.amount));
      if (fx.toAccountId === acc.id) expected += BigInt(mistMoneyMinor(fx.localAmount));
    }
    const reported = balances.accounts.find(x => x.account.id === acc.id);
    expect(reported, `${label} bank account ${acc.code} balance present`).toBeDefined();
    expect(signedMinorBig(reported!.balance), `${label} bank account ${acc.code} exact balance`).toBe(expected);
    if (acc.closed) {
      expect(expected, `${label} closed account ${acc.code} must have zero balance`).toBe(BigInt(0));
    }
  }

  // I5: Exact FX Lock Conservation
  for (const lock of (state.fxRecords || []).filter(r => r.kind === 'lock' && !r.reversed)) {
    const lockAmt = BigInt(mistMoneyMinor(lock.amount));
    const settled = (state.fxRecords || [])
      .filter(r => r.kind === 'settlement' && !r.reversed && r.lockId === lock.id)
      .reduce((s, r) => s + BigInt(mistMoneyMinor(r.amount)), BigInt(0));
    expect(settled <= lockAmt, `${label} FX lock ${lock.code} over-settled: ${settled} > ${lockAmt}`).toBe(true);
  }

  // I6: Exact Supplier Payables Conservation
  const pay = state.payables;
  if (pay) {
    const reversedPayIds = new Set((pay.reversals || []).filter(r => r.kind === 'payment').map(r => r.targetId));
    const reversedAllocIds = new Set((pay.reversals || []).filter(r => r.kind === 'allocation').map(r => r.targetId));
    for (const b of pay.bills || []) {
      if (b.state !== 'open') continue;
      const amt = BigInt(mistMoneyMinor(b.amount));
      const paid = BigInt(billPaidMinor(state, b.id));
      const deducted = BigInt(billDeductedMinor(state, b.id));
      const open = BigInt(billOpenMinor(state, b));
      expect(open >= BigInt(0), `${label} bill ${b.code} open >= 0`).toBe(true);
      expect(paid + deducted <= amt, `${label} bill ${b.code} paid+deducted <= amount`).toBe(true);
      expect(paid + deducted + open <= amt, `${label} bill ${b.code} paid+deducted+open <= amount`).toBe(true);
    }
    for (const sp of pay.payments || []) {
      if (reversedPayIds.has(sp.id)) continue;
      const amt = BigInt(mistMoneyMinor(sp.amount));
      const allocated = (pay.allocations || [])
        .filter(a => a.supplierPaymentId === sp.id && !reversedAllocIds.has(a.id))
        .reduce((s, a) => s + BigInt(mistMoneyMinor(a.amount)), BigInt(0));
      expect(allocated <= amt, `${label} supplierPayment ${sp.code} over-allocated: ${allocated} > ${amt}`).toBe(true);
    }
    for (const po of state.fulfillment?.purchases || []) {
      expect(purchasePrepaymentAvailableMinor(state, po.id), `${label} PO ${po.code} prepay >= 0`).toBeGreaterThanOrEqual(0);
    }
    for (const st of pay.settlements || []) {
      if (st.state === 'confirmed') {
        expect(settlementNetMinor(st), `${label} settlement ${st.code} net >= 0`).toBeGreaterThanOrEqual(0);
      }
    }
  }

  // I7: Exact Order Expense Share Conservation
  for (const exp of state.orderCosts?.expenses || []) {
    if (exp.voided) continue;
    const total = BigInt(mistMoneyMinor(exp.amount));
    const sumShares = exp.shares.reduce((s, sh) => s + BigInt(mistMoneyMinor(sh.amount)), BigInt(0));
    expect(sumShares, `${label} expense ${exp.code} share conservation`).toBe(total);
  }
}

function assertMonthlyVouchersBalanced(state: MistState, months: string[], label: string) {
  for (const m of months) {
    const lines = monthlyVouchers(state, m);
    const byNo = new Map<string, typeof lines>();
    for (const line of lines) {
      const group = byNo.get(line.no) || [];
      group.push(line);
      byNo.set(line.no, group);
    }
    for (const [no, group] of byNo) {
      const anyPriced = group.some(l => l.debit !== null || l.credit !== null);
      if (!anyPriced) continue;
      let debitMinor = BigInt(0);
      let creditMinor = BigInt(0);
      for (const l of group) {
        expect(
          (l.debit !== null) !== (l.credit !== null),
          `${label} ${m} ${no} line ${l.account} must have exactly one side priced`,
        ).toBe(true);
        if (l.debit !== null) debitMinor += signedMinorBig(l.debit);
        if (l.credit !== null) creditMinor += signedMinorBig(l.credit);
      }
      expect(
        debitMinor,
        `${label} ${m} voucher ${no} (${group[0]?.summary}) unbalanced: dr=${debitMinor} cr=${creditMinor}`,
      ).toBe(creditMinor);
    }
  }
}

describe('Phase 2 Track A: 账务、跨币种核销、外汇、应付、费用与双分录状态机模糊压测', () => {
  it('6 组确定性随机种子 × 200 步全金融状态机演化：零分差守恒、原子回滚、双分录 100% 借贷平衡', () => {
    const seeds = [20261227, 1337001, 424242, 999983, 7777771, 31415926];
    let totalAccepted = 0;
    let totalRejected = 0;

    for (const seed of seeds) {
      const rng = mulberry32(seed);
      const seq = { n: 0 };
      let now = '2026-10-20T04:00:00.000Z';
      let state = createMistState(makeCtx(now, seq), 'demo');

      // Seed baseline FX period rates for 2026-09 & 2026-10 so monthlyVouchers & revaluations price all currencies
      const initCmds: Array<{ type: string; payload: Record<string, unknown> }> = [
        { type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'USD', rate: '7.1250', source: '央行9月末中间价' } },
        { type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'EUR', rate: '7.8820', source: '央行9月末中间价' } },
        { type: 'fxrate.period.save', payload: { month: '2026-09', currency: 'JPY', rate: '0.0485', source: '央行9月末中间价' } },
        { type: 'fxrate.period.save', payload: { month: '2026-10', currency: 'USD', rate: '7.2345', source: '央行10月末中间价' } },
        { type: 'fxrate.period.save', payload: { month: '2026-10', currency: 'EUR', rate: '7.7615', source: '央行10月末中间价' } },
        { type: 'fxrate.period.save', payload: { month: '2026-10', currency: 'JPY', rate: '0.0472', source: '央行10月末中间价' } },
        { type: 'finance.account.save', payload: { name: '美元基本户', bankName: '中国银行', accountNo: `USD${seed}`, currency: 'USD', openingDate: '2026-09-01', openingBalance: 50000 } },
        { type: 'finance.account.save', payload: { name: '人民币基本户', bankName: '中国银行', accountNo: `CNY${seed}`, currency: 'CNY', openingDate: '2026-09-01', openingBalance: 300000 } },
        { type: 'finance.account.save', payload: { name: '欧元专户', bankName: '招商银行', accountNo: `EUR${seed}`, currency: 'EUR', openingDate: '2026-09-01', openingBalance: 20000 } },
      ];
      for (const cmd of initCmds) {
        try {
          state = applyMistCommand(state, cmd as any, makeCtx(now, seq)).state;
        } catch {
          // Ignore if demo already had an identical rate/account
        }
      }

      // Confirm any pending demo invoices so reconciliation has rich targets
      for (const inv of state.invoices.filter(i => i.financeStatus === 'pending' && !i.voidedAt)) {
        try {
          state = applyMistCommand(state, { type: 'finance.receivable.confirm', payload: { invoiceId: inv.id, note: '初始化确认' } }, makeCtx(now, seq)).state;
        } catch {
          // ignore
        }
      }

      assertAllFinanceInvariants(state, `seed=${seed} init`);
      const validOrders = state.orders.filter(o => o.governance?.status === 'approved' || !o.governance);
      const po1 = state.fulfillment.purchases.find(p => p.state === 'approved');
      const usdAcc = () => (state.bankAccounts || []).find(a => a.currency === 'USD' && !a.closed);
      const cnyAcc = () => (state.bankAccounts || []).find(a => a.currency === 'CNY' && !a.closed);
      const eurAcc = () => (state.bankAccounts || []).find(a => a.currency === 'EUR' && !a.closed);

      const execStep = (step: number, cmd: { type: string; payload: Record<string, unknown> }, stepNow = now) => {
        const beforeSnap = stableJson(state);
        const beforeClone = structuredClone(state);
        try {
          const res = applyMistCommand(state, cmd as any, makeCtx(stepNow, seq));
          assertClosedPeriodsUntouched(beforeClone, res.state);
          state = res.state;
          totalAccepted++;
          assertAllFinanceInvariants(state, `seed=${seed} step=${step} ${cmd.type}`);
          return true;
        } catch (err: any) {
          // Only MistCommandError is an expected domain rejection; unexpected TypeError/RangeError must fail the test!
          expect(err?.name, `seed=${seed} step=${step} ${cmd.type} threw unexpected ${err?.stack || err}`).toBe('MistCommandError');
          // Atomic rollback invariant: state must be 100% untouched on rejection
          expect(stableJson(state), `seed=${seed} step=${step} ${cmd.type} mutated state on error`).toBe(beforeSnap);
          totalRejected++;
          return false;
        }
      };

      const currencies = ['USD', 'EUR', 'CNY', 'JPY'] as const;
      const fxRates = ['0.138889', '0.923456', '1.084321', '7.251234', '7.899999', '154.881234', '0.006451'];
      let billCounter = 0;

      for (let step = 0; step < 200; step++) {
        const action = randInt(rng, 0, 17);
        const dayStr = `2026-10-${String(randInt(rng, 1, 20)).padStart(2, '0')}`;

        if (action === 0 || action === 1) {
          // Import multi-currency receipt (both matching invoice customer and third-party payer)
          const inv = state.invoices.length ? pick(rng, state.invoices) : undefined;
          const currency = inv && rng() < 0.7 ? inv.currency : pick(rng, currencies);
          const acc = currency === 'USD' ? usdAcc() : currency === 'CNY' ? cnyAcc() : currency === 'EUR' ? eurAcc() : undefined;
          const amount = rng() < 0.15 ? randMoney(rng, 1, 50) : randMoney(rng, 100, 1500000);
          execStep(step, {
            type: 'finance.importReceipts',
            payload: {
              ...(acc ? { accountId: acc.id } : {}),
              receipts: [{
                date: dayStr,
                payer: inv && rng() < 0.7 ? inv.customer : `ThirdParty-${seed}-${step}`,
                amount,
                currency,
                ref: `REF-${seed}-${step}`,
              }],
            },
          });
        } else if (action === 2 || action === 3 || action === 4) {
          // Reconcile single or cross-currency (including adversarial over-allocation & extreme FX)
          const openInvs = state.invoices.filter(i => isRecognizedMistInvoice(i) && i.open > 0);
          const openRecs = state.receipts.filter(r => r.remaining > 0);
          if (!openInvs.length || !openRecs.length) continue;
          const inv = pick(rng, openInvs);
          const rec = pick(rng, openRecs);
          const cross = inv.currency !== rec.currency;
          const maxInvCents = mistMoneyMinor(inv.open);
          // 80% valid partial/full, 20% adversarial slight over-allocation to test rejection atomicity
          const wantCents = rng() < 0.2
            ? maxInvCents + randInt(rng, 1, 500)
            : randInt(rng, 1, Math.max(1, maxInvCents));
          execStep(step, {
            type: 'finance.reconcile',
            payload: {
              receiptId: rec.id,
              invoiceId: inv.id,
              ...(rng() < 0.85 ? { amount: wantCents / 100 } : {}),
              ...(cross ? { rate: pick(rng, fxRates), rateBasis: '银行水单实测汇率' } : {}),
              payerBasis: '客户集团代付说明',
            },
          });
        } else if (action === 5) {
          // Batch multi-invoice reconcile in one command
          const openInvs = state.invoices.filter(i => isRecognizedMistInvoice(i) && i.open > 0);
          const openRecs = state.receipts.filter(r => r.remaining > 0);
          if (openInvs.length < 2 || !openRecs.length) continue;
          const rec = pick(rng, openRecs);
          const sameCur = openInvs.filter(i => i.currency === rec.currency).slice(0, 3);
          if (!sameCur.length) continue;
          const each = Math.max(1, Math.floor(mistMoneyMinor(rec.remaining) / (sameCur.length + 1)));
          execStep(step, {
            type: 'finance.reconcile',
            payload: {
              receiptId: rec.id,
              payerBasis: '集团合并回款',
              lines: sameCur.map(i => ({
                invoiceId: i.id,
                amount: Math.min(each, mistMoneyMinor(i.open)) / 100,
              })),
            },
          });
        } else if (action === 6) {
          // Bank charge on recognized invoice with allocation
          const candidates = state.invoices.filter(i =>
            isRecognizedMistInvoice(i)
            && i.open > 0
            && state.allocations.some(a => a.invoiceId === i.id),
          );
          if (!candidates.length) continue;
          const inv = pick(rng, candidates);
          const alloc = state.allocations.find(a => a.invoiceId === inv.id)!;
          execStep(step, {
            type: 'finance.receivable.bankCharge',
            payload: {
              invoiceId: inv.id,
              receiptId: alloc.receiptId,
              amount: randMoney(rng, 1, 6000),
              reason: '中转行手续费',
            },
          });
        } else if (action === 7) {
          // Reverse bank charge
          const withCharge = state.invoices.filter(i => (i.bankCharges || []).some(c => !c.reversed));
          if (!withCharge.length) continue;
          const inv = pick(rng, withCharge);
          const ch = (inv.bankCharges || []).find(c => !c.reversed)!;
          execStep(step, {
            type: 'finance.receivable.bankCharge.reverse',
            payload: { invoiceId: inv.id, chargeId: ch.id, reason: '核对冲回' },
          });
        } else if (action === 8) {
          // Receivable writeoff (difference / badDebt / correction)
          const openInvs = state.invoices.filter(i => isRecognizedMistInvoice(i) && i.open > 0);
          if (!openInvs.length) continue;
          const inv = pick(rng, openInvs);
          const kind = pick(rng, ['difference', 'badDebt', 'correction'] as const);
          const maxC = Math.min(mistMoneyMinor(inv.open), kind === 'difference' ? 6000 : 100000);
          execStep(step, {
            type: 'finance.receivable.writeoff',
            payload: {
              invoiceId: inv.id,
              kind,
              amount: randMoney(rng, 1, Math.max(1, maxC)),
              reason: '模糊测试核销依据',
            },
          });
        } else if (action === 9) {
          // Reverse writeoff or reverse allocation
          if (rng() < 0.5) {
            const withWo = state.invoices.filter(i => (i.writeoffs || []).some(w => !w.reversed));
            if (!withWo.length) continue;
            const inv = pick(rng, withWo);
            const wo = (inv.writeoffs || []).find(w => !w.reversed)!;
            execStep(step, {
              type: 'finance.receivable.writeoff.reverse',
              payload: { invoiceId: inv.id, writeoffId: wo.id, reason: '复核冲回核销' },
            });
          } else if (state.allocations.length) {
            const alloc = pick(rng, state.allocations);
            execStep(step, {
              type: 'finance.allocation.reverse',
              payload: { allocationId: alloc.id, reason: '核销冲回测试' },
            });
          }
        } else if (action === 10) {
          // Direct payment save / reverse
          if (rng() < 0.65) {
            const cur = pick(rng, ['CNY', 'USD', 'EUR'] as const);
            const acc = cur === 'USD' ? usdAcc() : cur === 'CNY' ? cnyAcc() : eurAcc();
            execStep(step, {
              type: 'finance.payment.save',
              payload: {
                date: dayStr,
                payee: `杂费收款方-${step}`,
                amount: randMoney(rng, 50, 50000),
                currency: cur,
                ref: `PAYREF-${seed}-${step}`,
                ...(acc ? { accountId: acc.id } : {}),
              },
            });
          } else {
            const revCandidates = state.payments.filter(p => p.origin === 'finance' && p.amount > 0 && !p.reversalOf);
            if (!revCandidates.length) continue;
            const pmt = pick(rng, revCandidates);
            execStep(step, {
              type: 'finance.payment.reverse',
              payload: { paymentId: pmt.id, reason: '误登冲回' },
            });
          }
        } else if (action === 11) {
          // FX Lock
          execStep(step, {
            type: 'finance.fx.lock',
            payload: {
              date: dayStr,
              bankName: '中国银行',
              currency: 'USD',
              localCurrency: 'CNY',
              amount: randMoney(rng, 10000, 300000),
              rate: '7.2100',
              settleBy: '2026-11-30',
              ref: `LCK-${seed}-${step}`,
            },
          });
        } else if (action === 12) {
          // FX Settlement (with or without lock & receipt links)
          const from = usdAcc();
          const to = cnyAcc();
          if (!from || !to) continue;
          const locks = (state.fxRecords || []).filter(r => r.kind === 'lock' && !r.reversed && r.date <= dayStr);
          const lock = locks.length && rng() < 0.5 ? pick(rng, locks) : undefined;
          const usdAmt = randMoney(rng, 5000, 100000);
          const localAmt = Math.round(usdAmt * 7.21 * 100) / 100;
          execStep(step, {
            type: 'finance.fx.settle',
            payload: {
              date: dayStr,
              fromAccountId: from.id,
              toAccountId: to.id,
              amount: usdAmt,
              localAmount: localAmt,
              ref: `FXS-${seed}-${step}`,
              ...(lock ? { lockId: lock.id, note: '按锁汇交割' } : { note: '即期结汇' }),
            },
          });
        } else if (action === 13) {
          // FX Reverse
          const activeFx = (state.fxRecords || []).filter(r => !r.reversed);
          if (!activeFx.length) continue;
          const fx = pick(rng, activeFx);
          execStep(step, {
            type: 'finance.fx.reverse',
            payload: { id: fx.id, reason: '结汇/锁汇冲回测试' },
          });
        } else if (action === 14 && po1) {
          // Supplier bill register / void / payment register / allocate / reverse
          const sub = randInt(rng, 0, 4);
          if (sub === 0) {
            const amt = randMoney(rng, 1000, 80000);
            const tax = Math.round((amt / 1.13) * 0.13 * 100) / 100;
            execStep(step, {
              type: 'payable.bill.register',
              payload: {
                supplierId: po1.supplierId,
                invoiceNo: `FZZ-${seed}-${++billCounter}`,
                invoiceDate: dayStr,
                currency: po1.currency,
                amount: amt,
                taxAmount: tax,
                taxRate: '13%',
                lines: [{ purchaseId: po1.id, amount: amt }],
                due: '2026-11-25',
                dueBasis: '验收后30天',
              },
            });
          } else if (sub === 1) {
            const openBills = (state.payables?.bills || []).filter(b => b.state === 'open');
            if (!openBills.length) continue;
            const b = pick(rng, openBills);
            execStep(step, {
              type: 'payable.bill.void',
              payload: { id: b.id, reason: '测试作废票据' },
            });
          } else if (sub === 2) {
            const openBills = (state.payables?.bills || []).filter(b => b.state === 'open' && billOpenMinor(state, b) > 0);
            const target = openBills.length ? pick(rng, openBills) : undefined;
            const amt = target ? randMoney(rng, 100, Math.max(100, billOpenMinor(state, target))) : randMoney(rng, 1000, 50000);
            const acc = cnyAcc();
            execStep(step, {
              type: 'payable.payment.register',
              payload: {
                supplierId: po1.supplierId,
                date: dayStr,
                currency: po1.currency,
                amount: amt,
                ref: `SPAY-${seed}-${step}`,
                ...(acc ? { accountId: acc.id } : {}),
                ...(target ? { allocations: [{ billId: target.id, amount: amt }] } : {}),
              },
            });
          } else if (sub === 3) {
            const revPay = new Set((state.payables?.reversals || []).filter(r => r.kind === 'payment').map(r => r.targetId));
            const activeSp = (state.payables?.payments || []).filter(p => !revPay.has(p.id));
            if (!activeSp.length) continue;
            const sp = pick(rng, activeSp);
            execStep(step, {
              type: 'payable.payment.reverse',
              payload: { id: sp.id, reason: '付款冲回测试' },
            });
          } else {
            const revAlloc = new Set((state.payables?.reversals || []).filter(r => r.kind === 'allocation').map(r => r.targetId));
            const activeAl = (state.payables?.allocations || []).filter(a => !revAlloc.has(a.id));
            if (!activeAl.length) continue;
            const al = pick(rng, activeAl);
            execStep(step, {
              type: 'payable.allocation.reverse',
              payload: { id: al.id, reason: '应付核销冲回' },
            });
          }
        } else if (action === 15 && validOrders.length) {
          // Order expenses with indivisible splits & voiding
          if (rng() < 0.75) {
            const chosen = validOrders.slice(0, Math.min(3, validOrders.length));
            const basis = pick(rng, ['equal', 'value', 'quantity', 'manual'] as const);
            const totalCents = pick(rng, [5, 100, 10000, 33333, 99997, 123456]);
            const manual = basis === 'manual'
              ? chosen.map((o, idx) => ({
                  orderId: o.id,
                  amount: (idx === chosen.length - 1
                    ? totalCents - Math.floor(totalCents / chosen.length) * (chosen.length - 1)
                    : Math.floor(totalCents / chosen.length)) / 100,
                }))
              : undefined;
            execStep(step, {
              type: 'cost.expense.register',
              payload: {
                category: pick(rng, ['freight', 'trucking', 'customs', 'insurance', 'bank'] as const),
                vendor: '测试货代',
                ref: `EXP-${seed}-${step}`,
                date: dayStr,
                currency: pick(rng, ['CNY', 'USD'] as const),
                amount: totalCents / 100,
                scope: 'orders',
                orderIds: chosen.map(o => o.id),
                basis,
                ...(manual ? { manual } : {}),
              },
            });
          } else {
            const liveExps = (state.orderCosts?.expenses || []).filter(e => !e.voided);
            if (!liveExps.length) continue;
            const exp = pick(rng, liveExps);
            execStep(step, {
              type: 'cost.expense.void',
              payload: { id: exp.id, reason: '费用作废测试' },
            });
          }
        } else if (action === 16) {
          // Account assign / close attempt (must reject if balance != 0)
          const acc = pick(rng, state.bankAccounts || []);
          if (!acc) continue;
          if (!acc.closed) {
            execStep(step, {
              type: 'finance.account.close',
              payload: { id: acc.id, date: dayStr, reason: '尝试销户验证余额归零守卫' },
            });
          } else {
            execStep(step, {
              type: 'finance.account.reopen',
              payload: { id: acc.id, reason: '恢复销户账户' },
            });
          }
        } else if (action === 17 && step === 140) {
          // Close 2026-09, attack closed month with backdated entries (MUST ALL FAIL), then reopen
          now = '2026-10-25T04:00:00.000Z';
          const closedOk = execStep(step, {
            type: 'finance.period.close',
            payload: { month: '2026-09', note: '九月月结' },
          });
          if (closedOk) {
            const backdatedAttacks: Array<{ type: string; payload: Record<string, unknown> }> = [
              {
                type: 'finance.importReceipts',
                payload: {
                  receipts: [{ date: '2026-09-18', payer: 'Attack', amount: 100, currency: 'USD', ref: `ATK-R-${seed}` }],
                },
              },
              {
                type: 'finance.payment.save',
                payload: { date: '2026-09-19', payee: 'AttackPayee', amount: 50, currency: 'CNY', ref: `ATK-P-${seed}` },
              },
              {
                type: 'cost.expense.register',
                payload: {
                  category: 'freight',
                  vendor: 'AttackVendor',
                  date: '2026-09-20',
                  currency: 'CNY',
                  amount: 100,
                  scope: 'orders',
                  orderIds: validOrders.slice(0, 1).map(o => o.id),
                  basis: 'equal',
                },
              },
              {
                type: 'fxrate.period.save',
                payload: { month: '2026-09', currency: 'GBP', rate: '9.1000', source: '倒填测试' },
              },
            ];
            for (const atk of backdatedAttacks) {
              const accepted = execStep(step, atk);
              expect(accepted, `seed=${seed} closed-period attack ${atk.type} MUST be rejected`).toBe(false);
            }
            // Reopen 2026-09 and verify state remains valid
            execStep(step, {
              type: 'finance.period.reopen',
              payload: { month: '2026-09', reason: '测试反结账解锁' },
            });
          }
        }

        // Check monthly double-entry balance every 50 steps
        if (step % 50 === 49) {
          assertMonthlyVouchersBalanced(state, ['2026-09', '2026-10'], `seed=${seed} step=${step}`);
        }
      }

      // Final end-of-seed full check including FX revaluation post + double-entry balance
      now = '2026-11-02T04:00:00.000Z';
      execStep(999, { type: 'fxrate.reval.post', payload: { month: '2026-10', note: '十月期末调汇' } }, now);
      assertAllFinanceInvariants(state, `seed=${seed} final`);
      assertMonthlyVouchersBalanced(state, ['2026-09', '2026-10', '2026-11'], `seed=${seed} final`);
    }

    // Ensure the fuzzer actually drove substantial accepted & rejected transitions (not a vacuous no-op!)
    expect(totalAccepted).toBeGreaterThan(250);
    expect(totalRejected).toBeGreaterThan(50);
  });

  it('Track A2: 预付→多批结算→扣款抵扣→票据挂钩→预付转抵/退款/冲回、资金归属与国内含税发票全税率穷举守恒', () => {
    const seq = { n: 0 };
    const now = '2026-10-18T04:00:00.000Z';
    const asActor = (actorName: string, actorId: string) => ({
      ...makeCtx(now, seq, actorName),
      actorName,
      actorId,
    });
    let state = createMistState(asActor('财务主管', 'u-fin-mgr'), 'demo');
    state.payables!.bills = [];
    // Add allowance attachment for dispute deduction
    state.files.push({ id: 'doc-allow', name: 'allowance.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k/allow', createdAt: now });

    const po1 = state.fulfillment.purchases[0]!; // approved material PO
    const po4 = state.fulfillment.purchases.find(p => p.id !== po1.id && p.supplierId === po1.supplierId && p.currency === po1.currency);
    if (po4) po4.state = 'approved';

    // 1. Prepayment plan -> submit -> decide -> register payment (30,000 CNY)
    const planRes = applyMistCommand(state, {
      type: 'payable.plan.register',
      payload: { purchaseId: po1.id, amount: 30000, trigger: '签约后预付', basis: '合同首款条款' },
    }, asActor('财务主管', 'u-fin-mgr'));
    state = planRes.state;

    const reqRes = applyMistCommand(state, {
      type: 'payable.request.submit',
      payload: { purpose: 'prepayment', planId: planRes.result.id, amount: 30000, reason: '签约首付' },
    }, asActor('业务王', 'u-sales'));
    state = reqRes.state;

    // 首笔付款为两级审批：第一级（≤5万档，财务主管签）+ 第二级（首笔加签，总经理签，强制双人分离）
    const dec1Res = applyMistCommand(state, {
      type: 'payable.request.decide',
      payload: { id: reqRes.result.id, decision: 'approved', note: '一级批准首付' },
    }, asActor('财务主管', 'u-fin-mgr'));
    state = dec1Res.state;

    const dec2Res = applyMistCommand(state, {
      type: 'payable.request.decide',
      payload: { id: reqRes.result.id, decision: 'approved', note: '二级加签批准首笔' },
    }, asActor('总经理', 'u-boss'));
    state = dec2Res.state;

    const payRes = applyMistCommand(state, {
      type: 'payable.payment.register',
      payload: { requestId: reqRes.result.id, date: '2026-10-18', amount: 30000, reference: 'BANK-PRE-001' },
    }, asActor('财务主管', 'u-fin-mgr'));
    state = payRes.state;
    expect(purchasePrepaymentAvailableMinor(state, po1.id)).toBe(3000000);

    // 2. Receive goods & run final settlement with partial prepayment deduction + dispute deduction -> refund & transfer remaining prepayment -> reverse both
    const recIds = state.fulfillment.receipts.filter(r => r.purchaseId === po1.id && r.accepted > 0).map(r => r.id);
    if (recIds.length) {
      const subSt = applyMistCommand(state, {
        type: 'payable.settlement.submit',
        payload: {
          purchaseId: po1.id,
          receiptIds: [recIds[0]!],
          final: true,
          disputes: [{ description: '色差折让', amount: 500 }],
        },
      }, asActor('业务王', 'u-sales'));
      state = subSt.state;
      const stObj = state.payables!.settlements!.find(x => x.id === subSt.result.id)!;
      const confSt = applyMistCommand(state, {
        type: 'payable.settlement.confirm',
        payload: {
          id: stObj.id,
          prepaymentApplied: 15000,
          adjustReason: '双方协商分批抵扣预付',
          deductionAmount: 500,
          deductionFileIds: ['doc-allow'],
          note: '确认最终结算',
          disputeDecisions: stObj.disputes.map(d => ({ disputeId: d.id, decision: 'adopted', reason: '供方确认折让' })),
        },
      }, asActor('财务主管', 'u-fin-mgr'));
      state = confSt.state;
      expect(purchasePrepaymentAvailableMinor(state, po1.id)).toBe(1500000);

      // Register held bill then link to confirmed settlement
      const heldBill = applyMistCommand(state, {
        type: 'payable.bill.register',
        payload: {
          supplierId: po1.supplierId,
          invoiceNo: 'VAT-LINK-01',
          invoiceDate: '2026-10-18',
          currency: po1.currency,
          amount: 20000,
          taxAmount: 2300.88,
          taxRate: '13%',
          lines: [{ purchaseId: po1.id, amount: 20000, awaitingSettlement: true }],
          due: '2026-11-18',
          dueBasis: '月结',
        },
      }, asActor('财务主管', 'u-fin-mgr'));
      state = heldBill.state;
      state = applyMistCommand(state, {
        type: 'payable.bill.link',
        payload: { id: heldBill.result.id, links: [{ purchaseId: po1.id, settlementId: stObj.id }] },
      }, asActor('财务主管', 'u-fin-mgr')).state;

      // Refund 5000 + transfer 6000 to po4 (if available) -> verify exact conservation -> reverse both
      const refundRes = applyMistCommand(state, {
        type: 'payable.prepayment.refund',
        payload: { purchaseId: po1.id, amount: 5000, date: '2026-10-18', reference: 'REFUND-01', reason: '余款退回' },
      }, asActor('财务主管', 'u-fin-mgr'));
      state = refundRes.state;
      expect(purchasePrepaymentAvailableMinor(state, po1.id)).toBe(1000000);

      let transferId: string | undefined;
      if (po4) {
        const trfRes = applyMistCommand(state, {
          type: 'payable.prepayment.transfer',
          payload: { purchaseId: po1.id, targetPurchaseId: po4.id, amount: 6000, reason: '余款转抵新合同' },
        }, asActor('财务主管', 'u-fin-mgr'));
        state = trfRes.state;
        transferId = String(trfRes.result.id);
        expect(purchasePrepaymentAvailableMinor(state, po1.id)).toBe(400000);
        expect(purchasePrepaymentAvailableMinor(state, po4.id)).toBe(600000);
      }

      // Reversing final settlement MUST be blocked while prepayment moves are active
      expect(() =>
        applyMistCommand(state, {
          type: 'payable.settlement.reverse',
          payload: { id: stObj.id, reason: '尝试越序冲回' },
        }, asActor('财务主管', 'u-fin-mgr')),
      ).toThrow();

      // Reverse moves -> exact prepayment balance restored
      if (transferId) {
        state = applyMistCommand(state, {
          type: 'payable.prepayment.reverse',
          payload: { id: transferId, reason: '撤回转抵' },
        }, asActor('财务主管', 'u-fin-mgr')).state;
      }
      state = applyMistCommand(state, {
        type: 'payable.prepayment.reverse',
        payload: { id: refundRes.result.id, reason: '撤回退款' },
      }, asActor('财务主管', 'u-fin-mgr')).state;
      expect(purchasePrepaymentAvailableMinor(state, po1.id)).toBe(1500000);
    }

    // 3. OrderFunding assign -> advance.apply -> funding.release conservation + Exhaustive Domestic VAT tax-split
    const domCus = state.customers[0]!;
    const domContract = {
      kind: 'external' as const,
      poNumber: 'PO-DOM-P2',
      confirmationFileIds: [],
      internalPurpose: '',
      receiver: '',
      paymentMethod: 'TT' as const,
      depositPercent: 30,
      paymentNote: '内销预付30%',
      incoterm: '',
      deliveryPlace: '上海仓',
    };
    const domOrder: any = {
      id: 'ord-dom-p2',
      code: 'SO-DOM-P2-001',
      type: 'garment',
      tradeScope: 'domestic',
      customerId: domCus.id,
      customer: domCus.name,
      season: 'AW26',
      lines: 1,
      qty: 2000,
      amount: 200000,
      currency: 'CNY',
      due: '2026-12-01',
      progress: 100,
      state: '待出运',
      tone: 'accent',
      owner: '业务王',
      ownerId: 'u-sales',
      img: 'coat',
      checklist: [],
      handoffAt: null,
      createdAt: now,
      updatedAt: now,
      governance: {
        status: 'approved',
        contract: domContract,
        approvedAt: now,
        approvedBy: '总经理',
        approvedSnapshot: {
          orderId: 'ord-dom-p2',
          code: 'SO-DOM-P2-001',
          type: 'garment',
          customerId: domCus.id,
          customer: domCus.name,
          season: 'AW26',
          currency: 'CNY',
          due: '2026-12-01',
          contract: domContract,
          lines: [{ id: 'line-dom-p2', name: '内销精纺大衣', style: 'DOM-1', img: 'coat', qty: 2000, unit: '件', price: 100 }],
        },
        rounds: [],
        effectiveVersion: 1,
      },
    };
    state.orders.push(domOrder);
    state.orderLines.push({ id: 'line-dom-p2', orderId: domOrder.id, name: '内销精纺大衣', style: 'DOM-1', img: 'coat', qty: 2000, unit: '件', price: 100, made: 2000, qc: 2000 } as any);

    state = applyMistCommand(state, {
      type: 'finance.importReceipts',
      payload: { receipts: [{ date: '2026-10-18', payer: domCus.name, amount: 5000, currency: 'CNY', ref: 'ADV-CNY-1' }] },
    }, asActor('财务主管', 'u-fin-mgr')).state;
    const advRec = state.receipts.find(r => r.ref === 'ADV-CNY-1')!;
    const assignRes = applyMistCommand(state, {
      type: 'funding.assign',
      payload: { receiptId: advRec.id, customerId: domCus.id, orderId: domOrder.id, amount: 3000, note: '内销预收归属' },
    }, asActor('财务主管', 'u-fin-mgr'));
    state = assignRes.state;

    // 4. Exhaustive Domestic VAT tax-split & double-entry check across all legal rates [13, 9, 6, 3, 0] and odd-cent amounts
    for (const [idx, vatRate] of ([13, 9, 6, 3, 0] as const).entries()) {
      const amount = [0.01, 1.03, 113.01, 9999.97, 123456.79][idx]!;
      const invRes = applyMistCommand(state, {
        type: 'finance.domesticInvoice.issue',
        payload: {
          orderId: domOrder.id,
          amount,
          vatRate,
          issuedAt: '2026-10-18',
          due: '2026-11-18',
          vatInvoiceNo: `DOM-VAT-${vatRate}-${idx}`,
          note: `内销${vatRate}%增值税测试`,
        },
      }, asActor('财务主管', 'u-fin-mgr'));
      state = invRes.state;
      state = applyMistCommand(state, {
        type: 'finance.receivable.confirm',
        payload: { invoiceId: invRes.result.invoiceId, note: '确认国内含税发票' },
      }, asActor('财务主管', 'u-fin-mgr')).state;
    }

    // Apply advance deposit automatically against the newly confirmed domestic VAT invoices
    state = applyMistCommand(state, {
      type: 'finance.advance.apply',
      payload: { assignmentId: assignRes.result.id },
    }, asActor('财务主管', 'u-fin-mgr')).state;

    // Release assignment after advance application (or verify remaining advance conservation)
    state = applyMistCommand(state, {
      type: 'funding.release',
      payload: { id: assignRes.result.id, note: '预收已冲抵释放台账' },
    }, asActor('财务主管', 'u-fin-mgr')).state;

    assertAllFinanceInvariants(state, 'Track A2 final');
    assertMonthlyVouchersBalanced(state, ['2026-10'], 'Track A2 domestic+payables+funding');
  });
});
