// 把参考应用打成一个可双击打开的 HTML（所有 JS/CSS/图片/字体内联）。
//   node dev-ui-preview/mist-atelier/app/build-single.mjs [输出路径]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const worktreeHash = createHash('sha256').update(repoRoot).digest('hex').slice(0, 10);
const out = process.argv[2] || path.join(here, '..', 'bambook-mist-atelier-reference.html');
execFileSync('npx', ['vite', 'build', '--config', path.join(here, 'vite.config.ts')], {
  stdio: 'inherit',
  cwd: repoRoot,
  env: { ...process.env, MIST_SINGLE_FILE: '1' },
});
const dist = `/tmp/bambook-mist-build-${worktreeHash}`;
let html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
html = html.replace(/<script\s+src="([^"]*boot-theme\.js)"><\/script>/, (_, src) => {
  const bootPath = path.join(dist, src.replace(/^\/+/, ''));
  return fs.existsSync(bootPath)
    ? `<script>${fs.readFileSync(bootPath, 'utf8').replace(/<\/script/gi, '<\\/script')}</script>`
    : '';
});
let entrySrc = '';
html = html.replace(/<script type="module" crossorigin src="([^"]+)"><\/script>/, (_, src) => {
  entrySrc = src;
  return '';
});
html = html.replace(/<link rel="stylesheet" crossorigin href="([^"]+)">/, (_, href) => {
  const cssSource = fs.readFileSync(path.join(dist, href.replace(/^\/+/, '')), 'utf8').replace(/<\/style/gi, '<\\/style');
  return `<style>${cssSource}</style>`;
});
const entryPath = entrySrc ? path.join(dist, entrySrc.replace(/^\/+/, '')) : '';
if (!entryPath || !fs.existsSync(entryPath)) {
  throw new Error(`未在 ${dist} 中找到入口 JS 产物（${entrySrc || 'missing script tag'}）`);
}
const jsFiles = fs.readdirSync(path.join(dist, 'assets')).filter(f => f.endsWith('.js'));
if (jsFiles.length !== 1) {
  throw new Error(`单文件构建预期唯一 JS 产物，实际产出 ${jsFiles.length} 个：${jsFiles.join(', ')}`);
}
const fav = fs.readFileSync(path.join(repoRoot, 'public/brand/bambook-v3-favicon.svg'));
html = html.replace(/<link rel="icon"[^>]*>/, () => `<link rel="icon" href="data:image/svg+xml;base64,${fav.toString('base64')}">`);
const jsSource = fs.readFileSync(entryPath, 'utf8').replace(/<\/script/gi, '<\\/script');
html = html.replace('</body>', () => `<script type="module">${jsSource}</script></body>`);
fs.writeFileSync(out, html);
console.log('wrote', out, Math.round(html.length / 1024), 'KB');
