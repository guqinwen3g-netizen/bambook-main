import { publicEntryForHost } from '../../../server/src/shared/bambookPublicOrigins';
import { interfaceLocale, localizedPageTitle, ui, uiText, useInterfaceLanguage, type InterfaceLocale } from '../../../services/interfaceLanguage';
import {businessNow} from './runtime/businessClock';
import { ManualLink, openManualWindow } from './pages/ManualLink';
import { resolveManualRole, type ManualRoleKey } from './runtime/manual';
import { exitCompanyManagement } from './runtime/platformAdmin';
import React from 'react';
import {PageBackRegistrationContext,usePageBackAction} from '../../../components/mist/pageBack';
import {PageNavigationGuardContext,usePageNavigationController} from '../../../components/mist/pageNavigation';
import { buildPages, MODULE_VIEW_SET, PageLoadBoundary, AccountPage, SettingsPage, PlatformSettingsPage, PlatformCompanySettingsPage, preloadPage } from './pageRegistry';
import { PageLoading } from './PageLoading';
import { CompanyManagementLoading } from './pages/CompanyManagementLoading';
import { ExportConfirmHost } from './runtime/ExportConfirmHost';
import { preloadPagesWhenIdle } from './pagePreload';
import { setChunkRecoveryUnsavedGuard } from './runtime/chunkRecovery';
import { primaryImageId } from '../../../server/src/shared/mistPrimaryImage';
import { quotationPendingLines } from '../../../server/src/shared/mistQuotationLineConversion';
import { isTaskAttachment, TASK_ATTACHMENT_ACCEPT, TASK_ATTACHMENT_BYTES, TASK_ATTACHMENT_COUNT, TASK_ATTACHMENT_TOTAL_BYTES } from '../../../server/src/shared/mistTaskAttachments';
import { stableAssistantStorageScope, useAssistantConversation } from './runtime/assistantConversation';
import { createGuideBlockDeltaFilter, hasExecutableGuideActions, isValidAssistantResult, parseAssistantGuideSteps, type AssistantGuideStep } from './runtime/assistantResponse';
import { AiGuideProvider, filterCurrentPageGuideTargets, resolveGuideSectionLabel, resolveGuideViewKey, scanVisibleGuideTargets, useAiGuide, type AiGuideContinuationContext, type AiGuideContinuationResult, type AiGuideSettledEvent, type AiGuideStep } from './runtime/aiGuide';
import { findVisibleUnsavedGuardDialog } from './runtime/uiAgentExecutor';
import { collectLiveUiObservation, formatUiDemoResultSummary, formatUiObservationForContinuation } from './runtime/uiObservation';
import { requestMistAuthRecheck } from './runtime/authRecheck';
import { resolveAgentNavigateTarget } from './runtime/viewAliases';
import { newConversationId, SSE_IDLE_TIMEOUT_MS } from './runtime/xiaozhuCowork';
import { PersonalAgentVoiceProvider, useOptionalSharedPersonalAgentVoice, useOptionalSharedPersonalAgentVoiceLiveText } from './runtime/personalAgentVoice';
import { useXiaozhuActivity, xiaozhuActivityLabel } from './runtime/xiaozhuActivity';
import { recordIndex } from './runtime/xiaozhuRecords';
import { collectHiddenTextTokens, isRiskSourceHidden, replaceHiddenCounterpartyNames } from './runtime/riskPrivacy';
import { hiddenSideContactData, messageTouchesHiddenSide } from './pages/ConfirmationEmailPicker';
import { calendarVisibleTo, canOpenCalendarTarget } from './runtime/derivedCalendar';
import { useTypewriterText } from './runtime/useTypewriterText';
import { AudioLines, Bell, BookOpen, ClipboardList, Component, KeyRound, Layers, LayoutDashboard, ListTodo, Mic, MicOff, Moon, PhoneOff, Search, Settings2, ShieldCheck, Sparkles, Square, SquareDashed, Users } from 'lucide-react';
const LazyXiaozhuMarkdown = React.lazy(() => import('./pages/modules/XiaozhuMarkdown').then(m => ({ default: m.XiaozhuMarkdown })));

const COMPLETED_FLOATING_REPLIES = new Set<string>();
function rememberCompletedFloatingReply(replyKey: string) {
  COMPLETED_FLOATING_REPLIES.delete(replyKey);
  COMPLETED_FLOATING_REPLIES.add(replyKey);
  if (COMPLETED_FLOATING_REPLIES.size > 200) {
    const oldest = COMPLETED_FLOATING_REPLIES.values().next().value;
    if (oldest !== undefined) COMPLETED_FLOATING_REPLIES.delete(oldest);
  }
}

function FloatingTypewriterMarkdown({
  replyKey, text, streaming, index, onOpen,
}: {
  replyKey: string;
  text: string;
  streaming: boolean;
  index: ReturnType<typeof recordIndex>;
  onOpen: (view: string, id: string, target?: RouteTarget) => void;
}) {
  const animate = streaming || !COMPLETED_FLOATING_REPLIES.has(replyKey);
  const { displayed, typing } = useTypewriterText(text, { animate, streaming });
  React.useEffect(() => {
    if (!streaming && !typing) {
      rememberCompletedFloatingReply(replyKey);
    }
  }, [replyKey, streaming, typing]);
  return (
    <React.Suspense fallback={<p>{displayed}</p>}>
      <LazyXiaozhuMarkdown text={displayed} index={index} onOpen={onOpen} streaming={typing} />
    </React.Suspense>
  );
}

import {
  AvatarDirectory, AssistantDrawer, Banner, TaskList, Button, IconButton, CommandPalette, Drawer, EmptyState, MistAppShell, MistPage, MistSidebarPresentation, MistTopbar, MistDensityContext, useHotkey, useToast,
  type ChatMessage, type CommandItem, type Crumb, type NavSection, type ThemeMode,
} from '../../../components/mist';
import { getModuleByView, getPrimaryNavigationModules, groupPrimaryNavigationModules } from '../../../components/moduleRegistry';
import { View } from '../../../types';
import type { MistState } from '../../../server/src/shared/mistWorkspace';
import { MODULE_MAP } from './moduleMap';
import { Nav, useNav, readMistRoute, writeMistRoute, isListState, nextScrollKey, scrollKeyOf, type GoOptions, type Route, type RouteTarget } from './nav';
import { PAGE_LABELS as LABELS, pageDocumentTitle } from './pageTitle';
import { useMistSession } from './runtime/auth';
import { useDevice } from './runtime/devicePreferences';
import { MistWorkspaceProvider, useMistWorkspace } from './runtime/workspace';
import {MistPresentedErrorContext,useClaimedUploadRecovery,usePendingRecoveryClaimed,usePageFailures,usePageFailureHost} from './runtime/errorPresentation';
import { clearPrivateImages, schedulePrivateImagePrefetch } from './runtime/usePrivateImage';
import { useOrganizationContext } from './runtime/organizationContext';
import { TeamViewScope, useTeamView } from './runtime/teamView';
import { organizationEntry } from './OrganizationEntry';
import { canOpenCompanyAdmin, canOpenMistView, COMPANY_ADMIN_VIEWS, personalSettingsSection, settingsGap } from './routeAccess';
import { MistReviewButton, MistReviewProvider, useOptionalMistReviews } from './runtime/reviews';
import { mistMyWork, mistNavCounts, mistWorkModule, type MistWorkOptions } from './runtime/workQueue';
import { workspaceSearchRecords } from './runtime/search';
import { getAuthHeaders } from '../../../services/authHeaders';
import { mistBusinessDate as platformBusinessDate } from '../../../server/src/shared/mistBusinessClock';
import { visibleMistNotifications, mistDailyDigest } from './runtime/notificationPreferences';
import { NotificationCenter, NotificationToast } from './runtime/NotificationCenter';
import { canPlayNotificationSound, playNotificationSound } from '../../../services/uiSoundService';
import {openMistNotice,readAllMistNotices} from './runtime/agentTaskNotices';
import { DEVELOPMENT_LIST_TABS, developmentCreateTarget, developmentListTab, developmentListTarget, type DevelopmentListTab } from './developmentEntry';
import { PublicEntry, publicEntryMode } from './PublicEntry';
const SEARCH_ICONS: Record<string, typeof Layers> = { 开发案: Layers, 订单: ClipboardList };
// Only the separate reference preview enables developer showcase pages.
// Running the business app through Vite does not make them client features.
const REFERENCE_PREVIEW = import.meta.env.VITE_MIST_REFERENCE === 'true';

const IDLE_PRELOAD_PRIORITY = ['orders', 'development', 'quotations', 'crm', 'approvals', 'assistant'] as const;
const MAX_IDLE_PRELOAD_PAGES = 6;

/** 解析 UI-Agent 导航目标：通过统一别名表映射为前端有效路由，防止切页落入 404。 */
export function resolveAgentNavigateRoute(rawView: string): Route | null {
  return resolveAgentNavigateTarget(rawView);
}

import { formatAssistantErrorMessage } from '../../../components/mist/ai';
export { formatAssistantErrorMessage };

function isCanvasLoadingNodeVisible(el: HTMLElement): boolean {
  if (!el.isConnected || el.closest('[hidden], [inert]')) return false;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function hasVisibleCanvasSkeleton(): boolean {
  if (typeof document === 'undefined') return false;
  const canvas = document.querySelector<HTMLElement>('.mist-canvas');
  if (!canvas) return false;
  const skeletons = canvas.querySelectorAll<HTMLElement>('.mist-skel, .mist-skeleton, [aria-busy="true"]');
  for (const node of skeletons) {
    if (isCanvasLoadingNodeVisible(node)) return true;
  }
  return false;
}

async function waitForGuideTargetsReady(
  intentText: string,
  signal?: AbortSignal,
  timeoutMs = 2500,
): Promise<{
  scannedTargets: ReturnType<typeof scanVisibleGuideTargets>;
  currentPageTargets: ReturnType<typeof filterCurrentPageGuideTargets>;
}> {
  const sample = () => {
    const scannedTargets = scanVisibleGuideTargets(undefined, intentText);
    const currentPageTargets = filterCurrentPageGuideTargets(scannedTargets);
    return { scannedTargets, currentPageTargets, ready: currentPageTargets.length > 0 && !hasVisibleCanvasSkeleton() };
  };

  const immediate = sample();
  if (immediate.ready || signal?.aborted || timeoutMs <= 0 || typeof document === 'undefined') {
    return { scannedTargets: immediate.scannedTargets, currentPageTargets: immediate.currentPageTargets };
  }

  return await new Promise(resolve => {
    let settled = false;
    let observer: MutationObserver | null = null;
    let pollTimer: number | null = null;
    let timeoutTimer: number | null = null;

    const finish = (result?: {
      scannedTargets: ReturnType<typeof scanVisibleGuideTargets>;
      currentPageTargets: ReturnType<typeof filterCurrentPageGuideTargets>;
    }) => {
      if (settled) return;
      settled = true;
      observer?.disconnect();
      if (pollTimer !== null) window.clearInterval(pollTimer);
      if (timeoutTimer !== null) window.clearTimeout(timeoutTimer);
      signal?.removeEventListener('abort', onAbort);
      if (result) {
        resolve(result);
      } else {
        const finalSample = sample();
        resolve({ scannedTargets: finalSample.scannedTargets, currentPageTargets: finalSample.currentPageTargets });
      }
    };

    const onAbort = () => finish();
    const check = () => {
      if (signal?.aborted) {
        finish();
        return;
      }
      const next = sample();
      if (next.ready) {
        finish({ scannedTargets: next.scannedTargets, currentPageTargets: next.currentPageTargets });
      }
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    if (typeof MutationObserver !== 'undefined') {
      const observeRoot = document.querySelector<HTMLElement>('.mist-root') ?? document.body;
      if (observeRoot) {
        observer = new MutationObserver(check);
        observer.observe(observeRoot, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'hidden', 'inert', 'aria-busy', 'data-ai-guide', 'aria-modal'],
        });
      }
    }

    pollTimer = window.setInterval(check, 80);
    timeoutTimer = window.setTimeout(() => finish(), timeoutMs);
  });
}

const PAGES = buildPages(REFERENCE_PREVIEW);
const own = <T,>(record: Readonly<Record<string, T>>, key: string): T | undefined => (
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined
);
const LIVE_VIEWS = new Set(['account','platform-admin','emails','cockpit','development','development/detail','development/new','orders','orders/detail','orders/new','payment-vouchers','crm','production-board','calendar','system-settings','settings','company-settings','workspace-settings','approvals','notifications','search']);
const GROUPS: Record<string, string> = { overview: '我的事务', customer: '客户与市场', fulfillment: '订单履约', finance: '财务与成本', platform: '数据与工具' };

/** 平台管理范围：账号、组织人事及公司设置；业务执行仍走公司端。 */
const COMPANY_MANAGEMENT_VIEWS = ['admin-panel', 'hr', 'system-settings', 'settings', 'company-settings', 'workspace-settings'];
function useSections(locale: InterfaceLocale, canTeamDashboard: boolean): NavSection[] {
  const session = useMistSession();
  return React.useMemo(() => {
    const platformOnly = session.user?.platformRole === 'platform_admin' && !session.user.roleIds?.length;
    const supporting = !!session.user?.platformCompany;
    const modules = platformOnly ? [] : getPrimaryNavigationModules({ isAdmin: session.hasPermission('users:admin'), canAccessView: session.canAccessView })
      .filter(m => !supporting || COMPANY_MANAGEMENT_VIEWS.includes(String(m.view)));
    const dashboardItem = { id: 'dashboard', label: '业务全景', icon: LayoutDashboard };
    const real = groupPrimaryNavigationModules(modules).map(g => ({
      id: g.group, label: g.group === 'platform' || g.label === '平台' ? '数据与工具' : g.label, defaultClosed: !['overview', 'fulfillment'].includes(g.group),
      items: [
        ...g.modules.filter(m => !COMPANY_ADMIN_VIEWS.has(String(m.view)) && m.view !== View.HR).map(m => ({ id: String(m.view), label: productName(m), icon: m.icon })),
        ...(g.group === 'overview' && canTeamDashboard ? [dashboardItem] : []),
      ],
    })).filter(g => g.items.length);
    if (canTeamDashboard && !real.some(g => g.id === 'overview')) {
      real.unshift({ id: 'overview', label: '我的事务', defaultClosed: false, items: [dashboardItem] });
    }
    const hr = !platformOnly && !session.localMode && session.canAccessView(View.HR) ? [{ id: 'hr', label: '人事管理', icon: Users }] : [];
    const items = supporting ? [...hr, { id: 'company-settings', label: '公司管理', icon: Settings2 }] : [
      ...hr,
      ...(platformOnly ? [{ id: 'system-settings', label: '平台设置', icon: Settings2 }] : canOpenCompanyAdmin(session.canAccessView, session.hasPermission) ? [{ id: 'company-settings', label: '公司管理', icon: Settings2 }] : []),
      ...(session.user?.platformRole === 'platform_admin' ? [{ id: 'platform-admin', label: '平台管理', icon: ShieldCheck }] : []),
    ];
    const reference = REFERENCE_PREVIEW ? [{ id: 'design-system', label: '设计系统', icon: Component }, { id: 'states', label: '空 / 加载 / 错误', icon: SquareDashed }, ...(!session.localMode ? [{ id: 'login', label: '登录页', icon: KeyRound }] : [])] : [];
    return [...real, ...(items.length ? [{ id: 'handoff', label: '管理', items }] : []), ...(reference.length ? [{ id: 'reference', label: '开发预览', items: reference }] : [])];
  }, [session.sessionKey, session.status, session.hasPermission, session.canAccessView, canTeamDashboard, locale]);
}
/** 侧栏数字、模块页「待我处理」、首页合计共用同一口径（见 runtime/workQueue）。 */
function useMyWorkOptions(): MistWorkOptions {
  const session = useMistSession(), { workspace } = useMistWorkspace(), reviews = useOptionalMistReviews();
  const claimsHidden = Boolean(workspace?.access?.hidden?.some(section => section.key === 'claims')) || !session.hasPermission('aftersales:read');
  const payablesHidden = Boolean(workspace?.access?.hidden?.some(section => section.key === 'payables'))
    || !((session.hasPermission('invoices:read') && session.hasPermission('vouchers:read')) || session.hasPermission('invoices:reconcile') || session.hasPermission('vouchers:write'));
  return { canRead: view => session.canAccessView(view as View), can: permission => session.hasPermission(permission), canReadSuppliers: session.hasPermission('suppliers:read'), canReadCustomers: session.hasPermission('relations:read'), canReadProcurementPrice: session.hasPermission('procurement:write') || session.hasPermission('reports:admin'), claimsHidden, payablesHidden, me: session.user?.id ?? '', reviews: reviews?.readError ? [] : reviews?.rows, today: platformBusinessDate(businessNow()), now: businessNow().toISOString(), workspaceId: workspace?.id, financialDisposals: workspace?.financialDisposals };
}
function CountedSidebar({ sections, ...rest }: React.ComponentProps<typeof MistSidebarPresentation>) {
  useInterfaceLanguage();
  const { state } = useMistWorkspace(), counts = mistNavCounts(state, useMyWorkOptions());
  const counted = sections.map(section => ({ ...section, items: section.items.map(item => ({ ...item, count: own(counts, item.id) || undefined })) }));
  return <MistSidebarPresentation sections={counted} {...rest} />;
}
/** 顶栏「待我处理」：本模块等我处理的事项（条数与侧栏数字一致），打开抽屉后可直接进入原业务。放在顶栏而不是页面内，页面标题位置不随待办有无而变化。 */
function ModuleWorkButton({ view }: { view: string }) {
  const { state } = useMistWorkspace(), { go } = useNav(), [open, setOpen] = React.useState(false);
  const module = mistWorkModule(view), items = mistMyWork(state, useMyWorkOptions()).filter(item => item.module === module);
  React.useEffect(() => setOpen(false), [module]);
  if (!items.length || module === 'cockpit') return null;
  return <><span data-mist-module-work={module}><IconButton icon={ListTodo} label={ui`本模块待我处理 ${items.length} 项`} count={items.length} onClick={() => setOpen(true)} /></span>
    <Drawer open={open} onClose={() => setOpen(false)} title={ui`待我处理 · ${items.length} 项`}>
      <TaskList items={items.map(item => ({ id: item.id, when: item.when, urgent: item.urgent, title: item.title, meta: item.meta }))}
        onOpen={row => { const item = items.find(entry => entry.id === row.id); if (item) { setOpen(false); go(item.target.view, item.target.id, item.target); } }} />
    </Drawer></>;
}
const developmentCreateLabel = (section?: string) => DEVELOPMENT_LIST_TABS.find(tab => tab.value === (section === 'fabric' ? 'fabric' : 'garment'))!.create;
/** 模块的正式产品名：注册表里的「（开发中）」内部标记不进入界面。 */
const productName = (m: { productLabel: string }) => m.productLabel.replace('（开发中）', '');

function resolvePageLabel(route: Route): string {
  const base = route.view.split('/')[0];
  if (route.view === 'orders/new') return '新建订单';
  if (route.view === 'orders/detail') return '订单详情';
  if (route.view === 'development/new') return route.id ? '继续开发草稿' : developmentCreateLabel(route.section);
  if (route.view === 'development/detail') return '开发案详情';
  const mod = getModuleByView(base as View);
  return (mod && productName(mod)) ?? own(LABELS, base) ?? base;
}

/** 提取当前单据的核心状态或阻塞摘要，供悬浮伴侣上下文条与 AI 请求感知业务卡点。 */
export function deriveRecordStatusSummary(
  state: MistState | null | undefined,
  route: Route,
  today: string,
  can: (permission: string) => boolean = () => true,
  hiddenSections?: ReadonlySet<string>,
): string {
  if (!state || !route.id) return '';
  const base = route.view.split('/')[0];
  if (base === 'orders') {
    if (!can('orders:read') || hiddenSections?.has('orders')) return '';
    const order = state.orders.find(item => item.id === route.id);
    if (!order) return '';
    const gov = order.governance;
    if (gov?.termination?.kind === 'void') return '已作废';
    if (gov?.termination?.kind === 'cancelled') return '已取消';
    if (gov?.cancellation?.status === 'pending') return '取消审批中';
    if (gov?.status === 'draft') return '草稿待提审';
    if (gov?.status === 'pending') return '待主单审批';
    if (gov?.status === 'rejected') return '审批已退回';
    if (gov?.changeDraft?.status === 'pending') return '变更审批中';
    if (gov?.changeDraft?.status === 'rejected') return '变更已退回';
    const canProd = can('production:read') && !hiddenSections?.has('production');
    const orderProds = canProd ? state.productions.filter(p => p.orderId === order.id && !p.closed) : [];
    const prodFacts = canProd ? (state.fulfillment?.productionFacts ?? []) : [];
    if (canProd && orderProds.some(p => prodFacts.some(f => f.productionId === p.id && f.hold))) return '生产异常暂停';
    if (can('qc:read') && !hiddenSections?.has('qc')) {
      const qcTasks = (state.fulfillment?.qcTasks ?? []).filter(t => t.source.kind === 'orderLine' && t.source.orderId === order.id);
      const qcReports = state.fulfillment?.qcReports ?? [];
      if (qcTasks.some(t => t.state === 'blocked' || ((t.reportIds?.length ?? 0) > 0 && qcReports.find(r => r.id === t.reportIds.at(-1))?.result === 'reject' && !t.dispositions?.length))) return 'QC 待整改/处置';
      if (qcTasks.some(t => t.state === 'pending' || t.state === 'working' || t.state === 'awaiting_business')) return '待尾期 QC';
    }
    if (canProd && orderProds.some(p => p.col !== 'done' && p.due && p.due < today)) return '生产已逾交期';
    const canShip = can('shipments:read') && !hiddenSections?.has('shipments');
    const activeShipments = canShip
      ? (state.fulfillment?.shipments ?? []).filter(s => s.state !== 'cancelled' && s.lines.some(l => l.orderId === order.id))
      : [];
    const lines = state.orderLines.filter(l => l.orderId === order.id);
    if (canProd && canShip && orderProds.length > 0 && orderProds.every(p => p.col === 'done') && !activeShipments.length) return '待排入出运计划';
    if (canProd && can('procurement:read') && !hiddenSections?.has('procurement') && gov?.status === 'approved' && lines.length > 0 && !orderProds.length && !(state.fulfillment?.purchases ?? []).some(p => p.orderId === order.id && p.state !== 'cancelled')) return '待下达采购/生产';
    if (can('invoices:read') && !hiddenSections?.has('receivables') && state.invoices.some(inv => inv.orderId === order.id && !inv.voidedAt && inv.open > 0 && inv.due && inv.due < today)) return '存在逾期应收';
    if (order.due && order.due < today && order.progress < 100) return '已过客户交期';
    return '';
  }
  if (base === 'procurement') {
    if (!can('procurement:read') || hiddenSections?.has('procurement')) return '';
    const purchase = state.fulfillment?.purchases.find(item => item.id === route.id);
    if (!purchase) return '';
    if (purchase.state === 'draft') return '草稿待提审';
    if (purchase.state === 'pending') return '待采购审批';
    if (purchase.state === 'rejected') return '采购审批已退回';
    if (purchase.state === 'cancelled') return '合同已取消';
    if (purchase.amendments?.some(a => a.state === 'pending')) return '合同变更审批中';
    if (purchase.state === 'approved' && !purchase.supplierConfirmation) return '待供应商确认';
    if (purchase.state === 'approved' && purchase.received < purchase.quantity) return purchase.due && purchase.due < today ? '采购已逾交期' : '待收货/入库';
    return '';
  }
  if (base === 'production-board') {
    if (!can('production:read') || hiddenSections?.has('production')) return '';
    const prod = state.productions.find(item => item.id === route.id);
    if (!prod) return '';
    if (prod.closed) return '生产任务已关闭';
    if (state.fulfillment?.productionFacts.some(f => f.productionId === prod.id && f.hold)) return '生产异常暂停';
    if (prod.col === 'qc') return '待尾期 QC';
    if (prod.col !== 'done' && prod.due && prod.due < today) return '生产已逾交期';
    if (prod.col === 'done') return '已完工待出运';
    return '';
  }
  if (base === 'shipments') {
    if (!can('shipments:read') || hiddenSections?.has('shipments')) return '';
    const shipment = state.fulfillment?.shipments.find(item => item.id === route.id);
    if (!shipment) return '';
    if (shipment.state === 'cancelled') return '出运已取消';
    if (shipment.returned) return '出运单已退回';
    if (shipment.state === 'preparing' && !shipment.handoff) return '待提交交接';
    if (shipment.state === 'preparing' && shipment.handoff && !shipment.accepted) return '待物流接手';
    if (shipment.state === 'preparing') return '备货/订舱准备中';
    if (shipment.state === 'ready') return '待离港发运';
    if (shipment.state === 'departed' && !shipment.delivered) return '已离港待签收';
    if (shipment.state === 'departed' && shipment.delivered) return '客户已签收';
    return '';
  }
  if (route.view === 'development/detail') {
    if (!can('products:read') || hiddenSections?.has('products')) return '';
    const dev = state.devs.find(item => item.id === route.id);
    if (!dev) return '';
    if (dev.closure) return '已结案';
    if (dev.due && dev.due < today && dev.stage < 4) return '开发已逾交期';
    return '';
  }
  if (base === 'invoices') {
    if (!can('invoices:read') || hiddenSections?.has('receivables')) return '';
    const inv = state.invoices.find(item => item.id === route.id);
    if (!inv) return '';
    if (inv.voidedAt) return '已作废';
    if (inv.financeStatus === 'pending') return '待财务确认';
    if (inv.financeStatus === 'rejected') return '财务已驳回';
    if (inv.open > 0 && inv.due && inv.due < today) return '已逾期未收款';
    if (inv.open > 0) return '待收款核销';
    return '';
  }
  if (base === 'qc-workbench') {
    if (!can('qc:read') || hiddenSections?.has('qc')) return '';
    const task = state.fulfillment?.qcTasks.find(item => item.id === route.id);
    if (!task) return '';
    if (task.state === 'pending') return '待领单检验';
    if (task.state === 'working') return '检验进行中';
    if (task.state === 'blocked') return 'QC 不合格待处置';
    if (task.state === 'awaiting_business') return '待业务确认放行';
    return '';
  }
  if (base === 'customs') {
    if (!can('customs:read') || hiddenSections?.has('customs')) return '';
    const record = state.fulfillment?.customs.find(item => item.id === route.id);
    if (!record) return '';
    if (record.status === 'draft') return '报关草稿待提交';
    if (record.status === 'submitted') return '已申报待放行';
    if (record.status === 'cleared') return '已通关放行';
    return '';
  }
  if (base === 'payment-vouchers') {
    if (can('invoices:read') && can('vouchers:read') && !hiddenSections?.has('payables')) {
      const req = state.payables?.requests?.find(item => item.id === route.id);
      if (req) {
        if (req.state === 'pending') return '待付款审批';
        if (req.state === 'rejected') return '付款审批已退回';
        if (req.state === 'approved') return '已批待付款';
        if (req.state === 'paid') return '已付款';
        return '';
      }
      const bill = state.payables?.bills.find(item => item.id === route.id);
      if (bill) {
        if (bill.state === 'open') return '待付款核销';
        if (bill.state === 'void') return '已作废';
        return '';
      }
      const settlement = state.payables?.settlements?.find(item => item.id === route.id);
      if (settlement) {
        if (settlement.state === 'pending') return '待财务复核确认';
        if (settlement.state === 'confirmed') return '结算已确认';
        if (settlement.state === 'returned') return '结算已退回';
        if (settlement.state === 'reversed') return '结算已冲回';
        return '';
      }
      const plan = state.payables?.plans?.find(item => item.id === route.id);
      if (plan) {
        if (plan.state === 'cancelled') return '付款计划已取消';
        return '有效付款计划';
      }
    }
    if (can('invoices:read') && can('vouchers:read') && !hiddenSections?.has('receipts')) {
      const receipt = state.receipts.find(item => item.id === route.id);
      if (receipt) {
        if (receipt.state === 'unmatched') return '未匹配待核销';
        if (receipt.state === 'suggested') return '待确认匹配';
        if (receipt.state === 'matched') return '已核销到账';
        return '';
      }
    }
    if (can('invoices:read') && !hiddenSections?.has('receivables')) {
      const inv = state.invoices.find(item => item.id === route.id);
      if (inv) {
        if (inv.voidedAt) return '已作废';
        if (inv.financeStatus === 'pending') return '待财务确认';
        if (inv.financeStatus === 'rejected') return '财务已驳回';
        if (inv.open > 0 && inv.due && inv.due < today) return '已逾期未收款';
        if (inv.open > 0) return '待收款核销';
        return '';
      }
    }
    if (can('vouchers:read') && !hiddenSections?.has('payments')) {
      const payment = state.payments.find(item => item.id === route.id);
      if (payment) {
        if (payment.reversalOf) return '已冲回凭证';
        if (state.payments.some(p => p.reversalOf === payment.id)) return '已冲回';
        return '';
      }
    }
    return '';
  }
  if (base === 'quotations') {
    if (!can('quotations:read') || hiddenSections?.has('quotations')) return '';
    const quote = state.market?.quotations?.find(item => item.id === route.id);
    if (!quote) return '';
    if (quote.status === 'Voided') return '报价已作废';
    if (quote.status === 'Expired') return '报价已过期';
    if (quote.status === 'Rejected') return '客户已拒绝';
    if (quote.approval?.status === 'pending') return '报价审批中';
    if (quote.approval?.status === 'rejected') return '报价审批已退回';
    if (quote.status === 'Draft') return quote.requiresApproval ? '草稿待提审' : '草稿待发出';
    if (quote.status === 'Sent') return quote.validUntil && quote.validUntil < today ? '报价已过有效期' : '已发送待客户确认';
    if (quote.status === 'Accepted') {
      const hasPending = Array.isArray(quote.lines) && quote.lines.length > 0
        ? quotationPendingLines(quote).length > 0
        : !quote.convertedOrderId;
      return hasPending ? '已接受待转订单' : '已转正式订单';
    }
    return '';
  }
  if (base === 'claims') {
    if (!can('aftersales:read') || hiddenSections?.has('claims')) return '';
    const claim = state.platform?.claims?.find(item => item.id === route.id);
    if (!claim) return '';
    if (claim.state === 'Cancelled') return '索赔已取消';
    if (claim.state === 'Closed') return '索赔已结案';
    const activeDisps = (claim.dispositions ?? []).filter(d => !d.supersededById && d.state !== 'Cancelled');
    if (activeDisps.some(d => d.state === 'pending')) return '处置方案审批中';
    if (activeDisps.some(d => d.state === 'rejected')) return '处置方案已退回';
    if (activeDisps.some(d => d.state === 'approved')) return '处置已批待执行';
    if (claim.state === 'Registered') return '已登记待定责处置';
    if (claim.state === 'Processing') return '索赔处理中';
    return '';
  }
  if (base === 'risks') {
    if (!can('risk:read') || hiddenSections?.has('risks')) return '';
    const risk = state.platform?.risks?.find(item => item.id === route.id);
    if (!risk || isRiskSourceHidden(state, risk.source, { canReadCustomers: can('relations:read'), canReadSuppliers: can('suppliers:read') }, risk.signalKey)) return '';
    if (risk.state === 'Resolved') return '风险已闭环';
    if (risk.escalations?.some(e => e.decision === 'pending')) return '放行/关闭审批中';
    if (risk.state === 'Escalated') return '风险已升级待决策';
    if (risk.planDue && risk.planDue < today) return '整改已逾期限';
    if (risk.state === 'Open') return '风险待确认响应';
    if (risk.state === 'Acknowledged' || risk.state === 'InProgress') return '风险整改跟进中';
    return '';
  }
  return '';
}

const ROLE_HOME_SUGGESTIONS: Record<ManualRoleKey, string[]> = {
  finance: ['财务今日工作从哪开始', '帮我登记一笔银行到账并核销', '应付账单怎么发起付款申请'],
  logistics: ['查看本周出运计划', '后勤怎么接手本票、装箱并完成单证准备', '报关单草稿如何提交并放行'],
  sales: ['带我新建一笔面料订单', '面料工艺核价怎么算', '采购合同如何提审并给供应商确认'],
  sales_manager: ['当前待我审批的事项怎么快速核对', '客户冻结后怎么审批带风险放行', '团队周报怎么生成并存档'],
  qc: ['如何登记检验报告与 AQL 结论', '产前样评审与大货巡检怎么推进', '生产异常暂停怎么跟进恢复'],
  admin: ['新公司上线初始化怎么配', '怎么配置审批流与岗位权限', '今天有哪些逾期或紧急待办'],
};

/** 按当前业务页面、分区、员工岗位与单据卡点生成 2–3 条贴合语境的智能建议提问（仅空对话时展示）。 */
export function buildAiSuggestions(route: Route, statusSummary: string, role?: ManualRoleKey | null): string[] {
  const base = route.view.split('/')[0];
  const section = (route.section ?? "").trim().toLowerCase();
  const pick = (...items: Array<string | null | undefined | false>): string[] =>
    [...new Set(items.filter((item): item is string => Boolean(item && item.trim())))].slice(0, 3);
  const isFinance = role === 'finance';
  const isQc = role === 'qc';
  const isLogistics = role === 'logistics';

  if (route.view === 'orders/detail') {
    if (isFinance) {
      const financeBlockers: Record<string, string> = {
        '存在逾期应收': '逾期应收怎么发起催收与核销',
        '草稿待提审': '主单审批前需要核对哪些收款与条款',
        '待主单审批': '主单审批前需要核对哪些收款与条款',
        '取消审批中': '订单变更或取消对已开票收款有什么影响',
        '变更审批中': '订单变更或取消对已开票收款有什么影响',
      };
      return pick(
        own(financeBlockers, statusSummary),
        '核对这张订单的收款进度与发票核销',
        '核对交期与收款条件',
      );
    }
    if (isQc) {
      const qcBlockers: Record<string, string> = {
        'QC 待整改/处置': 'QC 不合格如何办理返工或让步放行',
        '待尾期 QC': '尾期 QC 怎么推进并放行出运',
        '生产异常暂停': '生产暂停期间怎么跟进恢复与交期',
      };
      return pick(
        own(qcBlockers, statusSummary),
        '查看这张订单的检验任务与 AQL 结论',
        '有哪些阻塞项待处理',
      );
    }
    if (isLogistics) {
      const logisticsBlockers: Record<string, string> = {
        '待排入出运计划': '这张订单的装箱单证和出运交接需要准备什么',
        '待尾期 QC': '尾期 QC 放行后怎么衔接单证与订舱',
        'QC 待整改/处置': '尾期 QC 放行后怎么衔接单证与订舱',
        '已过客户交期': '临期订单怎么协调船期与出运安排',
        '生产已逾交期': '临期订单怎么协调船期与出运安排',
      };
      return pick(
        own(logisticsBlockers, statusSummary),
        '查看这张订单的出运批次与单证进度',
        '有哪些阻塞项待处理',
      );
    }
    const blockerPrompts: Record<string, string> = {
      '草稿待提审': '提交主单审批前需要补全哪些资料',
      '待主单审批': '主单审批前需要核对哪些资料',
      '审批已退回': '退回后如何修改并重新提审',
      '取消审批中': '取消审批期间需要核对哪些履约影响',
      '变更审批中': '变更审批期间如何跟进已下达的生产采购',
      '变更已退回': '退回后如何修改并重新提审',
      '待尾期 QC': '尾期 QC 怎么推进并放行出运',
      'QC 待整改/处置': 'QC 不合格如何办理返工或让步放行',
      '生产异常暂停': '生产暂停期间怎么跟进恢复与交期',
      '生产已逾交期': '生产逾交期怎么协调工厂排期与通知客户',
      '待排入出运计划': '这张订单怎么安排出运计划',
      '待下达采购/生产': '订单批准后怎么下达采购或委外合同',
      '存在逾期应收': '逾期应收怎么发起催收与核销',
      '已过客户交期': '已过交期订单如何协调出运并同步客户',
    };
    const lead = own(blockerPrompts, statusSummary);
    return lead
      ? pick(lead, '这张订单下一步该做什么', '有哪些阻塞项待处理')
      : ['这张订单下一步该做什么', '有哪些阻塞项待处理', '核对交期与收款条件'];
  }
  if (route.view === 'orders/new') return ['新建订单必填哪些合同信息', '成衣和面料订单录入有什么区别', '怎么从报价单转成正式订单'];
  if (route.view === 'orders') return ['如何筛选逾期或待审批订单', '怎么批量导入订单条目', '订单从建单到出运完整流程'];
  if (route.view === 'development/detail') return ['这个开发案下一步怎么推进', '如何记录样品确认或进入转档'];
  if (base === 'development') return ['怎么发起新开发案或寻样', '多厂比样与轮次版本怎么管理'];
  if (base === 'cockpit') return (role && own(ROLE_HOME_SUGGESTIONS, role)) ?? ['按我的岗位怎么上手', '根据当前事实建议下一步', '今天有哪些逾期或紧急待办'];
  if (base === 'quotations') {
    if (isFinance || isQc || isLogistics) {
      return pick('根据当前事实建议下一步', '哪些信息还需要核实');
    }
    const quoteBlockers: Record<string, string> = {
      '草稿待提审': '报价低于毛利红线提审前要准备哪些测算说明',
      '草稿待发出': '报价草稿发出前需要核对哪些条款与有效期',
      '报价审批中': '报价审批重点关注哪些毛利与交期风险',
      '报价审批已退回': '报价审批退回后怎么调整单价或条款重提',
      '报价已过有效期': '已过有效期的报价单如何更新价格重发',
      '已发送待客户确认': '客户反馈议价后怎么维护新版本报价',
      '已接受待转订单': '客户已接受的报价怎么一键转为正式订单',
    };
    return pick(own(quoteBlockers, statusSummary), '报价单怎么核算利润并转订单', '低于毛利红线需要走什么审批');
  }
  if (base === 'pricing') return ['如何维护面料工艺核价与参考价', '成本项与目标毛利怎么设置'];
  if (base === 'procurement') {
    if (isFinance || isQc) {
      return pick('根据当前事实建议下一步', '哪些信息还需要核实');
    }
    const procurementBlockers: Record<string, string> = {
      '草稿待提审': '采购合同提审前需要核对哪些条款与价格',
      '待采购审批': '采购合同审批前重点核对哪些信息',
      '采购审批已退回': '采购审批退回后如何修改并重新提审',
      '合同变更审批中': '采购合同变更审批期间如何跟进执行',
      '待供应商确认': '怎么跟进供应商确认并回传签章合同',
      '采购已逾交期': '采购逾交期怎么催交或登记交期变更',
      '待收货/入库': '怎么登记采购到货、来料检验与入库',
    };
    return pick(own(procurementBlockers, statusSummary), '采购合同如何提审并给供应商确认', '收货入库与合同变更怎么操作');
  }
  if (base === 'production-board') {
    const prodBlockers: Record<string, string> = {
      '生产异常暂停': '生产暂停期间怎么跟进恢复与交期',
      '待尾期 QC': '尾期 QC 怎么推进并放行出运',
      '生产已逾交期': '生产逾交期怎么协调工厂排期与通知客户',
      '已完工待出运': isQc ? '产前样评审与大货巡检怎么推进' : isLogistics ? '大货完工后怎么衔接订舱、装箱与单证' : '大货完工后怎么安排出运计划与交接',
    };
    return isQc
      ? pick(own(prodBlockers, statusSummary), '产前样评审与大货巡检怎么推进', '尾期 QC 怎么推进并放行出运')
      : pick(own(prodBlockers, statusSummary), '生产排期与尾期 QC 怎么衔接', '遇到工厂延期或异常暂停怎么处理');
  }
  if (base === 'qc-workbench') {
    if (!isQc && role !== 'admin' && role !== 'sales_manager') {
      return pick(
        statusSummary === '待业务确认放行' ? '待业务确认放行的检验单怎么推进结案' : undefined,
        statusSummary === 'QC 不合格待处置' ? 'QC 不合格如何办理返工或让步放行' : undefined,
        '根据当前事实建议下一步',
        '哪些信息还需要核实',
      );
    }
    const qcBlockers: Record<string, string> = {
      '待领单检验': '领单后如何按检验标准登记抽检结果',
      '检验进行中': '如何登记检验报告与 AQL 结论',
      'QC 不合格待处置': 'QC 不合格如何办理返工或让步放行',
      '待业务确认放行': '待业务确认放行的检验单怎么推进结案',
    };
    return pick(own(qcBlockers, statusSummary), '如何登记检验报告与 AQL 结论', 'QC 不合格的返工或让步放行流程');
  }
  if (base === 'shipments') {
    if (isFinance || isQc) {
      return pick(
        statusSummary === '已离港待签收' ? '已离港批次怎么跟踪到港签收与开票收款' : undefined,
        '查看这张订单的出运批次与单证进度',
        '根据当前事实建议下一步',
      );
    }
    const shipBlockers: Record<string, string> = {
      '出运单已退回': isLogistics ? '退回的出运单需要业务补齐哪些资料' : '出运单被后勤退回后如何补齐资料重交',
      '待提交交接': isLogistics ? '怎么跟进业务尽快提交本票出运交接' : '提交后勤交接前需要补齐哪些装箱与单证信息',
      '待物流接手': isLogistics ? '后勤怎么接手本票、装箱并完成单证准备' : '移交后勤后怎么跟踪接手与订舱进度',
      '备货/订舱准备中': '备货与订舱阶段需要完成哪些 CI/PL 与报关准备',
      '待离港发运': isLogistics || role === 'admin' ? '登记实际离港前需要核对哪些报关与提单信息' : '移交后勤后怎么跟踪接手与订舱进度',
      '已离港待签收': '已离港批次怎么跟踪到港签收与开票收款',
    };
    const lead = own(shipBlockers, statusSummary);
    if (section === 'plans') {
      return isLogistics
        ? pick(lead, '查看当前出运计划并预估订舱与柜型安排', '移交后勤、装箱单与离港怎么操作')
        : pick(lead, '怎么从出运计划转为正式出运', '跨多张订单怎么拼柜排期并跟踪待发余量');
    }
    return isLogistics
      ? pick(lead, '后勤怎么接手本票、装箱并完成单证准备', '移交后勤、装箱单与离港怎么操作')
      : pick(lead, '怎么从出运计划转为正式出运', '移交后勤、装箱单与离港怎么操作');
  }
  if (base === 'customs') {
    if (role === 'sales' || isQc) {
      return pick(
        statusSummary === '已通关放行' ? '报关放行后怎么衔接出口退税与离港归档' : undefined,
        '查看这张订单的出运批次与单证进度',
        '根据当前事实建议下一步',
      );
    }
    const customsBlockers: Record<string, string> = {
      '报关草稿待提交': '报关单草稿提交前需要补齐哪些商品归类与要素',
      '已申报待放行': '报关已申报后如何登记放行与回传报关单',
      '已通关放行': '报关放行后怎么衔接出口退税与离港归档',
    };
    const lead = own(customsBlockers, statusSummary);
    if (section === 'rebate') return pick(lead, '出口退税申报前怎么核对进项专票与报关单', '退税到账后如何登记勾稽与核对差额');
    if (section === 'lc') return pick(lead, '信用证交单前需要核对哪些不符点与期限', '信用证押汇与收汇核销怎么跟进');
    return pick(lead, '报关单草稿如何提交并放行', '出口退税与信用证单据怎么核对');
  }
  if (base === 'invoices') {
    if (!isFinance && role !== 'admin' && role !== undefined && role !== null) {
      return pick(
        statusSummary === '待财务确认' ? '待财务确认的发票怎么推进确认与入账' : undefined,
        statusSummary === '财务已驳回' ? '财务驳回的发票如何修正后重新提交' : undefined,
        statusSummary === '已逾期未收款' ? '逾期应收怎么发起催收与核销' : undefined,
        '核对这张订单的收款进度与发票核销',
        '根据当前事实建议下一步',
      );
    }
    const invoiceBlockers: Record<string, string> = {
      '待财务确认': isFinance ? '财务确认商业发票前需要核对哪些明细与金额' : '待财务确认的发票怎么推进确认与入账',
      '财务已驳回': '财务驳回的发票如何修正后重新提交',
      '已逾期未收款': '逾期应收怎么发起催收与核销',
      '待收款核销': '如何登记客户收款并核销发票',
    };
    return pick(own(invoiceBlockers, statusSummary), '如何登记客户收款并核销发票', '逾期应收与扣费尾差怎么处理');
  }
  if (base === 'payment-vouchers') {
    if (!isFinance && role !== 'admin' && role !== undefined && role !== null) {
      return pick(
        statusSummary === '待付款审批' ? '付款审批前需要核对哪些合同、发票与档位' : undefined,
        statusSummary === '付款审批已退回' ? '付款申请被退回后如何修改并重新提交' : undefined,
        '核对这张订单的收款进度与发票核销',
        '根据当前事实建议下一步',
      );
    }
    const financeBlockers: Record<string, string> = {
      '待付款审批': '付款审批前需要核对哪些合同、发票与档位',
      '付款审批已退回': '付款申请被退回后如何修改并重新提交',
      '待付款核销': '已批应付账单怎么登记实付并生成凭证',
    };
    const lead = own(financeBlockers, statusSummary);
    if (section === 'accounts') {
      return pick(lead, '如何登记月末汇率并办理期末调汇', '外币结汇与账户互转怎么记账', '期末结账前需要核对哪些银行与往来账项');
    }
    if (section === 'payables') {
      return pick(lead, '应付账单怎么发起付款申请', '付款分档审批与冲回怎么操作', '供应商结算与预付款冲抵怎么核销');
    }
    if (section === 'records') {
      return pick(lead, '怎么批量导入银行流水并匹配收付款', '如何按期间导出会计凭证归档');
    }
    return pick(lead, '如何登记银行到账并核销客户发票', '怎么批量导入银行流水并匹配应收', '逾期应收与扣费尾差怎么处理');
  }
  if (base === 'crm') return ['如何维护客户信用与交易条款', '商机跟进与报价怎么联动'];
  if (base === 'approvals') return ['当前待我审批的事项怎么快速核对', '审批退回后业务员如何修改重提'];
  if (base === 'dashboard') return ['团队周报怎么生成并存档', '怎么对逾期订单或应收发起督办'];
  if (base === 'claims') {
    const claimBlockers: Record<string, string> = {
      '已登记待定责处置': '客诉索赔如何定责并拟定补发或赔付方案',
      '处置方案审批中': '索赔处置审批前需要补充哪些检验或费用凭证',
      '处置方案已退回': '索赔处置退回后如何调整金额与责任分摊',
      '处置已批待执行': '已批复的索赔处置怎么执行赔付、补发或供应商扣款',
      '索赔处理中': '索赔处理进度怎么推进至结案闭环',
    };
    return pick(own(claimBlockers, statusSummary), '客诉索赔如何定责并安排补发或赔付', '索赔扣款怎么关联供应商结算');
  }
  if (base === 'samples') return ['样品入库、借出与寄样怎么登记', '船头样与大货出运怎么关联'];
  if (base === 'suppliers') return ['如何新增供应商档案并配置结算账户', '怎么维护供应商评级与合作状态'];
  if (base === 'inventory') return ['采购收货入库与生产发料怎么登记', '库存调拨、锁定与盘点怎么操作'];
  if (base === 'products') return ['如何从已通过 QC 的开发版本转数字档案', '怎么维护产品规格、面料成分与多厂参考价'];
  if (base === 'bom') return ['如何建立并确认产品或订单 BOM 成本单', 'BOM 单耗、损耗率与加工费怎么核算'];
  if (base === 'document-center') return ['如何生成并签发 PI、CI 和装箱单', '单据签发、盖章与驳回重改怎么操作'];
  if (base === 'risks') {
    const riskBlockers: Record<string, string> = {
      '放行/关闭审批中': '带风险放行或关闭审批需要核对哪些整改证据',
      '风险已升级待决策': '升级风险怎么由主管评估并安排放行或止损',
      '整改已逾期限': '已逾期的风险整改计划怎么督办并更新进度',
      '风险待确认响应': '新触发的风险预警怎么认领并制定整改计划',
      '风险整改跟进中': '风险整改完成后怎么提交验证并闭环解除',
    };
    return pick(own(riskBlockers, statusSummary), '当前高风险预警怎么按优先级处置', '风险整改闭环与解除放行怎么操作');
  }
  if (base === 'emails') return ['怎么将客户邮件关联到订单作为确认依据', '智能邮箱自动收件与起草外发怎么用'];
  if (base === 'reports') return ['如何查看毛利、收支与应收账龄报表', '怎么配置周期报表定时订阅发送'];
  if (base === 'company-settings' || base === 'settings' || base === 'workspace-settings') return ['如何维护公司抬头、银行账户与审批流', '怎么为新员工分配岗位权限与业务范围'];
  if (base === 'data-center') return ['怎么批量导入导出客户、产品与期初台账', '数据模板校验失败时如何快速定位修改'];
  return (role && own(ROLE_HOME_SUGGESTIONS, role)) ?? ['根据当前事实建议下一步', '哪些信息还需要核实'];
}

function crumbsFor(route: Route, go: (view: string, id?: string) => void, objectLabel?: string, versionLabel?: string): Crumb[] {
  if (COMPANY_ADMIN_VIEWS.has(route.view)) return [{ label: '公司管理' }];
  if (route.view === 'hr') return [{ label: '人事管理' }];
  if (route.view === 'platform-admin') return [{ label: '平台运营', hideOnMobile: true }, { label: '平台管理' }];
  const base = route.view.split('/')[0], mod = getModuleByView(base as View);
  const label = (mod && productName(mod)) ?? own(LABELS, base) ?? base;
  if (!mod && !own(PAGES, route.view) && (!Object.prototype.hasOwnProperty.call(LABELS, base) || base === 'design-system' || base === 'states')) return [{ label: '页面不存在' }];
  const crumbs: Crumb[] = [{ label: mod ? (own(GROUPS, mod.nav.group) ?? mod.nav.group) : base === 'account' || base === 'company-settings' || base === 'workspace-settings' || base === 'approvals' || base === 'notifications' || base === 'search' ? '我的事务' : '设计系统', hideOnMobile: true }];
  if (route.view.includes('/')) {
    crumbs.push({ label, onClick: () => go(base) });
    crumbs.push(route.view.endsWith('/new') ? { label: base === 'orders' ? '新建订单' : route.id ? '继续开发草稿' : developmentCreateLabel(route.section) } : { label: objectLabel || route.id || '未指定对象', mono: true });
    if (route.versionId) crumbs.push({ label: versionLabel || route.versionId, mono: true });
  } else crumbs.push({ label });
  return crumbs;
}
function PageIdlePreloads({ sections, platformOnly, platformCompany }: { sections: NavSection[]; platformOnly: boolean; platformCompany: boolean }) {
  const session = useMistSession();
  const { loading } = useMistWorkspace();
  // Suspense removes layout effects while a new foreground page is still loading.
  React.useLayoutEffect(() => {
    if (session.status !== 'authenticated' || session.user?.mustChangePassword || (!platformOnly && loading)) return;
    const navViews = sections.flatMap(section => section.items.map(item => item.id));
    const navSet = new Set(navViews);
    const prioritized: string[] = [];
    for (const view of IDLE_PRELOAD_PRIORITY) {
      if (navSet.has(view) || (view === 'approvals' && canOpenMistView({ view }, { canAccessView: session.canAccessView, hasPermission: session.hasPermission, platformOperator: session.user?.platformRole === 'platform_admin', platformCompany: Boolean(platformCompany) }, REFERENCE_PREVIEW))) {
        prioritized.push(view);
      }
    }
    for (const view of navViews) {
      if (prioritized.length >= MAX_IDLE_PRELOAD_PAGES) break;
      if (!prioritized.includes(view)) prioritized.push(view);
    }
    const pages = prioritized.slice(0, MAX_IDLE_PRELOAD_PAGES).map(view => own(PAGES, view)).filter((page): page is React.FC => !!page);
    if (platformOnly) pages.push(PlatformSettingsPage);
    if (platformCompany) pages.push(PlatformCompanySettingsPage);
    return preloadPagesWhenIdle(pages);
  }, [sections, session.status, session.sessionKey, session.user?.mustChangePassword, session.canAccessView, session.hasPermission, session.user?.platformRole, platformOnly, platformCompany, loading]);
  return null;
}

type WorkspaceProps = { theme: ThemeMode; locale: InterfaceLocale; toggleTheme: () => void };
type GuideContinuationHandler = (context: AiGuideContinuationContext) => Promise<AiGuideContinuationResult>;

export function resolveCurrentAiSource(
  route: Route,
  state: ReturnType<typeof useMistWorkspace>['state'],
  session: Pick<ReturnType<typeof useMistSession>, 'canAccessView' | 'hasPermission'> & { user?: { id?: string } | null },
  hiddenSections?: ReadonlySet<string>,
  me?: string,
) {
  if (!route.id || !state) return null;
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const hiddenSide = hiddenSideContactData(state, canReadCustomers, canReadSuppliers);
  const hiddenNames = collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSide.hiddenTerms);
  const maskLabel = (text: string) => (hiddenNames.length ? replaceHiddenCounterpartyNames(text, hiddenNames) : text);
  const actorId = me ?? session.user?.id ?? '';
  const routeBase = route.view.split('/')[0];
  if (routeBase === 'orders' && session.canAccessView('orders' as View) && session.hasPermission('orders:read') && !hiddenSections?.has('orders')) {
    const row = state.orders.find(item => item.id === route.id);
    return row ? { id: 'orders:' + row.id, label: row.code, view: 'orders/detail', entityId: row.id } : null;
  }
  if (routeBase === 'invoices' && session.canAccessView('invoices' as View) && session.hasPermission('invoices:read') && !hiddenSections?.has('receivables')) {
    const row = state.invoices.find(item => item.id === route.id);
    return row ? { id: 'invoices:' + row.id, label: row.code, view: 'invoices', entityId: row.id } : null;
  }
  if (routeBase === 'risks' && session.canAccessView('risks' as View) && session.hasPermission('risk:read') && !hiddenSections?.has('risks')) {
    const row = state.platform?.risks.find(item => item.id === route.id);
    if (!row || isRiskSourceHidden(state, row.source, { canReadCustomers, canReadSuppliers }, row.signalKey)) return null;
    return { id: 'risks:' + row.id, label: maskLabel(row.title), view: 'risks', entityId: row.id };
  }
  if (routeBase === 'crm' && session.canAccessView('crm' as View) && canReadCustomers && !hiddenSections?.has('relations')) {
    const row = state.customers.find(item => item.id === route.id);
    return row ? { id: 'customers:' + row.id, label: row.name, view: 'crm', entityId: row.id } : null;
  }
  if (routeBase === 'procurement' && session.canAccessView('procurement' as View) && session.hasPermission('procurement:read') && !hiddenSections?.has('procurement')) {
    const row = state.fulfillment?.purchases.find(item => item.id === route.id && item.state !== 'cancelled');
    return row ? { id: 'purchases:' + row.id, label: row.code, view: 'procurement', entityId: row.id } : null;
  }
  if ((routeBase === 'shipments' || routeBase === 'shipping-plans' || routeBase === 'shippingPlans') && session.canAccessView('shipments' as View) && session.hasPermission('shipments:read') && !hiddenSections?.has('shipments')) {
    const row = state.fulfillment?.shipments?.find(item => item.id === route.id && item.state !== 'cancelled');
    if (row) return { id: 'shipments:' + row.id, label: row.code, view: 'shipments', entityId: row.id };
    const plan = state.fulfillment?.shippingPlans?.find(item => item.id === route.id && item.state !== 'cancelled');
    return plan ? { id: 'shippingPlans:' + plan.id, label: plan.code, view: 'shipments', entityId: plan.id } : null;
  }
  if (routeBase === 'customs' && session.canAccessView('customs' as View)) {
    if (session.hasPermission('customs:read') && !hiddenSections?.has('customs')) {
      const row = state.fulfillment?.customs?.find(item => item.id === route.id);
      if (row) return { id: 'customs:' + row.id, label: row.code, view: 'customs', entityId: row.id };
    }
    if (session.hasPermission('tax:read') && !hiddenSections?.has('exportRebate')) {
      const rebate = state.exportRebate?.claims?.find(item => item.id === route.id);
      if (rebate) return { id: 'exportRebate:' + rebate.id, label: rebate.code, view: 'customs', entityId: rebate.id };
    }
    return null;
  }
  if (routeBase === 'document-center' && session.canAccessView('document-center' as View) && session.hasPermission('customs:read') && !hiddenSections?.has('customs')) {
    const row = state.fulfillment?.documents?.find(item => item.id === route.id);
    return row ? { id: 'documents:' + row.id, label: maskLabel(row.number || row.title || row.type), view: 'document-center', entityId: row.id } : null;
  }
  if (routeBase === 'bom' && session.canAccessView('bom' as View) && session.hasPermission('bom:read') && !hiddenSections?.has('bom')) {
    const row = state.platform?.boms?.find(item => item.id === route.id);
    return row ? { id: 'boms:' + row.id, label: row.code, view: 'bom', entityId: row.id } : null;
  }
  if (routeBase === 'emails' && session.canAccessView('emails' as View) && session.hasPermission('emails:read') && !hiddenSections?.has('email')) {
    const row = state.email?.messages?.find(item => item.id === route.id && item.folder !== 'trash');
    if (!row || messageTouchesHiddenSide(state, row, canReadCustomers, canReadSuppliers, hiddenSide)) return null;
    return { id: 'emails:' + row.id, label: maskLabel(row.subject || '（无主题邮件）'), view: 'emails', entityId: row.id };
  }
  if (routeBase === 'calendar' && session.canAccessView('calendar' as View)) {
    const row = state.calendar?.find(item => item.id === route.id);
    if (!row || !calendarVisibleTo(row, actorId)) return null;
    if (row.target && !canOpenCalendarTarget(row.target, {
      state,
      hiddenSections,
      canAccessView: session.canAccessView,
      hasPermission: session.hasPermission,
      canReadCustomers,
      canReadSuppliers,
    })) return null;
    return { id: 'calendar:' + row.id, label: maskLabel(row.title), view: 'calendar', entityId: row.id };
  }
  if (route.view === 'development/detail' && session.canAccessView('development' as View) && session.hasPermission('products:read') && !hiddenSections?.has('products')) {
    const row = state.devs.find(item => item.id === route.id);
    return row ? { id: 'developments:' + row.id, label: maskLabel(`${row.code} ${row.name}`.trim()), view: 'development/detail', entityId: row.id } : null;
  }
  if (routeBase === 'quotations' && session.canAccessView('quotations' as View) && session.hasPermission('quotations:read') && !hiddenSections?.has('quotations')) {
    const row = state.market?.quotations.find(item => item.id === route.id);
    return row ? { id: 'quotations:' + row.id, label: row.code, view: 'quotations', entityId: row.id } : null;
  }
  if (routeBase === 'production-board' && session.canAccessView('production-board' as View) && session.hasPermission('production:read') && !hiddenSections?.has('production')) {
    const row = state.productions.find(item => item.id === route.id && !item.closed);
    return row ? { id: 'productions:' + row.id, label: row.code, view: 'production-board', entityId: row.id } : null;
  }
  if (routeBase === 'samples' && session.canAccessView('samples' as View) && session.hasPermission('products:read') && !hiddenSections?.has('products')) {
    const row = state.fulfillment?.samples.find(item => item.id === route.id);
    return row ? { id: 'samples:' + row.id, label: maskLabel(`${row.code} ${row.name}`.trim()), view: 'samples', entityId: row.id } : null;
  }
  if (routeBase === 'claims' && session.canAccessView('claims' as View) && session.hasPermission('aftersales:read') && !hiddenSections?.has('claims')) {
    const row = state.platform?.claims.find(item => item.id === route.id);
    return row ? { id: 'claims:' + row.id, label: row.code, view: 'claims', entityId: row.id } : null;
  }
  if (routeBase === 'payment-vouchers' && session.canAccessView('payment-vouchers' as View) && session.hasPermission('invoices:read') && session.hasPermission('vouchers:read')) {
    if (!hiddenSections?.has('payables')) {
      const bill = state.payables?.bills.find(item => item.id === route.id && item.state !== 'void');
      if (bill) return { id: 'payableBills:' + bill.id, label: bill.code, view: 'payment-vouchers', entityId: bill.id };
      const req = state.payables?.requests?.find(item => item.id === route.id && item.state !== 'cancelled' && item.state !== 'rejected');
      if (req) return { id: 'paymentRequests:' + req.id, label: req.code, view: 'payment-vouchers', entityId: req.id };
      const settlement = state.payables?.settlements?.find(item => item.id === route.id && item.state !== 'cancelled' && item.state !== 'reversed');
      if (settlement) return { id: 'payableSettlements:' + settlement.id, label: settlement.code, view: 'payment-vouchers', entityId: settlement.id };
      const plan = state.payables?.plans?.find(item => item.id === route.id && item.state !== 'cancelled');
      if (plan) return { id: 'paymentPlans:' + plan.id, label: plan.code, view: 'payment-vouchers', entityId: plan.id };
    }
    if (!hiddenSections?.has('receipts')) {
      const receipt = state.receipts.find(item => item.id === route.id);
      if (receipt) return { id: 'receipts:' + receipt.id, label: receipt.code, view: 'payment-vouchers', entityId: receipt.id };
    }
    if (!hiddenSections?.has('receivables')) {
      const invoice = state.invoices.find(item => item.id === route.id && !item.voidedAt);
      if (invoice) return { id: 'invoices:' + invoice.id, label: invoice.code, view: 'payment-vouchers', entityId: invoice.id };
    }
    if (!hiddenSections?.has('payments')) {
      const payment = state.payments.find(item => item.id === route.id);
      if (payment) return { id: 'payments:' + payment.id, label: payment.code, view: 'payment-vouchers', entityId: payment.id };
    }
  }
  if (routeBase === 'suppliers' && session.canAccessView('suppliers' as View) && canReadSuppliers && !hiddenSections?.has('suppliers')) {
    const row = state.market?.suppliers.find(item => item.id === route.id);
    return row ? { id: 'suppliers:' + row.id, label: row.name, view: 'suppliers', entityId: row.id } : null;
  }
  if (routeBase === 'products' && session.canAccessView('products' as View) && session.hasPermission('products:read') && !hiddenSections?.has('products')) {
    const row = state.market?.products.find(item => item.id === route.id);
    return row ? { id: 'products:' + row.id, label: maskLabel(`${row.sku} ${row.name}`.trim()), view: 'products', entityId: row.id } : null;
  }
  if (routeBase === 'qc-workbench' && session.canAccessView('qc-workbench' as View) && session.hasPermission('qc:read') && !hiddenSections?.has('qc')) {
    const row = state.fulfillment?.qcTasks.find(item => item.id === route.id);
    return row ? { id: 'qcTasks:' + row.id, label: row.code, view: 'qc-workbench', entityId: row.id } : null;
  }
  if (routeBase === 'inventory' && session.canAccessView('inventory' as View) && session.hasPermission('inventory:read') && !hiddenSections?.has('inventory')) {
    const row = state.fulfillment?.stock.find(item => item.id === route.id);
    return row ? { id: 'stock:' + row.id, label: maskLabel(row.batchNumber ? `${row.batchNumber} ${row.name}`.trim() : row.name), view: 'inventory', entityId: row.id } : null;
  }
  if (routeBase === 'pricing' && session.canAccessView('pricing' as View) && session.hasPermission('pricing:read') && (session.hasPermission('sensitive:cost') || session.hasPermission('pricing:admin')) && !hiddenSections?.has('pricing')) {
    const row = state.platform?.fabricCostStandards?.find(item => item.id === route.id);
    return row ? { id: 'fabricCostStandards:' + row.id, label: canReadSuppliers && row.supplierName ? `${row.supplierName} v${row.version}`.trim() : `核价标准 v${row.version}`, view: 'pricing', entityId: row.id } : null;
  }
  return null;
}

const ROUTE_QUERY_KEYS = ['view','id','versionId','batchId','section','customerId','orderLineId','productionId','automationId','detail'] as const;
function replaceMistRoute(route: Route, options: GoOptions = {}) {
  const url = new URL(location.href);
  for (const key of ROUTE_QUERY_KEYS) {
    if (route[key]) url.searchParams.set(key, route[key]!); else url.searchParams.delete(key);
  }
  const rawDepth = Number(history.state?.mistDepth);
  const depth = Number.isFinite(rawDepth) ? rawDepth : 0;
  history.replaceState({ ...history.state, mistRoute: route, mistListState: isListState(route, options), mistDepth: depth }, '', url);
}

function VoiceCallLiveText({ fallback }: { fallback?: string }) {
  const live = useOptionalSharedPersonalAgentVoiceLiveText();
  const text = live?.transcript || live?.reply || fallback;
  return text ? <>{text}</> : null;
}

function AppInner({ theme, locale, toggleTheme, route, setRoute, continuationHandlerRef, agentSettledHandlerRef, navigateHandlerRef, pendingAgentRouteRef, hasUnsavedGuardRef, coPilotActiveViewRef }: WorkspaceProps & { route: Route; setRoute: React.Dispatch<React.SetStateAction<Route>>; continuationHandlerRef: React.MutableRefObject<GuideContinuationHandler | null>; agentSettledHandlerRef: React.MutableRefObject<((event: AiGuideSettledEvent) => void) | null>; navigateHandlerRef: React.MutableRefObject<((next: Route) => void) | null>; pendingAgentRouteRef: React.MutableRefObject<Route | null>; hasUnsavedGuardRef: React.MutableRefObject<(() => boolean) | null>; coPilotActiveViewRef: React.MutableRefObject<string | null> }) {
  const activeLocale = useInterfaceLanguage() ?? locale;
  const session = useMistSession(), toast = useToast(), workspace = useMistWorkspace(), aiGuide = useAiGuide(), claimedUpload = useClaimedUploadRecovery(), pendingClaimed = usePendingRecoveryClaimed(), pageFailures = usePageFailures();
  usePageFailureHost();
  const [hiddenNoticeKey, setHiddenNoticeKey] = React.useState('');
  const {state} = workspace;
  const platformOnly = session.user?.platformRole === 'platform_admin' && !session.user.roleIds?.length;
  const platformCompany = session.user?.platformCompany;
  const canAI = session.hasPermission('ai:chat') && !platformOnly && !platformCompany;
  const canCreateDevelopment = session.hasPermission('products:write');
  const [exitingSupport, setExitingSupport] = React.useState(false);
  const organization = useOrganizationContext(), teamView = useTeamView(session.user?.id ? `${session.user.companyId ?? 'local'}:${session.user.id}` : undefined, organization.teams);
  const [organizationOpen, setOrganizationOpen] = React.useState(false);
  const hiddenSectionKeys = React.useMemo(() => new Set(workspace.workspace?.access?.hidden?.map(section => section.key) ?? []), [workspace.workspace?.access?.hidden]);
  const notificationVisOptions = {
    me: session.user?.id ?? '',
    can: (permission: string) => session.hasPermission(permission),
    canReadCustomers: session.hasPermission('relations:read'),
    canReadSuppliers: session.hasPermission('suppliers:read'),
    hiddenSections: hiddenSectionKeys,
  };
  const visibleNotifications=visibleMistNotifications(state,view=>session.canAccessView(view as View),workspace.agentTaskNotices?.items,notificationVisOptions);
  const dailyDigest=mistDailyDigest(state,platformBusinessDate(businessNow()),view=>session.canAccessView(view as View),notificationVisOptions);
  const canDevelopment=session.canAccessView('development' as View), canOrders=session.canAccessView('orders' as View), canCustomers=session.canAccessView('crm' as View), canProduction=session.canAccessView('production-board' as View);
  // 已被服务端明确拒绝的操作提示属于原页面；换页后撤下，不让它带着“重新读取”跟到别的页面。
  const dismissRejection = workspace.dismissRejection;
  React.useEffect(() => { dismissRejection?.(); }, [route.view, route.id, dismissRejection]);
  const personalSection = personalSettingsSection(route);
  const documentTitle = pageDocumentTitle(personalSection ? 'account' : session.status === 'anonymous' && publicEntryForHost(location.host) === 'platform' ? 'platform-login' : route.view, { anonymous: session.status === 'anonymous', loading: session.status === 'loading', platformOnly, mustChangePassword: !session.localMode && session.user?.mustChangePassword, invitation: new URLSearchParams(location.search).get('kind') === 'invite' });
  React.useEffect(() => { document.title = localizedPageTitle(documentTitle); }, [documentTitle, activeLocale]);
  const scrollPosition = React.useRef<{ key: string; route: Route; list: boolean }>(null as never);
  if (!scrollPosition.current) { const list = typeof history.state?.mistListState === 'boolean' ? history.state.mistListState : isListState(route); scrollPosition.current = { key: scrollKeyOf(route, list), route, list }; }
  const [collapsed, setCollapsed] = React.useState(false);
  const [palette, setPalette] = React.useState(false), [query, setQuery] = React.useState('');
  const [ai, setAI] = React.useState(false);
  const [aiMinimized, setAiMinimized] = React.useState(false);
  React.useEffect(()=>{if(!canAI){setAI(false);setAiMinimized(false);}},[canAI]);
  const [notifications, setNotifications] = React.useState(false);
  const publicMode = publicEntryMode(route.view, session);
  React.useEffect(() => {
    if (!publicMode) return;
    setPalette(false);
    setAI(false);
    setAiMinimized(false);
    setNotifications(false);
    setOrganizationOpen(false);
  }, [publicMode]);
  // New unread notices pop a small card. The first snapshot after login or a company switch only sets the baseline.
  const [toastIds, setToastIds] = React.useState<string[]>([]);
  const seenNotices = React.useRef<{ scope: string; ids: Set<string>; agentSeeded: boolean } | null>(null);
  const noticeScope = session.sessionKey + ':' + (workspace.workspace?.id || '');
  const agentNoticesLoaded = !workspace.agentTaskNotices || Boolean(workspace.agentTaskNotices.loaded);
  const [activeAgentTask] = useXiaozhuActivity(workspace.workspace?.id, noticeScope, canAI);
  const agentActivityLabel = activeAgentTask ? uiText(xiaozhuActivityLabel(activeAgentTask)) : '';
  const unreadIds = visibleNotifications.filter(n => !n.readAt).map(n => n.id).join('|');
  React.useEffect(() => {
    const unread = visibleNotifications.filter(n => !n.readAt), seen = seenNotices.current;
    if (!state || !seen || seen.scope !== noticeScope) {
      seenNotices.current = { scope: noticeScope, ids: new Set(unread.map(n => n.id)), agentSeeded: agentNoticesLoaded };
      setToastIds([]);
      return;
    }
    if (!seen.agentSeeded && agentNoticesLoaded) {
      // /agent-task-notices 异步晚于 workspace state 返回时，首次加载仅补齐登录基线，不把历史未读弹成新通知。
      unread.filter(n => n.id.startsWith('agent-task:')).forEach(n => seen.ids.add(n.id));
      seen.agentSeeded = true;
    }
    const fresh = unread.filter(n => !seen.ids.has(n.id)).map(n => n.id);
    unread.forEach(n => seen.ids.add(n.id));
    if (!fresh.length || notifications) return;
    setToastIds(ids => [...new Set([...ids, ...fresh])]);
    if (canPlayNotificationSound()) playNotificationSound(fresh[0]);
  }, [unreadIds, noticeScope, !!state, agentNoticesLoaded]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { if (!toastIds.length) return; const timer = window.setTimeout(() => setToastIds([]), 6000); return () => window.clearTimeout(timer); }, [toastIds]);
  React.useEffect(() => { if (notifications) setToastIds([]); }, [notifications]);
  const toastItems = toastIds.map(id => visibleNotifications.find(n => n.id === id)).filter((n): n is NonNullable<typeof n> => !!n && !n.readAt && !(route.view === 'assistant' && n.id.startsWith('agent-task:')));
  const [msgs, setMsgs] = React.useState<ChatMessage[]>([]);
  const [aiBusy,setAiBusy]=React.useState(false),[aiUseRouteSource,setAiUseRouteSource]=React.useState(false);
  const [dismissedVoiceErr, setDismissedVoiceErr] = React.useState('');
  const aiScope=session.sessionKey+':'+(workspace.workspace?.id??'');
  React.useEffect(() => {
    const workspaceId = workspace.workspace?.id;
    if (!workspaceId || !state?.market?.products?.length || workspace.loading) return;
    const sessionScope = `${session.sessionKey}:${session.user?.id || ''}`;
    const scope = `${sessionScope}:${workspaceId}`;
    const files = new Map(state.files.map(file => [file.id, file]));
    // 只预取主图的抠图派生；补充图在用户切换到它时才按普通预览读取。
    const productPaths = state.market.products.flatMap(product => {
      const id = primaryImageId(files, product.fileIds), file = id ? files.get(id) : undefined; if (!file) return [];
      const base = workspace.fileUrl(file); return [`${base}?preview=cutout-thumb`, `${base}?preview=cutout-display`];
    });
    const developmentIds=[...state.devs,...state.versions].flatMap(owner=>{const id=primaryImageId(files,owner.fileIds);return id?[id]:[];});
    const developmentPaths=[...new Set(developmentIds)].flatMap(id=>{const file=files.get(id);return file?[`${workspace.fileUrl(file)}?preview=cutout-display`]:[];});
    const paths=[...productPaths,...developmentPaths];
    return schedulePrivateImagePrefetch(scope, paths, sessionScope);
  }, [session.sessionKey, session.user?.id, workspace.workspace?.id, workspace.loading, workspace.workspace?.revision]);
  React.useEffect(() => () => clearPrivateImages(), [session.sessionKey, workspace.workspace?.id]);
  const aiCurrent=React.useRef(aiScope);aiCurrent.current=aiScope;
  const voiceSessionScope=aiScope+':'+session.hasPermission('ai:chat');
  const voiceSessionScopeRef=React.useRef(voiceSessionScope);voiceSessionScopeRef.current=voiceSessionScope;
  const aiMounted=React.useRef(true),aiController=React.useRef<AbortController|null>(null),aiRun=React.useRef<symbol|null>(null),aiActiveReplyKeyRef=React.useRef<string|null>(null);
  const aiHistory=React.useRef<Array<{role:'user'|'assistant';content:string}>>([]);
  const voiceUiHistory=React.useRef<Array<{role:'user'|'assistant';content:string}>>([]);
  React.useEffect(()=>{
    const onVoiceSession=(event:Event)=>{
      const detail=(event as CustomEvent<{phase?:unknown;scope?:unknown}>).detail;
      if(typeof detail?.scope==='string'&&detail.scope&&detail.scope!==voiceSessionScopeRef.current)return;
      if(detail?.phase==='started'){
        voiceUiHistory.current=[];
      } else if(detail?.phase==='ended'||detail?.phase==='error'){
        pendingAssistantPromptRef.current=null;
      }
    };
    window.addEventListener('mist:xiaozhu-voice-session',onVoiceSession);
    return()=>window.removeEventListener('mist:xiaozhu-voice-session',onVoiceSession);
  },[]);
  const lastUserIntentRef=React.useRef('');
  const continuationControllerRef=React.useRef<AbortController|null>(null);
  const PENDING_ASSISTANT_PROMPT_TTL_MS = 15_000;
  const pendingAssistantPromptRef=React.useRef<{prompt:string;createdAt:number;options?:{autoStartGuide?:boolean;manualGuideOnly?:boolean;supersede?:boolean;origin?:'voice'|'drawer'}}|null>(null);
  const preloadGuideStepViews = React.useCallback((steps: readonly { action?: string; target?: string; view?: string; value?: string }[]) => {
    if (platformOnly || platformCompany) return;
    const seen = new Set<string>();
    for (const step of steps) {
      const candidates = [
        typeof step.view === 'string' ? step.view.trim() : '',
        step.action === 'navigate' && typeof step.value === 'string' ? step.value.trim() : '',
        typeof step.target === 'string' && step.target.startsWith('nav.') ? step.target.slice(4).trim() : '',
      ];
      for (const raw of candidates) {
        if (!raw) continue;
        const resolved = resolveAgentNavigateTarget(raw);
        const exactView = resolved?.view ?? raw.split(/[?]/)[0];
        const baseView = exactView.split('/')[0];
        for (const key of [exactView, baseView]) {
          if (!key || seen.has(key)) continue;
          seen.add(key);
          const component = own(PAGES, key);
          if (component) void preloadPage(component).catch(() => undefined);
        }
      }
    }
  }, [platformOnly, platformCompany]);
  React.useEffect(()=>{aiMounted.current=true;return()=>{aiMounted.current=false;aiController.current?.abort();continuationControllerRef.current?.abort();continuationControllerRef.current=null;pendingAssistantPromptRef.current=null;aiRun.current=null;aiActiveReplyKeyRef.current=null;};},[]);
  React.useEffect(()=>{aiController.current?.abort();aiController.current=null;continuationControllerRef.current?.abort();continuationControllerRef.current=null;pendingAssistantPromptRef.current=null;aiRun.current=null;aiActiveReplyKeyRef.current=null;coPilotActiveViewRef.current=null;aiHistory.current=[];voiceUiHistory.current=[];lastUserIntentRef.current='';setAiBusy(false);setAiUseRouteSource(false);},[aiScope,coPilotActiveViewRef]);
  React.useEffect(()=>{
    if(!aiGuide.activeGuide&&continuationControllerRef.current){
      continuationControllerRef.current.abort();
      continuationControllerRef.current=null;
    }
  },[aiGuide.activeGuide]);
  React.useEffect(()=>{
    setAiUseRouteSource(false);
  },[route.view,route.id]);
  const canManageCompany = workspace.workspace?.access?.canManageCompany ?? workspace.workspace?.access?.role === 'owner';
  const canTeamDashboard = !platformOnly && !platformCompany && session.canAccessView(View.Dashboard) && (canManageCompany || session.hasPermission('relations:admin'));
  const sections = useSections(activeLocale, canTeamDashboard);
  const mesModule = getModuleByView(View.MES);
  const canMes = !platformOnly && !platformCompany && !!mesModule && session.canAccessView(View.MES) && !sections.some(section => section.items.some(item => item.id === mesModule.id));
  // 侧栏「开发与寻样」回到本次会话最近查看的页签；未查看过时为「成衣开发」。
  const lastDevelopmentTab = React.useRef<DevelopmentListTab | null>(null);
  if (route.view === 'development') lastDevelopmentTab.current = developmentListTab(route.section);
  // ord7：未查看过时按本人所在业务线落页签：只属面料组的员工默认「面料开发」。
  const myGroups = workspace.state?.memberGroups?.find(g => g.userId === session.user?.id)?.groups ?? [];
  const defaultDevelopmentTab: DevelopmentListTab = myGroups.includes('fabric') && !myGroups.includes('garment') ? 'fabric' : 'garment';
  const {register:registerNavigationGuard,attempt:attemptNavigation,hasGuard:hasNavigationGuard}=usePageNavigationController();
  const hasNavigationGuardRef = React.useRef(hasNavigationGuard);
  hasNavigationGuardRef.current = hasNavigationGuard;
  const aiBusyRef = React.useRef(aiBusy);
  aiBusyRef.current = aiBusy;
  hasUnsavedGuardRef.current = hasNavigationGuard;
  React.useEffect(() => {
    setChunkRecoveryUnsavedGuard(() => Boolean(hasNavigationGuardRef.current() || aiBusyRef.current));
    return () => {
      hasUnsavedGuardRef.current = null;
      setChunkRecoveryUnsavedGuard(null);
    };
  }, [hasUnsavedGuardRef]);
  const historyPosition=React.useRef({url:location.href,state:history.state,depth:Number(history.state?.mistDepth)||0});
  const commitNavigation = React.useCallback((view: string, id?: string, target: RouteTarget = {}, options: GoOptions & { replace?: boolean } = {}) => {
    const next = { view, id, ...target }, list = isListState(next, options);
    scrollPosition.current = { key: nextScrollKey(scrollPosition.current, next, list), route: next, list };
    setRoute(next);
    if (options.replace) replaceMistRoute(next, options);
    else writeMistRoute(next, options);
    historyPosition.current={url:location.href,state:history.state,depth:Number(history.state?.mistDepth)||0};
    setPalette(false); setNotifications(false);
    if (next.view.split('/')[0] === 'assistant') { setAI(false); setAiMinimized(false); }
    if (view === 'cockpit') window.dispatchEvent(new CustomEvent('bambook:mist-workbench-refresh'));
  }, [setRoute]);
  const go = React.useCallback((view: string, id?: string, target: RouteTarget = {}, options: GoOptions & { replace?: boolean } = {}) => {
    attemptNavigation(() => commitNavigation(view, id, target, options));
  }, [attemptNavigation, commitNavigation]);
  React.useEffect(() => {
    const handler = (next: Route) => {
      const { view, id, ...target } = next;
      go(view, id, target);
    };
    navigateHandlerRef.current = handler;
    if (pendingAgentRouteRef.current) {
      const queued = pendingAgentRouteRef.current;
      pendingAgentRouteRef.current = null;
      handler(queued);
    }
    return () => {
      navigateHandlerRef.current = null;
    };
  }, [go, navigateHandlerRef, pendingAgentRouteRef]);
  // 平台会话退出后回到平台管理登录，不落到公司登录页。
  const platformSession = React.useRef(false);
  React.useEffect(() => {
    if (platformOnly || platformCompany) platformSession.current = true;
    else if (session.status === 'anonymous' && platformSession.current) { platformSession.current = false; go('platform-login'); }
  }, [platformOnly, platformCompany, session.status, go]);
  React.useEffect(() => {
    if (publicEntryForHost(location.host) === 'platform' && platformOnly && !platformCompany && !personalSection
      && !['platform-admin','system-settings','settings','account','platform-login','account-recovery','platform-recovery','account-access'].includes(route.view)) go('platform-admin', undefined, {}, { replace: true });
  }, [platformOnly, platformCompany, personalSection, route.view, go]);
  // 公司管理会话保持在当前公司的管理页面。
  React.useEffect(() => { if (platformCompany && !personalSection && route.view !== 'account' && !COMPANY_MANAGEMENT_VIEWS.includes(route.view.split('/')[0])) go('company-settings', undefined, {}, { replace: true }); }, [platformCompany, personalSection, route.view, go]);
  const exitingSupportRef = React.useRef(false);
  const exitManagement = () => {
    if (exitingSupportRef.current) return;
    const targetCompanyId = platformCompany?.companyId;
    attemptNavigation(() => {
      if (exitingSupportRef.current) return;
      exitingSupportRef.current = true;
      setExitingSupport(true);
      void (async () => {
        try {
          await exitCompanyManagement();
          commitNavigation('platform-admin', targetCompanyId);
        } catch (failure) {
          report(failure);
        } finally {
          exitingSupportRef.current = false;
          setExitingSupport(false);
        }
      })();
    });
  };
  React.useEffect(() => { if (personalSection && session.status === 'authenticated') go('account', undefined, { section: personalSection }, { replace: true }); }, [personalSection, session.status, go]);
  React.useEffect(()=>{
    type Position={url:string;state:any;depth:number;route:Route};
    let restoring:{origin:typeof historyPosition.current;target:Position;delta:number}|undefined;
    let allowed:Position|undefined;
    const capture=():Position=>({url:location.href,state:history.state,depth:Number(history.state?.mistDepth)||0,route:readMistRoute()});
    const apply=(target:Position)=>{
      const next=target.route,list=typeof target.state?.mistListState==='boolean'?target.state.mistListState:isListState(next);
      historyPosition.current={url:target.url,state:target.state,depth:target.depth};
      scrollPosition.current={key:nextScrollKey(scrollPosition.current,next,list),route:next,list};
      setRoute(next);setPalette(false);
      if(next.view.split('/')[0]==='assistant'){setAI(false);setAiMinimized(false);}
      if(next.view==='cockpit')window.dispatchEvent(new CustomEvent('bambook:mist-workbench-refresh'));
    };
    const back=()=>{
      const target=capture();
      if(allowed&&target.url===allowed.url&&target.depth===allowed.depth){allowed=undefined;apply(target);return;}
      allowed=undefined;
      if(restoring){
        if(target.depth!==restoring.origin.depth){history.go(restoring.origin.depth-target.depth);return;}
        const blocked=restoring;restoring=undefined;historyPosition.current={url:target.url,state:target.state,depth:target.depth};
        attemptNavigation(()=>{allowed=blocked.target;history.go(-blocked.delta);});return;
      }
      if(!hasNavigationGuard()){apply(target);return;}
      const origin=historyPosition.current,delta=origin.depth-target.depth;
      if(delta){restoring={origin,target,delta};history.go(delta);return;}
      // Unknown/legacy history positions still retain the current editor until the page decides.
      history.replaceState(origin.state,'',origin.url);
      attemptNavigation(()=>{history.replaceState(target.state,'',target.url);apply(target);});
    };
    window.addEventListener('popstate',back);return()=>window.removeEventListener('popstate',back);
  },[attemptNavigation,hasNavigationGuard]);
  React.useEffect(() => { pendingAgentRouteRef.current = null; setPalette(false); setAI(false); setAiMinimized(false); setNotifications(false); setOrganizationOpen(false); setMsgs([]); aiGuide.stopGuide(); }, [session.sessionKey, workspace.workspace?.id, aiGuide.stopGuide, pendingAgentRouteRef]);
  const previousIdentity = React.useRef<{ userId: string; companyId?: string } | undefined>(undefined);
  React.useEffect(() => {
    if (session.status !== 'authenticated' || !session.user?.id) return;
    const next = { userId: session.user.id, companyId: session.user.companyId || undefined };
    const previous = previousIdentity.current;
    previousIdentity.current = next;
    const identityChanged = !!previous && (previous.userId !== next.userId || previous.companyId !== next.companyId);
    const isPersonal = route.view === 'account' || !!personalSection;
    if (identityChanged && !isPersonal && !platformOnly && !platformCompany) {
      // Never let a former account/company's unsaved-form guard trap the next identity on its record.
      commitNavigation('cockpit', undefined, {}, { replace: true });
    } else if (session.localMode && (route.view === 'login' || (previous && previous.userId !== next.userId))) {
      commitNavigation('cockpit', undefined, {}, { replace: true });
    }
  }, [session.localMode, session.status, session.user?.id, session.user?.companyId, route.view, personalSection, platformOnly, platformCompany, commitNavigation]);
  const previousSpace = React.useRef<{session:string;id?:string}>({session:session.sessionKey});
  React.useEffect(()=>{
    const id=workspace.workspace?.id, previous=previousSpace.current;
    if(previous.session!==session.sessionKey){previousSpace.current={session:session.sessionKey,id};return;}
    if(id){if(previous.id&&previous.id!==id)commitNavigation('cockpit',undefined,{},{replace:true});previousSpace.current={session:session.sessionKey,id};}
  },[session.sessionKey,workspace.workspace?.id,commitNavigation]);
  const density = useDevice('density');
  const report = (failure: unknown) => toast(failure instanceof Error ? failure.message : '操作未完成', 'bad');
  const routeBase=route.view.split('/')[0];
  React.useEffect(()=>{if(routeBase==='assistant'){setAI(false);setAiMinimized(false);}},[routeBase]);
  const currentModule = getModuleByView(routeBase as View);
  const sessionActor = session.user;
  const baseRoles = !sessionActor ? '' : platformOnly ? uiText('平台管理员') : platformCompany ? uiText('平台管理') : sessionActor.roleLabels?.filter(role => !role.name.endsWith('标准岗位补充')).map(role => uiText(role.name)).join(' · ') || sessionActor.roles.map(role => uiText({ owner: '负责人', admin: '管理员', manager: '管理者', merchandiser: '业务员', finance: '财务', sales: '业务员', viewer: '查看人员', agent_operator: '助手操作员' }[role])).join(' · ');
  const roles = sessionActor && !platformOnly && !platformCompany && sessionActor.isDepartmentHead && !baseRoles.includes('部门主管') && !baseRoles.includes(uiText('部门主管')) ? (baseRoles ? ui`部门主管 · ${baseRoles}` : uiText('部门主管')) : baseRoles;
  const hiddenSections = React.useMemo(
    () => new Set((workspace.workspace?.access?.hidden ?? []).map(sec => sec.key)),
    [workspace.workspace?.access?.hidden],
  );
  const currentAiSource = resolveCurrentAiSource(route, state, session, hiddenSections);
  const canOpenAiTarget = React.useCallback((view: string, id?: string, section?: string) =>
    !session?.canAccessView || canOpenMistView(
      { view, id, section },
      { canAccessView: session.canAccessView, platformOperator: session.user?.platformRole === 'platform_admin', hasPermission: session.hasPermission, hiddenSections },
      REFERENCE_PREVIEW,
    ), [session?.canAccessView, session?.hasPermission, session?.user?.platformRole, hiddenSections]);
  const canReadDrawerCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadDrawerSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const drawerRecordIndex = React.useMemo(
    () => recordIndex(state, ref => canOpenAiTarget(ref.view, ref.id, ref.section), { canReadCustomers: canReadDrawerCustomers, canReadSuppliers: canReadDrawerSuppliers }),
    [state, canOpenAiTarget, canReadDrawerCustomers, canReadDrawerSuppliers],
  );
  const guideView = resolveGuideViewKey(route);
  React.useEffect(() => {
    if (!coPilotActiveViewRef.current || coPilotActiveViewRef.current === guideView) return;
    if (aiGuide.agentStatus === 'running' || aiGuide.agentStatus === 'continuing') {
      coPilotActiveViewRef.current = guideView;
    } else {
      coPilotActiveViewRef.current = null;
    }
  }, [guideView, coPilotActiveViewRef, aiGuide.agentStatus]);
  const rawPageLabel = resolveGuideSectionLabel(guideView) || resolvePageLabel(route);
  const currentRecordStatus = deriveRecordStatusSummary(state, route, platformBusinessDate(businessNow()), permission => session.hasPermission(permission), hiddenSections);
  const localizedRecordStatus = currentRecordStatus ? uiText(currentRecordStatus).trim().slice(0, 80) : '';
  const currentRole = resolveManualRole(sessionActor);
  const pageContext = {
    view: guideView,
    ...(rawPageLabel ? { pageLabel: uiText(rawPageLabel).trim().slice(0, 80) } : {}),
    ...(currentAiSource?.label?.trim() ? { recordLabel: currentAiSource.label.trim().slice(0, 80) } : {}),
    ...(localizedRecordStatus ? { statusSummary: localizedRecordStatus } : {}),
    ...(roles.trim() ? { roleLabel: roles.trim().slice(0, 80) } : {}),
    ...(currentRole ? { role: currentRole } : {}),
  };
  const latestGuideViewRef = React.useRef(guideView);
  latestGuideViewRef.current = guideView;
  const latestPageContextRef = React.useRef(pageContext);
  latestPageContextRef.current = pageContext;
  const canOpenAiTargetRef = React.useRef(canOpenAiTarget);
  canOpenAiTargetRef.current = canOpenAiTarget;
  const noticeOpenBusyRef = React.useRef(false);
  const noticeMountedRef = React.useRef(true);
  React.useEffect(() => {
    noticeMountedRef.current = true;
    return () => { noticeMountedRef.current = false; };
  }, []);
  const activeNoticeScope = `${session.sessionKey ?? ''}\0${session.user?.id ?? ''}\0${workspace.workspace?.id ?? ''}`;
  const activeNoticeScopeRef = React.useRef(activeNoticeScope);
  activeNoticeScopeRef.current = activeNoticeScope;
  React.useEffect(() => { noticeOpenBusyRef.current = false; }, [activeNoticeScope]);
  const openShellNotice = (notice: Parameters<typeof openMistNotice>[1], closeDrawer: boolean) => {
    if (noticeOpenBusyRef.current) return;
    const scopeAtStart = activeNoticeScopeRef.current;
    noticeOpenBusyRef.current = true;
    void openMistNotice(workspace, notice, target => {
      if (!noticeMountedRef.current || activeNoticeScopeRef.current !== scopeAtStart) return;
      if (target && !canOpenAiTargetRef.current(target.view, target.id, target.section)) return;
      if (closeDrawer) setNotifications(false);
      if (target) go(target.view, target.id, target);
    }).catch(err => {
      if (noticeMountedRef.current && activeNoticeScopeRef.current === scopeAtStart) report(err);
    }).finally(() => {
      if (activeNoticeScopeRef.current === scopeAtStart) noticeOpenBusyRef.current = false;
    });
  };
  const openFromAi = (view: string, id?: string, target?: RouteTarget) => {
    if (!canOpenAiTarget(view, id, target?.section)) return;
    if (view.split('/')[0] === 'assistant') { setAI(false); setAiMinimized(false); }
    else { setAiMinimized(true); }
    go(view, id, target);
  };
  const buildAssistantReplyMessage = (
    replyKey: string,
    text: string,
    truncated?: boolean,
    sources?: Array<{id:string;label:string;view:string;entityId:string}>,
    guideSteps?: AssistantGuideStep[],
    extra?: {copyable?:boolean;statusNote?:string;retryAction?:React.ReactNode;streaming?:boolean},
  ): ChatMessage => {
    const visibleSources = sources?.filter(source => canOpenAiTarget(source.view, source.entityId));
    const sourceButtons = visibleSources?.length ? visibleSources.map(source => <Button key={source.id} variant="quiet" onClick={() => openFromAi(source.view, source.entityId)}><span>{source.label}</span></Button>) : null;
    const actions = sourceButtons || extra?.retryAction ? <>{sourceButtons}{extra?.retryAction}</> : undefined;
    return Object.assign({
      role: 'assistant' as const,
      ...(extra?.copyable === false ? {} : { copyText: text }),
      content: <><FloatingTypewriterMarkdown key={replyKey} replyKey={replyKey} text={text} streaming={Boolean(extra?.streaming)} index={drawerRecordIndex} onOpen={(view, id, target) => openFromAi(view, id, target)} />{truncated && <p className="mist-note">{uiText('回复过长，已截断；可缩小问题范围继续询问。')}</p>}{extra?.statusNote && <p className="mist-note" role="status">{extra.statusNote}</p>}</>,
      ...(actions ? { actions } : {}),
      ...(guideSteps?.length ? { guideSteps } : {}),
    }, { _replyKey: replyKey });
  };
  const overview = (): ChatMessage => {
    if (!state) return {role:'assistant',content:uiText('公司数据尚未读取，请稍后再试。')};
    const dailyBrief = workspace.dailyBrief?.brief;
    const sourceToggle = currentAiSource ? <Button aria-pressed={aiUseRouteSource} disabled={aiBusy} onClick={()=>setAiUseRouteSource(value=>!value)}><span>{uiText(aiUseRouteSource?'取消引用：':'引用当前来源：')}{currentAiSource.label}</span></Button> : null;
    if (dailyBrief && dailyBrief.headline && workspace.dailyBrief?.suggestionsEnabled !== false && state.settings.notifications.suggestions !== false) {
      const quickLinks = dailyBrief.items.filter(item => item.target && canOpenAiTarget(item.target.view, item.target.id, item.target.section)).slice(0, 3);
      return {
        role: 'assistant',
        content: (
          <div>
            <p>{dailyBrief.headline}</p>
            {quickLinks.map((item, idx) => (
              <p key={idx}>
                <Button variant="quiet" onClick={() => openFromAi(item.target!.view, item.target!.id, item.target!.section ? { section: item.target!.section } : undefined)}>
                  <span>{item.strong}{item.text ? ` · ${item.text}` : ''}</span>
                </Button>
              </p>
            ))}
          </div>
        ),
        sources: [state.settings.workspaceName || uiText('当前公司')],
        preserveSources: true,
        actions: sourceToggle ? <>{sourceToggle}</> : undefined,
      };
    }
    const today = platformBusinessDate(businessNow());
    const visibleDevs = canDevelopment ? state.devs : [];
    const visibleOrders = canOrders ? state.orders : [];
    const visibleTasks = state.tasks.filter(t => session.canAccessView(t.target.view.split('/')[0] as View));
    const openTaskCount = visibleTasks.filter(t => !t.done).length;
    const late = (canProduction ? state.productions : []).filter(p => !p.closed && p.col !== 'done' && p.due && p.due < today);
    const wsSources = [state.settings.workspaceName || uiText('当前公司')];
    const quickActionBar = sourceToggle ? <>{sourceToggle}</> : undefined;

    if (currentRole === 'finance') {
      const openInvoices = session.hasPermission('invoices:read')
        ? state.invoices.filter(inv => !inv.voidedAt && inv.financeStatus !== 'pending' && inv.financeStatus !== 'rejected' && inv.open > 0)
        : [];
      const overdueInvoices = openInvoices.filter(inv => inv.due && inv.due < today);
      const unmatchedReceipts = session.hasPermission('vouchers:read') ? state.receipts.filter(r => r.remaining > 0) : [];
      const pendingPayments = session.hasPermission('vouchers:read') ? (state.payables?.requests ?? []).filter(r => r.state === 'pending') : [];
      const links: Array<{ key: string; label: string; view: string; id?: string }> = [
        ...overdueInvoices.slice(0, 2).map(inv => ({ key: 'inv:' + inv.id, label: `${inv.code} · ${inv.customer} · ${uiText('已逾期')}`, view: 'payment-vouchers', id: inv.id })),
        ...unmatchedReceipts.slice(0, 2).map(r => ({ key: 'rc:' + r.id, label: `${r.code} · ${r.payer} · ${uiText('待核销')}`, view: 'payment-vouchers', id: r.id })),
        ...pendingPayments.slice(0, 1).map(req => ({ key: 'pay:' + req.id, label: `${req.code} · ${req.supplier} · ${uiText('待审批')}`, view: 'payment-vouchers', id: req.id })),
      ].slice(0, 4);
      return {
        role: 'assistant',
        content: <div><p>{ui`当前有 ${openInvoices.length} 张未结应收发票（其中 ${overdueInvoices.length} 张已逾期）、${unmatchedReceipts.length} 笔银行到账待核销、${pendingPayments.length} 笔付款申请待处理。`}</p>{links.map(item => <p key={item.key}><Button variant="quiet" onClick={() => openFromAi(item.view, item.id)}><span>{item.label}</span></Button></p>)}</div>,
        sources: wsSources,
        preserveSources: true,
        actions: quickActionBar,
      };
    }

    if (currentRole === 'logistics') {
      const activeShipments = session.hasPermission('shipments:read') ? (state.fulfillment?.shipments ?? []).filter(s => s.state !== 'cancelled') : [];
      const pendingAcceptShipments = activeShipments.filter(s => s.state === 'preparing' && Boolean(s.handoff) && !s.accepted && !s.returned);
      const pendingCustoms = session.hasPermission('customs:read') ? (state.fulfillment?.customs ?? []).filter(c => c.status === 'draft' || c.status === 'submitted') : [];
      const activePlans = session.hasPermission('shipments:read') ? (state.fulfillment?.shippingPlans ?? []).filter(p => p.state === 'planned') : [];
      const links: Array<{ key: string; label: string; view: string; id?: string }> = [
        ...pendingAcceptShipments.slice(0, 2).map(s => ({ key: 'shp:' + s.id, label: `${s.code} · ${s.customer} · ${uiText('待物流接手')}`, view: 'shipments', id: s.id })),
        ...pendingCustoms.slice(0, 2).map(c => ({ key: 'cus:' + c.id, label: `${c.code}${c.declarationNo ? ` · ${c.declarationNo}` : ''}`, view: 'customs', id: c.id })),
        ...(pendingAcceptShipments.length === 0 ? activeShipments.slice(0, 2).map(s => ({ key: 'ashp:' + s.id, label: `${s.code} · ${s.customer}`, view: 'shipments', id: s.id })) : []),
      ].slice(0, 4);
      return {
        role: 'assistant',
        content: <div><p>{ui`当前有 ${pendingAcceptShipments.length} 票出运单待物流接手、${activeShipments.length} 票在途出运、${pendingCustoms.length} 票报关单待办理、${activePlans.length} 项出运计划排期中。`}</p>{links.map(item => <p key={item.key}><Button variant="quiet" onClick={() => openFromAi(item.view, item.id)}><span>{item.label}</span></Button></p>)}</div>,
        sources: wsSources,
        preserveSources: true,
        actions: quickActionBar,
      };
    }

    if (currentRole === 'qc') {
      const openQcTasks = session.hasPermission('qc:read') ? (state.fulfillment?.qcTasks ?? []).filter(t => t.state === 'pending' || t.state === 'working' || t.state === 'blocked') : [];
      const qcVersions = canDevelopment ? state.versions.filter(v => v.returnedAt && !v.qc) : [];
      const links: Array<{ key: string; label: string; view: string; id?: string; target?: RouteTarget }> = [
        ...openQcTasks.slice(0, 3).map(t => ({ key: 'qc:' + t.id, label: `${t.code} · ${t.factory}`, view: 'qc-workbench', id: t.id })),
        ...qcVersions.slice(0, 2).map(v => ({ key: 'ver:' + v.id, label: `${v.label} · ${v.factory}`, view: 'development/detail', id: v.devId, target: { versionId: v.id } })),
        ...late.slice(0, 1).map(p => ({ key: 'prod:' + p.id, label: `${p.code} · ${p.name}`, view: 'production-board', id: p.id })),
      ].slice(0, 4);
      return {
        role: 'assistant',
        content: <div><p>{ui`当前有 ${openQcTasks.length} 项 QC 检验任务、${qcVersions.length} 个返样版本待评审、${late.length} 项生产已过交期。`}</p>{links.map(item => <p key={item.key}><Button variant="quiet" onClick={() => openFromAi(item.view, item.id, item.target)}><span>{item.label}</span></Button></p>)}</div>,
        sources: wsSources,
        preserveSources: true,
        actions: quickActionBar,
      };
    }

    if (currentRole === 'sales_manager' || currentRole === 'admin') {
      const pendingApprovalsCount =
        (canOrders ? visibleOrders.filter(o => o.governance?.status === 'pending').length : 0)
        + (session.hasPermission('quotations:read') ? (state.market?.quotations ?? []).filter(q => q.approval?.status === 'pending').length : 0)
        + (session.hasPermission('procurement:read') ? (state.fulfillment?.purchases ?? []).filter(p => p.state === 'pending').length : 0)
        + (session.hasPermission('vouchers:read') ? (state.payables?.requests ?? []).filter(r => r.state === 'pending').length : 0);
      const highRisks = session.hasPermission('risk:read')
        ? (state.platform?.risks ?? []).filter(r => r.state !== 'Resolved' && (r.level === 'warning' || r.level === 'critical'))
        : [];
      const rawLinks: Array<{ key: string; label: string; view: string; id?: string }> = [
        ...(pendingApprovalsCount > 0 ? [{ key: 'approvals', label: `${uiText('审批与放行')} (${pendingApprovalsCount})`, view: 'approvals' }] : []),
        ...highRisks.slice(0, 2).map(r => ({ key: 'risk:' + r.id, label: r.title, view: 'risks', id: r.id })),
        ...late.slice(0, 2).map(p => ({ key: 'prod:' + p.id, label: `${p.code} · ${p.name}`, view: 'production-board', id: p.id })),
      ];
      const links = rawLinks.filter(item => canOpenAiTarget(item.view, item.id)).slice(0, 4);
      return {
        role: 'assistant',
        content: <div><p>{ui`当前有 ${pendingApprovalsCount} 项业务审批待处理、${highRisks.length} 项高风险预警、${openTaskCount} 项待办未完成、${late.length} 项生产已过交期。`}</p>{links.map(item => <p key={item.key}><Button variant="quiet" onClick={() => openFromAi(item.view, item.id)}><span>{item.label}</span></Button></p>)}</div>,
        sources: wsSources,
        preserveSources: true,
        actions: quickActionBar,
      };
    }

    const activeOrders = visibleOrders.filter(o => o.state !== '已取消' && o.state !== '已作废' && o.state !== '已完成' && o.state !== '履约完成').slice(0, 2);
    const devs = visibleDevs.filter(d => d.stage < 4).slice(0, Math.max(2, 4 - activeOrders.length));
    return {
      role: 'assistant',
      content: <div><p>{uiText("当前公司有 ")}{visibleDevs.length}{uiText(" 个可见开发案、")}{visibleOrders.length}{uiText(" 张订单；")}{openTaskCount}{uiText(" 项待办未完成，")}{late.length}{uiText(" 项生产已过交期。")}</p>{activeOrders.map(o => <p key={'ord:' + o.id}><Button variant="quiet" onClick={() => openFromAi('orders/detail', o.id)}><span>{o.code} · {o.customer} · {uiText(o.state)}</span></Button></p>)}{devs.map(d => <p key={d.id}><Button variant="quiet" onClick={() => openFromAi('development/detail', d.id, { versionId: d.currentVersionId || undefined })}><span>{d.code} · {d.name} · {uiText(d.state)}</span></Button></p>)}</div>,
      sources: wsSources,
      preserveSources: true,
      actions: quickActionBar,
    };
  };
  const dispatchVoiceUiResult = (summary: string) => {
    const clean = summary.trim();
    if (!clean) return;
    window.dispatchEvent(new CustomEvent('mist:xiaozhu-ui-result', {
      detail: { summary: clean, speak: true, scope: aiScope + ':' + session.hasPermission('ai:chat') },
    }));
  };
  const dispatchVoiceUiResultRef = React.useRef(dispatchVoiceUiResult);
  dispatchVoiceUiResultRef.current = dispatchVoiceUiResult;
  const EXPLICIT_DISCARD_UNSAVED_RE = /(?:放弃|不保存|不用保存|别保存|不存了|不要保存|丢弃|直接离开|退出去|退出当前|退出这个|算了不|别管草稿|点放弃|确认离开|放弃更改|discard|leave\s+without\s+saving|don'?t\s+save)/i;
  const STAY_IN_PAGE_RE = /(?:继续编辑|留在此页|留在当前页|先不走|别走|不离开|stay|keep\s+editing)/i;
  const MODAL_CONFIRM_LEAVE_RE = /(?:确认离开|直接离开|点放弃|放弃更改|放弃草稿|不保存|不用保存|丢弃|leave\s+without\s+saving|discard)/i;
  const RESUME_COPILOT_INTENT_RE = /^(?:继续|接着填|继续填|继续执行|继续刚才的|交回小竹|交给你继续|continue|resume)[。！!？?.\s]*$/i;
  const NATURAL_RESUME_TAKEOVER_RE = /(?:(?:你|小竹|帮我|交给你|交回小竹|交回给你)?(?:继续|接着)(?:填|选|写|做|执行|弄|走|操作|后面的|剩下的|往下)|(?:改好了|填好了|选好了|调好了|弄好了|搞定了|我改完了|我填完了|我选完了|我弄完了).{0,16}(?:继续|接着|交给你|交回|帮我(?:继续|接着|填|选|把剩下))|(?:continue|resume)\s+(?:filling|the\s+rest|from\s+here|for\s+me))/i;
  const CANCEL_OR_SWITCH_TAKEOVER_RE = /(?:(?:不[用要再想]|别|先不|先别|停止|暂停)(?:继续|接着|填|选|做|执行|操作)|不填了|别填了|算了|放弃|重新开始|换[个一]|取消刚才|查一下|查询|帮我查|帮我看看|多少|待审批|待办|切到|切换到|跳转到|去看看|前往)/i;
  const VOICE_NAV_OR_MODAL_INTENT_RE = /(?:去看看|去看|切到|切换到|跳转到|前往|进入|打开|返回|关闭|取消|继续编辑|退出|离开|放弃|下一步|上一步|不保存|不用保存|别保存)/i;
  const VOICE_DEMO_FILL_INTENT_RE = /(?:你可以自己填|你自己填|自己填|随便填|随机填|用示例|用演示|反正是\s*demo|做个.{0,8}demo|继续演示|fill\s+it|demo\s+data|sample\s+data)/i;
  const allowsAutoDiscardUnsaved = (promptText: string, modalOpenNow: boolean): boolean => {
    if (STAY_IN_PAGE_RE.test(promptText)) return false;
    if (EXPLICIT_DISCARD_UNSAVED_RE.test(promptText)) return true;
    return modalOpenNow && MODAL_CONFIRM_LEAVE_RE.test(promptText);
  };
  const abortInFlightAssistant = () => {
    if (!aiController.current && !aiRun.current) return;
    const prev = aiController.current;
    aiRun.current = null;
    aiController.current = null;
    aiActiveReplyKeyRef.current = null;
    setAiBusy(false);
    prev?.abort();
  };
  const send = async (question:string,retrySources?:string[],options?:{autoStartGuide?:boolean;manualGuideOnly?:boolean;supersede?:boolean;origin?:'voice'|'drawer'}) => {
    const content=question.trim();if(!content)return;
    const origin=options?.origin??'drawer';
    if (RESUME_COPILOT_INTENT_RE.test(content)) {
      if (aiGuide.agentStatus === 'paused') {
        abortInFlightAssistant();
        aiGuide.resumeGuide();
        setAiMinimized(true);
        return;
      }
      if (aiGuide.resumableTakeover) {
        abortInFlightAssistant();
        if (aiGuide.resumeFromTakeover({ originOverride: origin })) {
          setAiMinimized(true);
          return;
        }
      }
    } else if (aiGuide.resumableTakeover) {
      if (NATURAL_RESUME_TAKEOVER_RE.test(content) && !CANCEL_OR_SWITCH_TAKEOVER_RE.test(content)) {
        abortInFlightAssistant();
        if (aiGuide.resumeFromTakeover({ originOverride: origin, extraInstruction: content })) {
          setAiMinimized(true);
          return;
        }
      } else if (CANCEL_OR_SWITCH_TAKEOVER_RE.test(content)) {
        aiGuide.dismissTakeover();
      }
    }
    const sourceIds=retrySources??(aiUseRouteSource&&currentAiSource?[currentAiSource.id]:[]);
    const available=()=>aiMounted.current&&aiCurrent.current===aiScope;
    if(!available())return;
    const errorMessage=(message:string,key?:string):ChatMessage=>Object.assign({role:'assistant' as const,content:<p>{uiText(message)}</p>,actions:<Button onClick={()=>void send(content,sourceIds,options)}>{uiText("重试此问题")}</Button>},key?{_replyKey:key}:{});
    if(!workspace.workspace?.id||workspace.loading){setMsgs(items=>[...items,{role:'user',text:content},errorMessage('公司数据尚未读取，请完成读取后重试。')]);return;}
    if(!canAI)return;
    if(content.length>4000){setMsgs(items=>[...items,{role:'user',text:content},{role:'assistant',content:uiText('问题超过4000个字符，请缩短后重试。')}]);return;}
    let supersededInFlight=false;
    let supersededReplyKey:string|null=null;
    if(aiRun.current){
      if(options?.supersede){
        // 新的语音/主动界面演示指令优先取代已停滞或尚未结束的旧请求，避免被「上一个问题仍在处理」挡死。
        supersededInFlight=true;
        supersededReplyKey=aiActiveReplyKeyRef.current;
        const prevController=aiController.current;
        aiRun.current=null;
        aiController.current=null;
        aiActiveReplyKeyRef.current=null;
        prevController?.abort();
      }else{
        setMsgs(items=>[...items,{role:'user',text:content},errorMessage('上一个问题仍在处理。内容已保留，请等待完成后重试。')]);
        return;
      }
    }
    lastUserIntentRef.current=content;
    // 新一轮提问或演示开始时，立即清掉页面上残留的旧引导光晕、待续接任务与过期接管横幅，防止界面卡在上一步高亮卡片上。
    if(continuationControllerRef.current){
      // 跨页续接请求同样占用服务端单用户并发槽位，中断续接后开启 429 自动短等重试。
      supersededInFlight=true;
      continuationControllerRef.current.abort();
      continuationControllerRef.current=null;
    }
    if(aiGuide.activeGuide||aiGuide.resumableTakeover)aiGuide.stopGuide();
    const replyKey=`reply-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
    const token=Symbol('assistant-run'),controller=new AbortController();aiRun.current=token;aiController.current=controller;aiActiveReplyKeyRef.current=replyKey;setAiBusy(true);
    setMsgs(items=>{
      const cleaned=supersededReplyKey
        ?items.filter(m=>(m as ChatMessage&{_replyKey?:string})._replyKey!==supersededReplyKey||(m.role==='assistant'&&Boolean(m.copyText)))
        :items;
      return [...cleaned,{role:'user',text:content}];
    });
    const upsertReply=(nextMsg:ChatMessage)=>setMsgs(items=>{
      const idx=items.findIndex(m=>(m as ChatMessage&{_replyKey?:string})._replyKey===replyKey);
      return idx>=0?[...items.slice(0,idx),nextMsg,...items.slice(idx+1)]:[...items,nextMsg];
    });
    let streamed=false;
    let streamedText='';
    let invalidDonePayload=false;
    const pageTargets=scanVisibleGuideTargets(undefined,content);
    const renderReply=(
      text:string,
      truncated?:boolean,
      sources?:Array<{id:string;label:string;view:string;entityId:string}>,
      guideSteps?:AssistantGuideStep[],
      extra?:{copyable?:boolean;statusNote?:string;retry?:boolean;streaming?:boolean},
    ):ChatMessage=>buildAssistantReplyMessage(
      replyKey,
      text,
      truncated,
      sources,
      guideSteps,
      {
        copyable: extra?.copyable,
        statusNote: extra?.statusNote,
        streaming: extra?.streaming,
        retryAction: extra?.retry ? <Button onClick={() => void send(content, sourceIds, options)}>{uiText('重试此问题')}</Button> : undefined,
      },
    );
    const activeHistoryRef=origin==='voice'?voiceUiHistory:aiHistory;
    const raceAbort = <T,>(promise: Promise<T>, signal: AbortSignal): Promise<T> => new Promise<T>((resolve, reject) => {
      if (signal.aborted) { promise.catch(() => {}); reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
      const onAbort = () => reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        v => { signal.removeEventListener('abort', onAbort); resolve(v); },
        e => { signal.removeEventListener('abort', onAbort); reject(e); },
      );
    });
    const requestAssistant = () => raceAbort(fetch('/api/mist/workspaces/'+encodeURIComponent(workspace.workspace!.id)+'/assistant',{method:'POST',headers:{...getAuthHeaders(),'Content-Type':'application/json','Accept':'text/event-stream, application/json','X-Bambook-Locale':interfaceLocale()},credentials:'include',signal:controller.signal,body:JSON.stringify({message:content,history:activeHistoryRef.current.slice(-8).map(m=>({...m,content:m.content.slice(0,2000)})),sourceIds,currentView:guideView,pageTargets,pageContext})}),controller.signal);
    let headerTimedOut = false;
    const headerTimer = window.setTimeout(() => { headerTimedOut = true; controller.abort(); }, 35_000);
    try{
      let response: Response;
      try {
        response = await requestAssistant();
        // 若刚刚中断了上一轮进行中的请求，服务端单用户并发槽位可能晚几十毫秒释放；遇到 429 自动短等重试一次。
        if(supersededInFlight&&response.status===429&&!controller.signal.aborted){
          await new Promise<void>(resolve=>{
            const timer=window.setTimeout(resolve,450);
            controller.signal.addEventListener('abort',()=>{window.clearTimeout(timer);resolve();},{once:true});
          });
          if(!controller.signal.aborted&&available()&&aiRun.current===token){
            response=await requestAssistant();
          }
        }
      } catch (headerErr) {
        if (headerTimedOut) throw new Error(uiText('请求响应超时，请稍后重试'));
        throw headerErr;
      }
      if (response.status === 401 && !controller.signal.aborted) requestMistAuthRecheck();
      const contentType=response.headers?.get?.('content-type')||'';
      if(response.ok&&contentType.includes('text/event-stream')&&response.body?.getReader){
        window.clearTimeout(headerTimer);
        streamed=true;
        let donePayload:unknown=null,streamErr='';
        let idleTimedOut=false;
        if(available()&&aiRun.current===token)upsertReply(Object.assign({role:'assistant' as const,content:<p>{uiText('正在整理回复…')}</p>},{_replyKey:replyKey}));
        const reader=response.body.getReader(),decoder=new TextDecoder();
        const hasRaf=typeof requestAnimationFrame==='function'&&typeof cancelAnimationFrame==='function';
        let deltaRafId:number|null=null;
        let deltaDirty=false;
        const flushStreamed=()=>{
          if(!available()||aiRun.current!==token)return;
          const snapshot=streamedText;
          upsertReply(renderReply(snapshot,undefined,undefined,undefined,{copyable:false,streaming:true}));
        };
        const cancelDeltaFrame=()=>{
          if(deltaRafId!==null&&hasRaf)cancelAnimationFrame(deltaRafId);
          deltaRafId=null;
          deltaDirty=false;
        };
        const onDeltaFrame=()=>{
          deltaRafId=null;
          if(!available()||aiRun.current!==token){deltaDirty=false;return;}
          if(deltaDirty){
            deltaDirty=false;
            flushStreamed();
            deltaRafId=requestAnimationFrame(onDeltaFrame);
          }
        };
        const scheduleDeltaFlush=()=>{
          if(!hasRaf){flushStreamed();return;}
          if(deltaRafId===null){
            deltaDirty=false;
            flushStreamed();
            deltaRafId=requestAnimationFrame(onDeltaFrame);
          }else{
            deltaDirty=true;
          }
        };
        const cancelReader=()=>{cancelDeltaFrame();void reader.cancel?.().catch(()=>{});};
        controller.signal.addEventListener('abort',cancelReader,{once:true});
        let buf='';
        const processBlock=(block:string)=>{
          let eventName='message';const dataLines:string[]=[];
          for(const rawLine of block.split('\n')){
            const line=rawLine.replace(/\r$/,'');
            if(line.startsWith('event:'))eventName=line.slice(6).trim();
            else if(line.startsWith('data:'))dataLines.push(line.slice(5).trim());
          }
          if(!dataLines.length)return;
          let parsed:any;try{parsed=JSON.parse(dataLines.join('\n'));}catch{return;}
          if(eventName==='delta'&&typeof parsed?.chunk==='string'&&parsed.chunk&&available()&&aiRun.current===token){
            streamedText+=parsed.chunk;
            scheduleDeltaFlush();
          }else if(eventName==='done'){cancelDeltaFrame();donePayload=parsed;}
          else if(eventName==='error'){cancelDeltaFrame();streamErr=typeof parsed?.message==='string'?parsed.message:'模型服务暂不可用，请重试';}
        };
        let idleTimer:ReturnType<typeof setTimeout>|undefined;
        const clearIdleTimer=()=>{
          if(idleTimer!==undefined){
            clearTimeout(idleTimer);
            idleTimer=undefined;
          }
        };
        const resetIdleTimer=()=>{
          clearIdleTimer();
          idleTimer=setTimeout(()=>{
            idleTimedOut=true;
            controller.abort(new Error('连接中断，回复未完成'));
            cancelReader();
          },SSE_IDLE_TIMEOUT_MS);
        };
        const readChunkWithAbort=()=>new Promise<ReadableStreamReadResult<Uint8Array>>((resolve,reject)=>{
          if(controller.signal.aborted){reject(controller.signal.reason??new Error('aborted'));return;}
          const onAbort=()=>reject(controller.signal.reason??new Error('aborted'));
          controller.signal.addEventListener('abort',onAbort,{once:true});
          void reader.read().then(
            result=>{controller.signal.removeEventListener('abort',onAbort);resolve(result);},
            err=>{controller.signal.removeEventListener('abort',onAbort);reject(err);},
          );
        });
        try{
          resetIdleTimer();
          while(true){
            const {done,value}=await readChunkWithAbort();
            if(!done)resetIdleTimer();
            const chunk=(value?decoder.decode(value,{stream:!done}):'')+(done&&!value?decoder.decode():'');
            const combined=buf+chunk;
            const holdTrailingCr=!done&&combined.endsWith('\r');
            let normalized=(holdTrailingCr?combined.slice(0,-1):combined).replace(/\r\n/g,'\n').replace(/\r/g,'\n');
            let idx=normalized.indexOf('\n\n');
            while(idx>=0){processBlock(normalized.slice(0,idx));normalized=normalized.slice(idx+2);idx=normalized.indexOf('\n\n');}
            if(done){if(normalized.trim())processBlock(normalized);buf='';break;}
            buf=holdTrailingCr?normalized+'\r':normalized;
          }
        }finally{
          clearIdleTimer();
          cancelDeltaFrame();
          controller.signal.removeEventListener('abort',cancelReader);
        }
        if(idleTimedOut)throw new Error(uiText('连接中断，回复未完成'));
        if(controller.signal.aborted)throw Object.assign(new Error('aborted'),{name:'AbortError'});
        if(streamErr)throw new Error(streamErr);
        if(donePayload===null)throw new Error(uiText('连接中断，回复未完成'));
        if(!isValidAssistantResult(donePayload,sourceIds)){invalidDonePayload=true;throw new Error(uiText('助手响应格式无效，请重试'));}
        const finalPayload=donePayload;
        if(!available()||aiRun.current!==token)return;
        const guideSteps=parseAssistantGuideSteps(finalPayload);
        const shouldAutoStart=!options?.manualGuideOnly&&Boolean(options?.autoStartGuide||hasExecutableGuideActions(guideSteps));
        const allowAutoDiscardUnsaved=allowsAutoDiscardUnsaved(content,Boolean(findVisibleUnsavedGuardDialog()));
        activeHistoryRef.current=[...activeHistoryRef.current.slice(-10),{role:'user',content},{role:'assistant',content:finalPayload.text}];
        upsertReply(renderReply(finalPayload.text,finalPayload.truncated,finalPayload.sources,guideSteps));
        const isExecutable=hasExecutableGuideActions(guideSteps);
        let started=false;
        if(shouldAutoStart&&guideSteps.length){
          preloadGuideStepViews(guideSteps);
          started=aiGuide.startGuide(guideSteps,{intent:content,origin,allowAutoDiscardUnsaved});
          if(started){
            setAiMinimized(true);
            if(isExecutable)coPilotActiveViewRef.current=latestGuideViewRef.current;
          }
        }
        if(origin==='voice'&&(!started||!isExecutable)){
          const obs=collectLiveUiObservation(latestPageContextRef.current.pageLabel);
          if(obs.modalTitle||obs.formTitle||obs.filledFields.length>0){
            coPilotActiveViewRef.current=latestGuideViewRef.current;
          }
          const summary=formatUiDemoResultSummary(obs,{kind:'awaiting_user_input',assistantMessage:finalPayload.text});
          dispatchVoiceUiResult(summary);
        }
      }else{
        const result=await raceAbort<any>(response.json(),controller.signal).catch(bodyErr=>{
          if(headerTimedOut)throw new Error(uiText('请求响应超时，请稍后重试'));
          if(controller.signal.aborted)throw bodyErr;
          return null;
        });
        window.clearTimeout(headerTimer);
        if(!response.ok)throw new Error(uiText(result?.error?.message??'模型请求未完成，请重试'));
        if(!isValidAssistantResult(result,sourceIds))throw new Error(uiText('助手响应格式无效，请重试'));
        if(!available()||aiRun.current!==token)return;
        const guideSteps=parseAssistantGuideSteps(result);
        const shouldAutoStart=!options?.manualGuideOnly&&Boolean(options?.autoStartGuide||hasExecutableGuideActions(guideSteps));
        const allowAutoDiscardUnsaved=allowsAutoDiscardUnsaved(content,Boolean(findVisibleUnsavedGuardDialog()));
        activeHistoryRef.current=[...activeHistoryRef.current.slice(-10),{role:'user',content},{role:'assistant',content:result.text}];
        upsertReply(renderReply(result.text,result.truncated,result.sources,guideSteps));
        const isExecutable=hasExecutableGuideActions(guideSteps);
        let started=false;
        if(shouldAutoStart&&guideSteps.length){
          preloadGuideStepViews(guideSteps);
          started=aiGuide.startGuide(guideSteps,{intent:content,origin,allowAutoDiscardUnsaved});
          if(started){
            setAiMinimized(true);
            if(isExecutable)coPilotActiveViewRef.current=latestGuideViewRef.current;
          }
        }
        if(origin==='voice'&&(!started||!isExecutable)){
          const obs=collectLiveUiObservation(latestPageContextRef.current.pageLabel);
          if(obs.modalTitle||obs.formTitle||obs.filledFields.length>0){
            coPilotActiveViewRef.current=latestGuideViewRef.current;
          }
          const summary=formatUiDemoResultSummary(obs,{kind:'awaiting_user_input',assistantMessage:result.text});
          dispatchVoiceUiResult(summary);
        }
      }
    }catch(error){
      if(available()&&aiRun.current===token){
        const aborted=error instanceof Error&&error.name==='AbortError';
        if(streamed&&streamedText.trim()&&!invalidDonePayload){
          const formattedError=formatAssistantErrorMessage(error,'回复未完成');
          const disconnectPrefix=uiText('连接中断');
          const statusNote=aborted
            ?uiText('已停止生成')
            :(formattedError.startsWith(disconnectPrefix)?formattedError:`${disconnectPrefix}：${formattedError}`);
          const partialMsg=renderReply(streamedText,false,undefined,undefined,{copyable:true,statusNote,retry:true});
          upsertReply(partialMsg);
        }else if(aborted){
          upsertReply(errorMessage(uiText('已停止生成'),replyKey));
        }else{
          const errText=formatAssistantErrorMessage(error,'模型服务暂不可用，请重试');
          upsertReply(errorMessage(errText,replyKey));
          if(origin==='voice'){
            dispatchVoiceUiResult(`刚才的界面操作未能完成：${errText}`);
          }
        }
      }
    }
    finally{window.clearTimeout(headerTimer);if(available()&&aiRun.current===token){aiRun.current=null;aiController.current=null;aiActiveReplyKeyRef.current=null;setAiBusy(false);}}
  };
  const stopAI=()=>{aiController.current?.abort();};
  const clearAI=()=>{if(aiBusy)return;continuationControllerRef.current?.abort();continuationControllerRef.current=null;coPilotActiveViewRef.current=null;aiGuide.dismissTakeover();aiHistory.current=[];voiceUiHistory.current=[];setMsgs([]);};
  const copyAiReply=(text:string)=>{
    if(!navigator.clipboard?.writeText){toast(uiText('复制失败，请手动选择文字'),'bad');return;}
    void navigator.clipboard.writeText(text).then(()=>toast(uiText('已复制')),()=>toast(uiText('复制失败，请手动选择文字'),'bad'));
  };
  const aiStorageScope = stableAssistantStorageScope(session.user?.id, workspace.workspace?.id);
  const conversation=useAssistantConversation(aiScope, aiStorageScope);
  // 抽屉是小竹的快捷形态；进入完整版时把这段对话、未发草稿、当前引用来源或刚拖入的附件接到小竹页并切到独立新会话，避免污染或覆盖历史对话。
  const expandAI=(
    carryPending = false,
    draftText?: string,
    incomingFiles?: File[],
    options?: { carryHistory?: boolean; carrySource?: boolean },
  )=>{
    continuationControllerRef.current?.abort();
    continuationControllerRef.current=null;
    coPilotActiveViewRef.current=null;
    aiGuide.stopGuide();
    aiGuide.dismissTakeover();
    const shouldCarryHistory = options?.carryHistory !== false;
    const shouldCarrySource = options?.carrySource !== false;
    const history=shouldCarryHistory?aiHistory.current:[];
    const cleanDraft=draftText?.trim()||'';
    const carrySource=shouldCarrySource&&aiUseRouteSource&&currentAiSource?currentAiSource:null;
    const hasCarry=Boolean(history.length||carryPending||cleanDraft||carrySource||(incomingFiles&&incomingFiles.length));
    let switchedDraft=false;
    if(hasCarry){
      try{
        const convKey=aiStorageScope?'mist.xiaozhu.conversation:'+aiStorageScope:'';
        const prevConvId=convKey&&typeof sessionStorage!=='undefined'?sessionStorage.getItem(convKey):null;
        const freshConvId=newConversationId();
        if(prevConvId&&prevConvId!==freshConvId){
          conversation.switchDraft(prevConvId,freshConvId);
          switchedDraft=true;
        }
        if(convKey){
          try{
            sessionStorage.setItem(convKey,freshConvId);
            localStorage.setItem(convKey,freshConvId);
          }catch{/* 存储不可用时保持内存交接 */}
        }
      }catch{/* 内存会话仍可继续交接 */}
      // 始终显式覆写或清空承接消息，避免仅带文件/草稿/来源或首页快捷卡切入完整版时把上一段旧悬浮聊天静默带入新任务。
      conversation.setMessages(history.length?[...history]:[]);
      if(!switchedDraft){
        conversation.setFiles(incomingFiles?.length?[...incomingFiles]:[]);
        conversation.setQuestion(cleanDraft);
        conversation.setSelected(carrySource?[carrySource]:[]);
        conversation.setAttachmentRefs([]);
      }else{
        if(incomingFiles?.length)conversation.setFiles([...incomingFiles]);
        if(cleanDraft)conversation.setQuestion(cleanDraft);
        if(carrySource)conversation.setSelected([carrySource]);
      }
    }
    if(shouldCarryHistory){
      aiHistory.current=[];
      setMsgs([]);
    }
    setAI(false);
    setAiMinimized(false);
    go('assistant',undefined,hasCarry?{section:'drawer'}:undefined);
  };
  const attachFromDrawer=(incoming:File[],draftText?:string):boolean=>{
    if(!incoming.length||aiBusy)return false;
    if(incoming.some(file=>!isTaskAttachment(file.name))){
      toast(uiText('请选择图片、PDF、Excel 或其他受支持的文档'),'bad');
      return false;
    }
    if(incoming.some(file=>file.size<=0)){
      toast(uiText('所选文件为空，请重新选择'),'bad');
      return false;
    }
    const totalBytes=incoming.reduce((sum,file)=>sum+file.size,0);
    if(incoming.length>TASK_ATTACHMENT_COUNT||incoming.some(file=>file.size>TASK_ATTACHMENT_BYTES)||totalBytes>TASK_ATTACHMENT_TOTAL_BYTES){
      toast(uiText('最多 6 个附件，单个不超过 8 MiB，总计不超过 24 MiB'),'bad');
      return false;
    }
    expandAI(true,draftText,incoming);
    return true;
  };
  const requestGuideContinuation: GuideContinuationHandler = async (ctx) => {
    const callerSignal = ctx.signal;
    const scopeAtStart = aiScope;
    if (!aiMounted.current || aiCurrent.current !== scopeAtStart || callerSignal?.aborted) return null;
    if (!canAI || !workspace.workspace?.id || workspace.loading) {
      throw new Error(uiText('公司数据尚未就绪，请稍后重试'));
    }

    continuationControllerRef.current?.abort();
    const controller = new AbortController();
    continuationControllerRef.current = controller;
    const onCallerSignalAbort = () => controller.abort(callerSignal?.reason);
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort(callerSignal.reason);
      else callerSignal.addEventListener('abort', onCallerSignalAbort, { once: true });
    }
    const raceAbort = <T,>(promise: Promise<T>, signal: AbortSignal): Promise<T> => new Promise<T>((resolve, reject) => {
      if (signal.aborted) { promise.catch(() => {}); reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
      const onAbort = () => reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        v => { signal.removeEventListener('abort', onAbort); resolve(v); },
        e => { signal.removeEventListener('abort', onAbort); reject(e); },
      );
    });

    try {
    const intentText = ctx.intent.trim();
    // 优先通过 MutationObserver + 80ms 短间隔等待真实业务控件挂载且 .mist-canvas 不再有可见骨架屏（最多 2500ms），就绪即刻续接
    const { scannedTargets, currentPageTargets } = await waitForGuideTargetsReady(intentText, controller.signal, 2500);
    if (controller.signal.aborted || !aiMounted.current || aiCurrent.current !== scopeAtStart) return null;
    const latestGuideView = latestGuideViewRef.current;
    const latestPageContext = latestPageContextRef.current;
    const pageTargets = currentPageTargets.length > 0 ? currentPageTargets : scannedTargets;
    const liveObservationText = formatUiObservationForContinuation(collectLiveUiObservation(latestPageContext.pageLabel)).slice(0, 800);
    const validationErrorsText = ctx.validationErrors?.length
      ? `当前表单可见校验提示（请优先修正或补齐后再推进，切勿盲目重复点击下一步）：${ctx.validationErrors.slice(0, 6).join('；').slice(0, 400)}`
      : '';
    const extraObservationBlock = [validationErrorsText, liveObservationText].filter(Boolean).join('\n');
    const baseContinuationPrompt = ctx.resumedAfterHumanIntervention
      ? (intentText
        ? `用户原始需求：${intentText}\n用户中途人工干预并调整了当前页面或表单（此前已完成 ${ctx.completedSteps} 步，第 ${ctx.round} 轮续接），现已交回给你继续推进。请先对照当前最新 pageTargets 与已填字段，跳过人工已完成或修改好的部分、切勿覆盖人工改动；若还有未填字段或下一步按钮请继续协助，所有字段齐备后停在 confirm_gate 确认按钮。`
        : `用户中途人工干预并调整了当前页面或表单（此前已完成 ${ctx.completedSteps} 步，第 ${ctx.round} 轮续接），现已交回给你继续推进。请对照当前最新 pageTargets，切勿覆盖人工改动，继续完成剩余步骤。`)
      : (intentText
        ? `用户原始需求：${intentText}\n上一步已完成页面跳转、开窗或翻页（已完成 ${ctx.completedSteps} 步，第 ${ctx.round} 轮续接）。请检查当前最新 pageTargets：若目标表单/抽屉尚未打开，请优先输出安全开窗 click 并标 continueAfterMount: true；若在多步向导中填完本页且用户还要填后续步骤的字段并存在「下一步」按钮，可直接输出安全 click「下一步」并标 continueAfterMount: true 进入下一页续填；若所有字段已齐请最后停在 confirm_gate 确认按钮，不要重复已完成步骤。`
        : `上一步已完成页面跳转、开窗或翻页（已完成 ${ctx.completedSteps} 步，第 ${ctx.round} 轮续接）。请检查当前最新 pageTargets 并继续完成用户需求。`);
    const continuationPrompt = extraObservationBlock
      ? `${baseContinuationPrompt}\n${extraObservationBlock}`
      : baseContinuationPrompt;

    const CONTINUATION_REQUEST_TIMEOUT_MS = 35_000;
    const CONTINUATION_RETRY_DELAY_MS = 900;
    let timedOut = false;
    const contHistoryRef = ctx.origin === 'voice' ? voiceUiHistory : aiHistory;
    const requestPayload = JSON.stringify({
      message: continuationPrompt,
      history: contHistoryRef.current.slice(-8).map(m => ({ ...m, content: m.content.slice(0, 2000) })),
      sourceIds: [],
      currentView: latestGuideView,
      pageTargets,
      pageContext: latestPageContext,
      continuationMode: true,
    });
    const waitRetryDelay = (ms: number) => new Promise<boolean>(resolve => {
      if (controller.signal.aborted) { resolve(false); return; }
      const onAbort = () => { clearTimeout(timer); resolve(false); };
      const timer = setTimeout(() => {
        controller.signal.removeEventListener('abort', onAbort);
        resolve(!controller.signal.aborted);
      }, ms);
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });

    const replyKey = `cont-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let streamedReplyInserted = false;
    let streamedText = '';
    const removeStreamingReply = () => {
      if (!streamedReplyInserted) return;
      streamedReplyInserted = false;
      if (!aiMounted.current || aiCurrent.current !== scopeAtStart) return;
      setMsgs(items => items.filter(m => (m as ChatMessage & { _replyKey?: string })._replyKey !== replyKey));
    };
    const upsertStreamingReply = (
      text: string,
      extra?: { truncated?: boolean; sources?: Array<{ id: string; label: string; view: string; entityId: string }>; guideSteps?: AssistantGuideStep[]; copyable?: boolean; streaming?: boolean },
    ) => {
      streamedReplyInserted = true;
      const nextMsg = buildAssistantReplyMessage(
        replyKey,
        text,
        extra?.truncated,
        extra?.sources,
        extra?.guideSteps,
        { copyable: extra?.copyable, streaming: extra?.streaming },
      );
      setMsgs(items => {
        const idx = items.findIndex(m => (m as ChatMessage & { _replyKey?: string })._replyKey === replyKey);
        return idx >= 0 ? [...items.slice(0, idx), nextMsg, ...items.slice(idx + 1)] : [...items, nextMsg];
      });
    };

    try {
      let response: Response | null = null;
      let result: any = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        timedOut = false;
        const attemptController = new AbortController();
        const onOuterAbort = () => attemptController.abort(controller.signal.reason);
        if (controller.signal.aborted) {
          attemptController.abort(controller.signal.reason);
          break;
        }
        controller.signal.addEventListener('abort', onOuterAbort, { once: true });
        let timeoutTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
          timedOut = true;
          attemptController.abort(new Error('continuation timeout'));
        }, CONTINUATION_REQUEST_TIMEOUT_MS);
        const clearHeaderTimeout = () => {
          if (timeoutTimer !== undefined) {
            clearTimeout(timeoutTimer);
            timeoutTimer = undefined;
          }
        };
        try {
          response = await raceAbort(fetch('/api/mist/workspaces/' + encodeURIComponent(workspace.workspace.id) + '/assistant', {
            method: 'POST',
            headers: {
              ...getAuthHeaders(),
              'Content-Type': 'application/json',
              'Accept': 'text/event-stream, application/json',
              'X-Bambook-Locale': interfaceLocale(),
            },
            credentials: 'include',
            signal: attemptController.signal,
            body: requestPayload,
          }), attemptController.signal);
          if (response.status === 401 && !attemptController.signal.aborted) requestMistAuthRecheck();
          const contentType = response.headers?.get?.('content-type') || '';
          if (response.ok && contentType.includes('text/event-stream') && response.body?.getReader) {
            clearHeaderTimeout();
            let donePayload: unknown = null;
            let streamErr = '';
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            const hasRaf = typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function';
            let deltaRafId: number | null = null;
            let deltaDirty = false;
            const isLive = () => aiMounted.current && aiCurrent.current === scopeAtStart && !attemptController.signal.aborted;
            const flushStreamed = () => {
              if (!isLive() || !streamedText) return;
              upsertStreamingReply(streamedText, { copyable: false, streaming: true });
            };
            const cancelDeltaFrame = () => {
              if (deltaRafId !== null && hasRaf) cancelAnimationFrame(deltaRafId);
              deltaRafId = null;
              deltaDirty = false;
            };
            const onDeltaFrame = () => {
              deltaRafId = null;
              if (!isLive()) { deltaDirty = false; return; }
              if (deltaDirty) {
                deltaDirty = false;
                flushStreamed();
                deltaRafId = requestAnimationFrame(onDeltaFrame);
              }
            };
            const scheduleDeltaFlush = () => {
              if (!hasRaf) { flushStreamed(); return; }
              if (deltaRafId === null) {
                deltaDirty = false;
                flushStreamed();
                deltaRafId = requestAnimationFrame(onDeltaFrame);
              } else {
                deltaDirty = true;
              }
            };
            const deltaFilter = createGuideBlockDeltaFilter((filteredChunk) => {
              if (!filteredChunk || !isLive()) return;
              streamedText += filteredChunk;
              scheduleDeltaFlush();
            });
            const cancelReader = () => { cancelDeltaFrame(); void reader.cancel?.().catch(() => {}); };
            attemptController.signal.addEventListener('abort', cancelReader, { once: true });
            let buf = '';
            let idleTimer: ReturnType<typeof setTimeout> | undefined;
            const clearIdleTimer = () => {
              if (idleTimer !== undefined) {
                clearTimeout(idleTimer);
                idleTimer = undefined;
              }
            };
            const resetIdleTimer = () => {
              clearIdleTimer();
              idleTimer = setTimeout(() => {
                timedOut = true;
                attemptController.abort(new Error('continuation timeout'));
                cancelReader();
              }, SSE_IDLE_TIMEOUT_MS);
            };
            const processBlock = (block: string) => {
              let eventName = 'message';
              const dataLines: string[] = [];
              for (const rawLine of block.split('\n')) {
                const line = rawLine.replace(/\r$/, '');
                if (line.startsWith('event:')) eventName = line.slice(6).trim();
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
              }
              if (!dataLines.length) return;
              let parsed: any;
              try { parsed = JSON.parse(dataLines.join('\n')); } catch { return; }
              if (eventName === 'delta' && typeof parsed?.chunk === 'string' && parsed.chunk && isLive()) {
                deltaFilter.push(parsed.chunk);
              } else if (eventName === 'done') {
                clearIdleTimer();
                deltaFilter.flush();
                cancelDeltaFrame();
                donePayload = parsed;
              } else if (eventName === 'error') {
                clearIdleTimer();
                cancelDeltaFrame();
                streamErr = typeof parsed?.message === 'string' ? parsed.message : '模型服务暂不可用，请重试';
              }
            };
            const readChunkWithAbort = () => new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
              if (attemptController.signal.aborted) { reject(attemptController.signal.reason ?? new Error('aborted')); return; }
              const onAbort = () => reject(attemptController.signal.reason ?? new Error('aborted'));
              attemptController.signal.addEventListener('abort', onAbort, { once: true });
              void reader.read().then(
                chunkResult => { attemptController.signal.removeEventListener('abort', onAbort); resolve(chunkResult); },
                err => { attemptController.signal.removeEventListener('abort', onAbort); reject(err); },
              );
            });
            try {
              resetIdleTimer();
              while (true) {
                const { done, value } = await readChunkWithAbort();
                if (!done) resetIdleTimer();
                const chunk = (value ? decoder.decode(value, { stream: !done }) : '') + (done && !value ? decoder.decode() : '');
                const combined = buf + chunk;
                const holdTrailingCr = !done && combined.endsWith('\r');
                let normalized = (holdTrailingCr ? combined.slice(0, -1) : combined).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
                let idx = normalized.indexOf('\n\n');
                while (idx >= 0) {
                  processBlock(normalized.slice(0, idx));
                  normalized = normalized.slice(idx + 2);
                  if (donePayload !== null || streamErr) break;
                  idx = normalized.indexOf('\n\n');
                }
                if (donePayload !== null || streamErr) {
                  clearIdleTimer();
                  buf = '';
                  // 等待服务端自然关闭 SSE 流（最多 250ms 兜底），避免提前 reader.cancel() 在浏览器网络层触发虚假 net::ERR_ABORTED
                  if (!done) {
                    let closeTimer: ReturnType<typeof setTimeout> | undefined;
                    await Promise.race([
                      reader.read().catch(() => ({ done: true, value: undefined })),
                      new Promise<void>(resolve => {
                        closeTimer = setTimeout(() => {
                          cancelReader();
                          resolve();
                        }, 250);
                      }),
                    ]);
                    if (closeTimer !== undefined) clearTimeout(closeTimer);
                  }
                  break;
                }
                if (done) {
                  if (normalized.trim()) processBlock(normalized);
                  deltaFilter.flush();
                  buf = '';
                  break;
                }
                buf = holdTrailingCr ? normalized + '\r' : normalized;
              }
            } finally {
              clearIdleTimer();
              cancelDeltaFrame();
              attemptController.signal.removeEventListener('abort', cancelReader);
            }
            if (timedOut) { removeStreamingReply(); throw new Error('continuation timeout'); }
            if (!aiMounted.current || aiCurrent.current !== scopeAtStart || controller.signal.aborted) {
              removeStreamingReply();
              return null;
            }
            if (streamErr) { removeStreamingReply(); throw new Error(streamErr); }
            if (donePayload === null) { removeStreamingReply(); throw new Error(uiText('连接中断，回复未完成')); }
            result = donePayload;
          } else {
            let onBodyAbort: (() => void) | undefined;
            try {
              result = await Promise.race([
                response.json().catch(() => null),
                new Promise<never>((_, reject) => {
                  if (attemptController.signal.aborted) {
                    reject(attemptController.signal.reason ?? new Error('continuation aborted'));
                    return;
                  }
                  onBodyAbort = () => reject(attemptController.signal.reason ?? new Error('continuation aborted'));
                  attemptController.signal.addEventListener('abort', onBodyAbort, { once: true });
                }),
              ]);
            } finally {
              if (onBodyAbort) attemptController.signal.removeEventListener('abort', onBodyAbort);
            }
          }
        } finally {
          clearHeaderTimeout();
          controller.signal.removeEventListener('abort', onOuterAbort);
        }
        if (!aiMounted.current || aiCurrent.current !== scopeAtStart || controller.signal.aborted) {
          removeStreamingReply();
          return null;
        }
        if (timedOut) { removeStreamingReply(); throw new Error('continuation timeout'); }
        if (response.status === 429 && attempt === 0) {
          const canRetry = await waitRetryDelay(CONTINUATION_RETRY_DELAY_MS);
          if (!canRetry || !aiMounted.current || aiCurrent.current !== scopeAtStart) return null;
          continue;
        }
        break;
      }
      if (!response) { removeStreamingReply(); return null; }
      if (!response.ok) {
        removeStreamingReply();
        throw new Error(formatAssistantErrorMessage(result?.error?.message, '界面续接请求未完成，请重试'));
      }
      if (!isValidAssistantResult(result, [])) {
        removeStreamingReply();
        throw new Error(uiText('助手响应格式无效，请重试'));
      }
      const guideSteps = parseAssistantGuideSteps(result);
      if (guideSteps.length > 0) {
        if (streamedReplyInserted) {
          const finalizedText = result.text.trim() || streamedText.trim();
          if (finalizedText) {
            upsertStreamingReply(finalizedText, {
              truncated: result.truncated,
              sources: result.sources,
              guideSteps,
              copyable: true,
              streaming: false,
            });
          } else {
            removeStreamingReply();
          }
        }
        preloadGuideStepViews(guideSteps);
        return guideSteps;
      }
      const fallbackText = result.text.trim();
      if (fallbackText) {
        contHistoryRef.current = [...contHistoryRef.current.slice(-11), { role: 'assistant', content: fallbackText }];
        upsertStreamingReply(fallbackText, {
          truncated: result.truncated,
          sources: result.sources,
          copyable: true,
          streaming: false,
        });
        return { kind: 'awaiting_user_input', message: fallbackText };
      }
      removeStreamingReply();
      return null;
    } catch (error) {
      removeStreamingReply();
      if (controller.signal.aborted || !aiMounted.current || aiCurrent.current !== scopeAtStart) return null;
      if (timedOut) {
        throw new Error(formatAssistantErrorMessage(new Error('界面续接请求超时，请重试'), '界面续接请求未完成，请重试'));
      }
      throw new Error(formatAssistantErrorMessage(error, '界面续接请求失败，请检查网络或重试'));
    }
    } finally {
      callerSignal?.removeEventListener('abort', onCallerSignalAbort);
      if (continuationControllerRef.current === controller) {
        continuationControllerRef.current = null;
      }
    }
  };
  continuationHandlerRef.current = requestGuideContinuation;
  agentSettledHandlerRef.current = (event: AiGuideSettledEvent) => {
    const obs = collectLiveUiObservation(latestPageContextRef.current.pageLabel);
    const activeFormTitle = obs.modalTitle || obs.formTitle;
    if (activeFormTitle || obs.filledFields.length > 0) {
      coPilotActiveViewRef.current = latestGuideViewRef.current;
    }
    const summary = formatUiDemoResultSummary(obs, event);
    if (summary) {
      const note = `[当前界面状态] ${summary}`;
      const settledHistoryRef = event.origin === 'voice' ? voiceUiHistory : aiHistory;
      const lastEntry = settledHistoryRef.current[settledHistoryRef.current.length - 1];
      if (!lastEntry || lastEntry.content !== note) {
        settledHistoryRef.current = [...settledHistoryRef.current.slice(-11), { role: 'assistant', content: note }];
      }
    }
    if (event.origin === 'voice' && summary) {
      dispatchVoiceUiResult(summary);
    } else if (
      event.origin === 'drawer'
      && (
        event.kind === 'awaiting_user_input'
        || (
          event.kind === 'completed'
          && Boolean(activeFormTitle)
          && obs.missingRequiredFields.length > 0
        )
      )
    ) {
      // 仅在等待补充输入或仍有必填字段未填时自动展开悬浮小竹；仅剩可选空字段时保持收起，避免打断核对与保存
      setAI(true);
      setAiMinimized(false);
    }
  };
  React.useEffect(() => () => {
    continuationHandlerRef.current = null;
    agentSettledHandlerRef.current = null;
  }, [continuationHandlerRef, agentSettledHandlerRef]);

  const lastBusinessRouteRef = React.useRef<Route>({ view: 'cockpit' });
  if (routeBase !== 'assistant') {
    lastBusinessRouteRef.current = route;
  }
  const openAI = (prompt?: string, options?: { autoStartGuide?: boolean; manualGuideOnly?: boolean; supersede?: boolean; origin?:'voice'|'drawer' }) => {
    if (!canAI) return;
    if (routeBase === 'assistant') {
      if (!prompt) return;
      const target = lastBusinessRouteRef.current?.view && lastBusinessRouteRef.current.view !== 'assistant'
        ? lastBusinessRouteRef.current
        : { view: 'cockpit' };
      pendingAssistantPromptRef.current = { prompt, createdAt: Date.now(), options };
      go(target.view, target.id, target);
      return;
    }
    setAI(true);
    setAiMinimized(options?.origin === 'voice' && !options?.manualGuideOnly);
    setPalette(false);
    if (prompt) void send(prompt, undefined, options);
  };
  const openAIRef = React.useRef(openAI);
  openAIRef.current = openAI;
  const expandAIRef = React.useRef(expandAI);
  expandAIRef.current = expandAI;
  const canAIRef = React.useRef(canAI);
  canAIRef.current = canAI;
  const routeBaseRef = React.useRef(routeBase);
  routeBaseRef.current = routeBase;
  const toastRef = React.useRef(toast);
  toastRef.current = toast;
  React.useEffect(() => {
    if (routeBase === 'assistant' || !canAI || !pendingAssistantPromptRef.current) return;
    const pending = pendingAssistantPromptRef.current;
    if (Date.now() - pending.createdAt > PENDING_ASSISTANT_PROMPT_TTL_MS) {
      pendingAssistantPromptRef.current = null;
      return;
    }
    const controller = new AbortController();
    void waitForGuideTargetsReady(pending.prompt, controller.signal, 2500).then(() => {
      if (controller.signal.aborted || !aiMounted.current) return;
      if (pendingAssistantPromptRef.current !== pending) return;
      pendingAssistantPromptRef.current = null;
      if (Date.now() - pending.createdAt > PENDING_ASSISTANT_PROMPT_TTL_MS) return;
      openAIRef.current(pending.prompt, pending.options);
    }).catch(() => undefined);
    return () => {
      controller.abort();
    };
  }, [routeBase, route.view, route.id, route.section, canAI, aiScope]);
  React.useEffect(() => {
    const onXiaozhuPrompt = (event: Event) => {
      const detail = (event as CustomEvent<{ prompt?: unknown; autoExecute?: unknown; mode?: unknown; source?: unknown; reason?: unknown }>).detail;
      const prompt = typeof detail?.prompt === 'string' ? detail.prompt.trim() : '';
      if (!prompt) return;
      if (detail?.mode === 'full') {
        if (!canAIRef.current) return;
        expandAIRef.current(true, prompt, undefined, { carryHistory: false, carrySource: false });
        return;
      }
      const isVoiceSource = detail?.source === 'voice';
      const coEditingSameView = isVoiceSource && coPilotActiveViewRef.current !== null && coPilotActiveViewRef.current === latestGuideViewRef.current;
      const unsavedDialogOpen = Boolean(findVisibleUnsavedGuardDialog());
      const isNavOrModalPrompt = EXPLICIT_DISCARD_UNSAVED_RE.test(prompt) || VOICE_NAV_OR_MODAL_INTENT_RE.test(prompt) || VOICE_DEMO_FILL_INTENT_RE.test(prompt);
      const bypassUnsavedDegrade = coEditingSameView || unsavedDialogOpen || isNavOrModalPrompt;
      const hasUnsaved = isVoiceSource && hasNavigationGuardRef.current() && !bypassUnsavedDegrade;
      const shouldManualOnly = hasUnsaved || (isVoiceSource && detail?.autoExecute === false && !bypassUnsavedDegrade);
      if (hasUnsaved) {
        if (routeBaseRef.current === 'assistant') {
          toastRef.current(uiText('检测到未保存草稿，已暂停自动演示，请先保存或放弃更改后再试'));
          dispatchVoiceUiResultRef.current('当前页面存在未保存草稿，已暂停界面演示，请先确认保存或放弃草稿后再继续。');
          return;
        }
        toastRef.current(uiText('检测到未保存草稿，已改为待确认演示'));
      } else if (shouldManualOnly && detail?.reason === 'unsaved') {
        toastRef.current(uiText('检测到未保存草稿，已改为待确认演示'));
      }
      if (shouldManualOnly) {
        openAIRef.current(prompt, { autoStartGuide: false, manualGuideOnly: true, supersede: isVoiceSource, origin: isVoiceSource ? 'voice' : 'drawer' });
        return;
      }
      openAIRef.current(prompt, (detail?.autoExecute === true || (isVoiceSource && bypassUnsavedDegrade)) ? { autoStartGuide: true, supersede: true, origin: isVoiceSource ? 'voice' : 'drawer' } : (isVoiceSource ? { supersede: true, origin: 'voice' } : undefined));
    };
    window.addEventListener('mist:xiaozhu-prompt', onXiaozhuPrompt);
    return () => window.removeEventListener('mist:xiaozhu-prompt', onXiaozhuPrompt);
  }, []);
  const toggleAI = () => {if(!canAI || routeBase === 'assistant')return;setPalette(false);if(ai&&!aiMinimized){setAI(false);setAiMinimized(false);}else{setAI(true);setAiMinimized(false);}};
  useHotkey('k', () => { if (!publicMode && session.status === 'authenticated') setPalette(value => !value); }, { meta: true });
  useHotkey('j', () => { if (!publicMode && session.status === 'authenticated' && routeBase !== 'assistant') toggleAI(); }, { meta: true });
  const navigateModule = React.useCallback((id: string) => {
    if (id !== 'development') { go(id); return; }
    const target = developmentListTarget(lastDevelopmentTab.current ?? defaultDevelopmentTab);
    go(target.view, target.id, target.target);
  }, [go, defaultDevelopmentTab]);
  const baseCommands = React.useMemo<CommandItem[]>(() => {
    if (!palette) return [];
    const canView = (view: string) => session.canAccessView(view as View);
    return [
      ...(state ? workspaceSearchRecords(state, canView, { canCreateDevelopment, canReadCustomers: session.hasPermission('relations:read'), canReadSuppliers: session.hasPermission('suppliers:read'), hiddenSections: hiddenSectionKeys }).map(r => ({ id: r.view + '-' + r.id, group: r.group, label: r.label, hint: r.hint, keywords: r.keywords, preserveLabel: true, preserveHint: true, icon: own(SEARCH_ICONS, r.group), run: () => go(r.view, r.id, r.target) })) : []),
      ...sections.flatMap(section => section.items.map(item => ({ id: 'go-' + item.id, group: '跳转', label: item.label, hint: section.label, ...(item.id === 'customs' ? { keywords: '出口退税 退税 退税率 信用证 LC 报关 清关' } : item.id === 'dashboard' ? { keywords: '全景看板 业务全景 团队 团队在手 周报 督办 dashboard team' } : {}), icon: item.icon, run: () => navigateModule(item.id) }))),
      ...(canTeamDashboard ? [{ id: 'go-dashboard-team', group: '跳转', label: '团队看板', hint: '业务全景', keywords: '团队 团队在手 周报 督办 业务全景 team nudge', icon: Users, run: () => go('dashboard', undefined, { section: 'team' }) }] : []),
      ...(canMes && mesModule ? [{ id: 'go-' + mesModule.id, group: '跳转', label: productName(mesModule), hint: '数据与工具', keywords: '历史加工记录 加工履行记录 委外加工 MES processing history', icon: mesModule.icon, run: () => navigateModule(mesModule.id) }] : []),
      ...(canDevelopment ? DEVELOPMENT_LIST_TABS.flatMap(tab => {
        const list = developmentListTarget(tab.value), create = developmentCreateTarget(tab.value);
        return [
          { id: 'go-development-' + tab.value, group: '跳转', label: tab.label, hint: '开发与寻样', keywords: '开发与寻样 ' + tab.label, run: () => go(list.view, list.id, list.target) },
          ...(canCreateDevelopment ? [{ id: 'new-development-' + tab.value, group: '操作', label: tab.create, keywords: '新建 ' + tab.label, run: () => go(create.view, create.id, create.target) }] : []),
        ];
      }) : []),
      ...(!(platformOnly || platformCompany) ? [
        ...(canOpenMistView({ view: 'approvals' }, { canAccessView: session.canAccessView, hasPermission: session.hasPermission, platformOperator: session.user?.platformRole === 'platform_admin', platformCompany: Boolean(platformCompany) }, REFERENCE_PREVIEW)
          ? [{ id: 'approvals', group: '操作', label: '审批与放行', keywords: '审批 待我审批 放行 付款申请', icon: ClipboardList, run: () => go('approvals') }]
          : []),
        { id: 'notifications', group: '操作', label: '通知中心', keywords: '通知 提醒 未读 消息', icon: Bell, run: () => go('notifications') },
        { id: 'manual', group: '操作', label: '使用手册与岗位上手', keywords: '手册 新手 SOP 教程 岗位 引导 指南 怎么用', icon: BookOpen, run: () => { setPalette(false); openManualWindow(currentRole ?? undefined); } },
      ] : []),
      { id: 'theme', group: '操作', label: '切换深浅色', icon: Moon, run: toggleTheme },
      ...(canAI && routeBase !== 'assistant' ? [{ id: 'ai', group: '操作', label: '问小竹', hint: '⌘ J', icon: Sparkles, run: () => openAIRef.current() }] : []),
    ];
  }, [palette, state, session.canAccessView, session, hiddenSectionKeys, sections, canTeamDashboard, canMes, mesModule, canDevelopment, canCreateDevelopment, platformOnly, platformCompany, toggleTheme, canAI, routeBase, go, navigateModule]);
  const commands = React.useMemo<CommandItem[]>(() => {
    if (!palette) return [];
    const trimmed = query.trim();
    return trimmed
      ? [...baseCommands, { id: 'search-all', group: '搜索', label: '打开搜索结果页查看全部', keywords: trimmed, icon: Search, run: () => go('search', undefined, { section: trimmed }) }]
      : baseCommands;
  }, [palette, baseCommands, query, go]);
  const prefetchModule = React.useCallback((id: string) => {
    const warm = (component?: React.FC) => { if (component) void preloadPage(component).catch(() => undefined); };
    if (platformCompany && COMPANY_ADMIN_VIEWS.has(id)) { warm(PlatformCompanySettingsPage); return; }
    if (platformOnly && ['system-settings', 'settings'].includes(id)) { warm(PlatformSettingsPage); return; }
    warm(own(PAGES, id));
    if (id === 'orders') warm(PAGES['orders/detail']);
    else if (id === 'development') warm(PAGES['development/detail']);
  }, [platformOnly, platformCompany]);
  const nav = { route, go, theme, toggleTheme, openPalette: () => { if (!publicMode) setPalette(true); }, openAI };
  const {register:registerPageBack,back:goBack}=usePageBackAction(()=>{
    if((Number(history.state?.mistDepth)||0)>0)history.back();
    else if(route.view.includes('/'))go(route.view.split('/')[0]);
  });
  const sessionUser = session.user;
  const directoryPeople = React.useMemo(() => [
    ...(state?.members ?? []).map(member => ({ id: member.userId, name: member.name })),
    ...organization.teams.flatMap(team => (team.members ?? []).map(person => ({ id: person.id, name: person.name, src: person.avatarUrl }))),
    ...(sessionUser ? [{ id: sessionUser.id, name: sessionUser.displayName || sessionUser.email, src: sessionUser.avatarUrl }] : []),
  ], [state?.members, organization.teams, sessionUser?.id, sessionUser?.displayName, sessionUser?.email, sessionUser?.avatarUrl]);
  const sharedVoice = useOptionalSharedPersonalAgentVoice();
  React.useEffect(() => {
    if (sharedVoice?.state === 'connecting' || sharedVoice?.state === 'listening') {
      setDismissedVoiceErr('');
    }
  }, [sharedVoice?.state]);
  if (publicMode) return <PublicEntry mode={publicMode} nav={nav} previousIdentity={previousIdentity.current} />;
  const base = routeBase, module = currentModule;
  // 空间设置只处理本公司；不能为此授予系统设置/后台管理权限。
  // Search and approvals keep input focus / filters when the selected item changes in place.
  const stablePageRoute = MODULE_VIEW_SET.has(route.view)||route.view==='emails'||route.view==='search'||route.view==='approvals'||(COMPANY_ADMIN_VIEWS.has(route.view)&&!personalSection);
  const permitted = !!personalSection || canOpenMistView(route, { canAccessView: session.canAccessView, hasPermission: session.hasPermission, platformOperator: session.user?.platformRole === 'platform_admin', platformCompany: Boolean(platformCompany), hiddenSections }, REFERENCE_PREVIEW) || platformOnly && ['system-settings','settings'].includes(route.view), live = LIVE_VIEWS.has(route.view) || MODULE_VIEW_SET.has(route.view) || COMPANY_ADMIN_VIEWS.has(route.view);
  const Page = personalSection ? AccountPage : platformCompany && COMPANY_ADMIN_VIEWS.has(route.view) ? PlatformCompanySettingsPage : platformOnly && ['system-settings','settings'].includes(route.view) ? PlatformSettingsPage
    : own(PAGES, route.view) ?? null;
  const pageLoading = Page === SettingsPage || Page === PlatformCompanySettingsPage
    ? <CompanyManagementLoading /> : <PageLoading />;
  // 二级页（详情 / 新建）：应用内有上一页时按历史返回，直接打开链接时回到所属模块。
  const backTarget = route.view.includes('/') ? { view: base, label: (module && productName(module)) ?? own(LABELS, base) ?? '' } : null;
  const user = session.user!;
  const workspaceProfileName = state?.settings.profileName?.trim() || '';
  const name = (workspace.workspace?.ownerId === user.id ? workspaceProfileName : '') || user.displayName || user.email;
  // Shell status floats under the topbar (MistAppShell notices) instead of pushing the page title down.
  const canAdminister = session.hasPermission('users:admin'), errorGap = workspace.error ? settingsGap(workspace.error) : null;
  const shellNoticeList = [
    platformCompany && <Banner variant="inline" key="platform" tone="neutral" preserveTitle title={ui`公司管理 · ${platformCompany.companyName}`} actions={<Button loading={exitingSupport} onClick={()=>void exitManagement()}>{uiText("返回平台")}</Button>}/>,
    workspace.pendingCreate && !workspace.saving && <Banner variant="inline" key="create" tone="warn" title={uiText("历史数据创建结果需要核对")} actions={<Button onClick={()=>void workspace.createWorkspace(workspace.pendingCreate!.name,workspace.pendingCreate!.seed).catch(report)}>{uiText("核对创建结果")}</Button>}>{workspace.pendingCreate.name}{uiText("：将查询并继续同一次创建。")}</Banner>,
    workspace.pending && !workspace.saving && !pendingClaimed && !(workspace.pending.kind==='mail-send'&&route.view==='emails') && !(workspace.pending.kind==='command'&&route.view==='calendar'&&workspace.pending.command?.type?.startsWith('calendar.')) && !(workspace.pending.kind==='upload'&&claimedUpload===workspace.pending.requestId) && <Banner variant="inline" key="pending" tone="warn" title={uiText("上次操作的结果需要核对")} actions={<><Button loading={workspace.saving} onClick={()=>void workspace.recover().catch(report)}>{uiText("核对原请求")}</Button>{workspace.pending.kind!=='mail-send'&&workspace.discardPending&&<Button variant="quiet" disabled={workspace.saving} onClick={()=>void workspace.discardPending!().catch(report)}>{uiText("放弃原请求")}</Button>}</>}>{uiText("核对前会保留原请求，避免重复保存。")}{uiText(workspace.pending.kind==='upload'?'如尚未上传成功，请在原页面重新选择同一附件。':workspace.pending.kind==='mail-send'?'上次邮件发送未收到服务器回执；核对时使用原发送请求，已登记的不会重复投递。':'')}</Banner>,
    // 审批人、公司抬头等设置缺口，重新读取解决不了：管理员直接去对应设置，其他人知道该找谁。
    workspace.error && !workspace.pending && (errorGap
      ? <Banner variant="inline" key="error" tone="bad" title={uiText(workspace.error)} actions={canAdminister ? <Button onClick={()=>go('settings',undefined,{section:errorGap.section})}>{uiText(errorGap.label)}</Button> : undefined}>{canAdminister ? undefined : uiText(errorGap.ask)}</Banner>
      : <Banner variant="inline" key="error" tone="bad" title={uiText(workspace.error)} actions={<Button onClick={()=>void workspace.refresh()}>{uiText("重新读取")}</Button>} />),
    // A page's own failure that the shell already shows (same text) is not repeated.
    ...pageFailures.filter(item => item.detail !== workspace.error).map(item => <Banner variant="inline" key={'page:'+item.id} tone="bad" title={uiText(item.title)} actions={item.retry ? <Button onClick={item.retry}>{uiText(item.retryLabel?.trim() || "重试")}</Button> : undefined}>{item.detail}</Banner>)
  ].filter(Boolean);
  // Collapsing remembers which notices were seen; a new or changed notice shows again. The topbar status reopens them.
  const shellNoticeKey = shellNoticeList.map(item => (item as React.ReactElement).key).join('|') + '|' + (workspace.error || '') + '|' + pageFailures.map(item => item.detail).join('|');
  const noticesHidden = !!shellNoticeList.length && hiddenNoticeKey === shellNoticeKey;
  const toastNotice = toastItems.length ? <NotificationToast key="toast" items={toastItems} onDismiss={() => setToastIds([])}
    onOpen={n => { setToastIds([]); openShellNotice(n, false); }}
    onOpenAll={() => { setToastIds([]); setNotifications(true); }} /> : null;
  const voiceCallActive = Boolean(
    sharedVoice
    && base !== 'assistant'
    && (sharedVoice.state === 'connecting' || sharedVoice.state === 'listening' || sharedVoice.state === 'speaking'),
  );
  const voiceCallErrorNotice = Boolean(
    sharedVoice
    && base !== 'assistant'
    && sharedVoice.state === 'error'
    && sharedVoice.error
    && dismissedVoiceErr !== sharedVoice.error,
  ) && sharedVoice ? (
    <Banner
      variant="inline"
      data-voice-banner="true"
      key="voice-call-error"
      tone="warn"
      icon={AudioLines}
      title={uiText('小竹语音连接中断')}
      actions={
        <>
          <Button size="sm" variant="quiet" onClick={() => { setDismissedVoiceErr(''); void sharedVoice.start(); }}>
            {uiText('重新连接')}
          </Button>
          <Button size="sm" variant="quiet" onClick={() => setDismissedVoiceErr(sharedVoice.error || 'dismissed')}>
            {uiText('关闭')}
          </Button>
        </>
      }
    >
      {sharedVoice.error}
    </Banner>
  ) : null;
  const voiceCallNotice = voiceCallActive && sharedVoice ? (
    <Banner
      variant="inline"
      data-voice-banner="true"
      key="voice-call"
      tone="ai"
      icon={AudioLines}
      title={uiText(
        sharedVoice.state === 'connecting'
          ? '小竹语音 · 正在接通'
          : sharedVoice.muted
            ? '小竹语音 · 已静音'
            : sharedVoice.state === 'speaking'
              ? '小竹语音 · 正在播报'
              : '小竹语音 · 正在听',
      )}
      actions={
        <>
          {sharedVoice.audioBlocked && (
            <Button size="sm" variant="primary" data-voice-unlock="true" onClick={() => void sharedVoice.unlockAudio()}>
              {uiText('点击开启声音')}
            </Button>
          )}
          {sharedVoice.state === 'speaking' && (
            <Button size="sm" variant="quiet" icon={Square} onClick={sharedVoice.interrupt}>
              {uiText('停止播报')}
            </Button>
          )}
          <Button size="sm" variant="quiet" icon={sharedVoice.muted ? MicOff : Mic} disabled={sharedVoice.state === 'connecting'} onClick={sharedVoice.toggleMute}>
            {uiText(sharedVoice.muted ? '取消静音' : '静音')}
          </Button>
          <Button size="sm" variant="quiet" onClick={() => go('assistant')}>
            {uiText('返回小竹')}
          </Button>
          <Button size="sm" variant="danger" icon={PhoneOff} onClick={sharedVoice.end}>
            {uiText('挂断')}
          </Button>
        </>
      }
    >
      <VoiceCallLiveText fallback={sharedVoice.transcript || sharedVoice.reply || undefined} />
    </Banner>
  ) : voiceCallErrorNotice;
  const voiceDemoNotice = sharedVoice?.pendingUiDemo ? (
    <Banner
      variant="inline"
      data-voice-banner="true"
      key="voice-demo-guard"
      tone="warn"
      icon={AudioLines}
      title={uiText('小竹语音即将开始界面演示')}
      actions={
        <>
          <Button size="sm" onClick={sharedVoice.confirmUiDemo}>
            {uiText('立即演示')}
          </Button>
          <Button size="sm" variant="quiet" onClick={sharedVoice.cancelUiDemo}>
            {uiText('取消')}
          </Button>
        </>
      }
    >
      {sharedVoice.pendingUiDemo.prompt}
    </Banner>
  ) : null;
  const visibleShellNotices = noticesHidden ? [] : shellNoticeList;
  const shellNotices = voiceDemoNotice || voiceCallNotice || visibleShellNotices.length || toastNotice
    ? [...(voiceCallNotice ? [voiceCallNotice] : []), ...visibleShellNotices, ...(voiceDemoNotice ? [voiceDemoNotice] : []), ...(toastNotice ? [toastNotice] : [])]
    : undefined;
  const orgEntry = platformOnly || platformCompany ? null : organizationEntry({
    organization: { ...organization, teams: organization.teams.map(team => ({ ...team, members: team.members?.map(person => person.id === user.id ? { ...person, avatarUrl: user.avatarUrl ?? undefined } : person) })) },
    department: user.department, companyName: workspace.workspace?.name, teamId: teamView.teamId,
    onSelect: id => { teamView.select(id); setOrganizationOpen(false); },
    onCompanyProfile: session.canAccessView(View.SystemSettings) ? () => { setOrganizationOpen(false); go('company-settings', undefined, { section: 'profile' }); } : undefined,
    onManageTeams: session.hasPermission('hr:write') && !session.localMode && !platformCompany ? () => { setOrganizationOpen(false); go('company-settings', undefined, { section: 'teams' }); } : undefined,
  });
  const localizedOrgEntry = orgEntry && (orgEntry.name === '全部小组' || orgEntry.name === '部门未设置') ? { ...orgEntry, name: uiText(orgEntry.name) } : orgEntry;
  return (
    <AvatarDirectory people={directoryPeople}><Nav.Provider value={nav}><MistReviewProvider><MistDensityContext.Provider value={density||'default'}>
      <PageNavigationGuardContext.Provider value={registerNavigationGuard}><PageBackRegistrationContext.Provider value={registerPageBack}><MistAppShell collapsed={collapsed} scrollKey={scrollPosition.current.key} notices={shellNotices} onCloseNotices={visibleShellNotices.length ? () => setHiddenNoticeKey(shellNoticeKey) : undefined}
        sidebar={<CountedSidebar sections={sections} activeId={base === 'development' ? 'development' : COMPANY_ADMIN_VIEWS.has(base) && !(platformOnly && ['system-settings','settings'].includes(base)) ? 'company-settings' : base}
          onNavigate={navigateModule} onPrefetch={prefetchModule} collapsed={collapsed} onToggleCollapsed={() => setCollapsed(value => !value)}
          workspace={platformOnly ? { symbol: 'S', name: 'Sylway Cloud', caption: '平台运营', onClick:()=>go('platform-admin') } : platformCompany ? { symbol: platformCompany.companyName.slice(0,1), name: platformCompany.companyName, caption: '平台管理', onClick:()=>go('company-settings') } : { ...localizedOrgEntry!,
            expanded: organizationOpen, onClick:()=>{setOrganizationOpen(value=>!value);if(!organizationOpen)organization.retry();} }}
          account={{ name, identityKey:user.id, caption: roles, avatarUrl: user.avatarUrl ?? undefined, onClick: () => go('account') }}
          onSearch={() => setPalette(true)}
          assistant={activeAgentTask ? {
            title: '小竹',
            activityLabel: [uiText('小竹'), activeAgentTask.name, agentActivityLabel].join(' · '),
            text: <span aria-live="polite" aria-atomic="true">
              <span className="mist-side-ai-task" title={activeAgentTask.name}>{activeAgentTask.name}</span>
              <span className="mist-side-ai-stage">{agentActivityLabel}</span>
            </span>,
            onClick: () => go('assistant', activeAgentTask.id, { section: 'task-origin' }),
          } : undefined} />}
        topbar={scrolled => <MistTopbar scrolled={scrolled} onBack={backTarget ? goBack : undefined} backLabel={backTarget ? '返回' + backTarget.label : undefined} crumbs={platformOnly && ['system-settings','settings'].includes(route.view) ? [{label:'平台运营'},{label:'平台设置'}] : crumbsFor(route, go, state?.devs.find(d=>d.id===route.id)?.code || state?.orders.find(o=>o.id===route.id)?.code, state?.versions.find(v=>v.id===route.versionId)?.label)}
          sync={base === 'account' || !Page ? undefined : platformOnly ? { state: 'ok', text: '平台运营' } : platformCompany ? { state: 'ok', text: '平台管理' } : !live||workspace.error||workspace.pending||workspace.pendingCreate||workspace.loading||workspace.saving||shellNoticeList.length ? { state: workspace.error||(workspace.pending||workspace.pendingCreate)&&!workspace.saving ? 'offline' : workspace.loading||workspace.saving ? 'syncing' : 'ok', text: workspace.saving ? '正在保存' : workspace.loading ? '读取公司数据' : (workspace.pending||workspace.pendingCreate) ? '需要核对同步状态' : workspace.error ? '操作未完成' : live ? '查看提示' : '设计组件展示', ...(shellNoticeList.length ? { onClick: () => setHiddenNoticeKey(noticesHidden ? '' : shellNoticeKey), expanded: !noticesHidden } : {}) } : undefined}
          theme={theme} onToggleTheme={toggleTheme} onSearch={() => setPalette(true)}
          extra={<>{!(platformOnly || platformCompany) && !route.id && !route.view.includes('/') && <ModuleWorkButton view={route.view} />}{!(platformOnly || platformCompany) && <MistReviewButton/>}<ManualLink /></>} notifications={platformOnly || platformCompany ? undefined : { unread: visibleNotifications.some(n=>!n.readAt), onClick:()=>setNotifications(true) }} />}
      >
        {!Page ? <EmptyState title={uiText("没有找到此页面")} action={<Button onClick={() => go('cockpit')}>{uiText("返回我的工作")}</Button>} />
          : !permitted ? <div data-ai-page-denied="true"><EmptyState icon={ShieldCheck} title={uiText("没有查看权限")} description={uiText("当前账号无法访问此业务。")} action={<Button onClick={() => go('cockpit')}>{uiText("返回我的工作")}</Button>} /></div>
          : Page ? (
            <TeamViewScope teamId={COMPANY_ADMIN_VIEWS.has(base) || base === 'account' ? 'all' : teamView.teamId} actorId={user.id} teams={organization.teams}>
              <MistPresentedErrorContext.Provider value={workspace.error || undefined}>
                <PageLoadBoundary resetKey={`${session.sessionKey}:${workspace.workspace?.id ?? ''}:${route.view}:${route.id ?? ''}:${route.section ?? ''}`} autoRecoverChunkError hasUnsavedChanges={hasNavigationGuard} fallback={retry => <MistPage><Banner tone="bad" title={uiText('页面未能加载')} actions={<Button onClick={retry}>{uiText('重新加载')}</Button>} /></MistPage>}>
                  <React.Suspense fallback={pageLoading}>
                    <Page key={session.sessionKey + ':' + workspace.workspace?.id + ':' + (stablePageRoute ? route.view : JSON.stringify(route))} />
                    <PageIdlePreloads sections={sections} platformOnly={platformOnly} platformCompany={!!platformCompany} />
                  </React.Suspense>
                </PageLoadBoundary>
              </MistPresentedErrorContext.Provider>
            </TeamViewScope>
          )
          : <EmptyState title={uiText("没有找到此页面")} action={<Button onClick={() => go('cockpit')}>{uiText("返回我的工作")}</Button>} />}
      </MistAppShell></PageBackRegistrationContext.Provider></PageNavigationGuardContext.Provider>
      <ExportConfirmHost scope={JSON.stringify([session.sessionKey, user.id, user.companyId, user.roles, user.roleIds, user.permissions, user.permissionCeiling, user.businessAttributes, user.globalBusinessScope, workspace.workspace?.id, workspace.workspace?.access, teamView.teamId, route])} />
      <CommandPalette open={palette} onClose={() => setPalette(false)} query={query} onQueryChange={setQuery} items={commands} />
      <AssistantDrawer
        key={aiScope}
        open={ai}
        onClose={() => { setAI(false); setAiMinimized(false); }}
        onOpen={() => openAI()}
        floatingTrigger={canAI && base !== 'assistant'}
        shortcutHint="⌘J"
        minimized={aiMinimized}
        onMinimizedChange={setAiMinimized}
        contextSummary={{ pageLabel: pageContext.pageLabel, recordLabel: pageContext.recordLabel, statusSummary: pageContext.statusSummary, roleLabel: pageContext.roleLabel }}
        onResumeTakeover={canAI && !aiBusy && aiGuide.resumableTakeover ? () => aiGuide.resumeFromTakeover() : undefined}
        onDismissTakeover={aiGuide.resumableTakeover ? aiGuide.dismissTakeover : undefined}
        guideBusy={aiBusy}
        guideActive={Boolean(aiGuide.activeGuide)}
        onStartGuide={steps => {
          const matchedIdx = msgs.findIndex(m => m.role === 'assistant' && m.guideSteps === steps);
          let matchedIntent = lastUserIntentRef.current;
          if (matchedIdx > 0) {
            for (let k = matchedIdx - 1; k >= 0; k--) {
              const prev = msgs[k];
              if (prev.role === 'user') { matchedIntent = prev.text; break; }
            }
          }
          return aiGuide.startGuide(
            steps,
            matchedIntent
              ? { intent: matchedIntent, allowAutoDiscardUnsaved: allowsAutoDiscardUnsaved(matchedIntent, Boolean(findVisibleUnsavedGuardDialog())) }
              : undefined,
          );
        }}
        onExpand={(draftText) => expandAI(Boolean(draftText), draftText)}
        expandDisabled={aiBusy}
        onOpenManual={() => openManualWindow(currentRole ?? undefined)}
        onAttachFiles={canAI&&!aiBusy?attachFromDrawer:undefined}
        attachmentAccept={TASK_ATTACHMENT_ACCEPT}
        busy={aiBusy}
        voiceCallActive={voiceCallActive}
        onStop={stopAI}
        onClear={clearAI}
        onCopy={copyAiReply}
        messages={[overview(),...msgs,...(aiBusy&&!(aiActiveReplyKeyRef.current&&msgs.some(m=>(m as ChatMessage&{_replyKey?:string})._replyKey===aiActiveReplyKeyRef.current))?[{role:'typing'} as ChatMessage]:[])]}
        onSend={question=>void send(question)}
        sub={uiText(aiBusy?'正在生成':undefined)}
        suggestions={aiBusy || msgs.length > 0 ? [] : buildAiSuggestions(route, currentRecordStatus, currentRole).map(uiText)}
      />
      <NotificationCenter open={notifications} onClose={()=>setNotifications(false)} items={visibleNotifications} digest={dailyDigest} digestEnabled={!!state?.settings.notifications.digest}
        busy={workspace.saving||workspace.agentTaskNotices?.reading}
        error={workspace.agentTaskNotices?.error&&<Banner tone="bad" title={uiText(workspace.agentTaskNotices.error)} actions={<Button onClick={()=>void workspace.agentTaskNotices?.refresh()}>{uiText('重新加载')}</Button>}/>}
        onOpenItem={n=>{openShellNotice(n, true);}}
        onOpenDigest={target=>{if(!canOpenAiTarget(target.view,target.id,target.section))return;setNotifications(false);go(target.view,target.id,target);}}
        onReadAll={()=>void readAllMistNotices(workspace,visibleNotifications).catch(report)}
        onViewAll={()=>{setNotifications(false);go('notifications');}} />
    </MistDensityContext.Provider></MistReviewProvider></Nav.Provider></AvatarDirectory>
  );
}

function WorkspaceGuideHost({
  route,
  continuationHandlerRef,
  agentSettledHandlerRef,
  navigateHandlerRef,
  pendingAgentRouteRef,
  hasUnsavedGuardRef,
  coPilotActiveViewRef,
  children,
}: {
  route: Route;
  continuationHandlerRef: React.MutableRefObject<GuideContinuationHandler | null>;
  agentSettledHandlerRef: React.MutableRefObject<((event: AiGuideSettledEvent) => void) | null>;
  navigateHandlerRef: React.MutableRefObject<((next: Route) => void) | null>;
  pendingAgentRouteRef: React.MutableRefObject<Route | null>;
  hasUnsavedGuardRef: React.MutableRefObject<(() => boolean) | null>;
  coPilotActiveViewRef: React.MutableRefObject<string | null>;
  children: React.ReactNode;
}) {
  const session = useMistSession();
  const workspace = useMistWorkspace();
  const aiScope = session.sessionKey + ':' + (workspace.workspace?.id ?? '');
  const voiceScope = aiScope + ':' + session.hasPermission('ai:chat');
  const guideView = resolveGuideViewKey(route);
  const guideViewRef = React.useRef(guideView);
  React.useLayoutEffect(() => {
    guideViewRef.current = guideView;
  }, [guideView]);
  const rawPageLabel = resolveGuideSectionLabel(guideView) || resolvePageLabel(route);
  const currentPageLabel = rawPageLabel ? uiText(rawPageLabel).trim().slice(0, 80) : undefined;
  const voiceHiddenSections = React.useMemo(
    () => new Set((workspace.workspace?.access?.hidden ?? []).map(sec => sec.key)),
    [workspace.workspace?.access?.hidden],
  );
  const currentFocusSource = resolveCurrentAiSource(route, workspace.state, session, voiceHiddenSections);
  const currentVoicePage = [currentPageLabel, currentFocusSource?.label?.trim()]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
    .slice(0, 60) || undefined;
  const handleAgentNavigate = React.useCallback((rawView: string) => {
    const next = resolveAgentNavigateRoute(rawView);
    if (!next) return;
    const nextPersonalSection = personalSettingsSection(next);
    const nextPlatformOnly = session.user?.platformRole === 'platform_admin' && !workspace.workspace;
    const nextPermitted = Boolean(
      nextPersonalSection
      || canOpenMistView(
        next,
        {
          canAccessView: session.canAccessView,
          hasPermission: session.hasPermission,
          platformOperator: session.user?.platformRole === 'platform_admin',
          platformCompany: Boolean(session.user?.platformCompany),
          hiddenSections: voiceHiddenSections,
        },
        REFERENCE_PREVIEW,
      )
      || (nextPlatformOnly && ['system-settings', 'settings'].includes(next.view)),
    );
    if (!nextPermitted) {
      throw new Error(uiText('当前账号没有查看该页面的权限'));
    }
    if (navigateHandlerRef.current) {
      pendingAgentRouteRef.current = null;
      navigateHandlerRef.current(next);
      return;
    }
    pendingAgentRouteRef.current = next;
  }, [navigateHandlerRef, pendingAgentRouteRef, session.canAccessView, session.hasPermission, session.user?.platformRole, workspace.workspace]);
  const handleRequestContinuation = React.useCallback<GuideContinuationHandler>(
    async ctx => (await continuationHandlerRef.current?.(ctx)) ?? null,
    [continuationHandlerRef],
  );
  const handleAgentSettled = React.useCallback((event: AiGuideSettledEvent) => {
    agentSettledHandlerRef.current?.(event);
  }, [agentSettledHandlerRef]);
  const checkUnsavedChanges = React.useCallback(
    () => Boolean(hasUnsavedGuardRef.current?.()) && coPilotActiveViewRef.current !== guideViewRef.current,
    [hasUnsavedGuardRef, coPilotActiveViewRef],
  );
  return (
    <PersonalAgentVoiceProvider scope={voiceScope} workspaceId={workspace.workspace?.id} hasUnsavedChanges={checkUnsavedChanges} currentPage={currentVoicePage}>
      <AiGuideProvider
        scopeKey={aiScope}
        voiceScope={voiceScope}
        currentView={guideView}
        pageLabel={currentPageLabel}
        onNavigate={handleAgentNavigate}
        onRequestContinuation={handleRequestContinuation}
        onAgentSettled={handleAgentSettled}
      >
        {children}
      </AiGuideProvider>
    </PersonalAgentVoiceProvider>
  );
}

export default function WorkspaceApp(props: WorkspaceProps) {
  const [route, setRoute] = React.useState<Route>(readMistRoute);
  const continuationHandlerRef = React.useRef<GuideContinuationHandler | null>(null);
  const agentSettledHandlerRef = React.useRef<((event: AiGuideSettledEvent) => void) | null>(null);
  const navigateHandlerRef = React.useRef<((next: Route) => void) | null>(null);
  const pendingAgentRouteRef = React.useRef<Route | null>(null);
  const hasUnsavedGuardRef = React.useRef<(() => boolean) | null>(null);
  const coPilotActiveViewRef = React.useRef<string | null>(null);
  return (
    <MistWorkspaceProvider>
      <WorkspaceGuideHost route={route} continuationHandlerRef={continuationHandlerRef} agentSettledHandlerRef={agentSettledHandlerRef} navigateHandlerRef={navigateHandlerRef} pendingAgentRouteRef={pendingAgentRouteRef} hasUnsavedGuardRef={hasUnsavedGuardRef} coPilotActiveViewRef={coPilotActiveViewRef}>
        <AppInner {...props} route={route} setRoute={setRoute} continuationHandlerRef={continuationHandlerRef} agentSettledHandlerRef={agentSettledHandlerRef} navigateHandlerRef={navigateHandlerRef} pendingAgentRouteRef={pendingAgentRouteRef} hasUnsavedGuardRef={hasUnsavedGuardRef} coPilotActiveViewRef={coPilotActiveViewRef} />
      </WorkspaceGuideHost>
    </MistWorkspaceProvider>
  );
}
