/**
 * 员工使用手册全站「文字 + 图示动画」声明式映射与 6 大真实岗位交接图配置。
 *
 * 设计要点：
 * - 严格对齐软件内置 6 大真实岗位：sales（业务员）、sales_manager（部门主管）、qc（专业 QC）、
 *   logistics（后勤与船务单证）、finance（财务与会计）、admin（总经理与管理员）；
 * - 每个岗位 ROLE_VISUAL_CONFIG[roleKey].lessons 中列出的「本岗实操课」，100% 必须是该岗位真实有权操作的课程，
 *   绝不把超权或上游/下游动作混进本岗剧场；
 * - 全部业务参考章节（wiki/pages/*.md）与文字 SOP（wiki/sop/*.md）均声明配套演示课，暂无专属录课的章节通过
 *   CHAPTER_SHOWCASE_META 如实标注「配套相关衔接演示」，不张冠李戴；
 * - 全部文案使用标准中文业务术语，不出现内部英文权限码或真实客户/工厂名。
 */

/** 9 节扩展核心互动图示动画课 ID（均已合入 44 课目录，在对应岗位、章节与 SOP 中优先展示）。 */
export const RESERVED_LESSON_IDS = [
  'tutorial-crm-customer-create',
  'tutorial-fabric-costing-calc',
  'tutorial-order-excel-import',
  'tutorial-shipping-plan-create',
  'tutorial-shipment-docs-issue',
  'tutorial-qc-patrol-workbench',
  'tutorial-finance-receipt-voucher',
  'tutorial-company-profile-seals',
  'tutorial-xiaozhu-ui-copilot',
];

/**
 * 6 大真实核心岗位的可视化上下游交接链与本岗有权实操图示动画课清单。
 * roleKey 用于在岗位实战主页生成站内跳转芯片（#role-<roleKey>）。
 */
export const ROLE_VISUAL_CONFIG = {
  sales: {
    flow: {
      upstream: [
        { roleKey: 'sales_manager', role: '部门主管', note: '审批报价、主订单、采购合同与本组付款申请' },
        { roleKey: 'qc', role: '专业 QC', note: '反馈开发返样、产前样与来料/大货检验结论' },
        { roleKey: 'logistics', role: '后勤与船务单证', note: '签发 CI/PL 交回业务发客，同步报关与离港提单' },
        { roleKey: 'finance', role: '财务与会计', note: '同步客户定金/回款到账、结算确认与实付凭证' },
      ],
      current: {
        role: '业务员',
        headline: '客户开发 · 核价接单 · 采购开产 · 按票交运与请款',
        actions: [
          '客户建档、开发确认与核价报价',
          '接单提审并起草发出采购/委外合同',
          '产前样送检、放行开产与完工报验',
          '按票提交出运交接、登记发客 CI/PL 与结算请款',
        ],
      },
      downstream: [
        { roleKey: 'sales_manager', role: '部门主管', note: '提交报价、订单、采购与请款审批' },
        { roleKey: 'qc', role: '专业 QC', note: '送检开发样、产前样与大货完工终期检验' },
        { roleKey: 'logistics', role: '后勤与船务单证', note: '按票提交正式出运交接并登记对客发单' },
        { roleKey: 'finance', role: '财务与会计', note: '移交客户水单、采购结算单与短交结案' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-order-manual-create',
      'tutorial-crm-customer-create',
      'tutorial-quote-create-submit',
      'tutorial-quote-return-resubmit',
      'tutorial-shipment-handover-submit',
      'tutorial-supplier-profile',
      'tutorial-email-workspace-ai-extract',
      'tutorial-product-archive-create',
      'tutorial-product-archive-ops',
      'tutorial-dev-create-sample',
      'tutorial-dev-confirm',
      'tutorial-fabric-costing-calc',
      'tutorial-quote-send',
      'tutorial-quote-accept',
      'tutorial-quote-convert',
      'tutorial-order-excel-import',
      'tutorial-order-contract',
      'tutorial-order-change',
      'tutorial-order-cancel',
      'tutorial-order-lines',
      'tutorial-order-submit',
      'tutorial-purchase-draft',
      'tutorial-purchase-fabric',
      'tutorial-purchase-submit',
      'tutorial-purchase-send',
      'tutorial-procurement-receive',
      'tutorial-receive-reject',
      'tutorial-fabric-subcontract-greige-dye',
      'tutorial-internal-fabric-allocate-receive',
      'tutorial-inventory-stock-transfer-count',
      'tutorial-production-sizes',
      'tutorial-pps-send',
      'tutorial-pps-confirm',
      'tutorial-production-release',
      'tutorial-production-progress',
      'tutorial-production-complete',
      'tutorial-shipping-plan-create',
      'tutorial-domestic-trade-order-shipment',
      'tutorial-sales-shipment-docs-send',
      'tutorial-prepay-request',
      'tutorial-settlement',
      'tutorial-balance-request',
      'tutorial-no-resupply',
      'tutorial-short-close',
      'tutorial-risk-claim-coordination',
      'tutorial-xiaozhu-ui-copilot',
      'tutorial-customer-contacts',
      'tutorial-calendar',
      'tutorial-notifications',
      'tutorial-dev-rounds',
      'tutorial-dev-billing',
      'tutorial-sample-library',
      'tutorial-fabric-sourcing',
      'tutorial-order-overship',
      'tutorial-purchase-cmt',
      'tutorial-purchase-cancel',
      'tutorial-risk-lifecycle',
      'tutorial-receive-return',
      'tutorial-quote-to-order',
      'tutorial-internal-and-transfer',
      'tutorial-marketing-ops',
      'tutorial-tools-mes-mail-search',
    ],
  },
  sales_manager: {
    flow: {
      upstream: [
        { roleKey: 'sales', role: '业务员', note: '提交报价偏差、订单主单、采购合同与付款申请' },
        { roleKey: 'qc', role: '专业 QC', note: '升级检验不合格批次与让步接收评估' },
        { roleKey: 'finance', role: '财务与会计', note: '反馈本组逾期应收与大额/新供应商付款核查' },
      ],
      current: {
        role: '部门主管',
        headline: '团队审批 · 当场手写签字 · 退回督办与风险受控放行',
        actions: [
          '核对原件与毛利并审批报价与订单',
          '当场手写签字审批采购/委外与付款申请',
          '督办滞后单据、评级管控与客户交接',
          '超权/大单提级上报与受控风险放行',
        ],
      },
      downstream: [
        { roleKey: 'sales', role: '业务员', note: '审批放行后对客发送报价、发单采购与推进履约' },
        { roleKey: 'finance', role: '财务与会计', note: '放行本团队付款申请，提供合规打款依据' },
        { roleKey: 'admin', role: '总经理与管理员', note: '提级上报超权限大单、首单新供应商加签与跨组争议' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-approvals-center',
      'tutorial-manager-inline-handwritten-approve',
      'tutorial-quote-approve',
      'tutorial-quote-return-resubmit',
      'tutorial-order-approve',
      'tutorial-order-change',
      'tutorial-order-cancel',
      'tutorial-purchase-approve',
      'tutorial-purchase-fabric',
      'tutorial-payment-approve',
      'tutorial-supplier-rate',
      'tutorial-order-overship',
      'tutorial-purchase-cmt',
      'tutorial-purchase-cancel',
      'tutorial-team-nudge',
      'tutorial-risk-lifecycle',
      'tutorial-receive-return',
      'tutorial-season-crm',
      'tutorial-season-ops',
      'tutorial-internal-and-transfer',
      'tutorial-dashboard-and-datacenter',
      'tutorial-product-archive-ops',
      'tutorial-marketing-ops',
    ],
  },
  qc: {
    flow: {
      upstream: [
        { roleKey: 'sales', role: '业务员', note: '发起开发返样、产前样送检，来料收货触发待检与大货完工报验' },
        { roleKey: 'sales_manager', role: '部门主管', note: '裁定不合格批次让步接收或返工停产处理' },
      ],
      current: {
        role: '专业 QC',
        headline: '样品评审 · 来料验布 · 现场巡检与大货尾检',
        actions: [
          '认领评审开发返样与产前样/先锋样',
          '执行来料检验（面料四分制 / 辅料抽检）',
          '主动发起生产现场巡检与整改跟踪',
          '执行大货 AQL 尾检与客诉质量核实',
        ],
      },
      downstream: [
        { roleKey: 'sales', role: '业务员', note: '回传样品评审报告、巡检整改项与尾检放行结论' },
        { roleKey: 'logistics', role: '后勤与船务单证', note: '尾检合格后解锁出运批次与放行入库依据' },
        { roleKey: 'finance', role: '财务与会计', note: '提供客观不良与退料复检结论作为结算扣款依据' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-qc-dev-sample-review',
      'tutorial-iqc-incoming-release',
      'tutorial-pps-report',
      'tutorial-qc-patrol-workbench',
      'tutorial-qc-bulk-final-inspection',
      'tutorial-qc-nok',
    ],
  },
  logistics: {
    flow: {
      upstream: [
        { roleKey: 'sales', role: '业务员', note: '协同编排出运计划，齐货后按票提交出运交接并在单证回传后登记发客 CI/PL' },
        { roleKey: 'qc', role: '专业 QC', note: '大货尾检或来料检验合格放行，提供合格可出运批次' },
      ],
      current: {
        role: '后勤与船务单证',
        headline: '协同排期 · 接手本票 · 原地签发 CI/PL · 报关离港',
        actions: [
          '与业务协同编制/调整跨 PO 出运计划',
          '接手本票（或退回业务）并完成订舱与装箱',
          '原地盖章签发 CI/PL 并点完成单证准备交回业务',
          '待业务登记发客后报关放行、登记离港与 L/C 交单',
        ],
      },
      downstream: [
        { roleKey: 'sales', role: '业务员', note: '交回已签发 CI/PL 供登记发客，离港后同步提单与到港' },
        { roleKey: 'finance', role: '财务与会计', note: '移交正式 CI、海关放行报关单、提单与信用证交单资料' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-logistics-shipment-accept-pack',
      'tutorial-shipment-docs-issue',
      'tutorial-logistics-customs-depart',
      'tutorial-lc-present-reconcile',
      'tutorial-shipping-plan-create',
      'tutorial-domestic-trade-order-shipment',
    ],
  },
  finance: {
    flow: {
      upstream: [
        { roleKey: 'sales', role: '业务员', note: '提供客户打款水单，提交采购结算、请款与短交结案' },
        { roleKey: 'sales_manager', role: '部门主管', note: '审批放行本团队付款申请（大额/首单由管理员加签）' },
        { roleKey: 'logistics', role: '后勤与船务单证', note: '移交正式 CI、放行报关单与信用证交单资料' },
      ],
      current: {
        role: '财务与会计',
        headline: '收汇核销 · 审结登票 · 实付退款 · 退税结账',
        actions: [
          '登记银行到账、归属定金并确认核销 CI / DVI 应收',
          '建档供应商账户与预付计划，复核结算并登票',
          '执行已批付款的实付登记与剩余预付退款',
          '办理结汇、出口退税申报、凭证导出与月末结账',
        ],
      },
      downstream: [
        { roleKey: 'sales', role: '业务员', note: '同步定金与尾款到账解锁开产放货，回传打款凭证' },
        { roleKey: 'admin', role: '总经理与管理员', note: '汇报月度报表与退税进度，提请审批坏账/红冲/反结账' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-finance-ci-confirm-reconcile',
      'tutorial-domestic-vat-invoice-flow',
      'tutorial-finance-export-rebate-claim',
      'tutorial-finance-fx-period-close',
      'tutorial-finance-receipt-voucher',
      'tutorial-deposit-link',
      'tutorial-payee-account',
      'tutorial-payment-plan',
      'tutorial-prepay-pay',
      'tutorial-settlement-confirm',
      'tutorial-bill-register',
      'tutorial-balance-pay',
      'tutorial-prepay-refund',
      'tutorial-settlement-return',
      'tutorial-settlement-deduction',
      'tutorial-reports-and-costing',
      'tutorial-finance-and-shipment-edges',
    ],
  },
  admin: {
    flow: {
      upstream: [
        { roleKey: 'sales', role: '业务员', note: '提交报价、订单、采购与付款等核心审批事项' },
        { roleKey: 'sales_manager', role: '部门主管', note: '提级上报超权限大单、首单新供应商加签与跨团队争议' },
        { roleKey: 'finance', role: '财务与会计', note: '汇报月报与退税，提请手写审批坏账核销、红冲与反结账' },
      ],
      current: {
        role: '总经理与管理员',
        headline: '建厂授权 · 高风险兜底审批 · 看板与 AI 治理',
        actions: [
          '维护公司抬头、电子印章、6 岗位权限与多小组',
          '配置审批资格并兜底审批大额/首单/取消/改价',
          '手写审批坏账核销、红冲更正与重开已结账月份',
          '办理离职整体交接、巡检全景看板与 AI 安全审计',
        ],
      },
      downstream: [
        { roleKey: 'sales', role: '业务员', note: '授权小组视野并审批放行合同与高风险订单' },
        { roleKey: 'sales_manager', role: '部门主管', note: '明确团队审批资格、利润底线与组织架构' },
        { roleKey: 'finance', role: '财务与会计', note: '审批放行大额付款、坏账核销、红冲与反结账依据' },
        { roleKey: 'logistics', role: '后勤与船务单证', note: '配置电子印章与授权用印人，保障单证合规签发' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-company-profile-seals',
      'tutorial-admin-org-accounts-auth',
      'tutorial-member-handover-account',
      'tutorial-approvals-center',
      'tutorial-manager-inline-handwritten-approve',
      'tutorial-xiaozhu-ui-copilot',
      'tutorial-quote-approve',
      'tutorial-order-approve',
      'tutorial-purchase-approve',
      'tutorial-payment-approve',
      'tutorial-team-nudge',
      'tutorial-dashboard-and-datacenter',
      'tutorial-agent-and-mcp',
      'tutorial-hr-and-org',
      'tutorial-settings-admin-account',
    ],
  },
};

/**
 * 暂无专属实景录课的参考章节诚实标注：在嵌入式剧场中明确标注为「配套相关衔接演示」，
 * 供员工了解上下游衔接实操，后续 Phase 2 补录专属实景课后即可移除对应项。
 */
export const CHAPTER_SHOWCASE_META = {};

export function getChapterShowcaseMeta(slug) {
  return CHAPTER_SHOWCASE_META[slug] || {
    kicker: '本章节实操演示',
    title: '配套界面图示动画 · 文字 + 画面',
  };
}

/**
 * 全部业务参考章节（wiki/pages/*.md）的配套图示动画课映射。
 * 键名为章节 slug（不含 .md 后缀）；每篇均命中 2–4 节最相关真实界面动画课，扩展核心课自动前置呈现。
 */
export const CHAPTER_LESSONS = {
  '00-阅读指引': [
    'tutorial-xiaozhu-ui-copilot',
    'tutorial-order-manual-create',
    'tutorial-company-profile-seals',
    'tutorial-admin-org-accounts-auth',
    'tutorial-tools-mes-mail-search',
  ],
  '10-公司初始化组织与多小组权限': [
    'tutorial-company-profile-seals',
    'tutorial-admin-org-accounts-auth',
    'tutorial-member-handover-account',
    'tutorial-order-approve',
    'tutorial-season-crm',
    'tutorial-dashboard-and-datacenter',
    'tutorial-hr-and-org',
    'tutorial-settings-admin-account',
    'tutorial-platform-admin',
  ],
  '20-我的工作审批与日程': [
    'tutorial-approvals-center',
    'tutorial-manager-inline-handwritten-approve',
    'tutorial-quote-approve',
    'tutorial-order-approve',
    'tutorial-purchase-approve',
    'tutorial-payment-approve',
    'tutorial-calendar',
    'tutorial-notifications',
    'tutorial-team-nudge',
    'tutorial-dashboard-and-datacenter',
    'tutorial-agent-and-mcp',
    'tutorial-tools-mes-mail-search',
  ],
  '30-客户关系智库与供应商管理': [
    'tutorial-crm-customer-create',
    'tutorial-supplier-profile',
    'tutorial-payee-account',
    'tutorial-quote-send',
    'tutorial-purchase-send',
    'tutorial-customer-contacts',
    'tutorial-supplier-rate',
    'tutorial-season-crm',
    'tutorial-season-ops',
    'tutorial-marketing-ops',
  ],
  '40-数字档案产品开发与寻样': [
    'tutorial-product-archive-create',
    'tutorial-product-archive-ops',
    'tutorial-dev-create-sample',
    'tutorial-dev-confirm',
    'tutorial-dev-rounds',
    'tutorial-dev-billing',
    'tutorial-sample-library',
    'tutorial-fabric-sourcing',
  ],
  '41-开发返样与QC评审': [
    'tutorial-dev-create-sample',
    'tutorial-qc-dev-sample-review',
    'tutorial-dev-confirm',
    'tutorial-pps-report',
  ],
  '42-QC抽样来料检验与巡检': [
    'tutorial-iqc-incoming-release',
    'tutorial-qc-bulk-final-inspection',
    'tutorial-qc-patrol-workbench',
    'tutorial-qc-dev-sample-review',
    'tutorial-qc-nok',
  ],
  '45-内部面料发料与点收': [
    'tutorial-internal-fabric-allocate-receive',
    'tutorial-fabric-subcontract-greige-dye',
    'tutorial-order-lines',
    'tutorial-purchase-draft',
    'tutorial-purchase-cmt',
    'tutorial-internal-and-transfer',
  ],
  '46-面料分段委外-坯布送染厂': [
    'tutorial-fabric-subcontract-greige-dye',
    'tutorial-purchase-fabric',
    'tutorial-procurement-receive',
    'tutorial-order-lines',
    'tutorial-purchase-send',
  ],
  '47-库存批次调拨盘点与预留': [
    'tutorial-inventory-stock-transfer-count',
    'tutorial-procurement-receive',
    'tutorial-fabric-subcontract-greige-dye',
    'tutorial-short-close',
    'tutorial-receive-reject',
  ],
  '48-单据生成与发送': [
    'tutorial-shipment-docs-issue',
    'tutorial-sales-shipment-docs-send',
    'tutorial-quote-send',
    'tutorial-purchase-send',
    'tutorial-marketing-ops',
  ],
  '49-邮件与业务往来': [
    'tutorial-email-workspace-ai-extract',
    'tutorial-quote-send',
    'tutorial-purchase-send',
    'tutorial-sales-shipment-docs-send',
    'tutorial-marketing-ops',
    'tutorial-tools-mes-mail-search',
  ],
  '50-报价版本与订单变更': [
    'tutorial-quote-create-submit',
    'tutorial-quote-return-resubmit',
    'tutorial-order-manual-create',
    'tutorial-order-change',
    'tutorial-order-cancel',
    'tutorial-order-excel-import',
    'tutorial-quote-convert',
    'tutorial-order-contract',
    'tutorial-order-overship',
    'tutorial-quote-to-order',
  ],
  '52-产前样送检与确认': [
    'tutorial-pps-send',
    'tutorial-pps-report',
    'tutorial-pps-confirm',
  ],
  '55-开产跟进与完工-SOP': [
    'tutorial-production-sizes',
    'tutorial-production-release',
    'tutorial-production-progress',
    'tutorial-production-complete',
    'tutorial-qc-nok',
  ],
  '60-装箱出运报关与信用证': [
    'tutorial-shipment-handover-submit',
    'tutorial-logistics-shipment-accept-pack',
    'tutorial-logistics-customs-depart',
    'tutorial-lc-present-reconcile',
    'tutorial-order-overship',
  ],
  '65-退料处置与财务核对': [
    'tutorial-no-resupply',
    'tutorial-short-close',
    'tutorial-prepay-refund',
    'tutorial-settlement',
    'tutorial-receive-reject',
    'tutorial-purchase-cancel',
    'tutorial-receive-return',
    'tutorial-internal-and-transfer',
  ],
  '70-采购结算票据与付款': [
    'tutorial-settlement',
    'tutorial-settlement-confirm',
    'tutorial-bill-register',
    'tutorial-balance-pay',
    'tutorial-settlement-return',
    'tutorial-settlement-deduction',
    'tutorial-finance-and-shipment-edges',
  ],
  '71-定价试算与市场参考': [
    'tutorial-fabric-costing-calc',
    'tutorial-quote-create-submit',
    'tutorial-quote-approve',
    'tutorial-quote-return-resubmit',
    'tutorial-quote-send',
    'tutorial-quote-to-order',
    'tutorial-reports-and-costing',
  ],
  '72-财务核销结账与报表': [
    'tutorial-finance-ci-confirm-reconcile',
    'tutorial-domestic-vat-invoice-flow',
    'tutorial-finance-export-rebate-claim',
    'tutorial-finance-fx-period-close',
    'tutorial-reports-and-costing',
    'tutorial-dashboard-and-datacenter',
    'tutorial-finance-and-shipment-edges',
  ],
  '75-风险合规与售后索赔': [
    'tutorial-risk-claim-coordination',
    'tutorial-manager-inline-handwritten-approve',
    'tutorial-no-resupply',
    'tutorial-short-close',
    'tutorial-risk-lifecycle',
    'tutorial-settlement-deduction',
  ],
};

/**
 * 全部 5 篇文字 SOP（wiki/sop/*.md）的配套图示动画课映射。
 * 键名为 SOP 文件名（不含 .md 后缀）。
 */
export const SOP_LESSONS = {
  'signatures-and-seals': [
    'tutorial-manager-inline-handwritten-approve',
    'tutorial-company-profile-seals',
    'tutorial-order-approve',
    'tutorial-payment-approve',
  ],
  'mail-receiving': [
    'tutorial-email-workspace-ai-extract',
    'tutorial-quote-send',
    'tutorial-purchase-send',
    'tutorial-sales-shipment-docs-send',
    'tutorial-tools-mes-mail-search',
  ],
  'platform-ai': [
    'tutorial-xiaozhu-ui-copilot',
    'tutorial-fabric-costing-calc',
    'tutorial-quote-send',
    'tutorial-order-submit',
    'tutorial-agent-and-mcp',
  ],
  'agent-tasks': [
    'tutorial-xiaozhu-ui-copilot',
    'tutorial-order-excel-import',
    'tutorial-purchase-draft',
    'tutorial-settlement',
    'tutorial-agent-and-mcp',
  ],
  'agent-connections': [
    'tutorial-xiaozhu-ui-copilot',
    'tutorial-company-profile-seals',
    'tutorial-order-approve',
    'tutorial-payment-approve',
    'tutorial-agent-and-mcp',
  ],
};

/**
 * 按推荐课程 ID 顺序从当前 catalog.lessons 中解析真实存在的课程行，自动去重与跳过尚未合入的预留 ID。
 */
export function resolveLessonRows(lessonIds, catalogLessons, { limit } = {}) {
  if (!Array.isArray(lessonIds) || !Array.isArray(catalogLessons) || !catalogLessons.length) return [];
  const byId = new Map();
  for (const row of catalogLessons) {
    const id = row?.id || row?.lesson?.id;
    if (id && !byId.has(id)) byId.set(id, row);
  }
  const seen = new Set();
  const resolved = [];
  for (const id of lessonIds) {
    if (seen.has(id)) continue;
    const row = byId.get(id);
    if (!row) continue;
    seen.add(id);
    resolved.push(row);
    if (Number.isInteger(limit) && limit > 0 && resolved.length >= limit) break;
  }
  return resolved;
}

/** 获取指定岗位的交接流程链与已解析的剧场/画廊课程行。 */
export function getRoleVisualData(roleKey, catalogLessons = [], { showcaseLimit } = {}) {
  const config = ROLE_VISUAL_CONFIG[roleKey];
  if (!config) return { flow: null, showcaseLessons: [], galleryLessons: [] };
  const galleryLessons = resolveLessonRows(config.lessons, catalogLessons);
  const cap = Number.isInteger(showcaseLimit) && showcaseLimit > 0 ? showcaseLimit : (config.showcaseLimit || 4);
  return {
    flow: config.flow,
    showcaseLessons: galleryLessons.slice(0, cap),
    galleryLessons,
  };
}

/** 获取指定业务参考章节（slug）的配套动画课行（默认最多 4 节，保证 tab 清晰易切换）。 */
export function getChapterLessonRows(slug, catalogLessons = [], { limit = 4 } = {}) {
  return resolveLessonRows(CHAPTER_LESSONS[slug] || [], catalogLessons, { limit });
}

/** 获取指定文字 SOP（name）的配套动画课行（默认最多 4 节）。 */
export function getSopLessonRows(sopName, catalogLessons = [], { limit = 4 } = {}) {
  return resolveLessonRows(SOP_LESSONS[sopName] || [], catalogLessons, { limit });
}
