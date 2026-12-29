import { interfaceLocale, uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import React from 'react';
import { Building2, Plus, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { Banner, Button, Card, CardHeader, DataTable, Dialog, Drawer, EmptyState, Field, FormGrid, KeyValue, MistPage, Mono, PageHeader, Pagination, Pill, Select, StatCard, StatGrid, TextInput, Toolbar, useToast } from '../../../../components/mist';
import { useNav } from '../nav';
import { useMistSession } from '../runtime/auth';
import { enterCompanyManagement, platformAdminApi, type Invitation, type PlatformCompany, type PlatformMember, type CompanyDraft } from '../runtime/platformAdmin';
import { FailureNotice } from '../runtime/FailureNotice';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
import { useTablePagination } from './modules/pageKit';
const statuses=[{value:'active',label:'运行中'},{value:'suspended',label:'已暂停'},{value:'closed',label:'已关闭'}];
const statusLabel=(value:string)=>statuses.find(s=>s.value===value)?.label??value;
const STANDARD_PLAN='standard';
const CUSTOM_PLAN_VALUE='__custom__';
export function servicePlanLabel(value:string):string{return value===STANDARD_PLAN?'标准服务':value;}
const message=(e:unknown)=>e instanceof Error?e.message:'操作未完成，请重试。';
const blank:CompanyDraft={name:'',slug:'',ownerName:'',ownerEmail:'',ownerRoleCode:'',deliveryMode:'invite',initialPassword:''};
const businessJobs=[{value:'',label:'稍后在公司后台建部门后设置'},{value:'role-super-admin',label:'总经理'},{value:'role-finance',label:'财务'},{value:'role-qc',label:'QC'},{value:'role-logistics',label:'后勤'}];
/** 注册待审批的账号与成员都是 pending，不能算作停用。 */
export function memberState(m:{accountStatus?:string;memberStatus?:string}):{label:string;tone:'ok'|'warn'|'neutral'|'bad'}{
  if(m.accountStatus==='rejected')return {label:'已拒绝',tone:'bad'};
  if(m.accountStatus==='pending'||m.memberStatus==='pending')return {label:'待审批',tone:'warn'};
  if(m.accountStatus&&m.accountStatus!=='active')return {label:'账号停用',tone:'neutral'};
  return m.memberStatus==='active'?{label:'在公司',tone:'ok'}:m.memberStatus==='left'?{label:'已退出',tone:'neutral'}:{label:'已暂停',tone:'neutral'};
}
export function SaasAdminPage(){
 useInterfaceLanguage();
 const nav=useNav();
 const session=useMistSession(),allowed=session.user?.platformRole==='platform_admin',toast=useToast();
 const [companies,setCompanies]=React.useState<PlatformCompany[]>([]),[loading,setLoading]=React.useState(true),[error,setError]=React.useState('');
 const [query,setQuery]=React.useState(''),[filter,setFilter]=React.useState('all'),[selected,setSelected]=React.useState<string|null>(nav?.route?.id??null);
 const [members,setMembers]=React.useState<PlatformMember[]>([]),[membersLoading,setMembersLoading]=React.useState(false),[memberEmail,setMemberEmail]=React.useState('');
 const [creating,setCreating]=React.useState(false),[draft,setDraft]=React.useState(blank),[busy,setBusy]=React.useState(false),[formError,setFormError]=React.useState<{kind:'static'|'dynamic';text:string}|null>(null);
 const renderFormError=(err:{kind:'static'|'dynamic';text:string})=>err.kind==='dynamic'?<span>{err.text}</span>:uiText(err.text);
 const busyRef=React.useRef(false),busyToken=React.useRef(0);
 const [edit,setEdit]=React.useState({status:'active',plan:STANDARD_PLAN,seats:''}),[customPlanMode,setCustomPlanMode]=React.useState(false);
 const [confirmation,setConfirmation]=React.useState<{kind:'status'|'member';member?:PlatformMember}|null>(null),[credentials,setCredentials]=React.useState<{email:string;invitation:Invitation}|null>(null);
 const identity=React.useRef(session.sessionKey);identity.current=session.sessionKey;
 const mounted=React.useRef(true);
 const listSeqRef=React.useRef(0),listAbortRef=React.useRef<AbortController|null>(null);
 const membersSeqRef=React.useRef(0),membersAbortRef=React.useRef<AbortController|null>(null);
 React.useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;busyToken.current++;busyRef.current=false;listSeqRef.current++;membersSeqRef.current++;listAbortRef.current?.abort();listAbortRef.current=null;membersAbortRef.current?.abort();membersAbortRef.current=null;};},[]);
 const isCurrent=(key:string|undefined)=>mounted.current&&identity.current===key;
 const company=companies.find(c=>c.id===selected);
 const [legalName,setLegalName]=React.useState<string|undefined>(undefined);
 React.useEffect(()=>{setLegalName(undefined);if(!allowed||!selected)return;const controller=new AbortController(),key=identity.current;void platformAdminApi.companySettings(selected,controller.signal).then(({snapshot})=>{if(!controller.signal.aborted&&isCurrent(key))setLegalName(snapshot.settings.companyProfile?.legalName);}).catch(()=>{});return()=>controller.abort();},[allowed,selected,session.sessionKey]);
 const reload=React.useCallback(async(signal?:AbortSignal)=>{
  listAbortRef.current?.abort();
  const seq=++listSeqRef.current;
  if(!allowed){listAbortRef.current=null;setLoading(false);return;}
  const controller=new AbortController();
  listAbortRef.current=controller;
  const onExternalAbort=()=>controller.abort();
  if(signal){if(signal.aborted)controller.abort();else signal.addEventListener('abort',onExternalAbort,{once:true});}
  const key=identity.current;
  setLoading(true);setError('');
  try{const result=await platformAdminApi.list(controller.signal);if(seq===listSeqRef.current&&!controller.signal.aborted&&isCurrent(key))setCompanies(result.companies);}
  catch(e){if(seq===listSeqRef.current&&!controller.signal.aborted&&isCurrent(key))setError(message(e));}
  finally{signal?.removeEventListener('abort',onExternalAbort);if(listAbortRef.current===controller)listAbortRef.current=null;if(seq===listSeqRef.current&&!controller.signal.aborted&&isCurrent(key))setLoading(false);}
 },[allowed,session.sessionKey]);
 React.useEffect(()=>{busyToken.current++;busyRef.current=false;setBusy(false);setSelected(nav?.route?.id??null);setCompanies([]);setCredentials(null);setConfirmation(null);setFormError(null);setCreating(false);setDraft(blank);const controller=new AbortController();void reload(controller.signal);return()=>controller.abort();},[reload]);
 React.useEffect(()=>{if(!company)return;setEdit({status:company.status,plan:company.plan,seats:company.seatLimit===null?'':String(company.seatLimit)});setCustomPlanMode(false);setFormError(null);},[selected,company?.status,company?.plan,company?.seatLimit]);
 const selectedRef=React.useRef(selected);selectedRef.current=selected;
 const reloadMembers=React.useCallback(async(signal?:AbortSignal)=>{
  membersAbortRef.current?.abort();
  const seq=++membersSeqRef.current;
  if(!allowed||!selected){membersAbortRef.current=null;setMembersLoading(false);return;}
  const controller=new AbortController();
  membersAbortRef.current=controller;
  const onExternalAbort=()=>controller.abort();
  if(signal){if(signal.aborted)controller.abort();else signal.addEventListener('abort',onExternalAbort,{once:true});}
  const key=identity.current;
  setMembersLoading(true);
  try{const result=await platformAdminApi.members(selected,controller.signal);if(seq===membersSeqRef.current&&!controller.signal.aborted&&isCurrent(key)&&selectedRef.current===selected)setMembers(result.members);}
  catch(e){if(seq===membersSeqRef.current&&!controller.signal.aborted&&isCurrent(key)&&selectedRef.current===selected)setFormError({kind:'dynamic',text:message(e)});}
  finally{signal?.removeEventListener('abort',onExternalAbort);if(membersAbortRef.current===controller)membersAbortRef.current=null;if(seq===membersSeqRef.current&&!controller.signal.aborted&&isCurrent(key)&&selectedRef.current===selected)setMembersLoading(false);}
 },[allowed,selected,session.sessionKey]);
 React.useEffect(()=>{setMembers([]);setMemberEmail('');const controller=new AbortController();void reloadMembers(controller.signal);return()=>controller.abort();},[reloadMembers]);
 const createDirty=creating&&(draft.name!==blank.name||draft.slug!==blank.slug||draft.ownerName!==blank.ownerName||draft.ownerEmail!==blank.ownerEmail||draft.ownerRoleCode!==blank.ownerRoleCode||draft.deliveryMode!==blank.deliveryMode||draft.initialPassword!==blank.initialPassword);
 const serviceDirty=!!company&&(edit.status!==company.status||edit.plan!==company.plan||edit.seats!==(company.seatLimit===null?'':String(company.seatLimit)));
 const createUnsaved=useUnsavedGuard({dirty:createDirty});
 const serviceUnsaved=useUnsavedGuard({dirty:serviceDirty});
 async function mutate(work:(isActive:()=>boolean)=>Promise<void>){if(busyRef.current)return false;const token=++busyToken.current;busyRef.current=true;const key=identity.current;const isActive=()=>mounted.current&&identity.current===key&&busyToken.current===token;setBusy(true);setFormError(null);try{await work(isActive);return isActive();}catch(e){if(isActive())setFormError({kind:'dynamic',text:message(e)});return false;}finally{if(busyToken.current===token){busyRef.current=false;if(mounted.current&&identity.current===key)setBusy(false);}}}
 async function create(){if(busyRef.current)return;if(!draft.name.trim()||!draft.ownerName.trim()||!/^\S+@\S+\.\S+$/.test(draft.ownerEmail)||! /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/.test(draft.slug)){setFormError({kind:'static',text:'请填写公司名称、3–50 位公司标识、公司管理员姓名和有效登录邮箱。'});return;}
  if(draft.deliveryMode==='password'){if(!draft.initialPassword){setFormError({kind:'static',text:'请设置初始密码。'});return;}if(new TextEncoder().encode(draft.initialPassword).length>72){setFormError({kind:'static',text:'密码不能超过 72 字节，请缩短后重试。'});return;}}
  const capturedKey=identity.current,expectedToken=busyToken.current+1,payload=draft;
  createUnsaved.release();
  const ok=await mutate(async(isActive)=>{const result=await platformAdminApi.create(payload);if(!isActive())return;setCreating(false);setDraft(blank);await reload();if(!isActive())return;setSelected(result.company.id);setCredentials({email:result.owner.email,invitation:result.invitation});toast(uiText('公司已开通'));});
  if(!ok&&isCurrent(capturedKey)&&busyToken.current===expectedToken)createUnsaved.restore();
 }
 async function save(){if(busyRef.current)return;if(edit.seats!==''&&(!/^\d+$/.test(edit.seats)||Number(edit.seats)<1)){setFormError({kind:'static',text:'席位上限须为正整数，留空表示不限。'});return;}if(!edit.plan.trim()){setFormError({kind:'static',text:'请填写服务方案。'});return;}if(company&&edit.status!==company.status&&edit.status!=='active'){setFormError(null);setConfirmation({kind:'status'});return;}await persist();}
 async function persist(){if(!company||busyRef.current)return;const capturedKey=identity.current,expectedToken=busyToken.current+1,id=company.id,prevPlan=company.plan,nextEdit=edit,trimmedPlan=edit.plan.trim();serviceUnsaved.release();const ok=await mutate(async(isActive)=>{await platformAdminApi.update(id,{status:nextEdit.status,plan:trimmedPlan,seatLimit:nextEdit.seats===''?null:Number(nextEdit.seats)});if(!isActive())return;if(trimmedPlan!==nextEdit.plan)setEdit(e=>({...e,plan:trimmedPlan}));if(trimmedPlan===prevPlan)setCustomPlanMode(false);setConfirmation(null);await reload();if(!isActive())return;toast(uiText('服务设置已保存'));});if(!ok&&isCurrent(capturedKey)&&busyToken.current===expectedToken)serviceUnsaved.restore();}
 const requestCloseDrawer=()=>{if(!busy&&!busyRef.current)serviceUnsaved.guard(()=>{setSelected(null);setFormError(null);});};
 const selectCompany=(id:string)=>{if(id===selected||busy||busyRef.current)return;serviceUnsaved.guard(()=>{setSelected(id);setFormError(null);});};
 const requestCloseCreate=()=>{if(!busy&&!busyRef.current)createUnsaved.guard(()=>{setCreating(false);setFormError(null);setDraft(blank);});};
 const closeConfirmation=()=>{if(!busy&&!busyRef.current){setConfirmation(null);setFormError(null);}};
 const scopeKey=session.sessionKey??session.user?.id??'';
 const savedCustomPlan=company?.plan&&company.plan!==STANDARD_PLAN&&company.plan!==CUSTOM_PLAN_VALUE?company.plan:'';
 const planOptions=[{value:STANDARD_PLAN,label:'标准服务'},...(savedCustomPlan?[{value:savedCustomPlan,label:savedCustomPlan,preserveLabel:true}]:[]),{value:CUSTOM_PLAN_VALUE,label:'自定义'}];
 const selectedPlanOption=customPlanMode?CUSTOM_PLAN_VALUE:edit.plan===STANDARD_PLAN||(savedCustomPlan&&edit.plan===savedCustomPlan)?edit.plan:CUSTOM_PLAN_VALUE;
 const visible=companies.filter(c=>(filter==='all'||c.status===filter)&&`${c.name} ${c.slug} ${c.legalName??''}`.toLowerCase().includes(query.toLowerCase()));
 const companyPagination=useTablePagination(visible.length,JSON.stringify([scopeKey,query,filter]));
 const memberPagination=useTablePagination(members.length,JSON.stringify([scopeKey,selected??'']));
 if(!allowed)return <MistPage><EmptyState icon={ShieldCheck} title={uiText("需要平台管理员身份")}/></MistPage>;
 return <MistPage width="wide"><PageHeader eyebrow={uiText("平台运营")} title={uiText("平台管理")} actions={<><Button onClick={()=>nav?.go('system-settings')}>{uiText("平台设置")}</Button><Button variant="primary" icon={Plus} onClick={()=>{setFormError(null);setDraft(blank);setCreating(true);}}>{uiText("开通公司")}</Button></>}/>
  <StatGrid><StatCard icon={Building2} label={uiText("公司")} value={companies.length}/><StatCard icon={ShieldCheck} label={uiText("运行中")} value={companies.filter(c=>c.status==='active').length}/><StatCard icon={Users} label={uiText("有效成员归属")} value={companies.reduce((n,c)=>n+c.members,0)}/></StatGrid>
  <Toolbar right={<Button icon={RefreshCw} loading={loading} onClick={()=>void reload()}>{uiText("刷新")}</Button>}><TextInput aria-label={uiText("搜索公司")} placeholder={uiText("搜索公司名称或标识")} value={query} onChange={e=>setQuery(e.target.value)}/><Select aria-label={uiText("公司状态")} value={filter} onChange={e=>setFilter(e.target.value)} options={[{value:'all',label:'全部状态'},...statuses]}/></Toolbar>
  {error&&<FailureNotice title={"读取公司失败"} detail={error} />}
  <Card><DataTable ariaLabel={uiText("公司列表")} rows={visible.slice(companyPagination.start,companyPagination.end)} rowKey={c=>c.id} loading={loading} selectedKey={selected} onRowClick={c=>selectCompany(c.id)} columns={[{key:'seats',header:'席位',render:c=>c.seatLimit===null?`${c.members} / ${uiText('不限')}`:<span className={c.members>=c.seatLimit?'mist-tone-warn':undefined}>{c.members} / {c.seatLimit}</span>},{key:'name',header:'公司',render:c=><><b>{c.name}</b><div className="mist-caption"><Mono><span>{c.slug}</span></Mono></div></>},{key:'status',header:'状态',render:c=><Pill tone={c.status==='active'?'ok':c.status==='suspended'?'warn':'neutral'}>{statusLabel(c.status)}</Pill>},{key:'plan',header:'服务方案',render:c=>c.plan===STANDARD_PLAN?uiText('标准服务'):<span>{c.plan}</span>},{key:'action',header:'',render:c=><Button size="sm" onClick={()=>selectCompany(c.id)} aria-label={ui`管理 ${c.name}`}>{uiText("管理")}</Button>}]} empty={<EmptyState title={uiText(query||filter!=='all'?'没有匹配的公司':'尚未开通公司')} description={uiText(query||filter!=='all'?'调整搜索条件后重试。':'开通公司后，在这里管理成员归属与服务状态。')} action={(query||filter!=='all')?<Button variant="quiet" onClick={()=>{setQuery('');setFilter('all');}}>{uiText('清除筛选')}</Button>:undefined}/>} footer={companyPagination.pages>1?<Pagination page={companyPagination.page} pages={companyPagination.pages} onChange={companyPagination.setPage}/>:undefined}/></Card>
  <Drawer open={!!company&&!credentials} onClose={requestCloseDrawer} title={company?<span>{company.name}</span>:uiText('公司管理')} sub={company?.slug?<span>{company.slug}</span>:undefined} size="lg">
   {company&&<div className="mist-col">{formError&&!confirmation&&!creating&&<Banner tone="bad" title={uiText("操作未完成")}>{renderFormError(formError)}</Banner>}
    <KeyValue items={[{label:'法定名称',value:legalName||company.legalName||uiText('尚未填写')},{label:'开通日期',value:new Date(company.createdAt).toLocaleDateString(interfaceLocale(),{timeZone:'Asia/Shanghai',})}]}/>
    <Card><CardHeader title={uiText("公司后台")}/><div className="mist-card-body"><Button variant="primary" icon={ShieldCheck} loading={busy} data-ai-sensitive="true" onClick={()=>{const companyId=company.id;serviceUnsaved.guard(()=>{const capturedKey=identity.current,expectedToken=busyToken.current+1;serviceUnsaved.release();void mutate(async(isActive)=>{await enterCompanyManagement(companyId);if(!isActive())return;nav?.go('admin-panel');}).then(ok=>{if(!ok&&isCurrent(capturedKey)&&busyToken.current===expectedToken)serviceUnsaved.restore();});});}}>{uiText("进入公司后台")}</Button></div></Card>
    <Card><CardHeader title={uiText("服务设置")}/><div className="mist-card-body"><FormGrid cols={2}><Field label={uiText("状态")}><Select aria-label={uiText("服务状态")} disabled={busy} value={edit.status} onChange={e=>setEdit({...edit,status:e.target.value})} options={statuses}/></Field><Field label={uiText("服务方案")}><Select aria-label={uiText("服务方案")} disabled={busy} value={selectedPlanOption} onChange={e=>{const next=e.target.value;if(next===CUSTOM_PLAN_VALUE){setCustomPlanMode(true);setEdit({...edit,plan:edit.plan===STANDARD_PLAN?(savedCustomPlan||''):edit.plan});}else{setCustomPlanMode(false);setEdit({...edit,plan:next});}}} options={planOptions}/></Field>{selectedPlanOption===CUSTOM_PLAN_VALUE&&<Field label={uiText("自定义服务方案")}><TextInput aria-label={uiText("自定义服务方案")} disabled={busy} maxLength={80} value={edit.plan} onChange={e=>setEdit({...edit,plan:e.target.value})}/></Field>}<Field label={uiText("席位上限")} hint={uiText("留空表示不限；按有效公司成员计数。")}><TextInput aria-label={uiText("席位上限")} disabled={busy} type="number" min={1} value={edit.seats} onChange={e=>setEdit({...edit,seats:e.target.value})}/></Field></FormGrid><Button loading={busy} onClick={()=>void save()}>{uiText("保存服务设置")}</Button></div></Card>
    <Card><CardHeader title={uiText("公司成员")} tools={<Button size="sm" icon={RefreshCw} loading={membersLoading} onClick={()=>void reloadMembers()}>{uiText("刷新成员")}</Button>}/><div className="mist-card-body"><FormGrid cols={2}><TextInput aria-label={uiText("添加成员邮箱")} disabled={busy} placeholder={uiText("已有账号邮箱")} maxLength={254} value={memberEmail} onChange={e=>setMemberEmail(e.target.value)}/><Button disabled={!memberEmail.trim()} loading={busy} data-ai-sensitive="true" onClick={()=>{const companyId=company.id,email=memberEmail.trim();void mutate(async(isActive)=>{await platformAdminApi.addMember(companyId,email);if(!isActive())return;if(selectedRef.current===companyId)setMemberEmail('');await reloadMembers();if(!isActive())return;await reload();if(!isActive())return;toast(uiText('成员已加入公司'));});}}>{uiText("加入公司")}</Button></FormGrid></div>
     <DataTable ariaLabel={uiText("公司成员")} rows={members.slice(memberPagination.start,memberPagination.end)} rowKey={m=>m.userId} loading={membersLoading} columns={[{key:'name',header:'成员',render:m=><>{m.displayName}<div className="mist-caption">{m.email}</div></>},{key:'job',header:'业务岗位',render:m=>m.jobTitle||uiText('未设置')},{key:'admin',header:'系统管理',render:m=>m.companyAdministrator?uiText('公司管理员'):'—'},{key:'state',header:'归属状态',render:m=>{const state=memberState(m);return <Pill tone={state.tone}>{uiText(state.label)}</Pill>;}},{key:'mail',header:'邀请邮件',render:m=>m.memberStatus==='active'?<Button size="sm" disabled={busy} onClick={()=>{const companyId=company.id,userId=m.userId,email=m.email;void mutate(async(isActive)=>{const r=await platformAdminApi.resendMember(companyId,userId);if(!isActive())return;setCredentials({email,invitation:r.invitation});});}}>{uiText("重发邀请")}</Button>:null},{key:'action',header:'',render:m=>m.memberStatus==='active'?<Button size="sm" variant="quiet" disabled={busy} onClick={()=>{setFormError(null);setConfirmation({kind:'member',member:m});}} aria-label={ui`移出 ${m.displayName}`}>{uiText("移出公司")}</Button>:<Button size="sm" disabled={busy} data-ai-sensitive="true" onClick={()=>{const companyId=company.id,email=m.email;void mutate(async(isActive)=>{await platformAdminApi.addMember(companyId,email);if(!isActive())return;await reloadMembers();if(!isActive())return;await reload();});}}>{uiText("恢复归属")}</Button>}]} empty={<EmptyState title={uiText("暂无成员")} compact/>} footer={memberPagination.pages>1?<Pagination page={memberPagination.page} pages={memberPagination.pages} onChange={memberPagination.setPage}/>:undefined}/>
    </Card></div>}
  </Drawer>
  <Dialog open={creating} onClose={requestCloseCreate} title={uiText("开通公司")} footer={<><Button disabled={busy} onClick={requestCloseCreate}>{uiText("取消")}</Button><Button variant="primary" loading={busy} onClick={()=>void create()}>{uiText("确认开通")}</Button></>}>
   {formError&&<Banner tone="bad" title={uiText("未开通")}>{renderFormError(formError)}</Banner>}<FormGrid cols={2}>
    <Field label={uiText("公司名称")} required><TextInput aria-label={uiText("公司名称")} disabled={busy} maxLength={120} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></Field>
    <Field label={uiText("公司标识")} required hint={uiText("3–50 位小写字母、数字或连字符。")}><TextInput aria-label={uiText("公司标识")} disabled={busy} maxLength={50} value={draft.slug} onChange={e=>setDraft({...draft,slug:e.target.value})}/></Field>
    <Field label={uiText("公司管理员姓名")} required><TextInput aria-label={uiText("公司管理员姓名")} disabled={busy} maxLength={120} value={draft.ownerName} onChange={e=>setDraft({...draft,ownerName:e.target.value})}/></Field>
    <Field label={uiText("管理员登录邮箱")} required><TextInput aria-label={uiText("管理员登录邮箱")} disabled={busy} type="email" maxLength={254} value={draft.ownerEmail} onChange={e=>setDraft({...draft,ownerEmail:e.target.value})}/></Field>
    <Field label={uiText("业务岗位")}><Select aria-label={uiText("业务岗位")} disabled={busy} value={draft.ownerRoleCode??''} options={businessJobs} onChange={e=>setDraft({...draft,ownerRoleCode:e.target.value})}/></Field>
    <Field label={uiText("账号开通方式")}><Select aria-label={uiText("账号开通方式")} disabled={busy} value={draft.deliveryMode??'invite'} options={[{value:'invite',label:'邮件邀请'},{value:'password',label:'设置初始密码'}]} onChange={e=>setDraft({...draft,deliveryMode:e.target.value as 'invite'|'password',initialPassword:''})}/></Field>
    {draft.deliveryMode==='password'&&<Field label={uiText("初始密码")} required><TextInput aria-label={uiText("初始密码")} disabled={busy} type="password" autoComplete="new-password" value={draft.initialPassword??''} onChange={e=>setDraft({...draft,initialPassword:e.target.value})}/></Field>}
   </FormGrid>
  </Dialog>
  <Dialog open={!!confirmation} onClose={closeConfirmation} title={uiText(confirmation?.kind==='member'?'移出公司':'更改公司状态')} tone="warn" description={confirmation?.kind==='member'?ui`确认将 ${confirmation.member?.displayName} 移出 ${company?.name}？其现有公司访问将立即失效。`:ui`确认将 ${company?.name} 设为${uiText(statusLabel(edit.status))}？该公司的现有访问将立即失效。`} preserveDescription footer={<><Button disabled={busy} onClick={closeConfirmation}>{uiText("取消")}</Button><Button variant="danger" loading={busy} onClick={()=>{if(confirmation?.kind==='status')void persist();else if(company&&confirmation?.member){const companyId=company.id,userId=confirmation.member.userId;void mutate(async(isActive)=>{await platformAdminApi.removeMember(companyId,userId);if(!isActive())return;setConfirmation(null);await reloadMembers();if(!isActive())return;await reload();});}}}>{uiText("确认")}</Button></>}>
   {formError&&<Banner tone="bad" title={uiText("操作未完成")}>{renderFormError(formError)}</Banner>}
  </Dialog>
  <Dialog open={!!credentials} onClose={()=>setCredentials(null)} title={uiText(credentials?.invitation.status==='manual'?"公司账号已开通":"公司账号邀请")} description={credentials?.invitation.status==='manual'?undefined:uiText(credentials?.invitation.message)} footer={<Button onClick={()=>setCredentials(null)}>{uiText("关闭")}</Button>}><KeyValue items={[{label:'账号',value:credentials?.email??''},{label:credentials?.invitation.status==='manual'?'登录方式':'邮件状态',value:uiText(credentials?.invitation.status==='manual'?'使用初始密码登录':credentials?.invitation.status==='sent'?'已提交发送':'未确认发送，请检查后重发')}]}/></Dialog>
  {createUnsaved.dialog}
  {serviceUnsaved.dialog}
 </MistPage>;
}
