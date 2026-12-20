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

it('keeps filled value visible through zoom-out and crossfade without flicker, preloads next frame only for visible courses, and stacks shot-next above shot-value',async()=>{
 // CSS stacking order: shot-img(0) < shot-spot(1) < shot-value(2) < shot-next(3) < shot-cursor(4)
 const zOf=(sel:string)=>{const m=lessonStyles.match(new RegExp(`\\.${sel}\\{[^}]*z-index:(\\d+)`));return m?Number(m[1]):-1;};
 expect(zOf('shot-img')).toBe(0);
 expect(zOf('shot-spot')).toBe(1);
 expect(zOf('shot-hotspot')).toBe(2);
 expect(zOf('shot-value')).toBe(2);
 expect(zOf('shot-next')).toBe(3);
 expect(zOf('shot-cursor')).toBe(4);
 expect(lessonStyles).toContain('.shot-hotspot:focus-visible{outline:3px solid #fff;outline-offset:2px;z-index:4}');
 expect(lessonStyles).toContain('.shot[data-rate] .shot-img{transition-duration:calc(.45s / var(--play-rate,1))}');
 expect(lessonStyles).toContain('.shot[data-rate] .shot-img,.shot[data-rate] .shot-cursor{transition:none}');

 vi.useFakeTimers();
 const dom=new JSDOM(renderLesson(settlement,loadCapture(WIKI,settlement)),{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(dom.window);
 const preloaded:string[]=[];
 dom.window.Image=function(this:any){return {decoding:'',set src(val:string){preloaded.push(val);}};} as any;
 const q=(s:string)=>dom.window.document.querySelector(s) as HTMLElement;
 const click=(s:string)=>q(s).click();
 try{
  dom.window.eval(lessonRuntime);
  // Step 0 preloads step 1 frame (02.webp).
  await vi.advanceTimersByTimeAsync(100);
  expect(preloaded).toContain('assets/lessons/settlement/02.webp');

  // Demo playAll from step 5 (type) into step 6: valueBox must stay visible during zoom-out AND crossfade, then clear once step 6 frame replaces it.
  click('[data-step="5"]');
  await vi.advanceTimersByTimeAsync(1200);
  click('[data-play]');
  // Wait until step 5 typing finishes and step 5 marks done (stays on step 5).
  let safety=0;
  while(!q('[data-step="5"]').classList.contains('done') && safety++<120){await vi.advanceTimersByTimeAsync(100);}
  expect(q('[data-step="5"]').classList.contains('done')).toBe(true);
  expect(q('[data-value]').hidden).toBe(false);
  expect(q('[data-value]').textContent).toBe(settlement.steps[5].fill);
  // During the 250ms hold + 280ms zoom-out back to fullscreen, camera resets to scale(1) and filled text must NOT vanish.
  await vi.advanceTimersByTimeAsync(350);
  expect(q('[data-camera]').style.transform).toContain('scale(1)');
  expect(q('[data-value]').hidden).toBe(false);
  expect(q('[data-value]').textContent).toBe(settlement.steps[5].fill);
  // During step 6 crossfade (450ms), imgNext fades over valueBox at opacity 1 while valueBox remains intact.
  await vi.advanceTimersByTimeAsync(250);
  expect(q('[data-step-status]').textContent).toContain('第 7 步');
  expect((q('[data-img-next]') as HTMLImageElement).hidden).toBe(false);
  expect((q('[data-img-next]') as HTMLImageElement).style.opacity).toBe('1');
  expect(q('[data-value]').hidden).toBe(false);
  expect(q('[data-value]').textContent).toBe(settlement.steps[5].fill);
  // Resizing during crossfade must NOT interrupt playback or clear valueBox.
  dom.window.dispatchEvent(new dom.window.Event('resize'));
  expect(q('[data-play]').getAttribute('data-state')).toBe('playing');
  expect(q('[data-value]').hidden).toBe(false);
  expect(q('[data-value]').textContent).toBe(settlement.steps[5].fill);
  expect((q('[data-img-next]') as HTMLImageElement).hidden).toBe(false);
  // After crossfade finishes, img swaps to 07.webp and valueBox clears cleanly.
  await vi.advanceTimersByTimeAsync(350);
  expect((q('[data-img]') as HTMLImageElement).getAttribute('src')).toBe('assets/lessons/settlement/07.webp');
  expect(q('[data-value]').hidden).toBe(true);
  expect(q('[data-value]').textContent).toBe('');

  // Pause & jump back to step 4 (check): check badge survives zoom-out + crossfade and resets className afterward.
  click('[data-play]');
  click('[data-step="4"]');
  await vi.advanceTimersByTimeAsync(1200);
  click('[data-play]');
  let sc=0;
  while(!q('[data-step="4"]').classList.contains('done') && sc++<120){await vi.advanceTimersByTimeAsync(100);}
  expect(q('[data-value]').hidden).toBe(false);
  expect(q('[data-value]').classList.contains('check')).toBe(true);
  await vi.advanceTimersByTimeAsync(600);
  expect(q('[data-step-status]').textContent).toContain('第 6 步');
  expect(q('[data-value]').hidden).toBe(false);
  expect(q('[data-value]').classList.contains('check')).toBe(true);
  await vi.advanceTimersByTimeAsync(450);
  expect(q('[data-value]').hidden).toBe(true);
  expect(q('[data-value]').className).toBe('shot-value');

  // Pause & test completed-step next click carries valueBox through crossfade and clears afterward.
  click('[data-play]');
  click('[data-step="5"]');
  await vi.advanceTimersByTimeAsync(1200);
  click('[data-play]');
  let sDone=0;
  while(!q('[data-step="5"]').classList.contains('done') && sDone++<120){await vi.advanceTimersByTimeAsync(100);}
  click('[data-play]'); // pause while completed step 5 still displays full value
  expect(q('[data-step="5"]').classList.contains('done')).toBe(true);
  expect(q('[data-value]').hidden).toBe(false);
  click('[data-lesson-next]');
  await vi.advanceTimersByTimeAsync(100);
  expect(q('[data-value]').hidden).toBe(false);
  expect(q('[data-value]').textContent).toBe(settlement.steps[5].fill);
  await vi.advanceTimersByTimeAsync(500);
  expect(q('[data-value]').hidden).toBe(true);

  // Double Escape during crossfade clears valueBox AND reloads frames[step].src cleanly.
  click('[data-step="5"]');
  await vi.advanceTimersByTimeAsync(1200);
  click('[data-play]');
  let sEsc=0;
  while(!q('[data-step="5"]').classList.contains('done') && sEsc++<120){await vi.advanceTimersByTimeAsync(100);}
  await vi.advanceTimersByTimeAsync(600);
  expect(q('[data-step-status]').textContent).toContain('第 7 步');
  expect((q('[data-img-next]') as HTMLImageElement).hidden).toBe(false);
  const lessonEl=q('[data-lesson]');
  lessonEl.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  lessonEl.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  expect(q('[data-value]').hidden).toBe(true);
  expect(q('[data-value]').textContent).toBe('');
  await vi.advanceTimersByTimeAsync(100);
  expect((q('[data-img]') as HTMLImageElement).getAttribute('src')).toBe('assets/lessons/settlement/07.webp');

  // Practice hotspot click carries value through zoom-out + crossfade, AND early hotspot trigger during crossfade clears previous value (no leak into click step).
  click('[data-step="5"]');
  await vi.advanceTimersByTimeAsync(1200);
  expect(q('[data-value]').hidden).toBe(true);
  click('[data-hotspot]');
  await vi.advanceTimersByTimeAsync(200);
  expect(q('[data-value]').hidden).toBe(false);
  expect(q('[data-value]').textContent).toBe(settlement.steps[5].fill);
  // Right after 450ms hold transitions to step 6, valueBox still holds text during crossfade.
  await vi.advanceTimersByTimeAsync(400);
  expect(q('[data-step-status]').textContent).toContain('第 7 步');
  expect(q('[data-value]').hidden).toBe(false);
  expect(q('[data-value]').textContent).toBe(settlement.steps[5].fill);
  // Trigger step 6 (click) hotspot EARLY mid-crossfade: old value must clear immediately instead of leaking into finish().
  click('[data-hotspot]');
  expect(q('[data-value]').hidden).toBe(true);
  expect(q('[data-value]').textContent).toBe('');
  await vi.advanceTimersByTimeAsync(900);
  expect(q('[data-lesson-done]').hidden).toBe(false);

  // Clicking prev clears valueBox immediately even if mid-display (never drags old text backwards).
  click('[data-step="5"]');
  await vi.advanceTimersByTimeAsync(1200);
  click('[data-replay]');
  await vi.advanceTimersByTimeAsync(1600);
  expect(q('[data-value]').hidden).toBe(false);
  click('[data-lesson-prev]');
  expect(q('[data-value]').hidden).toBe(true);
  expect(q('[data-value]').textContent).toBe('');
  // Mid-typing next click does NOT carry partial text to the next step.
  click('[data-step="5"]');
  await vi.advanceTimersByTimeAsync(1200);
  click('[data-replay]');
  await vi.advanceTimersByTimeAsync(1600);
  expect(q('[data-step="5"]').classList.contains('done')).toBe(false);
  expect(q('[data-value]').hidden).toBe(false);
  click('[data-lesson-next]');
  expect(q('[data-value]').hidden).toBe(true);
  expect(q('[data-value]').textContent).toBe('');
  // Replay on same step clears valueBox immediately and restarts cleanly.
  click('[data-step="5"]');
  await vi.advanceTimersByTimeAsync(1200);
  click('[data-play]');
  let s2=0;
  while(!q('[data-step="5"]').classList.contains('done') && s2++<120){await vi.advanceTimersByTimeAsync(100);}
  click('[data-play]');
  expect(q('[data-value]').hidden).toBe(false);
  click('[data-replay]');
  expect(q('[data-value]').hidden).toBe(true);
  expect((q('[data-img-next]') as HTMLImageElement).style.opacity).toBe('0');
 }finally{dom.window.close();vi.useRealTimers();}

 // Last-step type -> finish() keeps filled value visible through zoom-out and result.webp crossfade, then clears.
 vi.useFakeTimers();
 const lastType={...settlement,id:'tutorial-last-type',steps:settlement.steps.map((s:any,idx:number)=>idx===settlement.steps.length-1?{...s,kind:'type',fill:'FINAL-NOTE'}:s)};
 const baseCap=loadCapture(WIKI,settlement);
 const lastTypeCap={...baseCap,frames:baseCap.frames.map((f:any,idx:number)=>idx===baseCap.frames.length-1?{...f,kind:'type',value:'FINAL-NOTE'}:f)};
 const lDom=new JSDOM(renderLesson(lastType,lastTypeCap),{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(lDom.window);
 const lq=(s:string)=>lDom.window.document.querySelector(s) as HTMLElement;
 try{
  lDom.window.eval(lessonRuntime);
  lq(`[data-step="${lastType.steps.length-1}"]`).click();
  await vi.advanceTimersByTimeAsync(1200);
  lq('[data-play]').click();
  let sf=0;
  while(!lq(`[data-step="${lastType.steps.length-1}"]`).classList.contains('done') && sf++<120){await vi.advanceTimersByTimeAsync(100);}
  expect(lq('[data-value]').hidden).toBe(false);
  expect(lq('[data-value]').textContent).toBe('FINAL-NOTE');
  // During result.webp crossfade, valueBox remains visible.
  await vi.advanceTimersByTimeAsync(150);
  expect((lq('[data-img-next]') as HTMLImageElement).hidden).toBe(false);
  expect(lq('[data-value]').hidden).toBe(false);
  expect(lq('[data-value]').textContent).toBe('FINAL-NOTE');
  await vi.advanceTimersByTimeAsync(450);
  expect(lq('[data-lesson-done]').hidden).toBe(false);
  expect(lq('[data-value]').hidden).toBe(true);
 }finally{lDom.window.close();vi.useRealTimers();}

 // Showcase tab switch mid-crossfade pauses & clears valueBox, then switching back recovers current step screenshot cleanly.
 vi.useFakeTimers();
 const scRows=[
  {id:settlement.id,lesson:settlement,capture:loadCapture(WIKI,settlement),contentSha256:'a'.repeat(64)},
  {id:'tutorial-quote-send',lesson:lessons.find(l=>l.id==='tutorial-quote-send')!,capture:loadCapture(WIKI,lessons.find(l=>l.id==='tutorial-quote-send')!),contentSha256:'b'.repeat(64)},
 ];
 const scDom=new JSDOM(`<input id="q">${renderLessonShowcase(scRows,{title:'中断恢复剧场',variant:'chapter',showcaseId:'pause-sc'})}`,{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(scDom.window);
 try{
  scDom.window.eval(lessonRuntime);
  const panes=[...scDom.window.document.querySelectorAll<HTMLElement>('[data-showcase-pane]')];
  const tabs=[...scDom.window.document.querySelectorAll<HTMLButtonElement>('[data-showcase-tab]')];
  (panes[0].querySelector('[data-step="5"]') as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(1200);
  (panes[0].querySelector('[data-play]') as HTMLButtonElement).click();
  let sp=0;
  while(!panes[0].querySelector('[data-step="5"]')!.classList.contains('done') && sp++<120){await vi.advanceTimersByTimeAsync(100);}
  await vi.advanceTimersByTimeAsync(600);
  expect((panes[0].querySelector('[data-img-next]') as HTMLImageElement).hidden).toBe(false);
  // Switch away to tab 1 -> pane 0 pauses & clears valueBox; switch back -> recovers 07.webp cleanly.
  tabs[1].click();
  expect((panes[0].querySelector('[data-value]') as HTMLElement).hidden).toBe(true);
  tabs[0].click();
  await vi.advanceTimersByTimeAsync(100);
  expect((panes[0].querySelector('[data-img]') as HTMLImageElement).getAttribute('src')).toContain('07.webp');
 }finally{scDom.window.close();vi.useRealTimers();}

 // Hidden courses must NOT preload any next frame.
 vi.useFakeTimers();
 const hDom=new JSDOM(renderLesson(settlement,loadCapture(WIKI,settlement)),{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(hDom.window);
 const hiddenPreloaded:string[]=[];
 hDom.window.Image=function(this:any){return {decoding:'',set src(val:string){hiddenPreloaded.push(val);}};} as any;
 (hDom.window.document.querySelector('[data-lesson]') as HTMLElement).hidden=true;
  try{
   hDom.window.eval(lessonRuntime);
   await vi.advanceTimersByTimeAsync(300);
   expect(hiddenPreloaded).toHaveLength(0);
  }finally{hDom.window.close();vi.useRealTimers();}
});

it('P1-1: clears spotlight/cursor/dim/camera on double-Esc and pause, restores loaded step on refresh, and handles lightbox resume safely',async()=>{
 vi.useFakeTimers();
 const second=lessons.find(l=>l.id==='tutorial-quote-send')!;
 const rows=[
  {id:settlement.id,lesson:settlement,capture:loadCapture(WIKI,settlement),contentSha256:'a'.repeat(64)},
  {id:second.id,lesson:second,capture:loadCapture(WIKI,second),contentSha256:'b'.repeat(64)},
 ];
 const dom=new JSDOM(`<input id="q">${renderLessonShowcase(rows,{title:'状态恢复测试',variant:'chapter',showcaseId:'p11-sc'})}`,{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(dom.window);
 try{
  dom.window.eval(lessonRuntime);
  const panes=[...dom.window.document.querySelectorAll<HTMLElement>('[data-showcase-pane]')];
  const tabs=[...dom.window.document.querySelectorAll<HTMLButtonElement>('[data-showcase-tab]')];
  const p0=panes[0];
  const pq=(s:string)=>p0.querySelector(s) as HTMLElement;
  await vi.advanceTimersByTimeAsync(1200);
  expect(pq('[data-spot]').hidden).toBe(false);
  expect(pq('[data-shot]').hasAttribute('data-dim')).toBe(true);

  // Double Escape on the same loaded frame clears spotlight/cursor/tip/dim, resets camera to scale(1), updates status copy, and resize does NOT pop spotlight back open.
  pq('[data-play]').click();
  await vi.advanceTimersByTimeAsync(1200);
  expect(pq('[data-cursor]').hidden).toBe(false);
  p0.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  expect(pq('[data-play]').getAttribute('aria-label')).toBe('继续');
  p0.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  expect(pq('[data-spot]').hidden).toBe(true);
  expect(pq('[data-tip]').hidden).toBe(true);
  expect(pq('[data-cursor]').hidden).toBe(true);
  expect(pq('[data-shot]').hasAttribute('data-dim')).toBe(false);
  expect(pq('[data-camera]').style.transform).toContain('scale(1)');
  expect(pq('[data-player-state]').textContent).toBe('已停止演示，点「播放演示」或切换步骤继续');
  dom.window.dispatchEvent(new dom.window.Event('resize'));
  expect(pq('[data-spot]').hidden).toBe(true);
  expect(pq('[data-tip]').hidden).toBe(true);
  expect(pq('[data-shot]').hasAttribute('data-dim')).toBe(false);
  // Playing or switching step clears dismissedByEsc and restores normal state.
  pq('[data-play]').click();
  await vi.advanceTimersByTimeAsync(200);
  expect(pq('[data-play]').getAttribute('data-state')).toBe('playing');
  p0.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  p0.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  expect(pq('[data-spot]').hidden).toBe(true);
  pq('[data-step="0"]').click();
  await vi.advanceTimersByTimeAsync(1200);
  expect(pq('[data-spot]').hidden).toBe(false);
  expect(pq('[data-player-state]').textContent).toBe('直接点亮起的位置，一步步跟着操作');

  // Tab switch away calls pause() -> clears overlays & camera; switching back calls refresh() -> restores spotlight cleanly without dropping completed state.
  pq('[data-step="0"]').click();
  await vi.advanceTimersByTimeAsync(1200);
  expect(pq('[data-spot]').hidden).toBe(false);
  tabs[1].click();
  expect(pq('[data-spot]').hidden).toBe(true);
  expect(pq('[data-tip]').hidden).toBe(true);
  expect(pq('[data-cursor]').hidden).toBe(true);
  expect(pq('[data-shot]').hasAttribute('data-dim')).toBe(false);
  expect(pq('[data-camera]').style.transform).toContain('scale(1)');
  tabs[0].click();
  expect(pq('[data-spot]').hidden).toBe(false);
  expect(pq('[data-hotspot]').hidden).toBe(false);
  expect(pq('[data-tip]').hidden).toBe(false);
  expect(pq('[data-shot]').hasAttribute('data-dim')).toBe(true);
 }finally{dom.window.close();vi.useRealTimers();}

 // Completed step preserved across tab switch pause -> refresh.
 vi.useFakeTimers();
 const cDom=new JSDOM(`<input id="q">${renderLessonShowcase(rows,{title:'已完成保留测试',variant:'chapter',showcaseId:'p11-done-sc'})}`,{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(cDom.window);
 try{
  cDom.window.eval(lessonRuntime);
  const panes=[...cDom.window.document.querySelectorAll<HTMLElement>('[data-showcase-pane]')];
  const tabs=[...cDom.window.document.querySelectorAll<HTMLButtonElement>('[data-showcase-tab]')];
  const p0=panes[0];
  const pq=(s:string)=>p0.querySelector(s) as HTMLElement;
  await vi.advanceTimersByTimeAsync(1200);
  pq('[data-replay]').click();
  let safety=0;
  while(!pq('[data-step="0"]').classList.contains('done') && safety++<120){await vi.advanceTimersByTimeAsync(100);}
  expect(pq('[data-step="0"]').classList.contains('done')).toBe(true);
  tabs[1].click();
  tabs[0].click();
  expect(pq('[data-step="0"]').classList.contains('done')).toBe(true);
  expect(pq('[data-spot]').hidden).toBe(false);
  expect(pq('[data-shot]').hasAttribute('data-practice')).toBe(false);
 }finally{cDom.window.close();vi.useRealTimers();}

 // Lightbox: restores playback only when paused BY lightbox, never when manually paused.
 vi.useFakeTimers();
 const lbDom=new JSDOM(renderLesson(settlement,loadCapture(WIKI,settlement)),{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(lbDom.window);
 const lq=(s:string)=>lbDom.window.document.querySelector(s) as HTMLElement;
 try{
  lbDom.window.eval(lessonRuntime);
  await vi.advanceTimersByTimeAsync(1200);
  lq('[data-play]').click();
  await vi.advanceTimersByTimeAsync(300);
  expect(lq('[data-play]').getAttribute('aria-label')).toBe('暂停');
  lq('[data-lightbox-open]').click();
  expect(lq('[data-play]').getAttribute('aria-label')).toBe('继续');
  expect(lq('[data-player-state]').textContent).toBe('已暂停');
  lq('[data-lightbox-close]').click();
  expect(lq('[data-play]').getAttribute('aria-label')).toBe('暂停');
  expect(lq('[data-player-state]').textContent).toBe('演示中…');

  // Manual pause before opening lightbox -> stays paused on close!
  lq('[data-play]').click();
  expect(lq('[data-play]').getAttribute('aria-label')).toBe('继续');
  lq('[data-lightbox-open]').click();
  lq('[data-lightbox-close]').click();
  expect(lq('[data-play]').getAttribute('aria-label')).toBe('继续');
  expect(lq('[data-player-state]').textContent).toBe('已暂停');
 }finally{lbDom.window.close();vi.useRealTimers();}
});

it('P1-2 & NIT-13: guards finish() immediately, replays from step 0 from done state, preserves valueBox on sameSrc until reveal, hides progressNote on restart, and clears polling timers on stop',async()=>{
 // Same-frame consecutive steps keep valueBox visible until revealTarget clears it cleanly.
 vi.useFakeTimers();
 const sameCap=loadCapture(WIKI,settlement);
 const sameLesson={
  ...settlement,
  id:'tutorial-same-frame',
  steps:settlement.steps.slice(0,2).map((s:any,idx:number)=>idx===0?{...s,kind:'type',fill:'SAME-VAL'}:{...s,kind:'click'}),
 };
 const sameFrameCap={
  ...sameCap,
  frames:[
   {...sameCap.frames[0],image:'01.webp',value:'SAME-VAL'},
   {...sameCap.frames[1],image:'01.webp',value:''},
  ],
 };
 const sDom=new JSDOM(renderLesson(sameLesson,sameFrameCap),{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(sDom.window);
 const sq=(s:string)=>sDom.window.document.querySelector(s) as HTMLElement;
 try{
  sDom.window.eval(lessonRuntime);
  await vi.advanceTimersByTimeAsync(1200);
  sq('[data-play]').click();
  let guard=0;
  while(!sq('[data-step="0"]').classList.contains('done') && guard++<120){await vi.advanceTimersByTimeAsync(100);}
  expect(sq('[data-value]').hidden).toBe(false);
  expect(sq('[data-value]').textContent).toBe('SAME-VAL');
  // Advance past zoom-out into step 1's wait(250) on the SAME 01.webp frame: valueBox stays visible before revealTarget.
  await vi.advanceTimersByTimeAsync(600);
  expect(sq('[data-step-status]').textContent).toContain('第 2 步');
  expect(sq('[data-value]').hidden).toBe(false);
  expect(sq('[data-value]').textContent).toBe('SAME-VAL');
  // Once step 1 revealTarget fires, stale valueBox clears cleanly.
  await vi.advanceTimersByTimeAsync(300);
  expect(sq('[data-spot]').hidden).toBe(false);
  expect(sq('[data-value]').hidden).toBe(true);
  expect(sq('[data-value]').textContent).toBe('');
 }finally{sDom.window.close();vi.useRealTimers();}

 // finish() disables next button synchronously before swap finishes, done-state playAll restarts at step 0, and restart hides progressNote.
 vi.useFakeTimers();
 const {dom,q,click}=make();
 try{
  click('[data-step="6"]');
  await vi.advanceTimersByTimeAsync(1200);
  const nextBtn=q('[data-lesson-next]') as HTMLButtonElement;
  expect(nextBtn.disabled).toBe(false);
  click('[data-lesson-next]');
  // Synchronously disabled before result crossfade finishes.
  expect(nextBtn.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(q('[data-lesson-done]').hidden).toBe(false);
  expect(q('[data-progress-note]').hidden).toBe(false);

  // Clicking play from done state resets to step 0 and plays from step 0.
  click('[data-play]');
  expect(q('[data-step-status]').textContent).toContain('第 1 步');
  expect(q('[data-lesson-done]').hidden).toBe(true);
  await vi.advanceTimersByTimeAsync(200);
  expect((q('[data-img-next]') as HTMLImageElement).getAttribute('src')).toContain('01.webp');
  await vi.advanceTimersByTimeAsync(400);
  expect((q('[data-img]') as HTMLImageElement).getAttribute('src')).toContain('01.webp');
  click('[data-play]');

  // Finish again, then click restart -> progressNote is explicitly hidden.
  click('[data-step="6"]');
  await vi.advanceTimersByTimeAsync(1200);
  click('[data-lesson-next]');
  await vi.advanceTimersByTimeAsync(1000);
  expect(q('[data-progress-note]').hidden).toBe(false);
  click('[data-lesson-restart]');
  expect(q('[data-progress-note]').hidden).toBe(true);
  expect(q('[data-step-status]').textContent).toContain('第 1 步');

  // Pending timers are cancelled immediately on step switch/stop.
  click('[data-play]');
  await vi.advanceTimersByTimeAsync(200);
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  const lessonEl=q('[data-lesson]');
  lessonEl.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  lessonEl.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  expect(vi.getTimerCount()).toBe(0);
 }finally{dom.window.close();vi.useRealTimers();}
});

it('P2-8: clamps mobile showTip vertically inside .shot bounds at focusZoom 3.2',async()=>{
 vi.useFakeTimers();
 const baseCap=loadCapture(WIKI,settlement);
 const H=baseCap.viewport.height, W=baseCap.viewport.width;
 // With shotH=360, focusZoom=3.2, imgAspect=0.625 (k=1.6):
 // Case 0 (rawTop < 12): tall target spanning full height so bottomY>=0.7, topY<0 -> clamps to exact 12px.
 // Case 1 (flip by space): bottomY=0.68 (<0.7), tipH=120, spaceBelow=103.2 < 120, spaceAbove=186 >= 120 -> flips above cleanly (66px).
 // Case 2 (rawTop > shotH - tipH - 12): tipH=120, bottomY=0.68 (spaceBelow=103.2 > spaceAbove=78) -> stays below and clamps to exact 228px.
 const targetHForY=(yNormStart:number,yNormEnd:number)=>({x:Math.round(W*0.4),y:Math.round(H*yNormStart),width:Math.round(W*0.2),height:Math.round(H*(yNormEnd-yNormStart))});
 const clampLesson={
  ...settlement,
  id:'tutorial-mobile-tip-clamp',
  steps:[
   {...settlement.steps[0],tip:'高目标顶部钳制'},
   {...settlement.steps[1],tip:'下方空间不足自动翻转'},
   {...settlement.steps[2],tip:'双侧不足底部钳制'},
  ],
 };
 const clampCap={
  ...baseCap,
  frames:[
   // Full-height tall target: topY < 0, bottomY > 1 -> rawTop < 12, clamps to 12px.
   {...baseCap.frames[0],target:targetHForY(0.0,0.95)},
   // Bottom-clamped zoom (ty = k - z = -1.6): screenY = 2*y - 1 -> topY=0.55, bottomY=0.68.
   {...baseCap.frames[1],target:targetHForY(0.775,0.84)},
   // Top-clamped zoom (cy=0.2475 <= 0.25 => ty=0): screenY=2*y -> topY=0.30 (spaceAbove=96), bottomY=0.69 (spaceBelow=99.6 > 96, < tipH=220) -> stays below, clamps to exact 128px.
   {...baseCap.frames[2],target:targetHForY(0.15,0.345)},
  ],
 };
 const f1TopY=(2*(clampCap.frames[1].target.y/H)-1);
 const dom=new JSDOM(renderLesson(clampLesson,clampCap),{runScripts:'outside-only',pretendToBeVisual:true});
 readyImages(dom.window);
 dom.window.matchMedia=(query:string)=>({matches:query.includes('700px'),media:query,addEventListener:()=>{},removeEventListener:()=>{}} as any);
 const doc=dom.window.document;
 const shot=doc.querySelector('[data-shot]') as HTMLElement;
 const tip=doc.querySelector('[data-tip]') as HTMLElement;
 let curShotH=360, curTipH=60;
 Object.defineProperty(shot,'clientWidth',{configurable:true,get:()=>360});
 Object.defineProperty(shot,'clientHeight',{configurable:true,get:()=>curShotH});
 Object.defineProperty(tip,'offsetHeight',{configurable:true,get:()=>curTipH});
 try{
  dom.window.eval(lessonRuntime);
  // Case 0: rawTop < 12 -> clamps to exact 12px (3.333%).
  await vi.advanceTimersByTimeAsync(1200);
  expect(parseFloat(tip.style.top)).toBeCloseTo((12/360)*100,2);
  expect(tip.style.transform).toContain(', 0)');

  // Case 1: bottomY=0.68 (<0.7), tipH=120 -> spaceBelow=103.2 < 120, spaceAbove=186 >= 120 -> flips above cleanly.
  curTipH=120;
  (doc.querySelector('[data-step="1"]') as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(1200);
  expect(parseFloat(tip.style.top)).toBeCloseTo(((f1TopY*360-120-12)/360)*100,2);

  // Case 2: tipH=220, spaceBelow=103.2 >= spaceAbove=103.2 -> stays below, rawTop=256.8 > maxTop=128 -> clamps to exact 128px.
  curTipH=220;
  (doc.querySelector('[data-step="2"]') as HTMLButtonElement).click();
  await vi.advanceTimersByTimeAsync(1200);
  expect(parseFloat(tip.style.top)).toBeCloseTo((128/360)*100,2);

  // Case 3: extreme small viewport shotH=100, tipH=120 -> maxTop=Math.max(12,-32)=12 -> clamps to exact 12px (12%).
  curShotH=100; curTipH=120;
  dom.window.dispatchEvent(new dom.window.Event('resize'));
  expect(parseFloat(tip.style.top)).toBeCloseTo(12,2);
 }finally{dom.window.close();vi.useRealTimers();}
});

it('BLOCKER-1: starting replay or play during finish() 450ms crossfade keeps playback active instead of being forced idle',async()=>{
 // Case A: playAll() finishing -> user clicks replay mid-crossfade -> stays playing.
 vi.useFakeTimers();
 const {dom,q,click}=make();
 try{
  click('[data-step="6"]');
  await vi.advanceTimersByTimeAsync(1200);
  click('[data-play]');
  let guard=0;
  while((q('[data-img-next]') as HTMLImageElement).hidden && guard++<120){await vi.advanceTimersByTimeAsync(50);}
  expect((q('[data-img-next]') as HTMLImageElement).hidden).toBe(false);
  click('[data-replay]');
  await vi.advanceTimersByTimeAsync(600);
  expect(q('[data-play]').getAttribute('data-state')).toBe('playing');
  expect(q('[data-play]').textContent).toBe('❚❚ 暂停');
  expect(q('[data-lesson-done]').hidden).toBe(true);
 }finally{dom.window.close();vi.useRealTimers();}

 // Case B: hotspot click on last step finishing -> user clicks play mid-crossfade -> stays playing.
 vi.useFakeTimers();
 const h=make();
 try{
  h.click('[data-step="6"]');
  await vi.advanceTimersByTimeAsync(1200);
  h.click('[data-hotspot]');
  await vi.advanceTimersByTimeAsync(400);
  expect((h.q('[data-img-next]') as HTMLImageElement).hidden).toBe(false);
  h.click('[data-play]');
  await vi.advanceTimersByTimeAsync(600);
  expect(h.q('[data-play]').getAttribute('data-state')).toBe('playing');
  expect(h.q('[data-play]').textContent).toBe('❚❚ 暂停');
  expect(h.q('[data-lesson-done]').hidden).toBe(true);
 }finally{h.dom.window.close();vi.useRealTimers();}
});
