import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/urbanist/latin-300.css';
import '@fontsource/urbanist/latin-400.css';
import '@fontsource/urbanist/latin-500.css';
import '@fontsource/urbanist/latin-600.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '../../../styles/mist/mist.css';
import { ensureEnglishCatalogue, interfaceLocale } from '../../../services/interfaceLanguage';
import { ReferenceApp } from './ReferenceApp';

// 仅抑制 Vite 默认抛出的未捕获 preloadError（尤其是后台空闲预加载无关页面分包失败时绝不静默整页刷新掐断语音或聊天）；
// 真正访问前台目标页面时的 250ms 重试与无感恢复统一由 pageRegistry + PageLoadBoundary 接管。
window.addEventListener('vite:preloadError', event => {
  event.preventDefault();
});

const style = document.createElement('style');
style.textContent = 'html,body{margin:0;height:100%;overflow:hidden}@media (max-width:760px){html,body{overflow:auto}}';
document.head.appendChild(style);
const render = () => createRoot(document.getElementById('root')!).render(<React.StrictMode><ReferenceApp /></React.StrictMode>);
if (interfaceLocale() === 'en-US') void ensureEnglishCatalogue().catch(() => {}).finally(render);
else render();
