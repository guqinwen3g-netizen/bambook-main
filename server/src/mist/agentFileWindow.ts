import {createHash} from 'node:crypto';
import {extractFileText,FILE_TEXT_DEFAULT,FILE_TEXT_SPREADSHEET_DEFAULT,fileTextLimit,isSpreadsheetFile} from './agentFileText';
import {MistApiError} from './errors';

// Each parse remains bounded by the original file/decompression/structure limits.
// A cursor is a location, never an authorization credential or proof of prior reads.
const TEXT_WINDOW_MAX=2_000_000;
const FILE_TEXT_CACHE_MAX_ENTRIES = 16;
const FILE_TEXT_CACHE_MAX_BYTES = 24 * 1024 * 1024;
const FILE_TEXT_CACHE_TTL_MS = 5 * 60_000;
type ExtractedFileTextResult = Awaited<ReturnType<typeof extractFileText>>;
type FileTextCacheEntry = { value: ExtractedFileTextResult; bytes: number; expiresAt: number };
const fileTextExtractCache = new Map<string, FileTextCacheEntry>();
let fileTextExtractCacheBytes = 0;

function estimateExtractedBytes(raw: ExtractedFileTextResult): number {
  return Math.max(256, (raw.text?.length ?? 0) * 2 + 512);
}

function pruneFileTextExtractCache(now: number) {
  for (const [key, entry] of fileTextExtractCache) {
    if (now >= entry.expiresAt) {
      fileTextExtractCache.delete(key);
      fileTextExtractCacheBytes = Math.max(0, fileTextExtractCacheBytes - entry.bytes);
    }
  }
}

function getCachedFileText(cacheKey: string, now: number): ExtractedFileTextResult | undefined {
  pruneFileTextExtractCache(now);
  const hit = fileTextExtractCache.get(cacheKey);
  if (!hit) return undefined;
  fileTextExtractCache.delete(cacheKey);
  fileTextExtractCache.set(cacheKey, hit);
  return hit.value;
}

function setCachedFileText(cacheKey: string, value: ExtractedFileTextResult, now: number) {
  const entryBytes = estimateExtractedBytes(value);
  if (entryBytes > FILE_TEXT_CACHE_MAX_BYTES / 2) return;
  pruneFileTextExtractCache(now);
  const existing = fileTextExtractCache.get(cacheKey);
  if (existing) {
    fileTextExtractCache.delete(cacheKey);
    fileTextExtractCacheBytes = Math.max(0, fileTextExtractCacheBytes - existing.bytes);
  }
  while (
    fileTextExtractCache.size >= FILE_TEXT_CACHE_MAX_ENTRIES
    || fileTextExtractCacheBytes + entryBytes > FILE_TEXT_CACHE_MAX_BYTES
  ) {
    const oldestKey = fileTextExtractCache.keys().next().value;
    if (oldestKey === undefined) break;
    const victim = fileTextExtractCache.get(oldestKey);
    fileTextExtractCache.delete(oldestKey);
    if (victim) fileTextExtractCacheBytes = Math.max(0, fileTextExtractCacheBytes - victim.bytes);
  }
  fileTextExtractCache.set(cacheKey, { value, bytes: entryBytes, expiresAt: now + FILE_TEXT_CACHE_TTL_MS });
  fileTextExtractCacheBytes += entryBytes;
}

export function clearFileTextWindowCache() {
  fileTextExtractCache.clear();
  fileTextExtractCacheBytes = 0;
}
type Scope={workspaceId:string;fileId:string};
type Position=Scope&{v:1;source:string;page:number;offset:number};
const hash=(data:Uint8Array|string)=>createHash('sha256').update(data).digest('hex');
function position(value:unknown,scope:Scope,source:string):Position{
 if(value===undefined)return {...scope,v:1,source,page:1,offset:0};
 if(typeof value!=='string'||value.length>2048||!/^aft1\.[A-Za-z0-9_-]+$/.test(value))throw new RangeError('附件续读位置无效');
 let p:Position;try{p=JSON.parse(Buffer.from(value.slice(5),'base64url').toString('utf8'));}catch{throw new RangeError('附件续读位置无效');}
 if(!p||Object.keys(p).sort().join(',')!=='fileId,offset,page,source,v,workspaceId'||p.v!==1||p.workspaceId!==scope.workspaceId||p.fileId!==scope.fileId||typeof p.source!=='string'||!/^[a-f0-9]{64}$/.test(p.source)||!Number.isSafeInteger(p.page)||p.page<1||p.page>1_000_000||(p.page-1)%20!==0||!Number.isSafeInteger(p.offset)||p.offset<0||p.offset>TEXT_WINDOW_MAX)throw new RangeError('附件续读位置无效');
 if(p.source!==source)throw new MistApiError('FILE_TEXT_SOURCE_CHANGED','附件已变化，请从首段重新读取',409);
 return p;
}
export type ReadFileTextWindowOptions = {
  /** 在切窗前对当前提取全文执行脱敏变换，消除可控 maxChars 导致的滑窗预言机与跨窗边界劈裂侧信道。 */
  transformFullText?: (rawText: string) => string;
  /** 脱敏策略指纹，纳入 sourceHash 防止续读游标跨权限/脱敏策略错位。 */
  policyFingerprint?: string;
};
export async function readFileTextWindow(scope:Scope,file:{name:string;mimeType:string},bytes:Uint8Array,maxChars?:number,cursor?:unknown,options?:ReadFileTextWindowOptions){
 // Bump the protocol tag and cursor version if extraction/normalization semantics change.
 const defaultLimit=isSpreadsheetFile(file)?FILE_TEXT_SPREADSHEET_DEFAULT:FILE_TEXT_DEFAULT;
 const limit=fileTextLimit(maxChars===undefined?defaultLimit:maxChars),sha256=hash(bytes);
 const rawSourceHash=hash(JSON.stringify(['file-text-v2',sha256,file.name,file.mimeType]));
 const sourceHash=options?.policyFingerprint?hash(JSON.stringify(['file-text-v2',sha256,file.name,file.mimeType,options.policyFingerprint])):rawSourceHash;
 const p=position(cursor,scope,sourceHash);
 const cacheKey=`${rawSourceHash}:${p.page}`;
 const now=Date.now();
 let raw=getCachedFileText(cacheKey,now);
 if(!raw){
  raw=await extractFileText(file,bytes,TEXT_WINDOW_MAX+1,p.page);
  if(raw.kind!=='unreadable')setCachedFileText(cacheKey,raw,Date.now());
 }
 const transformed=options?.transformFullText&&typeof raw.text==='string'?options.transformFullText(raw.text):raw.text;
 const content=transformed.slice(0,TEXT_WINDOW_MAX),pdf=raw.kind==='pdf',morePages=!!raw.window&&raw.window.end<(raw.pages??0);
 if(!pdf&&p.page!==1||p.offset>content.length||p.offset>0&&/[\uDC00-\uDFFF]/.test(content[p.offset]??''))throw new RangeError('附件续读位置超出当前正文');
 const readable=!['unreadable','unsupported'].includes(raw.kind);
 let end=Math.min(content.length,p.offset+limit);
 if(end<content.length&&/[\uD800-\uDBFF]/.test(content[end-1]??''))end--;
 const text=content.slice(p.offset,end);
 const extractionLimited=transformed.length>TEXT_WINDOW_MAX || raw.text.length>TEXT_WINDOW_MAX || raw.truncated&&!morePages;
 const next=readable&&end<content.length?{...p,offset:end}:readable&&morePages&&!extractionLimited?{...p,page:raw.window!.end+1,offset:0}:undefined;
 const fromStart=p.page===1&&p.offset===0,hasMore=!!next;
 const complete=readable&&fromStart&&!hasMore&&!extractionLimited&&!raw.reason;
 return {kind:raw.kind,text,truncated:readable&&(!complete),complete,hasMore,
  ...(next?{nextCursor:'aft1.'+Buffer.from(JSON.stringify(next)).toString('base64url')}:{}),
  ...(next&&next.page>p.page?{nextPageFrom:next.page}:{}),
  sourceHash,sha256,range:{unit:'utf16' as const,start:p.offset,end,...(raw.window?{
   pageFrom:raw.window.start,pageTo:raw.window.end,...(end<content.length||extractionLimited?{textLimited:true as const}:{})
  }:{})},
  ...(raw.pages!==undefined?{pages:raw.pages}:{}),...(raw.sheets?{sheets:raw.sheets}:{}),
  ...(raw.pagesWithoutText?.length?{pagesWithoutText:raw.pagesWithoutText}:{}),
  ...(raw.reason?{reason:raw.reason}:extractionLimited?{reason:'正文超过安全提取范围，当前片段不能代表完整原件'}:{}),
  ...(hasMore?{readHint:'用同一 fileId 和 nextCursor 调用 bambook_file_text 继续读取；累计范围连续且 sourceHash 一致才可认定没有漏读。'}:!fromStart?{readHint:'本段已到可提取范围末尾，但仅是片段；须与此前相同 sourceHash 的连续范围一起核对，不代表此前部分已读取。'}:{})};
}
