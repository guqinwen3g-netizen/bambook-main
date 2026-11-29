import { createHash, randomUUID } from 'node:crypto';
import type {AgentTaskIntentRef,AgentTaskIssueCode,AgentTaskQuestion,AgentTaskView,AttachmentScopeCorrection} from '../shared/mistAgentTasks';
import type { MarketQuotation } from '../shared/mistMarket';
import { splitTaskRequest } from '../shared/mistTaskHistoryText';
import { officeKind, taskAttachmentLabels, taskWorkbookChoices, taskPdfChoices, isTaskPdf, PDF_VISUAL_PAGE_LIMIT, type PdfVisualCandidate, PDF_SELECTION_QUESTION, WORKBOOK_SELECTION_QUESTION, WORKSHEET_NAME_QUESTION, isWorksheetNameQuestion } from '../shared/mistTaskAttachments';
import type { PdfPageTextSpan } from './agentFileText';
import { isFileTextCursor, type PdfPageRange, type PdfPageScope } from './agentFileWindow';
import type{ResponseLocale}from'./responseLanguage';
import {taskHistoryQueryRefs} from './agentTaskIntentRefs';
import type { DueOrderSummary } from './agentDueOrderScope';
import { resolveMultiWorkbookReadScope, type MultiWorkbookReadScope } from './agentWorkbookReadScope';

export type PlatformTaskPlan={name:string;arguments:Record<string,unknown>;progress?:string;providedMaterialsOnly?:true};
export type PlatformTaskStep={id:string;plan:PlatformTaskPlan;result?:unknown;at:string;completedAt?:string;compacted?:boolean;compactedQueryRefs?:AgentTaskIntentRef[]|null;prefetched?:true;modelTurnAt?:number};
export type PlatformTaskProgress={steps:PlatformTaskStep[];nextRunAt:number;modelFallbackAt?:number;requiresRead?:boolean;requiresReadBeforeWrite?:boolean;checkpointBeforeIssue?:string;unavailableOriginalId?:string;originalRestored?:true;retryAt?:number;providerRetryAt?:number;failures?:number;issue?:AgentTaskIssueCode;waitingForModelQuota?:true};
export const PLATFORM_TASK_TURN_LIMIT=60;
export const PLATFORM_TASK_DRAFT_LINE_PREFETCH_LIMIT=4;
export const ATTACHMENT_PREFETCH_CHARS=3500;
export const PLATFORM_TASK_RESULT_LIMIT=160_000;
export type PlatformTaskContext={task:AgentTaskView;attachmentReadScopes?:readonly TaskAttachmentReadScope[];workbookChoices?:ReadonlyMap<string,string>;locale:ResponseLocale;businessAt?:string;hasTaskHistory?:boolean;providedMaterialsOnly?:boolean;dueOrderSummary?:DueOrderSummary;taskReadRefs:AgentTaskIntentRef[];requiresRead:boolean;requiresReadBeforeWrite?:boolean;proposalReadBack?:{proposalId:string;outcome:'confirmed'|'rejected';ref:AgentTaskIntentRef;stepOffset:number;orderLineIds?:string[]};steps:PlatformTaskStep[];decisions:Array<{id:string;state:string;note?:string;produced?:{fileId:string;fileName:string}}>};
const names=new Set(['bambook_task','bambook_query','bambook_get','bambook_get_orders','bambook_related','bambook_commands','bambook_preview','bambook_execute','bambook_audit','bambook_mail_receiving','bambook_file_text']);

/** Recognize an explicit source limit in the owner's current request. */
export function requestsProvidedMaterialsOnly(instructions:string):boolean {
  const request=splitTaskRequest(instructions).normalize('NFKC')
    .replace(/```[\s\S]*?```|^\s*>[^\n]*|“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gm,' ')
    // The speech transcript can attach the homophone for 只 to the preceding clause.
    .replace(/(核对|确认)[只之][。.,，\s]+用(?=我(?:本轮)?提供)/gu,'$1。只用');
  return /(?:^|[。！？；，.,!?;\n])\s*(?:请\s*)?(?:只|仅)\s*(?:用|使用|根据|依据|基于)\s*(?:我(?:本轮)?提供的?|本轮提供的?|已提供的?|我口述的?|本轮口述的?)\s*(?:模拟)?\s*(?:数据|资料|材料|信息|事实|附件)(?=$|[，。；！？,:;.?!(\s])/u.test(request)
    || /(?:^|[.!?;\n])\s*(?:please\s+)?(?:only\s+(?:use|rely on)|(?:use|rely on)\s+only)\s+(?:the\s+)?(?:data|material[s]?|facts|information|attachments)\s+(?:I (?:provided|supplied)|(?:provided|supplied) in this (?:turn|request))\b/i.test(request);
}

function assignsPlatformRequestId(name:string,args:Record<string,unknown>){
  return name==='bambook_execute'||name==='bambook_task'&&args.action!=='status';
}

/** Persist an observable tool decision, never private reasoning or provider credentials. */
export function parsePlatformTaskPlan(text:string):PlatformTaskPlan{
  if(typeof text!=='string'||text.length>30_000)throw Error('MODEL_PLAN_INVALID');
  const raw=text.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'');let value:any;
  try{value=JSON.parse(raw);}catch{throw Error('MODEL_PLAN_INVALID');}
  if(!value||typeof value!=='object'||Array.isArray(value)||!names.has(value.name)||!value.arguments||typeof value.arguments!=='object'||Array.isArray(value.arguments))throw Error('MODEL_PLAN_INVALID');
  const assignsRequestId=assignsPlatformRequestId(value.name,value.arguments);
  // A redundant envelope ID can be dropped only for tools that get a server ID.
  if(Object.keys(value).some(key=>!['name','arguments','progress'].includes(key)
    &&!(key==='requestId'&&assignsRequestId&&typeof value.requestId==='string')))throw Error('MODEL_PLAN_INVALID');
  if('workspaceId'in value.arguments||'taskId'in value.arguments)throw Error('MODEL_PLAN_SCOPE');
  if(value.name==='bambook_task'&&!['status','checkpoint','question','wait','finish'].includes(value.arguments.action))throw Error('MODEL_PLAN_INVALID');
  const args={...value.arguments};
  if(assignsRequestId)delete args.requestId;
  let rawProgress:unknown=value.progress;
  if(value.name==='bambook_task'&&args.action==='question'&&typeof args.progress==='string'){
    if(!('progress'in value))rawProgress=args.progress;
    delete args.progress;
  }
  const progress=typeof rawProgress==='string'&&!/\b(?:bma1|bmc1|bmt1)_[A-Za-z0-9_-]+|\b(?:Bearer\s+|sk-)[A-Za-z0-9_-]{8,}/i.test(rawProgress)
    ? rawProgress.replace(/[\u0000-\u001f\u007f\s]+/gu,' ').trim().slice(0,240) : '';
  return{name:value.name,arguments:args,...(progress?{progress}:{})};
}
export function newPlatformTaskStep(plan:PlatformTaskPlan,now:number):PlatformTaskStep{
  const id='platform_'+randomUUID();return{id,plan:{...plan,arguments:{...plan.arguments,...(assignsPlatformRequestId(plan.name,plan.arguments)?{requestId:id}:{})}},at:new Date(now).toISOString()};
}
export const PLATFORM_TASK_ATTACHMENT_PREFIX = 'attachment_';

/** Attachment order remains fixed for a task, so these model-only handles survive a resume. */
export function platformTaskAttachmentHandles(attachments: AgentTaskView['attachments'] = []): ReadonlyMap<string, string> {
  return new Map(attachments.map((file, index) => [file.id, `${PLATFORM_TASK_ATTACHMENT_PREFIX}${index + 1}`]));
}

const escapeAttachmentName = (value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

function taskAttachmentNames(attachments:NonNullable<AgentTaskView['attachments']>) {
  const labels=taskAttachmentLabels(attachments);
  const names=[...new Set([...attachments.map(file=>file.name),...labels])].sort((a,b)=>b.length-a.length);
  const pattern=names.length?new RegExp(
    '(?<![A-Za-z0-9_./-])(?:'+names.map(escapeAttachmentName).join('|')+')(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9]|[（(]\\d+)','gu',
  ):undefined;
  return (text:string) => {
    if(!pattern)return [];
    const normalized=text.replace(/(\.[a-z0-9]+)\((\d+)\)/gi,'$1（$2）');
    return [...normalized.matchAll(pattern)].map(([name])=>
      attachments.filter((file,index)=>file.name===name||labels[index]===name));
  };
}

type PdfChoice = {question:string;ids:string[]};
type PdfSelection = {
  pdfRanges: Map<string,PdfPageScope>;
  pdfVisualRanges: Map<string,PdfPageScope>;
  confirmedPdfChoices: Set<string>;
  pdfChoice?: PdfChoice;
  pdfScopeConflict?: boolean;
};

function mergePdfRanges(ranges:readonly PdfPageRange[]):PdfPageScope {
  const windows:PdfPageRange[]=[];
  for(const range of [...ranges].sort((a,b)=>a.from-b.from||a.to-b.to)){
    const previous=windows.at(-1);
    if(previous&&range.from<=previous.to+1)previous.to=Math.max(previous.to,range.to);
    else windows.push({...range});
  }
  return windows.length===1?windows[0]:{from:windows[0].from,to:windows.at(-1)!.to,windows};
}

const CHINESE_PDF_LIST_ITEM=/^[ \t]*(?:、|，|,|和|与|以及|及)[ \t]*(?:第[ \t]*)?([1-9]\d*)(?:[ \t]*(?:页[ \t]*)?(?:至|到|[-–—])[ \t]*(?:第[ \t]*)?([1-9]\d*))?(?:[ \t]*页|(?=[ \t]*(?:$|[。；;、，,]|和|与|以及|及|或)))/u;
const ENGLISH_PDF_LIST_ITEM=/^[ \t]*(?:,[ \t]*(?:and[ \t]+)?|and[ \t]+)(?:pages?[ \t]+)?([1-9]\d*)\b(?:[ \t]*(?:to|[-–—])[ \t]*([1-9]\d*)\b)?/iu;
const CHINESE_WIDER_PDF=/^[ \t]*(?:之?[前后]|以[前后外]|之外|起|开始|往[前后]|及其后|(?:和|与|及|以及|或|至|到|[、，,–—/-])[ \t]*(?:(?:第[ \t]*)?[0-9]|末页|最后))/u;
const ENGLISH_WIDER_PDF=/^[ \t]*(?:(?:and|or|to|through|[–—/,-])[ \t]*(?:(?:page[ \t]+)?[0-9]|later|earlier)|onward|before|after)/iu;

function readPdfPageList(first:PdfPageRange,tail:string,item:RegExp,wider:RegExp) {
  const ranges=[first];
  for(let match=item.exec(tail);match;match=item.exec(tail)){
    const from=Number(match[1]);
    ranges.push({from,to:Number(match[2]??match[1])});
    tail=tail.slice(match[0].length);
  }
  return {ranges,tail,invalid:wider.test(tail)};
}

function attachmentScopeRequest(instructions:string) {
  // A request to inspect an original after it arrives still governs that
  // original once the owner adds it to the task.
  return splitTaskRequest(instructions).replace(/(^|[。；;，,\n])[ \t]*收到(?:原件|附件|文件)?后[ \t]*[，,]?[ \t]*/gu,'$1');
}

function pdfSelection(attachments:AgentTaskView['attachments']=[],instructions='',questions:readonly AgentTaskQuestion[]=[]):PdfSelection {
  const pdfRanges=new Map<string,PdfPageScope>(),pdfVisualRanges=new Map<string,PdfPageScope>();
  const confirmedPdfChoices=new Set<string>();
  const request=attachmentScopeRequest(instructions);
  const files=attachments.filter(isTaskPdf);
  if(!files.length)return {pdfRanges,pdfVisualRanges,confirmedPdfChoices};
  const namesIn=taskAttachmentNames(attachments);
  const pdfIds=new Set(files.map(file=>file.id));
  const bind=(match:RegExpMatchArray,list:ReturnType<typeof readPdfPageList>)=>{
    const index=match.index??0;
    const suffix=list.tail.split(/[。；;！？!?，,\n]|\.(?=\s|$)/u,1)[0];
    const clause=match[0]+' '+suffix;
    const mentioned=namesIn(clause).flat();
    const ids=[...new Set(mentioned.filter(file=>pdfIds.has(file.id)).map(file=>file.id))];
    const binding={index,ranges:list.ranges,invalid:list.invalid,visual:/目视|按图片|\bvisually[ \t]+inspect\b/i.test(match[0])};
    if(ids.length)return {...binding,ids,confirm:ids.length>1};
    const namedPdf= /[^\s。；;，,]+\.pdf\b/iu.test(clause);
    if(mentioned.length&&!namedPdf)return;
    if(namedPdf||files.length>1)return {...binding,ids:[...pdfIds],confirm:true};
    if(attachments.length===1||/\bpdf\b/i.test(clause))return {...binding,ids:[files[0].id],confirm:false};
  };
  const chinese=[...request.matchAll(/(?:^|[。；;，,\n])[ \t]*(?:(?:本次|这次|请)[ \t]*){0,2}(?:(?:(?:只|仅)[ \t]*)?(?:目视|按图片)[ \t]*(?:读取|阅读|核对|查看|检查|读|看)|(?:只|仅)[ \t]*(?:读取|阅读|核对|查看|检查|读|看))[^。；;，,\n]{0,32}?(?:前[ \t]*([1-9]\d*)[ \t]*页|第[ \t]*([1-9]\d*)(?:[ \t]*(?:页[ \t]*)?(?:至|到|[-–—])[ \t]*第?[ \t]*([1-9]\d*))?(?:[ \t]*页|(?=[ \t]*(?:、|，|,|和|与|及|以及)[ \t]*(?:第[ \t]*)?[1-9]\d*[^。；;\n]{0,32}页)))/gu)];
  const english=[...request.matchAll(/(?:^|[.;,\n])[ \t]*(?:please[ \t]+)?(?:only[ \t]+(?:read|check|review)|(?:read|check|review)[ \t]+only|visually[ \t]+inspect)[ \t]+(?:the[ \t]+)?(?:first[ \t]+([1-9]\d*)[ \t]+pages?\b|pages?[ \t]+([1-9]\d*)\b(?:[ \t]*(?:to|[-–—])[ \t]*([1-9]\d*)\b)?|([1-9]\d*)(?:st|nd|rd|th)[ \t]+page\b)/gi)];
  const tailAfter=(match:RegExpMatchArray)=>request.slice((match.index??0)+match[0].length);
  const ranges=[
    ...chinese.map(match=>{
      const [,first,start,end]=match;
      return bind(match,readPdfPageList({from:first?1:Number(start),to:Number(first??end??start)},
        tailAfter(match),CHINESE_PDF_LIST_ITEM,CHINESE_WIDER_PDF));
    }),
    ...english.map(match=>{
      const [,first,start,end,ordinal]=match;
      return bind(match,readPdfPageList({from:first?1:Number(start??ordinal),to:Number(first??end??start??ordinal)},
        tailAfter(match),ENGLISH_PDF_LIST_ITEM,ENGLISH_WIDER_PDF));
    }),
  ];
  const bindings=ranges.flatMap(range=>range?[range]:[]).sort((a,b)=>a.index-b.index);
  const removed=new Set<string>();
  for(const [index,{ranges,ids,confirm,invalid,visual}] of bindings.entries()){
    if(invalid||ranges.some(({from,to})=>!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>to||to>1_000_000))
      return {pdfRanges,pdfVisualRanges,confirmedPdfChoices,pdfScopeConflict:true};
    let selected=ids[0];
    if(confirm){
      const planned=mergePdfRanges(ranges);
      const pages=(planned.windows??[planned]).map(({from,to})=>from===to?String(from):from+'–'+to).join('、');
      const question=bindings.length===1?PDF_SELECTION_QUESTION:`选择第 ${pages} 页对应的 PDF（第 ${index+1} 处）`;
      const answer=[...questions].reverse().find(q=>q.question===question&&q.answeredAt)?.answer?.trim();
      const name=answer?.replace(/(\.pdf)\((\d+)\)/gi,'$1（$2）');
      const choices=taskPdfChoices(attachments,ids).filter(({label})=>label===name);
      if(choices.length!==1)return {pdfRanges,pdfVisualRanges,confirmedPdfChoices,pdfChoice:{question,ids}};
      selected=choices[0].file.id;
      for(const id of ids)if(id!==selected)removed.add(id);
    }
    const previous=pdfRanges.get(selected);
    pdfRanges.set(selected,mergePdfRanges([...(previous?.windows??(previous?[previous]:[])),...ranges]));
    if(visual){
      const priorVisual=pdfVisualRanges.get(selected);
      pdfVisualRanges.set(selected,mergePdfRanges([...(priorVisual?.windows??(priorVisual?[priorVisual]:[])),...ranges]));
    }
  }
  for(const id of removed)if(!pdfRanges.has(id))confirmedPdfChoices.add(id);
  return {pdfRanges,pdfVisualRanges,confirmedPdfChoices};
}

function worksheetRowsAt(text:string,english:boolean){
  const row=english
    ? /^[ \t]*rows?[ \t]+([1-9]\d*)(?:[ \t]*(?:to|[-–—])[ \t]*([1-9]\d*))?\b/i
    : /^[ \t]*(?:的[ \t]*)?第[ \t]*([1-9]\d*)(?:[ \t]*(?:行[ \t]*)?(?:至|到|[-–—])[ \t]*第?[ \t]*([1-9]\d*))?(?:[ \t]*行|(?=[ \t]*(?:、|，|,|和|及|与)[ \t]*(?:第[ \t]*)?[1-9]\d*[^。；\n]{0,28}行))/u;
  const first=row.exec(text);
  if(!first)return {ranges:[],invalid:(english?/^[ \t]*rows?[ \t]+[0-9]/i:/^[ \t]*(?:的[ \t]*)?第[ \t]*[0-9][^。；\n]{0,32}行/u).test(text)};
  const item=english
    ? /^[ \t]*(?:,[ \t]*(?:and[ \t]+)?|and[ \t]+)(?:rows?[ \t]+)?([1-9]\d*)(?:[ \t]*(?:to|[-–—])[ \t]*([1-9]\d*))?\b/i
    : /^[ \t]*(?:、|和|及|与|，|,)[ \t]*(?:第[ \t]*)?([1-9]\d*)(?:[ \t]*(?:行[ \t]*)?(?:至|到|[-–—])[ \t]*第?[ \t]*([1-9]\d*))?(?:[ \t]*行|(?=[ \t]*(?:、|，|,|和|及|与)[ \t]*(?:第[ \t]*)?[1-9]\d*[^。；\n]{0,28}行))/u;
  const ranges=[{from:Number(first[1]),to:Number(first[2]??first[1])}];
  let rest=text.slice(first[0].length);
  for(let next=item.exec(rest);next;next=item.exec(rest)){
    ranges.push({from:Number(next[1]),to:Number(next[2]??next[1])});
    rest=rest.slice(next[0].length);
  }
  const invalid=ranges.some(({from,to})=>!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>to||to>1_048_576)
    ||/^[ \t]*(?:至|到|和|与|及|或|[、，,–—/-]|and\b|or\b|to\b|through\b)[ \t]*(?:第[ \t]*|rows?[ \t]+)?[0-9]/i.test(rest);
  return {ranges,invalid};
}

export function requestedWorkbookWorksheet(attachments:AgentTaskView['attachments']=[],instructions='',questions:readonly AgentTaskQuestion[]=[]) {
  const request=attachmentScopeRequest(instructions);
  const workbooks=taskWorkbookChoices(attachments);
  if(!workbooks.length)return;
  const chinese=[...request.matchAll(/(?:^|[。；;\n])[ \t]*(?:(?:本次|这次|请)[ \t]*){0,2}(?:只|仅)[ \t]*(?:读取|阅读|核对|查看|检查|读|看)([^。；;，,\n]{0,48}?)(?:[「“]([^」”\n]{1,31})[」”][ \t]*工作表|工作表[ \t]*[「“"]([^」”"\n]{1,31})[」”"]|工作表[ \t]*[：:][ \t]*([^。；;，,\n]{1,31})(?=[。；;，,\n]|$))/gu)];
  const english=[...request.matchAll(/(?:^|[.;\n])[ \t]*(?:please[ \t]+)?(?:only[ \t]+(?:read|check|review)|(?:read|check|review)[ \t]+only)[ \t]+(?:the[ \t]+)?worksheet[ \t]+["“]([^"”\n]{1,31})["”]/gi)];
  const names=new Set([...chinese.map(match=>match[2]??match[3]??match[4].trim()),...english.map(match=>match[1])]);
  if(names.size>1)return;
  const unnamed=names.size?[]:[...request.matchAll(/(?:^|[。；;\n])[ \t]*(?:(?:本次|这次|请)[ \t]*){0,2}(?:只|仅)[ \t]*(?:读取|阅读|核对|查看|检查|读|看)([^。；;，,\n]{0,48}?)(?=第[ \t]*[0-9])/gu)]
    .filter(match=>attachments.length===1||/\.xlsx|excel|工作簿|表格/i.test(match[1]))
    .filter(match=>{
      const rows=worksheetRowsAt(request.slice((match.index??0)+match[0].length),false);
      return rows.ranges.length||rows.invalid;
    });
  if(!names.size&&!unnamed.length)return;
  const answered=[...questions].reverse().find(q=>isWorksheetNameQuestion(q.question)&&q.answeredAt)?.answer?.trim();
  const requestedName=answered?.replace(/^[「“"]([^」”"\n]{1,31})[」”"]$/u,'$1');
  const worksheet=[...names][0]??(requestedName&&requestedName.length<=31&&!/[\r\n]/.test(requestedName)?requestedName:'');
  const worksheetQuestion=worksheet?undefined:WORKSHEET_NAME_QUESTION;
  const rowBindings=[
    ...[...chinese,...unnamed].map(match=>worksheetRowsAt(request.slice((match.index??0)+match[0].length),false)),
    ...english.map(match=>worksheetRowsAt(request.slice((match.index??0)+match[0].length),true)),
  ];
  const values=rowBindings.flatMap(binding=>binding.ranges);
  const rowScopeConflict=rowBindings.some(binding=>binding.invalid);
  const merged=values.length&&!rowScopeConflict?mergePdfRanges(values):undefined;
  const rows=merged?(merged.windows??[{from:merged.from,to:merged.to}]):undefined;
  const selection={worksheet,worksheetQuestion,needsWorksheetChoice:unnamed.length>0,rows,rowScopeConflict};

  const workbookIds=workbooks.map(({file})=>file.id);
  const aliases=[...new Set(workbooks.flatMap(({file,label})=>[file.name,label]))].sort((a,b)=>b.length-a.length);
  const pattern=new RegExp('(?<![\\w./-])(?:'+aliases.map(escapeAttachmentName).join('|')+')(?![\\w./-]|[（(]\\d+)','gu');
  const normalizeLabel=(value:string)=>value.replace(/(\.xlsx)\((\d+)\)/gi,'$1（$2）');
  const subjects=[...chinese,...unnamed].map(match=>normalizeLabel(match[1]));
  const candidates=new Set<string>();
  let unknownWorkbook=false;
  for(const subject of subjects){
    const matches=[...subject.matchAll(pattern)].map(match=>match[0]);
    if(!matches.length&&/\.xlsx(?:[（(]|\b)/i.test(subject))unknownWorkbook=true;
    for(const token of matches){
      for(const {file,label} of workbooks)if(token===label||token===file.name)candidates.add(file.id);
    }
  }
  if(!unknownWorkbook&&candidates.size===1)return {fileId:[...candidates][0],...selection,workbookIds};
  if(!unknownWorkbook&&!candidates.size&&workbooks.length===1)return {fileId:workbooks[0].file.id,...selection,workbookIds};
  const answer=[...questions].reverse().find(q=>q.question===WORKBOOK_SELECTION_QUESTION&&q.answeredAt)?.answer?.trim();
  const matching=answer?workbooks.filter(item=>item.label===normalizeLabel(answer)):[];
  return {fileId:matching.length===1?matching[0].file.id:undefined,...selection,workbookIds};
}

const SKIP_READ_ZH = /(?:不要|请勿|无需|不|勿)(?:再)?(?:读取|阅读|核对|查看|检查|处理|读|看)/.source;
const OTHER_FILES_ZH = /(?:其他|其它|其余|剩余)的?(?:附件|文件)(?!夹|名)/.source;
const EXCLUDE_ALL_FILES = new RegExp(SKIP_READ_ZH+'[ \t]*(?:任何|全部)附件','u');
const EXCLUDE_OTHER_FILES = new RegExp(
  SKIP_READ_ZH+'[ \t]*(?:任何)?'+OTHER_FILES_ZH+'|'+OTHER_FILES_ZH+'[ \t]*(?:均|都|一律)?'+SKIP_READ_ZH,'u',
);
const SKIP_FILE_READ = new RegExp(SKIP_READ_ZH+String.raw`|\b(?:do not|don't|never) (?:read|open|check|review|inspect)\b`,'iu');

/**
 * Explicit negatives apply to the entire task attachment set. A page or worksheet limit on
 * its own still allows the task to check other requested sources.
 */
const deniesPdfVisual=(text:string)=>/(?:不要|禁止|无需|不用|不必|不需要)\s*(?:(?:用|使用|进行)\s*)?(?:目视|按图片|看图|OCR)|\b(?:do not|don't|without)\s+(?:(?:use|perform)\s+)?(?:OCR|visually inspect)\b/i.test(text);
function requestedPdfVisualRanges(instructions:string,pdfRanges:ReadonlyMap<string,PdfPageScope>,pdfVisualRanges:ReadonlyMap<string,PdfPageScope>,
  inherited:readonly TaskAttachmentReadScope[]=[]){
  const request=splitTaskRequest(instructions);
  if(deniesPdfVisual(request))return new Map<string,PdfPageScope>();
  const requested=pdfVisualRanges.size?pdfVisualRanges
    :/目视|按图片|看图|用\s*OCR|进行\s*OCR|\b(?:visually inspect|use OCR)\b/i.test(request)&&pdfRanges.size===1
      ?pdfRanges:new Map<string,PdfPageScope>();
  if(!inherited.length)return requested;
  const ranges=new Map(requested);
  for(const limit of inherited){
    if('excluded' in limit||'visual' in limit&&limit.visual===null){ranges.delete(limit.fileId);continue;}
    const current=ranges.get(limit.fileId);
    if(!current||'sheet' in limit)continue;
    const text=pdfRanges.get(limit.fileId);
    const withinVisual='visual' in limit&&limit.visual
      ?intersectRanges(current.windows??[current],limit.visual.windows??[limit.visual]):current.windows??[current];
    const permitted=text?intersectRanges(withinVisual,text.windows??[text]):withinVisual;
    if(permitted.length)ranges.set(limit.fileId,mergePdfRanges(permitted));
    else ranges.delete(limit.fileId);
  }
  return ranges;
}

function visualPageCount(ranges:ReadonlyMap<string,PdfPageScope>){
  return [...ranges.values()].reduce((total,scope)=>total+(scope.windows??[scope]).reduce((n,range)=>n+range.to-range.from+1,0),0);
}

function selectVisualPdfPages(attachments:AgentTaskView['attachments'],instructions:string,questions:readonly AgentTaskQuestion[],
  pdfRanges:Map<string,PdfPageScope>,pdfVisualRanges:Map<string,PdfPageScope>,inherited:readonly TaskAttachmentReadScope[],
):{question?:string;candidates?:PdfVisualCandidate[];excluded:Set<string>}{
  const requested=requestedPdfVisualRanges(instructions,pdfRanges,pdfVisualRanges,inherited),excluded=new Set<string>();
  if(visualPageCount(requested)<=PDF_VISUAL_PAGE_LIMIT)return {excluded};
  const labels=taskAttachmentLabels(attachments??[]);
  const entries=(attachments??[]).flatMap((file,index)=>{
    const scope=requested.get(file.id);
    return scope?[{id:file.id,label:labels[index],windows:scope.windows??[scope]}]:[];
  });
  const listing=entries.map(entry=>entry.label+' '+entry.windows.map(({from,to})=>from===to?'第 '+from+' 页':'第 '+from+' 至 '+to+' 页').join('、')).join('\n');
  const question='本轮目视核对最多 3 页。请从下列页码中选择。'+(entries.length===1?'可回复“3、5”。':'请在页码前写文件名，每个文件一行。')+'\n'+listing;
  const candidates=entries.flatMap(entry=>entry.windows.map(({from,to})=>({fileId:entry.id,from,to})));
  const pending={question,candidates,excluded};
  const answer=[...questions].reverse().find(item=>item.question===question&&item.answeredAt)?.answer?.trim();
  if(!answer)return pending;
  const chosen=new Map<string,Set<number>>();
  for(const part of answer.split(/[；;\n]+/).map(value=>value.trim()).filter(Boolean)){
    const named=entries.find(entry=>part.startsWith(entry.label)&&/^[ \t:：第]/u.test(part.slice(entry.label.length)));
    const source=named??(entries.length===1?entries[0]:undefined);
    if(!source)return pending;
    const text=named?part.slice(named.label.length).replace(/^[ \t:：]+/,''):part;
    const pages=chosen.get(source.id)??new Set<number>();
    for(const piece of text.split(/[、,，和及]+/u).map(value=>value.trim())){
      const match=/^(?:第[ \t]*)?([1-9]\d{0,6})[ \t]*(?:页)?(?:[ \t]*(?:至|到|[-–—])[ \t]*第?[ \t]*([1-9]\d{0,6})[ \t]*(?:页)?)?$/u.exec(piece);
      if(!match)return pending;
      const first=Number(match[1]),last=Number(match[2]??match[1]);
      if(last<first||last-first+1>PDF_VISUAL_PAGE_LIMIT)return pending;
      for(let page=first;page<=last;page++){
        if(!source.windows.some(range=>page>=range.from&&page<=range.to))return pending;
        pages.add(page);
      }
    }
    chosen.set(source.id,pages);
  }
  const count=[...chosen.values()].reduce((sum,pages)=>sum+pages.size,0);
  if(!count||count>PDF_VISUAL_PAGE_LIMIT)return pending;
  pdfVisualRanges.clear();
  for(const source of entries){
    const previous=pdfRanges.get(source.id)!;
    let remainder=[...(previous.windows??[previous])];
    for(const visual of source.windows){
      remainder=remainder.flatMap(range=>{
        if(range.to<visual.from||range.from>visual.to)return [range];
        return [
          ...(range.from<visual.from?[{from:range.from,to:visual.from-1}]:[]),
          ...(range.to>visual.to?[{from:visual.to+1,to:range.to}]:[]),
        ];
      });
    }
    const keep=[...(chosen.get(source.id)??[])].map(page=>({from:page,to:page}));
    if(keep.length)pdfVisualRanges.set(source.id,mergePdfRanges(keep));
    if(remainder.length||keep.length)pdfRanges.set(source.id,mergePdfRanges([...remainder,...keep]));
    else{pdfRanges.delete(source.id);excluded.add(source.id);}
  }
  return {excluded};
}

function intersectRanges(left:readonly PdfPageRange[],right:readonly PdfPageRange[]):PdfPageRange[] {
  return left.flatMap(first=>right.flatMap(second=>{
    const from=Math.max(first.from,second.from),to=Math.min(first.to,second.to);
    return from<=to?[{from,to}]:[];
  }));
}

type AttachmentScopePrompt = AttachmentScopeCorrection & {allowed: readonly PdfPageRange[]};

export function matchesAttachmentScopeCorrection(left:AttachmentScopeCorrection|undefined,right:AttachmentScopeCorrection) {
  return left?.sourceQuestionId===right.sourceQuestionId&&left.kind===right.kind&&left.fileId===right.fileId;
}

/** A correction can select only pages/rows that were permitted before the conflicting answer. */
export function attachmentScopeCorrectionRanges(input:string,prompt:AttachmentScopePrompt):readonly PdfPageRange[]|undefined {
  const text=input.normalize('NFKC').trim().replace(/[。.]$/u,'').trim();
  if(/^(?:按原范围|use the original range)$/iu.test(text))return prompt.allowed;
  const pdf=prompt.kind==='pdf';
  const rangeText=pdf?text.replace(/^pages?\s+/iu,'').replace(/\s*页(?=\s*(?:[,、和与及至到–—-]|$))/gu,'')
    :text.replace(/^rows?\s+/iu,'').replace(/\s*行(?=\s*(?:[,、和与及至到–—-]|$))/gu,'');
  const ranges:PdfPageRange[]=[];
  for(const item of rangeText.split(/\s*[,、和与及]\s*/u)){
    const match=/^(?:第\s*)?([1-9]\d*)(?:\s*(?:至|到|to|[-–—])\s*(?:第\s*)?([1-9]\d*))?$/iu.exec(item);
    if(!match)return;
    const from=Number(match[1]),to=Number(match[2]??match[1]);
    if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>to
      ||!prompt.allowed.some(window=>from>=window.from&&to<=window.to))return;
    ranges.push({from,to});
  }
  const merged=mergePdfRanges(ranges);
  return merged.windows??[merged];
}

function narrowWorksheet(original:ReturnType<typeof requestedWorkbookWorksheet>,supplement:ReturnType<typeof requestedWorkbookWorksheet>) {
  if(!supplement)return original;
  if(!original)return supplement;
  if(original.fileId&&supplement.fileId&&original.fileId!==supplement.fileId
    ||original.worksheet&&supplement.worksheet&&original.worksheet!==supplement.worksheet)
    return {...original,rowScopeConflict:true};
  const worksheet=supplement.worksheet||original.worksheet;
  const rows=original.rows&&supplement.rows?intersectRanges(original.rows,supplement.rows):supplement.rows??original.rows;
  return {...original,worksheet,fileId:supplement.fileId??original.fileId,
    workbookIds:[...new Set([...original.workbookIds,...supplement.workbookIds])],rows,
    worksheetQuestion:worksheet?undefined:supplement.worksheetQuestion??original.worksheetQuestion,
    rowScopeConflict:original.rowScopeConflict||supplement.rowScopeConflict||rows?.length===0};
}

export type TaskAttachmentReadScope = {fileId:string} & (
  {excluded:true} | {pages?:PdfPageScope;visual?:PdfPageScope|null} | {sheet:string;rows?:readonly PdfPageRange[]}
);
type ResolvedTaskAttachmentScope=Pick<PdfSelection,'pdfRanges'|'pdfVisualRanges'|'pdfChoice'|'pdfScopeConflict'>&{
  worksheet?:ReturnType<typeof requestedWorkbookWorksheet>;
  multiWorkbook?:MultiWorkbookReadScope;
  allowedFiles?:ReadonlySet<string>;
  excludedFileIds?:ReadonlySet<string>;
  pdfVisualChoice?:string;
  pdfVisualCandidates?:PdfVisualCandidate[];
  scopeCorrection?:AttachmentScopePrompt;
  retryScopeConflict?:Exclude<TaskAttachmentReadScope,{excluded:true}>;
};

function multipleWorkbookBindings(scope:MultiWorkbookReadScope,questions:readonly AgentTaskQuestion[]) {
  const files=new Set(scope.byFile.keys());
  for(const challenge of scope.challenges){
    if(challenge.kind==='file'){
      const source=challenge.sourceQuestionId&&questions.find(question=>question.id===challenge.sourceQuestionId);
      const candidates=challenge.candidateIds.length?challenge.candidateIds:source?source.attachmentIds??[]:[];
      for(const id of candidates)if(scope.candidateWorkbookIds.has(id))files.add(id);
    }else if(challenge.fileId)files.add(challenge.fileId);
  }
  return files.size>1||scope.byFile.size>0&&scope.challenges.some(challenge=>challenge.kind==='file'&&!challenge.candidateIds.length);
}

export function requestedTaskAttachmentScope(attachments:AgentTaskView['attachments']=[],instructions='',questions:readonly AgentTaskQuestion[]=[],
  inherited:readonly TaskAttachmentReadScope[]=[],workbookChoices?:ReadonlyMap<string,string>):ResolvedTaskAttachmentScope{
  const original=pdfSelection(attachments,instructions,questions);
  const {pdfRanges,pdfVisualRanges,confirmedPdfChoices}=original;
  let {pdfChoice,pdfScopeConflict}=original;
  const legacyWorksheet=requestedWorkbookWorksheet(attachments,instructions,questions);
  const workbookResolution=resolveMultiWorkbookReadScope(attachments,instructions,questions,inherited,workbookChoices);
  // Keep the existing correction flow for one file. Do not fall back to unscoped text when an ambiguous multi-clause request had no legacy binding.
  let multiWorkbook=workbookResolution&&(multipleWorkbookBindings(workbookResolution,questions)
    ||!legacyWorksheet&&workbookResolution.challenges.length>0)?workbookResolution:undefined;
  let worksheet=multiWorkbook?undefined:legacyWorksheet;
  let scopeCorrection:AttachmentScopePrompt|undefined;
  let retryScopeConflict:Exclude<TaskAttachmentReadScope,{excluded:true}>|undefined;
  const correctedRanges=(prompt:AttachmentScopePrompt)=>{
    const reply=[...questions].reverse().find(question=>question.answeredAt
      &&matchesAttachmentScopeCorrection(question.attachmentScopeCorrection,prompt));
    const ranges=reply?.answer?attachmentScopeCorrectionRanges(reply.answer,prompt):undefined;
    if(!ranges)scopeCorrection??=prompt;
    return ranges;
  };
  const originalAllowed=new Set(pdfRanges.keys());
  if(worksheet?.fileId)originalAllowed.add(worksheet.fileId);
  for(const id of multiWorkbook?.originalWorkbookIds??[])originalAllowed.add(id);
  for(const challenge of multiWorkbook?.challenges??[]){
    if(challenge.sourceQuestionId)continue;
    if(challenge.kind==='file')for(const id of challenge.candidateIds)originalAllowed.add(id);
    else if(challenge.fileId)originalAllowed.add(challenge.fileId);
  }
  const inheritedExclusions=new Set<string>();
  for(const limit of inherited){
    if('excluded' in limit){inheritedExclusions.add(limit.fileId);continue;}
    if('sheet' in limit){
      if(multiWorkbook)continue;
      const narrowed=narrowWorksheet(worksheet,{fileId:limit.fileId,worksheet:limit.sheet,rows:limit.rows,
        workbookIds:[limit.fileId],worksheetQuestion:undefined,needsWorksheetChoice:false,rowScopeConflict:false});
      if(narrowed?.rowScopeConflict&&!worksheet?.rowScopeConflict)retryScopeConflict??=limit;
      worksheet=narrowed;
      continue;
    }
    const current=pdfRanges.get(limit.fileId),prior=limit.pages;
    if(prior){
      const pages=current?intersectRanges(current.windows??[current],prior.windows??[prior]):prior.windows??[prior];
      if(!pages.length){pdfScopeConflict=true;retryScopeConflict??=limit;}
      // Even from a failed retry, a later retry must inherit the actual prior bound.
      pdfRanges.set(limit.fileId,pages.length?mergePdfRanges(pages):prior);
    }
    if(limit.visual===null){pdfVisualRanges.delete(limit.fileId);continue;}
    if(limit.visual&&!pdfVisualRanges.has(limit.fileId))pdfVisualRanges.set(limit.fileId,limit.visual);
  }
  // A correction in a supplement applies only to the files delivered with
  // that answer. It can narrow the task's original bounds, never expand them.
  for(const question of questions){
    if(question.attachmentScopeCorrection||!question.answeredAt||!question.answer||!question.attachmentIds?.length)continue;
    const supplied=attachments.filter(file=>question.attachmentIds!.includes(file.id));
    const supplemental=pdfSelection(supplied,question.answer,questions);
    pdfScopeConflict||=supplemental.pdfScopeConflict;
    pdfChoice??=supplemental.pdfChoice;
    for(const fileId of supplemental.confirmedPdfChoices)confirmedPdfChoices.add(fileId);
    for(const [fileId,requested] of supplemental.pdfRanges){
      const previous=pdfRanges.get(fileId);
      let ranges:readonly PdfPageRange[]=previous?intersectRanges(previous.windows??[previous],requested.windows??[requested]):requested.windows??[requested];
      const disjoint=!!previous&&!ranges.length;
      if(disjoint)ranges=correctedRanges({sourceQuestionId:question.id,fileId,kind:'pdf',allowed:previous.windows??[previous]})??[];
      if(!ranges.length){pdfScopeConflict=true;continue;}
      pdfRanges.set(fileId,mergePdfRanges(ranges));
      const existingImage=pdfVisualRanges.get(fileId),supplementalImage=supplemental.pdfVisualRanges.get(fileId);
      // The correction changes location. Preserve a visual request if it covered the entire supplemental range.
      const requestedImage=disjoint&&supplementalImage
        ? JSON.stringify(supplementalImage)===JSON.stringify(requested)?mergePdfRanges(ranges):undefined
        : supplementalImage;
      const image=existingImage??requestedImage;
      if(!image)continue;
      const selected=intersectRanges(ranges,image.windows??[image]);
      const visual=existingImage&&requestedImage?intersectRanges(selected,requestedImage.windows??[requestedImage]):selected;
      if(visual.length)pdfVisualRanges.set(fileId,mergePdfRanges(visual));
      else pdfVisualRanges.delete(fileId);
    }
    if(multiWorkbook)continue;
    const supplementalWorksheet=requestedWorkbookWorksheet(supplied,question.answer,questions);
    const narrowed=narrowWorksheet(worksheet,supplementalWorksheet);
    if(narrowed?.rowScopeConflict&&worksheet?.fileId&&worksheet.rows&&!worksheet.rowScopeConflict
      &&worksheet.worksheet&&worksheet.worksheet===supplementalWorksheet?.worksheet
      &&worksheet.fileId===supplementalWorksheet.fileId&&supplementalWorksheet.rows&&!supplementalWorksheet.rowScopeConflict){
      const rows=correctedRanges({sourceQuestionId:question.id,fileId:worksheet.fileId,kind:'worksheet',allowed:worksheet.rows});
      worksheet=rows?{...narrowed,rows,rowScopeConflict:false}:narrowed;
    }else worksheet=narrowed;
  }
  const request = splitTaskRequest(instructions);
  const allExcluded = EXCLUDE_ALL_FILES.test(request)
    || /\b(?:do not|don't|never) (?:read|open|check|review|inspect) (?:any|all) attachments\b/iu.test(request);
  const othersExcluded = EXCLUDE_OTHER_FILES.test(request)
    || /\b(?:do not|don't|never) (?:read|open|check|review|inspect) (?:any )?(?:other|remaining) (?:attachments|files)\b/iu.test(request);
  if(allExcluded)return {pdfRanges:new Map<string,PdfPageScope>(),pdfVisualRanges:new Map<string,PdfPageScope>(),worksheet:undefined,multiWorkbook:undefined,allowedFiles:new Set<string>(),pdfVisualChoice:undefined,pdfVisualCandidates:undefined,scopeCorrection:undefined,retryScopeConflict:undefined};
  if(multiWorkbook){
    const rowCorrections=new Map<string,readonly PdfPageRange[]>();
    for(const challenge of multiWorkbook.challenges){
      if(challenge.kind!=='conflict'||!challenge.canCorrectRows||!challenge.fileId||!challenge.sourceQuestionId||!challenge.priorBound?.rows?.length)continue;
      const {fileId,sourceQuestionId}=challenge;
      if(othersExcluded&&!multiWorkbook.originalWorkbookIds.has(fileId))continue;
      // The persisted correction names the source answer and original, not a clause within that answer.
      if(multiWorkbook.challenges.some(other=>other!==challenge&&other.kind==='conflict'
        &&other.fileId===fileId&&other.sourceQuestionId===sourceQuestionId))continue;
      const rows=correctedRanges({kind:'worksheet',fileId,sourceQuestionId,allowed:challenge.priorBound.rows});
      if(rows)rowCorrections.set(challenge.key,rows);
    }
    if(rowCorrections.size)
      multiWorkbook=resolveMultiWorkbookReadScope(attachments,instructions,questions,inherited,workbookChoices,rowCorrections)??multiWorkbook;
  }
  const visualSelection=pdfChoice||pdfScopeConflict?undefined:selectVisualPdfPages(attachments,instructions,questions,pdfRanges,pdfVisualRanges,inherited);
  const pdfVisualChoice=visualSelection?.question;
  const pdfVisualCandidates=visualSelection?.candidates;
  const scopedNames=new Set(attachments.filter(file=>pdfRanges.has(file.id)).map(file=>file.name));
  const siblings=attachments.filter(file=>!pdfRanges.has(file.id)&&(scopedNames.has(file.name)||confirmedPdfChoices.has(file.id)));
  const scope={pdfRanges,pdfVisualRanges,worksheet,multiWorkbook,pdfChoice,pdfScopeConflict,pdfVisualChoice,pdfVisualCandidates,scopeCorrection,retryScopeConflict};
  if(!othersExcluded&&!siblings.length&&!visualSelection?.excluded.size&&!inheritedExclusions.size)return scope;

  const allowed=othersExcluded?originalAllowed:new Set(pdfRanges.keys());
  if(!othersExcluded&&worksheet?.fileId)allowed.add(worksheet.fileId);
  if(!othersExcluded)for(const id of multiWorkbook?.byFile.keys()??[])allowed.add(id);
  const namesIn=taskAttachmentNames(attachments);
  const affirmative = /(?:^|[。！？；;!?\n]|\.[ \t]+)[ \t]*(?:(?:本次|这次|请|也|再)[ \t]*){0,2}(?:(?:只|仅)?(?:读取|阅读|核对|查看|检查|处理|读|看)|(?:please[ \t]+)?(?:only[ \t]+)?(?:read|open|check|review|inspect)(?:[ \t]+only)?\b)(?:(?!\.[ \t])[^。！？；;!?，,\n])+/giu;
  for(const clause of request.matchAll(affirmative)){
    for(const match of namesIn(clause[0].split(SKIP_FILE_READ,1)[0])){
      if(match.length===1&&!worksheet?.workbookIds.includes(match[0].id))allowed.add(match[0].id);
    }
  }
  if(!othersExcluded){
    const excludedSiblings=[...siblings.filter(file=>!allowed.has(file.id)).map(file=>file.id),...(visualSelection?.excluded??[]),...inheritedExclusions];
    return {...scope,excludedFileIds:excludedSiblings.length?new Set(excludedSiblings):undefined};
  }
  for(const id of visualSelection?.excluded??[])allowed.delete(id);
  for(const id of inheritedExclusions)allowed.delete(id);
  // Disallowed supplements cannot add scope or a worksheet question to an explicitly limited original task.
  const limitedWorkbook=multiWorkbook&&{
    ...multiWorkbook,
    byFile:new Map([...multiWorkbook.byFile].filter(([id])=>allowed.has(id))),
    challenges:multiWorkbook.challenges.filter(challenge=>!challenge.sourceQuestionId||
      (challenge.kind==='file'?challenge.candidateIds.some(id=>allowed.has(id)):!!challenge.fileId&&allowed.has(challenge.fileId))),
  };
  return {...scope,multiWorkbook:limitedWorkbook,allowedFiles:allowed};
}

/** Carry forward the resolved scope of this original, independently of its displayed name or new attachment position. */
export function retryAttachmentReadScope(file:NonNullable<AgentTaskView['attachments']>[number],attachments:AgentTaskView['attachments'],
  instructions:string,questions?:readonly AgentTaskQuestion[],inherited?:readonly TaskAttachmentReadScope[],
  workbookChoices?:ReadonlyMap<string,string>):TaskAttachmentReadScope|undefined {
  const scope=requestedTaskAttachmentScope(attachments,instructions,questions,inherited,workbookChoices),fileId=file.id;
  const sheet=scope.worksheet;
  const pages=scope.pdfRanges.get(fileId);
  if(scope.allowedFiles&&!scope.allowedFiles.has(fileId)||scope.excludedFileIds?.has(fileId)
    ||scope.pdfChoice?.ids.includes(fileId)||scope.pdfVisualCandidates?.some(candidate=>candidate.fileId===fileId)
    ||isTaskPdf(file)&&scope.pdfScopeConflict&&!pages)
    return {fileId,excluded:true};
  if(scope.multiWorkbook?.candidateWorkbookIds.has(fileId)){
    const bound=scope.multiWorkbook.byFile.get(fileId);
    return bound?{fileId,sheet:bound.worksheet,...(bound.rows?{rows:bound.rows}:{})}:{fileId,excluded:true};
  }
  // A failed single-workbook resolution must not discard any individual workbook's bounds.
  if(sheet?.rowScopeConflict){
    const prior=inherited?.find(limit=>limit.fileId===fileId&&'sheet' in limit);
    if(prior)return prior;
  }
  if(sheet?.workbookIds.includes(fileId)&&(sheet.fileId!==fileId||sheet.rowScopeConflict||!sheet.worksheet))return {fileId,excluded:true};
  if(isTaskPdf(file)){
    const denied=deniesPdfVisual(splitTaskRequest(instructions))||questions?.some(question=>
      question.answeredAt&&question.answer&&question.attachmentIds?.includes(fileId)&&deniesPdfVisual(question.answer));
    const bounded=inherited?.some(limit=>limit.fileId===fileId&&'visual' in limit&&limit.visual!==undefined);
    const requested=requestedPdfVisualRanges(instructions,scope.pdfRanges,scope.pdfVisualRanges,inherited).get(fileId);
    const visual=denied?null:requested??(bounded?null:undefined);
    if(pages||visual!==undefined)return {fileId,...(pages?{pages}:{}),...(visual!==undefined?{visual}:{})};
  }
  if(sheet?.fileId===fileId)return {fileId,sheet:sheet.worksheet,...(sheet.rows?{rows:sheet.rows}:{})};
}

/** Older receipts without the requested scope cannot inform a new model turn. */
export function explicitPdfVisualPages(instructions:string,pdfRanges:ReadonlyMap<string,PdfPageScope>,pdfVisualRanges:ReadonlyMap<string,PdfPageScope>,
  inherited:readonly TaskAttachmentReadScope[]=[]){
  const requested=requestedPdfVisualRanges(instructions,pdfRanges,pdfVisualRanges,inherited);
  if(visualPageCount(requested)>PDF_VISUAL_PAGE_LIMIT)return [];
  const windows=[...requested].map(([fileId,range])=>({fileId,ranges:range.windows??[range]}));
  return windows.map(({fileId,ranges})=>({fileId,
    pages:ranges.flatMap(range=>Array.from({length:range.to-range.from+1},(_,index)=>range.from+index)),
  }));
}

export function scopedAttachmentTaskSteps(steps:PlatformTaskStep[],pdfRanges:ReadonlyMap<string,PdfPageScope>,
  worksheetScope:ReturnType<typeof requestedWorkbookWorksheet>,allowedFiles?:ReadonlySet<string>,excludedFileIds?:ReadonlySet<string>,
  multiWorkbook?:MultiWorkbookReadScope):PlatformTaskStep[] {
  if(!pdfRanges.size&&!worksheetScope&&!multiWorkbook&&!allowedFiles&&!excludedFileIds)return steps;
  const eligible=steps.filter(step=>{
    const read=step.result as (PdfReadWindow&{worksheetScope?:string;worksheetRowScope?:readonly PdfPageRange[];sheets?:string[];observedSheets?:string[];attachmentScopeRereadRequired?:boolean;pdfScopeRereadRequired?:boolean;excludedAttachmentHistoryDiscarded?:boolean})|undefined;
    if(read?.excludedAttachmentHistoryDiscarded===true)return false;
    if(step.plan.name==='bambook_task'&&step.plan.arguments.action==='finish'
      &&(read?.pdfScopeRereadRequired===true||read?.attachmentScopeRereadRequired===true))return false;
    if(step.plan.name!=='bambook_file_text'||step.result===undefined)return true;
    const fileId=step.plan.arguments.fileId;
    if(typeof fileId!=='string')return true;
    if(excludedFileIds?.has(fileId)||allowedFiles&&!allowedFiles.has(fileId)||multiWorkbook?.blockedWorkbookIds.has(fileId))return false;
    const workbookInScope=multiWorkbook?.candidateWorkbookIds.has(fileId)||worksheetScope?.workbookIds.includes(fileId);
    const pdfScope=pdfRanges.get(fileId);
    if(!workbookInScope&&!pdfScope)return true;
    if(read?.error===true||read?.kind==='unreadable'||read?.kind==='unsupported')return !read.text;
    if(workbookInScope){
      const bound=multiWorkbook?.byFile.get(fileId)??(worksheetScope?.fileId===fileId
        &&!worksheetScope.rowScopeConflict&&!worksheetScope.worksheetQuestion?worksheetScope:undefined);
      return !!bound&&read?.kind==='xlsx'&&read.file?.id===fileId&&read.worksheetScope===bound.worksheet
        &&(!bound.rows||JSON.stringify(read.worksheetRowScope)===JSON.stringify(bound.rows))
        &&Array.isArray(read.sheets)&&read.sheets.length===1&&read.sheets[0]===bound.worksheet
        &&Array.isArray(read.observedSheets)&&read.observedSheets.every(name=>name===bound.worksheet);
    }
    if(!pdfScope)return false;
    const range=read?.range;
    if(pdfScope.windows){
      const windows=read?.pageScopeWindows;
      return read?.kind==='pdf'&&read.file?.id===fileId&&!!range
        &&Number.isSafeInteger(range.pageFrom)&&Number.isSafeInteger(range.pageTo)&&range.pageFrom<=range.pageTo
        &&pdfScope.windows.some(window=>window.from<=range.pageFrom&&range.pageTo<=window.to)
        &&typeof read.pages==='number'&&Number.isSafeInteger(read.pages)&&range.pageTo<=read.pages
        &&Array.isArray(windows)&&windows.length===pdfScope.windows.length
        &&pdfScope.windows.every((window,index)=>window.from===windows[index]?.from&&window.to===windows[index]?.to);
    }
    return !read?.pageScopeWindows&&read?.kind==='pdf'&&read.file?.id===fileId&&!!range
      &&Number.isSafeInteger(range.pageFrom)&&Number.isSafeInteger(range.pageTo)
      &&range.pageFrom>=pdfScope.from&&range.pageTo>=range.pageFrom&&range.pageTo<=pdfScope.to
      &&(pdfScope.from===1||read.pageScopeStart===pdfScope.from)
      &&typeof read.pages==='number'&&Number.isSafeInteger(read.pages)
      &&(read.pages<=pdfScope.to||read.pageScopeLimit===pdfScope.to);
  });
  // Old checkpoints can summarize excluded reads. They must not reintroduce those facts.
  return eligible.length===steps.length?eligible:eligible.filter(step=>step.plan.name!=='bambook_task'||step.plan.arguments.action!=='checkpoint');
}

/** Fetch a few adjacent cursor windows before asking the model about a disjoint selection. */
export function shortDisjointPdfContinuationPlan(pdfRanges:ReadonlyMap<string,PdfPageScope>,steps:PlatformTaskStep[]):PlatformTaskPlan|undefined {
  for(const [fileId,scope] of pdfRanges){
    if(!scope.windows)continue;
    const reads=steps.filter(step=>step.plan.name==='bambook_file_text'&&step.plan.arguments.fileId===fileId);
    if(!reads.length||reads.length>=4)continue;
    const last=reads.at(-1)!;
    const read=last.result as PdfReadWindow|undefined;
    if(last.compacted||read?.error||read?.kind!=='pdf'||read.file?.id!==fileId||!read.hasMore||!isFileTextCursor(read.nextCursor))continue;
    return {name:'bambook_file_text',arguments:{fileId,cursor:read.nextCursor,maxChars:ATTACHMENT_PREFETCH_CHARS}};
  }
}

/** Pre-read a short PDF or an explicitly requested last page within one additional window. */
export function shortPdfContinuationPlan(attachments: AgentTaskView['attachments'] = [], steps: PlatformTaskStep[], instructions = ''): PlatformTaskPlan | undefined {
  const limitedRange = /(?:只|仅|先)[^。；;\n]{0,48}(?:前[ \t]*[1-9]\d*[ \t]*页|第[ \t]*[1-9]\d*[ \t]*(?:至|到|[-–—])[ \t]*[1-9]\d*[ \t]*页)/u;
  const noContinuation = /(?:不要|无需|无须|不用|不必|暂不|先不|别|不)[ \t]*(?:续读|继续读|再读|(?:阅读|核对|读取|确认|检查|查看|看|读)[^。；;，,\n]{0,28}(?:末页|最后一页|尾段|后续页|第[ \t]*[1-9]\d*[ \t]*页))|\b(?:only the first|do not continue reading|(?:do not|don't) (?:read|check|review) (?:the )?(?:last|final) page|skip (?:the )?(?:last|final) page)\b/i;
  const tailDeferred = /(?:末页|最后一页|尾段|后续页)[ \t]*[，,]?[ \t]*(?:暂不|先不|稍后|留待|留到)/u;
  const onlyOnePage = /(?:只|仅)[ \t]*(?:核对|查看|读取|读(?!核对))[^。；;\n]{0,32}第[ \t]*[1-9]\d*[ \t]*页|\bonly page[ \t]+[1-9]\d*\b/i;
  if (limitedRange.test(instructions) || onlyOnePage.test(instructions) || noContinuation.test(instructions) || tailDeferred.test(instructions)) return;
  const pdfFiles = attachments.filter(file=>file.mimeType==='application/pdf'||/\.pdf$/i.test(file.name));
  const requestedPages = [...instructions.matchAll(/(?:读到|核对|确认|查看|检查)[ \t]*第[ \t]*([1-9]\d*)[ \t]*页/gu)].map(match=>Number(match[1]));
  const requestedTail = /(?:核对|读取|查看|检查|确认)[^。；;\n]{0,28}(?:末页|最后一页)/u.test(instructions);
  for (const file of pdfFiles) {
    const reads = steps.filter(step => step.plan.name === 'bambook_file_text' && step.plan.arguments.fileId === file.id);
    if (reads.length === 0 || reads.length > 2) continue;
    const verified = pdfReadCoverage(reads).get(file.id);
    if (!verified?.next) continue;
    const explicitOriginal = pdfFiles.length===1 && (instructions.includes(file.name)||/\bpdf\b/i.test(instructions));
    const explicitTail = explicitOriginal && (requestedTail||requestedPages.includes(verified.pages));
    if (verified.pages > (explicitTail ? 40 : 24)) continue;

    const first = reads[0].result as PdfReadWindow;
    if (first.range?.pageTo !== Math.min(20, verified.pages)) continue;
    if (reads.length === 2 && (first.nextPageFrom !== undefined || verified.next.from !== 21 || verified.next.offset !== 0)) continue;

    return { name: 'bambook_file_text', arguments: { fileId: file.id, cursor: verified.next.cursor, maxChars: ATTACHMENT_PREFETCH_CHARS } };
  }
}

/** Pre-read at most one small, fully extractable Office tail per original attachment. */
export function shortOfficeTailPlan(attachments:AgentTaskView['attachments']=[],steps:PlatformTaskStep[]):PlatformTaskPlan|undefined{
  for(const file of attachments){
    const kind=officeKind(file);
    if(!kind)continue;
    const reads=steps.filter(step=>step.plan.name==='bambook_file_text'&&step.plan.arguments.fileId===file.id);
    if(reads.length!==1)continue;
    const [first]=reads;
    const read=first.result as {
      kind?:string;error?:boolean;reason?:string;file?:{id?:string};sourceHash?:string;
      range?:{start:number;end:number};hasMore?:boolean;nextCursor?:unknown;remainingOfficeChars?:number;
    } | undefined;
    if(first.compacted||first.plan.arguments.cursor!==undefined||read?.kind!==kind||read.error||read.reason
      ||read.file?.id!==file.id||typeof read.sourceHash!=='string'||!/^[a-f0-9]{64}$/.test(read.sourceHash)
      ||read.range?.start!==0||!Number.isSafeInteger(read.range.end)||read.range.end<1
      ||read.hasMore!==true||!isFileTextCursor(read.nextCursor)
      ||typeof read.remainingOfficeChars!=='number'||!Number.isSafeInteger(read.remainingOfficeChars)
      ||read.remainingOfficeChars<1||read.remainingOfficeChars>ATTACHMENT_PREFETCH_CHARS)continue;
    return {name:'bambook_file_text',arguments:{fileId:file.id,cursor:read.nextCursor,maxChars:ATTACHMENT_PREFETCH_CHARS}};
  }
}

/** Restore the canonical file ID first, then resolve continuation from that exact file's latest successful read. */
export function resolvePlatformFileContinuation(
  plan: PlatformTaskPlan, steps: PlatformTaskStep[], handles?: ReadonlyMap<string, string>,
): PlatformTaskPlan {
  if (plan.name !== 'bambook_file_text' || typeof plan.arguments.fileId !== 'string') return plan;
  const requestedId = plan.arguments.fileId;
  const fileId = requestedId.startsWith(PLATFORM_TASK_ATTACHMENT_PREFIX)
    ? [...(handles ?? [])].find(([, handle]) => handle === requestedId)?.[0]
    : requestedId;
  if (fileId === undefined) return plan;
  const resolved = fileId === requestedId ? plan : { ...plan, arguments: { ...plan.arguments, fileId } };
  if (resolved.arguments.cursor !== 'next') return resolved;
  const last = [...steps].reverse().find(step => step.plan.name === 'bambook_file_text' && step.plan.arguments.fileId === fileId
    && step.result !== undefined && !(step.result as { error?: boolean })?.error);
  const result = last?.result as { hasMore?: boolean; nextCursor?: unknown } | undefined;
  if (last?.compacted || result?.hasMore !== true || !isFileTextCursor(result.nextCursor)) return resolved;
  return { ...resolved, arguments: { ...resolved.arguments, cursor: result.nextCursor } };
}
/** A subtotal alone uses the source's exact subtotal without fetching every line. */
export function requestsAllConvertedQuotationLines(instructions:string):boolean {
  const instruction=splitTaskRequest(instructions).normalize('NFKC')
    .replace(/```[\s\S]*?```|^\s*>[^\n]*|“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gm,' ');
  return instruction.split(/[。！？.!?；;\n，,]/u).some(clause=>{
    const converted=/转单(?:的)?(?:报价)?(?:条目|明细|行)|(?:converted|conversion|transferred) (?:quotation[ -]|quote[ -])?(?:line(?: item)?s?|entr(?:y|ies))/iu;
    if(!converted.test(clause)||/(?:不需要|无需|不用|不要|不必|不要求)[^。]{0,12}(?:逐[条笔行]|全部|每[个条笔行])|\b(?:do not|don't|no need to|without)\b.{0,30}\b(?:each|every|all|individual|line by line)\b/iu.test(clause))return false;
    const selected=/(?:指定|选定)(?:的)?(?:转单|报价)?(?:条目|明细|行)|第\s*[0-9]+\s*(?:条|笔|行)|(?:前|后)\s*[0-9一二三四五六七八九十]+\s*(?:条|笔|行)|\b(?:selected|specified) (?:converted )?(?:quote |quotation )?(?:lines?|entr(?:y|ies))\b|\b(?:first|last) (?:\d+|few)\b/iu;
    if(selected.test(clause))return false;
    const individual=/逐[条笔行]|每[个条笔行]|\b(?:each|every|line[- ]by[- ]line|individual(?:ly)?)\b/iu.test(clause);
    const aggregate=/(?:[小合总]计|总额|汇总|\b(?:sub)?total\b|\b(?:aggregate|sum)\b)/iu.test(clause);
    return individual||!aggregate&&/(?:全部|所有|完整|\ball\b|\bcomplete\b)/iu.test(clause);
  });
}

type ConvertedQuotationPage={
  id?:string;type?:string;data?:{currency?:string};
  orderConversion?:{
    order?:{id?:string};relation?:string;sourceHash?:string;matchingLineCount?:number;
    offset?:number;truncated?:boolean;nextOffset?:number;lines?:Array<{lineNumber?:number}>;
  };
};

type ConvertedQuotationCoverage={
  quoteId:string;orderId:string;currency:string;sourceHash:string;relation:string;lastLineNumber:number;
  linesRead:number;matchingLineCount:number;incomplete?:true;nextPlan?:PlatformTaskPlan;
};

/** Coverage advances only on the consecutive pages of one authorized quote/order snapshot. */
export function convertedQuotationCoverage(steps:readonly PlatformTaskStep[]) {
  const chains=new Map<string,ConvertedQuotationCoverage>();
  for(const {plan,result,compacted} of steps){
    const {type,id,orderId,lineOffset,lineSourceHash}=plan.arguments;
    if(plan.name!=='bambook_get'||type!=='quotation'||typeof id!=='string'||typeof orderId!=='string'||result===undefined)continue;
    const key=JSON.stringify([id,orderId]),previous=chains.get(key);
    const receipt=result as {error?:boolean;object?:ConvertedQuotationPage}|undefined;
    const quote=receipt?.object,page=quote?.orderConversion,offset=lineOffset??0;
    if(compacted||receipt?.error||quote?.type!=='quotation'||!quote.id||!quote.data?.currency||!page?.order?.id||!page.relation
      ||typeof page.sourceHash!=='string'||!/^[a-f0-9]{64}$/.test(page.sourceHash)||page.offset!==offset||typeof offset!=='number'
      ||!Number.isSafeInteger(offset)||offset<0||typeof page.matchingLineCount!=='number'||!Number.isSafeInteger(page.matchingLineCount)
      ||!Array.isArray(page.lines)||!page.lines.length){
      if(previous)chains.set(key,{...previous,incomplete:true,nextPlan:undefined});
      continue;
    }
    const next=offset+page.lines.length;
    const hasMore=next<page.matchingLineCount;
    const sameSnapshot=previous?.quoteId===quote.id&&previous.orderId===page.order.id
      &&previous.currency===quote.data.currency&&previous.relation===page.relation
      &&previous.sourceHash===page.sourceHash&&previous.matchingLineCount===page.matchingLineCount;
    const target={quoteId:quote.id,orderId:page.order.id,currency:quote.data.currency,sourceHash:page.sourceHash,
      relation:page.relation,matchingLineCount:page.matchingLineCount};
    if(offset!==0&&!previous){
      // A tail without its durable head cannot establish coverage.
      chains.set(key,{...target,lastLineNumber:0,linesRead:0,
        nextPlan:{name:'bambook_get',arguments:{type:'quotation',id,orderId,lineOffset:0,lineSourceHash:page.sourceHash}}});
      continue;
    }
    if(offset!==0&&(!sameSnapshot||previous.incomplete||previous.linesRead!==offset||lineSourceHash!==page.sourceHash)){
      if(previous?.linesRead)chains.set(key,{...previous,incomplete:true,nextPlan:undefined});
      continue;
    }
    let lastLineNumber=offset===0?0:previous!.lastLineNumber;
    const consecutive=page.lines.every(({lineNumber})=>{
      if(typeof lineNumber!=='number'||!Number.isSafeInteger(lineNumber)||lineNumber<=lastLineNumber)return false;
      lastLineNumber=lineNumber;
      return true;
    });
    if(!consecutive||next>page.matchingLineCount||page.truncated!==hasMore||(hasMore?page.nextOffset!==next:page.nextOffset!==undefined)){
      if(previous)chains.set(key,{...previous,incomplete:true,nextPlan:undefined});
      continue;
    }
    const nextPlan:PlatformTaskPlan|undefined=hasMore
      ?{name:'bambook_get',arguments:{type:'quotation',id,orderId,lineOffset:next,lineSourceHash:page.sourceHash}}
      :undefined;
    chains.set(key,{...target,lastLineNumber,linesRead:next,nextPlan});
  }
  return [...chains.values()];
}

/** Label the amount scopes from one complete quotation read without calculating or refetching business values. */
function quotationAmountScope(result: unknown) {
  const read = result as { error?: boolean; object?: { type: string; truncated: boolean; data?: Partial<MarketQuotation> } } | undefined;
  const quote = read?.object?.data;
  if (read?.error || read?.object?.type !== 'quotation' || read.object.truncated !== false
    || typeof quote?.total !== 'string' || typeof quote.currency !== 'string' || !Array.isArray(quote.lines) || quote.lines.length < 2) return;
  const convertedLines = quote.lines.flatMap((line, index) => {
    const orderCode = line?.conversion?.orderCode;
    return orderCode && typeof line.amount === 'string'
      ? [{ lineNumber: index + 1, orderCode, quotationLineAmount: line.amount }]
      : [];
  });
  if (!convertedLines.length) return;
  return {
    currency: quote.currency, fullQuotationTotal: quote.total, convertedLines: convertedLines.slice(0, 12),
    ...(convertedLines.length > 12 ? { convertedLinesOmitted: convertedLines.length - 12 } : {}),
  };
}

type PdfReadWindow = {
  kind?:string; error?:boolean; file?:{id?:string}; sourceHash?:string; pages?:number;
  range?:{start:number;end:number;pageFrom:number;pageTo:number;textLimited?:boolean};
  hasMore?:boolean; nextCursor?:string; nextPageFrom?:number; pagesWithoutText?:number[]; reason?:string;
  text?:string; pageTextSpans?:PdfPageTextSpan[]; pageScopeStart?:number; pageScopeLimit?:number; pageScopeWindows?:PdfPageRange[];
};

type PdfContinuation = {cursor:string;from:number;offset:number;to?:number};

/** Track coverage only across an exact continuation chain for the same original. */
function pdfReadCoverage(steps:PlatformTaskStep[]){
  const coverage=new Map<string,{sourceHash:string;pages:number;next?:PdfContinuation;pagesWithoutText:number[];textPages:Set<number>}>();
  for(const step of steps){
    const {name,arguments:args}=step.plan;
    const fileId=args.fileId;
    if(name!=='bambook_file_text'||typeof fileId!=='string')continue;
    const previous=coverage.get(fileId);
    coverage.delete(fileId);
    const read=step.result as PdfReadWindow|undefined,range=read?.range,missing=read?.pagesWithoutText??[];
    if(step.compacted||read?.error||read?.kind!=='pdf'||read.pageScopeWindows||read.file?.id!==fileId||typeof read.sourceHash!=='string'||!/^[a-f0-9]{64}$/.test(read.sourceHash)
      ||!range||!Number.isSafeInteger(range.start)||range.start<0||!Number.isSafeInteger(range.end)||range.end<range.start
      ||!Number.isSafeInteger(range.pageFrom)||!Number.isSafeInteger(range.pageTo)||range.pageFrom<1||range.pageTo<range.pageFrom
      ||typeof read.pages!=='number'||!Number.isSafeInteger(read.pages)||range.pageTo>read.pages||typeof read.hasMore!=='boolean'
      ||!Array.isArray(missing)||missing.some(page=>!Number.isSafeInteger(page)||page<range.pageFrom||page>range.pageTo)
      ||(read.reason&&!missing.length))continue;
    const head=args.cursor===undefined;
    const expected=previous?.next;
    if(head?range.pageFrom!==1||range.start!==0:!expected||expected.cursor!==args.cursor
      ||previous?.sourceHash!==read.sourceHash||previous.pages!==read.pages||range.pageFrom!==expected.from
      ||range.start!==expected.offset||(expected.to!==undefined&&range.pageTo!==expected.to))continue;

    let next:PdfContinuation|undefined;
    if(read.hasMore){
      if(typeof read.nextCursor!=='string'||!read.nextCursor.startsWith('aft1.'))continue;
      if(read.nextPageFrom===undefined){
        if(!range.textLimited||range.end===range.start)continue;
        next={cursor:read.nextCursor,from:range.pageFrom,to:range.pageTo,offset:range.end};
      }else{
        if(range.textLimited||read.nextPageFrom!==range.pageTo+1||range.pageTo>=read.pages)continue;
        next={cursor:read.nextCursor,from:read.nextPageFrom,offset:0};
      }
    }else if(read.nextCursor!==undefined||range.textLimited||range.pageTo!==read.pages)continue;
    const textPages=new Set(head?[]:previous?.textPages);
    if(typeof read.text==='string'&&Array.isArray(read.pageTextSpans)){
      for(const span of read.pageTextSpans){
        if(span&&Number.isSafeInteger(span.page)&&span.page>=range.pageFrom&&span.page<=range.pageTo
          &&Number.isSafeInteger(span.start)&&Number.isSafeInteger(span.end)&&span.start>=0
          &&span.end>span.start&&span.end<=read.text.length&&read.text.slice(span.start,span.end).trim())textPages.add(span.page);
      }
    }
    coverage.set(fileId,{sourceHash:read.sourceHash,pages:read.pages,next,textPages,
      pagesWithoutText:[...new Set([...(head?[]:previous?.pagesWithoutText??[]),...missing])]});
  }
  return coverage;
}

/** Give the model physical page identities without sending the same excerpt twice. */
function modelFileRead(result:unknown) {
  if(!result||typeof result!=='object')return result;
  // Binary integrity is checked by the repository. Models only need sourceHash to join excerpts.
  const {sha256:_binaryDigest,notice:_repeatedNotice,...read}=result as {
    sha256?:string;notice?:string;kind?:string;nextCursor?:unknown;text?:string;pageTextSpans?:PdfPageTextSpan[];observedSheetRows?:Array<{sheet:string;row:number;start:number;end:number}>;
  };
  const cursor=typeof read.nextCursor==='string'?{nextCursor:'next'}:{};
  if(read.kind==='xlsx'&&typeof read.text==='string'&&read.observedSheetRows?.length){
    const {text,observedSheetRows,...metadata}=read;
    let previous=0;
    const numbered:string[]=[];
    for(const row of observedSheetRows){
      if(row.start<previous||row.end>text.length||row.start>=row.end)return {...read,...cursor};
      numbered.push(text.slice(previous,row.start),'工作表 '+row.sheet+' 第 '+row.row+' 行：',text.slice(row.start,row.end));
      previous=row.end;
    }
    numbered.push(text.slice(previous));
    return {...metadata,...cursor,text:numbered.join('')};
  }
  if(read.kind!=='pdf'||typeof read.text!=='string'||!read.pageTextSpans?.length)return {...read,...cursor};
  const {text,pageTextSpans,...metadata}=read;
  return {...metadata,...cursor,pdfTextByPage:pageTextSpans.map(({page,start,end})=>({page,text:text.slice(start,end)}))};
}

/** Model context is explicit about omitted history; it cannot silently become full-read evidence. */
export function platformTaskHistory(steps:PlatformTaskStep[]){
  let remaining=240_000;const recent:Array<{operationId:string;name:string;arguments:unknown;result:unknown;compacted?:boolean;quotationAmountScope?:ReturnType<typeof quotationAmountScope>}>=[];
  const readResults = new Map<string,string>();
  for(const step of [...steps].reverse()){
    if(step.result===undefined)continue;
    const read = ['bambook_get','bambook_get_orders','bambook_query','bambook_related','bambook_file_text','bambook_commands'].includes(step.plan.name);
    const key=read&&!step.compacted
      ? createHash('sha256').update(JSON.stringify([step.plan.name,step.plan.arguments,step.result])).digest('hex')
      : undefined;
    const duplicateOf=key&&readResults.get(key);
    const fileRead=step.plan.name==='bambook_file_text';
    const displayedResult=fileRead?modelFileRead(step.result):step.result;
    const args=fileRead&&typeof step.plan.arguments.cursor==='string'?{...step.plan.arguments,cursor:'next'}:step.plan.arguments;
    const result=duplicateOf?{duplicateOf,readHint:'此读取的参数和完整结果与所引用步骤相同，请查看该步骤回执。'}:displayedResult;
    const amounts = !duplicateOf && !step.compacted && step.plan.name === 'bambook_get' && step.plan.arguments.type === 'quotation'
      ? quotationAmountScope(step.result) : undefined;
    const item={operationId:step.id,name:step.plan.name,arguments:args,result,compacted:step.compacted,...(amounts ? { quotationAmountScope: amounts } : {})},size=JSON.stringify(item).length;
    if(size>remaining)break;
    recent.unshift(item);remaining-=size;
    if(key&&!duplicateOf)readResults.set(key,step.id);
  }
  const included=new Set(recent.map(item=>item.operationId));
  const includedSteps=steps.filter(step=>included.has(step.id));
  const coverage=pdfReadCoverage(includedSteps);
  const convertedQuotationLines=convertedQuotationCoverage(includedSteps)
    .map(({quoteId,orderId,linesRead,matchingLineCount,incomplete,nextPlan})=>({
      quoteId,orderId,linesRead,matchingLineCount,complete:!incomplete&&!nextPlan,
    }));
  const pdfCoverage=[...coverage].flatMap(([fileId,read])=>!read.next
    ? [{fileId,pagesChecked:read.pages,pagesWithoutText:read.pagesWithoutText}] : []);
  const pdfPendingCoverage=[...coverage].flatMap(([fileId,read])=>{
    const next=read.next;
    if(!next)return [];
    const unreadFrom=next.to===undefined?next.from:next.to+1;
    return [{
      fileId,pagesInOriginal:read.pages,returnedThroughPage:next.from-1,pagesWithoutText:read.pagesWithoutText,
      ...(next.to!==undefined?{partialWindow:{from:next.from,to:next.to}}:{}),
      ...(unreadFrom<=read.pages?{unreadPages:{from:unreadFrom,to:read.pages}}:{}),
    }];
  });
  const pdfTextPageRanges=[...coverage].flatMap(([fileId,read])=>{
    if(!read.pagesWithoutText.length)return [];
    const missing=new Set(read.pagesWithoutText);
    const ranges:Array<{from:number;to:number}>=[];
    for(const page of [...read.textPages].sort((a,b)=>a-b)){
      if(missing.has(page))continue;
      const last=ranges.at(-1);
      if(last&&last.to+1===page)last.to=page;
      else ranges.push({from:page,to:page});
    }
    return ranges.length?[{fileId,ranges}]:[];
  });
  return{recent,...(pdfCoverage.length?{pdfCoverage}:{}),...(pdfPendingCoverage.length?{pdfPendingCoverage}:{}),
    ...(pdfTextPageRanges.length?{pdfTextPageRanges}:{}),...(convertedQuotationLines.length?{convertedQuotationLines}:{}),
    omitted:steps.filter(s=>s.result!==undefined).length-recent.length,operations:steps.map(s=>({operationId:s.id,name:s.plan.name,completed:s.result!==undefined}))};
}
/** Keep durable completed-operation references, while bounding the registry and future prompts. */
export function compactPlatformTaskSteps(input:PlatformTaskStep[]):PlatformTaskStep[]{
  const steps=structuredClone(input);
  let size=JSON.stringify(steps).length;
  for(let i=0;size>600_000&&i<steps.length;i++){
    const step=steps[i];if(step.result===undefined||step.compacted)continue;const result=step.result as any,args=step.plan.arguments;
    const previousSize=JSON.stringify(step).length;
    if(step.plan.name==='bambook_query'){
      const refs=taskHistoryQueryRefs(step.result);
      if(refs!==undefined)step.compactedQueryRefs=refs;
    }
    step.plan={name:step.plan.name,...(step.plan.progress?{progress:step.plan.progress}:{}),arguments:{...(args.type?{type:args.type}:{}),...(args.id?{id:args.id}:{}),...(args.requestId?{requestId:args.requestId}:{}),...(args.command?{commandType:(args.command as any).type}:{})}};
    step.result={truncated:true,status:result?.status,revision:result?.revision,error:result?.error,receipt:result?.receipt?{requestId:result.receipt.requestId,result:{id:result.receipt.result?.id}}:undefined};step.compacted=true;
    // Replacing a JSON array element does not change its delimiters or the other elements.
    size+=JSON.stringify(step).length-previousSize;
  }
  return steps;
}
