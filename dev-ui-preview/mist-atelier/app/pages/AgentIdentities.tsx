import React from 'react';import {Bot,Copy,Plus,RefreshCw} from 'lucide-react';
import {Banner,Button,DataTable,Dialog,EmptyState,Field,FormGrid,KeyValue,Pill,Select,Switch,TextInput,useToast} from '../../../../components/mist';
import {uiText,interfaceLocale} from '../../../../services/interfaceLanguage';
import {useMistSession} from '../runtime/auth';import {mistApiRequest,useMistWorkspace} from '../runtime/workspace';
import type {AgentIdentityPage,AgentIdentityView,AgentIdentityEvent} from '../../../../server/src/shared/mistAgentIdentities';
import {AGENT_CLIENTS,agentClientConfig,agentConnectionEndpoint,type AgentClient} from './AgentConnections';
import { FailureNotice } from '../runtime/FailureNotice';
import { useUnsavedGuard } from './modules/useUnsavedGuard';
const date=(v:string)=>{const ms=Date.parse(v);return Number.isFinite(ms)?new Date(ms).toLocaleString(interfaceLocale(),{timeZone:'Asia/Shanghai', year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'—';};
const states:Record<AgentIdentityView['state'],string>={pending:'待责任人启用',active:'凭据有效',disabled:'已停用',revoked:'已撤销',expired:'已过期',invalid:'已失效'};
const actions:Record<AgentIdentityEvent['action'],string>={created:'新建',configured:'配置',issued:'签发密钥',revoked:'撤销密钥'};
const positiveVersion=(v:unknown):number|undefined=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1?v:undefined;
type ConfigPlan={id:string;name:string;ownerId:string;ownerName:string;mode:'read'|'operate';enabled:boolean;version:number;requestId:string};
type Plan=({kind:'create'}&ConfigPlan)|({kind:'configure'}&ConfigPlan)|{kind:'issue';row:AgentIdentityView;requestId:string}|{kind:'revoke';row:AgentIdentityView;requestId:string;version?:number};
export function AgentIdentities({management=false}:{management?:boolean}){const s=useMistSession(),w=useMistWorkspace(),endpoint=agentConnectionEndpoint(location.origin);if(!endpoint)return <EmptyState title={uiText('请在公司网页中管理连接')}/>;return w.workspace?<IdentityPanel key={JSON.stringify([s.sessionKey,s.user?.id,w.workspace.id,management])} workspaceId={w.workspace.id} endpoint={endpoint} management={management}/>:<EmptyState title={uiText('尚未进入公司')}/>;}
function IdentityPanel({workspaceId,endpoint,management}:{workspaceId:string;endpoint:string;management:boolean}){
 const base='/api/mist/workspaces/'+encodeURIComponent(workspaceId)+'/agent-identities',toast=useToast();
 const [page,setPage]=React.useState<AgentIdentityPage>({items:[],owners:[],canManage:false,nextCursor:null}),[loading,setLoading]=React.useState(true),[error,setError]=React.useState('');
 const [plan,setPlan]=React.useState<Plan|null>(null),[busy,setBusy]=React.useState(false),[attempted,setAttempted]=React.useState(false),[failure,setFailure]=React.useState(''),[credential,setCredential]=React.useState<{identity:AgentIdentityView;token:string}|null>(null),[confirmCloseCredential,setConfirmCloseCredential]=React.useState(false),[client,setClient]=React.useState<AgentClient>('json');
 const [history,setHistory]=React.useState<{row:AgentIdentityView;items:AgentIdentityEvent[];nextCursor:string|null;loading:boolean;error:string}|null>(null),historySequence=React.useRef(0),historyAbort=React.useRef<AbortController|null>(null),historyLoadingRef=React.useRef(false);
 const closeHistory=()=>{historySequence.current++;historyAbort.current?.abort();historyAbort.current=null;historyLoadingRef.current=false;setHistory(null);};
 const loadHistory=async(row:AgentIdentityView,cursor?:string)=>{
  if(cursor&&historyLoadingRef.current)return;
  historyAbort.current?.abort();
  const abort=new AbortController();
  historyAbort.current=abort;
  historyLoadingRef.current=true;
  const serial=++historySequence.current;
  setHistory(prior=>({row,items:cursor?prior?.items??[]:[],nextCursor:cursor?(prior?.nextCursor??null):null,loading:true,error:''}));
  try{
   const result=await mistApiRequest(base+'/'+encodeURIComponent(row.id)+'/history'+(cursor?'?'+new URLSearchParams({cursor}):''),{signal:abort.signal});
   if(alive.current&&serial===historySequence.current){
    setHistory(prior=>{
     const prevItems=cursor?prior?.items??[]:[];
     const seen=new Set(prevItems.map(item=>item.version));
     const merged=[...prevItems,...(result.items as AgentIdentityEvent[]).filter(item=>!seen.has(item.version))];
     return {row,items:merged,nextCursor:result.nextCursor??null,loading:false,error:''};
    });
   }
  }catch(e){
   if(!alive.current||abort.signal.aborted||serial!==historySequence.current)return;
   setHistory(prior=>({row,items:prior?.items??[],nextCursor:cursor?(prior?.nextCursor??null):null,loading:false,error:e instanceof Error?e.message:'操作记录读取失败'}));
  }finally{
   if(serial===historySequence.current){historyLoadingRef.current=false;if(historyAbort.current===abort)historyAbort.current=null;}
  }
 };
 const alive=React.useRef(true),busyRef=React.useRef(false),sequence=React.useRef(0),operation=React.useRef(0),readAbort=React.useRef<AbortController|null>(null),writeAbort=React.useRef<AbortController|null>(null);
 const load=React.useCallback(async(after:string|null=null)=>{const serial=++sequence.current;readAbort.current?.abort();const abort=new AbortController();readAbort.current=abort;setLoading(true);setError('');
  try{const result=await mistApiRequest(base+'?'+new URLSearchParams({scope:management?'company':'mine',...(after?{cursor:after}:{})}),{signal:abort.signal});if(alive.current&&serial===sequence.current)setPage(previous=>after?{...result,items:[...previous.items,...result.items.filter((item:AgentIdentityView)=>!previous.items.some(p=>p.id===item.id))]}:result);}
  catch(e){if(!alive.current||abort.signal.aborted||serial!==sequence.current)return;setError(e instanceof Error?e.message:'Agent身份读取失败');if([401,403,404].includes((e as any)?.status)){setPage({items:[],owners:[],canManage:false,nextCursor:null});setCredential(null);setConfirmCloseCredential(false);setPlan(null);historySequence.current++;historyAbort.current?.abort();historyAbort.current=null;historyLoadingRef.current=false;setHistory(null);}}
  finally{if(alive.current&&serial===sequence.current)setLoading(false);}
 },[base,management]);
 React.useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;busyRef.current=false;historyLoadingRef.current=false;sequence.current++;operation.current++;historySequence.current++;readAbort.current?.abort();writeAbort.current?.abort();historyAbort.current?.abort();};},[load]);
 React.useEffect(()=>{if((!management||!page.canManage)&&!busyRef.current)setPlan(cur=>cur&&(cur.kind==='create'||cur.kind==='configure')?null:cur);},[management,page.canManage]);
 const config=plan&&(plan.kind==='create'||plan.kind==='configure')?plan:null;
 const planSnapshotRef=React.useRef<string>('');
 const planDirty=Boolean(config&&JSON.stringify({kind:config.kind,name:config.name,ownerId:config.ownerId,mode:config.mode,enabled:config.enabled})!==planSnapshotRef.current);
 const unsaved=useUnsavedGuard({dirty:planDirty});
 const closeNow=()=>{operation.current++;writeAbort.current?.abort();unsaved.release();setPlan(null);setCredential(null);setConfirmCloseCredential(false);setFailure('');if(attempted)void load();};
 const close=()=>{if(busyRef.current||busy)return;unsaved.guard(closeNow);};
 const dismissCredential=()=>{setConfirmCloseCredential(false);setCredential(null);setFailure('');};
 const begin=(next:Plan)=>{setAttempted(false);setFailure('');setCredential(null);setConfirmCloseCredential(false);planSnapshotRef.current=(next.kind==='create'||next.kind==='configure')?JSON.stringify({kind:next.kind,name:next.name,ownerId:next.ownerId,mode:next.mode,enabled:next.enabled}):'';setPlan(next);};
 const submit=async()=>{if(!plan||busyRef.current||busy)return;if((plan.kind==='create'||plan.kind==='configure')&&(!management||!page.canManage))return;if((plan.kind==='create'||plan.kind==='configure')&&(!plan.name.trim()||!plan.ownerId)){setFailure('请填写Agent名称并选择责任人');return;}
  const serial=++operation.current,abort=new AbortController();writeAbort.current=abort;busyRef.current=true;setBusy(true);setAttempted(true);setFailure('');
  if(planDirty)unsaved.release();
  let url=base,body:any;
  if(plan.kind==='create')body={id:plan.id,name:plan.name,ownerId:plan.ownerId,mode:plan.mode};
  else if(plan.kind==='configure'){url+='/'+encodeURIComponent(plan.id)+'/configure';body={requestId:plan.requestId,version:plan.version,name:plan.name,ownerId:plan.ownerId,mode:plan.mode,enabled:plan.enabled};}
  else if(plan.kind==='revoke'){url+='/'+encodeURIComponent(plan.row.id)+'/revoke';body={requestId:plan.requestId,...(plan.version!==undefined?{version:plan.version}:{})};}
  else{url+='/'+encodeURIComponent(plan.row.id)+'/'+plan.kind;body={requestId:plan.requestId,...(plan.kind==='issue'?{version:plan.row.version}:{})};}
  try{const result=await mistApiRequest(url,{method:'POST',body:JSON.stringify(body),signal:abort.signal});if(!alive.current||serial!==operation.current)return;if(plan.kind==='issue'&&(!result.token||!result.identity?.expiresAt))throw new Error('长期凭据响应无效');setPlan(null);if(plan.kind==='issue')setCredential(result);else toast(uiText(plan.kind==='revoke'?'密钥已撤销':'Agent身份已保存'),'ok');void load();}
  catch(e){if(alive.current&&!abort.signal.aborted&&serial===operation.current){unsaved.restore();const status=Number((e as {status?:number})?.status??0);if(status===409&&plan.kind==='configure'){setAttempted(false);const nextReqId=crypto.randomUUID();setPlan(cur=>cur&&cur.kind==='configure'?{...cur,requestId:nextReqId}:cur);void mistApiRequest(base+'?'+new URLSearchParams({scope:management?'company':'mine'})).then((freshPage:AgentIdentityPage)=>{if(!alive.current||serial!==operation.current)return;setPage(freshPage);setPlan(cur=>{if(!cur||cur.kind!=='configure')return cur;const fresh=freshPage.items?.find(item=>item.id===cur.id);return fresh?{...cur,version:fresh.version}:cur;});}).catch(()=>undefined);}else if(status>=400&&status<500&&![408,409,429].includes(status)){setAttempted(false);if(plan.kind==='configure')setPlan({...plan,requestId:crypto.randomUUID()});}setFailure(e instanceof Error?e.message:'操作未完成，请重试');}}
  finally{if(alive.current&&serial===operation.current){busyRef.current=false;setBusy(false);}}
 };
 const copy=async(config:boolean)=>{if(!credential)return;const text=config?agentClientConfig(client,endpoint,credential.token,'agent-key'):credential.token;try{await navigator.clipboard.writeText(text);if(alive.current)toast(uiText('已复制'),'ok');}catch{if(alive.current)setFailure('复制失败，请重试');}};
 const owners=[...page.owners];if(config?.ownerId&&!owners.some(o=>o.id===config.ownerId))owners.unshift({id:config.ownerId,name:config.ownerName});
 return <div className="mist-col">
  <div className="mist-row" data-wrap><Button icon={RefreshCw} disabled={loading} onClick={()=>void load()}>{uiText('刷新')}</Button>{management&&page.canManage&&<Button variant="primary" icon={Plus} data-ai-sensitive="false" onClick={()=>begin({kind:'create',id:crypto.randomUUID(),name:'',ownerId:'',ownerName:'',mode:'read',enabled:true,version:0,requestId:crypto.randomUUID()})}>{uiText('新建Agent身份')}</Button>}</div>
  {error&&<FailureNotice title="Agent身份读取失败" detail={error} retry={()=>void load()} />}
  {(!error || page.items.length > 0) && <DataTable ariaLabel={uiText('Agent服务身份')} loading={loading&&!page.items.length} rows={page.items} rowKey={r=>r.id} minWidth={300} columns={[
   {key:'identity',header:uiText('Agent身份'),width:'minmax(140px,2fr)',render:r=><div><div className="mist-row" data-wrap><Bot size={15}/><span>{r.name}</span><Pill tone={r.state==='active'?'ok':'neutral'}>{uiText(states[r.state])}</Pill></div><span className="mist-note">{r.ownerName} · {uiText(r.mode==='read'?'只读':'可办理')}{r.expiresAt?' · '+uiText('到期')+' '+date(r.expiresAt):''}</span></div>},
   {key:'actions',header:uiText('操作'),width:'180px',render:r=><div className="mist-row" data-wrap>{management&&r.canManage&&<Button size="sm" data-ai-sensitive="false" onClick={()=>begin({kind:'configure',id:r.id,name:r.name,ownerId:r.ownerId,ownerName:r.ownerName,mode:r.mode,enabled:r.state!=='disabled',version:r.version,requestId:crypto.randomUUID()})}>{uiText('配置')}</Button>}{!management&&r.canIssue&&<Button size="sm" data-ai-sensitive="false" onClick={()=>begin({kind:'issue',row:r,requestId:crypto.randomUUID()})}>{uiText(r.activatedAt?'轮换密钥':'启用凭据')}</Button>}{(r.canRevoke??((r.canManage||r.canIssue)&&!!r.activatedAt&&r.state!=='revoked'&&r.state!=='disabled'))&&<Button size="sm" data-ai-sensitive="false" onClick={()=>begin({kind:'revoke',row:r,requestId:crypto.randomUUID(),version:positiveVersion(r.version)})}>{uiText('撤销')}</Button>}<Button size="sm" data-ai-sensitive="false" onClick={()=>void loadHistory(r)}>{uiText('操作记录')}</Button></div>},
  ]} empty={<EmptyState title={uiText(management?'暂无Agent服务身份':'暂无分配给你的Agent身份')}/>} footer={page.nextCursor?<Button loading={loading} onClick={()=>void load(page.nextCursor)}>{uiText('加载更多')}</Button>:undefined}/>}
  <Dialog open={!!plan} onClose={close} title={uiText(plan?.kind==='create'?'新建Agent身份':plan?.kind==='configure'?'配置Agent身份':plan?.kind==='issue'?'启用长期凭据':'撤销密钥')} description={plan?.kind==='issue'?uiText(plan.row.activatedAt?'旧密钥将立即失效，新密钥有效期90天。':'密钥有效期90天。'):plan?.kind==='revoke'?uiText('此密钥将立即失效。'):plan?.kind==='configure'?uiText('更换责任人、调整权限或停用后，旧密钥立即失效。'):undefined} footer={<><Button disabled={busy} onClick={close}>{uiText('取消')}</Button><Button variant={plan?.kind==='revoke'?'danger':'primary'} loading={busy} onClick={()=>void submit()}>{uiText(plan?.kind==='issue'?'生成长期密钥':plan?.kind==='revoke'?'确认撤销':'保存')}</Button></>}>
   <div className="mist-col">{failure&&<Banner tone="bad" title={uiText(failure)}/>} {config?<FormGrid cols={1}><Field label={uiText('Agent名称')} required><TextInput aria-label={uiText('Agent名称')} maxLength={60} value={config.name} disabled={attempted} onChange={e=>setPlan({...config,name:e.target.value})}/></Field><Field label={uiText('责任人')} required><Select aria-label={uiText('责任人')} value={config.ownerId} disabled={attempted} options={[{value:'',label:uiText('请选择')},...owners.map(o=>({value:o.id,label:o.name,preserveLabel:true}))]} onChange={e=>setPlan({...config,ownerId:e.target.value})}/></Field><Field label={uiText('权限')} required><Select aria-label={uiText('权限')} value={config.mode} disabled={attempted} options={[{value:'read',label:uiText('只读')},{value:'operate',label:uiText('可办理')}]} onChange={e=>setPlan({...config,mode:e.target.value as 'read'|'operate'})}/></Field>{config.kind==='configure'&&<Field label={uiText('启用')}><Switch ariaLabel={uiText('启用Agent身份')} checked={config.enabled} disabled={attempted} onChange={value=>setPlan({...config,enabled:value})}/></Field>}</FormGrid>:plan&&(plan.kind==='issue'||plan.kind==='revoke')&&<KeyValue items={[{label:uiText('Agent名称'),value:plan.row.name},{label:uiText('责任人'),value:plan.row.ownerName},{label:uiText('权限'),value:uiText(plan.row.mode==='read'?'只读':'可办理')}]}/>}</div>
  </Dialog>
  <Dialog open={!!credential} onClose={()=>setConfirmCloseCredential(true)} title={uiText('长期Agent凭据')} footer={<><Button onClick={()=>setConfirmCloseCredential(true)}>{uiText('关闭')}</Button><Button variant="primary" icon={Copy} onClick={()=>void copy(true)}>{uiText('复制配置')}</Button></>}>
   {credential&&<div className="mist-col">{failure&&<Banner tone="bad" title={uiText(failure)}/>}<FormGrid cols={1}><Field label={uiText('客户端')}><Select aria-label={uiText('客户端')} value={client} onChange={e=>setClient(e.target.value as AgentClient)} options={AGENT_CLIENTS.map(c=>({value:c.value,label:uiText(c.label)}))}/></Field><Field label={uiText('连接地址')}><TextInput value={endpoint} readOnly/></Field><Field label={uiText('长期密钥')}><TextInput aria-label={uiText('长期密钥')} type="password" value={credential.token} readOnly autoComplete="off"/></Field></FormGrid><KeyValue items={[{label:uiText('Agent名称'),value:credential.identity.name},{label:uiText('到期时间'),value:date(credential.identity.expiresAt!)}]}/><Button icon={Copy} onClick={()=>void copy(false)}>{uiText('复制凭据')}</Button></div>}
  </Dialog>
  <Dialog open={!!credential&&confirmCloseCredential} onClose={()=>setConfirmCloseCredential(false)} title={uiText('关闭长期凭据？')} description={uiText('此凭据仅显示一次，关闭后将无法再次查看。')} tone="warn" footer={<><Button variant="quiet" onClick={()=>setConfirmCloseCredential(false)}>{uiText('继续查看')}</Button><Button variant="danger" onClick={dismissCredential}>{uiText('确认关闭')}</Button></>}/>
  <Dialog open={!!history} onClose={closeHistory} title={uiText('操作记录')} footer={<Button onClick={closeHistory}>{uiText('关闭')}</Button>}>
   {history&&<div className="mist-col">{history.error&&<Banner tone="bad" title={uiText(history.error)}><Button disabled={history.loading} onClick={()=>void loadHistory(history.row,history.items.length>0&&history.nextCursor?history.nextCursor:undefined)}>{uiText('重试')}</Button></Banner>}<DataTable ariaLabel={uiText('Agent身份操作记录')} loading={history.loading&&!history.items.length} rows={history.items} rowKey={r=>String(r.version)} minWidth={300} columns={[{key:'event',header:uiText('操作'),render:r=><div className="mist-col" data-gap="xs"><span>{uiText(actions[r.action])} · {r.actor.name}</span><span className="mist-note">{date(r.at)}</span></div>},{key:'owner',header:uiText('责任人'),render:r=><span>{r.ownerName} · {uiText(r.mode==='read'?'只读':'可办理')}{r.action==='configured'?' · '+uiText(r.enabled?'身份启用':'身份停用'):''}</span>}]} empty={<EmptyState title={uiText('暂无操作记录')}/>} footer={history.nextCursor?<Button loading={history.loading} disabled={history.loading} onClick={()=>void loadHistory(history.row,history.nextCursor!)}>{uiText('加载更多')}</Button>:undefined}/></div>}
  </Dialog>
  {unsaved.dialog}
 </div>;
}
