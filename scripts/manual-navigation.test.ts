import {expect,it,vi} from 'vitest';
import {JSDOM} from 'jsdom';
import {manualNavigationRuntime} from './manual-navigation.mjs';
it('shows one learning page and restores the full navigation after an empty search',()=>{
 const d=new JSDOM('<input id="q"><nav class="nav-part"><a class="nav-item" data-target="start"></a><a class="nav-item" data-target="lesson"></a></nav><main id="content"><section id="start" class="chapter">首页</section><section id="lesson" class="chapter">结算</section></main>',{runScripts:'outside-only',url:'https://manual.example/#lesson'});
 d.window.eval(manualNavigationRuntime);const doc=d.window.document;
 expect((doc.getElementById('start') as HTMLElement).hidden).toBe(true);expect((doc.getElementById('lesson') as HTMLElement).hidden).toBe(false);
 const query=doc.getElementById('q') as HTMLInputElement;query.value='不存在';query.dispatchEvent(new d.window.Event('input'));
 expect((doc.querySelector('.nav-part') as HTMLElement).hidden).toBe(true);
 query.value='';query.dispatchEvent(new d.window.Event('input'));expect((doc.querySelector('.nav-part') as HTMLElement).hidden).toBe(false);expect(doc.getElementById('no-hit')).toBeNull();d.window.close();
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
 const d=new JSDOM('<input id="q"><nav class="nav-part"></nav><main id="content"><section id="start" class="chapter">首页</section><section id="first" class="chapter">结算<button data-print>打印本课 SOP</button></section><section id="second" class="chapter">结算</section></main>',{runScripts:'outside-only',url:'https://manual.example/'});
 const doc=d.window.document;d.window.scrollTo=vi.fn();d.window.print=vi.fn(()=>{
  expect(doc.body.hasAttribute('data-print-sop')).toBe(true);expect([...doc.querySelectorAll('[data-print-selected]')].map(node=>node.id)).toEqual(['first']);
 });
 d.window.eval(manualNavigationRuntime);const query=doc.getElementById('q') as HTMLInputElement;query.value='结算';query.dispatchEvent(new d.window.Event('input'));
 expect((doc.getElementById('second') as HTMLElement).hidden).toBe(false);(doc.querySelector('[data-print]') as HTMLButtonElement).click();
 expect(d.window.print).toHaveBeenCalledOnce();expect(doc.body.hasAttribute('data-print-sop')).toBe(false);expect(doc.querySelector('[data-print-selected]')).toBeNull();expect(query.value).toBe('结算');expect((doc.getElementById('second') as HTMLElement).hidden).toBe(false);d.window.close();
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
 const d=new JSDOM('<input id="q"><nav class="toc"><div class="nav-part"><a class="nav-item" data-target="start">学习首页</a></div></nav><main id="content"><section id="start" class="chapter"><p class="start-intro">概览</p></section><section id="role-sales" class="chapter role-manual" data-role="sales" data-role-label="业务员" data-role-summary="报价与接单" data-role-lessons="10">业务员内容</section></main>',{runScripts:'outside-only',url:'https://manual.example/'});
 const onChange=vi.fn();
 d.window.addEventListener('manual-pagechange',onChange);
 d.window.scrollTo=vi.fn();
 d.window.eval(manualNavigationRuntime);
 const doc=d.window.document;
 expect(doc.querySelector('#start .role-card[data-role-card="sales"] .role-card-count')?.textContent).toBe('含 10 节图示动画课');
 expect(onChange).toHaveBeenCalledTimes(1);
 const query=doc.getElementById('q') as HTMLInputElement;
 query.value='业务员';query.dispatchEvent(new d.window.Event('input'));
 expect(onChange).toHaveBeenCalledTimes(2);
 d.window.close();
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
