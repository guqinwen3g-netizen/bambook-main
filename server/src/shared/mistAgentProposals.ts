import {customerCommandChangesCredit} from './mistCustomerFieldAuthority';
/**
 * Agent 提议（2026-10-30、2026-11-02 用户定案）：除低风险命令外（见 agentCommandRisk），Agent 只能提交提议，
 * 由账号本人在「接着完成」里确认后，按本人身份走完整的命令门禁执行；Agent 不能确认或拒绝。
 * 提议只给本人看（读投影按 ownerId 过滤）；确认时由仓储把 agent.proposal.confirm 换成原命令执行，
 * 并在同一事务里用 markAgentProposalConfirmed 核对命令未变、提议仍待确认后记为已确认。
 */
import { MistCommandError } from './mistWorkspacePure';
import { stableJson } from './stableJson';
import type { MistContext, MistState } from './mistWorkspace';

export type AgentProposalCommandBody = { type: string; payload: Record<string, unknown> };
export type AgentProposal = {
  id: string; ownerId: string; owner: string; agentSessionId?: string;agentIdentity?:{id:string;name:string};
  command: AgentProposalCommandBody; summary: string[]; createdAt: string;
  state: 'pending' | 'confirmed' | 'rejected'; decidedAt?: string; note?: string; taskId?: string;
  /** Response-only access state; never accepted as a client authority claim. */
  unavailable?: boolean; taskBlocked?: string;
  /** Server-owned risk snapshot; pending views recompute current risk and decisions retain their executed tier. */
  risk?: AgentCommandRisk;
  sourceRevision?: number;
  /** 确认执行后生成的文件（单据、对账单、通知等），供对话里直接打开与续办时引用。 */
  produced?: { fileId: string; fileName: string };
};
export type AgentProposalCommand =
  | { type: 'agent.proposal.create'; payload: { command: AgentProposalCommandBody; summary: string[] } }
  | { type: 'agent.proposal.confirm'; payload: { id: string } }
  | { type: 'agent.proposal.reject'; payload: { id: string; note?: string } };

export const AGENT_PROPOSAL_MAX_PENDING = 50;
const fail = (message: string, code = 'VALIDATION'): never => { throw new MistCommandError(code, message); };

/**
 * AI 写入三级确认（用户 2026-11-02 定案）：低风险确认即执行；中风险确认时列出具体改动；高风险（付款、核销、审批）须本人重新输入登录密码；
 * 一律不超过确认人本人权限。确认人须持有对应 ai:write:* 码，自己仍须持有该命令本身的业务权限（仓储按原命令重新校验）。
 * 判定（服务端与前端共用 agentCommandRisk）：
 * - 低：LOW_RISK 显式清单（记跟进、加标签、标记已读等，不改单据内容）；
 * - 高：资金类前缀、权限与组织类前缀、生成应付或对客开票的命令，以及审批 / 决定 / 核销 / 冲销 / 作废 / 放款 / 分配类动词（命令任一段开头）；
 * - 中：其余写入命令（新建、修改、保存、提交、删除、发送、取消、关闭等）。
 * MEDIUM_RISK 显式登记优先于规则：payable.settlement.submit 只是把实收结算交财务复核、不改应付；order.fabric.allocate 是物料分配；
 * 另有一批资金前缀下只登记资料、排计划或撤回本人申请的命令（2026-11-02 复核裁定），均按中风险。
 */
export type AgentCommandRisk = 'low' | 'medium' | 'high';
export const AI_WRITE_SCOPES: Record<AgentCommandRisk, string> = { low: 'ai:write:low', medium: 'ai:write:medium', high: 'ai:write:high' };
export const AGENT_RISK_LABEL: Record<AgentCommandRisk, string> = { low: '低风险', medium: '中风险', high: '高风险' };
const LOW_RISK = ['crm.followUp.save', 'email.flag', 'email.link', 'email.unlink', 'email.followUp', 'email.draft.save', 'notification.read', 'notification.readAll', 'task.complete', 'calendar.save', 'market.quotation.feedback.add', 'platform.assistant.saveDraft'];
const MEDIUM_RISK = ['email.move', 'email.bulk', 'email.template.save', 'email.state.retry', 'email.draft.delete', 'email.submitExtraction', 'email.extraction.review', 'email.extraction.resolve',
  'customer.update', 'contact.save', 'market.customer.update', 'market.contact.save', 'market.relation.save', 'market.lead.save', 'market.supplier.save', 'market.product.save', 'market.quotation.save',
  'crm.opportunity.save', 'crm.opportunity.stage', 'development.saveDraft', 'development.update', 'order.update', 'order.checklist', 'production.update',
  'fulfillment.procurement.save', 'fulfillment.shipments.save', 'fulfillment.documents.save', 'fulfillment.samples.create', 'fulfillment.samples.edit', 'payable.settlement.submit',
  // 动词规则的例外：把现有面料批次分配给订单行，是物料分配，不涉资金。
  'order.fabric.allocate',
  // 资金前缀或动词规则的例外（2026-11-02 复核裁定）：只生成文件、登记资料、提交复核、排计划或撤回本人申请，不付款、不核销、不审批。
  // Phase 1B 红队加固：finance.importReceipts 批量写入收款流水账，移除中风险降级以强制走 ai:write:high + 密码复验。
  'finance.statement.generate', 'lc.files', 'lc.save', 'rebate.claim.file',
  'payable.request.submit', 'payable.payment.plan', 'payable.plan.register', 'payable.bill.link',
  'payable.plan.cancel', 'payable.purchase.cancel', 'payable.request.cancel', 'payable.settlement.cancel',
  // platform.invoice.save / issue 不在 Agent 命令目录（gen-mist-command-catalog.mjs#AGENT_EXCLUDED_COMMANDS），不再登记风险档；若被调用按前缀规则为高。
  'order.internal.reverseCheck', 'fulfillment.procurement.rejectReceived', 'fulfillment.procurement.return.reverse', 'fulfillment.customs.classify.void'];
export const AGENT_COMMAND_RISK: Readonly<Record<string, AgentCommandRisk>> = Object.freeze({ ...Object.fromEntries(LOW_RISK.map(t => [t, 'low' as const])), ...Object.fromEntries(MEDIUM_RISK.map(t => [t, 'medium' as const])) });
/** 资金、账务、收款账户（付款 / 收款 / 开票 / 信用证 / 退税 / 汇率 / 期初）及权限、组织、价格参数、全公司面料核价基线类。 */
export const HIGH_RISK_PREFIXES: readonly string[] = ['payable.', 'finance.', 'funding.', 'fxrate.', 'lc.', 'rebate.', 'opening.', 'platform.credit.', 'platform.invoice.', 'platform.claim.recovery.', 'market.supplier.bank.',
  'settings.', 'member.', 'teamScope.', 'handover.', 'seal.', 'platform.employee.', 'platform.pricingParams.', 'platform.fabricCost.material.', 'platform.fabricCost.standard.'];
/**
 * 规则前缀与动词以外的高风险命令：费用转应付、开发费对客开票、报价最低毛利率；
 * 以及审批 / 放行类确认与索赔赔付、报废处置、放弃追偿、邮箱成员与发信凭据（2026-11-02 复核裁定）。
 */
export const HIGH_RISK_COMMANDS: ReadonlySet<string> = new Set(['cost.expense.payable', 'development.billing.issue', 'market.marginFloor.set',
  'fulfillment.qc.confirm', 'fabric.confirm', 'development.confirm', 'platform.claim.disposition', 'platform.claim.execute', 'platform.claim.verify',
  'fulfillment.inventory.quarantine.dispose', 'fulfillment.claimInventory.scrap',
  // 放弃追偿属减免；修改邮箱成员与发信凭据属权限类（2026-11-02 复核补充）。
  'fulfillment.inventory.quarantine.noRecovery', 'fulfillment.inventory.quarantine.recovery', 'fulfillment.inventory.quarantine.recovery.revoke', 'email.account.save',
  // 生产QC不合格处置：工厂扣款进入应付结算、让步接收放行有缺陷的大货（2026-11-03）。
  'fulfillment.qc.dispose',
  // 来料检验后放行或拒收库存（2026-11-03）。
  'fulfillment.qc.incoming.close',
  // 彻底删除邮件与移除邮箱不可撤销（2026-11-03）。
  'email.purge', 'email.account.remove',
  // 按定价试算改写报价单价（2026-11-03）。
  'platform.pricing.apply',
  // 坏账 / 尾差核销与预收冲抵改变应收余额（2026-11-03）。
  'finance.receivable.writeoff', 'finance.advance.apply',
  // 期末结账锁定当月及以前的财务事实，重开解除锁定（2026-11-04）。
  'finance.period.close', 'finance.period.reopen',
  // Phase 1B 红队加固：对客开具收费样发票 / 签发正式商业发票（自动入应收账）/ 冻结客户出运 / 停用供应商（须 ai:write:high + 密码复验）。
  'sample.request.invoice', 'fulfillment.documents.issue', 'market.relation.hold', 'market.supplier.status',
  // Wave U2 安全加固：不可逆离港扣库、仓库出库交运、报关改单/退关与免审批直接结案订单条目均须 ai:write:high + 密码复验。
  'fulfillment.shipments.depart', 'fulfillment.shipments.warehouseIssue', 'fulfillment.customs.amend', 'order.governance.closeLine',
  // Wave V2 安全加固：拆分/合并正式订单重写合同金额行（连同移除 MEDIUM_RISK 的 payable.bill.classify 与 rebate.rate.save 及 seal.* 前缀）均须 ai:write:high + 密码复验。
  'order.split', 'order.merge',
  // Wave AT2 安全加固：提单电放/海运单放货、归档外部正本物权单据与取消整票出运均须 ai:write:high + 密码复验。
  'fulfillment.documents.bl', 'fulfillment.documents.archiveExternal', 'fulfillment.shipments.cancel']);
/** 审批、决定、驳回、减免、核销、放行、冲销、作废、退款、结清、分配、对账、清除。 */
export const HIGH_RISK_VERB = /(^|\.)(approve|decide|reject|waive|writeoff|release|reverse|void|refund|settle|allocate|reconcile|purge)/i;
export const agentCommandRisk = (type: string | undefined): AgentCommandRisk => {
  if (!type) return 'high';
  const registered = Object.prototype.hasOwnProperty.call(AGENT_COMMAND_RISK, type) ? AGENT_COMMAND_RISK[type] : undefined;
  if (registered) return registered;
  return HIGH_RISK_COMMANDS.has(type) || HIGH_RISK_PREFIXES.some(prefix => type.startsWith(prefix)) || HIGH_RISK_VERB.test(type) ? 'high' : 'medium';
};

/** Generic archive edits remain medium; an actual credit grant/denomination change or customs clearance uses the existing high-risk flow. */
export const effectiveAgentCommandRisk = (command:AgentProposalCommandBody,state?:MistState|null):AgentCommandRisk =>
  customerCommandChangesCredit(command,state)
    || (command.type === 'fulfillment.customs.save' && (command.payload as { status?: unknown } | undefined)?.status === 'cleared')
    ? 'high'
    : agentCommandRisk(command.type);
export function agentProposalRisk(proposal:Pick<AgentProposal,'command'|'risk'>&Partial<Pick<AgentProposal,'state'>>,state?:MistState|null):AgentCommandRisk {
 if(proposal.state&&proposal.state!=='pending')return proposal.risk??agentCommandRisk(proposal.command.type);
 const current=state?effectiveAgentCommandRisk(proposal.command,state):agentCommandRisk(proposal.command.type);
 if(proposal.risk==='high'||current==='high')return 'high';
 return proposal.risk??current;
}

/** 拒绝本人旧提议只是撤销待办，不依赖继续使用 AI 的权限；确认的原业务权限仍在仓储重新校验。 */
export const agentProposalCommandPermission = (type?: string): string|null => type==='agent.proposal.reject'?null:'ai:chat';

const plainOwner = (name: string) => name.replace(/（经 Agent）$/, '');

export function applyAgentProposalCommand(state: MistState, command: AgentProposalCommand, context: MistContext): { id: string } {
  if (!command || typeof command.type !== 'string' || !command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) fail('请求参数格式无效');
  if (!['agent.proposal.create', 'agent.proposal.confirm', 'agent.proposal.reject'].includes(command.type)) fail('未知 Agent 提议操作');
  if (command.type === 'agent.proposal.create' && (!context.viaAgent || !context.actorId)) fail('只有 Agent 可以提交提议', 'FORBIDDEN');
  const list = Array.isArray(state.agentProposals) ? state.agentProposals : [];
  if (command.type === 'agent.proposal.create') {
    const { command: body, summary } = command.payload ?? ({} as never);
    if (!body || typeof body.type !== 'string' || !/^[a-z][\w]*(\.[\w]+)+$/.test(body.type) || body.type.startsWith('agent.') || !body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload)) fail('提议的命令格式无效');
    if (JSON.stringify(body).length > 20000) fail('提议的命令过大');
    if (!Array.isArray(summary) || !summary.length || summary.length > 10 || summary.some(line => typeof line !== 'string' || !line.trim() || line.length > 500)) fail('提议须附 1–10 行业务说明');
    if (list.filter(p => p.ownerId === context.actorId && p.state === 'pending').length >= AGENT_PROPOSAL_MAX_PENDING) fail('待确认的 Agent 提议过多，请先处理已有提议', 'PRECONDITION');
    // 裁剪过旧的已终态提议历史（仅保留最近 1000 条已确认/已拒绝记录），防止单行 JSONB 状态无界膨胀；待确认提议永不裁剪。
    const MAX_SETTLED_AGENT_PROPOSALS = 1000;
    const settled = list.filter(p => p.state !== 'pending');
    let targetList: NonNullable<MistState['agentProposals']>;
    if (settled.length > MAX_SETTLED_AGENT_PROPOSALS) {
      const keepSettled = new Set(
        settled
          .slice()
          .sort((a, b) => String(b.decidedAt || b.createdAt).localeCompare(String(a.decidedAt || a.createdAt)))
          .slice(0, MAX_SETTLED_AGENT_PROPOSALS)
          .map(p => p.id),
      );
      targetList = list.filter(p => p.state === 'pending' || keepSettled.has(p.id));
      state.agentProposals = targetList;
    } else {
      targetList = (state.agentProposals ??= []);
    }
    const id = context.id();
    const sourceRevision = typeof context.agentTaskSourceRevision === 'number' && Number.isSafeInteger(context.agentTaskSourceRevision) && context.agentTaskSourceRevision >= 0
      ? context.agentTaskSourceRevision
      : undefined;
    targetList.push({ id, ownerId: context.actorId!, owner: plainOwner(context.actorName), ...(context.agentSessionId ? { agentSessionId: context.agentSessionId } : {}),...(context.agentIdentity?{agentIdentity:context.agentIdentity}:{}), ...(context.agentTaskId ? {taskId:context.agentTaskId} : {}), ...(sourceRevision !== undefined ? {sourceRevision} : {}), command: { type: body.type, payload: JSON.parse(JSON.stringify(body.payload)) }, risk: effectiveAgentCommandRisk(body,state), summary: summary.map(line => line.trim()), createdAt: context.now, state: 'pending' });
    return { id };
  }
  if (command.type === 'agent.proposal.reject') {
    if (context.viaAgent) fail('Agent 不能处理自己的提议', 'FORBIDDEN');
    const proposal = list.find(p => p.id === command.payload?.id && p.ownerId === context.actorId) ?? fail('提议不存在或不属于当前账号', 'NOT_FOUND');
    if (proposal.state !== 'pending') fail('提议已处理', 'CONFLICT');
    const note = typeof command.payload.note === 'string' ? command.payload.note.trim().slice(0, 500) : '';
    Object.assign(proposal, { state: 'rejected', decidedAt: context.now, ...(note ? { note } : {}) });
    return { id: proposal.id };
  }
  return fail('确认提议须由服务端换成原命令执行', 'INVALID_COMMAND');
}

/** 仓储在执行原命令后、落库前调用：本人、待确认、命令与提议完全一致，才记为已确认。 */
export function markAgentProposalConfirmed(state: MistState, id: string, executed: AgentProposalCommandBody, actorId: string, now: string, result?: Record<string, unknown>) {
  const proposal = state.agentProposals?.find(p => p.id === id);
  if (!proposal || proposal.ownerId !== actorId) fail('提议不存在或不属于当前账号', 'NOT_FOUND');
  if (proposal!.state !== 'pending') fail('提议已处理', 'CONFLICT');
  if (stableJson(proposal!.command) !== stableJson({ type: executed.type, payload: executed.payload })) fail('提议内容已变化，请刷新后重新核对', 'CONFLICT');
  const fileId = typeof result?.fileId === 'string' ? result.fileId : undefined, file = fileId ? state.files?.find(f => f.id === fileId) : undefined;
  Object.assign(proposal!, { state: 'confirmed', decidedAt: now, ...(file ? { produced: { fileId: file.id, fileName: file.name } } : {}) });
}
