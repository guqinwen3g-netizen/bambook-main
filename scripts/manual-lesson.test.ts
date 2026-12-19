import {expect,it,vi} from 'vitest';
import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {renderLesson,renderLessonShowcase,renderLessonMediaCards,lessonRuntime,lessonStyles,loadCapture} from './manual-lesson.mjs';
const WIKI=fileURLToPath(new URL('../wiki',import.meta.url));
const lessons=readdirSync(`${WIKI}/lessons`).filter(f=>f.endsWith('.json')).map(f=>JSON.parse(readFileSync(`${WIKI}/lessons/${f}`,'utf8')));
const settlement=lessons.find(l=>l.id==='tutorial-settlement');
const readyImages=(window:any)=>{Object.defineProperties(window.HTMLImageElement.prototype,{complete:{configurable:true,get:()=>true},naturalWidth:{configurable:true,get:()=>2880}});};
const make=(lesson=settlement)=>{const dom=new JSDOM(renderLesson(lesson,loadCapture(WIKI,lesson)),{runScripts:'outside-only',pretendToBeVisual:true});readyImages(dom.window);dom.window.eval(lessonRuntime);
 const q=(s:string)=>dom.window.document.querySelector(s) as HTMLElement,click=(s:string)=>q(s).click();return {dom,q,click};};
it('every lesson matches its real-UI capture frame by frame and only references captured local images',()=>{
 for(const lesson of lessons){const capture=loadCapture(WIKI,lesson),html=renderLesson(lesson,capture);
  expect(capture.frames).toHaveLength(lesson.steps.length);
  for(const f of capture.frames){expect(f.target.width).toBeGreaterThan(0);expect(f.target.x+f.target.width).toBeLessThanOrEqual(capture.viewport.width);}
  expect([...html.matchAll(/assets\/lessons\/[\w-]+\/[\w.]+/g)].every(m=>m[0].startsWith(`assets/lessons/${lesson.capture}/`))).toBe(true);
  expect(html).not.toMatch(/<form|action=|青屿|qingyu|Panda|jiangsupanda/i);}
 expect(lessonRuntime).not.toMatch(/fetch|XMLHttpRequest/);
 expect(lessonRuntime).toContain('bambook.manual.completed.v1');
});
it('practice: a click outside the highlighted control only hints; the highlighted control completes the step and next advances the frame',async()=>{
 vi.useFakeTimers();const {dom,q,click}=make();
 try{
  await vi.advanceTimersByTimeAsync(1200);
  expect((q('[data-img]') as HTMLImageElement).getAttribute('src')).toBe('assets/lessons/settlement/01.webp');
  click('[data-shot]');expect(q('[data-hint]').textContent).toBe('点击亮起的位置');expect(q('[data-step="0"]').classList.contains('done')).toBe(false);
  click('[data-hotspot]');await vi.advanceTimersByTimeAsync(0);expect(q('[data-step="0"]').classList.contains('done')).toBe(true);
  click('[data-lesson-next]');await vi.advanceTimersByTimeAsync(1200);expect((q('[data-img]') as HTMLImageElement).getAttribute('src')).toBe('assets/lessons/settlement/02.webp');
  click('[data-step="4"]');await vi.advanceTimersByTimeAsync(1200);expect(q('[data-hotspot]').getAttribute('aria-label')).toBe(settlement.steps[4].tip);
  click('[data-step-panel="4"] [data-choice="1"]');expect(q('[data-step-panel="4"] [data-choice-reply]').textContent).toContain('不对');
  click('[data-step="6"]');await vi.advanceTimersByTimeAsync(1200);click('[data-lesson-next]');await vi.advanceTimersByTimeAsync(1200);expect(q('[data-lesson-done]').hidden).toBe(false);
 }finally{dom.window.close();vi.useRealTimers();}
});
it('demo: types the captured value, pauses without progress, resumes and finishes on the result frame',async()=>{
 vi.useFakeTimers();const {dom,q,click}=make();
 try{
  click('[data-step="5"]');click('[data-replay]');await vi.advanceTimersByTimeAsync(2000);
  click('[data-play]');expect(q('[data-play]').textContent).toBe('▶ 继续');const typed=q('[data-value]').textContent;
  expect(typed!.length).toBeGreaterThan(0);await vi.advanceTimersByTimeAsync(3000);expect(q('[data-value]').textContent).toBe(typed);
  click('[data-play]');await vi.advanceTimersByTimeAsync(6000);expect(q('[data-value]').textContent).toBe(settlement.steps[5].fill);expect(q('[data-step="5"]').classList.contains('done')).toBe(true);
  click('[data-step="6"]');click('[data-play]');await vi.advanceTimersByTimeAsync(8000);
  expect(q('[data-lesson-done]').hidden).toBe(false);expect((q('[data-img]') as HTMLImageElement).getAttribute('src')).toBe('assets/lessons/settlement/result.webp');expect(q('[data-player-state]').textContent).toContain('本课已完成');expect(q('[data-lesson-next]').textContent).toBe('已完成');
 }finally{dom.window.close();vi.useRealTimers();}
});

it('does not initialize hidden courses and stops their animation when navigation leaves them',async()=>{
 vi.useFakeTimers();const another={...settlement,id:'second-course'};
 const dom=new JSDOM('<input id="q">'+renderLesson(settlement,loadCapture(WIKI,settlement))+renderLesson(another,loadCapture(WIKI,settlement)),{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(dom.window);
 const [first,second]=[...dom.window.document.querySelectorAll<HTMLElement>('[data-lesson]')];first.hidden=true;second.hidden=true;
 try{
  dom.window.eval(lessonRuntime);expect(first.querySelector('[data-img]')?.getAttribute('src')).toBeNull();expect(second.querySelector('[data-img]')?.getAttribute('src')).toBeNull();
  first.hidden=false;dom.window.dispatchEvent(new dom.window.Event('hashchange'));
  expect(first.querySelector('[data-img]')?.getAttribute('src')).toContain('01.webp');expect(second.querySelector('[data-img]')?.getAttribute('src')).toBeNull();
  (first.querySelector('[data-play]') as HTMLButtonElement).click();await vi.advanceTimersByTimeAsync(600);
  first.hidden=true;second.hidden=false;dom.window.dispatchEvent(new dom.window.Event('hashchange'));
  const before=first.querySelector('[data-step-status]')?.textContent;expect(first.querySelector('[data-play]')?.getAttribute('data-state')).toBe('idle');expect(first.querySelector('[data-play]')?.getAttribute('aria-label')).toBe('播放演示');
  await vi.advanceTimersByTimeAsync(10000);expect(first.querySelector('[data-step-status]')?.textContent).toBe(before);expect(second.querySelector('[data-img]')?.getAttribute('src')).toContain('01.webp');
 }finally{dom.window.close();vi.useRealTimers();}
});

it('waits for a real image before enabling playback and does not claim completion when an image fails',async()=>{
 vi.useFakeTimers();const dom=new JSDOM(renderLesson(settlement,loadCapture(WIKI,settlement)),{runScripts:'outside-only',pretendToBeVisual:true});let ready=false;
 dom.window.Date.now=()=>Date.now();
 Object.defineProperties(dom.window.HTMLImageElement.prototype,{complete:{configurable:true,get:()=>ready},naturalWidth:{configurable:true,get:()=>ready?2880:0}});
 try{
  dom.window.eval(lessonRuntime);const doc=dom.window.document;
  expect((doc.querySelector('[data-play]') as HTMLButtonElement).disabled).toBe(true);expect(doc.querySelector('[data-player-state]')?.textContent).toContain('加载');
  ready=true;await vi.advanceTimersByTimeAsync(100);expect((doc.querySelector('[data-play]') as HTMLButtonElement).disabled).toBe(false);
  ready=false;(doc.querySelector('[data-step="6"]') as HTMLButtonElement).click();await vi.advanceTimersByTimeAsync(16000);
  expect((doc.querySelector('[data-media-error]') as HTMLElement).hidden).toBe(false);expect((doc.querySelector('[data-lesson-next]') as HTMLButtonElement).disabled).toBe(true);expect((doc.querySelector('[data-lesson-done]') as HTMLElement).hidden).toBe(true);
  expect(doc.querySelector('[data-media-reload]')?.textContent).toBe('重新加载课程');
 }finally{dom.window.close();vi.useRealTimers();}
});

it('does not let a cancelled result transition replace a newly selected step',async()=>{
 const {dom,q,click}=make();click('[data-step="6"]');click('[data-lesson-next]');click('[data-step="0"]');await new Promise(resolve=>setTimeout(resolve,0));
 expect(q('[data-lesson-done]').hidden).toBe(true);expect((q('[data-img]') as HTMLImageElement).getAttribute('src')).toContain('/01.webp');dom.window.close();
});

it('embedded showcase: renders dual-column player without data-lesson attr, skips hidden chapters, and switches tabs cleanly',async()=>{
 vi.useFakeTimers();
 const second=lessons.find(l=>l.id==='tutorial-quote-send')!;
 const rows=[
  {id:settlement.id,lesson:settlement,capture:loadCapture(WIKI,settlement),contentSha256:'a'.repeat(64)},
  {id:second.id,lesson:second,capture:loadCapture(WIKI,second),contentSha256:'b'.repeat(64)},
 ];
 const showcaseHtml=renderLessonShowcase(rows,{title:'测试剧场',variant:'chapter'});
 expect(showcaseHtml).not.toMatch(/data-lesson data-frames=/);
 expect(showcaseHtml).toContain(`#${settlement.id}`);
 expect(showcaseHtml).toContain(`#${second.id}`);
 const dom=new JSDOM(`<input id="q"><section id="ch-a" class="chapter">${showcaseHtml}</section>`,{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(dom.window);
 const doc=dom.window.document;
 const chapter=doc.getElementById('ch-a') as HTMLElement;
 chapter.hidden=true;
 try{
  dom.window.eval(lessonRuntime);
  const panes=[...doc.querySelectorAll<HTMLElement>('[data-showcase-pane]')];
  const tabs=[...doc.querySelectorAll<HTMLButtonElement>('[data-showcase-tab]')];
  expect(panes).toHaveLength(2);expect(tabs).toHaveLength(2);
  // Hidden chapter must never preload images.
  expect(panes[0].querySelector('[data-img]')?.getAttribute('src')).toBeNull();
  expect(panes[1].querySelector('[data-img]')?.getAttribute('src')).toBeNull();

  // Reveal chapter: only first tab pane initializes with versioned image URL.
  chapter.hidden=false;dom.window.dispatchEvent(new dom.window.Event('manual-pagechange'));
  expect(panes[0].querySelector('[data-img]')?.getAttribute('src')).toBe(`assets/lessons/${settlement.capture}/${'a'.repeat(64)}/01.webp`);
  expect(panes[1].querySelector('[data-img]')?.getAttribute('src')).toBeNull();

  // Start playing pane 0, then switch to tab 1: pane 0 pauses and pane 1 loads.
  (panes[0].querySelector('[data-play]') as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(500);
  expect(panes[0].querySelector('[data-play]')?.getAttribute('data-state')).toBe('playing');
  tabs[1].click();
  expect(panes[0].hidden).toBe(true);expect(panes[1].hidden).toBe(false);
  expect(tabs[0].getAttribute('aria-selected')).toBe('false');expect(tabs[1].getAttribute('aria-selected')).toBe('true');
  expect(panes[0].querySelector('[data-play]')?.getAttribute('data-state')).toBe('idle');
  expect(panes[1].querySelector('[data-img]')?.getAttribute('src')).toBe(`assets/lessons/${second.capture}/${'b'.repeat(64)}/01.webp`);

  // Hide chapter again: active pane 1 must pause cleanly.
  (panes[1].querySelector('[data-play]') as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(400);
  chapter.hidden=true;dom.window.dispatchEvent(new dom.window.Event('hashchange'));
  expect(panes[1].querySelector('[data-play]')?.getAttribute('data-state')).toBe('idle');
 }finally{dom.window.close();vi.useRealTimers();}
});

it('renders 16:10 lesson media cards with versioned thumbnail, play badge, role tag and step count',()=>{
 const rows=[{id:settlement.id,lesson:settlement,capture:loadCapture(WIKI,settlement),contentSha256:'c'.repeat(64)}];
 const html=renderLessonMediaCards(rows,{badgeText:'▶ 动画课',headingTag:'h2'});
 const dom=new JSDOM(html),doc=dom.window.document;
 const card=doc.querySelector<HTMLAnchorElement>('.lesson-media-card')!;
 expect(card.getAttribute('href')).toBe(`#${settlement.id}`);
 expect(card.querySelector('img')?.getAttribute('src')).toBe(`assets/lessons/${settlement.capture}/${'c'.repeat(64)}/01.webp`);
 expect(card.querySelector('.lesson-media-badge')?.textContent).toBe('▶ 动画课');
 expect(card.querySelector('.learning-card-tag')?.textContent).toBe(settlement.role);
 expect(card.querySelector('h2')?.textContent).toContain(settlement.title);
 expect(card.querySelector('.lesson-media-steps')?.textContent).toBe(`${settlement.steps.length} 步`);
 dom.window.close();
});

it('narrow viewport: uses distinct ▶ / ❚❚ play icons without truncation, updates on resize, and stays safe before mount',async()=>{
 vi.useFakeTimers();
 const rows=[{id:settlement.id,lesson:settlement,capture:loadCapture(WIKI,settlement),contentSha256:'d'.repeat(64)}];
 const html=renderLessonShowcase(rows,{title:'窄屏剧场',variant:'role',showcaseId:'narrow-test'});
 // Mount-before markup wraps the label text in .lesson-btn-text so <=700px CSS hides it before JS mounts.
 expect(html).toContain('<span class="lesson-play-icon" aria-hidden="true">▶</span><span class="lesson-btn-text"> 播放图示动画</span>');
 let isNarrow=true;
 const dom=new JSDOM(`<input id="q">${html}`,{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(dom.window);
 dom.window.matchMedia=(query:string)=>({matches:query.includes('700px')?isNarrow:false,media:query,addEventListener:()=>{},removeEventListener:()=>{}} as any);
 try{
  dom.window.eval(lessonRuntime);
  const playBtn=dom.window.document.querySelector('[data-play]') as HTMLButtonElement;
  expect(playBtn.textContent).toBe('▶');
  playBtn.click();
  await vi.advanceTimersByTimeAsync(150);
  expect(playBtn.textContent).toBe('❚❚');
  expect(playBtn.getAttribute('aria-label')).toBe('暂停');
  playBtn.click();
  expect(playBtn.textContent).toBe('▶');
  expect(playBtn.getAttribute('aria-label')).toBe('继续');
  isNarrow=false;
  dom.window.dispatchEvent(new dom.window.Event('resize'));
  expect(playBtn.textContent).toBe('▶ 继续');
  isNarrow=true;
  dom.window.dispatchEvent(new dom.window.Event('resize'));
  expect(playBtn.textContent).toBe('▶');
 }finally{dom.window.close();vi.useRealTimers();}
});

it('supports ARIA tablist navigation, showcase keyboard shortcuts without hijacking search, and showcase-rail auto-scroll',async()=>{
 vi.useFakeTimers();
 const second=lessons.find(l=>l.id==='tutorial-quote-send')!;
 const rows=[
  {id:settlement.id,lesson:settlement,capture:loadCapture(WIKI,settlement),contentSha256:'a'.repeat(64)},
  {id:second.id,lesson:second,capture:loadCapture(WIKI,second),contentSha256:'b'.repeat(64)},
 ];
 const html=renderLessonShowcase(rows,{title:'无障碍剧场',variant:'chapter',showcaseId:'a11y-sc'});
 const dom=new JSDOM(`<input id="q">${html}`,{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(dom.window);
 const doc=dom.window.document;
 try{
  dom.window.eval(lessonRuntime);
  const tabs=[...doc.querySelectorAll<HTMLButtonElement>('[data-showcase-tab]')];
  const panes=[...doc.querySelectorAll<HTMLElement>('[data-showcase-pane]')];
  expect(tabs[0].getAttribute('aria-controls')).toBe(panes[0].id);
  expect(tabs[0].getAttribute('tabindex')).toBe('0');
  expect(tabs[1].getAttribute('tabindex')).toBe('-1');
  expect(panes[0].getAttribute('role')).toBe('tabpanel');
  expect(panes[0].getAttribute('aria-labelledby')).toBe(tabs[0].id);

  // ArrowRight switches tab and updates roving tabindex; Home returns to tab 0.
  tabs[0].focus();
  tabs[0].dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  expect(tabs[1].getAttribute('aria-selected')).toBe('true');
  expect(tabs[1].tabIndex).toBe(0);
  expect(tabs[0].tabIndex).toBe(-1);
  expect(panes[1].hidden).toBe(false);
  tabs[1].dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Home',bubbles:true}));
  expect(tabs[0].getAttribute('aria-selected')).toBe('true');
  expect(panes[0].hidden).toBe(false);

  // Keyboard shortcuts inside active showcase pane: Space plays, Escape pauses, ArrowRight advances, R replays.
  const pane0=panes[0];
  const stage0=pane0.querySelector('[data-stage]') as HTMLElement;
  const play0=pane0.querySelector('[data-play]') as HTMLButtonElement;
  const railBox=pane0.querySelector('.showcase-rail') as HTMLElement;
  const railScrollCalls:number[]=[];
  Object.defineProperty(railBox,'clientHeight',{configurable:true,get:()=>80});
  railBox.getBoundingClientRect=()=>({top:0,bottom:80,left:0,right:200,width:200,height:80,x:0,y:0,toJSON:()=>{}} as DOMRect);
  railBox.scrollTo=((opts:any)=>{const top=typeof opts==='object'?opts.top:opts;railBox.scrollTop=top;railScrollCalls.push(top);}) as any;
  const step1Btn=pane0.querySelector('[data-step="1"]') as HTMLElement;
  step1Btn.getBoundingClientRect=()=>({top:120,bottom:150,left:0,right:200,width:200,height:30,x:0,y:120,toJSON:()=>{}} as DOMRect);

  stage0.focus();
  stage0.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:' ',code:'Space',bubbles:true}));
  await vi.advanceTimersByTimeAsync(150);
  expect(play0.getAttribute('data-state')).toBe('playing');
  stage0.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  expect(play0.getAttribute('aria-label')).toBe('继续');

  stage0.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  expect(pane0.querySelector('[data-step-status]')?.textContent).toContain('第 2 步');
  expect(railScrollCalls.length).toBeGreaterThan(0);

  stage0.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'r',bubbles:true}));
  await vi.advanceTimersByTimeAsync(150);
  expect(play0.getAttribute('data-state')).toBe('playing');
  stage0.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));

  // Search input is never hijacked by lesson shortcuts.
  const search=doc.getElementById('q') as HTMLInputElement;
  search.focus();
  search.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  expect(pane0.querySelector('[data-step-status]')?.textContent).toContain('第 2 步');
 }finally{dom.window.close();vi.useRealTimers();}
});

it('includes WCAG AA dark step-circle contrast, 44px mobile targets, scroll-margin-top, and flex media card arrows',()=>{
 expect(lessonStyles).toContain(':root[data-theme=dark] .showcase-rail button[aria-current] .rail-n{background:#3b7b92;color:#fff}');
 expect(lessonStyles).toContain(':root[data-theme=dark] .lesson-rail button[aria-current] .rail-n{background:#3b7b92;color:#fff}');
 expect(lessonStyles).toContain(':root[data-theme=dark] .lesson-footer [data-lesson-next]{background:#3b7b92;color:#fff}');
 expect(lessonStyles).toContain('background:rgba(14,26,33,.72)');
 expect(lessonStyles).toContain('.showcase-stage{padding:14px 16px;display:flex;flex-direction:column;gap:8px;min-width:0;scroll-margin-top:72px}');
 expect(lessonStyles).toContain('.showcase-play,.showcase-ghost,.showcase-next{min-width:44px;min-height:44px;white-space:nowrap}');
 expect(lessonStyles).not.toContain('float:right');
 expect(lessonStyles).toContain('.lesson-media-card:focus-visible');
 expect(lessonStyles).toContain('.lesson-lightbox{position:fixed');
 expect(lessonStyles).toContain('.lesson-done-badge{');
 expect(lessonStyles).toContain('.nav-done-mark{');
 expect(lessonStyles).toContain('@media print{html.lightbox-open{overflow:visible!important;height:auto!important}');
});

it('wraps long lesson step rails with readable pill columns instead of squeezing --rail-n into one row',()=>{
 expect(lessonStyles).toContain('.lesson-rail{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,172px),1fr));gap:8px;list-style:none;padding:0;margin:0 0 16px}');
 expect(lessonStyles).not.toContain('repeat(var(--rail-n');
 expect(lessonStyles).toContain('.lesson-rail li{margin:0;padding:0;min-width:0}');
 expect(lessonStyles).toContain('.rail-t{min-width:0;overflow-wrap:anywhere}');
});

it('cycles playback speed (1x -> 1.5x -> 0.75x -> 1x) in standalone lessons and showcases while enforcing >=1400ms floor',async()=>{
 vi.useFakeTimers();
 const {dom,q}=make();
 try{
  const speedBtn=q('.lesson-bar [data-speed]') as HTMLButtonElement;
  const shot=q('[data-shot]');
  expect(speedBtn.textContent).toBe('1x');
  expect(speedBtn.getAttribute('aria-label')).toBe('播放倍速 1x，点击切换');
  expect(shot.dataset.rate).toBe('1');

  speedBtn.click();
  expect(speedBtn.textContent).toBe('1.5x');
  expect(speedBtn.getAttribute('aria-label')).toBe('播放倍速 1.5x，点击切换');
  expect(shot.dataset.rate).toBe('1.5');
  // Start step 0 replay at 1.5x: step must not finish before 1400ms floor, then finishes shortly after.
  (q('[data-step="0"]') as HTMLButtonElement).click();
  (q('[data-replay]') as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(1250);
  expect(q('[data-step="0"]').classList.contains('done')).toBe(false);
  await vi.advanceTimersByTimeAsync(400);
  expect(q('[data-step="0"]').classList.contains('done')).toBe(true);

  speedBtn.click();
  expect(speedBtn.textContent).toBe('0.75x');
  expect(speedBtn.getAttribute('aria-label')).toBe('播放倍速 0.75x，点击切换');
  expect(shot.dataset.rate).toBe('0.75');
  // At 0.75x, same step 0 replay takes noticeably longer (>2200ms).
  (q('[data-replay]') as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(1800);
  expect(q('[data-step="0"]').classList.contains('done')).toBe(false);
  await vi.advanceTimersByTimeAsync(1600);
  expect(q('[data-step="0"]').classList.contains('done')).toBe(true);

  speedBtn.click();
  expect(speedBtn.textContent).toBe('1x');
  expect(speedBtn.getAttribute('aria-label')).toBe('播放倍速 1x，点击切换');
  expect(shot.dataset.rate).toBe('1');
 }finally{dom.window.close();vi.useRealTimers();}

 // Embedded showcase head speed control syncs to mounted panes.
 const rows=[{id:settlement.id,lesson:settlement,capture:loadCapture(WIKI,settlement),contentSha256:'e'.repeat(64)}];
 const scDom=new JSDOM(renderLessonShowcase(rows,{title:'倍速剧场',variant:'role',showcaseId:'speed-sc'}),{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(scDom.window);
 try{
  scDom.window.eval(lessonRuntime);
  const doc=scDom.window.document;
  const scSpeed=doc.querySelector('.showcase-head [data-speed]') as HTMLButtonElement;
  const paneShot=doc.querySelector('[data-showcase-pane] [data-shot]') as HTMLElement;
  expect(scSpeed.textContent).toBe('1x');
  expect(scSpeed.getAttribute('aria-label')).toBe('播放倍速 1x，点击切换');
  scSpeed.click();
  expect(scSpeed.textContent).toBe('1.5x');
  expect(scSpeed.getAttribute('aria-label')).toBe('播放倍速 1.5x，点击切换');
  expect(paneShot.dataset.rate).toBe('1.5');
  scSpeed.click();
  expect(scSpeed.textContent).toBe('0.75x');
  expect(scSpeed.getAttribute('aria-label')).toBe('播放倍速 0.75x，点击切换');
  expect(paneShot.dataset.rate).toBe('0.75');
 }finally{scDom.window.close();}
});

it('opens an accessible lightbox dialog with preview-only step navigation, no premature completion, Escape close, and focus restore',async()=>{
 vi.useFakeTimers();
 const dom=new JSDOM(renderLesson(settlement,loadCapture(WIKI,settlement)),{runScripts:'outside-only',pretendToBeVisual:true,url:'https://manual.example/'});
 readyImages(dom.window);
 const doc=dom.window.document;
 const q=(s:string)=>doc.querySelector(s) as HTMLElement;
 try{
  dom.window.eval(lessonRuntime);
  const zoomBtn=q('[data-lightbox-open]') as HTMLButtonElement;
  zoomBtn.focus();
  zoomBtn.click();
  const dialog=doc.querySelector('[data-lightbox]') as HTMLElement;
  expect(dialog).not.toBeNull();
  expect(dialog.hidden).toBe(false);
  expect(dialog.getAttribute('role')).toBe('dialog');
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect((dialog.querySelector('[data-lightbox-img]') as HTMLImageElement).getAttribute('src')).toBe('assets/lessons/settlement/01.webp');
  expect(dialog.querySelector('[data-lightbox-title]')?.textContent).toBe(settlement.steps[0].title);
  expect(dialog.querySelector('[data-lightbox-desc]')?.textContent).toBe(settlement.steps[0].do);
  expect((dialog.querySelector('[data-lightbox-prev]') as HTMLButtonElement).disabled).toBe(true);

  // Navigate to next step inside lightbox without mutating the underlying lesson step.
  const nextBtn=dialog.querySelector('[data-lightbox-next]') as HTMLButtonElement;
  nextBtn.click();
  expect(dialog.querySelector('[data-lightbox-step]')?.textContent).toContain('第 2 步');
  expect((dialog.querySelector('[data-lightbox-img]') as HTMLImageElement).getAttribute('src')).toBe('assets/lessons/settlement/02.webp');
  expect(q('[data-step-status]').textContent).toContain('第 1 步');

  // Step all the way through the last frame to preview result.webp: must NOT mark lesson complete or write localStorage.
  for(let i=1;i<settlement.steps.length-1;i++)nextBtn.click();
  expect(dialog.querySelector('[data-lightbox-step]')?.textContent).toContain(`第 ${settlement.steps.length} 步`);
  expect(nextBtn.textContent).toBe('看结果');
  nextBtn.click();
  expect(dialog.querySelector('[data-lightbox-step]')?.textContent).toBe('完成结果');
  expect((dialog.querySelector('[data-lightbox-img]') as HTMLImageElement).getAttribute('src')).toBe('assets/lessons/settlement/result.webp');
  expect(nextBtn.disabled).toBe(true);
  expect(q('[data-lesson-done]').hidden).toBe(true);
  expect(q(`[data-step="${settlement.steps.length-1}"]`).classList.contains('done')).toBe(false);
  expect(q('[data-step-status]').textContent).toContain('第 1 步');
  expect(dom.window.localStorage.getItem('bambook.manual.completed.v1')).toBeNull();

  // ArrowLeft from result preview goes back to the last step preview cleanly.
  doc.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));
  expect(dialog.querySelector('[data-lightbox-step]')?.textContent).toContain(`第 ${settlement.steps.length} 步`);
  expect(nextBtn.disabled).toBe(false);

  // Escape closes lightbox and restores focus to zoom trigger.
  doc.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  expect(dialog.hidden).toBe(true);
  expect(doc.documentElement.classList.contains('lightbox-open')).toBe(false);
  expect(doc.activeElement).toBe(zoomBtn);
  expect(dom.window.localStorage.getItem('bambook.manual.completed.v1')).toBeNull();
 }finally{dom.window.close();vi.useRealTimers();}
});

it('registers only one global resize listener across multiple units and resolves showcase frames from standalone lesson DOM',async()=>{
 vi.useFakeTimers();
 const second=lessons.find(l=>l.id==='tutorial-quote-send')!;
 const rows=[
  {id:settlement.id,lesson:settlement,capture:loadCapture(WIKI,settlement),contentSha256:'a'.repeat(64)},
  {id:second.id,lesson:second,capture:loadCapture(WIKI,second),contentSha256:'b'.repeat(64)},
 ];
 const dedupedShowcase=renderLessonShowcase(rows,{title:'引用主课剧场',variant:'chapter',showcaseId:'shared-sc',inlineFrames:false});
 expect(dedupedShowcase).not.toContain('data-frames=');
 const orphanShowcase=renderLessonShowcase([{id:'orphan',lesson:{...settlement,id:'missing-standalone'},capture:loadCapture(WIKI,settlement),contentSha256:'c'.repeat(64)}],{title:'孤立剧场',variant:'chapter',showcaseId:'orphan-sc',inlineFrames:false});
 const pageHtml=`
  <input id="q">
  ${renderLesson(settlement,loadCapture(WIKI,settlement),{assetVersion:'a'.repeat(64)})}
  ${renderLesson(second,loadCapture(WIKI,second),{assetVersion:'b'.repeat(64)})}
  <section id="ch-shared" class="chapter">${dedupedShowcase}</section>
  <section id="ch-orphan" class="chapter">${orphanShowcase}</section>
 `;
 const dom=new JSDOM(pageHtml,{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(dom.window);
 let isNarrow=false;
 dom.window.matchMedia=(query:string)=>({matches:query.includes('700px')?isNarrow:false,media:query,addEventListener:()=>{},removeEventListener:()=>{}} as any);
 const origAdd=dom.window.addEventListener.bind(dom.window);
 let resizeCount=0;
 dom.window.addEventListener=((type:string,listener:any,opts?:any)=>{if(type==='resize')resizeCount++;return origAdd(type,listener,opts);}) as any;
 try{
  dom.window.eval(lessonRuntime);
  const doc=dom.window.document;
  expect(resizeCount).toBe(1);
  const pane0=doc.querySelector('#ch-shared [data-showcase-pane="0"]') as HTMLElement;
  expect(pane0.querySelector('[data-img]')?.getAttribute('src')).toBe(`assets/lessons/${settlement.capture}/${'a'.repeat(64)}/01.webp`);
  // Orphan pane without own data-frames or standalone lesson fails closed without throwing.
  const orphanPane=doc.querySelector('#ch-orphan [data-showcase-pane="0"]') as HTMLElement;
  expect(orphanPane.querySelector('[data-img]')?.getAttribute('src')).toBeNull();
  // One resize event refreshes all visible mounted play buttons.
  isNarrow=true;
  dom.window.dispatchEvent(new dom.window.Event('resize'));
  expect(doc.querySelector(`#${settlement.id} [data-play]`)?.textContent).toBe('▶');
  expect(doc.querySelector(`#${second.id} [data-play]`)?.textContent).toBe('▶');
  expect(pane0.querySelector('[data-play]')?.textContent).toBe('▶');
 }finally{dom.window.close();vi.useRealTimers();}
});

it('persists completed lesson IDs to localStorage, syncs done badges across start/nav/gallery, and degrades cleanly in private mode',async()=>{
 vi.useFakeTimers();
 const rows=[{id:settlement.id,lesson:settlement,capture:loadCapture(WIKI,settlement),contentSha256:'f'.repeat(64)}];
 const pageHtml=`
  <nav class="toc"><a class="nav-item" href="#${settlement.id}" data-target="${settlement.id}">${settlement.title}</a></nav>
  <section id="start" class="chapter">${renderLessonMediaCards(rows,{badgeText:'▶ 动画课',headingTag:'h2'})}</section>
  <section id="role-sales" class="chapter"><div class="role-gallery">${renderLessonMediaCards(rows,{badgeText:'▶ 图示动画',headingTag:'h3'})}</div></section>
  ${renderLesson(settlement,loadCapture(WIKI,settlement))}
 `;
 const dom=new JSDOM(pageHtml,{runScripts:'outside-only',pretendToBeVisual:true,url:'https://manual.example/'});
 readyImages(dom.window);
 const doc=dom.window.document;
 try{
  dom.window.eval(lessonRuntime);
  // Complete lesson by jumping to last step and clicking next.
  (doc.querySelector('[data-step="6"]') as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(1200);
  (doc.querySelector('[data-lesson-next]') as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(1200);

  expect(JSON.parse(dom.window.localStorage.getItem('bambook.manual.completed.v1') || '[]')).toContain(settlement.id);
  const progressNote=doc.querySelector('[data-progress-note]') as HTMLElement;
  expect(progressNote.hidden).toBe(false);
  expect(progressNote.textContent).toContain('已记录学习进度');
  const startCard=doc.querySelector(`#start .lesson-media-card[data-lesson-card="${settlement.id}"]`) as HTMLElement;
  const galleryCard=doc.querySelector(`#role-sales .lesson-media-card[data-lesson-card="${settlement.id}"]`) as HTMLElement;
  const navItem=doc.querySelector(`.nav-item[data-target="${settlement.id}"]`) as HTMLElement;
  expect(startCard.dataset.done).toBe('true');
  expect(startCard.textContent).toContain('已学 ✓');
  expect(galleryCard.dataset.done).toBe('true');
  expect(galleryCard.textContent).toContain('已学 ✓');
  expect(navItem.dataset.done).toBe('true');
  expect(navItem.textContent).toContain('已学 ✓');
 }finally{dom.window.close();vi.useRealTimers();}

 // Reload with pre-existing localStorage restores done markers immediately.
 const reloaded=new JSDOM(pageHtml,{runScripts:'outside-only',pretendToBeVisual:true,url:'https://manual.example/'});
 readyImages(reloaded.window);
 reloaded.window.localStorage.setItem('bambook.manual.completed.v1',JSON.stringify([settlement.id]));
 try{
  reloaded.window.eval(lessonRuntime);
  expect((reloaded.window.document.querySelector(`#start .lesson-media-card[data-lesson-card="${settlement.id}"]`) as HTMLElement).dataset.done).toBe('true');
  expect((reloaded.window.document.querySelector(`.nav-item[data-target="${settlement.id}"]`) as HTMLElement).dataset.done).toBe('true');
 }finally{reloaded.window.close();}

 // Private browsing mode: localStorage throws without breaking lesson completion.
 vi.useFakeTimers();
 const privDom=new JSDOM(renderLesson(settlement,loadCapture(WIKI,settlement)),{runScripts:'outside-only',pretendToBeVisual:true,url:'https://manual.example/'});
 readyImages(privDom.window);
 Object.defineProperty(privDom.window,'localStorage',{configurable:true,get(){throw new Error('SecurityError');}});
 try{
  expect(()=>privDom.window.eval(lessonRuntime)).not.toThrow();
  (privDom.window.document.querySelector('[data-step="6"]') as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(1200);
  (privDom.window.document.querySelector('[data-lesson-next]') as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(1200);
  expect((privDom.window.document.querySelector('[data-lesson-done]') as HTMLElement).hidden).toBe(false);
 }finally{privDom.window.close();vi.useRealTimers();}
});
