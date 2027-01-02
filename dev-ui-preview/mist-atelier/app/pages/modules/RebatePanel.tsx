import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 出口退税：退税率版本、专票配单申报、税务核准、到账勾稽（财务办理）；只登记已发生事实，不代替电子税务局申报。 */
import React from 'react';
import { Ban, BadgeCheck, Landmark, Plus, Receipt, RotateCcw, Undo2 } from 'lucide-react';
import { Banner, Button, Card, CardHeader, DataTable, EmptyState, Facts, Mono, Pagination, Pill, TextLink, type Tone } from '../../../../../components/mist';
import { View } from '../../../../../types';
import { useOptionalNav } from '../../nav';
import type { MistCommand, MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { FulfillmentCustoms, FulfillmentShipment } from '../../../../../server/src/shared/mistFulfillment';
import { REBATE_STATE_LABEL, rebateBillRemainingMinor, rebateBillTaxableMinor, rebateCandidateBills, rebateClaimForCustoms, rebateClaimTotals, rebateExportDate, rebatePlan, rebateRateFor, readRebate, type RebateClaim, type RebateRate } from '../../../../../server/src/shared/mistExportRebate';
import { billHeld } from '../../../../../server/src/shared/mistPayables';
import { lcLinkedReceiptIds } from '../../../../../server/src/shared/mistLetterOfCredit';
import { parseMoneyMinor } from '../../../../../server/src/shared/mistReconcileMath';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { fmt } from '../../data';
import { moduleSignature, signatureField, type ModuleEditorSpec } from './ModuleWorkbench';
import { emptyOption, field, number, text, today } from './fulfillmentKit';
import { ActionBar, DetailBlock, type ReasonedAction } from './pageKit';
import { isOrderWritableInScope } from './PricingPage';
import { EXPORT_REBATE_RATES } from '../../runtime/tradeOptions';
import { rebateDeadlines, type RebateDeadlineRow } from '../../../../../server/src/shared/mistRebateDeadlines';
import { useOptionalMistSession } from '../../runtime/auth';
import { useOptionalMistWorkspace } from '../../runtime/workspace';
import { isRevisionConflictError } from './useRevisionLock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const PAGE_SIZE = 20;
function useTablePagination(rowCount: number, pageFilterKey: string) {
  const [page, setPage] = React.useState(1);
  const pages = Math.max(1, Math.ceil(rowCount / PAGE_SIZE));
  const prevKeyRef = React.useRef(pageFilterKey);
  const currentPage = prevKeyRef.current !== pageFilterKey ? 1 : Math.min(page, pages);
  React.useEffect(() => {
    if (prevKeyRef.current !== pageFilterKey) {
      prevKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const start = (currentPage - 1) * PAGE_SIZE;
  return { currentPage, pages, setPage, start, end: start + PAGE_SIZE };
}

type Run = (command: MistCommand, options?: { signature?: { svg: string }; expectedRevision?: number }) => Promise<unknown>;
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

type RevisionBox = { current: number | undefined };

function useLockedRevision(scopeKey: string, rawRevision: unknown, getLiveRevision?: () => number | undefined) {
  const renderedRevision = validRevision(rawRevision);
  const latestScopeRef = React.useRef(scopeKey);
  const latestRenderedRef = React.useRef<number | undefined>(renderedRevision);
  latestScopeRef.current = scopeKey;
  latestRenderedRef.current = renderedRevision;
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const getLiveRevisionRef = React.useRef(getLiveRevision);
  getLiveRevisionRef.current = getLiveRevision;
  const activeScopeRef = React.useRef(scopeKey);
  const prevScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const readLiveRevision = () => {
    const g = validRevision(getLiveRevisionRef.current?.());
    const p = activeScopeRef.current === latestScopeRef.current
      ? (renderedRevisionRef.current !== undefined && latestRenderedRef.current !== undefined
        ? Math.max(renderedRevisionRef.current, latestRenderedRef.current)
        : (latestRenderedRef.current ?? renderedRevisionRef.current))
      : latestRenderedRef.current;
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };

  const syncRevision = (rev: number | undefined) => {
    if (ackRevisionRef.current !== undefined && rev !== undefined && rev >= ackRevisionRef.current) {
      ackRevisionRef.current = undefined;
    }
    if (consumedRevisionRef.current !== undefined && rev !== undefined && rev > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  };

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
    };
  }, []);

  React.useLayoutEffect(() => {
    renderedRevisionRef.current = renderedRevision;
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      return;
    }
    activeScopeRef.current = scopeKey;
    syncRevision(renderedRevision);
  }, [scopeKey, renderedRevision]);

  const captureRevision = (): number | undefined => {
    if (activeScopeRef.current !== latestScopeRef.current) {
      return validRevision(getLiveRevisionRef.current?.()) ?? latestRenderedRef.current;
    }
    const live = readLiveRevision();
    syncRevision(live);
    if (ackRevisionRef.current !== undefined) {
      return live !== undefined && live > ackRevisionRef.current ? live : ackRevisionRef.current;
    }
    if (consumedRevisionRef.current !== undefined) {
      return undefined;
    }
    return live;
  };
  const captureBox = (): RevisionBox => ({ current: captureRevision() });

  const resolveSubmitRevision = (openedRevision: number | undefined): number | undefined => {
    if (openedRevision === undefined) return undefined;
    if (activeScopeRef.current !== latestScopeRef.current) return openedRevision;
    if (consumedRevisionRef.current !== undefined && openedRevision <= consumedRevisionRef.current) {
      return undefined;
    }
    return openedRevision;
  };

  const recordCommitted = (usedRevision: number | undefined, receipt: unknown) => {
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    if (nextRev !== undefined) {
      if (consumedRevisionRef.current !== undefined) {
        if (nextRev > consumedRevisionRef.current) {
          consumedRevisionRef.current = undefined;
        } else {
          return;
        }
      }
      const live = renderedRevisionRef.current;
      const effective = Math.max(nextRev, live ?? 0, ackRevisionRef.current ?? 0);
      ackRevisionRef.current = live === undefined || effective > live ? effective : undefined;
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined
        ? usedRevision
        : Math.max(consumedRevisionRef.current, usedRevision);
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= consumedRevisionRef.current) {
        ackRevisionRef.current = undefined;
      }
    }
  };

  const runLocked = async (
    run: Run,
    command: MistCommand,
    openedRevision: number | undefined | RevisionBox,
    extraOptions?: { signature?: { svg: string } },
  ) => {
    const boundScope = activeScopeRef.current;
    const boundEpoch = scopeEpochRef.current;
    const box: RevisionBox | null = typeof openedRevision === 'object' && openedRevision !== null ? openedRevision : null;
    const usedRevision = resolveSubmitRevision(box ? box.current : (typeof openedRevision === 'number' ? openedRevision : undefined));
    const options = usedRevision === undefined
      ? extraOptions
      : { ...(extraOptions || {}), expectedRevision: usedRevision };
    try {
      const receipt = options ? await run(command, options) : await run(command);
      if (mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch) {
        recordCommitted(usedRevision, receipt);
      }
      return receipt;
    } catch (err) {
      if (mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch && activeScopeRef.current === latestScopeRef.current && isRevisionConflictError(err)) {
        consumedRevisionRef.current = undefined;
        const refreshed = readLiveRevision();
        if (refreshed !== undefined) {
          renderedRevisionRef.current = refreshed;
          syncRevision(refreshed);
          if (box) box.current = refreshed;
        }
      }
      throw err;
    }
  };

  return { captureRevision, captureBox, runLocked };
}
const cny = (value: number) => `${fmt(value, 2)} CNY`;
const splitRatioLabel = (info: { allocatedQuantity?: number; totalQuantity?: number; splitRatio?: number }) => {
  const pct = Math.round(((info.splitRatio ?? 1) * 1000)) / 10;
  if (info.totalQuantity && info.totalQuantity > 0) return `${info.allocatedQuantity ?? 0}/${info.totalQuantity} · ${pct}%`;
  return `${pct}%`;
};
/** 无 sensitive:tax_base 的账号：服务端已把计税金额与税额置零，这里显示“已隐藏”，不显示 0。 */
const MASKED = '已隐藏';
/** 退税金额可读程度：无 tax:read 整段不下发（无权查看）；无 sensitive:tax_base 时金额被服务端置零（已隐藏）。 */
export type RebateAccess = 'full' | 'masked' | 'denied';
export const REBATE_ACCESS_TEXT: Record<Exclude<RebateAccess, 'full'>, string> = { masked: MASKED, denied: '无权查看' };
export function rebateAccess(state: MistState, hidden?: ReadonlyArray<{ key: string }>, canReadTaxBase?: boolean): RebateAccess {
  if (hidden?.some(section => section.key === 'exportRebate')) return 'denied';
  if (canReadTaxBase === false) return 'masked';
  return state.exportRebate?.claims?.some(c => c.taxMasked) || state.payables?.bills?.some(b => b.taxMasked) ? 'masked' : 'full';
}

/** Determine whether this declaration's candidate or linked open, unheld, file-attached CNY VAT special invoices are tax-masked. */
export function customsCandidateTaxMasked(
  root: MistState,
  customsId: string,
  shipment: FulfillmentShipment | undefined,
  candidates: ReadonlyArray<{ taxMasked?: boolean }>,
): boolean {
  if (candidates.some(b => b.taxMasked)) return true;
  if (!shipment || !root.payables?.bills?.length) return false;
  const orderIds = new Set(shipment.lines.map(l => l.orderId));
  if (!orderIds.size) return false;
  const fileIds = new Set(root.files.map(file => file.id));
  const purchaseOrderById = new Map(root.fulfillment.purchases.map(p => [p.id, p.orderId]));
  const fullyClaimedBillIds = new Set<string>();
  for (const cl of root.exportRebate?.claims || []) {
    if (cl.state === 'withdrawn' || cl.customsId === customsId) continue;
    for (const line of cl.lines || []) {
      if (line.isSplit !== true) fullyClaimedBillIds.add(line.billId);
    }
  }
  return root.payables.bills.some(b =>
    !!b.taxMasked
    && b.state === 'open'
    && !billHeld(b)
    && b.invoiceType === 'vat-special'
    && b.currency === 'CNY'
    && !fullyClaimedBillIds.has(b.id)
    && b.fileIds.some(id => fileIds.has(id))
    && b.lines.some(l => orderIds.has(purchaseOrderById.get(l.purchaseId) || '')),
  );
}
export const REBATE_TONE: Record<RebateClaim['state'], Tone> = { filed: 'accent', approved: 'warn', received: 'ok', withdrawn: 'neutral' };

const safeBillTaxableMinor = (bill: Parameters<typeof rebateBillTaxableMinor>[0]): number | null => {
  try { return rebateBillTaxableMinor(bill); } catch { return null; }
};
const safeRebateBillRemainingMinor = (
  state: MistState,
  bill: Parameters<typeof rebateBillRemainingMinor>[1],
  excludeCustomsId?: string,
) => {
  try { return rebateBillRemainingMinor(state, bill, excludeCustomsId); } catch { return null; }
};
const safeParseMoneyMinor = (value: string | number): number | null => {
  try { return parseMoneyMinor(value); } catch { return null; }
};
const safeRebateClaimTotals = (claim: RebateClaim) => {
  try { return rebateClaimTotals(claim); } catch { return null; }
};
const safeCandidateBills = (state: MistState, c: FulfillmentCustoms, includeBill?: (b: NonNullable<MistState['payables']>['bills'][number]) => boolean) => {
  const sourceState = includeBill && state.payables?.bills
    ? { ...state, payables: { ...state.payables, bills: state.payables.bills.filter(includeBill) } }
    : state;
  try { return { bills: rebateCandidateBills(sourceState, c), skippedCount: 0 }; } catch {
    const bills: ReturnType<typeof rebateCandidateBills> = [];
    let skippedCount = 0;
    for (const b of sourceState.payables?.bills || []) {
      try {
        if (rebateCandidateBills({ ...sourceState, payables: { ...sourceState.payables!, bills: [b] } }, c).length > 0) {
          bills.push(b);
        }
      } catch {
        skippedCount += 1;
      }
    }
    return { bills, skippedCount };
  }
};

/** 列表用的一行摘要：已申报显示状态与应退额；未申报显示可配专票数。 */
export function rebateSummary(state: MistState, c: FulfillmentCustoms) {
  const claim = rebateClaimForCustoms(state, c.id);
  const { bills: candidates, skippedCount } = safeCandidateBills(state, c);
  const exportDate = rebateExportDate(state, c);
  // 已生成商品项时按每项 HS 逐项适用退税率，否则按表头 HS。
  let plan: ReturnType<typeof rebatePlan> | undefined;
  let planError: string | undefined;
  try {
    plan = exportDate ? rebatePlan(state, c, exportDate, candidates) : undefined;
  } catch (err) {
    plan = undefined;
    planError = err instanceof Error && err.message ? err.message : '退税试算异常';
  }
  const byItems = !!c.items?.length;
  const rate = byItems ? undefined : exportDate ? rebateRateFor(state, c.hsCode, exportDate) : undefined;
  const previewKnown = !!(plan && !plan.blockers.length);
  const preview = previewKnown ? plan!.rebate / 100 : 0;
  return { claim, candidates, skippedCount, exportDate, rate, plan, planError, byItems, preview, previewKnown, vatReady: !!claim || candidates.length > 0 };
}

const DEADLINE_TONE: Record<RebateDeadlineRow['state'], Tone> = { ready: 'ok', missing: 'warn', due: 'warn', overdue: 'bad' };
const DEADLINE_LABEL: Record<RebateDeadlineRow['state'], string> = { ready: '可申报', missing: '缺单证', due: '临近期限', overdue: '已过期限' };
/** fin32：已出口未申报的报关单，按申报期限排序并列出缺失单证。 */
export function RebateDeadlinesCard({ state, today: day, domain, selectedId, scopeKey, onSelect }: { state: MistState; today: string; domain?: 'fabric' | 'garment'; selectedId?: string; scopeKey?: string; onSelect?: (customsId: string) => void }) {
  useInterfaceLanguage();
  const session = useOptionalMistSession();
  let allRows: RebateDeadlineRow[] = [];
  let deadlineError = '';
  try {
    allRows = rebateDeadlines(state, day);
  } catch (err) {
    deadlineError = err instanceof Error && err.message ? err.message : '待申报退税计算异常';
  }
  const rows = deadlineError
    ? []
    : domain
      ? allRows.filter(r => {
          const c = state.fulfillment.customs.find(x => x.id === r.customsId);
          const s = c ? state.fulfillment.shipments.find(x => x.id === c.shipmentId) : undefined;
          return !s || s.domain === domain;
        })
      : allRows;
  const pageFilterKey = `${scopeKey ?? session?.sessionKey ?? session?.user?.id ?? ''}\0${domain ?? ''}`;
  const pagination = useTablePagination(rows.length, pageFilterKey);
  if (deadlineError) {
    return <Card>
      <CardHeader title={uiText('待申报退税')} />
      <Banner tone="bad" title={uiText('待申报退税计算异常')} preserveText>{uiText(deadlineError)}</Banner>
    </Card>;
  }
  if (!rows.length) return null;
  return <Card>
    <CardHeader title={ui`待申报退税 · ${rows.length}`} />
    <DataTable ariaLabel={uiText("待申报退税")} rows={rows.slice(pagination.start, pagination.end)} rowKey={r => r.customsId} selectedKey={selectedId} onRowClick={onSelect ? r => onSelect(r.customsId) : undefined} columns={[
      { key: 'code', header: '报关记录', width: '130px', render: r => <Mono preserve>{r.code}</Mono> },
      { key: 'ship', header: '出运', width: '120px', hideOnMobile: true, render: r => r.shipment },
      { key: 'exp', header: '出口日期', width: '110px', render: r => r.exportDate },
      { key: 'dl', header: '申报期限', width: '130px', render: r => <span>{r.deadline}<small className="mist-muted">{r.daysLeft >= 0 ? ui` · 剩 ${r.daysLeft} 天` : ui` · 超 ${-r.daysLeft} 天`}</small></span> },
      { key: 'miss', header: '缺失单证', width: 'minmax(160px,2fr)', render: r => r.missing.length ? r.missing.map(item => uiText(item)).join(interfaceLocale() === 'en-US' ? ', ' : '、') : '—' },
      { key: 'st', header: '状态', width: '96px', render: r => <Pill tone={DEADLINE_TONE[r.state]}>{uiText(DEADLINE_LABEL[r.state])}</Pill> },
    ]} footer={pagination.pages > 1 ? <Pagination page={pagination.currentPage} pages={pagination.pages} onChange={pagination.setPage} /> : undefined} />
  </Card>;
}

export function RebateRatesCard({ state, canWrite, locked, open, run, scopeKey, workspaceRevision }: { state: MistState; canWrite: boolean; locked: boolean; open: (spec: ModuleEditorSpec) => void; run: Run; scopeKey?: string; workspaceRevision?: number }) {
  useInterfaceLanguage();
  const session = useOptionalMistSession();
  const optionalWorkspace = useOptionalMistWorkspace();
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenRateNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskRateText = (raw?: string | null) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenRateNames) : '');
  const isRowScoped = Array.isArray(optionalWorkspace?.workspace?.access?.manageableCustomerIds);
  const effectiveCanWrite = canWrite && !isRowScoped;
  const rates = [...readRebate(state).rates].sort((a, b) => Number(!!a.voided) - Number(!!b.voided) || a.hsCode.localeCompare(b.hsCode) || b.effectiveFrom.localeCompare(a.effectiveFrom));
  const pageFilterKey = `${scopeKey ?? `${session?.sessionKey ?? session?.user?.id ?? ''}\0${optionalWorkspace?.workspace?.id ?? ''}`}`;
  const revLock = useLockedRevision(pageFilterKey, workspaceRevision ?? optionalWorkspace?.workspace?.revision, optionalWorkspace?.getLiveRevision);
  const pagination = useTablePagination(rates.length, pageFilterKey);
  const used = new Set(readRebate(state).claims.filter(c => c.state !== 'withdrawn').flatMap(c => [c.rateId, ...(c.rateIds || [])]));
  const validateRebateHsCode = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 20 || !/^[\d.\s]+$/.test(trimmed)) return 'HS 编码须为 4–10 位数字（允许点号或空格分隔）';
    const digits = trimmed.replace(/[.\s]/g, '');
    if (!/^\d{4,10}$/.test(digits)) return 'HS 编码须为 4–10 位数字';
    return '';
  };
  const validateRebateRate = (raw: string): string => {
    const trimmed = raw.trim();
    if (!/^\d{1,2}(?:\.\d{1,2})?$/.test(trimmed)) return '退税率须为 0–17 之间的数字（最多两位小数）';
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0 || num > 17) return '退税率须在 0% 到 17% 之间';
    return '';
  };
  const addSpec = (openedRevision: RevisionBox): ModuleEditorSpec => ({ title: '登记退税率版本', submitLabel: '登记',
    fields: [
      { ...field('hsCode', 'HS 编码'), hint: '4–10 位数字', validate: val => { const err = validateRebateHsCode(String(val ?? '')); return err || undefined; } },
      { ...field('rate', '退税率（%）', 'choice', true, EXPORT_REBATE_RATES), validate: val => { const err = validateRebateRate(String(val ?? '')); return err || undefined; } },
      { ...field('effectiveFrom', '生效日（按出口日期）', 'date'), validate: val => (isCalendarDay(String(val ?? '').trim()) ? undefined : '请填写有效的生效日期') },
      field('basis', '依据（公告文号 / 文库版本）'),
    ],
    initialValues: { hsCode: '', rate: '13', effectiveFrom: today(), basis: '' },
    submit: v => {
      const hsRaw = text(v, 'hsCode'), rateRaw = text(v, 'rate'), effectiveFrom = text(v, 'effectiveFrom');
      const hsErr = validateRebateHsCode(hsRaw);
      if (hsErr) throw new Error(hsErr);
      const rateErr = validateRebateRate(rateRaw);
      if (rateErr) throw new Error(rateErr);
      if (!isCalendarDay(effectiveFrom)) throw new Error('请填写有效的生效日期');
      return revLock.runLocked(run, { type: 'rebate.rate.save', payload: { hsCode: hsRaw, rate: rateRaw, effectiveFrom, basis: text(v, 'basis') } }, openedRevision);
    } });
  const voidSpec = (r: RebateRate, openedRevision: RevisionBox): ModuleEditorSpec => ({ title: `作废 HS ${r.hsCode} · ${r.rate}%`, submitLabel: '作废此条', submitVariant: 'danger', description: '只能作废尚未被申报使用的版本；作废后保留记录。', fields: [field('reason', '作废原因', 'textarea')], initialValues: { reason: '' },
    submit: v => revLock.runLocked(run, { type: 'rebate.rate.void', payload: { id: r.id, reason: text(v, 'reason') } }, openedRevision) });
  return <Card>
    <CardHeader title={ui`退税率版本 · ${rates.filter(r => !r.voided).length}`}
      tools={effectiveCanWrite ? <TextLink icon={Plus} disabled={locked} title={locked ? uiText('正在提交，请稍候') : undefined} onClick={() => { if (!locked) open(addSpec(revLock.captureBox())); }}>{uiText("登记退税率")}</TextLink> : undefined} />
    <DataTable ariaLabel={uiText("退税率版本")} rows={rates.slice(pagination.start, pagination.end)} rowKey={r => r.id} empty={<EmptyState icon={Landmark} title={uiText("还没有退税率")} compact />} columns={[
      { key: 'hs', header: 'HS 编码', width: '120px', render: r => <Mono preserve>{r.hsCode}</Mono> },
      { key: 'rate', header: '退税率', width: '80px', align: 'right', render: r => `${r.rate}%` },
      { key: 'from', header: '生效日', width: '110px', render: r => r.effectiveFrom },
      { key: 'basis', header: '依据', width: 'minmax(160px,2fr)', hideOnMobile: true, render: r => <div className="mist-col" style={{ gap: 2 }}><span>{maskRateText(r.basis)}</span>{r.voided && <small className="mist-muted">{uiText("作废：")}{maskRateText(r.voided.reason)}</small>}</div> },
      { key: 'state', header: '状态', width: '96px', render: r => r.voided ? <Pill>{uiText("已作废")}</Pill> : used.has(r.id) ? <Pill tone="ok">{uiText("已使用")}</Pill> : <Pill tone="accent">{uiText("有效")}</Pill> },
      ...(effectiveCanWrite ? [{ key: 'act', header: '', width: '80px', align: 'right' as const, render: (r: RebateRate) => !r.voided && !used.has(r.id) ? <TextLink icon={Ban} disabled={locked} title={locked ? uiText('正在提交，请稍候') : undefined} onClick={() => { if (!locked) open(voidSpec(r, revLock.captureBox())); }}>{uiText("作废此条")}</TextLink> : null }] : []),
    ]} footer={pagination.pages > 1 ? <Pagination page={pagination.currentPage} pages={pagination.pages} onChange={pagination.setPage} /> : undefined} />
  </Card>;
}

export type RebateEditorSpec = ModuleEditorSpec & { requiredPerm?: 'rebateWrite' | 'rebateApprove' | 'reconcile' };

export function RebateClaimBlock({ state, customs: c, canWrite, canApprove = false, canReconcile, locked, open, run, onBill, onReceipt, scopeKey, workspaceRevision }: {
  state: MistState; customs: FulfillmentCustoms; canWrite: boolean; canApprove?: boolean; canReconcile: boolean; locked: boolean; open: (spec: RebateEditorSpec) => void; run: Run; onBill?: (id: string) => void; onReceipt?: (id: string) => void; scopeKey?: string; workspaceRevision?: number;
}) {
  useInterfaceLanguage();
  const session = useOptionalMistSession();
  const optionalWorkspace = useOptionalMistWorkspace();
  const nav = useOptionalNav();
  const access = optionalWorkspace?.workspace?.access;
  const isRowScoped = Array.isArray(access?.manageableCustomerIds);
  const meUserId = session?.user?.id || '';
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const hiddenClaimNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskClaimText = (raw?: string | null) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenClaimNames) : '');
  const claimsHidden = Boolean(access?.hidden?.some(s => s.key === 'claims')) || (!!session && !session.hasPermission('aftersales:read'));
  const liveCanShowReceiptPayerRef = React.useRef(canReadCustomers && canReadSuppliers && !claimsHidden);
  liveCanShowReceiptPayerRef.current = canReadCustomers && canReadSuppliers && !claimsHidden;
  const liveStateRef = React.useRef(state);
  liveStateRef.current = state;
  const liveAccessRef = React.useRef(access);
  liveAccessRef.current = access;
  const liveIsRowScopedRef = React.useRef(isRowScoped);
  liveIsRowScopedRef.current = isRowScoped;
  const liveTaxBaseDeniedRef = React.useRef(session ? !session.hasPermission('sensitive:tax_base') : false);
  liveTaxBaseDeniedRef.current = session ? !session.hasPermission('sensitive:tax_base') : false;
  const liveActorIdRef = React.useRef(meUserId);
  liveActorIdRef.current = meUserId;
  const maskSupplier = (name: string) => canReadSuppliers ? name : uiText(MASKED);
  const isPurchaseGroupWritable = (purchaseId: string): boolean => {
    if (!isRowScoped) return true;
    const po = state.fulfillment.purchases.find(p => p.id === purchaseId);
    if (!po) return false;
    const members = po.groupId
      ? state.fulfillment.purchases.filter(p => p.groupId === po.groupId && p.state !== 'cancelled')
      : [po];
    return members.length > 0 && members.every(m => isOrderWritableInScope(state.orders.find(o => o.id === m.orderId), state, access, meUserId));
  };
  const isBillWritable = (bill: NonNullable<MistState['payables']>['bills'][number] | undefined): boolean => {
    if (!isRowScoped) return true;
    if (!bill) return false;
    const pids = new Set<string>();
    for (const line of bill.lines || []) {
      if (line.purchaseId) pids.add(line.purchaseId);
      if (line.settlementId) {
        const st = (state.payables?.settlements || []).find(s => s.id === line.settlementId);
        if (st?.purchaseId) pids.add(st.purchaseId);
      }
    }
    return pids.size > 0 && [...pids].every(pid => isPurchaseGroupWritable(pid));
  };
  const canOpenFinance = !!nav && (!session || session.canAccessView?.(View.PaymentVouchers) !== false);
  const canRecordReceipt = canOpenFinance && (!session || session.hasPermission('vouchers:write'));
  const effectiveScopeKey = `${scopeKey ?? `${session?.sessionKey ?? session?.user?.id ?? ''}\0${optionalWorkspace?.workspace?.id ?? ''}`}`;
  const revLock = useLockedRevision(effectiveScopeKey, workspaceRevision ?? optionalWorkspace?.workspace?.revision, optionalWorkspace?.getLiveRevision);
  const summaryBase = rebateSummary(state, c);
  const { claim, exportDate, rate, byItems } = summaryBase;
  const scopedBills = isRowScoped ? safeCandidateBills(state, c, isBillWritable) : { bills: summaryBase.candidates, skippedCount: summaryBase.skippedCount };
  const candidates = scopedBills.bills;
  const skippedCount = scopedBills.skippedCount;
  let plan = summaryBase.plan;
  let planError = summaryBase.planError;
  let previewKnown = summaryBase.previewKnown;
  let preview = summaryBase.preview;
  if (isRowScoped && candidates.length !== summaryBase.candidates.length) {
    plan = undefined;
    planError = undefined;
    try {
      plan = exportDate ? rebatePlan(state, c, exportDate, candidates) : undefined;
    } catch (err) {
      plan = undefined;
      planError = err instanceof Error && err.message ? err.message : '退税试算异常';
    }
    previewKnown = !!(plan && !plan.blockers.length);
    preview = previewKnown ? plan!.rebate / 100 : 0;
  }
  const billPlan = (id: string) => plan?.bills.find(r => r.bill.id === id);
  const rateText = byItems ? (plan?.rates.length ? ui`按商品项：${[...new Set(plan.rates.map(r => r.rate + '%'))].join(' / ')}` : uiText('按商品项（待登记）')) : rate ? ui`${rate.rate}% · ${rate.effectiveFrom} 起` : uiText('未登记');
  const taxBaseDenied = session ? !session.hasPermission('sensitive:tax_base') : false;
  if (!claim) {
    // 专票税额已按 sensitive:tax_base 隐藏时无法核对计税金额，不提供配单入口（服务端同样按完整数据重新计算）。
    const shipment = state.fulfillment.shipments.find(s => s.id === c.shipmentId);
    const masked = taxBaseDenied || customsCandidateTaxMasked(state, c.id, shipment, candidates);
    const reason = !canWrite
      ? '需要退税申报权限'
      : masked
        ? '需要「税基查看」权限才能核对专票计税金额'
        : c.status !== 'cleared'
          ? '报关单尚未海关放行'
          : !exportDate
            ? '出运尚未登记实际离港（出口日期）'
            : !candidates.length
              ? (skippedCount > 0 ? '专票金额异常，请先核对供应商票据' : '暂无可配专票，请先核对供应商票据')
              : planError
                ? planError
                : plan?.blockers.length
                  ? plan.blockers[0]
                  : false;
    const fileSpec = (openedRevision: RevisionBox): RebateEditorSpec => ({ requiredPerm: 'rebateWrite', title: '登记退税申报', submitLabel: '登记申报',
      description: `${c.declarationNo} · ${masked ? uiText(MASKED) : previewKnown ? cny(preview) : '—'}`,
      fields: [...candidates.map(b => {
        const r = billPlan(b.id);
        const billMasked = !!b.taxMasked || masked;
        const splitHint = r?.isSplit && !billMasked
          ? `拆配比例 ${splitRatioLabel(r)} · 本票计税 ${cny(r.taxable / 100)} · 其他申报已用 ${cny(r.alreadyClaimedTaxable / 100)} · 专票剩余 ${cny(r.remainingTaxable / 100)}`
          : undefined;
        const taxableMinor = r?.taxable ?? safeBillTaxableMinor(b);
        return {
          ...field(
            'bill:' + b.id,
            billMasked
              ? ui`${b.invoiceNo} · ${maskSupplier(b.supplier)} · ${uiText(MASKED)}`
              : ui`${b.invoiceNo} · ${maskSupplier(b.supplier)}${r?.isSplit ? ui` · 拆配 ${splitRatioLabel(r)}` : ''} · 本票计税 ${taxableMinor === null ? '—' : cny(taxableMinor / 100)} → 退 ${r ? cny(r.rebate / 100) : '—'}${r?.excluded && !r.isSplit ? ui`（${cny(r.excluded / 100)} 不在商品项中不计）` : ''}`,
            'checkbox',
            false,
          ),
          ...(splitHint ? { hint: splitHint } : {}),
        };
      }),
        field('filedAt', '申报日', 'date'), field('batchRef', '申报批次号 / 受理回执号'), field('note', '备注', 'textarea', false)],
      initialValues: { ...Object.fromEntries(candidates.map(b => ['bill:' + b.id, true])), filedAt: today(), batchRef: '', note: '' },
      submit: v => {
        if (liveTaxBaseDeniedRef.current) throw new Error('需要「税基查看」权限才能登记退税申报');
        const liveState = liveStateRef.current;
        const liveCustoms = liveState.fulfillment.customs.find(x => x.id === c.id);
        if (!liveCustoms || liveCustoms.status !== 'cleared') {
          throw new Error('报关单状态已变更，当前不可登记退税申报');
        }
        if (rebateClaimForCustoms(liveState, c.id)) {
          throw new Error('该报关单已存在退税申报记录，请刷新核对');
        }
        const liveExportDate = rebateExportDate(liveState, liveCustoms);
        if (!liveExportDate) {
          throw new Error('出运尚未登记实际离港（出口日期）');
        }
        const liveAccess = liveAccessRef.current;
        const liveRowScoped = liveIsRowScopedRef.current;
        const liveActorId = liveActorIdRef.current;
        const liveIsBillWritable = (bill: NonNullable<MistState['payables']>['bills'][number] | undefined): boolean => {
          if (!liveRowScoped) return true;
          if (!bill) return false;
          const pids = new Set<string>();
          for (const line of bill.lines || []) {
            if (line.purchaseId) pids.add(line.purchaseId);
            if (line.settlementId) {
              const st = (liveState.payables?.settlements || []).find(s => s.id === line.settlementId);
              if (st?.purchaseId) pids.add(st.purchaseId);
            }
          }
          return pids.size > 0 && [...pids].every(pid => {
            const po = liveState.fulfillment.purchases.find(p => p.id === pid);
            if (!po) return false;
            const members = po.groupId
              ? liveState.fulfillment.purchases.filter(p => p.groupId === po.groupId && p.state !== 'cancelled')
              : [po];
            return members.length > 0 && members.every(m => isOrderWritableInScope(liveState.orders.find(o => o.id === m.orderId), liveState, liveAccess, liveActorId));
          });
        };
        const liveCandidates = safeCandidateBills(liveState, liveCustoms, liveRowScoped ? liveIsBillWritable : undefined).bills;
        const liveCandidateMap = new Map(liveCandidates.map(b => [b.id, b]));
        const selectedBillIds = candidates.filter(b => v['bill:' + b.id] === true).map(b => b.id);
        if (!selectedBillIds.length) throw new Error('请至少勾选一张增值税专票');
        const liveSelectedBills = selectedBillIds.map(id => liveCandidateMap.get(id)).filter((b): b is NonNullable<typeof b> => Boolean(b));
        if (liveSelectedBills.length !== selectedBillIds.length) {
          throw new Error('所选专票状态已变更或不在可配范围，请重新打开核对');
        }
        const liveShipment = liveState.fulfillment.shipments.find(s => s.id === liveCustoms.shipmentId);
        if (customsCandidateTaxMasked(liveState, liveCustoms.id, liveShipment, liveSelectedBills)) {
          throw new Error('需要「税基查看」权限才能核对专票计税金额');
        }
        const livePlan = rebatePlan(liveState, liveCustoms, liveExportDate, liveSelectedBills);
        if (livePlan.blockers.length) {
          throw new Error(livePlan.blockers[0]);
        }
        const filedAt = text(v, 'filedAt');
        if (!isCalendarDay(filedAt) || filedAt > today()) throw new Error('申报日不能晚于今天');
        if (isCalendarDay(liveExportDate) && filedAt < liveExportDate) throw new Error('申报日不能早于出口日期');
        return revLock.runLocked(run, { type: 'rebate.claim.file', payload: { customsId: c.id, billIds: selectedBillIds, filedAt, batchRef: text(v, 'batchRef'), note: text(v, 'note') } }, openedRevision);
      } });
    const hasSplitCandidate = candidates.some(b => billPlan(b.id)?.isSplit);
    return <DetailBlock title={uiText("退税申报")} aside={<span className="mist-muted">{uiText("未申报")}</span>}>
      <Facts items={[
        { label: '出口日期', value: exportDate || uiText('未离港') },
        { label: '适用退税率', value: rateText },
        { label: '可配专票', value: ui`${candidates.length} 张` },
        { label: '预计应退', value: masked ? uiText(MASKED) : previewKnown && candidates.length ? cny(preview) : '—' },
      ]} />
      {planError && <Banner tone="bad" title={uiText('退税试算异常')} preserveText>{uiText(planError)}</Banner>}
      {skippedCount > 0 && <Banner tone="warn" title={ui`有 ${skippedCount} 张专票金额异常，已跳过`} preserveTitle />}
      {candidates.length > 0 && <DataTable ariaLabel={ui`${c.code} 可配专票`} minWidth={680} rows={candidates} rowKey={b => b.id} columns={[
        { key: 'no', header: '发票号', render: b => onBill ? <TextLink onClick={() => onBill(b.id)}>{b.invoiceNo}</TextLink> : <Mono preserve>{b.invoiceNo}</Mono> },
        { key: 'supplier', header: '供应商', hideOnMobile: true, render: b => <span>{maskSupplier(b.supplier)}</span> },
        ...(hasSplitCandidate ? [{
          key: 'split',
          header: '拆配比例',
          render: (b: typeof candidates[number]) => {
            const r = billPlan(b.id);
            if (!r?.isSplit) return <span className="mist-muted">{uiText('整票 100%')}</span>;
            const billMasked = !!b.taxMasked || masked;
            return <div className="mist-col" style={{ gap: 2 }}>
              <Pill tone="accent">{splitRatioLabel(r)}</Pill>
              {!billMasked && <small className="mist-muted">{ui`其他申报已用 ${cny(r.alreadyClaimedTaxable / 100)}`}</small>}
              {!billMasked && <small className="mist-muted">{ui`专票剩余 ${cny(r.remainingTaxable / 100)}`}</small>}
            </div>;
          },
        }] : []),
        { key: 'taxable', header: hasSplitCandidate ? '本票计税额' : '计税金额', align: 'right', render: b => { if (b.taxMasked || masked) return uiText(MASKED); const r = billPlan(b.id); const taxableMinor = r?.taxable ?? safeBillTaxableMinor(b); return <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span>{taxableMinor === null ? '—' : cny(taxableMinor / 100)}</span>{r?.isSplit && <small className="mist-muted">{ui`整票 ${cny(r.billTotalTaxable / 100)}`}</small>}</div>; } },
        {key:'inputTax',header:'对应进项税额',align:'right',hideOnMobile:true,render:b=>{if(b.taxMasked || masked)return uiText(MASKED);const r=billPlan(b.id);return r?cny(r.inputTaxCap/100):'—';}},
        ...(byItems ? [{ key: 'items', header: '商品项 · 适用退税率', render: (b: typeof candidates[number]) => billPlan(b.id)?.parts.map(x => ui`第 ${x.itemNo} 项 ${x.rate}%`).join(interfaceLocale() === 'en-US' ? '; ' : '；') || '—' }] : []),
        {key:'rebate',header:'预计应退',align:'right',render:b=>{if(b.taxMasked || masked)return uiText(MASKED);const r=billPlan(b.id);return r?<span className="mist-col" style={{alignItems:'flex-end'}}>{cny(r.rebate/100)}{r.taxLimited&&<Pill>{uiText('进项封顶')}</Pill>}</span>:'—';}},
      ]} />}
      <ActionBar busy={locked} actions={[{ label: '登记退税申报', icon: Receipt, primary: true, sensitive: false, guideKey: 'customs.rebate-file', onClick: () => open(fileSpec(revLock.captureBox())), hidden:!canWrite, reason: reason }] as ReasonedAction[]} />
      {canWrite && c.status === 'cleared' && !!exportDate && !masked && !candidates.length && canOpenFinance && (
        <div className="mist-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <Button size="sm" variant="quiet" onClick={() => nav!.go('payment-vouchers', undefined, { section: 'payables' })}>{uiText('前往应付核对专票')}</Button>
        </div>
      )}
    </DetailBlock>;
  }
  const billForLine = (billId: string) => (state.payables?.bills || []).find(b => b.id === billId);
  const claimBillsWritable = !isRowScoped || claim.lines.every(l => isBillWritable(billForLine(l.billId)));
  const effectiveClaimWrite = canWrite && claimBillsWritable;
  const effectiveClaimApprove = canApprove && claimBillsWritable;
  const effectiveClaimReconcile = canReconcile && claimBillsWritable && !isRowScoped;
  const effectiveClaimReverseReceipt = canReconcile && claimBillsWritable;
  const totals = safeRebateClaimTotals(claim), live = claim.receipts.filter(r => !r.reversed), masked = taxBaseDenied || !!claim.taxMasked, amount = (value: number) => masked ? uiText(MASKED) : cny(value);
  const lcReceiptIds = lcLinkedReceiptIds(state);
  const customerReceiptIds = new Set([
    ...(state.orderFunding?.assignments || []).filter(a => a.state === 'active').map(a => a.receiptId),
    ...(state.allocations || []).map(a => a.receiptId),
  ]);
  const receipts = isRowScoped ? [] : state.receipts.filter(r => r.currency === 'CNY' && r.remaining > 0 && !lcReceiptIds.has(r.id) && !customerReceiptIds.has(r.id));
  const parseRebateCents = (raw: unknown): number | null => {
    const s = String(raw ?? '').trim();
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(s)) return null;
    const [whole, frac = ''] = s.split('.');
    return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  };
  const approveSpec = (openedRevision: RevisionBox): RebateEditorSpec => ({ requiredPerm: 'rebateApprove', title: '登记税务核准', submitLabel: '登记核准', description: `${claim.code} · ${uiText('应退')} ${amount(claim.expected)}`, preserveDescription: true,
    fields: [field('date', '核准日', 'date'), { ...field('amount', '核准退税额（CNY）', 'number'), min: 0.01, step: '0.01' }, field('ref', '审核通知 / 批复文号'), field('reason', '差异原因（核准额不同时必填）', 'textarea', false), signatureField('登记签字')],
    initialValues: { date: today(), amount: masked ? '' : claim.expected, ref: '', reason: '', signature: '' },
    issue: v => {
      const raw = String(v.amount ?? '').trim();
      if (!raw) return '';
      const cents = parseRebateCents(raw);
      if (cents === null || cents <= 0) return '核准退税额须为大于 0 且最多两位小数的金额';
      if (!masked && Number.isFinite(claim.expected) && cents > Math.round(claim.expected * 100)) return `核准退税额不能超过应退额 ${cny(claim.expected)}`;
      return '';
    },
    submit: v => {
      if (liveTaxBaseDeniedRef.current) throw new Error('需要「税基查看」权限才能登记税务核准');
      const liveClaim = rebateClaimForCustoms(liveStateRef.current, c.id) ?? claim;
      if (liveActorIdRef.current && liveClaim.actorId && liveActorIdRef.current === liveClaim.actorId) {
        throw new Error('退税核准须由非原申报人办理');
      }
      const approveDate = text(v, 'date');
      if (!isCalendarDay(approveDate) || approveDate > today()) throw new Error('核准日不能晚于今天');
      if (liveClaim.filedAt && isCalendarDay(liveClaim.filedAt) && approveDate < liveClaim.filedAt) {
        throw new Error('核准日不能早于申报日');
      }
      const cents = parseRebateCents(v.amount);
      if (cents === null || cents <= 0) throw new Error('核准退税额须为大于 0 且最多两位小数的金额');
      const liveMasked = liveTaxBaseDeniedRef.current || !!liveClaim.taxMasked;
      if (!liveMasked && Number.isFinite(liveClaim.expected) && cents > Math.round(liveClaim.expected * 100)) {
        throw new Error(`核准退税额不能超过应退额 ${cny(liveClaim.expected)}`);
      }
      const reasonText = text(v, 'reason');
      if (!liveMasked && Number.isFinite(liveClaim.expected) && cents !== Math.round(liveClaim.expected * 100) && !reasonText) {
        throw new Error('核准退税额与应退额不同时须填写差异原因');
      }
      const amt = cents / 100;
      return revLock.runLocked(run, { type: 'rebate.claim.approve', payload: { id: liveClaim.id, date: approveDate, amount: amt, ref: text(v, 'ref'), reason: reasonText } }, openedRevision, { signature: moduleSignature(v.signature) });
    } });
  const receiveSpec = (openedRevision: RevisionBox): RebateEditorSpec => {
    const readLiveReceiveContext = () => {
      const liveState = liveStateRef.current;
      const liveClaim = rebateClaimForCustoms(liveState, c.id) ?? claim;
      const liveTotals = safeRebateClaimTotals(liveClaim);
      const liveMasked = liveTaxBaseDeniedRef.current || !!liveClaim.taxMasked;
      const liveLcIds = lcLinkedReceiptIds(liveState);
      const liveCustomerIds = new Set([
        ...(liveState.orderFunding?.assignments || []).filter(a => a.state === 'active').map(a => a.receiptId),
        ...(liveState.allocations || []).map(a => a.receiptId),
      ]);
      const liveReceipts = liveIsRowScopedRef.current ? [] : liveState.receipts.filter(r => r.currency === 'CNY' && r.remaining > 0 && !liveLcIds.has(r.id) && !liveCustomerIds.has(r.id));
      return { liveClaim, liveTotals, liveMasked, liveReceipts };
    };
    const receiptOptions = () => {
      const { liveReceipts } = readLiveReceiveContext();
      return [emptyOption, ...liveReceipts.map(r => ({ value: r.id, label: `${r.code} · ${r.date.slice(0, 10)} · ${liveCanShowReceiptPayerRef.current ? r.payer : (r.payer ? uiText(MASKED) : '')} · ${uiText('余')} ${cny(r.remaining)}`, preserveLabel: true }))];
    };
    return { requiredPerm: 'reconcile', title: '退税到账勾稽', submitLabel: '勾稽到账', description: `${claim.code} · ${uiText('待到账')} ${totals ? amount(totals.open) : '—'}`, preserveDescription: true,
    fields: [{ ...field('receiptId', '到账流水（人民币）', 'select', true, receiptOptions()), optionsOf: receiptOptions }, { ...field('amount', '勾稽金额（CNY）', 'number'), min: 0.01, step: '0.01' },
      { ...field('settle', '少收也按本次结清', 'checkbox', false), hint: '税务机关扣抵等原因到账少于核准额时勾选，并写明原因。' }, field('reason', '少收原因', 'textarea', false)],
    initialValues: { receiptId: '', amount: masked || !totals ? '' : totals.open, settle: false, reason: '' },
    issue: v => {
      const raw = String(v.amount ?? '').trim();
      const pickedReceiptId = text(v, 'receiptId');
      const { liveTotals, liveMasked, liveReceipts } = readLiveReceiveContext();
      const chosen = pickedReceiptId ? liveReceipts.find(r => r.id === pickedReceiptId) : undefined;
      if (pickedReceiptId && !chosen) return '所选到账流水已不可用于退税勾稽，请重新选择';
      if (!raw) return '';
      const cents = parseRebateCents(raw);
      if (cents === null || cents <= 0) return '勾稽金额须为大于 0 且最多两位小数的金额';
      if (!liveMasked && liveTotals && cents > Math.round(liveTotals.open * 100)) return `勾稽金额不能超过待到账余额 ${cny(liveTotals.open)}`;
      if (chosen && cents > Math.round(chosen.remaining * 100)) return `勾稽金额不能超过所选流水余额 ${cny(chosen.remaining)}`;
      return '';
    },
    submit: v => {
      const cents = parseRebateCents(v.amount);
      if (cents === null || cents <= 0) throw new Error('勾稽金额须为大于 0 且最多两位小数的金额');
      const pickedReceiptId = text(v, 'receiptId');
      const { liveClaim, liveTotals, liveMasked, liveReceipts } = readLiveReceiveContext();
      const chosen = pickedReceiptId ? liveReceipts.find(r => r.id === pickedReceiptId) : undefined;
      if (pickedReceiptId && !chosen) throw new Error('所选到账流水已不可用于退税勾稽，请重新选择');
      if (!liveMasked && liveTotals && cents > Math.round(liveTotals.open * 100)) throw new Error(`勾稽金额不能超过待到账余额 ${cny(liveTotals.open)}`);
      if (chosen && cents > Math.round(chosen.remaining * 100)) throw new Error(`勾稽金额不能超过所选流水余额 ${cny(chosen.remaining)}`);
      const settleFlag = v.settle === true;
      const reasonText = text(v, 'reason');
      if (settleFlag) {
        if (liveClaim.state !== 'approved') throw new Error('仅税务已核准的退税申报才能少收结清');
        if (!liveMasked && liveTotals && cents < Math.round(liveTotals.open * 100) && !reasonText) {
          throw new Error('勾选少收结清时须填写少收原因');
        }
      }
      const amt = cents / 100;
      return revLock.runLocked(run, { type: 'rebate.claim.receive', payload: { id: liveClaim.id, receiptId: pickedReceiptId, amount: amt, settle: settleFlag, ...(reasonText ? { reason: reasonText } : {}) } }, openedRevision);
    } };
  };
  const withdrawSpec = (openedRevision: RevisionBox): RebateEditorSpec => ({ requiredPerm: 'rebateWrite', title: '撤回退税申报', submitLabel: '撤回', submitVariant: 'danger', description: `${claim.code} · ${uiText('释放专票与报关单')}`, preserveDescription: true, fields: [field('reason', '撤回原因', 'textarea')], initialValues: { reason: '' },
    submit: v => revLock.runLocked(run, { type: 'rebate.claim.withdraw', payload: { id: claim.id, reason: text(v, 'reason') } }, openedRevision) });
  const reverseSpec = (entryId: string, code: string, openedRevision: RevisionBox): RebateEditorSpec => ({ requiredPerm: 'reconcile', title: '冲回到账勾稽', submitLabel: '冲回', submitVariant: 'danger', description: `${code} · ${uiText('释放流水余额')}`, preserveDescription: true, fields: [field('reason', '冲回原因', 'textarea')], initialValues: { reason: '' },
    submit: v => revLock.runLocked(run, { type: 'rebate.claim.reverseReceipt', payload: { id: claim.id, entryId, reason: text(v, 'reason') } }, openedRevision) });
  const isLineMasked = (billId: string) => masked || !!billForLine(billId)?.taxMasked;
  const done = claim.state === 'received';
  return <DetailBlock title={uiText("退税申报")} aside={<Pill tone={REBATE_TONE[claim.state]}>{uiText(REBATE_STATE_LABEL[claim.state])}</Pill>}>
    <Facts items={[
      { label: '申报', value: [claim.code, maskClaimText(claim.batchRef)].filter(Boolean).join(' · ') },
      { label: '申报日 / 出口日期', value: `${claim.filedAt} / ${claim.exportDate}` },
      { label: '适用退税率', value: claim.byItems ? ui`按商品项 ${claim.rate}%（HS ${claim.hsCode}）` : ui`${claim.rate}%（HS ${claim.hsCode}）` },
      { label: '计税金额', value: amount(claim.taxable) },
      { label: '应退税额', value: amount(claim.expected) },
      { label: '核准退税额', value: claim.approved ? [amount(claim.approved.amount), maskClaimText(claim.approved.ref)].filter(Boolean).join(' · ') : uiText('待税务审核') },
      { label: '已到账', value: totals ? amount(totals.received) : '—' },
      { label: '待到账', value: done ? uiText('已结清') : totals ? amount(totals.open) : '—' },
    ]} />
    {claim.approved?.reason && <p className="mist-sub">{uiText("核准差异：")}{maskClaimText(claim.approved.reason)}</p>}
    {claim.settled && <p className="mist-sub">{uiText("少收结清：")}{maskClaimText(claim.settled.reason)}{masked || !totals ? null : <>{uiText("（较应退 ")}{cny(totals.difference)}）</>}</p>}
    <DataTable ariaLabel={ui`${claim.code} 配单专票`} minWidth={claim.byItems || claim.lines.some(l => l.isSplit) ? 760 : 620} rows={claim.lines} rowKey={l => l.billId} columns={[
      { key: 'no', header: '专票', render: l => onBill ? <TextLink onClick={() => onBill(l.billId)}>{l.invoiceNo}</TextLink> : <Mono preserve>{l.invoiceNo}</Mono> },
      { key: 'supplier', header: '供应商', hideOnMobile: true, render: l => <span>{maskSupplier(l.supplier)}</span> },
      ...(claim.lines.some(l => l.isSplit) ? [{
        key: 'split',
        header: '拆配比例',
        render: (l: typeof claim.lines[number]) => {
          if (!l.isSplit) return <span className="mist-muted">{uiText('整票 100%')}</span>;
          const bill = billForLine(l.billId);
          const lineMasked = masked || !!bill?.taxMasked;
          const rem = bill && !lineMasked ? safeRebateBillRemainingMinor(state, bill, claim.customsId) : null;
          const lineTaxableMinor = safeParseMoneyMinor(l.taxable);
          const afterThis = rem && lineTaxableMinor !== null ? Math.max(0, rem.remainingTaxable - lineTaxableMinor) : null;
          return <div className="mist-col" style={{ gap: 2 }}>
            <Pill tone="accent">{splitRatioLabel(l)}</Pill>
            {rem && <small className="mist-muted">{ui`其他申报已用 ${cny(rem.alreadyClaimedTaxable / 100)}`}</small>}
            {afterThis !== null && <small className="mist-muted">{ui`专票剩余 ${cny(afterThis / 100)}`}</small>}
          </div>;
        },
      }] : []),
      { key: 'taxable', header: claim.lines.some(l => l.isSplit) ? '本票计税额' : '计税金额', align: 'right', render: l => isLineMasked(l.billId) ? uiText(MASKED) : <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span>{cny(l.taxable)}</span>{l.isSplit && l.billTotalTaxable !== undefined && <small className="mist-muted">{ui`整票 ${cny(l.billTotalTaxable)}`}</small>}</div> },
      {key:'inputTax',header:'对应进项税额',align:'right',hideOnMobile:true,render:l=>isLineMasked(l.billId) ? uiText(MASKED) : l.inputTaxCap===undefined?'—':cny(l.inputTaxCap)},
      {key:'rebate',header:'申报税额',align:'right',render:l=>isLineMasked(l.billId) ? uiText(MASKED) : <span className="mist-col" style={{alignItems:'flex-end'}}>{cny(l.rebate)}{l.taxLimited&&<Pill>{uiText('进项封顶')}</Pill>}</span>},
      ...(claim.byItems ? [{ key: 'parts', header: '商品项明细', render: (l: typeof claim.lines[number]) => isLineMasked(l.billId) ? uiText(MASKED) : <span className="mist-sub">{(l.parts || []).map(x => ui`第 ${x.itemNo} 项 ${x.hsCode} · ${x.rate}% · 计税 ${fmt(x.taxable, 2)} → ${fmt(x.rebate, 2)}`).join(interfaceLocale() === 'en-US' ? '; ' : '；')}{l.excluded ? ui`；不在商品项 ${fmt(l.excluded, 2)} 不计` : ''}</span> }] : []),
    ]} />
    {claim.receipts.length > 0 && <DataTable ariaLabel={ui`${claim.code} 到账勾稽`} rows={claim.receipts} rowKey={r => r.id} columns={[
      { key: 'receipt', header: '到账流水', render: r => onReceipt && r.receiptId ? <TextLink onClick={() => onReceipt(r.receiptId)}>{r.receiptCode}</TextLink> : <Mono preserve>{r.receiptCode}</Mono> },
      { key: 'date', header: '到账日', render: r => r.date },
      { key: 'amount', header: '金额', align: 'right', render: r => r.reversed ? <span className="mist-muted"><s>{amount(r.amount)}</s>{uiText(" 已冲回")}</span> : amount(r.amount) },
      ...(effectiveClaimReverseReceipt ? [{ key: 'act', header: '', width: '72px', align: 'right' as const, render: (r: RebateClaim['receipts'][number]) => !r.reversed ? <TextLink icon={RotateCcw} disabled={locked} title={locked ? uiText('正在提交，请稍候') : undefined} onClick={() => { if (!locked) open(reverseSpec(r.id, r.receiptCode, revLock.captureBox())); }}>{uiText("冲回")}</TextLink> : null }] : []),
    ]} />}
    {claim.state !== 'withdrawn' && (() => {
      const selfApprove = Boolean(claim.actorId && session?.user?.id && claim.actorId === session.user.id);
      return <ActionBar busy={locked} actions={[
      // 计税依据被隐藏时服务端拒绝核准与勾稽（须 sensitive:tax_base），与申报入口一致不提供入口。
      { label: '登记税务核准', icon: BadgeCheck, primary: claim.state === 'filed', sensitive: false, onClick: () => open(approveSpec(revLock.captureBox())), reason: selfApprove ? '不能核准本人登记的退税申报' : false, hidden: masked||!effectiveClaimApprove||claim.state !== 'filed' },
      { label: '勾稽到账', icon: Landmark, primary: claim.state === 'approved', sensitive: false, onClick: () => open(receiveSpec(revLock.captureBox())), reason: !receipts.length ? '没有未分配的人民币到账流水，请先导入退税到账水单' : false, hidden: masked||!effectiveClaimReconcile||done },
      { label: '撤回申报', icon: Undo2, danger: true, sensitive: false, onClick: () => open(withdrawSpec(revLock.captureBox())), reason: live.length ? '已有到账勾稽，请先冲回' : false, hidden: !effectiveClaimWrite||done||(claim.state === 'approved' && !effectiveClaimApprove) },
    ] as ReasonedAction[]} />;
    })()}
    {claim.state !== 'withdrawn' && !masked && effectiveClaimReconcile && !done && !receipts.length && canRecordReceipt && (
      <div className="mist-row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <Button size="sm" variant="quiet" onClick={() => nav!.go('payment-vouchers')}>{uiText('前往登记退税到账')}</Button>
      </div>
    )}
    {claim.withdrawn && <span className="mist-note">{uiText("已撤回：")}{maskClaimText(claim.withdrawn.reason)}</span>}
  </DetailBlock>;
}
