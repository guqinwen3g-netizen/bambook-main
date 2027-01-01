import { uiText, ui } from '../../services/interfaceLanguage';
import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { ChevronLeft, ChevronRight, Download, File as FileIcon, FileQuestion, FileSpreadsheet, FileText, FileVideo, Image as ImageIcon, Maximize, Minus, Music, Plus, RotateCw, X } from 'lucide-react';
import { Banner, Button, EmptyState, IconButton, Skeleton, Tile, useTabNavigation } from './primitives';
import { Portal, useModalFocus } from './overlays';
import { assertSafeZipContainer, ZipSafetyError } from './zipSafety';

/* ═══════════════════════════════════════════════════════════════════
   附件在线预览：点击附件名称先预览，下载是旁边的独立动作。
   支持 图片 / PDF / Word(.docx) / Excel(.xlsx .xls .csv) / 纯文本 / 音视频；
   其它格式说明原因并提供下载。原件由调用方 load() 带登录凭据读取。
   ═══════════════════════════════════════════════════════════════════ */

export type PreviewFile = { id: string; name: string; mimeType?: string; size?: number };
export type PreviewKind = 'image' | 'pdf' | 'docx' | 'sheet' | 'text' | 'video' | 'audio' | 'unsupported';

const EXT: Record<string, PreviewKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', svg: 'image', avif: 'image', ico: 'image',
  pdf: 'pdf', docx: 'docx', docm: 'docx', dotx: 'docx',
  xlsx: 'sheet', xlsm: 'sheet', xls: 'sheet', csv: 'sheet', tsv: 'sheet', ods: 'sheet',
  txt: 'text', md: 'text', json: 'text', xml: 'text', log: 'text', yaml: 'text', yml: 'text', ini: 'text',
  mp4: 'video', webm: 'video', mov: 'video', m4v: 'video', ogv: 'video',
  mp3: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', ogg: 'audio', flac: 'audio',
};
const UNSUPPORTED_REASON: Record<string, string> = {
  doc: '旧版 Word（.doc）暂不支持在线预览。请下载后用 Word 打开，或另存为 .docx / PDF 后再上传。',
  ppt: 'PowerPoint 文件暂不支持在线预览，请下载后查看，或导出为 PDF 后再上传。',
  pptx: 'PowerPoint 文件暂不支持在线预览，请下载后查看，或导出为 PDF 后再上传。',
  rtf: 'RTF 文档暂不支持在线预览，请下载后查看。',
  heic: 'HEIC 照片暂不支持在浏览器中预览，请下载后查看，或在手机上设为“兼容性最佳”格式拍摄。',
  heif: 'HEIF 照片暂不支持在浏览器中预览，请下载后查看。',
  zip: '压缩包需要下载后解压查看。', rar: '压缩包需要下载后解压查看。', '7z': '压缩包需要下载后解压查看。',
  dwg: 'CAD 图纸暂不支持在线预览，请下载后用 CAD 软件查看。', ai: '设计源文件暂不支持在线预览，请下载后查看。', psd: '设计源文件暂不支持在线预览，请下载后查看。',
};
const extOf = (name: string) => { const m = /\.([a-z0-9]+)$/i.exec(name.trim()); return m ? m[1].toLowerCase() : ''; };

/** 判断附件能否在线预览：先看扩展名，再看 MIME。 */
export function previewKind(file: PreviewFile): { kind: PreviewKind; reason?: string } {
  const ext = extOf(file.name), mime = (file.mimeType || '').toLowerCase();
  if (UNSUPPORTED_REASON[ext]) return { kind: 'unsupported', reason: UNSUPPORTED_REASON[ext] };
  if (EXT[ext]) return { kind: EXT[ext] };
  if (mime === 'application/pdf') return { kind: 'pdf' };
  if (mime.startsWith('image/') && !/hei[cf]/.test(mime)) return { kind: 'image' };
  if (mime.includes('wordprocessingml')) return { kind: 'docx' };
  if (mime.includes('spreadsheetml') || mime === 'application/vnd.ms-excel' || mime === 'text/csv') return { kind: 'sheet' };
  if (mime.startsWith('text/') || mime === 'application/json') return { kind: 'text' };
  if (mime.startsWith('video/')) return { kind: 'video' };
  if (mime.startsWith('audio/')) return { kind: 'audio' };
  return { kind: 'unsupported', reason: '此格式暂不支持在线预览，请下载后用对应软件查看。' };
}
const KIND_LABEL: Record<PreviewKind, string> = { image: '图片', pdf: 'PDF', docx: 'Word 文档', sheet: '表格', text: '文本', video: '视频', audio: '音频', unsupported: '文件' };
const KIND_ICON: Record<PreviewKind, LucideIcon> = { image: ImageIcon, pdf: FileText, docx: FileText, sheet: FileSpreadsheet, text: FileText, video: FileVideo, audio: Music, unsupported: FileIcon };
export const previewIcon = (file: PreviewFile) => KIND_ICON[previewKind(file).kind];
export function formatFileSize(size?: number) {
  if (!size || size < 0) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

type Zoom = 'fit' | number;
const ZOOMS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const stepZoom = (z: Zoom, dir: 1 | -1, fitScale = 1): number => { const cur = z === 'fit' ? fitScale : z; const next = dir > 0 ? ZOOMS.find(v => v > cur + 0.001) : [...ZOOMS].reverse().find(v => v < cur - 0.001); return next ?? cur; };
const pct = (v: number) => `${Math.round(v * 100)}%`;

export type FilePreviewProps = {
  files: PreviewFile[]; index: number; onIndex: (index: number) => void; onClose: () => void;
  load: (file: PreviewFile, options?: { signal?: AbortSignal }) => Promise<Blob>; onDownload?: (file: PreviewFile) => Promise<void> | void;
  /** One-based PDF page for this opening. Omit when switching to a different attachment. */
  initialPdfPage?: number;
  /** Optional session/workspace cache isolation key; clears blob cache when changed. */
  cacheScope?: string;
};

/** 附件预览浮层：大尺寸查看，支持多附件左右切换、图片/PDF 缩放、下载。 */
export function FilePreview({ files, index, onIndex, onClose, load, onDownload, initialPdfPage, cacheScope }: FilePreviewProps) {
  const ref = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  const file = files[index];
  const open = !!file;
  useModalFocus(open, onClose, ref);
  const cache = React.useRef(new Map<string, Promise<Blob>>());
  const lastLoadRef = React.useRef(load);
  const lastCacheScopeRef = React.useRef(cacheScope);
  const prevReadAttemptRef = React.useRef(0);
  const MAX_BLOB_CACHE_ENTRIES = 8;
  React.useEffect(() => () => { cache.current.clear(); }, []);
  const [blob, setBlob] = React.useState<Blob | null>(null), [error, setError] = React.useState(''), [downloadError, setDownloadError] = React.useState(''), [downloading, setDownloading] = React.useState(false);
  const mountedRef = React.useRef(true);
  const downloadingRef = React.useRef(false);
  const downloadTokenRef = React.useRef(0);
  const currentFileIdRef = React.useRef<string | undefined>(file?.id);
  currentFileIdRef.current = file?.id;
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      downloadTokenRef.current++;
      downloadingRef.current = false;
    };
  }, []);
  React.useEffect(() => {
    downloadTokenRef.current++;
    downloadingRef.current = false;
    setDownloading(false);
    setDownloadError('');
  }, [file?.id, open]);
  const [readAttempt, retryRead] = React.useReducer((attempt: number) => attempt + 1, 0);
  const [zoom, setZoom] = React.useState<Zoom>('fit'), [rotate, setRotate] = React.useState(0), [fitScale, setFitScale] = React.useState(1), [pages, setPages] = React.useState(0);
  const info = file ? previewKind(file) : { kind: 'unsupported' as PreviewKind };
  const svgTooLarge = Boolean(file && isSvgCandidate(file.name, file.mimeType) && typeof file.size === 'number' && file.size > MAX_SVG_BYTES);
  React.useEffect(() => {
    const scopeChanged = cacheScope !== undefined
      ? lastCacheScopeRef.current !== cacheScope
      : lastLoadRef.current !== load;
    if (scopeChanged) {
      cache.current.clear();
      lastCacheScopeRef.current = cacheScope;
      lastLoadRef.current = load;
    }
    if (!file) return; let live = true;
    const isRetry = prevReadAttemptRef.current !== readAttempt;
    prevReadAttemptRef.current = readAttempt;
    if (isRetry) {
      cache.current.delete(file.id);
    }
    setBlob(null); setError(''); setDownloadError(''); setZoom('fit'); setRotate(0); setFitScale(1); setPages(0);
    if (info.kind === 'unsupported') return;
    if (svgTooLarge) { setError(uiText('SVG 文件超过 2 MB，请下载原件查看')); return; }
    let p = cache.current.get(file.id);
    let controller: AbortController | null = null;
    let settled = false;
    if (p) {
      settled = true;
      cache.current.delete(file.id);
      cache.current.set(file.id, p);
    } else {
      controller = new AbortController();
      p = load(file, { signal: controller.signal });
      cache.current.set(file.id, p);
      while (cache.current.size > MAX_BLOB_CACHE_ENTRIES) {
        const oldest = cache.current.keys().next().value;
        if (oldest === undefined || oldest === file.id) break;
        cache.current.delete(oldest);
      }
      p.then(
        () => { settled = true; },
        () => { settled = true; if (cache.current.get(file.id) === p) cache.current.delete(file.id); },
      );
    }
    p.then(b => { if (live) setBlob(b); }, e => { if (live) setError(e instanceof Error ? e.message : uiText('附件读取失败')); });
    return () => {
      live = false;
      if (controller && !settled) {
        if (cache.current.get(file.id) === p) cache.current.delete(file.id);
        controller.abort();
      }
    };
  }, [file?.id, readAttempt, svgTooLarge, cacheScope, cacheScope === undefined ? load : null]); // eslint-disable-line react-hooks/exhaustive-deps
  const many = files.length > 1;
  const go = React.useCallback((d: 1 | -1) => { if (files.length > 1) onIndex((index + d + files.length) % files.length); }, [files.length, index, onIndex]);
  const zoomable = info.kind === 'image' || info.kind === 'pdf';
  React.useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.isComposing || e.keyCode === 229 || e.key === 'Process') return;
      const t = e.target instanceof Element ? e.target : null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || (t instanceof HTMLElement && t.isContentEditable) || t.closest('[role="tablist"]'))) return;
      const hostEl = ref.current;
      if (hostEl) {
        const modals = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')).filter(el => !el.closest('[aria-hidden="true"]'));
        if (modals.length > 0 && modals[modals.length - 1] !== hostEl) return;
        const activeEl = document.activeElement instanceof Element ? document.activeElement : null;
        if (activeEl && (activeEl.closest('.mist-ai-float') || activeEl.closest('.mist-menu'))) return;
      }
      if (e.key === 'ArrowLeft' && many) { e.preventDefault(); go(-1); }
      else if (e.key === 'ArrowRight' && many) { e.preventDefault(); go(1); }
      else if (zoomable && (e.key === '+' || e.key === '=')) setZoom(z => stepZoom(z, 1, fitScale));
      else if (zoomable && e.key === '-') setZoom(z => stepZoom(z, -1, fitScale));
      else if (zoomable && e.key === '0') setZoom('fit');
    };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, [open, many, go, zoomable, fitScale]);
  if (!file) return null;
  const download = async () => {
    if (!onDownload || !file || downloadingRef.current) return;
    const token = ++downloadTokenRef.current;
    const targetId = file.id;
    downloadingRef.current = true;
    setDownloading(true);
    setDownloadError('');
    try {
      await onDownload(file);
    } catch (e) {
      if (mountedRef.current && downloadTokenRef.current === token && currentFileIdRef.current === targetId) {
        setDownloadError(e instanceof Error ? e.message : uiText('下载失败'));
      }
    } finally {
      if (downloadTokenRef.current === token) {
        downloadingRef.current = false;
        if (mountedRef.current) setDownloading(false);
      }
    }
  };
  const retry = () => { ref.current?.focus(); retryRead(); };
  const sub = [KIND_LABEL[info.kind], formatFileSize(file.size), info.kind === 'pdf' && pages ? `共 ${pages} 页` : ''].filter(Boolean).join(' · ');
  const currentScale = zoom === 'fit' ? fitScale : zoom;
  return <Portal><div className="mist-scrim" onClick={onClose} />
    <div ref={ref} tabIndex={-1} className="mist-dialog mist-viewer" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} data-file-preview={file.id} data-preview-kind={info.kind}>
      <div className="mist-viewer-h">
        <Tile icon={KIND_ICON[info.kind]} size="sm" />
        <div className="mist-viewer-title"><div id={`${id}-title`} className="mist-h2" title={file.name}>{file.name}</div><span className="mist-muted">{uiText(sub)}</span></div>
        <div className="mist-viewer-tools">
          {zoomable && blob && !error && <div className="mist-viewer-group" role="group" aria-label={uiText("缩放")}>
            <IconButton icon={Minus} label="缩小" size="sm" onClick={() => setZoom(z => stepZoom(z, -1, fitScale))} />
            <button type="button" className="mist-viewer-zoom" onClick={() => setZoom(z => z === 'fit' ? 1 : 'fit')} title={uiText(zoom === 'fit' ? '切换到 100%' : '适应窗口')}>{zoom === 'fit' ? uiText('适应') : pct(currentScale)}</button>
            <IconButton icon={Plus} label="放大" size="sm" onClick={() => setZoom(z => stepZoom(z, 1, fitScale))} />
            {info.kind === 'image' ? <IconButton icon={RotateCw} label="旋转" size="sm" onClick={() => setRotate(r => (r + 90) % 360)} /> : <IconButton icon={Maximize} label="适应宽度" size="sm" onClick={() => setZoom('fit')} />}
          </div>}
          {many && <div className="mist-viewer-group" role="group" aria-label={uiText("切换附件")}>
            <IconButton icon={ChevronLeft} label="上一个附件" size="sm" onClick={() => go(-1)} />
            <span className="mist-viewer-count">{index + 1} / {files.length}</span>
            <IconButton icon={ChevronRight} label="下一个附件" size="sm" onClick={() => go(1)} />
          </div>}
          {onDownload && <Button icon={Download} size="sm" loading={downloading} disabled={downloading} onClick={() => void download()}>下载</Button>}
        </div>
        <span className="mist-viewer-close"><IconButton icon={X} label="关闭" size="sm" onClick={onClose} /></span>
      </div>
      {downloadError && <div className="mist-viewer-note"><Banner tone="bad" title="下载失败" preserveText>{downloadError}</Banner></div>}
      <div className="mist-viewer-stage" data-kind={info.kind}>
        {info.kind === 'unsupported' ? <Unsupported reason={info.reason} downloading={downloading} onDownload={onDownload ? download : undefined} />
          : error ? <div className="mist-viewer-center"><EmptyState icon={FileQuestion} title="预览未能打开" description={<>{error}</>} action={((!blob && !svgTooLarge) || onDownload) && <div className="mist-row">
            {!blob && !svgTooLarge && <Button onClick={retry}>重试</Button>}
            {onDownload && <Button icon={Download} loading={downloading} disabled={downloading} onClick={() => void download()}>下载原件</Button>}
          </div>} /></div>
          : !blob ? <Loading />
          : <Renderer key={file.id} kind={info.kind} blob={blob} name={file.name} mimeType={file.mimeType} zoom={zoom} rotate={rotate} onFitScale={setFitScale} onPages={setPages} onFail={setError} initialPdfPage={initialPdfPage} />}
      </div>
    </div></Portal>;
}

function Loading() { return <div className="mist-viewer-center" aria-busy="true"><div className="mist-col" style={{ gap: 10, width: 'min(420px, 80%)' }}><Skeleton height={14} width="60%" /><Skeleton height={12} /><Skeleton height={12} width="85%" /><span className="mist-muted">{uiText("正在加载预览…")}</span></div></div>; }
function Unsupported({ reason, downloading, onDownload }: { reason?: string; downloading?: boolean; onDownload?: () => void }) {
  return <div className="mist-viewer-center"><EmptyState icon={FileQuestion} title="此格式暂不支持在线预览" description={reason} action={onDownload ? <Button icon={Download} loading={downloading} disabled={downloading} onClick={onDownload}>下载原件</Button> : undefined} /></div>;
}

type RendererProps = { kind: PreviewKind; blob: Blob; name: string; mimeType?: string; zoom: Zoom; rotate: number; onFitScale: (v: number) => void; onPages: (n: number) => void; onFail: (msg: string) => void; initialPdfPage?: number };
function Renderer(p: RendererProps) {
  switch (p.kind) {
    case 'image': return <ImageView {...p} />;
    case 'pdf': return <PdfView {...p} />;
    case 'docx': return <DocxView {...p} />;
    case 'sheet': return <SheetView {...p} />;
    case 'text': return <TextView {...p} />;
    case 'video': case 'audio': return <MediaView {...p} />;
    default: return null;
  }
}
function useObjectUrl(blob: Blob | null) {
  const [entry, setEntry] = React.useState<{ blob: Blob; url: string } | null>(null);
  React.useEffect(() => {
    if (!blob) {
      setEntry(null);
      return;
    }
    const next = URL.createObjectURL(blob);
    setEntry({ blob, url: next });
    return () => {
      URL.revokeObjectURL(next);
      setEntry(prev => (prev && prev.url === next ? null : prev));
    };
  }, [blob]);
  return entry && entry.blob === blob ? entry.url : '';
}

const SAFE_RASTER_IMAGE_MIMES = new Set([
  'image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/bmp', 'image/avif', 'image/x-icon', 'image/vnd.microsoft.icon',
]);
const SAFE_RASTER_EXT_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon',
};
const SAFE_VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime']);
const SAFE_VIDEO_EXT_MIME: Record<string, string> = { mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', m4v: 'video/mp4' };
const SAFE_AUDIO_MIMES = new Set(['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/webm', 'audio/aac', 'audio/flac']);
const SAFE_AUDIO_EXT_MIME: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm', aac: 'audio/aac', flac: 'audio/flac' };
const ACTIVE_DOCUMENT_MIME_RE = /(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|javascript|ecmascript)/i;

function toSafePreviewBlob(blob: Blob, name: string, kind: 'image' | 'video' | 'audio'): Blob | null {
  const rawMime = (blob.type || '').split(';')[0].trim().toLowerCase();
  const ext = extOf(name);
  if (kind === 'image') {
    if (rawMime && SAFE_RASTER_IMAGE_MIMES.has(rawMime)) return blob;
    const mapped = SAFE_RASTER_EXT_MIME[ext];
    if (mapped) return new Blob([blob], { type: mapped });
    if (!rawMime || ACTIVE_DOCUMENT_MIME_RE.test(rawMime)) return null;
    return null;
  }
  const allow = kind === 'video' ? SAFE_VIDEO_MIMES : SAFE_AUDIO_MIMES;
  const extMap = kind === 'video' ? SAFE_VIDEO_EXT_MIME : SAFE_AUDIO_EXT_MIME;
  if (rawMime && allow.has(rawMime)) return blob;
  const mapped = extMap[ext];
  if (mapped) return new Blob([blob], { type: mapped });
  if (!rawMime || ACTIVE_DOCUMENT_MIME_RE.test(rawMime)) return null;
  return null;
}

function ImageView({ blob, name, mimeType, zoom, rotate, onFitScale, onFail }: RendererProps) {
  const isSvg = isSvgImage(name, mimeType, blob);
  // 严禁为 SVG 或 text/html / xhtml / xml 活跃文档创建同源 blob: URL（防止右键新标签页顶层打开落入主站同源触发存储型 XSS）
  const safeRasterBlob = React.useMemo(
    () => (isSvg ? null : toSafePreviewBlob(blob, name, 'image')),
    [blob, name, isSvg],
  );
  const objectUrl = useObjectUrl(safeRasterBlob);
  const [svgEntry, setSvgEntry] = React.useState<{ blob: Blob; url: string } | null>(null);
  const onFailRef = React.useRef(onFail);
  onFailRef.current = onFail;
  React.useEffect(() => {
    if (!isSvg && !safeRasterBlob) {
      onFailRef.current(uiText('图片格式不受支持，请下载后查看'));
    }
  }, [isSvg, safeRasterBlob]);
  React.useEffect(() => {
    if (!isSvg) {
      setSvgEntry(null);
      return;
    }
    let live = true;
    setSvgEntry(null);
    (async () => {
      try {
        if (blob.size > MAX_SVG_BYTES) {
          if (live) onFailRef.current(uiText('SVG 文件超过 2 MB，请下载原件查看'));
          return;
        }
        const raw = await readBlobText(blob);
        if (!live) return;
        const sanitized = sanitizeSvgToDataUrl(raw);
        if (!live) return;
        if (!sanitized.ok) {
          onFailRef.current(uiText(sanitized.reason));
          return;
        }
        setSvgEntry({ blob, url: sanitized.dataUrl });
      } catch {
        if (live) onFailRef.current(uiText('SVG 文件无法解析，请下载原件查看'));
      }
    })();
    return () => { live = false; };
  }, [blob, isSvg]);
  const url = isSvg ? (svgEntry && svgEntry.blob === blob ? svgEntry.url : '') : objectUrl;
  const box = React.useRef<HTMLDivElement>(null);
  const [natural, setNatural] = React.useState<{ w: number; h: number } | null>(null);
  const [boxSize, setBoxSize] = React.useState<{ w: number; h: number }>({ w: 0, h: 0 });
  React.useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setBoxSize(prev => (prev.w === el.clientWidth && prev.h === el.clientHeight ? prev : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    window.addEventListener('resize', measure);
    if (typeof ResizeObserver === 'undefined') return () => window.removeEventListener('resize', measure);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => { window.removeEventListener('resize', measure); ro.disconnect(); };
  }, [url]);
  const turned = rotate % 180 !== 0;
  const fit = React.useMemo(() => {
    if (!natural || !boxSize.w || !boxSize.h) return 1;
    const w = turned ? natural.h : natural.w, h = turned ? natural.w : natural.h;
    return Math.max(0.05, Math.min(1, (boxSize.w - 32) / w, (boxSize.h - 32) / h));
  }, [natural, turned, boxSize.w, boxSize.h]);
  React.useEffect(() => { onFitScale(fit); }, [fit, onFitScale]);
  if (!url) return <Loading />;
  const scale = zoom === 'fit' ? fit : zoom;
  const w = natural ? natural.w * scale : undefined, h = natural ? natural.h * scale : undefined;
  const frameW = natural ? (turned ? h : w) : undefined, frameH = natural ? (turned ? w : h) : undefined;
  return <div ref={box} className="mist-viewer-scroll mist-viewer-image">
    <div className="mist-viewer-frame" style={{ width: frameW, height: frameH }}>
      <img src={url} alt={name} draggable={false} onLoad={e => setNatural({ w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 })} onError={() => onFail(uiText('图片无法显示，文件可能已损坏'))}
        style={natural ? { width: w, height: h, transform: `rotate(${rotate}deg)` } : { maxWidth: '100%' }} />
    </div>
  </div>;
}

type PdfDoc = { numPages: number; getPage: (n: number) => Promise<any>; destroy: () => Promise<void> };
async function loadPdfjs() {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  // A prior octet-stream response may be immutable in an existing browser cache.
  if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = worker.default + (worker.default.includes('?') ? '&' : '?') + 'module=1';
  return pdfjs;
}
function PdfView({ blob, zoom, onFitScale, onPages, onFail, initialPdfPage }: RendererProps) {
  const box = React.useRef<HTMLDivElement>(null);
  const openingPage = React.useRef(initialPdfPage).current;
  const initialZoom = React.useRef(zoom).current;
  const hasOpeningPage = openingPage !== undefined && Number.isSafeInteger(openingPage) && openingPage > 1;
  const keepOpeningPosition = React.useRef(hasOpeningPage);
  const positionFrame = React.useRef<number | null>(null);
  const lastAlignment = React.useRef<{ top: number; max: number } | null>(null);
  const releaseOpeningPosition = React.useCallback(() => {
    keepOpeningPosition.current = false;
    if (positionFrame.current !== null) window.cancelAnimationFrame(positionFrame.current);
    positionFrame.current = null;
  }, []);
  const [doc, setDoc] = React.useState<PdfDoc | null>(null), [base, setBase] = React.useState<{ w: number; h: number } | null>(null), [width, setWidth] = React.useState(0);
  React.useEffect(() => {
    let live = true, loaded: PdfDoc | null = null;
    (async () => {
      try {
        const pdfjs = await loadPdfjs();
        const d = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise as unknown as PdfDoc; loaded = d;
        if (!live) { void d.destroy(); return; }
        const first = await d.getPage(1), vp = first.getViewport({ scale: 1 });
        if (!live) return; setBase({ w: vp.width, h: vp.height }); setDoc(d); onPages(d.numPages);
      } catch (e) { if (live) { const name=(e as { name?: string })?.name; onFail(uiText(name === 'PasswordException' ? '该 PDF 设有打开密码，请下载后输入密码查看' : name === 'InvalidPDFException' ? 'PDF 无法解析，文件可能已损坏' : '预览加载失败，请刷新后重试')); } }
    })();
    return () => { live = false; if (loaded) void loaded.destroy(); };
  }, [blob]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const measure = () => setWidth(el.clientWidth); measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null; ro?.observe(el); return () => ro?.disconnect();
  }, []);
  const fit = base && width ? Math.max(0.2, Math.min(1.6, (width - 40) / base.w)) : 1;
  React.useEffect(() => { onFitScale(fit); }, [fit, onFitScale]);
  const scale = zoom === 'fit' ? fit : zoom;
  const alignOpeningPage = React.useCallback(() => {
    const scroll = box.current;
    if (!keepOpeningPosition.current || !scroll || !doc || !width || openingPage === undefined) return;
    const page = Math.min(openingPage, doc.numPages);
    const target = scroll.children.item(page - 1);
    if (page <= 1 || !(target instanceof HTMLElement)) return;
    scroll.scrollTop = target.offsetTop;
    lastAlignment.current = { top: scroll.scrollTop, max: scroll.scrollHeight - scroll.clientHeight };
  }, [doc, openingPage, width]);
  const onPageLayout = React.useCallback(() => {
    // Mixed page dimensions replace estimates as nearby pages render. Batch realignment without loading more canvases.
    if (!keepOpeningPosition.current || positionFrame.current !== null) return;
    positionFrame.current = window.requestAnimationFrame(() => {
      positionFrame.current = null;
      alignOpeningPage();
    });
  }, [alignOpeningPage]);
  React.useLayoutEffect(() => {
    if (zoom !== initialZoom) releaseOpeningPosition();
    else alignOpeningPage();
    return () => {
      if (positionFrame.current !== null) window.cancelAnimationFrame(positionFrame.current);
      positionFrame.current = null;
    };
  }, [alignOpeningPage, initialZoom, releaseOpeningPosition, zoom]);
  React.useEffect(() => {
    const dialog = box.current?.closest('[role="dialog"]');
    if (!hasOpeningPage || !dialog) return;
    const scrollKeys = ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '];
    const handleKey = (event: Event) => {
      if (event instanceof KeyboardEvent && scrollKeys.includes(event.key)) releaseOpeningPosition();
    };
    dialog.addEventListener('keydown', handleKey);
    return () => dialog.removeEventListener('keydown', handleKey);
  }, [hasOpeningPage, releaseOpeningPosition]);
  const releaseAfterScroll = ({ currentTarget: pane }: React.UIEvent<HTMLDivElement>) => {
    if (!keepOpeningPosition.current || !lastAlignment.current) return;
    // A stable scroll range with a new position also covers native scrollbar navigation.
    const { top, max } = lastAlignment.current;
    if (pane.scrollHeight - pane.clientHeight === max && Math.abs(pane.scrollTop - top) > 1) releaseOpeningPosition();
  };
  return <div ref={box} className="mist-viewer-scroll mist-viewer-pages" style={hasOpeningPage ? { position: 'relative' } : undefined}
    onWheel={releaseOpeningPosition} onPointerDown={releaseOpeningPosition} onTouchStart={releaseOpeningPosition} onScroll={releaseAfterScroll}>
    {doc && base ? Array.from({ length: doc.numPages }, (_, i) => <PdfPage key={i} doc={doc} n={i + 1} scale={scale} base={base} root={box} onLayout={hasOpeningPage ? onPageLayout : undefined} />) : <Loading />}
  </div>;
}
function PdfPage({ doc, n, scale, base, root, onLayout }: { doc: PdfDoc; n: number; scale: number; base: { w: number; h: number }; root: React.RefObject<HTMLDivElement | null>; onLayout?: () => void }) {
  const wrap = React.useRef<HTMLDivElement>(null), canvas = React.useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = React.useState(n <= 2), [size, setSize] = React.useState({ w: base.w * scale, h: base.h * scale });
  React.useLayoutEffect(() => { onLayout?.(); }, [size.w, size.h, onLayout]);
  React.useEffect(() => {
    const el = wrap.current; if (!el || typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const io = new IntersectionObserver(entries => {
      const intersecting = entries.some(e => e.isIntersecting);
      setVisible(prev => (prev === intersecting ? prev : intersecting));
    }, { root: root.current, rootMargin: '1200px 0px' });
    io.observe(el); return () => io.disconnect();
  }, [root]);
  React.useEffect(() => {
    if (!visible) {
      setSize({ w: base.w * scale, h: base.h * scale });
      const c = canvas.current;
      if (c && (c.width !== 0 || c.height !== 0)) { c.width = 0; c.height = 0; }
      return;
    }
    let live = true, task: { cancel: () => void; promise: Promise<void> } | null = null;
    (async () => {
      try {
        const page = await doc.getPage(n); if (!live) return;
        const vp = page.getViewport({ scale }), ratio = Math.min(window.devicePixelRatio || 1, 2), c = canvas.current; if (!c) return;
        c.width = Math.floor(vp.width * ratio); c.height = Math.floor(vp.height * ratio); setSize({ w: vp.width, h: vp.height });
        const ctx = c.getContext('2d'); if (!ctx) return;
        task = page.render({ canvasContext: ctx, canvas: c, viewport: vp, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined });
        await task!.promise;
      } catch { /* 快速切换附件、销毁文档或切换缩放时静默取消上一轮渲染 */ }
    })();
    return () => { live = false; task?.cancel(); };
  }, [visible, scale, doc, n, base.w, base.h]);
  return <div ref={wrap} className="mist-viewer-page" style={{ width: size.w, height: size.h }} role="img" aria-label={ui`第 ${n} 页`}><canvas ref={canvas} style={{ width: size.w, height: size.h }} /></div>;
}

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
export const MAX_SVG_BYTES = 2 * 1024 * 1024;
const MAX_SVG_DEPTH = 64;
const MAX_SVG_NODES = 20_000;
const SVG_FORBIDDEN_DECL_RE = /<!\s*(?:doctype|entity|element|attlist|notation)\b/i;
const SAFE_LOCAL_FRAGMENT_RE = /^#[A-Za-z_][A-Za-z0-9_.:-]*$/;
const NON_WS_CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const DANGEROUS_NON_URL_CSS_RE = /(?:(?<![a-z0-9_-])(?:(?:-[a-z0-9]+-)?image-set|expression)\s*\(|(?:java|vb|live)script\s*:)/i;
const SVG_LOCAL_HREF_TAGS = new Set(['linearGradient', 'radialGradient', 'pattern', 'textPath']);
const SVG_ALLOWED_TAGS = new Map<string, string>(
  [
    'svg', 'g', 'defs', 'symbol', 'switch', 'title', 'desc',
    'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
    'text', 'tspan', 'textPath',
    'linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'marker',
    'image', 'style',
    'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite',
    'feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight',
    'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR',
    'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset',
    'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
  ].map(name => [name.toLowerCase(), name]),
);
const SVG_ALLOWED_ATTRS = new Map<string, string>(
  [
    'id', 'class', 'lang', 'role',
    'version', 'baseProfile', 'viewBox', 'preserveAspectRatio',
    'x', 'y', 'dx', 'dy', 'width', 'height', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
    'fx', 'fy', 'fr', 'd', 'points', 'pathLength', 'rotate',
    'transform', 'transform-origin', 'gradientUnits', 'gradientTransform', 'spreadMethod',
    'patternUnits', 'patternContentUnits', 'patternTransform',
    'clipPathUnits', 'maskUnits', 'maskContentUnits', 'mask-type',
    'filterUnits', 'primitiveUnits',
    'markerWidth', 'markerHeight', 'markerUnits', 'refX', 'refY', 'orient',
    'fill', 'fill-opacity', 'fill-rule',
    'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin',
    'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset',
    'opacity', 'color', 'stop-color', 'stop-opacity', 'offset',
    'clip-path', 'clip-rule', 'mask', 'filter',
    'marker', 'marker-start', 'marker-mid', 'marker-end',
    'font-family', 'font-size', 'font-style', 'font-weight', 'font-variant', 'font-stretch',
    'letter-spacing', 'word-spacing', 'text-anchor', 'text-decoration',
    'dominant-baseline', 'alignment-baseline', 'baseline-shift', 'writing-mode',
    'direction', 'unicode-bidi', 'textLength', 'lengthAdjust', 'startOffset', 'spacing', 'method', 'side',
    'display', 'visibility', 'overflow', 'paint-order',
    'shape-rendering', 'text-rendering', 'image-rendering', 'color-rendering',
    'color-interpolation', 'color-interpolation-filters',
    'mix-blend-mode', 'isolation', 'vector-effect',
    'flood-color', 'flood-opacity', 'lighting-color',
    'in', 'in2', 'result', 'mode', 'type', 'values', 'stdDeviation', 'edgeMode',
    'operator', 'k1', 'k2', 'k3', 'k4', 'order', 'kernelMatrix', 'divisor', 'bias',
    'targetX', 'targetY', 'preserveAlpha', 'surfaceScale', 'diffuseConstant',
    'specularConstant', 'specularExponent', 'scale', 'xChannelSelector', 'yChannelSelector',
    'azimuth', 'elevation', 'z', 'pointsAtX', 'pointsAtY', 'pointsAtZ', 'limitingConeAngle',
    'radius', 'baseFrequency', 'numOctaves', 'seed', 'stitchTiles',
    'slope', 'intercept', 'amplitude', 'exponent', 'tableValues',
    'aria-label', 'aria-labelledby', 'aria-describedby', 'aria-hidden',
  ].map(name => [name.toLowerCase(), name]),
);

function normalizeMime(mime?: string): string {
  return (mime || '').split(';')[0].trim().toLowerCase();
}

function isSvgCandidate(name: string, mimeType?: string): boolean {
  return extOf(name) === 'svg' || normalizeMime(mimeType) === 'image/svg+xml';
}

function isSvgImage(name: string, mimeType?: string, blob?: Blob | null): boolean {
  return isSvgCandidate(name, mimeType) || normalizeMime(blob?.type) === 'image/svg+xml';
}

function isSafeLocalFragment(raw: string): boolean {
  const trimmed = raw.trim();
  return !CONTROL_CHAR_RE.test(trimmed) && SAFE_LOCAL_FRAGMENT_RE.test(trimmed);
}

async function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text();
  if (typeof blob.arrayBuffer === 'function') {
    return new TextDecoder('utf-8').decode(await blob.arrayBuffer());
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('SVG 读取失败'));
    reader.readAsText(blob, 'utf-8');
  });
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunks: string[] = [];
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(chunks.join(''));
}
const DOCX_BLOCKED_TAGS = new Set([
  'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
  'form', 'meta', 'base', 'link', 'foreignobject',
  'noscript', 'template', 'portal', 'fencedframe', 'area',
  'animate', 'animatemotion', 'animatetransform', 'set', 'mpath', 'handler', 'listener', 'use', 'feimage',
  'annotation-xml', 'maction',
  'audio', 'video', 'source', 'track',
  'input', 'button', 'textarea', 'select', 'option', 'optgroup', 'fieldset', 'datalist', 'keygen',
  'isindex', 'plaintext', 'xmp', 'noembed', 'noframes', 'marquee', 'bgsound', 'title',
]);
const DOCX_URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction']);
const SVG_PRESENTATION_URL_ATTRS = new Set([
  'fill', 'stroke', 'filter', 'clip-path', 'mask', 'cursor',
  'marker', 'marker-start', 'marker-mid', 'marker-end',
]);
const DOCX_EXTRA_STRIP_ATTRS = new Set([
  'srcdoc', 'srcset', 'poster', 'ping', 'background', 'dynsrc', 'lowsrc',
  'codebase', 'data', 'cite', 'longdesc', 'usemap', 'manifest', 'archive', 'profile', 'xml:base', 'is',
]);
const SAFE_RASTER_DATA_URL_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_FONT_DATA_URL_RE = /^data:(?:font\/(?:ttf|otf|woff2?|sfnt)|application\/(?:font-woff2?|x-font-ttf|x-font-truetype|vnd\.ms-fontobject|vnd\.openxmlformats-officedocument\.obfuscatedfont));base64,[A-Za-z0-9+/=]+$/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const DANGEROUS_ATTR_CSS_RE = /(?:(?<![a-z0-9_-])(?:url|(?:-[a-z0-9]+-)?image-set|expression)\s*\(|(?:java|vb|live)script\s*:)/i;

function isSafeRasterDataUrl(raw: string): boolean {
  const trimmed = raw.trim();
  return !CONTROL_CHAR_RE.test(trimmed) && SAFE_RASTER_DATA_URL_RE.test(trimmed);
}

function isSafeCssDataUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\\') || CONTROL_CHAR_RE.test(trimmed)) return false;
  return SAFE_RASTER_DATA_URL_RE.test(trimmed) || SAFE_FONT_DATA_URL_RE.test(trimmed);
}

function classifySafeHref(raw: string): { kind: 'external' | 'anchor'; href: string } | null {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;
  if (trimmed.startsWith('#')) return { kind: 'anchor', href: trimmed };
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && /^https?:\/\//i.test(trimmed)) {
      return { kind: 'external', href: trimmed };
    }
    if (parsed.protocol === 'mailto:' && trimmed.length > 'mailto:'.length) {
      return { kind: 'external', href: trimmed };
    }
  } catch {
    return null;
  }
  return null;
}

/** CSS Syntax Level 3 §3.3 input stream preprocessing: CRLF/CR/FF -> LF, NUL -> U+FFFD. */
function preprocessCss(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').replace(/\f/g, '\n').replace(/\u0000/g, '\uFFFD');
}

/** Quote-aware CSS comment stripper (preserves strings and escapes; replaces comments with space to avoid token gluing). */
function stripCssComments(css: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < css.length) {
    const ch = css[i];
    if (quote) {
      if (ch === '\\' && i + 1 < css.length) {
        out += css.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === quote || ch === '\n') quote = null;
      out += ch;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < css.length) {
      out += css.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      out += ' ';
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Decode CSS backslash escapes without stripping comments (so string literals like "/*" can never hide rules). */
function decodeCssEscapes(css: string): string {
  return css
    .replace(/\\(?:\n|([0-9a-fA-F]{1,6})[ \t\n]?|(.))/g, (_, hex?: string, ch?: string) => {
      if (hex) {
        const cp = Number.parseInt(hex, 16);
        return cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '\uFFFD' : String.fromCodePoint(cp);
      }
      return ch ?? '';
    })
    .replace(/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/g, '');
}

function hasDangerousCssFuncOrScheme(raw: string): boolean {
  const pre = preprocessCss(raw);
  return (
    DANGEROUS_ATTR_CSS_RE.test(decodeCssEscapes(pre)) ||
    DANGEROUS_ATTR_CSS_RE.test(decodeCssEscapes(stripCssComments(pre)))
  );
}

function stripBalancedCssCall(css: string, startRe: RegExp, onCall: (rawInner: string, closed: boolean) => string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    startRe.lastIndex = i;
    const m = startRe.exec(css);
    if (!m) { out += css.slice(i); break; }
    out += css.slice(i, m.index);
    const innerStart = m.index + m[0].length;
    let j = innerStart;
    let depth = 1;
    let quote: string | null = null;
    while (j < css.length && depth > 0) {
      const ch = css[j];
      if (quote) {
        if (ch === '\\' && j + 1 < css.length) { j += 2; continue; }
        if (ch === quote || ch === '\n') quote = null;
      } else if (ch === '\\' && j + 1 < css.length) {
        j += 2;
        continue;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        depth--;
      }
      j++;
    }
    const closed = depth === 0;
    const rawInner = css.slice(innerStart, closed ? j - 1 : j);
    out += onCall(rawInner, closed);
    i = j;
  }
  return out;
}

function unwrapCssString(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    const q = s[0];
    const inner = s.slice(1, -1);
    if (inner.includes(q) || inner.includes('\\')) return null;
    return inner.trim();
  }
  if (/["'()\s\\]/.test(s)) return null;
  return s;
}

function hasUnsafeCssUrl(decodedCss: string, allowLocalFragmentUrl = false): boolean {
  let unsafe = false;
  stripBalancedCssCall(decodedCss, /(?<![a-z0-9_-])url\s*\(/gi, (inner, closed) => {
    const candidate = closed ? unwrapCssString(inner) : null;
    const ok = Boolean(candidate && (isSafeCssDataUrl(candidate) || (allowLocalFragmentUrl && isSafeLocalFragment(candidate))));
    if (!ok) unsafe = true;
    return '';
  });
  return unsafe;
}

function sanitizeCssText(raw: string, options?: { allowLocalFragmentUrl?: boolean }): string {
  if (!raw) return '';
  const allowLocalFragmentUrl = options?.allowLocalFragmentUrl === true;
  let css = stripCssComments(preprocessCss(raw));
  let hasMalformedCall = false;
  for (let pass = 0; pass < 4; pass++) {
    const prev = css;
    css = css.replace(/@import\b(?:[^;"'{}]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')*;?/gi, ' ');
    css = stripBalancedCssCall(css, /(?<![a-z0-9_-])expression\s*\(/gi, (_inner, closed) => {
      if (!closed) hasMalformedCall = true;
      return 'none';
    });
    css = stripBalancedCssCall(css, /(?<![a-z0-9_-])(?:-[a-z0-9]+-)?image-set\s*\(/gi, (_inner, closed) => {
      if (!closed) hasMalformedCall = true;
      return 'none';
    });
    css = stripBalancedCssCall(css, /(?<![a-z0-9_-])url\s*\(/gi, (inner, closed) => {
      if (!closed) { hasMalformedCall = true; return 'none'; }
      const candidate = unwrapCssString(inner);
      if (!candidate) return 'none';
      if (allowLocalFragmentUrl && isSafeLocalFragment(candidate)) return `url(${candidate})`;
      return isSafeCssDataUrl(candidate) ? `url("${candidate}")` : 'none';
    });
    css = css.replace(/(?<![a-z0-9_-])(?:behavior|-moz-binding)\s*:[^;{}]*;?/gi, ' ');
    css = css.replace(/(?:java|vb|live)script\s*:/gi, ' ');
    if (css === prev) break;
  }
  if (hasMalformedCall || stripCssComments(css) !== css) return '';
  const inspected = decodeCssEscapes(css);
  if (
    /@import\b/i.test(inspected) ||
    /(?<![a-z0-9_-])expression\s*\(/i.test(inspected) ||
    /(?<![a-z0-9_-])(?:-[a-z0-9]+-)?image-set\s*\(/i.test(inspected) ||
    /(?:java|vb|live)script\s*:/i.test(inspected) ||
    /(?<![a-z0-9_-])(?:behavior|-moz-binding)\s*:/i.test(inspected) ||
    /<\/style/i.test(inspected) ||
    hasUnsafeCssUrl(inspected, allowLocalFragmentUrl)
  ) {
    return '';
  }
  return css.trim();
}

function isSafeSvgPresentationAttrValue(raw: string): boolean {
  if (NON_WS_CONTROL_CHAR_RE.test(raw)) return false;
  const pre = preprocessCss(raw);
  if (pre.includes('\\') || pre.includes('/*')) return false;
  const decoded = decodeCssEscapes(pre);
  if (DANGEROUS_NON_URL_CSS_RE.test(decoded)) return false;
  let unsafe = false;
  stripBalancedCssCall(decoded, /(?<![a-z0-9_-])url\s*\(/gi, (inner, closed) => {
    const candidate = closed ? unwrapCssString(inner) : null;
    if (!candidate || !isSafeLocalFragment(candidate)) unsafe = true;
    return '';
  });
  return !unsafe;
}

export function sanitizeSvgToDataUrl(rawInput: string): { ok: true; dataUrl: string } | { ok: false; reason: string } {
  const raw = rawInput.replace(/^\uFEFF/, '');
  if (!raw.trim()) return { ok: false, reason: 'SVG 文件内容为空，请下载原件查看' };
  if (new TextEncoder().encode(raw).byteLength > MAX_SVG_BYTES) {
    return { ok: false, reason: 'SVG 文件超过 2 MB，请下载原件查看' };
  }
  if (raw.includes('\u0000') || SVG_FORBIDDEN_DECL_RE.test(raw)) {
    return { ok: false, reason: 'SVG 文件包含不受支持的 XML 声明，请下载原件查看' };
  }

  const parsed = new DOMParser().parseFromString(raw, 'image/svg+xml');
  if (
    parsed.getElementsByTagName('parsererror').length > 0 ||
    parsed.getElementsByTagNameNS('*', 'parsererror').length > 0
  ) {
    return { ok: false, reason: 'SVG 文件无法解析，文件可能已损坏' };
  }

  const getElLocalName = Object.getOwnPropertyDescriptor(Element.prototype, 'localName')?.get;
  const getElNamespaceUri = Object.getOwnPropertyDescriptor(Element.prototype, 'namespaceURI')?.get;
  const getElAttributes = Object.getOwnPropertyDescriptor(Element.prototype, 'attributes')?.get;
  const getNodeChildNodes = Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes')?.get;
  const getNodeType = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeType')?.get;
  const getNodeValue = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue')?.get;
  const getAttrName = Object.getOwnPropertyDescriptor(Attr.prototype, 'name')?.get;
  const getAttrLocalName = Object.getOwnPropertyDescriptor(Attr.prototype, 'localName')?.get;
  const getAttrNamespaceUri = Object.getOwnPropertyDescriptor(Attr.prototype, 'namespaceURI')?.get;
  const getAttrValue = Object.getOwnPropertyDescriptor(Attr.prototype, 'value')?.get;
  const nativeSetAttribute = Element.prototype.setAttribute;
  const nativeSetAttributeNS = Element.prototype.setAttributeNS;
  const nativeAppendChild = Node.prototype.appendChild;

  const srcRoot = parsed.documentElement;
  if (!srcRoot) return { ok: false, reason: 'SVG 文件无法解析，文件可能已损坏' };
  const rootLocalName = String(getElLocalName?.call(srcRoot) ?? srcRoot.localName ?? '');
  const rootNs = (getElNamespaceUri?.call(srcRoot) ?? srcRoot.namespaceURI) as string | null;
  if (rootLocalName !== 'svg' || (rootNs !== SVG_NS && rootNs !== null)) {
    return { ok: false, reason: 'SVG 文件根节点无效，请下载原件查看' };
  }

  const cleanDoc = document.implementation.createDocument(SVG_NS, 'svg', null);
  const cleanRoot = cleanDoc.documentElement;
  let nodeCount = 1;
  let exceededLimit = false;

  const copySafeAttributes = (srcEl: Element, dstEl: Element, canonicalTag: string) => {
    const attrs = Array.from((getElAttributes?.call(srcEl) ?? srcEl.attributes) as NamedNodeMap);
    for (const attr of attrs) {
      const attrName = String(getAttrName?.call(attr) ?? attr.name ?? '');
      const attrLocal = String(getAttrLocalName?.call(attr) ?? attr.localName ?? attrName);
      const attrNs = (getAttrNamespaceUri?.call(attr) ?? attr.namespaceURI) as string | null;
      const attrVal = String(getAttrValue?.call(attr) ?? attr.value ?? '');
      const lowerName = attrName.toLowerCase();
      const localLower = attrLocal.toLowerCase();

      if (
        attrNs === XMLNS_NS ||
        lowerName === 'xmlns' ||
        lowerName.startsWith('xmlns:') ||
        lowerName.startsWith('on') ||
        localLower.startsWith('on')
      ) {
        continue;
      }

      if (attrNs === XML_NS && (localLower === 'space' || localLower === 'lang')) {
        if (!NON_WS_CONTROL_CHAR_RE.test(attrVal) && !hasDangerousCssFuncOrScheme(attrVal)) {
          nativeSetAttributeNS.call(dstEl, XML_NS, `xml:${localLower}`, attrVal);
        }
        continue;
      }

      if (localLower === 'href' && (attrNs === null || attrNs === XLINK_NS)) {
        const trimmed = attrVal.trim();
        if (canonicalTag === 'image' && isSafeRasterDataUrl(trimmed)) {
          nativeSetAttribute.call(dstEl, 'href', trimmed);
        } else if (SVG_LOCAL_HREF_TAGS.has(canonicalTag) && isSafeLocalFragment(trimmed)) {
          nativeSetAttribute.call(dstEl, 'href', trimmed);
        }
        continue;
      }

      if (attrNs !== null) continue;

      if (canonicalTag === 'style' && localLower === 'type') continue;

      if (localLower === 'style') {
        const safeCss = sanitizeCssText(attrVal, { allowLocalFragmentUrl: true });
        if (safeCss) nativeSetAttribute.call(dstEl, 'style', safeCss);
        continue;
      }

      const canonicalAttr = SVG_ALLOWED_ATTRS.get(localLower);
      if (!canonicalAttr) continue;

      if (SVG_PRESENTATION_URL_ATTRS.has(localLower)) {
        if (isSafeSvgPresentationAttrValue(attrVal)) {
          nativeSetAttribute.call(dstEl, canonicalAttr, attrVal);
        }
        continue;
      }

      if (!NON_WS_CONTROL_CHAR_RE.test(attrVal) && !hasDangerousCssFuncOrScheme(attrVal)) {
        nativeSetAttribute.call(dstEl, canonicalAttr, attrVal);
      }
    }
  };

  const readDirectText = (el: Element): string => {
    let out = '';
    const kids = Array.from((getNodeChildNodes?.call(el) ?? el.childNodes) as NodeListOf<ChildNode>);
    for (const kid of kids) {
      const t = Number(getNodeType?.call(kid) ?? kid.nodeType);
      if (t === Node.TEXT_NODE || t === Node.CDATA_SECTION_NODE) {
        out += String(getNodeValue?.call(kid) ?? kid.nodeValue ?? '');
      }
    }
    return out;
  };

  const walk = (srcParent: Node, dstParent: Node, depth: number) => {
    if (exceededLimit) return;
    if (depth > MAX_SVG_DEPTH) {
      exceededLimit = true;
      return;
    }
    const children = Array.from((getNodeChildNodes?.call(srcParent) ?? srcParent.childNodes) as NodeListOf<ChildNode>);
    for (const child of children) {
      if (exceededLimit) return;
      const nodeType = Number(getNodeType?.call(child) ?? child.nodeType);
      if (nodeType === Node.TEXT_NODE || nodeType === Node.CDATA_SECTION_NODE) {
        const textVal = String(getNodeValue?.call(child) ?? child.nodeValue ?? '');
        if (textVal) nativeAppendChild.call(dstParent, cleanDoc.createTextNode(textVal));
        continue;
      }
      if (nodeType !== Node.ELEMENT_NODE) continue;

      const el = child as Element;
      const elNs = (getElNamespaceUri?.call(el) ?? el.namespaceURI) as string | null;
      if (elNs !== SVG_NS && elNs !== null) continue;

      const elLocal = String(getElLocalName?.call(el) ?? el.localName ?? '');
      const canonicalTag = SVG_ALLOWED_TAGS.get(elLocal.toLowerCase());
      if (!canonicalTag) continue;

      nodeCount += 1;
      if (nodeCount > MAX_SVG_NODES) {
        exceededLimit = true;
        return;
      }

      if (canonicalTag === 'style') {
        const rawCss = readDirectText(el);
        const safeCss = sanitizeCssText(rawCss, { allowLocalFragmentUrl: true });
        if (!safeCss) continue;
        const cleanStyle = cleanDoc.createElementNS(SVG_NS, 'style');
        copySafeAttributes(el, cleanStyle, 'style');
        cleanStyle.textContent = safeCss;
        nativeAppendChild.call(dstParent, cleanStyle);
        continue;
      }

      const cleanEl = cleanDoc.createElementNS(SVG_NS, canonicalTag);
      copySafeAttributes(el, cleanEl, canonicalTag);
      if (canonicalTag === 'title' || canonicalTag === 'desc') {
        const plainText = readDirectText(el);
        if (plainText) nativeAppendChild.call(cleanEl, cleanDoc.createTextNode(plainText));
      } else {
        walk(el, cleanEl, depth + 1);
      }
      nativeAppendChild.call(dstParent, cleanEl);
    }
  };

  copySafeAttributes(srcRoot, cleanRoot, 'svg');
  nativeSetAttributeNS.call(cleanRoot, XMLNS_NS, 'xmlns', SVG_NS);
  walk(srcRoot, cleanRoot, 1);

  if (exceededLimit) {
    return { ok: false, reason: 'SVG 文件结构过于复杂，请下载原件查看' };
  }

  let serialized = new XMLSerializer().serializeToString(cleanRoot);
  if (!serialized.startsWith('<svg')) {
    return { ok: false, reason: 'SVG 文件无法安全渲染，请下载原件查看' };
  }
  if (!/\bxmlns=["']http:\/\/www\.w3\.org\/2000\/svg["']/.test(serialized.slice(0, serialized.indexOf('>') + 1))) {
    serialized = serialized.replace(/^<svg\b/, `<svg xmlns="${SVG_NS}"`);
  }
  if (SVG_FORBIDDEN_DECL_RE.test(serialized)) {
    return { ok: false, reason: 'SVG 文件无法安全渲染，请下载原件查看' };
  }
  return { ok: true, dataUrl: `data:image/svg+xml;base64,${utf8ToBase64(serialized)}` };
}

function sanitizeDocxTree(root: HTMLElement) {
  const getElLocalName = Object.getOwnPropertyDescriptor(Element.prototype, 'localName')?.get;
  const getElNodeName = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeName')?.get;
  const getElAttributes = Object.getOwnPropertyDescriptor(Element.prototype, 'attributes')?.get;
  const getNodeChildNodes = Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes')?.get;
  const nativeRemoveChild = Node.prototype.removeChild;
  const nativeRemoveAttributeNode = Element.prototype.removeAttributeNode;
  const nativeSetAttribute = Element.prototype.setAttribute;
  const nativeRemoveAttribute = Element.prototype.removeAttribute;

  const walk = (parent: Node) => {
    const children = Array.from((getNodeChildNodes?.call(parent) ?? parent.childNodes) as NodeListOf<ChildNode>);
    for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE) continue;
      if (child.nodeType !== Node.ELEMENT_NODE) {
        nativeRemoveChild.call(parent, child);
        continue;
      }
      const el = child as Element;
      const rawTag = (getElLocalName?.call(el) ?? getElNodeName?.call(el) ?? el.tagName) as string;
      const tag = String(rawTag).toLowerCase();
      if (DOCX_BLOCKED_TAGS.has(tag)) {
        nativeRemoveChild.call(parent, el);
        continue;
      }
      const isHtml = el.namespaceURI === HTML_NS;
      let hasSafeExternalLink = false;
      let hasSafeAnchorLink = false;

      const attrs = Array.from((getElAttributes?.call(el) ?? el.attributes) as NamedNodeMap);
      for (const attr of attrs) {
        const lowerName = attr.name.toLowerCase();
        const localName = (attr.localName || attr.name).toLowerCase();

        if (
          lowerName.startsWith('on') ||
          localName.startsWith('on') ||
          DOCX_EXTRA_STRIP_ATTRS.has(lowerName) ||
          DOCX_EXTRA_STRIP_ATTRS.has(localName)
        ) {
          nativeRemoveAttributeNode.call(el, attr);
          continue;
        }
        if (tag === 'style' && lowerName === 'type') {
          nativeRemoveAttributeNode.call(el, attr);
          continue;
        }
        if (tag === 'img' && lowerName === 'name') {
          nativeRemoveAttributeNode.call(el, attr);
          continue;
        }
        if (lowerName === 'style') {
          const safeCss = sanitizeCssText(attr.value);
          if (!safeCss) nativeRemoveAttributeNode.call(el, attr);
          else if (safeCss !== attr.value) nativeSetAttribute.call(el, 'style', safeCss);
          continue;
        }
        if (DOCX_URL_ATTRS.has(lowerName) || DOCX_URL_ATTRS.has(localName)) {
          if (isHtml && tag === 'a' && lowerName === 'href' && attr.namespaceURI === null) {
            const safe = classifySafeHref(attr.value);
            if (safe) {
              if (safe.href !== attr.value) nativeSetAttribute.call(el, 'href', safe.href);
              if (safe.kind === 'external') hasSafeExternalLink = true;
              else hasSafeAnchorLink = true;
            } else {
              nativeRemoveAttributeNode.call(el, attr);
            }
          } else if (isHtml && tag === 'img' && lowerName === 'src' && attr.namespaceURI === null) {
            const trimmed = attr.value.trim();
            if (isSafeRasterDataUrl(trimmed)) {
              if (trimmed !== attr.value) nativeSetAttribute.call(el, 'src', trimmed);
            } else {
              nativeRemoveAttributeNode.call(el, attr);
            }
          } else {
            nativeRemoveAttributeNode.call(el, attr);
          }
          continue;
        }
        if (
          (!isHtml || SVG_PRESENTATION_URL_ATTRS.has(lowerName) || SVG_PRESENTATION_URL_ATTRS.has(localName)) &&
          hasDangerousCssFuncOrScheme(attr.value)
        ) {
          nativeRemoveAttributeNode.call(el, attr);
        }
      }

      if (isHtml && tag === 'a') {
        if (hasSafeExternalLink) {
          nativeSetAttribute.call(el, 'target', '_blank');
          nativeSetAttribute.call(el, 'rel', 'noopener noreferrer');
        } else {
          nativeRemoveAttribute.call(el, 'target');
          nativeRemoveAttribute.call(el, 'rel');
          if (!hasSafeAnchorLink) nativeRemoveAttribute.call(el, 'href');
        }
      }

      if (tag === 'style') {
        const strippedShadowHost = (el.textContent || '').replace(/(?:::?slotted|:host(?:-context)?)\s*(?:\([^)]*\))?/gi, '.docx-blocked-host');
        const safeCss = sanitizeCssText(strippedShadowHost);
        if (!safeCss) {
          nativeRemoveChild.call(parent, el);
          continue;
        }
        el.textContent = safeCss;
        continue;
      }

      walk(el);
    }
  };
  walk(root);
}

const MAX_DOCX_BYTES = 20 * 1024 * 1024;
let docxShadowSheet: CSSStyleSheet | null | undefined;
function getDocxShadowSheet(): CSSStyleSheet | null {
  if (docxShadowSheet !== undefined) return docxShadowSheet;
  try {
    if (typeof CSSStyleSheet === 'function' && 'replaceSync' in CSSStyleSheet.prototype) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync('.docx-wrapper{background:transparent!important;padding:12px!important}.docx-wrapper>section.docx{box-shadow:none!important;margin-bottom:14px!important;border-radius:var(--mist-r-xs,8px);max-width:100%!important;box-sizing:border-box}');
      docxShadowSheet = sheet;
      return sheet;
    }
  } catch { /* fallback to default rendering if constructable stylesheets are unavailable */ }
  docxShadowSheet = null;
  return null;
}

function DocxView({ blob, onFail }: RendererProps) {
  const host = React.useRef<HTMLDivElement>(null), [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    let live = true; const el = host.current; if (!el) return;
    // 将 docx-preview 产出的 <style> 严密隔离在 ShadowRoot 内，根除未转义 w:styleId 注入全局 CSS 劫持主应用 UI。
    const mountTarget: HTMLElement | ShadowRoot = typeof el.attachShadow === 'function'
      ? (el.shadowRoot ?? el.attachShadow({ mode: 'open' }))
      : el;
    if (typeof ShadowRoot !== 'undefined' && mountTarget instanceof ShadowRoot && 'adoptedStyleSheets' in mountTarget) {
      const sheet = getDocxShadowSheet();
      if (sheet && !mountTarget.adoptedStyleSheets.includes(sheet)) {
        mountTarget.adoptedStyleSheets = [...mountTarget.adoptedStyleSheets, sheet];
      }
    }
    setReady(false);
    mountTarget.replaceChildren();
    (async () => {
      try {
        if (blob.size > MAX_DOCX_BYTES) {
          if (live) onFail(uiText('Word 文档超过 20 MB，请下载后用 Word 打开'));
          return;
        }
        const bytes = await readBlobBytes(blob);
        if (!live) return;
        assertSafeZipContainer(bytes);
        const { renderAsync } = await import('docx-preview'); if (!live) return;
        const offscreen = document.createElement('div');
        await renderAsync(blob, offscreen, undefined, {
          className: 'docx',
          inWrapper: true,
          ignoreLastRenderedPageBreak: true,
          breakPages: true,
          experimental: false,
          useBase64URL: true,
          renderAltChunks: false,
        });
        if (!live) return;
        sanitizeDocxTree(offscreen);
        if (!live) return;
        mountTarget.replaceChildren(...Array.from(offscreen.childNodes));
        setReady(true);
      } catch (err) {
        if (live) {
          onFail(err instanceof ZipSafetyError ? uiText(err.message) : uiText('Word 文档无法解析，请下载后用 Word 打开'));
        }
      }
    })();
    return () => { live = false; mountTarget.replaceChildren(); };
  }, [blob]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="mist-viewer-scroll mist-viewer-docx">{!ready && <Loading />}<div ref={host} /></div>;
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    const raw = await blob.arrayBuffer();
    return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  }
  if (typeof FileReader !== 'undefined') {
    const buf = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = reader.result;
        if (res instanceof ArrayBuffer || Object.prototype.toString.call(res) === '[object ArrayBuffer]') {
          resolve(res as ArrayBuffer);
        } else {
          reject(new Error('附件读取失败'));
        }
      };
      reader.onerror = () => reject(new Error('附件读取失败'));
      reader.readAsArrayBuffer(blob);
    });
    return new Uint8Array(buf);
  }
  if (typeof blob.text === 'function') {
    return new TextEncoder().encode(await blob.text());
  }
  throw new Error('附件读取失败');
}

/** 解码预览文本字节：先严格 UTF-8（剥离 BOM），失败依次回退 GB18030 → GBK → 非严格 UTF-8。 */
export function decodePreviewTextBytes(bytes: Uint8Array, options?: { stream?: boolean }): string {
  const decodeOpts = options?.stream ? { stream: true } : undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, decodeOpts).replace(/^\uFEFF/, '');
  } catch {
    for (const encoding of ['gb18030', 'gbk'] as const) {
      try {
        return new TextDecoder(encoding).decode(bytes, decodeOpts).replace(/^\uFEFF/, '');
      } catch {
        // 运行环境不支持该字符集时继续回退
      }
    }
    return new TextDecoder('utf-8').decode(bytes, decodeOpts).replace(/^\uFEFF/, '');
  }
}

const MAX_ROWS = 1000, MAX_COLS = 60, MAX_SHEET_BYTES = 16 * 1024 * 1024, MAX_PREVIEW_SHEETS = 30;
const colName = (i: number) => { let s = ''; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
function SheetView({ blob, name, mimeType, onFail }: RendererProps) {
  const [book, setBook] = React.useState<{ names: string[]; rows: Record<string, string[][]>; truncated: Record<string, boolean> } | null>(null), [sheet, setSheet] = React.useState('');
  const tabNav = useTabNavigation(book?.names ?? [], sheet);
  React.useEffect(() => {
    let live = true;
    setBook(null);
    (async () => {
      try {
        if (blob.size > MAX_SHEET_BYTES) {
          if (live) onFail(uiText('表格文件超过 16 MB，请下载后用 Excel 打开'));
          return;
        }
        const ext = extOf(name);
        const mime = normalizeMime(mimeType || blob.type);
        const isBinarySheetExt = ext === 'xlsx' || ext === 'xlsm' || ext === 'xls' || ext === 'ods';
        const isTsv = ext === 'tsv' || (!isBinarySheetExt && mime === 'text/tab-separated-values');
        const isDelimited = isTsv || ext === 'csv' || (!isBinarySheetExt && mime === 'text/csv');
        const bytes = await readBlobBytes(blob);
        if (!live) return;
        if (!isDelimited) assertSafeZipContainer(bytes);
        const XLSX = await import('xlsx');
        if (!live) return;
        const wb = isDelimited
          ? XLSX.read(decodePreviewTextBytes(bytes), {
              type: 'string',
              raw: true,
              cellHTML: false,
              cellFormula: false,
              sheetRows: MAX_ROWS + 1,
              ...(isTsv ? { FS: '\t' } : {}),
            } as any)
          : XLSX.read(bytes, { type: 'array', cellDates: false, cellHTML: false, cellFormula: false, sheetRows: MAX_ROWS + 1 });
        const sheetNames = wb.SheetNames.slice(0, MAX_PREVIEW_SHEETS);
        const rows: Record<string, string[][]> = Object.create(null);
        const truncated: Record<string, boolean> = Object.create(null);
        for (const n of sheetNames) {
          const ws = wb.Sheets && Object.prototype.hasOwnProperty.call(wb.Sheets, n) ? wb.Sheets[n] : undefined;
          const ref = ws?.['!ref'];
          const fullRef = (ws as Record<string, unknown> | undefined)?.['!fullref'];
          const decodedRef = typeof ref === 'string' ? XLSX.utils.decode_range(ref) : null;
          const decodedFull = typeof fullRef === 'string' ? XLSX.utils.decode_range(fullRef) : null;
          const refHasMoreRows = Boolean(
            (decodedFull && decodedFull.e.r >= MAX_ROWS) ||
            (decodedRef && decodedRef.e.r - decodedRef.s.r + 1 > MAX_ROWS),
          );
          const refHasMoreCols = Boolean(
            (decodedFull && decodedFull.e.c - decodedFull.s.c + 1 > MAX_COLS) ||
            (decodedRef && decodedRef.e.c - decodedRef.s.c + 1 > MAX_COLS),
          );
          const cappedRange = decodedRef
            ? {
                s: { r: decodedRef.s.r, c: decodedRef.s.c },
                e: {
                  r: Math.min(decodedRef.e.r, decodedRef.s.r + MAX_ROWS),
                  c: Math.min(decodedRef.e.c, decodedRef.s.c + MAX_COLS),
                },
              }
            : undefined;
          const all = ws
            ? (XLSX.utils.sheet_to_json<string[]>(ws, {
                header: 1,
                raw: false,
                defval: '',
                blankrows: true,
                ...(cappedRange ? { range: cappedRange } : {}),
              }) as string[][])
            : [];
          let last = all.length; while (last > 0 && all[last - 1].every(v => String(v ?? '') === '')) last--;
          const used = all.slice(0, last);
          truncated[n] = refHasMoreRows || refHasMoreCols || all.length > MAX_ROWS || used.length > MAX_ROWS || used.some(r => r.length > MAX_COLS);
          rows[n] = used.slice(0, MAX_ROWS).map(r => r.slice(0, MAX_COLS).map(v => String(v ?? '')));
        }
        if (!live) return; setBook({ names: sheetNames, rows, truncated }); setSheet(sheetNames[0] || '');
      } catch (err) {
        if (live) {
          onFail(err instanceof ZipSafetyError ? uiText(err.message) : uiText('表格无法解析，请下载后用 Excel 打开'));
        }
      }
    })();
    return () => { live = false; };
  }, [blob, name, mimeType]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!book) return <Loading />;
  const rows = book.rows[sheet] || [], cols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  return <div className="mist-viewer-sheet">
    {book.names.length > 1 && <div className="mist-viewer-tabs" role="tablist" aria-label={uiText("工作表")} {...tabNav.listProps}>{book.names.map(n => <button key={n} type="button" role="tab" aria-selected={n === sheet} className="mist-viewer-tab" {...tabNav.tabProps(n)} onClick={() => setSheet(n)}>{n}</button>)}</div>}
    {book.truncated[sheet] && <p className="mist-note">{ui`仅显示前 ${MAX_ROWS} 行、${MAX_COLS} 列，完整内容请下载原件。`}</p>}
    <div className="mist-viewer-scroll">{rows.length ? <table className="mist-viewer-table" aria-label={sheet}>
      <thead><tr><th aria-hidden="true" />{Array.from({ length: cols }, (_, i) => <th key={i} scope="col">{colName(i)}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}><th scope="row">{i + 1}</th>{Array.from({ length: cols }, (_, j) => <td key={j}>{r[j] ?? ''}</td>)}</tr>)}</tbody>
    </table> : <div className="mist-viewer-center"><EmptyState compact title="这个工作表是空的" /></div>}</div>
  </div>;
}

const MAX_TEXT = 2 * 1024 * 1024;
function TextView({ blob, onFail }: RendererProps) {
  const [text, setText] = React.useState<string | null>(null);
  React.useEffect(() => {
    let live = true;
    setText(null);
    (async () => {
      try {
        const truncated = blob.size > MAX_TEXT;
        const slice = truncated ? blob.slice(0, MAX_TEXT) : blob;
        const bytes = await readBlobBytes(slice);
        if (!live) return;
        setText(decodePreviewTextBytes(bytes, { stream: truncated }));
      } catch {
        if (live) onFail(uiText('附件读取失败'));
      }
    })();
    return () => { live = false; };
  }, [blob]); // eslint-disable-line react-hooks/exhaustive-deps
  if (text === null) return <Loading />;
  return <div className="mist-viewer-scroll">{blob.size > MAX_TEXT && <p className="mist-note">{uiText("仅显示前 2 MB，完整内容请下载原件。")}</p>}<pre className="mist-viewer-text">{text}</pre></div>;
}
function MediaView({ blob, kind, name, onFail }: RendererProps) {
  const safeMediaBlob = React.useMemo(
    () => toSafePreviewBlob(blob, name, kind === 'video' ? 'video' : 'audio'),
    [blob, name, kind],
  );
  const url = useObjectUrl(safeMediaBlob);
  const onFailRef = React.useRef(onFail);
  onFailRef.current = onFail;
  React.useEffect(() => {
    if (!safeMediaBlob) {
      onFailRef.current(uiText(kind === 'video' ? '视频格式不受支持，请下载后查看' : '音频格式不受支持，请下载后查看'));
    }
  }, [safeMediaBlob, kind]);
  if (!safeMediaBlob) return null;
  if (!url) return <Loading />;
  return <div className="mist-viewer-center">{kind === 'video'
    ? <video className="mist-viewer-video" src={url} controls playsInline onError={() => onFail(uiText('视频无法播放，可能是浏览器不支持的编码，请下载后查看'))} aria-label={name} />
    : <audio src={url} controls onError={() => onFail(uiText('音频无法播放，请下载后查看'))} aria-label={name} />}</div>;
}
