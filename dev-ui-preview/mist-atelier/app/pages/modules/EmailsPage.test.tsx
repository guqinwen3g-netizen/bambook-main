// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {MistRoot,ToastProvider} from '../../../../../components/mist';
import {createMistState,type MistState} from '../../../../../server/src/shared/mistWorkspace';
import {Nav} from '../../nav';
const store=vi.hoisted(()=>({state:null as MistState|null,workspace:undefined as {id:string;revision?:number}|undefined,loading:false,error:'',saving:false,pending:null as any,run:vi.fn(),refresh:vi.fn(),recover:vi.fn(),uploadFile:vi.fn(),downloadFile:vi.fn(),mail:vi.fn(),closeMailReview:vi.fn()}));
const session=vi.hoisted(()=>({userId:'sales' as string|null,denied:new Set<string>()}));
vi.mock('../../runtime/workspace',()=>({useMistWorkspace:()=>store}));
vi.mock('../../runtime/auth', () => { const useMistSession = ()=>({user:session.userId?{id:session.userId,displayName:'顾言'}:null,sessionKey:'s',hasPermission:(p:string)=>!session.denied.has(p),canAccessView:()=>true}); return { useMistSession, useOptionalMistSession: useMistSession }; });
import {EmailsPage,EMAIL_TEMPLATES,applyEmailTemplateBody,contactSuggestion,documentLinkSuggestions} from './EmailsPage';
import {MailReviewPanel} from './MailReviewPanel';
import {PageNavigationGuardContext,usePageNavigationController} from '../../../../../components/mist/pageNavigation';
import {ensureEnglishCatalogue,setInterfaceLanguage} from '../../../../../services/interfaceLanguage';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
let host:HTMLElement,root:Root;const go=vi.fn();let n=0;
const ctx={id:()=>'id-'+(++n),now:'2026-10-14T02:00:00Z',actorName:'顾言'} as any;
function render(id?:string){act(()=>root.render(<MistRoot><ToastProvider><Nav.Provider value={{route:{view:'emails',id},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><EmailsPage/></Nav.Provider></ToastProvider></MistRoot>));}
const button=(label:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()===label) as HTMLButtonElement|undefined;
function analysisMail() { const m=store.state!.email.messages[0];m.example=false;m.analysis={id:'analysis-1',at:ctx.now,actor:'顾言',sourceHash:'test',category:'订单往来',summary:'待确认的订单需求',fields:[{id:'field-1',field:'数量',value:'1,200 件',source:'body',quote:'双面羊毛城市大衣 1,200 件'}],warnings:[],truncated:false,attachmentCount:1};return m; }
async function click(node:HTMLElement){await act(async()=>node.click());}
beforeEach(()=>{session.userId='sales';session.denied=new Set();store.workspace={id:'ws-1'};setInterfaceLanguage('zh-CN');store.state=createMistState(ctx,'demo');store.run.mockReset();store.run.mockResolvedValue({result:{}});store.mail.mockReset();store.recover.mockReset();store.uploadFile.mockReset();store.closeMailReview.mockReset();store.pending=null;store.saving=false;store.downloadFile.mockReset();go.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{setInterfaceLanguage('zh-CN');act(()=>root.unmount());host.remove();});

it('requires explicit AI consent and does not call the model when cancelled',async()=>{
  const m=store.state!.email.messages[0];m.example=false;render(m.id);await click(button('AI 整理')!);
  expect(store.mail).not.toHaveBeenCalled();expect(document.body.textContent).toContain('附件不参与');await click(button('取消')!);expect(store.mail).not.toHaveBeenCalled();
  await click(button('AI 整理')!);await click(button('开始整理')!);expect(store.mail).toHaveBeenCalledWith({kind:'analyze',messageId:m.id,consent:true},{signal:expect.any(AbortSignal)});
});
it('displays evidence and attachment limits and only submits a human review of the opened draft',async()=>{
  const m=analysisMail();render(m.id);expect(document.body.textContent).toContain('附件未参与整理');expect(button('提交到业务对象')).toBeUndefined();
  await click(button('复核资料')!);expect(document.body.textContent).toContain('原文依据');
  m.analysis={...m.analysis!,id:'analysis-2'};render(m.id);await click(button('保存复核')!);
  expect(store.run).toHaveBeenLastCalledWith({type:'email.extraction.review',payload:{id:m.id,analysisId:'analysis-1',category:'订单往来',fields:[{id:'field-1',value:'1,200 件'}],note:''}});
});
it('shows safe model failure without manufacturing a category or formal submission',async()=>{
  const m=store.state!.email.messages[0];m.example=false;store.mail.mockRejectedValue(new Error('模型响应超时，请稍后重试'));render(m.id);await click(button('AI 整理')!);await click(button('开始整理')!);
  expect(document.body.textContent).toContain('模型响应超时');expect(button('复核资料')).toBeUndefined();expect(button('提交到业务对象')).toBeUndefined();
});

it('shows an honest empty state when no mailbox is connected',()=>{
  store.state=createMistState(ctx,'empty');render();
  expect(host.textContent).toContain('未接入任何邮箱');
  expect(button('写邮件')!.disabled).toBe(true);
  expect(button('同步')!.disabled).toBe(true);
});

it('lists inbox mail with partial sync failure and confirms a contact-based customer suggestion',async()=>{
  render('mail-ex-3');
  expect(host.textContent).toContain('部分文件夹同步失败');
  expect(host.textContent).toContain('面料到货延迟两天');
  expect(host.textContent).not.toContain('首样寄出');
  const s=store.state!,m=s.email.messages.find(row=>row.id==='mail-ex-3')!;
  expect(contactSuggestion(s,m)?.customer.id).toBe(s.customers[0].id);
  expect(host.textContent).toContain('建议关联客户');
  await click(button('确认关联')!);
  expect(store.run).toHaveBeenCalledWith({type:'email.link',payload:{id:'mail-ex-3',link:{kind:'customer',id:s.customers[0].id}}});
});

it('replies into a saved draft while sending stays blocked with the reason',async()=>{
  render('mail-ex-1');
  await click(button('回复')!);
  const send=[...document.querySelectorAll('button')].filter(b=>b.textContent?.trim()==='发送').at(-1)!;
  expect(send.disabled).toBe(true);
  expect(send.title).toContain('示例邮箱只用于演示');
  await click(button('保存草稿')!);
  const command=store.run.mock.calls.at(-1)![0];
  expect(command.type).toBe('email.draft.save');
  expect(command.payload.input).toMatchObject({accountId:'mail-personal',to:'emma.clarke@cedarcrown.example.invalid',replyToId:'mail-ex-1'});
  expect(command.payload.input.subject).toMatch(/^Re: PO 确认/);
});

it('creates a follow-up and keeps example attachments undownloadable',async()=>{
  render('mail-ex-2');
  const download=button('下载')!;expect(download.disabled).toBe(true);expect(download.title).toContain('示例附件');
  await click(button('生成跟进')!);
  const dialogButtons=[...document.querySelectorAll('button')].filter(b=>b.textContent?.trim()==='生成跟进');
  await click(dialogButtons.at(-1)!);
  expect(store.run).toHaveBeenCalledWith(expect.objectContaining({type:'email.followUp',payload:expect.objectContaining({id:'mail-ex-2',ownerId:expect.any(String)})}));
});

it('is read-only without email write permission',()=>{
  const s=store.state as any;
  if(s?.email?.messages?.[0]&&s.orders?.[0]){s.email.messages[0].body=`请核对 ${s.orders[0].code}`;}
  session.denied=new Set(['emails:write']);render('mail-ex-1');
  expect(host.textContent).toContain('只读查看');
  expect(button('写邮件')).toBeUndefined();
  expect(button('同步')).toBeUndefined();
  expect(button('回复')).toBeUndefined();
  expect(host.querySelector('[data-doc-suggestions]')).toBeNull();
  expect(button('确认关联')).toBeUndefined();
  expect(button('归档')).toBeUndefined();
});

const transport={imapHost:'mail.sylway.cloud',imapPort:993,imapSecure:true,smtpHost:'mail.sylway.cloud',smtpPort:587,smtpSecure:false,username:'sales@sylway.cloud'};
function realState(owner='sales'){
  const s=createMistState(ctx,'empty') as any;
  s.files=[{id:'file-a',name:'报价单.pdf',mimeType:'application/pdf',size:2048,storageKey:'k',createdAt:'2026-10-14T01:00:00Z'}];
  s.email.accounts=[{id:'acc-real',address:'sales@sylway.cloud',displayName:'业务邮箱',kind:'personal',ownerName:'顾言',memberNames:[],aliases:[],signature:'',connection:'connected',lastSyncAt:'2026-10-14T01:00:00Z',failedFolders:[],example:false,ownerId:owner,memberIds:[],transport,credentialSet:true,lastError:null,folders:[]}];
  s.email.messages=[{id:'mail-real-1',accountId:'acc-real',folder:'inbox',threadId:'t1',from:{name:'客户',address:'buyer@partner.test'},to:[{name:'',address:'sales@sylway.cloud'}],cc:[],subject:'询价单',body:'请报价',at:'2026-10-14T01:00:00Z',
    attachments:[{id:'att-1',name:'报价单.pdf',size:2048,contentType:'application/pdf',fileId:'file-a'},{id:'att-2',name:'超大.zip',size:60*1024*1024,contentType:'application/zip',omitted:'附件超过 50 MB，未保存内容'}],
    read:true,starred:false,important:false,category:{label:'',source:'none',detail:''},extracted:[],links:[],followUpTaskIds:[],submissions:[],example:false,remote:{folder:'INBOX',uid:7,uidValidity:1},messageId:'<m1@partner.test>'}];
  const base={requestKey:'abcdefgh12',accountId:'acc-real',from:'sales@sylway.cloud',to:'buyer@partner.test',cc:'',bcc:'',body:'正文',links:[],fileIds:[],messageId:'<s@sylway.cloud>',response:'',createdBy:'顾言',createdById:'sales',createdAt:'2026-10-14T01:00:00Z',updatedAt:'2026-10-14T01:00:00Z'};
  s.email.sends=[{...base,id:'send-unknown',subject:'结果不确定的邮件',status:'unknown',attempts:[{at:base.createdAt,actor:'顾言',outcome:'unknown',code:'SMTP_NO_REPLY',message:'连接在投递过程中中断'}]},
    {...base,id:'send-failed',requestKey:'abcdefgh13',subject:'被拒的邮件',status:'failed',response:'550 mailbox unavailable',attempts:[{at:base.createdAt,actor:'顾言',outcome:'failed',code:'SMTP_REJECTED',message:'收件服务器拒绝'}]}];
  return s as MistState;
}
function type(label:string,value:string){const el=document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:el instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;act(()=>{Object.getOwnPropertyDescriptor(proto,'value')!.set!.call(el,value);el.dispatchEvent(new Event(el instanceof HTMLSelectElement?'change':'input',{bubbles:true}));});}
it('retains a starred mailbox search while opening a listed message and closes its reader on return to the list',async()=>{
 store.state=realState();const m=store.state.email.messages[0];m.starred=true;render();const nav=(label:string)=>[...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b=>b.querySelector('.mist-mail-navlabel')?.textContent?.startsWith(label))!;
 await click(nav('业务邮箱'));await click(nav('星标'));const search=document.querySelector<HTMLInputElement>('input[placeholder="搜索邮件"]')!;act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,m.subject);search.dispatchEvent(new Event('input',{bubbles:true}));});const heading=host.querySelector('.mist-mail-listtitle')!.textContent;
 await click(host.querySelector<HTMLElement>('[data-mail-row="'+m.id+'"]')!);render(m.id);expect(host.querySelector('.mist-mail-listtitle')!.textContent).toBe(heading);expect(search.value).toBe(m.subject);expect(nav('业务邮箱').getAttribute('data-active')).toBe('true');expect(store.run).not.toHaveBeenCalled();expect(store.mail).not.toHaveBeenCalled();
 render();expect(host.querySelector('[aria-label="阅读邮件"]')?.textContent).not.toContain(m.subject);expect(host.querySelector('.mist-mail-listtitle')!.textContent).toBe(heading);expect(search.value).toBe(m.subject);
});
it('keeps the unread view when marking the picked message read removes it before the route update',async()=>{
 store.state=realState();const m=store.state.email.messages[0];m.read=false;store.run.mockImplementation(async(command)=>{if(command.type==='email.flag')m.read=true;return{result:{}};});render();const nav=[...host.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b=>b.querySelector('.mist-mail-navlabel')?.textContent==='未读')!;await click(nav);const heading=host.querySelector('.mist-mail-listtitle')!.textContent;
 await click(host.querySelector<HTMLElement>('[data-mail-row="'+m.id+'"]')!);render(m.id);expect(m.read).toBe(true);expect(host.querySelector('.mist-mail-listtitle')!.textContent).toBe(heading);expect(host.querySelector('[aria-label="阅读邮件"]')?.textContent).toContain(m.subject);expect(store.run).toHaveBeenCalledTimes(1);expect(store.run).toHaveBeenCalledWith({type:'email.flag',payload:{id:m.id,flag:'read',value:true}});expect(store.mail).not.toHaveBeenCalled();
});

it('does not create a second browser-owned receive loop',async()=>{
  vi.useFakeTimers({toFake:['setTimeout','setInterval','clearTimeout','clearInterval','Date']});
  try{store.state=realState();render();await act(async()=>{await vi.advanceTimersByTimeAsync(15*60_000);});expect(store.mail).not.toHaveBeenCalled();}finally{vi.useRealTimers();}
});

it('syncs bound real mailboxes and reports connection state',async()=>{
  store.state=realState();store.mail.mockResolvedValue({sync:{remaining:0,failedFolders:[],error:null}});render();
  expect(host.textContent).toContain('已连接 · 同步于');
  await click(button('同步')!);
  expect(store.mail).toHaveBeenCalledWith({kind:'sync',accountId:'acc-real'});
});

it('sends with one stable request key, keeps the compose open on network failure and routes an uncertain result to the outbox',async()=>{
  store.state=realState();render();
  await click(button('写邮件')!);
  type('收件人','buyer@partner.test');type('主题','报价');
  store.mail.mockRejectedValueOnce(new Error('网络中断，请重试'));
  const send=async()=>{await click([...document.querySelectorAll('button')].filter(b=>b.textContent?.trim()==='发送').at(-1)!);await click(button('确认发送')!);};
  await send();
  expect(host.textContent).toContain('网络中断，请重试');
  const first=store.mail.mock.calls[0][0];
  expect(first).toMatchObject({kind:'send',input:{accountId:'acc-real',to:'buyer@partner.test',subject:'报价'}});
  expect(first.requestKey).toMatch(/^[A-Za-z0-9]{8,80}$/);
  store.mail.mockResolvedValueOnce({send:{id:'send-new',status:'unknown',message:'连接中断'}});
  await send();
  expect(store.mail.mock.calls[1][0].requestKey).toBe(first.requestKey);
  expect(document.body.textContent).toContain('发送结果不确定');
  expect(document.body.textContent).toContain('系统不会自动重发');
});

it('confirms recipients and attachments before sending; cancelling sends nothing and keeps the compose',async()=>{
  store.state=realState();render();
  await click(button('写邮件')!);
  type('收件人','buyer@partner.test；Second@Partner.test third@partner.test');type('主题','报价');
  await click([...document.querySelectorAll('button')].filter(b=>b.textContent?.trim()==='发送').at(-1)!);
  const dialog=[...document.querySelectorAll('[role="dialog"]')].at(-1)!;
  expect(dialog.textContent).toContain('确认发送');expect(dialog.textContent).toContain('业务邮箱 · sales@sylway.cloud');
  expect(dialog.textContent).toContain('收件人（3）');expect(dialog.textContent).toContain('buyer@partner.test、second@partner.test、third@partner.test');
  expect(dialog.textContent).toContain('附件（0）');
  await click([...dialog.querySelectorAll('button')].find(b=>b.textContent?.trim()==='取消')!);
  expect(store.mail).not.toHaveBeenCalled();expect(button('确认发送')).toBeUndefined();
  expect((document.querySelector('[aria-label="收件人"]') as HTMLInputElement).value).toBe('buyer@partner.test；Second@Partner.test third@partner.test');
});

it('sending a draft is one stable intent; an unresolved earlier send is reopened instead of delivered again',async()=>{
  const s=realState() as any;
  s.email.drafts=[{id:'draft-1',accountId:'acc-real',from:'sales@sylway.cloud',to:'buyer@partner.test',cc:'',bcc:'',subject:'草稿报价',body:'见附件',template:'',links:[],fileIds:['file-a'],createdAt:'2026-10-14T01:00:00Z',updatedAt:'2026-10-14T01:30:00Z',updatedBy:'顾言'}];
  store.state=s;store.mail.mockResolvedValue({send:{id:'send-unknown',status:'unknown',replayed:true,recovered:true}});render('draft-1');
  await click(button('发送')!);
  expect(document.body.textContent).toContain('报价单.pdf（2 KB）');
  await click(button('确认发送')!);
  const key=store.mail.mock.calls[0][0].requestKey;
  expect(store.mail.mock.calls[0][0]).toMatchObject({kind:'send',draftId:'draft-1'});expect(key).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
  expect(document.body.textContent).toContain('已有发送记录，未重复投递');
  expect(host.textContent).toContain('结果不确定的邮件');expect(button('核对是否已发出')).toBeDefined();
  // 重开后再发送同一草稿：仍是同一请求编号
  act(()=>root.unmount());root=createRoot(host);render('draft-1');
  await click(button('发送')!);await click(button('确认发送')!);
  expect(store.mail.mock.calls[1][0].requestKey).toBe(key);
});

it('searches attachment names, including omitted attachments, and hides superseded failed sends',async()=>{
  const s=realState() as any;s.email.sends[1].supersededById='send-unknown';
  store.state=s;render();
  const search=document.querySelector('input[placeholder="搜索邮件"]') as HTMLInputElement;
  act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'超大.zip');search.dispatchEvent(new Event('input',{bubbles:true}));});
  expect(host.textContent).toContain('询价单');
  act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'不存在的附件');search.dispatchEvent(new Event('input',{bubbles:true}));});
  expect(host.querySelector('[role="listbox"]')?.textContent||'').not.toContain('询价单');
  act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(search,'');search.dispatchEvent(new Event('input',{bubbles:true}));});
  await click([...document.querySelectorAll('button')].find(b=>b.textContent?.includes('待发送'))!);
  expect(host.textContent).toContain('结果不确定的邮件');expect(host.textContent).not.toContain('被拒的邮件');
});

it('explains a copy found only in Sent: no recipient is confirmed',async()=>{
  store.state=realState();store.mail.mockResolvedValue({send:{id:'send-unknown',status:'unknown',found:true,foundIn:['sent'],confirmed:false}});render('send-unknown');
  await click(button('核对是否已发出')!);
  expect(document.body.textContent).toContain('只在已发送 / 归档中找到副本');expect(document.body.textContent).toContain('不能证明任何收件人已收到');
});

it('never blindly resends an uncertain send: verify first, resend only after explicit confirmation',async()=>{
  store.state=realState();store.mail.mockResolvedValue({send:{id:'send-unknown',status:'unknown'}});render('send-unknown');
  expect(host.textContent).toContain('不会自动重发');
  expect(button('重发')).toBeUndefined();
  await click(button('核对是否已发出')!);
  expect(store.mail).toHaveBeenLastCalledWith({kind:'verify',sendId:'send-unknown'});
  await click(button('确认未送达后重发')!);
  expect(store.mail).toHaveBeenCalledTimes(1);
  await click(button('确认未送达，重新发送')!);
  expect(store.mail).toHaveBeenLastCalledWith({kind:'retry',sendId:'send-unknown',confirmUnknown:true});
});

it('retries a definite failure and shows the server reply',async()=>{
  store.state=realState();store.mail.mockResolvedValue({send:{id:'send-failed',status:'sent'}});render('send-failed');
  expect(host.textContent).toContain('550 mailbox unavailable');
  await click(button('重发')!);
  expect(store.mail).toHaveBeenLastCalledWith({kind:'retry',sendId:'send-failed'});
});

it('partial acceptance is shown per recipient; resend targets only unaccepted recipients and the sent copy says so',async()=>{
  const s=realState() as any;
  const rec={requestKey:'abcdefgh14',accountId:'acc-real',from:'sales@sylway.cloud',to:'buyer@partner.test, bounce@partner.test',cc:'',bcc:'',body:'正文',links:[],fileIds:[],messageId:'<p@sylway.cloud>',response:'250 queued',createdBy:'顾言',createdById:'sales',createdAt:'2026-10-14T01:00:00Z',updatedAt:'2026-10-14T01:00:00Z',
    id:'send-partial',subject:'部分被拒的邮件',status:'partial',sentMessageId:'mail-sent-p',
    recipients:[{address:'buyer@partner.test',role:'to',status:'accepted',reply:'250 queued',at:'2026-10-14T01:00:00Z'},{address:'bounce@partner.test',role:'to',status:'rejected',reply:'550 5.1.1 <bounce@partner.test>: User unknown',at:'2026-10-14T01:00:00Z'}],
    attempts:[{at:'2026-10-14T01:00:00Z',actor:'顾言',outcome:'claimed',code:'SEND_STARTED',message:'已登记，开始投递'},{at:'2026-10-14T01:00:00Z',actor:'顾言',outcome:'partial',code:'SMTP_PARTIAL',message:'发信服务器只接收了部分收件人；被拒：bounce@partner.test'}]};
  s.email.sends=[rec];
  s.email.messages.push({...s.email.messages[0],id:'mail-sent-p',folder:'sent',subject:'部分被拒的邮件',from:{name:'业务邮箱',address:'sales@sylway.cloud'},to:[{name:'',address:'buyer@partner.test'},{name:'',address:'bounce@partner.test'}],attachments:[],remote:undefined,messageId:'<p@sylway.cloud>',sendId:'send-partial'});
  store.state=s;store.mail.mockResolvedValue({send:{id:'send-partial',status:'partial',recipients:[{address:'buyer@partner.test',status:'accepted'},{address:'bounce@partner.test',status:'rejected'}]}});render('send-partial');
  expect(host.textContent).toContain('部分收件人未被接收');
  expect(host.textContent).toContain('550 5.1.1 <bounce@partner.test>: User unknown');
  expect(document.querySelector('[data-recipient="buyer@partner.test"]')!.textContent).toContain('服务器已接受');
  expect(document.querySelector('[data-recipient="bounce@partner.test"]')!.textContent).toContain('被拒收');
  expect(button('重发')).toBeUndefined();
  await click(button('仅重发未接收的收件人')!);
  expect(store.mail).toHaveBeenLastCalledWith({kind:'retry',sendId:'send-partial'});
  expect(document.body.textContent).toContain('以下收件人未被接收：bounce@partner.test');
  render('mail-sent-p');
  expect(host.textContent).toContain('发件服务器已接受：buyer@partner.test；未接收或无法确认：bounce@partner.test（被拒收）');
  expect(host.textContent).not.toContain('已接受全部收件人');
});

it('downloads synced attachments and explains omitted ones; forwarding carries the stored attachment',async()=>{
  store.state=realState();render('mail-real-1');
  const downloads=[...document.querySelectorAll('button')].filter(b=>b.textContent?.trim()==='下载') as HTMLButtonElement[];
  expect(downloads[0].disabled).toBe(false);expect(downloads[1].disabled).toBe(true);
  expect(host.textContent).toContain('附件超过 50 MB');
  await click(downloads[0]);
  expect(store.downloadFile).toHaveBeenCalledWith(expect.objectContaining({id:'file-a'}));
  await click(button('转发')!);
  store.mail.mockResolvedValue({send:{id:'s2',status:'sent'}});type('收件人','colleague@partner.test');
  await click([...document.querySelectorAll('button')].filter(b=>b.textContent?.trim()==='发送').at(-1)!);
  // 确认弹窗列出转发携带的附件名称与大小
  expect(document.body.textContent).toContain('附件（1）');expect(document.body.textContent).toContain('报价单.pdf（2 KB）');
  await click(button('确认发送')!);
  expect(store.mail.mock.calls.at(-1)![0]).toMatchObject({kind:'send',forwardOfId:'mail-real-1',input:{fileIds:['file-a']}});
  expect(store.mail.mock.calls.at(-1)![0].input.replyToId).toBeUndefined();
});

it('connects a mailbox: saves settings without the password, then binds the credential separately',async()=>{
  store.state=createMistState(ctx,'empty');store.run.mockResolvedValue({result:{id:'acc-new'}});store.mail.mockResolvedValue({});render();
  await click(button('打开邮箱账号')!);
  await click(button('接入邮箱')!);
  await click(button('其他邮箱')!);
  type('邮箱地址','sales@sylway.cloud');type('显示名称','业务邮箱');type('IMAP 服务器','mail.sylway.cloud');type('SMTP 服务器','mail.sylway.cloud');type('密码或授权码','s3cret-value');
  await click(button('保存并验证登录')!);
  const command=store.run.mock.calls.at(-1)![0];
  expect(command).toMatchObject({type:'email.account.save',payload:{input:{address:'sales@sylway.cloud',kind:'personal',transport:{imapHost:'mail.sylway.cloud',imapPort:993,smtpPort:587,username:'sales@sylway.cloud'}}}});
  expect(JSON.stringify(command)).not.toContain('s3cret-value');
  expect(store.mail).toHaveBeenCalledWith({kind:'bind',accountId:'acc-new',password:'s3cret-value'});
});

it('only the connecting user can change a mailbox; examples cannot send',()=>{
  store.state=realState('other-user');render();
  act(()=>button('邮箱账号')!.click());
  expect(document.body.textContent).toContain('只有接入人可以修改设置或凭据');
  expect(button('绑定凭据')).toBeUndefined();expect(button('修改设置')).toBeUndefined();
});

const mailPending=(requestKey:string,input:Record<string,unknown>,extra:Record<string,unknown>={})=>({workspaceId:'w',requestId:requestKey,expectedRevision:0,kind:'mail-send',mail:{requestKey,input,...extra}});
it('a reply whose receipt was lost stays open, blocks other mail work and is checked with the original request instead of resent',async()=>{
  store.state=realState();render('mail-real-1');
  await click(button('回复')!);
  store.mail.mockRejectedValueOnce(new Error('连接断开；发送结果尚未确认，请核对原请求'));
  await click([...document.querySelectorAll('button')].filter(b=>b.textContent?.trim()==='发送').at(-1)!);await click(button('确认发送')!);
  const sent=store.mail.mock.calls[0][0];expect(sent.input.replyToId).toBe('mail-real-1');
  expect(host.textContent).toContain('发送结果尚未确认');
  // 运行时已把原意图存本机：页面显示专门的核对横幅，写信内容仍在
  store.pending=mailPending(sent.requestKey,sent.input);render('mail-real-1');
  expect(host.textContent).toContain(`上次发送「${sent.input.subject}」未收到服务器回执`);expect(host.textContent).toContain('收件人：buyer@partner.test');
  expect(document.querySelector('[aria-label="收件人"]')).not.toBeNull();
  expect(button('写邮件')!.disabled).toBe(true);
  store.recover.mockImplementation(async()=>{store.pending=null;return {requestId:sent.requestKey,revision:1,result:{send:{id:'send-new',status:'sent',replayed:true}}};});
  await click(button('核对发送结果')!);render('mail-real-1');
  expect(store.recover).toHaveBeenCalledTimes(1);expect(store.mail).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('该邮件此前已发送，未重复投递');
  expect(button('核对发送结果')).toBeUndefined();expect(document.querySelector('[aria-label="收件人"]')).toBeNull();
});

it('a restored draft or forward intent reports an uncertain recovered result and keeps a failed check visible',async()=>{
  const s=realState() as any;s.email.sends.push({...s.email.sends[0],id:'send-new',requestKey:'draft-d1-1',subject:'草稿报价',status:'unknown'});store.state=s;
  store.pending=mailPending('draft-d1-1',{accountId:'acc-real',to:'buyer@partner.test',cc:'boss@partner.test',subject:'草稿报价'},{draftId:'d1'});render();
  expect(host.textContent).toContain('上次发送「草稿报价」未收到服务器回执');expect(host.textContent).toContain('buyer@partner.test；boss@partner.test');
  store.recover.mockRejectedValueOnce(new Error('网络仍不可用；发送结果尚未确认，请稍后再核对'));
  await click(button('核对发送结果')!);
  expect(host.textContent).toContain('网络仍不可用');expect(button('核对发送结果')).toBeDefined();
  store.recover.mockImplementation(async()=>{store.pending=null;return {requestId:'draft-d1-1',revision:1,result:{send:{id:'send-new',status:'unknown',message:'连接在投递过程中中断'}}};});
  await click(button('核对发送结果')!);render();
  expect(document.body.textContent).toContain('发送结果不确定');expect(document.body.textContent).toContain('系统不会自动重发');
  expect(host.textContent).toContain('草稿报价');
});

it('a send intent held for manual review never offers verification or resend; closing only clears the local record',async()=>{
  const s=realState() as any;store.state=s;
  store.pending=mailPending('intent-b-0001',{accountId:'acc-real',to:'buyer@partner.test',subject:'草稿报价'});
  store.pending.mail.review='发送回执与原请求不符：该回执已被其他发送意图认领；不算已发送，也不会重发，已停在待人工核对';render();
  expect(host.textContent).toContain('发送「草稿报价」待人工核对');expect(host.textContent).toContain('已被其他发送意图认领');
  expect(button('核对发送结果')).toBeUndefined();
  store.closeMailReview.mockImplementation(async()=>{store.pending=null;});
  await click(button('已人工核对，关闭记录')!);render();
  expect(store.closeMailReview).toHaveBeenCalledTimes(1);expect(store.recover).not.toHaveBeenCalled();expect(store.mail).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('未发送任何邮件');expect(host.textContent).not.toContain('发送「草稿报价」待人工核对');expect(button('已人工核对，关闭记录')).toBeUndefined();
});

it('a server-confirmed recovered result for a lost intent says nothing was resent and opens the original record',async()=>{
  const s=realState() as any;s.email.sends.push({...s.email.sends[0],id:'send-a',requestKey:'intent-a-0001',aliasKeys:['intent-b-0001'],subject:'草稿报价',status:'sent'});store.state=s;
  store.pending=mailPending('intent-b-0001',{accountId:'acc-real',to:'buyer@partner.test',subject:'草稿报价'});render();
  store.recover.mockImplementation(async()=>{store.pending=null;return {requestId:'intent-b-0001',revision:1,result:{send:{id:'send-a',status:'sent',replayed:true,recovered:true,recoveredFor:'intent-b-0001'}}};});
  await click(button('核对发送结果')!);render();
  expect(document.body.textContent).toContain('已有发送记录，未重复投递');expect(host.textContent).not.toContain('待人工核对');
  expect(store.mail).not.toHaveBeenCalled();expect(store.recover).toHaveBeenCalledTimes(1);
});

it('auto-detects Gmail and supports one-click Alibaba Mail setup without exposing raw IMAP/SMTP fields',async()=>{
  store.state=realState();store.state.email.accounts=[];store.run.mockResolvedValue({result:{id:'acc-preset'}});store.mail.mockResolvedValue({ok:true});render();
  await click(button('邮箱账号')!);
  await click(button('接入邮箱')!);
  expect(document.body.querySelector('[aria-label="IMAP 服务器"]')).toBeNull();
  type('邮箱地址','demo.sender@gmail.com');type('密码或授权码','abcd efgh ijkl mnop');
  await click(button('保存并验证登录')!);
  expect(store.run.mock.calls[0][0]).toMatchObject({type:'email.account.save',payload:{input:{address:'demo.sender@gmail.com',displayName:'demo.sender',transport:{imapHost:'imap.gmail.com',imapPort:993,imapSecure:true,smtpHost:'smtp.gmail.com',smtpPort:465,smtpSecure:true,username:'demo.sender@gmail.com'}}}});
  expect(store.mail).toHaveBeenCalledWith({kind:'bind',accountId:'acc-preset',password:'abcd efgh ijkl mnop'});
});

it('excludes removed accounts from defaultAccount and compose senders, and continues syncing other accounts when one fails',async()=>{
  const s=realState() as any;
  s.email.accounts=[
    {...s.email.accounts[0],id:'acc-removed',address:'old@sylway.cloud',displayName:'已移除邮箱',removed:{at:'2026-10-14T00:00:00Z',actor:'顾言',reason:'停用'}},
    {...s.email.accounts[0],id:'acc-1',address:'one@sylway.cloud',displayName:'邮箱一',credentialSet:true,connection:'connected'},
    {...s.email.accounts[0],id:'acc-2',address:'two@sylway.cloud',displayName:'邮箱二',credentialSet:true,connection:'connected'},
  ];
  store.state=s;
  store.mail.mockRejectedValueOnce(new Error('连接超时')).mockResolvedValueOnce({sync:{remaining:0,failedFolders:[],error:null}});
  render();
  await click(button('同步')!);
  expect(store.mail).toHaveBeenCalledTimes(2);
  expect(store.mail).toHaveBeenNthCalledWith(1,{kind:'sync',accountId:'acc-1'});
  expect(store.mail).toHaveBeenNthCalledWith(2,{kind:'sync',accountId:'acc-2'});
  expect(host.textContent).toContain('部分邮箱未完成同步');
  expect(host.textContent).toContain('邮箱一：连接超时');
  await click(button('写邮件')!);
  const senderSelect=document.querySelector('[aria-label="发件人"]') as HTMLSelectElement;
  expect([...senderSelect.options].map(o=>o.textContent)).not.toContain('已移除邮箱 <old@sylway.cloud>');
  expect(senderSelect.value).toContain('acc-1');
});

it('shows remoteQueued feedback on bulk actions, matches sent-mail recipients and suggests SO/QT/DV/CG document links',async()=>{
  const s=createMistState(ctx,'demo') as any;
  const order=s.orders[0],quote=s.market.quotations[0],dev=s.devs[0],po=s.fulfillment.purchases[0];
  const buyerEmail=s.contacts.find((c:any)=>c.email)?.email||'emma.clarke@cedarcrown.example.invalid';
  s.email.messages.unshift({
    id:'mail-sent-suggest',accountId:'mail-personal',folder:'sent',threadId:'t-s',
    from:{name:'顾言',address:'gu.yan@bambook.example.invalid'},
    to:[{name:'Buyer',address:buyerEmail}],cc:[],
    subject:`跟进 ${order.code} 与 ${quote.code}`,
    body:`同步 ${dev.code} 及采购 ${po.code} 进展`,
    at:'2026-10-14T03:00:00Z',attachments:[],read:true,starred:false,important:false,
    category:{label:'',source:'none',detail:''},extracted:[],links:[],followUpTaskIds:[],submissions:[],example:false,
  });
  store.state=s;
  const sentMsg=s.email.messages[0];
  expect(contactSuggestion(s,sentMsg)?.address).toBe(buyerEmail.toLowerCase());
  const docSugs=documentLinkSuggestions(s,sentMsg);
  expect(docSugs.map(d=>d.kind)).toEqual(expect.arrayContaining(['order','quotation','development','purchase']));
  render('mail-sent-suggest');
  await click(button(`关联 订单 ${order.code}`)!);
  expect(store.run).toHaveBeenCalledWith({type:'email.link',payload:{id:'mail-sent-suggest',link:{kind:'order',id:order.id}}});
  // Bulk action toast shows 待同步原邮箱 when remoteQueued is true
  store.run.mockResolvedValueOnce({result:{applied:1,remoteQueued:true}});
  render();
  await click(button('多选')!);
  const checkbox=host.querySelector('[data-mail-bulk] input[type="checkbox"]') as HTMLInputElement;
  await click(checkbox);
  await click(button('归档')!);
  expect(document.body.textContent).toContain('待同步原邮箱');
});

it('lets emails:admin manage a shared mailbox owned by another member',async()=>{
  const s=realState('other-user') as any;
  s.members=[{userId:'other-user',name:'原接入人'},{userId:'sales',name:'顾言'}];
  s.email.accounts[0].kind='shared';
  s.email.accounts[0].ownerName='原接入人';
  s.email.accounts[0].memberIds=['sales'];
  store.state=s;
  render();
  await click(button('邮箱账号')!);
  expect(button('修改设置')).toBeDefined();
  expect(button('重新绑定凭据')).toBeDefined();
  expect(button('断开')).toBeDefined();
});

it('clears multi-select state when switching folders or accounts to prevent deleting hidden messages',async()=>{
  const s=realState() as any;
  s.email.accounts.push({...s.email.accounts[0],id:'acc-second',address:'second@sylway.cloud',displayName:'第二邮箱'});
  s.email.messages.push(
    {...s.email.messages[0],id:'mail-inbox-2',folder:'inbox',subject:'收件箱邮件二'},
    {...s.email.messages[0],id:'mail-sent-1',folder:'sent',subject:'已发送邮件一'},
    {...s.email.messages[0],id:'mail-acc-2',accountId:'acc-second',folder:'inbox',subject:'第二邮箱邮件'},
  );
  store.state=s;
  render();
  const nav=(label:string)=>[...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b=>b.querySelector('.mist-mail-navlabel')?.textContent?.startsWith(label))!;
  await click(button('多选')!);
  const bulkCheck=host.querySelector('[data-mail-bulk] input[type="checkbox"]') as HTMLInputElement;
  await click(bulkCheck);
  expect(host.querySelector('[data-mail-bulk]')?.textContent).toContain('已选');
  // Switching folder exits selecting mode and clears chosen ids
  await click(nav('已发送'));
  expect(host.querySelector('[data-mail-bulk]')).toBeNull();
  // Switching back to inbox and selecting again, then switching account also clears selection
  await click(nav('收件箱'));
  await click(button('多选')!);
  await click(host.querySelector('[data-mail-bulk] input[type="checkbox"]') as HTMLInputElement);
  expect(host.querySelector('[data-mail-bulk]')?.textContent).toContain('已选');
  await click(nav('第二邮箱'));
  expect(host.querySelector('[data-mail-bulk]')).toBeNull();
});

it('recognizes INV-* and DVI-* invoice codes in documentLinkSuggestions while skipping voided invoices',()=>{
  const s=createMistState(ctx,'demo') as any;
  s.invoices.push(
    {id:'inv-export',code:'INV-2026-099',orderId:s.orders[0].id,order:s.orders[0].code,customer:'海外客户',due:'2026-11-01',amount:500,open:500,currency:'USD'},
    {id:'inv-dom',code:'DVI-2026-088',orderId:s.orders[0].id,order:s.orders[0].code,customer:'内销客户',due:'2026-11-01',amount:300,open:300,currency:'CNY'},
    {id:'inv-void',code:'INV-2026-VOID',orderId:s.orders[0].id,order:s.orders[0].code,customer:'作废客户',due:'2026-11-01',amount:100,open:0,currency:'USD',voidedAt:'2026-10-12T00:00:00Z'},
  );
  const msg={...s.email.messages[0],subject:'付款确认 INV-2026-099 与 INV-2026-VOID',body:'请查收内销发票 DVI-2026-088 对应款项',links:[]};
  const sugs=documentLinkSuggestions(s,msg);
  expect(sugs.filter(x=>x.kind==='invoice').map(x=>x.code)).toEqual(['INV-2026-099','DVI-2026-088']);
});

it('exposes Wave 11 AI guide anchors, single primary action, and danger delete buttons',()=>{
  render('mail-ex-1');
  expect(host.querySelector('[data-ai-guide="emails.compose"]')).toBeTruthy();
  expect(host.querySelector('[data-ai-guide="emails.sync"]')).toBeTruthy();
  expect(host.querySelector('[data-ai-guide="emails.accounts"]')).toBeTruthy();
  expect(host.querySelector('[data-ai-guide="emails.search"]')).toBeTruthy();
  expect(button('写邮件')?.getAttribute('data-variant')).toBe('primary');
  expect(button('回复')?.getAttribute('data-variant')).toBeNull();
  expect(button('删除')?.getAttribute('data-variant')).toBe('danger');
});

it('guards ComposePane against losing unsaved draft on close/cancel/navigation and releases/restores on save and send', async () => {
  store.state = realState();
  let attemptNav: (proceed: () => void) => void = p => p();
  function GuardedMail() {
    const ctrl = usePageNavigationController();
    attemptNav = ctrl.attempt;
    return (
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'emails' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <PageNavigationGuardContext.Provider value={ctrl.register}>
              <EmailsPage />
            </PageNavigationGuardContext.Provider>
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  const typeField = (label: string, value: string) => {
    const el = document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  act(() => root.render(<GuardedMail />));

  // Clean compose closes immediately without dialog
  await click(button('写邮件')!);
  expect(document.querySelector('.mist-mail-composer')).not.toBeNull();
  await click(button('取消')!);
  expect(document.querySelector('.mist-mail-composer')).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  // Dirty compose guards close, cancel, and in-app navigation
  await click(button('写邮件')!);
  typeField('收件人', 'buyer@partner.test');
  typeField('主题', 'PO-88 确认函');
  typeField('正文', '请核对出运安排');

  await click(button('关闭')!);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);
  expect((document.querySelector('[aria-label="主题"]') as HTMLInputElement).value).toBe('PO-88 确认函');

  const navProceed = vi.fn();
  act(() => attemptNav(navProceed));
  expect(navProceed).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);

  // Failed draft save restores guard
  store.run.mockRejectedValueOnce(new Error('保存超时'));
  await click(button('保存草稿')!);
  expect(document.querySelector('.mist-mail-composer')).not.toBeNull();
  await click(button('取消')!);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);

  // Cancelling send confirm dialog keeps compose dirty & guarded
  await click(button('发送')!);
  expect(document.body.textContent).toContain('确认发送');
  await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '取消').at(-1)!);
  expect(document.querySelector('.mist-mail-composer')).not.toBeNull();

  // Failed send restores guard
  store.mail.mockRejectedValueOnce(new Error('SMTP 连接失败'));
  await click(button('发送')!);
  await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '确认发送').at(-1)!);
  expect(document.querySelector('.mist-mail-composer')).not.toBeNull();
  await click(button('关闭')!);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);

  // Successful send releases guard and closes cleanly without dialog
  store.mail.mockResolvedValueOnce({ send: { id: 'send-1', status: 'sent' } });
  await click(button('发送')!);
  await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '确认发送').at(-1)!);
  expect(document.querySelector('.mist-mail-composer')).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  // Successful draft save releases guard and closes cleanly
  await click(button('写邮件')!);
  typeField('主题', '第二封草稿');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(button('保存草稿')!);
  expect(document.querySelector('.mist-mail-composer')).toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('W24: prunes hidden selected IDs on search and category filters so email.purge and bulk actions never affect hidden messages', async () => {
  const s = realState() as any;
  const baseMsg = s.email.messages[0];
  s.email.messages = [
    { ...baseMsg, id: 'mail-trash-keep', folder: 'trash', subject: '重要客户合同附件', body: '请永久保留原件', at: '2026-10-14T02:00:00Z', category: { label: '订单往来', source: 'rule', detail: '' } },
    { ...baseMsg, id: 'mail-trash-drop', folder: 'trash', subject: '过期推广垃圾', body: '可以彻底清理', at: '2026-10-14T01:00:00Z', category: { label: '推广通知', source: 'rule', detail: '' } },
    { ...baseMsg, id: 'mail-in-a', folder: 'inbox', subject: 'Alpha 询价', body: '面料报价', at: '2026-10-14T04:00:00Z', category: { label: '订单往来', source: 'rule', detail: '' } },
    { ...baseMsg, id: 'mail-in-b', folder: 'inbox', subject: 'Beta 对账', body: '月度对账单', at: '2026-10-14T03:00:00Z', category: { label: '财务对账', source: 'rule', detail: '' } },
  ];
  store.state = s;
  render();

  const nav = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b => b.querySelector('.mist-mail-navlabel')?.textContent?.startsWith(label))!;
  const setSearch = (val: string) => {
    const search = document.querySelector<HTMLInputElement>('input[placeholder="搜索邮件"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, val);
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const bulkSelectAll = () => host.querySelector('[data-mail-bulk] input[type="checkbox"]') as HTMLInputElement;

  // 1. Trash: select 2 -> search down to 1 -> count becomes 1, select-all stays accurate, purge sends ONLY the 1 visible ID
  await click(nav('已删除'));
  await click(button('多选')!);
  await click(bulkSelectAll());
  expect(host.querySelector('[data-mail-bulk]')?.textContent).toContain('已选 2');
  expect(bulkSelectAll().checked).toBe(true);

  setSearch('过期推广');
  expect(host.querySelectorAll('[data-mail-row]').length).toBe(1);
  expect(host.querySelector('[data-mail-bulk]')?.textContent).toContain('已选 1');
  expect(bulkSelectAll().checked).toBe(true);

  await click(button('彻底删除')!);
  const purgeBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '彻底删除 1 封') as HTMLButtonElement;
  expect(purgeBtn).toBeDefined();
  await click(purgeBtn);
  expect(store.run).toHaveBeenCalledWith({ type: 'email.purge', payload: { ids: ['mail-trash-drop'] } });
  expect(store.run.mock.calls.at(-1)![0].payload.ids).not.toContain('mail-trash-keep');

  // 2. Inbox: select 1 of 2 -> search hides selected item and shows the other unselected item -> count is 0, select-all is FALSE, clearing search does NOT resurrect hidden selection
  store.run.mockClear();
  setSearch('');
  await click(nav('收件箱'));
  await click(button('多选')!);
  const rowACheck = host.querySelector('[data-mail-row="mail-in-a"] input[type="checkbox"]') as HTMLInputElement;
  await click(rowACheck);
  expect(host.querySelector('[data-mail-bulk]')?.textContent).toContain('已选 1');
  expect(bulkSelectAll().checked).toBe(false);

  setSearch('Beta');
  expect(host.querySelectorAll('[data-mail-row]').length).toBe(1);
  expect(host.querySelector('[data-mail-bulk]')?.textContent).toContain('已选 0');
  expect(bulkSelectAll().checked).toBe(false);
  expect(button('归档')!.disabled).toBe(true);
  expect(button('删除')!.disabled).toBe(true);
  expect(button('标为已读')!.disabled).toBe(true);

  // Clearing search keeps mail-in-a pruned
  setSearch('');
  expect(host.querySelector('[data-mail-bulk]')?.textContent).toContain('已选 0');
  expect((host.querySelector('[data-mail-row="mail-in-a"] input[type="checkbox"]') as HTMLInputElement).checked).toBe(false);

  // 3. Select both inbox messages -> filter by category down to 1 -> bulk archive only sends the 1 visible ID
  await click(bulkSelectAll());
  expect(host.querySelector('[data-mail-bulk]')?.textContent).toContain('已选 2');
  const categoryBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('分类'))!;
  await click(categoryBtn);
  const optionItem = [...document.querySelectorAll('[role="menuitemradio"]')].find(el => el.textContent?.trim() === '订单往来') as HTMLElement;
  await click(optionItem);
  expect(host.querySelector('[data-mail-bulk]')?.textContent).toContain('已选 1');
  await click(button('归档')!);
  expect(store.run).toHaveBeenCalledWith({ type: 'email.bulk', payload: { ids: ['mail-in-a'], action: 'archive' } });
});

it('W46 Track C: applying a template in ComposePane preserves custom user input and original email quote', async () => {
  const s = realState();
  s.email.accounts[0].signature = '顾言 · 业务部';
  store.state = s;
  render('mail-real-1');

  // Reply to mail-real-1 (body starts with default signature + ——— 原邮件 quote)
  await click(button('回复')!);
  const bodyEl = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="正文"]')!;
  const templateSelect = () => document.querySelector<HTMLSelectElement>('select[aria-label="模板"]')!;

  const initialBody = bodyEl().value;
  expect(initialBody).toContain('——— 原邮件');
  expect(initialBody).toContain('顾言 · 业务部');

  // 1) Selecting a template when body only has default signature + quote replaces cleanly
  const t1 = EMAIL_TEMPLATES[0];
  const t2 = EMAIL_TEMPLATES[1];
  type('模板', t1.value);
  expect(bodyEl().value).toContain(t1.body);
  expect(bodyEl().value).toContain('——— 原邮件');
  expect(bodyEl().value.split('--\n顾言 · 业务部').length - 1).toBe(1);

  // 2) Immediately switching to another template before editing replaces t1 cleanly without stacking
  type('模板', t2.value);
  expect(bodyEl().value).toContain(t2.body);
  expect(bodyEl().value).not.toContain(t1.body);
  expect(bodyEl().value).toContain('——— 原邮件');

  // 3) Typing custom content and then applying a template preserves both custom text and quote without duplicating signature
  const customNote = '客户您好，以下是我方最新补充说明，请查收。';
  type('正文', `${customNote}${initialBody}`);
  type('模板', t1.value);
  const merged = bodyEl().value;
  expect(merged).toContain(customNote);
  expect(merged).toContain(t1.body);
  expect(merged).toContain('——— 原邮件');
  expect(merged.indexOf(customNote)).toBeLessThan(merged.indexOf(t1.body));
  expect(merged.indexOf(t1.body)).toBeLessThan(merged.indexOf('——— 原邮件'));
  expect(merged.split('--\n顾言 · 业务部').length - 1).toBe(1);
  expect(templateSelect().value).toBe(t1.value);

  // Pure helper edge case: reply without account signature
  const noSigReply = '手写补充内容\n\n--\n\n\n——— 原邮件 ———\n发件人：buyer@partner.test';
  const mergedNoSig = applyEmailTemplateBody(noSigReply, '模板正文', '');
  expect(mergedNoSig).toBe('手写补充内容\n\n模板正文\n\n——— 原邮件 ———\n发件人：buyer@partner.test');
});

it('W68-Fix-B: disables send and save draft while attachment upload is in progress', async () => {
  store.state = realState();
  let finishUpload!: (file: { id: string; name: string }) => void;
  store.uploadFile.mockImplementation(() => new Promise(resolve => { finishUpload = resolve; }));
  render();
  await click(button('写邮件')!);
  type('收件人', 'buyer@partner.test');
  type('主题', '带附件报价');

  const sendBtn = () => [...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '发送').at(-1) as HTMLButtonElement;
  const saveBtn = () => button('保存草稿')!;
  expect(sendBtn().disabled).toBe(false);
  expect(saveBtn().disabled).toBe(false);

  const fileInput = document.querySelector('input[type="file"][aria-label="上传附件"]') as HTMLInputElement;
  const sampleFile = new File(['hello'], 'spec.pdf', { type: 'application/pdf' });
  await act(async () => {
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [sampleFile] });
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  });

  expect(sendBtn().disabled).toBe(true);
  expect(saveBtn().disabled).toBe(true);
  expect(button('上传附件')!.disabled).toBe(true);

  await act(async () => { finishUpload({ id: 'file-uploaded', name: 'spec.pdf' }); });
  expect(sendBtn().disabled).toBe(false);
  expect(saveBtn().disabled).toBe(false);
  expect(button('上传附件')!.disabled).toBe(false);
});

it('W68-Fix-B: stale saveDraft completion never closes a newly opened compose window', async () => {
  store.state = realState();
  let finishFirstSave!: (value: unknown) => void;
  store.run.mockImplementationOnce(() => new Promise(resolve => { finishFirstSave = resolve; }));
  render();

  await click(button('写邮件')!);
  type('主题', '草稿 A');
  await click(button('保存草稿')!);
  expect(store.run).toHaveBeenCalledTimes(1);

  // Close compose A and open compose B while draft A save is still pending.
  await click(button('关闭')!);
  await click(button('写邮件')!);
  type('主题', '草稿 B');

  await act(async () => { finishFirstSave({ result: { id: 'draft-a' } }); });
  expect(document.querySelector('.mist-mail-composer')).not.toBeNull();
  expect((document.querySelector('[aria-label="主题"]') as HTMLInputElement).value).toBe('草稿 B');
});

it('W68-Fix-B: AccountsDrawer validates email and ports, resets removeReason on cancel, guards unsaved edits, and enforces busyRef lock', async () => {
  const s = realState() as any;
  s.email.accounts.push({
    ...s.email.accounts[0],
    id: 'acc-unbound',
    address: 'unbound@sylway.cloud',
    displayName: '待绑定邮箱',
    credentialSet: false,
    connection: 'not_connected',
  });
  store.state = s;
  let finishSave!: (value: unknown) => void;
  store.run.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
  render();

  await click(button('邮箱账号')!);
  // 1) removeReason resets when cancelling dialog
  const removeButtons = () => [...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '移除邮箱') as HTMLButtonElement[];
  await click(removeButtons()[0]);
  type('移除原因', '停用旧账号');
  await click([...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent?.trim() === '取消')!);
  await click(removeButtons()[0]);
  expect((document.querySelector('[aria-label="移除原因"]') as HTMLInputElement).value).toBe('');
  await click([...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent?.trim() === '取消')!);

  // 2) Email and port validation (0 / '' / 65536 rejected)
  await click(button('接入邮箱')!);
  await click(button('其他邮箱')!);
  type('邮箱地址', 'bad-address');
  type('显示名称', '测试邮箱');
  type('IMAP 服务器', 'imap.test.invalid');
  type('SMTP 服务器', 'smtp.test.invalid');
  type('密码或授权码', 'pass-123');
  const saveBtn = () => button('保存并验证登录')!;
  expect(saveBtn().disabled).toBe(true);
  expect(document.body.textContent).toContain('邮箱地址格式无效');

  type('邮箱地址', 'ok@test.invalid');
  expect(saveBtn().disabled).toBe(false);

  for (const invalidPort of ['0', '', '65536']) {
    type('IMAP 端口', invalidPort);
    expect(saveBtn().disabled).toBe(true);
  }
  type('IMAP 端口', '993');
  expect(saveBtn().disabled).toBe(false);

  for (const invalidPort of ['0', '', '65536']) {
    type('SMTP 端口', invalidPort);
    expect(saveBtn().disabled).toBe(true);
  }
  type('SMTP 端口', '587');
  expect(saveBtn().disabled).toBe(false);

  // 3) useUnsavedGuard blocks cancelling dirty edit form
  await click(button('返回')!);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);

  // 4) Synchronous busyRef double-click lock & disabled inputs/close while saving
  await act(async () => {
    saveBtn().click();
    saveBtn().click();
  });
  expect(store.run).toHaveBeenCalledTimes(1);
  expect((document.querySelector('[aria-label="邮箱地址"]') as HTMLInputElement).disabled).toBe(true);
  expect(button('返回')!.disabled).toBe(true);

  store.mail.mockResolvedValueOnce({});
  await act(async () => { finishSave({ result: { id: 'acc-new' } }); });
  expect(store.mail).toHaveBeenCalledWith({ kind: 'bind', accountId: 'acc-new', password: 'pass-123' });
});

it('W68-Fix-B: scopes category dropdown options to currently filtered mailbox messages', async () => {
  const s = realState() as any;
  s.email.accounts.push({ ...s.email.accounts[0], id: 'acc-2', address: 'second@sylway.cloud', displayName: '第二邮箱' });
  s.email.messages = [
    { ...s.email.messages[0], id: 'm-1', accountId: 'acc-real', subject: 'A', category: { label: '订单往来', source: 'rule', detail: '' } },
    { ...s.email.messages[0], id: 'm-2', accountId: 'acc-2', subject: 'B', category: { label: '财务对账', source: 'rule', detail: '' } },
  ];
  store.state = s;
  render();

  const nav = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b => b.querySelector('.mist-mail-navlabel')?.textContent?.startsWith(label))!;
  await click(nav('第二邮箱'));
  const categoryBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('分类'))!;
  await click(categoryBtn);
  const options = [...document.querySelectorAll('[role="menuitemradio"]')].map(el => el.textContent?.trim());
  expect(options).toContain('财务对账');
  expect(options).not.toContain('订单往来');
});

it('W68-Fix-B: renders raw file.name untranslated in en-US locale for attachments and file picker', async () => {
  setInterfaceLanguage('en-US');
  await ensureEnglishCatalogue();
  const s = realState() as any;
  // Use a real Chinese UI catalogue key as a filename so uiText() would have turned it into "Inbox".
  s.files = [{ id: 'file-zh', name: '收件箱', mimeType: 'application/pdf', size: 2048, storageKey: 'k', createdAt: ctx.now }];
  s.email.messages[0].attachments = [{ id: 'att-zh', name: '收件箱', size: 2048, contentType: 'application/pdf', fileId: 'file-zh' }];
  store.state = s;
  render('mail-real-1');

  const attachmentEl = host.querySelector('[data-file-name="file-zh"]');
  expect(attachmentEl?.textContent).toContain('收件箱');
  expect(attachmentEl?.textContent).not.toContain('Inbox');

  await click(host.querySelector('[data-ai-guide="emails.compose"]')!);
  const pickerToggle = [...document.querySelectorAll('button')].find(b => b.hasAttribute('aria-expanded')) as HTMLButtonElement;
  await click(pickerToggle);
  const fileListText = host.querySelector('.mist-mail-files')?.textContent || '';
  expect(fileListText).toContain('收件箱');
  expect(fileListText).not.toContain('Inbox');
});

it('W68-Fix-B: MailReviewPanel enforces busyRef lock, unsaved guard, and stale generation guards across save/submit/resolve', async () => {
  const s = realState() as any;
  const order = { id: 'ord-1', code: 'SO-2026-01', customer: '测试客户' };
  s.orders = [order];
  s.tasks = [{ id: 'task-1', title: '核对', done: false, assigneeIds: ['sales'], due: '2026-10-20' }];
  const m1 = {
    ...s.email.messages[0],
    id: 'm-rev-1',
    links: [{ kind: 'order', id: 'ord-1' }],
    analysis: { id: 'an-1', at: ctx.now, actor: '顾言', sourceHash: 'h1', category: '订单往来', summary: '摘要一', fields: [{ id: 'f1', field: '数量', value: '100', source: 'body', quote: '100' }], warnings: [], truncated: false, attachmentCount: 2 },
    extractionReview: { id: 'rv-1', analysisId: 'an-1', actor: '顾言', at: ctx.now, category: '订单往来', fields: [{ id: 'f1', field: '数量', value: '100', source: 'body', quote: '100', corrected: false }], note: '' },
    extracted: [{ field: '数量', value: '100' }],
    submissions: [{ at: ctx.now, actor: '顾言', link: { kind: 'order', id: 'ord-1' }, taskId: 'task-1' }],
  };
  const m2 = {
    ...m1,
    id: 'm-rev-2',
    analysis: { ...m1.analysis, id: 'an-2', summary: '摘要二' },
    extractionReview: { ...m1.extractionReview, id: 'rv-2', analysisId: 'an-2' },
    submissions: [{ at: ctx.now, actor: '顾言', link: { kind: 'order', id: 'ord-1' }, taskId: 'task-1' }],
  };

  let finishExec!: (v: unknown) => void;
  const exec = vi.fn(() => new Promise(resolve => { finishExec = resolve; }));
  let finishAnalyze!: (v: unknown) => void;
  store.mail.mockImplementation(() => new Promise(resolve => { finishAnalyze = resolve; }));

  const paintPanel = (message: any) => act(() => root.render(
    <MistRoot><ToastProvider><Nav.Provider value={{route:{view:'emails',id:message.id},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><MailReviewPanel message={message} state={s} can locked={false} exec={exec} onOpen={vi.fn()} /></Nav.Provider></ToastProvider></MistRoot>
  ));

  // 1) Synchronous busyRef lock on analyze
  paintPanel(m1);
  await click(button('重新整理')!);
  const startBtn = button('开始整理')!;
  await act(async () => {
    startBtn.click();
    startBtn.click();
  });
  expect(store.mail).toHaveBeenCalledTimes(1);
  await act(async () => { finishAnalyze({ ok: true }); });

  // 2) useUnsavedGuard on dirty review drawer
  await click(button('修改复核')!);
  type('复核备注', '需要再核对交期');
  await click(button('取消')!);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);

  // 3) Stale save completion from m1 does not close m2's review drawer
  await click(button('保存复核')!);
  expect(exec).toHaveBeenCalledTimes(1);
  paintPanel(m2);
  await click(button('修改复核')!);
  expect(document.body.textContent).toContain('复核邮件资料');
  await act(async () => { finishExec({ result: {} }); });
  expect(document.body.textContent).toContain('复核邮件资料');
  await click(button('取消')!);

  // 4) Stale resolve completion from m1 does not close m2's handling dialog
  exec.mockImplementationOnce(() => new Promise(resolve => { finishExec = resolve; }));
  paintPanel(m1);
  await click(button('记录处理结果')!);
  type('处理说明', '已处理一');
  await click(button('保存结果')!);
  paintPanel(m2);
  await click(button('记录处理结果')!);
  expect(document.body.querySelector('[aria-label="处理说明"]')).not.toBeNull();
  await act(async () => { finishExec({ result: {} }); });
  expect(document.body.querySelector('[aria-label="处理说明"]')).not.toBeNull();

  // 5) Stale submit completion from m1 does not clear m2's selected target
  const m1Sub = { ...m1, submissions: [] };
  const m2Sub = { ...m2, submissions: [] };
  exec.mockImplementationOnce(() => new Promise(resolve => { finishExec = resolve; }));
  paintPanel(m1Sub);
  type('提交到业务对象', 'order:ord-1');
  await click(button('提交到业务对象')!);
  paintPanel(m2Sub);
  type('提交到业务对象', 'order:ord-1');
  await act(async () => { finishExec({ result: {} }); });
  expect((document.querySelector('[aria-label="提交到业务对象"]') as HTMLSelectElement).value).toBe('order:ord-1');
});

it('W82-Fix-B: guards MailReviewPanel save/submit/resolve against double-clicks and sets disabled titles', async () => {
  const s = realState() as any;
  s.orders = [{ id: 'ord-1', code: 'SO-1', customerId: 'c-1', customer: 'Nordic' }];
  s.tasks = [{ id: 'task-1', assigneeIds: ['sales'], title: '处理邮件', status: 'open' }];
  const m1: any = {
    ...s.email.messages[0],
    id: 'm-w82-1', links: [{ kind: 'order', id: 'ord-1' }],
    analysis: { id: 'an-w82', at: ctx.now, actor: '顾言', sourceHash: 'h1', category: '订单往来', summary: '摘要', fields: [{ id: 'f1', field: '数量', value: '100', source: 'body', quote: '100' }], warnings: [], truncated: false, attachmentCount: 0 },
    extractionReview: { id: 'rv-w82', analysisId: 'an-w82', actor: '顾言', at: ctx.now, category: '订单往来', fields: [{ id: 'f1', field: '数量', value: '100', source: 'body', quote: '100', corrected: false }], note: '' },
    extracted: [{ field: '数量', value: '100' }],
    submissions: [],
  };
  let finish!: (v: unknown) => void;
  const exec = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const paintPanel = (message: any, locked = false) => act(() => root.render(
    <MistRoot><ToastProvider><Nav.Provider value={{route:{view:'emails',id:message.id},go,theme:'light',toggleTheme:vi.fn(),openPalette:vi.fn(),openAI:vi.fn()}}><MailReviewPanel message={message} state={s} can locked={locked} exec={exec} onOpen={vi.fn()} /></Nav.Provider></ToastProvider></MistRoot>
  ));

  // Disabled title reasons when locked or target empty
  paintPanel(m1, true);
  expect(button('修改复核')!.getAttribute('title')).toBe('操作暂不可用，请稍候');
  expect(button('提交到业务对象')!.getAttribute('title')).toBe('操作暂不可用，请稍候');
  paintPanel(m1, false);
  expect(button('提交到业务对象')!.getAttribute('title')).toBe('请先选择已关联对象');

  // Synchronous double-click lock on submit
  type('提交到业务对象', 'order:ord-1');
  const submitBtn = button('提交到业务对象')!;
  await act(async () => { submitBtn.click(); submitBtn.click(); });
  expect(exec).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ result: {} }); });

  // Synchronous double-click lock on save
  exec.mockClear();
  await click(button('修改复核')!);
  const saveBtn = button('保存复核')!;
  await act(async () => { saveBtn.click(); saveBtn.click(); });
  expect(exec).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ result: {} }); });

  // Synchronous double-click lock on resolve
  exec.mockClear();
  paintPanel({ ...m1, submissions: [{ at: ctx.now, actor: '顾言', link: { kind: 'order', id: 'ord-1' }, taskId: 'task-1' }] }, false);
  await click(button('记录处理结果')!);
  type('处理说明', '已核对');
  const resolveBtn = button('保存结果')!;
  await act(async () => { resolveBtn.click(); resolveBtn.click(); });
  expect(exec).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ result: {} }); });
});

it('W82-Fix-B: disables SendConfirmDialog cancel button while locked and guards confirmSend double-click', async () => {
  store.state = realState();
  let finishSend!: (v: any) => void;
  store.mail.mockImplementationOnce(() => new Promise(resolve => { finishSend = resolve; }));
  render();
  await click(host.querySelector('[data-ai-guide="emails.compose"]')!);
  type('主题', '双击测试');
  type('收件人', 'buyer@example.invalid');
  type('正文', '正文内容');
  await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '发送').at(-1)!);
  const confirmDialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => el.textContent?.includes('确认发送'))!;
  const confirmBtn = [...confirmDialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '确认发送')!;
  const cancelBtn = [...confirmDialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '取消')!;
  await act(async () => { confirmBtn.click(); confirmBtn.click(); });
  expect(store.mail).toHaveBeenCalledTimes(1);
  expect(cancelBtn.disabled).toBe(true);
  await act(async () => { finishSend({ send: { id: 'send-w82', status: 'sent', replayed: false } }); });
});

it('W82-RT SHOULD_FIX-1: keeps SendConfirmDialog cancelable when locked=true but sending=false', async () => {
  store.state = realState();
  store.saving = false;
  render();
  await click(host.querySelector('[data-ai-guide="emails.compose"]')!);
  type('主题', '取消不死锁');
  type('收件人', 'buyer@example.invalid');
  type('正文', '正文内容');
  await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '发送').at(-1)!);

  // Simulate background pending/saving while dialog is open (sending=false)
  store.saving = true;
  render();
  const confirmDialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => el.textContent?.includes('确认发送'))!;
  const confirmBtn = [...confirmDialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '确认发送')!;
  const cancelBtn = [...confirmDialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '取消')!;
  expect(confirmBtn.disabled).toBe(true);
  expect(cancelBtn.disabled).toBe(false);
  await click(cancelBtn);
  expect([...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => el.textContent?.includes('确认发送'))).toBeUndefined();
  expect(store.mail).not.toHaveBeenCalled();
});

it('W96 #10: preserves deep link on cold start (undefined -> wsId) and resets local state on real workspace switch', async () => {
  store.state = realState();
  store.workspace = undefined;
  render('mail-real-1');
  expect(host.querySelector('[aria-label="阅读邮件"]')?.textContent).toContain('询价单');

  // Cold start hydration must keep the deep link open
  store.workspace = { id: 'ws-1' };
  render('mail-real-1');
  expect(host.querySelector('[aria-label="阅读邮件"]')?.textContent).toContain('询价单');

  // Set search query, open compose, and show a notice
  const search = document.querySelector<HTMLInputElement>('input[placeholder="搜索邮件"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '关键词');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click(button('写邮件')!);
  expect(host.querySelector('.mist-mail-composer')).not.toBeNull();

  // Real workspace switch must clear compose, reader, search, drawer, notice
  store.workspace = { id: 'ws-2' };
  render();
  expect(host.querySelector('.mist-mail-composer')).toBeNull();
  const resetSearch = document.querySelector<HTMLInputElement>('input[placeholder="搜索邮件"]')!;
  expect(resetSearch.value).toBe('');
  expect(host.querySelector('[aria-label="阅读邮件"]')?.textContent).not.toContain('询价单');
});

it('W96 #11: enforces sync ref locks on retry/verify/syncNow/deleteDraft/followUp/saveDraft/templateSave and drops cross-tenant syncNow notice', async () => {
  const s = realState() as any;
  s.email.drafts = [{ id: 'draft-lock', accountId: 'acc-real', from: 'sales@sylway.cloud', to: 'buyer@partner.test', cc: '', bcc: '', subject: '草稿', body: '正文', template: '', links: [], fileIds: [], createdAt: ctx.now, updatedAt: ctx.now, updatedBy: '顾言' }];
  s.email.accounts.push({ ...s.email.accounts[0], id: 'acc-real-2', address: 'sales2@sylway.cloud', displayName: '第二邮箱' });
  store.state = s;
  session.denied = new Set();

  // 1) syncNow double-click lock + cross-tenant abort
  let resolveSync!: (v: any) => void;
  store.mail.mockImplementation(() => new Promise(resolve => { resolveSync = resolve; }));
  render();
  const syncBtn = button('同步')!;
  await act(async () => { syncBtn.click(); syncBtn.click(); });
  expect(store.mail).toHaveBeenCalledTimes(1);

  // Switch workspace before first account finishes -> must NOT call second account or show notice in ws-2
  store.workspace = { id: 'ws-2' };
  render();
  await act(async () => { resolveSync({ sync: { error: '旧租户同步失败', failedFolders: [] } }); });
  expect(store.mail).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain('旧租户同步失败');
  expect(host.textContent).not.toContain('邮箱同步失败');

  // 2) retrySend double-click lock
  store.mail.mockReset();
  let resolveRetry!: (v: any) => void;
  store.mail.mockImplementation(() => new Promise(resolve => { resolveRetry = resolve; }));
  render('send-failed');
  const retryBtn = button('重发')!;
  await act(async () => { retryBtn.click(); retryBtn.click(); });
  expect(store.mail).toHaveBeenCalledTimes(1);
  await act(async () => { resolveRetry({ send: { id: 'send-failed', status: 'sent' } }); });

  // 3) verifySend double-click lock
  store.mail.mockReset();
  let resolveVerify!: (v: any) => void;
  store.mail.mockImplementation(() => new Promise(resolve => { resolveVerify = resolve; }));
  render('send-unknown');
  const verifyBtn = button('核对是否已发出')!;
  await act(async () => { verifyBtn.click(); verifyBtn.click(); });
  expect(store.mail).toHaveBeenCalledTimes(1);
  await act(async () => { resolveVerify({ send: { id: 'send-unknown', status: 'unknown' } }); });

  // 4) confirmDeleteDraft double-click lock
  store.run.mockReset();
  let resolveDel!: (v: any) => void;
  store.run.mockImplementation(() => new Promise(resolve => { resolveDel = resolve; }));
  render('draft-lock');
  await click(button('删除草稿')!);
  const delDlg = [...document.querySelectorAll('[role="dialog"]')].find(el => el.textContent?.includes('删除草稿'))!;
  const delConfirm = [...delDlg.querySelectorAll('button')].find(b => b.textContent?.trim() === '删除')!;
  await act(async () => { delConfirm.click(); delConfirm.click(); });
  expect(store.run).toHaveBeenCalledTimes(1);
  await act(async () => { resolveDel({ result: {} }); });

  // 5) createFollowUp double-click lock
  store.run.mockReset();
  let resolveFu!: (v: any) => void;
  store.run.mockImplementation(() => new Promise(resolve => { resolveFu = resolve; }));
  render('mail-real-1');
  await click(button('生成跟进')!);
  const fuConfirm = [...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '生成跟进').at(-1)!;
  await act(async () => { fuConfirm.click(); fuConfirm.click(); });
  expect(store.run).toHaveBeenCalledTimes(1);
  await act(async () => { resolveFu({ result: {} }); });

  // 6) ComposePane handleSaveDraft double-click lock
  store.run.mockReset();
  let resolveSaveDraft!: (v: any) => void;
  store.run.mockImplementation(() => new Promise(resolve => { resolveSaveDraft = resolve; }));
  await click(button('写邮件')!);
  type('主题', '草稿防重');
  const saveDraftBtn = button('保存草稿')!;
  await act(async () => { saveDraftBtn.click(); saveDraftBtn.click(); });
  expect(store.run).toHaveBeenCalledTimes(1);
  await act(async () => { resolveSaveDraft({ result: {} }); });

  // 7) TemplateManager.save double-click lock
  store.run.mockReset();
  let resolveTpl!: (v: any) => void;
  store.run.mockImplementation(() => new Promise(resolve => { resolveTpl = resolve; }));
  await click(button('邮箱账号')!);
  await click(button('新增模板')!);
  type('模板名称', '报价模板');
  type('模板正文', '您好');
  const tplSave = button('保存')!;
  await act(async () => { tplSave.click(); tplSave.click(); });
  expect(store.run).toHaveBeenCalledTimes(1);
  await act(async () => { resolveTpl({ result: {} }); });
});

it('W96 #12: resets MailReviewPanel editingAnalysis/category/values/picked/note on workspace change', async () => {
  const s = realState() as any;
  const m1 = {
    ...s.email.messages[0],
    id: 'm-ws-rev',
    analysis: { id: 'an-ws', at: ctx.now, actor: '顾言', sourceHash: 'h', category: '订单往来', summary: '摘要', fields: [{ id: 'f1', field: '数量', value: '100', source: 'body', quote: '100' }], warnings: [], truncated: false, attachmentCount: 0 },
  };
  const paintPanel = (wsId: string) => {
    store.workspace = { id: wsId };
    act(() => root.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'emails', id: m1.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MailReviewPanel message={m1} state={s} can locked={false} exec={vi.fn()} onOpen={vi.fn()} /></Nav.Provider></ToastProvider></MistRoot>,
    ));
  };
  paintPanel('ws-1');
  await click(button('复核资料')!);
  type('复核备注', '旧租户备注');
  type('数量', '999');
  expect(document.body.textContent).toContain('复核邮件资料');

  // Switch workspace -> drawer closes and draft fields are wiped
  paintPanel('ws-2');
  expect(document.body.textContent).not.toContain('复核邮件资料');
  await click(button('复核资料')!);
  expect((document.querySelector('[aria-label="复核备注"]') as HTMLTextAreaElement).value).toBe('');
  expect((document.querySelector('[aria-label="数量"]') as HTMLInputElement).value).toBe('100');
});

it('W96 #13 & NICE: localizes sent banner/SendConfirmDialog/MailReviewPanel options in en-US and treats empty me conservatively', async () => {
  // NICE: !me is conservatively NOT sender and NOT owner
  session.userId = null;
  store.state = realState('sales');
  render('send-failed');
  expect(button('重发')!.disabled).toBe(true);
  expect(button('重发')!.title).toContain('只有发起人');
  await click(button('邮箱账号')!);
  expect(host.textContent).toContain('只有接入人可以修改设置或凭据');
  await click(button('关闭')!);

  // EN localization checks
  session.userId = 'sales';
  setInterfaceLanguage('en-US');
  await ensureEnglishCatalogue();
  const s = realState() as any;
  s.email.sends.push({
    ...s.email.sends[0], id: 'send-ok-en', status: 'sent', response: '250 OK', sentMessageId: 'mail-sent-en',
  });
  s.email.messages.push({
    ...s.email.messages[0], id: 'mail-sent-en', folder: 'sent', sendId: 'send-ok-en',
    to: [{ name: 'Alice', address: 'a@test.com' }, { name: 'Bob', address: 'b@test.com' }],
    cc: [{ name: 'Carol', address: 'c@test.com' }],
  });
  store.state = s;
  render('mail-sent-en');
  expect(host.textContent).toContain('Alice, Bob');
  expect(host.textContent).toContain('outgoing mail server accepted all recipients (250 OK)');
  await click(host.querySelector('[data-ai-guide="emails.compose"]')!);
  const toInput = document.querySelector<HTMLInputElement>('.mist-mail-composer input[placeholder="name@example.com"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(toInput, 'a@test.com, b@test.com');
    toInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const subjRow = [...document.querySelectorAll('.mist-mail-crow')].at(-1)!;
  const subjInput = subjRow.querySelector('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(subjInput, 'EN Test');
    subjInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === 'Send').at(-1)!);
  const confirmDlg = [...document.querySelectorAll('[role="dialog"]')].find(el => el.textContent?.includes('a@test.com, b@test.com'))!;
  expect(confirmDlg).toBeDefined();
  expect(confirmDlg.textContent).toContain('Recipient (2)');
  expect(confirmDlg.textContent).toContain('a@test.com, b@test.com');
  expect(confirmDlg.textContent).toContain('No attachment');
});

it('W96-R2: guards email.purge with sync lock and scopeEpochRef, preserves target workspace compose intent on switch, and localizes sent-row who', async () => {
  const { setComposeIntent } = await import('../../runtime/composeIntent');

  // 1) confirmPurge double-click lock & stale completion after workspace switch
  const s = realState() as any;
  s.email.messages = [
    { ...s.email.messages[0], id: 'm-trash-1', folder: 'trash', subject: '待彻底删除' },
    { ...s.email.messages[0], id: 'm-sent-who', folder: 'sent', subject: '已发标题', to: [{ name: 'Alice', address: 'a@test.com' }] },
  ];
  store.state = s;
  store.workspace = { id: 'ws-1' };
  setInterfaceLanguage('en-US');
  await ensureEnglishCatalogue();
  render();
  const sentNav = [...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b => b.querySelector('.mist-mail-navlabel')?.textContent === 'Sent')!;
  await click(sentNav);
  expect(host.textContent).toContain('To Alice');

  setInterfaceLanguage('zh-CN');
  render();
  const trashNav = [...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b => b.querySelector('.mist-mail-navlabel')?.textContent === '已删除')!;
  await click(trashNav);
  await click(button('多选')!);
  const rowCheckbox = host.querySelector<HTMLInputElement>('[data-mail-row="m-trash-1"] input[type="checkbox"]')!;
  await click(rowCheckbox);
  await click(button('彻底删除')!);

  let resolvePurge!: (v: unknown) => void;
  store.run.mockReset();
  store.run.mockImplementation(() => new Promise(resolve => { resolvePurge = resolve; }));
  const purgeDlg = [...document.querySelectorAll('[role="dialog"]')].find(el => el.textContent?.includes('彻底删除 1 封'))!;
  const purgeConfirm = [...purgeDlg.querySelectorAll('button')].find(b => b.textContent?.includes('彻底删除 1 封'))!;
  await act(async () => { purgeConfirm.click(); purgeConfirm.click(); });
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run).toHaveBeenCalledWith({ type: 'email.purge', payload: { ids: ['m-trash-1'] } });

  // Switch workspace with a preset compose intent for ws-2 -> target compose intent opens cleanly and late purge resolves safely
  setComposeIntent({ to: 'next@example.com', subject: '目标租户预置草稿' }, 'sales:ws-2:s');
  store.workspace = { id: 'ws-2' };
  render();
  await act(async () => { resolvePurge({ result: {} }); });
  expect(host.querySelector('.mist-mail-composer')).not.toBeNull();
  const subjRow = [...document.querySelectorAll('.mist-mail-crow')].at(-1)!;
  expect((subjRow.querySelector('input') as HTMLInputElement).value).toBe('目标租户预置草稿');
});

it('W97: localizes multi-recipient separators in mailPending banner and Sent list in zh-CN and en-US', async () => {
  const s = realState() as any;
  s.email.messages = [
    {
      ...s.email.messages[0],
      id: 'mail-sent-multi',
      folder: 'sent',
      subject: 'Multi Recipient Test',
      from: { name: '业务邮箱', address: 'sales@sylway.cloud' },
      to: [
        { name: 'Alice', address: 'alice@partner.test' },
        { name: 'Bob', address: 'bob@partner.test' },
      ],
      cc: [],
      attachments: [],
    },
  ];
  store.state = s;
  store.pending = mailPending('req-multi-sep', {
    accountId: 'acc-real',
    to: 'alice@partner.test',
    cc: 'bob@partner.test',
    bcc: 'carol@partner.test',
    subject: 'Multi Pending',
  });
  try {
    act(() => setInterfaceLanguage('zh-CN'));
    render('mail-sent-multi');
    expect(host.textContent).toContain('alice@partner.test；bob@partner.test；carol@partner.test');
    expect(host.textContent).toContain('致 Alice、Bob');

    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    expect(host.textContent).toContain('alice@partner.test; bob@partner.test; carol@partner.test');
    expect(host.textContent).not.toContain('alice@partner.test；bob@partner.test');
    expect(host.textContent).toContain('Alice, Bob');
    expect(host.textContent).not.toContain('Alice、Bob');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W98: uses short translated search placeholder and derives sent avatar initial from recipient in ZH/EN', async () => {
  const s = realState() as any;
  s.email.messages = [
    {
      ...s.email.messages[0],
      id: 'mail-inbox-to-prefix',
      folder: 'inbox',
      from: { name: 'To Studio', address: 'hello@tostudio.test' },
      subject: 'Inbox From To Prefix',
    },
    {
      ...s.email.messages[0],
      id: 'mail-sent-en-avatar',
      folder: 'sent',
      from: { name: 'Sales', address: 'sales@sylway.cloud' },
      to: [{ name: 'Alice', address: 'alice@partner.test' }],
      subject: 'Sent To Alice',
    },
  ];
  store.state = s;
  try {
    act(() => setInterfaceLanguage('zh-CN'));
    render();
    expect(document.querySelector('input[placeholder="搜索邮件"]')).toBeTruthy();
    expect(host.querySelector('[data-mail-row="mail-inbox-to-prefix"] .mist-mail-avatar')?.textContent).toBe('T');
    await click([...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b => b.querySelector('.mist-mail-navlabel')?.textContent?.startsWith('已发送'))!);
    expect(host.querySelector('[data-mail-row="mail-sent-en-avatar"] .mist-mail-avatar')?.textContent).toBe('A');

    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    expect(document.querySelector('input[placeholder="Search emails"]')).toBeTruthy();
    expect(host.querySelector('[data-mail-row="mail-sent-en-avatar"] .mist-mail-who')?.textContent).toContain('To Alice');
    expect(host.querySelector('[data-mail-row="mail-sent-en-avatar"] .mist-mail-avatar')?.textContent).toBe('A');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W122 S4: opens the returned send record in outbox and clears multi-select on non-sent compose/draft send', async () => {
  const s = realState() as any;
  s.email.drafts = [{
    id: 'draft-fail', accountId: 'acc-real', from: 'sales@sylway.cloud', to: 'buyer@partner.test',
    cc: '', bcc: '', subject: '草稿发送失败', body: '正文', template: '', links: [], fileIds: [],
    createdAt: '2026-10-14T01:00:00Z', updatedAt: '2026-10-14T01:30:00Z', updatedBy: '顾言',
  }];
  store.state = s;
  // 1) Compose -> non-sent result with id opens send-failed directly in reader
  store.mail.mockResolvedValueOnce({ send: { id: 'send-failed', status: 'failed', message: '550 rejected' } });
  render();
  await click(button('多选')!);
  expect(host.querySelector('[data-mail-bulk]')).not.toBeNull();
  await click(button('写邮件')!);
  type('收件人', 'buyer@partner.test');
  type('主题', '被拒的邮件');
  await click(button('发送')!);
  await click(button('确认发送')!);
  expect(host.querySelector('[data-mail-bulk]')).toBeNull();
  expect(host.querySelector('.mist-mail-listtitle')?.textContent).toBe('待发送');
  expect(host.querySelector('[data-email-send="send-failed"]')).not.toBeNull();

  // 2) Draft -> non-sent result with id also keeps send-unknown open instead of wiping picked
  store.mail.mockResolvedValueOnce({ send: { id: 'send-unknown', status: 'unknown', message: 'timeout' } });
  render('draft-fail');
  await click(button('发送')!);
  await click(button('确认发送')!);
  expect(host.querySelector('.mist-mail-listtitle')?.textContent).toBe('待发送');
  expect(host.querySelector('[data-email-send="send-unknown"]')).not.toBeNull();
});

it('W122 S14/NIT-1/NIT-7: localizes itemOf fallbacks, reply quote header, omitted/account error rows in en-US and shows concise file limit count', async () => {
  const s = realState() as any;
  s.email.accounts[0].lastError = { code: 'MAIL_AUTH_FAILED', message: '认证失败', at: '2026-10-14T01:00:00Z' };
  s.email.accounts[0].folders = [{ remote: 'INBOX', folder: 'inbox', uidValidity: 1, lastUid: 1, lastSyncAt: '2026-10-14T01:00:00Z', error: '连接超时' }];
  s.email.sends.push({
    ...s.email.sends[0], id: 'send-bcc-empty', requestKey: 'abcdefgh99', to: '', cc: '', bcc: 'hidden@partner.test', subject: '', body: '', status: 'failed',
  });
  s.email.drafts = [{
    id: 'draft-empty', accountId: 'acc-real', from: 'sales@sylway.cloud', to: '', cc: '', bcc: '', subject: '', body: '', template: '', links: [], fileIds: [],
    createdAt: '2026-10-14T01:00:00Z', updatedAt: '2026-10-14T01:30:00Z', updatedBy: '顾言',
  }];
  s.files = Array.from({ length: 65 }, (_, i) => ({ id: `f-${i}`, name: `doc-${i}.pdf`, mimeType: 'application/pdf', size: 1024, storageKey: `k-${i}`, createdAt: '2026-10-14T01:00:00Z' }));
  store.state = s;
  try {
    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    render('mail-real-1');

    // Attachment omitted line uses half-width colon in en-US
    const attText = host.textContent || '';
    expect(attText).toContain('超大.zip: ');
    expect(attText).not.toContain('超大.zip：');

    // Account errors use half-width punctuation in en-US
    await click(button('Email account')!);
    const accountsText = document.body.textContent || '';
    expect(accountsText).toContain('INBOX: ');
    expect(accountsText).not.toContain('INBOX：');
    expect(accountsText).toContain('认证失败 (');
    expect(accountsText).not.toContain('认证失败（');
    await click(button('Close')!);

    // Draft itemOf fallbacks in en-US
    await click([...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b => b.querySelector('.mist-mail-navlabel')?.textContent?.startsWith('Draft'))!);
    const draftRow = host.querySelector('[data-mail-row="draft-empty"]')?.textContent || '';
    expect(draftRow).toContain('No recipient');
    expect(draftRow).toContain('(No subject)');
    expect(draftRow).toContain('The message body is empty');

    // Outbox itemOf BCC & no-subject fallbacks in en-US
    await click([...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b => b.querySelector('.mist-mail-navlabel')?.textContent?.startsWith('To Be Sent'))!);
    const sendRow = host.querySelector('[data-mail-row="send-bcc-empty"]')?.textContent || '';
    expect(sendRow).toContain('BCC recipients');
    expect(sendRow).toContain('(No subject)');

    // Reply quote header uses localized labels + half-width colon in en-US
    await click([...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b => b.querySelector('.mist-mail-navlabel')?.textContent?.startsWith('Inbox'))!);
    await click(host.querySelector<HTMLElement>('[data-mail-row="mail-real-1"]')!);
    await click(button('Reply')!);
    const bodyText = (document.querySelector('textarea') as HTMLTextAreaElement).value;
    expect(bodyText).toContain('——— Original message ———');
    expect(bodyText).toContain('From: ');
    expect(bodyText).toContain('Date: ');
    expect(bodyText).toContain('Subject: 询价单');
    expect(bodyText).not.toContain('发件人：');
    expect(bodyText).not.toContain('Theme:');
    expect(bodyText).not.toContain('原 emails');

    // File picker truncation count hint (> 60 files)
    await click(button('Company files')!);
    expect(host.textContent).toContain('Showing first 60 / 65');
    expect(host.textContent).not.toContain('仅显示前');
  } finally {
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});

it('W138: locks expectedRevision at open time across background bumps for draft/purge/delete/followUp/account/template and preserves dialogs on failure', async () => {
  const s = realState() as any;
  s.email.messages = [
    { ...s.email.messages[0], id: 'm-w138-inbox', folder: 'inbox', subject: '报价确认', body: '正文' },
    { ...s.email.messages[0], id: 'm-w138-trash', folder: 'trash', subject: '废件' },
  ];
  s.email.drafts = [{
    id: 'draft-w138', accountId: 'acc-real', from: 'sales@sylway.cloud', to: 'buyer@partner.test',
    cc: '', bcc: '', subject: '初始草稿', body: '草稿正文', template: '', links: [], fileIds: [],
    createdAt: ctx.now, updatedAt: ctx.now, updatedBy: '顾言',
  }];
  s.email.accounts.push({
    ...s.email.accounts[0], id: 'acc-unbound', address: 'unbound@partner.test', displayName: '待移除邮箱',
    credentialSet: false, connection: 'not_connected', lastSyncAt: '',
  });
  s.email.templates = [{
    id: 'tpl-w138', name: '常规报价', subject: '报价', body: '模板正文', archived: false,
    updatedAt: ctx.now, updatedBy: '顾言',
  }];
  store.state = s;
  store.workspace = { id: 'ws-1', revision: 3 };

  // 1) email.draft.save: open at rev 3 -> background bumps to 7 -> failure keeps compose & rev 3 -> retry sends rev 3
  render('draft-w138');
  await click(button('继续编辑')!);
  store.workspace = { id: 'ws-1', revision: 7 };
  render('draft-w138');
  store.run.mockRejectedValueOnce(new Error('草稿保存冲突'));
  await click(button('保存草稿')!);
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'email.draft.save', payload: expect.objectContaining({ id: 'draft-w138' }) }),
    { expectedRevision: 3 },
  );
  expect(host.querySelector('.mist-mail-composer')).not.toBeNull();
  store.run.mockResolvedValueOnce({ result: {} });
  await click(button('保存草稿')!);
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'email.draft.save', payload: expect.objectContaining({ id: 'draft-w138' }) }),
    { expectedRevision: 3 },
  );
  expect(host.querySelector('.mist-mail-composer')).toBeNull();

  // 2) email.draft.delete: open at rev 7 -> bump to 9 -> failure keeps dialog & error -> retry sends rev 7
  store.workspace = { id: 'ws-1', revision: 7 };
  render('draft-w138');
  await click(button('删除草稿')!);
  store.workspace = { id: 'ws-1', revision: 9 };
  render('draft-w138');
  const getDelConfirm = () => {
    const dlg = [...document.querySelectorAll('[role="dialog"]')].find(el => el.textContent?.includes('删除草稿'))!;
    return { dlg, btn: [...dlg.querySelectorAll('button')].find(b => b.textContent?.trim() === '删除')! };
  };
  store.run.mockRejectedValueOnce(new Error('删除草稿失败'));
  await click(getDelConfirm().btn);
  expect(store.run).toHaveBeenLastCalledWith({ type: 'email.draft.delete', payload: { id: 'draft-w138' } }, { expectedRevision: 7 });
  expect(getDelConfirm().dlg.textContent).toContain('删除草稿失败');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getDelConfirm().btn);
  expect(store.run).toHaveBeenLastCalledWith({ type: 'email.draft.delete', payload: { id: 'draft-w138' } }, { expectedRevision: 7 });

  // 3) email.purge: open at rev 4 -> bump to 12 -> failure keeps dialog & rev 4 -> retry sends rev 4
  store.workspace = { id: 'ws-1', revision: 4 };
  render();
  const trashNav = [...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b => b.querySelector('.mist-mail-navlabel')?.textContent?.startsWith('已删除'))!;
  await click(trashNav);
  await click(button('多选')!);
  await click(host.querySelector<HTMLInputElement>('[data-mail-row="m-w138-trash"] input[type="checkbox"]')!);
  await click(button('彻底删除')!);
  store.workspace = { id: 'ws-1', revision: 12 };
  render();
  const getPurgeConfirm = () => {
    const dlg = [...document.querySelectorAll('[role="dialog"]')].find(el => el.textContent?.includes('彻底删除 1 封'))!;
    return { dlg, btn: [...dlg.querySelectorAll('button')].find(b => b.textContent?.includes('彻底删除 1 封'))! };
  };
  store.run.mockRejectedValueOnce(new Error('彻底删除失败'));
  await click(getPurgeConfirm().btn);
  expect(store.run).toHaveBeenLastCalledWith({ type: 'email.purge', payload: { ids: ['m-w138-trash'] } }, { expectedRevision: 4 });
  expect(getPurgeConfirm().dlg.textContent).toContain('彻底删除失败');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getPurgeConfirm().btn);
  expect(store.run).toHaveBeenLastCalledWith({ type: 'email.purge', payload: { ids: ['m-w138-trash'] } }, { expectedRevision: 4 });

  // 4) email.followUp: open at rev 5 -> bump to 15 -> submit sends rev 5
  store.workspace = { id: 'ws-1', revision: 5 };
  render('m-w138-inbox');
  await click(button('生成跟进')!);
  store.workspace = { id: 'ws-1', revision: 15 };
  render('m-w138-inbox');
  store.run.mockResolvedValueOnce({ result: {} });
  const fuConfirm = [...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '生成跟进').at(-1)!;
  await click(fuConfirm);
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'email.followUp', payload: expect.objectContaining({ id: 'm-w138-inbox' }) }),
    { expectedRevision: 5 },
  );

  // 5) email.account.save: open edit at rev 6 -> bump to 16 -> failure preserves rev 6 -> retry sends rev 6
  store.workspace = { id: 'ws-1', revision: 6 };
  render();
  await click(button('邮箱账号')!);
  const realCard = document.querySelector('[data-email-account="acc-real"]') as HTMLElement;
  await click([...realCard.querySelectorAll('button')].find(b => b.textContent?.trim() === '修改设置')!);
  store.workspace = { id: 'ws-1', revision: 16 };
  render();
  store.run.mockRejectedValueOnce(new Error('保存账号冲突'));
  await click(button('保存设置')!);
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'email.account.save', payload: expect.objectContaining({ id: 'acc-real' }) }),
    { expectedRevision: 6 },
  );
  expect(document.body.textContent).toContain('保存账号冲突');
  store.run.mockResolvedValueOnce({ result: { id: 'acc-real' }, revision: 17 });
  await click(button('保存设置')!);
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'email.account.save', payload: expect.objectContaining({ id: 'acc-real' }) }),
    { expectedRevision: 6 },
  );

  // 6) email.account.save succeeds (revision advances to 22) then bind fails -> retry advances openedRevision to 22
  store.workspace = { id: 'ws-1', revision: 20 };
  render();
  await click(button('接入邮箱')!);
  type('邮箱地址', 'newbox@partner.test');
  type('密码或授权码', 'secret-pw-1');
  store.run.mockResolvedValueOnce({ result: { id: 'acc-created' }, revision: 22 });
  store.mail.mockRejectedValueOnce(new Error('IMAP 登录失败'));
  await click(button('保存并验证登录')!);
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'email.account.save' }),
    { expectedRevision: 20 },
  );
  store.run.mockResolvedValueOnce({ result: { id: 'acc-created' }, revision: 23 });
  store.mail.mockResolvedValue({ ok: true });
  await click(button('保存并验证登录')!);
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'email.account.save', payload: expect.objectContaining({ id: 'acc-created' }) }),
    { expectedRevision: 22 },
  );

  // 7) email.account.remove: open confirm at rev 10 -> bump to 25 -> failure preserves dialog & rev 10 -> retry sends rev 10
  store.workspace = { id: 'ws-1', revision: 10 };
  render();
  const unboundCard = document.querySelector('[data-email-account="acc-unbound"]') as HTMLElement;
  await click([...unboundCard.querySelectorAll('button')].find(b => b.textContent?.trim() === '移除邮箱')!);
  type('移除原因', '测试停用');
  store.workspace = { id: 'ws-1', revision: 25 };
  render();
  const getRmConfirm = () => {
    const dlg = [...document.querySelectorAll('[role="dialog"]')].find(el => el.textContent?.includes('移除后不再收发'))!;
    return { dlg, btn: [...dlg.querySelectorAll('button')].find(b => b.textContent?.trim() === '移除')! };
  };
  store.run.mockRejectedValueOnce(new Error('移除冲突'));
  await click(getRmConfirm().btn);
  expect(store.run).toHaveBeenLastCalledWith({ type: 'email.account.remove', payload: { id: 'acc-unbound', reason: '测试停用' } }, { expectedRevision: 10 });
  expect(getRmConfirm().dlg.textContent).toContain('移除冲突');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(getRmConfirm().btn);
  expect(store.run).toHaveBeenLastCalledWith({ type: 'email.account.remove', payload: { id: 'acc-unbound', reason: '测试停用' } }, { expectedRevision: 10 });

  // 8) email.template.save: open edit at rev 14 -> bump to 30 -> failure preserves draft & rev 14 -> retry sends rev 14
  store.workspace = { id: 'ws-1', revision: 14 };
  render();
  const tplCard = document.querySelector('[data-mail-templates]') as HTMLElement;
  await click([...tplCard.querySelectorAll('button')].find(b => b.textContent?.trim() === '编辑')!);
  type('模板名称', '常规报价修订');
  store.workspace = { id: 'ws-1', revision: 30 };
  render();
  store.run.mockRejectedValueOnce(new Error('模板保存冲突'));
  await click(button('保存')!);
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'email.template.save', payload: expect.objectContaining({ id: 'tpl-w138', name: '常规报价修订' }) }),
    { expectedRevision: 14 },
  );
  expect(tplCard.textContent).toContain('模板保存冲突');
  store.run.mockResolvedValueOnce({ result: {} });
  await click(button('保存')!);
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'email.template.save', payload: expect.objectContaining({ id: 'tpl-w138', name: '常规报价修订' }) }),
    { expectedRevision: 14 },
  );

  // 9) Backward compatibility: undefined workspace.revision omits second argument
  store.workspace = { id: 'ws-1' };
  render('m-w138-inbox');
  store.run.mockReset();
  store.run.mockResolvedValueOnce({ result: {} });
  await click(button('生成跟进')!);
  await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '生成跟进').at(-1)!);
  expect(store.run).toHaveBeenCalledTimes(1);
  expect(store.run.mock.calls[0]).toHaveLength(1);
});

it('W138: guards dirty TemplateManager and FollowUpDialog drafts with useUnsavedGuard and blocks drawer close/navigation', async () => {
  const s = realState() as any;
  s.email.messages = [{ ...s.email.messages[0], id: 'm-guard', folder: 'inbox', subject: '待跟进邮件', body: '正文' }];
  store.state = s;
  store.workspace = { id: 'ws-1', revision: 2 };

  function NavHost({ id, onBlocked }: { id?: string; onBlocked: (proceed: () => void) => void }) {
    const controller = usePageNavigationController();
    React.useEffect(() => { onBlocked(() => controller.attempt(() => go('dashboard'))); }, [controller, onBlocked]);
    return <PageNavigationGuardContext.Provider value={controller.register}><MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'emails', id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><EmailsPage /></Nav.Provider></ToastProvider></MistRoot></PageNavigationGuardContext.Provider>;
  }
  let triggerNav!: () => void;
  act(() => root.render(<NavHost id="m-guard" onBlocked={fn => { triggerNav = fn; }} />));

  // TemplateManager dirty guard: cancel, drawer close, and page navigation
  await click(button('邮箱账号')!);
  await click(button('新增模板')!);
  type('模板名称', '未保存模板');
  await click(button('取消')!);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);
  expect((document.querySelector('input[aria-label="模板名称"]') as HTMLInputElement).value).toBe('未保存模板');

  // Guard blocks AccountsDrawer close button while TemplateManager is dirty
  await click(button('关闭')!);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);

  // Guard blocks page navigation while TemplateManager is dirty
  act(() => triggerNav());
  expect(document.body.textContent).toContain('离开此页面？');
  expect(go).not.toHaveBeenCalled();
  await click(button('继续编辑')!);

  // Confirming discard clears TemplateManager editor
  await click(button('取消')!);
  await click(button('放弃更改离开')!);
  expect(document.querySelector('input[aria-label="模板名称"]')).toBeNull();
  await click(button('关闭')!);

  // TemplateManager save failure restores guard
  await click(button('邮箱账号')!);
  await click(button('新增模板')!);
  type('模板名称', '失败重守');
  type('模板正文', '正文内容');
  store.run.mockRejectedValueOnce(new Error('模板拒绝'));
  await click(button('保存')!);
  await click(button('取消')!);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('放弃更改离开')!);
  await click(button('关闭')!);

  // FollowUpDialog dirty guard: note change blocks cancel & nav, failed submit restores guard
  await click(button('生成跟进')!);
  type('说明', '确认三轮样');
  await click(button('取消')!);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);
  expect((document.querySelector('textarea[aria-label="说明"]') as HTMLTextAreaElement).value).toBe('确认三轮样');

  store.run.mockRejectedValueOnce(new Error('跟进失败'));
  await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '生成跟进').at(-1)!);
  expect((document.querySelector('textarea[aria-label="说明"]') as HTMLTextAreaElement).value).toBe('确认三轮样');
  await click(button('取消')!);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('放弃更改离开')!);
  expect(document.querySelector('textarea[aria-label="说明"]')).toBeNull();
});

it('W138: AccountsDrawer.attempt ignores stale async resolve/reject after unmount or workspace switch without toast/setProblem/setBusy', async () => {
  const s = realState() as any;
  store.state = s;
  store.workspace = { id: 'ws-1', revision: 1 };

  // 1) Resolve after unmount -> no toast, no receiving refresh
  let resolveBind!: (v: unknown) => void;
  store.mail.mockImplementationOnce(() => new Promise(resolve => { resolveBind = resolve; }));
  render();
  await click(button('邮箱账号')!);
  await click(button('重新绑定凭据')!);
  type('业务邮箱 密码或授权码', 'temp-secret-1');
  await click(button('验证并绑定')!);
  act(() => root.unmount());
  await act(async () => { resolveBind({ ok: true }); });
  expect(document.body.textContent).not.toContain('凭据验证通过，已绑定');

  // Remount for reject-after-unmount
  root = createRoot(host);
  let rejectBind!: (e: unknown) => void;
  store.mail.mockImplementationOnce(() => new Promise((_res, rej) => { rejectBind = rej; }));
  render();
  await click(button('邮箱账号')!);
  await click(button('重新绑定凭据')!);
  type('业务邮箱 密码或授权码', 'temp-secret-2');
  await click(button('验证并绑定')!);
  act(() => root.unmount());
  await act(async () => { rejectBind(new Error('过期凭据错误')); });
  expect(document.body.textContent).not.toContain('过期凭据错误');

  // 2) Resolve/reject after workspace switch -> ignored in ws-2
  root = createRoot(host);
  let rejectSave!: (e: unknown) => void;
  store.run.mockImplementationOnce(() => new Promise((_res, rej) => { rejectSave = rej; }));
  store.workspace = { id: 'ws-1', revision: 1 };
  render();
  await click(button('邮箱账号')!);
  const card = document.querySelector('[data-email-account="acc-real"]') as HTMLElement;
  await click([...card.querySelectorAll('button')].find(b => b.textContent?.trim() === '修改设置')!);
  await click(button('保存设置')!);
  store.workspace = { id: 'ws-2', revision: 1 };
  render();
  await act(async () => { rejectSave(new Error('旧工作区保存错误')); });
  expect(document.body.textContent).not.toContain('旧工作区保存错误');
});

it('W138-R2: covers openEdit guardAll, omitted revision after committed save without ackRev, StrictMode attempt, post-save unmount abort, Esc/scrim/in-flight guards, and confirmSend afterSent openedRevision', async () => {
  const { setComposeIntent } = await import('../../runtime/composeIntent');

  // 1) TemplateManager dirty blocks AccountsDrawer.openEdit (修改设置) via guardAll
  const s = realState() as any;
  s.email.messages = [{ ...s.email.messages[0], id: 'm-r2', folder: 'inbox', subject: 'R2 跟进邮件', body: '正文' }];
  store.state = s;
  store.workspace = { id: 'ws-1', revision: 5 };
  render();
  await click(button('邮箱账号')!);
  await click(button('新增模板')!);
  type('模板名称', '待保护模板');
  const realCard = document.querySelector('[data-email-account="acc-real"]') as HTMLElement;
  await click([...realCard.querySelectorAll('button')].find(b => b.textContent?.trim() === '修改设置')!);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);
  expect((document.querySelector('input[aria-label="模板名称"]') as HTMLInputElement).value).toBe('待保护模板');
  await click([...realCard.querySelectorAll('button')].find(b => b.textContent?.trim() === '修改设置')!);
  await click(button('放弃更改离开')!);
  expect(document.querySelector('input[aria-label="模板名称"]')).toBeNull();
  expect(document.body.textContent).toContain('修改邮箱设置');
  await click(button('返回')!);

  // 2) Esc & .mist-scrim on TemplateManager (via AccountsDrawer) when dirty and while saving
  await click(button('新增模板')!);
  type('模板名称', 'Esc守卫模板');
  type('模板正文', '正文内容');
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);
  const drawerScrim = [...document.querySelectorAll<HTMLElement>('.mist-scrim')].at(-1)!;
  await click(drawerScrim);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);

  let resolveTpl!: (v: unknown) => void;
  store.run.mockReset();
  store.run.mockImplementationOnce(() => new Promise(resolve => { resolveTpl = resolve; }));
  const tplSaveBtn = button('保存')!;
  await act(async () => { tplSaveBtn.click(); tplSaveBtn.click(); });
  expect(store.run).toHaveBeenCalledTimes(1);
  const tplCancelBtn = [...document.querySelectorAll<HTMLButtonElement>('[data-mail-templates] button')].find(b => b.textContent?.trim() === '取消')!;
  expect(tplCancelBtn.disabled).toBe(true);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(document.body.textContent).toContain('邮箱账号');
  expect(document.body.textContent).not.toContain('离开此页面？');
  await act(async () => { resolveTpl({ result: {} }); });
  expect(document.querySelector('input[aria-label="模板名称"]')).toBeNull();

  // 3) email.account.save commits with missing/invalid revision then bind fails -> retry MUST omit expectedRevision (even if parent prop still shows old rev 5)
  await click(button('接入邮箱')!);
  type('邮箱地址', 'noack@partner.test');
  type('密码或授权码', 'secret-noack');
  store.run.mockReset();
  store.mail.mockReset();
  store.run.mockResolvedValueOnce({ result: { id: 'acc-noack' }, revision: -1 as any });
  store.mail.mockRejectedValueOnce(new Error('绑定失败'));
  await click(button('保存并验证登录')!);
  expect(store.run.mock.calls[0][1]).toEqual({ expectedRevision: 5 });

  store.run.mockResolvedValueOnce({ result: { id: 'acc-noack' } });
  store.mail.mockResolvedValue({ ok: true });
  await click(button('保存并验证登录')!);
  expect(store.run.mock.calls[1]).toHaveLength(1);
  expect(store.run.mock.calls[1][0]).toMatchObject({ type: 'email.account.save', payload: expect.objectContaining({ id: 'acc-noack' }) });

  // 4) AccountsDrawer.save unmounts right after run() resolves -> must NOT call mail(bind) or mail(sync)
  let resolveSaveAccount!: (v: unknown) => void;
  store.run.mockReset();
  store.mail.mockReset();
  store.run.mockImplementationOnce(() => new Promise(resolve => { resolveSaveAccount = resolve; }));
  await click(button('接入邮箱')!);
  type('邮箱地址', 'unmount-save@partner.test');
  type('密码或授权码', 'secret-unmount');
  await click(button('保存并验证登录')!);
  act(() => root.unmount());
  await act(async () => { resolveSaveAccount({ result: { id: 'acc-stale' }, revision: 9 }); });
  expect(store.mail).not.toHaveBeenCalled();

  // 5) React.StrictMode double-mount: AccountsDrawer.attempt still executes normally and shows toast
  root = createRoot(host);
  store.mail.mockReset();
  store.mail.mockResolvedValue({ ok: true });
  act(() => root.render(
    <React.StrictMode>
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'emails' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><EmailsPage /></Nav.Provider></ToastProvider></MistRoot>
    </React.StrictMode>,
  ));
  await click(button('邮箱账号')!);
  await click(button('重新绑定凭据')!);
  type('业务邮箱 密码或授权码', 'secret-strict');
  await click(button('验证并绑定')!);
  expect(store.mail).toHaveBeenCalledWith({ kind: 'bind', accountId: 'acc-real', password: 'secret-strict' });
  expect(document.body.textContent).toContain('凭据验证通过，已绑定');

  // 6) FollowUpDialog: Esc/scrim dirty guard + in-flight close block + double-click does not restore/re-trigger
  act(() => root.unmount());
  root = createRoot(host);
  store.workspace = { id: 'ws-1', revision: 8 };
  render('m-r2');
  await click(button('生成跟进')!);
  type('说明', 'Esc测试');
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);
  const fuScrim = [...document.querySelectorAll<HTMLElement>('.mist-scrim')].at(-1)!;
  await click(fuScrim);
  expect(document.body.textContent).toContain('离开此页面？');
  await click(button('继续编辑')!);

  let resolveFu!: (v: unknown) => void;
  store.run.mockReset();
  store.run.mockImplementationOnce(() => new Promise(resolve => { resolveFu = resolve; }));
  const fuSubmit = [...document.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent?.trim() === '生成跟进').at(-1)!;
  await act(async () => { fuSubmit.click(); fuSubmit.click(); });
  expect(store.run).toHaveBeenCalledTimes(1);
  const fuDlg = [...document.querySelectorAll('[role="dialog"]')].find(el => el.textContent?.includes('建立待办'))!;
  const fuCancel = [...fuDlg.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '取消')!;
  expect(fuCancel.disabled).toBe(true);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(document.querySelector('textarea[aria-label="说明"]')).not.toBeNull();
  await act(async () => { resolveFu({ result: {} }); });
  expect(document.querySelector('textarea[aria-label="说明"]')).toBeNull();
  expect(document.body.textContent).not.toContain('离开此页面？');

  // 7) confirmSend failure retains compose.openedRevision; afterSent forwards openedRevision
  act(() => root.unmount());
  root = createRoot(host);
  store.workspace = { id: 'ws-1', revision: 11 };
  store.run.mockReset();
  store.mail.mockReset();
  setComposeIntent({ to: 'buyer@partner.test', subject: '带后置登记', afterSent: { type: 'email.flag', payload: { id: 'm-r2', flag: 'starred', value: true } } }, 'sales:ws-1:s');
  render();
  expect(host.querySelector('.mist-mail-composer')).not.toBeNull();
  store.workspace = { id: 'ws-1', revision: 19 };
  render();
  store.mail.mockRejectedValueOnce(new Error('临时网络失败'));
  await click(button('发送')!);
  await click(button('确认发送')!);
  // Send failed -> compose remains open and saving draft still uses openedRevision=11
  expect(host.querySelector('.mist-mail-composer')).not.toBeNull();
  store.run.mockRejectedValueOnce(new Error('草稿失败保留'));
  await click(button('保存草稿')!);
  expect(store.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'email.draft.save' }),
    { expectedRevision: 11 },
  );
  // Now send succeeds -> afterSent executes with openedRevision=11
  store.mail.mockResolvedValueOnce({ send: { id: 'send-after', status: 'sent' } });
  store.run.mockResolvedValueOnce({ result: {} });
  await click(button('发送')!);
  await click(button('确认发送')!);
  expect(store.run).toHaveBeenLastCalledWith(
    { type: 'email.flag', payload: { id: 'm-r2', flag: 'starred', value: true } },
    { expectedRevision: 11 },
  );
});

it('W142 Pack A: MailReviewPanel locks openedRevision (including 0) across review/submit/resolve, retains on failure, advances from receipt revision, clears on cancel/switch, and omits arg for legacy mocks', async () => {
  const s = realState() as any;
  s.orders = [{ id: 'ord-1', code: 'SO-2026-W142', customer: '测试客户' }];
  s.tasks = [{ id: 'task-w142', title: '核对', done: false, assigneeIds: ['sales'], due: '2026-10-20' }];
  const makeMsg = (id: string, submissions: any[] = []) => ({
    ...s.email.messages[0],
    id,
    example: false,
    links: [{ kind: 'order', id: 'ord-1' }],
    analysis: { id: `an-${id}`, at: ctx.now, actor: '顾言', sourceHash: 'h', category: '订单往来', summary: '摘要', fields: [{ id: 'f1', field: '数量', value: '100', source: 'body', quote: '100' }], warnings: [], truncated: false, attachmentCount: 0 },
    extractionReview: { id: `rv-${id}`, analysisId: `an-${id}`, actor: '顾言', at: ctx.now, category: '订单往来', fields: [{ id: 'f1', field: '数量', value: '100', source: 'body', quote: '100', corrected: false }], note: '' },
    extracted: [{ field: '数量', value: '100' }],
    submissions,
  });
  const m1 = makeMsg('m-w142-1', [{ at: ctx.now, actor: '顾言', link: { kind: 'order', id: 'ord-1' }, taskId: 'task-w142' }]);
  const m1Sub = makeMsg('m-w142-1', []);
  const m2 = makeMsg('m-w142-2', []);
  const exec = vi.fn();
  const paintPanel = (message: any, workspace: { id: string; revision?: number }) => {
    store.workspace = workspace;
    act(() => root.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'emails', id: message.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MailReviewPanel message={message} state={s} can locked={false} exec={exec} onOpen={vi.fn()} /></Nav.Provider></ToastProvider></MistRoot>,
    ));
  };

  // 1) review: capture revision 0 -> background bumps to 5 -> fail (null) keeps drawer & 0 -> throw keeps drawer & 0 -> cancel clears -> reopen captures 5
  paintPanel(m1, { id: 'ws-1', revision: 0 });
  await click(button('修改复核')!);
  paintPanel(m1, { id: 'ws-1', revision: 5 });
  exec.mockResolvedValueOnce(null);
  await click(button('保存复核')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.extraction.review' }), '已保存复核结果', 0);
  expect(document.body.textContent).toContain('复核邮件资料');
  exec.mockRejectedValueOnce(new Error('冲突失败'));
  await click(button('保存复核')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.extraction.review' }), '已保存复核结果', 0);
  expect(document.body.textContent).toContain('复核邮件资料');
  await click(button('取消')!);
  expect(document.body.textContent).not.toContain('复核邮件资料');
  await click(button('修改复核')!);
  exec.mockResolvedValueOnce({ result: {}, revision: 8 });
  await click(button('保存复核')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.extraction.review' }), '已保存复核结果', 5);
  expect(document.body.textContent).not.toContain('复核邮件资料');

  // 2) After receipt revision 8 while workspace prop still shows 5, resolve captures 8; background bump to 10 keeps 8; failure keeps dialog & 8
  await click(button('记录处理结果')!);
  paintPanel(m1, { id: 'ws-1', revision: 10 });
  type('处理说明', '处理说明');
  exec.mockResolvedValueOnce(null);
  await click(button('保存结果')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.extraction.resolve' }), '已记录处理结果', 8);
  expect(document.querySelector('[aria-label="处理说明"]')).not.toBeNull();
  exec.mockResolvedValueOnce({ result: {}, revision: 9 });
  await click(button('保存结果')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.extraction.resolve' }), '已记录处理结果', 8);
  expect(document.querySelector('[aria-label="处理说明"]')).toBeNull();

  // 3) submit: selection captures revision (0 boundary) -> background bump -> failure keeps target & 0 -> switch clears
  exec.mockClear();
  paintPanel(m2, { id: 'ws-2', revision: 0 });
  type('提交到业务对象', 'order:ord-1');
  paintPanel(m2, { id: 'ws-2', revision: 4 });
  exec.mockRejectedValueOnce(new Error('提交冲突'));
  await click(button('提交到业务对象')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.submitExtraction' }), '已交业务负责人处理', 0);
  expect((document.querySelector('[aria-label="提交到业务对象"]') as HTMLSelectElement).value).toBe('order:ord-1');
  exec.mockResolvedValueOnce({ result: {} });
  await click(button('提交到业务对象')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.submitExtraction' }), '已交业务负责人处理', 0);
  expect((document.querySelector('[aria-label="提交到业务对象"]') as HTMLSelectElement).value).toBe('');

  // 4) Legacy mock without workspace.revision omits 3rd arg across all 3 actions
  exec.mockClear();
  paintPanel(m1, { id: 'ws-legacy' });
  await click(button('修改复核')!);
  exec.mockResolvedValueOnce({ result: {} });
  await click(button('保存复核')!);
  expect(exec.mock.calls[0]).toHaveLength(2);
  await click(button('记录处理结果')!);
  type('处理说明', '旧 mock 说明');
  exec.mockResolvedValueOnce({ result: {} });
  await click(button('保存结果')!);
  expect(exec.mock.calls[1]).toHaveLength(2);
  paintPanel(m1Sub, { id: 'ws-legacy' });
  type('提交到业务对象', 'order:ord-1');
  exec.mockResolvedValueOnce({ result: {} });
  await click(button('提交到业务对象')!);
  expect(exec.mock.calls[2]).toHaveLength(2);

  // 5) EmailsPage end-to-end forwarding: openedRevision=0 reaches workspace.run even after background bump to 4
  act(() => root.unmount());
  root = createRoot(host);
  store.state = s;
  const targetMsg = store.state!.email.messages[0];
  targetMsg.example = false;
  targetMsg.analysis = { id: 'an-e2e', at: ctx.now, actor: '顾言', sourceHash: 'h', category: '订单往来', summary: '摘要', fields: [{ id: 'f1', field: '数量', value: '50', source: 'body', quote: '50' }], warnings: [], truncated: false, attachmentCount: 0 };
  store.workspace = { id: 'ws-e2e', revision: 0 };
  store.run.mockReset().mockResolvedValue({ result: {}, revision: 1 });
  render(targetMsg.id);
  await click(button('复核资料')!);
  store.workspace = { id: 'ws-e2e', revision: 4 };
  render(targetMsg.id);
  await click(button('保存复核')!);
  expect(store.run).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'email.extraction.review' }),
    { expectedRevision: 0 },
  );
});

it('W142 Pack A R2: guards in-flight close, syncs/clears submitRevisionRef on review/analyze/resolve, consumes missing/invalid receipt revisions, takes max workspace revision, and clears on scope switches', async () => {
  const s = realState() as any;
  s.orders = [{ id: 'ord-1', code: 'SO-2026-R2', customer: '测试客户' }];
  s.tasks = [{ id: 'task-r2', title: '核对', done: false, assigneeIds: ['sales'], due: '2026-10-20' }];
  const makeMsg = (id: string, submissions: any[] = []) => ({
    ...s.email.messages[0],
    id,
    example: false,
    links: [{ kind: 'order', id: 'ord-1' }],
    analysis: { id: `an-${id}`, at: ctx.now, actor: '顾言', sourceHash: 'h', category: '订单往来', summary: '摘要', fields: [{ id: 'f1', field: '数量', value: '100', source: 'body', quote: '100' }], warnings: [], truncated: false, attachmentCount: 0 },
    extractionReview: { id: `rv-${id}`, analysisId: `an-${id}`, actor: '顾言', at: ctx.now, category: '订单往来', fields: [{ id: 'f1', field: '数量', value: '100', source: 'body', quote: '100', corrected: false }], note: '' },
    extracted: [{ field: '数量', value: '100' }],
    submissions,
  });
  const m1 = makeMsg('m-r2-1', [{ at: ctx.now, actor: '顾言', link: { kind: 'order', id: 'ord-1' }, taskId: 'task-r2' }]);
  const m2 = makeMsg('m-r2-2', []);
  const exec = vi.fn();
  const paintPanel = (message: any, workspace: { id: string; revision?: number }) => {
    store.workspace = workspace;
    act(() => root.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'emails', id: message.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}><MailReviewPanel message={message} state={s} can locked={false} exec={exec} onOpen={vi.fn()} /></Nav.Provider></ToastProvider></MistRoot>,
    ));
  };

  // 1) save() in-flight: Cancel disabled, Select disabled, Esc blocked, drawer & reviewRevisionRef retained
  let finishSave!: (v: unknown) => void;
  paintPanel(m1, { id: 'ws-r2', revision: 3 });
  await click(button('修改复核')!);
  exec.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
  await click(button('保存复核')!);
  const reviewCancel = [...document.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent?.trim() === '取消').at(-1)!;
  expect(reviewCancel.disabled).toBe(true);
  expect((document.querySelector('[aria-label="提交到业务对象"]') as HTMLSelectElement).disabled).toBe(true);
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  await click(reviewCancel);
  expect(document.body.textContent).toContain('复核邮件资料');
  await act(async () => { finishSave(null); });
  expect(document.body.textContent).toContain('复核邮件资料');
  exec.mockResolvedValueOnce({ result: {}, revision: 8 });
  await click(button('保存复核')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.extraction.review' }), '已保存复核结果', 3);

  // 2) Math.max: workspace.revision (12) > lastReceiptRevisionRef (8) must use 12 (never regress to 8)
  paintPanel(m1, { id: 'ws-r2', revision: 12 });
  await click(button('修改复核')!);
  exec.mockResolvedValueOnce({ result: {}, revision: 13 });
  await click(button('保存复核')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.extraction.review' }), '已保存复核结果', 12);

  // 3) Select target -> review save clears target & submitRevisionRef -> analyze clears target & submitRevisionRef -> reselect -> resolve advances submitRevisionRef -> submit uses 15
  paintPanel(m1, { id: 'ws-r2', revision: 13 });
  type('提交到业务对象', 'order:ord-1');
  await click(button('修改复核')!);
  exec.mockResolvedValueOnce({ result: {}, revision: 14 });
  await click(button('保存复核')!);
  expect((document.querySelector('[aria-label="提交到业务对象"]') as HTMLSelectElement).value).toBe('');

  type('提交到业务对象', 'order:ord-1');
  store.mail.mockResolvedValueOnce({ ok: true, revision: 15 });
  await click(button('重新整理')!);
  await click(button('开始整理')!);
  expect((document.querySelector('[aria-label="提交到业务对象"]') as HTMLSelectElement).value).toBe('');

  type('提交到业务对象', 'order:ord-1');
  await click(button('记录处理结果')!);
  type('处理说明', '先处理待办');
  exec.mockResolvedValueOnce({ result: {}, revision: 16 });
  await click(button('保存结果')!);
  exec.mockResolvedValueOnce({ result: {}, revision: 17 });
  await click(button('提交到业务对象')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.submitExtraction' }), '已交业务负责人处理', 16);

  // 4) First write commits with missing/invalid receipt revision while workspace.revision lags -> next write omits expectedRevision until workspace advances
  exec.mockClear();
  paintPanel(m2, { id: 'ws-r2-lag', revision: 5 });
  await click(button('修改复核')!);
  exec.mockResolvedValueOnce({ result: {} }); // missing revision
  await click(button('保存复核')!);
  expect(exec.mock.calls[0][2]).toBe(5);
  await click(button('修改复核')!);
  exec.mockResolvedValueOnce({ result: {}, revision: -1 as any }); // invalid revision while ws still 5
  await click(button('保存复核')!);
  expect(exec.mock.calls[1]).toHaveLength(2);
  type('提交到业务对象', 'order:ord-1');
  exec.mockResolvedValueOnce({ result: {} });
  await click(button('提交到业务对象')!);
  expect(exec.mock.calls[2]).toHaveLength(2);
  paintPanel(m2, { id: 'ws-r2-lag', revision: 6 }); // workspace finally advances past consumed 5
  type('提交到业务对象', 'order:ord-1');
  exec.mockResolvedValueOnce({ result: {}, revision: 7 });
  await click(button('提交到业务对象')!);
  expect(exec.mock.calls[3][2]).toBe(6);

  // 5) resolve dialog cancel clears captured revision + in-flight close blocked
  exec.mockClear();
  paintPanel(m1, { id: 'ws-r2-dlg', revision: 2 });
  await click(button('记录处理结果')!);
  paintPanel(m1, { id: 'ws-r2-dlg', revision: 9 });
  await click(button('取消')!);
  expect(document.querySelector('[aria-label="处理说明"]')).toBeNull();
  await click(button('记录处理结果')!);
  type('处理说明', '重开说明');
  let finishResolve!: (v: unknown) => void;
  exec.mockImplementationOnce(() => new Promise(resolve => { finishResolve = resolve; }));
  await click(button('保存结果')!);
  const resolveCancel = [...document.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent?.trim() === '取消').at(-1)!;
  expect(resolveCancel.disabled).toBe(true);
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  await click(resolveCancel);
  expect(document.querySelector('[aria-label="处理说明"]')).not.toBeNull();
  await act(async () => { finishResolve({ result: {}, revision: 10 }); });
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.extraction.resolve' }), '已记录处理结果', 9);
  expect(document.querySelector('[aria-label="处理说明"]')).toBeNull();

  // 6) m.id, session.user?.id, and workspace?.id switches clear consumed/receipt/dialog revisions
  exec.mockClear();
  paintPanel(m1, { id: 'ws-sw-1', revision: 20 });
  await click(button('修改复核')!);
  exec.mockResolvedValueOnce({ result: {}, revision: 25 });
  await click(button('保存复核')!);
  // Switch m.id -> revision 3 must NOT be masked by m1's receipt 25
  paintPanel(m2, { id: 'ws-sw-1', revision: 3 });
  await click(button('修改复核')!);
  exec.mockResolvedValueOnce({ result: {} }); // consumes 3 on m2
  await click(button('保存复核')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.extraction.review' }), '已保存复核结果', 3);
  // Switch session.userId -> consumed 3 cleared, revision 3 sent again
  session.userId = 'other-user';
  paintPanel(m2, { id: 'ws-sw-1', revision: 3 });
  await click(button('修改复核')!);
  exec.mockResolvedValueOnce({ result: {} }); // consumes 3 for other-user
  await click(button('保存复核')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.extraction.review' }), '已保存复核结果', 3);
  // Switch workspace.id -> consumed 3 cleared, revision 3 sent again
  paintPanel(m2, { id: 'ws-sw-2', revision: 3 });
  await click(button('修改复核')!);
  exec.mockResolvedValueOnce({ result: {}, revision: 4 });
  await click(button('保存复核')!);
  expect(exec).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'email.extraction.review' }), '已保存复核结果', 3);
});

it('W168: shows inline error banners in FollowUpDialog and MailReviewPanel dialogs/drawer, closes SendConfirmDialog on unexpected throw, fixes star aria-label, and preserves business labels in en-US', async () => {
  // 1) FollowUpDialog clears stale page error on open and shows inline bad banner on failure
  const s = realState() as any;
  s.email.messages = [{
    ...s.email.messages[0],
    id: 'm-w168',
    starred: false,
    links: [{ kind: 'customer', id: 'cust-w168' }],
    analysis: { id: 'an-w168', summary: '摘要', category: '询价', fields: [{ id: 'f1', field: '数量', value: '500', quote: '500 pcs' }], warnings: [], attachmentCount: 0, truncated: false, at: '2026-10-01T10:00:00.000Z' },
    extractionReview: { id: 'rv-w168', analysisId: 'an-w168', category: '询价', fields: [{ id: 'f1', field: '数量', value: '500', quote: '500 pcs', corrected: false }], note: '', actor: '业务员', at: '2026-10-01T10:05:00.000Z' },
    extracted: [{ field: '数量', value: '500' }],
    submissions: [{ taskId: 'task-w168', link: { kind: 'customer', id: 'cust-w168' }, actor: '业务员', at: '2026-10-01T10:06:00.000Z', review: { id: 'rv-w168', fields: [], note: '' }, resolution: null }],
  }];
  s.customers = [{ id: 'cust-w168', name: '星标' }, { id: 'cust-w168-b', name: '确认关闭' }];
  s.members = [{ userId: 'sales', name: '星标' }];
  s.orders = [{ id: 'ord-w168', code: 'SO-W168', customer: '星标' }];
  s.tasks = [{ id: 'task-w168', title: '核对', due: '2026-10-10', done: false, assigneeIds: ['sales'] }];
  store.state = s;
  render('m-w168');

  // Unstarred button avoids '星标': 'Starred'
  const starBtn = host.querySelector<HTMLButtonElement>('button[aria-pressed="false"][aria-label="标记星标"]');
  expect(starBtn).not.toBeNull();
  expect(starBtn!.title).toBe('标记星标');

  // FollowUpDialog inline failure + clear on reopen
  store.run.mockRejectedValueOnce(new Error('跟进保存失败原因'));
  await click(button('生成跟进')!);
  await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '生成跟进').at(-1)!);
  const fuDlg = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => el.textContent?.includes('建立待办'))!;
  expect(fuDlg).toBeDefined();
  expect(fuDlg.textContent).toContain('跟进保存失败原因');
  await click([...fuDlg.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '取消')!);
  await click(button('生成跟进')!);
  const fuDlgReopen = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(el => el.textContent?.includes('建立待办'))!;
  expect(fuDlgReopen.textContent).not.toContain('跟进保存失败原因');
  await click([...fuDlgReopen.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '取消')!);

  // 2) SendConfirmDialog closes when confirmSend throws unexpectedly inside sendInput/reportSend
  store.mail.mockReset();
  store.mail.mockResolvedValueOnce({ send: { id: 'send-w168', get status() { throw new Error('意外回执异常'); } } });
  const origError = console.error;
  console.error = vi.fn();
  try {
    render('m-w168');
    await click(host.querySelector('[data-ai-guide="emails.compose"]')!);
    type('收件人', 'buyer@example.invalid');
    type('主题', '意外异常测试');
    await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '发送').at(-1)!);
    expect([...document.querySelectorAll('[role="dialog"]')].some(el => el.textContent?.includes('确认发送'))).toBe(true);
    await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '确认发送').at(-1)!);
    await act(async () => { await Promise.resolve(); });
    expect([...document.querySelectorAll('[role="dialog"]')].some(el => el.textContent?.includes('确认发送'))).toBe(false);
    expect(host.textContent).toContain('意外回执异常');
  } finally {
    console.error = origError;
  }

  // Also verify callMail failure closes SendConfirmDialog and shows error
  store.mail.mockRejectedValueOnce(new Error('网络中断'));
  await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '发送').at(-1)!);
  expect([...document.querySelectorAll('[role="dialog"]')].some(el => el.textContent?.includes('确认发送'))).toBe(true);
  await click([...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '确认发送').at(-1)!);
  await act(async () => { await Promise.resolve(); });
  expect([...document.querySelectorAll('[role="dialog"]')].some(el => el.textContent?.includes('确认发送'))).toBe(false);
  expect(host.textContent).toContain('网络中断');

  // 3) en-US preserveLabel on FollowUpDialog members, MessageDetail link options, linked TextLink, and MailReviewPanel submit picker
  act(() => root.unmount());
  root = createRoot(host);
  setInterfaceLanguage('en-US');
  await ensureEnglishCatalogue();
  render('m-w168');
  const linkSelect = host.querySelector<HTMLSelectElement>('select[aria-label="Associated object"]');
  expect(linkSelect).not.toBeNull();
  expect([...linkSelect!.options].map(o => o.textContent)).toContain('SO-W168 · 星标');
  // Linked business object TextLink renders raw label without uiText translation ('星标', not 'Starred')
  const linkedObjLink = [...host.querySelectorAll<HTMLElement>('.mist-mail-link button, .mist-mail-link a')].find(el => el.textContent === '星标');
  expect(linkedObjLink).toBeDefined();
  // FollowUpDialog member name stays '星标' (not 'Starred')
  await click(button('Generate follow-up')!);
  const fuDlgEn = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(fuDlgEn).not.toBeNull();
  const ownerSelect = fuDlgEn!.querySelector<HTMLSelectElement>('select')!;
  expect(ownerSelect).not.toBeNull();
  expect([...ownerSelect.options].map(o => o.textContent)).toContain('星标');
  await click([...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Cancel')!);

  // 4) MailReviewPanel Drawer & Dialog inline error banners (static failure snapshot, no live cross-talk) + submitFailure clear + preserveLabel
  setInterfaceLanguage('zh-CN');
  const exec = vi.fn();
  let lastExecFailure = { seq: 1, message: '无关旧错' };
  const getLastExecFailure = () => lastExecFailure;
  const sPanel = { ...s, email: { ...s.email, messages: [{ ...s.email.messages[0], links: [{ kind: 'customer', id: 'cust-w168' }], submissions: [{ taskId: 'task-w168', link: { kind: 'customer', id: 'cust-w168' }, actor: '业务员', at: '2026-10-01T10:06:00.000Z', review: { id: 'rv-other', fields: [], note: '' }, resolution: null }] }] } };
  const paintReview = (msg = sPanel.email.messages[0]) => act(() => root.render(
    <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'emails', id: 'm-w168' }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
      <MailReviewPanel message={msg} state={sPanel} can locked={false} getLastExecFailure={getLastExecFailure} exec={exec} onOpen={vi.fn()} />
    </Nav.Provider></ToastProvider></MistRoot>,
  ));

  // Drawer: exec rejects -> banner shown inside drawer; reopen clears
  paintReview();
  await click(button('修改复核')!);
  exec.mockRejectedValueOnce(new Error('复核冲突409'));
  await click(button('保存复核')!);
  const drawer = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(drawer.textContent).toContain('复核冲突409');
  await click([...drawer.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '取消')!);
  await click(button('修改复核')!);
  expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain('复核冲突409');
  // Drawer: exec returns null WITHOUT advancing seq -> falls back to generic message, never leaks '无关旧错'
  exec.mockResolvedValueOnce(null);
  await click(button('保存复核')!);
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('复核结果未保存');
  expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain('无关旧错');
  // Drawer: exec returns null AND advances seq -> captures exact message statically; later clearing lastExecFailure must NOT wipe Banner
  exec.mockImplementationOnce(async () => { lastExecFailure = { seq: 2, message: '服务端返回409' }; return null; });
  await click(button('保存复核')!);
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('服务端返回409');
  lastExecFailure = { seq: 3, message: '' };
  paintReview();
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('服务端返回409');
  await click([...document.querySelector('[role="dialog"]')!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '取消')!);

  // submitFailure clears after successful save and after successful analyze (check inline Banner, not transient Toast)
  const panelBannersText = () => [...host.querySelectorAll('.mist-banner')].map(el => el.textContent || '').join('\n');
  const submitSelectZh = document.querySelector<HTMLSelectElement>('select[aria-label="提交到业务对象"]')!;
  act(() => {
    submitSelectZh.value = 'customer:cust-w168';
    submitSelectZh.dispatchEvent(new Event('change', { bubbles: true }));
  });
  exec.mockRejectedValueOnce(new Error('提交失败提示'));
  await click(button('提交到业务对象')!);
  expect(panelBannersText()).toContain('提交失败提示');
  // Successful save clears submitFailure
  await click(button('修改复核')!);
  exec.mockResolvedValueOnce({ result: {} });
  await click(button('保存复核')!);
  expect(panelBannersText()).not.toContain('提交失败提示');
  // Set submitFailure again, then successful analyze clears it
  act(() => {
    const sel = document.querySelector<HTMLSelectElement>('select[aria-label="提交到业务对象"]')!;
    sel.value = 'customer:cust-w168';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  exec.mockRejectedValueOnce(new Error('提交再次失败'));
  await click(button('提交到业务对象')!);
  expect(panelBannersText()).toContain('提交再次失败');
  store.mail.mockResolvedValueOnce({ ok: true });
  await click(button('重新整理')!);
  await click(button('开始整理')!);
  expect(panelBannersText()).not.toContain('提交再次失败');

  // Dialog: handling reject -> banner shown inside dialog; reopen clears
  await click(button('记录处理结果')!);
  type('处理说明', '完成核对');
  exec.mockRejectedValueOnce(new Error('处理保存异常'));
  await click(button('保存结果')!);
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('处理保存异常');
  await click([...document.querySelector('[role="dialog"]')!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '取消')!);
  await click(button('记录处理结果')!);
  expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain('处理保存异常');
  await click([...document.querySelector('[role="dialog"]')!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '取消')!);

  // Submit picker preserveLabel in en-US
  setInterfaceLanguage('en-US');
  await ensureEnglishCatalogue();
  paintReview();
  const submitSelect = document.querySelector<HTMLSelectElement>('select[aria-label="Submit to business object"]')!;
  expect([...submitSelect.options].map(o => o.textContent)).toContain('Customer · 星标');
});

it('W5-C: gates empty-mailbox 打开邮箱账号 strictly on emails:write and shows read-only hint otherwise', () => {
  const s = realState() as any;
  s.email.accounts = [];
  s.email.messages = [];
  s.email.drafts = [];
  s.email.sends = [];
  store.state = s;
  session.denied = new Set(['emails:write']);
  render();
  expect(button('打开邮箱账号')).toBeUndefined();
  expect(host.textContent).toContain('当前账号仅只读，请联系业务接入邮箱');

  session.denied = new Set();
  render();
  expect(button('打开邮箱账号')).toBeTruthy();
});
