const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&(?!(?:amp|lt|gt|quot|#39|#x27);)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const isSafeManualAssetPath = (src) =>
  /^assets\/[\w/.-]+\.gif$/i.test(src)
  && !src.split('/').some(seg => seg === '' || seg === '.' || seg === '..');

const extractAttr = (attrs, name) => {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = re.exec(String(attrs ?? ''));
  return match ? (match[1] ?? match[2] ?? '') : '';
};

const isSafeStaticImgSrc = (src) => {
  const cleaned = String(src ?? '').replace(/[\u0000-\u0020\u007f]/g, '').trim();
  if (!cleaned) return false;
  if (/^(?:javascript|vbscript|data|file):/i.test(cleaned)) return false;
  if (/^https?:\/\//i.test(cleaned)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned)) return false;
  if (cleaned.startsWith('//')) return false;
  return !cleaned.split(/[/?#]/)[0]?.includes(':');
};

/** Render local UI demonstrations with a still frame until the reader chooses to play. */
export function renderManualFigure(attrs) {
  const rawAlt = extractAttr(attrs, 'alt');
  const rawSrc = extractAttr(attrs, 'src');
  const safeAlt = escapeHtml(rawAlt);
  const safeSrc = escapeHtml(rawSrc);
  if (!isSafeManualAssetPath(rawSrc)) {
    const srcAttr = isSafeStaticImgSrc(rawSrc) ? ` src="${safeSrc}"` : '';
    const altAttr = safeAlt ? ` alt="${safeAlt}"` : '';
    return `<figure><img${srcAttr}${altAttr} loading="lazy" decoding="async">${safeAlt ? `<figcaption>${safeAlt}</figcaption>` : ''}</figure>`;
  }
  const poster = escapeHtml(rawSrc.replace(/\.gif$/i, '-poster.png'));
  return `<figure class="demo"><img src="${poster}" alt="${safeAlt}" data-animation="${safeSrc}" data-still="${poster}" loading="lazy" decoding="async"><figcaption><span>${safeAlt}</span><span class="demo-controls"><button type="button" data-demo-toggle aria-pressed="false">播放操作演示</button><a href="${safeSrc}" target="_blank" rel="noopener">查看原尺寸</a></span></figcaption></figure>`;
}
