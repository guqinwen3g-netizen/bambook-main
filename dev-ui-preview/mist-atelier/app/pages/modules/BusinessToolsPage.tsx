import React from 'react';
import { Calculator } from 'lucide-react';
import { isEnglishCatalogueLoaded, uiText, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { View } from '../../../../../types';
import { Button, Card, CardHeader, Field, FormGrid, MistPage, PageHeader, Select, SummaryBar, TextInput } from '../../../../../components/mist';
import { BusinessCalculators, numValue } from './BusinessCalculators';
import { platformMoney, usePlatform } from './platformShared';

export function BusinessToolsPage() {
  const w = usePlatform();
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const shortcuts = ([['pricing', '退税美元定价'], ['bom', '成本与利润核算'], ['invoices', '商业发票'], ['payment-vouchers', '收款核销'], ['reports', '业务报表']] as const).filter(([view]) => w.session.canAccessView(view as View));
  const [input, setInput] = React.useState(''), [from, setFrom] = React.useState('m'), [to, setTo] = React.useState('yd');
  const factors: Record<string, number> = { m: 1, yd: 0.9144, cm: 0.01, in: 0.0254 };
  const parsed = input.trim() !== '' ? Number(input) : Number.NaN;
  const validInput = Number.isFinite(parsed) && parsed >= 0;
  const rawValue = validInput ? parsed * factors[from] / factors[to] : null;
  const overflow = validInput && (rawValue === null || !Number.isFinite(rawValue));
  const value = validInput && rawValue !== null && Number.isFinite(rawValue) ? rawValue : null;
  const lengthSummary = React.useMemo(
    () => [{ label: '换算结果', value: overflow ? uiText('数值超出计算范围') : value === null ? uiText('输入非负长度') : numValue(platformMoney(value, 4) + ' ' + to) }],
    [overflow, value, to, locale, englishReady],
  );
  return <MistPage>
    <PageHeader title={uiText("业务工具")} />
    <section className="mist-grid">
      <Card className="mist-col-6">
        <CardHeader title={uiText("长度换算")} />
        <div className="mist-card-body">
          <FormGrid cols={3}>
            <Field label={uiText("原始长度")}><span data-ai-guide="tools.length-input" data-ai-guide-label={uiText("长度换算")} style={{ display: 'flex', flexDirection: 'column', width: '100%', minWidth: 0 }}><TextInput aria-label={uiText("原始长度")} type="number" min={0} value={input} onChange={e => setInput(e.target.value)} /></span></Field>
            <Field label={uiText("原单位")}><Select aria-label={uiText("原单位")} value={from} options={Object.keys(factors).map(s => ({ value: s, label: s }))} onChange={e => setFrom(e.target.value)} /></Field>
            <Field label={uiText("目标单位")}><Select aria-label={uiText("目标单位")} value={to} options={Object.keys(factors).map(s => ({ value: s, label: s }))} onChange={e => setTo(e.target.value)} /></Field>
          </FormGrid>
          <div className="mist-calc-summary" data-cols="1"><SummaryBar items={lengthSummary} /></div>
        </div>
      </Card>
      <BusinessCalculators rates={(w.state?.fxPeriodRates ?? []).filter(r => !r.voided)} />
      {shortcuts.length > 0 && <Card className="mist-col-6"><CardHeader title={uiText("常用业务计算")} /><div className="mist-card-body"><div className="mist-row" data-ai-guide="tools.shortcuts" data-ai-guide-label={uiText("常用业务计算")} style={{ flexWrap: 'wrap' }}>{shortcuts.map(([view, label]) => <Button key={view} icon={view === 'pricing' ? Calculator : undefined} onClick={() => w.go(view)}>{uiText(label)}</Button>)}</div></div></Card>}
    </section>
  </MistPage>;
}
