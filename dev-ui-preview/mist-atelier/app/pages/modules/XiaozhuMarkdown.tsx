/** 小竹回答的排版：标题、列表、表格、强调；记录编号可点开。不允许内嵌 HTML。 */
import React from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Link, Root, Text } from 'mdast';
import type { Node, Parent } from 'unist';
import { escapeSourceLabel, linkRecords, type RecordRef } from '../../runtime/xiaozhuRecords';
import type { TaskAttachment } from '../../../../../server/src/shared/mistTaskAttachments';

import {agentSource} from '../../runtime/agentSource';
import type {RouteTarget} from '../../nav';

const SAFE = /^(https?:|mailto:|bambook:)/i;
const ATTACHMENT_LINK = 'bambook://task-attachment';
const EMPTY_ATTACHMENTS: readonly TaskAttachment[] = [];
const safeUrlTransform = (url: string) => (SAFE.test(url) ? url : '');
const FENCE_OPEN_RE = /^((?:[ \t]*>[ \t]?)*[ \t]*)(`{3,}|~{3,})/;
const TABLE_SEP_RE = /^[ \t]*\|?(?:[ \t]*:?-{1,}:?[ \t]*\|)+[ \t]*(?::?-{1,}:?[ \t]*\|?)?[ \t]*$/;
const TABLE_ROW_RE = /^[ \t]*\|.*\|[ \t]*$|^[ \t]*[^|\n]+\|[^|\n]+/;
const REF_DEF_OR_FOOTNOTE_RE = /^[ \t]{0,3}\[[^\]]+\]:[ \t]|\[\^[^\]]+\]/m;
const INDENTED_CONTINUATION_RE = /^(?: {2,}|\t)/;
const LIST_ITEM_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const BLOCKQUOTE_LINE_RE = /^[ \t]*>/;

/**
 * 流式长回复 O(N) 块级切分：仅在安全块边界（空行 `\n\n` 且不在未闭合围栏代码块、缩进/列表/引用续行或 GFM 表格内，
 * 且正文不含引用式链接定义或脚注）将已稳定的前序块冻结到 `frozenBlocks`，仅保留末尾活跃块 `tailBlock` 随每次 delta 重排。
 */
export function splitStreamingMarkdownBlocks(text: string): { frozenBlocks: string[]; tailBlock: string } {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.includes('\n\n') || REF_DEF_OR_FOOTNOTE_RE.test(normalized)) {
    return { frozenBlocks: [], tailBlock: normalized };
  }
  const lines = normalized.split('\n');
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  let fenceQuoteDepth = 0;
  let inTable = false;
  let inList = false;
  const splitPoints: number[] = [];

  const quoteDepthOf = (line: string): number => {
    const m = /^((?:[ \t]*>[ \t]?)*)/.exec(line);
    return m ? (m[1].match(/>/g)?.length ?? 0) : 0;
  };

  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (fenceChar) {
      const stripped = line.replace(/^(?:[ \t]*>[ \t]?)+/, '');
      const closeRe = fenceChar === '`'
        ? new RegExp(`^[ \\t]*\`{${fenceLen},}[ \\t]*$`)
        : new RegExp(`^[ \\t]*~{${fenceLen},}[ \\t]*$`);
      if (quoteDepthOf(line) >= fenceQuoteDepth && closeRe.test(stripped)) {
        fenceChar = null;
        fenceLen = 0;
        fenceQuoteDepth = 0;
      }
    } else {
      const open = FENCE_OPEN_RE.exec(line);
      if (open) {
        const marker = open[2];
        const rest = line.slice(open[0].length);
        if (marker[0] === '~' || !rest.includes('`')) {
          fenceChar = marker[0] as '`' | '~';
          fenceLen = marker.length;
          fenceQuoteDepth = (open[1].match(/>/g)?.length ?? 0);
          inTable = false;
        }
      } else if (trimmed === '') {
        const prevLine = i > 0 ? lines[i - 1] : '';
        if (prevLine.trim() !== '') {
          let nextIdx = i + 1;
          while (nextIdx < lines.length && lines[nextIdx].trim() === '') nextIdx++;
          const hasNextContent = nextIdx < lines.length;
          const nextLine = hasNextContent ? lines[nextIdx] : '';
          const tableContinues = inTable && (TABLE_SEP_RE.test(nextLine) || TABLE_ROW_RE.test(nextLine));
          const indentedContinues = INDENTED_CONTINUATION_RE.test(nextLine);
          const listContinues = inList && LIST_ITEM_RE.test(nextLine);
          const blockquoteContinues = BLOCKQUOTE_LINE_RE.test(prevLine) && BLOCKQUOTE_LINE_RE.test(nextLine);
          if (hasNextContent && !tableContinues && !indentedContinues && !listContinues && !blockquoteContinues) {
            inTable = false;
            inList = false;
            let splitAt = offset + line.length + 1;
            for (let k = i + 1; k < nextIdx; k++) {
              splitAt += lines[k].length + 1;
            }
            splitPoints.push(splitAt);
          } else if (!hasNextContent) {
            inTable = false;
          }
        }
      } else if (TABLE_SEP_RE.test(line)) {
        inTable = true;
      } else if (inTable && !TABLE_ROW_RE.test(line)) {
        inTable = false;
      } else if (!inTable && TABLE_ROW_RE.test(line) && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
        inTable = true;
      }
      if (trimmed !== '' && !fenceChar) {
        if (LIST_ITEM_RE.test(line)) inList = true;
        else if (!INDENTED_CONTINUATION_RE.test(line)) inList = false;
      }
    }
    offset += line.length + 1;
  }

  if (!splitPoints.length) {
    return { frozenBlocks: [], tailBlock: normalized };
  }
  const frozenBlocks: string[] = [];
  let start = 0;
  for (const end of splitPoints) {
    const block = normalized.slice(start, end).trimEnd();
    if (block) frozenBlocks.push(block);
    start = end;
  }
  return { frozenBlocks, tailBlock: normalized.slice(start) };
}

type LinkScope = {
  files: readonly TaskAttachment[];
  index: RecordRef[];
  onOpen: (view: string, id: string, target?:RouteTarget) => void;
  onOpenAttachment?: (file: TaskAttachment) => void;
};
const MarkdownLinks = React.createContext<LinkScope | null>(null);
const markdownComponents: Components = {
  // Attachment-derived Markdown must not initiate requests to a model-supplied image host.
  img: ({alt}) => <span>{alt}</span>,
  a: function SourceLink({href, children, node}) {
    const links = React.useContext(MarkdownLinks);
    if (!links) return <>{children}</>;
    const {files, index, onOpen, onOpenAttachment} = links;
    const fileIndex = node?.properties?.['data-task-attachment-index'];
    const file = href === ATTACHMENT_LINK && typeof fileIndex === 'number' ? files[fileIndex] : undefined;
    if (file && onOpenAttachment) return <button type="button" className="mist-xz-ref" onClick={() => onOpenAttachment(file)}>{children}</button>;
    const rawIdx = href?.startsWith('bambook://r/') ? href.slice(12) : '';
    const hit = /^(?:0|[1-9]\d*)$/.test(rawIdx) ? index[Number(rawIdx)] : undefined;
    if (hit) return <button type="button" className="mist-xz-ref" data-code={/\d/.test(hit.text) || undefined} onClick={() => hit.section ? onOpen(hit.view, hit.id, { section: hit.section }) : onOpen(hit.view, hit.id)}>{children}</button>;
    const source=agentSource(href);
    if(source)return <button type="button" className="mist-xz-ref" onClick={()=>onOpen(source.view,source.id,source.target)}>{children}</button>;
    return href && /^https?:/i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>;
  },
  table: ({ children }) => <div className="mist-xz-table"><table>{children}</table></div>,
};

function attachmentLinks(files: readonly TaskAttachment[]) {
  const byName = new Map<string, number | undefined>();
  files.forEach((file, index) => {
    if (file.name) byName.set(file.name, byName.has(file.name) ? undefined : index);
  });
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp('(?<![\\p{L}\\p{N}_./\\\\-])(' + names.map(escapeSourceLabel).join('|') + ')(?![\\p{L}\\p{N}_/\\\\-]|\\.[\\p{L}\\p{N}_])', 'gu');
  return {
    names,
    plugin: () => (tree: Root) => {
      if (!names.length) return;
      const visit = (parent: Parent) => {
        parent.children = parent.children.flatMap<Node>(child => {
          if ('children' in child && Array.isArray(child.children) && child.type !== 'link' && child.type !== 'linkReference') visit(child as Parent);
          if (child.type !== 'text' || !('value' in child) || typeof child.value !== 'string') return [child];
          const value = child.value, parts: (Link | Text)[] = [];
          let last = 0;
          for (const match of value.matchAll(pattern)) {
            const index = byName.get(match[0]);
            if (index === undefined) continue;
            if (match.index > last) parts.push({ type: 'text', value: value.slice(last, match.index) });
            // This marker comes from parsed text, never from a model-provided URL.
            parts.push({
              type: 'link', url: ATTACHMENT_LINK,
              data: { hProperties: { 'data-task-attachment-index': index } },
              children: [{ type: 'text', value: match[0] }],
            });
            last = match.index + match[0].length;
          }
          if (!parts.length) return [child];
          if (last < value.length) parts.push({ type: 'text', value: value.slice(last) });
          return parts;
        });
      };
      visit(tree);
    },
  };
}

const MarkdownBlock = React.memo(function MarkdownBlock({
  text,
  index,
  attachmentNames,
  remarkPlugins,
}: {
  text: string;
  index: RecordRef[];
  attachmentNames: readonly string[];
  remarkPlugins: Parameters<typeof Markdown>[0]['remarkPlugins'];
}) {
  const source = React.useMemo(() => linkRecords(text, index, attachmentNames), [text, index, attachmentNames]);
  return (
    <Markdown remarkPlugins={remarkPlugins} skipHtml urlTransform={safeUrlTransform} components={markdownComponents}>
      {source}
    </Markdown>
  );
});

export function XiaozhuMarkdown({ text, index, onOpen, attachments = EMPTY_ATTACHMENTS, onOpenAttachment, streaming = false }: {
  text: string; index: RecordRef[]; onOpen: (view: string, id: string, target?:RouteTarget) => void;
  attachments?: readonly TaskAttachment[]; onOpenAttachment?: (file: TaskAttachment) => void;
  streaming?: boolean;
}) {
  const files = onOpenAttachment ? attachments : EMPTY_ATTACHMENTS;
  const attachment = React.useMemo(() => attachmentLinks(files), [files]);
  const remarkPlugins = React.useMemo(() => [remarkGfm, attachment.plugin], [attachment.plugin]);
  const onOpenRef = React.useRef(onOpen);
  onOpenRef.current = onOpen;
  const onOpenAttachmentRef = React.useRef(onOpenAttachment);
  onOpenAttachmentRef.current = onOpenAttachment;
  const stableOnOpen = React.useCallback(
    (view: string, id: string, target?: RouteTarget) => (target !== undefined ? onOpenRef.current(view, id, target) : onOpenRef.current(view, id)),
    [],
  );
  const hasAttachmentHandler = Boolean(onOpenAttachment);
  const stableOnOpenAttachment = React.useMemo(
    () => (hasAttachmentHandler ? (file: TaskAttachment) => onOpenAttachmentRef.current?.(file) : undefined),
    [hasAttachmentHandler],
  );
  const linkScope = React.useMemo<LinkScope>(
    () => ({ files, index, onOpen: stableOnOpen, onOpenAttachment: stableOnOpenAttachment }),
    [files, index, stableOnOpen, stableOnOpenAttachment],
  );
  const blocks = React.useMemo(
    () => (streaming ? splitStreamingMarkdownBlocks(text) : null),
    [streaming, text],
  );
  return (
    <MarkdownLinks.Provider value={linkScope}>
      <div className="mist-xz-md" data-streaming={streaming ? 'true' : undefined}>
        {blocks ? (
          <>
            {blocks.frozenBlocks.map((block, i) => (
              <MarkdownBlock key={i} text={block} index={index} attachmentNames={attachment.names} remarkPlugins={remarkPlugins} />
            ))}
            {blocks.tailBlock && (
              <MarkdownBlock key="tail" text={blocks.tailBlock} index={index} attachmentNames={attachment.names} remarkPlugins={remarkPlugins} />
            )}
          </>
        ) : (
          <MarkdownBlock text={text} index={index} attachmentNames={attachment.names} remarkPlugins={remarkPlugins} />
        )}
      </div>
    </MarkdownLinks.Provider>
  );
}
