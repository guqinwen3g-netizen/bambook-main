// 把参考应用打成一个可双击打开的 HTML（所有 JS/CSS/图片/字体内联）。
//   node dev-ui-preview/mist-atelier/app/build-single.mjs [输出路径]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const here = path.dirname(new URL(import.meta.url).pathname);
const out = process.argv[2] || path.join(here, '..', 'bambook-mist-atelier-reference.html');
execFileSync('npx', ['vite', 'build', '--config', path.join(here, 'vite.config.ts')], { stdio: 'inherit', cwd: path.join(here, '../../..') });
const dist = '/tmp/bambook-mist-build';
let html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
html = html.replace(/<script\s+src="([^"]*boot-theme\.js)"><\/script>/, (_, src) => {
  const bootPath = path.join(dist, src.replace(/^\/+/, ''));
  return fs.existsSync(bootPath)
    ? `<script>${fs.readFileSync(bootPath, 'utf8').replace(/<\/script/gi, '<\\/script')}</script>`
    : '';
});
html = html.replace(/<script type="module" crossorigin src="([^"]+)"><\/script>/, () => '');
html = html.replace(/<link rel="stylesheet" crossorigin href="([^"]+)">/, (_, href) => {
  const cssSource = fs.readFileSync(path.join(dist, href.replace(/^\/+/, '')), 'utf8').replace(/<\/style/gi, '<\\/style');
  return `<style>${cssSource}</style>`;
});
const js = fs.readdirSync(path.join(dist, 'assets')).find(f => f.endsWith('.js'));
if (!js) throw new Error(`未在 ${path.join(dist, 'assets')} 中找到构建 JS 产物`);
const fav = fs.readFileSync(path.join(here, '../../../public/brand/bambook-v3-favicon.svg'));
html = html.replace(/<link rel="icon"[^>]*>/, () => `<link rel="icon" href="data:image/svg+xml;base64,${fav.toString('base64')}">`);
const jsSource = fs.readFileSync(path.join(dist, 'assets', js), 'utf8').replace(/<\/script/gi, '<\\/script');
html = html.replace('</body>', () => `<script type="module">${jsSource}</script></body>`);
fs.writeFileSync(out, html);
console.log('wrote', out, Math.round(html.length / 1024), 'KB');
