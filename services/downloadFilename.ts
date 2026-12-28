const DOWNLOAD_ILLEGAL_CHARS = /[\\/:*?"<>|]+/g;
const DOWNLOAD_CONTROL_AND_BIDI_CHARS = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const DOWNLOAD_RESERVED_WINDOWS_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const DOWNLOAD_MAX_FILENAME_CHARS = 120;
const DOWNLOAD_MAX_FILENAME_BYTES = 180;

function downloadUtf8ByteLength(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code <= 0x7f) return 1;
  if (code <= 0x7ff) return 2;
  if (code <= 0xffff) return 3;
  return 4;
}

function truncateDownloadStem(text: string, maxChars: number, maxBytes: number): string {
  let out = '';
  let chars = 0;
  let bytes = 0;
  for (const ch of text) {
    const chBytes = downloadUtf8ByteLength(ch);
    const chChars = ch.length;
    if (chars + chChars > maxChars || bytes + chBytes > maxBytes) break;
    out += ch;
    chars += chChars;
    bytes += chBytes;
  }
  return out.replace(/[\s.]+$/g, '');
}

function cleanDownloadFilenameRaw(raw: string): { stem: string; ext: string } {
  const stripped = String(raw ?? '')
    .replace(DOWNLOAD_CONTROL_AND_BIDI_CHARS, '')
    .replace(DOWNLOAD_ILLEGAL_CHARS, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/g, '')
    .trim();
  if (!stripped) return { stem: '', ext: '' };
  const extMatch = /^(.*?)(\.[A-Za-z0-9]{1,10})$/.exec(stripped);
  let stem = extMatch ? extMatch[1] : stripped;
  const ext = extMatch ? extMatch[2] : '';
  stem = stem.replace(/^[\s.]+|[\s.]+$/g, '');
  if (!stem || /^_+$/.test(stem)) return { stem: '', ext };
  if (DOWNLOAD_RESERVED_WINDOWS_NAME.test(stem.split('.')[0])) stem = `_${stem}`;
  return { stem, ext };
}

export function sanitizeDownloadFilename(raw: string, fallback = 'download'): string {
  const primary = cleanDownloadFilenameRaw(raw);
  const backup = cleanDownloadFilenameRaw(fallback);
  const ext = primary.ext || backup.ext;
  const stem = primary.stem || backup.stem || 'download';
  const extChars = ext.length;
  const extBytes = [...ext].reduce((sum, ch) => sum + downloadUtf8ByteLength(ch), 0);
  const maxStemChars = Math.max(1, DOWNLOAD_MAX_FILENAME_CHARS - extChars);
  const maxStemBytes = Math.max(4, DOWNLOAD_MAX_FILENAME_BYTES - extBytes);
  const limitedStem = truncateDownloadStem(stem, maxStemChars, maxStemBytes);
  const fallbackStem = truncateDownloadStem(backup.stem || 'download', maxStemChars, maxStemBytes) || 'download';
  const finalStem = limitedStem && !/^_+$/.test(limitedStem) ? limitedStem : fallbackStem;
  return `${finalStem}${ext}`;
}
