/** 小竹回答里的编号、客户名自动链到对应记录：只匹配当前账号已读到的记录，不猜。 */
import type { MistState } from '../../../../server/src/shared/mistWorkspace';

import type { AgentTaskTrailItem } from '../../../../server/src/shared/mistAgentTasks';
import type { RouteTarget } from '../nav';
import type { Link, Root, Text } from 'mdast';
import type { Node, Parent } from 'unist';

export type RecordRef = { text: string; view: string; id: string; target?: RouteTarget };

export function reportRecordKey(view:string,id:string,target?:RouteTarget){
  const coordinates=Object.entries(target??{}).filter(([,value])=>value!==undefined).sort(([a],[b])=>a.localeCompare(b));
  return JSON.stringify([view,id,coordinates]);
}

type TrailRef=NonNullable<AgentTaskTrailItem['ref']>;
export function trailRecordDestination(ref:TrailRef|undefined) {
  if(!ref?.view||!ref.id)return;
  const {view,id,section,versionId,orderLineId}=ref;
  const target={...(section?{section}:{}),...(versionId?{versionId}:{}),...(orderLineId?{orderLineId}:{})};
  return {view,id,...(Object.keys(target).length?{target}:{} )};
}

/** A report can auto-link a label only when its own verified reads agree on the destination. */
export function taskReportRecordSources(trail: readonly AgentTaskTrailItem[] | undefined) {
  const labels = new Map<string, RecordRef | undefined>();
  const destinations = new Set<string>();
  for (const step of trail ?? []) {
    if (step.kind !== 'read' || step.failed || step.completed === false) continue;
    const refs = step.ref ? [step.ref, ...(step.refs ?? [])] : step.refs ?? [];
    for (const ref of refs) {
      const destination=trailRecordDestination(ref);
      if(!destination)continue;
      const key=reportRecordKey(destination.view,destination.id,destination.target);
      destinations.add(key);
      const text = ref.label.trim();
      if (text.length < 4) continue;
      if (!labels.has(text)) {
        labels.set(text, {text,...destination});
        continue;
      }
      const previous = labels.get(text);
      if (previous && reportRecordKey(previous.view,previous.id,previous.target)!==key) {
        labels.set(text, undefined);
      }
    }
  }
  return { index:[...labels.values()].filter((ref): ref is RecordRef => ref !== undefined),destinations };
}
export function recordIndex(state: MistState | null | undefined): RecordRef[] {
  if (!state) return [];
  const s: any = state, out: RecordRef[] = [], seen = new Set<string>();
  const add = (text: unknown, view: string, id: unknown) => { if (typeof text !== 'string' || typeof id !== 'string') return; const t = text.trim(); if (t.length < 4 || seen.has(t)) return; seen.add(t); out.push({ text: t, view, id }); };
  for (const o of s.orders ?? []) add(o.code, 'orders/detail', o.id);
  for (const d of s.devs ?? []) add(d.code, 'development/detail', d.id);
  for (const c of s.customers ?? []) { add(c.code, 'crm', c.id); add(c.name, 'crm', c.id); }
  for (const p of s.fulfillment?.purchases ?? []) add(p.code, 'procurement', p.id);
  for (const x of s.fulfillment?.shipments ?? []) add(x.code, 'shipments', x.id);
  for (const i of s.invoices ?? []) add(i.code, 'invoices', i.id);
  for (const q of s.market?.quotations ?? []) add(q.code, 'quotations', q.id);
  for (const sp of s.market?.suppliers ?? []) { add(sp.code, 'suppliers', sp.id); add(sp.name, 'suppliers', sp.id); }
  return out.sort((a, b) => b.text.length - a.text.length);
}
export const escapeSourceLabel = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const REPORT_RECORD_LINK = 'bambook://report-record';

/** Link only parsed report text. A Markdown-authored URL cannot carry these record coordinates. */
export function linkRecords(tree: Root, index: RecordRef[], attachmentNames: readonly string[] = []) {
  if (!index.length) return;
  const filenames = new Set(attachmentNames);
  const names = [...new Set([...index.map(r => r.text), ...filenames])].sort((a, b) => b.length - a.length);
  const pattern = new RegExp('(?<![\\w-])(' + names.map(escapeSourceLabel).join('|') + ')(?![\\w-])', 'g');
  const at = new Map(index.map((r, i) => [r.text, i]));
  const visit = (parent: Parent) => {
    parent.children = parent.children.flatMap<Node>(child => {
      if (child.type === 'link' || child.type === 'linkReference') return [child];
      if ('children' in child && Array.isArray(child.children)) visit(child as Parent);
      if (child.type !== 'text' || !('value' in child) || typeof child.value !== 'string') return [child];
      const value = child.value, parts: (Link | Text)[] = [];
      let offset = 0;
      for (const match of value.matchAll(pattern)) {
        const position = at.get(match[0]);
        if (position === undefined || filenames.has(match[0])) continue;
        if (match.index > offset) parts.push({ type: 'text', value: value.slice(offset, match.index) });
        parts.push({
          type: 'link', url: REPORT_RECORD_LINK,
          data: { hProperties: { 'data-report-record-index': position } },
          children: [{ type: 'text', value: match[0] }],
        });
        offset = match.index + match[0].length;
      }
      if (!parts.length) return [child];
      if (offset < value.length) parts.push({ type: 'text', value: value.slice(offset) });
      return parts;
    });
  };
  visit(tree);
}
