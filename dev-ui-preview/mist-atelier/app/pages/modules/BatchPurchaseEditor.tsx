/** 多选合并建单：同一供应商、同一采购类型的多个订单条目一次合成一份对外 PO 草稿。 */
import React from 'react';
import { CheckSquare, Layers, Square } from 'lucide-react';
import { BackLink, Banner, Button, Card, CardHeader, Dropdown, Field, FormGrid, MistPage, Mono, PageHeader, Pill, TextArea, TextInput, useToast } from '../../../../../components/mist';
import { MistCommandError, lineAmount, type MistCommand, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { assertGarmentProcurement, garmentFinishedPurchaseProblem } from '../../../../../server/src/shared/mistInternalFabric';
import { procurementCurrencyProblem } from '../../../../../server/src/shared/mistProcurementCurrency';
import { productionSupplierUnavailableReason } from '../../../../../server/src/shared/mistSupplierStatus';
import { relationHoldReason } from '../../../../../server/src/shared/mistRelationHold';
import { uiText, ui } from '../../../../../services/interfaceLanguage';
import { CURRENCIES, SUPPLIER_PAYMENT_TERMS, UNITS } from '../../runtime/tradeOptions';
import { parsePurchaseContent, purchaseChoices, sourceOrderBlocker } from './purchaseContent';
import { emptyOption, today } from './fulfillmentKit';

type Domain = 'garment' | 'fabric';
type Entry = 'purchase' | 'processing';
type LineDraft = {
  checked: boolean;
  orderId: string;
  orderCode: string;
  orderDue: string;
  lineId: string;
  style: string;
  name: string;
  orderQty: number;
  purchasedQty: number;
  remainingQty: number;
  description: string;
  quantity: string;
  unit: string;
  price: string;
};

function factoryDue(orderDue: string | undefined, day: string) {
  if (!orderDue || !/^\d{4}-\d{2}-\d{2}$/.test(orderDue)) return day;
  const due = new Date(Date.parse(orderDue + 'T00:00:00Z') - 10 * 86400000).toISOString().slice(0, 10);
  return due > day ? due : day;
}

export function BatchPurchaseEditor({
  state,
  domain,
  entry,
  day,
  initialOrderId,
  initialLineId,
  run,
  onCancel,
  onCreated,
}: {
  state: MistState;
  domain: Domain;
  entry: Entry;
  day: string;
  initialOrderId?: string;
  initialLineId?: string;
  run: (command: MistCommand) => Promise<{ result: Record<string, unknown> }>;
  onCancel: () => void;
  onCreated: (id: string, kind: 'material' | 'finished' | 'processing') => void;
}) {
  const toast = useToast();
  const eligibleOrders = React.useMemo(
    () => state.orders.filter(o => o.type === domain && !sourceOrderBlocker(o)),
    [state.orders, domain],
  );
  const eligibleOrderMap = React.useMemo(() => new Map(eligibleOrders.map(o => [o.id, o])), [eligibleOrders]);
  const [orderFilter, setOrderFilter] = React.useState<string>(() =>
    initialOrderId && eligibleOrderMap.has(initialOrderId) ? initialOrderId : 'all',
  );
  const choices = React.useMemo(() => purchaseChoices(domain), [domain]);
  const defaultKind = entry === 'processing' ? 'processing' : domain === 'fabric' ? 'finished' : choices[0]?.value || '';
  const [kindChoice, setKindChoice] = React.useState(defaultKind);
  const [supplierId, setSupplierId] = React.useState('');
  const [currency, setCurrency] = React.useState('CNY');
  const [due, setDue] = React.useState(() => {
    const order = initialOrderId ? eligibleOrderMap.get(initialOrderId) : eligibleOrders[0];
    return factoryDue(order?.due, today());
  });
  const [terms, setTerms] = React.useState('');
  const [destination, setDestination] = React.useState('');
  const [note, setNote] = React.useState('');
  const [iqcRequired, setIqcRequired] = React.useState(false);
  const [showFulfilled, setShowFulfilled] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  const purchasedByLine = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const p of state.fulfillment?.purchases ?? []) {
      if (p.state === 'cancelled' || p.stageTerms?.intermediate || p.kind === 'material') continue;
      map.set(p.lineId, Math.round(((map.get(p.lineId) ?? 0) + p.quantity) * 10000) / 10000);
    }
    return map;
  }, [state.fulfillment?.purchases]);

  const [rows, setRows] = React.useState<LineDraft[]>(() =>
    state.orderLines
      .filter(line => eligibleOrderMap.has(line.orderId))
      .map(line => {
        const order = eligibleOrderMap.get(line.orderId)!;
        const purchasedQty = purchasedByLine.get(line.id) ?? 0;
        const remainingQty = Math.max(0, Math.round((line.qty - purchasedQty) * 10000) / 10000);
        const precheck = initialLineId ? line.id === initialLineId : initialOrderId ? line.orderId === initialOrderId && remainingQty > 0 : false;
        return {
          checked: precheck,
          orderId: order.id,
          orderCode: order.code,
          orderDue: order.due,
          lineId: line.id,
          style: line.style || '',
          name: line.name,
          orderQty: line.qty,
          purchasedQty,
          remainingQty,
          description: line.style && !line.name.includes(line.style) ? `${line.style} ${line.name}` : line.name,
          quantity: String(remainingQty > 0 ? remainingQty : line.qty),
          unit: line.unit || '',
          price: '',
        };
      }),
  );

  const suppliers = React.useMemo(
    () => state.market.suppliers.filter(s => !productionSupplierUnavailableReason(s, day)).map(s => ({ value: s.id, label: s.name })),
    [state.market.suppliers, day],
  );
  const orderScopedRows = orderFilter === 'all' ? rows : rows.filter(r => r.orderId === orderFilter);
  const isMaterialMode = kindChoice.startsWith('material:');
  const hiddenFulfilledCount = isMaterialMode || showFulfilled ? 0 : orderScopedRows.filter(r => r.remainingQty <= 0 && !r.checked).length;
  const visibleRows = isMaterialMode || showFulfilled ? orderScopedRows : orderScopedRows.filter(r => r.remainingQty > 0 || r.checked);
  const selectedRows = rows.filter(r => r.checked);

  const updateRow = (lineId: string, patch: Partial<LineDraft>) => {
    setRows(prev => prev.map(row => row.lineId === lineId ? { ...row, ...patch } : row));
  };
  const toggleVisible = (checked: boolean) => {
    const visibleIds = new Set(visibleRows.map(r => r.lineId));
    setRows(prev => prev.map(row => visibleIds.has(row.lineId) ? { ...row, checked } : row));
  };

  const totalAmount = selectedRows.reduce((sum, row) => {
    const q = Number(row.quantity), p = Number(row.price);
    return Number.isFinite(q) && q > 0 && Number.isFinite(p) && p > 0 ? sum + lineAmount(q, p) : sum;
  }, 0);

  const liveIssue = React.useMemo(() => {
    if (supplierId && relationHoldReason(state, { supplierId })) return '供应商往来已冻结';
    const supplier = state.market.suppliers.find(s => s.id === supplierId);
    if (supplier && currency) {
      const currencyProblem = procurementCurrencyProblem(supplier, currency);
      if (currencyProblem) return currencyProblem;
    }
    if (!kindChoice || !selectedRows.length) return '';
    try {
      const parsed = parsePurchaseContent(kindChoice, domain);
      for (const row of selectedRows) {
        const order = state.orders.find(o => o.id === row.orderId);
        const line = state.orderLines.find(l => l.id === row.lineId);
        if (!order || !line) continue;
        assertGarmentProcurement(order, line, parsed.kind, parsed.kind === 'material' ? parsed.materialKind : undefined, state);
      }
      return '';
    } catch (e) {
      return e instanceof MistCommandError ? e.message : '';
    }
  }, [state, supplierId, currency, kindChoice, domain, selectedRows]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError('');
    try {
      if (selectedRows.length < 2) throw new Error('合并采购至少勾选 2 个订单条目');
      if (!kindChoice) throw new Error('请选择采购内容');
      const supplier = state.market.suppliers.find(s => s.id === supplierId);
      if (!supplier) throw new Error('请选择供应商');
      const currencyProblem = procurementCurrencyProblem(supplier, currency);
      if (currencyProblem) throw new Error(currencyProblem);
      if (!due.trim()) throw new Error('请填写交期');
      if (!terms.trim()) throw new Error('请填写付款条件');
      if (!destination.trim()) throw new Error('请填写主要交付地点');
      const { kind, materialKind } = parsePurchaseContent(kindChoice, domain);
      const items = selectedRows.map(row => {
        const order = state.orders.find(o => o.id === row.orderId);
        const line = state.orderLines.find(l => l.id === row.lineId);
        if (!order || !line) throw new Error(`来源条目 ${row.orderCode} 不可用`);
        const quantity = Number(row.quantity), price = Number(row.price);
        if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`请填写 ${row.orderCode} ${row.name} 的有效数量`);
        if (!Number.isFinite(price) || price <= 0) throw new Error(`请填写 ${row.orderCode} ${row.name} 的有效单价`);
        if (!row.unit.trim()) throw new Error(`请填写 ${row.orderCode} ${row.name} 的计量单位`);
        const finishedProblem = garmentFinishedPurchaseProblem(order, line, kind, row.unit.trim(), quantity);
        if (finishedProblem) throw new Error(finishedProblem);
        return {
          orderId: row.orderId,
          lineId: row.lineId,
          description: row.description.trim() || row.name,
          quantity,
          unit: row.unit.trim(),
          price,
        };
      });
      setBusy(true);
      const res = await run({
        type: 'fulfillment.procurement.saveBatch',
        payload: {
          kind,
          ...(kind === 'material' ? { materialKind } : {}),
          ...(kind === 'material' && iqcRequired ? { iqcRequired: true } : {}),
          supplierId: supplier.id,
          supplier: supplier.name,
          currency: currency.trim().toUpperCase(),
          due: due.trim(),
          terms: terms.trim(),
          destination: destination.trim(),
          note: note.trim(),
          fileIds: [],
          items,
        },
      });
      const groupCode = String(res.result.groupCode || '');
      const id = String(res.result.id || '');
      toast(groupCode ? `已生成合并采购草稿 ${groupCode}（共 ${items.length} 项）` : `已生成合并采购草稿（共 ${items.length} 项）`);
      if (id) onCreated(id, kind);
      else onCancel();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <MistPage width="wide">
      <BackLink onClick={onCancel}>{uiText('采购管理')}</BackLink>
      <PageHeader
        eyebrow={uiText('订单履约 · 合并采购')}
        title={ui`合并多条新建${domain === 'fabric' ? '面料' : '成衣'}${entry === 'processing' ? '委外加工单' : '采购订单'}`}
        actions={<Button onClick={onCancel} disabled={busy}>{uiText('取消')}</Button>}
      />
      {(error || liveIssue) && (
        <div className="mist-section">
          <Banner tone="bad" title={uiText('请核对合并条件')}>{error || liveIssue}</Banner>
        </div>
      )}
      <form onSubmit={e => void handleSubmit(e)} className="mist-col" style={{ gap: 16 }}>
        <Card>
          <CardHeader title={uiText('1. 公共合同条件')} />
          <div style={{ padding: '0 20px 20px' }}>
            <FormGrid>
              <Field label={uiText('采购内容')}>
                <select className="mist-input" aria-label={uiText('采购内容')} value={kindChoice} onChange={e => setKindChoice(e.target.value)}>
                  <option value="">{uiText('请选择')}</option>
                  {choices.map(opt => <option key={opt.value} value={opt.value}>{uiText(opt.label)}</option>)}
                </select>
              </Field>
              <Field label={uiText('供应商')}>
                <select className="mist-input" aria-label={uiText('供应商')} value={supplierId} onChange={e => setSupplierId(e.target.value)}>
                  <option value="">{uiText(emptyOption.label)}</option>
                  {suppliers.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select>
              </Field>
              <Field label={uiText('币种')}>
                <select className="mist-input" aria-label={uiText('币种')} value={currency} onChange={e => setCurrency(e.target.value)}>
                  {CURRENCIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </select>
              </Field>
              <Field label={uiText('要求交期')}>
                <TextInput type="date" aria-label={uiText('要求交期')} value={due} onChange={e => setDue(e.target.value)} />
              </Field>
              <Field label={uiText('付款条件')}>
                <TextInput list="batch-po-terms" aria-label={uiText('付款条件')} value={terms} onChange={e => setTerms(e.target.value)} placeholder={uiText('如：月结30天 / 30%定金，交货付清')} />
                <datalist id="batch-po-terms">{SUPPLIER_PAYMENT_TERMS.map(t => <option key={t.value} value={t.value} />)}</datalist>
              </Field>
              <Field label={uiText('主要交付地点')}>
                <TextInput aria-label={uiText('主要交付地点')} value={destination} onChange={e => setDestination(e.target.value)} placeholder={uiText('仓库或指定交货地点')} />
              </Field>
              {kindChoice.startsWith('material:') && (
                <Field label={uiText('来料检验')}>
                  <label className="mist-row" style={{ gap: 8, cursor: 'pointer' }}>
                    <input type="checkbox" checked={iqcRequired} onChange={e => setIqcRequired(e.target.checked)} />
                    <span>{uiText('入库前来料检验')}</span>
                  </label>
                </Field>
              )}
              <Field label={uiText('规格与交付要求')} full>
                <TextArea aria-label={uiText('规格与交付要求')} value={note} onChange={e => setNote(e.target.value)} />
              </Field>
            </FormGrid>
          </div>
        </Card>

        <Card>
          <CardHeader
            title={ui`2. 勾选来源订单条目（已选 ${selectedRows.length} 项）`}
            tools={
              <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <Dropdown
                  label={uiText('订单')}
                  value={orderFilter}
                  onChange={setOrderFilter}
                  options={[{ value: 'all', label: '全部可用订单' }, ...eligibleOrders.map(o => ({ value: o.id, label: o.code }))]}
                />
                <Button type="button" size="sm" variant="quiet" icon={CheckSquare} onClick={() => toggleVisible(true)}>{uiText('全选当前')}</Button>
                <Button type="button" size="sm" variant="quiet" icon={Square} onClick={() => toggleVisible(false)}>{uiText('取消全选')}</Button>
                {!isMaterialMode && (hiddenFulfilledCount > 0 || showFulfilled) && (
                  <Button type="button" size="sm" variant="quiet" onClick={() => setShowFulfilled(v => !v)}>
                    {showFulfilled ? uiText('隐藏已采满') : ui`显示已采满 (${hiddenFulfilledCount})`}
                  </Button>
                )}
              </div>
            }
          />
          <div style={{ padding: '0 20px 20px', overflowX: 'auto' }}>
            {visibleRows.length === 0 ? (
              <p className="mist-note">{hiddenFulfilledCount > 0 ? ui`当前订单条目已全部下过主采购单（已隐藏 ${hiddenFulfilledCount} 项），可点右上角「显示已采满」查看。` : uiText('当前业务板块暂无可用订单条目')}</p>
            ) : (
              <table className="mist-table" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ width: 36 }} />
                    <th style={{ minWidth: 140, whiteSpace: 'nowrap' }}>{uiText('订单 / 款号')}</th>
                    <th style={{ minWidth: 185 }}>{uiText('采购品名')}</th>
                    <th style={{ width: 96 }}>{uiText('数量')}</th>
                    <th style={{ width: 76 }}>{uiText('单位')}</th>
                    <th style={{ width: 104 }}>{ui`单价 (${currency})`}</th>
                    <th style={{ minWidth: 110, textAlign: 'right', whiteSpace: 'nowrap' }}>{uiText('小计')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map(row => {
                    const q = Number(row.quantity), p = Number(row.price);
                    const sub = row.checked && Number.isFinite(q) && q > 0 && Number.isFinite(p) && p > 0 ? lineAmount(q, p) : 0;
                    return (
                      <tr key={row.lineId} data-batch-line={row.lineId}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`选择 ${row.orderCode} ${row.name}`}
                            checked={row.checked}
                            onChange={e => updateRow(row.lineId, { checked: e.target.checked })}
                          />
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <div><Mono>{row.orderCode}</Mono></div>
                          <small className="mist-muted">{row.style || row.name}</small>
                          {!isMaterialMode && row.purchasedQty > 0 && (
                            <div><small className={row.remainingQty <= 0 ? 'mist-tone-warn' : 'mist-muted'}>
                              {row.remainingQty <= 0 ? `已采满 ${row.purchasedQty}/${row.orderQty} ${row.unit}` : `已采 ${row.purchasedQty} · 剩 ${row.remainingQty} ${row.unit}`}
                            </small></div>
                          )}
                        </td>
                        <td>
                          <TextInput
                            aria-label={`${row.orderCode} ${row.name} 品名`}
                            disabled={!row.checked}
                            value={row.description}
                            onChange={e => updateRow(row.lineId, { description: e.target.value })}
                          />
                        </td>
                        <td>
                          <TextInput
                            type="number"
                            step="any"
                            min={0}
                            aria-label={`${row.orderCode} ${row.name} 数量`}
                            disabled={!row.checked}
                            value={row.quantity}
                            onChange={e => updateRow(row.lineId, { quantity: e.target.value })}
                          />
                        </td>
                        <td>
                          <TextInput
                            list="batch-po-units"
                            aria-label={`${row.orderCode} ${row.name} 单位`}
                            disabled={!row.checked}
                            value={row.unit}
                            onChange={e => updateRow(row.lineId, { unit: e.target.value })}
                          />
                        </td>
                        <td>
                          <TextInput
                            type="number"
                            step="any"
                            min={0}
                            placeholder="0.00"
                            aria-label={`${row.orderCode} ${row.name} 单价`}
                            disabled={!row.checked}
                            value={row.price}
                            onChange={e => updateRow(row.lineId, { price: e.target.value })}
                          />
                        </td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <span className="mist-num">{row.checked && sub > 0 ? `${sub.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}` : '—'}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <datalist id="batch-po-units">{UNITS.map(u => <option key={u.value} value={u.value} />)}</datalist>
          </div>
        </Card>

        <div className="mist-row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div className="mist-row" style={{ gap: 8, alignItems: 'center' }}>
            <Pill tone={selectedRows.length >= 2 ? 'accent' : 'neutral'}>{ui`已选 ${selectedRows.length} 项`}</Pill>
            <span className="mist-num" style={{ fontWeight: 600 }}>
              {uiText('合并总金额：')}{totalAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {currency}
            </span>
          </div>
          <div className="mist-row" style={{ gap: 8 }}>
            <Button type="button" onClick={onCancel} disabled={busy}>{uiText('取消')}</Button>
            <Button type="submit" variant="primary" icon={Layers} loading={busy} disabled={selectedRows.length < 2 || !!liveIssue}>
              {ui`保存合并草稿（${selectedRows.length} 项）`}
            </Button>
          </div>
        </div>
      </form>
    </MistPage>
  );
}
