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

/** Render local UI demonstrations with a still frame until the reader chooses to play. */
export function renderManualFigure(attrs) {
  const rawAlt = /alt="([^"]*)"/.exec(attrs)?.[1] || '';
  const rawSrc = /src="([^"]*)"/.exec(attrs)?.[1] || '';
  const safeAlt = escapeHtml(rawAlt);
  const safeSrc = escapeHtml(rawSrc);
  if (!isSafeManualAssetPath(rawSrc)) {
    const safeImgAttrs = rawSrc
      ? ` src="${safeSrc}"${safeAlt ? ` alt="${safeAlt}"` : ''}`
      : attrs.replace(/alt="([^"]*)"/, () => `alt="${safeAlt}"`);
    return `<figure><img${safeImgAttrs} loading="lazy" decoding="async">${safeAlt ? `<figcaption>${safeAlt}</figcaption>` : ''}</figure>`;
  }
  const poster = escapeHtml(rawSrc.replace(/\.gif$/i, '-poster.png'));
  return `<figure class="demo"><img src="${poster}" alt="${safeAlt}" data-animation="${safeSrc}" data-still="${poster}" loading="lazy" decoding="async"><figcaption><span>${safeAlt}</span><span class="demo-controls"><button type="button" data-demo-toggle aria-pressed="false">播放操作演示</button><a href="${safeSrc}" target="_blank" rel="noopener">查看原尺寸</a></span></figcaption></figure>`;
}
