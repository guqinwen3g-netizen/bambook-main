import {applyGarmentMaterial,garmentMaterialUses,type GarmentMaterialUse,type GarmentMaterialCommand} from './mistGarmentMaterials';
import { applyGarmentTrimTask, type GarmentTrimTask, type GarmentTrimTaskCommand, type TrimNoticeArtifact } from './mistGarmentTrimTasks';
import {applyDevelopmentReferenceCommand,type DevelopmentReferenceCommand,type DevelopmentSampleReference} from './mistDevelopmentSampleReferences';
import {applyDevelopmentTaskEnd,applyDevelopmentTaskReopen,closeDevelopmentFactoryTasks,developmentFactoryWorkBlocker,type DevelopmentTaskEnd,type DevelopmentTaskEndCommand,type DevelopmentTaskLifecycleEvent,type DevelopmentTaskResolution} from './mistDevelopmentTaskLifecycle';
import type {OrderMainApprovalSource} from './mistOrderApprovalSource';
import type {MistOrderFlow} from './mistOrderFlow';
import {applyDevelopmentIncomingCommand,type DevelopmentIncomingCommand} from './mistDevelopmentIncoming';
import {developmentReopenSource,type DevelopmentClosure,type DevelopmentLifecycleEvent} from './mistDevelopmentLifecycle';
import {dueAfterAcceptance,type ReceivableDueCondition} from './mistTradeTerms';
import {notifyMist,notificationOwners} from './mistNotifications';
import {aggregateProductionProgress} from './mistProductionQuantity';
import {applyInternalDeliveryCommand,assertInternalDeliveryIntegrity,internalDeliveryState,syncInternalDeliveryTasks,isInternalDeliveryTask,type InternalDelivery,type InternalDeliveryCommand} from './mistInternalDelivery';
import {syncClaimReplacementShipments,type ClaimReplacementSource} from './mistClaimReplacement';
import {claimRecoveryReceiptUsedMinor} from './mistClaimRecoveryReceipts';
import {applyInternalFabricCommand,internalFabricCommandPermission,normalizeGarmentFulfillment,normalizeInternalSupply,internalFabricDeliveryState,type GarmentFulfillmentFields,type MistInternalFabricAllocation,type InternalFabricCommand} from './mistInternalFabric';
import {sampleSendPurpose,sampleSendBlocker,type SampleSendPurpose} from './mistSampleSending';
import type {MistBusinessClock} from './mistBusinessClock';
import{stableJson}from'./stableJson';
import { MIST_FINANCE_SCOPES } from './mistFinancePermissions';
import { normalizeFabricQcMeasurements } from './mistQcInspection';
import {applyOpeningCommand,mistPayerMatchesInvoice,type OpeningCommand} from './mistOpeningBalance';
import {developmentCharged,developmentDomain,developmentInitiator,emptyFabricRequirements,fabricRequirementError,validFabricSample,sampleUnitAllowsDecimal,type DevelopmentDomain,type DevelopmentInitiator,type DevelopmentRequestType,type FabricDevelopmentRequirements} from './mistDevelopmentDomain';
import { relationHoldReason, supplierRelationArchivedReason } from './mistRelationHold';
import {demoAccountRef,ownerChangeText,resolveMember,setMemberGroups,type MistMemberDirectoryEntry,type MistMemberGroupAssignment} from './mistAccounts';
import { supplierBusinessDay, productionSupplierUnavailableReason, supplierUnavailableReason } from './mistSupplierStatus';
import {assignFactoryLetters,defaultFactoryTask,developmentClosure,developmentRoundBlocker,duplicateRoundFactories,factoryTaskError,factoryTaskNote,factoryTaskSync,factoryTaskSyncBlocker,minorVersionBlocker,minorVersionLabel,minorVersions,nextRoundNumber,nextPhysicalVersionNumber,physicalVersionLabel,roundVersionLabel,type FactoryTaskInput} from './mistDevelopmentRounds';
import {createFulfillmentState,applyFulfillmentCommand,applyFulfillmentSampleMove,ensureDevelopmentQcTasks,recordDevelopmentQcOnTasks,fulfillmentCommandPermission,assertProductionTransition,fulfillmentProductionFact,fulfillmentProductionColumn,type FulfillmentState,type FulfillmentCommand} from './mistFulfillment';
import {createMarketState,applyMarketCommand,backfillQuoteLineFamilies,marketCommandPermission,type MarketState,type MarketCommand} from './mistMarket';
import {createCrmState,applyCrmCommand,crmCommandPermission,MAX_CRM_FOLLOWUPS,type CrmState,type CrmCommand} from './mistCrm';
import {crmCalendarTaskLinks} from './mistCrmCalendar';
import {seedDemoModules,DEMO_SEED_VERSION} from './mistDemoSeed';
import {mistBusinessDate,isCalendarDay,shiftCalendarDay,nextYearCode,nextDayCode,nextSerialCode} from './mistBusinessClock';
import {applyDocumentGeneration,documentGenerationPermission,type DocumentGenerationCommand} from './mistDocumentGeneration';
import {applySealCommand,applySealedCommand,requestsSeal,sealCommandPermission,unsealDraft,type MistSeal,type MistSealStamp,type MistSealUse,type SealCommand} from './mistSeals';
import type {MistDecisionSignature} from './mistSignatures';
import {applyPeriodClose,assertClosedPeriodsUntouched,type PeriodClose,type PeriodCloseCommand} from './mistPeriodClose';
import {devStageHandoverBlocker,devStagePendingHandovers,devStagePlanError,devStagesOf,normalizeDevStagePlan,type DevStage,type DevStageHandover,type DevStagePlan} from './mistDevelopmentStages';
import {createEmailState,applyEmailCommand,emailCommandPermission,seedEmailExamples,type EmailState,type EmailCommand} from './mistEmail';
import {createPlatformState,applyPlatformCommand,isCreditApplicationActive,platformCommandPermission,platformCreditAppliedMinor,platformCreditEffectiveAmount,getRequiredBusinessNumberPlan as platformBusinessNumberPlan,platformBusinessDate,type PlatformState,type PlatformCommand} from './mistPlatform';
import type {MistCreditDocumentIssue} from './mistCreditDocuments';
import {DEV_NOTICE_TEMPLATE_VERSION,developmentNoticeBlocker,developmentNoticeContent,developmentNoticeFingerprint,developmentNoticeNo,type DevNoticeArtifact,type DevNoticeRecord,type DevNoticeSnapshot} from './mistDevelopmentNotice';
import {normalizeOrderLineSampleGate,type OrderLineSampleGate} from './mistOrderSampleGate';
import {isActiveReviewEscalation,type MistReviewEscalation,type MistReviewTask} from './mistReview';
import { getMistReviewTasks } from './mistReviewTasks';
export { getMistReviewTasks } from './mistReviewTasks';

export const MAX_PERSONAL_CALENDAR_PER_USER = 500;
export const MAX_CALENDAR_EVENTS = 5000;
export const MAX_PERSONAL_TASKS_PER_USER = 500;
export const MAX_PERSONAL_TASKS_GLOBAL = 5000;
import {DEVELOPMENT_BILLING_LOCK,billingTotals,developmentBillingSettled,developmentSamplesOf,makingFeeBlocker,unbilledDevelopmentCharges,type MistDevBilling} from './mistDevelopmentBilling';
import {confirmationNeedsForms,developmentVersionSamples,sampleDispatchBlocker,sampleFormBlocker,sampleRef,type MistSampleDispatch,type MistSampleFee,type MistSampleRef} from './mistDevelopmentSamples';
import {assertOrderLineSource,type OrderLineSource} from './mistOrderSource';
import {lineQuantityFromBreakdown,type OrderLineBreakdown} from './mistOrderBreakdown';
import {isLineClosed} from './mistOrderClosure';
import {quotationContract} from './mistTradeTerms';
import {normalizeOrderLineNameEn,normalizeOptionalOrderDate,normalizeOrderLineNote,createOrderGovernance,assertOrderConfirmationEmails,applyOrderGovernanceCommand,orderGovernancePermission,assertOrderApproved,assertOrderWritable,assertOrderNotTerminated,assertMistOrderApproved,assertMistOrderOpen,type OrderGovernanceFields,type OrderGovernanceCommand,type OrderGovernanceInput} from './mistOrderGovernance';
import {createMistOrderRecords} from './mistOrderCreation';
export {assertMistOrderApproved,assertMistOrderOpen} from './mistOrderGovernance';
export {createMistOrderRecords} from './mistOrderCreation';
import {createOrderFundingState,applyOrderFundingCommand,assertOrderDepositCovered,assertOrderFundingIntegrity,assertOrderFundingAfterInvoiceRemoval,advanceBalances,lcReceiptReconciliationProblem,type OrderFundingState,type OrderFundingCommand} from './mistOrderFunding';
import {applyAgentProposalCommand,agentProposalCommandPermission,type AgentProposal,type AgentProposalCommand} from './mistAgentProposals';
import type { AgentTaskCommand } from './mistAgentTasks';
import {applyCustomerStatementCommand,type CustomerStatementCommand,type CustomerStatementRecord} from './mistCustomerStatement';
import {applyLcCommand,type LcCommand,type MistLetterOfCredit} from './mistLetterOfCredit';
import {applyRfqCommand,rfqCommandPermission,type RfqCommand,type MistRfq} from './mistSourcing';
import {applyHandoverCommand,handoverCommandPermission,type HandoverCommand} from './mistHandover';
import {applyTeamCommand,teamCommandPermission,type TeamCommand} from './mistTeam';
import {applyTeamScopeCommand,teamScopeCommandPermission,type MistTeamScope,type TeamScopeCommand,type TeamScopeTeam} from './mistTeamScope';
import {applyOrderCostCommand,orderCostCommandPermission,type OrderCostCommand,type OrderCostState} from './mistOrderCost';
import {applyReportScheduleCommand,reportSchedulePermission,type ReportScheduleCommand,type MistReportSchedule} from './mistReportSchedules';
import {applyOrderSplitCommand,orderDownstreamFacts,type OrderSplitCommand} from './mistOrderSplit';
import {applySampleRequestCommand,sampleRequestCommandPermission,type SampleRequestCommand,type MistSampleRequest} from './mistSampleRequests';
import {applyFxRateCommand,assertOpenFxRevaluationsUntouched,type FxPeriodRate,type FxRateCommand,type FxRevaluation} from './mistFxRates';
import {createExportRebateState,applyExportRebateCommand,rebateReceiptUsedMinor,type ExportRebateState,type ExportRebateCommand} from './mistExportRebate';
import {applyDomesticTradeCommand,type DomesticTradeCommand} from './mistDomesticTrade';
import {
  MistCommandError,
  isRecord,
  mistMoneyMinor,
  lineAmountMinor,
  lineAmount,
  mistFxRate,
  mistFxLockUsage,
  mistReceiptSettledMinor,
  mistBankAccountBalances,
  assertAccountUsable,
  assertFxSoldAccountNonNegative,
  isActiveMistInvoice,
  isRecognizedMistInvoice,
  isOverdueMistInvoice,
  isPendingFinanceMistInvoice,
  MIST_BANK_CHARGE_LIMIT,
  mistInvoiceBankChargeMinor,
  mistAllocationReceiptMinor,
  MIST_WRITEOFF_DIFFERENCE_LIMIT,
  WRITEOFF_LABEL,
  mistInvoiceWriteoffMinor,
  MIST_LOGISTICS_DUTY,
  mistOrderOwnerIds,
  effectiveOrderLineDue,
  orderDueSummary,
  mistPaymentReverseBlock,
  mistFinanceCommandPermission,
  mistPlaceholderImage,
  MIST_ORDER_CHECKLIST,
} from './mistWorkspacePure';
export {
  MistCommandError,
  mistMoneyMinor,
  lineAmountMinor,
  lineAmount,
  mistFxRate,
  mistFxLockUsage,
  mistReceiptSettledMinor,
  mistBankAccountBalances,
  assertAccountUsable,
  assertFxSoldAccountNonNegative,
  isActiveMistInvoice,
  isRecognizedMistInvoice,
  isOverdueMistInvoice,
  isPendingFinanceMistInvoice,
  MIST_BANK_CHARGE_LIMIT,
  mistInvoiceBankChargeMinor,
  mistAllocationReceiptMinor,
  MIST_WRITEOFF_DIFFERENCE_LIMIT,
  WRITEOFF_LABEL,
  mistInvoiceWriteoffMinor,
  MIST_LOGISTICS_DUTY,
  mistOrderOwnerIds,
  effectiveOrderLineDue,
  orderDueSummary,
  mistPaymentReverseBlock,
  mistFinanceCommandPermission,
  mistPlaceholderImage,
  MIST_ORDER_CHECKLIST,
} from './mistWorkspacePure';
import {createPayablesState,applyPayablesCommand,type PayablesState,type PayablesCommand} from './mistPayables';

/** Mist's typed business workspace. Shared by its API and the approved frontend. */
export type MistTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'bad' | 'ai';
/** Placeholder picture keys; 'fabric' has no garment picture and renders as a fabric icon. */
export type MistImage = 'coat' | 'blazer' | 'suit' | 'clay' | 'fabric';
export type MistBusinessNumberPrefix = 'CLM' | 'RT' | 'PV';
export type MistContext = {
  id: () => string; now: string; actorName: string; actorId?: string; auditNow?: string;
  trimTaskNotice?: TrimNoticeArtifact;
  /** 服务端从实时读投影生成，不能由命令 payload 扩大；不重构共享通知的数据模型。 */
  visibleNotificationIds?: string[];
  /** 服务端按当前操作人可维护客户范围生成（仅限服务端注入，绝不接受命令 payload）；转 CRM 同名客户查重据此决定是否回显名称与编码。 */
  readableCustomerIds?: string[];
  /** 服务端按当前操作人权限与客户管辖范围生成（仅限服务端注入，绝不接受命令 payload）；控制邮件跟进是否同步写入 crm.followUps。 */
  canRecordCustomerFollowUp?: boolean;
  /** 服务端按当前受限数据范围生成（仅限服务端注入，绝不接受命令 payload）；限定 fulfillment.samples.sync 仅同步当前账号可写开发案。 */
  allowedSyncDevIds?: ReadonlySet<string>;
  /** Trusted server read projection for weekly output; never accepted from command payload. */
  teamReportInput?: import('./mistTeam').TeamReportInput;
  /** 本公司在用的人事小组（服务端按当前公司加载），小组范围命令据此核对小组归属。 */
  teams?: TeamScopeTeam[];
  /** 服务端按本次执行账号的实时有效权限生成；领域处理内二次校验用，缺省视为无权（失败关闭）。 */
  can?: (scope: string) => boolean;
  consumeBusinessNumber?: (prefix: MistBusinessNumberPrefix) => string;
  /** 服务端按委托身份设置：本次写入经 Agent 发起；领域处理据此限制 Agent 提议的创建与处理。 */
  viaAgent?: boolean; agentSessionId?: string; agentIdentity?:{id:string;name:string}; agentTaskId?: string; agentTaskSourceRevision?: number;
  creditDocumentIssue?: MistCreditDocumentIssue;
  /** 盖章单据：仓储按冻结快照渲染并写入私有文件后放入，领域层核对后落账（见 mistSeals）。 */
  sealStamp?: MistSealStamp;
  /** 服务端按本次执行时的所有者、授权成员、账号状态与业务组构建（包 A）；负责人/经手人只能从这里按账号 ID 选，缺省一律拒绝。 */
  members?: MistMemberDirectoryEntry[];
  authority?: { supplier: Record<string,{version:number;userIds:string[]}>; /** Current server-verified professional QC transfer recipients; never accepted from a command payload. */ qcAssigneeIds?:{garment:string[];fabric:string[]}; claimReviewerId?:string; claimReviewerIds?:string[]; businessReviewerId?:string; businessReviewerIds?:string[]; orderReviewerIds?:{garment:string[];fabric:string[]}; orderMainApprovalSources?:Partial<Record<'garment'|'fabric',OrderMainApprovalSource>>; /** 付款申请分档审批人：服务端按申请人与各档权限重建（见 mistPayables 付款审批分档）。 */ paymentTierReviewerIds?:Partial<Record<'pay_lt5'|'pay_gt5'|'pay_new_supplier',string[]>>; /** 风险处理与审批：服务端按当前账号岗位权限与部门主管路由重建，不接受 payload。 */ risk?:{ all:boolean; orders:boolean; customers:boolean }; riskReviewerIds?:string[] };
};
export type DevelopmentValues = {
  domain?:DevelopmentDomain; sampleForm?:string; sampleUnit?:string; targetCurrency?:string; targetUnit?:string; fabricRequirements?:FabricDevelopmentRequirements;
  name: string; customer: string; style: string; season: string; category: string;
  kind: 'new' | 'rev' | 'copy'; fabric: string; color: string; target: string;
  sizeBase: string; goal: string; factories: string[]; due: string;
  collaborators: string[]; sampleQuantity: number; sourceDevId?: string; sourceVersionId?: string; sourceProductId?: string;
  /** 发起方（BB-DEV-1）：客户要求须有客户与要求类型；内部需求无客户，须有内部需求方。 */
  initiator?: DevelopmentInitiator; requestType?: DevelopmentRequestType; requestNote?: string;
  requester?: string; requesterId?: string; charged?: boolean;
  /** 面料分段委外：建案首轮按此工序链出一个版本；不填为并行比样。 */
  stages?: DevStagePlan[];
};
export type MistFile = { id: string; name: string; mimeType: string; size: number; storageKey: string; createdAt: string; uploadedBy?: string; url?: string; /** Computed from original bytes by the server, never a caller-supplied authority. */ sha256?: string };
export type MistDraft = { id: string; values: DevelopmentValues; fileIds: string[]; updatedAt: string; /** Server-assigned creator; old drafts may not have attribution. */ ownerId?: string };
export type MistConfirmation = { id: string; result: 'approved' | 'needs_adjustment' | 'rejected'; confirmer: string; organization: string; confirmedAt: string; basis: string; originalText: string; recordedAt: string; recordedBy: string;
  /** BB-DEV-6：面料版本有多条实物时，本次确认针对的准确实物（记录时快照编号与形态）。旧记录没有该字段。 */
  samples?: MistSampleRef[] };
export type MistQc = {
  result: 'pass' | 'conditional' | 'reject'; reviewer: string; reviewedAt: string; report: string; opinion: string;
  fabricMeasurements?:Array<{property:string;actual:number;unit:string}>;
  measurements?: Array<{ point: string; standard: number; actual: number; tolerance: number }>;
  appearanceDefects?: number;
};
export type MistVersion = {
  materialUses?:GarmentMaterialUse[];
  /** factoryId：工厂的供应商 ID（稳定引用）；factory 为供应商当前显示名，供应商改名时同步。 */
  factoryId: string;
  id: string; devId: string; label: string; factory: string; sample: string; sampleQuantity: number;
  sampleForm?:string; sampleUnit?:string; sampleLocation?:string; sampleColor?:string; fabricRequirements?:FabricDevelopmentRequirements;
  size: string; fabric: string; img: MistImage; fileIds: string[]; returnedAt: string | null;
  qc: MistQc | null; confirmations: MistConfirmation[]; archivedAt: string | null; note: string;
  confirmationDraft?: Omit<MistConfirmation, 'id' | 'recordedAt' | 'recordedBy'>;
  /** 所属轮次（BB-DEV-2 起建立的版本才有；历史版本按原版本号展示）。 */
  roundId?: string; factoryLetter?: string;
  /** 历次 QC（整改复检前的结论保留在这里，最新结论仍在 qc）。 */
  qcHistory?: MistQcRecord[];
  /** QC 不通过后的处理：整改复检（仅成衣）/ 重新打样（开新一轮）/ 放弃本版。 */
  qcDecision?: MistQcDecision;
  /** 本厂在本轮的任务（BB-DEV-3）：建轮时复制的共同要求、差异要求与样品要求。改共同要求后需逐厂同步才更新。 */
  task?: MistFactoryTask;
  /** Explicit factory work end; distinct from QC, archive and the whole-case gate. */
  taskEnd?:DevelopmentTaskEnd;
  /** 本厂本轮的试样通知单（BB-DEV-4），每次生成追加一份，旧版保留。 */
  notices?: DevNoticeRecord[];
  /** 服装小版本（BB-DEV-5）：在大版本上记录小调整生成 R4-A.1、.2…；沿用大版本实物与 QC 结论，需求方确认单独记录。 */
  minor?: MistMinorVersion;
  /** BB-DEV-8：从本版准确实物寄出的记录；每条对应样品仓库一条寄出流水。 */
  dispatches?: MistSampleDispatch[];
  /** 面料分段委外：本版的工序链（织造 → 染整 …），factoryId 为末道出样工厂；前道只登记交接，不单独出版本。 */
  stages?: DevStage[];
  stageHandovers?: DevStageHandover[];
};
export type MistMinorVersion = { parentVersionId: string; seq: number; change: string; recordedAt: string; recordedBy: string };
export type MistFactoryTask = { commonRequirements: string; extraRequirements: string; sampleForm: string; sampleQuantity: number; sampleUnit: string; dueDate: string; syncedAt: string; syncedBy: string };
export type MistQcDecisionKind = 'rework' | 'resample' | 'abandon';
export type MistQcDecision = { kind: MistQcDecisionKind; note: string; decidedAt: string; decidedBy: string; roundId?: string };
export type MistQcRecord = MistQc & { decision?: MistQcDecision };
/** 开发轮次：一批共同要求，可派给多家工厂；每家工厂在本轮形成一个大版本 R{轮次}-{字母}。 */
export type MistRound = {
  id: string; devId: string; number: number; requirements: string; fileIds: string[];
  /** 参与工厂的供应商 ID。 */
  referenceVersionIds: string[]; factories: string[]; targetDate: string;
  createdAt: string; createdBy: string;
  /** 最近一次修改共同要求（不会自动覆盖已有工厂任务）。 */
  requirementsUpdatedAt?: string; requirementsUpdatedBy?: string;
  /** 分段委外轮次的工序链；没有时为并行比样。 */
  stages?: DevStagePlan[];
};
export type MistDev = {
  /** owner 为负责人显示名快照，ownerId 为负责人账号。 */
  id: string; code: string; name: string; style: string; owner: string; ownerId: string; due: string; dueRel: string;
  stage: number; state: string; tone: MistTone; ver: string; fac: number; img: MistImage;
  factory: string; sample: string; fabric: string; goal: string; customer: string; customerId: string;
  currentVersionId: string | null; versionIds: string[]; values: DevelopmentValues; fileIds: string[];
  createdAt: string; updatedAt: string;
  /** 工厂（供应商 ID）→ 本案固定字母；首次参与时分配，之后不变。 */
  factoryLetters?: Record<string, string>;
  /** 整案只由业务员显式结束/恢复；版本认可、转档或财务结果不自动结束整案。 */
  closure?: DevelopmentClosure;
  /** Reference relations retain the original sample identity and never create stock. */
  sampleReferences?:DevelopmentSampleReference[];
  trimTasks?: GarmentTrimTask[];
  /** BB-DEV-9：开发费用（制作费）、开票申请与销账结案；只有收费案使用。 */
  billing?: MistDevBilling;
};
/** ord10：寻样答复的候选面料，可关联供应商与面料档案。 */
export type MistFabricCandidate = { id: string; supplierId: string; supplier: string; productId?: string; article: string; price: string; currency: string; moq: string; leadDays: string; note: string; priceMasked?: boolean; supplierMasked?: boolean };
export type MistFabric = { id: string; code: string; name: string; owner: string; ownerId: string; due: string; state: string; tone: MistTone; sub: string; request: string; answer: string; confirmed: boolean; fileIds: string[];
  candidates?: MistFabricCandidate[]; chosenCandidateId?: string; cancelled?: { reason: string; at: string; actor: string } };
export type MistOrderLine = GarmentFulfillmentFields & { id: string; orderId: string; name: string; nameEn?: string; style: string; img: MistImage; qty: number; unit: string; price: number; made: number; qc: number; /** 条目独立客户交期（YYYY-MM-DD）；为空时继承表头 order.due。 */ due?: string; /** 条目备注 / 客户行号 / 参考去向（选填，最多 300 字）。 */ note?: string; sampleGate?: OrderLineSampleGate };
export type MistChecklistItem = { id: string; label: string; done: boolean; note: string; actor?: string; at?: string };
export type MistOrder = {
  /** 贸易范围：缺省一律视为出口（'export'）；'domestic' 为纯内销轻路径。 */
  tradeScope?: 'export' | 'domestic';
  /** 客户 PO 下单日期（YYYY-MM-DD，选填）。 */
  orderDate?: string;
  /** Supporting originals, separate from the approved commercial contract snapshot. */
  fileIds?: string[];
  replacementSource?:ClaimReplacementSource;
  governance?:OrderGovernanceFields;
  id: string; code: string; type: 'garment' | 'fabric'; customerId: string; customer: string;
  season: string; lines: number; qty: number; amount: number; currency: string; due: string;
  progress: number; state: string; tone: MistTone; owner: string; img: MistImage;
  /** 负责人账号（owner 为显示名快照）：按账号选择，服务端校验为本公司有效成员。 */
  ownerId: string;
  checklist: MistChecklistItem[]; handoffAt: string | null; createdAt: string; updatedAt: string;
};
export type MistProduction = { sourcePurchaseId?:string; id: string; code: string; orderId: string; lineId: string; order: string; name: string; factory: string; qty: number; due: string; pct: number; img: MistImage; col: 'cut' | 'sew' | 'finish' | 'qc' | 'done'; risk?: string; startDate?: string;
  /** 来源合同取消（含转给其他供应商）后关闭；保留历史样品/QC 记录，不再计入生产、出运与订单状态。 */
  closed?: { at: string; actor: string; reason: string } };
export const openProductions = (state: Pick<MistState,'productions'>) => state.productions.filter(job => !job.closed);
export type MistPayment = { id: string; code: string; date: string; payee: string; amount: number; currency: string; ref: string;
  /** finance：财务在付款凭证页登记；旧凭证无此字段。reversalOf：本凭证是对该凭证的反向冲回记录（金额为负）。 */
  origin?: 'finance'; reversalOf?: string;
  /** 该笔付款从哪个公司银行账户付出（财务逐笔归属）；反向冲回凭证沿用原凭证的账户。 */
  accountId?: string };
/** Read-only, scoped view of a receipt shared with hidden business; never a replacement for its original total or balance. */
export type MistPartialReceipt = { id: string; code: string; date: string; payer: string; currency: string; visibleAllocatedAmount: number; hiddenCount: number };
export type MistReceipt = { id: string; code: string; date: string; payer: string; amount: number; remaining: number; currency: string; ref: string; state: 'unmatched' | 'suggested' | 'matched'; suggest?: string; confidence?: number;
  /** 到账进入的公司银行账户（财务逐笔归属）。 */
  accountId?: string };
/**
 * 公司银行账户台账。一个账户一个币种；期初余额为期初日期当天开始前的银行余额（可为负，如透支）。
 * 账户余额 = 期初 + 已归属到账 − 已归属付款（付款冲回的负额凭证自然加回）。不按汇率折算，不用收款减付款猜余额。
 */
export type MistBankAccount = { id: string; code: string; name: string; bankName: string; accountNo: string; currency: string; openingDate: string; openingBalance: number; createdAt: string; actor: string; actorId?: string; updatedAt?: string;
  /** 销户：须余额为零、销户日之后无流水；销户后不再记入新流水、结汇或归属，可按原因恢复（银行撤销销户或登记错误）。 */
  closed?: { date: string; at: string; actor: string; reason: string } };
export type MistBankAccountBalance = { account: MistBankAccount; receipts: number; payments: number; receiptCount: number; paymentCount: number; fxIn: number; fxOut: number; balance: number };
/**
 * 锁汇 / 结汇记录。锁汇：与银行约定的远期汇率合同（原币金额 × 锁定汇率 = 合同本币金额），不动账户余额。
 * 结汇：按银行水单登记实际卖出的原币与入账本币，原币账户减少、本币账户增加；汇率由两笔实际金额得出，不估算。
 * 登记错误另记冲回（reversed），原记录保留。
 */
export type MistFxRecord = { id: string; code: string; kind: 'lock' | 'settlement'; date: string; bankName: string; currency: string; amount: number; localCurrency: string; localAmount: number; rate: string; ref: string; note: string;
  settleBy?: string; fromAccountId?: string; toAccountId?: string; lockId?: string;
  /** 结汇对应的到账流水与分配原币金额（登记时选择，合计不超过卖出金额；未分配部分在报表单列）。冲回结汇即释放。 */
  receipts?: Array<{ receiptId: string; amount: number }>;
  createdAt: string; actor: string; actorId?: string; reversed?: { at: string; actor: string; reason: string } };
const FX_RATE_SCALE = BigInt(1000000);
function parseFxRateScaled(rate: string): bigint {
  const [w, f = ''] = rate.split('.');
  return BigInt(w) * FX_RATE_SCALE + BigInt(f.padEnd(6, '0'));
}
/** 按 6 位小数的汇率字符串换算本币（分），四舍五入；只用于锁汇合同金额，不用于估算余额。 */
export function mistFxLocalMinor(amountMinor: number, rate: string): number {
  if (!/^\d{1,6}(\.\d{1,6})?$/.test(rate) || !(Number(rate) > 0)) throw new MistCommandError('VALIDATION', '汇率须为正数，最多 6 位小数');
  const out = (BigInt(amountMinor) * parseFxRateScaled(rate) + BigInt(500000)) / FX_RATE_SCALE;
  if (out > BigInt(Number.MAX_SAFE_INTEGER)) throw new MistCommandError('VALIDATION', '金额超出支持范围');
  return Number(out);
}
export type MistInvoice = { id: string; code: string; orderId: string; order: string; customer: string; due: string; amount: number; open: number; currency: string;
  /** 外部/自编商业发票号（选填，供多套单据/外销商业发票对照）。 */
  externalRef?: string;
  receivableDueCondition?:ReceivableDueCondition;
  /** Response-only minimum source for invoice readers; never grants shipment or POD-file access. */
  receivableDueSource?:{sourceCurrent:boolean;shipmentId?:string;deliveryAt?:string};
  dueConfirmation?:MistReceivableDueConfirmation;
  dueHistory?:Array<MistReceivableDueConfirmation&{replacedAt:string;replacedBy:string;replacedById?:string;replacementReason:string}>;
  /** 开票业务日（YYYY-MM-DD，上海时区）；期末调汇按此判断截至月末的应收。 */
  /** 开票发起账号；旧记录不按显示名反推。 */ issuedById?: string;
  issuedAt?: string; voidedAt?: string; voidReason?: string; voidedBy?: string; voidedById?: string; voidSourceDocumentId?: string;
  /** 客户汇款被中间行 / 收款行扣费造成的短收：财务凭已核销的到账登记，计入订单费用而非冲减收入。 */
  bankCharges?: MistInvoiceBankCharge[];
  writeoffs?: MistInvoiceWriteoff[];
  /** BB-DEV-9：开发费用应收票据回链来源开发案（这类票据没有订单，orderId 为空）。 */
  devId?: string;
  /** ord18：样品费发票回链索样申请（无订单）。 */
  sampleRequestId?: string;
  developmentChargeIds?: string[]; fileIds?: string[];
  /** 期初未结应收：没有系统内订单，直接归属客户（见 mistOpeningBalance）。 */
  customerId?: string; opening?: { originalAmount: number; note: string; registeredAt: string; registeredBy: string; registeredById?: string };
  /** CI 签发形成的应收须经财务确认：pending 待确认、confirmed 已确认、rejected 已驳回（同时作废、CI 退回草稿）。 */
  financeStatus?: MistReceivableFinanceStatus; sourceDocumentId?: string;
  /** CI 开票时各订单条目单价（lineId → 单价）；条目分摊已开金额的权重。旧记录没有，则按当前单价分摊。 */
  issuedLinePrices?: Record<string, number>;
  financeConfirmedAt?: string; financeConfirmedBy?: string; financeConfirmedById?: string;
  financeRejectedAt?: string; financeRejectedBy?: string; financeRejectedById?: string; financeRejectReason?: string;
  /** 发票类型：缺省为出口商业发票（export_ci）；domestic_vat 为纯内销国内含税发票。 */
  invoiceKind?: 'export_ci' | 'domestic_vat';
  /** 国内含税发票增值税率（%，如 13 / 9 / 6 / 3 / 0）与销项税额（人民币元）。 */
  vatRate?: number; taxAmount?: number; vatInvoiceNo?: string; domesticShipmentId?: string; domesticNote?: string };
export type MistReceivableDueConfirmation={acceptanceDate:string;basis:string;due:string;shipmentId:string;sourceDocumentId:string;deliveryAt:string;at:string;actor:string;actorId?:string;reason?:string};
export type MistReceivableFinanceStatus = 'pending' | 'confirmed' | 'rejected';
export type MistInvoiceBankCharge = { id: string; receiptId: string; amount: number; currency: string; reason: string; at: string; actor: string; actorId?: string; reversed?: { at: string; actor: string; reason: string } };
/**
 * Receipt → invoice allocation. amount / currency are in the invoice currency. A cross-currency allocation (customer paid a USD
 * invoice in EUR) also records receiptAmount in the receipt currency and the agreed rate (invoice currency per 1 receipt
 * currency) with its evidence; receipt-side balances use receiptAmount (see mistAllocationReceiptMinor).
 */
export type MistAllocation = { id: string; receiptId: string; invoiceId: string; amount: number; currency: string; createdAt: string; actor: string; payerBasis?:string; receiptAmount?: number; receiptCurrency?: string; rate?: string; rateBasis?: string };
/** Small difference (尾差) or bad debt written off on an invoice; reduces the open balance, reversible with a reason. */
export type MistInvoiceWriteoff = { id: string; kind: 'difference' | 'badDebt' | 'correction'; amount: number; currency: string; reason: string; at: string; actor: string; actorId?: string; reversed?: { at: string; actor: string; reason: string } };
/**
 * 核销 / 付款冲回记录。原记录不删除不改写：核销冲回后原核销整条快照保存在 allocation 中、
 * 退出当前核销集合（流水余额与发票未收按剩余有效核销回算）；付款冲回另记一张负额反向凭证（voucherId）。
 */
export type MistFinanceReversal = { id: string; kind: 'allocation' | 'payment'; targetId: string; amount: number; currency: string; reason: string; at: string; actor: string; actorId?: string;
  allocation?: MistAllocation; receiptId?: string; invoiceId?: string; voucherId?: string };
export type MistCustomer = { id: string; name: string; code: string; country: string; city: string; industry: string; owner: string; /** 同 MistOrder.ownerId。 */ ownerId: string; grade: string; currency: string; terms: string; incoterm: string; categories: string; creditLimit: number; since: string };
export type MistContact = { id: string; customerId: string; name: string; role: string; email: string; phone: string; tone: MistTone };
export type MistEvent = { id: string; entityType: string; entityId: string; actor: string; at: string; text: string; fileIds: string[]; businessRef?: { kind: 'opportunity' | 'followUp'; id: string };developmentLifecycle?:DevelopmentLifecycleEvent;orderFlow?:MistOrderFlow;developmentTaskLifecycle?:DevelopmentTaskLifecycleEvent; sourceEmailId?: string; sourceEmailAccountId?: string; supervisionTaskId?: string };
export type MistTarget = { view: string; id?: string; section?: string; versionId?: string; customerId?: string; orderLineId?: string; productionId?: string };
/**
 * 工作事项必须写明由谁处理：assigneeIds 为指定账号；permission 为「持有该权限的任何人」（岗位事项，如财务开票、后勤接手）。
 * 两者都为空的事项不进入任何人的「我的工作」和侧栏数字。
 */
export type MistTask = { id: string; title: string; due: string; done: boolean; kind: string; target: MistTarget; assigneeIds: string[]; permission?: string; note?: string; /** 勾选完成的时间与人（周报统计用；旧事项无此字段）。 */ doneAt?: string; doneBy?: string };
export type MistNotification = { recipientIds: string[]; readBy?: Record<string, string>; id: string; title: string; detail: string; at: string; readAt: string | null; target: MistTarget; category?:'qc'|'shipping'|'suggestion'|'general' };
/** ownerId：日程归属人（mar60，只看我的）；旧日程没有时视为公司共享。 */
/** mar60：参与人（本公司成员）、提前提醒（分钟）、重复（每周 / 每月，至结束日；读取时展开）。 */
export type MistCalendarEvent = { id: string; sourceTaskId?: string; title: string; date: string; time: string; note: string; target?: MistTarget; ownerId?: string; owner?: string;
  participants?: Array<{ id: string; name: string }>; remindMinutes?: number; repeat?: { every: 'week' | 'month'; until: string } };
export type MistCompanyProfile={legalName:string;englishName:string;address:string;englishAddress:string;registeredAddress?:string;registeredEnglishAddress?:string;phone:string;email:string;taxId:string;customsCode:string;bankName:string;bankAddress?:string;bankAccount:string;swift:string;defaultCurrency:string};
export type MistOnboardingSettings = { noOpeningBalance?: boolean; soloAdmin?: boolean };
export type MistSettings = { businessClock?: MistBusinessClock; companyProfile?:MistCompanyProfile; onboarding?: MistOnboardingSettings; theme: 'light' | 'dark' | 'system'; density: 'compact' | 'default' | 'comfy'; reducedMotion: boolean; notifications: { qc: boolean; shipping: boolean; suggestions: boolean; digest: boolean }; workspaceName: string; profileName: string; profileEmail: string; locale: string; /** 仅演示公司：示例数据版本；客户端不可设置。 */ demoSeed?: { version: number; seededAt: string }; /** 开发 / 验收公司经营基线的内部版本；只由服务端种子写入。 */ companyBaseline?: { version: number; seededAt: string; dataset: string } };
export type MistSettingsUpdatePayload = Partial<Omit<MistSettings,'companyProfile'|'businessClock'|'notifications'|'onboarding'>> & { companyProfile?: Partial<MistCompanyProfile>; bankChangeReason?: string; notifications?: Partial<MistSettings['notifications']>; onboarding?: Partial<MistOnboardingSettings> };
export type MistState = {
  internalFabricAllocations?: MistInternalFabricAllocation[];
  internalDeliveries?: InternalDelivery[];
  orderFunding?:OrderFundingState;
  payables?:PayablesState;
  /** Response-only scoped purchase lines from mixed supplier invoices. */
  partialPayableBills?: Array<{id:string;code:string;supplier:string;currency:string;lines:import('./mistPayables').SupplierBillLine[];hiddenCount:number;voided:boolean}>;
  /** 出口退税：退税率版本与退税申报（配单、核准、到账勾稽）。 */
  exportRebate?:ExportRebateState;
  /** 订单费用与分摊台账，见 mistOrderCost。 */
  orderCosts?:OrderCostState;
  workspaceArchive?: {at:string;actorId:string};
  schemaVersion: 1; devs: MistDev[]; versions: MistVersion[]; rounds?: MistRound[]; drafts: MistDraft[]; fabrics: MistFabric[];
  orders: MistOrder[]; orderLines: MistOrderLine[]; productions: MistProduction[];
  receipts: MistReceipt[]; invoices: MistInvoice[]; allocations: MistAllocation[]; payments: MistPayment[];
  /** Response-only scoped summaries; never written as receipt records. */
  partialReceipts?: MistPartialReceipt[];
  /** Response-only scoped expense shares, without the full expense amount. */
  partialExpenses?: Array<{id:string;code:string;category:import('./mistOrderCost').ExpenseCategory;date:string;currency:string;shares:import('./mistOrderCost').ExpenseShare[];hiddenCount:number;voided:boolean}>;
  /** Response-only partial statement summaries, without the archived full PDF or total. */
  partialStatements?: Array<{ id: string; customerId: string; statementNo: string; asOf: string; hiddenCount: number; sections: Array<{ currency: string; lines: import('./mistCustomerStatement').StatementLine[]; hiddenCount: number }> }>;
  financeReversals?: MistFinanceReversal[];
  /** Month-end closes (finance.period.close / reopen). */
  periodCloses?: PeriodClose[];
  bankAccounts?: MistBankAccount[];
  fxRecords?: MistFxRecord[];
  /** 月末汇率（报表暂估用），见 mistFxRates。 */
  fxPeriodRates?: FxPeriodRate[];
  fxRevaluations?: FxRevaluation[];
  /** 客户对账单归档记录（只追加），见 mistCustomerStatement。 */
  customerStatements?: CustomerStatementRecord[];
  /** Agent 提议，只给提议所属账号本人看（见 mistAgentProposals.ts）。 */
  agentProposals?: AgentProposal[];
  /** 信用证台账，见 mistLetterOfCredit。 */
  letterOfCredits?: MistLetterOfCredit[];
  /** Response-only scoped view of a credit shared with hidden orders. */
  partialLettersOfCredit?: Array<{id:string;code:string;lcNo:string;customerId:string;customer:string;currency:string;orderIds:string[];hiddenCount:number;cancelled:boolean}>;
  /** 供应商询价比价，见 mistSourcing。 */
  rfqs?: MistRfq[];
  /** ord19 客户索样申请，见 mistSampleRequests。 */
  sampleRequests?: MistSampleRequest[];
  /** fin63 报表订阅（定时发送），见 mistReportSchedules。 */
  reportSchedules?: MistReportSchedule[];
  customers: MistCustomer[]; contacts: MistContact[]; files: MistFile[];
  events: MistEvent[]; tasks: MistTask[]; notifications: MistNotification[]; calendar: MistCalendarEvent[];
  /** 审批主动提级记录（按 reviewId 索引）：直管上属提级给更高层后留痕并触发高层待办。 */
  reviewEscalations?: Record<string, MistReviewEscalation>;
  settings: MistSettings; fulfillment:FulfillmentState; market:MarketState; platform:PlatformState; email:EmailState; crm:CrmState; reviewerIds?:string[];
  /** 所有者明确授权进入本公司的账号（只管进入，不授予业务权限）与授权历史。 */
  memberIds?:string[]; members?:MistWorkspaceMember[]; memberLog?:MistWorkspaceMemberLog[];
  /** 成员业务组（面料/成衣，可多选），所有者在成员管理设置。 */
  memberGroups?:MistMemberGroupAssignment[];
  /** 小组协作范围（条件、手选、排除与调整记录），按人事小组编号；见 mistTeamScope。 */
  teamScopes?:MistTeamScope[];
  /** 合同、资金类审批的当场手写签字记录（见 mistSignatures）。 */
  decisionSignatures?:MistDecisionSignature[];
  /** 电子公章与用印记录（见 mistSeals）。 */
  seals?:MistSeal[]; sealUses?:MistSealUse[];
};
export type MistOrderInput = { type: 'garment' | 'fabric'; tradeScope?: 'export' | 'domestic'; customerId: string; season: string; currency: string; due: string; orderDate?: string; ownerId: string; governance?:OrderGovernanceInput; lines: Array<Omit<MistOrderLine, 'id' | 'orderId' | 'made' | 'qc'> & OrderLineSource & {breakdown?:OrderLineBreakdown}> };
export type MistCommand = GarmentMaterialCommand | GarmentTrimTaskCommand | DevelopmentTaskEndCommand | DevelopmentReferenceCommand
  | DevelopmentIncomingCommand | SealCommand | PeriodCloseCommand | Extract<DocumentGenerationCommand, { type: 'order.document.generate' | 'market.lookbook.document' }> | AgentTaskCommand | AgentProposalCommand | InternalFabricCommand | InternalDeliveryCommand | FulfillmentCommand | MarketCommand | PlatformCommand | EmailCommand | CrmCommand | OrderGovernanceCommand | OrderFundingCommand | PayablesCommand | ExportRebateCommand | DomesticTradeCommand | FxRateCommand | CustomerStatementCommand | LcCommand | RfqCommand | SampleRequestCommand | OrderSplitCommand | ReportScheduleCommand | HandoverCommand | TeamCommand | TeamScopeCommand | OrderCostCommand | OpeningCommand
  | { type: 'development.saveDraft'; payload: { draftId?: string; values: DevelopmentValues; fileIds: string[] } }
  | { type: 'development.submit'; payload: { draftId?: string; values: DevelopmentValues; fileIds: string[] } }
  | { type: 'development.update'; payload: { devId: string; patch: Partial<DevelopmentValues> } }
  | { type: 'development.move'; payload: { devId: string; stage: number } }
  | { type: 'development.recordSample'; payload: { devId: string; versionId: string; sample: string; quantity: number; returnedAt: string; form?:string; unit?:string; location?:string; color?:string } }
  | { type: 'development.recordQc'; payload: { devId: string; versionId: string; qc: MistQc; domain?:DevelopmentDomain } }
  | { type: 'development.confirm'; payload: { devId: string; versionId: string; result: MistConfirmation['result']; confirmer: string; organization: string; confirmedAt: string; basis: string; originalText: string; sampleIds?: string[] } }
  | { type: 'development.saveConfirmationDraft'; payload: { devId: string; versionId: string; draft: Omit<MistConfirmation, 'id' | 'recordedAt' | 'recordedBy'> } }
  | { type: 'development.revise'; payload: { devId: string; versionId: string; note: string } }
  | { type: 'development.archive'; payload: { devId: string; versionId: string } }
  | { type: 'development.round.create'; payload: { devId: string; factories: string[]; requirements: string; fileIds?: string[]; referenceVersionIds?: string[]; targetDate: string; /** QC 不通过后“重新打样”：记录来源版本的处理决定 */ resampleFromVersionId?: string; /** 面料分段委外的工序链；给出时 factories 须与工序链工厂一致，本轮只出一个版本 */ stages?: DevStagePlan[]; /** 逐厂差异要求、样品形态、数量和单位、要求日期；缺省按开发案计划样品与本轮目标日期 */ factoryTasks?: Array<Partial<FactoryTaskInput> & { factory: string }> } }
  | { type: 'development.round.updateRequirements'; payload: { devId: string; roundId: string; requirements: string } }
  | { type: 'development.version.syncRequirements'; payload: { devId: string; versionId: string } }
  | { type: 'development.notice.generate'; payload: { devId: string; versionId: string } }
  | { type: 'development.version.addSampleForm'; payload: { devId: string; versionId: string; form: string; quantity: number; unit: string; location?: string; color?: string; note?: string } }
  | { type: 'development.sample.dispatch'; payload: { devId: string; versionId: string; sampleId: string; quantity: number; purpose?:SampleSendPurpose;recipient: string; trackingNo?: string; fee?: MistSampleFee | null; note?: string; sourceLocation?: string } }
  | { type: 'development.sample.dispatchFee'; payload: { devId: string; versionId: string; dispatchId: string; fee: MistSampleFee } }
  | { type: 'development.sample.dispatchReceived'; payload: { devId: string; versionId: string; dispatchId: string; date: string; feedback?: string } }
  | { type: 'development.fee.recordMaking'; payload: { devId: string; sampleId: string; amount: number; currency: string } }
  | { type: 'development.expense.add'; payload: { devId: string; versionId?: string; amount: number; currency: string; description: string; date: string } }
  | { type: 'development.charge.add'; payload: { devId: string; versionIds: string[]; description: string; amount: number; currency: string; evidence: string } }
  | { type: 'development.charge.void'; payload: { devId: string; chargeId: string; reason: string } }
  | { type: 'development.billing.withdraw'; payload: { devId: string; reason: string } }
  | { type: 'development.billing.issue'; payload: { devId: string; chargeIds: string[]; number: string; due: string; fileIds: string[] } }
  | { type: 'development.version.recordMinor'; payload: { devId: string; versionId: string; change: string } }
  | { type: 'development.close'; payload: { devId: string; kind: 'archived' | 'cancelled'; reason: string;taskResolutions?:DevelopmentTaskResolution[];retainFollowups?:boolean } }
  | { type: 'development.reopen'; payload: { devId: string; closureId: string; expectedVersionId: string|null; reason: string } }
  | { type: 'development.qc.decide'; payload: { devId: string; versionId: string; decision: 'rework' | 'abandon'; note: string } }
  /** 分段委外：登记前道工厂已把坯样交给下一道。 */
  | { type: 'development.stage.handover'; payload: { devId: string; versionId: string; stageIndex: number; quantity: number; unit: string; date: string; note: string } }
  | { type: 'fabric.create'; payload: { name: string; request: string; ownerId: string; due: string } }
  | { type: 'fabric.answer'; payload: { id: string; answer: string; fileIds: string[]; candidates?: Array<Omit<MistFabricCandidate, 'id' | 'supplier' | 'priceMasked' | 'supplierMasked'>> } }
  | { type: 'fabric.confirm'; payload: { id: string; approved: boolean; note: string; candidateId?: string } }
  | { type: 'fabric.update'; payload: { id: string; name: string; request: string; ownerId: string; due: string } }
  | { type: 'fabric.cancel'; payload: { id: string; reason: string } }
  | { type: 'order.create'; payload: MistOrderInput }
  | { type: 'order.update'; payload: { orderId: string; due?: string; orderDate?: string; season?: string; ownerId?: string } }
  | { type: 'order.checklist'; payload: { orderId: string; itemId: string; done: boolean } }
  | { type: 'order.handoff'; payload: { orderId: string; note?: string } }
  | { type: 'production.move'; payload: { id: string; col: MistProduction['col']; note?: string } }
  | { type: 'production.update'; payload: { id: string; pct: number; risk?: string; note?: string; startDate?: string; due?: string } }
  | { type: 'order.files.add'; payload: { orderId: string; fileIds: string[] } }
  | { type: 'finance.importReceipts'; payload: { accountId?: string; confirmDuplicateEmptyRef?: boolean; receipts: Array<{ date: string; payer: string; amount: number; currency: string; ref: string }> } }
  | { type: 'finance.receivable.confirm'; payload: { invoiceId: string; note?: string } }
  | { type: 'finance.receivable.due'; payload: { invoiceId:string; acceptanceDate:string; acceptanceBasis:string; reason?:string } }
  | { type: 'finance.receivable.reject'; payload: { invoiceId: string; reason: string } }
  /** Single invoice, or `lines` to spread one receipt over several invoices in one step. rate/rateBasis are required when the
   *  invoice currency differs from the receipt (rate = invoice currency per 1 receipt currency, amount in invoice currency). */
  | { type: 'finance.reconcile'; payload: { receiptId: string; invoiceId?: string; amount?: number; payerBasis?:string; rate?: string; rateBasis?: string; lines?: Array<{ invoiceId: string; amount: number; rate?: string }> } }
  /** Apply an order's earmarked advance to its open invoices, oldest due first. */
  | { type: 'finance.advance.apply'; payload: { assignmentId: string } }
  | { type: 'finance.receivable.writeoff'; payload: { invoiceId: string; kind: 'difference' | 'badDebt' | 'correction'; amount: number; reason: string } }
  | { type: 'finance.receivable.writeoff.reverse'; payload: { invoiceId: string; writeoffId: string; reason: string } }
  | { type: 'finance.receivable.bankCharge'; payload: { invoiceId: string; receiptId: string; amount: number; reason: string } }
  | { type: 'finance.receivable.bankCharge.reverse'; payload: { invoiceId: string; chargeId: string; reason: string } }
  | { type: 'finance.acceptSuggestions'; payload: { receiptIds: string[] } }
  | { type: 'finance.payment.save'; payload: { date: string; payee: string; amount: number; currency: string; ref: string; accountId?: string } }
  | { type: 'finance.allocation.reverse'; payload: { allocationId: string; reason: string } }
  | { type: 'finance.payment.reverse'; payload: { paymentId: string; reason: string } }
  | { type: 'finance.account.save'; payload: { id?: string; name: string; bankName: string; accountNo: string; currency: string; openingDate: string; openingBalance: number } }
  | { type: 'finance.account.close'; payload: { id: string; date: string; reason: string } }
  | { type: 'finance.account.reopen'; payload: { id: string; reason: string } }
  | { type: 'finance.account.assign'; payload: { kind: 'receipt' | 'payment'; id: string; accountId: string | null; reason?: string } }
  | { type: 'finance.fx.lock'; payload: { date: string; bankName: string; currency: string; amount: number; rate: string; localCurrency: string; settleBy: string; ref: string; note?: string } }
  | { type: 'finance.fx.settle'; payload: { date: string; fromAccountId: string; toAccountId: string; amount: number; localAmount: number; ref: string; note?: string; lockId?: string; receipts?: Array<{ receiptId: string; amount: number }> } }
  | { type: 'finance.fx.allocate'; payload: { id: string; receipts: Array<{ receiptId: string; amount: number }> } }
  | { type: 'finance.fx.reverse'; payload: { id: string; reason: string } }
  | { type: 'customer.update'; payload: { id: string; patch: Partial<Omit<MistCustomer, 'id' | 'owner'>> } }
  | { type: 'member.groups.set'; payload: { userId: string; groups: Array<'fabric' | 'garment'> } }
  | { type: 'contact.save'; payload: { id?: string; customerId: string; name: string; role: string; email: string; phone: string } }
  | { type: 'contact.delete'; payload: { id: string } }
  | { type: 'settings.update'; payload: MistSettingsUpdatePayload }
  | { type: 'notification.read'; payload: { id: string } }
  | { type: 'notification.readAll'; payload: Record<string, never> }
  | { type: 'review.escalate'; payload: { reviewId: string; reason: string } }
  | { type: 'task.complete'; payload: { id: string; done: boolean } }
  | { type: 'calendar.save'; payload: { id?: string; title: string; date: string; time: string; note: string; target?: MistTarget; personal?: boolean; participantIds?: string[]; remindMinutes?: number; repeat?: { every: 'week' | 'month'; until: string } | null } }
  | { type: 'calendar.delete'; payload: { id: string } }
  | { type: 'task.save'; payload: { id?: string; title: string; due: string; assigneeId?: string; note?: string; target?: MistTarget } }
  | { type: 'files.add'; payload: { file: MistFile } };

export function assertMistOrderDeposit(state:MistState,orderId:string):void {
  assertMistOrderApproved(state,orderId);assertOrderDepositCovered(state,orderId);
}

export type MistCommandResult = { id?: string; draftId?: string; devId?: string; versionId?: string; orderId?: string; contactId?: string; fileId?: string; applied?: number; [key: string]: unknown };
export type MistWorkspaceMember={userId:string;name:string;addedBy:string;addedByName:string;addedAt:string};
export type MistWorkspaceMemberLog={id:string;action:'add'|'remove';userId:string;name:string;actorId:string;actorName:string;at:string};
/** 服务端按当前账号现有读权限裁剪数据后附带的说明：hidden 为当前账号无权查看、已被隐藏的数据范围。 */
export type MistWorkspaceAccess={companyLibrary?:boolean;/** Resolved references in the user's own groups, already intersected with module and row permissions. No scope conditions or history. */teamViews?:Record<string,import('./mistTeamScope').TeamScopeRef[]>;role:'owner'|'member';canManageMembers:boolean;/** Present for restricted company sessions: customer records maintainable within current authority. */manageableCustomerIds?:string[];/** 可维护公司设置与业务组划分：公司库看公司用户管理权限，本机空间看是否为所有者。 */canManageCompany?:boolean;hidden:Array<{key:string;label:string;permissions:string[]}>};
/** Response-only customer credit gate, not overall departure permission or business state. */
export type MistShipmentReleaseGate={held:boolean;unusedAuthorized:boolean};
export type MistWorkspaceEnvelope = { id: string; ownerId: string; name: string; revision: number; state: MistState; /** Minimal gate for visible complete shipment sources; never persisted. */ shipmentReleaseGates?:Record<string,MistShipmentReleaseGate>; /** Selectable warehouse lots for visible shipment sources; response-only. */ shipmentStockOptions?:import('./mistStockOperations').WarehouseShipmentStockOption[]; /** Server capability, response-only; never infer allowance support from an old service. */ supportsSignedSettlementAllowance?: boolean;/** Current writable case task review only; response-only, no hidden QC/financial identities or amounts. */developmentTaskClosePlans?:Record<string,import('./mistDevelopmentTaskLifecycle').DevelopmentTaskClosePlan>; access?: MistWorkspaceAccess;/** Read-only financial proportions; never persisted in workspace business state. */costMaterialBasis?:import('./mistInternalFabric').InternalFabricCostBasis[] | null; /** Response-only, order-scoped aftersales financial totals. */costClaimBasis?:import('./mistClaimCost').OrderClaimCostBasis[]|null; /** Scoped, actionable material destinations only; never persisted in workspace state. */materialIssueTargets?:import('./mistDataScope').ScopedMaterialIssueTargets; /** Minimal direct-handoff choices, keyed by writable source purchase; response-only. */ materialDeliveryTargets?:import('./mistDataScope').ScopedMaterialDeliveryTargets; /** Minimal financial disposal handoff, response-only. */financialDisposals?:import('./mistPayables').FinancialDisposalView[]; /** Recipient-only material handoff, response-only. */ scopedFabricAccess?:import('./mistDataScope').ScopedFabricAccess; /** Source-only destination identifiers, response-only. */ scopedFabricDestinations?:import('./mistDataScope').ScopedFabricDestinations;
  /** Independent current sample/reference capabilities; response-only, no inferred source grants. */
  developmentReferenceAccess?:import('./mistDevelopmentSampleReferences').DevelopmentReferenceAccess;
  /** Exact case scope for incoming originals; response-only. */
  developmentIncomingAccess?:import('./mistDevelopmentIncoming').DevelopmentIncomingAccess;
  /** Response-only exact associations for visible signatures; never persisted. */
  signatureReviewBindings?:import('./mistSignatures').MistSignatureReviewBinding[];
  /** Response-only choices for a readable, writable commercial shipping sample; no inventory read grant. */
  commercialSampleLoanSources?:Record<string,import('./mistCommercialSampleLoan').CommercialSampleLoanSources>;
};

export type MistRunReceipt = { requestId: string; /** Original request base, including commands safely applied after concurrent updates. */ expectedRevision?: number; revision: number; result: MistCommandResult };

import * as Seed from './mistSeed';

const STAGES = ['需求与计划', '工厂与实物', 'QC 评审', '需求方确认', '成果留档'];
const COLS = ['cut', 'sew', 'finish', 'qc', 'done'];
const text = (value: unknown, label: string, required = true, max = 8000): string => {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw new MistCommandError('VALIDATION', label + '未填写或格式无效');
  return value.trim();
};
const positive = (value: unknown, label: string, allowZero = false): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < (allowZero ? 0 : Number.MIN_VALUE) || value > 1e12) throw new MistCommandError('VALIDATION', label + '必须为有效正数');
  return value;
};
const major = (value: number) => value / 100;
const moneySum = (values: number[]) => {
  const total=values.reduce((sum,value)=>sum+BigInt(mistMoneyMinor(value)),BigInt(0));
  if(total>BigInt(Number.MAX_SAFE_INTEGER))throw new MistCommandError('VALIDATION','总金额超出支持范围');
  return major(Number(total));
};
const date = (value: unknown, label = '日期'): string => {
  const source = text(value, label, true, 40);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(source) || !Number.isFinite(Date.parse(source + 'T00:00:00Z')) || !isCalendarDay(source)) throw new MistCommandError('VALIDATION', label + '格式无效');
  return source;
};
const instant = (value: unknown, context: MistContext): string => {
  const source = text(value, '确认时间', true, 60), at = Date.parse(source);
  if (!Number.isFinite(at) || at > Date.parse(context.now) + 1000) throw new MistCommandError('VALIDATION', '确认时间须为已发生的实际时间');
  return new Date(at).toISOString();
};
const find = <T extends {id: string}>(items: T[], id: string, name: string): T => {
  const item = items.find(row => row.id === id);
  if (!item) throw new MistCommandError('NOT_FOUND', name + '不存在', 404);
  return item;
};
/** 结汇分配到账的校验：到账须归属卖出账户、不晚于结汇日、不超过未结汇余额；合计不超过可分配额。 */
function settlementLinks(state: MistState, from: MistBankAccount, day: string, raw: unknown, capacityMinor: number, existing: Array<{ receiptId: string; amount: number }>) {
  if (!Array.isArray(raw) || raw.length > 200) throw new MistCommandError('VALIDATION', '对应到账格式无效');
  const links: Array<{ receiptId: string; amount: number }> = []; let total = BigInt(0);
  for (const x of raw as Array<{ receiptId?: unknown; amount?: unknown }>) {
    const receipt = find(state.receipts, text(x?.receiptId, '对应到账'), '对应到账');
    if (links.some(l => l.receiptId === receipt.id)) throw new MistCommandError('VALIDATION', receipt.code + ' 重复选择');
    if (receipt.accountId !== from.id) throw new MistCommandError('PRECONDITION', receipt.code + ' 未归属卖出账户 ' + from.code + '，不能分配到本次结汇');
    if (receipt.date > day) throw new MistCommandError('VALIDATION', receipt.code + ' 到账日期晚于结汇日期');
    const share = positive(x?.amount, '分配金额'), shareMinor = mistMoneyMinor(share), left = mistMoneyMinor(receipt.amount) - mistReceiptSettledMinor(state, receipt.id);
    if (shareMinor > left) throw new MistCommandError('PRECONDITION', receipt.code + ' 未结汇余额只有 ' + (left / 100).toFixed(2) + ' ' + receipt.currency);
    total += BigInt(shareMinor); links.push({ receiptId: receipt.id, amount: share });
  }
  if (!links.length) throw new MistCommandError('VALIDATION', '请选择对应到账');
  const used = existing.reduce((n, l) => n + BigInt(mistMoneyMinor(l.amount)), BigInt(0));
  if (used + total > BigInt(capacityMinor)) throw new MistCommandError('VALIDATION', '分配到到账的金额合计超过本次卖出原币金额');
  return links;
}
const strings = (value: unknown, label: string): string[] => {
  if (!Array.isArray(value) || value.length > 100) throw new MistCommandError('VALIDATION', label + '格式无效');
  return [...new Set(value.map(item => text(item, label, true, 240)))];
};
const iso = (value: string, context: MistContext) => /^\d\d\/\d\d$/.test(value) ? platformBusinessDate(context.now).slice(0, 4) + '-' + value.replace('/', '-') : value;
function emptyValues(): DevelopmentValues {
  return {name:'',customer:'',style:'',season:'',category:'',kind:'new',fabric:'',color:'',target:'',sizeBase:'',goal:'',factories:[],due:'',collaborators:[],sampleQuantity:1};
}
function bindDevelopmentProduct(state:MistState, input:DevelopmentValues, draft:MistDraft|undefined, ctx:MistContext) {
  const original=draft?.values.sourceProductId;
  const id=input.sourceProductId===undefined?original:text(input.sourceProductId,'来源产品档案',true,180);
  if(draft && id!==original)throw new MistCommandError('PRECONDITION','草稿的来源产品档案不可替换');
  if(!id)return;
  if(!ctx.can?.('products:read'))throw new MistCommandError('FORBIDDEN','没有查看来源产品档案的权限');
  const product=state.market?.products.find(p=>p.id===id);
  if(!product)throw new MistCommandError('NOT_FOUND','来源产品档案不可用');
  if(product.status!=='active')throw new MistCommandError('PRECONDITION','来源产品已归档');
  if(product.category!==developmentDomain(input))throw new MistCommandError('VALIDATION','来源产品与开发类别不符');
  input.sourceProductId=id;
}
const DEVELOPMENT_VALUE_KEYS = new Set<string>([
  'domain', 'sampleForm', 'sampleUnit', 'targetCurrency', 'targetUnit', 'fabricRequirements',
  'name', 'customer', 'style', 'season', 'category', 'kind', 'fabric', 'color', 'target',
  'sizeBase', 'goal', 'factories', 'due', 'collaborators', 'sampleQuantity',
  'sourceDevId', 'sourceVersionId', 'sourceProductId',
  'initiator', 'requestType', 'requestNote', 'requester', 'requesterId', 'charged', 'stages',
]);
function values(input: DevelopmentValues, complete: boolean): DevelopmentValues {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new MistCommandError('VALIDATION', '开发资料格式无效');
  const picked: Record<string, unknown> = {};
  for (const key of DEVELOPMENT_VALUE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(input, key)) picked[key] = (input as unknown as Record<string, unknown>)[key];
  }
  const v = {...emptyValues(), ...picked} as DevelopmentValues;
  if (v.initiator !== undefined && !['customer','internal'].includes(v.initiator)) throw new MistCommandError('VALIDATION','发起方无效');
  const explicitInitiator = v.initiator !== undefined, internal = developmentInitiator(v) === 'internal';
  if (explicitInitiator) v.initiator = developmentInitiator(v);
  if (internal) v.customer = '';
  for (const key of ['name','customer','style','season','category','fabric','color','target','sizeBase','goal','due'] as const) v[key] = text(v[key], key, complete && (key==='name'||(key==='customer'&&!internal)||(key==='style'&&developmentDomain(v)==='garment')));
  if (internal) {
    delete v.requestType; delete v.requestNote;
    v.requester = text(v.requester ?? '', '内部需求方', complete, 120); v.requesterId = text(v.requesterId ?? '', '内部需求方账号', false, 200) || undefined;
    if (!v.requesterId) delete v.requesterId;
  } else {
    delete v.requester; delete v.requesterId;
    if (v.requestType !== undefined && !['replicate','design','other'].includes(v.requestType)) throw new MistCommandError('VALIDATION','客户要求类型无效');
    if (complete && explicitInitiator && !v.requestType) throw new MistCommandError('VALIDATION','请选择客户要求类型：复刻、我方设计或其他');
    v.requestNote = text(v.requestNote ?? '', '要求说明', complete && v.requestType === 'other', 2000);
    if (!v.requestNote) delete v.requestNote;
  }
  if (v.charged === undefined) { if (explicitInitiator) v.charged = !internal; }
  else if (typeof v.charged !== 'boolean') throw new MistCommandError('VALIDATION','是否收费格式无效');
  if (!['new','rev','copy'].includes(v.kind)) throw new MistCommandError('VALIDATION','开发类型无效');
  v.factories = strings(v.factories, '工厂'); v.collaborators = strings(v.collaborators, '协作人');
  if (v.due) v.due = date(v.due, '目标日期');
  v.sampleQuantity = positive(Number(v.sampleQuantity), '首样数量');
  if(v.domain!==undefined&&!['garment','fabric'].includes(v.domain))throw new MistCommandError('VALIDATION','开发业务域无效');
  if(developmentDomain(v)!=='fabric'&&(!Number.isInteger(v.sampleQuantity)||v.sampleQuantity<1||v.sampleQuantity>100))throw new MistCommandError('VALIDATION','成衣计划首样数量须为 1–100 的正整数');
  if(developmentDomain(v)==='fabric'){
    for(const key of ['sampleForm','sampleUnit','targetCurrency','targetUnit'] as const)v[key]=text(v[key]||'',key,false,120);
    if(complete&&!validFabricSample(v.sampleQuantity,v.sampleForm||'',v.sampleUnit||''))throw new MistCommandError('VALIDATION','面料计划样品须记录实际形态与单位：米样按米或码，按份 / 张 / 个 / 色位计须为整数');
    if(v.fabricRequirements){if(typeof v.fabricRequirements!=='object'||Array.isArray(v.fabricRequirements))throw new MistCommandError('VALIDATION','面料目标规格格式无效');v.fabricRequirements={...emptyFabricRequirements(),...v.fabricRequirements};for(const key of Object.keys(v.fabricRequirements) as Array<keyof FabricDevelopmentRequirements>)v.fabricRequirements[key]=text(v.fabricRequirements[key],key,false);const problem=fabricRequirementError(v.fabricRequirements);if(complete&&problem)throw new MistCommandError('VALIDATION',problem);}
    if(complete&&v.target&&(!v.targetCurrency||!v.targetUnit))throw new MistCommandError('VALIDATION','面料目标价须同时填写币种与计价单位');
    v.sizeBase='';
    if(v.stages!==undefined){
      // A saved draft may hold an unfinished chain; submission requires a complete one and derives the factories from it.
      if(complete||devStagePlanError(v.stages)===null){v.stages=normalizeDevStagePlan(v.stages);v.factories=v.stages.map(row=>row.factoryId);}
      else if(!Array.isArray(v.stages)||v.stages.length>6||v.stages.some(row=>!row||typeof row!=='object'))throw new MistCommandError('VALIDATION','工序链格式无效');
      else v.stages=(v.stages as DevStagePlan[]).map(row=>({factoryId:typeof row.factoryId==='string'?row.factoryId.trim():'',process:row.process}));
    }
  }
  else if(v.stages!==undefined)throw new MistCommandError('VALIDATION','只有面料开发可以分段委外');
  if (v.target) mistMoneyMinor(v.target);
  return v;
}
function files(state: MistState, ids: string[]) {
  const unique = strings(ids, '附件');
  unique.forEach(id => find(state.files, id, '附件'));
  return unique;
}
function event(state: MistState, context: MistContext, entityType: string, entityId: string, message: string, target?: MistTarget, category:NonNullable<MistNotification['category']>='general', recipientIds: string[] = []) {
  state.events.unshift({id:context.id(),entityType,entityId,actor:context.actorName,at:context.auditNow ?? context.now,text:message,fileIds:[]});
  if (target) notifyMist(state,context,{title:message,detail:context.actorName,target,category},recipientIds);
}
/** BB-DEV-4：按当前工厂任务冻结通知单快照（仓储层渲染 PDF 前调用，命令内再次核对）。payload 只能是 devId + versionId。 */
export function prepareDevelopmentNoticeSnapshot(state: MistState, payload: unknown, context: MistContext): DevNoticeSnapshot {
  if(!payload||typeof payload!=='object'||Object.keys(payload).some(key=>key!=='devId'&&key!=='versionId'))throw new MistCommandError('VALIDATION','通知单内容只能由服务端按当前工厂任务生成');
  const p=payload as {devId:string;versionId:string}, [dev,version]=versionOf(state,p.devId,p.versionId);
  const blocked=developmentNoticeBlocker(state,dev,version);if(blocked)throw new MistCommandError('PRECONDITION',blocked);
  if(!context.actorId)throw new MistCommandError('VALIDATION','缺少真实生成人');
  const content=developmentNoticeContent(state,dev,version), seq=(version.notices?.length||0)+1;
  return {...content,noticeNo:developmentNoticeNo(content,seq),seq,templateVersion:DEV_NOTICE_TEMPLATE_VERSION,generatedAt:context.now,generatedBy:context.actorName,generatedById:context.actorId};
}
function sampleFee(value: unknown): MistSampleFee {
  const fee=value as MistSampleFee;
  if(!fee||typeof fee!=='object')throw new MistCommandError('VALIDATION','寄样费格式无效');
  const currency=text(fee.currency,'寄样费币种',true,3).toUpperCase();
  if(!/^[A-Z]{3}$/.test(currency))throw new MistCommandError('VALIDATION','寄样费币种须为三位字母代码');
  return {amount:major(mistMoneyMinor(fee.amount)),currency};
}
/** 需求方确认针对的形态：面料多形态必须明确；未传时旧数据与单形态保持原样。 */
function confirmationSamples(state: MistState, dev: MistDev, version: MistVersion, ids: unknown): MistSampleRef[] | undefined {
  const samples=developmentVersionSamples(state,version);
  if(ids===undefined||ids===null||(Array.isArray(ids)&&!ids.length)){
    if(confirmationNeedsForms(state,dev,version))throw new MistCommandError('VALIDATION','本版有多种实物形态，请选择本次确认针对的形态');
    return undefined;
  }
  if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'))throw new MistCommandError('VALIDATION','确认形态格式无效');
  const unique=[...new Set(ids as string[])], picked=unique.map(id=>samples.find(s=>s.id===id));
  if(picked.some(s=>!s))throw new MistCommandError('VALIDATION','确认形态必须是本版的准确实物');
  return picked.map(s=>sampleRef(s!));
}
/** 同步收费结清状态，保留业务完成状态与核销记录。 */
function syncDevelopmentBilling(state: MistState, context: MistContext) {
  for(const dev of state.devs){
    if(!dev.billing || !state.invoices.some(invoice=>invoice.devId===dev.id))continue;
    const settled=developmentBillingSettled(state,dev);
    if(settled&&!dev.billing.settledAt){dev.billing.settledAt=context.now;updateDev(state,dev,context);event(state,context,'development',dev.id,'开发收费已全部结清',{view:'development/detail',id:dev.id},'general',notificationOwners(state,'development',dev.id));}
    else if(!settled&&dev.billing.settledAt){delete dev.billing.settledAt;updateDev(state,dev,context);event(state,context,'development',dev.id,'开发收费核销已冲回，恢复待收款',{view:'development/detail',id:dev.id},'general',notificationOwners(state,'development',dev.id));}
  }
}
function assertDevOpen(dev: MistDev) {
  if (dev.closure) throw new MistCommandError('PRECONDITION', '开发案已' + (dev.closure.kind === 'cancelled' ? '取消' : '归档') + '，请先恢复后再操作');
}
function versionOf(state: MistState, devId: string, versionId: string): [MistDev, MistVersion] {
  const dev = find(state.devs,devId,'开发案'), version = find(state.versions,versionId,'版本');
  if (version.devId !== dev.id || !dev.versionIds.includes(version.id)) throw new MistCommandError('VALIDATION','版本不属于当前开发案');
  return [dev,version];
}
function addVersions(state: MistState, dev: MistDev, context: MistContext, round = 1) {
  if (state.versions.length + dev.values.factories.length > 50000) {
    throw new MistCommandError('LIMIT_EXCEEDED', '开发版本台账已达上限（最多 50000 条），请联系管理员归档后再建');
  }
  dev.values.factories.forEach((factory,index) => {
    const id=context.id(), label='R'+round+'-'+String.fromCharCode(65+index)+'-1';
    state.versions.push({...((developmentDomain(dev.values)==='fabric'&&dev.values.fabricRequirements)?{fabricRequirements:JSON.parse(JSON.stringify(dev.values.fabricRequirements))}:{}),id,devId:dev.id,label,factoryId:factory,factory:factoryName(state,factory),sample:'',sampleQuantity:dev.values.sampleQuantity,size:dev.values.sizeBase,fabric:dev.values.fabric,img:dev.img,fileIds:[...dev.fileIds],returnedAt:null,qc:null,confirmations:[],archivedAt:null,note:dev.values.goal});
    dev.versionIds.push(id);
    if (!dev.currentVersionId) dev.currentVersionId=id;
  });
}
/** 客户要求须对应唯一已有客户；内部需求不关联客户。 */
function developmentCustomer(state: MistState, v: DevelopmentValues) {
  if(developmentInitiator(v)==='internal')return undefined;
  const customer=state.customers.find(c=>c.id===v.customer)||(state.customers.filter(c=>c.name===v.customer).length===1?state.customers.find(c=>c.name===v.customer):undefined);
  if(!customer)throw new MistCommandError('VALIDATION','客户要求的开发须选择已有客户');
  return customer;
}
/** 内部需求方从员工档案选择时，账号须存在且姓名一致。 */
function assertRequester(state: MistState, v: DevelopmentValues) {
  if(developmentInitiator(v)!=='internal'||!v.requesterId)return;
  const employee=state.platform.employees.find(e=>e.id===v.requesterId);
  if(!employee||employee.name!==v.requester)throw new MistCommandError('VALIDATION','所选内部需求方不在员工档案中');
}
type RoundInput = { factories: unknown; requirements: unknown; fileIds?: unknown; referenceVersionIds?: unknown; targetDate: unknown; factoryTasks?: unknown; stages?: unknown };
/** 开发工厂的供应商显示名（按供应商 ID 取当前名称）。 */
export function factoryName(state: Pick<MistState,'market'>, supplierId: string): string { return state.market?.suppliers.find(s=>s.id===supplierId)?.name || supplierId; }
/** 开发工厂按供应商 ID 引用（包 A）：须为现有供应商，新引用时不能已暂停/停用或往来冻结；面料开发须为面料类工厂。 */
function assertDevelopmentFactories(state: MistState, factories: string[], fabric: boolean, context: MistContext) {
  for(const id of factories){
    const supplier=state.market.suppliers.find(s=>s.id===id);
    if(!supplier)throw new MistCommandError('VALIDATION','请从供应商档案选择工厂'+(id.length<=60?'：'+id:''));
    const unavailable=productionSupplierUnavailableReason(supplier,supplierBusinessDay(context.now));if(unavailable)throw new MistCommandError('PRECONDITION',unavailable);
    const archived=supplierRelationArchivedReason(state,supplier.id);if(archived)throw new MistCommandError('PRECONDITION',archived);
    const held=relationHoldReason(state,{supplierId:supplier.id});if(held)throw new MistCommandError('PRECONDITION',held);
    if(fabric&&!/面料|纺织|织造|染整|fabric|textile|weav|dye/i.test(supplier.type+' '+supplier.capabilities))throw new MistCommandError('VALIDATION',`${supplier.name} 不是面料工厂，请选择面料工厂`);
  }
}
/** 逐厂任务：只接受本轮参与工厂、每厂一条；缺省值沿用开发案计划样品与本轮目标日期。 */
function roundFactoryTasks(state: MistState, dev: MistDev, factories: string[], raw: unknown, targetDate: string, context: MistContext): Record<string, Omit<MistFactoryTask, 'commonRequirements'>> {
  const nameOf=(id:string)=>factoryName(state,id);
  if(raw!==undefined&&!Array.isArray(raw))throw new MistCommandError('VALIDATION','逐厂要求格式无效');
  const rows=(raw||[]) as Array<Record<string, unknown>>, given=new Map<string, Record<string, unknown>>();
  for(const row of rows){
    const factory=typeof row?.factory==='string'?row.factory.trim():'';
    if(!factories.includes(factory))throw new MistCommandError('VALIDATION','逐厂要求只能填写本轮参与工厂'+(factory?'：'+nameOf(factory):''));
    if(given.has(factory))throw new MistCommandError('VALIDATION','同一工厂只能有一份逐厂要求：'+nameOf(factory));
    given.set(factory,row);
  }
  const result: Record<string, Omit<MistFactoryTask, 'commonRequirements'>> = {};
  for(const factory of factories){
    const base=defaultFactoryTask(dev,factory,targetDate), row=given.get(factory)||{};
    const pick=(key:'extraRequirements'|'sampleForm'|'sampleUnit'|'dueDate')=>row[key]===undefined?base[key]:typeof row[key]==='string'?(row[key] as string).trim():(()=>{throw new MistCommandError('VALIDATION',nameOf(factory)+'：逐厂要求格式无效');})();
    const quantity=row.sampleQuantity===undefined?base.sampleQuantity:Number(row.sampleQuantity);
    const task={extraRequirements:text(pick('extraRequirements'),'差异要求',false),sampleForm:pick('sampleForm'),sampleQuantity:quantity,sampleUnit:pick('sampleUnit'),dueDate:pick('dueDate')};
    // 缺省值（建案首轮、改版等未逐厂填写的入口）沿用开发案原有计划样品，不因历史数据缺形态而阻断。
    const error=given.has(factory)?factoryTaskError(dev,{factory:nameOf(factory),...task}):null;if(error)throw new MistCommandError('VALIDATION',error);
    result[factory]={...task,dueDate:date(task.dueDate,'要求日期'),syncedAt:context.now,syncedBy:context.actorName};
  }
  return result;
}
/** 建立新一轮：校验共同要求、参考版本与参与工厂，为首次参与的工厂固定字母，并逐厂建立 R{轮次}-{字母} 大版本。 */
function createRound(state: MistState, dev: MistDev, input: RoundInput, context: MistContext) {
  const blocked = developmentRoundBlocker(state, dev);
  if(blocked)throw new MistCommandError('PRECONDITION', blocked);
  if(Array.isArray(input.factories)){const duplicated=duplicateRoundFactories(input.factories);if(duplicated.length)throw new MistCommandError('VALIDATION','同一轮内工厂不能重复：'+duplicated.map(id=>factoryName(state,id)).join('、'));}
  const factories = strings(input.factories, '参与工厂');
  if(!factories.length)throw new MistCommandError('VALIDATION','请至少选择一家参与工厂');
  assertDevelopmentFactories(state,factories,developmentDomain(dev.values)==='fabric',context);
  const plan = input.stages===undefined ? undefined : normalizeDevStagePlan(input.stages);
  if(plan){
    if(developmentDomain(dev.values)!=='fabric')throw new MistCommandError('VALIDATION','只有面料开发可以分段委外');
    if(JSON.stringify([...factories].sort())!==JSON.stringify(plan.map(row=>row.factoryId).sort()))throw new MistCommandError('VALIDATION','参与工厂须与工序链一致');
  }
  // Staged: only the last mill returns a sample, so it alone receives a version, a letter and a factory task.
  const outputs = plan ? [plan[plan.length-1].factoryId] : factories;
  const requirements = text(input.requirements, '本轮共同要求'), targetDate = date(input.targetDate, '本轮目标日期');
  const fileIds = files(state, (input.fileIds ?? []) as string[]);
  const referenceVersionIds = strings(input.referenceVersionIds ?? [], '参考版本');
  const references = referenceVersionIds.map(id => { const version = find(state.versions, id, '参考版本'); if(version.devId!==dev.id||!dev.versionIds.includes(id))throw new MistCommandError('VALIDATION','参考版本须属于本开发案'); return version; });
  const tasks = roundFactoryTasks(state, dev, outputs, input.factoryTasks, targetDate, context);
  const number = nextRoundNumber(state, dev), letters = assignFactoryLetters(state, dev, outputs);
  if ((state.rounds?.length ?? 0) >= 30000) throw new MistCommandError('LIMIT_EXCEEDED', '开发轮次台账已达上限（最多 30000 条），请联系管理员归档后再建');
  if (state.versions.length + outputs.length > 50000) throw new MistCommandError('LIMIT_EXCEEDED', '开发版本台账已达上限（最多 50000 条），请联系管理员归档后再建');
  const round: MistRound = { id: context.id(), devId: dev.id, number, requirements, fileIds, referenceVersionIds, factories, targetDate, createdAt: context.now, createdBy: context.actorName, ...(plan?{stages:plan}:{}) };
  (state.rounds ||= []).push(round);
  const fabric = developmentDomain(dev.values)==='fabric', created: MistVersion[] = [];
  for(const factory of outputs){
    const base = references.find(version => version.factoryId===factory) || references[0];
    const id = context.id(), requirementsCopy = fabric ? (base?.fabricRequirements || dev.values.fabricRequirements) : undefined;
    const task:MistFactoryTask={...tasks[factory],commonRequirements:requirements};
    const materials=base?garmentMaterialUses(state,base):[];
    const version: MistVersion = {...(materials.length?{materialUses:structuredClone(materials)}:{}),...(requirementsCopy?{fabricRequirements:JSON.parse(JSON.stringify(requirementsCopy))}:{}),id,devId:dev.id,label:roundVersionLabel(number,letters[factory],nextPhysicalVersionNumber(state,dev,letters[factory])),factoryId:factory,factory:factoryName(state,factory),sample:'',sampleQuantity:task.sampleQuantity,size:fabric?'':(base?.size??dev.values.sizeBase),fabric:base?.fabric??dev.values.fabric,img:base?.img??dev.img,fileIds:[...new Set([...(base?.fileIds??dev.fileIds),...fileIds])],returnedAt:null,qc:null,confirmations:[],archivedAt:null,note:factoryTaskNote(requirements,task.extraRequirements),roundId:round.id,factoryLetter:letters[factory],task,...(plan?{stages:devStagesOf(state,plan)}:{})};
    state.versions.push(version); dev.versionIds.push(id); created.push(version);
  }
  dev.values.factories = [...new Set([...dev.values.factories, ...factories])];
  dev.currentVersionId = created[0].id;
  return { round, versions: created };
}
function updateDev(state: MistState, dev: MistDev, context: MistContext) {
  const version=state.versions.find(row=>row.id===dev.currentVersionId);
  dev.fac=dev.values.factories.length; dev.factory=version?.factory || (dev.values.factories[0]?factoryName(state,dev.values.factories[0]):'') || '待定';
  dev.ver=version?.label || '—'; dev.sample=version?.sample || '—'; dev.updatedAt=context.now;
  const latest=version?.confirmations.at(-1);
  if(dev.closure?.kind==='cancelled'){dev.state='已取消';dev.tone='neutral';}
  else if(dev.closure?.kind==='archived'){dev.state='已归档';dev.tone='neutral';}
  else if(version?.archivedAt){dev.stage=4;dev.state='成果已留档';dev.tone='ok';}
  else if(latest?.result==='approved'){dev.stage=4;dev.state='已认可';dev.tone='ok';}
  else if(latest?.result==='rejected'){dev.stage=3;dev.state='不采用';dev.tone='bad';}
  else if(latest?.result==='needs_adjustment'){dev.stage=3;dev.state='待改版';dev.tone='warn';}
  else if(version?.qcDecision?.kind==='abandon'){dev.stage=2;dev.state='本版不采用';dev.tone='bad';}
  else if(version?.qcDecision?.kind==='resample'){dev.stage=2;dev.state='QC 不通过 · 已重新打样';dev.tone='bad';}
  else if(version?.qc?.result==='reject'){dev.stage=2;dev.state='QC 不通过';dev.tone='bad';}
  else if(version?.qc){dev.stage=3;dev.state=version.qc.result==='conditional'?'有保留通过 · 待确认':'待需求方确认';dev.tone='accent';}
  else if(version?.returnedAt&&version.qcHistory?.length){dev.stage=2;dev.state=version.taskEnd?'QC 待复评':'整改中 · 待复检';dev.tone='warn';}
  else if(version?.returnedAt){dev.stage=2;dev.state=(state.fulfillment?.qcTasks||[]).some(t=>t.source.kind==='version'&&t.source.versionId===version.id&&t.state==='pending'&&!t.assigneeId)?'待 QC 认领':'QC 待评审';dev.tone='warn';}
  else if(version?.taskEnd){dev.stage=1;dev.state='待后续安排';dev.tone='neutral';}
  else if(version&&devStagePendingHandovers(version).length){dev.stage=1;dev.state='前道打样中';dev.tone='neutral';}
  else if(version){dev.stage=1;dev.state=developmentDomain(dev.values)==='fabric'?'待工厂试样':'工厂制作中';dev.tone='neutral';}
  else {dev.stage=0;dev.state='开发计划';dev.tone='neutral';}
}
function recalculate(state: MistState) {
  for(const invoice of state.invoices) invoice.open=isRecognizedMistInvoice(invoice)?major(Math.max(0,mistMoneyMinor(invoice.amount)-state.allocations.filter(a=>a.invoiceId===invoice.id).reduce((s,a)=>s+mistMoneyMinor(a.amount),0)-platformCreditAppliedMinor(state,invoice.id)-mistInvoiceBankChargeMinor(invoice)-mistInvoiceWriteoffMinor(invoice))):0;
  for(const receipt of state.receipts){
    // 退税到账勾稽同样占用流水余额。
    receipt.remaining=major(Math.max(0,Number(strictStoredMinorBigInt(receipt.amount,`到账 ${receipt.code} 金额`))-state.allocations.filter(a=>a.receiptId===receipt.id).reduce((s,a)=>s+mistAllocationReceiptMinor(a),0)-rebateReceiptUsedMinor(state,receipt.id)-claimRecoveryReceiptUsedMinor(state,receipt.id)));
    if(receipt.remaining===0) receipt.state='matched';else if(receipt.state==='matched')receipt.state=receipt.suggest?'suggested':'unmatched';
  }
  for(const order of state.orders){
    const rows=state.orderLines.filter(line=>line.orderId===order.id);
    order.lines=rows.length; order.qty=rows.reduce((s,row)=>s+Math.round(row.qty*10000),0)/10000;
    order.amount=moneySum(rows.map(row=>lineAmount(row.qty,row.price)));
    const jobs=state.productions.filter(job=>job.orderId===order.id&&!job.closed);
    const progress=aggregateProductionProgress(jobs.map(job=>({...job,unit:state.fulfillment?.purchases.find(p=>p.id===job.sourcePurchaseId)?.unit||rows.find(line=>line.id===job.lineId)?.unit})));
    if(progress!==undefined)order.progress=progress;
    const shipments=(state.fulfillment?.shipments||[]).filter(s=>s.lines.some(line=>line.orderId===order.id)&&s.state!=='cancelled');
    const departed=shipments.filter(s=>s.state==='departed');
    const internalState=internalDeliveryState(state,order.id);
    if(order.governance&&order.governance.status!=='approved'){
      // BB-ORD-7：已作废 / 已取消为终止状态
      const gs=order.governance.status;order.state=gs==='pending'?'待主单审批':gs==='rejected'?'主单已退回':gs==='void'?'已作废':gs==='cancelled'?'已取消':'订单草稿';order.tone=gs==='pending'?'warn':gs==='rejected'||gs==='cancelled'?'bad':'neutral';
    }else if(order.governance?.contract.internalSupply&&internalFabricDeliveryState(state,order.id)){
      order.state=internalFabricDeliveryState(state,order.id)!;order.tone=order.state==='已交接'?'ok':'accent';
    }else if(internalState){order.state=internalState;order.tone=order.state==='内部交付完成'?'ok':'accent';
    }else if(departed.length){
      const complete=rows.every(line=>isLineClosed(line)||departed.reduce((sum,s)=>sum+s.lines.filter(item=>item.lineId===line.id).reduce((n,item)=>n+Math.round(item.quantity*10000),0),0)>=Math.round(line.qty*10000));
      const unpaid=state.invoices.some(invoice=>invoice.orderId===order.id&&invoice.open>0);
      // BB-ORD-5：所有条目已出足或已结案 → 履约完成（应收仍有余额时保留"待收尾款"提示，财务不在此自动变更）
      order.state=complete?(unpaid?'待收尾款':'履约完成'):'部分出运';order.tone=complete?(unpaid?'warn':'ok'):'accent';
      if(complete){order.progress=100;}else if(progress===undefined){const totalQty=rows.reduce((sum,line)=>sum+Math.max(0,line.qty),0),shippedQty=rows.reduce((sum,line)=>sum+Math.min(line.qty,departed.reduce((n,s)=>n+s.lines.filter(item=>item.lineId===line.id).reduce((q,item)=>q+item.quantity,0),0)),0);if(totalQty>0)order.progress=Math.min(99,Math.round(shippedQty/totalQty*100));}
    }else if(shipments.length){order.state='出运准备中';order.tone='accent';}
    // 加工合同批准即建生产分支；放行开产或已有进度前合同分支仍是"备料中"，已放行或已有进度的任意生产分支即计入在产状态。
    else if(jobs.some(job=>(state.fulfillment&&fulfillmentProductionFact(state,job.id)?.release)||job.pct>0)){
      const columns=jobs.map(job=>fulfillmentProductionColumn(state,job));
      // 仍有未结案条目没有任何生产分支（如第二款还在采购）时，不能因已开产的分支全部完成就显示可出运。
      const unstarted=rows.some(line=>!isLineClosed(line)&&!jobs.some(job=>job.lineId===line.id));
      order.state=columns.every(column=>column==='done')&&unstarted?'部分条目备料中':columns.every(column=>column==='done')?(order.governance?.contract.internalSupply?'待交接':order.governance?.contract.kind==='internal'?'待内部交付':'待出运'):columns.some(column=>column==='qc')?'待终期 QC':'生产中';order.tone='accent';
    }else if(jobs.some(job=>job.sourcePurchaseId)||(state.fulfillment?.purchases||[]).some(p=>p.orderId===order.id&&p.state==='approved')){order.state='备料中';order.tone='neutral';}
    if(order.governance?.status==='approved'&&order.governance.cancellation?.status==='pending'){order.state='取消审批中';order.tone='warn';}
  }
}
export function createMistState(context: MistContext, seed: 'demo'|'empty' = 'demo', onDemoSeedFailures?: (failures: Array<{step:string;message:string}>) => void): MistState {
  const state={schemaVersion:1,devs:[],versions:[],rounds:[],drafts:[],fabrics:[],orders:[],orderLines:[],productions:[],receipts:[],invoices:[],allocations:[],payments:[],customers:[],contacts:[],files:[],events:[],tasks:[],notifications:[],calendar:[],settings:{theme:'system',density:'default',reducedMotion:false,notifications:{qc:true,shipping:true,suggestions:true,digest:false},workspaceName:'成衣一组',profileName:context.actorName,profileEmail:'',locale:'zh-CN'}} as unknown as MistState;
  normalizeMistState(state,context);
  if(seed==='empty') return state;
  const customers=[...new Set(Seed.ORDERS.map(row=>row.customer))];
  state.customers=customers.map((name,index)=>({id:'customer-'+index,name,code:'CUS-'+String(index+1).padStart(4,'0'),country:index===0?'英国':'',city:index===0?'伦敦':'',industry:'服装零售',owner:index===1?'沈禾':'顾言',ownerId:demoAccountRef(index===1?'沈禾':'顾言').id,grade:index===0?'A · 战略客户':'B · 合作客户',currency:'USD',terms:'T/T 30/70',incoterm:'FOB 上海',categories:'大衣 · 西装 · Blazer',creditLimit:index===0?200000:100000,since:'2023-04-01'}));
  // 演示工厂先建档：开发案按供应商 ID 引用工厂（包 A），详细档案在 seedDemoModules 中补齐。
  for(const [id,code,name,capabilities,capacity,leadDays] of [['supplier-jiangnan','SUP-0001','江南成衣','大衣 · 西装 · 双面呢手工',6000,35],['supplier-yuanshan','SUP-0002','远山服装','精纺西装 · Blazer · 衬里',4500,40]] as const)
    state.market.suppliers.push({id,code,name,type:'成衣加工',country:'中国',address:'',capabilities,capacity,capacityUnit:'件/月',leadDays,status:'active',blockReason:'',contacts:[],fileIds:[],note:'',createdAt:context.now,updatedAt:context.now});
  const demoFactory=(name:string)=>state.market.suppliers.find(s=>s.name===name)!.id;
  for(const source of Seed.DEVS){
    const v:DevelopmentValues={...emptyValues(),name:source.name,customer:source.customer,style:source.style,season:'AW27',category:source.name.includes('Blazer')?'Blazer':source.name.includes('西装')?'西装':'大衣',fabric:source.fabric,sizeBase:'M',goal:source.goal,due:iso(source.due,context),factories:source.fac? [demoFactory(source.factory),...(source.fac>1?[demoFactory(source.factory==='江南成衣'?'远山服装':'江南成衣')]:[])]:[],sampleQuantity:2};
    const dev:MistDev={...source,ownerId:demoAccountRef(source.owner).id,id:source.id,code:source.id,img:source.img as MistImage,tone:source.tone as MistTone,customerId:state.customers.find(c=>c.name===source.customer)!.id,values:v,versionIds:[],currentVersionId:null,fileIds:[],createdAt:context.now,updatedAt:context.now,due:v.due};
    state.devs.push(dev); addVersions(state,dev,context,Number(source.ver.match(/^R(\d+)/)?.[1]||1));
    if(dev.currentVersionId){
      const version=state.versions.find(row=>row.id===dev.currentVersionId)!;
      version.label=source.ver; version.sample=source.sample==='—'?'':source.sample;
      if(version.sample) version.returnedAt=iso('10/10',context)+'T08:00:00Z';
      if(source.stage===3) version.qc={result:'pass',reviewer:'许言',reviewedAt:iso('10/11',context)+'T09:02:00Z',report:'QC-G-2026-0086',opinion:'外观与尺寸已由 QC 专业评审通过。',...(source.id==='DEV-G-2026-031'?{measurements:[{point:'胸围',standard:112,actual:112.4,tolerance:1},{point:'衣长',standard:104,actual:103.6,tolerance:1},{point:'袖长',standard:63.5,actual:64.1,tolerance:1},{point:'肩宽',standard:46,actual:46.2,tolerance:1}],appearanceDefects:0}:{measurements:[]})};
      else if(source.id==='DEV-G-2026-021') version.qc={result:'reject',reviewer:'许言',reviewedAt:iso('10/11',context)+'T09:02:00Z',report:'QC-G-2026-0084',opinion:'袖长需修正，等待新样复验。'};
    }
  }
  state.fabrics=Seed.FABRICS.map(row=>({...row,ownerId:demoAccountRef(row.owner).id,code:row.id,tone:row.tone as MistTone,due:iso(row.due,context),request:row.name,answer:row.state==='已结案'?'已按要求找到并确认面料。':'',confirmed:row.state==='已结案',fileIds:[]}));
  state.orders=Seed.ORDERS.map(row=>({...row,ownerId:demoAccountRef(row.owner).id,code:row.id,type:'garment',img:row.img as MistImage,tone:row.tone as MistTone,customerId:state.customers.find(c=>c.name===row.customer)!.id,due:iso(row.due,context),handoffAt:null,createdAt:context.now,updatedAt:context.now,checklist:['拟发范围确认','收货与贸易条款确认','收款条件核对','装箱单草稿','唛头确认','尾期 QC 预约','报关资料','订舱'].map((label,index)=>({id:row.id+'-check-'+index,label,done:index===3||index===4,note:index===6?'待补齐':'',...(index===3||index===4?{actor:'顾言',at:context.now}:{})}))}));
  for(const order of state.orders){
    const base=order.code==='SO-G-2026-018'?Seed.ORDER_LINES:null;
    const jobs=Seed.PRODS.filter(p=>p.order===order.code);
    for(let index=0;index<order.lines;index++){
      const original=base?.[index], job=jobs[index], fallback=Seed.DEVS[index%Seed.DEVS.length];
      const qty=original?.qty ?? (job?.qty ?? Math.floor(order.qty/order.lines)+(index===order.lines-1?order.qty%order.lines:0));
      state.orderLines.push({id:order.id+'-line-'+index,orderId:order.id,name:original?.name||job?.name||fallback.name,style:original?.style||(job?Seed.DEVS.find(d=>d.name===job.name)?.style||`${order.code}-${index+1}`:fallback.style),img:(original?.img||job?.img||fallback.img) as MistImage,qty,unit:'件',price:original?.price??major(Math.round(mistMoneyMinor(order.amount)/order.qty)),made:original?.made??job?.pct??order.progress,qc:original?.qc??0});
    }
  }
  state.productions=Seed.PRODS.map(source=>{const order=state.orders.find(o=>o.code===source.order)!, line=state.orderLines.find(l=>l.orderId===order.id&&l.name===source.name)||state.orderLines.find(l=>l.orderId===order.id)!;return {...source,code:source.id,orderId:order.id,lineId:line.id,col:source.col as MistProduction['col'],img:source.img as MistImage,due:iso(source.due,context)};});
  state.receipts=Seed.RECEIPTS.map(row=>({...row,code:row.id,state:row.state as MistReceipt['state'],date:iso(row.date,context),remaining:row.amount}));
  // 演示应收按出运后 30 天账期：开票日 = 到期日 − 30 天（不晚于今天）。
  state.invoices=Seed.INVOICES.map(row=>{const due=iso(row.due,context),issued=shiftCalendarDay(due,-30),today=mistBusinessDate(context.now);return {...row,code:row.id,orderId:state.orders.find(o=>o.code===row.order)!.id,due,issuedAt:issued<today?issued:today};});
  for(const receipt of state.receipts) if(receipt.state==='matched'&&receipt.suggest){
    const invoice=state.invoices.find(row=>row.code===receipt.suggest);
    if(invoice) state.allocations.push({id:context.id(),receiptId:receipt.id,invoiceId:invoice.id,amount:receipt.amount,currency:receipt.currency,createdAt:context.now,actor:'财务'});
  }
  // Seed prior paid amounts as explicit allocations, never as an inconsistent open balance.
  for(const source of Seed.INVOICES) if(source.open<source.amount&&!state.allocations.some(a=>a.invoiceId===source.id)){
    const amount=major(mistMoneyMinor(source.amount)-mistMoneyMinor(source.open)), receiptId=context.id();
    state.receipts.push({id:receiptId,code:'BR-历史-'+source.id,date:iso('10/01',context),payer:source.customer,amount,remaining:0,currency:source.currency,ref:source.id,state:'matched',suggest:source.id});
    state.allocations.push({id:context.id(),receiptId,invoiceId:source.id,amount,currency:source.currency,createdAt:context.now,actor:'财务'});
  }
  state.contacts=Seed.CONTACTS.map((row,index)=>({...row,id:'contact-'+index,customerId:state.customers[0].id,phone:'',tone:row.tone as MistTone}));
  state.tasks=state.devs.slice(0,4).map(dev=>({id:context.id(),title:dev.name,due:dev.due,done:false,kind:'development',target:{view:'development/detail',id:dev.id,versionId:dev.currentVersionId||undefined},assigneeIds:dev.ownerId?[dev.ownerId]:[]}));
  state.calendar=[{id:context.id(),title:'秋冬首样评审',date:iso('10/12',context),time:'14:00',note:'顾言、沈禾、QC 许言 · 30 分钟',target:{view:'development/detail',id:state.devs[0].id}}];
  state.notifications=[{recipientIds:notificationOwners(state,'development',state.devs[0].id).filter(id=>id!==context.actorId),id:context.id(),category:'qc',title:'首样评审报告已回传',detail:'查看当前版本的专业评审结果。',at:context.now,readAt:null,target:{view:'development/detail',id:state.devs[0].id,versionId:state.devs[0].currentVersionId||undefined}}];
  seedEmailExamples(state,context);
  recalculate(state);
  // 各模块示例数据：经真实业务命令生成，失败步骤被跳过（测试要求零失败）。
  const demo=seedDemoModules(state,context),seeded=demo.state;onDemoSeedFailures?.(demo.failures);
  seeded.settings.demoSeed={version:DEMO_SEED_VERSION,seededAt:context.now};
  recalculate(seeded);
  return seeded;
}

export function getRequiredBusinessNumberPlan(state: MistState, command: MistCommand) { return platformBusinessNumberPlan(state, command); }
export type MistCommandPermission = string | readonly string[] | null;
export function mistCommandPermission(command: MistCommand): MistCommandPermission {
  const financePermission = mistFinanceCommandPermission(command);
  if (financePermission !== undefined) return financePermission;
  if(command.type.startsWith('order.internal.')){if(!['order.internal.send','order.internal.receive','order.internal.reverseCheck','order.internal.returnRejected','order.internal.cancel'].includes(command.type))throw new MistCommandError('VALIDATION','未知内部交付操作');return 'orders:write';}
  if(command.type.startsWith('order.fabric.'))return internalFabricCommandPermission(command as InternalFabricCommand);
  if(command.type.startsWith('order.governance.'))return orderGovernancePermission(command as OrderGovernanceCommand);
  if(command.type.startsWith('agent.proposal.'))return agentProposalCommandPermission(command.type);
  if(command.type==='agent.task.cancel')return null;
  if(command.type==='seal.save'||command.type==='seal.disable')return sealCommandPermission(command as SealCommand);
  if(command.type==='order.document.generate'||command.type==='market.lookbook.document')return documentGenerationPermission(command as DocumentGenerationCommand);
  if(command.type.startsWith('rfq.')||command.type.startsWith('sourcing.'))return rfqCommandPermission(command as RfqCommand);
  if(command.type.startsWith('handover.'))return handoverCommandPermission(command as HandoverCommand);
  if(command.type.startsWith('team.'))return teamCommandPermission(command as TeamCommand);
  if(command.type.startsWith('teamScope.'))return teamScopeCommandPermission(command as TeamScopeCommand);
  if(command.type.startsWith('cost.'))return orderCostCommandPermission(command as OrderCostCommand);
  if(command.type.startsWith('sample.request.'))return sampleRequestCommandPermission(command as SampleRequestCommand);
  if(command.type.startsWith('report.schedule.'))return reportSchedulePermission(command as ReportScheduleCommand);
  if(command.type.startsWith('fulfillment.'))return fulfillmentCommandPermission(command as FulfillmentCommand);
  if(command.type.startsWith('market.'))return marketCommandPermission(command as MarketCommand);
  if(command.type.startsWith('platform.'))return platformCommandPermission(command as PlatformCommand);
  if(command.type.startsWith('email.'))return emailCommandPermission(command as EmailCommand);
  if(command.type.startsWith('crm.'))return crmCommandPermission(command as CrmCommand);
  if(command.type==='development.recordQc'){if(!isRecord(command.payload))throw new MistCommandError('VALIDATION','操作格式无效');return command.payload.domain==='fabric'?'qc:fabric_chain:write':'qc:garment_chain:write';}
  if(command.type.startsWith('development.')||command.type.startsWith('fabric.')||command.type==='files.add')return 'products:write';
  if(command.type.startsWith('order.')||command.type.startsWith('production.'))return 'orders:write';
  if(command.type.startsWith('customer.')||command.type.startsWith('contact.'))return 'relations:write';
  // member.groups.set：权限 null 由仓储层限定为公司所有者（与成员授权一致）。
  if(['settings.update','notification.read','notification.readAll','review.escalate','task.complete','calendar.save','calendar.delete','task.save','member.groups.set'].includes(command.type))return null;
  throw new MistCommandError('VALIDATION','未知操作');
}
/** 「核对出运交接」：后勤已实际接手该订单的出运（订舱、装箱、单据、报关任一已登记，或已备妥/已出运）即视为核对完毕，自动办结。 */
function closeTakenOverHandoffs(state: MistState){
  const f=state.fulfillment;if(!f)return;
  for(const task of state.tasks){
    if(task.done||task.kind!=='shipping'||task.target?.view!=='orders/detail')continue;
    const orderId=task.target.id;
    if(f.shipments.some(s=>s.state!=='cancelled'&&s.lines.some(l=>l.orderId===orderId)&&(s.state==='ready'||s.state==='departed'||!!s.booking||f.packing.some(r=>r.shipmentId===s.id)||f.documents.some(d=>d.shipmentId===s.id&&d.status!=='void')||f.customs.some(c=>c.shipmentId===s.id))))task.done=true;
  }
}

export function applyMistCommand(original: MistState, command: MistCommand, context: MistContext): {state:MistState;result:MistCommandResult} {
  const result=applyMistCommandUnbound(original, command, context);
  // 任意审批进入新一轮待审或切换首顺位审批人时，清理已失效的旧提级残留，避免 /api/mist/reviews 在新待审卡片挂载旧横幅（已审结事项保留历史）。
  if(command.type!=='review.escalate'&&result.state.reviewEscalations&&Object.keys(result.state.reviewEscalations).length>0){
    for(const task of getMistReviewTasks(result.state)){
      if(task.status!=='pending')continue;
      const esc=result.state.reviewEscalations[task.id];
      if(esc&&!isActiveReviewEscalation(task,esc))delete result.state.reviewEscalations[task.id];
    }
  }
  // Closed months stay final whatever command ran (reopening is the only way back).
  if(command.type!=='finance.period.reopen')assertClosedPeriodsUntouched(original,result.state);
  if(!['fxrate.reval.post','fxrate.reval.void','finance.period.close','finance.period.reopen'].includes(command.type))assertOpenFxRevaluationsUntouched(original,result.state);
  syncClaimReplacementShipments(result.state,context);
  assertInternalDeliveryIntegrity(result.state);
  syncInternalDeliveryTasks(result.state,context);
  return result;
}
function strictStoredMinorBigInt(v: unknown, label: string, allowNegative = false): bigint {
  if (typeof v !== 'number' || !Number.isFinite(v) || (!allowNegative && v < 0)) {
    throw new MistCommandError('DATA_INVALID', `${label}数据缺失或无效`);
  }
  let minor: number;
  try {
    minor = mistMoneyMinor(Math.abs(v));
  } catch {
    throw new MistCommandError('DATA_INVALID', `${label}数据缺失或无效`);
  }
  return v < 0 ? -BigInt(minor) : BigInt(minor);
}
function formatMinorBigInt(minor: bigint): string {
  const neg = minor < BigInt(0);
  const abs = neg ? -minor : minor;
  return `${neg ? '-' : ''}${(abs / BigInt(100)).toString()}.${(abs % BigInt(100)).toString().padStart(2, '0')}`;
}
function strictLockRemainingMinorBigInt(state: MistState, lock: NonNullable<MistState['fxRecords']>[number]): bigint {
  const lockMinor = strictStoredMinorBigInt(lock.amount, `锁汇合同 ${lock.code} 金额`);
  let settledMinor = BigInt(0);
  for (const row of state.fxRecords || []) {
    if (row.kind === 'settlement' && row.lockId === lock.id && !row.reversed) {
      settledMinor += strictStoredMinorBigInt(row.amount, `锁汇交割 ${row.code} 金额`);
    }
  }
  return lockMinor - settledMinor;
}
function strictAccountBalanceMinorBigInt(state: MistState, account: NonNullable<MistState['bankAccounts']>[number]): bigint {
  let balance = strictStoredMinorBigInt(account.openingBalance, `账户 ${account.code} 余额`, true);
  for (const r of state.receipts) {
    if (r.accountId === account.id) balance += strictStoredMinorBigInt(r.amount, `账户 ${account.code} 到账 ${r.code} 金额`);
  }
  for (const x of state.payments) {
    if (x.accountId === account.id) balance -= strictStoredMinorBigInt(x.amount, `账户 ${account.code} 付款 ${x.code} 金额`, true);
  }
  for (const row of state.fxRecords || []) {
    if (row.kind !== 'settlement' || row.reversed) continue;
    if (row.toAccountId === account.id) balance += strictStoredMinorBigInt(row.localAmount, `账户 ${account.code} 结汇入账 ${row.code} 金额`);
    if (row.fromAccountId === account.id) balance -= strictStoredMinorBigInt(row.amount, `账户 ${account.code} 结汇卖出 ${row.code} 金额`);
  }
  return balance;
}
function strictAccountChronologicalAfterOutflowBigInt(
  state: MistState,
  account: NonNullable<MistState['bankAccounts']>[number],
  day: string,
  outflowMinor: bigint,
  excludeFxId?: string,
): { asOfBalanceBefore: bigint; minBalanceAfter: bigint; worstDay: string } {
  const deltas = new Map<string, bigint>();
  const addDelta = (d: string, amount: bigint) => {
    deltas.set(d, (deltas.get(d) ?? BigInt(0)) + amount);
  };
  addDelta(account.openingDate, strictStoredMinorBigInt(account.openingBalance, `账户 ${account.code} 余额`, true));
  for (const r of state.receipts) {
    if (r.accountId === account.id) addDelta(r.date, strictStoredMinorBigInt(r.amount, `账户 ${account.code} 到账 ${r.code} 金额`));
  }
  const paymentsById = new Map(state.payments.map(x => [x.id, x]));
  for (const x of state.payments) {
    if (x.accountId !== account.id) continue;
    const orig = x.reversalOf ? paymentsById.get(x.reversalOf) : undefined;
    const effectiveDate = orig && orig.accountId === account.id ? orig.date : x.date;
    addDelta(effectiveDate, -strictStoredMinorBigInt(x.amount, `账户 ${account.code} 付款 ${x.code} 金额`, true));
  }
  for (const row of state.fxRecords || []) {
    if (row.kind !== 'settlement' || row.reversed || (excludeFxId && row.id === excludeFxId)) continue;
    if (row.toAccountId === account.id) addDelta(row.date, strictStoredMinorBigInt(row.localAmount, `账户 ${account.code} 结汇入账 ${row.code} 金额`));
    if (row.fromAccountId === account.id) addDelta(row.date, -strictStoredMinorBigInt(row.amount, `账户 ${account.code} 结汇卖出 ${row.code} 金额`));
  }
  let asOfBalanceBefore = BigInt(0);
  const futureDays: string[] = [];
  for (const [d, delta] of deltas.entries()) {
    if (d <= day) asOfBalanceBefore += delta;
    else futureDays.push(d);
  }
  futureDays.sort();
  let running = asOfBalanceBefore - outflowMinor;
  let minBalanceAfter = running;
  let worstDay = day;
  for (const d of futureDays) {
    running += deltas.get(d)!;
    if (running < minBalanceAfter) {
      minBalanceAfter = running;
      worstDay = d;
    }
  }
  return { asOfBalanceBefore, minBalanceAfter, worstDay };
}
function applyMistCommandUnbound(original: MistState, command: MistCommand, context: MistContext): {state:MistState;result:MistCommandResult} {
  if(!original||original.schemaVersion!==1)throw new MistCommandError('INVALID_STATE','公司数据版本无效',500);
  if(!command||typeof command.type!=='string'||!isRecord(command.payload))throw new MistCommandError('VALIDATION','操作格式无效');
  mistCommandPermission(command);
  // 盖章签发 / 生成：核对印章与盖章件后执行原命令，再登记用印记录（见 mistSeals）。
  if(requestsSeal(command))return applySealedCommand(original,command,context,(root,plain)=>applyMistCommandUnbound(root,plain,context));
  const state: MistState=JSON.parse(JSON.stringify(original));
  normalizeMistState(state,context);
  if(command.type==='fulfillment.documents.issue')unsealDraft(state,(command.payload as {id?:unknown}).id);
  if(command.type==='seal.save'||command.type==='seal.disable'){const result=applySealCommand(state,command as SealCommand,context);return {state,result};}
  if(command.type.startsWith('order.internal.')){const result=applyInternalDeliveryCommand(state,command as InternalDeliveryCommand,context);recalculate(state);return {state,result};}
  if(command.type.startsWith('order.fabric.')){const result=applyInternalFabricCommand(state,command as InternalFabricCommand,context);recalculate(state);return {state,result};}
  if(command.type==='order.split'||command.type==='order.merge'){const result=applyOrderSplitCommand(state,command as OrderSplitCommand,context);recalculate(state);assertOrderFundingIntegrity(state);return {state,result};}
  if(command.type.startsWith('order.governance.')){const result=applyOrderGovernanceCommand(state,command as OrderGovernanceCommand,context);recalculate(state);assertOrderFundingIntegrity(state);return {state,result};}
  if(command.type.startsWith('funding.')){const result=applyOrderFundingCommand(state,command as OrderFundingCommand,context);recalculate(state);return {state,result};}
  if(command.type.startsWith('payable.')){
    const reqId=command.type==='payable.request.decide'&&typeof (command.payload as {id?:unknown}).id==='string'?(command.payload as {id:string}).id:'';
    const prevApprovals=reqId?(state.payables?.requests?.find(r=>r.id===reqId)?.approvals?.length??0):0;
    const result=applyPayablesCommand(state,command as PayablesCommand,context);
    if(reqId){
      const req=state.payables?.requests?.find(r=>r.id===reqId);
      if(req&&req.state==='pending'&&(req.approvals?.length??0)>prevApprovals&&state.reviewEscalations)delete state.reviewEscalations['payment:'+req.id];
    }
    recalculate(state);return {state,result};
  }
  if(command.type.startsWith('fxrate.')){const result=applyFxRateCommand(state,command as FxRateCommand,context);return {state,result};}
  if(command.type.startsWith('opening.')){const result=applyOpeningCommand(state,command as OpeningCommand,context);recalculate(state);return {state,result};}
  if(command.type.startsWith('agent.proposal.')){const result=applyAgentProposalCommand(state,command as AgentProposalCommand,context);return {state,result};}
  if(command.type==='agent.task.cancel'){
    if(context.viaAgent)throw new MistCommandError('FORBIDDEN','任务须由本人停止');
    for(const proposal of state.agentProposals??[])if(proposal.taskId===command.payload.id&&proposal.ownerId===context.actorId&&proposal.state==='pending')Object.assign(proposal,{state:'rejected',decidedAt:context.now,note:'所属任务已停止'});
    return {state,result:{id:command.payload.id}};
  }
  if(command.type==='finance.statement.generate'){const result=applyCustomerStatementCommand(state,command as CustomerStatementCommand,context);return {state,result};}
  if(command.type==='order.document.generate'||command.type==='market.lookbook.document'){const result=applyDocumentGeneration(state,command as DocumentGenerationCommand,context);return {state,result};}
  if(command.type==='finance.period.close'||command.type==='finance.period.reopen'){const result=applyPeriodClose(state,command as PeriodCloseCommand,context);return {state,result};}
  if(command.type.startsWith('lc.')){const result=applyLcCommand(state,command as LcCommand,context);return {state,result};}
  if(command.type.startsWith('handover.')){const result=applyHandoverCommand(state,command as HandoverCommand,context);normalizeMistState(state,context);recalculate(state);return {state,result};}
  if(command.type.startsWith('team.')){const result=applyTeamCommand(state,command as TeamCommand,context);return {state,result};}
  if(command.type.startsWith('teamScope.')){const result=applyTeamScopeCommand(state,command as TeamScopeCommand,context);return {state,result};}
  if(command.type.startsWith('cost.')){const result=applyOrderCostCommand(state,command as OrderCostCommand,context);return {state,result};}
  if(command.type.startsWith('report.schedule.')){const result=applyReportScheduleCommand(state,command as ReportScheduleCommand,context);return {state,result};}
  if(command.type.startsWith('sample.request.')){const result=applySampleRequestCommand(state,command as SampleRequestCommand,context);recalculate(state);return {state,result};}
  if(command.type.startsWith('rfq.')||command.type.startsWith('sourcing.')){const result=applyRfqCommand(state,command as RfqCommand,context);closeTakenOverHandoffs(state);normalizeMistState(state,context);recalculate(state);return {state,result};}
  if(command.type.startsWith('rebate.')){const result=applyExportRebateCommand(state,command as ExportRebateCommand,context);recalculate(state);assertOrderFundingIntegrity(state);return {state,result};}
  if(command.type.startsWith('finance.domesticInvoice.')){const result=applyDomesticTradeCommand(state,command as DomesticTradeCommand,context);recalculate(state);return {state,result};}
  if(command.type.startsWith('fulfillment.')){const result=applyFulfillmentCommand(state,command as FulfillmentCommand,context);
    // Workbench QC on a development sample keeps the case status in step (待 QC 认领 / QC 待评审 / QC result).
    if(command.type.startsWith('fulfillment.qc.')){const task=state.fulfillment.qcTasks.find(t=>t.id===(command.payload as {id?:string}).id||t.id===result?.id);if(task?.source.kind==='version'){const dev=state.devs.find(d=>d.id===(task.source as {devId:string}).devId);if(dev)updateDev(state,dev,context);}}
    closeTakenOverHandoffs(state);normalizeMistState(state,context);recalculate(state);return {state,result};}
  if(command.type==='market.lead.convertToCrm'){const result=convertLeadToCrm(state,command.payload as Extract<MarketCommand,{type:'market.lead.convertToCrm'}>['payload'],context);recalculate(state);return {state,result};}
  if(command.type.startsWith('market.')){const result=applyMarketCommand(state,command as MarketCommand,context);
    // 报价转单：报价的贸易术语、指定地点与付款条件作为订单合同初稿，仍走主单审批。
    const sourceQuote=command.type==='market.quotation.convert'?state.market?.quotations.find(q=>q.id===(command as Extract<MarketCommand,{type:'market.quotation.convert'}>).payload.id):undefined;
    for(const order of state.orders)if(!original.orders.some(old=>old.id===order.id)&&!order.governance){order.governance=createOrderGovernance(context,sourceQuote&&(result as {orderId?:string}|undefined)?.orderId===order.id?quotationContract(sourceQuote):undefined);order.state='订单草稿';order.tone='neutral';order.checklist=['拟发范围确认','收货与贸易条款确认','收款条件核对'].map((label,index)=>({id:order.id+'-check-'+index,label,done:false,note:''}));}normalizeMistState(state,context);recalculate(state);return {state,result};}
  if(command.type.startsWith('platform.')){const result=applyPlatformCommand(state,command as PlatformCommand,context);normalizeMistState(state,context);recalculate(state);return {state,result};}
  if(command.type.startsWith('email.')){const result=applyEmailCommand(state,command as EmailCommand,context);normalizeMistState(state,context);recalculate(state);return {state,result};}
  if(command.type.startsWith('crm.')){const result=applyCrmCommand(state,command as CrmCommand,context);normalizeMistState(state,context);recalculate(state);return {state,result};}
  const p:any=command.payload;
  let result:MistCommandResult={};
  switch(command.type){
    case 'development.saveDraft': {
      const v=values(p.values,false), fileIds=files(state,p.fileIds), id=p.draftId||context.id();
      const existing = p.draftId ? find(state.drafts,p.draftId,'草稿') : undefined;
      if (!existing && state.drafts.length >= 2000) throw new MistCommandError('LIMIT_EXCEEDED', '开发草稿数量已达上限（最多 2000 条），请清理后再新建');
      bindDevelopmentProduct(state,v,existing,context);
      const ownerId = existing?.ownerId ?? (existing ? undefined : context.actorId);
      state.drafts=state.drafts.filter(d=>d.id!==id);
      state.drafts.push({id,values:v,fileIds,updatedAt:context.now,...(ownerId?{ownerId}:{})}); result={id,draftId:id}; break;
    }
    case 'development.submit': {
      const v=values(p.values,true), fileIds=files(state,p.fileIds);
      const draft=p.draftId?find(state.drafts,p.draftId,'草稿'):undefined;
      bindDevelopmentProduct(state,v,draft,context);
      if(v.kind!=='new'&&!v.sourceDevId)throw new MistCommandError('VALIDATION','请选择来源开发案');
      if(v.sourceVersionId){const source=find(state.versions,v.sourceVersionId,'来源版本');if(source.devId!==v.sourceDevId)throw new MistCommandError('VALIDATION','来源版本不属于准确来源开发案');}
      if(v.sourceDevId&&developmentDomain(find(state.devs,v.sourceDevId,'来源开发案').values)!==developmentDomain(v))throw new MistCommandError('VALIDATION','来源开发案业务域不同，请分别创建开发案');
      if(developmentDomain(v)==='fabric'){if(!v.factories.length)throw new MistCommandError('VALIDATION','请至少选择一家实际面料工厂');if(!v.due)throw new MistCommandError('VALIDATION','请填写目标日期');}
      assertDevelopmentFactories(state,v.factories,developmentDomain(v)==='fabric',context);
      const owner=resolveMember(context,context.actorId,'开发负责人');
      const customer=developmentCustomer(state,v);assertRequester(state,v);
      if(customer&&(state.market?.relations||[]).some(r=>r.customerId===customer.id&&r.status==='archived'))throw new MistCommandError('PRECONDITION','客户已停用，不能创建开发案');
      if(state.devs.length>=10000)throw new MistCommandError('LIMIT_EXCEEDED','开发案台账已达上限（最多 10000 条），请联系管理员归档后再建');
      const id=context.id(), code=nextYearCode('DEV-'+(developmentDomain(v)==='fabric'?'F':'G'),state.devs.map(d=>d.code),context.now,3);
      const dev:MistDev={id,code,name:v.name,style:v.style,owner:owner.name,ownerId:owner.id,due:v.due,dueRel:'',stage:0,state:'开发计划',tone:'neutral',ver:'—',fac:v.factories.length,img:developmentDomain(v)==='fabric'?'clay':v.category.includes('西装')?'suit':v.category.includes('Blazer')?'blazer':'coat',factory:v.factories[0]?factoryName(state,v.factories[0]):'待定',sample:'—',fabric:v.fabric,goal:v.goal,customer:customer?.name||'',customerId:customer?.id||'',currentVersionId:null,versionIds:[],values:{...v,customer:customer?.name||''},fileIds,createdAt:context.now,updatedAt:context.now};
      state.devs.unshift(dev); if(v.factories.length)createRound(state,dev,{factories:v.factories,requirements:v.goal||v.name,targetDate:v.due||mistBusinessDate(context.now),fileIds:[],...(v.stages?{stages:v.stages}:{})},context); updateDev(state,dev,context);
      if(p.draftId)state.drafts=state.drafts.filter(d=>d.id!==p.draftId);
      state.tasks.unshift({id:context.id(),title:'推进 '+dev.name,due:dev.due,done:false,kind:'development',target:{view:'development/detail',id:dev.id},assigneeIds:dev.ownerId?[dev.ownerId]:[]});
      event(state,context,'development',id,'创建开发案 '+code,{view:'development/detail',id}); result={id,devId:id,versionId:dev.currentVersionId||undefined}; break;
    }
    case 'development.update': {
      const dev=find(state.devs,p.devId,'开发案');
      assertDevOpen(dev);
      if(!p.patch||typeof p.patch!=='object'||Array.isArray(p.patch))throw new MistCommandError('VALIDATION','开发计划修改内容格式无效');
      if(p.patch.domain!==undefined&&p.patch.domain!==developmentDomain(dev.values))throw new MistCommandError('PRECONDITION','已有开发案不能改变业务域，请另建案');
      const v=values({...dev.values,domain:developmentDomain(dev.values),...p.patch},true);
      if(developmentInitiator(v)!==developmentInitiator(dev.values))throw new MistCommandError('PRECONDITION','已立项开发案不能改变发起方，请另建案');
      const prevSourceProductId=(dev.values.sourceProductId||'').trim();
      const nextSourceProductId=p.patch?.sourceProductId===undefined?prevSourceProductId:String(p.patch.sourceProductId??'').trim();
      if(nextSourceProductId!==prevSourceProductId){
        if(prevSourceProductId)throw new MistCommandError('PRECONDITION','已立项开发案的来源产品档案不可替换');
        bindDevelopmentProduct(state,v,undefined,context);
      }
      if(v.kind!=='new'&&!v.sourceDevId)throw new MistCommandError('VALIDATION','请选择来源开发案');
      if(v.sourceDevId===dev.id)throw new MistCommandError('VALIDATION','来源开发案不能指向当前开发案本身');
      if(v.sourceVersionId){const source=find(state.versions,v.sourceVersionId,'来源版本');if(source.devId!==v.sourceDevId)throw new MistCommandError('VALIDATION','来源版本不属于准确来源开发案');}
      if(v.sourceDevId&&developmentDomain(find(state.devs,v.sourceDevId,'来源开发案').values)!==developmentDomain(v))throw new MistCommandError('VALIDATION','来源开发案业务域不同，请分别创建开发案');
      const customer=developmentCustomer(state,v);assertRequester(state,v);
      const hasDevBillingActivity=Boolean(
        dev.billing?.request
        ||(dev.billing?.charges||[]).some(c=>!c.voided)
        ||(state.invoices||[]).some(i=>i.devId===dev.id&&!i.voidedAt),
      );
      if(hasDevBillingActivity){
        if(!v.charged)throw new MistCommandError('PRECONDITION','该开发案已有收费记录、开票申请或开发发票，不能取消收费标记');
        if((customer?.id||'')!==(dev.customerId||''))throw new MistCommandError('PRECONDITION','该开发案已有收费记录、开票申请或开发发票，不能变更客户归属');
      }
      if(customer&&customer.id!==dev.customerId&&(state.market?.relations||[]).some(r=>r.customerId===customer.id&&r.status==='archived'))throw new MistCommandError('PRECONDITION','客户已停用，不能改挂至已停用客户');
      if(developmentDomain(v)!==developmentDomain(dev.values))throw new MistCommandError('PRECONDITION','已有开发案不能改变业务域，请另建案');
      {const added=v.factories.filter(f=>!dev.values.factories.includes(f));if(added.length)assertDevelopmentFactories(state,added,developmentDomain(v)==='fabric',context);}
      dev.values={...v,customer:customer?.name||''}; dev.name=v.name;dev.style=v.style;dev.customer=customer?.name||'';dev.customerId=customer?.id||'';dev.goal=v.goal;dev.fabric=v.fabric;dev.due=v.due;
      if(!dev.versionIds.length&&v.factories.length)createRound(state,dev,{factories:v.factories,requirements:v.goal||v.name,targetDate:v.due||mistBusinessDate(context.now),fileIds:[],...(v.stages?{stages:v.stages}:{})},context);
      updateDev(state,dev,context);event(state,context,'development',dev.id,'更新开发计划');result={devId:dev.id,versionId:dev.currentVersionId||undefined};break;
    }
    case 'development.saveConfirmationDraft': {
      const [dev,version]=versionOf(state,p.devId,p.versionId);
      assertDevOpen(dev);
      if(version.archivedAt)throw new MistCommandError('PRECONDITION','本版已留档，请通过新版本继续记录');
      const rawDraft = p.draft as unknown;
      if (!rawDraft || typeof rawDraft !== 'object' || Array.isArray(rawDraft)) {
        throw new MistCommandError('VALIDATION', '确认草稿格式无效');
      }
      const d = rawDraft as Record<string, unknown>;
      if (typeof d.result !== 'string' || !['approved', 'needs_adjustment', 'rejected'].includes(d.result)) {
        throw new MistCommandError('VALIDATION', '确认结论无效');
      }
      let samples: MistSampleRef[] | undefined;
      if (d.samples !== undefined) {
        if (!Array.isArray(d.samples) || d.samples.length > 50) throw new MistCommandError('VALIDATION', '关联样品格式无效');
        samples = d.samples.map(item => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) throw new MistCommandError('VALIDATION', '关联样品格式无效');
          const row = item as Record<string, unknown>;
          return {
            sampleId: text(row.sampleId, '样品编号', true, 120),
            code: text(row.code ?? '', '样品编码', false, 120),
            form: text(row.form ?? '', '样品形态', false, 80),
            unit: text(row.unit ?? '', '样品单位', false, 40),
          };
        });
      }
      version.confirmationDraft = {
        result: d.result as MistConfirmation['result'],
        confirmer: text(d.confirmer ?? '', '实际确认人', false, 120),
        organization: text(d.organization ?? '', '所属组织', false, 240),
        confirmedAt: text(d.confirmedAt ?? '', '确认时间', false, 64),
        basis: text(d.basis ?? '', '确认依据', false, 4000),
        originalText: text(d.originalText ?? '', '需求方原文', false, 4000),
        ...(samples !== undefined ? { samples } : {}),
      };
      dev.updatedAt=context.now;result={devId:dev.id,versionId:version.id};break;
    }
    case 'development.confirm': {
      const [dev,version]=versionOf(state,p.devId,p.versionId);
      assertDevOpen(dev);
      if(version.archivedAt)throw new MistCommandError('PRECONDITION','本版已留档，请通过新版本继续记录');
      if(!version.returnedAt)throw new MistCommandError('PRECONDITION','请先记录本版实际返样');
      if(!version.qc)throw new MistCommandError('PRECONDITION','本版尚未完成 QC 评审，QC 通过或有保留通过后才能记录需求方确认');
      if(version.qc.result==='reject')throw new MistCommandError('PRECONDITION','本版最新 QC 不通过，不能记录需求方确认；请选择整改复检、重新打样或放弃本版');
      if(!['approved','needs_adjustment','rejected'].includes(p.result))throw new MistCommandError('VALIDATION','确认结论无效');
      if(version.confirmations.length>=100)throw new MistCommandError('LIMIT_EXCEEDED','单个开发版本需求方确认记录已达上限（最多 100 条）');
      const confirmed=confirmationSamples(state,dev,version,p.sampleIds);
      const confirmation:MistConfirmation={id:context.id(),result:p.result,confirmer:text(p.confirmer,'实际确认人',true,120),organization:text(p.organization,'所属组织',false,240),confirmedAt:instant(p.confirmedAt,context),basis:text(p.basis,'确认依据'),originalText:text(p.originalText,'需求方原文',false),recordedAt:context.now,recordedBy:context.actorName,...(confirmed?{samples:confirmed}:{})};
      version.confirmations.push(confirmation);
      delete version.confirmationDraft;updateDev(state,dev,context);
      event(state,context,'development',dev.id,'记录 '+version.label+' 需求方确认'+(confirmed?'（'+confirmed.map(s=>s.form+' '+s.code).join('、')+'）':''),{view:'development/detail',id:dev.id,versionId:version.id},'general',notificationOwners(state,'development',dev.id));result={devId:dev.id,versionId:version.id};break;
    }
    case 'development.recordSample': {
      const [dev,v]=versionOf(state,p.devId,p.versionId);
      assertDevOpen(dev);
      const workBlocked=developmentFactoryWorkBlocker(state,dev,v);if(workBlocked)throw new MistCommandError('PRECONDITION',workBlocked);
      if(dev.billing?.request)throw new MistCommandError('PRECONDITION',DEVELOPMENT_BILLING_LOCK);
      if(v.minor)throw new MistCommandError('PRECONDITION','小版本 '+v.label+' 沿用大版本实物，不登记新实物');
      if(v.archivedAt||v.qc||v.confirmations.length)throw new MistCommandError('PRECONDITION','已有QC、确认或留档记录的实物不可替换，请创建新版本');
      if(state.fulfillment.samples.some(s=>s.source.kind==='version'&&s.source.versionId===v.id))throw new MistCommandError('PRECONDITION','已有入库实物不能覆盖，请创建新版本或在本版追加实物形态');
      if(v.returnedAt)throw new MistCommandError('PRECONDITION','本版已登记返样不能覆盖，请创建新版本或在本版追加实物形态');
      {const pending=devStagePendingHandovers(v);if(pending.length)throw new MistCommandError('PRECONDITION','请先登记前道交接：'+pending.map(i=>v.stages![i].factory+' → '+v.stages![i+1].factory).join('、'));}
      const isFabricDev=developmentDomain(dev.values)==='fabric';
      let nextSampleForm:string|undefined,nextSampleUnit:string|undefined,nextSampleLocation:string|undefined,nextSampleColor:string|undefined;
      if(isFabricDev){
        if(!validFabricSample(p.quantity,p.form||'',p.unit||''))throw new MistCommandError('VALIDATION','面料返样须明确形态、数量和单位：米样按米，剪片类按整数份');
        nextSampleForm=text(p.form,'实际形态');nextSampleUnit=text(p.unit,'实际单位');nextSampleLocation=text(p.location||'','实际位置',false);nextSampleColor=text(p.color||dev.values.color,'实际颜色',false);
      }else if(!Number.isInteger(p.quantity)||p.quantity<1||p.quantity>100)throw new MistCommandError('VALIDATION','成衣返样须为 1–100 的正整数件数');
      const nextSample=text(p.sample,'样品编号',true,120),nextSampleQuantity=positive(p.quantity,'返样数量'),nextReturnedAt=instant(p.returnedAt,context);
      if(isFabricDev){v.sampleForm=nextSampleForm;v.sampleUnit=nextSampleUnit;v.sampleLocation=nextSampleLocation;v.sampleColor=nextSampleColor;v.size='';}
      v.sample=nextSample;v.sampleQuantity=nextSampleQuantity;v.returnedAt=nextReturnedAt;
      applyFulfillmentCommand(state,{type:'fulfillment.samples.sync',payload:{}},context);ensureDevelopmentQcTasks(state,dev.id,v.id,context);updateDev(state,dev,context);event(state,context,'development',dev.id,'记录 '+v.label+' 返样');result={devId:dev.id,versionId:v.id};break;
    }
    case 'development.recordQc': {
      const [dev,v]=versionOf(state,p.devId,p.versionId);
      assertDevOpen(dev);
      if(v.minor)throw new MistCommandError('PRECONDITION','小版本 '+v.label+' 沿用大版本 QC 结论，不单独记录 QC');
      if(minorVersions(state,v).length)throw new MistCommandError('PRECONDITION','本版已有小版本 '+minorVersions(state,v).map(x=>x.label).join('、')+' 沿用当前 QC 结论，不能改写');
      if(v.archivedAt)throw new MistCommandError('PRECONDITION','本版已留档，请通过新版本继续记录');
      if(!v.returnedAt)throw new MistCommandError('PRECONDITION','请先记录实物返样');
      if(v.qcDecision)throw new MistCommandError('PRECONDITION',v.qcDecision.kind==='abandon'?'本版已放弃，不能再记录 QC':'本版已转为重新打样，请在新一轮版本上记录 QC');
      if(v.qc?.result==='reject')throw new MistCommandError('PRECONDITION','本版 QC 不通过；成衣请先选择整改复检后再提交复检，面料请重新打样或放弃本版');
      if(v.confirmations.length)throw new MistCommandError('PRECONDITION','本版已有需求方确认记录，不能改写 QC');
      if((p.domain||'garment')!==developmentDomain(dev.values))throw new MistCommandError('VALIDATION','QC专业权限域与准确开发版本不一致');
      if(developmentDomain(dev.values)==='fabric'&&p.qc?.measurements?.length)throw new MistCommandError('VALIDATION','面料开发不套成衣尺寸公差，请填写面料实测');
      const fabricFacts=normalizeFabricQcMeasurements(p.qc?.fabricMeasurements);
      if(developmentDomain(dev.values)==='garment'&&fabricFacts.length)throw new MistCommandError('VALIDATION','成衣QC不接收面料实测');
      if(!['pass','conditional','reject'].includes(p.qc?.result))throw new MistCommandError('VALIDATION','QC结论无效');
      const measurements=p.qc.measurements===undefined?[]:p.qc.measurements;
      if(!Array.isArray(measurements)||measurements.length>200)throw new MistCommandError('VALIDATION','测量记录最多支持200行');
      const measured=(value:unknown,label:string)=>{if(typeof value!=='number'||!Number.isFinite(value)||value<0)throw new MistCommandError('VALIDATION',label+'须为有限非负数');return value;};
      const facts=measurements.map((row:unknown,index:number)=>{
        if(!row||typeof row!=='object')throw new MistCommandError('VALIDATION','测量记录格式无效');
        const item=row as Record<string,unknown>,label='测量点'+(index+1);
        return{point:text(item.point,label+'部位',true,120),standard:measured(item.standard,label+'标准'),actual:measured(item.actual,label+'实测'),tolerance:measured(item.tolerance,label+'公差')};
      });
      if(p.qc.appearanceDefects!==undefined&&(!Number.isSafeInteger(p.qc.appearanceDefects)||p.qc.appearanceDefects<0))throw new MistCommandError('VALIDATION','外观缺陷数量须为非负整数');
      const nextQc:MistQc={result:p.qc.result,reviewer:text(p.qc.reviewer,'评审人',true,120),reviewedAt:instant(p.qc.reviewedAt,context),report:text(p.qc.report,'报告编号',true,120),opinion:text(p.qc.opinion,'专业意见'),measurements:facts,...(developmentDomain(dev.values)==='fabric'?{fabricMeasurements:fabricFacts}:{}),...(p.qc.appearanceDefects===undefined?{}:{appearanceDefects:p.qc.appearanceDefects})};
      if(v.qc&&(v.qcHistory?.length||0)>=100)throw new MistCommandError('LIMIT_EXCEEDED','该版本历次 QC 记录已达上限（最多 100 条），请开启新版本继续评审');
      if(v.qc)v.qcHistory=[...(v.qcHistory||[]),v.qc];
      v.qc=nextQc;
      recordDevelopmentQcOnTasks(state,dev.id,v.id,v.qc,context);
      updateDev(state,dev,context);event(state,context,'development',dev.id,'记录 '+v.label+' QC评审',{view:'development/detail',id:dev.id,versionId:v.id},'qc',notificationOwners(state,'development',dev.id));result={devId:dev.id,versionId:v.id};break;
    }
    case 'development.move': {
      const dev=find(state.devs,p.devId,'开发案'), v=state.versions.find(x=>x.id===dev.currentVersionId);
      assertDevOpen(dev);
      if(!Number.isInteger(p.stage)||p.stage<0||p.stage>4)throw new MistCommandError('VALIDATION','阶段无效');
      if(p.stage>=1&&!v)throw new MistCommandError('PRECONDITION','请先指定工厂并建立样品版本');
      if(p.stage>=2&&!v?.returnedAt)throw new MistCommandError('PRECONDITION','请先记录实际返样');
      if(p.stage>=3&&(!v?.qc||v.qc.result==='reject'))throw new MistCommandError('PRECONDITION','本版 QC 通过或有保留通过后才能进入需求方确认');
      if(p.stage===4&&v?.confirmations.at(-1)?.result!=='approved')throw new MistCommandError('PRECONDITION','本版尚未获得需求方认可');
      dev.stage=p.stage;dev.updatedAt=context.now;event(state,context,'development',dev.id,'进入 '+STAGES[p.stage]);result={devId:dev.id};break;
    }
    case 'development.revise': {
      const [dev,previous]=versionOf(state,p.devId,p.versionId), note=text(p.note,'改版说明');
      const chain=previous.stages?.map(({factoryId,process})=>({factoryId,process}));
      const {round,versions}=createRound(state,dev,{factories:chain?chain.map(row=>row.factoryId):[previous.factoryId],requirements:note,referenceVersionIds:[previous.id],targetDate:dev.due||mistBusinessDate(context.now),fileIds:[],...(chain?{stages:chain}:{})},context),version=versions[0];
      updateDev(state,dev,context);
      event(state,context,'development',dev.id,'创建改版 '+version.label,{view:'development/detail',id:dev.id,versionId:version.id},'general',notificationOwners(state,'development',dev.id));result={devId:dev.id,versionId:version.id,roundId:round.id};break;
    }
    case 'development.material.add':case 'development.material.addDeveloped':case 'development.material.edit':case 'development.material.remove':{result=applyGarmentMaterial(state,command,context);break;}
    case 'development.trimTask.save':
    case 'development.trimTask.notice':
    case 'development.trimTask.confirm':
    case 'development.trimTask.catalog': {
      result = applyGarmentTrimTask(state, command, context);
      break;
    }
    case 'development.reference.add':case 'development.reference.remove':case 'development.reference.dispatch':case 'development.reference.return':{result=applyDevelopmentReferenceCommand(state,command,context);break;}
    case 'development.incoming.receive':case 'development.incoming.dispatch':case 'development.incoming.return':{
      result=applyDevelopmentIncomingCommand(state,command,context);break;
    }
    case 'development.task.end': {result=applyDevelopmentTaskEnd(state,command,context);updateDev(state,find(state.devs,p.devId,'开发案'),context);break;}
    case 'development.task.reopen': {result=applyDevelopmentTaskReopen(state,command,context);updateDev(state,find(state.devs,p.devId,'开发案'),context);break;}
    case 'development.close': {
      const dev=find(state.devs,p.devId,'开发案');
      if(p.kind!=='archived'&&p.kind!=='cancelled')throw new MistCommandError('VALIDATION','开发案结束方式无效');
      if(dev.closure)throw new MistCommandError('PRECONDITION','开发案已'+(dev.closure.kind==='cancelled'?'取消':dev.closure.kind==='archived'?'归档':'结案'));
      const note=text(p.reason,'原因'),closureId=context.id(),dispositions=closeDevelopmentFactoryTasks(state,dev,p.taskResolutions,p.retainFollowups,context,closureId);
      dev.closure={id:closureId,kind:p.kind,at:context.now,by:context.actorName,...(context.actorId?{byId:context.actorId}:{}),reason:note};updateDev(state,dev,context);
      event(state,context,'development',dev.id,(p.kind==='cancelled'?'取消开发案：':'归档开发案：')+dev.closure.reason,{view:'development/detail',id:dev.id},'general',notificationOwners(state,'development',dev.id));
      state.events[0].developmentLifecycle={action:'closed',closure:{...dev.closure,id:dev.closure.id!},...(context.actorId?{actorId:context.actorId}:{}),expectedVersionId:dev.currentVersionId??null,...dispositions};result={devId:dev.id};break;
    }
    case 'development.reopen': {
      const dev=find(state.devs,p.devId,'开发案');if(!dev.closure)throw new MistCommandError('PRECONDITION','开发案尚未结束');
      if(dev.customerId&&(state.market?.relations||[]).some(r=>r.customerId===dev.customerId&&r.status==='archived'))throw new MistCommandError('PRECONDITION','客户已停用，不能恢复该客户名下的开发案');
      const reason=text(p.reason,'恢复原因'),source=developmentReopenSource(state,dev);if(!source)throw new MistCommandError('PRECONDITION','关闭记录无法核对，暂不能恢复');
      if(text(p.closureId,'关闭记录')!==source.closureId)throw new MistCommandError('REVISION_CONFLICT','开发案关闭记录已变化，请重新核对后恢复',409);
      if(p.expectedVersionId!==null&&typeof p.expectedVersionId!=='string')throw new MistCommandError('VALIDATION','请核对当前开发版本');
      if(p.expectedVersionId!==source.expectedVersionId)throw new MistCommandError('REVISION_CONFLICT','当前版本已变化，请重新核对后恢复',409);
      delete dev.closure;updateDev(state,dev,context);
      event(state,context,'development',dev.id,'恢复开发案：'+reason,{view:'development/detail',id:dev.id,versionId:dev.currentVersionId||undefined},'general',notificationOwners(state,'development',dev.id));
      state.events[0].developmentLifecycle={action:'reopened',closure:source.closure,reason,...(context.actorId?{actorId:context.actorId}:{}),expectedVersionId:source.expectedVersionId};result={devId:dev.id};break;
    }
    case 'development.qc.decide': {
      const [dev,v]=versionOf(state,p.devId,p.versionId);
      assertDevOpen(dev);
      if(v.archivedAt)throw new MistCommandError('PRECONDITION','本版已留档，请通过新版本继续记录');
      if(v.qc?.result!=='reject')throw new MistCommandError('PRECONDITION','只有最新 QC 不通过的版本才需要选择处理方式');
      if(v.qcDecision)throw new MistCommandError('PRECONDITION','本版已选择处理方式');
      if(p.decision!=='rework'&&p.decision!=='abandon')throw new MistCommandError('VALIDATION','处理方式无效；重新打样请开新一轮');
      if(p.decision==='abandon'&&!(typeof p.note==='string'&&p.note.trim()))throw new MistCommandError('VALIDATION','放弃本版须填写原因');
      const decision:MistQcDecision={kind:p.decision,note:text(p.note||'','处理说明',false),decidedAt:context.now,decidedBy:context.actorName};
      if(p.decision==='rework'){
        const work=developmentFactoryWorkBlocker(state,dev,v);if(work)throw new MistCommandError('PRECONDITION',work);
        if(developmentDomain(dev.values)==='fabric')throw new MistCommandError('VALIDATION','面料开发没有整改复检，请重新打样或放弃本版');
        if((v.qcHistory?.length||0)>=100)throw new MistCommandError('LIMIT_EXCEEDED','该版本历次 QC 整改记录已达上限（最多 100 条），请重新打样或放弃本版');
        v.qcHistory=[...(v.qcHistory||[]),{...v.qc,decision}];v.qc=null;
      }else v.qcDecision=decision;
      updateDev(state,dev,context);
      event(state,context,'development',dev.id,(p.decision==='rework'?'整改复检 ':'放弃 ')+v.label,{view:'development/detail',id:dev.id,versionId:v.id},'qc',notificationOwners(state,'development',dev.id));
      result={devId:dev.id,versionId:v.id};break;
    }
    case 'development.stage.handover': {
      const [dev,v]=versionOf(state,p.devId,p.versionId);
      const blocked=developmentFactoryWorkBlocker(state,dev,v)||developmentRoundBlocker(state,dev)||devStageHandoverBlocker(v,p.stageIndex);if(blocked)throw new MistCommandError('PRECONDITION',blocked);
      if((v.stageHandovers||[]).some(row=>row.stageIndex===p.stageIndex))throw new MistCommandError('CONFLICT','该道工序已登记交接',409);
      const handoverDate=date(p.date,'交接日期');if(handoverDate>mistBusinessDate(context.now))throw new MistCommandError('VALIDATION','交接日期不得在未来');
      if((v.stageHandovers||[]).some(row=>row.stageIndex<p.stageIndex&&row.date>handoverDate))throw new MistCommandError('VALIDATION','交接日期不能早于前道交接日期');
      const row:DevStageHandover={id:context.id(),stageIndex:p.stageIndex,quantity:positive(Number(p.quantity),'交接数量'),unit:text(p.unit,'交接单位',true,20),date:handoverDate,note:text(p.note,'交接依据',true,1000),at:context.now,actor:context.actorName};
      v.stageHandovers=[...(v.stageHandovers||[]),row];updateDev(state,dev,context);
      const from=v.stages![p.stageIndex],to=v.stages![p.stageIndex+1];
      event(state,context,'development',dev.id,`${v.label} 前道交接：${from.factory} → ${to.factory} ${row.quantity} ${row.unit}`,{view:'development/detail',id:dev.id,versionId:v.id},'general',notificationOwners(state,'development',dev.id));
      result={devId:dev.id,versionId:v.id};break;
    }
    case 'development.round.create': {
      const dev=find(state.devs,p.devId,'开发案');
      const source=p.resampleFromVersionId?state.versions.find(row=>row.id===p.resampleFromVersionId&&row.devId===dev.id):undefined;
      if(p.resampleFromVersionId){
        if(!source)throw new MistCommandError('VALIDATION','重新打样的来源版本不存在');
        if(source.qc?.result!=='reject'||source.qcDecision)throw new MistCommandError('PRECONDITION','只有 QC 不通过且尚未处理的版本才能重新打样');
      }
      const {round,versions}=createRound(state,dev,p,context);
      if(source)source.qcDecision={kind:'resample',note:text(p.requirements,'本轮要求'),decidedAt:context.now,decidedBy:context.actorName,roundId:round.id};
      updateDev(state,dev,context);
      event(state,context,'development',dev.id,'开启第 '+round.number+' 轮：'+versions.map(v=>v.label).join('、'),{view:'development/detail',id:dev.id,versionId:versions[0].id},'general',notificationOwners(state,'development',dev.id));
      result={devId:dev.id,roundId:round.id,versionId:versions[0].id,versionIds:versions.map(v=>v.id)};break;
    }
    case 'development.round.updateRequirements': {
      const dev=find(state.devs,p.devId,'开发案'), closure=developmentClosure(state,dev);
      if(closure)throw new MistCommandError('PRECONDITION','开发案'+closure.label+'，不能再改共同要求');
      const round=(state.rounds||[]).find(row=>row.id===p.roundId&&row.devId===dev.id);
      if(!round)throw new MistCommandError('NOT_FOUND','轮次不存在');
      const requirements=text(p.requirements,'本轮共同要求');
      if(requirements===round.requirements)throw new MistCommandError('PRECONDITION','共同要求没有变化');
      round.requirements=requirements;round.requirementsUpdatedAt=context.now;round.requirementsUpdatedBy=context.actorName;
      const pending=state.versions.filter(v=>v.roundId===round.id&&!factoryTaskSync(state,v)?.inSync).map(v=>v.label);
      dev.updatedAt=context.now;
      event(state,context,'development',dev.id,'修改第 '+round.number+' 轮共同要求'+(pending.length?'；待逐厂同步：'+pending.join('、'):''),{view:'development/detail',id:dev.id},'general',notificationOwners(state,'development',dev.id));
      result={devId:dev.id,roundId:round.id};break;
    }
    case 'development.version.syncRequirements': {
      const [dev,v]=versionOf(state,p.devId,p.versionId), blocked=factoryTaskSyncBlocker(state,dev,v);
      if(blocked)throw new MistCommandError('PRECONDITION',blocked);
      const round=factoryTaskSync(state,v)!.round;
      const task:MistFactoryTask=v.task||{...defaultFactoryTask(dev,v.factory,round.targetDate),commonRequirements:'',sampleQuantity:v.sampleQuantity,syncedAt:'',syncedBy:''};
      v.task={...task,commonRequirements:round.requirements,syncedAt:context.now,syncedBy:context.actorName};
      v.note=factoryTaskNote(round.requirements,v.task.extraRequirements);
      dev.updatedAt=context.now;
      event(state,context,'development',dev.id,v.label+' 已同步第 '+round.number+' 轮共同要求',{view:'development/detail',id:dev.id,versionId:v.id},'general',notificationOwners(state,'development',dev.id));
      result={devId:dev.id,versionId:v.id};break;
    }
    case 'development.notice.generate': {
      const [dev,v]=versionOf(state,p.devId,p.versionId), snapshot=prepareDevelopmentNoticeSnapshot(state,p,context);
      const artifact=(context as MistContext&{developmentNotice?:DevNoticeArtifact}).developmentNotice;
      if(!artifact||artifact.record.versionId!==v.id||artifact.record.snapshotFingerprint!==developmentNoticeFingerprint(snapshot)||developmentNoticeFingerprint(artifact.record.snapshot)!==artifact.record.snapshotFingerprint||artifact.record.contentFingerprint!==developmentNoticeFingerprint(developmentNoticeContent(state,dev,v))||artifact.record.fileId!==artifact.file.id)throw new MistCommandError('PRECONDITION','通知单须由服务端按当前工厂任务生成并归档');
      const record=artifact.record;
      if(state.versions.some(row=>row.notices?.some(n=>n.id===record.id||n.fileId===record.fileId))||state.files.some(f=>f.id===artifact.file.id))throw new MistCommandError('CONFLICT','通知单记录或文件已存在',409);
      if((v.notices?.length||0)>=100)throw new MistCommandError('LIMIT_EXCEEDED','该版本试样通知单生成记录已达上限（最多 100 份），请直接下载已有通知单');
      state.files.push(structuredClone(artifact.file));v.notices=[...(v.notices||[]),structuredClone(record)];dev.updatedAt=context.now;
      event(state,context,'development',dev.id,'生成'+snapshot.title+' '+record.noticeNo+'（'+v.factory+'）',{view:'development/detail',id:dev.id,versionId:v.id},'general',notificationOwners(state,'development',dev.id));
      result={devId:dev.id,versionId:v.id,noticeId:record.id,fileId:record.fileId};break;
    }
    case 'development.version.addSampleForm': {
      const [dev,v]=versionOf(state,p.devId,p.versionId), blocked=sampleFormBlocker(state,dev,v);
      if(blocked)throw new MistCommandError('PRECONDITION',blocked);
      if(!validFabricSample(p.quantity,p.form,p.unit))throw new MistCommandError('VALIDATION','面料实物须明确形态、数量和单位：米样按米或码，按份 / 张 / 个 / 色位计须为整数');
      const form=text(p.form,'实物形态',true,60), unit=text(p.unit,'单位',true,20);
      const {id}=applyFulfillmentCommand(state,{type:'fulfillment.samples.create',payload:{name:dev.name,category:'面料',form,unit,quantity:p.quantity,location:text(p.location||'','位置',false,240),size:'',color:text(p.color||v.sampleColor||dev.values.color||'','颜色',false,120),source:{kind:'version',devId:dev.id,versionId:v.id},fileIds:[],note:text(p.note||'','备注',false,1000)||('来源实物 '+v.sample+' 追加'+form)}},context) as {id:string};
      const sample=find(state.fulfillment.samples,id,'样品');
      ensureDevelopmentQcTasks(state,dev.id,v.id,context);
      updateDev(state,dev,context);
      event(state,context,'development',dev.id,v.label+' 追加实物形态 '+form+' '+sample.quantity+' '+unit+'（'+sample.code+'）',{view:'development/detail',id:dev.id,versionId:v.id},'general',notificationOwners(state,'development',dev.id));
      result={devId:dev.id,versionId:v.id,id};break;
    }
    case 'development.sample.dispatch': {
      const [dev,v]=versionOf(state,p.devId,p.versionId),purpose=sampleSendPurpose(p.purpose,{source:{kind:'version',devId:dev.id,versionId:v.id}}),blocked=sampleDispatchBlocker(state,dev,v,purpose,p.sampleId);
      if(blocked)throw new MistCommandError('PRECONDITION',blocked);
      if(purpose!=='testing'&&purpose!=='rework'&&developmentInitiator(dev.values)!=='internal'&&dev.customerId){
        if((state.market?.relations||[]).some(r=>r.customerId===dev.customerId&&r.status==='archived'))throw new MistCommandError('PRECONDITION','客户已停用，不能寄送开发样品');
        const held=relationHoldReason(state,{customerId:dev.customerId},Boolean(context.can&&!context.can('relations:read')));if(held)throw new MistCommandError('PRECONDITION',held);
      }
      const sample=developmentVersionSamples(state,v).find(s=>s.id===p.sampleId);
      if(!sample)throw new MistCommandError('VALIDATION','请选择本版的准确实物');
      if(typeof p.quantity!=='number'||!Number.isFinite(p.quantity)||p.quantity<=0)throw new MistCommandError('VALIDATION','寄出数量必须为有效正数');
      if(!sampleUnitAllowsDecimal(sample.unit)&&!Number.isInteger(p.quantity))throw new MistCommandError('VALIDATION','按'+sample.unit+'计的实物必须整数寄出');
      if(p.quantity>sample.available)throw new MistCommandError('PRECONDITION','寄出数量超过可用余额（'+sample.available+' '+sample.unit+'）');
      const recipient=text(p.recipient,'收件方',true,240), trackingNo=text(p.trackingNo||'','运单号',false,120), fee=p.fee==null?null:sampleFee(p.fee), note=text(p.note||'','备注',false,1000);
      const sendBlocked=sampleSendBlocker(state,sample,purpose,note,p.purpose!==undefined);if(sendBlocked)throw new MistCommandError('PRECONDITION',sendBlocked);
      if((v.dispatches?.length||0)>=500)throw new MistCommandError('LIMIT_EXCEEDED','单个开发版本寄样记录已达上限（最多 500 条），请新建版本后再寄样');
      // 开发案直寄走开发业务权限（与开发来样/参考实物寄厂一致），不经过直接样品间命令双权门禁。
      const {id:movementId}=applyFulfillmentSampleMove(state,{id:sample.id,kind:'send',sendPurpose:purpose,quantity:p.quantity,person:recipient,location:'',note:['寄样 '+dev.code+' '+v.label,trackingNo&&('运单 '+trackingNo),note].filter(Boolean).join('；'),...(p.sourceLocation!==undefined?{sourceLocation:p.sourceLocation}:{})},context) as {id:string};
      const dispatchId=context.id(), movement=find(state.fulfillment.sampleMovements,movementId,'出库流水');
      movement.development={devId:dev.id,versionId:v.id,dispatchId};if(trackingNo)movement.trackingNo=trackingNo;
      (v.dispatches||=[]).push({id:dispatchId,sampleId:sample.id,sampleCode:sample.code,form:sample.form,unit:sample.unit,quantity:movement.quantity,purpose,recipient,trackingNo,fee,note,movementId,recordedAt:context.now,recordedBy:context.actorName});
      updateDev(state,dev,context);
      event(state,context,'development',dev.id,v.label+' 寄样 '+sample.form+' '+movement.quantity+' '+sample.unit+' → '+recipient+(trackingNo?'（运单 '+trackingNo+'）':''),{view:'development/detail',id:dev.id,versionId:v.id},'general',notificationOwners(state,'development',dev.id));
      result={devId:dev.id,versionId:v.id,id:dispatchId};break;
    }
    case 'development.sample.dispatchReceived': {
      const [dev,v]=versionOf(state,p.devId,p.versionId), row=(v.dispatches||[]).find(d=>d.id===p.dispatchId);
      if(!row)throw new MistCommandError('NOT_FOUND','寄样记录不存在',404);
      if(row.receipt)throw new MistCommandError('PRECONDITION','已登记签收，不能覆盖');
      const recordedDay=/^\d{4}-\d{2}-\d{2}$/.test(row.recordedAt)?row.recordedAt:platformBusinessDate(row.recordedAt);
      const day=date(p.date);if(day<recordedDay)throw new MistCommandError('VALIDATION','签收日期不能早于寄出');if(day>platformBusinessDate(context.now))throw new MistCommandError('VALIDATION','签收日期不能在未来');
      row.receipt={date:day,feedback:text(p.feedback||'','客户意见',false,2000),at:context.now,actor:context.actorName};dev.updatedAt=context.now;
      event(state,context,'development',dev.id,v.label+' 寄样 '+row.sampleCode+' 客户 '+day+' 签收'+(row.receipt.feedback?'：'+row.receipt.feedback:''),{view:'development/detail',id:dev.id,versionId:v.id},'general',notificationOwners(state,'development',dev.id));
      result={devId:dev.id,versionId:v.id,id:row.id};break;
    }
    case 'development.sample.dispatchFee': {
      const [dev,v]=versionOf(state,p.devId,p.versionId), row=(v.dispatches||[]).find(d=>d.id===p.dispatchId);
      if(dev.closure?.kind==='cancelled')throw new MistCommandError('PRECONDITION','已取消开发案不能补登寄样费');
      if(dev.billing?.request)throw new MistCommandError('PRECONDITION',DEVELOPMENT_BILLING_LOCK);
      if(!row)throw new MistCommandError('NOT_FOUND','寄样记录不存在',404);
      if(row.fee)throw new MistCommandError('PRECONDITION','寄样费已登记，不能覆盖');
      row.fee=sampleFee(p.fee);row.feeRecordedAt=context.now;row.feeRecordedBy=context.actorName;dev.updatedAt=context.now;
      event(state,context,'development',dev.id,v.label+' 补登寄样费 '+row.fee.amount+' '+row.fee.currency+'（'+row.sampleCode+'）');
      result={devId:dev.id,versionId:v.id,id:row.id};break;
    }
    case 'development.fee.recordMaking': {
      const dev=find(state.devs,p.devId,'开发案'), blocked=makingFeeBlocker(state,dev,p.sampleId);
      if(blocked)throw new MistCommandError('PRECONDITION',blocked);
      const sample=developmentSamplesOf(state,dev).find(s=>s.id===p.sampleId)!, fee=sampleFee({amount:p.amount,currency:p.currency});
      if(fee.amount<=0)throw new MistCommandError('VALIDATION','金额须大于零');
      if((dev.billing?.makingFees?.length||0)>=500)throw new MistCommandError('LIMIT_EXCEEDED','单个开发案制作费记录已达上限（最多 500 条）');
      const versionId=sample.source.kind==='version'?sample.source.versionId:'';
      (dev.billing||={makingFees:[]}).makingFees.push({sampleId:sample.id,versionId,sampleCode:sample.code,form:sample.form,amount:fee.amount,currency:fee.currency,recordedAt:context.now,recordedBy:context.actorName});
      dev.updatedAt=context.now;
      event(state,context,'development',dev.id,'登记制作费 '+sample.form+' '+sample.code+'：'+fee.amount+' '+fee.currency);
      result={devId:dev.id,id:sample.id};break;
    }
    case 'development.expense.add': {
      const dev=find(state.devs,p.devId,'开发案');
      if(dev.closure?.kind==='cancelled')throw new MistCommandError('PRECONDITION','开发案已取消');
      if(p.versionId&&!dev.versionIds.includes(p.versionId))throw new MistCommandError('VALIDATION','费用必须关联本案版本');
      const fee=sampleFee({amount:p.amount,currency:p.currency}),expenseDate=date(p.date,'费用日期');
      if(fee.amount<=0)throw new MistCommandError('VALIDATION','金额须大于零');
      if(expenseDate>mistBusinessDate(context.now))throw new MistCommandError('VALIDATION','费用日期不得在未来');
      if((dev.billing?.expenses?.length||0)>=500)throw new MistCommandError('LIMIT_EXCEEDED','单个开发案公司支出记录已达上限（最多 500 条）');
      const description=text(p.description,'费用说明'),id=context.id();
      (dev.billing||={makingFees:[]}).expenses||=[];
      dev.billing.expenses.push({id,...fee,description,date:expenseDate,...(p.versionId?{versionId:p.versionId}:{}),at:context.now,actor:context.actorName});
      dev.updatedAt=context.now;event(state,context,'development',dev.id,'登记公司支出 '+fee.amount+' '+fee.currency,{view:'development/detail',id:dev.id},'general',notificationOwners(state,'development',dev.id));result={id,devId:dev.id};break;
    }
    case 'development.charge.add': {
      const dev=find(state.devs,p.devId,'开发案');
      if(!developmentCharged(dev.values)||developmentInitiator(dev.values)==='internal')throw new MistCommandError('PRECONDITION','本案没有对客收费');
      if(dev.closure?.kind==='cancelled')throw new MistCommandError('PRECONDITION','开发案已取消');
      if(!state.customers.some(customer=>customer.id===dev.customerId))throw new MistCommandError('PRECONDITION','请先确认本案客户');
      if((state.market?.relations||[]).some(r=>r.customerId===dev.customerId&&r.status==='archived'))throw new MistCommandError('PRECONDITION','客户已停用，不能登记对客收费');
      {const held=relationHoldReason(state,{customerId:dev.customerId},Boolean(context.can&&!context.can('relations:read')));if(held)throw new MistCommandError('PRECONDITION',held);}
      const versionIds=strings(p.versionIds,'收费版本');
      if(!versionIds.length||versionIds.some(id=>!dev.versionIds.includes(id)))throw new MistCommandError('VALIDATION','请选择本案的收费版本');
      const fee=sampleFee({amount:p.amount,currency:p.currency});
      if(fee.amount<=0)throw new MistCommandError('VALIDATION','金额须大于零');
      if((dev.billing?.charges?.length||0)>=500)throw new MistCommandError('LIMIT_EXCEEDED','单个开发案对客收费记录已达上限（最多 500 条）');
      const description=text(p.description,'收费内容'),evidence=text(p.evidence,'收费约定依据'),id=context.id();
      (dev.billing||={makingFees:[]}).charges||=[];
      dev.billing.charges.push({id,versionIds,description,...fee,evidence,at:context.now,actor:context.actorName});
      dev.updatedAt=context.now;delete dev.billing.settledAt;event(state,context,'development',dev.id,'登记对客收费 '+fee.amount+' '+fee.currency,{view:'development/detail',id:dev.id},'general',notificationOwners(state,'development',dev.id));result={id,devId:dev.id};break;
    }
    case 'development.charge.void': {
      const dev=find(state.devs,p.devId,'开发案'),charge=unbilledDevelopmentCharges(state,dev).find(row=>row.id===p.chargeId);
      if(!charge)throw new MistCommandError('PRECONDITION','仅未开票的有效收费项可作废');
      charge.voided={at:context.now,actor:context.actorName,reason:text(p.reason,'作废原因')};
      event(state,context,'development',dev.id,'作废收费项：'+charge.voided.reason,{view:'development/detail',id:dev.id},'general',notificationOwners(state,'development',dev.id));result={id:charge.id,devId:dev.id};break;
    }
    case 'development.billing.withdraw': {
      const dev=find(state.devs,p.devId,'开发案'),request=dev.billing?.request;
      if(!request||request.state!=='pending'||request.invoiceIds.length)throw new MistCommandError('PRECONDITION','仅未开票的申请可撤回');
      const reason=text(p.reason,'撤回原因');
      (dev.billing!.requestHistory||=[]).push({...structuredClone(request),withdrawnAt:context.now,withdrawnBy:context.actorName,reason});
      for(const task of state.tasks)if(task.id===request.taskId)task.done=true;
      delete dev.billing!.request;updateDev(state,dev,context);
      event(state,context,'development',dev.id,'撤回费用开票申请：'+reason,{view:'development/detail',id:dev.id},'general',notificationOwners(state,'development',dev.id));result={devId:dev.id};break;
    }
    case 'development.billing.issue': {
      const dev=find(state.devs,p.devId,'开发案');
      if(!developmentCharged(dev.values)||developmentInitiator(dev.values)==='internal')throw new MistCommandError('PRECONDITION','本案没有对客收费');
      if(dev.closure?.kind==='cancelled')throw new MistCommandError('PRECONDITION','开发案已取消');
      if(dev.billing?.request?.state==='pending')throw new MistCommandError('PRECONDITION','请先撤回原费用开票申请，按客户约定核对收费项');
      const customer=find(state.customers,dev.customerId||'','客户'),chargeIds=strings(p.chargeIds,'收费项');
      if((state.market?.relations||[]).some(r=>r.customerId===customer.id&&r.status==='archived'))throw new MistCommandError('PRECONDITION','客户已停用，不能开具开发发票');
      {const held=relationHoldReason(state,{customerId:customer.id});if(held)throw new MistCommandError('PRECONDITION',held);}
      if(!chargeIds.length||new Set(p.chargeIds).size!==p.chargeIds.length)throw new MistCommandError('VALIDATION','请选择不重复的收费项');
      const available=unbilledDevelopmentCharges(state,dev),lines=chargeIds.map(id=>available.find(charge=>charge.id===id)||null);
      if(lines.some(line=>!line))throw new MistCommandError('PRECONDITION','收费项不属于本案或已开票');
      const selected=lines.filter((line):line is NonNullable<typeof line>=>!!line),totals=billingTotals(selected);
      if(totals.length!==1)throw new MistCommandError('VALIDATION','不同币种须分别开票');
      const number=text(p.number,'发票编号'),due=date(p.due,'到期日'),issuedAt=platformBusinessDate(context.now),fileIds=files(state,p.fileIds);
      if(due<issuedAt)throw new MistCommandError('VALIDATION','到期日不能早于开票日期');
      if(state.invoices.some(invoice=>typeof invoice.code==='string'&&invoice.code.trim().toLowerCase()===number.trim().toLowerCase()&&!invoice.voidedAt))throw new MistCommandError('CONFLICT','发票编号已使用');
      if(!fileIds.length)throw new MistCommandError('PRECONDITION','请上传核对后的发票原件');
      if(state.invoices.length>=20000)throw new MistCommandError('LIMIT_EXCEEDED','应收发票台账已达上限（最多 20000 条），请联系管理员归档后再建');
      const id=context.id(),total=totals[0];
      state.invoices.push({id,code:number,orderId:'',order:dev.code,customer:customer.name,customerId:customer.id,due,amount:total.amount,open:0,currency:total.currency,devId:dev.id,developmentChargeIds:chargeIds,fileIds,issuedById:context.actorId,issuedAt,financeStatus:'pending'});
      (dev.billing||={makingFees:[]}).invoices||=[];dev.billing.invoices.push({invoiceId:id,chargeIds,lines:structuredClone(selected),fileIds:[...fileIds],at:context.now,actor:context.actorName});
      event(state,context,'invoice',id,'业务开具开发发票 '+number+'，待财务确认',{view:'invoices',id},'general',notificationOwners(state,'invoice',id));
      dev.updatedAt=context.now;event(state,context,'development',dev.id,'开具开发发票 '+number,{view:'development/detail',id:dev.id},'general',notificationOwners(state,'development',dev.id));
      result={id,devId:dev.id};break;
    }
    case 'development.version.recordMinor': {
      const [dev,parent]=versionOf(state,p.devId,p.versionId), blocked=minorVersionBlocker(state,dev,parent);
      if(blocked)throw new MistCommandError('PRECONDITION',blocked);
      assertDevOpen(dev);
      const change=text(p.change,'调整内容'), siblings=minorVersions(state,parent), seq=siblings.length+1, id=context.id();
      const uses=garmentMaterialUses(state,parent);
      const minor:MistVersion={id,devId:dev.id,label:minorVersionLabel(physicalVersionLabel(state,dev,parent),seq),factoryId:parent.factoryId,factory:parent.factory,sample:parent.sample,sampleQuantity:parent.sampleQuantity,
        ...(parent.sampleForm!==undefined?{sampleForm:parent.sampleForm}:{}),...(parent.sampleUnit!==undefined?{sampleUnit:parent.sampleUnit}:{}),
        size:parent.size,fabric:parent.fabric,img:parent.img,fileIds:[...parent.fileIds],returnedAt:parent.returnedAt,qc:structuredClone(parent.qc),confirmations:[],archivedAt:null,note:change,
        ...(parent.roundId?{roundId:parent.roundId}:{}),...(parent.factoryLetter?{factoryLetter:parent.factoryLetter}:{}),
        ...(uses.length ? { materialUses: structuredClone(uses) } : {}),
        minor:{parentVersionId:parent.id,seq,change,recordedAt:context.now,recordedBy:context.actorName}};
      const after=dev.versionIds.indexOf((siblings.at(-1)||parent).id);
      if(state.versions.length>=50000)throw new MistCommandError('LIMIT_EXCEEDED','开发版本台账已达上限（最多 50000 条），请联系管理员归档后再建');
      state.versions.push(minor);dev.versionIds.splice(after+1,0,id);dev.currentVersionId=id;updateDev(state,dev,context);
      event(state,context,'development',dev.id,'在 '+parent.label+' 上记录小调整，生成 '+minor.label+'：'+change,{view:'development/detail',id:dev.id,versionId:id},'general',notificationOwners(state,'development',dev.id));
      result={devId:dev.id,versionId:id};break;
    }
    case 'development.archive': {
      const [dev,v]=versionOf(state,p.devId,p.versionId);
      assertDevOpen(dev);
      if(!v.qc||v.qc.result==='reject')throw new MistCommandError('PRECONDITION','准确版本QC通过或有保留通过后才能留档');
      if(!v.archivedAt){v.archivedAt=context.now;event(state,context,'development',dev.id,'留档 '+v.label);}
      updateDev(state,dev,context);result={devId:dev.id,versionId:v.id};break;
    }
    case 'fabric.create': {
      if(state.fabrics.length>=10000)throw new MistCommandError('LIMIT_EXCEEDED','面料寻样台账已达上限（最多 10000 条），请联系管理员归档后再建');
      const id=context.id(), code=nextYearCode('SR-F',state.fabrics.map(f=>f.code),context.now,3);
      state.fabrics.unshift({id,code,name:text(p.name,'面料'),request:text(p.request,'需求'),...(()=>{const o=resolveMember(context,p.ownerId,'寻样负责人');return{owner:o.name,ownerId:o.id};})(),due:date(p.due),state:'寻样中',tone:'warn',sub:'等待候选答复',answer:'',confirmed:false,fileIds:[]});
      event(state,context,'fabric',id,'创建面料寻样 '+code);result={id};break;
    }
    case 'fabric.answer': {
      const f=find(state.fabrics,p.id,'寻样任务');if(f.cancelled||f.confirmed)throw new MistCommandError('PRECONDITION','寻样已结案或已取消');
      if(p.candidates!==undefined&&(!Array.isArray(p.candidates)||p.candidates.length>30))throw new MistCommandError('VALIDATION','候选面料格式无效');
      if(p.candidates!==undefined&&context.can&&!context.can('suppliers:read'))throw new MistCommandError('FORBIDDEN','维护候选面料供应商需要供应商查看权限',403);
      // ord10：候选逐条登记供应商、品号、价格、MOQ、交期；供应商须在档案中且未停用/冻结，面料档案可选。
      const supplierDay = supplierBusinessDay(context.now);
      const candidates=((p.candidates||[]) as Array<Omit<MistFabricCandidate,'id'|'supplier'>>).map(c=>{
        if(!c||typeof c!=='object'||Array.isArray(c))throw new MistCommandError('VALIDATION','候选面料格式无效');
        const sup=find(state.market.suppliers,text(c.supplierId,'候选供应商'),'候选供应商');
        const supBlocked=productionSupplierUnavailableReason(sup,supplierDay)||supplierRelationArchivedReason(state,sup.id)||relationHoldReason(state,{supplierId:sup.id});
        if(supBlocked)throw new MistCommandError('PRECONDITION',`候选供应商「${sup.name}」不可用（${supBlocked}）`);
        if(c.productId){
          const prod=find(state.market.products,c.productId,'面料档案');
          if(prod.status==='archived')throw new MistCommandError('PRECONDITION',`面料档案「${prod.name||prod.sku}」已停用，不能选作候选面料`);
        }
        const price=text(c.price||'','价格',false,40);if(price&&!/^\d+(\.\d{1,4})?$/.test(price))throw new MistCommandError('VALIDATION','候选价格须为数字');
        const currency=text(c.currency||'CNY','币种',false,3).toUpperCase();if(!/^[A-Z]{3}$/.test(currency))throw new MistCommandError('VALIDATION','币种须为 3 位大写代码');
        return{id:context.id(),supplierId:sup.id,supplier:sup.name,...(c.productId?{productId:c.productId}:{}),article:text(c.article,'品号',true,80),price,currency,moq:text(c.moq||'','MOQ',false,40),leadDays:text(c.leadDays||'','交期',false,40),note:text(c.note||'','说明',false,500)};
      });
      const touchesCandidatePrice = p.candidates !== undefined && (
        candidates.some(c => c.price !== '')
        || (f.candidates || []).some(c => Boolean(c.price && c.price.trim()))
      );
      if (touchesCandidatePrice && context.can && !context.can('procurement:write') && !context.can('reports:admin')) {
        throw new MistCommandError('FORBIDDEN', '录入或修改候选面料采购价需要采购办理权限', 403);
      }
      const nextAnswer=text(p.answer,'答复',!candidates.length),nextFileIds=files(state,p.fileIds);
      f.answer=nextAnswer;f.fileIds=nextFileIds;if(p.candidates!==undefined)f.candidates=candidates;f.state='待发起人确认';f.tone='accent';f.sub=candidates.length?`${candidates.length} 个候选`:'已提交答复';
      event(state,context,'fabric',f.id,'提交寻样答复'+(candidates.length?`（${candidates.length} 个候选）`:''));result={id:f.id};break;
    }
    case 'fabric.confirm': {
      const f=find(state.fabrics,p.id,'寻样任务');if(f.cancelled||f.confirmed)throw new MistCommandError('PRECONDITION','寻样已结案或已取消');if(!f.answer&&!f.candidates?.length)throw new MistCommandError('PRECONDITION','尚无可确认答复');
      if(p.approved&&(f.candidates?.length||p.candidateId)&&!f.candidates?.some(c=>c.id===p.candidateId))throw new MistCommandError('VALIDATION','请选择确认采用的候选面料');
      const canSeeSuppliers = !context.can || context.can('suppliers:read');
      const selectedCandidate=p.approved&&p.candidateId?f.candidates?.find(c=>c.id===p.candidateId):undefined;
      if(selectedCandidate){
        const sup=state.market.suppliers.find(s=>s.id===selectedCandidate.supplierId);
        if(!sup)throw new MistCommandError('PRECONDITION',canSeeSuppliers?`所选候选供应商「${selectedCandidate.supplier}」已不存在`:'所选候选供应商已不存在');
        const supBlocked=productionSupplierUnavailableReason(sup,supplierBusinessDay(context.now))||supplierRelationArchivedReason(state,sup.id,!canSeeSuppliers)||relationHoldReason(state,{supplierId:sup.id},!canSeeSuppliers);
        if(supBlocked)throw new MistCommandError('PRECONDITION',canSeeSuppliers?`所选候选供应商「${sup.name}」不可用（${supBlocked}）`:`所选候选供应商不可用（${supBlocked}）`);
        if(selectedCandidate.productId){
          const prod=state.market.products.find(item=>item.id===selectedCandidate.productId);
          if(!prod||prod.status==='archived')throw new MistCommandError('PRECONDITION',`所选候选面料档案${prod?`「${prod.name||prod.sku}」已停用`:'已不存在'}，不能确认采用`);
        }
      }
      const sub=text(p.note,'确认意见',!p.approved);
      f.confirmed=!!p.approved;if(p.approved&&p.candidateId)f.chosenCandidateId=p.candidateId;f.state=p.approved?'已结案':'待补充';f.tone=p.approved?'ok':'warn';f.sub=sub;
      const chosen=f.candidates?.find(c=>c.id===f.chosenCandidateId);
      event(state,context,'fabric',f.id,p.approved?'确认寻样答复'+(chosen?(canSeeSuppliers?`：采用 ${chosen.supplier} ${chosen.article}`:`：采用 ${chosen.article}`):''):'退回补充寻样');result={id:f.id};break;
    }
    case 'fabric.update': {
      // ord9：未结案的寻样可改需求、日期与负责人。
      const f=find(state.fabrics,p.id,'寻样任务');if(f.cancelled||f.confirmed)throw new MistCommandError('PRECONDITION','寻样已结案或已取消，不能修改');
      const o=resolveMember(context,p.ownerId,'寻样负责人'),nextName=text(p.name,'面料'),nextRequest=text(p.request,'需求'),nextDue=date(p.due);
      f.name=nextName;f.request=nextRequest;f.owner=o.name;f.ownerId=o.id;f.due=nextDue;
      event(state,context,'fabric',f.id,'修改寻样需求');result={id:f.id};break;
    }
    case 'fabric.cancel': {
      const f=find(state.fabrics,p.id,'寻样任务');if(f.cancelled)throw new MistCommandError('PRECONDITION','寻样已取消');if(f.confirmed)throw new MistCommandError('PRECONDITION','寻样已结案，不能取消');
      const reason=text(p.reason,'取消原因',true,500);f.cancelled={reason,at:context.now,actor:context.actorName};f.state='已取消';f.tone='neutral';f.sub=reason;
      event(state,context,'fabric',f.id,'取消寻样：'+reason);result={id:f.id};break;
    }
    case 'order.create': {result=createMistOrderRecords(state,p,context);break;}
    case 'order.files.add': {
      const order=find(state.orders,p.orderId,'订单');assertOrderWritable(order);const ids=files(state,p.fileIds),added=ids.filter(id=>!order.fileIds?.includes(id));
      if(added.length){order.fileIds=[...new Set([...(order.fileIds||[]),...added])];order.updatedAt=context.now;event(state,context,'order',order.id,'补充订单资料',{view:'orders/detail',id:order.id},'general',notificationOwners(state,'order',order.id));state.events[0].fileIds=added;}
      result={orderId:order.id,applied:added.length};break;
    }
    case 'order.update': {
      const o=find(state.orders,p.orderId,'订单');assertOrderWritable(o);
      if((p as Record<string,unknown>).owner!==undefined)throw new MistCommandError('VALIDATION','负责人须按账号选择');
      if(o.governance?.status==='pending'||o.governance?.changeDraft?.status==='pending')throw new MistCommandError('PRECONDITION','审批中的订单内容已锁定');
      if((p.due!==undefined&&p.due!==o.due||p.season!==undefined&&p.season!==o.season||p.orderDate!==undefined&&(normalizeOptionalOrderDate(p.orderDate,'下单日期')||'')!==(o.orderDate||''))&&(!o.governance||o.governance.status==='approved'))throw new MistCommandError('PRECONDITION','正式商业条款变更须保存变更草稿并重新审批');
      const nextDue=p.due!==undefined?date(p.due):undefined;
      const hasOrderDate=p.orderDate!==undefined,nextOrderDate=hasOrderDate?normalizeOptionalOrderDate(p.orderDate,'下单日期'):undefined;
      const nextSeason=p.season!==undefined?text(p.season,'季节'):undefined;
      const nextOwner=p.ownerId!==undefined&&p.ownerId!==o.ownerId?resolveMember(context,p.ownerId,'订单负责人'):undefined;
      if(nextDue!==undefined)o.due=nextDue;
      if(hasOrderDate){if(nextOrderDate)o.orderDate=nextOrderDate;else delete o.orderDate;}
      if(nextSeason!==undefined)o.season=nextSeason;
      let ownerText='';
      if(nextOwner){ownerText=ownerChangeText('负责人',o.owner,nextOwner.name);o.owner=nextOwner.name;o.ownerId=nextOwner.id;}
      o.updatedAt=context.now;event(state,context,'order',o.id,ownerText?'更新订单 · '+ownerText:'更新订单',{view:'orders/detail',id:o.id},'general',notificationOwners(state,'order',o.id));result={orderId:o.id};break;
    }
    case 'order.checklist': {
      const o=assertMistOrderApproved(state,p.orderId), item=find(o.checklist,p.itemId,'准备事项');item.done=!!p.done;item.actor=context.actorName;item.at=context.now;o.updatedAt=context.now;result={orderId:o.id};break;
    }
    case 'order.handoff': {
      const o=assertMistOrderApproved(state,p.orderId);const readiness=o.checklist.filter(i=>['拟发范围确认','收货与贸易条款确认','收款条件核对'].includes(i.label));if(readiness.length!==3||!readiness.every(i=>i.done))throw new MistCommandError('PRECONDITION','请先核对拟发范围、收货贸易条款和收款条件');
      const handoffNote=p.note?text(p.note,'交接说明',false):'';
      if(!o.handoffAt){o.handoffAt=context.now;state.tasks.unshift({id:context.id(),title:'核对 '+o.code+' 出运交接',due:o.due,done:false,kind:'shipping',target:{view:'orders/detail',id:o.id},assigneeIds:[],permission:MIST_LOGISTICS_DUTY});event(state,context,'order',o.id,'交接后勤'+(handoffNote?'：'+handoffNote:''),{view:'orders/detail',id:o.id},'shipping',notificationOwners(state,'order',o.id));}
      result={orderId:o.id};break;
    }
    case 'production.move': {
      const job=find(state.productions,p.id,'生产单'),to=COLS.indexOf(p.col);if(job.closed)throw new MistCommandError('PRECONDITION',`生产单 ${job.code} 已随合同取消关闭`);
      if(to<0)throw new MistCommandError('VALIDATION','目标工序无效');
      assertProductionTransition(state,job,p.col,job.pct,context);
      if(p.col==='done'&&job.pct<100)throw new MistCommandError('PRECONDITION','完成进度达到100%并完成尾期QC后才能待出运');
      const moveNote=text(p.note||'','工序备注',false,1000);
      job.col=p.col;
      const isFabric=state.orders.find(o=>o.id===job.orderId)?.type==='fabric';
      const stageLabels=isFabric?({cut:'坯布',sew:'染整',finish:'后整理',qc:'尾检',done:'已完成'} as const):({cut:'裁剪',sew:'车缝',finish:'整烫包装',qc:'尾期 QC',done:'已完成'} as const);
      event(state,context,'production',job.id,'更新工序为 '+stageLabels[p.col as MistProduction['col']]+(moveNote?'：'+moveNote:''),{view:'production-board',id:job.id,productionId:job.id},'general',notificationOwners(state,'production',job.id));result={id:job.id,orderId:job.orderId};break;
    }
    case 'production.update': {
      const job=find(state.productions,p.id,'生产单'),pct=positive(p.pct,'进度',true);if(job.closed)throw new MistCommandError('PRECONDITION',`生产单 ${job.code} 已随合同取消关闭`);if(pct>100)throw new MistCommandError('VALIDATION','进度不得超过100%');
      const note=text(p.note||'','跟进记录',false,4000);
      assertProductionTransition(state,job,job.col,pct,context);
      const nextRisk=p.risk!==undefined?text(p.risk,'风险说明',false):job.risk;
      const nextDue=p.due!==undefined?date(p.due):job.due;
      const nextStartDate=p.startDate!==undefined&&p.startDate?date(p.startDate):job.startDate;
      if(nextStartDate&&nextStartDate>nextDue)throw new MistCommandError('VALIDATION','开始日期不得晚于交期');
      job.pct=pct;if(p.risk!==undefined)job.risk=nextRisk;
      if(p.due!==undefined)job.due=nextDue;if(p.startDate!==undefined&&p.startDate)job.startDate=nextStartDate;
      // ord40：生产交期晚于订单交期时，提醒订单负责人发起订单交期变更并告知客户。
      {const order=state.orders.find(o=>o.id===job.orderId),kind=`production-late:${job.id}`;if(order&&job.due>order.due){state.tasks=state.tasks.filter(t=>!(t.kind===kind&&!t.done));state.tasks.unshift({id:context.id(),title:`生产 ${job.code} 交期 ${job.due} 晚于订单 ${order.code} 交期 ${order.due}，请发起订单交期变更`,due:order.due,done:false,kind,target:{view:'orders/detail',id:order.id,orderLineId:job.lineId},assigneeIds:mistOrderOwnerIds(state,order.id)});}else state.tasks.filter(t=>t.kind===kind&&!t.done).forEach(t=>t.done=true);}
      event(state,context,'production',job.id,'更新生产进度 '+pct+'%',{view:'production-board',id:job.id},'general',notificationOwners(state,'production',job.id));if(note)event(state,context,'production',job.id,'生产跟进：'+note,{view:'production-board',id:job.id},'general',notificationOwners(state,'production',job.id));result={id:job.id,orderId:job.orderId};break;
    }
    case 'finance.receivable.due': {
      if(Object.keys(p).some(key=>!['invoiceId','acceptanceDate','acceptanceBasis','reason'].includes(key)))throw new MistCommandError('VALIDATION','账期核对字段无效');
      const i=find(state.invoices,text(p.invoiceId,'应收'),'应收');
      if(!isActiveMistInvoice(i)||i.receivableDueCondition?.kind!=='deliveryAcceptance')throw new MistCommandError('PRECONDITION','当前应收无待核对的客户验收账期');
      const document=state.fulfillment.documents.find(d=>d.id===i.sourceDocumentId&&d.invoiceId===i.id&&d.orderId===i.orderId&&d.type==='CI'&&d.status==='issued');
      const shipment=document&&state.fulfillment.shipments.find(s=>s.id===document.shipmentId);
      if(!shipment||!document?.receivableDueCondition||stableJson(document.receivableDueCondition)!==stableJson(i.receivableDueCondition))throw new MistCommandError('PRECONDITION','CI与应收账期来源不一致，请核对');
      if(!shipment.delivered)throw new MistCommandError('PRECONDITION','请先登记客户签收，再核对实际验收日与依据');
      const accepted=date(p.acceptanceDate,'客户验收日'),basis=text(p.acceptanceBasis,'验收依据',true,2000),reason=text(p.reason??'','更正原因',!!i.dueConfirmation,500);
      if(accepted<platformBusinessDate(shipment.delivered.at)||accepted>platformBusinessDate(context.now))throw new MistCommandError('VALIDATION','客户验收日须为签收后已发生的实际日期');
      const due=dueAfterAcceptance(accepted,i.receivableDueCondition.days);if(!due)throw new MistCommandError('VALIDATION','验收账期期限无效');
      if(i.dueConfirmation?.acceptanceDate===accepted&&i.dueConfirmation.basis===basis)throw new MistCommandError('VALIDATION','账期核对内容未变化');
      if(i.dueConfirmation&&(i.dueHistory?.length||0)>=200)throw new MistCommandError('LIMIT_EXCEEDED','单张应收账期核对历史已达上限（最多 200 条）');
      if(i.dueConfirmation)(i.dueHistory||=[]).push({...structuredClone(i.dueConfirmation),replacedAt:context.now,replacedBy:context.actorName,...(context.actorId?{replacedById:context.actorId}:{}),replacementReason:reason});
      i.due=due;i.dueConfirmation={acceptanceDate:accepted,basis,due,shipmentId:shipment.id,sourceDocumentId:document.id,deliveryAt:shipment.delivered.at,at:context.now,actor:context.actorName,...(context.actorId?{actorId:context.actorId}:{}),...(reason?{reason}:{})};
      event(state,context,'invoice',i.id,'核对客户验收账期，到期 '+due,{view:'invoices',id:i.id},'general',notificationOwners(state,'invoice',i.id));result={id:i.id};break;
    }
    case 'finance.receivable.confirm':
    case 'finance.receivable.reject': {
      const i=find(state.invoices,text(p.invoiceId,'应收'),'应收');
      if(!isPendingFinanceMistInvoice(i))throw new MistCommandError('PRECONDITION',i.financeStatus==='confirmed'?'该应收已由财务确认':'仅待财务确认的应收可以确认或驳回');
      if(command.type==='finance.receivable.confirm'){
        if(p.acceptanceDate!==undefined||p.acceptanceBasis!==undefined)throw new MistCommandError('VALIDATION','金额确认不修改账期，请使用账期核对');
        const note=text(p.note||'','确认备注',false,500);
        i.financeStatus='confirmed';i.financeConfirmedAt=context.now;i.financeConfirmedBy=context.actorName;if(context.actorId)i.financeConfirmedById=context.actorId;
        event(state,context,'invoice',i.id,'财务确认应收 '+i.code+'，计入应收余额'+(note?' · '+note:''),{view:'invoices',id:i.id},'general',notificationOwners(state,'invoice',i.id));result={id:i.id};break;
      }
      const reason=text(p.reason,'驳回原因',true,500),f=state.fulfillment;
      const claimIds=new Set((state.platform?.claims||[]).filter(c=>c.invoiceId===i.id&&c.state!=='Cancelled').map(c=>c.id));
      const hasCredit=(state.platform?.credits||[]).some(c=>claimIds.has(c.claimId)||c.sourceInvoiceId===i.id);
      const hasCreditApplication=(state.platform?.creditApplications||[]).some(a=>a.invoiceId===i.id&&isCreditApplicationActive(state,a));
      if(claimIds.size||hasCredit||hasCreditApplication)throw new MistCommandError('PRECONDITION','该应收已有未撤销客诉、贷项或贷项抵扣事实，不能驳回');
      if(i.sampleRequestId){
        Object.assign(i,{financeStatus:'rejected',financeRejectedAt:context.now,financeRejectedBy:context.actorName,financeRejectReason:reason,voidedAt:context.now,voidReason:'财务驳回：'+reason,voidedBy:context.actorName,open:0},context.actorId?{financeRejectedById:context.actorId,voidedById:context.actorId}:{});
        const request=(state.sampleRequests||[]).find(r=>r.id===i.sampleRequestId);
        if(request?.fee?.invoiceId===i.id){delete request.fee.invoiceId;delete request.fee.invoiceCode;}
        const hasOtherActiveInvoice=!!request&&state.invoices.some(other=>other.id!==i.id&&other.sampleRequestId===request.id&&!other.voidedAt);
        if(request&&request.state==='sent'&&request.fee&&request.fee.amount>0&&!request.fee.invoiceId&&!hasOtherActiveInvoice&&request.requesterId){
          const kind=`sample-request-fee:${request.id}`,title=`索样 ${request.code} 样品费 ${i.code} 已驳回，请重开 ${request.fee.amount} ${request.fee.currency}`,due=platformBusinessDate(context.now);
          const existing=state.tasks.find(t=>t.kind===kind&&!t.done)||state.tasks.find(t=>t.kind===kind);
          if(existing){existing.done=false;delete existing.doneAt;delete existing.doneBy;existing.title=title;existing.due=due;existing.target={view:'samples',section:'requests',id:request.id};existing.assigneeIds=[request.requesterId];}
          else state.tasks.unshift({id:context.id(),title,due,done:false,kind,target:{view:'samples',section:'requests',id:request.id},assigneeIds:[request.requesterId]});
        }
        event(state,context,'invoice',i.id,'财务驳回样品费 '+i.code+'：'+reason,{view:'samples',section:'requests',id:i.sampleRequestId},'general',notificationOwners(state,'invoice',i.id));result={id:i.id};break;
      }
      if(i.devId&&i.developmentChargeIds?.length){
        Object.assign(i,{financeStatus:'rejected',financeRejectedAt:context.now,financeRejectedBy:context.actorName,financeRejectReason:reason,voidedAt:context.now,voidReason:'财务驳回：'+reason,voidedBy:context.actorName,open:0},context.actorId?{financeRejectedById:context.actorId,voidedById:context.actorId}:{});
        event(state,context,'invoice',i.id,'财务驳回开发应收 '+i.code+'：'+reason,{view:'development/detail',id:i.devId},'general',notificationOwners(state,'invoice',i.id));result={id:i.id,devId:i.devId};break;
      }
      if(i.invoiceKind==='domestic_vat'){
        assertOrderFundingAfterInvoiceRemoval(state,i.id);
        Object.assign(i,{financeStatus:'rejected',financeRejectedAt:context.now,financeRejectedBy:context.actorName,financeRejectReason:reason,voidedAt:context.now,voidReason:'财务驳回：'+reason,voidedBy:context.actorName,open:0},context.actorId?{financeRejectedById:context.actorId,voidedById:context.actorId}:{});
        event(state,context,'invoice',i.id,'财务驳回国内发票 '+i.code+'：'+reason,{view:'invoices',id:i.id},'general',notificationOwners(state,'invoice',i.id));result={id:i.id};break;
      }

      const docs=(f?.documents||[]).filter(d=>d.type==='CI'&&d.invoiceId===i.id&&d.status==='issued');
      if(docs.length!==1)throw new MistCommandError('PRECONDITION','未找到唯一的来源 CI，不能驳回');
      const d=docs[0],s=f.shipments.find(x=>x.id===d.shipmentId);
      if(!s||s.state==='departed'||s.state==='cancelled')throw new MistCommandError('PRECONDITION','来源出运已离港或已取消，CI 不能退回修正，请走财务更正');
      if((f?.customs||[]).some(c=>c.shipmentId===d.shipmentId&&c.status!=='draft'))throw new MistCommandError('PRECONDITION','该出运已有非草稿报关记录，CI 不能退回修正，请先核对报关记录或走财务更正');
      if((f?.documents||[]).some(o=>o.shipmentId===d.shipmentId&&o.orderId===d.orderId&&o.type==='DFT'&&o.status==='issued'))throw new MistCommandError('PRECONDITION','该订单已有已签发汇票，请先作废对应汇票后再驳回应收');
      assertOrderFundingAfterInvoiceRemoval(state,i.id);
      Object.assign(i,{financeStatus:'rejected',financeRejectedAt:context.now,financeRejectedBy:context.actorName,financeRejectReason:reason,voidedAt:context.now,voidReason:'财务驳回：'+reason,voidedBy:context.actorName,voidSourceDocumentId:d.id,open:0},context.actorId?{financeRejectedById:context.actorId,voidedById:context.actorId}:{});
      d.status='draft';delete d.invoiceId;delete d.issuedAt;d.financeRejection={reason,at:context.now,actor:context.actorName,invoiceId:i.id};
      unsealDraft(state,d.id);
      if(s.state==='ready')s.state='preparing';delete s.documentsSentAt;
      event(state,context,'invoice',i.id,'财务驳回应收 '+i.code+'：'+reason+'；CI 退回草稿待修正',{view:'invoices',id:i.id},'general',notificationOwners(state,'invoice',i.id));result={id:i.id,documentId:d.id};break;
    }
    case 'finance.importReceipts': {
      if(!Array.isArray(p.receipts)||!p.receipts.length||p.receipts.length>2000)throw new MistCommandError('VALIDATION','流水数量无效');
      let imported=0,skipped=0;
      const into=p.accountId===undefined||p.accountId===''?undefined:find(state.bankAccounts||[],text(p.accountId,'入账账户'),'入账账户');
      // 区分“已落库历史无参考号流水”与“同一批内两笔无参考号相同流水”：批内两笔仍保留放行，但命中既有已落库同五元组须显式二次确认防重复入账虚增现金。
      const existingReceipts=state.receipts.slice();
      const confirmedEmptyRefDup=p.confirmDuplicateEmptyRef===true;
      const pendingToAdd: Array<{ date: string; payer: string; amount: number; currency: string; ref: string }> = [];
      for(const row of p.receipts){if(!row||typeof row!=='object'||Array.isArray(row))throw new MistCommandError('VALIDATION','到账流水明细格式无效');const amount=positive(row.amount,'到账金额');mistMoneyMinor(amount);const value={date:date(row.date),payer:text(row.payer,'付款方'),amount,currency:text(row.currency,'币种',true,3).toUpperCase(),ref:text(row.ref,'附言',false)};if(!/^[A-Z]{3}$/.test(value.currency))throw new MistCommandError('VALIDATION','币种无效');
        if(value.date>platformBusinessDate(context.now))throw new MistCommandError('VALIDATION',`到账日期 ${value.date} 晚于今天，请核对银行流水`);
        if(into)assertAccountUsable(into,value.currency,value.date);
        const matchesExisting=(r:MistReceipt)=>r.date===value.date&&r.payer===value.payer&&r.amount===value.amount&&r.currency===value.currency&&(!into||!r.accountId||r.accountId===into.id);
        if(value.ref&&(existingReceipts.some(r=>matchesExisting(r)&&r.ref===value.ref)||pendingToAdd.some(r=>r.date===value.date&&r.payer===value.payer&&r.amount===value.amount&&r.currency===value.currency&&r.ref===value.ref))){skipped++;continue;}
        if(!value.ref&&!confirmedEmptyRefDup&&existingReceipts.some(r=>matchesExisting(r)&&!r.ref)){
          throw new MistCommandError('DUPLICATE_CONFIRM_REQUIRED',`发现与已入账无参考号流水相同的记录（${value.date} · ${value.payer} · ${value.amount} ${value.currency}），请核实后勾选确认再入账`,409);
        }
        pendingToAdd.push(value);
      }
      if(state.receipts.length+pendingToAdd.length>30000)throw new MistCommandError('LIMIT_EXCEEDED','收款流水台账已达上限（最多 30000 条），请联系管理员归档后再导入');
      for(const value of pendingToAdd){
        const id=context.id();state.receipts.push({id,code:nextDayCode('BR',state.receipts.map(r=>r.code),context.now,2),...value,remaining:value.amount,state:'unmatched',...(into?{accountId:into.id}:{})});imported++;
      }
      event(state,context,'finance','receipts','导入 '+imported+' 笔到账流水'+(into?'（入账 '+into.code+'）':'')+'，跳过 '+skipped+' 笔已存在流水');result={imported,skipped};break;
    }
    case 'finance.reconcile':
    case 'finance.acceptSuggestions': {
      const many=command.type==='finance.reconcile'&&Array.isArray(p.lines);
      if(many&&(!p.lines.length||p.lines.length>50))throw new MistCommandError('VALIDATION','一次最多核销 50 张发票');
      if(many&&p.lines.some((l:unknown)=>!l||typeof l!=='object'||Array.isArray(l)))throw new MistCommandError('VALIDATION','核销明细格式无效');
      if(many&&new Set(p.lines.map((l:{invoiceId:string})=>l.invoiceId)).size!==p.lines.length)throw new MistCommandError('VALIDATION','同一张发票只能列一次');
      type ReconcilePair={receiptId:string;invoiceId:string|undefined;amount:number|undefined;rate:string|undefined;payerBasis:string|undefined};
      const pairs:ReconcilePair[]=command.type==='finance.reconcile'?(many?p.lines.map((l:{invoiceId:string;amount:number;rate?:string})=>({receiptId:p.receiptId,invoiceId:l.invoiceId,amount:l.amount,rate:l.rate??p.rate,payerBasis:p.payerBasis})):[{receiptId:p.receiptId,invoiceId:p.invoiceId,amount:p.amount,rate:p.rate,payerBasis:p.payerBasis}]):strings(p.receiptIds,'到账流水').map(id=>({receiptId:id,invoiceId:state.receipts.find(r=>r.id===id)?.suggest,amount:undefined,rate:undefined,payerBasis:undefined}));
      const resolveInvoice=(ref:unknown)=>{
        if(typeof ref!=='string'||!ref.trim())return undefined;
        return state.invoices.find(v=>v.id===ref)
          ||state.invoices.find(v=>v.code===ref&&!v.voidedAt)
          ||state.invoices.find(v=>v.code===ref);
      };
      const resolvedPairs=pairs.map(pair=>({...pair,invoice:resolveInvoice(pair.invoiceId)}));
      if(many){
        const batchReceipt=find(state.receipts,p.receiptId,'到账流水');
        if(rebateReceiptUsedMinor(state,batchReceipt.id)>0&&!context.can?.('sensitive:tax_base'))throw new MistCommandError('PRECONDITION','该到账不能用于应收核销');
        const seenInvoiceIds=new Set<string>();
        for(const pair of resolvedPairs){
          if(!pair.invoice)throw new MistCommandError('VALIDATION','请选择发票');
          if(seenInvoiceIds.has(pair.invoice.id))throw new MistCommandError('VALIDATION','同一张发票只能列一次');
          seenInvoiceIds.add(pair.invoice.id);
        }
      }
      let applied=0;
      const prevAllocations=structuredClone(state.allocations);
      const prevInvoices=structuredClone(state.invoices);
      const prevReceipts=structuredClone(state.receipts);
      const prevOrders=structuredClone(state.orders);
      const prevEvents=structuredClone(state.events);
      const prevNotifications=state.notifications!==undefined?structuredClone(state.notifications):undefined;
      try {
        for(const pair of resolvedPairs){
          const r=find(state.receipts,pair.receiptId,'到账流水'),i=pair.invoice;
          if(rebateReceiptUsedMinor(state,r.id)>0){
            if(command.type==='finance.acceptSuggestions')continue;
            if(!context.can?.('sensitive:tax_base'))throw new MistCommandError('PRECONDITION','该到账不能用于应收核销');
          }
          if(command.type==='finance.acceptSuggestions'&&(!i||!isRecognizedMistInvoice(i)||(r.confidence||0)<80||r.remaining<=0||i.open<=0||i.currency!==r.currency))continue;
          if(!i)throw new MistCommandError('VALIDATION','请选择发票');
          if(!isActiveMistInvoice(i))throw new MistCommandError('PRECONDITION','已作废发票不能核销');
          if(isPendingFinanceMistInvoice(i))throw new MistCommandError('PRECONDITION','应收待财务确认，确认前不能登记收款核销');
          const lcCustomerProblem=lcReceiptReconciliationProblem(state,r.id,i);
          if(lcCustomerProblem){
            if(command.type==='finance.acceptSuggestions')continue;
            throw new MistCommandError('PRECONDITION',lcCustomerProblem);
          }
          // Cross-currency: the agreed conversion turns receipt money into invoice money; the receipt is reduced by its own currency.
          const cross=i.currency!==r.currency;
          let rate:string|undefined,rateBasis='';
          if(cross){
            const given=typeof pair.rate==='string'?pair.rate.trim():'';rate=given;
            if(!/^\d{1,6}(\.\d{1,6})?$/.test(given)||!(Number(given)>0))throw new MistCommandError('VALIDATION',`到账为 ${r.currency}、发票为 ${i.currency}，请填写核销汇率（1 ${r.currency} = ? ${i.currency}，最多六位小数）`);
            rateBasis=text(p.rateBasis,'核销汇率依据（银行水单或客户确认）',true,500);
          }
          const samePayer=mistPayerMatchesInvoice(state,i,r.payer);
          if(command.type==='finance.acceptSuggestions'&&!samePayer)continue;
          if(!samePayer&&(typeof pair.payerBasis!=='string'||!pair.payerBasis.trim()))throw new MistCommandError('VALIDATION',`到账付款方「${r.payer}」与发票客户「${i.customer||'客户'}」不一致，请填写付款方关系依据（如代付说明、母子公司关系）`);
          const payerBasis=samePayer?(pair.payerBasis?text(pair.payerBasis,'付款方关系依据',true,2000):''):text(pair.payerBasis,'付款方关系依据',true,2000);
          // Receipt side in receipt currency: invoice amount ÷ rate, rounded to cents (exact BigInt scaling).
          const rateScaled = cross ? parseFxRateScaled(rate!) : FX_RATE_SCALE;
          const toReceipt = (invoiceMinor: number): number => {
            if (!cross) return invoiceMinor;
            const out = (BigInt(invoiceMinor) * FX_RATE_SCALE * BigInt(2) + rateScaled) / (rateScaled * BigInt(2));
            if (out > BigInt(Number.MAX_SAFE_INTEGER)) throw new MistCommandError('VALIDATION', '金额超出支持范围');
            return Number(out);
          };
          const toInvoiceBig = (receiptMinor: number): bigint => cross ? (BigInt(receiptMinor) * rateScaled) / FX_RATE_SCALE : BigInt(receiptMinor);
          const openMinor = mistMoneyMinor(i.open), remainMinor = mistMoneyMinor(r.remaining);
          const autoMinor = (() => { const maxInv = toInvoiceBig(remainMinor), openBig = BigInt(openMinor); return Number(maxInv < openBig ? maxInv : openBig); })();
          const amount=pair.amount===undefined?major(autoMinor):positive(pair.amount,'核销金额');
          const cents=mistMoneyMinor(amount),receiptCents=toReceipt(cents);
          if(cents<=0||cents>openMinor||receiptCents<=0||receiptCents>remainMinor)throw new MistCommandError('VALIDATION',`${i.code} 核销金额超出可分配余额`);
          const lcQuotaProblem=lcReceiptReconciliationProblem(state,r.id,i,receiptCents);
          if(lcQuotaProblem){
            if(command.type==='finance.acceptSuggestions')continue;
            throw new MistCommandError('PRECONDITION',lcQuotaProblem);
          }
          const isFinalClear=cents===openMinor||receiptCents===remainMinor;
          if(!isFinalClear&&state.allocations.length>=50000)throw new MistCommandError('LIMIT_EXCEEDED','应收核销台账已达上限（最多 50000 条），请联系管理员归档后再建');
          state.allocations.push({id:context.id(),receiptId:r.id,invoiceId:i.id,amount,currency:i.currency,createdAt:context.now,actor:context.actorName,...(payerBasis?{payerBasis}:{}),...(cross?{receiptAmount:major(receiptCents),receiptCurrency:r.currency,rate,rateBasis}:{})});applied++;recalculate(state);
          event(state,context,'invoice',i.id,'核销 '+r.code+' → '+i.code+(cross?`（${major(receiptCents)} ${r.currency} @${rate} = ${amount} ${i.currency}）`:''),{view:'payment-vouchers',id:i.id},'general',notificationOwners(state,'invoice',i.id));
        }
        assertOrderFundingIntegrity(state);
      } catch (err) {
        state.allocations=prevAllocations;
        state.invoices=prevInvoices;
        state.receipts=prevReceipts;
        state.orders=prevOrders;
        state.events=prevEvents;
        if(prevNotifications!==undefined)state.notifications=prevNotifications;else delete (state as Partial<MistState>).notifications;
        throw err;
      }
      result={applied};break;
    }
    case 'finance.payment.save': {
      const amount=positive(p.amount,'付款金额');mistMoneyMinor(amount);const id=context.id();
      const currency=text(p.currency,'币种',true,3).toUpperCase();if(!/^[A-Z]{3}$/.test(currency))throw new MistCommandError('VALIDATION','币种无效');
      const payDay=date(p.date);
      if(payDay>platformBusinessDate(context.now))throw new MistCommandError('VALIDATION','付款日期不能在未来');
      const from=p.accountId===undefined||p.accountId===''?undefined:find(state.bankAccounts||[],text(p.accountId,'付款账户'),'付款账户');
      if(from){assertAccountUsable(from,currency,payDay);assertFxSoldAccountNonNegative(state,from,BigInt(mistMoneyMinor(amount)),payDay);}
      const payee=text(p.payee,'收款方');
      // 直接登记只有收款方文字，没有组织 ID：按组织名称、别名或供应商名称精确匹配，留登记时冻结事实，不拦银行实付。
      const payeeKey=payee.trim().toLowerCase();
      const held=(state.market?.relations||[]).filter(r=>r.hold&&r.supplierId&&[r.name,...r.aliases,state.market.suppliers.find(s=>s.id===r.supplierId)?.name].some(name=>name?.trim().toLowerCase()===payeeKey)).map(r=>relationHoldReason(state,{supplierId:r.supplierId})).filter(Boolean);
      if(state.payments.length>=30000)throw new MistCommandError('LIMIT_EXCEEDED','付款凭证台账已达上限（最多 30000 条），请联系管理员归档后再建');
      state.payments.push({id,code:nextDayCode('PAY',state.payments.map(x=>x.code),context.now,2),date:payDay,payee,amount,currency,ref:text(p.ref,'备注',false),origin:'finance',...(from?{accountId:from.id}:{})});
      event(state,context,'payment',id,'登记付款凭证'+(from?'（付出 '+from.code+'）':'')+(held.length?'；登记时：'+held.join('；'):''));result={id};break;
    }
    case 'finance.receivable.bankCharge': {
      const i=find(state.invoices,text(p.invoiceId,'应收'),'应收'),r=find(state.receipts,text(p.receiptId,'到账流水'),'到账流水');
      if(!isRecognizedMistInvoice(i))throw new MistCommandError('PRECONDITION','仅财务已确认的有效应收可登记银行扣费');
      if(r.currency!==i.currency)throw new MistCommandError('VALIDATION','到账和发票币种不同');
      if(!state.allocations.some(a=>a.receiptId===r.id&&a.invoiceId===i.id))throw new MistCommandError('PRECONDITION','请先把这笔到账核销到该发票，再登记其被扣的银行费用');
      const amount=positive(p.amount,'扣费金额'),minor=mistMoneyMinor(amount),reason=text(p.reason,'扣费依据',true,500);
      if(minor>mistMoneyMinor(i.open))throw new MistCommandError('VALIDATION',`扣费 ${amount} 超出发票未收 ${i.open} ${i.currency}`);
      if(mistInvoiceBankChargeMinor(i)+minor>mistMoneyMinor(MIST_BANK_CHARGE_LIMIT))throw new MistCommandError('PRECONDITION',`单张发票累计银行扣费不超过 ${MIST_BANK_CHARGE_LIMIT} ${i.currency}；更大的短收请走贷项通知或索赔`);
      if(minor<mistMoneyMinor(i.open)&&(i.bankCharges?.length||0)>=200)throw new MistCommandError('LIMIT_EXCEEDED','单张发票银行扣费记录已达上限（最多 200 条），请一次性结清剩余余额或联系管理员处理');
      const id=context.id();i.bankCharges=[...(i.bankCharges||[]),{id,receiptId:r.id,amount,currency:i.currency,reason,at:context.now,actor:context.actorName,...(context.actorId?{actorId:context.actorId}:{})}];
      recalculate(state);
      event(state,context,'invoice',i.id,`登记银行扣费 ${amount} ${i.currency}（${r.code||r.ref}）：${reason}`,{view:'invoices',id:i.id},'general',notificationOwners(state,'invoice',i.id));
      result={id,invoiceId:i.id};break;
    }
    case 'finance.receivable.bankCharge.reverse': {
      const i=find(state.invoices,text(p.invoiceId,'应收'),'应收');
      if(!isRecognizedMistInvoice(i))throw new MistCommandError('PRECONDITION','已作废或未确认应收的发票不能冲回银行扣费');
      const charge=(i.bankCharges||[]).find(c=>c.id===text(p.chargeId,'银行扣费'));
      if(!charge)throw new MistCommandError('NOT_FOUND','银行扣费记录不存在',404);
      if(charge.reversed)throw new MistCommandError('PRECONDITION','该银行扣费已冲回');
      const reason=text(p.reason,'冲回原因',true,500);charge.reversed={at:context.now,actor:context.actorName,reason};recalculate(state);
      event(state,context,'invoice',i.id,`冲回银行扣费 ${charge.amount} ${charge.currency}：${reason}；原记录保留`,{view:'invoices',id:i.id},'general',notificationOwners(state,'invoice',i.id));
      result={id:charge.id,invoiceId:i.id};break;
    }
    case 'finance.advance.apply': {
      const balance=advanceBalances(state).find(b=>b.assignmentId===text(p.assignmentId,'预收记录'));
      if(!balance)throw new MistCommandError('NOT_FOUND','没有可冲抵的预收余额',404);
      if(!balance.orderId)throw new MistCommandError('PRECONDITION','预收只归属到客户，请先归属到准确订单');
      const receipt=find(state.receipts,balance.receiptId,'到账流水');
      if(rebateReceiptUsedMinor(state,receipt.id)>0&&!context.can?.('sensitive:tax_base'))throw new MistCommandError('PRECONDITION','该到账不能用于应收核销');
      let left=Math.min(mistMoneyMinor(balance.remaining),mistMoneyMinor(receipt.remaining)),applied=0;
      if(left<=0)throw new MistCommandError('PRECONDITION','该预收到账已无可用余额，请先核对到账核销记录');
      const invoices=state.invoices.filter(i=>i.orderId===balance.orderId&&isRecognizedMistInvoice(i)&&i.open>0&&i.currency===receipt.currency).sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999')||a.code.localeCompare(b.code));
      if(!invoices.length)throw new MistCommandError('PRECONDITION','该订单没有已确认的同币种未收发票');
      const prevAllocations=structuredClone(state.allocations);
      const prevInvoices=structuredClone(state.invoices);
      const prevReceipts=structuredClone(state.receipts);
      const prevOrders=structuredClone(state.orders);
      const prevEvents=structuredClone(state.events);
      const prevNotifications=state.notifications!==undefined?structuredClone(state.notifications):undefined;
      try {
        for(const i of invoices){
          if(left<=0)break;
          const openMinor=mistMoneyMinor(i.open);
          const take=Math.min(left,openMinor);
          const lcProblem=lcReceiptReconciliationProblem(state,receipt.id,i,take);
          if(lcProblem)throw new MistCommandError('PRECONDITION',lcProblem);
          const isFinalClear=take===openMinor||take===left;
          if(!isFinalClear&&state.allocations.length>=50000)throw new MistCommandError('LIMIT_EXCEEDED','应收核销台账已达上限（最多 50000 条），请联系管理员归档后再建');
          state.allocations.push({id:context.id(),receiptId:receipt.id,invoiceId:i.id,amount:major(take),currency:i.currency,createdAt:context.now,actor:context.actorName});
          left-=take;applied++;recalculate(state);
          event(state,context,'invoice',i.id,`预收冲抵 ${receipt.code} → ${i.code}（${major(take)} ${i.currency}）`,{view:'payment-vouchers',id:i.id},'general',notificationOwners(state,'invoice',i.id));
        }
        assertOrderFundingIntegrity(state);
      } catch (err) {
        state.allocations=prevAllocations;
        state.invoices=prevInvoices;
        state.receipts=prevReceipts;
        state.orders=prevOrders;
        state.events=prevEvents;
        if(prevNotifications!==undefined)state.notifications=prevNotifications;else delete (state as Partial<MistState>).notifications;
        throw err;
      }
      result={applied};break;
    }
    case 'finance.receivable.writeoff': {
      // 尾差 (small rounding / unexplained difference) and 坏账 (uncollectible) close an invoice's open balance without cash.
      // 红冲更正 (fin16) reverses over-billed revenue on an invoice that already has receipts, so it can no longer be voided and reissued.
      const i=find(state.invoices,text(p.invoiceId,'应收'),'应收');
      if(!isRecognizedMistInvoice(i))throw new MistCommandError('PRECONDITION','仅财务已确认的有效应收可核销');
      if(p.kind!=='difference'&&p.kind!=='badDebt'&&p.kind!=='correction')throw new MistCommandError('VALIDATION','请选择尾差、坏账或红冲更正');
      const amount=positive(p.amount,'核销金额'),minor=mistMoneyMinor(amount),reason=text(p.reason,p.kind==='badDebt'?'坏账依据（催收记录、破产或诉讼文件）':p.kind==='correction'?'更正原因（开错项目、单价或数量）':'尾差说明',true,1000);
      if(minor>mistMoneyMinor(i.open))throw new MistCommandError('VALIDATION',`核销 ${amount} 超出发票未收 ${i.open} ${i.currency}`);
      if(p.kind==='difference'&&mistInvoiceWriteoffMinor({writeoffs:(i.writeoffs||[]).filter(w=>w.kind==='difference')})+minor>mistMoneyMinor(MIST_WRITEOFF_DIFFERENCE_LIMIT))throw new MistCommandError('PRECONDITION',`单张发票尾差累计不超过 ${MIST_WRITEOFF_DIFFERENCE_LIMIT} ${i.currency}；更大的短收请按坏账或索赔处理`);
      const hasReceiptAllocation = state.allocations.some(a => a.invoiceId === i.id && a.amount > 0 && a.currency === i.currency);
      if (p.kind === 'correction' && !hasReceiptAllocation) throw new MistCommandError('PRECONDITION', '红冲更正须有本票到账核销记录');
      if (p.kind === 'correction') {
        const activeCorrection = (i.writeoffs || []).filter(w => !w.reversed && w.kind === 'correction').reduce((sum, w) => sum + mistMoneyMinor(w.amount), 0);
        const sourceCredits = (state.platform?.credits || [])
          .filter(n => (n.sourceInvoiceId || state.platform?.claims?.find(a => a.id === n.claimId)?.invoiceId) === i.id)
          .reduce((sum, n) => sum + mistMoneyMinor(platformCreditEffectiveAmount(n)), 0);
        if (activeCorrection + sourceCredits + minor > mistMoneyMinor(i.amount)) {
          throw new MistCommandError('PRECONDITION', '红冲更正与来源发票累计售后贷项合计超出发票金额');
        }
      }
      if(p.kind==='badDebt'&&!hasReceiptAllocation&&!state.crm?.followUps.some(f=>!f.voided&&f.link?.kind==='invoice'&&f.link.id===i.id&&f.collection))throw new MistCommandError('PRECONDITION','坏账核销前须有催收记录或已收部分款项');
      if(minor<mistMoneyMinor(i.open)&&(i.writeoffs?.length||0)>=200)throw new MistCommandError('LIMIT_EXCEEDED','单张发票核销调整记录已达上限（最多 200 条），请一次性核销剩余余额或联系管理员处理');
      const id=context.id();i.writeoffs=[...(i.writeoffs||[]),{id,kind:p.kind,amount,currency:i.currency,reason,at:context.now,actor:context.actorName,...(context.actorId?{actorId:context.actorId}:{})}];
      recalculate(state);
      event(state,context,'invoice',i.id,`${WRITEOFF_LABEL[p.kind as MistInvoiceWriteoff["kind"]]} ${amount} ${i.currency}：${reason}`,{view:'invoices',id:i.id},'general',notificationOwners(state,'invoice',i.id));
      result={id,invoiceId:i.id};break;
    }
    case 'finance.receivable.writeoff.reverse': {
      const i=find(state.invoices,text(p.invoiceId,'应收'),'应收'),w=(i.writeoffs||[]).find(x=>x.id===text(p.writeoffId,'核销记录'));
      if(!isRecognizedMistInvoice(i))throw new MistCommandError('PRECONDITION','已作废或未确认应收的发票不能冲回核销');
      if(!w)throw new MistCommandError('NOT_FOUND','核销记录不存在',404);
      if(w.reversed)throw new MistCommandError('PRECONDITION','该核销已冲回');
      const reason=text(p.reason,'冲回原因',true,500);w.reversed={at:context.now,actor:context.actorName,reason};recalculate(state);
      event(state,context,'invoice',i.id,`冲回${WRITEOFF_LABEL[w.kind]} ${w.amount} ${w.currency}：${reason}；原记录保留`,{view:'invoices',id:i.id},'general',notificationOwners(state,'invoice',i.id));
      result={id:w.id,invoiceId:i.id};break;
    }
    case 'finance.allocation.reverse': {
      const a=find(state.allocations,text(p.allocationId,'核销记录'),'核销记录'),reason=text(p.reason,'冲回原因',true,500);
      const r=state.receipts.find(x=>x.id===a.receiptId),i=state.invoices.find(x=>x.id===a.invoiceId);
      const remainingAllocations=state.allocations.filter(x=>x.id!==a.id);
      if(i){
        const hasActiveReceiptCharge=(i.bankCharges||[]).some(c=>!c.reversed&&c.receiptId===a.receiptId);
        if(hasActiveReceiptCharge&&!remainingAllocations.some(x=>x.receiptId===a.receiptId&&x.invoiceId===i.id)){
          const receiptLabel=r?.code?`到账 ${r.code}`:'该笔到账';
          throw new MistCommandError('PRECONDITION',`该发票仍存在关联${receiptLabel}的未冲回银行扣费，请先冲回关联银行扣费后再冲回此核销`);
        }
        const hasActiveCorrection=(i.writeoffs||[]).some(w=>!w.reversed&&w.kind==='correction');
        if(hasActiveCorrection&&!remainingAllocations.some(x=>x.invoiceId===i.id&&x.amount>0&&x.currency===i.currency)){
          throw new MistCommandError('PRECONDITION','该发票仍存在未冲回的红冲更正核销，请先冲回红冲更正后再冲回最后一笔收款核销');
        }
        const hasActiveBadDebt=(i.writeoffs||[]).some(w=>!w.reversed&&w.kind==='badDebt');
        const hasActiveCollection=(state.crm?.followUps||[]).some(f=>!f.voided&&f.collection&&f.link?.kind==='invoice'&&f.link.id===i.id);
        if(hasActiveBadDebt&&!hasActiveCollection&&!remainingAllocations.some(x=>x.invoiceId===i.id&&x.amount>0&&x.currency===i.currency)){
          throw new MistCommandError('PRECONDITION','该发票仍存在无催收记录支撑的未冲回坏账核销，请先补录催收记录或冲回坏账核销后再冲回最后一笔收款核销');
        }
      }
      const id=context.id();state.financeReversals=[...(state.financeReversals||[]),{id,kind:'allocation',targetId:a.id,amount:a.amount,currency:a.currency,reason,at:context.now,actor:context.actorName,...(context.actorId?{actorId:context.actorId}:{}),allocation:{...a},receiptId:a.receiptId,invoiceId:a.invoiceId}];
      state.allocations=remainingAllocations;recalculate(state);
      if(r&&r.remaining>0&&r.state==='matched')r.state=r.suggest&&(r.confidence||0)>0?'suggested':'unmatched';
      assertOrderFundingIntegrity(state);
      event(state,context,'invoice',a.invoiceId,'冲回核销 '+(r?.code||a.receiptId)+' → '+(i?.code||a.invoiceId)+'（'+a.amount+' '+a.currency+'）：'+reason+'；原核销记录保留',{view:'payment-vouchers',id:a.invoiceId},'general',notificationOwners(state,'invoice',a.invoiceId));
      result={id,receiptId:a.receiptId,invoiceId:a.invoiceId};break;
    }
    case 'finance.payment.reverse': {
      const v=find(state.payments,text(p.paymentId,'付款凭证'),'付款凭证'),reason=text(p.reason,'冲回原因',true,500);
      const blocked=mistPaymentReverseBlock(state,v);if(blocked)throw new MistCommandError('PRECONDITION',blocked);
      const paidFrom=(state.bankAccounts||[]).find(x=>x.id===v.accountId);if(paidFrom?.closed)throw new MistCommandError('PRECONDITION','付款账户 '+paidFrom.code+' 已销户，不能再记入反向凭证；如确需冲回请先恢复该账户');
      const id=context.id(),voucherId=context.id();
      state.payments.push({id:voucherId,code:nextDayCode('PAY',state.payments.map(x=>x.code),context.now,2),date:platformBusinessDate(context.now),payee:v.payee,amount:-v.amount,currency:v.currency,ref:'冲回 '+v.code+' · '+reason,origin:'finance',reversalOf:v.id,...(v.accountId?{accountId:v.accountId}:{})});
      state.financeReversals=[...(state.financeReversals||[]),{id,kind:'payment',targetId:v.id,amount:v.amount,currency:v.currency,reason,at:context.now,actor:context.actorName,...(context.actorId?{actorId:context.actorId}:{}),voucherId}];
      event(state,context,'payment',v.id,'冲回付款凭证 '+v.code+'：'+reason+'；原凭证保留，另记反向凭证');
      result={id,voucherId};break;
    }
    case 'finance.account.save': {
      const accounts=state.bankAccounts??[],old=p.id?find(accounts,text(p.id,'银行账户'),'银行账户'):undefined;
      const name=text(p.name,'账户名称',true,80),bankName=text(p.bankName,'开户行',true,120),accountNo=text(p.accountNo,'银行账号',true,40).replace(/\s+/g,'');
      if(!/^[0-9A-Za-z-]{4,40}$/.test(accountNo))throw new MistCommandError('VALIDATION','银行账号格式无效');
      const currency=text(p.currency,'币种',true,3).toUpperCase();if(!/^[A-Z]{3}$/.test(currency))throw new MistCommandError('VALIDATION','币种无效');
      const openingDate=date(p.openingDate,'期初日期');if(openingDate>platformBusinessDate(context.now))throw new MistCommandError('VALIDATION','期初日期不能晚于今天');
      if(typeof p.openingBalance!=='number'||!Number.isFinite(p.openingBalance))throw new MistCommandError('VALIDATION','期初余额无效');
      const openingBalance=(p.openingBalance<0?-1:1)*major(mistMoneyMinor(Math.abs(p.openingBalance)));
      if(accounts.some(a=>a.id!==old?.id&&a.accountNo===accountNo&&a.currency===currency))throw new MistCommandError('CONFLICT','该账号同币种账户已登记');
      if(old){
        if(old.closed)throw new MistCommandError('PRECONDITION','账户 '+old.code+' 已销户，资料已锁定；如需修改请先恢复该账户');
        const used=state.receipts.some(r=>r.accountId===old.id)||state.payments.some(x=>x.accountId===old.id)||(state.fxRecords||[]).some(r=>!r.reversed&&(r.fromAccountId===old.id||r.toAccountId===old.id));
        if(used&&(old.currency!==currency||old.openingDate!==openingDate||old.openingBalance!==openingBalance))throw new MistCommandError('PRECONDITION','已有流水或结汇记入此账户，币种和期初不能修改；请先解除归属或冲回结汇');
        const before=old.openingBalance+' '+old.currency+' @'+old.openingDate;
        Object.assign(old,{name,bankName,accountNo,currency,openingDate,openingBalance,updatedAt:context.now});
        event(state,context,'bankAccount',old.id,'修改银行账户 '+old.code+(before!==openingBalance+' '+currency+' @'+openingDate?'（期初 '+before+' → '+openingBalance+' '+currency+' @'+openingDate+'）':''));result={id:old.id};break;
      }
      if(accounts.length>=500)throw new MistCommandError('LIMIT_EXCEEDED','银行账户数量已达上限（最多 500 个），请联系管理员清理后再建');
      const id=context.id(),code=nextSerialCode('BA-',accounts.map(a=>a.code),3);
      (state.bankAccounts ||= []).push({id,code,name,bankName,accountNo,currency,openingDate,openingBalance,createdAt:context.now,actor:context.actorName,...(context.actorId?{actorId:context.actorId}:{})});
      event(state,context,'bankAccount',id,'登记银行账户 '+code+' '+name+'，期初 '+openingBalance+' '+currency+'（'+openingDate+'）');result={id};break;
    }
    case 'finance.account.close': {
      const a=find(state.bankAccounts||[],text(p.id,'银行账户'),'银行账户');
      if(a.closed)throw new MistCommandError('PRECONDITION','该账户已销户');
      const day=date(p.date,'销户日期'),reason=text(p.reason,'销户依据',true,500);
      if(day>platformBusinessDate(context.now))throw new MistCommandError('VALIDATION','销户日期不能晚于今天');
      if(day<a.openingDate)throw new MistCommandError('VALIDATION','销户日期不能早于期初日期 '+a.openingDate);
      const fx=(state.fxRecords||[]).filter(r=>!r.reversed&&r.kind==='settlement'&&(r.fromAccountId===a.id||r.toAccountId===a.id));
      const late=[...state.receipts.filter(r=>r.accountId===a.id),...state.payments.filter(x=>x.accountId===a.id),...fx].find(r=>r.date>day);
      if(late)throw new MistCommandError('PRECONDITION','销户日之后仍有流水 '+late.code+'（'+late.date+'），请核对销户日期或先解除归属');
      const balMinor=strictAccountBalanceMinorBigInt(state,a);
      if(balMinor!==BigInt(0))throw new MistCommandError('PRECONDITION','账户余额 '+formatMinorBigInt(balMinor)+' '+a.currency+' 不为零，须先转出或登记销户结息/手续费后再销户');
      a.closed={date:day,at:context.now,actor:context.actorName,reason};a.updatedAt=context.now;
      event(state,context,'bankAccount',a.id,'银行账户 '+a.code+' 销户（'+day+'）：'+reason);result={id:a.id};break;
    }
    case 'finance.account.reopen': {
      const a=find(state.bankAccounts||[],text(p.id,'银行账户'),'银行账户');
      if(!a.closed)throw new MistCommandError('PRECONDITION','该账户未销户');
      const reason=text(p.reason,'恢复原因',true,500),was=a.closed.date;delete a.closed;a.updatedAt=context.now;
      event(state,context,'bankAccount',a.id,'恢复银行账户 '+a.code+'（原销户日 '+was+'）：'+reason);result={id:a.id};break;
    }
    case 'finance.account.assign': {
      const kind=p.kind==='receipt'||p.kind==='payment'?p.kind:(()=>{throw new MistCommandError('VALIDATION','流水类型无效');})();
      const row:MistReceipt|MistPayment=kind==='receipt'?find(state.receipts,text(p.id,'到账流水'),'到账流水'):find(state.payments,text(p.id,'付款凭证'),'付款凭证');
      if(kind==='receipt'&&rebateReceiptUsedMinor(state,row.id)>0){
        throw new MistCommandError('PRECONDITION',context.can?.('sensitive:tax_base')?`${row.code} 已用于出口退税勾稽，不能调整归属账户；如需调整请先撤回退税到账勾稽`:'该到账不能调整归属账户');
      }
      const accountId=p.accountId===null?null:text(p.accountId,'银行账户'),account=accountId?find(state.bankAccounts||[],accountId,'银行账户'):undefined;
      if((row.accountId||null)===accountId)throw new MistCommandError('PRECONDITION','该流水已归属此账户');
      const reason=row.accountId?text(p.reason,'调整原因',true,500):(p.reason===undefined?'':text(p.reason,'调整原因',false,500));
      if(account)assertAccountUsable(account,row.currency,row.date);
      const before=(state.bankAccounts||[]).find(a=>a.id===row.accountId);
      if(before?.closed)throw new MistCommandError('PRECONDITION','原账户 '+before.code+' 已销户，流水归属已锁定；如需调整请先恢复该账户');
      if(kind==='payment'){
        const pRow=row as MistPayment;
        if(pRow.reversalOf||state.payments.some(x=>x.reversalOf===pRow.id))throw new MistCommandError('PRECONDITION','已冲回付款或反向冲回凭证的账户归属已锁定，不能单独调整');
        const payMinor=strictStoredMinorBigInt(pRow.amount,`付款 ${pRow.code} 金额`,true);
        if(account&&payMinor>BigInt(0))assertFxSoldAccountNonNegative(state,account,payMinor,pRow.date);
        if(before&&payMinor<BigInt(0))assertFxSoldAccountNonNegative(state,before,-payMinor,pRow.date);
      }
      if(kind==='receipt'&&claimRecoveryReceiptUsedMinor(state,row.id)>0)throw new MistCommandError('PRECONDITION','该到账已有工厂补偿对应，请先冲回对应再调整账户');
      if(kind==='receipt'&&mistReceiptSettledMinor(state,row.id)>0)throw new MistCommandError('PRECONDITION',row.code+' 已有结汇分配，不能调整归属账户；如需调整请先冲回相关结汇');
      if(kind==='receipt'&&before&&(state.fxRecords||[]).some(f=>f.kind==='settlement'&&!f.reversed&&f.fromAccountId===before.id)){
        const receiptMinor=strictStoredMinorBigInt(row.amount,`到账 ${row.code} 金额`);
        assertFxSoldAccountNonNegative(state,before,receiptMinor,row.date);
      }
      if(account)row.accountId=account.id;else delete row.accountId;
      event(state,context,kind==='receipt'?'finance':'payment',row.id,(account?(before?'调整 '+row.code+' 归属账户 '+before.code+' → '+account.code:row.code+' 归属账户 '+account.code):'解除 '+row.code+' 的账户归属 '+(before?.code||''))+(reason?'：'+reason:''));
      result={id:row.id,accountId};break;
    }
    case 'finance.fx.lock':
    case 'finance.fx.settle': {
      const records=state.fxRecords??[],settle=command.type==='finance.fx.settle',day=date(p.date,settle?'结汇日期':'锁汇日期');
      if(day>platformBusinessDate(context.now))throw new MistCommandError('VALIDATION','日期不能晚于今天');
      const amount=positive(p.amount,'原币金额'),amountMinor=mistMoneyMinor(amount),ref=text(p.ref,settle?'银行水单号':'锁汇合同号',true,120),note=p.note===undefined?'':text(p.note,'备注',false,1000);
      if(records.length>=20000)throw new MistCommandError('LIMIT_EXCEEDED','锁汇与结汇台账已达上限（最多 20000 条），请联系管理员归档后再建');
      const id=context.id(),code=nextSerialCode('FX-',records.map(r=>r.code),3),base={id,code,date:day,amount,ref,note,createdAt:context.now,actor:context.actorName,...(context.actorId?{actorId:context.actorId}:{})};
      if(!settle){
        const currency=text(p.currency,'原币币种',true,3).toUpperCase(),localCurrency=text(p.localCurrency,'本币币种',true,3).toUpperCase();
        if(!/^[A-Z]{3}$/.test(currency)||!/^[A-Z]{3}$/.test(localCurrency)||currency===localCurrency)throw new MistCommandError('VALIDATION','原币与本币须为不同的三位币种代码');
        const rate=text(p.rate,'锁定汇率',true,20),localMinor=mistFxLocalMinor(amountMinor,rate);
        if(localMinor<=0)throw new MistCommandError('VALIDATION','锁定本币金额须大于零');
        const localAmount=major(localMinor),settleBy=date(p.settleBy,'交割截止日');
        if(settleBy<day)throw new MistCommandError('VALIDATION','交割截止日不能早于锁汇日期');
        const bankName=text(p.bankName,'银行',true,120);
        (state.fxRecords ||= []).push({...base,kind:'lock',bankName,currency,localCurrency,localAmount,rate,settleBy});
        event(state,context,'fx',id,'登记锁汇 '+code+'：'+amount+' '+currency+' @ '+rate+' = '+localAmount+' '+localCurrency+'，交割截止 '+settleBy);
      }else{
        const accounts=state.bankAccounts||[],from=find(accounts,text(p.fromAccountId,'卖出账户'),'卖出账户'),to=find(accounts,text(p.toAccountId,'入账账户'),'入账账户');
        if(from.id===to.id||from.currency===to.currency)throw new MistCommandError('VALIDATION','卖出账户与入账账户须为不同币种');
        if(records.some(row=>row.kind==='settlement'&&!row.reversed&&row.fromAccountId===from.id&&row.date===day&&row.ref===ref))throw new MistCommandError('PRECONDITION','该银行水单已登记结汇');
        if(from.openingDate>day||to.openingDate>day)throw new MistCommandError('PRECONDITION','结汇日期早于账户期初日期');
        for(const acc of [from,to])if(acc.closed)throw new MistCommandError('PRECONDITION','账户 '+acc.code+' 已于 '+acc.closed.date+' 销户，不能记入结汇');
        const settleMonth=day.slice(0,7);
        const blockedReval=(state.fxRevaluations||[]).filter(rv=>!rv.voided&&rv.month>=settleMonth).sort((a,b)=>b.month.localeCompare(a.month))[0];
        if(blockedReval)throw new MistCommandError('PRECONDITION',`${settleMonth} 或后续月份已有未作废期末调汇 ${blockedReval.code}（${blockedReval.month}），请先作废对应期末调汇后再登记结汇`);
        const localAmount=positive(p.localAmount,'入账本币金额');mistMoneyMinor(localAmount);
        let lockId:string|undefined;
        if(p.lockId){const lock=find(records,text(p.lockId,'锁汇合同'),'锁汇合同');
          if(lock.kind!=='lock'||lock.reversed)throw new MistCommandError('PRECONDITION','锁汇合同无效或已冲回');
          if(lock.currency!==from.currency||lock.localCurrency!==to.currency)throw new MistCommandError('VALIDATION','币种与锁汇合同不一致');
          if(day<lock.date)throw new MistCommandError('VALIDATION','结汇日期早于锁汇日期');
          const remainingMinor=strictLockRemainingMinorBigInt(state,lock);
          if(!(BigInt(amountMinor)<=remainingMinor))throw new MistCommandError('PRECONDITION','超过锁汇合同剩余可交割金额');
          const lockedMinor=mistFxLocalMinor(amountMinor,lock.rate);
          if(Math.abs(mistMoneyMinor(localAmount)-lockedMinor)>1&&!note)throw new MistCommandError('VALIDATION','按锁汇 '+lock.code+' 交割，锁定汇率应入账 '+(lockedMinor/100).toFixed(2)+' '+to.currency+'（'+amount+' × '+lock.rate+'）；与水单不符时请在备注写明原因（如提前交割、展期点差）');
          lockId=lock.id;}
        const fromTimeline=strictAccountChronologicalAfterOutflowBigInt(state,from,day,BigInt(amountMinor));
        if(!(BigInt(amountMinor)<=fromTimeline.asOfBalanceBefore))throw new MistCommandError('PRECONDITION','账户 '+from.code+' 截至 '+day+' 余额只有 '+formatMinorBigInt(fromTimeline.asOfBalanceBefore)+' '+from.currency+'，不能卖出 '+amount+' '+from.currency+'；请先把对应到账归属到该账户');
        if(fromTimeline.minBalanceAfter<BigInt(0))throw new MistCommandError('PRECONDITION','账户 '+from.code+' 卖出 '+amount+' '+from.currency+' 后于 '+fromTimeline.worstDay+' 余额将为 '+formatMinorBigInt(fromTimeline.minBalanceAfter)+' '+from.currency+'，请先核对后续支出或结汇');
        const links=p.receipts===undefined?[]:settlementLinks(state,from,day,p.receipts,amountMinor,[]);
        const nextList=(state.fxRecords ||= []);
        nextList.push({...base,kind:'settlement',bankName:from.bankName,currency:from.currency,localCurrency:to.currency,localAmount,rate:mistFxRate(amount,localAmount),fromAccountId:from.id,toAccountId:to.id,...(lockId?{lockId}:{}),...(links.length?{receipts:links}:{})});
        event(state,context,'fx',id,'登记结汇 '+code+'：'+from.code+' 卖出 '+amount+' '+from.currency+' → '+to.code+' 入账 '+localAmount+' '+to.currency+'，成交汇率 '+mistFxRate(amount,localAmount)+(lockId?'（交割 '+amount+' '+from.currency+'，锁汇合同 '+nextList.find(r=>r.id===lockId)!.ref+' / '+nextList.find(r=>r.id===lockId)!.code+'）':'')+(links.length?'，对应到账 '+links.map(l=>state.receipts.find(x=>x.id===l.receiptId)!.code).join('、'):''));
      }
      result={id};break;
    }
    case 'finance.fx.allocate': {
      const r=find(state.fxRecords||[],text(p.id,'结汇记录'),'结汇记录');
      if(r.kind!=='settlement'||r.reversed)throw new MistCommandError('PRECONDITION','只能为未冲回的结汇补登对应到账');
      const from=find(state.bankAccounts||[],r.fromAccountId||'','卖出账户'),to=(state.bankAccounts||[]).find(a=>a.id===r.toAccountId),existing=r.receipts||[];
      if(from.closed)throw new MistCommandError('PRECONDITION','卖出账户 '+from.code+' 已销户，不能调整结汇到账分配');
      if(to?.closed)throw new MistCommandError('PRECONDITION','入账账户 '+to.code+' 已销户，不能调整结汇到账分配');
      const links=settlementLinks(state,from,r.date,p.receipts,mistMoneyMinor(r.amount),existing);
      const netNewLinks=links.filter(l=>!existing.some(x=>x.receiptId===l.receiptId)).length;
      const existingMinor=existing.reduce((sum,x)=>sum+BigInt(mistMoneyMinor(x.amount)),BigInt(0));
      const addedMinor=links.reduce((sum,l)=>sum+BigInt(mistMoneyMinor(l.amount)),BigInt(0));
      const isFullSettle=existingMinor+addedMinor===BigInt(mistMoneyMinor(r.amount));
      if(netNewLinks>0&&!isFullSettle&&existing.length+netNewLinks>500)throw new MistCommandError('LIMIT_EXCEEDED','单笔结汇关联到账记录已达上限（最多 500 条），请核对并合并归集后再分配');
      for(const l of links){const same=existing.find(x=>x.receiptId===l.receiptId);if(same)same.amount=(mistMoneyMinor(same.amount)+mistMoneyMinor(l.amount))/100;else existing.push(l);}
      r.receipts=existing;
      event(state,context,'fx',r.id,'结汇 '+r.code+' 补登对应到账：'+links.map(l=>state.receipts.find(x=>x.id===l.receiptId)!.code+' '+l.amount+' '+r.currency).join('、'));result={id:r.id};break;
    }
    case 'finance.fx.reverse': {
      const r=find(state.fxRecords||[],text(p.id,'锁汇 / 结汇记录'),'锁汇 / 结汇记录'),reason=text(p.reason,'冲回原因',true,500);
      if(r.reversed)throw new MistCommandError('PRECONDITION',r.code+' 已冲回');
      if(r.kind==='lock'&&(state.fxRecords||[]).some(x=>x.lockId===r.id&&!x.reversed))throw new MistCommandError('PRECONDITION','该锁汇已有结汇交割，请先冲回相关结汇');
      if(r.kind==='settlement'){
        const settleMonth=r.date.slice(0,7);
        const blockedReval=(state.fxRevaluations||[]).filter(rv=>!rv.voided&&rv.month>=settleMonth).sort((a,b)=>b.month.localeCompare(a.month))[0];
        if(blockedReval)throw new MistCommandError('PRECONDITION',`${settleMonth} 或后续月份已有未作废期末调汇 ${blockedReval.code}（${blockedReval.month}），请先作废对应期末调汇后再冲回结汇`);
        const accounts=state.bankAccounts||[];
        const fromAccount=accounts.find(a=>a.id===r.fromAccountId),toAccount=accounts.find(a=>a.id===r.toAccountId);
        for(const acc of [fromAccount,toAccount])if(acc?.closed)throw new MistCommandError('PRECONDITION',`账户 ${acc.code} 已销户，不能冲回结汇；如确需冲回请先恢复该账户`);
        if(toAccount){
          const localMinor=strictStoredMinorBigInt(r.localAmount,`结汇 ${r.code} 入账本币金额`);
          const toTimeline=strictAccountChronologicalAfterOutflowBigInt(state,toAccount,r.date,BigInt(0),r.id);
          if(toTimeline.minBalanceAfter<BigInt(0))throw new MistCommandError('PRECONDITION',`入账账户 ${toAccount.code} 冲回 ${formatMinorBigInt(localMinor)} ${r.localCurrency} 后于 ${toTimeline.worstDay} 可用余额将为 ${formatMinorBigInt(toTimeline.minBalanceAfter)} ${toAccount.currency}，不足以冲回；请先处理相关支出或调拨`);
        }
      }
      r.reversed={at:context.now,actor:context.actorName,reason};
      event(state,context,'fx',r.id,'冲回'+(r.kind==='lock'?'锁汇 ':'结汇 ')+r.code+'：'+reason+'；原记录保留');result={id:r.id};break;
    }
    case 'customer.update': {
      // Both public entry points must share validation and the linked relation update.
      result=applyMarketCommand(state,{type:'market.customer.update',payload:p},context);break;
    }
    case 'member.groups.set': {
      result=setMemberGroups(state,p,context);break;
    }
    case 'contact.save': {
      find(state.customers,p.customerId,'客户');if((state.market?.relations||[]).some(r=>r.customerId===p.customerId&&r.status==='archived'))throw new MistCommandError('PRECONDITION','已归档关系档案不能维护联系人');const id=p.id||context.id();if(p.id){const old=find(state.contacts,id,'联系人');if(old.customerId!==p.customerId)throw new MistCommandError('VALIDATION','联系人不能改到其他客户');}
      else if(state.contacts.length>=20000)throw new MistCommandError('LIMIT_EXCEEDED','客户联系人数量已达上限（最多 20000 条），请联系管理员归档后再建');
      for(const rel of state.market?.relations||[]){
        if(rel.customerId===p.customerId&&!(rel.contacts||[]).some(x=>x.id===id)&&(rel.contacts?.length??0)>=200)throw new MistCommandError('LIMIT_EXCEEDED','单个往来关系的联系人数量已达上限（最多 200 条），请先清理后再建');
      }
      const email=text(p.email,'邮箱',false,254);if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new MistCommandError('VALIDATION','邮箱格式无效');
      const row:MistContact={id,customerId:p.customerId,name:text(p.name,'姓名',true,120),role:text(p.role,'职务',false,240),email,phone:text(p.phone,'电话',false,80),tone:'accent'};
      state.contacts=state.contacts.filter(c=>c.id!==id);state.contacts.push(row);
      for(const rel of state.market?.relations||[]){
        if(rel.customerId!==p.customerId)continue;
        rel.contacts||=[];
        const prevIdx=rel.contacts.findIndex(x=>x.id===id);
        const prev=prevIdx>=0?rel.contacts[prevIdx]:undefined;
        const nextRelContact={id,name:row.name,role:row.role,email:row.email,phone:row.phone,primary:prev?Boolean(prev.primary):rel.contacts.length===0};
        if(prevIdx>=0)rel.contacts[prevIdx]=nextRelContact;
        else rel.contacts.push(nextRelContact);
        rel.updatedAt=context.now;
      }
      event(state,context,'customer',p.customerId,'保存联系人 '+row.name,{view:'crm',id:p.customerId},'general',notificationOwners(state,'customer',p.customerId));result={id,contactId:id};break;
    }
    case 'contact.delete': {
      const c=find(state.contacts,p.id,'联系人');
      if((state.market?.relations||[]).some(r=>r.customerId===c.customerId&&r.status==='archived'))throw new MistCommandError('PRECONDITION','已归档关系档案的联系人已冻结');
      state.contacts=state.contacts.filter(x=>x.id!==c.id);
      for(const rel of state.market?.relations||[]){
        if(rel.customerId===c.customerId&&Array.isArray(rel.contacts)){
          const before=rel.contacts.length;
          rel.contacts=rel.contacts.filter(x=>x.id!==c.id);
          if(rel.contacts.length!==before)rel.updatedAt=context.now;
        }
      }
      event(state,context,'customer',c.customerId,'删除联系人 '+c.name,{view:'crm',id:c.customerId},'general',notificationOwners(state,'customer',c.customerId));
      result={id:c.id};break;
    }
    case 'settings.update': {
      if(Object.prototype.hasOwnProperty.call(p,'businessClock'))throw new MistCommandError('VALIDATION','业务时钟不能由公司设置修改');
      const beforeSettings=JSON.stringify(state.settings);
      const patch=p;
      let bankAudit:{fields:string[];reason:string}|null=null;
      let nextCompanyProfile:MistCompanyProfile|undefined;
      if(patch.companyProfile!==undefined){
        const input=patch.companyProfile;if(!input||typeof input!=='object'||Array.isArray(input))throw new MistCommandError('VALIDATION','公司资料格式无效');
        const fields=['legalName','englishName','address','englishAddress','registeredAddress','registeredEnglishAddress','phone','email','taxId','customsCode','bankName','bankAddress','bankAccount','swift','defaultCurrency'] as const;
        if(Object.keys(input).some(k=>!fields.includes(k as any)))throw new MistCommandError('VALIDATION','公司资料含未知字段');
        const previous=state.settings.companyProfile,value={} as MistCompanyProfile;for(const key of fields){if(['registeredAddress','registeredEnglishAddress','bankAddress'].includes(key)&&input[key]===undefined&&previous?.[key]===undefined)continue;value[key]=text(input[key]??previous?.[key]??'',key,false,500);}
        if(value.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email))throw new MistCommandError('VALIDATION','公司邮箱格式无效，请填写如 name@example.com 的完整地址');
        if(value.defaultCurrency&&!/^[A-Z]{3}$/.test(value.defaultCurrency))throw new MistCommandError('VALIDATION','币种须使用三位大写代码，如 USD、CNY、EUR');
        const bankFieldLabels={bankName:'收款银行名称',bankAddress:'银行地址',bankAccount:'收款账号',swift:'SWIFT / BIC'} as const;
        const bankKeys=['bankName','bankAddress','bankAccount','swift'] as const;
        const changedBankFields=bankKeys.filter(key=>(value[key]??'')!==(previous?.[key]??''));
        if(changedBankFields.length){
          const rawReason=patch.bankChangeReason;
          if(typeof rawReason!=='string'||!rawReason.trim())throw new MistCommandError('VALIDATION','修改银行信息须填写变更原因');
          if(rawReason.trim().length>500)throw new MistCommandError('VALIDATION','银行信息变更原因不能超过500字');
          bankAudit={fields:changedBankFields.map(key=>bankFieldLabels[key]),reason:rawReason.trim()};
        }else if(patch.bankChangeReason!==undefined){
          text(patch.bankChangeReason,'bankChangeReason',false,500);
        }
        nextCompanyProfile=value;
      }else if(patch.bankChangeReason!==undefined){
        text(patch.bankChangeReason,'bankChangeReason',false,500);
      }
      if(patch.theme!==undefined&&!['light','dark','system'].includes(patch.theme))throw new MistCommandError('VALIDATION','主题无效');
      if(patch.density!==undefined&&!['compact','default','comfy'].includes(patch.density))throw new MistCommandError('VALIDATION','密度无效');
      const nextTextFields:Partial<Pick<MistSettings,'workspaceName'|'profileName'|'profileEmail'|'locale'>>={};
      for(const key of ['workspaceName','profileName','profileEmail','locale'] as const)if(patch[key]!==undefined)nextTextFields[key]=text(patch[key],key,false,240);
      let nextOnboarding:MistOnboardingSettings|undefined;
      if(patch.onboarding!==undefined){
        const input=patch.onboarding;
        if(!input||typeof input!=='object'||Array.isArray(input))throw new MistCommandError('VALIDATION','开户清单设置格式无效');
        const keys=['noOpeningBalance','soloAdmin'] as const;
        if(Object.keys(input).some(k=>!keys.includes(k as any)))throw new MistCommandError('VALIDATION','开户清单设置含未知字段');
        const next:MistOnboardingSettings={...(state.settings.onboarding??{})};
        let touched=false;
        for(const key of keys){
          if(input[key]!==undefined){
            if(typeof input[key]!=='boolean')throw new MistCommandError('VALIDATION','开户清单确认项须为布尔值');
            next[key]=input[key];
            touched=true;
          }
        }
        if(touched)nextOnboarding=next;
      }
      if(nextCompanyProfile!==undefined)state.settings.companyProfile=nextCompanyProfile;
      for(const key of ['workspaceName','profileName','profileEmail','locale'] as const)if(nextTextFields[key]!==undefined)state.settings[key]=nextTextFields[key]!;
      if(patch.theme!==undefined)state.settings.theme=patch.theme;if(patch.density!==undefined)state.settings.density=patch.density;
      if(patch.reducedMotion!==undefined)state.settings.reducedMotion=!!patch.reducedMotion;
      if(patch.notifications)for(const key of ['qc','shipping','suggestions','digest'] as const)if(patch.notifications[key]!==undefined)state.settings.notifications[key]=!!patch.notifications[key];
      if(nextOnboarding!==undefined)state.settings.onboarding=nextOnboarding;
      if(beforeSettings!==JSON.stringify(state.settings)){
        const names:Record<string,string>={companyProfile:'公司资料',workspaceName:'公司显示名称',profileName:'显示姓名',profileEmail:'显示邮箱',locale:'语言偏好',theme:'主题',density:'列表密度',reducedMotion:'动效',notifications:'通知偏好',onboarding:'开户清单确认'};
        const changed=Object.keys(patch).filter(key=>names[key]).map(key=>names[key]);
        if(changed.length){
          const bankNote=bankAudit?`（银行信息变更：${bankAudit.fields.join('、')}；原因：${bankAudit.reason}）`:'';
          event(state,context,'settings','company','更新'+changed.join('、')+bankNote);
        }
      }
      result={};break;
    }
    case 'notification.read': {
      const notification=find(state.notifications,p.id,'通知');
      if(!context.actorId || !notification.recipientIds?.includes(context.actorId) || context.visibleNotificationIds && !context.visibleNotificationIds.includes(notification.id))throw new MistCommandError('FORBIDDEN','无权读取此通知',403);
      (notification.readBy ??= {})[context.actorId]=context.now;result={id:p.id};break;
    }
    case 'notification.readAll': {
      const visible = context.visibleNotificationIds === undefined ? undefined : new Set(context.visibleNotificationIds);
      state.notifications.forEach(n => { if (context.actorId && n.recipientIds?.includes(context.actorId) && (!visible || visible.has(n.id))) (n.readBy ??= {})[context.actorId] = context.now; });
      result={};break;
    }
    case 'review.escalate': {
      const reviewId=text(p.reviewId,'审批编号',true,200),reason=text(p.reason,'提级说明',true,2000);
      const task=getMistReviewTasks(state).find(t=>t.id===reviewId);
      if(!task)throw new MistCommandError('NOT_FOUND','审批事项不存在',404);
      if(task.status!=='pending')throw new MistCommandError('PRECONDITION','该审批已处理，无需提级',409);
      if(!context.actorId||task.reviewerIds[0]!==context.actorId)throw new MistCommandError('FORBIDDEN','仅当前直管审批人可主动提级上报',403);
      const higherIds=task.reviewerIds.slice(1).filter(id=>id&&id!==context.actorId);
      if(!higherIds.length)throw new MistCommandError('PRECONDITION','当前没有更高层审批人可提级',422);
      state.reviewEscalations ??= {};
      if(isActiveReviewEscalation(task,state.reviewEscalations[reviewId]))throw new MistCommandError('CONFLICT','该审批已提级上报，请勿重复操作',409);
      state.reviewEscalations[reviewId]={reviewId,escalatedBy:context.actorId,escalatedByName:context.actorName,escalatedAt:context.now,reason,submittedAt:task.submittedAt};
      const eventText=`审批提级上报：${task.title}`;
      state.events.unshift({id:context.id(),entityType:'approval',entityId:task.entityId,actor:context.actorName,at:context.auditNow ?? context.now,text:eventText,fileIds:[]});
      notifyMist(state,context,{title:`${eventText}（${reason}）`,detail:context.actorName,target:{view:'approvals',id:reviewId},category:'general'},higherIds);
      result={id:reviewId,targetReviewerIds:higherIds};break;
    }
    case 'task.complete': {const task=find(state.tasks,p.id,'事项');if(!p.done&&task.kind==='crm-follow-up'&&state.crm?.followUps.some(f=>f.nextTaskId===task.id&&f.voided))throw new MistCommandError('PRECONDITION','原跟进记录已作废，不能重开待办');if(task.kind==='email-extraction-review')throw new MistCommandError('PRECONDITION','请在原邮件中记录处理结果');if(isInternalDeliveryTask(task))throw new MistCommandError('PRECONDITION','请在内部交付记录中办理');task.done=!!p.done;if(task.done){task.doneAt=context.now;task.doneBy=context.actorName;}else{delete task.doneAt;delete task.doneBy;}result={id:p.id};break;}
    case 'calendar.save': {
      const id=p.id||context.id();const existing=p.id?find(state.calendar,id,'日程'):undefined;
      if(existing && (existing.sourceTaskId || crmCalendarTaskLinks(state).has(id)))throw new MistCommandError('PRECONDITION','请在跟进待办中调整安排');
      if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(p.time))throw new MistCommandError('VALIDATION','时间无效');
      const normalizeTarget=(raw:unknown):MistTarget=>{
        if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new MistCommandError('VALIDATION','来源关联格式无效');
        const obj=raw as Record<string,unknown>;
        const allowedKeys=new Set(['view','id','section','versionId','customerId','orderLineId','productionId','detail','tab']);
        if(Object.keys(obj).some(k=>!allowedKeys.has(k)))throw new MistCommandError('VALIDATION','来源关联字段无效');
        const view=text(obj.view,'来源视图',true,80);
        const out:MistTarget&{detail?:string;tab?:string}={view};
        if(obj.id!==undefined&&obj.id!=='')out.id=text(obj.id,'来源记录',true,160);
        if(obj.section!==undefined&&obj.section!=='')out.section=text(obj.section,'来源分区',true,80);
        if(obj.versionId!==undefined&&obj.versionId!=='')out.versionId=text(obj.versionId,'来源版本',true,160);
        if(obj.customerId!==undefined&&obj.customerId!=='')out.customerId=text(obj.customerId,'来源客户',true,160);
        if(obj.orderLineId!==undefined&&obj.orderLineId!=='')out.orderLineId=text(obj.orderLineId,'来源订单条目',true,160);
        if(obj.productionId!==undefined&&obj.productionId!=='')out.productionId=text(obj.productionId,'来源生产单',true,160);
        if(obj.detail!==undefined&&obj.detail!=='')out.detail=text(obj.detail,'来源详情模式',true,40);
        if(obj.tab!==undefined&&obj.tab!=='')out.tab=text(obj.tab,'来源页签',true,80);
        return out;
      };
      const old=existing,mine=p.personal===undefined?old?.ownerId:p.personal?(old?.ownerId||context.actorId):undefined;
      if(old?.target?.view==='emails'){
        if(p.target!==undefined){
          const nextT=normalizeTarget(p.target);
          if(nextT.view!==old.target.view||nextT.id!==old.target.id)throw new MistCommandError('FORBIDDEN','不能更改邮件跟进日程的来源关联',403);
        }
      }
      const nextTarget=old?.target?.view==='emails'
        ?(p.target!==undefined?normalizeTarget(p.target):old.target)
        :(p.target!==undefined?normalizeTarget(p.target):undefined);
      if(old?.ownerId&&old.ownerId!==context.actorId){
        if(!old.participants?.some(x=>x.id===context.actorId))throw new MistCommandError('FORBIDDEN','只能修改本人或参与的个人日程',403);
        if(p.personal===false)throw new MistCommandError('FORBIDDEN','只能由本人将个人日程改为共享日程',403);
        // 参与人只能改内容，不能把私人日程再分享给别人；页面原样带回的参与人名单不算改动。
        if(p.participantIds!==undefined){const asked=[...new Set(strings(p.participantIds,'参与人'))].filter(x=>x!==old.ownerId).sort(),kept=(old.participants||[]).map(x=>x.id).sort();if(asked.join('\n')!==kept.join('\n'))throw new MistCommandError('FORBIDDEN','只能由本人调整个人日程的参与人',403);}
      }
      // 共享日程改成私人日程会让其他成员看不到也改不了；只能另建个人日程。
      if(old&&!old.ownerId&&p.personal)throw new MistCommandError('FORBIDDEN','共享日程不能改为个人日程，请另建个人日程',403);
      const participants=p.participantIds===undefined?old?.participants:[...new Set(strings(p.participantIds,'参与人'))].filter(x=>x!==(mine||context.actorId)).map(x=>resolveMember(context,x,'参与人'));
      if((participants?.length||0)>50)throw new MistCommandError('VALIDATION','参与人最多 50 位');
      const remind=p.remindMinutes===undefined?old?.remindMinutes:p.remindMinutes;if(remind!==undefined&&remind!==0&&(!Number.isInteger(remind)||remind<0||remind>10080))throw new MistCommandError('VALIDATION','提醒时间无效');
      const repeat=p.repeat===undefined?old?.repeat:p.repeat||undefined;const day=date(p.date);
      if(repeat){if(!['week','month'].includes(repeat.every))throw new MistCommandError('VALIDATION','重复方式无效');const until=date(repeat.until);if(until<day)throw new MistCommandError('VALIDATION','重复结束日不能早于开始日期');if(Date.parse(until)-Date.parse(day)>366*86400000)throw new MistCommandError('VALIDATION','重复最长一年');}
      if(!existing){
        if(mine&&state.calendar.filter(e=>e.ownerId===mine).length>=MAX_PERSONAL_CALENDAR_PER_USER)throw new MistCommandError('LIMIT_EXCEEDED',`个人日程已达上限（最多 ${MAX_PERSONAL_CALENDAR_PER_USER} 条），请清理过期日程后再试`);
        if(state.calendar.length>=MAX_CALENDAR_EVENTS)throw new MistCommandError('LIMIT_EXCEEDED',`日程总数已达上限（最多 ${MAX_CALENDAR_EVENTS} 条），请联系管理员清理后再试`);
      }
      const nextTitle=text(p.title,'日程'),nextNote=text(p.note,'说明',false);
      state.calendar=state.calendar.filter(e=>e.id!==id);state.calendar.push({id,title:nextTitle,date:day,time:p.time,note:nextNote,...(nextTarget?{target:nextTarget}:{}),...(mine?{ownerId:mine,owner:mine===old?.ownerId?old.owner:context.actorName}:{}),...(participants?.length?{participants}:{}),...(remind?{remindMinutes:remind}:{}),...(repeat?{repeat:{every:repeat.every,until:repeat.until}}:{})});result={id};break;
    }
    case 'calendar.delete': {
      // mar59：删除日程（个人日程只能本人删）。派生的季节 / 展会日程不在 state.calendar 中，不能删。
      const e=find(state.calendar,p.id,'日程');if(e.sourceTaskId||crmCalendarTaskLinks(state).has(e.id))throw new MistCommandError('PRECONDITION','请在原跟进记录或待办中处理');if(e.ownerId&&e.ownerId!==context.actorId)throw new MistCommandError('FORBIDDEN','只能删除本人的个人日程',403);
      state.calendar=state.calendar.filter(x=>x.id!==e.id);result={id:e.id};break;
    }
    case 'task.save': {
      // mar64：个人待办新建、改期、转派、加备注；系统生成的业务待办只改期限与指派，不改标题。
      const old=p.id?find(state.tasks,p.id,'事项'):undefined;if(old?.done)throw new MistCommandError('PRECONDITION','已完成的事项请先重开');if(old?.kind==='email-extraction-review')throw new MistCommandError('PRECONDITION','请在原邮件中记录处理结果');if(old&&isInternalDeliveryTask(old))throw new MistCommandError('PRECONDITION','请在内部交付记录中办理');
      if(old?.kind==='supervision'){
        const byId=(old as {nudge?:{byId?:string}}).nudge?.byId;
        const canAdjustSupervision=(!!context.actorId&&byId===context.actorId)||context.can?.('relations:admin');
        if(!canAdjustSupervision)throw new MistCommandError('FORBIDDEN','督办事项仅发起人或主管可调整，被督办人请直接办理完成',403);
      }
      let validatedTarget:MistTarget|undefined;
      if(p.target!==undefined){
        if(!p.target||typeof p.target!=='object'||Array.isArray(p.target))throw new MistCommandError('VALIDATION','来源关联格式无效');
        const obj=p.target as Record<string,unknown>;
        const allowedKeys=new Set(['view','id','section','versionId','customerId','orderLineId','productionId','detail','tab']);
        if(Object.keys(obj).some(k=>!allowedKeys.has(k)))throw new MistCommandError('VALIDATION','来源关联字段无效');
        const out:MistTarget&{detail?:string;tab?:string}={view:text(obj.view,'来源视图',true,80)};
        if(obj.id!==undefined&&obj.id!=='')out.id=text(obj.id,'来源记录',true,160);
        if(obj.section!==undefined&&obj.section!=='')out.section=text(obj.section,'来源分区',true,80);
        if(obj.versionId!==undefined&&obj.versionId!=='')out.versionId=text(obj.versionId,'来源版本',true,160);
        if(obj.customerId!==undefined&&obj.customerId!=='')out.customerId=text(obj.customerId,'来源客户',true,160);
        if(obj.orderLineId!==undefined&&obj.orderLineId!=='')out.orderLineId=text(obj.orderLineId,'来源订单条目',true,160);
        if(obj.productionId!==undefined&&obj.productionId!=='')out.productionId=text(obj.productionId,'来源生产单',true,160);
        if(obj.detail!==undefined&&obj.detail!=='')out.detail=text(obj.detail,'来源详情模式',true,40);
        if(obj.tab!==undefined&&obj.tab!=='')out.tab=text(obj.tab,'来源页签',true,80);
        validatedTarget=out;
      }
      const assignee=p.assigneeId?resolveMember(context,p.assigneeId,'负责人'):{id:context.actorId||'',name:context.actorName};
      const due=date(p.due),note=text(p.note===undefined?'':p.note,'备注',false,1000);
      const clearingNote=p.note!==undefined&&!note&&!!old?.note;
      if(old?.kind==='crm-follow-up'){
        // Bind an unambiguous old appointment before its original assignee is changed.
        const links=crmCalendarTaskLinks(state);for(const e of state.calendar)if(links.get(e.id)?.id===old.id)e.sourceTaskId=old.id;
      }
      if(old){if(old.kind==='personal')old.title=text(p.title,'事项',true,200);old.due=due;old.assigneeIds=assignee.id?[assignee.id]:old.assigneeIds;if(p.note!==undefined){if(note)old.note=note;else delete old.note;}event(state,context,'task',old.id,`调整事项 ${old.title}：${due}${assignee.name?' · '+assignee.name:''}${note?' · '+note:clearingNote?' · 清空备注':''}`);notifyMist(state,context,{title:'指派事项 '+old.title,detail:context.actorName,target:old.target},[assignee.id]);result={id:old.id};}
      else{
        const ownerKey=assignee.id||context.actorId||'';
        if(ownerKey&&state.tasks.filter(t=>t.kind==='personal'&&t.assigneeIds.includes(ownerKey)).length>=MAX_PERSONAL_TASKS_PER_USER)throw new MistCommandError('LIMIT_EXCEEDED',`个人待办已达上限（最多 ${MAX_PERSONAL_TASKS_PER_USER} 条），请清理后再试`);
        if(state.tasks.filter(t=>t.kind==='personal').length>=MAX_PERSONAL_TASKS_GLOBAL)throw new MistCommandError('LIMIT_EXCEEDED',`个人待办总数已达上限（最多 ${MAX_PERSONAL_TASKS_GLOBAL} 条），请联系管理员清理后再试`);
        const id=context.id();state.tasks.unshift({id,title:text(p.title,'事项',true,200),due,done:false,kind:'personal',target:validatedTarget||{view:'cockpit'},assigneeIds:assignee.id?[assignee.id]:[],...(note?{note}:{})});notifyMist(state,context,{title:'指派事项 '+text(p.title,'事项',true,200),detail:context.actorName,target:validatedTarget||{view:'cockpit'}},[assignee.id]);result={id};
      }
      break;
    }
    case 'files.add': {
      const f=p.file;
      text(f.id,'文件ID',true,120);text(f.name,'文件名',true,240);text(f.mimeType,'文件类型',true,160);
      if(!/^[A-Za-z0-9/_-]+$/.test(f.storageKey)||f.storageKey.includes('..')||!Number.isSafeInteger(f.size)||f.size<0||f.size>50*1024*1024)throw new MistCommandError('VALIDATION','文件信息无效');
      if(state.files.some(x=>x.id===f.id))throw new MistCommandError('CONFLICT','文件已存在',409);state.files.push({...f});result={id:f.id,fileId:f.id};break;
    }
    default: throw new MistCommandError('VALIDATION','未知操作');
  }
  recalculate(state);
  syncDevelopmentBilling(state,context);
  return {state,result};
}

/** Read-time additive defaults preserve existing records; the next command persists them. */
export function normalizeMistState(state:MistState,context:MistContext):void {
  state.internalFabricAllocations ||= [];
  // 旧事件曾直接记命令类型，这里只把历史事件文字翻成中文；market.quotation.send / respond 已无对应命令，保留仅为旧事件显示。
  const eventLabels:Record<string,string>={
    'market.import':'批量导入基础资料','opening.receivable.import':'导入期初应收','opening.receivable.void':'作废期初应收','opening.payable.import':'导入期初应付','market.supplier.save':'保存供应商档案','market.supplier.status':'更新供应商合作状态',
    'market.relation.save':'保存关系档案','market.contact.save':'保存联系人',
    'market.product.save':'保存数字档案','market.product.fromVersion':'从确认版本建立数字档案',
    'market.quotation.feedback.add':'追加报价客户反馈','market.quotation.costing.save':'保存报价条目专业核算','market.quotation.save':'保存报价草稿','market.quotation.submit':'提交报价审批',
    'market.quotation.decide':'记录报价审批决定','market.quotation.send':'记录报价交付',
    'market.quotation.respond':'记录客户报价答复','market.quotation.convert':'报价转为订单','market.quotation.skipLines':'报价条目标记不再转','market.quotation.document':'生成报价单','fulfillment.procurement.document':'生成合同文件','fulfillment.materials.confirm':'确认物料接收','fulfillment.materials.issue':'登记发料','fulfillment.materials.deliver':'登记直送',
    'market.season.save':'保存季节规划','market.season.review':'记录季节回顾',
    'market.trend.save':'保存趋势资料','market.show.save':'保存展会资料',
    'market.campaign.save':'保存营销活动','market.lead.save':'保存线索',
    'market.lead.convert':'线索转为客户','market.lookbook.save':'保存画册资料',
    'market.attachment.set':'关联业务附件'
  };
  for(const event of state.events||[])if(eventLabels[event.text])event.text=eventLabels[event.text];
  if(!Array.isArray(state.rounds))state.rounds=[];
  const defaults={fulfillment:createFulfillmentState(context,state),market:createMarketState(context,state),platform:createPlatformState(context,state),email:createEmailState(context,state),crm:createCrmState(context,state),orderFunding:createOrderFundingState(context,state),payables:createPayablesState(context,state),exportRebate:createExportRebateState()};
  for(const name of ['fulfillment','market','platform','email','crm','orderFunding','payables','exportRebate'] as const){
    if(!state[name]) (state as any)[name]=defaults[name];
    else for(const [key,value] of Object.entries(defaults[name])) if((state[name] as any)[key]===undefined)(state[name] as any)[key]=structuredClone(value);
  }
  backfillQuoteLineFamilies(state,state.market);
  recalculate(state);
}
export { renderDemoFile } from './mistDemoFiles';
export {orderDownstreamFacts};

/** 线索一键转 CRM：选已有客户或按线索公司新建客户（含联系人），可同时建立商机；整个过程在同一次命令内完成，任一步失败都不落库。 */
function convertLeadToCrm(state:MistState,p:Extract<MarketCommand,{type:'market.lead.convertToCrm'}>['payload'],context:MistContext):MistCommandResult{
  const lead=state.market.leads.find(l=>l.id===p?.id);if(!lead)throw new MistCommandError('NOT_FOUND','线索不存在',404);
  if(lead.status==='Converted')throw new MistCommandError('PRECONDITION','线索已转化');if(lead.status==='Lost')throw new MistCommandError('PRECONDITION','已流失的线索请先恢复跟进');
  const migratedFollowUps=lead.followUps?.length||1;
  if((state.crm.followUps?.length||0)+migratedFollowUps>MAX_CRM_FOLLOWUPS)throw new MistCommandError('LIMIT_EXCEEDED',`跟进记录将超过上限（${MAX_CRM_FOLLOWUPS} 条），请联系管理员归档后再转入 CRM`);
  let customerId=p.customerId||lead.customerId||'';
  if(customerId){
    if(!state.customers.some(c=>c.id===customerId))throw new MistCommandError('NOT_FOUND','客户不存在',404);
    if((state.market?.relations||[]).some(r=>r.customerId===customerId&&r.status==='archived'))throw new MistCommandError('PRECONDITION','客户已停用，不能将线索转化到该客户');
  }
  else{
    const normalizedCompany=lead.company.trim().toLowerCase();
    const matches=state.customers.filter(c=>c.name.trim().toLowerCase()===normalizedCompany);
    if(matches.length){
      const canSee=(c:MistCustomer)=>!context.readableCustomerIds||context.readableCustomerIds.includes(c.id);
      const same=matches.find(canSee);
      throw new MistCommandError('CONFLICT',same?`已有同名客户 ${same.name}（${same.code}），请选择该客户`:'公司已有同名客户，请联系客户管理或主管核对归属',409);
    }
    const created=applyMarketCommand(state,{type:'market.customer.create',payload:{input:{name:lead.company,country:'',city:'',industry:'',ownerId:lead.ownerId||context.actorId||'',grade:'',currency:lead.currency||'USD',terms:'',incoterm:'',categories:'',creditLimit:0,since:mistBusinessDate(context.now)}}},context);customerId=String(created.customerId||created.id);
    applyMarketCommand(state,{type:'market.contact.save',payload:{kind:'customer',parentId:customerId,name:lead.name,role:'',email:lead.email,phone:lead.phone,primary:true}},context);
  }
  let opportunityId='';
  if(p.opportunity){const parent=lead.source==='show'?state.market.shows.find(x=>x.id===lead.parentId)?.name:state.market.campaigns.find(x=>x.id===lead.parentId)?.name;
    const r=applyCrmCommand(state,{type:'crm.opportunity.save',payload:{input:{customerId,title:p.opportunity.title,domain:p.opportunity.domain,amount:p.opportunity.amount,currency:p.opportunity.currency,expectedDate:p.opportunity.expectedDate,ownerId:lead.ownerId||context.actorId||'',note:`来源线索：${lead.name} · ${lead.company}（${parent||'来源活动'}）\n${lead.demand}`,devIds:[],quotationIds:[],orderIds:[]}}},context);opportunityId=String(r.id);}
  applyMarketCommand(state,{type:'market.lead.transition',payload:{id:lead.id,status:'Converted',customerId,actualValue:'0',note:opportunityId?'转为 CRM 客户并建立商机':'转为 CRM 客户'}},context,{allowLeadConvert:true});
  const row=state.market.leads.find(l=>l.id===lead.id)!;if(opportunityId)row.opportunityId=opportunityId;
  return {id:lead.id,customerId,opportunityId};
}
