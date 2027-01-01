import { generatedDocumentIssueProblem } from './mistDocumentGeneration';
import { readLetterOfCredits } from './mistLetterOfCredit';
import {confirmShippingSampleBasis,consumeShipmentSamples,initializeShippingSampleBasis,shipmentSampleCustodyBlocker,shippingSampleMovementBlocker,shipmentHasDeparted,type ShippingSampleBasisInput} from './mistShipmentSampleCustody';
import {domesticShipmentDepartureRequirements,isDomesticOrder,isDomesticShipment,shipmentTradeScopeConflict} from './mistDomesticTrade';
import {openCommercialSampleLoan,returnCommercialSampleLoan,commercialSampleHasLoan,unresolvedCommercialLoanSource,type CommercialSampleSourceSelection} from './mistCommercialSampleLoan';
import {isSampleLoanHold,sampleLoanHoldOpen,ordinarySampleLoanReserved,type StockSampleLoanHold} from './mistStockSampleLoan';
import {notifyMist,notificationOwners,notificationTargetOwners} from './mistNotifications';
import {fixedShipmentReceivableDueProblem,shipmentReceivableDueCondition,type ReceivableDueCondition} from './mistTradeTerms';
import {stableJson} from './stableJson';
import { isCalendarDay, nextMonthCode, nextSerialCode, parseStrictBusinessInstant } from './mistBusinessClock';
import {packingBreakdownBlocker,packingFabricSpecification,packingFabricColorError,packingPhysicalKey,packingSkuError,canonicalPackingSkus,canSupplementPacking,type PackingSku} from './mistPackingBreakdown';
import {recordReplacementExportReview,replacementDeclaredUnitPrice,type ReplacementExportCommand,type ReplacementExportReview} from './mistClaimReplacement';
import { normalizeFabricStageTerms, fabricStageSubmitProblem, fabricStageTermsText, type FabricStageTerms } from './mistFabricStage';
import { aqlOutcome, assertConclusionMatches, fabricOutcome, normalizeAql, normalizeFabricInspection, normalizeFabricQcMeasurements, normalizeGarmentChecks, type AqlInspection, type AqlOutcome, type FabricInspection, type FabricOutcome, type GarmentPackagingChecks } from './mistQcInspection';
import { DOCUMENT_TYPES, isOwnDocumentType, POST_DEPARTURE_TYPES, type BillOfLadingDetails, type ShipmentDocumentType } from './mistDocumentTypes';
import type { GeneratedDocRecord } from './mistGeneratedDocument';
import { applyDocumentGeneration, type DocumentGenerationCommand } from './mistDocumentGeneration';
import { applyStockOperation, assertStockMovementCapacity, assertSupplierWarehouseAvailable, autoIssueForDeparture, issueWarehouseShipment, positionWarehouseId, releaseWarehouseShipmentReservations, replaceWarehouseShipmentReservations, reverseWarehouseShipmentIssue, stockOperationPermission, stripWarehousePrefix, warehouseShipmentIssueBlocker, STOCK_OPERATION_COMMANDS, type StockCount, type StockOperationCommand, type StockTransfer } from './mistStockOperations';
import { applyQcDispositionCommand, qcConcessionReleases, type QcDisposition, type QcDispositionCommand } from './mistQcDisposition';
import { activeProductionIntake, applyProductionIntake, type ProductionIntakeCommand, type ProductionIntakeRound, type ProductionObservation } from './mistProductionIntake';
import {garmentMaterialFingerprint,assertGarmentMaterial,assertGarmentProcurement,garmentFinishedPurchaseProblem,garmentDeliveryQuantityProblem,normalizeInternalSupply,materialDeliveryRequired,isFabricStageMaterial,isFabricIntermediateProcessing,isFabricStageSource,prepareMaterialDelivery,confirmMaterialDelivery,assertMaterialSender,assertMaterialReturnReversal,materialIssueReturnTotals,type MaterialDeliveryLink,type MistMaterialKind,type InternalFabricContext} from './mistInternalFabric';
import {sampleSendPurpose,sampleSendBlocker,SAMPLE_SEND_PURPOSES,type SampleSendPurpose} from './mistSampleSending';
import {assertOrderDepositCovered,assertOrderFundingAfterInvoiceRemoval,assertOrderShipmentPaymentCovered} from './mistOrderFunding';
import {assertMistOrderApproved,assertMistOrderOpen} from './mistOrderGovernance';
import { preparePurchaseDocumentSnapshot, purchaseDocumentFingerprint, type PurchaseDocumentArtifact, type PurchaseDocumentRecord } from './mistPurchaseDocument';
/** Actual fulfillment records in the persisted Mist workspace. No fixture import. */
import { DEVELOPMENT_BILLING_LOCK } from './mistDevelopmentBilling';
import { developmentFactoryWorkBlocker } from './mistDevelopmentTaskLifecycle';
import { minorVersions } from './mistDevelopmentRounds';
import { normalizeShippingSampleSizes } from './mistShippingSample';
import { productionQuantityBasis } from './mistProductionQuantity';
import { productionSampleRequirements, type ProductionSampleEvidence } from './mistProductionSamples';
import {developmentDomain,sampleUnitAllowsDecimal,validFabricSample} from './mistDevelopmentDomain';
import { MAX_MONEY_MINOR_BIG, MistCommandError, MIST_LOGISTICS_DUTY, declaredLineAmountMinor, isCreditApplicationActive, isRecord, lineAmount, lineAmountMinor, mistMoneyMinor, mistOrderOwnerIds, isActiveMistInvoice, isRecognizedMistInvoice, purchaseLineAmount, purchaseLineAmountMinor } from './mistWorkspacePure';
import { purchasePrepaidMinor, purchasePrepaymentMovedOutMinor, settlementDeductionMinor } from './mistPayables';
import { customsAmendRebateImpact } from './mistExportRebate';
const assertMistOrderDeposit = (state: MistState, orderId: string): void => {
  assertMistOrderApproved(state, orderId);
  assertOrderDepositCovered(state, orderId);
};
import { mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { resolveMember } from './mistAccounts';
import type { MistState, MistContext, MistCommandResult, MistQc, MistTarget, MistProduction } from './mistWorkspace';
import { resolveEffectiveReviewers, reviewDecision, type MistReviewTask } from './mistReview';
import { supplierBusinessDay, productionSupplierUnavailableReason, supplierUnavailableReason } from './mistSupplierStatus';
import {procurementCurrencyProblem} from './mistProcurementCurrency';
import { heldShipmentRelease, relationHoldReason, supplierRelationArchivedReason } from './mistRelationHold';
import { assertOrderLineOpen, assertShipmentWithinTolerance, isLineClosed, orderInvoiceCapProblem } from './mistOrderClosure';
import {applyCustomsDeclarationCommand,customsItemsStale,CUSTOMS_DECLARATION_COMMANDS,type CustomsClassification,type CustomsDeclarationCommand,type CustomsDeclarationItem} from './mistCustomsDeclaration';
import {applyClaimInventoryCommand,claimInventoryPermission,type ClaimInventoryCommand,type ClaimInventoryWarehouse,type ClaimReturnReceipt,type ClaimReceivedRecord} from './mistClaimInventory';
import { normalizeManualSampleLinks, type ManualSampleLinks, type ManualSampleLinkEdit } from './mistManualSample';
import { applyShippingPlanCommand, markShippingPlanConverted, reconcileConvertedShippingPlan, releaseShippingPlansForShipment, validateShipmentPlanLink, SHIPPING_PLAN_COMMANDS, type FulfillmentShippingPlan, type ShippingPlanCommand, type ShippingPlanLine } from './mistShippingPlan';
export type { FulfillmentShippingPlan, ShippingPlanCommand, ShippingPlanLine };
export type FulfillmentSource = {
    kind: 'version';
    devId: string;
    versionId: string;
} | {
    kind: 'orderLine';
    orderId: string;
    lineId: string;
    productionId?: string;
} | {
    kind: 'manual';
    description: string;
};
export type FulfillmentPosition = { location: string; available: number };
/** Incoming originals are case-owned physical samples, never factory results or QC sources. */
export type DevelopmentIncomingSource={kind:'developmentIncoming';devId:string;receiptId:string};
export type FulfillmentSampleSource=FulfillmentSource|DevelopmentIncomingSource;
export type IncomingReceiptInfo={receivedAt:string;providerKind:'customer'|'internal';providerId:string;providerName:string;contact:string;recordedAt:string;recordedBy:string;recordedById:string};
export type IncomingDelivery={kind:'courier'|'handover';recipient:string;address:string;carrier:string;trackingNo:string;evidence:string};
export type IncomingTaskTransfer={dispatchId:string;devId:string;taskVersionId:string;supplierId:string;supplierName:string;returnExpected:boolean;direction:'out'|'return';occurredAt:string;delivery:IncomingDelivery;returnBatchId?:string;expenseId?:string;postage?:{amount:number;currency:string;zeroReason:string}};
export type FulfillmentSampleRole = 'pp' | 'pioneer' | 'head' | 'shipping';
export type FulfillmentSizeQuantity = { size: string; quantity: number };
export type FulfillmentProductionFact = {
    productionId: string;
    sizes: FulfillmentSizeQuantity[];
    revision: number;
    intakes?: ProductionIntakeRound[];
    observations?: ProductionObservation[];
    release?: { at: string; actor: string; note: string; sampleChecks?: ProductionSampleEvidence[] };
    completion?: { quantityBasis?: {scope:'total'|'size';note:string;version:number}; id: string; quantity: number; sizeQuantities: FulfillmentSizeQuantity[]; date: string; at: string; actor: string; evidence: string; fileIds: string[] };
    /** 已撤回的误登记最终完工记录（留痕，不静默抹除）。 */
    reversedCompletions?: Array<NonNullable<FulfillmentProductionFact['completion']> & { reversedAt: string; reversedBy: string; reason: string }>;
    customerAcceptance?: { at: string; actor: string; note: string; completionId: string; fileIds?: string[] };
    /** 异常暂停：暂停期间不得推进进度、完工、出运或加工收货；QC 可继续检查。 */
    hold?: FulfillmentProductionHold;
    holdLog?: (FulfillmentProductionHold & { resumedAt: string; resumedBy: string; resumeNote: string })[];
};
export const PRODUCTION_HOLD_CATEGORIES = { quality: '质量问题', material: '缺料 / 物料问题', customer: '客户要求暂停', factory: '工厂产能 / 停工', other: '其他' } as const;
export type FulfillmentProductionHold = { at: string; actor: string; category: keyof typeof PRODUCTION_HOLD_CATEGORIES; reason: string };
export type FulfillmentSample = {
    manualLinks?:ManualSampleLinks;
    shippingQuantityBasis?:import('./mistShipmentSampleCustody').ShippingSampleQuantityBasis;
    shippingQuantityBasisHistory?:import('./mistShipmentSampleCustody').ShippingSampleQuantityBasis[];
    id: string;
    code: string;
    name: string;
    category: string;
    form: string;
    unit: string;
    quantity: number;
    available: number;
    location: string;
    positions?: FulfillmentPosition[];
    size: string;
    /** One shipping submission's actual physical size/count members; never inferred from the production plan. */
    sizeQuantities?:FulfillmentSizeQuantity[];
    color: string;
    source: FulfillmentSampleSource;
    incoming?:IncomingReceiptInfo;
    /** Trusted registering account for a manual sample. Never inferred for legacy records or accepted from a client. */
    registeredById?: string;
    sourceSampleCode?: string;
    /** Approved full-package material plan when this PP was physically recorded. */
    materialPlan?: string;
    role?: FulfillmentSampleRole;
    shipmentId?: string;
    qualityRevision?: number;
    fileIds: string[];
    note: string;
    createdAt: string;
};
export type SampleMovement = {
    commercialLoan?:import('./mistCommercialSampleLoan').CommercialSampleLoan;
    /** Response-only return facts when inventory identities are not readable. */
    commercialReturn?:{location:string;quantity:number;unit:string};
    shipmentLink?:{shipmentId:string;shipmentCode:string;quantityBasisId:string;departureAt:string;recordedAt:string;retrospective:boolean};
    id: string;
    sampleId: string;
    /** scrap：报废 / 销毁；returnFactory：退还工厂。两者都是永久出库，须写原因。 */
    kind: 'receive' | 'lend' | 'return' | 'send' | 'move' | 'scrap' | 'returnFactory';
    quantity: number;
    person: string;
    location: string;
    note: string;
    at: string;
    actor: string;
    loanId?: string;
    expectedReturn?: string;
    /** Bound borrower account; empty means explicitly unbound, absent means a legacy name-only loan. */
    borrowerId?: string;
    sourceLocation?: string;
    /** BB-DEV-8：由开发案版本详情寄样生成的寄出流水，回链准确开发案、版本与寄样记录。 */
    development?: { devId: string; versionId: string; dispatchId: string };
    trackingNo?: string;
    /** ord15：寄出的快递公司与去向，与运单号分开记录。 */
    carrier?: string;
    destination?: string;
    /** ord17：寄出登记的寄样费，同时记入订单费用台账（expenseId）。 */
    fee?: { amount: number; currency: string; expenseId?: string };
    sendPurpose?:SampleSendPurpose;
    incomingTransfer?:IncomingTaskTransfer;
    referenceTransfer?:import('./mistDevelopmentSampleReferences').DevelopmentReferenceTransfer;
};
export type QcBusinessConfirmation = { result:'approved'|'rejected';note:string;actor:string;actorId?:string;at:string;reportId?:string };
export type QcBusinessContinuation = { reportId:string;actor:string;actorId?:string;at:string;note:string };
export type QcBusinessEvidenceArchive = {
    id:string;reportId?:string;qualityRevision?:number;
    reason:'sample_changed'|'new_report'|'confirmation_changed'|'continuation_changed';
    confirmation?:QcBusinessConfirmation;continued?:QcBusinessContinuation;
    archivedAt:string;archivedBy:string;archivedById?:string;
};
export type FulfillmentQcTask = {
    id: string;
    code: string;
    source: Exclude<FulfillmentSource, {
        kind: 'manual';
    }>;
    domain: 'garment' | 'fabric';
    kind: 'sample' | 'production' | 'quarantine' | 'incoming' | 'patrol';
    /** Incoming inspection (IQC): the exact received lot held for inspection; released or rejected by the result. */
    incoming?: { receiptId: string; stockId: string; quantity: number; unit: string; name: string; releasedAt?: string; rejectedQuantity?: number };
    /** Exact returned stock movement; never a production or sample QC substitute. */
    quarantine?: { returnId: string; stockId: string; quantity: number; unit: string; name: string; disposedAt?: string };
    sampleId?: string;
    factory: string;
    location: string;
    contact: string;
    due: string;
    requestedBy: string;
    requesterId?: string;
    assignee: string;
    assigneeId?: string;
    state: 'pending' | 'working' | 'reported' | 'blocked' | 'awaiting_business';
    reportIds: string[];
    createdAt: string;
    businessConfirmation?: QcBusinessConfirmation;
    businessContinued?: QcBusinessContinuation;
    /** Superseded business evidence; never used as the current approval. */
    businessHistory?: QcBusinessEvidenceArchive[];
    /** Production NOK handling (rework / concession / chargeback), append-only. */
    dispositions?: QcDisposition[];
};
export type FulfillmentQcReport = {
    id: string;
    location?: string;
    taskId: string;
    result: MistQc['result'];
    report: string;
    opinion: string;
    measurements: NonNullable<MistQc['measurements']>;
    fabricMeasurements?: NonNullable<MistQc['fabricMeasurements']>;
    fileIds: string[];
    reviewer: string;
    reviewedAt: string;
    previousReportId?: string;
    scopeRevision?: number;
    sizeChecks?: Array<{ size: string; inspected: number; result: 'pass' | 'reject'; evidence: string }>;
    /** Garment AQL sampling with classified defects; the outcome is derived, never typed. */
    aql?: AqlInspection & { outcome: AqlOutcome };
    /** Fabric four-point inspection and lab results. */
    fabricInspection?: FabricInspection & { outcome: FabricOutcome };
    /** Garment packaging, labelling and metal/needle detection checks. */
    garmentChecks?: GarmentPackagingChecks;
};
export type FulfillmentPurchase = {
    id: string;
    code: string;
    /** 合并采购合同分组：同一份对外 PO 下的多个订单条目共享 groupId 与合并合同号 groupCode。 */
    groupId?: string;
    groupCode?: string;
    orderId: string;
    lineId: string;
    kind: 'material' | 'finished' | 'processing';
    materialKind?: MistMaterialKind;
    /** Fabric staged outsourcing: greige bought by weight states its kilograms per metre; the dyeing contract states its agreed processing loss. */
    stageTerms?: FabricStageTerms;
    /** Incoming inspection required: material received into our warehouse is held until its IQC task closes. */
    iqcRequired?: boolean;
    domain: 'garment' | 'fabric';
    supplierId: string;
    supplier: string;
    description: string;
    quantity: number;
    unit: string;
    price: number;
    /** 服务端读投影脱敏标记（不落库）。 */
    priceMasked?: boolean;
    currency: string;
    due: string;
    terms: string;
    destination: string;
    note: string;
    fileIds: string[];
    state: 'draft' | 'pending' | 'approved' | 'rejected' | 'cancelled';
    /** 已批准合同未执行即取消（无收货、无结算、无票据）；已付预付须选择退款或转抵。取消后不恢复，需要时重新建单。 */
    cancellation?: { at: string; actor: string; actorId?: string; reason: string; prepaid: number; prepayment?: 'refund' | 'transfer'; targetPurchaseId?: string; targetPurchaseCode?: string };
    /** 整单转给其他供应商（原合同取消、新供应商草稿重新审批）。 */
    transferredTo?: { purchaseId: string; purchaseCode: string; supplierId: string; supplier: string; reason: string; at: string; actor: string };
    transferredFrom?: { purchaseId: string; purchaseCode: string; supplierId: string; supplier: string; reason: string };
    requesterId: string;
    createdBy: string;
    createdAt: string;
    submittedAt?: string;
    reviewerIds: string[];
    configVersions: Record<string, number>;
    decision?: {
        actorId: string;
        actor: string;
        at: string;
        decision: 'approved' | 'rejected';
        note: string;
    };
    received: number;
    /** Factory-to-warehouse dispatches in transit or received via explicit transfer. */
    warehouseTransfers?: FulfillmentWarehouseTransfer[];
    documents?: PurchaseDocumentRecord[];
    revisionHistory?: FulfillmentPurchaseRevision[];
    offlineSend?: { at: string; actor: string; evidence: string; fileIds: string[]; revision: number };
    supplierConfirmation?: { at: string; actor: string; evidence: string; confirmedDue: string; originalConfirmedDue?: string; fileIds: string[]; revision: number };
    /** 供应商确认时改写的合同交期（原交期保留）。 */
    dueChanges?: { from: string; to: string; reason: string; at: string; actor: string }[];
    /** sup11：已批准合同的变更（数量 / 单价 / 交期），交供应商承诺审批人审批，批准后生效并形成新的合同版本。 */
    amendments?: FulfillmentPurchaseAmendment[];
};
export type FulfillmentPurchaseTerms = { quantity: number; price: number; due: string };
export type FulfillmentPurchaseAmendment = {
    id: string; from: FulfillmentPurchaseTerms; to: FulfillmentPurchaseTerms; reason: string; evidence: string; fileIds: string[];
    state: 'pending' | 'approved' | 'rejected' | 'withdrawn'; requesterId: string; requester: string; submittedAt: string; reviewerIds: string[]; configVersions: Record<string, number>;
    decision?: { actorId: string; actor: string; at: string; decision: 'approved' | 'rejected'; note: string }; withdrawnAt?: string;
};
export type FulfillmentPurchaseRevision = {
    revision: number;
    submittedAt: string;
    requesterId: string;
    reviewerIds: string[];
    configVersions: Record<string, number>;
    snapshot: Pick<FulfillmentPurchase, 'orderId' | 'lineId' | 'kind' | 'materialKind' | 'stageTerms' | 'iqcRequired' | 'supplierId' | 'supplier' | 'description' | 'quantity' | 'unit' | 'price' | 'currency' | 'due' | 'terms' | 'destination' | 'note' | 'fileIds'>;
    decision?: FulfillmentPurchase['decision'];
};
export type FulfillmentWarehouseTransfer = {
    id: string;
    warehouseId: string;
    quantity: number;
    evidence: string;
    at: string;
    actor: string;
    actorId?: string;
};
export type FulfillmentReceipt = {
    id: string;
    materialDelivery?: MaterialDeliveryLink;
    factoryTransferId?: string;
    purchaseId: string;
    quantity: number;
    rejected: number;
    destination: 'warehouse' | 'supplier';
    location: string;
    date: string;
    evidence: string;
    fileIds: string[];
    actor: string;
    createdAt: string;
    /** 拒收货物的退换登记：replace=供应商补发（后续另行收货），noReplace=退回不补（短交，按实收结算）。 */
    returns?: FulfillmentReceiptReturn[];
    /** Keep original acceptance quantities and evidence when goods fail a later receiving check. */
    postReceiptRejections?: { id: string; quantity: number; previousQuantity: number; previousRejected: number; location: string; evidence: string; actor: string; at: string; stockMovementId: string }[];
    /** 误登记收货冲回留痕（库存未动用、未结算、未开票、未最终完工时允许冲回）。 */
    reversed?: { at: string; actor: string; reason: string; stockMovementId?: string };
};
/** sup19: returnNo / freight / deduction give finance a basis; a deduction (and supplier-borne freight) is carried into the next settlement of the purchase as a dispute line. */
export type FulfillmentReceiptReturn = { id: string; quantity: number; disposition: 'replace' | 'noReplace'; date: string; evidence: string; returnNo?: string; freight?: number; freightBy?: 'supplier' | 'us'; deduction?: number; actor: string; at: string; reversed?: { at: string; actor: string; reason: string } };
/** 某次收货中已登记退换（未冲回）的拒收数量。 */
export function receiptReturnedQuantity(receipt: FulfillmentReceipt, disposition?: FulfillmentReceiptReturn['disposition']) { return (receipt.returns || []).filter(r => !r.reversed && (!disposition || r.disposition === disposition)).reduce((n, r) => Math.round((n + r.quantity) * 1e6) / 1e6, 0); }
export type FulfillmentStock = {
    id: string;
    purchaseId?: string;
    receiptId?: string;
    sourceKind?: 'purchase' | 'claimReturn' | 'other';
    /** Other receipts (customer-supplied material, sample cloth, leftover or production returns): reason and evidence. */
    otherReceipt?: { reason: OtherReceiptReason; source: string; evidence: string; unitCost?: number; currency?: string; /** 服务端读投影脱敏标记（不落库）。 */ costMasked?: boolean };
    /** Dye lot / shade and roll list (fabric packing list) as delivered. */
    dyeLot?: string;
    shade?: string;
    rolls?: StockRoll[];
    /** Quantities held for an order line or processing contract; still in stock but not freely usable. */
    reservations?: StockReservation[];
    claimId?: string;
    dispositionId?: string;
    goodsId?: string;
    invoiceId?: string;
    returnReceiptId?: string;
    receivedEventId?: string;
    orderId: string;
    lineId: string;
    name: string;
    unit: string;
    quantity: number;
    available: number;
    onHand?: number;
    locked?: number;
    /** 委外加工回交入我方仓库的成品：锁定待该生产分支终期 QC 通过后放行（与来料 IQC 的 locked 同一机制，不另建检验任务）。 */
    pendingBranchQc?: boolean;
    warehouseId?: string;
    batchNumber?: string;
    ownership?: 'Owned' | 'Transferred';
    ownerCustomerId?: string;
    ownershipDate?: string;
    ownershipEvidence?: string;
    location: string;
    positions?: FulfillmentPosition[];
    owner: string;
    createdAt: string;
};
export type StockRoll = { roll: string; quantity: number; weightKg?: number };
/** `issued` is the part already taken out by issues against this reservation; the rest stays held until issued or released. */
export type StockReservation = { id: string; shipmentId?: string; orderId: string; lineId: string; purpose: string; quantity: number; issued?: number; at: string; actor: string; releasedAt?: string; releasedBy?: string; releaseReason?: string;sampleLoan?:StockSampleLoanHold;sampleLoanAllocations?:Array<{loanId:string;quantity:number;returned:number}> };
export const OTHER_RECEIPT_REASONS = { customer: '客供料', sample: '样布 / 样品料', leftover: '余料退回', productionReturn: '生产退料', other: '其他' } as const;
export type OtherReceiptReason = keyof typeof OTHER_RECEIPT_REASONS;
export type FulfillmentStockMovement = {
    sampleLoan?:{sampleId:string;loanId:string;returnId?:string};
    id: string;
    materialDelivery?: MaterialDeliveryLink;
    stockId: string;
    kind: 'receive' | 'issue' | 'return' | 'move' | 'lock' | 'unlock' | 'scrap' | 'reject' | 'adjust' | 'transferOut' | 'transferIn' | 'reserve' | 'release' | 'reverse';
    /** Stock count adjustment: the signed difference and the count it belongs to. */
    countId?: string;
    transferId?: string;
    quantity: number;
    location: string;
    person: string;
    note: string;
    at: string;
    actor: string;
    issueId?: string;
    sourceLocation?: string;
    unit?: string;
    warehouseId?: string;
    goodsId?: string;
    receivedEventId?: string;
    onHandBefore?: number;
    onHandAfter?: number;
    lockedBefore?: number;
    lockedAfter?: number;
    /** Rejected part frozen at return time; explicit 0 means accepted surplus, absent preserves legacy interpretation. Not available until disposed. */
    quarantinedQuantity?: number;
    quarantineTaskId?: string;
    /** Response-only warehouse handoff; never grants access to the QC report. */
    quarantineAction?: 'release' | 'dispose';
    quarantineDisposition?: { decision: 'release' | 'supplierReturn' | 'scrap'; taskId: string; reportId: string; movementId: string; evidence: string; actor: string; at: string; recoveryDecision?: {id:string;actorId:string;actor:string;at:string;amount:number;amountMasked?:boolean;currency:string;reason:string}; recoveryHistory?: Array<{id:string;actorId:string;actor:string;at:string;amount:number;amountMasked?:boolean;currency:string;reason:string;revokedAt:string;revokedBy:string;revokeReason:string}>; noRecoveryDecision?: {actorId:string;actor:string;at:string;evidence:string}; noRecoveryHistory?: Array<{actorId:string;actor:string;at:string;evidence:string;revokedAt:string;revokedBy:string;reason:string}>; financeReviews?: Array<{ id:string; outcome:'noRecovery'|'recovery'; evidence:string; actorId:string; actor:string; at:string; reversed?:{actorId:string;actor:string;at:string;reason:string} }> };
    quarantineReturnId?: string;
    /** Explicitly reconciled physical issue; independent of shipment documents. */
    shipmentLink?: { shipmentId: string; productionId: string; evidence: string; actor: string; at: string };
    shipmentLinkHistory?: Array<{ shipmentId: string; productionId: string; evidence: string; actor: string; at: string; unlinkedAt: string; unlinkedBy: string; unlinkReason: string; correctionEvidence?: string; correctedShipmentId?: string }>;
    /** A corrected departure without a replacement is unresolved, not warehouse stock. */
    shipmentCorrectionHold?: { at: string; actor: string; reason: string };
};
export type ShipmentLineSource =
    | { kind: 'factory'; quantity: number }
    | { kind: 'warehouse'; stockId: string; quantity: number };
export type ShipmentLine = {
    lineId: string;
    orderId: string;
    productionId?: string;
    quantity: number;
    factoryConfirmedAt: string;
    sources?: ShipmentLineSource[];
};
export type ShipmentHandoff = { at: string; actor: string; actorId?: string; scope: true; terms: true; payment: true };
export type ShipmentAcceptance = { at: string; actor: string; actorId?: string };
export type ShipmentFactoryHandover = { at: string; actor: string; actorId?: string; evidence: string };
export type ShipmentReturn = { at: string; actor: string; actorId?: string; reason: string };
export type ShipmentWarehouseIssue = { stockId: string; at: string; actor: string; actorId: string; evidence: string; reversed?: { at: string; actor: string; actorId: string; evidence: string } };
export type FulfillmentShipment = {
    handoff?: ShipmentHandoff;
    accepted?: ShipmentAcceptance;
    returned?: ShipmentReturn;
    returnHistory?: ShipmentReturn[];
    factoryHandover?: ShipmentFactoryHandover;
    factoryHandoverHistory?: Array<ShipmentFactoryHandover & { reversed: { at: string; actor: string; actorId?: string; evidence: string } }>;
    warehouseIssues?: ShipmentWarehouseIssue[];
    /** Response-only: number of shipment lines outside the viewer's scope. */
    hiddenCount?: number;
    packingDetailVersion?: 2;
    /** Fabric package colours are recorded explicitly; legacy shipments remain unchanged until supplemented. */
    packingColorVersion?: 1;
    packingDetailEvidence?: {at:string;actor:string;evidence:string;documentIds:string[]};
    /** 关联来源出运计划 ID（若由出运计划转正式出运生成）。 */
    shippingPlanId?: string;
    id: string;
    code: string;
    customerId: string;
    customer: string;
    domain: 'garment' | 'fabric';
    /** 贸易类型：缺省为外贸出口；纯内销订单生成的发运自动标记为 domestic。 */
    tradeScope?: 'export' | 'domestic';
    consignee: string;
    mode: 'sea' | 'air' | 'land' | 'domestic';
    portOfLoading: string;
    portOfDischarge: string;
    incoterm: string;
    plannedDate: string;
    booking: string;
    lines: ShipmentLine[];
    note: string;
    fileIds: string[];
    state: 'preparing' | 'ready' | 'departed' | 'cancelled';
    requestedBy: string;
    requesterId: string;
    createdAt: string;
    documentsSentAt?: string;
    documentDispatches?: Array<{ id: string; at: string; actor: string; documentIds: string[]; channel?: string; recipient?: string; evidence?: string }>;
    departedAt?: string;
    departureEvidence?: string;
    cancelReason?: string;
    /** sup41：运输与集装箱信息；sup43：唛头。都由后勤维护，订舱号仍在 booking。 */
    transport?: ShipmentTransport;
    /** sup42：订舱变更历史（原订舱、新订舱、原因、改船费用）。 */
    bookingChanges?: Array<{ from: string; to: string; reason: string; fee?: { amount: number; currency: string }; at: string; actor: string }>;
    /** sup46：离港后的到港与客户签收（POD）。 */
    arrival?: { at: string; evidence: string; actor: string };
    reversedArrivals?: Array<{ at: string; evidence: string; actor: string; reversedAt: string; reversedBy: string; reason: string }>;
    delivered?: { at: string; receiver: string; evidence: string; fileIds: string[]; actor: string };
    reversedDeliveries?: Array<{ at: string; receiver: string; evidence: string; fileIds: string[]; actor: string; reversedAt: string; reversedBy: string; reason: string }>;
};
export type ShipmentTransport = {
    vessel?: string; voyage?: string; forwarder?: string; forwarderRelationId?: string; etd?: string; eta?: string; cutoff?: string;
    containers?: Array<{ type: string; number: string; seal: string }>;
    mainMark?: string; sideMark?: string;
};
export type FulfillmentPacking = {
    assortment?: PackingSku[];
    fabricColor?: string;
    id: string;
    shipmentId: string;
    lineId: string;
    productionId?: string;
    carton: string;
    quantity: number;
    netWeight: number;
    grossWeight: number;
    volume: number;
    note: string;
};
export type FulfillmentCustoms = {
    replacementReviews?:ReplacementExportReview[];
    id: string;
    shipmentId: string;
    code: string;
    status: 'draft' | 'submitted' | 'cleared';
    declarationNo: string;
    broker: string;
    hsCode: string;
    origin: string;
    tradeMode: string;
    declaredAt: string;
    clearedAt: string;
    evidence: string;
    fileIds: string[];
    note: string;
    /** sup52：业务登记路径。express 记录快件运单、申报与放行事实，不表示免于海关申报或随附单证；旧记录为 general。 */
    channel?: 'general' | 'express';
    /** sup50：放行后的改单 / 退关记录与补充附件，原记录不改写。 */
    amendments?: Array<{ kind: 'amend' | 'withdraw' | 'attach'; reason: string; fileIds: string[]; at: string; actor: string; previousDeclaredAt?: string; previousClearedAt?: string }>;
    /** 按出运明细与商品归类生成的申报商品项（快照）及装箱合计。 */
    items?: CustomsDeclarationItem[];
    itemsAt?: string;
    itemsBy?: string;
    packages?: number;
    netWeight?: number;
    grossWeight?: number;
};
export type FulfillmentDocument = {
    receivableDueCondition?:ReceivableDueCondition;
    replacementDeclaredAmount?:number;
    id: string;
    /** OTHER originals are independent unless a new version explicitly names its source. */
    familyId?: string;
    shipmentId: string;
    orderId: string;
    type: ShipmentDocumentType;
    number: string;
    /** 外部/自定义发票参考号（如 PRLS2612005、PANDA2612003）。 */
    externalRef?: string;
    version: number;
    /** Files generated by the server for this draft (P1-3); uploaded files stay alongside. */
    generated?: GeneratedDocRecord[];
    /** Carrier B/L facts on a BL document. */
    bl?: BillOfLadingDetails;
    title: string;
    dueDate: string;
    content: string;
    fileIds: string[];
    status: 'draft' | 'issued' | 'void';
    createdAt: string;
    issuedAt?: string;
    actor: string;
    invoiceId?: string;
    externalIssue?: { issuer: string; at: string; evidence: string; recordedBy: string };
    /** 财务驳回 CI 应收后退回草稿时的最近一次驳回事实。 */
    financeRejection?: { reason: string; at: string; actor: string; invoiceId: string };
};
export function fulfillmentDocumentFamily(document: Pick<FulfillmentDocument, 'id' | 'shipmentId' | 'orderId' | 'type' | 'familyId'>): string {
    const source = `${document.shipmentId}|${document.type}|${document.orderId}`;
    return document.type === 'OTHER' ? `${source}|${document.familyId || document.id}` : source;
}
export type FulfillmentShippingTerms = {
    orderId: string;
    consignee: string;
    /** 允许按客户后续出运指令每票单独指定收货方（如发给不同指定成衣厂）。 */
    consigneePerShipment?: boolean;
    partialAllowed: boolean;
    partialScope?: 'line' | 'order';
    mode: 'sea' | 'air' | 'land' | 'domestic';
    confirmedAt: string;
    evidence: string;
};
export type FulfillmentState = {
    warehouses: ClaimInventoryWarehouse[];
    returnReceipts: ClaimReturnReceipt[];
    receivedRecords: ClaimReceivedRecord[];
    productionFacts: FulfillmentProductionFact[];
    shippingTerms: FulfillmentShippingTerms[];
    shippingPlans?: FulfillmentShippingPlan[];
    samples: FulfillmentSample[];
    sampleMovements: SampleMovement[];
    qcTasks: FulfillmentQcTask[];
    qcReports: FulfillmentQcReport[];
    purchases: FulfillmentPurchase[];
    receipts: FulfillmentReceipt[];
    stock: FulfillmentStock[];
    stockMovements: FulfillmentStockMovement[];
    /** Stock counts and warehouse transfers (P1-5); absent in states created before them. */
    stockCounts?: StockCount[];
    stockTransfers?: StockTransfer[];
    shipments: FulfillmentShipment[];
    packing: FulfillmentPacking[];
    customs: FulfillmentCustoms[];
    /** 商品归类库（款号 → HS、申报品名、申报要素、法定单位）。 */
    customsClassifications: CustomsClassification[];
    documents: FulfillmentDocument[];
};
type PurchaseInput = Pick<FulfillmentPurchase, 'orderId' | 'lineId' | 'kind' | 'materialKind' | 'stageTerms' | 'iqcRequired' | 'supplierId' | 'supplier' | 'description' | 'quantity' | 'unit' | 'price' | 'currency' | 'due' | 'terms' | 'destination' | 'note' | 'fileIds'>;
type SampleInput = Pick<FulfillmentSample, 'name' | 'category' | 'form' | 'unit' | 'quantity' | 'location' | 'size' | 'color' | 'fileIds' | 'note' | 'role' | 'shipmentId' | 'sizeQuantities'>&{source:FulfillmentSource;manualLinks?:ManualSampleLinks;shippingQuantityBasisKind?:'included'|'independent';shippingQuantityBasisEvidence?:string;shippingQuantityBasisSource?:string};
type ShipmentInput = {packingDetailVersion?:2;packingColorVersion?:1;handoff?:{scope:true;terms:true;payment:true};shippingPlanId?:string} & Pick<FulfillmentShipment, 'consignee' | 'mode' | 'portOfLoading' | 'portOfDischarge' | 'incoterm' | 'plannedDate' | 'booking' | 'lines' | 'note' | 'fileIds'>;
export type FulfillmentCommand = ProductionIntakeCommand | ReplacementExportCommand | QcDispositionCommand | {type:'fulfillment.samples.shippingBasis';payload:ShippingSampleBasisInput} | {
    type: 'fulfillment.samples.create';
    payload: SampleInput;
} | {
    type: 'fulfillment.samples.sync';
    payload: Record<string, never>;
} | {
    type: 'fulfillment.samples.edit';
    payload: {
        manualLinks?:ManualSampleLinkEdit;
        id: string;
        location: string;
        note: string;
        fileIds: string[];
        name?: string;
        form?: string;
        size?: string;
        color?: string;
    };
} | {
    type: 'fulfillment.samples.delete';
    payload: {
        id: string;
        reason?: string;
    };
} | {
    type: 'fulfillment.samples.move';
    payload: {
        commercialSources?:CommercialSampleSourceSelection[];
        id: string;
        kind: 'lend' | 'return' | 'send' | 'move' | 'scrap' | 'returnFactory';
        sendPurpose?:SampleSendPurpose;
        trackingNo?: string;
        carrier?: string;
        destination?: string;
        fee?: { amount: number; currency: string };
        quantity: number;
        person: string;
        /** Company borrower account; display name is resolved server-side. */
        borrowerId?: string;
        location: string;
        note: string;
        loanId?: string;
        expectedReturn?: string;
        sourceLocation?: string;
    };
} | {
    type: 'fulfillment.qc.request';
    payload: {
        source: Exclude<FulfillmentSource, {
            kind: 'manual';
        }>;
        domain: 'garment' | 'fabric';
        kind: 'sample' | 'production';
        factory: string;
        location: string;
        contact: string;
        due: string;
        sampleId?: string;
    };
} | {
    /** QC opens its own patrol / final inspection on an exact released production branch. */
    type: 'fulfillment.qc.patrol';
    payload: { productionId: string; location: string; contact: string; due: string; purpose: string };
} | {
    /** Release (pass) or reject (NOK) an incoming lot after its IQC report. */
    type: 'fulfillment.qc.incoming.close';
    payload: { id: string; evidence: string };
} | {
    type: 'fulfillment.qc.claim';
    payload: {
        id: string;
        domain: 'garment' | 'fabric';
    };
} | {
    /** 转交：当前QC（或未认领任务的任一QC）指定接收人，须填原因。 */
    type: 'fulfillment.qc.transfer';
    payload: { id: string; domain: 'garment' | 'fabric'; assigneeId: string; reason: string };
} | {
    /** 改期：预计检查日改到新日期（不早于今天），须填原因。 */
    type: 'fulfillment.qc.reschedule';
    payload: { id: string; domain: 'garment' | 'fabric'; due: string; reason: string };
} | {
    type: 'fulfillment.qc.report';
    payload: {
        id: string;
        location?: string;
        domain: 'garment' | 'fabric';
        result: MistQc['result'];
        report: string;
        opinion: string;
        measurements: NonNullable<MistQc['measurements']>;
        /** Development fabric facts, in their original measurement units. */
        fabricMeasurements?: NonNullable<MistQc['fabricMeasurements']>;
        fileIds: string[];
        reviewedAt: string;
        sizeChecks?: NonNullable<FulfillmentQcReport['sizeChecks']>;
        aql?: AqlInspection;
        fabricInspection?: FabricInspection;
        garmentChecks?: GarmentPackagingChecks;
    };
} | {
    type: 'fulfillment.qc.confirm';
    payload: {
        id: string;
        result: 'approved' | 'rejected';
        note: string;
    };
} | {
    type: 'fulfillment.qc.continue';
    payload: {
        id: string;
        note: string;
    };
} | {
    type: 'fulfillment.qc.cancel';
    payload: {
        id: string;
        reason?: string;
        sourceKind?: 'version' | 'orderLine';
    };
} | {
    type: 'fulfillment.procurement.save';
    payload: PurchaseInput & {
        id?: string;
    };
} | {
    type: 'fulfillment.procurement.saveBatch';
    payload: {
        kind: FulfillmentPurchase['kind'];
        materialKind?: MistMaterialKind;
        iqcRequired?: boolean;
        supplierId: string;
        supplier: string;
        currency: string;
        due: string;
        terms: string;
        destination: string;
        note: string;
        fileIds: string[];
        items: Array<{
            orderId: string;
            lineId: string;
            description: string;
            quantity: number;
            unit: string;
            price: number;
            stageTerms?: FabricStageTerms;
            note?: string;
        }>;
    };
} | {
    type: 'fulfillment.procurement.submit';
    payload: {
        id: string;
    };
} | {
    type: 'fulfillment.procurement.withdraw';
    payload: {
        id: string;
    };
} | {
    type: 'fulfillment.procurement.document';
    payload: { id: string; includeCustomerPo?: boolean };
} | {
    type: 'fulfillment.procurement.decide';
    payload: {
        id: string;
        decision: 'approved' | 'rejected';
        note: string;
    };
} | {
    type: 'fulfillment.procurement.sendWarehouse';
    payload: { id: string; quantity: number; warehouseId: string; evidence: string };
} | {
    type: 'fulfillment.procurement.receive';
    payload: {
        id: string;
        /** Warehouse receipt: the warehouse, and for fabric the dye lot, shade and roll list. */
        warehouseId?: string;
        factoryTransferId?: string;
        dyeLot?: string;
        shade?: string;
        rolls?: StockRoll[];
        targetProductionId?: string;
        /** Intermediate fabric processing contract receiving the goods (it has no production branch). */
        targetPurchaseId?: string;
        quantity: number;
        rejected: number;
        destination: 'warehouse' | 'supplier';
        location: string;
        date: string;
        evidence: string;
        fileIds: string[];
        /** On-site contact for the incoming inspection task this receipt opens (IQC contracts only). */
        contact?: string;
    };
} | {
    type: 'fulfillment.procurement.receive.reverse';
    payload: { receiptId: string; reason: string };
} | {
    type: 'fulfillment.procurement.rejectReceived';
    payload: { receiptId: string; quantity: number; location: string; evidence: string; sourceLocation?: string };
} | {
    type: 'fulfillment.procurement.return';
    payload: { receiptId: string; quantity: number; disposition: 'replace' | 'noReplace'; date: string; evidence: string; returnNo?: string; freight?: number; freightBy?: 'supplier' | 'us'; deduction?: number };
} | {
    type: 'fulfillment.procurement.return.reverse';
    payload: { receiptId: string; returnId: string; reason: string };
} | {
    type: 'fulfillment.procurement.send';
    payload: { id: string; at: string; evidence: string; fileIds: string[] };
} | {
    type: 'fulfillment.procurement.confirm';
    payload: { id: string; at: string; evidence: string; confirmedDue: string; fileIds: string[]; dueChangeReason?: string };
} | {
    type: 'fulfillment.procurement.amend';
    payload: { id: string; quantity: number; price: number; due: string; reason: string; evidence: string; fileIds: string[] };
} | {
    type: 'fulfillment.procurement.amend.decide';
    payload: { id: string; decision: 'approved' | 'rejected'; note: string };
} | {
    type: 'fulfillment.procurement.amend.withdraw';
    payload: { id: string };
} | {
    type: 'fulfillment.procurement.delete';
    payload: { id: string };
} | {
    type: 'fulfillment.production.plan';
    payload: { productionId: string; sizes: FulfillmentSizeQuantity[] };
} | {
    type: 'fulfillment.production.release';
    payload: { productionId: string; note: string };
} | {
    type: 'fulfillment.production.complete';
    payload: { productionId: string; quantity: number; sizeQuantities: FulfillmentSizeQuantity[]; date: string; evidence: string; fileIds: string[] };
} | {
    type: 'fulfillment.production.complete.reverse';
    payload: { productionId: string; reason: string };
} | {
    type: 'fulfillment.production.acceptCompletion';
    payload: { productionId: string; note: string; fileIds?: string[] };
} | {
    type: 'fulfillment.production.hold';
    payload: { productionId: string; category: FulfillmentProductionHold['category']; reason: string };
} | {
    type: 'fulfillment.production.resume';
    payload: { productionId: string; note: string };
} | {
    type: 'fulfillment.inventory.move';
    payload: {
        id: string;
        targetProductionId?: string;
        /** Intermediate fabric processing contract receiving the goods (it has no production branch). */
        targetPurchaseId?: string;
        kind: 'issue' | 'return' | 'move';
        /** Omitted only for kind='move' to move the full available position. */
        quantity?: number;
        location: string;
        person: string;
        note: string;
        issueId?: string;
        sourceLocation?: string;
    };
} | StockOperationCommand | {
    type: 'fulfillment.inventory.shipment.link';
    payload: { issueId: string; shipmentId: string; evidence: string };
} | {
    type: 'fulfillment.inventory.shipment.unlink';
    payload: { issueId: string; reason: string };
} | {
    type: 'fulfillment.inventory.shipment.correct';
    payload: { issueId: string; shipmentId: string; evidence: string; reason: string };
} | {
    type: 'fulfillment.inventory.quarantine.request';
    payload: { returnId: string; due: string };
} | {
    type: 'fulfillment.inventory.quarantine.dispose';
    payload: { returnId: string; decision: 'release' | 'supplierReturn' | 'scrap'; evidence: string };
} | {
    type: 'fulfillment.inventory.quarantine.recovery';
    payload: { returnId: string; amount: number; reason: string };
} | {
    type: 'fulfillment.inventory.quarantine.recovery.revoke';
    payload: { returnId: string; reason: string };
} | {
    type: 'fulfillment.inventory.quarantine.noRecovery';
    payload: { returnId: string; evidence: string };
} | {
    type: 'fulfillment.inventory.quarantine.noRecovery.revoke';
    payload: { returnId: string; reason: string };
} | {
    type: 'fulfillment.materials.confirm';
    payload: { kind: 'issue' | 'direct'; id: string; evidence: string; acceptedQuantity?: number; rejectedQuantity?: number; expectedReceivingRevision?: number };
} | {
    type: 'fulfillment.materials.issue';
    payload: { id: string; targetProductionId?: string; targetPurchaseId?: string; quantity: number; location: string; person: string; note: string; sourceLocation?: string };
} | {
    type: 'fulfillment.materials.deliver';
    payload: { id: string; targetProductionId?: string; targetPurchaseId?: string; quantity: number; rejected: number; location: string; date: string; evidence: string; fileIds: string[] };
} | {
    type: 'fulfillment.shipments.sourceTerms';
    payload: FulfillmentShippingTerms;
} | {
    type: 'fulfillment.shipments.save';
    payload: ShipmentInput & {
        id?: string;
    };
} | {
    type: 'fulfillment.shipments.accept';
    payload: { id: string };
} | {
    type: 'fulfillment.shipments.return';
    payload: { id: string; reason: string };
} | {
    type: 'fulfillment.shipments.factoryHandover';
    payload: { id: string; at: string; evidence: string };
} | {
    type: 'fulfillment.shipments.factoryHandover.reverse';
    payload: { id: string; evidence: string };
} | {
    type: 'fulfillment.shipments.warehouseIssue';
    payload: { id: string; stockId: string; evidence: string };
} | {
    type: 'fulfillment.shipments.warehouseIssue.reverse';
    payload: { id: string; stockId: string; evidence: string };
} | {
    type: 'fulfillment.shipments.pack';
    payload: {
        id: string;
        lines: Array<Omit<FulfillmentPacking, 'id' | 'shipmentId'>>;
        packingDetailVersion?:2;
        packingColorVersion?:1;
        supplementEvidence?:string;
    };
} | {
    type: 'fulfillment.shipments.updateTransport';
    payload: { id: string; booking: string; plannedDate: string; note: string; transport?: ShipmentTransport; changeFee?: { amount: number; currency: string } };
} | {
    type: 'fulfillment.shipments.arrive';
    payload: { id: string; at: string; evidence: string };
} | {
    type: 'fulfillment.shipments.arrive.reverse';
    payload: { id: string; reason: string };
} | {
    type: 'fulfillment.shipments.deliver';
    payload: { id: string; at: string; receiver: string; evidence: string; fileIds: string[] };
} | {
    type: 'fulfillment.shipments.deliver.reverse';
    payload: { id: string; reason: string };
} | {
    type: 'fulfillment.shipments.ready';
    payload: {
        id: string;
    };
} | {
    type: 'fulfillment.shipments.sent';
    payload: {
        id: string;
        at: string;
        channel?: string;
        recipient?: string;
        evidence?: string;
    };
} | {
    type: 'fulfillment.shipments.depart';
    payload: {
        id: string;
        at: string;
        evidence: string;
        fileIds: string[];
    };
} | {
    type: 'fulfillment.shipments.cancel';
    payload: {
        id: string;
        reason: string;
    };
} | {
    type: 'fulfillment.customs.save';
    payload: {
        id?: string;
        shipmentId: string;
        declarationNo: string;
        broker: string;
        hsCode: string;
        origin: string;
        tradeMode: string;
        declaredAt: string;
        clearedAt: string;
        evidence: string;
        fileIds: string[];
        note: string;
        status: FulfillmentCustoms['status'];
        channel?: 'general' | 'express';
    };
} | {
    type: 'fulfillment.customs.amend';
    payload: { id: string; kind: 'amend' | 'withdraw' | 'attach'; reason: string; fileIds: string[] };
} | {
    type: 'fulfillment.documents.save';
    payload: {
        id?: string;
        baseDocumentId?: string;
        shipmentId: string;
        orderId: string;
        type: FulfillmentDocument['type'];
        number: string;
        externalRef?: string;
        title: string;
        dueDate: string;
        content: string;
        fileIds: string[];
    };
} | {
    type: 'fulfillment.documents.issue';
    payload: { id: string; sealId?: string; sealReason?: string };
} | {
    type: 'fulfillment.documents.archiveExternal';
    payload: { id: string; issuer: string; at: string; evidence: string };
} | {
    type: 'fulfillment.documents.void';
    payload: {
        id: string;
        reason: string;
    };
} | ClaimInventoryCommand | CustomsDeclarationCommand | ShippingPlanCommand | Extract<DocumentGenerationCommand, { type: 'fulfillment.documents.generate' | 'fulfillment.documents.bl' }>;
export function createFulfillmentState(_context: MistContext, _rootState: unknown): FulfillmentState { return { warehouses:[],returnReceipts:[],receivedRecords:[],productionFacts: [], shippingTerms: [], shippingPlans: [], samples: [], sampleMovements: [], qcTasks: [], qcReports: [], purchases: [], receipts: [], stock: [], stockMovements: [], shipments: [], packing: [], customs: [], customsClassifications: [], documents: [] }; }
export const FULFILLMENT_CUSTOMS_CLEAR_SCOPE = 'customs:clear';
export const SAMPLE_ROOM_WRITE_SCOPE = 'sample:room:write';
export function fulfillmentCommandExtraPermissions(command: { type: string }): string[] {
    return command.type === 'fulfillment.samples.move' || command.type === 'fulfillment.samples.delete'
        ? [SAMPLE_ROOM_WRITE_SCOPE]
        : [];
}
export function fulfillmentCommandPermission(command: FulfillmentCommand): string | readonly string[] | null {
    if (command.type === 'fulfillment.inventory.quarantine.recovery' || command.type === 'fulfillment.inventory.quarantine.recovery.revoke' || command.type === 'fulfillment.inventory.quarantine.noRecovery' || command.type === 'fulfillment.inventory.quarantine.noRecovery.revoke') return 'aftersales:approve';
    if (command.type === 'fulfillment.production.intake.decide') return 'orders:write';
    if (command.type === 'fulfillment.qc.dispose' || command.type === 'fulfillment.qc.concession.decide') return 'orders:write';
    if (command.type === 'fulfillment.materials.confirm') return 'orders:write';
    if (command.type === 'fulfillment.materials.issue') return 'inventory:write';
    if (command.type === 'fulfillment.materials.deliver') return 'procurement:write';
    if(command.type.startsWith('fulfillment.claimInventory.'))return claimInventoryPermission(command as ClaimInventoryCommand);
    if (command.type.startsWith('fulfillment.samples.'))
        return 'products:write';
    if (command.type === 'fulfillment.qc.patrol') return 'qc:inspect';
    if (command.type === 'fulfillment.qc.incoming.close') return 'inventory:write';
    if ((STOCK_OPERATION_COMMANDS as readonly string[]).includes(command.type)) return stockOperationPermission(command as StockOperationCommand);
    if (command.type === 'fulfillment.qc.claim' || command.type === 'fulfillment.qc.report' || command.type === 'fulfillment.qc.transfer' || command.type === 'fulfillment.qc.reschedule') {
        if (!isRecord(command.payload)) fail('操作格式无效');
        return `qc:${command.payload.domain}_chain:write`;
    }
    if (command.type === 'fulfillment.qc.request') {
        if (!isRecord(command.payload) || !isRecord(command.payload.source)) fail('QC来源格式无效');
        return command.payload.source.kind === 'version' ? 'products:write' : 'orders:write';
    }
    if (command.type === 'fulfillment.qc.cancel') {
        if (!isRecord(command.payload)) fail('操作格式无效');
        return command.payload.sourceKind === 'version' ? 'products:write' : 'orders:write';
    }
    if (command.type.startsWith('fulfillment.qc.'))
        return 'orders:write';
    if (command.type === 'fulfillment.procurement.decide' || command.type === 'fulfillment.procurement.amend.decide')
        return 'procurement:approve';
    if (command.type.startsWith('fulfillment.procurement.'))
        return 'procurement:write';
    if (command.type === 'fulfillment.production.acceptCompletion' || command.type === 'fulfillment.production.release' || command.type === 'fulfillment.production.plan' || command.type === 'fulfillment.production.complete' || command.type === 'fulfillment.production.complete.reverse')
        return 'orders:write';
    if (command.type.startsWith('fulfillment.production.'))
        return 'production:write';
    if (command.type.startsWith('fulfillment.inventory.'))
        return 'inventory:write';
    if ((SHIPPING_PLAN_COMMANDS as readonly string[]).includes(command.type))
        return ['orders:write', MIST_LOGISTICS_DUTY] as const;
    if (command.type === 'fulfillment.shipments.sourceTerms' || command.type === 'fulfillment.shipments.save' || command.type === 'fulfillment.shipments.sent' || command.type === 'fulfillment.shipments.cancel')
        return 'orders:write';
    if (command.type === 'fulfillment.shipments.warehouseIssue' || command.type === 'fulfillment.shipments.warehouseIssue.reverse')
        return 'inventory:write';
    if (command.type.startsWith('fulfillment.shipments.'))
        return MIST_LOGISTICS_DUTY;
    // 登记“已申报/已清关”是后勤/单证的专属事实；草稿仍是报关单证写权限。
    if (command.type === 'fulfillment.customs.save') {
        if (!isRecord(command.payload)) fail('操作格式无效');
        if (['submitted', 'cleared'].includes(command.payload.status as string)) return FULFILLMENT_CUSTOMS_CLEAR_SCOPE;
    }
    if (command.type === 'fulfillment.customs.amend')
        return FULFILLMENT_CUSTOMS_CLEAR_SCOPE;
    if (command.type === 'fulfillment.customs.reviewReplacement')return FULFILLMENT_CUSTOMS_CLEAR_SCOPE;
    if (command.type.startsWith('fulfillment.customs.') || command.type.startsWith('fulfillment.documents.'))
        return 'customs:write';
    throw new MistCommandError('VALIDATION', '未知履约操作');
}
const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };
const text = (v: unknown, label: string, required = true, max = 8000): string => typeof v === 'string' && v.length > max ? fail(`${label}不能超过 ${max} 字`) : typeof v === 'string' && (!required || v.trim()) ? v.trim() : fail(`${label}未填写或格式无效`);
const qty = (v: unknown, label = '数量', zero = false): number => {
    const msg = `${label}须为${zero ? '非负' : '正'}数，最多四位小数`;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < (zero ? 0 : 0.0001) || v > 1e9) return fail(msg);
    const match = /^([+]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(v));
    if (!match) return fail(msg);
    const intPart = match[2], fracPart = match[3] ?? '', exp = match[4] ? Number(match[4]) : 0;
    if (!Number.isSafeInteger(exp)) return fail(msg);
    const digits = (intPart + fracPart).replace(/^0+/, '') || '0';
    if (digits === '0') return zero ? 0 : fail(msg);
    const shift = exp - fracPart.length + 4;
    if (shift < 0) {
        const k = -shift;
        if (k > digits.length || /[^0]/.test(digits.slice(-k))) return fail(msg);
    }
    return v;
};
const positiveMoney = (v: unknown, label: string): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return fail(`${label}须为最多两位小数的正数`);
    return mistMoneyMinor(v) / 100;
};
const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + Math.round(b * 10000), 0)) / 10000;
const get = <T extends {
    id: string;
}>(rows: T[], id: string, label: string): T => rows.find(row => row.id === id) || fail(`${label}不存在`, 'NOT_FOUND');
const day = (v: unknown, label = '日期', required = true): string => { const s = text(v, label, required, 40); if (!s && !required)
    return s; return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && isCalendarDay(s) ? s : fail(`${label}无效`); };
// 严格白名单解析；下界对齐上海业务日 2000-01-01 00:00+08:00（1999-12-31T16:00:00.000Z）。
const instant = (v: unknown, ctx: MistContext, label = '实际时间'): string => { const s = text(v, label, true, 40), n = parseStrictBusinessInstant(s) ?? fail(`${label}格式无效`); return n <= Date.parse(ctx.now) + 1000 ? new Date(n).toISOString() : fail(`${label}必须是已发生的实际时间`); };
function files(root: MistState, value: unknown): string[] { if (!Array.isArray(value) || value.length > 100)
    fail('附件格式无效'); return [...new Set((value as unknown[]).map(id => get(root.files, text(id, '附件'), '附件').id))]; }
function liveBranch(root: MistState, id: string | undefined) {
    const branch = get(root.productions, id as string, '生产分支');
    if (branch.closed) fail(`生产分支 ${branch.code} 已随合同取消关闭：${branch.closed.reason}`, 'PRECONDITION');
    return branch;
}
function source(root: MistState, s: FulfillmentSampleSource, manual = true): FulfillmentSource {
    if (!s || typeof s !== 'object')
        fail('请选择准确来源');
    if (s.kind === 'manual' && manual)
        return { kind: 'manual', description: text(s.description, '手工来源') };
    if (s.kind === 'version') {
        const dev = get(root.devs, s.devId, '开发案'), v = get(root.versions, s.versionId, '版本');
        if (v.devId !== dev.id || !dev.versionIds.includes(v.id))
            fail('版本不属于开发案');
        return { kind: 'version', devId: dev.id, versionId: v.id };
    }
    if (s.kind === 'orderLine') {
        const order = get(root.orders, s.orderId, '订单'), line = get(root.orderLines, s.lineId, '订单条目');
        if (line.orderId !== order.id)
            fail('条目不属于订单');
        if (s.productionId) {
            const prod = get(root.productions, s.productionId, '生产分支');
            if (prod.orderId !== order.id || prod.lineId !== line.id)
                fail('生产分支与条目不一致');
            if (prod.closed)
                fail(`生产分支 ${prod.code} 已随合同取消关闭：${prod.closed.reason}`, 'PRECONDITION');
        }
        return { kind: 'orderLine', orderId: order.id, lineId: line.id, ...(s.productionId ? { productionId: s.productionId } : {}) };
    }
    return fail('来源类型无效');
}
export function fulfillmentBranchCode(root: MistState, productionId?: string): string {
    if (!productionId) return '';
    const prod = root.productions.find(p => p.id === productionId);
    if (!prod) return '';
    const po = prod.sourcePurchaseId ? root.fulfillment.purchases.find(p => p.id === prod.sourcePurchaseId) : undefined;
    return po?.code || prod.code;
}
export function fulfillmentSourceObjectTitle(root: MistState, s: FulfillmentSampleSource): string {
    if (s.kind === 'developmentIncoming') {
        const dev = root.devs.find(item => item.id === s.devId);
        return `开发来样 · ${dev?.name || dev?.code || '开发案不可见'}`;
    }
    if (s.kind === 'manual') return s.description;
    if (s.kind === 'version') {
        const dev = root.devs.find(d => d.id === s.devId);
        const ver = root.versions.find(v => v.id === s.versionId);
        return [dev?.name || dev?.code || s.devId, ver?.label || s.versionId].filter(Boolean).join(' · ');
    }
    const line = root.orderLines.find(l => l.id === s.lineId);
    return line ? [line.style, line.name && line.name !== line.style ? line.name : ''].filter(Boolean).join(' · ') || s.lineId : s.lineId;
}
export function fulfillmentSourceLabel(root: MistState, s: FulfillmentSampleSource): string {
    if (s.kind === 'developmentIncoming') return `开发来样 · ${root.devs.find(dev => dev.id === s.devId)?.code || '开发案不可见'}`;
    if (s.kind === 'manual') return s.description;
    if (s.kind === 'version') return `${root.devs.find(d => d.id === s.devId)?.code || s.devId} · ${root.versions.find(v => v.id === s.versionId)?.label || s.versionId}`;
    const orderCode = root.orders.find(o => o.id === s.orderId)?.code || s.orderId;
    const branchCode = fulfillmentBranchCode(root, s.productionId);
    if (branchCode) return `${orderCode} · ${branchCode}`;
    const lineStyle = root.orderLines.find(l => l.id === s.lineId)?.style || s.lineId;
    return [orderCode, lineStyle].filter(Boolean).join(' · ');
}
const sourceKey = (s: FulfillmentSampleSource) => s.kind === 'version' ? `v:${s.versionId}` : s.kind === 'orderLine' ? `l:${s.lineId}:${s.productionId || ''}` : s.kind==='developmentIncoming'?`incoming:${s.receiptId}`:`m:${s.description}`;
const target = (s: FulfillmentSampleSource): MistTarget => s.kind==='developmentIncoming'?{view:'development/detail',id:s.devId,section:'incoming-receipt:'+s.receiptId}:s.kind === 'version' ? { view: 'development/detail', id: s.devId, versionId: s.versionId } : s.kind === 'orderLine' ? { view: 'orders/detail', id: s.orderId, orderLineId: s.lineId, productionId: s.productionId } : { view: 'samples' };
function qcNotificationDetail(root: MistState, ctx: MistContext, task: FulfillmentQcTask): string {
    return [ctx.actorName, task.code, fulfillmentSourceLabel(root, task.source)].filter(Boolean).join(' · ');
}
function audit(root: MistState, ctx: MistContext, entity: string, id: string, message: string, to?: MistTarget, recipientIds: string[] = [], detail?: string) { root.events.unshift({ id: ctx.id(), entityType: entity, entityId: id, actor: ctx.actorName, at: ctx.now, text: message, fileIds: [] }); if (to)
    notifyMist(root, ctx, { title: message, detail: detail || ctx.actorName, target: to, category:entity==='qc'?'qc':['shipment','customs','document'].includes(entity)?'shipping':'general' }, recipientIds); }
const code = (prefix: string, rows: {
    code: string;
}[], ctx: MistContext) => nextMonthCode(prefix, rows.map(r => r.code), ctx.now, 3);
const nextPurchaseCode = (purchases: readonly FulfillmentPurchase[], domain: 'garment' | 'fabric', ctx: MistContext) =>
    nextMonthCode(`CG-${domain === 'fabric' ? 'F' : 'G'}`, purchases.flatMap(item => [item.code, item.groupCode]), ctx.now, 3);
export function purchaseGroupMembers(purchases: readonly FulfillmentPurchase[], purchase: FulfillmentPurchase): FulfillmentPurchase[] {
    if (!purchase.groupId) return [purchase];
    const members = purchases.filter(item => item.groupId === purchase.groupId && item.state !== 'cancelled');
    return members.length ? members : [purchase];
}
export function purchaseDeleteBlocker(root: MistState, purchase: FulfillmentPurchase): string | null {
    if (purchase.state !== 'cancelled') return '仅已取消的采购单可以删除';
    if (root.fulfillment.receipts.some(r => r.purchaseId === purchase.id)) return '该采购单存在收货历史记录，不能删除';
    if (root.fulfillment.stock.some(s => s.purchaseId === purchase.id)) return '该采购单已关联库存批次，不能删除';
    const pay = root.payables;
    if (pay?.bills.some(b => b.lines.some(l => l.purchaseId === purchase.id))) return '该采购单已关联供应商票据，不能删除';
    if (pay?.settlements?.some(s => s.purchaseId === purchase.id)) return '该采购单已关联应付结算单，不能删除';
    if (pay?.plans?.some(pl => pl.purchaseId === purchase.id)) return '该采购单已关联付款计划，不能删除';
    if (pay?.requests?.some(r => r.purchaseId === purchase.id)) return '该采购单已关联付款申请，不能删除';
    if (pay?.prepaymentMoves?.some(m => m.purchaseId === purchase.id || m.targetPurchaseId === purchase.id)) return '该采购单已关联预付退款或转抵记录，不能删除';
    if (root.fulfillment.purchases.some(other => other.id !== purchase.id && other.transferredFrom?.purchaseId === purchase.id)) return '该采购单已转给其他供应商，需保留原单溯源';
    if ((root.rfqs || []).some(rfq => rfq.award?.purchaseId === purchase.id)) return '该采购单来源于比价定标记录，需保留溯源不能删除';
    if (purchase.warehouseTransfers?.length) return '该采购单存在发往仓库流转记录，不能删除';
    const amendIds = new Set((purchase.amendments || []).map(a => a.id));
    if ((root.decisionSignatures || []).some(sig => sig.entityId === purchase.id || amendIds.has(sig.entityId))) return '该采购单存在已归档审批签署记录，不能删除';
    const branches = root.productions.filter(b => b.sourcePurchaseId === purchase.id);
    if (branches.length) {
        const branchIds = new Set(branches.map(b => b.id));
        if (root.fulfillment.shipments.some(sh => sh.lines.some(l => l.productionId && branchIds.has(l.productionId)))) return '该采购单关联的生产分支已有出运记录，不能删除';
        if ((root.fulfillment.shippingPlans || []).some(pl => pl.lines.some(l => l.productionId && branchIds.has(l.productionId)))) return '该采购单关联的生产分支已关联出运计划，不能删除';
        if (root.fulfillment.productionFacts?.some(fact => branchIds.has(fact.productionId) && fact.completion)) return '该采购单关联的生产分支已有完工记录，不能删除';
        if (root.fulfillment.qcTasks.some(t => t.source.kind === 'orderLine' && t.source.productionId && branchIds.has(t.source.productionId) && (t.dispositions?.length || 0) > 0)) return '该采购单关联的生产分支存在质量处置或扣款记录，不能删除';
    }
    return null;
}
type PositionedStock = { location: string; available: number; positions?: FulfillmentPosition[] };
/** Old records have one known location; new partial returns keep separate real balances. */
export function fulfillmentPositions(row: PositionedStock): FulfillmentPosition[] {
    return (row.positions ?? [{ location: row.location, available: row.available }]).filter(position => position.available > 0).map(position => ({ ...position }));
}
function directFabricShipmentBlocker(root: MistState, purchase: FulfillmentPurchase, reduceQty: number): string | null {
    if (purchase.kind !== 'material' || purchase.materialKind !== 'fabric') return null;
    if (root.productions.some(branch => branch.lineId === purchase.lineId && !branch.closed)) return null;
    const directShipmentQty = sum(
        root.fulfillment.shipments
            .filter(s => s.state !== 'cancelled')
            .flatMap(s => s.lines.filter(l => l.lineId === purchase.lineId && !l.productionId).map(l => l.quantity)),
    );
    if (directShipmentQty <= 0) return null;
    const currentCapacity = directFabricFinishedCapacity(root, purchase.lineId);
    const blocked = reduceQty > 0
        ? sum([currentCapacity, -reduceQty]) < directShipmentQty
        : currentCapacity <= directShipmentQty;
    if (blocked) {
        return `来源成品面料已被有效出运单占用 ${directShipmentQty} ${purchase.unit}，变动后可出运余量不足，请先调整或取消对应出运`;
    }
    return null;
}
export function receiptRejectionBlocker(root: MistState, receipt: FulfillmentReceipt): string | null {
    if (receipt.reversed) return '该收货记录已冲回';
    const purchase = root.fulfillment.purchases.find(row => row.id === receipt.purchaseId);
    if (purchase?.state !== 'approved') return '仅已批准采购可登记拒收';
    if (receipt.destination !== 'warehouse') return '仅入库货物支持收货后拒收';
    if (receipt.quantity <= 0) return '本次收货没有可转拒收的数量';
    if (root.payables?.settlements?.some(row => row.purchaseId === purchase.id && ['pending', 'confirmed'].includes(row.state) && (row.final || row.receiptIds.includes(receipt.id)))) return '请先撤回或冲回对应结算';
    if (root.payables?.bills.some(row => row.state === 'open' && row.lines.some(line => line.purchaseId === purchase.id))) return '请先核对并冲回对应供应商票据';
    const branch = root.productions.find(row => row.sourcePurchaseId === purchase.id && !row.closed);
    if (branch && fulfillmentProductionFact(root, branch.id)?.completion) return '最终完工事实已冻结，不能更改收货';
    const stocks = root.fulfillment.stock.filter(row => row.receiptId === receipt.id && row.purchaseId === purchase.id);
    if (stocks.length !== 1) return '请先核对本次收货对应的库存批次';
    if (stocks[0].available <= 0) return '本次收货已无可用库存';
    if ((root.fulfillment.stockCounts || []).some(c => c.state === 'pending' && c.lines.some(l => l.stockId === stocks[0].id))) return '本次收货库存有待审批的盘点调整，请先处理盘点单';
    if (freeQuantity(stocks[0]) <= 0) return '本次收货库存已被预留，请先释放预留';
    const directBlocker = directFabricShipmentBlocker(root, purchase, 0);
    if (directBlocker) return directBlocker;
    return null;
}
function factoryHandoverCoverageBlocker(root: MistState, s: FulfillmentShipment): string | null {
    const f = root.fulfillment;
    const factoryLines = s.lines.filter(line => line.sources?.some(src => src.kind === 'factory'));
    if (!factoryLines.length) return null;
    for (const productionId of new Set(factoryLines.map(line => line.productionId).filter(Boolean) as string[])) {
        const branch = root.productions.find(row => row.id === productionId);
        const purchase = branch?.sourcePurchaseId ? f.purchases.find(row => row.id === branch.sourcePurchaseId) : undefined;
        if (!purchase) continue;
        const delivered = sum(f.receipts.filter(r => r.purchaseId === purchase.id && !r.reversed && r.destination === 'supplier').map(r => r.quantity));
        const prior = sum(f.shipments.filter(row => row.id !== s.id && (row.state === 'departed' || (row.state !== 'cancelled' && !!row.factoryHandover))).flatMap(row => row.lines.filter(item => item.productionId === productionId).map(shipmentLineFactoryQuantity)));
        const current = sum(factoryLines.filter(item => item.productionId === productionId).map(shipmentLineFactoryQuantity));
        const required = sum([prior, current]);
        if (delivered < required) return `${purchase.code} 工厂直发交付尚未完成：已交接 ${delivered}，累计需 ${required} ${purchase.unit}`;
    }
    return null;
}

/** 误登记收货冲回的前置条件校验：须未最终完工、未结算、未开票、无未冲回退换、且入库批次或下道交接未被后续动用。 */
export function receiptReversalBlocker(root: MistState, receipt: FulfillmentReceipt): string | null {
    if (receipt.reversed) return '该收货记录已冲回';
    const purchase = root.fulfillment.purchases.find(row => row.id === receipt.purchaseId);
    if (!purchase || purchase.state !== 'approved') return '仅已批准采购可冲回误登记收货';
    const branch = root.productions.find(row => row.sourcePurchaseId === purchase.id && !row.closed);
    if (branch && fulfillmentProductionFact(root, branch.id)?.completion) return '请先在生产进度撤回最终完工记录，再冲回收货';
    if (root.payables?.settlements?.some(row => row.purchaseId === purchase.id && ['pending', 'confirmed'].includes(row.state) && (row.final || row.receiptIds.includes(receipt.id)))) return '请先撤回或冲回对应结算';
    if (root.payables?.bills.some(row => row.state === 'open' && row.lines.some(line => line.purchaseId === purchase.id))) return '请先作废对应供应商票据';
    if ((receipt.returns || []).some(row => !row.reversed)) return '请先冲回该次收货下的退换记录';
    if ((receipt.postReceiptRejections || []).length) return '该次收货已做过收货后拒收处置，不能整笔冲回';
    if (receipt.materialDelivery && (receipt.materialDelivery.confirmation || receipt.materialDelivery.receivingChecks?.length)) return '下道加工方已登记收料确认或核验，不能直接冲回';
    if (receipt.destination === 'warehouse' && receipt.quantity > 0) {
        const stocks = root.fulfillment.stock.filter(row => row.receiptId === receipt.id && row.purchaseId === purchase.id);
        if (stocks.length !== 1) return '请先核对本次收货对应的库存批次';
        const stock = stocks[0];
        if ((stock.reservations || []).some(r => !r.releasedAt)) return '本次收货库存已被预留，请先释放预留';
        if ((root.fulfillment.stockCounts || []).some(c => c.state === 'pending' && c.lines.some(l => l.stockId === stock.id))) return '本次收货库存有待审批的盘点调整，请先处理盘点单';
        if (root.fulfillment.stockMovements.some(m => m.stockId === stock.id && m.kind !== 'receive')) return '本次收货库存已产生后续变动，不能冲回';
        const iqcTask = root.fulfillment.qcTasks.find(t => t.kind === 'incoming' && t.incoming?.receiptId === receipt.id);
        if (iqcTask && (iqcTask.reportIds.length > 0 || iqcTask.incoming?.releasedAt)) return '本次来料已出检验报告或已放行结案，不能直接冲回';
        if (iqcTask || stock.pendingBranchQc) {
            if ((stock.locked ?? 0) !== receipt.quantity || stock.available !== 0) return '本次收货待检库存余额已变化，不能冲回';
        } else if (stock.available !== receipt.quantity || (stock.locked ?? 0) > 0) {
            return '本次收货库存余额已变化，不能冲回';
        }
        const contributes = Math.max(0, sum([stock.quantity, -(stock.locked || 0)]));
        if (contributes > 0) {
            const directBlocker = directFabricShipmentBlocker(root, purchase, contributes);
            if (directBlocker) return directBlocker;
        }
    }
    if (receipt.destination === 'supplier' && receipt.quantity > 0) {
        const branchIds = new Set(root.productions.filter(row => row.sourcePurchaseId === purchase.id).map(row => row.id));
        if (branchIds.size > 0) {
            const required = sum(
                root.fulfillment.shipments
                    .filter(row => row.state === 'departed' || (row.state !== 'cancelled' && !!row.factoryHandover))
                    .flatMap(row => row.lines.filter(item => item.productionId && branchIds.has(item.productionId)).map(shipmentLineFactoryQuantity)),
            );
            if (required > 0) {
                const remainingDelivered = sum(
                    root.fulfillment.receipts
                        .filter(r => r.purchaseId === purchase.id && !r.reversed && r.id !== receipt.id && r.destination === 'supplier')
                        .map(r => r.quantity),
                );
                if (remainingDelivered < required) {
                    return '本次工厂直发收货已被已交运或已离港出运占用，请先撤回工厂交运或核对出运后再冲回';
                }
            }
        }
    }
    return null;
}
/** 误登记最终完工撤回的前置条件校验：未被未取消出运单引用，且来源采购单无待复核/已确认的最终结算。 */
export function productionCompletionReversalBlocker(root: MistState, productionId: string): string | null {
    const branch = root.productions.find(row => row.id === productionId);
    if (!branch) return '生产分支不存在';
    if (branch.closed) return '生产分支已关闭';
    const fact = fulfillmentProductionFact(root, branch.id);
    if (!fact?.completion) return '尚未登记最终完工';
    const shipment = root.fulfillment.shipments.find(s => s.state !== 'cancelled' && s.lines.some(line => line.productionId === branch.id));
    if (shipment) return `生产分支已被出运单 ${shipment.code} 引用，请先取消或移出对应出运`;
    const plan = (root.fulfillment.shippingPlans || []).find(pl => pl.state === 'planned' && pl.lines.some(line => line.productionId === branch.id));
    if (plan) return `生产分支已被出运计划 ${plan.code} 引用，请先取消或调整对应出运计划`;
    if (branch.sourcePurchaseId) {
        if (root.fulfillment.purchases.find(row => row.id === branch.sourcePurchaseId)?.warehouseTransfers?.length) return '来源采购单已有发往仓库记录，不能撤回最终完工';
        if (root.payables?.settlements?.some(row => row.purchaseId === branch.sourcePurchaseId && row.final && ['pending', 'confirmed'].includes(row.state))) return '来源采购单已有待复核或已确认的最终结算，请先撤回或冲回结算';
        const purchaseStocks = root.fulfillment.stock.filter(stock => stock.purchaseId === branch.sourcePurchaseId);
        for (const stock of purchaseStocks) {
            const receipt = stock.receiptId ? root.fulfillment.receipts.find(r => r.id === stock.receiptId) : undefined;
            if (receipt?.reversed) continue;
            if ((stock.reservations || []).some(r => !r.releasedAt)) return '来源采购库存批次存在未释放预留，请先释放预留后再撤回最终完工';
            if ((root.fulfillment.stockCounts || []).some(c => c.state === 'pending' && c.lines.some(l => l.stockId === stock.id))) return '来源采购库存批次存在待审批盘点调整，请先处理盘点单后再撤回最终完工';
            if (root.fulfillment.stockMovements.some(m => m.stockId === stock.id && !['receive', 'unlock', 'lock'].includes(m.kind))) return '来源采购库存批次已发生出库或后续流转，不能撤回最终完工';
        }
    }
    return null;
}
export function shipmentArrivalReversalBlocker(s: FulfillmentShipment): string | null {
    if (s.state !== 'departed' || !s.arrival) return '尚未登记到港';
    if (s.delivered) return '已登记客户签收，请先撤回签收记录';
    return null;
}
export function shipmentDeliveryReversalBlocker(s: FulfillmentShipment, root?: Pick<MistState, 'invoices'>): string | null {
    if (s.state !== 'departed' || !s.delivered) return '尚未登记客户签收';
    if (root?.invoices?.some(inv => !inv.voidedAt && inv.financeStatus !== 'rejected' && inv.dueConfirmation?.shipmentId === s.id)) {
        return '已有应收发票引用本次签收锁定账期，不能撤回签收';
    }
    return null;
}
function mutablePositions(row: PositionedStock) {
    if (!row.positions) row.positions = [{ location: row.location, available: row.available }];
    if (sum(row.positions.map(position => position.available)) !== row.available) fail('位置余额与库存总量不一致，请核对原记录', 'INVALID_STATE');
    return row.positions;
}
function refreshPositionSummary(row: PositionedStock) {
    const positions = row.positions!.filter(position => position.available > 0);
    row.available = sum(positions.map(position => position.available));
    if (positions.length) row.location = positions.length === 1 ? positions[0].location : '多个位置';
}
function sourcePosition(row: PositionedStock, requested?: string) {
    const positions = mutablePositions(row).filter(position => position.available > 0);
    if (requested === undefined && positions.length > 1) fail('请选择本次实际出库位置');
    const position = requested === undefined ? positions[0] : positions.find(position => position.location === requested);
    if (!position) return fail('本次位置没有可用库存');
    return position;
}
export function removeAtPosition(row: PositionedStock, quantity: number, requested?: string) {
    const position = sourcePosition(row, requested);
    if (quantity > position.available) fail('所选位置的可用数量不足');
    position.available = sum([position.available, -quantity]); refreshPositionSummary(row);
    return position.location;
}
export function addAtPosition(row: PositionedStock, quantity: number, location: string) {
    const positions = mutablePositions(row);
    let position = positions.find(position => position.location === location);
    if (!position) { position = { location, available: 0 }; positions.push(position); }
    position.available = sum([position.available, quantity]); refreshPositionSummary(row);
}
export function sampleLoanRemaining(root: MistState, id: string) {
    const loan = root.fulfillment.sampleMovements.find(movement => movement.id === id && movement.kind === 'lend');
    return loan ? sum([loan.quantity, -sum(root.fulfillment.sampleMovements.filter(movement => movement.kind === 'return' && movement.loanId === id).map(movement => movement.quantity))]) : 0;
}
/** Active reservations hold stock for one order line; issue for that line consumes them first (see stock.release). */
export const reservationOpen = (r: StockReservation) => isSampleLoanHold(r)?sampleLoanHoldOpen(r):r.releasedAt ? 0 : sum([r.quantity, -(r.issued || 0),-ordinarySampleLoanReserved(r)]);
export const stockReservedQuantity = (stock: Pick<FulfillmentStock, 'reservations'>) => sum((stock.reservations || []).filter(r=>!isSampleLoanHold(r)).map(reservationOpen));
/** Issue for an order line draws on that line's own reservations first, so reserved goods can still go to their purpose. */
export function consumeReservations(stock: FulfillmentStock, quantity: number, line?: { orderId: string; lineId: string }) {
    const initialFree = freeQuantity(stock);
    let left = quantity;
    const plan: Array<{ r: StockReservation; nextIssued: number }> = [];
    if (line) for (const r of stock.reservations || []) {
        if (left <= 0) break;
        if (r.shipmentId || isSampleLoanHold(r) || r.orderId !== line.orderId || r.lineId !== line.lineId) continue;
        const take = Math.min(left, reservationOpen(r));
        if (take > 0) {
            plan.push({ r, nextIssued: sum([r.issued || 0, take]) });
            left = sum([left, -take]);
        }
    }
    if (left > initialFree) fail(`可用量不足：已预留 ${stockReservedQuantity(stock)} ${stock.unit}`);
    for (const step of plan) step.r.issued = step.nextIssued;
}
export const freeQuantity = (stock: FulfillmentStock) => sum([stock.available, -stockReservedQuantity(stock)]);
export function stockIssueRemaining(root: MistState, id: string) {
    const issue = root.fulfillment.stockMovements.find(movement => movement.id === id && movement.kind === 'issue');
    return issue ? sum([issue.quantity, -sum(root.fulfillment.stockMovements.filter(movement => movement.kind === 'return' && movement.issueId === id).map(movement => movement.quantity))]) : 0;
}
/** Validate against the immutable physical issue and exact purchase branch, never free text. */
function shipmentForIssue(root: MistState, issue: FulfillmentStockMovement, shipmentId: string, departedOnly = false) {
    const f = root.fulfillment;
    if (issue.kind !== 'issue' || issue.materialDelivery) fail('请选择普通出库');
    const stock = get(f.stock, issue.stockId, '库存批次');
    if (stock.sourceKind === 'claimReturn' || !stock.purchaseId) fail('该库存不能关联销售出运');
    const purchase = get(f.purchases, stock.purchaseId!, '来源采购');
    if (purchase.orderId !== stock.orderId || purchase.lineId !== stock.lineId || purchase.unit !== stock.unit) fail('库存与来源采购不一致');
    if (purchase.kind === 'material' || get(root.orders, stock.orderId, '订单').governance?.contract.kind === 'internal') fail('供料或内部订单不能关联销售出运');
    const branches = root.productions.filter(row => row.sourcePurchaseId === stock.purchaseId && row.orderId === stock.orderId && row.lineId === stock.lineId && !row.closed);
    const branch = branches.length === 1 ? branches[0] : undefined, shipment = get(f.shipments, shipmentId, '出运');
    if (shipment.state === 'cancelled' || !branch || (departedOnly && shipment.state !== 'departed')) fail('出运或准确生产分支不可用');
    const matches = shipment.lines.filter(row => row.orderId === stock.orderId && row.lineId === stock.lineId && row.productionId === branch!.id);
    if (matches.length !== 1) fail('出库与出运的订单条目或生产分支不一致');
    if (get(root.orderLines, stock.lineId, '订单条目').unit !== stock.unit) fail('库存与出运的单位不一致');
    const remaining = stockIssueRemaining(root, issue.id);
    if (remaining <= 0) fail('该出库没有可关联的数量');
    const linked = sum(f.stockMovements.filter(row => row.id !== issue.id && row.shipmentLink?.shipmentId === shipment.id && row.shipmentLink.productionId === branch!.id).map(row => stockIssueRemaining(root, row.id)));
    if (sum([linked, remaining]) > matches[0].quantity) fail('关联数量超过本次出运数量');
    return { stock, branch: branch!, shipment };
}
/** Warehouse, dye lot and roll list for a lot entering our stock. Rolls must add up to the received quantity. */
function receiptLot(root: MistState, p: { warehouseId?: unknown; dyeLot?: unknown; shade?: unknown; rolls?: unknown }, quantity: number, unit: string): Partial<FulfillmentStock> {
    const out: Partial<FulfillmentStock> = {};
    if (p.warehouseId !== undefined) {
        const w = root.fulfillment.warehouses.find(row => row.id === p.warehouseId);
        if (!w || !w.active) fail('请选择启用中的仓库');
        out.warehouseId = w!.id;
    }
    if (p.dyeLot !== undefined) out.dyeLot = text(p.dyeLot, '缸号', true, 60);
    if (p.shade !== undefined) out.shade = text(p.shade, '色号', true, 60);
    if (p.rolls !== undefined) {
        if (!Array.isArray(p.rolls) || !p.rolls.length || p.rolls.length > 1000) fail('码单最多 1000 卷');
        const rolls = (p.rolls as unknown[]).map((raw, i) => { const r = (raw || {}) as Record<string, unknown>; return { roll: text(r.roll, `第 ${i + 1} 卷卷号`, true, 60), quantity: qty(r.quantity, `第 ${i + 1} 卷数量`), ...(r.weightKg !== undefined && r.weightKg !== null && r.weightKg !== '' ? { weightKg: qty(r.weightKg, `第 ${i + 1} 卷重量`) } : {}) }; });
        if (new Set(rolls.map(r => r.roll)).size !== rolls.length) fail('码单卷号不能重复');
        if (sum(rolls.map(r => r.quantity)) !== quantity) fail(`码单合计 ${sum(rolls.map(r => r.quantity))} ${unit} 与实收 ${quantity} ${unit} 不一致`);
        out.rolls = rolls;
    }
    return out;
}
const purchaseCommitmentKey = (p: FulfillmentPurchase) => `supplierCommitment.approvers.${p.kind === 'processing' ? 'processing' : 'purchase'}.${p.domain}`;
/** sup11：变更前置条件，申请和批准时都按当时事实重新核对；返回首个阻断原因。 */
function purchaseAmendmentProblem(root: MistState, p: FulfillmentPurchase, to: FulfillmentPurchaseTerms): string {
    if (p.state !== 'approved') return '仅已批准的合同可以变更';
    if (p.groupId && to.due !== p.due && (root.fulfillment?.purchases || []).some(other => other.groupId === p.groupId && other.id !== p.id && other.state !== 'cancelled')) {
        return '合并采购单不能单独变更单条明细交期，如需分别调整请拆分或取消重下';
    }
    const finishedProblem = garmentFinishedPurchaseProblem(get(root.orders,p.orderId,'来源订单'),get(root.orderLines,p.lineId,'来源订单条目'),p.kind,p.unit,to.quantity);
    if (finishedProblem) return finishedProblem;
    const payables = root.payables, settlements = (payables?.settlements || []).filter(s => s.purchaseId === p.id);
    const confirmedSettlements = settlements.filter(s => s.state === 'confirmed');
    const pendingSettlements = settlements.filter(s => s.state === 'pending');
    if (confirmedSettlements.some(s => s.final)) return '合同已完成最终结算，不能再变更；如需更正请先由财务冲回最终结算';
    const settled = sum(confirmedSettlements.map(s => s.quantity)), pendingQty = sum(pendingSettlements.map(s => s.quantity)), settling = pendingSettlements.length > 0;
    const committedSettlementQty = sum([settled, pendingQty]);
    const confirmedAmountMinor = confirmedSettlements.reduce((n, s) => n + BigInt(mistMoneyMinor(s.amount)), BigInt(0));
    const pendingAmountMinor = pendingSettlements.reduce((n, s) => n + BigInt(mistMoneyMinor(s.amount)), BigInt(0));
    const committedSettlementAmountMinor = confirmedAmountMinor + pendingAmountMinor;
    const confirmedDeductionMinor = confirmedSettlements.reduce((n, s) => n + BigInt(settlementDeductionMinor(s)), BigInt(0));
    const billed = (payables?.bills || []).filter(b => b.state === 'open').flatMap(b => b.lines).filter(l => l.purchaseId === p.id).reduce((n, l) => n + BigInt(mistMoneyMinor(l.amount)), BigInt(0));
    const planned = (payables?.plans || []).filter(x => x.purchaseId === p.id && x.state === 'active').reduce((n, x) => n + BigInt(mistMoneyMinor(x.amount)), BigInt(0));
    const planIds = new Set((payables?.plans || []).filter(x => x.purchaseId === p.id).map(x => x.id));
    const pendingPrepayReqMinor = (payables?.requests || []).filter(r => r.purpose === 'prepayment' && (r.state === 'pending' || r.state === 'approved') && (r.purchaseId === p.id || (!!r.planId && planIds.has(r.planId)))).reduce((n, r) => n + BigInt(mistMoneyMinor(r.amount)), BigInt(0));
    const netPrepaidRaw = BigInt(purchasePrepaidMinor(root, p.id)) - BigInt(purchasePrepaymentMovedOutMinor(root, p.id)) + pendingPrepayReqMinor;
    const netPrepaidMinor = netPrepaidRaw > BigInt(0) ? netPrepaidRaw : BigInt(0);
    if (to.quantity < settled) return `变更后数量不能少于已结算 ${settled} ${p.unit}`;
    if (settling && to.quantity < committedSettlementQty) return `变更后数量不能少于已确认及待复核结算合计 ${committedSettlementQty} ${p.unit}`;
    if (to.quantity < p.received) return `变更后数量不能少于已收 ${p.received} ${p.unit}`;
    const transferReceived = sum(root.fulfillment.receipts.filter(r => r.purchaseId === p.id && !r.reversed && r.destination === 'warehouse' && !!r.factoryTransferId).map(r => r.quantity));
    const inTransitToWarehouse = Math.max(0, sum([purchaseWarehouseTransferQuantity(root, p), -transferReceived]));
    const committedPhysical = sum([p.received, inTransitToWarehouse]);
    if (to.quantity < committedPhysical) return `变更后数量不能少于已收及发仓在途合计 ${committedPhysical} ${p.unit}`;
    if (to.price !== p.price && (settled > 0 || settling || billed > BigInt(0))) return '已有结算或供应商票据，单价不能再变更；差价在结算中处理';
    const amount = BigInt(purchaseLineAmountMinor(to.quantity, to.price));
    const netLimit = amount - confirmedDeductionMinor;
    if (amount < confirmedAmountMinor) return '变更后合同金额低于已确认结算合计';
    if (settling && amount < committedSettlementAmountMinor) return '变更后合同金额低于已确认及待复核结算合计';
    if (netLimit < BigInt(0) || netLimit < billed) return confirmedDeductionMinor > BigInt(0) ? '变更后扣除已确认结算扣款的可开票上限低于已登记的供应商票据' : '变更后合同金额低于已登记的供应商票据';
    if (netLimit < planned) return confirmedDeductionMinor > BigInt(0) ? '变更后扣除已确认结算扣款的可开票上限低于付款计划合计，请先调整付款计划' : '变更后合同金额低于付款计划合计，请先调整付款计划';
    if (amount < netPrepaidMinor) return '变更后合同金额低于该合同净持有预付款（含转入及审批中预付）';
    if (to.quantity !== p.quantity) {
        const branch = root.productions.find(job => job.sourcePurchaseId === p.id && !job.closed), fact = branch && fulfillmentProductionFact(root, branch.id);
        if (fact?.release || fact?.completion) return '生产已放行，数量不能再变更；追加数量请另下采购合同';
        if (branch && p.domain === 'fabric') return '面料工厂分支须覆盖完整订单条目数量，数量变化请先变更订单';
        const line = branch && root.orderLines.find(l => l.id === p.lineId);
        const other = root.fulfillment.purchases.filter(x => x.id !== p.id && x.lineId === p.lineId && x.state === 'approved' && x.kind !== 'material' && !isFabricIntermediateProcessing(x));
        if (line && sum([...other.map(x => x.quantity), to.quantity]) > line.qty) return '变更后生产分配总量超过订单条目数量';
    }
    return '';
}
function purchaseSnapshot(purchase: FulfillmentPurchase): FulfillmentPurchaseRevision['snapshot'] {
    const { orderId, lineId, kind, materialKind, stageTerms, iqcRequired, supplierId, supplier, description, quantity, unit, price, currency, due, terms, destination, note, fileIds } = purchase;
    return { orderId, lineId, kind, ...(materialKind?{materialKind}:{}), ...(stageTerms?{stageTerms:{...stageTerms}}:{}), ...(iqcRequired?{iqcRequired:true}:{}), supplierId, supplier, description, quantity, unit, price, currency, due, terms, destination, note, fileIds: [...fileIds] };
}
/** sup41 / mar34：运输字段；货代可从关系智库的代理类组织中选。 */
function normalizeTransport(root: MistState, t: ShipmentTransport, nowIso?: string, previousForwarderRelationId?: string): ShipmentTransport {
    if (!isRecord(t)) fail('运输信息格式无效');
    const opt = (v: unknown, label: string, max = 120) => v === undefined || v === null || v === '' ? undefined : text(v, label, false, max);
    const date = (v: unknown, label: string) => v ? day(v, label) : undefined;
    if (t.containers !== undefined && (!Array.isArray(t.containers) || t.containers.length > 50)) fail('集装箱明细格式无效');
    const relation = t.forwarderRelationId ? (root.market?.relations || []).find(r => r.id === t.forwarderRelationId) : undefined;
    if (t.forwarderRelationId && !relation) fail('货代不在关系智库中');
    if (relation && relation.id !== previousForwarderRelationId) {
        if (relation.status === 'archived') fail(`货代「${relation.name}」已归档，不能再用于新的运输安排`, 'PRECONDITION');
        if (relation.hold) fail(`货代「${relation.name}」往来已冻结（${relation.hold.reason || '往来冻结'}），不能用于新的运输安排`, 'PRECONDITION');
        if (relation.supplierId) {
            const linkedSupplier = (root.market?.suppliers || []).find(s => s.id === relation.supplierId);
            if (linkedSupplier) {
                const blocked = supplierUnavailableReason(linkedSupplier, supplierBusinessDay(nowIso || new Date().toISOString()));
                if (blocked) fail(`货代「${relation.name}」关联供应商不可用（${blocked}）`, 'PRECONDITION');
            }
        }
    }
    const out: ShipmentTransport = {
        vessel: opt(t.vessel, '船名'), voyage: opt(t.voyage, '航次'), forwarder: relation?.name || opt(t.forwarder, '货代'), ...(relation ? { forwarderRelationId: relation.id } : {}),
        etd: date(t.etd, 'ETD'), eta: date(t.eta, 'ETA'), cutoff: opt(t.cutoff, '截关 / 截港时间', 40),
        containers: (t.containers || []).map(c => ({ type: text(c?.type, '柜型', true, 20), number: text(c?.number || '', '柜号', false, 20).toUpperCase(), seal: text(c?.seal || '', '封条号', false, 40) })),
        mainMark: opt(t.mainMark, '正唛', 2000), sideMark: opt(t.sideMark, '侧唛', 2000),
    };
    if (out.etd && out.eta && out.eta < out.etd) fail('ETA 不得早于 ETD');
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length))) as ShipmentTransport;
}
function isDirectFabricOrderLine(root: MistState, orderId: string, lineId: string): boolean {
    const order = root.orders.find(row => row.id === orderId);
    if (!order || order.type !== 'fabric') return false;
    if (root.productions.some(branch => branch.orderId === orderId && branch.lineId === lineId && !branch.closed)) return false;
    return root.fulfillment.purchases.some(
        purchase => purchase.orderId === orderId && purchase.lineId === lineId && purchase.state !== 'cancelled' && purchase.kind === 'material' && purchase.materialKind === 'fabric',
    );
}
function addSample(root: MistState, input: Omit<SampleInput,'source'>&{source:FulfillmentSampleSource}, ctx: MistContext, trustedIncoming?:DevelopmentIncomingSource) {
    const f = root.fulfillment, s = trustedIncoming||source(root, input.source), category = text(input.category, '类别'), quantity = qty(input.quantity), unit = text(input.unit, '单位');
    if (s.kind === 'version' && get(root.devs, s.devId, '来源开发案').billing?.request) fail(DEVELOPMENT_BILLING_LOCK, 'PRECONDITION');
    const groupedShipping=input.sizeQuantities!==undefined;
    if(groupedShipping&&category!=='成衣')fail('尺码件数组合仅用于成衣样品');
    // 订单产前样逐件建档供 QC 判定，只有船样可按尺码成组登记；其他来源（客户来样、开发样等）可成套或多件。
    const orderPp=s.kind==='orderLine'&&input.role!=='shipping';
    if(groupedShipping&&orderPp)fail('尺码件数组合仅用于成衣船样');
    if(orderPp&&category==='成衣'&&(quantity!==1||unit!=='件'))fail('订单产前样逐件建档，数量为1件');
    const sizeQuantities=groupedShipping?normalizeShippingSampleSizes(input.sizeQuantities,quantity):undefined;
    // ord6：成衣样品可一档多件（按尺码逐码登记件数）或一档一套（数量 1 套）；单件仍可直接登记 1 件。
    if (category === '成衣') {
        if (!['件', '套'].includes(unit)) fail('成衣样品按件或套登记');
        if (unit === '套' && quantity !== 1) fail('成衣成套样品每档登记 1 套，多套请分别建档');
        if (unit === '件' && quantity !== 1 && !groupedShipping) fail('多件成衣样品请逐码登记件数，如 M:2');
    }
    if (!sampleUnitAllowsDecimal(unit) && !Number.isInteger(quantity)) fail(`按${unit}计的样品数量须为整数`);
    if (s.kind === 'orderLine') {
        if (!s.productionId && !isDirectFabricOrderLine(root, s.orderId, s.lineId)) fail('订单样品必须关联准确生产分支');
        assertGarmentMaterial(root, s.orderId, s.lineId, ctx);
        const order = get(root.orders, s.orderId, '订单'), allowedRoles: FulfillmentSampleRole[] = order.type === 'garment' ? ['pp', 'shipping'] : ['pioneer', 'head', 'shipping'];
        if (!allowedRoles.includes((input.role || '') as FulfillmentSampleRole)) fail(order.type === 'garment' ? '请选择当前订单的产前样或船样角色' : '请选择当前订单的先锋样、匹头样或船样角色');
        if (category !== (order.type === 'garment' ? '成衣' : '面料')) fail('实物类别与订单业务域不一致');
        if (order.type === 'garment' && !groupedShipping && !text(input.size, '实际样品尺码')) fail('请记录实际样品尺码');
        if (input.role === 'shipping') {
            if (input.shipmentId) {
                const shipment = get(f.shipments, input.shipmentId, '船样对应出运批次');
                const expectedProductionId = s.productionId || '';
                if (shipment.state === 'cancelled' || !shipment.lines.some(line => line.orderId === s.orderId && line.lineId === s.lineId && (line.productionId || '') === expectedProductionId)) fail('船样必须属于准确生产分支的有效出运批次');
                if(!groupedShipping&&f.samples.some(sample=>sample.role==='shipping'&&sample.shipmentId===shipment.id&&sample.source.kind==='orderLine'&&sample.source.orderId===s.orderId&&sample.source.lineId===s.lineId&&(sample.source.productionId||'')===expectedProductionId&&sample.sizeQuantities?.length))fail('请登记本批船样完整尺码件数');
            }
            if(sizeQuantities){const plan=fulfillmentProductionFact(root,s.productionId!)?.sizes||[];if(sizeQuantities.some(row=>!plan.some(size=>size.size===row.size)))fail('船样尺码不属于本工厂生产分支');}
        } else if (input.shipmentId) fail('非船样不绑定出运批次');
    } else if (input.role || input.shipmentId) fail('订单样品角色仅用于准确订单生产分支');
    if (f.samples.length >= 20000) fail('样品台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
    if (f.sampleMovements.length >= 50000) fail('样品流转记录已达上限（最多 50000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
    const id = ctx.id();
    const manualLinks=input.manualLinks===undefined?undefined:normalizeManualSampleLinks(root,ctx,{source:s,category},input.manualLinks);
    const created: FulfillmentSample = { id, ...(manualLinks?{manualLinks}:{}), code: code('SMP', f.samples, ctx), name: text(input.name, '名称'), category, form: text(input.form, '形态'), unit, quantity, available: quantity, location: text(input.location, '位置', false), size: sizeQuantities?sizeQuantities.map(row=>`${row.size} ${row.quantity}`).join(' / '):text(input.size, '尺码', false),...(sizeQuantities?{sizeQuantities}:{}), color: text(input.color, '颜色', false), source: s, ...(s.kind === 'manual' && ctx.actorId ? {registeredById:ctx.actorId} : {}), ...(s.kind === 'version' ? { sourceSampleCode: get(root.versions, s.versionId, '来源版本').sample } : {}), ...(input.role ? { role: input.role } : {}), ...(s.kind === 'orderLine' && input.role === 'pp' ? {materialPlan:garmentMaterialFingerprint(root,s.orderId,s.lineId)} : {}), ...(input.shipmentId ? { shipmentId: input.shipmentId } : {}), qualityRevision: 1, fileIds: files(root, input.fileIds), note: text(input.note, '备注', false), createdAt: ctx.now };
    const prevSamples = structuredClone(f.samples);
    const prevSampleMovements = structuredClone(f.sampleMovements);
    try {
        f.samples.push(created);
        f.sampleMovements.push({ id: ctx.id(), sampleId: id, kind: 'receive', quantity, person: ctx.actorName, location: input.location, note: input.note, at: ctx.now, actor: ctx.actorName });
        if (input.role === 'shipping' && input.shipmentId) {
            initializeShippingSampleBasis(root, created, { kind: input.shippingQuantityBasisKind, evidence: input.shippingQuantityBasisEvidence, independentSource: input.shippingQuantityBasisSource }, ctx);
        }
    } catch (err) {
        f.samples = prevSamples;
        f.sampleMovements = prevSampleMovements;
        throw err;
    }
    return id;
}
/** Called only by the development intake command after its case and receipt are verified. */
export function registerDevelopmentIncomingSample(root:MistState,input:Omit<SampleInput,'source'>&{devId:string;receiptId:string},ctx:MistContext){
    const dev=get(root.devs,input.devId,'来样开发案'),incoming:DevelopmentIncomingSource={kind:'developmentIncoming',devId:dev.id,receiptId:input.receiptId};
    return addSample(root,{...input,source:incoming},ctx,incoming);
}
function sourceDomain(root: MistState, s: FulfillmentSource): 'garment' | 'fabric' { if (s.kind === 'orderLine')
    return get(root.orders, s.orderId, '订单').type; return s.kind === 'version' && developmentDomain(get(root.devs, s.devId, '开发案').values)==='fabric' ? 'fabric' : 'garment'; }
export const fulfillmentSampleRoleLabel = (role?: FulfillmentSampleRole) => ({ pp: '产前样', pioneer: '先锋样', head: '匹头样', shipping: '船样' }[role || 'pp']);
export function sampleDeleteBlocker(
    root: {
        devs?: Array<{ id?: string; sampleReferences?: Array<{ sampleId: string }>; billing?: { makingFees?: Array<{ sampleId: string }>; request?: unknown } }>;
        versions?: Array<{ id: string; devId: string; archivedAt?: string | null; confirmations?: Array<{ samples?: Array<{ sampleId: string }> }> }>;
        fulfillment: FulfillmentState;
    },
    sample: FulfillmentSample,
): string | null {
    if (sample.source.kind === 'developmentIncoming') return '开发来样由开发案管理，不能直接删除';
    if (sample.shippingQuantityBasis || sample.shippingQuantityBasisHistory?.length) return '已确认船样数量口径的样品不能删除';
    if (root.fulfillment.qcTasks.some(task => task.sampleId === sample.id)) return '已关联 QC 检验任务的样品不能删除';
    if ((root.devs || []).some(dev => (dev.sampleReferences || []).some(ref => ref.sampleId === sample.id))) return '已被开发案引用的样品不能删除';
    if (sample.source.kind === 'version') {
        const src = sample.source;
        const dev = (root.devs || []).find(item => item.id === src.devId);
        if (dev?.billing?.makingFees?.some(fee => fee.sampleId === sample.id)) return '已登记制作费的实物不能删除';
        if (dev?.billing?.request) return DEVELOPMENT_BILLING_LOCK;
        const version = (root.versions || []).find(item => item.id === src.versionId && item.devId === src.devId);
        if (version?.archivedAt) return '已留档版本的实物不能删除';
        if (version?.confirmations?.some(c => c.samples?.some(ref => ref.sampleId === sample.id))) return '已被需求方确认引用的实物不能删除';
    }
    if (root.fulfillment.samples.some(other => other.id !== sample.id && other.manualLinks?.archiveId === sample.id)) return '已有其他样品归并到本档案下，请先处理子样品';
    const moves = root.fulfillment.sampleMovements.filter(m => m.sampleId === sample.id);
    if (moves.some(m => !['receive', 'move', 'scrap'].includes(m.kind) || m.shipmentLink || m.incomingTransfer || m.referenceTransfer || m.commercialLoan || m.commercialReturn))
        return '已发生借出、寄送或退厂等流转的样品不能删除';
    return null;
}
export function qcCancelBlocker(root: { fulfillment: FulfillmentState }, task: FulfillmentQcTask): string | null {
    if (!['sample', 'production', 'patrol'].includes(task.kind)) return '来料检验或退货隔离任务不能直接取消';
    if (!['pending', 'working'].includes(task.state)) return '当前状态的 QC 任务不能取消';
    if (task.reportIds.length > 0 || root.fulfillment.qcReports.some(r => r.taskId === task.id)) return '已提交检验报告的 QC 任务不能取消';
    if (task.businessConfirmation || task.businessContinued || task.dispositions?.length) return '已有业务确认或处置记录的 QC 任务不能取消';
    return null;
}
const hasActiveDomesticShipmentInvoice = (root: MistState, shipmentId: string) =>
    (root.invoices || []).some(i => i.domesticShipmentId === shipmentId && !i.voidedAt && i.financeStatus !== 'rejected');

/** 取消出运前须先撤销的事实；服务端拦截与出运页按钮提示共用同一组文字。 */
export function shipmentCancelBlockers(root: MistState, shipment: Pick<FulfillmentShipment, 'id' | 'booking' | 'factoryHandover' | 'warehouseIssues'>) {
    const f = root.fulfillment;
    return [
        ...(shipment.booking ? [`已有订舱号 ${shipment.booking}，请后勤在运输安排中清空订舱号并写明原因`] : []),
        ...(shipment.factoryHandover ? ['已登记工厂交运，请先撤回工厂交运'] : []),
        ...(shipment.warehouseIssues?.some(issue => !issue.reversed) ? ['已登记仓库出库，请先冲回本票出库'] : []),
        ...(f.documents.some(d => d.shipmentId === shipment.id && d.status === 'issued') ? ['已有已出具的 CI / PL 等单据，请先作废'] : []),
        ...(hasActiveDomesticShipmentInvoice(root, shipment.id) ? ['已关联有效国内含税发票，请先驳回或作废关联发票'] : []),
        ...(f.customs.some(c => c.shipmentId === shipment.id && c.status === 'cleared') ? ['报关已放行，不能取消'] : f.customs.some(c => c.shipmentId === shipment.id && c.status !== 'draft') ? ['已登记报关申报，请后勤先将报关改回草稿'] : []),
        ...(f.stockMovements.some(m => m.shipmentLink?.shipmentId === shipment.id && stockIssueRemaining(root, m.id) > 0) ? ['已关联库存出库，请先解除关联'] : []),
        ...((root.orderCosts?.expenses || []).some(e => !e.voided && e.scope === 'shipment' && e.shipmentId === shipment.id) ? ['本票出运存在未作废的出运费用，请先作废相关费用'] : []),
    ];
}
export function qcTaskUsesFabricTool(root: MistState | null | undefined, task: Pick<FulfillmentQcTask, 'domain' | 'kind' | 'incoming'>): boolean {
    if (task.domain === 'fabric') return true;
    if (task.kind !== 'incoming' || !task.incoming || !root) return false;
    const receipt = root.fulfillment.receipts.find(r => r.id === task.incoming!.receiptId);
    const po = receipt ? root.fulfillment.purchases.find(p => p.id === receipt.purchaseId) : undefined;
    if (po && (po.materialKind === 'fabric' || po.materialKind === 'greige')) return true;
    return /^(米|码|卷|匹|m|yd|yds)$/i.test((po?.unit || task.incoming.unit || '').trim());
}
export function fulfillmentProductionFact(root: MistState, productionId: string) { return root.fulfillment.productionFacts?.find(fact => fact.productionId === productionId); }
function productionFact(root: MistState, productionId: string): FulfillmentProductionFact {
    const existing = fulfillmentProductionFact(root, productionId);
    if (existing) return existing;
    const created = { productionId, sizes: [], revision: 1 };
    (root.fulfillment.productionFacts ||= []).push(created);
    return created;
}
function normalizeSizes(value: unknown, total: number, required: boolean, integerOnly = false): FulfillmentSizeQuantity[] {
    const list: any[] = Array.isArray(value) ? value : fail('请登记准确生产尺码与数量');
    if (required && !list.length) fail('请登记准确生产尺码与数量');
    if (list.length > 200) fail('尺码明细最多 200 项');
    const rows = list.map(row => ({ size: text(row?.size, '尺码', true, 80), quantity: qty(row?.quantity, '尺码数量') }));
    if (integerOnly && rows.some(row => !Number.isSafeInteger(row.quantity))) fail('成衣尺码件数须为正整数');
    if (new Set(rows.map(row => row.size)).size !== rows.length) fail('尺码不得重复');
    if (rows.length && sum(rows.map(row => row.quantity)) !== total) fail('尺码数量合计必须等于对应总数量');
    return rows;
}
/** Archive existing evidence before invalidating it; report IDs keep each decision with its original inspection. */
function archiveQcBusiness(root:MistState,task:FulfillmentQcTask,ctx:MistContext,reason:QcBusinessEvidenceArchive['reason']) {
    if(!task.businessConfirmation&&!task.businessContinued)return;
    const reportId=task.businessConfirmation?.reportId||task.businessContinued?.reportId||task.reportIds.at(-1);
    const report=root.fulfillment.qcReports.find(row=>row.id===reportId&&row.taskId===task.id);
    (task.businessHistory??=[]).push({id:ctx.id(),...(reportId?{reportId}:{}),...(report?.scopeRevision!==undefined?{qualityRevision:report.scopeRevision}:{}),reason,
        ...(task.businessConfirmation?{confirmation:structuredClone(task.businessConfirmation)}:{}),...(task.businessContinued?{continued:structuredClone(task.businessContinued)}:{}),
        archivedAt:ctx.now,archivedBy:ctx.actorName,...(ctx.actorId?{archivedById:ctx.actorId}:{})});
}

function scopeRevision(root: MistState, task: FulfillmentQcTask): number {
    if (task.sampleId) return get(root.fulfillment.samples, task.sampleId, '准确实物样品').qualityRevision || 1;
    return task.source.kind === 'orderLine' && task.source.productionId ? fulfillmentProductionFact(root, task.source.productionId)?.revision || 1 : 1;
}
function requireSampleRole(root: MistState, branch: MistProduction, role: FulfillmentSampleRole, shipmentId?: string) {
    const requirements = productionSampleRequirements(root, branch, role, shipmentId);
    if (requirements.length && requirements.every(row => row.waived)) return [];
    if(role==='pp'){const materialPlan=garmentMaterialFingerprint(root,branch.orderId,branch.lineId),samples=root.fulfillment.samples.filter(sample=>sample.role==='pp'&&sample.source.kind==='orderLine'&&sample.source.productionId===branch.id);if(materialPlan&&samples.length&&!samples.some(sample=>sample.materialPlan===materialPlan))fail('用料计划已变化，请重新登记产前样');}
    const pending = requirements.find(row => !row.ok);
    if (pending) fail(`${fulfillmentSampleRoleLabel(role)}${pending.label ? `（${pending.label}）` : ''}：${pending.reason}`, 'PRECONDITION');
    if(role==='pp'){const materialPlan=garmentMaterialFingerprint(root,branch.orderId,branch.lineId);if(materialPlan&&requirements.some(row=>get(root.fulfillment.samples,row.evidence!.sampleId,'产前样').materialPlan!==materialPlan))fail('用料计划已变化，请重新登记产前样');}
    return [...new Map(requirements.filter(row => row.evidence).map(row => [row.evidence!.sampleId, row.evidence!])).values()];
}
function requireProductionQc(root: MistState, branch: MistProduction) {
    const tasks = root.fulfillment.qcTasks.filter(task => task.kind === 'production' && task.source.kind === 'orderLine' && task.source.productionId === branch.id);
    if (!tasks.length) fail('当前生产分支尚无专业生产QC报告', 'PRECONDITION');
    const fact = fulfillmentProductionFact(root, branch.id), sizes = fact?.completion?.sizeQuantities.length ? fact.completion.sizeQuantities : fact?.sizes || [];
    for (const task of tasks) {
        const latest = root.fulfillment.qcReports.find(report => report.id === task.reportIds.at(-1));
        // An approved concession accepts this exact failed report (customer agreed in writing); a newer report needs its own decision.
        const conceded = qcConcessionReleases(task);
        if (!latest || latest.result === 'reject' && !conceded || task.state !== 'reported' || latest.scopeRevision !== scopeRevision(root, task)) fail('当前生产分支仍有未解除的质量门禁', 'PRECONDITION');
        if (!conceded && get(root.orders, branch.orderId, '订单').type === 'garment') {
            if (!sizes.length) fail('生产QC缺少准确尺码依据', 'PRECONDITION');
            const reports = task.reportIds.map(id => get(root.fulfillment.qcReports, id, '报告')).filter(report => report.scopeRevision === scopeRevision(root, task));
            for (const size of sizes) {
                const last = reports.flatMap(report => report.sizeChecks || []).filter(check => check.size === size.size).at(-1);
                if (!last || last.result !== 'pass') fail(`生产QC尚未覆盖尺码 ${size.size}`, 'PRECONDITION');
            }
        }
    }
    const patrolBlocked = root.fulfillment.qcTasks.some(task => {
        if (task.kind !== 'patrol' || task.source.kind !== 'orderLine' || task.source.productionId !== branch.id) return false;
        if (['blocked', 'awaiting_business'].includes(task.state)) return true;
        const latest = root.fulfillment.qcReports.find(report => report.id === task.reportIds.at(-1));
        return !!latest && latest.result === 'reject' && !qcConcessionReleases(task);
    });
    if (patrolBlocked) fail('当前生产分支存在未解除的巡检质量问题，须复验及业务恢复', 'PRECONDITION');
}
/** Read projections share the shipping gate's current-scope and size coverage rules. */
export function fulfillmentProductionQcPassed(root: MistState, branch: MistProduction): boolean {
    try { requireProductionQc(root, branch); return true; }
    catch { return false; }
}
/**
 * H8：委外加工回交入我方仓库的成品，终期 QC 通过后放行锁定量。
 * 门禁挂在该生产分支的终期 QC 上（复用 requireProductionQc），不另建来料检验任务，避免同一批货被两套检验重复锁死。
 */
export function releaseProcessingReturnStock(root: MistState, branchId: string, context: MistContext) {
    const branch = root.productions.find(job => job.id === branchId);
    if (!branch?.sourcePurchaseId || !fulfillmentProductionQcPassed(root, branch)) return;
    const f = root.fulfillment;
    for (const stock of f.stock.filter(row => row.pendingBranchQc && row.purchaseId === branch.sourcePurchaseId && (row.locked || 0) > 0)) {
        const quantity = stock.locked || 0;
        stock.locked = 0;
        delete stock.pendingBranchQc;
        addAtPosition(stock, quantity, stock.location);
        f.stockMovements.push({ id: context.id(), stockId: stock.id, kind: 'unlock', quantity, location: stock.location, person: context.actorName, note: '终期 QC 通过，放行加工回交成品', at: context.now, actor: context.actorName });
        audit(root, context, 'procurement', stock.purchaseId!, `加工回交成品 ${quantity} ${stock.unit} 终期 QC 通过，已放行可用`, { view: 'procurement', id: stock.purchaseId! }, notificationOwners(root, 'procurement', stock.purchaseId!));
    }
}
/** Completion is an explicit quantity fact; a legacy lane or percentage cannot replace it. */
export function fulfillmentProductionColumn(root: MistState, branch: MistProduction): MistProduction['col'] {
    if (fulfillmentProductionFact(root, branch.id)?.completion && fulfillmentProductionQcPassed(root, branch)) return 'done';
    return branch.col === 'done' ? 'qc' : branch.col;
}
function materialQualityProof(root: MistState, purchase: FulfillmentPurchase, delivery?: MaterialDeliveryLink) {
    // Bought materials have receipt/IQC evidence, not a production branch. IQC stock stays
    // unavailable until incoming.close releases it; the stock issue gate enforces that balance.
    // Greige going to the next mill is counted there; production QC applies to processed output.
    if (purchase.kind === 'material' || isFabricStageSource(purchase) || !root.orders.find(order => order.id === purchase.orderId)?.governance?.contract.internalSupply) return;
    const branch = root.productions.find(job => job.sourcePurchaseId === purchase.id && !job.closed);
    if (!branch) fail('来源面料缺少准确生产分支');
    requireProductionQc(root, branch!);
    if (delivery) delivery.sourceQcReportIds = root.fulfillment.qcTasks.filter(task => task.kind === 'production' && task.source.kind === 'orderLine' && task.source.productionId === branch!.id).map(task => task.reportIds.at(-1)!);
}
/** Read-only source gate for delivery choices; writes still enforce QC and actual stock balances. */
export function materialDeliveryQualityBlocker(root: MistState, purchase: FulfillmentPurchase, stockId?: string): string {
    try { materialQualityProof(root, purchase); }
    catch (error) { if (error instanceof MistCommandError) return error.message; throw error; }
    const stocks = root.fulfillment.stock.filter(stock => stock.purchaseId === purchase.id && (!stockId || stock.id === stockId));
    // A sibling lot's release must never make this lot appear issuable. With no exact lot,
    // only block when none of the source's stock is usable (e.g. purchase-level choices).
    if (stocks.length && stocks.every(stock => stock.available <= 0)) {
        const incoming = root.fulfillment.qcTasks.filter(task => task.kind === 'incoming' && stocks.some(stock => stock.id === task.incoming?.stockId));
        if (incoming.some(task => !task.incoming?.releasedAt)) return '来源批次来料检验尚未放行';
        if (incoming.some(task => task.incoming?.rejectedQuantity)) return '来源批次来料检验已拒收';
        if (stocks.some(stock => (stock.locked || 0) > 0)) return '来源批次质量冻结，尚未放行';
        return '来源批次没有可用库存';
    }
    return '';
}
function requireProductionRelease(root: MistState, branch: MistProduction, context: InternalFabricContext, recordingInspection = false) {
    assertGarmentMaterial(root, branch.orderId, branch.lineId, context);
    assertMistOrderApproved(root, branch.orderId);
    assertMistOrderDeposit(root, branch.orderId);
    const fact = fulfillmentProductionFact(root, branch.id);
    if (!fact?.release) fail('当前生产分支尚未由业务明确放行', 'PRECONDITION');
    const hold = fact?.hold;
    if (!recordingInspection && hold) fail(`生产分支已异常暂停（${PRODUCTION_HOLD_CATEGORIES[hold.category]}：${hold.reason}），恢复生产后再继续`, 'PRECONDITION');
    requireSampleRole(root, branch, get(root.orders, branch.orderId, '订单').type === 'garment' ? 'pp' : 'pioneer');
    if (branch.sourcePurchaseId) {
        const purchase = get(root.fulfillment.purchases, branch.sourcePurchaseId, '来源合同');
        if (purchase.state !== 'approved' || !purchase.offlineSend || !purchase.supplierConfirmation) fail('来源合同尚未批准、线下发出并取得供应商确认', 'PRECONDITION');
    }
    // A failed patrol stops the branch just like a failed production check; it is cleared by re-inspection or a disposition.
    if (!recordingInspection && root.fulfillment.qcTasks.some(task => (task.kind === 'production' || task.kind === 'patrol') && task.source.kind === 'orderLine' && task.source.productionId === branch.id && ['blocked', 'awaiting_business'].includes(task.state))) fail('当前生产分支因质量问题暂停，须复验及业务恢复', 'PRECONDITION');
}
/** Shared core commands call this before mutating a production board position/progress. */
export function assertProductionTransition(root: MistState, production: MistProduction, target: MistProduction['col'], pct: number, context: InternalFabricContext = {actorName:''}) {
    if (fulfillmentProductionFact(root, production.id)?.completion && pct !== 100) fail('已登记最终完工，不能改写生产进度');
    const cols = ['cut', 'sew', 'finish', 'qc', 'done'];
    if (pct > production.pct || cols.indexOf(target) > cols.indexOf(production.col) || target === 'done') requireProductionRelease(root, production, context);
    if (target === 'done') { physicalCapacity(root, { orderId: production.orderId, lineId: production.lineId, productionId: production.id, quantity: 0, factoryConfirmedAt: '' }); requireProductionQc(root, production); }
}
function requireEditableShipment(s: FulfillmentShipment) { if (s.state === 'departed' || s.state === 'cancelled')
    fail('已出运或已取消记录不能修改', 'PRECONDITION'); }
/** Finished-fabric direct-purchase capacity: fabric orders fulfilled via approved finished fabric PO (materialKind='fabric') without outsourced processing branches, counted only from non-reversed QC-released stock minus locked, rejected/reversed/scrapped and net stock count loss. */
export function directFabricFinishedCapacity(root: MistState, lineId: string): number {
    const line = root.orderLines.find(row => row.id === lineId);
    if (!line) return 0;
    const order = root.orders.find(row => row.id === line.orderId);
    if (!order || order.type !== 'fabric') return 0;
    if (root.productions.some(branch => branch.lineId === lineId && !branch.closed)) return 0;
    const directPurchases = root.fulfillment.purchases.filter(
        purchase => purchase.orderId === line.orderId && purchase.lineId === lineId && purchase.state === 'approved' && purchase.kind === 'material' && purchase.materialKind === 'fabric' && purchase.unit === line.unit,
    );
    if (!directPurchases.length) return 0;
    const purchaseIds = new Set(directPurchases.map(purchase => purchase.id));
    const released = root.fulfillment.stock
        .filter(stock => stock.orderId === line.orderId && stock.lineId === lineId && stock.sourceKind !== 'claimReturn' && stock.purchaseId && purchaseIds.has(stock.purchaseId) && stock.unit === line.unit)
        .map(stock => {
            const receipt = stock.receiptId ? root.fulfillment.receipts.find(r => r.id === stock.receiptId) : undefined;
            if (receipt?.reversed) return 0;
            const moves = (root.fulfillment.stockMovements || []).filter(m => m.stockId === stock.id);
            const removed = sum(moves.filter(m => m.kind === 'reject' || m.kind === 'reverse' || m.kind === 'scrap').map(m => m.quantity));
            const netAdjust = sum(moves.filter(m => m.kind === 'adjust').map(m => m.quantity));
            const netLoss = netAdjust < 0 ? -netAdjust : 0;
            return Math.max(0, sum([stock.quantity, -(stock.locked || 0), -removed, -netLoss]));
        });
    return sum(released);
}
function physicalCapacity(root: MistState, line: ShipmentLine): number {
    if (!line.productionId) {
        const direct = directFabricFinishedCapacity(root, line.lineId);
        if (direct > 0) return direct;
        return fail('出运缺少准确生产分支，请重新核对来源', 'PRECONDITION');
    }
    const branch = get(root.productions, line.productionId, '准确生产分支');
    if (branch.orderId !== line.orderId || branch.lineId !== line.lineId)
        fail('生产分支不属于当前出运条目');
    const fact = fulfillmentProductionFact(root, branch.id);
    if (!fact?.completion) return fail('当前生产分支尚未登记独立最终完工数量', 'PRECONDITION');
    if (fact.completion.quantity !== branch.qty && fact.customerAcceptance?.completionId !== fact.completion.id) fail('最终完工数量与计划存在差异，须取得客户明确接受', 'PRECONDITION');
    return fact.completion.quantity;
}
const purchaseWarehouseTransferRejectedQuantity = (root: MistState, purchase: Pick<FulfillmentPurchase, 'id' | 'warehouseTransfers'>) => {
    const transferIds = new Set((purchase.warehouseTransfers || []).map(t => t.id));
    if (!transferIds.size) return 0;
    return sum(root.fulfillment.receipts.filter(r => r.purchaseId === purchase.id && !r.reversed && r.destination === 'warehouse' && !!r.factoryTransferId && transferIds.has(r.factoryTransferId)).map(r => r.rejected));
};
const purchaseWarehouseTransferQuantity = (root: MistState, purchase: Pick<FulfillmentPurchase, 'id' | 'warehouseTransfers'>) => Math.max(0, sum([
    ...(purchase.warehouseTransfers || []).map(t => t.quantity),
    -purchaseWarehouseTransferRejectedQuantity(root, purchase),
]));
const purchaseWarehouseBoundQuantity = (root: MistState, purchase: Pick<FulfillmentPurchase, 'id' | 'warehouseTransfers'>) => Math.max(0, sum([
    purchaseWarehouseTransferQuantity(root, purchase),
    ...root.fulfillment.receipts.filter(r => r.purchaseId === purchase.id && !r.reversed && r.destination === 'warehouse' && !r.factoryTransferId).map(r => r.quantity),
]));
const shipmentLineFactoryQuantity = (line: Pick<ShipmentLine, 'quantity' | 'sources'>) => line.sources ? sum(line.sources.filter(src => src.kind === 'factory').map(src => src.quantity)) : line.quantity;
/** Returns available factory-direct quantity for a production branch, or null when final completion is not yet recorded. */
export function shipmentSourceFactoryAvailable(root: MistState, lineId: string, productionId?: string, excludeShipmentId?: string): number | null {
    if (!productionId) return 0;
    const branch = root.productions.find(row => row.id === productionId);
    if (!branch) return 0;
    const completion = fulfillmentProductionFact(root, branch.id)?.completion;
    if (!completion) return null;
    const purchase = branch.sourcePurchaseId ? root.fulfillment.purchases.find(row => row.id === branch.sourcePurchaseId) : undefined;
    const otherFactory = sum(root.fulfillment.shipments.filter(s => s.id !== excludeShipmentId && s.state !== 'cancelled').flatMap(s => s.lines.filter(l => l.lineId === lineId && l.productionId === productionId).map(shipmentLineFactoryQuantity)));
    const warehouseBound = purchase ? purchaseWarehouseBoundQuantity(root, purchase) : 0;
    return Math.max(0, sum([completion.quantity, -otherFactory, -warehouseBound]));
}
function checkPhysicalReservation(root: MistState, line: ShipmentLine, excludeShipmentId?: string) {
    const capacity = physicalCapacity(root, line);
    const reserved = sum(root.fulfillment.shipments.filter(s => s.id !== excludeShipmentId && s.state !== 'cancelled').flatMap(s => s.lines.filter(l => l.lineId === line.lineId && l.productionId === line.productionId).map(l => l.quantity)));
    if (sum([reserved, line.quantity]) > capacity) fail('本次与已有预留超过该来源分支实际交付数量');
    if (line.productionId) {
        const branch = root.productions.find(row => row.id === line.productionId);
        const purchase = branch?.sourcePurchaseId ? root.fulfillment.purchases.find(row => row.id === branch.sourcePurchaseId) : undefined;
        const otherFactory = sum(root.fulfillment.shipments.filter(s => s.id !== excludeShipmentId && s.state !== 'cancelled').flatMap(s => s.lines.filter(l => l.lineId === line.lineId && l.productionId === line.productionId).map(shipmentLineFactoryQuantity)));
        if (line.sources) {
            const thisFactory = shipmentLineFactoryQuantity(line);
            if (thisFactory > 0) {
                const warehouseBound = purchase ? purchaseWarehouseBoundQuantity(root, purchase) : 0;
                if (sum([otherFactory, thisFactory, warehouseBound]) > capacity) fail('本次与已有工厂直发及发往仓库数量超过该来源分支可直发数量', 'PRECONDITION');
            }
        } else {
            const transfers = purchase ? purchaseWarehouseTransferQuantity(root, purchase) : 0;
            if (sum([otherFactory, line.quantity, transfers]) > capacity) fail('本次与已有出运或发往仓库数量超过该来源分支实际完工数量', 'PRECONDITION');
        }
    }
}
/** A finished factory quantity permits planning and QC; departure needs the actual supplier handover. */
export function shipmentHandoverBlocker(root: MistState, shipment: FulfillmentShipment): string {
    const checked = new Set<string>();
    const checkedDirectLines = new Set<string>();
    for (const line of shipment.lines) {
        if (!line.productionId) {
            if (checkedDirectLines.has(line.lineId)) continue;
            checkedDirectLines.add(line.lineId);
            if (directFabricFinishedCapacity(root, line.lineId) <= 0) continue;
            const sourceLine = root.orderLines.find(row => row.id === line.lineId);
            if (!sourceLine) return '来源订单条目不可用';
            const directPurchases = root.fulfillment.purchases.filter(
                row => row.orderId === line.orderId && row.lineId === line.lineId && row.state === 'approved' && row.kind === 'material' && row.materialKind === 'fabric' && row.unit === sourceLine.unit,
            );
            if (!directPurchases.length) return '来源成品面料采购合同不可用';
            const departed = root.fulfillment.shipments.filter(row => row.id !== shipment.id && row.state === 'departed').flatMap(row => row.lines.filter(item => item.lineId === line.lineId && !item.productionId).map(item => item.quantity));
            const required = sum([...departed, ...shipment.lines.filter(item => item.lineId === line.lineId && !item.productionId).map(item => item.quantity)]);
            const received = sum(directPurchases.map(row => row.received));
            if (received < required) return `成品面料采购交付尚未完成：已交付 ${received}，本次出运后累计需 ${required} ${sourceLine.unit}`;
            continue;
        }
        const branch = root.productions.find(row => row.id === line.productionId);
        if (!branch?.sourcePurchaseId || checked.has(branch.id)) continue;
        checked.add(branch.id);
        const purchase = root.fulfillment.purchases.find(row => row.id === branch.sourcePurchaseId);
        const sourceLine = root.orderLines.find(row => row.id === branch.lineId);
        if (!purchase || !sourceLine) return '来源合同或订单条目不可用';
        if (purchase.unit !== sourceLine.unit) return '来源合同与出运计量单位不一致';
        const departed = root.fulfillment.shipments.filter(row => row.id !== shipment.id && row.state === 'departed').flatMap(row => row.lines.filter(item => item.productionId === branch.id).map(item => item.quantity));
        const required = sum([...departed, ...shipment.lines.filter(item => item.productionId === branch.id).map(item => item.quantity)]);
        if (purchase.received < required) return `${purchase.code} 货物尚未完成交接：已交接 ${purchase.received}，本次出运后累计需 ${required} ${purchase.unit}`;
    }
    return '';
}
/** 订单条款可能在排单后经审批更新，准备与离港时仍须按最新上限核对全部有效出运。 */
function assertCurrentShipmentTolerance(root: MistState, shipment: FulfillmentShipment) {
    for (const lineId of new Set(shipment.lines.map(line => line.lineId))) {
        const line = get(root.orderLines, lineId, '来源条目'), order = get(root.orders, line.orderId, '订单');
        const cumulative = sum(root.fulfillment.shipments.filter(item => item.state !== 'cancelled').flatMap(item => item.lines.filter(row => row.lineId === lineId).map(row => row.quantity)));
        assertShipmentWithinTolerance(line, order.governance?.contract, cumulative);
    }
}
function sourceQuality(root: MistState, line: ShipmentLine, context: InternalFabricContext) {
    if(get(root.orders,line.orderId,'订单').governance?.contract.kind==='internal')fail('内部订单请登记库存交接');
    physicalCapacity(root, line);
    if (!line.productionId && directFabricFinishedCapacity(root, line.lineId) > 0) {
        const incomingBlocked = root.fulfillment.qcTasks.some(task => task.kind === 'incoming' && task.source.kind === 'orderLine' && task.source.lineId === line.lineId && !task.incoming?.releasedAt && ['blocked', 'awaiting_business'].includes(task.state));
        if (incomingBlocked) fail('来源成品面料存在未处置的来料质量异常，须复验放行后出运', 'PRECONDITION');
        return;
    }
    const production = root.productions.filter(p => p.lineId === line.lineId && p.id === line.productionId);
    if (!production.length)
        fail('当前条目尚无可核对的实际生产分支及生产QC报告', 'PRECONDITION');
    for (const branch of production) {
        requireProductionRelease(root, branch, context);
        requireProductionQc(root, branch);
    }
}
function requiredShipmentDocuments(root: MistState, shipment: FulfillmentShipment) {
    const documents = root.fulfillment.documents.filter(document => document.shipmentId === shipment.id && document.status === 'issued');
    if (!documents.some(document => document.type === 'PL')) fail('请先签发本票装箱单');
    for (const orderId of new Set(shipment.lines.map(line => line.orderId))) if (!documents.some(document => document.type === 'CI' && document.orderId === orderId)) fail('请按原订单分别签发CI');
    return documents.filter(document => document.type === 'PL' || document.type === 'CI');
}
const reviewMoney = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 采购审批参考：来源订单条目的售价（原币），审批人据此对照采购成本。 */
function purchaseSaleReference(root: MistState, p: { orderId: string; lineId: string }) {
  const order = root.orders.find(o => o.id === p.orderId), line = root.orderLines.find(l => l.id === p.lineId && l.orderId === p.orderId);
  if (!order || !line || !(line.price > 0)) return [];
  return [{ label: '当前订单售价参考', value: `${line.qty} ${line.unit} × ${line.price} = ${reviewMoney(lineAmount(line.qty, line.price))} ${order.currency}` }];
}
export function getFulfillmentReviews(root: MistState): MistReviewTask[] { return [...purchaseReviews(root), ...purchaseAmendmentReviews(root)]; }
export function purchaseAmendmentText(p: Pick<FulfillmentPurchase, 'unit' | 'currency'> & { priceMasked?: boolean }, a: Pick<FulfillmentPurchaseAmendment, 'from' | 'to'>): string {
    const text = [a.from.quantity !== a.to.quantity ? `数量 ${a.from.quantity} → ${a.to.quantity} ${p.unit}` : '', a.from.price !== a.to.price ? `单价 ${a.from.price} → ${a.to.price} ${p.currency}` : '', a.from.due !== a.to.due ? `交期 ${a.from.due} → ${a.to.due}` : ''].filter(Boolean).join('；');
    return text || (p.priceMasked ? '单价变更（已隐藏）' : '');
}
function purchaseAmendmentReviews(root: MistState): MistReviewTask[] {
    return (root.fulfillment?.purchases || []).flatMap(p => (p.amendments || []).flatMap((a, index): MistReviewTask[] => a.state === 'withdrawn' ? [] : [{
        id: `procurement-amendment:${a.id}`, roundNumber: index + 1, kind: 'procurementAmendment', entityId: a.id, title: `${p.code} · ${p.supplier} 合同变更`, requesterId: a.requesterId, reviewerIds: [...a.reviewerIds],
        status: a.state === 'pending' ? 'pending' : a.state === 'approved' ? 'approved' : 'rejected', submittedAt: a.submittedAt, decision: reviewDecision(a.decision?.actor, a.decision?.at, a.decision?.note), requiredPermission: 'procurement:approve', fileIds: [...a.fileIds], target: { view: 'procurement', id: p.id },
        details: [{ label: '来源', value: fulfillmentSourceLabel(root, { kind: 'orderLine', orderId: p.orderId, lineId: p.lineId }) }, { label: '供应商', value: p.supplier }, { label: '变更内容', value: purchaseAmendmentText(p, a) },
            { label: '合同金额', value: `${reviewMoney(purchaseLineAmount(a.from.quantity, a.from.price))} → ${reviewMoney(purchaseLineAmount(a.to.quantity, a.to.price))} ${p.currency}` }, { label: '已收', value: `${p.received} ${p.unit}` }, { label: '变更原因', value: a.reason }, { label: '供应商同意依据', value: a.evidence }],
    }]));
}
function purchaseReviewStatus(p: Pick<FulfillmentPurchase, 'state' | 'decision'>): MistReviewTask['status'] {
    if (p.state === 'pending') return 'pending';
    if (p.state === 'approved') return 'approved';
    if (p.state === 'cancelled') return p.decision?.decision === 'approved' ? 'approved' : 'rejected';
    return 'rejected';
}
function purchaseReviews(root: MistState): MistReviewTask[] {
    const submitted = (root.fulfillment?.purchases || []).filter(p => p.submittedAt && !(p.state === 'cancelled' && !p.decision));
    const seenGroups = new Set<string>();
    const tasks: MistReviewTask[] = [];
    for (const p of submitted) {
        if (p.groupId) {
            if (seenGroups.has(p.groupId)) continue;
            seenGroups.add(p.groupId);
        }
        const members = p.groupId ? submitted.filter(x => x.groupId === p.groupId && x.state !== 'cancelled') : [p];
        const activeMembers = members.length ? members : [p];
        const primary = activeMembers[0];
        const snapshotOf = (item: FulfillmentPurchase) => {
            const approvedAmendments = (item.amendments || []).filter(a => a.state === 'approved').length;
            const original = item.revisionHistory?.at(-1 - approvedAmendments);
            const revision = original && original.submittedAt === item.submittedAt && original.requesterId === item.requesterId &&
                original.decision?.actorId === item.decision?.actorId && original.decision?.at === item.decision?.at &&
                original.decision?.decision === item.decision?.decision && original.decision?.note === item.decision?.note
                ? original : undefined;
            const snapshot = revision?.snapshot ?? (!item.revisionHistory?.length && !approvedAmendments
                ? { ...item, due: item.dueChanges?.[0]?.from ?? item.due } : undefined);
            return { revision, snapshot };
        };
        if (activeMembers.length > 1) {
            const entries = activeMembers.map(item => ({ item, ...snapshotOf(item) }));
            const first = entries[0];
            const total = entries.reduce((acc, entry) => acc + (entry.snapshot ? purchaseLineAmountMinor(entry.snapshot.quantity, entry.snapshot.price) : 0), 0) / 100;
            const allFiles = [...new Set(entries.flatMap(entry => entry.snapshot?.fileIds ?? []))];
            const groupCode = primary.groupCode || primary.code;
            tasks.push({
                id: `procurement:${primary.id}`, kind: 'procurement', entityId: primary.id,
                title: `${groupCode} · ${first.snapshot?.supplier ?? primary.supplier}（合并 ${entries.length} 项）`,
                requesterId: primary.requesterId, reviewerIds: primary.reviewerIds,
                status: purchaseReviewStatus(primary),
                submittedAt: primary.submittedAt!, decision: reviewDecision(primary.decision?.actor, primary.decision?.at, primary.decision?.note),
                requiredPermission: 'procurement:approve', fileIds: allFiles, target: { view: 'procurement', id: primary.id },
                details: first.snapshot ? [
                    ...(first.revision ? [{ label: '送审版本', value: `V${first.revision.revision}` }] : []),
                    { label: '合并合同号', value: `${groupCode}（共 ${entries.length} 项明细）` },
                    { label: '供应商', value: first.snapshot.supplier },
                    ...entries.map((entry, idx) => {
                        if (!entry.snapshot) return { label: `明细 ${idx + 1}`, value: `${entry.item.code} · 原审批快照不可用` };
                        const stageTerms = fabricStageTermsText(entry.snapshot);
                        const diffs = [
                            entry.snapshot.terms !== first.snapshot!.terms ? `付款条件 ${entry.snapshot.terms}` : '',
                            entry.snapshot.destination !== first.snapshot!.destination ? `交付地点 ${entry.snapshot.destination}` : '',
                            entry.snapshot.due !== first.snapshot!.due ? `交期 ${entry.snapshot.due}` : '',
                            Boolean(entry.snapshot.iqcRequired) !== Boolean(first.snapshot!.iqcRequired) ? (entry.snapshot.iqcRequired ? '需来料检验' : '免来料检验') : '',
                            stageTerms ? `工序 ${stageTerms}` : '',
                        ].filter(Boolean);
                        return {
                            label: `明细 ${idx + 1}`,
                            value: `${entry.item.code} · ${fulfillmentSourceLabel(root, { kind: 'orderLine', orderId: entry.snapshot.orderId, lineId: entry.snapshot.lineId })} · ${entry.snapshot.description} · ${entry.snapshot.quantity} ${entry.snapshot.unit} × ${entry.snapshot.price} = ${reviewMoney(purchaseLineAmount(entry.snapshot.quantity, entry.snapshot.price))} ${entry.snapshot.currency}${diffs.length ? `（${diffs.join('；')}）` : ''}`,
                        };
                    }),
                    { label: '合并总金额', value: `${reviewMoney(total)} ${first.snapshot.currency}` },
                    { label: '付款条件', value: first.snapshot.terms },
                    { label: '交付地点', value: first.snapshot.destination },
                    { label: '交期', value: first.snapshot.due },
                    ...(first.snapshot.iqcRequired ? [{ label: '来料检验', value: '入库前检验，合格后放行' }] : []),
                    ...(first.snapshot.note.trim() ? [{ label: '规格与交付要求', value: first.snapshot.note }] : []),
                ] : [{ label: '送审快照', value: '原审批快照不可用' }],
            });
            continue;
        }
        const { revision, snapshot } = snapshotOf(primary);
        const stageTerms = snapshot ? fabricStageTermsText(snapshot) : '';
        tasks.push({
            id: `procurement:${primary.id}`, kind: 'procurement', entityId: primary.id,
            title: `${primary.code} · ${snapshot?.supplier ?? primary.supplier}`, requesterId: primary.requesterId, reviewerIds: primary.reviewerIds,
            status: purchaseReviewStatus(primary),
            submittedAt: primary.submittedAt!, decision: reviewDecision(primary.decision?.actor, primary.decision?.at, primary.decision?.note),
            requiredPermission: 'procurement:approve', fileIds: snapshot?.fileIds ?? [], target: { view: 'procurement', id: primary.id },
            details: snapshot ? [
                ...(revision ? [{ label: '送审版本', value: `V${revision.revision}` }] : []),
                { label: '来源', value: fulfillmentSourceLabel(root, { kind: 'orderLine', orderId: snapshot.orderId, lineId: snapshot.lineId }) },
                { label: '采购内容', value: snapshot.description },
                { label: '供应商', value: snapshot.supplier },
                { label: '数量', value: `${snapshot.quantity} ${snapshot.unit}` },
                { label: '金额', value: `${snapshot.quantity} × ${snapshot.price} = ${reviewMoney(purchaseLineAmount(snapshot.quantity, snapshot.price))} ${snapshot.currency}` },
                ...purchaseSaleReference(root, snapshot),
                { label: '付款条件', value: snapshot.terms },
                { label: '交付地点', value: snapshot.destination },
                { label: '交期', value: snapshot.due },
                ...(stageTerms ? [{ label: '工序约定', value: stageTerms }] : []),
                ...(snapshot.iqcRequired ? [{ label: '来料检验', value: '入库前检验，合格后放行' }] : []),
                ...(snapshot.note.trim() ? [{ label: '规格与交付要求', value: snapshot.note }] : []),
            ] : [{ label: '送审快照', value: '原审批快照不可用' }],
        });
    }
    return tasks;
}
/** Called only on the aggregate's transaction clone; throws before its snapshot is committed. */
/** A disposed development version keeps its original report; further inspection belongs to the successor. */
export function fulfillmentQcSourceBlocker(root: MistState, source: FulfillmentSource): string | null {
    if (source.kind !== 'version') return null;
    const version = root.versions.find(item => item.id === source.versionId && item.devId === source.devId);
    if (version && minorVersions(root, version).length) return `本版已有小版本 ${minorVersions(root, version).map(x => x.label).join('、')} 沿用当前 QC 结论，不能改写`;
    if (version?.qcDecision?.kind === 'abandon') return '本版已放弃，不能再办理QC';
    if (version?.qcDecision) return '本版已重新打样，请在新一轮版本上办理QC';
    if (version?.archivedAt) return '本版已留档，请在新版本上办理QC';
    if (version?.confirmations?.length) return '本版已有需求方确认，请在新版本上办理QC';
    return null;
}

/** A returned development sample waits for QC in the workbench: one pending sample task per physical sample, created once. */
export function ensureDevelopmentQcTasks(root: MistState, devId: string, versionId: string, ctx: MistContext): string[] {
    const f = root.fulfillment, version = root.versions.find(v => v.id === versionId && v.devId === devId), dev = root.devs.find(d => d.id === devId);
    if (!version || !dev || !version.returnedAt || version.minor || fulfillmentQcSourceBlocker(root, { kind: 'version', devId, versionId })) return [];
    const created: string[] = [];
    for (const sample of f.samples.filter(s => s.source.kind === 'version' && s.source.devId === devId && s.source.versionId === versionId)) {
        if (f.qcTasks.some(t => t.sampleId === sample.id)) continue;
        const id = ctx.id();
        f.qcTasks.push({ id, code: code('QC', f.qcTasks, ctx), source: { kind: 'version', devId, versionId }, sampleId: sample.id, domain: developmentDomain(dev.values) === 'fabric' ? 'fabric' : 'garment', kind: 'sample', factory: version.factory || '待安排工厂', location: sample.location || '样品间', contact: '', due: platformBusinessDate(ctx.now), requestedBy: ctx.actorName, requesterId: ctx.actorId, assignee: '', state: 'pending', reportIds: [], createdAt: ctx.now });
        audit(root, ctx, 'qc', id, `${version.label} 返样待 QC 认领`, { view: 'qc-workbench', id });
        created.push(id);
    }
    return created;
}
/** The development page's direct QC entry is recorded on the same workbench task(s), so both views show one result. */
export function recordDevelopmentQcOnTasks(root: MistState, devId: string, versionId: string, qc: MistQc, ctx: MistContext): void {
    const f = root.fulfillment, open = f.qcTasks.filter(t => t.kind === 'sample' && t.source.kind === 'version' && t.source.devId === devId && t.source.versionId === versionId && ['pending', 'working', 'blocked'].includes(t.state));
    for (const t of open) {
        if (t.assigneeId && t.assigneeId !== ctx.actorId) fail(`${t.code} 已由 ${t.assignee} 认领，请在 QC 工作台由认领人提交`, 'CONFLICT');
        const id = ctx.id(), previous = t.reportIds.at(-1);
        f.qcReports.push({ id, taskId: t.id, location: t.location, result: qc.result, report: qc.report, opinion: qc.opinion, measurements: qc.measurements || [], ...(qc.fabricMeasurements?.length ? { fabricMeasurements: structuredClone(qc.fabricMeasurements) } : {}), fileIds: [], reviewer: qc.reviewer, reviewedAt: qc.reviewedAt, scopeRevision: scopeRevision(root, t), sizeChecks: [], ...(previous ? { previousReportId: previous } : {}) });
        t.reportIds.push(id);
        if (!t.assigneeId && ctx.actorId) { t.assignee = ctx.actorName; t.assigneeId = ctx.actorId; }
        t.state = qc.result === 'reject' ? 'blocked' : 'reported';
    }
}
export function applyFulfillmentSampleMove(
    root: MistState,
    p: Extract<FulfillmentCommand, { type: 'fulfillment.samples.move' }>['payload'],
    ctx: MistContext,
    options?: { externalBorrower?: boolean; loanStartedOn?: string; developmentIncomingCustody?: boolean },
): MistCommandResult {
    if (!p || typeof p !== 'object' || Array.isArray(p)) fail('请求参数格式无效');
    if (p.fee !== undefined && p.fee !== null && (typeof p.fee !== 'object' || Array.isArray(p.fee))) fail('寄样费格式无效');
    if (!root.fulfillment) fail('样品不存在', 'NOT_FOUND');
    const f = root.fulfillment;
    const s = get(f.samples, p.id, '样品');
    if (['sampleLoan', 'commercialLoan', 'commercialReturn', 'commercialHolds', 'reservationIds'].some(key => Object.prototype.hasOwnProperty.call(p, key))) fail('商业借样占用由系统按原实物建立');
    if (p.kind !== 'lend' && (p as any).commercialSources !== undefined) fail('归还或移位不得改选原商业借出来源');
    const custodyBlocker = shippingSampleMovementBlocker(root as MistState, s, p.kind); if (custodyBlocker) fail(custodyBlocker, 'PRECONDITION');
    if (p.kind === 'scrap' && f.qcTasks.some(t => t.sampleId === s.id && ['pending', 'working'].includes(t.state)))
        fail('该样品尚有未完成的 QC 任务，请先取消 QC 任务后再报废', 'PRECONDITION');
    // Only the dedicated case command can establish exact factory custody and parcel cost.
    if (s.source.kind === 'developmentIncoming' && !['move', 'scrap'].includes(p.kind) && !options?.developmentIncomingCustody) fail('开发来样请从开发案办理寄厂与原样退回', 'PRECONDITION');
    let quantity = p.kind === 'move' ? 0 : qty(p.quantity);
    if (s.sizeQuantities && p.kind !== 'move' && quantity !== s.quantity) fail('按尺码登记的成组样品须整组流转');
    if (!sampleUnitAllowsDecimal(s.unit) && !Number.isInteger(quantity)) fail(`按${s.unit}计的样品须按整数流转`);
    let loan: SampleMovement | undefined;
    if (!['lend', 'return', 'send', 'move', 'scrap', 'returnFactory'].includes(p.kind))
        fail('样品流转类型无效');
    if (p.kind === 'return') {
        loan = get(f.sampleMovements, p.loanId as string, '原借出');
        if (loan.sampleId !== s.id || loan.kind !== 'lend')
            fail('归还须引用本件原借出');
        const returned = sum(f.sampleMovements.filter(m => m.kind === 'return' && m.loanId === loan!.id).map(m => m.quantity));
        if (quantity > sum([loan.quantity, -returned]))
            fail('归还量超过未还量');
    }
    else if (quantity > s.available) fail('可用样品不足');
    if (options?.externalBorrower && p.borrowerId) fail('外部收件不绑定公司借用账号');
    const borrower = p.kind === 'lend' && p.borrowerId ? resolveMember(ctx, p.borrowerId, '借用人') : undefined;
    const person = borrower?.name || text(p.person, p.kind === 'returnFactory' ? '退回工厂' : '借用人/收件人', p.kind === 'lend' || p.kind === 'send' || p.kind === 'returnFactory'), location = text(p.location, '位置', false), note = text(p.note, p.kind === 'scrap' || p.kind === 'returnFactory' ? '原因' : '备注', p.kind === 'scrap' || p.kind === 'returnFactory'), expectedReturn = p.expectedReturn ? day(p.expectedReturn, '预计归还日') : undefined;
    if (expectedReturn && expectedReturn < (options?.loanStartedOn || platformBusinessDate(ctx.now)))
        fail('预计归还日不能早于借出日');
    const sendPurpose = p.kind === 'send' ? sampleSendPurpose(p.sendPurpose, s) : undefined;
    if (sendPurpose) { const blocker = sampleSendBlocker(root, s, sendPurpose, note, p.sendPurpose !== undefined); if (blocker) fail(blocker, 'PRECONDITION'); }
    if (!['return', 'scrap', 'returnFactory'].includes(p.kind) && f.sampleMovements.length >= 50000) fail('样品流转记录已达上限（最多 50000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
    const shipping = p.kind === 'send' ? (() => {
        const trackingNo = p.trackingNo !== undefined && p.trackingNo !== null ? text(p.trackingNo, '运单号', false) : '';
        const carrier = p.carrier !== undefined && p.carrier !== null ? text(p.carrier, '快递公司', false) : '';
        const destination = p.destination !== undefined && p.destination !== null ? text(p.destination, '寄送去向', false) : '';
        return { ...(trackingNo ? { trackingNo } : {}), ...(carrier ? { carrier } : {}), ...(destination ? { destination } : {}) };
    })() : {};
    let fee: SampleMovement['fee'];
    if (p.kind === 'send' && p.fee && p.fee.amount !== undefined && p.fee.amount !== null && p.fee.amount !== 0) {
        const amount = positiveMoney(p.fee.amount, '寄样费'), currency = text(p.fee.currency, '寄样费币种').toUpperCase();
        if (!/^[A-Z]{3}$/.test(currency)) fail('寄样费币种须为三位英文字母');
        fee = { amount, currency };
    }
    if (fee && s.source.kind === 'orderLine') {
        const existingExpenses = (root as MistState & { orderCosts?: { expenses?: unknown[] } }).orderCosts?.expenses || [];
        if (existingExpenses.length >= 20000) fail('订单费用台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
    }
    const id = ctx.id();
    const prevSamples = structuredClone(f.samples);
    const prevSampleMovements = structuredClone(f.sampleMovements);
    const prevStock = structuredClone(f.stock);
    const prevStockMovements = structuredClone(f.stockMovements);
    const prevOrderCosts = (root as MistState & { orderCosts?: unknown }).orderCosts !== undefined
        ? structuredClone((root as MistState & { orderCosts?: unknown }).orderCosts)
        : undefined;
    let commercialLoan: ReturnType<typeof openCommercialSampleLoan> | undefined;
    let sourceLocation: string | undefined;
    try {
        commercialLoan = p.kind === 'lend' ? openCommercialSampleLoan(root as MistState, s, id, quantity, p.commercialSources, sourcePosition(s, p.sourceLocation).location, ctx) : undefined;
        if (p.kind === 'return' && loan) returnCommercialSampleLoan(root as MistState, s, loan, quantity, location, id, ctx);
        if (p.kind === 'return') addAtPosition(s, quantity, location);
        else {
            const position = sourcePosition(s, p.sourceLocation);
            if (p.kind === 'move') quantity = position.available;
            sourceLocation = removeAtPosition(s, quantity, position.location);
            if (p.kind === 'move') addAtPosition(s, quantity, location);
        }
        const borrowers = options?.externalBorrower ? [] : borrower ? [borrower] : (ctx.members || (ctx.actorId ? [{ id: ctx.actorId, name: ctx.actorName, active: true }] : [])).filter(member => member.active && member.name === person);
        f.sampleMovements.push({ id, sampleId: s.id, kind: p.kind, quantity, person, location, note, at: ctx.now, actor: ctx.actorName, ...shipping, ...(p.kind === 'lend' ? { borrowerId: borrowers.length === 1 ? borrowers[0].id : '' } : {}), ...(fee ? { fee } : {}), ...(sourceLocation === undefined ? {} : { sourceLocation }), ...(loan ? { loanId: loan.id } : {}), ...(expectedReturn ? { expectedReturn } : {}), ...(sendPurpose ? { sendPurpose } : {}), ...(commercialLoan ? { commercialLoan } : {}) });
        // ord17：订单样品的寄样费记入该订单费用台账，客户样品等无订单来源的只记在流水上。
        if (fee && s.source.kind === 'orderLine') {
            const order = get(root.orders, s.source.orderId, '订单'), costs = ((root as MistState & { orderCosts?: { expenses: unknown[] } }).orderCosts ||= { expenses: [] }) as { expenses: Array<Record<string, unknown>> };
            const expenseId = ctx.id();
            const expenseYear = platformBusinessDate(ctx.now).slice(0, 4);
            const expenseCode = nextSerialCode(`EX-${expenseYear}-`, costs.expenses.map(e => typeof e.code === 'string' ? e.code : undefined), 4);
            costs.expenses.push({ id: expenseId, code: expenseCode, category: 'courier', vendor: shipping.carrier || '', ref: shipping.trackingNo || '', date: platformBusinessDate(ctx.now), currency: fee.currency, amount: fee.amount, note: `寄样 ${s.code}`, scope: 'orders', basis: 'manual', shares: [{ orderId: order.id, orderCode: order.code, basisValue: fee.amount, amount: fee.amount }], createdAt: ctx.now, createdBy: ctx.actorName, createdById: ctx.actorId || '' });
            f.sampleMovements.at(-1)!.fee = { ...fee, expenseId };
        }
    } catch (err) {
        f.samples = prevSamples;
        f.sampleMovements = prevSampleMovements;
        f.stock = prevStock;
        f.stockMovements = prevStockMovements;
        if (prevOrderCosts !== undefined) (root as MistState & { orderCosts?: unknown }).orderCosts = prevOrderCosts;
        else delete (root as MistState & { orderCosts?: unknown }).orderCosts;
        throw err;
    }
    audit(root, ctx, 'sample', s.id, `样品${({ lend: '借出', return: '归还', send: '寄出', move: '移位', scrap: '报废', returnFactory: '退还工厂' } as Record<string, string>)[p.kind]}${sendPurpose ? ' · ' + SAMPLE_SEND_PURPOSES[sendPurpose] : ''}`);
    return { id };
}

export function applyFulfillmentCommand(root: MistState, command: FulfillmentCommand, ctx: MistContext, options?:{externalBorrower?:boolean;loanStartedOn?:string;developmentIncomingCustody?:boolean}): MistCommandResult {
    if (!command || typeof command.type !== 'string' || !isRecord(command.payload)) fail('操作格式无效');
    fulfillmentCommandPermission(command);
    const createdFulfillment = !root.fulfillment;
    const hadShippingTerms = !createdFulfillment && root.fulfillment.shippingTerms !== undefined;
    const hadShippingPlans = !createdFulfillment && root.fulfillment.shippingPlans !== undefined;
    const hadProductionFacts = !createdFulfillment && root.fulfillment.productionFacts !== undefined;
    const f = root.fulfillment || (root.fulfillment = createFulfillmentState(ctx, root));
    f.shippingTerms ||= [];
    f.shippingPlans ||= [];
    f.productionFacts ||= [];
    try {
        return applyFulfillmentCommandInner(root, f, command, ctx, options);
    } catch (err) {
        if (createdFulfillment) {
            delete (root as Partial<MistState>).fulfillment;
        } else {
            if (!hadShippingTerms && f.shippingTerms?.length === 0) delete (f as Partial<FulfillmentState>).shippingTerms;
            if (!hadShippingPlans && f.shippingPlans?.length === 0) delete (f as Partial<FulfillmentState>).shippingPlans;
            if (!hadProductionFacts && f.productionFacts?.length === 0) delete (f as Partial<FulfillmentState>).productionFacts;
        }
        throw err;
    }
}

function applyFulfillmentCommandInner(root: MistState, f: FulfillmentState, command: FulfillmentCommand, ctx: MistContext, options?:{externalBorrower?:boolean;loanStartedOn?:string;developmentIncomingCustody?:boolean}): MistCommandResult {
    if ((SHIPPING_PLAN_COMMANDS as readonly string[]).includes(command.type)) return applyShippingPlanCommand(root, command as ShippingPlanCommand, ctx);
    if (command.type === 'fulfillment.production.intake' || command.type === 'fulfillment.production.observe' || command.type === 'fulfillment.production.intake.decide') return applyProductionIntake(root, command, ctx);
    if (command.type === 'fulfillment.qc.dispose' || command.type === 'fulfillment.qc.concession.decide') {
        const result = applyQcDispositionCommand(root, command, ctx);
        // 让步接收获批同样解除终期 QC 门禁，加工回交成品随之放行。
        const task = root.fulfillment.qcTasks.find(row => row.id === result.id);
        if (task?.source.kind === 'orderLine' && task.source.productionId) releaseProcessingReturnStock(root, task.source.productionId, ctx);
        return result;
    }
    if(command.type.startsWith('fulfillment.claimInventory.'))return applyClaimInventoryCommand(root,command as ClaimInventoryCommand,ctx);
    if ((STOCK_OPERATION_COMMANDS as readonly string[]).includes(command.type)) return applyStockOperation(root, command as StockOperationCommand, ctx);
    if (command.type === 'fulfillment.documents.generate' || command.type === 'fulfillment.documents.bl') return applyDocumentGeneration(root, command as DocumentGenerationCommand, ctx);
    if((CUSTOMS_DECLARATION_COMMANDS as readonly string[]).includes(command.type))return applyCustomsDeclarationCommand(root,command as CustomsDeclarationCommand,ctx);
    const p: any = command.payload;
    if (['fulfillment.procurement.submit','fulfillment.procurement.send','fulfillment.procurement.confirm','fulfillment.procurement.receive'].includes(command.type) || command.type === 'fulfillment.procurement.decide' && p.decision === 'approved') {
        const primary = get(f.purchases, p.id, '采购');
        const targets = command.type === 'fulfillment.procurement.receive' ? [primary] : purchaseGroupMembers(f.purchases, primary);
        for (const purchase of targets) {
            const order = get(root.orders, purchase.orderId, '订单'), line = get(root.orderLines, purchase.lineId, '订单条目');
            assertGarmentProcurement(order, line, purchase.kind, purchase.materialKind, root, purchase.id);
            const finishedProblem = garmentFinishedPurchaseProblem(order,line,purchase.kind,purchase.unit,purchase.quantity);
            if (finishedProblem) fail(finishedProblem);
            if (order.governance?.contract.internalSupply && ['fulfillment.procurement.submit','fulfillment.procurement.send','fulfillment.procurement.confirm'].includes(command.type)) normalizeInternalSupply(order.governance.contract, order, ctx);
        }
    }
    switch (command.type) {
        // Distinct commands fail closed against an older server instead of silently discarding the new linkage fields.
        case 'fulfillment.materials.issue': {
            const stock = get(f.stock, p.id, '库存批次');
            if (!stock.purchaseId || !materialDeliveryRequired(root, stock.purchaseId)) fail('请选择待交接的公司物料');
            return applyFulfillmentCommand(root, { type: 'fulfillment.inventory.move', payload: { ...p, kind: 'issue' } }, ctx);
        }
        case 'fulfillment.materials.deliver': {
            if (!materialDeliveryRequired(root, p.id)) fail('请选择待交接的公司物料');
            return applyFulfillmentCommand(root, { type: 'fulfillment.procurement.receive', payload: { ...p, destination: 'supplier' } }, ctx);
        }
        case 'fulfillment.materials.confirm': return confirmMaterialDelivery(root, p, ctx);
        case 'fulfillment.samples.create': {
            if (Object.prototype.hasOwnProperty.call(p, 'registeredById')) fail('样品登记人由系统记录');
            if(p.role==='shipping'&&f.shipments.some(s=>s.id===p.shipmentId&&shipmentHasDeparted(s)))fail('本批已出运，不能追加船样重建可用余额','PRECONDITION');
            const s = source(root, p.source);
            if (s.kind === 'version') {
                const d = get(root.devs, s.devId, '开发案'), v = get(root.versions, s.versionId, '版本');
                if (developmentDomain(d.values)!=='fabric')
                    fail('成衣开发实物请从准确版本返样同步');
                const workBlocked = developmentFactoryWorkBlocker(root, d, v);
                if (workBlocked) fail(workBlocked, 'PRECONDITION');
                if (v.minor) fail(`小版本 ${v.label} 沿用大版本实物，不登记新实物`, 'PRECONDITION');
                if (v.archivedAt) fail('本版已留档，不能追加实物', 'PRECONDITION');
                if (v.qcDecision) fail(v.qcDecision.kind === 'abandon' ? '本版已放弃，不能追加实物' : '本版已重新打样，请在新一轮版本追加实物', 'PRECONDITION');
                if (!v.returnedAt)
                    fail('请先登记来源版本返样');
                if (!validFabricSample(p.quantity, p.form || '', p.unit || ''))
                    fail('面料实物须明确形态、数量和单位：米样按米或码，剪片类按整数份');
            }
            const id = addSample(root, p, ctx);
            audit(root, ctx, 'sample', id, '登记实体样品');
            return { id };
        }
        case 'fulfillment.samples.sync': {
            let applied = 0;
            for (const v of root.versions) {
                if (ctx.allowedSyncDevIds && !ctx.allowedSyncDevIds.has(v.devId))
                    continue;
                if (!v.returnedAt || !v.sample || v.minor)
                    continue; // 小版本沿用大版本实物，不另入库。
                const d = get(root.devs, v.devId, '开发案'), fabric = developmentDomain(d.values)==='fabric';
                const existing = f.samples.filter(s => s.source.kind === 'version' && s.source.versionId === v.id);
                if (existing.length) {
                    if (!fabric && (sum(existing.map(s => s.quantity)) !== v.sampleQuantity || existing.some(s => s.sourceSampleCode && s.sourceSampleCode !== v.sample)))
                        fail('已同步入库的版本实物不能覆盖，请建立准确新版本');
                    continue;
                }
                if (fabric && (!v.sampleForm || !v.sampleUnit)) continue; // Legacy manual shapes are never guessed.
                if (!fabric && (!Number.isInteger(v.sampleQuantity) || v.sampleQuantity <= 0 || v.sampleQuantity > 100))
                    fail('成衣来源件数无效（单版上限 100 件）');
                for (let i = 0; i < (fabric ? 1 : v.sampleQuantity); i++) {
                    addSample(root, { name: d.name, category: fabric ? '面料' : '成衣', form: fabric ? v.sampleForm! : '开发样', unit: fabric ? v.sampleUnit! : '件', quantity: fabric ? v.sampleQuantity : 1, location: fabric ? v.sampleLocation||'' : '', size: v.size, color: fabric ? v.sampleColor||d.values.color : d.values.color, source: { kind: 'version', devId: d.id, versionId: v.id }, fileIds: v.fileIds, note: `来源实物 ${v.sample}` }, ctx);
                    applied++;
                }
            }
            return { applied };
        }
        case 'fulfillment.samples.shippingBasis': {
            const result=confirmShippingSampleBasis(root as MistState,{...p,fileIds:files(root,p.fileIds)},ctx);
            audit(root,ctx,'sample',p.id,p.kind==='included'?'确认大货内随本批出运口径':'确认独立实物口径');
            return result;
        }
        case 'fulfillment.samples.edit': {
            if (Object.prototype.hasOwnProperty.call(p, 'registeredById')) fail('样品登记人由系统记录');
            const s = get(f.samples, p.id, '样品');
            if(s.sizeQuantities&&p.size!==undefined&&p.size!==s.size)fail('船样实际尺码件数已登记，实物变更请重新登记本批船样');
            const nextManualLinks = p.manualLinks !== undefined ? normalizeManualSampleLinks(root, ctx, s, p.manualLinks) : undefined;
            const changedPhysical = ['form', 'size', 'color'].some(key => p[key] !== undefined && p[key] !== (s as any)[key]);
            if(changedPhysical&&commercialSampleHasLoan(root as MistState,s.id))fail('商业借样未归还，实物组合不能改写');
            if(changedPhysical&&s.shippingQuantityBasis?.consumption)fail('已随本批出运的实物规格已锁定');
            if (text(p.location, '位置', false) !== s.location) fail('请通过移位操作登记位置变化');
            const nextName = p.name !== undefined ? text(p.name, '样品名称') : undefined;
            const nextForm = p.form !== undefined ? text(p.form, '样品形态') : undefined;
            const nextSize = p.size !== undefined ? text(p.size, '尺码', false) : undefined;
            const nextColor = p.color !== undefined ? text(p.color, '颜色', false) : undefined;
            const nextNote = text(p.note, '备注', false);
            const nextFileIds = files(root, p.fileIds);
            if (p.manualLinks !== undefined) {
                if (nextManualLinks) s.manualLinks = nextManualLinks; else delete s.manualLinks;
            }
            if (nextName !== undefined) s.name = nextName;
            if (nextForm !== undefined) s.form = nextForm;
            if (nextSize !== undefined) s.size = nextSize;
            if (nextColor !== undefined) s.color = nextColor;
            s.note = nextNote;
            s.fileIds = nextFileIds;
            if (changedPhysical) {
                s.qualityRevision = (s.qualityRevision || 1) + 1;
                for (const task of f.qcTasks.filter(task => task.sampleId === s.id)) { archiveQcBusiness(root,task,ctx,'sample_changed'); task.state = task.assigneeId ? 'working' : 'pending'; delete task.businessConfirmation; delete task.businessContinued; }
            }
            audit(root, ctx, 'sample', s.id, '更新样品资料');
            return { id: s.id };
        }
        case 'fulfillment.samples.delete': {
            if (!ctx.can?.('products:write') || !ctx.can?.(SAMPLE_ROOM_WRITE_SCOPE))
                throw new MistCommandError('FORBIDDEN', '样品间实物变动需要产品开发编辑与样品间办理权限', 403);
            const s = get(f.samples, p.id, '样品');
            const blocker = sampleDeleteBlocker(root, s);
            if (blocker) fail(blocker, 'PRECONDITION');
            const sampleIndex = f.samples.findIndex(item => item.id === s.id);
            if (sampleIndex >= 0) f.samples.splice(sampleIndex, 1);
            for (let i = f.sampleMovements.length - 1; i >= 0; i--) {
                if (f.sampleMovements[i].sampleId === s.id) f.sampleMovements.splice(i, 1);
            }
            const reason = text(p.reason || '', '删除原因', false);
            audit(root, ctx, 'sample', s.id, reason ? `删除样品 ${s.code} ${s.name}（${reason}）` : `删除样品 ${s.code} ${s.name}`);
            return { id: s.id, deleted: true };
        }
        case 'fulfillment.samples.move': {
            if (!ctx.can?.('products:write') || !ctx.can?.(SAMPLE_ROOM_WRITE_SCOPE))
                throw new MistCommandError('FORBIDDEN', '样品间实物变动需要产品开发编辑与样品间办理权限', 403);
            return applyFulfillmentSampleMove(root, p, ctx, options);
        }
        case 'fulfillment.qc.request': {
            let sample = p.sampleId ? get(f.samples, p.sampleId, '准确实物样品') : undefined;
            const s = source(root, sample ? sample.source : p.source, false) as FulfillmentQcTask['source'];
            const sourceBlocker = fulfillmentQcSourceBlocker(root, s); if (sourceBlocker) fail(sourceBlocker);
            if(!sample&&s.kind==='version'){const physical=f.samples.filter(item=>item.source.kind==='version'&&item.source.devId===s.devId&&item.source.versionId===s.versionId);if(physical.length!==1)fail('请选择本次待检的准确实物');sample=physical[0];}
            if (sample && sourceKey(s) !== sourceKey(p.source)) fail('QC任务来源与实物样品不一致');
            if (sourceDomain(root, s) !== p.domain)
                fail('QC业务域与来源不一致');
            if (!['sample', 'production'].includes(p.kind))
                fail('QC类别无效');
            if (s.kind === 'version' && (p.kind !== 'sample' || !get(root.versions, s.versionId, '版本').returnedAt))
                fail('请先登记准确版本的实物返样');
            if (s.kind === 'orderLine' && p.kind === 'production' && !s.productionId)
                fail('生产检验必须选择准确生产分支');
            if (s.kind === 'orderLine' && p.kind === 'sample' && (!sample || !sample.role)) fail('订单样品QC必须选择准确实物及样品角色');
            if (p.kind === 'production' && sample) fail('生产QC不能以样品替代');
            if (f.qcTasks.some(t => p.kind === 'sample' && sample ? t.sampleId === sample.id : sourceKey(t.source) === sourceKey(s) && t.kind === p.kind))
                fail('该准确来源已有QC任务，请在原任务追加复验');
            if (f.qcTasks.length >= 20000) fail('QC 任务台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
            const id = ctx.id();
            f.qcTasks.push({ id, code: code('QC', f.qcTasks, ctx), source: s, ...(sample ? { sampleId: sample.id } : {}), domain: p.domain, kind: p.kind, factory: text(p.factory, '工厂'), location: text(p.location, '检查地点'), contact: text(p.contact, '联系人', false), due: day(p.due, '预期检查日'), requestedBy: ctx.actorName, requesterId: ctx.actorId, assignee: '', state: 'pending', reportIds: [], createdAt: ctx.now });
            audit(root, ctx, 'qc', id, '已发起准确来源QC', { view: 'qc-workbench', id });
            return { id };
        }
        case 'fulfillment.qc.cancel': {
            const t = get(f.qcTasks, p.id, 'QC任务');
            if (p.sourceKind !== undefined && p.sourceKind !== null && p.sourceKind !== '' && p.sourceKind !== t.source.kind) {
                fail('QC 来源类型不一致');
            }
            const requiredScope = t.source.kind === 'version' ? 'products:write' : 'orders:write';
            if (!ctx.can?.(requiredScope)) {
                throw new MistCommandError('FORBIDDEN', t.source.kind === 'version' ? '取消研发版本 QC 任务需要产品权限' : '取消订单 QC 任务需要订单办理权限', 403);
            }
            const blocker = qcCancelBlocker(root, t);
            if (blocker) fail(blocker, 'PRECONDITION');
            const idx = f.qcTasks.findIndex(item => item.id === t.id);
            if (idx >= 0) f.qcTasks.splice(idx, 1);
            const reason = text(p.reason || '', '取消原因', false);
            audit(root, ctx, 'qc', t.id, reason ? `取消 QC 任务 ${t.code}（${reason}）` : `取消 QC 任务 ${t.code}`);
            return { id: t.id, cancelled: true };
        }
        case 'fulfillment.qc.patrol': {
            // A QC-initiated in-line or final inspection on a released branch; it reports like a production check but never replaces one.
            const branch = liveBranch(root, p.productionId), order = get(root.orders, branch.orderId, '订单');
            assertMistOrderOpen(root, order.id);
            if (typeof ctx.can === 'function' && !ctx.can(`qc:${order.type}_chain:write`)) {
                throw new MistCommandError('FORBIDDEN', `发起${order.type === 'fabric' ? '面料' : '成衣'}巡检需要对应板块 QC 办理权限`, 403);
            }
            if (!fulfillmentProductionFact(root, branch.id)?.release) fail('生产分支尚未放行，不能安排巡检', 'PRECONDITION');
            if (!ctx.actorId) fail('需要真实账号');
            if (f.qcTasks.length >= 20000) fail('QC 任务台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
            const location = text(p.location, '检查地点'), contact = text(p.contact, '联系人', false), due = day(p.due, '预计检查日'), purpose = text(p.purpose, '巡检目的', true, 500);
            const id = ctx.id();
            f.qcTasks.push({ id, code: code('QC', f.qcTasks, ctx), source: { kind: 'orderLine', orderId: branch.orderId, lineId: branch.lineId, productionId: branch.id }, domain: order.type, kind: 'patrol', factory: branch.factory, location, contact, due, requestedBy: ctx.actorName, requesterId: ctx.actorId, assignee: ctx.actorName, assigneeId: ctx.actorId, state: 'working', reportIds: [], createdAt: ctx.now });
            audit(root, ctx, 'qc', id, `QC 自建巡检：${purpose}`, { view: 'qc-workbench', id });
            return { id };
        }
        case 'fulfillment.qc.incoming.close': {
            const t = get(f.qcTasks, p.id, 'QC任务');
            if (t.kind !== 'incoming' || !t.incoming || t.incoming.releasedAt) fail('没有待放行的来料检验');
            const report = f.qcReports.find(r => r.id === t.reportIds.at(-1));
            if (t.state === 'awaiting_business') return fail('来料有保留通过，须先由业务确认接受后再放行', 'PRECONDITION');
            if (!report || !['reported', 'blocked'].includes(t.state)) return fail('请先完成来料检验报告', 'PRECONDITION');
            if (report.result === 'conditional' && t.businessContinued?.reportId !== report.id) return fail('来料有保留通过，须先由业务确认接受后再放行', 'PRECONDITION');
            const stock = get(f.stock, t.incoming!.stockId, '来料库存'), receipt = get(f.receipts, t.incoming!.receiptId, '收货记录');
            if ((stock.locked || 0) < t.incoming!.quantity) fail('待检库存不一致', 'CONFLICT');
            const evidence = text(p.evidence, '放行 / 拒收依据'), quantity = t.incoming!.quantity;
            if (report.result === 'reject') {
                // A failed lot leaves usable stock and becomes rejected receipt quantity, to be returned or replaced on the purchase.
                if (receipt.reversed) fail('该收货记录已冲回', 'PRECONDITION');
                const purchase = get(f.purchases, receipt.purchaseId, '采购');
                if (purchase.state !== 'approved') fail('仅已批准采购可拒收来料', 'PRECONDITION');
                if (receipt.quantity < quantity || purchase.received < quantity) fail('收货数量已变化，无法按来料检验数量拒收', 'CONFLICT');
                if (root.payables?.settlements?.some(row => row.purchaseId === purchase.id && ['pending', 'confirmed'].includes(row.state) && (row.final || row.receiptIds.includes(receipt.id)))) {
                    fail('请先撤回或冲回对应结算', 'PRECONDITION');
                }
                if (root.payables?.bills.some(row => row.state === 'open' && row.lines.some(line => line.purchaseId === purchase.id))) {
                    fail('请先核对并冲回对应供应商票据', 'PRECONDITION');
                }
                stock.locked = sum([stock.locked || 0, -quantity]);
                receipt.quantity = sum([receipt.quantity, -quantity]); receipt.rejected = sum([receipt.rejected, quantity]); purchase.received = sum([purchase.received, -quantity]);
                if (stock.onHand !== undefined) stock.onHand = sum([stock.onHand, -quantity]);
                f.stockMovements.push({ id: ctx.id(), stockId: stock.id, kind: 'reject', quantity, location: stock.location, person: purchase.supplier, note: evidence, at: ctx.now, actor: ctx.actorName });
                t.incoming!.rejectedQuantity = quantity;
                t.state = 'reported';
            } else {
                stock.locked = sum([stock.locked || 0, -quantity]);
                addAtPosition(stock, quantity, stock.location);
                f.stockMovements.push({ id: ctx.id(), stockId: stock.id, kind: 'unlock', quantity, location: stock.location, person: ctx.actorName, note: evidence, at: ctx.now, actor: ctx.actorName });
            }
            t.incoming!.releasedAt = ctx.now;
            audit(root,ctx,'qc',t.id,report.result === 'reject' ? `来料拒收 ${quantity} ${t.incoming!.unit}：${evidence}` : `来料放行 ${quantity} ${t.incoming!.unit}：${evidence}`,{ view: 'procurement', id: receipt.purchaseId },notificationOwners(root,'qc',t.id),qcNotificationDetail(root,ctx,t));
            return { id: t.id };
        }
        case 'fulfillment.qc.claim': {
            const t = get(f.qcTasks, p.id, 'QC任务');
            if (t.domain !== p.domain)
                fail('QC业务域不一致');
            const sourceBlocker = fulfillmentQcSourceBlocker(root, t.source); if (sourceBlocker) fail(sourceBlocker);
            if (!ctx.actorId)
                fail('QC认领需要真实账号');
            if (t.assigneeId && t.assigneeId !== ctx.actorId)
                fail('任务已被其他QC认领', 'CONFLICT');
            t.assignee = ctx.actorName;
            t.assigneeId = ctx.actorId;
            if (t.state === 'pending')
                t.state = 'working';
            audit(root, ctx, 'qc', t.id, 'QC认领任务');
            return { id: t.id };
        }
        case 'fulfillment.qc.transfer':
        case 'fulfillment.qc.reschedule': {
            const t = get(f.qcTasks, p.id, 'QC任务');
            if (t.domain !== p.domain)
                fail('QC业务域不一致');
            const sourceBlocker = fulfillmentQcSourceBlocker(root, t.source); if (sourceBlocker) fail(sourceBlocker);
            if (!ctx.actorId)
                fail('需要真实账号');
            if (t.state === 'reported')
                fail('任务已出结论，不能再转交或改期；需复验请追加报告');
            if (t.assigneeId && t.assigneeId !== ctx.actorId)
                fail(`只有当前QC（${t.assignee}）可以${command.type === 'fulfillment.qc.transfer' ? '转交' : '改期'}`, 'CONFLICT');
            const reason = text(p.reason, command.type === 'fulfillment.qc.transfer' ? '转交原因' : '改期原因', true, 500);
            if (command.type === 'fulfillment.qc.transfer') {
                const to = resolveMember(ctx, p.assigneeId, '接收QC');
                if (to.id === t.assigneeId)
                    fail('接收人与当前QC相同');
                const receivers=ctx.authority?.qcAssigneeIds?.[t.domain];
                if(!receivers)fail('无法核对接收QC权限，请刷新后重试','PRECONDITION');
                if(!receivers?.includes(to.id))throw new MistCommandError('FORBIDDEN',`接收人不具备${t.domain==='garment'?'成衣':'面料'}QC权限`,403);
                const from = t.assignee || '待认领';
                t.assignee = to.name;
                t.assigneeId = to.id;
                if (t.state === 'pending')
                    t.state = 'working';
                audit(root,ctx,'qc',t.id,`QC转交：${from}→${to.name}（${reason}）`,{ view: 'qc-workbench', id: t.id },[to.id],qcNotificationDetail(root,ctx,t));
            } else {
                const due = day(p.due, '新检查日');
                if (due < platformBusinessDate(ctx.now))
                    fail('新检查日不能早于今天');
                if (due === t.due)
                    fail('新检查日与原日期相同');
                const from = t.due || '未排期';
                t.due = due;
                audit(root,ctx,'qc',t.id,`QC改期：${from}→${due}（${reason}）`,{ view: 'qc-workbench', id: t.id },notificationOwners(root,'qc',t.id),qcNotificationDetail(root,ctx,t));
            }
            return { id: t.id };
        }
        case 'fulfillment.qc.report': {
            const t = get(f.qcTasks, p.id, 'QC任务');
            // A closed IQC has already changed usable/rejected stock; another report cannot undo that physical disposition.
            if (t.kind === 'incoming' && t.incoming?.releasedAt) fail('来料已处置，请按新的收货或库存复检流程办理', 'PRECONDITION');
            if (t.domain !== p.domain)
                fail('QC业务域不一致');
            if (t.source.kind === 'orderLine') {
                assertMistOrderOpen(root, t.source.orderId);
                if (t.source.productionId) liveBranch(root, t.source.productionId);
            }
            const sourceBlocker = fulfillmentQcSourceBlocker(root, t.source); if (sourceBlocker) fail(sourceBlocker);
            if (!ctx.actorId || t.assigneeId !== ctx.actorId)
                fail('请先由当前QC认领任务');
            if (t.kind === 'sample' && t.sampleId) {
                const sample = f.samples.find(item => item.id === t.sampleId);
                if (sample?.role === 'shipping' && (sample.shippingQuantityBasis?.consumption || (sample.shipmentId && shipmentHasDeparted(f.shipments.find(row => row.id === sample.shipmentId)))))
                    fail('该船样对应出运已离港，不能改写船样检验报告', 'PRECONDITION');
            }
            if (t.kind === 'quarantine') {
                const held = t.quarantine && get(f.stockMovements, t.quarantine.returnId, '隔离退回记录');
                if (!held || held.stockId !== t.quarantine!.stockId || held.quarantinedQuantity !== t.quarantine!.quantity || held.quarantineDisposition) fail('隔离退回记录已处置或不一致');
            }
            if ((t.kind === 'production' || t.kind === 'patrol') && t.source.kind === 'orderLine') {
                const branch = liveBranch(root, t.source.productionId!);
                // An inspection documents physical facts; intake never authorizes supply or shipment, and rejected intake never bypasses release.
                if (activeProductionIntake(root, branch.id)) assertMistOrderApproved(root, branch.orderId);
                else requireProductionRelease(root, branch, ctx, true);
            }
            if (!['pass', 'conditional', 'reject'].includes(p.result))
                fail('请选择专业结论');
            const reviewedAt = instant(p.reviewedAt, ctx, '实际检查时间'), opinion = text(p.opinion, '专业意见'), report = text(p.report, '报告编号');
            if (!Array.isArray(p.measurements) || p.measurements.length > 200)
                fail('测量点最多200项');
            if (f.qcReports.length >= 20000) fail('QC 报告台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
            const measurements = p.measurements.map((m: any) => {
                if (!m || typeof m !== 'object' || Array.isArray(m)) fail('测量点格式无效');
                return { point: text(m.point, '测量点'), standard: qty(m.standard, '标准值', true), actual: qty(m.actual, '实测值', true), tolerance: qty(m.tolerance, '容差', true) };
            });
            const fabricDevelopment = t.source.kind === 'version' && t.domain === 'fabric';
            const fabricMeasurements = normalizeFabricQcMeasurements(p.fabricMeasurements);
            if (fabricDevelopment && measurements.length) fail('面料开发不套成衣尺寸公差，请填写面料实测');
            if (t.domain !== 'fabric' && fabricMeasurements.length) fail('本类QC不接收面料实测');
            const fileIds = files(root, p.fileIds);
            const versionTarget = t.source.kind === 'version' ? (() => {
                const v = get(root.versions, t.source.versionId, '版本');
                if (minorVersions(root, v).length)
                    fail(`本版已有小版本 ${minorVersions(root, v).map(x => x.label).join('、')} 沿用当前 QC 结论，不能改写`, 'PRECONDITION');
                if (v.archivedAt || v.confirmations.length)
                    fail('已有需求方决定或留档的版本不可改写QC，请创建新版本');
                const activeVersionSampleTasks = f.qcTasks.filter(task => task.kind === 'sample' && task.source.kind === 'version' && task.source.versionId === v.id);
                if (v.qc?.result === 'reject' && (t.reportIds.length > 0 || activeVersionSampleTasks.length <= 1))
                    fail('本版 QC 不通过；成衣请先选择整改复检后再提交复检，面料请重新打样或放弃本版', 'PRECONDITION');
                const d = get(root.devs, t.source.devId, '开发案');
                return { v, d };
            })() : null;
            let sizeChecks: NonNullable<FulfillmentQcReport['sizeChecks']> = [];
            const shippingSet=t.sampleId?f.samples.find(sample=>sample.id===t.sampleId)?.sizeQuantities:undefined;
            if ((t.kind === 'production'||shippingSet) && t.source.kind === 'orderLine') {
                const fact = fulfillmentProductionFact(root, t.source.productionId!), sizes = shippingSet||(fact?.completion?.sizeQuantities.length ? fact.completion.sizeQuantities : fact?.sizes || []);
                if (t.domain === 'garment' && !sizes.length) fail('生产QC须先有准确生产尺码');
                if (t.domain === 'garment' && (!Array.isArray(p.sizeChecks) || !p.sizeChecks.length)) fail('请记录本次实际检查尺码');
                if (p.sizeChecks !== undefined && !Array.isArray(p.sizeChecks)) fail('尺码检查明细格式无效');
                if (Array.isArray(p.sizeChecks) && p.sizeChecks.length > 200) fail('尺码检查明细最多 200 项');
                sizeChecks = (p.sizeChecks || []).map((check: any) => {
                    if (!check || typeof check !== 'object' || Array.isArray(check)) fail('尺码检查明细格式无效');
                    if (!sizes.some(size => size.size === check.size)) fail('检查尺码不属于当前生产分支');
                    if (!['pass', 'reject'].includes(check.result)) fail('尺码检查结论无效');
                    const inspected = qty(check.inspected, '实际检查件数');
                    if (t.domain === 'garment' && !Number.isSafeInteger(inspected)) fail('成衣实际检查件数须为正整数');
                    if (inspected > sizes.find(size => size.size === check.size)!.quantity) fail('实际检查件数不能超过对应尺码数量');
                    return { size: text(check.size, '检查尺码'), inspected, result: check.result, evidence: text(check.evidence, '尺码检查依据') };
                });
                if (new Set(sizeChecks.map(check => check.size)).size !== sizeChecks.length) fail('本次尺码检查不得重复');
                if(shippingSet&&p.result!=='reject'&&shippingSet.some(size=>!sizeChecks.some(check=>check.size===size.size&&check.inspected===size.quantity)))fail('请完成本组船样全部尺码与件数的QC');
                if (sizeChecks.some(check => check.result === 'reject') && p.result !== 'reject') fail('存在尺码不通过时，总结论必须不通过');
            }
            const location = text(p.location === undefined ? t.location : p.location, '实际检查地点');
            // Sampling records are optional evidence; when given, the conclusion may not contradict them.
            const fabricTool = qcTaskUsesFabricTool(root, t);
            if (p.aql !== undefined && fabricTool) fail('面料检验请用四分制验布');
            if (p.fabricInspection !== undefined && !fabricTool) fail('成衣检验请用 AQL 抽样');
            const aql = p.aql === undefined ? undefined : (() => { const row = normalizeAql(p.aql); const outcome = aqlOutcome(row); assertConclusionMatches(p.result, outcome); return { ...row, outcome }; })();
            const fabricInspection = p.fabricInspection === undefined ? undefined : (() => { const row = normalizeFabricInspection(p.fabricInspection); const outcome = fabricOutcome(row); assertConclusionMatches(p.result, outcome); return { ...row, outcome }; })();
            const garmentChecks = p.garmentChecks === undefined ? undefined : normalizeGarmentChecks(p.garmentChecks);
            if (garmentChecks && (garmentChecks.packaging === 'fail' || garmentChecks.labelling === 'fail' || garmentChecks.needleDetection === 'fail') && p.result !== 'reject') fail('包装、标牌或检针存在不通过项时，总结论必须选择不通过');
            if (versionTarget) {
                const { v, d } = versionTarget;
                if (v.qc && (v.qcHistory?.length || 0) >= 100) fail('该开发版本历次 QC 记录已达上限（最多 100 条），请开启新版本继续评审', 'LIMIT_EXCEEDED');
                if (v.qc) v.qcHistory = [...(v.qcHistory || []), v.qc];
                v.qc = { result: p.result, reviewer: ctx.actorName, reviewedAt, report, opinion, measurements, ...(fabricMeasurements.length ? { fabricMeasurements: structuredClone(fabricMeasurements) } : {}) };
                if (d.currentVersionId === v.id) {
                    d.stage = p.result === 'reject' ? 2 : 3;
                    d.state = p.result === 'reject' ? 'QC 不通过' : p.result === 'conditional' ? '有保留通过 · 待确认' : '待需求方确认';
                    d.tone = p.result === 'reject' ? 'bad' : 'accent';
                    d.updatedAt = ctx.now;
                }
            }
            const needsResume = t.state === 'blocked' || t.state === 'awaiting_business', previous = t.reportIds.at(-1), id = ctx.id();
            archiveQcBusiness(root,t,ctx,'new_report');
            delete t.businessConfirmation;
            delete t.businessContinued;
            f.qcReports.push({ ...(aql ? { aql } : {}), ...(fabricInspection ? { fabricInspection } : {}), ...(garmentChecks ? { garmentChecks } : {}), id, taskId: t.id, location, result: p.result, report, opinion, measurements, ...(fabricMeasurements.length ? { fabricMeasurements } : {}), fileIds, reviewer: ctx.actorName, reviewedAt, scopeRevision: scopeRevision(root, t), sizeChecks, ...(previous ? { previousReportId: previous } : {}) });
            t.reportIds.push(id);
            t.state = p.result === 'reject' ? 'blocked'
                : ((t.kind === 'production' || t.kind === 'patrol') && (needsResume || p.result === 'conditional'))
                    || ((t.kind === 'incoming' || t.kind === 'quarantine') && p.result === 'conditional')
                    ? 'awaiting_business'
                    : 'reported';
            if (t.source.kind === 'orderLine' && t.source.productionId) {
                const job = liveBranch(root, t.source.productionId);
                if (p.result === 'reject')
                    job.risk = `QC 不通过：${opinion}`;
                releaseProcessingReturnStock(root, job.id, ctx);
            }
            audit(root,ctx,'qc',t.id,`QC报告：${({ pass: '通过', conditional: '有保留通过', reject: '不通过' } as const)[p.result as MistQc['result']]}`,target(t.source),notificationOwners(root,'qc',t.id),qcNotificationDetail(root,ctx,t));
            return { id, taskId: t.id };
        }
        case 'fulfillment.qc.confirm': {
            const t = get(f.qcTasks, p.id, 'QC任务');
            if (t.kind !== 'sample' || t.source.kind !== 'orderLine' || t.state !== 'reported')
                fail('当前样品尚不能由需求方确认');
            if (t.source.kind === 'orderLine') {
                assertMistOrderOpen(root, t.source.orderId);
                if (t.source.productionId) liveBranch(root, t.source.productionId);
            }
            if (t.sampleId) {
                const sample = f.samples.find(item => item.id === t.sampleId);
                if (sample?.role === 'shipping' && (sample.shippingQuantityBasis?.consumption || (sample.shipmentId && shipmentHasDeparted(f.shipments.find(row => row.id === sample.shipmentId)))))
                    fail('该船样对应出运已离港，不能改写船样确认结论', 'PRECONDITION');
            }
            if (!['approved', 'rejected'].includes(p.result))
                fail('确认结果无效');
            const latest = get(f.qcReports, t.reportIds.at(-1) || '', 'QC报告');
            if (latest.result === 'reject' || latest.scopeRevision !== scopeRevision(root, t))
                fail('不通过的QC报告不能确认采用');
            const note=text(p.note,'需求方确认依据');
            if ((t.businessConfirmation || t.businessContinued) && (Array.isArray(t.businessHistory) ? t.businessHistory.length : 0) >= 200)
                fail('该 QC 任务业务确认历史已达上限（最多 200 条），请新建检验任务', 'LIMIT_EXCEEDED');
            archiveQcBusiness(root,t,ctx,'confirmation_changed');
            delete t.businessContinued;
            t.businessConfirmation = { result: p.result, note, reportId:latest.id,actor: ctx.actorName,...(ctx.actorId?{actorId:ctx.actorId}:{}), at: ctx.now };
            audit(root,ctx,'qc',t.id,'业务记录需求方样品确认',target(t.source),notificationOwners(root,'qc',t.id),qcNotificationDetail(root,ctx,t));
            return { id: t.id };
        }
        case 'fulfillment.qc.continue': {
            const t = get(f.qcTasks, p.id, 'QC任务');
            if (t.kind === 'sample' ? t.state !== 'reported' || t.businessConfirmation?.result !== 'approved' : t.state !== 'awaiting_business')
                fail('当前任务不在复验后待业务恢复状态');
            const latest = get(f.qcReports, t.reportIds.at(-1) || '', '当前报告');
            if (latest.result === 'reject' || latest.scopeRevision !== scopeRevision(root, t)) fail('当前实物需要有效复验报告');
            const note = text(p.note, '恢复依据');
            if (t.source.kind === 'orderLine') {
                assertMistOrderOpen(root, t.source.orderId);
                if (t.source.productionId) liveBranch(root, t.source.productionId);
            }
            if (t.businessContinued && (Array.isArray(t.businessHistory) ? t.businessHistory.length : 0) >= 200)
                fail('该 QC 任务业务确认历史已达上限（最多 200 条），请新建检验任务', 'LIMIT_EXCEEDED');
            if(t.businessContinued)archiveQcBusiness(root,t,ctx,'continuation_changed');
            t.state = 'reported';
            t.businessContinued = { reportId: latest.id, actor: ctx.actorName,...(ctx.actorId?{actorId:ctx.actorId}:{}), at: ctx.now, note };
            if (t.source.kind === 'orderLine' && t.source.productionId) {
                const job = liveBranch(root, t.source.productionId);
                if (job.risk?.startsWith('QC 不通过：'))
                    job.risk = '';
                releaseProcessingReturnStock(root, job.id, ctx);
            }
            audit(root,ctx,'qc',t.id,`业务确认继续：${note}`,target(t.source),notificationOwners(root,'qc',t.id),qcNotificationDetail(root,ctx,t));
            return { id: t.id };
        }
        case 'fulfillment.production.plan': {
            const branch = liveBranch(root, p.productionId), existingFact = fulfillmentProductionFact(root, branch.id);
            assertMistOrderOpen(root, branch.orderId);
            if (existingFact?.release || existingFact?.completion) fail('已放行生产不得改写计划尺码');
            const isGarment = get(root.orders, branch.orderId, '订单').type === 'garment';
            const sizes = normalizeSizes(p.sizes, branch.qty, isGarment, isGarment);
            const fact = productionFact(root, branch.id);
            fact.sizes = sizes;
            fact.revision++;
            audit(root, ctx, 'production', branch.id, '登记实际生产尺码计划');
            return { id: branch.id };
        }
        case 'fulfillment.production.release': {
            const branch = liveBranch(root, p.productionId), existingFact = fulfillmentProductionFact(root, branch.id);
            if (existingFact?.release) fail('生产分支已放行');
            const intake = activeProductionIntake(root, branch.id);
            if (intake) fail(intake.status === 'pending' ? '该生产分支有待审批的在制承接申请，请先处理承接审批' : '该生产分支已通过线下在制承接，无需再做正常放行', 'PRECONDITION');
            assertGarmentMaterial(root, branch.orderId, branch.lineId, ctx);
            assertMistOrderApproved(root, branch.orderId); assertMistOrderDeposit(root, branch.orderId);
            const order = get(root.orders, branch.orderId, '订单');
            if (order.type === 'garment' && !(existingFact?.sizes.length)) fail('请先登记准确生产尺码与数量');
            if (branch.sourcePurchaseId) {
                const purchase = get(f.purchases, branch.sourcePurchaseId, '来源合同');
                if (purchase.state !== 'approved' || !purchase.offlineSend || !purchase.supplierConfirmation) fail('来源合同须批准、线下发出并取得供应商确认');
            }
            const sampleChecks = requireSampleRole(root, branch, order.type === 'garment' ? 'pp' : 'pioneer');
            const releaseNote = text(p.note, '开产放行依据');
            const fact = productionFact(root, branch.id);
            fact.release = { at: ctx.now, actor: ctx.actorName, note: releaseNote, sampleChecks };
            const conditional = sampleChecks.filter(sample => sample.result === 'conditional');
            branch.risk = conditional.length ? `样品有保留通过：${conditional.map(sample => sample.sampleCode).join('、')}` : '';
            audit(root,ctx,'production',branch.id,'业务确认开产放行',{ view: 'production-board', id: branch.id, productionId: branch.id },notificationOwners(root,'production',branch.id));
            return { id: branch.id };
        }
        case 'fulfillment.production.hold': {
            const branch = liveBranch(root, p.productionId), fact = fulfillmentProductionFact(root, branch.id);
            if (!fact || !fact.release) return fail('生产分支尚未放行开产，无需暂停');
            if (fact.completion || branch.col === 'done') fail('已登记最终完工，不能暂停');
            if (fact.hold) fail('生产分支已在暂停中');
            if ((fact.holdLog?.length ?? 0) >= 200) fail('该生产分支暂停恢复记录已达上限（最多 200 条），请联系管理员处理', 'LIMIT_EXCEEDED');
            if (!Object.prototype.hasOwnProperty.call(PRODUCTION_HOLD_CATEGORIES, p.category)) fail('请选择暂停类别');
            const reason = text(p.reason, '暂停原因', true, 500);
            fact.hold = { at: ctx.now, actor: ctx.actorName, category: p.category, reason };
            branch.risk = `异常暂停（${PRODUCTION_HOLD_CATEGORIES[fact.hold.category]}）：${reason}`;
            audit(root,ctx,'production',branch.id,`生产异常暂停：${PRODUCTION_HOLD_CATEGORIES[fact.hold.category]}（${reason}）`,{ view: 'production-board', id: branch.id, productionId: branch.id },notificationOwners(root,'production',branch.id));
            return { id: branch.id };
        }
        case 'fulfillment.production.resume': {
            const branch = liveBranch(root, p.productionId), fact = fulfillmentProductionFact(root, branch.id);
            if (!fact || !fact.hold) return fail('生产分支未暂停');
            assertMistOrderApproved(root, branch.orderId);
            assertGarmentMaterial(root, branch.orderId, branch.lineId, ctx);
            const note = text(p.note, '恢复依据', true, 500);
            (fact.holdLog ||= []).push({ ...fact.hold!, resumedAt: ctx.now, resumedBy: ctx.actorName, resumeNote: note });
            delete fact.hold;
            if (branch.risk?.startsWith('异常暂停')) branch.risk = '';
            audit(root,ctx,'production',branch.id,`恢复生产（${note}）`,{ view: 'production-board', id: branch.id, productionId: branch.id },notificationOwners(root,'production',branch.id));
            return { id: branch.id };
        }
        case 'fulfillment.production.complete': {
            const branch = liveBranch(root, p.productionId);
            requireProductionRelease(root, branch, ctx);
            const fact = fulfillmentProductionFact(root, branch.id) || fail('生产分支尚未放行开产', 'PRECONDITION');
            if (fact.completion) fail('最终完工事实已登记，不得覆盖');
            if ((fact.reversedCompletions?.length ?? 0) >= 100) fail('该生产分支完工撤回重登记录已达上限（最多 100 条），请联系管理员处理', 'LIMIT_EXCEEDED');
            const quantity = qty(p.quantity, '最终完工数量'), date = day(p.date, '实际完工日');
            if (date > platformBusinessDate(ctx.now)) fail('完工日期不得在未来');
            const basis=productionQuantityBasis(root,branch.orderId)??fail('请先核对并批准订单数量口径','PRECONDITION');
            if(get(root.orders,branch.orderId,'订单').type==='garment'&&!Number.isSafeInteger(quantity))fail('成衣完工件数须为正整数');
            const sizeQuantities = normalizeSizes(p.sizeQuantities, quantity, basis.scope==='size');
            if(get(root.orders,branch.orderId,'订单').type==='garment'&&sizeQuantities.some(size=>!Number.isSafeInteger(size.quantity)))fail('成衣尺码件数须为正整数');
            if(basis.scope==='size'&&(sizeQuantities.length!==fact.sizes.length||fact.sizes.some(size=>!sizeQuantities.some(actual=>actual.size===size.size))))fail('请逐码登记实际完工数量');
            if (sizeQuantities.some((size: FulfillmentSizeQuantity) => !fact.sizes.some(planned => planned.size === size.size))) fail('完工尺码不属于已确认生产尺码');
            if (branch.sourcePurchaseId) {
                const purchase = get(f.purchases, branch.sourcePurchaseId, '来源合同'), line = get(root.orderLines, branch.lineId, '订单条目');
                if (purchase.unit !== line.unit) fail('完工与来源合同计量单位不一致，系统不自动换算');
                if (quantity < purchase.received) fail(`最终完工数量不能小于来源合同累计实收数量（${purchase.received} ${purchase.unit}）`, 'PRECONDITION');
                const supplierDelivered = sum(f.receipts.filter(r => r.purchaseId === purchase.id && !r.reversed && r.destination === 'supplier').map(r => r.quantity));
                const warehouseBound = purchaseWarehouseBoundQuantity(root, purchase);
                const committed = sum([supplierDelivered, warehouseBound]);
                if (quantity < committed) fail(`最终完工数量不能小于已直交与发往仓库累计数量（${committed} ${purchase.unit}）`, 'PRECONDITION');
            }
            fact.completion = { quantityBasis:basis!,id: ctx.id(), quantity, sizeQuantities, date, at: ctx.now, actor: ctx.actorName, evidence: text(p.evidence, '最终完工依据'), fileIds: files(root, p.fileIds) };
            fact.revision++;
            for (const task of f.qcTasks) if (task.kind === 'production' && task.source.kind === 'orderLine' && task.source.productionId === branch.id && task.state === 'reported') task.state = 'working';
            branch.pct = 100; branch.col = 'qc';
            audit(root, ctx, 'production', branch.id, `登记最终完工 ${quantity}，待最终生产QC`);
            return { id: branch.id, completionId: fact.completion!.id };
        }
        case 'fulfillment.production.complete.reverse': {
            const blocker = productionCompletionReversalBlocker(root, p.productionId);
            if (blocker) fail(blocker, 'PRECONDITION');
            const branch = liveBranch(root, p.productionId), fact = fulfillmentProductionFact(root, branch.id);
            if (!fact || !fact.completion) return fail('生产分支尚未登记最终完工', 'PRECONDITION');
            const reason = text(p.reason, '撤回原因');
            const prior = fact.completion;
            (fact.reversedCompletions ||= []).push({ ...prior, reversedAt: ctx.now, reversedBy: ctx.actorName, reason });
            delete fact.completion;
            delete fact.customerAcceptance;
            fact.revision++;
            const purchase = branch.sourcePurchaseId ? f.purchases.find(row => row.id === branch.sourcePurchaseId) : undefined;
            if (purchase?.kind === 'processing') {
                for (const stock of f.stock.filter(row => row.purchaseId === purchase.id && !row.pendingBranchQc && row.available > 0)) {
                    const receipt = stock.receiptId ? f.receipts.find(r => r.id === stock.receiptId) : undefined;
                    if (receipt?.reversed) continue;
                    const relockQty = stock.available;
                    stock.locked = sum([stock.locked || 0, relockQty]);
                    stock.available = 0;
                    stock.pendingBranchQc = true;
                    stock.positions = [{ location: stock.location, available: 0 }];
                    f.stockMovements.push({ id: ctx.id(), stockId: stock.id, kind: 'lock', quantity: relockQty, location: stock.location, person: ctx.actorName, note: `撤回最终完工，加工回交成品重新锁定待终期 QC：${reason}`, at: ctx.now, actor: ctx.actorName });
                }
            }
            branch.pct = purchase && purchase.quantity > 0 ? Math.min(100, Math.round(purchase.received / purchase.quantity * 100)) : Math.min(branch.pct, 90);
            if (branch.col === 'qc' && branch.pct < 100) branch.col = branch.pct <= 0 ? 'cut' : 'sew';
            audit(root, ctx, 'production', branch.id, `撤回误登记最终完工（原数量 ${prior.quantity}）：${reason}`, { view: 'production-board', id: branch.id, productionId: branch.id }, notificationOwners(root, 'production', branch.id));
            return { id: branch.id, reversedCompletionId: prior.id };
        }
        case 'fulfillment.production.acceptCompletion': {
            const branch = liveBranch(root, p.productionId), fact = fulfillmentProductionFact(root, branch.id);
            if (!fact || !fact.completion || fact.completion.quantity === branch.qty) return fail('当前没有需客户接受的完工数量差异');
            if (fact.customerAcceptance) fail('客户接受事实已登记');
            const completion = fact.completion!;
            const note = text(p.note, '客户明确接受数量差异的依据');
            const fileIds = p.fileIds === undefined ? [] : files(root, p.fileIds);
            const diff = sum([completion.quantity, -branch.qty]);
            const diffLabel = diff > 0 ? `+${diff}` : `${diff}`;
            fact.customerAcceptance = { at: ctx.now, actor: ctx.actorName, note, completionId: completion.id, ...(fileIds.length ? { fileIds } : {}) };
            audit(root, ctx, 'production', branch.id, `登记客户接受最终数量差异（计划 ${branch.qty}，完工 ${completion.quantity}，差异 ${diffLabel}）：${note}${fileIds.length ? `（附件 ${fileIds.length} 份）` : ''}`);
            return { id: branch.id };
        }
        case 'fulfillment.procurement.document': {
            const snapshot = preparePurchaseDocumentSnapshot(root, p, ctx), purchase = get(f.purchases, snapshot.purchaseId, '采购合同');
            const artifact = (ctx as MistContext & { purchaseDocument?: PurchaseDocumentArtifact }).purchaseDocument;
            if (!artifact || artifact.record.purchaseId !== purchase.id || artifact.record.revision !== snapshot.revision || artifact.record.snapshotFingerprint !== purchaseDocumentFingerprint(snapshot) || purchaseDocumentFingerprint(artifact.record.snapshot) !== artifact.record.snapshotFingerprint || artifact.record.fileId !== artifact.file.id) fail('单据须由服务端按已批准合同生成');
            if (root.files.some(file => file.id === artifact!.file.id) || f.purchases.some(item => item.documents?.some(doc => doc.id === artifact!.record.id || doc.fileId === artifact!.file.id))) fail('单据已归档', 'CONFLICT');
            if ((purchase.documents?.length || 0) >= 100) fail('该采购合同文件生成记录已达上限（最多 100 份），请直接下载已有合同文件', 'LIMIT_EXCEEDED');
            root.files.push(structuredClone(artifact!.file));
            purchase.documents = [...(purchase.documents || []), structuredClone(artifact!.record)];
            audit(root, ctx, 'procurement', purchase.id, '生成合同文件 ' + artifact!.record.fileName);
            return { id: purchase.id, documentId: artifact!.record.id, fileId: artifact!.file.id };
        }
        case 'fulfillment.procurement.send': {
            const primary = get(f.purchases, p.id, '采购合同');
            const members = purchaseGroupMembers(f.purchases, primary);
            const at = instant(p.at, ctx, '实际线下发出时间'), evidence = text(p.evidence, '线下发出依据'), fileIds = files(root, p.fileIds);
            for (const purchase of members) {
                if (purchase.state !== 'approved' || purchase.offlineSend) fail('仅已批准且未发出的合同可登记线下发出');
                assertMistOrderApproved(root, purchase.orderId);
                const supplierRecord = get(root.market.suppliers, purchase.supplierId, '供应商');
                const supplierBlocked = productionSupplierUnavailableReason(supplierRecord, supplierBusinessDay(ctx.now));
                if (supplierBlocked) fail(supplierBlocked);
                const supplierArchived = supplierRelationArchivedReason(root, purchase.supplierId);
                if (supplierArchived) fail(supplierArchived);
                const supplierHeld = relationHoldReason(root, { supplierId: purchase.supplierId });
                if (supplierHeld) fail(supplierHeld);
            }
            const label = members.length > 1 ? `已登记合并合同 ${primary.groupCode || primary.code}（${members.length} 项）线下发出` : '已登记批准合同线下发出';
            for (const purchase of members) {
                purchase.offlineSend = { at, actor: ctx.actorName, evidence, fileIds: [...fileIds], revision: purchase.revisionHistory?.length || 1 };
                audit(root, ctx, 'procurement', purchase.id, label);
            }
            return { id: primary.id, ids: members.map(m => m.id) };
        }
        case 'fulfillment.procurement.confirm': {
            const primary = get(f.purchases, p.id, '采购合同');
            const members = purchaseGroupMembers(f.purchases, primary);
            const at = instant(p.at, ctx, '供应商确认时间'), confirmedDue = day(p.confirmedDue, '供应商确认交期'), evidence = text(p.evidence, '供应商确认依据'), fileIds = files(root, p.fileIds);
            const seenLineIds = new Set<string>();
            for (const purchase of members) {
                assertMistOrderApproved(root, purchase.orderId);
                const submitLine = purchase.lineId ? root.orderLines.find(l => l.id === purchase.lineId) : undefined;
                if (submitLine) assertOrderLineOpen(submitLine, '新建或变更采购');
                if (members.length > 1) {
                    if (seenLineIds.has(purchase.lineId)) fail('合并采购单内不能包含重复的订单条目');
                    seenLineIds.add(purchase.lineId);
                }
                if (purchase.state !== 'approved' || !purchase.offlineSend || purchase.supplierConfirmation) fail('请先登记批准合同线下发出，且不得覆盖已有确认');
                if (at < purchase.offlineSend!.at) fail('供应商确认不得早于合同发出');
            }
            const needsReason = members.some(purchase => confirmedDue !== purchase.due);
            const reason = needsReason ? text(p.dueChangeReason, '交期变更原因（供应商回复与原合同不同）') : '';
            const label = members.length > 1 ? `已登记合并合同 ${primary.groupCode || primary.code}（${members.length} 项）供应商线下确认` : '已登记供应商线下确认';
            for (const purchase of members) {
                // sup11：交期不同按供应商确认改写合同交期，须写原因并保留原交期；数量、单价变化仍走取消重下或转单。
                const dueChange = confirmedDue !== purchase.due ? { from: purchase.due, to: confirmedDue, reason, at: ctx.now, actor: ctx.actorName } : undefined;
                if (dueChange) {
                    (purchase.dueChanges ||= []).push(dueChange);
                    purchase.due = confirmedDue;
                    for (const branch of root.productions) if (branch.sourcePurchaseId === purchase.id && !branch.closed) branch.due = confirmedDue;
                }
                purchase.supplierConfirmation = { at, confirmedDue, actor: ctx.actorName, evidence, fileIds: [...fileIds], revision: purchase.offlineSend!.revision };
                if (dueChange) {
                    audit(root, ctx, 'procurement', purchase.id, `合同交期 ${dueChange.from} → ${dueChange.to}：${dueChange.reason}`);
                    const order = root.orders.find(o => o.id === purchase.orderId);
                    if (order && confirmedDue > order.due) root.tasks.unshift({ id: ctx.id(), title: `采购 ${purchase.code} 供应商确认交期 ${confirmedDue} 晚于订单 ${order.code} 交期 ${order.due}，请核对订单交期`, due: order.due, done: false, kind: `purchase-late:${purchase.id}`, target: { view: 'orders/detail', id: order.id, orderLineId: purchase.lineId }, assigneeIds: mistOrderOwnerIds(root, order.id) });
                }
                audit(root, ctx, 'procurement', purchase.id, label);
            }
            return { id: primary.id, ids: members.map(m => m.id) };
        }
        case 'fulfillment.procurement.amend': {
            const purchase = get(f.purchases, p.id, '采购合同');
            assertMistOrderApproved(root, purchase.orderId);
            const amendLine = purchase.lineId ? root.orderLines.find(l => l.id === purchase.lineId) : undefined;
            if (amendLine) assertOrderLineOpen(amendLine, '新建或变更采购');
            const supplierRecord = get(root.market.suppliers, purchase.supplierId, '供应商');
            const supplierBlocked = productionSupplierUnavailableReason(supplierRecord, supplierBusinessDay(ctx.now));
            if (supplierBlocked) fail(supplierBlocked);
            const supplierArchived = supplierRelationArchivedReason(root, purchase.supplierId);
            if (supplierArchived) fail(supplierArchived);
            const supplierHeld = relationHoldReason(root, { supplierId: purchase.supplierId });
            if (supplierHeld) fail(supplierHeld);
            if (purchase.amendments?.some(a => a.state === 'pending')) fail('已有待审批的合同变更', 'CONFLICT');
            const to = { quantity: qty(p.quantity), price: qty(p.price, '单价', true), due: day(p.due, '交期') }, from = { quantity: purchase.quantity, price: purchase.price, due: purchase.due };
            purchaseLineAmount(to.quantity, to.price);
            if (to.quantity === from.quantity && to.price === from.price && to.due === from.due) fail('数量、单价、交期都没有变化');
            const problem = purchaseAmendmentProblem(root, purchase, to);
            if (problem) fail(problem, 'PRECONDITION');
            if (!ctx.actorId) return fail('审批需要当前真实账号');
            const key = purchaseCommitmentKey(purchase), config = ctx.authority?.supplier?.[key];
            const reviewerIds = [...new Set(config?.userIds || [])].filter(id => id !== ctx.actorId);
            if (!config?.userIds?.length) return fail('尚未配置当前业务的供应商承诺审批人', 'PRECONDITION');
            if (!reviewerIds.length) return fail('合同变更须由申请人以外的供应商承诺审批人审批，请先增设一名审批人', 'PRECONDITION');
            if ((purchase.amendments?.length || 0) >= 200) fail('单份采购合同变更记录已达上限（最多 200 条），请联系管理员处理', 'LIMIT_EXCEEDED');
            const amendment: FulfillmentPurchaseAmendment = { id: ctx.id(), from, to, reason: text(p.reason, '变更原因', true, 1000), evidence: text(p.evidence, '供应商同意依据', true, 2000), fileIds: files(root, p.fileIds ?? []), state: 'pending', requesterId: ctx.actorId, requester: ctx.actorName, submittedAt: ctx.now, reviewerIds, configVersions: { [key]: config.version } };
            (purchase.amendments ||= []).push(amendment);
            audit(root, ctx, 'procurement', purchase.id, `提交合同变更：${purchaseAmendmentText(purchase, amendment)}；${amendment.reason}`);
            return { id: amendment.id };
        }
        case 'fulfillment.procurement.amend.decide': {
            const purchase = f.purchases.find(x => x.amendments?.some(a => a.id === p.id)) || fail('合同变更不存在', 'NOT_FOUND');
            const amendment = purchase.amendments!.find(a => a.id === p.id)!;
            if (amendment.state !== 'pending') fail('合同变更已处理', 'CONFLICT');
            if (!['approved', 'rejected'].includes(p.decision)) fail('审批决定无效');
            const key = Object.keys(amendment.configVersions)[0], config = ctx.authority?.supplier?.[key];
            const effective = resolveEffectiveReviewers(amendment.reviewerIds, config?.userIds || [], { excludedIds: [amendment.requesterId] });
            if (!ctx.actorId || ctx.actorId === amendment.requesterId || !effective.reviewerIds.includes(ctx.actorId)) fail('当前账号不在提交时及当前有效供应商审批名单', 'FORBIDDEN');
            const note = text(p.note, '审批意见');
            if (p.decision === 'approved') {
                assertMistOrderApproved(root, purchase.orderId);
                const amendLine = purchase.lineId ? root.orderLines.find(l => l.id === purchase.lineId) : undefined;
                if (amendLine) assertOrderLineOpen(amendLine, '新建或变更采购');
                const supplierRecord = get(root.market.suppliers, purchase.supplierId, '供应商');
                const supplierBlocked = productionSupplierUnavailableReason(supplierRecord, supplierBusinessDay(ctx.now));
                if (supplierBlocked) fail(supplierBlocked);
                const supplierArchived = supplierRelationArchivedReason(root, purchase.supplierId);
                if (supplierArchived) fail(supplierArchived);
                const supplierHeld = relationHoldReason(root, { supplierId: purchase.supplierId });
                if (supplierHeld) fail(supplierHeld);
                if (purchase.quantity !== amendment.from.quantity || purchase.price !== amendment.from.price || purchase.due !== amendment.from.due) fail('合同已在申请后变化，请撤回后按当前合同重新提交', 'CONFLICT');
                const problem = purchaseAmendmentProblem(root, purchase, amendment.to);
                if (problem) fail(problem, 'PRECONDITION');
            }
            if (effective.fallbackActive && !amendment.reviewerIds.includes(ctx.actorId!)) amendment.reviewerIds = [...amendment.reviewerIds, ctx.actorId!];
            amendment.state = p.decision;
            amendment.decision = { actorId: ctx.actorId!, actor: ctx.actorName, at: ctx.now, decision: p.decision, note };
            let prevConfirmedDue: string | undefined;
            let confirmedDueChanged = false;
            if (p.decision === 'approved') {
                const to = amendment.to;
                if (to.due !== purchase.due) (purchase.dueChanges ||= []).push({ from: purchase.due, to: to.due, reason: amendment.reason, at: ctx.now, actor: ctx.actorName });
                purchase.quantity = to.quantity; purchase.price = to.price; purchase.due = to.due;
                prevConfirmedDue = purchase.supplierConfirmation?.confirmedDue;
                if (prevConfirmedDue && to.due && to.due !== prevConfirmedDue) {
                    confirmedDueChanged = true;
                    if (!purchase.supplierConfirmation!.originalConfirmedDue) purchase.supplierConfirmation!.originalConfirmedDue = prevConfirmedDue;
                    purchase.supplierConfirmation!.confirmedDue = to.due;
                }
                const branch = root.productions.find(job => job.sourcePurchaseId === purchase.id && !job.closed);
                if (branch) {
                    branch.due = to.due;
                    if (branch.qty !== to.quantity) {
                        branch.qty = to.quantity;
                        branch.pct = purchase.quantity > 0 ? Math.min(100, Math.round(purchase.received / purchase.quantity * 100)) : 0;
                        if (branch.col === 'qc' && branch.pct < 100) branch.col = branch.pct <= 0 ? 'cut' : 'sew';
                        const fact = fulfillmentProductionFact(root, branch.id);
                        if (fact?.sizes.length) { fact.sizes = []; fact.revision++; }
                    }
                }
                purchase.revisionHistory ||= [];
                purchase.revisionHistory.push({ revision: purchase.revisionHistory.length + 1, submittedAt: amendment.submittedAt, requesterId: amendment.requesterId, reviewerIds: [...amendment.reviewerIds], configVersions: { ...amendment.configVersions }, snapshot: purchaseSnapshot(purchase), decision: { ...amendment.decision } });
                const order = root.orders.find(o => o.id === purchase.orderId);
                if (order && to.due !== amendment.from.due && to.due > order.due) root.tasks.unshift({ id: ctx.id(), title: `采购 ${purchase.code} 变更后交期 ${to.due} 晚于订单 ${order.code} 交期 ${order.due}，请核对订单交期`, due: order.due, done: false, kind: `purchase-late:${purchase.id}`, target: { view: 'orders/detail', id: order.id, orderLineId: purchase.lineId }, assigneeIds: mistOrderOwnerIds(root, order.id) });
            }
            const confirmedDueAudit = confirmedDueChanged ? `；原供应商确认交期 ${prevConfirmedDue} → ${amendment.to.due}` : '';
            audit(root,ctx,'procurement',purchase.id,`合同变更${p.decision === 'approved' ? '已批准' : '退回'}：${purchaseAmendmentText(purchase, amendment)}${confirmedDueAudit}；${note}`,{ view: 'procurement', id: purchase.id },[amendment.requesterId]);
            return { id: purchase.id };
        }
        case 'fulfillment.procurement.amend.withdraw': {
            const purchase = f.purchases.find(x => x.amendments?.some(a => a.id === p.id)) || fail('合同变更不存在', 'NOT_FOUND');
            const amendment = purchase.amendments!.find(a => a.id === p.id)!;
            if (amendment.state !== 'pending') fail('合同变更已处理', 'CONFLICT');
            if (ctx.actorId !== amendment.requesterId) fail('只有申请人可以撤回', 'FORBIDDEN');
            amendment.state = 'withdrawn'; amendment.withdrawnAt = ctx.now;
            audit(root, ctx, 'procurement', purchase.id, `撤回合同变更：${purchaseAmendmentText(purchase, amendment)}`);
            return { id: purchase.id };
        }
        case 'fulfillment.procurement.delete': {
            const purchase = get(f.purchases, p.id, '采购');
            const blocker = purchaseDeleteBlocker(root, purchase);
            if (blocker) fail(blocker);
            f.purchases = f.purchases.filter(item => item.id !== purchase.id);
            const droppedBranches = new Set(root.productions.filter(b => b.sourcePurchaseId === purchase.id).map(b => b.id));
            if (droppedBranches.size) {
                root.productions = root.productions.filter(b => !droppedBranches.has(b.id));
                if (f.productionFacts) f.productionFacts = f.productionFacts.filter(fact => !droppedBranches.has(fact.productionId));
                const droppedQcIds = new Set(f.qcTasks.filter(t => t.source.kind === 'orderLine' && t.source.productionId && droppedBranches.has(t.source.productionId)).map(t => t.id));
                if (droppedQcIds.size) {
                    f.qcTasks = f.qcTasks.filter(t => !droppedQcIds.has(t.id));
                    f.qcReports = f.qcReports.filter(r => !droppedQcIds.has(r.taskId));
                }
                const referencedSamples = new Set<string>();
                for (const dev of root.devs || []) {
                    for (const ref of dev.sampleReferences || []) if (ref.sampleId) referencedSamples.add(ref.sampleId);
                }
                for (const sr of root.sampleRequests || []) {
                    for (const sh of sr.shipments || []) if (sh.sampleId) referencedSamples.add(sh.sampleId);
                }
                for (const task of f.qcTasks) if (task.sampleId) referencedSamples.add(task.sampleId);
                const nextSamples: FulfillmentSample[] = [];
                for (const sample of f.samples) {
                    if (sample.source.kind === 'orderLine' && sample.source.productionId && droppedBranches.has(sample.source.productionId)) {
                        const keepSample = f.sampleMovements.some(m => m.sampleId === sample.id)
                            || referencedSamples.has(sample.id)
                            || Boolean(sample.shipmentId);
                        if (!keepSample) continue;
                        nextSamples.push({ ...sample, source: { kind: 'orderLine', orderId: sample.source.orderId, lineId: sample.source.lineId } });
                        continue;
                    }
                    nextSamples.push(sample);
                }
                f.samples = nextSamples;
            }
            audit(root, ctx, 'procurement', purchase.id, `删除已取消采购单 ${purchase.code}`);
            return { id: purchase.id };
        }
        case 'fulfillment.procurement.save': {
            const s = source(root, { kind: 'orderLine', orderId: p.orderId, lineId: p.lineId }), order = get(root.orders, p.orderId, '订单');
            assertMistOrderOpen(root, order.id);
            const existing = p.id ? get(f.purchases, p.id, '采购') : undefined;
            if (!existing && f.purchases.length >= 20000) fail('采购台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
            const orderLine = get(root.orderLines, p.lineId, '订单条目');
            if (existing && (existing.orderId !== order.id || existing.lineId !== orderLine.id))
                fail('已有采购单不能更换来源订单或订单条目，请取消或删除后另建');
            assertOrderLineOpen(orderLine, '新建或变更采购');
            const materialKind = assertGarmentProcurement(order, orderLine, p.kind, p.materialKind, root, p.id);
            if (order.governance?.contract.internalSupply) normalizeInternalSupply(order.governance.contract, order, ctx);
            if (existing && !['draft', 'rejected'].includes(existing.state))
                fail('已提交采购须退回后修订');
            if (!['material', 'finished', 'processing'].includes(p.kind))
                fail('采购类型无效');
            const quantity = qty(p.quantity), price = qty(p.price, '单价', true);
            const finishedProblem = garmentFinishedPurchaseProblem(order,orderLine,p.kind,text(p.unit,'单位'),quantity);
            if (finishedProblem) fail(finishedProblem);
            purchaseLineAmount(quantity, price);
            const supplierId = text(p.supplierId, '供应商ID'), supplierRecord = get(root.market.suppliers, supplierId, '供应商');
            const supplierBlocked = productionSupplierUnavailableReason(supplierRecord, supplierBusinessDay(ctx.now));
            if (supplierBlocked)
                fail(supplierBlocked);
            const supplierArchived = !existing || existing.supplierId !== supplierId ? supplierRelationArchivedReason(root, supplierId) : '';
            if (supplierArchived)
                fail(supplierArchived);
            const supplierHeld = !existing || existing.supplierId !== supplierId ? relationHoldReason(root, { supplierId }) : '';
            if (supplierHeld)
                fail(supplierHeld);
            const supplier = supplierRecord.name;
            const id = existing?.id || ctx.id();
            const currency = text(p.currency, '币种').toUpperCase();
            if (!/^[A-Z]{3}$/.test(currency)) fail('采购币种须为三位英文字母');
            const currencyProblem = procurementCurrencyProblem(supplierRecord, currency, typeof ctx.can === 'function' && !ctx.can('suppliers:read'));
            if (currencyProblem) fail(currencyProblem);
            const due = day(p.due, '交期'), terms = text(p.terms, '付款条件'), destination = text(p.destination, '交付地点');
            if (p.iqcRequired !== undefined && typeof p.iqcRequired !== 'boolean') fail('来料检验标记无效');
            if (p.iqcRequired && p.kind !== 'material') fail('只有物料采购设置来料检验');
            if (existing?.groupId) {
                const sibling = f.purchases.find(item => item.groupId === existing.groupId && item.id !== existing.id && item.state !== 'cancelled');
                if (sibling && (sibling.supplierId !== supplierId || sibling.currency !== currency || sibling.kind !== p.kind || sibling.domain !== order.type))
                    fail('合并采购单内的明细须保持同一供应商、币种、采购类型与业务板块');
                if (sibling && (sibling.terms !== terms || sibling.due !== due || sibling.destination !== destination || Boolean(sibling.iqcRequired) !== Boolean(p.iqcRequired)))
                    fail('合并采购单内的明细须保持同一付款条件、交付地点、交期与来料检验要求');
            }
            const stageTerms = normalizeFabricStageTerms({ domain: order.type, kind: p.kind, materialKind, unit: text(p.unit, '单位') }, p.stageTerms, root.market.suppliers);
            const record: FulfillmentPurchase = { id, code: existing?.code || nextPurchaseCode(f.purchases, order.type, ctx), ...(existing?.groupId ? { groupId: existing.groupId, groupCode: existing.groupCode } : {}), orderId: order.id, lineId: s.kind === 'orderLine' ? s.lineId : '', kind: p.kind, ...(materialKind?{materialKind}:{}), ...(stageTerms?{stageTerms}:{}), ...(p.iqcRequired?{iqcRequired:true}:{}), domain: order.type, supplierId, supplier, description: text(p.description, '采购内容'), quantity, unit: text(p.unit, '单位'), price, currency, due, terms, destination, note: text(p.note, '备注', false), fileIds: files(root, p.fileIds), state: 'draft', requesterId: ctx.actorId || '', createdBy: existing?.createdBy || ctx.actorName, createdAt: existing?.createdAt || ctx.now, reviewerIds: [], configVersions: {}, received: existing?.received || 0 };
            if (existing) {
                Object.assign(existing, record);
                if (!materialKind) delete existing.materialKind;
                if (!stageTerms) delete existing.stageTerms;
                if (!p.iqcRequired) delete existing.iqcRequired;
                delete existing.submittedAt;
                delete existing.decision;
            }
            else
                f.purchases.push(record);
            audit(root, ctx, 'procurement', id, '保存采购草稿');
            return { id };
        }
        case 'fulfillment.procurement.saveBatch': {
            if (!Array.isArray(p.items) || p.items.length < 2) fail('合并采购至少选择 2 个订单条目');
            if (p.items.length > 100) fail('合并采购单次最多选择 100 个订单条目');
            if (!['material', 'finished', 'processing'].includes(p.kind)) fail('采购类型无效');
            if (p.iqcRequired !== undefined && typeof p.iqcRequired !== 'boolean') fail('来料检验标记无效');
            if (p.iqcRequired && p.kind !== 'material') fail('只有物料采购设置来料检验');
            const supplierId = text(p.supplierId, '供应商ID'), supplierRecord = get(root.market.suppliers, supplierId, '供应商');
            const supplierBlocked = productionSupplierUnavailableReason(supplierRecord, supplierBusinessDay(ctx.now));
            if (supplierBlocked) fail(supplierBlocked);
            const supplierArchived = supplierRelationArchivedReason(root, supplierId);
            if (supplierArchived) fail(supplierArchived);
            const supplierHeld = relationHoldReason(root, { supplierId });
            if (supplierHeld) fail(supplierHeld);
            const currency = text(p.currency, '币种').toUpperCase();
            if (!/^[A-Z]{3}$/.test(currency)) fail('采购币种须为三位英文字母');
            const currencyProblem = procurementCurrencyProblem(supplierRecord, currency, typeof ctx.can === 'function' && !ctx.can('suppliers:read'));
            if (currencyProblem) fail(currencyProblem);
            const due = day(p.due, '交期'), terms = text(p.terms, '付款条件'), destination = text(p.destination, '交付地点'), commonNote = text(p.note, '备注', false), fileIds = files(root, p.fileIds);
            const seenLines = new Set<string>();
            let domain: 'garment' | 'fabric' | undefined;
            const prepared: Array<{ orderId: string; lineId: string; domain: 'garment' | 'fabric'; materialKind?: MistMaterialKind; stageTerms?: FabricStageTerms; description: string; quantity: number; unit: string; price: number; note: string }> = [];
            for (const item of p.items) {
                if (!item || typeof item !== 'object' || Array.isArray(item)) fail('合并采购明细格式无效');
                const s = source(root, { kind: 'orderLine', orderId: item.orderId, lineId: item.lineId });
                const order = get(root.orders, item.orderId, '订单'), line = get(root.orderLines, item.lineId, '订单条目');
                assertMistOrderOpen(root, order.id);
                assertOrderLineOpen(line, '新建或变更采购');
                if (seenLines.has(line.id)) fail('同一合并采购单不能重复选择同一订单条目');
                seenLines.add(line.id);
                if (domain && order.type !== domain) fail('合并采购单内的订单条目须属于同一业务板块');
                domain = order.type;
                const materialKind = assertGarmentProcurement(order, line, p.kind, p.materialKind, root);
                if (order.governance?.contract.internalSupply) normalizeInternalSupply(order.governance.contract, order, ctx);
                const quantity = qty(item.quantity), price = qty(item.price, '单价', true), unit = text(item.unit, '单位');
                const finishedProblem = garmentFinishedPurchaseProblem(order, line, p.kind, unit, quantity);
                if (finishedProblem) fail(finishedProblem);
                purchaseLineAmount(quantity, price);
                const stageTerms = normalizeFabricStageTerms({ domain: order.type, kind: p.kind, materialKind, unit }, item.stageTerms, root.market.suppliers);
                const itemNote = typeof item.note === 'string' && item.note.trim() ? item.note.trim() : commonNote;
                prepared.push({ orderId: order.id, lineId: s.kind === 'orderLine' ? s.lineId : '', domain: order.type, materialKind, stageTerms, description: text(item.description, '采购内容'), quantity, unit, price, note: itemNote });
            }
            if (f.purchases.length + prepared.length > 20000) fail('采购台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
            const groupId = ctx.id(), groupCode = nextPurchaseCode(f.purchases, domain!, ctx);
            const created: FulfillmentPurchase[] = prepared.map((item, idx) => ({
                id: ctx.id(),
                code: `${groupCode}-${String(idx + 1).padStart(2, '0')}`,
                groupId,
                groupCode,
                orderId: item.orderId,
                lineId: item.lineId,
                kind: p.kind,
                ...(item.materialKind ? { materialKind: item.materialKind } : {}),
                ...(item.stageTerms ? { stageTerms: item.stageTerms } : {}),
                ...(p.iqcRequired ? { iqcRequired: true } : {}),
                domain: item.domain,
                supplierId,
                supplier: supplierRecord.name,
                description: item.description,
                quantity: item.quantity,
                unit: item.unit,
                price: item.price,
                currency,
                due,
                terms,
                destination,
                note: item.note,
                fileIds: [...fileIds],
                state: 'draft',
                requesterId: ctx.actorId || '',
                createdBy: ctx.actorName,
                createdAt: ctx.now,
                reviewerIds: [],
                configVersions: {},
                received: 0,
            }));
            for (const record of created) {
                f.purchases.push(record);
                audit(root, ctx, 'procurement', record.id, `创建合并采购草稿 ${groupCode}（共 ${created.length} 项）`);
            }
            return { id: created[0].id, ids: created.map(item => item.id), groupId, groupCode };
        }
        case 'fulfillment.procurement.submit': {
            const primary = get(f.purchases, p.id, '采购');
            const members = purchaseGroupMembers(f.purchases, primary);
            if (members.length === 1) {
                if (primary.state !== 'draft') fail('仅草稿可以提交');
            } else {
                if (!members.every(item => item.state === 'draft' || item.state === 'rejected') || !members.some(item => item.state === 'draft'))
                    fail('仅草稿可以提交；退回的合并采购请先修订草稿再提交');
            }
            const actorId = ctx.actorId;
            if (!actorId)
                return fail('审批需要当前真实账号');
            const key = `supplierCommitment.approvers.${primary.kind === 'processing' ? 'processing' : 'purchase'}.${primary.domain}`, config = ctx.authority?.supplier?.[key];
            if (!config?.userIds.length)
                return fail('尚未配置当前业务的供应商承诺审批人', 'PRECONDITION');
            const reviewerIds = [...new Set(config.userIds)].filter(id => id !== actorId);
            if (!reviewerIds.length)
                return fail('采购承诺须由申请人以外的承诺审批人或上级领导审批，请先配置其他审批人', 'PRECONDITION');
            const seenLineIds = new Set<string>();
            for (const purchase of members) {
                assertMistOrderApproved(root, purchase.orderId);
                const submitLine = purchase.lineId ? root.orderLines.find(l => l.id === purchase.lineId) : undefined;
                if (submitLine) assertOrderLineOpen(submitLine, '新建或变更采购');
                if (members.length > 1) {
                    if (seenLineIds.has(purchase.lineId)) fail('合并采购单内不能包含重复的订单条目');
                    seenLineIds.add(purchase.lineId);
                }
                const memberKey = `supplierCommitment.approvers.${purchase.kind === 'processing' ? 'processing' : 'purchase'}.${purchase.domain}`;
                if (memberKey !== key) fail('合并采购单内所有明细须属于同一审批链路');
                if (
                    members.length > 1
                    && (purchase.supplierId !== primary.supplierId
                        || purchase.currency !== primary.currency
                        || purchase.kind !== primary.kind
                        || purchase.domain !== primary.domain
                        || purchase.terms !== primary.terms
                        || purchase.due !== primary.due
                        || purchase.destination !== primary.destination
                        || Boolean(purchase.iqcRequired) !== Boolean(primary.iqcRequired))
                ) {
                    fail('合并采购单内所有明细须保持同一供应商、币种、类型、付款条件、交付地点、交期与来料检验要求');
                }
                const stageProblem = fabricStageSubmitProblem(purchase);
                if (stageProblem) fail(stageProblem);
                const supplierRecord = get(root.market.suppliers, purchase.supplierId, '供应商');
                const supplierBlocked = productionSupplierUnavailableReason(supplierRecord, supplierBusinessDay(ctx.now));
                if (supplierBlocked) fail(supplierBlocked);
                const supplierArchived = supplierRelationArchivedReason(root, purchase.supplierId);
                if (supplierArchived) fail(supplierArchived);
                const supplierHeld = relationHoldReason(root, { supplierId: purchase.supplierId });
                if (supplierHeld) fail(supplierHeld);
                const currencyProblem = procurementCurrencyProblem(supplierRecord, purchase.currency, typeof ctx.can === 'function' && !ctx.can('suppliers:read'));
                if (currencyProblem) fail(currencyProblem);
                if ((purchase.revisionHistory?.length || 0) >= 200) fail('单份采购合同提交审批记录已达上限（最多 200 条），请联系管理员处理', 'LIMIT_EXCEEDED');
            }
            const label = members.length > 1 ? `合并采购单 ${primary.groupCode || primary.code}（${members.length} 项）已提交审批` : '采购承诺已提交审批';
            for (const purchase of members) {
                purchase.state = 'pending';
                purchase.requesterId = actorId;
                purchase.reviewerIds = [...reviewerIds];
                purchase.configVersions = { [key]: config.version };
                purchase.submittedAt = ctx.now;
                delete purchase.decision;
                if (root.reviewEscalations) delete root.reviewEscalations[`procurement:${purchase.id}`];
                purchase.revisionHistory ||= [];
                purchase.revisionHistory.push({ revision: purchase.revisionHistory.length + 1, submittedAt: ctx.now, requesterId: actorId, reviewerIds: [...purchase.reviewerIds], configVersions: { ...purchase.configVersions }, snapshot: purchaseSnapshot(purchase) });
                audit(root, ctx, 'procurement', purchase.id, label);
            }
            return { id: primary.id, ids: members.map(item => item.id) };
        }
        case 'fulfillment.procurement.withdraw': {
            const primary = get(f.purchases, p.id, '采购');
            const members = purchaseGroupMembers(f.purchases, primary);
            for (const purchase of members) {
                if (purchase.state !== 'pending')
                    fail('采购已处理或不在待审批状态', 'CONFLICT');
                if (!ctx.actorId || ctx.actorId !== purchase.requesterId)
                    fail('只有申请人可以撤回', 'FORBIDDEN');
            }
            const label = members.length > 1 ? `申请人撤回合并采购单 ${primary.groupCode || primary.code}（${members.length} 项），退回草稿` : '申请人撤回采购审批，退回草稿';
            for (const purchase of members) {
                purchase.state = 'draft';
                purchase.reviewerIds = [];
                purchase.configVersions = {};
                delete purchase.submittedAt;
                delete purchase.decision;
                if (root.reviewEscalations) delete root.reviewEscalations[`procurement:${purchase.id}`];
                audit(root, ctx, 'procurement', purchase.id, label);
            }
            return { id: primary.id, ids: members.map(item => item.id) };
        }
        case 'fulfillment.procurement.decide': {
            const primary = get(f.purchases, p.id, '采购');
            const members = purchaseGroupMembers(f.purchases, primary);
            if (!['approved', 'rejected'].includes(p.decision))
                fail('审批决定无效');
            const note = text(p.note, '审批意见');
            const fallbackByPurchase = new Map<string, boolean>();
            for (const purchase of members) {
                if (p.decision === 'approved') {
                    assertMistOrderApproved(root, purchase.orderId);
                    const decideLine = purchase.lineId ? root.orderLines.find(l => l.id === purchase.lineId) : undefined;
                    if (decideLine) assertOrderLineOpen(decideLine, '新建或变更采购');
                }
                if (purchase.state !== 'pending')
                    fail('采购已处理或不在待审批状态', 'CONFLICT');
                const key = Object.keys(purchase.configVersions)[0], config = ctx.authority?.supplier?.[key];
                const effective = resolveEffectiveReviewers(purchase.reviewerIds, config?.userIds || [], { excludedIds: [purchase.requesterId] });
                if (!ctx.actorId || ctx.actorId === purchase.requesterId || !effective.reviewerIds.includes(ctx.actorId))
                    fail('当前账号不在提交时及当前有效供应商审批名单', 'FORBIDDEN');
                fallbackByPurchase.set(purchase.id, effective.fallbackActive);
                if (p.decision === 'approved') {
                    const supplierRecord = get(root.market.suppliers, purchase.supplierId, '供应商');
                    const supplierBlocked = productionSupplierUnavailableReason(supplierRecord, supplierBusinessDay(ctx.now));
                    if (supplierBlocked) fail(supplierBlocked);
                    const supplierArchived = supplierRelationArchivedReason(root, purchase.supplierId);
                    if (supplierArchived) fail(supplierArchived);
                    const supplierHeld = relationHoldReason(root, { supplierId: purchase.supplierId });
                    if (supplierHeld) fail(supplierHeld);
                    const currencyProblem = procurementCurrencyProblem(supplierRecord, purchase.currency, typeof ctx.can === 'function' && !ctx.can('suppliers:read'));
                    if (currencyProblem) fail(currencyProblem);
                }
            }
            if (p.decision === 'approved') {
                const batchFabricLines = new Set<string>();
                const batchLineKind = new Map<string, string>();
                const batchLineQty = new Map<string, number>();
                for (const purchase of members) {
                    if (purchase.kind === 'material' || isFabricIntermediateProcessing(purchase) || root.productions.some(job => job.sourcePurchaseId === purchase.id)) continue;
                    const order = get(root.orders, purchase.orderId, '来源订单'), line = get(root.orderLines, purchase.lineId, '来源条目');
                    if (order.type === 'fabric') {
                        const lineKey = `${order.id}:${line.id}`;
                        if (batchFabricLines.has(lineKey) || root.productions.some(job => job.orderId === order.id && job.lineId === line.id && !job.closed)) fail('面料条目仅允许一个工厂履约分支，请返回已有分支继续处理');
                        if (purchase.unit !== line.unit) fail('面料履约单位须与订单条目一致，不能按相同数字自动换算');
                        if (purchase.quantity !== line.qty) fail('面料单工厂分支须覆盖完整订单条目数量；分次交付在原单登记');
                        batchFabricLines.add(lineKey);
                    }
                    const other = f.purchases.filter(item => item.id !== purchase.id && item.lineId === line.id && item.state === 'approved' && item.kind !== 'material' && !isFabricIntermediateProcessing(item));
                    const prevBatchKind = batchLineKind.get(line.id);
                    if (other.some(item => item.kind !== purchase.kind) || (prevBatchKind && prevBatchKind !== purchase.kind)) fail('同一订单条目不得混用加工与成品履约模式');
                    batchLineKind.set(line.id, purchase.kind);
                    const nextBatchQty = sum([batchLineQty.get(line.id) || 0, purchase.quantity]);
                    if (sum([...other.map(item => item.quantity), nextBatchQty]) > line.qty) fail('批准的生产分配总量超过订单条目数量');
                    batchLineQty.set(line.id, nextBatchQty);
                }
            }
            const label = members.length > 1
                ? `合并采购单 ${primary.groupCode || primary.code}（${members.length} 项）审批${p.decision === 'approved' ? '通过' : '退回'}：${note}`
                : `采购审批${p.decision === 'approved' ? '通过' : '退回'}：${note}`;
            for (const purchase of members) {
                if (fallbackByPurchase.get(purchase.id) && !purchase.reviewerIds.includes(ctx.actorId!)) purchase.reviewerIds = [...purchase.reviewerIds, ctx.actorId!];
                purchase.state = p.decision;
                purchase.decision = { actorId: ctx.actorId!, actor: ctx.actorName, at: ctx.now, decision: p.decision, note };
                if (!purchase.revisionHistory?.length) purchase.revisionHistory = [{ revision: 1, submittedAt: purchase.submittedAt || ctx.now, requesterId: purchase.requesterId, reviewerIds: [...purchase.reviewerIds], configVersions: { ...purchase.configVersions }, snapshot: purchaseSnapshot(purchase) }];
                else if (fallbackByPurchase.get(purchase.id) && !purchase.revisionHistory.at(-1)!.reviewerIds.includes(ctx.actorId!)) purchase.revisionHistory.at(-1)!.reviewerIds = [...purchase.revisionHistory.at(-1)!.reviewerIds, ctx.actorId!];
                purchase.revisionHistory.at(-1)!.decision = { ...purchase.decision };
                // An intermediate fabric process (e.g. weaving before dyeing) passes its output on and never becomes the shippable branch.
                if (p.decision === 'approved' && purchase.kind !== 'material' && !isFabricIntermediateProcessing(purchase) && !root.productions.some(job => job.sourcePurchaseId === purchase.id)) {
                    const order = get(root.orders, purchase.orderId, '来源订单'), line = get(root.orderLines, purchase.lineId, '来源条目');
                    const productionId = ctx.id();
                    root.productions.push({ id: productionId, sourcePurchaseId: purchase.id, code: 'FUL-' + purchase.code, orderId: order.id, lineId: line.id, order: order.code, name: purchase.description, factory: purchase.supplier, qty: purchase.quantity, due: purchase.due, pct: 0, img: line.img, col: 'cut', risk: '' });
                    productionFact(root, productionId);
                }
                if (purchase.id === primary.id) audit(root, ctx, 'procurement', purchase.id, label, { view: 'procurement', id: purchase.id }, [purchase.requesterId]);
                else audit(root, ctx, 'procurement', purchase.id, label);
            }
            return { id: primary.id, ids: members.map(item => item.id) };
        }
        case 'fulfillment.procurement.sendWarehouse': {
            const purchase = get(f.purchases, p.id, '采购');
            assertMistOrderApproved(root, purchase.orderId);
            if (purchase.state !== 'approved') fail('仅已批准采购可登记发往仓库', 'PRECONDITION');
            const finalSettlement = (root.payables?.settlements || []).find(s => s.purchaseId === purchase.id && s.final && (s.state === 'pending' || s.state === 'confirmed'));
            if (finalSettlement) fail(`该采购合同已提交或完成最终结算 ${finalSettlement.code}，请先撤回或冲回最终结算后再登记发仓`, 'PRECONDITION');
            if (!purchase.offlineSend || !purchase.supplierConfirmation) fail('请先登记批准合同线下发出和供应商确认');
            const warehouse = f.warehouses.find(row => row.id === p.warehouseId && row.active) || fail('请选择启用中的仓库');
            assertSupplierWarehouseAvailable(root, warehouse, ctx.now, '发往外协仓库关联供应商不存在');
            const quantity = qty(p.quantity, '发往仓库数量'), evidence = text(p.evidence, '发往仓库依据');
            const order = get(root.orders, purchase.orderId, '订单');
            const qtyProblem = garmentDeliveryQuantityProblem(order, purchase.kind, quantity, '发往仓库数量');
            if (qtyProblem) fail(qtyProblem);
            const allBranches = root.productions.filter(job => job.sourcePurchaseId === purchase.id);
            const production = allBranches.find(job => !job.closed);
            if (allBranches.length > 0 && !production) fail('该采购单关联的生产分支已关闭，不能继续发仓或收货', 'PRECONDITION');
            const completion = production && fulfillmentProductionFact(root, production.id)?.completion;
            if (production && (purchase.kind === 'processing' || purchase.domain === 'garment' && purchase.kind === 'finished')) requireProductionRelease(root, production, ctx);
            const limit = completion ? completion.quantity : purchase.quantity;
            const supplierDelivered = sum(f.receipts.filter(r => r.purchaseId === purchase.id && !r.reversed && r.destination === 'supplier').map(r => r.quantity));
            const factoryShipped = production ? sum(f.shipments.filter(s => s.state !== 'cancelled').flatMap(s => s.lines.filter(l => l.productionId === production.id).map(shipmentLineFactoryQuantity))) : 0;
            const warehouseBound = purchaseWarehouseBoundQuantity(root, purchase);
            const used = sum([Math.max(supplierDelivered, factoryShipped), warehouseBound]);
            if (sum([used, quantity]) > limit) fail(`发往仓库数量超过工厂可发余额（可用 ${Math.max(0, sum([limit, -used]))} ${purchase.unit}）`, 'PRECONDITION');
            if ((purchase.warehouseTransfers?.length || 0) >= 500) fail('该采购合同发往仓库记录已达上限（最多 500 条），请联系管理员处理', 'LIMIT_EXCEEDED');
            const id = ctx.id();
            (purchase.warehouseTransfers ||= []).push({ id, warehouseId: warehouse.id, quantity, evidence, at: ctx.now, actor: ctx.actorName, ...(ctx.actorId ? { actorId: ctx.actorId } : {}) });
            audit(root, ctx, 'procurement', purchase.id, `登记发往仓库 ${warehouse.name} ${quantity} ${purchase.unit}：${evidence}`, { view: 'procurement', id: purchase.id }, notificationOwners(root, 'procurement', purchase.id));
            return { id, purchaseId: purchase.id };
        }
        case 'fulfillment.procurement.receive': {
            const purchase = get(f.purchases, p.id, '采购');
            assertMistOrderApproved(root, purchase.orderId);
            if (purchase.state !== 'approved')
                fail('仅已批准采购可登记履约', 'PRECONDITION');
            const finalSettlement = (root.payables?.settlements || []).find(s => s.purchaseId === purchase.id && s.final && (s.state === 'pending' || s.state === 'confirmed'));
            if (finalSettlement) fail(`该采购合同已提交或完成最终结算 ${finalSettlement.code}，请先撤回或冲回最终结算后再登记收货`, 'PRECONDITION');
            if (!purchase.offlineSend || !purchase.supplierConfirmation) fail('请先登记批准合同线下发出和供应商确认');
            const allBranches = root.productions.filter(job => job.sourcePurchaseId === purchase.id);
            const production = allBranches.find(job => !job.closed);
            if (allBranches.length > 0 && !production) fail('该采购单关联的生产分支已关闭，不能继续发仓或收货', 'PRECONDITION');
            const completion = production && fulfillmentProductionFact(root, production.id)?.completion;
            const intermediate = isFabricIntermediateProcessing(purchase);
            if (production && (purchase.kind === 'processing' || purchase.domain === 'garment' && purchase.kind === 'finished')) requireProductionRelease(root, production, ctx);
            const quantity = qty(p.quantity, '实收数量', true), rejected = qty(p.rejected, '拒收数量', true), location = text(p.location, '实际收货地点'), date = day(p.date, '收货日期'), evidence = text(p.evidence, '交接依据'), fileIds = files(root, p.fileIds), contact = p.contact === undefined ? '' : text(p.contact, '现场联系人', false, 120);
            const order = get(root.orders, purchase.orderId, '订单');
            for (const [value,label] of [[quantity,'实收数量'],[rejected,'拒收数量']] as const) {
                const problem = garmentDeliveryQuantityProblem(order,purchase.kind,value,label);
                if (problem) fail(problem);
            }
            if (completion && sum([purchase.received, quantity]) > completion.quantity) fail('累计实收不能超过已登记的最终完工数量');
            if (sum([quantity, rejected]) <= 0) fail('实收与拒收数量至少有一项大于零');
            if (date > platformBusinessDate(ctx.now))
                fail('收货日期不得在未来');
            if (!['warehouse', 'supplier'].includes(p.destination))
                fail('收货路径无效');
            let factoryTransferId: string | undefined;
            let resolvedWarehouseId: string | undefined = p.warehouseId;
            if (p.factoryTransferId !== undefined) {
                if (p.destination !== 'warehouse') fail('工厂发仓在途记录仅用于入库收货');
                const transfer = (purchase.warehouseTransfers || []).find(row => row.id === p.factoryTransferId) || fail('工厂发仓在途记录不存在', 'NOT_FOUND');
                if (p.warehouseId !== undefined && p.warehouseId !== transfer.warehouseId) fail('收货仓库须与发仓在途目标仓库一致');
                resolvedWarehouseId = p.warehouseId ?? transfer.warehouseId;
                const already = sum(f.receipts.filter(r => r.purchaseId === purchase.id && !r.reversed && r.factoryTransferId === transfer.id).map(r => sum([r.quantity, r.rejected])));
                if (sum([already, quantity, rejected]) > transfer.quantity) fail(`收货数量超过该笔发仓在途剩余数量（剩余 ${Math.max(0, sum([transfer.quantity, -already]))} ${purchase.unit}）`, 'PRECONDITION');
                factoryTransferId = transfer.id;
            } else if (completion) {
                const supplierDelivered = sum(f.receipts.filter(r => r.purchaseId === purchase.id && !r.reversed && r.destination === 'supplier').map(r => r.quantity));
                const factoryShipped = production ? sum(f.shipments.filter(s => s.state !== 'cancelled').flatMap(s => s.lines.filter(l => l.productionId === production.id).map(shipmentLineFactoryQuantity))) : 0;
                const warehouseBound = purchaseWarehouseBoundQuantity(root, purchase);
                const used = p.destination === 'warehouse' ? sum([Math.max(supplierDelivered, factoryShipped), warehouseBound]) : sum([supplierDelivered, warehouseBound]);
                if (sum([used, quantity]) > completion.quantity) fail(p.destination === 'warehouse' ? '累计入库、发往仓库与直发数量不能超过最终完工数量' : '累计直发交付与发往仓库数量不能超过最终完工数量', 'PRECONDITION');
            }
            let materialDelivery: MaterialDeliveryLink | undefined;
            if (quantity > 0 && p.destination === 'supplier' && materialDeliveryRequired(root, purchase.id)) {
                materialDelivery = prepareMaterialDelivery(root, purchase.id, p.targetProductionId, quantity, ctx, p.targetPurchaseId);
                materialQualityProof(root, purchase, materialDelivery);
            } else if (p.targetProductionId !== undefined || p.targetPurchaseId !== undefined) fail('仅直送加工方时指定接收加工单');
            if (p.destination !== 'warehouse' && (p.warehouseId !== undefined || p.rolls !== undefined || p.dyeLot !== undefined)) fail('仅入我方仓库时登记仓库、缸号与码单');
            if (p.destination === 'warehouse' && quantity > 0 && !factoryTransferId && resolvedWarehouseId) {
                const targetWarehouse = f.warehouses.find(row => row.id === resolvedWarehouseId);
                if (targetWarehouse && targetWarehouse.active) assertSupplierWarehouseAvailable(root, targetWarehouse, ctx.now, '收货外协仓库关联供应商不存在');
            }
            const lot = p.destination === 'warehouse' && quantity > 0 ? receiptLot(root, resolvedWarehouseId !== undefined ? { ...p, warehouseId: resolvedWarehouseId } : p, quantity, purchase.unit) : undefined;
            // A processing return is the processed fabric itself, not the service description.
            const stockName = p.destination === 'warehouse' && quantity > 0
                ? (purchase.kind === 'processing' && !intermediate ? get(root.orderLines, purchase.lineId, '订单条目').name : purchase.description)
                : '';
            const isFinalFullReceipt = purchase.quantity > 0 && quantity > 0 && sum([purchase.received, quantity]) >= purchase.quantity;
            if (!isFinalFullReceipt && f.receipts.length >= 30000) fail('收货交付记录已达上限（最多 30000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
            if (p.destination === 'warehouse' && quantity > 0 && !isFinalFullReceipt) {
                assertStockMovementCapacity(root);
                if (f.stock.length >= 20000) fail('库存批次台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
                if (purchase.kind === 'material' && purchase.iqcRequired === true && f.qcTasks.length >= 20000) fail('质检任务台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
            }
            const id = ctx.id();
            f.receipts.push({ id, purchaseId: purchase.id, ...(factoryTransferId ? { factoryTransferId } : {}), quantity, rejected, destination: p.destination, location, date, evidence, fileIds, actor: ctx.actorName, createdAt: ctx.now, ...(materialDelivery ? { materialDelivery } : {}) });
            purchase.received = sum([purchase.received, quantity]);
            const branch = root.productions.find(job => job.sourcePurchaseId === purchase.id && !job.closed);
            if (branch && quantity > 0 && !completion) {
                productionFact(root, branch.id).revision++;
                branch.pct = Math.min(100, Math.round(purchase.received / purchase.quantity * 100));
                branch.col = 'qc';
                for (const task of f.qcTasks) if (task.kind === 'production' && task.source.kind === 'orderLine' && task.source.productionId === branch.id && task.state === 'reported') task.state = 'working';
            }
            if (p.destination === 'warehouse' && quantity > 0) {
                const stockId = ctx.id();
                // Material received into stock on a contract that requires incoming inspection waits for IQC before it can be used.
                const iqc = purchase.kind === 'material' && purchase.iqcRequired === true;
                // H8：委外加工回交入我方仓库的成品锁定到该生产分支终期 QC 通过为止；没有生产分支的前道加工不在此列（其产出交下一道工厂）。
                const branchQcHold = !iqc && purchase.kind === 'processing' && !!branch && !fulfillmentProductionQcPassed(root, branch);
                const held = iqc || branchQcHold;
                f.stock.push({ id: stockId, purchaseId: purchase.id, receiptId: id, orderId: purchase.orderId, lineId: purchase.lineId, name: stockName, unit: purchase.unit, quantity, available: held ? 0 : quantity, ...(held ? { locked: quantity, positions: [{ location, available: 0 }] } : {}), ...(branchQcHold ? { pendingBranchQc: true } : {}), ...lot, location, owner: '公司', createdAt: ctx.now });
                f.stockMovements.push({ id: ctx.id(), stockId, kind: 'receive', quantity, location, person: purchase.supplier, note: evidence, at: ctx.now, actor: ctx.actorName });
                if (iqc) {
                    const taskId = ctx.id();
                    f.qcTasks.push({ id: taskId, code: code('QC', f.qcTasks, ctx), source: { kind: 'orderLine', orderId: purchase.orderId, lineId: purchase.lineId }, domain: purchase.domain || order.type, kind: 'incoming', incoming: { receiptId: id, stockId, quantity, unit: purchase.unit, name: stockName }, factory: purchase.supplier, location, contact, due: platformBusinessDate(ctx.now), requestedBy: ctx.actorName, requesterId: ctx.actorId, assignee: '', state: 'pending', reportIds: [], createdAt: ctx.now });
                    audit(root, ctx, 'qc', taskId, `${purchase.code} 来料 ${quantity} ${purchase.unit} 待检验`, { view: 'qc-workbench', id: taskId });
                }
                if (branchQcHold) audit(root, ctx, 'procurement', purchase.id, `${purchase.code} 加工回交 ${quantity} ${purchase.unit} 待终期 QC，暂不可用`, { view: 'procurement', id: purchase.id }, notificationOwners(root, 'procurement', purchase.id));
            }
            audit(root,ctx,'procurement',purchase.id,`登记真实交付 ${quantity} ${purchase.unit}${purchase.received !== purchase.quantity ? ' · 数量差异待处理' : ''}`,{ view: 'orders/detail', id: purchase.orderId, orderLineId: purchase.lineId },notificationOwners(root,'procurement',purchase.id));
            return { id, purchaseId: purchase.id };
        }
        case 'fulfillment.procurement.receive.reverse': {
            const receipt = get(f.receipts, p.receiptId, '收货记录');
            const blocker = receiptReversalBlocker(root, receipt);
            if (blocker) fail(blocker, 'PRECONDITION');
            const purchase = get(f.purchases, receipt.purchaseId, '采购');
            const reason = text(p.reason, '冲回原因');
            let stockMovementId: string | undefined;
            if (receipt.destination === 'warehouse' && receipt.quantity > 0) {
                const stock = f.stock.find(row => row.receiptId === receipt.id && row.purchaseId === purchase.id)!;
                const iqcTask = f.qcTasks.find(t => t.kind === 'incoming' && t.incoming?.receiptId === receipt.id);
                if (iqcTask?.incoming) { iqcTask.incoming.releasedAt = ctx.now; iqcTask.state = 'reported'; }
                stock.available = 0;
                if (stock.locked !== undefined) stock.locked = 0;
                delete stock.pendingBranchQc;
                if (stock.onHand !== undefined) stock.onHand = 0;
                if (stock.positions) stock.positions = [];
                stockMovementId = ctx.id();
                // 纠错冲回白名单：误登记收货冲回即使库存流水已达上限也允许落账纠偏。
                f.stockMovements.push({ id: stockMovementId, stockId: stock.id, kind: 'reverse', quantity: receipt.quantity, location: receipt.location, person: purchase.supplier, note: `冲回误登记收货：${reason}`, at: ctx.now, actor: ctx.actorName });
            }
            receipt.reversed = { at: ctx.now, actor: ctx.actorName, reason, ...(stockMovementId ? { stockMovementId } : {}) };
            purchase.received = Math.max(0, sum([purchase.received, -receipt.quantity]));
            const branch = root.productions.find(job => job.sourcePurchaseId === purchase.id && !job.closed);
            if (branch) {
                productionFact(root, branch.id).revision++;
                branch.pct = purchase.quantity > 0 ? Math.min(100, Math.round(purchase.received / purchase.quantity * 100)) : 0;
                if (branch.col === 'qc' && branch.pct < 100) branch.col = branch.pct <= 0 ? 'cut' : 'sew';
            }
            audit(root, ctx, 'procurement', purchase.id, `冲回误登记交付 ${receipt.quantity} ${purchase.unit}：${reason}`, { view: 'procurement', id: purchase.id }, notificationOwners(root, 'procurement', purchase.id));
            return { id: receipt.id, purchaseId: purchase.id };
        }
        case 'fulfillment.procurement.rejectReceived': {
            const receipt = get(f.receipts, p.receiptId, '收货记录');
            const blocker = receiptRejectionBlocker(root, receipt);
            if (blocker) fail(blocker, 'PRECONDITION');
            const purchase = get(f.purchases, receipt.purchaseId, '采购');
            const quantity = qty(p.quantity, '转拒收数量'), location = text(p.location, '拒收货物位置'), evidence = text(p.evidence, '拒收依据');
            const problem = garmentDeliveryQuantityProblem(get(root.orders,purchase.orderId,'订单'),purchase.kind,quantity,'转拒收数量');
            if (problem) fail(problem);
            if (quantity > receipt.quantity) fail('转拒收数量超过本次合格实收数量');
            if (quantity < receipt.quantity && (receipt.postReceiptRejections?.length ?? 0) >= 200) fail('单笔收货分批转拒收记录已达上限（最多 200 条），请一次性转拒收或联系管理员', 'LIMIT_EXCEEDED');
            const stock = f.stock.find(row => row.receiptId === receipt.id && row.purchaseId === purchase.id)!;
            const unresolved=unresolvedCommercialLoanSource(root,stock);if(unresolved)fail(unresolved);
            if (quantity > stock.available) fail('本次收货的可用库存不足');
            if (quantity > freeQuantity(stock)) fail(`本次收货的未预留可用库存不足（可转拒收 ${Math.max(0, freeQuantity(stock))} ${stock.unit}，已预留 ${stockReservedQuantity(stock)} ${stock.unit}）`, 'PRECONDITION');
            const directBlocker = directFabricShipmentBlocker(root, purchase, quantity);
            if (directBlocker) fail(directBlocker, 'PRECONDITION');
            // 收货后转拒收属质量纠偏 / 退出可用库存路径，豁免库存流水容量上限以防死锁。
            const sourceLocation = removeAtPosition(stock, quantity, p.sourceLocation);
            if (stock.onHand !== undefined) stock.onHand = sum([stock.onHand, -quantity]);
            const id = ctx.id(), stockMovementId = ctx.id();
            // Rejected goods leave available inventory, but are not ordinary issues that can be returned into stock.
            f.stockMovements.push({ id: stockMovementId, stockId: stock.id, kind: 'reject', quantity, sourceLocation, location, person: purchase.supplier, note: evidence, at: ctx.now, actor: ctx.actorName });
            (receipt.postReceiptRejections ||= []).push({ id, quantity, previousQuantity: receipt.quantity, previousRejected: receipt.rejected, location, evidence, actor: ctx.actorName, at: ctx.now, stockMovementId });
            receipt.quantity = sum([receipt.quantity, -quantity]);
            receipt.rejected = sum([receipt.rejected, quantity]);
            purchase.received = sum([purchase.received, -quantity]);
            const branch = root.productions.find(job => job.sourcePurchaseId === purchase.id && !job.closed);
            if (branch) {
                productionFact(root, branch.id).revision++;
                branch.pct = Math.min(100, Math.round(purchase.received / purchase.quantity * 100));
                branch.col = 'qc';
                for (const task of f.qcTasks) if (task.kind === 'production' && task.source.kind === 'orderLine' && task.source.productionId === branch.id && task.state === 'reported') task.state = 'working';
            }
            audit(root,ctx,'procurement',purchase.id,`收货后转为拒收 ${quantity} ${purchase.unit} · ${evidence}`,{ view: 'procurement', id: purchase.id },notificationOwners(root,'procurement',purchase.id));
            return { id, purchaseId: purchase.id };
        }
        case 'fulfillment.procurement.return': {
            const receipt = get(f.receipts, p.receiptId, '收货记录');
            if (receipt.reversed) fail('该收货记录已冲回', 'PRECONDITION');
            const purchase = get(f.purchases, receipt.purchaseId, '采购');
            if (purchase.state !== 'approved') fail('仅已批准采购可登记退换', 'PRECONDITION');
            const finalSettlement = (root.payables?.settlements || []).find(s => s.purchaseId === purchase.id && s.final && (s.state === 'pending' || s.state === 'confirmed'));
            if (finalSettlement) fail(`该采购合同已提交或完成最终结算 ${finalSettlement.code}，请先撤回或冲回最终结算后再登记退换`, 'PRECONDITION');
            const quantity = qty(p.quantity, '退换数量'), date = day(p.date, '退换日期'), evidence = text(p.evidence, '退换依据');
            const problem = garmentDeliveryQuantityProblem(get(root.orders,purchase.orderId,'订单'),purchase.kind,quantity,'退换数量');
            if (problem) fail(problem);
            if (!['replace', 'noReplace'].includes(p.disposition)) fail('请选择供应商补发或不再补发');
            if (date > platformBusinessDate(ctx.now)) fail('退换日期不得在未来');
            if (date < receipt.date) fail('退换日期不能早于收货日期');
            const left = sum([receipt.rejected, -receiptReturnedQuantity(receipt)]);
            if (quantity > left) fail(`该次收货拒收 ${receipt.rejected} ${purchase.unit}，尚可登记退换 ${left} ${purchase.unit}`);
            if (quantity < left && (receipt.returns?.length ?? 0) >= 200) fail('单笔收货分批退换记录已达上限（最多 200 条），请一次性退清或联系管理员', 'LIMIT_EXCEEDED');
            const optMoney = (v: unknown, label: string) => {
                if (v === undefined || v === null || v === '' || v === 0) return undefined;
                if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e9) return fail(`${label}须为不小于零的金额，最多两位小数`);
                try {
                    return mistMoneyMinor(v) / 100;
                } catch {
                    return fail(`${label}须为不小于零的金额，最多两位小数`);
                }
            };
            const returnNo = typeof p.returnNo === 'string' && p.returnNo.trim() ? p.returnNo.trim().slice(0, 80) : undefined;
            const freight = optMoney(p.freight, '退货运费'), deduction = optMoney(p.deduction, '扣款金额');
            if (freight && p.freightBy !== 'supplier' && p.freightBy !== 'us') fail('请选择退货运费由谁承担');
            const id = ctx.id();
            (receipt.returns ||= []).push({ id, quantity, disposition: p.disposition, date, evidence, ...(returnNo ? { returnNo } : {}), ...(freight ? { freight, freightBy: p.freightBy } : {}), ...(deduction ? { deduction } : {}), actor: ctx.actorName, at: ctx.now });
            const money = [freight ? `运费 ${freight} ${purchase.currency}（${p.freightBy === 'supplier' ? '供应商承担' : '我方承担'}）` : '', deduction ? `扣款 ${deduction} ${purchase.currency}` : ''].filter(Boolean).join(' · ');
            audit(root,ctx,'procurement',purchase.id,`拒收货物退回供应商 ${quantity} ${purchase.unit}${returnNo ? ` · 退货单 ${returnNo}` : ''} · ${p.disposition === 'replace' ? '供应商补发，补货另行收货' : '不再补发，按实收结算'}${money ? ' · ' + money : ''} · ${evidence}`,{ view: 'orders/detail', id: purchase.orderId, orderLineId: purchase.lineId },notificationOwners(root,'procurement',purchase.id));
            return { id, purchaseId: purchase.id };
        }
        case 'fulfillment.procurement.return.reverse': {
            const receipt = get(f.receipts, p.receiptId, '收货记录');
            if (receipt.reversed) fail('该收货记录已冲回', 'PRECONDITION');
            const purchase = get(f.purchases, receipt.purchaseId, '采购');
            if (purchase.state !== 'approved') fail('仅已批准采购可冲回退换', 'PRECONDITION');
            const row = (receipt.returns || []).find(r => r.id === p.returnId) || fail('退换记录不存在', 'NOT_FOUND');
            if (row.reversed) fail('该退换记录已冲回', 'PRECONDITION');
            const reason = text(p.reason, '冲回原因');
            assertMaterialReturnReversal(root, receipt.id, row.id);
            const carriedBy = (root.payables?.settlements || []).find(s => (s.state === 'pending' || s.state === 'confirmed') && s.disputes.some(d => d.returnId === row.id));
            if (carriedBy) fail(`该退货扣款已带入结算 ${carriedBy.code}，请先撤回或退回该结算`, 'PRECONDITION');
            const finalSettlement = (root.payables?.settlements || []).find(s => s.purchaseId === purchase.id && s.final && (s.state === 'pending' || s.state === 'confirmed'));
            if (finalSettlement) fail(`该采购合同已提交或完成最终结算 ${finalSettlement.code}，请先撤回或冲回最终结算后再冲回退换`, 'PRECONDITION');
            row.reversed = { at: ctx.now, actor: ctx.actorName, reason };
            audit(root,ctx,'procurement',purchase.id,`冲回退换登记 ${row.quantity} ${purchase.unit}：${reason}`,{ view: 'orders/detail', id: purchase.orderId, orderLineId: purchase.lineId },notificationOwners(root,'procurement',purchase.id));
            return { id: row.id, purchaseId: purchase.id };
        }
        case 'fulfillment.inventory.move': {
            const stock = get(f.stock, p.id, '库存批次');
            const unresolved=unresolvedCommercialLoanSource(root,stock);if(unresolved&&p.kind!=='return')fail(unresolved);
            if(stock.sourceKind==='claimReturn')fail('退回隔离库存仅可按案件实际处置，不能通用出库、退回或移位');
            if (!['issue', 'return', 'move'].includes(p.kind))
                fail('库存操作无效');
            if (p.kind !== 'return') assertStockMovementCapacity(root);
            // A move takes the whole position unless a partial quantity is given.
            let quantity = p.kind === 'move' ? (p.quantity === undefined || p.quantity === null || p.quantity === '' ? 0 : qty(p.quantity)) : qty(p.quantity);
            const location = text(p.location, '实际地点'), person = text(p.person, '接收/交付方'), note = text(p.note, '交接依据');
            const sourcePurchaseId = stock.purchaseId || '';
            const linkedMaterial = !!root.orders.find(order => order.id === stock.orderId)?.governance?.contract.internalSupply || materialDeliveryRequired(root, sourcePurchaseId);
            let materialDelivery: MaterialDeliveryLink | undefined;
            if (linkedMaterial) assertMaterialSender(root, sourcePurchaseId, ctx);
            if (p.kind === 'issue' && linkedMaterial) {
                materialDelivery = prepareMaterialDelivery(root, sourcePurchaseId, p.targetProductionId, quantity, ctx, p.targetPurchaseId);
                materialQualityProof(root, get(f.purchases, sourcePurchaseId, '来源采购'), materialDelivery);
            } else if (p.targetProductionId !== undefined || p.targetPurchaseId !== undefined) fail('仅发料出库时指定接收加工单');
            let issue: FulfillmentStockMovement | undefined;
            let quarantinedQuantity = 0;
            if (p.kind === 'return') {
                issue = get(f.stockMovements, p.issueId, '原出库');
                if (issue.stockId !== stock.id || issue.kind !== 'issue')
                    fail('退回须关联原批次出库');
                if (issue.shipmentLink || issue.shipmentCorrectionHold) fail('该出库已关联出运；出运前请先解除关联，已出运请按售后流程处理');
                const returned = sum(f.stockMovements.filter(m => m.issueId === issue!.id).map(m => m.quantity));
                if (quantity > sum([issue.quantity, -returned]))
                    fail('退回超过原出库未还量');
                if (issue.materialDelivery?.receivingChecks?.length) {
                    const checked = issue.materialDelivery.receivingChecks.reduce((n, check) => n + Number(check.acceptedQuantity) + Number(check.rejectedQuantity), 0);
                    if (quantity > sum([checked, -returned])) fail('尚未点收的物料不能登记退回');
                    const rejected = sum(issue.materialDelivery.receivingChecks.map(check => Number(check.rejectedQuantity)));
                    const rejectedReturned = Number(materialIssueReturnTotals(root, issue.id).rejectedReturned);
                    quarantinedQuantity = Math.min(quantity, Math.max(0, sum([rejected, -rejectedReturned])));
                }
            }
            else if (quantity > stock.available)
                fail('库存可用量不足');
            let sourceLocation: string | undefined;
            const assertActiveWarehouseForMove = (warehouseId: string | undefined, message: string) => {
                if (!warehouseId) return;
                const wh = (f.warehouses || []).find(w => w.id === warehouseId);
                if (!wh || !wh.active) fail(message, 'PRECONDITION');
            };
            if (p.kind === 'return') {
                const dstWhId = positionWarehouseId(root, stock, location);
                const originWhId = issue?.sourceLocation ? positionWarehouseId(root, stock, issue.sourceLocation) : stock.warehouseId;
                if (originWhId !== dstWhId) fail('退回入库仅限回到原出库仓库，跨仓请先退回原仓后再走调拨单', 'PRECONDITION');
                assertActiveWarehouseForMove(dstWhId, '目标库位所属仓库已停用或不存在，不能退回入库');
                if (quantity > quarantinedQuantity) addAtPosition(stock, sum([quantity, -quarantinedQuantity]), location);
                if (quarantinedQuantity) stock.locked = sum([stock.locked || 0, quarantinedQuantity]);
                if (stock.onHand !== undefined) stock.onHand = sum([stock.onHand, quantity]);
            }
            else {
                const position = sourcePosition(stock, p.sourceLocation);
                if (p.kind === 'move') {
                    const srcWhId = positionWarehouseId(root, stock, position.location);
                    const dstParsed = stripWarehousePrefix(root, location);
                    const dstWhId = dstParsed.warehouseId ?? stock.warehouseId;
                    if (srcWhId !== dstWhId) fail('普通移位仅限同一仓库内库位调整，跨仓请使用库存调拨单', 'PRECONDITION');
                    assertActiveWarehouseForMove(dstWhId, '目标库位所属仓库已停用或不存在，不能移入');
                }
                if (p.kind === 'move' && !quantity) quantity = position.available;
                if (p.kind === 'move' && position.location === location) fail('移入位置与原位置相同');
                if (quantity > position.available) fail('所选位置的可用数量不足');
                if (p.kind === 'issue') consumeReservations(stock, quantity, materialDelivery ? { orderId: materialDelivery.orderId, lineId: materialDelivery.lineId } : undefined);
                sourceLocation = removeAtPosition(stock, quantity, position.location);
                if (p.kind === 'move') addAtPosition(stock, quantity, location);
                if (p.kind === 'issue' && stock.onHand !== undefined) stock.onHand = sum([stock.onHand, -quantity]);
            }
            const id = ctx.id();
            f.stockMovements.push({ id, stockId: stock.id, kind: p.kind, quantity, location, person, note, at: ctx.now, actor: ctx.actorName, ...(sourceLocation === undefined ? {} : { sourceLocation }), ...(issue ? { issueId: issue.id } : {}), ...(issue?.materialDelivery?.receivingChecks?.length ? { quarantinedQuantity } : {}), ...(materialDelivery ? { materialDelivery } : {}) });
            audit(root, ctx, 'inventory', stock.id, '登记实际库存交接');
            return { id };
        }
        case 'fulfillment.inventory.shipment.link': {
            const issue = get(f.stockMovements, p.issueId, '出库记录');
            if (issue.shipmentLink) fail('请选择尚未关联出运的普通出库');
            if (!issue.shipmentCorrectionHold && (issue.shipmentLinkHistory?.length ?? 0) >= 100) fail('单条出库记录出运关联历史已达上限（最多 100 条），请联系管理员处理', 'LIMIT_EXCEEDED');
            const { stock, branch, shipment } = shipmentForIssue(root, issue, p.shipmentId, !!issue.shipmentCorrectionHold);
            issue.shipmentLink = { shipmentId: shipment.id, productionId: branch.id, evidence: text(p.evidence, '核对依据'), actor: ctx.actorName, at: ctx.now };
            // Preserve the first version's pending-correction evidence before clearing its hold.
            const previous = issue.shipmentLinkHistory?.at(-1);
            if (issue.shipmentCorrectionHold && previous && !previous.correctionEvidence) previous.correctionEvidence = issue.shipmentCorrectionHold.reason;
            delete issue.shipmentCorrectionHold;
            audit(root,ctx,'inventory',stock.id,`关联出运 ${shipment.code}`,{ view: 'shipments', id: shipment.id },notificationOwners(root,'inventory',stock.id));
            return { id: issue.id };
        }
        case 'fulfillment.inventory.shipment.unlink': {
            const issue = get(f.stockMovements, p.issueId, '出库记录'), link = issue.shipmentLink;
            if (issue.kind !== 'issue' || !link) fail('出库尚未关联出运');
            const shipment = get(f.shipments, link!.shipmentId, '出运');
            if (shipment.state === 'departed' || shipment.state === 'cancelled') fail('已出运或已取消的关联不能解除');
            const reason = text(p.reason, '解除原因');
            (issue.shipmentLinkHistory ||= []).push({ ...link!, unlinkedAt: ctx.now, unlinkedBy: ctx.actorName, unlinkReason: reason });
            delete issue.shipmentLink;
            audit(root, ctx, 'inventory', issue.stockId, `解除出运 ${shipment.code} 关联：${reason}`);
            return { id: issue.id };
        }
        case 'fulfillment.inventory.shipment.correct': {
            const issue = get(f.stockMovements, p.issueId, '出库记录'), link = issue.shipmentLink;
            if (issue.kind !== 'issue' || !link) fail('出库尚未关联出运');
            const old = get(f.shipments, link!.shipmentId, '原出运');
            if (old.state !== 'departed') fail('仅已离港的关联使用更正');
            const reason = text(p.reason, '更正原因'), evidence = text(p.evidence, '核对依据');
            const destination = p.shipmentId ? shipmentForIssue(root, issue, p.shipmentId, true) : undefined;
            (issue.shipmentLinkHistory ||= []).push({ ...link!, unlinkedAt: ctx.now, unlinkedBy: ctx.actorName, unlinkReason: reason, correctionEvidence:evidence, ...(destination?{correctedShipmentId:destination.shipment.id}:{}) });
            if (destination) {
                issue.shipmentLink = { shipmentId: destination.shipment.id, productionId: destination.branch.id, evidence, actor: ctx.actorName, at: ctx.now };
                delete issue.shipmentCorrectionHold;
            } else {
                delete issue.shipmentLink;
                issue.shipmentCorrectionHold = { at: ctx.now, actor: ctx.actorName, reason: `${reason} · ${evidence}` };
            }
            audit(root, ctx, 'inventory', issue.stockId, `更正已离港关联 ${old.code}${destination ? ` → ${destination.shipment.code}` : ' → 待核对'}：${reason}`);
            return { id: issue.id };
        }
        case 'fulfillment.inventory.quarantine.request': {
            const returned = get(f.stockMovements, p.returnId, '隔离退回记录');
            const stock = get(f.stock, returned.stockId, '库存批次');
            if (returned.kind !== 'return' || !returned.quarantinedQuantity || returned.quarantineDisposition || (stock.locked || 0) < returned.quarantinedQuantity) fail('没有待复检的隔离退回');
            if (returned.quarantineTaskId || f.qcTasks.some(task => task.kind === 'quarantine' && task.quarantine?.returnId === returned.id)) fail('该退回已有复检任务');
            const order = get(root.orders, stock.orderId, '来源订单'), id = ctx.id();
            const due = day(p.due, '预计检查日');
            if (f.qcTasks.length >= 20000) fail('质检任务台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
            f.qcTasks.push({ id, code: code('QC', f.qcTasks, ctx), source: { kind:'orderLine', orderId:stock.orderId, lineId:stock.lineId }, domain: order.type, kind:'quarantine', quarantine:{ returnId:returned.id, stockId:stock.id, quantity:returned.quarantinedQuantity!, unit:stock.unit, name:stock.name }, factory:'仓库', location:returned.location, contact:returned.person, due, requestedBy:ctx.actorName, requesterId:ctx.actorId, assignee:'', state:'pending', reportIds:[], createdAt:ctx.now });
            returned.quarantineTaskId = id;
            audit(root,ctx,'qc',id,'隔离料已送复检',{view:'qc-workbench',id});
            return { id };
        }
        case 'fulfillment.inventory.quarantine.dispose': {
            const returned = get(f.stockMovements, p.returnId, '隔离退回记录'), stock = get(f.stock, returned.stockId, '库存批次');
            if (returned.kind !== 'return' || !returned.quarantinedQuantity || returned.quarantineDisposition) fail('隔离料已处置或不存在');
            const task = f.qcTasks.find(task => task.kind === 'quarantine' && task.quarantine?.returnId === returned.id);
            const report = task && f.qcReports.find(item => item.id === task.reportIds.at(-1));
            if (!['release','supplierReturn','scrap'].includes(p.decision) || !task || returned.quarantineTaskId !== task.id || !report || report.taskId !== task.id) fail('请先完成本批隔离料复检');
            if (p.decision === 'release' && task!.state === 'awaiting_business') fail('隔离料有保留通过，须先由业务确认接受后再恢复可用');
            const releaseAllowed = task!.state === 'reported' && (report!.result === 'pass' || (report!.result === 'conditional' && task!.businessContinued?.reportId === report!.id));
            if (p.decision === 'release' ? !releaseAllowed : task!.state !== 'blocked' || report!.result !== 'reject') fail(p.decision === 'release' ? '请先完成本批隔离料复检并确认通过' : '退供应商或报废须有本批最新的不合格复检报告');
            if (task!.quarantine?.stockId !== stock.id || task!.quarantine!.quantity !== returned.quarantinedQuantity || (stock.locked || 0) < returned.quarantinedQuantity!) fail('隔离库存不一致');
            const evidence = text(p.evidence, '处置依据'), movementId = ctx.id(), quantity = returned.quarantinedQuantity!;
            const purchase = p.decision === 'supplierReturn' ? get(f.purchases, stock.purchaseId || '', '来源采购') : undefined;
            if (p.decision !== 'release' && stock.onHand !== undefined && stock.onHand < quantity) fail('隔离库存现存数量不一致');
            // 隔离料释放 / 退供应商 / 报废属终态清理与释放路径，豁免库存流水容量上限，避免满载后隔离库存永久死锁。
            stock.locked = sum([stock.locked || 0, -quantity]);
            if (p.decision === 'release') addAtPosition(stock, quantity, returned.location);
            else if (stock.onHand !== undefined) stock.onHand = sum([stock.onHand, -quantity]);
            f.stockMovements.push({id:movementId,stockId:stock.id,kind:p.decision==='release'?'unlock':p.decision==='scrap'?'scrap':'reject',quantity,location:returned.location,person:purchase?.supplier || ctx.actorName,note:evidence,at:ctx.now,actor:ctx.actorName,quarantineReturnId:returned.id});
            returned.quarantineDisposition = {decision:p.decision,taskId:task!.id,reportId:report!.id,movementId,evidence,actor:ctx.actorName,at:ctx.now};
            task!.quarantine!.disposedAt = ctx.now;
            // The failed report remains intact, but a physically disposed batch is no longer awaiting QC work.
            task!.state = 'reported';
            audit(root,ctx,'inventory',stock.id, p.decision==='release'?'隔离料复检通过后恢复可用':p.decision==='scrap'?'不合格隔离料已报废':'不合格隔离料已退供应商');
            return { id:movementId, stockId:stock.id };
        }
        case 'fulfillment.inventory.quarantine.recovery': {
            const row=get(f.stockMovements,p.returnId,'隔离退回'),d=row.quarantineDisposition;
            if(!d||d.decision==='release')fail('仅已退供或报废批次可决定追偿');
            if(d!.recoveryDecision||d!.noRecoveryDecision)fail('该批次已有追偿或不追偿决定');
            if((d!.recoveryHistory?.length??0)>=100)fail('该隔离批次追偿决定变更历史已达上限（最多 100 条），请联系管理员处理','LIMIT_EXCEEDED');
            if(!ctx.actorId)fail('缺少负责人');
            const stock=get(f.stock,row.stockId,'库存'),purchase=get(f.purchases,stock.purchaseId||'','来源采购');
            if(typeof p.amount!=='number'||!Number.isFinite(p.amount))fail('追偿金额必须是数字');
            let amountMinor=0;try{amountMinor=mistMoneyMinor(p.amount);}catch{fail('追偿金额最多两位小数');}
            if(amountMinor<=0)fail('追偿金额必须大于零');
            const reason=text(p.reason,'追偿依据');
            d!.recoveryDecision={id:ctx.id(),actorId:ctx.actorId!,actor:ctx.actorName,at:ctx.now,amount:amountMinor/100,currency:purchase.currency,reason};
            audit(root,ctx,'inventory',row.stockId,'负责人确认隔离料追偿');return {id:row.id};
        }
        case 'fulfillment.inventory.quarantine.recovery.revoke': {
            const row=get(f.stockMovements,p.returnId,'隔离退回'),d=row.quarantineDisposition,decision=d?.recoveryDecision;
            if(!d||!decision)fail('没有有效的追偿决定');
            if((root.payables?.settlements||[]).some(s=>(s.state==='pending'||s.state==='confirmed')&&s.disputes.some(x=>x.quarantineRecoveryId===decision!.id)))fail('追偿已带入结算，请先撤回或退回结算');
            if(d!.financeReviews?.some(r=>!r.reversed))fail('请先撤回对应财务核对');
            const reason=text(p.reason,'撤回原因');
            (d!.recoveryHistory ||= []).push({...decision!,revokedAt:ctx.now,revokedBy:ctx.actorName,revokeReason:reason});
            delete d!.recoveryDecision;audit(root,ctx,'inventory',row.stockId,'撤回隔离料追偿决定');return {id:row.id};
        }
        case 'fulfillment.inventory.quarantine.noRecovery': {
            const row=get(f.stockMovements,p.returnId,'隔离退回'),d=row.quarantineDisposition;
            if(!d||d.decision==='release')fail('仅已退供或报废批次可决定不追偿');
            if(d!.recoveryDecision)fail('该批次已有追偿决定');
            if(d!.noRecoveryDecision)fail('该批次已有不追偿决定');
            if((d!.noRecoveryHistory?.length??0)>=100)fail('该隔离批次不追偿决定变更历史已达上限（最多 100 条），请联系管理员处理','LIMIT_EXCEEDED');
            if(!ctx.actorId)fail('缺少负责人');
            d!.noRecoveryDecision={actorId:ctx.actorId!,actor:ctx.actorName,at:ctx.now,evidence:text(p.evidence,'不追偿决定依据')};
            audit(root,ctx,'inventory',row.stockId,'负责人确认隔离料不追偿');return {id:row.id};
        }
        case 'fulfillment.inventory.quarantine.noRecovery.revoke': {
            const row=get(f.stockMovements,p.returnId,'隔离退回'),d=row.quarantineDisposition,decision=d?.noRecoveryDecision;
            if(!d||!decision)fail('没有有效的不追偿决定');
            if(d!.financeReviews?.some(r=>!r.reversed))fail('请先撤回对应财务核对');
            const reason=text(p.reason,'撤回原因');
            (d!.noRecoveryHistory ||= []).push({...decision!,revokedAt:ctx.now,revokedBy:ctx.actorName,reason});
            delete d!.noRecoveryDecision;audit(root,ctx,'inventory',row.stockId,'撤回不追偿决定');return {id:row.id};
        }
        case 'fulfillment.shipments.sourceTerms': {
            const order = get(root.orders, p.orderId, '订单');
            assertMistOrderOpen(root, order.id);
            const domesticOrder = isDomesticOrder(order);
            if (f.shipments.some(s => s.lines.some(l => l.orderId === order.id) && s.state !== 'cancelled'))
                fail('已有有效出运，合同收货条款不能覆盖');
            const rawMode = domesticOrder && (p.mode === undefined || p.mode === '') ? 'domestic' : p.mode;
            if (typeof p.partialAllowed !== 'boolean' || !(domesticOrder ? ['sea', 'air', 'land', 'domestic'] : ['sea', 'air']).includes(rawMode))
                fail(domesticOrder ? '请明确分批与交付方式' : '请明确分批与运输条款');
            if (p.partialScope !== undefined && (p.partialAllowed || !['line', 'order'].includes(p.partialScope)))
                fail('分批限制范围无效');
            if (p.consigneePerShipment !== undefined && typeof p.consigneePerShipment !== 'boolean')
                fail('每票独立收货方选项无效');
            const row: FulfillmentShippingTerms = { orderId: order.id, consignee: text(p.consignee, '合同收货方'), ...(p.consigneePerShipment ? { consigneePerShipment: true } : {}), partialAllowed: p.partialAllowed, ...(!p.partialAllowed && p.partialScope ? { partialScope: p.partialScope } : {}), mode: rawMode, confirmedAt: day(p.confirmedAt, '条款确认日'), evidence: text(p.evidence, domesticOrder ? '合同 / 订单依据' : '合同/信用证确认依据') };
            if (row.confirmedAt > platformBusinessDate(ctx.now))
                fail('条款确认日期不能在未来');
            const old = f.shippingTerms.find(t => t.orderId === order.id);
            if (old) {
                Object.assign(old, row);
                if (!row.partialScope) delete old.partialScope;
                if (!row.consigneePerShipment) delete old.consigneePerShipment;
            } else
                f.shippingTerms.push(row);
            audit(root, ctx, 'order', order.id, '登记已核实合同收货与分批条款');
            return { id: order.id };
        }
        case 'fulfillment.shipments.save': {
            if (!Array.isArray(p.lines) || !p.lines.length)
                fail('请选准确订单条目');
            if (p.lines.length > 200)
                fail('单票出运最多包含 200 条明细');
            for (const line of p.lines as unknown[]) {
                if (!line || typeof line !== 'object' || Array.isArray(line)) fail('出运明细格式无效');
                const rawSources = (line as { sources?: unknown }).sources;
                if (rawSources !== undefined && (!Array.isArray(rawSources) || rawSources.some(src => !src || typeof src !== 'object' || Array.isArray(src)))) {
                    fail('出运发货来源格式无效');
                }
            }
            if(p.lines.some((line:ShipmentLine)=>get(root.orders,line.orderId,'订单').governance?.contract.kind==='internal'))fail('内部订单请登记库存交接');
            const scopeConflict = shipmentTradeScopeConflict(root, p.lines.map((line: ShipmentLine) => line.orderId));
            if (scopeConflict) fail(scopeConflict);
            if(new Set(p.lines.map((line:ShipmentLine)=>!!get(root.orders,line.orderId,'订单').replacementSource)).size>1)fail('补发货物与销售货物请分开出运');
            const old = p.id ? get(f.shipments, p.id, '出运') : undefined;
            if (!old && f.shipments.length >= 10000) fail('出运台账已达上限（最多 10000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
            if (old)
                requireEditableShipment(old);
            const explicitHandoff = p.handoff !== undefined;
            if (explicitHandoff) {
                if (!p.handoff || typeof p.handoff !== 'object' || p.handoff.scope !== true || p.handoff.terms !== true || p.handoff.payment !== true)
                    fail('请完成本票拟发范围、收货贸易条款与收款条件核对');
            } else {
                if (old?.handoff) fail('按票交接的出运修改后须重新核对本票交接事项');
                if (p.lines.some((l: any) => l?.sources !== undefined)) fail('明确发货来源的出运须完成本票交接核对');
            }
            const first = get(root.orders, p.lines[0].orderId, '订单'), firstTerms = f.shippingTerms.find(t => t.orderId === first.id);
            const domestic = isDomesticOrder(first);
            if (old && isDomesticShipment(root, old) !== domestic)
                fail('已有出运不能在出口与纯内销之间切换贸易类型', 'PRECONDITION');
            if (!firstTerms)
                fail('请先在来源订单登记合同收货方与分批条款');
            const shipmentConsignee = text(p.consignee, '收货方');
            const resolvedMode = domestic && (p.mode === undefined || p.mode === '') ? firstTerms!.mode : p.mode;
            if (resolvedMode !== firstTerms!.mode || (!firstTerms!.consigneePerShipment && shipmentConsignee !== firstTerms!.consignee))
                fail(domestic ? '收货方或交付方式与来源合同不符' : '收货方或运输方式与来源合同不符');
            const lines: ShipmentLine[] = p.lines.map((l: any) => {
                source(root, { kind: 'orderLine', orderId: l.orderId, lineId: l.lineId, productionId: l.productionId });
                const order = assertMistOrderApproved(root, l.orderId), line = get(root.orderLines, l.lineId, '条目'), branches = root.productions.filter(job => job.lineId === line.id && !job.closed);
                assertOrderLineOpen(line);
                const productionId = l.productionId || (branches.length === 1 ? branches[0].id : undefined);
                if (!productionId && directFabricFinishedCapacity(root, line.id) <= 0)
                    fail('请先建立并选择准确生产分支');
                if (order.customerId !== first.customerId || order.type !== first.type)
                    fail('不同客户或业务域不能合票');
                const terms = f.shippingTerms.find(t => t.orderId === order.id);
                if (!terms || terms.mode !== firstTerms!.mode || (!terms.consigneePerShipment && terms.consignee !== shipmentConsignee))
                    fail('合票条目的合同收货方或运输方式不同');
                if (!explicitHandoff && !order.handoffAt)
                    fail('订单尚未完成履约交接');
                const quantity = qty(l.quantity);
                const requiresIntegerQty = order.type === 'garment' || !['米', '码', '公斤'].includes(line.unit);
                if (requiresIntegerQty && !Number.isInteger(quantity))
                    fail(`条目「${line.style}」按${line.unit}计，出运数量须为整数`);
                let sources: ShipmentLineSource[] | undefined;
                if (explicitHandoff) {
                    if (!Array.isArray(l.sources) || !l.sources.length || l.sources.length > 100) fail('请明确本行发货来源分配');
                    const seen = new Set<string>();
                    sources = (l.sources as any[]).map(raw => {
                        if (!raw || typeof raw !== 'object') fail('发货来源格式无效');
                        const q = qty(raw.quantity, '来源分配数量');
                        if (requiresIntegerQty && !Number.isInteger(q))
                            fail(`条目「${line.style}」按${line.unit}计，来源分配数量须为整数`);
                        if (raw.kind === 'factory') {
                            if (!productionId) fail('成品采购无生产分支时请从仓库批次发货');
                            if (seen.has('factory')) fail('同一行工厂直发来源不能重复');
                            seen.add('factory');
                            return { kind: 'factory' as const, quantity: q };
                        }
                        if (raw.kind === 'warehouse') {
                            const stockId = text(raw.stockId, '仓库库存批次');
                            if (seen.has('warehouse:' + stockId)) fail('同一库存批次在本行不能重复分配');
                            seen.add('warehouse:' + stockId);
                            return { kind: 'warehouse' as const, stockId, quantity: q };
                        }
                        return fail('发货来源类型无效');
                    });
                    if (sum(sources.map(src => src.quantity)) !== quantity) fail('来源分配数量合计必须等于本行计划数量');
                }
                const factoryConfirmedAt = day(l.factoryConfirmedAt, '工厂可出运确认日');
                if (factoryConfirmedAt > platformBusinessDate(ctx.now))
                    fail('工厂确认日期不得在未来');
                const allocation: ShipmentLine = { lineId: line.id, orderId: order.id, ...(productionId ? { productionId } : {}), quantity, factoryConfirmedAt, ...(sources ? { sources } : {}) };
                checkPhysicalReservation(root, allocation, old?.id);
                return allocation;
            });
            if (new Set(lines.map(l => `${l.lineId}:${l.productionId || ''}`)).size !== lines.length)
                fail('同一来源不可重复添加');
            for (const orderId of new Set(lines.map(l => l.orderId))) {
                const terms = f.shippingTerms.find(t => t.orderId === orderId)!;
                if (!terms.partialAllowed && terms.partialScope === 'order') {
                    const openLines = root.orderLines.filter(line => line.orderId === orderId && !isLineClosed(line));
                    if (f.shipments.some(s => s.id !== old?.id && s.state !== 'cancelled' && s.lines.some(l => l.orderId === orderId)))
                        fail('来源合同禁止整单分批，已有其他有效出运');
                    if (openLines.some(line => !lines.some(l => l.lineId === line.id)))
                        fail('来源合同禁止整单分批，须一票覆盖全部未结案订单条目');
                }
            }
            for (const lineId of new Set(lines.map(l => l.lineId))) {
                const sourceLine = get(root.orderLines, lineId, '来源条目'), terms = f.shippingTerms.find(t => t.orderId === sourceLine.orderId)!;
                const total = sum(lines.filter(l => l.lineId === lineId).map(l => l.quantity)), reserved = sum(f.shipments.filter(s => s.id !== old?.id && s.state !== 'cancelled').flatMap(s => s.lines.filter(l => l.lineId === lineId).map(l => l.quantity)));
                const branches = root.productions.filter(branch => branch.lineId === lineId && !branch.closed);
                assertShipmentWithinTolerance(sourceLine, (root.orders.find(o => o.id === sourceLine.orderId) as any)?.governance?.contract, sum([total, reserved]));
                if (!terms.partialAllowed) {
                    const finalTotal = branches.length
                        ? sum(branches.map(branch => physicalCapacity(root, { orderId: branch.orderId, lineId, productionId: branch.id, quantity: 0, factoryConfirmedAt: '' })))
                        : directFabricFinishedCapacity(root, lineId);
                    if (reserved > 0 || total !== finalTotal) fail(terms.partialScope === 'order' ? '来源合同禁止整单分批，须一票覆盖全部条目最终已确认数量' : '来源合同禁止分批，须一票覆盖整条最终已确认数量');
                }
            }
            if (!(domestic ? ['sea', 'air', 'land', 'domestic'] : ['sea', 'air']).includes(resolvedMode))
                fail(domestic ? '国内交付方式无效' : '运输方式仅支持海运或空运');
            const id = old?.id || ctx.id();
            if(p.packingDetailVersion!==undefined&&p.packingDetailVersion!==2)fail('装箱明细版本无效');
            if(p.packingColorVersion!==undefined&&p.packingColorVersion!==1)fail('面料颜色明细版本无效');
            if((old?.packingColorVersion===1||p.packingColorVersion===1)&&(first.type!=='fabric'||!lines.some(line=>packingFabricSpecification(root,line.lineId))))fail('当前出运没有可核对的面料颜色明细');
            const existingLinkedPlanId = !p.shippingPlanId && old?.shippingPlanId && (f.shippingPlans || []).some(item => item.id === old.shippingPlanId && item.state === 'converted' && item.shipmentId === old.id)
                ? old.shippingPlanId
                : undefined;
            const linkedPlan = p.shippingPlanId
                ? validateShipmentPlanLink(root, text(p.shippingPlanId, '出运计划'), first.customerId, first.type, old?.id, lines)
                : existingLinkedPlanId
                    ? validateShipmentPlanLink(root, existingLinkedPlanId, first.customerId, first.type, old?.id, lines)
                    : undefined;
            const handoff: ShipmentHandoff | undefined = explicitHandoff ? { at: ctx.now, actor: ctx.actorName, ...(ctx.actorId ? { actorId: ctx.actorId } : {}), scope: true, terms: true, payment: true } : undefined;
            const row: FulfillmentShipment = { ...(old?.packingDetailVersion===2||p.packingDetailVersion===2?{packingDetailVersion:2 as const}:{}), ...(old?.packingColorVersion===1||p.packingColorVersion===1?{packingColorVersion:1 as const}:{}), ...(handoff ? { handoff } : {}), ...(domestic ? { tradeScope: 'domestic' as const } : {}), ...(linkedPlan ? { shippingPlanId: linkedPlan.id } : old?.shippingPlanId ? { shippingPlanId: old.shippingPlanId } : {}), id, code: old?.code || code('SHP', f.shipments, ctx), customerId: first.customerId, customer: first.customer, domain: first.type, consignee: shipmentConsignee, mode: resolvedMode, portOfLoading: text(p.portOfLoading, '起运港', !domestic), portOfDischarge: text(p.portOfDischarge, '目的港', !domestic), incoterm: text(p.incoterm, '贸易术语', !domestic), plannedDate: day(p.plannedDate, '计划出运日', false), booking: text(p.booking, '订舱号', false), lines, note: text(p.note, '备注', false), fileIds: files(root, p.fileIds), state: 'preparing', requestedBy: old?.requestedBy || ctx.actorName, requesterId: old?.requesterId || ctx.actorId || '', createdAt: old?.createdAt || ctx.now };
            if (old) {
                if (old.returned && (old.returnHistory?.length ?? 0) >= 100) fail('本票出运退回重提记录已达上限（最多 100 条），请联系管理员处理', 'LIMIT_EXCEEDED');
                if (old.factoryHandover || old.warehouseIssues?.some(issue => !issue.reversed)) fail('已有工厂交运或仓库出库记录，请先撤回后再修改出运');
                if (f.stockMovements.some(m => m.shipmentLink?.shipmentId === id && stockIssueRemaining(root, m.id) > 0)) fail('已有库存出库关联，请先解除关联再修改出运');
                if (hasActiveDomesticShipmentInvoice(root, id)) fail('已关联有效国内含税发票，请先驳回或作废关联发票后再修改出运');
                if (f.packing.some(a => a.shipmentId === id) || f.documents.some(d => d.shipmentId === id && d.status === 'issued') || f.customs.some(c => c.shipmentId === id && c.status !== 'draft'))
                    fail('已有装箱/正式单据/申报事实，不能覆盖出运来源');
                const prevShipments = structuredClone(f.shipments);
                const prevStock = structuredClone(f.stock);
                const prevStockMovements = structuredClone(f.stockMovements);
                const prevShippingPlans = f.shippingPlans ? structuredClone(f.shippingPlans) : undefined;
                const prevEvents = structuredClone(root.events);
                try {
                    Object.assign(old, row);
                    if (!domestic) delete old.tradeScope;
                    delete old.accepted;
                    delete old.returned;
                    delete old.documentsSentAt;
                    replaceWarehouseShipmentReservations(root, old, ctx);
                    if (linkedPlan) reconcileConvertedShippingPlan(root, linkedPlan, lines, ctx, old.code);
                } catch (err) {
                    f.shipments = prevShipments;
                    f.stock = prevStock;
                    f.stockMovements = prevStockMovements;
                    if (prevShippingPlans !== undefined) f.shippingPlans = prevShippingPlans; else delete f.shippingPlans;
                    root.events = prevEvents;
                    throw err;
                }
            } else {
                const prevShipments = structuredClone(f.shipments);
                const prevStock = structuredClone(f.stock);
                const prevStockMovements = structuredClone(f.stockMovements);
                const prevShippingPlans = f.shippingPlans ? structuredClone(f.shippingPlans) : undefined;
                const prevEvents = structuredClone(root.events);
                try {
                    f.shipments.push(row);
                    if (explicitHandoff) replaceWarehouseShipmentReservations(root, row, ctx);
                    if (linkedPlan) markShippingPlanConverted(linkedPlan, id, ctx, root, lines);
                } catch (err) {
                    f.shipments = prevShipments;
                    f.stock = prevStock;
                    f.stockMovements = prevStockMovements;
                    if (prevShippingPlans !== undefined) f.shippingPlans = prevShippingPlans; else delete f.shippingPlans;
                    root.events = prevEvents;
                    throw err;
                }
            }
            audit(root,ctx,'shipment',id,explicitHandoff ? '提交本票出运交接' : '保存出运请求',{ view: 'shipments', id },notificationOwners(root,'shipment',id));
            return { id };
        }
        case 'fulfillment.shipments.accept': {
            const s = get(f.shipments, p.id, '出运');
            requireEditableShipment(s);
            if (!s.handoff) fail('该出运为历史整单交接记录，无需单独接手', 'PRECONDITION');
            if (s.returned) fail('本票已退回业务修改，等待业务重新提交本票交接', 'PRECONDITION');
            if (s.accepted) fail('本票已由后勤接手', 'CONFLICT');
            s.accepted = { at: ctx.now, actor: ctx.actorName, ...(ctx.actorId ? { actorId: ctx.actorId } : {}) };
            audit(root, ctx, 'shipment', s.id, '后勤接手本票出运', { view: 'shipments', id: s.id }, notificationOwners(root, 'shipment', s.id));
            return { id: s.id };
        }
        case 'fulfillment.shipments.return': {
            const s = get(f.shipments, p.id, '出运');
            requireEditableShipment(s);
            if (!s.handoff) fail('仅按票交接的出运支持退回业务修改', 'PRECONDITION');
            if (s.state !== 'preparing') fail('单证已准备完毕，不能退回本票交接', 'PRECONDITION');
            if (s.returned) fail('本票已退回业务，请等待业务重新提交', 'CONFLICT');
            if (s.factoryHandover || s.warehouseIssues?.some(issue => !issue.reversed)) fail('已有工厂交运或仓库出库记录，请先撤回后再退回业务', 'PRECONDITION');
            if (f.documents.some(d => d.shipmentId === s.id && d.status === 'issued') || f.customs.some(c => c.shipmentId === s.id && c.status !== 'draft')) fail('已有正式单据或非草稿报关记录，不能退回业务', 'PRECONDITION');
            if (hasActiveDomesticShipmentInvoice(root, s.id)) fail('已关联有效国内含税发票，请先驳回或作废关联发票后再退回业务', 'PRECONDITION');
            const reason = text(p.reason, '退回原因');
            const clearedPacking = f.packing.filter(a => a.shipmentId === s.id).length;
            if (clearedPacking) f.packing = f.packing.filter(a => a.shipmentId !== s.id);
            const record: ShipmentReturn = { at: ctx.now, actor: ctx.actorName, ...(ctx.actorId ? { actorId: ctx.actorId } : {}), reason };
            s.returned = record;
            (s.returnHistory ||= []).push(record);
            delete s.accepted;
            audit(root, ctx, 'shipment', s.id, `后勤退回本票交接${clearedPacking ? `（已清除 ${clearedPacking} 条草稿装箱）` : ''}：${reason}`, { view: 'shipments', id: s.id }, notificationOwners(root, 'shipment', s.id));
            return { id: s.id };
        }
        case 'fulfillment.shipments.factoryHandover': {
            const s = get(f.shipments, p.id, '出运');
            requireEditableShipment(s);
            if (!s.handoff) fail('仅按票交接的出运支持登记工厂交运', 'PRECONDITION');
            if (!s.accepted) fail('请先由后勤接手本票', 'PRECONDITION');
            if (s.factoryHandover) fail('本票已登记工厂交运', 'CONFLICT');
            if ((s.factoryHandoverHistory?.length ?? 0) >= 100) fail('本票工厂交运更正记录已达上限（最多 100 条），请联系管理员处理', 'LIMIT_EXCEEDED');
            const factoryLines = s.lines.filter(line => line.sources?.some(src => src.kind === 'factory'));
            if (!factoryLines.length) fail('本票没有工厂直发来源', 'PRECONDITION');
            const factoryBlocker = factoryHandoverCoverageBlocker(root, s);
            if (factoryBlocker) fail(factoryBlocker, 'PRECONDITION');
            const at = instant(p.at, ctx, '工厂交运时间'), evidence = text(p.evidence, '工厂交运依据');
            s.factoryHandover = { at, actor: ctx.actorName, ...(ctx.actorId ? { actorId: ctx.actorId } : {}), evidence };
            audit(root, ctx, 'shipment', s.id, `登记工厂交运：${evidence}`, { view: 'shipments', id: s.id }, notificationOwners(root, 'shipment', s.id));
            return { id: s.id };
        }
        case 'fulfillment.shipments.factoryHandover.reverse': {
            const s = get(f.shipments, p.id, '出运');
            requireEditableShipment(s);
            const priorHandover = s.factoryHandover || fail('本票尚未登记工厂交运', 'PRECONDITION');
            const evidence = text(p.evidence, '更正依据');
            (s.factoryHandoverHistory ||= []).push({ ...priorHandover, reversed: { at: ctx.now, actor: ctx.actorName, ...(ctx.actorId ? { actorId: ctx.actorId } : {}), evidence } });
            delete s.factoryHandover;
            audit(root, ctx, 'shipment', s.id, `撤回工厂交运：${evidence}`, { view: 'shipments', id: s.id }, notificationOwners(root, 'shipment', s.id));
            return { id: s.id };
        }
        case 'fulfillment.shipments.warehouseIssue': {
            const s = get(f.shipments, p.id, '出运');
            requireEditableShipment(s);
            if (!s.handoff) fail('仅按票交接的出运支持登记本票出库', 'PRECONDITION');
            if (!s.accepted) fail('请先由后勤接手本票', 'PRECONDITION');
            issueWarehouseShipment(root, s, text(p.stockId, '库存批次'), ctx, p.evidence);
            audit(root, ctx, 'shipment', s.id, '仓库完成本票出库交运', { view: 'shipments', id: s.id }, notificationOwners(root, 'shipment', s.id));
            return { id: s.id, stockId: p.stockId };
        }
        case 'fulfillment.shipments.warehouseIssue.reverse': {
            const s = get(f.shipments, p.id, '出运');
            requireEditableShipment(s);
            reverseWarehouseShipmentIssue(root, s, text(p.stockId, '库存批次'), ctx, p.evidence);
            audit(root, ctx, 'shipment', s.id, '冲回本票仓库出库交运', { view: 'shipments', id: s.id }, notificationOwners(root, 'shipment', s.id));
            return { id: s.id, stockId: p.stockId };
        }
        case 'fulfillment.shipments.pack': {
            const s = get(f.shipments, p.id, '出运');
            requireEditableShipment(s);
            const signed=f.documents.filter(document=>document.shipmentId===s.id&&document.status==='issued'&&['CI','PL'].includes(document.type));
            const supplement=(s.domain==='fabric'?p.packingColorVersion===1:p.packingDetailVersion===2)&&canSupplementPacking(root,s);
            if(s.handoff&&!supplement&&(!s.accepted||s.returned))fail(s.returned?'本票已退回业务修改，等待业务重新提交后再装箱':'请先由后勤接手本票后再登记装箱','PRECONDITION');
            if(signed.length&&!supplement)fail('已有有效正式单据，请先作废原件再修改装箱分配');
            if(p.packingDetailVersion!==undefined&&p.packingDetailVersion!==2)fail('装箱明细版本无效');
            if(p.packingColorVersion!==undefined&&p.packingColorVersion!==1)fail('面料颜色明细版本无效');
            if(p.packingColorVersion===1&&(s.domain!=='fabric'||!s.lines.some(line=>packingFabricSpecification(root,line.lineId))))fail('当前出运没有可核对的面料颜色明细');
            if (f.customs.some(record => record.shipmentId === s.id && record.status !== 'draft')) fail('已有实际申报或清关记录，请先完成外部更正后再处理装箱');
            if (!Array.isArray(p.lines) || !p.lines.length)
                fail('请登记装箱分配');
            if (p.lines.length > 2000)
                fail('单票装箱最多包含 2000 条箱行');
            const allocation: FulfillmentPacking[] = p.lines.map((l: any) => { if (!l || typeof l !== 'object' || Array.isArray(l)) fail('装箱明细格式无效'); const candidates = s.lines.filter(i => i.lineId === l.lineId), line = candidates.find(i => i.productionId === l.productionId) || (l.productionId === undefined && candidates.length === 1 ? candidates[0] : undefined); if (!line)
                fail('请选择本票准确条目与生产分支'); const netWeight = qty(l.netWeight, '净重', true), grossWeight = qty(l.grossWeight, '毛重', true); if (grossWeight < netWeight)
                fail('毛重不能小于净重'); return { id: ctx.id(), shipmentId: s.id, lineId: l.lineId, ...(line!.productionId ? { productionId: line!.productionId } : {}), carton: text(l.carton, '箱号'), quantity: qty(l.quantity), netWeight, grossWeight, volume: qty(l.volume, '体积', true), note: text(l.note, '备注', false), ...(l.assortment!==undefined?{assortment:l.assortment}: {}), ...(l.fabricColor!==undefined?{fabricColor:text(l.fabricColor,'颜色',false)}:{}) }; });
            // 新登记或改动的装箱须有实际重量；补充明细只核对原装箱不变（原件已签发，不在此处改重量）。
            if(!supplement)for(const row of allocation){if(!(row.netWeight>0))fail('净重须为正数，最多四位小数');if(!(row.grossWeight>0))fail('毛重须为正数，最多四位小数');}
            for (const line of s.lines)
                if (sum(allocation.filter(a => a.lineId === line.lineId && a.productionId === line.productionId).map(a => a.quantity)) !== line.quantity)
                    fail('逐条目装箱数量必须等于本次计划数量');
            const version=s.packingDetailVersion===2||p.packingDetailVersion===2?2:undefined;
            const colorVersion=s.packingColorVersion===1||p.packingColorVersion===1?1:undefined;
            if(colorVersion!==1&&allocation.some(row=>row.fabricColor!==undefined))fail('请启用面料颜色明细并完成核对');
            for(const row of allocation)if(version===2||row.assortment!==undefined){const error=packingSkuError(root,row.lineId,row.quantity,row.assortment);if(error)fail(error);if(row.assortment)row.assortment=canonicalPackingSkus(root,row.lineId,row.assortment);}
            if(colorVersion===1)for(const row of allocation){const error=packingFabricColorError(root,row.lineId,row.fabricColor);if(error)fail(error);const spec=packingFabricSpecification(root,row.lineId);if(spec&&row.fabricColor)row.fabricColor=spec.rows.find(option=>option.color.normalize('NFC').trim().toLowerCase()===row.fabricColor!.normalize('NFC').trim().toLowerCase())!.color;}
            if(version===2||colorVersion===1){
                const proposed=f.packing.filter(a=>a.shipmentId!==s.id).concat(allocation),error=packingBreakdownBlocker(root,{...s,...(version===2?{packingDetailVersion:2 as const}:{}),...(colorVersion===1?{packingColorVersion:1 as const}:{})},proposed);if(error)fail(error);
            }
            if(supplement){
                const existing=f.packing.filter(row=>row.shipmentId===s.id);
                if(existing.length!==allocation.length||existing.some((row,i)=>packingPhysicalKey(row)!==packingPhysicalKey(allocation[i])))fail('补充明细不能改变原装箱箱号、来源、数量、重量或体积');
                const evidence=text(p.supplementEvidence,'原单核对依据');
                allocation.forEach((row,i)=>row.id=existing[i].id);
                s.packingDetailEvidence={at:ctx.now,actor:ctx.actorName,evidence,documentIds:signed.map(d=>d.id)};
            }
            if(version===2)s.packingDetailVersion=2;
            if(colorVersion===1)s.packingColorVersion=1;
            f.packing = f.packing.filter(a => a.shipmentId !== s.id).concat(allocation);
            if(!supplement)s.state = 'preparing';
            audit(root, ctx, 'shipment', s.id, supplement?(s.domain==='fabric'?'核对原签发单据并补充面料颜色明细':'核对原签发单据并补充分色分码装箱明细'):'保存数量守恒的装箱分配');
            return { id: s.id };
        }
        case 'fulfillment.shipments.updateTransport': {
            const shipment = get(f.shipments, p.id, '出运');
            requireEditableShipment(shipment);
            const booking = text(p.booking, '订舱号', false), plannedDate = day(p.plannedDate, '计划出运日', false);
            const note = text(p.note, '运输安排说明', !!shipment.booking && shipment.booking !== booking);
            const previous = shipment.booking;
            const nextTransport = p.transport !== undefined ? normalizeTransport(root, p.transport, ctx.now, shipment.transport?.forwarderRelationId) : undefined;
            // sup42：已有订舱号被改写时留一条变更记录，可带改船费用（校验与上限全在写回前完成，杜绝部分变异）。
            let bookingChange: NonNullable<FulfillmentShipment['bookingChanges']>[number] | undefined;
            if (previous && previous !== booking) {
                let fee: { amount: number; currency: string } | undefined;
                if (p.changeFee !== undefined && p.changeFee !== null) {
                    if (!isRecord(p.changeFee)) fail('改船费用格式无效');
                    if (p.changeFee.amount !== undefined && p.changeFee.amount !== null && p.changeFee.amount !== 0) {
                        const amount = positiveMoney(p.changeFee.amount, '改船费用'), currency = text(p.changeFee.currency, '改船费用币种').toUpperCase();
                        if (!/^[A-Z]{3}$/.test(currency)) fail('改船费用币种须为三位英文字母');
                        fee = { amount, currency };
                    }
                }
                if ((shipment.bookingChanges?.length || 0) >= 500) fail('该出运单订舱变更记录已达上限（最多 500 条），请联系管理员处理', 'LIMIT_EXCEEDED');
                bookingChange = { from: previous, to: booking, reason: note, ...(fee ? { fee } : {}), at: ctx.now, actor: ctx.actorName };
            }
            if (nextTransport !== undefined) shipment.transport = nextTransport;
            if (bookingChange) (shipment.bookingChanges ||= []).push(bookingChange);
            shipment.booking = booking; shipment.plannedDate = plannedDate; shipment.note = note;
            const readyHint = shipment.state === 'preparing' && booking && plannedDate ? '；订舱与计划日期已齐，可核对单据并标记就绪' : '';
            audit(root,ctx,'shipment',shipment.id,`更新运输安排：${previous || '未订舱'} → ${booking || '未订舱'}；计划 ${plannedDate || '未定'}${note ? '；' + note : ''}${readyHint}`,{ view: 'shipments', id: shipment.id },notificationOwners(root,'shipment',shipment.id));
            return { id: shipment.id };
        }
        case 'fulfillment.shipments.arrive': {
            const s = get(f.shipments, p.id, '出运');
            const dom = isDomesticShipment(root, s);
            if (s.state !== 'departed') fail(dom ? '发运尚未登记发货' : '出运尚未离港');
            if (s.arrival) fail(dom ? '已登记到达目的地' : '已登记到港');
            if ((s.reversedArrivals?.length ?? 0) >= 100) fail('该出运单到港撤回历史已达上限（最多 100 条），请联系管理员处理', 'LIMIT_EXCEEDED');
            const at = instant(p.at, ctx, dom ? '实际到达时间' : '实际到港时间');
            if (s.departedAt && at < s.departedAt) fail(dom ? '到达不得早于发货' : '到港不得早于离港');
            if (s.delivered && at > s.delivered.at) fail(dom ? '到达不得晚于客户签收' : '到港不得晚于客户签收');
            s.arrival = { at, evidence: text(p.evidence, dom ? '到达依据' : '到港依据'), actor: ctx.actorName };
            audit(root,ctx,'shipment',s.id,dom ? '已登记到达目的地' : '已登记到港',{ view: 'shipments', id: s.id },notificationOwners(root,'shipment',s.id));
            return { id: s.id };
        }
        case 'fulfillment.shipments.arrive.reverse': {
            const s = get(f.shipments, p.id, '出运');
            const blocker = shipmentArrivalReversalBlocker(s);
            if (blocker) fail(blocker, 'PRECONDITION');
            const reason = text(p.reason, '撤回原因'), prior = s.arrival!;
            (s.reversedArrivals ||= []).push({ ...prior, reversedAt: ctx.now, reversedBy: ctx.actorName, reason });
            delete s.arrival;
            audit(root, ctx, 'shipment', s.id, `撤回误登记到港：${reason}`, { view: 'shipments', id: s.id }, notificationOwners(root, 'shipment', s.id));
            return { id: s.id };
        }
        case 'fulfillment.shipments.deliver': {
            const s = get(f.shipments, p.id, '出运');
            const dom = isDomesticShipment(root, s);
            if (s.state !== 'departed') fail(dom ? '发运尚未登记发货' : '出运尚未离港');
            if (s.delivered) fail('已登记客户签收');
            if ((s.reversedDeliveries?.length ?? 0) >= 100) fail('该出运单签收撤回历史已达上限（最多 100 条），请联系管理员处理', 'LIMIT_EXCEEDED');
            const at = instant(p.at, ctx, '签收时间');
            if ((s.arrival?.at || s.departedAt || '') > at) fail(dom ? '签收不得早于到达 / 发货' : '签收不得早于到港 / 离港');
            s.delivered = { at, receiver: text(p.receiver, '签收人'), evidence: text(p.evidence, '签收依据（POD）'), fileIds: files(root, p.fileIds), actor: ctx.actorName };
            audit(root,ctx,'shipment',s.id,`客户已签收：${s.delivered.receiver}`,{ view: 'shipments', id: s.id },notificationOwners(root,'shipment',s.id));
            return { id: s.id };
        }
        case 'fulfillment.shipments.deliver.reverse': {
            const s = get(f.shipments, p.id, '出运');
            const blocker = shipmentDeliveryReversalBlocker(s, root);
            if (blocker) fail(blocker, 'PRECONDITION');
            const reason = text(p.reason, '撤回原因'), prior = s.delivered!;
            (s.reversedDeliveries ||= []).push({ ...prior, reversedAt: ctx.now, reversedBy: ctx.actorName, reason });
            delete s.delivered;
            audit(root, ctx, 'shipment', s.id, `撤回误登记客户签收（原签收人 ${prior.receiver}）：${reason}`, { view: 'shipments', id: s.id }, notificationOwners(root, 'shipment', s.id));
            return { id: s.id };
        }
        case 'fulfillment.shipments.ready': {
            const s = get(f.shipments, p.id, '出运');
            requireEditableShipment(s);
            if (s.handoff && (!s.accepted || s.returned)) fail(s.returned ? '本票已退回业务修改，等待业务重新提交后再准备单据' : '请先由后勤接手本票后再确认单据准备完毕', 'PRECONDITION');
            for (const line of s.lines) {
                assertMistOrderApproved(root, line.orderId);
                sourceQuality(root, line, ctx);
                if (line.productionId) {
                    const prodBranch = get(root.productions, line.productionId, '准确生产分支');
                    requireSampleRole(root, prodBranch, 'shipping', s.id);
                    if (s.domain === 'fabric' && root.orderLines.find(row => row.id === line.lineId && row.orderId === line.orderId)?.sampleGate?.headSampleRequired) requireSampleRole(root, prodBranch, 'head');
                }
                checkPhysicalReservation(root, line, s.id);
                if (sum(f.packing.filter(a => a.shipmentId === s.id && a.lineId === line.lineId && a.productionId === line.productionId).map(a => a.quantity)) !== line.quantity)
                    fail('装箱数量未匹配计划');
            }
            {const error=packingBreakdownBlocker(root,s);if(error)fail(error);}
            assertCurrentShipmentTolerance(root, s);
            const readyReq = domesticShipmentDepartureRequirements(root, s);
            if (readyReq.requiresExportCiPl) requiredShipmentDocuments(root, s);
            s.state = 'ready';
            audit(root,ctx,'shipment',s.id,readyReq.requiresExportCiPl ? '单据准备完毕，返回业务发送' : '内销发货准备完毕，可登记发货',{ view: 'shipments', id: s.id },notificationOwners(root,'shipment',s.id));
            return { id: s.id };
        }
        case 'fulfillment.shipments.sent': {
            const s = get(f.shipments, p.id, '出运');
            if (isDomesticShipment(root, s)) fail('纯内销发运无需登记对客发送 CI/PL', 'PRECONDITION');
            if (s.state !== 'ready')
                fail('请先完成后勤单据准备');
            const documents = requiredShipmentDocuments(root, s);
            const sentAt = instant(p.at, ctx, '对客发送时间');
            if (s.documentsSentAt && Date.parse(sentAt) < Date.parse(s.documentsSentAt))
                fail('再次登记对客发送时间不得早于已登记发送时间');
            const channel = text(p.channel || '', '发送方式', false);
            const recipient = text(p.recipient || '', '接收人', false);
            const evidence = text(p.evidence || '', '发送依据', false);
            if ((s.documentDispatches?.length || 0) >= 500) fail('单据对客发送记录已达上限（最多 500 条），请联系管理员处理', 'LIMIT_EXCEEDED');
            s.documentsSentAt = sentAt;
            s.documentDispatches ||= [];
            s.documentDispatches.push({ id: ctx.id(), at: sentAt, actor: ctx.actorName, documentIds: documents.map(document => document.id), ...(channel ? { channel } : {}), ...(recipient ? { recipient } : {}), ...(evidence ? { evidence } : {}) });
            const extra = [channel, recipient, evidence].filter(Boolean).join(' · ');
            audit(root, ctx, 'shipment', s.id, extra ? `业务已登记对客发送CI/PL（${extra}）` : '业务已登记对客发送CI/PL');
            return { id: s.id };
        }
        case 'fulfillment.shipments.depart': {
            const s = get(f.shipments, p.id, '出运');
            const dom = isDomesticShipment(root, s);
            if(shipmentHasDeparted(s))fail(dom ? '本批已登记实际发货' : '本批已登记实际出运','PRECONDITION');
            const departReq = domesticShipmentDepartureRequirements(root, s);
            if (s.state !== 'ready' || (departReq.requiresExportCiPl && !s.documentsSentAt))
                fail(departReq.requiresExportCiPl ? '需完成单据准备并由业务登记对客发送' : '请先完成内销发货准备');
            if (departReq.requiresCustomsClearance) {
                const clearedList = f.customs.filter(c => c.shipmentId === s.id && c.status === 'cleared');
                if (!clearedList.length) fail('出口清关尚未完成');
                if (clearedList.every(c => customsItemsStale(root, c))) fail('出运、装箱或商品归类已变更，请先办理退关并重新生成申报商品项', 'PRECONDITION');
            }
            if (s.handoff) {
                if (!s.accepted) fail('请先由后勤接手本票', 'PRECONDITION');
                if (s.lines.some(line => line.sources?.some(src => src.kind === 'factory'))) {
                    if (!s.factoryHandover) fail('请先登记工厂交运', 'PRECONDITION');
                    const factoryBlocker = factoryHandoverCoverageBlocker(root, s);
                    if (factoryBlocker) fail(factoryBlocker, 'PRECONDITION');
                }
                const whBlocker = warehouseShipmentIssueBlocker(root, s);
                if (whBlocker) fail(whBlocker, 'PRECONDITION');
            } else {
                const handoverBlocker = shipmentHandoverBlocker(root, s);
                if (handoverBlocker) fail(handoverBlocker, 'PRECONDITION');
            }
            s.lines.forEach(l => { assertMistOrderApproved(root, l.orderId); assertMistOrderDeposit(root, l.orderId); assertOrderShipmentPaymentCovered(root, l.orderId); sourceQuality(root, l, ctx); if (l.productionId) { const prodBranch = get(root.productions, l.productionId, '准确生产分支'); requireSampleRole(root, prodBranch, 'shipping', s.id); if (s.domain === 'fabric' && root.orderLines.find(row => row.id === l.lineId && row.orderId === l.orderId)?.sampleGate?.headSampleRequired) requireSampleRole(root, prodBranch, 'head'); } checkPhysicalReservation(root, l, s.id); });
            {const error=packingBreakdownBlocker(root,s);if(error)fail(error);}
            assertCurrentShipmentTolerance(root, s);
            if (departReq.requiresExportCiPl) requiredShipmentDocuments(root, s);
            const sampleCustodyBlocker=shipmentSampleCustodyBlocker(root as MistState,s);if(sampleCustodyBlocker)fail(sampleCustodyBlocker,'PRECONDITION');
            const at = instant(p.at, ctx, dom ? '实际发货时间' : '实际离港/起飞时间');
            if (departReq.requiresExportCiPl && at < s.documentsSentAt!)
                fail('实际出运不得早于单据发送');
            const hold = heldShipmentRelease(root as any, s.customerId);
            if (hold.held && !hold.risk)
                fail(hold.held + '。冻结期间出运须由部门主管批准「带风险放行」（风险管理 → 申请审批），每次批准放行一票', 'PRECONDITION');
            const departureEvidence = text(p.evidence, dom ? '实际发货依据' : '实际离港/起飞依据');
            const nextFileIds = [...new Set([...s.fileIds, ...files(root, p.fileIds)])];
            const prevShipments = structuredClone(f.shipments);
            const prevStock = structuredClone(f.stock);
            const prevStockMovements = structuredClone(f.stockMovements);
            const prevSamples = structuredClone(f.samples);
            const prevSampleMovements = structuredClone(f.sampleMovements);
            try {
                s.departureEvidence = departureEvidence;
                s.fileIds = nextFileIds;
                s.departedAt = at;
                s.state = 'departed';
                // Finished goods held in our warehouse for these lines leave stock with the shipment.
                autoIssueForDeparture(root, s, ctx);
                consumeShipmentSamples(root as MistState,s,ctx);
            } catch (err) {
                f.shipments = prevShipments;
                f.stock = prevStock;
                f.stockMovements = prevStockMovements;
                f.samples = prevSamples;
                f.sampleMovements = prevSampleMovements;
                throw err;
            }
            audit(root,ctx,'shipment',s.id,dom ? '已登记实际发货' : '已登记实际出运',{ view: 'orders/detail', id: s.lines[0].orderId, orderLineId: s.lines[0].lineId },notificationOwners(root,'shipment',s.id));
            if (hold.risk?.release) { Object.assign(hold.risk.release, { shipmentId: s.id, shipmentCode: s.code, usedAt: ctx.now }); audit(root,ctx,'risk',hold.risk.id,`带风险放行已用于 ${s.code}（往来冻结中，下一票须重新申请）`,{ view: 'risks', id: hold.risk.id },notificationOwners(root,'risk',hold.risk.id)); }
            return { id: s.id };
        }
        case 'fulfillment.shipments.cancel': {
            if (!ctx.actorId?.trim()) fail('需要真实账号', 'FORBIDDEN');
            const actorId = ctx.actorId!;
            const s = get(f.shipments, p.id, '出运');
            requireEditableShipment(s);
            // sup47：原发起人、本票订单的当前负责人或对应业务域订单审批人（主管）可取消。
            const owners = new Set(s.lines.flatMap(l => mistOrderOwnerIds(root, l.orderId)));
            const domains = [...new Set(
                s.lines
                    .map(l => root.orders.find(o => o.id === l.orderId)?.type)
                    .filter((d): d is 'fabric' | 'garment' => d === 'fabric' || d === 'garment'),
            )];
            const reviewerDomains: Array<'fabric' | 'garment'> = domains.length
                ? domains
                : (s.domain === 'fabric' || s.domain === 'garment' ? [s.domain] : []);
            const domainReviewerSets = reviewerDomains.map(d => new Set(ctx.authority?.orderReviewerIds?.[d] || []));
            const reviewers = domainReviewerSets.length
                ? new Set([...domainReviewerSets[0]].filter(id => domainReviewerSets.every(set => set.has(id))))
                : new Set<string>();
            if (s.requesterId !== actorId && !owners.has(actorId) && !reviewers.has(actorId))
                fail('仅原业务发起人、订单负责人或对应业务主管可取消');
            const cancelBlockers = shipmentCancelBlockers(root, s);
            if (cancelBlockers.length)
                fail(`不能取消：${cancelBlockers.join('；')}`);
            const reason = text(p.reason, '取消原因');
            releaseWarehouseShipmentReservations(root, s, ctx);
            s.cancelReason = reason;
            s.state = 'cancelled';
            releaseShippingPlansForShipment(root, s.id, ctx);
            audit(root, ctx, 'shipment', s.id, '取消本次出运请求');
            return { id: s.id };
        }
        case 'fulfillment.customs.reviewReplacement':return recordReplacementExportReview(root,command.payload,ctx);
        case 'fulfillment.customs.save': {
            const s = get(f.shipments, p.shipmentId, '出运');
            if (isDomesticShipment(root, s)) fail('纯内销发运无需报关', 'PRECONDITION');
            requireEditableShipment(s);
            const old = p.id ? get(f.customs, p.id, '报关单') : undefined;
            if (!old && f.customs.length >= 10000) fail('报关台账已达上限（最多 10000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
            if (!old && f.customs.some(c => c.shipmentId === s.id))
                fail('本票出运已有报关记录，请在原记录上修改', 'CONFLICT');
            if (old && old.shipmentId !== s.id)
                fail('报关来源不可更换');
            if (old?.status === 'cleared')
                fail('已清关记录不可覆盖');
            if (!['draft', 'submitted', 'cleared'].includes(p.status))
                fail('报关状态无效');
            // 不依赖命令映射：处理逻辑内按执行账号实时权限再核一次，缺少权限上下文同样拒绝。
            if (p.status === 'submitted' && !ctx.can?.(FULFILLMENT_CUSTOMS_CLEAR_SCOPE))
                throw new MistCommandError('FORBIDDEN', '登记已申报须由后勤/单证办理', 403);
            if (p.status === 'cleared' && !ctx.can?.(FULFILLMENT_CUSTOMS_CLEAR_SCOPE))
                throw new MistCommandError('FORBIDDEN', '清关完成须由后勤/单证登记', 403);
            if (old?.status === 'submitted' && p.status === 'draft' && !ctx.can?.(FULFILLMENT_CUSTOMS_CLEAR_SCOPE))
                throw new MistCommandError('FORBIDDEN', '将已申报报关单退回草稿须由后勤/单证办理', 403);
            if (p.status !== 'draft' && old && customsItemsStale(root, old))
                fail('出运、装箱或商品归类已变更，请重新生成申报商品项', 'PRECONDITION');
            if(p.status!=='draft')for(const line of s.lines)if(root.orders.find(o=>o.id===line.orderId)?.replacementSource){assertMistOrderApproved(root,line.orderId);replacementDeclaredUnitPrice(root,s.id,line.orderId,line.lineId);}
            const id = old?.id || ctx.id(), fileIds = files(root, p.fileIds);
            if (p.channel !== undefined && !['general', 'express'].includes(p.channel)) fail('报关方式无效');
            const express = (p.channel ?? old?.channel) === 'express';
            // sup51：已生成商品项时表头 HS 由商品项汇总，不再手填。
            const itemHs = [...new Set((old?.items || []).map(i => i.hsCode).filter(Boolean))];
            const hsCode = itemHs.length ? itemHs.join(' / ') : text(p.hsCode, 'HS编码', p.status !== 'draft' && !express);
            const row: FulfillmentCustoms = { id, shipmentId: s.id, code: old?.code || code('DEC', f.customs, ctx), status: p.status, channel: express ? 'express' : 'general', declarationNo: text(p.declarationNo, express ? '快件运单号' : '报关单号', p.status !== 'draft'), broker: text(p.broker, express ? '快递 / 承运商' : '报关行', p.status !== 'draft'), hsCode, origin: text(p.origin, '原产地', p.status !== 'draft' && !express), tradeMode: text(p.tradeMode, '成交方式', p.status !== 'draft' && !express), declaredAt: day(p.declaredAt, '申报日', p.status !== 'draft'), clearedAt: day(p.clearedAt, '清关日', p.status === 'cleared'), evidence: text(p.evidence, '外部申报/清关依据', p.status === 'cleared'), fileIds, note: text(p.note, '备注', false) };
            if (row.clearedAt && row.declaredAt && row.clearedAt < row.declaredAt)
                fail('清关不能早于申报');
            if (row.clearedAt > platformBusinessDate(ctx.now) || row.declaredAt > platformBusinessDate(ctx.now))
                fail('实际申报/清关日期不得在未来');
            if (old)
                Object.assign(old, row);
            else
                f.customs.push(row);
            audit(root,ctx,'customs',id,`登记外部报关事实：${({draft:'草稿',submitted:'已申报',cleared:'已清关'} as Record<string,string>)[p.status]}`,{ view: 'shipments', id: s.id },notificationOwners(root,'customs',id));
            return { id };
        }
        case 'fulfillment.customs.amend': {
            if (!ctx.can?.(FULFILLMENT_CUSTOMS_CLEAR_SCOPE))
                throw new MistCommandError('FORBIDDEN', '报关改单、退关或补充附件须由后勤/单证办理', 403);
            const c = get(f.customs, p.id, '报关单');
            if (c.status !== 'cleared') fail('未放行的报关单请直接修改');
            if (!['amend', 'withdraw', 'attach'].includes(p.kind)) fail('请选择改单、退关或补充附件');
            const shipment = get(f.shipments, c.shipmentId, '出运');
            if (shipment.state === 'cancelled') fail('已取消出运不能办理报关改单、退关或补充附件', 'PRECONDITION');
            if (p.kind === 'withdraw' && shipment.state === 'departed') fail('已离港出运不能退关');
            const rebateImpact = p.kind === 'amend' || p.kind === 'withdraw'
                ? customsAmendRebateImpact(root, c.id, c.shipmentId)
                : { blocking: [], drafts: [] };
            if (rebateImpact.blocking.length) {
                const hasReceived = rebateImpact.blocking.some(claim => {
                    const status = (claim as { state?: string; status?: string }).state ?? (claim as { status?: string }).status;
                    return status === 'received' || (claim.receipts || []).some(r => !r.reversed);
                });
                if (p.kind === 'amend') {
                    fail(
                        hasReceived
                            ? '该报关单已有已收退税的出口退税申报，请先由财务冲回到账并撤回退税申报后再办理改单'
                            : '该报关单已有已申报的出口退税单，请先由财务撤回退税申报后再办理改单',
                        'PRECONDITION',
                    );
                }
                fail('该报关单存在未撤回的出口退税申报，请先由财务撤回或冲正后再办理退关', 'PRECONDITION');
            }
            const fileIds = files(root, p.fileIds);
            if (p.kind === 'attach' && !fileIds.length) fail('请上传补充附件');
            const reason = text(p.reason, p.kind === 'attach' ? '附件说明' : p.kind === 'amend' ? '改单内容与海关回执' : '退关原因');
            if (p.kind !== 'withdraw' && (c.amendments?.length || 0) >= 200) fail('该报关单改单与附件记录已达上限（最多 200 条），请联系管理员处理', 'LIMIT_EXCEEDED');
            const priorDates = p.kind === 'withdraw' ? { ...(c.declaredAt ? { previousDeclaredAt: c.declaredAt } : {}), ...(c.clearedAt ? { previousClearedAt: c.clearedAt } : {}) } : {};
            (c.amendments ||= []).push({ kind: p.kind, reason, fileIds, at: ctx.now, actor: ctx.actorName, ...priorDates });
            c.fileIds = [...new Set([...c.fileIds, ...fileIds])];
            // 退关：报关单不再作为本票离港依据，清空原申报/清关日期与对客发送标记，出运回到准备中。
            if (p.kind === 'withdraw') { c.status = 'draft'; c.declaredAt = ''; c.clearedAt = ''; if (shipment.state === 'ready') shipment.state = 'preparing'; delete shipment.documentsSentAt; }
            if (p.kind === 'amend' && rebateImpact.drafts.length) {
                const due = platformBusinessDate(ctx.now);
                for (const claim of rebateImpact.drafts) {
                    const kind = `customs-amend-rebate:${c.id}:${claim.id}`;
                    const title = `报关单 ${c.code} 已改单，请财务复核出口退税草稿 ${claim.code || claim.id}`;
                    const existing = root.tasks.find(t => t.kind === kind && !t.done);
                    if (existing) {
                        existing.title = title;
                        existing.due = due;
                    } else {
                        root.tasks.unshift({
                            id: ctx.id(),
                            title,
                            due,
                            done: false,
                            kind,
                            target: { view: 'customs', id: c.id, section: 'rebate' },
                            permission: 'tax:write',
                            assigneeIds: [],
                        });
                    }
                }
            }
            audit(root,ctx,'customs',c.id,`${({ amend: '改单', withdraw: '退关', attach: '补充附件' } as Record<string, string>)[p.kind as string]}：${reason}`,{ view: 'shipments', id: shipment.id },notificationOwners(root,'customs',c.id));
            return { id: c.id };
        }
        case 'fulfillment.documents.save': {
            const s = get(f.shipments, p.shipmentId, '出运');
            if (isDomesticShipment(root, s)) fail('纯内销发运无需登记出口单据，请走国内含税开票', 'PRECONDITION');
            if (!(DOCUMENT_TYPES as readonly string[]).includes(p.type))
                fail('单据类型无效');
            if (isOwnDocumentType(p.type) && !POST_DEPARTURE_TYPES.includes(p.type)) requireEditableShipment(s);
            else if (s.state === 'cancelled') fail('已取消出运不可新增单据');
            if (p.orderId && !s.lines.some(l => l.orderId === p.orderId))
                fail('单据订单不属于出运');
            if ((p.type === 'CI' || p.type === 'DFT') && !p.orderId)
                fail('CI与汇票须绑定一份准确订单');
            if(p.type==='CI'&&get(root.orders,p.orderId,'订单').governance?.contract.kind==='internal')fail('内部订单不生成销售发票');
            if(p.type==='DFT'){const dftOrder=get(root.orders,p.orderId,'订单');if(dftOrder.governance?.contract.kind==='internal'||dftOrder.replacementSource)fail('内部或免费补发订单不生成汇票');}
            const old = p.id ? get(f.documents, p.id, '单据') : undefined;
            if (!old && f.documents.length >= 20000) fail('单据台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
            if (old && (old.shipmentId !== s.id || old.type !== p.type || old.orderId !== p.orderId))
                fail('单据来源/类型不可更换');
            if (old && old.status !== 'draft')
                fail('已签发或作废单据保留历史，请建立新版本');
            if (old && p.baseDocumentId) fail('已有单据不可更换版本来源');
            const base = p.baseDocumentId ? get(f.documents, p.baseDocumentId, '版本来源') : undefined;
            if (base && (base.shipmentId !== s.id || base.type !== p.type || base.orderId !== (p.orderId || ''))) fail('版本来源必须属于同一出运、类型和订单');
            const ciOrder=p.type==='CI'?get(root.orders,p.orderId,'订单'):undefined;
            const dueCondition=ciOrder&&!ciOrder.replacementSource?shipmentReceivableDueCondition(ciOrder.governance?.contract):null;
            if(dueCondition&&p.dueDate)fail(fixedShipmentReceivableDueProblem(dueCondition));
            const id = old?.id || ctx.id();
            const familyId = p.type === 'OTHER' ? old?.familyId || old?.id || base?.familyId || base?.id || id : undefined;
            const family = fulfillmentDocumentFamily({ id, shipmentId: s.id, orderId: p.orderId || '', type: p.type, ...(familyId ? { familyId } : {}) });
            const version = old?.version || Math.max(0, ...f.documents.filter(d => fulfillmentDocumentFamily(d) === family).map(d => d.version)) + 1;
            const externalRef = p.externalRef !== undefined ? text(p.externalRef, '外部/自编发票号', false, 80) : (old?.externalRef || '');
            const row: FulfillmentDocument = { id, ...(familyId ? { familyId } : {}), shipmentId: s.id, orderId: p.orderId || '', type: p.type, number: text(p.number, '单据编号'), ...(externalRef ? { externalRef } : {}), version, title: text(p.title, '标题'), dueDate: dueCondition?'':day(p.dueDate, 'CI合同应收日', p.type === 'CI'&&!root.orders.find(o=>o.id===p.orderId)?.replacementSource), content: text(p.content, '单据正文'), fileIds: files(root, p.fileIds), status: 'draft', createdAt: old?.createdAt || ctx.now, actor: ctx.actorName };
            if(dueCondition)row.receivableDueCondition=dueCondition;
            if(old&&!dueCondition)delete old.receivableDueCondition;
            if(old&&!externalRef)delete old.externalRef;
            if (old)
                Object.assign(old, row);
            else
                f.documents.push(row);
            audit(root, ctx, 'document', id, '保存单据版本');
            return { id };
        }
        case 'fulfillment.documents.issue': {
            const d = get(f.documents, p.id, '单据');
            if (!isOwnDocumentType(d.type)) fail('外部机构单据只能归档签发原件，不能由本系统签发');
            if (d.status !== 'draft')
                fail('仅草稿可签发');
            if(d.type==='CI'&&get(root.orders,d.orderId,'订单').governance?.contract.kind==='internal')fail('内部订单不生成销售发票');
            if(d.type==='DFT'){const dftOrder=get(root.orders,d.orderId,'订单');if(dftOrder.governance?.contract.kind==='internal'||dftOrder.replacementSource)fail('内部或免费补发订单不生成汇票');}
            const s = get(f.shipments, d.shipmentId, '出运');
            if (isDomesticShipment(root, s)) fail('纯内销发运不签发出口单据，请走国内含税开票', 'PRECONDITION');
            if (d.orderId && !s.lines.some(l => l.orderId === d.orderId)) fail('该单据所属订单已不在当前出运明细中，请作废草稿', 'PRECONDITION');
            if (POST_DEPARTURE_TYPES.includes(d.type) || !isOwnDocumentType(d.type)) { if (s.state === 'cancelled') fail('出运已取消'); } else requireEditableShipment(s);
            if (d.type === 'SA' && s.state !== 'departed') fail('离港后才能签发装船通知', 'PRECONDITION');
            if (d.type === 'BC' && !readLetterOfCredits(root).some(lc => !lc.cancelled && s.lines.some(l => lc.orderIds.includes(l.orderId)))) fail('本票没有对应的有效信用证', 'PRECONDITION');
            if (d.type === 'DFT' && !f.documents.some(o => o.shipmentId === s.id && o.orderId === d.orderId && o.type === 'CI' && o.status === 'issued')) fail('请先签发本订单 CI', 'PRECONDITION');
            if (!d.fileIds.length)
                fail('请生成或上传核对后的正式单据文件');
            const docIssueProblem=generatedDocumentIssueProblem(root,d);if(docIssueProblem)fail(docIssueProblem);
            if (f.documents.some(o => o.id !== d.id && o.shipmentId === d.shipmentId && o.orderId === d.orderId && o.type === d.type && o.status === 'issued'))
                fail('相同来源已有有效签发版本');
            if(d.type==='PL'){const error=packingBreakdownBlocker(root,s);if(error)fail(error);}
            if (d.type === 'PL' && s.lines.some(l => sum(f.packing.filter(a => a.shipmentId === s.id && a.lineId === l.lineId && a.productionId === l.productionId).map(a => a.quantity)) !== l.quantity))
                fail('装箱分配未匹配计划');
            if (d.type === 'CI') {
                const order = get(root.orders, d.orderId, '订单');
                assertMistOrderApproved(root, order.id);
                const dueCondition=!order.replacementSource?shipmentReceivableDueCondition(order.governance?.contract):null;
                if((dueCondition&&(!d.receivableDueCondition||stableJson(d.receivableDueCondition)!==stableJson(dueCondition)||d.dueDate))||(!dueCondition&&d.receivableDueCondition))fail('CI合同账期来源已变，请重新核对草稿');
                if(order.replacementSource){
                    const totalMinor = s.lines.filter(l => l.orderId === order.id).reduce((acc, l) => {
                        const declaredPrice = replacementDeclaredUnitPrice(root, s.id, order.id, l.lineId);
                        if (declaredPrice === undefined) return fail('补发申报货值尚未核定', 'PRECONDITION');
                        return acc + BigInt(declaredLineAmountMinor(l.quantity, declaredPrice));
                    }, BigInt(0));
                    if(totalMinor>MAX_MONEY_MINOR_BIG)fail('金额超出支持范围','VALIDATION');
                    d.replacementDeclaredAmount=Number(totalMinor)/100;
                }else{
                const orderShipLines = s.lines.filter(l => l.orderId === order.id);
                const issuedLinePrices = Object.fromEntries(orderShipLines.map(l => [l.lineId, get(root.orderLines, l.lineId, '条目').price]));
                const amountMinor = orderShipLines.reduce(
                    (acc, l) => acc + BigInt(lineAmountMinor(l.quantity, issuedLinePrices[l.lineId])),
                    BigInt(0),
                );
                if (!orderShipLines.length || amountMinor <= BigInt(0)) fail('该订单在当前出运中没有可开票金额，请核对出运明细', 'PRECONDITION');
                if (amountMinor > MAX_MONEY_MINOR_BIG) fail('金额超出支持范围', 'VALIDATION');
                const amount = Number(amountMinor) / 100;
                const existing = root.invoices.filter(i => i.orderId === order.id && isActiveMistInvoice(i));
                if (existing.some(i => i.currency !== order.currency))
                    fail('来源订单已有不同币种发票，请先核实财务来源');
                // 开票上限与出运上限同口径：按条目 lineShipLimit（溢装上限 / 已批准超量）× 单价，不按订单原数量。
                const capProblem = orderInvoiceCapProblem(root, order, { lines: orderShipLines, amount });
                if (capProblem) fail(capProblem === 'total' ? 'CI金额超过来源订单尚未开票额度' : capProblem);
                if (root.invoices.some(i => typeof i.code === 'string' && i.code.trim().toLowerCase() === d.number.trim().toLowerCase() && !i.voidedAt))
                    fail('发票编号已使用', 'CONFLICT');
                if (root.invoices.length >= 20000) fail('应收发票台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
                const id = ctx.id();
                // CI 只形成待财务确认的应收：确认前不计入余额、账龄、报表、催收，也不能核销。
                const invoice = { id, code: d.number, orderId: order.id, order: order.code, customer: order.customer, customerId: order.customerId, due: d.dueDate, amount, open: 0, currency: order.currency, financeStatus: 'pending' as const, sourceDocumentId: d.id, ...(d.receivableDueCondition?{receivableDueCondition:structuredClone(d.receivableDueCondition)}:{}), issuedLinePrices, issuedById: ctx.actorId, issuedAt: platformBusinessDate(ctx.now) };
                if (d.externalRef) (invoice as { externalRef?: string }).externalRef = d.externalRef;
                root.invoices.push(invoice);
                d.invoiceId = id;
                }
            }
            d.status = 'issued';
            d.issuedAt = ctx.now;
            audit(root,ctx,'document',d.id,'签发单据并返回来源',{ view: d.invoiceId ? 'invoices' : 'shipments', id: d.invoiceId || s.id },notificationTargetOwners(root,{ view: d.invoiceId ? 'invoices' : 'shipments', id: d.invoiceId || s.id }));
            return { id: d.id, invoiceId: d.invoiceId };
        }
        case 'fulfillment.documents.archiveExternal': {
            const d = get(f.documents, p.id, '外部单据');
            if (isOwnDocumentType(d.type) || d.status !== 'draft') fail('仅外部单据草稿可归档原件');
            const shipment = get(f.shipments, d.shipmentId, '出运');
            if (shipment.state === 'cancelled') fail('已取消出运不可归档新原件');
            if (isDomesticShipment(root, shipment)) fail('纯内销发运不适用出口单据', 'PRECONDITION');
            if (d.orderId && !shipment.lines.some(l => l.orderId === d.orderId)) fail('该单据所属订单已不在当前出运明细中，请作废草稿', 'PRECONDITION');
            if (!d.fileIds.length) fail('请上传外部机构签发的原件');
            if (f.documents.some(o => o.id !== d.id && fulfillmentDocumentFamily(o) === fulfillmentDocumentFamily(d) && o.status === 'issued'))
                fail('相同来源已有有效版本，请先作废', 'PRECONDITION');
            d.externalIssue = { issuer: text(p.issuer, '外部签发机构'), at: instant(p.at, ctx, '外部签发时间'), evidence: text(p.evidence, '原件来源依据'), recordedBy: ctx.actorName };
            d.status = 'issued';
            d.issuedAt = d.externalIssue.at;
            audit(root, ctx, 'document', d.id, '已归档外部机构签发原件');
            return { id: d.id };
        }
        case 'fulfillment.documents.void': {
            const d = get(f.documents, p.id, '单据');
            if (d.status === 'void')
                fail('单据已作废');
            const s = get(f.shipments, d.shipmentId, '出运');
            const reason = text(p.reason, '作废原因');
            if (d.status === 'draft') {
                d.status = 'void';
                audit(root, ctx, 'document', d.id, `单据草稿作废：${reason}`);
                return { id: d.id };
            }
            if (POST_DEPARTURE_TYPES.includes(d.type) || !isOwnDocumentType(d.type)) { if (s.state === 'cancelled') fail('出运已取消'); } else requireEditableShipment(s);
            if (['CI', 'PL'].includes(d.type) && f.customs.some(c => c.shipmentId === d.shipmentId && c.status !== 'draft'))
                fail('该出运已有非草稿报关记录，CI/PL 不能直接作废，请先处理报关记录', 'PRECONDITION');
            if (d.type === 'CI' && f.documents.some(o => o.shipmentId === d.shipmentId && o.orderId === d.orderId && o.type === 'DFT' && o.status === 'issued'))
                fail('该订单已有已签发汇票，请先作废对应汇票', 'PRECONDITION');
            const lcBlockingPresentation = readLetterOfCredits(root).find(lc =>
                (!d.orderId || lc.orderIds.includes(d.orderId))
                && (lc.presentations || []).some(pr =>
                    pr.shipmentId === d.shipmentId
                    && (
                        pr.result === 'honoured'
                        || (!lc.cancelled && (
                            pr.result === 'pending'
                            || pr.result === 'complying'
                            || (pr.result === 'discrepant' && (pr.discrepancyAction?.kind === 'waiverRequested' || pr.discrepancyAction?.kind === 'collection'))
                        ))
                    ),
                ),
            );
            if (lcBlockingPresentation)
                fail(`该出运已在信用证 ${lcBlockingPresentation.lcNo || lcBlockingPresentation.code} 登记有效交单或承付，单据不能直接作废`, 'PRECONDITION');
            if (d.invoiceId) {
                const inv = get(root.invoices, d.invoiceId, '应收来源');
                const claimIds = new Set((root.platform?.claims || []).filter(c => c.invoiceId === inv.id && c.state !== 'Cancelled').map(c => c.id));
                const hasCredit = (root.platform?.credits || []).some(c => claimIds.has(c.claimId) || c.sourceInvoiceId === inv.id);
                const hasCreditApplication = (root.platform?.creditApplications || []).some(a => a.invoiceId === inv.id && isCreditApplicationActive(root, a));
                const hasFinanceFacts = Boolean(inv.bankCharges?.length)
                    || Boolean(inv.writeoffs?.length)
                    || (root.financeReversals || []).some(r => r.kind === 'allocation' && r.invoiceId === inv.id);
                if ((isRecognizedMistInvoice(inv) && inv.open !== inv.amount) || root.allocations.some(a => a.invoiceId === inv.id) || hasFinanceFacts || claimIds.size || hasCredit || hasCreditApplication)
                    fail('CI已有收款、索赔或贷项事实，或已登记费用与冲减，请先走财务更正');
                if ((root.fxRevaluations || []).some(rv => !rv.voided && (rv.lines || []).some(l => l.kind === 'receivable' && l.refId === inv.id)))
                    fail('该 CI 关联应收已纳入未作废的期末调汇，请先由财务作废对应期末调汇后再作废 CI', 'PRECONDITION');
                assertOrderFundingAfterInvoiceRemoval(root, inv.id);
                inv.voidedAt = ctx.now;
                inv.voidReason = reason;
                inv.voidedBy = ctx.actorName;
                inv.voidedById = ctx.actorId;
                inv.voidSourceDocumentId = d.id;
                inv.open = 0;
            }
            d.status = 'void';
            // Only the documents that gate departure send an undeparted shipment back to preparation.
            if (s.state !== 'departed' && ['CI', 'PL', 'BL', 'CO', 'OTHER'].includes(d.type)) { s.state = 'preparing'; delete s.documentsSentAt; }
            audit(root, ctx, 'document', d.id, `单据作废：${reason}`);
            return { id: d.id };
        }
        default: return fail('未知履约操作');
    }
}
