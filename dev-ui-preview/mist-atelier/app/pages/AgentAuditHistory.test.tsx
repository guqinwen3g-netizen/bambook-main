// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {getByRole,getAllByRole,getByText,queryByRole} from '@testing-library/dom';
import {MistRoot} from '../../../../components/mist';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../services/interfaceLanguage';
const seam=vi.hoisted(()=>({api:vi.fn(),go:vi.fn(),identity:'A',userId:'A'}));
vi.mock('../runtime/auth',()=>({useMistSession:()=>({sessionKey:seam.identity,user:{id:seam.userId}})}));
vi.mock('../runtime/workspace',()=>({mistApiRequest:(...args:any[])=>seam.api(...args),useMistWorkspace:()=>({workspace:{id:'workspace'},state:{members:[]}})}));
vi.mock('../nav',()=>({useNav:()=>({go:seam.go})}));
import {AgentAuditHistory} from './AgentAuditHistory';
let root:Root,host:HTMLDivElement;
const entry=(id='one',name='财务甲',actorId='A')=>({requestId:id,at:'2026-10-31T08:00:00Z',actor:{id:actorId,name},source:'agent',phase:'executed',commandType:'calendar.save',requestedCommandType:'calendar.save',label:'保存日程',agentSessionId:'session',requestedRevision:0,baseRevision:0,committedRevision:1});
const detail=(accessKey='access-1',changes:any[]=[{path:['k:calendar','i:event','k:title'],label:'标题',operation:'replace',before:'原安排',after:'CONFIDENTIAL'}],nextOffset:number|null=null)=>({...entry(),command:{type:'calendar.save'},commandRestricted:false,changes,detailsRestricted:false,systemChangesOmitted:false,offset:0,totalChanges:nextOffset===null?changes.length:26,nextOffset,references:{},accessKey});
const paint=()=>root.render(<MistRoot><AgentAuditHistory/></MistRoot>);
const flush=async()=>{await act(async()=>{await Promise.resolve();await Promise.resolve();});};
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;seam.identity='A';seam.userId='A';vi.clearAllMocks();localStorage.clear();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();act(()=>{setInterfaceLanguage('zh-CN');});localStorage.clear();});
it('reads the real API list/details without writing, and lets employees inspect before/after values',async()=>{
  seam.api.mockImplementation((url:string)=>Promise.resolve(url.includes('/one?')?detail():{items:[entry()],nextCursor:null,canReadCompany:false}));
  act(paint);await flush();expect(getByRole(host,'table',{name:'Agent 操作记录'})).toBeTruthy();
  await act(async()=>getByText(host,'保存日程').click());await flush();
  const dialog=getByRole(document.body,'dialog',{name:'保存日程'});expect(dialog.textContent).toContain('修改前');expect(dialog.textContent).toContain('原安排');expect(dialog.textContent).toContain('CONFIDENTIAL');
  for(const [url,init] of seam.api.mock.calls){expect(url).toContain('/agent-audits');expect(init?.method).toBeUndefined();}
});
it('copies the exact authorized operation ID and displays mail folder values as business labels',async()=>{
  const copy=vi.fn().mockResolvedValue(undefined);Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:copy}});
  seam.api.mockImplementation((url:string)=>Promise.resolve(url.includes('/one?')?detail('mail',[{path:['k:email','k:messages','i:mail','k:folder'],label:'文件夹',operation:'replace',before:'archive',after:'inbox'}]):{items:[entry()],nextCursor:null,canReadCompany:false}));
  act(paint);await flush();await act(async()=>getByText(host,'保存日程').click());await flush();expect(document.body.textContent).toContain('已归档');expect(document.body.textContent).toContain('收件箱');await act(async()=>getByRole(document.body,'button',{name:'复制操作编号'}).click());await flush();expect(copy).toHaveBeenCalledWith('one');expect(getByRole(document.body,'button',{name:'已复制'})).toBeTruthy();expect(seam.api.mock.calls.every(([,init])=>!init?.method)).toBe(true);
});
it('labels rejection of an Agent proposal without implying that the underlying business record was rejected',async()=>{
  seam.api.mockResolvedValue({items:[{...entry(),requestedCommandType:'agent.proposal.reject',phase:'rejected',source:'human_rejection'}],nextCursor:null,canReadCompany:false});act(paint);await flush();expect(getByText(host,'拒绝Agent提议')).toBeTruthy();
});
it('discards a delayed response after switching accounts',async()=>{
  let resolveOld!:(value:any)=>void;const old=new Promise(resolve=>{resolveOld=resolve;});
  seam.api.mockImplementationOnce(()=>old).mockResolvedValue({items:[entry('two','财务乙','B')],nextCursor:null,canReadCompany:false});
  act(paint);seam.identity='B';seam.userId='B';act(paint);await flush();
  await act(async()=>resolveOld({items:[entry('one','财务甲')],nextCursor:null,canReadCompany:true}));await flush();
  expect(host.textContent).toContain('财务乙');expect(host.textContent).not.toContain('财务甲');
});
it('clears already shown details when access changes during paging, and retries from the first page',async()=>{
  let count=0;seam.api.mockImplementation((url:string)=>{
    if(!url.includes('/one?'))return Promise.resolve({items:[entry()],nextCursor:null,canReadCompany:false});
    count++;return Promise.resolve(count===1?detail('old',Array.from({length:25},(_,i)=>({path:['k:calendar','i:event-'+i,'k:title'],label:'标题',operation:'replace',before:'原安排',after:'CONFIDENTIAL'})),25):{...detail('new',[]),detailsRestricted:true});
  });
  act(paint);await flush();await act(async()=>getByText(host,'保存日程').click());await flush();
  expect(document.body.textContent).toContain('CONFIDENTIAL');
  await act(async()=>getByRole(document.body,'button',{name:'更多变更'}).click());await flush();
  expect(document.body.textContent).not.toContain('CONFIDENTIAL');expect(document.body.textContent).toContain('可见范围已更新');
  await act(async()=>getByRole(document.body,'button',{name:'重新读取',exact:true}).click());await flush();
  expect(count).toBe(3);expect(document.body.textContent).toContain('部分明细受当前权限限制');
  act(()=>getAllByRole(document.body,'button',{name:'关闭',exact:true})[0].click());expect(queryByRole(document.body,'dialog')).toBeNull();
});
it('revalidates original input on demand and opens only the source supplied by the authorized detail',async()=>{
  seam.api.mockImplementation((url:string)=>{
    if(!url.includes('/one?'))return Promise.resolve({items:[entry()],nextCursor:null,canReadCompany:false});
    const payload=url.includes('includeCommand=true')?{note:'工厂已核对'}:undefined;
    return Promise.resolve({...detail(),command:{type:'calendar.save',...(payload?{payload}:{})},targets:[{view:'procurement',id:'purchase',label:'PO-2026-00001'}]});
  });
  act(paint);await flush();await act(async()=>getByText(host,'保存日程').click());await flush();
  expect(document.body.textContent).not.toContain('工厂已核对');
  await act(async()=>getByRole(document.body,'button',{name:'原始填写',exact:true}).click());await flush();
  expect(document.body.textContent).toContain('工厂已核对');
  await act(async()=>getByRole(document.body,'button',{name:'打开原单',exact:true}).click());
  expect(seam.go).toHaveBeenCalledWith('procurement','purchase');expect(queryByRole(document.body,'dialog')).toBeNull();
});
it('offers readable English labels without translating employee-entered business values',async()=>{
  localStorage.setItem('bambook.device.locale','"en-US"');
  const copy=vi.fn().mockResolvedValue(undefined);Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:copy}});seam.api.mockImplementation((url:string)=>Promise.resolve(url.includes('/one?')?detail():{items:[entry()],nextCursor:null,canReadCompany:false}));
  act(paint);await flush();expect(getByRole(host,'table',{name:'Agent activity'})).toBeTruthy();expect(host.textContent).toContain('Save calendar event');expect(host.textContent).toContain('财务甲');
  await act(async()=>getByText(host,'Save calendar event').click());await flush();await act(async()=>getByRole(document.body,'button',{name:'Copy operation ID'}).click());await flush();expect(getByRole(document.body,'button',{name:'Copied'})).toBeTruthy();expect((getByRole(document.body,'textbox',{name:'Operation ID'}) as HTMLInputElement).value).toBe('one');
});
it('preserves the payable section when navigating back to a settlement',async()=>{
  seam.api.mockImplementation((url:string)=>Promise.resolve(url.includes('/one?')?{...detail(),targets:[{view:'payment-vouchers',id:'settlement',section:'payables',label:'ST-1'}]}:{items:[entry()],nextCursor:null,canReadCompany:false}));
  act(paint);await flush();await act(async()=>getByText(host,'保存日程').click());await flush();await act(async()=>getByRole(document.body,'button',{name:'打开原单',exact:true}).click());
  expect(seam.go).toHaveBeenCalledWith('payment-vouchers','settlement',{section:'payables'});
});
it('allows explicitly available partial input and identifies it as partial',async()=>{
  seam.api.mockImplementation((url:string)=>Promise.resolve(url.includes('/one?')?{...detail(),commandRestricted:true,commandAvailable:true,command:{type:'calendar.save',...(url.includes('includeCommand=true')?{payload:{note:'可见部分'}}:{})}}:{items:[entry()],nextCursor:null,canReadCompany:false}));
  act(paint);await flush();await act(async()=>getByText(host,'保存日程').click());await flush();
  const button=getByRole(document.body,'button',{name:'原始填写',exact:true}) as HTMLButtonElement;expect(button.disabled).toBe(false);
  await act(async()=>button.click());await flush();expect(document.body.textContent).toContain('可见部分');expect(document.body.textContent).toContain('部分可见');
});
it('does not translate user-entered notes that happen to match internal status words',async()=>{
  const change={path:['k:calendar','i:event','k:note'],label:'说明',operation:'replace',before:'pending',after:'active'};
  seam.api.mockImplementation((url:string)=>Promise.resolve(url.includes('/one?')?detail('access',[change]):{items:[entry()],nextCursor:null,canReadCompany:false}));
  act(paint);await flush();await act(async()=>getByText(host,'保存日程').click());await flush();
  const region=getByRole(document.body,'region',{name:'实际变更'});expect(region.textContent).toContain('pending');expect(region.textContent).toContain('active');expect(region.textContent).not.toContain('待处理');expect(region.textContent).not.toContain('在用');
});

it('shows 操作记录读取失败 without claiming an empty list and preserves retry',async()=>{
  seam.api.mockRejectedValueOnce(new Error('本机读回暂不可用')).mockResolvedValueOnce({items:[],nextCursor:null,canReadCompany:false});
  act(paint);await flush();
  expect(host.textContent).toContain('操作记录读取失败');
  expect(host.textContent).not.toContain('暂无 Agent 操作记录');
  await act(async()=>getByRole(host,'button',{name:'重试',exact:true}).click());await flush();
  expect(host.textContent).toContain('暂无 Agent 操作记录');
  expect(seam.api.mock.calls.every(([,init])=>!init?.method||init.method==='GET')).toBe(true);
});

it('keeps paged changes intact when fetching original input after loading more changes, and renders detail retry inside Banner actions', async () => {
  const firstPage = Array.from({ length: 25 }, (_, i) => ({
    path: ['k:calendar', 'i:ev-' + i, 'k:title'],
    label: '标题',
    operation: 'replace',
    before: '旧-' + i,
    after: '新-' + i,
  }));
  const secondPage = [{ path: ['k:calendar', 'i:ev-25', 'k:title'], label: '标题', operation: 'replace', before: '旧-25', after: '新-25' }];
  let failOnce = false;
  seam.api.mockImplementation((url: string) => {
    if (!url.includes('/one?')) return Promise.resolve({ items: [entry()], nextCursor: null, canReadCompany: false });
    if (failOnce) { failOnce = false; return Promise.reject(new Error('详情网络错误')); }
    if (url.includes('includeCommand=true')) {
      return Promise.resolve({ ...detail('access-1', firstPage, 25), command: { type: 'calendar.save', payload: { note: '原始补充' } } });
    }
    if (url.includes('offset=25')) return Promise.resolve({ ...detail('access-1', secondPage, null), offset: 25 });
    return Promise.resolve(detail('access-1', firstPage, 25));
  });
  act(paint); await flush();
  await act(async () => getByText(host, '保存日程').click()); await flush();
  await act(async () => getByRole(document.body, 'button', { name: '更多变更' }).click()); await flush();
  expect(document.body.textContent).toContain('新-25');
  await act(async () => getByRole(document.body, 'button', { name: '原始填写', exact: true }).click()); await flush();
  expect(document.body.textContent).toContain('原始补充');
  expect(document.body.textContent).toContain('新-25');
  expect(document.body.textContent?.split('新-25').length).toBe(2);

  // 关闭重开触发详情失败，验证重试按钮位于 Banner actions 内
  await act(async () => getAllByRole(document.body, 'button', { name: '关闭', exact: true })[0].click());
  failOnce = true;
  await act(async () => getByText(host, '保存日程').click()); await flush();
  const retryBtn = getByRole(document.body, 'button', { name: '重新读取', exact: true });
  expect(retryBtn.closest('.mist-banner-act')).toBeTruthy();
});

it('W127: renders state.contacts (role, tone) and market.relations.contacts (role, primary) labels in zh-CN and en-US without fallback or CJK leaks', async () => {
  const customerContactChange = {
    path: ['k:contacts', 'i:c-1'],
    label: '联系人',
    operation: 'add',
    after: { id: 'c-1', name: 'Li Manager', role: 'Director', tone: 'accent' },
  };
  const relationContactChange = {
    path: ['k:market', 'k:relations', 'i:rel-1', 'k:contacts', 'i:mc-1'],
    label: '联系人',
    operation: 'replace',
    before: { id: 'mc-1', name: 'Wang Buyer', role: 'Buyer', primary: false },
    after: { id: 'mc-1', name: 'Wang Buyer', role: 'VP Procurement', primary: true },
  };
  seam.api.mockImplementation((url: string) => {
    if (url.includes('/ct-req?')) {
      return Promise.resolve({
        ...detail('ct-access', [customerContactChange]),
        requestId: 'ct-req',
        commandType: 'contact.save',
        requestedCommandType: 'contact.save',
        label: '保存联系人',
        command: { type: 'contact.save', payload: url.includes('includeCommand=true') ? { name: 'Li Manager', role: 'Director', tone: 'accent' } : undefined },
      });
    }
    if (url.includes('/rel-req?')) {
      return Promise.resolve({
        ...detail('rel-access', [relationContactChange]),
        requestId: 'rel-req',
        commandType: 'market.contact.save',
        requestedCommandType: 'market.contact.save',
        label: '保存联系人',
        command: { type: 'market.contact.save', payload: url.includes('includeCommand=true') ? { name: 'Wang Buyer', role: 'VP Procurement', primary: true } : undefined },
      });
    }
    return Promise.resolve({
      items: [
        { ...entry('ct-req'), commandType: 'contact.save', requestedCommandType: 'contact.save', label: '保存联系人' },
        { ...entry('rel-req'), commandType: 'market.contact.save', requestedCommandType: 'market.contact.save', label: '保存联系人' },
      ],
      nextCursor: null,
      canReadCompany: false,
    });
  });

  // zh-CN: inspect state.contacts (role + tone)
  act(paint); await flush();
  await act(async () => getAllByRole(host, 'row')[1].click()); await flush();
  const ctRegion = getByRole(document.body, 'region', { name: '实际变更' });
  expect(ctRegion.textContent).toContain('角色');
  expect(ctRegion.textContent).toContain('状态色');
  expect(ctRegion.textContent).not.toContain('补充信息');
  await act(async () => getByRole(document.body, 'button', { name: '原始填写', exact: true }).click()); await flush();
  expect(getByRole(document.body, 'dialog', { name: '保存联系人' }).textContent).not.toContain('补充信息');
  await act(async () => getAllByRole(document.body, 'button', { name: '关闭', exact: true })[0].click());

  // zh-CN: inspect market.relations[].contacts (role + primary)
  await act(async () => getAllByRole(host, 'row')[2].click()); await flush();
  const relRegion = getByRole(document.body, 'region', { name: '实际变更' });
  expect(relRegion.textContent).toContain('角色');
  expect(relRegion.textContent).toContain('主联系人');
  expect(relRegion.textContent).not.toContain('补充信息');
  await act(async () => getAllByRole(document.body, 'button', { name: '关闭', exact: true })[0].click());

  // en-US: verify Role / Status color / Primary Contact with zero CJK leaks
  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  act(() => root.unmount());
  host.remove();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(paint); await flush();

  await act(async () => getAllByRole(host, 'row')[1].click()); await flush();
  const enCtRegion = getByRole(document.body, 'region', { name: 'Committed changes' });
  expect(enCtRegion.textContent).toContain('Role');
  expect(enCtRegion.textContent).toContain('Status color');
  expect(enCtRegion.textContent).not.toContain('Additional information');
  expect(enCtRegion.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  await act(async () => getAllByRole(document.body, 'button', { name: 'Close', exact: true })[0].click());

  await act(async () => getAllByRole(host, 'row')[2].click()); await flush();
  const enRelRegion = getByRole(document.body, 'region', { name: 'Committed changes' });
  expect(enRelRegion.textContent).toContain('Role');
  expect(enRelRegion.textContent).toContain('Primary Contact');
  expect(enRelRegion.textContent).not.toContain('Additional information');
  expect(enRelRegion.textContent).not.toMatch(/[\u4e00-\u9fff]/);
});

it('W130: preserves dynamic operator names in AgentAuditHistory select under en-US while translating All operators', async () => {
  seam.api.mockResolvedValue({
    items: [entry('op-1', '订单管理', 'u-1'), entry('op-2', '采购管理', 'u-2')],
    nextCursor: null,
    canReadCompany: true,
  });
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    act(paint); await flush();
    const scopeSelect = getByRole(host, 'combobox', { name: 'Activity scope' }) as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(scopeSelect, 'company');
      scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    const personSelect = getByRole(host, 'combobox', { name: 'Handled by' }) as HTMLSelectElement;
    expect([...personSelect.options].map(o => o.textContent)).toEqual(['All operators', '订单管理', '采购管理']);
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W180-B: guards all label and reference lookups against prototype keys', async () => {
  const changes = [
    { path: ['k:email', 'k:messages', 'i:constructor', 'k:folder'], label: '文件夹', operation: 'replace', before: 'constructor', after: 'toString' },
    { path: ['k:payables', 'k:settlements', 'i:__proto__', 'k:status'], label: '结算状态', operation: 'replace', before: '__proto__', after: 'constructor' },
    { path: ['k:orders', 'i:toString', 'k:state'], label: '状态', operation: 'replace', before: 'toString', after: '__proto__' },
    { path: ['k:orders', 'i:o-1', 'k:kind'], label: '类型', operation: 'replace', before: 'constructor', after: 'toString' },
    { path: ['k:orders', 'i:o-2', 'k:target'], label: '目标', operation: 'replace', before: { view: 'orders', id: 'toString' }, after: { view: 'orders', id: 'constructor' } },
    { path: ['k:orders', 'i:o-3', 'k:note'], label: '对象', operation: 'replace', before: { id: '__proto__' }, after: { constructor: 'toString', toString: 'val' } },
  ];
  seam.api.mockImplementation((url: string) =>
    Promise.resolve(url.includes('/one?') ? detail('proto-access', changes) : { items: [entry()], nextCursor: null, canReadCompany: false }),
  );
  act(paint); await flush();
  await act(async () => getByText(host, '保存日程').click()); await flush();
  const region = getByRole(document.body, 'region', { name: '实际变更' });
  expect(region.textContent).toContain('constructor');
  expect(region.textContent).toContain('toString');
  expect(region.textContent).toContain('__proto__');
  expect(region.textContent).toContain('关联记录');
  expect(region.textContent).toContain('补充信息');
  expect(region.textContent).not.toContain('function ');
  expect(region.textContent).not.toContain('[native code]');
});
