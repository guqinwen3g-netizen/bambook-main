/** 小竹页的自动模式（2026-11-07 定案）：常驻规则，什么情况发生就做什么；触发一次做一次，要改业务的事留给本人确认。 */
import React from 'react';
import { PenLine, Play, Plus, Trash2 } from 'lucide-react';
import { View } from '../../../../../types';
import { Banner, Button, Dialog, Drawer, EmptyState, Field, IconButton, Pill, Select, Switch, TextArea, TextInput, useToast } from '../../../../../components/mist';
import { ui, uiText, interfaceLocale } from '../../../../../services/interfaceLanguage';
import { mistApiRequest, useOptionalMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import { useNav } from '../../nav';
import { FailureNotice } from '../../runtime/FailureNotice';
import { LoadingRows } from '../../PageLoading';
import { withRequestDeadline } from '../../runtime/requestDeadline';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { useUnsavedGuard } from './useUnsavedGuard';

type Trigger = 'new_mail' | 'new_receipt' | 'due_soon' | 'daily';
type Rule = {
  id: string;
  name: string;
  trigger: Trigger;
  time: string;
  instructions: string;
  enabled: boolean;
  version: number;
  runs: Array<{ at: string; taskId: string; detail: string }>;
  halted?: { code?: string; message: string };
  dayCount?: number;
  dayLimit?: number;
  failureCount?: number;
  lastSkip?: { at: string; code: string; message: string };
  nextRunHint?: string;
};
type RuleDraft = Pick<Rule,'trigger'|'name'|'instructions'|'time'>;
type RuleIntent = {requestId:string;draft:RuleDraft};
const TRIGGERS: Array<{ value: Trigger; label: string; name: string; presetTitle: string; instructions: string }> = [
  { value: 'new_mail', label: '收到新邮件', name: '新邮件整理', presetTitle: '新邮件整理', instructions: '读取新邮件，总结要点，判断是否需要跟进，并起草回复。' },
  { value: 'new_receipt', label: '收到新到账', name: '到账核对', presetTitle: '到账核对', instructions: '核对新到账，匹配对应应收，说明依据和需要人工确认的地方。' },
  { value: 'due_soon', label: '订单交期临近', name: '交期提醒', presetTitle: '交期临近提醒', instructions: '检查交期临近的订单进度，列出风险和下一步。' },
  { value: 'daily', label: '每天定时', name: '每日汇总', presetTitle: '每日工作汇总', instructions: '汇总今天需要处理的待办、逾期和风险。' },
];
const timed = (t: Trigger) => t === 'daily' || t === 'due_soon';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const label = (t: Trigger) => TRIGGERS.find(x => x.value === t)?.label ?? String(t || '自动规则');

const storageKey=(scope:string)=>'mist.xiaozhu.rule-submission:'+scope;
function readRuleIntent(scope:string):RuleIntent|undefined {
  try {
    const value=JSON.parse(sessionStorage.getItem(storageKey(scope))??'null');
    if(typeof value?.requestId==='string'&&/^[a-f0-9-]{36}$/i.test(value.requestId)
      &&TRIGGERS.some(item=>item.value===value.draft?.trigger)
      &&typeof value.draft.name==='string'&&typeof value.draft.instructions==='string'&&typeof value.draft.time==='string')
      return value;
  } catch { /* The active page can still retry in memory. */ }
}

export function XiaozhuAutomations({ open, onClose, workspaceId, scopeKey, storageScope, seed, newRule, returnRuleId, canChat = true }: { open: boolean; onClose: () => void; workspaceId?: string; scopeKey?:string; storageScope?:string; seed?: string; newRule?: number; returnRuleId?: string; canChat?: boolean }) {
  const { go } = useNav(), toast = useToast(), session = useOptionalMistSession(), workspace = useOptionalMistWorkspace(), base = workspaceId ? '/api/mist/workspaces/' + encodeURIComponent(workspaceId) + '/agent-automations' : '';
  const canOpenAssistant = !session?.canAccessView || session.canAccessView(View.Assistant);
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const hiddenRuleTokens = React.useMemo(
    () => (workspace?.state ? collectHiddenTextTokens(workspace.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(workspace.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [workspace?.state, canReadCustomers, canReadSuppliers],
  );
  const maskRuleText = React.useCallback(
    (raw?: string | null) => (raw && hiddenRuleTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenRuleTokens, uiText('已隐藏')) : (raw || '')),
    [hiddenRuleTokens],
  );
  const isRuleProtected = React.useCallback(
    (rule: Pick<Rule, 'name' | 'instructions'>) => maskRuleText(rule.name) !== (rule.name || '') || maskRuleText(rule.instructions) !== (rule.instructions || ''),
    [maskRuleText],
  );
  const canChatRef = React.useRef(canChat);
  canChatRef.current = canChat;
  const scope=scopeKey??workspaceId??'';
  const persistScope=storageScope!==undefined?storageScope:(scopeKey?'':workspaceId??'');
  const liveScope=React.useRef(scope);liveScope.current=scope;
  const [rules, setRules] = React.useState<Rule[] | null>(null), [loading, setLoading] = React.useState(false), [readDenied, setReadDenied] = React.useState(false);
  const [expandedRuns, setExpandedRuns] = React.useState<Record<string,boolean>>({});
  const formRef = React.useRef<HTMLDivElement>(null);
  const [formScrollTick, setFormScrollTick] = React.useState(0);
  const returnedRule = React.useRef<HTMLDivElement>(null);
  const lastRestoredRule = React.useRef<string|undefined>(undefined);
  const [readError, setReadError] = React.useState(''), [error, setError] = React.useState('');
  const readGeneration = React.useRef(0);
  const listing=React.useRef<AbortController|undefined>(undefined);
  const [draft, setDraft] = React.useState<RuleDraft | null>(null), [draftBase, setDraftBase] = React.useState<RuleDraft | null>(null), [editing, setEditing] = React.useState<Rule | null>(null), [editConflict, setEditConflict] = React.useState(false), [deleting, setDeleting] = React.useState<Rule | null>(null), [busy, setBusy] = React.useState(false);
  const [pending,setPending]=React.useState<{scope:string;intent:RuleIntent}>();
  const activeIntent=React.useRef<RuleIntent|undefined>(undefined);
  const mutation=React.useRef<AbortController|undefined>(undefined);
  const pendingHere=pending?.scope===scope?pending.intent:undefined;
  const remember=(intent?:RuleIntent)=>{
    activeIntent.current=intent;
    setPending(intent?{scope,intent}:undefined);
    if(!persistScope)return;
    try{
      if(intent)sessionStorage.setItem(storageKey(persistScope),JSON.stringify(intent));
      else sessionStorage.removeItem(storageKey(persistScope));
    }catch{/* The active page can still retry in memory. */}
  };
  React.useEffect(()=>{
    const restored=persistScope?readRuleIntent(persistScope):undefined;
    activeIntent.current=restored;
    setPending(restored?{scope,intent:restored}:undefined);
    setDraft(restored?.draft??null);
    setDraftBase(restored?.draft??null);
    setEditing(null);setEditConflict(false);setDeleting(null);
    setRules(null);setExpandedRuns({});setError('');setReadError('');setReadDenied(false);setBusy(false);
    return()=>{mutation.current?.abort();mutation.current=undefined;listing.current?.abort();readGeneration.current++;};
  },[scope,persistScope]);
  const load = React.useCallback(async () => {
    if (!base) return;
    const generation = ++readGeneration.current;
    const controller=new AbortController();
    listing.current?.abort();
    listing.current=controller;
    setLoading(true);
    try {
      const result = await withRequestDeadline(controller,8_000,'规则读取超时',signal =>
        mistApiRequest(base,{signal}) as Promise<{items:Rule[]}>);
      if (!Array.isArray(result.items)) throw new Error('规则响应无效');
      if (generation !== readGeneration.current) return;
      setRules(result.items);
      setReadError('');
      setReadDenied(false);
    } catch (e) {
      if (generation !== readGeneration.current) return;
      const denied = e instanceof Error && 'status' in e && [401, 403, 404].includes(Number(e.status));
      if (denied) { setRules(null); setReadDenied(true); }
      setReadError(e instanceof Error ? e.message : '读取失败');
    } finally {
      if (generation === readGeneration.current){listing.current=undefined;setLoading(false);}
    }
  }, [base,scope]);
  React.useEffect(() => {
    if (open) void load();
    else {
      setExpandedRuns({});
      setDeleting(null);
      if (!activeIntent.current) { setDraft(null); setDraftBase(null); setEditing(null); }
    }
  }, [open, load]);
  React.useEffect(() => {
    if (!open || !returnRuleId) {
      lastRestoredRule.current = undefined;
      return;
    }
    if (!returnedRule.current || lastRestoredRule.current === returnRuleId) return;
    returnedRule.current.scrollIntoView?.({block:'start',inline:'nearest'});
    lastRestoredRule.current = returnRuleId;
  }, [open, returnRuleId, rules]);
  const draftDirty = Boolean(
    open && draft && !pendingHere && draftBase && (
      draft.trigger !== draftBase.trigger
      || draft.name !== draftBase.name
      || draft.instructions !== draftBase.instructions
      || (timed(draft.trigger) && draft.time !== draftBase.time)
    ),
  );
  const unsaved = useUnsavedGuard({ dirty: draftDirty });
  const lastAppliedSeed = React.useRef('');
  const seedGuardRef = React.useRef({ draftDirty, guard: unsaved.guard });
  seedGuardRef.current = { draftDirty, guard: unsaved.guard };
  React.useEffect(() => {
    if (!open) { lastAppliedSeed.current = ''; return; }
    if (!seed || activeIntent.current || lastAppliedSeed.current === seed) return;
    const applySeed = () => {
      const next: RuleDraft = { trigger: 'daily', name: seed.slice(0, 20), instructions: seed, time: '09:00' };
      lastAppliedSeed.current = seed;
      setEditing(null);
      setError('');
      setDraft(next);
      setDraftBase(next);
    };
    if (seedGuardRef.current.draftDirty) {
      lastAppliedSeed.current = seed;
      seedGuardRef.current.guard(applySeed);
    } else {
      applySeed();
    }
  }, [open, seed]);
  const lastAppliedNewRule = React.useRef<number | undefined>(undefined);
  React.useEffect(() => {
    if (!open) { lastAppliedNewRule.current = undefined; return; }
    if (!newRule || activeIntent.current || lastAppliedNewRule.current === newRule) return;
    lastAppliedNewRule.current = newRule;
    if (seedGuardRef.current.draftDirty) {
      seedGuardRef.current.guard(start);
    } else {
      start();
    }
  }, [open, newRule]);
  React.useEffect(() => {
    if (!open || readDenied) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden' && !listing.current) void load();
    }, 10_000);
    return () => clearInterval(timer);
  }, [open, readDenied, load]);
  React.useEffect(() => {
    if (!draft || !formScrollTick) return;
    formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start', inline: 'nearest' });
  }, [draft, formScrollTick]);
  const timeMissing = Boolean(draft && timed(draft.trigger) && !TIME_RE.test(draft.time.trim()));
  const start = () => {
    const t = TRIGGERS[0];
    const next: RuleDraft = { trigger: t.value, name: t.name, instructions: t.instructions, time: '09:00' };
    setEditing(null); setEditConflict(false); setError(''); setDraft(next); setDraftBase(next); setFormScrollTick(n => n + 1);
  };
  const startPreset = (preset: (typeof TRIGGERS)[number]) => {
    const next: RuleDraft = { trigger: preset.value, name: preset.presetTitle, instructions: preset.instructions, time: '09:00' };
    setEditing(null); setEditConflict(false); setError(''); setDraft(next); setDraftBase(next); setFormScrollTick(n => n + 1);
  };
  const startEdit = (rule: Rule) => {
    if (isRuleProtected(rule)) return;
    unsaved.guard(() => {
      const next: RuleDraft = { trigger: rule.trigger, name: rule.name, instructions: rule.instructions, time: rule.time || '09:00' };
      setError(''); setEditConflict(false); setEditing(rule); setDraft(next); setDraftBase(next); setFormScrollTick(n => n + 1);
    });
  };
  const tryRunRule = (rule: Rule) => {
    if (!canChatRef.current || !base || !rule.instructions.trim() || busy || activeIntent.current || mutation.current) return;
    unsaved.guard(() => {
      if (!canChatRef.current) return;
      void act(
        signal => mistApiRequest(base + '/' + encodeURIComponent(rule.id) + '/test-run', {
          method: 'POST',
          signal,
          body: JSON.stringify({}),
        }) as Promise<{ item?: { id?: string } }>,
        result => {
          const taskId = result?.item?.id;
          if (!taskId) throw new Error('试跑任务未创建，请重试');
          onClose();
          if (canOpenAssistant) go('assistant', taskId, { section: 'tasks', automationId: rule.id });
          toast(uiText('已发起试跑任务'));
        },
      );
    });
  };
  const pick = (value: Trigger) => {
    const t = TRIGGERS.find(x => x.value === value);
    if (!t) return;
    setDraft(d => {
      if (!d) return d;
      const keepName = d.name.trim() && !TRIGGERS.some(item => item.name === d.name || item.presetTitle === d.name);
      const keepInstructions = d.instructions.trim() && !TRIGGERS.some(item => item.instructions === d.instructions);
      return { ...d, trigger: value, name: keepName ? d.name : t.name, instructions: keepInstructions ? d.instructions : t.instructions };
    });
  };
  const act = async <T,>(run:(signal:AbortSignal)=>Promise<T>,apply:(result:T)=>void,onConflict?:()=>void) => {
    if(busy||activeIntent.current||mutation.current)return;
    const controller=new AbortController();
    mutation.current=controller;
    const current=()=>liveScope.current===scope&&mutation.current===controller;
    setBusy(true);setError('');
    try {
      const result=await withRequestDeadline(controller,10_000,'规则操作结果待核对',run);
      if(current())apply(result);
    } catch (problem) {
      if(current()){
        const status=(problem as {status?:number})?.status;
        if(status===409)onConflict?.();
        setError(status===409?'规则已更新，请核对后重试':problem instanceof Error?problem.message:'操作未完成');
      }
    } finally {
      if(current()){
        mutation.current=undefined;setBusy(false);
        void load();
      }
    }
  };
  const create = async () => {
    if(!canChat||!base||!draft||busy||mutation.current)return;
    const original=activeIntent.current;
    if(!original&&timed(draft.trigger)&&!TIME_RE.test(draft.time.trim())){setError('请选择触发时间');return;}
    const intent=original??{requestId:crypto.randomUUID(),draft};
    const controller=new AbortController();
    mutation.current=controller;
    const isCurrent=()=>liveScope.current===scope&&mutation.current===controller;
    remember(intent);setBusy(true);setError('');
    try {
      const result=await withRequestDeadline(controller,10_000,'规则开启结果待核对',signal=>
        mistApiRequest(base,{method:'POST',signal,body:JSON.stringify({...intent.draft,enabled:true,requestId:intent.requestId})}) as Promise<{item:Rule}>);
      if(!isCurrent())return;
      if(!result.item?.id)throw new Error('规则开启结果待核对');
      unsaved.release();remember();setDraft(null);setDraftBase(null);
      setRules(old=>[result.item,...(old??[]).filter(rule=>rule.id!==result.item.id)]);
      toast(uiText(result.item.enabled?'规则已开启':'已找回原规则'));
      void load();
    } catch (problem) {
      if(!isCurrent())return;
      const {status=0,code}=(problem as {status?:number;code?:string})??{};
      if(code==='AGENT_AUTOMATION_CREATED_RULE_GONE'||status===403||(!original&&status>=400&&status<500&&![408,409,429].includes(status)))remember();
      setError(problem instanceof Error?problem.message:'规则开启结果待核对');
    } finally {
      if(isCurrent()){mutation.current=undefined;setBusy(false);}
    }
  };
  const discardPendingIntent = () => {
    if (busy) return;
    remember();
    unsaved.release();
    setDraft(null);
    setDraftBase(null);
    setEditing(null);
    setEditConflict(false);
    setError('');
    void load();
  };
  React.useEffect(() => {
    if (!canChat && !busy) {
      if (activeIntent.current) remember();
      unsaved.release();
      setDraft(null);
      setDraftBase(null);
      setEditing(null);
      setEditConflict(false);
      setDeleting(null);
    }
  }, [canChat, busy]);
  const update = (overrideTarget?: Rule) => {
    const target = overrideTarget ?? editing;
    if (!canChat || !base || !target || !draft) return;
    if (isRuleProtected(target)) { setError('该规则包含受限信息，暂不可编辑'); return; }
    if (timed(draft.trigger) && !TIME_RE.test(draft.time.trim())) { setError('请选择触发时间'); return; }
    const body = { name: draft.name, trigger: draft.trigger, time: draft.time, instructions: draft.instructions, enabled: target.enabled, expectedVersion: target.version };
    return act(signal =>
      mistApiRequest(base + '/' + encodeURIComponent(target.id), {
        method: 'PUT', signal, body: JSON.stringify(body),
      }) as Promise<{ item: Rule }>, result => {
        if (result.item?.id !== target.id) throw Error('规则操作结果待核对');
        unsaved.release();
        setRules(old => old?.map(item => item.id === target.id && item.version <= result.item.version ? result.item : item) ?? old);
        setEditing(null);
        setEditConflict(false);
        setDraft(null);
        setDraftBase(null);
        toast(uiText('规则已更新'));
      }, () => {
        setEditConflict(true);
      });
  };
  const toggle = (rule:Rule,enabled:boolean) => {
    if (!canChat) return;
    return act(signal=>
    mistApiRequest(base+'/'+encodeURIComponent(rule.id),{
      method:'PATCH',signal,body:JSON.stringify({enabled,expectedVersion:rule.version}),
    }) as Promise<{item:Rule}>,result=>{
      if(result.item?.id!==rule.id)throw Error('规则操作结果待核对');
      setRules(old=>old?.map(item=>item.id===rule.id&&item.version<=result.item.version?result.item:item)??old);
      setEditing(cur => (cur?.id === result.item.id && cur.version <= result.item.version ? result.item : cur));
    });
  };
  const remove = (rule:Rule) => {
    if (!canChat) return;
    return act(signal=>
    mistApiRequest(base+'/'+encodeURIComponent(rule.id)+'?expectedVersion='+encodeURIComponent(rule.version),{
      method:'DELETE',signal,
    }) as Promise<{removed?:boolean}>,result=>{
      if(result?.removed!==true)throw Error('规则操作结果待核对');
      setRules(old=>old?.filter(item=>item.id!==rule.id)??old);
      setDeleting(null);
    }, () => {
      setDeleting(null);
    });
  };
  const latestEditingRule = editing ? (rules?.find(r => r.id === editing.id) ?? null) : null;
  React.useEffect(() => {
    if (!editing || busy) return;
    if (isRuleProtected(editing) || (latestEditingRule && isRuleProtected(latestEditingRule))) {
      unsaved.release();
      setEditing(null);
      setEditConflict(false);
      setDraft(null);
      setDraftBase(null);
      setError('该规则包含受限信息，已退出编辑');
    }
  }, [editing, latestEditingRule, busy, isRuleProtected]);
  const requestCloseDrawer = () => { if (!busy) unsaved.guard(onClose); };
  return <Drawer open={open} onClose={requestCloseDrawer} size="lg" title={uiText('自动规则')} tone="ai" footer={draft || !canChat || readDenied ? undefined : <Button icon={Plus} variant="primary" data-ai-sensitive="false" onClick={start}>{uiText('新建规则')}</Button>}>
    <div className="mist-col">
      {readError && <FailureNotice title={uiText("规则读取失败")} detail={readError} retry={loading ? undefined : () => void load()} retryLabel="重新读取" />}
      {error&&!pendingHere&&<Banner tone="bad" preserveTitle title={uiText(error)} />}
      {draft && <div className="mist-col" ref={formRef} data-automation-form>
        {pendingHere&&!busy&&<Banner tone="warn" title={uiText('规则开启结果待核对')} actions={<Button size="sm" variant="quiet" onClick={discardPendingIntent}>{uiText('刷新并放弃草稿')}</Button>}>
          {error&&error!=='规则开启结果待核对'?uiText(error):undefined}
        </Banner>}
        {editing && editConflict && !busy && (
          <Banner tone="warn" title={uiText(latestEditingRule ? (isRuleProtected(latestEditingRule) ? '规则最新版本包含受限信息，暂不可编辑' : '规则版本已变化') : '规则已被删除，可另建新规则或取消编辑')}>
            {latestEditingRule && !isRuleProtected(latestEditingRule) && (
              <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                <Button size="sm" onClick={() => {
                  if (isRuleProtected(latestEditingRule)) return;
                  const next: RuleDraft = { trigger: latestEditingRule.trigger, name: latestEditingRule.name, instructions: latestEditingRule.instructions, time: latestEditingRule.time || '09:00' };
                  setEditing(latestEditingRule);
                  setDraft(next);
                  setDraftBase(next);
                  setEditConflict(false);
                  setError('');
                }}>{uiText('载入最新版本')}</Button>
                <Button size="sm" variant="primary" disabled={!draft.name.trim() || !draft.instructions.trim() || timeMissing} data-ai-sensitive="true" onClick={() => { if (!isRuleProtected(latestEditingRule)) void update(latestEditingRule); }}>
                  {uiText('基于最新版本覆盖保存')}
                </Button>
              </div>
            )}
          </Banner>
        )}
        <fieldset className="mist-form-lock" disabled={busy || !!pendingHere}>
          <div className="mist-col">
            <Field label={uiText('什么时候')} required><Select aria-label={uiText('触发条件')} disabled={busy || !!pendingHere} value={draft.trigger} options={TRIGGERS.map(t => ({ value: t.value, label: uiText(t.label) }))} onChange={e => pick(e.target.value as Trigger)} /></Field>
            {timed(draft.trigger) && <Field label={uiText('每天几点')} required><TextInput aria-label={uiText('每天几点')} disabled={busy || !!pendingHere} type="time" value={draft.time} onChange={e => setDraft({ ...draft, time: e.target.value })} /></Field>}
            <Field label={uiText('规则名称')} required><TextInput aria-label={uiText('规则名称')} disabled={busy || !!pendingHere} value={draft.name} maxLength={40} onChange={e => setDraft({ ...draft, name: e.target.value })} /></Field>
            <Field label={uiText('要做什么')} required><TextArea aria-label={uiText('规则要做什么')} disabled={busy || !!pendingHere} rows={3} maxLength={2000} value={draft.instructions} onChange={e => setDraft({ ...draft, instructions: e.target.value })} /></Field>
          </div>
        </fieldset>
        <div className="mist-row" style={{ flexWrap: 'wrap' }}><span className="mist-spacer" /><Button disabled={busy||!!pendingHere} onClick={() => unsaved.guard(() => { unsaved.release(); setDraft(null); setDraftBase(null); setEditing(null); setEditConflict(false); })}>{uiText('取消')}</Button><Button variant="primary" loading={busy} disabled={busy || !draft.name.trim() || !draft.instructions.trim() || (!pendingHere && timeMissing)} data-ai-sensitive="true" onClick={() => void (editing ? update() : create())}>{uiText(pendingHere?'用原请求重试':editing?'保存':'开启')}</Button></div>
      </div>}
      {loading && !rules && !readError && <LoadingRows label="正在读取自动规则" rows={3} />}
      {rules?.length === 0 && !draft && !loading && !readError && (
        <div className="mist-col" style={{ gap: 12 }}>
          <EmptyState title={uiText('还没有规则')} compact />
          {canChat && !readDenied && (
            <div
              data-automation-presets
              style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))', gap: 10 }}
            >
              {TRIGGERS.map(preset => (
                <div
                  key={preset.value}
                  data-automation-preset={preset.value}
                  className="mist-col"
                  style={{
                    gap: 8,
                    padding: 12,
                    borderRadius: 'var(--mist-r-md)',
                    background: 'var(--mist-card-2)',
                  }}
                >
                  <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <b>{uiText(preset.presetTitle)}</b>
                    <span className="mist-spacer" />
                    <Pill tone="ai">{uiText(preset.label)}{timed(preset.value) ? ' 09:00' : ''}</Pill>
                  </div>
                  <p className="mist-note" style={{ margin: 0 }}>{uiText(preset.instructions)}</p>
                  <div className="mist-row">
                    <span className="mist-spacer" />
                    <Button size="sm" variant="quiet" onClick={() => startPreset(preset)}>
                      {uiText('一键预填')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {rules?.map(r => {
        const expanded = expandedRuns[r.id] ?? (r.id === returnRuleId), runsId = 'mist-rule-runs-' + r.id;
        const allRuns = Array.isArray(r.runs) ? r.runs : [];
        const runs = expanded ? allRuns : allRuns.slice(0, 3);
        const safeName = maskRuleText(r.name);
        const safeInstructions = maskRuleText(r.instructions);
        const ruleProtected = isRuleProtected(r);
        const statusParts: string[] = [];
        if (typeof r.dayCount === 'number' && typeof r.dayLimit === 'number') {
          statusParts.push(ui`今日 ${r.dayCount}/${r.dayLimit}`);
        }
        if (r.nextRunHint) {
          statusParts.push(ui`下次：${r.nextRunHint}`);
        }
        if (typeof r.failureCount === 'number' && r.failureCount > 0) {
          statusParts.push(ui`连续失败 ${r.failureCount} 次`);
        }
        return <div className="mist-col mist-section" key={r.id} ref={r.id===returnRuleId?returnedRule:undefined}>
          <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }}><b style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{safeName}</b><Pill tone="ai">{uiText(label(r.trigger))}{timed(r.trigger) ? ' ' + r.time : ''}</Pill><span className="mist-spacer" />
            {canChat && (
              <>
                <Button
                  size="sm"
                  variant="quiet"
                  icon={Play}
                  disabled={busy || !!pendingHere || !r.instructions.trim()}
                  title={ui`立即试跑 ${safeName}`}
                  onClick={() => tryRunRule(r)}
                >
                  {uiText('立即试跑')}
                </Button>
                <Switch ariaLabel={ui`开启 ${safeName}`} preserveAriaLabel data-ai-sensitive="true" checked={r.enabled} disabled={busy||!!pendingHere} onChange={v => void toggle(r, v)} />
                <IconButton icon={PenLine} label={ui`编辑 ${safeName}`} preserveLabel disabled={busy||!!pendingHere||ruleProtected} onClick={() => startEdit(r)} />
                <IconButton icon={Trash2} label={ui`删除 ${safeName}`} preserveLabel disabled={busy||!!pendingHere} onClick={() => { setError(''); setDeleting(r); }} />
              </>
            )}</div>
          {r.halted && <Banner tone="warn" preserveTitle title={maskRuleText(uiText(r.halted.message))} />}
          {!r.halted && r.lastSkip?.message && <Banner tone="warn" preserveTitle title={maskRuleText(uiText(r.lastSkip.message))} />}
          <p className="mist-sub">{safeInstructions}</p>
          {statusParts.length > 0 && <span className="mist-note" data-rule-status={r.id}>{statusParts.join(' · ')}</span>}
          {runs.length === 0 && <span className="mist-note" data-rule-no-runs={r.id}>{uiText('暂无触发记录')}</span>}
          {!!runs.length && <div className="mist-col" id={runsId}>
            {runs.map(run => <div className="mist-row" style={{ flexWrap: 'wrap', gap: 6 }} key={run.taskId}><span className="mist-note" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{Number.isFinite(Date.parse(run.at)) ? new Date(run.at).toLocaleString(interfaceLocale(),{timeZone:'Asia/Shanghai',hour12:false}) : '—'} · {maskRuleText(run.detail)}</span><span className="mist-spacer" />{canOpenAssistant && <Button size="sm" variant="quiet" onClick={() => unsaved.guard(() => { onClose(); go('assistant', run.taskId, { section: 'tasks', automationId:r.id }); })}>{uiText('查看')}</Button>}</div>)}
          </div>}
          {allRuns.length > 3 && <div className="mist-row">
            <Button size="sm" variant="quiet" aria-expanded={expanded} aria-controls={runsId}
              onClick={() => setExpandedRuns(current => ({...current, [r.id]: !(current[r.id] ?? (r.id === returnRuleId))}))}>
              {uiText(expanded ? '收起运行记录' : '查看全部运行记录')}
            </Button>
          </div>}
        </div>;
      })}
    </div>
    <Dialog open={!!deleting} onClose={() => { if (!busy) setDeleting(null); }} title={uiText('删除自动规则')} description={deleting ? ui`确定删除「${maskRuleText(deleting.name)}」？删除后将不再自动执行，已产生的历史任务会保留。` : undefined} tone="warn" footer={<><Button variant="quiet" disabled={busy} onClick={() => setDeleting(null)}>{uiText('取消')}</Button><Button variant="danger" loading={busy} disabled={busy} onClick={() => { if (deleting) void remove(deleting); }}>{uiText('确认删除')}</Button></>}>
      {error && !pendingHere ? <Banner tone="bad" preserveTitle title={uiText(error)} /> : undefined}
    </Dialog>
    {unsaved.dialog}
  </Drawer>;
}
