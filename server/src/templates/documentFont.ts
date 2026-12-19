import { readFileSync } from 'node:fs';
import path from 'node:path';

const DOCUMENT_FONT_SPECS = [
  {
    file: 'BambookDocumentSans-Regular.woff2',
    weight: 400,
    url: 'https://bambook-font.invalid/assets/BambookDocumentSans-Regular.woff2',
  },
  {
    file: 'BambookDocumentSans-Bold.woff2',
    weight: 700,
    url: 'https://bambook-font.invalid/assets/BambookDocumentSans-Bold.woff2',
  },
] as const;

const DOCUMENT_FONT_UNICODE_RANGE =
  'U+2E80-9FFF,U+F900-FAFF,U+FE10-FE1F,U+FE30-FE4F,U+FF00-FFEF,U+20000-3FFFF';

const fontUrlToFile = new Map<string, string>(DOCUMENT_FONT_SPECS.map(spec => [spec.url, spec.file]));
const fontBufferCache = new Map<string, Buffer>();
let styles: string | undefined;
let routeStyles: string | undefined;

/**
 * Exact allowlist check for bundled server-side PDF font interception.
 * Uses RFC 2606 `.invalid` URLs because Chromium does not route unknown custom schemes
 * through Playwright `context.route` in offline mode.
 */
export function isAllowedDocumentFontUrl(url: string): boolean {
  return fontUrlToFile.has(url);
}

/**
 * Return cached raw WOFF2 bytes only for exact allowlisted font URLs.
 * Never constructs paths from arbitrary input.
 */
export function getDocumentFontBuffer(url: string): Buffer | null {
  const file = fontUrlToFile.get(url);
  if (!file) return null;
  let bytes = fontBufferCache.get(file);
  if (!bytes) {
    // Both src/templates and dist/templates resolve to server/assets/fonts.
    // Missing/corrupt assets must fail generation, rather than silently issue a bad original.
    bytes = readFileSync(path.resolve(__dirname, '../../assets/fonts', file));
    fontBufferCache.set(file, bytes);
  }
  return bytes;
}

/**
 * Lightweight `@font-face` CSS for Playwright PDF rendering via `context.route` interception.
 * Avoids sending ~10.8 MB base64 CSS payloads across CDP on every render.
 */
export function documentFontRouteStyles(): string {
  if (routeStyles !== undefined) return routeStyles;
  routeStyles = DOCUMENT_FONT_SPECS.map(
    spec =>
      `@font-face{font-family:'Bambook Document CJK';font-style:normal;font-weight:${spec.weight};src:url(${spec.url}) format('woff2');unicode-range:${DOCUMENT_FONT_UNICODE_RANGE};}`,
  ).join('');
  return routeStyles;
}

/**
 * Bundled, offline CJK faces with one Unicode value per glyph (inline base64 data URI variant).
 * Kept for backwards compatibility with callers/previews that do not use `context.route`.
 */
export function documentFontStyles(): string {
  if (styles !== undefined) return styles;
  styles = DOCUMENT_FONT_SPECS.map(spec => {
    const bytes = getDocumentFontBuffer(spec.url)!;
    return `@font-face{font-family:'Bambook Document CJK';font-style:normal;font-weight:${spec.weight};src:url(data:font/woff2;base64,${bytes.toString('base64')}) format('woff2');unicode-range:${DOCUMENT_FONT_UNICODE_RANGE};}`;
  }).join('');
  return styles;
}
