import React from 'react';
import { ArrowRight, Edit3, Plus } from 'lucide-react';
import { isEnglishCatalogueLoaded, uiText, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { Banner, Button, DataTable, Dialog, KeyValue, Mono } from '../../../../../components/mist';
import { isBomOrderTerminated, type PlatformBom, type PlatformBomLine, type PlatformCommand } from '../../../../../server/src/shared/mistPlatform';
import { View } from '../../../../../types';
import { CostPage } from './CostPage';
import { isOrderWritableInScope } from './PricingPage';
import { useRouteDraft } from './useRouteDraft';
import { downloadModuleCsv, ModuleEditorPage, ModuleWorkbench, type ModuleEditorSpec, type ModuleValues } from './ModuleWorkbench';
import { sanitizeExportFilename } from '../../runtime/exportRequests';
import { CURRENCIES, withCurrent } from '../../runtime/tradeOptions';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { PlatformErrorNotice, platformField, platformLabel, platformMoney, PlatformSourceOrder, platformStatus, platformStr, usePlatform } from './platformShared';

function costNumber(v: ModuleValues, key: string, label: string) {
  const value = String(v[key] ?? '').trim();
  if (!/^\d{1,9}(?:\.\d{1,4})?$/.test(value) || !Number.isFinite(Number(value))) throw Error(label + '须明确填写非负数字，整数最多九位、小数最多四位；零值请填写0');
  return Number(value);
}

export function parseBomLines(value: string): PlatformBomLine[] {
  return value.split('\n').filter(s => s.trim()).map((line, index) => {
    const [description, quantity, unit, wastagePercent, unitCost, ...extra] = line.split('|').map(s => s.trim());
    if (extra.length || !description || !unit || [quantity, wastagePercent, unitCost].some(v => !v)) throw new Error(`第${index + 1}行请按物料｜数量｜单位｜损耗%｜单价填写`);
    return {
      description,
      quantity: costNumber({ quantity }, 'quantity', `第${index + 1}行用量`),
      unit,
      wastagePercent: costNumber({ wastagePercent }, 'wastagePercent', `第${index + 1}行损耗`),
      unitCost: costNumber({ unitCost }, 'unitCost', `第${index + 1}行单价`),
    };
  });
}

function BomSourceAnchors({ row, maskText }: { row: PlatformBom; maskText: (raw?: string) => string }) {
  const { state, go, session } = usePlatform();
  const canOpenView = (v: View) => session.canAccessView ? session.canAccessView(v) : true;
  const canOpenOrders = canOpenView(View.Orders);
  const canOpenProducts = canOpenView(View.Products);
  const canOpenDevelopment = canOpenView(View.Development);
  const hasOrder = Boolean(row.orderId);
  const hasProduct = Boolean(row.productId);
  const hasVersion = Boolean(row.versionId);

  if (!hasOrder && !hasProduct && !hasVersion) {
    return <Banner tone="warn" title={uiText('来源已不可见')}>{uiText('保留原始参考记录，不猜配其他来源。')}</Banner>;
  }

  const links: React.ReactNode[] = [];
  const missing: React.ReactNode[] = [];

  if (hasOrder) {
    const order = state?.orders.find(o => o.id === row.orderId);
    const line = row.lineId ? state?.orderLines.find(l => l.id === row.lineId && l.orderId === row.orderId) : undefined;
    if (order) {
      links.push(
        row.lineId
          ? (canOpenOrders
            ? <Button key={'o:' + order.id} variant="quiet" data-ai-sensitive="false" onClick={() => go('orders/detail', order.id, { orderLineId: row.lineId })}>
                {order.code}{line ? ` · ${maskText(line.style || line.name)}` : ''}<ArrowRight size={14} />
              </Button>
            : <span key={'o:' + order.id} className="mist-muted">{order.code}{line ? ` · ${maskText(line.style || line.name)}` : ''}</span>)
          : <PlatformSourceOrder key={'o:' + order.id} id={row.orderId} />,
      );
    } else {
      missing.push(
        <Banner key="missing-order" tone="warn" title={uiText('来源订单已不可见')}>{uiText('保留原始参考记录，不猜配其他订单。')}</Banner>,
      );
    }
  }

  if (hasProduct) {
    const product = state?.market.products.find(p => p.id === row.productId);
    if (product) {
      links.push(
        canOpenProducts
          ? <Button key={'p:' + product.id} variant="quiet" data-ai-sensitive="false" onClick={() => go('products', product.id, { detail: 'full' })}>
              {uiText('产品')} {product.sku} · {maskText(product.name)}{product.status === 'archived' ? uiText('（已归档）') : ''}<ArrowRight size={14} />
            </Button>
          : <span key={'p:' + product.id} className="mist-muted">{uiText('产品')} {product.sku} · {maskText(product.name)}{product.status === 'archived' ? uiText('（已归档）') : ''}</span>,
      );
    } else {
      missing.push(
        <Banner key="missing-product" tone="warn" title={uiText('来源产品已不可见')}>{uiText('保留原始参考记录，不猜配其他产品。')}</Banner>,
      );
    }
  }

  if (hasVersion) {
    const version = state?.versions.find(v => v.id === row.versionId);
    const dev = version ? state?.devs.find(d => d.id === (row.devId || version.devId) && d.id === version.devId) : undefined;
    if (version && dev) {
      links.push(
        canOpenDevelopment
          ? <Button key={'v:' + version.id} variant="quiet" data-ai-sensitive="false" onClick={() => go('development/detail', dev.id, { versionId: version.id })}>
              {uiText('开发')} {dev.code} · {maskText(version.label)}<ArrowRight size={14} />
            </Button>
          : <span key={'v:' + version.id} className="mist-muted">{uiText('开发')} {dev.code} · {maskText(version.label)}</span>,
      );
    } else {
      missing.push(
        <Banner key="missing-version" tone="warn" title={uiText('来源开发版本已不可见')}>{uiText('保留原始参考记录，不猜配其他开发版本。')}</Banner>,
      );
    }
  }

  return <>
    {links.length > 0 && <div className="mist-row" style={{ flexWrap: 'wrap' }}>{links}</div>}
    {missing}
  </>;
}

const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

function ReferenceCostPage() {
  const w = usePlatform();
  const scopeKey = `${w.session.sessionKey || w.session.user?.id || ''}\0${w.workspace?.id ?? ''}`;
  const renderedRevision = validRevision(w.workspace?.revision);
  const [confirm, setConfirm] = useRouteDraft<{ id: string; state: 'Confirmed' | 'Archived'; expectedRevision: number | undefined; scope: string; epoch: number } | null>(null);
  const [editor, setEditor] = useRouteDraft<ModuleEditorSpec | null>(null);
  const [error, setError] = useRouteDraft('');
  const [busy, setBusy] = useRouteDraft(false);
  const mountedRef = React.useRef(true);
  const activeScopeRef = React.useRef(scopeKey);
  const prevScopeRef = React.useRef(scopeKey);
  const scopeEpochRef = React.useRef(0);
  const renderedRevisionRef = React.useRef<number | undefined>(renderedRevision);
  const ackRevisionRef = React.useRef<number | undefined>(undefined);
  const consumedRevisionRef = React.useRef<number | undefined>(undefined);
  const lock = React.useRef(false);
  const lockOwner = React.useRef<symbol | null>(null);
  const resetConfirmRef = React.useRef<() => void>(() => {});
  const wRef = React.useRef(w);
  wRef.current = w;

  React.useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  React.useLayoutEffect(() => {
    resetConfirmRef.current = () => {
      lock.current = false;
      lockOwner.current = null;
      setBusy(false);
      setError('');
      setConfirm(null);
      setEditor(null);
    };
  });
  React.useLayoutEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      activeScopeRef.current = scopeKey;
      scopeEpochRef.current += 1;
      ackRevisionRef.current = undefined;
      consumedRevisionRef.current = undefined;
      renderedRevisionRef.current = renderedRevision;
      resetConfirmRef.current();
      return;
    }
    renderedRevisionRef.current = renderedRevision;
    if (consumedRevisionRef.current !== undefined && renderedRevision !== undefined && renderedRevision > consumedRevisionRef.current) {
      consumedRevisionRef.current = undefined;
    }
  }, [scopeKey, renderedRevision]);

  const isLockCurrent = (boundScope: string, boundEpoch: number) =>
    mountedRef.current && activeScopeRef.current === boundScope && scopeEpochRef.current === boundEpoch;

  const resolveRevision = (liveInput: number | undefined): number | undefined => {
    const live = validRevision(liveInput);
    const consumed = consumedRevisionRef.current;
    const activeConsumed = consumed !== undefined && live !== undefined && live > consumed ? undefined : consumed;
    const ack = ackRevisionRef.current;
    const candidate = live !== undefined && ack !== undefined ? Math.max(live, ack) : (ack ?? live);
    if (activeConsumed !== undefined && candidate !== undefined && candidate <= activeConsumed) return undefined;
    return candidate;
  };

  const readLiveRevision = (): number | undefined => {
    const g = validRevision(wRef.current.getLiveRevision?.());
    const p = renderedRevisionRef.current;
    return g !== undefined && p !== undefined ? Math.max(g, p) : (g ?? p);
  };

  const captureRevision = () => ({
    scope: activeScopeRef.current,
    epoch: scopeEpochRef.current,
    expectedRevision: resolveRevision(readLiveRevision()),
  });

  const recordReceipt = (sentRevision: number | undefined, receipt: unknown, boundScope: string, boundEpoch: number) => {
    if (!isLockCurrent(boundScope, boundEpoch)) return;
    const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
    if (nextRev !== undefined) {
      const consumed = consumedRevisionRef.current;
      if (consumed !== undefined) {
        if (nextRev > consumed) {
          consumedRevisionRef.current = undefined;
        } else {
          return;
        }
      }
      const prevAck = ackRevisionRef.current;
      ackRevisionRef.current = prevAck !== undefined && prevAck > nextRev ? prevAck : nextRev;
    } else if (sentRevision !== undefined) {
      const nextConsumed = consumedRevisionRef.current !== undefined ? Math.max(consumedRevisionRef.current, sentRevision) : sentRevision;
      consumedRevisionRef.current = nextConsumed;
      if (ackRevisionRef.current !== undefined && ackRevisionRef.current <= nextConsumed) {
        ackRevisionRef.current = undefined;
      }
    }
  };

  const transition = async () => {
    const liveW = wRef.current;
    if (!confirm || busy || lock.current || liveW.saving || liveW.pending || liveW.pendingCreate || !liveW.isCurrent() || !liveW.session.hasPermission('bom:admin')) return;
    if (!isLockCurrent(confirm.scope, confirm.epoch)) {
      setError(uiText('当前账号或公司已变化，请重新打开操作'));
      return;
    }
    const token = Symbol('bom-transition');
    const target = confirm;
    lockOwner.current = token;
    lock.current = true; setBusy(true); setError('');
    try {
      const cmd: PlatformCommand = { type: 'platform.bom.transition', payload: { id: target.id, state: target.state } };
      const r = target.expectedRevision !== undefined
        ? await wRef.current.command(cmd, { expectedRevision: target.expectedRevision })
        : await wRef.current.command(cmd);
      recordReceipt(target.expectedRevision, r, target.scope, target.epoch);
      if (!r.result.id) throw Error(uiText('回执缺少准确参考记录，请核对原请求'));
      if (wRef.current.isCurrent() && isLockCurrent(target.scope, target.epoch) && lockOwner.current === token) setConfirm(null);
    } catch (e) {
      if (wRef.current.isCurrent() && isLockCurrent(target.scope, target.epoch) && lockOwner.current === token) {
        const errObj = e as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
        if (((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') {
          consumedRevisionRef.current = undefined;
          const liveNow = resolveRevision(readLiveRevision());
          if (liveNow !== undefined) setConfirm(prev => (prev && prev.id === target.id ? { ...prev, expectedRevision: liveNow } : prev));
        }
        setError(e instanceof Error && e.message.trim() ? e.message.trim() : uiText('操作失败'));
      }
    } finally {
      if (lockOwner.current === token) {
        lockOwner.current = null;
        lock.current = false;
        if (wRef.current.isCurrent() && isLockCurrent(target.scope, target.epoch)) setBusy(false);
      }
    }
  };
  const saveReference = async (c: PlatformCommand, openedRevision: number | undefined, boundScope: string, boundEpoch: number) => {
    if (!isLockCurrent(boundScope, boundEpoch)) throw new Error(uiText('当前账号或公司已变化，请重新打开操作'));
    const result = openedRevision !== undefined
      ? await wRef.current.command(c, { expectedRevision: openedRevision })
      : await wRef.current.command(c);
    recordReceipt(openedRevision, result, boundScope, boundEpoch);
    if (!result.result.id) throw Error(uiText('回执缺少准确参考记录，请核对原请求'));
    return result;
  };
  const meId = w.session.user?.id || '';
  const access = w.workspace?.access;
  const isOrderInWriteScope = (o: { id: string; customerId?: string; ownerId?: string } | undefined) =>
    isOrderWritableInScope(o, w.state, access, meId);
  const isDevInWriteScope = (d: { id: string; customerId?: string; ownerId?: string } | undefined) => {
    if (!w.state || !Array.isArray(access?.manageableCustomerIds)) return true;
    if (!d) return false;
    if (d.customerId && access.manageableCustomerIds.includes(d.customerId)) return true;
    if (meId && d.ownerId === meId) return true;
    const inTeamViews = (kind: string, id?: string) =>
      Boolean(id && Object.values(access.teamViews ?? {}).some(refs => refs?.some(ref => ref.kind === kind && ref.id === id)));
    if (inTeamViews('development', d.id)) return true;
    const collabOpps = (w.state.crm?.opportunities ?? []).filter(
      o => (Boolean(meId) && o.ownerId === meId) || inTeamViews('opportunity', o.id),
    );
    return collabOpps.some(o => o.devIds?.includes(d.id));
  };
  const isProductInWriteScope = (_p: { id: string; customerId?: string; sourceDevId?: string } | undefined) => {
    if (!w.state || !Array.isArray(access?.manageableCustomerIds)) return true;
    return false;
  };
  const isBomRowWritable = (row: PlatformBom) => {
    if (!w.state || !Array.isArray(access?.manageableCustomerIds)) return true;
    if (row.orderId) return isOrderInWriteScope(w.state.orders.find(o => o.id === row.orderId));
    if (row.devId || row.versionId) {
      const devId = row.devId || w.state.versions.find(v => v.id === row.versionId)?.devId;
      return Boolean(devId && isDevInWriteScope(w.state.devs.find(d => d.id === devId)));
    }
    if (row.productId) return isProductInWriteScope(w.state.market.products.find(p => p.id === row.productId));
    return true;
  };
  const rows = (w.platform?.boms ?? []).filter(r => !w.route.customerId || w.state?.orders.some(o => o.id === r.orderId && o.customerId === w.route.customerId));
  const encodeAnchor = (kind: 'o' | 'p', a: string) => `${kind}:${encodeURIComponent(a)}`;
  const encodePairAnchor = (kind: 'l' | 'v', a: string, b: string) => `${kind}:${encodeURIComponent(a)}:${encodeURIComponent(b)}`;
  const canReadCustomers = w.session.hasPermission('relations:read');
  const canReadSuppliers = w.session.hasPermission('suppliers:read');
  const hiddenCounterparties = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskBomText = React.useCallback(
    (raw?: string) => (raw && hiddenCounterparties.length ? replaceHiddenCounterpartyNames(raw, hiddenCounterparties) : (raw || '')),
    [hiddenCounterparties],
  );
  const stripBomHiddenForSearch = React.useCallback(
    (raw?: string) => stripHiddenCounterpartyNames(raw, hiddenCounterparties, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [hiddenCounterparties, canReadCustomers, canReadSuppliers],
  );
  const isBomProtected = (r?: PlatformBom) => Boolean(
    r && (!canReadCustomers || !canReadSuppliers) && (
      maskBomText(r.description) !== (r.description || '')
      || r.lines.some(l => maskBomText(l.description) !== (l.description || ''))
    ),
  );
  const livePermsRef = React.useRef({ canReadCustomers, canReadSuppliers });
  livePermsRef.current = { canReadCustomers, canReadSuppliers };
  const anchorEntriesFor = (r?: PlatformBom, targetState = w.state, includeInactive = false) => {
    const perms = livePermsRef.current;
    const liveHidden = targetState
      ? collectHiddenTextTokens(targetState, perms, hiddenSideContactData(targetState, perms.canReadCustomers, perms.canReadSuppliers).hiddenTerms)
      : [];
    const maskAnchor = (raw?: string) => (raw && liveHidden.length ? replaceHiddenCounterpartyNames(raw, liveHidden) : (raw || ''));
    return [
      ...(targetState?.orders ?? [])
        .filter(o => includeInactive || ((!w.route.customerId || o.customerId === w.route.customerId) && (!isBomOrderTerminated(o) || o.id === r?.orderId) && (isOrderInWriteScope(o) || o.id === r?.orderId)))
        .flatMap(o => {
          const terminated = isBomOrderTerminated(o);
          const tag = terminated ? uiText(o.governance?.status === 'void' || o.state === '已作废' ? '（已作废）' : '（已取消）') : '';
          return [
            { value: encodeAnchor('o', o.id), label: `${uiText('订单')} ${o.code}${perms.canReadCustomers && o.customer ? ` · ${o.customer}` : ''}${tag}`, payload: { orderId: o.id } },
            ...(targetState?.orderLines ?? [])
              .filter(l => l.orderId === o.id && (includeInactive || !terminated || l.id === r?.lineId))
              .map(l => ({ value: encodePairAnchor('l', o.id, l.id), label: `${uiText('订单')} ${o.code} · ${maskAnchor(l.style || l.name)}${tag}`, payload: { orderId: o.id, lineId: l.id } })),
          ];
        }),
      ...(targetState?.market.products ?? [])
        .filter(p => includeInactive || ((p.status !== 'archived' || p.id === r?.productId) && (isProductInWriteScope(p) || p.id === r?.productId)))
        .map(p => ({ value: encodeAnchor('p', p.id), label: `${uiText('产品')} ${p.sku} · ${maskAnchor(p.name)}${p.status === 'archived' ? uiText('（已归档）') : ''}`, payload: { productId: p.id } })),
      ...(targetState?.versions ?? [])
        .filter(v => {
          if (includeInactive) return true;
          const dev = targetState?.devs.find(d => d.id === v.devId);
          return (!dev || dev.closure?.kind !== 'cancelled' || v.id === r?.versionId) && (isDevInWriteScope(dev) || v.id === r?.versionId);
        })
        .map(v => {
          const dev = targetState?.devs.find(d => d.id === v.devId);
          const cancelledTag = dev?.closure?.kind === 'cancelled' ? uiText('（已取消）') : '';
          return { value: encodePairAnchor('v', v.devId, v.id), label: `${uiText('开发')} ${dev?.code || ''} · ${maskAnchor(v.label)}${cancelledTag}`, payload: { devId: v.devId, versionId: v.id } };
        }),
    ];
  };
  const anchorOf = (r?: PlatformBom) => {
    if (!r) return '';
    if (r.versionId) {
      const devId = r.devId || w.state?.versions.find(v => v.id === r.versionId)?.devId || '';
      return encodePairAnchor('v', devId, r.versionId);
    }
    return r.productId ? encodeAnchor('p', r.productId) : r.lineId ? encodePairAnchor('l', r.orderId, r.lineId) : r.orderId ? encodeAnchor('o', r.orderId) : '';
  };
  const defaultCurrency = w.state?.settings.companyProfile?.defaultCurrency || 'CNY';
  const workbenchLocked = busy || w.saving || !!w.pending || !!w.pendingCreate || !w.state || w.loading;
  const canBomWrite = w.session.hasPermission('bom:write');
  const canBomAdmin = w.session.hasPermission('bom:admin');
  const canReadBomCost = w.session.hasPermission('sensitive:cost') || w.session.hasPermission('bom:write') || w.session.hasPermission('bom:admin') || w.session.hasPermission('reports:admin');
  const isRowCostMasked = (r?: PlatformBom) => Boolean(r && (r.costMasked || !canReadBomCost));
  const canBomWriteRef = React.useRef(canBomWrite);
  canBomWriteRef.current = canBomWrite;
  const editingRowIdRef = React.useRef<string | null>(null);
  const openForm = (r?: PlatformBom) => {
    if (workbenchLocked || !canBomWrite || isRowCostMasked(r) || isBomProtected(r) || (r && !isBomRowWritable(r))) return;
    const snap = captureRevision();
    const initialAnchor = anchorOf(r);
    const entries = anchorEntriesFor(r, w.state);
    editingRowIdRef.current = r?.id ?? null;
    setEditor({
      title: r ? '编辑参考成本草稿' : '新建参考成本表',
      fields: [
        {
          ...platformField('anchor', '适用于', 'select', { options: [{ value: '', label: '请选择' }, ...entries.map(({ value, label }) => ({ value, label, preserveLabel: true }))] }),
          optionsOf: () => [{ value: '', label: '请选择' }, ...anchorEntriesFor(r, wRef.current.state).map(({ value, label }) => ({ value, label, preserveLabel: true }))],
        },
        platformField('description', '参考成本依据', 'textarea'),
        platformField('currency', '成本币种', 'select', { options: withCurrent(CURRENCIES, r?.currency || defaultCurrency) }),
        platformField('lines', '物料明细', 'textarea', { hint: '每行：物料 | 数量 | 单位 | 损耗% | 单价。单价、数量支持四位小数。' }),
        platformField('labor', '单位人工成本', 'text', { hint: '明确填0或非负数字，最多四位小数。' }),
        platformField('overhead', '单位其他费用', 'text', { hint: '明确填0或非负数字，最多四位小数。' }),
      ],
      initialValues: {
        anchor: initialAnchor,
        description: r?.description ?? '',
        currency: r?.currency || defaultCurrency,
        lines: r?.lines.map(l => [l.description, l.quantity, l.unit, l.wastagePercent, l.unitCost].join(' | ')).join('\n') ?? '',
        labor: r?.labor ?? '',
        overhead: r?.overhead ?? '',
      },
      submit: async v => {
        if (!canBomWriteRef.current) throw new Error('当前账号无参考成本编辑权限');
        const liveState = wRef.current.state;
        const selectedAnchor = platformStr(v, 'anchor');
        const allLiveEntries = anchorEntriesFor(r, liveState, true);
        const liveAnchorPayloadMap = new Map<string, { orderId?: string; lineId?: string; productId?: string; devId?: string; versionId?: string }>(allLiveEntries.map(e => [e.value, e.payload]));
        const anchorPayload = liveAnchorPayloadMap.get(selectedAnchor) ?? {};
        const anchorChanged = !r || selectedAnchor !== initialAnchor;
        if (selectedAnchor && !liveAnchorPayloadMap.has(selectedAnchor)) {
          throw new Error('所选适用对象已不可用或不存在，请重新选择');
        }
        if (anchorChanged && liveState) {
          if (anchorPayload.orderId) {
            const ord = liveState.orders.find(o => o.id === anchorPayload.orderId);
            if (!ord || isBomOrderTerminated(ord)) throw new Error('所选订单已终止或不存在，请重新选择');
          }
          if (anchorPayload.productId) {
            const prod = liveState.market.products.find(p => p.id === anchorPayload.productId);
            if (!prod || prod.status === 'archived') throw new Error('所选产品已归档或不存在，请重新选择');
          }
          if (anchorPayload.versionId || anchorPayload.devId) {
            const ver = anchorPayload.versionId ? liveState.versions.find(x => x.id === anchorPayload.versionId) : undefined;
            const devId = anchorPayload.devId || ver?.devId;
            const dev = devId ? liveState.devs.find(d => d.id === devId) : undefined;
            if ((anchorPayload.versionId && !ver) || !dev || dev.closure?.kind === 'cancelled') {
              throw new Error('所选开发案已取消或不存在，请重新选择');
            }
          }
        }
        try {
          return await saveReference({
            type: 'platform.bom.save',
            payload: {
              id: r?.id, ...anchorPayload, description: platformStr(v, 'description'), currency: platformStr(v, 'currency'),
              lines: parseBomLines(platformStr(v, 'lines')), labor: costNumber(v, 'labor', '单位人工成本'), overhead: costNumber(v, 'overhead', '单位其他费用'),
            },
          }, snap.expectedRevision, snap.scope, snap.epoch);
        } catch (err) {
          const errObj = err as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
          if ((((errObj?.status === 409 || errObj?.statusCode === 409) && (!errObj?.code || errObj?.code === 'REVISION_CONFLICT')) || errObj?.code === 'REVISION_CONFLICT') && isLockCurrent(snap.scope, snap.epoch)) {
            consumedRevisionRef.current = undefined;
            const liveNow = resolveRevision(readLiveRevision());
            if (liveNow !== undefined) snap.expectedRevision = liveNow;
          }
          throw err;
        }
      },
    });
  };
  React.useEffect(() => { if (!canBomWrite && !w.saving && !w.pending && !w.pendingCreate) { editingRowIdRef.current = null; setEditor(null); } }, [canBomWrite, w.saving, w.pending, w.pendingCreate]);
  React.useEffect(() => {
    if (!editor || !editingRowIdRef.current || w.saving || w.pending || w.pendingCreate) return;
    const editingRow = (w.platform?.boms ?? []).find(row => row.id === editingRowIdRef.current);
    if (editingRow && isBomProtected(editingRow)) {
      editingRowIdRef.current = null;
      setEditor(null);
    }
  }, [editor, canReadCustomers, canReadSuppliers, w.platform?.boms, w.saving, w.pending, w.pendingCreate]);
  React.useEffect(() => { if (!canBomAdmin && !busy) setConfirm(null); }, [canBomAdmin, busy]);
  if (editor && (canBomWrite || w.saving || !!w.pending || !!w.pendingCreate)) return <ModuleEditorPage spec={editor} onClose={() => { editingRowIdRef.current = null; setEditor(null); }} />;
  return <>
    <PlatformErrorNotice />
    <ModuleWorkbench
      title="参考成本"
      eyebrow={uiText("财务与成本 · 参考成本")}
      headerActions={w.session.hasPermission('bom:write') ? <Button variant="primary" icon={Plus} disabled={workbenchLocked} data-ai-sensitive="false" onClick={() => openForm()}>{uiText("新建")}</Button> : undefined}
      toolbar={<Button data-ai-guide="bom.back-orders" data-ai-guide-label={uiText("返回核算工作台")} data-ai-sensitive="false" onClick={() => w.go('bom', undefined, { section: 'orders' })}>{uiText("返回核算工作台")}</Button>}
      rows={rows}
      searchText={r => JSON.stringify([r.code, stripBomHiddenForSearch(r.description), ...r.lines.map(l => stripBomHiddenForSearch(l.description)), r.currency, platformLabel[r.state]])}
      columns={[
        { key: 'code', header: '参考记录', render: r => <Mono>{r.code}</Mono> },
        { key: 'description', header: '产品 / 说明', render: r => <span>{maskBomText(r.description)}</span> },
        { key: 'cost', header: '单位参考成本', align: 'right', render: r => (r.costMasked || !canReadBomCost) ? <span className="mist-muted">{uiText('已隐藏')}</span> : platformMoney(r.total, 4) + ' ' + r.currency },
        { key: 'state', header: '状态', render: r => platformStatus(r.state) },
      ]}
      rowActions={[
        { label: '确认成本版本', sensitive: false, disabled: r => workbenchLocked || r.state !== 'Draft' || !canBomAdmin || !isBomRowWritable(r), run: r => { const snap = captureRevision(); setError(''); setConfirm({ id: r.id, state: 'Confirmed', expectedRevision: snap.expectedRevision, scope: snap.scope, epoch: snap.epoch }); } },
        { label: '归档', sensitive: false, disabled: r => workbenchLocked || r.state === 'Archived' || !canBomAdmin || !isBomRowWritable(r), run: r => { const snap = captureRevision(); setError(''); setConfirm({ id: r.id, state: 'Archived', expectedRevision: snap.expectedRevision, scope: snap.scope, epoch: snap.epoch }); } },
      ]}
      exportRows={(filtered = rows) => downloadModuleCsv(sanitizeExportFilename(`${uiText('参考成本')}.csv`, '参考成本.csv'), ['参考记录', '依据', '币种', '单位参考成本', '状态'].map(uiText), filtered.map(r => [r.code, maskBomText(r.description), r.currency, (r.costMasked || !canReadBomCost) ? uiText('已隐藏') : r.total, uiText(platformLabel[r.state])]))}
      detail={r => <>
        {r.state === 'Draft' && w.session.hasPermission('bom:write') && !isRowCostMasked(r) && !isBomProtected(r) && isBomRowWritable(r) && <div className="mist-row mist-module-actions"><Button icon={Edit3} disabled={workbenchLocked} data-ai-sensitive="false" onClick={() => openForm(r)}>{uiText("编辑")}</Button></div>}
        <p>{maskBomText(r.description)}</p>
        <BomSourceAnchors row={r} maskText={maskBomText} />
        <DataTable ariaLabel={uiText("物料明细")} rows={r.lines.map((l, i) => ({ ...l, id: String(i) }))} rowKey={r => r.id} columns={[{ key: 'name', header: '物料', render: l => <span>{maskBomText(l.description)}</span> }, { key: 'qty', header: '用量', align: 'right', render: l => l.quantity + ' ' + uiUnit(l.unit) }, { key: 'waste', header: '损耗', render: l => l.wastagePercent + '%' }, { key: 'price', header: '单价', align: 'right', render: l => (r.costMasked || !canReadBomCost) ? uiText('已隐藏') : platformMoney(l.unitCost, 4) }]} />
        <KeyValue items={[{ label: '人工成本', value: (r.costMasked || !canReadBomCost) ? uiText('已隐藏') : platformMoney(r.labor, 4) }, { label: '其他费用', value: (r.costMasked || !canReadBomCost) ? uiText('已隐藏') : platformMoney(r.overhead, 4) }, { label: '单位总成本', value: (r.costMasked || !canReadBomCost) ? uiText('已隐藏') : platformMoney(r.total, 4) + ' ' + r.currency }]} />
      </>}
    />
    <Dialog
      open={!!confirm}
      onClose={() => { if (!busy) setConfirm(null); }}
      title={uiText(confirm?.state === 'Confirmed' ? '确认单位参考成本' : '归档参考成本')}
      footer={<><Button disabled={busy} onClick={() => setConfirm(null)}>{uiText(w.pending || w.pendingCreate ? "关闭" : "取消")}</Button><Button variant="primary" loading={busy} disabled={busy || w.saving || !!w.pending || !!w.pendingCreate} onClick={() => void transition()}>{uiText("确认处理")}</Button></>}
    >
      <p>{uiText(confirm?.state === 'Confirmed' ? '确认后本条参考不可编辑；不等于批准报价或确认整单实际成本。' : '归档保留原始依据与历史，不删除记录，也不自动替换报价引用。')}</p>
      {error && <Banner tone="bad" title={uiText("操作未完成")}><span>{error}</span></Banner>}
    </Dialog>
  </>;
}

export function BomPage() {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const hostRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const root = hostRef.current;
    if (!root) return;
    const tag = (el: Element | null, key: string, label: string, kind?: string, sensitive?: 'true' | 'false') => {
      if (!el) return;
      if (el.getAttribute('data-ai-guide') !== key) el.setAttribute('data-ai-guide', key);
      if (el.getAttribute('data-ai-guide-label') !== label) el.setAttribute('data-ai-guide-label', label);
      if (kind && el.getAttribute('data-ai-guide-kind') !== kind) el.setAttribute('data-ai-guide-kind', kind);
      if (sensitive && el.getAttribute('data-ai-sensitive') !== sensitive) el.setAttribute('data-ai-sensitive', sensitive);
    };
    const sync = () => {
      if (root.querySelector('.mist-wizard')) return;
      const tabs = root.querySelectorAll('[role="tablist"] [role="tab"]');
      const hasCostTabs = tabs.length === 4;
      const isReferenceView = Boolean(root.querySelector('[data-ai-guide="bom.back-orders"]'));
      if (hasCostTabs) {
        tag(tabs[0], 'bom.tab.orders', uiText('订单核算'), 'tab');
        tag(tabs[1], 'bom.tab.period', uiText('经营汇总'), 'tab');
        tag(tabs[2], 'bom.tab.sources', uiText('成本明细'), 'tab');
        tag(tabs[3], 'bom.tab.reference', uiText('参考成本'), 'tab');
      }
      if (hasCostTabs || isReferenceView) {
        tag(root.querySelector('.mist-page-head-acts button[data-variant="primary"]'), 'bom.create', uiText('新建参考成本表'), undefined, 'false');
        tag(root.querySelector('.mist-page-head-acts button:not([data-variant="primary"])'), 'bom.export', uiText('导出核算证据'));
        tag(root.querySelector('.mist-toolbar .mist-search'), 'bom.search', uiText('搜索成本核算'), 'input');
      }
      if (hasCostTabs && tabs[1]?.getAttribute('aria-selected') === 'true') {
        tag(root.querySelector('.mist-module-actions button'), 'bom.open-reports', uiText('打开报表中心 · 订单核算'), undefined, 'false');
      }
    };
    sync();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(sync);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [locale, englishReady]);
  return <div ref={hostRef} style={{ display: 'contents' }}><CostPage reference={<ReferenceCostPage />} /></div>;
}
