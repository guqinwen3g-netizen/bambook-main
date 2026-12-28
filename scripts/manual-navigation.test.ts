import fs from 'node:fs';
import {expect,it,vi} from 'vitest';
import {JSDOM} from 'jsdom';
import {manualNavigationRuntime} from './manual-navigation.mjs';
it('shows one learning page and restores the full navigation after an empty search',()=>{
 vi.useFakeTimers();
 const d=new JSDOM('<input id="q"><nav class="nav-part"><a class="nav-item" data-target="start"></a><a class="nav-item" data-target="lesson"></a></nav><main id="content"><section id="start" class="chapter">首页</section><section id="lesson" class="chapter">结算</section></main>',{runScripts:'outside-only',url:'https://manual.example/#lesson'});
 try{
  d.window.eval(manualNavigationRuntime);const doc=d.window.document;
  expect((doc.getElementById('start') as HTMLElement).hidden).toBe(true);expect((doc.getElementById('lesson') as HTMLElement).hidden).toBe(false);
  const query=doc.getElementById('q') as HTMLInputElement;query.value='不存在';query.dispatchEvent(new d.window.Event('input'));
  vi.advanceTimersByTime(120);
  expect((doc.querySelector('.nav-part') as HTMLElement).hidden).toBe(true);
  query.value='';query.dispatchEvent(new d.window.Event('input'));expect((doc.querySelector('.nav-part') as HTMLElement).hidden).toBe(false);expect(doc.getElementById('no-hit')).toBeNull();
 }finally{d.window.close();vi.useRealTimers();}
});

it('opens and scrolls directly to a role heading, including after a search is cleared',()=>{
 const d=new JSDOM('<input id="q"><nav class="nav-part"><a class="nav-item" data-target="sop-overview"></a></nav><main id="content"><section id="start" class="chapter">首页</section><section id="sop-overview" class="chapter"><h3 id="sop-role-财务">财务</h3></section></main>',{runScripts:'outside-only',url:'https://manual.example/#sop-role-%E8%B4%A2%E5%8A%A1'});
 const doc=d.window.document,heading=doc.getElementById('sop-role-财务')!,scroll=vi.fn();heading.scrollIntoView=scroll;d.window.scrollTo=vi.fn();
 d.window.eval(manualNavigationRuntime);
 expect((doc.getElementById('sop-overview') as HTMLElement).hidden).toBe(false);expect((doc.getElementById('start') as HTMLElement).hidden).toBe(true);expect(scroll).toHaveBeenCalledOnce();
 const query=doc.getElementById('q') as HTMLInputElement;query.value='无匹配';query.dispatchEvent(new d.window.Event('input'));query.value='';query.dispatchEvent(new d.window.Event('input'));
 expect((doc.getElementById('sop-overview') as HTMLElement).hidden).toBe(false);expect(doc.getElementById('no-hit')).toBeNull();d.window.close();
});

it('prints only the requested course when a search exposes several courses and restores the reading state',()=>{
 vi.useFakeTimers();
 const d=new JSDOM('<input id="q"><nav class="nav-part"></nav><main id="content"><section id="start" class="chapter">首页</section><section id="first" class="chapter">结算<button data-print>打印本课 SOP</button></section><section id="second" class="chapter">结算</section></main>',{runScripts:'outside-only',url:'https://manual.example/'});
 try{
  const doc=d.window.document;d.window.scrollTo=vi.fn();d.window.print=vi.fn(()=>{
   expect(doc.body.hasAttribute('data-print-sop')).toBe(true);expect([...doc.querySelectorAll('[data-print-selected]')].map(node=>node.id)).toEqual(['first']);
   d.window.dispatchEvent(new d.window.Event('afterprint'));
  });
  d.window.eval(manualNavigationRuntime);const query=doc.getElementById('q') as HTMLInputElement;query.value='结算';query.dispatchEvent(new d.window.Event('input'));
  vi.advanceTimersByTime(120);
  expect((doc.getElementById('second') as HTMLElement).hidden).toBe(false);(doc.querySelector('[data-print]') as HTMLButtonElement).click();
  expect(d.window.print).toHaveBeenCalledOnce();expect(doc.body.hasAttribute('data-print-sop')).toBe(false);expect(doc.querySelector('[data-print-selected]')).toBeNull();expect(query.value).toBe('结算');expect((doc.getElementById('second') as HTMLElement).hidden).toBe(false);
 }finally{d.window.close();vi.useRealTimers();}
});

it('injects role navigation and opens the matching role page directly from ?role= or #role-',()=>{
 const d=new JSDOM('<input id="q"><nav class="toc"><div class="nav-part"><a class="nav-item" data-target="start">学习首页</a></div></nav><main id="content"><section id="start" class="chapter"><p class="start-intro">概览</p></section><section id="role-sales" class="chapter role-manual" data-role="sales" data-role-label="业务员" data-role-summary="报价与接单">业务员内容</section><section id="role-finance" class="chapter role-manual" data-role="finance" data-role-label="财务与会计" data-role-summary="收付款与结账">财务内容</section></main>',{runScripts:'outside-only',url:'https://manual.example/?role=finance'});
 d.window.scrollTo=vi.fn();
 d.window.eval(manualNavigationRuntime);
 const doc=d.window.document;
 expect(doc.querySelectorAll('nav.toc [data-role-nav] .nav-item')).toHaveLength(2);
 expect(doc.querySelectorAll('#start [data-start-roles] .role-card')).toHaveLength(2);
 expect((doc.getElementById('role-finance') as HTMLElement).hidden).toBe(false);
 expect((doc.getElementById('role-sales') as HTMLElement).hidden).toBe(true);
 expect((doc.getElementById('start') as HTMLElement).hidden).toBe(true);
 expect(doc.querySelector('nav.toc .nav-item[data-target="role-finance"]')?.classList.contains('active')).toBe(true);
 d.window.location.hash='#role-sales';
 d.window.dispatchEvent(new d.window.HashChangeEvent('hashchange'));
 expect((doc.getElementById('role-sales') as HTMLElement).hidden).toBe(false);
 expect((doc.getElementById('role-finance') as HTMLElement).hidden).toBe(true);
 expect(doc.querySelector('nav.toc .nav-item[data-target="role-sales"]')?.classList.contains('active')).toBe(true);
 d.window.close();
});

it('shows animation course counts on start role cards and dispatches manual-pagechange on navigation/search',()=>{
 vi.useFakeTimers();
 const d=new JSDOM('<input id="q"><nav class="toc"><div class="nav-part"><a class="nav-item" data-target="start">学习首页</a></div></nav><main id="content"><section id="start" class="chapter"><p class="start-intro">概览</p></section><section id="role-sales" class="chapter role-manual" data-role="sales" data-role-label="业务员" data-role-summary="报价与接单" data-role-lessons="10">业务员内容</section></main>',{runScripts:'outside-only',url:'https://manual.example/'});
 try{
  const onChange=vi.fn();
  d.window.addEventListener('manual-pagechange',onChange);
  d.window.scrollTo=vi.fn();
  d.window.eval(manualNavigationRuntime);
  const doc=d.window.document;
  expect(doc.querySelector('#start .role-card[data-role-card="sales"] .role-card-count')?.textContent).toBe('含 10 节图示动画课');
  expect(onChange).toHaveBeenCalledTimes(1);
  const query=doc.getElementById('q') as HTMLInputElement;
  query.value='业务员';query.dispatchEvent(new d.window.Event('input'));
  expect(onChange).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(120);
  expect(onChange).toHaveBeenCalledTimes(2);
 }finally{d.window.close();vi.useRealTimers();}
});

it('redirects legacy role hashes and query params (#role-procurement -> #role-sales, #role-production_qc -> #role-qc) without 404',()=>{
 const html='<input id="q"><nav class="toc"><div class="nav-part"><a class="nav-item" data-target="start">学习首页</a></div></nav><main id="content"><section id="start" class="chapter"><p class="start-intro">概览</p></section><section id="role-sales" class="chapter role-manual" data-role="sales" data-role-label="业务员" data-role-summary="主线">业务员</section><section id="role-qc" class="chapter role-manual" data-role="qc" data-role-label="专业 QC" data-role-summary="质检">QC</section></main>';
 for(const [url,expectedId] of [
  ['https://manual.example/#role-procurement','role-sales'],
  ['https://manual.example/#role-production_qc','role-qc'],
  ['https://manual.example/#role-procurement-每日工作节奏','role-sales'],
  ['https://manual.example/?role=procurement','role-sales'],
  ['https://manual.example/?role=production_qc','role-qc'],
 ] as const){
  const d=new JSDOM(html,{runScripts:'outside-only',url});
  d.window.scrollTo=vi.fn();
  d.window.eval(manualNavigationRuntime);
  const doc=d.window.document;
  expect((doc.getElementById(expectedId) as HTMLElement).hidden,url).toBe(false);
  expect((doc.getElementById('start') as HTMLElement).hidden,url).toBe(true);
  expect(doc.querySelector(`nav.toc .nav-item[data-target="${expectedId}"]`)?.classList.contains('active'),url).toBe(true);
  d.window.close();
 }
});

it('redirects retired order-handoff anchors (#tutorial-order-handoff, #order-handoff) to #tutorial-shipment-handover-submit',()=>{
 const html='<input id="q"><nav class="toc"><div class="nav-part"><a class="nav-item" data-target="start">学习首页</a><a class="nav-item" data-target="tutorial-shipment-handover-submit">按票出运交接</a></div></nav><main id="content"><section id="start" class="chapter">首页</section><section id="tutorial-shipment-handover-submit" class="chapter">按票出运交接课</section></main>';
 for(const url of [
  'https://manual.example/#tutorial-order-handoff',
  'https://manual.example/#order-handoff',
  'https://manual.example/#tutorial-order-handoff-step-1',
 ]){
  const d=new JSDOM(html,{runScripts:'outside-only',url});
  d.window.scrollTo=vi.fn();
  d.window.eval(manualNavigationRuntime);
  const doc=d.window.document;
  expect((doc.getElementById('tutorial-shipment-handover-submit') as HTMLElement).hidden,url).toBe(false);
  expect((doc.getElementById('start') as HTMLElement).hidden,url).toBe(true);
  expect(d.window.location.hash,url).toBe('#tutorial-shipment-handover-submit');
  expect(doc.querySelector('nav.toc .nav-item[data-target="tutorial-shipment-handover-submit"]')?.classList.contains('active'),url).toBe(true);
  d.window.close();
 }
});

it('toggles light/dark theme via topbar button, persists to bambook.device.theme, and syncs across storage events',()=>{
 const html='<input id="q"><button type="button" class="theme-toggle" data-theme-toggle aria-label="切换浅色/深色主题" aria-pressed="false"><span data-theme-label>深色</span></button><main id="content"><section id="start" class="chapter">首页</section></main>';
 const d=new JSDOM(html,{runScripts:'outside-only',url:'https://manual.example/'});
 d.window.scrollTo=vi.fn();
 d.window.matchMedia=(query:string)=>({matches:false,media:query,addEventListener:()=>{},removeEventListener:()=>{}} as any);
 d.window.eval(manualNavigationRuntime);
 const doc=d.window.document;
 const btn=doc.querySelector('[data-theme-toggle]') as HTMLButtonElement;
 expect(doc.documentElement.dataset.theme).toBe('light');
 expect(btn.getAttribute('aria-pressed')).toBe('false');
 expect(btn.querySelector('[data-theme-label]')?.textContent).toBe('深色');

 btn.click();
 expect(doc.documentElement.dataset.theme).toBe('dark');
 expect(btn.getAttribute('aria-pressed')).toBe('true');
 expect(btn.querySelector('[data-theme-label]')?.textContent).toBe('浅色');
 expect(d.window.localStorage.getItem('bambook.device.theme')).toBe('"dark"');

 btn.click();
 expect(doc.documentElement.dataset.theme).toBe('light');
 expect(btn.getAttribute('aria-pressed')).toBe('false');
 expect(d.window.localStorage.getItem('bambook.device.theme')).toBe('"light"');

 // Cross-tab storage sync updates dataset.theme and button aria-pressed.
 d.window.localStorage.setItem('bambook.device.theme','"dark"');
 d.window.dispatchEvent(new d.window.StorageEvent('storage',{key:'bambook.device.theme',newValue:'"dark"'}));
 expect(doc.documentElement.dataset.theme).toBe('dark');
 expect(btn.getAttribute('aria-pressed')).toBe('true');
 d.window.close();
});

it('shows back-to-top button after 420px scroll and respects prefers-reduced-motion',()=>{
 const html='<header class="topbar"><button type="button" class="back-to-top" data-back-to-top hidden>顶部</button><input id="q"></header><main id="content"><section id="start" class="chapter">首页</section></main>';
 const d=new JSDOM(html,{runScripts:'outside-only',url:'https://manual.example/'});
 let y=0,reduced=false;
 Object.defineProperty(d.window,'scrollY',{configurable:true,get:()=>y});
 const scrollTo=vi.fn();
 d.window.scrollTo=scrollTo;
 d.window.matchMedia=(query:string)=>({matches:query.includes('prefers-reduced-motion')?reduced:false,media:query,addEventListener:()=>{},removeEventListener:()=>{}} as any);
 d.window.eval(manualNavigationRuntime);
 const btn=d.window.document.querySelector('[data-back-to-top]') as HTMLButtonElement;
 expect(btn.hidden).toBe(true);

 y=420;
 d.window.dispatchEvent(new d.window.Event('scroll'));
 expect(btn.hidden).toBe(true);

 y=421;
 d.window.dispatchEvent(new d.window.Event('scroll'));
 expect(btn.hidden).toBe(false);

 btn.click();
 expect(scrollTo).toHaveBeenLastCalledWith({top:0,behavior:'smooth'});

 reduced=true;
 btn.click();
 expect(scrollTo).toHaveBeenLastCalledWith({top:0,behavior:'instant'});
 d.window.close();
});

it('collapses role handoff flow by default on narrow screens and expands/collapses on click',()=>{
 const html='<input id="q"><main id="content"><section id="start" class="chapter"><div class="role-flow-wrap" data-role-flow-wrap><button type="button" class="role-flow-toggle" data-role-flow-toggle aria-expanded="false"><span data-role-flow-action>展开 ▾</span></button><div class="role-flow" data-role-flow>内容</div></div></section></main>';
 const d=new JSDOM(html,{runScripts:'outside-only',url:'https://manual.example/'});
 let narrow=true;
 d.window.scrollTo=vi.fn();
 d.window.matchMedia=(query:string)=>({matches:query.includes('700px')?narrow:false,media:query,addEventListener:()=>{},removeEventListener:()=>{}} as any);
 d.window.eval(manualNavigationRuntime);
 const doc=d.window.document;
 const wrap=doc.querySelector('[data-role-flow-wrap]') as HTMLElement;
 const btn=doc.querySelector('[data-role-flow-toggle]') as HTMLButtonElement;
 const action=doc.querySelector('[data-role-flow-action]') as HTMLElement;

 expect(btn.getAttribute('aria-expanded')).toBe('false');
 expect(action.textContent).toContain('展开');

 btn.click();
 expect(wrap.dataset.expanded).toBe('true');
 expect(btn.getAttribute('aria-expanded')).toBe('true');
 expect(action.textContent).toContain('收起');

 btn.click();
 expect(wrap.dataset.expanded).toBe('false');
 expect(btn.getAttribute('aria-expanded')).toBe('false');
 expect(action.textContent).toContain('展开');

 narrow=false;
 d.window.dispatchEvent(new d.window.Event('resize'));
 expect(btn.getAttribute('aria-expanded')).toBe('true');
 d.window.close();
});

it('docks back-to-top inside sticky topbar without fixed bottom-right overlap over lesson footer controls',()=>{
 const source=fs.readFileSync(new URL('./wiki-build.mjs',import.meta.url),'utf8');
 // Must live inside <header class="topbar"> (between .spacer and .search) so it never collides with sticky .lesson-footer buttons across desktop/mobile viewports.
 const headerMatch=source.match(/<header class="topbar">[\s\S]*?<\/header>/);
 expect(headerMatch).not.toBeNull();
 const headerHtml=headerMatch![0];
 const backToTopBtn='<button type="button" class="back-to-top" id="back-to-top" data-back-to-top';
 expect(headerHtml).toContain(backToTopBtn);
 expect(headerHtml.indexOf('<span class="spacer"></span>')).toBeLessThan(headerHtml.indexOf(backToTopBtn));
 expect(headerHtml.indexOf(backToTopBtn)).toBeLessThan(headerHtml.indexOf('<input class="search"'));
 expect(source.match(/data-back-to-top/g)).toHaveLength(1);
 // Must not use position:fixed floating over bottom-right content or inside backdrop-filter topbar.
 const backToTopRules=source.match(/\.back-to-top\{[^}]*\}/g) ?? [];
 expect(backToTopRules.length).toBeGreaterThanOrEqual(2);
 for(const rule of backToTopRules){
  expect(rule).not.toContain('position:fixed');
  expect(rule).not.toContain('bottom:');
 }
 // Dark mode, responsive alignment/no-shift rules, and print hiding stay intact.
 expect(source).toContain(':root[data-theme=dark] .back-to-top{background:var(--bg-2);border-color:var(--line);color:var(--ink-2)}');
 expect(source).toContain('.back-to-top{min-height:40px;height:40px;padding:0 10px}');
 expect(source).toContain('.topbar .spacer{display:none}');
 expect(source).toContain('.topbar .brand{font-size:13.5px;margin-right:auto}');
 expect(source).toContain('.topbar .search{width:min(34vw,138px);flex-shrink:0}');
 expect(source).toContain('@media (max-width:420px){');
 expect(source).toContain('.topbar,nav.toc,.back-to-top{display:none}');
});
