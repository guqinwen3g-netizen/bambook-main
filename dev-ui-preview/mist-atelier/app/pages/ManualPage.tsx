/** 内置使用手册阅读器：左栏按岗位分组展示章节目录与搜索，右栏原地阅读完整教程正文，仅在文末提供显式「前往实操」次级入口。 */
import React from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ExternalLink,
  SearchX,
  Sparkles,
} from 'lucide-react';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  MistPage,
  PageHeader,
  Pill,
  SearchField,
} from '../../../../components/mist';
import { View } from '../../../../types';
import { ui, uiText, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { getAuthApiBase } from '../../../../services/authService';
import { useNav, type RouteTarget } from '../nav';
import { useMistSession } from '../runtime/auth';
import { canOpenCompanyAdmin } from '../routeAccess';
import { manualUrl } from '../runtime/manual';

export type ManualRoleKey = 'sales' | 'manager' | 'qc' | 'logistics' | 'finance' | 'admin';

export type ManualStepDetail = {
  heading: string;
  detail: string;
  outcome: string;
};

export type ManualChapterCopy = {
  title: string;
  stageLabel: string;
  moduleName: string;
  audience: string;
  prerequisites: string[];
  steps: ManualStepDetail[];
  handoverAndGates: string[];
  troubleshooting: string[];
  aiPrompt: string;
};

export type ManualChapter = {
  id: string;
  role: ManualRoleKey;
  target: { view: string; id?: string; params?: RouteTarget };
  requiredView: View | 'approvals' | 'company-admin';
  requiredAnyPermissions?: string[];
  requireApproverRole?: boolean;
  keywords: string;
  zh: ManualChapterCopy;
  en: ManualChapterCopy;
};

const ROLE_GROUPS: Array<{ value: ManualRoleKey; label: string }> = [
  { value: 'sales', label: '业务跟单' },
  { value: 'manager', label: '主管审批' },
  { value: 'qc', label: 'QC 质检' },
  { value: 'logistics', label: '后勤单证' },
  { value: 'finance', label: '财务会计' },
  { value: 'admin', label: '公司管理' },
];

const MANUAL_CHAPTERS: ManualChapter[] = [
  {
    id: 'sales-order-entry',
    role: 'sales',
    target: { view: View.Orders },
    requiredView: View.Orders,
    requiredAnyPermissions: ['orders:write'],
    keywords: '建单 新建订单 批量导入 excel csv po 外贸 内销 审批 客户 order import approval',
    zh: {
      title: '外贸 / 内销建单与批量导入',
      stageLabel: '订单管理',
      moduleName: '订单管理',
      audience: '业务跟单员、业务主管',
      prerequisites: [
        '客户档案已建档，且已明确贸易类型（外贸出口或国内含税内销）。',
        '已确认客户 PO、交付条款、币种、交期及各条目单价与数量。',
      ],
      steps: [
        {
          heading: '进入订单列表并选择建单方式',
          detail: '在「订单管理」点击「新建订单」录入单票订单，或点击「Excel 批量导入」下载标准模板并上传整理好的订单表。',
          outcome: '手工建单会立即创建草稿订单；批量导入会先在预览窗口逐行校验客户、季节、交期与数值合法性。',
        },
        {
          heading: '补全合同条款与明细条目',
          detail: '在订单详情页核对客户 PO、付款方式、定金比例、交付方式与溢短装，并补充各款号/面料的尺码或数量明细，按需上传客户 PO 附件或关联确认邮件。',
          outcome: '系统会自动汇总订单总金额与应收基准，并标识缺失的必填合同项。',
        },
        {
          heading: '提交主单审批',
          detail: '核对无误后点击「提交主单审批」，在弹窗确认审批摘要并提交。',
          outcome: '订单进入「待审批」状态并推送到对应审批人的审批中心；审批通过前不可推进正式采购或出运。',
        },
      ],
      handoverAndGates: [
        '交接对象：业务主管或指定审批负责人（审批主单），批准后转采购、生产或财务跟进。',
        '关键门禁：必填合同条款未补齐或客户处于往来冻结状态时，系统会阻止提交并提示具体缺项。',
      ],
      troubleshooting: [
        '批量导入提示「未找到客户」：先前往「客户管理」完成客户建档，再重新上传文件。',
        '主单被退回：在订单详情页查看审批退回意见，修改合同条款或条目后可重新发起新一轮审批。',
      ],
      aiPrompt: '请简述新建外贸/内销订单、Excel 批量导入及提交主单审批的关键步骤。',
    },
    en: {
      title: 'Export & Domestic Order Entry and Batch Import',
      stageLabel: 'Orders',
      moduleName: 'Orders',
      audience: 'Sales merchandisers and sales managers',
      prerequisites: [
        'The customer profile exists and the trade type (export or domestic VAT) is confirmed.',
        'Customer PO, delivery terms, currency, due dates, unit prices, and quantities are ready.',
      ],
      steps: [
        {
          heading: 'Start a single order or batch Excel import',
          detail: 'Open Orders and click New Order for a single contract, or click Batch Import Orders to download the standard Excel template and upload your prepared sheet.',
          outcome: 'Single entry creates an order draft immediately; batch import previews every row and validates customers, seasons, due dates, and amounts before creation.',
        },
        {
          heading: 'Complete contract terms and line items',
          detail: 'In Order Detail, fill in customer PO, payment method, deposit ratio, delivery terms, and quantity tolerance, add color/size or fabric lines, and attach the PO or linked confirmation email.',
          outcome: 'The system totals the contract value, establishes the receivable baseline, and flags any missing mandatory fields.',
        },
        {
          heading: 'Submit for master order approval',
          detail: 'Review all contract terms and click Submit for Approval to route the order to the designated approver.',
          outcome: 'The order enters Pending Approval and appears in the approver’s Approvals queue. Formal procurement and shipment stay gated until approved.',
        },
      ],
      handoverAndGates: [
        'Handoff: Routed to your department head or designated order approver; once approved, downstream procurement, production, and finance can proceed.',
        'Key gate: Incomplete contract terms or a credit-frozen customer blocks submission with explicit reasons.',
      ],
      troubleshooting: [
        'Customer not found during batch import: Create the customer profile in Customers first, then re-upload.',
        'Order returned by approver: Check the review note in Order Detail, adjust the terms or lines, and submit a new approval round.',
      ],
      aiPrompt: 'Summarize the steps to create export or domestic orders, batch import via Excel, and submit for master order approval.',
    },
  },
  {
    id: 'sales-fabric-costing',
    role: 'sales',
    target: { view: View.Pricing },
    requiredView: View.Pricing,
    requiredAnyPermissions: ['pricing:write', 'pricing:admin', 'quotations:write'],
    keywords: '面料核价 工艺算价 原料单价 报价 利润 定价 fabric costing quotation pricing',
    zh: {
      title: '面料工艺核价与报价转单',
      stageLabel: '定价与报价',
      moduleName: '定价与利润',
      audience: '业务跟单员、核价负责人',
      prerequisites: [
        '已有面料规格参数（纱支、密度、幅宽、克重、织造与染整工艺要求）。',
        '原料参考价与供应商核价标准已由管理岗维护完毕。',
      ],
      steps: [
        {
          heading: '选择面料工艺核价并填写基础参数',
          detail: '进入「定价与利润」切换至面料工艺核价，填写经纬纱支、密度、幅宽、损耗及工艺路线。',
          outcome: '系统按当前原料参考价与工艺费标准自动测算坯布成本、染整成本与含税/不含税底价。',
        },
        {
          heading: '试算利润率并生成客户报价单',
          detail: '输入目标报价、币种、汇率与预计退税率，确认毛利率满足公司底线后保存并生成正式报价单。',
          outcome: '系统保留本次核价快照并生成可发送给客户的报价记录。',
        },
        {
          heading: '客户确认后一键转正式订单',
          detail: '在已确认的报价单中点击「转为订单」，核对客户与交期后提交。',
          outcome: '自动带入规格、单价与币种生成订单草稿，避免手工二次录入偏差。',
        },
      ],
      handoverAndGates: [
        '交接对象：若报价低于公司利润底线，需交由业务主管或管理层复核放行。',
        '关键门禁：非核价管理员仅可引用已发布的原料参考价和工艺标准，不可直接修改全公司基准表。',
      ],
      troubleshooting: [
        '核价标准页显示「只读」：表示当前账号仅用于算价参考，如需更新原料参考价或工艺标准，请联系核价管理员维护。',
        '找不到目标原料价格：核对原料名称与规格口径，或请管理员通过原料参考价 Excel 模板批量补录。',
      ],
      aiPrompt: '请简述面料工艺核价、维护原料参考价及生成报价的操作路径。',
    },
    en: {
      title: 'Fabric Process Costing & Quote-to-Order',
      stageLabel: 'Pricing & Quotes',
      moduleName: 'Pricing & Profit',
      audience: 'Sales merchandisers and costing specialists',
      prerequisites: [
        'Fabric specs (yarn count, density, width, GSM, weaving, and dyeing/finishing route) are available.',
        'Reference material prices and supplier costing standards have been maintained.',
      ],
      steps: [
        {
          heading: 'Enter fabric construction and process specs',
          detail: 'Open Pricing & Profit, enter yarn counts, warp/weft density, width, shrinkage/loss, and finishing route.',
          outcome: 'The calculator computes greige cost, dyeing/finishing cost, and tax-inclusive/exclusive floor prices automatically.',
        },
        {
          heading: 'Check margin floor and create quotation',
          detail: 'Enter target selling price, currency, exchange rate, and rebate rate, verify the margin against company floors, and save the quotation.',
          outcome: 'A costing snapshot is preserved and linked to the customer quotation.',
        },
        {
          heading: 'Convert confirmed quotation to an order',
          detail: 'Open the confirmed quotation and click Convert to Order to verify customer and delivery dates.',
          outcome: 'Specs, prices, and currency carry straight into a new order draft without re-keying.',
        },
      ],
      handoverAndGates: [
        'Handoff: Quotes below the margin floor require manager review before customer commitment.',
        'Key gate: Company-wide costing standards and reference prices are read-only for non-admin users.',
      ],
      troubleshooting: [
        'Standard tables appear read-only: Contact your pricing administrator to update benchmark material prices or supplier rates.',
        'Missing material price: Verify the material specification or ask an admin to import the latest material price sheet.',
      ],
      aiPrompt: 'Explain how to run fabric process costing, maintain reference material prices, and convert a quotation to an order.',
    },
  },
  {
    id: 'sales-procurement',
    role: 'sales',
    target: { view: View.Procurement },
    requiredView: View.Procurement,
    requiredAnyPermissions: ['procurement:write'],
    keywords: '采购 委外 加工单 坯布 染厂 损耗 码单 收货 供应商 procurement purchase subcontract',
    zh: {
      title: '采购合同与委外加工下单',
      stageLabel: '采购管理',
      moduleName: '采购管理',
      audience: '业务跟单员、采购专员',
      prerequisites: [
        '来源客户订单已通过主单审批，且供应商档案已启用。',
        '已明确采购模式：成品直采（面料/成衣）或面料分段委外加工（织造/染整）。',
      ],
      steps: [
        {
          heading: '从订单条目发起采购或合单采购',
          detail: '在「采购管理」点击「新建采购单」或从订单详情页条目直接发起，勾选供应商、采购明细、单价、交期与付款节点。',
          outcome: '系统建立采购单草稿并与来源订单条目绑定，防止超量下单。',
        },
        {
          heading: '审批通过后登记发出与供应商确认',
          detail: '提交采购审批；审批通过后点击「标记已发出」并登记供应商回签/确认依据。',
          outcome: '采购单进入履约状态，同时向仓库、QC 与财务敞开后续收货、来料检验与结算入口。',
        },
        {
          heading: '登记收货回交并提交结算',
          detail: '货物到厂或到仓后录入实收数量/码单，核对损耗与品质结论后发起供应商结算单。',
          outcome: '实收数量同步回写到订单履约进度，结算单自动推送财务跨人复核。',
        },
      ],
      handoverAndGates: [
        '交接对象：采购审批人（放行下单）、QC（来料检验）、财务（结算复核与付款）。',
        '关键门禁：采购单未审批或供应商未确认前不可登记正式收货；供应商结算必须由财务跨人复核。',
      ],
      troubleshooting: [
        '成品面料直采未走生产模块：直接在本采购单完成收货与检验后，可直接从订单或采购页安排发货/排入出运计划。',
        '采购数量或单价需调整：在审批前可直接编辑；已批准采购单需按变更或退回流程留痕处理。',
      ],
      aiPrompt: '请简述成品直采与面料分段委外加工单的操作区别与关键节点。',
    },
    en: {
      title: 'Purchase Contracts & Subcontract Processing',
      stageLabel: 'Procurement',
      moduleName: 'Procurement',
      audience: 'Sales merchandisers and procurement specialists',
      prerequisites: [
        'The source sales order has passed master order approval and the supplier is active.',
        'You know whether the line uses direct finished-goods purchase or multi-stage fabric subcontracting.',
      ],
      steps: [
        {
          heading: 'Create a purchase order from approved order lines',
          detail: 'Open Procurement and click New Purchase Order (or initiate directly from Order Detail), selecting supplier, lines, unit price, delivery date, and payment milestones.',
          outcome: 'A draft PO is linked to the source order lines to prevent over-ordering.',
        },
        {
          heading: 'Approve, issue, and record supplier confirmation',
          detail: 'Submit the PO for approval. Once approved, mark it Issued and record the supplier’s signed confirmation.',
          outcome: 'The PO enters active fulfillment and unlocks receiving, incoming QC, and supplier settlement.',
        },
        {
          heading: 'Record receipts and submit supplier settlement',
          detail: 'Log actual received quantities or roll packing lists, confirm quality results, and submit the settlement statement.',
          outcome: 'Received quantities sync back to order fulfillment progress, and the settlement enters Finance review.',
        },
      ],
      handoverAndGates: [
        'Handoff: Approver (PO release), QC (incoming inspection), and Finance (independent settlement review & payment).',
        'Key gate: Receiving requires an approved and supplier-confirmed PO; settlements enforce separation of duties.',
      ],
      troubleshooting: [
        'Direct-purchased finished fabric without a production branch: Once received and inspected on the PO, arrange shipping directly from the PO or Order.',
        'Price or quantity changes after approval: Follow the controlled revision/return workflow to keep an audit trail.',
      ],
      aiPrompt: 'Explain the workflow differences and key gates between direct finished-goods purchasing and staged fabric subcontracting.',
    },
  },
  {
    id: 'sales-shipping-plan',
    role: 'sales',
    target: { view: View.Shipments, params: { section: 'plans' } },
    requiredView: View.Shipments,
    requiredAnyPermissions: ['orders:write', 'shipments:write'],
    keywords: '出运计划 分批出运 船期 目的港 核对合同收货条款 发货 shipping plan dispatch',
    zh: {
      title: '出运计划排船与分批出运',
      stageLabel: '货运管理',
      moduleName: '出运计划',
      audience: '业务跟单员、后勤单证专员',
      prerequisites: [
        '客户订单已审批生效，且对应订单条目仍有待发余量。',
        '同一出运计划内只能合并同一客户且同一贸易类型（纯外贸或纯内销）的条目。',
      ],
      steps: [
        {
          heading: '在待发余量池筛选并勾选条目',
          detail: '打开「货运管理 → 出运计划」，按客户或工厂筛选待发余量池，勾选本批次计划出运的订单条目并点击「编入出运计划」。',
          outcome: '系统自动校验同客户与同贸易口径，预填剩余可排数量。',
        },
        {
          heading: '填写船期/发货日与收货信息',
          detail: '在计划表单中核对各条目本次计划数量，填写目标船期（内销为目标发货日）、拟发收货方与目的港/目的地后保存。',
          outcome: '生成计划中状态的出运计划，并在列表中实时显示成品/QC 就绪度与余量扣减。',
        },
        {
          heading: '一键转正式出运并交接后勤',
          detail: '确认该批次具备发运条件后，点击计划行上的「转正式出运」，补充发运方式与单号后确认。',
          outcome: '计划自动转为「已转出运」并生成正式发运单（外贸交接后勤装箱制单，内销直接推进装车发货）。',
        },
      ],
      handoverAndGates: [
        '交接对象：外贸出运单创建后移交后勤接手装箱与单证；内销发运单按国内物流方式直接发货与签收。',
        '关键门禁：禁止跨客户或混排外贸与内销订单；单据取消后余量会自动释放回待发池。',
      ],
      troubleshooting: [
        '勾选多个条目提示无法合并：检查是否混选了不同客户，或同时勾选了外贸与内销订单。',
        '切到「全部」状态看不到待转数字：顶部标签角标仅统计仍处于「计划中」待转出运的数量，已转记录可切换筛选查看。',
      ],
      aiPrompt: '请简述如何从待发余量池编排出运计划并转正式出运。',
    },
    en: {
      title: 'Shipping Plans & Split Shipments',
      stageLabel: 'Shipments',
      moduleName: 'Shipping Plans',
      audience: 'Sales merchandisers and logistics coordinators',
      prerequisites: [
        'The sales order is approved and order lines still have unshipped remaining quantities.',
        'All lines combined into one plan must belong to the same customer and same trade type (export or domestic).',
      ],
      steps: [
        {
          heading: 'Select lines from the remaining shipment pool',
          detail: 'Open Shipments → Shipping Plans, filter the pending pool by customer or factory, select lines for this batch, and click Plan Shipment.',
          outcome: 'The system validates customer/trade consistency and pre-fills remaining shippable quantities.',
        },
        {
          heading: 'Set target schedule and consignee details',
          detail: 'Confirm batch quantities, enter target sailing/dispatch date, consignee, and destination port/address, then save.',
          outcome: 'A planned batch is created with live readiness indicators and updated remaining quantities.',
        },
        {
          heading: 'Convert to a formal shipment',
          detail: 'When ready to execute, click Convert to Shipment on the plan row and confirm transport details.',
          outcome: 'The plan switches to Converted and generates a formal shipment record handed off to Logistics (export) or domestic dispatch.',
        },
      ],
      handoverAndGates: [
        'Handoff: Export shipments move to Logistics for packing and CI/PL documentation; domestic dispatches proceed directly to carrier delivery and POD.',
        'Key gate: Mixing customers or combining export and domestic orders in one plan is blocked.',
      ],
      troubleshooting: [
        'Cannot merge selected lines: Make sure every checked line shares the same customer and trade type.',
        'Tab count shows 0 while viewing All: The badge counts active pending plans awaiting conversion; converted plans remain visible under the All or Converted filter.',
      ],
      aiPrompt: 'Explain how to schedule a shipping plan from the remaining pool and convert it into a formal shipment.',
    },
  },
  {
    id: 'sales-production-samples',
    role: 'sales',
    target: { view: View.ProductionBoard },
    requiredView: View.ProductionBoard,
    requiredAnyPermissions: ['production:write', 'products:write'],
    keywords: '生产 产前样 pp样 先锋样 匹头样 船样 放行开产 尺码 完工 production sample pp release',
    zh: {
      title: '产前样 / 先锋样与开产放行',
      stageLabel: '生产进度',
      moduleName: '生产进度',
      audience: '业务跟单员、生产主管',
      prerequisites: [
        '订单条目已安排生产工厂并生成生产分支。',
        '若为成衣按尺码订单，需先登记各尺码投产数量口径。',
      ],
      steps: [
        {
          heading: '核对分支尺码并快捷登记产前样 / 先锋样',
          detail: '进入「生产进度」打开对应生产分支，补全尺码明细后点击「快捷登记样品」，选择产前样（PP 样）或面料先锋样并录入送样信息。',
          outcome: '样品单自动关联当前生产分支，同步出现在样品仓库与 QC 待检队列。',
        },
        {
          heading: '跟进样品 QC 与客户确认',
          detail: '待 QC 录入样品检验结论且客户确认批复后，在分支页面核对放行前提项是否全部达标。',
          outcome: '放行面板会逐项亮绿灯提示具备开产放行条件。',
        },
        {
          heading: '完成放行开产与最终完工登记',
          detail: '由有权限的负责人点击「放行开产」签字确认；大货完成后登记完工数量，再一键发起尾期 QC 或安排发货。',
          outcome: '分支状态依次推进至生产中、已完工，并直接衔接尾期 QC 与出运计划。',
        },
      ],
      handoverAndGates: [
        '交接对象：QC（样品评审与尾期检验）、业务主管/领导（产前样放行签字）、后勤（完工出运）。',
        '关键门禁：未通过产前样放行签字前，系统禁止跳过开产门禁直接标记大货完工。',
      ],
      troubleshooting: [
        '无法点击放行开产：检查样品是否已有 QC 通过结论及客户确认记录，以及当前账号是否具备放行审批资格。',
        '成衣分支缺少尺码：先在分支内补齐尺码数量后再登记产前样或发起尾期检验。',
      ],
      aiPrompt: '请简述生产分支从登记尺码、样品确认到放行开产和登记完工的流程。',
    },
    en: {
      title: 'PP / Pilot Samples & Production Release',
      stageLabel: 'Production',
      moduleName: 'Production Board',
      audience: 'Sales merchandisers and production supervisors',
      prerequisites: [
        'The order line has an active production branch assigned to a factory.',
        'For size-based garment orders, size quantities are entered on the branch.',
      ],
      steps: [
        {
          heading: 'Confirm size breakdown and log PP / pilot samples',
          detail: 'Open Production Board, select the production branch, complete the size breakdown, and register a PP sample (garment) or pilot/head-end sample (fabric).',
          outcome: 'The sample record links to the branch and enters the QC inspection queue automatically.',
        },
        {
          heading: 'Track QC review and customer approval',
          detail: 'Follow QC sample evaluation and log customer approval once confirmed.',
          outcome: 'The release checklist updates every prerequisite to green when ready.',
        },
        {
          heading: 'Sign off production release and record completion',
          detail: 'The authorized leader signs off production release. When bulk production finishes, record completed quantities and trigger final QC or shipping.',
          outcome: 'The branch transitions cleanly to In Production and Completed, handing off directly to Final QC and Shipments.',
        },
      ],
      handoverAndGates: [
        'Handoff: QC (sample & final inspection), manager/leader (PP release sign-off), and Logistics (shipping).',
        'Key gate: Bulk completion is gated behind PP/pilot release approval.',
      ],
      troubleshooting: [
        'Release button unavailable: Verify sample QC pass result, customer confirmation, and leader release authority.',
        'Missing size breakdown: Complete size quantities on the branch before requesting final QC.',
      ],
      aiPrompt: 'Walk through the production branch workflow from size breakdown and sample approval to production release and completion.',
    },
  },
  {
    id: 'sales-crm-dev',
    role: 'sales',
    target: { view: View.CRM },
    requiredView: View.CRM,
    requiredAnyPermissions: ['crm:write', 'products:write'],
    keywords: '客户 crm 联系人 开发案 寻样 打样 customer contact development sourcing',
    zh: {
      title: '客户建档与开发寻样跟进',
      stageLabel: '客户与开发',
      moduleName: '客户管理',
      audience: '业务跟单员',
      prerequisites: [
        '已收集客户公司名称、国家/地区、常用币种、默认结算方式与主联系人信息。',
      ],
      steps: [
        {
          heading: '新建客户档案与联系人',
          detail: '进入「客户管理」点击「新建客户」，填写客户基础资料、默认币种与贸易类型，并在详情中补充联系人及跟进记录。',
          outcome: '客户立即生效，可在新建订单、批量导入、报价与开发案中被选用。',
        },
        {
          heading: '发起开发案或寻样任务',
          detail: '在首页或开发模块点击「新建开发案」，关联该客户、目标季节与款式/面料需求，上传参考图片或规格单。',
          outcome: '开发案进入在途看板并按轮次跟踪打样版本与工厂进度。',
        },
        {
          heading: '跟进打样确认并转报价/订单',
          detail: '登记每一轮回样与 QC 评审意见，客户最终确认后直接衔接报价核价与正式建单。',
          outcome: '开发历史与工艺规格完整沉淀，便于后续翻单复用。',
        },
      ],
      handoverAndGates: [
        '交接对象：QC（回样评审）、供应商/打样厂（发版打样）、财务（客户信用与账期管理）。',
        '关键门禁：客户被标记往来冻结后，仍可查阅历史档案，但新建出运或赊销单据会触发风控拦截。',
      ],
      troubleshooting: [
        '找不到某客户：客户数据按所在部门/业务分组隔离，如为跨组客户请联系主管确认归属。',
      ],
      aiPrompt: '请简述新增客户档案及发起开发寻样的标准步骤。',
    },
    en: {
      title: 'Customer Onboarding & Development Sourcing',
      stageLabel: 'CRM & Dev',
      moduleName: 'Customers',
      audience: 'Sales merchandisers',
      prerequisites: [
        'Customer company name, region, default currency, trade type, and primary contact details are ready.',
      ],
      steps: [
        {
          heading: 'Create customer profile and contacts',
          detail: 'Open Customers, click New Customer, enter company basics, currency, and trade type, then add contacts and follow-up notes.',
          outcome: 'The customer becomes immediately available in order entry, Excel batch import, quotations, and development.',
        },
        {
          heading: 'Launch a development case or sourcing request',
          detail: 'Click New Development Case from Home or Development, link the customer and season, and attach reference images or spec sheets.',
          outcome: 'The project enters the active development pipeline with round-by-round sample tracking.',
        },
        {
          heading: 'Track sample rounds through to quotation and order',
          detail: 'Log factory sample returns and QC comments until customer approval, then hand off to costing and formal order creation.',
          outcome: 'All spec revisions and sample history stay archived for repeat orders.',
        },
      ],
      handoverAndGates: [
        'Handoff: QC (sample review) and Finance (credit terms & receivable tracking).',
        'Key gate: Credit-frozen customers remain readable but trigger risk blocks on new shipments.',
      ],
      troubleshooting: [
        'Customer missing from list: Customer visibility follows department/team scoping; check ownership with your manager.',
      ],
      aiPrompt: 'Describe the standard steps to create a customer profile and launch a development sourcing project.',
    },
  },
  {
    id: 'manager-approvals',
    role: 'manager',
    target: { view: 'approvals' },
    requiredView: 'approvals',
    requireApproverRole: true,
    keywords: '审批 放行 手写签字 主单审批 采购审批 付款审批 退回 approval signoff signature',
    zh: {
      title: '待我审批与手写签字放行',
      stageLabel: '审批与放行',
      moduleName: '审批中心',
      audience: '业务主管、部门负责人、总经理 / 审批授权人',
      prerequisites: [
        '已在公司设置中配置本人的审批资格与对应业务线审批权限。',
      ],
      steps: [
        {
          heading: '进入审批中心查看待处理单据',
          detail: '从左侧「审批与放行」或首页待办进入，按类型筛选待审批主单、合同变更、采购单、大额付款或受控放行申请。',
          outcome: '列表集中展示待本人决断的单据及核心摘要（客户、金额、提交人与提交时间）。',
        },
        {
          heading: '核对原始合同、变更差异与凭证依据',
          detail: '点击单据展开完整详情，核对附件 PO、变更前后对比表、毛利或供应商专票/结算依据。',
          outcome: '可准确判断条款合规性与金额一致性，避免盲批。',
        },
        {
          heading: '原地手写签字批准或填写意见退回',
          detail: '确认无误后在签字板手写签字并点击「批准」；如有缺项点击「退回」并写明修改要求。',
          outcome: '批准后立即解锁下游业务并留存不可篡改的签字快照；大额或超权限单据会自动流转下一级审批。',
        },
      ],
      handoverAndGates: [
        '交接对象：提交人（接收批准或退回通知）、下一级领导（大额双签场景）。',
        '关键门禁：申请人本人不可审批自己提交的同笔单据；超过额度的付款严格执行两级双签隔离。',
      ],
      troubleshooting: [
        '提示无权审批某档金额：超额单据需由更高级别领导完成第二签，请确认审批资格与授权档位。',
      ],
      aiPrompt: '请简述各类合同与资金审批的核对要点和手写签字规则。',
    },
    en: {
      title: 'Approvals Queue & Handwritten Sign-off',
      stageLabel: 'Approvals',
      moduleName: 'Approvals',
      audience: 'Sales managers, department heads, and executive approvers',
      prerequisites: [
        'Your approval eligibility and business-line approval scope are configured in Company Settings.',
      ],
      steps: [
        {
          heading: 'Review items awaiting your decision',
          detail: 'Open Approvals from the sidebar or Home focus to filter pending master orders, contract changes, POs, payment requests, and risk releases.',
          outcome: 'All items requiring your sign-off appear with customer, amount, requester, and timestamp summaries.',
        },
        {
          heading: 'Inspect contract terms, diffs, and supporting files',
          detail: 'Open the detail drawer to check attached POs, before/after change tables, margin impact, or supplier invoices.',
          outcome: 'You can verify accuracy and compliance before approving.',
        },
        {
          heading: 'Sign to approve or return with remarks',
          detail: 'Complete the handwritten signature pad and click Approve, or click Return with specific revision guidance.',
          outcome: 'Approval unlocks downstream workflows with an immutable signature snapshot; high-value payments automatically route to the second approver.',
        },
      ],
      handoverAndGates: [
        'Handoff: Requester receives instant notification; multi-tier payments advance automatically to the next approver.',
        'Key gate: Requesters cannot self-approve; large payments enforce strict two-person sign-off.',
      ],
      troubleshooting: [
        'Threshold exceeded warning: Payments above your tier require executive co-signature.',
      ],
      aiPrompt: 'Explain the key verification checks and handwritten sign-off rules for contract and payment approvals.',
    },
  },
  {
    id: 'manager-reports',
    role: 'manager',
    target: { view: View.Reports },
    requiredView: View.Reports,
    requiredAnyPermissions: ['reports:admin', 'sensitive:profit'],
    keywords: '报表 毛利 订单核算 汇率 资金月报 利润 退税 report profit margin fx',
    zh: {
      title: '订单毛利核算与资金月报',
      stageLabel: '报表中心',
      moduleName: '报表中心',
      audience: '业务主管、财务、管理层',
      prerequisites: [
        '相关订单已完成收款/结算或已维护当月月末基准汇率。',
      ],
      steps: [
        {
          heading: '选择核算口径与统计周期',
          detail: '进入「报表中心」，在订单毛利核算中切换实际结汇、月末暂估或预算口径，并设定月份/业务线筛选条件。',
          outcome: '系统按统一汇率口径汇总收入、采购/加工成本、退税贡献与净毛利率。',
        },
        {
          heading: '排查缺汇率订单并补登汇率',
          detail: '留意标示缺少汇率的提示行，点击跳转链接前往财务汇率表补登对应币种与月份的汇率。',
          outcome: '补登完成后刷新报表即可恢复完整本位币折算结果。',
        },
        {
          heading: '审阅客户回款与资金月报',
          detail: '切换至资金与回款月报，核对各客户账龄、未结应收与大额应付计划，必要时导出汇报。',
          outcome: '为经营复盘和资金调度提供一致的账务口径。',
        },
      ],
      handoverAndGates: [
        '交接对象：如发现异常成本或未核销差异，可通知财务或跟单业务员核查原始单据。',
        '关键门禁：利润、成本与税基等敏感列仅对具备经营查看资格的岗位展示。',
      ],
      troubleshooting: [
        '部分外币订单毛利显示待核对：请确认该币种月末汇率或实际结汇汇率已录入。',
      ],
      aiPrompt: '请简述订单核算的三种汇率口径以及缺汇率时的处理办法。',
    },
    en: {
      title: 'Order Profit Accounting & Monthly Cash Reports',
      stageLabel: 'Reports',
      moduleName: 'Reports',
      audience: 'Managers, finance specialists, and executives',
      prerequisites: [
        'Relevant orders have receipts/settlements or month-end benchmark FX rates recorded.',
      ],
      steps: [
        {
          heading: 'Select exchange-rate basis and reporting period',
          detail: 'Open Reports and choose actual settlement, month-end estimate, or budget basis for order profitability, then filter by period and business line.',
          outcome: 'Revenue, procurement/processing costs, export rebate contribution, and net margins are consolidated consistently.',
        },
        {
          heading: 'Resolve missing FX rate warnings',
          detail: 'Follow flagged orders missing an exchange rate directly to the FX rates table to record the monthly rate.',
          outcome: 'Refreshing the report immediately restores complete home-currency totals.',
        },
        {
          heading: 'Review receivables aging and cash monthly report',
          detail: 'Switch to the cash and collection report to inspect aging receivables and upcoming supplier payables.',
          outcome: 'Provides an audited baseline for management reviews and treasury planning.',
        },
      ],
      handoverAndGates: [
        'Handoff: Coordinate with Finance or Sales if unusual margin variances or unreconciled receipts appear.',
        'Key gate: Sensitive cost, profit, and tax-base columns remain masked for unauthorized roles.',
      ],
      troubleshooting: [
        'Foreign-currency order shows pending margin: Ensure the month-end FX rate or bank FX settlement rate is recorded.',
      ],
      aiPrompt: 'Explain the three exchange-rate bases in order profit reports and how to resolve missing FX rates.',
    },
  },
  {
    id: 'manager-risks',
    role: 'manager',
    target: { view: View.Risks },
    requiredView: View.Risks,
    requiredAnyPermissions: ['risk:write', 'risk:admin'],
    keywords: '风险 预警 冻结 受控放行 逾期 risk alert freeze controlled release',
    zh: {
      title: '风险预警与受控放行',
      stageLabel: '风险管理',
      moduleName: '风险管理',
      audience: '业务主管、财务、管理层',
      prerequisites: [
        '系统中存在逾期应收、客户往来冻结、出运欠款或异常超额预警。',
      ],
      steps: [
        {
          heading: '巡检风险看板并按严重级别筛查',
          detail: '进入「风险管理」，按逾期账款、往来冻结与合同异常分类查看当前活跃预警。',
          outcome: '快速定位阻塞出运或存在坏账隐患的客户与订单。',
        },
        {
          heading: '核验业务说明与风控佐证',
          detail: '点开单条风险记录，核对客户历史回款、在途货值及业务员提交的放行理由。',
          outcome: '确保每次例外放行都有充分商业依据。',
        },
        {
          heading: '登记受控放行或维持冻结拦截',
          detail: '在权限范围内填写放行意见并确认受控放行，或退回要求先补齐回款。',
          outcome: '受控放行后会即时解除对应出运单门禁，并完整记入审计留痕。',
        },
      ],
      handoverAndGates: [
        '交接对象：业务跟单与后勤（放行后继续推进出运）、财务（持续跟踪回款承诺）。',
        '关键门禁：受控放行仅对当次指定单据生效，不会自动解冻客户全局状态。',
      ],
      troubleshooting: [
        '放行后出运仍被拦截：检查是否还存在其他阻塞项（例如未签发单证、未完成尾期 QC 或未报关放行）。',
      ],
      aiPrompt: '请简述客户往来冻结和带风险放行的审批处理流程。',
    },
    en: {
      title: 'Risk Alerts & Controlled Release',
      stageLabel: 'Risks',
      moduleName: 'Risk Management',
      audience: 'Managers, finance specialists, and executives',
      prerequisites: [
        'Active overdue receivables, frozen customer accounts, or shipment credit blocks exist.',
      ],
      steps: [
        {
          heading: 'Review active risk alerts by severity',
          detail: 'Open Risk Management and filter alerts across overdue accounts, credit freezes, and contract exceptions.',
          outcome: 'Pinpoints customers and shipments currently blocked by risk controls.',
        },
        {
          heading: 'Verify payment history and business justification',
          detail: 'Inspect customer collection records, exposure in transit, and the merchandiser’s release rationale.',
          outcome: 'Ensures every exception is backed by clear commercial evidence.',
        },
        {
          heading: 'Record controlled release or maintain block',
          detail: 'Approve a controlled release with written remarks within your authority, or reject until payment arrives.',
          outcome: 'Lifts the gate for that specific shipment with a permanent audit record.',
        },
      ],
      handoverAndGates: [
        'Handoff: Sales and Logistics resume shipment execution; Finance monitors the payment commitment.',
        'Key gate: Controlled release applies only to the specific shipment and does not unfreeze the customer globally.',
      ],
      troubleshooting: [
        'Shipment still blocked after risk release: Check remaining gates such as final QC, signed CI/PL, or customs release.',
      ],
      aiPrompt: 'Explain how customer credit freezes and controlled risk-release approvals work.',
    },
  },
  {
    id: 'qc-workbench',
    role: 'qc',
    target: { view: View.QcWorkbench },
    requiredView: View.QcWorkbench,
    requiredAnyPermissions: ['qc:write', 'qc:garment_chain:write', 'qc:fabric_chain:write'],
    keywords: 'qc 质检 验货 aql 四分制 验布 样品评审 尾检 nok 复验 inspection quality',
    zh: {
      title: '样品评审、AQL 尾检与四分制验布',
      stageLabel: 'QC 工作台',
      moduleName: 'QC 工作台',
      audience: 'QC 质检专员',
      prerequisites: [
        '业务或采购已推送待检样品、来料或大货尾检任务到 QC 工作台。',
      ],
      steps: [
        {
          heading: '认领待检任务',
          detail: '打开「QC 工作台」，按样品评审、来料检验或大货尾检筛选任务，点击目标任务并确认开始检验。',
          outcome: '任务进入「检验中」状态，明确当前责任检验员。',
        },
        {
          heading: '录入 AQL 抽检或面料四分制疵点记录',
          detail: '按检验标准录入抽检数、主要/次要疵点数量或每卷四分制扣分，上传现场检验照片与测量数据。',
          outcome: '系统自动核算合格率与扣分等级，保留完整质检档案。',
        },
        {
          heading: '提交通过、有保留通过或 NOK 结论',
          detail: '填写检验总结并提交最终结论；若判定 NOK，写明返工要点以便后续复验。',
          outcome: '通过或有保留结论会同步回写到生产分支、采购单与订单进度；NOK 会保持出运门禁拦截直至复验通过。',
        },
      ],
      handoverAndGates: [
        '交接对象：业务跟单（跟进工厂返工或客户确认）、后勤（尾检通过后安排出运）。',
        '关键门禁：质检视图默认脱敏采购单价与金额，专注品质判定；尾检未通过不可放行大货离港。',
      ],
      troubleshooting: [
        '复验任务如何发起：原任务提交 NOK 后，在关联生产分支或来料单可发起新一轮复验，历史报告完整保留。',
      ],
      aiPrompt: '请简述在 QC 工作台认领任务、填写 AQL / 四分制报告并提交结论的步骤。',
    },
    en: {
      title: 'Sample Review, AQL Final Inspection & 4-Point Fabric QC',
      stageLabel: 'QC Workbench',
      moduleName: 'QC Workbench',
      audience: 'QC inspectors',
      prerequisites: [
        'Sample, incoming material, or final bulk inspection tasks have been queued by Sales or Procurement.',
      ],
      steps: [
        {
          heading: 'Claim a pending inspection task',
          detail: 'Open QC Workbench, filter by sample review, incoming inspection, or final bulk QC, and start the assigned task.',
          outcome: 'The task moves to In Progress with you recorded as the responsible inspector.',
        },
        {
          heading: 'Record AQL defects or 4-point fabric scores',
          detail: 'Enter sample sizes, major/minor defect counts or roll-by-roll 4-point penalties, and upload inspection photos.',
          outcome: 'Pass ratios and point grades are calculated automatically and archived.',
        },
        {
          heading: 'Submit Pass, Conditional Pass, or NOK result',
          detail: 'Add inspector remarks and submit the verdict. For NOK results, detail rework items for re-inspection.',
          outcome: 'Results sync straight to Production, Procurement, and Order progress; NOK keeps shipment gates locked until re-inspection passes.',
        },
      ],
      handoverAndGates: [
        'Handoff: Sales coordinates factory rework or customer sign-off; Logistics proceeds once final QC clears.',
        'Key gate: Commercial prices and amounts stay masked in QC views; failed final QC blocks departure.',
      ],
      troubleshooting: [
        'How to run a re-inspection: After NOK is logged, trigger a new inspection round from the linked production or PO record while keeping previous reports intact.',
      ],
      aiPrompt: 'Summarize how to claim QC tasks, complete AQL or 4-point fabric reports, and submit inspection results.',
    },
  },
  {
    id: 'qc-samples',
    role: 'qc',
    target: { view: View.Samples },
    requiredView: View.Samples,
    requiredAnyPermissions: ['qc:write', 'products:write'],
    keywords: '样品 船样 产前样 匹头样 数量口径 仓库 samples shipping sample',
    zh: {
      title: '样品出入库与船样台账核对',
      stageLabel: '样品仓库',
      moduleName: '样品仓库',
      audience: 'QC 质检专员、样衣间管理员',
      prerequisites: [
        '开发案或生产分支已登记样品流转记录。',
      ],
      steps: [
        {
          heading: '按来源筛选产前样、匹头样与船样',
          detail: '在「样品仓库」按样品类型、客户或来源单号筛选台账，查看当前实物状态与库位。',
          outcome: '快速核实每件样品处于在库、外借、送检还是已寄客状态。',
        },
        {
          heading: '登记入库、领用与归还',
          detail: '实物到仓后更新库位与数量；内部借调或寄出时登记领用人及预计归还时间。',
          outcome: '避免关键封样遗失，确保大货检验有据可对照。',
        },
        {
          heading: '核对出运前船样数量口径',
          detail: '大货出运前核对船样实收数量与客户要求口径，确认留样与寄样均已落账。',
          outcome: '满足出运船样门禁，避免临近离港因船样缺失受阻。',
        },
      ],
      handoverAndGates: [
        '交接对象：业务跟单（向客户寄送船样并确认回执）、后勤（核对出运前船样状态）。',
        '关键门禁：要求船样确认的订单在船样未登记前会提醒出运前置缺口。',
      ],
      troubleshooting: [
        '实物数量与台账不符：通过库存领用/归还记录追踪流向并补登核销说明。',
      ],
      aiPrompt: '请简述样品登记、送检及出运前船样数量口径核对的要求。',
    },
    en: {
      title: 'Sample Inventory & Shipping Sample Verification',
      stageLabel: 'Samples',
      moduleName: 'Samples Warehouse',
      audience: 'QC inspectors and sample room coordinators',
      prerequisites: [
        'Sample requests or returns have been registered from Development or Production.',
      ],
      steps: [
        {
          heading: 'Filter PP, head-end, and shipping samples by source',
          detail: 'Open Samples Warehouse and filter by sample type, customer, or source order to check physical location and status.',
          outcome: 'Confirms immediately whether each sample is in stock, checked out, under QC, or dispatched.',
        },
        {
          heading: 'Log check-in, loan, and return movements',
          detail: 'Record shelf location and quantities upon arrival, and log borrower details whenever a sealed sample is checked out.',
          outcome: 'Protects reference samples needed during bulk inspection.',
        },
        {
          heading: 'Verify shipping sample quantities before dispatch',
          detail: 'Confirm that required shipping samples match customer quantity specs for both archived and couriered pieces.',
          outcome: 'Clears the pre-shipment sample gate cleanly.',
        },
      ],
      handoverAndGates: [
        'Handoff: Sales sends shipping samples to the buyer; Logistics checks readiness before vessel departure.',
        'Key gate: Orders requiring shipping samples flag missing receipts ahead of departure.',
      ],
      troubleshooting: [
        'Ledger mismatch with shelf count: Audit checkout/return logs and record any approved adjustment.',
      ],
      aiPrompt: 'Explain sample check-in, inspection submission, and pre-shipment shipping sample verification requirements.',
    },
  },
  {
    id: 'logistics-shipments',
    role: 'logistics',
    target: { view: View.Shipments },
    requiredView: View.Shipments,
    requiredAnyPermissions: ['shipments:write'],
    keywords: '出运 装箱 按箱号段 码单 订舱 ci pl 盖章 离港 退回业务员 shipment packing ci pl departure',
    zh: {
      title: '接手出运、装箱、CI/PL 用印与离港',
      stageLabel: '货运管理',
      moduleName: '货运管理',
      audience: '后勤单证专员',
      prerequisites: [
        '业务员已由出运计划转为正式出运单，且对应批次已完成备货。',
      ],
      steps: [
        {
          heading: '接手出运单并补齐订舱与装箱明细',
          detail: '在「货运管理」打开待接手出运单，确认订舱号、起运港/目的港、贸易术语，并按箱号段或面料码单录入实际装箱数据。',
          outcome: '系统自动汇总总箱数、毛重、净重、体积与出运货值。',
        },
        {
          heading: '生成、预览并加盖电子印章签发 CI / PL',
          detail: '在单证区点击生成商业发票（CI）与装箱单（PL），预览核对抬头与数量后选择已授权电子印章签发，并交回业务对客发送。',
          outcome: '正式版 CI/PL 自动归档到单据中心，供报关与客户清关使用。',
        },
        {
          heading: '核验离港门禁并登记离港 / 到港 / 签收',
          detail: '待尾期 QC、报关放行与收款条件全部满足后登记实际离港日与提单号；后续依次更新到港与客户签收（POD）。',
          outcome: '离港后自动触发应收发票确认并衔接财务收汇核销。',
        },
      ],
      handoverAndGates: [
        '交接对象：业务员（对客发送 CI/PL 并确认客户反馈）、财务（离港应收与退税备档）。',
        '关键门禁：外贸出运须满足装箱完成、CI/PL 签发、报关放行及收款/风险门禁后才允许登记离港；纯内销单直接走国内物流与到达签收。',
      ],
      troubleshooting: [
        '离港按钮被阻塞：查看页面顶部阶段提示栏列出的具体未完成项（如缺装箱、未报关或欠定金），逐项处理后即可恢复。',
        '需要修改已签发 CI/PL：先在单据中心或本页作废原版本，修正装箱数据后再重新签发。',
      ],
      aiPrompt: '请简述后勤从接手出运、装箱、签发 CI/PL 到登记离港的完整门禁。',
    },
    en: {
      title: 'Shipment Takeover, Packing, Signed CI/PL & Departure',
      stageLabel: 'Shipments',
      moduleName: 'Shipments',
      audience: 'Logistics & documentation specialists',
      prerequisites: [
        'Sales has converted a shipping plan into a formal shipment and goods are ready.',
      ],
      steps: [
        {
          heading: 'Take over shipment and complete booking & packing',
          detail: 'Open Shipments, accept the shipment, fill in booking number, ports, and Incoterms, and record carton ranges or fabric roll packing lists.',
          outcome: 'Total cartons, gross/net weights, CBM, and shipment value calculate automatically.',
        },
        {
          heading: 'Generate, preview, and seal CI / PL documents',
          detail: 'Generate Commercial Invoice (CI) and Packing List (PL), verify header and line figures, apply an authorized electronic seal, and hand back to Sales for buyer delivery.',
          outcome: 'Signed documents archive into the Document Center for customs and buyer clearance.',
        },
        {
          heading: 'Clear departure gates and track arrival / POD',
          detail: 'Once final QC, customs release, and payment conditions are met, record actual departure and B/L details, then track arrival and customer POD.',
          outcome: 'Departure activates receivable recognition for Finance reconciliation.',
        },
      ],
      handoverAndGates: [
        'Handoff: Sales sends signed CI/PL to the buyer; Finance tracks receivables and export rebate files.',
        'Key gate: Export departure requires packing, signed CI/PL, customs clearance, and credit/payment checks; domestic orders use domestic logistics and destination POD.',
      ],
      troubleshooting: [
        'Departure blocked: Follow the exact checklist shown in the stage banner (packing, customs, or payment gate) to clear blockers.',
        'Revising a signed CI/PL: Void the issued document first, update packing quantities, and re-issue.',
      ],
      aiPrompt: 'Detail the complete logistics gates from shipment takeover, packing, and sealing CI/PL to departure.',
    },
  },
  {
    id: 'logistics-customs',
    role: 'logistics',
    target: { view: View.Customs },
    requiredView: View.Customs,
    requiredAnyPermissions: ['customs:write'],
    keywords: '报关 海关放行 hs 退税 退税率 信用证 lc customs declaration rebate',
    zh: {
      title: '出口报关、商品归类与退税准备',
      stageLabel: '外贸与报关',
      moduleName: '外贸与报关',
      audience: '后勤单证专员、关务专员',
      prerequisites: [
        '外贸出运单已完成装箱并签发商业发票与装箱单。',
      ],
      steps: [
        {
          heading: '从出运单创建报关草稿并维护 HS 编码',
          detail: '进入「外贸与报关」关联对应外贸出运单，核对各明细的 HS 编码、申报要素、法定数量及退税率。',
          outcome: '系统自动汇总报关金额与预计出口退税基数。',
        },
        {
          heading: '登记正式申报与海关放行',
          detail: '向海关申报后录入报关单号与申报日期；海关放行后上传放行回执并标记「海关已放行」。',
          outcome: '同步解除对应出运单的报关离港门禁。',
        },
        {
          heading: '配齐进项专票与收汇后衔接退税申报',
          detail: '待离港结关、财务核对供应商增值税专票并确认收汇后，交由财务发起出口退税申报。',
          outcome: '形成报关、专票与收汇三单一致的完整退税闭环。',
        },
      ],
      handoverAndGates: [
        '交接对象：财务（进项专票配单、收汇核销与出口退税申报）。',
        '关键门禁：外贸出运未完成海关放行前不可登记正式离港；退税申报须同时满足已结关、专票齐备与收汇核销。',
      ],
      troubleshooting: [
        '同一张进项专票涉及两票报关：在财务应付/退税配单时可按金额拆分关联多张报关单。',
      ],
      aiPrompt: '请简述报关申报放行及出口退税申报的 3 项前提条件。',
    },
    en: {
      title: 'Export Customs Declaration, HS Coding & Rebate Prep',
      stageLabel: 'Customs',
      moduleName: 'Export & Customs',
      audience: 'Logistics and customs specialists',
      prerequisites: [
        'The export shipment has completed packing and issued CI/PL documents.',
      ],
      steps: [
        {
          heading: 'Create customs draft and verify HS codes',
          detail: 'Open Export & Customs, link the export shipment, and verify HS codes, declaration specs, statutory quantities, and rebate rates.',
          outcome: 'Declared FOB value and estimated export tax rebate base calculate automatically.',
        },
        {
          heading: 'Record formal filing and customs release',
          detail: 'Enter the customs declaration number and filing date, then upload clearance proof and mark Customs Released.',
          outcome: 'Unlocks the customs gate on the linked export shipment.',
        },
        {
          heading: 'Hand off for export rebate with VAT invoices and FX receipts',
          detail: 'Once departed, Finance matches supplier VAT special invoices and foreign-exchange receipts to file the rebate claim.',
          outcome: 'Completes the three-way match across customs, VAT invoices, and FX collections.',
        },
      ],
      handoverAndGates: [
        'Handoff: Finance handles VAT invoice matching, FX reconciliation, and rebate filing.',
        'Key gate: Export departure requires customs release; rebate filing requires clearance, VAT invoices, and FX collection.',
      ],
      troubleshooting: [
        'One VAT invoice covering multiple customs filings: Split-allocate the invoice across multiple customs declarations during rebate matching.',
      ],
      aiPrompt: 'Summarize the customs release workflow and the three prerequisites for export tax rebate filing.',
    },
  },
  {
    id: 'logistics-docs-inv',
    role: 'logistics',
    target: { view: View.DocumentCenter },
    requiredView: View.DocumentCenter,
    requiredAnyPermissions: ['customs:write', 'inventory:write'],
    keywords: '单据中心 库存 仓储 出库 入库 作废 重签 document center inventory warehouse',
    zh: {
      title: '单据台账与成品库存出库',
      stageLabel: '单据与仓储',
      moduleName: '单据中心',
      audience: '后勤单证专员、仓储执行人',
      prerequisites: [
        '单据已由业务或后勤在订单/出运页签发，或成品已办理入库。',
      ],
      steps: [
        {
          heading: '在单据中心检索全量正式单据',
          detail: '打开「单据中心」按单据号、客户或类型查询全部历史合同、CI/PL 与用印记录，支持预览与下载 PDF。',
          outcome: '集中留存每一版正式文件与电子签章审计信息。',
        },
        {
          heading: '规范执行作废与重签',
          detail: '发现单据信息需变更时，先对旧版执行「作废」并填写原因，再回到对应业务单修改数据并重新签发。',
          outcome: '旧版本明确标示作废水印，杜绝新旧单据混发风险。',
        },
        {
          heading: '配合出运登记成品出库',
          detail: '在「库存管理」核对入库批次、库位与可用数，配合正式发运单登记本票出库数量。',
          outcome: '台账库存实时扣减，并与发运装箱数量保持一致。',
        },
      ],
      handoverAndGates: [
        '交接对象：业务员（获取最新版客户单证）、财务（归档正式用印件）。',
        '关键门禁：已签发单据不可直接覆盖修改，必须先作废再重签以保证编号与审计连续性。',
      ],
      troubleshooting: [
        '出库可用数量不足：先核对对应采购收货或生产完工是否已办理正式入库。',
      ],
      aiPrompt: '请简述单据中心作废重签及成品仓库出库配合出运的操作顺序。',
    },
    en: {
      title: 'Document Center & Finished Goods Outbound',
      stageLabel: 'Docs & Warehouse',
      moduleName: 'Document Center',
      audience: 'Logistics and warehouse operators',
      prerequisites: [
        'Formal documents have been issued on orders/shipments, or finished goods have been received into inventory.',
      ],
      steps: [
        {
          heading: 'Search and audit issued documents',
          detail: 'Open Document Center to filter contracts, CI/PL packets, and seal logs by number, customer, or type, with instant PDF preview and download.',
          outcome: 'Maintains a central archive of every sealed version.',
        },
        {
          heading: 'Void and re-issue cleanly when changes arise',
          detail: 'Void the superseded document with a reason first, correct the source shipment/order data, and issue a new version.',
          outcome: 'Eliminates version confusion by marking prior versions void.',
        },
        {
          heading: 'Record warehouse outbound for shipments',
          detail: 'Check batch stock and bin locations in Inventory and log outbound quantities against the active shipment.',
          outcome: 'Stock balances deduct in real time in sync with packing totals.',
        },
      ],
      handoverAndGates: [
        'Handoff: Sales downloads latest buyer packets; Finance archives sealed copies.',
        'Key gate: Issued documents cannot be overwritten in place—always void before re-issuing.',
      ],
      troubleshooting: [
        'Insufficient available stock on outbound: Verify that the corresponding PO receipt or production completion was checked into inventory.',
      ],
      aiPrompt: 'Explain how to void and re-issue documents in Document Center and coordinate finished-goods outbound with shipments.',
    },
  },
  {
    id: 'finance-receivables',
    role: 'finance',
    target: { view: View.PaymentVouchers },
    requiredView: View.PaymentVouchers,
    requiredAnyPermissions: ['vouchers:write', 'invoices:reconcile', 'invoices:write'],
    keywords: '收款 到账 流水 csv 核销 应收 定金 发票 国内含税 receivables receipt reconcile',
    zh: {
      title: '收款登记、流水导入与核销',
      stageLabel: '财务管理',
      moduleName: '财务管理',
      audience: '财务会计、出纳',
      prerequisites: [
        '已取得银行到账回单或导出的银行流水 CSV 文件。',
      ],
      steps: [
        {
          heading: '登记单笔到账或 CSV 批量导入流水',
          detail: '在「财务管理」点击「登记到账」录入单笔回款，或下载标准模板后点击「导入流水」批量上传银行对账单。',
          outcome: '流水入账后显示待核销余额，系统同时尝试按付款人与币种匹配建议发票。',
        },
        {
          heading: '关联订单定金或核销到应收发票',
          detail: '选中银行流水，在右侧核销面板选择对应应收发票并输入本次核销金额；若是出运前定金，点击关联订单定金/客户余额。',
          outcome: '实时扣减发票未结应收并更新订单收款进度，同时解除出运前收款门禁。',
        },
        {
          heading: '开具与确认国内含税发票应收',
          detail: '对于纯内销订单，完成发货签收后在应收区开具并确认国内含税发票，再按同样流程核销人民币回款。',
          outcome: '内外贸应收统一归集到客户账龄与月报。',
        },
      ],
      handoverAndGates: [
        '交接对象：业务员（实时看到订单已收与定金到位，推进生产或出运）。',
        '关键门禁：仅财务写权限账号可执行登记到账、导入流水与核销操作；误核销支持冲销留痕。',
      ],
      troubleshooting: [
        '多币种或含银行扣费差额：在核销面板录入银行手续费即可结清发票尾差，避免残留小额未结余额。',
      ],
      aiPrompt: '请简述财务登记到账、导入流水模板以及关联订单定金和发票核销的步骤。',
    },
    en: {
      title: 'Receipt Entry, Bank Statement Import & Reconciliation',
      stageLabel: 'Finance',
      moduleName: 'Finance',
      audience: 'Accountants and cashiers',
      prerequisites: [
        'Bank credit advices or exported bank statement CSV files are ready.',
      ],
      steps: [
        {
          heading: 'Record single receipts or batch import statements',
          detail: 'Open Finance and click Record Receipt for a single incoming transfer, or download the CSV template and click Import Statement.',
          outcome: 'Receipts enter with open unallocated balances and automatic invoice match suggestions.',
        },
        {
          heading: 'Allocate to order deposits or open invoices',
          detail: 'Select a receipt and allocate amounts to matching receivables in the reconciliation panel, or assign pre-shipment funds as an order deposit.',
          outcome: 'Open invoice balances decrease immediately, order collection rings update, and pre-shipment payment gates clear.',
        },
        {
          heading: 'Issue domestic VAT receivables and reconcile RMB receipts',
          detail: 'For domestic orders, issue the domestic VAT invoice after delivery and reconcile incoming RMB receipts using the same flow.',
          outcome: 'Both export and domestic receivables consolidate cleanly into aging and monthly reports.',
        },
      ],
      handoverAndGates: [
        'Handoff: Sales immediately sees confirmed deposits and collections on the order.',
        'Key gate: Receipt entry, statement import, and reconciliation are restricted to authorized finance writers; errors use audited reversals.',
      ],
      troubleshooting: [
        'Short payment due to bank charges: Record the bank fee during reconciliation so the invoice closes cleanly with zero residual balance.',
      ],
      aiPrompt: 'Explain how Finance records receipts, imports bank statement CSVs, links order deposits, and reconciles invoices.',
    },
  },
  {
    id: 'finance-payables',
    role: 'finance',
    target: { view: View.PaymentVouchers, params: { section: 'payables' } },
    requiredView: View.PaymentVouchers,
    requiredAnyPermissions: ['vouchers:write', 'invoices:reconcile', 'invoices:write'],
    keywords: '应付 结算 复核 专票 付款 双签 扣款 预付 payables settlement vat payment',
    zh: {
      title: '供应商结算复核、专票与双签付款',
      stageLabel: '财务应付',
      moduleName: '应付台账',
      audience: '应付会计、出纳',
      prerequisites: [
        '业务或采购已完成收货并提交供应商结算单。',
      ],
      steps: [
        {
          heading: '跨人复核采购提交的供应商结算',
          detail: '进入「财务管理 → 应付台账」，核对采购单价、实收数量、损耗与扣款项，确认无误后点击复核通过（有异议则退回修改）。',
          outcome: '结算单转为正式应付账款，提交人与复核人严格分离留痕。',
        },
        {
          heading: '登记增值税专票与索赔扣款',
          detail: '收到供应商发票后登记票号、税率与票种（专票/普票），如有质量索赔同步挂接扣款冲抵应付。',
          outcome: '专票信息自动沉淀至出口退税可配单池。',
        },
        {
          heading: '发起付款申请并按分级双签后登记实付',
          detail: '发起付款计划/申请，等待主管与领导按金额档位完成手写审批，批准后登记银行实付并核销应付。',
          outcome: '应付余额清零，银行账户余额同步更新。',
        },
      ],
      handoverAndGates: [
        '交接对象：业务主管/领导（审批付款申请）、采购跟单（退回差异结算）。',
        '关键门禁：超阈值大额付款与新供应商首付必须完成双签审批后才能登记实付。',
      ],
      troubleshooting: [
        '大额付款提交被拒：检查是否已通过第二级领导审批以及收款账户是否与供应商档案一致。',
      ],
      aiPrompt: '请简述供应商结算跨人复核、专票核对票种以及大额付款两级审批流程。',
    },
    en: {
      title: 'Supplier Settlement Review, VAT Invoices & Dual-Sign Payments',
      stageLabel: 'Payables',
      moduleName: 'Payables Ledger',
      audience: 'AP accountants and cashiers',
      prerequisites: [
        'Procurement has recorded receipts and submitted a supplier settlement statement.',
      ],
      steps: [
        {
          heading: 'Independently review submitted supplier settlements',
          detail: 'Open Finance → Payables, verify PO unit prices, received quantities, loss allowances, and deductions, then confirm or return.',
          outcome: 'Approved settlements become recognized payables with enforced maker-checker separation.',
        },
        {
          heading: 'Register VAT invoices and claim deductions',
          detail: 'Log supplier VAT invoice number, tax rate, and invoice type, and attach any approved quality claim deductions.',
          outcome: 'Special VAT invoices become available for export tax rebate matching.',
        },
        {
          heading: 'Route payment approval and record bank disbursement',
          detail: 'Submit the payment request for tiered handwritten approval; once approved, record bank payment and allocate against the payable.',
          outcome: 'Payables clear and bank account balances update automatically.',
        },
      ],
      handoverAndGates: [
        'Handoff: Managers and executives sign off payments; Procurement resolves returned settlement discrepancies.',
        'Key gate: High-value payments and first payments to new suppliers enforce dual-approval isolation.',
      ],
      troubleshooting: [
        'Large payment blocked: Confirm both approval tiers are signed and the supplier bank account matches master data.',
      ],
      aiPrompt: 'Explain supplier settlement maker-checker review, VAT invoice registration, and two-tier payment approvals.',
    },
  },
  {
    id: 'finance-fx-close',
    role: 'finance',
    target: { view: View.PaymentVouchers, params: { section: 'accounts' } },
    requiredView: View.PaymentVouchers,
    requiredAnyPermissions: ['vouchers:write', 'fx:lock'],
    keywords: '结汇 月末汇率 期末结账 反结账 银行账户 凭证 fx settlement closeout',
    zh: {
      title: '外币结汇、月末汇率与期末结账',
      stageLabel: '账户与结账',
      moduleName: '账户与余额',
      audience: '总账会计、财务主管',
      prerequisites: [
        '当月全部银行收付款、核销及外币结汇业务已基本登记完毕。',
      ],
      steps: [
        {
          heading: '维护月末基准汇率并登记银行结汇',
          detail: '进入「财务管理 → 账户与余额」，录入各外币当月月末汇率；办理外币结汇后登记源币种、目标人民币金额与成交汇率。',
          outcome: '自动核算汇兑损益并同步更新本外币账户余额，供报表中心折算毛利。',
        },
        {
          heading: '核对银行账户余额与会计凭证',
          detail: '逐账户比对系统余额与银行对账单，检查凭证导出预览是否存在未归类流水。',
          outcome: '确保账实相符后再封账。',
        },
        {
          heading: '顺序执行月度期末结账',
          detail: '确认当月单据全部落账后点击「执行期末结账」，必要时按审批规范记录原因执行反结账。',
          outcome: '锁定当月财务期间，防止历史账务被误改。',
        },
      ],
      handoverAndGates: [
        '交接对象：管理层（结账后审阅稳定的月度经营报表）。',
        '关键门禁：已结账期间禁止新增或修改收付款记录；反结账须填写明确原因并留存日志。',
      ],
      troubleshooting: [
        '无法登记某历史日期收款：检查该日期所在会计期间是否已结账，如需补账需先按流程反结账。',
      ],
      aiPrompt: '请简述外币结汇、月末汇率维护及期末结账的操作顺序。',
    },
    en: {
      title: 'FX Settlement, Month-End Rates & Period Closeout',
      stageLabel: 'Accounts & Close',
      moduleName: 'Accounts & Balances',
      audience: 'General ledger accountants and finance leads',
      prerequisites: [
        'All bank receipts, payments, reconciliations, and FX conversions for the month have been entered.',
      ],
      steps: [
        {
          heading: 'Maintain month-end FX rates and record FX settlements',
          detail: 'Open Finance → Accounts & Balances, enter month-end benchmark rates per currency, and record bank FX conversions with realized rates.',
          outcome: 'Realized FX gains/losses and account balances update automatically for profitability reports.',
        },
        {
          heading: 'Reconcile bank balances and review voucher exports',
          detail: 'Match every bank account balance against statements and verify voucher previews before closing.',
          outcome: 'Confirms ledger accuracy prior to period lock.',
        },
        {
          heading: 'Close the accounting period in sequence',
          detail: 'Click Close Period once verified. If adjustments are required later, reopen the period with an audited reason.',
          outcome: 'Locks the historical accounting period against accidental edits.',
        },
      ],
      handoverAndGates: [
        'Handoff: Management reviews finalized monthly financial and profit statements.',
        'Key gate: Closed periods block backdated postings; reopening requires an explicit logged reason.',
      ],
      troubleshooting: [
        'Cannot post a prior-month receipt: Check whether that accounting period is already closed.',
      ],
      aiPrompt: 'Explain the sequence for FX settlements, month-end exchange rates, and monthly period closeout.',
    },
  },
  {
    id: 'admin-company-setup',
    role: 'admin',
    target: { view: 'company-settings' },
    requiredView: 'company-admin',
    requiredAnyPermissions: ['users:admin', 'users:write', 'dictionary:write'],
    keywords: '公司管理 审批资格 审批人 岗位 权限 电子印章 公章 账号 company settings seal role',
    zh: {
      title: '公司资料、岗位审批资格与电子印章',
      stageLabel: '公司管理',
      moduleName: '公司管理',
      audience: '系统管理员、总经理',
      prerequisites: [
        '具备公司管理与账号权限配置资格。',
      ],
      steps: [
        {
          heading: '维护公司抬头、税号与默认币种',
          detail: '进入「公司管理 → 公司资料」，填全中英文抬头、地址、税号及默认本位币，作为正式单据与报关抬头真源。',
          outcome: '所有新签发的合同、CI/PL 与内部单据自动带出规范公司抬头。',
        },
        {
          heading: '配置岗位权限与各业务线审批资格',
          detail: '在「岗位与权限」及「审批资格」页签中，为各岗位分配可见模块与操作能力，指定主单、采购与付款审批负责人。',
          outcome: '提交审批时系统自动路由至对应负责人，确保职责分离。',
        },
        {
          heading: '登记电子印章并授权用印人',
          detail: '在「电子印章」上传印章图样、设定适用单据类型并仅授权指定用印人，随时可停用或审计用印记录。',
          outcome: '被授权人在签发合同或 CI/PL 时即可一键规范用印并完整留痕。',
        },
      ],
      handoverAndGates: [
        '交接对象：全体业务、后勤与财务同事（获得清晰准确的岗位入口与审批链路）。',
        '关键门禁：未配置公司抬头或独立审批负责人时，业务提交主单审批会得到明确指引。',
      ],
      troubleshooting: [
        '业务员提示「尚无审批负责人」：前往「审批资格」为对应业务线补配非申请人的审批负责人即可恢复。',
      ],
      aiPrompt: '请简述新公司初始化、审批资格配置和电子印章授权的关键步骤。',
    },
    en: {
      title: 'Company Profile, Approval Routing & Electronic Seals',
      stageLabel: 'Company Admin',
      moduleName: 'Company Management',
      audience: 'System administrators and general managers',
      prerequisites: [
        'You hold company administration and user governance responsibilities.',
      ],
      steps: [
        {
          heading: 'Maintain company header, tax ID, and base currency',
          detail: 'Open Company Management → Company Profile to maintain legal names, address, tax ID, and default currency.',
          outcome: 'All newly issued contracts, CI/PL packets, and customs forms inherit accurate legal headers.',
        },
        {
          heading: 'Configure job roles and business-line approvers',
          detail: 'Assign role capabilities and configure independent approvers for master orders, procurement, and payments.',
          outcome: 'Submissions automatically route to the proper approver with clean separation of duties.',
        },
        {
          heading: 'Register electronic seals and authorize signers',
          detail: 'Upload official seal images, limit eligible document types, and grant usage only to authorized staff.',
          outcome: 'Authorized staff can seal documents cleanly with full audit logging.',
        },
      ],
      handoverAndGates: [
        'Handoff: All operational teams immediately receive accurate module visibility and approval chains.',
        'Key gate: Missing legal headers or approver assignments surface guided prompts before submission.',
      ],
      troubleshooting: [
        'No eligible approver configured: Assign an independent approver for that business line under Approval Routing.',
      ],
      aiPrompt: 'Summarize the essential steps for company initialization, approval eligibility setup, and electronic seal authorization.',
    },
  },
  {
    id: 'admin-hr-org',
    role: 'admin',
    target: { view: View.HR },
    requiredView: View.HR,
    requiredAnyPermissions: ['hr:write', 'users:admin'],
    keywords: '人事 部门 小组 成员分组 组织架构 隔离 hr department team scope',
    zh: {
      title: '部门、协作小组与成员业务分组',
      stageLabel: '人事管理',
      moduleName: '人事管理',
      audience: '人事管理员、系统管理员、总经理',
      prerequisites: [
        '已明确公司业务线划分（如成衣/面料部门）及成员归属关系。',
      ],
      steps: [
        {
          heading: '建立业务部门并设置部门负责人',
          detail: '进入「人事管理」创建各业务部门、后勤部与财务部，并为每个部门指定负责人。',
          outcome: '部门负责人自动获得对应团队的管理与审批职责，卸任后自动收回。',
        },
        {
          heading: '创建协作小组并配置数据隔离范围',
          detail: '按业务线建立成衣或面料协作小组，确保同组协同可见、跨组客户与订单自动隔离。',
          outcome: '既保障团队协作效率，又防止无关小组看到敏感客户资料。',
        },
        {
          heading: '维护成员入离职与工作交接',
          detail: '新员工入职时分配部门、小组与登录账号；成员转岗或离职时按规范办理待办与客户交接。',
          outcome: '在途订单与跟进事项无缝承接，不因人员变动断档。',
        },
      ],
      handoverAndGates: [
        '交接对象：新入职员工与对应部门负责人。',
        '关键门禁：成员所属部门与小组直接决定行级数据可见范围，调整后即时生效。',
      ],
      troubleshooting: [
        '新员工看不到本组客户或订单：在「人事管理」核实其是否已归入正确部门与业务小组。',
      ],
      aiPrompt: '请简述如何建立部门、业务小组以及配置成员数据隔离范围。',
    },
    en: {
      title: 'Departments, Teams & Member Data Scoping',
      stageLabel: 'HR & Org',
      moduleName: 'HR Management',
      audience: 'HR managers, system administrators, and general managers',
      prerequisites: [
        'Company departments (e.g., garment/fabric divisions) and team reporting lines are defined.',
      ],
      steps: [
        {
          heading: 'Create departments and assign department heads',
          detail: 'Open HR Management to set up sales, logistics, QC, and finance departments and designate each department head.',
          outcome: 'Department heads automatically inherit team oversight and approval duties while in office.',
        },
        {
          heading: 'Set up collaboration teams and data scoping',
          detail: 'Create garment or fabric teams so teammates collaborate seamlessly while cross-team customers and orders remain isolated.',
          outcome: 'Balances day-to-day visibility with commercial data confidentiality.',
        },
        {
          heading: 'Manage onboarding, transfers, and handovers',
          detail: 'Assign new hires to their department, team, and account; use structured handover tools when staff change roles or depart.',
          outcome: 'Active orders and follow-up tasks transition smoothly with zero dropped customers.',
        },
      ],
      handoverAndGates: [
        'Handoff: New hires and department heads.',
        'Key gate: Department and team membership directly controls row-level data visibility.',
      ],
      troubleshooting: [
        'New hire cannot see team orders: Confirm their department and collaboration team assignment in HR Management.',
      ],
      aiPrompt: 'Explain how to set up departments, business teams, and member data isolation scopes.',
    },
  },
];

export function detectDefaultManualRole(
  availableRoles: ManualRoleKey[],
  session: {
    hasRole?: (...roles: string[]) => boolean;
    hasPermission: (scope: string) => boolean;
    user?: { isDepartmentHead?: boolean } | null;
  },
): ManualRoleKey {
  const pick = (role: ManualRoleKey) => availableRoles.includes(role);
  if (session.hasPermission('users:admin') && availableRoles.length === 1 && pick('admin')) return 'admin';
  if (session.hasPermission('qc:write') && !session.hasPermission('orders:write') && pick('qc')) return 'qc';
  if (session.hasPermission('shipments:write') && !session.hasPermission('orders:write') && pick('logistics')) return 'logistics';
  if ((session.hasPermission('vouchers:write') || session.hasPermission('invoices:reconcile')) && !session.hasPermission('orders:write') && pick('finance')) return 'finance';
  if ((session.user?.isDepartmentHead || session.hasRole?.('manager')) && !session.hasPermission('orders:write') && pick('manager')) return 'manager';
  if (pick('sales')) return 'sales';
  return availableRoles[0] ?? 'sales';
}

export function ManualPage() {
  const { go, openAI } = useNav();
  const session = useMistSession();
  const locale = useInterfaceLanguage();
  const isEn = locale === 'en-US';
  const canAI = session.hasPermission('ai:chat');
  const [query, setQuery] = React.useState('');

  const canReadChapter = React.useCallback(
    (chapter: ManualChapter) => {
      if (chapter.requiredView === 'approvals') {
        if (!chapter.requireApproverRole) return true;
        return !!(
          session.user?.isDepartmentHead ||
          session.hasRole?.('owner', 'admin', 'manager') ||
          session.hasPermission('orders:approve') ||
          session.hasPermission('procurement:approve') ||
          session.hasPermission('vouchers:approve') ||
          session.hasPermission('users:admin') ||
          session.hasPermission('reports:admin')
        );
      }
      if (chapter.requiredView === 'company-admin') {
        if (!canOpenCompanyAdmin(session.canAccessView)) return false;
      } else if (!session.canAccessView(chapter.requiredView)) {
        return false;
      }
      if (chapter.requiredAnyPermissions?.length) {
        return chapter.requiredAnyPermissions.some(scope => session.hasPermission(scope));
      }
      return true;
    },
    [session],
  );

  const visibleChapters = React.useMemo(
    () => MANUAL_CHAPTERS.filter(canReadChapter),
    [canReadChapter],
  );

  const visibleRoles = React.useMemo(
    () => ROLE_GROUPS.filter(group => visibleChapters.some(ch => ch.role === group.value)),
    [visibleChapters],
  );

  const defaultRole = React.useMemo(
    () => detectDefaultManualRole(visibleRoles.map(g => g.value), session),
    [visibleRoles, session],
  );

  const needle = query.trim().toLowerCase();
  const filteredChapters = React.useMemo(() => {
    if (!needle) return visibleChapters;
    return visibleChapters.filter(chapter => {
      const copy = isEn ? chapter.en : chapter.zh;
      const stepText = copy.steps.map(s => `${s.heading} ${s.detail} ${s.outcome}`).join(' ');
      const haystack = `${copy.title} ${copy.stageLabel} ${copy.audience} ${copy.prerequisites.join(' ')} ${stepText} ${copy.handoverAndGates.join(' ')} ${copy.troubleshooting.join(' ')} ${chapter.keywords}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [visibleChapters, needle, isEn]);

  const groupedChapters = React.useMemo(
    () =>
      ROLE_GROUPS.map(group => ({
        ...group,
        chapters: filteredChapters.filter(ch => ch.role === group.value),
      })).filter(group => group.chapters.length > 0),
    [filteredChapters],
  );

  const defaultChapterId = React.useMemo(() => {
    const preferred = visibleChapters.find(ch => ch.role === defaultRole);
    return preferred?.id ?? visibleChapters[0]?.id ?? '';
  }, [visibleChapters, defaultRole]);

  const [activeId, setActiveId] = React.useState<string>(defaultChapterId);

  React.useEffect(() => {
    if (!filteredChapters.length) return;
    if (!filteredChapters.some(ch => ch.id === activeId)) {
      const preferred = filteredChapters.find(ch => ch.role === defaultRole) ?? filteredChapters[0];
      setActiveId(preferred.id);
    }
  }, [filteredChapters, activeId, defaultRole]);

  const activeIndex = filteredChapters.findIndex(ch => ch.id === activeId);
  const activeChapter = activeIndex >= 0 ? filteredChapters[activeIndex] : filteredChapters[0];
  const prevChapter = activeIndex > 0 ? filteredChapters[activeIndex - 1] : undefined;
  const nextChapter = activeIndex >= 0 && activeIndex < filteredChapters.length - 1 ? filteredChapters[activeIndex + 1] : undefined;
  const activeCopy = activeChapter ? (isEn ? activeChapter.en : activeChapter.zh) : undefined;

  const externalManualHref = manualUrl(window.location.href, import.meta.env.BASE_URL, getAuthApiBase());

  return (
    <MistPage width="wide">
      <PageHeader
        eyebrow={uiText('我的事务 · 手册')}
        title={uiText('使用手册')}
        actions={
          <a
            className="mist-btn"
            data-variant="primary"
            href={externalManualHref}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink className="mist-icon" data-size="sm" />
            <span className="mist-btn-t">{uiText('在新窗口打开交互式完整手册')}</span>
          </a>
        }
      />

      {visibleChapters.length === 0 ? (
        <Card>
          <EmptyState
            icon={BookOpen}
            title={uiText('当前账号暂无可阅读的实操章节')}
            action={
              canAI ? (
                <Button icon={Sparkles} onClick={() => openAI('请说明当前账号可用的功能入口。')}>
                  {uiText('问小竹')}
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <section className="mist-grid" data-manual-reader>
          <Card className="mist-col-4" data-manual-toc>
            <CardHeader
              title={uiText('章节目录')}
              tools={<span className="mist-muted" style={{ fontSize: 12 }}>{ui`${filteredChapters.length} 章`}</span>}
            />
            <CardBody>
              <div className="mist-col" style={{ gap: 14 }}>
                <div className="mist-row" style={{ gap: 6 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <SearchField
                      value={query}
                      onChange={setQuery}
                      placeholder={uiText('搜索章节标题或步骤')}
                    />
                  </div>
                  {query.trim() && (
                    <Button variant="quiet" size="sm" onClick={() => setQuery('')}>
                      {uiText('清除')}
                    </Button>
                  )}
                </div>

                {groupedChapters.length === 0 ? (
                  <EmptyState
                    compact
                    icon={SearchX}
                    title={uiText('没有匹配的章节')}
                    action={
                      <Button size="sm" variant="quiet" onClick={() => setQuery('')}>
                        {uiText('清除筛选')}
                      </Button>
                    }
                  />
                ) : (
                  <nav aria-label={uiText('手册章节目录')} className="mist-col" style={{ gap: 14 }}>
                    {groupedChapters.map(group => (
                      <div key={group.value} className="mist-col" style={{ gap: 4 }} data-manual-group={group.value}>
                        <div
                          className="mist-muted"
                          style={{
                            fontSize: 12,
                            fontWeight: 'var(--mist-fw-medium)' as React.CSSProperties['fontWeight'],
                            padding: '2px 10px',
                          }}
                        >
                          {uiText(group.label)}
                        </div>
                        {group.chapters.map(chapter => {
                          const copy = isEn ? chapter.en : chapter.zh;
                          const selected = activeChapter?.id === chapter.id;
                          return (
                            <button
                              key={chapter.id}
                              type="button"
                              data-manual-chapter={chapter.id}
                              aria-current={selected ? 'page' : undefined}
                              onClick={() => setActiveId(chapter.id)}
                              style={{
                                width: '100%',
                                textAlign: 'left',
                                padding: '9px 10px',
                                borderRadius: 'var(--mist-r-md)',
                                background: selected ? 'var(--mist-fill-2)' : 'transparent',
                                color: selected ? 'var(--mist-ink)' : 'var(--mist-ink-2)',
                                fontWeight: (selected ? 'var(--mist-fw-medium)' : 'var(--mist-fw-regular)') as React.CSSProperties['fontWeight'],
                                fontSize: 'var(--mist-text-sm)',
                                lineHeight: 1.4,
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 2,
                                cursor: 'pointer',
                              }}
                            >
                              <span>{copy.title}</span>
                              <span className="mist-muted" style={{ fontSize: 11.5 }}>{copy.stageLabel}</span>
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </nav>
                )}
              </div>
            </CardBody>
          </Card>

          <Card className="mist-col-8" data-manual-article>
            {activeChapter && activeCopy ? (
              <>
                <CardHeader
                  title={activeCopy.title}
                  tools={<Pill tone="neutral">{activeCopy.stageLabel}</Pill>}
                />
                <CardBody>
                  <article className="mist-col" style={{ gap: 20 }}>
                    <section
                      style={{
                        background: 'var(--mist-sunken)',
                        borderRadius: 'var(--mist-r-md)',
                        padding: '14px 16px',
                      }}
                      className="mist-col"
                    >
                      <div style={{ fontSize: 13, fontWeight: 'var(--mist-fw-medium)' as React.CSSProperties['fontWeight'], color: 'var(--mist-ink)' }}>
                        {uiText('适用岗位与前置条件')}
                      </div>
                      <div className="mist-note" style={{ marginTop: 6 }}>
                        {uiText('适用岗位')}：{activeCopy.audience}
                      </div>
                      <ul style={{ margin: '8px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13.5, color: 'var(--mist-ink-2)', lineHeight: 1.55 }}>
                        {activeCopy.prerequisites.map(item => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </section>

                    <section className="mist-col" style={{ gap: 10 }}>
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 'var(--mist-fw-medium)' as React.CSSProperties['fontWeight'], color: 'var(--mist-ink)' }}>
                        {uiText('详细分步操作')}
                      </h3>
                      <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {activeCopy.steps.map((step, index) => (
                          <li
                            key={step.heading}
                            style={{
                              background: 'var(--mist-fill-1)',
                              borderRadius: 'var(--mist-r-md)',
                              padding: '12px 14px',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 6,
                            }}
                          >
                            <div style={{ fontSize: 14, fontWeight: 'var(--mist-fw-medium)' as React.CSSProperties['fontWeight'], color: 'var(--mist-ink)' }}>
                              {index + 1}. {step.heading}
                            </div>
                            <p style={{ margin: 0, fontSize: 13.5, color: 'var(--mist-ink-2)', lineHeight: 1.6 }}>
                              {step.detail}
                            </p>
                            <p className="mist-note" style={{ margin: 0, lineHeight: 1.55 }}>
                              {uiText('系统校验与结果')}：{step.outcome}
                            </p>
                          </li>
                        ))}
                      </ol>
                    </section>

                    <section className="mist-col" style={{ gap: 8 }}>
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 'var(--mist-fw-medium)' as React.CSSProperties['fontWeight'], color: 'var(--mist-ink)' }}>
                        {uiText('交接对象与关键门禁')}
                      </h3>
                      <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13.5, color: 'var(--mist-ink-2)', lineHeight: 1.6 }}>
                        {activeCopy.handoverAndGates.map(item => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </section>

                    <section className="mist-col" style={{ gap: 8 }}>
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 'var(--mist-fw-medium)' as React.CSSProperties['fontWeight'], color: 'var(--mist-ink)' }}>
                        {uiText('异常与恢复')}
                      </h3>
                      <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13.5, color: 'var(--mist-ink-2)', lineHeight: 1.6 }}>
                        {activeCopy.troubleshooting.map(item => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </section>

                    <footer
                      data-manual-footer
                      style={{
                        background: 'var(--mist-sunken)',
                        borderRadius: 'var(--mist-r-md)',
                        padding: '12px 14px',
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                        <Button
                          size="sm"
                          iconRight={ArrowRight}
                          title={ui`前往「${activeCopy.moduleName}」实操`}
                          onClick={() => go(String(activeChapter.target.view), activeChapter.target.id, activeChapter.target.params)}
                        >
                          {ui`前往「${activeCopy.moduleName}」实操`}
                        </Button>
                        {canAI && (
                          <Button
                            size="sm"
                            variant="quiet"
                            icon={Sparkles}
                            onClick={() => openAI(activeCopy.aiPrompt)}
                          >
                            {uiText('问小竹')}
                          </Button>
                        )}
                      </div>
                      <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {prevChapter && (
                          <Button
                            size="sm"
                            variant="quiet"
                            icon={ArrowLeft}
                            onClick={() => setActiveId(prevChapter.id)}
                          >
                            {uiText('上一章')}
                          </Button>
                        )}
                        {nextChapter && (
                          <Button
                            size="sm"
                            variant="quiet"
                            iconRight={ArrowRight}
                            onClick={() => setActiveId(nextChapter.id)}
                          >
                            {uiText('下一章')}
                          </Button>
                        )}
                      </div>
                    </footer>
                  </article>
                </CardBody>
              </>
            ) : (
              <EmptyState
                icon={SearchX}
                title={uiText('没有匹配的操作指引')}
                action={<Button onClick={() => setQuery('')}>{uiText('清除筛选')}</Button>}
              />
            )}
          </Card>
        </section>
      )}
    </MistPage>
  );
}
