import { uiText, ui } from '../../../../services/interfaceLanguage';
import React from 'react';
import { Download, Eye } from 'lucide-react';
import { Button, FilePreview, Icon, TextLink, previewIcon, formatFileSize, type PreviewFile } from '../../../../components/mist';
import type { MistFile } from '../../../../server/src/shared/mistWorkspace';
import { useMistWorkspace } from './workspace';
import { useOptionalMistSession } from './auth';
import { useOptionalNav } from '../nav';

/**
 * 附件统一交互：点击附件名称先在线预览（PDF / 图片 / Word / Excel / 文本 / 音视频），
 * 「下载」是旁边独立的动作。多个附件时预览内可左右切换。
 */
export function useFilePreview(options?: { formatName?: (name: string) => string; canPreview?: boolean }) {
  const ws = useMistWorkspace() as ReturnType<typeof useMistWorkspace> | null;
  const session = useOptionalMistSession();
  const nav = useOptionalNav();
  const formatName = options?.formatName;
  const canPreview = options?.canPreview !== false;
  const routeScope = nav ? `${nav.route.view}|${nav.route.id ?? ''}|${nav.route.versionId ?? ''}|${nav.route.section ?? ''}|${nav.route.detail ?? ''}` : '';
  const previewScope = `${routeScope}|${ws?.workspace?.id ?? ''}|${session?.sessionKey ?? ''}`;
  const [open, setOpen] = React.useState<{ files: MistFile[]; index: number } | null>(null);
  React.useEffect(() => { setOpen(null); }, [previewScope]);
  React.useEffect(() => { if (!canPreview) setOpen(null); }, [canPreview]);
  const show = React.useCallback((file: MistFile, files?: Array<MistFile | undefined | null>) => {
    if (!canPreview) return;
    const list = (files || []).filter((f): f is MistFile => !!f);
    const all = list.some(f => f.id === file.id) ? list : [file];
    setOpen({ files: all, index: Math.max(0, all.findIndex(f => f.id === file.id)) });
  }, [canPreview]);
  const load = React.useCallback((file: PreviewFile, loadOptions?: { signal?: AbortSignal }) => {
    if (!ws?.readFile) return Promise.reject(new Error('当前无法读取附件原件，请下载后查看'));
    return ws.readFile(file as MistFile, loadOptions);
  }, [ws]);
  const download = ws?.downloadFile ? (file: PreviewFile) => ws.downloadFile(file as MistFile) : undefined;
  const close = React.useCallback(() => setOpen(null), []);
  const displayFiles = React.useMemo(
    () => (open ? (formatName ? open.files.map(f => ({ ...f, name: formatName(f.name) })) : open.files) : null),
    [open, formatName],
  );
  const node = open && displayFiles ? <FilePreview files={displayFiles} index={open.index} onIndex={index => setOpen(o => o && { ...o, index })} onClose={close} load={load} onDownload={download} cacheScope={previewScope} /> : null;
  return { open: show, close, node };
}

/** 附件名称：点击打开预览。files 为同组附件（用于在预览中切换）。 */
export function FileName({ file, files, showSize, label, formatName, canPreview = true }: { file: MistFile; files?: Array<MistFile | undefined | null>; showSize?: boolean; label?: React.ReactNode; formatName?: (name: string) => string; canPreview?: boolean }) {
  const effectiveFormat = React.useMemo(
    () => formatName ?? (typeof label === 'string' && label ? (name: string) => (name === file.name ? label : name) : undefined),
    [formatName, label, file.name],
  );
  const preview = useFilePreview({ formatName: effectiveFormat, canPreview });
  const displayName = formatName ? formatName(file.name) : (typeof label === 'string' && label ? label : file.name);
  return <><button type="button" className="mist-file" data-file-name={file.id} disabled={!canPreview} title={ui`预览 ${displayName}`} onClick={() => { if (canPreview) preview.open(file, files); }}>
    <Icon icon={previewIcon(file)} size="sm" /><span>{label ?? displayName}</span>{showSize && file.size ? <small className="mist-muted">{formatFileSize(file.size)}</small> : null}
  </button>{preview.node}</>;
}

/** 附件一行：名称（预览）+ 下载 + 其他动作。 */
export function FileRow({ file, files, onError, children, showSize, formatName, canPreview = true }: { file: MistFile; files?: Array<MistFile | undefined | null>; onError?: (message: string) => void; children?: React.ReactNode; showSize?: boolean; formatName?: (name: string) => string; canPreview?: boolean }) {
  const { downloadFile } = useMistWorkspace();
  const safeFile = formatName ? { ...file, name: formatName(file.name) } : file;
  return <div className="mist-file-row" data-file-row={file.id}><FileName file={file} files={files} showSize={showSize} formatName={formatName} canPreview={canPreview} />
    <TextLink icon={Download} onClick={() => void Promise.resolve(downloadFile(safeFile)).catch(e => onError?.(e instanceof Error ? e.message : String(e)))}>{uiText("下载")}</TextLink>{uiText(children)}</div>;
}

/** 已有下载按钮旁补一个「预览」动作（用于生成的单据原件等）。 */
export function PreviewLink({ file, files, label = '预览', formatName, canPreview = true }: { file: MistFile | undefined | null; files?: Array<MistFile | undefined | null>; label?: string; formatName?: (name: string) => string; canPreview?: boolean }) {
  const preview = useFilePreview({ formatName, canPreview });
  if (!file) return null;
  return <><TextLink disabled={!canPreview} onClick={() => { if (canPreview) preview.open(file, files); }} icon={Eye}>{uiText(label)}</TextLink>{preview.node}</>;
}

/** 与「下载 / 打印」按钮并列的「预览」按钮。 */
export function PreviewButton({ file, files, size = 'sm', disabled, formatName }: { file: MistFile | undefined | null; files?: Array<MistFile | undefined | null>; size?: 'sm' | 'md'; disabled?: boolean; formatName?: (name: string) => string }) {
  const preview = useFilePreview({ formatName, canPreview: !disabled && Boolean(file) });
  React.useEffect(() => {
    if (disabled || !file) preview.close();
  }, [disabled, file, preview.close]);
  return <><Button size={size} variant="quiet" icon={Eye} disabled={disabled || !file} title={uiText(file ? undefined : '文件不可用或无权读取')} onClick={() => { if (!disabled && file) preview.open(file, files); }}>{uiText("预览")}</Button>{preview.node}</>;
}
