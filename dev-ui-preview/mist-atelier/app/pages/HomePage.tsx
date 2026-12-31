import { addToMap, mapNumber } from '../../../../server/src/shared/numericMap';
import type { ModuleEditorSpec } from './modules/ModuleWorkbench';
import { businessWhen } from './modules/pageKit';
import { SetupChecklist } from './SetupChecklist';
import { memberSelectOptions, workspaceMembers } from '../runtime/members';
import { calendarVisibleTo, calendarWithDerived } from '../runtime/derivedCalendar';
import { isRecognizedMistInvoice, mistMoneyMinor, MIST_LOGISTICS_DUTY } from '../../../../server/src/shared/mistWorkspacePure';
import {isInternalDeliveryTask} from '../../../../server/src/shared/mistInternalDelivery';
import {stableJson} from '../../../../server/src/shared/stableJson';
import { interfaceLocale, isEnglishCatalogueLoaded, uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { businessNow, businessToday, safeBusinessDate } from '../runtime/businessClock';
import { shiftCalendarDay } from '../../../../server/src/shared/mistBusinessClock';
/** T1 工作台：保留 Mist 的问候、统计、焦点、简报、任务与日程构图。 */
import React from 'react';
import { ArrowRight, BadgeCheck, FileText, Layers, Plus, Ship, SlidersHorizontal, Sparkles, Wallet, ArrowUpRight, X } from 'lucide-react';
import { AIBrief, Agenda, Button, Card, CardBody, CardHeader, Dialog, Dropdown, EmptyState, Field, FormGrid, HeroFocus, KeyValue, MistPage, PageHeader, Segmented, Select, Skeleton, StatCard, StatGrid, Switch, TaskList, TextLink, WeekStrip, useToast, type TaskItem } from '../../../../components/mist';
import type { MistTarget, MistTask } from '../../../../server/src/shared/mistWorkspace';
import { IMG, STAGES } from '../data';
import { useNav } from '../nav';
import { canOpenMistView } from '../routeAccess';
import { useMistSession } from '../runtime/auth';
import { useMistWorkspace, type MistCommandRecovery } from '../runtime/workspace';
import { useMyDisplayName } from '../runtime/me';
import {mistActivityTitle} from '../runtime/activityLabels';
import { visibleMistNotifications } from '../runtime/notificationPreferences';
import { isRiskSourceHidden, collectHiddenCounterpartyNames, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import {openMistNotice,opensOriginalAgentTask} from '../runtime/agentTaskNotices';
import { useOptionalMistReviews } from '../runtime/reviews';
import { loadWithTransientRetry } from '../runtime/chunkRecovery';

const LazyModuleEditorDialog = React.lazy(() => loadWithTransientRetry(() => import('./modules/ModuleWorkbench')).then(m => ({ default: m.ModuleEditorDialog })));
const LazyAgentProposalDialog = React.lazy(() => loadWithTransientRetry(() => import('./AgentProposalDialog')).then(m => ({ default: m.AgentProposalDialog })));
import { mistWorkQueue, mistMyTasks, isMyMistTask, mistEmailFollowUpTaskIds, accountHandoverPresentation, type MistWorkOptions } from '../runtime/workQueue';
import { View } from '../../../../types';
import { firstWorkspaceImage, useWorkspaceImage } from '../runtime/useWorkspaceImage';
import { FailureNotice } from '../runtime/FailureNotice';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { ManualLink, openManualWindow } from './ManualLink';
import { resolveManualRole, type ManualRoleKey } from '../runtime/manual';

interface RoleQuickstartAction {
  label: string;
  prompt: string;
  mode?: 'floating' | 'full';
}

interface RoleDirectShortcut {
  label: string;
  view: string;
  section?: string;
  requiredView: string;
  permission?: string;
}

const ROLE_QUICKSTART: Record<ManualRoleKey, {
  label: string;
  actions: readonly RoleQuickstartAction[];
  shortcuts: readonly RoleDirectShortcut[];
}> = {
  sales: {
    label: '业务员上手',
    actions: [
      { label: '新建销售订单', prompt: '帮我在界面上打开新建销售订单并试填，停在提交按钮让我核对' },
      { label: '新建客户报价', prompt: '带我打开定价试算与新建报价页面，填好基础参数后停在保存前让我确认' },
      { label: '起草采购合同', prompt: '帮我打开新建采购合同页面，按已批订单填好明细并停在提交审批前让我核对' },
    ],
    shortcuts: [
      { label: '新建销售订单', view: 'orders/new', requiredView: 'orders', permission: 'orders:write' },
      { label: '报价管理', view: 'quotations', requiredView: 'quotations' },
      { label: '采购与委外', view: 'procurement', requiredView: 'procurement' },
    ],
  },
  sales_manager: {
    label: '部门主管上手',
    actions: [
      { label: '打开待我审批', prompt: '带我打开审批与放行中心，先定位待我手写签字审批的报价、订单或采购合同' },
      { label: '查风险与放行', prompt: '帮我汇总本组高风险预警、客户冻结状态与待审批的带风险放行申请', mode: 'full' },
      { label: '看本组进度', prompt: '汇总本组临期订单、待确认采购合同与未回款应收进度', mode: 'full' },
    ],
    shortcuts: [
      { label: '审批与放行', view: 'approvals', requiredView: 'approvals' },
      { label: '风险管理', view: 'risks', requiredView: 'risks' },
      { label: '业务全景', view: 'dashboard', requiredView: 'dashboard' },
    ],
  },
  qc: {
    label: 'QC 质检上手',
    actions: [
      { label: '填产前样评审', prompt: '帮我打开产前样评审表单，准备填入检验结论与意见并停在提交前让我确认' },
      { label: '查待检验任务', prompt: '列出当前待认领和进行中的样品评审、巡检与大货尾检 QC 任务', mode: 'full' },
      { label: '登记尾期质检', prompt: '带我打开 QC 工作台的大货尾检检验单，准备填写 AQL 抽检结论并停在提交前让我确认' },
    ],
    shortcuts: [
      { label: 'QC 工作台', view: 'qc-workbench', requiredView: 'qc-workbench' },
      { label: '生产看板', view: 'production-board', requiredView: 'production-board' },
      { label: '样品管理', view: 'samples', requiredView: 'samples' },
    ],
  },
  logistics: {
    label: '后勤单证上手',
    actions: [
      { label: '协同出运计划', prompt: '帮我打开货运管理出运计划，按已批订单排期并停在保存前让我核对' },
      { label: '接手本票装箱', prompt: '带我查看待物流接手的出运单，核对装箱与运输安排并停在保存前让我确认' },
      { label: '核对报关单证', prompt: '汇总待签发 CI/PL、待补充商品归类和待放行的报关单清单', mode: 'full' },
    ],
    shortcuts: [
      { label: '出运计划', view: 'shipments', section: 'plans', requiredView: 'shipments' },
      { label: '出运执行', view: 'shipments', section: 'execution', requiredView: 'shipments' },
      { label: '外贸报关', view: 'customs', requiredView: 'customs' },
    ],
  },
  finance: {
    label: '财务工作台上手',
    actions: [
      { label: '登记银行到账', prompt: '带我打开财务管理登记银行到账弹窗，准备按银行水单填写入账信息并停在保存前让我核对' },
      { label: '复核采购结算', prompt: '带我打开采购结算复核页，核对供应商发票信息并停在提交前让我确认' },
      { label: '查逾期应收', prompt: '汇总本月逾期应收账款与已批待打款申请清单', mode: 'full' },
    ],
    shortcuts: [
      { label: '财务管理', view: 'payment-vouchers', requiredView: 'payment-vouchers' },
      { label: '应付待办', view: 'payment-vouchers', section: 'payables', requiredView: 'payment-vouchers' },
      { label: '发票管理', view: 'invoices', requiredView: 'invoices' },
    ],
  },
  admin: {
    label: '管理员工作台上手',
    actions: [
      { label: '打开待我审批', prompt: '带我打开审批与放行中心，先定位待审批的报价、订单或大额付款单据' },
      { label: '新建员工账号', prompt: '帮我打开新建员工账号页面，填好部门与岗位角色并停在保存前让我确认' },
      { label: '看经营汇总', prompt: '帮我汇总本月各业务小组接单额、回款率与临期交货风险', mode: 'full' },
    ],
    shortcuts: [
      { label: '审批与放行', view: 'approvals', requiredView: 'approvals' },
      { label: '账号管理', view: 'company-settings', section: 'accounts', requiredView: 'system-settings', permission: 'users:admin' },
      { label: '业务全景', view: 'dashboard', requiredView: 'dashboard' },
    ],
  },
};

function quickstartDismissKey(account: string, workspaceId: string) {
  return `bambook.mist.home-role-quickstart-dismissed:${account}:${workspaceId}`;
}

function readQuickstartDismissed(key: string): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage?.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeQuickstartDismissed(key: string) {
  try {
    if (typeof window !== 'undefined') window.localStorage?.setItem(key, '1');
  } catch {
    // Ignore storage write errors in restricted browser environments.
  }
}

const parseDay = (date: string) => new Date(`${date}T12:00:00Z`);
function weekDays(date: string) {
  const start = shiftCalendarDay(date, -((parseDay(date).getUTCDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, index) => {
    const key = shiftCalendarDay(start, index);
    return { key, weekday: ['一', '二', '三', '四', '五', '六', '日'][index], day: Number(key.slice(8, 10)) };
  });
}
const money = (value: number) => Number.isFinite(value) ? value.toLocaleString(interfaceLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
function safeInvoiceMinor(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  try {
    return mistMoneyMinor(value);
  } catch {
    const rounded = Math.round(value * 100);
    return Number.isSafeInteger(rounded) && rounded > 0 ? rounded : null;
  }
}
const ADMIN_GOVERNANCE_ENTITY_TYPES = new Set(['workspace', 'teamScope', 'settings', 'company', 'seal', 'hr', 'department', 'role', 'user', 'admin']);
const ADMIN_GOVERNANCE_EVENT_RE = /^(?:启用|停用|修改)印章|管理业务线|调整小组「|成员交接：|更新公司资料|配置审批资格|新增成员|停用成员|启用成员/;
function isAdminGovernanceEvent(event: { entityType?: string; text?: string }) {
  return ADMIN_GOVERNANCE_ENTITY_TYPES.has(event.entityType || '') || ADMIN_GOVERNANCE_EVENT_RE.test(event.text || '');
}

export function HomePage() {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const { route, go, openAI } = useNav(), toast = useToast(), session = useMistSession(), workspace = useMistWorkspace(), myName = useMyDisplayName(workspace.workspace, workspace.state);
  const canAI=session.hasPermission('ai:chat');
  const [proposalId, setProposalId] = React.useState('');
  const { state, loading, saving, pending, pendingCreate } = workspace;
  const [range, setRange] = React.useState<'today' | 'week'>('today');
  const [today, setToday] = React.useState(() => businessToday());
  const [day, setDay] = React.useState(today);
  const [sort, setSort] = React.useState<'due' | 'title'>('due');
  const [taskDialog, setTaskDialog] = React.useState(false), [selectedTask, setSelectedTask] = React.useState(''), [taskDone, setTaskDone] = React.useState(false);
  // mar64：新建 / 改期 / 转派待办。
  const me = session.user?.id || '', [todoSpec, setTodoSpec] = React.useState<ModuleEditorSpec | null>(null), members = workspaceMembers(workspace.workspace, workspace.state, session.user);
  const [reportVersion, setReportVersion] = React.useState<string | null>(null), [error, setError] = React.useState('');
  const [failedCommand,setFailedCommand]=React.useState<Omit<MistCommandRecovery,'revision'>|null>(null);
  const recovered=workspace.commandRecovery;
  React.useEffect(()=>{
    if(failedCommand&&recovered&&failedCommand.requestId===recovered.requestId&&failedCommand.workspaceId===recovered.workspaceId&&failedCommand.actorId===recovered.actorId&&recovered.workspaceId===workspace.workspace?.id&&recovered.actorId===me){setError('');setFailedCommand(null);}
  },[failedCommand,recovered,workspace.workspace?.id,me]);
  const [statView,setStatView]=React.useState<'development'|'qc'|'shipping'|'invoices'|null>(null);
  const hidden = new Set(workspace.workspace?.access?.hidden?.map(section => section.key) ?? []);
  const hiddenStats = { development: hidden.has('products')||!session.hasPermission('products:read'), qc: hidden.has('products')||hidden.has('qc')||!session.hasPermission('products:read')||!session.hasPermission('qc:read'), shipping: hidden.has('shipments')||!session.hasPermission('shipments:read'), invoices: hidden.has('receivables')||!session.hasPermission('invoices:read') };
  React.useEffect(() => { if (statView && hiddenStats[statView]) setStatView(null); }, [statView, hiddenStats.development, hiddenStats.qc, hiddenStats.shipping, hiddenStats.invoices]);
  const scope = `${session.sessionKey}:${workspace.workspace?.id ?? ''}`, activeScope = React.useRef(scope);
  React.useLayoutEffect(() => { activeScope.current = scope; }, [scope]);
  const manualRole = resolveManualRole(session.user);
  const businessLines = (session.user?.businessAttributes ?? []).map(item => String(item).trim().toLowerCase()).filter(Boolean);
  const isFabricBusinessLine = (item: string) => item === 'fabric' || item === 'fabric_business';
  const isGarmentBusinessLine = (item: string) => item === 'garment' || item === 'garment_business';
  const salesOrderLine = businessLines.length > 0 && businessLines.every(isFabricBusinessLine)
    ? 'fabric'
    : businessLines.length > 0 && businessLines.every(isGarmentBusinessLine)
      ? 'garment'
      : 'neutral';
  const quickstartAccount = session.user?.id || session.sessionKey || 'anonymous';
  const quickstartKey = quickstartDismissKey(quickstartAccount, workspace.workspace?.id ?? '');
  const [quickstartDismissed, setQuickstartDismissed] = React.useState(() => readQuickstartDismissed(quickstartKey));
  React.useEffect(() => { setQuickstartDismissed(readQuickstartDismissed(quickstartKey)); }, [quickstartKey]);
  const dismissQuickstart = () => { writeQuickstartDismissed(quickstartKey); setQuickstartDismissed(true); };
  const launchXiaozhuPrompt = (prompt: string, mode: 'floating' | 'full' = 'floating') => {
    if (typeof window !== 'undefined') {
      const detail = mode === 'full'
        ? { prompt, autoExecute: false, mode: 'full' as const }
        : { prompt, autoExecute: true };
      window.dispatchEvent(new CustomEvent('mist:xiaozhu-prompt', { detail }));
    }
  };
  const roleQuickstart = React.useMemo(() => {
    if (!manualRole) return null;
    const basePreset = ROLE_QUICKSTART[manualRole];
    if (manualRole !== 'sales' || salesOrderLine === 'neutral') return basePreset;
    const orderLabel = salesOrderLine === 'fabric' ? '新建面料订单' : '新建成衣订单';
    const orderPrompt = salesOrderLine === 'fabric'
      ? '帮我在界面上打开新建面料订单并试填，停在提交按钮让我核对'
      : '帮我在界面上打开新建成衣订单并试填，停在提交按钮让我核对';
    return {
      ...basePreset,
      actions: [{ ...basePreset.actions[0], label: orderLabel, prompt: orderPrompt }, ...basePreset.actions.slice(1)],
      shortcuts: [{ ...basePreset.shortcuts[0], label: orderLabel }, ...basePreset.shortcuts.slice(1)],
    };
  }, [manualRole, salesOrderLine]);
  const liveWorkspace=React.useRef(workspace);
  React.useLayoutEffect(()=>{liveWorkspace.current=workspace;},[workspace]);
  React.useEffect(()=>{const current=businessToday();setToday(current);setDay(current);},[scope,state?.settings.businessClock?.at]);
  const alive=React.useRef(true);React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const busy = loading || saving || !!pending || !!pendingCreate, operation = React.useRef(false);
  React.useEffect(() => { setTodoSpec(null); setProposalId(''); setTaskDialog(false); setSelectedTask(''); setReportVersion(null); setStatView(null); setError('');setFailedCommand(null); operation.current = false; }, [scope]);
  React.useEffect(() => { const update = () => setToday(businessToday()); const timer = window.setInterval(update, 60000); window.addEventListener('focus', update); return () => { window.clearInterval(timer); window.removeEventListener('focus', update); }; }, []);
  const days = weekDays(today), weekStart = days[0].key, weekEnd = days[6].key;
  const reviews = useOptionalMistReviews(), waitingReviews = reviews && !reviews.readError ? reviews.rows.filter(row => row.status === 'pending' && row.canDecide && row.queueRole !== 'higher_standby').length : 0;
  // 与侧栏同一口径：只列指定给我或我岗位的事项，「N 件事」= 侧栏「我的工作」数字。
  const canReadSuppliers = session.hasPermission('suppliers:read');
  const canReadCustomers = session.hasPermission('relations:read');
  const canReadProcurementPrice = session.hasPermission('procurement:write') || session.hasPermission('reports:admin');
  const claimsHidden = hidden.has('claims') || !session.hasPermission('aftersales:read');
  const workOptions: MistWorkOptions = { canRead: view => session.canAccessView(view as View), can: permission => session.hasPermission(permission), canReadSuppliers, canReadCustomers, canReadProcurementPrice, claimsHidden, me: session.user?.id ?? '', reviews: reviews?.readError ? [] : reviews?.rows, today, now: businessNow().toISOString(), workspaceId: workspace.workspace?.id, financialDisposals: workspace.workspace?.financialDisposals };
  const allTasks = mistMyTasks(state, workOptions);
  const followUpIds = new Set(state?.crm?.followUps.filter(f => !f.voided).map(f => f.nextTaskId));
  const manageable = [...allTasks, ...(state?.tasks ?? []).filter(t => t.done && (t.kind === 'personal' || t.kind === 'crm-follow-up' && followUpIds.has(t.id)) && isMyMistTask(t, workOptions, true))];
  const inRange = (date: string) => !date || (range === 'today' ? date <= today : date <= weekEnd);
  const tasks = allTasks.filter(task => (task.kind === 'shipping' && task.permission === MIST_LOGISTICS_DUTY) || inRange(task.due)).slice().sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title, 'zh-CN') : (a.due || '9999').localeCompare(b.due || '9999') || a.title.localeCompare(b.title, 'zh-CN'));
  const queue = mistWorkQueue(state, workOptions);
  const focus = tasks.at(0) ?? queue.at(0);
  const dev = focus?.target.view === 'development/detail' ? state?.devs.find(item => item.id === focus.target.id) : undefined;
  const version = dev ? state?.versions.find(item => item.devId===dev.id&&item.id === (focus?.target.versionId || dev.currentVersionId)) : undefined;
  const focusImageFile=state&&dev?(firstWorkspaceImage(state.files,version?.fileIds)||firstWorkspaceImage(state.files,dev.fileIds)):undefined;
  const focusImage=useWorkspaceImage(focusImageFile,'cutout-display');
  const report = state?.versions.find(item => item.id === reportVersion);
  const canOpenCalendar = !session.canAccessView || session.canAccessView(View.Calendar);
  const isPendingProposalForMe = (id?: string) =>
    Boolean(id && (state?.agentProposals ?? []).some(p => p.id === id && p.state === 'pending' && (!p.ownerId || !me || p.ownerId === me)));
  React.useEffect(() => {
    if (route.section === 'agent-proposal' && route.id && isPendingProposalForMe(route.id)) {
      setProposalId(route.id);
    }
  }, [route.section, route.id, state?.agentProposals, me]);
  const canOpenTarget = (target: MistTarget) => {
    if (target.section === 'agent-proposal') return isPendingProposalForMe(target.id);
    return canOpenMistView(
      target,
      {
        canAccessView: view => !session.canAccessView || session.canAccessView(view),
        platformOperator: session.user?.platformRole === 'platform_admin',
        platformCompany: Boolean(session.user?.platformCompany),
        hasPermission: permission => session.hasPermission(permission),
      },
      false,
    );
  };
  // Agent 提议在首页弹窗确认，不跳转页面；队列行与当前焦点都走这里。
  const openTarget = (target: MistTarget) => { if (busy) return; if (target.section === 'agent-proposal' && target.id) { if (isPendingProposalForMe(target.id)) setProposalId(target.id); return; } if (!canOpenTarget(target)) return; go(target.view, target.id, target); };
  const run = async (work: () => Promise<unknown>, success?: string) => {
    if (busy || operation.current) return;
    operation.current = true; const current = scope; setError('');setFailedCommand(null);
    try { await work(); if (alive.current && activeScope.current === current && success) toast(success); }
    catch (failure) { if (alive.current && activeScope.current === current) {
      const message=failure instanceof Error?failure.message:'操作未完成，请重试',pending=failure&&typeof failure==='object'?(failure as {mistPendingCommand?:Partial<MistCommandRecovery>}).mistPendingCommand:undefined;
      setFailedCommand(pending&&typeof pending.requestId==='string'&&pending.requestId&&typeof pending.workspaceId==='string'&&pending.workspaceId&&typeof pending.actorId==='string'&&pending.actorId?{requestId:pending.requestId,workspaceId:pending.workspaceId,actorId:pending.actorId}:null);
      setError(message);toast(message,'bad');
    } }
    finally { if (alive.current && activeScope.current === current) operation.current = false; }
  };
  const emailTasks = mistEmailFollowUpTaskIds(state);
  const handoverDetails=new Map<string,NonNullable<ReturnType<typeof accountHandoverPresentation>>>();
  for(const task of state?.tasks||[]){const details=accountHandoverPresentation(task);if(details)handoverDetails.set(task.id,details);}
  const queueRows: TaskItem[] = queue.map(item => ({ id: item.id, when: item.when, urgent: item.urgent, title: item.title, meta: item.meta, status: { tone: item.urgent ? 'warn' : 'accent', label: item.sourceLabel } }));
  const taskDeadlines=new Map<string,string>();
  queue.forEach(item=>taskDeadlines.set(item.id,item.due||''));
  tasks.forEach(item=>taskDeadlines.set(item.id,item.due||''));
  const taskRows: TaskItem[] = [...queueRows, ...tasks.map(task => ({ id: task.id, when: !task.due ? '未定期限' : task.due < today ? '已逾期' : task.due === today ? '今天' : task.due.slice(5), urgent: !!task.due && task.due <= today,
    title: task.title, meta: [handoverDetails.get(task.id)?.scope,emailTasks.has(task.id) ? uiText('邮件跟进') : task.kind === 'development' ? uiText('开发事项') : task.kind === 'supervision' ? `${uiText('主管督办')}${(task as { nudge?: { by: string } }).nudge?.by ? ' · ' + (task as { nudge?: { by: string } }).nudge!.by : ''}` : uiText('工作事项'), task.target.view === 'development/detail' ? state?.devs.find(dev=>dev.id===task.target.id)?.code : task.target.view === 'orders/detail' ? state?.orders.find(order=>order.id===task.target.id)?.code : undefined, task.target.versionId ? state?.versions.find(v => v.id === task.target.versionId)?.label : undefined].filter(Boolean).join(' · '),
    status: { tone: task.due && task.due < today ? 'warn' : 'accent', label: task.due && task.due < today ? '已逾期' : '待处理' } as TaskItem['status'] }))].sort((a,b)=>{
      const name=String(a.title).localeCompare(String(b.title),'zh-CN');if(sort==='title')return name;
      const first=taskDeadlines.get(a.id),second=taskDeadlines.get(b.id);
      return first&&second?first.localeCompare(second)||name:first?-1:second?1:name;
    });
  const recognizedOpenInvoices = state?.invoices.filter(invoice => isRecognizedMistInvoice(invoice) && typeof invoice.open === 'number' && Number.isFinite(invoice.open) && invoice.open > 0) ?? [];
  const outstandingMinor = new Map<string, number>();
  recognizedOpenInvoices.forEach(invoice => {
    const minor = safeInvoiceMinor(invoice.open);
    const current = mapNumber(outstandingMinor, invoice.currency);
    if (minor !== null && Number.isSafeInteger(current + minor)) addToMap(outstandingMinor, invoice.currency, minor);
  });
  const currencies: Array<[string, number]> = [...outstandingMinor.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, minor]) => [currency, minor / 100]);
  const preferredCurrency = state?.settings.companyProfile?.defaultCurrency?.trim().toUpperCase()
    || (state?.settings as { defaultCurrency?: string } | undefined)?.defaultCurrency?.trim().toUpperCase()
    || '';
  const fallbackCurrency = preferredCurrency || 'USD';
  const mainCurrency: [string, number] = currencies.find(([currency]) => currency === preferredCurrency)
    ?? currencies.find(([currency]) => currency === 'USD')
    ?? currencies[0]
    ?? [fallbackCurrency, 0];
  const activeDevs=state?.devs.filter(item=>item.stage<4)||[];
  const qcTasks=state?.fulfillment.qcTasks.filter(task=>task.state==='pending'||task.state==='working')||[];
  const qcVersions=state?.versions.filter(version=>version.returnedAt&&!version.qc&&!qcTasks.some(task=>task.source.kind==='version'&&task.source.versionId===version.id))||[];
  const weekShipments=state?.fulfillment.shipments.filter(shipment=>shipment.state!=='cancelled'&&[shipment.plannedDate,safeBusinessDate(shipment.departedAt)].some(date=>date&&date>=weekStart&&date<=weekEnd))||[];
  const cleanHomeFactory = (raw?: string) => (canReadSuppliers && raw && raw !== '已隐藏' ? raw : '');
  const cleanHomeCustomer = (raw?: string) => (canReadCustomers ? (raw || '') : (raw ? uiText('已隐藏') : ''));
  const statTitles={development:'在途开发案',qc:'待 QC 评审',shipping:'本周出运',invoices:'应收待核销'};
  const statRows:Array<{id:string;label:string;detail:string;target:MistTarget}>=statView==='development'?activeDevs.map(dev=>({id:dev.id,label:dev.code,detail:dev.name,target:{view:'development/detail',id:dev.id}})):statView==='qc'?[...qcTasks.map(task=>({id:task.id,label:task.code,detail:[cleanHomeFactory(task.factory),uiText(task.kind==='production'?'生产检验':'样品评审')].filter(Boolean).join(' · '),target:{view:'qc-workbench',id:task.id}})),...qcVersions.map(version=>({id:version.id,label:`${state?.devs.find(dev=>dev.id===version.devId)?.code||''} · ${version.label}`,detail:cleanHomeFactory(version.factory),target:{view:'development/detail',id:version.devId,versionId:version.id}}))]:statView==='shipping'?weekShipments.map(shipment=>({id:shipment.id,label:shipment.code,detail:`${cleanHomeCustomer(shipment.customer)} · ${shipment.plannedDate||safeBusinessDate(shipment.departedAt)||''}`,target:{view:'shipments',id:shipment.id}})):recognizedOpenInvoices.map(invoice=>{const voucherTarget:MistTarget={view:'payment-vouchers',id:invoice.id};const invoiceTarget:MistTarget={view:'invoices',id:invoice.id};return{id:invoice.id,label:invoice.code,detail:`${cleanHomeCustomer(invoice.customer)} · ${money(invoice.open)} ${invoice.currency}`,target:!canOpenTarget(voucherTarget)&&canOpenTarget(invoiceTarget)?invoiceTarget:voucherTarget};});
  const hour = (businessNow().getUTCHours() + 8) % 24, greeting = hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  const unread = visibleMistNotifications(state,view=>session.canAccessView(view as View),workspace.agentTaskNotices?.items).filter(notification=>!notification.readAt&&(!canAI||state?.settings.notifications.suggestions!==false||notification.id.startsWith('agent-task:')));
  const brief: Array<{ strong: React.ReactNode; text: React.ReactNode; onClick?: () => void }> = unread.slice(0, 3).map(notification => ({ strong: uiText(notification.title), text: notification.detail,
    onClick: () => {
      const bound=scope;
      const open=()=>openMistNotice(workspace,notification,target=>{
        if(!alive.current||activeScope.current!==bound||!target||!canOpenTarget(target))return;
        if(target.section==='agent-proposal'&&target.id){setProposalId(target.id);return;}
        go(target.view,target.id,target);
      });
      if(opensOriginalAgentTask(notification))void open().catch(failure=>{if(alive.current&&activeScope.current===bound)toast(uiText(failure instanceof Error ? failure.message : String(failure)),'bad');});
      else void run(open);
    } }));
  const canSeeGovernanceEvents = session.hasPermission('users:admin') || !!session.hasRole?.('owner', 'admin');
  const hiddenEventNames = React.useMemo(
    () => collectHiddenCounterpartyNames(state, { canReadCustomers, canReadSuppliers }),
    [state, canReadCustomers, canReadSuppliers],
  );
  const eventAccessMeta = (event: { entityType?: string; entityId?: string }): { target?: MistTarget; hiddenKey?: string; blocked?: boolean; governance?: boolean } => {
    switch (event.entityType) {
      case 'order':
        return { target: { view: 'orders/detail', id: event.entityId }, hiddenKey: 'orders' };
      case 'orderFunding':
        return { target: { view: 'payment-vouchers', id: event.entityId }, hiddenKey: 'funding', blocked: !session.hasPermission('finance:read') || !session.hasPermission('invoices:read') || !session.hasPermission('vouchers:read') };
      case 'production':
        return { target: { view: 'production-board', id: event.entityId }, hiddenKey: 'production' };
      case 'procurement':
      case 'purchase':
      case 'rfq':
        return { target: { view: 'procurement', id: event.entityId }, hiddenKey: 'procurement' };
      case 'qc':
        return { target: { view: 'qc-workbench', id: event.entityId }, hiddenKey: 'qc' };
      case 'development':
      case 'product':
      case 'fabric':
        return { target: { view: 'development/detail', id: event.entityId }, hiddenKey: 'products' };
      case 'sample':
      case 'sampleRequest':
        return { target: { view: 'samples', id: event.entityId }, hiddenKey: 'products' };
      case 'shipment':
      case 'packing':
      case 'shippingPlan':
        return { target: { view: 'shipments', id: event.entityId }, hiddenKey: 'shipments' };
      case 'customs':
      case 'letterOfCredit':
        return { target: { view: 'customs', id: event.entityId }, hiddenKey: 'customs' };
      case 'document':
        return { target: { view: 'document-center', id: event.entityId }, hiddenKey: 'customs' };
      case 'inventory':
      case 'stock':
        return { target: { view: 'inventory', id: event.entityId }, hiddenKey: 'inventory' };
      case 'invoice':
      case 'customerStatement':
        return { target: { view: 'invoices', id: event.entityId }, hiddenKey: 'receivables' };
      case 'finance':
      case 'receipt':
        return { target: { view: 'payment-vouchers', id: event.entityId }, hiddenKey: 'receipts', blocked: !session.hasPermission('invoices:read') || !session.hasPermission('vouchers:read') };
      case 'payment':
        return { target: { view: 'payment-vouchers', id: event.entityId }, hiddenKey: 'payments', blocked: !session.hasPermission('vouchers:read') };
      case 'bankAccount':
        return { target: { view: 'payment-vouchers', id: event.entityId }, hiddenKey: 'bankAccounts', blocked: !session.hasPermission('vouchers:write') };
      case 'fx':
        return { target: { view: 'payment-vouchers', id: event.entityId }, hiddenKey: 'treasury', blocked: !session.hasPermission('vouchers:read') };
      case 'payable':
        return { target: { view: 'payment-vouchers', id: event.entityId, section: 'payables' }, hiddenKey: 'payables', blocked: !session.hasPermission('vouchers:read') && !session.hasPermission('vouchers:write') };
      case 'rebate':
        return { target: { view: 'customs', id: event.entityId }, hiddenKey: 'exportRebate', blocked: !session.hasPermission('tax:read') };
      case 'cost':
        return { target: { view: 'orders', id: event.entityId }, hiddenKey: 'orderCosts', blocked: !session.hasPermission('invoices:read') || !session.hasPermission('vouchers:read') };
      case 'bom':
        return { target: { view: 'bom', id: event.entityId }, hiddenKey: 'bom' };
      case 'pricing':
        return { target: { view: 'pricing', id: event.entityId }, hiddenKey: 'pricing' };
      case 'claim':
      case 'credit':
        return { target: { view: 'claims', id: event.entityId }, hiddenKey: 'claims', blocked: claimsHidden };
      case 'risk': {
        const riskRow = event.entityId ? (state?.platform?.risks || []).find(r => r.id === event.entityId) : undefined;
        return {
          target: { view: 'risks', id: event.entityId },
          hiddenKey: 'risks',
          blocked: Boolean(riskRow && isRiskSourceHidden(state, riskRow.source, { canReadCustomers, canReadSuppliers }, riskRow.signalKey)),
        };
      }
      case 'customer':
        return { target: { view: 'relations', id: event.entityId }, hiddenKey: 'relations', blocked: !canReadCustomers };
      case 'crm':
        return { target: { view: 'crm', id: event.entityId }, hiddenKey: 'crm', blocked: !canReadCustomers };
      case 'supplier':
        return { target: { view: 'suppliers', id: event.entityId }, hiddenKey: 'suppliers', blocked: !canReadSuppliers };
      case 'relation':
      case 'market.relation': {
        const rel = event.entityId ? (state?.market?.relations || []).find(r => r.id === event.entityId) : undefined;
        const isSup = Boolean(rel && (rel.supplierId || rel.category === 'Supplier'));
        const isCust = Boolean(rel && (rel.customerId || rel.category === 'Customer'));
        const isSupOnly = isSup && !isCust;
        const blocked = !rel ? (!canReadCustomers || !canReadSuppliers) : isSupOnly ? !canReadSuppliers : isCust && !isSup ? !canReadCustomers : (!canReadCustomers && !canReadSuppliers);
        return {
          target: { view: isSupOnly ? 'suppliers' : 'relations', id: event.entityId },
          hiddenKey: isSupOnly ? 'suppliers' : 'relations',
          blocked,
        };
      }
      case 'quotation':
        return { target: { view: 'quotations', id: event.entityId }, hiddenKey: 'quotations' };
      case 'campaign':
      case 'lead':
      case 'lookbook':
        return { target: { view: 'marketing', id: event.entityId }, hiddenKey: 'marketing' };
      case 'season':
      case 'trend':
      case 'show':
        return { target: { view: 'seasons', id: event.entityId }, hiddenKey: 'seasons' };
      case 'email':
        return { target: { view: 'emails', id: event.entityId }, hiddenKey: 'email' };
      case 'employee':
        return { target: { view: 'hr', id: event.entityId }, hiddenKey: 'employees' };
      case 'assistant':
        return { target: { view: 'assistant', id: event.entityId }, hiddenKey: 'assistant', blocked: !canAI };
      case 'approval':
        return { target: { view: 'approvals', id: event.entityId } };
      case 'reportSchedule':
        return { target: { view: 'reports', id: event.entityId }, hiddenKey: 'reportSchedules' };
      case 'task':
        return { blocked: !manageable.some(t => t.id === event.entityId) };
      case 'workspace':
      case 'teamScope':
      case 'settings':
      case 'company':
      case 'seal':
      case 'hr':
      case 'department':
      case 'role':
      case 'user':
      case 'admin':
        return { governance: true };
      default:
        return { blocked: true };
    }
  };
  if (!brief.length) {
    const visibleFallbackEvents = (state?.events ?? []).filter(event => {
      if (!canSeeGovernanceEvents && isAdminGovernanceEvent(event)) return false;
      const meta = eventAccessMeta(event);
      if (meta.governance) return canSeeGovernanceEvents;
      if (meta.blocked) return false;
      if (meta.hiddenKey && hidden.has(meta.hiddenKey)) return false;
      return !meta.target || canOpenTarget(meta.target);
    });
    visibleFallbackEvents.slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 3).forEach(event => {
      const targetView = ({ order: 'orders/detail', production: 'production-board', procurement: 'procurement', qc: 'qc-workbench' } as Record<string, string>)[event.entityType] || 'cockpit';
      const titleText = replaceHiddenCounterpartyNames(
        mistActivityTitle(state, event.text, { view: targetView, id: event.entityId }),
        hiddenEventNames,
      );
      const safePromptText = replaceHiddenCounterpartyNames(event.text, hiddenEventNames);
      brief.push({
        strong: event.actor,
        text: titleText,
        onClick: canAI ? () => openAI(ui`说明这条工作记录：${safePromptText}`) : undefined,
      });
    });
  }
  if (!brief.length) {
    brief.push({ strong: uiText('使用手册与岗位上手'), text: '', onClick: () => openManualWindow(manualRole ?? undefined) });
    if (canAI) brief.push({ strong: uiText('问小竹寻路'), text: '', onClick: () => openAI(uiText('我是新入职员工，请按我当前的岗位权限，说明日常操作入口和第一步。')) });
  }
  const serverBrief = workspace.dailyBrief?.brief;
  const serverBriefGenerating = Boolean(workspace.dailyBrief?.generating || workspace.dailyBrief?.refreshing);
  const briefTimeText = React.useMemo(() => {
    if (!serverBrief?.generatedAt) return '';
    const d = new Date(serverBrief.generatedAt);
    if (!Number.isFinite(d.getTime())) return '';
    return d.toLocaleTimeString(interfaceLocale(), { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false });
  }, [serverBrief?.generatedAt, locale]);
  const briefCooldownText = React.useMemo(() => {
    if (!serverBrief?.cooldownUntil) return '';
    const d = new Date(serverBrief.cooldownUntil);
    if (!Number.isFinite(d.getTime())) return '';
    return d.toLocaleTimeString(interfaceLocale(), { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false });
  }, [serverBrief?.cooldownUntil, locale]);
  const briefRefreshVisible = Boolean(
    canAI
    && state?.settings.notifications.suggestions !== false
    && workspace.dailyBrief
    && (workspace.dailyBrief.canRefresh || Boolean(serverBrief?.cooldownUntil) || serverBriefGenerating),
  );
  const briefRefreshDisabled = !workspace.dailyBrief?.canRefresh || serverBriefGenerating;
  const briefRefreshTitle = briefCooldownText && !workspace.dailyBrief?.canRefresh && !serverBriefGenerating
    ? (interfaceLocale() === 'en-US' ? `Cooldown until ${briefCooldownText}` : `${briefCooldownText} 后可再次刷新`)
    : undefined;
  const briefSub = serverBriefGenerating
    ? uiText('正在整理…')
    : briefTimeText
      ? ui`${briefTimeText} 更新`
      : undefined;
  const briefItemsFromServer: Array<{ strong: React.ReactNode; text: React.ReactNode; onClick?: () => void }> =
    serverBrief && state?.settings.notifications.suggestions !== false
      ? serverBrief.items.map(item => {
          const itemTarget: MistTarget | undefined = item.target
            ? { view: item.target.view as View, id: item.target.id, section: item.target.section }
            : undefined;
          return {
            strong: item.strong,
            text: item.text,
            onClick: itemTarget && canOpenTarget(itemTarget)
              ? () => openTarget(itemTarget)
              : canAI
                ? () => openAI(`${item.strong}${item.text ? `：${item.text}` : ''}`)
                : undefined,
          };
        })
      : [];
  const effectiveBrief = briefItemsFromServer.length > 0 ? briefItemsFromServer : brief;
  const briefAskPrompt = serverBrief?.followUp || uiText('请根据当前可见业务记录，整理下一步行动建议。');
  const openTodo = (task?: MistTask) => {
    setTaskDialog(false);
    const original=task?liveWorkspace.current.state?.tasks.find(item=>item.id===task.id):undefined;
    const source=original?stableJson(original):'',bound=scope;
    // Keep the same form while the workspace publishes its saving state and acknowledgement.
    setTodoSpec({title:task?'调整待办':'新建待办',submitLabel:'保存',fields:[
      {key:'title',label:'事项',required:true,readonly:!!task && task.kind!=='personal'},
      {key:'due',label:'期限',type:'date',required:true},
      {key:'assigneeId',label:'负责人',type:'select',required:true,options:memberSelectOptions(members)},
      {key:'note',label:'备注',type:'textarea'},
    ],initialValues:{title:task?.title||'',due:task?.due||today,assigneeId:task?.assigneeIds?.[0]||me,note:task?.note||''},
    submit:async v=>{
      if(!alive.current||activeScope.current!==bound)throw new Error(uiText('当前公司已变化，请重新打开待办'));
      const checked=liveWorkspace.current,current=task?checked.state?.tasks.find(item=>item.id===task.id):undefined;
      const liveRev=checked.getLiveRevision?.();
      const revision=(typeof liveRev==='number'&&Number.isSafeInteger(liveRev)&&liveRev>=0?liveRev:undefined)??checked.workspace?.revision;
      // A newer workspace must not lend its revision to an older task draft.
      if(task&&(!current||source!==stableJson(current)))throw new Error(uiText('待办资料已更新，请重新打开后核对'));
      if(typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<0)throw new Error(uiText('待办资料不可用，请重新读取后核对'));
      await checked.run({type:'task.save',payload:{...(task?{id:task.id}:{}),title:String(v.title||''),due:String(v.due||''),assigneeId:String(v.assigneeId||''),note:String(v.note||'')}},{expectedRevision:revision});
    }});
  };
  const beginTask = () => { const task = tasks[0] ?? manageable[0]; setSelectedTask(task?.id ?? ''); setTaskDone(task?.done ?? false); setTaskDialog(true); };
  const chosenTask = manageable.find(task => task.id === selectedTask);
  const chosenHandover=chosenTask?handoverDetails.get(chosenTask.id):undefined;
  const chosenNudge=chosenTask?.kind==='supervision'?(chosenTask as {nudge?:{by?:string;note?:string}}).nudge:undefined;
  const chosenNudgeBy=typeof chosenNudge?.by==='string'?chosenNudge.by.trim():'';
  const chosenNudgeNote=typeof chosenNudge?.note==='string'?chosenNudge.note.trim():'';
  const chosenTaskNote=typeof chosenTask?.note==='string'?chosenTask.note.trim():'';
  const taskControlled=isInternalDeliveryTask(chosenTask)||chosenTask?.kind==='email-extraction-review';
  const taskDialogDirty = Boolean(taskDialog && !taskControlled && chosenTask && chosenTask.done !== taskDone);
  const taskUnsaved = useUnsavedGuard({ dirty: taskDialogDirty });
  const closeTaskDialog = () => {
    if (busy || operation.current) return;
    taskUnsaved.guard(() => setTaskDialog(false));
  };
  const visibleCalendar = React.useMemo(
    () => calendarWithDerived(state, { rangeEnd: weekEnd }).filter(event => calendarVisibleTo(event, me)),
    [state, me, weekEnd, locale, englishReady],
  );
  const dayCalendar = React.useMemo(
    () => visibleCalendar.filter(event => event.date === day).slice().sort((a, b) => a.time.localeCompare(b.time)),
    [visibleCalendar, day],
  );
  const aiModelUnavailable = Boolean(
    workspace.dailyBrief?.brief?.source === 'rule'
    && !workspace.dailyBrief.canRefresh
    && !workspace.dailyBrief.brief.cooldownUntil
    && !serverBriefGenerating,
  );
  const useAiQuickstart = canAI && !aiModelUnavailable;
  const visibleDirectShortcuts = (roleQuickstart?.shortcuts ?? []).filter(item =>
    canOpenMistView(
      item.requiredView,
      { canAccessView: session.canAccessView, platformOperator: session.user?.platformRole === 'platform_admin', hasPermission: session.hasPermission },
      false,
    ) && (!item.permission || session.hasPermission(item.permission)),
  );
  const primaryHeaderAction: { label: string; icon: typeof Plus; guideKey: string; onClick: () => void } | null = (() => {
    if (manualRole === 'admin' || manualRole === 'sales_manager') {
      if (canOpenMistView('approvals', { canAccessView: session.canAccessView, platformOperator: session.user?.platformRole === 'platform_admin', hasPermission: session.hasPermission }, false)) {
        return { label: '审批与放行', icon: BadgeCheck, guideKey: 'home.primary-approvals', onClick: () => go('approvals') };
      }
    } else if (manualRole === 'finance') {
      if (session.canAccessView('payment-vouchers' as View)) {
        return { label: '财务管理', icon: Wallet, guideKey: 'home.finance', onClick: () => go('payment-vouchers') };
      }
    } else if (manualRole === 'logistics') {
      if (session.canAccessView('shipments' as View)) {
        return { label: '货运与出运', icon: Ship, guideKey: 'home.shipments', onClick: () => go('shipments') };
      }
    } else if (manualRole === 'qc') {
      if (session.canAccessView('qc-workbench' as View)) {
        return { label: 'QC 工作台', icon: BadgeCheck, guideKey: 'home.qc', onClick: () => go('qc-workbench') };
      }
    } else if (manualRole === 'sales') {
      if (session.hasPermission('orders:write') && session.canAccessView('orders' as View)) {
        return { label: '新建订单', icon: Plus, guideKey: 'home.new-order', onClick: () => go('orders/new') };
      }
      if (session.hasPermission('products:write') && session.canAccessView('development' as View)) {
        return { label: '新建开发案', icon: Plus, guideKey: 'home.new-dev', onClick: () => go('development/new') };
      }
    }
    if (manualRole === null) {
      if (session.hasPermission('orders:write') && session.canAccessView('orders' as View)) {
        return { label: '新建订单', icon: Plus, guideKey: 'home.new-order', onClick: () => go('orders/new') };
      }
      if (session.hasPermission('products:write') && session.canAccessView('development' as View)) {
        return { label: '新建开发案', icon: Plus, guideKey: 'home.new-dev', onClick: () => go('development/new') };
      }
    }
    return null;
  })();
  const dateLabel = parseDay(today).toLocaleDateString(interfaceLocale(), { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
  return (
    <MistPage>
      <style>{`[data-home-range] .mist-seg { padding-right: 3px; -webkit-mask-image: none; mask-image: none; } [data-home-empty-hero] h2 { max-width: 100%; text-wrap: balance; } [data-home-brief] { display: flex; flex-direction: column; } [data-home-brief] > .mist-brief { flex: 1; } [data-home-role-quickstart] .home-role-quickstart-row { display: grid; grid-template-columns: minmax(0, auto) minmax(0, 1fr) auto; align-items: center; gap: var(--mist-space-2) var(--mist-space-3); padding: var(--mist-space-3) var(--mist-card-pad-x); } [data-home-role-quickstart] .home-role-quickstart-label { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 500; color: var(--mist-ink); } [data-home-role-quickstart] .home-role-quickstart-actions { display: flex; align-items: center; justify-content: flex-end; gap: var(--mist-space-2); flex-wrap: wrap; min-width: 0; } [data-home-role-quickstart] .home-role-quickstart-actions > * { max-width: 100%; } [data-home-role-quickstart] .home-role-quickstart-close { align-self: start; justify-self: end; flex-shrink: 0; } @media (max-width: 760px) { [data-home-role-quickstart] .home-role-quickstart-row { grid-template-columns: minmax(0, 1fr) auto; } [data-home-role-quickstart] .home-role-quickstart-label { grid-column: 1; grid-row: 1; } [data-home-role-quickstart] .home-role-quickstart-close { grid-column: 2; grid-row: 1; } [data-home-role-quickstart] .home-role-quickstart-actions { grid-column: 1 / -1; grid-row: 2; justify-content: flex-start; } }`}</style>
      <PageHeader description={!state ? uiText(loading ? '正在读取公司业务…' : '公司业务尚未读取成功，请重试。') : undefined} variant="greeting" eyebrow={dateLabel} preserveEyebrow title={<>{uiText(greeting)}{interfaceLocale() === 'en-US' ? ', ' : '，'}<em>{myName || uiText('同事')}</em></>} preserveTitle
        actions={<><span data-home-range data-ai-guide="home.range" data-ai-guide-label={uiText("时间范围")} style={{ display: 'inline-flex' }}><Segmented<'today' | 'week'> ariaLabel={uiText("时间范围")} value={range} onChange={setRange} options={[{ value: 'today', label: '今天' }, { value: 'week', label: '本周' }]} /></span>
          <Button icon={Plus} disabled={busy || !state} onClick={() => openTodo()} data-ai-guide="home.new-todo" data-ai-guide-label={uiText("新建待办")}>{uiText("新建待办")}</Button>{primaryHeaderAction && <Button variant="primary" icon={primaryHeaderAction.icon} disabled={busy || !state} onClick={primaryHeaderAction.onClick} data-ai-guide={primaryHeaderAction.guideKey} data-ai-guide-label={uiText(primaryHeaderAction.label)}>{uiText(primaryHeaderAction.label)}</Button>}</>} />
      {roleQuickstart && !quickstartDismissed && (
        <Card className="mist-section" data-home-role-quickstart={manualRole}>
          <div className="home-role-quickstart-row">
            <span className="home-role-quickstart-label" title={uiText(roleQuickstart.label)}>{uiText(roleQuickstart.label)}</span>
            <div className="home-role-quickstart-actions">
              {useAiQuickstart
                ? roleQuickstart.actions.map(action => (
                    <Button key={action.label} variant="quiet" size="sm" icon={Sparkles} onClick={() => launchXiaozhuPrompt(uiText(action.prompt), action.mode)}>
                      {uiText(action.label)}
                    </Button>
                  ))
                : visibleDirectShortcuts.map(shortcut => (
                    <Button
                      key={shortcut.label}
                      variant="quiet"
                      size="sm"
                      iconRight={ArrowUpRight}
                      disabled={busy || !state}
                      onClick={() => go(shortcut.view, undefined, shortcut.section ? { section: shortcut.section } : undefined)}
                    >
                      {uiText(shortcut.label)}
                    </Button>
                  ))}
              <ManualLink variant="button" buttonVariant="quiet" size="sm" label="岗位手册" role={manualRole} />
            </div>
            <Button className="home-role-quickstart-close" variant="quiet" size="sm" icon={X} aria-label={uiText('关闭岗位快捷上手')} onClick={dismissQuickstart} />
          </div>
        </Card>
      )}
      {state && <SetupChecklist state={state} workspace={workspace.workspace} canAdmin={session.hasPermission('users:admin')} canAccessView={view => session.canAccessView(view as View)} go={go} run={(command, options) => workspace.run(command, options)} disabled={busy} />}
      {(error || workspace.error) && <FailureNotice title="操作未完成" detail={error || workspace.error} retry={() => { setError('');setFailedCommand(null); void workspace.refresh(); }} retryLabel="重新读取" />}
      {Object.values(hiddenStats).some(value=>!value)&&<StatGrid cols={Object.values(hiddenStats).filter(value=>!value).length}>
        {!hiddenStats.development&&<StatCard icon={Layers} label={uiText("在途开发案")} value={state ? activeDevs.length : '—'} unit={uiText('个')} onClick={() => setStatView('development')} />}
        {!hiddenStats.qc&&<StatCard icon={BadgeCheck} label={uiText("待 QC 评审")} value={state ? qcTasks.length+qcVersions.length : '—'} unit={uiText('项')} onClick={() => setStatView('qc')} />}
        {!hiddenStats.shipping&&<StatCard icon={Ship} label={uiText("本周出运")} value={state ? weekShipments.length : '—'} unit={uiText('票')} onClick={() => setStatView('shipping')} />}
        {!hiddenStats.invoices&&<StatCard icon={Wallet} label={uiText("应收待核销")} value={state ? money(mainCurrency[1]) : '—'} unit={state ? uiText(mainCurrency[0]) : ''} foot={currencies.length > 1 ? currencies.filter(([currency]) => currency !== mainCurrency[0]).map(([currency, value]) => `${currency} ${money(value)}`).join(' · ') : (state ? ui`${recognizedOpenInvoices.length} 张未结发票` : uiText('等待公司业务数据'))} onClick={() => setStatView('invoices')} />}
      </StatGrid>}

      <section className="mist-grid" data-home-empty-hero={!dev ? '' : undefined}>
        <HeroFocus className="mist-col-8" meta={focus ? dev ? [<span className="mist-mono">{dev.code}</span>,cleanHomeCustomer(dev.customer)] : [uiText('sourceLabel' in focus ? focus.sourceLabel : '工作事项')] : []} media={dev ? { src: focusImage.src||IMG[dev.img]||IMG.coat!, alt: dev.name } : undefined} preserveMediaAlt
          title={loading ? uiText('正在读取当前焦点') : focus ? dev ? <>{dev.name}<br />{uiText(version ? `${version.label} · ${dev.state}` : dev.state)}</> : focus.title : <span style={{ textWrap: 'balance', display: 'inline-block' }}>{uiText('当前没有待处理事项')}</span>} preserveTitle description={dev?.goal} preserveDescription
          steps={dev ? STAGES.map((label, index) => ({ label, state: index < dev.stage ? 'done' : index === dev.stage ? 'now' : 'todo' })) : undefined}
          actions={focus ? <><Button variant="white" disabled={busy} iconRight={ArrowRight} onClick={() => openTarget(focus.target)} data-ai-guide="home.focus" data-ai-guide-label={uiText("打开事项")}>{uiText("打开事项")}</Button>{version?.qc&&<Button variant="glass" disabled={busy} icon={FileText} onClick={() => setReportVersion(version.id)}>{uiText("QC 报告")}</Button>}</> : !loading ? <><ManualLink variant="button" buttonVariant="white" label="按岗位上手" />{canAI && <Button variant="glass" icon={Sparkles} onClick={() => openAI(uiText('我是新入职员工，请按我当前的岗位权限，告诉我第一步应该做什么。'))}>{uiText("问小竹")}</Button>}</> : <Button variant="white" disabled iconRight={ArrowRight}>{uiText("打开事项")}</Button>} />
        <div className="mist-col-4" data-home-brief><AIBrief icon={Sparkles} sub={canAI&&state?.settings.notifications.suggestions===false?undefined:briefSub} onRefresh={briefRefreshVisible?()=>{if(workspace.dailyBrief?.canRefresh)void workspace.dailyBrief.refresh();}:undefined} refreshing={serverBriefGenerating} refreshDisabled={briefRefreshDisabled} refreshTitle={briefRefreshTitle} onAsk={canAI?() => openAI(briefAskPrompt):undefined} askPlaceholder={serverBrief?.followUp || undefined} items={canAI&&state?.settings.notifications.suggestions===false&&!unread.length?[{strong:uiText('主动建议已关闭'),text:uiText('仍可手动打开小竹。'),onClick:()=>openAI(uiText('请根据当前可见业务记录，整理下一步行动建议。'))}]:effectiveBrief} /></div>
        <Card className="mist-col-8">
          <CardHeader title={uiText("接着完成")} tools={<><Dropdown<'due' | 'title'> label={uiText("排序")} value={sort} onChange={setSort} options={[{ value: 'due', label: '按期限' }, { value: 'title', label: '按名称' }]} />{reviews && canOpenMistView('approvals', { canAccessView: session.canAccessView, platformOperator: session.user?.platformRole === 'platform_admin', platformCompany: Boolean(session.user?.platformCompany), hasPermission: session.hasPermission }, false) && <Button variant="quiet" size="sm" icon={BadgeCheck} onClick={() => go('approvals')} data-ai-guide="home.approvals" data-ai-guide-label={uiText("审批与放行")} data-ai-sensitive="false">{uiText(waitingReviews ? `待我审批 ${waitingReviews}` : '审批与放行')}</Button>}<Button variant="quiet" size="sm" icon={SlidersHorizontal} disabled={busy || !manageable.length} onClick={beginTask}>{uiText("管理任务")}</Button></>}><span className="mist-muted" style={{ fontSize: 13 }}>{taskRows.length}{uiText(" 项")}</span></CardHeader>
          {loading ? <CardBody><Skeleton height={72} /><Skeleton height={72} /></CardBody> : taskRows.length ? <TaskList items={taskRows} onOpen={item => { const target = queue.find(entry => entry.id === item.id)?.target ?? tasks.find(task => task.id === item.id)?.target; if (target) openTarget(target); }} /> : <EmptyState compact title={uiText("这个时间范围没有待办")} action={<ManualLink variant="button" buttonVariant="quiet" label="按岗位上手" />} />}
        </Card>
        <Card className="mist-col-4">
          <CardHeader title={uiText(day===today?'今日安排':`${day.slice(5)} 安排`)} tools={canOpenCalendar ? <TextLink iconRight={ArrowUpRight} onClick={() => go('calendar',undefined,{section:day})}>{uiText("日历")}</TextLink> : undefined} />
          <WeekStrip days={days.map(value => ({ ...value, dots: visibleCalendar.filter(event => event.date === value.key).length }))} value={day} onChange={setDay} />
          <Agenda events={dayCalendar.map(event => ({ time: event.time, title: event.target && canOpenTarget(event.target) ? <TextLink preserveLabel onClick={() => openTarget(event.target!)}>{event.title}</TextLink> : event.title, meta: event.note }))} />
          {!loading && !dayCalendar.length && <EmptyState compact title={uiText("这一天没有安排")} action={canOpenCalendar ? <TextLink onClick={() => go('calendar',undefined,{section:day})}>{uiText("添加日程")}</TextLink> : undefined} />}
        </Card>
      </section>
      <React.Suspense fallback={null}>
        {todoSpec ? <LazyModuleEditorDialog spec={todoSpec} onClose={()=>setTodoSpec(null)} /> : null}
        {(() => {
          const activeProposal = proposalId ? workspace.state?.agentProposals?.find(p => p.id === proposalId && p.state === 'pending') : undefined;
          const pendingCmd = workspace.pending?.command;
          const pendingPid = pendingCmd && (pendingCmd.type === 'agent.proposal.confirm' || pendingCmd.type === 'agent.proposal.reject')
            ? (pendingCmd.payload as { id?: string } | undefined)?.id
            : undefined;
          const matchedPending = Boolean(pendingPid && activeProposal && pendingPid === activeProposal.id);
          return activeProposal ? <LazyAgentProposalDialog incomingAccess={workspace.workspace?.developmentIncomingAccess} referenceAccess={workspace.workspace?.developmentReferenceAccess} taskClosePlans={workspace.workspace?.developmentTaskClosePlans} commercialSampleLoanSources={workspace.workspace?.commercialSampleLoanSources} canConfirmShippingBasis={session.hasPermission('products:write')} state={workspace.state} scopeKey={`${session.sessionKey ?? ''}:${workspace.workspace?.id ?? ''}:${session.user?.id ?? ''}`} onRejection={workspace.dismissError} proposal={activeProposal} onClose={() => setProposalId('')} run={(command, options) => workspace.run(command, options)} pendingRequestId={matchedPending ? workspace.pending?.requestId : undefined} pendingDecision={matchedPending ? (pendingCmd?.type === 'agent.proposal.reject' ? 'reject' : 'confirm') : undefined} onReplayOriginal={typeof workspace.recover === 'function' ? async requestId => !!(await workspace.recover({ requestId })) : undefined} onRecoverOriginal={typeof workspace.recover === 'function' ? async requestId => !!(await workspace.recover({ requestId, receiptOnly: true })) : undefined} onDone={message => toast(uiText(message))} /> : null;
        })()}
      </React.Suspense>
      <Dialog open={taskDialog} onClose={closeTaskDialog} title={uiText("任务状态")} footer={<><Button variant="quiet" disabled={busy} onClick={closeTaskDialog}>{uiText("关闭")}</Button>{chosenTask&&!chosenTask.done&&(chosenTask.kind==='crm-follow-up'||chosenTask.kind==='personal')&&<Button disabled={busy} onClick={()=>{ if (busy || operation.current) return; taskUnsaved.guard(() => openTodo(chosenTask)); }}>{uiText("调整待办")}</Button>}{taskControlled?<Button variant="primary" disabled={busy||!chosenTask?.target} onClick={()=>{setTaskDialog(false);if(chosenTask?.target)openTarget(chosenTask.target);}}>{uiText("打开事项")}</Button>:<Button variant="primary" loading={busy} disabled={busy || !chosenTask || chosenTask.done === taskDone} onClick={() => void run(async () => { const checked = liveWorkspace.current; const liveRev = checked.getLiveRevision?.(); const revision = (typeof liveRev === 'number' && Number.isSafeInteger(liveRev) && liveRev >= 0 ? liveRev : undefined) ?? checked.workspace?.revision; if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new Error(uiText('待办资料不可用，请重新读取后核对')); const bound = scope; taskUnsaved.release(); try { await checked.run({ type: 'task.complete', payload: { id: selectedTask, done: taskDone } }, { expectedRevision: revision }); if (alive.current && activeScope.current === bound) setTaskDialog(false); } catch (err) { if (alive.current && activeScope.current === bound) taskUnsaved.restore(); throw err; } }, taskDone ? uiText('已完成事项') : uiText('已重新打开事项'))}>{uiText("保存状态")}</Button>}</>}>
        <fieldset className="mist-form-lock" disabled={busy}>
          <FormGrid cols={1}><Field label={uiText("事项")}><Select aria-label={uiText("选择事项")} disabled={busy} value={selectedTask} onChange={event => { const task = manageable.find(item => item.id === event.target.value); setSelectedTask(event.target.value); setTaskDone(task?.done ?? false); }} options={manageable.map(task => ({ value: task.id, label: task.done ? `${uiText('已完成')} · ${task.title}` : task.title, preserveLabel: true }))} /></Field>{chosenTask&&<KeyValue items={[{label:uiText('期限'),value:chosenTask.due||uiText('未定期限')},...(chosenNudgeBy?[{label:uiText('发起人'),value:chosenNudgeBy}]:[]),...(chosenNudgeNote&&chosenNudgeNote!==chosenTaskNote?[{label:uiText('说明'),value:chosenNudgeNote}]:[]),...(chosenTaskNote?[{label:uiText('备注'),value:chosenTaskNote}]:[]),...(chosenTask.done&&chosenTask.doneBy?[{label:uiText('完成人'),value:chosenTask.doneBy}]:[]),...(chosenTask.done&&chosenTask.doneAt?[{label:uiText('完成时间'),value:businessWhen(chosenTask.doneAt)}]:[]),...(chosenHandover?[{label:uiText('交接范围'),value:chosenHandover.scope},{label:uiText('核对内容'),value:chosenHandover.checks}]:[])]}/>}{chosenTask?.kind==='email-extraction-review'&&<span className="mist-note">{uiText('请在原邮件中记录处理结果')}</span>}<Switch label={uiText("已完成")} checked={taskDone} disabled={busy||taskControlled} onChange={setTaskDone} /></FormGrid>
        </fieldset>
      </Dialog>
      {taskUnsaved.dialog}
      <Dialog open={!!reportVersion} onClose={() => setReportVersion(null)} title={report?.qc?.report || uiText('QC 评审')} preserveTitle>
        {report?.qc ? <KeyValue items={[{ label: '版本', value: report.label }, { label: '评审人', value: report.qc.reviewer }, { label: '结论', value: uiText(({ pass: '通过', conditional: '有保留通过', reject: '不通过' })[report.qc.result]) }, { label: '评审时间', value: businessWhen(report.qc.reviewedAt) }, { label: '意见', value: report.qc.opinion }]} /> : <EmptyState compact title={uiText("此版本没有可读取的评审记录")} />}
      </Dialog>
      <Dialog open={!!statView && !hiddenStats[statView]} onClose={()=>setStatView(null)} title={uiText(statView?statTitles[statView]:'统计明细')}>
        {statRows.length?statRows.map(row=>{const allowed=canOpenTarget(row.target);return <Button key={row.id} block disabled={!allowed} onClick={()=>{if(!allowed)return;setStatView(null);openTarget(row.target);}}><span>{row.label}</span> · <span>{row.detail}</span></Button>;}):<EmptyState compact title={uiText("当前范围没有记录")}/>}
      </Dialog>
    </MistPage>
  );
}
