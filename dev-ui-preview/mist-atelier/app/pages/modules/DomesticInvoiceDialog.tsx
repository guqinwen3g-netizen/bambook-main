import React from 'react';
import { uiText, ui } from '../../../../../services/interfaceLanguage';
import { Banner, Button, Dialog, Facts, Field, FormGrid, Segmented, Select, TextInput } from '../../../../../components/mist';
import type { MistCommand, MistOrder, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { isActiveMistInvoice, lineAmount, mistMoneyMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import { DOMESTIC_VAT_RATES, domesticInvoiceEligibleOrders, domesticInvoiceTaxSplit, isDomesticShipment } from '../../../../../server/src/shared/mistDomesticTrade';
import { businessToday } from '../../runtime/businessClock';
import { fmt } from '../../data';

export type DomesticInvoiceIssueCommand = Extract<MistCommand, { type: 'finance.domesticInvoice.issue' }>;

export type DomesticInvoiceDialogProps = {
  open: boolean;
  state: MistState;
  busy?: boolean;
  failure?: string;
  initialOrderId?: string;
  initialShipmentId?: string;
  onClose: () => void;
  onSubmit: (command: DomesticInvoiceIssueCommand) => Promise<void> | void;
};

function orderRemainingMinor(state: MistState, order: MistOrder): number {
  const orderTotalMinor = state.orderLines
    .filter(line => line.orderId === order.id)
    .reduce((sum, line) => sum + mistMoneyMinor(lineAmount(line.qty, line.price)), 0);
  const invoicedMinor = state.invoices
    .filter(inv => inv.orderId === order.id && isActiveMistInvoice(inv))
    .reduce((sum, inv) => sum + mistMoneyMinor(inv.amount), 0);
  return Math.max(0, orderTotalMinor - invoicedMinor);
}

/** 纯内销国内含税发票开具弹窗（不要求 CI/PL 或出口报关放行）。 */
export function DomesticInvoiceDialog({
  open,
  state,
  busy = false,
  failure = '',
  initialOrderId = '',
  initialShipmentId = '',
  onClose,
  onSubmit,
}: DomesticInvoiceDialogProps) {
  const orders = React.useMemo(() => domesticInvoiceEligibleOrders(state), [state]);
  const [orderId, setOrderId] = React.useState('');
  const [shipmentId, setShipmentId] = React.useState('');
  const [amountText, setAmountText] = React.useState('');
  const [vatRate, setVatRate] = React.useState<number>(13);
  const [due, setDue] = React.useState('');
  const [issuedAt, setIssuedAt] = React.useState(businessToday());
  const [vatInvoiceNo, setVatInvoiceNo] = React.useState('');
  const [note, setNote] = React.useState('');
  const [localError, setLocalError] = React.useState('');

  React.useEffect(() => {
    if (!open) return;
    const picked = orders.find(o => o.id === initialOrderId) || orders[0];
    const nextOrderId = picked?.id || '';
    const remMinor = picked ? orderRemainingMinor(state, picked) : 0;
    setOrderId(nextOrderId);
    setShipmentId(initialShipmentId || '');
    setAmountText(remMinor > 0 ? (remMinor / 100).toFixed(2) : '');
    setVatRate(13);
    setDue(picked?.due || businessToday());
    setIssuedAt(businessToday());
    setVatInvoiceNo('');
    setNote('');
    setLocalError('');
  }, [open, initialOrderId, initialShipmentId, orders, state]);

  const selectedOrder = orders.find(o => o.id === orderId);
  const remainingMinor = selectedOrder ? orderRemainingMinor(state, selectedOrder) : 0;
  const orderShipments = React.useMemo(
    () => (state.fulfillment?.shipments || []).filter(
      s => s.state !== 'cancelled' && isDomesticShipment(state, s) && s.lines.some(l => l.orderId === orderId),
    ),
    [state, orderId],
  );

  const handleOrderChange = (nextId: string) => {
    setOrderId(nextId);
    setShipmentId('');
    setLocalError('');
    const next = orders.find(o => o.id === nextId);
    if (next) {
      const rem = orderRemainingMinor(state, next);
      setAmountText(rem > 0 ? (rem / 100).toFixed(2) : '');
      setDue(next.due || businessToday());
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

  const handleSubmit = () => {
    if (!selectedOrder) {
      setLocalError('请选择纯内销人民币订单。');
      return;
    }
    if (parsedMinor === null) {
      setLocalError('请填写大于零、最多两位小数的含税总额。');
      return;
    }
    if (parsedMinor > remainingMinor) {
      setLocalError(`开票金额超过订单尚未开票额度（剩余 ${fmt(remainingMinor / 100, 2)} CNY）。`);
      return;
    }
    if (!due.trim()) {
      setLocalError('请填写到期日。');
      return;
    }
    setLocalError('');
    void onSubmit({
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
  };

  const errorMessage = localError || failure;

  return (
    <Dialog
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      title={uiText('开具国内含税发票')}
      width={620}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>{uiText('取消')}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={busy || !selectedOrder || parsedMinor === null}
            onClick={handleSubmit}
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
                disabled={busy}
                onChange={event => handleOrderChange(event.target.value)}
                options={[
                  { value: '', label: '请选择纯内销人民币订单' },
                  ...orders.map(o => ({
                    value: o.id,
                    label: `${o.code} · ${o.customer} · 余 ${fmt(orderRemainingMinor(state, o) / 100, 2)} CNY`,
                  })),
                ]}
              />
            </Field>
            <Field label={uiText('关联内销发运')} full>
              <Select
                aria-label={uiText('关联内销发运')}
                value={shipmentId}
                disabled={busy || !selectedOrder}
                onChange={event => setShipmentId(event.target.value)}
                options={[
                  { value: '', label: '不指定发运 · 按订单直接开票' },
                  ...orderShipments.map(s => ({
                    value: s.id,
                    label: `${s.code} · ${s.plannedDate || s.createdAt.slice(0, 10)}`,
                  })),
                ]}
              />
            </Field>
            <Field
              label={uiText('含税总额（CNY）')}
              required
              hint={selectedOrder ? ui`可开额度 ${fmt(remainingMinor / 100, 2)} CNY` : undefined}
            >
              <TextInput
                aria-label={uiText('含税总额（CNY）')}
                type="number"
                min="0.01"
                step="0.01"
                value={amountText}
                disabled={busy}
                onChange={event => { setAmountText(event.target.value); setLocalError(''); }}
              />
            </Field>
            <Field label={uiText('增值税率')} required group>
              <Segmented<string>
                ariaLabel={uiText('增值税率')}
                value={String(vatRate)}
                onChange={value => setVatRate(Number(value))}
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
                disabled={busy}
                onChange={event => setDue(event.target.value)}
              />
            </Field>
            <Field label={uiText('开票日期')}>
              <TextInput
                aria-label={uiText('开票日期')}
                type="date"
                value={issuedAt}
                disabled={busy}
                onChange={event => setIssuedAt(event.target.value)}
              />
            </Field>
            <Field label={uiText('税务发票号')} full>
              <TextInput
                aria-label={uiText('税务发票号')}
                value={vatInvoiceNo}
                disabled={busy}
                placeholder={uiText('数电发票号或纸质发票号（选填）')}
                onChange={event => setVatInvoiceNo(event.target.value)}
              />
            </Field>
            <Field label={uiText('备注')} full>
              <TextInput
                aria-label={uiText('备注')}
                value={note}
                disabled={busy}
                onChange={event => setNote(event.target.value)}
              />
            </Field>
          </FormGrid>
        </div>
      )}
    </Dialog>
  );
}
