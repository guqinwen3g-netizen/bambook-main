export const manualNavigationRuntime = `
{
 const query=document.getElementById('q'),pages=[...document.querySelectorAll('.chapter')];
 const notifyPageChange=()=>{try{dispatchEvent(new CustomEvent('manual-pagechange'));}catch{}};
 const rolePages=pages.filter(page=>page.classList.contains('role-manual')&&page.dataset.role);
 if(rolePages.length){
  for(const container of document.querySelectorAll('nav.toc,.mobile-nav')){
   if(container.querySelector('[data-role-nav]'))continue;
   const part=document.createElement('div');part.className='nav-part';part.dataset.roleNav='1';
   const title=document.createElement('div');title.className='nav-part-title';title.textContent='按岗位上手';part.append(title);
   for(const rp of rolePages){
    const link=document.createElement('a');link.className='nav-item';link.href='#'+rp.id;link.dataset.target=rp.id;link.textContent=rp.dataset.roleLabel||rp.dataset.role;part.append(link);
   }
   const firstPart=container.querySelector('.nav-part');
   if(firstPart)firstPart.after(part);else container.prepend(part);
  }
  const start=document.getElementById('start');
  if(start&&!start.querySelector('[data-start-roles]')){
   const block=document.createElement('div');block.className='start-roles';block.dataset.startRoles='1';
   const heading=document.createElement('h2');heading.className='learning-track';heading.textContent='按岗位上手（6 大核心岗位实战主页）';block.append(heading);
   const grid=document.createElement('div');grid.className='role-cards';
   for(const rp of rolePages){
    const card=document.createElement('a');card.className='role-card';card.href='#'+rp.id;card.dataset.roleCard=rp.dataset.role;
    const tag=document.createElement('span');tag.textContent='岗位实战主页';
    const strong=document.createElement('strong');strong.textContent=rp.dataset.roleLabel||rp.dataset.role;
    const small=document.createElement('small');small.textContent=rp.dataset.roleSummary||'';
    card.append(tag,strong,small);
    if(Number(rp.dataset.roleLessons)>0){
     const count=document.createElement('em');count.className='role-card-count';count.textContent='含 '+rp.dataset.roleLessons+' 节图示动画课';card.append(count);
    }
    grid.append(card);
   }
   block.append(grid);
   const intro=start.querySelector('.start-intro');
   if(intro)intro.after(block);else start.prepend(block);
  }
 }
 const LEGACY_ALIASES={'role-procurement':'role-sales','role-production_qc':'role-qc','role-production-qc':'role-qc','tutorial-order-handoff':'tutorial-shipment-handover-submit','order-handoff':'tutorial-shipment-handover-submit'};
 const resolveLegacyId=raw=>{if(!raw)return '';if(Object.prototype.hasOwnProperty.call(LEGACY_ALIASES,raw))return LEGACY_ALIASES[raw];for(const [oldId,nextId] of Object.entries(LEGACY_ALIASES)){if(raw.startsWith(oldId+'-'))return nextId;}return raw;};
 const links=[...document.querySelectorAll('.nav-item')],groups=[...document.querySelectorAll('.nav-part')];
 const roleIdFromQuery=()=>{try{const role=new URLSearchParams(location.search).get('role');if(!role)return '';const key=role.trim().toLowerCase().replace(/-/g,'_');const target=resolveLegacyId('role-'+key);return document.getElementById(target)?target:'';}catch{return '';}};
 const selectedPage=()=>{let raw='';try{raw=decodeURIComponent(location.hash.slice(1));}catch{}let id=resolveLegacyId(raw);if(id&&id!==raw){try{history.replaceState(null,'','#'+id);}catch{}}if(!id)id=roleIdFromQuery()||'start';const node=document.getElementById(id);return node?.classList.contains('chapter')?node:node?.closest('.chapter')||document.getElementById('start');};
 const clearSearchMarks=()=>{const parents=new Set();for(const mark of document.querySelectorAll('mark.manual-search-hit')){const parent=mark.parentNode;if(!parent)continue;parents.add(parent);while(mark.firstChild)parent.insertBefore(mark.firstChild,mark);parent.removeChild(mark);}for(const parent of parents)parent.normalize();};
 const SKIP_MARK_SELECTOR='script,style,noscript,template,option,title,svg,code,mark,button,input,textarea,select,[aria-hidden="true"]';
 const highlightSearch=(term,roots)=>{const MAX_HITS=60;let totalHits=0;for(const root of roots){if(totalHits>=MAX_HITS)break;const nodes=[];const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode(node){const val=node.nodeValue;if(!val||!val.toLowerCase().includes(term))return NodeFilter.FILTER_REJECT;const parent=node.parentElement;if(!parent||parent.closest(SKIP_MARK_SELECTOR)||parent.closest('[hidden]'))return NodeFilter.FILTER_REJECT;const closedDetails=parent.closest('details:not([open])');if(closedDetails&&!parent.closest('summary'))return NodeFilter.FILTER_REJECT;return NodeFilter.FILTER_ACCEPT;}});while(walker.nextNode())nodes.push(walker.currentNode);for(const node of nodes){if(totalHits>=MAX_HITS)break;const text=node.nodeValue,lower=text.toLowerCase(),haystack=lower.length===text.length?lower:text;let from=0,idx=haystack.indexOf(term,from);if(idx===-1)continue;const frag=document.createDocumentFragment();while(idx!==-1&&totalHits<MAX_HITS){if(idx>from)frag.append(document.createTextNode(text.slice(from,idx)));const mark=document.createElement('mark');mark.className='manual-search-hit';mark.textContent=text.slice(idx,idx+term.length);frag.append(mark);totalHits++;from=idx+term.length;idx=haystack.indexOf(term,from);}if(from<text.length)frag.append(document.createTextNode(text.slice(from)));node.parentNode?.replaceChild(frag,node);}}};
 const showSelected=()=>{clearSearchMarks();const selected=selectedPage();pages.forEach(page=>page.hidden=page!==selected);links.forEach(link=>{link.hidden=false;link.classList.toggle('active',link.dataset.target===selected?.id);});groups.forEach(group=>group.hidden=false);document.getElementById('no-hit')?.remove();syncBackToTop();notifyPageChange();};
 const reveal=()=>{let raw='';try{raw=decodeURIComponent(location.hash.slice(1));}catch{}const id=resolveLegacyId(raw);const node=id&&document.getElementById(id);if(node&&!node.classList.contains('chapter'))node.scrollIntoView({block:'start',behavior:'instant'});else window.scrollTo({top:0,behavior:'instant'});const targetLesson=node?.matches?.('.chapter.lesson[data-lesson]')?node:node?.closest?.('.chapter.lesson[data-lesson]');if(targetLesson&&!targetLesson.hidden)targetLesson.focus?.({preventScroll:true});syncBackToTop();};
 const THEME_KEY='bambook.device.theme';
 const themeBtn=document.querySelector('[data-theme-toggle]');
 const themeMedia=typeof matchMedia==='function'?matchMedia('(prefers-color-scheme: dark)'):null;
 const resolveTheme=()=>{let saved='system';try{const raw=localStorage.getItem(THEME_KEY);if(raw)saved=JSON.parse(raw);}catch{}if(saved==='dark'||saved==='light')return saved;if(themeMedia)return themeMedia.matches?'dark':'light';return document.documentElement.dataset.theme==='dark'?'dark':'light';};
 const applyTheme=mode=>{const actual=mode==='dark'?'dark':'light';document.documentElement.dataset.theme=actual;if(!themeBtn)return;const isDark=actual==='dark';themeBtn.setAttribute('aria-pressed',isDark?'true':'false');const label=themeBtn.querySelector('[data-theme-label]');if(label)label.textContent=isDark?'浅色':'深色';themeBtn.title=isDark?'当前深色主题，点击切换浅色':'当前浅色主题，点击切换深色';};
 if(themeBtn){applyTheme(resolveTheme());themeBtn.addEventListener('click',()=>{const next=document.documentElement.dataset.theme==='dark'?'light':'dark';try{localStorage.setItem(THEME_KEY,JSON.stringify(next));}catch{}applyTheme(next);});themeMedia?.addEventListener?.('change',()=>applyTheme(resolveTheme()));addEventListener('storage',event=>{if(event.key===THEME_KEY||event.key===null)applyTheme(resolveTheme());});}
 const backToTop=document.querySelector('[data-back-to-top]');
 function syncBackToTop(){if(!backToTop)return;const y=window.scrollY??document.documentElement?.scrollTop??0;backToTop.hidden=y<=420;}
 if(backToTop){syncBackToTop();addEventListener('scroll',syncBackToTop,{passive:true});backToTop.addEventListener('click',()=>{const reduced=typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;window.scrollTo({top:0,behavior:reduced?'instant':'smooth'});});}
 const isNarrowFlow=()=>typeof matchMedia==='function'&&matchMedia('(max-width: 700px)').matches;
 const syncRoleFlow=wrap=>{const btn=wrap.querySelector('[data-role-flow-toggle]');if(!btn)return;const expanded=isNarrowFlow()?wrap.dataset.expanded==='true':true;btn.setAttribute('aria-expanded',expanded?'true':'false');const action=btn.querySelector('[data-role-flow-action]');if(action)action.textContent=expanded?'收起 ▴':'展开 ▾';};
 const flowWraps=[...document.querySelectorAll('[data-role-flow-wrap]')];
 for(const wrap of flowWraps){syncRoleFlow(wrap);wrap.querySelector('[data-role-flow-toggle]')?.addEventListener('click',()=>{const next=wrap.dataset.expanded!=='true';wrap.dataset.expanded=next?'true':'false';syncRoleFlow(wrap);});}
 if(flowWraps.length)addEventListener('resize',()=>{for(const wrap of flowWraps)syncRoleFlow(wrap);});
 document.addEventListener('click',event=>{
  const mobileLink=event.target?.closest?.('.mobile-nav .nav-item');
  if(mobileLink)mobileLink.closest('details.mobile-nav')?.removeAttribute('open');
  const anchor=event.target?.closest?.('a[href^="#"]');
  if(anchor&&(query.value.trim()||searchTimer!==null)){
   const rawHref=(anchor.getAttribute('href')||'').slice(1);
   let targetId=rawHref,curId=location.hash.slice(1);
   try{targetId=decodeURIComponent(rawHref);}catch{}
   try{curId=decodeURIComponent(curId);}catch{}
   if(resolveLegacyId(targetId)===resolveLegacyId(curId)){
    cancelSearch();query.value='';showSelected();reveal();
   }
  }
 });
 addEventListener('hashchange',()=>{cancelSearch();query.value='';showSelected();document.querySelector('.mobile-nav')?.removeAttribute('open');reveal();});
 const clearPrint=()=>{document.body.removeAttribute('data-print-sop');document.querySelectorAll('[data-print-selected]').forEach(page=>page.removeAttribute('data-print-selected'));};
 addEventListener('afterprint',clearPrint);
 if(typeof matchMedia==='function'){try{const pm=matchMedia('print');pm.addEventListener?.('change',e=>{if(!e.matches)clearPrint();});}catch{}}
 document.addEventListener('click',event=>{const button=event.target.closest?.('[data-print]');if(!button)return;clearPrint();const chapter=button.closest('.chapter');if(chapter){document.body.setAttribute('data-print-sop','');chapter.setAttribute('data-print-selected','');}try{window.print();}catch{clearPrint();}});
 let searchTimer=null;
 const cancelSearch=()=>{if(searchTimer!==null){clearTimeout(searchTimer);searchTimer=null;}};
 const applySearch=()=>{cancelSearch();clearSearchMarks();const term=query.value.trim().toLowerCase();if(!term){showSelected();return;}let hits=0;const matchedPages=[];pages.forEach(page=>{const matched=page.textContent.toLowerCase().includes(term);page.hidden=!matched;if(matched){hits++;matchedPages.push(page);}});links.forEach(link=>{const page=document.getElementById(link.dataset.target);link.hidden=!!page?.hidden;});groups.forEach(group=>group.hidden=![...group.querySelectorAll('.nav-item')].some(link=>!link.hidden));if(hits)highlightSearch(term,matchedPages);if(!hits&&!document.getElementById('no-hit')){const message=document.createElement('p');message.id='no-hit';message.className='empty';message.textContent='没有匹配的任务，请试试按钮或业务名称。';document.getElementById('content').prepend(message);}if(hits)document.getElementById('no-hit')?.remove();notifyPageChange();};
 query.addEventListener('input',()=>{if(!query.value.trim()){applySearch();return;}cancelSearch();searchTimer=setTimeout(applySearch,120);});
 query.addEventListener('keydown',event=>{if(event.isComposing||event.keyCode===229)return;if(event.key==='Enter')applySearch();});
 query.addEventListener('search',()=>{if(!query.value.trim())applySearch();});
 showSelected();if(location.hash)reveal();
}
`;
