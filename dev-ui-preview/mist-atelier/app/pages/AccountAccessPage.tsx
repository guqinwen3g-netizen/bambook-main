import { uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import React from 'react';
import { BAMBOOK_BRAND } from '../../../../server/src/shared/brand';
import { MistMark, MistWordmark } from '../../../../components/mist/MistMark';
import { Field, PasswordInput, TextInput } from '../../../../components/mist/form';
import { Banner, Button, TextLink } from '../../../../components/mist/primitives';
import { useNav } from '../nav';
import { accountAccessApi } from '../runtime/accountAccess';
import { PASSWORD_HINT, passwordOk } from '../runtime/passwordRule';
import { useRecoveryCooldown } from '../runtime/recoveryCooldown';

/** 找回密码对公司员工与平台人员通用（同一 /auth/account-access 链路；邮件链接按账号类型指向各自入口）。
 * GET never consumes a link. A request acknowledgement is not proof of email delivery. */
export const ACCOUNT_RECOVERY_VIEWS=['account-recovery','platform-recovery'];
export function AccountAccessPage(){
 useInterfaceLanguage();
 const nav=useNav(),requestMode=ACCOUNT_RECOVERY_VIEWS.includes(nav.route.view);
 const [urlSnapshot,setUrlSnapshot]=React.useState(()=>({search:location.search,hash:location.hash}));
 const query=React.useMemo(()=>new URLSearchParams(urlSnapshot.search),[urlSnapshot.search]);
 const kind=query.get('kind')==='invite'?'invite':'recovery';
 const [email,setEmail]=React.useState(()=>new URLSearchParams(location.search).get('email')||''),[password,setPassword]=React.useState(''),[confirm,setConfirm]=React.useState('');
 const token=React.useRef(location.hash.slice(1)),lastUrlRef=React.useRef({search:location.search,hash:location.hash}),urlEpochRef=React.useRef(0),inFlightRef=React.useRef<symbol|null>(null),heading=React.useRef<HTMLHeadingElement>(null);
 const [busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),[notice,setNotice]=React.useState(''),[accepted,setAccepted]=React.useState(false),[done,setDone]=React.useState(false);
 const [linkInvalid,setLinkInvalid]=React.useState(!requestMode&&(!token.current||!(new URLSearchParams(location.search).get('email')||'').trim())),[attempted,setAttempted]=React.useState(false);
 const {remaining,start}=useRecoveryCooldown(requestMode);
 const mounted=React.useRef(true);React.useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const syncFromLocation=React.useCallback(()=>{
  const nextSearch=location.search,nextHash=location.hash;
  if(nextSearch===lastUrlRef.current.search&&nextHash===lastUrlRef.current.hash)return;
  lastUrlRef.current={search:nextSearch,hash:nextHash};
  urlEpochRef.current+=1;
  inFlightRef.current=null;
  setBusy(false);
  const nextQuery=new URLSearchParams(nextSearch),nextToken=nextHash.slice(1),nextEmail=(nextQuery.get('email')||'');
  token.current=nextToken;
  setUrlSnapshot({search:nextSearch,hash:nextHash});
  setEmail(nextEmail);setPassword('');setConfirm('');
  setError('');setNotice('');setAccepted(false);setDone(false);setAttempted(false);
  setLinkInvalid(!requestMode&&(!nextToken||!nextEmail.trim()));
 },[requestMode]);
 React.useEffect(()=>{
  syncFromLocation();
  window.addEventListener('popstate',syncFromLocation);
  window.addEventListener('hashchange',syncFromLocation);
  return()=>{
   window.removeEventListener('popstate',syncFromLocation);
   window.removeEventListener('hashchange',syncFromLocation);
  };
 },[syncFromLocation,nav.route.view,nav.route.id]);
 React.useEffect(()=>{if(done||linkInvalid)heading.current?.focus();},[done,linkInvalid]);
 const passwordBytes=new TextEncoder().encode(password).length,tooLong=passwordBytes>72;
 const emailMissing=attempted&&!email.trim();
 const mismatch=attempted&&password!==confirm,weak=(attempted&&!passwordOk(password))||tooLong;
 async function submit(e:React.FormEvent){
  e.preventDefault();if(inFlightRef.current||requestMode&&remaining>0)return;
  setError('');
  setAttempted(true);
  const trimmedEmail=email.trim();
  if(!requestMode){
   if(!token.current||!trimmedEmail){setLinkInvalid(true);return;}
   if(password!==confirm||!passwordOk(password))return;
  }else if(!trimmedEmail){
   return;
  }
  const epoch=urlEpochRef.current;
  const runToken=Symbol('account-access');
  inFlightRef.current=runToken;setBusy(true);
  try{
   if(requestMode){
    const result=await accountAccessApi.requestRecovery(trimmedEmail);
    if(mounted.current&&epoch===urlEpochRef.current){start(result.retryAfterSeconds??60);setNotice('申请已提交，请查收邮件。');setAccepted(true);}
   }else{
    await accountAccessApi.complete({email:trimmedEmail,kind,token:token.current,password});
    if(mounted.current&&epoch===urlEpochRef.current){
     setDone(true);setPassword('');setConfirm('');token.current='';
     history.replaceState(history.state,'',location.pathname+location.search);
     lastUrlRef.current={search:location.search,hash:''};
    }
   }
  }catch(e){if(mounted.current&&epoch===urlEpochRef.current){
   const issue=e as {code?:string;retryAfterSeconds?:number};
   if(requestMode&&issue?.retryAfterSeconds)start(issue.retryAfterSeconds);
   if(issue?.code==='ACCESS_LINK_INVALID')setLinkInvalid(true);
   else setError(e instanceof Error?e.message:'操作未完成，请重试。');
  }}finally{if(inFlightRef.current===runToken){inFlightRef.current=null;if(mounted.current)setBusy(false);}}
 }
 const title=done?(kind==='invite'?'登录密码已设置':'密码已更新'):linkInvalid?'链接已失效':requestMode?'找回密码':kind==='invite'?'设置登录密码':'设置新密码';
 const waitTime=String(Math.floor(remaining/60)).padStart(2,'0')+':'+String(remaining%60).padStart(2,'0');
 const returnToLogin=()=>nav.go('login');
 const passwordErrorText=tooLong?'密码不能超过 72 字节，请缩短后重试。':!password?'请填写新密码':PASSWORD_HINT;
 const confirmErrorText=!confirm?'请确认新密码':'两次输入的密码不一致。';
 return <div className="mist-auth"><div className="mist-auth-brand"><MistMark className="mist-hero-ring"/><div className="mist-brand" style={{padding:0}}><MistMark/><MistWordmark/></div><div className="mist-auth-brand-copy"><h1 className="mist-h1">{uiText(BAMBOOK_BRAND.headline[0])}<br/>{uiText(BAMBOOK_BRAND.headline[1])}</h1><p>{BAMBOOK_BRAND.name} · {uiText(BAMBOOK_BRAND.description)}</p></div></div><div className="mist-auth-panel"><form className="mist-auth-form" aria-label={uiText(title)} onSubmit={submit} aria-busy={busy} noValidate>
  <h2 ref={heading} tabIndex={-1} className="mist-h1 mist-auth-title">{uiText(title)}</h2>
  {done?<Button variant="primary" onClick={returnToLogin}>{uiText("返回登录")}</Button>
   :linkInvalid?<><p className="mist-sub">{uiText(kind==='invite'?'请联系管理员重新发送邀请。':'请重新申请重置邮件。')}</p>{kind==='recovery'&&<Button variant="primary" onClick={()=>nav.go('account-recovery')}>{uiText("重新申请")}</Button>}<TextLink onClick={returnToLogin}>{uiText("返回登录")}</TextLink></>
   :<>
    {error&&<Banner variant="notice" tone="bad" title={uiText("操作未完成")}>{error}</Banner>}
    <Field label={uiText("工作邮箱")} error={emailMissing?<span id="account-email-error" role="alert">{uiText("请填写工作邮箱")}</span>:undefined}><TextInput aria-label={uiText("工作邮箱")} aria-describedby={emailMissing?'account-email-error':undefined} aria-invalid={emailMissing||undefined} type="email" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={254} required disabled={busy||!requestMode} value={email} onChange={e=>{setEmail(e.target.value);setNotice('');setAccepted(false);}}/></Field>
    {!requestMode&&<>
     <Field label={uiText("新密码")} hint={<span id="account-new-password-help">{uiText(PASSWORD_HINT)}</span>} error={weak?<span id="account-new-password-help" role="alert">{uiText(passwordErrorText)}</span>:undefined}><PasswordInput aria-label={uiText("新密码")} aria-describedby="account-new-password-help" aria-invalid={weak||undefined} autoComplete="new-password" required minLength={8} disabled={busy} value={password} onChange={e=>setPassword(e.target.value)}/></Field>
     <Field label={uiText("确认新密码")} error={mismatch?<span id="account-confirm-password-error" role="alert">{uiText(confirmErrorText)}</span>:undefined}><PasswordInput aria-label={uiText("确认新密码")} aria-describedby={mismatch?'account-confirm-password-error':undefined} aria-invalid={mismatch||undefined} autoComplete="new-password" required disabled={busy} value={confirm} onChange={e=>setConfirm(e.target.value)}/></Field>
    </>}
    <Button type="submit" variant="primary" block loading={busy} disabled={busy||requestMode&&remaining>0}>{uiText(busy?'正在提交…':requestMode?(remaining>0?`重新发送（${waitTime}）`:accepted?'重新发送':'发送重置链接'):kind==='invite'?'设置登录密码':'更新密码')}</Button>
    {notice&&<p role="status" className="mist-sub">{uiText(notice)}</p>}
    <TextLink disabled={busy} onClick={returnToLogin}>{uiText("返回登录")}</TextLink>
   </>}
 </form></div></div>;
}
