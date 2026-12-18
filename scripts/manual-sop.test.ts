import {expect,it} from 'vitest';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {readLessonCatalog} from './manual-catalog.mjs';
import {linkTextSops,readRoleManuals,readTextSops,renderLessonSop,renderSopOverview,ROLE_MANUAL_ORDER,roleManualId} from './manual-sop.mjs';

const wiki=fileURLToPath(new URL('../wiki',import.meta.url));
const lessons=readLessonCatalog().lessons.map(row=>row.lesson);
const sops=readTextSops(wiki);

it('keeps each real lesson’s entry, actions, expected results and handoff together in its printable SOP',()=>{
 for(const lesson of lessons){
  const dom=new JSDOM(renderLessonSop(lesson)),doc=dom.window.document;
  expect(doc.querySelectorAll('.sop-steps tbody tr')).toHaveLength(lesson.steps.length);
  for(const text of [lesson.role,lesson.prerequisite,lesson.entry,lesson.handoff,lesson.result])expect(doc.body.textContent).toContain(text);
  for(const step of lesson.steps)for(const text of [step.do,step.see,step.fill].filter(Boolean))expect(doc.body.textContent).toContain(text);
  if(lesson.nextLesson)expect(doc.querySelector('a')?.getAttribute('href')).toBe('#'+lesson.nextLesson.id);
  dom.window.close();
 }
});

it('escapes lesson content instead of turning recorded input into HTML',()=>{
 const lesson=structuredClone(lessons[0]);lesson.steps[0].fill='<img src=x onerror="alert(1)">';
 const dom=new JSDOM(renderLessonSop(lesson));
 expect(dom.window.document.querySelector('img')).toBeNull();expect(dom.window.document.body.textContent).toContain(lesson.steps[0].fill);dom.window.close();
});

it('links every existing course and text SOP from the role overview without duplicating section IDs',()=>{
 const dom=new JSDOM(renderSopOverview(lessons,lesson=>lesson.track||'采购结算与付款',sops)),doc=dom.window.document;
 for(const lesson of lessons)expect([...doc.querySelectorAll('a')].some(a=>a.getAttribute('href')==='#'+lesson.id)).toBe(true);
 for(const sop of sops)expect([...doc.querySelectorAll('a')].some(a=>a.getAttribute('href')==='#'+sop.id)).toBe(true);
 const ids=[...doc.querySelectorAll('[id]')].map(node=>node.id);expect(new Set(ids).size).toBe(ids.length);dom.window.close();
});

it('resolves cross-SOP links and their heading fragments while leaving external URLs usable',()=>{
 const html=linkTextSops('<a href="agent-tasks.md">任务</a><a href="./agent-tasks.md#开始条件">条件</a><a href="https://example.com">网站</a><a href="missing.md">旧文档</a>',sops);
 const dom=new JSDOM(html),links=[...dom.window.document.querySelectorAll('a')];
 expect(links.map(link=>link.getAttribute('href'))).toEqual(['#sop-agent-tasks','#sop-agent-tasks-开始条件','https://example.com',null]);dom.window.close();
});

it('orders all five text SOPs cleanly with signatures-and-seals first',()=>{
 expect(sops.map(sop=>sop.name)).toEqual(['signatures-and-seals','mail-receiving','platform-ai','agent-tasks','agent-connections']);
});

it('loads all 6 core role manuals with the required 5-part structure and zero internal permission codes',()=>{
 const roles=readRoleManuals(wiki);
 expect(roles.map(role=>role.key)).toEqual(ROLE_MANUAL_ORDER);
 expect(ROLE_MANUAL_ORDER).toEqual(['sales','procurement','production_qc','logistics','finance','admin']);
 for(const role of roles){
  for(const section of ['首次登录必做 3 件事','每日工作节奏','上下游交接关系','高频任务直达','常见卡点与排查']){
   expect(role.body,`${role.file} missing ${section}`).toContain(section);
  }
  expect(role.body,`${role.file} must not expose internal permission codes`).not.toMatch(/\b[a-z][a-z0-9_]*:[a-z][a-z0-9_]*\b/);
 }
 const dom=new JSDOM(renderSopOverview(lessons,lesson=>lesson.track||'采购结算与付款',sops,{wikiDir:wiki})),doc=dom.window.document;
 const roleSections=[...doc.querySelectorAll('.chapter.role-manual')];
 expect(roleSections.map(node=>node.id)).toEqual(ROLE_MANUAL_ORDER.map(roleManualId));
 for(const section of roleSections){
  expect(section.querySelectorAll('.role-switcher a[data-role-switch]')).toHaveLength(6);
  expect(section.querySelector('.role-switcher a.active')?.getAttribute('data-role-switch')).toBe(section.getAttribute('data-role'));
  expect(section.querySelector('[data-role-flow]')).not.toBeNull();
 }
 dom.window.close();
});

it('renders handoff topology, embedded animation showcase and media gallery on all 6 role manuals when catalogLessons are provided',()=>{
 const catalog=readLessonCatalog({git:false});
 const html=renderSopOverview(lessons,lesson=>lesson.track||'采购结算与付款',sops,{wikiDir:wiki,catalogLessons:catalog.lessons});
 const dom=new JSDOM(html),doc=dom.window.document;
 const roleSections=[...doc.querySelectorAll('.chapter.role-manual')];
 expect(roleSections).toHaveLength(6);
 for(const section of roleSections){
  expect(section.querySelector('[data-role-flow]'),`${section.id} missing handoff flow`).not.toBeNull();
  expect(section.querySelector('[data-lesson-showcase]'),`${section.id} missing showcase`).not.toBeNull();
  expect(section.querySelectorAll('[data-showcase-pane]').length,`${section.id} showcase panes`).toBeGreaterThanOrEqual(1);
  expect(section.querySelectorAll('[data-role-gallery] .lesson-media-card img').length,`${section.id} gallery cards`).toBeGreaterThanOrEqual(3);
  expect(section.textContent).not.toMatch(/\b[a-z][a-z0-9_]*:[a-z][a-z0-9_]*\b/);
  expect(section.textContent).not.toMatch(/PEERLESS|JIANGSU\s+PANDA|jiangsupanda|qingyu|青屿/i);
 }
 const ids=[...doc.querySelectorAll('[id]')].map(node=>node.id);
 expect(new Set(ids).size).toBe(ids.length);
 dom.window.close();
});
