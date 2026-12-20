// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {getByRole} from '@testing-library/dom';
import { DevCreatePage, developmentFormErrors, firstInvalidDevelopmentStep, developmentFactoryOptions } from './DevCreatePage';
import { Nav } from '../nav';
import {PageNavigationGuardContext,usePageNavigationController} from '../../../../components/mist/pageNavigation';
import type { DevelopmentValues, MistState } from '../../../../server/src/shared/mistWorkspace';

const bridge=vi.hoisted(()=>({current:null as any,canCreateCustomer:true}));
vi.mock('../runtime/workspace',()=>({useMistWorkspace:()=>bridge.current}));
vi.mock('../runtime/auth',()=>{const useMistSession=()=>({user:{id:'sales-1',displayName:'顾言'},hasPermission:(scope:string)=>scope==='relations:write'?bridge.canCreateCustomer:true,canAccessView:()=>true});return{useMistSession,useOptionalMistSession:useMistSession};});

const values = () => ({
  name:'新款大衣',customer:'Cedar & Crown',style:'STYLE-17',season:'AW27',category:'大衣',fabric:'羊毛',color:'蓝色',target:'64.50',
  factories:['江南成衣'],due:'2026-10-30',kind:'new' as const,initiator:'customer' as const,requestType:'replicate' as const,charged:true,goal:'验证廓形',files:[],sizeBase:'L',collaborators:'顾言、沈禾',sampleQuantity:'3',
});

let root:Root|undefined,host:HTMLDivElement;
const go=vi.fn();
function GuardedDevelopment(){const navigation=usePageNavigationController();return <PageNavigationGuardContext.Provider value={navigation.register}><Nav.Provider value={{route:{view:'development/new'},go:(view,id,target,options)=>navigation.attempt(()=>go(view,id,target,options)),theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><button onClick={()=>navigation.attempt(()=>go('inventory'))}>查看库存测试入口</button><DevCreatePage/></Nav.Provider></PageNavigationGuardContext.Provider>;}
async function mountGuarded(){host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<GuardedDevelopment/>));}
const savedValues=():DevelopmentValues=>{const {files,...rest}=values();return {...rest,collaborators:['顾言','沈禾'],sampleQuantity:3};};
beforeEach(()=>{
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;go.mockReset();bridge.canCreateCustomer=true;
  const state={devs:[],versions:[],drafts:[],files:[],market:{suppliers:[{id:'actual-factory',name:'江南成衣',type:'成衣加工',capabilities:'样衣缝制',status:'active'}]},customers:[{id:'customer-a',name:'Cedar & Crown'}],settings:{profileName:'本人'}} as unknown as MistState;
  bridge.current={state,loading:false,error:'',run:vi.fn(async()=>({requestId:'write-1',revision:1,result:{devId:'new-dev-id',versionId:'new-version-id'}})),uploadFile:vi.fn(),downloadFile:vi.fn(async()=>undefined)};
});
afterEach(async()=>{if(root)await act(async()=>root!.unmount());root=undefined;host?.remove();});
async function mount(id?:string,customerId?:string,section?:string){host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root!.render(<Nav.Provider value={{route:{view:'development/new',id,customerId,section},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><DevCreatePage/></Nav.Provider>));}
async function fill(label:string,value:string){const field=[...document.body.querySelectorAll('label')].find(item=>item.querySelector('.mist-field-label')?.textContent?.replace('*','')===label);let element=field?.querySelector('input,select,textarea') as HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement;expect(element,`field ${label}`).toBeTruthy();
  // 常用选项下拉：列表外的值走「其他（手动填写）」再录入。
  if(element instanceof HTMLSelectElement&&![...element.options].some(option=>option.value===value)&&[...element.options].some(option=>option.value==='__custom__')){const select=element;await act(async()=>{select.value='__custom__';select.dispatchEvent(new Event('change',{bubbles:true}));});element=field!.querySelector('input,textarea') as HTMLInputElement|HTMLTextAreaElement;expect(element,`custom ${label}`).toBeTruthy();}
  await act(async()=>{const prototype=element.tagName==='SELECT'?HTMLSelectElement.prototype:element.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value')!.set!.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}));element.dispatchEvent(new Event('change',{bubbles:true}));});}
async function pickType(title='复刻'){const button=[...document.body.querySelectorAll('button,[role="radio"]')].find(item=>item.textContent?.trim().startsWith(title)) as HTMLElement|undefined;expect(button,title).toBeTruthy();await act(async()=>button!.click());}
async function click(text:string){const button=[...document.body.querySelectorAll('button')].find(item=>item.textContent?.trim()===text);expect(button,text).toBeTruthy();await act(async()=>button!.click());}

describe('persisted five-step development creation',()=>{
  it('opens the specific product without choosing an unrelated customer or copying its attachments',async()=>{
    bridge.current.state.market.products=[{id:'prod',sku:'SRC-TEST',name:'短款夹克',category:'garment',status:'active',color:'军绿',season:'AW27',specs:{style:'内部编号',mainFabric:'棉斜纹',garmentCategory:'夹克'},customerCodes:[],fileIds:['another-file']}];
    await mount('product:prod',undefined,'garment');
    expect(host.textContent).toContain('SRC-TEST');expect(host.textContent).toContain('短款夹克');
    expect((getByRole(host,'textbox',{name:/开发对象名称/}) as HTMLInputElement).value).toBe('短款夹克');
    expect((getByRole(host,'textbox',{name:/客户款号/}) as HTMLInputElement).value).toBe('');
    expect((getByRole(host,'combobox',{name:/客户/}) as HTMLSelectElement).value).toBe('');
    await click('存为草稿');expect(bridge.current.run).not.toHaveBeenCalled();
    await act(async()=>getByRole(host,'button',{name:/来源产品档案.*SRC-TEST/}).click());
    expect(go).toHaveBeenLastCalledWith('products','prod',{detail:'full'});
  });
  it('does not start an ordinary development draft when the product origin is unavailable',async()=>{
    bridge.current.state.market.products=[];
    await mount('product:missing',undefined,'fabric');
    expect(host.textContent).toContain('来源产品档案不可用');
    expect((getByRole(host,'button',{name:'存为草稿'}) as HTMLButtonElement).disabled).toBe(true);
    expect(bridge.current.run).not.toHaveBeenCalled();
  });

  it('continues to the requested page after recovering the original draft save without issuing another write',async()=>{
    await mountGuarded();await fill('开发对象名称','城市羊毛大衣');await pickType();await fill('客户款号','STYLE-17');await click('查看库存测试入口');bridge.current.pending={kind:'command',command:{type:'development.saveDraft'}};bridge.current.recover=vi.fn(async()=>({requestId:'original-draft',revision:8,result:{draftId:'recovered-draft'}}));await act(async()=>root!.render(<GuardedDevelopment/>));await click('核对原操作结果');expect(bridge.current.run).not.toHaveBeenCalled();expect(bridge.current.recover).toHaveBeenCalledTimes(1);expect(go).toHaveBeenCalledTimes(1);expect(go).toHaveBeenCalledWith('inventory');
  });
  it('saves the current draft before continuing to the requested page and releases unload protection',async()=>{
    bridge.current.run.mockResolvedValue({requestId:'draft-save',revision:1,result:{draftId:'saved-draft'}});await mountGuarded();await fill('开发对象名称','城市羊毛大衣');await pickType();await fill('客户款号','STYLE-17');const before=new Event('beforeunload',{cancelable:true});window.dispatchEvent(before);expect(before.defaultPrevented).toBe(true);await click('查看库存测试入口');expect(getByRole(document.body,'dialog',{name:'离开未保存的开发案？'})).toBeTruthy();await click('保存草稿');expect(bridge.current.run).toHaveBeenCalledTimes(1);expect(bridge.current.run.mock.calls[0][0].type).toBe('development.saveDraft');expect(go).toHaveBeenCalledTimes(1);expect(go).toHaveBeenCalledWith('inventory');const after=new Event('beforeunload',{cancelable:true});window.dispatchEvent(after);expect(after.defaultPrevented).toBe(false);
  });
  it('keeps the draft and destination on save failure, and clears the destination when editing continues',async()=>{
    bridge.current.run.mockRejectedValueOnce(new Error('保存未完成'));await mountGuarded();await fill('开发对象名称','城市羊毛大衣');await pickType();await fill('客户款号','STYLE-17');await click('查看库存测试入口');await click('保存草稿');expect(go).not.toHaveBeenCalled();expect((getByRole(host,'textbox',{name:/^开发对象名称/}) as HTMLInputElement).value).toBe('城市羊毛大衣');const blocked=new Event('beforeunload',{cancelable:true});window.dispatchEvent(blocked);expect(blocked.defaultPrevented).toBe(true);await click('继续编辑');bridge.current.run.mockResolvedValue({requestId:'draft-save-retry',revision:1,result:{draftId:'saved-draft'}});await click('存为草稿');expect(go).toHaveBeenCalledTimes(1);expect(go.mock.calls[0][0]).toBe('development');
  });
  it('names initiator and request-type options by their own labels',async()=>{
    await mount();const initiators=getByRole(host,'radiogroup',{name:'发起方'}),requests=getByRole(host,'radiogroup',{name:'客户要求类型'});
    expect(getByRole(initiators,'radio',{name:'客户要求'}).getAttribute('aria-checked')).toBe('true');
    const replicate=getByRole(requests,'radio',{name:'复刻'});await act(async()=>replicate.click());expect(replicate.getAttribute('aria-checked')).toBe('true');
    expect(getByRole(getByRole(host,'radiogroup',{name:'开发类型'}),'radio',{name:'全新开发'}).getAttribute('aria-checked')).toBe('true');expect(bridge.current.run).not.toHaveBeenCalled();
  });
  it.each([undefined,'fabric'])('hands focus to the development name on %s entry without creating a record',async(section)=>{
    await mount(undefined,undefined,section);expect(document.activeElement).toBe(getByRole(host,'textbox',{name:/^开发对象名称/}));expect(bridge.current.run).not.toHaveBeenCalled();
  });
  it('keeps initial focus in the named step when source inputs are disabled',async()=>{
    bridge.current.loading=true;await mount();expect(document.activeElement).toBe(getByRole(host,'group',{name:'基本信息'}));expect(bridge.current.run).not.toHaveBeenCalled();
  });
  it.each([[undefined,'garment','新建成衣开发案'],['fabric','fabric','新建面料开发案']])('enters the %s create flow directly and returns to the same development tab',async(section,tab,title)=>{
    await mount(undefined,undefined,section);expect(document.body.querySelector('h1')?.textContent).toBe(title);
    await click('开发与寻样');expect(go).toHaveBeenCalledWith('development',undefined,{section:tab});
  });
  it('continues a fabric draft from its own tab and returns to that tab',async()=>{
    bridge.current.state.drafts=[{id:'draft-f',values:{domain:'fabric',initiator:'internal',requester:'面料组',name:'面料草稿',customer:'',style:'',season:'AW27',category:'',fabric:'',color:'',target:'',factories:[],due:'',kind:'new',goal:'',sizeBase:'',collaborators:[],sampleQuantity:2},fileIds:[],updatedAt:'2026-10-13T00:00:00Z'}];
    await mount('draft-f',undefined,'fabric');expect(document.body.querySelector('h1')?.textContent).toBe('继续开发草稿');
    await click('开发与寻样');expect(go).toHaveBeenCalledWith('development',undefined,{section:'fabric'});go.mockClear();
    await click('存为草稿');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.saveDraft',payload:expect.objectContaining({draftId:'draft-f'})}));expect(go).toHaveBeenLastCalledWith('development',undefined,{section:'fabric'});
  });
  it('returns a saved garment draft to the 成衣开发 tab',async()=>{
    bridge.current.state.drafts=[{id:'draft-a',values:savedValues(),fileIds:[],updatedAt:'2026-10-13T00:00:00Z'}];
    await mount('draft-a');await click('存为草稿');expect(go).toHaveBeenLastCalledWith('development',undefined,{section:'garment'});
  });
  it('collects every original field, uploads real files, and navigates by the returned entity IDs',async()=>{
    await mount();await fill('开发对象名称','新款外套');await fill('客户款号','STYLE-NEW');await pickType();await click('下一步');
    await fill('面料','纯羊毛');await fill('颜色','雾蓝');await fill('目标 FOB 单价','64.50');await fill('尺码基准','L');await fill('开发目标','验证肩线');await click('下一步');
    await act(async()=>host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());await fill('目标日期','2026-10-30');await fill('协作人','顾言、沈禾');await fill('首样数量','3');await click('下一步');
    const file=new File(['real content'],'tech-pack.pdf',{type:'application/pdf'});const stored={id:'file-1',name:file.name,mimeType:file.type,size:file.size,storageKey:'stored/file-1',createdAt:'2026-10-13T00:00:00Z'};
    bridge.current.uploadFile.mockImplementation(async()=>{bridge.current.state.files.push(stored);return stored;});
    await act(async()=>{const input=host.querySelector<HTMLInputElement>('input[type="file"]')!;Object.defineProperty(input,'files',{configurable:true,value:[file]});input.dispatchEvent(new Event('change',{bubbles:true}));});
    expect(bridge.current.uploadFile).toHaveBeenCalledWith(file);expect(host.textContent).toContain(file.name);await click('下一步');expect(host.textContent).toContain('3 件 / 工厂');await click('创建开发案');
    expect(bridge.current.run).toHaveBeenCalledWith({type:'development.submit',payload:{draftId:undefined,values:expect.objectContaining({name:'新款外套',fabric:'纯羊毛',color:'雾蓝',target:'64.50',sizeBase:'L',collaborators:['顾言','沈禾'],sampleQuantity:3,goal:'验证肩线',factories:['actual-factory']}),fileIds:['file-1']}});
    expect(go).toHaveBeenCalledWith('development/detail','new-dev-id',{versionId:'new-version-id'});
  });
  it('creates an internal case without a customer, with the internal requester and not charged',async()=>{
    bridge.current.state.platform={employees:[{id:'emp-gu',name:'顾言',active:true}]};
    await mount();await pickType('内部需求');expect(host.textContent).not.toContain('客户要求类型');await fill('开发对象名称','内部面料替代款');await fill('客户款号','INT-1');await click('下一步');
    expect(host.textContent).toContain('请填写内部需求方');await fill('内部需求方','顾言');await click('下一步');
    await fill('面料','待寻样');await click('下一步');
    await act(async()=>host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());await fill('目标日期','2026-10-30');await fill('首样数量','1');await click('下一步');await click('下一步');
    expect(host.textContent).toContain('内部需求');await click('创建开发案');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.submit',payload:expect.objectContaining({values:expect.objectContaining({initiator:'internal',customer:'',requester:'顾言',requesterId:'emp-gu',charged:false})})}));
  });
  it('restores a saved server draft and keeps it editable after a failed save',async()=>{
    bridge.current.state.drafts=[{id:'draft-a',values:savedValues(),fileIds:[],updatedAt:'2026-10-13T00:00:00Z'}];bridge.current.run.mockRejectedValueOnce(new Error('server refused save'));
    await mount('draft-a');expect((host.querySelector('input') as HTMLInputElement).value).toBe('新款大衣');await click('存为草稿');
    expect(host.textContent).toContain('server refused save');expect(go).not.toHaveBeenCalled();expect(bridge.current.run.mock.calls[0][0].payload.draftId).toBe('draft-a');expect((host.querySelector('input') as HTMLInputElement).value).toBe('新款大衣');
  });
  it('downloads an uploaded attachment and persists unlinking it from an existing draft',async()=>{
    const file={id:'file-a',name:'draft-spec.pdf',mimeType:'application/pdf',size:20,storageKey:'draft/a',createdAt:'2026-10-13T00:00:00Z'};
    bridge.current.state.files=[file];bridge.current.state.drafts=[{id:'draft-a',values:savedValues(),fileIds:[file.id],updatedAt:'2026-10-13T00:00:00Z'}];
    await mount('draft-a');await act(async()=>[...host.querySelectorAll('button')].find(button=>button.textContent?.endsWith('附件'))!.click());await click('下载');expect(bridge.current.downloadFile).toHaveBeenCalledWith(file);await click('移除');
    expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.saveDraft',payload:expect.objectContaining({draftId:'draft-a',fileIds:[]})}));expect(host.textContent).not.toContain(file.name);
  });
  it('uses the recovered submit receipt instead of issuing another create command',async()=>{
    bridge.current.pending={kind:'command',command:{type:'development.submit'}};bridge.current.recover=vi.fn(async()=>({requestId:'original',revision:8,result:{devId:'recovered-dev',versionId:'recovered-version'}}));
    await mount();await click('核对原操作结果');expect(bridge.current.run).not.toHaveBeenCalled();expect(go).toHaveBeenCalledWith('development/detail','recovered-dev',{versionId:'recovered-version'});
  });
});

describe('five-step development form validation',()=>{
  it('requires source identity before proceeding and accepts a complete form',()=>{
    expect(firstInvalidDevelopmentStep(values())).toBeNull();
    expect(developmentFormErrors({...values(),name:'',customer:'',style:''},'basic')).toEqual({name:'请填写开发对象名称',customer:'请选择客户',style:'请填写客户款号'});
  });
  it('does not accept an impossible date, missing factory or fractional sample quantity',()=>{
    const errors=developmentFormErrors({...values(),due:'2026-02-31',factories:[],sampleQuantity:'2.5'},'plan');
    expect(Object.keys(errors).sort()).toEqual(['due','factories','sampleQuantity']);
    expect(firstInvalidDevelopmentStep({...values(),due:'2026-02-31'})).toBe('plan');
  });
  it('allows an optional target but rejects negative or malformed money',()=>{
    expect(developmentFormErrors({...values(),target:''},'style')).toEqual({});
    expect(developmentFormErrors({...values(),target:'-1'},'style').target).toBeTruthy();
    expect(developmentFormErrors({...values(),target:'NaN'},'style').target).toBeTruthy();
  });
});

describe('exact customer and actual factory sources',()=>{
 it('excludes service providers even when their service text mentions garment and fabric production',()=>{
  const state={market:{suppliers:[{id:'logistics',name:'浦江物流',type:'服务商',capabilities:'成衣及面料加工出口物流',status:'active'}]},devs:[],versions:[],drafts:[]} as unknown as MistState;
  expect(developmentFactoryOptions(state,[],'garment')).toEqual([]);expect(developmentFactoryOptions(state,[],'fabric')).toEqual([]);
  expect(developmentFactoryOptions(state,['logistics'],'garment')[0]).toMatchObject({id:'logistics',historical:true,unavailable:true});
 });

 it('keeps the requested second customer ID even when two customers share a display name',async()=>{bridge.current.state.customers.push({id:'customer-b',name:'Cedar & Crown'});await mount(undefined,'customer-b');const select=[...host.querySelectorAll('label')].find(l=>l.querySelector('.mist-field-label')?.textContent==='客户*')?.querySelector('select')!;expect(select.value).toBe('customer-b');await fill('开发对象名称','客户B开发');await fill('客户款号','B-1');await pickType();await click('存为草稿');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.saveDraft',payload:expect.objectContaining({values:expect.objectContaining({customer:'customer-b'})})}));});
 it('does not silently fall back to the first customer when the requested ID is missing',async()=>{await mount(undefined,'missing');expect(host.textContent).toContain('指定客户不存在');await fill('开发对象名称','开发');await fill('客户款号','S1');await click('存为草稿');expect(bridge.current.run).not.toHaveBeenCalled();expect(host.textContent).toContain('重新选择准确客户');});
 it('has no static factory options in an empty workspace',async()=>{bridge.current.state.market.suppliers=[];await mount();await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent?.endsWith('工厂与计划'))!.click());expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);expect(host.textContent).not.toContain('江南成衣');expect(host.textContent).not.toContain('远山服装');expect(host.textContent).toContain('尚无可用');});
 it('creates and selects a real supplier inside the form without losing the other fields',async()=>{bridge.current.state.market.suppliers=[];bridge.current.run.mockImplementation(async(command:any)=>{if(command.type==='market.supplier.save'){bridge.current.state.market.suppliers.push({...command.payload.input,id:'created-factory',status:'active'});return {requestId:'factory',revision:1,result:{id:'created-factory'}};}return {requestId:'draft',revision:2,result:{draftId:'draft'}};});await mount(undefined,'customer-a');await fill('开发对象名称','仍保留的开发');await fill('客户款号','KEEP-1');await pickType();await click('下一步');await fill('面料','原面料');await click('下一步');expect(getByRole(host,'button',{name:'新增工厂'}).style.alignSelf).toBe('flex-start');await click('新增工厂');await fill('供应商编码','FAC-NEW');await fill('供应商名称','用户新建成衣厂');await fill('实际制作能力','外套样衣缝制');await click('保存并选择');expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'market.supplier.save',payload:expect.objectContaining({input:expect.objectContaining({name:'用户新建成衣厂',capabilities:'外套样衣缝制'})})}));const checkbox=host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;expect(checkbox.checked).toBe(true);await click('上一步');expect((host.querySelector('input') as HTMLInputElement).value).toBe('原面料');await click('上一步');expect((host.querySelector('input') as HTMLInputElement).value).toBe('仍保留的开发');});
 it('preserves supplier form and development input when supplier creation fails',async()=>{bridge.current.state.market.suppliers=[];bridge.current.run.mockRejectedValueOnce(new Error('供应商未保存'));await mount();await fill('开发对象名称','保留标题');await fill('客户款号','KEEP');await pickType();await click('下一步');await fill('面料','羊毛');await click('下一步');await click('新增工厂');await fill('供应商编码','NEW');await fill('供应商名称','待保存工厂');await fill('实际制作能力','成衣加工');await click('保存并选择');expect(document.body.textContent).toContain('供应商未保存');expect((document.body.querySelector('[aria-label="供应商名称"]') as HTMLInputElement).value).toBe('待保存工厂');expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);});
 it('uses active garment suppliers and actual historical names, not unrelated or blocked new suppliers',()=>{const state={market:{suppliers:[{id:'s1',name:'成衣厂',type:'成衣',capabilities:'缝制',status:'active'},{id:'s2',name:'面料厂',type:'面料',capabilities:'织造',status:'active'},{id:'s3',name:'停用厂',type:'加工',capabilities:'缝制',status:'blocked'},{id:'s4',name:'历史工厂',type:'加工',capabilities:'缝制',status:'blocked'}]},versions:[{factoryId:'s4',factory:'历史工厂旧名'}],drafts:[{values:{factories:['s-removed','s3']}}]} as unknown as MistState;const options=developmentFactoryOptions(state);expect(options.map(x=>[x.id,x.name])).toEqual([['s1','成衣厂'],['s4','历史工厂'],['s-removed','供应商档案已不存在'],['s3','停用厂']]);expect(options.find(x=>x.id==='s3')?.unavailable).toBe(true);expect(options.find(x=>x.id==='s-removed')?.unavailable).toBe(true);expect(options.find(x=>x.id==='s1')).toMatchObject({historical:false,unavailable:false});});
});


describe('explicit fabric development form',()=>{
 it('creates a fabric plan with original classification, target units and decimal metre sample, not garment sizes',async()=>{
  bridge.current.state.market.suppliers.push({id:'fabric-factory',name:'真实测试面料厂',type:'面料工厂',capabilities:'织造染整',status:'active'});
  await mount(undefined,'customer-a','fabric');await fill('开发对象名称','面料测试斜纹');await fill('面料分类','原始斜纹分类');await pickType();await click('下一步');
  expect(host.textContent).not.toContain('尺码基准');expect(host.textContent).not.toContain('USD / 件');
  await fill('目标成分','羊毛:60\n涤纶:40');await fill('目标克重','250');await fill('克重原单位','g/m²');await fill('目标幅宽','150');await fill('幅宽原单位','cm');await fill('目标单价','2.50');await fill('目标价币种','EUR');await fill('计价单位','码');await click('下一步');
  expect(host.textContent).not.toContain('江南成衣');await act(async()=>host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());await fill('首样数量','1.25');await fill('目标日期','2026-11-01');await click('下一步');await click('下一步');
  expect(host.textContent).toContain('1.25 米 / 工厂');expect(host.textContent).toContain('2.50 EUR / 码');await click('创建开发案');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.submit',payload:expect.objectContaining({values:expect.objectContaining({domain:'fabric',category:'原始斜纹分类',style:'',sizeBase:'',sampleForm:'米样',sampleUnit:'米',sampleQuantity:1.25,targetCurrency:'EUR',targetUnit:'码',factories:['fabric-factory'],fabricRequirements:expect.objectContaining({weightValue:'250',weightUnit:'g/m²'})})})}));
 });
 it('creates a staged fabric plan whose chain decides the factories and the output mill',async()=>{
  bridge.current.state.market.suppliers.push({id:'weaver',name:'吴江织造',type:'织造',capabilities:'梭织',status:'active'},{id:'dyer',name:'盛泽染整',type:'染整',capabilities:'匹染',status:'active'});
  await mount(undefined,'customer-a','fabric');await fill('开发对象名称','棉弹斜纹拉毛');await fill('面料分类','梭织');await pickType();await click('下一步');await click('下一步');
  const radio=(title:string)=>[...host.querySelectorAll('[role="radio"]')].find(item=>item.textContent?.startsWith(title)) as HTMLElement;
  await act(async()=>radio('分段委外').click());
  const pick=async(name:string,value:string)=>{const select=host.querySelector(`select[aria-label="${name}"]`) as HTMLSelectElement;expect(select,name).toBeTruthy();await act(async()=>{select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));});return select;};
  await pick('第 1 道工厂','weaver');await pick('第 2 道工厂','dyer');
  expect((host.querySelector('select[aria-label="第 1 道工序"]') as HTMLSelectElement).value).toBe('织造');
  expect((host.querySelector('select[aria-label="第 2 道工序"]') as HTMLSelectElement).value).toBe('染整');
  await fill('首样数量','3');await fill('目标日期','2026-11-01');await click('下一步');await click('下一步');
  expect(host.textContent).toContain('吴江织造（织造） → 盛泽染整（染整 · 出样）');await click('创建开发案');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({type:'development.submit',payload:expect.objectContaining({values:expect.objectContaining({factories:['weaver','dyer'],stages:[{factoryId:'weaver',process:'织造'},{factoryId:'dyer',process:'染整'}]})})}));
 });
 it('blocks a staged plan with a missing mill or a weaving output stage',()=>{
  const base={...values(),domain:'fabric' as const,sampleForm:'米样',sampleUnit:'米'};
  expect(developmentFormErrors({...base,stages:[{factoryId:'a',process:'织造'},{factoryId:'',process:'染整'}]} as any,'plan').factories).toBe('请为每道工序选择工厂');
  expect(developmentFormErrors({...base,stages:[{factoryId:'a',process:'染整'},{factoryId:'b',process:'织造'}]} as any,'plan').factories).toContain('不能是织造');
 });
 it('preserves fabric draft domain and requirements even when re-entering without a route selector',async()=>{
  const fv={...savedValues(),domain:'fabric',category:'原始分类',sampleForm:'色样',sampleUnit:'份',fabricRequirements:{composition:'待工厂分析',weightValue:'',weightUnit:'',widthValue:'',widthUnit:'',yarn:'待工厂分析',weave:'平纹',usage:'',handle:'',finish:'',performance:''}};
  bridge.current.state.drafts=[{id:'fabric-draft',values:fv,fileIds:[]}];await mount('fabric-draft');expect(host.textContent).toContain('面料开发');await click('下一步');expect(host.textContent).toContain('面料目标与规格');expect(host.textContent).not.toContain('尺码基准');
 });
 it('does not allow invalid composition totals or mismatched quantity/unit to submit',()=>{
  const v={...values(),domain:'fabric' as const,sampleForm:'色样',sampleUnit:'份',sampleQuantity:'1.25',fabricRequirements:{composition:'羊毛:50',weightValue:'',weightUnit:'',widthValue:'',widthUnit:'',yarn:'',weave:'',usage:'',handle:'',finish:'',performance:''}};expect(developmentFormErrors(v,'style').fabricRequirements).toContain('100%');expect(developmentFormErrors(v,'plan').sampleQuantity).toContain('整数份');
 });
 it('offers only actual fabric factories and preserves same-domain historical references',()=>{
  const state={market:{suppliers:[{id:'f1',name:'织造厂',type:'面料',capabilities:'织造',status:'active'},{id:'g1',name:'成衣厂',type:'成衣',capabilities:'缝制',status:'active'},{id:'f2',name:'面料历史厂',type:'面料',capabilities:'织造',status:'blocked'},{id:'g2',name:'成衣历史厂',type:'成衣',capabilities:'缝制',status:'blocked'}]},devs:[{id:'f',values:{domain:'fabric',category:'斜纹'}},{id:'g',values:{category:'大衣'}}],versions:[{devId:'f',factoryId:'f2'},{devId:'g',factoryId:'g2'}],drafts:[]} as unknown as MistState;expect(developmentFactoryOptions(state,[],'fabric').map(f=>f.name)).toEqual(['织造厂','面料历史厂']);
 });

 it('blocks submitting a draft containing a blocked factory ID and jumps back to the plan step', async () => {
  bridge.current.state.market.suppliers.push({
   id: 'blocked-factory-id',
   name: '已停用成衣厂',
   type: '成衣加工',
   capabilities: '样衣缝制',
   status: 'blocked',
  });
  bridge.current.state.drafts = [{
   id: 'draft-blocked-fac',
   values: { ...savedValues(), customer: 'customer-a', factories: ['blocked-factory-id'] },
   fileIds: [],
   updatedAt: '2026-10-13T00:00:00Z',
  }];
  await mount('draft-blocked-fac');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.endsWith('确认提交'))!.click());
  await click('创建开发案');
  expect(bridge.current.run).not.toHaveBeenCalled();
  expect(host.textContent).toContain('已停用工厂不能用于本次开发，请选择其他工厂');
  expect(getByRole(host, 'group', { name: '工厂与计划' })).toBeTruthy();

  // 取消勾选停用工厂并改选有效工厂后允许提交
  const checkboxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  const blockedBox = checkboxes.find(box => box.checked)!;
  const activeBox = checkboxes.find(box => !box.checked)!;
  await act(async () => blockedBox.click());
  await act(async () => activeBox.click());
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.endsWith('确认提交'))!.click());
  await click('创建开发案');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({
   type: 'development.submit',
   payload: expect.objectContaining({ values: expect.objectContaining({ factories: ['actual-factory'] }) }),
  }));
 });

 it('blocks submitting a staged fabric draft whose stage chain references a blocked factory ID', async () => {
  bridge.current.state.market.suppliers.push(
   { id: 'weaver-blocked', name: '停用织造厂', type: '面料工厂', capabilities: '织造', status: 'blocked' },
   { id: 'dyer-active', name: '有效染整厂', type: '面料工厂', capabilities: '染整', status: 'active' },
  );
  bridge.current.state.drafts = [{
   id: 'draft-staged-blocked',
   values: {
    ...savedValues(),
    domain: 'fabric',
    customer: 'customer-a',
    style: '',
    category: '斜纹',
    sampleForm: '米样',
    sampleUnit: '米',
    sampleQuantity: 2,
    fabricRequirements: { composition: '待工厂分析', weightValue: '', weightUnit: '', widthValue: '', widthUnit: '', yarn: '待工厂分析', weave: '平纹', usage: '', handle: '', finish: '', performance: '' },
    factories: ['weaver-blocked', 'dyer-active'],
    stages: [{ factoryId: 'weaver-blocked', process: '织造' }, { factoryId: 'dyer-active', process: '染整' }],
   },
   fileIds: [],
   updatedAt: '2026-10-13T00:00:00Z',
  }];
  await mount('draft-staged-blocked', undefined, 'fabric');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.endsWith('确认提交'))!.click());
  await click('创建开发案');
  expect(bridge.current.run).not.toHaveBeenCalled();
  expect(host.textContent).toContain('已停用工厂不能用于本次开发，请选择其他工厂');
  expect(getByRole(host, 'group', { name: '工厂与计划' })).toBeTruthy();
 });

 it('W29: treats future-scheduled paused/blocked suppliers as active in options and allows submitting before statusFrom', async () => {
  const futureState = {
   market: {
    suppliers: [
     { id: 'future-paused', name: '未来暂停成衣厂', type: '成衣加工', capabilities: '样衣缝制', status: 'paused', statusFrom: '2099-01-01' },
     { id: 'future-blocked', name: '未来停用成衣厂', type: '成衣加工', capabilities: '样衣缝制', status: 'blocked', statusFrom: '2099-02-01' },
     { id: 'effective-paused', name: '已生效暂停厂', type: '成衣加工', capabilities: '样衣缝制', status: 'paused', statusFrom: '2026-10-13' },
    ],
   },
   devs: [],
   versions: [],
   drafts: [],
  } as unknown as MistState;
  const opts = developmentFactoryOptions(futureState, ['effective-paused'], 'garment', '2026-10-14');
  expect(opts.find(o => o.id === 'future-paused')).toMatchObject({ historical: false, unavailable: false });
  expect(opts.find(o => o.id === 'future-blocked')).toMatchObject({ historical: false, unavailable: false });
  expect(opts.find(o => o.id === 'effective-paused')).toMatchObject({ historical: true, unavailable: true });

  bridge.current.state.market.suppliers.push({
   id: 'future-paused-submit',
   name: '未来暂停工厂',
   type: '成衣加工',
   capabilities: '样衣缝制',
   status: 'paused',
   statusFrom: '2099-12-31',
  });
  bridge.current.state.drafts = [{
   id: 'draft-future-paused',
   values: { ...savedValues(), customer: 'customer-a', factories: ['future-paused-submit'] },
   fileIds: [],
   updatedAt: '2026-10-13T00:00:00Z',
  }];
  await mount('draft-future-paused');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.endsWith('确认提交'))!.click());
  await click('创建开发案');
  expect(bridge.current.run).toHaveBeenCalledWith(expect.objectContaining({
   type: 'development.submit',
   payload: expect.objectContaining({ values: expect.objectContaining({ factories: ['future-paused-submit'] }) }),
  }));
 });

 it('W31: guides zero-customer tenants to create a customer when permitted and exposes AI guide anchors', async () => {
  bridge.current.state.customers = [];
  await mount();

  expect(host.querySelector('[data-ai-guide="dev-create.customer"]')).not.toBeNull();
  expect(host.querySelector('[data-ai-guide="dev-create.save-draft"]')).not.toBeNull();
  expect(host.textContent).toContain('当前暂无可选客户');
  const createBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '去建立客户')!;
  expect(createBtn).toBeTruthy();
  await act(async () => createBtn.click());
  expect(go).toHaveBeenCalledWith('crm');

  // Without relations:write, banner remains concise without jump button
  await act(async () => root!.unmount());
  host.remove();
  bridge.canCreateCustomer = false;
  await mount();
  expect(host.textContent).toContain('当前暂无可选客户');
  expect([...host.querySelectorAll('button')].some(b => b.textContent?.trim() === '去建立客户')).toBe(false);

  // Switching to internal request clears the zero-customer banner; review step mounts dev-create.submit
  await pickType('内部需求');
  expect(host.textContent).not.toContain('当前暂无可选客户');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.endsWith('确认提交'))!.click());
  expect(host.querySelector('[data-ai-guide="dev-create.submit"]')).not.toBeNull();
 });

 it('W68-Fix-E: closes the leave-confirm dialog when 保存草稿 fails validation so form errors show immediately', async () => {
  await mountGuarded();
  await fill('开发对象名称', '临时草稿');
  await fill('开发对象名称', '');
  await click('查看库存测试入口');
  expect(getByRole(document.body, 'dialog', { name: '离开未保存的开发案？' })).toBeTruthy();
  await click('保存草稿');
  expect(bridge.current.run).not.toHaveBeenCalled();
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  expect(host.textContent).toContain('请填写开发对象名称');
  expect(go).not.toHaveBeenCalled();
  const stillDirty = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(stillDirty);
  expect(stillDirty.defaultPrevented).toBe(true);
 });

 it('W146: syncs clean revision, locks while dirty, re-syncs when reverted to original, retries locked revision on failure, and handles 0 boundary', async () => {
  bridge.current.workspace = { id: 'ws-1', revision: 5 };
  await mount();
  // Clean form syncs 5 -> 6
  bridge.current.workspace = { id: 'ws-1', revision: 6 };
  await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'development/new' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><DevCreatePage /></Nav.Provider>));
  // Edit name -> dirty -> locks at 6 even when background advances to 7
  await fill('开发对象名称', '草稿甲');
  await pickType();
  await fill('客户款号', 'S-1');
  bridge.current.workspace = { id: 'ws-1', revision: 7 };
  await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'development/new' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><DevCreatePage /></Nav.Provider>));
  bridge.current.run.mockRejectedValueOnce(new Error('conflict'));
  await click('存为草稿');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'development.saveDraft' }),
   { expectedRevision: 6 },
  );
  // Retry still sends locked 6
  bridge.current.run.mockRejectedValueOnce(new Error('conflict-2'));
  await click('存为草稿');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'development.saveDraft' }),
   { expectedRevision: 6 },
  );

  // Revert back to original saved draft snapshot -> clean -> re-syncs to 8
  const saved = { ...savedValues(), name: '原名' };
  bridge.current.state.drafts = [{ id: 'draft-sync', values: saved, fileIds: [], updatedAt: '2026-10-13T00:00:00Z' }];
  bridge.current.workspace = { id: 'ws-1', revision: 5 };
  await act(async () => root!.unmount());
  root = undefined;
  host.remove();
  await mount('draft-sync');
  await fill('开发对象名称', '临时改动');
  bridge.current.workspace = { id: 'ws-1', revision: 8 };
  await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'development/new', id: 'draft-sync' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><DevCreatePage /></Nav.Provider>));
  // Revert to original name -> clean -> syncs to 8
  await fill('开发对象名称', '原名');
  // Edit again -> locks at 8 even when background advances to 9
  await fill('开发对象名称', '最终稿');
  bridge.current.workspace = { id: 'ws-1', revision: 9 };
  await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'development/new', id: 'draft-sync' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><DevCreatePage /></Nav.Provider>));
  bridge.current.run.mockResolvedValueOnce({ requestId: 'ok', revision: 9, result: { draftId: 'draft-sync' } });
  await click('存为草稿');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'development.saveDraft' }),
   { expectedRevision: 8 },
  );

  // revision === 0 boundary on fresh workspace
  bridge.current.workspace = { id: 'ws-zero', revision: 0 };
  await act(async () => root!.unmount());
  root = undefined;
  host.remove();
  await mount();
  await fill('开发对象名称', '零版本');
  await pickType();
  await fill('客户款号', 'Z-1');
  bridge.current.run.mockResolvedValueOnce({ requestId: 'z', result: { draftId: 'dz' } });
  await click('存为草稿');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'development.saveDraft' }),
   { expectedRevision: 0 },
  );
 });

 it('W146: InlineDevelopmentFactoryDialog captures open-moment expectedRevision and retries on failure', async () => {
  bridge.current.workspace = { id: 'ws-fac', revision: 5 };
  bridge.current.state.market.suppliers = [];
  await mount();
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.endsWith('工厂与计划'))!.click());
  await click('新增工厂');
  await fill('供应商编码', 'F-LOCK');
  await fill('供应商名称', '锁测试厂');
  await fill('实际制作能力', '外套缝制');
  // Advance workspace revision while dialog is open
  bridge.current.workspace = { id: 'ws-fac', revision: 7 };
  await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'development/new' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><DevCreatePage /></Nav.Provider>));
  bridge.current.run.mockRejectedValueOnce(new Error('conflict'));
  await click('保存并选择');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'market.supplier.save' }),
   { expectedRevision: 5 },
  );
  bridge.current.run.mockResolvedValueOnce({ requestId: 'fac-ok', revision: 7, result: { id: 'fac-1' } });
  await click('保存并选择');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'market.supplier.save' }),
   { expectedRevision: 5 },
  );

  // Workspace switch closes open InlineDevelopmentFactoryDialog
  await click('新增工厂');
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  bridge.current.workspace = { id: 'ws-fac-other', revision: 2 };
  await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'development/new' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><DevCreatePage /></Nav.Provider>));
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
 });

 it('W146: removeFile advances revision without self-conflict and older receipt never rolls back external advance', async () => {
  const file = { id: 'file-a', name: 'draft-spec.pdf', mimeType: 'application/pdf', size: 20, storageKey: 'draft/a', createdAt: '2026-10-13T00:00:00Z' };
  bridge.current.state.files = [file];
  bridge.current.state.drafts = [{ id: 'draft-r', values: savedValues(), fileIds: [file.id], updatedAt: '2026-10-13T00:00:00Z' }];
  bridge.current.workspace = { id: 'ws-rf', revision: 5 };
  await mount('draft-r');
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent?.endsWith('附件'))!.click());
  bridge.current.run.mockResolvedValueOnce({ requestId: 'rm-1', revision: 6, result: { draftId: 'draft-r' } });
  await click('移除');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'development.saveDraft', payload: expect.objectContaining({ fileIds: [] }) }),
   { expectedRevision: 5 },
  );
  // Immediately save without workspace.revision refreshing -> uses receipt revision 6 (no self-conflict!)
  let resolveOld!: (v: unknown) => void;
  bridge.current.run.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
  await click('存为草稿');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'development.saveDraft' }),
   { expectedRevision: 6 },
  );
  // External write advances workspace.revision to 12 while in-flight, then stale receipt 10 returns -> stays at 12
  bridge.current.workspace = { id: 'ws-rf', revision: 12 };
  await act(async () => root!.render(<Nav.Provider value={{ route: { view: 'development/new', id: 'draft-r' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><DevCreatePage /></Nav.Provider>));
  await act(async () => { resolveOld({ requestId: 'save-old', revision: 10, result: { draftId: 'draft-r' } }); });
  bridge.current.run.mockResolvedValueOnce({ requestId: 'save-12', revision: 13, result: { draftId: 'draft-r' } });
  await click('存为草稿');
  expect(bridge.current.run).toHaveBeenLastCalledWith(
   expect.objectContaining({ type: 'development.saveDraft' }),
   { expectedRevision: 12 },
  );
 });

 it('W152: InlineDevelopmentFactoryDialog guards dirty close/Escape, allows clean/reverted close, retains on failure, releases on save/scope-switch, and re-arms on reopen', async () => {
  bridge.current.workspace = { id: 'ws-fg', revision: 3 };
  bridge.current.state.market.suppliers = [];
  await mountGuarded();
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.endsWith('工厂与计划'))!.click());

  // 1) Clean close works immediately
  await click('新增工厂');
  await click('取消');
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();

  // 2) Dirty -> revert -> clean close
  await click('新增工厂');
  await fill('供应商编码', 'TMP');
  await fill('供应商编码', '');
  await click('取消');
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();

  // 3) Dirty -> Escape intercepted -> Escape on confirm keeps factory dialog and value
  await click('新增工厂');
  await fill('供应商编码', 'FAC-G1');
  await fill('供应商名称', '守卫测试厂');
  await fill('实际制作能力', '大衣缝制');
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(document.body.querySelector('[aria-label="供应商名称"]')).toBeTruthy();
  expect((document.body.querySelector('[aria-label="供应商名称"]') as HTMLInputElement).value).toBe('守卫测试厂');

  // 4) Failed save keeps guard active
  bridge.current.run.mockRejectedValueOnce(new Error('后端拒收'));
  await click('保存并选择');
  await click('取消');
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click('继续编辑');

  // 5) Successful save closes smoothly and releases guard
  bridge.current.run.mockResolvedValueOnce({ requestId: 'fg-ok', revision: 4, result: { id: 'fac-g1' } });
  await click('保存并选择');
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();

  // 6) Reopen re-arms guard; discarding closes dialog
  await click('新增工厂');
  await fill('供应商编码', 'FAC-G2');
  await click('取消');
  expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  await click('放弃更改离开');
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();

  // 7) Scope switch closes dirty factory dialog and releases its guard
  await click('新增工厂');
  await fill('供应商编码', 'FAC-G3');
  bridge.current.workspace = { id: 'ws-fg-other', revision: 1 };
  await act(async () => root!.render(<GuardedDevelopment />));
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  await click('查看库存测试入口');
  expect(go).toHaveBeenCalledWith('inventory');
 });

 it('W152: keeps outer DevCreatePage unsaved guard active after opening and saving/closing InlineDevelopmentFactoryDialog', async () => {
  bridge.current.workspace = { id: 'ws-nested', revision: 1 };
  bridge.current.state.market.suppliers = [];
  await mountGuarded();
  // Dirty the outer DevCreatePage form
  await fill('开发对象名称', '外层未保存开发案');
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.endsWith('工厂与计划'))!.click());

  // Open factory dialog, close clean -> outer guard still active
  await click('新增工厂');
  await click('取消');
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  await click('查看库存测试入口');
  expect(getByRole(document.body, 'dialog', { name: '离开未保存的开发案？' })).toBeTruthy();
  expect(go).not.toHaveBeenCalled();
  await click('继续编辑');

  // Open factory dialog, save a new factory -> outer guard still active
  await click('新增工厂');
  await fill('供应商编码', 'FAC-NEST');
  await fill('供应商名称', '嵌套测试厂');
  await fill('实际制作能力', '外套缝制');
  bridge.current.run.mockResolvedValueOnce({ requestId: 'nest-ok', revision: 2, result: { id: 'fac-nest' } });
  await click('保存并选择');
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  await click('查看库存测试入口');
  expect(getByRole(document.body, 'dialog', { name: '离开未保存的开发案？' })).toBeTruthy();
  expect(go).not.toHaveBeenCalled();
 });
});
