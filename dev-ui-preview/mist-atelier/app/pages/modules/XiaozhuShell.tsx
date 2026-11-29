/** 小竹页的输入区、通话条和空对话：输入区始终在对话下方居中，空对话时和问候一起居中。 */
import React from 'react';
import { ArrowDown, ArrowUp, AtSign, AudioLines, Copy, Mic, MicOff, Paperclip, PhoneOff, Square, X, CalendarClock, Landmark, Mail, ListTodo, Sparkles } from 'lucide-react';
import { AIBadge, AssistantEyes, Button, FilePreview, Icon, IconButton } from '../../../../../components/mist';
import { ui, uiText } from '../../../../../services/interfaceLanguage';
import { TASK_ATTACHMENT_ACCEPT, taskAttachmentLabels } from '../../../../../server/src/shared/mistTaskAttachments';
import type { usePersonalAgentVoice } from '../../runtime/personalAgentVoice';
import type { AssistantAttachmentRef } from '../../runtime/assistantConversation';
import { TASK_INSTRUCTION_LIMIT } from '../../runtime/xiaozhuCowork';
import { PreviewOriginal } from './XiaozhuThread';

type Voice = ReturnType<typeof usePersonalAgentVoice>;
export const voiceInCall = (voice: Voice) => voice.state === 'connecting' || voice.state === 'listening' || voice.state === 'speaking';

export function XiaozhuComposer({ value, onChange, onSend, ready, busy, submissionStatus, working, onStop, stopping, onLatest, sources, onRemoveSource, onAttach, files, missingLocalFiles = 0, onDiscardMissingFiles, attachmentError, onAddFiles, onRemoveFile, attachmentRefs, onRemoveAttachmentRef, voice, voiceAvailable, voiceDraftAction, onCopySpeech, field, placeholder, disabled }: {
  value: string; onChange: (v: string) => void; onSend: () => void; ready: boolean; busy: boolean; submissionStatus?: string; working?: boolean; onStop?: () => void; stopping?: boolean; onLatest?: () => void;
  sources: Array<{ id: string; label: string }>; onRemoveSource: (s: { id: string; label: string }) => void; onAttach: (trigger?: 'keyboard') => void;
  files: File[]; attachmentError?: string; onAddFiles?: (files: File[]) => void; onRemoveFile: (index: number) => void;
  missingLocalFiles?: number; onDiscardMissingFiles?: () => void;
  attachmentRefs: Array<Pick<AssistantAttachmentRef,'fileId'|'name'> & { preview?: () => void }>; onRemoveAttachmentRef: (fileId: string) => void;
  voice: Voice; voiceAvailable: boolean; field: React.RefObject<HTMLTextAreaElement | null>; placeholder: string; disabled?: boolean;
  voiceDraftAction?: { label:string; run:()=>void; checking?:boolean };
  onCopySpeech?: (text:string)=>void;
}) {
  const inCall = voiceInCall(voice);
  const picker = React.useRef<HTMLInputElement>(null);
  const dragDepth = React.useRef(0);
  const [dragging, setDragging] = React.useState(false);
  const [draftPreview, setDraftPreview] = React.useState<{files:File[];index:number}>();
  const draftPreviewOpen = draftPreview?.files === files && !inCall && !disabled;
  React.useEffect(() => {
    if (draftPreview && !draftPreviewOpen) setDraftPreview(undefined);
  }, [draftPreview, draftPreviewOpen]);
  const acceptsFiles = !!onAddFiles && !busy && !disabled;
  const attachments = [
    ...files.map((file, index) => ({ key: 'new:' + index, name: file.name,
      preview: disabled?undefined:()=>setDraftPreview({files,index}), remove: () => onRemoveFile(index) })),
    ...attachmentRefs.map(file => ({ key: file.fileId, name: file.name, preview: file.preview, remove: () => onRemoveAttachmentRef(file.fileId) })),
  ];
  const attachmentLabels=taskAttachmentLabels(attachments);
  const hasFiles = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes('Files');
  const preventPreviewDrop = (event: React.DragEvent) => { if (hasFiles(event)) event.preventDefault(); };
  const latestButton = onLatest && <IconButton icon={ArrowDown} label={uiText('回到最新')} onClick={onLatest} />;
  const canStartContinuous=voiceAvailable&&voice.continuousAvailable&&!disabled&&!busy&&!submissionStatus
    &&!value&&!attachments.length&&!sources.length&&!missingLocalFiles;
  if (inCall) return <div className="mist-xz-composer mist-xz-call" data-state={voice.state}>
    <div className="mist-xz-call-row"><span className="mist-xz-pulse" aria-hidden /><b>{uiText(voice.state === 'connecting' ? '正在接通' : voice.muted ? '已静音' : voice.state === 'speaking' ? '小竹正在说' : voice.continuous ? '连续语音交办' : '正在听')}</b><span className="mist-spacer" />
      {latestButton}
      <IconButton icon={voice.muted ? MicOff : Mic} label={uiText(voice.muted ? '取消静音' : '静音')} disabled={voice.state === 'connecting'} onClick={voice.toggleMute} />
      {!voice.continuous && <IconButton icon={Square} label={uiText('停止播放')} disabled={voice.state !== 'speaking'} onClick={voice.interrupt} />}
      <button type="button" className="mist-xz-hangup" aria-label={uiText('结束通话')} onClick={voice.end}><Icon icon={PhoneOff} size="sm" /></button></div>
    {(voice.transcript || voice.reply) && <div className="mist-xz-call-text">{voice.transcript && <p aria-label={uiText('我的语音')}>{voice.transcript}</p>}{voice.reply && <p aria-live="polite">{voice.continuous?uiText(voice.reply):voice.reply}</p>}</div>}
    {voice.continuous && <p className="mist-xz-note" role="status">{voice.continuousCount>0
      ? ui`已交办 ${voice.continuousCount} 项` : uiText('每项以「新建任务」开头')}</p>}
  </div>;
  return <><div className="mist-xz-composer" data-file-drop={dragging || undefined}
    onDragEnter={event => { if (!hasFiles(event)) return; event.preventDefault(); dragDepth.current++; if (acceptsFiles) setDragging(true); }}
    onDragOver={event => { if (!hasFiles(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = acceptsFiles ? 'copy' : 'none'; }}
    onDragLeave={event => { if (!hasFiles(event)) return; if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } }}
    onDrop={event => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      if (acceptsFiles) onAddFiles?.(Array.from(event.dataTransfer.files));
    }}>
    {voice.state === 'error' && voice.error && <p className="mist-xz-note" role="alert">{uiText(voice.error)}</p>}
    {voice.unconfirmedSpeech && <div className="mist-col">
      {voice.unconfirmedChoices?.length===2 && <div className="mist-row" role="group" aria-label={uiText('选择语音转写')}>
        {voice.unconfirmedChoices.map((choice,index)=><Button key={index} size="sm" variant="quiet"
          aria-pressed={voice.unconfirmedSpeech===choice} onClick={()=>voice.selectUnconfirmedSpeech(index)}>
          {uiText(index===0?'上一句':'最后一句')}
        </Button>)}
      </div>}
      <p className="mist-xz-note" aria-label={uiText('语音转写')}>{voice.unconfirmedSpeech.text}</p>
      <div className="mist-row">
        {voiceDraftAction && <Button size="sm" variant="quiet" disabled={voiceDraftAction.checking}
          loading={voiceDraftAction.checking} onClick={voiceDraftAction.run}>{uiText(voiceDraftAction.label)}</Button>}
        {onCopySpeech && <IconButton size="sm" icon={Copy} label={uiText('复制语音转写')}
          onClick={()=>{if(voice.unconfirmedSpeech)onCopySpeech(voice.unconfirmedSpeech.text);}} />}
      </div>
    </div>}
    {attachmentError && <p className="mist-xz-note" role="alert">{attachmentError}</p>}
    {missingLocalFiles>0&&<div className="mist-row" data-wrap>
      <span className="mist-xz-note" role="status">{ui`${missingLocalFiles} 个本机附件需要重新选择`}</span>
      <Button size="sm" variant="quiet" disabled={busy||disabled} onClick={onDiscardMissingFiles}>{uiText('移除待选附件')}</Button>
    </div>}
    {!!attachments.length && <div className="mist-xz-sources" aria-label={uiText('附件')}>{attachments.map((file,index) =>
      <span key={file.key} className="mist-xz-source" data-attachment><Icon icon={Paperclip} size="xs" /><span title={attachmentLabels[index]}>{attachmentLabels[index]}</span>
        {file.preview&&<PreviewOriginal name={attachmentLabels[index]} onPreview={file.preview}/>}
        <IconButton size="sm" icon={X} label={uiText('移除附件')+' '+attachmentLabels[index]} disabled={busy} onClick={file.remove} />
      </span>)}</div>}
    {sources.length > 0 && <div className="mist-xz-sources">{sources.map(s => <span key={s.id} className="mist-xz-source"><span>{uiText(s.label)}</span><IconButton size="sm" icon={X} label={uiText('移除 ' + s.label)} disabled={busy} onClick={() => onRemoveSource(s)} /></span>)}</div>}
    <textarea ref={field as React.RefObject<HTMLTextAreaElement>} rows={1} aria-label={uiText('向助手提问')} placeholder={placeholder} value={value} maxLength={TASK_INSTRUCTION_LIMIT} disabled={busy || disabled} onChange={e => onChange(e.target.value)} onPaste={event => {
      if (!acceptsFiles) return;
      const incoming = Array.from(event.clipboardData.files);
      if (!incoming.length) {
        for (const item of Array.from(event.clipboardData.items)) {
          if (item.kind !== 'file') continue;
          const file = item.getAsFile();
          if (file) incoming.push(file);
        }
      }
      if (!incoming.length) return;
      // Leave plain-text insertion to the textarea when a paste includes both files and text.
      if (!event.clipboardData.getData('text/plain')) event.preventDefault();
      onAddFiles?.(incoming);
    }} onKeyDown={e => {
      if (e.nativeEvent.isComposing) return;
      const before=value.slice(0,e.currentTarget.selectionStart);
      if (e.key === '@' && (!before || /[\s，。；、：]$/.test(before))) { e.preventDefault(); onAttach('keyboard'); }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (ready && !e.repeat) onSend(); }
    }} />
    <div className="mist-xz-tools">
      <input ref={picker} type="file" hidden multiple accept={TASK_ATTACHMENT_ACCEPT} onChange={event => {
        if (acceptsFiles) onAddFiles?.(Array.from(event.currentTarget.files ?? []));
        event.currentTarget.value = '';
      }} />
      <IconButton icon={Paperclip} label={uiText('添加附件')} disabled={!acceptsFiles} onClick={() => picker.current?.click()} />
      <IconButton icon={AtSign} label={uiText('引用业务记录')} disabled={busy || disabled} onClick={()=>onAttach()} />
      {canStartContinuous && <IconButton icon={ListTodo} label={uiText('连续语音交办')} onClick={()=>void voice.startContinuous()} />}
      <span className="mist-spacer" />
      {latestButton}
      {submissionStatus && <span className="mist-sub" role="status">{submissionStatus}</span>}
      {!submissionStatus && (busy || working && !value.trim()) && onStop ? <button type="button" className="mist-send" data-kind="stop" aria-label={uiText(stopping?'正在核对停止结果':'停止生成')} disabled={stopping} onClick={onStop}><Icon icon={Square} size="sm" /></button>
        : !submissionStatus && !attachments.length && !missingLocalFiles && !value.trim() && voiceAvailable && !busy ? <button type="button" className="mist-send" data-kind="voice" aria-label={uiText('语音通话')} title={uiText('语音通话')} onClick={() => void voice.start()}><Icon icon={AudioLines} size="sm" /></button>
        : <button type="button" className="mist-send" aria-label={uiText('发送')} disabled={!ready || !!submissionStatus} onClick={onSend}><Icon icon={ArrowUp} size="sm" /></button>}
    </div>
  </div>
    {draftPreviewOpen&&<div onDragOver={preventPreviewDrop} onDrop={preventPreviewDrop}><FilePreview
      files={files.map((file,index)=>({id:String(index),name:file.name,mimeType:file.type,size:file.size}))}
      displayNames={attachmentLabels.slice(0,files.length)} index={draftPreview.index}
      load={async file=>files[Number(file.id)]} onIndex={index=>setDraftPreview({files,index})}
      onClose={()=>setDraftPreview(undefined)}/></div>}
  </>;
}

const TILE_ICON = [CalendarClock, Landmark, Mail, ListTodo];
export function greeting(name: string | undefined, now = new Date()) {
  const h = (now.getUTCHours() + 8) % 24, part = h < 5 ? '夜深了' : h < 11 ? '早上好' : h < 13 ? '中午好' : h < 18 ? '下午好' : '晚上好';
  return name ? `${part}，${name}` : part;
}
export function XiaozhuEmpty({ name, suggestions, suggestionsDisabled, onPick, children }: { name?: string; suggestions: string[]; suggestionsDisabled?: boolean; onPick: (text: string) => void; children: React.ReactNode }) {
  return <div className="mist-xz-empty">
    <AIBadge icon={AssistantEyes} size="lg" />
    <h2>{uiText(greeting(name))}</h2>
    <div className="mist-xz-empty-composer">{children}</div>
    <div className="mist-xz-tiles">{suggestions.slice(0, 4).map((s, i) => <button key={s} type="button" className="mist-xz-tile" disabled={suggestionsDisabled} onClick={() => onPick(s)}><Icon icon={TILE_ICON[i] ?? Sparkles} size="sm" /><span>{uiText(s)}</span></button>)}</div>
  </div>;
}
