import { LoadingRows } from '../PageLoading';
import { interfaceLocale } from '../../../../services/interfaceLanguage';
import { uiText, ui } from '../../../../services/interfaceLanguage';
import React from 'react';
import { Building2, History, RefreshCw, Shield, Sparkles, Users } from 'lucide-react';
import { FormFooter, Banner, Button, Card, DataTable, Dialog, EmptyState, Field, FormGrid, FormSection, MistPage, PageHeader, Pill, KeyValue, Mono, TextInput, VerticalSteps } from '../../../../components/mist';
import { PageNavigationGuardContext, runPageNavigationGuards, type PageNavigationGuard } from '../../../../components/mist/pageNavigation';
import { useMistSession } from '../runtime/auth';
import { useNav } from '../nav';
import { platformAdminApi, type PlatformAudit, type PlatformDefaults, type Invitation, type PlatformStaff } from '../runtime/platformAdmin';
import { ChangePasswordRow, LogoutAllRow } from './ChangePassword';
import { PlatformAiProvidersPanel } from './modules/PlatformAiProviders';
import { FailureNotice } from '../runtime/FailureNotice';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
const actions:Record<string,string>={'platform.company.create':'开通公司','platform.company.update':'调整公司服务','platform.company.member.add':'添加公司成员','platform.company.member.remove':'移出公司成员','platform.settings.update':'更新开户默认设置','platform.staff.update':'调整平台人员状态','platform.staff.create':'新增平台人员','platform.ai.provider.create':'添加平台 AI 服务','platform.ai.provider.update':'调整平台 AI 服务','platform.ai.provider.delete':'删除平台 AI 服务','platform.ai.provider.order':'调整平台 AI 调用顺序','platform_company_enter':'进入公司后台','platform_company_exit':'退出公司后台','platform.company.settings.update':'调整公司设置','platform_company_settings_update':'调整公司设置'};
const errorText=(e:unknown)=>e instanceof Error?e.message:'操作失败，请重试。';
const formatPlatformTime=(raw:string|null|undefined,empty='—')=>{
 if(!raw)return empty;
 const ms=Date.parse(raw);
 return Number.isFinite(ms)?new Date(ms).toLocaleString(interfaceLocale(),{timeZone:'Asia/Shanghai',hour12:false}):empty;
};
const invitationStatusLabel=(status?:Invitation['status'])=>{
 if(status==='sent')return '已提交发送';
 if(status==='accepted')return '已接受邀请';
 if(status==='sending')return '正在发送';
 if(status==='unconfirmed')return '发送待确认，请检查后重发';
 if(status==='cooldown')return '发送过于频繁，请稍后重发';
 if(status==='unavailable')return '邮件服务暂不可用，请检查配置后重发';
 if(status==='manual')return '使用初始密码登录';
 return '尚未发送';
};
const invitationRowLabel=(status?:Invitation['status'])=>{
 if(status==='accepted')return '已设置密码';
 if(status==='sent')return '邮件已提交';
 if(status==='unconfirmed')return '发送待确认';
 if(status==='sending')return '发送中';
 if(status==='cooldown')return '等待重发';
 if(status==='unavailable')return '未发出';
 return '尚未发送';
};
export function PlatformSettingsPage(){
 const session=useMistSession(),nav=useNav(),allowed=session.user?.platformRole==='platform_admin';
 const [section,setSection]=React.useState('defaults'),[defaults,setDefaults]=React.useState<PlatformDefaults|null>(null),[plan,setPlan]=React.useState(''),[seats,setSeats]=React.useState('');
 const [staff,setStaff]=React.useState<PlatformStaff[]>([]),[logs,setLogs]=React.useState<PlatformAudit[]>([]),[page,setPage]=React.useState(1),[total,setTotal]=React.useState(0);
 const [loading,setLoading]=React.useState(false),[busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),[modalError,setModalError]=React.useState(''),[notice,setNotice]=React.useState(''),[target,setTarget]=React.useState<PlatformStaff|null>(null);
 const [creating,setCreating]=React.useState(false),[staffDraft,setStaffDraft]=React.useState({displayName:'',email:''}),[credentials,setCredentials]=React.useState<{id:string;email:string;invitation:Invitation}|null>(null);
 const scope=React.useRef(session.sessionKey);scope.current=session.sessionKey;
 const mountedRef=React.useRef(true);
 const manualAbortRef=React.useRef<AbortController|null>(null);
 const reloadSeqRef=React.useRef(0);
 const sectionRef=React.useRef(section);sectionRef.current=section;
 const pageRef=React.useRef(page);pageRef.current=page;
 const pendingPageResetRef=React.useRef(false);
 const busyRef=React.useRef(false),busyToken=React.useRef(0);
 React.useEffect(()=>{mountedRef.current=true;return()=>{mountedRef.current=false;reloadSeqRef.current++;busyToken.current++;busyRef.current=false;manualAbortRef.current?.abort();manualAbortRef.current=null;};},[]);
 const defaultsDirty=allowed&&!!defaults&&section==='defaults'&&(plan!==defaults.plan||seats!==(defaults.seatLimit===null?'':String(defaults.seatLimit)));
 const defaultsUnsaved=useUnsavedGuard({dirty:defaultsDirty});
 const prevAuthScopeRef=React.useRef(`${session.sessionKey}\0${allowed?1:0}`);
 React.useEffect(()=>{
  const nextAuthScope=`${session.sessionKey}\0${allowed?1:0}`;
  if(prevAuthScopeRef.current===nextAuthScope&&allowed)return;
  prevAuthScopeRef.current=nextAuthScope;
  pendingPageResetRef.current=allowed&&pageRef.current!==1;
  reloadSeqRef.current++;
  manualAbortRef.current?.abort();manualAbortRef.current=null;
  busyToken.current++;busyRef.current=false;setBusy(false);setLoading(false);
  setCreating(false);setCredentials(null);setDefaults(null);setStaff([]);setLogs([]);setPage(1);setTotal(0);setTarget(null);setNotice('');setError('');setModalError('');
  defaultsUnsaved.release();
 },[session.sessionKey,allowed,defaultsUnsaved.release]);
 const parentRegisterGuard=React.useContext(PageNavigationGuardContext);
 const childGuardsRef=React.useRef<PageNavigationGuard[]>([]);
 const registerChildGuard=React.useCallback((guard:PageNavigationGuard)=>{
  childGuardsRef.current.push(guard);
  const unregisterParent=parentRegisterGuard?.(guard);
  return()=>{
   childGuardsRef.current=childGuardsRef.current.filter(g=>g!==guard);
   unregisterParent?.();
  };
 },[parentRegisterGuard]);
 const guardSectionLeave=React.useCallback((proceed:()=>void)=>{
  defaultsUnsaved.guard(()=>{
   runPageNavigationGuards(childGuardsRef.current,proceed,()=>defaultsUnsaved.restore());
  });
 },[defaultsUnsaved]);
 const reload=React.useCallback(async(signal?:AbortSignal)=>{if(!allowed||section==='security'||section==='ai')return;const key=session.sessionKey;const seq=++reloadSeqRef.current;let activeSignal=signal;let localController:AbortController|null=null;if(!activeSignal){manualAbortRef.current?.abort();localController=new AbortController();manualAbortRef.current=localController;activeSignal=localController.signal;}const live=()=>mountedRef.current&&scope.current===key&&reloadSeqRef.current===seq&&!activeSignal?.aborted;setLoading(true);setError('');try{
  if(section==='defaults'){const r=await platformAdminApi.settings(activeSignal);if(live()){setDefaults(r.defaults);setPlan(r.defaults.plan);setSeats(r.defaults.seatLimit===null?'':String(r.defaults.seatLimit));}}
  else if(section==='staff'){const r=await platformAdminApi.staff(activeSignal);if(live())setStaff(r.staff);}
  else{const r=await platformAdminApi.audit(page,activeSignal);if(live()){setLogs(r.logs);setTotal(r.total);}}
 }catch(e){if(live())setError(errorText(e));}finally{if(localController&&manualAbortRef.current===localController)manualAbortRef.current=null;if(live())setLoading(false);}},[allowed,section,page,session.sessionKey]);
 React.useEffect(()=>{if(!allowed)return;if(pendingPageResetRef.current){pendingPageResetRef.current=false;return;}if(busyRef.current)return;manualAbortRef.current?.abort();manualAbortRef.current=null;reloadSeqRef.current++;busyToken.current++;busyRef.current=false;setBusy(false);setCreating(false);setCredentials(null);setDefaults(null);setStaff([]);setLogs([]);setTarget(null);setNotice('');setError('');setModalError('');const c=new AbortController();void reload(c.signal);return()=>{c.abort();manualAbortRef.current?.abort();manualAbortRef.current=null;};},[reload,allowed]);
 async function save(){if(!defaults||busyRef.current)return;if(!plan.trim()||plan.trim().length>80||(seats!==''&&(!/^\d+$/.test(seats)||!Number.isSafeInteger(Number(seats))||Number(seats)<1))){setError('请填写服务方案，席位须为正整数，留空表示不限。');return;}
  const token=++busyToken.current;busyRef.current=true;const key=session.sessionKey;setBusy(true);setError('');setNotice('');defaultsUnsaved.release();try{const r=await platformAdminApi.saveSettings({...defaults,plan:plan.trim(),seatLimit:seats===''?null:Number(seats)});if(mountedRef.current&&scope.current===key){setDefaults(r.defaults);setPlan(r.defaults.plan);setSeats(r.defaults.seatLimit===null?'':String(r.defaults.seatLimit));setNotice('开户默认设置已保存，仅用于之后新开通的公司。');}}catch(e){if(mountedRef.current&&scope.current===key){defaultsUnsaved.restore();setError(errorText(e));}}finally{if(busyToken.current===token)busyRef.current=false;if(mountedRef.current&&scope.current===key)setBusy(false);}}
 async function createStaff(){if(busyRef.current)return;const token=++busyToken.current;busyRef.current=true;const key=session.sessionKey;setBusy(true);setModalError('');try{const r=await platformAdminApi.createStaff(staffDraft);if(mountedRef.current&&scope.current===key){setCreating(false);setStaffDraft({displayName:'',email:''});setCredentials({id:r.staff.id,email:r.staff.email!,invitation:r.invitation});if(sectionRef.current==='staff'){manualAbortRef.current?.abort();const listAbort=new AbortController();manualAbortRef.current=listAbort;try{const list=await platformAdminApi.staff(listAbort.signal);if(mountedRef.current&&scope.current===key&&sectionRef.current==='staff'&&!listAbort.signal.aborted)setStaff(list.staff);}catch(refreshErr){if(mountedRef.current&&scope.current===key&&sectionRef.current==='staff'&&!listAbort.signal.aborted)setError(errorText(refreshErr));}finally{if(manualAbortRef.current===listAbort)manualAbortRef.current=null;}}}}catch(e){if(mountedRef.current&&scope.current===key)setModalError(errorText(e));}finally{if(busyToken.current===token)busyRef.current=false;if(mountedRef.current&&scope.current===key)setBusy(false);}}
 async function changeStaff(){if(!target||busyRef.current)return;const token=++busyToken.current;busyRef.current=true;const key=session.sessionKey;setBusy(true);setModalError('');try{await platformAdminApi.updateStaff(target.id,target.status==='active'?'disabled':'active');if(mountedRef.current&&scope.current===key){setTarget(null);await reload();}}catch(e){if(mountedRef.current&&scope.current===key)setModalError(errorText(e));}finally{if(busyToken.current===token)busyRef.current=false;if(mountedRef.current&&scope.current===key)setBusy(false);}}
 async function resendStaff(s:PlatformStaff){if(busyRef.current)return;const token=++busyToken.current;busyRef.current=true;const key=session.sessionKey;setBusy(true);setError('');try{const r=await platformAdminApi.resendStaff(s.id);if(mountedRef.current&&scope.current===key)setCredentials({id:s.id,email:s.email!,invitation:r.invitation});}catch(e){if(mountedRef.current&&scope.current===key)setError(errorText(e));}finally{if(busyToken.current===token)busyRef.current=false;if(mountedRef.current&&scope.current===key)setBusy(false);}}
 if(!allowed)return <MistPage><EmptyState icon={Shield} title={uiText("需要平台管理员身份")} description={uiText("公司人员不能管理平台设置。")}/></MistPage>;
 return <MistPage><PageHeader eyebrow={uiText("Sylway Cloud · 平台运营")} title={uiText("平台设置")} actions={<Button onClick={()=>nav?.go('platform-admin')}>{uiText("公司服务管理")}</Button>}/>
  {error&&<FailureNotice title="平台设置未完成" detail={error} retry={busy?undefined:()=>void reload()} retryLabel="重新读取" />}{notice&&<Banner variant="status" tone="ok" title={uiText(notice)}/>}
  <div className="mist-wizard"><VerticalSteps mode="page" current={section} onSelect={value=>{if(!busy&&value!==section)guardSectionLeave(()=>setSection(value));}} steps={[{id:'defaults',label:'开户默认设置',icon:Building2},{id:'ai',label:'平台 AI 模型',icon:Sparkles},{id:'staff',label:'平台人员',icon:Users},{id:'audit',label:'操作记录',icon:History},{id:'security',label:'账号安全',icon:Shield}]}/><PageNavigationGuardContext.Provider value={registerChildGuard}><Card>
   {section==='defaults'&&<><FormSection title={uiText("开户默认设置")} description={uiText("新开通公司时采用；已有公司的方案和席位保持原值，可在公司服务管理中逐家调整。")}>{defaults ? <FormGrid cols={2}><Field label={uiText("默认服务方案")}><TextInput aria-label={uiText("默认服务方案")} value={plan} disabled={busy||loading||!defaults} onChange={e=>setPlan(e.target.value)}/></Field><Field label={uiText("默认席位上限")} hint={uiText("留空表示不限，按有效公司成员计数。")}><TextInput aria-label={uiText("默认席位上限")} type="number" min={1} value={seats} disabled={busy||loading||!defaults} onChange={e=>setSeats(e.target.value)}/></Field></FormGrid> : !error ? <LoadingRows label="正在读取…" rows={2} /> : null}</FormSection>{defaults && <FormFooter><span className="mist-note">{uiText(loading?'正在读取…':'保存后对新开户生效')}</span><span className="mist-spacer"/><Button variant="primary" loading={busy} disabled={loading||!defaults} onClick={()=>void save()}>{uiText("保存开户设置")}</Button></FormFooter>}</>}
   {section==='ai'&&<PlatformAiProvidersPanel sessionKey={session.sessionKey}/>}
   {section==='staff'&&<FormSection title={uiText("平台人员")}><div className="mist-row"><Button size="sm" icon={RefreshCw} onClick={()=>void reload()} loading={loading}>{uiText("刷新人员")}</Button><span className="mist-spacer"/><Button variant="primary" disabled={busy} onClick={()=>{setStaffDraft({displayName:'',email:''});setModalError('');setCreating(true);}}>{uiText("新增平台人员")}</Button></div><DataTable ariaLabel={uiText("平台人员")} minWidth={680} rows={staff} rowKey={s=>s.id} loading={loading} columns={[{key:'name',header:'人员',render:s=><>{s.displayName}<div className="mist-caption">{s.email}</div></>},{key:'status',header:'状态',render:s=><Pill tone={s.status==='active'?'ok':'neutral'}>{uiText(s.status==='active'?'在用':'已停用')}</Pill>},{key:'invite',header:'邀请',render:s=>invitationRowLabel(s.invitation?.status)},{key:'login',header:'最近登录',hideOnMobile:true,render:s=>formatPlatformTime(s.lastLoginAt,'尚未登录')},{key:'mail',header:'',render:s=>s.id!==session.user?.id&&s.status==='active'?<Button size="sm" disabled={busy} onClick={()=>void resendStaff(s)}>{uiText("重发邀请")}</Button>:null},{key:'action',header:'',render:s=><Button size="sm" disabled={busy||s.id===session.user?.id} onClick={()=>{setModalError('');setTarget(s);}}>{uiText(s.id===session.user?.id?'当前账号':s.status==='active'?'停用':'启用')}</Button>}]} empty={<EmptyState title={uiText("暂无平台人员")} compact/>}/></FormSection>}
   {section==='audit'&&<FormSection title={uiText("平台操作记录")}><DataTable ariaLabel={uiText("平台操作记录")} rows={logs} rowKey={l=>l.id} loading={loading} columns={[{key:'time',header:'时间',render:l=>formatPlatformTime(l.createdAt)},{key:'actor',header:'操作人',preserveCell:true,render:l=>l.actor.displayName},{key:'action',header:'操作',render:l=>Object.hasOwn(actions,l.action)?actions[l.action]:l.action},{key:'target',header:'对象编号',hideOnMobile:true,preserveCell:true,render:l=>l.targetId||'—'}]} empty={<EmptyState title={uiText("暂无平台操作记录")} compact/>}/><div className="mist-row"><span className="mist-note">{uiText("共 ")}{total}{uiText(" 条 · 第 ")}{page}{uiText(" 页")}</span><span className="mist-spacer"/><Button disabled={loading||page<=1} onClick={()=>setPage(p=>p-1)}>{uiText("上一页")}</Button><Button disabled={loading||page*30>=total} onClick={()=>setPage(p=>p+1)}>{uiText("下一页")}</Button></div></FormSection>}
   {section==='security'&&<FormSection title={uiText("当前平台账号安全")}><ChangePasswordRow/><LogoutAllRow/></FormSection>}
  </Card></PageNavigationGuardContext.Provider></div><Dialog open={!!target} onClose={()=>{if(!busyRef.current){setTarget(null);setModalError('');}}} tone={target?.status==='active'?'bad':'warn'} title={uiText(target?.status==='active'?'停用平台人员':'启用平台人员')} description={target?.status==='active'?ui`停用 ${target.displayName} 后，其平台访问将立即失效。`:ui`确认恢复 ${target?.displayName} 的平台管理权限？`} preserveDescription footer={<><Button disabled={busy} onClick={()=>{setTarget(null);setModalError('');}}>{uiText("取消")}</Button><Button variant={target?.status==='active'?'danger':'primary'} loading={busy} onClick={()=>void changeStaff()}>{uiText("确认")}</Button></>}>
  {modalError&&<Banner tone="bad" title={uiText(modalError)}/>}</Dialog>
 <Dialog open={creating} onClose={()=>{if(!busyRef.current){setCreating(false);setModalError('');}}} title={uiText("新增平台人员")} description={uiText("新账号具有平台管理员权限。")} footer={<><Button disabled={busy} onClick={()=>{setCreating(false);setModalError('');}}>{uiText("取消")}</Button><Button variant="primary" loading={busy} disabled={busy||!staffDraft.displayName.trim()||!staffDraft.email.trim()} title={!staffDraft.displayName.trim()||!staffDraft.email.trim()?uiText('请填写姓名和独立工作邮箱'):undefined} onClick={()=>void createStaff()}>{uiText("创建平台账号")}</Button></>}>
 {modalError&&<Banner tone="bad" title={uiText(modalError)}/>}<fieldset className="mist-form-lock" disabled={busy}><FormGrid cols={1}><Field label={uiText("姓名")} required><TextInput aria-label={uiText("平台人员姓名")} disabled={busy} value={staffDraft.displayName} onChange={e=>setStaffDraft({...staffDraft,displayName:e.target.value})}/></Field><Field label={uiText("独立工作邮箱")} required><TextInput aria-label={uiText("平台人员邮箱")} type="email" disabled={busy} value={staffDraft.email} onChange={e=>setStaffDraft({...staffDraft,email:e.target.value})}/></Field></FormGrid></fieldset></Dialog>
 <Dialog open={!!credentials} onClose={()=>setCredentials(null)} title={uiText("平台账号邀请")} description={uiText(credentials?.invitation.message)} footer={<Button onClick={()=>setCredentials(null)}>{uiText("关闭")}</Button>}><KeyValue items={[{label:'工作邮箱',value:credentials?.email??''},{label:'邮件状态',value:invitationStatusLabel(credentials?.invitation.status)}]}/></Dialog>
 {defaultsUnsaved.dialog}
 </MistPage>;
}
