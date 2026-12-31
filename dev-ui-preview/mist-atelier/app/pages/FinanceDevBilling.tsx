import React from 'react';
import { uiText } from '../../../../services/interfaceLanguage';
import { Button, Card, CardHeader, Mono, TextLink } from '../../../../components/mist';
import type { MistCommand, MistInvoice, MistState } from '../../../../server/src/shared/mistWorkspace';
import { isPendingFinanceMistInvoice } from '../../../../server/src/shared/mistWorkspacePure';
import { fmt } from '../data';
import { useNav } from '../nav';
import { useMistSession } from '../runtime/auth';
import { View } from '../../../../types';
type Props = { state: MistState; canInvoice: boolean; isInvoiceWritable?: (invoice: MistInvoice) => boolean; busy: boolean; execute: (command: MistCommand, success: (result: Record<string, unknown>) => void) => Promise<void> | void };
export const pendingDevelopmentBilling = (state: MistState) => state.invoices.filter(invoice => invoice.devId && isPendingFinanceMistInvoice(invoice));
export function FinanceDevBilling({ state, canInvoice, isInvoiceWritable, busy, execute }: Props) {
  const { go } = useNav(), session = useMistSession(), canOpenInvoices = session.canAccessView ? session.canAccessView(View.Invoices) : true, canReadCustomers = typeof session.hasPermission === 'function' ? session.hasPermission('relations:read') : true, rows = pendingDevelopmentBilling(state);
  if (!rows.length) return null;
  return <div className="mist-section"><Card><CardHeader title={uiText('开发发票待确认')} />
    {rows.map(invoice => { const canConfirm = canInvoice && (!isInvoiceWritable || isInvoiceWritable(invoice)); const customerText = canReadCustomers ? invoice.customer : (invoice.customer ? uiText('已隐藏') : ''); return <div className="mist-row" key={invoice.id}>{canOpenInvoices ? <TextLink onClick={() => go('invoices', invoice.id)}><Mono>{invoice.code}</Mono></TextLink> : <Mono>{invoice.code}</Mono>}<span>{customerText}</span><b>{typeof invoice.amount === 'number' && Number.isFinite(invoice.amount) ? fmt(invoice.amount, 2) : '—'} {invoice.currency}</b><span className="mist-spacer" /><Button disabled={busy || !canConfirm} title={uiText(busy ? '正在处理' : !canInvoice ? '需要开票权限' : !canConfirm ? '当前不在可操作范围' : undefined)} onClick={() => void execute({type:'finance.receivable.confirm',payload:{invoiceId:invoice.id}},()=>{})}>{uiText('确认应收')}</Button></div>; })}
  </Card></div>;
}
