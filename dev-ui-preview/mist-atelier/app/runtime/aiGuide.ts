import React from 'react';
import {
  AiGuideOverlay,
  isGuideElementVisible,
  type AiGuideStep,
} from '../../../../components/mist/AiGuideOverlay';
import { ui, uiText } from '../../../../services/interfaceLanguage';

export const MAX_GUIDE_TARGETS = 40;
export const MAX_GUIDE_STEPS = 6;
export const GUIDE_TARGET_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
export const DISALLOWED_GUIDE_TARGET_RE = /(?:^|\.)(?:manual|empty-manual|ask|assistant|help)(?:$|\.)/i;
const GUIDE_VIEW_RE = /^[a-z0-9/_-]{1,60}$/i;
const CROSS_PAGE_WAIT_MS = 2500;

export type GuideTargetKind = 'button' | 'tab' | 'input' | 'link' | 'section';

export type GuideTargetDescriptor = {
  key: string;
  label: string;
  kind: GuideTargetKind;
  active?: boolean;
  disabled?: boolean;
  disabledReason?: string;
};

export type ActiveAiGuide = {
  steps: AiGuideStep[];
  activeIndex: number;
  /** 跨页自动续接时展示的上下文横幅文案（如「已进入「新建订单」· 继续引导」）。 */
  contextBanner?: string;
  /** 切页后等待新页面懒加载锚点挂载的过渡标记。 */
  awaitingViewMount?: boolean;
};

export type AiGuideContextValue = {
  activeGuide: ActiveAiGuide | null;
  startGuide: (steps: readonly AiGuideStep[]) => boolean;
  startLocalPageGuide: (view: string) => boolean;
  stopGuide: () => void;
  setStepIndex: (index: number) => void;
};

const ALLOWED_KINDS = new Set<GuideTargetKind>(['button', 'tab', 'input', 'link', 'section']);

const ALLOWED_BUSINESS_GUIDE_KEYS = new Set(['order-source.manual']);

/** 判定锚点键是否属于被禁用的元入口（使用手册 / 问小竹 / 帮助等，严禁套娃引导）。 */
export function isDisallowedGuideTarget(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (!normalized || ALLOWED_BUSINESS_GUIDE_KEYS.has(normalized)) return false;
  return DISALLOWED_GUIDE_TARGET_RE.test(normalized);
}

function collapseText(raw: string | null | undefined, maxLen: number): string {
  const cleaned = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function inferTargetKind(el: HTMLElement): GuideTargetKind {
  const explicit = el.dataset.aiGuideKind as GuideTargetKind | undefined;
  if (explicit && ALLOWED_KINDS.has(explicit)) return explicit;
  const role = el.getAttribute('role');
  if (role === 'tab') return 'tab';
  const tag = el.tagName.toLowerCase();
  if (tag === 'button' || role === 'button') return 'button';
  if (tag === 'a' || role === 'link') return 'link';
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || role === 'combobox' || role === 'searchbox') {
    return 'input';
  }
  if (el.querySelector('input, textarea, select')) return 'input';
  return 'section';
}

function readActiveState(el: HTMLElement): boolean {
  return (
    el.getAttribute('aria-selected') === 'true'
    || el.getAttribute('aria-pressed') === 'true'
    || el.getAttribute('data-active') === 'true'
  );
}

function readDisabledState(el: HTMLElement): { disabled?: boolean; disabledReason?: string } {
  const disabled =
    (el as HTMLButtonElement).disabled === true
    || el.getAttribute('aria-disabled') === 'true'
    || el.hasAttribute('data-disabled');
  if (!disabled) return {};
  const reason = collapseText(
    el.dataset.aiGuideDisabledReason
      || el.getAttribute('title')
      || el.getAttribute('aria-description')
      || '',
    100,
  );
  return reason ? { disabled: true, disabledReason: reason } : { disabled: true };
}

/**
 * 扫描当前可见的 [data-ai-guide] 业务控件元素（默认在 .mist-root 内）。
 * 仅返回宽高 > 0、未隐藏且非元入口（排除 *.manual / *.ask 等）的真实 DOM，天然继承页面权限裁剪，上限 40 项。
 */
export function scanVisibleGuideTargets(root?: ParentNode | null): GuideTargetDescriptor[] {
  if (typeof document === 'undefined') return [];
  const scope: ParentNode = root ?? document.querySelector('.mist-root') ?? document;
  const rootEl = scope instanceof HTMLElement ? scope : null;
  const nodes = scope.querySelectorAll<HTMLElement>('[data-ai-guide]');
  const seen = new Set<string>();
  const results: GuideTargetDescriptor[] = [];

  for (const node of nodes) {
    if (results.length >= MAX_GUIDE_TARGETS) break;
    const key = (node.dataset.aiGuide ?? '').trim();
    if (!key || seen.has(key) || !GUIDE_TARGET_KEY_RE.test(key) || isDisallowedGuideTarget(key)) continue;
    if (!isGuideElementVisible(node, rootEl ?? document)) continue;

    seen.add(key);
    const label = collapseText(
      node.dataset.aiGuideLabel
        || node.getAttribute('aria-label')
        || node.textContent
        || node.getAttribute('title')
        || key,
      48,
    ) || key;
    const kind = inferTargetKind(node);
    const active = readActiveState(node);
    const disabledMeta = readDisabledState(node);

    results.push({
      key,
      label,
      kind,
      ...(active ? { active: true } : {}),
      ...disabledMeta,
    });
  }
  return results;
}

type LocalGuidePreset = {
  keys: readonly string[];
  title: string;
  tip: string;
  /** 是否为板块/页签切换项：若当前已处于 active 状态则跳过，且整体排在业务主动作之后。 */
  isTab?: boolean;
};

const PAGE_GUIDE_PRESETS: Readonly<Record<string, readonly LocalGuidePreset[]>> = {
  home: [
    { keys: ['home.focus', 'home.focus-action'], title: '先处理今日焦点', tip: '优先跟进到期订单、紧急预警与待办事项。' },
    { keys: ['home.approvals'], title: '查看待办审批', tip: '进入审批列表核对单据并直接签批放行。' },
    { keys: ['home.new-todo'], title: '快速记一条待办', tip: '把临时跟进事项记入日程，防止遗漏交期。' },
    { keys: ['home.new-dev'], title: '发起新开发寻样', tip: '客户有新需求时，从这里一键建档打样。' },
    { keys: ['home.range'], title: '切换时间范围', tip: '按今日或本周查看待办与提醒节奏。' },
  ],
  orders: [
    { keys: ['orders.create'], title: '新建销售订单', tip: '手工录入客户 PO、贸易方式与订单明细。' },
    { keys: ['orders.bulk-import', 'orders.import'], title: '批量导入订单', tip: '下载模板填好后上传，一键批量建草稿单。' },
    { keys: ['orders.search'], title: '按单号或客户检索', tip: '输入订单号、PO 号或客户名快速定位。' },
    { keys: ['orders.status-filter'], title: '按状态筛选订单', tip: '快速过滤草稿、审批中或履约中的订单。' },
    { keys: ['orders.export'], title: '导出订单台账', tip: '将当前筛选范围内的订单导出核对。' },
    { keys: ['orders.tab.garment'], title: '切换成衣订单', tip: '集中查看成衣板块订单进度与交期状态。', isTab: true },
    { keys: ['orders.tab.fabric'], title: '切换面料订单', tip: '集中查看面料板块订单与坯布/成品履约。', isTab: true },
  ],
  'orders/new': [
    { keys: ['order-create.customer', 'orders-new.customer'], title: '先选定签约客户', tip: '选定客户后自动带出默认币种与结算条件。' },
    { keys: ['order-create.trade-scope', 'orders-new.trade-scope'], title: '确认内外销范围', tip: '内销自动走 CNY 轻路径，外贸保留报关退税。' },
    { keys: ['order-create.add-line', 'orders-new.lines'], title: '添加订单明细行', tip: '填写款号/品名、数量、单价及独立条目交期。' },
    { keys: ['order-create.next', 'orders-new.submit'], title: '进入下一步或保存', tip: '核对总金额无误后推进下一步并生成草稿。' },
    { keys: ['order-create.steps'], title: '按步骤完成建单', tip: '依次确认客户信息、条目明细与交付条款。' },
  ],
  'orders/detail': [
    { keys: ['order-detail.approval', 'order-detail.approval-bar', 'order-detail.submit-approval'], title: '提交或原地审批', tip: '上传 PO 或关联确认邮件后提审，或原地签批。' },
    { keys: ['order-detail.next-actions'], title: '按推荐推进下一步', tip: '根据当前履约阶段一键直达对应下游动作。' },
    { keys: ['order-detail.procurement'], title: '下达采购与委外', tip: '订单批准后直接建直采单或委外加工合同。' },
    { keys: ['order-detail.shipment'], title: '安排出运计划', tip: '大货就绪前可先排期，完工后发起正式出运。' },
    { keys: ['order-detail.docs'], title: '核对单据与依据', tip: '集中查阅合同附件、确认邮件与对外单证。' },
  ],
  procurement: [
    { keys: ['procurement.create'], title: '新建采购合同', tip: '关联销售订单条目，填写供应商、交期与单价。' },
    { keys: ['procurement.batch-create'], title: '批量创建采购单', tip: '按同一订单多条明细一次批量生成采购草稿。' },
    { keys: ['procurement.tab.purchase'], title: '管理采购订单', tip: '查看并跟进面料/成品采购合同及收货进度。', isTab: true },
    { keys: ['procurement.tab.processing'], title: '管理委外加工', tip: '跟进染整或成衣加工合同、发料与损耗核算。', isTab: true },
    { keys: ['procurement.tab.rfq'], title: '向供应商询价', tip: '发起并对比多家供应商报价后择优下单。', isTab: true },
  ],
  'production-board': [
    { keys: ['production.release'], title: '办理开产放行', tip: '确认尺码与产前样齐备后点此放行开产。' },
    { keys: ['production.board'], title: '查看生产看板', tip: '点击卡片登记尺码、产前样并推进相邻工序。' },
    { keys: ['production.tab.garment'], title: '成衣生产进度', tip: '按裁剪、车缝、包装与终期 QC 阶段跟进。', isTab: true },
    { keys: ['production.tab.fabric'], title: '面料生产跟进', tip: '查看染整与委外加工分支的投料与回交。', isTab: true },
  ],
  'qc-workbench': [
    { keys: ['qc.claim'], title: '领取检验任务', tip: '先领单锁定任务归属，再按标准开展检验。' },
    { keys: ['qc.submit-report'], title: '提交检验报告', tip: '录入抽样结果与放行结论，自动回写履约状态。' },
    { keys: ['qc.create-patrol'], title: '发起巡检记录', tip: '大货生产途中随时登记现场巡检与异常留痕。' },
    { keys: ['qc.tab.pending'], title: '查看待检任务', tip: '集中筛选待领单的来料、产前样与尾期检验。', isTab: true },
  ],
  shipments: [
    { keys: ['shipment-detail.ci'], title: '原地签发商业发票', tip: '生成并预览 CI，加盖电子公章后一键签发。' },
    { keys: ['shipment-detail.pl'], title: '原地签发装箱单', tip: '核对箱单或码单明细，原地签发加盖公章 PL。' },
    { keys: ['shipment-detail.customs'], title: '一键建报关草稿', tip: '外贸批次直达外贸报关页完成归类与放行。' },
    { keys: ['shipment-detail.depart'], title: '登记实际离港', tip: '完成单证准备与放行后登记离港更新状态。' },
    { keys: ['shipping-plans.create'], title: '新建出运计划', tip: '大货在产即可先建排期，FOB 目的港可暂空。' },
    { keys: ['shipping-plans.convert'], title: '一键转正式出运', tip: '排期就绪后直接转为正式出运单（SHP）。' },
    { keys: ['shipments.create'], title: '直接新建正式出运', tip: '选择待出运订单条目与货源路径发起批次。' },
    { keys: ['shipments.tab.plans'], title: '先看货运出运计划', tip: '跨多张 PO 提前编排船期，实时查看待发余量。', isTab: true },
    { keys: ['shipments.tab.list'], title: '进入正式出运列表', tip: '查看全部在途、准备中与已离港的出运批次。', isTab: true },
  ],
  pricing: [
    { keys: ['pricing.fabric.calc-apply'], title: '算价并带入试算', tip: '将核定含税出厂价一键带入外币退税定价。' },
    { keys: ['pricing.save'], title: '保存定价方案', tip: '将试算结果存为方案，方便后续报价单引用。' },
    { keys: ['pricing.fabric.import-materials'], title: '批量导入原料价', tip: '下载模板一键批量更新常用原料含税参考价。' },
    { keys: ['pricing.fabric.new-standard'], title: '新建工厂核价标准', tip: '按供应商配置纱支工费、颜色米数与后整理。' },
    { keys: ['pricing.tab.fabric-cost'], title: '进入面料工艺核价', tip: '按克重、纤维配比与阶梯工费实时核算成本。', isTab: true },
    { keys: ['pricing.tab.fabric-standards'], title: '维护核价标准表', tip: '管理本公司私密原料参考价与工厂工艺阶梯。', isTab: true },
    { keys: ['pricing.tab.calculator'], title: '外币退税定价试算', tip: '模拟汇率、退税率与毛利，快速算出对外报价。', isTab: true },
  ],
  'payment-vouchers': [
    { keys: ['finance.register-receipt'], title: '登记客户到账', tip: '录入单笔收款水单，自动匹配同币种公司账户。' },
    { keys: ['finance.import-bank'], title: '批量导入银行流水', tip: '上传标准 CSV 流水表，快速批量入账待核销。' },
    { keys: ['finance.reconcile-confirm'], title: '核销到账与发票', tip: '将收款流水核销至商业发票或关联订单定金。' },
    { keys: ['finance.register-payment'], title: '登记供应商付款', tip: '付款申请双签通过后登记实付并生成凭证。' },
    { keys: ['finance.voucher-export'], title: '导出会计凭证', tip: '按期间汇总并导出标准凭证用于财务归档。' },
  ],
};

const MODAL_GUIDE_PRESETS: readonly LocalGuidePreset[] = [
  { keys: ['order-source.manual'], title: '手工新建订单', tip: '进入建单向导，逐项填写客户与订单明细。' },
  { keys: ['order-source.quotation'], title: '从报价转单', tip: '挑选客户已接受的报价，一键生成订单草稿。' },
  { keys: ['order-import.template'], title: '下载标准模板', tip: '先下载标准表格模板，按列填好订单明细。' },
  { keys: ['order-import.upload'], title: '上传订单明细表', tip: '点击或拖入填好的 .xlsx / .csv 文件校验。' },
  { keys: ['order-import.submit'], title: '开始导入订单', tip: '确认无校验错误后点击，一键生成草稿订单。' },
];

const GUIDE_VIEW_LABELS: Readonly<Record<string, string>> = {
  home: '我的工作',
  orders: '订单管理',
  'orders/new': '新建订单',
  'orders/detail': '订单详情',
  procurement: '采购与委外',
  'production-board': '生产看板',
  'qc-workbench': '品控工作台',
  shipments: '出运与单证',
  pricing: '核价与定价',
  'payment-vouchers': '财务与凭证',
  approvals: '审批与放行',
  quotations: '报价管理',
  development: '开发与寻样',
  customs: '外贸报关',
  crm: '客户与商机',
};

export function normalizeGuideView(view: string): string {
  const cleaned = view.trim().toLowerCase();
  if (!cleaned || cleaned === 'cockpit' || cleaned === 'home') return 'home';
  if (cleaned === 'orders/new' || cleaned === 'orders/create' || cleaned === 'order-create') return 'orders/new';
  if (cleaned === 'orders/detail' || cleaned.startsWith('orders/')) return 'orders/detail';
  if (cleaned === 'orders') return 'orders';
  if (cleaned === 'procurement') return 'procurement';
  if (cleaned === 'production' || cleaned === 'production-board') return 'production-board';
  if (cleaned === 'qc' || cleaned === 'qc-workbench') return 'qc-workbench';
  if (cleaned === 'shipments' || cleaned === 'shipping-plans') return 'shipments';
  if (cleaned === 'pricing' || cleaned === 'fabric-costing') return 'pricing';
  if (cleaned === 'finance' || cleaned === 'payment-vouchers') return 'payment-vouchers';
  if (cleaned === 'assistant' || cleaned.startsWith('assistant/')) return 'assistant';
  return cleaned;
}

function resolveGuidePageLabel(view: string, explicitLabel?: string): string {
  const trimmed = (explicitLabel ?? '').trim();
  if (trimmed) return trimmed;
  const normalized = normalizeGuideView(view);
  return GUIDE_VIEW_LABELS[normalized] ?? '';
}

function buildStepTip(baseTip: string, target: GuideTargetDescriptor): string {
  if (target.disabled && target.disabledReason) {
    return collapseText(target.disabledReason, 36);
  }
  return uiText(baseTip);
}

/**
 * 为高频核心页面构建本地确定性引导步骤（只选当前真实可见的业务 targets）：
 * 1) 彻底屏蔽任何 *.manual / *.ask 等套娃元入口；
 * 2) 感知已激活 Tab（active: true），优先聚焦当前板块的核心业务动作，跳过已选中的当前页签；
 * 3) 出运页按当前子态（详情单证 vs 计划 vs 正式列表）精准编排，避免关键动作被 MAX_GUIDE_STEPS 截断。
 */
export function buildLocalPageGuideSteps(
  view: string,
  targets: readonly GuideTargetDescriptor[],
): AiGuideStep[] {
  const businessTargets = targets.filter(t => t && GUIDE_TARGET_KEY_RE.test(t.key) && !isDisallowedGuideTarget(t.key));
  if (!businessTargets.length) return [];

  const byKey = new Map<string, GuideTargetDescriptor>();
  for (const target of businessTargets) {
    if (!byKey.has(target.key)) byKey.set(target.key, target);
  }

  const normalized = normalizeGuideView(view);
  const rawPresets = [...MODAL_GUIDE_PRESETS, ...(PAGE_GUIDE_PRESETS[normalized] ?? [])];
  const steps: AiGuideStep[] = [];
  const used = new Set<string>();
  const deferredActiveTabs: Array<{ preset: LocalGuidePreset; matched: GuideTargetDescriptor }> = [];

  for (const preset of rawPresets) {
    if (steps.length >= MAX_GUIDE_STEPS) break;
    const matched = preset.keys.map(k => byKey.get(k)).find(Boolean);
    if (!matched || used.has(matched.key)) continue;
    const isActiveTab = Boolean(matched.active && (preset.isTab || matched.kind === 'tab'));
    if (isActiveTab) {
      deferredActiveTabs.push({ preset, matched });
      continue;
    }
    used.add(matched.key);
    steps.push({
      target: matched.key,
      title: uiText(preset.title),
      tip: buildStepTip(preset.tip, matched),
    });
  }

  if (steps.length > 0) return steps;

  // 若页面只有已激活页签本身匹配预设且无其他动作，回退使用已匹配项
  for (const item of deferredActiveTabs) {
    if (steps.length >= MAX_GUIDE_STEPS) break;
    if (used.has(item.matched.key)) continue;
    used.add(item.matched.key);
    steps.push({
      target: item.matched.key,
      title: uiText(item.preset.title),
      tip: buildStepTip(item.preset.tip, item.matched),
    });
  }
  if (steps.length > 0) return steps;

  // 通用兜底：页面暂无预设匹配时，优先非禁用业务动作，再放非激活页签，跳过已激活页签
  const ordered = [
    ...businessTargets.filter(t => !t.disabled && t.kind !== 'tab'),
    ...businessTargets.filter(t => !t.disabled && t.kind === 'tab' && !t.active),
    ...businessTargets.filter(t => t.disabled),
    ...businessTargets.filter(t => !t.disabled && t.kind === 'tab' && t.active),
  ];
  for (const target of ordered) {
    if (steps.length >= 4) break;
    if (used.has(target.key)) continue;
    used.add(target.key);
    const title = collapseText(target.label, 14) || target.key;
    const defaultTip = target.kind === 'tab'
      ? uiText('点击切换此视图标签，查看对应业务数据。')
      : target.kind === 'input'
        ? uiText('在此输入关键词或内容，快速筛选定位。')
        : uiText('点击此处执行该操作，完成后将自动进入下一步。');
    steps.push({
      target: target.key,
      title,
      tip: buildStepTip(defaultTip, target),
    });
  }

  return steps;
}

function sanitizeSteps(steps: readonly AiGuideStep[]): AiGuideStep[] {
  const seen = new Set<string>();
  const clean: AiGuideStep[] = [];
  for (const step of steps) {
    if (clean.length >= MAX_GUIDE_STEPS) break;
    const target = typeof step?.target === 'string' ? step.target.trim() : '';
    const title = collapseText(step?.title, 24);
    const tip = collapseText(step?.tip, 60);
    if (!target || !GUIDE_TARGET_KEY_RE.test(target) || isDisallowedGuideTarget(target) || seen.has(target) || !title || !tip) {
      continue;
    }
    seen.add(target);
    const rawView = typeof step.view === 'string' ? step.view.trim() : '';
    clean.push({
      target,
      title,
      tip,
      ...(rawView && GUIDE_VIEW_RE.test(rawView) ? { view: rawView } : {}),
      ...(step.inModal ? { inModal: true } : {}),
    });
  }
  return clean;
}

const NOOP_GUIDE_CONTEXT: AiGuideContextValue = {
  activeGuide: null,
  startGuide: () => false,
  startLocalPageGuide: () => false,
  stopGuide: () => {},
  setStepIndex: () => {},
};

const AiGuideContext = React.createContext<AiGuideContextValue>(NOOP_GUIDE_CONTEXT);

export type AiGuideProviderProps = {
  children: React.ReactNode;
  /** 兼容旧重置键；当未传 scopeKey 时，该键变化会重置清零引导。 */
  resetKey?: string;
  /** 账号/租户作用域隔离键；仅该键变化时清零引导，currentView 变化绝不销毁引导。 */
  scopeKey?: string;
  /** 当前业务视图标识（如 orders / orders/new / orders/detail），用于跨页连续引导自动续接。 */
  currentView?: string;
  /** 当前页面显示名称（如「新建订单」），用于跨页续接浮卡头部标注。 */
  pageLabel?: string;
  /** 是否在 Provider 内自动挂载 AiGuideOverlay，默认 true。 */
  renderOverlay?: boolean;
};

export function AiGuideProvider({
  children,
  resetKey,
  scopeKey,
  currentView,
  pageLabel,
  renderOverlay = true,
}: AiGuideProviderProps) {
  const [activeGuide, setActiveGuide] = React.useState<ActiveAiGuide | null>(null);
  const activeGuideRef = React.useRef<ActiveAiGuide | null>(null);
  activeGuideRef.current = activeGuide;

  const effectiveScopeKey = scopeKey !== undefined ? scopeKey : resetKey;
  const prevScopeKeyRef = React.useRef(effectiveScopeKey);
  const prevViewRef = React.useRef(currentView);
  const pageLabelRef = React.useRef(pageLabel);
  pageLabelRef.current = pageLabel;

  // 仅当账号/公司作用域（scopeKey 或兼容 resetKey）变化时重置清零；路由 currentView 变化绝不销毁引导
  React.useEffect(() => {
    if (prevScopeKeyRef.current === effectiveScopeKey) return;
    prevScopeKeyRef.current = effectiveScopeKey;
    setActiveGuide(null);
  }, [effectiveScopeKey]);

  // 跨页连贯引导：当 activeGuide 激活且 currentView 切换到新视图时，
  // 1) 若后续步骤包含匹配新视图的 step.view，自动定位并等待懒加载挂载；
  // 2) 否则（且非 assistant），自动扫描新页业务锚点调用 buildLocalPageGuideSteps 平滑续接。
  React.useEffect(() => {
    const prevView = prevViewRef.current;
    prevViewRef.current = currentView;
    if (currentView === undefined || prevView === currentView) return;

    const currentGuide = activeGuideRef.current;
    if (!currentGuide) return;

    const nextNormalized = normalizeGuideView(currentView);
    const prevNormalized = normalizeGuideView(prevView ?? '');
    if (nextNormalized === prevNormalized) return;

    if (nextNormalized === 'assistant') {
      setActiveGuide(null);
      return;
    }

    const buildBanner = () => {
      const displayLabel = resolveGuidePageLabel(currentView, pageLabelRef.current);
      return displayLabel
        ? ui`已进入「${uiText(displayLabel)}」· 继续引导`
        : uiText('已进入新页面 · 继续引导');
    };

    // 1. 优先匹配显式跨页工作流中对应新视图的 step.view（先向后找，再回环找）
    let matchedIdx = -1;
    for (let i = currentGuide.activeIndex; i < currentGuide.steps.length; i++) {
      const sv = currentGuide.steps[i]?.view;
      if (sv && normalizeGuideView(sv) === nextNormalized) {
        matchedIdx = i;
        break;
      }
    }
    if (matchedIdx < 0) {
      for (let i = 0; i < currentGuide.activeIndex; i++) {
        const sv = currentGuide.steps[i]?.view;
        if (sv && normalizeGuideView(sv) === nextNormalized) {
          matchedIdx = i;
          break;
        }
      }
    }

    if (matchedIdx >= 0) {
      const banner = buildBanner();
      setActiveGuide(prev => (
        prev
          ? {
              ...prev,
              activeIndex: matchedIdx,
              contextBanner: banner,
              awaitingViewMount: true,
            }
          : null
      ));
      return;
    }

    // 2. 通用跨页自动续接：立即尝试扫描新页面真实可见业务锚点；若新页面仍在懒加载，则监听 DOM 挂载完成
    const tryAdoptNewPage = (): boolean => {
      if (!activeGuideRef.current) return true;
      const targets = scanVisibleGuideTargets();
      const nextSteps = buildLocalPageGuideSteps(currentView, targets);
      if (!nextSteps.length) return false;
      setActiveGuide({
        steps: nextSteps,
        activeIndex: 0,
        contextBanner: buildBanner(),
        awaitingViewMount: false,
      });
      return true;
    };

    if (tryAdoptNewPage()) return;

    // 暂未渲染出新页锚点（例如 React.lazy 懒加载中），挂起旧光晕并观察新页挂载，绝不突然销毁引导
    const initialBanner = buildBanner();
    setActiveGuide(prev => (
      prev
        ? {
            ...prev,
            contextBanner: initialBanner,
            awaitingViewMount: true,
          }
        : null
    ));

    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    let disposed = false;
    const observeRoot = document.querySelector<HTMLElement>('.mist-root') ?? document.body;
    if (!observeRoot) return;

    const observer = new MutationObserver(() => {
      if (disposed || !activeGuideRef.current) {
        observer.disconnect();
        return;
      }
      if (tryAdoptNewPage()) {
        observer.disconnect();
        window.clearTimeout(settleTimer);
      }
    });
    observer.observe(observeRoot, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'data-ai-guide'],
    });

    // 超时收口：最后复查一次后释放 MutationObserver，避免在无锚点页长期空转；下次切到有锚点页仍可自动续接
    const settleTimer = window.setTimeout(() => {
      if (!disposed && activeGuideRef.current) {
        tryAdoptNewPage();
      }
      observer.disconnect();
    }, CROSS_PAGE_WAIT_MS);

    return () => {
      disposed = true;
      observer.disconnect();
      window.clearTimeout(settleTimer);
    };
  }, [currentView]);

  const stopGuide = React.useCallback(() => {
    setActiveGuide(null);
  }, []);

  const startGuide = React.useCallback((rawSteps: readonly AiGuideStep[]): boolean => {
    const steps = sanitizeSteps(rawSteps);
    if (!steps.length) return false;
    setActiveGuide({ steps, activeIndex: 0 });
    return true;
  }, []);

  const startLocalPageGuide = React.useCallback((view: string): boolean => {
    const targets = scanVisibleGuideTargets();
    const steps = buildLocalPageGuideSteps(view, targets);
    return startGuide(steps);
  }, [startGuide]);

  const setStepIndex = React.useCallback((index: number) => {
    setActiveGuide(prev => {
      if (!prev) return null;
      if (index < 0 || index >= prev.steps.length) return null;
      return { ...prev, activeIndex: index, awaitingViewMount: false };
    });
  }, []);

  const value = React.useMemo<AiGuideContextValue>(
    () => ({ activeGuide, startGuide, startLocalPageGuide, stopGuide, setStepIndex }),
    [activeGuide, startGuide, startLocalPageGuide, stopGuide, setStepIndex],
  );

  return React.createElement(
    AiGuideContext.Provider,
    { value },
    children,
    renderOverlay && activeGuide
      ? React.createElement(AiGuideOverlay, {
          steps: activeGuide.steps,
          activeIndex: activeGuide.activeIndex,
          contextBanner: activeGuide.contextBanner,
          awaitingTarget: Boolean(activeGuide.awaitingViewMount),
          keepAliveOnMissing: currentView !== undefined,
          waitTimeoutMs: CROSS_PAGE_WAIT_MS,
          onStepChange: setStepIndex,
          onClose: stopGuide,
        })
      : null,
  );
}

export function useAiGuide(): AiGuideContextValue {
  return React.useContext(AiGuideContext);
}
