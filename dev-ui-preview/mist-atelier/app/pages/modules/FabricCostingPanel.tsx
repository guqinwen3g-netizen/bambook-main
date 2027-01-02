import React from 'react';
import { ArrowRight, Calculator, ChevronDown, ChevronUp, CopyPlus, Download, Plus, Power, RotateCcw, Save, Trash2, Upload } from 'lucide-react';
import { interfaceLocale, ui, uiText, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { businessNow } from '../../runtime/businessClock';
import { withRequestDeadline } from '../../runtime/requestDeadline';
import {
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  DataTable,
  Dialog,
  EmptyState,
  Facts,
  Field,
  FormGrid,
  KeyValue,
  Mono,
  Pill,
  Select,
  TextArea,
  TextInput,
  UploadZone,
  useToast,
  type Column,
  type Tone,
} from '../../../../../components/mist';
import {
  calculateFabricCost,
  type FabricCostCalcInput,
  type FabricCostCalcResult,
  type FabricCostFinishAddon,
  type FabricCostMaterial,
  type FabricCostOrderTier,
  type FabricCostSeriesAddon,
  type FabricCostSnapshot,
  type FabricCostSpecialBlendRule,
  type FabricCostStandard,
  type FabricCostStandardInput,
  type FabricCostYarnCountTier,
} from '../../../../../server/src/shared/mistFabricCosting';
import { platformBusinessDate } from '../../../../../server/src/shared/mistPlatform';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { productionSupplierUnavailableReason, supplierBusinessDay } from '../../../../../server/src/shared/mistSupplierStatus';
import { relationHoldReason, supplierRelationArchivedReason } from '../../../../../server/src/shared/mistRelationHold';
import { getAuthHeaders } from '../../../../../services/authHeaders';
import * as workspaceRuntime from '../../runtime/workspace';
import { useMistWorkspace } from '../../runtime/workspace';
import { useMistSession, useOptionalMistSession } from '../../runtime/auth';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { requestMistAuthRecheck } from '../../runtime/authRecheck';

let readOptionalMistWorkspace: () => ReturnType<typeof useMistWorkspace> | null;
try {
  const fn = (workspaceRuntime as { useOptionalMistWorkspace?: () => ReturnType<typeof useMistWorkspace> | null }).useOptionalMistWorkspace;
  readOptionalMistWorkspace = typeof fn === 'function' ? fn : useMistWorkspace;
} catch {
  readOptionalMistWorkspace = useMistWorkspace;
}
import { FailureNotice } from '../../runtime/FailureNotice';
import {
  downloadFabricMaterialTemplate,
  parseFabricMaterialImportRows,
  parseSpreadsheetWorkbook,
  readBrowserSpreadsheetFile,
  scoreFabricMaterialSheet,
  type FabricMaterialImportParseResult,
  type ParsedFabricMaterialRow,
  type SpreadsheetWorkbookResult,
} from '../../runtime/fabricMaterialExcelImport';
import { businessWhen } from './pageKit';
import { useUnsavedGuard } from './useUnsavedGuard';
import { isRevisionConflictError } from './useRevisionLock';

const fmt2 = (n: number) => (typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—');
const fmt4 = (n: number) => (typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 }) : '—');
const signed = (n: number, digits = 2) => (typeof n === 'number' && Number.isFinite(n) ? `${n > 0 ? '+' : ''}${n.toFixed(digits)}` : '—');

function numOrUndef(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

let localRowSeq = 0;
function nextRowId(prefix: string): string {
  const uuid =
    typeof globalThis !== 'undefined' && typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${++localRowSeq}`;
  return `${prefix}-${uuid}`;
}

function comparisonTone(status: 'higher' | 'lower' | 'aligned'): Tone {
  return status === 'higher' ? 'warn' : status === 'lower' ? 'accent' : 'ok';
}

export function buildFabricCostPricingBasis(
  standard: Pick<FabricCostStandard, 'supplierName' | 'version'>,
  input: FabricCostCalcInput,
  result: FabricCostCalcResult,
  snapshotCode?: string,
  fabricName?: string,
  canReadSuppliers = true,
  canReadFabricCost = true,
): string {
  const compText = Array.isArray(result.rawMaterialLines) && result.rawMaterialLines.length
    ? result.rawMaterialLines.map(l => `${l.label} ${l.ratioPercent}%`).join(' / ')
    : (Array.isArray(input.compositions) ? input.compositions : []).map(c => `${c.label || c.fiberKey} ${c.ratioPercent}%`).join(' / ');
  const stdLabel = canReadSuppliers && standard.supplierName ? ui`标准 ${standard.supplierName} V${standard.version}` : ui`标准 V${standard.version}`;
  const priceText = (!canReadFabricCost || result.costBreakdownMasked)
    ? ''
    : result.percentFinishTotal
      ? ui`含税出厂价 ${fmt2(result.finalExFactoryPriceCny)} CNY/米（原料 ${fmt2(result.rawMaterialCostCny)} + 工费 ${fmt2(result.totalProcessingFeeCny)} + 比例加项 ${fmt2(result.percentFinishTotal)}）`
      : ui`含税出厂价 ${fmt2(result.finalExFactoryPriceCny)} CNY/米（原料 ${fmt2(result.rawMaterialCostCny)} + 工费 ${fmt2(result.totalProcessingFeeCny)}）`;
  const parts = [
    snapshotCode ? ui`面料核价 ${snapshotCode}` : uiText('面料工艺核价'),
    fabricName ? fabricName : '',
    stdLabel,
    ui`${input.meterWeightGsm} g/m · ${input.yarnCount} 支 · ${input.colorCount} 色 · ${input.orderMeters} 米`,
    compText,
    priceText,
  ].filter(Boolean);
  return parts.join(' · ');
}

/** 内部面料核价拆解只读卡（用于定价记录详情与报价单内部详情，绝不输出至对外报价单 PDF）。 */
export function FabricCostSnapshotDetailCard({
  snapshot,
  collapsible = false,
  defaultExpanded = false,
}: {
  snapshot: FabricCostSnapshot;
  collapsible?: boolean;
  defaultExpanded?: boolean;
}) {
  useInterfaceLanguage();
  const session = useOptionalMistSession();
  const ws = readOptionalMistWorkspace();
  const canReadSuppliers = !session || session.hasPermission('suppliers:read');
  const canReadCustomers = !session || session.hasPermission('relations:read');
  const canReadFabricCost = !session || session.hasPermission('sensitive:cost') || session.hasPermission('pricing:admin');
  const hiddenNames = React.useMemo(
    () => collectHiddenTextTokens(ws?.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(ws?.state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [ws?.state, canReadCustomers, canReadSuppliers],
  );
  const maskText = (raw: string | null | undefined) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenNames) : '');
  const [expanded, setExpanded] = React.useState(!collapsible || defaultExpanded);
  const { result, input } = snapshot;
  const breakdownMasked = Boolean(result.costBreakdownMasked) || !canReadFabricCost;
  const stdDisplay = canReadSuppliers && snapshot.standardName ? ui`${maskText(snapshot.standardName)} V${snapshot.standardVersion}` : ui`标准 V${snapshot.standardVersion}`;

  const content = (
    <div className="mist-card-body mist-col" data-fabric-cost-snapshot-detail={snapshot.id}>
      <Facts
        cols={3}
        items={[
          { label: uiText('核价编号'), value: <Mono>{snapshot.code}</Mono> },
          { label: uiText('核价标准'), value: stdDisplay },
          { label: uiText('建议含税出厂价'), value: breakdownMasked ? <span className="mist-muted">{uiText('已隐藏')}</span> : <span className="mist-num">{fmt2(result.finalExFactoryPriceCny)} {uiText('CNY/米')}</span> },
          { label: uiText('规格参数'), value: ui`${input.meterWeightGsm} g/m · ${input.yarnCount} 支 · ${input.colorCount} 色 · ${input.orderMeters} 米` },
          ...(breakdownMasked
            ? []
            : [
                { label: uiText('原料含税成本'), value: <span className="mist-num">{fmt4(result.rawMaterialCostCny)} {uiText('CNY/米')}</span> },
                { label: uiText('核定总工费'), value: <span className="mist-num">{fmt4(result.totalProcessingFeeCny)} {uiText('CNY/米')}</span> },
              ]),
        ]}
      />
      {result.needsManualReview && (
        <Banner tone="warn" title={uiText('需人工复核')}>
          {(Array.isArray(result.reviewReasons) ? result.reviewReasons : []).map((reason, idx) => (
            <span key={idx} style={{ display: 'block' }}>{maskText(reason)}</span>
          ))}
        </Banner>
      )}
      {result.quoteComparison && canReadFabricCost && canReadSuppliers && (
        <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="mist-muted">{uiText('供应商实报价比价')}</span>
          <span className="mist-num">{fmt2(result.quoteComparison.supplierQuoteCny)} {uiText('CNY/米')}</span>
          <Pill tone={comparisonTone(result.quoteComparison.status)}>{uiText(result.quoteComparison.label)}</Pill>
          <span className="mist-num mist-muted">{signed(result.quoteComparison.deviationAmount)} {uiText('CNY/米')}</span>
        </div>
      )}
      {breakdownMasked ? (
        <span className="mist-note">{uiText('成本拆解与工厂费率按岗位权限隐藏')}</span>
      ) : (
        <>
          <DataTable
            ariaLabel={uiText('原料含税成本拆解')}
            rows={(Array.isArray(result.rawMaterialLines) ? result.rawMaterialLines : []).map((line, idx) => ({ ...line, _rowKey: `${line.fiberKey}-${idx}` }))}
            rowKey={r => r._rowKey}
            density="compact"
            columns={[
              { key: 'label', header: uiText('原料 / 纤维'), render: r => <span>{`${maskText(r.label)} (${r.fiberKey})`}</span> },
              { key: 'ratio', header: uiText('占比'), align: 'right', render: r => <span className="mist-num">{r.ratioPercent}%</span> },
              { key: 'price', header: uiText('含税单价'), align: 'right', render: r => <span className="mist-num">{fmt2(r.pricePerKg)} CNY/kg</span> },
              { key: 'yield', header: uiText('用毛率'), align: 'right', render: r => <span className="mist-num">{r.yieldFactor}</span> },
              { key: 'cost', header: uiText('成本/米'), align: 'right', render: r => <span className="mist-num">{fmt4(r.costPerMeterCny)}</span> },
            ]}
          />
          <KeyValue
            items={[
              {
                label: uiText('基础工费'),
                value: ui`${fmt4(result.baseProcessingFee)} CNY/米（${uiText(result.baseFeeTierKind === 'high' ? '主纤维高档' : '混纺档')} · ${result.matchedYarnTier?.matchedYarnCount ?? '—'} 支）`,
              },
              { label: uiText('颜色/米数阶梯调整'), value: ui`${signed(result.orderTierAdjustment, 4)} CNY/米（${maskText(result.matchedOrderTier?.label) || '—'}）` },
              { label: uiText('克重阶梯调整'), value: ui`${signed(result.weightAdjustment, 4)} CNY/米` },
              ...(result.selvedgeFee ? [{ label: uiText('边字加价'), value: ui`${signed(result.selvedgeFee, 4)} CNY/米` }] : []),
              ...(result.seriesFee ? [{ label: uiText('系列加价'), value: ui`${signed(result.seriesFee, 4)} CNY/米（${maskText(result.matchedSeriesAddon?.name) || ''}）` }] : []),
              ...(result.specialBlendFee ? [{ label: uiText('特种纤维混纺加价'), value: ui`${signed(result.specialBlendFee, 4)} CNY/米` }] : []),
              ...(result.fixedFinishTotal ? [{ label: uiText('固定后整理合计'), value: ui`${signed(result.fixedFinishTotal, 4)} CNY/米（${(Array.isArray(result.fixedFinishFees) ? result.fixedFinishFees : []).map(f => maskText(f.name)).join('、')}）` }] : []),
              ...(result.customSpecialTotal ? [{ label: uiText('其它特殊加工合计'), value: ui`${signed(result.customSpecialTotal, 4)} CNY/米（${(Array.isArray(result.customSpecialFees) ? result.customSpecialFees : []).map(c => maskText(c.name)).join('、')}）` }] : []),
              ...(result.percentFinishTotal
                ? [{ label: uiText('百分比后整理加项'), value: ui`${signed(result.percentFinishTotal, 4)} CNY/米（${(Array.isArray(result.percentFinishFees) ? result.percentFinishFees : []).map(f => `${maskText(f.name)} ${f.percent}%`).join('、')}）` }]
                : []),
            ]}
          />
          {snapshot.note && <span className="mist-note">{maskText(snapshot.note)}</span>}
        </>
      )}
    </div>
  );

  if (!collapsible) {
    return (
      <Card>
        <CardHeader
          title={uiText('内部面料核价依据')}
          tools={<Pill tone={result.needsManualReview ? 'warn' : 'ok'}>{uiText(result.needsManualReview ? '需人工复核' : '已核定')}</Pill>}
        />
        {content}
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader
        title={ui`内部面料核价依据 · ${snapshot.code}`}
        tools={
          <div className="mist-row" style={{ gap: 8 }}>
            {breakdownMasked ? <span className="mist-muted">{uiText('已隐藏')}</span> : <span className="mist-num">{fmt2(result.finalExFactoryPriceCny)} {uiText('CNY/米')}</span>}
            {result.needsManualReview && <Pill tone="warn">{uiText('需复核')}</Pill>}
            <Button
              size="sm"
              variant="quiet"
              icon={expanded ? ChevronUp : ChevronDown}
              onClick={() => setExpanded(v => !v)}
            >
              {uiText(expanded ? '收起拆解' : '展开核价拆解')}
            </Button>
          </div>
        }
      />
      {expanded && content}
    </Card>
  );
}

type CompositionDraft = {
  key: string;
  materialId: string;
  fiberKey: string;
  label: string;
  ratioPercent: string;
  overridePricePerKg: string;
  isSpecialFiber: boolean;
};

type CustomAddonDraft = {
  key: string;
  name: string;
  feePerMeter: string;
};

const blankComposition = (): CompositionDraft => ({
  key: 'c-1',
  materialId: '',
  fiberKey: '',
  label: '',
  ratioPercent: '100',
  overridePricePerKg: '',
  isSpecialFiber: false,
});

/** 页签一：面料工艺核价计算台 */
export function FabricCostCalculatorPanel({
  onApplyToPricing,
  onGoStandards,
}: {
  onApplyToPricing: (payload: { purchaseCostCny: number; basis: string; fabricCostSnapshotId?: string }) => void;
  onGoStandards?: () => void;
}) {
  const w = useMistWorkspace();
  const session = useMistSession();
  const toast = useToast();
  useInterfaceLanguage();
  const standards = w.state?.platform.fabricCostStandards ?? [];
  const activeStandards = standards.filter(s => s.active);
  const materials = w.state?.platform.fabricCostMaterials ?? [];
  const snapshots = w.state?.platform.fabricCostSnapshots ?? [];

  const canWrite = session.hasPermission('pricing:write');
  const canAdmin = session.hasPermission('pricing:admin') && !Array.isArray(w.workspace?.access?.manageableCustomerIds);
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadFabricCost = session.hasPermission('sensitive:cost') || session.hasPermission('pricing:admin');
  const hiddenCalcNames = React.useMemo(
    () => collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskCalcText = (raw: string | null | undefined) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenCalcNames) : '');
  const hasHiddenCalcText = (raw: string | null | undefined) =>
    Boolean(raw && hiddenCalcNames.length && replaceHiddenCounterpartyNames(raw, hiddenCalcNames, '__HIDDEN__') !== raw);
  const snapshotFormContainsHidden = (s: FabricCostSnapshot) =>
    hasHiddenCalcText(s.fabricName)
    || hasHiddenCalcText(s.note)
    || (s.input.customSpecialAddons || []).some(a => hasHiddenCalcText(a.name));
  const disabled = w.loading || w.saving || !!w.pending || !!w.pendingCreate;

  const [standardId, setStandardId] = React.useState(() => activeStandards[0]?.id || '');
  React.useEffect(() => {
    if (!activeStandards.some(s => s.id === standardId)) {
      setStandardId(activeStandards[0]?.id || '');
    }
  }, [activeStandards.map(s => s.id).join(','), standardId]);

  const selectedStandard = activeStandards.find(s => s.id === standardId);

  const [fabricName, setFabricName] = React.useState('');
  const [meterWeightGsm, setMeterWeightGsm] = React.useState('');
  const [yarnCount, setYarnCount] = React.useState('');
  const [colorCount, setColorCount] = React.useState('1');
  const [orderMeters, setOrderMeters] = React.useState('');
  const [supplierQuoteCny, setSupplierQuoteCny] = React.useState('');
  const [hasSelvedgeText, setHasSelvedgeText] = React.useState(false);
  const [seriesAddonId, setSeriesAddonId] = React.useState('');
  const [finishAddonIds, setFinishAddonIds] = React.useState<string[]>([]);
  const [finishAddonBackingPrices, setFinishAddonBackingPrices] = React.useState<Record<string, string>>({});
  const [note, setNote] = React.useState('');
  const [compositions, setCompositions] = React.useState<CompositionDraft[]>(() => [blankComposition()]);
  const [customAddons, setCustomAddons] = React.useState<CustomAddonDraft[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [savedSnapshot, setSavedSnapshot] = React.useState<{ id: string; code: string } | null>(null);
  const [viewingSnapshotId, setViewingSnapshotId] = React.useState<string>('');
  const [calcDirty, setCalcDirty] = React.useState(false);
  const calcUnsaved = useUnsavedGuard({ dirty: activeStandards.length > 0 && calcDirty && !savedSnapshot && !w.pending && !w.pendingCreate });
  React.useEffect(() => {
    if (!activeStandards.length) calcUnsaved.release();
  }, [activeStandards.length, calcUnsaved.release]);
  const workspaceKey = `${session.sessionKey || ''}:${session.user?.id || ''}:${w.workspace?.id || ''}`;
  const validRevision = (revision: unknown): number | undefined =>
    typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
  const wRef = React.useRef(w);
  wRef.current = w;
  const readLiveRevision = () => {
    const cur = wRef.current;
    const fromGetter = validRevision(cur.getLiveRevision?.());
    const fromProp = validRevision(cur.workspace?.revision);
    if (fromGetter !== undefined && fromProp !== undefined) return Math.max(fromGetter, fromProp);
    return fromGetter ?? fromProp;
  };
  const aliveRef = React.useRef(true);
  const activeWorkspaceRef = React.useRef(workspaceKey);
  const busyRef = React.useRef<symbol | null>(null);
  const calcRevisionRef = React.useRef<number | undefined>(undefined);
  activeWorkspaceRef.current = workspaceKey;
  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);
  React.useEffect(() => {
    busyRef.current = null;
    calcRevisionRef.current = undefined;
    setBusy(false);
    setError('');
    setSavedSnapshot(null);
    setCalcDirty(false);
    setViewingSnapshotId('');
    setStandardId('');
    setFabricName('');
    setMeterWeightGsm('');
    setYarnCount('');
    setColorCount('1');
    setOrderMeters('');
    setSupplierQuoteCny('');
    setHasSelvedgeText(false);
    setSeriesAddonId('');
    setFinishAddonIds([]);
    setFinishAddonBackingPrices({});
    setNote('');
    setCompositions([blankComposition()]);
    setCustomAddons([]);
  }, [workspaceKey]);

  const dirtyReset = () => {
    if (calcRevisionRef.current === undefined) {
      calcRevisionRef.current = readLiveRevision();
    }
    setSavedSnapshot(null);
    setCalcDirty(true);
    calcUnsaved.restore();
    setError('');
  };

  const toggleFinish = (id: string, checked: boolean) => {
    dirtyReset();
    setFinishAddonIds(prev => (checked ? [...new Set([...prev, id])] : prev.filter(x => x !== id)));
    if (!checked) {
      setFinishAddonBackingPrices(prev => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const updateComp = (key: string, patch: Partial<CompositionDraft>) => {
    dirtyReset();
    setCompositions(prev => prev.map(row => (row.key === key ? { ...row, ...patch } : row)));
  };

  const selectCompMaterial = (key: string, matId: string) => {
    const mat = materials.find(m => m.id === matId);
    if (!mat) {
      updateComp(key, { materialId: '' });
      return;
    }
    updateComp(key, {
      materialId: mat.id,
      fiberKey: mat.fiberKey,
      label: mat.name,
      isSpecialFiber: !!mat.isSpecialFiber,
    });
  };

  const addComp = () => {
    dirtyReset();
    setCompositions(prev => [
      ...prev,
      { key: nextRowId('c'), materialId: '', fiberKey: '', label: '', ratioPercent: '', overridePricePerKg: '', isSpecialFiber: false },
    ]);
  };

  const removeComp = (key: string) => {
    dirtyReset();
    setCompositions(prev => (prev.length > 1 ? prev.filter(r => r.key !== key) : prev));
  };

  const addCustomAddon = () => {
    dirtyReset();
    setCustomAddons(prev => [...prev, { key: nextRowId('ca'), name: '', feePerMeter: '' }]);
  };

  const updateCustomAddon = (key: string, patch: Partial<CustomAddonDraft>) => {
    dirtyReset();
    setCustomAddons(prev => prev.map(r => (r.key === key ? { ...r, ...patch } : r)));
  };

  const removeCustomAddon = (key: string) => {
    dirtyReset();
    setCustomAddons(prev => prev.filter(r => r.key !== key));
  };

  const hasInvalidRatio = compositions.some(c => {
    const raw = c.ratioPercent.trim();
    return raw !== '' && !Number.isFinite(Number(raw));
  });
  const totalRatio = hasInvalidRatio
    ? null
    : compositions.reduce((sum, c) => {
        const raw = c.ratioPercent.trim();
        return sum + (raw === '' ? 0 : Number(raw));
      }, 0);

  const selectedPercentAddons = React.useMemo(
    () =>
      (selectedStandard?.finishAddons ?? []).filter(
        f => f.kind === 'percent' && finishAddonIds.includes(f.id),
      ),
    [selectedStandard, finishAddonIds],
  );

  const builtInput = React.useMemo<{ input?: FabricCostCalcInput; problem?: string }>(() => {
    if (!selectedStandard) return { problem: uiText('请先选择启用的面料核价标准') };
    const gsm = numOrUndef(meterWeightGsm);
    const yc = numOrUndef(yarnCount);
    const cc = numOrUndef(colorCount);
    const meters = numOrUndef(orderMeters);
    if (gsm === undefined || yc === undefined || cc === undefined || meters === undefined) {
      return { problem: uiText('请填写米克重、纱支、颜色数与起订米数') };
    }
    if (
      !Number.isFinite(gsm) || gsm <= 0 ||
      !Number.isFinite(yc) || yc <= 0 ||
      !Number.isFinite(cc) || cc <= 0 ||
      !Number.isFinite(meters) || meters <= 0
    ) {
      return { problem: uiText('米克重、纱支、颜色数与起订米数须为大于 0 的有效数字') };
    }
    const compList = compositions.map(c => ({
      ...(c.materialId ? { materialId: c.materialId } : {}),
      fiberKey: c.fiberKey.trim(),
      ...(c.label.trim() ? { label: c.label.trim() } : {}),
      ratioPercent: Number(c.ratioPercent),
      ...(c.overridePricePerKg.trim() ? { overridePricePerKg: Number(c.overridePricePerKg) } : {}),
      ...(c.isSpecialFiber ? { isSpecialFiber: true } : {}),
    }));
    if (compList.some(c => !c.fiberKey || !Number.isFinite(c.ratioPercent) || c.ratioPercent <= 0)) {
      return { problem: uiText('请完善每项纤维归类键与占比') };
    }
    if (compList.some(c => c.overridePricePerKg !== undefined && (!Number.isFinite(c.overridePricePerKg) || c.overridePricePerKg <= 0))) {
      return { problem: uiText('覆盖原料单价须为大于 0 的有效数字') };
    }
    const nonEmptyCustomRaw = customAddons.filter(a => a.name.trim() || a.feePerMeter.trim());
    if (nonEmptyCustomRaw.some(a => !a.name.trim() || !a.feePerMeter.trim())) {
      return { problem: uiText('请完善其它特殊加工的名称与金额') };
    }
    const nonEmptyCustom = nonEmptyCustomRaw.map(a => ({ name: a.name.trim(), feePerMeter: Number(a.feePerMeter) }));
    if (nonEmptyCustom.some(a => !Number.isFinite(a.feePerMeter) || a.feePerMeter < 0)) {
      return { problem: uiText('其它特殊加工金额须为不小于 0 的有效数字') };
    }
    const quote = numOrUndef(supplierQuoteCny);
    if (supplierQuoteCny.trim() && (quote === undefined || !Number.isFinite(quote) || quote <= 0)) {
      return { problem: uiText('供应商实报价须为大于 0 的有效数字') };
    }
    let singleBacking: number | undefined;
    let perAddonBackingMap: Record<string, number> | undefined;
    if (selectedPercentAddons.length === 1) {
      const addon = selectedPercentAddons[0];
      const rawVal = finishAddonBackingPrices[addon.id] ?? '';
      const parsed = numOrUndef(rawVal);
      if (rawVal.trim() && parsed === undefined) {
        return { problem: uiText('复合材料价须为有效数字') };
      }
      if (parsed !== undefined && parsed < 0) {
        return { problem: uiText('复合材料价须为不小于 0 的有效数字') };
      }
      if (addon.requiresBackingMaterialPrice && (parsed === undefined || parsed <= 0)) {
        return { problem: ui`后整理“${addon.name}”需填写大于零的复合材料价` };
      }
      if (parsed !== undefined) singleBacking = parsed;
    } else if (selectedPercentAddons.length > 1) {
      const map: Record<string, number> = {};
      for (const addon of selectedPercentAddons) {
        const rawVal = finishAddonBackingPrices[addon.id] ?? '';
        const parsed = numOrUndef(rawVal);
        if (rawVal.trim() && parsed === undefined) {
          return { problem: uiText('复合材料价须为有效数字') };
        }
        if (parsed !== undefined && parsed < 0) {
          return { problem: uiText('复合材料价须为不小于 0 的有效数字') };
        }
        if (addon.requiresBackingMaterialPrice && (parsed === undefined || parsed <= 0)) {
          return { problem: ui`后整理“${addon.name}”需填写大于零的复合材料价` };
        }
        if (parsed !== undefined) map[addon.id] = parsed;
      }
      if (Object.keys(map).length > 0) perAddonBackingMap = map;
    }
    return {
      input: {
        meterWeightGsm: gsm,
        yarnCount: yc,
        colorCount: cc,
        orderMeters: meters,
        compositions: compList,
        ...(hasSelvedgeText ? { hasSelvedgeText: true } : {}),
        ...(seriesAddonId ? { seriesAddonId } : {}),
        ...(finishAddonIds.length ? { finishAddonIds } : {}),
        ...(singleBacking !== undefined ? { backingMaterialPrice: singleBacking } : {}),
        ...(perAddonBackingMap ? { finishAddonBackingPrices: perAddonBackingMap } : {}),
        ...(nonEmptyCustom.length ? { customSpecialAddons: nonEmptyCustom } : {}),
        ...(quote !== undefined ? { supplierQuoteCny: quote } : {}),
      },
    };
  }, [
    selectedStandard,
    selectedPercentAddons,
    meterWeightGsm,
    yarnCount,
    colorCount,
    orderMeters,
    compositions,
    hasSelvedgeText,
    seriesAddonId,
    finishAddonIds,
    finishAddonBackingPrices,
    customAddons,
    supplierQuoteCny,
  ]);

  const isRedactedCatalog = Boolean(selectedStandard?.costCatalogRedacted);
  const [remotePreview, setRemotePreview] = React.useState<{ key: string; result: FabricCostCalcResult | null; problem: string }>({ key: '', result: null, problem: '' });
  const remoteInputKey = isRedactedCatalog && selectedStandard && !builtInput.problem && builtInput.input && w.workspace?.id
    ? JSON.stringify([session.sessionKey ?? '', w.workspace.id, w.workspace.revision ?? '', selectedStandard.id, builtInput.input])
    : '';
  React.useEffect(() => {
    if (!remoteInputKey || !selectedStandard || !builtInput.input || !w.workspace?.id) {
      setRemotePreview({ key: '', result: null, problem: '' });
      return;
    }
    const controller = new AbortController();
    let disposed = false;
    const timer = window.setTimeout(() => {
      void withRequestDeadline(controller, 15_000, uiText('请求超时'), async signal => {
        const res = await fetch(`/api/mist/workspaces/${encodeURIComponent(w.workspace!.id)}/fabric-cost/calc`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Bambook-Locale': interfaceLocale(), ...getAuthHeaders() },
          credentials: 'include',
          body: JSON.stringify({ standardId: selectedStandard.id, input: builtInput.input }),
          signal,
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401 && !disposed && !signal.aborted) requestMistAuthRecheck();
        if (!res.ok) {
          throw new Error(typeof data?.error?.message === 'string' ? data.error.message : typeof data?.message === 'string' ? data.message : uiText('核价试算失败'));
        }
        const rawResult = data?.result;
        if (!rawResult || typeof rawResult !== 'object' || typeof rawResult.finalExFactoryPriceCny !== 'number' || !Number.isFinite(rawResult.finalExFactoryPriceCny)) {
          throw new Error(uiText('核价试算失败'));
        }
        return rawResult as FabricCostCalcResult;
      })
        .then(rawResult => {
          if (!disposed && !controller.signal.aborted) {
            setRemotePreview({ key: remoteInputKey, result: rawResult, problem: '' });
          }
        })
        .catch(err => {
          if (disposed) return;
          if (controller.signal.aborted && !(err instanceof Error && err.message === uiText('请求超时'))) return;
          setRemotePreview({
            key: remoteInputKey,
            result: null,
            problem: err instanceof Error ? err.message : uiText('参数无效'),
          });
        });
    }, 220);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [remoteInputKey]);

  const preview = React.useMemo<{ result: FabricCostCalcResult | null; problem: string }>(() => {
    if (!selectedStandard) return { result: null, problem: builtInput.problem || '' };
    if (builtInput.problem || !builtInput.input) return { result: null, problem: builtInput.problem || '' };
    if (isRedactedCatalog) {
      return remotePreview.key === remoteInputKey
        ? { result: remotePreview.result, problem: remotePreview.problem }
        : { result: null, problem: '' };
    }
    try {
      return { result: calculateFabricCost(selectedStandard, materials, builtInput.input), problem: '' };
    } catch (e) {
      return { result: null, problem: e instanceof Error ? e.message : uiText('参数无效') };
    }
  }, [selectedStandard, materials, builtInput, isRedactedCatalog, remotePreview, remoteInputKey]);

  const saveSnapshot = async (): Promise<{ id: string; code: string } | null> => {
    if (!selectedStandard || !builtInput.input || !preview.result || !canWrite || disabled || busy || busyRef.current) return null;
    const token = Symbol('fabric-snapshot-save');
    const bound = workspaceKey;
    busyRef.current = token;
    setBusy(true);
    setError('');
    calcUnsaved.release();
    try {
      const rev = validRevision(calcRevisionRef.current ?? readLiveRevision());
      const command = {
        type: 'platform.fabricCost.snapshot.save' as const,
        payload: {
          standardId: selectedStandard.id,
          ...(fabricName.trim() ? { fabricName: fabricName.trim() } : {}),
          input: builtInput.input,
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      };
      const receipt = await (rev !== undefined ? w.run(command, { expectedRevision: rev }) : w.run(command));
      if (!aliveRef.current || activeWorkspaceRef.current !== bound) return null;
      const id = String((receipt.result as { id?: unknown }).id || '');
      const code = String((receipt.result as { code?: unknown }).code || '');
      if (!id) throw new Error(uiText('回执未包含核价快照编号'));
      const saved = { id, code };
      calcRevisionRef.current = undefined;
      setSavedSnapshot(saved);
      setCalcDirty(false);
      toast(ui`面料核价快照 ${code || id} 已保存`);
      return saved;
    } catch (e) {
      if (aliveRef.current && activeWorkspaceRef.current === bound) {
        if (isRevisionConflictError(e)) {
          const refreshed = readLiveRevision();
          if (refreshed !== undefined) calcRevisionRef.current = refreshed;
        }
        calcUnsaved.restore();
        setError(e instanceof Error ? e.message : uiText('核价快照保存失败'));
      }
      return null;
    } finally {
      if (busyRef.current === token) {
        busyRef.current = null;
        if (aliveRef.current && activeWorkspaceRef.current === bound) setBusy(false);
      }
    }
  };

  const applyToPricing = async () => {
    if (!selectedStandard || !builtInput.input || !preview.result || !canWrite || !canReadFabricCost || preview.result.costBreakdownMasked || disabled || busy || busyRef.current) return;
    const bound = workspaceKey;
    let snap = savedSnapshot;
    if (!snap) {
      snap = await saveSnapshot();
      if (!snap || !aliveRef.current || activeWorkspaceRef.current !== bound) return;
    }
    if (!aliveRef.current || activeWorkspaceRef.current !== bound) return;
    if (!canReadFabricCost || preview.result.costBreakdownMasked) return;
    calcUnsaved.release();
    setCalcDirty(false);
    const basis = buildFabricCostPricingBasis(selectedStandard, builtInput.input, preview.result, snap?.code, fabricName.trim(), canReadSuppliers, canReadFabricCost);
    onApplyToPricing({
      purchaseCostCny: preview.result.finalExFactoryPriceCny,
      basis,
      ...(snap ? { fabricCostSnapshotId: snap.id } : {}),
    });
  };

  const loadSnapshotToForm = (snap: FabricCostSnapshot, afterLoad?: () => void) => {
    if (snapshotFormContainsHidden(snap)) {
      setError(uiText('当前账号无权查看该快照包含的保密信息，暂不可载入'));
      return;
    }
    calcUnsaved.guard(() => {
      if (activeStandards.some(s => s.id === snap.standardId)) setStandardId(snap.standardId);
      setFabricName(snap.fabricName || '');
      setMeterWeightGsm(String(snap.input.meterWeightGsm));
      setYarnCount(String(snap.input.yarnCount));
      setColorCount(String(snap.input.colorCount));
      setOrderMeters(String(snap.input.orderMeters));
      setHasSelvedgeText(!!snap.input.hasSelvedgeText);
      setSeriesAddonId(snap.input.seriesAddonId || '');
      setFinishAddonIds([...(snap.input.finishAddonIds || [])]);
      const restoredBackingPrices: Record<string, string> = {};
      if (snap.input.finishAddonBackingPrices && Object.keys(snap.input.finishAddonBackingPrices).length > 0) {
        for (const [addonId, price] of Object.entries(snap.input.finishAddonBackingPrices)) {
          if (price !== undefined && price !== null) restoredBackingPrices[addonId] = String(price);
        }
      } else if (snap.input.backingMaterialPrice !== undefined && (snap.input.finishAddonIds?.length ?? 0) > 0) {
        const snapStd = standards.find(s => s.id === snap.standardId);
        const selectedIds = snap.input.finishAddonIds || [];
        const snapPercentAddons = snapStd
          ? (snapStd.finishAddons ?? []).filter(f => f.kind === 'percent' && selectedIds.includes(f.id))
          : [];
        if (snapPercentAddons.length === 1) {
          restoredBackingPrices[snapPercentAddons[0].id] = String(snap.input.backingMaterialPrice);
        } else if (snapPercentAddons.length > 1) {
          const requiredAddons = snapPercentAddons.filter(addon => addon.requiresBackingMaterialPrice === true);
          if (requiredAddons.length === 1) {
            restoredBackingPrices[requiredAddons[0].id] = String(snap.input.backingMaterialPrice);
          }
        } else if (!snapStd && selectedIds.length === 1) {
          restoredBackingPrices[selectedIds[0]] = String(snap.input.backingMaterialPrice);
        }
      }
      setFinishAddonBackingPrices(restoredBackingPrices);
      setSupplierQuoteCny(snap.input.supplierQuoteCny !== undefined ? String(snap.input.supplierQuoteCny) : '');
      setNote(snap.note || '');
      setCompositions(
        snap.input.compositions.map((c, idx) => ({
          key: `snap-${idx}`,
          materialId: c.materialId || '',
          fiberKey: c.fiberKey,
          label: c.label || '',
          ratioPercent: String(c.ratioPercent),
          overridePricePerKg: c.overridePricePerKg !== undefined ? String(c.overridePricePerKg) : '',
          isSpecialFiber: !!c.isSpecialFiber,
        })),
      );
      setCustomAddons(
        (snap.input.customSpecialAddons || []).map((a, idx) => ({
          key: `snap-ca-${idx}`,
          name: a.name,
          feePerMeter: String(a.feePerMeter),
        })),
      );
      calcRevisionRef.current = undefined;
      setSavedSnapshot({ id: snap.id, code: snap.code });
      setCalcDirty(false);
      setViewingSnapshotId(snap.id);
      if (afterLoad) {
        calcUnsaved.release();
        afterLoad();
      }
    });
  };

  const viewingSnapshot = snapshots.find(s => s.id === viewingSnapshotId);

  if (!activeStandards.length) {
    return (
      <Card>
        <EmptyState
          icon={Calculator}
          title={uiText('尚未配置启用的面料核价标准')}
          action={
            onGoStandards ? (
              <Button variant="primary" onClick={onGoStandards}>
                {uiText(canAdmin ? '前往配置核价标准' : '查看核价标准配置')}
              </Button>
            ) : undefined
          }
        />
      </Card>
    );
  }

  const snapshotCols: Column<FabricCostSnapshot>[] = [
    { key: 'code', header: uiText('核价编号'), render: s => <Mono>{s.code}</Mono> },
    { key: 'fabric', header: uiText('品名 / 规格'), render: s => s.fabricName ? <span>{maskCalcText(s.fabricName)}</span> : ui`${s.input.meterWeightGsm} g/m · ${s.input.yarnCount} 支` },
    { key: 'std', header: uiText('核价标准'), hideOnMobile: true, render: s => <span>{canReadSuppliers && s.standardName ? `${maskCalcText(s.standardName)} V${s.standardVersion}` : ui`标准 V${s.standardVersion}`}</span> },
    { key: 'price', header: uiText('含税出厂价'), align: 'right', render: s => (!canReadFabricCost || s.result.costBreakdownMasked) ? <span className="mist-muted">{uiText('已隐藏')}</span> : <span className="mist-num">{fmt2(s.result.finalExFactoryPriceCny)} {uiText('CNY/米')}</span> },
    {
      key: 'review',
      header: uiText('复核'),
      render: s => (
        <Pill tone={s.result.needsManualReview ? 'warn' : 'ok'}>
          {uiText(s.result.needsManualReview ? '需人工复核' : '已核定')}
        </Pill>
      ),
    },
    { key: 'by', header: uiText('经办 / 时间'), hideOnMobile: true, render: s => <span>{`${s.createdBy} · ${businessWhen(s.createdAt)}`}</span> },
    {
      key: 'act',
      header: uiText('操作'),
      align: 'right',
      render: s => {
        const snapHidden = snapshotFormContainsHidden(s);
        return (
        <div className="mist-row" style={{ gap: 6, justifyContent: 'flex-end' }}>
          <Button size="sm" variant="quiet" onClick={() => setViewingSnapshotId(prev => (prev === s.id ? '' : s.id))}>
            {uiText(viewingSnapshotId === s.id ? '收起' : '拆解')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!canWrite || !canReadFabricCost || Boolean(s.result.costBreakdownMasked) || snapHidden}
            title={snapHidden ? uiText('当前账号无权查看该快照包含的保密信息，暂不可载入') : undefined}
            onClick={() => {
              if (!canReadFabricCost || s.result.costBreakdownMasked || snapHidden) return;
              loadSnapshotToForm(s, () => {
                onApplyToPricing({
                  purchaseCostCny: s.result.finalExFactoryPriceCny,
                  basis: buildFabricCostPricingBasis(
                    { supplierName: s.standardName, version: s.standardVersion },
                    s.input,
                    s.result,
                    s.code,
                    s.fabricName,
                    canReadSuppliers,
                    canReadFabricCost,
                  ),
                  fabricCostSnapshotId: s.id,
                });
              });
            }}
          >
            {uiText('带入试算')}
          </Button>
        </div>
        );
      },
    },
  ];

  return (
    <div className="mist-col" data-fabric-cost-calculator data-ai-guide-form="true" data-ai-guide-label={uiText('面料工艺核价')}>
      {error && <FailureNotice title={uiText('核价操作失败')} detail={error} />}
      <section className="mist-grid">
        <Card className="mist-col-8">
          <CardHeader title={uiText('面料工艺核价')} />
          <div className="mist-card-body mist-col">
            <FormGrid>
              <Field label={uiText('核价标准')} required>
                <Select
                  aria-label={uiText('核价标准')}
                  value={standardId}
                  disabled={disabled}
                  options={activeStandards.map(s => ({
                    value: s.id,
                    label: (s.costCatalogRedacted || !canReadSuppliers) ? ui`标准 V${s.version}（${s.effectiveFrom}）` : `${maskCalcText(s.supplierName)} V${s.version}（${s.effectiveFrom}）`,
                    preserveLabel: true,
                  }))}
                  onChange={e => {
                    dirtyReset();
                    setStandardId(e.target.value);
                    setSeriesAddonId('');
                    setFinishAddonIds([]);
                    setFinishAddonBackingPrices({});
                  }}
                />
              </Field>
              <Field label={uiText('面料品名 / 布号')}>
                <TextInput
                  aria-label={uiText('面料品名 / 布号')}
                  value={fabricName}
                  disabled={disabled}
                  placeholder={uiText('选填，用于快照留档识别')}
                  onChange={e => {
                    dirtyReset();
                    setFabricName(e.target.value);
                  }}
                />
              </Field>
              <Field label={uiText('米克重（g/m）')} required>
                <TextInput
                  aria-label={uiText('米克重（g/m）')}
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={meterWeightGsm}
                  disabled={disabled}
                  placeholder={uiText('例如 450')}
                  onChange={e => {
                    dirtyReset();
                    setMeterWeightGsm(e.target.value);
                  }}
                />
              </Field>
              <Field label={uiText('纱支')} required>
                <TextInput
                  aria-label={uiText('纱支')}
                  type="number"
                  min="0.1"
                  step="0.1"
                  value={yarnCount}
                  disabled={disabled}
                  placeholder={uiText('例如 20')}
                  onChange={e => {
                    dirtyReset();
                    setYarnCount(e.target.value);
                  }}
                />
              </Field>
              <Field label={uiText('颜色数')} required>
                <TextInput
                  aria-label={uiText('颜色数')}
                  type="number"
                  min="1"
                  step="1"
                  value={colorCount}
                  disabled={disabled}
                  onChange={e => {
                    dirtyReset();
                    setColorCount(e.target.value);
                  }}
                />
              </Field>
              <Field label={uiText('起订米数（米）')} required>
                <TextInput
                  aria-label={uiText('起订米数（米）')}
                  type="number"
                  min="1"
                  step="1"
                  value={orderMeters}
                  disabled={disabled}
                  placeholder={uiText('例如 1000')}
                  onChange={e => {
                    dirtyReset();
                    setOrderMeters(e.target.value);
                  }}
                />
              </Field>
              <Field label={uiText('供应商实报价（CNY/米）')}>
                <TextInput
                  aria-label={uiText('供应商实报价（CNY/米）')}
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={supplierQuoteCny}
                  disabled={disabled}
                  placeholder={uiText('选填，用于偏差比价')}
                  onChange={e => {
                    dirtyReset();
                    setSupplierQuoteCny(e.target.value);
                  }}
                />
              </Field>
            </FormGrid>

            <div className="mist-col" style={{ gap: 8 }}>
              <div className="mist-row" style={{ gap: 8 }}>
                <span>{uiText('纤维成分构成')}</span>
                <Pill tone={totalRatio === null ? 'bad' : Math.abs(totalRatio - 100) <= 0.01 ? 'ok' : 'warn'}>
                  {totalRatio === null ? uiText('存在无效占比') : ui`合计 ${totalRatio.toFixed(2)}%`}
                </Pill>
                <span className="mist-spacer" />
                <Button size="sm" icon={Plus} disabled={disabled} onClick={addComp}>
                  {uiText('添加成分')}
                </Button>
              </div>
              {compositions.map((comp, idx) => {
                const matchedMat = comp.materialId
                  ? materials.find(m => m.id === comp.materialId)
                  : materials.find(m => m.fiberKey === comp.fiberKey.trim().toLowerCase());
                return (
                  <div key={comp.key} className="mist-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }} data-composition-row={idx}>
                    {materials.length > 0 && (
                      <div style={{ flex: '1 1 160px' }}>
                        <Field label={idx === 0 ? uiText('常用原料') : undefined}>
                          <Select
                            aria-label={ui`成分 ${idx + 1} 常用原料`}
                            value={comp.materialId}
                            disabled={disabled}
                            options={[
                              { value: '', label: '手动填写' },
                              ...materials.map(m => ({
                                value: m.id,
                                label: m.costCatalogRedacted ? `${maskCalcText(m.name)}（${m.fiberKey}）` : `${maskCalcText(m.name)}（${m.fiberKey} · ${m.pricePerKg}）`,
                                preserveLabel: true,
                              })),
                            ]}
                            onChange={e => selectCompMaterial(comp.key, e.target.value)}
                          />
                        </Field>
                      </div>
                    )}
                    <div style={{ flex: '1 1 110px' }}>
                      <Field label={idx === 0 ? uiText('纤维键') : undefined} required>
                        <TextInput
                          aria-label={ui`成分 ${idx + 1} 纤维键`}
                          value={comp.fiberKey}
                          disabled={disabled}
                          placeholder={uiText('如 fiber_a')}
                          onChange={e => updateComp(comp.key, { fiberKey: e.target.value })}
                        />
                      </Field>
                    </div>
                    <div style={{ flex: '0 1 96px' }}>
                      <Field label={idx === 0 ? uiText('占比 %') : undefined} required>
                        <TextInput
                          aria-label={ui`成分 ${idx + 1} 占比`}
                          type="number"
                          step="0.01"
                          value={comp.ratioPercent}
                          disabled={disabled}
                          onChange={e => updateComp(comp.key, { ratioPercent: e.target.value })}
                        />
                      </Field>
                    </div>
                    {!isRedactedCatalog && (
                      <div style={{ flex: '1 1 130px' }}>
                        <Field label={idx === 0 ? uiText('单价 CNY/kg') : undefined}>
                          <TextInput
                            aria-label={ui`成分 ${idx + 1} 覆盖单价`}
                            type="number"
                            step="0.01"
                            value={comp.overridePricePerKg}
                            disabled={disabled}
                            placeholder={matchedMat ? ui`参考 ${matchedMat.pricePerKg}` : uiText('必填单价')}
                            onChange={e => updateComp(comp.key, { overridePricePerKg: e.target.value })}
                          />
                        </Field>
                      </div>
                    )}
                    {compositions.length > 1 && (
                      <Button
                        size="sm"
                        variant="quiet"
                        icon={Trash2}
                        aria-label={ui`删除成分 ${idx + 1}`}
                        disabled={disabled}
                        onClick={() => removeComp(comp.key)}
                      >
                        {uiText('移除')}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>

            {selectedStandard && (
              <FormGrid>
                {(selectedStandard.selvedgeTextFee ?? 0) > 0 && (
                  <Field label={uiText('边字加工')} group>
                    <Checkbox
                      checked={hasSelvedgeText}
                      disabled={disabled}
                      label={ui`包含边字（+${selectedStandard.selvedgeTextFee} 元/米）`}
                      onChange={v => {
                        dirtyReset();
                        setHasSelvedgeText(v);
                      }}
                    />
                  </Field>
                )}
                {selectedStandard.seriesAddons.length > 0 && (
                  <Field label={uiText('特定系列加价')}>
                    <Select
                      aria-label={uiText('特定系列加价')}
                      value={seriesAddonId}
                      disabled={disabled}
                      options={[
                        { value: '', label: '无' },
                        ...selectedStandard.seriesAddons.map(s => ({
                          value: s.id,
                          label: isRedactedCatalog ? maskCalcText(s.name) : ui`${maskCalcText(s.name)}（${signed(s.feePerMeter)} 元/米）`,
                          preserveLabel: true,
                        })),
                      ]}
                      onChange={e => {
                        dirtyReset();
                        setSeriesAddonId(e.target.value);
                      }}
                    />
                  </Field>
                )}
                {selectedStandard.finishAddons.length > 0 && (
                  <Field label={uiText('特殊品种 / 后整理')} group full>
                    <div className="mist-row" style={{ gap: 12, flexWrap: 'wrap' }}>
                      {selectedStandard.finishAddons.map(f => (
                        <Checkbox
                          key={f.id}
                          checked={finishAddonIds.includes(f.id)}
                          disabled={disabled}
                          label={
                            isRedactedCatalog
                              ? f.requiresBackingMaterialPrice
                                ? ui`${maskCalcText(f.name)}（必填复合材料价）`
                                : maskCalcText(f.name)
                              : f.kind === 'fixed'
                                ? ui`${maskCalcText(f.name)}（${signed(f.feePerMeter ?? 0)} 元/米）`
                                : f.requiresBackingMaterialPrice
                                  ? ui`${maskCalcText(f.name)}（+${f.percent}% · 必填复合材料价）`
                                  : ui`${maskCalcText(f.name)}（+${f.percent}%）`
                          }
                          onChange={checked => toggleFinish(f.id, checked)}
                        />
                      ))}
                    </div>
                  </Field>
                )}
                {selectedPercentAddons.length === 1 && (() => {
                  const addon = selectedPercentAddons[0];
                  const requiredBacking = !!addon.requiresBackingMaterialPrice;
                  const val = finishAddonBackingPrices[addon.id] ?? '';
                  return (
                    <Field label={uiText('复合材料价（CNY/米）')} required={requiredBacking}>
                      <TextInput
                        aria-label={uiText('复合材料价（CNY/米）')}
                        type="number"
                        step="0.01"
                        min={requiredBacking ? '0.01' : '0'}
                        value={val}
                        disabled={disabled}
                        placeholder={uiText(requiredBacking ? '须填写大于 0 的复合材料价' : '无复合底材填 0')}
                        onChange={e => {
                          dirtyReset();
                          const nextVal = e.target.value;
                          setFinishAddonBackingPrices(prev => ({ ...prev, [addon.id]: nextVal }));
                        }}
                      />
                    </Field>
                  );
                })()}
                {selectedPercentAddons.length > 1 &&
                  selectedPercentAddons.map(addon => {
                    const requiredBacking = !!addon.requiresBackingMaterialPrice;
                    const fieldLabel = ui`${maskCalcText(addon.name)} · 复合材料价（CNY/米）`;
                    return (
                      <Field key={addon.id} label={fieldLabel} required={requiredBacking}>
                        <TextInput
                          aria-label={fieldLabel}
                          type="number"
                          step="0.01"
                          min={requiredBacking ? '0.01' : '0'}
                          value={finishAddonBackingPrices[addon.id] ?? ''}
                          disabled={disabled}
                          placeholder={uiText(requiredBacking ? '须填写大于 0 的复合材料价' : '无复合底材填 0')}
                          onChange={e => {
                            dirtyReset();
                            const nextVal = e.target.value;
                            setFinishAddonBackingPrices(prev => ({ ...prev, [addon.id]: nextVal }));
                          }}
                        />
                      </Field>
                    );
                  })}
              </FormGrid>
            )}

            <div className="mist-col" style={{ gap: 8 }}>
              <div className="mist-row" style={{ gap: 8 }}>
                <span>{uiText('其它特殊加工')}</span>
                <span className="mist-spacer" />
                <Button size="sm" icon={Plus} data-ai-guide="pricing.fabric.add-special-addon" data-ai-guide-label={uiText('添加特殊加工')} disabled={disabled} onClick={addCustomAddon}>
                  {uiText('添加特殊加工')}
                </Button>
              </div>
              {customAddons.map((addon, idx) => (
                <div key={addon.key} className="mist-row" style={{ gap: 8, alignItems: 'flex-end' }}>
                  <div style={{ flex: '2 1 180px' }}>
                    <Field label={idx === 0 ? uiText('加工名称') : undefined}>
                      <TextInput
                        aria-label={ui`特殊加工 ${idx + 1} 名称`}
                        value={addon.name}
                        disabled={disabled}
                        onChange={e => updateCustomAddon(addon.key, { name: e.target.value })}
                      />
                    </Field>
                  </div>
                  <div style={{ flex: '1 1 120px' }}>
                    <Field label={idx === 0 ? uiText('金额 CNY/米') : undefined}>
                      <TextInput
                        aria-label={ui`特殊加工 ${idx + 1} 金额`}
                        type="number"
                        step="0.01"
                        value={addon.feePerMeter}
                        disabled={disabled}
                        onChange={e => updateCustomAddon(addon.key, { feePerMeter: e.target.value })}
                      />
                    </Field>
                  </div>
                  <Button size="sm" variant="quiet" icon={Trash2} disabled={disabled} onClick={() => removeCustomAddon(addon.key)}>
                    {uiText('移除')}
                  </Button>
                </div>
              ))}
            </div>

            <Field label={uiText('核价备注')} full>
              <TextArea
                aria-label={uiText('核价备注')}
                value={note}
                disabled={disabled}
                onChange={e => {
                  dirtyReset();
                  setNote(e.target.value);
                }}
              />
            </Field>

            <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Button
                icon={Save}
                loading={busy}
                disabled={disabled || busy || !canWrite || !preview.result}
                onClick={() => void saveSnapshot()}
              >
                {savedSnapshot ? ui`已保存 ${savedSnapshot.code}` : uiText('保存核价快照')}
              </Button>
              <span className="mist-spacer" />
              <Button
                variant="primary"
                icon={ArrowRight}
                loading={busy}
                disabled={disabled || busy || !canWrite || !preview.result || !canReadFabricCost || Boolean(preview.result.costBreakdownMasked)}
                data-ai-guide="pricing.fabric.calc-apply"
                data-ai-guide-label={uiText('带入退税外币定价试算')}
                data-ai-sensitive="true"
                onClick={() => void applyToPricing()}
              >
                {uiText('带入退税外币定价试算')}
              </Button>
            </div>
          </div>
        </Card>

        <Card className="mist-col-4">
          <CardHeader title={uiText('核价拆解')} />
          <KeyValue
            items={
              (!canReadFabricCost || preview.result?.costBreakdownMasked)
                ? [
                    {
                      label: uiText('建议含税出厂价'),
                      value: uiText('已隐藏'),
                    },
                  ]
                : [
                    {
                      label: uiText('建议含税出厂价'),
                      value: preview.result ? `${fmt2(preview.result.finalExFactoryPriceCny)} ${uiText('CNY/米')}` : uiText('等待完整输入'),
                    },
                    {
                      label: uiText('精确含税出厂价'),
                      value: preview.result ? `${fmt4(preview.result.finalExFactoryPriceCnyExact)} ${uiText('CNY/米')}` : '—',
                    },
                    {
                      label: uiText('原料含税成本'),
                      value: preview.result ? `${fmt4(preview.result.rawMaterialCostCny)} ${uiText('CNY/米')}` : '—',
                    },
                    {
                      label: uiText('核定总工费'),
                      value: preview.result ? `${fmt4(preview.result.totalProcessingFeeCny)} ${uiText('CNY/米')}` : '—',
                    },
                    ...(preview.result?.percentFinishTotal
                      ? [{ label: uiText('百分比后整理'), value: `${fmt4(preview.result.percentFinishTotal)} ${uiText('CNY/米')}` }]
                      : []),
                  ]
            }
          />
          <div className="mist-card-body mist-col" data-fabric-cost-result>
            {preview.problem && <Banner tone="warn" title={uiText('参数待补全')}><span>{preview.problem}</span></Banner>}
            {preview.result?.needsManualReview && (
              <Banner tone="warn" title={uiText('需人工复核')}>
                {(preview.result.reviewReasons ?? []).map((r, i) => (
                  <span key={i} style={{ display: 'block' }}>{maskCalcText(r)}</span>
                ))}
              </Banner>
            )}
            {preview.result && !preview.result.costBreakdownMasked && Array.isArray(preview.result.notices) && preview.result.notices.length > 0 && (
              <Banner title={uiText('核算提示')}>
                {preview.result.notices.map((n, i) => (
                  <span key={i} style={{ display: 'block' }}>{maskCalcText(n)}</span>
                ))}
              </Banner>
            )}
            {preview.result?.quoteComparison && canReadSuppliers && canReadFabricCost && !preview.result.costBreakdownMasked && (
              <div className="mist-col" style={{ gap: 4 }} data-supplier-quote-comparison>
                <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <span>{uiText('供应商比价')}</span>
                  <Pill tone={comparisonTone(preview.result.quoteComparison.status)}>
                    {uiText(preview.result.quoteComparison.label)}
                  </Pill>
                </div>
                <span className="mist-note mist-num">
                  {ui`实报 ${fmt2(preview.result.quoteComparison.supplierQuoteCny)} vs 核定 ${fmt2(preview.result.quoteComparison.finalPriceCny)}（差额 ${signed(preview.result.quoteComparison.deviationAmount)} CNY/米）`}
                </span>
              </div>
            )}
            {(!canReadFabricCost || preview.result?.costBreakdownMasked) ? (
              <span className="mist-note">{uiText('成本拆解与工厂费率按岗位权限隐藏')}</span>
            ) : preview.result && (
              <KeyValue
                items={[
                  {
                    label: uiText('基础工费'),
                    value: ui`${fmt4(preview.result.baseProcessingFee)}（${uiText(preview.result.baseFeeTierKind === 'high' ? '高档' : '混纺档')} · ${preview.result.matchedYarnTier?.matchedYarnCount ?? '—'} 支）`,
                  },
                  {
                    label: uiText('阶梯调整'),
                    value: ui`${signed(preview.result.orderTierAdjustment, 4)}（${preview.result.matchedOrderTier?.label || '—'}）`,
                  },
                  { label: uiText('克重调整'), value: signed(preview.result.weightAdjustment, 4) },
                  ...(preview.result.selvedgeFee ? [{ label: uiText('边字'), value: signed(preview.result.selvedgeFee, 4) }] : []),
                  ...(preview.result.seriesFee ? [{ label: uiText('系列'), value: signed(preview.result.seriesFee, 4) }] : []),
                  ...(preview.result.specialBlendFee ? [{ label: uiText('特种混纺'), value: signed(preview.result.specialBlendFee, 4) }] : []),
                  ...(preview.result.fixedFinishTotal ? [{ label: uiText('固定后整理'), value: signed(preview.result.fixedFinishTotal, 4) }] : []),
                  ...(preview.result.customSpecialTotal ? [{ label: uiText('其它特殊加工'), value: signed(preview.result.customSpecialTotal, 4) }] : []),
                ]}
              />
            )}
          </div>
        </Card>
      </section>

      {viewingSnapshot && <FabricCostSnapshotDetailCard snapshot={viewingSnapshot} />}

      <Card>
        <CardHeader title={uiText('核价快照留档')} />
        <DataTable
          ariaLabel={uiText('面料核价快照')}
          rows={snapshots}
          rowKey={s => s.id}
          columns={snapshotCols}
          empty={<EmptyState title={uiText('还没有面料核价快照')} compact />}
        />
      </Card>
      {calcUnsaved.dialog}
    </div>
  );
}

// ============================================================
// 页签二：核价标准与原料参考价配置（pricing:admin 门禁）
// ============================================================

type OrderTierRowDraft = {
  id: string;
  label: string;
  minColors: string;
  maxColors: string;
  minMeters: string;
  maxMeters: string;
  maxMetersExclusive: boolean;
  processingAdjustment: string;
  normalYieldFactor: string;
  specialDefaultYieldFactor: string;
  specialYieldMap: string; // 格式：fiber_s:1.25,fiber_x:1.20
};

type YarnTierRowDraft = { rowKey: string; yarnCount: string; highTierFee: string; blendTierFee: string };
type HeavyTierRowDraft = { rowKey: string; minGsm: string; maxGsm: string; feeDelta: string };
type SeriesRowDraft = { id: string; name: string; feePerMeter: string };
type SpecialBlendRowDraft = { id: string; name: string; primaryFiberKey: string; secondaryFiberKey: string; tiersText: string };
type FinishRowDraft = { id: string; name: string; kind: 'fixed' | 'percent'; value: string; requiresBackingMaterialPrice: boolean };

type StandardEditorDraft = {
  id?: string;
  supplierId: string;
  supplierName: string;
  active: boolean;
  effectiveFrom: string;
  note: string;
  selvedgeTextFee: string;
  primaryFiberThreshold: string;
  primaryFiberKeys: string;
  orderTiers: OrderTierRowDraft[];
  yarnCountTiers: YarnTierRowDraft[];
  baseMinGsm: string;
  baseMaxGsm: string;
  lightStepGsm: string;
  lightDeltaPerStep: string;
  lightMaxDiscount: string;
  heavyTiers: HeavyTierRowDraft[];
  manualReviewAboveGsm: string;
  seriesAddons: SeriesRowDraft[];
  specialBlendAddons: SpecialBlendRowDraft[];
  finishAddons: FinishRowDraft[];
};

function blankStandardDraft(today: string): StandardEditorDraft {
  return {
    supplierId: '',
    supplierName: '',
    active: true,
    effectiveFrom: today,
    note: '',
    selvedgeTextFee: '0',
    primaryFiberThreshold: '60',
    primaryFiberKeys: '',
    orderTiers: [
      {
        id: nextRowId('tier'),
        label: '',
        minColors: '',
        maxColors: '2',
        minMeters: '500',
        maxMeters: '',
        maxMetersExclusive: false,
        processingAdjustment: '0',
        normalYieldFactor: '1.15',
        specialDefaultYieldFactor: '',
        specialYieldMap: '',
      },
    ],
    yarnCountTiers: [{ rowKey: nextRowId('yarn'), yarnCount: '', highTierFee: '', blendTierFee: '' }],
    baseMinGsm: '400',
    baseMaxGsm: '500',
    lightStepGsm: '',
    lightDeltaPerStep: '',
    lightMaxDiscount: '',
    heavyTiers: [],
    manualReviewAboveGsm: '',
    seriesAddons: [],
    specialBlendAddons: [],
    finishAddons: [],
  };
}

function standardToDraft(std: FabricCostStandard, asNewVersion: boolean): StandardEditorDraft {
  return {
    ...(asNewVersion ? {} : { id: std.id }),
    supplierId: std.supplierId || '',
    supplierName: std.supplierName,
    active: std.active,
    effectiveFrom: std.effectiveFrom,
    note: std.note || '',
    selvedgeTextFee: String(std.selvedgeTextFee ?? 0),
    primaryFiberThreshold: String(std.baseFeeMatrix.primaryFiberThreshold),
    primaryFiberKeys: std.baseFeeMatrix.primaryFiberKeys.join(', '),
    orderTiers: std.orderTiers.map(t => ({
      id: t.id,
      label: t.label,
      minColors: t.colorCondition.minColors !== undefined ? String(t.colorCondition.minColors) : '',
      maxColors: t.colorCondition.maxColors !== undefined ? String(t.colorCondition.maxColors) : '',
      minMeters: String(t.minMeters),
      maxMeters: t.maxMeters != null ? String(t.maxMeters) : '',
      maxMetersExclusive: Boolean(t.maxMeters != null && t.maxMetersExclusive),
      processingAdjustment: String(t.processingAdjustment),
      normalYieldFactor: String(t.normalYieldFactor),
      specialDefaultYieldFactor: t.specialDefaultYieldFactor !== undefined ? String(t.specialDefaultYieldFactor) : '',
      specialYieldMap: t.specialFiberYieldFactors
        ? Object.entries(t.specialFiberYieldFactors)
            .map(([k, v]) => `${k}:${v}`)
            .join(', ')
        : '',
    })),
    yarnCountTiers: std.baseFeeMatrix.yarnCountTiers.map(y => ({
      rowKey: nextRowId('yarn'),
      yarnCount: String(y.yarnCount),
      highTierFee: String(y.highTierFee),
      blendTierFee: String(y.blendTierFee),
    })),
    baseMinGsm: String(std.weightRules.baseMinGsm),
    baseMaxGsm: String(std.weightRules.baseMaxGsm),
    lightStepGsm: std.weightRules.lightWeightStep ? String(std.weightRules.lightWeightStep.stepGsm) : '',
    lightDeltaPerStep: std.weightRules.lightWeightStep ? String(std.weightRules.lightWeightStep.deltaPerStep) : '',
    lightMaxDiscount: std.weightRules.lightWeightStep?.maxDiscount !== undefined ? String(std.weightRules.lightWeightStep.maxDiscount) : '',
    heavyTiers: std.weightRules.heavyTiers.map(h => ({
      rowKey: nextRowId('heavy'),
      minGsm: String(h.minGsm),
      maxGsm: h.maxGsm != null ? String(h.maxGsm) : '',
      feeDelta: String(h.feeDelta),
    })),
    manualReviewAboveGsm: std.weightRules.manualReviewAboveGsm !== undefined ? String(std.weightRules.manualReviewAboveGsm) : '',
    seriesAddons: std.seriesAddons.map(s => ({ id: s.id, name: s.name, feePerMeter: String(s.feePerMeter) })),
    specialBlendAddons: std.specialBlendAddons.map(b => ({
      id: b.id,
      name: b.name,
      primaryFiberKey: b.primaryFiberKey,
      secondaryFiberKey: b.secondaryFiberKey,
      tiersText: b.tiers.map(t => `${t.ratioPercent}:${t.feeDelta}`).join(', '),
    })),
    finishAddons: std.finishAddons.map(f => ({
      id: f.id,
      name: f.name,
      kind: f.kind,
      value: String(f.kind === 'fixed' ? (f.feePerMeter ?? 0) : (f.percent ?? 0)),
      requiresBackingMaterialPrice: !!f.requiresBackingMaterialPrice,
    })),
  };
}

const FORBIDDEN_PROTO_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
]);

export function parseKeyValMap(raw: string): Record<string, number> | undefined {
  const entries = raw
    .split(/[,，\n]/)
    .map(s => s.trim())
    .filter(Boolean);
  if (!entries.length) return undefined;
  const out: Record<string, number> = {};
  for (const part of entries) {
    const [k, v] = part.split(/[:：]/).map(s => s.trim());
    if (!k || !v || !Number.isFinite(Number(v))) throw new Error(ui`特种用毛率格式错误：${part}，请使用 纤维键:用毛率`);
    if (FORBIDDEN_PROTO_KEYS.has(k)) throw new Error(ui`非法纤维键：${k}`);
    out[k] = Number(v);
  }
  return out;
}

function parseBlendTiers(raw: string): Array<{ ratioPercent: number; feeDelta: number }> {
  const entries = raw
    .split(/[,，\n]/)
    .map(s => s.trim())
    .filter(Boolean);
  if (!entries.length) throw new Error(uiText('特种混纺比例档位不能为空，请按 比例:加价 格式填写'));
  return entries.map(part => {
    const [r, f] = part.split(/[:：]/).map(s => s.trim());
    if (!r || !f || !Number.isFinite(Number(r)) || !Number.isFinite(Number(f))) {
      throw new Error(ui`特种混纺比例档位格式错误：${part}`);
    }
    return { ratioPercent: Number(r), feeDelta: Number(f) };
  });
}

function draftToStandardPayload(d: StandardEditorDraft): FabricCostStandardInput {
  const primaryFiberKeys = d.primaryFiberKeys
    .split(/[,，\s]+/)
    .map(s => s.trim())
    .filter(Boolean);
  const orderTiers: FabricCostOrderTier[] = d.orderTiers.map((t, idx) => {
    const specialMap = parseKeyValMap(t.specialYieldMap);
    return {
      id: t.id.trim() || `tier-${idx + 1}`,
      label: t.label.trim(),
      colorCondition: {
        ...(t.minColors.trim() ? { minColors: Number(t.minColors) } : {}),
        ...(t.maxColors.trim() ? { maxColors: Number(t.maxColors) } : {}),
      },
      minMeters: Number(t.minMeters),
      ...(t.maxMeters.trim() ? { maxMeters: Number(t.maxMeters), ...(t.maxMetersExclusive ? { maxMetersExclusive: true } : {}) } : {}),
      processingAdjustment: Number(t.processingAdjustment || '0'),
      normalYieldFactor: Number(t.normalYieldFactor),
      ...(t.specialDefaultYieldFactor.trim() ? { specialDefaultYieldFactor: Number(t.specialDefaultYieldFactor) } : {}),
      ...(specialMap ? { specialFiberYieldFactors: specialMap } : {}),
    };
  });
  const yarnCountTiers: FabricCostYarnCountTier[] = d.yarnCountTiers.map(y => ({
    yarnCount: Number(y.yarnCount),
    highTierFee: Number(y.highTierFee),
    blendTierFee: Number(y.blendTierFee),
  }));
  const lightWeightStep =
    d.lightStepGsm.trim() && d.lightDeltaPerStep.trim()
      ? {
          stepGsm: Number(d.lightStepGsm),
          deltaPerStep: Number(d.lightDeltaPerStep),
          ...(d.lightMaxDiscount.trim() ? { maxDiscount: Number(d.lightMaxDiscount) } : {}),
        }
      : undefined;
  const heavyTiers = d.heavyTiers.map(h => ({
    minGsm: Number(h.minGsm),
    ...(h.maxGsm.trim() ? { maxGsm: Number(h.maxGsm) } : {}),
    feeDelta: Number(h.feeDelta),
  }));
  const seriesAddons: FabricCostSeriesAddon[] = d.seriesAddons.map((s, idx) => ({
    id: s.id.trim() || `series-${idx + 1}`,
    name: s.name.trim(),
    feePerMeter: Number(s.feePerMeter),
  }));
  const specialBlendAddons: FabricCostSpecialBlendRule[] = d.specialBlendAddons.map((b, idx) => ({
    id: b.id.trim() || `blend-${idx + 1}`,
    name: b.name.trim(),
    primaryFiberKey: b.primaryFiberKey.trim(),
    secondaryFiberKey: b.secondaryFiberKey.trim(),
    tiers: parseBlendTiers(b.tiersText),
  }));
  const finishAddons: FabricCostFinishAddon[] = d.finishAddons.map((f, idx) =>
    f.kind === 'fixed'
      ? { id: f.id.trim() || `finish-${idx + 1}`, name: f.name.trim(), kind: 'fixed', feePerMeter: Number(f.value) }
      : {
          id: f.id.trim() || `finish-${idx + 1}`,
          name: f.name.trim(),
          kind: 'percent',
          percent: Number(f.value),
          ...(f.requiresBackingMaterialPrice ? { requiresBackingMaterialPrice: true } : {}),
        },
  );
  return {
    ...(d.id ? { id: d.id } : {}),
    ...(d.supplierId ? { supplierId: d.supplierId } : {}),
    supplierName: d.supplierName.trim(),
    active: d.active,
    effectiveFrom: d.effectiveFrom,
    ...(d.note.trim() ? { note: d.note.trim() } : {}),
    orderTiers,
    baseFeeMatrix: {
      primaryFiberThreshold: Number(d.primaryFiberThreshold),
      primaryFiberKeys,
      yarnCountTiers,
    },
    weightRules: {
      baseMinGsm: Number(d.baseMinGsm),
      baseMaxGsm: Number(d.baseMaxGsm),
      ...(lightWeightStep ? { lightWeightStep } : {}),
      heavyTiers,
      ...(d.manualReviewAboveGsm.trim() ? { manualReviewAboveGsm: Number(d.manualReviewAboveGsm) } : {}),
    },
    selvedgeTextFee: Number(d.selvedgeTextFee || '0'),
    seriesAddons,
    specialBlendAddons,
    finishAddons,
  };
}

export function FabricCostStandardsPanel() {
  const w = useMistWorkspace();
  const session = useMistSession();
  const toast = useToast();
  useInterfaceLanguage();
  const today = platformBusinessDate(businessNow());
  const canAdmin = session.hasPermission('pricing:admin') && !Array.isArray(w.workspace?.access?.manageableCustomerIds);
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const hiddenStdNames = React.useMemo(
    () => collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskStdText = (raw: string | null | undefined) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenStdNames) : '');
  const hasHiddenInStdList = (raw: string | null | undefined, hiddenNames: string[]) =>
    Boolean(raw && hiddenNames.length && replaceHiddenCounterpartyNames(raw, hiddenNames, '__HIDDEN__') !== raw);
  const materialContainsHidden = (m: FabricCostMaterial, hiddenNames = hiddenStdNames) =>
    Boolean(m.costCatalogRedacted) || [m.name, m.spec, m.note].some(val => hasHiddenInStdList(val, hiddenNames));
  const standardTextContainsHidden = (std: FabricCostStandard, hiddenNames = hiddenStdNames) =>
    [
      std.supplierName,
      std.note,
      ...(std.orderTiers || []).map(t => t.label),
      ...(std.seriesAddons || []).map(a => a.name),
      ...(std.specialBlendAddons || []).map(a => a.name),
      ...(std.finishAddons || []).map(a => a.name),
    ].some(val => hasHiddenInStdList(val, hiddenNames));
  const isStandardEditBlocked = (std: FabricCostStandard, liveCanReadSup = canReadSuppliers, hiddenNames = hiddenStdNames) => {
    if (!liveCanReadSup && (Boolean(std.supplierId) || Boolean(std.costCatalogRedacted) || Boolean(std.supplierName?.trim()))) {
      return true;
    }
    return standardTextContainsHidden(std, hiddenNames);
  };
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  const canAdminRef = React.useRef(canAdmin);
  canAdminRef.current = canAdmin;
  const editingOriginalSupplierIdRef = React.useRef<string>('');
  const disabled = w.loading || w.saving || !!w.pending || !!w.pendingCreate;

  const materials = w.state?.platform.fabricCostMaterials ?? [];
  const standards = w.state?.platform.fabricCostStandards ?? [];
  const suppliers = w.state?.market.suppliers ?? [];

  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [matDeleteTarget, setMatDeleteTarget] = React.useState<FabricCostMaterial | null>(null);
  const workspaceKey = `${session.sessionKey || ''}:${session.user?.id || ''}:${w.workspace?.id || ''}`;
  const aliveRef = React.useRef(true);
  const activeWorkspaceRef = React.useRef(workspaceKey);
  const busyRef = React.useRef<symbol | null>(null);
  activeWorkspaceRef.current = workspaceKey;
  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // 原料单价弹窗状态
  const [matOpen, setMatOpen] = React.useState(false);
  const [matImportOpen, setMatImportOpen] = React.useState(false);
  const [matImportPickerKey, setMatImportPickerKey] = React.useState(0);
  const [matImportFileName, setMatImportFileName] = React.useState('');
  const [matImportWorkbook, setMatImportWorkbook] = React.useState<SpreadsheetWorkbookResult | null>(null);
  const [matImportActiveSheet, setMatImportActiveSheet] = React.useState('');
  const [matImportReadError, setMatImportReadError] = React.useState('');
  const [matImportParsed, setMatImportParsed] = React.useState<FabricMaterialImportParseResult | null>(null);
  const [matImporting, setMatImporting] = React.useState(false);
  const [matImportProgress, setMatImportProgress] = React.useState<{ current: number; total: number; label: string } | null>(null);
  const [matImportResults, setMatImportResults] = React.useState<Array<{
    rowNumber: number;
    name: string;
    fiberKey: string;
    pricePerKg: number | null;
    action: 'create' | 'update';
    status: 'success' | 'failed' | 'skipped';
    error?: string;
  }> | null>(null);
  const matImportAlive = React.useRef(true);
  const matImportRunning = React.useRef(false);
  const matImportEpochRef = React.useRef(0);
  React.useEffect(() => {
    matImportAlive.current = true;
    return () => {
      matImportAlive.current = false;
    };
  }, []);

  const validRevision = (revision: unknown): number | undefined =>
    typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
  const wRef = React.useRef(w);
  wRef.current = w;
  const readLiveRevision = () => {
    const cur = wRef.current;
    const fromGetter = validRevision(cur.getLiveRevision?.());
    const fromProp = validRevision(cur.workspace?.revision);
    if (fromGetter !== undefined && fromProp !== undefined) return Math.max(fromGetter, fromProp);
    return fromGetter ?? fromProp;
  };
  const renderedRevision = readLiveRevision();
  const matImportRevisionRef = React.useRef<number | undefined>(undefined);
  const matRevisionRef = React.useRef<number | undefined>(undefined);
  const matDeleteRevisionRef = React.useRef<number | undefined>(undefined);
  const stdRevisionRef = React.useRef<number | undefined>(undefined);

  const resetMatImport = () => {
    if (matImportRunning.current) return;
    matImportEpochRef.current += 1;
    matImportRevisionRef.current = undefined;
    setMatImportFileName('');
    setMatImportWorkbook(null);
    setMatImportActiveSheet('');
    setMatImportReadError('');
    setMatImportParsed(null);
    setMatImportProgress(null);
    setMatImportResults(null);
    setMatImportPickerKey(k => k + 1);
  };

  React.useEffect(() => {
    busyRef.current = null;
    matImportRunning.current = false;
    matImportRevisionRef.current = undefined;
    matRevisionRef.current = undefined;
    matDeleteRevisionRef.current = undefined;
    stdRevisionRef.current = undefined;
    setBusy(false);
    setError('');
    setMatDeleteTarget(null);
    setMatOpen(false);
    setStdOpen(false);
    setMatImportOpen(false);
    setMatImporting(false);
    resetMatImport();
  }, [workspaceKey]);

  const openMatImport = () => {
    if (matImporting || matImportRunning.current) return;
    setError('');
    resetMatImport();
    setMatImportOpen(true);
  };

  const matImportReleaseRef = React.useRef<() => void>(() => {});
  const closeMatImportNow = () => {
    matImportReleaseRef.current();
    matImportEpochRef.current += 1;
    matImportRevisionRef.current = undefined;
    setMatImportOpen(false);
  };
  const closeMatImport = () => {
    if (matImporting || matImportRunning.current) return;
    matImportGuardRef.current(closeMatImportNow);
  };
  const matImportGuardRef = React.useRef<(next: () => void) => void>(next => next());

  const applyMatImportMatrix = (matrix: unknown[][]) => {
    const next = parseFabricMaterialImportRows(matrix, materials);
    if (next.fatalError) {
      matImportRevisionRef.current = undefined;
      setMatImportParsed(null);
      setMatImportReadError(next.fatalError);
    } else {
      matImportRevisionRef.current = readLiveRevision();
      setMatImportReadError('');
      setMatImportParsed(next);
    }
  };

  const handleMatImportFiles = async (files: File[]) => {
    const file = files[0];
    if (!file || matImporting || matImportRunning.current) return;
    const bound = workspaceKey;
    const token = ++matImportEpochRef.current;
    const isCurrent = () =>
      matImportAlive.current &&
      activeWorkspaceRef.current === bound &&
      matImportEpochRef.current === token;
    setMatImportFileName(file.name);
    setMatImportWorkbook(null);
    setMatImportActiveSheet('');
    setMatImportReadError('');
    setMatImportResults(null);
    setMatImportProgress(null);
    try {
      const content = await readBrowserSpreadsheetFile(file);
      if (!isCurrent()) return;
      const wb = await parseSpreadsheetWorkbook(content, file.name, {
        scoreSheet: scoreFabricMaterialSheet,
      });
      if (!isCurrent()) return;
      setMatImportWorkbook(wb);
      setMatImportActiveSheet(wb.activeSheet);
      applyMatImportMatrix(wb.matrix);
    } catch (e) {
      if (!isCurrent()) return;
      setMatImportWorkbook(null);
      setMatImportActiveSheet('');
      setMatImportParsed(null);
      setMatImportReadError(
        e instanceof Error ? e.message : uiText('表格解析失败，请确认格式为 .xlsx / .xls / .csv'),
      );
    } finally {
      if (isCurrent()) setMatImportPickerKey(k => k + 1);
    }
  };

  const handleMatImportSheetChange = (nextSheet: string) => {
    if (!matImportWorkbook || matImporting || matImportRunning.current || nextSheet === matImportActiveSheet) return;
    const bound = workspaceKey;
    const token = ++matImportEpochRef.current;
    const isCurrent = () =>
      matImportAlive.current &&
      activeWorkspaceRef.current === bound &&
      matImportEpochRef.current === token;
    if (!isCurrent()) return;
    try {
      const matrix = matImportWorkbook.selectSheet(nextSheet);
      if (!isCurrent()) return;
      setMatImportActiveSheet(nextSheet);
      setMatImportResults(null);
      setMatImportProgress(null);
      applyMatImportMatrix(matrix);
    } catch (e) {
      if (!isCurrent()) return;
      setMatImportParsed(null);
      setMatImportReadError(e instanceof Error ? e.message : uiText('工作表切换失败'));
    }
  };

  const runMatImport = async () => {
    if (!canAdmin || disabled || matImporting || matImportRunning.current || !matImportParsed?.validRows.length) return;
    const queue = matImportParsed.validRows;
    const bound = workspaceKey;
    const token = ++matImportEpochRef.current;
    const isCurrent = () =>
      matImportAlive.current &&
      activeWorkspaceRef.current === bound &&
      matImportEpochRef.current === token;
    matImportRunning.current = true;
    setMatImporting(true);
    setMatImportResults(null);
    const out: NonNullable<typeof matImportResults> = [];
    let expectedRevision = validRevision(matImportRevisionRef.current ?? readLiveRevision());
    try {
      for (let i = 0; i < queue.length; i++) {
        const row = queue[i];
        if (!isCurrent()) break;
        if (!canAdminRef.current) {
          for (let j = i; j < queue.length; j++) {
            const rest = queue[j];
            out.push({
              rowNumber: rest.rowNumber,
              name: rest.name,
              fiberKey: rest.fiberKey,
              pricePerKg: rest.pricePerKg,
              action: rest.action,
              status: 'skipped',
              error: uiText('没有权限'),
            });
          }
          break;
        }
        setMatImportProgress({ current: i + 1, total: queue.length, label: `${row.name} (${row.fiberKey})` });
        try {
          if (!isCurrent()) break;
          const command = {
            type: 'platform.fabricCost.material.save' as const,
            payload: row.payload!,
          };
          const receipt = await (expectedRevision !== undefined
            ? w.run(command, { expectedRevision })
            : w.run(command));
          if (!isCurrent()) break;
          const ackRevision = validRevision(receipt?.revision);
          expectedRevision = ackRevision;
          matImportRevisionRef.current = expectedRevision;
          out.push({
            rowNumber: row.rowNumber,
            name: row.name,
            fiberKey: row.fiberKey,
            pricePerKg: row.pricePerKg,
            action: row.action,
            status: 'success',
          });
        } catch (e) {
          if (!isCurrent()) break;
          expectedRevision = undefined;
          matImportRevisionRef.current = undefined;
          const msg = e instanceof Error ? e.message : uiText('原料保存失败');
          out.push({
            rowNumber: row.rowNumber,
            name: row.name,
            fiberKey: row.fiberKey,
            pricePerKg: row.pricePerKg,
            action: row.action,
            status: 'failed',
            error: msg,
          });
          if ((e as { mistPendingCommand?: unknown })?.mistPendingCommand) {
            for (let j = i + 1; j < queue.length; j++) {
              const rest = queue[j];
              out.push({
                rowNumber: rest.rowNumber,
                name: rest.name,
                fiberKey: rest.fiberKey,
                pricePerKg: rest.pricePerKg,
                action: rest.action,
                status: 'skipped',
                error: uiText('上一笔请求结果待核对，已暂停后续导入'),
              });
            }
            break;
          }
        }
      }
      if (!isCurrent()) return;
      matImportReleaseRef.current();
      setMatImportResults(out);
      const okCount = out.filter(r => r.status === 'success').length;
      const failCount = out.length - okCount;
      if (okCount > 0 && failCount === 0) {
        toast(okCount === 1 ? uiText('已导入 1 条原料参考价') : ui`已导入 ${okCount} 条原料参考价`);
      } else if (okCount > 0) {
        toast(ui`原料参考价导入完成：成功 ${okCount} 条，失败 ${failCount} 条`);
      }
    } finally {
      if (matImportEpochRef.current === token) {
        matImportRunning.current = false;
        if (matImportAlive.current && activeWorkspaceRef.current === bound) {
          setMatImporting(false);
          setMatImportProgress(null);
        }
      }
    }
  };
  const [matDraft, setMatDraft] = React.useState({
    id: '',
    name: '',
    spec: '',
    fiberKey: '',
    isSpecialFiber: false,
    pricePerKg: '',
    note: '',
  });
  const [matInitialSnapshot, setMatInitialSnapshot] = React.useState('');

  // 核价标准弹窗状态
  const [stdOpen, setStdOpen] = React.useState(false);
  const [stdDraft, setStdDraft] = React.useState<StandardEditorDraft>(() => blankStandardDraft(today));
  const [stdInitialSnapshot, setStdInitialSnapshot] = React.useState('');

  const matDirty = matOpen && canAdmin && !w.pending && !w.pendingCreate && JSON.stringify(matDraft) !== matInitialSnapshot;
  const stdDirty = stdOpen && canAdmin && !w.pending && !w.pendingCreate && JSON.stringify(stdDraft) !== stdInitialSnapshot;
  const matImportDirty = matImportOpen && canAdmin && !w.pending && !w.pendingCreate && !matImporting && !!matImportParsed && !matImportResults;
  const matUnsaved = useUnsavedGuard({ dirty: matDirty });
  const stdUnsaved = useUnsavedGuard({ dirty: stdDirty });
  const matImportUnsaved = useUnsavedGuard({ dirty: matImportDirty });
  matImportReleaseRef.current = matImportUnsaved.release;
  matImportGuardRef.current = matImportUnsaved.guard;
  const matDialogLocked = busy || disabled || !canAdmin;
  const matImportLocked = matImporting || disabled || !canAdmin;

  React.useEffect(() => {
    if (canAdmin) return;
    if (matOpen && !busy && !busyRef.current) {
      matUnsaved.release();
      matRevisionRef.current = undefined;
      setMatOpen(false);
    }
    if (stdOpen && !busy && !busyRef.current) {
      stdUnsaved.release();
      stdRevisionRef.current = undefined;
      setStdOpen(false);
    }
    if (matImportOpen && !matImporting && !matImportRunning.current) {
      matImportUnsaved.release();
      matImportEpochRef.current += 1;
      matImportRevisionRef.current = undefined;
      setMatImportOpen(false);
    }
    if (matDeleteTarget && !busy && !busyRef.current) {
      matDeleteRevisionRef.current = undefined;
      setMatDeleteTarget(null);
    }
  }, [canAdmin, matOpen, stdOpen, matImportOpen, matDeleteTarget, busy, matImporting, matUnsaved.release, stdUnsaved.release, matImportUnsaved.release]);

  const requestCloseMat = () => {
    if (busy) return;
    matUnsaved.guard(() => {
      matRevisionRef.current = undefined;
      setMatOpen(false);
    });
  };

  const requestCloseStd = () => {
    if (busy) return;
    stdUnsaved.guard(() => {
      stdRevisionRef.current = undefined;
      setStdOpen(false);
    });
  };

  const openNewMaterial = () => {
    setError('');
    matRevisionRef.current = readLiveRevision();
    const next = { id: '', name: '', spec: '', fiberKey: '', isSpecialFiber: false, pricePerKg: '', note: '' };
    setMatDraft(next);
    setMatInitialSnapshot(JSON.stringify(next));
    matUnsaved.restore();
    setMatOpen(true);
  };

  const openEditMaterial = (m: FabricCostMaterial) => {
    if (materialContainsHidden(m)) {
      setError(uiText(m.costCatalogRedacted ? '原料参考单价已隐藏，暂不可编辑' : '当前账号无权查看该原料包含的保密信息，暂不可编辑'));
      return;
    }
    setError('');
    matRevisionRef.current = readLiveRevision();
    const next = {
      id: m.id,
      name: m.name,
      spec: m.spec || '',
      fiberKey: m.fiberKey,
      isSpecialFiber: !!m.isSpecialFiber,
      pricePerKg: String(m.pricePerKg),
      note: m.note || '',
    };
    setMatDraft(next);
    setMatInitialSnapshot(JSON.stringify(next));
    matUnsaved.restore();
    setMatOpen(true);
  };

  const saveMaterial = async () => {
    if (!canAdmin || disabled || busy || busyRef.current) return;
    if (matDraft.id) {
      const liveState = wRef.current.state;
      const liveMatCanReadCust = sessionRef.current.hasPermission('relations:read');
      const liveMatCanReadSup = sessionRef.current.hasPermission('suppliers:read');
      const liveHidden = collectHiddenTextTokens(liveState, {
        canReadCustomers: liveMatCanReadCust,
        canReadSuppliers: liveMatCanReadSup,
      }, hiddenSideContactData(liveState, liveMatCanReadCust, liveMatCanReadSup).hiddenTerms);
      const liveMat = liveState?.platform.fabricCostMaterials?.find(x => x.id === matDraft.id);
      if (liveMat && materialContainsHidden(liveMat, liveHidden)) {
        setError(uiText(liveMat.costCatalogRedacted ? '原料参考单价已隐藏，暂不可编辑' : '当前账号无权查看该原料包含的保密信息，暂不可编辑'));
        return;
      }
    }
    if (!matDraft.name.trim()) {
      setError(uiText('请填写原料名称'));
      return;
    }
    if (!matDraft.fiberKey.trim()) {
      setError(uiText('请填写纤维归类键'));
      return;
    }
    const parsedPrice = Number(matDraft.pricePerKg);
    if (!matDraft.pricePerKg.trim() || !Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      setError(uiText('含税单价须为大于 0 的数字'));
      return;
    }
    const wasDirty = matDirty;
    const token = Symbol('fabric-material-save');
    const bound = workspaceKey;
    busyRef.current = token;
    setBusy(true);
    setError('');
    matUnsaved.release();
    try {
      const rev = validRevision(matRevisionRef.current ?? readLiveRevision());
      const command = {
        type: 'platform.fabricCost.material.save' as const,
        payload: {
          ...(matDraft.id ? { id: matDraft.id } : {}),
          name: matDraft.name.trim(),
          ...(matDraft.spec.trim() ? { spec: matDraft.spec.trim() } : {}),
          fiberKey: matDraft.fiberKey.trim(),
          isSpecialFiber: matDraft.isSpecialFiber,
          pricePerKg: parsedPrice,
          ...(matDraft.note.trim() ? { note: matDraft.note.trim() } : {}),
        },
      };
      await (rev !== undefined ? w.run(command, { expectedRevision: rev }) : w.run(command));
      if (!aliveRef.current || activeWorkspaceRef.current !== bound) return;
      matRevisionRef.current = undefined;
      toast(uiText('原料参考单价已保存'));
      if (!wasDirty) matUnsaved.restore();
      setMatOpen(false);
    } catch (e) {
      if (aliveRef.current && activeWorkspaceRef.current === bound) {
        if (isRevisionConflictError(e)) {
          const refreshed = readLiveRevision();
          if (refreshed !== undefined) matRevisionRef.current = refreshed;
        }
        matUnsaved.restore();
        setError(e instanceof Error ? e.message : uiText('原料参考单价保存失败'));
      }
    } finally {
      if (busyRef.current === token) {
        busyRef.current = null;
        if (aliveRef.current && activeWorkspaceRef.current === bound) setBusy(false);
      }
    }
  };

  const deleteMaterial = async (id: string) => {
    if (!canAdmin || disabled || busy || busyRef.current) return;
    const token = Symbol('fabric-material-delete');
    const bound = workspaceKey;
    busyRef.current = token;
    setBusy(true);
    setError('');
    try {
      const rev = validRevision(matDeleteRevisionRef.current ?? readLiveRevision());
      const command = { type: 'platform.fabricCost.material.delete' as const, payload: { id } };
      await (rev !== undefined ? w.run(command, { expectedRevision: rev }) : w.run(command));
      if (!aliveRef.current || activeWorkspaceRef.current !== bound) return;
      matDeleteRevisionRef.current = undefined;
      toast(uiText('已删除原料参考单价'));
      setMatDeleteTarget(null);
    } catch (e) {
      if (aliveRef.current && activeWorkspaceRef.current === bound) {
        if (isRevisionConflictError(e)) {
          const refreshed = readLiveRevision();
          if (refreshed !== undefined) matDeleteRevisionRef.current = refreshed;
        }
        setError(e instanceof Error ? e.message : uiText('删除失败'));
      }
    } finally {
      if (busyRef.current === token) {
        busyRef.current = null;
        if (aliveRef.current && activeWorkspaceRef.current === bound) setBusy(false);
      }
    }
  };

  const openNewStandard = () => {
    setError('');
    stdRevisionRef.current = readLiveRevision();
    editingOriginalSupplierIdRef.current = '';
    const next = blankStandardDraft(today);
    setStdDraft(next);
    setStdInitialSnapshot(JSON.stringify(next));
    stdUnsaved.restore();
    setStdOpen(true);
  };

  const openEditStandard = (std: FabricCostStandard, asNewVersion: boolean) => {
    if (isStandardEditBlocked(std)) {
      setError(uiText(!canReadSuppliers ? '需要供应商查看权限才能编辑或复制含供应商的核价标准' : '当前账号无权查看该标准包含的保密信息，暂不可编辑'));
      return;
    }
    setError('');
    stdRevisionRef.current = readLiveRevision();
    editingOriginalSupplierIdRef.current = asNewVersion ? '' : (std.supplierId || '');
    const next = standardToDraft(std, asNewVersion);
    setStdDraft(next);
    setStdInitialSnapshot(JSON.stringify(next));
    stdUnsaved.restore();
    setStdOpen(true);
  };

  const saveStandard = async () => {
    if (!canAdmin || disabled || busy || busyRef.current) return;
    const effectiveFrom = stdDraft.effectiveFrom.trim();
    if (!isCalendarDay(effectiveFrom)) {
      setError(uiText('生效日期格式无效，请填写有效的公历日期（YYYY-MM-DD）'));
      return;
    }
    const liveState = wRef.current.state;
    const liveCanReadSup = sessionRef.current.hasPermission('suppliers:read');
    const liveCanReadCust = sessionRef.current.hasPermission('relations:read');
    const liveHidden = collectHiddenTextTokens(liveState, { canReadCustomers: liveCanReadCust, canReadSuppliers: liveCanReadSup }, hiddenSideContactData(liveState, liveCanReadCust, liveCanReadSup).hiddenTerms);
    const effectiveSupplierId = liveCanReadSup ? stdDraft.supplierId.trim() : '';
    if (stdDraft.id) {
      const liveExisting = liveState?.platform.fabricCostStandards?.find(s => s.id === stdDraft.id);
      if (liveExisting && isStandardEditBlocked(liveExisting, liveCanReadSup, liveHidden)) {
        setError(uiText(!liveCanReadSup ? '需要供应商查看权限才能编辑含供应商的核价标准' : '当前账号无权查看该标准包含的保密信息，暂不可编辑'));
        return;
      }
    }
    if (effectiveSupplierId && (!stdDraft.id || effectiveSupplierId !== editingOriginalSupplierIdRef.current) && liveState) {
      const sup = liveState.market.suppliers.find(s => s.id === effectiveSupplierId);
      if (!sup) {
        setError(uiText('所选供应商不可用'));
        return;
      }
      const unavail = productionSupplierUnavailableReason(sup, supplierBusinessDay(businessNow()));
      if (unavail) {
        setError(uiText(unavail));
        return;
      }
      const arch = supplierRelationArchivedReason(liveState, effectiveSupplierId, false);
      if (arch) {
        setError(uiText(arch));
        return;
      }
      const held = relationHoldReason(liveState, { supplierId: effectiveSupplierId }, false);
      if (held) {
        setError(uiText(held));
        return;
      }
    }
    const wasDirty = stdDirty;
    const token = Symbol('fabric-standard-save');
    const bound = workspaceKey;
    busyRef.current = token;
    setBusy(true);
    setError('');
    stdUnsaved.release();
    try {
      const payload = draftToStandardPayload({ ...stdDraft, effectiveFrom, supplierId: effectiveSupplierId });
      const rev = validRevision(stdRevisionRef.current ?? readLiveRevision());
      const command = { type: 'platform.fabricCost.standard.save' as const, payload };
      await (rev !== undefined ? w.run(command, { expectedRevision: rev }) : w.run(command));
      if (!aliveRef.current || activeWorkspaceRef.current !== bound) return;
      stdRevisionRef.current = undefined;
      toast(uiText(stdDraft.id ? '核价标准已更新' : '新版本核价标准已保存'));
      if (!wasDirty) stdUnsaved.restore();
      setStdOpen(false);
    } catch (e) {
      if (aliveRef.current && activeWorkspaceRef.current === bound) {
        if (isRevisionConflictError(e)) {
          const refreshed = readLiveRevision();
          if (refreshed !== undefined) stdRevisionRef.current = refreshed;
        }
        stdUnsaved.restore();
        setError(e instanceof Error ? e.message : uiText('核价标准保存失败'));
      }
    } finally {
      if (busyRef.current === token) {
        busyRef.current = null;
        if (aliveRef.current && activeWorkspaceRef.current === bound) setBusy(false);
      }
    }
  };

  const toggleStandardStatus = async (std: FabricCostStandard, expectedRevision?: number) => {
    if (!canAdmin || disabled || busy || busyRef.current) return;
    const token = Symbol('fabric-standard-status');
    const bound = workspaceKey;
    busyRef.current = token;
    setBusy(true);
    setError('');
    try {
      const rev = validRevision(expectedRevision ?? readLiveRevision());
      const command = { type: 'platform.fabricCost.standard.status' as const, payload: { id: std.id, active: !std.active } };
      await (rev !== undefined ? w.run(command, { expectedRevision: rev }) : w.run(command));
      if (!aliveRef.current || activeWorkspaceRef.current !== bound) return;
      toast(uiText(std.active ? '核价标准已停用' : '核价标准已启用'));
    } catch (e) {
      if (aliveRef.current && activeWorkspaceRef.current === bound) {
        setError(e instanceof Error ? e.message : uiText('状态切换失败'));
      }
    } finally {
      if (busyRef.current === token) {
        busyRef.current = null;
        if (aliveRef.current && activeWorkspaceRef.current === bound) setBusy(false);
      }
    }
  };

  const matCols: Column<FabricCostMaterial>[] = [
    { key: 'name', header: uiText('原料名称'), width: 'minmax(120px, 1.2fr)', preserveCell: true, render: m => maskStdText(m.name) },
    { key: 'spec', header: uiText('规格'), width: 'minmax(90px, 1fr)', hideOnMobile: true, preserveCell: true, render: m => maskStdText(m.spec) || '—' },
    { key: 'key', header: uiText('纤维键'), width: 'minmax(96px, 0.9fr)', render: m => <Mono>{m.fiberKey}</Mono> },
    {
      key: 'special',
      header: uiText('用毛分类'),
      width: '100px',
      render: m => <Pill tone={m.isSpecialFiber ? 'accent' : 'neutral'}>{uiText(m.isSpecialFiber ? '特种纤维' : '常规纤维')}</Pill>,
    },
    { key: 'price', header: uiText('含税单价'), width: '128px', align: 'right', render: m => m.costCatalogRedacted ? <span className="mist-muted">{uiText('已隐藏')}</span> : <span className="mist-num">{fmt2(m.pricePerKg)} CNY/kg</span> },
    {
      key: 'by',
      header: uiText('更新'),
      width: 'minmax(124px, 1fr)',
      hideOnMobile: true,
      render: m => (
        <div className="mist-col" style={{ gap: 2 }}>
          <span>{m.updatedBy}</span>
          <span className="mist-cell-sub">{businessWhen(m.updatedAt)}</span>
        </div>
      ),
    },
    ...(canAdmin
      ? [
          {
            key: 'act',
            header: uiText('操作'),
            width: '124px',
            align: 'right' as const,
            render: (m: FabricCostMaterial) => {
              const matEditBlocked = materialContainsHidden(m);
              const matBlockTip = matEditBlocked
                ? uiText(m.costCatalogRedacted ? '原料参考单价已隐藏，暂不可编辑' : '当前账号无权查看该原料包含的保密信息，暂不可编辑')
                : undefined;
              return (
              <div className="mist-row" style={{ gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                <Button size="sm" variant="quiet" disabled={disabled || busy || matEditBlocked} title={matBlockTip} onClick={() => openEditMaterial(m)}>
                  {uiText('编辑')}
                </Button>
                <Button size="sm" variant="quiet" disabled={disabled || busy} onClick={() => { matDeleteRevisionRef.current = renderedRevision; setError(''); setMatDeleteTarget(m); }}>
                  {uiText('删除')}
                </Button>
              </div>
              );
            },
          },
        ]
      : []),
  ];

  const stdCols: Column<FabricCostStandard>[] = [
    { key: 'name', header: uiText('核价标准名称'), width: 'minmax(120px, 1.2fr)', preserveCell: true, render: s => (s.costCatalogRedacted || !canReadSuppliers) ? ui`标准 V${s.version}` : maskStdText(s.supplierName) },
    { key: 'ver', header: uiText('版本'), width: '56px', render: s => <Mono>V{s.version}</Mono> },
    { key: 'eff', header: uiText('生效日期'), width: '100px', render: s => s.effectiveFrom },
    { key: 'active', header: uiText('状态'), width: '76px', render: s => <Pill tone={s.active ? 'ok' : 'neutral'}>{uiText(s.active ? '已启用' : '已停用')}</Pill> },
    {
      key: 'rules',
      header: uiText('规则规模'),
      width: 'minmax(140px, 1.15fr)',
      hideOnMobile: true,
      render: s => s.costCatalogRedacted ? ui`${s.finishAddons.length} 后整理 · ${uiText('费率已隐藏')}` : ui`${s.orderTiers.length} 阶梯 · ${s.baseFeeMatrix.yarnCountTiers.length} 纱支 · ${s.finishAddons.length} 后整理`,
    },
    {
      key: 'by',
      header: uiText('更新'),
      width: 'minmax(128px, 1fr)',
      hideOnMobile: true,
      render: s => (
        <div className="mist-col" style={{ gap: 2 }}>
          <span>{s.updatedBy}</span>
          <span className="mist-cell-sub">{businessWhen(s.updatedAt)}</span>
        </div>
      ),
    },
    ...(canAdmin
      ? [
          {
            key: 'act',
            header: uiText('操作'),
            width: '224px',
            align: 'right' as const,
            render: (s: FabricCostStandard) => {
              const editBlocked = isStandardEditBlocked(s);
              const blockTip = editBlocked
                ? uiText(!canReadSuppliers ? '需要供应商查看权限才能编辑或复制含供应商的核价标准' : '当前账号无权查看该标准包含的保密信息，暂不可编辑')
                : undefined;
              return (
              <div className="mist-row" style={{ gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                <Button size="sm" variant="quiet" disabled={disabled || busy || editBlocked} title={blockTip} onClick={() => openEditStandard(s, false)}>
                  {uiText('编辑')}
                </Button>
                <Button size="sm" variant="quiet" icon={CopyPlus} disabled={disabled || busy || editBlocked} title={blockTip} onClick={() => openEditStandard(s, true)}>
                  {uiText('复制新版')}
                </Button>
                <Button size="sm" variant="quiet" icon={Power} disabled={disabled || busy} onClick={() => void toggleStandardStatus(s, renderedRevision)}>
                  {uiText(s.active ? '停用' : '启用')}
                </Button>
              </div>
              );
            },
          },
        ]
      : []),
  ];

  return (
    <div className="mist-col" data-fabric-cost-standards>
      {!canAdmin && (
        <Banner variant="status" tone="warn" title={uiText('只读')}>
          {uiText('仅拥有定价管理权限的账号可维护本公司私密原料参考单价与面料核价标准。')}
        </Banner>
      )}
      {error && !matOpen && !stdOpen && !matDeleteTarget && <FailureNotice title={uiText('保存失败')} detail={error} />}

      <Card>
        <CardHeader
          title={uiText('常用原料参考单价表')}
          tools={
            canAdmin ? (
              <div className="mist-row" style={{ gap: 8 }}>
                <Button size="sm" icon={Upload} disabled={disabled || busy} data-ai-guide="pricing.fabric.import-materials" data-ai-guide-label={uiText('批量导入原料参考价')} onClick={openMatImport}>
                  {uiText('批量导入原料参考价')}
                </Button>
                <Button size="sm" icon={Plus} disabled={disabled || busy} onClick={openNewMaterial}>
                  {uiText('新增原料单价')}
                </Button>
              </div>
            ) : undefined
          }
        />
        <DataTable
          ariaLabel={uiText('常用原料参考单价表')}
          rows={materials}
          rowKey={m => m.id}
          columns={matCols}
          empty={<EmptyState title={uiText('尚未维护原料参考单价')} compact />}
        />
      </Card>

      <Card>
        <CardHeader
          title={uiText('供应商面料核价标准表')}
          tools={
            canAdmin ? (
              <Button size="sm" variant="primary" icon={Plus} disabled={disabled || busy} data-ai-guide="pricing.fabric.new-standard" data-ai-guide-label={uiText('新建核价标准')} onClick={openNewStandard}>
                {uiText('新建核价标准')}
              </Button>
            ) : undefined
          }
        />
        <DataTable
          ariaLabel={uiText('供应商面料核价标准表')}
          rows={standards}
          rowKey={s => s.id}
          columns={stdCols}
          empty={<EmptyState title={uiText('尚未配置供应商面料核价标准')} compact />}
        />
      </Card>

      <Dialog
        open={matOpen}
        title={uiText(matDraft.id ? '编辑原料参考单价' : '新增原料参考单价')}
        onClose={requestCloseMat}
        width={560}
        footer={
          <>
            <Button disabled={busy} onClick={requestCloseMat}>
              {uiText('取消')}
            </Button>
            <Button variant="primary" loading={busy} disabled={!canAdmin || disabled || busy} onClick={() => void saveMaterial()}>
              {uiText('保存原料单价')}
            </Button>
          </>
        }
      >
        <div className="mist-col">
          {error && <FailureNotice title={uiText('未能保存')} detail={error} />}
          <fieldset className="mist-form-lock" disabled={matDialogLocked}>
          <FormGrid>
            <Field label={uiText('原料名称')} required>
              <TextInput
                aria-label={uiText('原料名称')}
                disabled={matDialogLocked}
                value={matDraft.name}
                onChange={e => setMatDraft(d => ({ ...d, name: e.target.value }))}
              />
            </Field>
            <Field label={uiText('纤维归类键')} required>
              <TextInput
                aria-label={uiText('纤维归类键')}
                disabled={matDialogLocked}
                value={matDraft.fiberKey}
                placeholder={uiText('如 wool / polyester')}
                onChange={e => setMatDraft(d => ({ ...d, fiberKey: e.target.value }))}
              />
            </Field>
            <Field label={uiText('规格 / 支数 / 等级')}>
              <TextInput
                aria-label={uiText('规格 / 支数 / 等级')}
                disabled={matDialogLocked}
                value={matDraft.spec}
                onChange={e => setMatDraft(d => ({ ...d, spec: e.target.value }))}
              />
            </Field>
            <Field label={uiText('含税单价（CNY/kg）')} required>
              <TextInput
                aria-label={uiText('含税单价（CNY/kg）')}
                disabled={matDialogLocked}
                type="number"
                min="0.01"
                step="0.01"
                value={matDraft.pricePerKg}
                onChange={e => setMatDraft(d => ({ ...d, pricePerKg: e.target.value }))}
              />
            </Field>
            <Field label={uiText('用毛分类')} group full>
              <Checkbox
                disabled={matDialogLocked}
                checked={matDraft.isSpecialFiber}
                label={uiText('按特种纤维用毛率核算')}
                onChange={checked => setMatDraft(d => ({ ...d, isSpecialFiber: checked }))}
              />
            </Field>
            <Field label={uiText('备注')} full>
              <TextArea
                aria-label={uiText('原料备注')}
                disabled={matDialogLocked}
                value={matDraft.note}
                onChange={e => setMatDraft(d => ({ ...d, note: e.target.value }))}
              />
            </Field>
          </FormGrid>
          </fieldset>
        </div>
      </Dialog>

      <Dialog
        open={matImportOpen}
        title={uiText('批量导入原料参考价')}
        onClose={closeMatImport}
        width={840}
        footer={
          matImportResults ? (
            <>
              <Button variant="quiet" icon={RotateCcw} onClick={resetMatImport}>
                {uiText('继续导入')}
              </Button>
              <span className="mist-spacer" />
              <Button variant="primary" onClick={closeMatImport}>
                {uiText('完成')}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="quiet"
                icon={Download}
                disabled={matImporting}
                onClick={() =>
                  void downloadFabricMaterialTemplate().catch(err =>
                    toast(err instanceof Error ? err.message : uiText('模板下载失败'), 'bad'),
                  )
                }
              >
                {uiText('下载标准模板')}
              </Button>
              <span className="mist-spacer" />
              <Button disabled={matImporting} onClick={closeMatImport}>
                {uiText('取消')}
              </Button>
              <Button
                variant="primary"
                icon={Upload}
                loading={matImporting}
                disabled={!canAdmin || disabled || matImporting || !matImportParsed?.validRows.length}
                onClick={() => void runMatImport()}
              >
                {matImportParsed && matImportParsed.validRows.length > 0
                  ? matImportParsed.validRows.length === 1
                    ? uiText('导入 1 条原料参考价')
                    : ui`导入 ${matImportParsed.validRows.length} 条原料参考价`
                  : uiText('开始导入')}
              </Button>
            </>
          )
        }
      >
        <div className="mist-col" style={{ gap: 12 }}>
          {matImportReadError && <Banner tone="bad" title={uiText('表格无法解析')}><span>{matImportReadError}</span></Banner>}

          {matImportWorkbook && matImportWorkbook.sheetNames.length >= 2 && !matImportParsed && !matImportResults && (
            <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }} data-material-import-sheet-picker>
              <Mono>{matImportFileName}</Mono>
              <span className="mist-cell-sub">{uiText('工作表')}</span>
              <div style={{ minWidth: 156 }}>
                <Select
                  aria-label={uiText('切换工作表')}
                  value={matImportActiveSheet}
                  disabled={matImportLocked}
                  options={matImportWorkbook.sheetNames.map(name => ({ value: name, label: name, preserveLabel: true }))}
                  onChange={e => handleMatImportSheetChange(e.target.value)}
                />
              </div>
              <span className="mist-spacer" />
              <Button size="sm" variant="quiet" icon={RotateCcw} disabled={matImportLocked} onClick={resetMatImport}>
                {uiText('重新选择文件')}
              </Button>
            </div>
          )}

          {!matImportResults && !matImportParsed && (
            <UploadZone
              key={matImportPickerKey}
              disabled={matImportLocked}
              title={uiText('选择或拖入 .xlsx / .xls / .csv 原料参考价表')}
              accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              multiple={false}
              onFiles={files => { if (!matImportLocked) void handleMatImportFiles(files); }}
            />
          )}

          {matImportProgress && (
            <div className="mist-col" style={{ gap: 6 }} data-material-import-progress>
              <div className="mist-row" style={{ gap: 8 }}>
                <span>{ui`正在写入 ${matImportProgress.current} / ${matImportProgress.total}`}</span>
                <span className="mist-muted">{matImportProgress.label}</span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={matImportProgress.current}
                aria-valuemin={0}
                aria-valuemax={matImportProgress.total}
                style={{
                  width: '100%',
                  height: 6,
                  background: 'var(--mist-sunken)',
                  borderRadius: 'var(--mist-r-pill)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${Math.round((matImportProgress.current / Math.max(1, matImportProgress.total)) * 100)}%`,
                    height: '100%',
                    background: 'var(--mist-accent)',
                    transition: 'width 160ms ease',
                  }}
                />
              </div>
            </div>
          )}

          {matImportParsed && !matImportResults && (
            <>
              <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <Mono>{matImportFileName}</Mono>
                {matImportActiveSheet &&
                  matImportWorkbook &&
                  (matImportWorkbook.sheetNames.length >= 2 || !matImportFileName.trim().toLowerCase().endsWith('.csv')) && (
                    <Pill tone="neutral" data-material-import-sheet>{ui`工作表：${matImportActiveSheet}`}</Pill>
                  )}
                {matImportWorkbook && matImportWorkbook.sheetNames.length >= 2 && (
                  <div style={{ minWidth: 148 }} data-material-import-sheet-picker>
                    <Select
                      aria-label={uiText('切换工作表')}
                      value={matImportActiveSheet}
                      disabled={matImportLocked}
                      options={matImportWorkbook.sheetNames.map(name => ({ value: name, label: name, preserveLabel: true }))}
                      onChange={e => handleMatImportSheetChange(e.target.value)}
                    />
                  </div>
                )}
                <Pill tone="ok">{ui`可导入 ${matImportParsed.validRows.length} 条`}</Pill>
                {matImportParsed.invalidRows.length > 0 && (
                  <Pill tone="bad">{ui`待修正 ${matImportParsed.invalidRows.length} 条`}</Pill>
                )}
                {matImportParsed.skippedSummaryRows > 0 && (
                  <Pill tone="neutral">{ui`已自动跳过 ${matImportParsed.skippedSummaryRows} 行合计/小计行`}</Pill>
                )}
                <span className="mist-spacer" />
                <Button size="sm" variant="quiet" icon={RotateCcw} disabled={matImportLocked} onClick={resetMatImport}>
                  {uiText('重新选择文件')}
                </Button>
              </div>
              {matImportParsed.invalidRows.length > 0 && matImportParsed.validRows.length > 0 && (
                <Banner variant="notice" tone="warn" title={uiText('部分行含校验错误')}>
                  {matImportParsed.invalidRows.length === 1
                    ? uiText('导入时将自动跳过 1 条待修正记录。')
                    : ui`导入时将自动跳过 ${matImportParsed.invalidRows.length} 条待修正记录。`}
                </Banner>
              )}
              <div data-material-import-preview style={{ maxHeight: 340, overflow: 'auto' }}>
                <style>
                  {'[data-material-import-preview] .mist-tr { align-items: start; } [data-material-import-preview] .mist-tr > [role="cell"] { align-self: start; vertical-align: top; }'}
                </style>
                <DataTable<ParsedFabricMaterialRow>
                  ariaLabel={uiText('待导入原料参考价预览')}
                  density="compact"
                  minWidth={740}
                  rows={matImportParsed.rows}
                  rowKey={r => String(r.rowNumber)}
                  empty={<EmptyState compact title={uiText('没有待导入记录')} />}
                  columns={[
                    { key: 'row', header: uiText('行号'), width: '52px', render: r => <Mono>{r.rowNumber}</Mono> },
                    { key: 'name', header: uiText('原料名称'), width: 'minmax(108px, 1.1fr)', preserveCell: true, render: r => r.name || '—' },
                    { key: 'spec', header: uiText('规格'), width: '88px', hideOnMobile: true, preserveCell: true, render: r => r.spec || '—' },
                    { key: 'key', header: uiText('纤维键'), width: '96px', render: r => <Mono>{r.fiberKey || '—'}</Mono> },
                    {
                      key: 'special',
                      header: uiText('用毛分类'),
                      width: '92px',
                      render: r => (
                        <Pill tone={r.isSpecialFiber ? 'accent' : 'neutral'}>
                          {uiText(r.isSpecialFiber ? '特种纤维' : '常规纤维')}
                        </Pill>
                      ),
                    },
                    {
                      key: 'price',
                      header: uiText('含税单价'),
                      width: '112px',
                      align: 'right',
                      render: r => (
                        <span className="mist-num">
                          {r.pricePerKg !== null ? `${fmt2(r.pricePerKg)} CNY/kg` : '—'}
                        </span>
                      ),
                    },
                    {
                      key: 'action',
                      header: uiText('操作'),
                      width: '68px',
                      render: r => (
                        <Pill tone={r.action === 'update' ? 'warn' : 'neutral'}>
                          {uiText(r.action === 'update' ? '更新' : '新增')}
                        </Pill>
                      ),
                    },
                    {
                      key: 'status',
                      header: uiText('校验结果'),
                      width: 'minmax(170px, 1.8fr)',
                      render: r =>
                        r.valid ? (
                          <Pill tone="ok">{uiText('可导入')}</Pill>
                        ) : (
                          <div className="mist-col" style={{ gap: 4 }}>
                            <Pill tone="bad">{uiText('待修正')}</Pill>
                            {r.errors.map((err, idx) => (
                              <span
                                key={`me-${idx}`}
                                className="mist-cell-sub mist-tone-bad"
                                style={{ color: 'var(--mist-bad-ink)' }}
                              >
                                {err}
                              </span>
                            ))}
                          </div>
                        ),
                    },
                  ]}
                />
              </div>
            </>
          )}

          {matImportResults && (
            <>
              <Banner
                variant="status"
                tone={
                  matImportResults.every(r => r.status === 'success')
                    ? 'ok'
                    : matImportResults.some(r => r.status === 'success')
                      ? 'warn'
                      : 'bad'
                }
                title={ui`导入完成：成功 ${matImportResults.filter(r => r.status === 'success').length} 条，失败 ${matImportResults.filter(r => r.status !== 'success').length} 条`}
              />
              <div style={{ maxHeight: 340, overflow: 'auto' }}>
                <DataTable
                  ariaLabel={uiText('原料参考价导入结果')}
                  density="compact"
                  rows={matImportResults}
                  rowKey={r => String(r.rowNumber)}
                  empty={<EmptyState compact title={uiText('无导入结果')} />}
                  columns={[
                    { key: 'row', header: uiText('行号'), width: '56px', render: r => <Mono>{r.rowNumber}</Mono> },
                    { key: 'name', header: uiText('原料名称'), preserveCell: true, render: r => r.name },
                    { key: 'key', header: uiText('纤维键'), render: r => <Mono>{r.fiberKey}</Mono> },
                    {
                      key: 'price',
                      header: uiText('含税单价'),
                      align: 'right',
                      render: r => <span className="mist-num">{r.pricePerKg !== null ? `${fmt2(r.pricePerKg)} CNY/kg` : '—'}</span>,
                    },
                    {
                      key: 'status',
                      header: uiText('结果'),
                      render: r => (
                        <div className="mist-col" style={{ gap: 2 }}>
                          <Pill tone={r.status === 'success' ? 'ok' : r.status === 'skipped' ? 'warn' : 'bad'}>
                            {uiText(r.status === 'success' ? (r.action === 'update' ? '已更新' : '已新增') : r.status === 'skipped' ? '已暂停' : '失败')}
                          </Pill>
                          {r.error && (
                            <span className="mist-cell-sub mist-tone-bad" style={{ color: 'var(--mist-bad-ink)' }}>
                              {r.error}
                            </span>
                          )}
                        </div>
                      ),
                    },
                  ]}
                />
              </div>
            </>
          )}
        </div>
      </Dialog>

      <Dialog
        open={stdOpen}
        title={uiText(stdDraft.id ? '编辑面料核价标准' : '新建面料核价标准')}
        onClose={requestCloseStd}
        width={920}
        footer={
          <>
            <Button disabled={busy} onClick={requestCloseStd}>
              {uiText('取消')}
            </Button>
            <Button variant="primary" loading={busy} disabled={!canAdmin || disabled || busy} onClick={() => void saveStandard()}>
              {uiText('保存核价标准')}
            </Button>
          </>
        }
      >
        <div className="mist-col" style={{ gap: 16 }}>
          {error && <FailureNotice title={uiText('未能保存')} detail={error} />}
          <fieldset className="mist-form-lock" disabled={matDialogLocked}>
          <div className="mist-col" style={{ gap: 16 }}>
          <FormGrid>
            <Field label={uiText('标准名称 / 工厂名')} required>
              <TextInput
                aria-label={uiText('标准名称 / 工厂名')}
                disabled={busy}
                value={stdDraft.supplierName}
                onChange={e => setStdDraft(d => ({ ...d, supplierName: e.target.value }))}
              />
            </Field>
            {canReadSuppliers && (
              <Field label={uiText('关联供应商')}>
                <Select
                  aria-label={uiText('关联供应商')}
                  disabled={busy}
                  value={stdDraft.supplierId}
                  options={[
                    { value: '', label: '不关联' },
                    ...suppliers
                      .filter(s => {
                        if (s.id === editingOriginalSupplierIdRef.current) return true;
                        const day = supplierBusinessDay(businessNow());
                        if (productionSupplierUnavailableReason({ ...s, status: s.status ?? 'active' }, day)) return false;
                        if (w.state && supplierRelationArchivedReason(w.state, s.id, false)) return false;
                        if (w.state && relationHoldReason(w.state, { supplierId: s.id }, false)) return false;
                        return true;
                      })
                      .map(s => {
                        const day = supplierBusinessDay(businessNow());
                        const blocker =
                          productionSupplierUnavailableReason({ ...s, status: s.status ?? 'active' }, day)
                          || (w.state ? supplierRelationArchivedReason(w.state, s.id, false) : '')
                          || (w.state ? relationHoldReason(w.state, { supplierId: s.id }, false) : '');
                        return {
                          value: s.id,
                          label: blocker ? ui`${s.name} · 原供应商（${uiText(blocker)}）` : s.name,
                          preserveLabel: true,
                        };
                      }),
                  ]}
                  onChange={e => setStdDraft(d => ({ ...d, supplierId: e.target.value }))}
                />
              </Field>
            )}
            <Field label={uiText('生效日期')} required>
              <TextInput
                aria-label={uiText('生效日期')}
                disabled={busy}
                type="date"
                value={stdDraft.effectiveFrom}
                onChange={e => setStdDraft(d => ({ ...d, effectiveFrom: e.target.value }))}
              />
            </Field>
            <Field label={uiText('边字加价（CNY/米）')}>
              <TextInput
                aria-label={uiText('边字加价（CNY/米）')}
                disabled={busy}
                type="number"
                step="0.01"
                value={stdDraft.selvedgeTextFee}
                onChange={e => setStdDraft(d => ({ ...d, selvedgeTextFee: e.target.value }))}
              />
            </Field>
            <Field label={uiText('主纤维占比分档阈值（%）')} required>
              <TextInput
                aria-label={uiText('主纤维占比分档阈值（%）')}
                disabled={busy}
                type="number"
                step="0.1"
                value={stdDraft.primaryFiberThreshold}
                onChange={e => setStdDraft(d => ({ ...d, primaryFiberThreshold: e.target.value }))}
              />
            </Field>
            <Field label={uiText('主纤维归类键（逗号分隔）')} required>
              <TextInput
                aria-label={uiText('主纤维归类键（逗号分隔）')}
                disabled={busy}
                value={stdDraft.primaryFiberKeys}
                placeholder={uiText('如 wool, cashmere')}
                onChange={e => setStdDraft(d => ({ ...d, primaryFiberKeys: e.target.value }))}
              />
            </Field>
          </FormGrid>

          <div className="mist-col" style={{ gap: 8 }}>
            <div className="mist-row">
              <span>{uiText('颜色数 × 起订米数阶梯')}</span>
              <span className="mist-spacer" />
              <Button
                size="sm"
                icon={Plus}
                disabled={busy}
                onClick={() =>
                  setStdDraft(d => ({
                    ...d,
                    orderTiers: [
                      ...d.orderTiers,
                      {
                        id: nextRowId('tier'),
                        label: '',
                        minColors: '',
                        maxColors: '',
                        minMeters: '0',
                        maxMeters: '',
                        maxMetersExclusive: false,
                        processingAdjustment: '0',
                        normalYieldFactor: '1.15',
                        specialDefaultYieldFactor: '',
                        specialYieldMap: '',
                      },
                    ],
                  }))
                }
              >
                {uiText('新增阶梯')}
              </Button>
            </div>
            {stdDraft.orderTiers.map((t, idx) => (
              <FormGrid key={t.id}>
                <Field label={uiText('阶梯名称')} required>
                  <TextInput
                    aria-label={ui`阶梯 ${idx + 1} 名称`}
                    disabled={busy}
                    value={t.label}
                    onChange={e =>
                      setStdDraft(d => ({
                        ...d,
                        orderTiers: d.orderTiers.map((row, i) => (i === idx ? { ...row, label: e.target.value } : row)),
                      }))
                    }
                  />
                </Field>
                <Field label={uiText('最少颜色 / 最多颜色')} group>
                  <div className="mist-row" style={{ gap: 6 }}>
                    <TextInput
                      aria-label={ui`阶梯 ${idx + 1} 最少颜色`}
                      disabled={busy}
                      type="number"
                      placeholder={uiText('最少')}
                      value={t.minColors}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          orderTiers: d.orderTiers.map((row, i) => (i === idx ? { ...row, minColors: e.target.value } : row)),
                        }))
                      }
                    />
                    <TextInput
                      aria-label={ui`阶梯 ${idx + 1} 最多颜色`}
                      disabled={busy}
                      type="number"
                      placeholder={uiText('最多')}
                      value={t.maxColors}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          orderTiers: d.orderTiers.map((row, i) => (i === idx ? { ...row, maxColors: e.target.value } : row)),
                        }))
                      }
                    />
                  </div>
                </Field>
                <Field label={uiText('最小米数 / 最大米数')} group>
                  <div className="mist-row" style={{ gap: 6 }}>
                    <TextInput
                      aria-label={ui`阶梯 ${idx + 1} 最小米数`}
                      disabled={busy}
                      type="number"
                      value={t.minMeters}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          orderTiers: d.orderTiers.map((row, i) => (i === idx ? { ...row, minMeters: e.target.value } : row)),
                        }))
                      }
                    />
                    <TextInput
                      aria-label={ui`阶梯 ${idx + 1} 最大米数`}
                      disabled={busy}
                      type="number"
                      placeholder={uiText('无上限留空')}
                      value={t.maxMeters}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          orderTiers: d.orderTiers.map((row, i) =>
                            i === idx
                              ? { ...row, maxMeters: e.target.value, ...(e.target.value.trim() ? {} : { maxMetersExclusive: false }) }
                              : row,
                          ),
                        }))
                      }
                    />
                    <Checkbox
                      checked={Boolean(t.maxMeters.trim() && t.maxMetersExclusive)}
                      disabled={busy || !t.maxMeters.trim()}
                      label={uiText('不含上限')}
                      onChange={checked =>
                        setStdDraft(d => ({
                          ...d,
                          orderTiers: d.orderTiers.map((row, i) => (i === idx ? { ...row, maxMetersExclusive: checked } : row)),
                        }))
                      }
                    />
                  </div>
                </Field>
                <Field label={uiText('工费调整 / 常规用毛率')} group>
                  <div className="mist-row" style={{ gap: 6 }}>
                    <TextInput
                      aria-label={ui`阶梯 ${idx + 1} 工费调整`}
                      disabled={busy}
                      type="number"
                      step="0.01"
                      value={t.processingAdjustment}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          orderTiers: d.orderTiers.map((row, i) => (i === idx ? { ...row, processingAdjustment: e.target.value } : row)),
                        }))
                      }
                    />
                    <TextInput
                      aria-label={ui`阶梯 ${idx + 1} 常规用毛率`}
                      disabled={busy}
                      type="number"
                      step="0.01"
                      value={t.normalYieldFactor}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          orderTiers: d.orderTiers.map((row, i) => (i === idx ? { ...row, normalYieldFactor: e.target.value } : row)),
                        }))
                      }
                    />
                  </div>
                </Field>
                <Field label={uiText('特种纤维用毛率（键:值）')} full>
                  <div className="mist-row" style={{ gap: 6 }}>
                    <TextInput
                      aria-label={ui`阶梯 ${idx + 1} 特种纤维用毛率`}
                      disabled={busy}
                      placeholder={uiText('如 fiber_s:1.25')}
                      value={t.specialYieldMap}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          orderTiers: d.orderTiers.map((row, i) => (i === idx ? { ...row, specialYieldMap: e.target.value } : row)),
                        }))
                      }
                    />
                    {stdDraft.orderTiers.length > 1 && (
                      <Button
                        size="sm"
                        variant="quiet"
                        disabled={busy}
                        onClick={() => setStdDraft(d => ({ ...d, orderTiers: d.orderTiers.filter(row => row.id !== t.id) }))}
                      >
                        {uiText('移除')}
                      </Button>
                    )}
                  </div>
                </Field>
              </FormGrid>
            ))}
          </div>

          <div className="mist-col" style={{ gap: 8 }}>
            <div className="mist-row">
              <span>{uiText('纱支基础工费矩阵')}</span>
              <span className="mist-spacer" />
              <Button
                size="sm"
                icon={Plus}
                disabled={busy}
                onClick={() =>
                  setStdDraft(d => ({
                    ...d,
                    yarnCountTiers: [...d.yarnCountTiers, { rowKey: nextRowId('yarn'), yarnCount: '', highTierFee: '', blendTierFee: '' }],
                  }))
                }
              >
                {uiText('新增纱支档')}
              </Button>
            </div>
            {stdDraft.yarnCountTiers.map((y, idx) => (
              <div key={y.rowKey} className="mist-row" style={{ gap: 8, alignItems: 'flex-end' }}>
                <div style={{ flex: 1 }}>
                  <Field label={idx === 0 ? uiText('纱支') : undefined} required>
                    <TextInput
                      aria-label={ui`纱支档 ${idx + 1} 纱支`}
                      disabled={busy}
                      type="number"
                      step="0.1"
                      value={y.yarnCount}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          yarnCountTiers: d.yarnCountTiers.map((row, i) => (i === idx ? { ...row, yarnCount: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <div style={{ flex: 1 }}>
                  <Field label={idx === 0 ? uiText('高档工费') : undefined} required>
                    <TextInput
                      aria-label={ui`纱支档 ${idx + 1} 高档工费`}
                      disabled={busy}
                      type="number"
                      step="0.01"
                      value={y.highTierFee}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          yarnCountTiers: d.yarnCountTiers.map((row, i) => (i === idx ? { ...row, highTierFee: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <div style={{ flex: 1 }}>
                  <Field label={idx === 0 ? uiText('混纺档工费') : undefined} required>
                    <TextInput
                      aria-label={ui`纱支档 ${idx + 1} 混纺档工费`}
                      disabled={busy}
                      type="number"
                      step="0.01"
                      value={y.blendTierFee}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          yarnCountTiers: d.yarnCountTiers.map((row, i) => (i === idx ? { ...row, blendTierFee: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                {stdDraft.yarnCountTiers.length > 1 && (
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={busy}
                    onClick={() => setStdDraft(d => ({ ...d, yarnCountTiers: d.yarnCountTiers.filter(row => row.rowKey !== y.rowKey) }))}
                  >
                    {uiText('移除')}
                  </Button>
                )}
              </div>
            ))}
          </div>

          <FormGrid>
            <Field label={uiText('基准最小米克重（g/m）')} required>
              <TextInput
                aria-label={uiText('基准最小米克重（g/m）')}
                disabled={busy}
                type="number"
                value={stdDraft.baseMinGsm}
                onChange={e => setStdDraft(d => ({ ...d, baseMinGsm: e.target.value }))}
              />
            </Field>
            <Field label={uiText('基准最大米克重（g/m）')} required>
              <TextInput
                aria-label={uiText('基准最大米克重（g/m）')}
                disabled={busy}
                type="number"
                value={stdDraft.baseMaxGsm}
                onChange={e => setStdDraft(d => ({ ...d, baseMaxGsm: e.target.value }))}
              />
            </Field>
            <Field label={uiText('轻克重步长（g/m）')}>
              <TextInput
                aria-label={uiText('轻克重步长（g/m）')}
                disabled={busy}
                type="number"
                value={stdDraft.lightStepGsm}
                onChange={e => setStdDraft(d => ({ ...d, lightStepGsm: e.target.value }))}
              />
            </Field>
            <Field label={uiText('轻克重每档减费（负数）')}>
              <TextInput
                aria-label={uiText('轻克重每档减费（负数）')}
                disabled={busy}
                type="number"
                step="0.01"
                value={stdDraft.lightDeltaPerStep}
                onChange={e => setStdDraft(d => ({ ...d, lightDeltaPerStep: e.target.value }))}
              />
            </Field>
            <Field label={uiText('轻克重最大减费上限')}>
              <TextInput
                aria-label={uiText('轻克重最大减费上限')}
                disabled={busy}
                type="number"
                step="0.01"
                value={stdDraft.lightMaxDiscount}
                onChange={e => setStdDraft(d => ({ ...d, lightMaxDiscount: e.target.value }))}
              />
            </Field>
            <Field label={uiText('超重人工复核阈值（g/m）')}>
              <TextInput
                aria-label={uiText('超重人工复核阈值（g/m）')}
                disabled={busy}
                type="number"
                value={stdDraft.manualReviewAboveGsm}
                onChange={e => setStdDraft(d => ({ ...d, manualReviewAboveGsm: e.target.value }))}
              />
            </Field>
          </FormGrid>

          <div className="mist-col" style={{ gap: 8 }}>
            <div className="mist-row">
              <span>{uiText('重克重加价阶梯')}</span>
              <span className="mist-spacer" />
              <Button
                size="sm"
                icon={Plus}
                disabled={busy}
                onClick={() => setStdDraft(d => ({ ...d, heavyTiers: [...d.heavyTiers, { rowKey: nextRowId('heavy'), minGsm: '', maxGsm: '', feeDelta: '' }] }))}
              >
                {uiText('新增重克重档')}
              </Button>
            </div>
            {stdDraft.heavyTiers.map((h, idx) => (
              <div key={h.rowKey} className="mist-row" style={{ gap: 8, alignItems: 'flex-end' }}>
                <div style={{ flex: 1 }}>
                  <Field label={idx === 0 ? uiText('下限 g/m') : undefined}>
                    <TextInput
                      aria-label={ui`重克重档 ${idx + 1} 下限 g/m`}
                      disabled={busy}
                      type="number"
                      value={h.minGsm}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          heavyTiers: d.heavyTiers.map((row, i) => (i === idx ? { ...row, minGsm: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <div style={{ flex: 1 }}>
                  <Field label={idx === 0 ? uiText('上限 g/m') : undefined}>
                    <TextInput
                      aria-label={ui`重克重档 ${idx + 1} 上限 g/m`}
                      disabled={busy}
                      type="number"
                      placeholder={uiText('无上限留空')}
                      value={h.maxGsm}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          heavyTiers: d.heavyTiers.map((row, i) => (i === idx ? { ...row, maxGsm: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <div style={{ flex: 1 }}>
                  <Field label={idx === 0 ? uiText('加价 CNY/米') : undefined}>
                    <TextInput
                      aria-label={ui`重克重档 ${idx + 1} 加价 CNY/米`}
                      disabled={busy}
                      type="number"
                      step="0.01"
                      value={h.feeDelta}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          heavyTiers: d.heavyTiers.map((row, i) => (i === idx ? { ...row, feeDelta: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <Button size="sm" variant="quiet" disabled={busy} onClick={() => setStdDraft(d => ({ ...d, heavyTiers: d.heavyTiers.filter(row => row.rowKey !== h.rowKey) }))}>
                  {uiText('移除')}
                </Button>
              </div>
            ))}
          </div>

          <div className="mist-col" style={{ gap: 8 }}>
            <div className="mist-row">
              <span>{uiText('特定系列加价')}</span>
              <span className="mist-spacer" />
              <Button
                size="sm"
                icon={Plus}
                disabled={busy}
                onClick={() =>
                  setStdDraft(d => ({
                    ...d,
                    seriesAddons: [...d.seriesAddons, { id: nextRowId('series'), name: '', feePerMeter: '' }],
                  }))
                }
              >
                {uiText('新增系列')}
              </Button>
            </div>
            {stdDraft.seriesAddons.map((s, idx) => (
              <div key={s.id} className="mist-row" style={{ gap: 8, alignItems: 'flex-end' }}>
                <div style={{ flex: 2 }}>
                  <Field label={idx === 0 ? uiText('系列名称') : undefined}>
                    <TextInput
                      aria-label={ui`系列 ${idx + 1} 名称`}
                      disabled={busy}
                      value={s.name}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          seriesAddons: d.seriesAddons.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <div style={{ flex: 1 }}>
                  <Field label={idx === 0 ? uiText('加价 CNY/米') : undefined}>
                    <TextInput
                      aria-label={ui`系列 ${idx + 1} 加价 CNY/米`}
                      disabled={busy}
                      type="number"
                      step="0.01"
                      value={s.feePerMeter}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          seriesAddons: d.seriesAddons.map((row, i) => (i === idx ? { ...row, feePerMeter: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <Button size="sm" variant="quiet" disabled={busy} onClick={() => setStdDraft(d => ({ ...d, seriesAddons: d.seriesAddons.filter(row => row.id !== s.id) }))}>
                  {uiText('移除')}
                </Button>
              </div>
            ))}
          </div>

          <div className="mist-col" style={{ gap: 8 }}>
            <div className="mist-row">
              <span>{uiText('特种纤维混纺加价')}</span>
              <span className="mist-spacer" />
              <Button
                size="sm"
                icon={Plus}
                disabled={busy}
                onClick={() =>
                  setStdDraft(d => ({
                    ...d,
                    specialBlendAddons: [
                      ...d.specialBlendAddons,
                      { id: nextRowId('blend'), name: '', primaryFiberKey: '', secondaryFiberKey: '', tiersText: '' },
                    ],
                  }))
                }
              >
                {uiText('新增混纺规则')}
              </Button>
            </div>
            {stdDraft.specialBlendAddons.map((b, idx) => (
              <div key={b.id} className="mist-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <div style={{ flex: '1 1 140px' }}>
                  <Field label={idx === 0 ? uiText('规则名称') : undefined}>
                    <TextInput
                      aria-label={ui`混纺规则 ${idx + 1} 规则名称`}
                      disabled={busy}
                      value={b.name}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          specialBlendAddons: d.specialBlendAddons.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <div style={{ flex: '1 1 100px' }}>
                  <Field label={idx === 0 ? uiText('主纤维键') : undefined}>
                    <TextInput
                      aria-label={ui`混纺规则 ${idx + 1} 主纤维键`}
                      disabled={busy}
                      value={b.primaryFiberKey}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          specialBlendAddons: d.specialBlendAddons.map((row, i) => (i === idx ? { ...row, primaryFiberKey: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <div style={{ flex: '1 1 100px' }}>
                  <Field label={idx === 0 ? uiText('次纤维键') : undefined}>
                    <TextInput
                      aria-label={ui`混纺规则 ${idx + 1} 次纤维键`}
                      disabled={busy}
                      value={b.secondaryFiberKey}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          specialBlendAddons: d.specialBlendAddons.map((row, i) => (i === idx ? { ...row, secondaryFiberKey: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <div style={{ flex: '2 1 180px' }}>
                  <Field label={idx === 0 ? uiText('比例档位（比例:加价）') : undefined}>
                    <TextInput
                      aria-label={ui`混纺规则 ${idx + 1} 比例档位`}
                      disabled={busy}
                      placeholder={uiText('如 10:5, 20:10')}
                      value={b.tiersText}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          specialBlendAddons: d.specialBlendAddons.map((row, i) => (i === idx ? { ...row, tiersText: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <Button size="sm" variant="quiet" disabled={busy} onClick={() => setStdDraft(d => ({ ...d, specialBlendAddons: d.specialBlendAddons.filter(row => row.id !== b.id) }))}>
                  {uiText('移除')}
                </Button>
              </div>
            ))}
          </div>

          <div className="mist-col" style={{ gap: 8 }}>
            <div className="mist-row">
              <span>{uiText('特殊品种 / 后整理附加费')}</span>
              <span className="mist-spacer" />
              <Button
                size="sm"
                icon={Plus}
                disabled={busy}
                onClick={() =>
                  setStdDraft(d => ({
                    ...d,
                    finishAddons: [
                      ...d.finishAddons,
                      { id: nextRowId('finish'), name: '', kind: 'fixed', value: '', requiresBackingMaterialPrice: false },
                    ],
                  }))
                }
              >
                {uiText('新增后整理')}
              </Button>
            </div>
            {stdDraft.finishAddons.map((f, idx) => (
              <div key={f.id} className="mist-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <div style={{ flex: '2 1 150px' }}>
                  <Field label={idx === 0 ? uiText('名称') : undefined}>
                    <TextInput
                      aria-label={ui`后整理 ${idx + 1} 名称`}
                      disabled={busy}
                      value={f.name}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          finishAddons: d.finishAddons.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                <div style={{ flex: '1 1 110px' }}>
                  <Field label={idx === 0 ? uiText('计费方式') : undefined}>
                    <Select
                      aria-label={ui`后整理 ${idx + 1} 计费方式`}
                      disabled={busy}
                      value={f.kind}
                      options={[
                        { value: 'fixed', label: '固定元/米' },
                        { value: 'percent', label: '百分比 %' },
                      ]}
                      onChange={e => {
                        const nextKind = e.target.value as 'fixed' | 'percent';
                        setStdDraft(d => ({
                          ...d,
                          finishAddons: d.finishAddons.map((row, i) =>
                            i === idx
                              ? {
                                  ...row,
                                  kind: nextKind,
                                  requiresBackingMaterialPrice: nextKind === 'percent' ? row.requiresBackingMaterialPrice : false,
                                }
                              : row,
                          ),
                        }));
                      }}
                    />
                  </Field>
                </div>
                <div style={{ flex: '1 1 100px' }}>
                  <Field label={idx === 0 ? uiText('数值') : undefined}>
                    <TextInput
                      aria-label={ui`后整理 ${idx + 1} 数值`}
                      disabled={busy}
                      type="number"
                      step="0.01"
                      value={f.value}
                      onChange={e =>
                        setStdDraft(d => ({
                          ...d,
                          finishAddons: d.finishAddons.map((row, i) => (i === idx ? { ...row, value: e.target.value } : row)),
                        }))
                      }
                    />
                  </Field>
                </div>
                {f.kind === 'percent' && (
                  <div style={{ display: 'flex', alignItems: 'center', minHeight: 36 }}>
                    <Checkbox
                      disabled={busy}
                      checked={!!f.requiresBackingMaterialPrice}
                      label={uiText('要求填写复合材料价')}
                      onChange={checked =>
                        setStdDraft(d => ({
                          ...d,
                          finishAddons: d.finishAddons.map((row, i) => (i === idx ? { ...row, requiresBackingMaterialPrice: checked } : row)),
                        }))
                      }
                    />
                  </div>
                )}
                <Button size="sm" variant="quiet" disabled={busy} onClick={() => setStdDraft(d => ({ ...d, finishAddons: d.finishAddons.filter(row => row.id !== f.id) }))}>
                  {uiText('移除')}
                </Button>
              </div>
            ))}
          </div>

          <Field label={uiText('标准备注')} full>
            <TextArea
              aria-label={uiText('标准备注')}
              disabled={matDialogLocked}
              value={stdDraft.note}
              onChange={e => setStdDraft(d => ({ ...d, note: e.target.value }))}
            />
          </Field>
          </div>
          </fieldset>
        </div>
      </Dialog>
      <Dialog
        open={!!matDeleteTarget}
        tone="bad"
        title={uiText('确认删除原料参考单价？')}
        description={matDeleteTarget ? ui`删除后“${maskStdText(matDeleteTarget.name)}”将不再出现在原料参考单价表中。` : undefined}
        onClose={() => { if (!busy) { matDeleteRevisionRef.current = undefined; setMatDeleteTarget(null); } }}
        footer={
          <>
            <Button disabled={busy} onClick={() => { matDeleteRevisionRef.current = undefined; setMatDeleteTarget(null); }}>
              {uiText('取消')}
            </Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={!canAdmin || disabled || busy || !matDeleteTarget}
              onClick={() => matDeleteTarget && void deleteMaterial(matDeleteTarget.id)}
            >
              {uiText('确认删除')}
            </Button>
          </>
        }
      >
        {error && <FailureNotice title={uiText('未能删除')} detail={error} />}
      </Dialog>
      {matUnsaved.dialog}
      {stdUnsaved.dialog}
      {matImportUnsaved.dialog}
    </div>
  );
}
