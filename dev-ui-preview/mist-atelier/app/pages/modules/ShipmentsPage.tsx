import { businessInputInstant, businessNow } from '../../runtime/businessClock';
import { isCalendarDay, parseStrictBusinessInstant } from '../../../../../server/src/shared/mistBusinessClock';
import {countPackingPackages,packingSpecification,packingFabricSpecification,packingBreakdownBlocker,canSupplementPacking,type PackingSku} from '../../../../../server/src/shared/mistPackingBreakdown';
import { PackingAssortmentDialog } from './PackingAssortmentDialog';
import { isRevisionConflictError, useRevisionLock } from './useRevisionLock';
import { isOrderWritableInScope } from './PricingPage';
import {PackingRangeDialog} from './PackingRangeDialog';
import {MistPresentedErrorContext} from '../../runtime/errorPresentation';
import {orderShipmentPaymentBlocker} from '../../../../../server/src/shared/mistOrderFunding';
import {productionSampleRequirements} from '../../../../../server/src/shared/mistProductionSamples';
import { interfaceLocale, isEnglishCatalogueLoaded, uiText, ui, uiUnit, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
/** 货运管理：业务发起出运 → 后勤核实装箱、订舱与单证 → 资料回业务对客发送 → 实际离港；按面料 / 成衣业务组分开。 */
import React from 'react';
import { Anchor, ArrowRight, Boxes, CalendarClock, CheckCircle2, Download, Eye, FilePlus2, FileText, Pencil, Plane, Plus, ScrollText, SearchX, Send, Ship, Stamp, Undo2, Wallet, X } from 'lucide-react';
import { View as AppView } from '../../../../../types';
import { useToast, FormFooter, BackLink, Banner, Button, Card, CardHeader, Checkbox, Checklist, DataTable, Dropdown, EmptyState, Facts, Field, FormGrid, FormSection, KeyValue, MistPage, Mono, PageHeader, Pagination, Pill, Pipeline, SearchField, Select, Tabs, TextArea, TextInput, TextLink, Timeline, Toolbar, VerticalSteps, type Column, type Tone } from '../../../../../components/mist';
import { PageNavigationGuardContext, type PageNavigationGuard } from '../../../../../components/mist/pageNavigation';
import type { MistCommand, MistFile, MistState, MistShipmentReleaseGate } from '../../../../../server/src/shared/mistWorkspace';
import { lineAmountMinor, mistMoneyMinor } from '../../../../../server/src/shared/mistWorkspacePure';
import type { FulfillmentDocument, FulfillmentSample, FulfillmentShipment, ShipmentLine } from '../../../../../server/src/shared/mistFulfillment';
import {stableJson} from '../../../../../server/src/shared/stableJson';
import { addToMap, mapNumber } from '../../../../../server/src/shared/numericMap';
import { directFabricFinishedCapacity, fulfillmentDocumentFamily, shipmentArrivalReversalBlocker, shipmentCancelBlockers, shipmentDeliveryReversalBlocker, shipmentHandoverBlocker, shipmentSourceFactoryAvailable, stockIssueRemaining } from '../../../../../server/src/shared/mistFulfillment';
import { documentGenerationBlocker, generatedDocumentIssueProblem } from '../../../../../server/src/shared/mistDocumentGeneration';
import { POST_DEPARTURE_TYPES, isOwnDocumentType } from '../../../../../server/src/shared/mistDocumentTypes';
import { suggestedReceivableDue, shipmentReceivableDueCondition } from '../../../../../server/src/shared/mistTradeTerms';
import { heldShipmentRelease, relationHoldReason, supplierRelationArchivedReason } from '../../../../../server/src/shared/mistRelationHold';
import { supplierUnavailableReason } from '../../../../../server/src/shared/mistSupplierStatus';
import {shipmentSampleCustodyBlocker,shipmentHasDeparted,shippingSampleSourceSnapshot} from '../../../../../server/src/shared/mistShipmentSampleCustody';
import { isDomesticOrder, isDomesticShipment, isDomesticVatInvoice, domesticInvoiceBadgeText } from '../../../../../server/src/shared/mistDomesticTrade';
import { isOrderTerminated } from '../../../../../server/src/shared/mistOrderGovernance';
import { DomesticInvoiceDialog, orderRemainingMinor } from './DomesticInvoiceDialog';
import { OVER_SHIP_REQUIRED, SHORT_SHIP_HINT, lineShipLimit, pendingOverShip, shipmentToleranceCheck } from '../../../../../server/src/shared/mistOrderClosure';
import { useMistWorkspace, type MistWorkspaceContext } from '../../runtime/workspace';
import { useMistSession } from '../../runtime/auth';
import { preferredDomain, rememberPreferredDomain } from '../../runtime/domainPreference';
import { useNav } from '../../nav';
import { fmt } from '../../data';
import { ModuleEditorDialog, moduleFileIds, type ModuleEditorSpec, type ModuleField } from './ModuleWorkbench';
import { SEAL_KIND_LABEL, usableSeals } from './CompanySeals';
import {useEditorStepFocus} from '../../runtime/editorFocus';
import {useStableKeys} from './useStableKeys';
import { CUSTOMS_LABEL, CUSTOMS_TONE, documentStatus, choiceField, choices, documentTypeLabel, emptyOption, Events, exportRecords, field, localNow, parseSource, RecordFiles, SourceLink, sourceOptions, text, today, useEditor } from './fulfillmentKit';
import { useRouteDraft } from './useRouteDraft';
import { useUnsavedGuard } from './useUnsavedGuard';
import { useFilePreview } from '../../runtime/files';
import { ShipmentDepartureDialog } from './ShipmentDepartureDialog';
import { ActionBar, DetailBlock, DetailBody, ListDetail, ListDetailPage, PreviewSummary, shortWhen,businessWhen,RecordDisclosure, useListDetailRoute, type ReasonedAction } from './pageKit';
import { OptionInput } from '../OptionInput';
import { DISCHARGE_AIRPORTS, DISCHARGE_PORTS, INCOTERMS, LOADING_AIRPORTS, LOADING_PORTS, splitIncoterm } from '../../runtime/tradeOptions';
import { readShippingPlans } from '../../../../../server/src/shared/mistShippingPlan';
import { ShippingPlansPanel, type ShippingPlanConvertDraft } from './ShippingPlansPanel';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

function shipmentRequestBasis(state:MistState|null,id:string|undefined,sources:readonly string[]){
  if(!state)return null;
  const selected=sources.map(value=>{
    try{
      const source=parseSource(state,value);if(source.kind!=='orderLine')return{value,source};
      const branches=state.productions.filter(row=>row.lineId===source.lineId),branchIds=new Set(branches.map(row=>row.id));
      return{value,source,order:state.orders.find(row=>row.id===source.orderId),line:state.orderLines.find(row=>row.id===source.lineId),branches,
        facts:state.fulfillment.productionFacts.filter(row=>branchIds.has(row.productionId)),terms:state.fulfillment.shippingTerms.find(row=>row.orderId===source.orderId),
        reservations:state.fulfillment.shipments.filter(row=>row.id!==id&&row.state!=='cancelled'&&row.lines.some(line=>line.lineId===source.lineId))};
    }catch{return{value,missing:true};}
  });
  return stableJson({shipment:id?state.fulfillment.shipments.find(row=>row.id===id):null,selected});
}
const shippingContractBasis=(state:MistState|null,orderId:string)=>stableJson({order:state?.orders.find(row=>row.id===orderId),terms:state?.fulfillment.shippingTerms.find(row=>row.orderId===orderId)});

type ShipmentEditorLine = {source:string; quantity:number|''; factoryConfirmedAt:string; dispatchSource:string};
type ShipmentEditorDraft={step:number;shippingPlanId?:string;lines:ShipmentEditorLine[];form:{consignee?:string;mode?:FulfillmentShipment['mode'];portOfLoading:string;portOfDischarge:string;incoterm:string;plannedDate:string;booking:string;note:string}};
const handoffChecks = [
  { key: 'scope', label: '拟发范围确认' },
  { key: 'terms', label: '收货与贸易条款确认' },
  { key: 'payment', label: '收款条件核对' },
] as const;
const emptyHandoff = {scope:false,terms:false,payment:false};
const blankShipmentLine = (): ShipmentEditorLine => ({ source:'', quantity:'', factoryConfirmedAt:today(), dispatchSource:'' });
const DESTINATION_INCOTERMS = new Set(['CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP']);

/** 统一从来源订单合同拆分贸易术语与港口；纯内销留空，EXW 不误填港口，非标准术语不污染港口。 */
export function contractTransportDefaults(
    order?: MistState['orders'][number],
    fallbackIncoterm = 'FOB',
): { incoterm: string; portOfLoading: string; portOfDischarge: string } {
    if (isDomesticOrder(order)) {
        return { incoterm: '', portOfLoading: '', portOfDischarge: '' };
    }
    const contract = order?.governance?.contract;
    if (!contract?.incoterm) {
        return { incoterm: fallbackIncoterm, portOfLoading: '', portOfDischarge: '' };
    }
    const { code, place } = splitIncoterm(contract.incoterm);
    if (!code) {
        return { incoterm: fallbackIncoterm, portOfLoading: '', portOfDischarge: '' };
    }
    const at = (place || contract.deliveryPlace || '').trim();
    const isDestination = DESTINATION_INCOTERMS.has(code);
    return {
        incoterm: code,
        portOfLoading: at && !isDestination && code !== 'EXW' ? at : '',
        portOfDischarge: at && isDestination ? at : '',
    };
}

/** 除空占位外仅剩唯一合法发货来源（唯一工厂直发或唯一可用库存批次）时自动预选。 */
function uniqueDispatchSource(hasFactory: boolean, lots: ReadonlyArray<{ id: string }>): string {
    if (hasFactory && lots.length === 0) return 'factory';
    if (!hasFactory && lots.length === 1) return lots[0].id;
    return '';
}

function editableShipmentLines(shipment: FulfillmentShipment): ShipmentEditorLine[] {
    return shipment.lines.flatMap(line => {
        const source = line.productionId ? 'production:' + line.productionId : 'line:' + line.lineId;
        const base = { source, factoryConfirmedAt:line.factoryConfirmedAt };
        return line.sources?.map(allocation => ({
            ...base, quantity:allocation.quantity, dispatchSource:allocation.kind === 'factory' ? 'factory' : allocation.stockId,
        })) ?? [{...base, quantity:line.quantity, dispatchSource:''}];
    });
}

let localRowSeq = 0;
const nextLocalRowId = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `row-${Date.now()}-${++localRowSeq}-${Math.random().toString(36).slice(2, 10)}`);

const validRevision = (revision: unknown): number | undefined =>
    typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
const runWithRevision = (
    runFn: MistWorkspaceContext['run'],
    command: MistCommand,
    expectedRevision: number | undefined,
) => {
    const rev = validRevision(expectedRevision);
    return rev !== undefined ? runFn(command, { expectedRevision: rev }) : runFn(command);
};

export function groupShipmentLines(lines: ShipmentLine[]): ShipmentLine[] {
    const groups = new Map<string,ShipmentLine>();
    for (const line of lines) {
        const key = line.lineId + ':' + (line.productionId || '');
        const existing = groups.get(key);
        if (!existing) {
            groups.set(key, {
                ...line,
                sources: line.sources?.map(source => ({ ...source })),
            });
            continue;
        }
        const allocation = line.sources![0];
        existing.quantity = round(existing.quantity + line.quantity);
        if (allocation.kind === 'factory' && (!existing.sources!.some(source => source.kind === 'factory')
            || line.factoryConfirmedAt > existing.factoryConfirmedAt)) existing.factoryConfirmedAt = line.factoryConfirmedAt;
        const repeated = existing.sources!.find(source => allocation.kind === 'factory'
            ? source.kind === 'factory'
            : source.kind === 'warehouse' && source.stockId === allocation.stockId);
        if (repeated) repeated.quantity = round(repeated.quantity + allocation.quantity);
        else existing.sources!.push({ ...allocation });
    }
    return [...groups.values()];
}
function ShipmentEditor({ shipment, onClose, initialDraft, onCheckTerms }: {
    shipment?: FulfillmentShipment;
    onClose: () => void;
    initialDraft?:ShipmentEditorDraft;
    onCheckTerms?: (orderId: string, draft:ShipmentEditorDraft) => void;
}) {
    const locale = useInterfaceLanguage();
    const englishReady = isEnglishCatalogueLoaded();
    const { state, workspace, run, saving, pending, pendingCreate } = useMistWorkspace(), {route}=useNav();
    const hasPending = Boolean(pending || pendingCreate);
    const session = useMistSession();
    const canReadSuppliers = typeof session?.hasPermission === 'function' ? session.hasPermission('suppliers:read') : true;
    const meUserId = session?.user?.id || '';
    const stockOptions = workspace?.shipmentStockOptions || [];
    const baseline=React.useRef({state,workspaceId:workspace?.id,stockOptions});
    const liveSource=React.useRef({state,workspaceId:workspace?.id,revision:workspace?.revision,stockOptions});liveSource.current={state,workspaceId:workspace?.id,revision:workspace?.revision,stockOptions};
    const editorMountedRef = React.useRef(true);
    const curEditorWorkspaceId = workspace?.id ?? '';
    const curEditorShipmentId = shipment?.id ?? '';
    const editorIdentityRef = React.useRef({ workspaceId: curEditorWorkspaceId, shipmentId: curEditorShipmentId });
    const ackRevisionRef = React.useRef<number | undefined>(undefined);
    const consumedRevisionRef = React.useRef<number | null>(null);
    const lastObservedRevisionRef = React.useRef<number | undefined>(validRevision(workspace?.revision));
    const currentValidRevision = validRevision(workspace?.revision);
    if (editorIdentityRef.current.workspaceId !== curEditorWorkspaceId || editorIdentityRef.current.shipmentId !== curEditorShipmentId) {
        editorIdentityRef.current = { workspaceId: curEditorWorkspaceId, shipmentId: curEditorShipmentId };
        ackRevisionRef.current = undefined;
        consumedRevisionRef.current = null;
        lastObservedRevisionRef.current = currentValidRevision;
    } else if (currentValidRevision !== lastObservedRevisionRef.current) {
        lastObservedRevisionRef.current = currentValidRevision;
        if (currentValidRevision !== undefined && (consumedRevisionRef.current === null || currentValidRevision > consumedRevisionRef.current)) {
            consumedRevisionRef.current = null;
        }
    }
    const resolveEditorRevision = (liveRev: number | undefined): number | undefined => {
        const baseRev = liveRev !== undefined && ackRevisionRef.current !== undefined
            ? Math.max(liveRev, ackRevisionRef.current)
            : (ackRevisionRef.current ?? liveRev);
        return baseRev !== undefined && consumedRevisionRef.current !== null && baseRev <= consumedRevisionRef.current
            ? undefined
            : baseRev;
    };
    React.useEffect(() => {
        editorMountedRef.current = true;
        return () => { editorMountedRef.current = false; };
    }, []);
    const editorIndex = React.useMemo(() => {
        const orderById = new Map<string, MistState['orders'][number]>();
        const orderLineById = new Map<string, MistState['orderLines'][number]>();
        const productionById = new Map<string, MistState['productions'][number]>();
        const activeProductionsByLineId = new Map<string, MistState['productions'][number][]>();
        const termsByOrderId = new Map<string, MistState['fulfillment']['shippingTerms'][number]>();
        const heldSources = new Set<string>();
        const parsedSourceByValue = new Map<string, { kind: 'orderLine'; orderId: string; lineId: string; productionId?: string }>();
        const directLineAllocatedByLineId = new Map<string, number>();
        const scheduledByLineId = new Map<string, number>();
        const departedByLineId = new Map<string, number>();
        const scheduledByLineProd = new Map<string, number>();
        const departedByLineProd = new Map<string, number>();
        const lineScheduleInfoById = new Map<string, { ordered: number; scheduled: number; departed: number; remaining: number; unit: string; approvedLimit?: number }>();
        const sourceOptionLabelByValue = new Map<string, string>();
        const factoryAvailableCache = new Map<string, number | null>();
        if (!state) {
            return {
                orderById, orderLineById, productionById, activeProductionsByLineId, termsByOrderId,
                heldSources, parsedSourceByValue, scheduledByLineId, lineScheduleInfoById,
                sourceOptionsForShipment: [emptyOption], sourceOptionLabelByValue, factoryAvailableCache,
            };
        }
        for (const o of state.orders) {
            if (!orderById.has(o.id)) orderById.set(o.id, o);
        }
        for (const l of state.orderLines) {
            if (!orderLineById.has(l.id)) orderLineById.set(l.id, l);
            const key = 'line:' + l.id;
            if (!parsedSourceByValue.has(key)) parsedSourceByValue.set(key, { kind: 'orderLine', orderId: l.orderId, lineId: l.id });
        }
        for (const p of state.productions) {
            if (!productionById.has(p.id)) productionById.set(p.id, p);
            const key = 'production:' + p.id;
            if (!parsedSourceByValue.has(key)) parsedSourceByValue.set(key, { kind: 'orderLine', orderId: p.orderId, lineId: p.lineId, productionId: p.id });
            if (!p.closed) {
                const list = activeProductionsByLineId.get(p.lineId);
                if (list) list.push(p);
                else activeProductionsByLineId.set(p.lineId, [p]);
            }
        }
        for (const term of state.fulfillment.shippingTerms) {
            if (!termsByOrderId.has(term.orderId)) termsByOrderId.set(term.orderId, term);
        }
        if (!shipment) {
            for (const fact of state.fulfillment.productionFacts || []) {
                if (fact.hold) heldSources.add('production:' + fact.productionId);
            }
        }
        for (const s of state.fulfillment.shipments) {
            if (s.id === shipment?.id || s.state === 'cancelled') continue;
            const isDeparted = s.state === 'departed';
            for (const l of s.lines) {
                addToMap(scheduledByLineId, l.lineId, l.quantity);
                if (isDeparted) addToMap(departedByLineId, l.lineId, l.quantity);
                if (l.productionId) {
                    const lpKey = `${l.lineId}\0${l.productionId}`;
                    addToMap(scheduledByLineProd, lpKey, l.quantity);
                    if (isDeparted) addToMap(departedByLineProd, lpKey, l.quantity);
                } else {
                    addToMap(directLineAllocatedByLineId, l.lineId, l.quantity);
                }
            }
        }
        for (const l of state.orderLines) {
            const order = orderById.get(l.orderId);
            const scheduled = round(mapNumber(scheduledByLineId, l.id));
            const departed = round(mapNumber(departedByLineId, l.id));
            const ordered = l.qty;
            const limitInfo = lineShipLimit(l, order?.governance?.contract);
            const approvedLimit = limitInfo.approved > limitInfo.max ? limitInfo.limit : undefined;
            lineScheduleInfoById.set('line:' + l.id, {
                ordered,
                scheduled,
                departed,
                remaining: Math.max(0, round((approvedLimit ?? ordered) - scheduled)),
                unit: l.unit || '',
                approvedLimit,
            });
        }
        for (const p of state.productions) {
            const orderLine = orderLineById.get(p.lineId);
            if (!orderLine) continue;
            const order = orderById.get(orderLine.orderId);
            const lpKey = `${p.lineId}\0${p.id}`;
            const scheduled = round(mapNumber(scheduledByLineProd, lpKey));
            const departed = round(mapNumber(departedByLineProd, lpKey));
            const ordered = p.qty ?? orderLine.qty;
            const limitInfo = lineShipLimit(orderLine, order?.governance?.contract);
            const approvedLimit = limitInfo.approved > limitInfo.max ? limitInfo.limit : undefined;
            const lineScheduled = round(mapNumber(scheduledByLineId, p.lineId));
            lineScheduleInfoById.set('production:' + p.id, {
                ordered,
                scheduled,
                departed,
                remaining: approvedLimit !== undefined
                    ? Math.max(0, round(approvedLimit - lineScheduled))
                    : Math.max(0, round(ordered - scheduled)),
                unit: orderLine.unit || '',
                approvedLimit,
            });
        }
        const existingLineIdSet = new Set((shipment?.lines || []).map(l => l.lineId));
        const existingProdIdSet = new Set((shipment?.lines || []).map(l => l.productionId).filter((x): x is string => Boolean(x)));
        const sourceOptionsForShipment = sourceOptions(state, false, canReadSuppliers).filter(option => {
            if (!option.value) return true;
            if (option.value.startsWith('production:')) {
                if (heldSources.has(option.value)) return false;
                const prodId = option.value.slice(11);
                if (!existingProdIdSet.has(prodId)) {
                    const prod = productionById.get(prodId);
                    const ord = prod ? orderById.get(prod.orderId) : undefined;
                    if (!state || !isOrderWritableInScope(ord, state, workspace?.access, meUserId)) return false;
                }
                return true;
            }
            if (option.value.startsWith('line:')) {
                const lineId = option.value.slice(5);
                if (!existingLineIdSet.has(lineId)) {
                    const ordLine = orderLineById.get(lineId);
                    const ord = ordLine ? orderById.get(ordLine.orderId) : undefined;
                    if (!state || !isOrderWritableInScope(ord, state, workspace?.access, meUserId)) return false;
                }
                const cap = directFabricFinishedCapacity(state, lineId);
                if (cap <= 0) return false;
                const allocated = mapNumber(directLineAllocatedByLineId, lineId);
                if (cap - allocated <= 0) return false;
                return true;
            }
            return false;
        });
        for (const option of sourceOptionsForShipment) {
            if (option.value && !sourceOptionLabelByValue.has(option.value)) {
                sourceOptionLabelByValue.set(option.value, option.label);
            }
        }
        return {
            orderById, orderLineById, productionById, activeProductionsByLineId, termsByOrderId,
            heldSources, parsedSourceByValue, scheduledByLineId, lineScheduleInfoById,
            sourceOptionsForShipment, sourceOptionLabelByValue, factoryAvailableCache,
        };
    }, [state, shipment?.id, locale, englishReady, canReadSuppliers, workspace?.access, meUserId]);
    const stockIndex = React.useMemo(() => {
        const lotsByLineProd = new Map<string, typeof stockOptions>();
        for (const stock of stockOptions) {
            const key = `${stock.lineId}\0${stock.productionId ?? '\u0001'}`;
            const list = lotsByLineProd.get(key);
            if (list) list.push(stock);
            else lotsByLineProd.set(key, [stock]);
        }
        const allocatedByStockId = new Map<string, number>();
        for (const row of shipment?.lines || []) {
            for (const allocation of row.sources || []) {
                if (allocation.kind === 'warehouse') {
                    addToMap(allocatedByStockId, allocation.stockId, allocation.quantity);
                }
            }
        }
        return { lotsByLineProd, allocatedByStockId };
    }, [stockOptions, shipment]);
    const hasOrderContext=route.section?.startsWith('order:')===true, sourceOrderId=hasOrderContext?route.section!.slice(6):undefined;
    const incomingOrder=sourceOrderId?editorIndex.orderById.get(sourceOrderId):undefined;
    const sourceOrder=incomingOrder&&(!route.customerId||incomingOrder.customerId===route.customerId)?incomingOrder:undefined;
    const invalidSource=hasOrderContext&&!!state&&!sourceOrder;
    const explicit = !shipment || !!shipment.handoff;
    const heldSources = editorIndex.heldSources;
    const sourceOptionsForShipment = editorIndex.sourceOptionsForShipment;
    const [step, setStep] = React.useState(initialDraft?.step??0), [failure, setFailure] = useRouteDraft(''), [failureTitle, setFailureTitle] = React.useState<'save' | 'validate'>('save'), [busy, setBusy] = React.useState(false);
    const busyRef = React.useRef(false);
    const stepRef=useEditorStepFocus(step);
    const stepName=step===0?'来源与数量':step===1?'运输信息':'确认请求';
    const [lines, setLines] = React.useState<ShipmentEditorDraft['lines']>(() => {
        if (initialDraft?.lines) return initialDraft.lines;
        if (shipment) return editableShipmentLines(shipment);
        if (!state) return [blankShipmentLine()];
        const matchOrder = (val: string) => {
            if (!sourceOrder) return true;
            const parsed = editorIndex.parsedSourceByValue.get(val);
            return !!parsed && parsed.orderId === sourceOrder.id;
        };
        let presetSource = '';
        if (route.productionId) {
            const candidate = 'production:' + route.productionId;
            if (editorIndex.sourceOptionLabelByValue.has(candidate) && matchOrder(candidate)) presetSource = candidate;
        }
        if (!presetSource && route.orderLineId) {
            const lineCandidate = 'line:' + route.orderLineId;
            if (editorIndex.sourceOptionLabelByValue.has(lineCandidate) && matchOrder(lineCandidate)) {
                presetSource = lineCandidate;
            } else {
                const matchingBranches = (editorIndex.activeProductionsByLineId.get(route.orderLineId) || []).filter(row => editorIndex.sourceOptionLabelByValue.has('production:' + row.id) && matchOrder('production:' + row.id));
                if (matchingBranches.length === 1) presetSource = 'production:' + matchingBranches[0].id;
            }
        }
        if (!presetSource) return [blankShipmentLine()];
        const src = editorIndex.parsedSourceByValue.get(presetSource);
        if (!src) return [blankShipmentLine()];
        const info = editorIndex.lineScheduleInfoById.get(presetSource);
        const remaining = info !== undefined ? info.remaining : undefined;
        const matchingLots = stockIndex.lotsByLineProd.get(`${src.lineId}\0${src.productionId ?? '\u0001'}`) || [];
        const dispatchSource = uniqueDispatchSource(!!src.productionId, matchingLots);
        return [{ source: presetSource, quantity: remaining !== undefined && remaining > 0 ? remaining : '', factoryConfirmedAt: today(), dispatchSource }];
    });
    const lineKeys = useStableKeys(lines.length);
    const [handoff, setHandoff] = React.useState(emptyHandoff);
    const [form, setForm] = React.useState<ShipmentEditorDraft['form']>(() => {
        if (initialDraft?.form) return initialDraft.form;
        if (shipment) {
            return {
                consignee: shipment.consignee || '',
                ...(shipment.mode ? { mode: shipment.mode } : {}),
                portOfLoading: shipment.portOfLoading || '',
                portOfDischarge: shipment.portOfDischarge || '',
                incoterm: shipment.incoterm || '',
                plannedDate: shipment.plannedDate || '',
                booking: shipment.booking || '',
                note: shipment.note || '',
            };
        }
        const defaults = hasOrderContext
            ? contractTransportDefaults(sourceOrder, 'FOB')
            : { incoterm: 'FOB', portOfLoading: '', portOfDischarge: '' };
        return {
            consignee: '',
            portOfLoading: defaults.portOfLoading,
            portOfDischarge: defaults.portOfDischarge,
            incoterm: defaults.incoterm,
            plannedDate: '',
            booking: '',
            note: '',
        };
    });
    const [overReason, setOverReason] = React.useState<Record<string, string>>({}), [overNotice, setOverNotice] = React.useState('');
    const currentSnapshot = React.useMemo(() => stableJson({ lines, form, handoff, overReason }), [lines, form, handoff, overReason]);
    const initialSnapshotRef = React.useRef<string | null>(null);
    if (initialSnapshotRef.current === null) initialSnapshotRef.current = currentSnapshot;
    const canWriteOrders = session.hasPermission('orders:write');
    const editorDirty = currentSnapshot !== initialSnapshotRef.current;
    const unsaved = useUnsavedGuard({ dirty: canWriteOrders && editorDirty && !hasPending });
    const shippingPlanId = initialDraft?.shippingPlanId;
    const first = lines[0]?.source ? editorIndex.parsedSourceByValue.get(lines[0].source) : undefined;
    const termsFor = (orderId:string) => editorIndex.termsByOrderId.get(orderId);
    const terms = termsFor(first?.orderId || sourceOrder?.id || '');
    const sourceAnchor = sourceOrder || (first ? editorIndex.orderById.get(first.orderId) : undefined);
    const resolveSource = (value:string) => value ? editorIndex.parsedSourceByValue.get(value) : undefined;
    const selectedOrderIds = [...new Set(lines.map(line => resolveSource(line.source)?.orderId).filter(Boolean) as string[])];
    const allowCustomConsignee = selectedOrderIds.length > 0
        ? selectedOrderIds.every(orderId => !!termsFor(orderId)?.consigneePerShipment)
        : !!terms?.consigneePerShipment;
    const effectiveConsignee = allowCustomConsignee
        ? (form.consignee?.trim() || terms?.consignee || '')
        : (terms?.consignee || '');
    const domesticAnchor = isDomesticOrder(sourceAnchor);
    const effectiveMode: FulfillmentShipment['mode'] = domesticAnchor
        ? (terms?.mode || form.mode || 'domestic')
        : (form.mode || terms?.mode || 'sea');
    const lineScheduleInfo = (value: string) => value ? (editorIndex.lineScheduleInfoById.get(value) ?? null) : null;
    const lineOptions = (index:number) => sourceOptionsForShipment.filter(option => {
        if (!option.value || option.value === lines[index].source) return true;
        const info = editorIndex.lineScheduleInfoById.get(option.value);
        if (info && info.remaining <= 0 && info.departed >= info.ordered) return false;
        if (!sourceAnchor || index === 0 && !sourceOrder) return true;
        const source = editorIndex.parsedSourceByValue.get(option.value);
        const order = source ? editorIndex.orderById.get(source.orderId) : undefined;
        return !shipment && sourceOrder && index === 0
            ? order?.id === sourceOrder.id
            : order?.customerId === sourceAnchor.customerId && order.type === sourceAnchor.type && isDomesticOrder(order) === isDomesticOrder(sourceAnchor);
    });
    const dispatchOptions = (line:ShipmentEditorLine) => {
        const source = resolveSource(line.source);
        if (!source) return [emptyOption];
        const lpKey = `${source.lineId}\0${source.productionId ?? '\u0001'}`;
        const lots = stockIndex.lotsByLineProd.get(lpKey) || [];
        const unit = editorIndex.orderLineById.get(source.lineId)?.unit || '';
        let factoryAvailable: number | null = null;
        if (source.productionId && state) {
            if (editorIndex.factoryAvailableCache.has(lpKey)) {
                factoryAvailable = editorIndex.factoryAvailableCache.get(lpKey) ?? null;
            } else {
                factoryAvailable = shipmentSourceFactoryAvailable(state, source.lineId, source.productionId, shipment?.id);
                editorIndex.factoryAvailableCache.set(lpKey, factoryAvailable);
            }
        }
        return [
            emptyOption,
            ...(source.productionId ? [{ value:'factory', label: factoryAvailable === null ? uiText('工厂直发（待登记最终完工）') : ui`工厂直发 · 可交 ${factoryAvailable} ${uiUnit(unit)}` }] : []),
            ...lots.map(stock => {
                const alreadyAllocated = mapNumber(stockIndex.allocatedByStockId, stock.id);
                const available = round(stock.available + alreadyAllocated);
                return {value:stock.id,label:ui`仓库发货 · ${stock.name} · ${stock.location} · 可用 ${available} ${uiUnit(unit)}`,preserveLabel:true};
            }),
        ];
    };
    const missingTermsOrder = lines.map(line => resolveSource(line.source)?.orderId)
        .find(orderId => orderId && !termsFor(orderId));
    const paymentTerms = [...new Set(lines.flatMap(line => {
        const source = resolveSource(line.source);
        return source ? [source.orderId] : [];
    }))].flatMap(orderId => {
        const order = editorIndex.orderById.get(orderId);
        const contract = order?.governance?.contract;
        return order && contract ? [{
            label:ui`${order.code} · 收款条件`,
            value:[contract.paymentNote,contract.preShipmentPercent == null ? '' : ui`出运前累计收款 ${contract.preShipmentPercent}%`].filter(Boolean).join(' · ') || uiText('未记录'),
        }] : [];
    });
    const blocked = !state || !canWriteOrders || busy || saving || hasPending || invalidSource;
    const canRequestOverShip = session.hasPermission('orders:write');
    const canReadCustomers = session.hasPermission('relations:read');
    const displayCustomer = (raw?: string) => (canReadCustomers ? (raw || '') : (raw ? uiText('已隐藏') : ''));
    // 新建出运时按所选来源订单（或冷加载后的订单上下文）统一拆分合同贸易术语与港口。
    const contractOrderId = !shipment ? (first?.orderId || (hasOrderContext ? sourceOrder?.id : '') || '') : '';
    const derivedContract = React.useRef<string | null>(initialDraft || (hasOrderContext && sourceOrder) ? contractOrderId : null);
    React.useEffect(() => {
        if (derivedContract.current === contractOrderId) return;
        derivedContract.current = contractOrderId;
        const order = editorIndex.orderById.get(contractOrderId);
        if (!order) return;
        const domestic = isDomesticOrder(order);
        if (!domestic && !order.governance?.contract?.incoterm) return;
        setForm(f => {
            const defaults = contractTransportDefaults(order, f.incoterm);
            const next = domestic
                ? { ...f, incoterm: '', portOfLoading: '', portOfDischarge: '' }
                : {
                    ...f,
                    incoterm: defaults.incoterm || f.incoterm,
                    ...(defaults.portOfLoading && !f.portOfLoading ? { portOfLoading: defaults.portOfLoading } : {}),
                    ...(defaults.portOfDischarge && !f.portOfDischarge ? { portOfDischarge: defaults.portOfDischarge } : {}),
                };
            if (initialSnapshotRef.current === stableJson({ lines, form: f, handoff, overReason })) {
                initialSnapshotRef.current = stableJson({ lines, form: next, handoff, overReason });
            }
            return next;
        });
    }, [contractOrderId]); // eslint-disable-line react-hooks/exhaustive-deps
    // BB-ORD-6：按条目累计（本票 + 其他未取消出运）预判溢短装；超出须经理审批，短装仅提示。
    const toleranceChecks = React.useMemo(() => {
        if (!state) return [];
        const totals = new Map<string, number>();
        for (const row of lines) {
            const src = editorIndex.parsedSourceByValue.get(row.source);
            if (src && typeof row.quantity === 'number' && row.quantity > 0) {
                addToMap(totals, src.lineId, row.quantity);
            }
        }
        return [...totals].flatMap(([lineId, quantity]) => {
            const line = editorIndex.orderLineById.get(lineId);
            const order = line ? editorIndex.orderById.get(line.orderId) : undefined;
            if (!line || !order) return [];
            const reserved = mapNumber(editorIndex.scheduledByLineId, lineId);
            return [{ line, order, reserved, check: shipmentToleranceCheck(line, order.governance?.contract, reserved + quantity), pending: pendingOverShip(line) }];
        });
    }, [state, lines, editorIndex, locale, englishReady]);
    const requestOverShip = async (item: typeof toleranceChecks[number]) => {
        if (!canRequestOverShip || blocked || busyRef.current) return;
        const boundWorkspaceId = baseline.current.workspaceId;
        if (liveSource.current.workspaceId !== boundWorkspaceId) {
            setFailureTitle('validate');
            setFailure('工作区已切换，请重新打开后核对');
            return;
        }
        const expectedRevision = resolveEditorRevision(validRevision(liveSource.current.revision));
        busyRef.current = true; setFailure(''); setOverNotice(''); setBusy(true);
        try {
            const receipt = await runWithRevision(run, { type: 'order.governance.requestOverShip', payload: { orderId: item.order.id, lineId: item.line.id, quantity: item.check.cumulative, reason: (overReason[item.line.id] || '').trim() } }, expectedRevision);
            const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
            if (nextRev !== undefined) {
                ackRevisionRef.current = ackRevisionRef.current !== undefined ? Math.max(ackRevisionRef.current, nextRev) : nextRev;
                consumedRevisionRef.current = null;
            } else if (expectedRevision !== undefined) {
                consumedRevisionRef.current = expectedRevision;
            }
            if (editorMountedRef.current && liveSource.current.workspaceId === boundWorkspaceId) {
                setOverNotice(`已发起超量出运申请：${item.line.style} 累计 ${item.check.cumulative} ${uiUnit(item.line.unit)}，等待订单审批人在审批中心决定。`);
            }
        } catch (e) {
            if (editorMountedRef.current && liveSource.current.workspaceId === boundWorkspaceId) {
                setFailureTitle('validate'); setFailure(e instanceof Error ? e.message : '超量出运申请未提交');
            }
        } finally {
            busyRef.current = false;
            if (editorMountedRef.current) setBusy(false);
        }
    };
    const toleranceNotices = toleranceChecks.filter(t => t.check.verdict !== 'within').map(({ line, check, pending: waiting, reserved }) => check.verdict === 'over'
        ? <section key={line.id} data-over-ship={line.id}><Banner tone="bad" title={uiText(OVER_SHIP_REQUIRED)}>{line.style} · {line.name}{uiText("：累计出运 ")}{check.cumulative} {uiUnit(line.unit)}{uiText("（本票 ")}{Math.round((check.cumulative - reserved) * 10000) / 10000}{uiText("，其他出运 ")}{reserved}），{check.approved > check.max ? ui`已批准上限 ${check.limit}` : ui`溢装上限 ${check.max}`}{uiText("，超出 ")}{check.excess} {uiUnit(line.unit)}。</Banner>{waiting ? <p className="mist-note">{uiText("超量出运申请审批中（拟出 ")}{waiting.quantity} {uiUnit(line.unit)}{uiText("），批准后才能保存。")}</p> : <><Field label={uiText("超量原因")} required><TextArea name={`over-ship-reason-${line.id}`} aria-label={ui`超量原因 ${line.style}`} value={overReason[line.id] || ''} onChange={e => setOverReason(r => ({ ...r, [line.id]: e.target.value }))}/></Field>{!canRequestOverShip && <p className="mist-note" data-over-ship-permission-hint={line.id}>{uiText("当前账号没有订单写权限。")}</p>}<Button data-ai-sensitive="true" disabled={!canRequestOverShip || blocked || !(overReason[line.id] || '').trim()} title={!canRequestOverShip ? uiText("当前账号没有订单写权限。") : undefined} onClick={() => { const item = toleranceChecks.find(t => t.line.id === line.id); if (item) void requestOverShip(item); }}>{uiText("发起超量出运申请")}</Button></>}</section>
        : <Banner key={line.id} tone="warn" title={uiText(SHORT_SHIP_HINT)}><span data-short-ship={line.id}>{line.style} · {line.name}{uiText("：累计出运 ")}{check.cumulative} {uiUnit(line.unit)}{uiText("，低于短装下限 ")}{check.min}{uiUnit(line.unit) ? ` ${uiUnit(line.unit)}` : ''}{uiText("；可继续保存，尾数请在订单条目处理。")}</span></Banner>);
    const validate = () => {
        if (!state) throw new Error('公司尚未读取');
        if (invalidSource) throw new Error('指定订单不存在或客户不匹配，不能创建其他订单的出运');
        if (lines.some(line => heldSources.has(line.source))) throw new Error('生产分支已暂停，请重新选择来源');
        if (!terms) throw new Error('请先为来源订单核对合同收货条款');
        const values = lines.map(row => {
            const src=parseSource(state,row.source);
            if(src.kind!=='orderLine')throw new Error('出运必须关联订单条目');
            if (!shipment && sourceOrder && row === lines[0] && src.orderId !== sourceOrder.id) throw new Error('来源分支不属于当前订单');
            if(!termsFor(src.orderId))throw new Error('请先为来源订单核对合同收货条款');
            if(typeof row.quantity!=='number'||!Number.isFinite(row.quantity)||row.quantity<=0)throw new Error('请明确填写本次计划数量');
            const base = {orderId:src.orderId,lineId:src.lineId,productionId:src.productionId,quantity:row.quantity,factoryConfirmedAt:row.factoryConfirmedAt};
            if (!explicit) return base;
            if (!row.dispatchSource || !dispatchOptions(row).some(option => option.value === row.dispatchSource)) throw new Error('请选择本次发货来源');
            const allocation = row.dispatchSource === 'factory'
                ? {kind:'factory' as const,quantity:row.quantity}
                : {kind:'warehouse' as const,stockId:row.dispatchSource,quantity:row.quantity};
            return {...base,sources:[allocation]};
        });
        if (toleranceChecks.some(t => t.check.verdict === 'over')) throw new Error(OVER_SHIP_REQUIRED + '，请先发起超量出运申请并等待批准');
        return explicit ? groupShipmentLines(values) : values;
    };
    const mountedRef = React.useRef(true);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    const save = async () => { if (blocked || busyRef.current)
        return; if (!canRequestOverShip) { setFailureTitle('save'); setFailure('没有维护出运请求的权限'); return; } const boundWorkspaceId = baseline.current.workspaceId; busyRef.current = true; setFailure(''); setBusy(true); let released = false; try {
        const values = validate();
        const checked=liveSource.current,sources=lines.map(line=>line.source);
        const checkedRevision=validRevision(checked.revision);
        if(!checked.state||!checked.workspaceId||checkedRevision===undefined)throw new Error('出运资料未读取，请重新打开后核对');
        const stockIds = new Set(lines.map(line => line.dispatchSource).filter(id => id && id !== 'factory'));
        const stockBasis = (options:typeof stockOptions) => stableJson(options.filter(option => stockIds.has(option.id)));
        if(checked.workspaceId!==boundWorkspaceId||shipmentRequestBasis(checked.state,shipment?.id,sources)!==shipmentRequestBasis(baseline.current.state,shipment?.id,sources)||stockBasis(checked.stockOptions)!==stockBasis(baseline.current.stockOptions))throw new Error('出运来源已更新，请重新打开后核对');
        if (explicit && !Object.values(handoff).every(Boolean)) throw new Error('请核对本票交接事项');
        const { consignee: _formConsignee, mode: _formMode, ...transportForm } = form;
        if (!effectiveConsignee) throw new Error('请填写本票实际收货方');
        if (editorDirty) { unsaved.release(); released = true; }
        const expectedSaveRevision = resolveEditorRevision(checkedRevision);
        await runWithRevision(run, { type: 'fulfillment.shipments.save', payload: { ...(shipment ? { id: shipment.id } : {}), ...(shippingPlanId ? { shippingPlanId } : {}), ...transportForm, packingDetailVersion:2, ...(state&&values.some(line=>packingFabricSpecification(state,line.lineId))?{packingColorVersion:1 as const}:{}), consignee: effectiveConsignee, mode: effectiveMode, lines: values, fileIds: shipment?.fileIds || [], ...(explicit ? {handoff:{scope:true,terms:true,payment:true} as const} : {}) } }, expectedSaveRevision);
        if (mountedRef.current && liveSource.current.workspaceId === boundWorkspaceId) onClose();
    }
    catch (e) {
        if (mountedRef.current && liveSource.current.workspaceId === boundWorkspaceId) {
            if (released) unsaved.restore();
            setFailureTitle('save');
            setFailure(e instanceof Error ? e.message : '出运请求未保存');
        }
    }
    finally {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
    } };
    const updateLine = (index: number, patch: Partial<ShipmentEditorLine>) => setLines(all => all.map((l, i) => i === index ? { ...l, ...patch } : l));
    const selectLine = (index:number, source:string) => {
        const options = dispatchOptions({...lines[index], source});
        updateLine(index, {source, dispatchSource: options.length === 2 ? options[1].value : ''});
    };
    const changeStep = (next:number) => {
        if (next < 2) setHandoff(emptyHandoff);
        setStep(next);
    };
    return <MistPage>
      <BackLink onClick={() => { if (!busy && !busyRef.current) unsaved.guard(onClose); }}>{uiText("返回货运管理")}</BackLink>
      <PageHeader description={invalidSource ? uiText('订单来源不匹配') : sourceOrder ? <span>{sourceOrder.code}{sourceOrder.customer ? ` · ${displayCustomer(sourceOrder.customer)}` : ''}</span> : undefined} title={uiText(shipment ? '编辑出运请求' : '创建出运请求')}/>
      {shipment?.accepted && <Banner variant="status" tone="warn" title={uiText('保存后将重置后勤接手状态')} />}
      {failure && <FailureNotice title={failureTitle === 'validate' ? '操作未完成' : '出运请求未保存'} detail={failure} />}
      <div ref={stepRef} className="mist-wizard" role="group" aria-label={uiText(stepName)} tabIndex={-1}>
        <VerticalSteps current={String(step)} onSelect={value => { if (blocked) return; if (Number(value) < step) changeStep(Number(value)); }} steps={[
          { id:'0', label:'来源与数量', done:step > 0 }, { id:'1', label:'运输信息', done:step > 1 }, { id:'2', label:'确认请求', done:false },
        ]}/>
        <Card>
          <fieldset className="mist-form-lock" disabled={blocked}>
          {step === 0 ? <FormSection title={uiText("本次出运范围")}>
            {lines.map((line, index) => <div className="mist-section" key={lineKeys.keys[index]}>
              <FormGrid>
                <Field label={ui`来源条目 ${index + 1}`} required>
                  <Select aria-label={ui`来源条目 ${index + 1}`} value={line.source} options={lineOptions(index)} onChange={event => selectLine(index,event.target.value)}/>
                </Field>
                {(() => {
                  const info = lineScheduleInfo(line.source);
                  const hint = info
                    ? (() => {
                        const unit = uiUnit(info.unit);
                        const base = ui`总量 ${info.ordered} · 已排 ${info.scheduled} · 已出 ${info.departed} · 剩余可排 ${info.approvedLimit !== undefined ? info.remaining.toLocaleString('en-US') : info.remaining} ${unit}`.trim();
                        if (info.approvedLimit === undefined) return base;
                        const limitText = ui`已批准上限 ${info.approvedLimit.toLocaleString('en-US')}`.trim();
                        return unit ? `${base} · ${limitText} ${unit}` : `${base} · ${limitText}`;
                      })()
                    : undefined;
                  return <Field label={uiText("本次计划数量")} required hint={hint}>
                    <TextInput type="number" min={0.0001} step="0.0001" value={line.quantity} onChange={event => updateLine(index,{quantity:event.target.value === '' ? '' : Number(event.target.value)})}/>
                  </Field>;
                })()}
                {explicit && <Field label={uiText('发货来源')} required>
                  <Select aria-label={ui`发货来源 ${index + 1}`} value={line.dispatchSource} options={dispatchOptions(line)} disabled={!line.source} onChange={event => updateLine(index,{dispatchSource:event.target.value})}/>
                </Field>}
                {(!explicit || line.dispatchSource === 'factory') && <Field label={uiText("工厂可出运确认日")} required>
                  <TextInput type="date" value={line.factoryConfirmedAt} onChange={event => updateLine(index,{factoryConfirmedAt:event.target.value})}/>
                </Field>}
              </FormGrid>
              {lines.length > 1 && <Button onClick={() => { lineKeys.removeAt(index); setLines(all => all.filter((_, i) => i !== index)); }}>{uiText("移除此条目")}</Button>}
            </div>)}
            <Button icon={Plus} data-ai-guide="shipments.add-line" data-ai-guide-label={uiText("增加来源条目")} onClick={() => setLines(all => [...all,blankShipmentLine()])}>{uiText("增加来源条目")}</Button>
            {overNotice && <Banner variant="status" tone="ok" title={uiText("已提交审批")}>{overNotice}</Banner>}
            {toleranceNotices}
            {missingTermsOrder
              ? <Banner tone="warn" title={uiText("来源订单尚未核对合同收货条款")} actions={onCheckTerms ? <Button size="sm" icon={ScrollText} disabled={blocked} data-ai-guide="shipments.check-terms" data-ai-guide-label={uiText("核对合同收货条款")} onClick={() => onCheckTerms(missingTermsOrder,{step,...(shippingPlanId?{shippingPlanId}:{}),lines:lines.map(row => ({...row})),form:{...form}})}>{uiText("核对合同收货条款")}</Button> : undefined}/>
              : terms ? <KeyValue items={[{ label:'合同收货方', value:terms.consigneePerShipment ? ui`${displayCustomer(terms.consignee)}（允许每票单独指定）` : displayCustomer(terms.consignee) }, { label:domesticAnchor ? '国内交付方式' : '运输方式', value:uiText(domesticAnchor ? (terms.mode === 'land' ? '汽运 / 陆运' : terms.mode === 'air' ? '国内空运' : terms.mode === 'sea' ? '国内水运' : '国内物流直发') : (terms.mode === 'sea' ? '海运' : '空运')) }, { label:'分批条款', value:uiText(terms.partialAllowed ? '允许分批' : terms.partialScope === 'order' ? '整个订单须一票发齐' : '同一条目须一票发齐') }, { label:domesticAnchor ? '合同 / 订单依据' : '合同依据', value:terms.evidence }]}/>
                : <Banner tone="neutral" title={uiText("选择已核对合同条款的来源")}/>}
          </FormSection> : step === 1 ? <FormSection title={uiText(isDomesticOrder(sourceAnchor) ? "国内发货与物流要求" : "运输与后勤要求")}>
            <FormGrid>
              {allowCustomConsignee && (
                <Field label={uiText('收货方（Consignee）')} required>
                  {canReadCustomers ? (
                    <TextInput
                      aria-label={uiText('收货方（Consignee）')}
                      value={form.consignee ?? (terms?.consignee ?? '')}
                      placeholder={terms?.consignee || ''}
                      onChange={event => setForm(current => ({ ...current, consignee: event.target.value }))}
                    />
                  ) : (
                    <TextInput
                      aria-label={uiText('收货方（Consignee）')}
                      value={effectiveConsignee ? uiText('已隐藏') : ''}
                      readOnly
                      disabled
                    />
                  )}
                </Field>
              )}
              {!isDomesticOrder(sourceAnchor) && (
                <Field label={uiText('运输方式')} required>
                  <Select
                    aria-label={uiText('运输方式')}
                    value={effectiveMode}
                    options={[{ value: 'sea', label: '海运' }, { value: 'air', label: '空运' }]}
                    onChange={event => setForm(current => ({ ...current, mode: event.target.value as 'sea' | 'air' }))}
                  />
                </Field>
              )}
              {(['portOfLoading','portOfDischarge','incoterm','plannedDate','booking'] as const).filter(key => !isDomesticOrder(sourceAnchor) || key === 'plannedDate' || key === 'booking').map((key) => {
                const domesticEditor = isDomesticOrder(sourceAnchor);
                const labelMap: Record<typeof key, string> = { portOfLoading: '起运港', portOfDischarge: '目的港', incoterm: '贸易术语', plannedDate: domesticEditor ? '计划发货日' : '计划出运日', booking: domesticEditor ? '国内物流单号' : '订舱号' };
                const req = !domesticEditor && (key === 'portOfLoading' || key === 'portOfDischarge' || key === 'incoterm');
                return <Field key={key} label={uiText(labelMap[key])} required={req}>
                {key === 'incoterm' ? <OptionInput ariaLabel="贸易术语" strict options={INCOTERMS} value={form.incoterm} onChange={incoterm => setForm(current => ({...current,incoterm}))}/>
                  : key === 'portOfLoading' || key === 'portOfDischarge'
                    ? <OptionInput ariaLabel={key === 'portOfLoading' ? '起运港' : '目的港'} options={effectiveMode === 'air' ? key === 'portOfLoading' ? LOADING_AIRPORTS : DISCHARGE_AIRPORTS : key === 'portOfLoading' ? LOADING_PORTS : DISCHARGE_PORTS} value={form[key]} onChange={value => setForm(current => ({...current,[key]:value}))}/>
                    : <TextInput aria-label={uiText(labelMap[key])} type={key === 'plannedDate' ? 'date' : 'text'} value={form[key]} onChange={event => setForm(current => ({...current,[key]:event.target.value}))}/>}
              </Field>;})}
              <Field label={uiText("后勤要求")} full><TextArea value={form.note} onChange={event => setForm(current => ({...current,note:event.target.value}))}/></Field>
            </FormGrid>
            {!isDomesticOrder(sourceAnchor) && terms && effectiveMode !== terms.mode && (
              <Banner tone="warn" title={uiText('收货方或运输方式与来源合同不符')} />
            )}
          </FormSection> : <>
            <FormSection title={uiText("核对本次请求")}>
              <KeyValue items={[{ label:'收货方', value:displayCustomer(effectiveConsignee) }, ...(isDomesticOrder(sourceAnchor) ? [{ label:'贸易类型', value:uiText('国内贸易（内销）') }, ...(form.booking ? [{ label:'国内物流单号', value:form.booking }] : [])] : [{ label:'运输方式', value:uiText(MODE_LABEL[effectiveMode]) }, { label:'运输', value:`${form.portOfLoading} → ${form.portOfDischarge}` }, { label:'贸易术语', value:form.incoterm }]), { label:isDomesticOrder(sourceAnchor)?'计划发货日':'计划出运日', value:form.plannedDate || uiText('未记录') }, { label:'后勤要求', value:form.note || uiText('未记录') }]}/>
              {lines.map((line,index) => <p key={index}>
                {editorIndex.sourceOptionLabelByValue.get(line.source)} · {line.quantity}
                {explicit ? <> · {dispatchOptions(line).find(option => option.value === line.dispatchSource)?.label}</> : null}
                {(!explicit || line.dispatchSource === 'factory') && <>{uiText(" · 工厂确认 ")}{line.factoryConfirmedAt}</>}
              </p>)}
            </FormSection>
            {explicit && <FormSection title={uiText('本票交接')}>
              {!!paymentTerms.length && <KeyValue items={paymentTerms}/>}
              {handoffChecks.map(({key,label}) => <Checkbox key={key} label={label} checked={handoff[key]} onChange={checked => setHandoff(current => ({...current,[key]:checked}))}/>)}
            </FormSection>}
          </>}
          </fieldset>
          <FormFooter><span className="mist-note">{uiText("第 ")}{uiText(step + 1)}{uiText(" / 3 步")}</span><span className="mist-spacer"/>
          {step > 0 && <Button disabled={blocked} onClick={() => changeStep(step - 1)}>{uiText("上一步")}</Button>}
          <Button variant="primary" loading={step === 2 && (busy || saving)} disabled={blocked || step === 2 && explicit && !Object.values(handoff).every(Boolean)} data-ai-guide={step === 2 ? 'shipments.submit' : 'shipments.next'} data-ai-guide-label={uiText(step === 2 ? (explicit ? '提交后勤' : '保存出运请求') : '下一步')} onClick={() => { if (step === 2) {
        void save();
        return;
    } try {
        validate();
        if (step === 1 && allowCustomConsignee && !effectiveConsignee.trim())
            throw new Error('请填写本票实际收货方');
        if (step === 1 && !isDomesticOrder(sourceAnchor) && (!form.portOfLoading.trim() || !form.portOfDischarge.trim() || !form.incoterm.trim()))
            throw new Error('请填写起运港、目的港与贸易术语');
        setFailureTitle('save');
        setFailure('');
        changeStep(step + 1);
    }
    catch (e) {
        setFailureTitle('validate');
        setFailure(e instanceof Error ? e.message : '请核对出运信息');
    } }}>{uiText(step === 2 ? explicit ? '提交后勤' : '保存出运请求' : '下一步')}</Button></FormFooter>
        </Card>
      </div>
      {unsaved.dialog}
    </MistPage>;
}
function packingSourceBasis(state:MistState|null,shipmentId:string){
    if(!state)return null;
    const shipment=state.fulfillment.shipments.find(row=>row.id===shipmentId);
    const lineIds=new Set(shipment?.lines.map(row=>row.lineId)),orderIds=new Set(shipment?.lines.map(row=>row.orderId)),branchIds=new Set(shipment?.lines.map(row=>row.productionId));
    return stableJson({shipment,
        orders:state.orders.filter(row=>orderIds.has(row.id)),lines:state.orderLines.filter(row=>lineIds.has(row.id)),
        facts:state.fulfillment.productionFacts.filter(row=>branchIds.has(row.productionId)),
        requests:state.fulfillment.shipments.filter(row=>row.lines.some(line=>lineIds.has(line.lineId))).map(row=>({id:row.id,state:row.state,lines:row.lines})),
        packing:state.fulfillment.packing.filter(row=>row.shipmentId===shipmentId||lineIds.has(row.lineId)),
        documents:state.fulfillment.documents.filter(row=>row.shipmentId===shipmentId),customs:state.fulfillment.customs.filter(row=>row.shipmentId===shipmentId)});
}
function PackingEditor({ shipment, onClose }: {
    shipment: FulfillmentShipment;
    onClose: () => void;
}) {
    const presentedError=React.useContext(MistPresentedErrorContext);
    const { state, workspace, run, saving, pending, pendingCreate } = useMistWorkspace();
    const hasPending = Boolean(pending || pendingCreate);
    const session = useMistSession();
    const canPack = session.hasPermission('shipments:write') && session.hasPermission('logistics:handle');
    const [packingBaseline]=React.useState(()=>({workspaceId:workspace?.id,basis:packingSourceBasis(state,shipment.id)}));
    const liveSource=React.useRef({state,workspaceId:workspace?.id,revision:workspace?.revision});liveSource.current={state,workspaceId:workspace?.id,revision:workspace?.revision};
    const [failure, setFailure] = useRouteDraft(''), [busy, setBusy] = React.useState(false);
    const busyRef = React.useRef(false);
    const mountedRef = React.useRef(true);
    const scopeEpochRef = React.useRef(0);
    const prevWorkspaceIdRef = React.useRef(workspace?.id);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            scopeEpochRef.current += 1;
        };
    }, []);
    React.useLayoutEffect(() => {
        if (prevWorkspaceIdRef.current !== workspace?.id) {
            prevWorkspaceIdRef.current = workspace?.id;
            scopeEpochRef.current += 1;
            busyRef.current = false;
            setBusy(false);
        }
    }, [workspace?.id]);
    const existing = (state?.fulfillment.packing || []).filter(p => p.shipmentId === shipment.id);
    const [rows, setRows] = React.useState<Array<{
        id: string;
        lineId: string;
        productionId?: string;
        carton: string;
        quantity: number;
        netWeight: number;
        grossWeight: number;
        volume: number;
        note: string;
        assortment?:PackingSku[];
        fabricColor?:string;
    }>>(existing.length ? existing : shipment.lines.map((l, i) => ({ id: String(i), lineId: l.lineId, productionId: l.productionId, carton: String(i + 1), quantity: l.quantity, netWeight: 0, grossWeight: 0, volume: 0, note: '' })));
    const [assortmentId,setAssortmentId]=React.useState<string|null>(null),[supplementEvidence,setSupplementEvidence]=React.useState(''),[ranging,setRanging]=React.useState(false);
    const [numDrafts,setNumDrafts]=React.useState<Record<string,string>>({});
    const currentSnapshot = React.useMemo(() => stableJson({ rows, supplementEvidence }), [rows, supplementEvidence]);
    const initialSnapshotRef = React.useRef<string | null>(null);
    if (initialSnapshotRef.current === null) initialSnapshotRef.current = currentSnapshot;
    const packingDirty = currentSnapshot !== initialSnapshotRef.current;
    const signed=!!state?.fulfillment.documents.some(d=>d.shipmentId===shipment.id&&d.status==='issued'&&['CI','PL'].includes(d.type));
    const declared=!!state?.fulfillment.customs.some(c=>c.shipmentId===shipment.id&&c.status!=='draft');
    const supplement=!!state&&canSupplementPacking(state,shipment);
    const fabricDetail=shipment.domain==='fabric'&&!!state&&shipment.lines.some(line=>!!packingFabricSpecification(state,line.lineId));
    const physicalLocked=signed||declared,detailsLocked=declared||(signed&&!supplement);
    const writeLocked = busy || saving || hasPending || !canPack;
    const unsaved = useUnsavedGuard({ dirty: canPack && !detailsLocked && !hasPending && packingDirty });
    React.useEffect(() => {
        if (!canPack && !busy && !busyRef.current && !saving) {
            unsaved.release();
            onClose();
        }
    }, [canPack, busy, saving, unsaved.release, onClose]);
    const selectedRow=rows.find(row=>row.id===assortmentId),selectedSpec=selectedRow&&state?packingSpecification(state,selectedRow.lineId):undefined;
    const proposed=state?state.fulfillment.packing.filter(row=>row.shipmentId!==shipment.id).concat(rows.map(row=>({...row,shipmentId:shipment.id}))):[];
    const detailError=state?packingBreakdownBlocker(state,{...shipment,packingDetailVersion:2,...(fabricDetail?{packingColorVersion:1 as const}:{})},proposed):'';
    const update = (index: number, patch: Partial<typeof rows[number]>) => setRows(all => all.map((r, i) => i === index ? { ...r, ...patch } : r));
    const save=async()=>{
        if(busy || saving || hasPending || detailsLocked || !!detailError || (supplement&&!supplementEvidence.trim()) || busyRef.current)return;
        if(!canPack){setFailure('没有编辑装箱的权限');return;}
        const hasBlankNum=rows.some(r=>(['quantity','netWeight','grossWeight','volume'] as const).some(key=>{const draft=numDrafts[`${r.id}:${key}`];return draft!==undefined&&draft.trim()==='';}));
        if(hasBlankNum){setFailure('请填写每行的数量、净重、毛重和体积');return;}
        const boundWorkspaceId=workspace?.id;
        const boundEpoch=scopeEpochRef.current;
        const isCurrent=()=>mountedRef.current&&liveSource.current.workspaceId===boundWorkspaceId&&scopeEpochRef.current===boundEpoch;
        busyRef.current=true;setBusy(true);setFailure('');
        let released=false;
        try{
            const checked=liveSource.current;
            const checkedRevision=validRevision(checked.revision);
            if(!checked.state||!checked.workspaceId||checkedRevision===undefined)throw new Error('装箱资料未读取，请重新打开后核对');
            // A refreshed workspace must not silently bless rows entered against an older packing/source snapshot.
            if(checked.workspaceId!==packingBaseline.workspaceId||packingSourceBasis(checked.state,shipment.id)!==packingBaseline.basis)throw new Error('装箱来源已更新，请重新打开后核对');
            if(packingDirty){unsaved.release();released=true;}
            await run({type:'fulfillment.shipments.pack',payload:{id:shipment.id,packingDetailVersion:2,...(fabricDetail?{packingColorVersion:1 as const}:{}),...(supplement?{supplementEvidence}:{}),lines:rows.map(({id,...row})=>row)}},{expectedRevision:checkedRevision});
            if(isCurrent())onClose();
        }catch(error){if(isCurrent()){if(released)unsaved.restore();setFailure(error instanceof Error?error.message:'装箱分配未保存');}}
        finally{if(isCurrent()){busyRef.current=false;setBusy(false);}}
    };
    const options = shipment.lines.map(l => {
        const orderLine = state?.orderLines.find(o => o.id === l.lineId);
        const refCode = state?.productions.find(p => p.id === l.productionId)?.code || orderLine?.style;
        const label = orderLine?.name
            ? (refCode ? `${orderLine.name} · ${refCode}` : orderLine.name)
            : (refCode || uiText('来源条目'));
        return { value: l.lineId + '::' + (l.productionId || ''), label, preserveLabel: true };
    });
    const cartonRangeRe = /^([A-Za-z_-]*?)(\d+)\s*[-–~]\s*([A-Za-z_-]*?)(\d+)$/;
    const rangeCartons = !physicalLocked ? rows.map(r => r.carton.trim()).filter(c => { const m = c.match(cartonRangeRe); return !!m && (!m[3] || m[3] === m[1]) && Number(m[4]) > Number(m[2]); }) : [];
    const isEn = interfaceLocale() === 'en-US' && isEnglishCatalogueLoaded();
    const rangeLabel = shipment.domain === 'fabric' ? '按码单录入' : '按箱号段录入';
    const rangeUnit = shipment.domain === 'fabric' ? (isEn ? 'package' : '件') : (isEn ? 'carton' : '箱');
    const columns: Column<typeof rows[number]>[] = [{ key: 'source', header: '准确条目', width: 'minmax(190px,2fr)', render: r => { const rowIndex = rows.indexOf(r); return <Select name={`packing-${rowIndex}-source`} disabled={physicalLocked || writeLocked} aria-label={uiText("装箱来源条目")} value={r.lineId + '::' + (r.productionId || '')} options={options} onChange={e => { const [lineId, productionId] = e.target.value.split('::'); update(rows.indexOf(r), { lineId, productionId: productionId || undefined, assortment:undefined, fabricColor:undefined }); }}/>; } }, { key: 'carton', header: shipment.domain === 'fabric' ? '包件号' : '箱号', width: '100px', render: r => { const rowIndex = rows.indexOf(r); return <TextInput name={`packing-${rowIndex}-carton`} disabled={physicalLocked || writeLocked} aria-label={uiText(shipment.domain === 'fabric' ? '包件号' : '箱号')} value={r.carton} onChange={e => update(rows.indexOf(r), { carton: e.target.value })}/>; } }, ...(['quantity', 'netWeight', 'grossWeight', 'volume'] as const).map((key, i): Column<typeof rows[number]> => ({ key, header: ['数量', '净重 kg *', '毛重 kg *', '体积 m³ *'][i], width: '104px', align: 'right', render: r => { const rowIndex = rows.indexOf(r); const unit=key==='quantity'?uiUnit(state?.orderLines.find(line=>line.id===r.lineId)?.unit):undefined;const cellKey=`${r.id}:${key}`;const inputVal=numDrafts[cellKey]!==undefined?numDrafts[cellKey]:String(r[key]);return <TextInput name={`packing-${rowIndex}-${key}`} disabled={physicalLocked || writeLocked} aria-label={unit?`${uiText('装箱数量')}（${unit}）`:uiText(['装箱数量', '净重', '毛重', '体积'][i])} suffix={unit} type="number" min={0} step="0.0001" value={inputVal} onChange={e => { const raw=e.target.value; setNumDrafts(prev=>({...prev,[cellKey]:raw})); if(raw.trim()===''){ update(rows.indexOf(r), { [key]: 0 }); } else { const parsed=Number(raw); if(Number.isFinite(parsed)) update(rows.indexOf(r), { [key]: parsed }); } }}/>;} })), ...(fabricDetail?[{key:'fabricColor',header:'颜色',width:'140px',render:(r:typeof rows[number])=>{const rowIndex = rows.indexOf(r); const spec=state&&packingFabricSpecification(state,r.lineId);return spec?<Select name={`packing-${rowIndex}-color`} disabled={detailsLocked || writeLocked} aria-label={`颜色 · ${r.carton}`} value={r.fabricColor||''} options={[{value:'',label:'请选择'},...spec.rows.map(row=>({value:row.color,label:row.color,preserveLabel:true}))]} onChange={event=>update(rows.indexOf(r),{fabricColor:event.target.value})}/>: '—';}}]:[]), {key:'assortment',header:'分色分码',width:'180px',render:r=>{const rowIndex = rows.indexOf(r); return state&&packingSpecification(state,r.lineId)?<div className="mist-col" style={{gap:2,alignItems:'flex-start'}}><Button size="sm" disabled={writeLocked && !detailsLocked} data-ai-guide={`packing.assort.${rowIndex}`} data-ai-guide-label={ui`分色分码 · ${r.carton}`} onClick={()=>setAssortmentId(r.id)}>{ui`分色分码 · ${r.carton}`}</Button>{r.assortment?.length?<small className="mist-muted">{r.assortment.map(c=>`${c.size}:${c.quantity}`).slice(0,4).join(' / ')}{r.assortment.length>4?'…':''}</small>:null}</div>:'—';}}, { key: 'remove', header: '', width: '70px', render: r => <TextLink disabled={physicalLocked || writeLocked} onClick={() => { setRows(all => all.filter(item => item !== r)); setNumDrafts(prev=>{const next={...prev};for(const k of ['quantity','netWeight','grossWeight','volume'])delete next[`${r.id}:${k}`];return next;}); }}>{uiText("移除")}</TextLink> }];
    const weightWarning = !physicalLocked && rows.some(r => r.netWeight <= 0 || r.grossWeight <= 0 || r.volume <= 0);
    return <MistPage><BackLink onClick={() => { if (!busy && !busyRef.current) unsaved.guard(onClose); }}>{uiText("返回出运详情")}</BackLink><PageHeader description={shipment.code} title={uiText("装箱分配")}/>{failure && failure!==presentedError && <FailureNotice title={"装箱未保存"} detail={failure} />}<div className="mist-reconcile" data-packing-editor data-ai-guide-form="true" data-ai-guide-label={uiText("装箱分配")}><Card><CardHeader title={uiText("本次计划")}/><KeyValue items={shipment.lines.map(l => { const lineName = state?.orderLines.find(o => o.id === l.lineId)?.name; return { label: lineName || uiText('来源条目'), preserveLabel: Boolean(lineName), value: `${l.quantity} ${uiUnit(state?.orderLines.find(o => o.id === l.lineId)?.unit) || ''}`.trim() }; })}/></Card><Card><CardHeader title={uiText("实际装箱")} tools={<><Button icon={Boxes} disabled={physicalLocked || writeLocked || shipment.lines.length === 0} onClick={() => setRanging(true)}>{uiText(rangeLabel)}</Button><Button icon={Plus} disabled={physicalLocked || writeLocked || shipment.lines.length === 0} onClick={() => { const first = shipment.lines[0]; if (!first) return; setRows(all => [...all, { id: nextLocalRowId(), lineId: first.lineId, productionId: first.productionId, carton: String(all.length + 1), quantity: 0, netWeight: 0, grossWeight: 0, volume: 0, note: '' }]); }}>{uiText("增加装箱行")}</Button></>}/><fieldset className="mist-form-lock" disabled={writeLocked}><DataTable ariaLabel={uiText("实际装箱")} rows={rows} columns={columns} rowKey={r => r.id}/>{rangeCartons.length > 0 && <Banner variant="notice" tone="warn" title={ui`检测到区间写法（${rangeCartons.slice(0, 3).join(isEn ? ', ' : '、')}${rangeCartons.length > 3 ? (isEn ? ', etc.' : ' 等') : ''}）`} preserveTitle preserveText actions={<Button size="sm" disabled={physicalLocked || writeLocked || shipment.lines.length === 0} onClick={() => setRanging(true)}>{uiText(rangeLabel)}</Button>}>{ui`单行录入不会自动拆分箱号段，当前仅按 1 ${rangeUnit}统计；如需按区间生成多${rangeUnit}，请使用「${uiText(rangeLabel)}」。`}</Banner>}<Checklist items={shipment.lines.map(l => { const packed = Math.round(rows.filter(r => r.lineId === l.lineId && r.productionId === l.productionId).reduce((n, r) => n + r.quantity, 0) * 10000) / 10000; return { label: `${state?.orderLines.find(o => o.id === l.lineId)?.name || uiText('来源条目')}：已分配 ${packed} / ${l.quantity}`, done: packed === l.quantity }; })}/>{weightWarning && <p role="status" className="mist-note">{uiText('请填写每行的净重、毛重和体积（均须大于 0）。')}</p>}{supplement&&<Field label={uiText('原单核对依据')} required><TextArea aria-label={uiText('原单核对依据')} disabled={writeLocked} value={supplementEvidence} onChange={event=>setSupplementEvidence(event.target.value)}/></Field>}</fieldset>{detailError&&<p role="status" className="mist-note">{detailError}</p>}{physicalLocked&&!supplement&&<p className="mist-note">{uiText('已有正式单据或申报，修改装箱须先处理原单。')}</p>}<FormFooter><span className="mist-spacer"/><Button variant="primary" disabled={writeLocked || detailsLocked || !!detailError || (supplement&&!supplementEvidence.trim())} onClick={()=>void save()}>{uiText(supplement?(fabricDetail?'补充颜色明细':'补充分色分码'):'保存装箱分配')}</Button></FormFooter></Card></div>{ranging&&state&&<PackingRangeDialog disabled={physicalLocked || writeLocked} fabric={shipment.domain==='fabric'} sources={shipment.lines.map((l,i)=>({value:String(i),label:options[i].label,lineId:l.lineId,productionId:l.productionId,plannedQuantity:l.quantity,garmentSpec:packingSpecification(state,l.lineId),fabricColors:packingFabricSpecification(state,l.lineId)?.rows.map(r=>r.color)}))} unit={lineId=>uiUnit(state.orderLines.find(o=>o.id===lineId)?.unit)||''} lots={state.fulfillment.stock.filter(st=>shipment.lines.some(l=>l.lineId===st.lineId)&&st.rolls?.length).map(st=>({stock:st,lineId:st.lineId,label:`${st.name}${st.dyeLot?` · 缸号 ${st.dyeLot}`:''} · ${st.rolls!.length} 卷`}))} onClose={()=>setRanging(false)} onApply={(generated,replace)=>{if(physicalLocked||writeLocked)return;setRows(all=>[...(replace?[]:all),...generated.map(row=>({...row,id:nextLocalRowId()}))]);setRanging(false);}}/>}{selectedRow&&selectedSpec&&<PackingAssortmentDialog key={selectedRow.id} carton={selectedRow.carton} quantity={selectedRow.quantity} spec={selectedSpec} readOnly={detailsLocked || writeLocked} similarCount={rows.filter(r=>r.id!==selectedRow.id&&r.lineId===selectedRow.lineId&&r.productionId===selectedRow.productionId&&r.quantity===selectedRow.quantity).length} value={selectedRow.assortment} onClose={()=>setAssortmentId(null)} onSave={(assortment,applyToSimilar)=>{setRows(all=>all.map(r=>r.id===selectedRow.id||(applyToSimilar&&r.lineId===selectedRow.lineId&&r.productionId===selectedRow.productionId&&r.quantity===selectedRow.quantity)?{...r,assortment:assortment.map(cell=>({...cell}))}:r));setAssortmentId(null);}}/>}{unsaved.dialog}</MistPage>;
}
type Domain = FulfillmentShipment['domain'];
import { shipmentStage, type ShipmentStage as Stage } from '../../runtime/shipmentStage';
import { FailureNotice } from '../../runtime/FailureNotice';
export { shipmentStage };
type StageFilter = 'all' | Stage;
type FlagFilter = 'all' | 'overdue' | 'packing' | 'mine';
type ShipmentsFilterDraft = {
  stageFilter: StageFilter;
  flagFilter: FlagFilter;
  customerFilter: string;
  factoryFilter: string;
  query: string;
};
const DEFAULT_SHIPMENTS_FILTERS: ShipmentsFilterDraft = {
  stageFilter: 'all',
  flagFilter: 'all',
  customerFilter: 'all',
  factoryFilter: 'all',
  query: '',
};
const VALID_STAGE_FILTERS = new Set<string>(['all', 'intake', 'returned', 'logistics', 'business', 'departure', 'departed', 'cancelled']);
const VALID_FLAG_FILTERS = new Set<string>(['all', 'overdue', 'packing', 'mine']);
const shipmentsFilterKey = (scopeKey: string) => `mist.shipments.filters.${scopeKey}`;
function readShipmentsFilters(scopeKey: string): ShipmentsFilterDraft {
  try {
    if (typeof sessionStorage === 'undefined') return DEFAULT_SHIPMENTS_FILTERS;
    const raw = sessionStorage.getItem(shipmentsFilterKey(scopeKey));
    if (!raw) return DEFAULT_SHIPMENTS_FILTERS;
    const parsed = JSON.parse(raw) as Partial<ShipmentsFilterDraft>;
    return {
      stageFilter: typeof parsed?.stageFilter === 'string' && VALID_STAGE_FILTERS.has(parsed.stageFilter) ? parsed.stageFilter as StageFilter : 'all',
      flagFilter: typeof parsed?.flagFilter === 'string' && VALID_FLAG_FILTERS.has(parsed.flagFilter) ? parsed.flagFilter as FlagFilter : 'all',
      customerFilter: typeof parsed?.customerFilter === 'string' && parsed.customerFilter ? parsed.customerFilter : 'all',
      factoryFilter: typeof parsed?.factoryFilter === 'string' && parsed.factoryFilter ? parsed.factoryFilter : 'all',
      query: typeof parsed?.query === 'string' ? parsed.query : '',
    };
  } catch {
    return DEFAULT_SHIPMENTS_FILTERS;
  }
}
function writeShipmentsFilters(scopeKey: string, filters: ShipmentsFilterDraft) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (
      filters.stageFilter === 'all' &&
      filters.flagFilter === 'all' &&
      filters.customerFilter === 'all' &&
      filters.factoryFilter === 'all' &&
      !filters.query
    ) {
      sessionStorage.removeItem(shipmentsFilterKey(scopeKey));
    } else {
      sessionStorage.setItem(shipmentsFilterKey(scopeKey), JSON.stringify(filters));
    }
  } catch {
    /* ignore storage quota/unavailable errors */
  }
}
export const STAGE_LABEL: Record<Stage, string> = { intake: '待物流接手', returned: '已退回业务', logistics: '物流处理中', business: '资料已回业务', departure: '待出运', departed: '已出运', cancelled: '已取消' };
export const shipmentStageLabel = (s: FulfillmentShipment, stage: Stage, domestic = false) => stage === 'departure' ? (domestic ? '待发货' : s.mode === 'air' ? '待起飞' : '待离港') : stage === 'departed' ? (s.delivered ? '客户已签收' : s.arrival ? (domestic ? '已到达目的地' : '已到港') : domestic ? '已发货' : s.mode === 'air' ? '已起飞' : '已离港') : STAGE_LABEL[stage];
export const STAGE_TONE: Record<Stage, Tone> = { intake: 'warn', returned: 'bad', logistics: 'accent', business: 'warn', departure: 'accent', departed: 'ok', cancelled: 'neutral' };
export const MODE_LABEL: Record<FulfillmentShipment['mode'], string> = { sea: '海运', air: '空运', land: '汽运 / 陆运', domestic: '国内物流' };
const transportFingerprint=(s:FulfillmentShipment)=>stableJson({booking:s.booking,plannedDate:s.plannedDate,note:s.note,transport:s.transport||null});
const round = (value: number) => Math.round(value * 10000) / 10000;
export const packedFor = (root: MistState, s: FulfillmentShipment, line: FulfillmentShipment['lines'][number]) => round(root.fulfillment.packing.filter(row => row.shipmentId === s.id && row.lineId === line.lineId && row.productionId === line.productionId).reduce((sum, row) => sum + row.quantity, 0));
export const packingClientBlocker = (root:MistState,s:FulfillmentShipment) => {
  const garment=s.lines.some(l=>packingSpecification(root,l.lineId));
  const fabric=s.domain==='fabric'&&s.state!=='departed'&&!root.fulfillment.customs.some(c=>c.shipmentId===s.id&&c.status!=='draft')&&s.lines.some(l=>{const spec=packingFabricSpecification(root,l.lineId);return !!spec&&spec.rows.length>1;});
  if(fabric&&s.packingColorVersion!==1&&root.fulfillment.packing.some(row=>row.shipmentId===s.id))return '请先核对每件面料的颜色';
  return packingBreakdownBlocker(root,{...s,...(garment?{packingDetailVersion:2 as const}:{}),...(fabric?{packingColorVersion:1 as const}:{})});
};
export const packingMatched = (root: MistState, s: FulfillmentShipment) => !packingClientBlocker(root,s) && s.lines.length > 0 && s.lines.every(line => packedFor(root, s, line) === line.quantity);
function shipmentFlags(root: MistState, s: FulfillmentShipment, day: string) {
  if (s.hiddenCount) return [];
  const flags: Array<{ key: 'overdue' | 'packing'; label: string }> = [], stage = shipmentStage(root, s);
  const dom = isDomesticShipment(root, s);
  if (stage !== 'departed' && stage !== 'cancelled' && s.plannedDate && s.plannedDate < day) flags.push({ key: 'overdue', label: dom ? '计划发货日已过' : '计划出运日已过' });
  if (stage !== 'departed' && stage !== 'cancelled' && root.fulfillment.packing.some(row => row.shipmentId === s.id) && !packingMatched(root, s)) flags.push({ key: 'packing', label: packingClientBlocker(root,s) ? '装箱明细待核对' : '装箱与计划不符' });
  return flags;
}
/** What the backend will refuse when marking documents ready; checked up-front so the reason is visible. */
function readyBlocker(root: MistState, s: FulfillmentShipment) {
  const detailError=packingClientBlocker(root,s);if(detailError)return detailError;
  if (!packingMatched(root, s)) return '逐条目装箱数量须等于本次计划数量';
  if (!isDomesticShipment(root, s)) {
    const issued = root.fulfillment.documents.filter(row => row.shipmentId === s.id && row.status === 'issued');
    if (!issued.some(row => row.type === 'PL')) return '请先在单据中心签发本票装箱单';
    if ([...new Set(s.lines.map(line => line.orderId))].some(orderId => !issued.some(row => row.type === 'CI' && row.orderId === orderId))) return '请按原订单分别签发 CI';
  }
  for (const line of s.lines) {
    if (!line.productionId && directFabricFinishedCapacity(root, line.lineId) > 0) continue;
    const branch = root.productions.find(row => row.id === line.productionId);
    if (!branch) return '准确生产分支不存在';
    const sample = productionSampleRequirements(root, branch, 'shipping', s.id).find(row => !row.ok);
    if (sample) return `船样${sample.label ? ' · ' + sample.label : ''}：${sample.reason}`;
  }
  return '';
}

function shipmentDocIssueBlocker(root: MistState, d: FulfillmentDocument): string {
  const s = root.fulfillment.shipments.find(row => row.id === d.shipmentId);
  if (!s) return '出运不可用';
  const bound = isOwnDocumentType(d.type) && !POST_DEPARTURE_TYPES.includes(d.type);
  if (bound ? s.state === 'departed' || s.state === 'cancelled' : s.state === 'cancelled') return bound ? '出运已离港或已取消' : '出运已取消';
  if (!d.fileIds.length) return isOwnDocumentType(d.type) ? '请先生成或上传正式单据文件' : '请先上传外部机构签发的原件';
  if (root.fulfillment.documents.some(o => o.id !== d.id && fulfillmentDocumentFamily(o) === fulfillmentDocumentFamily(d) && o.status === 'issued')) return '相同来源已有有效版本，请先作废';
  if (d.type === 'CI' && root.orders.find(o => o.id === d.orderId)?.replacementSource && !root.fulfillment.customs.some(c => c.shipmentId === s.id && c.replacementReviews?.some(r => r.orderId === d.orderId && r.unitPrice > 0))) return '补发申报货值尚未核定';
  const genIssueProblem = generatedDocumentIssueProblem(root, d);
  if (genIssueProblem) return genIssueProblem;
  if (d.type === 'PL' && !packingMatched(root, s)) return '装箱分配与计划数量不一致';
  return '';
}

const STAGE_ORDER: Record<Stage, number> = { returned: 0, business: 1, intake: 2, logistics: 3, departure: 4, departed: 5, cancelled: 6 };
const PAGE_SIZE = 20;
type ShipmentDerived = {
  stage: Stage;
  domestic: boolean;
  hasPacking: boolean;
  packingBlocker: string;
  packingMatched: boolean;
  flags: Array<{ key: 'overdue' | 'packing'; label: string }>;
  hasOverdue: boolean;
  hasPackingFlag: boolean;
  hasAnyFlag: boolean;
  factories: string[];
  factorySet: Set<string>;
  orderIds: string[];
  orderCodes: string[];
  customs: MistState['fulfillment']['customs'];
  searchText: string;
};

export function ShipmentsPage() {
  useInterfaceLanguage();
  isEnglishCatalogueLoaded();
  const presentedError = React.useContext(MistPresentedErrorContext);
  const { state, workspace, run, error, refresh, loading, saving, pending, pendingCreate, getLiveRevision } = useMistWorkspace(), session = useMistSession(), { go, route } = useNav(), editor = useEditor(), toast = useToast();
  const filePreview = useFilePreview();
  const curWorkspaceId = workspace?.id ?? '';
  const curUserId = session.user?.id ?? '';
  const curSessionKey = session.sessionKey ?? '';
  const scopeKey = `${curSessionKey || curUserId}\0${curWorkspaceId}`;
  const scopeEpochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const actionLock = React.useRef<symbol | null>(null);
  const prevScopeRef = React.useRef({ workspaceId: curWorkspaceId, userId: curUserId, sessionKey: curSessionKey });
  const liveSource=React.useRef({state,workspaceId:workspace?.id,revision:workspace?.revision,getLiveRevision,loading,error,scopeKey});liveSource.current={state,workspaceId:workspace?.id,revision:workspace?.revision,getLiveRevision,loading,error,scopeKey};
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  const readLiveShipmentRevision = React.useCallback(() => {
    const fromGetter = validRevision(liveSource.current.getLiveRevision?.());
    const fromProp = validRevision(liveSource.current.revision);
    return fromGetter !== undefined && fromProp !== undefined ? Math.max(fromGetter, fromProp) : (fromGetter ?? fromProp);
  }, []);
  const revLock = useRevisionLock(scopeKey, validRevision(workspace?.revision), undefined, readLiveShipmentRevision);
  const canReadSuppliers = typeof session?.hasPermission === 'function' ? session.hasPermission('suppliers:read') : true;
  const [resumeDraft,setResumeDraft]=useRouteDraft<ShipmentEditorDraft|null>(null), [editing, setEditing] = useRouteDraft<FulfillmentShipment | 'new' | null>(null), [packing, setPacking] = useRouteDraft<FulfillmentShipment | null>(null);
  const [dialog, setDialog] = useRouteDraft<ModuleEditorSpec | null>(null), [failure, setFailure] = useRouteDraft('');
  const [departure, setDeparture] = useRouteDraft<FulfillmentShipment | null>(null);
  const [domesticInvoice, setDomesticInvoice] = useRouteDraft<{ orderId: string; shipmentId: string; openedRevision: number | undefined; sourceScopeKey: string; sourceEpoch: number } | null>(null);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
    };
  }, []);
  React.useEffect(() => {
    const prev = prevScopeRef.current;
    const isColdHydrate = !prev.workspaceId && !!curWorkspaceId && prev.userId === curUserId && prev.sessionKey === curSessionKey;
    const changed = prev.workspaceId !== curWorkspaceId || prev.userId !== curUserId || prev.sessionKey !== curSessionKey;
    prevScopeRef.current = { workspaceId: curWorkspaceId, userId: curUserId, sessionKey: curSessionKey };
    if (!changed || isColdHydrate) return;
    scopeEpochRef.current += 1;
    actionLock.current = null;
    setDialog(null);
    setDeparture(null);
    setDomesticInvoice(null);
    setEditing(null);
    setPacking(null);
    setResumeDraft(null);
    editor.open(null);
  }, [curWorkspaceId, curUserId, curSessionKey, setDialog, setDeparture, setDomesticInvoice, setEditing, setPacking, setResumeDraft, editor.open]);
  const visibleFailure = (failure && failure !== presentedError ? failure : '') || (error !== presentedError ? error : '');
  const full = useListDetailRoute();
  const [sectionTab, setSectionTab] = React.useState<'execution' | 'plans'>(route.section === 'plans' ? 'plans' : 'execution');
  const filterScopeKey = `${session.user?.id || 'anon'}:${workspace?.id || 'default'}`;
  const filterResetKey = `${session.sessionKey}:${filterScopeKey}`;
  const [domainChoice, setDomainChoice] = React.useState<Domain | null>(null);
  const [filterDraft, setFilterDraft] = React.useState<ShipmentsFilterDraft>(() => {
    const saved = readShipmentsFilters(filterScopeKey);
    return route.customerId && !route.section?.startsWith('order:') ? { ...saved, customerFilter: route.customerId } : saved;
  });
  const { stageFilter, flagFilter, customerFilter, factoryFilter, query } = filterDraft;
  const setStageFilter = React.useCallback((value: StageFilter) => setFilterDraft(prev => ({ ...prev, stageFilter: value })), []);
  const setFlagFilter = React.useCallback((value: FlagFilter) => setFilterDraft(prev => ({ ...prev, flagFilter: value })), []);
  const setCustomerFilter = React.useCallback((value: string) => setFilterDraft(prev => ({ ...prev, customerFilter: value })), []);
  const setFactoryFilter = React.useCallback((value: string) => setFilterDraft(prev => ({ ...prev, factoryFilter: value })), []);
  const setQuery = React.useCallback((value: string) => setFilterDraft(prev => ({ ...prev, query: value })), []);
  const prevFilterResetRef = React.useRef(filterResetKey);
  React.useEffect(() => {
    if (prevFilterResetRef.current !== filterResetKey) {
      prevFilterResetRef.current = filterResetKey;
      const saved = readShipmentsFilters(filterScopeKey);
      setFilterDraft(route.customerId && !route.section?.startsWith('order:') ? { ...saved, customerFilter: route.customerId } : saved);
    } else if (state && !loading && session.user?.id) {
      writeShipmentsFilters(filterScopeKey, filterDraft);
    }
  }, [filterResetKey, filterScopeKey, filterDraft, route.customerId, route.section, state, loading, session.user?.id]);
  const [picked, setPicked] = React.useState<string | null>(route.section === 'plans' ? null : route.id || null);
  const [drawer, setDrawer] = React.useState(route.section !== 'plans' && !!route.id);
  const prevRouteIdRef = React.useRef(route.id);
  React.useEffect(() => {
    const prevId = prevRouteIdRef.current;
    prevRouteIdRef.current = route.id;
    if (!route.id) {
      if (prevId) {
        setPicked(null);
        setDrawer(false);
      }
      return;
    }
    if (route.section === 'plans') {
      setSectionTab('plans');
      setDrawer(false);
      setPicked(null);
      setDomainChoice(null);
      return;
    }
    setPicked(route.id);
    setDrawer(true);
    setDomainChoice(null);
    setSectionTab('execution');
  }, [route.id, route.section]);
  React.useEffect(() => {
    if (route.section === 'plans') {
      setSectionTab('plans');
      setDrawer(false);
      setPicked(null);
      setDomainChoice(null);
    } else if (route.section?.startsWith('order:')) {
      setSectionTab('execution');
    }
  }, [route.section]);
  React.useEffect(() => {
    if (route.customerId && !route.section?.startsWith('order:')) setCustomerFilter(route.customerId);
  }, [route.customerId, route.section]);
  const day = today(), locked = saving || !!pending || !!pendingCreate;
  const canReadCustomers = session.hasPermission('relations:read');
  const displayCustomer = (raw?: string) => (canReadCustomers ? (raw || '') : (raw ? uiText('已隐藏') : ''));
  const shipmentIndex = React.useMemo(() => {
    const orderById = new Map<string, MistState['orders'][number]>();
    const orderLineById = new Map<string, MistState['orderLines'][number]>();
    const customerById = new Map<string, MistState['customers'][number]>();
    const productionById = new Map<string, MistState['productions'][number]>();
    const activeProductionsByLineId = new Map<string, MistState['productions'][number][]>();
    const activePurchasesByLineId = new Map<string, MistState['fulfillment']['purchases'][number][]>();
    const shipmentById = new Map<string, FulfillmentShipment>();
    const shipmentDerivedById = new Map<string, ShipmentDerived>();
    const domainPlansCount: Record<Domain, number> = { garment: 0, fabric: 0 };
    if (!state) {
      return {
        all: [] as FulfillmentShipment[],
        hiddenShipNames: [] as string[],
        orderById, orderLineById, customerById, productionById,
        activeProductionsByLineId, shipmentById, shipmentDerivedById, domainPlansCount,
      };
    }
    for (const o of state.orders) {
      if (!orderById.has(o.id)) orderById.set(o.id, o);
    }
    for (const l of state.orderLines) {
      if (!orderLineById.has(l.id)) orderLineById.set(l.id, l);
    }
    for (const c of state.customers) {
      if (!customerById.has(c.id)) customerById.set(c.id, c);
    }
    for (const p of state.productions) {
      if (!productionById.has(p.id)) productionById.set(p.id, p);
      if (!p.closed) {
        const list = activeProductionsByLineId.get(p.lineId);
        if (list) list.push(p);
        else activeProductionsByLineId.set(p.lineId, [p]);
      }
    }
    for (const po of state.fulfillment.purchases) {
      if (po.state === 'cancelled') continue;
      const list = activePurchasesByLineId.get(po.lineId);
      if (list) list.push(po);
      else activePurchasesByLineId.set(po.lineId, [po]);
    }
    const packingShipmentIds = new Set<string>();
    const packingQtyByShipmentLineProd = new Map<string, number>();
    for (const row of state.fulfillment.packing) {
      packingShipmentIds.add(row.shipmentId);
      const key = `${row.shipmentId}\0${row.lineId}\0${row.productionId ?? '\u0001'}`;
      addToMap(packingQtyByShipmentLineProd, key, row.quantity);
    }
    const nonVoidDocShipmentIds = new Set<string>();
    for (const doc of state.fulfillment.documents) {
      if (doc.status !== 'void') nonVoidDocShipmentIds.add(doc.shipmentId);
    }
    const customsByShipmentId = new Map<string, MistState['fulfillment']['customs']>();
    const nonDraftCustomsShipmentIds = new Set<string>();
    for (const c of state.fulfillment.customs) {
      const list = customsByShipmentId.get(c.shipmentId);
      if (list) list.push(c);
      else customsByShipmentId.set(c.shipmentId, [c]);
      if (c.status !== 'draft') nonDraftCustomsShipmentIds.add(c.shipmentId);
    }
    for (const plan of readShippingPlans(state)) {
      if (plan.state !== 'cancelled') domainPlansCount[plan.domain] += 1;
    }
    const all = state.fulfillment.shipments;
    const hiddenShipNames = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms);
    const stripShipSearch = (raw?: string) =>
      stripHiddenCounterpartyNames(raw, hiddenShipNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers });
    const safePlaceForSearch = (raw?: string) => {
      if (!raw) return '';
      if (!canReadSuppliers) {
        const masked = maskSupplierLocation(raw, state, false);
        if (masked === uiText('已隐藏') || masked === '已隐藏') return '';
        return stripShipSearch(masked);
      }
      return stripShipSearch(raw);
    };
    const cleanFactory = (raw?: string) => (canReadSuppliers && raw && raw !== '已隐藏' ? raw : '');
    for (const s of all) {
      if (!shipmentById.has(s.id)) shipmentById.set(s.id, s);
      const domestic = s.tradeScope === 'domestic'
        ? true
        : s.tradeScope === 'export'
          ? false
          : s.lines.some(line => isDomesticOrder(orderById.get(line.orderId)));
      const hasPacking = packingShipmentIds.has(s.id);
      const customs = customsByShipmentId.get(s.id) ?? [];
      let stage: Stage;
      if (s.state === 'cancelled') stage = 'cancelled';
      else if (s.state === 'departed') stage = 'departed';
      else if (s.state === 'ready') stage = s.documentsSentAt || domestic ? 'departure' : 'business';
      else if (s.handoff) stage = s.returned ? 'returned' : s.accepted ? 'logistics' : 'intake';
      else {
        const touched = !!s.booking || hasPacking || nonVoidDocShipmentIds.has(s.id) || customs.length > 0;
        stage = touched ? 'logistics' : 'intake';
      }
      let hasGarmentBreakdown = false;
      let hasMultiColorFabric = false;
      const factorySet = new Set<string>();
      const orderIdSet = new Set<string>();
      const sourceLabels: string[] = [];
      let linesMatched = s.lines.length > 0;
      for (const line of s.lines) {
        orderIdSet.add(line.orderId);
        const order = orderById.get(line.orderId);
        const orderLine = orderLineById.get(line.lineId);
        const bd = (orderLine as (typeof orderLine & { breakdown?: { kind?: string; rows?: unknown[] } }) | undefined)?.breakdown;
        if (bd?.kind === 'garment') hasGarmentBreakdown = true;
        if (bd?.kind === 'fabric' && Array.isArray(bd.rows) && bd.rows.length > 1) hasMultiColorFabric = true;
        if (linesMatched) {
          const packedQty = round(mapNumber(packingQtyByShipmentLineProd, `${s.id}\0${line.lineId}\0${line.productionId ?? '\u0001'}`));
          if (packedQty !== line.quantity) linesMatched = false;
        }
        if (line.productionId) {
          const prod = productionById.get(line.productionId);
          const fName = cleanFactory(prod?.factory);
          if (fName) factorySet.add(fName);
        } else {
          const prods = activeProductionsByLineId.get(line.lineId);
          if (prods) for (const prod of prods) {
            const fName = cleanFactory(prod.factory);
            if (fName) factorySet.add(fName);
          }
        }
        const pos = activePurchasesByLineId.get(line.lineId);
        if (pos) for (const po of pos) {
          const sName = cleanFactory(po.supplier);
          if (sName) factorySet.add(sName);
        }
        const orderCode = order?.code || line.orderId;
        const lineStyle = orderLine?.style || line.lineId;
        sourceLabels.push([orderCode, lineStyle].filter(Boolean).join(' · '));
      }
      const needsFabricColorCheck = s.domain === 'fabric' && s.state !== 'departed' && !nonDraftCustomsShipmentIds.has(s.id) && hasMultiColorFabric;
      let packingBlocker = '';
      if (needsFabricColorCheck && s.packingColorVersion !== 1 && hasPacking) {
        packingBlocker = '请先核对每件面料的颜色';
      } else if (hasGarmentBreakdown || needsFabricColorCheck || s.packingDetailVersion === 2 || s.packingColorVersion === 1) {
        packingBlocker = packingBreakdownBlocker(state, {
          ...s,
          ...(hasGarmentBreakdown ? { packingDetailVersion: 2 as const } : {}),
          ...(needsFabricColorCheck ? { packingColorVersion: 1 as const } : {}),
        });
      }
      const isPackingMatched = !packingBlocker && linesMatched;
      const flags: Array<{ key: 'overdue' | 'packing'; label: string }> = [];
      let hasOverdue = false;
      let hasPackingFlag = false;
      if (!s.hiddenCount && stage !== 'departed' && stage !== 'cancelled') {
        if (s.plannedDate && s.plannedDate < day) {
          flags.push({ key: 'overdue', label: domestic ? '计划发货日已过' : '计划出运日已过' });
          hasOverdue = true;
        }
        if (hasPacking && !isPackingMatched) {
          flags.push({ key: 'packing', label: packingBlocker ? '装箱明细待核对' : '装箱与计划不符' });
          hasPackingFlag = true;
        }
      }
      const factories = [...factorySet];
      const orderIds = [...orderIdSet];
      const orderCodes = orderIds.map(id => orderById.get(id)?.code || '订单不可用');
      const searchText = `${s.code} ${canReadCustomers ? `${s.customer} ${safePlaceForSearch(s.consignee)}` : ''} ${safePlaceForSearch(s.portOfLoading)} ${safePlaceForSearch(s.portOfDischarge)} ${s.booking} ${s.requestedBy} ${factories.join(' ')} ${sourceLabels.map(stripShipSearch).join(' ')} ${stripShipSearch(s.note)}`.toLowerCase();
      shipmentDerivedById.set(s.id, {
        stage,
        domestic,
        hasPacking,
        packingBlocker,
        packingMatched: isPackingMatched,
        flags,
        hasOverdue,
        hasPackingFlag,
        hasAnyFlag: flags.length > 0,
        factories,
        factorySet,
        orderIds,
        orderCodes,
        customs,
        searchText,
      });
    }
    return {
      all,
      hiddenShipNames,
      orderById, orderLineById, customerById, productionById,
      activeProductionsByLineId, shipmentById, shipmentDerivedById, domainPlansCount,
    };
  }, [state, day, canReadSuppliers, canReadCustomers]);
  const hasOrderContext = route.section?.startsWith('order:') === true, sourceOrderId = hasOrderContext ? route.section!.slice(6) : undefined;
  const incomingOrder = sourceOrderId ? shipmentIndex.orderById.get(sourceOrderId) : undefined;
  const sourceOrder = incomingOrder && (!route.customerId || incomingOrder.customerId === route.customerId) ? incomingOrder : undefined;
  const invalidSource = hasOrderContext && !!state && !sourceOrder;
  const business = session.hasPermission('orders:write'), canLogisticsPlan = session.hasPermission('logistics:handle'), logistics = session.hasPermission('shipments:write') && canLogisticsPlan, canDocs = session.hasPermission('customs:write'), canSampleWrite = session.hasPermission('products:write'), canInvoiceWrite = session.hasPermission('invoices:write'), warehouse = session.hasPermission('inventory:write'), me = session.user?.id || '';
  const dialogPermRef = React.useRef<'business' | 'logistics' | 'docs' | 'sample' | 'warehouse' | null>(null);
  const openDialog = (perm: NonNullable<typeof dialogPermRef.current>, spec: ModuleEditorSpec) => {
    dialogPermRef.current = perm;
    setDialog(spec);
  };
  const closeDialog = () => {
    dialogPermRef.current = null;
    setDialog(null);
  };
  React.useEffect(() => {
    if (saving) return;
    if (packing && !logistics) {
      setPacking(null);
    }
    if (departure && !logistics) {
      setDeparture(null);
    }
    if (domesticInvoice && !canInvoiceWrite) {
      setDomesticInvoice(null);
    }
    if (editor.spec && !business) {
      editor.open(null);
    }
    const perm = dialogPermRef.current;
    if (dialog && perm) {
      const allowed = perm === 'business' ? business
        : perm === 'logistics' ? logistics
        : perm === 'docs' ? canDocs
        : perm === 'sample' ? canSampleWrite
        : warehouse;
      if (!allowed) {
        dialogPermRef.current = null;
        setDialog(null);
      }
    }
  }, [saving, packing, departure, domesticInvoice, editor.spec, editor.open, dialog, business, logistics, canDocs, canSampleWrite, canInvoiceWrite, warehouse, setPacking, setDeparture, setDomesticInvoice, setDialog]);
  const canOpenView = (view: AppView) => session.canAccessView ? session.canAccessView(view) : true;
  const canReadDocuments = canOpenView(AppView.DocumentCenter), canReadCustoms = canOpenView(AppView.Customs), canReadSamples = canOpenView(AppView.Samples), canReadFinance = canOpenView(AppView.PaymentVouchers), canReadOrders = canOpenView(AppView.Orders), canReadInventory = canOpenView(AppView.Inventory), canReadInvoices = session.hasPermission('invoices:read') && canOpenView(AppView.Invoices);
  const scopedData = React.useMemo(() => {
    const scoped: FulfillmentShipment[] = [];
    const scopedById = new Map<string, FulfillmentShipment>();
    const domainCounts: Record<Domain, number> = { garment: 0, fabric: 0 };
    for (const shipment of shipmentIndex.all) {
      if (hasOrderContext && (!sourceOrder || shipment.customerId !== sourceOrder.customerId || !shipment.lines.some(line => line.orderId === sourceOrder.id))) {
        continue;
      }
      scoped.push(shipment);
      if (!scopedById.has(shipment.id)) scopedById.set(shipment.id, shipment);
      domainCounts[shipment.domain] += 1;
    }
    return { scoped, scopedById, domainCounts };
  }, [shipmentIndex.all, hasOrderContext, sourceOrder]);
  const routed = route.id && route.section !== 'plans' ? shipmentIndex.shipmentById.get(route.id) : undefined;
  const routedPlan = route.id && route.section === 'plans' && state ? readShippingPlans(state).find(p => p.id === route.id) : undefined;
  const routedLineOrder = !hasOrderContext && route.orderLineId
    ? shipmentIndex.orderById.get(shipmentIndex.orderLineById.get(route.orderLineId)?.orderId || '')
    : undefined;
  const domain: Domain = domainChoice || routed?.domain || routedPlan?.domain || (sourceOrder?.type as Domain | undefined) || (routedLineOrder?.type as Domain | undefined) || preferredDomain({ userId: session.user?.id, workspaceId: workspace?.id, state }) || (scopedData.domainCounts.garment > 0 || scopedData.domainCounts.fabric === 0 ? 'garment' : 'fabric');
  const domainData = React.useMemo(() => {
    const domainRows = hasOrderContext ? scopedData.scoped : scopedData.scoped.filter(s => s.domain === domain);
    let activeExecutionCount = 0;
    for (const s of domainRows) if (s.state !== 'cancelled') activeExecutionCount += 1;
    return { domainRows, activeExecutionCount };
  }, [scopedData.scoped, hasOrderContext, domain]);
  const domainRows = domainData.domainRows;
  const customerOptions = React.useMemo(() => {
    if (!canReadCustomers) return [{ value: 'all', label: '全部客户' }];
    const map = new Map<string, string>();
    for (const s of domainRows) if (s.customerId) map.set(s.customerId, s.customer);
    if (customerFilter !== 'all' && !map.has(customerFilter)) {
      const c = shipmentIndex.customerById.get(customerFilter);
      if (c) map.set(c.id, c.name);
    }
    return [{ value: 'all', label: '全部客户' }, ...[...map.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label, preserveLabel: true }))];
  }, [domainRows, customerFilter, shipmentIndex.customerById, canReadCustomers]);
  const factoryOptions = React.useMemo(() => {
    const names = new Set<string>();
    for (const s of domainRows) {
      const derived = shipmentIndex.shipmentDerivedById.get(s.id);
      if (derived) for (const f of derived.factories) names.add(f);
    }
    return [{ value: 'all', label: '全部工厂' }, ...[...names].sort().map(name => ({ value: name, label: name, preserveLabel: true }))];
  }, [domainRows, shipmentIndex.shipmentDerivedById]);
  const domainPlansCount = shipmentIndex.domainPlansCount[domain];
  const needle = query.trim().toLowerCase();
  React.useEffect(() => {
    if (!canReadCustomers && customerFilter !== 'all') setCustomerFilter('all');
  }, [canReadCustomers, customerFilter]);
  React.useEffect(() => {
    if (!canReadSuppliers && factoryFilter !== 'all') setFactoryFilter('all');
  }, [canReadSuppliers, factoryFilter]);
  const searched = React.useMemo(() => {
    if (!state) return [] as FulfillmentShipment[];
    return domainRows.filter(s => {
      if (!hasOrderContext && canReadCustomers && customerFilter !== 'all' && s.customerId !== customerFilter) return false;
      const derived = shipmentIndex.shipmentDerivedById.get(s.id);
      if (!derived) return false;
      if (!hasOrderContext && canReadSuppliers && factoryFilter !== 'all' && !derived.factorySet.has(factoryFilter)) return false;
      if (needle && !derived.searchText.includes(needle)) return false;
      if (flagFilter !== 'all') {
        if (flagFilter === 'mine') {
          if (s.requesterId !== me) return false;
        } else if (flagFilter === 'overdue') {
          if (!derived.hasOverdue) return false;
        } else if (!derived.hasPackingFlag) {
          return false;
        }
      }
      return true;
    });
  }, [state, domainRows, hasOrderContext, canReadCustomers, canReadSuppliers, customerFilter, factoryFilter, needle, flagFilter, me, shipmentIndex.shipmentDerivedById]);
  const stageCounts = React.useMemo(() => {
    const counts: Record<StageFilter, number> = {
      all: 0, intake: 0, returned: 0, logistics: 0, business: 0, departure: 0, departed: 0, cancelled: 0,
    };
    for (const s of searched) {
      const derived = shipmentIndex.shipmentDerivedById.get(s.id);
      if (!derived) continue;
      if (s.hiddenCount) {
        if (s.state !== 'cancelled') counts.all += 1;
      } else {
        counts[derived.stage] += 1;
        if (derived.stage !== 'cancelled') counts.all += 1;
      }
    }
    return counts;
  }, [searched, shipmentIndex.shipmentDerivedById]);
  const rows = React.useMemo(() => {
    if (!state) return [] as FulfillmentShipment[];
    return searched
      .filter(s => {
        const derived = shipmentIndex.shipmentDerivedById.get(s.id);
        if (!derived) return false;
        return stageFilter === 'all'
          ? (s.hiddenCount ? s.state !== 'cancelled' : derived.stage !== 'cancelled')
          : !s.hiddenCount && derived.stage === stageFilter;
      })
      .sort((a, b) => {
        const da = shipmentIndex.shipmentDerivedById.get(a.id);
        const db = shipmentIndex.shipmentDerivedById.get(b.id);
        return Number(Boolean(db?.hasAnyFlag)) - Number(Boolean(da?.hasAnyFlag))
          || STAGE_ORDER[da?.stage ?? 'intake'] - STAGE_ORDER[db?.stage ?? 'intake']
          || (a.plannedDate || '9').localeCompare(b.plannedDate || '9');
      });
  }, [state, searched, stageFilter, shipmentIndex.shipmentDerivedById]);
  const selected = picked ? scopedData.scopedById.get(picked) : undefined;
  const [page, setPage] = React.useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pageFilterKey = JSON.stringify([filterScopeKey, domain, sectionTab, stageFilter, flagFilter, customerFilter, factoryFilter, query, route.section ?? '']);
  const prevPageFilterKeyRef = React.useRef(pageFilterKey);
  React.useEffect(() => {
    if (prevPageFilterKeyRef.current !== pageFilterKey) {
      prevPageFilterKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const currentPage = Math.min(page, pages);
  const pagedRows = React.useMemo(() => rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE), [rows, currentPage]);
  const parentRegisterGuard = React.useContext(PageNavigationGuardContext);
  const planChildGuardsRef = React.useRef<PageNavigationGuard[]>([]);
  const registerPlanChildGuard = React.useCallback((guard: PageNavigationGuard) => {
    planChildGuardsRef.current.push(guard);
    const unregisterParent = parentRegisterGuard?.(guard);
    return () => {
      planChildGuardsRef.current = planChildGuardsRef.current.filter(g => g !== guard);
      unregisterParent?.();
    };
  }, [parentRegisterGuard]);
  const guardPlanChildLeave = React.useCallback((proceed: () => void) => {
    for (let i = planChildGuardsRef.current.length - 1; i >= 0; i--) {
      const g = planChildGuardsRef.current[i]!;
      if (!g.isActive || g.isActive()) { g(proceed); return; }
    }
    proceed();
  }, []);
  // 新建出运时就地补登合同收货条款，登记后回到同一来源继续。
  if (editor.spec) return editor.view;

  const pick = (s: FulfillmentShipment) => { setPicked(s.id); setDrawer(true); const { view, id: _id, ...target } = route; go(view, s.id, target, { keepScroll: true }); };
  const changeDomain = (value: Domain) => { if (value === domain) return; guardPlanChildLeave(() => { setDomainChoice(value); rememberPreferredDomain(value, { userId: session.user?.id, workspaceId: workspace?.id }); setStageFilter('all'); setCustomerFilter('all'); setFactoryFilter('all'); setPicked(null); }); };
  const convertPlanToShipment = (planDraft: ShippingPlanConvertDraft) => {
    if (!state) return;
    const firstOrder = planDraft.lines[0]?.orderId ? shipmentIndex.orderById.get(planDraft.lines[0].orderId) : undefined;
    const transportDefaults = contractTransportDefaults(firstOrder, 'FOB');
    const editorLines: ShipmentEditorLine[] = planDraft.lines.map(line => {
      const branches = shipmentIndex.activeProductionsByLineId.get(line.lineId) || [];
      const prodId = line.productionId || (branches.length === 1 ? branches[0].id : undefined);
      const source = prodId
        ? `production:${prodId}`
        : directFabricFinishedCapacity(state, line.lineId) > 0
          ? `line:${line.lineId}`
          : branches[0]
            ? `production:${branches[0].id}`
            : '';
      const effectiveProdId = source.startsWith('production:') ? source.slice('production:'.length) : undefined;
      const matchingLots = source
        ? (workspace?.shipmentStockOptions || []).filter(
            st => st.lineId === line.lineId && (st.productionId ?? undefined) === effectiveProdId,
          )
        : [];
      const dispatchSource = source ? uniqueDispatchSource(!!effectiveProdId, matchingLots) : '';
      return { source, quantity: line.quantity, factoryConfirmedAt: today(), dispatchSource };
    });
    setResumeDraft({
      step: 0,
      shippingPlanId: planDraft.shippingPlanId,
      lines: editorLines.length ? editorLines : [blankShipmentLine()],
      form: {
        consignee: planDraft.consignee,
        ...(planDraft.mode ? { mode: planDraft.mode } : {}),
        portOfLoading: transportDefaults.portOfLoading,
        portOfDischarge: isDomesticOrder(firstOrder) ? '' : (planDraft.portOfDischarge || transportDefaults.portOfDischarge),
        incoterm: transportDefaults.incoterm,
        plannedDate: planDraft.plannedDate,
        booking: '',
        note: planDraft.note,
      },
    });
    setEditing('new');
  };
  const act = async (work: () => Promise<unknown>, done?: string) => {
    if (actionLock.current) return;
    const token = Symbol('shipments-action');
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    const isCurrent = () => mountedRef.current && liveSource.current.scopeKey === boundScopeKey && scopeEpochRef.current === boundEpoch;
    actionLock.current = token;
    setFailure('');
    try {
      await work();
      if (isCurrent() && done) toast(done);
    } catch (e) {
      if (isCurrent()) setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      if (actionLock.current === token) actionLock.current = null;
    }
  };
  type ShipmentRevisionBox = ReturnType<typeof revLock.capture>;
  const captureShipmentRevisionBox = (): ShipmentRevisionBox => revLock.capture();
  const runLockedAt = async (
    command: MistCommand,
    openedRevision: number | undefined | ShipmentRevisionBox,
    boundScopeKey: string,
    boundEpoch: number,
  ) => {
    if (liveSource.current.scopeKey !== boundScopeKey || scopeEpochRef.current !== boundEpoch) {
      throw new Error('出运资料或工作区已切换，请重新打开后核对');
    }
    const isSnap = typeof openedRevision === 'object' && openedRevision !== null;
    const rawRev: number | undefined = isSnap ? openedRevision.expectedRevision : openedRevision;
    const lockSnap = isSnap ? openedRevision : revLock.capture();
    const targetRev = revLock.resolveRevision(rawRev);
    try {
      const receipt = await runWithRevision(run, command, targetRev);
      if (
        mountedRef.current &&
        liveSource.current.scopeKey === boundScopeKey &&
        scopeEpochRef.current === boundEpoch &&
        (receipt as { revision?: unknown } | undefined)?.revision !== undefined
      ) {
        revLock.recordReceipt(targetRev, receipt, lockSnap.scope, lockSnap.epoch);
      }
      return receipt;
    } catch (err) {
      if (
        mountedRef.current &&
        liveSource.current.scopeKey === boundScopeKey &&
        scopeEpochRef.current === boundEpoch &&
        isRevisionConflictError(err)
      ) {
        const refreshed = readLiveShipmentRevision();
        revLock.refreshOnConflict(lockSnap, err, refreshed);
      }
      throw err;
    }
  };
  const submitDomesticInvoice = async (command: Parameters<typeof run>[0]) => {
    if (!domesticInvoice) return;
    const { openedRevision, sourceScopeKey, sourceEpoch } = domesticInvoice;
    try {
      await runLockedAt(command, openedRevision, sourceScopeKey, sourceEpoch);
    } catch (err) {
      if (
        mountedRef.current &&
        liveSource.current.scopeKey === sourceScopeKey &&
        scopeEpochRef.current === sourceEpoch &&
        isRevisionConflictError(err)
      ) {
        const refreshed = readLiveShipmentRevision();
        if (refreshed !== undefined) {
          setDomesticInvoice(cur =>
            cur && cur.sourceScopeKey === sourceScopeKey && cur.sourceEpoch === sourceEpoch
              ? { ...cur, openedRevision: refreshed }
              : cur,
          );
        }
      }
      throw err;
    }
    if (mountedRef.current && liveSource.current.scopeKey === sourceScopeKey && scopeEpochRef.current === sourceEpoch) {
      toast('国内含税发票已开具，待财务确认应收');
      setDomesticInvoice(null);
    }
  };
  const termsSpec = (orderId?:string, presetMode?:FulfillmentShipment['mode']): ModuleEditorSpec => {
    const sourceWorkspaceId = workspace?.id;
    const sourceScopeKey = liveSource.current.scopeKey;
    const sourceEpoch = scopeEpochRef.current;
    const revSnap = revLock.capture();
    const initialId = orderId || sourceOrder?.id || '';
    const initialOrder = state?.orders.find(row => row.id === initialId);
    const initialDomestic = isDomesticOrder(initialOrder);
    const isDomById = (id: string) => isDomesticOrder(state?.orders.find(row => row.id === id));
    const exportModeOptions = [{ value: 'sea', label: '海运' }, { value: 'air', label: '空运' }];
    const domesticModeOptions = [{ value: 'domestic', label: '国内物流直发' }, { value: 'land', label: '汽运 / 陆运' }, { value: 'air', label: '国内空运' }, { value: 'sea', label: '国内水运' }];
    return {
    title: initialDomestic ? '核对国内合同收货与分批条款' : '核对来源合同收货与分批条款',
    sections:[{id:'terms',label:'合同收货与分批条款',fields:['orderId',...(canReadCustomers?['consignee']:[]),'consigneePerShipment','partialRule','mode','confirmedAt','evidence']}],
    fields:[
      field('orderId','来源订单','select',true,[emptyOption,...(state?.orders || [])
        .filter(order => (order.id === orderId || (!!state && isOrderWritableInScope(order, state, workspace?.access, me))) && (hasOrderContext
          ? order.id === sourceOrder?.id || order.id === orderId
          : order.id === orderId || !['履约完成','已取消','已作废'].includes(order.state)))
        .map(order => ({value:order.id,label:order.code}))]),
      ...(canReadCustomers ? [field('consignee','合同收货方')] : []),
      field('consigneePerShipment','允许每票出运单独指定收货方（如指定成衣厂）','checkbox',false),
      field('partialRule','分批条款','select',true,[
        emptyOption,
        {value:'allowed',label:'允许分批'},
        {value:'line',label:'同一条目须一票发齐'},
        {value:'order',label:'整个订单须一票发齐'},
      ]),
      {
        ...field('mode', initialDomestic ? '国内交付方式' : '约定运输方式', 'select', true, initialDomestic ? domesticModeOptions : exportModeOptions),
        optionsOf: values => isDomById(String(values.orderId || '')) ? domesticModeOptions : exportModeOptions,
      },
      field('confirmedAt','条款核实日','date'),
      field('evidence', initialDomestic ? '合同 / 订单依据' : '合同 / 信用证依据','textarea'),
    ],
    derive: (key, value) => {
      if (key !== 'orderId') return {};
      const nextId = String(value || '');
      const saved = state?.fulfillment.shippingTerms.find(row => row.orderId === nextId);
      const nextOrder = state?.orders.find(row => row.id === nextId);
      const nextDomestic = isDomesticOrder(nextOrder);
      return {
        mode: saved?.mode || (nextDomestic ? 'domestic' : 'sea'),
      };
    },
    initialValues:(() => {
      const id = initialId;
      const order = initialOrder;
      const contract = order?.governance?.contract;
      const saved = state?.fulfillment.shippingTerms.find(row => row.orderId === id);
      return {
        orderId:id,
        consignee: saved?.consignee ? (canReadCustomers ? saved.consignee : '') : (contract?.kind === 'internal' ? contract.receiver || '' : (canReadCustomers ? order?.customer || '' : '')),
        consigneePerShipment:!!saved?.consigneePerShipment,
        partialRule:!saved ? '' : saved.partialAllowed ? 'allowed' : saved.partialScope || 'line',
        mode:saved?.mode || (initialDomestic ? 'domestic' : (presetMode && ['sea','air'].includes(presetMode) ? presetMode : 'sea')),
        confirmedAt:saved?.confirmedAt || today(),
        evidence:saved?.evidence || (contract?.kind === 'external' && contract.poNumber ? `客户 PO ${contract.poNumber}` : ''),
      };
    })(),
    submit: async values => {
      const checked = liveSource.current;
      const checkedRevision = revLock.resolveRevision(readLiveShipmentRevision()) ?? readLiveShipmentRevision();
      const orderId = text(values,'orderId');
      if (!checked.state || !checked.workspaceId || checkedRevision === undefined) throw new Error('出运资料未读取，请重新打开后核对');
      if (checked.workspaceId !== sourceWorkspaceId || checked.scopeKey !== sourceScopeKey || scopeEpochRef.current !== sourceEpoch || shippingContractBasis(checked.state,orderId) !== shippingContractBasis(state,orderId)) throw new Error('合同来源已更新，请重新打开后核对');
      const partialRule = text(values,'partialRule');
      const chosenMode = text(values,'mode') as FulfillmentShipment['mode'];
      const savedTerms = checked.state.fulfillment.shippingTerms.find(row => row.orderId === orderId);
      const targetOrder = checked.state.orders.find(row => row.id === orderId);
      const resolvedConsignee = canReadCustomers
        ? text(values, 'consignee')
        : (savedTerms?.consignee || (targetOrder?.governance?.contract?.kind === 'internal' ? targetOrder.governance.contract.receiver || '' : ''));
      if (!resolvedConsignee) throw new Error('维护合同收货方需要客户查看权限');
      const confirmedAt = text(values, 'confirmedAt').trim();
      if (confirmedAt && !isCalendarDay(confirmedAt)) throw new Error('条款确认日期格式无效');
      const res = await run({type:'fulfillment.shipments.sourceTerms',payload:{
        orderId,consignee:resolvedConsignee,
        ...(values.consigneePerShipment ? {consigneePerShipment:true} : {}),
        partialAllowed:partialRule === 'allowed',
        ...(partialRule === 'line' || partialRule === 'order' ? {partialScope:partialRule} : {}),
        mode:chosenMode,confirmedAt,evidence:text(values,'evidence'),
      }},{expectedRevision:checkedRevision});
      if (mountedRef.current && liveSource.current.scopeKey === sourceScopeKey && scopeEpochRef.current === sourceEpoch) {
        if ((res as { revision?: unknown } | undefined)?.revision !== undefined) revLock.recordReceipt(checkedRevision, res, revSnap.scope, revSnap.epoch);
        setResumeDraft(prev => prev ? { ...prev, form: { ...prev.form, mode: chosenMode } } : prev);
      }
      return res;
    },
  };
  };
  const shipmentHiddenNames = shipmentIndex.hiddenShipNames;
  const maskShipmentText = (raw?: string) => (raw && shipmentHiddenNames.length ? replaceHiddenCounterpartyNames(raw, shipmentHiddenNames, uiText('已隐藏')) : (raw || ''));
  const displayShipmentConsignee = (raw?: string) => {
    if (!raw) return '';
    if (!canReadCustomers) return uiText('已隐藏');
    if (canReadSuppliers) return maskShipmentText(raw);
    const loc = maskSupplierLocation(raw, state, false);
    return loc === uiText('已隐藏') || loc === '已隐藏' ? loc : maskShipmentText(loc);
  };
  const displayShipmentPort = (raw?: string) => {
    if (!raw) return '';
    if (canReadSuppliers) return maskShipmentText(raw);
    const loc = maskSupplierLocation(raw, state, false);
    return loc === uiText('已隐藏') || loc === '已隐藏' ? loc : maskShipmentText(loc);
  };
  if (editing) return <ShipmentEditor key={`${scopeKey}:${editing === 'new' ? 'new' : editing.id}`} shipment={editing === 'new' ? undefined : editing} initialDraft={editing === 'new' ? resumeDraft??undefined : undefined} onCheckTerms={editing === 'new' && business ? (orderId, draft) => { setResumeDraft(draft); editor.open(termsSpec(orderId, draft.form.mode)); } : undefined} onClose={() => { setResumeDraft(null); setEditing(null); }} />;
  if (packing) return <PackingEditor key={`${scopeKey}:${packing.id}`} shipment={packing} onClose={() => setPacking(null)} />;
  // sup41/42/43/mar34：运输与集装箱、唛头、改订舱费用；货代可从关系智库的代理选（排除已冻结及关联停用/暂停供应商的代理）。
  const canReadForwarder = canReadCustomers && canReadSuppliers;
  const displayForwarder = (raw?: string) => (canReadForwarder ? (raw || '') : (raw ? uiText('已隐藏') : ''));
  const isForwarderRelationSelectable = (
    liveState: MistState | null | undefined,
    r: MistState['market']['relations'][number] | undefined,
    liveCanReadSuppliers = canReadSuppliers,
    curDay = today(),
  ): boolean => {
    if (!liveState || !r || r.category !== 'Agent' || r.status !== 'active' || r.hold) return false;
    if (r.supplierId) {
      if (!liveCanReadSuppliers) return false;
      const sup = (liveState.market.suppliers || []).find(item => item.id === r.supplierId);
      if (!sup || supplierUnavailableReason(sup, curDay)) return false;
      if (relationHoldReason(liveState, { supplierId: r.supplierId })) return false;
      if (supplierRelationArchivedReason(liveState, r.supplierId)) return false;
    }
    return true;
  };
  const forwarders = !canReadCustomers ? [] : (state?.market.relations || []).filter(r => isForwarderRelationSelectable(state, r)).map(r => ({ value: r.id, label: r.name }));
  const containersText = (s: FulfillmentShipment) => (s.transport?.containers || []).map(c => [c.type, c.number, c.seal].join(' ')).join('\n');
  const parseContainers = (v: string) => v.split(/\n+/).map(l => l.trim()).filter(Boolean).map(l => { const [type = '', number = '', seal = ''] = l.split(/\s+/); return { type, number, seal }; });
  const assertShipmentInstant = (raw: string, label: string, opts?: { min?: string; minLabel?: string; max?: string; maxLabel?: string }): string => {
    const trimmed = raw.trim();
    if (parseStrictBusinessInstant(trimmed) === null) throw new Error(`请填写有效的${label}`);
    const iso = businessInputInstant(trimmed);
    const ms = parseStrictBusinessInstant(iso);
    if (ms === null) throw new Error(`请填写有效的${label}`);
    if (ms > businessNow().getTime() + 5 * 60 * 1000) throw new Error(`${label}不能晚于当前时间`);
    if (opts?.min) {
      const minMs = Date.parse(opts.min);
      if (Number.isFinite(minMs) && ms < minMs) throw new Error(`${label}不能早于${opts.minLabel || '前置节点时间'}`);
    }
    if (opts?.max) {
      const maxMs = Date.parse(opts.max);
      if (Number.isFinite(maxMs) && ms > maxMs) throw new Error(`${label}不能晚于${opts.maxLabel || '后续节点时间'}`);
    }
    return iso;
  };
  const transportSpec = (s: FulfillmentShipment): ModuleEditorSpec => {
    const baseline=transportFingerprint(s),sourceWorkspaceId=workspace?.id,sourceScopeKey=liveSource.current.scopeKey,sourceEpoch=scopeEpochRef.current,revSnap=revLock.capture(),dom=!!state&&isDomesticShipment(state,s),sea=s.mode==='sea';
    const noteHasHidden = Boolean(s.note && shipmentHiddenNames.length > 0 && replaceHiddenCounterpartyNames(s.note, shipmentHiddenNames, '__HIDDEN__') !== s.note);
    const buildForwarderOptions = () => {
      const liveState = liveSource.current.state ?? state;
      const liveSession = sessionRef.current;
      const liveCanCust = liveSession.hasPermission('relations:read');
      const liveCanSup = liveSession.hasPermission('suppliers:read');
      const liveCanFwd = liveCanCust && liveCanSup;
      const curDay = today();
      const liveOpts = !liveCanCust ? [] : (liveState?.market.relations || []).filter(r => isForwarderRelationSelectable(liveState, r, liveCanSup, curDay)).map(r => ({ value: r.id, label: r.name, preserveLabel: true }));
      const preserved = s.transport?.forwarderRelationId && !liveOpts.some(f => f.value === s.transport?.forwarderRelationId)
        ? [{ value: s.transport.forwarderRelationId, label: liveCanFwd ? (liveState?.market.relations.find(r => r.id === s.transport?.forwarderRelationId)?.name || uiText('已隐藏')) : uiText('已隐藏'), preserveLabel: true }]
        : [];
      return [{ value: '', label: '手填' }, ...preserved, ...liveOpts];
    };
    return { title: dom ? '更新国内物流安排' : '更新运输安排',
    sections: dom
      ? [{ id: 'book', label: '国内物流', fields: ['booking', 'plannedDate', 'vessel', 'forwarder', 'etd', 'eta', 'note'] }]
      : [{ id: 'book', label: '订舱', fields: ['booking', 'plannedDate', 'note', 'changeFee', 'changeFeeCurrency'] }, { id: 'vessel', label: sea?'船期与货代':'航班与货代', fields: ['vessel', 'voyage', 'etd', 'eta', 'cutoff', 'forwarderRelationId', 'forwarder'] }, { id: 'box', label: sea?'集装箱与唛头':s.transport?.containers?.length?'容器与唛头':'唛头', fields: ['containers', 'mainMark', 'sideMark'] }],
    fields: dom
      ? [field('booking', '快递 / 车牌单号', 'text', false), field('plannedDate', '计划发货日', 'date', false), field('forwarder', '国内承运方 / 快递', 'text', false), field('vessel', '车牌 / 物流方式', 'text', false), field('etd', '预计发货日', 'date', false), field('eta', '预计到达日', 'date', false), { ...field('note', '国内物流说明', 'textarea', false), ...(noteHasHidden ? { readonly: true } : {}) }]
      : [field('booking', '订舱号', 'text', false), field('plannedDate', '计划出运日', 'date', false), { ...field('note', '运输安排说明', 'textarea', false), ...(noteHasHidden ? { readonly: true } : {}), hint: s.booking ? '更换已登记的订舱号时须写明原因。' : undefined },
      ...(s.booking ? [{ ...field('changeFee', sea?'改船费用':'改订费用', 'number', false), min: 0, step: '0.01' }, field('changeFeeCurrency', sea?'改船费用币种':'改订费用币种', 'select', false, ['USD', 'CNY', 'EUR'].map(c => ({ value: c, label: c })))] : []),
      field('vessel', sea?'船名':'航班号', 'text', false), ...(sea||s.transport?.voyage?[field('voyage',sea?'航次':'航次（已有记录）','text',false)]:[]), field('etd', 'ETD', 'date', false), field('eta', 'ETA', 'date', false), field('cutoff', sea?'截关 / 截港时间':'截货时间', 'text', false),
      { ...field('forwarderRelationId', '货代（关系智库）', 'select', false, buildForwarderOptions()), optionsOf: buildForwarderOptions }, { ...field('forwarder', '货代', 'text', false), when: { key: 'forwarderRelationId', values: [''] } },
      // Existing records remain editable even when the current mode does not normally need them.
      ...(sea||s.transport?.containers?.length?[field('containers',sea?'柜型 柜号 封条号（每柜一行）':'容器资料（已有记录，每柜一行）','textarea',false)]:[]), field('mainMark', '正唛', 'textarea', false), field('sideMark', '侧唛', 'textarea', false)],
    initialValues: { booking: s.booking, plannedDate: s.plannedDate, note: noteHasHidden ? maskShipmentText(s.note) : s.note, changeFee: '', changeFeeCurrency: 'USD', vessel: s.transport?.vessel || '', voyage: s.transport?.voyage || '', etd: s.transport?.etd || '', eta: s.transport?.eta || '', cutoff: s.transport?.cutoff || '', forwarderRelationId: s.transport?.forwarderRelationId || '', forwarder: canReadForwarder ? (s.transport?.forwarder || '') : '', containers: containersText(s), mainMark: s.transport?.mainMark || '', sideMark: s.transport?.sideMark || '' },
    submit: async v => {
      const checked=liveSource.current,current=checked.state?.fulfillment.shipments.find(row=>row.id===s.id),checkedRevision=revLock.resolveRevision(readLiveShipmentRevision())??readLiveShipmentRevision();
      if(checked.workspaceId!==sourceWorkspaceId||checked.scopeKey!==sourceScopeKey||scopeEpochRef.current!==sourceEpoch||!current||transportFingerprint(current)!==baseline)throw new Error('运输安排已更新，请重新打开后核对');
      const nextBooking = text(v, 'booking'), nextNote = noteHasHidden ? (current.note || '') : text(v, 'note'), nextEtd = text(v, 'etd').trim(), nextEta = text(v, 'eta').trim(), nextPlannedDate = text(v, 'plannedDate').trim();
      if (nextPlannedDate && !isCalendarDay(nextPlannedDate)) {
        throw new Error(dom ? '计划发货日格式无效' : '计划出运日格式无效');
      }
      if (nextEtd && !isCalendarDay(nextEtd)) {
        throw new Error(dom ? '预计发货日格式无效' : '预计出发日（ETD）格式无效');
      }
      if (nextEta && !isCalendarDay(nextEta)) {
        throw new Error(dom ? '预计到达日格式无效' : '预计到达日（ETA）格式无效');
      }
      if (nextEtd && nextEta && nextEta < nextEtd) {
        throw new Error('预计到达日（ETA）不能早于预计出发日（ETD）');
      }
      if (current.booking && nextBooking !== current.booking && (noteHasHidden || !nextNote.trim())) {
        throw new Error(noteHasHidden ? '当前运输说明含权限不可见往来方信息，更换订舱号需具备对应往来方查看权限' : (dom ? '更换已登记的快递 / 车牌单号时须写明原因' : '更换已登记的订舱号时须写明原因'));
      }
      const rawFee = String(v.changeFee ?? '').trim();
      let changeFeeAmount = 0;
      if (rawFee !== '') {
        if (!/^\d{1,12}(\.\d{1,2})?$/.test(rawFee)) throw new Error('改订费用须为非负有效数字（最多两位小数）');
        const feeMinor = mistMoneyMinor(Number(rawFee));
        if (feeMinor < 0) throw new Error('改订费用不能为负数');
        changeFeeAmount = feeMinor / 100;
      }
      const liveSession = sessionRef.current;
      const liveCanCust = liveSession.hasPermission('relations:read');
      const liveCanSup = liveSession.hasPermission('suppliers:read');
      const liveCanFwd = liveCanCust && liveCanSup;
      const nextForwarderRelId = text(v, 'forwarderRelationId');
      if (nextForwarderRelId && nextForwarderRelId !== (s.transport?.forwarderRelationId || '')) {
        const targetRel = checked.state?.market.relations.find(r => r.id === nextForwarderRelId);
        if (!isForwarderRelationSelectable(checked.state, targetRel, liveCanSup, today())) throw new Error('所选货代当前不可用，请重新选择');
      }
      const nextForwarder = text(v, 'forwarder') || (!liveCanFwd && !nextForwarderRelId ? (s.transport?.forwarder || '') : '');
      const res=await runWithRevision(run,{ type: 'fulfillment.shipments.updateTransport', payload: { id: s.id, booking: nextBooking, plannedDate: nextPlannedDate, note: nextNote,
        ...(changeFeeAmount > 0 ? { changeFee: { amount: changeFeeAmount, currency: text(v, 'changeFeeCurrency') || 'USD' } } : {}),
        transport: { vessel: text(v, 'vessel'), voyage: text(v, 'voyage'), etd: nextEtd, eta: nextEta, cutoff: text(v, 'cutoff'), ...(nextForwarderRelId ? { forwarderRelationId: nextForwarderRelId } : { forwarder: nextForwarder }), containers: parseContainers(text(v, 'containers')), mainMark: text(v, 'mainMark'), sideMark: text(v, 'sideMark') } } },checkedRevision);
      if(mountedRef.current&&liveSource.current.scopeKey===sourceScopeKey&&scopeEpochRef.current===sourceEpoch&&(res as {revision?:unknown}|undefined)?.revision!==undefined)revLock.recordReceipt(checkedRevision,res,revSnap.scope,revSnap.epoch);
      return res;
    } };
  };
  // sup46：离港后的到港与客户签收（POD）。
  const arriveSpec = (s: FulfillmentShipment): ModuleEditorSpec => { const openedRevision = captureShipmentRevisionBox(), boundScopeKey = liveSource.current.scopeKey, boundEpoch = scopeEpochRef.current, dom = !!state && isDomesticShipment(state, s); return { title: dom ? '登记到达目的地' : '登记到港', submitLabel: dom ? '登记到达' : '登记到港', fields: [field('at', dom ? '实际到达时间' : '实际到港时间', 'datetime-local'), field('evidence', dom ? '到达依据' : '到港依据', 'textarea')], initialValues: { at: localNow(), evidence: '' }, submit: v => { const atIso = assertShipmentInstant(text(v, 'at'), dom ? '实际到达时间' : '实际到港时间', { min: s.departedAt, minLabel: dom ? '实际发货时间' : '实际离港时间', ...(s.delivered?.at ? { max: s.delivered.at, maxLabel: '客户签收时间' } : {}) }); return runLockedAt({ type: 'fulfillment.shipments.arrive', payload: { id: s.id, at: atIso, evidence: text(v, 'evidence') } }, openedRevision, boundScopeKey, boundEpoch); } }; };
  const reverseArriveSpec = (s: FulfillmentShipment): ModuleEditorSpec => { const openedRevision = captureShipmentRevisionBox(), boundScopeKey = liveSource.current.scopeKey, boundEpoch = scopeEpochRef.current, dom = !!state && isDomesticShipment(state, s); return { title: dom ? '撤回误登记到达' : '撤回误登记到港', submitLabel: '确认撤回', fields: [field('reason', '撤回原因', 'textarea')], initialValues: { reason: '' }, submit: v => runLockedAt({ type: 'fulfillment.shipments.arrive.reverse', payload: { id: s.id, reason: text(v, 'reason') } }, openedRevision, boundScopeKey, boundEpoch) }; };
  const deliverSpec = (s: FulfillmentShipment): ModuleEditorSpec => { let openedRevision = revLock.capture().expectedRevision ?? readLiveShipmentRevision(); const boundScopeKey = liveSource.current.scopeKey, boundEpoch = scopeEpochRef.current, dom = !!state && isDomesticShipment(state, s); let selfUploaded = 0; return { title: '登记客户签收', submitLabel: '登记签收', onFilesUploaded: count => { if (mountedRef.current && liveSource.current.scopeKey === boundScopeKey && scopeEpochRef.current === boundEpoch && count > 0) selfUploaded += count; }, fields: [field('at', '签收时间', 'datetime-local'), field('receiver', '签收人'), field('evidence', '签收依据（POD）', 'textarea'), field('files', 'POD 附件', 'files', false)], initialValues: { at: localNow(), receiver: '', evidence: '', files: '' }, submit: async v => { const atIso = assertShipmentInstant(text(v, 'at'), '签收时间', { min: s.arrival?.at || s.departedAt, minLabel: s.arrival?.at ? (dom ? '实际到达时间' : '实际到港时间') : (dom ? '实际发货时间' : '实际离港时间') }); const liveRev = readLiveShipmentRevision(); const effectiveRevision = openedRevision !== undefined && selfUploaded > 0 && liveRev === openedRevision + selfUploaded ? liveRev : openedRevision; try { return await runLockedAt({ type: 'fulfillment.shipments.deliver', payload: { id: s.id, at: atIso, receiver: text(v, 'receiver'), evidence: text(v, 'evidence'), fileIds: moduleFileIds(v.files) } }, effectiveRevision, boundScopeKey, boundEpoch); } catch (err) { if (isRevisionConflictError(err)) { selfUploaded = 0; const refreshed = readLiveShipmentRevision(); if (refreshed !== undefined) openedRevision = refreshed; } throw err; } } }; };
  const reverseDeliverSpec = (s: FulfillmentShipment): ModuleEditorSpec => { const openedRevision = captureShipmentRevisionBox(), boundScopeKey = liveSource.current.scopeKey, boundEpoch = scopeEpochRef.current; return { title: '撤回误登记客户签收', submitLabel: '确认撤回', fields: [field('reason', '撤回原因', 'textarea')], initialValues: { reason: '' }, submit: v => runLockedAt({ type: 'fulfillment.shipments.deliver.reverse', payload: { id: s.id, reason: text(v, 'reason') } }, openedRevision, boundScopeKey, boundEpoch) }; };

  const sentSpec = (s: FulfillmentShipment): ModuleEditorSpec => { const openedRevision = captureShipmentRevisionBox(), boundScopeKey = liveSource.current.scopeKey, boundEpoch = scopeEpochRef.current; return { title: '登记已向客户发送 CI / PL', submitLabel: '登记发送', fields: [{ ...field('at', '向客户发送时间', 'datetime-local'), hint: '发送的是当前有效签发版本；作废或重签后需重新登记。' }, choiceField('channel', '发送方式', choices(['邮件', '微信 / 即时通讯', '客户门户', '纸质快递']), false), field('recipient', '接收人', 'text', false), field('evidence', '发送依据 / 备注', 'textarea', false)], initialValues: { at: localNow(), channel: '', recipient: '', evidence: '' }, submit: v => { const atIso = assertShipmentInstant(text(v, 'at'), '向客户发送时间', s.documentsSentAt ? { min: s.documentsSentAt, minLabel: '上次对客发送时间' } : undefined); return runLockedAt({ type: 'fulfillment.shipments.sent', payload: { id: s.id, at: atIso, ...(text(v, 'channel').trim() ? { channel: text(v, 'channel').trim() } : {}), ...(text(v, 'recipient').trim() ? { recipient: text(v, 'recipient').trim() } : {}), ...(text(v, 'evidence').trim() ? { evidence: text(v, 'evidence').trim() } : {}) } }, openedRevision, boundScopeKey, boundEpoch); } }; };
  const cancelSpec = (s: FulfillmentShipment): ModuleEditorSpec => { const openedRevision = captureShipmentRevisionBox(), boundScopeKey = liveSource.current.scopeKey, boundEpoch = scopeEpochRef.current; return { title: '取消本次出运请求', submitLabel: '确认取消', fields: [field('reason', '取消原因', 'textarea')], initialValues: { reason: '' }, submit: v => runLockedAt({ type: 'fulfillment.shipments.cancel', payload: { id: s.id, reason: text(v, 'reason') } }, openedRevision, boundScopeKey, boundEpoch) }; };
  const previewDocument = (d: FulfillmentDocument) => {
    if (!state) return;
    const files = d.fileIds.map(id => state.files.find(row => row.id === id)).filter((row): row is MistFile => !!row);
    const latestFileId = d.generated?.at(-1)?.fileId;
    const file = (latestFileId && d.fileIds.includes(latestFileId) ? files.find(row => row.id === latestFileId) : undefined) || files[0];
    if (!file) { setFailure('未找到可预览的单据文件'); return; }
    setFailure('');
    filePreview.open(file, files);
  };
  const openGenerateDocument = (s: FulfillmentShipment, type: 'CI' | 'PL', presetOrderId?: string) => {
    if (!state) return;
    const openedRevision = captureShipmentRevisionBox();
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    if (type === 'PL') {
      const blocked = documentGenerationBlocker(state, s, 'PL');
      if (blocked) { setFailure(blocked); return; }
      void act(() => runLockedAt({ type: 'fulfillment.documents.generate', payload: { shipmentId: s.id, type: 'PL' } }, openedRevision, boundScopeKey, boundEpoch), '已生成 PL 草稿');
      return;
    }
    const orderIds = [...new Set(s.lines.map(line => line.orderId))];
    const conditionalIds = orderIds.filter(id => {
      const order = state.orders.find(o => o.id === id);
      return !order?.replacementSource && !!shipmentReceivableDueCondition(order?.governance?.contract);
    });
    const fixedIds = orderIds.filter(id => {
      const order = state.orders.find(o => o.id === id);
      return !order?.replacementSource && !conditionalIds.includes(id);
    });
    const targetOrderId = presetOrderId || (orderIds.length === 1 ? orderIds[0] : '');
    const contractDueTerms = (id: string) => shipmentReceivableDueCondition(state.orders.find(o => o.id === id)?.governance?.contract)?.terms || '';
    const defaultDueFor = (id: string) => {
      if (!id || !fixedIds.includes(id)) return '';
      const existingCi = state.fulfillment.documents.find(d => d.shipmentId === s.id && d.type === 'CI' && d.orderId === id && d.status !== 'void');
      const contract = state.orders.find(o => o.id === id)?.governance?.contract;
      return existingCi?.dueDate || suggestedReceivableDue(contract?.paymentNote, s.transport?.etd || s.plannedDate);
    };
    if (orderIds.length === 1 && targetOrderId && !fixedIds.includes(targetOrderId)) {
      const blocked = documentGenerationBlocker(state, s, 'CI', targetOrderId);
      if (blocked) { setFailure(blocked); return; }
      void act(() => runLockedAt({ type: 'fulfillment.documents.generate', payload: { shipmentId: s.id, type: 'CI', orderId: targetOrderId } }, openedRevision, boundScopeKey, boundEpoch), '已生成 CI 草稿');
      return;
    }
    const draftCiOf = (id: string) => state.fulfillment.documents.find(d => d.shipmentId === s.id && d.type === 'CI' && d.orderId === id && d.status === 'draft');
    const defaultExternalRefFor = (id: string) => {
      if (!id) return '';
      const draft = draftCiOf(id);
      if (draft) return draft.externalRef || '';
      const ordered = state.fulfillment.documents
        .filter(d => d.shipmentId === s.id && d.type === 'CI' && d.orderId === id)
        .sort((a, b) => b.version - a.version);
      return (ordered.find(d => d.status !== 'void') || ordered[0])?.externalRef || '';
    };
    const orderOptions = orderIds.map(id => ({ value: id, label: state.orders.find(o => o.id === id)?.code || '订单不可用' }));
    openDialog('docs', {
      title: '生成 CI',
      submitLabel: '生成 CI',
      fields: [
        ...(orderIds.length > 1 && !presetOrderId ? [field('orderId', '对应订单', 'select', true, [emptyOption, ...orderOptions])] : []),
        { ...field('dueDate', '应收到期日', 'date'), when: { key: 'orderId', values: fixedIds } },
        { ...field('conditionalDueTerms', '合同账期', 'text', false), readonly: true, when: { key: 'orderId', values: conditionalIds } },
        { ...field('externalRef', '外部/自编发票号', 'text', false), placeholder: '如 PRLS2612005（选填）' },
      ],
      initialValues: { orderId: targetOrderId, dueDate: defaultDueFor(targetOrderId), conditionalDueTerms: contractDueTerms(targetOrderId), externalRef: defaultExternalRefFor(targetOrderId) },
      derive: (key, value) => {
        if (key !== 'orderId') return {};
        const nextOrder = String(value || '');
        return { dueDate: defaultDueFor(nextOrder), conditionalDueTerms: contractDueTerms(nextOrder), externalRef: defaultExternalRefFor(nextOrder) };
      },
      submit: async v => {
        const liveState = liveSource.current.state ?? state;
        const liveShipment = liveState.fulfillment.shipments.find(row => row.id === s.id);
        if (!liveShipment || liveShipment.state === 'cancelled') throw new Error('出运单状态已更新，请刷新后核对');
        const orderId = presetOrderId || (orderIds.length === 1 ? orderIds[0] : text(v, 'orderId'));
        const blocked = documentGenerationBlocker(liveState, liveShipment, 'CI', orderId);
        if (blocked) throw new Error(blocked);
        const liveOrder = liveState.orders.find(o => o.id === orderId);
        const isLiveFixedDue = Boolean(liveOrder && !liveOrder.replacementSource && !shipmentReceivableDueCondition(liveOrder.governance?.contract));
        const rawDueDate = isLiveFixedDue ? text(v, 'dueDate').trim() : '';
        if (rawDueDate && !isCalendarDay(rawDueDate)) throw new Error('应收到期日格式无效');
        const dueDate = rawDueDate;
        const externalRef = text(v, 'externalRef').trim();
        const existingCiDraft = orderId ? liveState.fulfillment.documents.find(d => d.shipmentId === s.id && d.type === 'CI' && d.orderId === orderId && d.status === 'draft') : undefined;
        const includeExternalRef = !!externalRef || !!existingCiDraft?.externalRef;
        await runLockedAt({
          type: 'fulfillment.documents.generate',
          payload: {
            shipmentId: s.id,
            type: 'CI',
            orderId,
            ...(dueDate ? { dueDate } : {}),
            ...(includeExternalRef ? { externalRef } : {}),
          },
        }, openedRevision, boundScopeKey, boundEpoch);
      },
    });
  };
  const openEditCiExternalRef = (d: FulfillmentDocument) => {
    const openedRevision = captureShipmentRevisionBox();
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    openDialog('docs', {
      title: `编辑外部/自编发票号 · ${d.number}`,
      submitLabel: '保存',
      fields: [{ ...field('externalRef', '外部/自编发票号', 'text', false), placeholder: '如 PRLS2612005' }],
      initialValues: { externalRef: d.externalRef || '' },
      submit: v => runLockedAt({
        type: 'fulfillment.documents.save',
        payload: {
          id: d.id,
          shipmentId: d.shipmentId,
          orderId: d.orderId,
          type: d.type,
          number: d.number,
          externalRef: text(v, 'externalRef').trim(),
          title: d.title,
          dueDate: d.dueDate,
          content: d.content,
          fileIds: d.fileIds,
        },
      }, openedRevision, boundScopeKey, boundEpoch),
    });
  };
  const openIssueDocument = (d: FulfillmentDocument) => {
    if (!state) return;
    const sourceWorkspaceId = workspace?.id;
    const openedRevision = captureShipmentRevisionBox();
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    const order = state.orders.find(o => o.id === d.orderId), s = state.fulfillment.shipments.find(row => row.id === d.shipmentId);
    const ciLines = d.type === 'CI' && order && s && !order.replacementSource ? s.lines.filter(l => l.orderId === order.id) : null;
    const ciHasMissingPrice = !!ciLines && ciLines.some(l => { const price = state.orderLines.find(x => x.id === l.lineId)?.price; return typeof price !== 'number' || !Number.isFinite(price); });
    const amount = (() => {
      if (!ciLines || ciHasMissingPrice) return null;
      try {
        return Number(ciLines.reduce((n, l) => n + BigInt(lineAmountMinor(l.quantity, state.orderLines.find(x => x.id === l.lineId)!.price)), 0n)) / 100;
      } catch {
        return null;
      }
    })();
    const ciAmountInvalid = !!ciLines && !ciHasMissingPrice && amount === null;
    const seals = d.generated?.length ? usableSeals(state, session.user?.id) : [];
    const sealFields: ModuleField[] = seals.length ? [field('sealId', '加盖印章', 'select', false, [{ value: '', label: '不盖章' }, ...seals.map(seal => ({ value: seal.id, label: `${seal.name} · ${SEAL_KIND_LABEL[seal.kind]}` }))]), { ...field('sealReason', '用印事由', 'text', true), when: { key: 'sealId', values: seals.map(seal => seal.id) } }] : [];
    const condition = d.receivableDueCondition;
    const dueText = condition?.terms || `到期 ${d.dueDate}`;
    const review = condition?.kind === 'deliveryAcceptance' ? '待财务核对验收资料' : '待财务确认金额';
    openDialog('docs', {
      title: `签发 ${d.number} · V${d.version}`,
      submitLabel: '确认签发',
      ...(ciLines ? { description: ciHasMissingPrice || ciAmountInvalid ? `将生成应收：${uiText('待核对（缺行单价）')}，${dueText}，${review}。` : `将生成应收 ${order!.currency} ${fmt(amount!, 2)}，${dueText}，${review}。` } : {}),
      fields: sealFields,
      initialValues: seals.length ? { sealId: '', sealReason: '' } : {},
      submit: async v => {
        const command = { type: 'fulfillment.documents.issue' as const, payload: { id: d.id, ...(text(v, 'sealId') ? { sealId: text(v, 'sealId'), sealReason: text(v, 'sealReason').trim() } : {}) } };
        const hasGenerated = !!(d.generated?.length && d.generated.some(record => d.fileIds.includes(record.fileId)));
        if (!hasGenerated) return runLockedAt(command, openedRevision, boundScopeKey, boundEpoch);
        const checked = liveSource.current;
        const checkedRevision = revLock.resolveRevision(readLiveShipmentRevision()) ?? readLiveShipmentRevision();
        if (!checked.state || !checked.workspaceId || checked.loading || checked.error || checkedRevision === undefined) throw new Error('单据资料未读取，请重新打开后核对');
        const current = checked.state.fulfillment.documents.find(row => row.id === d.id);
        if (checked.workspaceId !== sourceWorkspaceId || checked.scopeKey !== boundScopeKey || scopeEpochRef.current !== boundEpoch || !current || current.status !== 'draft') throw new Error('单据已更新，请重新打开后核对');
        const problem = generatedDocumentIssueProblem(checked.state, current);
        if (problem) throw new Error(problem);
        const res = await run(command, { expectedRevision: checkedRevision });
        if (mountedRef.current && liveSource.current.scopeKey === boundScopeKey && scopeEpochRef.current === boundEpoch && (res as { revision?: unknown } | undefined)?.revision !== undefined) {
          revLock.recordReceipt(checkedRevision, res, openedRevision.scope, openedRevision.epoch);
        }
        return res;
      },
    });
  };
  const createCustomsDraft = (s: FulfillmentShipment) => {
    const openedRevision = captureShipmentRevisionBox();
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    void act(() => runLockedAt({
      type: 'fulfillment.customs.save',
      payload: {
        shipmentId: s.id,
        status: 'draft',
        channel: 'general',
        declarationNo: '',
        broker: '',
        hsCode: '',
        origin: '中国',
        tradeMode: '一般贸易',
        declaredAt: '',
        clearedAt: '',
        evidence: '',
        fileIds: [],
        note: '',
      },
    }, openedRevision, boundScopeKey, boundEpoch), '已创建报关草稿');
  };
  const openSampleBasis = (sample: FulfillmentSample) => {
    if (!state) return;
    const openedRevision = captureShipmentRevisionBox();
    const boundScopeKey = liveSource.current.scopeKey;
    const boundEpoch = scopeEpochRef.current;
    setFailure('');
    let snapshot: ReturnType<typeof shippingSampleSourceSnapshot>;
    try { snapshot = shippingSampleSourceSnapshot(state, sample); }
    catch (cause) { setFailure(cause instanceof Error ? cause.message : String(cause)); return; }
    const shipment = state.fulfillment.shipments.find(row => row.id === sample.shipmentId);
    if (!shipment) { setFailure('船样对应出运不可用'); return; }
    const departed = shipmentHasDeparted(shipment);
    openDialog('sample', {
      title: departed ? '补记样品数量口径' : sample.shippingQuantityBasis ? '修改船样数量口径' : '确认样品数量口径',
      fields: [
        { ...field('batch', '出运批次', 'text', false), readonly: true },
        { ...field('quantity', '实物数量', 'text', false), readonly: true },
        field('kind', '数量口径', 'radio', true, [{ value: 'independent', label: '另做/额外样品，不扣大货' }, { value: 'included', label: '大货内随货出运' }]),
        { ...field('independentSource', '独立实物来源与保管依据', 'textarea'), when: { key: 'kind', values: ['independent'] } },
        field('evidence', '确认依据', 'textarea'),
      ],
      initialValues: {
        batch: shipment.code,
        quantity: `${sample.quantity} ${sample.unit}`,
        kind: sample.shippingQuantityBasis?.kind || (departed ? '' : 'independent'),
        independentSource: sample.shippingQuantityBasis?.independentSource || '',
        evidence: '',
      },
      submitLabel: departed ? '确认并补记' : '保存数量口径',
      submit: v => {
        const kind = text(v, 'kind') as 'included' | 'independent';
        return runLockedAt({
          type: 'fulfillment.samples.shippingBasis',
          payload: {
            id: sample.id,
            kind,
            sourceSnapshot: snapshot,
            evidence: text(v, 'evidence'),
            ...(kind === 'independent' ? { independentSource: text(v, 'independentSource') } : {}),
            fileIds: [...sample.fileIds],
            ...(departed ? { reconcileDeparted: true } : {}),
          },
        }, openedRevision, boundScopeKey, boundEpoch);
      },
    });
  };
  const cancelledCount = stageCounts.cancelled;
  const columns: Column<FulfillmentShipment>[] = [
    { key: 'code', header: '出运', width: 'minmax(170px,1.6fr)', render: s => <div className="mist-col" style={{ gap: 2 }}><Mono>{s.code}</Mono><small className="mist-muted">{displayCustomer(s.customer)}</small></div> },
    { key: 'mode', header: '运输', width: 'minmax(140px,1.2fr)', hideOnMobile: true, render: s => {
      const dom = shipmentIndex.shipmentDerivedById.get(s.id)?.domestic ?? false;
      if (dom) {
        const carrier = [displayForwarder(s.transport?.forwarder), s.transport?.vessel].filter(Boolean).join(' · ');
        return <div className="mist-col" style={{ gap: 2 }}><span>{carrier ? `${uiText('国内物流')} · ${carrier}` : uiText('国内物流')}</span><small className="mist-muted">{s.booking ? ui`物流单号 ${s.booking}` : uiText('待登记单号')}</small></div>;
      }
      return <div className="mist-col" style={{ gap: 2 }}><span>{uiText(MODE_LABEL[s.mode])} · {displayShipmentPort(s.portOfLoading)} → {displayShipmentPort(s.portOfDischarge)}</span><small className="mist-muted">{s.incoterm} · {uiText(s.booking ? `订舱 ${s.booking}` : '未订舱')}</small></div>;
    } },
    { key: 'source', header: '来源', width: 'minmax(110px,1fr)', hideOnMobile: true, render: s => { const derived = shipmentIndex.shipmentDerivedById.get(s.id); return <div className="mist-col" style={{ gap: 2 }}><span>{derived?.orderIds.length ?? 0}{uiText(" 个订单 · ")}{s.lines.length}{uiText(" 条目")}</span><small className="mist-muted">{derived?.orderCodes.join('、') || ''}</small></div>; } },
    { key: 'date', header: '计划 / 实际出运', width: '118px', hideOnMobile: true, render: s => {
      const derived = shipmentIndex.shipmentDerivedById.get(s.id);
      const dom = derived?.domestic ?? false;
      return <div className="mist-col" style={{ gap: 2 }}><span className={derived?.hasOverdue ? 'mist-tone-bad' : undefined}>{s.departedAt ? `${dom ? '' : 'ATD '}${shortWhen(s.departedAt)}` : uiText(s.plannedDate || '未定')}</span><small className="mist-muted">{s.requestedBy}</small></div>;
    } },
    { key: 'stage', header: '阶段', width: '112px', render: s => {
      const derived = shipmentIndex.shipmentDerivedById.get(s.id);
      if (!derived) return null;
      return <div className="mist-col" style={{ gap: 2, alignItems: 'flex-start' }}><Pill tone={s.hiddenCount ? 'neutral' : STAGE_TONE[derived.stage]}>{s.hiddenCount ? uiText('部分可见') : uiText(shipmentStageLabel(s, derived.stage, derived.domestic))}</Pill>{derived.flags.map(flag => <small key={flag.key} className="mist-tone-bad">{uiText(flag.label)}</small>)}</div>;
    } },
  ];
  const canCreate = business ? <Button variant="primary" icon={Plus} disabled={!state || hasOrderContext && !sourceOrder} data-ai-guide="shipments.create" data-ai-guide-label={uiText("新建出运")} onClick={() => setEditing('new')}>{uiText("新建出运")}</Button> : undefined;
  const empty = domainRows.length
    ? <EmptyState icon={SearchX} title={uiText("没有符合条件的出运")} description={uiText("换个关键词或清除筛选。")} action={<Button onClick={() => { setFilterDraft(DEFAULT_SHIPMENTS_FILTERS); writeShipmentsFilters(filterScopeKey, DEFAULT_SHIPMENTS_FILTERS); }}>{uiText("清除筛选")}</Button>} />
    : <EmptyState icon={Ship} title={uiText(invalidSource ? '来源不匹配' : sourceOrder ? '本订单还没有出运' : `还没有${domain === 'fabric' ? '面料' : '成衣'}出运`)} description={invalidSource ? uiText('请返回来源订单重新进入。') : undefined} action={canCreate && !invalidSource ? <Button icon={Plus} onClick={() => setEditing('new')}>{uiText("新建出运")}</Button> : undefined} />;
  const detail = selected && state
    ? <ShipmentDetail shipment={selected} releaseGate={workspace?.shipmentReleaseGates?.[selected.id]} state={state} day={day} me={me} business={business} logistics={logistics} canDocs={canDocs} canSampleWrite={canSampleWrite} canInvoiceWrite={canInvoiceWrite} inventory={session.hasPermission('inventory:read')} warehouse={warehouse} stockOptions={workspace?.shipmentStockOptions || []} locked={locked} canReviewOrders={session.hasPermission('orders:approve:cancel')}
        onEdit={() => setEditing(selected)} onPack={() => setPacking(selected)} onTransport={() => openDialog('logistics', transportSpec(selected))}
        onAccept={() => {
          const openedRevision = captureShipmentRevisionBox();
          const boundScopeKey = liveSource.current.scopeKey;
          const boundEpoch = scopeEpochRef.current;
          void act(() => runLockedAt({type:'fulfillment.shipments.accept',payload:{id:selected.id}}, openedRevision, boundScopeKey, boundEpoch),'已接手本票');
        }}
        onReturn={() => {
          const openedRevision = captureShipmentRevisionBox();
          const boundScopeKey = liveSource.current.scopeKey;
          const boundEpoch = scopeEpochRef.current;
          const draftPackingCount = state.fulfillment.packing.filter(row => row.shipmentId === selected.id).length;
          openDialog('logistics', {
            title:'退回业务员修改', submitLabel:'确认退回', submitVariant:'danger',
            ...(draftPackingCount > 0 ? { description: ui`确认退回将清除当前 ${draftPackingCount} 条草稿装箱` } : {}),
            fields:[field('reason','退回原因','textarea')], initialValues:{reason:''},
            submit:values => runLockedAt({type:'fulfillment.shipments.return',payload:{id:selected.id,reason:text(values,'reason')}}, openedRevision, boundScopeKey, boundEpoch),
          });
        }}
        onFactoryHandover={() => {
          const openedRevision = captureShipmentRevisionBox();
          const boundScopeKey = liveSource.current.scopeKey;
          const boundEpoch = scopeEpochRef.current;
          openDialog('logistics', {
            title:'登记工厂交运', submitLabel:'确认交运',
            fields:[field('at','交运时间','datetime-local'),field('evidence','交运依据','textarea')],
            initialValues:{at:localNow(),evidence:''},
            submit:values => runLockedAt({type:'fulfillment.shipments.factoryHandover',payload:{id:selected.id,at:assertShipmentInstant(text(values,'at'),'交运时间'),evidence:text(values,'evidence')}}, openedRevision, boundScopeKey, boundEpoch),
          });
        }}
        onReverseFactoryHandover={() => {
          const openedRevision = captureShipmentRevisionBox();
          const boundScopeKey = liveSource.current.scopeKey;
          const boundEpoch = scopeEpochRef.current;
          openDialog('logistics', {
            title:'撤回工厂交运', submitLabel:'确认撤回', submitVariant:'danger',
            fields:[field('evidence','更正依据','textarea')],initialValues:{evidence:''},
            submit:values => runLockedAt({type:'fulfillment.shipments.factoryHandover.reverse',payload:{id:selected.id,evidence:text(values,'evidence')}}, openedRevision, boundScopeKey, boundEpoch),
          });
        }}
        onWarehouseIssue={stockId => {
          const openedRevision = captureShipmentRevisionBox();
          const boundScopeKey = liveSource.current.scopeKey;
          const boundEpoch = scopeEpochRef.current;
          openDialog('warehouse', {
            title:'登记本票出库', submitLabel:'确认出库',
            fields:[field('evidence','出库依据','textarea')],initialValues:{evidence:''},
            submit:values => runLockedAt({type:'fulfillment.shipments.warehouseIssue',payload:{id:selected.id,stockId,evidence:text(values,'evidence')}}, openedRevision, boundScopeKey, boundEpoch),
          });
        }}
        onReverseWarehouseIssue={stockId => {
          const openedRevision = captureShipmentRevisionBox();
          const boundScopeKey = liveSource.current.scopeKey;
          const boundEpoch = scopeEpochRef.current;
          openDialog('warehouse', {
            title:'冲回本票出库', submitLabel:'确认冲回', submitVariant:'danger',
            fields:[field('evidence','更正依据','textarea')],initialValues:{evidence:''},
            submit:values => runLockedAt({type:'fulfillment.shipments.warehouseIssue.reverse',payload:{id:selected.id,stockId,evidence:text(values,'evidence')}}, openedRevision, boundScopeKey, boundEpoch),
          });
        }}
        onReady={() => {
          const openedRevision = captureShipmentRevisionBox();
          const boundScopeKey = liveSource.current.scopeKey;
          const boundEpoch = scopeEpochRef.current;
          void act(() => runLockedAt({ type: 'fulfillment.shipments.ready', payload: { id: selected.id } }, openedRevision, boundScopeKey, boundEpoch), isDomesticShipment(state, selected) ? '内销发货准备已完成' : '单证准备已完成，已交回业务发送');
        }}
        onDomesticInvoice={orderId => setDomesticInvoice({ orderId, shipmentId: selected.id, openedRevision: readLiveShipmentRevision(), sourceScopeKey: liveSource.current.scopeKey, sourceEpoch: scopeEpochRef.current })}
        onArrive={() => openDialog('logistics', arriveSpec(selected))} onReverseArrive={() => openDialog('logistics', reverseArriveSpec(selected))} onDeliver={() => openDialog('logistics', deliverSpec(selected))} onReverseDeliver={() => openDialog('logistics', reverseDeliverSpec(selected))}
        onSent={() => openDialog('business', sentSpec(selected))} onDepart={() => setDeparture(selected)} onCancel={() => openDialog('business', cancelSpec(selected))}
        onGenerateDoc={(type, orderId) => openGenerateDocument(selected, type, orderId)}
        onEditDocExternalRef={doc => openEditCiExternalRef(doc)}
        onPreviewDoc={doc => previewDocument(doc)}
        onIssueDoc={doc => openIssueDocument(doc)}
        onCreateCustomsDraft={() => createCustomsDraft(selected)}
        onSampleBasis={sample => openSampleBasis(sample)}
        onCustoms={canReadCustoms ? id => go('customs', id, { section: selected.id }) : undefined} onDocuments={canReadDocuments ? () => go('document-center', undefined, { section: selected.id }) : undefined}
        onSamples={canReadSamples ? () => go('samples', undefined, { section: 'shipment:' + selected.id, customerId: selected.customerId }) : undefined}
        onFinance={canReadFinance ? (orderId, customerId) => go('payment-vouchers', undefined, { section: 'funding:' + orderId, customerId }) : undefined}
        onInventory={canReadInventory ? () => go('inventory') : undefined}
        canReadInvoices={canReadInvoices} />
    : <EmptyState icon={Ship} title={uiText("出运详情")} description={uiText(loading ? '正在读取出运' : '从列表选择一票出运，查看来源范围、装箱、单证与离港轨迹')} compact />;

  const selectedDerived = selected ? shipmentIndex.shipmentDerivedById.get(selected.id) : undefined;
  const summary = selected && state && selectedDerived ? (() => {
    const dom = selectedDerived.domestic, stage = selectedDerived.stage, flags = selectedDerived.flags, orders = selectedDerived.orderIds.length;
    const carrier = [displayForwarder(selected.transport?.forwarder), selected.transport?.vessel].filter(Boolean).join(' · ');
    return <PreviewSummary openLabel="打开出运详情" onOpen={() => full.open(selected.id)} data={{ code: selected.code, status: <Pill tone={selected.hiddenCount ? 'neutral' : STAGE_TONE[stage]}>{selected.hiddenCount ? uiText('部分可见') : uiText(shipmentStageLabel(selected, stage, dom))}</Pill>, title: displayCustomer(selected.customer),
      description: dom ? (carrier ? `${uiText('国内物流')} · ${carrier}` : uiText('国内物流')) : `${uiText(MODE_LABEL[selected.mode])} · ${displayShipmentPort(selected.portOfLoading)} → ${displayShipmentPort(selected.portOfDischarge)}`,
      facts: [
        { label: '收货方', value: displayShipmentConsignee(selected.consignee) || uiText('未填') },
        ...(dom
          ? [{ label: '国内物流方式', value: carrier || uiText('国内物流') }, { label: '快递 / 车牌单号', value: selected.booking || uiText('待登记') }]
          : [{ label: '贸易术语', value: selected.incoterm || uiText('未填') }, { label: '订舱号', value: selected.booking || uiText('未订舱') }]),
        { label: dom ? '计划发货' : '计划出运', value: selected.plannedDate || uiText('未定') },
        ...(selected.departedAt ? [{ label: dom ? '实际发货' : '实际离港', value: `${dom ? '' : 'ATD '}${shortWhen(selected.departedAt)}` }] : []),
        { label: '来源', value: ui`${orders} 个订单 · ${selected.lines.length} 条目` },
      ],
      extra: flags.length ? <div className="mist-row" style={{ flexWrap: 'wrap' }}>{flags.map(flag => <Pill key={flag.key} tone="bad">{uiText(flag.label)}</Pill>)}</div> : undefined }} />;
  })() : null;
  if (full.active && selected && state) return <ListDetailPage backLabel="货运管理" onBack={full.back} after={<><ModuleEditorDialog spec={dialog} onClose={closeDialog} />{departure && <ShipmentDepartureDialog key={departure.id} shipment={departure} domestic={isDomesticShipment(state, departure)} onClose={() => setDeparture(null)} />}{domesticInvoice && <DomesticInvoiceDialog open={true} busy={locked} inFlight={saving} onClose={() => setDomesticInvoice(null)} state={state} initialOrderId={domesticInvoice.orderId} initialShipmentId={domesticInvoice.shipmentId} onSubmit={submitDomesticInvoice} />}{filePreview.node}</>}>{visibleFailure && <FailureNotice title={"出运操作未完成"} detail={visibleFailure} />}{detail}</ListDetailPage>;

  const plansSourceOrder = sectionTab === 'plans' ? routedLineOrder : undefined;
  return <MistPage width="wide">
    <PageHeader description={invalidSource ? uiText('订单来源不匹配') : sourceOrder ? <span>{sourceOrder.code}{sourceOrder.customer ? ` · ${displayCustomer(sourceOrder.customer)}` : ''}</span> : undefined} eyebrow={uiText("订单履约 · 出运")} title={uiText("货运管理")}
      actions={<>
        {canReadOrders && (sourceOrder || plansSourceOrder) && (() => {
          const origin = sourceOrder || plansSourceOrder!;
          return <Button onClick={() => go('orders/detail', origin.id, { customerId: origin.customerId, section: origin.type, ...(plansSourceOrder && route.orderLineId ? { orderLineId: route.orderLineId } : {}) })}>{uiText("返回来源订单")}</Button>;
        })()}
        {sourceOrder && !isDomesticOrder(sourceOrder) && <Button icon={CalendarClock} onClick={() => go('shipments', undefined, { section: 'plans', customerId: sourceOrder.customerId, ...(route.orderLineId ? { orderLineId: route.orderLineId } : {}), ...(route.productionId ? { productionId: route.productionId } : {}) })}>{uiText("查看出运计划")}</Button>}
        {hasOrderContext && <Button onClick={() => go('shipments')}>{uiText("查看全部出运")}</Button>}
        <Button icon={Download} disabled={!rows.length} onClick={() => {
          const allDom = rows.length > 0 && rows.every(s => shipmentIndex.shipmentDerivedById.get(s.id)?.domestic);
          const hasDom = rows.some(s => shipmentIndex.shipmentDerivedById.get(s.id)?.domestic);
          if (allDom) {
            exportRecords('出运台账', ['编号', '客户', '收货方', '运输', '目的地', '计划发货日', '阶段', '实际发货'], rows.map(s => { const derived = shipmentIndex.shipmentDerivedById.get(s.id); const stg = derived?.stage ?? shipmentStage(state!, s); return [s.code, displayCustomer(s.customer), displayShipmentConsignee(s.consignee), '国内物流', displayShipmentPort(s.portOfDischarge), s.plannedDate, s.hiddenCount ? '部分可见' : shipmentStageLabel(s, stg, true), s.departedAt || '']; }));
            return;
          }
          exportRecords('出运台账', ['编号', '客户', '收货方', '运输', '起运港', hasDom ? '目的港 / 目的地' : '目的港', '计划日', '阶段', hasDom ? '实际离港 / 发货' : '实际离港'], rows.map(s => { const derived = shipmentIndex.shipmentDerivedById.get(s.id); const dom = derived?.domestic ?? false; const stg = derived?.stage ?? shipmentStage(state!, s); return [s.code, displayCustomer(s.customer), displayShipmentConsignee(s.consignee), dom ? '国内物流' : MODE_LABEL[s.mode], dom ? '' : displayShipmentPort(s.portOfLoading), displayShipmentPort(s.portOfDischarge), s.plannedDate, s.hiddenCount ? '部分可见' : shipmentStageLabel(s, stg, dom), s.departedAt || '']; }));
        }}>{uiText("导出")}</Button>
        {business && <Button icon={ScrollText} disabled={!state || hasOrderContext && !sourceOrder} data-ai-guide="shipments.check-terms" data-ai-guide-label={uiText("核对合同收货条款")} onClick={() => editor.open(termsSpec())}>{uiText("核对合同收货条款")}</Button>}
        {canCreate}
      </>} />
    {!business && !logistics && !canLogisticsPlan && <div className="mist-section"><Banner variant="status" tone="neutral" title={uiText("只读查看")}>{uiText("你的账号没有出运业务或后勤权限，可以查看出运与轨迹。")}</Banner></div>}
    {visibleFailure && <FailureNotice title="出运操作未完成" detail={visibleFailure} retry={error ? () => void refresh() : undefined} />}
    {!state ? <Card><EmptyState icon={Ship} title={uiText(loading?'正在读取出运资料':'出运资料未读取')} /></Card> : <>
    {!hasOrderContext && (
      <div className="mist-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <Tabs<Domain> value={domain} onChange={changeDomain} options={[{ value: 'garment', label: '成衣业务', count: scopedData.domainCounts.garment }, { value: 'fabric', label: '面料业务', count: scopedData.domainCounts.fabric }]} />
        <Tabs<'execution' | 'plans'>
          value={sectionTab}
          onChange={next => {
            if (next === sectionTab) return;
            guardPlanChildLeave(() => {
              setSectionTab(next);
              setDrawer(false);
              if (next === 'plans') go('shipments', undefined, { section: 'plans', ...(customerFilter !== 'all' ? { customerId: customerFilter } : {}) }, { keepScroll: true });
              else go('shipments', undefined, customerFilter !== 'all' ? { customerId: customerFilter } : {}, { keepScroll: true });
            });
          }}
          options={[
            { value: 'plans', label: '出运计划', count: domainPlansCount, guideKey: 'shipments.tab.plans', guideLabel: uiText('出运计划') },
            { value: 'execution', label: '出运执行', count: domainData.activeExecutionCount, guideKey: 'shipments.tab.list', guideLabel: uiText('出运执行') },
          ]}
        />
      </div>
    )}
    {!hasOrderContext && sectionTab === 'plans' ? (
      <PageNavigationGuardContext.Provider value={registerPlanChildGuard}>
      <ShippingPlansPanel
        key={filterScopeKey}
        domain={domain}
        initialPlanId={route.section === 'plans' ? route.id : undefined}
        initialCustomerId={customerFilter !== 'all' ? customerFilter : route.customerId}
        initialOrderLineId={route.orderLineId}
        initialProductionId={route.productionId}
        business={business}
        canLogistics={canLogisticsPlan}
        onConvertToShipment={convertPlanToShipment}
        onOpenShipment={shipmentId => {
          guardPlanChildLeave(() => {
            setSectionTab('execution');
            setPicked(shipmentId);
            setDrawer(true);
            setDomainChoice(null);
            go('shipments', shipmentId, customerFilter !== 'all' ? { customerId: customerFilter } : {}, { keepScroll: true });
          });
        }}
        onOpenOrder={canReadOrders ? (orderId, customerId, lineId) => go('orders/detail', orderId, { customerId, orderLineId: lineId, section: domain }) : undefined}
      />
      </PageNavigationGuardContext.Provider>
    ) : <>
    <div data-shipments-pipeline>
      <Pipeline<StageFilter> value={stageFilter} onChange={setStageFilter} items={[
        { value: 'all', label: '进行中与已出运', count: stageCounts.all, color: 'var(--mist-ink-2)' },
        { value: 'intake', label: '待物流接手', count: stageCounts.intake, color: 'var(--mist-warn)' },
        ...(stageCounts.returned ? [{ value: 'returned' as const, label: '已退回业务', count: stageCounts.returned, color: 'var(--mist-bad)' }] : []),
        { value: 'logistics', label: '物流处理中', count: stageCounts.logistics, color: 'var(--mist-accent)' },
        { value: 'business', label: '资料已回业务', count: stageCounts.business, color: 'var(--mist-warn)' },
        { value: 'departure', label: '待离港', count: stageCounts.departure, color: 'var(--mist-accent)' },
        { value: 'departed', label: '已出运', count: stageCounts.departed, color: 'var(--mist-ok)' },
        ...(cancelledCount ? [{ value: 'cancelled' as const, label: '已取消', count: cancelledCount, color: 'var(--mist-ink-3)' }] : []),
      ]} />
    </div>
    <Toolbar>
      <SearchField value={query} onChange={setQuery} placeholder={uiText("搜索出运号、客户、单号或订单")} />
      {!hasOrderContext && canReadCustomers && <Dropdown<string> label={uiText("客户")} value={customerFilter} onChange={setCustomerFilter} options={customerOptions} />}
      {!hasOrderContext && canReadSuppliers && <Dropdown<string> label={uiText("工厂")} value={factoryFilter} onChange={setFactoryFilter} options={factoryOptions} />}
      <Dropdown<FlagFilter> label={uiText("筛选")} value={flagFilter} onChange={setFlagFilter} options={[{ value: 'all', label: '全部' }, { value: 'mine', label: '我发起的' }, { value: 'overdue', label: '计划出运日已过' }, { value: 'packing', label: '装箱与计划不符' }]} />
    </Toolbar>
    <ListDetail freezeLayout={!!dialog || !!departure} drawerOpen={drawer && !!selected} onDrawerClose={() => setDrawer(false)} drawerTitle={selected ? `${selected.code}${selected.customer ? ` · ${displayCustomer(selected.customer)}` : ''}` : '出运详情'} preserveDrawerTitle={!!selected} drawerSub={selected ? (selectedDerived?.domestic ? [uiText('国内物流'), displayForwarder(selected.transport?.forwarder), selected.transport?.vessel].filter(Boolean).join(' · ') : `${uiText(MODE_LABEL[selected.mode])} · ${displayShipmentPort(selected.portOfLoading)} → ${displayShipmentPort(selected.portOfDischarge)}`) : undefined} preserveDrawerSub={!!selected}
      list={<Card><DataTable ariaLabel={uiText("出运列表")} loading={loading} rows={pagedRows} rowKey={s => s.id} selectedKey={selected?.id} density="comfy" onRowClick={pick} columns={columns} empty={empty} footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>}
      detail={detail} summary={summary} /></>}</>}
    <ModuleEditorDialog spec={dialog} onClose={closeDialog} />
    {departure && state && <ShipmentDepartureDialog key={departure.id} shipment={departure} domestic={isDomesticShipment(state, departure)} onClose={() => setDeparture(null)} />}
    {state && domesticInvoice && <DomesticInvoiceDialog open={true} busy={locked} inFlight={saving} onClose={() => setDomesticInvoice(null)} state={state} initialOrderId={domesticInvoice.orderId} initialShipmentId={domesticInvoice.shipmentId} onSubmit={submitDomesticInvoice} />}
    {filePreview.node}
  </MistPage>;
}

function ShipmentDetail({ shipment: s, releaseGate, state, day, me, business, logistics, canDocs, canSampleWrite, canInvoiceWrite = false, canReadInvoices = false, inventory, warehouse, stockOptions, locked, canReviewOrders = false, onEdit, onPack, onTransport, onAccept, onReturn, onFactoryHandover, onReverseFactoryHandover, onWarehouseIssue, onReverseWarehouseIssue, onReady, onSent, onDepart, onCancel, onGenerateDoc, onEditDocExternalRef, onPreviewDoc, onIssueDoc, onCreateCustomsDraft, onSampleBasis, onDomesticInvoice, onCustoms, onDocuments, onSamples, onFinance, onInventory, onArrive, onReverseArrive, onDeliver, onReverseDeliver }: {
  shipment: FulfillmentShipment; releaseGate?:MistShipmentReleaseGate; state: MistState; day: string; me: string; business: boolean; logistics: boolean; canDocs: boolean; canSampleWrite: boolean; canInvoiceWrite?: boolean; canReadInvoices?: boolean; inventory: boolean; warehouse:boolean; stockOptions:Array<{id:string;name:string;location:string}>; locked: boolean; canReviewOrders?: boolean;
  onEdit: () => void; onPack: () => void; onTransport: () => void; onReady: () => void; onSent: () => void; onDepart: () => void; onCancel: () => void; onGenerateDoc: (type: 'CI' | 'PL', orderId?: string) => void; onEditDocExternalRef?: (doc: FulfillmentDocument) => void; onPreviewDoc: (doc: FulfillmentDocument) => void; onIssueDoc: (doc: FulfillmentDocument) => void; onCreateCustomsDraft: () => void; onSampleBasis: (sample: FulfillmentSample) => void; onDomesticInvoice?: (orderId: string) => void; onCustoms?: (id?: string) => void; onDocuments?: () => void; onSamples?: () => void; onFinance?: (orderId: string, customerId: string) => void; onInventory?: () => void; onArrive: () => void; onReverseArrive: () => void; onDeliver: () => void; onReverseDeliver: () => void;
  onAccept:() => void; onReturn:() => void; onFactoryHandover:() => void; onReverseFactoryHandover:() => void; onWarehouseIssue:(stockId:string) => void; onReverseWarehouseIssue:(stockId:string) => void;
}) {
  const { go } = useNav();
  const session = useMistSession();
  const locale = useInterfaceLanguage();
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const displayCustomer = (raw?: string) => (canReadCustomers ? (raw || '') : (raw ? uiText('已隐藏') : ''));
  const displayForwarder = (raw?: string) => (canReadCustomers && canReadSuppliers ? (raw || '') : (raw ? uiText('已隐藏') : ''));
  const detailHiddenNames = React.useMemo(
    () => collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskDetailText = (raw?: string) => (raw && detailHiddenNames.length ? replaceHiddenCounterpartyNames(raw, detailHiddenNames, uiText('已隐藏')) : (raw || ''));
  const displayDetailConsignee = (raw?: string) => {
    if (!raw) return '';
    if (!canReadCustomers) return uiText('已隐藏');
    if (canReadSuppliers) return maskDetailText(raw);
    const loc = maskSupplierLocation(raw, state, false);
    return loc === uiText('已隐藏') || loc === '已隐藏' ? loc : maskDetailText(loc);
  };
  const displayDetailPort = (raw?: string) => {
    if (!raw) return '';
    if (canReadSuppliers) return maskDetailText(raw);
    const loc = maskSupplierLocation(raw, state, false);
    return loc === uiText('已隐藏') || loc === '已隐藏' ? loc : maskDetailText(loc);
  };
  if (s.hiddenCount) return <DetailBody data-shipment-detail={s.id} heading={<div><span className="mist-mono mist-muted">{s.code}</span><div className="mist-h2">{displayCustomer(s.customer)}</div></div>}>
    <Pill>{uiText('部分可见')}</Pill><DetailBlock title={uiText('来源范围')} aside={<span>{uiText('另含其他范围业务')}</span>}>
      <DataTable ariaLabel={ui`${s.code} 来源范围`} rows={s.lines} rowKey={line => line.lineId + ':' + (line.productionId || '')} columns={[
        { key: 'source', header: '准确条目', render: line => <SourceLink source={{ kind: 'orderLine', orderId: line.orderId, lineId: line.lineId, productionId: line.productionId }} /> },
        { key: 'quantity', header: '计划数量', align: 'right', render: line => line.quantity },
      ]} />
    </DetailBlock>
  </DetailBody>;
  const f = state.fulfillment, domestic = isDomesticShipment(state, s), stage = shipmentStage(state, s), flags = shipmentFlags(state, s, day), closed = stage === 'departed' || stage === 'cancelled';
  const packingRows = f.packing.filter(row => row.shipmentId === s.id), documents = f.documents.filter(row => row.shipmentId === s.id), customs = f.customs.filter(row => row.shipmentId === s.id);
  const issued = documents.filter(row => row.status === 'issued'), cleared = customs.some(row => row.status === 'cleared');
  const issuedTradeDocuments = issued.filter(row => row.type === 'CI' || row.type === 'PL');
  const tradeDocumentsComplete = issuedTradeDocuments.some(row => row.type === 'PL') && [...new Set(s.lines.map(line => line.orderId))].every(orderId => issuedTradeDocuments.some(row => row.type === 'CI' && row.orderId === orderId));
  const issuedCiPl = issuedTradeDocuments.length > 0, customsFiled = customs.some(row => row.status !== 'draft');
  const unit = (lineId: string) => uiUnit(state.orderLines.find(line => line.id === lineId)?.unit);
  const blocker = readyBlocker(state, s), detailIssue=packingClientBlocker(state,s), matched = packingMatched(state, s);
  const sumFinite = (field: 'netWeight' | 'grossWeight' | 'volume') =>
    round(packingRows.reduce((sum, row) => {
      const value = typeof row[field] === 'number' ? row[field] : Number(row[field]);
      return sum + (Number.isFinite(value) ? value : 0);
    }, 0));
  const cartons = countPackingPackages(packingRows), net = sumFinite('netWeight'), gross = sumFinite('grossWeight'), volume = sumFinite('volume');
  const awaitingAcceptance = !!s.handoff && !s.accepted && !s.returned;
  const logisticsReason = !logistics ? '需要后勤出运权限' : s.returned ? '已退回业务修改，等待重新提交' : awaitingAcceptance ? '请先接手本票' : false;
  const returnReason = !logistics ? '需要后勤出运权限' : (s.factoryHandover || s.warehouseIssues?.some(issue => !issue.reversed)) ? '已有工厂交运或仓库出库记录，请先撤回' : (issued.length || customsFiled) ? '已有正式单据或非草稿报关记录，不能退回' : false;
  const hasFactory = s.lines.some(line => line.sources?.some(source => source.kind === 'factory'));
  const warehouseSources = new Set(s.lines.flatMap(line => line.sources?.flatMap(source => source.kind === 'warehouse' ? [source.stockId] : []) ?? []));
  const issuedStocks = new Set(s.warehouseIssues?.filter(issue => !issue.reversed).map(issue => issue.stockId));
  const stockLabel = (stockId:string) => {
    const stock = stockOptions.find(option => option.id === stockId) || f.stock.find(row => row.id === stockId);
    return stock ? [stock.name,stock.location].filter(Boolean).join(' · ') : uiText('库存批次');
  };
  const businessReason = business ? false : '需要订单业务权限';
  const editReason = businessReason || (f.stockMovements.some(m=>m.shipmentLink?.shipmentId===s.id) ? '已有库存出库关联，请先解除关联' : packingRows.length || issued.length || customsFiled ? '已有装箱、有效单据或申报记录，不能再改请求' : false);
  // 主管是否在订单审批名单由服务端判定；页面对其他业务员也显示，提交时由服务端拒绝。
  const canCancel = s.requesterId === me || s.lines.some(l => state.orders.find(o => o.id === l.orderId)?.ownerId === me) || canReviewOrders;
  const cancelReason = businessReason || shipmentCancelBlockers(state, s).join('；') || (!canCancel ? '仅原业务发起人、订单负责人或业务主管可取消' : false);
  const supplement=canSupplementPacking(state,s);
  const packReason = logisticsReason || (issuedCiPl&&!supplement ? '已有有效 CI 或装箱单，请先在单据中心作废原件' : customsFiled ? '已有实际申报或清关记录，请先完成外部更正' : false);
  const hold = heldShipmentRelease(state as any, s.customerId);
  const paymentBlocker = [...new Set(s.lines.map(line=>line.orderId))].map(orderId=>orderShipmentPaymentBlocker(state,orderId)).find(Boolean);
  const physicalBlocker = s.handoff && (hasFactory && !s.factoryHandover ? '请先登记工厂交运'
    : [...warehouseSources].some(stockId => !issuedStocks.has(stockId)) ? (warehouse ? '请先登记本票出库' : '待仓库完成本票出库') : false);
  const departReason = logisticsReason || (shipmentHasDeparted(s)?'本批已登记实际出运':false) || packingClientBlocker(state,s) || paymentBlocker || (!domestic && !s.documentsSentAt ? '等待业务登记对客发送 CI / PL' : !domestic && !cleared ? '出口清关尚未完成' : physicalBlocker || (!s.handoff && shipmentHandoverBlocker(state, s)) || shipmentSampleCustodyBlocker(state,s) || ((releaseGate?.held??!!hold.held) && !(releaseGate?.unusedAuthorized??!!hold.risk) ? '客户往来已冻结：须先经部门主管批准带风险放行' : false));
  const track = [
    { label: s.handoff ? '本票交接' : '业务发起', done: true, note: s.handoff ? `${s.handoff.actor} · ${shortWhen(s.handoff.at)}` : `${s.requestedBy} · ${shortWhen(s.createdAt)}` },
    ...(s.handoff ? [{label:'后勤接手',done:!!s.accepted,note:s.accepted ? `${s.accepted.actor} · ${shortWhen(s.accepted.at)}` : s.returned ? `已退回业务：${maskDetailText(s.returned.reason)}` : '待物流接手', ...(s.returned ? { noteTone: 'bad' as const } : {})}] : []),
    { label: '逐条目装箱核实', done: matched, note: packingRows.length ? `${cartons} ${s.domain === 'fabric' ? '件' : '箱'} · ${detailIssue ? '明细待核对' : matched ? '与计划一致' : '与计划不符'}` : '未装箱', noteTone: packingRows.length && !matched ? 'bad' as const : undefined },
    ...(!domestic ? [
      { label: '订舱', done: !!s.booking, note: s.booking || '未订舱' },
      { label: 'CI / PL 签发', done: tradeDocumentsComplete, note: tradeDocumentsComplete ? '已签发' : issuedTradeDocuments.length ? '部分签发' : '未签发' },
      { label: '出口报关', done: cleared, note: customs.length ? customs.map(row => CUSTOMS_LABEL[row.status] || row.status).join('、') : '未建报关记录' },
      { label: '单证准备完毕 · 交回业务', done: s.state === 'ready' || s.state === 'departed', note: s.state === 'ready' || s.state === 'departed' ? '已交回' : '未完成' },
      { label: '业务对客发送', done: !!s.documentsSentAt, note: s.documentsSentAt ? shortWhen(s.documentsSentAt) : '未登记' },
    ] : [
      { label: '发货准备完毕', done: s.state === 'ready' || s.state === 'departed', note: s.state === 'ready' || s.state === 'departed' ? '已就绪' : '未完成' },
    ]),
    { label: domestic ? '实际发货' : s.mode === 'air' ? '实际起飞' : '实际离港', done: !!s.departedAt, note: s.departedAt ? `${domestic ? '' : 'ATD '}${shortWhen(s.departedAt)}` : '未登记' },
    ...(s.state === 'departed' ? [{ label: domestic ? '到达目的地' : '到港', done: !!s.arrival, note: s.arrival ? `${domestic ? '' : 'ATA '}${shortWhen(s.arrival.at)}` : s.transport?.eta ? `ETA ${s.transport.eta}` : '未登记' }, { label: '客户签收', done: !!s.delivered, note: s.delivered ? `${shortWhen(s.delivered.at)} · ${displayCustomer(s.delivered.receiver)}` : '未登记' }] : []),
  ];
  const shipmentOrderIds = [...new Set(s.lines.map(line => line.orderId))];
  const invoiceableOrderIds = domestic ? shipmentOrderIds.filter(orderId => {
    const order = state.orders.find(o => o.id === orderId);
    if (!order || !isDomesticOrder(order) || order.currency !== 'CNY' || order.replacementSource) return false;
    if (order.governance?.contract?.kind === 'internal') return false;
    if (isOrderTerminated(order) || order.governance?.status !== 'approved' || order.governance?.cancellation?.status === 'pending') return false;
    try {
      const rem = orderRemainingMinor(state, order);
      return rem !== null && rem > 0;
    } catch {
      return false;
    }
  }) : [];
  const domesticInvoices = domestic ? (state.invoices || []).filter(inv => isDomesticVatInvoice(inv) && (inv.domesticShipmentId === s.id || shipmentOrderIds.includes(inv.orderId))) : [];
  const activeDomesticInvoices = domesticInvoices.filter(inv => !inv.voidedAt && inv.financeStatus !== 'rejected');
  return <DetailBody data-shipment-detail={s.id} heading={<div>
      <span className="mist-mono mist-muted">{s.code}</span>
      <div className="mist-h2" style={{ fontSize: 19, marginTop: 4 }}>{displayCustomer(s.customer)}</div>
    </div>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={STAGE_TONE[stage]}>{uiText(shipmentStageLabel(s, stage, domestic))}</Pill>{domestic && <Pill tone="accent">{uiText('纯内销')}</Pill>}<Pill>{uiText(s.domain === 'fabric' ? '面料业务' : '成衣业务')}</Pill>{!domestic && <Pill>{uiText(MODE_LABEL[s.mode])}</Pill>}{flags.map(flag => <Pill key={flag.key} tone="bad">{uiText(flag.label)}</Pill>)}</div>
    {s.returned && <Banner tone="warn" title={uiText("后勤已退回本票")}>{s.returned.reason}<span className="mist-row" style={{ gap: 16, marginTop: 4, flexWrap: 'wrap' }}><span>{s.returned.actor}</span><time>{shortWhen(s.returned.at)}</time>{!business && <Pill tone="neutral">{uiText('待业务员重提')}</Pill>}</span></Banner>}
    {!s.returned && stage !== 'cancelled' && (() => {
      const firstOrderId = s.lines[0]?.orderId;
      const sampleCustodyIssue = shipmentSampleCustodyBlocker(state, s);
      let bannerTone: Tone = 'accent';
      let bannerTitle = '';
      let bannerNote = '';
      let bannerActions: React.ReactNode = undefined;
      if (stage === 'intake') {
        bannerTone = 'warn';
        bannerTitle = '待物流接手';
        if (!logistics) bannerNote = '待后勤接手';
      } else if (stage === 'logistics') {
        if (!matched) {
          bannerTone = 'accent';
          bannerTitle = '待核实并分配装箱';
        } else if (!domestic && !tradeDocumentsComplete) {
          bannerTone = 'accent';
          bannerTitle = '待签发 CI / PL';
          const missingCiOrders = shipmentOrderIds.filter(orderId => !issuedTradeDocuments.some(row => row.type === 'CI' && row.orderId === orderId));
          const hasIssuedPl = issuedTradeDocuments.some(row => row.type === 'PL');
          const ciSingleOrder = missingCiOrders.length === 1 ? missingCiOrders[0] : shipmentOrderIds.length === 1 ? shipmentOrderIds[0] : undefined;
          const ciGenBlocker = ciSingleOrder ? documentGenerationBlocker(state, s, 'CI', ciSingleOrder) : null;
          const plGenBlocker = documentGenerationBlocker(state, s, 'PL');
          const issuableDraft = canDocs && !closed
            ? documents.find(row => row.status === 'draft' && (row.type === 'CI' || row.type === 'PL') && !shipmentDocIssueBlocker(state, row))
            : undefined;
          const inlineDocAction = issuableDraft
            ? <Button size="sm" icon={Stamp} disabled={locked} onClick={() => onIssueDoc(issuableDraft)}>{uiText(issuableDraft.type === 'CI' ? '签发 CI' : '签发 PL')}</Button>
            : canDocs && !closed && missingCiOrders.length > 0 && !ciGenBlocker
              ? <Button size="sm" icon={FilePlus2} disabled={locked} onClick={() => onGenerateDoc('CI', missingCiOrders.length === 1 ? missingCiOrders[0] : undefined)}>{uiText('立即生成 CI')}</Button>
              : canDocs && !closed && !hasIssuedPl && !plGenBlocker
                ? <Button size="sm" icon={FilePlus2} disabled={locked} onClick={() => onGenerateDoc('PL')}>{uiText('立即生成 PL')}</Button>
                : null;
          if (inlineDocAction || onDocuments) {
            bannerActions = <>
              {inlineDocAction}
              {onDocuments && <Button size="sm" variant="quiet" icon={FileText} onClick={onDocuments}>{uiText('处理本票单据')}</Button>}
            </>;
          }
        } else if (blocker) {
          bannerTone = 'warn';
          bannerTitle = blocker;
        } else {
          bannerTone = 'ok';
          bannerTitle = domestic ? '发货准备就绪' : '单证就绪 · 可交回业务';
        }
      } else if (stage === 'business') {
        bannerTone = 'warn';
        bannerTitle = '资料已回业务 · 待登记对客发送 CI / PL';
      } else if (stage === 'departure') {
        const departIssue = packingClientBlocker(state, s) || paymentBlocker || (!domestic && !s.documentsSentAt ? '等待业务登记对客发送 CI / PL' : !domestic && !cleared ? '出口清关尚未完成' : physicalBlocker || (!s.handoff && shipmentHandoverBlocker(state, s)) || sampleCustodyIssue || ((releaseGate?.held ?? !!hold.held) && !(releaseGate?.unusedAuthorized ?? !!hold.risk) ? '客户往来已冻结：须先经部门主管批准带风险放行' : ''));
        if (departIssue) {
          bannerTone = 'warn';
          if ((departIssue === '请先登记本票出库' || departIssue === '待仓库完成本票出库') && !warehouse) {
            bannerTitle = '待仓库完成本票出库';
            if (onInventory) bannerActions = <Button size="sm" iconRight={ArrowRight} onClick={onInventory}>{uiText('查看库存')}</Button>;
          } else {
            bannerTitle = departIssue;
          }
          if (departIssue === '出口清关尚未完成') {
            if (!customs.length && canDocs && !closed) {
              bannerActions = <Button size="sm" icon={Stamp} disabled={locked} onClick={onCreateCustomsDraft}>{uiText('建立报关草稿')}</Button>;
            } else if (onCustoms) {
              bannerActions = <Button size="sm" iconRight={ArrowRight} onClick={() => onCustoms(customs[0]?.id)}>{uiText(customs.length ? '去完成报关' : canDocs ? '去建立报关' : '查看报关')}</Button>;
            }
          } else if (paymentBlocker && departIssue === paymentBlocker && onFinance && firstOrderId) {
            bannerActions = <Button size="sm" icon={Wallet} iconRight={ArrowRight} onClick={() => onFinance(firstOrderId, s.customerId)}>{uiText('去核对收款')}</Button>;
          } else if (sampleCustodyIssue && departIssue === sampleCustodyIssue && onSamples) {
            bannerActions = <Button size="sm" iconRight={ArrowRight} onClick={onSamples}>{uiText('去处理船样')}</Button>;
          }
        } else {
          bannerTone = 'ok';
          bannerTitle = domestic ? '已就绪 · 可登记实际发货' : s.mode === 'air' ? '已就绪 · 可登记实际起飞' : '已就绪 · 可登记实际离港';
          if (!logistics) bannerNote = domestic ? '待后勤登记发货' : s.mode === 'air' ? '待后勤登记起飞' : '待后勤登记离港';
        }
      } else if (stage === 'departed') {
        bannerTone = 'ok';
        bannerTitle = shipmentStageLabel(s, stage, domestic);
        const canIssueDomesticFromBanner = domestic && !activeDomesticInvoices.length && canInvoiceWrite && invoiceableOrderIds.length > 0 && !!onDomesticInvoice;
        const hasFinance = !!onFinance && !!firstOrderId;
        const hasCustoms = !domestic && !!onCustoms;
        if (canIssueDomesticFromBanner || hasFinance || hasCustoms) {
          bannerActions = <>
            {canIssueDomesticFromBanner && <Button size="sm" icon={FilePlus2} disabled={locked} onClick={() => onDomesticInvoice!(invoiceableOrderIds[0])}>{uiText('开具国内发票')}</Button>}
            {hasFinance && <Button size="sm" variant={canIssueDomesticFromBanner ? 'quiet' : undefined} icon={Wallet} iconRight={ArrowRight} onClick={() => onFinance!(firstOrderId!, s.customerId)}>{uiText('查看收款核销')}</Button>}
            {hasCustoms && <Button size="sm" variant="quiet" onClick={() => onCustoms!(customs[0]?.id)}>{uiText('报关与退税')}</Button>}
          </>;
        }
      }
      if (!bannerTitle) return null;
      return <div data-shipment-next-banner><Banner variant="status" tone={bannerTone} title={uiText(bannerTitle)} actions={bannerActions}>{bannerNote ? uiText(bannerNote) : undefined}</Banner></div>;
    })()}
    {stage === 'cancelled' && s.cancelReason && <RecordDisclosure title="取消记录">{maskDetailText(s.cancelReason)}</RecordDisclosure>}
    {s.transport && <DetailBlock title={uiText(domestic ? '国内物流安排' : s.mode==='air'?'运输安排':'船期与集装箱')}><Facts items={domestic
      ? [
          { label: '国内承运方 / 快递', value: displayForwarder(s.transport.forwarder) || '—' },
          { label: '车牌 / 物流方式', value: s.transport.vessel || '—' },
          { label: '预计发货 / 到达', value: `${s.transport.etd || '—'} / ${s.transport.eta || '—'}` },
        ]
      : [{ label: s.mode==='air'?'航班号':'船名 / 航次', value: (s.mode==='air'?s.transport.vessel:[s.transport.vessel, s.transport.voyage].filter(Boolean).join(' ')) || '—' }, ...(s.mode==='air'&&s.transport.voyage?[{label:'航次（已有记录）',value:s.transport.voyage}]:[]), { label: 'ETD / ETA', value: `${s.transport.etd || '—'} / ${s.transport.eta || '—'}` }, { label: '货代', value: displayForwarder(s.transport.forwarder) || '—' }, { label: s.mode==='air'?'截货':'截关', value: s.transport.cutoff || '—' }, ...(s.transport.containers?.length ? [{ label: s.mode==='air'?'容器记录':'集装箱', value: s.transport.containers.map(c => [c.type, c.number, c.seal].filter(Boolean).join(' ')).join('；') }] : []), ...(s.transport.mainMark ? [{ label: '正唛', value: <span style={{ whiteSpace: 'pre-line' }}>{maskDetailText(s.transport.mainMark)}</span> }] : []), ...(s.transport.sideMark ? [{ label: '侧唛', value: <span style={{ whiteSpace: 'pre-line' }}>{maskDetailText(s.transport.sideMark)}</span> }] : [])]} /></DetailBlock>}
    {!domestic && !!s.bookingChanges?.length && <RecordDisclosure title={ui`订舱变更 · ${s.bookingChanges.length}`}>{s.bookingChanges.map((c, i) => <div key={i} className="mist-note">{shortWhen(c.at)} · {c.from} → {c.to || uiText('取消订舱')} · {maskDetailText(c.reason)}{c.fee ? ` · ${c.fee.amount} ${c.fee.currency}` : ''}</div>)}</RecordDisclosure>}
    {(business || logistics) && <ActionBar busy={locked} actions={[
      ...(logistics ? [
        { label:'接手本票', icon:CheckCircle2, onClick:onAccept, primary:true, hidden:closed || !awaitingAcceptance, guideKey:'shipment-detail.accept', guideLabel:'接手本票', sensitive:true },
        { label:'退回业务员', icon:Undo2, onClick:onReturn, reason:returnReason, hidden:closed || s.state !== 'preparing' || !s.handoff || !!s.returned },
        { label: supplement?(s.domain==='fabric'?'补充颜色明细':'补充分色分码'):'分配装箱', icon: Boxes, onClick: onPack, primary: !awaitingAcceptance && (stage === 'intake' || (stage === 'logistics' && !matched)), reason: packReason, hidden: closed, guideKey:'shipment-detail.pack', guideLabel: supplement?(s.domain==='fabric'?'补充颜色明细':'补充分色分码'):'分配装箱' },
        { label: domestic ? '更新国内物流' : '更新运输安排', icon: Anchor, onClick: onTransport, reason: logisticsReason, hidden: closed, guideKey:'shipment-detail.logistics', guideLabel: domestic ? '更新国内物流' : '更新运输安排' },
        { label:'登记工厂交运', icon:Ship, onClick:onFactoryHandover, reason:logisticsReason, hidden:closed || !s.handoff || !hasFactory || !!s.factoryHandover },
        { label: domestic ? '完成发货准备' : '完成单证准备', icon: CheckCircle2, onClick: onReady, primary: stage === 'logistics' && !blocker, reason: logisticsReason || blocker || false, hidden: s.state !== 'preparing', guideKey:'shipment-detail.ready', guideLabel: domestic ? '完成发货准备' : '完成单证准备', sensitive:true },
        { label: domestic ? '登记实际发货' : s.mode === 'air' ? '登记实际起飞' : '登记实际离港', icon: s.mode === 'air' ? Plane : Ship, onClick: onDepart, primary: stage === 'departure', reason: departReason, hidden: s.state !== 'ready', guideKey: 'shipment-detail.depart', guideLabel: domestic ? '登记实际发货' : s.mode === 'air' ? '登记实际起飞' : '登记实际离港' },
        { label: domestic ? '登记到达目的地' : '登记到港', onClick: onArrive, primary: s.state === 'departed' && !s.arrival && !s.delivered, hidden: s.state !== 'departed' || !!s.arrival, guideKey:'shipment-detail.arrive', guideLabel: domestic ? '登记到达目的地' : '登记到港' },
        { label: '登记客户签收', onClick: onDeliver, primary: s.state === 'departed' && !!s.arrival && !s.delivered, hidden: s.state !== 'departed' || !!s.delivered, guideKey:'shipment-detail.deliver', guideLabel:'登记客户签收' },
        { label: domestic ? '撤回误登记到达' : '撤回误登记到港', onClick: onReverseArrive, reason: shipmentArrivalReversalBlocker(s) || false, hidden: s.state !== 'departed' || !s.arrival || !!s.delivered },
        { label: '撤回客户签收', onClick: onReverseDeliver, reason: shipmentDeliveryReversalBlocker(s, state || undefined) || false, hidden: s.state !== 'departed' || !s.delivered },
      ] as ReasonedAction[] : []),
      ...(business ? [
        { label: '编辑出运请求', icon: Pencil, onClick: onEdit, primary: stage === 'returned' && !editReason, reason: editReason, hidden: s.state !== 'preparing' },
        { label: '登记已向客户发送CI/PL', icon: Send, onClick: onSent, primary: stage === 'business', reason: businessReason, hidden: domestic || s.state !== 'ready' },
        { label: '取消请求', icon: X, onClick: onCancel, reason: cancelReason, hidden: closed },
      ] as ReasonedAction[] : []),
    ]} />}
    <Facts items={[
      { label: '收货方', value: displayDetailConsignee(s.consignee) },
      ...(domestic
        ? [
            { label: '国内物流方式', value: [displayForwarder(s.transport?.forwarder), s.transport?.vessel].filter(Boolean).join(' · ') || uiText('国内物流') },
            { label: '快递 / 车牌单号', value: s.booking || uiText('待登记') },
            ...(s.portOfDischarge ? [{ label: '目的地', value: displayDetailPort(s.portOfDischarge) }] : []),
          ]
        : [
            { label: '运输', value: `${uiText(MODE_LABEL[s.mode])} · ${displayDetailPort(s.portOfLoading)} → ${displayDetailPort(s.portOfDischarge)}` },
            { label: '贸易术语', value: s.incoterm },
            { label: '订舱号', value: s.booking || uiText('未订舱') },
          ]),
      { label: domestic ? '计划发货日' : '计划出运日', value: <span className={flags.some(flag => flag.key === 'overdue') ? 'mist-tone-bad' : undefined}>{s.plannedDate || uiText('未定')}</span> },
      { label: '发起业务员', value: s.requestedBy },
    ]} />
    {s.note && <p className="mist-sub">{uiText("后勤要求：")}{maskDetailText(s.note)}</p>}
    {(() => {
      const pendingSamples = !closed && s.state === 'preparing' ? s.lines.flatMap(line => {
        const branch = line.productionId ? state.productions.find(row => row.id === line.productionId) : undefined;
        if (!branch) return [];
        return productionSampleRequirements(state, branch, 'shipping', s.id)
          .filter(req => !req.ok)
          .map(req => ({ branch, req }));
      }) : [];
      const custodyIssue = s.state !== 'cancelled' ? shipmentSampleCustodyBlocker(state, s) : false;
      const batchShippingSamples = s.state !== 'cancelled' ? state.fulfillment.samples.filter(sample => sample.role === 'shipping' && sample.shipmentId === s.id) : [];
      if (!pendingSamples.length && !custodyIssue && !batchShippingSamples.length) return null;
      return <DetailBlock title={uiText("出运前样品与 QC 核对")}>
        <div className="mist-col" style={{ gap: 8 }}>
          {pendingSamples.map(({ branch, req }) => (
            <div key={`${branch.id}:${req.key}`} className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Pill tone="warn">{uiText(req.label || '样品')}</Pill>
              <span className="mist-note">{maskDetailText(branch.name)} · {uiText(req.reason)}</span>
              <span className="mist-spacer" />
              {((req.taskId && (!session.canAccessView || session.canAccessView(AppView.QcWorkbench))) || (!req.taskId && (!session.canAccessView || session.canAccessView(AppView.Samples)))) && (
                <Button size="sm" variant="quiet" onClick={() => {
                  if (req.taskId) { go('qc-workbench', req.taskId, { section: 'sample', productionId: branch.id, orderLineId: branch.lineId }); return; }
                  if (req.sampleId) { go('samples', req.sampleId, { productionId: branch.id, orderLineId: branch.lineId }); return; }
                  go('samples', undefined, { productionId: branch.id, orderLineId: branch.lineId, ...(req.key === 'shipping' ? { section: 'shipment:' + s.id } : {}) });
                }}>{uiText(req.taskId ? '去处理 QC' : req.sampleId ? '去送检样品' : '去登记样品')}</Button>
              )}
            </div>
          ))}
          {batchShippingSamples.map(sample => {
            const basis = sample.shippingQuantityBasis;
            const stale = !!custodyIssue && (!basis || custodyIssue.startsWith(sample.code));
            const basisLabel = basis?.consumption ? '已随货出运' : basis?.kind === 'included' ? '大货内随货出运' : basis?.kind === 'independent' ? '另做/额外样品，不扣大货' : '未确认口径';
            const basisTone: Tone = stale ? 'warn' : basis?.consumption ? 'neutral' : basis?.kind === 'included' ? 'accent' : basis ? 'ok' : 'warn';
            return (
              <div key={`custody:${sample.id}`} className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }} data-shipping-sample-basis={sample.id}>
                <Mono>{sample.code}</Mono>
                <Pill tone={basisTone}>{uiText(basisLabel)}</Pill>
                <span className="mist-note">{maskDetailText(sample.name)} · {sample.quantity} {uiUnit(sample.unit)}{stale ? ` · ${uiText(basis ? '来源已变，请重核' : '请确认数量口径')}` : ''}</span>
                <span className="mist-spacer" />
                {canSampleWrite && !basis?.consumption && (
                  <Button size="sm" variant="quiet" disabled={locked} onClick={() => onSampleBasis(sample)}>{uiText(basis ? '修改数量口径' : '确认数量口径')}</Button>
                )}
              </div>
            );
          })}
          {custodyIssue && !batchShippingSamples.length && (
            <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Pill tone="warn">{uiText("船样数量口径")}</Pill>
              <span className="mist-note">{uiText(custodyIssue)}</span>
              <span className="mist-spacer" />
              {onSamples && <Button size="sm" variant="quiet" onClick={onSamples}>{uiText("去确认数量口径")}</Button>}
            </div>
          )}
        </div>
      </DetailBlock>;
    })()}
    <DetailBlock title={uiText("阶段轨迹")}><Checklist items={track} /></DetailBlock>
    {!!s.returnHistory?.length && <RecordDisclosure title={ui`退回记录 · ${s.returnHistory.length}`}>
      {s.returnHistory.map((record, index) => <p key={index}>{record.actor} · {shortWhen(record.at)} · {record.reason}</p>)}
    </RecordDisclosure>}
    {s.factoryHandover && <RecordDisclosure title="工厂交运记录">
      <p>{s.factoryHandover.actor} · {shortWhen(s.factoryHandover.at)} · {s.factoryHandover.evidence}</p>
      {logistics && !closed && <Button disabled={locked} onClick={onReverseFactoryHandover}>{uiText('撤回工厂交运')}</Button>}
    </RecordDisclosure>}
    {!!s.factoryHandoverHistory?.length && <RecordDisclosure title="工厂交运撤回记录">
      {s.factoryHandoverHistory.map((record,index) => <p key={index}>
        {record.actor} · {shortWhen(record.at)} · {record.evidence}
        <br/>{uiText('撤回')} · {record.reversed.actor} · {shortWhen(record.reversed.at)} · {record.reversed.evidence}
      </p>)}
    </RecordDisclosure>}
    {s.arrival?.evidence && <RecordDisclosure title={domestic ? '到达依据' : '到港依据'}>
      <p style={{ whiteSpace: 'pre-wrap' }}>{s.arrival.evidence}</p>
    </RecordDisclosure>}
    {s.delivered && (s.delivered.evidence || !!s.delivered.fileIds?.length) && <RecordDisclosure title="签收依据">
      {s.delivered.evidence && <p style={{ whiteSpace: 'pre-wrap' }}>{s.delivered.evidence}</p>}
      {!!s.delivered.fileIds?.length && <RecordFiles key={s.id} ids={s.delivered.fileIds} />}
    </RecordDisclosure>}
    <DetailBlock title={uiText("来源范围")}>
      <DataTable ariaLabel={ui`${s.code} 来源范围`} rows={s.lines} rowKey={line => line.lineId + ':' + (line.productionId || '')} columns={[
        { key: 'source', header: '准确条目', render: line => <SourceLink source={{ kind: 'orderLine', orderId: line.orderId, lineId: line.lineId, productionId: line.productionId }} /> },
        { key: 'plan', header: '计划 / 已装箱', align: 'right', render: line => { const packed = packedFor(state, s, line); return <span className={packingRows.length && packed !== line.quantity ? 'mist-tone-bad' : undefined}>{line.quantity} / {packed} {unit(line.lineId)}</span>; } },
        { key: 'factory', header: uiText('工厂确认'), hideOnMobile: true, render: line => line.factoryConfirmedAt },
      ]} />
    </DetailBlock>
    {s.handoff && <DetailBlock title={uiText('发货来源')}>
      <KeyValue items={s.lines.flatMap(line => line.sources?.map(source => ({
        label:source.kind === 'factory' ? uiText('工厂直发') : ui`仓库发货 · ${stockLabel(source.stockId)}`,
        value:`${source.quantity} ${unit(line.lineId)}`,
      })) || [])}/>
      {warehouse && !closed && [...warehouseSources].filter(stockId => !issuedStocks.has(stockId)).map(stockId =>
        <Button key={stockId} icon={Boxes} disabled={locked || awaitingAcceptance} title={awaitingAcceptance ? uiText('请先由后勤接手本票') : undefined} onClick={() => onWarehouseIssue(stockId)}>{ui`登记出库 · ${stockLabel(stockId)}`}</Button>)}
      {s.warehouseIssues?.map((issue,index) => <RecordDisclosure key={index} title={ui`出库记录 · ${stockLabel(issue.stockId)}`}>
        <p>{issue.actor} · {shortWhen(issue.at)} · {issue.evidence}</p>
        {issue.reversed && <p>{uiText('冲回')} · {issue.reversed.actor} · {shortWhen(issue.reversed.at)} · {issue.reversed.evidence}</p>}
        {warehouse && !closed && !issue.reversed && <Button disabled={locked} onClick={() => onReverseWarehouseIssue(issue.stockId)}>{uiText('冲回本票出库')}</Button>}
      </RecordDisclosure>)}
    </DetailBlock>}
    {inventory && f.stockMovements.some(m=>m.shipmentLink?.shipmentId===s.id) && <DetailBlock title={uiText('关联库存出库')}><DataTable ariaLabel={uiText('关联库存出库')} rows={f.stockMovements.filter(m=>m.shipmentLink?.shipmentId===s.id)} rowKey={m=>m.id} columns={[
      {key:'stock',header:'库存批次',preserveCell:true,render:m=>{const stock=f.stock.find(row=>row.id===m.stockId);return stock ? `${stock.name}${stock.batchNumber ? ` · ${stock.batchNumber}` : ''}` : uiText('库存不可见');}},
      {key:'quantity',header:'出库数量',align:'right',render:m=>`${stockIssueRemaining(state,m.id)} ${uiUnit(f.stock.find(row=>row.id===m.stockId)?.unit)}`.trim()},
      {key:'evidence',header:'核对依据',preserveCell:true,render:m=>m.shipmentLink?.evidence||''},
    ]}/></DetailBlock>}
    {packingRows.length > 0 && <DetailBlock title={uiText("装箱汇总")}><Facts items={[{ label: s.domain === 'fabric' ? '包件数' : '箱数', value: `${cartons} ${s.domain === 'fabric' ? uiUnit('件') : uiUnit('箱')}` }, { label: '净重 / 毛重', value: `${net} / ${gross} kg` }, { label: '体积', value: `${volume} m³` }, { label: '装箱行', value: locale === 'en-US' ? `${packingRows.length} ${uiText('行')}` : `${packingRows.length} 行` }]} /></DetailBlock>}
    {packingRows.length>0&&<RecordDisclosure title={s.domain === 'fabric' ? '逐件明细' : '逐箱明细'}><DataTable ariaLabel={uiText(s.domain === 'fabric' ? '逐件装箱明细' : '逐箱装箱明细')} rows={packingRows} rowKey={row=>row.id} columns={[
      {key:'carton',header:s.domain === 'fabric' ? '包件号' : '箱号',preserveCell:true,render:row=>row.carton},
      {key:'quantity',header:'数量',align:'right',render:row=>`${row.quantity} ${unit(row.lineId)}`},
      {key:'assortment',header:s.domain === 'fabric' ? '颜色' : '分色分码',preserveCell:true,render:row=>row.fabricColor|| (row.assortment?.length?row.assortment.map(cell=>`${cell.color} · ${cell.size} ${cell.quantity}`).join(' / '):packingSpecification(state,row.lineId)?uiText('待补录'):packingFabricSpecification(state,row.lineId)?uiText('待补录'):'—')},
    ]}/></RecordDisclosure>}
    {s.packingDetailEvidence&&<RecordDisclosure title={s.domain==='fabric'?'颜色核对记录':'分色分码核对记录'}><p>{s.packingDetailEvidence.actor} · {businessWhen(s.packingDetailEvidence.at)}</p><p>{s.packingDetailEvidence.evidence}</p></RecordDisclosure>}
    {domestic ? (
      <DetailBlock title={uiText("国内开票与应收")} aside={canInvoiceWrite && stage !== 'cancelled' && stage !== 'returned' && invoiceableOrderIds.length > 0 && onDomesticInvoice ? <Button size="sm" icon={FilePlus2} disabled={locked} data-ai-guide="shipment-detail.domestic-invoice" data-ai-guide-label={uiText("开具国内发票")} onClick={() => onDomesticInvoice(invoiceableOrderIds[0])}>{uiText("开具国内发票")}</Button> : undefined}>
        {domesticInvoices.length ? <DataTable ariaLabel={ui`${s.code} 国内发票`} rows={domesticInvoices} rowKey={inv => inv.id} columns={[
          { key: 'code', header: '发票编号', render: inv => canReadInvoices ? <TextLink onClick={() => go('invoices', inv.id)}><Mono>{inv.code}</Mono></TextLink> : <Mono>{inv.code}</Mono> },
          { key: 'kind', header: '类型', render: inv => <Pill tone="accent">{uiText(domesticInvoiceBadgeText(inv))}</Pill> },
          { key: 'amount', header: '含税金额', align: 'right', render: inv => `${fmt(inv.amount, 2)} ${inv.currency}` },
          { key: 'status', header: '状态', render: inv => {
            const status = inv.voidedAt
              ? { label: '已作废', tone: 'neutral' as Tone }
              : inv.financeStatus === 'rejected'
                ? { label: '已驳回', tone: 'bad' as Tone }
                : inv.financeStatus === 'confirmed'
                  ? { label: '已确认应收', tone: 'ok' as Tone }
                  : { label: '待财务确认', tone: 'warn' as Tone };
            return <Pill tone={status.tone}>{uiText(status.label)}</Pill>;
          } },
        ]} /> : <span className="mist-note">{uiText("纯内销发运免出口报关与 CI/PL，可直接开具国内含税发票并办理收款核销。")}</span>}
      </DetailBlock>
    ) : <DetailBlock title={uiText("单证与报关")} aside={(onDocuments || onCustoms) ? <span className="mist-row">{onDocuments && <TextLink icon={FileText} onClick={onDocuments}>{uiText("处理本票单据")}</TextLink>}{onCustoms && <TextLink onClick={() => onCustoms()}>{uiText("处理本票报关")}</TextLink>}</span> : undefined}>
      {canDocs && !closed && (() => {
        const shipmentOrderIds = [...new Set(s.lines.map(line => line.orderId))];
        const missingCiOrders = shipmentOrderIds.filter(orderId => !issuedTradeDocuments.some(row => row.type === 'CI' && row.orderId === orderId));
        const hasIssuedPl = issuedTradeDocuments.some(row => row.type === 'PL');
        const ciSingleOrder = missingCiOrders.length === 1 ? missingCiOrders[0] : shipmentOrderIds.length === 1 ? shipmentOrderIds[0] : undefined;
        const ciGenBlocker = ciSingleOrder ? documentGenerationBlocker(state, s, 'CI', ciSingleOrder) : null;
        const plGenBlocker = documentGenerationBlocker(state, s, 'PL');
        return (
          <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }} data-shipment-doc-actions>
            {missingCiOrders.length > 0 && (
              <Button size="sm" icon={FilePlus2} disabled={locked || !!ciGenBlocker} title={ciGenBlocker ? uiText(ciGenBlocker) : undefined} data-ai-guide="shipment-detail.ci" data-ai-guide-label={uiText("生成商业发票 CI")} data-ai-sensitive="true" onClick={() => onGenerateDoc('CI', missingCiOrders.length === 1 ? missingCiOrders[0] : undefined)}>{uiText("生成 CI")}</Button>
            )}
            {!hasIssuedPl && (
              <Button size="sm" icon={FilePlus2} disabled={locked || !!plGenBlocker} title={plGenBlocker ? uiText(plGenBlocker) : undefined} data-ai-guide="shipment-detail.pl" data-ai-guide-label={uiText("生成装箱单 PL")} data-ai-sensitive="true" onClick={() => onGenerateDoc('PL')}>{uiText("生成 PL")}</Button>
            )}
            {customs.length === 0 && (
              <Button size="sm" icon={Stamp} disabled={locked} data-ai-guide="shipment-detail.customs" data-ai-guide-label={uiText("一键建报关草稿")} data-ai-sensitive="true" onClick={onCreateCustomsDraft}>{uiText("一键建报关草稿")}</Button>
            )}
          </div>
        );
      })()}
      {documents.length ? <DataTable ariaLabel={ui`${s.code} 单据`} rows={documents} rowKey={row => row.id} columns={[
        { key: 'type', header: '类型', render: row => documentTypeLabel(row.type) },
        { key: 'number', header: '编号 · 版本', render: row => <div className="mist-col" style={{ gap: 2 }}><span>{row.number || uiText('未编号')} · v{row.version}</span>{row.externalRef && <small className="mist-muted">{ui`外部号 ${row.externalRef}`}</small>}</div> },
        { key: 'status', header: '状态', render: row => { const st = documentStatus(row); return <Pill tone={st.tone}>{uiText(st.label)}</Pill>; } },
        { key: 'actions', header: '操作', align: 'right', render: row => {
          const isCiPl = row.type === 'CI' || row.type === 'PL';
          const canPreview = row.fileIds.length > 0;
          const canIssueRow = canDocs && row.status === 'draft' && isCiPl;
          const issueProblem = canIssueRow ? shipmentDocIssueBlocker(state, row) : '';
          const staleGenerated = canIssueRow && !closed && !!generatedDocumentIssueProblem(state, row);
          const regenBlocker = staleGenerated ? documentGenerationBlocker(state, s, row.type as 'CI' | 'PL', row.orderId || undefined) : null;
          return <span className="mist-row" style={{ justifyContent: 'flex-end', gap: 4, flexWrap: 'wrap' }}>
            {canDocs && row.status === 'draft' && row.type === 'CI' && onEditDocExternalRef && <Button size="sm" variant="quiet" icon={Pencil} disabled={locked} onClick={() => onEditDocExternalRef(row)}>{uiText("外部号")}</Button>}
            {canPreview && <Button size="sm" variant="quiet" icon={Eye} disabled={locked} onClick={() => onPreviewDoc(row)}>{uiText("预览")}</Button>}
            {staleGenerated && <Button size="sm" variant="quiet" icon={FilePlus2} data-ai-sensitive="true" disabled={locked || !!regenBlocker} title={regenBlocker ? uiText(regenBlocker) : undefined} onClick={() => onGenerateDoc(row.type as 'CI' | 'PL', row.orderId || undefined)}>{uiText("重新生成")}</Button>}
            {canIssueRow && <Button size="sm" variant="quiet" icon={Stamp} disabled={locked || !!issueProblem} title={issueProblem ? uiText(issueProblem) : undefined} onClick={() => onIssueDoc(row)}>{uiText("签发")}</Button>}
            {row.type === 'CI' && row.status === 'issued' && row.invoiceId && canReadInvoices && <Button size="sm" variant="quiet" iconRight={ArrowRight} onClick={() => go('invoices', row.invoiceId!)}>{uiText("查看应收")}</Button>}
          </span>;
        } },
      ]} /> : <span className="mist-note">{uiText("尚无单据")}</span>}
      {customs.map((row, idx) => (
        <div key={row.id} className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }} data-shipment-customs={row.id}>
          <Mono>{row.code}</Mono>
          <Pill tone={CUSTOMS_TONE[row.status] || 'warn'}>{uiText(CUSTOMS_LABEL[row.status] || row.status)}</Pill>
          {row.declarationNo && <span className="mist-note">{row.declarationNo}</span>}
          <span className="mist-spacer" />
          {onCustoms && <Button size="sm" variant="quiet" data-ai-guide={idx === 0 ? 'shipment-detail.customs' : undefined} data-ai-guide-label={idx === 0 ? uiText(row.status === 'draft' ? '完善报关商品项' : '查看报关') : undefined} onClick={() => onCustoms(row.id)}>{uiText(row.status === 'draft' ? '完善报关商品项' : '查看报关')}</Button>}
        </div>
      ))}
    </DetailBlock>}
    {(() => {
      const shippingSamples = f.samples.filter(sample => sample.shipmentId === s.id);
      const shippingChecks = s.lines.flatMap(line => { const branch = state.productions.find(row => row.id === line.productionId); return branch ? productionSampleRequirements(state, branch, 'shipping', s.id) : []; });
      if (!shippingSamples.length && !shippingChecks.length) return onSamples ? <div className="mist-row mist-module-actions"><Button onClick={onSamples}>{uiText("处理本票船样")}</Button></div> : null;
      return <DetailBlock title={uiText("船样状态")} aside={onSamples ? <Button size="sm" onClick={onSamples}>{uiText("处理本票船样")}</Button> : undefined}>
        {shippingSamples.map(sample => <div key={sample.id} className="mist-row"><Mono>{sample.code}</Mono><span>{sample.name}</span><span className="mist-note">{sample.quantity} {sample.unit}{sample.color ? ` · ${sample.color}` : ''}{sample.size ? ` · ${sample.size}` : ''}</span></div>)}
        {shippingChecks.map((check, idx) => <div key={idx} className="mist-row"><Pill tone={check.ok ? 'ok' : 'warn'}>{uiText(check.ok ? '船样已确认' : '待确认')}</Pill><span className="mist-note">{uiText(check.label ? `${check.label} · ${check.reason}` : check.reason)}</span></div>)}
      </DetailBlock>;
    })()}
    {!!s.documentDispatches?.length && <DetailBlock title={uiText("对客发送记录")}><Timeline events={s.documentDispatches.map(dispatch => { const extra = [dispatch.channel, displayCustomer(dispatch.recipient), dispatch.evidence].filter(Boolean).join(' · '); const sep = locale === 'en-US' ? ', ' : '、'; const colon = locale === 'en-US' ? ': ' : '：'; return { who: dispatch.actor, when: businessWhen(dispatch.at), text: `${uiText('已登记发送')}${colon}${dispatch.documentIds.map(id => f.documents.find(row => row.id === id)?.number || uiText('历史单据')).join(sep)}${extra ? ` · ${extra}` : ''}` }; })} /></DetailBlock>}
    {s.departureEvidence&&<RecordDisclosure title={domestic ? '发货依据' : s.mode === 'air' ? '起飞依据' : '离港依据'}>{s.departureEvidence}</RecordDisclosure>}<DetailBlock title={uiText("附件")}><RecordFiles key={s.id} ids={s.fileIds} /></DetailBlock>
    <RecordDisclosure title="处理记录"><Events entity="shipment" id={s.id} /></RecordDisclosure>
  </DetailBody>;
}
