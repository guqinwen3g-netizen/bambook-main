import { interfaceLocale, isEnglishCatalogueLoaded, uiText, ui, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 业务工具 · 本地换算：装箱体积、面料克重、纱线细度与汇率（按财务登记的月末汇率）。只做计算，不写入任何业务记录。 */
import React from 'react';
import { Card, CardHeader, Field, FormGrid, Select, SummaryBar, TextInput } from '../../../../../components/mist';

const fmt = (n: number, digits: number) => new Intl.NumberFormat(interfaceLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
const num = (v: string) => v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null;
/** 1 oz = 28.349523125 g；1 yd² = 0.83612736 m²。 */
export const GSM_PER_OZ_YD2 = 28.349523125 / 0.83612736;
export function cartonVolume(l: number, w: number, h: number, cartons: number, grossKg: number | null) {
  const cbm = l * w * h / 1_000_000;
  return { cartonCbm: cbm, totalCbm: cbm * cartons, totalGross: grossKg === null ? null : grossKg * cartons, airChargeableKg: l * w * h / 6000 * cartons };
}

/**
 * fin65：纱线细度互换。以 tex（g/1000 m）为中间单位：
 * 英支 Ne（棉）= 590.5 / tex；公支 Nm = 1000 / tex；旦尼尔 D = 9 × tex。
 */
export const YARN_UNITS = { Ne: { label: '英支 Ne', toTex: (v: number) => 590.5 / v, fromTex: (t: number) => 590.5 / t }, Nm: { label: '公支 Nm', toTex: (v: number) => 1000 / v, fromTex: (t: number) => 1000 / t }, D: { label: '旦尼尔 D', toTex: (v: number) => v / 9, fromTex: (t: number) => t * 9 }, tex: { label: 'tex', toTex: (v: number) => v, fromTex: (t: number) => t } } as const;
type YarnUnit = keyof typeof YARN_UNITS;
type Rate = { currency: string; month: string; rate: string };
export const numValue = (text: string) => <span className="mist-calc-num" style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{text}</span>;
export function BusinessCalculators({ rates = [] }: { rates?: Rate[] }) {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const [yarn, setYarn] = React.useState(''), [yarnUnit, setYarnUnit] = React.useState<YarnUnit>('Ne');
  const [fxAmount, setFxAmount] = React.useState(''), [fxCurrency, setFxCurrency] = React.useState('');
  const latest = React.useMemo(() => {
    const map = new Map<string, Rate>();
    for (const r of [...rates].sort((a, b) => a.month.localeCompare(b.month))) {
      const rateNum = Number(r.rate);
      if (!r.currency || !Number.isFinite(rateNum) || rateNum <= 0) continue;
      map.set(r.currency, r);
    }
    return [...map.values()];
  }, [rates]);
  const y = num(yarn), rawTex = y && y > 0 ? YARN_UNITS[yarnUnit].toTex(y) : null;
  const tex = rawTex !== null && Number.isFinite(rawTex) && rawTex > 0 ? rawTex : null;
  const yarnOverflow = y !== null && y > 0 && tex === null;
  const pick = latest.find(r => r.currency === fxCurrency) ?? latest[0], fa = num(fxAmount);
  const [box, setBox] = React.useState({ l: '', w: '', h: '', cartons: '1', gross: '' });
  const [gsm, setGsm] = React.useState(''), [oz, setOz] = React.useState('');
  const l = num(box.l), w = num(box.w), h = num(box.h), cartons = num(box.cartons), gross = box.gross.trim() ? num(box.gross) : null;
  const ready = l !== null && w !== null && h !== null && cartons !== null && Number.isInteger(cartons) && (box.gross.trim() === '' || gross !== null);
  const rawV = ready ? cartonVolume(l!, w!, h!, cartons!, gross) : null;
  const v = rawV && Number.isFinite(rawV.cartonCbm) && Number.isFinite(rawV.totalCbm) && Number.isFinite(rawV.airChargeableKg) && (rawV.totalGross === null || Number.isFinite(rawV.totalGross)) ? rawV : null;
  const boxOverflow = Boolean(ready && !v);
  const g = num(gsm), o = num(oz);
  const set = (key: keyof typeof box) => (e: React.ChangeEvent<HTMLInputElement>) => setBox({ ...box, [key]: e.target.value });
  const boxSummary = React.useMemo(
    () =>
      v
        ? [
            { label: '单箱体积', value: numValue(fmt(v.cartonCbm, 4) + ' m³') },
            { label: '总体积', value: numValue(fmt(v.totalCbm, 3) + ' m³') },
            { label: '总毛重', value: v.totalGross === null ? '—' : numValue(fmt(v.totalGross, 2) + ' kg') },
            { label: '空运体积重（÷6000）', value: numValue(fmt(v.airChargeableKg, 2) + ' kg') },
          ]
        : [{ label: '结果', value: uiText(boxOverflow ? '数值超出计算范围' : '填写长宽高与整数箱数') }],
    [v?.cartonCbm, v?.totalCbm, v?.totalGross, v?.airChargeableKg, boxOverflow, locale, englishReady],
  );
  const weightSummary = React.useMemo(
    () => [
      {
        label: '换算结果',
        value:
          g !== null && o !== null && Number.isFinite(g) && Number.isFinite(o) ? (
            <>{numValue(`${fmt(g, 1)} g/m²`)} ≈ {numValue(`${fmt(o, 2)} oz/yd²`)}</>
          ) : (
            uiText('输入任一克重')
          ),
      },
    ],
    [g, o, locale, englishReady],
  );
  const yarnOptions = React.useMemo(
    () => (Object.keys(YARN_UNITS) as YarnUnit[]).map(k => ({ value: k, label: uiText(YARN_UNITS[k].label) })),
    [locale, englishReady],
  );
  const yarnSummary = React.useMemo(
    () =>
      tex
        ? (Object.keys(YARN_UNITS) as YarnUnit[])
            .filter(k => k !== yarnUnit)
            .map(k => {
              const converted = YARN_UNITS[k].fromTex(tex);
              return { label: uiText(YARN_UNITS[k].label), value: Number.isFinite(converted) ? numValue(fmt(converted, k === 'D' ? 0 : 1)) : '—' };
            })
        : [{ label: '结果', value: uiText(yarnOverflow ? '数值超出计算范围' : '输入大于零的细度') }],
    [tex, yarnOverflow, yarnUnit, locale, englishReady],
  );
  const fxRateNum = pick ? Number(pick.rate) : NaN;
  const fxConverted = fa !== null && Number.isFinite(fxRateNum) && fxRateNum > 0 ? fa * fxRateNum : NaN;
  const fxReady = Boolean(pick && fa !== null && Number.isFinite(fxConverted));
  const fxSummary = React.useMemo(
    () =>
      fxReady && pick
        ? [
            { label: uiText('折人民币'), value: numValue(fmt(fxConverted === 0 ? 0 : fxConverted, 2) + ' CNY') },
            { label: '汇率', value: ui`${pick.rate}（${pick.month} 月末）` },
          ]
        : [{ label: '结果', value: uiText('输入金额') }],
    [fxReady, fxConverted, pick?.rate, pick?.month, locale, englishReady],
  );
  return <>
    <Card className="mist-col-6"><CardHeader title={uiText("装箱体积")} /><div className="mist-card-body">
      <FormGrid cols={3}>
        <Field label={uiText("外箱长 cm")}><TextInput type="number" min={0} value={box.l} onChange={set('l')} /></Field>
        <Field label={uiText("外箱宽 cm")}><TextInput type="number" min={0} value={box.w} onChange={set('w')} /></Field>
        <Field label={uiText("外箱高 cm")}><TextInput type="number" min={0} value={box.h} onChange={set('h')} /></Field>
        <Field label={uiText("箱数")}><TextInput type="number" min={0} step={1} value={box.cartons} onChange={set('cartons')} /></Field>
        <Field label={uiText("单箱毛重 kg")} hint={uiText("可不填")}><TextInput type="number" min={0} value={box.gross} onChange={set('gross')} /></Field>
      </FormGrid>
      <div className="mist-calc-summary" data-cols={v ? '2' : '1'}><SummaryBar items={boxSummary} /></div>
    </div></Card>
    <Card className="mist-col-6"><CardHeader title={uiText("面料克重换算")} /><div className="mist-card-body">
      <FormGrid>
        <Field label={uiText("克重 g/m²")}><TextInput type="number" min={0} value={gsm} onChange={e => { setGsm(e.target.value); const n = num(e.target.value); const converted = n === null ? null : Math.round(n / GSM_PER_OZ_YD2 * 100) / 100; setOz(converted !== null && Number.isFinite(converted) ? String(converted) : ''); }} /></Field>
        <Field label={uiText("克重 oz/yd²")}><TextInput type="number" min={0} value={oz} onChange={e => { setOz(e.target.value); const n = num(e.target.value); const converted = n === null ? null : Math.round(n * GSM_PER_OZ_YD2 * 10) / 10; setGsm(converted !== null && Number.isFinite(converted) ? String(converted) : ''); }} /></Field>
      </FormGrid>
      <div className="mist-calc-summary" data-cols="1"><SummaryBar items={weightSummary} /></div>
    </div></Card>
    <Card className="mist-col-6"><CardHeader title={uiText("纱线细度换算")} /><div className="mist-card-body">
      <FormGrid>
        <Field label={uiText("细度")}><TextInput aria-label={uiText("纱线细度")} type="number" min={0} value={yarn} onChange={e => setYarn(e.target.value)} /></Field>
        <Field label={uiText("单位")}><Select aria-label={uiText("纱线细度单位")} value={yarnUnit} options={yarnOptions} onChange={e => setYarnUnit(e.target.value as YarnUnit)} /></Field>
      </FormGrid>
      <div className="mist-calc-summary" data-cols={tex ? '3' : '1'}><SummaryBar items={yarnSummary} /></div>
    </div></Card>
    {latest.length > 0 && <Card className="mist-col-6"><CardHeader title={uiText("汇率换算")} /><div className="mist-card-body">
      <FormGrid>
        <Field label={uiText("金额")}><TextInput aria-label={uiText("外币金额")} type="number" min={0} value={fxAmount} onChange={e => setFxAmount(e.target.value)} /></Field>
        <Field label={uiText("币种")}><Select aria-label={uiText("外币币种")} value={pick?.currency || ''} options={latest.map(r => ({ value: r.currency, label: r.currency }))} onChange={e => setFxCurrency(e.target.value)} /></Field>
      </FormGrid>
      <div className="mist-calc-summary" data-cols={fxReady ? '2' : '1'}><SummaryBar items={fxSummary} /></div>
    </div></Card>}
  </>;
}
