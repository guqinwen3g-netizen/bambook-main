import {incomingProposalDetails} from './incomingProposalDetails';
import {developmentTaskProposalDetails} from './developmentTaskProposalDetails';
import {shippingSampleProposalDetails} from './shippingSampleProposalDetails';
import {commercialSampleProposalDetails} from './commercialSampleProposalDetails';
import {developmentReferenceProposalDetails} from './developmentReferenceProposalDetails';
import type {DevelopmentReferenceAccess} from '../../../../server/src/shared/mistDevelopmentSampleReferences';
import type {DevelopmentTaskClosePlan} from '../../../../server/src/shared/mistDevelopmentTaskLifecycle';
import type {DevelopmentIncomingAccess} from '../../../../server/src/shared/mistDevelopmentIncoming';
import {customerCommandChangesCredit} from '../../../../server/src/shared/mistCustomerFieldAuthority';
import {developmentReopenSource} from '../../../../server/src/shared/mistDevelopmentLifecycle';
import {isServiceSupplier,productionSupplierUnavailableReason,supplierBusinessDay,supplierUnavailableReason} from '../../../../server/src/shared/mistSupplierStatus';
import {relationHoldReason,supplierRelationArchivedReason} from '../../../../server/src/shared/mistRelationHold';
import {stableJson} from '../../../../server/src/shared/stableJson';
import {collectHiddenTextTokens,maskSupplierLocation,replaceHiddenCounterpartyNames} from '../runtime/riskPrivacy';
import {hiddenSideContactData,messageTouchesHiddenSide} from './ConfirmationEmailPicker';
import React from 'react';
import { ui, uiText } from '../../../../services/interfaceLanguage';
import { businessNow, safeBusinessDate } from '../runtime/businessClock';
import { Banner, Button, Checkbox, Dialog, Field, KeyValue, Meter, PasswordInput, Pill, SignaturePad, TextArea, type SignatureValue } from '../../../../components/mist';
import { commandRequiresSignature } from '../runtime/signatureRules';
import { agentProposalRisk, AGENT_RISK_LABEL, type AgentProposal } from '../../../../server/src/shared/mistAgentProposals';
import type { MistCommand, MistState, MistWorkspaceEnvelope } from '../../../../server/src/shared/mistWorkspace';
import type { OrderGovernanceInput } from '../../../../server/src/shared/mistOrderGovernance';
import { reviewEmailAnalysis } from '../../../../server/src/shared/mistEmailReview';
import { emailLinkTarget } from '../../../../server/src/shared/mistEmail';
import { orderAmounts } from './orderAmounts';
import { paymentMethodLabel } from '../runtime/tradeOptions';
import { dedupeProposalSummary, formatProposalDisplay, proposalCategoryLabel, summarizeProposalGroups } from '../runtime/agentProposalDisplay';
import * as workspaceRuntime from '../runtime/workspace';
import * as authRuntime from '../runtime/auth';

const resolveOptionalWorkspaceHook = (): (() => workspaceRuntime.MistWorkspaceContext | undefined) => {
  try {
    if (Object.prototype.hasOwnProperty.call(workspaceRuntime, 'useOptionalMistWorkspace')) {
      const fn = (workspaceRuntime as Record<string, unknown>).useOptionalMistWorkspace;
      if (typeof fn === 'function') return fn as () => workspaceRuntime.MistWorkspaceContext | undefined;
    }
    if (Object.prototype.hasOwnProperty.call(workspaceRuntime, 'useMistWorkspace')) {
      const fn = (workspaceRuntime as Record<string, unknown>).useMistWorkspace;
      if (typeof fn === 'function') return fn as () => workspaceRuntime.MistWorkspaceContext | undefined;
    }
  } catch {
    // Legacy test mocks may omit optional exports behind strict namespace proxies.
  }
  return () => undefined;
};
const resolveOptionalSessionHook = (): (() => authRuntime.MistSession | null | undefined) => {
  try {
    if (Object.prototype.hasOwnProperty.call(authRuntime, 'useOptionalMistSession')) {
      const fn = (authRuntime as Record<string, unknown>).useOptionalMistSession;
      if (typeof fn === 'function') return fn as () => authRuntime.MistSession | null | undefined;
    }
    if (Object.prototype.hasOwnProperty.call(authRuntime, 'useMistSession')) {
      const fn = (authRuntime as Record<string, unknown>).useMistSession;
      if (typeof fn === 'function') return fn as () => authRuntime.MistSession | null | undefined;
    }
  } catch {
    // Legacy test mocks may omit optional exports behind strict namespace proxies.
  }
  return () => undefined;
};
const useProposalWorkspaceHook = resolveOptionalWorkspaceHook();
const useProposalSessionHook = resolveOptionalSessionHook();
const validRevision = (revision: unknown): number | undefined =>
  typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;

export function mailProposalDetails(proposal: AgentProposal, state?: MistState | null, visibility?: { canReadCustomers?: boolean; canReadSuppliers?: boolean; canReadEmails?: boolean }) {
  const { type, payload: p } = proposal.command;
  if (!type.startsWith('email.extraction.')) return null;
  if (visibility?.canReadEmails === false) {
    return { reason: '当前账号无权查看邮件详情', subject: '', fields: [] as Array<{ label: string; value: string; quote?: string }>, note: '' };
  }
  const m = state?.email?.messages?.find(m => m.id === p.id);
  const missing = { reason: '邮件或整理版本已变化，请重新核对', subject: '', fields: [] as Array<{ label: string; value: string; quote?: string }>, note: '' };
  if (!m) return missing;
  const canReadCustomers = visibility?.canReadCustomers !== false;
  const canReadSuppliers = visibility?.canReadSuppliers !== false;
  const hiddenSide = hiddenSideContactData(state, canReadCustomers, canReadSuppliers);
  if (messageTouchesHiddenSide(state, m, canReadCustomers, canReadSuppliers, hiddenSide)) {
    return { reason: '该邮件涉及无权查看的往来方，需对应权限后核对', subject: '', fields: [] as Array<{ label: string; value: string; quote?: string }>, note: '' };
  }
  const hiddenTokens = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSide.hiddenTerms);
  const maskText = (raw?: string | null) => (raw && hiddenTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenTokens, uiText('已隐藏')) : (raw || ''));
  if (type === 'email.extraction.review') {
    if (!m.analysis) return missing;
    try {
      const reviewed = reviewEmailAnalysis(m.analysis, p as any);
      return {
        subject: maskText(m.subject),
        reason: '',
        fields: [{ label: '分类', value: reviewed.category }, ...reviewed.fields.map(f => ({ label: maskText(f.field), value: maskText(f.value), quote: maskText(f.quote) }))],
        note: maskText(reviewed.note),
      };
    } catch { return missing; }
  }
  const submission = m.submissions.find(s => s.taskId === p.taskId);
  if (!submission || submission.resolution) return missing;
  const linkLabel = emailLinkTarget(state!, submission.link, visibility)?.label;
  return {
    subject: maskText(m.subject),
    reason: '',
    fields: [{ label: '业务对象', value: linkLabel ? maskText(linkLabel) : '对象已不可用' }, { label: '处理结果', value: p.outcome === 'handled' ? '已处理' : '不适用' }],
    note: maskText(String(p.note || '')),
  };
}

/**
 * 确认时列出将要执行的内容：按提议命令的 payload 逐项展开（嵌套对象按路径，数组逐项）。
 * 中风险超长值截断；高风险不截断——本人输入密码确认的必须是完整内容。超出显示上限时返回 omitted，调用方须禁用确认。
 */
const FIELD_LABEL: Record<string, string> = { acceptanceDate:'客户验收日',acceptanceBasis:'验收依据', grade:'客户等级', creditLimit:'信用额度', title: '标题', due: '交期', orderDate: '下单日期', name: '名称', nameEn: '英文品名', style: '款号 / 品号', description: '品名说明', supplier: '供应商', destination: '交付地点', deliveryPlace: '交付地点', incoterm: '贸易术语', paymentMethod: '付款方式', paymentNote: '付款条款', depositPercent: '定金比例（%）', preShipmentPercent: '出运前累计收款（%）', overPercent: '溢装上限（%）', shortPercent: '短装下限（%）', targetDate: '目标出运日', consignee: '收货人', portOfDischarge: '目的港', mode: '运输方式', unit: '单位', materialKind: '物料类别', iqcRequired: '入库前来料检验', stageTerms: '分段工序条款', kgPerMetre: '每米重量（公斤/米）', lossPercent: '约定加工损耗（%）', intermediate: '前道加工', deliverToSupplierId: '收货加工厂', country: '国家地区', capabilities: '工艺与生产能力', capacity: '月产能', capacityUnit: '产能单位', leadDays: '通常交付周期（天）', handlerIds: '业务经手人', defaultCurrency: '默认结算币种', requestId: '付款申请', city: '城市', note: '备注', notes: '备注', amount: '金额', currency: '币种', date: '日期', start: '开始', end: '结束', status: '状态', reason: '原因', assigneeId: '负责人', ownerId: '负责人', customerId: '客户', supplierId: '供应商', orderId: '订单', lineId: '订单条目', lineIds: '报价条目', purchaseId: '采购合同', productionId: '生产分支', shipmentId: '出运批次', stockId: '库存批次', warehouseId: '仓库', sampleId: '样品', reviewId: '审批事项', recoveryId: '索赔追偿', deductionId: '索赔扣款', chargeId: '银行扣费', writeoffId: '坏账核销', evidence: '依据', reference: '参考号', disposition: '处置方式', returnNo: '退货单号', month: '月份', quantity: '数量', qty: '数量', price: '单价', unitPrice: '单价', terms: '条款', email: '邮箱', phone: '电话', address: '地址', subject: '主题', body: '正文', to: '收件人', cc: '抄送', code: '编号', kind: '类型', type: '类型', decision: '决定', allocations: '分配', lines: '明细', items: '明细', billId: '应付单', invoiceId: '发票', paymentId: '付款', receiptId: '到账', id: '对象', target: '关联对象', view: '页面', tags: '标签', remark: '备注', vatRate: '增值税率（%）', issuedAt: '开票日期', vatInvoiceNo: '税务发票号', fileIds: '附件', bankChangeReason: '银行信息变更原因', tradeScope: '贸易范围', poNumber: 'PO / 合同号', season: '季节 / 批次', confirmationFileIds: '客户依据', confirmationEmailIds: '客户确认邮件', shippingQuantityBasisKind: '船样数量口径', shippingQuantityBasisEvidence: '船样数量依据', shippingQuantityBasisSource: '独立船样来源', companyProfile: '公司资料', workspaceName: '公司显示名称', legalName: '公司全称', englishName: '英文全称', englishAddress: '英文地址', registeredAddress: '注册地址', registeredEnglishAddress: '注册英文地址', taxId: '税号', customsCode: '海关编码', bankName: '开户行', bankAddress: '开户行地址', bankAccount: '银行账号', swift: 'SWIFT / BIC' };
/** 字段路径转成业务名称；包装层 patch / payload / input 不显示，未登记的字段回退为中性中文标签，避免暴露内部字段名。 */
export function proposalFieldLabel(path: string): string {
  if (!path) return uiText('内容');
  const parts = path.split('.').filter(part => part !== 'patch' && part !== 'payload' && part !== 'input');
  return parts.length ? parts.map(part => /^\d+$/.test(part) ? ui`第${part}项` : uiText(FIELD_LABEL[part] ?? '补充项')).join(' · ') : uiText('内容');
}

const DEVELOPMENT_LABEL:Record<string,string>={draftId:'开发草稿',name:'开发对象',customer:'客户',style:'客户款号',season:'季节',category:'品类',kind:'开发类型',domain:'业务类型',fabric:'面料',color:'颜色',target:'目标价',sizeBase:'基码',goal:'开发要求',factories:'工厂',due:'目标日期',collaborators:'协作人',sampleQuantity:'样品数量',fileIds:'附件',initiator:'发起方',requestType:'客户要求类型',requestNote:'要求说明',charged:'收费',sampleForm:'样品形态',sampleUnit:'样品单位',targetCurrency:'目标价币种',targetUnit:'计价单位'};
const QUOTATION_LABEL:Record<string,string>={id:'报价草稿',previousId:'来源报价',customerId:'客户',season:'季节',validUntil:'有效期',deliveryTerms:'贸易术语',paymentTerms:'付款条件',fxRate:'报价汇率',fileIds:'附件',lines:'条目',productId:'产品档案',sourceDevId:'来源开发案',sourceVersionId:'来源版本',name:'品名',style:'客户款号',specification:'规格',unit:'计价单位',cost:'参考成本价',specs:'规格',sizeRange:'尺码段',mainFabric:'主面料',composition:'成分',weight:'克重（g/m²）',width:'门幅（cm）',moqQty:'MOQ 数量',moqUnit:'MOQ 单位'};
const RFQ_LABEL:Record<string,string>={id:'询价单',quoteId:'供应商报价',supplierId:'供应商',supplierIds:'供应商',fileIds:'附件',moq:'MOQ 数量',promisedDue:'承诺交期',validUntil:'报价有效期',declined:'谢绝报价',declineReason:'谢绝原因',orderId:'来源订单',lineId:'来源条目',deadline:'报价截止日',description:'采购内容',destination:'交付地点',kind:'采购内容',materialKind:'物料类别'};
export type ProposalSourceCheckOptions = {
  canReadCustomers?: boolean;
  canReadSuppliers?: boolean;
  hiddenKeys?: ReadonlySet<string> | readonly string[];
};
const isHiddenSourceKey = (opts: ProposalSourceCheckOptions | undefined, key: string): boolean => {
  if (!opts?.hiddenKeys) return false;
  return Array.isArray(opts.hiddenKeys) ? opts.hiddenKeys.includes(key) : (opts.hiddenKeys as ReadonlySet<string>).has(key);
};
export function proposalPartyBlocker(
  command: AgentProposal['command'],
  state?: MistState | null,
  opts?: ProposalSourceCheckOptions,
): string {
  if (!state) return '';
  const day = supplierBusinessDay(businessNow());
  const hideSup = opts?.canReadSuppliers === false || isHiddenSourceKey(opts, 'suppliers');
  const hideCust = opts?.canReadCustomers === false || isHiddenSourceKey(opts, 'relations');
  const sanitizeSup = (msg: string): string => {
    if (!hideSup || !msg) return msg;
    const hidden = collectHiddenTextTokens(state, { canReadCustomers: true, canReadSuppliers: false }, hiddenSideContactData(state, true, false).hiddenTerms);
    return hidden.length ? replaceHiddenCounterpartyNames(msg, hidden, uiText('已隐藏')) : msg;
  };
  const checkSupplierStatusOnly = (supId: unknown, productionOnly = true): string => {
    if (typeof supId !== 'string' || !supId.trim()) return '';
    const sup = state.market?.suppliers?.find(s => s.id === supId);
    if (!sup) return '';
    const unavail = sup.status
      ? (productionOnly ? productionSupplierUnavailableReason(sup, day) : supplierUnavailableReason(sup, day))
      : (productionOnly && isServiceSupplier(sup) ? '服务商不能作为生产供应商' : '');
    return unavail ? sanitizeSup(unavail) : '';
  };
  const checkSupplier = (supId: unknown, productionOnly = true): string => {
    if (typeof supId !== 'string' || !supId.trim()) return '';
    const unavail = checkSupplierStatusOnly(supId, productionOnly);
    if (unavail) return unavail;
    const archived = supplierRelationArchivedReason(state, supId, hideSup);
    if (archived) return sanitizeSup(archived);
    const held = relationHoldReason(state, { supplierId: supId }, hideSup);
    if (held) return sanitizeSup(held);
    return '';
  };
  const checkCustomer = (custId: unknown): string => {
    if (typeof custId !== 'string' || !custId.trim()) return '';
    if ((state.market?.relations || []).some(r => r.customerId === custId && r.status === 'archived')) {
      return '目标客户已停用归档，不能继续新建业务';
    }
    const held = relationHoldReason(state, { customerId: custId }, hideCust);
    if (held) return held;
    return '';
  };
  const resolveCustomerId = (raw: unknown): string => {
    if (typeof raw !== 'string' || !raw.trim()) return '';
    const trimmed = raw.trim();
    const byId = (state.customers || []).find(c => c.id === trimmed);
    if (byId) return byId.id;
    const byName = (state.customers || []).filter(c => c.name.trim() === trimmed);
    return byName.length === 1 ? byName[0].id : trimmed;
  };
  const p = (command.payload ?? {}) as Record<string, unknown>;
  if (command.type === 'rfq.create' && Array.isArray(p.supplierIds)) {
    for (const sid of p.supplierIds) {
      const err = checkSupplier(sid, true);
      if (err) return err;
    }
  } else if (command.type === 'rfq.quote' && p.declined !== true) {
    const err = checkSupplier(p.supplierId, true);
    if (err) return err;
  } else if (command.type === 'rfq.award') {
    const rfq = state.rfqs?.find(r => r.id === p.id);
    const quote = rfq?.quotes?.find(q => q.id === p.quoteId);
    const err = checkSupplier(quote?.supplierId, true);
    if (err) return err;
  } else if (command.type === 'fulfillment.procurement.save') {
    const existing = typeof p.id === 'string' && p.id
      ? state.fulfillment?.purchases?.find(x => x.id === p.id)
      : undefined;
    // 编辑既有采购草稿保留原供应商时仅豁免归档与冻结，仍拦暂停/停用/服务商（对齐 mistFulfillment.ts）
    const supErr = existing && existing.supplierId === p.supplierId
      ? checkSupplierStatusOnly(p.supplierId, true)
      : checkSupplier(p.supplierId, true);
    if (supErr) return supErr;
    const stageTerms = p.stageTerms && typeof p.stageTerms === 'object' ? (p.stageTerms as Record<string, unknown>) : undefined;
    const destErr = checkSupplier(p.deliverToSupplierId ?? stageTerms?.deliverToSupplierId, true);
    if (destErr) return destErr;
  } else if (command.type === 'fulfillment.procurement.saveBatch') {
    const topSupErr = checkSupplier(p.supplierId, true);
    if (topSupErr) return topSupErr;
    const topStageTerms = p.stageTerms && typeof p.stageTerms === 'object' ? (p.stageTerms as Record<string, unknown>) : undefined;
    const topDestErr = checkSupplier(p.deliverToSupplierId ?? topStageTerms?.deliverToSupplierId, true);
    if (topDestErr) return topDestErr;
    if (Array.isArray(p.items)) {
      for (const rawItem of p.items) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const itemSupErr = checkSupplier(item.supplierId, true);
        if (itemSupErr) return itemSupErr;
        const itemStageTerms = item.stageTerms && typeof item.stageTerms === 'object' ? (item.stageTerms as Record<string, unknown>) : undefined;
        const itemDestErr = checkSupplier(item.deliverToSupplierId ?? itemStageTerms?.deliverToSupplierId, true);
        if (itemDestErr) return itemDestErr;
      }
    }
  } else if (command.type === 'market.quotation.save') {
    const input = p.input && typeof p.input === 'object' ? (p.input as Record<string, unknown>) : undefined;
    const existing = typeof p.id === 'string' && p.id
      ? state.market?.quotations?.find(q => q.id === p.id)
      : undefined;
    // 编辑既有报价保留原 customerId 豁免
    if (input && (!existing || existing.customerId !== input.customerId)) {
      const err = checkCustomer(input.customerId);
      if (err) return err;
    }
  } else if (command.type === 'order.create') {
    const gov = p.governance && typeof p.governance === 'object' ? (p.governance as Record<string, unknown>) : undefined;
    // 内部备货/样品单豁免
    if (gov?.kind !== 'internal') {
      const err = checkCustomer(p.customerId);
      if (err) return err;
    }
  } else if (command.type === 'development.submit') {
    const vals = p.values && typeof p.values === 'object' ? (p.values as Record<string, unknown>) : undefined;
    if (vals) {
      // 内部立项不绑定客户，显式豁免；外部客户立项仅拦截已停用归档客户（信用冻结仍允许研发打样立项，仅拦收费/寄样/报价/下单）
      if (vals.initiator !== 'internal') {
        const custTarget = resolveCustomerId(vals.customer ?? vals.customerId);
        if (custTarget && (state.market?.relations || []).some(r => r.customerId === custTarget && r.status === 'archived')) {
          return '目标客户已停用归档，不能继续新建业务';
        }
      }
      if (Array.isArray(vals.factories)) {
        for (const fid of vals.factories) {
          const supErr = checkSupplier(fid, true);
          if (supErr) return supErr;
        }
      }
      if (Array.isArray(vals.stages)) {
        for (const rawStage of vals.stages) {
          if (!rawStage || typeof rawStage !== 'object') continue;
          const stage = rawStage as Record<string, unknown>;
          const stageSupErr = checkSupplier(stage.factoryId, true);
          if (stageSupErr) return stageSupErr;
        }
      }
    }
  }
  return '';
}
function rfqSourceMissing(command:AgentProposal['command'],state?:MistState|null,opts?:ProposalSourceCheckOptions){
 if(command.type!=='rfq.quote'&&command.type!=='rfq.award')return false;
 const p=command.payload,r=state?.rfqs?.find(r=>r.id===p.id);if(!state||!r||r.state!=='open')return true;
 const filesMissing=(ids:unknown)=>Array.isArray(ids)&&ids.some(id=>typeof id==='string'&&!state.files.some(f=>f.id===id));
 const skipSuppliers=opts?.canReadSuppliers===false||isHiddenSourceKey(opts,'suppliers');
 if(command.type==='rfq.quote')return !r.supplierIds.includes(String(p.supplierId))||(!skipSuppliers&&!state.market.suppliers.some(s=>s.id===p.supplierId)&&!r.quotes.some(q=>q.supplierId===p.supplierId&&q.supplier))||filesMissing(p.fileIds);
 const q=r.quotes.find(q=>q.id===p.quoteId&&!q.supersededAt&&!q.declined);return !q||filesMissing(q.fileIds);
}
function quotationSourceMissing(command:AgentProposal['command'],state?:MistState|null,opts?:ProposalSourceCheckOptions){
  if(command.type!=='market.quotation.save'||!state)return false;
  const p=command.payload,input=p.input as Record<string,unknown>|undefined;
  if(!input||typeof input!=='object'||Array.isArray(input))return true;
  const missing=(id:unknown,rows:Array<{id:string}>)=>typeof id==='string'&&!!id&&!rows.some(r=>r.id===id);
  const skipCustomers=opts?.canReadCustomers===false||isHiddenSourceKey(opts,'relations');
  const skipProducts=isHiddenSourceKey(opts,'products');
  const skipQuotations=isHiddenSourceKey(opts,'quotations');
  return (!skipQuotations&&(missing(p.id,state.market.quotations)||missing(input.previousId,state.market.quotations)))
    ||(!skipCustomers&&missing(input.customerId,state.customers))
    ||Array.isArray(input.fileIds)&&input.fileIds.some(id=>missing(id,state.files))
    ||Array.isArray(input.lines)&&input.lines.some(line=>line&&typeof line==='object'&&!skipProducts&&(missing(line.productId,state.market.products)||missing(line.sourceDevId,state.devs)||missing(line.sourceVersionId,state.versions)));
}
const ORDER_LABEL:Record<string,string>={type:'订单类型',tradeScope:'贸易范围',season:'季节 / 批次',orderDate:'下单日期',due:'交期',name:'品名',nameEn:'英文品名',style:'款号 / 品号',unit:'单位',governance:'合同',poNumber:'PO / 合同号',confirmationFileIds:'客户依据',confirmationEmailIds:'客户确认邮件',internalPurpose:'内部用途',receiver:'接收团队 / 负责人',paymentMethod:'付款方式',depositPercent:'定金比例（%）',preShipmentPercent:'出运前累计收款（%）',paymentNote:'付款条款',incoterm:'贸易术语',deliveryPlace:'交付地点',overPercent:'溢装上限（%）',shortPercent:'短装下限（%）',quantityBasis:'数量口径',quantityBasisNote:'数量依据',breakdown:'规格明细',composition:'成分',width:'门幅（cm）',weight:'克重（g/m²）',rows:'颜色明细',color:'颜色 / 色号',sizes:'尺码',quantities:'各码数量',sourceProductId:'来源产品',sourceDevId:'来源开发案',sourceVersionId:'来源版本',sourceQuotationId:'来源报价',sourceQuotationLineId:'来源报价条目',internalSupply:'内部供料',receiverId:'接收负责人',markupPercent:'内部加价（%）'};
function orderSourceMissing(command:AgentProposal['command'],state?:MistState|null,opts?:ProposalSourceCheckOptions){
  const contractDraft=command.type==='order.governance.saveDraft';
  if(command.type!=='order.create'&&!contractDraft)return false;
  if(!state)return true;
  const p=command.payload,contract=(contractDraft?p.input:p.governance) as Partial<OrderGovernanceInput>|undefined,missing=(id:unknown,rows:Array<{id:string}>)=>typeof id==='string'&&!!id&&!rows.some(row=>row.id===id);
  const patch=p.orderPatch as {ownerId?:unknown}|undefined;
  const skipOrders=isHiddenSourceKey(opts,'orders');
  if(contractDraft&&!skipOrders&&!state.orders.some(order=>order.id===p.orderId))return true;
  const memberMissing=(id:unknown)=>typeof id==='string'&&!!id&&!state.members?.some(m=>m.userId===id);
  const skipCustomers=opts?.canReadCustomers===false||isHiddenSourceKey(opts,'relations');
  const skipProducts=isHiddenSourceKey(opts,'products');
  const skipQuotations=isHiddenSourceKey(opts,'quotations');
  const skipEmail=isHiddenSourceKey(opts,'email');
  // Governance proposals can introduce new line IDs. Missing from the active
  // order is therefore not enough to reject one; known cross-order IDs are invalid.
  const emailMissing = !contractDraft && !skipEmail && Array.isArray(contract?.confirmationEmailIds) && contract.confirmationEmailIds.some(id => {
    if (typeof id !== 'string' || !id) return true;
    const msg = state.email?.messages?.find(m => m.id === id);
    if (!msg || msg.example) return true;
    const account = state.email?.accounts?.find(a => a.id === msg.accountId);
    return !account || !!account.example || account.connection === 'example' || account.id === 'demo';
  });
  return (!skipCustomers&&missing(p.customerId,state.customers))||memberMissing(contractDraft?patch?.ownerId:p.ownerId)||memberMissing(contract?.internalSupply?.receiverId)
    ||Array.isArray(contract?.confirmationFileIds)&&contract.confirmationFileIds.some(id=>missing(id,state.files))
    ||emailMissing
    ||Array.isArray(p.lines)&&p.lines.some(line=>line&&typeof line==='object'&&((contractDraft&&typeof line.id==='string'&&state.orderLines.some(row=>row.id===line.id&&row.orderId!==p.orderId))||(!skipProducts&&(missing(line.sourceProductId,state.market.products)||missing(line.sourceDevId,state.devs)||missing(line.sourceVersionId,state.versions)))||(!skipQuotations&&(missing(line.sourceQuotationId,state.market.quotations)
      ||typeof line.sourceQuotationLineId==='string'&&!!line.sourceQuotationLineId&&!state.market.quotations.find(q=>q.id===line.sourceQuotationId)?.lines.some(l=>l.id===line.sourceQuotationLineId)))));
}
function reopenProposalDetails(command:AgentProposal['command'],state?:MistState|null,visibility?:{canReadCustomers?:boolean;canReadSuppliers?:boolean}):{reason:string;rows:Array<{field:string;path:string;value:string}>}|null{
 if(command.type!=='development.reopen')return null;
 const unavailable={reason:'恢复依据已变化或不可见，请重新核对',rows:[]};
 if(!state)return{reason:'正在读取开发案，请稍后核对',rows:[]};
 const p=command.payload;
 if(Object.keys(p).some(key=>!['devId','closureId','expectedVersionId','reason'].includes(key)))return{reason:'恢复内容无法完整核对，请重新提交提议',rows:[]};
 const dev=state.devs.find(dev=>dev.id===p.devId),source=dev?developmentReopenSource(state,dev):null;
 if(!dev||!source||source.closureId!==p.closureId||source.expectedVersionId!==p.expectedVersionId)return unavailable;
 const version=source.expectedVersionId?state.versions.find(version=>version.id===source.expectedVersionId&&version.devId===dev.id):undefined;
 if(source.expectedVersionId&&!version)return unavailable;
 if(typeof p.reason!=='string'||!p.reason.trim())return{reason:'请补全恢复原因后重新提交提议',rows:[]};
 const canReadCustomers=visibility?.canReadCustomers??true;
 const canReadSuppliers=visibility?.canReadSuppliers??true;
 const hidden=collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers});
 const maskText=(raw:string)=>hidden.length?replaceHiddenCounterpartyNames(raw,hidden,uiText('已隐藏')):raw;
 return{reason:'',rows:[{field:'开发案',path:'development',value:dev.code+' · '+maskText(dev.name)},{field:'当前版本',path:'version',value:version?.label||'未指定'},
  {field:'关闭状态',path:'closure.kind',value:({archived:'已归档',cancelled:'已取消',closed:'已结案'}as const)[source.closure.kind]},
  {field:'原关闭原因',path:'closure.reason',value:maskText(source.closure.reason)},{field:'本次恢复原因',path:'reason',value:maskText(p.reason.trim())}]};
}
export type ProposalVisibilityOptions = { canReadSuppliers?: boolean; canReadCustomers?: boolean; canReadProcurementPrice?: boolean; canReadCost?: boolean; canReadFabricCost?: boolean; canReadBomCost?: boolean; canReadProfit?: boolean; canReadEmails?: boolean; canReadBankAccount?: boolean; canReadCompanyBank?: boolean; canReadSupplierBank?: boolean };
export function proposalFieldChanges(command: AgentProposal['command'], full = false, state?:MistState|null, visibility?: ProposalVisibilityOptions): { rows: Array<{ field: string; path: string; value: string }>; omitted: number } {
  const canReadSuppliers = visibility?.canReadSuppliers ?? true;
  const canReadCustomers = visibility?.canReadCustomers ?? true;
  const canReadProcurementPrice = visibility?.canReadProcurementPrice ?? true;
  const canReadCost = visibility?.canReadCost ?? true;
  const canReadFabricCost = visibility?.canReadFabricCost ?? canReadCost;
  const canReadBomCost = visibility?.canReadBomCost ?? canReadCost;
  const canReadProfit = visibility?.canReadProfit ?? true;
  const canReadEmails = visibility?.canReadEmails ?? true;
  const canReadCompanyBank = visibility?.canReadCompanyBank ?? visibility?.canReadBankAccount ?? true;
  const canReadSupplierBank = visibility?.canReadSupplierBank ?? visibility?.canReadBankAccount ?? true;
  const reopening=reopenProposalDetails(command,state,{canReadCustomers,canReadSuppliers});if(reopening)return{rows:reopening.rows,omitted:0};
  const hiddenSideForProposal = hiddenSideContactData(state, canReadCustomers, canReadSuppliers);
  const hiddenProposalTokens = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideForProposal.hiddenTerms);
  const maskProposalText = (raw: string): string => (raw && hiddenProposalTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenProposalTokens, uiText('已隐藏')) : raw);
  const rows: Array<{ field: string; path: string; value: string }> = [], limit = full ? 200 : 40;
  const development=command.type==='development.saveDraft',quotation=command.type==='market.quotation.save',rfqCommand=command.type.startsWith('rfq.');
  const orderCreate=command.type==='order.create',orderContract=command.type==='order.governance.saveDraft';
  const currentOrder=orderContract?state?.orders.find(order=>order.id===command.payload.orderId):undefined;
  const currentContract=currentOrder?.governance?.changeDraft?.contract??currentOrder?.governance?.contract;
  const contractPatch=command.payload.orderPatch as {currency?:unknown}|undefined;
  if(orderCreate){
    const lines=command.payload.lines,contract=command.payload.governance as Partial<OrderGovernanceInput>|undefined;
    const total=orderAmounts(Array.isArray(lines)?lines.map(line=>({qty:line?.qty,price:line?.price})):[]);
    rows.push({field:contract?.kind==='internal'?'内部预算':'订单总金额',path:'order.total',value:total.total===null||!Array.isArray(lines)||!lines.length?'金额无效':total.total.toFixed(2)+' '+String(command.payload.currency||'')});
  }
  const rfq=rfqCommand?state?.rfqs?.find(r=>r.id===command.payload.id):undefined;
  const customerUpdate=['market.customer.update','customer.update'].includes(command.type),customer=customerUpdate?state?.customers.find(c=>c.id===command.payload.id):undefined;
  const creditChange=!!customer&&customerCommandChangesCredit(command,state);
  if(creditChange){
    const p=command.payload.patch as Record<string,unknown>,amount=p.creditLimit??customer!.creditLimit,denomination=String(p.currency??customer!.currency);
    const money=(value:unknown,currency:string)=>typeof value==='number'&&Number.isFinite(value)?value.toFixed(2)+' '+currency:'金额无效';
    rows.push({field:'客户',path:'customer',value:canReadCustomers?(customer!.name+' · '+customer!.code):uiText('已隐藏')},{field:'原信用额度',path:'credit.before',value:money(customer!.creditLimit,customer!.currency)},{field:'拟设信用额度',path:'credit.after',value:money(amount,denomination)});
  }
  let omitted = 0;
  const walk = (value: unknown, path: string) => {
    if(creditChange&&['id','patch.creditLimit','patch.currency'].includes(path))return;
    // mistMarket#sourceLine/save derives these from saved data; the input cannot set them.
    if(quotation&&/^(input\.(approvalHistory|requiresApproval)|input\.lines\.\d+\.(costBasis|family|marginFloor))(\.|$)/.test(path))return;
    // Image tokens select decoration, not a commercial term or a source object.
    if((orderCreate||orderContract)&&/^lines\.\d+\.img$/.test(path))return;
    if(orderContract&&currentContract&&path.startsWith('input.')){
      const key=path.slice(6).split('.')[0];
      if(stableJson((command.payload.input as Record<string,unknown>)[key])===stableJson((currentContract as unknown as Record<string,unknown>)[key]))return;
    }
    if (value && typeof value === 'object') {
      const entries = Array.isArray(value) ? value.map((child, i) => [String(i + 1), child] as const) : Object.entries(value);
      if (entries.length) { for (const [key, child] of entries) walk(child, path ? path + '.' + key : key); return; }
    }
    if (rows.length >= limit) { omitted++; return; }
    let text = typeof value === 'string' ? value : JSON.stringify(value) ?? '',field=proposalFieldLabel(path);
    if(customerUpdate&&path==='id')text=!canReadCustomers?uiText('已隐藏'):(customer?customer.name+' · '+customer.code:'客户已不可见');
    if(orderCreate||orderContract){
      const key=path.split('.').at(-1);
      field=path.split('.').filter(p=>!orderContract||!['input','orderPatch'].includes(p)).map(p=>/^\d+$/.test(p)?ui`第${p}项`:uiText(ORDER_LABEL[p]||FIELD_LABEL[p]||'补充项')).join(' · ');
      if(path==='orderId')text=currentOrder?.code||'订单已不可见';
      else if(path==='customerId')text=!canReadCustomers?uiText('已隐藏'):(state?.customers.find(c=>c.id===value)?.name||'客户已不可见');
      else if(!canReadProfit&&key==='markupPercent')text=uiText('已隐藏');
      else if(/^lines\.\d+\.id$/.test(path)){
        const line=state?.orderLines.find(line=>line.id===value&&line.orderId===currentOrder?.id)??currentOrder?.governance?.changeDraft?.lines.find(line=>line.id===value);
        const proposed=Array.isArray(command.payload.lines)?command.payload.lines.find(line=>line?.id===value):undefined;
        const proposedName=typeof proposed?.style==='string'&&proposed.style||typeof proposed?.name==='string'&&proposed.name;
        text=line?.style||line?.name||proposedName||'新增条目';
      }
      else if(key==='ownerId'||key==='receiverId')text=state?.members?.find(m=>m.userId===value)?.name||'负责人已不可见';
      else if(orderContract&&/^lines\.\d+\.price$/.test(path))text=typeof value==='number'&&Number.isFinite(value)?value.toFixed(2)+' '+String(contractPatch?.currency||currentOrder?.governance?.changeDraft?.orderPatch?.currency||currentOrder?.currency||''):'金额无效';
      else if(/^(governance|input)\.confirmationFileIds\.\d+$/.test(path))text=state?.files.find(f=>f.id===value)?.name||'附件已不可见';
      else if(/^(governance|input)\.confirmationEmailIds\.\d+$/.test(path)){const msg=canReadEmails?state?.email?.messages?.find(m=>m.id===value):undefined;text=msg&&!messageTouchesHiddenSide(state,msg,canReadCustomers,canReadSuppliers,hiddenSideForProposal)?(msg.subject||'（无主题）'):msg?uiText('已隐藏'):'已关联确认邮件（不可查看）';}
      else if(key==='sourceProductId')text=value?state?.market.products.find(p=>p.id===value)?.name||'产品已不可见':'未指定';
      else if(key==='sourceDevId')text=value?state?.devs.find(d=>d.id===value)?.code||'开发案已不可见':'未指定';
      else if(key==='sourceVersionId')text=value?state?.versions.find(v=>v.id===value)?.label||'版本已不可见':'未指定';
      else if(key==='sourceQuotationId')text=value?state?.market.quotations.find(q=>q.id===value)?.code||'报价已不可见':'未指定';
      else if(key==='sourceQuotationLineId')text=value?state?.market.quotations.flatMap(q=>q.lines).find(l=>l.id===value)?.name||'报价条目已不可见':'未指定';
      else if(path==='type'||key==='group'||path.endsWith('breakdown.kind'))text=({garment:'成衣',fabric:'面料'} as Record<string,string>)[text]||text;
      else if(key==='tradeScope')text=({domestic:'国内贸易（内销）',export:'外贸出口'} as Record<string,string>)[text]||text;
      else if(key==='shippingQuantityBasisKind')text=({independent:'另做/额外样品，不扣大货',included:'大货内随货出运'} as Record<string,string>)[text]||text;
      else if(/^(governance|input)\.kind$/.test(path))text=({external:'外部客户订单',internal:'内部用途订单'} as Record<string,string>)[text]||text;
      else if(key==='paymentMethod')text=paymentMethodLabel(text);
      else if(key==='quantityBasis')text=({total:'按总量',size:'按尺码'} as Record<string,string>)[text]||text;
      else if(typeof value==='boolean')text=value?'是':'否';
      if(!text)text='未填写';
    }
    if(development){
      field=path.split('.').filter(p=>p!=='values').map(p=>/^\d+$/.test(p)?'第'+p+'项':DEVELOPMENT_LABEL[p]||FIELD_LABEL[p]||'补充项').join(' · ');
      if(path==='draftId')text=state?.drafts.find(d=>d.id===value)?.values.name||'开发草稿';
      else if(/^fileIds\.\d+$/.test(path)&&state)text=state.files.find(f=>f.id===value)?.name||'附件已不可见';
      else if((path==='values.customer'||path==='values.customerId')&&!canReadCustomers)text=uiText('已隐藏');
      else if((/^(?:values\.)?factories\.\d+$/.test(path)||path==='values.factory'||/^(?:values\.)?stages\.\d+\.factoryId$/.test(path))&&!canReadSuppliers)text=uiText('已隐藏');
      else if(path==='values.kind')text=({new:'全新开发',rev:'基于已有改版',copy:'复制其他客户款'} as Record<string,string>)[text]||text;
      else if(path==='values.domain')text=({garment:'成衣',fabric:'面料'} as Record<string,string>)[text]||text;
      else if(typeof value==='boolean')text=value?'是':'否';
      else if(text==='[]')text='未指定';
      if(!text)text='未填写';
    }
    if(quotation){
      field=path.split('.').filter(p=>p!=='input').map(p=>/^\d+$/.test(p)?'第'+p+'项':QUOTATION_LABEL[p]||FIELD_LABEL[p]||'补充项').join(' · ');
      if(path==='id'||path==='input.previousId')text=state?.market.quotations.find(q=>q.id===value)?.code||'报价已不可见';
      else if(path==='input.customerId')text=!canReadCustomers?uiText('已隐藏'):(state?.customers.find(c=>c.id===value)?.name||'客户已不可见');
      else if(!canReadCost&&/(?:^|\.)(cost|unitCost|fabricCost|baseCost)$/.test(path))text=uiText('已隐藏');
      else if(!canReadProfit&&/(?:^|\.)(strategyBasis|margin|targetMargin|grossMargin|marginFloor|minMargin)$/.test(path))text=uiText('已隐藏');
      else if(!canReadSuppliers&&/(?:^|\.)(supplierId|supplier|supplierName|factory|factoryName)$/.test(path))text=uiText('已隐藏');
      else if(/^input\.fileIds\.\d+$/.test(path))text=state?.files.find(f=>f.id===value)?.name||'附件已不可见';
      else if(/\.productId$/.test(path))text=value?state?.market.products.find(p=>p.id===value)?.name||'产品已不可见':'未指定';
      else if(/\.sourceDevId$/.test(path))text=value?state?.devs.find(d=>d.id===value)?.code||'开发案已不可见':'未指定';
      else if(/\.sourceVersionId$/.test(path))text=value?state?.versions.find(v=>v.id===value)?.label||'版本已不可见':'未指定';
      else if(typeof value==='boolean')text=value?'是':'否';
      else if(text==='[]')text='未指定';
      if(!text)text='未填写';
    }
    if(rfqCommand){
      const key=path.split('.').at(-1);
      field=path.split('.').filter(p=>p!=='input').map(p=>/^\d+$/.test(p)?'第'+p+'项':RFQ_LABEL[p]||FIELD_LABEL[p]||'补充项').join(' · ');
      if(path==='id')text=rfq?.code||'询价单已不可见';
      else if(path==='quoteId'){const q=rfq?.quotes.find(q=>q.id===value);const supText=!canReadSuppliers?uiText('已隐藏'):(q?.supplier||'');const priceText=(rfq?.priceMasked||!canReadProcurementPrice)?uiText('已隐藏'):`${q?.price} ${q?.currency}/${rfq?.unit}`;text=q?`${supText} · ${priceText}`:'报价已不可见';}
      else if(key==='supplierId'||/supplierIds\.\d+$/.test(path))text=!canReadSuppliers?uiText('已隐藏'):(state?.market.suppliers.find(s=>s.id===value)?.name||rfq?.quotes.find(q=>q.supplierId===value)?.supplier||'供应商已不可见');
      else if(!canReadSuppliers&&(key==='destination'||key==='location')&&typeof value==='string')text=maskSupplierLocation(value,state,false);
      else if(!canReadProcurementPrice&&(key==='price'||key==='unitPrice'))text=uiText('已隐藏');
      else if(/fileIds\.\d+$/.test(path))text=state?.files.find(f=>f.id===value)?.name||'附件已不可见';
      else if(key==='orderId')text=state?.orders.find(o=>o.id===value)?.code||'订单已不可见';
      else if(key==='lineId'){const line=state?.orderLines.find(l=>l.id===value);text=line?.style||line?.name||'条目已不可见';}
      else if(key==='kind')text=({processing:'加工服务',finished:'成品',material:'材料'} as Record<string,string>)[text]||text;
      else if(typeof value==='boolean')text=value?'是':'否';
      else if(text==='[]')text='未指定';
      if(!text)text='未填写';
    }
    if (!orderCreate && !orderContract && !development && !quotation && !rfqCommand) {
      const key = path.split('.').at(-1) ?? '';
      const isProcCmd = command.type.startsWith('fulfillment.procurement.');
      const isSupCmd = command.type.startsWith('market.supplier.') || command.type.startsWith('supplier.');
      const isCustCmd = command.type.startsWith('market.customer.') || command.type.startsWith('customer.');
      const isEmailCmd = command.type.startsWith('email.');
      const isFabricCostCmd = command.type.startsWith('platform.pricing.') || command.type.startsWith('platform.pricingParams.') || command.type.startsWith('platform.fabricCost.') || command.type.startsWith('pricing.') || command.type === 'fabric.cost.save';
      const isBomCostCmd = command.type.startsWith('platform.bom.') || command.type.startsWith('bom.');
      const isMarginCmd = command.type.startsWith('market.marginFloor.');
      const isCompanyBankCmd = command.type.startsWith('finance.account.') || command.type === 'settings.update';
      const isSupplierBankCmd = command.type.startsWith('market.supplier.bank.') || command.type.startsWith('payable.request.') || command.type.startsWith('payable.payment.');
      if (!canReadEmails && isEmailCmd && ['subject', 'body', 'text', 'html', 'to', 'cc', 'bcc', 'from', 'snippet', 'preview'].includes(key)) {
        text = uiText('已隐藏');
      } else if (!canReadCompanyBank && isCompanyBankCmd && ['accountNo', 'bankAccount', 'swift', 'bankName', 'bankAddress'].includes(key)) {
        text = uiText('已隐藏');
      } else if (!canReadSupplierBank && isSupplierBankCmd && ['accountNo', 'bankAccount', 'swift', 'bankName', 'accountName', 'verification'].includes(key)) {
        text = uiText('已隐藏');
      } else if (!canReadSuppliers && isSupplierBankCmd && ['accountName', 'verification'].includes(key)) {
        text = uiText('已隐藏');
      } else if (!canReadProfit && (['margin', 'targetMargin', 'grossMargin', 'profit', 'profitRate', 'marginFloor', 'minMargin', 'floor', 'markupPercent', 'strategyBasis'].includes(key) || (isMarginCmd && ['value', 'percent', 'rate', 'min'].includes(key)))) {
        text = uiText('已隐藏');
      } else if (!canReadProcurementPrice && isProcCmd && ['price', 'unitPrice', 'amount', 'totalAmount', 'cost', 'unitCost'].includes(key)) {
        text = uiText('已隐藏');
      } else if (!canReadBomCost && isBomCostCmd && ['cost', 'unitCost', 'bomCost', 'materialCost', 'laborCost', 'overheadCost', 'cmtCost', 'trimCost', 'price', 'unitPrice', 'amount', 'rate', 'value', 'lossRate', 'wastageRate'].includes(key)) {
        text = uiText('已隐藏');
      } else if (!canReadFabricCost && isFabricCostCmd && ['cost', 'unitCost', 'fabricCost', 'baseCost', 'netCost', 'materialCost', 'laborCost', 'overheadCost', 'price', 'unitPrice', 'amount', 'rate', 'value', 'lossRate', 'wastageRate'].includes(key)) {
        text = uiText('已隐藏');
      } else if (!canReadCost && ['cost', 'unitCost', 'fabricCost', 'baseCost', 'netCost', 'bomCost', 'materialCost', 'laborCost', 'overheadCost', 'cmtCost', 'trimCost'].includes(key)) {
        text = uiText('已隐藏');
      } else if (!canReadSuppliers && (
        ['supplier', 'supplierName', 'factory', 'factoryName', 'vendor'].includes(key)
        || (key === 'broker' && command.type.startsWith('fulfillment.customs.'))
        || ((key === 'address' || key === 'capabilities') && isSupCmd)
        || (key === 'contact' && (command.type.startsWith('fulfillment.qc.') || isSupCmd))
        || (key === 'name' && isSupCmd)
      )) {
        text = uiText('已隐藏');
      } else if (!canReadCustomers && (['customer', 'customerName', 'payer', 'consignee', 'recipient', 'address'].includes(key) || (key === 'name' && isCustCmd))) {
        text = uiText('已隐藏');
      } else if (!canReadSuppliers && (key === 'destination' || key === 'location') && typeof value === 'string') {
        text = maskSupplierLocation(value, state, false, { isFactorySite: command.type.startsWith('fulfillment.qc.') });
      } else if (typeof value === 'boolean') {
        text = uiText(value ? '是' : '否');
      } else if (typeof value === 'string') {
      if (key === 'tradeScope') {
        text = uiText(({ domestic: '国内贸易（内销）', export: '外贸出口' } as Record<string, string>)[text] || text);
      } else if (key === 'shippingQuantityBasisKind') {
        text = uiText(({ independent: '另做/额外样品，不扣大货', included: '大货内随货出运' } as Record<string, string>)[text] || text);
      } else if (key === 'type' && (text === 'garment' || text === 'fabric')) {
        text = uiText(({ garment: '成衣', fabric: '面料' } as Record<string, string>)[text]);
      } else if (key === 'mode' && (text === 'sea' || text === 'air' || text === 'land' || text === 'domestic')) {
        text = uiText(({ sea: '海运', air: '空运', land: '汽运 / 陆运', domestic: '国内物流' } as Record<string, string>)[text]);
      } else if (key === 'paymentMethod') {
        text = paymentMethodLabel(text);
      } else if (command.type.startsWith('fulfillment.procurement.') && key === 'kind') {
        text = uiText(({ processing: '加工服务', finished: '成品', material: '材料' } as Record<string, string>)[text] || text);
      } else if (key === 'materialKind') {
        text = uiText(({ fabric: '面料', trims: '辅料', greige: '坯布', yarn: '纱线', packaging: '包材' } as Record<string, string>)[text] || text);
      } else if (/^(?:.*\.)?confirmationEmailIds\.\d+$/.test(path)) {
        const msg = canReadEmails ? state?.email?.messages?.find(m => m.id === value) : undefined;
        text = msg && !messageTouchesHiddenSide(state, msg, canReadCustomers, canReadSuppliers, hiddenSideForProposal) ? (msg.subject || '（无主题）') : msg ? uiText('已隐藏') : '已关联确认邮件（不可查看）';
      } else if (state) {
        // 采购收货/退货命令里的 receiptId 指向采购收货记录，不能误标成财务“到账”
        if (command.type.startsWith('fulfillment.procurement.') && key === 'receiptId') {
          field = '收货记录';
          const rec = state.fulfillment.receipts.find(r => r.id === value);
          const po = rec ? state.fulfillment.purchases.find(p => p.id === rec.purchaseId) : undefined;
          text = rec ? `${po?.code ? po.code + ' · ' : ''}${rec.quantity} ${po?.unit || ''}`.trim() : '收货记录已不可见';
        } else if (command.type.startsWith('market.quotation.') && path === 'id') {
          field = '报价单';
          text = state.market.quotations.find(q => q.id === value)?.code || '报价已不可见';
        } else if (command.type === 'market.quotation.convert' && /^lineIds\.\d+$/.test(path)) {
          const quote = state.market.quotations.find(q => q.id === command.payload.id);
          const qLine = quote?.lines.find(l => l.id === value) ?? state.market.quotations.flatMap(q => q.lines).find(l => l.id === value);
          text = qLine ? (qLine.name || qLine.style || text) : '报价条目已不可见';
        } else if (command.type.startsWith('fulfillment.shipments.') && path === 'id') {
          field = '出运批次';
          text = state.fulfillment.shipments.find(s => s.id === value)?.code || '出运已不可见';
        } else if (command.type.startsWith('fulfillment.shippingPlans.') && path === 'id') {
          field = '出运计划';
          const plans = (state.fulfillment as typeof state.fulfillment & { shippingPlans?: Array<{ id: string; code: string }> }).shippingPlans;
          text = plans?.find(p => p.id === value)?.code || '出运计划已不可见';
        } else if (command.type.startsWith('fulfillment.procurement.') && path === 'id') {
          field = '采购合同';
          text = state.fulfillment.purchases.find(p => p.id === value)?.code || '采购合同已不可见';
        } else if (command.type.startsWith('payable.deduction.') && path === 'id') {
          field = '索赔扣款';
          text = state.payables?.deductions?.find(d => d.id === value)?.code || '索赔扣款已不可见';
        } else if (key === 'ownerId' || key === 'assigneeId') {
          text = state.members?.find(m => m.userId === value)?.name || '负责人已不可见';
        } else if (/^(?:.*\.)?(fileIds|confirmationFileIds)\.\d+$/.test(path)) {
          text = state.files.find(f => f.id === value)?.name || '附件已不可见';
        } else if (key === 'customerId') {
          text = !canReadCustomers ? uiText('已隐藏') : (state.customers.find(c => c.id === value)?.name || text);
        } else if (key === 'supplierId' || key === 'deliverToSupplierId') {
          text = !canReadSuppliers ? uiText('已隐藏') : (state.market.suppliers.find(s => s.id === value)?.name || text);
        } else if (key === 'warehouseId' || key === 'toWarehouseId' || key === 'fromWarehouseId') {
          const wh = state.fulfillment.warehouses?.find(w => w.id === value);
          text = !canReadSuppliers && wh && (wh.custodian === 'supplier' || Boolean(wh.supplierId))
            ? uiText('已隐藏')
            : (wh?.name || text);
        } else if (key === 'orderId') {
          text = state.orders.find(o => o.id === value)?.code || text;
        } else if (key === 'lineId') {
          const line = state.orderLines.find(l => l.id === value);
          text = line ? (line.style || line.name || text) : text;
        } else if (key === 'purchaseId') {
          text = state.fulfillment.purchases.find(p => p.id === value)?.code || text;
        } else if (key === 'productionId') {
          const prod = state.productions.find(p => p.id === value);
          text = prod?.code || prod?.name || text;
        } else if (key === 'shipmentId') {
          text = state.fulfillment.shipments.find(s => s.id === value)?.code || text;
        } else if (key === 'stockId') {
          const lot = state.fulfillment.stock.find(st => st.id === value);
          text = lot ? `${lot.batchNumber || lot.name || value}${lot.batchNumber && lot.name ? ' · ' + lot.name : ''}` : text;
        } else if (key === 'billId') {
          text = state.payables?.bills.find(b => b.id === value)?.code || text;
        } else if (key === 'invoiceId') {
          text = state.invoices.find(i => i.id === value)?.code || text;
        } else if (key === 'receiptId') {
          text = state.receipts.find(r => r.id === value)?.code || text;
        } else if (key === 'recoveryId') {
          const claim = state.platform.claims.find(c => (c.coordination?.recoveries || []).some(rec => rec.id === value));
          text = claim ? `${claim.code} 追偿` : text;
        } else if (key === 'reviewId') {
          const [kind, entityId] = value.split(':');
          const resolved = kind === 'quotation' ? state.market.quotations.find(q => q.id === entityId)?.code
            : kind === 'order' ? state.orders.find(o => o.id === entityId)?.code
            : kind === 'procurement' ? state.fulfillment.purchases.find(p => p.id === entityId)?.code
            : kind === 'paymentRequest' ? state.payables?.requests?.find(r => r.id === entityId)?.code
            : undefined;
          if (resolved) text = resolved;
        }
      }
      }
    }
    const maskedText = maskProposalText(text);
    rows.push({ field, path, value: !full && maskedText.length > 200 ? maskedText.slice(0, 200) + '…' : maskedText });
  };
  walk(command.payload, '');
  return { rows, omitted };
}

export type ProposalAccountRow = { label: string; after: string; before?: string; mono?: boolean };

/**
 * 收款账户类提议逐项对照原值与新值。账号必须完整显示：摘要只有“修改银行账户”或尾号，本人无法据此核对收款去向。
 * 原记录不在本人可见范围时只列新值，不猜测原值。
 */
export function proposalAccountRows(command: AgentProposal['command'], state?: MistState | null, visibility?: ProposalVisibilityOptions): ProposalAccountRow[] | null {
  const canReadSuppliers = visibility?.canReadSuppliers ?? true;
  const canReadCompanyBank = visibility?.canReadCompanyBank ?? visibility?.canReadBankAccount ?? true;
  const canReadSupplierBank = visibility?.canReadSupplierBank ?? visibility?.canReadBankAccount ?? true;
  const p = command.payload as Record<string, unknown>, s = (v: unknown) => v === undefined || v === null ? '' : String(v).trim();
  const row = (label: string, after: unknown, before?: unknown, mono = false): ProposalAccountRow => ({ label, after: s(after), ...(before === undefined ? {} : { before: s(before) }), ...(mono ? { mono } : {}) });
  if (command.type === 'finance.account.save') {
    const old = p.id && canReadCompanyBank ? state?.bankAccounts?.find(a => a.id === p.id) : undefined;
    return [row('账户名称', p.name, old?.name), row('开户行', canReadCompanyBank ? p.bankName : uiText('已隐藏'), old?.bankName), row('银行账号', canReadCompanyBank ? s(p.accountNo).replace(/\s+/g, '') : uiText('已隐藏'), old?.accountNo, canReadCompanyBank),
      row('币种', s(p.currency).toUpperCase(), old?.currency), row('期初日期', p.openingDate, old?.openingDate), row('期初余额', canReadCompanyBank ? p.openingBalance : uiText('已隐藏'), old?.openingBalance)];
  }
  const profile = (p.companyProfile && typeof p.companyProfile === 'object' ? p.companyProfile : undefined) as Record<string, unknown> | undefined;
  if (command.type === 'settings.update' && profile && ['bankName', 'bankAccount', 'swift', 'bankAddress'].some(k => profile[k] !== undefined)) {
    const old = canReadCompanyBank ? state?.settings?.companyProfile : undefined;
    return [row('开户行', canReadCompanyBank ? (profile.bankName ?? old?.bankName) : uiText('已隐藏'), old?.bankName), row('银行账号', canReadCompanyBank ? s(profile.bankAccount ?? old?.bankAccount).replace(/\s+/g, '') : uiText('已隐藏'), old?.bankAccount, canReadCompanyBank),
      row('SWIFT', canReadCompanyBank ? s(profile.swift ?? old?.swift).toUpperCase() : uiText('已隐藏'), old?.swift, canReadCompanyBank), ...(profile.bankAddress !== undefined || old?.bankAddress ? [row('开户行地址', canReadCompanyBank ? (profile.bankAddress ?? old?.bankAddress) : uiText('已隐藏'), old?.bankAddress)] : [])];
  }
  if (command.type === 'market.supplier.bank.save') {
    const supplier = state?.market?.suppliers?.find(x => x.id === p.supplierId), currency = s(p.currency).toUpperCase();
    const canSeeSupIdentityAndBank = canReadSuppliers && canReadSupplierBank;
    const old = canSeeSupIdentityAndBank ? supplier?.bankAccounts?.find(a => a.state === 'active' && a.currency === currency) : undefined;
    return [row('供应商', !canReadSuppliers ? uiText('已隐藏') : (supplier?.name || p.supplierId)), row('币种', currency), row('账户名称', canSeeSupIdentityAndBank ? p.accountName : uiText('已隐藏'), old?.accountName), row('开户行', canReadSupplierBank ? p.bankName : uiText('已隐藏'), old?.bankName),
      row('银行账号', canReadSupplierBank ? s(p.accountNo).replace(/\s+/g, '') : uiText('已隐藏'), old?.accountNo, canReadSupplierBank), ...(p.swift || old?.swift ? [row('SWIFT', canReadSupplierBank ? s(p.swift).toUpperCase() : uiText('已隐藏'), old?.swift, canReadSupplierBank)] : []), row('核实记录', canSeeSupIdentityAndBank ? p.verification : uiText('已隐藏'))];
  }
  return null;
}

/**
 * 本人确认 Agent 提议：确认后由服务端按本人身份执行提议里的原命令（完整权限与业务校验），失败时提议保持待确认。
 * 中、高风险都列出将要执行的具体内容；高风险另须本人密码。拒绝只记录结论，不改业务。
 */
export function AgentProposalDialog(props: {
  proposal: AgentProposal | undefined; state?: MistState | null; incomingAccess?:DevelopmentIncomingAccess; referenceAccess?:DevelopmentReferenceAccess; taskClosePlans?:Record<string,DevelopmentTaskClosePlan>; commercialSampleLoanSources?:MistWorkspaceEnvelope['commercialSampleLoanSources']; canConfirmShippingBasis?:boolean; scopeKey?: string; onClose: () => void; run: (command: MistCommand, options?: { reauth?: { password: string }; signature?: { svg: string }; expectedRevision?: number }) => Promise<unknown>; getRevision?: () => number | undefined; revision?: number; onDone: (message: string) => void; onRejection?: (message: string) => void; pendingRequestId?:string; pendingDecision?:'confirm'|'reject'; onRecoverOriginal?:(requestId:string)=>Promise<boolean>; onReplayOriginal?:(requestId:string)=>Promise<boolean>;
}) {
  const { proposal, state, incomingAccess, referenceAccess, taskClosePlans, commercialSampleLoanSources, canConfirmShippingBasis = false, scopeKey = '', onClose, run, getRevision, revision, onDone, onRejection, pendingRequestId, pendingDecision, onRecoverOriginal, onReplayOriginal } = props;
  const ws = useProposalWorkspaceHook();
  const session = useProposalSessionHook();
  const effectiveScopeKey = JSON.stringify([scopeKey, session?.sessionKey ?? '', session?.user?.id ?? '', ws?.workspace?.id ?? '']);
  const hasExplicitRevisionProp = Object.prototype.hasOwnProperty.call(props, 'revision');
  const renderedRevision = hasExplicitRevisionProp ? validRevision(revision) : validRevision(ws?.workspace?.revision);
  const hasGetRevision = !hasExplicitRevisionProp && typeof getRevision === 'function';
  const [note, setNote] = React.useState(''), [busy, setBusy] = React.useState(false), [failure, setFailure] = React.useState(''), [password, setPassword] = React.useState(''), [signature, setSignature] = React.useState<SignatureValue | null>(null);
  const [pendingFailure,setPendingFailure]=React.useState(false),failureRef=React.useRef<HTMLDivElement>(null),alive=React.useRef(false),busyLockRef=React.useRef<object|null>(null);
  const [missingReceiptId,setMissingReceiptId]=React.useState<string>();
  const active=React.useRef({scope:effectiveScopeKey,id:proposal?.id});
  const activeScopeRef=React.useRef(effectiveScopeKey);
  const activeProposalIdRef=React.useRef(proposal?.id);
  const scopeEpochRef=React.useRef(0);
  const renderedRevisionRef=React.useRef<number|undefined>(renderedRevision);
  const getRevisionRef=React.useRef<(() => number | undefined) | undefined>(getRevision);
  const lastReceiptRevisionRef=React.useRef<number|undefined>(undefined);
  const consumedRevisionRef=React.useRef<number|undefined>(undefined);
  const openRevisionRef=React.useRef<number|undefined>(undefined);
  const hasCapturedOpenRef=React.useRef(false);
  const computeLiveRevision=(sourceOverride?: number | undefined)=>{
    if (hasExplicitRevisionProp) return renderedRevisionRef.current;
    const fromGetter=validRevision(ws?.getLiveRevision?.());
    const rawProp=sourceOverride!==undefined?validRevision(sourceOverride):renderedRevisionRef.current;
    const fromProp=fromGetter!==undefined&&rawProp!==undefined?Math.max(fromGetter,rawProp):(fromGetter??rawProp);
    const fromReceipt=lastReceiptRevisionRef.current;
    const candidate=fromProp!==undefined&&fromReceipt!==undefined?Math.max(fromProp,fromReceipt):(fromReceipt??fromProp);
    const consumed=consumedRevisionRef.current;
    if(candidate!==undefined&&consumed!==undefined&&candidate<=consumed)return undefined;
    return candidate;
  };
  const noteReceiptRevision=(receipt:unknown,usedRevision:number|undefined)=>{
    if(hasExplicitRevisionProp)return;
    if(usedRevision===undefined&&!hasGetRevision&&renderedRevisionRef.current===undefined)return;
    const nextRev=validRevision((receipt as {revision?:unknown}|null)?.revision);
    if(nextRev!==undefined){
      lastReceiptRevisionRef.current=lastReceiptRevisionRef.current===undefined?nextRev:Math.max(lastReceiptRevisionRef.current,nextRev);
      if(consumedRevisionRef.current!==undefined&&nextRev>consumedRevisionRef.current)consumedRevisionRef.current=undefined;
      return;
    }
    if(usedRevision!==undefined){
      consumedRevisionRef.current=consumedRevisionRef.current===undefined?usedRevision:Math.max(consumedRevisionRef.current,usedRevision);
    }
  };
  React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;busyLockRef.current=null;};},[]);
  React.useLayoutEffect(()=>{
    alive.current=true;
    getRevisionRef.current=getRevision;
    renderedRevisionRef.current=renderedRevision;
    const scopeChanged=activeScopeRef.current!==effectiveScopeKey;
    const proposalChanged=activeProposalIdRef.current!==proposal?.id;
    if(scopeChanged){
      activeScopeRef.current=effectiveScopeKey;
      scopeEpochRef.current+=1;
      lastReceiptRevisionRef.current=undefined;
      consumedRevisionRef.current=undefined;
      openRevisionRef.current=undefined;
      hasCapturedOpenRef.current=false;
      busyLockRef.current=null;
    }
    if(!hasExplicitRevisionProp&&!hasGetRevision&&renderedRevision!==undefined&&consumedRevisionRef.current!==undefined&&renderedRevision>consumedRevisionRef.current){
      consumedRevisionRef.current=undefined;
    }
    if(scopeChanged||proposalChanged){
      activeProposalIdRef.current=proposal?.id;
      active.current={scope:effectiveScopeKey,id:proposal?.id};
      hasCapturedOpenRef.current=false;
      openRevisionRef.current=undefined;
    }
    if(!proposal?.id){
      openRevisionRef.current=undefined;
      hasCapturedOpenRef.current=false;
    }else if(!hasCapturedOpenRef.current&&!hasGetRevision){
      openRevisionRef.current=computeLiveRevision();
      hasCapturedOpenRef.current=true;
    }
    if(failure)failureRef.current?.scrollIntoView?.({block:'nearest'});
  },[effectiveScopeKey,proposal?.id,renderedRevision,hasGetRevision,getRevision,failure]);
  // 兼容旧 getRevision 回调：不在 render/子 layoutEffect 期读取父 ref，改为父 layoutEffect 提交后的 useEffect 捕获。
  React.useEffect(()=>{
    if(!hasGetRevision||!proposal?.id||hasCapturedOpenRef.current)return;
    const getterRev=validRevision(getRevisionRef.current?.());
    if(getterRev===undefined){
      openRevisionRef.current=undefined;
      hasCapturedOpenRef.current=true;
      return;
    }
    if(consumedRevisionRef.current!==undefined&&getterRev>consumedRevisionRef.current){
      consumedRevisionRef.current=undefined;
    }
    openRevisionRef.current=computeLiveRevision(getterRev);
    hasCapturedOpenRef.current=true;
  },[effectiveScopeKey,proposal?.id,hasGetRevision,getRevision]);
  React.useEffect(() => { busyLockRef.current=null; setNote(''); setFailure(''); setPassword(''); setSignature(null);setPendingFailure(false);setMissingReceiptId(undefined);setBusy(false); }, [proposal?.id,effectiveScopeKey]);
  const hasPerm = typeof session?.hasPermission === 'function' ? (p: string) => session.hasPermission(p) : () => true;
  const canReadSuppliers = !session || hasPerm('suppliers:read');
  const canReadCustomers = !session || hasPerm('relations:read');
  const canReadProcurementPrice = !session || hasPerm('procurement:write') || hasPerm('reports:admin');
  const canReadCost = !session || hasPerm('sensitive:cost') || hasPerm('pricing:read') || hasPerm('pricing:admin') || hasPerm('reports:admin') || hasPerm('quotations:approve');
  const canReadFabricCost = !session || hasPerm('sensitive:cost') || hasPerm('pricing:admin');
  const canReadBomCost = !session || hasPerm('sensitive:cost') || hasPerm('bom:write') || hasPerm('bom:admin') || hasPerm('reports:admin');
  const canReadProfit = !session || hasPerm('sensitive:profit');
  const canReadEmails = !session || hasPerm('emails:read');
  const canReadCompanyBank = !session || hasPerm('vouchers:write');
  const canReadSupplierBank = !session || hasPerm('invoices:write') || hasPerm('vouchers:read') || hasPerm('vouchers:write');
  const hiddenSourceKeys = React.useMemo(() => new Set(ws?.workspace?.access?.hidden?.map(section => section.key) ?? []), [ws?.workspace?.access?.hidden]);
  const sourceCheckOpts: ProposalSourceCheckOptions = { canReadCustomers, canReadSuppliers, hiddenKeys: hiddenSourceKeys };
  const proposalVisibility: ProposalVisibilityOptions = { canReadSuppliers, canReadCustomers, canReadProcurementPrice, canReadCost, canReadFabricCost, canReadBomCost, canReadProfit, canReadEmails, canReadCompanyBank, canReadSupplierBank, canReadBankAccount: canReadSupplierBank };
  const incoming=proposal?incomingProposalDetails(proposal.command,state,incomingAccess,businessNow().toISOString(),{canReadSuppliers,canReadCustomers}):null;
  const sourceReview=proposal?(developmentReferenceProposalDetails(proposal.command,state,referenceAccess,businessNow().toISOString(),{canReadSuppliers,canReadCustomers})||commercialSampleProposalDetails(proposal.command,state,commercialSampleLoanSources,canConfirmShippingBasis,businessNow().toISOString(),{canReadCustomers,canReadSuppliers})||developmentTaskProposalDetails(proposal.command,state,taskClosePlans,{canReadSuppliers,canReadCustomers})||shippingSampleProposalDetails(proposal.command,state,canConfirmShippingBasis,{canReadCustomers,canReadSuppliers})):null;
  const sourceBasis=React.useRef({key:'',fingerprint:''}),sourceKey=effectiveScopeKey+':'+proposal?.id;
  if(sourceBasis.current.key!==sourceKey)sourceBasis.current={key:sourceKey,fingerprint:''};
  if(sourceReview&&!sourceReview.reason&&!sourceBasis.current.fingerprint)sourceBasis.current.fingerprint=sourceReview.fingerprint;
  const sourceChanged=!!sourceReview?.fingerprint&&!!sourceBasis.current.fingerprint&&sourceReview.fingerprint!==sourceBasis.current.fingerprint;
  const incomingBasis=React.useRef({key:'',fingerprint:''}),incomingKey=effectiveScopeKey+':'+proposal?.id;
  if(incomingBasis.current.key!==incomingKey)incomingBasis.current={key:incomingKey,fingerprint:''};
  if(incoming&&!incoming.reason&&!incomingBasis.current.fingerprint)incomingBasis.current.fingerprint=incoming.fingerprint;
  const incomingChanged=!!incoming?.fingerprint&&!!incomingBasis.current.fingerprint&&incomingBasis.current.fingerprint!==incoming.fingerprint;
  if (!proposal) return null;
  const mail = mailProposalDetails(proposal, state, { canReadCustomers, canReadSuppliers, canReadEmails });
  const reopening=reopenProposalDetails(proposal.command,state,{canReadCustomers,canReadSuppliers});
  // 风险等级与服务端共用 agentProposalRisk：未登记的普通写入按中风险，付款、核销、审批等按高风险须输入密码。服务端仍会独立校验档位、密码与原业务权限。
  const risk = agentProposalRisk(proposal, state), detailed = risk !== 'low' && !mail;
  const account = detailed ? proposalAccountRows(proposal.command, state, proposalVisibility) : null;
  const orderCreate=proposal.command.type==='order.create';
  const fields = incoming?{rows:incoming.rows,omitted:0}:sourceReview?{rows:sourceReview.rows,omitted:0}:detailed ? proposalFieldChanges(proposal.command, risk === 'high'||orderCreate, state, proposalVisibility) : { rows: [], omitted: 0 };
  const draftSourceMissing=draftSaveSourceMissing(proposal.command,state,sourceCheckOpts);
  const quoteSourceMissing=quotationSourceMissing(proposal.command,state,sourceCheckOpts);
  const rfqSourceUnavailable=rfqSourceMissing(proposal.command,state,sourceCheckOpts);
  const orderSourceUnavailable=orderSourceMissing(proposal.command,state,sourceCheckOpts);
  const partyBlockedReason=proposalPartyBlocker(proposal.command,state,sourceCheckOpts);
  // 公司收款账户只对照银行字段；同一命令里的其他设置仍逐项列出。
  const changes = account && proposal.command.type !== 'settings.update' ? [] : account ? fields.rows.filter(r => !/^companyProfile\.(bankName|bankAccount|swift|bankAddress)$/.test(r.path)) : fields.rows;
  const incomplete = (risk === 'high'||orderCreate) && fields.omitted > 0;
  // Agent 起草的合同与资金类批准，由确认人本人当场签字；Agent 不能代签。
  const signing = commandRequiresSignature(proposal.command);
  const awaitingReceipt=pendingFailure||!!pendingRequestId;
  const externalLocked=Boolean(ws?.saving||ws?.pendingCreate||(ws?.pending&&!pendingRequestId));
  const recoveryLocked=busy||Boolean(ws?.saving||ws?.pendingCreate);
  const inputsLocked=busy||awaitingReceipt||externalLocked;
  const confirmBlocked=!!mail?.reason||!!reopening?.reason||!!incoming?.reason||incomingChanged||!!sourceReview?.reason
    ||sourceChanged||!!proposal.taskBlocked||!!proposal.unavailable||!!draftSourceMissing||quoteSourceMissing||rfqSourceUnavailable
    ||orderSourceUnavailable||!!partyBlockedReason||incomplete||(risk==='high'&&!password)||(signing&&!signature);
  const canReplay=!!pendingRequestId&&missingReceiptId===pendingRequestId&&!!onReplayOriginal
    &&(pendingDecision==='reject'||pendingDecision==='confirm'&&risk!=='high'&&!signing&&!confirmBlocked);
  const recoverOriginal=async(replay=false)=>{
    const action=replay?onReplayOriginal:onRecoverOriginal;
    if(!pendingRequestId||!action||busyLockRef.current||recoveryLocked||replay&&!canReplay)return;
    const operation=active.current;
    const boundScope=activeScopeRef.current;
    const boundEpoch=scopeEpochRef.current;
    const token={};
    busyLockRef.current=token;
    const current=()=>alive.current&&scopeEpochRef.current===boundEpoch&&activeScopeRef.current===boundScope&&active.current.scope===operation.scope&&(active.current===operation||active.current.id===undefined);
    setBusy(true);
    setFailure('');
    try {
      const confirmed=await action(pendingRequestId);
      if(!current())return;
      if(confirmed){setPendingFailure(false);setPassword('');setSignature(null);onDone('已核对原请求');onClose();}
      else {setMissingReceiptId(pendingRequestId);setFailure('暂未查到原回执');}
    } catch (problem) {
      if(current())setFailure(problem instanceof Error?problem.message:'原请求仍待核对');
    } finally { if(busyLockRef.current===token)busyLockRef.current=null; if(current())setBusy(false); }
  };
  const decide = async (command: MistCommand, message: string, reauth?: { password: string }, signed?: { svg: string }) => {
    if (busyLockRef.current||busy||awaitingReceipt||externalLocked) return;
    const operation=active.current;
    const boundScope=activeScopeRef.current;
    const boundEpoch=scopeEpochRef.current;
    const token={};
    busyLockRef.current=token;
    setBusy(true);
    setFailure('');
    const expectedRevision = validRevision(openRevisionRef.current);
    const sameScope=()=>alive.current&&scopeEpochRef.current===boundEpoch&&activeScopeRef.current===boundScope&&active.current.scope===operation.scope&&(active.current===operation||active.current.id===undefined);
    const options: { reauth?: { password: string }; signature?: { svg: string }; expectedRevision?: number } = {};
    if (reauth) options.reauth = reauth;
    if (signed) options.signature = signed;
    if (expectedRevision !== undefined) options.expectedRevision = expectedRevision;
    try {
      const receipt = await run(command, Object.keys(options).length > 0 ? options : undefined);
      if (!sameScope()) return;
      noteReceiptRevision(receipt, expectedRevision);
      openRevisionRef.current=undefined;hasCapturedOpenRef.current=false;
      setPassword(''); setSignature(null); onDone(message); onClose();
    }
    catch (error) {if(!alive.current||scopeEpochRef.current!==boundEpoch||activeScopeRef.current!==boundScope||active.current!==operation)return;const text=error instanceof Error?error.message:String(error),uncertain=!!(error as {mistPendingCommand?:unknown})?.mistPendingCommand;
      if(!uncertain){
        const errObj=error as {status?:unknown;statusCode?:unknown;code?:unknown}|null;
        if(((errObj?.status===409||errObj?.statusCode===409)&&(!errObj?.code||errObj?.code==='REVISION_CONFLICT'))||errObj?.code==='REVISION_CONFLICT'){
          consumedRevisionRef.current=undefined;
          const liveGetter=validRevision(ws?.getLiveRevision?.());
          const fallback=hasGetRevision?computeLiveRevision(validRevision(getRevisionRef.current?.())):computeLiveRevision();
          const refreshed=liveGetter!==undefined&&fallback!==undefined?Math.max(liveGetter,fallback):(liveGetter??fallback);
          if(refreshed!==undefined)openRevisionRef.current=refreshed;
        }
      }
      // The provider checks the synchronous intent and exact message; a rendered pending flag may lag a known rejection.
      if(!uncertain)onRejection?.(text);setPassword('');setPendingFailure(uncertain);if(text===failure)failureRef.current?.scrollIntoView?.({block:'nearest'});setFailure(text);
    }
    finally {if(busyLockRef.current===token)busyLockRef.current=null;if(sameScope())setBusy(false);}
  };
  const closeDialog=()=>{if(!busyLockRef.current&&!busy){openRevisionRef.current=undefined;hasCapturedOpenRef.current=false;onClose();}};
  return <Dialog open onClose={closeDialog} width={560} title={uiText('确认 Agent 提议')}
    footer={<><Button disabled={busy} onClick={closeDialog}>{uiText('稍后')}</Button>
      {pendingRequestId&&onRecoverOriginal&&<Button loading={busy} disabled={recoveryLocked} onClick={()=>void recoverOriginal()}>{uiText('核对原请求')}</Button>}
      {canReplay&&<Button variant="primary" disabled={recoveryLocked} onClick={()=>void recoverOriginal(true)}>{uiText('重试原操作')}</Button>}
      <Button data-ai-guide="agent-proposal.reject" data-ai-guide-label={uiText('拒绝')} disabled={inputsLocked} onClick={() => void decide({ type: 'agent.proposal.reject', payload: { id: proposal.id, ...(note.trim() ? { note: note.trim() } : {}) } }, '已拒绝提议')}>{uiText('拒绝')}</Button>
      <Button data-ai-guide="agent-proposal.confirm" data-ai-guide-label={uiText('确认执行')} variant={canReplay?'quiet':'primary'} loading={busy&&!awaitingReceipt} disabled={inputsLocked||confirmBlocked} onClick={() => void decide({ type: 'agent.proposal.confirm', payload: { id: proposal.id } }, '已确认并执行', risk === 'high' ? { password } : undefined, signing && signature ? { svg: signature.svg } : undefined)}>{uiText('确认执行')}</Button></>}>
    <div className="mist-col" data-agent-proposal-dialog data-ai-guide="agent-proposal.dialog" data-ai-guide-label={uiText('确认 Agent 提议')}>
      {(failure||awaitingReceipt) && <div ref={failureRef}><Banner tone={awaitingReceipt?'warn':'bad'} title={uiText(awaitingReceipt?'结果待核对':'没有执行')}>{uiText(failure)}</Banner></div>}
      {draftSourceMissing&&<Banner tone="warn" title={uiText('草稿或附件已不可见，请重新核对')} />}
      {quoteSourceMissing&&<Banner tone="warn" title={uiText('报价或来源资料已不可见，请重新核对')} />}
      {rfqSourceUnavailable&&<Banner tone="warn" title={uiText('询价或报价依据已不可用，请重新核对')} />}
      {orderSourceUnavailable&&<Banner tone="warn" title={uiText('订单或来源资料已不可见，请重新核对')} />}
      {partyBlockedReason&&<Banner tone="bad" title={uiText(partyBlockedReason)} />}
      {(incoming?.reason||incomingChanged)&&<Banner tone="warn" title={uiText(incoming?.reason||'来样或工厂任务已变化，请重新提出提议')} />}
      {(sourceReview?.reason||sourceChanged)&&<Banner tone="warn" title={uiText(sourceReview?.reason||'办理资料已变化，请重新提出提议')}/>}
      {reopening?.reason&&<Banner tone="warn" title={uiText(reopening.reason)} />}
      {proposal.taskBlocked && <Banner tone="warn" title={uiText(replaceHiddenCounterpartyNames(proposal.taskBlocked, collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms)))} />}
      <div className="mist-col" data-agent-proposal-summary>{(() => {
        if (incoming) return [incoming.title].map((line, i) => <span key={i}>{uiText(line)}</span>);
        if (sourceReview) return [sourceReview.title].map((line, i) => <span key={i}>{uiText(line)}</span>);
        if (reopening) return ['恢复开发案'].map((line, i) => <span key={i}>{uiText(line)}</span>);
        if (!canReadCustomers || !canReadSuppliers || !canReadProcurementPrice || !canReadEmails || !canReadCost || !canReadFabricCost || !canReadBomCost || !canReadProfit || !canReadCompanyBank || !canReadSupplierBank) {
          const display = formatProposalDisplay(proposal, state, proposalVisibility);
          return [display.title, ...display.subtitleLines].map((line, i) => <span key={i}>{line}</span>);
        }
        return dedupeProposalSummary(proposal.summary).map((line, i) => <span key={i}>{line}</span>);
      })()}</div>
      <KeyValue items={[{ label: uiText('提出'), value: `${proposal.agentIdentity?.name || 'Agent'} · ${safeBusinessDate(proposal.createdAt)}` }, { label: uiText('执行身份'), value: proposal.owner }]} />
      <div className="mist-row" data-agent-proposal-risk={risk} data-ai-guide="agent-proposal.risk" data-ai-guide-label={uiText('风险等级')}><Pill tone={risk === 'high' ? 'bad' : risk === 'medium' ? 'warn' : 'neutral'}>{uiText(AGENT_RISK_LABEL[risk])}</Pill></div>
      {account && <div className="mist-col" data-agent-proposal-account><span className="mist-cell-strong">{uiText('收款账户')}</span>
        <KeyValue items={account.map(r => {
          const show = (v: string) => r.mono && v ? <span className="mist-mono">{v}</span> : v || '—';
          return { label: r.label, value: r.before !== undefined && r.before !== r.after
            ? <span className="mist-col" data-changed><span>{show(r.after)}</span><span className="mist-sub">{uiText('原')} · {show(r.before)}</span></span>
            : show(r.after) };
        })} />
      </div>}
      {changes.length > 0 && <div className="mist-col" data-agent-proposal-changes><span className="mist-cell-strong">{uiText(incoming?'来样办理内容':sourceReview?'办理内容':reopening?'恢复依据':'将要改动的字段')}</span>{changes.map((c, i) => <span key={i}>{incoming||sourceReview||reopening?uiText(c.field):c.field} · {sourceReview||reopening&&c.path==='closure.kind'?uiText(c.value):c.value}</span>)}{fields.omitted > 0 && <span className="mist-sub">{ui`另有 ${fields.omitted} 项未显示`}</span>}</div>}
      {incomplete && <Banner tone="warn" title={uiText('内容过多，无法在此完整核对')}>{uiText('请拒绝后让 Agent 拆成较小的操作重新提交')}</Banner>}
      {mail && <div className="mist-col">
        {mail.reason ? <Banner tone="warn" title={uiText(mail.reason)} /> : <>
          <span className="mist-cell-strong">{mail.subject}</span>
          {mail.fields.map((f, i) => <div className="mist-col" key={i}><span>{uiText(f.label)} · {uiText(f.value)}</span>{f.quote && <span className="mist-sub">{uiText('原文依据')} · {f.quote}</span>}</div>)}
          {mail.note && <span className="mist-sub">{mail.note}</span>}
        </>}
      </div>}
      <fieldset className="mist-form-lock" disabled={inputsLocked}>
        {risk === 'high' && <Field label={uiText('本人登录密码')} required><PasswordInput data-ai-guide="agent-proposal.password" data-ai-guide-label={uiText('本人登录密码')} aria-label={uiText('本人登录密码')} autoComplete="current-password" value={password} disabled={inputsLocked} onChange={event => setPassword(event.target.value)} /></Field>}
        {signing && <Field label={uiText('确认签字')} required group><div data-ai-guide="agent-proposal.signature" data-ai-guide-label={uiText('确认签字')}><SignaturePad key={effectiveScopeKey + ':' + proposal.id} ariaLabel="确认签字" disabled={inputsLocked} onChange={setSignature} /></div></Field>}
        <Field label={uiText('拒绝原因')}><TextArea aria-label={uiText('拒绝原因')} rows={2} value={note} disabled={inputsLocked} onChange={event => setNote(event.target.value)} /></Field>
      </fieldset>
    </div>
  </Dialog>;
}

/** 允许批量确认的纯草稿 / 基础建档类命令白名单（无资金、无合同生效、无手写签字、无删除/冲回、无银行变更）。 */
export const BATCH_CONFIRMABLE_DRAFT_COMMANDS: ReadonlySet<string> = new Set([
  'order.create',
  'fulfillment.procurement.save',
  'fulfillment.procurement.saveBatch',
  'market.supplier.save',
  'fulfillment.shippingPlans.save',
  'market.quotation.save',
  'development.saveDraft',
]);

function draftSaveSourceMissing(command: AgentProposal['command'], state?: MistState | null, opts?: ProposalSourceCheckOptions): boolean {
  if (command.type !== 'development.saveDraft' || !state) return false;
  const skipProducts = isHiddenSourceKey(opts, 'products');
  return !!(
    (!skipProducts && command.payload.draftId && !state.drafts.some(d => d.id === command.payload.draftId))
    || (Array.isArray(command.payload.fileIds) && command.payload.fileIds.some(id => !state.files.some(f => f.id === id)))
  );
}

function procurementSourceMissing(command: AgentProposal['command'], state?: MistState | null, opts?: ProposalSourceCheckOptions): boolean {
  if (command.type !== 'fulfillment.procurement.save' || !state) return false;
  const p = command.payload;
  const missing = (id: unknown, rows: Array<{ id: string }> | undefined) => typeof id === 'string' && !!id && !rows?.some(r => r.id === id);
  const skipSuppliers = opts?.canReadSuppliers === false || isHiddenSourceKey(opts, 'suppliers');
  const skipOrders = isHiddenSourceKey(opts, 'orders');
  const skipProcurement = isHiddenSourceKey(opts, 'procurement');
  return (!skipProcurement && missing(p.id, state.fulfillment?.purchases))
    || (!skipOrders && (missing(p.orderId, state.orders)
      || (typeof p.lineId === 'string' && !!p.lineId && !state.orderLines?.some(l => l.id === p.lineId && (!p.orderId || l.orderId === p.orderId)))))
    || (!skipSuppliers && missing(p.supplierId, state.market?.suppliers))
    || (Array.isArray(p.fileIds) && p.fileIds.some(id => missing(id, state.files)));
}

function procurementBatchSourceMissing(command: AgentProposal['command'], state?: MistState | null, opts?: ProposalSourceCheckOptions): boolean {
  if (command.type !== 'fulfillment.procurement.saveBatch' || !state) return false;
  const p = command.payload;
  const missing = (id: unknown, rows: Array<{ id: string }> | undefined) => typeof id === 'string' && !!id && !rows?.some(r => r.id === id);
  const skipSuppliers = opts?.canReadSuppliers === false || isHiddenSourceKey(opts, 'suppliers');
  const skipOrders = isHiddenSourceKey(opts, 'orders');
  if (!skipSuppliers && missing(p.supplierId, state.market?.suppliers)) return true;
  if (Array.isArray(p.fileIds) && p.fileIds.some(id => missing(id, state.files))) return true;
  if (Array.isArray(p.items)) {
    if (p.items.length < 2) return true;
    if (!skipOrders && p.items.some(item => {
      if (!item || typeof item !== 'object') return false;
      const row = item as Record<string, unknown>;
      return missing(row.orderId, state.orders)
        || (typeof row.lineId === 'string' && !!row.lineId && !state.orderLines?.some(l => l.id === row.lineId && (!row.orderId || l.orderId === row.orderId)));
    })) return true;
  }
  return false;
}

function supplierSourceMissing(command: AgentProposal['command'], state?: MistState | null, opts?: ProposalSourceCheckOptions): boolean {
  if (command.type !== 'market.supplier.save' || !state) return false;
  if (opts?.canReadSuppliers === false || isHiddenSourceKey(opts, 'suppliers')) return false;
  const p = command.payload;
  return typeof p.id === 'string' && !!p.id && !state.market?.suppliers?.some(s => s.id === p.id);
}

function shippingPlanSourceMissing(command: AgentProposal['command'], state?: MistState | null, opts?: ProposalSourceCheckOptions): boolean {
  if (command.type !== 'fulfillment.shippingPlans.save' || !state) return false;
  const p = command.payload;
  const missing = (id: unknown, rows: Array<{ id: string }> | undefined) => typeof id === 'string' && !!id && !rows?.some(r => r.id === id);
  const skipShipments = isHiddenSourceKey(opts, 'shipments');
  const skipOrders = isHiddenSourceKey(opts, 'orders');
  const skipProduction = isHiddenSourceKey(opts, 'production');
  const plans = (state.fulfillment as typeof state.fulfillment & { shippingPlans?: Array<{ id: string }> })?.shippingPlans;
  if (!skipShipments && missing(p.id, plans)) return true;
  if (Array.isArray(p.lines)) {
    if (!p.lines.length) return true;
    if (p.lines.some(raw => {
      if (!raw || typeof raw !== 'object') return false;
      const line = raw as Record<string, unknown>;
      return (!skipOrders && (missing(line.orderId, state.orders)
        || (typeof line.lineId === 'string' && !!line.lineId && !state.orderLines?.some(l => l.id === line.lineId && (!line.orderId || l.orderId === line.orderId)))))
        || (!skipProduction && typeof line.productionId === 'string' && !!line.productionId && !state.productions?.some(prod => prod.id === line.productionId && (!line.orderId || prod.orderId === line.orderId) && (!line.lineId || prod.lineId === line.lineId) && !prod.closed));
    })) return true;
  }
  return false;
}

/** 判定提议是否属于本人可批量确认的安全草稿提议；任何高风险、需签字、来源缺失或非白名单提议一律禁止批量勾选。 */
export function isBatchConfirmableDraftProposal(
  proposal: AgentProposal,
  currentUserId?: string,
  state?: MistState | null,
  sourceOpts?: ProposalSourceCheckOptions,
): boolean {
  if (proposal.state !== 'pending') return false;
  if (currentUserId && proposal.ownerId && proposal.ownerId !== currentUserId) return false;
  if (proposal.unavailable || proposal.taskBlocked) return false;
  if (!BATCH_CONFIRMABLE_DRAFT_COMMANDS.has(proposal.command.type)) return false;
  if (agentProposalRisk(proposal, state) === 'high') return false;
  if (commandRequiresSignature(proposal.command)) return false;
  if (state) {
    if (draftSaveSourceMissing(proposal.command, state, sourceOpts)) return false;
    if (quotationSourceMissing(proposal.command, state, sourceOpts)) return false;
    if (orderSourceMissing(proposal.command, state, sourceOpts)) return false;
    if (procurementSourceMissing(proposal.command, state, sourceOpts)) return false;
    if (procurementBatchSourceMissing(proposal.command, state, sourceOpts)) return false;
    if (supplierSourceMissing(proposal.command, state, sourceOpts)) return false;
    if (shippingPlanSourceMissing(proposal.command, state, sourceOpts)) return false;
    if (proposalPartyBlocker(proposal.command, state, sourceOpts)) return false;
  }
  return true;
}

export type BatchProposalConfirmProgress = {
  completed: number;
  total: number;
  currentIndex: number;
  currentProposal: AgentProposal;
  confirmedIds: string[];
};

export type BatchProposalConfirmResult =
  | { ok: true; confirmed: number; confirmedIds: string[] }
  | { ok: false; confirmed: number; confirmedIds: string[]; failedIndex: number; failedProposal: AgentProposal; reason: string; message: string; uncertain?: boolean };

/** 按顺序逐条执行 agent.proposal.confirm；每次请求使用实时最新 revision，中途任一条失败立即中止并汇报。 */
export async function executeBatchProposalConfirm(
  proposals: readonly AgentProposal[],
  run: (command: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown>,
  getRevision?: () => number | undefined,
  onProgress?: (progress: BatchProposalConfirmProgress) => void,
  shouldContinue?: () => boolean,
): Promise<BatchProposalConfirmResult> {
  const confirmedIds: string[] = [];
  let liveRevision = validRevision(getRevision?.());
  for (let index = 0; index < proposals.length; index++) {
    if (shouldContinue && !shouldContinue()) {
      return { ok: true, confirmed: confirmedIds.length, confirmedIds };
    }
    const proposal = proposals[index];
    onProgress?.({ completed: confirmedIds.length, total: proposals.length, currentIndex: index, currentProposal: proposal, confirmedIds: [...confirmedIds] });
    const refRevision = validRevision(getRevision?.());
    if (refRevision !== undefined && (liveRevision === undefined || refRevision > liveRevision)) {
      liveRevision = refRevision;
    }
    try {
      const receipt = await run(
        { type: 'agent.proposal.confirm', payload: { id: proposal.id } },
        liveRevision !== undefined ? { expectedRevision: liveRevision } : undefined,
      );
      if (shouldContinue && !shouldContinue()) {
        return { ok: true, confirmed: confirmedIds.length, confirmedIds };
      }
      confirmedIds.push(proposal.id);
      onProgress?.({ completed: confirmedIds.length, total: proposals.length, currentIndex: index, currentProposal: proposal, confirmedIds: [...confirmedIds] });
      const nextRev = validRevision((receipt as { revision?: unknown } | undefined)?.revision);
      if (nextRev !== undefined) {
        liveRevision = nextRev;
      } else {
        const afterRev = validRevision(getRevision?.());
        if (afterRev !== undefined && (liveRevision === undefined || afterRev > liveRevision)) {
          liveRevision = afterRev;
        } else {
          liveRevision = undefined;
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const uncertain = !!(error as { mistPendingCommand?: unknown })?.mistPendingCommand;
      const confirmed = confirmedIds.length;
      const failedIndex = index + 1;
      const message = uncertain
        ? ui`已确认 ${confirmed} 条，第 ${failedIndex} 条结果待核对：${reason}`
        : ui`已确认 ${confirmed} 条，第 ${failedIndex} 条失败：${reason}`;
      return { ok: false, confirmed, confirmedIds, failedIndex, failedProposal: proposal, reason, message, ...(uncertain ? { uncertain: true } : {}) };
    }
  }
  return { ok: true, confirmed: confirmedIds.length, confirmedIds };
}

export function pendingProposalConfirmMatches(
  pending: { kind?: string; command?: { type?: string; payload?: Record<string, unknown> } } | null | undefined,
  proposalId: string,
): boolean {
  return pending?.kind === 'command'
    && pending.command?.type === 'agent.proposal.confirm'
    && pending.command?.payload?.id === proposalId;
}

/** 批量确认草稿提议的汇总核对弹窗：支持大列表全选、按类型计数、实时进度、按序逐条确认与遇错精准定位。 */
export function BatchProposalConfirmDialog({
  open,
  proposals,
  state,
  scopeKey = '',
  busy = false,
  onClose,
  run,
  getRevision,
  onDone,
  onPartialFailure,
  onRecoverOriginal,
}: {
  open: boolean;
  proposals: AgentProposal[];
  state?: MistState | null;
  scopeKey?: string;
  busy?: boolean;
  onClose: () => void;
  run: (command: MistCommand, options?: { expectedRevision?: number }) => Promise<unknown>;
  getRevision?: () => number | undefined;
  onDone: (message: string, confirmedIds: string[]) => void;
  onPartialFailure?: (confirmedIds: string[], message: string) => void;
  onRecoverOriginal?: (proposalId: string) => Promise<boolean>;
}) {
  const ws = useProposalWorkspaceHook();
  const session = useProposalSessionHook();
  const hasPerm = typeof session?.hasPermission === 'function' ? (perm: string) => session.hasPermission(perm) : null;
  const proposalVisibility = {
    canReadCustomers: hasPerm ? hasPerm('relations:read') : true,
    canReadSuppliers: hasPerm ? hasPerm('suppliers:read') : true,
    canReadProcurementPrice: hasPerm ? (hasPerm('procurement:write') || hasPerm('reports:admin')) : true,
    canReadEmails: hasPerm ? hasPerm('emails:read') : true,
    canReadCost: hasPerm ? (hasPerm('sensitive:cost') || hasPerm('pricing:read') || hasPerm('pricing:admin') || hasPerm('reports:admin') || hasPerm('quotations:approve')) : true,
    canReadFabricCost: hasPerm ? (hasPerm('sensitive:cost') || hasPerm('pricing:admin')) : true,
    canReadBomCost: hasPerm ? (hasPerm('sensitive:cost') || hasPerm('bom:write') || hasPerm('bom:admin') || hasPerm('reports:admin')) : true,
    canReadProfit: hasPerm ? hasPerm('sensitive:profit') : true,
    canReadCompanyBank: hasPerm ? hasPerm('vouchers:write') : true,
    canReadSupplierBank: hasPerm ? (hasPerm('invoices:write') || hasPerm('vouchers:read') || hasPerm('vouchers:write')) : true,
  };
  const effectiveScopeKey = JSON.stringify([scopeKey, session?.sessionKey ?? '', session?.user?.id ?? '', ws?.workspace?.id ?? '']);
  const [running, setRunning] = React.useState(false);
  const [recovering, setRecovering] = React.useState(false);
  const [failure, setFailure] = React.useState('');
  const [sessionProposals, setSessionProposals] = React.useState<AgentProposal[]>(() => (open ? proposals : []));
  const [selectedIds, setSelectedIds] = React.useState<string[]>(() => (open ? proposals.map(p => p.id) : []));
  const [confirmedSet, setConfirmedSet] = React.useState<Set<string>>(() => new Set());
  const [activeId, setActiveId] = React.useState<string>('');
  const [progress, setProgress] = React.useState<{ completed: number; total: number } | null>(null);
  const [failedState, setFailedState] = React.useState<{ id: string; reason: string; index: number; uncertain?: boolean } | null>(null);
  const rowRefs = React.useRef<Map<string, HTMLDivElement>>(new Map());
  const wasOpenRef = React.useRef(open);
  const runningRef = React.useRef(false);
  const recoveringRef = React.useRef(false);
  const confirmedSetRef = React.useRef(confirmedSet);
  const selectedIdsRef = React.useRef(selectedIds);
  const progressRef = React.useRef(progress);
  confirmedSetRef.current = confirmedSet;
  selectedIdsRef.current = selectedIds;
  progressRef.current = progress;
  const alive = React.useRef(true);
  const activeScopeRef = React.useRef(effectiveScopeKey);
  const scopeEpochRef = React.useRef(0);
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;

  React.useEffect(() => { alive.current = true; return () => { alive.current = false; recoveringRef.current = false; runningRef.current = false; }; }, []);
  React.useLayoutEffect(() => {
    if (activeScopeRef.current === effectiveScopeKey) return;
    activeScopeRef.current = effectiveScopeKey;
    scopeEpochRef.current += 1;
    runningRef.current = false;
    recoveringRef.current = false;
    setRunning(false);
    setRecovering(false);
    setSessionProposals([]);
    setSelectedIds([]);
    setConfirmedSet(new Set());
    setActiveId('');
    setProgress(null);
    setFailedState(null);
    setFailure('');
    if (open) onCloseRef.current();
  }, [effectiveScopeKey, open]);
  React.useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open) {
      setSessionProposals([]);
      setSelectedIds([]);
      setConfirmedSet(new Set());
      setActiveId('');
      setProgress(null);
      setFailedState(null);
      setFailure('');
      return;
    }
    // 仅在弹窗从关闭转为打开时初始化本轮快照；打开期间父组件因单条确认成功或 onPartialFailure 收缩 proposals 时，不得清空进度、已确认状态与失败定位。
    if (!wasOpen) {
      setSessionProposals(proposals);
      setSelectedIds(proposals.map(p => p.id));
      setConfirmedSet(new Set());
      setActiveId('');
      setProgress(null);
      setFailedState(null);
      setFailure('');
    }
  }, [open]);

  React.useLayoutEffect(() => {
    if (failedState?.id) {
      rowRefs.current.get(failedState.id)?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [failedState]);

  if (!open) return null;

  const liveById = new Map(proposals.map(p => [p.id, p]));
  const baseProposals = sessionProposals.length ? sessionProposals : proposals;
  const staleReasonById = new Map<string, string>();
  const displayProposals = baseProposals.map(p => {
    const live = liveById.get(p.id);
    if (!confirmedSet.has(p.id)) {
      if (!live || live.state !== 'pending') {
        staleReasonById.set(p.id, '状态已变化，已跳过');
      } else if (live.taskBlocked) {
        staleReasonById.set(p.id, live.taskBlocked);
      } else if (live.unavailable) {
        staleReasonById.set(p.id, '提议暂不可执行，已跳过');
      }
    }
    return live ?? p;
  });
  const selectedSet = new Set(selectedIds);
  const actionableProposals = displayProposals.filter(p => !confirmedSet.has(p.id) && !staleReasonById.has(p.id));
  const selectedProposals = actionableProposals.filter(p => selectedSet.has(p.id));
  const allSelected = actionableProposals.length > 0 && selectedProposals.length === actionableProposals.length;
  const groups = summarizeProposalGroups(displayProposals);
  const largeList = displayProposals.length > 8;

  const toggleAll = (checked: boolean) => {
    if (running || recovering || runningRef.current || recoveringRef.current) return;
    setSelectedIds(checked ? actionableProposals.map(p => p.id) : []);
  };
  const toggleOne = (id: string, checked: boolean) => {
    if (running || recovering || runningRef.current || recoveringRef.current || confirmedSet.has(id) || staleReasonById.has(id)) return;
    setSelectedIds(prev => (checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter(item => item !== id)));
  };
  const scrollToFailed = () => {
    if (failedState?.id) {
      rowRefs.current.get(failedState.id)?.scrollIntoView?.({ block: 'nearest' });
    }
  };

  const confirmAll = async () => {
    if (runningRef.current || running || recoveringRef.current || recovering || busy || !!ws?.saving || !!ws?.pending || !!ws?.pendingCreate || !selectedProposals.length) return;
    const boundEpoch = scopeEpochRef.current;
    const boundScope = activeScopeRef.current;
    const sameScope = () => alive.current && scopeEpochRef.current === boundEpoch && activeScopeRef.current === boundScope;
    runningRef.current = true;
    setRunning(true);
    setFailure('');
    setFailedState(null);
    setProgress({ completed: 0, total: selectedProposals.length });
    try {
      const result = await executeBatchProposalConfirm(selectedProposals, run, getRevision, step => {
        if (!sameScope()) return;
        setActiveId(step.currentProposal.id);
        setProgress({ completed: step.completed, total: step.total });
        if (step.confirmedIds.length) {
          setConfirmedSet(prev => {
            const next = new Set(prev);
            for (const id of step.confirmedIds) next.add(id);
            return next;
          });
        }
      }, sameScope);
      if (!sameScope()) return;
      setActiveId('');
      if (result.ok) {
        onDone(ui`已批量确认 ${result.confirmed} 条草稿提议`, result.confirmedIds);
        onClose();
      } else {
        const doneSet = new Set(result.confirmedIds);
        setConfirmedSet(prev => {
          const next = new Set(prev);
          for (const id of result.confirmedIds) next.add(id);
          return next;
        });
        setSelectedIds(prev => prev.filter(id => !doneSet.has(id)));
        setProgress({ completed: result.confirmed, total: selectedProposals.length });
        setFailedState({ id: result.failedProposal.id, reason: result.reason, index: result.failedIndex, ...(result.uncertain ? { uncertain: true } : {}) });
        setFailure(result.message);
        onPartialFailure?.(result.confirmedIds, result.message);
      }
    } finally {
      if (sameScope()) {
        runningRef.current = false;
        setRunning(false);
      }
    }
  };

  const recoverOriginal = async () => {
    if (!onRecoverOriginal || !failedState?.uncertain || recoveringRef.current || recovering || runningRef.current || running) return;
    const boundEpoch = scopeEpochRef.current;
    const boundScope = activeScopeRef.current;
    const sameScope = () => alive.current && scopeEpochRef.current === boundEpoch && activeScopeRef.current === boundScope;
    const failedId = failedState.id;
    recoveringRef.current = true;
    setRecovering(true);
    try {
      const recovered = await onRecoverOriginal(failedId);
      if (!sameScope()) return;
      if (recovered === true) {
        const nextConfirmed = new Set(confirmedSetRef.current);
        nextConfirmed.add(failedId);
        confirmedSetRef.current = nextConfirmed;
        setConfirmedSet(prev => {
          const next = new Set(prev);
          next.add(failedId);
          return next;
        });
        const remainingIds = selectedIdsRef.current.filter(id => id !== failedId && !nextConfirmed.has(id));
        selectedIdsRef.current = remainingIds;
        setSelectedIds(prev => prev.filter(id => id !== failedId && !nextConfirmed.has(id)));
        const currentProgress = progressRef.current;
        const completedCount = Math.min(currentProgress?.total ?? nextConfirmed.size, (currentProgress?.completed ?? 0) + 1);
        setProgress(prev => (prev ? { ...prev, completed: Math.min(prev.total, prev.completed + 1) } : prev));
        setFailedState(null);
        setFailure('');
        const allDone = displayProposals.every(p => nextConfirmed.has(p.id) || staleReasonById.has(p.id))
          || (remainingIds.length === 0 && !!currentProgress && completedCount >= currentProgress.total);
        if (allDone) {
          onDone(ui`已核对并确认 ${nextConfirmed.size} 条草稿提议`, [...nextConfirmed]);
          onClose();
          return;
        }
        onPartialFailure?.([failedId], uiText('已核对原请求'));
      } else {
        setFailedState(prev => (prev ? { ...prev, uncertain: false } : null));
        setFailure(uiText('暂未查到原回执，请刷新核对当前提议状态后再处理'));
      }
    } catch (problem) {
      if (!sameScope()) return;
      const stillUncertain = !!(problem as { mistPendingCommand?: unknown })?.mistPendingCommand;
      if (!stillUncertain) {
        setFailedState(prev => (prev ? { ...prev, uncertain: false } : null));
      }
      setFailure(problem instanceof Error ? problem.message : uiText('原请求仍待核对'));
    } finally {
      if (scopeEpochRef.current === boundEpoch && activeScopeRef.current === boundScope) {
        recoveringRef.current = false;
        if (alive.current) setRecovering(false);
      }
    }
  };

  const meterPercent = progress && progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0;

  return (
    <Dialog
      open={open}
      onClose={() => { if (!runningRef.current && !running && !recoveringRef.current && !recovering) onClose(); }}
      width={largeList ? 640 : 560}
      title={uiText('批量确认草稿提议')}
      footer={
        <>
          <Button disabled={running || recovering} onClick={onClose}>{uiText('取消')}</Button>
          <Button data-ai-guide="agent-proposal.batch-confirm" data-ai-guide-label={uiText('确认执行')} variant="primary" loading={running} disabled={running || recovering || busy || !!ws?.saving || !!ws?.pending || !!ws?.pendingCreate || !!failedState?.uncertain || !selectedProposals.length} onClick={() => void confirmAll()}>
            {selectedProposals.length > 0 && selectedProposals.length !== displayProposals.length
              ? ui`确认执行（${selectedProposals.length}）`
              : uiText('确认执行')}
          </Button>
        </>
      }
    >
      <div className="mist-col" style={{ gap: 12 }} data-batch-proposal-dialog data-ai-guide="agent-proposal.batch-dialog" data-ai-guide-label={uiText('批量确认草稿提议')}>
        {failure && (
          <Banner
            tone={failedState?.uncertain ? 'warn' : 'bad'}
            title={uiText(failedState?.uncertain ? '结果待核对' : '批量确认已中止')}
            actions={failedState ? (
              <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {failedState.uncertain && onRecoverOriginal && (
                  <Button size="sm" loading={recovering} disabled={recovering || running} onClick={() => void recoverOriginal()}>
                    {uiText('核对原请求')}
                  </Button>
                )}
                <Button size="sm" onClick={scrollToFailed}>{uiText('定位失败项')}</Button>
              </div>
            ) : undefined}
          >
            {failure}
          </Banner>
        )}
        {displayProposals.length > 1 && (
          <div className="mist-col" style={{ gap: 8 }} data-batch-proposal-toolbar>
            <div className="mist-row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Checkbox
                checked={allSelected}
                disabled={running || recovering || actionableProposals.length === 0}
                onChange={toggleAll}
                label={ui`全选（${selectedProposals.length} / ${actionableProposals.length}）`}
              />
              <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }} data-batch-proposal-counts>
                {groups.map(group => (
                  <Pill key={group.type} tone="neutral">{group.label} · {group.count}</Pill>
                ))}
              </div>
            </div>
          </div>
        )}
        {progress && (
          <div className="mist-col" style={{ gap: 4 }} data-batch-proposal-progress>
            <Meter
              segments={[
                { value: meterPercent, tone: failedState ? 'warn' : 'ok' },
                { value: Math.max(0, 100 - meterPercent), tone: 'neutral' },
              ]}
              caption={
                running
                  ? ui`正在确认 ${progress.completed} / ${progress.total}`
                  : failedState
                    ? failedState.uncertain
                      ? ui`已确认 ${progress.completed} / ${progress.total}，第 ${failedState.index} 条结果待核对`
                      : ui`已确认 ${progress.completed} / ${progress.total}，第 ${failedState.index} 条失败`
                    : ui`已确认 ${progress.completed} / ${progress.total}`
              }
            />
          </div>
        )}
        <div
          className="mist-col"
          style={{
            gap: 8,
            ...(largeList ? { maxHeight: '52vh', overflowY: 'auto', paddingRight: 4 } : {}),
          }}
          data-batch-proposal-items
        >
          {displayProposals.map((proposal, index) => {
            const display = formatProposalDisplay(proposal, state, proposalVisibility);
            const isConfirmed = confirmedSet.has(proposal.id);
            const staleReason = staleReasonById.get(proposal.id);
            const isSkipped = !isConfirmed && !!staleReason;
            const isRunningRow = running && activeId === proposal.id;
            const isFailed = failedState?.id === proposal.id;
            const rowStatus = isConfirmed ? 'confirmed' : isSkipped ? 'skipped' : isFailed ? 'failed' : isRunningRow ? 'running' : 'pending';
            return (
              <div
                key={proposal.id}
                ref={el => {
                  if (el) rowRefs.current.set(proposal.id, el);
                  else rowRefs.current.delete(proposal.id);
                }}
                className="mist-row"
                data-batch-proposal-row={proposal.id}
                data-batch-proposal-status={rowStatus}
                style={{
                  gap: 10,
                  alignItems: 'flex-start',
                  padding: '8px 10px',
                  borderRadius: 'var(--mist-r-md)',
                  background: isFailed
                    ? 'var(--mist-bad-tint)'
                    : isConfirmed
                      ? 'var(--mist-ok-tint)'
                      : isSkipped
                        ? 'var(--mist-warn-tint)'
                        : isRunningRow
                          ? 'var(--mist-accent-tint)'
                          : 'var(--mist-card-2)',
                }}
              >
                {displayProposals.length > 1 && (
                  <Checkbox
                    checked={isConfirmed || (!isSkipped && selectedSet.has(proposal.id))}
                    disabled={running || recovering || isConfirmed || isSkipped}
                    onChange={checked => toggleOne(proposal.id, checked)}
                    label={<span className="mist-sr-only">{ui`选择第 ${index + 1} 条`}</span>}
                  />
                )}
                <div className="mist-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                  <div className="mist-row" style={{ gap: 6, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                    <span className="mist-cell-strong">{index + 1}. {display.title}</span>
                    <div className="mist-row" style={{ gap: 4, alignItems: 'center' }}>
                      {displayProposals.length > 1 && <Pill tone="neutral" plain>{proposalCategoryLabel(proposal.command.type)}</Pill>}
                      {isConfirmed && <Pill tone="ok">{uiText('已确认')}</Pill>}
                      {isSkipped && <Pill tone="warn">{uiText('状态已变化，已跳过')}</Pill>}
                      {isRunningRow && <Pill tone="accent">{uiText('执行中')}</Pill>}
                      {isFailed && <Pill tone="bad">{uiText('失败')}</Pill>}
                    </div>
                  </div>
                  {display.subtitleLines.map((line, lineIndex) => (
                    <span key={lineIndex} className="mist-sub">{line}</span>
                  ))}
                  {isSkipped && staleReason && staleReason !== '状态已变化，已跳过' && (
                    <span className="mist-sub" style={{ color: 'var(--mist-warn-ink)' }}>{uiText(staleReason)}</span>
                  )}
                  {isFailed && failedState?.reason && (
                    <span className="mist-sub" style={{ color: 'var(--mist-bad-ink)' }}>{failedState.reason}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </Dialog>
  );
}
