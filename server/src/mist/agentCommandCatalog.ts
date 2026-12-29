// 由 scripts/gen-mist-command-catalog.mjs 生成，请勿手改。
export const MIST_COMMAND_CATALOG: ReadonlyArray<{ type: string; payload: string; types?: Record<string, string>; source: string }> = [
 {
  "type": "agent.proposal.confirm",
  "payload": "{ id: string }",
  "source": "server/src/shared/mistAgentProposals.ts"
 },
 {
  "type": "agent.proposal.create",
  "payload": "{ command: AgentProposalCommandBody; summary: string[] }",
  "types": {
   "AgentProposalCommandBody": "{ type: string; payload: Record<string, unknown> }"
  },
  "source": "server/src/shared/mistAgentProposals.ts"
 },
 {
  "type": "agent.proposal.reject",
  "payload": "{ id: string; note?: string }",
  "source": "server/src/shared/mistAgentProposals.ts"
 },
 {
  "type": "agent.task.cancel",
  "payload": "{ id: string; version: number }",
  "source": "server/src/shared/mistAgentTasks.ts"
 },
 {
  "type": "calendar.delete",
  "payload": "{ id: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "calendar.save",
  "payload": "{ id?: string; title: string; date: string; time: string; note: string; target?: MistTarget; personal?: boolean; participantIds?: string[]; remindMinutes?: number; repeat?: { every: 'week' | 'month'; until: string } | null }",
  "types": {
   "MistTarget": "{ view: string; id?: string; section?: string; versionId?: string; customerId?: string; orderLineId?: string; productionId?: string }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "contact.delete",
  "payload": "{ id: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "contact.save",
  "payload": "{ id?: string; customerId: string; name: string; role: string; email: string; phone: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "cost.expense.payable",
  "payload": "{ id: string; supplierId: string; invoiceNo?: string; due: string; taxAmount?: number | string; note?: string }",
  "source": "server/src/shared/mistOrderCost.ts"
 },
 {
  "type": "cost.expense.register",
  "payload": "{ category: string; vendor?: string; ref?: string; date: string; currency: string; amount: number | string; note?: string; scope: 'shipment' | 'orders'; shipmentId?: string; orderIds?: string[]; basis: string; manual?: Array<{ orderId: string; amount: number | string }> }",
  "source": "server/src/shared/mistOrderCost.ts"
 },
 {
  "type": "cost.expense.void",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistOrderCost.ts"
 },
 {
  "type": "crm.followUp.save",
  "payload": "{ customerId: string; method: CrmFollowUpMethod; content: string; at: string; nextDate: string; link: CrmLink | null; collection?: { level: CrmCollectionLevel; promisedDate?: string; promisedAmount?: string } }",
  "types": {
   "CrmFollowUpMethod": "'call' | 'email' | 'meeting' | 'visit' | 'im' | 'other'",
   "CrmLink": "{ kind: CrmLinkKind; id: string }",
   "CrmLinkKind": "'development' | 'quotation' | 'order' | 'opportunity' | 'invoice'",
   "CrmCollectionLevel": "1 | 2 | 3"
  },
  "source": "server/src/shared/mistCrm.ts"
 },
 {
  "type": "crm.followUp.void",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistCrm.ts"
 },
 {
  "type": "crm.opportunity.reopen",
  "payload": "{ id: string; stage: Exclude<CrmStage, 'won' | 'lost'>; note: string }",
  "types": {
   "CrmStage": "'intent' | 'sampling' | 'quoting' | 'won' | 'lost'"
  },
  "source": "server/src/shared/mistCrm.ts"
 },
 {
  "type": "crm.opportunity.save",
  "payload": "{ id?: string; input: CrmOpportunityInput }",
  "types": {
   "CrmOpportunityInput": "{ customerId: string; title: string; domain: 'garment' | 'fabric'; amount: string; currency: string; expectedDate: string; ownerId: string; note: string; devIds?: string[]; quotationIds?: string[]; orderIds?: string[] }"
  },
  "source": "server/src/shared/mistCrm.ts"
 },
 {
  "type": "crm.opportunity.stage",
  "payload": "{ id: string; stage: CrmStage; note: string }",
  "types": {
   "CrmStage": "'intent' | 'sampling' | 'quoting' | 'won' | 'lost'"
  },
  "source": "server/src/shared/mistCrm.ts"
 },
 {
  "type": "customer.update",
  "payload": "{ id: string; patch: Partial<Omit<MistCustomer, 'id' | 'owner'>> }",
  "types": {
   "MistCustomer": "{ id: string; name: string; code: string; country: string; city: string; industry: string; owner: string; ownerId: string; grade: string; currency: string; terms: string; incoterm: string; categories: string; creditLimit: number; since: string }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.archive",
  "payload": "{ devId: string; versionId: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.billing.issue",
  "payload": "{ devId: string; chargeIds: string[]; number: string; due: string; fileIds: string[] }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.billing.withdraw",
  "payload": "{ devId: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.charge.add",
  "payload": "{ devId: string; versionIds: string[]; description: string; amount: number; currency: string; evidence: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.charge.void",
  "payload": "{ devId: string; chargeId: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.close",
  "payload": "{ devId: string; kind: 'archived' | 'cancelled'; reason: string;taskResolutions?:DevelopmentTaskResolution[];retainFollowups?:boolean }",
  "types": {
   "DevelopmentTaskResolution": "{versionId:string;kind:DevelopmentTaskEndKind|'retained';reason:string}",
   "DevelopmentTaskEndKind": "'completed'|'terminated'"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.confirm",
  "payload": "{ devId: string; versionId: string; result: MistConfirmation['result']; confirmer: string; organization: string; confirmedAt: string; basis: string; originalText: string; sampleIds?: string[] }",
  "types": {
   "MistConfirmation": "{ id: string; result: 'approved' | 'needs_adjustment' | 'rejected'; confirmer: string; organization: string; confirmedAt: string; basis: string; originalText: string; recordedAt: string; recordedBy: string; samples?: MistSampleRef[] }",
   "MistSampleRef": "{ sampleId: string; code: string; form: string; unit: string }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.expense.add",
  "payload": "{ devId: string; versionId?: string; amount: number; currency: string; description: string; date: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.fee.recordMaking",
  "payload": "{ devId: string; sampleId: string; amount: number; currency: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.incoming.dispatch",
  "payload": "{devId:string;taskVersionId:string;items:Array<{sampleId:string;quantity:number;sourceLocation:string}>;sentAt:string;returnExpected:boolean;expectedReturn?:string;delivery:IncomingDelivery;postage:IncomingPostage;note:string}",
  "types": {
   "IncomingDelivery": "{kind:'courier'|'handover';recipient:string;address:string;carrier:string;trackingNo:string;evidence:string}",
   "IncomingPostage": "{amount:number;currency:string;zeroReason:string}"
  },
  "source": "server/src/shared/mistDevelopmentIncoming.ts"
 },
 {
  "type": "development.incoming.receive",
  "payload": "{devId:string;receivedAt:string;name:string;form:string;quantity:number;unit:string;size:string;color:string;location:string;contact:string;fileIds:string[];note:string}",
  "source": "server/src/shared/mistDevelopmentIncoming.ts"
 },
 {
  "type": "development.incoming.return",
  "payload": "{devId:string;dispatchId:string;items:Array<{loanId:string;quantity:number;location:string}>;receivedAt:string;delivery:IncomingDelivery;note:string}",
  "types": {
   "IncomingDelivery": "{kind:'courier'|'handover';recipient:string;address:string;carrier:string;trackingNo:string;evidence:string}"
  },
  "source": "server/src/shared/mistDevelopmentIncoming.ts"
 },
 {
  "type": "development.material.add",
  "payload": "MaterialUseDetails",
  "types": {
   "MaterialUseDetails": "{position:string;specification:string;color:string;perPiece:string;unit:string;provider:MaterialProvider;colorMode:MaterialColorMode;colorReference:string}",
   "MaterialProvider": "'company'|'factory'",
   "MaterialColorMode": "'dtm'|'specified'|'contrast'|'unspecified'"
  },
  "source": "server/src/shared/mistGarmentMaterials.ts"
 },
 {
  "type": "development.material.addDeveloped",
  "payload": "MaterialUseDetails",
  "types": {
   "MaterialUseDetails": "{position:string;specification:string;color:string;perPiece:string;unit:string;provider:MaterialProvider;colorMode:MaterialColorMode;colorReference:string}",
   "MaterialProvider": "'company'|'factory'",
   "MaterialColorMode": "'dtm'|'specified'|'contrast'|'unspecified'"
  },
  "source": "server/src/shared/mistGarmentMaterials.ts"
 },
 {
  "type": "development.material.edit",
  "payload": "MaterialUseDetails",
  "types": {
   "MaterialUseDetails": "{position:string;specification:string;color:string;perPiece:string;unit:string;provider:MaterialProvider;colorMode:MaterialColorMode;colorReference:string}",
   "MaterialProvider": "'company'|'factory'",
   "MaterialColorMode": "'dtm'|'specified'|'contrast'|'unspecified'"
  },
  "source": "server/src/shared/mistGarmentMaterials.ts"
 },
 {
  "type": "development.material.remove",
  "payload": "{devId:string;versionId:string;useId:string}",
  "source": "server/src/shared/mistGarmentMaterials.ts"
 },
 {
  "type": "development.move",
  "payload": "{ devId: string; stage: number }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.notice.generate",
  "payload": "{ devId: string; versionId: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.qc.decide",
  "payload": "{ devId: string; versionId: string; decision: 'rework' | 'abandon'; note: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.recordQc",
  "payload": "{ devId: string; versionId: string; qc: MistQc; domain?:DevelopmentDomain }",
  "types": {
   "MistQc": "{ result: 'pass' | 'conditional' | 'reject'; reviewer: string; reviewedAt: string; report: string; opinion: string; fabricMeasurements?:Array<{property:string;actual:number;unit:string}>; measurements?: Array<{ point: string; standard: number; actual: number; tolerance: number }>; appearanceDefects?: number; }",
   "DevelopmentDomain": "'garment' | 'fabric'"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.recordSample",
  "payload": "{ devId: string; versionId: string; sample: string; quantity: number; returnedAt: string; form?:string; unit?:string; location?:string; color?:string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.reference.add",
  "payload": "{devId:string;sampleId:string;purpose:string;fileIds?:string[]}",
  "source": "server/src/shared/mistDevelopmentSampleReferences.ts"
 },
 {
  "type": "development.reference.dispatch",
  "payload": "{devId:string;taskVersionId:string;items:Array<{referenceId:string;quantity:number;sourceLocation:string}>;sentAt:string;expectedReturn?:string;delivery:IncomingDelivery;postage:IncomingPostage;note:string}",
  "types": {
   "IncomingDelivery": "{kind:'courier'|'handover';recipient:string;address:string;carrier:string;trackingNo:string;evidence:string}",
   "IncomingPostage": "{amount:number;currency:string;zeroReason:string}"
  },
  "source": "server/src/shared/mistDevelopmentSampleReferences.ts"
 },
 {
  "type": "development.reference.remove",
  "payload": "{devId:string;referenceId:string;reason:string}",
  "source": "server/src/shared/mistDevelopmentSampleReferences.ts"
 },
 {
  "type": "development.reference.return",
  "payload": "{devId:string;dispatchId:string;items:Array<{loanId:string;quantity:number;location:string}>;receivedAt:string;delivery:IncomingDelivery;note:string}",
  "types": {
   "IncomingDelivery": "{kind:'courier'|'handover';recipient:string;address:string;carrier:string;trackingNo:string;evidence:string}"
  },
  "source": "server/src/shared/mistDevelopmentSampleReferences.ts"
 },
 {
  "type": "development.reopen",
  "payload": "{ devId: string; closureId: string; expectedVersionId: string|null; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.revise",
  "payload": "{ devId: string; versionId: string; note: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.round.create",
  "payload": "{ devId: string; factories: string[]; requirements: string; fileIds?: string[]; referenceVersionIds?: string[]; targetDate: string; /** QC 不通过后“重新打样”：记录来源版本的处理决定 */ resampleFromVersionId?: string; /** 面料分段委外的工序链；给出时 factories 须与工序链工厂一致，本轮只出一个版本 */ stages?: DevStagePlan[]; /** 逐厂差异要求、样品形态、数量和单位、要求日期；缺省按开发案计划样品与本轮目标日期 */ factoryTasks?: Array<Partial<FactoryTaskInput> & { factory: string }> }",
  "types": {
   "DevStagePlan": "{ factoryId: string; process: DevStageProcess }",
   "DevStageProcess": "typeof DEV_STAGE_PROCESSES[number]",
   "FactoryTaskInput": "{ factory: string; extraRequirements: string; sampleForm: string; sampleQuantity: number; sampleUnit: string; dueDate: string }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.round.updateRequirements",
  "payload": "{ devId: string; roundId: string; requirements: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.sample.dispatch",
  "payload": "{ devId: string; versionId: string; sampleId: string; quantity: number; purpose?:SampleSendPurpose;recipient: string; trackingNo?: string; fee?: MistSampleFee | null; note?: string; sourceLocation?: string }",
  "types": {
   "SampleSendPurpose": "'confirmation'|'testing'|'rework'|'other'",
   "MistSampleFee": "{ amount: number; currency: string }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.sample.dispatchFee",
  "payload": "{ devId: string; versionId: string; dispatchId: string; fee: MistSampleFee }",
  "types": {
   "MistSampleFee": "{ amount: number; currency: string }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.sample.dispatchReceived",
  "payload": "{ devId: string; versionId: string; dispatchId: string; date: string; feedback?: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.saveConfirmationDraft",
  "payload": "{ devId: string; versionId: string; draft: Omit<MistConfirmation, 'id' | 'recordedAt' | 'recordedBy'> }",
  "types": {
   "MistConfirmation": "{ id: string; result: 'approved' | 'needs_adjustment' | 'rejected'; confirmer: string; organization: string; confirmedAt: string; basis: string; originalText: string; recordedAt: string; recordedBy: string; samples?: MistSampleRef[] }",
   "MistSampleRef": "{ sampleId: string; code: string; form: string; unit: string }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.saveDraft",
  "payload": "{ draftId?: string; values: DevelopmentValues; fileIds: string[] }",
  "types": {
   "DevelopmentValues": "{ domain?:DevelopmentDomain; sampleForm?:string; sampleUnit?:string; targetCurrency?:string; targetUnit?:string; fabricRequirements?:FabricDevelopmentRequirements; name: string; customer: string; style: string; season: string; category: string; kind: 'new' | 'rev' | 'copy'; fabric: string; color: string; target: string; sizeBase: string; goal: string; factories: string[]; due: string; collaborators: string[]; sampleQuantity: number; sourceDevId?: string; sourceVersionId?: string; sourceProductId?: string; initiator?: DevelopmentInitiator; requestType?: DevelopmentRequestType; requestNote?: string; requester?: string; requesterId?: string; charged?: boolean; stages?: DevStagePlan[]; }",
   "DevelopmentDomain": "'garment' | 'fabric'",
   "FabricDevelopmentRequirements": "{composition:string;weightValue:string;weightUnit:string;widthValue:string;widthUnit:string;yarn:string;weave:string;usage:string;handle:string;finish:string;performance:string}",
   "DevelopmentInitiator": "'customer' | 'internal'",
   "DevelopmentRequestType": "'replicate' | 'design' | 'other'",
   "DevStagePlan": "{ factoryId: string; process: DevStageProcess }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.stage.handover",
  "payload": "{ devId: string; versionId: string; stageIndex: number; quantity: number; unit: string; date: string; note: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.submit",
  "payload": "{ draftId?: string; values: DevelopmentValues; fileIds: string[] }",
  "types": {
   "DevelopmentValues": "{ domain?:DevelopmentDomain; sampleForm?:string; sampleUnit?:string; targetCurrency?:string; targetUnit?:string; fabricRequirements?:FabricDevelopmentRequirements; name: string; customer: string; style: string; season: string; category: string; kind: 'new' | 'rev' | 'copy'; fabric: string; color: string; target: string; sizeBase: string; goal: string; factories: string[]; due: string; collaborators: string[]; sampleQuantity: number; sourceDevId?: string; sourceVersionId?: string; sourceProductId?: string; initiator?: DevelopmentInitiator; requestType?: DevelopmentRequestType; requestNote?: string; requester?: string; requesterId?: string; charged?: boolean; stages?: DevStagePlan[]; }",
   "DevelopmentDomain": "'garment' | 'fabric'",
   "FabricDevelopmentRequirements": "{composition:string;weightValue:string;weightUnit:string;widthValue:string;widthUnit:string;yarn:string;weave:string;usage:string;handle:string;finish:string;performance:string}",
   "DevelopmentInitiator": "'customer' | 'internal'",
   "DevelopmentRequestType": "'replicate' | 'design' | 'other'",
   "DevStagePlan": "{ factoryId: string; process: DevStageProcess }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.task.end",
  "payload": "{devId:string;versionId:string;kind:DevelopmentTaskEndKind;reason:string}",
  "types": {
   "DevelopmentTaskEndKind": "'completed'|'terminated'"
  },
  "source": "server/src/shared/mistDevelopmentTaskLifecycle.ts"
 },
 {
  "type": "development.task.reopen",
  "payload": "{devId:string;versionId:string;expectedTaskEndId:string;reason:string}",
  "source": "server/src/shared/mistDevelopmentTaskLifecycle.ts"
 },
 {
  "type": "development.trimTask.catalog",
  "payload": "{ devId: string; taskId: string; sku: string }",
  "source": "server/src/shared/mistGarmentTrimTasks.ts"
 },
 {
  "type": "development.trimTask.notice",
  "payload": "{ devId: string; taskId: string }",
  "source": "server/src/shared/mistGarmentTrimTasks.ts"
 },
 {
  "type": "development.trimTask.save",
  "payload": "TrimRequest",
  "types": {
   "TrimRequest": "{ requirements: string; supplierId: string; contact: string; quantity: string; unit: string; dueDate: string; fileIds: string[] }"
  },
  "source": "server/src/shared/mistGarmentTrimTasks.ts"
 },
 {
  "type": "development.update",
  "payload": "{ devId: string; patch: Partial<DevelopmentValues> }",
  "types": {
   "DevelopmentValues": "{ domain?:DevelopmentDomain; sampleForm?:string; sampleUnit?:string; targetCurrency?:string; targetUnit?:string; fabricRequirements?:FabricDevelopmentRequirements; name: string; customer: string; style: string; season: string; category: string; kind: 'new' | 'rev' | 'copy'; fabric: string; color: string; target: string; sizeBase: string; goal: string; factories: string[]; due: string; collaborators: string[]; sampleQuantity: number; sourceDevId?: string; sourceVersionId?: string; sourceProductId?: string; initiator?: DevelopmentInitiator; requestType?: DevelopmentRequestType; requestNote?: string; requester?: string; requesterId?: string; charged?: boolean; stages?: DevStagePlan[]; }",
   "DevelopmentDomain": "'garment' | 'fabric'",
   "FabricDevelopmentRequirements": "{composition:string;weightValue:string;weightUnit:string;widthValue:string;widthUnit:string;yarn:string;weave:string;usage:string;handle:string;finish:string;performance:string}",
   "DevelopmentInitiator": "'customer' | 'internal'",
   "DevelopmentRequestType": "'replicate' | 'design' | 'other'",
   "DevStagePlan": "{ factoryId: string; process: DevStageProcess }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.version.addSampleForm",
  "payload": "{ devId: string; versionId: string; form: string; quantity: number; unit: string; location?: string; color?: string; note?: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.version.recordMinor",
  "payload": "{ devId: string; versionId: string; change: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "development.version.syncRequirements",
  "payload": "{ devId: string; versionId: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "email.account.remove",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.account.save",
  "payload": "{ id?: string; input: EmailAccountInput }",
  "types": {
   "EmailAccountInput": "{ address: string; displayName: string; kind: 'personal' | 'shared'; ownerId?: string; memberIds: string[]; aliases: string[]; signature: string; transport: EmailTransport }",
   "EmailTransport": "{ imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean; username: string }"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.bulk",
  "payload": "{ ids: string[]; action: 'read' | 'unread' | 'archive' | 'trash' | 'restore' | 'link'; link?: EmailLink }",
  "types": {
   "EmailLink": "{ kind: EmailLinkKind; id: string }",
   "EmailLinkKind": "'customer' | 'development' | 'order' | 'invoice' | 'supplier' | 'purchase' | 'quotation' | 'rfq'"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.draft.delete",
  "payload": "{ id: string }",
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.draft.save",
  "payload": "{ id?: string; input: EmailDraftInput }",
  "types": {
   "EmailDraftInput": "{ accountId: string; from: string; to: string; cc: string; bcc: string; subject: string; body: string; template: string; links: EmailLink[]; fileIds: string[]; replyToId?: string }",
   "EmailLink": "{ kind: EmailLinkKind; id: string }"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.extraction.resolve",
  "payload": "{ id: string; taskId: string; outcome: 'handled' | 'not_applicable'; note: string }",
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.extraction.review",
  "payload": "EmailReviewInput",
  "types": {
   "EmailReviewInput": "{ id: string; analysisId: string; category: string; fields: Array<{ id: string; value: string }>; note?: string }"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.flag",
  "payload": "{ id: string; flag: 'read' | 'starred' | 'important'; value: boolean }",
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.followUp",
  "payload": "{ id: string; owner?: string; ownerId?: string; due: string; note: string }",
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.link",
  "payload": "{ id: string; link: EmailLink }",
  "types": {
   "EmailLink": "{ kind: EmailLinkKind; id: string }",
   "EmailLinkKind": "'customer' | 'development' | 'order' | 'invoice' | 'supplier' | 'purchase' | 'quotation' | 'rfq'"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.move",
  "payload": "{ id: string; folder: 'inbox' | 'archive' | 'trash' | 'restore' }",
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.purge",
  "payload": "{ ids: string[] }",
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.server.account",
  "payload": "{ id: string; connection?: EmailConnection; credentialSet?: boolean; lastError?: EmailProblem | null; syncStartedAt?: string | null }",
  "types": {
   "EmailConnection": "'not_connected' | 'example' | 'connected' | 'syncing' | 'partial' | 'error'",
   "EmailProblem": "{ code: string; message: string; at: string }"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.server.analysis",
  "payload": "{ id: string; analysis: EmailAnalysis; expectedAnalysisId?: string | null }",
  "types": {
   "EmailAnalysis": "{ id: string; at: string; actor: string; sourceHash: string; category: string; summary: string; fields: EmailAnalysisField[]; warnings: string[]; truncated: boolean; attachmentCount: number; }",
   "EmailAnalysisField": "{ id: string; field: string; value: string; source: 'subject' | 'body'; quote: string }"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.server.send.begin",
  "payload": "{ mode: 'new'; requestKey: string; draftId?: string; input: EmailDraftInput; forwardOfId?: string; messageId: string } | { mode: 'retry'; id: string; confirmUnknown?: boolean }",
  "types": {
   "EmailDraftInput": "{ accountId: string; from: string; to: string; cc: string; bcc: string; subject: string; body: string; template: string; links: EmailLink[]; fileIds: string[]; replyToId?: string }",
   "EmailLink": "{ kind: EmailLinkKind; id: string }"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.server.send.finish",
  "payload": "{ id: string; outcome: 'accepted' | 'failed' | 'unknown' | 'verified' | 'not_found'; code: string; message: string; response?: string; accepted?: string[]; rejected?: Array<{ address: string; reply: string }>; foundIn?: EmailMessageFolder[] }",
  "types": {
   "EmailMessageFolder": "'inbox' | 'sent' | 'archive' | 'trash'"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.server.state",
  "payload": "{ accountId: string; source: number; operationId: string; attemptId: string; observation: MailStateObservation }",
  "types": {
   "MailStateObservation": "{ id: string; expected: MailRemoteRef; remote?: MailRemoteRef; folder?: EmailMessageFolder; read?: boolean; starred?: boolean; missing?: boolean; }",
   "MailRemoteRef": "{ folder: string; uid: number; uidValidity: number; hash?: string }",
   "EmailMessageFolder": "'inbox' | 'sent' | 'archive' | 'trash'"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.server.sync",
  "payload": "{ accountId: string; source?: number; at: string; folders: EmailFolderSync[]; messages: EmailSyncedMessage[]; files: StoredFile[]; lastError: EmailProblem | null; observations?: MailStateObservation[] }",
  "types": {
   "EmailFolderSync": "{ remote: string; folder: EmailMessageFolder; uidValidity: number; lastUid: number; lastSyncAt: string | null; error?: string }",
   "EmailMessageFolder": "'inbox' | 'sent' | 'archive' | 'trash'",
   "EmailSyncedMessage": "{ remote: { folder: string; uid: number; uidValidity: number }; folder: EmailMessageFolder; messageId: string; inReplyTo: string; references: string[]; from: EmailAddress; to: EmailAddress[]; cc: EmailAddress[]; subject: string; body: string; at: string; read: boolean; starred?: boolean; hash?: string; attachments: EmailAttachment[]; }",
   "EmailAddress": "{ name: string; address: string }",
   "EmailAttachment": "{ id: string; name: string; size: number; contentType: string; fileId?: string; omitted?: string }",
   "StoredFile": "{ id: string; name: string; mimeType: string; size: number; storageKey: string; createdAt: string; uploadedBy?: string }",
   "EmailProblem": "{ code: string; message: string; at: string }",
   "MailStateObservation": "{ id: string; expected: MailRemoteRef; remote?: MailRemoteRef; folder?: EmailMessageFolder; read?: boolean; starred?: boolean; missing?: boolean; }",
   "MailRemoteRef": "{ folder: string; uid: number; uidValidity: number; hash?: string }"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.state.retry",
  "payload": "{ id: string; acceptRemote?: boolean }",
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.submitExtraction",
  "payload": "{ id: string; link: EmailLink }",
  "types": {
   "EmailLink": "{ kind: EmailLinkKind; id: string }",
   "EmailLinkKind": "'customer' | 'development' | 'order' | 'invoice' | 'supplier' | 'purchase' | 'quotation' | 'rfq'"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.template.save",
  "payload": "{ id?: string; name: string; subject: string; body: string; archived?: boolean }",
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "email.unlink",
  "payload": "{ id: string; link: EmailLink }",
  "types": {
   "EmailLink": "{ kind: EmailLinkKind; id: string }",
   "EmailLinkKind": "'customer' | 'development' | 'order' | 'invoice' | 'supplier' | 'purchase' | 'quotation' | 'rfq'"
  },
  "source": "server/src/shared/mistEmail.ts"
 },
 {
  "type": "fabric.answer",
  "payload": "{ id: string; answer: string; fileIds: string[]; candidates?: Array<Omit<MistFabricCandidate, 'id' | 'supplier' | 'priceMasked' | 'supplierMasked'>> }",
  "types": {
   "MistFabricCandidate": "{ id: string; supplierId: string; supplier: string; productId?: string; article: string; price: string; currency: string; moq: string; leadDays: string; note: string; priceMasked?: boolean; supplierMasked?: boolean }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "fabric.cancel",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "fabric.confirm",
  "payload": "{ id: string; approved: boolean; note: string; candidateId?: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "fabric.create",
  "payload": "{ name: string; request: string; ownerId: string; due: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "fabric.update",
  "payload": "{ id: string; name: string; request: string; ownerId: string; due: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "files.add",
  "payload": "{ file: MistFile }",
  "types": {
   "MistFile": "{ id: string; name: string; mimeType: string; size: number; storageKey: string; createdAt: string; uploadedBy?: string; url?: string; sha256?: string }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.acceptSuggestions",
  "payload": "{ receiptIds: string[] }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.account.assign",
  "payload": "{ kind: 'receipt' | 'payment'; id: string; accountId: string | null; reason?: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.account.close",
  "payload": "{ id: string; date: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.account.reopen",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.account.save",
  "payload": "{ id?: string; name: string; bankName: string; accountNo: string; currency: string; openingDate: string; openingBalance: number }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.advance.apply",
  "payload": "{ assignmentId: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.allocation.reverse",
  "payload": "{ allocationId: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.domesticInvoice.issue",
  "payload": "{ orderId: string; shipmentId?: string; amount: number; vatRate: number; due: string; issuedAt?: string; vatInvoiceNo?: string; note?: string; fileIds?: string[]; }",
  "source": "server/src/shared/mistDomesticTrade.ts"
 },
 {
  "type": "finance.fx.allocate",
  "payload": "{ id: string; receipts: Array<{ receiptId: string; amount: number }> }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.fx.lock",
  "payload": "{ date: string; bankName: string; currency: string; amount: number; rate: string; localCurrency: string; settleBy: string; ref: string; note?: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.fx.reverse",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.fx.settle",
  "payload": "{ date: string; fromAccountId: string; toAccountId: string; amount: number; localAmount: number; ref: string; note?: string; lockId?: string; receipts?: Array<{ receiptId: string; amount: number }> }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.importReceipts",
  "payload": "{ accountId?: string; confirmDuplicateEmptyRef?: boolean; receipts: Array<{ date: string; payer: string; amount: number; currency: string; ref: string }> }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.payment.reverse",
  "payload": "{ paymentId: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.payment.save",
  "payload": "{ date: string; payee: string; amount: number; currency: string; ref: string; accountId?: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.period.close",
  "payload": "{ month: string; note: string }",
  "source": "server/src/shared/mistPeriodClose.ts"
 },
 {
  "type": "finance.period.reopen",
  "payload": "{ month: string; reason: string }",
  "source": "server/src/shared/mistPeriodClose.ts"
 },
 {
  "type": "finance.receivable.bankCharge",
  "payload": "{ invoiceId: string; receiptId: string; amount: number; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.receivable.bankCharge.reverse",
  "payload": "{ invoiceId: string; chargeId: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.receivable.confirm",
  "payload": "{ invoiceId: string; note?: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.receivable.due",
  "payload": "{ invoiceId:string; acceptanceDate:string; acceptanceBasis:string; reason?:string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.receivable.reject",
  "payload": "{ invoiceId: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.receivable.writeoff",
  "payload": "{ invoiceId: string; kind: 'difference' | 'badDebt' | 'correction'; amount: number; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.receivable.writeoff.reverse",
  "payload": "{ invoiceId: string; writeoffId: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.reconcile",
  "payload": "{ receiptId: string; invoiceId?: string; amount?: number; payerBasis?:string; rate?: string; rateBasis?: string; lines?: Array<{ invoiceId: string; amount: number; rate?: string }> }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "finance.statement.generate",
  "payload": "{ customerId: string }",
  "source": "server/src/shared/mistCustomerStatement.ts"
 },
 {
  "type": "fulfillment.claimInventory.receive",
  "payload": "{goodsId:string;quantity:number;unit:string;warehouseId:string;location:string;batchNumber:string;ownership:'Owned'|'Transferred';ownershipDate:string;ownershipEvidence:string;receivedAt:string;basis:string;fileIds:string[]}",
  "source": "server/src/shared/mistClaimInventory.ts"
 },
 {
  "type": "fulfillment.claimInventory.repair.dispatch",
  "payload": "{goodsId:string;receivedEventId:string;supplierId:string;warehouseId:string;location:string;date:string;recipient:string;reference:string;basis:string;fileIds:string[]}",
  "source": "server/src/shared/mistClaimInventory.ts"
 },
 {
  "type": "fulfillment.claimInventory.repair.handback",
  "payload": "{goodsId:string;repairId:string;date:string;recipient:string;reference:string;basis:string;fileIds:string[]}",
  "source": "server/src/shared/mistClaimInventory.ts"
 },
 {
  "type": "fulfillment.claimInventory.repair.qc",
  "payload": "{goodsId:string;repairId:string;result:'pass'|'fail';checkedAt:string;basis:string;fileIds:string[]}",
  "source": "server/src/shared/mistClaimInventory.ts"
 },
 {
  "type": "fulfillment.claimInventory.repair.record",
  "payload": "{goodsId:string;receivedEventId:string;supplierId:string;technician:string;completedAt:string;basis:string;fileIds:string[]}",
  "source": "server/src/shared/mistClaimInventory.ts"
 },
 {
  "type": "fulfillment.claimInventory.repair.return",
  "payload": "{goodsId:string;dispatchId:string;date:string;recipient:string;reference:string;basis:string;fileIds:string[]}",
  "source": "server/src/shared/mistClaimInventory.ts"
 },
 {
  "type": "fulfillment.claimInventory.scrap",
  "payload": "{goodsId:string;receivedEventId:string;basis:string;fileIds:string[]}",
  "source": "server/src/shared/mistClaimInventory.ts"
 },
 {
  "type": "fulfillment.claimInventory.warehouse.save",
  "payload": "{id?:string;code:string;name:string;address:string;active:boolean;supplierId?:string;custodian?:'company'|'supplier'}",
  "source": "server/src/shared/mistClaimInventory.ts"
 },
 {
  "type": "fulfillment.customs.amend",
  "payload": "{ id: string; kind: 'amend' | 'withdraw' | 'attach'; reason: string; fileIds: string[] }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.customs.classify.save",
  "payload": "{ id?: string; family: CustomsFamily; hsCode: string; declaredName: string; brandType: string; preference: string; elements: string[]; legalUnit?: string; secondUnit?: string; styles: string[]; colors?:string[]; note?: string }",
  "types": {
   "CustomsFamily": "'garment' | 'fabric'"
  },
  "source": "server/src/shared/mistCustomsDeclaration.ts"
 },
 {
  "type": "fulfillment.customs.classify.void",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistCustomsDeclaration.ts"
 },
 {
  "type": "fulfillment.customs.item.adjust",
  "payload": "{ id: string; no: number; declaredName: string; elements: string; legalQty: number; secondQty?: number | null; reason: string }",
  "source": "server/src/shared/mistCustomsDeclaration.ts"
 },
 {
  "type": "fulfillment.customs.items",
  "payload": "{ id: string }",
  "source": "server/src/shared/mistCustomsDeclaration.ts"
 },
 {
  "type": "fulfillment.customs.reviewReplacement",
  "payload": "{id:string;orderId:string;unitPrice:number;originalDeclarationNo:string;returnReference:string;taxHandling:string;basis:string;fileIds:string[]}",
  "source": "server/src/shared/mistClaimReplacement.ts"
 },
 {
  "type": "fulfillment.customs.save",
  "payload": "{ id?: string; shipmentId: string; declarationNo: string; broker: string; hsCode: string; origin: string; tradeMode: string; declaredAt: string; clearedAt: string; evidence: string; fileIds: string[]; note: string; status: FulfillmentCustoms['status']; channel?: 'general' | 'express'; }",
  "types": {
   "FulfillmentCustoms": "{ replacementReviews?:ReplacementExportReview[]; id: string; shipmentId: string; code: string; status: 'draft' | 'submitted' | 'cleared'; declarationNo: string; broker: string; hsCode: string; origin: string; tradeMode: string; declaredAt: string; clearedAt: string; evidence: string; fileIds: string[]; note: string; channel?: 'general' | 'express'; amendments?: Array<{ kind: 'amend' | 'withdraw' | 'attach'; reason: string; fileIds: string[]; at: string; actor: string; previousDeclaredAt?: string; previousClearedAt?: string }>; items?: CustomsDeclarationItem[]; itemsAt?: string; itemsBy?: string; packages?: number; netWeight?: number; grossWeight?: number; }",
   "ReplacementExportReview": "{schemaVersion:1;orderId:string;lineId:string;unitPrice:number;originalDeclarationNo:string;returnReference:string;taxHandling:string;basis:string;fileIds:string[];actorId:string;actor:string;at:string}",
   "CustomsDeclarationItem": "{ no: number; classificationId: string; lineKeys: string[]; styles: string[]; hsCode: string; declaredName: string; elements: string; quantity: number; unit: string; legalQty: number; legalUnit: string; secondQty: number | null; secondUnit: string; unitPrice: number; amount: number; currency: string; origin: string; destination: string; generated?: Partial<Pick<CustomsDeclarationItem, CustomsAdjustableField>>; adjusted?: { at: string; actor: string; reason: string; fields: CustomsAdjustableField[] } }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.documents.archiveExternal",
  "payload": "{ id: string; issuer: string; at: string; evidence: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.documents.bl",
  "payload": "{ id: string; blNo: string; kind: BillOfLadingKind; originals: number; siDocumentId?: string; confirmDraft?: string; release?: string }",
  "types": {
   "BillOfLadingKind": "'original' | 'telex' | 'seaway'"
  },
  "source": "server/src/shared/mistDocumentGeneration.ts"
 },
 {
  "type": "fulfillment.documents.generate",
  "payload": "{ shipmentId: string; type: OwnDocumentType; orderId?: string; dueDate?: string; externalRef?: string }",
  "types": {
   "OwnDocumentType": "typeof OWN_DOCUMENT_TYPES[number]"
  },
  "source": "server/src/shared/mistDocumentGeneration.ts"
 },
 {
  "type": "fulfillment.documents.issue",
  "payload": "{ id: string; sealId?: string; sealReason?: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.documents.save",
  "payload": "{ id?: string; baseDocumentId?: string; shipmentId: string; orderId: string; type: FulfillmentDocument['type']; number: string; externalRef?: string; title: string; dueDate: string; content: string; fileIds: string[]; }",
  "types": {
   "FulfillmentDocument": "{ receivableDueCondition?:ReceivableDueCondition; replacementDeclaredAmount?:number; id: string; familyId?: string; shipmentId: string; orderId: string; type: ShipmentDocumentType; number: string; externalRef?: string; version: number; generated?: GeneratedDocRecord[]; bl?: BillOfLadingDetails; title: string; dueDate: string; content: string; fileIds: string[]; status: 'draft' | 'issued' | 'void'; createdAt: string; issuedAt?: string; actor: string; invoiceId?: string; externalIssue?: { issuer: string; at: string; evidence: string; recordedBy: string }; financeRejection?: { reason: string; at: string; actor: string; invoiceId: string }; }",
   "ReceivableDueCondition": "DeliveryAcceptanceTerms|{kind:'letterOfCredit';terms:string}",
   "ShipmentDocumentType": "typeof DOCUMENT_TYPES[number]",
   "GeneratedDocRecord": "{ id: string; kind: string; number: string; fileId: string; fileName: string; sha256: string; bytes: number; templateVersion: number; snapshotFingerprint: string; snapshot: GeneratedDocSnapshot; generatedAt: string; generatedBy: string; sealUseId?: string }",
   "BillOfLadingDetails": "{ blNo: string; kind: BillOfLadingKind; originals: number; siDocumentId?: string; draftConfirmed?: { at: string; actor: string; evidence: string }; released?: { at: string; actor: string; evidence: string }; updatedAt: string; updatedBy: string; }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.documents.void",
  "payload": "{ id: string; reason: string; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.inventory.move",
  "payload": "{ id: string; targetProductionId?: string; /** Intermediate fabric processing contract receiving the goods (it has no production branch). */ targetPurchaseId?: string; kind: 'issue' | 'return' | 'move'; /** Omitted only for kind='move' to move the full available position. */ quantity?: number; location: string; person: string; note: string; issueId?: string; sourceLocation?: string; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.inventory.quarantine.dispose",
  "payload": "{ returnId: string; decision: 'release' | 'supplierReturn' | 'scrap'; evidence: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.inventory.quarantine.noRecovery",
  "payload": "{ returnId: string; evidence: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.inventory.quarantine.noRecovery.revoke",
  "payload": "{ returnId: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.inventory.quarantine.recovery",
  "payload": "{ returnId: string; amount: number; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.inventory.quarantine.recovery.revoke",
  "payload": "{ returnId: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.inventory.quarantine.request",
  "payload": "{ returnId: string; due: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.inventory.shipment.correct",
  "payload": "{ issueId: string; shipmentId: string; evidence: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.inventory.shipment.link",
  "payload": "{ issueId: string; shipmentId: string; evidence: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.inventory.shipment.unlink",
  "payload": "{ issueId: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.materials.confirm",
  "payload": "{ kind: 'issue' | 'direct'; id: string; evidence: string; acceptedQuantity?: number; rejectedQuantity?: number; expectedReceivingRevision?: number }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.materials.deliver",
  "payload": "{ id: string; targetProductionId?: string; targetPurchaseId?: string; quantity: number; rejected: number; location: string; date: string; evidence: string; fileIds: string[] }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.materials.issue",
  "payload": "{ id: string; targetProductionId?: string; targetPurchaseId?: string; quantity: number; location: string; person: string; note: string; sourceLocation?: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.amend",
  "payload": "{ id: string; quantity: number; price: number; due: string; reason: string; evidence: string; fileIds: string[] }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.amend.decide",
  "payload": "{ id: string; decision: 'approved' | 'rejected'; note: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.amend.withdraw",
  "payload": "{ id: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.confirm",
  "payload": "{ id: string; at: string; evidence: string; confirmedDue: string; fileIds: string[]; dueChangeReason?: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.decide",
  "payload": "{ id: string; decision: 'approved' | 'rejected'; note: string; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.document",
  "payload": "{ id: string; includeCustomerPo?: boolean }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.receive",
  "payload": "{ id: string; /** Warehouse receipt: the warehouse, and for fabric the dye lot, shade and roll list. */ warehouseId?: string; factoryTransferId?: string; dyeLot?: string; shade?: string; rolls?: StockRoll[]; targetProductionId?: string; /** Intermediate fabric processing contract receiving the goods (it has no production branch). */ targetPurchaseId?: string; quantity: number; rejected: number; destination: 'warehouse' | 'supplier'; location: string; date: string; evidence: string; fileIds: string[]; /** On-site contact for the incoming inspection task this receipt opens (IQC contracts only). */ contact?: string; }",
  "types": {
   "StockRoll": "{ roll: string; quantity: number; weightKg?: number }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.receive.reverse",
  "payload": "{ receiptId: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.rejectReceived",
  "payload": "{ receiptId: string; quantity: number; location: string; evidence: string; sourceLocation?: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.return",
  "payload": "{ receiptId: string; quantity: number; disposition: 'replace' | 'noReplace'; date: string; evidence: string; returnNo?: string; freight?: number; freightBy?: 'supplier' | 'us'; deduction?: number }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.return.reverse",
  "payload": "{ receiptId: string; returnId: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.save",
  "payload": "PurchaseInput",
  "types": {
   "PurchaseInput": "Pick<FulfillmentPurchase, 'orderId' | 'lineId' | 'kind' | 'materialKind' | 'stageTerms' | 'iqcRequired' | 'supplierId' | 'supplier' | 'description' | 'quantity' | 'unit' | 'price' | 'currency' | 'due' | 'terms' | 'destination' | 'note' | 'fileIds'>",
   "FulfillmentPurchase": "{ id: string; code: string; groupId?: string; groupCode?: string; orderId: string; lineId: string; kind: 'material' | 'finished' | 'processing'; materialKind?: MistMaterialKind; stageTerms?: FabricStageTerms; iqcRequired?: boolean; domain: 'garment' | 'fabric'; supplierId: string; supplier: string; description: string; quantity: number; unit: string; price: number; priceMasked?: boolean; currency: string; due: string; terms: string; destination: string; note: string; fileIds: string[]; state: 'draft' | 'pending' | 'approved' | 'rejected' | 'cancelled'; cancellation?: { at: string; actor: string; actorId?: string; reason: string; prepaid: number; prepayment?: 'refund' | 'transfer'; targetPurchaseId?: string; targetPurchaseCode?: string }; transferredTo?: { purchaseId: string; purchaseCode: string; supplierId: string; supplier: string; reason: string; at: string; actor: string }; transferredFrom?: { purchaseId: string; purchaseCode: string; supplierId: string; supplier: string; reason: string }; requesterId: string; createdBy: string; createdAt: string; submittedAt?: string; reviewerIds: string[]; configVersions: Record<string, number>; decision?: { actorId: string; actor: string; at: string; decision: 'approved' | 'rejected'; note: string; }; received: number; warehouseTransfers?: FulfillmentWarehouseTransfer[]; documents?: PurchaseDocumentRecord[]; revisionHistory?: FulfillmentPurchaseRevision[]; offlineSend?: { at: string; actor: string; evidence: string; fileIds: string[]; "
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.saveBatch",
  "payload": "{ kind: FulfillmentPurchase['kind']; materialKind?: MistMaterialKind; iqcRequired?: boolean; supplierId: string; supplier: string; currency: string; due: string; terms: string; destination: string; note: string; fileIds: string[]; items: Array<{ orderId: string; lineId: string; description: string; quantity: number; unit: string; price: number; stageTerms?: FabricStageTerms; note?: string; }>; }",
  "types": {
   "FulfillmentPurchase": "{ id: string; code: string; groupId?: string; groupCode?: string; orderId: string; lineId: string; kind: 'material' | 'finished' | 'processing'; materialKind?: MistMaterialKind; stageTerms?: FabricStageTerms; iqcRequired?: boolean; domain: 'garment' | 'fabric'; supplierId: string; supplier: string; description: string; quantity: number; unit: string; price: number; priceMasked?: boolean; currency: string; due: string; terms: string; destination: string; note: string; fileIds: string[]; state: 'draft' | 'pending' | 'approved' | 'rejected' | 'cancelled'; cancellation?: { at: string; actor: string; actorId?: string; reason: string; prepaid: number; prepayment?: 'refund' | 'transfer'; targetPurchaseId?: string; targetPurchaseCode?: string }; transferredTo?: { purchaseId: string; purchaseCode: string; supplierId: string; supplier: string; reason: string; at: string; actor: string }; transferredFrom?: { purchaseId: string; purchaseCode: string; supplierId: string; supplier: string; reason: string }; requesterId: string; createdBy: string; createdAt: string; submittedAt?: string; reviewerIds: string[]; configVersions: Record<string, number>; decision?: { actorId: string; actor: string; at: string; decision: 'approved' | 'rejected'; note: string; }; received: number; warehouseTransfers?: FulfillmentWarehouseTransfer[]; documents?: PurchaseDocumentRecord[]; revisionHistory?: FulfillmentPurchaseRevision[]; offlineSend?: { at: string; actor: string; evidence: string; fileIds: string[]; ",
   "MistMaterialKind": "'fabric' | 'greige' | 'trims' | 'packaging' | 'other'",
   "FabricStageTerms": "{ kgPerMetre?: number; lossPercent?: number; intermediate?: boolean; deliverToSupplierId?: string; deliverToSupplier?: string }",
   "FulfillmentWarehouseTransfer": "{ id: string; warehouseId: string; quantity: number; evidence: string; at: string; actor: string; actorId?: string; }",
   "PurchaseDocumentRecord": "{ id: string; purchaseId: string; revision: number; fileId: string; fileName: string; sha256: string; bytes: number; snapshotFingerprint: string; snapshot: PurchaseDocumentSnapshot; generatedAt: string; generatedBy: string }",
   "FulfillmentPurchaseRevision": "{ revision: number; submittedAt: string; requesterId: string; reviewerIds: string[]; configVersions: Record<string, number>; snapshot: Pick<FulfillmentPurchase, 'orderId' | 'lineId' | 'kind' | 'materialKind' | 'stageTerms' | 'iqcRequired' | 'supplierId' | 'supplier' | 'description' | 'quantity' | 'unit' | 'price' | 'currency' | 'due' | 'terms' | 'destination' | 'note' | 'fileIds'>; decision?: FulfillmentPurchase['decision']; }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.send",
  "payload": "{ id: string; at: string; evidence: string; fileIds: string[] }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.sendWarehouse",
  "payload": "{ id: string; quantity: number; warehouseId: string; evidence: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.submit",
  "payload": "{ id: string; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.procurement.withdraw",
  "payload": "{ id: string; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.production.acceptCompletion",
  "payload": "{ productionId: string; note: string; fileIds?: string[] }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.production.complete",
  "payload": "{ productionId: string; quantity: number; sizeQuantities: FulfillmentSizeQuantity[]; date: string; evidence: string; fileIds: string[] }",
  "types": {
   "FulfillmentSizeQuantity": "{ size: string; quantity: number }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.production.complete.reverse",
  "payload": "{ productionId: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.production.hold",
  "payload": "{ productionId: string; category: FulfillmentProductionHold['category']; reason: string }",
  "types": {
   "FulfillmentProductionHold": "{ at: string; actor: string; category: keyof typeof PRODUCTION_HOLD_CATEGORIES; reason: string }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.production.intake",
  "payload": "ProductionObservationInput",
  "types": {
   "ProductionObservationInput": "{ productionId: string; asOf: string; startedOn?: string; sourceName: string; evidence: string; fileIds: string[]; stage: keyof typeof OBSERVED_PRODUCTION_STAGES | null; percent: number | null; quantity: number | null; }"
  },
  "source": "server/src/shared/mistProductionIntake.ts"
 },
 {
  "type": "fulfillment.production.intake.decide",
  "payload": "{ id: string; decision: 'approved' | 'rejected'; note: string }",
  "source": "server/src/shared/mistProductionIntake.ts"
 },
 {
  "type": "fulfillment.production.observe",
  "payload": "ProductionObservationInput",
  "types": {
   "ProductionObservationInput": "{ productionId: string; asOf: string; startedOn?: string; sourceName: string; evidence: string; fileIds: string[]; stage: keyof typeof OBSERVED_PRODUCTION_STAGES | null; percent: number | null; quantity: number | null; }"
  },
  "source": "server/src/shared/mistProductionIntake.ts"
 },
 {
  "type": "fulfillment.production.plan",
  "payload": "{ productionId: string; sizes: FulfillmentSizeQuantity[] }",
  "types": {
   "FulfillmentSizeQuantity": "{ size: string; quantity: number }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.production.release",
  "payload": "{ productionId: string; note: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.production.resume",
  "payload": "{ productionId: string; note: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.qc.cancel",
  "payload": "{ id: string; reason?: string; sourceKind?: 'version' | 'orderLine'; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.qc.claim",
  "payload": "{ id: string; domain: 'garment' | 'fabric'; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.qc.concession.decide",
  "payload": "{ id: string; decision: 'approved' | 'rejected'; note: string }",
  "source": "server/src/shared/mistQcDisposition.ts"
 },
 {
  "type": "fulfillment.qc.confirm",
  "payload": "{ id: string; result: 'approved' | 'rejected'; note: string; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.qc.continue",
  "payload": "{ id: string; note: string; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.qc.dispose",
  "payload": "{ id: string; kind: QcDispositionKind; note: string; fileIds?: string[]; factory?: string; due?: string; scope?: string; customerEvidence?: string; purchaseId?: string; amount?: number }",
  "types": {
   "QcDispositionKind": "'rework' | 'concession' | 'chargeback'"
  },
  "source": "server/src/shared/mistQcDisposition.ts"
 },
 {
  "type": "fulfillment.qc.incoming.close",
  "payload": "{ id: string; evidence: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.qc.patrol",
  "payload": "{ productionId: string; location: string; contact: string; due: string; purpose: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.qc.report",
  "payload": "{ id: string; location?: string; domain: 'garment' | 'fabric'; result: MistQc['result']; report: string; opinion: string; measurements: NonNullable<MistQc['measurements']>; /** Development fabric facts, in their original measurement units. */ fabricMeasurements?: NonNullable<MistQc['fabricMeasurements']>; fileIds: string[]; reviewedAt: string; sizeChecks?: NonNullable<FulfillmentQcReport['sizeChecks']>; aql?: AqlInspection; fabricInspection?: FabricInspection; garmentChecks?: GarmentPackagingChecks; }",
  "types": {
   "MistQc": "{ result: 'pass' | 'conditional' | 'reject'; reviewer: string; reviewedAt: string; report: string; opinion: string; fabricMeasurements?:Array<{property:string;actual:number;unit:string}>; measurements?: Array<{ point: string; standard: number; actual: number; tolerance: number }>; appearanceDefects?: number; }",
   "FulfillmentQcReport": "{ id: string; location?: string; taskId: string; result: MistQc['result']; report: string; opinion: string; measurements: NonNullable<MistQc['measurements']>; fabricMeasurements?: NonNullable<MistQc['fabricMeasurements']>; fileIds: string[]; reviewer: string; reviewedAt: string; previousReportId?: string; scopeRevision?: number; sizeChecks?: Array<{ size: string; inspected: number; result: 'pass' | 'reject'; evidence: string }>; aql?: AqlInspection & { outcome: AqlOutcome }; fabricInspection?: FabricInspection & { outcome: FabricOutcome }; garmentChecks?: GarmentPackagingChecks; }",
   "AqlInspection": "{ lotSize: number; majorAql: AqlLevel; minorAql: AqlLevel; inspected: number; critical: number; major: number; minor: number; defects: string }",
   "AqlOutcome": "{ letter: string; major: AqlPlan; minor: AqlPlan; sampleSize: number; result: 'pass' | 'reject'; reasons: string[] }",
   "FabricInspection": "{ widthInches: number; limit: number; rolls: FabricRoll[]; lab: FabricLab }",
   "FabricOutcome": "{ totalYards: number; totalPoints: number; pointsPer100: number; rejectedRolls: string[]; result: 'pass' | 'reject'; reasons: string[] }",
   "GarmentPackagingChecks": "{ packaging?: GarmentCheckStatus; labelling?: GarmentCheckStatus; needleDetection?: GarmentCheckStatus; note?: string }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.qc.request",
  "payload": "{ source: Exclude<FulfillmentSource, { kind: 'manual'; }>; domain: 'garment' | 'fabric'; kind: 'sample' | 'production'; factory: string; location: string; contact: string; due: string; sampleId?: string; }",
  "types": {
   "FulfillmentSource": "{ kind: 'version'; devId: string; versionId: string; } | { kind: 'orderLine'; orderId: string; lineId: string; productionId?: string; } | { kind: 'manual'; description: string; }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.qc.reschedule",
  "payload": "{ id: string; domain: 'garment' | 'fabric'; due: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.qc.transfer",
  "payload": "{ id: string; domain: 'garment' | 'fabric'; assigneeId: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.samples.create",
  "payload": "SampleInput",
  "types": {
   "SampleInput": "Pick<FulfillmentSample, 'name' | 'category' | 'form' | 'unit' | 'quantity' | 'location' | 'size' | 'color' | 'fileIds' | 'note' | 'role' | 'shipmentId' | 'sizeQuantities'>&{source:FulfillmentSource;manualLinks?:ManualSampleLinks;shippingQuantityBasisKind?:'included'|'independent';shippingQuantityBasisEvidence?:string;shippingQuantityBasisSource?:string}",
   "FulfillmentSample": "{ manualLinks?:ManualSampleLinks; shippingQuantityBasis?:import('./mistShipmentSampleCustody').ShippingSampleQuantityBasis; shippingQuantityBasisHistory?:import('./mistShipmentSampleCustody').ShippingSampleQuantityBasis[]; id: string; code: string; name: string; category: string; form: string; unit: string; quantity: number; available: number; location: string; positions?: FulfillmentPosition[]; size: string; sizeQuantities?:FulfillmentSizeQuantity[]; color: string; source: FulfillmentSampleSource; incoming?:IncomingReceiptInfo; registeredById?: string; sourceSampleCode?: string; materialPlan?: string; role?: FulfillmentSampleRole; shipmentId?: string; qualityRevision?: number; fileIds: string[]; note: string; createdAt: string; }",
   "FulfillmentSource": "{ kind: 'version'; devId: string; versionId: string; } | { kind: 'orderLine'; orderId: string; lineId: string; productionId?: string; } | { kind: 'manual'; description: string; }",
   "ManualSampleLinks": "{archiveId?:string;productId?:string;customerId?:string;supplierId?:string}"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.samples.delete",
  "payload": "{ id: string; reason?: string; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.samples.edit",
  "payload": "{ manualLinks?:ManualSampleLinkEdit; id: string; location: string; note: string; fileIds: string[]; name?: string; form?: string; size?: string; color?: string; }",
  "types": {
   "ManualSampleLinkEdit": "{productId?:string|null;customerId?:string|null;supplierId?:string|null}"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.samples.move",
  "payload": "{ commercialSources?:CommercialSampleSourceSelection[]; id: string; kind: 'lend' | 'return' | 'send' | 'move' | 'scrap' | 'returnFactory'; sendPurpose?:SampleSendPurpose; trackingNo?: string; carrier?: string; destination?: string; fee?: { amount: number; currency: string }; quantity: number; person: string; /** Company borrower account; display name is resolved server-side. */ borrowerId?: string; location: string; note: string; loanId?: string; expectedReturn?: string; sourceLocation?: string; }",
  "types": {
   "CommercialSampleSourceSelection": "{stockId:string;location:string;quantity:number}",
   "SampleSendPurpose": "'confirmation'|'testing'|'rework'|'other'"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.samples.shippingBasis",
  "payload": "ShippingSampleBasisInput",
  "types": {
   "ShippingSampleBasisInput": "{id:string;kind:'included'|'independent';sourceSnapshot:ShippingSampleSourceSnapshot;evidence:string;independentSource?:string;fileIds:string[];reconcileDeparted?:boolean}",
   "ShippingSampleSourceSnapshot": "{ sampleId:string;shipmentId:string;orderId:string;lineId:string;productionId:string; quantity:number;unit:string;color:string;sizeQuantities:Array<{size:string;quantity:number}>; shipmentQuantity:number;commercialUnit:string; packing:Array<{id:string;carton:string;quantity:number;color:string;assortment:Array<{color:string;size:string;quantity:number}>}>; }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.samples.sync",
  "payload": "Record<string",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.accept",
  "payload": "{ id: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.arrive",
  "payload": "{ id: string; at: string; evidence: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.arrive.reverse",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.cancel",
  "payload": "{ id: string; reason: string; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.deliver",
  "payload": "{ id: string; at: string; receiver: string; evidence: string; fileIds: string[] }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.deliver.reverse",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.depart",
  "payload": "{ id: string; at: string; evidence: string; fileIds: string[]; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.factoryHandover",
  "payload": "{ id: string; at: string; evidence: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.factoryHandover.reverse",
  "payload": "{ id: string; evidence: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.pack",
  "payload": "{ id: string; lines: Array<Omit<FulfillmentPacking, 'id' | 'shipmentId'>>; packingDetailVersion?:2; packingColorVersion?:1; supplementEvidence?:string; }",
  "types": {
   "FulfillmentPacking": "{ assortment?: PackingSku[]; fabricColor?: string; id: string; shipmentId: string; lineId: string; productionId?: string; carton: string; quantity: number; netWeight: number; grossWeight: number; volume: number; note: string; }",
   "PackingSku": "{color:string;size:string;quantity:number}"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.ready",
  "payload": "{ id: string; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.return",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.save",
  "payload": "ShipmentInput",
  "types": {
   "ShipmentInput": "{packingDetailVersion?:2;packingColorVersion?:1;handoff?:{scope:true;terms:true;payment:true};shippingPlanId?:string} & Pick<FulfillmentShipment, 'consignee' | 'mode' | 'portOfLoading' | 'portOfDischarge' | 'incoterm' | 'plannedDate' | 'booking' | 'lines' | 'note' | 'fileIds'>",
   "FulfillmentShipment": "{ handoff?: ShipmentHandoff; accepted?: ShipmentAcceptance; returned?: ShipmentReturn; returnHistory?: ShipmentReturn[]; factoryHandover?: ShipmentFactoryHandover; factoryHandoverHistory?: Array<ShipmentFactoryHandover & { reversed: { at: string; actor: string; actorId?: string; evidence: string } }>; warehouseIssues?: ShipmentWarehouseIssue[]; hiddenCount?: number; packingDetailVersion?: 2; packingColorVersion?: 1; packingDetailEvidence?: {at:string;actor:string;evidence:string;documentIds:string[]}; shippingPlanId?: string; id: string; code: string; customerId: string; customer: string; domain: 'garment' | 'fabric'; tradeScope?: 'export' | 'domestic'; consignee: string; mode: 'sea' | 'air' | 'land' | 'domestic'; portOfLoading: string; portOfDischarge: string; incoterm: string; plannedDate: string; booking: string; lines: ShipmentLine[]; note: string; fileIds: string[]; state: 'preparing' | 'ready' | 'departed' | 'cancelled'; requestedBy: string; requesterId: string; createdAt: string; documentsSentAt?: string; documentDispatches?: Array<{ id: string; at: string; actor: string; documentIds: string[]; channel?: string; recipient?: string; evidence?: string }>; departedAt?: string; departureEvidence?: string; cancelReason?: string; transport?: ShipmentTransport; bookingChanges?: Array<{ from: string; to: string; reason: string; fee?: { amount: number; currency: string }; at: string; actor: string }>; arrival?: { at: string; evidence: string; actor: string }; reversedArrivals?:"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.sent",
  "payload": "{ id: string; at: string; channel?: string; recipient?: string; evidence?: string; }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.sourceTerms",
  "payload": "FulfillmentShippingTerms",
  "types": {
   "FulfillmentShippingTerms": "{ orderId: string; consignee: string; consigneePerShipment?: boolean; partialAllowed: boolean; partialScope?: 'line' | 'order'; mode: 'sea' | 'air' | 'land' | 'domestic'; confirmedAt: string; evidence: string; }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.updateTransport",
  "payload": "{ id: string; booking: string; plannedDate: string; note: string; transport?: ShipmentTransport; changeFee?: { amount: number; currency: string } }",
  "types": {
   "ShipmentTransport": "{ vessel?: string; voyage?: string; forwarder?: string; forwarderRelationId?: string; etd?: string; eta?: string; cutoff?: string; containers?: Array<{ type: string; number: string; seal: string }>; mainMark?: string; sideMark?: string; }"
  },
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.warehouseIssue",
  "payload": "{ id: string; stockId: string; evidence: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shipments.warehouseIssue.reverse",
  "payload": "{ id: string; stockId: string; evidence: string }",
  "source": "server/src/shared/mistFulfillment.ts"
 },
 {
  "type": "fulfillment.shippingPlans.cancel",
  "payload": "{ id: string; reason?: string; }",
  "source": "server/src/shared/mistShippingPlan.ts"
 },
 {
  "type": "fulfillment.shippingPlans.save",
  "payload": "{ id?: string; targetDate: string; consignee?: string; portOfDischarge?: string; mode?: 'sea' | 'air'; lines: ShippingPlanLine[]; note?: string; }",
  "types": {
   "ShippingPlanLine": "{ orderId: string; lineId: string; productionId?: string; quantity: number; note?: string; }"
  },
  "source": "server/src/shared/mistShippingPlan.ts"
 },
 {
  "type": "fulfillment.stock.count",
  "payload": "{ warehouseId?: string; lines: StockCountLine[]; note: string }",
  "types": {
   "StockCountLine": "{ stockId: string; location: string; counted: number }"
  },
  "source": "server/src/shared/mistStockOperations.ts"
 },
 {
  "type": "fulfillment.stock.count.decide",
  "payload": "{ id: string; decision: 'approved' | 'rejected'; note: string }",
  "source": "server/src/shared/mistStockOperations.ts"
 },
 {
  "type": "fulfillment.stock.receiveOther",
  "payload": "{ orderId: string; lineId: string; reason: OtherReceiptReason; source: string; name: string; unit: string; quantity: number; warehouseId?: string; location: string; evidence: string; unitCost?: number; currency?: string; dyeLot?: string; shade?: string; rolls?: StockRoll[] }",
  "types": {
   "OtherReceiptReason": "keyof typeof OTHER_RECEIPT_REASONS",
   "StockRoll": "{ roll: string; quantity: number; weightKg?: number }"
  },
  "source": "server/src/shared/mistStockOperations.ts"
 },
 {
  "type": "fulfillment.stock.release",
  "payload": "{ stockId: string; reservationId: string; reason: string }",
  "source": "server/src/shared/mistStockOperations.ts"
 },
 {
  "type": "fulfillment.stock.reserve",
  "payload": "{ stockId: string; orderId: string; lineId: string; quantity: number; purpose: string }",
  "source": "server/src/shared/mistStockOperations.ts"
 },
 {
  "type": "fulfillment.stock.transfer",
  "payload": "{ stockId: string; quantity: number; sourceLocation?: string; toWarehouseId: string; toLocation: string; carrier: string; note: string }",
  "source": "server/src/shared/mistStockOperations.ts"
 },
 {
  "type": "fulfillment.stock.transfer.receive",
  "payload": "{ id: string; note: string }",
  "source": "server/src/shared/mistStockOperations.ts"
 },
 {
  "type": "funding.assign",
  "payload": "{id?:string;receiptId:string;customerId:string;orderId?:string|null;amount:number;note:string}",
  "source": "server/src/shared/mistOrderFunding.ts"
 },
 {
  "type": "funding.release",
  "payload": "{id:string;note:string}",
  "source": "server/src/shared/mistOrderFunding.ts"
 },
 {
  "type": "fxrate.period.save",
  "payload": "{ month: string; currency: string; rate: string; source: string }",
  "source": "server/src/shared/mistFxRates.ts"
 },
 {
  "type": "fxrate.period.void",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistFxRates.ts"
 },
 {
  "type": "fxrate.reval.post",
  "payload": "{ month: string; note?: string }",
  "source": "server/src/shared/mistFxRates.ts"
 },
 {
  "type": "fxrate.reval.void",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistFxRates.ts"
 },
 {
  "type": "handover.account",
  "payload": "{ fromUserId: string; toUserId: string; reason: string }",
  "source": "server/src/shared/mistHandover.ts"
 },
 {
  "type": "handover.customer",
  "payload": "{ customerId: string; toUserId: string; reason: string; orderIds?: string[]; opportunityIds?: string[] }",
  "source": "server/src/shared/mistHandover.ts"
 },
 {
  "type": "lc.amend",
  "payload": "{ id: string; date: string; changes: Partial<Record<LcAmendField, unknown>>; note?: string }",
  "types": {
   "LcAmendField": "'amount' | 'tolerancePct' | 'latestShipmentDate' | 'expiryDate' | 'presentationDays' | 'partialShipment' | 'transhipment' | 'documentsRequired'"
  },
  "source": "server/src/shared/mistLetterOfCredit.ts"
 },
 {
  "type": "lc.cancel",
  "payload": "{ id: string; date: string; reason: string }",
  "source": "server/src/shared/mistLetterOfCredit.ts"
 },
 {
  "type": "lc.discrepancy.action",
  "payload": "{ id: string; presentationId: string; kind: 'waiverRequested' | 'corrected' | 'collection'; date: string; note: string }",
  "source": "server/src/shared/mistLetterOfCredit.ts"
 },
 {
  "type": "lc.files",
  "payload": "{ id: string; fileIds: string[] }",
  "source": "server/src/shared/mistLetterOfCredit.ts"
 },
 {
  "type": "lc.present",
  "payload": "{ id: string; shipmentId: string; shipmentDate: string; presentedAt: string; amount: string | number; documents: string; discrepancies?: string }",
  "source": "server/src/shared/mistLetterOfCredit.ts"
 },
 {
  "type": "lc.presentation.result",
  "payload": "{ id: string; presentationId: string; result: Exclude<LcPresentationResult, 'pending'>; date: string; note?: string; discrepancies?: string; honouredAmount?: string | number }",
  "types": {
   "LcPresentationResult": "'pending' | 'complying' | 'discrepant' | 'honoured' | 'refused'"
  },
  "source": "server/src/shared/mistLetterOfCredit.ts"
 },
 {
  "type": "lc.receipt.link",
  "payload": "{ id: string; presentationId: string; receiptId: string }",
  "source": "server/src/shared/mistLetterOfCredit.ts"
 },
 {
  "type": "lc.save",
  "payload": "{ input: LcInput }",
  "types": {
   "LcInput": "{ lcNo: string; orderIds: string[]; issuingBank: string; advisingBank?: string; confirmed?: boolean; availableBy: LcAvailableBy; usanceDays?: number; currency: string; amount: string | number; tolerancePct?: string | number; issueDate: string; latestShipmentDate: string; expiryDate: string; expiryPlace?: string; presentationDays?: string | number; partialShipment?: boolean; transhipment?: boolean; documentsRequired?: string; note?: string; fileIds?: string[] }",
   "LcAvailableBy": "'sight' | 'usance'"
  },
  "source": "server/src/shared/mistLetterOfCredit.ts"
 },
 {
  "type": "market.attachment.set",
  "payload": "{kind:'product'|'supplier'|'relation'|'season'|'trend'|'show'|'campaign'|'lead'|'showLead'|'quotation'|'lookbook';id:string;fileIds:string[]}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.campaign.save",
  "payload": "{id?:string;input:Omit<Input<MarketCampaign>,'code'>}",
  "types": {
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "MarketCampaign": "RecordBase & { code:string; name:string; type:string; seasonId:string; showId:string; startDate:string; endDate:string; target:string; budget:string; actualCost:string; currency:string; status:'Draft'|'Active'|'Paused'|'Completed'|'Cancelled'; owner:string; productIds:string[] }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.campaign.status",
  "payload": "{id:string;status:MarketCampaign['status']}",
  "types": {
   "MarketCampaign": "RecordBase & { code:string; name:string; type:string; seasonId:string; showId:string; startDate:string; endDate:string; target:string; budget:string; actualCost:string; currency:string; status:'Draft'|'Active'|'Paused'|'Completed'|'Cancelled'; owner:string; productIds:string[] }",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.contact.delete",
  "payload": "{kind:'customer'|'supplier'|'relation';parentId:string;id:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.contact.save",
  "payload": "{kind:'customer'|'supplier'|'relation';parentId:string;id?:string;name:string;role:string;email:string;phone:string;primary:boolean}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.customer.create",
  "payload": "{input:Omit<MistCustomer,'id'|'code'|'owner'|'creditLimit'>&{code?:string;creditLimit?:number}}",
  "types": {
   "MistCustomer": "{ id: string; name: string; code: string; country: string; city: string; industry: string; owner: string; ownerId: string; grade: string; currency: string; terms: string; incoterm: string; categories: string; creditLimit: number; since: string }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.customer.update",
  "payload": "{id:string;patch:Partial<Omit<MistCustomer,'id'|'code'|'owner'>>}",
  "types": {
   "MistCustomer": "{ id: string; name: string; code: string; country: string; city: string; industry: string; owner: string; ownerId: string; grade: string; currency: string; terms: string; incoterm: string; categories: string; creditLimit: number; since: string }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.import",
  "payload": "{kind:MistImportKind;rows:MistImportRow[]}",
  "types": {
   "MistImportKind": "'customer' | 'supplier' | 'product' | 'openingReceivable' | 'openingPayable'",
   "MistImportRow": "Record<string, string>"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.lead.convertToCrm",
  "payload": "{id:string;customerId?:string;opportunity?:{title:string;domain:'garment'|'fabric';amount:string;currency:string;expectedDate:string}|null}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.lead.save",
  "payload": "{id?:string;input:Omit<Input<MarketLead>,'convertedAt'|'communication'|'followUps'>}",
  "types": {
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "MarketLead": "RecordBase & { ownerId?:string; owner?:string; name:string; company:string; email:string; phone:string; demand:string; source:'campaign'|'show'; parentId:string; customerId:string; status:'New'|'Contacted'|'Qualified'|'Following'|'Converted'|'Lost'; followUpDate:string; estimatedValue:string; actualValue:string; currency:string; convertedAt:string|null; opportunityId?:string; communication?:{actor:string;actorId?:string;at:string}; followUps?:Array<{at:string;actor:string;actorId?:string;status:string;note:string}> }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.lead.transition",
  "payload": "{id:string;status:MarketLead['status'];customerId?:string;actualValue?:string;note:string;followUpDate?:string}",
  "types": {
   "MarketLead": "RecordBase & { ownerId?:string; owner?:string; name:string; company:string; email:string; phone:string; demand:string; source:'campaign'|'show'; parentId:string; customerId:string; status:'New'|'Contacted'|'Qualified'|'Following'|'Converted'|'Lost'; followUpDate:string; estimatedValue:string; actualValue:string; currency:string; convertedAt:string|null; opportunityId?:string; communication?:{actor:string;actorId?:string;at:string}; followUps?:Array<{at:string;actor:string;actorId?:string;status:string;note:string}> }",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.lookbook.document",
  "payload": "{ id: string }",
  "source": "server/src/shared/mistDocumentGeneration.ts"
 },
 {
  "type": "market.lookbook.save",
  "payload": "{id?:string;input:Omit<Input<MarketLookbook>,'preparedAt'|'snapshots'|'documents'|'currentDocumentId'>}",
  "types": {
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "MarketLookbook": "RecordBase & { name:string; customerId:string; productIds:string[]; status:'Draft'|'Prepared'|'Archived'; preparedAt:string|null; snapshots:LookbookSnapshot[]; documents?:GeneratedDocRecord[]; currentDocumentId?:string }",
   "LookbookSnapshot": "{id:string;sku:string;name:string;specification:string;customerCode?:string;composition?:string;color?:string;imageFileId?:string}",
   "GeneratedDocRecord": "{ id: string; kind: string; number: string; fileId: string; fileName: string; sha256: string; bytes: number; templateVersion: number; snapshotFingerprint: string; snapshot: GeneratedDocSnapshot; generatedAt: string; generatedBy: string; sealUseId?: string }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.lookbook.status",
  "payload": "{id:string;status:MarketLookbook['status']}",
  "types": {
   "MarketLookbook": "RecordBase & { name:string; customerId:string; productIds:string[]; status:'Draft'|'Prepared'|'Archived'; preparedAt:string|null; snapshots:LookbookSnapshot[]; documents?:GeneratedDocRecord[]; currentDocumentId?:string }",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "LookbookSnapshot": "{id:string;sku:string;name:string;specification:string;customerCode?:string;composition?:string;color?:string;imageFileId?:string}",
   "GeneratedDocRecord": "{ id: string; kind: string; number: string; fileId: string; fileName: string; sha256: string; bytes: number; templateVersion: number; snapshotFingerprint: string; snapshot: GeneratedDocSnapshot; generatedAt: string; generatedBy: string; sealUseId?: string }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.marginFloor.set",
  "payload": "{family:'fabric'|'garment';minMarginPercent:string;effectiveFrom:string;reason:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.product.fromVersion",
  "payload": "{devId:string;versionId:string;sku:string;name?:string;supplierId?:string;supplierCode?:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.product.save",
  "payload": "{id?:string;input:Omit<Input<MarketProduct>,'supplierMasked'>}",
  "types": {
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "MarketProduct": "RecordBase & { materialUses?:GarmentMaterialUse[]; trimProfile?:TrimCatalogProfile; sku:string; name:string; nameEn?:string; category:'garment'|'fabric'|'trimming'; status:'active'|'archived'; season:string; supplierId:string; supplierCode:string; supplierMasked?:boolean; composition:string; specification:string; color:string; unit:string; cost:string; costMasked?:boolean; hasApprovedCost?:boolean; currency:string; sourceDevId:string; sourceVersionId:string; specs?:Record<string,string>; customerCodes?:Array<{customerId:string;code:string}>; refPrice?:string; sources?:ProductSource[]; priceHistory?:ProductPriceChange[] }",
   "GarmentMaterialUse": "MaterialUseDetails & {id:string;nature:MaterialNature;catalog:FrozenTrimCatalog;offer?:FrozenTrimOffer;trimTaskId?:string;selectedAt:string;selectedBy:string}",
   "TrimCatalogProfile": "{category:TrimmingCategory;manufacturerRelationId?:string;parameters:TrimmingCategoryParameters}",
   "ProductSource": "{quoteTerms?:TrimQuoteTerms;supplierId:string;supplierCode:string; supplierMasked?:boolean;price:string; priceMasked?:boolean;currency:string;moq:string;leadDays:number;note:string;updatedAt:string;updatedBy:string}",
   "ProductPriceChange": "{previousTerms?:TrimQuoteTerms;newTerms?:TrimQuoteTerms;supplierId:string; supplierMasked?:boolean;from:string;to:string;currency:string;at:string;actor:string;note:string}"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.product.source.remove",
  "payload": "{productId:string;supplierId:string;reason:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.product.source.save",
  "payload": "{quoteTerms?:TrimQuoteTerms|null;productId:string;supplierId:string;supplierCode?:string;price:string;currency:string;moq?:string;leadDays?:number;note?:string}",
  "types": {
   "TrimQuoteTerms": "{date:string;unit:string;moqUnit?:string;conditions?:string;fileIds:string[]}"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.product.status",
  "payload": "{id:string;status:MarketProduct['status']}",
  "types": {
   "MarketProduct": "RecordBase & { materialUses?:GarmentMaterialUse[]; trimProfile?:TrimCatalogProfile; sku:string; name:string; nameEn?:string; category:'garment'|'fabric'|'trimming'; status:'active'|'archived'; season:string; supplierId:string; supplierCode:string; supplierMasked?:boolean; composition:string; specification:string; color:string; unit:string; cost:string; costMasked?:boolean; hasApprovedCost?:boolean; currency:string; sourceDevId:string; sourceVersionId:string; specs?:Record<string,string>; customerCodes?:Array<{customerId:string;code:string}>; refPrice?:string; sources?:ProductSource[]; priceHistory?:ProductPriceChange[] }",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "GarmentMaterialUse": "MaterialUseDetails & {id:string;nature:MaterialNature;catalog:FrozenTrimCatalog;offer?:FrozenTrimOffer;trimTaskId?:string;selectedAt:string;selectedBy:string}",
   "TrimCatalogProfile": "{category:TrimmingCategory;manufacturerRelationId?:string;parameters:TrimmingCategoryParameters}",
   "ProductSource": "{quoteTerms?:TrimQuoteTerms;supplierId:string;supplierCode:string; supplierMasked?:boolean;price:string; priceMasked?:boolean;currency:string;moq:string;leadDays:number;note:string;updatedAt:string;updatedBy:string}",
   "ProductPriceChange": "{previousTerms?:TrimQuoteTerms;newTerms?:TrimQuoteTerms;supplierId:string; supplierMasked?:boolean;from:string;to:string;currency:string;at:string;actor:string;note:string}"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.product.trimProfile.save",
  "payload": "TrimProfileInput",
  "types": {
   "TrimProfileInput": "{productId:string;category:TrimmingCategory;manufacturerRelationId?:string|null;parameters:TrimmingCategoryParameters}"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.quotation.convert",
  "payload": "{id:string;type:'garment'|'fabric';due:string;ownerId:string;/** BB-QUO-5 本次转单的条目；缺省为全部未处理条目（兼容旧调用）。 */lineIds?:string[];season?:string;tradeScope?:'export'|'domestic';poNumber?:string;confirmationFileIds?:string[];confirmationEmailIds?:string[]}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.quotation.costing.save",
  "payload": "{quotationId:string;lineId:string;expectedTarget:string;input:QuoteCostInput;applyPrice:boolean;historyReference?:QuoteHistoryReference}",
  "types": {
   "QuoteCostInput": "{ conversion?: { currency: string; unit: string; rate: string; unitFactor: string; basis: string }; allocationQuantity?: string; mode: \"supplier\" | \"breakdown\"; currency: string; unit: string; sourceSpecification: string; supplierId: string; supplierPrice: string; sourceDate: string; sourceValidUntil: string; sourceTerms: string; basis: string; fileIds: string[]; components: QuoteCostComponent[]; method: \"markup\" | \"margin\"; targetPercent: string; strategyBasis: string; proposedPrice: string; }",
   "QuoteCostComponent": "{ scope?: \"per_unit\" | \"per_line\"; lineOnlyConfirmed?: boolean; kind: QuoteCostKind; description: string; quantity: string; unit: string; lossPercent: string; unitPrice: string; basis: string; outsideSupplierPrice: boolean; }",
   "QuoteHistoryReference": "{ quotationId: string; lineId: string; expectedSource: string; reason: string; confirmed: boolean; }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.quotation.decide",
  "payload": "{id:string;decision:'approved'|'rejected';note:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.quotation.document",
  "payload": "{id:string;draft:boolean}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.quotation.feedback.add",
  "payload": "{quotationId:string;expectedTarget:string;input:QuoteFeedbackInput}",
  "types": {
   "QuoteFeedbackInput": "{ kind: QuoteFeedbackKind; receivedOn: string; channel: string; contact: string; evidence: string; reasonOrigin: \"customer\" | \"business\" | \"unknown\"; reasons: QuoteFeedbackReason[]; reasonDetail: string; nextAction: string; followUpOn: string; requestedTerms: string; lines: Array<{ lineId: string; price: string; quantity: string; conditions: string; }>; fileIds: string[]; correctionOfId: string; correctionReason: string; }",
   "QuoteFeedbackKind": "keyof typeof QUOTE_FEEDBACK_KINDS",
   "QuoteFeedbackReason": "keyof typeof QUOTE_FEEDBACK_REASONS"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.quotation.save",
  "payload": "{id?:string;input:Omit<Input<MarketQuotation>,'documents'|'code'|'total'|'deliveryEvidence'|'responseEvidence'|'approval'|'convertedOrderId'|'lines'|'revision'|'rootId'|'previousId'|'costingSnapshots'|'feedback'>&{lines:Array<Omit<MarketQuoteLine,'id'|'amount'|'pricingTrialId'>&{id?:string}>;/** 仅新建时：基于此报价建立新版本（续期或改价）。 */previousId?:string}}",
  "types": {
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "MarketQuotation": "RecordBase & { code:string; customerId:string; currency:string; season:string; validUntil:string; deliveryTerms:string; paymentTerms:string; status:'Draft'|'Sent'|'Accepted'|'Rejected'|'Expired'|'Voided'; lines:MarketQuoteLine[]; total:string; deliveryEvidence:string; responseEvidence:string; approval:MarketQuoteApproval|null; approvalHistory?:MarketQuoteApproval[]; requiresApproval?:boolean; costMasked?:boolean; convertedOrderId:string|null; fxRate?:string; revision?:number; rootId?:string; previousId?:string;costingSnapshots?:QuoteCostSnapshot[];feedback?:QuoteFeedbackRecord[]; documents?:QuoteDocumentRecord[] }",
   "MarketQuoteLine": "{ id:string; productId:string; sourceDevId:string; sourceVersionId:string; name:string; style:string; specification:string; qty:string; unit:string; price:string; cost:string; costMasked?:boolean; amount:string; costBasis?:'product'|'unverified'; pricingTrialId?:string; specs?:QuoteLineSpecs; marginFloor?:FrozenMarginFloor; family?:QuoteFamily|null; conversion?:QuoteLineConversion; skipped?:QuoteLineSkip }",
   "MarketQuoteApproval": "{ id:string; requesterId:string; reviewerId:string; reviewerIds?:string[]; status:'pending'|'approved'|'rejected'; submittedAt:string; decidedAt?:string; decidedBy?:string; decidedByName?:string; note?:string; details:Array<{label:string;value:string}>; fileIds:string[]; costingRefs?:Array<{lineId:string;snapshotId:string;modelVersion:string}>; pricingTrialRefs?:Array<{lineId:string;trialId:string;position:number;unit:string}> }",
   "QuoteCostSnapshot": "{ historyEvidence?: import(\"./mistQuotationHistoryEvidence\").QuoteHistoryEvidence; id: string; quotationId: string; lineId: string; modelVersion: string; createdAt: string; actorId: string; actor: string; input: QuoteCostInput; result: QuoteCostResult; appliedPrice: boolean; target: { customerId: string; quoteCode: string; currency: string; deliveryTerms: string; paymentTerms: string; validUntil: string; line: MarketQuoteLine; }; supplier: { id: string; name: string; code: string } | null; files: Array<{ id: string; name: string; createdAt: string; size: number }>; }",
   "QuoteFeedbackRecord": "{ id: string; quotationId: string; createdAt: string; actorId: string; actor: string; input: QuoteFeedbackInput; target: { code: string; revision: number; customerId: string; customerName: string; status: MarketQuotation[\"status\"]; convertedOrderId: string | null; currency: string; total: string; validUntil: string; deliveryTerms: string; paymentTerms: string; lines: MarketQuoteLine[]; costingSnapshotIds: string[]; }; files: Array<{ id: string; name: string; size: number; createdAt: string }>; }",
   "QuoteDocumentRecord": "{ id: string; quotationId: string; revision: number; draft: boolean; fileId: string; fileName: string; sha256: string; bytes: number; templateVersion: number; snapshotFingerprint: string; snapshot: QuoteDocumentSnapshot; generatedAt: string; generatedBy: string; generatedById: string }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.quotation.skipLines",
  "payload": "{id:string;lineIds:string[];reason:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.quotation.status",
  "payload": "{id:string;status:MarketQuotation['status'];evidence:string;/** ord22：客户只接受部分条目时列出接受的条目，其余标记不再转。 */acceptLineIds?:string[]}",
  "types": {
   "MarketQuotation": "RecordBase & { code:string; customerId:string; currency:string; season:string; validUntil:string; deliveryTerms:string; paymentTerms:string; status:'Draft'|'Sent'|'Accepted'|'Rejected'|'Expired'|'Voided'; lines:MarketQuoteLine[]; total:string; deliveryEvidence:string; responseEvidence:string; approval:MarketQuoteApproval|null; approvalHistory?:MarketQuoteApproval[]; requiresApproval?:boolean; costMasked?:boolean; convertedOrderId:string|null; fxRate?:string; revision?:number; rootId?:string; previousId?:string;costingSnapshots?:QuoteCostSnapshot[];feedback?:QuoteFeedbackRecord[]; documents?:QuoteDocumentRecord[] }",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "MarketQuoteLine": "{ id:string; productId:string; sourceDevId:string; sourceVersionId:string; name:string; style:string; specification:string; qty:string; unit:string; price:string; cost:string; costMasked?:boolean; amount:string; costBasis?:'product'|'unverified'; pricingTrialId?:string; specs?:QuoteLineSpecs; marginFloor?:FrozenMarginFloor; family?:QuoteFamily|null; conversion?:QuoteLineConversion; skipped?:QuoteLineSkip }",
   "MarketQuoteApproval": "{ id:string; requesterId:string; reviewerId:string; reviewerIds?:string[]; status:'pending'|'approved'|'rejected'; submittedAt:string; decidedAt?:string; decidedBy?:string; decidedByName?:string; note?:string; details:Array<{label:string;value:string}>; fileIds:string[]; costingRefs?:Array<{lineId:string;snapshotId:string;modelVersion:string}>; pricingTrialRefs?:Array<{lineId:string;trialId:string;position:number;unit:string}> }",
   "QuoteCostSnapshot": "{ historyEvidence?: import(\"./mistQuotationHistoryEvidence\").QuoteHistoryEvidence; id: string; quotationId: string; lineId: string; modelVersion: string; createdAt: string; actorId: string; actor: string; input: QuoteCostInput; result: QuoteCostResult; appliedPrice: boolean; target: { customerId: string; quoteCode: string; currency: string; deliveryTerms: string; paymentTerms: string; validUntil: string; line: MarketQuoteLine; }; supplier: { id: string; name: string; code: string } | null; files: Array<{ id: string; name: string; createdAt: string; size: number }>; }",
   "QuoteFeedbackRecord": "{ id: string; quotationId: string; createdAt: string; actorId: string; actor: string; input: QuoteFeedbackInput; target: { code: string; revision: number; customerId: string; customerName: string; status: MarketQuotation[\"status\"]; convertedOrderId: string | null; currency: string; total: string; validUntil: string; deliveryTerms: string; paymentTerms: string; lines: MarketQuoteLine[]; costingSnapshotIds: string[]; }; files: Array<{ id: string; name: string; size: number; createdAt: string }>; }",
   "QuoteDocumentRecord": "{ id: string; quotationId: string; revision: number; draft: boolean; fileId: string; fileName: string; sha256: string; bytes: number; templateVersion: number; snapshotFingerprint: string; snapshot: QuoteDocumentSnapshot; generatedAt: string; generatedBy: string; generatedById: string }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.quotation.submit",
  "payload": "{id:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.quotation.void",
  "payload": "{id:string;reason:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.relation.hold",
  "payload": "{id:string;frozen:boolean;reason:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.relation.linkCustomer",
  "payload": "{id:string;customerId:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.relation.linkSupplier",
  "payload": "{id:string;supplierId:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.relation.save",
  "payload": "{id?:string;input:Omit<Input<MarketRelation>,'contacts'|'hold'|'holdHistory'|'holdHistoryKeys'|'supplierRelationSource'|'screenings'|'mergedRelationIds'>}",
  "types": {
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "MarketRelation": "RecordBase & { screenings?:RelationScreening[]; name:string; category:'Customer'|'Supplier'|'Agent'|'Partner'|'Government'|'Internal'|'Other'; customerId:string; supplierId:string; country:string; address:string; aliases:string[]; status:'active'|'archived'; hold?:{reason:string;at:string;actor:string}|null; holdHistory?:RelationHoldChange[]; holdHistoryKeys?:string[]; supplierRelationSource?:SupplierRelationSource; mergedRelationIds?:string[]; contacts:Array<{id:string;name:string;role:string;email:string;phone:string;primary:boolean}> }",
   "RelationScreening": "{ id:string; kind:'sanctions'|'export_control'|'annual'|'other'; result:'clear'|'hit'|'review'; basis:string; screenedOn:string; nextReview:string; fileIds:string[]; at:string; actor:string }",
   "RelationHoldChange": "{action:'freeze'|'release';reason:string;at:string;actor:string}",
   "SupplierRelationSource": "{ supplierId:string;supplierName:string; relation:Pick<RecordBase,'id'|'createdAt'|'fileIds'|'note'>&{aliases:string[];status:'active'|'archived';screenings?:RelationScreening[];holdHistory?:RelationHoldChange[];holdHistoryKeys?:string[];mergedRelationIds?:string[]}; customerAliases:string[];customerFileIds:string[];customerScreeningIds:string[];combinedHoldHistoryKeys:string[]; }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.relation.screening",
  "payload": "{id:string;kind:RelationScreening['kind'];result:RelationScreening['result'];basis:string;screenedOn:string;nextReview:string;fileIds?:string[]}",
  "types": {
   "RelationScreening": "{ id:string; kind:'sanctions'|'export_control'|'annual'|'other'; result:'clear'|'hit'|'review'; basis:string; screenedOn:string; nextReview:string; fileIds:string[]; at:string; actor:string }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.relation.status",
  "payload": "{id:string;status:MarketRelation['status']}",
  "types": {
   "MarketRelation": "RecordBase & { screenings?:RelationScreening[]; name:string; category:'Customer'|'Supplier'|'Agent'|'Partner'|'Government'|'Internal'|'Other'; customerId:string; supplierId:string; country:string; address:string; aliases:string[]; status:'active'|'archived'; hold?:{reason:string;at:string;actor:string}|null; holdHistory?:RelationHoldChange[]; holdHistoryKeys?:string[]; supplierRelationSource?:SupplierRelationSource; mergedRelationIds?:string[]; contacts:Array<{id:string;name:string;role:string;email:string;phone:string;primary:boolean}> }",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "RelationScreening": "{ id:string; kind:'sanctions'|'export_control'|'annual'|'other'; result:'clear'|'hit'|'review'; basis:string; screenedOn:string; nextReview:string; fileIds:string[]; at:string; actor:string }",
   "RelationHoldChange": "{action:'freeze'|'release';reason:string;at:string;actor:string}",
   "SupplierRelationSource": "{ supplierId:string;supplierName:string; relation:Pick<RecordBase,'id'|'createdAt'|'fileIds'|'note'>&{aliases:string[];status:'active'|'archived';screenings?:RelationScreening[];holdHistory?:RelationHoldChange[];holdHistoryKeys?:string[];mergedRelationIds?:string[]}; customerAliases:string[];customerFileIds:string[];customerScreeningIds:string[];combinedHoldHistoryKeys:string[]; }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.relation.unlinkSupplier",
  "payload": "{id:string;reason:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.season.review",
  "payload": "{id:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.season.save",
  "payload": "{id?:string;input:Input<MarketSeason>&{status:MarketSeason['status']}}",
  "types": {
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "MarketSeason": "RecordBase & { code:string; name:string; startDate:string; endDate:string; status:'Planning'|'Active'|'Closed'; milestones:Array<{label:string;date:string}>; review?:{at:string;orderCount:number;developmentCount:number;productCount:number;amounts:Array<{currency:string;amount:string}>} }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.season.void",
  "payload": "{kind:'season'|'trend'|'show';id:string;reason:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.show.save",
  "payload": "{id?:string;input:Input<MarketShow>&{status:MarketShow['status']}}",
  "types": {
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "MarketShow": "RecordBase & { name:string; location:string; seasonId:string; startDate:string; endDate:string; booth:string; attendees:string; cost:string; currency:string; status:'Planned'|'Ongoing'|'Completed'|'Cancelled' }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.showLead.save",
  "payload": "Extract<MarketCommand",
  "types": {
   "MarketCommand": "| {type:'market.customer.update';payload:{id:string;patch:Partial<Omit<MistCustomer,'id'|'code'|'owner'>>}} | {type:'market.contact.delete';payload:{kind:'customer'|'supplier'|'relation';parentId:string;id:string}} | {type:'market.import';payload:{kind:MistImportKind;rows:MistImportRow[]}} | {type:'market.customer.create';payload:{input:Omit<MistCustomer,'id'|'code'|'owner'|'creditLimit'>&{code?:string;creditLimit?:number}}} | {type:'market.attachment.set';payload:{kind:'product'|'supplier'|'relation'|'season'|'trend'|'show'|'campaign'|'lead'|'showLead'|'quotation'|'lookbook';id:string;fileIds:string[]}} | {type:'market.showLead.save';payload:Extract<MarketCommand,{type:'market.lead.save'}>['payload']} | {type:'market.showLead.transition';payload:Extract<MarketCommand,{type:'market.lead.transition'}>['payload']} | {type:'market.product.save';payload:{id?:string;input:Omit<Input<MarketProduct>,'supplierMasked'>}} | {type:'market.product.trimProfile.save';payload:TrimProfileInput} | {type:'market.product.source.save';payload:{quoteTerms?:TrimQuoteTerms|null;productId:string;supplierId:string;supplierCode?:string;price:string;currency:string;moq?:string;leadDays?:number;note?:string}} | {type:'market.product.source.remove';payload:{productId:string;supplierId:string;reason:string}} | {type:'market.product.fromVersion';payload:{devId:string;versionId:string;sku:string;name?:string;supplierId?:string;supplierCode?:string}} | {type:'market.product.status';payload:{id:string;status:",
   "MistCustomer": "{ id: string; name: string; code: string; country: string; city: string; industry: string; owner: string; ownerId: string; grade: string; currency: string; terms: string; incoterm: string; categories: string; creditLimit: number; since: string }",
   "MistImportKind": "'customer' | 'supplier' | 'product' | 'openingReceivable' | 'openingPayable'",
   "MistImportRow": "Record<string, string>",
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}",
   "MarketProduct": "RecordBase & { materialUses?:GarmentMaterialUse[]; trimProfile?:TrimCatalogProfile; sku:string; name:string; nameEn?:string; category:'garment'|'fabric'|'trimming'; status:'active'|'archived'; season:string; supplierId:string; supplierCode:string; supplierMasked?:boolean; composition:string; specification:string; color:string; unit:string; cost:string; costMasked?:boolean; hasApprovedCost?:boolean; currency:string; sourceDevId:string; sourceVersionId:string; specs?:Record<string,string>; customerCodes?:Array<{customerId:string;code:string}>; refPrice?:string; sources?:ProductSource[]; priceHistory?:ProductPriceChange[] }",
   "TrimProfileInput": "{productId:string;category:TrimmingCategory;manufacturerRelationId?:string|null;parameters:TrimmingCategoryParameters}",
   "TrimQuoteTerms": "{date:string;unit:string;moqUnit?:string;conditions?:string;fileIds:string[]}"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.showLead.transition",
  "payload": "Extract<MarketCommand",
  "types": {
   "MarketCommand": "| {type:'market.customer.update';payload:{id:string;patch:Partial<Omit<MistCustomer,'id'|'code'|'owner'>>}} | {type:'market.contact.delete';payload:{kind:'customer'|'supplier'|'relation';parentId:string;id:string}} | {type:'market.import';payload:{kind:MistImportKind;rows:MistImportRow[]}} | {type:'market.customer.create';payload:{input:Omit<MistCustomer,'id'|'code'|'owner'|'creditLimit'>&{code?:string;creditLimit?:number}}} | {type:'market.attachment.set';payload:{kind:'product'|'supplier'|'relation'|'season'|'trend'|'show'|'campaign'|'lead'|'showLead'|'quotation'|'lookbook';id:string;fileIds:string[]}} | {type:'market.showLead.save';payload:Extract<MarketCommand,{type:'market.lead.save'}>['payload']} | {type:'market.showLead.transition';payload:Extract<MarketCommand,{type:'market.lead.transition'}>['payload']} | {type:'market.product.save';payload:{id?:string;input:Omit<Input<MarketProduct>,'supplierMasked'>}} | {type:'market.product.trimProfile.save';payload:TrimProfileInput} | {type:'market.product.source.save';payload:{quoteTerms?:TrimQuoteTerms|null;productId:string;supplierId:string;supplierCode?:string;price:string;currency:string;moq?:string;leadDays?:number;note?:string}} | {type:'market.product.source.remove';payload:{productId:string;supplierId:string;reason:string}} | {type:'market.product.fromVersion';payload:{devId:string;versionId:string;sku:string;name?:string;supplierId?:string;supplierCode?:string}} | {type:'market.product.status';payload:{id:string;status:",
   "MistCustomer": "{ id: string; name: string; code: string; country: string; city: string; industry: string; owner: string; ownerId: string; grade: string; currency: string; terms: string; incoterm: string; categories: string; creditLimit: number; since: string }",
   "MistImportKind": "'customer' | 'supplier' | 'product' | 'openingReceivable' | 'openingPayable'",
   "MistImportRow": "Record<string, string>",
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}",
   "MarketProduct": "RecordBase & { materialUses?:GarmentMaterialUse[]; trimProfile?:TrimCatalogProfile; sku:string; name:string; nameEn?:string; category:'garment'|'fabric'|'trimming'; status:'active'|'archived'; season:string; supplierId:string; supplierCode:string; supplierMasked?:boolean; composition:string; specification:string; color:string; unit:string; cost:string; costMasked?:boolean; hasApprovedCost?:boolean; currency:string; sourceDevId:string; sourceVersionId:string; specs?:Record<string,string>; customerCodes?:Array<{customerId:string;code:string}>; refPrice?:string; sources?:ProductSource[]; priceHistory?:ProductPriceChange[] }",
   "TrimProfileInput": "{productId:string;category:TrimmingCategory;manufacturerRelationId?:string|null;parameters:TrimmingCategoryParameters}",
   "TrimQuoteTerms": "{date:string;unit:string;moqUnit?:string;conditions?:string;fileIds:string[]}"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.supplier.bank.disable",
  "payload": "{supplierId:string;accountId:string;reason:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.supplier.bank.save",
  "payload": "{supplierId:string;currency:string;accountName:string;bankName:string;accountNo:string;swift?:string;verification:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.supplier.certificate.delete",
  "payload": "{supplierId:string;id:string}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.supplier.certificate.save",
  "payload": "{supplierId:string;id?:string;name:string;number:string;issuer:string;validUntil:string;fileIds:string[]}",
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.supplier.rate",
  "payload": "{supplierId:string;grade:SupplierRating['grade'];period:string;note:string}",
  "types": {
   "SupplierRating": "{id:string;grade:typeof SUPPLIER_GRADES[number];period:string;note:string;at:string;actor:string}"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.supplier.save",
  "payload": "{id?:string;input:Pick<MarketSupplier,'name'|'type'>&Partial<Omit<Input<MarketSupplier>,'name'|'type'|'contacts'|'blockReason'|'statusFrom'|'statusHistory'|'certificates'|'ratings'|'handlers'>>&{/** 各业务组经手人账号 ID；省略的组保持不变，空字符串表示清除。 */handlerIds?:Partial<Record<MistBusinessGroup,string>>}}",
  "types": {
   "MarketSupplier": "RecordBase & { code:string; name:string; type:string; country:string; defaultCurrency?:string; address:string; capabilities:string; capacity:number; capacityUnit:string; leadDays:number; status:'active'|'paused'|'blocked'; blockReason:string; statusFrom?:string; statusHistory?:SupplierStatusChange[]; certificates?:SupplierCertificate[]; ratings?:SupplierRating[]; handlers?:Partial<Record<MistBusinessGroup,MistAccountRef>>; bankAccounts?:SupplierBankAccount[]; contacts:Array<{id:string;name:string;role:string;email:string;phone:string;primary:boolean}> }",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "SupplierStatusChange": "{status:MarketSupplier['status'];reason:string;effectiveDate:string;at:string;actor:string}",
   "SupplierCertificate": "{id:string;name:string;number:string;issuer:string;validUntil:string;fileIds:string[];updatedAt:string}",
   "SupplierRating": "{id:string;grade:typeof SUPPLIER_GRADES[number];period:string;note:string;at:string;actor:string}",
   "MistBusinessGroup": "'fabric' | 'garment'",
   "MistAccountRef": "{ id: string; name: string }",
   "SupplierBankAccount": "{id:string;currency:string;accountName:string;bankName:string;accountNo:string;swift?:string;verification:string;addedAt:string;addedBy:string;state:'active'|'replaced'|'disabled';replacedAt?:string;disabledAt?:string;disabledBy?:string;disableReason?:string}",
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.supplier.status",
  "payload": "{id:string;status:MarketSupplier['status'];reason:string;effectiveDate?:string}",
  "types": {
   "MarketSupplier": "RecordBase & { code:string; name:string; type:string; country:string; defaultCurrency?:string; address:string; capabilities:string; capacity:number; capacityUnit:string; leadDays:number; status:'active'|'paused'|'blocked'; blockReason:string; statusFrom?:string; statusHistory?:SupplierStatusChange[]; certificates?:SupplierCertificate[]; ratings?:SupplierRating[]; handlers?:Partial<Record<MistBusinessGroup,MistAccountRef>>; bankAccounts?:SupplierBankAccount[]; contacts:Array<{id:string;name:string;role:string;email:string;phone:string;primary:boolean}> }",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "SupplierStatusChange": "{status:MarketSupplier['status'];reason:string;effectiveDate:string;at:string;actor:string}",
   "SupplierCertificate": "{id:string;name:string;number:string;issuer:string;validUntil:string;fileIds:string[];updatedAt:string}",
   "SupplierRating": "{id:string;grade:typeof SUPPLIER_GRADES[number];period:string;note:string;at:string;actor:string}",
   "MistBusinessGroup": "'fabric' | 'garment'",
   "MistAccountRef": "{ id: string; name: string }",
   "SupplierBankAccount": "{id:string;currency:string;accountName:string;bankName:string;accountNo:string;swift?:string;verification:string;addedAt:string;addedBy:string;state:'active'|'replaced'|'disabled';replacedAt?:string;disabledAt?:string;disabledBy?:string;disableReason?:string}"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "market.trend.save",
  "payload": "{id?:string;input:Input<MarketTrend>}",
  "types": {
   "Input": "Omit<T,keyof RecordBase|'status'> & {fileIds?:string[];note?:string}",
   "RecordBase": "{ id:string; createdAt:string; updatedAt:string; fileIds:string[]; note:string }",
   "MarketTrend": "RecordBase & { name:string; type:'fabric'|'color'|'craft'|'composition'; seasonId:string; source:string; productIds:string[] }"
  },
  "source": "server/src/shared/mistMarket.ts"
 },
 {
  "type": "member.groups.set",
  "payload": "{ userId: string; groups: Array<'fabric' | 'garment'> }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "notification.read",
  "payload": "{ id: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "notification.readAll",
  "payload": "Record<string",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "opening.payable.import",
  "payload": "{ rows: MistImportRow[] }",
  "types": {
   "MistImportRow": "Record<string, string>"
  },
  "source": "server/src/shared/mistOpeningBalance.ts"
 },
 {
  "type": "opening.receivable.import",
  "payload": "{ rows: MistImportRow[] }",
  "types": {
   "MistImportRow": "Record<string, string>"
  },
  "source": "server/src/shared/mistOpeningBalance.ts"
 },
 {
  "type": "opening.receivable.void",
  "payload": "{ invoiceId: string; reason: string }",
  "source": "server/src/shared/mistOpeningBalance.ts"
 },
 {
  "type": "order.checklist",
  "payload": "{ orderId: string; itemId: string; done: boolean }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "order.create",
  "payload": "MistOrderInput",
  "types": {
   "MistOrderInput": "{ type: 'garment' | 'fabric'; tradeScope?: 'export' | 'domestic'; customerId: string; season: string; currency: string; due: string; orderDate?: string; ownerId: string; governance?:OrderGovernanceInput; lines: Array<Omit<MistOrderLine, 'id' | 'orderId' | 'made' | 'qc'> & OrderLineSource & {breakdown?:OrderLineBreakdown}> }",
   "OrderGovernanceInput": "{ internalSupply?:InternalSupply; kind:'external'|'internal';poNumber:string;confirmationFileIds:string[];confirmationEmailIds?:string[];internalPurpose:string;receiver:string; paymentMethod:'TT'|'LC'|'OA'|'OTHER';depositPercent:number|null;paymentNote:string;incoterm:string;deliveryPlace:string; overPercent?:number|null;shortPercent?:number|null; quantityBasis?:'total'|'size';quantityBasisNote?:string; preShipmentPercent?:number|null; }",
   "MistOrderLine": "GarmentFulfillmentFields & { id: string; orderId: string; name: string; nameEn?: string; style: string; img: MistImage; qty: number; unit: string; price: number; made: number; qc: number; due?: string; note?: string; sampleGate?: OrderLineSampleGate }",
   "OrderLineSource": "{sourceDevId?:string;sourceVersionId?:string;sourceProductId?:string}",
   "OrderLineBreakdown": "GarmentBreakdown|FabricBreakdown"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "order.document.generate",
  "payload": "{ orderId: string; kind: 'PI' | 'SC'; sealId?: string; sealReason?: string }",
  "source": "server/src/shared/mistDocumentGeneration.ts"
 },
 {
  "type": "order.fabric.allocate",
  "payload": "{ orderId: string; lineId: string; fabricOrderId: string; fabricLineId: string; metres: string; expectedRevision: number }",
  "source": "server/src/shared/mistInternalFabric.ts"
 },
 {
  "type": "order.fabric.cancel",
  "payload": "{ id: string; expectedRevision: number }",
  "source": "server/src/shared/mistInternalFabric.ts"
 },
 {
  "type": "order.fabric.shortClose",
  "payload": "{ id:string; expectedRevision:number; reason:string }",
  "source": "server/src/shared/mistInternalFabric.ts"
 },
 {
  "type": "order.files.add",
  "payload": "{ orderId: string; fileIds: string[] }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "order.governance.closeLine",
  "payload": "{orderId:string;lineId:string;reason:string}",
  "source": "server/src/shared/mistOrderGovernance.ts"
 },
 {
  "type": "order.governance.decide",
  "payload": "{id:string;decision:'approved'|'rejected';note:string}",
  "source": "server/src/shared/mistOrderGovernance.ts"
 },
 {
  "type": "order.governance.discardChange",
  "payload": "{orderId:string}",
  "source": "server/src/shared/mistOrderGovernance.ts"
 },
 {
  "type": "order.governance.requestCancel",
  "payload": "{orderId:string;reason:string}",
  "source": "server/src/shared/mistOrderGovernance.ts"
 },
 {
  "type": "order.governance.requestOverShip",
  "payload": "{orderId:string;lineId:string;quantity:number;reason:string}",
  "source": "server/src/shared/mistOrderGovernance.ts"
 },
 {
  "type": "order.governance.saveDraft",
  "payload": "{orderId:string;input:OrderGovernanceInput;orderPatch?:Partial<Pick<MistOrder,'season'|'currency'|'due'|'orderDate'|'ownerId'>>;lines?:OrderGovernanceLine[];reason?:string}",
  "types": {
   "OrderGovernanceInput": "{ internalSupply?:InternalSupply; kind:'external'|'internal';poNumber:string;confirmationFileIds:string[];confirmationEmailIds?:string[];internalPurpose:string;receiver:string; paymentMethod:'TT'|'LC'|'OA'|'OTHER';depositPercent:number|null;paymentNote:string;incoterm:string;deliveryPlace:string; overPercent?:number|null;shortPercent?:number|null; quantityBasis?:'total'|'size';quantityBasisNote?:string; preShipmentPercent?:number|null; }",
   "InternalSupply": "{ group: 'garment'; receiverId: string; markupPercent?: number }",
   "MistOrder": "{ tradeScope?: 'export' | 'domestic'; orderDate?: string; fileIds?: string[]; replacementSource?:ClaimReplacementSource; governance?:OrderGovernanceFields; id: string; code: string; type: 'garment' | 'fabric'; customerId: string; customer: string; season: string; lines: number; qty: number; amount: number; currency: string; due: string; progress: number; state: string; tone: MistTone; owner: string; img: MistImage; ownerId: string; checklist: MistChecklistItem[]; handoffAt: string | null; createdAt: string; updatedAt: string; }",
   "ClaimReplacementSource": "{schemaVersion:1;claimId:string;dispositionId:string;goodsId:string;sourceOrderId:string;sourceLineId:string;createdAt:string;createdById:string}",
   "OrderGovernanceFields": "{contract:OrderGovernanceInput;status:'draft'|'pending'|'approved'|'rejected'|'void'|'cancelled';cancellation?:OrderCancellation;termination?:OrderTermination;rounds:OrderGovernanceRound[];effectiveVersion:number;approvedAt?:string;approvedBy?:string;approvedSnapshot?:OrderGovernanceSnapshot;changeDraft?:OrderGovernanceProposal}",
   "MistTone": "'neutral' | 'accent' | 'ok' | 'warn' | 'bad' | 'ai'",
   "MistImage": "'coat' | 'blazer' | 'suit' | 'clay' | 'fabric'",
   "MistChecklistItem": "{ id: string; label: string; done: boolean; note: string; actor?: string; at?: string }",
   "OrderGovernanceLine": "Pick<MistOrderLine,'id'|'name'|'nameEn'|'style'|'img'|'qty'|'unit'|'price'|'due'|'note'|'fulfillmentMode'|'cmtIncludedItems'> & {sourceProductId?:string;sourceDevId?:string;sourceVersionId?:string;breakdown?:OrderLineBreakdown;sampleGate?:OrderLineSampleGate}",
   "MistOrderLine": "GarmentFulfillmentFields & { id: string; orderId: string; name: string; nameEn?: string; style: string; img: MistImage; qty: number; unit: string; price: number; made: number; qc: number; due?: string; note?: string; sampleGate?: OrderLineSampleGate }",
   "OrderLineBreakdown": "GarmentBreakdown|FabricBreakdown",
   "OrderLineSampleGate": "{ pioneerRequired?: boolean; headSampleRequired?: boolean; ppRequired?: boolean; note?: string; }"
  },
  "source": "server/src/shared/mistOrderGovernance.ts"
 },
 {
  "type": "order.governance.submit",
  "payload": "{orderId:string}",
  "source": "server/src/shared/mistOrderGovernance.ts"
 },
 {
  "type": "order.governance.void",
  "payload": "{orderId:string;reason:string}",
  "source": "server/src/shared/mistOrderGovernance.ts"
 },
 {
  "type": "order.handoff",
  "payload": "{ orderId: string; note?: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "order.internal.cancel",
  "payload": "{id:string;expectedRevision:number;reason:string}",
  "source": "server/src/shared/mistInternalDelivery.ts"
 },
 {
  "type": "order.internal.receive",
  "payload": "{id:string;accepted:number;rejected:number;expectedRevision:number;evidence:string}",
  "source": "server/src/shared/mistInternalDelivery.ts"
 },
 {
  "type": "order.internal.returnRejected",
  "payload": "{id:string;quantity:number;date:string;expectedRevision:number;evidence:string}",
  "source": "server/src/shared/mistInternalDelivery.ts"
 },
 {
  "type": "order.internal.reverseCheck",
  "payload": "{id:string;checkId:string;expectedRevision:number;reason:string}",
  "source": "server/src/shared/mistInternalDelivery.ts"
 },
 {
  "type": "order.internal.send",
  "payload": "{orderId:string;productionId:string;source:{kind:'receipt'|'stockIssue';id:string};quantity:number;receiverId:string;location:string;date:string;evidence:string;expectedRevision:number}",
  "source": "server/src/shared/mistInternalDelivery.ts"
 },
 {
  "type": "order.merge",
  "payload": "{ orderId: string; sourceOrderId: string; reason: string }",
  "source": "server/src/shared/mistOrderSplit.ts"
 },
 {
  "type": "order.split",
  "payload": "{ orderId: string; lines: Array<{ lineId: string; qty?: number }>; due?: string; reason: string }",
  "source": "server/src/shared/mistOrderSplit.ts"
 },
 {
  "type": "order.update",
  "payload": "{ orderId: string; due?: string; orderDate?: string; season?: string; ownerId?: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "payable.allocation.reverse",
  "payload": "{ allocationId: string; reason: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.bill.classify",
  "payload": "{id:string;invoiceType:SupplierInvoiceType;fileIds:string[];reason:string}",
  "types": {
   "SupplierInvoiceType": "'vat-special'|'vat-general'|'commercial'|'other'"
  },
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.bill.link",
  "payload": "{ id: string; links: Array<{ purchaseId: string; settlementId: string }> }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.bill.register",
  "payload": "{ invoiceType?:SupplierInvoiceType; supplierId: string; invoiceNo: string; invoiceDate: string; currency: string; amount: number; taxAmount: number; taxRate?: string; lines: Array<{ purchaseId: string; amount: number; settlementId?: string; awaitingSettlement?: boolean }>; due: string; dueBasis: string; fileIds?: string[]; note?: string }",
  "types": {
   "SupplierInvoiceType": "'vat-special'|'vat-general'|'commercial'|'other'"
  },
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.bill.void",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.deduction.register",
  "payload": "{ recoveryId: string; billId: string; amount: number; reference: string; note?: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.deduction.reverse",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.disposal.reverse",
  "payload": "{returnId:string;reviewId:string;reason:string}",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.disposal.review",
  "payload": "{returnId:string;evidence:string}",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.payment.allocate",
  "payload": "{ supplierPaymentId: string; allocations: AllocationInput }",
  "types": {
   "AllocationInput": "Array<{ billId: string; amount: number }>"
  },
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.payment.backfill",
  "payload": "{ planId: string; date: string; amount: number; reference: string; accountId?: string; billId?: string; note?: string; fileIds?: string[] }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.payment.plan",
  "payload": "{ supplierPaymentId: string; planId: string | null; note?: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.payment.register",
  "payload": "{ requestId?: string; supplierId?: string; date: string; amount: number; currency?: string; reference: string; accountId?: string; fileIds?: string[]; note?: string; allocations?: AllocationInput }",
  "types": {
   "AllocationInput": "Array<{ billId: string; amount: number }>"
  },
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.payment.reverse",
  "payload": "{ supplierPaymentId: string; reason: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.plan.cancel",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.plan.register",
  "payload": "{ purchaseId: string; stage?: PaymentPlanStage; amount: number; trigger: string; basis: string; due?: string; note?: string }",
  "types": {
   "PaymentPlanStage": "'prepayment' | 'progress' | 'final'"
  },
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.prepayment.refund",
  "payload": "{ purchaseId: string; amount: number; date: string; reference: string; reason: string; accountId?: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.prepayment.reverse",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.prepayment.transfer",
  "payload": "{ purchaseId: string; targetPurchaseId: string; amount: number; reason: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.purchase.cancel",
  "payload": "{ purchaseId: string; reason: string; prepayment?: 'refund' | 'transfer'; targetPurchaseId?: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.request.cancel",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.request.decide",
  "payload": "{ id: string; decision: 'approved' | 'rejected'; note: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.request.submit",
  "payload": "{ purpose: 'prepayment'; planId: string; amount: number; reason: string; fileIds?: string[] } | { purpose: 'settlement'; settlementId: string; amount: number; reason: string; fileIds?: string[] } | { purpose: 'bill'; supplierId: string; currency: string; lines: Array<{ billId: string; amount: number }>; planId?: string; reason: string; fileIds?: string[] }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.settlement.cancel",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.settlement.confirm",
  "payload": "{ id: string; prepaymentApplied: number; adjustReason?: string; note?: string; deductionAmount?: number; deductionFileIds?: string[]; disputeDecisions?: SettlementDisputeDecision[] }",
  "types": {
   "SettlementDisputeDecision": "{ disputeId: string; decision: 'adopted' | 'declined'; reason: string }"
  },
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.settlement.return",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.settlement.reverse",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "payable.settlement.submit",
  "payload": "{ purchaseId: string; receiptIds: string[]; final?: boolean; disputes?: Array<Pick<SettlementDispute, 'description' | 'amount'>>; note?: string; fileIds?: string[] }",
  "types": {
   "SettlementDispute": "{ id: string; description: string; amount: number; qcDispositionId?: string; quarantineRecoveryId?: string; returnId?: string; overLoss?: boolean }"
  },
  "source": "server/src/shared/mistPayables.ts"
 },
 {
  "type": "platform.assistant.saveDraft",
  "payload": "{title:string;content:string;orderId:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.bom.save",
  "payload": "{id?:string;orderId?:string;lineId?:string;productId?:string;devId?:string;versionId?:string;unit?:string;description:string;currency:string;lines:PlatformBomLine[];labor:number;overhead:number}",
  "types": {
   "PlatformBomLine": "{description:string;quantity:number;unit:string;wastagePercent:number;unitCost:number}"
  },
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.bom.transition",
  "payload": "{id:string;state:'Confirmed'|'Archived'}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.claim.attachFiles",
  "payload": "{id:string;fileIds:string[]}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.claim.cancel",
  "payload": "{id:string;reason:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.claim.close",
  "payload": "{id:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.claim.create",
  "payload": "{orderId:string;invoiceId:string;problem:string;fileIds:string[]}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.claim.decide",
  "payload": "{id:string;decision:'approved'|'rejected';note:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.claim.disposition",
  "payload": "PlatformClaimDispositionInput",
  "types": {
   "PlatformClaimDispositionInput": "{sourceLineId?:string;sourceProductionId?:string;kind:PlatformClaimDisposition['kind'];amount:number;quantity:number;unit:string;returnDisposition:PlatformClaimDisposition['returnDisposition'];basis:string;fileIds:string[]}",
   "PlatformClaimDisposition": "{id:string;kind:'Allowance'|'ReturnRefund'|'Replace'|'Repair';amount:number;quantity:number;unit:string;returnDisposition:'Scrap'|'Replace'|'Repair'|'';basis:string;fileIds:string[];state:'Draft'|'pending'|'approved'|'rejected'|'Executed'|'Cancelled';requesterId?:string;reviewerId?:string;submittedAt?:string;decisionNote?:string;reviewDecision?:'approved'|'rejected';decidedById?:string;decidedBy?:string;decidedAt?:string;cancelledAt?:string;cancelReason?:string;snapshot?:string;reviewFileIds?:string[];sourceLineId?:string;sourceProductionId?:string;goodsSource?:PlatformClaimGoodsSource;creditNoteId?:string;goodsId?:string;replacementOrderId?:string;replacementShipments?:Array<{shipmentId:string;code:string;quantity:number;departedAt:string}>;supersedesId?:string;supersededById?:string}"
  },
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.claim.execute",
  "payload": "{id:string;warehouseId?:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.claim.notify",
  "payload": "{ id: string; supplierId: string; factoryChannel: string; note: string }",
  "source": "server/src/shared/mistClaimCoordination.ts"
 },
 {
  "type": "platform.claim.recovery.agree",
  "payload": "{ id: string; agreed: number; method: ClaimRecoveryMethod; note: string }",
  "types": {
   "ClaimRecoveryMethod": "'deduction' | 'payment' | 'replacement' | 'mixed'"
  },
  "source": "server/src/shared/mistClaimCoordination.ts"
 },
 {
  "type": "platform.claim.recovery.method",
  "payload": "{ id: string; method: 'payment'; reason: string }",
  "source": "server/src/shared/mistClaimCoordination.ts"
 },
 {
  "type": "platform.claim.recovery.open",
  "payload": "{ claimId: string; supplierId: string; currency: string; requested: number; basis: string }",
  "source": "server/src/shared/mistClaimCoordination.ts"
 },
 {
  "type": "platform.claim.recovery.receipt.allocate",
  "payload": "{id:string;amount:number;receiptId:string;payerBasis?:string;reference?:string;date?:string}",
  "source": "server/src/shared/mistClaimCoordination.ts"
 },
 {
  "type": "platform.claim.recovery.settle",
  "payload": "{ id: string; amount: number; reference?: string; date?: string; receiptId?:string; payerBasis?:string }",
  "source": "server/src/shared/mistClaimCoordination.ts"
 },
 {
  "type": "platform.claim.recovery.settlement.reverse",
  "payload": "{id:string;settlementId:string;reason:string}",
  "source": "server/src/shared/mistClaimCoordination.ts"
 },
 {
  "type": "platform.claim.recovery.waive",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistClaimCoordination.ts"
 },
 {
  "type": "platform.claim.recovery.withdraw",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistClaimCoordination.ts"
 },
 {
  "type": "platform.claim.replacement.createOrder",
  "payload": "{id:string;due:string;incoterm:string;deliveryPlace:string;confirmationFileIds:string[]}",
  "source": "server/src/shared/mistClaimReplacement.ts"
 },
 {
  "type": "platform.claim.submit",
  "payload": "{id:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.claim.updateDraft",
  "payload": "PlatformClaimDispositionInput",
  "types": {
   "PlatformClaimDispositionInput": "{sourceLineId?:string;sourceProductionId?:string;kind:PlatformClaimDisposition['kind'];amount:number;quantity:number;unit:string;returnDisposition:PlatformClaimDisposition['returnDisposition'];basis:string;fileIds:string[]}",
   "PlatformClaimDisposition": "{id:string;kind:'Allowance'|'ReturnRefund'|'Replace'|'Repair';amount:number;quantity:number;unit:string;returnDisposition:'Scrap'|'Replace'|'Repair'|'';basis:string;fileIds:string[];state:'Draft'|'pending'|'approved'|'rejected'|'Executed'|'Cancelled';requesterId?:string;reviewerId?:string;submittedAt?:string;decisionNote?:string;reviewDecision?:'approved'|'rejected';decidedById?:string;decidedBy?:string;decidedAt?:string;cancelledAt?:string;cancelReason?:string;snapshot?:string;reviewFileIds?:string[];sourceLineId?:string;sourceProductionId?:string;goodsSource?:PlatformClaimGoodsSource;creditNoteId?:string;goodsId?:string;replacementOrderId?:string;replacementShipments?:Array<{shipmentId:string;code:string;quantity:number;departedAt:string}>;supersedesId?:string;supersededById?:string}"
  },
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.claim.verify",
  "payload": "{ id: string; result: ClaimVerifyResult; scope: string; affectedQuantity: number; unit: string; goodsLocation: ClaimGoodsLocation; mitigation: string; factoryResponse: string; safety: boolean; fileIds: string[] }",
  "types": {
   "ClaimVerifyResult": "'confirmed' | 'partial' | 'notConfirmed'",
   "ClaimGoodsLocation": "'factory' | 'transit' | 'customer' | 'sold' | 'unknown'"
  },
  "source": "server/src/shared/mistClaimCoordination.ts"
 },
 {
  "type": "platform.credit.apply",
  "payload": "{creditId:string;invoiceId:string;amount:number}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.credit.issue",
  "payload": "{creditId:string;versionId:string;correctsPrintId?:string;reason?:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.credit.refund",
  "payload": "{creditId:string;amount:number;date:string;reference:string;accountId?:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.employee.save",
  "payload": "{id?:string;name:string;department:string;position:string;contact:string;startDate:string;note:string;active:boolean}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.fabricCost.material.delete",
  "payload": "{id:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.fabricCost.material.save",
  "payload": "FabricCostMaterialInput",
  "types": {
   "FabricCostMaterialInput": "{ id?: string; name: string; spec?: string; fiberKey: string; isSpecialFiber?: boolean; pricePerKg: number; note?: string; }"
  },
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.fabricCost.snapshot.save",
  "payload": "{standardId:string;fabricName?:string;input:FabricCostCalcInput;note?:string}",
  "types": {
   "FabricCostCalcInput": "{ meterWeightGsm: number; yarnCount: number; colorCount: number; orderMeters: number; compositions: FabricCostFiberInput[]; hasSelvedgeText?: boolean; seriesAddonId?: string; finishAddonIds?: string[]; backingMaterialPrice?: number; finishAddonBackingPrices?: Record<string, number>; customSpecialAddons?: FabricCostCustomSpecialAddon[]; supplierQuoteCny?: number; }",
   "FabricCostFiberInput": "{ materialId?: string; fiberKey: string; label?: string; ratioPercent: number; overridePricePerKg?: number; isSpecialFiber?: boolean; }",
   "FabricCostCustomSpecialAddon": "{ name: string; feePerMeter: number; }"
  },
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.fabricCost.standard.save",
  "payload": "FabricCostStandardInput",
  "types": {
   "FabricCostStandardInput": "Omit<FabricCostStandard, 'id' | 'version' | 'updatedAt' | 'updatedBy'> & { id?: string; version?: number; }",
   "FabricCostStandard": "{ id: string; supplierId?: string; supplierName: string; version: number; active: boolean; effectiveFrom: string; note?: string; orderTiers: FabricCostOrderTier[]; baseFeeMatrix: FabricCostBaseFeeMatrix; weightRules: FabricCostWeightRules; selvedgeTextFee?: number; seriesAddons: FabricCostSeriesAddon[]; specialBlendAddons: FabricCostSpecialBlendRule[]; finishAddons: FabricCostFinishAddon[]; updatedAt: string; updatedBy: string; costCatalogRedacted?: boolean; }"
  },
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.fabricCost.standard.status",
  "payload": "{id:string;active:boolean}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.pricing.apply",
  "payload": "{id:string;note:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.pricing.save",
  "payload": "{orderId?:string;quotationId?:string;lineId?:string;currency?:string;purchaseCostCny:number;refundRate:number;exchangeRate:number;profitMargin:number;commissionRate:number;basis:string;deviationReason?:string;fabricCostSnapshotId?:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.pricingParams.set",
  "payload": "{family:'garment'|'fabric';profitMargin:number|string;commissionRate:number|string;effectiveFrom:string;reason:string}",
  "source": "server/src/shared/mistPlatform.ts"
 },
 {
  "type": "platform.risk.decide",
  "payload": "{ id: string; escalationId: string; decision: 'approved' | 'rejected'; note: string }",
  "source": "server/src/shared/mistRisk.ts"
 },
 {
  "type": "platform.risk.escalate",
  "payload": "{ id: string; action: RiskRequestAction; reason: string }",
  "types": {
   "RiskRequestAction": "'close' | 'waive' | 'release' | 'authorize'"
  },
  "source": "server/src/shared/mistRisk.ts"
 },
 {
  "type": "platform.risk.plan",
  "payload": "{ id: string; plan: string; planDue?: string }",
  "source": "server/src/shared/mistRisk.ts"
 },
 {
  "type": "platform.risk.save",
  "payload": "{ orderId?: string; title: string; level: RiskRecord['level']; basis: string; owner: string; type?: RiskType; source?: { kind: RiskSourceKind; id: string }; signalKey?: string }",
  "types": {
   "RiskRecord": "{ id: string; orderId: string; title: string; level: 'info' | 'warning' | 'critical'; basis: string; owner: string; state: RiskState; resolution: string; createdAt: string; ownerId?: string; type?: RiskType; source?: { kind: RiskSourceKind; id: string; label: string }; signalKey?: string; createdBy?: string; acknowledgedAt?: string; plan?: string; planDue?: string; escalations?: RiskEscalation[]; closedAt?: string; closedBy?: string; updatedAt?: string; disposition?: 'closed' | 'waived'; release?: { escalationId: string; approvedBy: string; at: string; note: string; shipmentId?: string; shipmentCode?: string; usedAt?: string }; }",
   "RiskState": "'Open' | 'Acknowledged' | 'InProgress' | 'Escalated' | 'Resolved'",
   "RiskType": "'credit' | 'compliance' | 'quality' | 'delivery' | 'other'",
   "RiskSourceKind": "'order' | 'invoice' | 'customer' | 'supplier' | 'production' | 'relation'",
   "RiskEscalation": "{ id: string; approver: string; reason: string; requestedBy: string; requestedAt: string; decision: 'pending' | 'approved' | 'rejected' | 'withdrawn'; decisionNote: string; decidedBy: string; decidedAt: string; action?: RiskRequestAction; requesterId?: string; reviewerIds?: string[]; level?: 'info' | 'warning' | 'critical'; snapshot?: Array<{ label: string; value: string }>; decidedById?: string; }"
  },
  "source": "server/src/shared/mistRisk.ts"
 },
 {
  "type": "platform.risk.transition",
  "payload": "{ id: string; state: 'Acknowledged' | 'Resolved'; resolution: string }",
  "source": "server/src/shared/mistRisk.ts"
 },
 {
  "type": "platform.risk.withdraw",
  "payload": "{ id: string; escalationId: string; reason?: string }",
  "source": "server/src/shared/mistRisk.ts"
 },
 {
  "type": "production.move",
  "payload": "{ id: string; col: MistProduction['col']; note?: string }",
  "types": {
   "MistProduction": "{ sourcePurchaseId?:string; id: string; code: string; orderId: string; lineId: string; order: string; name: string; factory: string; qty: number; due: string; pct: number; img: MistImage; col: 'cut' | 'sew' | 'finish' | 'qc' | 'done'; risk?: string; startDate?: string; closed?: { at: string; actor: string; reason: string } }",
   "MistImage": "'coat' | 'blazer' | 'suit' | 'clay' | 'fabric'"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "production.update",
  "payload": "{ id: string; pct: number; risk?: string; note?: string; startDate?: string; due?: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "rebate.claim.approve",
  "payload": "{ id: string; date: string; amount: number; ref: string; reason?: string }",
  "source": "server/src/shared/mistExportRebate.ts"
 },
 {
  "type": "rebate.claim.file",
  "payload": "{ customsId: string; billIds: string[]; filedAt: string; batchRef: string; fileIds?: string[]; note?: string }",
  "source": "server/src/shared/mistExportRebate.ts"
 },
 {
  "type": "rebate.claim.receive",
  "payload": "{ id: string; receiptId: string; amount: number; settle?: boolean; reason?: string }",
  "source": "server/src/shared/mistExportRebate.ts"
 },
 {
  "type": "rebate.claim.reverseReceipt",
  "payload": "{ id: string; entryId: string; reason: string }",
  "source": "server/src/shared/mistExportRebate.ts"
 },
 {
  "type": "rebate.claim.withdraw",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistExportRebate.ts"
 },
 {
  "type": "rebate.rate.save",
  "payload": "{ hsCode: string; rate: string; effectiveFrom: string; basis: string }",
  "source": "server/src/shared/mistExportRebate.ts"
 },
 {
  "type": "rebate.rate.void",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistExportRebate.ts"
 },
 {
  "type": "report.schedule.save",
  "payload": "{ id?: string; kind: ReportScheduleKind; every: 'week' | 'month'; day: number; to: string; note?: string }",
  "types": {
   "ReportScheduleKind": "keyof typeof REPORT_SCHEDULE_KINDS"
  },
  "source": "server/src/shared/mistReportSchedules.ts"
 },
 {
  "type": "report.schedule.sent",
  "payload": "{ id: string; period: string }",
  "source": "server/src/shared/mistReportSchedules.ts"
 },
 {
  "type": "report.schedule.stop",
  "payload": "{ id: string }",
  "source": "server/src/shared/mistReportSchedules.ts"
 },
 {
  "type": "review.escalate",
  "payload": "{ reviewId: string; reason: string }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "rfq.award",
  "payload": "{ id: string; quoteId: string; reason?: string }",
  "source": "server/src/shared/mistSourcing.ts"
 },
 {
  "type": "rfq.cancel",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistSourcing.ts"
 },
 {
  "type": "rfq.invite",
  "payload": "{ id: string; supplierIds: string[] }",
  "source": "server/src/shared/mistSourcing.ts"
 },
 {
  "type": "rfq.quote",
  "payload": "{ id: string; supplierId: string; declined?: boolean; declineReason?: string; price?: string | number; currency?: string; moq?: string | number; promisedDue?: string; terms?: string; validUntil?: string; note?: string; fileIds?: string[] }",
  "source": "server/src/shared/mistSourcing.ts"
 },
 {
  "type": "rfq.reopen",
  "payload": "{ id: string; reason: string; deadline: string; due?: string }",
  "source": "server/src/shared/mistSourcing.ts"
 },
 {
  "type": "rfq.save",
  "payload": "{ input: RfqInput }",
  "types": {
   "RfqInput": "{ devId?: string; orderId: string; lineId: string; kind: FulfillmentPurchase['kind']; materialKind?: MistMaterialKind; description: string; quantity: string | number; unit: string; currency: string; due: string; destination: string; deadline: string; supplierIds: string[]; note?: string }",
   "FulfillmentPurchase": "{ id: string; code: string; groupId?: string; groupCode?: string; orderId: string; lineId: string; kind: 'material' | 'finished' | 'processing'; materialKind?: MistMaterialKind; stageTerms?: FabricStageTerms; iqcRequired?: boolean; domain: 'garment' | 'fabric'; supplierId: string; supplier: string; description: string; quantity: number; unit: string; price: number; priceMasked?: boolean; currency: string; due: string; terms: string; destination: string; note: string; fileIds: string[]; state: 'draft' | 'pending' | 'approved' | 'rejected' | 'cancelled'; cancellation?: { at: string; actor: string; actorId?: string; reason: string; prepaid: number; prepayment?: 'refund' | 'transfer'; targetPurchaseId?: string; targetPurchaseCode?: string }; transferredTo?: { purchaseId: string; purchaseCode: string; supplierId: string; supplier: string; reason: string; at: string; actor: string }; transferredFrom?: { purchaseId: string; purchaseCode: string; supplierId: string; supplier: string; reason: string }; requesterId: string; createdBy: string; createdAt: string; submittedAt?: string; reviewerIds: string[]; configVersions: Record<string, number>; decision?: { actorId: string; actor: string; at: string; decision: 'approved' | 'rejected'; note: string; }; received: number; warehouseTransfers?: FulfillmentWarehouseTransfer[]; documents?: PurchaseDocumentRecord[]; revisionHistory?: FulfillmentPurchaseRevision[]; offlineSend?: { at: string; actor: string; evidence: string; fileIds: string[]; ",
   "MistMaterialKind": "'fabric' | 'greige' | 'trims' | 'packaging' | 'other'"
  },
  "source": "server/src/shared/mistSourcing.ts"
 },
 {
  "type": "rfq.unaward",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistSourcing.ts"
 },
 {
  "type": "rfq.update",
  "payload": "{ id: string; quantity: string | number; due: string; deadline: string; reason: string }",
  "source": "server/src/shared/mistSourcing.ts"
 },
 {
  "type": "sample.request.cancel",
  "payload": "{ id: string; reason: string }",
  "source": "server/src/shared/mistSampleRequests.ts"
 },
 {
  "type": "sample.request.fulfill",
  "payload": "{ id: string; sampleId?: string; quantity: number; carrier?: string; trackingNo?: string; sourceLocation?: string; complete: boolean }",
  "source": "server/src/shared/mistSampleRequests.ts"
 },
 {
  "type": "sample.request.invoice",
  "payload": "{ id: string; number: string; due: string; fileIds: string[] }",
  "source": "server/src/shared/mistSampleRequests.ts"
 },
 {
  "type": "sample.request.save",
  "payload": "{ id?: string; customerId: string; orderId?: string; description: string; quantity: number; unit: string; recipient: string; address: string; neededBy: string; note?: string; feeAmount?: number; feeCurrency?: string }",
  "source": "server/src/shared/mistSampleRequests.ts"
 },
 {
  "type": "settings.update",
  "payload": "MistSettingsUpdatePayload",
  "types": {
   "MistSettingsUpdatePayload": "Partial<Omit<MistSettings,'companyProfile'|'businessClock'|'notifications'|'onboarding'>> & { companyProfile?: Partial<MistCompanyProfile>; bankChangeReason?: string; notifications?: Partial<MistSettings['notifications']>; onboarding?: Partial<MistOnboardingSettings> }",
   "MistSettings": "{ businessClock?: MistBusinessClock; companyProfile?:MistCompanyProfile; onboarding?: MistOnboardingSettings; theme: 'light' | 'dark' | 'system'; density: 'compact' | 'default' | 'comfy'; reducedMotion: boolean; notifications: { qc: boolean; shipping: boolean; suggestions: boolean; digest: boolean }; workspaceName: string; profileName: string; profileEmail: string; locale: string; demoSeed?: { version: number; seededAt: string }; companyBaseline?: { version: number; seededAt: string; dataset: string } }",
   "MistCompanyProfile": "{legalName:string;englishName:string;address:string;englishAddress:string;registeredAddress?:string;registeredEnglishAddress?:string;phone:string;email:string;taxId:string;customsCode:string;bankName:string;bankAddress?:string;bankAccount:string;swift:string;defaultCurrency:string}",
   "MistOnboardingSettings": "{ noOpeningBalance?: boolean; soloAdmin?: boolean }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "sourcing.purchase.transfer",
  "payload": "{ purchaseId: string; supplierId: string; price: string | number; currency: string; due: string; terms?: string; reason: string }",
  "source": "server/src/shared/mistSourcing.ts"
 },
 {
  "type": "task.complete",
  "payload": "{ id: string; done: boolean }",
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "task.save",
  "payload": "{ id?: string; title: string; due: string; assigneeId?: string; note?: string; target?: MistTarget }",
  "types": {
   "MistTarget": "{ view: string; id?: string; section?: string; versionId?: string; customerId?: string; orderLineId?: string; productionId?: string }"
  },
  "source": "server/src/shared/mistWorkspace.ts"
 },
 {
  "type": "team.nudge",
  "payload": "{ assigneeId: string; title: string; due: string; note?: string; target: MistTarget }",
  "types": {
   "MistTarget": "{ view: string; id?: string; section?: string; versionId?: string; customerId?: string; orderLineId?: string; productionId?: string }"
  },
  "source": "server/src/shared/mistTeam.ts"
 },
 {
  "type": "team.weekly.archive",
  "payload": "{ weekStart: string }",
  "source": "server/src/shared/mistTeam.ts"
 },
 {
  "type": "teamScope.save",
  "payload": "TeamScopeInput",
  "types": {
   "TeamScopeInput": "{ teamId: string; conditions: Array<Omit<TeamScopeCondition, 'id'>>; picks: TeamScopeRef[]; exclusions: TeamScopeRef[]; note?: string }",
   "TeamScopeCondition": "{ id: string; customerId?: string; line?: TeamScopeLine; season?: string; supplierId?: string }",
   "TeamScopeRef": "{ kind: TeamScopeNodeKind; id: string }"
  },
  "source": "server/src/shared/mistTeamScope.ts"
 }
];
