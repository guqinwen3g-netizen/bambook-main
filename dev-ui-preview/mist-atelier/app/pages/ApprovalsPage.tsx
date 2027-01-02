import { interfaceLocale, isEnglishCatalogueLoaded, localizedPageTitle, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { uiText, ui } from '../../../../services/interfaceLanguage';
/** 审批与放行（菜单外，从我的工作和顶栏进入）：待我审批 / 我发起的 / 已处理。
 *  只展示服务端派生的提交快照；批准、退回都写回原业务命令（采购、报价偏差、订单、付款申请、索赔方案、风险处置），不另设审批引擎。 */
import React from 'react';
import { ArrowUpRight, ArrowUpCircle, Check, CornerUpLeft, Paperclip, RefreshCw } from 'lucide-react';
import { Banner, Button, Card, CardHeader, Checkbox, DataTable, EmptyState, Facts, Field, KeyValue, MistPage, ObjectCell, PageHeader, Pagination, Pill, SearchField, Segmented, SignaturePad, Tabs, TextArea, Toolbar, useToast, type Column, type SignatureValue, type Tone } from '../../../../components/mist';
import { getMistReviewTasks } from '../../../../server/src/shared/mistReviewTasks';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { agentProposalRisk, AGENT_RISK_LABEL } from '../../../../server/src/shared/mistAgentProposals';
import type { MistReviewTask } from '../../../../server/src/shared/mistReview';
import { resolveReviewDecisionSignatures, type MistSignatureReviewBinding } from '../../../../server/src/shared/mistSignatures';
import { platformBusinessDate } from '../../../../server/src/shared/mistPlatform';
import type { View } from '../../../../types';
import { useNav } from '../nav';
import { useMistSession } from '../runtime/auth';
import { useMistWorkspace } from '../runtime/workspace';
import { reviewSignatureImage, useMistReviews, type MistReview } from '../runtime/reviews';
import { AgentProposalDialog, BatchProposalConfirmDialog, isBatchConfirmableDraftProposal, pendingProposalConfirmMatches } from './AgentProposalDialog';
import { formatProposalDisplay } from '../runtime/agentProposalDisplay';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData, messageTouchesHiddenSide } from './ConfirmationEmailPicker';
import { ActionBar, DetailBlock, DetailBody, ListDetail, formatDisplayAmount, useCompactLayout } from './modules/pageKit';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { FailureNotice } from '../runtime/FailureNotice';

export type ApprovalTab = 'mine' | 'standby' | 'sent' | 'done' | 'others';
type Kind = MistReviewTask['kind'];
type Row = MistReview;
export const APPROVAL_KIND_LABEL: Record<Kind, string> = { order: '订单审批', quotation: '报价偏差', procurement: '采购审批', procurementAmendment: '合同变更', payment: '付款申请', claim: '索赔方案', risk: '风险处置', productionIntake: '在制承接', qcConcession: '让步接收', stockCount: '盘点调整' };
const STATUS: Record<MistReviewTask['status'], { tone: Tone; label: string }> = { pending: { tone: 'warn', label: '待审批' }, approved: { tone: 'ok', label: '已批准' }, rejected: { tone: 'bad', label: '已退回' } };
/** 统一审批尚未覆盖、仍在原业务页按原流程办理的类型（没有服务端放行规则时不在这里假装可审批）。 */
/** 尚未接入统一审批的事项（说明见页面横幅）。 */
export const APPROVAL_NOT_CONNECTED = ['受控例外'];
const COMMERCIAL_QUICK_NOTES = ['同意', '核对无误，批准', '按条款放行', '请补充依据附件', '单价/数量需复核'] as const;
const RELEASE_QUICK_NOTES = ['同意', '核对无误，批准', '按条款放行', '请补充依据附件', '需人工复核'] as const;
const GENERAL_QUICK_NOTES = ['同意', '核对无误，批准', '请补充依据附件', '需人工复核'] as const;
export function approvalQuickNotes(task: Pick<Row, 'kind' | 'details'>): readonly string[] {
  if (task.kind === 'order' || task.kind === 'quotation' || task.kind === 'procurement' || task.kind === 'procurementAmendment' || task.kind === 'payment') {
    return COMMERCIAL_QUICK_NOTES;
  }
  if (task.kind === 'qcConcession') return RELEASE_QUICK_NOTES;
  if (task.kind === 'risk') {
    const action = task.details.find(d => d.label === '申请事项')?.value;
    return action === '关闭' || action === '豁免' ? GENERAL_QUICK_NOTES : RELEASE_QUICK_NOTES;
  }
  return GENERAL_QUICK_NOTES;
}
const PAGE_SIZE = 20;
const reviewRoundLabel = (round: number) => ui`第 ${round} 轮`;
const rowKey = (r: Pick<Row, 'workspaceId' | 'id'>) => r.workspaceId + '|' + r.id;
const day = (at: string) => { try { return platformBusinessDate(at); } catch { return at.slice(0, 10); } };
const when = (at: string) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? at : d.toLocaleString(interfaceLocale(), {timeZone:'Asia/Shanghai',  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }); };

export type LocalReviewVisibility = {
  canReadCustomers: boolean;
  canReadSuppliers: boolean;
  canReadSupplierBank?: boolean;
  canReadProcurementPrice: boolean;
  canReadProfit: boolean;
  canReadCost: boolean;
  canReadEmails: boolean;
};

export function sanitizeLocalReviewTask(
  task: MistReviewTask,
  vis: LocalReviewVisibility,
  state?: MistState | null,
): MistReviewTask {
  const canReadSupplierBank = vis.canReadSupplierBank !== false;
  if (
    vis.canReadCustomers && vis.canReadSuppliers && canReadSupplierBank && vis.canReadProcurementPrice
    && vis.canReadProfit && vis.canReadCost && vis.canReadEmails
  ) {
    return task;
  }
  const hidden = uiText('已隐藏');
  const hiddenSide = hiddenSideContactData(state, vis.canReadCustomers, vis.canReadSuppliers);
  const hiddenPartyNames = collectHiddenTextTokens(
    state,
    { canReadCustomers: vis.canReadCustomers, canReadSuppliers: vis.canReadSuppliers },
    hiddenSide.hiddenTerms,
  );
  const LOCATION_LABELS = new Set(['交付地点', '检查地点', '检验地点', '收货地址', '交付地址', '交货地点', '仓库', '仓库名称', '出库仓库', '入库仓库', '目标仓库']);

  const isCommercialReview = task.kind === 'quotation' || task.kind === 'order' || task.kind === 'risk' || task.kind === 'claim' || String(task.kind) === 'orderChange';
  const sanitizeFreeText = (raw: string): string => {
    let out = raw;
    if (!vis.canReadProcurementPrice && (task.kind === 'procurement' || task.kind === 'procurementAmendment')) {
      out = out.replace(/单价\s*[^；，。\n]+/g, `单价 ${hidden}`);
      out = out.replace(/\s*×\s*-?\d[\d,]*(?:\.\d+)?\s*=\s*-?\d[\d,]*(?:\.\d+)?(?:\s*[A-Z]{3})?/g, ` · ${hidden}`);
    }
    if (isCommercialReview) {
      if (!vis.canReadCost) {
        out = out.replace(/(?:净成本|成本价|参考成本|成本加成|核算依据|费用分摊|成本)\s*[^；，。\n]*/g, hidden);
      }
      if (!vis.canReadProfit) {
        out = out.replace(/(?:最低毛利率|毛利率|毛利|利润率|利润|内部加价(?:比例)?|成本加成|加成(?:比例|率)?|底价(?:线)?|加价(?:比例)?|佣金(?:率)?)\s*[^；，。\n]*/g, hidden);
      }
    }
    out = replaceHiddenCounterpartyNames(out, hiddenPartyNames, hidden);
    return out;
  };

  let title = task.title;
  if (!vis.canReadSuppliers) {
    if (task.kind === 'payment') {
      const parts = title.split(' · ');
      if (parts.length >= 3) title = [parts[0], hidden, ...parts.slice(2)].join(' · ');
    } else if (task.kind === 'procurementAmendment') {
      title = title.replace(/^([^·]+·\s*)(.+?)(\s+合同变更)$/, `$1${hidden}$3`);
    } else if (task.kind === 'procurement') {
      title = title.replace(/^([^·]+·\s*)(.+?)((?:（合并\s*\d+\s*项）|\s+(?:合并)?采购审批)?)$/, `$1${hidden}$3`);
    }
  }
  title = sanitizeFreeText(title);

  const details = task.details.map(d => {
    const label = d.label;
    let value = d.value;
    if (!vis.canReadCustomers && ['客户', '原客户', '客户名称', '客户接收人', '收件人'].includes(label)) {
      return { ...d, value: value ? hidden : value };
    }
    if ((!vis.canReadSuppliers || !canReadSupplierBank) && label === '收款账户') {
      return { ...d, value: value ? hidden : value };
    }
    if (!vis.canReadSuppliers && ['供应商', '工厂', '生产工厂', '受检工厂', '外发工厂', '收款供应商', '维修工厂'].includes(label)) {
      return { ...d, value: value ? hidden : value };
    }
    if (!vis.canReadSuppliers && LOCATION_LABELS.has(label) && value) {
      const locMasked = maskSupplierLocation(value, state, false);
      return { ...d, value: replaceHiddenCounterpartyNames(locMasked, hiddenPartyNames, hidden) };
    }
    if (label.startsWith('确认邮件')) {
      if (!vis.canReadEmails) return { ...d, value: uiText('已关联确认邮件（不可查看）') };
      if ((!vis.canReadCustomers || !vis.canReadSuppliers) && state) {
        const valueLower = value.toLowerCase();
        const hitsHiddenMail = (state.email?.messages || []).some(
          m =>
            ((m.subject && value.includes(m.subject)) || (m.from?.address && valueLower.includes(m.from.address.toLowerCase())))
            && messageTouchesHiddenSide(state, m, vis.canReadCustomers, vis.canReadSuppliers, hiddenSide),
        )
          || (!vis.canReadCustomers && [...hiddenSide.customerEmails].some(em => em && valueLower.includes(em)))
          || (!vis.canReadSuppliers && [...hiddenSide.supplierEmails].some(em => em && valueLower.includes(em)));
        if (hitsHiddenMail) return { ...d, value: uiText('已关联确认邮件（不可查看）') };
      }
    }
    if (!vis.canReadProcurementPrice && (task.kind === 'procurement' || task.kind === 'procurementAmendment')) {
      if (['单价', '合同金额', '合并总金额', '单价与金额', '原单价', '新单价', '采购金额', '金额'].includes(label)) {
        return { ...d, value: hidden };
      }
      if (label === '变更内容') {
        value = value.replace(/单价\s*[^；]+/g, `单价 ${hidden}`);
      }
      if (label.startsWith('明细 ')) {
        value = value.replace(/\s*×\s*-?\d[\d,]*(?:\.\d+)?\s*=\s*-?\d[\d,]*(?:\.\d+)?(?:\s*[A-Z]{3})?/g, ` · ${hidden}`);
      }
    }
    if (isCommercialReview) {
      if ((!vis.canReadCost || !vis.canReadProfit) && label.startsWith('定价试算')) {
        return { ...d, value: hidden };
      }
      if (!vis.canReadCost && /成本|核算依据|费用分摊/.test(label)) return { ...d, value: hidden };
      if (!vis.canReadProfit && /毛利|利润|加价|加成|底价|佣金/.test(label)) return { ...d, value: hidden };
      if (!vis.canReadCost) {
        value = value.replace(/(?:净成本|成本价|参考成本|成本加成|核算依据|费用分摊|成本)\s*[^；，。\n]*/g, hidden);
      }
      if (!vis.canReadProfit) {
        value = value.replace(/(?:最低毛利率|毛利率|毛利|利润率|利润|内部加价(?:比例)?|成本加成|加成(?:比例|率)?|底价(?:线)?|加价(?:比例)?|佣金(?:率)?)\s*[^；，。\n]*/g, hidden);
      }
    }
    value = replaceHiddenCounterpartyNames(value, hiddenPartyNames, hidden);
    return { ...d, value };
  });

  const decision = task.decision
    ? {
        ...task.decision,
        ...(typeof task.decision.note === 'string' && task.decision.note
          ? { note: sanitizeFreeText(task.decision.note) }
          : {}),
      }
    : task.decision;

  const rawEsc = (task as MistReviewTask & { escalation?: { reason?: string; [k: string]: unknown } }).escalation;
  const escalation = rawEsc
    ? {
        ...rawEsc,
        ...(typeof rawEsc.reason === 'string' && rawEsc.reason
          ? { reason: sanitizeFreeText(rawEsc.reason) }
          : {}),
      }
    : undefined;

  return { ...task, title, details, decision, ...(escalation ? { escalation } : {}) };
}

/** 按页签筛选：待我审批 = 直属待办 + 已提级 + 超24h自动提级；下级待审 = 高层随时可主动介入的直管待办；我发起的 = 我提交的；已处理 = 已批准 / 已退回；空间内其他 = 我是所有者但不由我审批的待审。 */
export function approvalRows(rows: Row[], tab: ApprovalTab, me: string) {
  if (tab === 'mine') return rows.filter(r => r.status === 'pending' && r.canDecide && r.queueRole !== 'higher_standby');
  if (tab === 'standby') return rows.filter(r => r.status === 'pending' && r.canDecide && r.queueRole === 'higher_standby');
  if (tab === 'sent') return rows.filter(r => r.requesterId === me);
  if (tab === 'done') return rows.filter(r => r.status !== 'pending');
  return rows.filter(r => r.status === 'pending' && !r.canDecide && r.requesterId !== me);
}

const visualTextWidth = (value: string): number => {
  let width = 0;
  for (const ch of value) width += ch.charCodeAt(0) > 0x7f ? 2 : 1;
  return width;
};
/** 审批详情中含多段分号拼接、换行或视觉宽度明显超出右对齐窄列的字符串改为纵向堆叠左对齐，保持其他短键值右对齐。 */
const isStackedDetailValue = (value: unknown): boolean =>
  typeof value === 'string' && (value.includes('；') || value.includes('; ') || value.includes('\n') || visualTextWidth(value) > 48);

/** 付款申请：服务端在审批快照里给出需要哪一档、已签哪一级、还差哪一级。 */
const tierNote = (r: Pick<Row, 'details'>) => ['审批档位', '审批进度'].map(label => r.details.find(d => d.label === label)?.value).filter(Boolean).join('。');

/** Local submissions use only evidence already present in this company's readable projection. */
export function projectedReviewEvidence(task: MistReviewTask, state: Pick<MistState, 'files' | 'decisionSignatures'>, tasks: readonly MistReviewTask[], bindings?: readonly MistSignatureReviewBinding[], formatName?: (name: string) => string): Pick<MistReview, 'files' | 'signatureFileId' | 'signatureFileIds'> {
  const readable = new Map(state.files.map(file => [file.id, file]));
  const files = [...new Set(task.fileIds || [])].flatMap(id => { const file = readable.get(id); return file ? [{ id, name: formatName ? formatName(file.name) : file.name, size: file.size }] : []; });
  const signatures = (task.decision || task.kind === 'payment')
    ? resolveReviewDecisionSignatures(state, task, tasks, { bindings }).filter(sig => readable.has(sig.fileId))
    : [];
  const signatureFileIds = signatures.map(sig => sig.fileId);
  return {
    files,
    ...(signatureFileIds.length ? { signatureFileId: signatureFileIds.at(-1), signatureFileIds } : {}),
  };
}

/** 打开原业务：按审批类型补齐目标页签/定位参数。 */
export function openApprovalOrigin(go: ReturnType<typeof useNav>['go'], selected: Pick<Row, 'kind' | 'target'>) {
  if (selected.kind === 'payment') return go(selected.target.view, selected.target.id, { section: 'payables' });
  if (selected.kind === 'productionIntake') return go('production-board', undefined, { productionId: selected.target.id });
  if (selected.kind === 'risk') return go('risks', selected.target.id, { section: 'ledger' });
  return go(selected.target.view, selected.target.id || undefined);
}

export function ApprovalsPage() {
  const locale = useInterfaceLanguage();
  const englishReady = isEnglishCatalogueLoaded();
  const reviews = useMistReviews(), workspace = useMistWorkspace(), session = useMistSession(), { route, go } = useNav(), toast = useToast();
  const me = session.user?.id ?? '', state = workspace.state, current = workspace.workspace;
  const revisionRef = React.useRef<number | undefined>(current?.revision);
  React.useLayoutEffect(() => {
    revisionRef.current = current?.revision;
  }, [current?.revision]);
  const tab: ApprovalTab = (['mine', 'standby', 'sent', 'done', 'others'] as const).find(t => t === route.section) ?? 'mine';
  const [kind, setKind] = React.useState<'all' | Kind>('all'), [query, setQuery] = React.useState('');
  const [proposalId, setProposalId] = React.useState(''), [selectedProposalIds, setSelectedProposalIds] = React.useState<string[]>([]), [batchOpen, setBatchOpen] = React.useState(false);
  const proposalScopeKey = `${session.sessionKey ?? ''}:${current?.id ?? ''}:${me}`;
  const prevProposalScopeRef = React.useRef(proposalScopeKey);
  React.useEffect(() => {
    if (prevProposalScopeRef.current !== proposalScopeKey) {
      prevProposalScopeRef.current = proposalScopeKey;
      setProposalId('');
      setSelectedProposalIds([]);
      setBatchOpen(false);
    }
  }, [proposalScopeKey]);
  // Keep the compact detail drawer synced when route.id changes without remounting the page.
  const [drawer, setDrawer] = React.useState(() => !!route.id);
  React.useEffect(() => { setDrawer(!!route.id); }, [route.id]);
  const [note, setNote] = React.useState(''), [local, setLocal] = React.useState(''), [signature, setSignature] = React.useState<SignatureValue | null>(null), [signKey, setSignKey] = React.useState(0);
  const pendingProposals = React.useMemo(
    () => (state?.agentProposals ?? []).filter(p => p.state === 'pending' && (!me || !p.ownerId || p.ownerId === me)),
    [state?.agentProposals, me],
  );
  const hasPerm = typeof session?.hasPermission === 'function' ? (p: string) => session.hasPermission(p) : () => true;
  const canReadCustomers = hasPerm('relations:read');
  const canReadSuppliers = hasPerm('suppliers:read');
  const canReadCompanyBank = hasPerm('vouchers:write');
  const canReadSupplierBank = hasPerm('invoices:write') || hasPerm('vouchers:read') || hasPerm('vouchers:write');
  const canReadProcurementPrice = hasPerm('procurement:write') || hasPerm('reports:admin');
  const canReadProfit = hasPerm('sensitive:profit');
  const canReadCost = hasPerm('sensitive:cost') || hasPerm('pricing:read') || hasPerm('reports:admin') || hasPerm('quotations:approve') || hasPerm('pricing:admin');
  const canReadFabricCost = hasPerm('sensitive:cost') || hasPerm('pricing:admin');
  const canReadBomCost = hasPerm('sensitive:cost') || hasPerm('bom:write') || hasPerm('bom:admin') || hasPerm('reports:admin');
  const canReadEmails = hasPerm('emails:read');
  const hiddenSourceKeys = React.useMemo(() => new Set(workspace.workspace?.access?.hidden?.map(section => section.key) ?? []), [workspace.workspace?.access?.hidden]);
  const batchEligibleProposals = React.useMemo(
    () => pendingProposals.filter(p => isBatchConfirmableDraftProposal(p, me, state, { canReadCustomers, canReadSuppliers, hiddenKeys: hiddenSourceKeys })),
    [pendingProposals, me, state, canReadCustomers, canReadSuppliers, hiddenSourceKeys],
  );
  const batchEligibleIds = React.useMemo(() => new Set(batchEligibleProposals.map(p => p.id)), [batchEligibleProposals]);
  const batchEnabled = batchEligibleProposals.length >= 2 && typeof workspace.run === 'function';
  React.useEffect(() => {
    setSelectedProposalIds(prev => {
      const next = prev.filter(id => batchEligibleIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [batchEligibleIds]);
  const selectedProposalSet = React.useMemo(() => new Set(selectedProposalIds), [selectedProposalIds]);
  const selectedBatchProposals = React.useMemo(
    () => batchEligibleProposals.filter(p => selectedProposalSet.has(p.id)),
    [batchEligibleProposals, selectedProposalSet],
  );
  const allBatchSelected = batchEligibleProposals.length > 0 && selectedBatchProposals.length === batchEligibleProposals.length;
  const toggleProposal = (id: string, checked: boolean) => {
    setSelectedProposalIds(prev => checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter(item => item !== id));
  };
  const toggleAllProposals = (checked: boolean) => {
    setSelectedProposalIds(checked ? batchEligibleProposals.map(p => p.id) : []);
  };
  const approvalHiddenNames = React.useMemo(
    () => (state ? collectHiddenTextTokens(state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [state, canReadCustomers, canReadSuppliers],
  );
  const maskApprovalFileName = React.useCallback(
    (name: string) => (approvalHiddenNames.length ? replaceHiddenCounterpartyNames(name, approvalHiddenNames, uiText('已隐藏')) : name),
    [approvalHiddenNames],
  );
  /** 服务端只返回我是所有者或审批人的空间；我在本公司提交、但不是审批人的事项从本公司状态补齐（只读）。 */
  const all = React.useMemo<Row[]>(() => {
    const server: Row[] = reviews.rows;
    if (!state || !current) return server;
    const seen = new Set(server.map(rowKey));
    const tasks = getMistReviewTasks(state);
    const localVisibility: LocalReviewVisibility = {
      canReadCustomers,
      canReadSuppliers,
      canReadSupplierBank,
      canReadProcurementPrice,
      canReadProfit,
      canReadCost,
      canReadEmails,
    };
    const mine = tasks.filter(t => t.requesterId === me && !seen.has(current.id + '|' + t.id))
      .map(t => {
        const sanitized = sanitizeLocalReviewTask(t, localVisibility, state);
        return { ...sanitized, ...projectedReviewEvidence(sanitized, state, tasks, current.signatureReviewBindings, maskApprovalFileName), workspaceId: current.id, workspaceName: current.name, revision: current.revision, canDecide: false, local: true };
      });
    return [...server, ...mine].sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
  }, [reviews.rows, state, current?.id, current?.revision, current?.name, current?.signatureReviewBindings, me, locale, englishReady, canReadCustomers, canReadSuppliers, canReadSupplierBank, canReadProcurementPrice, canReadProfit, canReadCost, canReadEmails, maskApprovalFileName]);
  const compact = useCompactLayout();
  const ready = reviews.loaded && !reviews.readError;
  const counts = { mine: approvalRows(all, 'mine', me).length, standby: approvalRows(all, 'standby', me).length, sent: approvalRows(all, 'sent', me).length, done: approvalRows(all, 'done', me).length, others: approvalRows(all, 'others', me).length };
  const inTab = approvalRows(all, tab, me);
  const kinds = [...new Set(inTab.map(r => r.kind))];
  const q = query.trim().toLowerCase();
  const stripApprovalSearch = (raw?: string) =>
    stripHiddenCounterpartyNames(raw, approvalHiddenNames, {
      stripPlaceholders: !canReadCustomers || !canReadSuppliers || !canReadSupplierBank || !canReadProcurementPrice || !canReadProfit || !canReadCost,
    });
  const shown = inTab.filter(r => (kind === 'all' || r.kind === kind) && (!q || [stripApprovalSearch(r.title), r.workspaceName, APPROVAL_KIND_LABEL[r.kind], ...r.details.map(d => stripApprovalSearch(d.value))].some(v => v.toLowerCase().includes(q))));
  const [page, setPage] = React.useState(1);
  const pageFilterKey = `${session.sessionKey}\0${current?.id ?? ''}\0${tab}\0${kind}\0${query}`;
  const prevPageFilterKeyRef = React.useRef(pageFilterKey);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE)), currentPage = Math.min(page, pages), pagedShown = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  React.useEffect(() => {
    if (prevPageFilterKeyRef.current !== pageFilterKey) {
      prevPageFilterKeyRef.current = pageFilterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    }
  }, [pageFilterKey, page, pages]);
  const selected = ready
    ? all.find(r => rowKey(r) === route.id)
      ?? (current?.id ? all.find(r => r.workspaceId === current.id && r.id === route.id) : undefined)
      ?? all.find(r => r.id === route.id)
      ?? null
    : null;
  const liveResetKey = selected
    ? `${rowKey(selected)}|${selected.roundNumber ?? ''}`
    : (ready ? (route.id ?? '') : undefined);
  const [prevResetKey, setPrevResetKey] = React.useState(() => liveResetKey ?? (route.id ?? ''));
  const [prevReady, setPrevReady] = React.useState(ready);
  const selectedResetKey = liveResetKey ?? prevResetKey;
  if (prevResetKey !== selectedResetKey) {
    setPrevResetKey(selectedResetKey);
    setPrevReady(ready);
    setNote('');
    setLocal('');
    setSignature(null);
    setSignKey(k => k + 1);
  } else if (prevReady !== ready) {
    setPrevReady(ready);
    if (!ready) {
      // SignaturePad is uncontrolled and unmounts while !ready; drop cached ink so a blank pad cannot submit stale strokes.
      setSignature(null);
      setSignKey(k => k + 1);
    }
  }
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const activeRouteIdRef = React.useRef<string | undefined>(route.id);
  const activeSelectedIdRef = React.useRef<string | undefined>(selected?.id);
  const lastErrorKeyRef = React.useRef(selectedResetKey);
  const reviewsIntentRef = React.useRef(reviews.intent);
  const clearReviewsErrorRef = React.useRef(reviews.clearError);
  React.useLayoutEffect(() => {
    activeRouteIdRef.current = route.id;
    activeSelectedIdRef.current = selected?.id;
    reviewsIntentRef.current = reviews.intent;
    clearReviewsErrorRef.current = reviews.clearError;
  }, [route.id, selected?.id, reviews.intent, reviews.clearError]);
  const hideStaleError = !reviews.intent && lastErrorKeyRef.current !== selectedResetKey;
  const effectiveReviewsError = reviews.error && !hideStaleError ? reviews.error : '';
  React.useEffect(() => {
    if (lastErrorKeyRef.current !== selectedResetKey) {
      lastErrorKeyRef.current = selectedResetKey;
      if (!reviewsIntentRef.current) clearReviewsErrorRef.current();
    }
  }, [selectedResetKey]);
  const [signatureState, setSignatureState] = React.useState<{ key: string; items: Array<{ fileId: string; url: string }> } | null>(null);
  const signatureIds = React.useMemo(
    () => (selected ? (selected.signatureFileIds?.length ? selected.signatureFileIds : (selected.signatureFileId ? [selected.signatureFileId] : [])) : []),
    [selected],
  );
  const signatureIdsKey = signatureIds.join(',');
  const signatureKey = selected ? selected.workspaceId + '|' + selected.id + '|' + (selected.local ? 'company' : 'review') + '|' + signatureIdsKey : '';
  React.useEffect(() => {
    setSignatureState(null);
    if (!selected || !signatureIds.length) return;
    const abort = new AbortController();
    let disposed = false;
    const collected: Array<{ fileId: string; url: string }> = [];
      const revokeIfBlob = (url: string) => { if (url.startsWith('blob:')) URL.revokeObjectURL(url); };
    const revokeAll = () => { while (collected.length) revokeIfBlob(collected.pop()!.url); };
    void (async () => {
      try {
        for (const fileId of signatureIds) {
          if (disposed || abort.signal.aborted) break;
          const url = await reviewSignatureImage(selected, abort.signal, fileId);
          if (disposed || abort.signal.aborted) {
            if (url) revokeIfBlob(url);
            break;
          }
          if (url) collected.push({ fileId, url });
        }
        if (disposed || abort.signal.aborted) {
          revokeAll();
          return;
        }
        setSignatureState(collected.length ? { key: signatureKey, items: [...collected] } : null);
      } catch {
        revokeAll();
      }
    })();
    return () => { disposed = true; abort.abort(); revokeAll(); };
  }, [signatureKey]);
  const signatureItems = signatureState && signatureState.key === signatureKey ? signatureState.items : [];
  React.useEffect(() => { if (ready && kind !== 'all' && !kinds.includes(kind)) setKind('all'); }, [ready, tab, kinds.join(',')]);
  const open = (r: Row) => {
    const nextKey = rowKey(r);
    if (selected && rowKey(selected) === nextKey) {
      setDrawer(true);
      go('approvals', nextKey, { section: tab });
      return;
    }
    approvalUnsaved.guard(() => {
      setDrawer(true);
      go('approvals', nextKey, { section: tab });
    });
  };
  const requester = (r: Row): React.ReactNode => {
    if (r.requesterId === me) return uiText('我');
    const memberName = state?.members?.find(m => m.userId === r.requesterId)?.name;
    if (memberName !== undefined) return <span>{memberName}</span>;
    return uiText(current && r.workspaceId === current.id && current.ownerId === r.requesterId ? '公司所有者' : '其他成员');
  };
  const advanceAfterAction = (acted: Row) => {
    const actedKey = rowKey(acted);
    const idx = shown.findIndex(r => rowKey(r) === actedKey);
    const remaining = shown.filter(r => rowKey(r) !== actedKey);
    const next = idx >= 0 ? (remaining[idx] ?? remaining[idx - 1] ?? null) : (remaining[0] ?? null);
    if (compact) {
      setDrawer(false);
      go('approvals', undefined, { section: tab }, { keepScroll: true });
      return;
    }
    if (next) go('approvals', rowKey(next), { section: tab }, { keepScroll: true });
    else { setDrawer(false); go('approvals', undefined, { section: tab }, { keepScroll: true }); }
  };
  const targetBase = selected?.target.view.split('/')[0] ?? '';
  const sameSpace = !!selected && selected.workspaceId === current?.id;
  const openReason = !selected ? '' : !sameSpace ? ui`该审批属于公司“${selected.workspaceName}”，请先切换到该公司再打开原业务` : !session.canAccessView(targetBase as View) ? '当前账号没有原业务的查看权限' : undefined;
  const decideReason = !selected ? '' : selected.status !== 'pending' ? '这项审批已处理' : selected.local ? '当前账号没有本次审批资格' : !selected.canDecide ? '你不在本次审批人名单中，或缺少该类审批权限' : reviews.intent&&!reviews.busy ? '上一次审批结果待核对，请先核对原请求' : undefined;
  const escalateReason = !selected ? '' : selected.status !== 'pending' ? '这项审批已处理' : !selected.canEscalate ? '当前审批不可提级' : reviews.intent && !reviews.busy ? '上一次审批结果待核对，请先核对原请求' : undefined;
  const approvalDirty = Boolean(selected?.status === 'pending' && (!decideReason || !escalateReason) && (note.trim() || signature));
  const approvalUnsaved = useUnsavedGuard({ dirty: approvalDirty });
  const decide = async (decision: 'approved' | 'rejected') => {
    if (!selected || reviews.busy || decideReason || selected.status !== 'pending' || !selected.canDecide) return;
    if (!note.trim()) { setLocal(decision === 'rejected' ? '请填写退回理由。' : '请填写批准依据。'); return; }
    if (note.trim().length > 4000) { setLocal('审批意见不能超过 4000 字。'); return; }
    // 合同与资金类批准须当场手写签字；退回不签。
    const needsSignature = decision === 'approved' && !!selected.signatureRequired;
    if (needsSignature && !signature) { setLocal('请先手写签字。'); return; }
    const submitted = selected;
    const submittedId = submitted.id;
    const submittedKey = rowKey(submitted);
    const wasDirty = approvalDirty;
    if (wasDirty) approvalUnsaved.release();
    setLocal('');
    const ok = await reviews.decide(submitted, decision, note, needsSignature && signature ? { svg: signature.svg } : undefined);
    if (!mountedRef.current || (activeRouteIdRef.current !== submittedKey && activeRouteIdRef.current !== submittedId) || (activeSelectedIdRef.current !== undefined && activeSelectedIdRef.current !== submittedId)) return;
    if (ok) {
      setNote(''); setSignature(null); setSignKey(k => k + 1); advanceAfterAction(submitted);
    } else if (wasDirty) {
      approvalUnsaved.restore();
    }
  };
  const escalate = async () => {
    if (!selected || reviews.busy || escalateReason || selected.status !== 'pending' || !selected.canEscalate) return;
    if (!note.trim()) { setLocal('请先在意见框填写提级说明。'); return; }
    if (note.trim().length > 2000) { setLocal('提级说明不能超过 2000 字。'); return; }
    const submitted = selected;
    const submittedId = submitted.id;
    const submittedKey = rowKey(submitted);
    const wasDirty = approvalDirty;
    if (wasDirty) approvalUnsaved.release();
    setLocal('');
    const ok = await reviews.escalate(submitted, note);
    if (!mountedRef.current || (activeRouteIdRef.current !== submittedKey && activeRouteIdRef.current !== submittedId) || (activeSelectedIdRef.current !== undefined && activeSelectedIdRef.current !== submittedId)) return;
    if (ok) {
      setNote(''); advanceAfterAction(submitted);
    } else if (wasDirty) {
      approvalUnsaved.restore();
    }
  };
  const queuePill = (r: Row) => r.status !== 'pending' ? null
    : r.queueRole === 'escalated' ? <Pill tone="accent">{uiText('已提级')}</Pill>
    : r.queueRole === 'overdue_escalated' ? <Pill tone="warn">{uiText('超 24h 提级')}</Pill>
    : r.queueRole === 'higher_standby' ? <Pill tone="neutral">{uiText('可主动审批')}</Pill>
    : null;
  const statusMeta = (status: string) => STATUS[status as Row['status']] ?? { label: status || '未知状态', tone: 'neutral' as const };
  const columns: Column<Row>[] = [
    { key: 'title', header: '事项', width: 'minmax(220px,2fr)', render: r => <div data-approval-title><ObjectCell name={localizedPageTitle(maskApprovalFileName(r.title))} meta={r.roundNumber === undefined ? uiText(APPROVAL_KIND_LABEL[r.kind])
      : <>{uiText(APPROVAL_KIND_LABEL[r.kind])} · {reviewRoundLabel(r.roundNumber)}</>} /></div> },
    { key: 'requester', header: '发起人', width: '110px', hideOnMobile: true, preserveCell: true, render: r => requester(r) },
    { key: 'at', header: '提交', width: '110px', hideOnMobile: true, render: r => <span className="mist-num">{day(r.submittedAt)}</span> },
    { key: 'status', header: '状态', width: '120px', render: r => <div className="mist-row" style={{ gap: 4, flexWrap: 'wrap' }}><Pill tone={statusMeta(r.status).tone}>{uiText(statusMeta(r.status).label)}</Pill>{queuePill(r)}</div> },
  ];
  const unavailableEvidence = selected ? [...new Set(selected.fileIds || [])].filter(id => !selected.files?.some(file => file.id === id)).length : 0;
  const detail = selected ? <DetailBody data-approval={selected.id} heading={<h2 className="mist-h2">{localizedPageTitle(maskApprovalFileName(selected.title))}</h2>}>
    <div className="mist-row" style={{ flexWrap: 'wrap' }}><Pill tone={statusMeta(selected.status).tone}>{uiText(statusMeta(selected.status).label)}</Pill><Pill tone="neutral">{uiText(APPROVAL_KIND_LABEL[selected.kind])}</Pill>{queuePill(selected)}</div>
    {selected.escalation && <Banner variant="status" tone="accent" preserveTitle title={ui`已由 ${selected.escalation.escalatedByName} 提级上报`}>{maskApprovalFileName(selected.escalation.reason)} · {when(selected.escalation.escalatedAt)}</Banner>}
    {selected.status === 'pending' && selected.queueRole === 'overdue_escalated' && !selected.escalation && <Banner variant="status" tone="warn" title={uiText('超过 24 小时未处理，已自动提级')}>{uiText('原直管审批人与上级均可立即处理。')}</Banner>}
    <Facts items={[{ label: '发起人', value: requester(selected) }, { label: '提交时间', value: day(selected.submittedAt) }, ...(selected.roundNumber === undefined ? [] : [{ label: '审批轮次', value: reviewRoundLabel(selected.roundNumber) }]), { label: selected.kind==='order'&&selected.id.startsWith('order:')?'提交时审批人':'审批人', value: selected.reviewerIds.includes(me) ? (selected.reviewerIds.length > 1 ? ui`我及另外 ${selected.reviewerIds.length - 1} 人` : uiText('我')) : ui`${selected.reviewerIds.length} 人` }]} />
    {selected.kind === 'payment' && tierNote(selected) && <Banner variant="status" tone={selected.status === 'pending' ? 'warn' : 'neutral'} title={uiText('付款审批档位')}><span data-payment-tier>{tierNote(selected)}</span></Banner>}
    <DetailBlock title={uiText("审批内容")}>{selected.details.length ? <KeyValue items={selected.details.map(item => {
      const safeRaw = maskApprovalFileName(item.value);
      const value = item.label === '金额' ? formatDisplayAmount(safeRaw) : ['处置方式', '退回去向', '审批内容', '订单用途', '客户收款', '溢短装', '数量口径'].includes(item.label) ? uiText(safeRaw) : safeRaw;
      return isStackedDetailValue(value) ? { ...item, value, stacked: true } : { ...item, value };
    })} /> : <span className="mist-note">{uiText("缺少审批内容")}</span>}
      </DetailBlock>
    {selected.status === 'pending' && signatureItems.length > 0 && <DetailBlock title={uiText('已归档前置签字')}><div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>{signatureItems.map(item => <img key={item.fileId} className="mist-signature-archive" src={item.url} alt={uiText('批准签字')} data-approval-signature />)}</div></DetailBlock>}
    {selected.status !== 'pending' && selected.decision && <DetailBlock title={uiText(selected.status === 'approved' ? '已批准' : '已退回')}><KeyValue items={[{ label: '经办人', value: selected.decision.actor }, { label: '时间', value: when(selected.decision.at) }, ...(selected.decision.note ? (() => { const safeNote = maskApprovalFileName(selected.decision.note); return [{ label: '意见', value: safeNote, ...(isStackedDetailValue(safeNote) ? { stacked: true } : {}) }]; })() : []), ...(signatureItems.length ? [{ label: '签字', value: <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>{signatureItems.map(item => <img key={item.fileId} className="mist-signature-archive" src={item.url} alt={uiText('批准签字')} data-approval-signature />)}</div> }] : [])]} /></DetailBlock>}
    {(!!selected.files?.length || unavailableEvidence > 0) && <DetailBlock title={uiText("随附依据")}>{unavailableEvidence > 0 && <Pill tone="neutral">{ui`${unavailableEvidence}份附件不可读`}</Pill>}{selected.files?.map(f => { const safeName = maskApprovalFileName(f.name); return <div className="mist-row" key={f.id}><Button size="sm" icon={Paperclip} onClick={() => void reviews.download(selected, { ...f, name: safeName })}>{safeName}</Button></div>; })}</DetailBlock>}
    {selected.status === 'pending' && (!decideReason || !escalateReason) && <Field label={uiText(decideReason ? '提级说明' : '审批意见')} required group>
      <TextArea
        aria-label={uiText(decideReason ? '提级说明' : '审批意见')}
        rows={3}
        maxLength={decideReason ? 2000 : 4000}
        value={note}
        disabled={reviews.busy}
        onChange={e => { setNote(e.target.value); if (local) setLocal(''); }}
        onKeyDown={e => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            if (!reviews.busy && selected.status === 'pending' && selected.canDecide && !decideReason) void decide('approved');
          }
        }}
      />
      {!decideReason && <div className="mist-row" data-approval-quick-notes style={{ flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        {approvalQuickNotes(selected).map(phrase => (
          <Button key={phrase} size="sm" disabled={reviews.busy} onClick={() => { setNote(uiText(phrase)); if (local) setLocal(''); }}>{uiText(phrase)}</Button>
        ))}
      </div>}
    </Field>}
    {selected.status === 'pending' && !decideReason && selected.signatureRequired && <Field label={uiText("批准签字")} required group><div data-ai-guide="approvals.signature" data-ai-guide-label={uiText("批准签字")}><SignaturePad key={`${selectedResetKey}|${signKey}`} ariaLabel="批准签字" disabled={reviews.busy} onChange={next => { setSignature(next); if (local) setLocal(''); }} /></div></Field>}
    {local && <Banner variant="notice" tone="bad" title={uiText("还不能保存决定")}>{local}</Banner>}
    {!local && effectiveReviewsError && <div data-approval-error><Banner variant="notice" tone="bad" title={uiText("审批未完成")} actions={<Button size="sm" variant="quiet" onClick={reviews.clearError}>{uiText("知道了")}</Button>}>{effectiveReviewsError}</Banner></div>}
    <ActionBar busy={reviews.busy} actions={[
      { label: '批准', icon: Check, primary: true, sensitive: true, onClick: () => void decide('approved'), reason: decideReason, hidden: selected.status !== 'pending'||!selected.canDecide, guideKey: 'approvals.approve', guideLabel: '批准' },
      { label: '退回', icon: CornerUpLeft, danger: true, sensitive: true, onClick: () => void decide('rejected'), reason: decideReason, hidden: selected.status !== 'pending'||!selected.canDecide },
      { label: '提级上报', icon: ArrowUpCircle, sensitive: true, onClick: () => void escalate(), reason: escalateReason, hidden: selected.status !== 'pending' || !selected.canEscalate },
      { label: '打开原业务', icon: ArrowUpRight, onClick: () => approvalUnsaved.guard(() => openApprovalOrigin(go, selected)), reason: openReason },
    ]} />
  </DetailBody> : <EmptyState title={uiText("选择一项审批")} />;
  const errorShownInDetail = !!selected && !local && (!compact || drawer);
  return <MistPage>
    <style>{`.mist-approvals-list [data-approval-title] { min-width: 0; width: 100%; } .mist-approvals-list [data-approval-title] .mist-obj-name { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; line-height: 1.35; }`}</style>
    <PageHeader eyebrow={uiText("我的事务 · 审批与放行")} title={uiText("审批与放行")} actions={<Button icon={RefreshCw} disabled={reviews.busy} onClick={() => void reviews.refresh()}>{uiText("刷新")}</Button>} />
    {effectiveReviewsError && !errorShownInDetail && <FailureNotice title="审批未完成" detail={effectiveReviewsError} retry={reviews.clearError} retryLabel="知道了" />}
    {reviews.intent&&!reviews.busy && <Banner tone="warn" title={uiText("有审批结果待核对")} actions={<Button size="sm" loading={reviews.busy} onClick={() => void reviews.recover()}>{uiText("核对原请求")}</Button>}>{uiText("审批结果未确认，请核对。")}</Banner>}
    {pendingProposals.length > 0 && (
      <Card data-approvals-agent-proposals>
        <CardHeader
          title={uiText('待我确认的 Agent 提议')}
          leading={<Pill tone="ai">{pendingProposals.length}</Pill>}
          tools={batchEnabled ? (
            <div className="mist-row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Checkbox checked={allBatchSelected} onChange={toggleAllProposals} label={uiText('全选草稿')} />
              <Button
                size="sm"
                variant="primary"
                data-ai-guide="approvals.agent-batch"
                data-ai-guide-label={uiText('批量确认所选草稿')}
                disabled={!selectedBatchProposals.length || !!workspace.saving || !!workspace.pending || !!workspace.pendingCreate}
                onClick={() => setBatchOpen(true)}
              >
                {ui`批量确认所选草稿 (${selectedBatchProposals.length})`}
              </Button>
            </div>
          ) : undefined}
        />
        <div className="mist-col" style={{ gap: 6, padding: '0 16px 16px' }}>
          {pendingProposals.map(proposal => {
            const risk = agentProposalRisk(proposal, state);
            const eligible = batchEligibleIds.has(proposal.id);
            const riskTone: Tone = risk === 'high' ? 'bad' : risk === 'medium' ? 'warn' : 'neutral';
            const display = formatProposalDisplay(proposal, state, {
              canReadCustomers,
              canReadSuppliers,
              canReadProcurementPrice,
              canReadEmails,
              canReadCost,
              canReadFabricCost,
              canReadBomCost,
              canReadProfit,
              canReadCompanyBank,
              canReadSupplierBank,
            });
            return (
              <div key={proposal.id} className="mist-row" style={{ gap: 8, alignItems: 'center', minWidth: 0 }} data-proposal-row={proposal.id}>
                {batchEnabled && (
                  <Checkbox
                    checked={eligible && selectedProposalSet.has(proposal.id)}
                    disabled={!eligible}
                    onChange={checked => eligible && toggleProposal(proposal.id, checked)}
                    label={<span className="mist-sr-only">{eligible ? ui`选择 ${display.title}` : ui`不可批量确认 ${display.title}`}</span>}
                  />
                )}
                <Button
                  variant="quiet"
                  style={{ flex: 1, minWidth: 0, maxWidth: '100%', justifyContent: 'space-between', whiteSpace: 'normal', height: 'auto', minHeight: 'var(--mist-control-h)', paddingBlock: 6 }}
                  onClick={() => setProposalId(proposal.id)}
                >
                  <span style={{ minWidth: 0, flex: 1, textAlign: 'left', overflowWrap: 'anywhere', whiteSpace: 'normal' }}>{display.title}</span>
                  <span style={{ flexShrink: 0 }}><Pill tone={riskTone}>{uiText(AGENT_RISK_LABEL[risk])}</Pill></span>
                </Button>
              </div>
            );
          })}
        </div>
      </Card>
    )}
    {(() => {
      const activeProposal = pendingProposals.find(p => p.id === proposalId);
      const pendingCmd = workspace.pending?.command;
      const pendingPid = pendingCmd && (pendingCmd.type === 'agent.proposal.confirm' || pendingCmd.type === 'agent.proposal.reject')
        ? (pendingCmd.payload as { id?: string } | undefined)?.id
        : undefined;
      const matchedPending = Boolean(pendingPid && activeProposal && pendingPid === activeProposal.id);
      return <AgentProposalDialog
        incomingAccess={current?.developmentIncomingAccess}
        referenceAccess={current?.developmentReferenceAccess}
        taskClosePlans={current?.developmentTaskClosePlans}
        commercialSampleLoanSources={current?.commercialSampleLoanSources}
        canConfirmShippingBasis={Boolean(session.hasPermission?.('products:write'))}
        state={state}
        scopeKey={proposalScopeKey}
        onRejection={workspace.dismissError}
        proposal={activeProposal}
        onClose={() => setProposalId('')}
        run={(command, options) => workspace.run(command, options)}
        pendingRequestId={matchedPending ? workspace.pending?.requestId : undefined}
        pendingDecision={matchedPending ? (pendingCmd?.type === 'agent.proposal.reject' ? 'reject' : 'confirm') : undefined}
        onReplayOriginal={typeof workspace.recover === 'function' ? async requestId => !!(await workspace.recover({ requestId })) : undefined}
        onRecoverOriginal={typeof workspace.recover === 'function' ? async requestId => !!(await workspace.recover({ requestId, receiptOnly: true })) : undefined}
        onDone={message => toast(uiText(message))}
      />;
    })()}
    {typeof workspace.run === 'function' && (
      <BatchProposalConfirmDialog
        open={batchOpen}
        proposals={selectedBatchProposals}
        state={state}
        busy={!!workspace.saving || !!workspace.pending || !!workspace.pendingCreate}
        onClose={() => setBatchOpen(false)}
        run={(command, options) => workspace.run(command, options)}
        getRevision={() => {
          const liveNow = typeof workspace.getLiveRevision === 'function' ? workspace.getLiveRevision() : undefined;
          return typeof liveNow === 'number' && Number.isSafeInteger(liveNow) && liveNow >= 0 ? liveNow : revisionRef.current;
        }}
        onDone={(message, confirmedIds) => {
          const doneSet = new Set(confirmedIds);
          setSelectedProposalIds(prev => prev.filter(id => !doneSet.has(id)));
          toast(message);
        }}
        onPartialFailure={confirmedIds => {
          if (!confirmedIds.length) return;
          const doneSet = new Set(confirmedIds);
          setSelectedProposalIds(prev => prev.filter(id => !doneSet.has(id)));
        }}
        onRecoverOriginal={typeof workspace.recover === 'function' ? async (proposalId: string) => {
          if (!pendingProposalConfirmMatches(workspace.pending, proposalId)) return false;
          const pendingRequestId = workspace.pending?.requestId;
          if (!pendingRequestId) return false;
          const receipt = await workspace.recover({ requestId: pendingRequestId, receiptOnly: true });
          return !!receipt && receipt.requestId === pendingRequestId;
        } : undefined}
      />
    )}
    <Tabs<ApprovalTab> value={tab} onChange={next => { if (next === tab) return; approvalUnsaved.guard(() => { setNote(''); setSignature(null); setSignKey(k => k + 1); setLocal(''); setDrawer(false); go('approvals', undefined, { section: next }); }); }} options={[
      { value: 'mine', label: '待我审批', count: ready ? counts.mine : undefined, guideKey: 'approvals.tab.mine', guideLabel: uiText('待我审批') },
      ...((ready && counts.standby) || tab === 'standby' ? [{ value: 'standby' as const, label: '下级待审', count: ready ? counts.standby : undefined, guideKey: 'approvals.tab.standby', guideLabel: uiText('下级待审') }] : []),
      { value: 'sent', label: '我发起的', count: ready ? counts.sent : undefined },
      { value: 'done', label: '已处理', count: ready ? counts.done : undefined },
      ...((ready && counts.others) || tab === 'others' ? [{ value: 'others' as const, label: '公司内其他待审', count: ready ? counts.others : undefined }] : []),
    ]} />
    {reviews.readError
      ? <FailureNotice title="审批记录读取失败" detail={reviews.readError} retry={() => void reviews.refresh()} />
      : <>
        <Toolbar right={kinds.length > 1 ? <Segmented<'all' | Kind> ariaLabel={uiText("审批类型")} value={kind} onChange={setKind} options={[{ value: 'all', label: '全部' }, ...kinds.map(k => ({ value: k, label: APPROVAL_KIND_LABEL[k] }))]} /> : undefined}>
          <SearchField value={query} onChange={setQuery} placeholder={uiText("搜索单号、供应商、客户或公司")} />
          {(query.trim().length > 0 || kind !== 'all') && <Button size="sm" variant="quiet" onClick={() => { setQuery(''); setKind('all'); }}>{uiText("清除筛选")}</Button>}
        </Toolbar>
        <ListDetail drawerOpen={drawer && !!selected} drawerTitle={selected ? localizedPageTitle(selected.title) : '审批详情'} preserveDrawerTitle={!!selected} onDrawerClose={() => approvalUnsaved.guard(() => { setNote(''); setSignature(null); setSignKey(k => k + 1); setLocal(''); setDrawer(false); })} detail={detail}
          list={<Card className="mist-approvals-list"><DataTable ariaLabel={uiText("审批事项")} rows={pagedShown} columns={columns} loading={!ready} rowKey={rowKey} selectedKey={selected ? rowKey(selected) : undefined} onRowClick={open}
            empty={<EmptyState title={uiText(inTab.length ? '没有符合条件的审批' : tab === 'mine' ? '没有待你审批的事项' : tab === 'standby' ? '没有下级待审事项' : tab === 'sent' ? '你还没有发起审批' : tab === 'done' ? '暂无已处理的审批' : '没有其他待审事项')} action={inTab.length ? <Button onClick={() => { setQuery(''); setKind('all'); }}>{uiText("清除筛选")}</Button> : undefined} />}
            footer={pages > 1 ? <Pagination page={currentPage} pages={pages} onChange={setPage} /> : undefined} /></Card>} />
      </>}
    {approvalUnsaved.dialog}
  </MistPage>;
}
