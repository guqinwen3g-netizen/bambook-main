import React from 'react';
import { uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Banner, Button, Dialog, Facts, Field, FormGrid, Segmented, Select, TextInput } from '../../../../../components/mist';
import type { MistCommand, MistOrder, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { isActiveMistInvoice, lineAmountMinor, mistMoneyMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { lineShipLimit, lineShipmentFacts } from '../../../../../server/src/shared/mistOrderClosure';
import { DOMESTIC_VAT_RATES, domesticInvoiceEligibleOrders, domesticInvoiceTaxSplit, isDomesticShipment } from '../../../../../server/src/shared/mistDomesticTrade';
import { relationHoldReason } from '../../../../../server/src/shared/mistRelationHold';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { businessDate, businessToday } from '../../runtime/businessClock';
import { fmt } from '../../data';
import { useUnsavedGuard } from './useUnsavedGuard';
import { useMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import { isOrderWritableInScope } from './PricingPage';

export type DomesticInvoiceIssueCommand = Extract<MistCommand, { type: 'finance.domesticInvoice.issue' }>;

export type DomesticInvoiceDialogProps = {
  open: boolean;
  state: MistState;
  busy?: boolean;
  inFlight?: boolean;
  failure?: string;
  initialOrderId?: string;
  initialShipmentId?: string;
  onClose: () => void;
  onSubmit: (command: DomesticInvoiceIssueCommand) => Promise<void> | void;
};

const r4 = (v: number) => Math.round(v * 10000) / 10000;

export function orderRemainingMinor(state: MistState, order: MistOrder): number | null {
  try {
    const contract = order.governance?.contract;
    const cap = state.orderLines
      .filter(line => line.orderId === order.id)
      .reduce((sum, line) => {
        const planned = lineShipmentFacts(state, line.id).planned;
        const limit = lineShipLimit(line, contract).limit;
        if (
          !Number.isFinite(planned) || !Number.isFinite(limit) || !Number.isFinite(line.qty) || !Number.isFinite(line.price)
          || planned < 0 || limit < 0 || line.qty < 0 || line.price < 0
        ) {
          throw new Error('Invalid order line quantity or price');
        }
        const qty = r4(Math.max(line.qty, Math.min(planned, limit)));
        return sum + BigInt(lineAmountMinor(qty, line.price));
      }, BigInt(0));
    const invoiced = state.invoices
      .filter(inv => inv.orderId === order.id && isActiveMistInvoice(inv))
      .reduce((sum, inv) => sum + BigInt(mistMoneyMinor(inv.amount)), BigInt(0));
    const diff = cap - invoiced;
    if (diff <= BigInt(0)) return 0;
    if (diff > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(diff);
  } catch {
    return null;
  }
}

function domesticInvoiceSnapshot(values: {
  orderId: string;
  shipmentId: string;
  amountText: string;
  vatRate: number;
  due: string;
  issuedAt: string;
  vatInvoiceNo: string;
  note: string;
}) {
  return JSON.stringify([
    values.orderId,
    values.shipmentId,
    values.amountText,
    values.vatRate,
    values.due,
    values.issuedAt,
    values.vatInvoiceNo,
    values.note,
  ]);
}

/** 纯内销国内含税发票开具弹窗（不要求 CI/PL 或出口报关放行）。 */
export function DomesticInvoiceDialog({
  open,
  state,
  busy = false,
  inFlight,
  failure = '',
  initialOrderId = '',
  initialShipmentId = '',
  onClose,
  onSubmit,
}: DomesticInvoiceDialogProps) {
  useInterfaceLanguage();
  const { workspace, pending, pendingCreate } = useMistWorkspace();
  const hasPending = Boolean(pending || pendingCreate);
  const session = useOptionalMistSession();
  const canIssueInvoice = session ? session.hasPermission('invoices:write') : true;
  const canIssueInvoiceRef = React.useRef(canIssueInvoice);
  canIssueInvoiceRef.current = canIssueInvoice;
  const workspaceId = workspace?.id ?? '';
  const meUserId = session?.user?.id || '';
  const sessionScope = `${session?.sessionKey || ''}:${session?.user?.id || ''}`;
  const isOrderWritable = React.useCallback(
    (order: MistOrder | undefined): boolean => Boolean(order && isOrderWritableInScope(order, state, workspace?.access, meUserId)),
    [state, workspace?.access, meUserId],
  );
  const isDomesticShipmentWritable = React.useCallback(
    (s: MistState['fulfillment']['shipments'][number]): boolean =>
      !s.hiddenCount &&
      s.state !== 'cancelled' &&
      isDomesticShipment(state, s) &&
      s.lines.length > 0 &&
      s.lines.every(l => isOrderWritable(state.orders.find(o => o.id === l.orderId))),
    [state, isOrderWritable],
  );
  const orders = React.useMemo(
    () => domesticInvoiceEligibleOrders(state).filter(o => isOrderWritable(o)),
    [state, isOrderWritable],
  );
  const [orderId, setOrderId] = React.useState('');
  const [shipmentId, setShipmentId] = React.useState('');
  const [amountText, setAmountText] = React.useState('');
  const [vatRate, setVatRate] = React.useState<number>(13);
  const [due, setDue] = React.useState('');
  const [issuedAt, setIssuedAt] = React.useState(businessToday());
  const [vatInvoiceNo, setVatInvoiceNo] = React.useState('');
  const [note, setNote] = React.useState('');
  const [localError, setLocalError] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [initialSnapshot, setInitialSnapshot] = React.useState<string | null>(null);
  const initKeyRef = React.useRef<string | null>(null);
  const initEmptyOrdersRef = React.useRef(false);
  const wasBusyRef = React.useRef(busy);
  const busyRef = React.useRef(false);
  const opEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opEpochRef.current += 1;
      busyRef.current = false;
    };
  }, []);
  const currentSnapshot = React.useMemo(
    () => domesticInvoiceSnapshot({ orderId, shipmentId, amountText, vatRate, due, issuedAt, vatInvoiceNo, note }),
    [orderId, shipmentId, amountText, vatRate, due, issuedAt, vatInvoiceNo, note],
  );
  const dirty = open && canIssueInvoice && !hasPending && initialSnapshot !== null && currentSnapshot !== initialSnapshot;
  const unsaved = useUnsavedGuard({ dirty });
  const prevCanIssueRef = React.useRef(canIssueInvoice);
  React.useEffect(() => {
    const hadPerm = prevCanIssueRef.current;
    prevCanIssueRef.current = canIssueInvoice;
    if (open && hadPerm && !canIssueInvoice && !inFlight && !submitting && !busyRef.current) {
      unsaved.release();
      onClose();
    }
  }, [open, canIssueInvoice, inFlight, submitting, unsaved.release, onClose]);

  React.useEffect(() => {
    if (!open) {
      initKeyRef.current = null;
      initEmptyOrdersRef.current = false;
      opEpochRef.current += 1;
      busyRef.current = false;
      setSubmitting(false);
      setInitialSnapshot(null);
      return;
    }
    const nextKey = `${sessionScope}:${workspaceId}:${initialOrderId}:${initialShipmentId}`;
    const shouldHydrateOrders = initKeyRef.current === nextKey && initEmptyOrdersRef.current && orders.length > 0 && !orderId;
    if (initKeyRef.current === nextKey && !shouldHydrateOrders) return;
    initKeyRef.current = nextKey;
    initEmptyOrdersRef.current = orders.length === 0;
    opEpochRef.current += 1;
    busyRef.current = false;
    setSubmitting(false);
    const picked = orders.find(o => o.id === initialOrderId) || orders[0];
    const nextOrderId = picked?.id || '';
    const nextShipmentId =
      initialShipmentId &&
      nextOrderId &&
      (state.fulfillment?.shipments || []).some(
        s =>
          s.id === initialShipmentId &&
          isDomesticShipmentWritable(s) &&
          s.lines.some(l => l.orderId === nextOrderId),
      )
        ? initialShipmentId
        : '';
    const remMinor = picked ? orderRemainingMinor(state, picked) : 0;
    const nextAmountText = remMinor !== null && remMinor > 0 ? (remMinor / 100).toFixed(2) : '';
    const nextVatRate = 13;
    const today = businessToday();
    const nextDue = picked?.due && picked.due >= today ? picked.due : today;
    const nextIssuedAt = today;
    setOrderId(nextOrderId);
    setShipmentId(nextShipmentId);
    setAmountText(nextAmountText);
    setVatRate(nextVatRate);
    setDue(nextDue);
    setIssuedAt(nextIssuedAt);
    setVatInvoiceNo('');
    setNote('');
    setLocalError('');
    setInitialSnapshot(domesticInvoiceSnapshot({
      orderId: nextOrderId,
      shipmentId: nextShipmentId,
      amountText: nextAmountText,
      vatRate: nextVatRate,
      due: nextDue,
      issuedAt: nextIssuedAt,
      vatInvoiceNo: '',
      note: '',
    }));
    unsaved.restore();
  }, [open, sessionScope, workspaceId, initialOrderId, initialShipmentId, orders, orderId, state, unsaved.restore]);

  React.useEffect(() => {
    if (open && failure) unsaved.restore();
  }, [open, failure, unsaved.restore]);

  React.useEffect(() => {
    const finished = wasBusyRef.current && !busy;
    wasBusyRef.current = busy;
    if (open && finished) unsaved.restore();
  }, [open, busy, unsaved.restore]);

  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const selectedOrder = orders.find(o => o.id === orderId);
  const customerBlockedReason = React.useMemo(() => {
    if (!selectedOrder?.customerId) return '';
    if ((state.market?.relations || []).some(r => r.customerId === selectedOrder.customerId && r.status === 'archived')) {
      return '客户已停用，请先恢复客户档案';
    }
    return relationHoldReason(state, { customerId: selectedOrder.customerId }, !canReadCustomers) || '';
  }, [state, selectedOrder?.customerId, canReadCustomers]);
  const remainingMinor = selectedOrder ? orderRemainingMinor(state, selectedOrder) : 0;
  const orderShipments = React.useMemo(
    () => (state.fulfillment?.shipments || []).filter(
      s => isDomesticShipmentWritable(s) && s.lines.some(l => l.orderId === orderId),
    ),
    [state, orderId, isDomesticShipmentWritable],
  );

  const handleOrderChange = (nextId: string) => {
    setOrderId(nextId);
    setShipmentId('');
    setLocalError('');
    const next = orders.find(o => o.id === nextId);
    if (next) {
      const rem = orderRemainingMinor(state, next);
      const today = businessToday();
      setAmountText(rem !== null && rem > 0 ? (rem / 100).toFixed(2) : '');
      setDue(next.due && next.due >= today ? next.due : today);
    } else {
      setAmountText('');
    }
  };

  const parsedMinor = React.useMemo(() => {
    const trimmed = amountText.trim();
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(trimmed)) return null;
    try {
      const m = mistMoneyMinor(trimmed);
      return m > 0 ? m : null;
    } catch {
      return null;
    }
  }, [amountText]);

  const preview = React.useMemo(
    () => (parsedMinor !== null ? domesticInvoiceTaxSplit(parsedMinor, vatRate) : null),
    [parsedMinor, vatRate],
  );

  const handleSubmit = async () => {
    if (busy || busyRef.current) return;
    if (!canIssueInvoiceRef.current) {
      setLocalError('当前账号没有开具发票的权限。');
      return;
    }
    if (!selectedOrder) {
      setLocalError('请选择纯内销人民币订单。');
      return;
    }
    if (customerBlockedReason) {
      setLocalError(customerBlockedReason);
      return;
    }
    if (remainingMinor === null) {
      setLocalError('订单金额或数量数据异常，暂无法开票');
      return;
    }
    if (parsedMinor === null) {
      setLocalError('请填写大于零、最多两位小数的含税总额。');
      return;
    }
    if (parsedMinor > remainingMinor) {
      setLocalError(ui`开票金额超过订单尚未开票额度（剩余 ${fmt(remainingMinor / 100, 2)} CNY）。`);
      return;
    }
    const dueVal = due.trim();
    if (!dueVal) {
      setLocalError('请填写到期日。');
      return;
    }
    if (!isCalendarDay(dueVal)) {
      setLocalError('到期日格式无效。');
      return;
    }
    const nowDay = businessToday();
    const rawIssuedAt = issuedAt.trim();
    if (rawIssuedAt && !isCalendarDay(rawIssuedAt)) {
      setLocalError('开票日期格式无效。');
      return;
    }
    const effectiveIssuedAt = rawIssuedAt || nowDay;
    if (effectiveIssuedAt > nowDay) {
      setLocalError('开票日期不能晚于今天。');
      return;
    }
    if (dueVal < effectiveIssuedAt) {
      setLocalError('到期日不能早于开票日期。');
      return;
    }
    const toDay = (value: unknown): string => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return '';
      if (value.length === 10) return isCalendarDay(value) ? value : '';
      return Number.isFinite(Date.parse(value)) ? businessDate(value) : '';
    };
    const linkedShip = shipmentId ? orderShipments.find(s => s.id === shipmentId) : undefined;
    if (shipmentId && !linkedShip) {
      setLocalError('所选发运记录已失效，请重新选择。');
      return;
    }
    const shipDate = toDay(linkedShip?.departedAt);
    const orderDate = [toDay(selectedOrder.orderDate), toDay(selectedOrder.createdAt)].filter(Boolean).sort()[0] || '';
    if (shipDate && effectiveIssuedAt < shipDate) {
      setLocalError(`开票日期 ${effectiveIssuedAt} 不能早于发运日期 ${shipDate}。`);
      return;
    }
    if (!shipDate && orderDate && effectiveIssuedAt < orderDate) {
      setLocalError(`开票日期 ${effectiveIssuedAt} 不能早于订单日期 ${orderDate}。`);
      return;
    }
    const trimmedVatNo = vatInvoiceNo.trim();
    if (trimmedVatNo) {
      const normalizedVatNo = trimmedVatNo.toUpperCase();
      if ((state.invoices || []).some(i => !i.voidedAt && i.financeStatus !== 'rejected' && typeof i.vatInvoiceNo === 'string' && i.vatInvoiceNo.trim().toUpperCase() === normalizedVatNo)) {
        setLocalError('该税务发票号已被其他有效发票使用。');
        return;
      }
    }
    const epoch = opEpochRef.current;
    busyRef.current = true;
    setSubmitting(true);
    setLocalError('');
    unsaved.release();
    try {
      await onSubmit({
        type: 'finance.domesticInvoice.issue',
        payload: {
          orderId: selectedOrder.id,
          ...(shipmentId ? { shipmentId } : {}),
          amount: parsedMinor / 100,
          vatRate,
          due: due.trim(),
          ...(issuedAt.trim() ? { issuedAt: issuedAt.trim() } : {}),
          ...(vatInvoiceNo.trim() ? { vatInvoiceNo: vatInvoiceNo.trim() } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      });
    } catch (problem) {
      if (!mountedRef.current || opEpochRef.current !== epoch) return;
      unsaved.restore();
      setLocalError(problem instanceof Error && problem.message ? problem.message : '操作失败，请重试');
    } finally {
      if (opEpochRef.current === epoch) {
        busyRef.current = false;
        if (mountedRef.current) setSubmitting(false);
      }
    }
  };

  const closeBlocked = submitting || busyRef.current || (inFlight ?? busy);
  const submitBusy = busy || submitting;

  const requestClose = () => {
    if (!closeBlocked) unsaved.guard(onClose);
  };

  const submitDisabledReason = submitBusy
    ? '正在提交，请稍候'
    : !selectedOrder
      ? '请选择纯内销人民币订单。'
      : customerBlockedReason
        ? customerBlockedReason
        : remainingMinor === null
          ? '订单金额或数量数据异常，暂无法开票'
          : parsedMinor === null
            ? '请填写大于零、最多两位小数的含税总额。'
            : undefined;

  const errorMessage = localError || failure;

  return (
    <>
      <Dialog
        open={open}
        onClose={requestClose}
        title={uiText('开具国内含税发票')}
        width={620}
        footer={
          <>
            <Button disabled={closeBlocked} title={closeBlocked ? uiText('正在提交，请稍候') : undefined} onClick={requestClose}>{uiText('取消')}</Button>
            <Button
              variant="primary"
              loading={submitting || (inFlight ?? busy)}
              disabled={submitBusy || !selectedOrder || !!customerBlockedReason || remainingMinor === null || parsedMinor === null}
              title={submitDisabledReason ? uiText(submitDisabledReason) : undefined}
              data-ai-guide="finance.domestic-invoice.submit"
              data-ai-guide-label={uiText('开具国内发票')}
              onClick={() => void handleSubmit()}
            >
              {uiText('开具国内发票')}
            </Button>
          </>
        }
      >
      {errorMessage && <Banner tone="bad" title={uiText('国内发票尚未开具')}>{uiText(errorMessage)}</Banner>}
      {!orders.length ? (
        <Banner tone="warn" title={uiText('暂无可开票的纯内销订单')} />
      ) : (
        <div className="mist-col" style={{ gap: 14 }}>
          <FormGrid>
            <Field label={uiText('内销订单')} required full>
              <Select
                aria-label={uiText('内销订单')}
                value={orderId}
                disabled={submitBusy}
                onChange={event => handleOrderChange(event.target.value)}
                options={[
                  { value: '', label: '请选择纯内销人民币订单' },
                  ...orders.map(o => {
                    const rem = orderRemainingMinor(state, o);
                    const canReadCustomers = !session || session.hasPermission('relations:read');
                    const customerText = canReadCustomers ? o.customer : (o.customer ? uiText('已隐藏') : '');
                    return {
                      value: o.id,
                      label: rem === null ? `${o.code} · ${customerText} · —` : `${o.code} · ${customerText}${ui` · 余 `}${fmt(rem / 100, 2)} CNY`,
                      preserveLabel: true,
                    };
                  }),
                ]}
              />
            </Field>
            <Field label={uiText('关联内销发运')} full>
              <Select
                aria-label={uiText('关联内销发运')}
                value={shipmentId}
                disabled={submitBusy || !selectedOrder}
                onChange={event => setShipmentId(event.target.value)}
                options={[
                  { value: '', label: '不指定发运 · 按订单直接开票' },
                  ...orderShipments.map(s => ({
                    value: s.id,
                    label: `${s.code} · ${s.plannedDate || (s.createdAt && Number.isFinite(Date.parse(s.createdAt)) ? businessDate(s.createdAt) : (s.createdAt || '').slice(0, 10))}`,
                    preserveLabel: true,
                  })),
                ]}
              />
            </Field>
            <Field
              label={uiText('含税总额（CNY）')}
              required
              hint={selectedOrder ? (remainingMinor === null ? uiText('可开额度计算失败') : ui`可开额度 ${fmt(remainingMinor / 100, 2)} CNY`) : undefined}
            >
              <TextInput
                aria-label={uiText('含税总额（CNY）')}
                type="number"
                min="0.01"
                step="0.01"
                value={amountText}
                disabled={submitBusy}
                onChange={event => { setAmountText(event.target.value); setLocalError(''); }}
              />
            </Field>
            <Field label={uiText('增值税率')} required group>
              <Segmented<string>
                ariaLabel={uiText('增值税率')}
                disabled={submitBusy}
                value={String(vatRate)}
                onChange={value => { if (!submitBusy) setVatRate(Number(value)); }}
                options={DOMESTIC_VAT_RATES.map(r => ({ value: String(r), label: `${r}%` }))}
              />
            </Field>
          </FormGrid>
          {preview && (
            <Facts
              cols={3}
              items={[
                { label: uiText('含税总额'), value: `${fmt(preview.grossMinor / 100, 2)} CNY` },
                { label: uiText('不含税金额'), value: `${fmt(preview.netMinor / 100, 2)} CNY` },
                { label: ui`销项税额（${preview.vatRatePercent}%）`, value: `${fmt(preview.taxMinor / 100, 2)} CNY` },
              ]}
            />
          )}
          <FormGrid>
            <Field label={uiText('到期日')} required>
              <TextInput
                aria-label={uiText('到期日')}
                type="date"
                value={due}
                disabled={submitBusy}
                onChange={event => setDue(event.target.value)}
              />
            </Field>
            <Field label={uiText('开票日期')}>
              <TextInput
                aria-label={uiText('开票日期')}
                type="date"
                max={businessToday()}
                value={issuedAt}
                disabled={submitBusy}
                onChange={event => setIssuedAt(event.target.value)}
              />
            </Field>
            <Field label={uiText('税务发票号')} full>
              <TextInput
                aria-label={uiText('税务发票号')}
                value={vatInvoiceNo}
                disabled={submitBusy}
                placeholder={uiText('数电发票号或纸质发票号（选填）')}
                onChange={event => setVatInvoiceNo(event.target.value)}
              />
            </Field>
            <Field label={uiText('备注')} full>
              <TextInput
                aria-label={uiText('备注')}
                value={note}
                disabled={submitBusy}
                onChange={event => setNote(event.target.value)}
              />
            </Field>
          </FormGrid>
        </div>
      )}
      </Dialog>
      {unsaved.dialog}
    </>
  );
}
