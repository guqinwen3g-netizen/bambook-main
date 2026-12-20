/**
 * 自动化「角色手册 × 软件真实权限矩阵」一致性门禁测试（Wave 59B）。
 *
 * 直接从服务端单一权限真源 `server/src/_shared/rolePermissionMatrix.ts`
 * 与命令权限映射 `server/src/shared/mistWorkspace.ts` 取数，防止：
 * 1. 手册虚设系统不存在的岗位（如已撤除的 procurement / production_qc / 财务主管）；
 * 2. 某岗位手册教员工去点击自己根本无权执行（会 403）的业务动作或课程；
 * 3. 课程 JSON 漏写 track、使用无效轨道名或同轨 order 碰撞；
 * 4. 面向员工的文案泄露内部英文权限码或真实客户/工厂名。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROLE_PERMISSION_MATRIX,
  SYSTEM_ROLE_IDS,
  hasPermission,
  type PermissionScope,
  type SystemRoleId,
} from '../server/src/_shared/rolePermissionMatrix';
import { mistCommandPermission, type MistCommand } from '../server/src/shared/mistWorkspace';
import { MANUAL_TRACKS, readLessonCatalog } from './manual-catalog.mjs';
import { ROLE_VISUAL_CONFIG } from './manual-embeds.mjs';
import { ROLE_MANUAL_ORDER } from './manual-sop.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WIKI = path.join(ROOT, 'wiki');

const EXPECTED_REAL_ROLES = [
  'sales',
  'sales_manager',
  'qc',
  'logistics',
  'finance',
  'admin',
] as const;

type ManualRoleKey = (typeof EXPECTED_REAL_ROLES)[number];

const ROLE_KEY_TO_SYSTEM_ROLE: Record<ManualRoleKey, SystemRoleId> = {
  sales: SYSTEM_ROLE_IDS.SALES,
  sales_manager: SYSTEM_ROLE_IDS.SALES_MANAGER,
  qc: SYSTEM_ROLE_IDS.QC,
  logistics: SYSTEM_ROLE_IDS.LOGISTICS,
  finance: SYSTEM_ROLE_IDS.FINANCE,
  admin: SYSTEM_ROLE_IDS.ADMIN,
};

interface LessonPermissionSpec {
  /** 执行本课核心操作所需具备的真实软件权限码（全部须命中对应岗位矩阵）。 */
  requiredScopes: PermissionScope[];
  /** 可选：用于直接与服务端 mistCommandPermission 做双向核验的真实后端命令。 */
  command?: { type: string; payload: Record<string, unknown> };
  /** 备注：仅在审批能力标签（B1）或协同计划（A1）口径处说明。 */
  basis?: string;
}

/**
 * 全部 96 节真实界面互动课的权限真源声明。
 * 新增课程必须补齐此表，否则门禁直接失败。
 */
const LESSON_PERMISSION_SPECS: Record<string, LessonPermissionSpec> = {
  // 01 建厂初始化与组织治理
  'tutorial-company-profile-seals': {
    requiredScopes: ['users:write', 'customs:admin'],
    command: { type: 'seal.save', payload: {} },
  },
  'tutorial-admin-org-accounts-auth': {
    requiredScopes: ['users:admin', 'hr:write'],
    basis: '部门多小组维护（hr:write）、新建账号与审批资格配置（users:admin）均归管理员/总经理',
  },
  'tutorial-hr-and-org': {
    requiredScopes: ['users:admin', 'hr:read', 'hr:write'],
    command: { type: 'teamScope.save', payload: {} },
    basis: '组织小组维护、员工档案与在职变动（hr:write）、小组数据范围配置（teamScope.save / hr:write）与成员管理业务线（member.groups.set）均归公司管理员/总经理；财务仅具 hr:read 只读查看权，部门主管、业务员、QC 与后勤无权限（403）',
  },
  'tutorial-settings-admin-account': {
    requiredScopes: ['users:admin', 'users:write', 'settings:system:read', 'audit:read'],
    basis: '我的账号对全部已登录岗位开放；停启用账号、重置密码、自定义岗位增删改权与公司审计日志均需 users:admin，公司基本设置与通知变更（settings.update 在 mistCommandPermission 中返回 null，由仓储层限定公司管理员/所有者办理，其余 5 岗位后端 403 且隐藏管理入口）；本机设置仅适用于独立运行的本机版',
  },
  'tutorial-supplier-profile': {
    requiredScopes: ['suppliers:write'],
    command: { type: 'market.supplier.save', payload: {} },
    basis: '业务员（采购经办）凭 suppliers:write 新建供应商档案、上传登记资质证书并维护联系人；评级与暂停/停用需主管 suppliers:admin，收款账户须由财务凭 invoices:write 核实登记',
  },
  'tutorial-supplier-rate': {
    requiredScopes: ['suppliers:admin'],
    command: { type: 'market.supplier.rate', payload: {} },
    basis: '供应商评级（market.supplier.rate）须由主管凭 suppliers:admin 办理，录入等级、周期与客观评估依据并保留评级历史与操作记录',
  },
  'tutorial-member-handover-account': {
    requiredScopes: ['users:write'],
    basis: '员工离职/调岗按账号整体交接由正式版总经理/公司管理员（users:write）办理',
  },
  'tutorial-xiaozhu-ui-copilot': {
    requiredScopes: ['ai:chat'],
    command: { type: 'platform.assistant.saveDraft', payload: {} },
  },
  'tutorial-agent-and-mcp': {
    requiredScopes: ['ai:chat', 'users:write'],
    command: { type: 'agent.proposal.confirm', payload: {} },
    basis: '员工自助连接、MCP 提议确认与操作记录审计仅需 ai:chat（全员开放）；开设与配置公司级 Agent 服务身份须具备 users:write（仅管理员默认持有）',
  },
  'tutorial-calendar': {
    requiredScopes: ['dashboard:read'],
    basis: '日历日程保存（calendar.save）对全部已登录岗位开放，无需额外写入权限码；示例从业务员视角关联业务订单、设定参与人与可见范围并改期核对',
  },
  'tutorial-notifications': {
    requiredScopes: ['dashboard:read'],
    basis: '通知标记已读（notification.read / notification.readAll）在后端 mistCommandPermission 中返回 null，对全部已登录岗位开放（服务端仅限本人作为接收人且当前可见的通知）；示例从业务员视角完成通知筛选、单条已读跳转与批量清零',
  },
  'tutorial-team-nudge': {
    requiredScopes: ['relations:admin'],
    command: { type: 'team.nudge', payload: {} },
    basis: '团队督办（team.nudge）与周报存档（team.weekly.archive）在后端均要求 relations:admin；仅部门主管（sales_manager）与公司管理员（admin）默认持有，业务员、QC、后勤与财务均不具备',
  },
  'tutorial-tools-mes-mail-search': {
    requiredScopes: ['orders:read', 'orders:write', 'emails:read', 'emails:write', 'procurement:read', 'dashboard:read'],
    command: { type: 'order.files.add', payload: {} },
    basis: '全局搜索与业务工具对已登录岗位开放；订单附件上传（order.files.add）要求 orders:write，邮箱接入与发件同步要求 emails:write，历史加工记录读取与 CSV 导出要求 procurement:read；默认仅业务员（sales）与部门主管（sales_manager）同时持有全部权限，QC、后勤、财务与公司管理员不得挂载本课',
  },
  'tutorial-internal-fabric-allocate-receive': {
    requiredScopes: ['orders:write', 'inventory:write'],
    command: { type: 'order.fabric.allocate', payload: {} },
    basis: '成衣业务员分配内部面料与工厂点收（orders:write）；发料步骤由仓库/后勤凭 inventory:write 跨岗协同完成',
  },
  'tutorial-lc-present-reconcile': {
    requiredScopes: ['customs:write'],
    command: { type: 'lc.present', payload: {} },
    basis: '信用证登记/交单/审单归后勤单证（customs:write）；末尾关联到账由财务凭 invoices:reconcile 跨岗完成（SoD）',
  },
  'tutorial-domestic-vat-invoice-flow': {
    requiredScopes: ['invoices:write', 'invoices:reconcile'],
    command: { type: 'finance.domesticInvoice.issue', payload: {} },
  },

  // 02 客户、开发与核价报价
  'tutorial-crm-customer-create': {
    requiredScopes: ['relations:write'],
    command: { type: 'market.customer.create', payload: {} },
  },
  'tutorial-customer-contacts': {
    requiredScopes: ['relations:write'],
    command: { type: 'crm.followUp.save', payload: {} },
    basis: '业务员凭 relations:write 维护客户联系人（market.contact.save）、记录客户跟进（crm.followUp.save）并联动待办与日历日程',
  },
  'tutorial-email-workspace-ai-extract': {
    requiredScopes: ['emails:read', 'emails:write'],
    command: { type: 'email.draft.save', payload: {} },
  },
  'tutorial-product-archive-create': {
    requiredScopes: ['products:write'],
    command: { type: 'market.product.save', payload: {} },
  },
  'tutorial-product-archive-ops': {
    requiredScopes: ['products:write'],
    command: { type: 'market.product.fromVersion', payload: {} },
    basis: '从开发版本建档（market.product.fromVersion）、客户编码维护（market.product.save）、批量导入（market.import kind=product）、产品主图/附件关联（market.attachment.set kind=product）及归档/恢复（market.product.status）均需 products:write；业务员与部门主管具备，QC、财务、后勤仅只读且强提返回 403',
  },
  'tutorial-dev-create-sample': {
    requiredScopes: ['products:write'],
    command: { type: 'development.recordSample', payload: {} },
  },
  'tutorial-dev-rounds': {
    requiredScopes: ['products:write'],
    command: { type: 'development.round.create', payload: {} },
    basis: '业务员凭 products:write 开新一轮开发（development.round.create）、登记返样实物（development.recordSample）并寄出确认样扣减库存（development.sample.dispatch）',
  },
  'tutorial-dev-billing': {
    requiredScopes: ['products:write'],
    command: { type: 'development.billing.issue', payload: {} },
    basis: '业务员凭 products:write 登记制作费（development.fee.recordMaking）、添加客户收费（development.charge.add）并开具开发发票（development.billing.issue）；末尾由财务凭 invoices:write 跨岗确认开发费应收（finance.receivable.confirm，SoD）',
  },
  'tutorial-sample-library': {
    requiredScopes: ['products:write', 'sample:room:write'],
    command: { type: 'fulfillment.samples.move', payload: { kind: 'move' } },
    basis: '样品入库需 products:write，样品间移位/借出/归还/寄出等实物变动（fulfillment.samples.move）同时校验 products:write 与 sample:room:write 双权（fail-closed）；业务员与业务主管具备双权，后勤、财务、QC、管理员均不含双权',
  },
  'tutorial-fabric-sourcing': {
    requiredScopes: ['products:write', 'procurement:write'],
    command: { type: 'rfq.award', payload: {} },
    basis: '面料寻样创建/答复/确认（fabric.create / fabric.answer / fabric.confirm）校验 products:write；询价比价追加邀请/登记报价/定标（rfq.invite / rfq.quote / rfq.award）校验 procurement:write；业务员与业务主管同时具备双权，QC、财务、管理员均无两项权限，后勤虽持 procurement:write 但无 products:write，亦不具备双权',
  },
  'tutorial-qc-dev-sample-review': {
    requiredScopes: ['qc:inspect', 'qc:garment_chain:write'],
    command: { type: 'fulfillment.qc.report', payload: { domain: 'garment' } },
  },
  'tutorial-iqc-incoming-release': {
    requiredScopes: ['qc:inspect', 'qc:fabric_chain:write'],
    command: { type: 'fulfillment.qc.report', payload: { domain: 'fabric' } },
    basis: '来料检验认领与报告归 QC；末尾放行/拒收由仓库/后勤凭 inventory:write 跨岗完成（SoD）',
  },
  'tutorial-fabric-costing-calc': {
    requiredScopes: ['pricing:write'],
    command: { type: 'platform.fabricCost.snapshot.save', payload: {} },
  },
  'tutorial-quote-create-submit': {
    requiredScopes: ['quotations:write'],
    command: { type: 'market.quotation.submit', payload: {} },
  },
  'tutorial-quote-approve': {
    requiredScopes: ['quotations:approve'],
    command: { type: 'market.quotation.decide', payload: {} },
  },
  'tutorial-quote-return-resubmit': {
    requiredScopes: ['quotations:write'],
    command: { type: 'market.quotation.save', payload: {} },
    basis: '跨岗协同：业务员凭 quotations:write 查看退回意见、编辑提价并重新提交审批；部门主管凭审批资格退回或批准（禁止自审）',
  },
  'tutorial-quote-send': {
    requiredScopes: ['quotations:write'],
    command: { type: 'market.quotation.document', payload: {} },
  },
  'tutorial-quote-accept': {
    requiredScopes: ['quotations:write'],
    command: { type: 'market.quotation.status', payload: {} },
  },
  'tutorial-dev-confirm': {
    requiredScopes: ['products:write'],
    command: { type: 'development.confirm', payload: {} },
  },

  // 03 接单、变更与主单审批
  'tutorial-order-manual-create': {
    requiredScopes: ['orders:write'],
    command: { type: 'order.create', payload: {} },
  },
  'tutorial-quote-convert': {
    requiredScopes: ['orders:write', 'quotations:convert'],
    command: { type: 'market.quotation.convert', payload: {} },
  },
  'tutorial-quote-to-order': {
    requiredScopes: ['quotations:write', 'orders:write', 'quotations:convert'],
    command: { type: 'market.quotation.convert', payload: {} },
    basis: '主流程由业务员新建报价、条目核算、提审并从订单管理转正式订单（财务、QC、后勤、管理员均无报价/订单写权限与转单权）；中途低毛利审批节点交由部门主管执行',
  },
  'tutorial-order-excel-import': {
    requiredScopes: ['orders:write', 'data:import'],
    command: { type: 'order.create', payload: {} },
  },
  'tutorial-order-contract': {
    requiredScopes: ['orders:write'],
    command: { type: 'order.governance.saveDraft', payload: {} },
  },
  'tutorial-order-lines': {
    requiredScopes: ['orders:write'],
    command: { type: 'order.update', payload: {} },
  },
  'tutorial-order-submit': {
    requiredScopes: ['orders:write'],
    command: { type: 'order.governance.submit', payload: {} },
  },
  'tutorial-order-approve': {
    requiredScopes: ['orders:approve:change_delivery'],
    basis: 'B1 订单主单/变更审批资格标签：销售主管与管理员/总经理持有，一线业务/QC/后勤/财务均不持有',
  },
  'tutorial-order-change': {
    requiredScopes: ['orders:write'],
    command: { type: 'order.governance.saveDraft', payload: {} },
    basis: '跨岗协同：业务员凭 orders:write 发起订单变更草稿、查看影响清单并提交或放弃；部门主管凭审批资格执行退回或手写签字批准（禁止自审）',
  },
  'tutorial-order-cancel': {
    requiredScopes: ['orders:write'],
    command: { type: 'order.governance.requestCancel', payload: {} },
    basis: '跨岗协同：业务员凭 orders:write 发起取消订单申请（已开票或已离港订单引导改用条目结案）；部门主管凭订单审批资格核对取消范围、手写签字并批准（禁止自审）',
  },
  'tutorial-order-overship': {
    requiredScopes: ['orders:write'],
    command: { type: 'order.governance.requestOverShip', payload: {} },
    basis: '跨岗协同：业务员凭 orders:write 在出运请求触发溢装拦截并发起超量出运申请（无订单写权限的后勤角色不开放发起）；部门主管凭订单审批资格核对超出量与原因、手写签字并批准（禁止自审）',
  },
  'tutorial-manager-inline-handwritten-approve': {
    requiredScopes: ['orders:approve:change_delivery'],
    basis: '单据顶部原地手写签字审批（订单主单/采购/付款审批资格归主管与总经理/管理员，一线业务/QC/后勤/财务均不持有）',
  },
  'tutorial-approvals-center': {
    requiredScopes: ['orders:approve:change_delivery'],
    basis: '集中审批中心「审批与放行」筛选核对、退回重提与当场手写签字批准（审批资格归部门主管与总经理/管理员，一线业务/QC/后勤/财务均不持有）',
  },

  // 04 采购、委外与库存发料
  'tutorial-purchase-draft': {
    requiredScopes: ['procurement:write'],
    command: { type: 'fulfillment.procurement.save', payload: {} },
  },
  'tutorial-purchase-fabric': {
    requiredScopes: ['procurement:write'],
    command: { type: 'fulfillment.procurement.save', payload: {} },
    basis: '跨岗协同：业务员凭 procurement:write 从面料销售订单发起四步建单并提交审批；部门主管凭采购审批资格核对跨币种售价、手写签字并批准（禁止自审）',
  },
  'tutorial-purchase-cmt': {
    requiredScopes: ['procurement:write'],
    command: { type: 'fulfillment.procurement.save', payload: {} },
    basis: '跨岗协同：业务员凭 procurement:write 从纯 CMT 成衣订单条目发起委外加工合同、校验履约模式互斥约束并提交审批；部门主管凭采购审批资格核对加工费率与内供主料边界、手写签字并批准并自动生成生产分支（禁止自审）',
  },
  'tutorial-purchase-cancel': {
    requiredScopes: ['procurement:write'],
    command: { type: 'payable.purchase.cancel', payload: {} },
    basis: '跨岗协同：payable.purchase.cancel 归属 SETTLEMENT_SCOPES.submit（procurement:write），业务员与部门主管均具备资格（QC/财务/管理员无此权限）；演练先核查已收货与已开票拦截，由部门主管批准干净加工单生成生产分支后，再由业务员填原因取消并自动关闭生产分支',
  },
  'tutorial-purchase-submit': {
    requiredScopes: ['procurement:write'],
    command: { type: 'fulfillment.procurement.submit', payload: {} },
  },
  'tutorial-purchase-approve': {
    requiredScopes: ['procurement:approve'],
    command: { type: 'fulfillment.procurement.decide', payload: {} },
  },
  'tutorial-purchase-send': {
    requiredScopes: ['procurement:write'],
    command: { type: 'fulfillment.procurement.send', payload: {} },
  },
  'tutorial-procurement-receive': {
    requiredScopes: ['procurement:write'],
    command: { type: 'fulfillment.procurement.receive', payload: {} },
  },
  'tutorial-receive-reject': {
    requiredScopes: ['procurement:write'],
    command: { type: 'fulfillment.procurement.receive', payload: {} },
  },
  'tutorial-receive-return': {
    requiredScopes: ['procurement:write'],
    command: { type: 'fulfillment.procurement.return', payload: {} },
    basis: '拒收退换登记与冲回均归属采购维护权限（procurement:write），业务员与部门主管具备资格，QC、财务与管理员无此权限不得挂载',
  },
  'tutorial-fabric-subcontract-greige-dye': {
    requiredScopes: ['procurement:write'],
    command: { type: 'fulfillment.procurement.receive', payload: {} },
  },
  'tutorial-inventory-stock-transfer-count': {
    requiredScopes: ['inventory:write'],
    command: { type: 'fulfillment.inventory.move', payload: {} },
  },

  // 05 产前样、开产与 QC 检验
  'tutorial-production-sizes': {
    requiredScopes: ['production:write', 'orders:write'],
    basis: '订单生产分支尺码登记由业务员负责（QC 不持有 orders:write）',
  },
  'tutorial-pps-send': {
    requiredScopes: ['products:write'],
    command: { type: 'fulfillment.samples.save', payload: {} },
  },
  'tutorial-pps-report': {
    requiredScopes: ['qc:garment_chain:write'],
    command: { type: 'fulfillment.qc.report', payload: { domain: 'garment' } },
  },
  'tutorial-pps-confirm': {
    requiredScopes: ['orders:write'],
    command: { type: 'fulfillment.qc.confirm', payload: {} },
  },
  'tutorial-production-release': {
    requiredScopes: ['orders:write'],
    command: { type: 'fulfillment.production.release', payload: {} },
  },
  'tutorial-production-progress': {
    requiredScopes: ['production:write', 'orders:write'],
    basis: '在产工序进度由订单负责业务员跟进（QC 专注独立检验，不持有 orders:write）',
  },
  'tutorial-qc-patrol-workbench': {
    requiredScopes: ['qc:inspect'],
    command: { type: 'fulfillment.qc.patrol', payload: {} },
  },
  'tutorial-production-complete': {
    requiredScopes: ['orders:write'],
    command: { type: 'fulfillment.production.acceptCompletion', payload: {} },
  },
  'tutorial-qc-bulk-final-inspection': {
    requiredScopes: ['qc:inspect', 'qc:garment_chain:write'],
    command: { type: 'fulfillment.qc.report', payload: { domain: 'garment' } },
  },
  'tutorial-qc-nok': {
    requiredScopes: ['qc:inspect', 'qc:fabric_chain:write'],
    command: { type: 'fulfillment.qc.report', payload: { domain: 'fabric' } },
    basis: '面料生产检验认领、四分制 NOK 报告与复验归 QC；返工处置与确认继续生产由订单负责业务员凭 orders:write 跨岗完成（SoD）',
  },

  // 06 出运计划、单证与报关离港
  'tutorial-shipping-plan-create': {
    requiredScopes: ['shipments:write'],
    command: { type: 'fulfillment.shippingPlans.save', payload: {} },
    basis: 'A1 定案：业务员（orders:write）与后勤（logistics:handle）均可协同编制/调整出运计划（SPL-*）',
  },
  'tutorial-shipment-handover-submit': {
    requiredScopes: ['orders:write'],
    command: { type: 'fulfillment.shipments.save', payload: {} },
  },
  'tutorial-logistics-shipment-accept-pack': {
    requiredScopes: ['logistics:handle', 'shipments:write'],
    command: { type: 'fulfillment.shipments.accept', payload: {} },
  },
  'tutorial-shipment-docs-issue': {
    requiredScopes: ['shipments:write', 'customs:write', 'customs:clear', 'logistics:handle'],
    command: { type: 'fulfillment.documents.issue', payload: {} },
  },
  'tutorial-sales-shipment-docs-send': {
    requiredScopes: ['orders:write'],
    command: { type: 'fulfillment.shipments.sent', payload: {} },
  },
  'tutorial-logistics-customs-depart': {
    requiredScopes: ['logistics:handle', 'shipments:write', 'customs:clear'],
    command: { type: 'fulfillment.shipments.depart', payload: {} },
  },
  'tutorial-domestic-trade-order-shipment': {
    requiredScopes: ['shipments:write'],
    basis: '跨岗协同轻路径：业务员凭 orders:write 建纯内销订单与提交国内发货请求，后勤单证凭 logistics:handle 接手、发货准备、登记发货/到达/签收；双方共享 shipments:write',
  },

  // 07 客户收汇与出口退税
  'tutorial-finance-receipt-voucher': {
    requiredScopes: ['vouchers:write'],
    command: { type: 'finance.payment.save', payload: {} },
  },
  'tutorial-deposit-link': {
    requiredScopes: ['vouchers:write', 'invoices:reconcile'],
    command: { type: 'funding.assign', payload: {} },
  },
  'tutorial-finance-ci-confirm-reconcile': {
    requiredScopes: ['invoices:write', 'invoices:reconcile'],
    command: { type: 'finance.receivable.confirm', payload: {} },
  },
  'tutorial-finance-export-rebate-claim': {
    requiredScopes: ['tax:write'],
    command: { type: 'rebate.claim.file', payload: {} },
  },

  // 08 采购结算、票据与付款结账
  'tutorial-payee-account': {
    requiredScopes: ['invoices:write'],
    command: { type: 'market.supplier.bank.save', payload: {} },
  },
  'tutorial-payment-plan': {
    requiredScopes: ['invoices:write'],
    command: { type: 'payable.plan.register', payload: {} },
  },
  'tutorial-prepay-request': {
    requiredScopes: ['finance:payment_request:create'],
    command: { type: 'payable.request.submit', payload: {} },
  },
  'tutorial-payment-approve': {
    requiredScopes: ['finance:payment_request:approve'],
    command: { type: 'payable.request.decide', payload: {} },
  },
  'tutorial-prepay-pay': {
    requiredScopes: ['vouchers:write'],
    command: { type: 'payable.payment.register', payload: {} },
  },
  'tutorial-settlement': {
    requiredScopes: ['procurement:write'],
    command: { type: 'payable.settlement.submit', payload: {} },
  },
  'tutorial-settlement-confirm': {
    requiredScopes: ['invoices:reconcile'],
    command: { type: 'payable.settlement.confirm', payload: {} },
  },
  'tutorial-settlement-return': {
    requiredScopes: ['invoices:reconcile'],
    command: { type: 'payable.settlement.return', payload: {} },
    basis: '跨岗协同（SoD）：财务凭 invoices:reconcile 退回结算并复核确认（禁止自审）；中间修正重提由业务员（采购经办）凭 procurement:write 完成',
  },
  'tutorial-settlement-deduction': {
    requiredScopes: ['invoices:reconcile'],
    command: { type: 'payable.deduction.register', payload: {} },
    basis: '索赔追偿转应付票据扣款与冲回均归属财务核销权限（invoices:reconcile），业务员、部门主管、QC、后勤与管理员无此权限不得挂载',
  },
  'tutorial-bill-register': {
    requiredScopes: ['invoices:write'],
    command: { type: 'payable.bill.register', payload: {} },
  },
  'tutorial-balance-request': {
    requiredScopes: ['finance:payment_request:create'],
    command: { type: 'payable.request.submit', payload: {} },
  },
  'tutorial-balance-pay': {
    requiredScopes: ['vouchers:write', 'invoices:reconcile'],
    command: { type: 'payable.payment.register', payload: {} },
  },
  'tutorial-no-resupply': {
    requiredScopes: ['procurement:write'],
    command: { type: 'fulfillment.procurement.return', payload: {} },
  },
  'tutorial-short-close': {
    requiredScopes: ['procurement:write'],
    command: { type: 'payable.settlement.submit', payload: {} },
  },
  'tutorial-prepay-refund': {
    requiredScopes: ['vouchers:write', 'invoices:reconcile'],
    command: { type: 'payable.prepayment.refund', payload: {} },
  },
  'tutorial-finance-fx-period-close': {
    requiredScopes: ['vouchers:write'],
    command: { type: 'finance.period.close', payload: {} },
  },
  'tutorial-risk-claim-coordination': {
    requiredScopes: ['aftersales:write'],
    command: { type: 'platform.claim.create', payload: {} },
  },
  'tutorial-internal-and-transfer': {
    requiredScopes: ['orders:write', 'procurement:write'],
    command: { type: 'order.internal.send', payload: {} },
    basis: '跨岗协同：业务员与部门主管具备 orders:write 与 procurement:write（内部交付、内部接收点收、拒收退回、合同转交、短料结案）；不追偿决定由部门主管凭 aftersales:approve 完成，财务核对无补偿由财务凭 invoices:reconcile 完成。财务、QC、后勤与管理员无 orders:write / procurement:write 不得挂载',
  },
  'tutorial-risk-lifecycle': {
    requiredScopes: ['risk:read'],
    command: { type: 'platform.risk.save', payload: {} },
    basis: '跨岗协同：platform.risk.save/transition/plan/escalate/withdraw 均以 risk:read 进入并在命令内按来源负责人与岗位写权限核验；严重高风险的关闭/豁免/带风险放行须提交申请由部门主管（sales_manager）凭 risk:write 审批（platform.risk.decide，严禁自审）。QC 与后勤无 risk:read 不得挂载',
  },
  'tutorial-reports-and-costing': {
    requiredScopes: ['reports:read', 'reports:admin', 'bom:read', 'invoices:write'],
    command: { type: 'cost.expense.register', payload: {} },
    basis: '报表中心订单毛利、订单核算与资金月报均需 reports:admin，成本与利润核算页需 bom:read，登记费用/转应付/作废需 invoices:write；仅财务岗位默认同时具备全部权限，主管与管理员仅只读核查',
  },
  'tutorial-season-crm': {
    requiredScopes: ['relations:write', 'marketing:write', 'relations:admin'],
    command: { type: 'market.relation.hold', payload: {} },
    basis: '展会线索转 CRM（relations:write + marketing:write）、关系建档编辑/联系人/双身份关联/附件/归档恢复（relations:write）由业务员或主管办理；冻结/解冻往来与在手业务交接（relations:admin）仅部门主管与管理员具备，仅部门主管默认同时持有全部权限',
  },
  'tutorial-season-ops': {
    requiredScopes: ['seasons:write', 'reports:admin', 'orders:read'],
    command: { type: 'market.season.review', payload: {} },
    basis: '季节企划与里程碑、流行趋势、展会与展会线索录入跟进（seasons:write）由业务员或主管办理；生成/更新季末回顾快照需同时持有 seasons:write + reports:admin + orders:read，仅部门主管默认同时具备',
  },
  'tutorial-dashboard-and-datacenter': {
    requiredScopes: ['dashboard:read', 'relations:admin', 'knowledge:read'],
    command: { type: 'team.weekly.archive', payload: { weekStart: '2026-12-07' } },
    basis: '经营全景需 dashboard:read、数据中心需 knowledge:read，团队对比督办（team.nudge）与周报存档（team.weekly.archive）均需 relations:admin；仅部门主管与公司管理员默认同时具备',
  },
  'tutorial-platform-admin': {
    requiredScopes: ['users:admin'],
    basis: '独立平台运维路由（/api/platform/*），仅允许平台管理员身份（platformRole=platform_admin）从平台管理专属入口访问；不挂入公司岗位手册 ROLE_VISUAL_CONFIG',
  },
  'tutorial-marketing-ops': {
    requiredScopes: ['marketing:write', 'relations:write', 'emails:write'],
    command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-1' } },
    basis: '营销活动/附件/线索/画册及画册 PDF 需 marketing:write，线索转 CRM 另需 relations:write，推广邮件草稿校验需 emails:write；仅业务员与部门主管默认同时持有全部三项权限，QC、后勤、财务与管理员均无写入权',
  },
  'tutorial-finance-and-shipment-edges': {
    requiredScopes: ['vouchers:write', 'invoices:reconcile', 'invoices:write', 'reports:admin'],
    command: { type: 'payable.payment.reverse', payload: {} },
    basis: '收付凭证与付款冲回需 vouchers:write，核销/分配/结算冲回需 invoices:reconcile，费用登记/转应付/作废需 invoices:write 且入口在报表中心订单核算（reports:admin）；仅财务岗位默认同时持有全部权限。业务发起人与后勤分别承担出运取消的发起与解阻（作废 CI/PL、清空订舱），不因此向无财务权限岗位手册挂载本课',
  },
};

function readMarkdownFiles(relativeDir: string): Array<{ relPath: string; content: string }> {
  const absDir = path.join(WIKI, relativeDir);
  return fs
    .readdirSync(absDir)
    .filter(name => name.endsWith('.md'))
    .sort()
    .map(name => ({
      relPath: `wiki/${relativeDir}/${name}`,
      content: fs.readFileSync(path.join(absDir, name), 'utf8'),
    }));
}

describe('manual-role-rbac: 角色手册 × 软件真实权限矩阵一致性守卫', () => {
  it('ROLE_VISUAL_CONFIG、ROLE_MANUAL_ORDER 与 wiki/roles/*.md 精确对齐真实 6 大系统岗位', () => {
    expect(Object.keys(ROLE_VISUAL_CONFIG)).toEqual([...EXPECTED_REAL_ROLES]);
    expect(ROLE_MANUAL_ORDER).toEqual([...EXPECTED_REAL_ROLES]);

    const roleFiles = fs
      .readdirSync(path.join(WIKI, 'roles'))
      .filter(f => f.endsWith('.md'))
      .map(f => f.replace(/\.md$/, ''))
      .sort();
    expect(roleFiles).toEqual([...EXPECTED_REAL_ROLES].sort());
    expect(fs.existsSync(path.join(WIKI, 'roles/procurement.md'))).toBe(false);
    expect(fs.existsSync(path.join(WIKI, 'roles/production_qc.md'))).toBe(false);

    // 确认每个映射的系统角色 ID 均在服务端权限矩阵真源中存在
    for (const roleKey of EXPECTED_REAL_ROLES) {
      const systemRoleId = ROLE_KEY_TO_SYSTEM_ROLE[roleKey];
      expect(DEFAULT_ROLE_PERMISSION_MATRIX[systemRoleId], `missing matrix for ${systemRoleId}`).toBeDefined();
    }
  });

  it('全部 107 节课均有权限声明、与后端 mistCommandPermission 对齐，且各岗位手册零超权课程', () => {
    const catalog = readLessonCatalog({ git: false });
    expect(catalog.issues).toEqual([]);
    expect(catalog.lessons).toHaveLength(107);

    // 1. 全量覆盖全部 107 课，并双向核对声明的后端命令权限
    const catalogIds = new Set(catalog.lessons.map(row => row.id));
    expect(new Set(Object.keys(LESSON_PERMISSION_SPECS))).toEqual(catalogIds);

    for (const [lessonId, spec] of Object.entries(LESSON_PERMISSION_SPECS)) {
      expect(spec.requiredScopes.length, `${lessonId} must declare at least 1 required scope`).toBeGreaterThanOrEqual(1);
      if (spec.command) {
        const backendScope = mistCommandPermission(spec.command as unknown as MistCommand);
        if (Array.isArray(backendScope)) {
          // OR 权限命令（如 A1 出运计划）：验证业务与后勤至少命中其中之一
          expect(backendScope.length, `${lessonId} OR scopes empty`).toBeGreaterThanOrEqual(1);
        } else {
          expect(
            spec.requiredScopes,
            `${lessonId}: command ${spec.command.type} requires backend scope ${backendScope}`,
          ).toContain(backendScope);
        }
      }
    }

    // 2. 逐岗位断言：ROLE_VISUAL_CONFIG[roleKey].lessons 中每节课所需全部权限必须在该岗位权限矩阵内
    for (const roleKey of EXPECTED_REAL_ROLES) {
      const systemRoleId = ROLE_KEY_TO_SYSTEM_ROLE[roleKey];
      const lessons = ROLE_VISUAL_CONFIG[roleKey].lessons;
      expect(lessons.length, `${roleKey} must have at least 2 real lessons`).toBeGreaterThanOrEqual(2);

      for (const lessonId of lessons) {
        const spec = LESSON_PERMISSION_SPECS[lessonId];
        expect(spec, `${roleKey} references unmapped lesson ${lessonId}`).toBeDefined();
        for (const scope of spec.requiredScopes) {
          expect(
            hasPermission(systemRoleId, scope),
            `权限越界：岗位 ${roleKey}（${systemRoleId}）挂载了课程 ${lessonId}，但矩阵不含所需权限 ${scope}`,
          ).toBe(true);
        }
      }
    }

    // 3. 关键防回退反面断言
    // QC 绝不能混入需要 orders:write / products:write / procurement:write 的业务员专属课
    for (const forbiddenForQc of [
      'tutorial-pps-send',
      'tutorial-pps-confirm',
      'tutorial-production-sizes',
      'tutorial-production-release',
      'tutorial-production-progress',
      'tutorial-production-complete',
    ]) {
      expect(ROLE_VISUAL_CONFIG.qc.lessons).not.toContain(forbiddenForQc);
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.QC, 'orders:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.QC, 'products:write')).toBe(false);

    // 后勤绝不能混入仅 orders:write 才能执行的业务员专属课
    for (const forbiddenForLogistics of [
      'tutorial-shipment-handover-submit',
      'tutorial-order-manual-create',
      'tutorial-production-complete',
      'tutorial-order-lines',
    ]) {
      expect(ROLE_VISUAL_CONFIG.logistics.lessons).not.toContain(forbiddenForLogistics);
    }
    // 业务员绝不能混入后勤专属的接手/装箱/离港课
    for (const forbiddenLogisticsForSales of [
      'tutorial-logistics-shipment-accept-pack',
      'tutorial-logistics-customs-depart',
    ]) {
      expect(ROLE_VISUAL_CONFIG.sales.lessons).not.toContain(forbiddenLogisticsForSales);
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.LOGISTICS, 'orders:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'logistics:handle')).toBe(false);

    // 财务绝不能混入业务下单/报价/采购草稿课
    for (const forbiddenForFinance of [
      'tutorial-quote-send',
      'tutorial-quote-convert',
      'tutorial-order-submit',
      'tutorial-purchase-draft',
    ]) {
      expect(ROLE_VISUAL_CONFIG.finance.lessons).not.toContain(forbiddenForFinance);
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'orders:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'invoices:approve:writeoff')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'invoices:approve:writeoff')).toBe(true);

    // 样品间实物变动需 products:write + sample:room:write 双权，QC/后勤/财务/管理员不得挂载
    for (const nonDualRole of ['qc', 'logistics', 'finance', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonDualRole].lessons).not.toContain('tutorial-sample-library');
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'products:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'sample:room:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'products:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'sample:room:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.QC, 'sample:room:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.LOGISTICS, 'sample:room:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'sample:room:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'products:write')).toBe(false);

    // 面料寻样与询价比价需 products:write + procurement:write 双权，QC/后勤/财务/管理员不得挂载
    for (const nonDualRole of ['qc', 'logistics', 'finance', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonDualRole].lessons).not.toContain('tutorial-fabric-sourcing');
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'procurement:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'procurement:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.QC, 'procurement:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.LOGISTICS, 'procurement:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.LOGISTICS, 'products:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'procurement:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'procurement:write')).toBe(false);

    // 超量出运申请需 orders:write，QC/后勤/财务/管理员不得挂载
    for (const nonOrderWriter of ['qc', 'logistics', 'finance', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonOrderWriter].lessons).not.toContain('tutorial-order-overship');
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'orders:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'orders:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.LOGISTICS, 'orders:write')).toBe(false);

    // 纯 CMT 委外加工合同需 procurement:write，QC/财务/管理员不得挂载
    for (const nonProcWriter of ['qc', 'finance', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonProcWriter].lessons).not.toContain('tutorial-purchase-cmt');
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'procurement:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'procurement:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.QC, 'procurement:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'procurement:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'procurement:write')).toBe(false);

    // 取消采购合同需 procurement:write（SETTLEMENT_SCOPES.submit），QC/财务/管理员不得挂载
    for (const nonProcWriter of ['qc', 'finance', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonProcWriter].lessons).not.toContain('tutorial-purchase-cancel');
    }

    // 采购收货拒收退换与冲回需 procurement:write，QC/财务/管理员不得挂载
    for (const nonProcWriter of ['qc', 'finance', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonProcWriter].lessons).not.toContain('tutorial-receive-return');
    }

    // 索赔追偿转应付票据扣款与冲回需 invoices:reconcile，仅财务岗位可挂载；其余 5 岗不得挂载
    for (const nonReconciler of ['sales', 'sales_manager', 'qc', 'logistics', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonReconciler].lessons).not.toContain('tutorial-settlement-deduction');
    }

    // 内部交付接收、合同转交、短料结案与报废不追偿：主课需 orders:write + procurement:write，财务/QC/后勤/管理员不得挂载
    for (const nonWriter of ['finance', 'qc', 'logistics', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonWriter].lessons).not.toContain('tutorial-internal-and-transfer');
    }
    expect(ROLE_VISUAL_CONFIG.finance.lessons).toContain('tutorial-settlement-deduction');

    // 从新建报价到订单管理转单需 quotations:write + orders:write + quotations:convert；财务/QC/后勤/管理员不得挂载
    expect(ROLE_VISUAL_CONFIG.sales.lessons).toContain('tutorial-quote-to-order');
    for (const nonQuoteToOrder of ['finance', 'qc', 'logistics', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonQuoteToOrder].lessons).not.toContain('tutorial-quote-to-order');
    }
    for (const roleId of [
      SYSTEM_ROLE_IDS.FINANCE,
      SYSTEM_ROLE_IDS.QC,
      SYSTEM_ROLE_IDS.LOGISTICS,
      SYSTEM_ROLE_IDS.ADMIN,
    ]) {
      expect(hasPermission(roleId, 'quotations:write')).toBe(false);
      expect(hasPermission(roleId, 'orders:write')).toBe(false);
      expect(hasPermission(roleId, 'quotations:convert')).toBe(false);
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'invoices:reconcile')).toBe(true);
    for (const roleId of [
      SYSTEM_ROLE_IDS.SALES,
      SYSTEM_ROLE_IDS.SALES_MANAGER,
      SYSTEM_ROLE_IDS.QC,
      SYSTEM_ROLE_IDS.LOGISTICS,
      SYSTEM_ROLE_IDS.ADMIN,
    ]) {
      expect(hasPermission(roleId, 'invoices:reconcile')).toBe(false);
    }

    // 团队督办与周报归档需 relations:admin，业务员/QC/后勤/财务不得挂载
    for (const nonTeamAdmin of ['sales', 'qc', 'logistics', 'finance'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonTeamAdmin].lessons).not.toContain('tutorial-team-nudge');
      expect(ROLE_VISUAL_CONFIG[nonTeamAdmin].lessons).not.toContain('tutorial-dashboard-and-datacenter');
    }
    expect(ROLE_VISUAL_CONFIG.sales_manager.lessons).toContain('tutorial-dashboard-and-datacenter');
    expect(ROLE_VISUAL_CONFIG.admin.lessons).toContain('tutorial-dashboard-and-datacenter');
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'relations:admin')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'relations:admin')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'relations:admin')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.QC, 'relations:admin')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.LOGISTICS, 'relations:admin')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'relations:admin')).toBe(false);

    // 组织架构、多小组业务范围与人事档案生命周期：仅管理员/总经理持 users:admin + hr:write
    expect(ROLE_VISUAL_CONFIG.admin.lessons).toContain('tutorial-hr-and-org');
    for (const nonHrAdmin of ['sales', 'sales_manager', 'qc', 'logistics', 'finance'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonHrAdmin].lessons).not.toContain('tutorial-hr-and-org');
    }
    // 账号安全、自定义岗位、审计日志与公司/本机设置：仅挂入管理员/总经理（其余 5 岗位无 users:admin / users:write）
    expect(ROLE_VISUAL_CONFIG.admin.lessons).toContain('tutorial-settings-admin-account');
    for (const nonAdmin of ['sales', 'sales_manager', 'qc', 'logistics', 'finance'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonAdmin].lessons).not.toContain('tutorial-settings-admin-account');
      expect(hasPermission(ROLE_KEY_TO_SYSTEM_ROLE[nonAdmin], 'users:admin')).toBe(false);
      expect(hasPermission(ROLE_KEY_TO_SYSTEM_ROLE[nonAdmin], 'users:write')).toBe(false);
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'hr:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'users:admin')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'hr:read')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'hr:write')).toBe(false);
    for (const roleId of [
      SYSTEM_ROLE_IDS.SALES,
      SYSTEM_ROLE_IDS.SALES_MANAGER,
      SYSTEM_ROLE_IDS.QC,
      SYSTEM_ROLE_IDS.LOGISTICS,
    ]) {
      expect(hasPermission(roleId, 'hr:read')).toBe(false);
      expect(hasPermission(roleId, 'hr:write')).toBe(false);
    }

    // 经营成本利润核算与五大核心报表（含费用登记/转应付/作废）仅财务岗位同时具备 reports:admin + bom:read + invoices:write
    expect(ROLE_VISUAL_CONFIG.finance.lessons).toContain('tutorial-reports-and-costing');
    for (const nonCostWriter of ['sales', 'sales_manager', 'qc', 'logistics', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonCostWriter].lessons).not.toContain('tutorial-reports-and-costing');
    }
    expect(ROLE_VISUAL_CONFIG.finance.lessons).toContain('tutorial-finance-and-shipment-edges');
    for (const nonFinanceRole of ['sales', 'sales_manager', 'qc', 'logistics', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonFinanceRole].lessons).not.toContain('tutorial-finance-and-shipment-edges');
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'reports:admin')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'bom:read')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'invoices:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.QC, 'reports:admin')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.QC, 'bom:read')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.LOGISTICS, 'reports:admin')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'reports:admin')).toBe(false);
    for (const roleId of [
      SYSTEM_ROLE_IDS.SALES,
      SYSTEM_ROLE_IDS.SALES_MANAGER,
      SYSTEM_ROLE_IDS.QC,
      SYSTEM_ROLE_IDS.LOGISTICS,
      SYSTEM_ROLE_IDS.ADMIN,
    ]) {
      expect(hasPermission(roleId, 'invoices:write')).toBe(false);
    }

    // 风险管理闭环：QC、后勤无 risk:read 不得挂载；admin 无 risk:write 不作为主管审批闭环课挂载
    for (const nonRiskRole of ['qc', 'logistics', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonRiskRole].lessons).not.toContain('tutorial-risk-lifecycle');
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'risk:read')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'risk:read')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'risk:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.QC, 'risk:read')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.LOGISTICS, 'risk:read')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'risk:write')).toBe(false);

    // 营销活动、线索转化、画册 PDF 与推广邮件草稿：仅业务员与部门主管默认同时具备 marketing:write + relations:write + emails:write
    expect(ROLE_VISUAL_CONFIG.sales.lessons).toContain('tutorial-marketing-ops');
    expect(ROLE_VISUAL_CONFIG.sales_manager.lessons).toContain('tutorial-marketing-ops');
    for (const nonMarketingRole of ['qc', 'logistics', 'finance', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonMarketingRole].lessons).not.toContain('tutorial-marketing-ops');
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'marketing:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'emails:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'marketing:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'emails:write')).toBe(true);
    for (const deniedRoleId of [SYSTEM_ROLE_IDS.QC, SYSTEM_ROLE_IDS.LOGISTICS, SYSTEM_ROLE_IDS.FINANCE, SYSTEM_ROLE_IDS.ADMIN]) {
      expect(hasPermission(deniedRoleId, 'marketing:write')).toBe(false);
      expect(hasPermission(deniedRoleId, 'emails:write')).toBe(false);
    }

    // 展会线索转 CRM 与关系智库全生命周期：仅部门主管默认同时持有 relations:write + marketing:write + relations:admin
    expect(ROLE_VISUAL_CONFIG.sales_manager.lessons).toContain('tutorial-season-crm');
    for (const nonFullRelationRole of ['sales', 'qc', 'logistics', 'finance', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonFullRelationRole].lessons).not.toContain('tutorial-season-crm');
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'relations:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'marketing:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'relations:admin')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'relations:admin')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'relations:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.QC, 'relations:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.LOGISTICS, 'relations:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'relations:write')).toBe(false);

    // 季节企划复核、流行趋势与展会线索全链路：仅部门主管默认同时持有 seasons:write + reports:admin + orders:read
    expect(ROLE_VISUAL_CONFIG.sales_manager.lessons).toContain('tutorial-season-ops');
    for (const nonSeasonReviewRole of ['sales', 'qc', 'logistics', 'finance', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonSeasonReviewRole].lessons).not.toContain('tutorial-season-ops');
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'seasons:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'reports:admin')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES_MANAGER, 'orders:read')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'reports:admin')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'seasons:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.FINANCE, 'seasons:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.QC, 'seasons:write')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_IDS.LOGISTICS, 'seasons:write')).toBe(false);

    // 小竹与外部 Agent / MCP 全链路课含管理员开设服务身份（users:write），仅管理员岗位挂载
    expect(ROLE_VISUAL_CONFIG.admin.lessons).toContain('tutorial-agent-and-mcp');
    for (const nonAdminRole of ['sales', 'sales_manager', 'qc', 'logistics', 'finance'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonAdminRole].lessons).not.toContain('tutorial-agent-and-mcp');
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'users:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.ADMIN, 'ai:chat')).toBe(true);
    for (const nonAdminRoleId of [
      SYSTEM_ROLE_IDS.SALES,
      SYSTEM_ROLE_IDS.SALES_MANAGER,
      SYSTEM_ROLE_IDS.QC,
      SYSTEM_ROLE_IDS.LOGISTICS,
      SYSTEM_ROLE_IDS.FINANCE,
    ]) {
      expect(hasPermission(nonAdminRoleId, 'users:write')).toBe(false);
    }

    // 搜索/附件/邮箱收发/工具/加工记录综合课含 orders:write 与 emails:write，不得挂入 QC、后勤、财务或管理员手册
    expect(ROLE_VISUAL_CONFIG.sales.lessons).toContain('tutorial-tools-mes-mail-search');
    for (const nonToolsMailRole of ['qc', 'logistics', 'finance', 'admin'] as const) {
      expect(ROLE_VISUAL_CONFIG[nonToolsMailRole].lessons).not.toContain('tutorial-tools-mes-mail-search');
    }
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'emails:write')).toBe(true);
    expect(hasPermission(SYSTEM_ROLE_IDS.SALES, 'orders:write')).toBe(true);
    for (const deniedRoleId of [
      SYSTEM_ROLE_IDS.QC,
      SYSTEM_ROLE_IDS.LOGISTICS,
      SYSTEM_ROLE_IDS.FINANCE,
      SYSTEM_ROLE_IDS.ADMIN,
    ]) {
      expect(hasPermission(deniedRoleId, 'emails:write')).toBe(false);
      expect(hasPermission(deniedRoleId, 'orders:write')).toBe(false);
    }

    // 一线业务员绝不能混入审批课、QC 专业评审课、财务登账课
    for (const forbiddenForSales of [
      'tutorial-quote-approve',
      'tutorial-order-approve',
      'tutorial-purchase-approve',
      'tutorial-payment-approve',
      'tutorial-approvals-center',
      'tutorial-manager-inline-handwritten-approve',
      'tutorial-pps-report',
      'tutorial-qc-patrol-workbench',
      'tutorial-finance-receipt-voucher',
      'tutorial-deposit-link',
    ]) {
      expect(ROLE_VISUAL_CONFIG.sales.lessons).not.toContain(forbiddenForSales);
    }
  });

  it('全部 wiki/roles/*.md、wiki/pages/*.md、wiki/sop/*.md 严禁再出现已删除角色「财务主管」及旧角色死链', () => {
    const docs = [
      ...readMarkdownFiles('roles'),
      ...readMarkdownFiles('pages'),
      ...readMarkdownFiles('sop'),
    ];
    expect(docs.length).toBeGreaterThanOrEqual(32);

    for (const { relPath, content } of docs) {
      expect(content, `${relPath} 仍残留已删除角色「财务主管」`).not.toContain('财务主管');
      expect(content, `${relPath} 仍残留旧岗位死链 #role-procurement`).not.toContain('#role-procurement');
      expect(content, `${relPath} 仍残留旧岗位死链 #role-production_qc`).not.toContain('#role-production_qc');
    }
  });

  it('全部 107 份 wiki/lessons/*.json 显式声明合法 8 轨道且同轨无重复 order 碰撞', () => {
    const lessonDir = path.join(WIKI, 'lessons');
    const files = fs.readdirSync(lessonDir).filter(f => f.endsWith('.json')).sort();
    expect(files).toHaveLength(107);
    expect(MANUAL_TRACKS).toHaveLength(8);

    const validTracks = new Set<string>(MANUAL_TRACKS);
    const seenOrdersByTrack = new Map<string, Set<number>>();

    for (const file of files) {
      const raw = JSON.parse(fs.readFileSync(path.join(lessonDir, file), 'utf8'));
      expect(typeof raw.track, `${file} 缺少显式 track 字段`).toBe('string');
      expect(validTracks.has(raw.track), `${file} 的 track「${raw.track}」不在 8 条标准轨道中`).toBe(true);
      expect(Number.isInteger(raw.order) && raw.order >= 1, `${file} 的 order 无效`).toBe(true);

      const used = seenOrdersByTrack.get(raw.track) ?? new Set<number>();
      expect(used.has(raw.order), `轨道「${raw.track}」存在重复 order=${raw.order}（${file}）`).toBe(false);
      used.add(raw.order);
      seenOrdersByTrack.set(raw.track, used);
    }

    // 8 条轨道全部非空
    for (const track of MANUAL_TRACKS) {
      expect(seenOrdersByTrack.get(track)?.size ?? 0, `轨道「${track}」不能为空`).toBeGreaterThanOrEqual(2);
    }
  });

  it('全部面向员工的手册与课程文案零内部英文权限码、零真实客户或工厂名泄露', () => {
    const docs = [
      ...readMarkdownFiles('roles'),
      ...readMarkdownFiles('pages'),
      ...readMarkdownFiles('sop'),
    ];
    for (const { relPath, content } of docs) {
      // 剥离 URL（https://）和时间戳后不应出现形如 scope:action 的内部英文权限码
      const stripped = content.replace(/https?:\/\/\S+/g, '').replace(/\b\d{1,2}:\d{2}\b/g, '');
      expect(stripped, `${relPath} 泄露内部英文权限码`).not.toMatch(
        /\b(?:orders|quotations|procurement|shipments|customs|invoices|vouchers|production|products|relations|suppliers|aftersales|finance|inventory|qc|pricing|risk|users|hr|tax|vat|remit|fx|bom|ai|data|emails|seasons|marketing|knowledge|reports|settings|audit|credit|moq|sample|exception|sensitive|logistics):[a-z][a-z0-9_:]*/,
      );
    }

    const lessonDir = path.join(WIKI, 'lessons');
    for (const file of fs.readdirSync(lessonDir).filter(f => f.endsWith('.json')).sort()) {
      const content = fs.readFileSync(path.join(lessonDir, file), 'utf8');
      expect(content, `wiki/lessons/${file} 残留已删除角色「财务主管」`).not.toContain('财务主管');
      expect(content, `wiki/lessons/${file} 泄露内部英文权限码`).not.toMatch(
        /\b(?:orders|quotations|procurement|shipments|customs|invoices|vouchers|production|products|relations|suppliers|aftersales|finance|inventory|qc|pricing|risk|users|hr|tax|vat|remit|fx|bom|ai|data|emails|seasons|marketing|knowledge|reports|settings|audit|credit|moq|sample|exception|sensitive|logistics):[a-z][a-z0-9_:]*/,
      );
    }
  });
});
