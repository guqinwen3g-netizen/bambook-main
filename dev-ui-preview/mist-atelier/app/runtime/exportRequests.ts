export type GeneratedExportRequest = { filename: string; rowCount: number; run: () => void | Promise<void> };
export const GENERATED_EXPORT_EVENT = 'bambook:confirm-generated-export';

const ILLEGAL_FILENAME_CHARS = /[\\/:*?"<>|]+/g;
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const RESERVED_WINDOWS_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_FILENAME_CHARS = 120;
const MAX_FILENAME_BYTES = 180;

const FORMULA_INJECTION_PREFIX = /^\s*[=+\-@\t\r]/;
const SAFE_NEGATIVE_NUMBER = /^-(?:\d+(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/;

function utf8ByteLength(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code <= 0x7f) return 1;
  if (code <= 0x7ff) return 2;
  if (code <= 0xffff) return 3;
  return 4;
}

function truncateToLimit(text: string, maxChars: number, maxBytes: number): string {
  let out = '';
  let chars = 0;
  let bytes = 0;
  for (const ch of text) {
    const chBytes = utf8ByteLength(ch);
    const chChars = ch.length;
    if (chars + chChars > maxChars || bytes + chBytes > maxBytes) break;
    out += ch;
    chars += chChars;
    bytes += chBytes;
  }
  return out.replace(/[\s.]+$/g, '');
}

function cleanFilenameRaw(raw: string): { stem: string; ext: string } {
  const stripped = String(raw ?? '')
    .replace(CONTROL_CHARS, '')
    .replace(ILLEGAL_FILENAME_CHARS, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/g, '')
    .trim();

  if (!stripped) return { stem: '', ext: '' };

  const extMatch = /^(.*?)(\.[A-Za-z0-9]{1,10})$/.exec(stripped);
  let stem = extMatch ? extMatch[1] : stripped;
  const ext = extMatch ? extMatch[2] : '';

  stem = stem.replace(/^[\s.]+|[\s.]+$/g, '');
  if (!stem || /^_+$/.test(stem)) {
    return { stem: '', ext };
  }
  if (RESERVED_WINDOWS_NAME.test(stem.split('.')[0])) {
    stem = `_${stem}`;
  }
  return { stem, ext };
}

/**
 * Sanitize an export filename for Windows/macOS/Linux compatibility:
 * strips control chars, replaces illegal path chars, trims leading/trailing
 * whitespace & dots, guards reserved names, enforces length limits while
 * preserving the extension, and guarantees a non-empty fallback.
 */
export function sanitizeExportFilename(raw: string, fallback = 'export'): string {
  const primary = cleanFilenameRaw(raw);
  const backup = cleanFilenameRaw(fallback);
  const ext = primary.ext || backup.ext;
  const stem = primary.stem || backup.stem || 'export';

  const extChars = ext.length;
  const extBytes = [...ext].reduce((sum, ch) => sum + utf8ByteLength(ch), 0);
  const maxStemChars = Math.max(1, MAX_FILENAME_CHARS - extChars);
  const maxStemBytes = Math.max(4, MAX_FILENAME_BYTES - extBytes);

  const limitedStem = truncateToLimit(stem, maxStemChars, maxStemBytes);
  const fallbackStem = truncateToLimit(backup.stem || 'export', maxStemChars, maxStemBytes) || 'export';
  const finalStem = limitedStem && !/^_+$/.test(limitedStem) ? limitedStem : fallbackStem;
  return `${finalStem}${ext}`;
}

/**
 * Format a single CSV cell with RFC-4180 quoting and CSV formula injection protection.
 * Prefixes `'` when a text cell begins with `=`, `+`, `-`, `@`, `\t`, `\r` (including after
 * leading whitespace), while preserving finite numeric values and exact negative numbers /
 * thousand-separated negative amounts (e.g. `-120.50`, `-1,234.56`) for spreadsheet math.
 */
export function formatCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${String(value)}"` : '""';
  }
  let text = String(value);
  if (FORMULA_INJECTION_PREFIX.test(text) && !SAFE_NEGATIVE_NUMBER.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

/** Build a UTF-8 BOM + CRLF CSV string with safe cell escaping. */
export function buildSafeCsv(headers: readonly unknown[], rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  return '\uFEFF' + [headers, ...rows].map(row => row.map(formatCsvCell).join(',')).join('\r\n');
}

/** Generated exports must be accepted by the active application confirmation host. */
export function requestGeneratedExport(request: GeneratedExportRequest) {
  const safeRequest: GeneratedExportRequest = { ...request, filename: sanitizeExportFilename(request.filename) };
  const event = new CustomEvent<GeneratedExportRequest>(GENERATED_EXPORT_EVENT, { cancelable: true, detail: safeRequest });
  if (document.dispatchEvent(event)) throw new Error('导出确认不可用，请刷新后重试');
}

const pendingBlobRevokes = new Map<string, number>();
let blobCleanupWired = false;

/** 立即清理所有待延迟释放的下载 Blob URL 与定时器（会话切换、退出登录或页面卸载时调用）。 */
export function flushPendingDownloadBlobs() {
  for (const [url, timer] of pendingBlobRevokes) {
    window.clearTimeout(timer);
    URL.revokeObjectURL(url);
  }
  pendingBlobRevokes.clear();
}

function ensureBlobCleanupListeners() {
  if (blobCleanupWired || typeof window === 'undefined') return;
  blobCleanupWired = true;
  window.addEventListener('bambook:mist:session-cleared', flushPendingDownloadBlobs);
  window.addEventListener('pagehide', flushPendingDownloadBlobs);
}

/** 登记待延迟释放的 Blob URL（支持返回立即清理句柄，并在会话清理或页面卸载时自动统一释放）。 */
export function trackPendingBlobUrl(url: string, delayMs: number, onRevoke?: () => void): () => void {
  ensureBlobCleanupListeners();
  let disposed = false;
  const finish = () => {
    if (disposed) return;
    disposed = true;
    onRevoke?.();
  };
  if (delayMs <= 0) {
    URL.revokeObjectURL(url);
    finish();
    return () => {};
  }
  const timer = window.setTimeout(() => {
    pendingBlobRevokes.delete(url);
    URL.revokeObjectURL(url);
    finish();
  }, delayMs);
  pendingBlobRevokes.set(url, timer);
  return () => {
    const activeTimer = pendingBlobRevokes.get(url);
    if (activeTimer !== undefined) {
      window.clearTimeout(activeTimer);
      pendingBlobRevokes.delete(url);
      URL.revokeObjectURL(url);
    }
    finish();
  };
}

/** Start a browser download after confirmation; existing file downloads use their own path. */
export function downloadGeneratedBlob(blob: Blob, filename: string, options: { attach?: boolean; revokeAfter?: number } = {}) {
  ensureBlobCleanupListeners();
  const url = URL.createObjectURL(blob), anchor = document.createElement('a');
  anchor.href = url; anchor.download = sanitizeExportFilename(filename); anchor.style.display = 'none';
  if (options.attach ?? true) document.body.append(anchor);
  let clicked = false;
  try {
    anchor.click();
    clicked = true;
  } finally {
    anchor.remove();
    const delay = options.revokeAfter ?? 1000;
    if (!clicked || delay <= 0) {
      URL.revokeObjectURL(url);
    } else {
      trackPendingBlobUrl(url, delay);
    }
  }
}
