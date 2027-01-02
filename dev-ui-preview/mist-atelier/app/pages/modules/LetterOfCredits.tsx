import { DOCUMENT_TYPE_LABEL } from '../../../../../server/src/shared/mistDocumentTypes';
import { uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 信用证台账（外贸与报关 · 信用证页签）：单证员按来证登记条款、修改书、交单与银行审单结果。系统按条款提示迟装 / 迟交单 / 过期 / 分批不符点，不代替银行审单。 */
import React from 'react';
import { Ban, FilePen, Landmark, Plus, SearchX, Send, Stamp } from 'lucide-react';
import { Banner, Button, Card, CardHeader, DataTable, EmptyState, Facts, Mono, Pagination, Pill, TextLink, type Column, type Tone } from '../../../../../components/mist';
import type { MistCommand, MistOrder, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { mistMoneyMinor, rebateReceiptUsedMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { claimRecoveryReceiptUsedMinor } from '../../../../../server/src/shared/mistClaimRecoveryReceipts';
import { LC_RESULT_LABEL, LC_STATUS_LABEL, lcAlerts, lcAvailableMinor, lcLinkedReceiptIds, lcPresentationSourceProblem, readLetterOfCredits, type LcAmendField, type LcPresentationResult, type LcStatus, type MistLcPresentation, type MistLetterOfCredit } from '../../../../../server/src/shared/mistLetterOfCredit';
import { relationHoldReason } from '../../../../../server/src/shared/mistRelationHold';
import { fmt } from '../../data';
import type { ModuleEditorSpec, ModuleValues } from './ModuleWorkbench';
import { choiceField, emptyOption, Events, field, RecordFiles, useRecordAttachment, type RecordAttachmentRun, text, today } from './fulfillmentKit';
import { ActionBar, DetailBlock, DetailBody, ListDetail, type ReasonedAction } from './pageKit';
import { BANKS, CURRENCIES, LC_EXPIRY_PLACES } from '../../runtime/tradeOptions';
import { useOptionalMistSession } from '../../runtime/auth';
import { useMistWorkspace } from '../../runtime/workspace';
import { isRevisionConflictError } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const STATUS_TONE: Record<LcStatus, Tone> = { active: 'ok', expired: 'bad', drawn: 'neutral', cancelled: 'neutral' };
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

type RevisionBox = { current: number | undefined };

function useLcRevisionLock(scopeKey: string, rawRevision: unknown, onScopeReset?: () => void, getLiveRevision?: () => number | undefined) {
  const renderedRevision = validRevision(rawRevision);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const latestRenderedRef = React.useRef<number | undefined>(renderedRevision);
  latestRenderedRef.current = renderedRevision;
  const getLiveRevisionRef = React.useRef(getLiveRevision);
  getLiveRevisionRef.current = getLiveRevision;
  const activeScopeRef = React.useRef(scopeKey);
  const latestScopeRef = React.useRef(scopeKey);
  latestScopeRef.current = scopeKey;
  const prevScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const onScopeResetRef = React.useRef(onScopeReset);
  onScopeResetRef.current = onScopeReset;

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
    activeScopeRef.current = scopeKey;
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = renderedRevision;
      onScopeResetRef.current?.();
      return;
    }
    renderedRevisionRef.current = renderedRevision;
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

  const runLocked = async (run: RecordAttachmentRun, command: MistCommand, openedRevision: number | undefined | RevisionBox) => {
    const boundScope = latestScopeRef.current;
    const boundEpoch = activeScopeRef.current === latestScopeRef.current ? scopeEpochRef.current : scopeEpochRef.current + 1;
    const box: RevisionBox | null = typeof openedRevision === 'object' && openedRevision !== null ? openedRevision : null;
    const usedRevision = resolveSubmitRevision(box ? box.current : (typeof openedRevision === 'number' ? openedRevision : undefined));
    try {
      const receipt = usedRevision === undefined
        ? await run(command)
        : await run(command, { expectedRevision: usedRevision });
      if (mountedRef.current && activeScopeRef.current === boundScope && latestScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch) {
        recordCommitted(usedRevision, receipt);
      }
      return receipt;
    } catch (err) {
      if (mountedRef.current && activeScopeRef.current === boundScope && latestScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch && isRevisionConflictError(err)) {
        consumedRevisionRef.current = undefined;
        const refreshed = readLiveRevision();
        if (refreshed !== undefined) {
          renderedRevisionRef.current = renderedRevisionRef.current === undefined ? refreshed : Math.max(renderedRevisionRef.current, refreshed);
          syncRevision(refreshed);
          if (box) box.current = refreshed;
        }
      }
      throw err;
    }
  };

  return { captureRevision, captureBox, runLocked };
}
const RESULT_TONE: Record<LcPresentationResult, Tone> = { pending: 'accent', complying: 'ok', discrepant: 'warn', honoured: 'ok', refused: 'bad' };
const money = (n: number, currency: string) => `${fmt(n, 2)} ${currency}`;
const yes = (v: boolean) => uiText(v ? '允许' : '不允许');
const num = (v: ModuleValues, key: string) => text(v, key).trim();
const final = (p: MistLcPresentation) => p.result === 'honoured' || p.result === 'refused';

export function safeLcAvailableMinor(lc: MistLetterOfCredit): number | null {
  try {
    const value = lcAvailableMinor(lc);
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}

function safeLcStatus(lc: MistLetterOfCredit, day: string): LcStatus | null {
  if (lc.cancelled) return 'cancelled';
  const avail = safeLcAvailableMinor(lc);
  if (avail === null) return null;
  if (avail <= 0) return 'drawn';
  return lc.expiryDate < day ? 'expired' : 'active';
}

function safeLcAlerts(lc: MistLetterOfCredit, day: string): string[] {
  try {
    return lcAlerts(lc, day);
  } catch {
    return ['金额数据异常'];
  }
}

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

export function lcOrderDomain(state: MistState, lc: MistLetterOfCredit): MistOrder['type'] {
  return state.orders.find(o => lc.orderIds.includes(o.id))?.type || 'garment';
}

export function LetterOfCreditLedger({ state, domain, needle, can, locked, loading, open, openLink, run, onOrder, onShipment, onClearFilter }: {
  state: MistState | undefined; domain: MistOrder['type']; needle: string; can: boolean; locked: boolean; loading: boolean;
  open: (spec: ModuleEditorSpec) => void; openLink?: (spec: ModuleEditorSpec) => void; run: RecordAttachmentRun; onOrder?: (order: MistOrder) => void; onShipment?: (id: string) => void; onClearFilter?: () => void;
}) {
  const locale = useInterfaceLanguage();
  const session = useOptionalMistSession();
  const ws = useMistWorkspace();
  const workspaceId = ws.workspace?.id ?? '';
  const canLinkReceipt = session ? session.hasPermission('invoices:reconcile') : can;
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const hiddenCounterpartyNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskLcText = React.useCallback(
    (raw?: string | null) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames) : ''),
    [hiddenCounterpartyNames],
  );
  const stripLcSearch = React.useCallback(
    (raw?: string | null) =>
      stripHiddenCounterpartyNames(raw, hiddenCounterpartyNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenCounterpartyNames, canReadCustomers, canReadSuppliers],
  );
  const hasHiddenLcText = React.useCallback(
    (raw?: string | null) =>
      Boolean(raw && hiddenCounterpartyNames.length && replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames, '__HIDDEN__') !== raw),
    [hiddenCounterpartyNames],
  );
  const claimsHidden = !session ? false : (!session.hasPermission('aftersales:read' as never) || Boolean(ws.workspace?.access?.hidden?.some(s => s.key === 'claims')));
  const displayCustomer = (raw?: string) => (canReadCustomers ? (raw || '') : (raw ? uiText('已隐藏') : ''));
  const [picked, setPicked] = React.useState<string | null>(null), [drawer, setDrawer] = React.useState(false), day = today();
  const scopeKey = `${session?.sessionKey ?? session?.user?.id ?? ''}\0${workspaceId}\0${domain}`;
  const revLock = useLcRevisionLock(scopeKey, ws.workspace?.revision, () => {
    setPicked(null);
    setDrawer(false);
  }, ws.getLiveRevision);
  const all = state ? readLetterOfCredits(state).filter(lc => lcOrderDomain(state, lc) === domain) : [];
  const rows = all.filter(lc => !needle || [lc.code, lc.lcNo, canReadCustomers ? stripLcSearch(lc.customer) : '', stripLcSearch(lc.issuingBank), stripLcSearch(lc.advisingBank), (() => { const loc = maskSupplierLocation(lc.expiryPlace, state, canReadSuppliers); return !loc || loc === '已隐藏' || loc === uiText('已隐藏') ? '' : stripLcSearch(loc); })()].filter(Boolean).join(' ').toLowerCase().includes(needle))
    .sort((a, b) => Number(safeLcStatus(a, day) !== 'active') - Number(safeLcStatus(b, day) !== 'active') || safeLcAlerts(b, day).length - safeLcAlerts(a, day).length || a.expiryDate.localeCompare(b.expiryDate));
  const selected = rows.find(lc => lc.id === picked) || all.find(lc => lc.id === picked);
  const allLcOrders = (state?.orders || []).filter(o =>
    o.type === domain
    && o.governance?.contract.paymentMethod === 'LC'
    && o.governance?.contract?.kind !== 'internal'
    && !o.replacementSource
    && o.governance?.status === 'approved'
    && o.governance?.cancellation?.status !== 'pending'
    && (!state || isOrderWritableInScope(o, state, ws.workspace?.access, session?.user?.id || ''))
  );
  const lcOrders = allLcOrders.filter(o =>
    !(state && relationHoldReason(state, { customerId: o.customerId }, !canReadCustomers))
    && !(state?.market?.relations || []).some(r => r.customerId === o.customerId && r.status === 'archived')
  );
  const ledgerPagination = useTablePagination(rows.length, `${scopeKey}\0${needle}`);

  const createSpec = (openedRevision: RevisionBox): ModuleEditorSpec => ({
    title: '登记信用证', submitLabel: '登记信用证',
    sections: [
      { id: 'lc', label: '来证', fields: ['lcNo', 'issuingBank', 'advisingBank', 'confirmed', 'availableBy', 'usanceDays'] },
      { id: 'orders', label: '对应订单', fields: lcOrders.map(o => `order:${o.id}`) },
      { id: 'amount', label: '金额与日期', fields: ['currency', 'amount', 'tolerancePct', 'issueDate', 'latestShipmentDate', 'expiryDate', 'expiryPlace', 'presentationDays'] },
      { id: 'terms', label: '条款', fields: ['partialShipment', 'transhipment', 'documentsRequired', 'note'] },
    ],
    fields: [
      field('lcNo', '信用证号'), field('issuingBank', '开证行'), field('advisingBank', '通知行', 'choice', false, BANKS), field('confirmed', '保兑信用证', 'checkbox', false),
      field('availableBy', '付款期限', 'select', true, [{ value: 'sight', label: '即期' }, { value: 'usance', label: '远期' }]), { ...field('usanceDays', '远期天数', 'number'), min:1, when:{key:'availableBy',values:['usance']} },
      ...lcOrders.map(o => field(`order:${o.id}`, `${o.code}${o.customer ? ` · ${displayCustomer(o.customer)}` : ''} · ${o.currency}`, 'checkbox', false)),
      choiceField('currency', '币种', CURRENCIES, true, true), { ...field('amount', '信用证金额', 'number'), min: 0.01, step: '0.01' }, field('tolerancePct', '金额容差 %', 'number', false),
      field('issueDate', '开证日', 'date'), field('latestShipmentDate', '最晚装运日', 'date'), field('expiryDate', '有效期', 'date'), field('expiryPlace', '到期地点', 'choice', false, LC_EXPIRY_PLACES),
      { ...field('presentationDays', '交单期（装运后天数）', 'number', false),min:1 },
      field('partialShipment', '允许分批装运', 'checkbox', false), field('transhipment', '允许转运', 'checkbox', false), field('documentsRequired', '单据要求（46A）', 'textarea', false), field('note', '备注', 'textarea', false),
    ],
    initialValues: { lcNo: '', issuingBank: '', advisingBank: '', confirmed: false, availableBy: 'sight', usanceDays: '', currency: lcOrders[0]?.currency || 'USD', amount: '', tolerancePct: '0', issueDate: day, latestShipmentDate: '', expiryDate: '', expiryPlace: '', presentationDays: '21', partialShipment: false, transhipment: false, documentsRequired: '', note: '', ...Object.fromEntries(lcOrders.map(o => [`order:${o.id}`, lcOrders.length === 1])) },
    issue: v => {
      if (!lcOrders.length) return '暂无可关联的已批准信用证订单';
      const pickedOrders = lcOrders.filter(o => v[`order:${o.id}`] === true);
      if (!pickedOrders.length) return '';
      if (new Set(pickedOrders.map(o => o.customerId)).size > 1) return '一张信用证只能对应同一客户的订单';
      const cur = text(v, 'currency').toUpperCase();
      if (cur) {
        const mismatch = pickedOrders.find(o => (o.currency || '').toUpperCase() !== cur);
        if (mismatch) return `订单 ${mismatch.code} 币种 ${mismatch.currency} 与信用证币种 ${cur} 不同`;
      }
      return '';
    },
    submit: v => {
      const availableBy = text(v, 'availableBy') as 'sight' | 'usance';
      const rawUsanceDays = num(v, 'usanceDays');
      let usanceDays: number | undefined;
      if (availableBy === 'usance') {
        if (rawUsanceDays === '') throw new Error('远期信用证须填写远期天数');
        const parsedUsanceDays = Number(rawUsanceDays);
        if (!Number.isFinite(parsedUsanceDays) || parsedUsanceDays <= 0 || !Number.isInteger(parsedUsanceDays)) {
          throw new Error('远期天数须为大于 0 的整数');
        }
        if (parsedUsanceDays > 360) {
          throw new Error('远期天数不能超过 360 天');
        }
        usanceDays = parsedUsanceDays;
      }
      const rawAmount = num(v, 'amount');
      const parsedAmount = rawAmount === '' ? NaN : Number(rawAmount);
      if (!/^\d{1,12}(\.\d{1,2})?$/.test(rawAmount) || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        throw new Error('信用证金额须为大于 0 的有效数字（最多两位小数）');
      }
      const rawTolerancePct = num(v, 'tolerancePct');
      if (rawTolerancePct !== '') {
        const parsedTolerancePct = Number(rawTolerancePct);
        if (!/^\d+$/.test(rawTolerancePct) || !Number.isInteger(parsedTolerancePct) || parsedTolerancePct < 0 || parsedTolerancePct > 10) {
          throw new Error('金额容差比例须为 0–10 的整数');
        }
      }
      const rawPresentationDays = num(v, 'presentationDays');
      if (rawPresentationDays !== '') {
        const parsedPresentationDays = Number(rawPresentationDays);
        if (!Number.isFinite(parsedPresentationDays) || parsedPresentationDays < 1 || parsedPresentationDays > 365 || !Number.isInteger(parsedPresentationDays)) {
          throw new Error('交单期须为 1–365 的整数');
        }
      }
      const nowDay = today();
      const issueDate = text(v, 'issueDate');
      const latestShipmentDate = text(v, 'latestShipmentDate');
      const expiryDate = text(v, 'expiryDate');
      if (issueDate && (!isCalendarDay(issueDate) || issueDate > nowDay)) throw new Error(!isCalendarDay(issueDate) ? '开证日格式无效' : '开证日不能晚于今日');
      if (latestShipmentDate && !isCalendarDay(latestShipmentDate)) throw new Error('最晚装运日格式无效');
      if (expiryDate && !isCalendarDay(expiryDate)) throw new Error('有效期格式无效');
      if (latestShipmentDate && issueDate && latestShipmentDate < issueDate) throw new Error('最晚装运日不能早于开证日');
      if (expiryDate && latestShipmentDate && expiryDate < latestShipmentDate) throw new Error('有效期不能早于最晚装运日');
      const pickedOrders = lcOrders.filter(o => v[`order:${o.id}`] === true);
      if (lcOrders.length > 0 && !pickedOrders.length) throw new Error('请选择信用证对应的订单');
      if (pickedOrders.length) {
        if (new Set(pickedOrders.map(o => o.customerId)).size > 1) throw new Error('一张信用证只能对应同一客户的订单');
        const currency = text(v, 'currency').toUpperCase();
        const mismatch = pickedOrders.find(o => (o.currency || '').toUpperCase() !== currency);
        if (mismatch) throw new Error(`订单 ${mismatch.code} 币种 ${mismatch.currency} 与信用证币种 ${currency} 不同`);
        const liveState = liveLinkStateRef.current.state;
        const hideCust = !liveLinkStateRef.current.canReadCustomers;
        const custId = pickedOrders[0].customerId;
        if (liveState && custId) {
          if ((liveState.market?.relations || []).some(r => r.customerId === custId && r.status === 'archived')) {
            throw new Error('目标客户已停用归档，不能登记新信用证');
          }
          const held = relationHoldReason(liveState, { customerId: custId }, hideCust);
          if (held) throw new Error(held);
        }
      }
      return revLock.runLocked(run, { type: 'lc.save', payload: { input: {
        lcNo: text(v, 'lcNo'), orderIds: pickedOrders.map(o => o.id), issuingBank: text(v, 'issuingBank'), advisingBank: text(v, 'advisingBank'), confirmed: v.confirmed === true,
        availableBy, usanceDays, currency: text(v, 'currency'), amount: rawAmount, tolerancePct: rawTolerancePct,
        issueDate, latestShipmentDate, expiryDate, expiryPlace: text(v, 'expiryPlace'), presentationDays: rawPresentationDays,
        partialShipment: v.partialShipment === true, transhipment: v.transhipment === true, documentsRequired: text(v, 'documentsRequired'), note: text(v, 'note'),
      } } }, openedRevision);
    } });
  const amendSpec = (lc: MistLetterOfCredit, openedRevision: RevisionBox): ModuleEditorSpec => {
    const docsHidden = hasHiddenLcText(lc.documentsRequired);
    return {
    title: '登记修改书', submitLabel: '登记修改', description: lc.lcNo,
    fields: [field('date', '修改书日期', 'date'), { ...field('amount', `金额（${lc.currency}）`, 'number'), min: 0.01, step: '0.01' }, field('tolerancePct', '金额容差 %', 'number'), field('latestShipmentDate', '最晚装运日', 'date'), field('expiryDate', '有效期', 'date'), field('presentationDays', '交单期（天）', 'number'), field('partialShipment', '允许分批装运', 'checkbox', false), field('transhipment', '允许转运', 'checkbox', false), ...(docsHidden ? [] : [field('documentsRequired', '单据要求', 'textarea', false)]), field('note', '修改说明', 'textarea', false)],
    initialValues: { date: day, amount: String(lc.amount), tolerancePct: String(lc.tolerancePct), latestShipmentDate: lc.latestShipmentDate, expiryDate: lc.expiryDate, presentationDays: String(lc.presentationDays), partialShipment: lc.partialShipment, transhipment: lc.transhipment, documentsRequired: docsHidden ? '' : lc.documentsRequired, note: '' },
    submit: v => {
      const live = liveLinkStateRef.current;
      const liveState = live.state;
      const liveLc = (liveState ? readLetterOfCredits(liveState).find(x => x.id === lc.id) : undefined) ?? lc;
      const liveHidden = liveState ? collectHiddenTextTokens(liveState, { canReadCustomers: live.canReadCustomers, canReadSuppliers: live.canReadSuppliers }, hiddenSideContactData(liveState, live.canReadCustomers, live.canReadSuppliers).hiddenTerms) : [];
      const liveDocsHidden = Boolean(liveLc.documentsRequired && liveHidden.length && replaceHiddenCounterpartyNames(liveLc.documentsRequired, liveHidden, '__HIDDEN__') !== liveLc.documentsRequired);
      if (docsHidden || liveDocsHidden) throw new Error('当前账号无权查看该信用证单据要求包含的保密信息，暂不可登记修改书');
      const changes: Partial<Record<LcAmendField, unknown>> = {};
      const nextAmountRaw = num(v, 'amount');
      const nextAmount = nextAmountRaw === '' ? NaN : Number(nextAmountRaw);
      if (!/^\d{1,12}(\.\d{1,2})?$/.test(nextAmountRaw) || !Number.isFinite(nextAmount) || nextAmount <= 0) throw new Error('信用证金额须为大于 0 的有效数字（最多两位小数）');
      if (nextAmount !== liveLc.amount) changes.amount = nextAmountRaw;
      const nextTolerance = num(v, 'tolerancePct');
      const nextToleranceNum = Number(nextTolerance);
      if (!/^\d+$/.test(nextTolerance) || !Number.isInteger(nextToleranceNum) || nextToleranceNum < 0 || nextToleranceNum > 10) {
        throw new Error('金额容差比例须为 0–10 的整数');
      }
      if (nextToleranceNum !== liveLc.tolerancePct) changes.tolerancePct = nextTolerance;
      const nowDay = today();
      const amendDate = text(v, 'date');
      if (!isCalendarDay(amendDate)) throw new Error('修改书日期格式无效');
      if (amendDate > nowDay) throw new Error('修改书日期不能晚于今日');
      if (liveState && liveLc.customerId) {
        if ((liveState.market?.relations || []).some(r => r.customerId === liveLc.customerId && r.status === 'archived')) {
          throw new Error('客户已停用，不能修改信用证');
        }
        const amendHeld = relationHoldReason(liveState, { customerId: liveLc.customerId }, !liveLinkStateRef.current.canReadCustomers);
        if (amendHeld) throw new Error(amendHeld);
      }
      if (liveLc.issueDate && amendDate < liveLc.issueDate) throw new Error('修改书日期不能早于开证日');
      const prevAmendDate = (liveLc.amendments || []).reduce((latest, a) => (a.date > latest ? a.date : latest), '');
      if (prevAmendDate && amendDate < prevAmendDate) throw new Error(`修改书日期不能早于前次修改书日期 ${prevAmendDate}`);
      const nextLatestShipmentDate = text(v, 'latestShipmentDate');
      const nextExpiryDate = text(v, 'expiryDate');
      if (!isCalendarDay(nextLatestShipmentDate)) throw new Error('最晚装运日格式无效');
      if (!isCalendarDay(nextExpiryDate)) throw new Error('有效期格式无效');
      if (liveLc.issueDate && nextLatestShipmentDate < liveLc.issueDate) throw new Error('最晚装运日不能早于开证日');
      if (nextExpiryDate < nextLatestShipmentDate) throw new Error('有效期不能早于最晚装运日');
      if (nextLatestShipmentDate !== liveLc.latestShipmentDate) changes.latestShipmentDate = nextLatestShipmentDate;
      if (nextExpiryDate !== liveLc.expiryDate) changes.expiryDate = nextExpiryDate;
      const nextPresentationDaysRaw = num(v, 'presentationDays');
      const nextPresentationDays = nextPresentationDaysRaw === '' ? NaN : Number(nextPresentationDaysRaw);
      if (!Number.isFinite(nextPresentationDays) || nextPresentationDays < 1 || nextPresentationDays > 365 || !Number.isInteger(nextPresentationDays)) throw new Error('交单期须为 1–365 的整数');
      if (nextPresentationDays !== liveLc.presentationDays) changes.presentationDays = nextPresentationDaysRaw;
      if ((v.partialShipment === true) !== liveLc.partialShipment) changes.partialShipment = v.partialShipment === true;
      if ((v.transhipment === true) !== liveLc.transhipment) changes.transhipment = v.transhipment === true;
      if (text(v, 'documentsRequired').trim() !== liveLc.documentsRequired) changes.documentsRequired = text(v, 'documentsRequired');
      if (!Object.keys(changes).length) throw new Error('信用证条款未发生变化');
      return revLock.runLocked(run, { type: 'lc.amend', payload: { id: lc.id, date: amendDate, changes, note: text(v, 'note') } }, openedRevision);
    } };
  };
  const isLcWritable = (lc: MistLetterOfCredit) =>
    !state || lc.orderIds.every(oid => isOrderWritableInScope(state.orders.find(o => o.id === oid), state, ws.workspace?.access, session?.user?.id || ''));
  const presentable = (lc: MistLetterOfCredit) => (state?.fulfillment.shipments || []).filter(shipment =>
    !shipment.hiddenCount
    && (!state || shipment.lines.every(l => isOrderWritableInScope(state.orders.find(o => o.id === l.orderId), state, ws.workspace?.access, session?.user?.id || '')))
    && !lcPresentationSourceProblem(lc, shipment, state ? readLetterOfCredits(state) : [])
  );
  const presentSpec = (lc: MistLetterOfCredit, openedRevision: RevisionBox): ModuleEditorSpec => {
    const availMinor = safeLcAvailableMinor(lc);
    const buildPresentableOptions = () => {
      const live = liveLinkStateRef.current;
      const liveState = live.state;
      const liveLc = (liveState ? readLetterOfCredits(liveState).find(x => x.id === lc.id) : undefined) ?? lc;
      const ships = (liveState?.fulfillment.shipments || []).filter(shipment =>
        !shipment.hiddenCount
        && (!liveState || shipment.lines.every(l => isOrderWritableInScope(liveState.orders.find(o => o.id === l.orderId), liveState, live.access, live.userId)))
        && !lcPresentationSourceProblem(liveLc, shipment, liveState ? readLetterOfCredits(liveState) : []),
      );
      const liveHidden = liveState ? collectHiddenTextTokens(liveState, { canReadCustomers: live.canReadCustomers, canReadSuppliers: live.canReadSuppliers }, hiddenSideContactData(liveState, live.canReadCustomers, live.canReadSuppliers).hiddenTerms) : [];
      const maskLivePort = (raw?: string | null) => {
        const loc = maskSupplierLocation(raw, liveState, live.canReadSuppliers);
        return loc ? replaceHiddenCounterpartyNames(loc, liveHidden) : '';
      };
      return [emptyOption, ...ships.map(s => ({ value: s.id, label: `${s.code} · ${maskLivePort(s.portOfLoading)} → ${maskLivePort(s.portOfDischarge)}`, preserveLabel: true }))];
    };
    const safeDocsReq = hasHiddenLcText(lc.documentsRequired) ? '' : lc.documentsRequired;
    return {
    title: '登记交单', submitLabel: '登记交单', description: `${lc.lcNo} · 可用余额 ${availMinor === null ? '—' : money(availMinor / 100, lc.currency)}`,
    fields: [{ ...field('shipmentId', '出运', 'select', true, buildPresentableOptions()), optionsOf: () => buildPresentableOptions() }, field('shipmentDate', '装运日（运输单据日）', 'date'), field('presentedAt', '交单日', 'date'), { ...field('amount', `交单金额（${lc.currency}）`, 'number'), min: 0.01, step: '0.01' }, field('documents', '提交单据', 'textarea'), field('discrepancies', '已知不符点', 'textarea', false)],
    initialValues: (() => { const only = presentable(lc).length === 1 ? presentable(lc)[0] : undefined, issued = only ? (state?.fulfillment.documents || []).filter(d => d.shipmentId === only.id && d.status === 'issued') : [];
      return { shipmentId: only?.id || '', shipmentDate: day, presentedAt: day, amount: '', documents: issued.length ? issued.map(d => `${DOCUMENT_TYPE_LABEL[d.type]} ${d.number}`).join('\n') + (safeDocsReq ? `\n—\n${safeDocsReq}` : '') : safeDocsReq, discrepancies: '' }; })(),
    submit: v => {
      const nowDay = today();
      const shipmentDate = text(v, 'shipmentDate');
      const presentedAt = text(v, 'presentedAt');
      if (!isCalendarDay(shipmentDate)) throw new Error('装运日格式无效');
      if (!isCalendarDay(presentedAt)) throw new Error('交单日格式无效');
      if (presentedAt > nowDay) throw new Error('交单日不能晚于今日');
      if (presentedAt < shipmentDate) throw new Error('交单日不能早于装运日');
      const rawAmount = num(v, 'amount');
      if (!/^\d{1,12}(\.\d{1,2})?$/.test(rawAmount) || !(Number(rawAmount) > 0)) {
        throw new Error('交单金额须为大于零、最多两位小数的金额');
      }
      const live = liveLinkStateRef.current;
      const liveState = live.state;
      const liveLc = (liveState ? readLetterOfCredits(liveState).find(x => x.id === lc.id) : undefined) ?? lc;
      if (liveState && liveLc.customerId) {
        if ((liveState.market?.relations || []).some(r => r.customerId === liveLc.customerId && r.status === 'archived')) {
          throw new Error('客户已停用，不能办理信用证交单');
        }
        const presentHeld = relationHoldReason(liveState, { customerId: liveLc.customerId }, !live.canReadCustomers);
        if (presentHeld) throw new Error(presentHeld);
      }
      const shipmentId = text(v, 'shipmentId');
      if (liveState) {
        const liveShip = (liveState.fulfillment.shipments || []).find(s => s.id === shipmentId);
        if (!liveShip || liveShip.hiddenCount || !liveShip.lines.every(l => isOrderWritableInScope(liveState.orders.find(o => o.id === l.orderId), liveState, live.access, live.userId))) {
          throw new Error('所选出运当前不可用于本次交单，请重新选择');
        }
        const sourceProblem = lcPresentationSourceProblem(liveLc, liveShip, readLetterOfCredits(liveState));
        if (sourceProblem) throw new Error(sourceProblem.message);
      }
      const liveAvailMinor = safeLcAvailableMinor(liveLc);
      if (liveAvailMinor === null) {
        throw new Error('信用证金额数据异常，暂不可登记交单');
      }
      if (mistMoneyMinor(Number(rawAmount)) > liveAvailMinor) {
        throw new Error('交单金额不能超过信用证可用余额');
      }
      return revLock.runLocked(run, { type: 'lc.present', payload: { id: lc.id, shipmentId, shipmentDate, presentedAt, amount: rawAmount, documents: text(v, 'documents'), discrepancies: text(v, 'discrepancies') } }, openedRevision);
    } };
  };
  const resultSpec = (lc: MistLetterOfCredit, p: MistLcPresentation, openedRevision: RevisionBox): ModuleEditorSpec => {
    const hideDiscrepancies = hasHiddenLcText(p.discrepancies);
    return {
    title: `登记第 ${p.no} 次交单审单结果`, submitLabel: '登记结果', description: `${p.shipmentCode} · ${money(p.amount, lc.currency)} · 交单日 ${p.presentedAt} · 承付或拒付后不可修改`,
    fields: [field('result', '银行结论', 'select', true, (['complying', 'discrepant', 'honoured', 'refused'] as const).map(value => ({ value, label: LC_RESULT_LABEL[value] }))), field('date', '银行通知日', 'date'), field('discrepancies', '不符点', 'textarea', false), { ...field('honouredAmount', `承付金额（${lc.currency}）`, 'number', false), min: 0.01, step: '0.01', hint: '留空按交单金额' }, field('note', '银行通知摘要', 'textarea', false)],
    initialValues: { result: p.result === 'pending' ? 'complying' : 'honoured', date: day, discrepancies: hideDiscrepancies ? '' : p.discrepancies, honouredAmount: '', note: '' },
    submit: v => {
      const nowDay = today();
      const noticeDate = text(v, 'date');
      if (!isCalendarDay(noticeDate)) throw new Error('银行通知日格式无效');
      if (noticeDate > nowDay) throw new Error('银行通知日不能晚于今日');
      const live = liveLinkStateRef.current;
      const liveState = live.state;
      const liveLc = (liveState ? readLetterOfCredits(liveState).find(x => x.id === lc.id) : undefined) ?? lc;
      const liveRow = liveLc.presentations.find(x => x.id === p.id) ?? p;
      const liveHidden = liveState ? collectHiddenTextTokens(liveState, { canReadCustomers: live.canReadCustomers, canReadSuppliers: live.canReadSuppliers }, hiddenSideContactData(liveState, live.canReadCustomers, live.canReadSuppliers).hiddenTerms) : [];
      const liveHideDiscrepancies = hideDiscrepancies || Boolean(liveRow.discrepancies && liveHidden.length && replaceHiddenCounterpartyNames(liveRow.discrepancies, liveHidden, '__HIDDEN__') !== liveRow.discrepancies);
      if (liveRow.presentedAt && noticeDate < liveRow.presentedAt) throw new Error('银行通知日不能早于交单日');
      const earliestPriorDate = [liveRow.resultAt || '', liveRow.discrepancyAction?.date || ''].filter(Boolean).sort().at(-1) || '';
      if (earliestPriorDate && noticeDate < earliestPriorDate) throw new Error(`银行通知日不能早于前序审单或不符点处理日期 ${earliestPriorDate}`);
      const nextResult = text(v, 'result') as Exclude<LcPresentationResult, 'pending'>;
      const rawHonouredAmount = num(v, 'honouredAmount');
      if (rawHonouredAmount !== '') {
        if (!/^\d{1,12}(\.\d{1,2})?$/.test(rawHonouredAmount)) {
          throw new Error(nextResult === 'honoured' ? '承付金额须为大于零、最多两位小数的金额' : '承付金额须为非负、最多两位小数的金额');
        }
        const parsedHonouredAmount = Number(rawHonouredAmount);
        if (nextResult === 'honoured' && !(parsedHonouredAmount > 0)) {
          throw new Error('承付金额须为大于零、最多两位小数的金额');
        }
        if (nextResult === 'honoured') {
          let honouredMinor: number;
          let presentationMinor: number;
          try {
            honouredMinor = mistMoneyMinor(parsedHonouredAmount);
            presentationMinor = mistMoneyMinor(p.amount);
          } catch {
            throw new Error('承付金额或交单金额数据异常');
          }
          if (honouredMinor > presentationMinor) {
            throw new Error('承付金额不能超过交单金额');
          }
        }
      }
      return revLock.runLocked(run, { type: 'lc.presentation.result', payload: { id: lc.id, presentationId: p.id, result: nextResult, date: text(v, 'date'), discrepancies: text(v, 'discrepancies') || (liveHideDiscrepancies ? liveRow.discrepancies : ''), honouredAmount: rawHonouredAmount, note: text(v, 'note') } }, openedRevision);
    } };
  };
  const cancelSpec = (lc: MistLetterOfCredit, openedRevision: RevisionBox): ModuleEditorSpec => ({
    title: '注销信用证', submitLabel: '注销', submitVariant: 'danger', description: `${lc.lcNo} · 注销后不能再修改或交单；已承付记录保留。`,
    fields: [field('date', '注销日', 'date'), field('reason', '注销原因', 'textarea')], initialValues: { date: today(), reason: '' },
    submit: v => {
      const nowDay = today();
      const cancelDate = text(v, 'date');
      if (!isCalendarDay(cancelDate)) throw new Error('注销日格式无效');
      if (cancelDate > nowDay) throw new Error('注销日不能晚于今日');
      const liveState = liveLinkStateRef.current.state;
      const liveLc = (liveState ? readLetterOfCredits(liveState).find(x => x.id === lc.id) : undefined) ?? lc;
      if (liveLc.cancelled) throw new Error('信用证已注销');
      if (liveLc.presentations.some(x => x.result === 'pending' || x.result === 'complying' || x.result === 'discrepant')) {
        throw new Error('还有未承付或未拒付的交单，不能注销');
      }
      const earliestCancelDate = [
        liveLc.issueDate,
        ...(liveLc.amendments || []).map(a => a.date),
        ...(liveLc.presentations || []).flatMap(x => [x.presentedAt, x.resultAt || '', x.discrepancyAction?.date || '']),
      ].filter(Boolean).sort().at(-1) || '';
      if (earliestCancelDate && cancelDate < earliestCancelDate) {
        throw new Error(`注销日不能早于 ${earliestCancelDate}`);
      }
      return revLock.runLocked(run, { type: 'lc.cancel', payload: { id: lc.id, date: cancelDate, reason: text(v, 'reason') } }, openedRevision);
    } });

  const columns: Column<MistLetterOfCredit>[] = [
    { key: 'lc', header: '信用证', width: 'minmax(160px,1.4fr)', render: lc => <div className="mist-col" style={{ gap: 2 }}><Mono>{lc.lcNo}</Mono><small className="mist-muted">{lc.code} · {maskLcText(lc.issuingBank)}</small></div> },
    { key: 'customer', header: '客户 / 订单', width: 'minmax(150px,1.3fr)', hideOnMobile: true, render: lc => <div className="mist-col" style={{ gap: 2 }}><span>{displayCustomer(lc.customer)}</span><small className="mist-muted">{lc.orderIds.map(id => state?.orders.find(o => o.id === id)?.code || uiText('订单不可用')).join(locale === 'en-US' ? ', ' : '、')}</small></div> },
    { key: 'amount', header: '金额 / 可用', width: 'minmax(140px,1.2fr)', align: 'right', render: lc => { const availMinor = safeLcAvailableMinor(lc); return <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span>{money(lc.amount, lc.currency)}{lc.tolerancePct ? ` ±${lc.tolerancePct}%` : ''}</span><small className="mist-muted">{uiText("可用 ")}{availMinor === null ? '—' : money(availMinor / 100, lc.currency)}</small></div>; } },
    { key: 'dates', header: '最晚装运 / 有效期', width: '140px', hideOnMobile: true, render: lc => <div className="mist-col" style={{ gap: 2 }}><span>{lc.latestShipmentDate}</span><small className="mist-muted">{uiText("有效至 ")}{lc.expiryDate}</small></div> },
    { key: 'status', header: '状态', width: 'minmax(130px,1.2fr)', render: lc => { const st = safeLcStatus(lc, day); const alerts = safeLcAlerts(lc, day); return <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}><Pill tone={st ? STATUS_TONE[st] : 'bad'}>{st ? uiText(LC_STATUS_LABEL[st]) : uiText('金额数据异常')}</Pill>{alerts.map(a => <small key={a} className="mist-tone-bad">{uiText(a)}</small>)}</div>; } },
  ];
  const isRowScoped = Array.isArray(ws.workspace?.access?.manageableCustomerIds);
  const partialReceiptIds = new Set((state?.partialReceipts ?? []).map(r => r.id));
  const linkedReceiptIds = state ? lcLinkedReceiptIds(state) : new Set<string>();
  const liveLinkStateRef = React.useRef({ state, canLinkReceipt, canReadCustomers, canReadSuppliers, claimsHidden, isRowScoped, partialReceiptIds, linkedReceiptIds, access: ws.workspace?.access, userId: session?.user?.id || '' });
  liveLinkStateRef.current = { state, canLinkReceipt, canReadCustomers, canReadSuppliers, claimsHidden, isRowScoped, partialReceiptIds, linkedReceiptIds, access: ws.workspace?.access, userId: session?.user?.id || '' };
  const buildLinkReceiptOptions = (lcId: string, presentationId: string) => {
    const live = liveLinkStateRef.current;
    if (!live.state || !live.canLinkReceipt) return [emptyOption];
    const liveLc = readLetterOfCredits(live.state).find(x => x.id === lcId);
    const livePres = liveLc?.presentations?.find(x => x.id === presentationId);
    if (!liveLc || !livePres) return [emptyOption];
    const showPayer = live.canReadCustomers && live.canReadSuppliers && !live.claimsHidden;
    const rowsForLink = (live.state.receipts || []).filter(r => {
      if (r.currency !== liveLc.currency || (livePres.receiptIds || []).includes(r.id) || live.linkedReceiptIds.has(r.id)) return false;
      if (live.isRowScoped && (r.remaining > 0 || live.partialReceiptIds.has(r.id))) return false;
      try {
        return rebateReceiptUsedMinor(live.state!, r.id) <= 0 && claimRecoveryReceiptUsedMinor(live.state!, r.id) <= 0;
      } catch {
        return false;
      }
    });
    return [emptyOption, ...rowsForLink.map(r => ({ value: r.id, label: `${r.code} · ${showPayer ? r.payer : uiText('已隐藏')} · ${r.amount} ${r.currency} · ${r.date}`, preserveLabel: true }))];
  };
  const openReceiptLink = openLink ?? open;
  const actionSpec = (lc: MistLetterOfCredit, p: MistLcPresentation, openedRevision: RevisionBox): ModuleEditorSpec => ({ title: `第 ${p.no} 次交单 · 不符点处理`, submitLabel: '登记', fields: [field('kind', '处理方式', 'select', true, [{ value: 'waiverRequested', label: '请申请人接受不符点' }, { value: 'corrected', label: '更正单据重新交单' }, { value: 'collection', label: '改为托收' }]), field('date', '处理日', 'date'), field('note', '处理说明', 'textarea')], initialValues: { kind: p.discrepancyAction?.kind || 'waiverRequested', date: today(), note: '' }, submit: v => {
    const nowDay = today();
    const kind = text(v, 'kind') as 'waiverRequested' | 'corrected' | 'collection';
    const actionDate = text(v, 'date');
    if (!isCalendarDay(actionDate)) throw new Error('处理日格式无效');
    if (actionDate > nowDay) throw new Error('处理日不能晚于今日');
    const liveState = liveLinkStateRef.current.state;
    const liveLc = (liveState ? readLetterOfCredits(liveState).find(x => x.id === lc.id) : undefined) ?? lc;
    if (liveLc.cancelled) throw new Error('信用证已取消，不能登记不符点处理');
    const liveRow = liveLc.presentations.find(x => x.id === p.id) ?? p;
    if (liveRow.result !== 'discrepant') throw new Error('当前交单状态不是不符点，不能登记不符点处理');
    const earliest = liveRow.resultAt || liveRow.presentedAt;
    if (earliest && actionDate < earliest) throw new Error(`处理日不能早于不符点通知日 ${earliest}`);
    if (kind === 'corrected') {
      if (liveLc.expiryDate && actionDate > liveLc.expiryDate) throw new Error('信用证已过有效期，不能重新交单');
      if (liveRow.deadline && actionDate > liveRow.deadline) throw new Error(`已过交单期截止 ${liveRow.deadline}，不能更正重交`);
    }
    return revLock.runLocked(run, { type: 'lc.discrepancy.action', payload: { id: lc.id, presentationId: p.id, kind, date: actionDate, note: text(v, 'note') } }, openedRevision);
  } });
  const linkSpec = (lc: MistLetterOfCredit, p: MistLcPresentation, openedRevision: RevisionBox): ModuleEditorSpec => ({ title: `第 ${p.no} 次交单 · 关联到账`, submitLabel: '关联', fields: [{ ...field('receiptId', '到账流水', 'select', true, buildLinkReceiptOptions(lc.id, p.id)), optionsOf: () => buildLinkReceiptOptions(lc.id, p.id) }], initialValues: { receiptId: '' }, submit: v => {
    const live = liveLinkStateRef.current;
    if (!live.canLinkReceipt) throw new Error('当前账号没有关联到账权限');
    const liveState = live.state;
    const liveLc = (liveState ? readLetterOfCredits(liveState).find(x => x.id === lc.id) : undefined) ?? lc;
    if (liveState && !liveLc.orderIds.every(oid => isOrderWritableInScope(liveState.orders.find(o => o.id === oid), liveState, live.access, live.userId))) {
      throw new Error('该信用证不在当前账号可操作范围内');
    }
    const receiptId = text(v, 'receiptId');
    const liveOpts = buildLinkReceiptOptions(lc.id, p.id);
    if (!receiptId || !liveOpts.some(o => o.value === receiptId)) throw new Error('所选到账流水当前不可用于关联，请重新选择');
    return revLock.runLocked(run, { type: 'lc.receipt.link', payload: { id: lc.id, presentationId: p.id, receiptId } }, openedRevision);
  } });
  const selectedLcWritable = selected ? isLcWritable(selected) : false;
  const detail = selected && state ? <LcDetail lc={selected} state={state} day={day} can={can && selectedLcWritable} canLinkReceipt={canLinkReceipt && selectedLcWritable} canReadCustomers={canReadCustomers} canReadSuppliers={canReadSuppliers} maskText={maskLcText} amendBlocked={hasHiddenLcText(selected.documentsRequired)} locked={locked} run={run} onShipment={onShipment}
      onAmend={() => open(amendSpec(selected, revLock.captureBox()))} onPresent={() => open(presentSpec(selected, revLock.captureBox()))} onResult={p => open(resultSpec(selected, p, revLock.captureBox()))} onCancel={() => open(cancelSpec(selected, revLock.captureBox()))} onAction={p => open(actionSpec(selected, p, revLock.captureBox()))} onLink={p => openReceiptLink(linkSpec(selected, p, revLock.captureBox()))} presentable={presentable(selected).length} />
    : <EmptyState icon={Landmark} title={uiText("选择信用证")} compact />;
  const partials = (state?.partialLettersOfCredit ?? []).filter(lc => lc.orderIds.some(id => state?.orders.some(order => order.id === id && order.type === domain)) && (!needle || [lc.code, lc.lcNo, canReadCustomers ? stripLcSearch(lc.customer) : ''].filter(Boolean).join(' ').toLowerCase().includes(needle)));
  const covered = (o: MistOrder) => [...all, ...partials].filter(lc => !lc.cancelled && lc.orderIds.includes(o.id));
  const missing = allLcOrders.filter(o => !covered(o).length && o.governance?.status === 'approved');

  return <>
    {missing.length > 0 && <div className="mist-section"><Banner variant="status" tone="warn" title={ui`未登记来证 · ${missing.length}`} preserveTitle preserveText>{missing.map(o => o.code).join(locale === 'en-US' ? ', ' : '、')}</Banner></div>}
    <ListDetail drawerOpen={drawer && !!selected} onDrawerClose={() => setDrawer(false)} drawerTitle={selected ? `${selected.lcNo}${selected.customer ? ` · ${displayCustomer(selected.customer)}` : ''}` : uiText('信用证详情')} preserveDrawerTitle={!!selected} drawerSub={selected ? (() => { const st = safeLcStatus(selected, day); return st ? uiText(LC_STATUS_LABEL[st]) : uiText('金额数据异常'); })() : undefined} preserveDrawerSub={!!selected}
      list={<Card>
        <CardHeader title={ui`信用证台账 · ${all.length}`} tools={can ? <Button variant={selected ? undefined : 'primary'} icon={Plus} disabled={locked || !lcOrders.length} title={uiText(lcOrders.length ? undefined : '当前无合同约定以信用证付款的订单')} data-ai-guide="customs.lc-create" data-ai-guide-label={uiText("登记信用证")} data-ai-sensitive="false" onClick={() => open(createSpec(revLock.captureBox()))}>{uiText("登记信用证")}</Button> : undefined} />
        <DataTable ariaLabel={uiText("信用证台账")} loading={loading} rows={rows.slice(ledgerPagination.start, ledgerPagination.end)} rowKey={lc => lc.id} selectedKey={selected?.id} density="comfy" onRowClick={lc => { setPicked(lc.id); setDrawer(true); }} columns={columns}
          empty={needle && all.length ? <EmptyState icon={SearchX} title={uiText("没有符合条件的信用证")} description={uiText("换个关键词试试。")} action={onClearFilter ? <Button onClick={onClearFilter}>{uiText("清除筛选")}</Button> : undefined} /> : <EmptyState icon={Landmark} title={uiText(domain === 'fabric' ? '还没有登记面料信用证' : '还没有登记成衣信用证')} description={!lcOrders.length ? uiText('当前无合同约定以信用证付款的订单') : undefined} />}
          footer={ledgerPagination.pages > 1 ? <Pagination page={ledgerPagination.currentPage} pages={ledgerPagination.pages} onChange={ledgerPagination.setPage} /> : undefined} />
      </Card>}
      detail={detail} />
    {partials.length > 0 && <div className="mist-section"><Card><CardHeader title={uiText('部分可见信用证')} /><div className="mist-card-body mist-col" role="list" aria-label={uiText('部分可见信用证')}>{partials.map(lc=><div className="mist-row" data-wrap="" role="listitem" key={lc.id}><Mono preserve>{lc.lcNo}</Mono><span>{displayCustomer(lc.customer)}</span><span className="mist-spacer"/><span>{uiText('另含其他范围业务')}</span></div>)}</div></Card></div>}
    <ExportedOrders orders={allLcOrders} scopeKey={scopeKey} covered={covered} onOrder={onOrder} canReadCustomers={canReadCustomers} maskText={maskLcText} />
  </>;
}

function ExportedOrders({ orders, scopeKey = '', covered, onOrder, canReadCustomers = true, maskText = s => s || '' }: { orders: MistOrder[]; scopeKey?: string; covered: (o: MistOrder) => Array<{lcNo:string}>; onOrder?: (o: MistOrder) => void; canReadCustomers?: boolean; maskText?: (raw?: string | null) => string }) {
  const locale = useInterfaceLanguage();
  const pagination = useTablePagination(orders.length, scopeKey);
  if (!orders.length) return null;
  return <div className="mist-section"><Card>
    <CardHeader title={uiText("信用证付款订单")} />
    <DataTable ariaLabel={uiText("信用证付款订单")} rows={orders.slice(pagination.start, pagination.end)} rowKey={o => o.id} onRowClick={onOrder} columns={[
      { key: 'order', header: '订单', width: 'minmax(150px,1.2fr)', render: o => <div className="mist-col" style={{ gap: 2 }}><Mono preserve>{o.code}</Mono><small className="mist-muted">{canReadCustomers ? o.customer : (o.customer ? uiText('已隐藏') : '')}</small></div> },
      { key: 'note', header: '合同付款约定', width: 'minmax(160px,1.6fr)', hideOnMobile: true, render: o => o.governance?.contract.paymentNote ? <span>{maskText(o.governance.contract.paymentNote)}</span> : <span className="mist-muted">{uiText("合同未写明信用证条款")}</span> },
      { key: 'due', header: '订单交期', width: '110px', hideOnMobile: true, render: o => o.due || uiText('未定') },
      { key: 'lc', header: '来证', width: 'minmax(140px,1.2fr)', render: o => { const list = covered(o); return list.length ? <span>{list.map(lc => lc.lcNo).join(locale === 'en-US' ? ', ' : '、')}</span> : <span className="mist-tone-bad">{uiText("未登记来证")}</span>; } },
    ]} footer={pagination.pages > 1 ? <Pagination page={pagination.currentPage} pages={pagination.pages} onChange={pagination.setPage} /> : undefined} />
  </Card></div>;
}

function LcDetail({ lc, state, day, can, canLinkReceipt, canReadCustomers = true, canReadSuppliers = true, maskText = s => s || '', amendBlocked = false, locked, run, presentable, onShipment, onAmend, onPresent, onResult, onCancel, onAction, onLink }: {
  lc: MistLetterOfCredit; state: MistState; day: string; can: boolean; canLinkReceipt: boolean; canReadCustomers?: boolean; canReadSuppliers?: boolean; maskText?: (raw?: string | null) => string; amendBlocked?: boolean; locked: boolean; run: RecordAttachmentRun; presentable: number;
  onShipment?: (id: string) => void; onAmend: () => void; onPresent: () => void; onResult: (p: MistLcPresentation) => void; onCancel: () => void; onAction: (p: MistLcPresentation) => void; onLink: (p: MistLcPresentation) => void;
}) {
  const locale = useInterfaceLanguage();
  const attachFiles=useRecordAttachment(run);
  const status = safeLcStatus(lc, day), alerts = safeLcAlerts(lc, day), availMinor = safeLcAvailableMinor(lc), available = availMinor === null ? null : availMinor / 100, cancelled = !!lc.cancelled;
  const openPresentations = lc.presentations.some(p => !final(p));
  return <DetailBody data-lc-detail={lc.id} heading={<div><span className="mist-mono mist-muted">{lc.code}</span><div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{lc.lcNo}</div></div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={status ? STATUS_TONE[status] : 'bad'}>{status ? uiText(LC_STATUS_LABEL[status]) : uiText('金额数据异常')}</Pill><Pill>{lc.availableBy === 'sight' ? uiText('即期') : (lc.usanceDays != null && Number.isFinite(lc.usanceDays) && lc.usanceDays > 0 ? ui`远期 ${lc.usanceDays} 天` : uiText('远期'))}</Pill><Pill tone={lc.confirmed?"accent":"neutral"}>{uiText(lc.confirmed?"保兑":"未保兑")}</Pill></div>
    {alerts.length > 0 && <Banner variant="notice" tone="warn" title={uiText("需要关注")} preserveText>{alerts.map(uiText).join(locale === 'en-US' ? '; ' : '；')}</Banner>}
    {lc.cancelled && <Banner variant="status" tone="neutral" title={ui`已于 ${lc.cancelled.date} 注销`} preserveTitle preserveText>{maskText(lc.cancelled.reason)}</Banner>}
    {can && <ActionBar busy={locked} actions={[
      { label: '登记交单', icon: Send, onClick: onPresent, primary: true, sensitive: false, reason: cancelled ? '信用证已注销' : available === null ? '金额数据异常' : available <= 0 ? '可用余额为零' : !presentable ? '须实际出运且含本证下可交单货物' : false },
      { label: '登记修改书', icon: FilePen, onClick: onAmend, sensitive: false, reason: cancelled ? '信用证已注销' : amendBlocked ? '当前账号无权查看该信用证单据要求包含的保密信息，暂不可修改' : false },
      { label: '注销信用证', icon: Ban, danger: true, sensitive: false, onClick: onCancel, reason: cancelled ? '信用证已注销' : openPresentations ? '还有未承付或未拒付的交单' : false, hidden: cancelled },
    ] as ReasonedAction[]} />}
    <Facts items={[
      { label: '客户', value: canReadCustomers ? lc.customer : (lc.customer ? uiText('已隐藏') : '') },
      { label: '对应订单', value: lc.orderIds.map(id => state.orders.find(o => o.id === id)?.code || uiText('订单不可用')).join(locale === 'en-US' ? ', ' : '、') },
      { label: '开证行', value: maskText(lc.issuingBank) },
      { label: '通知行', value: maskText(lc.advisingBank) || uiText('未填写') },
      { label: '金额', value: `${money(lc.amount, lc.currency)}${lc.tolerancePct ? (locale === 'en-US' ? ` (±${lc.tolerancePct}%)` : `（±${lc.tolerancePct}%）`) : ''}` },
      { label: '可用余额', value: available === null ? '—' : money(available, lc.currency) },
      { label: '开证日', value: lc.issueDate },
      { label: '最晚装运日', value: lc.latestShipmentDate },
      { label: '有效期', value: `${lc.expiryDate}${lc.expiryPlace ? ` · ${maskText(maskSupplierLocation(lc.expiryPlace, state, canReadSuppliers))}` : ''}` },
      { label: '交单期', value: ui`装运后 ${lc.presentationDays} 天内，且在有效期内` },
      { label: '分批装运', value: yes(lc.partialShipment) },
      { label: '转运', value: yes(lc.transhipment) },
    ]} />
    {lc.documentsRequired && <p className="mist-sub" style={{ whiteSpace: 'pre-wrap' }}>{uiText("单据要求：")}{maskText(lc.documentsRequired)}</p>}
    {lc.note && <p className="mist-sub">{uiText("来证备注：")}{maskText(lc.note)}</p>}
    <DetailBlock title={ui`交单 · ${lc.presentations.length}`}>
      {lc.presentations.length ? <DataTable ariaLabel={ui`${lc.lcNo} 交单记录`} rows={[...lc.presentations].reverse()} rowKey={p => p.id} columns={[
        { key: 'no', header: '交单', render: p => <div className="mist-col" style={{ gap: 2 }}>{onShipment ? <TextLink onClick={() => onShipment(p.shipmentId)}>{ui`第 ${p.no} 次 · ${p.shipmentCode}`}</TextLink> : <span>{ui`第 ${p.no} 次 · ${p.shipmentCode}`}</span>}<small className="mist-muted">{ui`装运 ${p.shipmentDate} · 交单 ${p.presentedAt}（截止 ${p.deadline}）`}</small></div> },
        { key: 'amount', header: '金额', align: 'right', render: p => <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}><span>{money(p.amount, lc.currency)}</span>{p.honouredAmount !== undefined && <small className="mist-muted">{uiText("承付 ")}{money(p.honouredAmount, lc.currency)}</small>}</div> },
        { key: 'result', header: '结果', render: p => {
          const action = p.discrepancyAction ? <small>{uiText({ waiverRequested: '已请申请人接受', corrected: '已更正重交', collection: '改为托收' }[p.discrepancyAction.kind])} · {p.discrepancyAction.date}</small> : null;
          const receipts = p.receiptIds?.length ? <small>{p.receiptIds.map(id => state.receipts.find(r => r.id === id)?.code || uiText('水单不可用')).join(locale === 'en-US' ? ', ' : '、')}</small> : null;
          return <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}><Pill tone={RESULT_TONE[p.result]}>{uiText(LC_RESULT_LABEL[p.result])}</Pill>{p.autoDiscrepancies.map(d => <small key={d} className="mist-tone-bad">{uiText(d)}</small>)}{p.discrepancies && <small className="mist-muted">{uiText("不符点：")}{maskText(p.discrepancies)}</small>}{p.resultNote && <small className="mist-muted">{maskText(p.resultNote)}</small>}{action}{receipts}</div>;
        } },
        ...(can || canLinkReceipt ? [{ key: 'act', header: '', align: 'right' as const, render: (p: MistLcPresentation) => <span className="mist-row" style={{ justifyContent: 'flex-end' }}>
          {can && !final(p) && <Button size="sm" icon={Stamp} disabled={locked} title={locked ? uiText('正在保存，请稍候') : undefined} aria-label={ui`登记第 ${p.no} 次交单审单结果`} data-ai-sensitive="false" onClick={() => onResult(p)}>{uiText("审单结果")}</Button>}
          {can && p.result === 'discrepant' && <Button size="sm" disabled={locked} title={locked ? uiText('正在保存，请稍候') : undefined} data-ai-sensitive="false" onClick={() => onAction(p)}>{uiText(p.discrepancyAction ? '更新处理' : '不符点处理')}</Button>}
          {canLinkReceipt && p.result === 'honoured' && <Button size="sm" disabled={locked} title={locked ? uiText('正在保存，请稍候') : undefined} data-ai-sensitive="false" onClick={() => onLink(p)}>{uiText('关联到账')}</Button>}
        </span> }] : []),
      ]} /> : <span className="mist-note">{uiText("尚未交单")}</span>}
    </DetailBlock>
    <DetailBlock title={ui`修改记录 · ${lc.amendments.length}`}>
      {lc.amendments.length ? <div className="mist-col">{[...lc.amendments].reverse().map(a => <div key={a.no} className="mist-col" style={{ gap: 2 }}><span>{ui`第 ${a.no} 次修改 · ${a.date}`}</span>{a.changes.map(ch => <small key={ch.field} className="mist-muted">{uiText(ch.label)}{locale === 'en-US' ? ': ' : '：'}{maskText(ch.from)} → {maskText(ch.to)}</small>)}{a.note && <small className="mist-muted">{maskText(a.note)}</small>}</div>)}</div> : <span className="mist-note">{uiText("暂无修改")}</span>}
    </DetailBlock>
    <DetailBlock title={uiText("附件")}><RecordFiles key={lc.id} ids={lc.fileIds} onAttach={can && !cancelled ? added=>attachFiles(root=>readLetterOfCredits(root).find(row=>row.id===lc.id),(current,fileIds)=>({type:'lc.files',payload:{id:current.id,fileIds}}),added) : undefined} /></DetailBlock>
    <DetailBlock title={uiText("记录")}><Events entity={['letterOfCredit', 'customs']} id={lc.id} /></DetailBlock>
  </DetailBody>;
}
