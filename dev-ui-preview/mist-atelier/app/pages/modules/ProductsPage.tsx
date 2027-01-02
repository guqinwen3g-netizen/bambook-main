import React from 'react';
import { View } from '../../../../../types';
import { LoadingRows } from '../../PageLoading';
import { isEnglishCatalogueLoaded, uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { businessDate, businessNow } from '../../runtime/businessClock';
import { BaseDataImportButton } from './BaseDataImport';
import { useRouteDraft } from './useRouteDraft';
import { Plus } from 'lucide-react';
import { Banner, Button, Dropdown, IdentityHeader, KeyValue, Mono, ObjectCell, ObjectStage, Tabs } from '../../../../../components/mist';
import { PRODUCT_SPEC_FIELDS, type MarketCommand, type MarketProduct, type MarketSupplier } from '../../../../../server/src/shared/mistMarket';
import { supplierBusinessDay, productionSupplierUnavailableReason } from '../../../../../server/src/shared/mistSupplierStatus';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../../server/src/shared/mistRelationHold';
import type { MistState } from '../../../../../server/src/shared/mistWorkspace';
import { PRODUCT_CATEGORY_LABEL, ProductProfile, ProductThumb, useProductImage, productPriceText, productSpecSummary } from './ProductParts';
import { ModuleWorkbench, type ModuleEditorSpec, type ModuleField } from './ModuleWorkbench';
import { COMMON_COLORS, CURRENCIES, FABRIC_WEIGHT_PRESETS, FABRIC_WIDTH_PRESETS, FINISHES, GARMENT_CATEGORIES, TRIM_SIZES, TRIM_TYPES, UNITS, WEAVES, YARN_COUNTS, localizedUnitOptions, seasonOptions } from '../../runtime/tradeOptions';
import {
  MarketActionEditor,
  MarketAttachments,
  MarketDetailCard,
  MarketHistory,
  marketCsv,
  marketField,
  marketFormValues,
  marketLabels,
  marketOpts,
  marketStatus,
  marketText,
  preferredMarketCurrency,
  useMarket,
} from './marketShared';
import { isRevisionConflictError, maxValidRevision } from './useRevisionLock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

/** Preview stage: the primary image only; the gallery and supplementary images live on the full record. */
function ProductStage({ row, displayName }: { row: MarketProduct; displayName?: string }) {
  const { file, src, images, failed } = useProductImage(row, 'cutout-display');
  if (!images.length || failed) return null;
  const alt = displayName ?? row.name;
  return src && file ? <ObjectStage src={src} alt={alt} preserveAlt topRight={images.length > 1 ? ui`${images.length} 张图` : undefined} /> : <div className="mist-stage" role="status" aria-label={uiText("正在读取图片")} />;
}

function ProductImage({ row, displayName, maskText }: { row: MarketProduct; displayName?: string; maskText?: (raw: string | null | undefined) => string }) {
  const [selected, setSelected] = React.useState<string>();
  React.useEffect(() => setSelected(undefined), [row.id]);
  const { file, src, images, failed, retry } = useProductImage(row, 'cutout-display', selected);
  if (!images.length) return null;
  const alt = displayName ?? row.name;
  const safeName = (raw: string) => (maskText ? maskText(raw) : raw);
  return <section aria-label={uiText("产品图片")} className="mist-col">
    {src && file ? <ObjectStage src={src} alt={alt} preserveAlt caption={safeName(file.name)} preserveCaption /> : failed ? <Banner tone="bad" title={uiText("图片未能加载")}><Button onClick={retry}>{uiText("重试")}</Button></Banner> : <LoadingRows label="正在读取图片…" rows={1} />}
    {images.length > 1 && <div className="mist-product-gallery" role="group" aria-label={uiText("选择产品图片")}>{images.map((image, index) => <Button key={image.id} size="sm" aria-pressed={image.id === file?.id} onClick={() => setSelected(image.id)}>{uiText(index === 0 ? '主图' : `补充图 ${index}`)} · {safeName(image.name)}</Button>)}</div>}
  </section>;
}

function productInput(row: MarketProduct) { const { id, createdAt, updatedAt, status, costMasked: _costMasked, supplierMasked: _supplierMasked, ...input } = row; return input; }
function productSupplierOptions(state: MistState | null | undefined, suppliers: MarketSupplier[], currentId?: string, hideName = false) {
  const day = supplierBusinessDay(businessNow());
  const blockerOf = (s: MarketSupplier) => {
    const unavail = productionSupplierUnavailableReason(s, day);
    if (unavail) return hideName ? '当前不可用' : unavail;
    return (state ? supplierRelationArchivedReason(state, s.id, hideName) : '')
      || (state ? relationHoldReason(state, { supplierId: s.id }, hideName) : '');
  };
  if (hideName) {
    const current = currentId ? suppliers.find(s => s.id === currentId) : undefined;
    if (!current) return [];
    const reason = blockerOf(current);
    return [{ value: current.id, label: reason ? ui`${uiText('已隐藏')} · 原供应商（${uiText(reason)}）` : uiText('已隐藏'), preserveLabel: true }];
  }
  return suppliers.filter(s => s.id === currentId || !blockerOf(s)).map(s => {
    const reason = blockerOf(s);
    return {
      value: s.id,
      label: reason ? ui`${s.name} · 原供应商（${uiText(reason)}）` : s.name,
      preserveLabel: true,
    };
  });
}

export function ProductPage() {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const hostRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLElement | null>(null);
  const triggerRouteKeyRef = React.useRef<string | null>(null);
  const prevEditorOpenRef = React.useRef(false);
  const w = useMarket(), [filter, setFilter] = React.useState<'all' | MarketProduct['category']>('all'), [supplierFilter, setSupplierFilter] = React.useState('all'), [seasonFilter, setSeasonFilter] = React.useState('all'), [statusFilter, setStatusFilter] = React.useState<'active' | 'archived' | 'all'>('active'), [editor, setEditor] = useRouteDraft<ModuleEditorSpec | null>(null);
  const liveWRef = React.useRef(w);
  React.useLayoutEffect(() => { liveWRef.current = w; }, [w]);
  const routeKey = JSON.stringify(w.route);
  const isFullPageEditor = Boolean(editor && editor.fields.length > 3);
  const openEditor = (spec: ModuleEditorSpec) => {
    if (!editor && typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      triggerRef.current = document.activeElement;
      triggerRouteKeyRef.current = routeKey;
    }
    setEditor(spec);
  };
  React.useEffect(() => {
    const isOpen = Boolean(editor);
    if (prevEditorOpenRef.current && !isOpen) {
      const target = triggerRef.current;
      const capturedRouteKey = triggerRouteKeyRef.current;
      triggerRef.current = null;
      triggerRouteKeyRef.current = null;
      if (
        target &&
        capturedRouteKey === routeKey &&
        target.isConnected &&
        typeof document !== 'undefined' &&
        (document.activeElement === document.body || !document.activeElement) &&
        !document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        const disabled = ('disabled' in target && Boolean((target as HTMLButtonElement).disabled)) || target.getAttribute('aria-disabled') === 'true';
        if (!disabled && !target.closest('[hidden], [inert]')) {
          target.focus();
        }
      }
    }
    prevEditorOpenRef.current = isOpen;
  }, [editor, routeKey]);
  const can = w.session.hasPermission('products:write');
  const canRef = React.useRef(can);
  canRef.current = can;
  React.useEffect(() => {
    if (!can && !w.saving) setEditor(null);
  }, [can, w.saving, setEditor]);
  const canReadCost =
    w.session.hasPermission('procurement:write') ||
    w.session.hasPermission('reports:admin') ||
    w.session.hasPermission('pricing:read') ||
    w.session.hasPermission('sensitive:cost');
  const canReadSuppliers = w.session.hasPermission('suppliers:read');
  const canReadRelations = w.session.hasPermission('relations:read');
  const hiddenCounterpartyNames = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers: canReadRelations, canReadSuppliers }, hiddenSideContactData(w.state, canReadRelations, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadRelations, canReadSuppliers],
  );
  const maskProductText = (raw: string | null | undefined) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenCounterpartyNames) : '');
  const stripProductSearch = (raw: string | null | undefined) =>
    stripHiddenCounterpartyNames(raw, hiddenCounterpartyNames, { stripPlaceholders: !canReadRelations || !canReadSuppliers });
  const productContainsHiddenText = (row?: MarketProduct | null, names: readonly string[] = hiddenCounterpartyNames) => {
    if (!row || !names.length) return false;
    const fields = [
      row.name,
      (row as { nameEn?: string }).nameEn || '',
      row.composition,
      row.specification,
      row.color,
      row.season,
      row.note,
      ...Object.values(row.specs || {}),
    ];
    return fields.some(val => typeof val === 'string' && val.length > 0 && replaceHiddenCounterpartyNames(val, names, '__HIDDEN__') !== val);
  };
  const isDevWritableInScopeFor = (liveW: typeof w, devId?: string) => {
    const liveManageable = liveW.workspace?.access?.manageableCustomerIds;
    if (!Array.isArray(liveManageable)) return true;
    const d = liveW.state?.devs.find(x => x.id === devId);
    if (!d) return false;
    if (d.customerId && liveManageable.includes(d.customerId)) return true;
    const liveMeId = liveW.session.user?.id || '';
    if (liveMeId && d.ownerId === liveMeId) return true;
    const tv = liveW.workspace?.access?.teamViews ?? {};
    const inTv = (kind: string, id?: string) => Boolean(id && Object.values(tv).some(refs => refs?.some(r => r.kind === kind && r.id === id)));
    if (inTv('development', d.id)) return true;
    return (liveW.state?.crm?.opportunities ?? []).some(
      o => o.devIds?.includes(d.id) && ((liveMeId && o.ownerId === liveMeId) || inTv('opportunity', o.id)),
    );
  };
  const isDevWritableInScope = (devId?: string) => isDevWritableInScopeFor(w, devId);
  const supplierHidden = (row?: Pick<MarketProduct, 'supplierMasked'> | null) => Boolean(row?.supplierMasked) || !canReadSuppliers;
  const workspaceScopeKey = JSON.stringify([w.session.sessionKey ?? '', w.session.user?.id ?? '', w.session.user?.companyId ?? '', w.workspace?.id ?? '']);
  const workspaceRevision = validRevision(w.workspace?.revision);
  const workspaceRevisionRef = React.useRef(workspaceRevision);
  const mountedRef = React.useRef(false);
  const scopeEpochRef = React.useRef(0);
  const activeScopeRef = React.useRef(workspaceScopeKey);
  const lastReceiptRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const computeLiveRevision = () => {
    if (activeScopeRef.current !== workspaceScopeKey) {
      return validRevision(w.getLiveRevision?.()) ?? workspaceRevision;
    }
    const fromWorkspace = maxValidRevision(w.getLiveRevision?.(), workspaceRevisionRef.current, workspaceRevision);
    const fromReceipt = lastReceiptRevisionRef.current;
    const candidate = fromWorkspace !== undefined && fromReceipt !== undefined ? Math.max(fromWorkspace, fromReceipt) : (fromReceipt ?? fromWorkspace);
    const consumed = consumedRevisionRef.current;
    if (candidate !== undefined && consumed !== undefined && candidate <= consumed) return undefined;
    return candidate;
  };
  const noteReceiptRevision = (result: unknown, usedRevision: number | undefined) => {
    if (usedRevision === undefined && workspaceRevisionRef.current === undefined) return;
    const rev = validRevision((result as { revision?: unknown } | null)?.revision);
    if (rev !== undefined) {
      lastReceiptRevisionRef.current = lastReceiptRevisionRef.current === undefined ? rev : Math.max(lastReceiptRevisionRef.current, rev);
      if (consumedRevisionRef.current !== undefined && rev > consumedRevisionRef.current) consumedRevisionRef.current = undefined;
      return;
    }
    if (usedRevision !== undefined) {
      consumedRevisionRef.current = consumedRevisionRef.current === undefined ? usedRevision : Math.max(consumedRevisionRef.current, usedRevision);
    }
  };
  const captureCommand = () => {
    let capturedRevision = computeLiveRevision();
    const capturedEpoch = scopeEpochRef.current;
    const capturedScope = activeScopeRef.current;
    const isCurrent = () => mountedRef.current && scopeEpochRef.current === capturedEpoch && activeScopeRef.current === capturedScope;
    const exec = async (cmd: MarketCommand) => {
      if (!isCurrent()) throw new Error('页面上下文已变更，请重新打开操作');
      try {
        const res = await (capturedRevision !== undefined ? w.command(cmd, { expectedRevision: capturedRevision }) : w.command(cmd));
        if (isCurrent()) noteReceiptRevision(res, capturedRevision);
        return res;
      } catch (err) {
        if (isCurrent() && isRevisionConflictError(err)) {
          consumedRevisionRef.current = undefined;
          const refreshed = maxValidRevision(w.getLiveRevision?.(), computeLiveRevision());
          if (refreshed !== undefined) capturedRevision = refreshed;
        }
        throw err;
      }
    };
    return Object.assign(exec, { isCurrent });
  };
  React.useLayoutEffect(() => {
    mountedRef.current = true;
    workspaceRevisionRef.current = workspaceRevision;
    if (activeScopeRef.current !== workspaceScopeKey) {
      activeScopeRef.current = workspaceScopeKey;
      scopeEpochRef.current += 1;
      lastReceiptRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      triggerRef.current = null;
      triggerRouteKeyRef.current = null;
      setEditor(null);
    }
    if (workspaceRevision !== undefined && consumedRevisionRef.current !== undefined && workspaceRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [workspaceScopeKey, workspaceRevision, setEditor]);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
    };
  }, []);
  React.useLayoutEffect(() => {
    const root = hostRef.current;
    if (!root) return;
    const tag = (el: Element | null, key: string, label: string, kind?: string) => {
      if (!el) return;
      if (el.getAttribute('data-ai-guide') !== key) el.setAttribute('data-ai-guide', key);
      if (el.getAttribute('data-ai-guide-label') !== label) el.setAttribute('data-ai-guide-label', label);
      if (kind && el.getAttribute('data-ai-guide-kind') !== kind) el.setAttribute('data-ai-guide-kind', kind);
    };
    const sync = () => {
      if (root.hidden || root.querySelector('.mist-wizard')) return;
      const searchEl = root.querySelector('.mist-toolbar .mist-search');
      if (searchEl) {
        const createBtn = Array.from(root.querySelectorAll('.mist-page-head-acts button[data-variant="primary"]'))
          .find(b => !b.hasAttribute('data-ai-guide') || b.getAttribute('data-ai-guide') === 'products.create') ?? null;
        tag(createBtn, 'products.create', uiText('新建数字档案'));
        tag(searchEl, 'products.search', uiText('搜索数字档案'), 'input');
      }
    };
    sync();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(sync);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [locale, englishReady, can, editor]);
  const input = (row?: MarketProduct): ModuleEditorSpec => {
    const runLocked = captureCommand();
    const categories = ['garment', 'fabric', 'trimming'] as const;
    const units = { garment: '件', fabric: '米', trimming: '个' };
    const initialCategory = row?.category || (filter === 'all' ? 'garment' : filter);
    const fabricPresets = w.market.products
      .filter(p => p.status === 'active' && p.category === 'fabric' && !productContainsHiddenText(p))
      .slice(0, 8)
      .map(p => ({ value: p.name, label: p.name }));
    const productSpecField = (category: MarketProduct['category'], f: { key: string; label: string; unit?: string }): ModuleField => {
      const label = f.label + (f.unit ? `（${f.unit}）` : ''), when = { key: 'category', values: [category] };
      if (f.key === 'weight') return marketField('spec_' + f.key, label, { type: 'preset', options: FABRIC_WEIGHT_PRESETS, suffix: f.unit, inputMode: 'decimal', when });
      if (f.key === 'width') return marketField('spec_' + f.key, label, { type: 'preset', options: FABRIC_WIDTH_PRESETS, suffix: f.unit, inputMode: 'decimal', when });
      if (f.key === 'weave') return marketField('spec_' + f.key, label, { type: 'preset', options: WEAVES, when });
      if (f.key === 'yarn') return marketField('spec_' + f.key, label, { type: 'preset', options: YARN_COUNTS, when });
      if (f.key === 'finish') return marketField('spec_' + f.key, label, { type: 'preset', options: FINISHES, when });
      if (f.key === 'garmentCategory') return marketField('spec_' + f.key, label, { type: 'preset', options: GARMENT_CATEGORIES, when });
      if (f.key === 'sizeRange') return marketField('spec_' + f.key, label, { type: 'sizeRange', when });
      if (f.key === 'mainFabric' && fabricPresets.length) return marketField('spec_' + f.key, label, { type: 'preset', options: fabricPresets, when });
      if (f.key === 'trimType') return marketField('spec_' + f.key, label, { type: 'preset', options: TRIM_TYPES, when });
      if (f.key === 'size') return marketField('spec_' + f.key, label, { type: 'preset', options: TRIM_SIZES, when });
      return marketField('spec_' + f.key, label, { when });
    };
    const hideCost = !canReadCost;
    const lockCostCurrencyUnit = hideCost && Boolean(row?.hasApprovedCost);
    const hideSupplier = supplierHidden(row);
    return {
      title: row ? '编辑数字档案' : '新建数字档案',
      initialValues: {
        ...(row ? marketFormValues(row) : { sku: '', name: '', category: initialCategory, season: '', supplierId: '', supplierCode: '', composition: '', specification: '', color: '', unit: units[initialCategory], cost: '0', currency: preferredMarketCurrency(w.state), note: '' }),
        ...(hideCost || (row?.costMasked && canReadCost) ? { cost: '' } : {}),
        ...(hideSupplier ? { supplierId: '', supplierCode: '' } : {}),
        refPrice: row?.refPrice || '', unitManuallySelected: lockCostCurrencyUnit || (!!row && row.unit !== units[initialCategory]),
        ...Object.fromEntries(PRODUCT_SPEC_FIELDS[initialCategory].map(f => ['spec_' + f.key, row?.specs?.[f.key] || ''])),
      },
      fields: [
        marketField('sku', '公司产品编码', { required: true }), marketField('name', '名称', { required: true }),
        marketField('category', '类别', { required: true, type: 'select', options: marketOpts([...categories]) }),
        ...categories.flatMap(category => PRODUCT_SPEC_FIELDS[category].map(f => productSpecField(category, f))),
        marketField('season', '季节编码', { type: 'choice', options: seasonOptions(Number(businessDate(businessNow()).slice(0, 4)), w.market.seasons) }),
        ...(hideSupplier ? [] : [
          marketField('supplierId', '供应商', {
            type: 'select',
            options: [{ value: '', label: '未指定' }, ...productSupplierOptions(w.state, w.market.suppliers, row?.supplierId, !canReadSuppliers)],
            optionsOf: () => {
              const liveHide = !liveWRef.current.session.hasPermission('suppliers:read');
              return [{ value: '', label: '未指定' }, ...productSupplierOptions(liveWRef.current.state, liveWRef.current.market.suppliers, row?.supplierId, liveHide)];
            },
          }),
          marketField('supplierCode', '供应商产品编码'),
        ]),
        marketField('composition', '材质与成分', { type: 'composition' }), marketField('specification', '规格', { type: 'textarea' }),
        marketField('color', '颜色', { type: 'preset', options: COMMON_COLORS }), marketField('unit', '计量单位', { required: true, type: 'choice', optionsOf: () => localizedUnitOptions(UNITS), readonly: lockCostCurrencyUnit }),
        ...(hideCost ? [] : [marketField('cost', '成本单价', { required: true })]), marketField('currency', '币种', { required: true, type: 'choice', options: CURRENCIES, strict: true, readonly: lockCostCurrencyUnit }),
        marketField('refPrice', '参考价'), marketField('note', '备注', { type: 'textarea' }),
      ],
      derive: (key, value, values) => {
        if (key === 'unit') return { unitManuallySelected: true };
        if (key === 'category' && !lockCostCurrencyUnit && !values.unitManuallySelected && typeof value === 'string' && Object.hasOwn(units, value)) return { unit: units[value as MarketProduct['category']] };
        return {};
      },
      submit: async values => {
        if (!canRef.current) throw new Error('没有编辑数字档案的权限');
        const liveState = liveWRef.current.state;
        const liveSession = liveWRef.current.session;
        const liveCanReadSup = liveSession.hasPermission('suppliers:read');
        const liveCanReadRel = liveSession.hasPermission('relations:read');
        if (row) {
          const liveHidden = liveState ? collectHiddenTextTokens(liveState, { canReadCustomers: liveCanReadRel, canReadSuppliers: liveCanReadSup }, hiddenSideContactData(liveState, liveCanReadRel, liveCanReadSup).hiddenTerms) : [];
          const liveRow = liveState?.market.products.find(p => p.id === row.id) ?? row;
          if (productContainsHiddenText(liveRow, liveHidden)) {
            throw new Error('当前账号无权查看该档案包含的保密往来方信息，暂不可编辑');
          }
        }
        const liveCanReadCost = liveSession.hasPermission('procurement:write') || liveSession.hasPermission('reports:admin') || liveSession.hasPermission('pricing:read') || liveSession.hasPermission('sensitive:cost');
        const effectiveHideSup = hideSupplier || !liveCanReadSup;
        const effectiveHideCost = hideCost || !liveCanReadCost;
        const nextSupplierId = effectiveHideSup ? '' : marketText(values, 'supplierId').trim();
        if (!effectiveHideSup && nextSupplierId && nextSupplierId !== (row?.supplierId || '') && liveState) {
          const sup = liveState.market.suppliers.find(s => s.id === nextSupplierId);
          if (!sup) throw new Error('所选供应商不可用');
          const unavail = productionSupplierUnavailableReason(sup, supplierBusinessDay(businessNow()));
          if (unavail) throw new Error(liveCanReadSup ? unavail : '所选供应商当前不可用');
          const arch = supplierRelationArchivedReason(liveState, nextSupplierId, !liveCanReadSup);
          if (arch) throw new Error(arch);
          const held = relationHoldReason(liveState, { supplierId: nextSupplierId }, !liveCanReadSup);
          if (held) throw new Error(held);
        }
        const rawCost = effectiveHideCost ? '' : marketText(values, 'cost').trim();
        if (!effectiveHideCost && (!/^\d{1,12}(\.\d{1,4})?$/.test(rawCost) || !Number.isFinite(Number(rawCost)))) {
          throw new Error('成本单价须为非负有效数字（最多四位小数）');
        }
        const rawRefPrice = marketText(values, 'refPrice').trim();
        if (rawRefPrice !== '' && (!/^\d{1,12}(\.\d{1,4})?$/.test(rawRefPrice) || !Number.isFinite(Number(rawRefPrice)))) {
          throw new Error('参考价须为非负有效数字（最多四位小数）');
        }
        const category = marketText(values, 'category') as MarketProduct['category'];
        const specs = Object.fromEntries(PRODUCT_SPEC_FIELDS[category].map(f => [f.key, marketText(values, 'spec_' + f.key)]));
        return runLocked({
          type: 'market.product.save', payload: {
            id: row?.id, input: {
              ...(row ? productInput(row) : { sourceDevId: '', sourceVersionId: '', fileIds: [] }),
              sku: marketText(values, 'sku'), name: marketText(values, 'name'), category, season: marketText(values, 'season'), supplierId: effectiveHideSup ? '' : nextSupplierId,
              supplierCode: effectiveHideSup ? '' : marketText(values, 'supplierCode'), composition: marketText(values, 'composition'), specification: marketText(values, 'specification'),
              color: marketText(values, 'color'), unit: lockCostCurrencyUnit && row ? row.unit : marketText(values, 'unit'), cost: effectiveHideCost ? '' : rawCost, currency: lockCostCurrencyUnit && row ? row.currency : marketText(values, 'currency'), note: marketText(values, 'note'), specs, refPrice: rawRefPrice,
            },
          },
        });
      },
    };
  };
  const getLiveEligibleVersions = (liveW: typeof w) => {
    const liveState = liveW.state;
    if (!liveState) return [];
    const archivedVersionIds = new Set(liveState.market.products.map(p => p.sourceVersionId).filter(Boolean));
    return liveState.versions.filter(v => {
      if (!v.qc || v.qc.result === 'reject' || v.qcDecision) return false;
      if (archivedVersionIds.has(v.id)) return false;
      const dev = liveState.devs.find(d => d.id === v.devId);
      if (!dev || dev.closure?.kind === 'cancelled') return false;
      return isDevWritableInScopeFor(liveW, v.devId);
    });
  };
  const buildVersionOptions = (liveW: typeof w) => {
    const liveCanReadSup = liveW.session.hasPermission('suppliers:read');
    const liveCanReadRel = liveW.session.hasPermission('relations:read');
    const liveHidden = liveW.state ? collectHiddenTextTokens(liveW.state, { canReadCustomers: liveCanReadRel, canReadSuppliers: liveCanReadSup }, hiddenSideContactData(liveW.state, liveCanReadRel, liveCanReadSup).hiddenTerms) : [];
    const maskLive = (raw?: string | null) => (raw ? replaceHiddenCounterpartyNames(raw, liveHidden) : '');
    return getLiveEligibleVersions(liveW).map(v => {
      const dev = liveW.state?.devs.find(d => d.id === v.devId);
      const factoryLabel = liveCanReadSup ? maskLive(v.factory) : uiText('已隐藏');
      return { value: v.id, label: `${dev?.code || v.devId} / ${maskLive(v.label)} / ${factoryLabel}`, preserveLabel: true };
    });
  };
  const fromVersion = (): ModuleEditorSpec => {
    const runLocked = captureCommand();
    const initialOptions = buildVersionOptions(w);
    return {
    title: '从开发版本建档',
    initialValues: { versionId: initialOptions[0]?.value || '', sku: '', name: '' },
    fields: [
      marketField('versionId', '准确开发版本', {
        type: 'select',
        required: true,
        options: initialOptions,
        optionsOf: () => buildVersionOptions(liveWRef.current),
      }),
      marketField('sku', '公司产品编码', { required: true }),
      marketField('name', '产品名称', { required: true }),
    ],
    submit: async v => {
      if (!canRef.current) throw new Error('没有新建数字档案的权限');
      const liveW = liveWRef.current;
      const liveVersions = getLiveEligibleVersions(liveW);
      const version = liveVersions.find(x => x.id === v.versionId);
      if (!version) throw new Error('所选开发版本当前不可建档（已建档、已取消或不在可维护范围内），请重新选择');
      const sku = marketText(v, 'sku').trim();
      if (sku && liveW.state?.market.products.some(p => p.sku.toLowerCase() === sku.toLowerCase())) {
        throw new Error('该公司产品编码已存在，请更换编码');
      }
      const r = await runLocked({ type: 'market.product.fromVersion', payload: { devId: version.devId, versionId: version.id, sku, name: marketText(v, 'name') } });
      if (runLocked.isCurrent()) w.go('products', String(r.result.id));
    },
    };
  };
  React.useEffect(() => {
    if (!canReadSuppliers && supplierFilter !== 'all') setSupplierFilter('all');
  }, [canReadSuppliers, supplierFilter]);
  // mar57：按供应商、季节、状态筛选，归档档案默认不混入。
  const statusRows = w.market.products.filter(p => statusFilter === 'all' || p.status === statusFilter);
  const rows = statusRows.filter(p => (filter === 'all' || p.category === filter) && (!canReadSuppliers || supplierFilter === 'all' || p.supplierId === supplierFilter) && (seasonFilter === 'all' || p.season === seasonFilter));
  const locked = w.saving || !!w.pending || !!w.pendingCreate || !w.state || w.loading;
  return <><div ref={hostRef} hidden={isFullPageEditor} style={isFullPageEditor ? undefined : { display: 'contents' }}><ModuleWorkbench
    title="数字档案"
    detailDescription={r => <span>{maskProductText(r.name)}</span>}
    eyebrow={uiText("订单履约 · 产品")}
    rows={rows}
    allRows={w.market.products}
    searchText={r => [
      stripProductSearch(r.sku),
      stripProductSearch(r.name),
      stripProductSearch((r as { nameEn?: string }).nameEn || ''),
      stripProductSearch(r.composition),
      stripProductSearch(r.specification),
      stripProductSearch(r.color),
      stripProductSearch(r.season),
      stripProductSearch(r.note),
      stripProductSearch(productSpecSummary(r)),
      !supplierHidden(r) ? r.supplierCode : '',
      !supplierHidden(r) ? (w.market.suppliers.find(s => s.id === r.supplierId)?.name || '') : '',
      canReadRelations ? (r.customerCodes || []).map(c => `${w.state?.customers.find(x => x.id === c.customerId)?.name || ''} ${c.code}`).join(' ') : '',
    ].filter(Boolean).join(' ')}
    filtersActive={filter !== 'all' || (canReadSuppliers && supplierFilter !== 'all') || seasonFilter !== 'all' || statusFilter !== 'active'}
    filterKey={JSON.stringify([filter, canReadSuppliers ? supplierFilter : 'all', seasonFilter, statusFilter])}
    onClearFilters={() => { setFilter('all'); setSupplierFilter('all'); setSeasonFilter('all'); setStatusFilter('active'); }}
    preview
    headerActions={can || w.saving ? <>{can && <Button data-ai-guide="products.from-version" data-ai-guide-label={uiText("从开发版本建档")} disabled={locked} onClick={() => openEditor(fromVersion())}>{uiText("从开发版本建档")}</Button>}<span data-ai-guide="products.import" data-ai-guide-label={uiText("批量导入")} style={{ display: 'inline-flex' }}><BaseDataImportButton kind="product" disabled={locked} /></span>{can && <Button variant="primary" icon={Plus} disabled={locked} data-ai-guide="products.create" data-ai-guide-label={uiText("新建数字档案")} onClick={() => openEditor(input())}>{uiText("新建")}</Button>}</> : undefined}
    tabs={<Tabs value={filter} onChange={v => setFilter(v as typeof filter)} options={[{ value: 'all', label: '全部', count: statusRows.length, guideKey: 'products.tab.all', guideLabel: uiText('全部') }, ...(['fabric', 'garment', 'trimming'] as const).map(c => ({ value: c, label: PRODUCT_CATEGORY_LABEL[c], count: statusRows.filter(p => p.category === c).length, guideKey: `products.tab.${c}`, guideLabel: uiText(PRODUCT_CATEGORY_LABEL[c]) }))]} />}
    filters={<>{canReadSuppliers && <span data-ai-guide="products.filter-supplier" data-ai-guide-label={uiText('供应商')} style={{ display: 'inline-flex' }}><Dropdown label={uiText('供应商')} value={supplierFilter} onChange={setSupplierFilter} options={[{ value: 'all', label: '全部' }, ...[...new Set(w.market.products.map(p => p.supplierId).filter(Boolean))].map(id => ({ value: id, label: w.market.suppliers.find(s => s.id === id)?.name || id, preserveLabel: true }))]} /></span>}<Dropdown label={uiText('季节')} value={seasonFilter} onChange={setSeasonFilter} options={[{ value: 'all', label: '全部' }, ...[...new Set(w.market.products.map(p => p.season).filter(Boolean))].sort().map(v => ({ value: v, label: maskProductText(v), preserveLabel: true }))]} /><span data-ai-guide="products.filter-status" data-ai-guide-label={uiText('状态')} style={{ display: 'inline-flex' }}><Dropdown label={uiText('状态')} value={statusFilter} onChange={v => setStatusFilter(v as 'active' | 'archived' | 'all')} options={[{ value: 'active', label: '使用中' }, { value: 'archived', label: '已归档' }, { value: 'all', label: '全部' }]} /></span></>}
    columns={[
      { key: 'name', header: '产品', width: 'minmax(170px,1.2fr)', sortValue: r => maskProductText(r.name), render: r => <ObjectCell thumb={<ProductThumb product={r} />} name={maskProductText(r.name)} meta={<><Mono>{r.sku}</Mono> · {uiText(marketLabels[r.category])}</>} /> },
      { key: 'codes', header: '供应商码 / 客户编码', width: 'minmax(110px,0.7fr)', render: r => <span className="mist-col mist-product-codes"><span>{supplierHidden(r) ? uiText('已隐藏') : r.supplierCode ? <Mono>{r.supplierCode}</Mono> : '—'}</span><small>{uiText(r.customerCodes?.length ? `${r.customerCodes.length} 个客户编码` : '—')}</small></span> },
      { key: 'spec', header: '关键规格', width: 'minmax(120px,1fr)', render: r => { const summary = productSpecSummary(r); return summary === '规格未登记' ? uiText(summary) : <span>{maskProductText(summary)}</span>; } },
      { key: 'price', header: '计价单位与参考价', width: 'minmax(110px,0.8fr)', render: r => <span className="mist-num">{productPriceText(r)}</span> },
      { key: 'status', header: '状态', width: '84px', render: r => marketStatus(r.status) },
    ]}
    summary={r => ({
      stage: <ProductStage row={r} displayName={maskProductText(r.name)} />,
      code: r.sku,
      status: marketStatus(r.status),
      title: maskProductText(r.name),
      description: uiText(marketLabels[r.category]),
      facts: [
        { label: '关键规格', value: (() => { const s = productSpecSummary(r); return s === '规格未登记' ? uiText(s) : maskProductText(s) || uiText('未填写'); })() },
        { label: '颜色 / 单位', value: (maskProductText(r.color) || '—') + ' / ' + (r.unit ? uiUnit(r.unit) : '—') },
        { label: '参考价', value: productPriceText(r) },
        { label: '供应商', value: supplierHidden(r) ? uiText('已隐藏') : w.market.suppliers.find(s => s.id === r.supplierId)?.name || uiText('未指定') },
        { label: '供应商码', value: supplierHidden(r) ? uiText('已隐藏') : r.supplierCode || uiText('未填写') },
        { label: '客户编码', value: r.customerCodes?.length ? ui`${r.customerCodes.length} 个` : uiText('无') },
      ],
    })}
    openLabel="打开产品档案"
    exportRows={filtered => marketCsv('数字档案', ['编码', '名称', '类别', '供应商码', '客户编码', '关键规格', '颜色', '季节', '计价单位', '参考价', '成本', '币种', '来源版本', '状态'], filtered.map(r => [r.sku, maskProductText(r.name), uiText(marketLabels[r.category]), supplierHidden(r) ? uiText('已隐藏') : r.supplierCode, canReadRelations ? (r.customerCodes || []).map(c => (w.state?.customers.find(x => x.id === c.customerId)?.name || c.customerId) + ':' + c.code).join('; ') : (r.customerCodes?.length ? uiText('已隐藏') : ''), maskProductText(productSpecSummary(r)), maskProductText(r.color), maskProductText(r.season), r.unit, r.refPrice || '', r.costMasked || !canReadCost ? uiText('已隐藏') : r.cost, r.currency, r.sourceVersionId ? uiText('是') : uiText('否'), uiText(marketLabels[r.status])]))}
    rowActions={can ? [
      {
        label: '编辑',
        disabled: r => r.status !== 'active' || productContainsHiddenText(r),
        disabledReason: r => r.status !== 'active' ? '归档产品须先恢复后再编辑' : productContainsHiddenText(r) ? '当前账号无权查看该档案包含的保密往来方信息，暂不可编辑' : undefined,
        run: r => { if (r.status === 'active' && !productContainsHiddenText(r)) openEditor(input(r)); },
      },
      {
        label: r => r.status === 'active' ? '归档' : '恢复',
        run: r => {
          const runLocked = captureCommand();
          const actionLabel = r.status === 'active' ? '归档' : '恢复';
          const nextStatus = r.status === 'active' ? 'archived' : 'active';
          openEditor({
            title: `${uiText(actionLabel)} ${maskProductText(r.name)}`,
            submitLabel: uiText(actionLabel),
            fields: [],
            initialValues: {},
            submit: async () => {
              if (!canRef.current) throw new Error('没有修改数字档案状态的权限');
              await runLocked({ type: 'market.product.status', payload: { id: r.id, status: nextStatus } });
            },
          });
        },
      },
    ] : []}
    detailSurface="sections"
    detail={r => <>
      <MarketDetailCard preview>
        <ProductImage row={r} displayName={maskProductText(r.name)} maskText={maskProductText} />
        <IdentityHeader title={maskProductText(r.name)} preserveTitle meta={[r.sku, uiText(marketLabels[r.category])]} />
        <KeyValue items={[
          { label: '成分', value: maskProductText(r.composition) || uiText('未填写') },
          { label: '规格', value: maskProductText(r.specification) || uiText('未填写') },
          { label: '颜色 / 单位', value: [maskProductText(r.color), r.unit ? uiUnit(r.unit) : ''].filter(Boolean).join(' / ') || '—' },
          { label: '参考成本', value: r.costMasked || !canReadCost ? uiText('已隐藏') : Number(r.cost) > 0 ? r.currency + ' ' + r.cost : uiText('待核实') },
          { label: '供应商', value: supplierHidden(r) ? uiText('已隐藏') : w.market.suppliers.find(s => s.id === r.supplierId)?.name || uiText('未指定') },
          { label: '供应商编码', value: supplierHidden(r) ? uiText('已隐藏') : r.supplierCode || uiText('未填写') },
          { label: '备注', value: maskProductText(r.note) || '—' },
        ]} />
        {((!supplierHidden(r) && r.supplierId && (!w.session.canAccessView || w.session.canAccessView(View.Suppliers))) || (r.sourceVersionId && (!w.session.canAccessView || w.session.canAccessView(View.Development)))) && <div className="mist-row" style={{ flexWrap: 'wrap' }}>{!supplierHidden(r) && r.supplierId && (!w.session.canAccessView || w.session.canAccessView(View.Suppliers)) && <Button onClick={() => w.go('suppliers', r.supplierId)}>{uiText("打开供应商")}</Button>}{r.sourceVersionId && (!w.session.canAccessView || w.session.canAccessView(View.Development)) && <Button onClick={() => w.go('development/detail', r.sourceDevId, { versionId: r.sourceVersionId })}>{uiText("打开准确开发版本")}</Button>}</div>}
        <ProductProfile product={r} />
      </MarketDetailCard>
      <MarketAttachments kind="product" row={r} locked={!can || r.status === 'archived'} />
      <MarketHistory id={r.id} />
    </>}
  /></div>{(can || w.saving) && editor && <MarketActionEditor spec={editor} onClose={() => setEditor(null)} />}</>;
}
