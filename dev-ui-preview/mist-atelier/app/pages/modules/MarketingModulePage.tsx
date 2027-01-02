import React from 'react';
import { Download, FileText, Plus, Send } from 'lucide-react';
import { View } from '../../../../../types';
import { LeadPool } from './LeadPool';
import { activeCustomers } from '../../runtime/activeCustomers';
import { ui, uiText, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { businessNow } from '../../runtime/businessClock';
import { useRouteDraft, useRouteScope } from './useRouteDraft';
import { BackLink, Banner, Button, EmptyState, KeyValue, MistPage, Mono, ObjectCell, PageHeader, Skeleton, Tabs } from '../../../../../components/mist';
import { composeIntentScope, setComposeIntent } from '../../runtime/composeIntent';
import { lookbookSnapshot, marketBusinessDate, type MarketCampaign, type MarketLead, type MarketLookbook, type MarketProduct } from '../../../../../server/src/shared/mistMarket';
import { relationHoldReason } from '../../../../../server/src/shared/mistRelationHold';
import { isCalendarDay } from '../../../../../server/src/shared/mistBusinessClock';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames, stripHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';

const MARKET_MONEY_2DP_RE = /^\d{1,12}(\.\d{1,2})?$/;
function validateMarketMoney2(raw: string, label: string): string {
  const trimmed = raw.trim();
  if (!MARKET_MONEY_2DP_RE.test(trimmed)) throw new Error(`${label}须为非负有效数字（最多两位小数）`);
  return trimmed;
}
import { CampaignWorkbench, leadOverdue } from './MarketingPage';
import { ActionBar, businessWhen, DetailBlock } from './pageKit';
import { ModuleEditorDialog, ModuleWorkbench, type ModuleEditorSpec } from './ModuleWorkbench';
import { CAMPAIGN_TYPES, CURRENCIES } from '../../runtime/tradeOptions';
import { FailureNotice } from '../../runtime/FailureNotice';
import {
  MarketActionEditor,
  MarketAttachments,
  MarketDetailCard,
  MarketHistory,
  MarketProductLinks,
  isMarketRevisionConflict,
  marketCsv,
  marketField,
  marketFormValues,
  marketLabel,
  marketOpts,
  marketStatus,
  marketText,
  preferredMarketCurrency,
  useMarket,
  useMarketOperation,
} from './marketShared';
import { useRevisionLock, validRevision, type RevisionLockSnapshot as LockSnapshot } from './useRevisionLock';


function textContainsHidden(raw: string | null | undefined, hiddenNames: string[]): boolean {
  return Boolean(raw && hiddenNames.length && replaceHiddenCounterpartyNames(raw, hiddenNames, '__HIDDEN__') !== raw);
}

function leadRecordContainsHidden(r: MarketLead, hiddenNames: string[]): boolean {
  if (!hiddenNames.length) return false;
  return [r.name, r.company, r.email, r.demand, r.note, ...(r.followUps || []).map(f => f.note)].some(v => textContainsHidden(v, hiddenNames));
}

function leadInput(
  w: ReturnType<typeof useMarket>,
  runCommand: (c: Parameters<typeof w.command>[0], snap: LockSnapshot) => ReturnType<typeof w.command>,
  snap: LockSnapshot,
  source: 'campaign' | 'show',
  parentId: string,
  r?: MarketLead,
  liveW?: React.MutableRefObject<ReturnType<typeof useMarket>>,
): ModuleEditorSpec {
  const canReadCustomers = w.session.hasPermission('relations:read');
  const manageable = w.workspace?.access?.manageableCustomerIds;
  const archivedCustomerIds = new Set((w.state?.market?.relations || []).filter(rel => rel.status === 'archived' && rel.customerId).map(rel => rel.customerId));
  const selectableCustomers = canReadCustomers
    ? (w.state?.customers || []).filter(c => c.id === r?.customerId || (!archivedCustomerIds.has(c.id) && !(w.state && relationHoldReason(w.state, { customerId: c.id })) && (!manageable || manageable.includes(c.id))))
    : [];
  const customerFieldOptions = canReadCustomers
    ? [{ value: '', label: '尚未关联' }, ...selectableCustomers.map(c => ({ value: c.id, label: c.name, preserveLabel: true }))]
    : [{ value: '', label: '尚未关联' }, ...(r?.customerId ? [{ value: r.customerId, label: uiText('已隐藏'), preserveLabel: true }] : [])];
  return {
    title: r ? '编辑线索' : '录入线索',
    initialValues: r ? marketFormValues(r) : { name: '', company: '', email: '', phone: '', demand: '', customerId: '', followUpDate: '', estimatedValue: '0', currency: preferredMarketCurrency(w.state, (source === 'show' ? w.market.shows : w.market.campaigns).find(parent => parent.id === parentId)?.currency), note: '' },
    fields: [
      marketField('name', '联系人', { required: true }),
      marketField('company', '公司', { required: true }),
      marketField('email', '邮箱'),
      marketField('phone', '电话'),
      marketField('demand', '采购需求', { type: 'textarea', required: true }),
      marketField('customerId', '关联现有客户', { type: 'select', options: customerFieldOptions }),
      marketField('followUpDate', '下次跟进日期', { type: 'date' }),
      marketField('estimatedValue', '预计金额', { required: true }),
      marketField('currency', '币种', { required: true, type: 'choice', options: CURRENCIES, strict: true }),
      marketField('note', '跟进说明', { type: 'textarea' }),
    ],
    submit: v => {
      const pickedCustomerId = marketText(v, 'customerId').trim();
      const estimatedValue = validateMarketMoney2(marketText(v, 'estimatedValue'), '预计金额');
      const followUpDate = marketText(v, 'followUpDate').trim();
      if (followUpDate && !isCalendarDay(followUpDate)) throw new Error('下次跟进日期须为有效日期（YYYY-MM-DD）');
      const liveState = liveW?.current.state ?? w.state;
      const liveSession = liveW?.current.session ?? w.session;
      const liveCanReadCustomers = liveSession.hasPermission('relations:read');
      const liveCanReadSuppliers = liveSession.hasPermission('suppliers:read');
      if (r) {
        if (!liveCanReadCustomers) throw new Error('需要业务伙伴查看权限才能编辑线索');
        const liveHidden = liveState ? collectHiddenTextTokens(liveState, { canReadCustomers: liveCanReadCustomers, canReadSuppliers: liveCanReadSuppliers }, hiddenSideContactData(liveState, liveCanReadCustomers, liveCanReadSuppliers).hiddenTerms) : [];
        const liveLead = liveState?.market?.leads?.find(x => x.id === r.id) ?? r;
        if (leadRecordContainsHidden(liveLead, liveHidden)) throw new Error('当前账号无权查看该线索包含的保密信息，暂不可编辑');
      }
      if (pickedCustomerId && pickedCustomerId !== (r?.customerId || '') && liveState) {
        if ((liveState.market?.relations || []).some(rel => rel.customerId === pickedCustomerId && rel.status === 'archived')) {
          throw new Error('所选客户已停用，不能关联到线索');
        }
        const held = relationHoldReason(liveState, { customerId: pickedCustomerId }, !liveCanReadCustomers);
        if (held) throw new Error(held);
      }
      return runCommand({
        type: source === 'show' ? 'market.showLead.save' : 'market.lead.save',
        payload: {
          id: r?.id,
          input: {
            name: marketText(v, 'name'), company: marketText(v, 'company'), email: marketText(v, 'email'), phone: marketText(v, 'phone'),
            demand: marketText(v, 'demand'), customerId: pickedCustomerId, followUpDate,
            estimatedValue, actualValue: r?.actualValue || '0', currency: marketText(v, 'currency'),
            note: marketText(v, 'note'), source, parentId, fileIds: r?.fileIds || [],
          },
        },
      }, snap);
    },
  };
}

function LeadList({ source, parentId, onBack }: { source: 'campaign' | 'show'; parentId: string; onBack: () => void }) {
  const w = useMarket(), [editor, setEditor] = useRouteDraft<ModuleEditorSpec | null>(null), [dialog, setDialog] = useRouteDraft<{ kind: 'progress' | 'convert'; spec: ModuleEditorSpec } | null>(null);
  const liveW = React.useRef(w);
  React.useLayoutEffect(() => { liveW.current = w; }, [w]);
  const scopeKey = `${w.session.sessionKey ?? w.session.user?.id ?? ''}\0${w.workspace?.id ?? ''}`;
  const revLock = useRevisionLock(scopeKey, validRevision(w.workspace?.revision), () => { setEditor(null); setDialog(null); }, w.getLiveRevision);
  const leadWritePerm = source === 'show' ? 'seasons:write' : 'marketing:write';
  const runCommand = async (c: Parameters<typeof w.command>[0], snap: LockSnapshot) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前账号或公司已变化，请重新打开操作');
    if (c.type === 'market.lead.convertToCrm') {
      if (!liveW.current.session.hasPermission('relations:write') || !liveW.current.session.hasPermission('marketing:write')) throw new Error('当前账号没有转入 CRM 权限');
    } else if (!liveW.current.session.hasPermission(leadWritePerm)) {
      throw new Error('当前账号没有线索写权限');
    }
    try {
      const receipt = snap.expectedRevision !== undefined
        ? await liveW.current.command(c, { expectedRevision: snap.expectedRevision })
        : await liveW.current.command(c);
      revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      revLock.refreshOnConflict(snap, err);
      throw err;
    }
  };
  const can = w.session.hasPermission(leadWritePerm), canCrm = w.session.hasPermission('relations:write'), canMarketing = w.session.hasPermission('marketing:write'), canReadCustomers = w.session.hasPermission('relations:read'), canReadSuppliers = w.session.hasPermission('suppliers:read');
  const leadHiddenNames = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskLeadText = React.useCallback(
    (raw?: string | null) => (raw && leadHiddenNames.length ? replaceHiddenCounterpartyNames(raw, leadHiddenNames) : (raw || '')),
    [leadHiddenNames],
  );
  const stripLeadSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, leadHiddenNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [leadHiddenNames, canReadCustomers, canReadSuppliers],
  );
  const leadContainsHidden = React.useCallback(
    (r: MarketLead) => leadRecordContainsHidden(r, leadHiddenNames),
    [leadHiddenNames],
  );
  const canOpenView = (view: View) => !w.session.canAccessView || w.session.canAccessView(view);
  const prevLeadCanReadCustomersRef = React.useRef(canReadCustomers);
  React.useEffect(() => {
    const had = prevLeadCanReadCustomersRef.current;
    prevLeadCanReadCustomersRef.current = canReadCustomers;
    if (!w.saving) {
      if (!can) setEditor(null);
      if (had && !canReadCustomers) { setEditor(null); if (dialog?.kind === 'convert') setDialog(null); }
      if (dialog?.kind === 'progress' && !can) setDialog(null);
      if (dialog?.kind === 'convert' && (!canCrm || !canMarketing)) setDialog(null);
    }
  }, [can, canCrm, canMarketing, canReadCustomers, dialog?.kind, w.saving, setEditor, setDialog]);
  const locked = w.saving || !!w.pending || !!w.pendingCreate || !w.state || w.loading;
  const manageable = w.workspace?.access?.manageableCustomerIds;
  const leadCustomerOutOfScope = (r: MarketLead) => Boolean(manageable && r.customerId && !manageable.includes(r.customerId));
  const leadWriteOutOfScope = (r: MarketLead) => leadCustomerOutOfScope(r) && !r.ownerId;
  const day = marketBusinessDate(businessNow()), rows = w.market.leads.filter(l => l.source === source && l.parentId === parentId).sort((a, b) => Number(leadOverdue(b, day)) - Number(leadOverdue(a, day)) || a.followUpDate.localeCompare(b.followUpDate));
  const parent = source === 'campaign' ? w.market.campaigns.find(x => x.id === parentId) : w.market.shows.find(x => x.id === parentId);
  const convert = (r: MarketLead): ModuleEditorSpec => {
    const canReadCustomers = w.session.hasPermission('relations:read');
    const manageable = w.workspace?.access?.manageableCustomerIds;
    const archivedIds = new Set((w.state?.market?.relations || []).filter(rel => rel.status === 'archived' && rel.customerId).map(rel => rel.customerId));
    const visibleCustomers = canReadCustomers ? (w.state?.customers || []) : [];
    const activeCusts = visibleCustomers.filter(c => !archivedIds.has(c.id) && !(w.state && relationHoldReason(w.state, { customerId: c.id })) && (!manageable || manageable.includes(c.id)));
    const same = activeCusts.find(c => c.name.trim().toLowerCase() === r.company.trim().toLowerCase());
    const archivedSame = !same ? visibleCustomers.find(c => archivedIds.has(c.id) && (!manageable || manageable.includes(c.id)) && c.name.trim().toLowerCase() === r.company.trim().toLowerCase()) : undefined;
    const heldSame = !same && !archivedSame ? visibleCustomers.find(c => Boolean(w.state && relationHoldReason(w.state, { customerId: c.id })) && (!manageable || manageable.includes(c.id)) && c.name.trim().toLowerCase() === r.company.trim().toLowerCase()) : undefined;
    const archivedLinked = Boolean(r.customerId && archivedIds.has(r.customerId));
    const heldLinked = r.customerId && w.state ? relationHoldReason(w.state, { customerId: r.customerId }, !canReadCustomers) : '';
    const initialCustomerId = canReadCustomers
      ? ((r.customerId && activeCusts.some(c => c.id === r.customerId)) ? r.customerId : (same?.id || ''))
      : (r.customerId && !archivedLinked && !heldLinked ? r.customerId : '');
    const convertCustomerOptions = canReadCustomers
      ? [...(same ? [] : [{ value: '', label: ui`新建客户：${r.company}`, preserveLabel: true }]), ...activeCusts.map(c => ({ value: c.id, label: c.name, preserveLabel: true }))]
      : [{ value: '', label: ui`新建客户：${r.company}`, preserveLabel: true }, ...(r.customerId && !archivedLinked && !heldLinked ? [{ value: r.customerId, label: uiText('已隐藏'), preserveLabel: true }] : [])];
    const convertIssue = (v: Parameters<NonNullable<ModuleEditorSpec['issue']>>[0]) => {
      const picked = marketText(v, 'customerId').trim();
      const liveState = liveW.current.state ?? w.state;
      const liveCanRead = liveW.current.session.hasPermission('relations:read');
      const liveManageable = liveW.current.workspace?.access?.manageableCustomerIds;
      if (picked && liveState) {
        if ((liveState.market?.relations || []).some(rel => rel.customerId === picked && rel.status === 'archived')) {
          return '所选客户已停用，请先在关系档案恢复该客户或改选其他在用客户';
        }
        const held = relationHoldReason(liveState, { customerId: picked }, !liveCanRead);
        if (held) return held;
      }
      if (!picked && liveState) {
        const liveArchivedIds = new Set((liveState.market?.relations || []).filter(rel => rel.status === 'archived' && rel.customerId).map(rel => rel.customerId));
        if (liveCanRead) {
          const liveVisible = liveState.customers || [];
          const liveSameActive = liveVisible.find(c => !liveArchivedIds.has(c.id) && !relationHoldReason(liveState, { customerId: c.id }) && (!liveManageable || liveManageable.includes(c.id)) && c.name.trim().toLowerCase() === r.company.trim().toLowerCase());
          if (!liveSameActive) {
            const liveArchivedSame = liveVisible.find(c => liveArchivedIds.has(c.id) && (!liveManageable || liveManageable.includes(c.id)) && c.name.trim().toLowerCase() === r.company.trim().toLowerCase());
            if (liveArchivedSame) return `已有同名已停用客户「${liveArchivedSame.name}」，请先在关系档案恢复该客户或改选其他在用客户`;
            const liveHeldSame = liveVisible.find(c => Boolean(relationHoldReason(liveState, { customerId: c.id })) && (!liveManageable || liveManageable.includes(c.id)) && c.name.trim().toLowerCase() === r.company.trim().toLowerCase());
            if (liveHeldSame) return relationHoldReason(liveState, { customerId: liveHeldSame.id }) || `已有同名已冻结客户「${liveHeldSame.name}」，请先解冻后再转入`;
          }
        }
        if (r.customerId && liveArchivedIds.has(r.customerId)) return '原关联客户已停用，请先编辑线索取消停用客户关联或改选其他在用客户';
        const liveHeldLinked = r.customerId ? relationHoldReason(liveState, { customerId: r.customerId }, !liveCanRead) : '';
        if (liveHeldLinked) return liveHeldLinked;
      }
      return '';
    };
    const snap = revLock.capture();
    const safeCompany = canReadCustomers && !textContainsHidden(r.company, leadHiddenNames) ? r.company : '';
    const safeParentName = parent?.name && !textContainsHidden(parent.name, leadHiddenNames) ? parent.name : '';
    const defaultOppTitle = safeCompany ? (safeParentName ? `${safeCompany} · ${safeParentName}` : safeCompany) : '';
    return {
      title: '转入 CRM · ' + (canReadCustomers ? maskLeadText(r.company) : uiText('已隐藏')),
      submitLabel: '转入 CRM',
      description: same ? '默认关联同名客户，不重复建档。' : '选择新建客户时按线索公司与联系人建立档案；不代表成交或收到货款。',
      initialValues: { customerId: initialCustomerId, withOpportunity: false, title: defaultOppTitle, domain: '', amount: r.estimatedValue, currency: r.currency, expectedDate: '' },
      fields: [
        marketField('customerId', '客户', { type: 'select', options: convertCustomerOptions }),
        marketField('withOpportunity', '同时建立商机', { type: 'checkbox' }),
        marketField('title', '商机名称'),
        marketField('domain', '业务板块', { type: 'select', options: [{ value: '', label: '请选择业务板块' }, { value: 'garment', label: '成衣' }, { value: 'fabric', label: '面料' }] }),
        marketField('amount', '预计金额'),
        marketField('currency', '币种', { type: 'choice', options: CURRENCIES, strict: true }),
        marketField('expectedDate', '预计成交日', { type: 'date' }),
      ],
      issue: convertIssue,
      submit: async v => {
        const liveState = liveW.current.state ?? w.state;
        const liveCanRead = liveW.current.session.hasPermission('relations:read');
        const liveCanReadSup = liveW.current.session.hasPermission('suppliers:read');
        if (!liveCanRead) throw new Error('需要业务伙伴查看权限才能将线索转入 CRM');
        const liveHidden = liveState ? collectHiddenTextTokens(liveState, { canReadCustomers: liveCanRead, canReadSuppliers: liveCanReadSup }, hiddenSideContactData(liveState, liveCanRead, liveCanReadSup).hiddenTerms) : [];
        const liveLead = liveState?.market?.leads?.find(x => x.id === r.id) ?? r;
        if (leadRecordContainsHidden(liveLead, liveHidden)) throw new Error('当前账号无权查看该线索包含的保密信息，暂不可转入 CRM');
        const block = convertIssue(v);
        if (block) throw new Error(block);
        if (v.withOpportunity && (!marketText(v, 'title').trim() || !['garment', 'fabric'].includes(marketText(v, 'domain')) || !marketText(v, 'expectedDate'))) throw new Error('请填写商机名称、业务板块与预计成交日');
        if (v.withOpportunity && !isCalendarDay(marketText(v, 'expectedDate').trim())) throw new Error('预计成交日须为有效日期（YYYY-MM-DD）');
        const oppAmount = v.withOpportunity ? validateMarketMoney2(marketText(v, 'amount'), '预计金额') : '';
        try {
          return await runCommand({
            type: 'market.lead.convertToCrm',
            payload: {
              id: r.id,
              customerId: marketText(v, 'customerId').trim() || undefined,
              opportunity: v.withOpportunity ? { title: marketText(v, 'title'), domain: marketText(v, 'domain') as 'garment' | 'fabric', amount: oppAmount, currency: marketText(v, 'currency'), expectedDate: marketText(v, 'expectedDate') } : null,
            },
          }, snap);
        } catch (err) {
          if (isMarketRevisionConflict(err)) {
            liveW.current.dismissError?.(err instanceof Error ? err.message : '');
            throw new Error('资料已刷新，请关闭后重新打开。');
          }
          throw err;
        }
      },
    };
  };
  const progress = (r: MarketLead): ModuleEditorSpec => {
    const today = marketBusinessDate(businessNow()), week = new Date(Date.parse(today + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
    const snap = revLock.capture();
    return {
      title: '记录线索进展',
      initialValues: { status: r.status, note: '', followUpDate: r.followUpDate && r.followUpDate >= today ? r.followUpDate : week },
      fields: [
        marketField('status', '状态', { type: 'select', options: marketOpts(source === 'show' ? ['New', 'Following', 'Lost'] : ['New', 'Contacted', 'Qualified', 'Lost']) }),
        marketField('note', '实际进展依据', { required: true, type: 'textarea' }),
        marketField('followUpDate', '下次跟进', { type: 'date' }),
      ],
      submit: v => {
        const status = marketText(v, 'status') as MarketLead['status'];
        const nextFollowUp = marketText(v, 'followUpDate').trim();
        if (status !== 'Lost' && nextFollowUp && !isCalendarDay(nextFollowUp)) throw new Error('下次跟进日期须为有效日期（YYYY-MM-DD）');
        return runCommand({ type: source === 'show' ? 'market.showLead.transition' : 'market.lead.transition', payload: { id: r.id, status, note: marketText(v, 'note'), ...(status === 'Lost' ? {} : { followUpDate: nextFollowUp }) } }, snap);
      },
    };
  };
  if (editor) return <MarketActionEditor spec={editor} onClose={() => setEditor(null)} />;
  if (!w.state) {
    return <MistPage>
      <BackLink onClick={onBack}>{uiText('返回')}{uiText(source === 'campaign' ? '营销活动' : '展会')}</BackLink>
      <PageHeader title={uiText('线索')} />
      {w.error ? <FailureNotice title="读取失败" detail={w.error} retry={() => void w.refresh()} retryLabel="重新读取" /> : <EmptyState title={uiText('正在读取记录')} compact />}
    </MistPage>;
  }
  return <>
    <ModuleWorkbench
      title={ui`${maskLeadText(parent?.name) || uiText('来源未找到')} · 线索`}
      detailDescription={r => <span>{canReadCustomers ? maskLeadText(r.name) : uiText('已隐藏')}</span>}
      tabs={<div className="mist-col" style={{ gap: 8 }}>
        <BackLink onClick={onBack}>{uiText("返回")}{uiText(source === 'campaign' ? '营销活动' : '展会')}</BackLink>
        {!parent && <Banner tone="warn" title={uiText("来源活动不存在")}>{uiText("请返回列表选择有效活动，不可在未知来源下新建线索。")}</Banner>}
        {!can && <Banner variant="status" tone="neutral" title={uiText("只读查看")}>{uiText("没有此来源的线索写权限。")}</Banner>}
      </div>}
      rows={rows}
      searchText={r => [canReadCustomers ? stripLeadSearch(r.name) : '', canReadCustomers ? stripLeadSearch(r.company) : '', canReadCustomers ? stripLeadSearch(r.email) : '', stripLeadSearch(r.demand), stripLeadSearch(r.note)].filter(Boolean).join(' ')}
      pageSize={20}
      headerActions={can && parent ? <Button variant="primary" icon={Plus} disabled={locked} onClick={() => setEditor(leadInput(w, runCommand, revLock.capture(), source, parentId, undefined, liveW))}>{uiText('新建')}</Button> : undefined}
      rowActions={can ? [{ label: '编辑', disabled: (r: MarketLead) => r.status === 'Converted' || leadWriteOutOfScope(r) || !canReadCustomers || leadContainsHidden(r), disabledReason: (r: MarketLead) => r.status === 'Converted' ? '已转 CRM，请从客户主线跟进' : !canReadCustomers ? '需要业务伙伴查看权限才能编辑线索' : leadContainsHidden(r) ? '当前账号无权查看该线索包含的保密信息，暂不可编辑' : leadWriteOutOfScope(r) ? '线索关联客户不在当前可维护范围内' : undefined, run: (r: MarketLead) => { setEditor(leadInput(w, runCommand, revLock.capture(), source, parentId, r, liveW)); } }] : []}
      columns={[
        { key: 'name', header: '联系人', width: 'minmax(180px,1fr)', render: r => <ObjectCell name={canReadCustomers ? maskLeadText(r.name) : uiText('已隐藏')} meta={canReadCustomers ? maskLeadText(r.company) : uiText('已隐藏')} /> },
        { key: 'demand', header: '需求', width: 'minmax(150px,1fr)', render: r => <span>{maskLeadText(r.demand)}</span> },
        { key: 'follow', header: '下次跟进', width: '120px', sortValue: r => r.followUpDate, render: r => <span className={leadOverdue(r, day) ? 'mist-tone-bad' : ''}>{r.followUpDate || uiText('未计划')}{leadOverdue(r, day) ? ` · ${uiText('逾期')}` : ''}</span> },
        { key: 'status', header: '状态', width: '100px', render: r => marketStatus(r.status) },
      ]}
      exportRows={filtered => marketCsv('线索', ['联系人', '公司', '邮箱', '电话', '需求', '状态', '预计金额', '实际金额', '币种'], filtered.map(r => [canReadCustomers ? maskLeadText(r.name) : uiText('已隐藏'), canReadCustomers ? maskLeadText(r.company) : uiText('已隐藏'), canReadCustomers ? maskLeadText(r.email) : uiText('已隐藏'), canReadCustomers ? r.phone : uiText('已隐藏'), maskLeadText(r.demand), marketLabel(r.status), r.estimatedValue, r.actualValue, r.currency]))}
      detailSurface="sections"
      detail={r => <>
        <MarketDetailCard>
          <KeyValue items={[
            { label: '公司', value: canReadCustomers ? maskLeadText(r.company) : uiText('已隐藏') },
            { label: '来源活动', value: maskLeadText(parent?.name) || uiText('来源未找到') },
            { label: '邮箱 / 电话', value: canReadCustomers ? ([maskLeadText(r.email), r.phone].filter(Boolean).join(' / ') || uiText('未填写')) : ((r.email || r.phone) ? uiText('已隐藏') : uiText('未填写')) },
            { label: '需求', value: maskLeadText(r.demand) },
            { label: '预计金额', value: r.currency + ' ' + r.estimatedValue },
            { label: '录入说明', value: maskLeadText(r.note) || uiText('未填写') },
            ...(r.followUps?.length ? [{ label: '跟进记录', value: <div className="mist-col" style={{ gap: 2 }} data-lead-followups>{r.followUps.map((f, i) => <span key={i}>{f.actor} · {businessWhen(f.at)} · {uiText(marketLabel(f.status))}{f.note ? ' · ' + maskLeadText(f.note) : ''}</span>)}</div> }] : []),
          ]} />
          <ActionBar busy={w.saving || !!w.pending || !!w.pendingCreate} actions={[
            { label: '记录进展', onClick: () => setDialog({ kind: 'progress', spec: progress(r) }), reason: !can ? '没有线索写权限' : r.status === 'Converted' ? '已转 CRM，请从客户主线跟进' : leadWriteOutOfScope(r) ? '线索关联客户不在当前可维护范围内' : false },
            { label: '转入 CRM', onClick: () => setDialog({ kind: 'convert', spec: convert(r) }), reason: !canCrm ? '需要客户关系写权限' : !canMarketing ? '需要营销写权限' : !canReadCustomers ? '需要业务伙伴查看权限才能将线索转入 CRM' : leadContainsHidden(r) ? '当前账号无权查看该线索包含的保密信息，暂不可转入 CRM' : r.status === 'Converted' ? '已转 CRM，无需重复转入' : r.status === 'Lost' ? '请先恢复联系，再转入 CRM' : leadCustomerOutOfScope(r) ? '线索关联客户不在当前可维护范围内' : false },
            ...(r.customerId ? [...(canOpenView(View.CRM) ? [{ label: '客户业务 · 商机', onClick: () => w.go('crm', r.customerId, { customerId: r.customerId, section: 'opportunities' }) }] : []), { label: '从客户发起开发', onClick: () => w.go('development/new', undefined, { customerId: r.customerId }), reason: !w.session.hasPermission('products:write') || !canOpenView(View.Development) ? '需要开发写权限' : leadCustomerOutOfScope(r) ? '所选客户不在当前可维护范围内' : (w.session.hasPermission('relations:read') ? !activeCustomers(w.state).some(c => c.id === r.customerId) : (w.state?.market?.relations || []).some(rel => rel.customerId === r.customerId && rel.status === 'archived')) ? '客户已停用，请先在关系档案恢复后再新建开发案' : (false as const) }] : [{ label: '从客户发起开发', onClick: () => {}, reason: '请先转入 CRM，确定客户后再发起开发' }]),
          ]} />
        </MarketDetailCard>
        <MarketAttachments kind={source === 'show' ? 'showLead' : 'lead'} row={r} locked={!can || r.status === 'Converted' || leadWriteOutOfScope(r)} />
        <MarketHistory id={r.id} />
      </>}
    />
    <ModuleEditorDialog spec={dialog?.spec ?? null} onClose={() => setDialog(null)} /></>;
}

function LookbookActions({ row, can }: { row: MarketLookbook; can: boolean }) {
  const w = useMarket(), op = useMarketOperation(), scope = useRouteScope(), docs = row.documents || [], latest = docs.at(-1);
  const liveW = React.useRef(w);
  React.useLayoutEffect(() => { liveW.current = w; }, [w]);
  const actionLockRef = React.useRef(false);
  const [localBusy, setLocalBusy] = React.useState(false);
  const scopeKey = `${w.session.sessionKey ?? w.session.user?.id ?? ''}\0${w.workspace?.id ?? ''}`;
  const revLock = useRevisionLock(scopeKey, validRevision(w.workspace?.revision), () => { actionLockRef.current = false; setLocalBusy(false); }, w.getLiveRevision);
  const current = row.status !== 'Draft' ? docs.find(doc => doc.id === row.currentDocumentId) : undefined;
  const currentFile = current && w.state?.files.find(f => f.id === current.fileId), file = currentFile || (latest && w.state?.files.find(f => f.id === latest.fileId));
  const canReadCustomers = w.session.hasPermission('relations:read');
  const canReadSuppliers = w.session.hasPermission('suppliers:read');
  const hiddenLookbookNames = React.useMemo(
    () => collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskLookbookText = (raw?: string | null) => (raw ? replaceHiddenCounterpartyNames(raw, hiddenLookbookNames) : '');
  const customerLookbookBlocked = !canReadCustomers && Boolean(row.customerId);
  const customer = canReadCustomers ? w.state?.customers.find(c => c.id === row.customerId) : undefined;
  const contact = canReadCustomers ? w.state?.contacts.find(c => c.customerId === row.customerId && c.email) : undefined;
  const prepared = row.status === 'Prepared';
  const canOpenEmails = !w.session.canAccessView || w.session.canAccessView(View.Emails);
  return <>{op.error && <FailureNotice title={'操作未完成'} detail={op.error} />}<ActionBar busy={localBusy || op.busy || w.saving || !!w.pending || !!w.pendingCreate} actions={[
    { label: latest ? '重新生成 PDF' : '生成画册 PDF', icon: FileText, primary: !currentFile, sensitive: true, onClick: () => {
      if (actionLockRef.current || customerLookbookBlocked) return;
      const snap = revLock.capture();
      actionLockRef.current = true; setLocalBusy(true);
      void (async () => {
        try {
          await op.execute(async () => {
            if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前账号或公司已变化，请重新打开操作');
            if (!liveW.current.session.hasPermission('marketing:write')) throw new Error('当前账号没有营销写权限');
            if (Boolean(row.customerId) && !liveW.current.session.hasPermission('relations:read')) throw new Error('需要业务伙伴查看权限才能处理客户画册 PDF');
            try {
              const r = snap.expectedRevision !== undefined
                ? await liveW.current.run({ type: 'market.lookbook.document', payload: { id: row.id } }, { expectedRevision: snap.expectedRevision })
                : await liveW.current.run({ type: 'market.lookbook.document', payload: { id: row.id } });
              revLock.recordReceipt(snap.expectedRevision, r, snap.scope, snap.epoch);
              if (!scope.isCurrent() || !revLock.isCurrent(snap.scope, snap.epoch)) return;
              if (typeof r.result.fileId === 'string') await liveW.current.downloadFile({ id: r.result.fileId, name: `${maskLookbookText(row.name)}.pdf`, mimeType: 'application/pdf', size: 0, storageKey: '', createdAt: '' });
            } catch (err) {
              revLock.refreshOnConflict(snap, err);
              throw err;
            }
          });
        } finally {
          if (revLock.isCurrent(snap.scope, snap.epoch)) { actionLockRef.current = false; setLocalBusy(false); }
        }
      })();
    }, reason: !can ? '需要营销写权限' : customerLookbookBlocked ? '需要业务伙伴查看权限才能处理客户画册 PDF' : !prepared ? '请先准备画册' : false },
    { label: currentFile ? '下载 PDF' : '下载历史 PDF', icon: Download, onClick: () => { if (file && !customerLookbookBlocked) void op.execute(() => w.downloadFile({ ...file, name: `${maskLookbookText(row.name)}.pdf` })); }, hidden: !file || customerLookbookBlocked },
    { label: '用邮箱发送', icon: Send, primary: !!currentFile, sensitive: false, onClick: () => { if (!current || !currentFile || customerLookbookBlocked) return; setComposeIntent({ to: contact?.email || '', subject: `${maskLookbookText(row.name)}${customer ? ' · ' + customer.name : ''}`, fileIds: [current.fileId], links: customer ? [{ kind: 'customer', id: customer.id }] : [] }, composeIntentScope(w.session, w.workspace?.id)); w.go('emails'); }, reason: customerLookbookBlocked ? '需要业务伙伴查看权限才能发送客户画册' : row.status === 'Draft' ? '请先准备画册' : !currentFile ? '请先生成本版画册 PDF' : !w.session.hasPermission('emails:write') || !canOpenEmails ? '需要邮件权限' : false },
  ]} /></>;
}

export function MarketingPage() {
  useInterfaceLanguage();
  const w = useMarket(), tab = w.route.section === 'lookbooks' ? 'lookbooks' : w.route.section === 'leads' ? 'leads' : 'campaigns', leadParent = w.route.section?.startsWith('campaign-leads:') ? w.route.section.slice('campaign-leads:'.length) : null;
  const liveW = React.useRef(w);
  React.useLayoutEffect(() => { liveW.current = w; }, [w]);
  const [editor, setEditor] = useRouteDraft<ModuleEditorSpec | null>(null);
  const [archiveDialog, setArchiveDialog] = useRouteDraft<ModuleEditorSpec | null>(null);
  const scopeKey = `${w.session.sessionKey ?? w.session.user?.id ?? ''}\0${w.workspace?.id ?? ''}`;
  const revLock = useRevisionLock(scopeKey, validRevision(w.workspace?.revision), () => { setEditor(null); setArchiveDialog(null); }, w.getLiveRevision);
  const runCommand = async (c: Parameters<typeof w.command>[0], snap: LockSnapshot) => {
    if (!revLock.isCurrent(snap.scope, snap.epoch)) throw new Error('当前账号或公司已变化，请重新打开操作');
    if (!liveW.current.session.hasPermission('marketing:write')) throw new Error('当前账号没有营销写权限');
    try {
      const receipt = snap.expectedRevision !== undefined
        ? await liveW.current.command(c, { expectedRevision: snap.expectedRevision })
        : await liveW.current.command(c);
      revLock.recordReceipt(snap.expectedRevision, receipt, snap.scope, snap.epoch);
      return receipt;
    } catch (err) {
      revLock.refreshOnConflict(snap, err);
      throw err;
    }
  };
  const can = w.session.hasPermission('marketing:write');
  const canReadCustomers = w.session.hasPermission('relations:read');
  const canReadSuppliers = w.session.hasPermission('suppliers:read');
  const mktHiddenNames = React.useMemo(
    () => (w.state ? collectHiddenTextTokens(w.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(w.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [w.state, canReadCustomers, canReadSuppliers],
  );
  const maskMktText = React.useCallback(
    (raw?: string | null) => (raw && mktHiddenNames.length ? replaceHiddenCounterpartyNames(raw, mktHiddenNames) : (raw || '')),
    [mktHiddenNames],
  );
  const stripMktSearch = React.useCallback(
    (raw?: string | null) => stripHiddenCounterpartyNames(raw, mktHiddenNames, { stripPlaceholders: !canReadCustomers || !canReadSuppliers }),
    [mktHiddenNames, canReadCustomers, canReadSuppliers],
  );
  const prevCanReadCustomersRef = React.useRef(canReadCustomers);
  React.useEffect(() => {
    const had = prevCanReadCustomersRef.current;
    prevCanReadCustomersRef.current = canReadCustomers;
    if (had && !canReadCustomers && !w.saving) {
      setEditor(null);
    }
  }, [canReadCustomers, w.saving, setEditor]);
  const displayLookbookCustomer = (customerId?: string) => {
    if (!customerId) return uiText('通用资料');
    if (!canReadCustomers) return uiText('已隐藏');
    return w.state?.customers.find(c => c.id === customerId)?.name || uiText('通用资料');
  };
  const maskCustomerCode = (code?: string) => canReadCustomers ? (code || '') : (code ? uiText('已隐藏') : '');
  const canOpenSeasons = !w.session.canAccessView || w.session.canAccessView(View.Seasons);
  React.useEffect(() => {
    if (!can && !w.saving) { setEditor(null); setArchiveDialog(null); }
  }, [can, w.saving, setEditor, setArchiveDialog]);
  const locked = w.saving || !!w.pending || !!w.pendingCreate || !w.state || w.loading;
  const productOptions = (selectedId?: string) => [
    { value: '', label: '未选择' },
    ...w.market.products
      .filter(p => p.status === 'active' || (!!selectedId && p.id === selectedId))
      .map(p => ({ value: p.id, label: `${p.sku} ${maskMktText(p.name)}${p.status === 'archived' ? uiText('（已归档）') : ''}`, preserveLabel: true })),
  ];
  const campaignContainsHidden = (r: MarketCampaign, hiddenNames = mktHiddenNames) =>
    [r.name, r.target, r.note].some(val => textContainsHidden(val, hiddenNames));
  const lookbookContainsHidden = (r: MarketLookbook, hiddenNames = mktHiddenNames) =>
    [r.name, r.note].some(val => textContainsHidden(val, hiddenNames));
  const campaignInput = (r?: MarketCampaign): ModuleEditorSpec => { const snap = revLock.capture(); return {
    title: r ? '编辑营销活动' : '创建营销活动',
    sections: [
      { id: 'purpose', label: '活动目标与来源', fields: ['name', 'type', 'seasonId', 'showId', 'target', 'owner'] },
      { id: 'budget', label: '期间与预算', fields: ['startDate', 'endDate', 'budget', 'actualCost', 'currency'] },
      { id: 'products', label: '产品与说明', fields: ['productId', 'note'] },
    ],
    initialValues: r ? { ...marketFormValues(r), productId: r.productIds[0] || '' } : { name: '', type: '产品画册', seasonId: '', showId: '', startDate: '', endDate: '', target: '', budget: '0', actualCost: '0', currency: preferredMarketCurrency(w.state), owner: w.state?.settings.profileName || '', productId: '', note: '' },
    fields: [
      marketField('name', '活动名称', { required: true }),
      marketField('type', '活动类型', { required: true, type: 'choice', options: CAMPAIGN_TYPES }),
      marketField('seasonId', '关联季节', { type: 'select', options: [{ value: '', label: '未关联' }, ...w.market.seasons.map(s => ({ value: s.id, label: s.code + ' ' + maskMktText(s.name), preserveLabel: true }))] }),
      marketField('showId', '关联展会', { type: 'select', options: [{ value: '', label: '未关联' }, ...w.market.shows.map(s => ({ value: s.id, label: maskMktText(s.name), preserveLabel: true }))] }),
      marketField('startDate', '开始日期', { type: 'date', required: true }),
      marketField('endDate', '结束日期', { type: 'date', required: true }),
      marketField('target', '目标客户群', { required: true }),
      marketField('budget', '预算金额', { required: true }),
      marketField('actualCost', '实际费用', { required: true }),
      marketField('currency', '币种', { required: true, type: 'choice', options: CURRENCIES, strict: true }),
      marketField('owner', '负责人', { required: true }),
      marketField('productId', '主推产品', { type: 'select', optionsOf: () => productOptions(r?.productIds[0]) }),
      marketField('note', '活动说明', { type: 'textarea' }),
    ],
    submit: v => {
      if (r) {
        const liveState = liveW.current.state ?? w.state;
        const liveCampCanReadCust = liveW.current.session.hasPermission('relations:read');
        const liveCampCanReadSup = liveW.current.session.hasPermission('suppliers:read');
        const liveHidden = liveState ? collectHiddenTextTokens(liveState, {
          canReadCustomers: liveCampCanReadCust,
          canReadSuppliers: liveCampCanReadSup,
        }, hiddenSideContactData(liveState, liveCampCanReadCust, liveCampCanReadSup).hiddenTerms) : mktHiddenNames;
        const liveCamp = liveState?.market?.campaigns?.find(x => x.id === r.id) ?? r;
        if (campaignContainsHidden(liveCamp, liveHidden)) {
          throw new Error('当前账号无权查看该活动包含的保密信息，暂不可编辑');
        }
      }
      const startDate = marketText(v, 'startDate').trim();
      const endDate = marketText(v, 'endDate').trim();
      if (!isCalendarDay(startDate)) throw new Error('开始日期须为有效日期（YYYY-MM-DD）');
      if (!isCalendarDay(endDate)) throw new Error('结束日期须为有效日期（YYYY-MM-DD）');
      if (startDate > endDate) throw new Error('开始日期不能晚于结束日期');
      const budget = validateMarketMoney2(marketText(v, 'budget'), '预算金额');
      const actualCost = validateMarketMoney2(marketText(v, 'actualCost'), '实际费用');
      return runCommand({
        type: 'market.campaign.save',
        payload: {
          id: r?.id,
          input: {
            name: marketText(v, 'name'), type: marketText(v, 'type'), seasonId: marketText(v, 'seasonId'), showId: marketText(v, 'showId'),
            startDate, endDate, target: marketText(v, 'target'),
            budget, actualCost, currency: marketText(v, 'currency'),
            owner: marketText(v, 'owner'), productIds: [...new Set([...(marketText(v, 'productId') ? [marketText(v, 'productId')] : []), ...(r?.productIds.slice(1) || [])])],
            note: marketText(v, 'note'), fileIds: r?.fileIds || [],
          },
        },
      }, snap);
    },
  }; };
  const lookbookCustomerProblem = (customerId: string, liveState?: typeof w.state, liveCanRead = canReadCustomers): string => {
    if (!customerId || !liveState) return '';
    if ((liveState.market?.relations || []).some(rel => rel.customerId === customerId && rel.status === 'archived')) {
      return '所选客户已停用，不能关联或准备画册';
    }
    const held = relationHoldReason(liveState, { customerId }, !liveCanRead);
    if (held) return held;
    if (liveCanRead && !(liveState.customers || []).some(c => c.id === customerId)) {
      return '所选客户已不可用';
    }
    return '';
  };
  const lookbookInput = (r?: MarketLookbook): ModuleEditorSpec => {
    const snap = revLock.capture();
    const lookbookCustomerOptions = () => {
      const liveState = liveW.current.state;
      const liveCanRead = liveW.current.session.hasPermission('relations:read');
      const archivedIds = new Set((liveState?.market?.relations || []).filter(rel => rel.status === 'archived' && rel.customerId).map(rel => rel.customerId));
      const manageableIds = liveW.current.workspace?.access?.manageableCustomerIds;
      const allowedCustomerIds = Array.isArray(manageableIds) ? (() => {
        const ids = new Set(manageableIds);
        for (const o of liveState?.crm?.opportunities || []) if (o.customerId) ids.add(o.customerId);
        for (const o of liveState?.orders || []) if ((!o.governance || o.governance.status === 'approved') && o.customerId) ids.add(o.customerId);
        for (const q of liveState?.market?.quotations || []) if (q.approval?.status === 'approved' && q.customerId) ids.add(q.customerId);
        return ids;
      })() : null;
      const rawActiveCusts = (liveState?.customers || []).filter(c =>
        c.id === r?.customerId
        || (!archivedIds.has(c.id) && !(liveState && relationHoldReason(liveState, { customerId: c.id }, !liveCanRead)) && (!allowedCustomerIds || allowedCustomerIds.has(c.id))),
      );
      const liveCusts = liveCanRead ? rawActiveCusts : rawActiveCusts.filter(c => c.id === r?.customerId);
      return [{ value: '', label: '通用资料' }, ...liveCusts.map(c => ({ value: c.id, label: liveCanRead ? c.name : uiText('已隐藏'), preserveLabel: true }))];
    };
    return {
    title: r ? '编辑画册' : '创建画册',
    initialValues: r ? { ...marketFormValues(r), productId: r.productIds[0] || '' } : { name: '', customerId: '', productId: '', note: '' },
    fields: [
      marketField('name', '画册名称', { required: true }),
      marketField('customerId', '目标客户', { type: 'select', optionsOf: lookbookCustomerOptions }),
      marketField('productId', '产品', { type: 'select', optionsOf: () => productOptions(r?.productIds[0]), required: true }),
      marketField('note', '介绍与说明', { type: 'textarea' }),
    ],
    submit: v => {
      const pickedCustomerId = marketText(v, 'customerId').trim();
      const liveState = liveW.current.state;
      const liveCanRead = liveW.current.session.hasPermission('relations:read');
      const liveCanReadSup = liveW.current.session.hasPermission('suppliers:read');
      if (r) {
        const liveHidden = liveState ? collectHiddenTextTokens(liveState, { canReadCustomers: liveCanRead, canReadSuppliers: liveCanReadSup }, hiddenSideContactData(liveState, liveCanRead, liveCanReadSup).hiddenTerms) : mktHiddenNames;
        const liveLb = liveState?.market?.lookbooks?.find(x => x.id === r.id) ?? r;
        if (lookbookContainsHidden(liveLb, liveHidden)) {
          throw new Error('当前账号无权查看该画册包含的保密信息，暂不可编辑');
        }
      }
      if (pickedCustomerId && pickedCustomerId !== (r?.customerId || '') && liveState) {
        const custErr = lookbookCustomerProblem(pickedCustomerId, liveState, liveCanRead);
        if (custErr) throw new Error(custErr);
      }
      return runCommand({
        type: 'market.lookbook.save',
        payload: {
          id: r?.id,
          input: {
            name: marketText(v, 'name'), customerId: pickedCustomerId,
            productIds: [...new Set([...(marketText(v, 'productId') ? [marketText(v, 'productId')] : []), ...(r?.productIds.slice(1) || [])])],
            note: marketText(v, 'note'), fileIds: r?.fileIds || [],
          },
        },
      }, snap);
    },
  }; };
  if (editor) return <MarketActionEditor spec={editor} onClose={() => setEditor(null)} />;
  if (leadParent && w.state) return <LeadList key={leadParent} source="campaign" parentId={leadParent} onBack={() => w.go('marketing', leadParent, { section: 'campaigns' })} />;
  const tabs = <Tabs<'campaigns' | 'lookbooks' | 'leads'> value={tab} onChange={value => w.go('marketing', undefined, { section: value })} options={[{ value: 'campaigns', label: '营销活动', count: w.state ? w.market.campaigns.length : undefined }, { value: 'leads', label: '全部线索', count: w.state ? w.market.leads.filter(l => l.status !== 'Converted' && l.status !== 'Lost').length || undefined : undefined }, { value: 'lookbooks', label: '产品画册', count: w.state ? w.market.lookbooks.length : undefined }]} />;
  if (!w.state) return <MistPage>
    <PageHeader eyebrow={uiText('客户与市场 · 营销')} title={uiText('营销推广')} />
    {tabs}
    {w.error && <FailureNotice title="数据未加载" detail={w.error} retry={() => void w.refresh()} />}
    {w.loading && <div className="mist-col" style={{ gap: 12, padding: '16px 0', maxWidth: 680 }} role="status" aria-busy="true" aria-label={uiText('正在加载…')}><Skeleton height={18} width="36%" /><Skeleton height={12} /><Skeleton height={12} width="72%" /></div>}
  </MistPage>;
  if (tab === 'leads') return <MistPage><PageHeader eyebrow={uiText('客户与市场 · 线索')} title={uiText('营销推广')} />{tabs}<LeadPool state={w.state} today={marketBusinessDate(businessNow())} scopeKey={w.workspace?.id ?? ''} canReadCustomers={canReadCustomers} canReadSuppliers={canReadSuppliers} onOpen={l => l.source === 'campaign' ? w.go('marketing', undefined, { section: 'campaign-leads:' + l.parentId }) : canOpenSeasons ? w.go('seasons', l.parentId, { section: 'shows' }) : undefined} /></MistPage>;
  if (tab === 'lookbooks') return <><ModuleWorkbench
    title="营销推广"
    eyebrow={uiText("客户与市场 · 产品画册")}
    detailDescription={r => <span>{maskMktText(r.name)}</span>}
    tabs={tabs}
    rows={w.market.lookbooks}
    searchText={r => [stripMktSearch(r.name), canReadCustomers ? stripMktSearch(w.state?.customers.find(c => c.id === r.customerId)?.name || '') : '', stripMktSearch(r.note)].filter(Boolean).join(' ')}
    pageSize={20}
    preview
    headerActions={can ? <Button variant="primary" icon={Plus} disabled={locked} onClick={() => setEditor(lookbookInput())}>{uiText('新建')}</Button> : undefined}
    columns={[
      { key: 'name', header: '画册', width: 'minmax(170px,1fr)', sortValue: r => maskMktText(r.name), render: r => <ObjectCell name={maskMktText(r.name)} meta={ui`${r.productIds.length} 个产品`} /> },
      { key: 'customer', header: '目标客户', width: '140px', render: r => <span>{displayLookbookCustomer(r.customerId)}</span> },
      { key: 'status', header: '状态', width: '120px', render: r => marketStatus(r.status) },
    ]}
    rowActions={[
      ...(can ? [
        { label: '编辑', disabled: (r: MarketLookbook) => r.status !== 'Draft' || lookbookContainsHidden(r), disabledReason: (r: MarketLookbook) => r.status !== 'Draft' ? '仅草稿可编辑' : lookbookContainsHidden(r) ? '当前账号无权查看该画册包含的保密信息，暂不可编辑' : undefined, run: (r: MarketLookbook) => { setEditor(lookbookInput(r)); } },
        { label: '准备资料', sensitive: true, disabled: (r: MarketLookbook) => r.status !== 'Draft' || !r.productIds.length || r.productIds.some(id => { const p = w.market.products.find(x => x.id === id); return !p || p.status !== 'active'; }) || Boolean(lookbookCustomerProblem(r.customerId, w.state, canReadCustomers)), disabledReason: (r: MarketLookbook) => r.status !== 'Draft' ? '仅草稿可准备资料' : !r.productIds.length ? '准备画册至少选择一个产品' : r.productIds.some(id => { const p = w.market.products.find(x => x.id === id); return !p || p.status !== 'active'; }) ? '画册包含已归档或不存在的产品，请先编辑移除' : lookbookCustomerProblem(r.customerId, w.state, canReadCustomers) || undefined, run: (r: MarketLookbook) => { const custErr = lookbookCustomerProblem(r.customerId, liveW.current.state, liveW.current.session.hasPermission('relations:read')); if (custErr) throw new Error(custErr); const snap = revLock.capture(); return runCommand({ type: 'market.lookbook.status', payload: { id: r.id, status: 'Prepared' } }, snap); } },
        { label: '退回草稿', disabled: (r: MarketLookbook) => r.status !== 'Prepared', disabledReason: (r: MarketLookbook) => r.status !== 'Prepared' ? '仅已准备画册可退回草稿' : undefined, run: (r: MarketLookbook) => { const snap = revLock.capture(); return runCommand({ type: 'market.lookbook.status', payload: { id: r.id, status: 'Draft' } }, snap); } },
        { label: '归档', disabled: (r: MarketLookbook) => r.status === 'Archived', disabledReason: (r: MarketLookbook) => r.status === 'Archived' ? '画册已归档' : undefined, run: (r: MarketLookbook) => { const snap = revLock.capture(); setArchiveDialog({ title: `归档画册 ${maskMktText(r.name)}，归档后不能再修改`, submitLabel: '归档', submitVariant: 'danger', fields: [], initialValues: {}, submit: () => runCommand({ type: 'market.lookbook.status', payload: { id: r.id, status: 'Archived' } }, snap) }); } },
      ] : []),
      { label: '导出资料 CSV', disabled: r => r.status === 'Draft' || !r.snapshots.length, disabledReason: r => r.status === 'Draft' ? '请先准备画册' : !r.snapshots.length ? '暂无冻结资料' : undefined, run: r => marketCsv(maskMktText(r.name), ['产品编码', '客户款号', '产品名称', '成分', '颜色', '规格'], r.snapshots.map(p => [p.sku, maskCustomerCode(p.customerCode), maskMktText(p.name), maskMktText(p.composition || ''), maskMktText(p.color || ''), maskMktText(p.specification)])) },
    ]}
    summary={r => ({
      title: maskMktText(r.name),
      status: marketStatus(r.status),
      description: maskMktText(r.note) || undefined,
      facts: [
        { label: '目标客户', value: displayLookbookCustomer(r.customerId) },
        { label: '产品', value: ui`${r.status === 'Draft' ? r.productIds.length : r.snapshots.length} 个` },
        { label: '准备时间', value: r.preparedAt ? businessWhen(r.preparedAt) : uiText('尚未准备') },
        { label: '附件', value: ui`${r.fileIds.length} 个` },
      ],
    })}
    openLabel="打开画册"
    detailSurface="sections"
    detail={r => <>
      <MarketDetailCard preview>
        <KeyValue items={[{ label: '状态', value: marketStatus(r.status) }, { label: '介绍与说明', value: maskMktText(r.note) || '—' }, { label: '准备时间', value: r.preparedAt ? businessWhen(r.preparedAt) : uiText('尚未准备') }]} />
        <MarketProductLinks kind="lookbook" row={r} canWrite={can && r.status === 'Draft'} />
        <DetailBlock title={uiText(r.status === 'Draft' ? '资料预览 · 未冻结' : '资料预览 · 已冻结快照')}>
          {(r.status === 'Draft' ? r.productIds.map(id => w.market.products.find(p => p.id === id)).filter((p): p is MarketProduct => !!p).map(p => lookbookSnapshot(p, r.customerId)) : r.snapshots).map(p => (
            <div key={p.id} className="mist-col"><Mono>{[p.sku, maskCustomerCode(p.customerCode)].filter(Boolean).join(' · ')}</Mono><b>{maskMktText(p.name)}</b><span className="mist-note">{[maskMktText(p.composition), maskMktText(p.color), maskMktText(p.specification)].filter(Boolean).join(' · ') || uiText('规格未填写')}</span></div>
          ))}
          {!(r.status === 'Draft' ? r.productIds : r.snapshots).length && <span className="mist-note">{uiText("尚未选择产品。")}</span>}
        </DetailBlock>
        <LookbookActions row={r} can={can} />
      </MarketDetailCard>
      <MarketAttachments kind="lookbook" row={r} locked={!can || r.status !== 'Draft'} />
    </>}
  /><ModuleEditorDialog spec={archiveDialog} onClose={() => setArchiveDialog(null)} /></>;
  return <CampaignWorkbench tabs={tabs} input={campaignInput} onEdit={setEditor} products={(r, can) => <MarketProductLinks kind="campaign" row={r} canWrite={can} />} attachments={(r, locked) => <MarketAttachments kind="campaign" row={r} locked={locked} />} history={id => <MarketHistory id={id} />} />;
}
