/**
 * 客户对账单（Statement of Account，2026-10-18）。外贸通行的“未结项对账单”（open-item statement）：
 * 截至对账日按币种列出该客户全部未结应收（票面、已到账核销、贷项抵扣、未收、到期日、逾期天数）、
 * 已到账但尚未核销的款项（按明确归属，未归属部分才按付款方同名确认），以及账龄分段与净欠款。
 * 不跨币种折算合计。服务端按冻结快照渲染 PDF 归档（SOA-YYYY-NNNN，按年连续），只追加不改写；不记录发送状态。
 * 收款账户优先取对应币种未销户的公司银行账户；无同币种在用台账账户时，仅在公司资料收款银行币种已确认匹配（或未建账户台账的单币种对账单）且未销户时回退到公司档案银行字段，绝不把未确认币种的抬头账户当作多币种账户。
 */
import { mistInvoiceCustomerId, mistPayerMatchesCustomer } from './mistOpeningBalance';
import { MistCommandError, isRecognizedMistInvoice, isRecord, mistAllocationReceiptMinor, mistMoneyMinor, platformCreditAppliedMinor } from './mistWorkspacePure';
import type { MistCompanyProfile, MistContext, MistState } from './mistWorkspace';
import { isCalendarDay, mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { allocationFacts, allocationDate } from './mistAllocationFacts';
import { creditDocumentFingerprint } from './mistCreditDocuments';
import { customerReceiptUnappliedMinor } from './mistOrderFunding';
import { rebateReceiptUsedMinor } from './mistExportRebate';
import { claimRecoveryReceiptUsedMinor } from './mistClaimRecoveryReceipts';
import { mistInvoiceDate } from './mistFxRates';

export const CUSTOMER_STATEMENT_TEMPLATE_VERSION = 2 as const;
export type StatementAgeBucket = 'not-due' | '1-30' | '31-60' | '61-90' | '90+' | 'unknown';
export const STATEMENT_AGE_BUCKETS: StatementAgeBucket[] = ['not-due', '1-30', '31-60', '61-90', '90+', 'unknown'];
export const STATEMENT_AGE_LABEL: Record<StatementAgeBucket, { zh: string; en: string }> = {
  'not-due': { zh: '未到期', en: 'Not due' }, '1-30': { zh: '逾期 1–30 天', en: '1–30 days' }, '31-60': { zh: '逾期 31–60 天', en: '31–60 days' },
  '61-90': { zh: '逾期 61–90 天', en: '61–90 days' }, '90+': { zh: '逾期 90 天以上', en: 'Over 90 days' }, unknown: { zh: '到期日未记录', en: 'No due date' },
};
export type StatementLine = { invoiceId: string; code: string; reference: string; issuedAt: string; due: string; amount: string; received: string; credited: string; /** Absent in immutable v1 archives. */ bankCharges?: string; writtenOff?: string; open: string; daysOverdue: number | null; bucket: StatementAgeBucket };
export type StatementUnapplied = { receiptId: string; code: string; date: string; reference: string; amount: string };
export type StatementRemit = { bankName: string; accountName: string; accountNo: string; swift: string };
export type StatementSection = { currency: string; lines: StatementLine[]; unapplied: StatementUnapplied[]; totalOpen: string; totalUnapplied: string; net: string; aging: Array<{ bucket: StatementAgeBucket; amount: string }>; remit: StatementRemit[] };
export type StatementContent = {
  customer: { id: string; name: string; code: string; city: string; country: string; terms: string };
  asOf: string; sections: StatementSection[];
  issuer: Pick<MistCompanyProfile, 'legalName' | 'englishName' | 'address' | 'englishAddress' | 'phone' | 'email'>;
};
export type StatementSnapshot = StatementContent & { statementNo: string; seq: number; templateVersion: number; generatedAt: string; generatedBy: string; generatedById: string };
export type CustomerStatementRecord = { id: string; customerId: string; statementNo: string; seq: number; asOf: string; totals: Array<{ currency: string; net: string }>; fileId: string; fileName: string; sha256: string; bytes: number; templateVersion: number; snapshotFingerprint: string; snapshot: StatementSnapshot; generatedAt: string; generatedBy: string; generatedById: string };
export type CustomerStatementFile = { id: string; name: string; mimeType: string; size: number; storageKey: string; createdAt: string; uploadedBy?: string };
/** 服务端渲染并写入私有存储后绑定到命令上下文；客户端 payload 不能提供。 */
export type CustomerStatementArtifact = { requestId: string; record: CustomerStatementRecord; file: CustomerStatementFile };
export type CustomerStatementCommand = { type: 'finance.statement.generate'; payload: { customerId: string } };
type Root = MistState & { customerStatements?: CustomerStatementRecord[] };

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const fail = (message: string, code = 'PRECONDITION'): never => { throw new MistCommandError(code, message); };
const minor = (n: number | string) => mistMoneyMinor(n);
const minorBig = (n: number | string) => BigInt(mistMoneyMinor(n));
const fmt = (cents: number) => (cents / 100).toFixed(2);
const fmtBig = (cents: bigint) => {
  const neg = cents < BigInt(0);
  const abs = neg ? -cents : cents;
  if (abs > MAX_SAFE_BIG) fail('对账单金额超出安全整数范围', 'DATA_INVALID');
  return `${neg ? '-' : ''}${(Number(abs) / 100).toFixed(2)}`;
};
const validDay = (v: string) => isCalendarDay(v);
const bizDay = (v?: string) => !v ? '' : isCalendarDay(v) ? v : platformBusinessDate(v);

export const readCustomerStatements = (root: Pick<Root, 'customerStatements'>) => root.customerStatements || [];
export const customerStatementsOf = (root: Pick<Root, 'customerStatements'>, customerId: string) => readCustomerStatements(root).filter(s => s.customerId === customerId).sort((a, b) => b.generatedAt.localeCompare(a.generatedAt) || b.seq - a.seq);
export const customerStatementFingerprint = (value: unknown) => creditDocumentFingerprint(value);
export const customerStatementFileName = (s: Pick<StatementSnapshot, 'statementNo' | 'customer'>) => `客户对账单-${s.statementNo}-${s.customer.code || s.customer.name}.pdf`.replace(/[\\/:*?"<>|]/g, '_');

export function statementAge(due: string, asOf: string): { days: number | null; bucket: StatementAgeBucket } {
  if (!validDay(due) || !validDay(asOf)) return { days: null, bucket: 'unknown' };
  const days = Math.max(0, Math.round((Date.parse(asOf + 'T00:00:00Z') - Date.parse(due + 'T00:00:00Z')) / 86400000));
  return { days, bucket: days === 0 ? 'not-due' : days <= 30 ? '1-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '90+' };
}
function invoiceOwner(root: MistState, inv: { devId?: string; orderId: string; customerId?: string }) { return mistInvoiceCustomerId(root, inv); }

function buildAsOfStatementContext(root: MistState, asOf: string) {
  const receiptDate = new Map(root.receipts.map(r => [r.id, r.date]));
  const allocReversedOn = new Map<string, string>();
  for (const rev of root.financeReversals || []) {
    if (rev.kind !== 'allocation') continue;
    const targetId = rev.targetId || rev.allocation?.id;
    if (targetId) allocReversedOn.set(targetId, bizDay(rev.at));
  }
  const allAllocFacts = allocationFacts(root);
  const effectiveAllocations = allAllocFacts.filter(a => {
    const aDay = allocationDate(a, receiptDate.get(a.receiptId) || '');
    if (aDay > asOf) return false;
    const revDay = allocReversedOn.get(a.id);
    return !revDay || revDay > asOf;
  });
  const effectiveEntry = (x: { at?: string; reversed?: { at: string } }) =>
    (!x.at || bizDay(x.at) <= asOf) && (!x.reversed || bizDay(x.reversed.at) > asOf);
  const liveActiveAllocIds = new Set((root.allocations || []).map(a => a.id));
  const hasFutureAllocDelta = (root.allocations || []).some(a => allocationDate(a, receiptDate.get(a.receiptId) || '') > asOf)
    || allAllocFacts.some(a => {
      if (liveActiveAllocIds.has(a.id)) return false;
      const aDay = allocationDate(a, receiptDate.get(a.receiptId) || '');
      const revDay = allocReversedOn.get(a.id);
      return aDay <= asOf && Boolean(revDay && revDay > asOf);
    });
  return { receiptDate, allocReversedOn, effectiveAllocations, effectiveEntry, hasFutureAllocDelta };
}

function invoiceAsOfBreakdown(
  root: MistState,
  i: MistState['invoices'][number],
  asOf: string,
  ctx: ReturnType<typeof buildAsOfStatementContext>,
) {
  const amountBig = minorBig(i.amount);
  const liveOpenBig = minorBig(i.open);
  const received = ctx.effectiveAllocations
    .filter(a => a.invoiceId === i.id && a.currency === i.currency)
    .reduce((n, a) => n + minorBig(a.amount), BigInt(0));
  const liveReceived = (root.allocations || [])
    .filter(a => a.invoiceId === i.id && a.currency === i.currency)
    .reduce((n, a) => n + minorBig(a.amount), BigInt(0));
  const credited = BigInt(platformCreditAppliedMinor(root, i.id, asOf));
  const liveCredited = BigInt(platformCreditAppliedMinor(root, i.id));
  const bankCharges = (i.bankCharges || []).filter(ctx.effectiveEntry).reduce((n, row) => n + minorBig(row.amount), BigInt(0));
  const liveBankCharges = (i.bankCharges || []).filter(row => !row.reversed).reduce((n, row) => n + minorBig(row.amount), BigInt(0));
  const writtenOff = (i.writeoffs || []).filter(ctx.effectiveEntry).reduce((n, row) => n + minorBig(row.amount), BigInt(0));
  const liveWrittenOff = (i.writeoffs || []).filter(row => !row.reversed).reduce((n, row) => n + minorBig(row.amount), BigInt(0));
  const delta = (liveReceived - received) + (liveCredited - credited) + (liveBankCharges - bankCharges) + (liveWrittenOff - writtenOff);
  let openBig = liveOpenBig + delta;
  if (openBig < BigInt(0)) openBig = BigInt(0);
  if (openBig > amountBig) openBig = amountBig;
  return { amountBig, received, credited, bankCharges, writtenOff, openBig };
}

const openStatementInvoices = (root: MistState, customerId: string, asOf: string, ctx = buildAsOfStatementContext(root, asOf)) =>
  root.invoices
    .filter(i => {
      if (!isRecognizedMistInvoice(i) || invoiceOwner(root, i) !== customerId) return false;
      const invDay = mistInvoiceDate(root, i);
      return !invDay || invDay <= asOf;
    })
    .map(invoice => ({ invoice, breakdown: invoiceAsOfBreakdown(root, invoice, asOf, ctx) }))
    .filter(row => row.breakdown.openBig > BigInt(0));

/** 截至对账日的对账单内容（不含编号、生成人与时间）。 */
export function customerStatementContent(root: MistState, customerId: string, asOf: string): StatementContent {
  const c = root.customers.find(row => row.id === customerId) || fail('客户不存在', 'NOT_FOUND');
  const issuer = root.settings.companyProfile;
  const ctx = buildAsOfStatementContext(root, asOf);
  const invoiceRows = openStatementInvoices(root, c.id, asOf, ctx);
  const asOfAssignments = root.orderFunding?.assignments
    ? root.orderFunding.assignments.flatMap(a => {
        if (a.history && a.history.length > 0) {
          let last: typeof a.history[number] | undefined;
          for (const h of a.history) {
            if (bizDay(h.at) <= asOf) last = h;
          }
          if (!last) return [];
          return [{ ...a, orderId: last.orderId, amount: last.amount, note: last.note, state: last.state }];
        }
        return !a.createdAt || bizDay(a.createdAt) <= asOf ? [a] : [];
      })
    : undefined;
  const asOfExportRebate = root.exportRebate
    ? {
        ...root.exportRebate,
        claims: (root.exportRebate.claims || []).map(cl => !cl.receipts?.length ? cl : {
          ...cl,
          receipts: cl.receipts
            .filter(row => (row.at ? bizDay(row.at) : row.date) <= asOf && (!row.reversed || bizDay(row.reversed.at) > asOf))
            .map(row => row.reversed && bizDay(row.reversed.at) > asOf ? { ...row, reversed: undefined } : row),
        }),
      }
    : undefined;
  const asOfPlatform = root.platform?.claims?.some(cl => cl.coordination?.recoveries?.some(rec => rec.settlements?.some(st => st.kind === 'receipt')))
    ? {
        ...root.platform,
        claims: root.platform.claims.map(cl => !cl.coordination?.recoveries?.length ? cl : {
          ...cl,
          coordination: {
            ...cl.coordination,
            recoveries: cl.coordination.recoveries.map(rec => !rec.settlements?.length ? rec : {
              ...rec,
              settlements: rec.settlements
                .filter(row => row.kind !== 'receipt' || ((row.at ? bizDay(row.at) : row.date) <= asOf && (!row.reversed || bizDay(row.reversed.at) > asOf)))
                .map(row => row.kind === 'receipt' && row.reversed && bizDay(row.reversed.at) > asOf ? { ...row, reversed: undefined } : row),
            }),
          },
        }),
      }
    : root.platform;
  const hasFutureRebateDelta = (root.exportRebate?.claims || []).some(cl =>
    (cl.receipts || []).some(row => {
      const recDay = row.at ? bizDay(row.at) : row.date;
      return recDay > asOf || Boolean(row.reversed && bizDay(row.reversed.at) > asOf);
    }),
  );
  const hasFutureRecoveryDelta = (root.platform?.claims || []).some(cl =>
    (cl.coordination?.recoveries || []).some(rec =>
      (rec.settlements || []).some(row => {
        if (row.kind !== 'receipt') return false;
        const recDay = row.at ? bizDay(row.at) : row.date;
        return recDay > asOf || Boolean(row.reversed && bizDay(row.reversed.at) > asOf);
      }),
    ),
  );
  const asOfRebateState = asOfExportRebate !== undefined ? { ...root, exportRebate: asOfExportRebate } : root;
  const asOfPlatformState = asOfPlatform !== root.platform ? { ...root, platform: asOfPlatform } : root;
  const needsReceiptRecompute = ctx.hasFutureAllocDelta || hasFutureRebateDelta || hasFutureRecoveryDelta;
  const receiptView: MistState = {
    ...root,
    ...(ctx.hasFutureAllocDelta ? { allocations: ctx.effectiveAllocations } : {}),
    ...(needsReceiptRecompute
      ? {
          receipts: root.receipts.map(r => {
            const liveAllocated = (root.allocations || [])
              .filter(a => a.receiptId === r.id)
              .reduce((n, a) => n + BigInt(mistAllocationReceiptMinor(a)), BigInt(0));
            const asOfAllocated = ctx.effectiveAllocations
              .filter(a => a.receiptId === r.id)
              .reduce((n, a) => n + BigInt(mistAllocationReceiptMinor(a)), BigInt(0));
            const liveRebate = BigInt(rebateReceiptUsedMinor(root, r.id));
            const asOfRebate = BigInt(rebateReceiptUsedMinor(asOfRebateState, r.id));
            const liveRecovery = BigInt(claimRecoveryReceiptUsedMinor(root, r.id));
            const asOfRecovery = BigInt(claimRecoveryReceiptUsedMinor(asOfPlatformState, r.id));
            const amountBig = minorBig(r.amount);
            let remBig = minorBig(r.remaining) + (liveAllocated - asOfAllocated) + (liveRebate - asOfRebate) + (liveRecovery - asOfRecovery);
            if (remBig < BigInt(0)) remBig = BigInt(0);
            if (remBig > amountBig) remBig = amountBig;
            return remBig === minorBig(r.remaining) ? r : { ...r, remaining: Number(remBig) / 100 };
          }),
        }
      : {}),
    ...(asOfAssignments !== undefined ? { orderFunding: { ...root.orderFunding!, assignments: asOfAssignments } } : {}),
    ...(asOfExportRebate !== undefined ? { exportRebate: asOfExportRebate } : {}),
    ...(asOfPlatform !== root.platform ? { platform: asOfPlatform } : {}),
  };
  const receipts = receiptView.receipts
    .filter(r => minor(r.remaining) > 0 && bizDay(r.date) <= asOf)
    .map(r => ({ ...r, statementAmount: customerReceiptUnappliedMinor(receiptView, r.id, c.id, mistPayerMatchesCustomer(receiptView, c.id, r.payer)) }))
    .filter(r => r.statementAmount > 0);
  const currencies = [...new Set([...invoiceRows.map(row => row.invoice.currency), ...receipts.map(r => r.currency)])].sort();
  const sections = currencies.map((currency): StatementSection => {
    const lines = invoiceRows
      .filter(row => row.invoice.currency === currency)
      .sort((a, b) => (a.invoice.due || '9999').localeCompare(b.invoice.due || '9999') || a.invoice.code.localeCompare(b.invoice.code))
      .map(({ invoice: i, breakdown }): StatementLine => {
        const age = statementAge(i.due, asOf);
        const reference = i.devId ? (root.devs.find(d => d.id === i.devId)?.code || '') : (i.order || root.orders.find(o => o.id === i.orderId)?.code || '');
        return {
          invoiceId: i.id,
          code: i.code,
          reference,
          issuedAt: mistInvoiceDate(root, i) || '',
          due: i.due || '',
          amount: fmtBig(breakdown.amountBig),
          received: fmtBig(breakdown.received),
          credited: fmtBig(breakdown.credited),
          bankCharges: fmtBig(breakdown.bankCharges),
          writtenOff: fmtBig(breakdown.writtenOff),
          open: fmtBig(breakdown.openBig),
          daysOverdue: age.days,
          bucket: age.bucket,
        };
      });
    const unapplied = receipts.filter(r => r.currency === currency).sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code)).map(r => ({ receiptId: r.id, code: r.code, date: r.date, reference: r.ref || '', amount: fmt(r.statementAmount) }));
    const totalOpen = lines.reduce((n, l) => n + minorBig(l.open), BigInt(0)), totalUnapplied = unapplied.reduce((n, u) => n + minorBig(u.amount), BigInt(0));
    const aging = STATEMENT_AGE_BUCKETS.map(bucket => ({ bucket, amount: fmtBig(lines.filter(l => l.bucket === bucket).reduce((n, l) => n + minorBig(l.open), BigInt(0))) })).filter(a => a.bucket !== 'unknown' || a.amount !== '0.00');
    const normCurrency = (v?: string) => (v || '').trim().toUpperCase();
    const normAccountNo = (v?: string) => (v || '').replace(/\s+/g, '');
    const targetCurrency = normCurrency(currency);
    const allAccounts = root.bankAccounts || [];
    const accounts = allAccounts.filter(a => normCurrency(a.currency) === targetCurrency && !a.closed).sort((a, b) => a.code.localeCompare(b.code));
    const matchesProfile = (a: { bankName: string; accountNo: string }) =>
      Boolean(issuer && a.bankName.trim() && a.bankName.trim() === (issuer.bankName || '').trim() && normAccountNo(a.accountNo) && normAccountNo(a.accountNo) === normAccountNo(issuer.bankAccount));
    let remit: StatementRemit[] = accounts.map(a => ({
      bankName: a.bankName,
      accountName: issuer?.englishName || issuer?.legalName || a.name,
      accountNo: a.accountNo,
      swift: matchesProfile(a) ? issuer?.swift || '' : '',
    }));
    if (!remit.length && issuer && (issuer.bankAccount?.trim() || issuer.bankName?.trim())) {
      const profileCurrency = normCurrency(issuer.defaultCurrency);
      const currencyConfirmed = profileCurrency
        ? profileCurrency === targetCurrency
        : allAccounts.length === 0 && currencies.length === 1;
      const closedInLedger = Boolean(
        issuer.bankAccount?.trim() &&
        allAccounts.some(a => a.closed && normCurrency(a.currency) === targetCurrency && normAccountNo(a.accountNo) === normAccountNo(issuer.bankAccount)),
      );
      if (currencyConfirmed && !closedInLedger) {
        remit = [{
          bankName: issuer.bankName?.trim() || '',
          accountName: issuer.englishName?.trim() || issuer.legalName?.trim() || '',
          accountNo: issuer.bankAccount?.trim() || '',
          swift: issuer.swift?.trim() || '',
        }];
      }
    }
    return { currency, lines, unapplied, totalOpen: fmtBig(totalOpen), totalUnapplied: fmtBig(totalUnapplied), net: fmtBig(totalOpen - totalUnapplied), aging, remit };
  });
  return {
    customer: { id: c.id, name: c.name, code: c.code || '', city: c.city || '', country: c.country || '', terms: c.terms || '' }, asOf, sections,
    issuer: { legalName: issuer?.legalName || '', englishName: issuer?.englishName || '', address: issuer?.address || '', englishAddress: issuer?.englishAddress || '', phone: issuer?.phone || '', email: issuer?.email || '' },
  };
}

export const isFundingProjectionError = (error: unknown): boolean =>
  error instanceof MistCommandError && (
    (error.code === 'VALIDATION' && error.message === '资金归属订单、客户或币种不一致')
    || (error.code === 'PRECONDITION' && error.message === '到账资金归属与核销不一致，不能计算客户余额')
  );

/** Visibility probes may receive a partial projection; non-projection MistCommandError still propagates, and server blockers/snapshots always stay strict. */
export function customerHasStatementItems(root: MistState, customerId: string, asOf: string): boolean {
  if (!root.customers.some(c => c.id === customerId)) return false;
  try { return customerStatementContent(root, customerId, asOf).sections.length > 0; }
  catch (error) {
    if (!isFundingProjectionError(error)) throw error;
    return openStatementInvoices(root, customerId, asOf).length > 0;
  }
}
/** 不能生成对账单的原因；可以生成时返回 null。 */
export function customerStatementBlocker(root: MistState, customerId: string, asOf: string): string | null {
  if (!root.customers.some(c => c.id === customerId)) return '客户不存在';
  if (!root.settings.companyProfile?.legalName) return '先在 设置 › 公司档案 填写公司抬头，才能生成对账单';
  if (!customerStatementContent(root, customerId, asOf).sections.length) return '该客户截至今天没有未结应收或待核销到账，无需对账单';
  return null;
}

/** 下一份对账单编号：SOA-年份-四位序号，按对账日所在年份连续。 */
export function nextCustomerStatementNo(root: Pick<Root, 'customerStatements'>, asOf: string) {
  const year = asOf.slice(0, 4), seq = readCustomerStatements(root).filter(s => s.statementNo.startsWith(`SOA-${year}-`)).reduce((n, s) => Math.max(n, s.seq), 0) + 1;
  return { seq, statementNo: `SOA-${year}-${String(seq).padStart(4, '0')}` };
}

export function prepareCustomerStatementSnapshot(root: MistState, payload: unknown, context: MistContext): StatementSnapshot {
  if (!payload || typeof payload !== 'object' || Object.keys(payload).some(k => k !== 'customerId')) fail('对账单内容只能由服务端按当前台账生成', 'VALIDATION');
  const customerId = String((payload as { customerId?: unknown }).customerId || ''), asOf = platformBusinessDate(context.now);
  const blocked = customerStatementBlocker(root, customerId, asOf); if (blocked) fail(blocked, blocked === '客户不存在' ? 'NOT_FOUND' : 'PRECONDITION');
  if (readCustomerStatements(root as Root).length >= 10000) fail('客户对账单记录已达上限（最多 10000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
  if (!context.actorId) fail('缺少真实生成人');
  return { ...customerStatementContent(root, customerId, asOf), ...nextCustomerStatementNo(root as Root, asOf), templateVersion: CUSTOMER_STATEMENT_TEMPLATE_VERSION, generatedAt: context.now, generatedBy: context.actorName, generatedById: context.actorId! };
}

export function customerStatementCommandPermission(_command: CustomerStatementCommand) { return 'invoices:write'; }

export function applyCustomerStatementCommand(root: MistState, command: CustomerStatementCommand, context: MistContext): { id: string; statementId: string; fileId: string } {
  if (!command || typeof command.type !== 'string' || !isRecord(command.payload)) fail('操作格式无效', 'VALIDATION');
  if (command.type !== 'finance.statement.generate') fail('对账单操作无效', 'VALIDATION');
  const snapshot = prepareCustomerStatementSnapshot(root, command.payload, context), artifact = (context as MistContext & { customerStatement?: CustomerStatementArtifact }).customerStatement;
  if (!artifact || artifact.record.customerId !== snapshot.customer.id || artifact.record.statementNo !== snapshot.statementNo || artifact.record.snapshotFingerprint !== customerStatementFingerprint(snapshot) || customerStatementFingerprint(artifact.record.snapshot) !== artifact.record.snapshotFingerprint || artifact.record.fileId !== artifact.file.id) fail('对账单须由服务端按当前台账生成并归档');
  const record = artifact!.record, all = (root as Root).customerStatements ||= [];
  if (all.length >= 10000) fail('客户对账单记录已达上限（最多 10000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
  if (all.some(s => s.id === record.id || s.fileId === record.fileId || s.statementNo === record.statementNo) || root.files.some(f => f.id === artifact!.file.id)) fail('对账单记录或文件已存在', 'CONFLICT');
  root.files.push(structuredClone(artifact!.file) as MistState['files'][number]);
  all.push(structuredClone(record));
  const totals = record.totals.map(t => `${t.net} ${t.currency}`).join('、');
  root.events.unshift({ id: context.id(), entityType: 'customerStatement', entityId: record.id, actor: context.actorName, at: context.now, text: `生成客户对账单 ${record.statementNo}（截至 ${record.asOf}，净欠 ${totals}）`, fileIds: [record.fileId] });
  return { id: record.customerId, statementId: record.id, fileId: record.fileId };
}
