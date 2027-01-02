import { uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 报关申报资料：商品归类库（款号 → HS、申报品名、申报要素、法定单位）与按出运生成的申报商品项。 */
import React from 'react';
import { Ban, Download, FileText, ListChecks, Pencil, Plus } from 'lucide-react';
import { Banner, Button, Card, CardHeader, DataTable, EmptyState, Facts, Mono, Pagination, Pill, type Column } from '../../../../../components/mist';
import type { MistCommand, MistState } from '../../../../../server/src/shared/mistWorkspace';
import { MAX_MONEY_MINOR_BIG } from '../../../../../server/src/shared/mistWorkspacePure';
import { parseMoneyMinor } from '../../../../../server/src/shared/mistReconcileMath';
import type { FulfillmentCustoms } from '../../../../../server/src/shared/mistFulfillment';
import { CUSTOMS_BRAND_TYPES, CUSTOMS_ELEMENT_LABELS, CUSTOMS_FIELD_LABEL, CUSTOMS_FAMILY_LABEL, CUSTOMS_PREFERENCES, classificationForStyle, customsItemsStale, customsQuantityProblem, customsQuantityStep, defaultLegalUnits, hsDigits, draftCustomsDeclaration, generatedItem, readCustomsClassifications, type CustomsClassification, type CustomsDeclarationItem, type CustomsFamily } from '../../../../../server/src/shared/mistCustomsDeclaration';
import { downloadModuleXlsx, type ModuleEditorSpec, type ModuleValues } from './ModuleWorkbench';
import { documentGenerationBlocker } from '../../../../../server/src/shared/mistDocumentGeneration';
import { generatedDocFingerprint } from '../../../../../server/src/shared/mistGeneratedDocument';
import { field, number, text } from './fulfillmentKit';
import { ActionBar, DetailBlock, businessWhen, useTablePagination, type ReasonedAction } from './pageKit';
import { CUSTOMS_ELEMENT_OPTIONS, CUSTOMS_UNITS, localizedUnitOptions } from '../../runtime/tradeOptions';
import { isRevisionConflictError } from './useRevisionLock';
import { useMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

function declTextHasHidden(raw: string | null | undefined, hiddenNames: string[]): boolean {
  return Boolean(raw && hiddenNames.length && replaceHiddenCounterpartyNames(raw, hiddenNames, '__HIDDEN__') !== raw);
}

function classificationHasHidden(c: CustomsClassification, hiddenNames: string[]): boolean {
  if (!hiddenNames.length) return false;
  return [c.declaredName, c.note, ...c.styles, ...(c.colors || []), ...c.elements, c.voided?.reason].some(v => declTextHasHidden(v, hiddenNames));
}

function customsItemHasHidden(i: CustomsDeclarationItem, hiddenNames: string[]): boolean {
  if (!hiddenNames.length) return false;
  const auto = generatedItem(i);
  return [i.declaredName, i.elements, i.origin, i.destination, i.adjusted?.reason, auto.declaredName, auto.elements].some(v => declTextHasHidden(v, hiddenNames));
}

type MistRunFn = (c: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown>;
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const runAtRevision = (
  run: MistRunFn,
  command: MistCommand,
  expectedRevision: number | undefined,
  options?: { expectedRevision?: number },
) => {
  const rev = validRevision(options?.expectedRevision) ?? validRevision(expectedRevision);
  if (rev !== undefined) return run(command, { ...options, expectedRevision: rev });
  return options ? run(command, options) : run(command);
};

const hsText = (hs: string) => hs.length === 10 ? `${hs.slice(0, 4)}.${hs.slice(4, 6)}.${hs.slice(6)}` : hs;
/** 将整数分（bigint，默认非负；传入负数时保留负号）格式化为千分位两位小数金额文本。 */
const formatMinorBig = (cents: bigint): string => {
  const negative = cents < BigInt(0);
  const abs = negative ? -cents : cents;
  const whole = abs / BigInt(100);
  const frac = (abs % BigInt(100)).toString().padStart(2, '0');
  const wholeText = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${wholeText}.${frac}`;
};
/** 将申报商品金额（元）安全换算为整数分（BigInt 定点 half-up），超范围或非法返回 null。 */
export function safeCustomsItemMinor(amount: number): bigint | null {
  try {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return null;
    const parsed = parseMoneyMinor(amount);
    if (parsed !== null) {
      const cents = BigInt(parsed);
      return cents <= MAX_MONEY_MINOR_BIG ? cents : null;
    }
    const raw = String(amount);
    const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw);
    if (!match) return null;
    const frac = match[2] ?? '';
    const exp = match[3] ? Number(match[3]) : 0;
    if (!Number.isSafeInteger(exp)) return null;
    const digits = (match[1] + frac).replace(/^0+/, '');
    if (!digits) return BigInt(0);
    const shift = exp - frac.length + 2;
    let cents: bigint;
    if (shift >= 0) {
      if (digits.length + shift > 14) return null;
      cents = BigInt(digits) * (BigInt(10) ** BigInt(shift));
    } else {
      const drop = -shift;
      if (drop > digits.length) return BigInt(0);
      const kept = digits.slice(0, digits.length - drop);
      const firstDropped = digits[digits.length - drop];
      cents = (kept ? BigInt(kept) : BigInt(0)) + (firstDropped >= '5' ? BigInt(1) : BigInt(0));
    }
    return cents <= MAX_MONEY_MINOR_BIG ? cents : null;
  } catch {
    return null;
  }
}
const elementKey = (i: number) => 'element' + i;
const qtyWithUnit = (qty: number | string, unit?: string | null) => {
  const label = uiUnit(unit);
  return label ? `${qty} ${label}` : String(qty);
};
const LEGAL_UNIT_PATTERN = /\b(unit ")(件|套|条|双|个|千克|公斤|克|米|码|平方米|打|匹|卷|箱)(")/g;
export const translateCustomsBlocker = (message: string, locale: string) => {
  const translated = uiText(message);
  if (locale !== 'en-US') return translated;
  return translated.replace(LEGAL_UNIT_PATTERN, (_, prefix: string, unit: string, suffix: string) => `${prefix}${uiUnit(unit) || unit}${suffix}`);
};

export function classificationSpec(family: CustomsFamily, run: MistRunFn, old?: CustomsClassification, seed?: { hsCode: string; declaredName: string; styles: string[] }, expectedRevision?: number): ModuleEditorSpec & { requiredPerm?: 'customsCompany' } {
  const labels = CUSTOMS_ELEMENT_LABELS[family], defaults = defaultLegalUnits(family === 'garment' ? '6203' : '5112');
  return {
    requiredPerm: 'customsCompany',
    title: old ? `修改商品归类 ${old.code}` : `新建${uiText(CUSTOMS_FAMILY_LABEL[family])}商品归类`, submitLabel: old ? '保存修改' : '建立归类',
    fields: [
      field('hsCode', '商品编号（10 位）'),
      field('declaredName', '申报品名'),
      { ...field('styles', '适用款号'), hint: '多个款号用逗号分隔' },
      ...(family==='fabric'?[{...field('colors','适用颜色','text',false),hint:'留空适用全部颜色；多个颜色用逗号分隔'}]:[]),
      field('brandType', '品牌类型', 'select', true, CUSTOMS_BRAND_TYPES.map(([v, l]) => ({ value: v, label: `${v} ${l}` }))),
      field('preference', '出口享惠情况', 'select', true, CUSTOMS_PREFERENCES.map(([v, l]) => ({ value: v, label: `${v} ${l}` }))),
      ...labels.map((label, i) => CUSTOMS_ELEMENT_OPTIONS[label] ? field(elementKey(i), label, 'choice', true, CUSTOMS_ELEMENT_OPTIONS[label]) : field(elementKey(i), label)),
      { ...field('legalUnit', '法定第一单位', 'choice', false), optionsOf: () => localizedUnitOptions(CUSTOMS_UNITS), strict: true, hint: `留空按编号默认（${family === 'garment' ? '西服套装为套，其他服装为件' : '机织面料为米，针织面料为千克'}）` },
      { ...field('secondUnit', '法定第二单位', 'choice', false), optionsOf: () => localizedUnitOptions(CUSTOMS_UNITS), strict: true, hint: ui`默认${uiText(defaults.secondUnit || '无')}` },
      field('note', '备注', 'textarea', false),
    ],
    initialValues: { hsCode: old?.hsCode || seed?.hsCode || '', declaredName: old?.declaredName || seed?.declaredName || '', styles: old?.styles.join(', ') || seed?.styles.join(', ') || '', colors:old?.colors?.join(', ')||'', brandType: old?.brandType || '0', preference: old?.preference || '0', ...Object.fromEntries(labels.map((_, i) => [elementKey(i), old?.elements[i] || (labels[i] === '品牌' ? '无品牌' : '')])), legalUnit: old?.legalUnit || '', secondUnit: old ? old.secondUnit : defaults.secondUnit, note: old?.note || '' },
    submit: (v: ModuleValues) => runAtRevision(run, { type: 'fulfillment.customs.classify.save', payload: { ...(old ? { id: old.id } : {}), family, hsCode: text(v, 'hsCode'), declaredName: text(v, 'declaredName'), styles: text(v, 'styles').split(/[,，、\s]+/).filter(Boolean), ...(family==='fabric'?{colors:text(v,'colors').split(/[,，、]/).map(value=>value.trim()).filter(Boolean)}:{}), brandType: text(v, 'brandType'), preference: text(v, 'preference'), elements: labels.map((_, i) => text(v, elementKey(i))), legalUnit: text(v, 'legalUnit'), secondUnit: text(v, 'secondUnit'), note: text(v, 'note') } } as MistCommand, expectedRevision),
  };
}

export function CustomsClassificationLedger({ state, domain, needle, can, locked, open, run, onSwitchDomain, scopeKey = '' }: { state: MistState; domain: CustomsFamily; needle: string; can: boolean; locked: boolean; open: (spec: ModuleEditorSpec) => void; run: MistRunFn; onSwitchDomain?: (next: CustomsFamily) => void; scopeKey?: string }) {
  const locale = useInterfaceLanguage();
  const { workspace, getLiveRevision } = useMistWorkspace();
  const getLiveRevisionRef = React.useRef(getLiveRevision);
  getLiveRevisionRef.current = getLiveRevision;
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const hiddenClassNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskClassText = React.useCallback(
    (raw?: string | null) => (raw && hiddenClassNames.length ? replaceHiddenCounterpartyNames(raw, hiddenClassNames) : (raw || '')),
    [hiddenClassNames],
  );
  const stripClassSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, hiddenClassNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenClassNames, canReadCustomers, canReadSuppliers],
  );
  const workspaceId = workspace?.id ?? '';
  const ledgerScope = `${session?.sessionKey ?? session?.user?.id ?? ''}\0${workspaceId}\0${scopeKey}`;
  const renderedRevision = validRevision(workspace?.revision);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const activeScopeRef = React.useRef(ledgerScope);
  const scopeEpochRef = React.useRef(0);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const mountedRef = React.useRef(true);
  const computeLiveRevision = () => {
    const fromGetter = validRevision(getLiveRevisionRef.current?.());
    const fromProp = renderedRevisionRef.current;
    const fromWorkspace = fromGetter !== undefined && fromProp !== undefined
      ? Math.max(fromGetter, fromProp)
      : (fromGetter ?? fromProp);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined
      ? Math.max(fromWorkspace, fromReceipt)
      : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const noteReceiptRevision = (result: unknown, usedRevision: number | undefined) => {
    const rev = validRevision((result as { revision?: unknown } | null | undefined)?.revision);
    if (rev !== undefined) {
      if (consumedRevisionRef.current !== undefined && rev > consumedRevisionRef.current) {
        consumedRevisionRef.current = undefined;
      }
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
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [showVoided, setShowVoided] = React.useState(false);
  const allClassifications = readCustomsClassifications(state);
  const all = allClassifications.filter(c => c.family === domain);
  const otherDomain: CustomsFamily = domain === 'fabric' ? 'garment' : 'fabric';
  const otherCount = allClassifications.filter(c => c.family === otherDomain && !c.voided).length;
  const rows = all.filter(c => (showVoided || !c.voided) && (!needle || `${c.code} ${c.hsCode} ${stripClassSearch(c.declaredName)} ${c.styles.map(stripClassSearch).join(' ')} ${(c.colors||[]).map(stripClassSearch).join(' ')}`.toLowerCase().includes(needle)));
  const pagination = useTablePagination(rows.length, JSON.stringify([scopeKey, domain, needle, showVoided]));
  const pagedRows = rows.slice(pagination.start, pagination.end);
  const liveRef = React.useRef({ state, scopeKey, ledgerScope, run, canReadCustomers, canReadSuppliers });
  React.useLayoutEffect(() => {
    renderedRevisionRef.current = renderedRevision;
    liveRef.current = { state, scopeKey, ledgerScope, run, canReadCustomers, canReadSuppliers };
    if (activeScopeRef.current !== ledgerScope) {
      activeScopeRef.current = ledgerScope;
      scopeEpochRef.current += 1;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
    }
    if (
      renderedRevision !== undefined &&
      consumedRevisionRef.current !== undefined &&
      renderedRevision > consumedRevisionRef.current
    ) {
      consumedRevisionRef.current = undefined;
    }
  }, [ledgerScope, renderedRevision, state, scopeKey, run, canReadCustomers, canReadSuppliers]);
  const guardClassification = (source: CustomsClassification): { runner: MistRunFn } => {
    const sourceScopeKey = scopeKey;
    const sourceLedgerScope = ledgerScope;
    const sourceEpoch = scopeEpochRef.current;
    let openedRevision = computeLiveRevision();
    const basis = generatedDocFingerprint(source);
    const runner: MistRunFn = (command, options) => {
      const checked = liveRef.current;
      if (!mountedRef.current || scopeEpochRef.current !== sourceEpoch || checked.ledgerScope !== sourceLedgerScope || checked.scopeKey !== sourceScopeKey) {
        return Promise.reject(new Error('商品归类已更新，请重新打开后核对'));
      }
      const current = readCustomsClassifications(checked.state).find(x => x.id === source.id);
      if (!current || current.voided || generatedDocFingerprint(current) !== basis) {
        return Promise.reject(new Error('商品归类已更新，请重新打开后核对'));
      }
      if (command.type === 'fulfillment.customs.classify.save') {
        const liveHidden = collectHiddenTextTokens(
          checked.state,
          { canReadCustomers: checked.canReadCustomers, canReadSuppliers: checked.canReadSuppliers },
          hiddenSideContactData(checked.state, checked.canReadCustomers, checked.canReadSuppliers).hiddenTerms,
        );
        if (classificationHasHidden(current, liveHidden)) {
          return Promise.reject(new Error('当前账号无权查看该商品归类包含的保密信息，暂不可编辑'));
        }
      }
      const usedRevision = validRevision(options?.expectedRevision) ?? openedRevision;
      return Promise.resolve(runAtRevision(checked.run, command, openedRevision, options)).then(res => {
        if (mountedRef.current && scopeEpochRef.current === sourceEpoch && activeScopeRef.current === sourceLedgerScope) {
          noteReceiptRevision(res, usedRevision);
        }
        return res;
      }).catch(err => {
        if (mountedRef.current && scopeEpochRef.current === sourceEpoch && activeScopeRef.current === sourceLedgerScope && isRevisionConflictError(err)) {
          consumedRevisionRef.current = undefined;
          const refreshed = computeLiveRevision();
          if (refreshed !== undefined) openedRevision = refreshed;
        }
        throw err;
      });
    };
    return { runner };
  };
  const openNewClassification = () => {
    const sourceScopeKey = scopeKey;
    const sourceLedgerScope = ledgerScope;
    const sourceEpoch = scopeEpochRef.current;
    let openedRevision = computeLiveRevision();
    const runner: MistRunFn = (command, options) => {
      const checked = liveRef.current;
      if (!mountedRef.current || scopeEpochRef.current !== sourceEpoch || checked.ledgerScope !== sourceLedgerScope || checked.scopeKey !== sourceScopeKey) {
        return Promise.reject(new Error('工作区已切换，请重新打开后核对'));
      }
      const usedRevision = validRevision(options?.expectedRevision) ?? openedRevision;
      return Promise.resolve(runAtRevision(checked.run, command, openedRevision, options)).then(res => {
        if (mountedRef.current && scopeEpochRef.current === sourceEpoch && activeScopeRef.current === sourceLedgerScope) {
          noteReceiptRevision(res, usedRevision);
        }
        return res;
      }).catch(err => {
        if (mountedRef.current && scopeEpochRef.current === sourceEpoch && activeScopeRef.current === sourceLedgerScope && isRevisionConflictError(err)) {
          consumedRevisionRef.current = undefined;
          const refreshed = computeLiveRevision();
          if (refreshed !== undefined) openedRevision = refreshed;
        }
        throw err;
      });
    };
    open(classificationSpec(domain, runner));
  };
  const voidSpec = (c: CustomsClassification): ModuleEditorSpec => {
    const { runner: guardedRun } = guardClassification(c);
    return { title: `作废商品归类 ${c.code}`, submitLabel: '作废此条', submitVariant: 'danger', description: '作废后不再用于新生成的申报商品项；已生成的保留原样。', fields: [field('reason', '作废原因', 'textarea')], initialValues: { reason: '' }, submit: v => guardedRun({ type: 'fulfillment.customs.classify.void', payload: { id: c.id, reason: text(v, 'reason') } } as MistCommand) };
  };
  const isRowScopedLedger = Array.isArray(workspace?.access?.manageableCustomerIds);
  const canClassify = can && !isRowScopedLedger;
  const columns: Column<CustomsClassification>[] = [
    { key: 'code', header: '归类 / 商品编号', width: 'minmax(150px,1fr)', render: c => <div className="mist-col" style={{ gap: 2 }}><Mono>{hsText(c.hsCode)}</Mono><small className="mist-muted">{c.code}{uiText(c.voided ? ' · 已作废' : '')}</small></div> },
    { key: 'name', header: '申报品名', width: 'minmax(140px,1.2fr)', render: c => <span>{maskClassText(c.declaredName)}</span> },
    { key: 'elements', header: '申报要素', hideOnMobile: true, render: c => <small>{[c.brandType, c.preference, ...c.elements.map(e => maskClassText(e))].join('|')}</small> },
    { key: 'unit', header: '法定单位', width: '100px', hideOnMobile: true, render: c => [uiUnit(c.legalUnit), uiUnit(c.secondUnit)].filter(Boolean).join(' / ') },
    { key: 'styles', header: '适用款号', width: 'minmax(120px,1fr)', preserveCell: true, render: c => c.styles.map(st => maskClassText(st)).join(locale === 'en-US' ? ', ' : '、')+(c.family==='fabric'?` · ${c.colors?.length?c.colors.map(col => maskClassText(col)).join(locale === 'en-US' ? ', ' : '、'):uiText('全部颜色')}`:'') },
    ...(canClassify ? [{ key: 'act', header: '', width: 'minmax(160px, 200px)', align: 'right' as const, render: (c: CustomsClassification) => {
      const hiddenEditBlocked = classificationHasHidden(c, hiddenClassNames);
      return c.voided ? <span className="mist-muted">{maskClassText(c.voided.reason)}</span> : <span className="mist-row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}><Button size="sm" icon={Pencil} disabled={locked || hiddenEditBlocked} title={hiddenEditBlocked ? uiText('当前账号无权查看该商品归类包含的保密信息，暂不可编辑') : undefined} aria-label={ui`修改 ${c.code}`} onClick={() => { if (hiddenEditBlocked) return; const g = guardClassification(c); open(classificationSpec(c.family, g.runner, c)); }}>{uiText("修改")}</Button><Button size="sm" variant="danger" icon={Ban} disabled={locked} aria-label={ui`作废此条 ${c.code}`} onClick={() => open(voidSpec(c))}>{uiText("作废此条")}</Button></span>;
    } }] : []),
  ];
  return <div className="mist-section"><Card data-customs-classifications>
    <CardHeader title={ui`${uiText(CUSTOMS_FAMILY_LABEL[domain])}商品归类 · ${all.filter(c => !c.voided).length}`}
      tools={<span className="mist-row"><Button size="sm" onClick={() => setShowVoided(v => !v)}>{uiText(showVoided ? '隐藏已作废' : '显示已作废')}</Button>{canClassify && <Button size="sm" variant="primary" icon={Plus} disabled={locked} onClick={openNewClassification}>{uiText("新建归类")}</Button>}</span>} />
    <DataTable ariaLabel={uiText("商品归类库")} rows={pagedRows} rowKey={c => c.id} columns={columns} footer={pagination.pages > 1 ? <Pagination page={pagination.page} pages={pagination.pages} onChange={pagination.setPage} /> : undefined} empty={all.length ? <EmptyState compact title={uiText('没有符合条件的归类')} /> : otherCount > 0 && onSwitchDomain ? <EmptyState compact title={ui`尚未建立${uiText(CUSTOMS_FAMILY_LABEL[domain])}商品归类`} description={ui`${uiText(CUSTOMS_FAMILY_LABEL[otherDomain])}业务已有 ${otherCount} 条有效归类`} action={<span className="mist-row"><Button size="sm" onClick={() => onSwitchDomain(otherDomain)}>{ui`切换到${uiText(CUSTOMS_FAMILY_LABEL[otherDomain])}业务`}</Button>{canClassify && <Button size="sm" icon={Plus} disabled={locked} onClick={openNewClassification}>{uiText("新建归类")}</Button>}</span>} /> : <EmptyState compact title={uiText('尚未建立商品归类')} action={canClassify ? <Button size="sm" icon={Plus} disabled={locked} onClick={openNewClassification}>{uiText("新建归类")}</Button> : undefined} />} />
  </Card></div>;
}

/** 手工微调一个商品项：只改申报品名、要素与法定数量；商品编号、成交数量与总价随归类与出运，不在这里改。 */
export function adjustItemSpec(c: FulfillmentCustoms, item: CustomsDeclarationItem, run: MistRunFn, expectedRevision?: number, maskText?: (raw?: string | null) => string): ModuleEditorSpec {
  const auto = generatedItem(item);
  const safeAuto = (raw: string) => (maskText ? maskText(raw) : raw);
  return {
    title: `调整申报商品项 ${item.no}`, submitLabel: '保存调整',
    fields: [
      { ...field('declaredName', '申报品名'), hint: `自动值：${safeAuto(auto.declaredName)}` },
      { ...field('elements', '申报要素', 'textarea'), hint: `按“|”分隔；自动值：${safeAuto(auto.elements)}` },
      { ...field('legalQty', uiUnit(item.legalUnit) ? ui`法定数量（${uiUnit(item.legalUnit)}）` : uiText('法定数量'), 'number'), min: customsQuantityStep(item.legalUnit), step: customsQuantityStep(item.legalUnit), hint: `自动值：${auto.legalQty}` },
      ...(item.secondUnit ? [{ ...field('secondQty', uiUnit(item.secondUnit) ? ui`第二数量（${uiUnit(item.secondUnit)}）` : uiText('第二数量'), 'number'), min: customsQuantityStep(item.secondUnit), step: customsQuantityStep(item.secondUnit), hint: `自动值：${auto.secondQty ?? '—'}` }] : []),
      { ...field('reason', '调整原因', 'textarea'), hint: undefined },
    ],
    initialValues: { declaredName: item.declaredName, elements: item.elements, legalQty: item.legalQty, ...(item.secondUnit ? { secondQty: item.secondQty ?? '' } : {}), reason: '' },
    issue: v => customsQuantityProblem(Number(v.legalQty), item.legalUnit, '法定数量') || (item.secondUnit ? customsQuantityProblem(Number(v.secondQty), item.secondUnit, '第二数量') : ''),
    submit: v => runAtRevision(run, { type: 'fulfillment.customs.item.adjust', payload: { id: c.id, no: item.no, declaredName: text(v, 'declaredName'), elements: text(v, 'elements'), legalQty: number(v, 'legalQty'), ...(item.secondUnit ? { secondQty: number(v, 'secondQty') } : {}), reason: text(v, 'reason') } } as MistCommand, expectedRevision),
  };
}

export function CustomsItemsBlock({ record: c, state, can, locked, run, open, onClassify }: { record: FulfillmentCustoms; state: MistState; can: boolean; locked: boolean; run: MistRunFn; open: (spec: ModuleEditorSpec) => void; onClassify: () => void }) {
  const locale = useInterfaceLanguage();
  const { workspace, getLiveRevision } = useMistWorkspace();
  const getLiveRevisionRef = React.useRef(getLiveRevision);
  getLiveRevisionRef.current = getLiveRevision;
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const hiddenItemNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskItemText = React.useCallback(
    (raw?: string | null) => (raw && hiddenItemNames.length ? replaceHiddenCounterpartyNames(raw, hiddenItemNames) : (raw || '')),
    [hiddenItemNames],
  );
  const maskItemPort = React.useCallback(
    (raw?: string | null) => maskItemText(maskSupplierLocation(raw, state, canReadSuppliers)),
    [maskItemText, state, canReadSuppliers],
  );
  const liveItemStateRef = React.useRef({ state, canReadCustomers, canReadSuppliers });
  liveItemStateRef.current = { state, canReadCustomers, canReadSuppliers };
  const workspaceId = workspace?.id ?? '';
  const workspaceScopeKey = `${session?.sessionKey ?? session?.user?.id ?? ''}\0${workspaceId}`;
  const recordKey = `${workspaceScopeKey}\0${c.id}`;
  const renderedRevision = validRevision(workspace?.revision);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const runRef = React.useRef(run);
  const [actionError, setActionError] = React.useState('');
  const [, bumpInFlight] = React.useState(0);
  const mountedRef = React.useRef(true);
  const inFlightIdsRef = React.useRef<Map<string, symbol>>(new Map());
  const currentKeyRef = React.useRef(recordKey);
  const activeWorkspaceScopeRef = React.useRef(workspaceScopeKey);
  const activeScopeRef = React.useRef(recordKey);
  const opEpochRef = React.useRef(0);
  const dialogEpochRef = React.useRef(0);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const prevLayoutKeyRef = React.useRef(recordKey);
  React.useLayoutEffect(() => {
    renderedRevisionRef.current = renderedRevision;
    runRef.current = run;
    currentKeyRef.current = recordKey;
    if (activeWorkspaceScopeRef.current !== workspaceScopeKey) {
      activeWorkspaceScopeRef.current = workspaceScopeKey;
      opEpochRef.current += 1;
      dialogEpochRef.current += 1;
      inFlightIdsRef.current.clear();
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
    }
    if (activeScopeRef.current !== recordKey) {
      activeScopeRef.current = recordKey;
      dialogEpochRef.current += 1;
    }
    if (
      renderedRevision !== undefined &&
      consumedRevisionRef.current !== undefined &&
      renderedRevision > consumedRevisionRef.current
    ) {
      consumedRevisionRef.current = undefined;
    }
  }, [workspaceScopeKey, recordKey, renderedRevision, run]);
  const computeLiveRevision = () => {
    const fromGetter = validRevision(getLiveRevisionRef.current?.());
    const fromProp = renderedRevisionRef.current;
    const fromWorkspace = fromGetter !== undefined && fromProp !== undefined
      ? Math.max(fromGetter, fromProp)
      : (fromGetter ?? fromProp);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined
      ? Math.max(fromWorkspace, fromReceipt)
      : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const noteReceiptRevision = (result: unknown, usedRevision: number | undefined) => {
    const rev = validRevision((result as { revision?: unknown } | null | undefined)?.revision);
    if (rev !== undefined) {
      if (consumedRevisionRef.current !== undefined && rev > consumedRevisionRef.current) {
        consumedRevisionRef.current = undefined;
      }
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
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  React.useLayoutEffect(() => {
    if (prevLayoutKeyRef.current === recordKey) return;
    prevLayoutKeyRef.current = recordKey;
    setActionError('');
  }, [recordKey]);
  const submitting = inFlightIdsRef.current.has(recordKey);
  const guardDialogRun = (): { runner: MistRunFn } => {
    const capturedKey = recordKey;
    const capturedEpoch = opEpochRef.current;
    const capturedDialogEpoch = dialogEpochRef.current;
    let openedRevision = computeLiveRevision();
    const runner: MistRunFn = (command, options) => {
      if (
        !mountedRef.current ||
        opEpochRef.current !== capturedEpoch ||
        dialogEpochRef.current !== capturedDialogEpoch ||
        currentKeyRef.current !== capturedKey
      ) {
        return Promise.reject(new Error('报关资料已更新，请重新打开后核对'));
      }
      if (command.type === 'fulfillment.customs.item.adjust') {
        const liveCtx = liveItemStateRef.current;
        const liveHidden = collectHiddenTextTokens(
          liveCtx.state,
          { canReadCustomers: liveCtx.canReadCustomers, canReadSuppliers: liveCtx.canReadSuppliers },
          hiddenSideContactData(liveCtx.state, liveCtx.canReadCustomers, liveCtx.canReadSuppliers).hiddenTerms,
        );
        const liveCustoms = liveCtx.state.fulfillment.customs.find(x => x.id === c.id);
        const targetNo = (command.payload as { no?: number }).no;
        const liveItem = liveCustoms?.items?.find(x => x.no === targetNo);
        if (liveItem && customsItemHasHidden(liveItem, liveHidden)) {
          return Promise.reject(new Error('当前账号无权查看该商品项包含的保密信息，暂不可调整'));
        }
      }
      const usedRevision = validRevision(options?.expectedRevision) ?? openedRevision;
      return Promise.resolve(runAtRevision(runRef.current, command, openedRevision, options)).then(res => {
        if (
          mountedRef.current &&
          opEpochRef.current === capturedEpoch &&
          dialogEpochRef.current === capturedDialogEpoch &&
          currentKeyRef.current === capturedKey
        ) {
          noteReceiptRevision(res, usedRevision);
        }
        return res;
      }).catch(err => {
        if (
          mountedRef.current &&
          opEpochRef.current === capturedEpoch &&
          dialogEpochRef.current === capturedDialogEpoch &&
          currentKeyRef.current === capturedKey &&
          isRevisionConflictError(err)
        ) {
          consumedRevisionRef.current = undefined;
          const refreshed = computeLiveRevision();
          if (refreshed !== undefined) openedRevision = refreshed;
        }
        throw err;
      });
    };
    return { runner };
  };
  const executeAction = (command: MistCommand) => {
    const capturedKey = recordKey;
    const capturedEpoch = opEpochRef.current;
    const capturedRevision = computeLiveRevision();
    if (locked || inFlightIdsRef.current.has(capturedKey)) return;
    const token = Symbol('customs-items-action');
    inFlightIdsRef.current.set(capturedKey, token);
    setActionError('');
    bumpInFlight(v => v + 1);
    void (async () => {
      try {
        const receipt = await runAtRevision(run, command, capturedRevision);
        if (
          mountedRef.current &&
          opEpochRef.current === capturedEpoch &&
          currentKeyRef.current === capturedKey
        ) {
          noteReceiptRevision(receipt, capturedRevision);
        }
      } catch (err) {
        if (
          mountedRef.current &&
          opEpochRef.current === capturedEpoch &&
          currentKeyRef.current === capturedKey
        ) {
          setActionError(err instanceof Error && err.message ? err.message : uiText('报关操作未完成'));
        }
      } finally {
        if (inFlightIdsRef.current.get(capturedKey) === token) {
          inFlightIdsRef.current.delete(capturedKey);
        }
        if (mountedRef.current && currentKeyRef.current === capturedKey) {
          bumpInFlight(v => v + 1);
        }
      }
    })();
  };
  const s = state.fulfillment.shipments.find(x => x.id === c.shipmentId);
  const draft = s ? draftCustomsDeclaration(state, s) : undefined;
  const items = c.items || [], stale = customsItemsStale(state, c);
  const closed = !s || s.state === 'departed' || s.state === 'cancelled';
  const statusLocked = c.status === 'submitted' || c.status === 'cleared';
  const statusLockReason = c.status === 'cleared' ? '已放行的报关记录不可改动' : c.status === 'submitted' ? '已申报的报关记录不可改动，请先由后勤退回草稿' : false;
  const reason = !can ? '需要报关单证权限' : statusLockReason || (closed ? '出运已离港或已取消' : draft?.blockers.length ? '先处理下列问题' : false);
  const isRowScopedItems = Array.isArray(workspace?.access?.manageableCustomerIds);
  const editable = can && !statusLocked && !closed;
  const busy = locked || submitting;
  // 本票尚未归类的款号：从报关记录直接建立归类，预填款号、品名与记录上的 10 位商品编号。
  const family: CustomsFamily = s?.domain === 'fabric' ? 'fabric' : 'garment';
  const unclassified = s ? [...new Map(s.lines.map(l => state.orderLines.find(ol => ol.id === l.lineId)).filter((ol): ol is NonNullable<typeof ol> => !!ol?.style && !classificationForStyle(state, ol.style)).map(ol => [ol.style, ol])).values()] : [];
  const seed = unclassified.length ? { hsCode: hsDigits(c.hsCode || '').length === 10 && !c.hsCode.includes('/') ? hsDigits(c.hsCode) : '', declaredName: unclassified.length === 1 ? unclassified[0].name : '', styles: unclassified.map(ol => ol.style) } : undefined;
  const seedHasHidden = Boolean(seed && [seed.declaredName, ...seed.styles].some(v => declTextHasHidden(v, hiddenItemNames)));
  const totalsMinor = new Map<string, bigint>();
  const invalidCurrencies = new Set<string>();
  const currencies: string[] = [];
  for (const i of items) {
    if (!currencies.includes(i.currency)) currencies.push(i.currency);
    const minor = safeCustomsItemMinor(i.amount);
    if (minor === null) invalidCurrencies.add(i.currency);
    else totalsMinor.set(i.currency, (totalsMinor.get(i.currency) ?? BigInt(0)) + minor);
  }
  const columns: Column<CustomsDeclarationItem>[] = [
    { key: 'no', header: '项号', width: '52px', render: i => i.no },
    { key: 'hs', header: '商品编号', width: '120px', render: i => <Mono>{hsText(i.hsCode)}</Mono> },
    { key: 'name', header: '商品名称及规格型号', width: 'minmax(200px,2fr)', render: i => <div className="mist-col" style={{ gap: 2 }}><b>{maskItemText(i.declaredName)}</b><small className="mist-muted">{maskItemText(i.elements)}</small>{i.adjusted && <small data-customs-item-adjusted={i.no}><Pill tone="warn">{uiText("手工调整")}</Pill> {i.adjusted.fields.map(k => uiText(CUSTOMS_FIELD_LABEL[k])).join(locale === 'en-US' ? ', ' : '、')} · {i.adjusted.actor} · {maskItemText(i.adjusted.reason)}</small>}</div> },
    { key: 'qty', header: '数量及单位', width: 'minmax(120px,1fr)', render: i => <div className="mist-col" style={{ gap: 2 }}><span>{qtyWithUnit(i.quantity, i.unit)}</span><small className="mist-muted">{uiText("法定 ")}{qtyWithUnit(i.legalQty, i.legalUnit)}{i.secondUnit ? <> · {qtyWithUnit(i.secondQty ?? '—', i.secondUnit)}</> : ''}</small></div> },
    { key: 'price', header: '单价 / 总价', width: '140px', align: 'right', render: i => { const lineMinor = safeCustomsItemMinor(i.amount); return <div className="mist-col" style={{ gap: 2 }}><span>{typeof i.unitPrice === 'number' && Number.isFinite(i.unitPrice) && i.unitPrice >= 0 ? i.unitPrice : '—'}</span><b>{i.currency} {lineMinor === null ? '—' : formatMinorBig(lineMinor)}</b></div>; } },
    ...(editable ? [{ key: 'act', header: '', width: '84px', align: 'right' as const, render: (i: CustomsDeclarationItem) => {
      const itemHidden = customsItemHasHidden(i, hiddenItemNames);
      return <Button size="sm" icon={Pencil} disabled={busy || itemHidden} title={itemHidden ? uiText('当前账号无权查看该商品项包含的保密信息，暂不可调整') : undefined} aria-label={ui`调整商品项 ${i.no}`} onClick={() => { if (itemHidden) return; const g = guardDialogRun(); open(adjustItemSpec(c, i, g.runner, undefined, maskItemText)); }}>{uiText("调整")}</Button>;
    } }] : []),
  ];
  return <DetailBlock title={uiText("申报商品项")} aside={items.length ? <span className="mist-muted">{c.itemsBy} · {c.itemsAt?businessWhen(c.itemsAt):'—'}</span> : undefined}>
    {items.length > 0 ? <>
      {stale && c.status !== 'cleared' && <Banner tone="warn" title={uiText("出运或装箱已变化")}>{uiText("已生成的商品项与当前出运明细、装箱或归类不一致，请重新生成后再交报关行。")}</Banner>}
      {items.some(i => i.adjusted) && <span className="mist-note">{uiText("重新生成时，自动值没变的字段保留手工调整；归类、出运或装箱改动导致自动值变化的字段以新值为准。")}</span>}
      <DataTable ariaLabel={ui`${c.code} 申报商品项`} rows={items} rowKey={i => String(i.no)} columns={columns} />
      <Facts cols={4} items={[{ label: '件数', value: typeof c.packages === 'number' && Number.isFinite(c.packages) ? qtyWithUnit(c.packages, '件') : '—' }, { label: '毛重', value: typeof c.grossWeight === 'number' && Number.isFinite(c.grossWeight) ? `${c.grossWeight} kg` : '—' }, { label: '净重', value: typeof c.netWeight === 'number' && Number.isFinite(c.netWeight) ? `${c.netWeight} kg` : '—' }, { label: '总价', value: currencies.map(cur => invalidCurrencies.has(cur) ? `${cur} —` : `${cur} ${formatMinorBig(totalsMinor.get(cur) ?? BigInt(0))}`).join(' / ') }]} />
    </> : <span className="mist-note">{uiText("尚未生成")}</span>}
    {actionError && <Banner tone="bad" title={uiText("报关操作未完成")}><span>{actionError}</span></Banner>}
    {c.status !== 'cleared' && draft && draft.blockers.length > 0 && <Banner tone="warn" title={uiText("还不能生成")}><span>{draft.blockers.map(b => maskItemText(translateCustomsBlocker(b, locale))).join(locale === 'en-US' ? '; ' : '；')}</span></Banner>}
    {can && c.status !== 'cleared' && <ActionBar busy={busy} actions={[
      { label: items.length ? '重新生成商品项' : '生成申报商品项', icon: ListChecks, primary: editable && (!items.length || stale), reason, guideKey: 'customs.items-generate', sensitive: true, onClick: () => executeAction({ type: 'fulfillment.customs.items', payload: { id: c.id } } as MistCommand) },
      ...(seed && editable && !isRowScopedItems ? [{ label: '为本票款号建立归类', icon: Plus, reason: seedHasHidden ? '当前账号无权查看待归类款号包含的保密信息，暂不可预填建立' : false, onClick: () => { if (seedHasHidden) return; const g = guardDialogRun(); open(classificationSpec(family, g.runner, undefined, seed)); } }] : []),
      { label: '维护商品归类', onClick: onClassify },
    ] as ReasonedAction[]} />}
    {s && <ActionBar busy={busy} actions={[
      { label: '导出商品项 Excel', icon: Download, onClick: () => downloadModuleXlsx(`${c.code}-申报商品项.xlsx`, [{ name: '申报商品项', headers: ['项号', '商品编号', '商品名称', '申报要素', '成交数量', '成交单位', '法定数量', '法定单位', '第二数量', '第二单位', '单价', '总价', '币制', '原产国', '最终目的国'], rows: items.map(i => [i.no, hsText(i.hsCode), maskItemText(i.declaredName), maskItemText(i.elements), i.quantity, i.unit, i.legalQty, i.legalUnit, i.secondQty ?? '', i.secondUnit, i.unitPrice, i.amount, i.currency, maskItemPort(i.origin), maskItemPort(i.destination)]) }, { name: '表头', headers: ['项目', '内容'], rows: [['出运', s.code], ['收货人', canReadCustomers ? maskItemPort(s.consignee) : (s.consignee ? uiText('已隐藏') : '')], ['起运港', maskItemPort(s.portOfLoading)], ['目的港', maskItemPort(s.portOfDischarge)], ['成交方式', maskItemText(s.incoterm)], ['件数', c.packages ?? ''], ['毛重 kg', c.grossWeight ?? ''], ['净重 kg', c.netWeight ?? ''], ['报关行', canReadSuppliers ? maskItemText(c.broker) : (c.broker ? uiText('已隐藏') : '')], ['贸易方式', maskItemText(c.tradeMode)]] }]), reason: !items.length ? '请先生成申报商品项' : false },
      { label: '生成报关单草稿', icon: FileText, sensitive: true, onClick: () => executeAction({ type: 'fulfillment.documents.generate', payload: { shipmentId: s.id, type: 'CD' } } as MistCommand), reason: !can ? '需要报关单证权限' : documentGenerationBlocker(state, s, 'CD') || false },
      { label: '生成报关委托书', icon: FileText, sensitive: true, onClick: () => executeAction({ type: 'fulfillment.documents.generate', payload: { shipmentId: s.id, type: 'CDA' } } as MistCommand), reason: !can ? '需要报关单证权限' : documentGenerationBlocker(state, s, 'CDA') || false },
    ] as ReasonedAction[]} />}
  </DetailBlock>;
}
