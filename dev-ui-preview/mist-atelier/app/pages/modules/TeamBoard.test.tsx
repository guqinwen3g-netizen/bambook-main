// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import fs from 'node:fs';
import path from 'node:path';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {getByRole,queryByRole} from '@testing-library/dom';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import {MIST_DEMO_ACCOUNTS} from '../../../../../server/src/shared/mistAccounts';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
const store=vi.hoisted(()=>({state:null as any,workspace:undefined as {id:string;revision?:number}|undefined,loading:false,error:'',saving:false,pending:null,run:vi.fn(),refresh:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store}));
import { applyTeamCommand } from '../../../../../server/src/shared/mistTeam';
import { TeamBoard, TeamWeekly, clampNudgeTitle } from './TeamBoard';
import {addBusinessDays,teamWeeklyReport,weekStartOf} from '../../../../../server/src/shared/mistTeam';
import {platformBusinessDate} from '../../../../../server/src/shared/mistPlatform';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root,state:MistState;const run=vi.fn(),go=vi.fn();
const members=MIST_DEMO_ACCOUNTS.map(a=>({id:a.id,name:a.name,groups:a.groups,owner:a.id==='demo-reviewer'}));
function render(can=true,viewer={id:'demo-reviewer',owner:true}){act(()=>root.render(<MistRoot><ToastProvider><TeamBoard state={state} members={members} viewer={viewer} can={can} busy={false} run={run} go={go}/></ToastProvider></MistRoot>));}
async function click(node:Element){await act(async()=>(node as HTMLElement).click());}
const rowOf=(name:string)=>[...host.querySelectorAll('[role="row"]')].find(r=>r.textContent?.includes(name))!;
beforeEach(()=>{let i=0;state=createMistState({id:()=>'t'+(++i),now:'2026-10-18T02:00:00Z',actorName:'周敏',actorId:'demo-reviewer'} as any,'demo');store.state=state;store.workspace={id:'ws-1'};run.mockReset();run.mockResolvedValue({result:{id:'n1'}});go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});

it('lists every member with what they hold, and nudges a member on a specific order',async()=>{
  render();
  const table=getByRole(host,'table',{name:'团队在手'});
  expect(table.textContent).toContain('顾言');expect(table.textContent).toContain('沈禾');expect(table.textContent).toContain('周敏（本人）');
  await click(rowOf('顾言'));
  const drawer=document.querySelector('[data-team-member="demo-sales"]') as HTMLElement;
  expect(drawer.textContent).toContain('SO-G-2026-018');
  await click(getByRole(drawer,'button',{name:'督办 订单 SO-G-2026-018'}));
  // The nudge button sits inside a clickable order row; it must not also open the order (fin81 walk).
  expect(go).not.toHaveBeenCalled();
  const dialog=getByRole(document.body,'dialog',{name:/督办 顾言/});
  expect((getByRole(dialog,'textbox',{name:'督办事项'}) as HTMLInputElement).value).toContain('SO-G-2026-018');
  await click(getByRole(dialog,'button',{name:'发出督办'}));
  const order=state.orders.find(o=>o.code==='SO-G-2026-018')!;
  expect(run).toHaveBeenCalledWith({type:'team.nudge',payload:expect.objectContaining({assigneeId:'demo-sales',target:{view:'orders/detail',id:order.id},due:expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)})});
});

it('flags former accounts that still hold business, and hides nudging without supervisor permission or for oneself',async()=>{
  state.customers[0].ownerId='gone';state.customers[0].owner='离职同事';
  render(false);
  expect(rowOf('离职同事').textContent).toContain('已不在本公司');
  await click(rowOf('离职同事'));
  expect(document.querySelector('[data-team-member="gone"]')!.textContent).toContain('去办理成员交接');
  await click(rowOf('顾言'));
  const drawer=document.querySelector('[data-team-member="demo-sales"]') as HTMLElement;
  expect(queryByRole(drawer,'button',{name:/^督办 /})).toBeNull();
  expect(drawer.textContent).toContain('督办需要客户管理主管权限');
});

it('shows every member to a line supervisor and names the managed line (P4)',()=>{
  const garmentOnly=members.map(m=>m.id==='demo-reviewer'?{...m,groups:['garment' as const]}:m.id==='demo-buyer'?{...m,groups:['fabric' as const]}:m);
  act(()=>root.render(<MistRoot><ToastProvider><TeamBoard state={state} members={garmentOnly} viewer={{id:'demo-reviewer',owner:false}} can busy={false} run={run} go={go}/></ToastProvider></MistRoot>));
  const table=getByRole(host,'table',{name:'团队在手'});
  expect(table.textContent).toContain('顾言');expect(table.textContent).toContain('沈禾');
  expect(host.textContent).toContain('全部成员（你管理成衣业务线）');
});

it('switches to the weekly report, pages back a week and copies the text summary for the supervisor to send',async()=>{
  const writeText=vi.fn().mockResolvedValue(undefined);Object.defineProperty(navigator,'clipboard',{value:{writeText},configurable:true});
  render();
  await click(getByRole(getByRole(host,'group',{name:'团队视图'}),'button',{name:/周报/}));
  const weekly=host.querySelector('[data-team-weekly]') as HTMLElement;const start=weekly.getAttribute('data-team-weekly')!;
  expect(getByRole(host,'table',{name:'团队周报'}).textContent).toContain('顾言');
  expect((getByRole(host,'button',{name:'下一周'}) as HTMLButtonElement).disabled).toBe(true);
  await click(getByRole(host,'button',{name:'上一周'}));
  expect(host.querySelector('[data-team-weekly]')!.getAttribute('data-team-weekly')).not.toBe(start);
  await click(getByRole(host,'button',{name:'复制周报文字'}));
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining('团队周报（'));
  expect(writeText.mock.calls[0][0]).toContain('· 顾言');
});

it('opens last week from the work reminder, archives it on the server, then shows the frozen archived version',async()=>{
  const writeText=vi.fn().mockResolvedValue(undefined);Object.defineProperty(navigator,'clipboard',{value:{writeText},configurable:true});
  const today=platformBusinessDate(new Date()),last=addBusinessDays(weekStartOf(today),-7);
  const show=()=>act(()=>root.render(<MistRoot><ToastProvider><TeamBoard state={state} members={members} viewer={{id:'demo-reviewer',owner:true}} can busy={false} run={run} go={go} initialMode="week" initialWeek={last}/></ToastProvider></MistRoot>));
  show();
  expect(host.querySelector('[data-team-weekly]')!.getAttribute('data-team-weekly')).toBe(last);
  expect(host.textContent).toContain('尚未存档');
  expect(host.querySelector('[data-team-weekly] .mist-banner')).toBeNull();
  expect([...host.querySelectorAll('[data-team-weekly] .mist-section .mist-pill')].some(el => el.textContent?.includes('尚未存档'))).toBe(true);
  await click(getByRole(host,'button',{name:'生成并存档'}));
  expect(run).toHaveBeenCalledWith({type:'team.weekly.archive',payload:{weekStart:last}});
  const live=teamWeeklyReport(state,members,{id:'demo-reviewer',owner:true},last,today);
  (state as any).teamReports=[{id:'wr',weekStart:last,weekEnd:addBusinessDays(last,6),generatedAt:'2026-10-19T01:30:00Z',generatedById:'demo-reviewer',generatedBy:'周敏',scope:'全部成员',report:live,text:'存档文字'}];
  show();
  expect(host.textContent).toContain('已存档 · 全部成员');
  expect(host.querySelector('[data-team-weekly] .mist-banner')).toBeNull();
  expect([...host.querySelectorAll('[data-team-weekly] .mist-section .mist-pill')].some(el => el.textContent?.includes('已存档 · 全部成员'))).toBe(true);
  expect(queryByRole(host,'button',{name:'生成并存档'})).toBeNull();
  await click(getByRole(host,'button',{name:'复制周报文字'}));
  expect(writeText).toHaveBeenCalledWith('存档文字');
});

it('does not invent units or rebuild an older frozen report, while preserving its original stored text',async()=>{
  const today=platformBusinessDate(new Date()),last=addBusinessDays(weekStartOf(today),-7);
  const report:any=teamWeeklyReport(state,members,{id:'demo-reviewer',owner:true},last,today);
  delete report.totals.shippedQuantities;report.totals.shippedQty=1185.5;
  for(const row of report.rows){delete row.shippedQuantities;row.shippedQty=12;}
  const old={id:'older',weekStart:last,weekEnd:addBusinessDays(last,6),generatedAt:'2026-10-19T01:30:00Z',generatedById:'demo-reviewer',generatedBy:'周敏',scope:'全部成员',report,text:'原始存档文字'};
  (state as any).teamReports=[old];const original=JSON.stringify(old),writeText=vi.fn().mockResolvedValue(undefined);Object.defineProperty(navigator,'clipboard',{value:{writeText},configurable:true});
  act(()=>root.render(<MistRoot><ToastProvider><TeamBoard state={state} members={members} viewer={{id:'demo-reviewer',owner:true}} can busy={false} run={run} go={go} initialMode="week" initialWeek={last}/></ToastProvider></MistRoot>));
  expect(host.textContent).toContain('数量未分单位');expect(host.textContent).not.toContain('1185.5');
  await click(getByRole(host,'button',{name:'复制周报文字'}));expect(writeText).toHaveBeenCalledWith('原始存档文字');expect(JSON.stringify(old)).toBe(original);expect(run).not.toHaveBeenCalled();
});

it('keeps an inaccessible archive distinct from an ungenerated week and restores the original frozen body when access returns',()=>{
  const today=platformBusinessDate(new Date()),last=addBusinessDays(weekStartOf(today),-7),report=teamWeeklyReport(state,members,{id:'demo-reviewer',owner:true},last,today);
  const metadata={id:'locked',weekStart:last,weekEnd:addBusinessDays(last,6),generatedAt:'2026-10-19T01:30:00Z',generatedById:'demo-reviewer',generatedBy:'周敏',scope:'',unavailable:true};
  const show=()=>act(()=>root.render(<MistRoot><ToastProvider><TeamBoard state={state} members={members} viewer={{id:'demo-reviewer',owner:true}} can busy={false} run={run} go={go} initialMode="week" initialWeek={last}/></ToastProvider></MistRoot>));
  (state as any).teamReports=[metadata];show();expect(host.textContent).toContain('存档当前不可查看');expect(host.querySelector('[data-team-weekly]')!.classList.contains('mist-col')).toBe(true);
  for(const name of ['生成并存档','复制周报文字','导出 CSV'])expect(queryByRole(host,'button',{name})).toBeNull();expect(host.textContent).not.toContain('尚未存档');
  (state as any).teamReports=[{...metadata,unavailable:undefined,scope:'全部成员',report,text:'冻结原文'}];show();
  expect(host.textContent).toContain('已存档');expect(host.textContent).not.toContain('存档当前不可查看');expect(queryByRole(host,'button',{name:'生成并存档'})).toBeNull();expect(run).not.toHaveBeenCalled();
});
it('does not offer archiving to viewers without supervisor permission',()=>{
  const today=platformBusinessDate(new Date()),last=addBusinessDays(weekStartOf(today),-7);
  act(()=>root.render(<MistRoot><ToastProvider><TeamBoard state={state} members={members} viewer={{id:'demo-sales',owner:false}} can={false} busy={false} run={run} go={go} initialMode="week" initialWeek={last}/></ToastProvider></MistRoot>));
  expect(queryByRole(host,'button',{name:'生成并存档'})).toBeNull();
});

it('keeps wide tables in horizontal scroll containers with explicit minWidth so desktop never collapses to headerless stack',async()=>{
  render();
  const nowTable=getByRole(host,'table',{name:'团队在手'});
  const nowScroll=nowTable.closest('.mist-table-scroll') as HTMLElement|null;
  expect(nowScroll).not.toBeNull();
  expect(Number.parseInt(nowScroll!.style.getPropertyValue('--mist-table-min'),10)).toBeGreaterThanOrEqual(1000);
  expect(nowTable.dataset.fit).toBeUndefined();
  expect(nowTable.querySelectorAll('[role="columnheader"]').length).toBe(9);

  await click(getByRole(getByRole(host,'group',{name:'团队视图'}),'button',{name:/周报/}));
  const weekTable=getByRole(host,'table',{name:'团队周报'});
  const weekScroll=weekTable.closest('.mist-table-scroll') as HTMLElement|null;
  expect(weekScroll).not.toBeNull();
  expect(Number.parseInt(weekScroll!.style.getPropertyValue('--mist-table-min'),10)).toBeGreaterThanOrEqual(1000);
  expect(weekTable.dataset.fit).toBeUndefined();
  expect(weekTable.querySelectorAll('[role="columnheader"]').length).toBe(10);
});

it('shows clear phrase instead of isolated zero or punctuation on weekly stat cards when counts are zero',async()=>{
  const emptyWeek='2026-01-05';
  const showWeek=(week:string)=>act(()=>root.render(<MistRoot><ToastProvider><TeamBoard state={state} members={members} viewer={{id:'demo-reviewer',owner:true}} can busy={false} run={run} go={go} initialMode="week" initialWeek={week}/></ToastProvider></MistRoot>));
  showWeek(emptyWeek);
  const foots=[...host.querySelectorAll('[data-team-weekly] .mist-stat-foot')].map(el=>el.textContent?.trim()??'');
  expect(foots).toHaveLength(4);
  expect(foots[0]).toBe('暂无记录');
  expect(foots[1]).toBe('暂无记录');
  expect(foots[2]).toBe('按到账日、已核销到发票');
  expect(foots[3]).toMatch(/^逾期未完成 \d+ 条$/);
  for(const text of foots){
    expect(text).not.toBe('0');
    expect(text).not.toBe('。');
    expect(text).not.toContain('本周');
    expect(text.length).toBeGreaterThan(1);
  }
  const histHeader=host.querySelector('[data-team-weekly] .mist-card-h')?.textContent?.trim()??'';
  expect(histHeader).toContain('团队周报');
  expect(histHeader).not.toContain('本周');
  await ensureEnglishCatalogue();
  act(()=>setInterfaceLanguage('en-US'));
  try{
    showWeek(emptyWeek);
    const enFoots=[...host.querySelectorAll('[data-team-weekly] .mist-stat-foot')].map(el=>el.textContent?.trim()??'');
    expect(enFoots[0]).toBe('No records yet');
    expect(enFoots[1]).toBe('No records yet');
    expect(enFoots[0]).not.toMatch(/[\u4e00-\u9fff]/);
    expect(enFoots[1]).not.toMatch(/[\u4e00-\u9fff]/);
    const enHistHeader=host.querySelector('[data-team-weekly] .mist-card-h')?.textContent?.trim()??'';
    expect(enHistHeader).toContain('Team Weekly Report');
    expect(enHistHeader).not.toContain('This Week');
  }finally{
    act(()=>setInterfaceLanguage('zh-CN'));
  }
  const emptyCurrentState={...state,orders:[],fulfillment:{...state.fulfillment,shipments:[]}};
  const currentWeek=weekStartOf(platformBusinessDate(new Date()));
  act(()=>root.render(<MistRoot><ToastProvider><TeamBoard key={currentWeek} state={emptyCurrentState} members={members} viewer={{id:'demo-reviewer',owner:true}} can busy={false} run={run} go={go} initialMode="week" initialWeek={currentWeek}/></ToastProvider></MistRoot>));
  const currentFoots=[...host.querySelectorAll('[data-team-weekly] .mist-stat-foot')].map(el=>el.textContent?.trim()??'');
  expect(currentFoots[0]).toBe('本周没有新单');
  expect(currentFoots[1]).toBe('本周暂无出运');
  expect(host.querySelector('[data-team-weekly] .mist-card-h')?.textContent).toContain('成员本周');
});

it('W95 S6/S10: resets drawer and weekly selection on workspace/viewer switch without clearing on cold start, and translates stat foots in en-US',async()=>{
  store.workspace=undefined;
  render();
  await click(rowOf('顾言'));
  expect(document.querySelector('[data-team-member="demo-sales"]')).not.toBeNull();

  // 冷启动 undefined -> ws-1 不误清抽屉
  store.workspace={id:'ws-1'};
  render();
  expect(document.querySelector('[data-team-member="demo-sales"]')).not.toBeNull();

  // 切换 workspace ws-1 -> ws-2 清空抽屉
  store.workspace={id:'ws-2'};
  render();
  expect(document.querySelector('[data-team-member="demo-sales"]')).toBeNull();

  // 切到周报并翻到上周后，切换 viewer.id 重置 TeamBoard 回 initialMode('now')
  const today=platformBusinessDate(new Date()),current=weekStartOf(today);
  await click(getByRole(getByRole(host,'group',{name:'团队视图'}),'button',{name:/周报/}));
  await click(getByRole(host,'button',{name:'上一周'}));
  expect(host.querySelector('[data-team-weekly]')!.getAttribute('data-team-weekly')).toBe(addBusinessDays(current,-7));
  render(true,{id:'demo-buyer',owner:false});
  expect(host.querySelector('[data-team-weekly]')).toBeNull();
  expect(getByRole(host,'table',{name:'团队在手'})).toBeTruthy();

  // initialMode="week" 时，切换 viewer.id 重置 TeamWeekly 回当前周（且忽略非法 initialWeek）
  const renderWeekly=(viewer={id:'demo-reviewer',owner:true})=>act(()=>root.render(<MistRoot><ToastProvider><TeamBoard state={state} members={members} viewer={viewer} can busy={false} run={run} go={go} initialMode="week" initialWeek="2026-02-30"/></ToastProvider></MistRoot>));
  renderWeekly();
  expect(host.querySelector('[data-team-weekly]')!.getAttribute('data-team-weekly')).toBe(current);
  await click(getByRole(host,'button',{name:'上一周'}));
  expect(host.querySelector('[data-team-weekly]')!.getAttribute('data-team-weekly')).toBe(addBusinessDays(current,-7));
  renderWeekly({id:'demo-sales',owner:false});
  expect(host.querySelector('[data-team-weekly]')!.getAttribute('data-team-weekly')).toBe(current);

  // en-US 翻译团队在手 StatCard foot 文案（render() 已重置回 now 模式）
  await ensureEnglishCatalogue();
  act(()=>setInterfaceLanguage('en-US'));
  try{
    render();
    const text=host.textContent??'';
    expect(text).toContain('Total');
    expect(text).toContain('Due within 7 days');
    expect(text).toContain('Under supervision');
    expect(text).not.toContain('共 ');
    expect(text).not.toContain('按订单负责人归属');
  }finally{
    act(()=>setInterfaceLanguage('zh-CN'));
  }
});

it('W109: sets minWidth on drawer child tables and caps devs/fabrics/dormant/opportunities previews at 20 with remaining count hints',async()=>{
  const salesOrder=state.orders.find(o=>o.ownerId==='demo-sales')!;
  // Ensure at least one overdue receivable for 顾言 so the 逾期应收 child table renders
  state.invoices.push({
    id:'inv-overdue-w109',code:'INV-OVERDUE-W109',orderId:salesOrder.id,customer:salesOrder.customer,
    currency:'USD',amount:500,open:500,due:'2026-09-01',status:'issued',
  }as any);
  // Populate >20 items in devs (23), fabrics (22), dormant customers (24), opportunities (21)
  for(let i=1;i<=23;i++){
    state.devs.push({id:`dev-w109-${i}`,code:`DV-${i}`,name:`开发样-${i}`,ownerId:'demo-sales',owner:'顾言',stage:1,due:'2026-12-01'}as any);
  }
  for(let i=1;i<=22;i++){
    state.fabrics.push({id:`fab-w109-${i}`,code:`FB-${i}`,name:`寻样-${i}`,ownerId:'demo-sales',owner:'顾言',confirmed:false,due:'2026-12-01'}as any);
  }
  for(let i=1;i<=24;i++){
    state.customers.push({id:`cust-dorm-${i}`,code:`CD-${i}`,name:`久未客户-${i}`,ownerId:'demo-sales',owner:'顾言',since:'2025-01-01'}as any);
  }
  state.crm.opportunities=state.crm.opportunities||[];
  for(let i=1;i<=21;i++){
    state.crm.opportunities.push({id:`opp-w109-${i}`,title:`商机-${i}`,ownerId:'demo-sales',owner:'顾言',stage:'qualified',expectedDate:'2026-12-15'}as any);
  }

  render();
  await click(rowOf('顾言'));
  const drawer=document.querySelector('[data-team-member="demo-sales"]') as HTMLElement;
  expect(drawer).not.toBeNull();

  // Drawer uses xl (760px) so 660px orders table and 560px receivables table render without horizontal clipping
  const aside=drawer.closest('.mist-drawer') as HTMLElement|null;
  expect(aside?.getAttribute('data-size')).toBe('xl');
  const componentsCss=fs.readFileSync(path.resolve(__dirname,'../../../../../styles/mist/components.css'),'utf8');
  const xlMatch=componentsCss.match(/\.mist-drawer\[data-size="xl"\]\s*\{\s*width:\s*(\d+)px;/);
  expect(xlMatch).not.toBeNull();
  const drawerWidth=Number(xlMatch![1]);
  expect(drawerWidth).toBeGreaterThanOrEqual(660+36);

  // Child table minWidth assertions (grid tracks + gaps + horizontal padding)
  const ordersScroll=getByRole(drawer,'table',{name:'顾言 在手订单'}).closest('.mist-table-scroll') as HTMLElement|null;
  expect(ordersScroll?.style.getPropertyValue('--mist-table-min')).toBe('660px');
  const arScroll=getByRole(drawer,'table',{name:'顾言 逾期应收'}).closest('.mist-table-scroll') as HTMLElement|null;
  expect(arScroll?.style.getPropertyValue('--mist-table-min')).toBe('560px');

  // Preview cap at 20 + remaining counts scoped to each DetailBlock
  const baseDevs=state.devs.filter(d=>d.ownerId==='demo-sales'&&d.stage<4).length;
  const baseFabrics=state.fabrics.filter(f=>f.ownerId==='demo-sales'&&!f.confirmed).length;
  const baseDormantCount=Number(drawer.textContent?.match(/久未跟进客户 · (\d+)/)?.[1]??0);
  const baseOpps=state.crm.opportunities.filter(o=>o.ownerId==='demo-sales'&&o.stage!=='won'&&o.stage!=='lost').length;
  expect(baseDevs).toBeGreaterThan(20);
  expect(baseFabrics).toBeGreaterThan(20);
  expect(baseDormantCount).toBeGreaterThan(20);
  expect(baseOpps).toBeGreaterThan(20);

  const blockOf=(heading:string)=>[...drawer.querySelectorAll('section, .mist-detail-block, div')].find(el=>el.firstElementChild?.textContent?.includes(heading)) as HTMLElement;
  const devFabricBlock=blockOf('在途开发 ·');
  const dormantBlock=blockOf('久未跟进客户 ·');
  const oppBlock=blockOf('进行中商机 ·');
  expect(devFabricBlock.textContent).toContain(`在途开发案 · 另有 ${baseDevs-20} 条。`);
  expect(devFabricBlock.textContent).toContain(`面料寻样 · 另有 ${baseFabrics-20} 条。`);
  expect(dormantBlock.textContent).toContain(`另有 ${baseDormantCount-20} 条。`);
  expect(oppBlock.textContent).toContain(`另有 ${baseOpps-20} 条。`);
  // Verify exact DOM item caps per list (last pushed items past 20 are hidden; use codes/full text to avoid matching `寻样-2` + `2026`)
  expect(devFabricBlock.textContent).not.toContain('DV-23');
  expect(devFabricBlock.textContent).not.toContain('FB-22');
  expect(dormantBlock.textContent).not.toContain('CD-24');
  expect(oppBlock.textContent).not.toContain('商机-21');

  // Verify en-US translation of all overflow notes has zero Chinese residue
  await ensureEnglishCatalogue();
  act(()=>setInterfaceLanguage('en-US'));
  try{
    render();
    const enDrawer=document.querySelector('[data-team-member="demo-sales"]') as HTMLElement;
    const enNotes=[...enDrawer.querySelectorAll('.mist-note')].map(el=>el.textContent?.trim()??'').filter(Boolean);
    expect(enNotes).toEqual([
      `Active developments · Others ${baseDevs-20} Items.`,
      `Fabric sourcing · Others ${baseFabrics-20} Items.`,
      `Others ${baseDormantCount-20} Items.`,
      `Others ${baseOpps-20} Items.`,
    ]);
    for(const note of enNotes)expect(/[\u4e00-\u9fff]/.test(note)).toBe(false);
  }finally{
    act(()=>setInterfaceLanguage('zh-CN'));
  }
});

it('W109: guards TeamWeekly archive against rapid double clicks and releases lock in finally (resolve and reject)',async()=>{
  const today=platformBusinessDate(new Date()),last=addBusinessDays(weekStartOf(today),-7);
  let resolveArchive!: (v:unknown)=>void;
  run.mockImplementationOnce(()=>new Promise(res=>{resolveArchive=res;}));

  act(()=>root.render(<MistRoot><ToastProvider><TeamBoard state={state} members={members} viewer={{id:'demo-reviewer',owner:true}} can busy={false} run={run} go={go} initialMode="week" initialWeek={last}/></ToastProvider></MistRoot>));
  const archiveBtn=getByRole(host,'button',{name:'生成并存档'});
  await act(async()=>{
    archiveBtn.click();
    archiveBtn.click();
  });
  expect(run).toHaveBeenCalledTimes(1);

  await act(async()=>{
    resolveArchive(undefined);
  });

  // Lock must also be released in finally when run rejects without leaking an unhandled rejection
  const captured: unknown[]=[];
  const onUnhandled=(reason:unknown)=>{captured.push(reason);};
  process.on('unhandledRejection',onUnhandled);
  try{
    run.mockImplementationOnce(()=>Promise.reject(new Error('network fail')));
    await act(async()=>{
      archiveBtn.click();
      await new Promise(res=>setTimeout(res,0));
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(captured).toHaveLength(0);
  }finally{
    process.off('unhandledRejection',onUnhandled);
  }

  let thirdResolved=false;
  run.mockImplementationOnce(async()=>{thirdResolved=true;return {result:{id:'wr-3'}};});
  await act(async()=>{
    archiveBtn.click();
  });
  expect(run).toHaveBeenCalledTimes(3);
  expect(thirdResolved).toBe(true);
});

it('W115: clears nudge dialog validation error banner as soon as user edits input',async()=>{
  render();
  await click(rowOf('顾言'));
  const drawer=document.querySelector('[data-team-member="demo-sales"]') as HTMLElement;
  await click(getByRole(drawer,'button',{name:'督办 订单 SO-G-2026-018'}));
  const dialog=getByRole(document.body,'dialog',{name:/督办 顾言/});
  const titleInput=getByRole(dialog,'textbox',{name:'督办事项'}) as HTMLInputElement;
  const setTitle=async(value:string)=>act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(titleInput,value);
    titleInput.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await setTitle('   ');
  await click(getByRole(dialog,'button',{name:'发出督办'}));
  expect(dialog.querySelector('.mist-banner[data-tone="bad"]')?.textContent).toContain('请填写督办事项');
  await setTitle('核对订单 SO-G-2026-018 交期并回复');
  expect(dialog.querySelector('.mist-banner[data-tone="bad"]')).toBeNull();
  expect(run).not.toHaveBeenCalled();

  // Cleared due date is also rejected client-side and clears banner when refilled
  const dueInput=dialog.querySelector('input[type="date"]') as HTMLInputElement;
  expect(dueInput).not.toBeNull();
  const savedDue=dueInput.value;
  const setDue=async(value:string)=>act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(dueInput,value);
    dueInput.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await setDue('');
  await click(getByRole(dialog,'button',{name:'发出督办'}));
  expect(dialog.querySelector('.mist-banner[data-tone="bad"]')?.textContent).toContain('请填写完成期限');
  await setDue(savedDue);
  expect(dialog.querySelector('.mist-banner[data-tone="bad"]')).toBeNull();
  expect(run).not.toHaveBeenCalled();

  // Server rejection banner also clears immediately when editing input
  run.mockRejectedValueOnce(new Error('督办事项请写 2–60 个字'));
  await setTitle('a');
  await click(getByRole(dialog,'button',{name:'发出督办'}));
  expect(dialog.querySelector('.mist-banner[data-tone="bad"]')?.textContent).toContain('督办事项请写 2–60 个字');
  await setTitle('核对订单 SO-G-2026-018 交期并回复客户');
  expect(dialog.querySelector('.mist-banner[data-tone="bad"]')).toBeNull();
});

it('W122: adds customerId to customer nudge target, expands preview lists past 20, syncs initialWeek prop, and guards archive toast after unmount', async () => {
  const dormantCustomer = { id: 'cust-w122', code: 'CD-W122', name: '久未客户W122', ownerId: 'demo-sales', owner: '顾言', since: '2025-01-01' } as any;
  state.customers.push(dormantCustomer);
  for (let i = 1; i <= 22; i++) {
    state.devs.push({ id: `dev-w122-${i}`, code: `DV122-${i}`, name: `开发-${i}`, ownerId: 'demo-sales', owner: '顾言', stage: 1, due: '2026-12-01' } as any);
  }
  render();
  await click(rowOf('顾言'));
  const drawer = document.querySelector('[data-team-member="demo-sales"]') as HTMLElement;
  expect(drawer.textContent).not.toContain('DV122-22');
  const expandBtn = getByRole(drawer, 'button', { name: '显示全部' });
  await click(expandBtn);
  expect(drawer.textContent).toContain('DV122-22');
  await click(getByRole(drawer, 'button', { name: '收起' }));
  expect(drawer.textContent).not.toContain('DV122-22');

  await click(getByRole(drawer, 'button', { name: `督办 客户 ${dormantCustomer.name}` }));
  const dialog = getByRole(document.body, 'dialog', { name: /督办 顾言/ });
  await click(getByRole(dialog, 'button', { name: '发出督办' }));
  expect(run).toHaveBeenCalledWith({
    type: 'team.nudge',
    payload: expect.objectContaining({
      target: { view: 'crm', id: dormantCustomer.id, customerId: dormantCustomer.id },
    }),
  });

  // initialWeek prop update syncs displayed week
  const today = platformBusinessDate(new Date());
  const w1 = addBusinessDays(weekStartOf(today), -7);
  const w2 = addBusinessDays(weekStartOf(today), -14);
  act(() => root.render(<MistRoot><ToastProvider><TeamBoard key="weekly-w122" state={state} members={members} viewer={{ id: 'demo-reviewer', owner: true }} can busy={false} run={run} go={go} initialMode="week" initialWeek={w1} /></ToastProvider></MistRoot>));
  expect(host.querySelector('[data-team-weekly]')?.getAttribute('data-team-weekly')).toBe(w1);
  act(() => root.render(<MistRoot><ToastProvider><TeamBoard key="weekly-w122" state={state} members={members} viewer={{ id: 'demo-reviewer', owner: true }} can busy={false} run={run} go={go} initialMode="week" initialWeek={w2} /></ToastProvider></MistRoot>));
  expect(host.querySelector('[data-team-weekly]')?.getAttribute('data-team-weekly')).toBe(w2);
  const weekTable = getByRole(host, 'table', { name: '团队周报' });
  expect(weekTable.getAttribute('style')).toContain('minmax(148px,1.2fr)');

  // Archive finishing after unmount must not throw or emit toast
  let resolveArchive!: (v: unknown) => void;
  run.mockImplementationOnce(() => new Promise(res => { resolveArchive = res; }));
  await click(getByRole(host, 'button', { name: '生成并存档' }));
  act(() => root.unmount());
  await act(async () => { resolveArchive({ result: { id: 'late-wr' } }); });
  expect(document.body.textContent ?? '').not.toContain('周报已生成并存档');
  root = createRoot(host);

  // Archive finishing after workspace switch must not toast or block the new workspace's lock
  let finishOldWs!: (v: unknown) => void;
  let finishNewWs!: (v: unknown) => void;
  run.mockImplementationOnce(() => new Promise(res => { finishOldWs = res; }))
    .mockImplementationOnce(() => new Promise(res => { finishNewWs = res; }));
  store.workspace = { id: 'ws-race-1' };
  act(() => root.render(<MistRoot><ToastProvider><TeamBoard key="weekly-race" state={state} members={members} viewer={{ id: 'demo-reviewer', owner: true }} can busy={false} run={run} go={go} initialMode="week" initialWeek={w2} /></ToastProvider></MistRoot>));
  await click(getByRole(host, 'button', { name: '生成并存档' }));
  store.workspace = { id: 'ws-race-2' };
  act(() => root.render(<MistRoot><ToastProvider><TeamBoard key="weekly-race" state={state} members={members} viewer={{ id: 'demo-reviewer', owner: true }} can busy={false} run={run} go={go} initialMode="week" initialWeek={w2} /></ToastProvider></MistRoot>));
  await click(getByRole(host, 'button', { name: '生成并存档' }));
  const callsBeforeOldFinish = run.mock.calls.length;
  await act(async () => { finishOldWs({ result: { id: 'old-ws-wr' } }); });
  expect(document.body.textContent ?? '').not.toContain('周报已生成并存档');
  await act(async () => { finishNewWs({ result: { id: 'new-ws-wr' } }); });
  expect(document.body.textContent ?? '').toContain('周报已生成并存档');
  expect(run.mock.calls.length).toBe(callsBeforeOldFinish);

  // Verify viewer.id change also sync-resets lock without leaking toast
  let finishOldViewer!: (v: unknown) => void;
  run.mockImplementationOnce(() => new Promise(res => { finishOldViewer = res; }));
  act(() => root.render(<MistRoot><ToastProvider><TeamBoard key="weekly-race-2" state={state} members={members} viewer={{ id: 'demo-reviewer', owner: true }} can busy={false} run={run} go={go} initialMode="week" initialWeek={w2} /></ToastProvider></MistRoot>));
  await click(getByRole(host, 'button', { name: '生成并存档' }));
  act(() => root.render(<MistRoot><ToastProvider><TeamBoard key="weekly-race-2" state={state} members={members} viewer={{ id: 'demo-buyer', owner: false }} can busy={false} run={run} go={go} initialMode="week" initialWeek={w2} /></ToastProvider></MistRoot>));
  const beforeBuyerArchive = run.mock.calls.length;
  await click(getByRole(host, 'button', { name: '生成并存档' }));
  expect(run.mock.calls.length).toBe(beforeBuyerArchive + 1);
  await act(async () => { finishOldViewer({ result: { id: 'old-viewer-wr' } }); });
});

it('W122-R2: keeps all 5 EN default nudge titles <= 60 chars and accepted by applyTeamCommand, and fits weekly table <= 1108px', async () => {
  expect(clampNudgeTitle('A'.repeat(80)).length).toBe(60);

  const today = platformBusinessDate(new Date());
  const salesOrder = state.orders.find(o => o.ownerId === 'demo-sales')!;
  salesOrder.due = addBusinessDays(today, -5);
  const ontrackOrder = { ...salesOrder, id: 'ord-ontrack-r2', code: 'SO-ONTRACK-R2', due: addBusinessDays(today, 20), state: '生产中' as const };
  state.orders.push(ontrackOrder);
  state.invoices.push({
    id: 'inv-r2', code: 'INV-2026-R2-0001', orderId: salesOrder.id, customer: salesOrder.customer,
    currency: 'USD', amount: 1200, open: 1200, due: addBusinessDays(today, -10), status: 'issued',
  } as any);
  const devItem = { id: 'dev-r2', code: 'DEV-2026-R2-0001', name: 'Sample R2', ownerId: 'demo-sales', owner: '顾言', stage: 1, due: addBusinessDays(today, 10) } as any;
  state.devs.push(devItem);
  const longCust = { id: 'cust-long-r2', code: 'CL-R2', name: 'Northern Lights Apparel Group International Trading Co Ltd', ownerId: 'demo-sales', owner: '顾言', since: '2025-01-01' } as any;
  state.customers.push(longCust);

  await ensureEnglishCatalogue();
  act(() => setInterfaceLanguage('en-US'));
  try {
    const serverCtx = {
      id: (() => { let n = 0; return () => `r2-id-${++n}`; })(),
      now: new Date().toISOString(),
      actorId: 'demo-reviewer',
      actorName: '周敏',
      members: MIST_DEMO_ACCOUNTS.map(a => ({ userId: a.id, name: a.name })),
    } as any;
    const realRun = vi.fn(async (cmd: any) => applyTeamCommand(state, cmd, serverCtx));
    act(() => root.render(<MistRoot><ToastProvider><TeamBoard state={state} members={members} viewer={{ id: 'demo-reviewer', owner: true }} can busy={false} run={realRun} go={go} /></ToastProvider></MistRoot>));
    await click(rowOf('顾言'));
    const drawer = document.querySelector('[data-team-member="demo-sales"]') as HTMLElement;

    const labels = [
      `Order ${salesOrder.code}`,
      `Order ${ontrackOrder.code}`,
      `Invoice INV-2026-R2-0001`,
      `Development Project DEV-2026-R2-0001`,
      `Client ${longCust.name}`,
    ];
    for (const label of labels) {
      const btn = getByRole(drawer, 'button', { name: `Follow-up ${label}` });
      await click(btn);
      const dialog = getByRole(document.body, 'dialog', { name: /Follow-up 顾言/ });
      const titleInput = getByRole(dialog, 'textbox', { name: 'Follow-up Items' }) as HTMLInputElement;
      expect(titleInput.value.length).toBeGreaterThanOrEqual(2);
      expect(titleInput.value.length).toBeLessThanOrEqual(60);
      await click(getByRole(dialog, 'button', { name: 'Send nudge' }));
    }
    expect(realRun).toHaveBeenCalledTimes(5);

    const w1 = addBusinessDays(weekStartOf(today), -7);
    act(() => root.render(<MistRoot><ToastProvider><TeamBoard key="weekly-r2-width" state={state} members={members} viewer={{ id: 'demo-reviewer', owner: true }} can busy={false} run={run} go={go} initialMode="week" initialWeek={w1} /></ToastProvider></MistRoot>));
    const weekScroll = getByRole(host, 'table', { name: 'Team Weekly Report' }).closest('.mist-table-scroll') as HTMLElement;
    expect(Number.parseInt(weekScroll.style.getPropertyValue('--mist-table-min'), 10)).toBeLessThanOrEqual(1108);
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
  }
});

it('W148: locks expectedRevision for TeamBoard nudge and TeamWeekly archive across background bumps, failure retry, 0 boundary, consumed/anti-regression, and scope switch', async () => {
  const today = platformBusinessDate(new Date());
  const lastWeek = addBusinessDays(weekStartOf(today), -7);
  store.workspace = { id: 'ws-lock-1', revision: 5 };
  render();
  await click(rowOf('顾言'));
  const drawer = document.querySelector('[data-team-member="demo-sales"]') as HTMLElement;
  await click(getByRole(drawer, 'button', { name: '督办 订单 SO-G-2026-018' }));
  // Background bump 5 -> 6 while nudge dialog is open still sends 5
  store.workspace = { id: 'ws-lock-1', revision: 6 };
  render();
  let dialog = getByRole(document.body, 'dialog', { name: /督办 顾言/ });
  run.mockRejectedValueOnce(new Error('暂时冲突'));
  await click(getByRole(dialog, 'button', { name: '发出督办' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'team.nudge' }), { expectedRevision: 5 });
  // Failure retains dialog; retry sends same rev 5
  dialog = getByRole(document.body, 'dialog', { name: /督办 顾言/ });
  run.mockResolvedValueOnce({ result: { id: 'n1' } });
  await click(getByRole(dialog, 'button', { name: '发出督办' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'team.nudge' }), { expectedRevision: 5 });

  // Switch workspace -> closes dialog & drawer, 0 boundary
  await click(getByRole(drawer, 'button', { name: '督办 订单 SO-G-2026-018' }));
  expect(getByRole(document.body, 'dialog', { name: /督办 顾言/ })).toBeTruthy();
  store.workspace = { id: 'ws-lock-2', revision: 0 };
  render();
  expect(queryByRole(document.body, 'dialog', { name: /督办 顾言/ })).toBeNull();
  expect(document.querySelector('[data-team-member="demo-sales"]')).toBeNull();

  // TeamWeekly archive at rev 0, consumed 0, receipt rev 4 monotonic anti-regression
  act(() => root.render(<MistRoot><ToastProvider><TeamBoard key="w148-weekly" state={state} members={members} viewer={{ id: 'demo-reviewer', owner: true }} can busy={false} run={run} go={go} initialMode="week" initialWeek={lastWeek} /></ToastProvider></MistRoot>));
  run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(host, 'button', { name: '生成并存档' }));
  expect(run).toHaveBeenLastCalledWith({ type: 'team.weekly.archive', payload: { weekStart: lastWeek } }, { expectedRevision: 0 });
  // 0 consumed -> single-arg until strictly > 0
  run.mockResolvedValueOnce({ revision: 4 });
  await click(getByRole(host, 'button', { name: '生成并存档' }));
  expect(run.mock.calls.at(-1)).toHaveLength(1);
  // Receipt 4 holds against prop 2
  store.workspace = { id: 'ws-lock-2', revision: 2 };
  act(() => root.render(<MistRoot><ToastProvider><TeamBoard key="w148-weekly" state={state} members={members} viewer={{ id: 'demo-reviewer', owner: true }} can busy={false} run={run} go={go} initialMode="week" initialWeek={lastWeek} /></ToastProvider></MistRoot>));
  run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(host, 'button', { name: '生成并存档' }));
  expect(run).toHaveBeenLastCalledWith({ type: 'team.weekly.archive', payload: { weekStart: lastWeek } }, { expectedRevision: 4 });
});

it('W159: shows em-dash instead of bare 0.00 when overdue AR or collections are empty, and offers company settings link to owner when team is empty', async () => {
  const emptyState = createMistState({ id: () => 'e1', now: '2026-10-18T02:00:00Z', actorName: '周敏', actorId: 'demo-reviewer' } as any, 'empty');
  store.state = emptyState;
  const renderEmpty = (owner: boolean) =>
    act(() =>
      root.render(
        <MistRoot>
          <ToastProvider>
            <TeamBoard state={emptyState} members={[]} viewer={{ id: 'demo-reviewer', owner }} can={owner} busy={false} run={run} go={go} />
          </ToastProvider>
        </MistRoot>,
      ),
    );
  renderEmpty(true);
  const arStat = [...host.querySelectorAll('.mist-stat')].find(el => el.textContent?.includes('逾期应收'))!;
  expect(arStat.textContent).toContain('—');
  expect(arStat.textContent).not.toContain('0.00');
  const settingsBtn = getByRole(host, 'button', { name: '前往公司设置' });
  await click(settingsBtn);
  expect(go).toHaveBeenCalledWith('settings', undefined, { section: 'workspace' });

  renderEmpty(false);
  expect(queryByRole(host, 'button', { name: '前往公司设置' })).toBeNull();

  await click(getByRole(getByRole(host, 'group', { name: '团队视图' }), 'button', { name: /周报/ }));
  const collectedStat = [...host.querySelectorAll('[data-team-weekly] .mist-stat')].find(el => el.textContent?.includes('回款'))!;
  expect(collectedStat.textContent).toContain('—');
  expect(collectedStat.textContent).not.toContain('0.00');
});

it('W162 P2-4: surfaces TeamWeekly archive error inline instead of swallowing it', async () => {
  const today = platformBusinessDate(new Date()), last = addBusinessDays(weekStartOf(today), -7);
  run.mockRejectedValueOnce(new Error('存档接口失败'));
  act(() => root.render(<MistRoot><ToastProvider><TeamWeekly state={state} members={members} viewer={{ id: 'demo-reviewer', owner: true }} group="all" today={today} initialWeek={last} canArchive busy={false} run={run} /></ToastProvider></MistRoot>));
  await click(getByRole(host, 'button', { name: '生成并存档' }));
  expect(host.textContent).toContain('周报存档失败');
  expect(host.textContent).toContain('存档接口失败');
  await click(getByRole(host, 'button', { name: '知道了' }));
  expect(host.textContent).not.toContain('周报存档失败');
});

it('W163: omits extra space between Chinese sentences, keeps space in EN, and wraps Drawer member name in a span to bypass uiText lookup', async () => {
  state.customers[0].ownerId = 'gone';
  state.customers[0].owner = '工作';
  render(false, { id: 'demo-sales', owner: false });
  await click(rowOf('工作'));
  const drawer = document.querySelector<HTMLElement>('[data-team-member="gone"]')!;
  const bannerText = drawer.querySelector('.mist-banner')?.textContent ?? '';
  expect(bannerText).toContain('名下客户、订单与待办没有人跟进。请公司所有者在 设置 · 公司 办理成员交接。');
  await ensureEnglishCatalogue();
  act(() => setInterfaceLanguage('en-US'));
  try {
    render(false, { id: 'demo-sales', owner: false });
    const enBannerText = document.querySelector<HTMLElement>('[data-team-member="gone"] .mist-banner')?.textContent ?? '';
    expect(enBannerText).toMatch(/\. \S/);
    const titleEl = document.querySelector('.mist-drawer-h b');
    expect(titleEl?.querySelector('span')?.textContent).toBe('工作');
    expect(titleEl?.textContent).toBe('工作');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});
