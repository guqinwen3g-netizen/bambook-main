/** 小竹页的输入区、通话条和空对话：输入区始终在对话下方居中，空对话时和问候一起居中。 */
import React from 'react';
import { ArrowDown, ArrowUp, AtSign, AudioLines, Mic, MicOff, Paperclip, PhoneOff, Square, X, CalendarClock, Landmark, Mail, ListTodo, Sparkles } from 'lucide-react';
import { AIBadge, AssistantEyes, Button, Icon, IconButton, formatFileSize } from '../../../../../components/mist';
import { extractClipboardFiles } from '../../../../../components/mist/ai';
import { interfaceLocale, uiText, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { TASK_ATTACHMENT_ACCEPT } from '../../../../../server/src/shared/mistTaskAttachments';
import { useOptionalSharedPersonalAgentVoiceLiveText, type usePersonalAgentVoice } from '../../runtime/personalAgentVoice';
import type { AssistantAttachmentRef } from '../../runtime/assistantConversation';
import { TASK_INSTRUCTION_LIMIT } from '../../runtime/xiaozhuCowork';
import { businessNow } from '../../runtime/businessClock';
import { useOptionalMistWorkspace } from '../../runtime/workspace';
import { useOptionalMistSession } from '../../runtime/auth';
import { collectHiddenTextTokens, replaceHiddenCounterpartyNames } from '../../runtime/riskPrivacy';
import { hiddenSideContactData } from '../ConfirmationEmailPicker';
import { useImeEnterGuard } from './useImeEnterGuard';

function useXiaozhuShellMaskText() {
  const workspace = useOptionalMistWorkspace();
  const session = useOptionalMistSession();
  const canReadCustomers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('relations:read');
  const canReadSuppliers = !session || typeof session.hasPermission !== 'function' || session.hasPermission('suppliers:read');
  const hiddenTokens = React.useMemo(
    () => (workspace?.state ? collectHiddenTextTokens(workspace.state, { canReadCustomers, canReadSuppliers }, hiddenSideContactData(workspace.state, canReadCustomers, canReadSuppliers).hiddenTerms) : []),
    [workspace?.state, canReadCustomers, canReadSuppliers],
  );
  return React.useCallback(
    (raw?: string | null) => (raw && hiddenTokens.length ? replaceHiddenCounterpartyNames(raw, hiddenTokens, uiText('已隐藏')) : (raw || '')),
    [hiddenTokens],
  );
}

type Voice = ReturnType<typeof usePersonalAgentVoice>;
export const voiceInCall = (voice: Voice) => voice.state === 'connecting' || voice.state === 'listening' || voice.state === 'speaking';

function XiaozhuVoiceLiveText({ fallbackTranscript, fallbackReply }: { fallbackTranscript?: string; fallbackReply?: string }) {
  const live = useOptionalSharedPersonalAgentVoiceLiveText();
  const maskShellText = useXiaozhuShellMaskText();
  const transcript = maskShellText(fallbackTranscript || live?.transcript || '');
  const reply = maskShellText(fallbackReply || live?.reply || '');
  if (!transcript && !reply) return null;
  return (
    <div className="mist-xz-call-text">
      {transcript && <p aria-label={uiText('我的语音')}>{transcript}</p>}
      {reply && <p aria-live="polite">{reply}</p>}
    </div>
  );
}

export function XiaozhuComposer({ value, onChange, onSend, ready, busy, working, onStop, stopping, onLatest, sources, onRemoveSource, onAttach, files, onAddFiles, onRemoveFile, attachmentRefs, onRemoveAttachmentRef, voice, voiceAvailable, field, placeholder, disabled }: {
  value: string; onChange: (v: string) => void; onSend: () => void; ready: boolean; busy: boolean; working?: boolean; onStop?: () => void; stopping?: boolean; onLatest?: () => void;
  sources: Array<{ id: string; label: string }>; onRemoveSource: (s: { id: string; label: string }) => void; onAttach: () => void;
  files: File[]; onAddFiles?: (files: File[]) => void; onRemoveFile: (index: number) => void;
  attachmentRefs: AssistantAttachmentRef[]; onRemoveAttachmentRef: (fileId: string) => void;
  voice: Voice; voiceAvailable: boolean; field: React.RefObject<HTMLTextAreaElement | null>; placeholder: string; disabled?: boolean;
}) {
  const maskShellText = useXiaozhuShellMaskText();
  const inCall = voiceInCall(voice);
  const picker = React.useRef<HTMLInputElement>(null);
  const dragDepth = React.useRef(0);
  const fileKeyMapRef = React.useRef(new WeakMap<File, string>());
  const fileKeySeqRef = React.useRef(0);
  const voiceStartingRef = React.useRef(false);
  const ime = useImeEnterGuard();
  const [dragging, setDragging] = React.useState(false);
  const acceptsFiles = !!onAddFiles && !busy && !disabled;
  React.useEffect(() => {
    if (inCall || voice.state === 'error' || voice.state === 'idle') {
      voiceStartingRef.current = false;
    }
  }, [inCall, voice.state]);
  const startVoice = () => {
    if (disabled || voiceStartingRef.current || inCall || busy) return;
    voiceStartingRef.current = true;
    const release = () => { voiceStartingRef.current = false; };
    try {
      const result: unknown = voice.start();
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).then(release, release);
      } else {
        queueMicrotask(release);
      }
    } catch (err) {
      release();
      throw err;
    }
  };
  React.useEffect(() => {
    if (!acceptsFiles) {
      dragDepth.current = 0;
      setDragging(false);
    }
  }, [acceptsFiles]);
  React.useEffect(() => {
    const resetDrag = () => {
      dragDepth.current = 0;
      setDragging(false);
    };
    window.addEventListener('dragend', resetDrag, { capture: true });
    window.addEventListener('drop', resetDrag, { capture: true });
    return () => {
      window.removeEventListener('dragend', resetDrag, { capture: true });
      window.removeEventListener('drop', resetDrag, { capture: true });
    };
  }, []);
  const fileKeyCounts = new Map<string, number>();
  const getPendingFileKey = (file: File) => {
    let base = fileKeyMapRef.current.get(file);
    if (!base) {
      base = `new:${++fileKeySeqRef.current}:${file.name}:${file.size}:${file.lastModified}`;
      fileKeyMapRef.current.set(file, base);
    }
    const count = fileKeyCounts.get(base) ?? 0;
    fileKeyCounts.set(base, count + 1);
    return count === 0 ? base : `${base}#${count}`;
  };
  const attachments = [
    ...files.map((file, index) => ({ key: getPendingFileKey(file), name: file.name, sizeLabel: formatFileSize(file.size), remove: () => onRemoveFile(index) })),
    ...attachmentRefs.map(file => ({ key: file.fileId, name: maskShellText(file.name), sizeLabel: formatFileSize(file.size), remove: () => onRemoveAttachmentRef(file.fileId) })),
  ];
  const hasFiles = (event: React.DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  const latestButton = onLatest && <IconButton icon={ArrowDown} label={uiText('回到最新')} onClick={onLatest} />;
  if (inCall) return <div className="mist-xz-composer mist-xz-call" data-state={voice.state}>
    <div className="mist-xz-call-row"><span className="mist-xz-pulse" aria-hidden /><b>{uiText(voice.state === 'connecting' ? '正在接通' : voice.muted ? '已静音' : voice.state === 'speaking' ? '小竹正在说' : '正在听')}</b><span className="mist-spacer" />
      {voice.audioBlocked && <Button size="sm" variant="ai" data-voice-unlock onClick={() => void voice.unlockAudio?.()}>{uiText('点击开启声音')}</Button>}
      {latestButton}
      <IconButton icon={voice.muted ? MicOff : Mic} label={uiText(voice.muted ? '取消静音' : '静音')} disabled={voice.state === 'connecting'} onClick={voice.toggleMute} />
      <IconButton icon={Square} label={uiText('停止播放')} disabled={voice.state !== 'speaking'} onClick={voice.interrupt} />
      <button type="button" className="mist-xz-hangup" aria-label={uiText('结束通话')} onClick={voice.end}><Icon icon={PhoneOff} size="sm" /></button></div>
    <XiaozhuVoiceLiveText fallbackTranscript={voice.transcript} fallbackReply={voice.reply} />
  </div>;
  return <div className="mist-xz-composer" data-file-drop={dragging || undefined}
    onDragEnter={event => { if (!hasFiles(event)) return; event.preventDefault(); dragDepth.current++; if (acceptsFiles) setDragging(true); }}
    onDragOver={event => { if (!hasFiles(event)) return; event.preventDefault(); if (event.dataTransfer) { try { event.dataTransfer.dropEffect = acceptsFiles ? 'copy' : 'none'; } catch { /* ignore */ } } }}
    onDragLeave={event => {
      if (!hasFiles(event)) return;
      const nextTarget = event.relatedTarget as Node | null;
      if (nextTarget && event.currentTarget.contains(nextTarget)) return;
      dragDepth.current = 0;
      setDragging(false);
    }}
    onDrop={event => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      if (acceptsFiles) onAddFiles?.(Array.from(event.dataTransfer.files));
    }}>
    {voice.state === 'error' && (voice.error || voiceAvailable) && (
      <div className="mist-row" style={{ gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <p className="mist-xz-note" role="alert" style={{ margin: 0 }}>{uiText(voice.error || '语音连接失败，请重试')}</p>
        {voiceAvailable && !busy && !disabled && (
          <Button size="sm" variant="quiet" data-voice-retry onClick={startVoice}>{uiText('重试语音')}</Button>
        )}
      </div>
    )}
    {!!attachments.length && <div className="mist-xz-sources" aria-label={uiText('附件')}>{attachments.map(file => {
      const safeName = maskShellText(file.name);
      return <span key={file.key} className="mist-xz-source" data-attachment><Icon icon={Paperclip} size="xs" /><span title={safeName}>{safeName}</span>{file.sizeLabel && <small className="mist-muted" style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>{file.sizeLabel}</small>}
        <IconButton size="sm" icon={X} label={uiText('移除附件')+' '+safeName} preserveLabel disabled={busy} onClick={file.remove} />
      </span>;
    })}</div>}
    {sources.length > 0 && <div className="mist-xz-sources">{sources.map(s => { const safeLabel = maskShellText(s.label); return <span key={s.id} className="mist-xz-source"><span>{safeLabel}</span><IconButton size="sm" icon={X} label={uiText('移除') + ' ' + safeLabel} preserveLabel disabled={busy} onClick={() => onRemoveSource(s)} /></span>; })}</div>}
    <textarea ref={field as React.RefObject<HTMLTextAreaElement>} rows={1} aria-label={uiText('向助手提问')} placeholder={placeholder} value={value} maxLength={TASK_INSTRUCTION_LIMIT} disabled={busy || disabled} onChange={e => onChange(e.target.value)}
      onCompositionStart={ime.onCompositionStart}
      onCompositionEnd={ime.onCompositionEnd}
      onBlur={ime.onBlur}
      onPaste={e => {
        if (!acceptsFiles) return;
        const pasted = extractClipboardFiles(e.clipboardData);
        if (!pasted.length) return;
        e.preventDefault();
        onAddFiles?.(pasted);
      }}
      onKeyDown={e => {
      if (ime.isImeEvent(e)) return;
      const before=value.slice(0,e.currentTarget.selectionStart);
      if (e.key === '@' && (!before || (/[\s，。；、：,;:]$/.test(before) && !/https?:\/\/[^\s]*:$/.test(before)))) { e.preventDefault(); onAttach(); }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (ready) onSend(); }
    }} />
    <div className="mist-xz-tools">
      <input ref={picker} type="file" hidden multiple accept={TASK_ATTACHMENT_ACCEPT} onChange={event => {
        if (acceptsFiles) onAddFiles?.(Array.from(event.currentTarget.files ?? []));
        event.currentTarget.value = '';
      }} />
      <IconButton icon={Paperclip} label={uiText('添加附件')} disabled={!acceptsFiles} onClick={() => picker.current?.click()} />
      <IconButton icon={AtSign} label={uiText('引用业务记录')} disabled={busy || disabled} onClick={onAttach} />
      <span className="mist-spacer" />
      {latestButton}
      {(busy || working && !value.trim()) && onStop ? <button type="button" className="mist-send" data-kind="stop" aria-label={uiText(stopping?'正在核对停止结果':'停止生成')} disabled={stopping} onClick={onStop}><Icon icon={Square} size="sm" /></button>
        : !attachments.length && !value.trim() && voiceAvailable && !busy && !disabled ? <button type="button" className="mist-send" data-kind="voice" aria-label={uiText('语音通话')} title={uiText('语音通话')} onClick={startVoice}><Icon icon={AudioLines} size="sm" /></button>
        : <button type="button" className="mist-send" aria-label={uiText('发送')} disabled={!ready} onClick={onSend}><Icon icon={ArrowUp} size="sm" /></button>}
    </div>
  </div>;
}

const TILE_ICON = [CalendarClock, Landmark, Mail, ListTodo];
export function greeting(name: string | undefined, now = businessNow()) {
  const h = (now.getUTCHours() + 8) % 24, part = h < 5 ? '夜深了' : h < 11 ? '早上好' : h < 13 ? '中午好' : h < 18 ? '下午好' : '晚上好';
  const localizedPart = uiText(part);
  if (!name) return localizedPart;
  const displayName = name === '本地操作员' ? uiText(name) : name;
  const sep = interfaceLocale() === 'en-US' ? ', ' : '，';
  return `${localizedPart}${sep}${displayName}`;
}
export function XiaozhuEmpty({ name, briefHeadline, suggestions, onPick, children }: { name?: string; briefHeadline?: string; suggestions: string[]; onPick: (text: string) => void; children: React.ReactNode }) {
  useInterfaceLanguage();
  const maskShellText = useXiaozhuShellMaskText();
  const heading = greeting(name);
  return <div className="mist-xz-empty">
    <AIBadge icon={AssistantEyes} size="lg" />
    <h2>{heading}</h2>
    {briefHeadline && <p className="mist-muted" style={{ maxWidth: 540, textAlign: 'center', margin: '0 auto 12px', lineHeight: 1.6 }}>{maskShellText(briefHeadline)}</p>}
    <div className="mist-xz-empty-composer">{children}</div>
    <div className="mist-xz-tiles">{suggestions.slice(0, 4).map((s, i) => <button key={s} type="button" className="mist-xz-tile" onClick={() => onPick(s)}><Icon icon={TILE_ICON[i] ?? Sparkles} size="sm" /><span>{uiText(s)}</span></button>)}</div>
  </div>;
}
