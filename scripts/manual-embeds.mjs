/**
 * 员工使用手册全站「文字 + 图示动画」声明式映射与 6 大岗位交接图配置。
 *
 * 设计要点：
 * - 统一声明 6 大岗位实战主页、全部业务参考章节（wiki/pages/*.md）与全部文字 SOP（wiki/sop/*.md）的配套图示动画课；
 * - 预先排入即将合入的新课 ID，解析时按当前 catalog 中真实存在的课程自动过滤与去重：
 *   既保证当前 35 课条件下全站 0 篇纯文字死墙，又在新课合入后自动 100% 激活优先展示；
 * - 岗位交接链（上游 → 本岗位核心闭环 → 下游）全部使用标准中文业务术语，不出现内部权限码或真实客户/工厂名。
 */

/** 预留即将合入的新互动图示动画课 ID（合入对应课程 JSON 与采集帧后自动激活）。 */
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
 * 6 大核心岗位的可视化上下游交接链与推荐图示动画课清单。
 * roleKey 用于在岗位实战主页生成站内跳转芯片（#role-<roleKey>）。
 */
export const ROLE_VISUAL_CONFIG = {
  sales: {
    flow: {
      upstream: [
        { roleKey: 'admin', role: '总经理与管理员', note: '分配小组客户范围与核价标准' },
        { roleKey: 'production_qc', role: '生产与 QC', note: '反馈开发返样与产前样评审结论' },
        { roleKey: 'finance', role: '财务与会计', note: '同步客户定金与货款到账归属' },
      ],
      current: {
        role: '业务员',
        headline: '客户建档 · 核价报价 · 接单履约',
        actions: ['建档与开发确认', '核算发送正式报价', '报价转单与提审', '盯紧产前样与回款'],
      },
      downstream: [
        { roleKey: 'admin', role: '总经理与管理员', note: '审批报价单与主订单合同' },
        { roleKey: 'procurement', role: '采购与跟单', note: '承接已批订单下达采购与委外' },
        { roleKey: 'logistics', role: '船务与单证', note: '移交可出运数量与单证要求' },
        { roleKey: 'finance', role: '财务与会计', note: '同步付款水单与开票核销依据' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-crm-customer-create',
      'tutorial-fabric-costing-calc',
      'tutorial-quote-send',
      'tutorial-quote-accept',
      'tutorial-dev-confirm',
      'tutorial-quote-convert',
      'tutorial-order-excel-import',
      'tutorial-order-contract',
      'tutorial-order-lines',
      'tutorial-order-submit',
      'tutorial-order-handoff',
      'tutorial-production-sizes',
      'tutorial-pps-confirm',
    ],
  },
  procurement: {
    flow: {
      upstream: [
        { roleKey: 'sales', role: '业务员', note: '移交已批订单与条目履约模式' },
        { roleKey: 'production_qc', role: '生产与 QC', note: '提供来料与大货检验结论及扣款依据' },
        { roleKey: 'finance', role: '财务与会计', note: '登记供应商账户、预付计划与实付水单' },
      ],
      current: {
        role: '采购与跟单',
        headline: '合同起草 · 委外发料 · 对账请款',
        actions: ['起草提审采购合同', '发出合同并登记确认', '跟进发料与入库结算', '申请预付余款与结案'],
      },
      downstream: [
        { roleKey: 'admin', role: '总经理与管理员', note: '审批采购合同与付款申请' },
        { roleKey: 'production_qc', role: '生产与 QC', note: '面料到位与送检产前样进入开产' },
        { roleKey: 'finance', role: '财务与会计', note: '移交结算单、请款申请与短交结案' },
        { roleKey: 'logistics', role: '船务与单证', note: '同步成品入库批次与可出运时间' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-purchase-draft',
      'tutorial-purchase-submit',
      'tutorial-purchase-send',
      'tutorial-prepay-request',
      'tutorial-settlement',
      'tutorial-balance-request',
      'tutorial-no-resupply',
      'tutorial-short-close',
    ],
  },
  production_qc: {
    flow: {
      upstream: [
        { roleKey: 'sales', role: '业务员', note: '提供工艺要求、生产尺码与客户确认' },
        { roleKey: 'procurement', role: '采购与跟单', note: '同步物料到货入库与工厂排产计划' },
      ],
      current: {
        role: '生产与 QC',
        headline: '样品评审 · 开产放行 · 巡检完工',
        actions: ['产前样送检与评审', '核验条件放行生产', '跟进裁剪缝制与巡检', '尾查合格登记完工'],
      },
      downstream: [
        { roleKey: 'sales', role: '业务员', note: '回传样品评审报告与大货交期预警' },
        { roleKey: 'procurement', role: '采购与跟单', note: '反馈不良退料与工厂结算扣款依据' },
        { roleKey: 'logistics', role: '船务与单证', note: '移交尾查合格的最终完工可出运批次' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-qc-patrol-workbench',
      'tutorial-pps-send',
      'tutorial-pps-report',
      'tutorial-pps-confirm',
      'tutorial-production-sizes',
      'tutorial-production-release',
      'tutorial-production-progress',
      'tutorial-production-complete',
    ],
  },
  logistics: {
    flow: {
      upstream: [
        { roleKey: 'sales', role: '业务员', note: '订单交接后勤，明确目的港与单证要求' },
        { roleKey: 'production_qc', role: '生产与 QC', note: '大货尾查合格并登记最终完工明细' },
        { roleKey: 'procurement', role: '采购与跟单', note: '同步成品入库批次、箱数与就绪日期' },
      ],
      current: {
        role: '船务与单证',
        headline: '出运计划 · 订舱装柜 · 报关制单',
        actions: ['汇总编排出运计划', '安排订舱与分批装柜', '核对报关单与装箱单', '签发单据用印与交单'],
      },
      downstream: [
        { roleKey: 'sales', role: '业务员', note: '回传提单副本与全套客户清关单据' },
        { roleKey: 'finance', role: '财务与会计', note: '移交报关单、出运发票与信用证交单资料' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-shipping-plan-create',
      'tutorial-shipment-docs-issue',
      'tutorial-order-handoff',
      'tutorial-production-complete',
      'tutorial-order-lines',
    ],
  },
  finance: {
    flow: {
      upstream: [
        { roleKey: 'sales', role: '业务员', note: '提供客户付款水单、收款条款与变更单' },
        { roleKey: 'procurement', role: '采购与跟单', note: '提交结算单、请款申请与短交结案' },
        { roleKey: 'logistics', role: '船务与单证', note: '移交报关单、商业发票与信用证交单' },
      ],
      current: {
        role: '财务与会计',
        headline: '收款核销 · 审结登票 · 打款结账',
        actions: ['认领定金与客户回款', '复核结算并登记票据', '办理预付余款与退款', '退税结汇与月末结账'],
      },
      downstream: [
        { roleKey: 'sales', role: '业务员', note: '确认定金与尾款到账解锁开产放货' },
        { roleKey: 'procurement', role: '采购与跟单', note: '回传预付计划建档与实付打款凭证' },
        { roleKey: 'admin', role: '总经理与管理员', note: '输出经营报表、资金计划与结账汇报' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-finance-receipt-voucher',
      'tutorial-deposit-link',
      'tutorial-payee-account',
      'tutorial-payment-plan',
      'tutorial-prepay-pay',
      'tutorial-settlement-confirm',
      'tutorial-bill-register',
      'tutorial-balance-pay',
      'tutorial-prepay-refund',
    ],
  },
  admin: {
    flow: {
      upstream: [
        { roleKey: 'sales', role: '业务员', note: '提交正式报价与订单主单审批' },
        { roleKey: 'procurement', role: '采购与跟单', note: '提交采购合同与供应商付款申请' },
        { roleKey: 'finance', role: '财务与会计', note: '汇报月度报表、退税进度与异常往来' },
      ],
      current: {
        role: '总经理与管理员',
        headline: '建厂授权 · 审批放行 · 看板治理',
        actions: ['维护组织小组与印章', '集中审批报价与订单', '审批放行采购与付款', '巡检经营看板与 AI 权限'],
      },
      downstream: [
        { roleKey: 'sales', role: '业务员', note: '审批通过后发送客户或下推履约' },
        { roleKey: 'procurement', role: '采购与跟单', note: '放行采购合同与委外发料执行' },
        { roleKey: 'finance', role: '财务与会计', note: '放行大额付款申请与资金拨付依据' },
      ],
    },
    showcaseLimit: 4,
    lessons: [
      'tutorial-company-profile-seals',
      'tutorial-xiaozhu-ui-copilot',
      'tutorial-quote-approve',
      'tutorial-order-approve',
      'tutorial-purchase-approve',
      'tutorial-payment-approve',
    ],
  },
};

/**
 * 全部业务参考章节（wiki/pages/*.md）的配套图示动画课映射。
 * 键名为章节 slug（不含 .md 后缀）；每篇在现有 35 课下均至少命中 2–4 节最相关真实界面动画课，
 * 并优先预留即将合入的新课 ID，合入后自动前置呈现。
 */
export const CHAPTER_LESSONS = {
  '00-阅读指引': [
    'tutorial-xiaozhu-ui-copilot',
    'tutorial-company-profile-seals',
    'tutorial-quote-send',
    'tutorial-order-submit',
  ],
  '10-公司初始化组织与多小组权限': [
    'tutorial-company-profile-seals',
    'tutorial-quote-approve',
    'tutorial-order-approve',
    'tutorial-payment-approve',
  ],
  '20-我的工作审批与日程': [
    'tutorial-quote-approve',
    'tutorial-order-approve',
    'tutorial-purchase-approve',
    'tutorial-payment-approve',
  ],
  '30-客户关系智库与供应商管理': [
    'tutorial-crm-customer-create',
    'tutorial-payee-account',
    'tutorial-quote-send',
    'tutorial-purchase-send',
  ],
  '40-数字档案产品开发与寻样': [
    'tutorial-dev-confirm',
    'tutorial-quote-send',
    'tutorial-pps-send',
  ],
  '41-开发返样与QC评审': [
    'tutorial-dev-confirm',
    'tutorial-pps-send',
    'tutorial-pps-report',
    'tutorial-pps-confirm',
  ],
  '42-QC抽样来料检验与巡检': [
    'tutorial-qc-patrol-workbench',
    'tutorial-pps-report',
    'tutorial-production-release',
    'tutorial-production-complete',
  ],
  '45-内部面料发料与点收': [
    'tutorial-order-lines',
    'tutorial-purchase-draft',
    'tutorial-production-release',
  ],
  '46-面料分段委外-坯布送染厂': [
    'tutorial-order-lines',
    'tutorial-purchase-draft',
    'tutorial-purchase-submit',
    'tutorial-purchase-send',
  ],
  '47-库存批次调拨盘点与预留': [
    'tutorial-order-lines',
    'tutorial-production-complete',
    'tutorial-settlement',
    'tutorial-short-close',
  ],
  '48-单据生成与发送': [
    'tutorial-shipment-docs-issue',
    'tutorial-quote-send',
    'tutorial-purchase-send',
    'tutorial-order-contract',
  ],
  '49-邮件与业务往来': [
    'tutorial-quote-send',
    'tutorial-purchase-send',
    'tutorial-quote-accept',
  ],
  '50-报价版本与订单变更': [
    'tutorial-order-excel-import',
    'tutorial-quote-convert',
    'tutorial-order-contract',
    'tutorial-order-lines',
    'tutorial-order-submit',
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
  ],
  '60-装箱出运报关与信用证': [
    'tutorial-shipping-plan-create',
    'tutorial-shipment-docs-issue',
    'tutorial-order-handoff',
    'tutorial-production-complete',
  ],
  '65-退料处置与财务核对': [
    'tutorial-no-resupply',
    'tutorial-short-close',
    'tutorial-prepay-refund',
    'tutorial-settlement',
  ],
  '70-采购结算票据与付款': [
    'tutorial-settlement',
    'tutorial-settlement-confirm',
    'tutorial-bill-register',
    'tutorial-balance-pay',
  ],
  '71-定价试算与市场参考': [
    'tutorial-fabric-costing-calc',
    'tutorial-quote-approve',
    'tutorial-quote-send',
    'tutorial-quote-convert',
  ],
  '72-财务核销结账与报表': [
    'tutorial-finance-receipt-voucher',
    'tutorial-deposit-link',
    'tutorial-prepay-pay',
    'tutorial-balance-pay',
    'tutorial-prepay-refund',
  ],
  '75-风险合规与售后索赔': [
    'tutorial-no-resupply',
    'tutorial-short-close',
    'tutorial-prepay-refund',
    'tutorial-order-approve',
  ],
};

/**
 * 全部 5 篇文字 SOP（wiki/sop/*.md）的配套图示动画课映射。
 * 键名为 SOP 文件名（不含 .md 后缀）。
 */
export const SOP_LESSONS = {
  'signatures-and-seals': [
    'tutorial-company-profile-seals',
    'tutorial-quote-approve',
    'tutorial-order-approve',
    'tutorial-purchase-approve',
    'tutorial-payment-approve',
  ],
  'mail-receiving': [
    'tutorial-quote-send',
    'tutorial-purchase-send',
    'tutorial-quote-accept',
  ],
  'platform-ai': [
    'tutorial-xiaozhu-ui-copilot',
    'tutorial-fabric-costing-calc',
    'tutorial-quote-send',
    'tutorial-order-submit',
  ],
  'agent-tasks': [
    'tutorial-xiaozhu-ui-copilot',
    'tutorial-order-excel-import',
    'tutorial-purchase-draft',
    'tutorial-settlement',
  ],
  'agent-connections': [
    'tutorial-xiaozhu-ui-copilot',
    'tutorial-company-profile-seals',
    'tutorial-order-approve',
    'tutorial-payment-approve',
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
