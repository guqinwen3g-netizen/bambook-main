const ACTIVE_DOC_MIME_RE = /(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|javascript|ecmascript)/i;
const SAFE_RASTER_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/avif',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'application/octet-stream',
]);
const ACTIVE_MARKUP_HEAD_RE = /^(?:\uFEFF)?\s*(?:<svg\b|<!doctype\b|<!entity\b|<html\b|<script\b|<\?xml\b)/i;
const SCRIPT_TAG_RE = /<script\b/i;

async function readBlobHeadText(blob: Blob, maxBytes = 256): Promise<string> {
  try {
    const slice = typeof blob.slice === 'function' ? blob.slice(0, maxBytes) : blob;
    if (typeof slice.text === 'function') return await slice.text();
    if (typeof slice.arrayBuffer === 'function') {
      return new TextDecoder('utf-8').decode(await slice.arrayBuffer());
    }
    return '';
  } catch {
    return '';
  }
}

/**
 * 校验远端拉取的图片 Blob 是否可安全创建 `blob:` URL，阻断 SVG/HTML/XML 等活跃文档同源 XSS 载体。
 * 对空 MIME 或 `application/octet-stream`（含部分测试夹具）额外检查前 256 字节魔术头。
 */
export async function assertSafeRasterBlob(blob: Blob, options?: { pngOnly?: boolean }): Promise<Blob> {
  const rawType = typeof blob.type === 'string' ? blob.type.split(';')[0].trim().toLowerCase() : '';
  if (rawType) {
    if (ACTIVE_DOC_MIME_RE.test(rawType)) {
      throw new Error('不允许将活跃文档作为图片直接加载');
    }
    if (options?.pngOnly) {
      if (rawType !== 'image/png' && rawType !== 'application/octet-stream') {
        throw new Error('印章图片仅支持 PNG 格式');
      }
    } else if (!SAFE_RASTER_MIMES.has(rawType)) {
      throw new Error('不支持的图片格式');
    }
  }
  if (!rawType || rawType === 'application/octet-stream') {
    const head = await readBlobHeadText(blob);
    if (ACTIVE_MARKUP_HEAD_RE.test(head) || SCRIPT_TAG_RE.test(head)) {
      throw new Error('不允许将活跃文档作为图片直接加载');
    }
  }
  return blob;
}

/** 校验公开/静态图片链接协议，仅放行站内单斜杠相对路径与 http(s)，拒绝 javascript:/data:/协议相对路径。 */
export function isSafePublicImageUrl(url: string): boolean {
  const trimmed = url.trim();
  return /^(\/(?!\/)|https?:\/\/)/i.test(trimmed);
}
