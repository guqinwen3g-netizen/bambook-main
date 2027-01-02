import {recoveryOtherFulfilledMinor,type ClaimRecoverySettlement} from '../../../../../server/src/shared/mistClaimRecoveryReceipts';
import { interfaceLocale, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { uiText, ui, uiUnit } from '../../../../../services/interfaceLanguage';
import {businessNow} from '../../runtime/businessClock';
import {businessWhen,RecordDisclosure} from './pageKit';
/** 售后索赔协同：通知相关人员 → 质检核实（工厂参与）→ 客户处置（原审批）→ 两笔账（客户 / 工厂追偿）→ 两边都落实才结束。 */
import React from 'react';
import { Banner, Button, Card, CardHeader, Checklist, DataTable, Facts, Pill, type Tone } from '../../../../../components/mist';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { platformCreditRemaining,platformBusinessDate, type PlatformClaim, type PlatformCommand } from '../../../../../server/src/shared/mistPlatform';
import { CLAIM_LOCATION_LABEL, CLAIM_METHOD_LABEL, CLAIM_RECOVERY_LABEL, CLAIM_RESULT_LABEL, claimLedger, currentClaimVerification, type ClaimGoodsLocation, type ClaimRecovery, type ClaimRecoveryMethod, type ClaimVerifyResult } from '../../../../../server/src/shared/mistClaimCoordination';
import { billRequestedUnpaidMinor, payableBills, recoveryDeductedMinor, supplierDeductions } from '../../../../../server/src/shared/mistPayables';
import { mistMoneyMinor, rebateReceiptUsedMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { lcReceiptLinkedTo } from '../../../../../server/src/shared/mistLetterOfCredit';
import { orderFundingNonCustomerReceiptLimit } from '../../../../../server/src/shared/mistOrderFunding';
import type { ModuleEditorSpec, ModuleField, ModuleValues } from './ModuleWorkbench';
import { CONTACT_CHANNELS, CURRENCIES, UNITS, localizedUnitOptions } from '../../runtime/tradeOptions';
import { useOptionalMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import { isRevisionConflictError } from './useRevisionLock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

const RECOVERY_TONE: Record<ClaimRecovery['state'], Tone> = { Negotiating: 'warn', Agreed: 'accent', Settled: 'ok', Waived: 'neutral', Withdrawn: 'neutral' };
const RESULT_TONE: Record<ClaimVerifyResult, Tone> = { confirmed: 'bad', partial: 'warn', notConfirmed: 'ok' };
const f = (key: string, label: string, type: ModuleField['type'] = 'text', extra: Partial<ModuleField> = {}): ModuleField => ({ key, label, type, required: true, ...extra });
const s = (v: ModuleValues, k: string) => String(v[k] ?? '').trim();
const n = (v: ModuleValues, k: string) => Number(v[k]);
const money = (value: number | null, currency: string) => value === null ? uiText('币种不同，不自动换算') : new Intl.NumberFormat(interfaceLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value) + ' ' + currency;
const when = businessWhen;

type ClaimCoordinationPerm = 'write' | 'qc' | 'finance' | 'approve';
export type ClaimCoordinationEditorSpec = ModuleEditorSpec & { requiresSuppliersRead?: boolean };
type Props = {
  claim: PlatformClaim; state: MistState; actorId?: string; busy: boolean;
  can: { write: boolean; qc: boolean; finance: boolean; approve: boolean };
  command: (command: PlatformCommand, options?: { expectedRevision?: number }) => Promise<unknown>; openEditor: (spec: ModuleEditorSpec, perm?: ClaimCoordinationPerm) => void;
  /** 打开应付（“从货款中扣”由财务在应付里按票据登记扣款）。 */
  onPayables?: (recovery: ClaimRecovery) => void; onReceipt?:(id:string)=>void;
};

/** 默认工厂：订单生产分支上登记的工厂，名称在供应商档案中唯一时才预选。 */
export function claimDefaultSupplierId(state: MistState, claim: PlatformClaim) {
  const suppliers = state.market?.suppliers ?? [], names = [...new Set(state.productions.filter(p => p.orderId === claim.orderId && !p.closed).map(p => p.factory))];
  const matches = suppliers.filter(row => names.includes(row.name));
  return matches.length === 1 ? matches[0].id : '';
}

export function ClaimCoordinationPanel({ claim, state, actorId, busy, can, command, openEditor, onPayables,onReceipt }: Props) {
  const locale = useInterfaceLanguage();
  const workspaceCtx = useOptionalMistWorkspace();
  const sessionCtx = useOptionalMistSession();
  const canReadSuppliers = !sessionCtx || sessionCtx.hasPermission('suppliers:read');
  const canReadCustomers = !sessionCtx || sessionCtx.hasPermission('relations:read');
  const stateRef = React.useRef(state);
  stateRef.current = state;
  const canReadSuppliersRef = React.useRef(canReadSuppliers);
  canReadSuppliersRef.current = canReadSuppliers;
  const canReadCustomersRef = React.useRef(canReadCustomers);
  canReadCustomersRef.current = canReadCustomers;
  const canRef = React.useRef(can);
  canRef.current = can;
  const actorIdRef = React.useRef(actorId);
  actorIdRef.current = actorId;
  const hiddenCounterpartyNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskText = (raw?: string) => (raw && hiddenCounterpartyNames.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames) : raw || '');
  const bankAccountsHiddenRef = React.useRef(Boolean(workspaceCtx?.workspace?.access?.hidden?.some(item => item.key === 'bankAccounts')));
  bankAccountsHiddenRef.current = Boolean(workspaceCtx?.workspace?.access?.hidden?.some(item => item.key === 'bankAccounts'));
  const maskSupplier = (name?: string) => (canReadSuppliers ? (name || '—') : uiText('已隐藏'));
  const workspaceId = workspaceCtx?.workspace?.id ?? '';
  const sessionScope = `${sessionCtx?.sessionKey ?? ''}\0${sessionCtx?.user?.id ?? ''}`;
  const workspaceScope = `${sessionScope}\0${workspaceId}`;
  const workspaceRevision = validRevision(workspaceCtx?.workspace?.revision);
  const scopeKey = JSON.stringify([workspaceScope, claim.id]);
  const liveRef = React.useRef(true);
  const scopeEpochRef = React.useRef(0);
  const activeScopeRef = React.useRef(scopeKey);
  const activeWorkspaceScopeRef = React.useRef(workspaceScope);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  React.useLayoutEffect(() => {
    if (activeWorkspaceScopeRef.current !== workspaceScope) {
      activeWorkspaceScopeRef.current = workspaceScope;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
    }
    if (activeScopeRef.current !== scopeKey) {
      scopeEpochRef.current += 1;
      activeScopeRef.current = scopeKey;
    }
  }, [workspaceScope, scopeKey]);
  React.useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
    };
  }, []);
  const maxRev = (a?: number, b?: number) => {
    const g = validRevision(a), p = validRevision(b);
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };
  const liveRevision = () => {
    const liveWs = maxRev(workspaceCtx?.getLiveRevision?.(), workspaceRevision);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = liveWs !== undefined && fromReceipt !== undefined
      ? Math.max(liveWs, fromReceipt)
      : (fromReceipt ?? liveWs);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const noteReceiptRevision = (result: unknown, usedRevision: number | undefined) => {
    if (usedRevision === undefined && workspaceRevision === undefined) return;
    const rev = validRevision((result as { revision?: unknown } | null)?.revision);
    if (rev !== undefined) {
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined
        ? rev
        : Math.max(lastReceiptRevisionRef.current, rev);
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined
        ? usedRevision
        : Math.max(consumedRevisionRef.current, usedRevision);
    }
  };
  const openLockedEditor = (perm: ClaimCoordinationPerm, build: (submit: (cmd: PlatformCommand) => Promise<unknown>) => ModuleEditorSpec) => {
    let openedRevision = liveRevision();
    const epoch = scopeEpochRef.current;
    const scope = activeScopeRef.current;
    const submit = (cmd: PlatformCommand) => {
      const pending = openedRevision !== undefined ? command(cmd, { expectedRevision: openedRevision }) : command(cmd);
      return Promise.resolve(pending).then(
        result => {
          if (liveRef.current && scopeEpochRef.current === epoch && activeScopeRef.current === scope) {
            noteReceiptRevision(result, openedRevision);
          }
          return result;
        },
        err => {
          if (liveRef.current && scopeEpochRef.current === epoch && activeScopeRef.current === scope && isRevisionConflictError(err)) {
            consumedRevisionRef.current = undefined;
            const refreshed = maxRev(workspaceCtx?.getLiveRevision?.(), liveRevision());
            if (refreshed !== undefined) openedRevision = refreshed;
          }
          throw err;
        },
      );
    };
    openEditor(build(submit), perm);
  };
  const open = !['Closed', 'Cancelled'].includes(claim.state);
  const co = claim.coordination, notice = co?.notices.at(-1), check = currentClaimVerification(claim);
  const fallbackCurrency = state.invoices.find(i => i.id === claim.invoiceId)?.currency ?? state.orders.find(order => order.id === claim.orderId)?.currency ?? '';
  let ledger: ReturnType<typeof claimLedger> | null = null;
  let ledgerError = '';
  try {
    ledger = claimLedger(state, claim, { creditsOpen: (state.platform?.credits ?? []).some(note => note.claimId === claim.id && platformCreditRemaining(state, note.id) > 0) });
  } catch (err) {
    ledgerError = err instanceof Error ? err.message : '数量缺失或无效';
  }
  const ledgerCurrency = ledger?.currency ?? fallbackCurrency;
  const recoveries = co?.recoveries ?? [], suppliers = canReadSuppliers ? (state.market?.suppliers ?? []).map(row => ({ value: row.id, label: row.name + (row.status === 'active' ? '' : locale === 'en-US' ? ` (${uiText(row.status === 'paused' ? '已暂停' : '已停用')})` : '（' + (row.status === 'paused' ? '已暂停' : '已停用') + '）'), preserveLabel: true })) : [];
  const defaultSupplier = claimDefaultSupplierId(state, claim);
  const approved = claim.dispositions.filter(d => ['approved', 'Executed'].includes(d.state) && !d.supersededById).length;
  const customerMoney=claim.dispositions.some(row=>['Allowance','ReturnRefund'].includes(row.kind)&&!row.supersededById);
  const executed = claim.dispositions.some(d => d.state === 'Executed' && !d.supersededById);
  const hasRecovery = ledger ? ledger.hasRecovery : recoveries.some(r => r.state !== 'Withdrawn');
  const steps = [
    { label: '通知', done: !!notice, note: notice ? undefined : uiText('待通知') },
    { label: '质检核实', done: !!check, note: check ? uiText(CLAIM_RESULT_LABEL[check.result]) : uiText('待核实'), noteTone: !check && claim.dispositions.length ? 'bad' as const : undefined },
    { label: '处置审批', done: approved > 0, note: approved ? `${approved} ${uiText('条已批准')}` : uiText('尚无已批准方案') },
    ledger
      ? { label: '对客处理', done: ledger.customerSettled, note: ledger.customerSettled ? uiText(executed ? customerMoney ? '已执行并结清' : '已完成' : '处置未采用') : ledger.customerMoneyOpen ? uiText('款项待结清') : ledger.customerGoodsOpen ? uiText('货物待处理') : claim.dispositions.length ? uiText('还有方案待审批或待执行') : '—' }
      : { label: '对客处理', done: false, note: '—' },
    ...(hasRecovery ? [{ label: '工厂补偿', done: ledger ? !ledger.recoveryOpen : false, note: ledger ? uiText(ledger.recoveryOpen ? '还在等工厂' : '已落实或已批准放弃') : '—' }] : []),
  ];

  const notify = () => {
    if (!canReadSuppliers) return;
    openLockedEditor('write', submit => ({
    title: '记录通知',
    requiresSuppliersRead: true,
    fields: [f('supplierId', '相关工厂', 'select', { options: suppliers }), f('factoryChannel', '联系渠道', 'choice', { options: CONTACT_CHANNELS }), f('note', '备注', 'textarea', { required: false })],
    initialValues: { supplierId: notice?.supplierId ?? defaultSupplier, factoryChannel: '', note: '' }, submitLabel: '记录并通知',
    submit: v => { if (!canReadSuppliersRef.current) throw new Error('需要供应商档案查看权限'); return submit({ type: 'platform.claim.notify', payload: { id: claim.id, supplierId: s(v, 'supplierId'), factoryChannel: s(v, 'factoryChannel'), note: s(v, 'note') } }); },
  }) as ClaimCoordinationEditorSpec);
  };
  const verify = () => openLockedEditor('qc', submit => ({
    title: '记录质检核实',
    fields: [
      f('result', '核实结论', 'select', { options: (Object.keys(CLAIM_RESULT_LABEL) as ClaimVerifyResult[]).map(k => ({ value: k, label: CLAIM_RESULT_LABEL[k] })) }),
      f('scope', '影响范围', 'textarea'), f('affectedQuantity', '影响数量', 'number', { min: 0, step: '0.0001' }), f('unit', '单位', 'choice', { required: false, optionsOf: () => localizedUnitOptions(UNITS) }),
      f('goodsLocation', '货物位置', 'select', { options: (Object.keys(CLAIM_LOCATION_LABEL) as ClaimGoodsLocation[]).map(k => ({ value: k, label: CLAIM_LOCATION_LABEL[k] })) }),
      f('mitigation', '减损措施', 'textarea', { required: false }), f('factoryResponse', '工厂回复', 'textarea', { required: false }),
      f('safety', '涉及安全隐患（需评估停售或召回）', 'checkbox', { required: false }),
    ],
    initialValues: { result: check?.result ?? '', scope: check?.scope ?? '', affectedQuantity: check?.affectedQuantity ?? '', unit: check?.unit ?? '件', goodsLocation: check?.goodsLocation ?? '', mitigation: check?.mitigation ?? '', factoryResponse: check?.factoryResponse ?? '', safety: check?.safety ?? false },
    submitLabel: '保存核实结论',
    submit: v => submit({ type: 'platform.claim.verify', payload: { id: claim.id, result: s(v, 'result') as ClaimVerifyResult, scope: s(v, 'scope'), affectedQuantity: n(v, 'affectedQuantity'), unit: s(v, 'unit'), goodsLocation: s(v, 'goodsLocation') as ClaimGoodsLocation, mitigation: s(v, 'mitigation'), factoryResponse: s(v, 'factoryResponse'), safety: v.safety === true || v.safety === 'true', fileIds: [] } }),
  }));
  const parseMoneyMinor2 = (v: ModuleValues, key: string, label: string): number => {
    const raw = String(v[key] ?? '').trim();
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(raw)) throw new Error(`${label}须为大于 0 的有效数字（最多两位小数）`);
    const minor = mistMoneyMinor(Number(raw));
    if (!(minor > 0)) throw new Error(`${label}须大于 0`);
    return minor;
  };
  const openRecovery = () => {
    if (!canReadSuppliers) return;
    openLockedEditor('write', submit => ({
    title: '向工厂追偿',
    requiresSuppliersRead: true,
    fields: [f('supplierId', '追偿工厂', 'select', { options: suppliers }), f('currency', '币种', 'choice', { options: CURRENCIES, strict: true }), f('requested', '追偿金额', 'number', { min: 0.01, step: '0.01' }), f('basis', '追偿依据', 'textarea')],
    initialValues: { supplierId: notice?.supplierId ?? defaultSupplier, currency: ledgerCurrency || 'USD', requested: '', basis: check ? '质检核实：' + CLAIM_RESULT_LABEL[check.result] + ' · ' + check.scope : '' }, submitLabel: '提出追偿',
    submit: v => {
      if (!canReadSuppliersRef.current) throw new Error('需要供应商档案查看权限');
      const requestedMinor = parseMoneyMinor2(v, 'requested', '追偿金额');
      return submit({ type: 'platform.claim.recovery.open', payload: { claimId: claim.id, supplierId: s(v, 'supplierId'), currency: s(v, 'currency'), requested: requestedMinor / 100, basis: s(v, 'basis') } });
    },
  }) as ClaimCoordinationEditorSpec);
  };
  const agree = (r: ClaimRecovery) => openLockedEditor('write', submit => {
    const canReduceRecoveryLive = () => canRef.current.approve && !!actorIdRef.current && r.createdById !== actorIdRef.current;
    const initialCanReduce = canReduceRecoveryLive();
    const requestedMinor = mistMoneyMinor(r.requested);
    return {
      title: '工厂确认',
      fields: [
        f('agreed', '工厂同意承担的金额（' + r.currency + '）', 'number', {
          min: initialCanReduce ? 0.01 : r.requested,
          step: '0.01',
          validate: val => {
            const raw = String(val ?? '').trim();
            if (!raw) return undefined;
            if (!/^\d{1,12}(\.\d{1,2})?$/.test(raw)) return '金额须为大于 0 的有效数字（最多两位小数）';
            const minor = mistMoneyMinor(Number(raw));
            if (!(minor > 0)) return '金额须大于 0';
            if (!canReduceRecoveryLive() && minor < requestedMinor) {
              return '低于提出追偿额的调减须由他人以索赔审批权限确认';
            }
            return undefined;
          },
        }),
        f('method', '补偿方式', 'select', { options: (Object.keys(CLAIM_METHOD_LABEL) as ClaimRecoveryMethod[]).map(k => ({ value: k, label: CLAIM_METHOD_LABEL[k] })) }),
        f('note', '确认依据', 'textarea'),
      ],
      initialValues: { agreed: '', method: '', note: '' }, submitLabel: '保存',
      submit: v => {
        const agreedMinor = parseMoneyMinor2(v, 'agreed', '工厂同意承担金额');
        if (!canReduceRecoveryLive() && agreedMinor < requestedMinor) {
          throw new Error('低于提出追偿额的调减须由他人以索赔审批权限确认');
        }
        return submit({ type: 'platform.claim.recovery.agree', payload: { id: r.id, agreed: agreedMinor / 100, method: s(v, 'method') as ClaimRecoveryMethod, note: s(v, 'note') } });
      },
    };
  });
  /** 已在应付中从货款扣的金额（未冲回）；数据异常时返回 null，避免误导显示为 0.00。 */
  const deducted = (r: ClaimRecovery): number | null => { try { return recoveryDeductedMinor(state, r.id) / 100; } catch { return null; } };
  const safeMinor = (value: number | undefined): number | null => {
    if (value === undefined) return 0;
    try { return mistMoneyMinor(value); } catch { return null; }
  };
  const safeRemainingMinor = (r: ClaimRecovery): number | null => {
    const agreed = safeMinor(r.agreed);
    if (agreed === null) return null;
    try { return Math.max(0, agreed - recoveryDeductedMinor(state, r.id) - recoveryOtherFulfilledMinor(r)); } catch { return null; }
  };
  /** 这家工厂同币种还有可扣的未付票据吗（未作废、未暂挂、未付扣除待付申请后仍有余额）。 */
  const deductRoom = (r: ClaimRecovery) => {
    try {
      return payableBills(state, '').some(b => {
        if (b.supplierId !== r.supplierId || b.currency !== r.currency || b.status === 'void' || b.held) return false;
        try { return mistMoneyMinor(b.open) - billRequestedUnpaidMinor(state, b.id) > 0; } catch { return false; }
      });
    } catch { return false; }
  };
  const switchToPayment = (r: ClaimRecovery) => {
    const ded = deducted(r), rem = safeRemainingMinor(r);
    openLockedEditor('write', submit => ({
      title: '改为工厂付款', description: `${uiText('已扣')} ${ded === null ? '—' : money(ded, r.currency)} · ${uiText('待收')} ${rem === null ? '—' : money(rem / 100, r.currency)}`, preserveDescription: true,
      fields: [f('reason', '变更依据', 'textarea')], initialValues: { reason: '' }, submitLabel: '确认改为工厂付款',
      submit: v => submit({ type: 'platform.claim.recovery.method', payload: { id: r.id, method: 'payment', reason: s(v, 'reason') } } as PlatformCommand),
    }));
  };
  const safeFulfilledMinor = (r: ClaimRecovery): number | null => {
    const settled = safeMinor(r.settled);
    if (settled === null) return null;
    try { return Math.max(settled, recoveryDeductedMinor(state, r.id) + recoveryOtherFulfilledMinor(r)); } catch { return null; }
  };
  const settle=(r:ClaimRecovery)=>{
    const cash=r.method==='payment'||r.method==='mixed',rem=safeRemainingMinor(r);
    if(rem===null)return;
    const left=rem/100;
    const receiptOptions = () => {
      const liveState = stateRef.current;
      const today = platformBusinessDate(businessNow());
      const hasVisibleBankAccounts = !bankAccountsHiddenRef.current || (liveState.bankAccounts?.length ?? 0) > 0;
      const showPayer = canReadCustomersRef.current && canReadSuppliersRef.current;
      const eligibleReceipts = liveState.receipts.flatMap(row => {
        if (row.currency !== r.currency || row.date > today || !row.accountId) return [];
        if (lcReceiptLinkedTo(liveState, row.id)) return [];
        if (rebateReceiptUsedMinor(liveState, row.id) > 0) return [];
        if (hasVisibleBankAccounts) {
          const account = liveState.bankAccounts?.find(item => item.id === row.accountId);
          if (!account || account.closed || account.currency !== row.currency) return [];
        }
        try {
          const limit = orderFundingNonCustomerReceiptLimit(liveState, row.id);
          return limit > 0 ? [{ row, limit }] : [];
        } catch {
          return [];
        }
      });
      return [
        { value: '', label: eligibleReceipts.length ? '请选择' : '暂无可对应到账' },
        ...eligibleReceipts.map(({ row, limit }) => ({
          value: row.id,
          label: row.code + ' · ' + (showPayer ? row.payer : uiText('已隐藏')) + ' · ' + money(limit, row.currency),
          preserveLabel: true,
        })),
      ];
    };
    openLockedEditor('finance', submit => ({title:cash?'对应工厂到账':'落实补偿',description:`${maskSupplier(r.supplierName)} · ${uiText('待落实')} ${money(left,r.currency)}`,preserveDescription:true,
      fields:cash?[f('receiptId','对应到账','select',{options:receiptOptions(),optionsOf:receiptOptions}),f('amount','本次对应金额','number',{min:0.01,max:left,step:'0.01'}),f('payerBasis','付款方关系依据','textarea',{required:false})]:[f('amount','本次落实金额','number',{min:0.01,max:left,step:'0.01'}),f('date','落实日期','date'),f('reference','补偿凭据')],
      initialValues:(cash?{receiptId:'',amount:'',payerBasis:''}:{amount:'',date:platformBusinessDate(businessNow()),reference:''}) as ModuleValues,submitLabel:cash?'确认对应':'确认落实',
      submit:v=>{
        const amountMinor = parseMoneyMinor2(v, 'amount', cash ? '本次对应金额' : '本次落实金额');
        const liveState = stateRef.current;
        const liveClaim = liveState.platform.claims.find(c => c.id === claim.id);
        const liveRec = liveClaim?.coordination?.recoveries?.find(item => item.id === r.id) ?? r;
        let liveRem = rem;
        try {
          if (typeof liveRec.agreed !== 'number' || !Number.isFinite(liveRec.agreed)) {
            throw new Error('追偿确认金额无效，请刷新核对');
          }
          const liveAgreed = mistMoneyMinor(liveRec.agreed);
          liveRem = Math.max(0, liveAgreed - recoveryDeductedMinor(liveState, liveRec.id) - recoveryOtherFulfilledMinor(liveRec));
        } catch (err) {
          throw err instanceof Error && err.message === '追偿确认金额无效，请刷新核对'
            ? err
            : new Error('追偿待落实余额校验失败，请刷新核对');
        }
        if (amountMinor > liveRem) throw new Error('本次金额不能超过追偿待落实余额');
        if (cash) {
          const receiptId = s(v, 'receiptId');
          let limitMinor: number;
          try {
            const limit = orderFundingNonCustomerReceiptLimit(liveState, receiptId);
            limitMinor = mistMoneyMinor(limit);
          } catch {
            throw new Error('所选到账可用额度不可用，请重新核对');
          }
          if (!(limitMinor > 0) || amountMinor > limitMinor) throw new Error('本次对应金额超过所选到账可用额度');
          return submit({type:'platform.claim.recovery.receipt.allocate',payload:{id:r.id,receiptId,amount:amountMinor/100,...(s(v,'payerBasis')?{payerBasis:s(v,'payerBasis')}: {})}});
        }
        const settleDate = s(v, 'date');
        if (!isCalendarDay(settleDate) || settleDate > platformBusinessDate(businessNow())) {
          throw new Error('落实日期不能晚于今天');
        }
        return submit({type:'platform.claim.recovery.settle',payload:{id:r.id,amount:amountMinor/100,date:settleDate,reference:s(v,'reference')}});
      },
    }));
  };
  const reverse=(r:ClaimRecovery,entry:ClaimRecoverySettlement)=>openLockedEditor('finance',submit=>({title:'冲回对应',description:(entry.receiptCode||maskText(entry.reference))+' · '+money(entry.amount,entry.currency),preserveDescription:true,fields:[f('reason','冲回原因','textarea')],initialValues:{reason:''},submitLabel:'确认冲回',submit:v=>submit({type:'platform.claim.recovery.settlement.reverse',payload:{id:r.id,settlementId:entry.id,reason:s(v,'reason')}})}));
  const withdraw = (r: ClaimRecovery) => openLockedEditor('write', submit => ({
    title: '撤回追偿', description: maskSupplier(r.supplierName) + ' · ' + money(r.requested, r.currency), preserveDescription: true, fields: [f('reason', '撤回原因', 'textarea')], initialValues: { reason: '' }, submitLabel: '撤回',
    submit: v => submit({ type: 'platform.claim.recovery.withdraw', payload: { id: r.id, reason: s(v, 'reason') } } as PlatformCommand),
  }));
  const waive = (r: ClaimRecovery) => openLockedEditor('approve', submit => ({
    title: '放弃追偿', fields: [f('reason', '放弃的原因', 'textarea')], initialValues: { reason: '' }, submitLabel: '批准放弃',
    submit: v => submit({ type: 'platform.claim.recovery.waive', payload: { id: r.id, reason: s(v, 'reason') } }),
  }));

  return <>
    {check?.safety && <Banner tone="bad" title={uiText("涉及安全隐患")}>{uiText("不能只谈折扣；需负责人单独评估停售或召回。")}</Banner>}
    {open && !check && claim.dispositions.length > 0 && <Banner tone="warn" title={uiText("质检尚未核实")}>{uiText("紧急情况可以先采取保护措施，但责任和金额要等事实核实后再定。")}</Banner>}
    {ledgerError && <Banner tone="warn" title={uiText("操作未完成")}>{ledgerError}</Banner>}
    {open && ledger?.customerSettled && ledger.recoveryOpen && <Banner tone="warn" title={uiText("客户这边已解决，但还在等工厂补偿")}>{uiText("工厂补偿落实或经负责人批准放弃后，案件才能关闭。")}</Banner>}
    <Card>
      <CardHeader title={uiText("处理进度")} tools={<div className="mist-row">
        {can.write && open && <Button disabled={busy || !canReadSuppliers} title={!canReadSuppliers ? uiText('需要供应商档案查看权限') : undefined} data-ai-sensitive="false" onClick={() => { if (canReadSuppliers) notify(); }}>{uiText(notice ? '再次通知' : '记录通知')}</Button>}
        {can.qc && open && <Button disabled={busy} data-ai-sensitive="false" onClick={verify}>{uiText(check ? '更新质检核实' : '记录质检核实')}</Button>}
      </div>} />
      <div className="mist-card-body"><Checklist items={steps} /></div>
    </Card>
    {(notice || check) && <Card>
      <CardHeader title={uiText("通知与核实")} />
      <div className="mist-card-body">
        <Facts cols={3} items={[
          ...(notice ? [{ label: '相关工厂', value: maskSupplier(notice.supplierName) }, { label: '通知方式', value: notice.factoryChannel + ' · ' + notice.by }, { label: '备注', value: maskText(notice.note || notice.internalNote) || '—' }] : []),
          ...(!check ? [] : [
          { label: '质检结论', value: <Pill tone={RESULT_TONE[check.result]}>{uiText(CLAIM_RESULT_LABEL[check.result])}</Pill> },
          { label: '影响范围', value: maskText(check.scope) + (check.affectedQuantity ? ' · ' + check.affectedQuantity + (uiUnit(check.unit) ? ' ' + uiUnit(check.unit) : '') : '') },
          { label: '货物位置', value: uiText(CLAIM_LOCATION_LABEL[check.goodsLocation]) },
          { label: '减损办法', value: maskText(check.mitigation) || '—' }, { label: '工厂回复', value: maskText(check.factoryResponse) || '—' }, { label: '核实人', value: check.by + ' · ' + when(check.at) },
          ]),
        ]} />
      </div>
    </Card>}
    {!customerMoney&&!recoveries.length&&can.write&&open&&<div className="mist-row"><Button disabled={busy || !canReadSuppliers} title={!canReadSuppliers ? uiText('需要供应商档案查看权限') : undefined} data-ai-sensitive="false" onClick={() => { if (canReadSuppliers) openRecovery(); }}>{uiText("向工厂追偿")}</Button></div>}
    {(customerMoney||recoveries.length>0)&&<Card>
      <CardHeader title={uiText(customerMoney?"两笔账":"工厂补偿")} tools={can.write && open ? <Button disabled={busy || !canReadSuppliers} title={!canReadSuppliers ? uiText('需要供应商档案查看权限') : undefined} data-ai-sensitive="false" onClick={() => { if (canReadSuppliers) openRecovery(); }}>{uiText("向工厂追偿")}</Button> : undefined} />
      <div className="mist-card-body">
        {customerMoney&&<Facts cols={3} items={[
          { label: '对客户（已批准）', value: ledger ? money(ledger.customer, ledger.currency) + (ledger.customerPending ? ` · ${ui`另有 ${money(ledger.customerPending, ledger.currency)} 待批`}` : '') : '—' },
          { label: '工厂同意承担', value: ledger ? (ledger.hasRecovery ? money(ledger.recoveryAgreed, ledger.currency) + (ledger.recoverySettled ? ` · ${uiText('已落实')} ${money(ledger.recoverySettled, ledger.currency)}` : '') : uiText('尚未提出')) : '—' },
          { label: '公司自担', value: ledger ? money(ledger.companyLoss, ledger.currency) : '—' },
        ]} />}
        {recoveries.length > 0 && <DataTable ariaLabel={uiText("工厂追偿")} rows={recoveries} rowKey={r => r.id} columns={[
          { key: 'supplier', header: '工厂', preserveCell: true, render: r => maskSupplier(r.supplierName) },
          { key: 'requested', header: '提出', align: 'right', render: r => money(r.requested, r.currency) },
          { key: 'agreed', header: '工厂同意', align: 'right', render: r => r.agreed === undefined ? '—' : safeMinor(r.agreed) === null ? '—' : money(r.agreed, r.currency) + (r.method ? ' · ' + uiText(CLAIM_METHOD_LABEL[r.method]) : '') },
          { key: 'state', header: '状态', render: r => { const fm = safeFulfilledMinor(r); return <Pill tone={RECOVERY_TONE[r.state]}>{uiText(r.state==='Agreed'&&fm!==null&&fm>0?'部分落实':CLAIM_RECOVERY_LABEL[r.state])}</Pill>; } },
          { key: 'note', header: '依据 / 凭据', render: r => { const fm = safeFulfilledMinor(r), rm = safeRemainingMinor(r), ded = deducted(r); return <div className="mist-col"><span>{maskText(r.settledRef || r.waiveReason || r.agreedNote || r.basis)}</span>{fm!==null&&fm>0&&<span className="mist-note">{uiText('已落实 ')}{money(fm/100,r.currency)} · {uiText('未落实 ')}{rm===null?'—':money(rm/100,r.currency)}</span>}{(r.method === 'deduction' || r.method === 'mixed' || ded === null || ded > 0) && r.state === 'Agreed' && <span className="mist-note">{uiText("已从货款扣 ")}{ded === null ? '—' : money(ded, r.currency)}{uiText(" / 同意 ")}{r.agreed === undefined || safeMinor(r.agreed) === null ? '—' : money(r.agreed, r.currency)}{supplierDeductions(state).some(d => d.recoveryId === r.id && !d.reversed) ? ' · ' + supplierDeductions(state).filter(d => d.recoveryId === r.id && !d.reversed).map(d => d.code + ' ' + d.billCode).join(locale === 'en-US' ? ', ' : '、') : ''}</span>}{!!r.settlements?.length&&<RecordDisclosure title={uiText('落实记录')}><div className="mist-col">{r.settlements.map(entry=><div key={entry.id} className="mist-col"><div className="mist-row"><span>{entry.receiptCode||maskText(entry.reference)}</span><span>{money(entry.amount,entry.currency)}</span>{entry.reversed?<Pill tone="neutral">{uiText('已冲回')}</Pill>:can.finance&&open&&!['Waived','Withdrawn'].includes(r.state)?<Button size="sm" variant="quiet" disabled={busy} data-ai-sensitive="false" onClick={()=>reverse(r,entry)}>{uiText('冲回对应')}</Button>:null}{entry.receiptId&&onReceipt&&<Button size="sm" variant="quiet" data-ai-sensitive="false" onClick={()=>onReceipt(entry.receiptId!)}>{uiText('查看到账')}</Button>}</div><span className="mist-note">{entry.date} · {entry.by} · {maskText(entry.reference)}{entry.reversed?' · '+maskText(entry.reversed.reason):''}</span></div>)}</div></RecordDisclosure>}</div>; } },
          { key: 'actions', header: '操作', width: 'minmax(180px, 1.4fr)', render: r => { const rm = safeRemainingMinor(r); return <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {can.write && open && r.state === 'Negotiating' && <Button variant="quiet" disabled={busy} data-ai-sensitive="false" onClick={() => agree(r)}>{uiText("记录工厂同意")}</Button>}
            {can.finance && open && r.state === 'Agreed' && r.method !== 'deduction' && <Button variant="quiet" disabled={busy || rm === null} data-ai-sensitive="false" onClick={() => settle(r)}>{uiText(r.method==='payment'||r.method==='mixed'?'对应到账':'登记实际落实')}</Button>}
            {open && r.state === 'Agreed' && r.method === 'deduction' && <Pill tone="neutral">{uiText("待财务扣款")}</Pill>}
            {open && r.state === 'Agreed' && (r.method === 'deduction' || r.method === 'mixed') && onPayables && deductRoom(r) && <Button variant="quiet" disabled={busy} data-ai-sensitive="false" onClick={() => onPayables(r)}>{uiText("去应付扣款")}</Button>}
            {open && r.state === 'Agreed' && (r.method === 'deduction' || r.method === 'mixed') && !deductRoom(r) && <span className="mist-note">{uiText("暂无可扣余额")}</span>}
            {can.write && open && r.state === 'Agreed' && (r.method === 'deduction' || r.method === 'mixed') && rm !== null && rm > 0 && <Button variant="quiet" disabled={busy} data-ai-sensitive="false" onClick={() => switchToPayment(r)}>{uiText("改为工厂付款")}</Button>}
            {can.write && open && r.state === 'Negotiating' && !!actorId && r.createdById === actorId && <Button variant="quiet" disabled={busy} data-ai-sensitive="false" onClick={() => withdraw(r)}>{uiText("撤回")}</Button>}
            {can.approve && open && ['Negotiating', 'Agreed'].includes(r.state) && !!actorId && r.createdById !== actorId && <Button variant="quiet" disabled={busy} data-ai-sensitive="false" onClick={() => waive(r)}>{uiText("批准放弃")}</Button>}
          </div>; } },
        ]} />}
      </div>
    </Card>}
  </>;
}
