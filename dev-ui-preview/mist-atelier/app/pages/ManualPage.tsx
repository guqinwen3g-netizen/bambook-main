/** 内置使用手册与岗位上手中心：按当前账号权限过滤岗位任务卡与全链路入口，一键直达业务模块或问小竹。 */
import React from 'react';
import {
  ArrowRight,
  BadgeCheck,
  BookOpen,
  CalendarClock,
  ClipboardList,
  ExternalLink,
  Factory,
  FileCheck2,
  Package,
  SearchX,
  Ship,
  Sparkles,
  Wallet,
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
  Tabs,
  Toolbar,
} from '../../../../components/mist';
import { View } from '../../../../types';
import { ui, uiText } from '../../../../services/interfaceLanguage';
import { getAuthApiBase } from '../../../../services/authService';
import { useNav, type RouteTarget } from '../nav';
import { useMistSession } from '../runtime/auth';
import { canOpenCompanyAdmin } from '../routeAccess';
import { manualUrl } from '../runtime/manual';

export type ManualRoleKey = 'sales' | 'manager' | 'qc' | 'logistics' | 'finance' | 'admin';

export type ManualTaskCard = {
  id: string;
  role: ManualRoleKey;
  title: string;
  stageLabel: string;
  steps: string[];
  actionLabel: string;
  target: { view: string; id?: string; params?: RouteTarget };
  requiredView: View | 'approvals' | 'company-admin';
  requiredPermission?: string;
  requireApproverRole?: boolean;
  keywords: string;
  aiPrompt: string;
};

type ChainNode = {
  id: string;
  label: string;
  view: View;
  params?: RouteTarget;
  icon: typeof ClipboardList;
};

const ROLE_TABS: Array<{ value: ManualRoleKey; label: string }> = [
  { value: 'sales', label: '业务跟单' },
  { value: 'manager', label: '主管审批' },
  { value: 'qc', label: 'QC 质检' },
  { value: 'logistics', label: '后勤单证' },
  { value: 'finance', label: '财务会计' },
  { value: 'admin', label: '公司管理' },
];

const FULFILLMENT_CHAIN: ChainNode[] = [
  { id: 'orders', label: '订单与审批', view: View.Orders, icon: ClipboardList },
  { id: 'procurement', label: '采购与委外', view: View.Procurement, icon: Package },
  { id: 'production', label: '生产进度', view: View.ProductionBoard, icon: Factory },
  { id: 'qc', label: 'QC 检验', view: View.QcWorkbench, icon: BadgeCheck },
  { id: 'plans', label: '出运计划', view: View.Shipments, params: { section: 'plans' }, icon: CalendarClock },
  { id: 'shipments', label: '货运与单证', view: View.Shipments, icon: Ship },
  { id: 'customs', label: '报关与退税', view: View.Customs, icon: FileCheck2 },
  { id: 'finance', label: '收款与应付', view: View.PaymentVouchers, icon: Wallet },
];

const MANUAL_CARDS: ManualTaskCard[] = [
  {
    id: 'sales-order-entry',
    role: 'sales',
    title: '外贸 / 内销建单与批量导入',
    stageLabel: '订单管理',
    steps: ['手工建单或 Excel 批量导入', '上传客户 PO / 关联邮件', '提交主单审批'],
    actionLabel: '打开订单管理',
    target: { view: View.Orders },
    requiredView: View.Orders,
    keywords: '建单 新建订单 批量导入 excel csv po 外贸 内销 审批 客户',
    aiPrompt: '请简述新建外贸/内销订单、Excel 批量导入及提交主单审批的关键步骤。',
  },
  {
    id: 'sales-fabric-costing',
    role: 'sales',
    title: '面料工艺核价与报价转单',
    stageLabel: '定价与报价',
    steps: ['按工艺参数核价', '生成客户报价单', '确认后转正式订单'],
    actionLabel: '打开定价与利润',
    target: { view: View.Pricing },
    requiredView: View.Pricing,
    keywords: '面料核价 工艺算价 原料单价 报价 利润 定价',
    aiPrompt: '请简述面料工艺核价、维护原料参考价及生成报价的操作路径。',
  },
  {
    id: 'sales-procurement',
    role: 'sales',
    title: '采购合同与委外加工下单',
    stageLabel: '采购管理',
    steps: ['从订单条目建单或合单', '审批通过后登记发出与确认', '跟踪交期、回交与结算'],
    actionLabel: '打开采购管理',
    target: { view: View.Procurement },
    requiredView: View.Procurement,
    keywords: '采购 委外 加工单 坯布 染厂 损耗 码单 收货 供应商',
    aiPrompt: '请简述成品直采与面料分段委外加工单的操作区别与关键节点。',
  },
  {
    id: 'sales-shipping-plan',
    role: 'sales',
    title: '出运计划排船与分批出运',
    stageLabel: '货运管理',
    steps: ['在待发余量池勾选条目', '编入出运计划并核对就绪度', '一键转正式出运交接后勤'],
    actionLabel: '进入出运计划',
    target: { view: View.Shipments, params: { section: 'plans' } },
    requiredView: View.Shipments,
    keywords: '出运计划 分批出运 船期 目的港 核对合同收货条款 发货',
    aiPrompt: '请简述如何从待发余量池编排出运计划并转正式出运。',
  },
  {
    id: 'sales-production-samples',
    role: 'sales',
    title: '产前样 / 先锋样与开产放行',
    stageLabel: '生产进度',
    steps: ['登记分支尺码与快捷登记样品', '跟进样品 QC 与客户确认', '完成放行开产与最终完工'],
    actionLabel: '打开生产进度',
    target: { view: View.ProductionBoard },
    requiredView: View.ProductionBoard,
    keywords: '生产 产前样 pp样 先锋样 匹头样 船样 放行开产 尺码 完工',
    aiPrompt: '请简述生产分支从登记尺码、样品确认到放行开产和登记完工的流程。',
  },
  {
    id: 'sales-crm-dev',
    role: 'sales',
    title: '客户建档与开发寻样跟进',
    stageLabel: '客户与开发',
    steps: ['建立客户档案与联系人', '发起开发案 / 寻样任务', '跟进打样报价转订单'],
    actionLabel: '打开客户管理',
    target: { view: View.CRM },
    requiredView: View.CRM,
    keywords: '客户 crm 联系人 开发案 寻样 打样',
    aiPrompt: '请简述新增客户档案及发起开发寻样的标准步骤。',
  },
  {
    id: 'manager-approvals',
    role: 'manager',
    title: '待我审批与手写签字放行',
    stageLabel: '审批与放行',
    steps: ['查看待审批主单、采购与付款', '核对合同/凭证依据', '原地手写签字批准或退回'],
    actionLabel: '进入审批中心',
    target: { view: 'approvals' },
    requiredView: 'approvals',
    requireApproverRole: true,
    keywords: '审批 放行 手写签字 主单审批 采购审批 付款审批 退回',
    aiPrompt: '请简述各类合同与资金审批的核对要点和手写签字规则。',
  },
  {
    id: 'manager-reports',
    role: 'manager',
    title: '订单毛利核算与资金月报',
    stageLabel: '报表中心',
    steps: ['按实际结汇 / 月末暂估查毛利', '排查缺汇率订单并跳转补登', '查看客户回款与资金月报'],
    actionLabel: '打开报表中心',
    target: { view: View.Reports },
    requiredView: View.Reports,
    keywords: '报表 毛利 订单核算 汇率 资金月报 利润 退税',
    aiPrompt: '请简述订单核算的三种汇率口径以及缺汇率时的处理办法。',
  },
  {
    id: 'manager-risks',
    role: 'manager',
    title: '风险预警与受控放行',
    stageLabel: '风险管理',
    steps: ['核查逾期、冻结与超额风险', '评估往来冻结客户出运申请', '按权限登记受控放行'],
    actionLabel: '打开风险管理',
    target: { view: View.Risks },
    requiredView: View.Risks,
    keywords: '风险 预警 冻结 受控放行 逾期',
    aiPrompt: '请简述客户往来冻结和带风险放行的审批处理流程。',
  },
  {
    id: 'qc-workbench',
    role: 'qc',
    title: '样品评审、AQL 尾检与四分制验布',
    stageLabel: 'QC 工作台',
    steps: ['认领待检样品 / 生产 / 来料任务', '按 AQL 或四分制录入检验报告', '提交通过、有保留或 NOK 结论'],
    actionLabel: '打开 QC 工作台',
    target: { view: View.QcWorkbench },
    requiredView: View.QcWorkbench,
    keywords: 'qc 质检 验货 aql 四分制 验布 样品评审 尾检 nok 复验',
    aiPrompt: '请简述在 QC 工作台认领任务、填写 AQL / 四分制报告并提交结论的步骤。',
  },
  {
    id: 'qc-samples',
    role: 'qc',
    title: '样品出入库与船样台账核对',
    stageLabel: '样品仓库',
    steps: ['按来源查产前样 / 匹头样 / 船样', '核对实物位置与领用归还', '确认船样数量口径'],
    actionLabel: '打开样品仓库',
    target: { view: View.Samples },
    requiredView: View.Samples,
    keywords: '样品 船样 产前样 匹头样 数量口径 仓库',
    aiPrompt: '请简述样品登记、送检及出运前船样数量口径核对的要求。',
  },
  {
    id: 'logistics-shipments',
    role: 'logistics',
    title: '接手出运、装箱、CI/PL 用印与离港',
    stageLabel: '货运管理',
    steps: ['接手业务出运单并完成装箱', '原地生成、预览并盖章签发 CI/PL', '报关放行与对客发送后登记离港'],
    actionLabel: '打开货运管理',
    target: { view: View.Shipments },
    requiredView: View.Shipments,
    keywords: '出运 装箱 按箱号段 码单 订舱 ci pl 盖章 离港 退回业务员',
    aiPrompt: '请简述后勤从接手出运、装箱、签发 CI/PL 到登记离港的完整门禁。',
  },
  {
    id: 'logistics-customs',
    role: 'logistics',
    title: '出口报关、商品归类与退税准备',
    stageLabel: '外贸与报关',
    steps: ['从出运建报关草稿并维护 HS 编码', '登记正式申报与海关放行', '配齐专票与收汇后申报出口退税'],
    actionLabel: '打开外贸与报关',
    target: { view: View.Customs },
    requiredView: View.Customs,
    keywords: '报关 海关放行 hs 退税 退税率 信用证 lc',
    aiPrompt: '请简述报关申报放行及出口退税申报的 3 项前提条件。',
  },
  {
    id: 'logistics-docs-inv',
    role: 'logistics',
    title: '单据台账与成品库存出库',
    stageLabel: '单据与仓储',
    steps: ['在单据中心查全量 CI/PL 与作废重签', '在库存管理查入库批次与库位', '配合出运登记本票出库'],
    actionLabel: '打开单据中心',
    target: { view: View.DocumentCenter },
    requiredView: View.DocumentCenter,
    keywords: '单据中心 库存 仓储 出库 入库 作废 重签',
    aiPrompt: '请简述单据中心作废重签及成品仓库出库配合出运的操作顺序。',
  },
  {
    id: 'finance-receivables',
    role: 'finance',
    title: '收款登记、流水导入与核销',
    stageLabel: '财务管理',
    steps: ['手工登记到账或 CSV 批量导入流水', '关联订单定金或核销到应收发票', '确认内销含税发票应收'],
    actionLabel: '打开财务管理',
    target: { view: View.PaymentVouchers },
    requiredView: View.PaymentVouchers,
    keywords: '收款 到账 流水 csv 核销 应收 定金 发票 国内含税',
    aiPrompt: '请简述财务登记到账、导入流水模板以及关联订单定金和发票核销的步骤。',
  },
  {
    id: 'finance-payables',
    role: 'finance',
    title: '供应商结算复核、专票与双签付款',
    stageLabel: '财务应付',
    steps: ['跨人复核采购提交的供应商结算', '登记增值税专票与索赔扣款', '按分级双签审批后登记付款'],
    actionLabel: '进入应付台账',
    target: { view: View.PaymentVouchers, params: { section: 'payables' } },
    requiredView: View.PaymentVouchers,
    keywords: '应付 结算 复核 专票 付款 双签 扣款 预付',
    aiPrompt: '请简述供应商结算跨人复核、专票核对票种以及大额付款两级审批流程。',
  },
  {
    id: 'finance-fx-close',
    role: 'finance',
    title: '外币结汇、月末汇率与期末结账',
    stageLabel: '账户与结账',
    steps: ['登记月末汇率与银行外币结汇', '按月核对凭证与账户余额', '顺序执行期末结账'],
    actionLabel: '进入账户与余额',
    target: { view: View.PaymentVouchers, params: { section: 'accounts' } },
    requiredView: View.PaymentVouchers,
    keywords: '结汇 月末汇率 期末结账 反结账 银行账户 凭证',
    aiPrompt: '请简述外币结汇、月末汇率维护及期末结账的操作顺序。',
  },
  {
    id: 'admin-company-setup',
    role: 'admin',
    title: '公司资料、岗位审批资格与电子印章',
    stageLabel: '公司管理',
    steps: ['维护公司抬头与税号', '配置各业务线审批资格与岗位权限', '登记电子印章并授权用印人'],
    actionLabel: '打开公司管理',
    target: { view: 'company-settings' },
    requiredView: 'company-admin',
    keywords: '公司管理 审批资格 审批人 岗位 权限 电子印章 公章 账号',
    aiPrompt: '请简述新公司初始化、审批资格配置和电子印章授权的关键步骤。',
  },
  {
    id: 'admin-hr-org',
    role: 'admin',
    title: '部门、协作小组与成员业务分组',
    stageLabel: '人事管理',
    steps: ['建立业务部门与业务属性', '创建面料/成衣协作小组', '配置成员所属部门与小组'],
    actionLabel: '打开人事管理',
    target: { view: View.HR },
    requiredView: View.HR,
    keywords: '人事 部门 小组 成员分组 组织架构 隔离',
    aiPrompt: '请简述如何建立部门、业务小组以及配置成员数据隔离范围。',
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
  const canAI = session.hasPermission('ai:chat');
  const [query, setQuery] = React.useState('');

  const canOpenCard = React.useCallback(
    (card: ManualTaskCard) => {
      if (card.requiredView === 'approvals') {
        if (!card.requireApproverRole) return true;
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
      if (card.requiredView === 'company-admin') return canOpenCompanyAdmin(session.canAccessView);
      if (!session.canAccessView(card.requiredView)) return false;
      if (card.requiredPermission && !session.hasPermission(card.requiredPermission)) return false;
      return true;
    },
    [session],
  );

  const visibleCards = React.useMemo(() => MANUAL_CARDS.filter(canOpenCard), [canOpenCard]);
  const visibleRoles = React.useMemo(
    () => ROLE_TABS.filter(tab => visibleCards.some(card => card.role === tab.value)),
    [visibleCards],
  );

  const defaultRole = React.useMemo(
    () => detectDefaultManualRole(visibleRoles.map(tab => tab.value), session),
    [visibleRoles, session],
  );

  const [role, setRole] = React.useState<ManualRoleKey>(defaultRole);
  React.useEffect(() => {
    if (!visibleRoles.some(tab => tab.value === role)) setRole(defaultRole);
  }, [role, visibleRoles, defaultRole]);

  const visibleChain = React.useMemo(
    () => FULFILLMENT_CHAIN.filter(node => session.canAccessView(node.view)),
    [session],
  );

  const needle = query.trim().toLowerCase();
  const shownCards = React.useMemo(() => {
    const base = needle ? visibleCards : visibleCards.filter(card => card.role === role);
    if (!needle) return base;
    return base.filter(card =>
      `${card.title} ${card.stageLabel} ${card.steps.join(' ')} ${card.keywords}`.toLowerCase().includes(needle),
    );
  }, [visibleCards, role, needle]);

  const externalManualHref = manualUrl(window.location.href, import.meta.env.BASE_URL, getAuthApiBase());

  return (
    <MistPage width="wide">
      <PageHeader
        eyebrow={uiText('我的事务 · 手册')}
        title={uiText('使用手册')}
        actions={
          <>
            <a
              className="mist-btn"
              href={externalManualHref}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink className="mist-icon" data-size="sm" />
              <span className="mist-btn-t">{uiText('完整离线手册')}</span>
            </a>
            {canAI && (
              <Button
                variant="primary"
                icon={Sparkles}
                onClick={() => openAI('我是新入职员工，请按我当前的岗位权限，告诉我第一步应该做什么。')}
              >
                {uiText('问小竹寻路')}
              </Button>
            )}
          </>
        }
      />

      {visibleChain.length > 0 && (
        <Card className="mist-section" data-manual-chain>
          <CardHeader title={uiText('履约全链路入口')} />
          <CardBody>
            <div className="mist-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              {visibleChain.map((node, index) => (
                <React.Fragment key={node.id}>
                  {index > 0 && <ArrowRight className="mist-icon mist-muted" data-size="xs" aria-hidden="true" />}
                  <Button
                    size="sm"
                    icon={node.icon}
                    onClick={() => go(String(node.view), undefined, node.params)}
                  >
                    {uiText(node.label)}
                  </Button>
                </React.Fragment>
              ))}
            </div>
          </CardBody>
        </Card>
      )}

      {visibleRoles.length > 0 && (
        <Tabs<ManualRoleKey>
          value={role}
          onChange={next => {
            setRole(next);
            setQuery('');
          }}
          options={visibleRoles.map(tab => ({
            value: tab.value,
            label: tab.label,
            count: visibleCards.filter(card => card.role === tab.value).length,
          }))}
        />
      )}

      <Toolbar>
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder={uiText('搜索岗位任务、业务节点或关键词（如 批量导入、产前样、出运计划、退税）')}
        />
        {query.trim() && (
          <Button variant="quiet" onClick={() => setQuery('')}>
            {uiText('清除筛选')}
          </Button>
        )}
      </Toolbar>

      {shownCards.length > 0 ? (
        <section className="mist-grid" data-manual-cards>
          {shownCards.map(card => (
            <Card key={card.id} className="mist-col-6" data-manual-card={card.id}>
              <CardHeader
                title={uiText(card.title)}
                tools={<Pill tone="neutral">{uiText(card.stageLabel)}</Pill>}
              />
              <CardBody>
                <div className="mist-col" style={{ gap: 12 }}>
                  <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}>
                    {card.steps.map((step, index) => (
                      <React.Fragment key={step}>
                        {index > 0 && <ArrowRight className="mist-icon mist-muted" data-size="xs" aria-hidden="true" />}
                        <span className="mist-note">{ui`${index + 1}. ${step}`}</span>
                      </React.Fragment>
                    ))}
                  </div>
                  <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <Button
                      size="sm"
                      iconRight={ArrowRight}
                      onClick={() => go(String(card.target.view), card.target.id, card.target.params)}
                    >
                      {uiText(card.actionLabel)}
                    </Button>
                    {canAI && (
                      <Button
                        size="sm"
                        variant="quiet"
                        icon={Sparkles}
                        onClick={() => openAI(card.aiPrompt)}
                      >
                        {uiText('问小竹')}
                      </Button>
                    )}
                  </div>
                </div>
              </CardBody>
            </Card>
          ))}
        </section>
      ) : (
        <Card>
          <EmptyState
            icon={query.trim() ? SearchX : BookOpen}
            title={uiText(query.trim() ? '没有匹配的操作指引' : '当前账号暂无可跳转的业务指引')}
            action={
              query.trim() ? (
                <Button onClick={() => setQuery('')}>{uiText('清除筛选')}</Button>
              ) : canAI ? (
                <Button icon={Sparkles} onClick={() => openAI('请说明当前账号可用的功能入口。')}>
                  {uiText('问小竹')}
                </Button>
              ) : undefined
            }
          />
        </Card>
      )}
    </MistPage>
  );
}
