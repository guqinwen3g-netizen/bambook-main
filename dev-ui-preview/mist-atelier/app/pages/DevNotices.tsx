import { uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/** BB-DEV-4：本版（本轮本厂）试样通知单——生成、重新生成（旧版保留）、下载、打印。不记录发送状态。 */
import React from 'react';
import { Download, FileText, Printer, RefreshCw } from 'lucide-react';
import { Button, Card, CardHeader, Mono, Pill } from '../../../../components/mist';
import type { MistDev, MistState, MistVersion } from '../../../../server/src/shared/mistWorkspace';
import { developmentNoticeBlocker, developmentNoticeOutdated, developmentNotices, developmentNoticeTitle, developmentNoticeTime } from '../../../../server/src/shared/mistDevelopmentNotice';
import {useMistWorkspace} from '../runtime/workspace';
import {useOptionalMistSession} from '../runtime/auth';
import {useRouteScope} from './modules/useRouteDraft';
import {developmentNoticeBundle} from './developmentNoticeBundle';
import type {DevNoticeRecord} from '../../../../server/src/shared/mistDevelopmentNotice';
import { developmentDomain } from '../../../../server/src/shared/mistDevelopmentDomain';
import { PreviewButton } from '../runtime/files';
import { FailureNotice } from '../runtime/FailureNotice';
import { downloadGeneratedBlob } from '../runtime/exportRequests';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../runtime/riskPrivacy';
import { hiddenSideContactData } from './ConfirmationEmailPicker';

export function DevNoticeCard({ state, dev, version, busy, onGenerate, onDownload, onPrint }: {
  state: MistState; dev: MistDev; version: MistVersion; busy: boolean;
  onGenerate?: () => void; onDownload: (fileId: string) => void; onPrint: (fileId: string) => void;
}) {
  useInterfaceLanguage();
  const workspace=useMistWorkspace(),session=useOptionalMistSession(),routeScope=useRouteScope();
  const canReadSuppliers=!session||session.hasPermission('suppliers:read');
  const canReadCustomers=!session||session.hasPermission('relations:read');
  const canReadSuppliersRef=React.useRef(canReadSuppliers);
  canReadSuppliersRef.current=canReadSuppliers;
  const hiddenNames=React.useMemo(()=>collectHiddenTextTokens(state,{canReadCustomers,canReadSuppliers},hiddenSideContactData(state,canReadCustomers,canReadSuppliers).hiddenTerms),[state,canReadCustomers,canReadSuppliers]);
  const maskNoticeText=(raw?:string|null)=>(raw&&hiddenNames.length?replaceHiddenCounterpartyNames(raw,hiddenNames):raw||'');
  const key=`${workspace.workspace?.id||''}:${session?.sessionKey||''}:${dev.id}:${version.id}`,context=React.useRef(key),live=React.useRef(true),lock=React.useRef<symbol|null>(null);
  context.current=key;
  const [packaging,setPackaging]=React.useState(''),[failure,setFailure]=React.useState('');
  React.useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  React.useEffect(()=>{lock.current=null;setPackaging('');setFailure('');},[key]);
  const downloadBundle=async(notice:DevNoticeRecord)=>{
    if(busy||lock.current||!canReadSuppliersRef.current)return;const token=Symbol();lock.current=token;setPackaging(notice.id);setFailure('');
    const current=()=>live.current&&context.current===key&&routeScope.isCurrent()&&canReadSuppliersRef.current;
    try{
      if(!workspace.readFile)throw new Error('当前不能读取附件原件');
      const result=await developmentNoticeBundle(notice,state.files,workspace.readFile,current,maskNoticeText);if(!current())return;
      downloadGeneratedBlob(new Blob([new Uint8Array(result.bytes).buffer],{type:'application/zip'}),result.name,{revokeAfter:30_000});
    }catch(error){if(current())setFailure(error instanceof Error?error.message:'附件包下载失败');}
    finally{if(lock.current===token)lock.current=null;if(live.current&&context.current===key&&routeScope.isCurrent())setPackaging('');}
  };
  const title = developmentNoticeTitle(developmentDomain(dev.values)), notices = developmentNotices(version);
  const rawBlocker = developmentNoticeBlocker(state, dev, version), outdated = developmentNoticeOutdated(state, dev, version);
  const blocker = rawBlocker ? maskNoticeText(rawBlocker) : '';
  return <Card id="mist-dev-notice">
    {failure&&<FailureNotice title={uiText("附件包下载失败")} detail={uiText(maskNoticeText(failure))} />}
    <CardHeader title={uiText(title)} sub={ui`${version.label} · ${canReadSuppliers ? version.factory : uiText('已隐藏')}`} tools={onGenerate ? <Button size="sm" icon={notices.length ? RefreshCw : FileText} disabled={busy || !canReadSuppliers || !!blocker} title={uiText(!canReadSuppliers ? '无供应商查看权限' : blocker || undefined)} data-ai-sensitive="true" onClick={() => { if (!canReadSuppliersRef.current) return; onGenerate(); }}>{uiText(notices.length ? '重新生成' : '生成通知单')}</Button> : undefined} />
    {(blocker || outdated) && <div className="mist-row" style={{ padding: '0 22px 8px', gap: 8, flexWrap: 'wrap' }}>
      {outdated && <Pill tone="warn">{uiText("工厂任务已更新，可重新生成")}</Pill>}{blocker && <span className="mist-note">{uiText(blocker)}</span>}</div>}
    <div role="list" aria-label={`${version.label} ${uiText(title)}`} style={{ padding: '0 22px 14px' }}>
      {notices.length ? notices.map((notice, index) => <div key={notice.id} role="listitem" className="mist-row" data-notice={notice.noticeNo} style={{ gap: 8, flexWrap: 'wrap', padding: '8px 0' }}>
        <Pill tone={index === 0 ? (outdated ? 'warn' : 'ok') : 'neutral'}>{uiText(index === 0 ? '最新' : '旧版')}</Pill>
        <span className="mist-col" style={{ gap: 0, minWidth: 0 }}><Mono>{notice.noticeNo}</Mono><small className="mist-muted">{notice.generatedBy} · {developmentNoticeTime(notice.generatedAt)}{uiText(" · 要求 ")}{notice.snapshot.dueDate}</small></span>
        <span className="mist-spacer" />
        <PreviewButton file={canReadSuppliers ? state.files.find(f => f.id === notice.fileId) : undefined} formatName={maskNoticeText} disabled={busy || !canReadSuppliers} />
        <Button size="sm" variant="quiet" icon={Download} disabled={busy || !canReadSuppliers} onClick={() => { if (!canReadSuppliersRef.current) return; onDownload(notice.fileId); }}>{uiText("通知单")}</Button>
        <Button size="sm" variant="quiet" icon={Download} loading={packaging===notice.id} disabled={busy||!canReadSuppliers||!!packaging||!notice.snapshot.attachments.some(ref=>ref.fileId!==notice.fileId)} title={!canReadSuppliers?uiText("无供应商查看权限"):notice.snapshot.attachments.length?undefined:uiText("本通知单没有附件")} onClick={()=>void downloadBundle(notice)}>{uiText("附件包 (zip)")}</Button>
        <Button size="sm" variant="quiet" icon={Printer} disabled={busy || !canReadSuppliers} onClick={() => { if (!canReadSuppliersRef.current) return; onPrint(notice.fileId); }}>{uiText("打印")}</Button>
      </div>) : <span className="mist-note">{uiText("尚未生成")}</span>}
    </div>
  </Card>;
}
