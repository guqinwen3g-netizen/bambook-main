import { interfaceLocale, useInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { uiText, ui } from '../../../../../services/interfaceLanguage';
import {businessToday} from '../../runtime/businessClock';
/** Business page kit: Mist compositions shared by module pages (list + detail, reasoned actions). */
import React from 'react';
import { ArrowRight, ChevronDown, ChevronUp, type LucideIcon } from 'lucide-react';
import { BackLink, Button, Card, Drawer, Facts, MistPage } from '../../../../../components/mist';
import { useNav } from '../../nav';

const COMPACT_QUERY = '(max-width: 1180px)';
const detailActionName=(button:HTMLElement)=>(button.getAttribute('aria-label')||button.textContent||'').trim();
/** The sticky preview column is hidden by Mist CSS at ≤1180px; detail then opens in a drawer. */
export function useCompactLayout(mediaQuery = COMPACT_QUERY) {
  const query = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(mediaQuery).matches;
  const [compact, setCompact] = React.useState(query);
  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(mediaQuery), update = () => setCompact(media.matches);
    update(); media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  return compact;
}

export const DetailSurface = React.createContext<'card' | 'drawer'>('card');
/** Where a detail renders: the sticky preview card or the compact drawer (which already shows the title). */
export const useDetailSurface = () => React.useContext(DetailSurface);
/** Detail body: card padding in the preview column, plain column inside the drawer. */
export function DetailBody({ heading, children, style, ...rest }: { heading?: React.ReactNode; children: React.ReactNode } & Omit<React.HTMLAttributes<HTMLDivElement>, "title">) {
  const surface = useDetailSurface();
  return <div className={surface === 'drawer' ? 'mist-col' : 'mist-preview-b'} {...rest} style={{ paddingBottom: 84, scrollMarginBottom: 96, ...style }}>{surface === "card" && heading}{uiText(children)}</div>;
}

/** T2 list + sticky detail card. On compact layouts the same detail opens in a drawer after an explicit pick.
 * With `summary` (null while nothing is picked) the desktop column is the narrow T2 quick preview and the
 * complete detail moves to its own page (see useListDetailRoute / ListDetailPage); the compact drawer keeps the complete detail. */
export function ListDetail({ list, detail, summary, drawerTitle, preserveDrawerTitle = false, drawerSub, preserveDrawerSub = false, drawerOpen, onDrawerClose, freezeLayout = false }: {
  list: React.ReactNode; detail: React.ReactNode; summary?: React.ReactNode | null; drawerTitle: React.ReactNode; preserveDrawerTitle?: boolean; drawerSub?: React.ReactNode; preserveDrawerSub?: boolean; drawerOpen: boolean; onDrawerClose: () => void; freezeLayout?: boolean;
}) {
  const mediaCompact = useCompactLayout(), [compact,setCompact] = React.useState(mediaCompact), summaryMode = summary !== undefined;
  const surface=React.useRef<HTMLDivElement>(null), lastAction=React.useRef(''), wasFrozen=React.useRef(freezeLayout);
  // A responsive detail drawer must not mount above an active editor or remove
  // its parent drawer. Apply the current viewport once that action has closed.
  React.useLayoutEffect(()=>{
    const released=wasFrozen.current&&!freezeLayout;wasFrozen.current=freezeLayout;
    if(freezeLayout)return;
    const returnToPreview=released&&compact&&!mediaCompact;setCompact(mediaCompact);
    if(returnToPreview)queueMicrotask(()=>{
      // Closing a mobile action can remove both its dialog and parent drawer.
      // Restore the equivalent action only when their old focus is now unclaimed.
      const root=surface.current;
      if(!root?.isConnected||document.activeElement!==document.body||document.querySelector('[role="dialog"][aria-modal="true"]'))return;
      const preview=root.querySelector<HTMLElement>('.mist-preview');
      const target=Array.from(preview?.querySelectorAll<HTMLButtonElement>('button:not([disabled])')||[]).find(button=>detailActionName(button)===lastAction.current);
      (target||preview)?.focus();
    });
  },[mediaCompact,freezeLayout,compact]);
  const showAside = !compact && (!summaryMode || summary !== null);
  return <div ref={surface} onFocusCapture={event=>{const button=(event.target as HTMLElement).closest('button');if(button)lastAction.current=detailActionName(button);}} className={showAside ? 'mist-split' : 'mist-grid'} data-list-detail="" data-preview-summary={showAside && summaryMode ? '' : undefined}>
    {showAside ? list : <div className="mist-col-12">{list}</div>}
    {showAside && <Card as="aside" tabIndex={-1} className="mist-preview" aria-label={uiText(summaryMode ? '记录预览' : undefined)}>{uiText(summaryMode ? summary ?? detail : detail)}</Card>}
    {compact && <Drawer open={drawerOpen} onClose={onDrawerClose} title={preserveDrawerTitle ? drawerTitle : uiText(drawerTitle)} preserveTitle={preserveDrawerTitle} sub={preserveDrawerSub ? drawerSub : uiText(drawerSub)} preserveSub={preserveDrawerSub} size="lg"><DetailSurface.Provider value="drawer">{detail}</DetailSurface.Provider></Drawer>}
  </div>;
}

/** T2 quick-preview content: recognise the record and decide whether to open it. Tables, attachments and history stay on the full page. */
export type PreviewSummaryData = { stage?: React.ReactNode; code?: React.ReactNode; status?: React.ReactNode; title: React.ReactNode; description?: React.ReactNode; facts?: Array<{ label: React.ReactNode; value: React.ReactNode }>; extra?: React.ReactNode };
export function PreviewSummary({ data, actions, openLabel, onOpen, ...rest }: { data: PreviewSummaryData; actions?: React.ReactNode; openLabel: string; onOpen: () => void } & Omit<React.HTMLAttributes<HTMLDivElement>, 'title'>) {
  return <>{data.stage}<div className="mist-preview-b" data-preview-body="" {...rest}>
    <div className="mist-col mist-preview-head">
      {(data.code || data.status) && <div className="mist-row">{data.code && <span className="mist-mono mist-muted mist-preview-code">{data.code}</span>}<span className="mist-spacer" />{data.status}</div>}
      <div className="mist-h2 mist-preview-title">{data.title}</div>
      {data.description && <p className="mist-sub mist-preview-desc">{data.description}</p>}
    </div>
    {!!data.facts?.length && <Facts items={data.facts} />}
    {data.extra}{actions}
    <Button variant="primary" block iconRight={ArrowRight} onClick={onOpen}>{uiText(openLabel)}</Button>
  </div></>;
}
/** Full-page mode of a list + detail screen (`detail=full` on the route); returning keeps the record picked in the list. */
export function useListDetailRoute() {
  const { route, go } = useNav();
  const active = route.detail === 'full' && !!route.id;
  const open = (id: string) => { const { view, id: _id, detail: _detail, ...target } = route; go(view, id, { ...target, detail: 'full' }); };
  const back = () => { const { view, id, detail: _detail, ...target } = route; go(view, id, target, { keepScroll: true }); };
  return { active, open, back };
}
export function ListDetailPage({ backLabel, onBack, children, before, after }: { backLabel: string; onBack: () => void; children: React.ReactNode; before?: React.ReactNode; after?: React.ReactNode }) {
  return <MistPage><BackLink onClick={onBack}>{ui`返回${uiText(backLabel)}`}</BackLink>{before}<Card className="mist-section" data-list-detail-page="">{uiText(children)}</Card>{after}</MistPage>;
}

const cleanReason = (reason?: string | false) => (typeof reason === 'string' ? reason.trim() : '');
export type ReasonedAction = { label: string; icon?: LucideIcon; onClick: () => void; primary?: boolean; danger?: boolean; reason?: string | false; hidden?: boolean; hoverOnly?: boolean; guideKey?: string; guideLabel?: string; sensitive?: boolean };
/** Every unavailable action stays visible with the concrete reason; hoverOnly keeps the reason in the tooltip instead of a second line; groupReasons collapses duplicate reasons into one shared note linked by aria-describedby. */
export function ActionBar({ actions, busy, groupReasons }: { actions: ReasonedAction[]; busy?: boolean; groupReasons?: boolean }) {
  const baseId = React.useId();
  const locale = useInterfaceLanguage();
  const visible = actions.filter(action => !action.hidden);
  if (!visible.length) return null;
  const blocked = visible.flatMap(action => {
    const cleaned = cleanReason(action.reason);
    return cleaned && !action.hoverOnly ? [{ action, cleaned, translated: uiText(cleaned) }] : [];
  });
  const groups: Array<{ reason: string; labels: string[]; id: string }> = [];
  const groupByReason = new Map<string, { reason: string; labels: string[]; id: string }>();
  if (groupReasons) {
    for (const item of blocked) {
      const key = item.translated;
      const existing = groupByReason.get(key);
      if (existing) existing.labels.push(item.action.label);
      else {
        const group = { reason: key, labels: [item.action.label], id: `${baseId}-reason-${groups.length}` };
        groupByReason.set(key, group);
        groups.push(group);
      }
    }
  }
  const isEn = locale === 'en-US';
  const labelSep = isEn ? ', ' : '、';
  const colon = isEn ? ': ' : '：';
  return <div className="mist-col">
    <div className="mist-row mist-module-actions">
      {visible.map(action => {
        const cleaned = cleanReason(action.reason);
        const translated = cleaned ? uiText(cleaned) : '';
        const group = groupReasons && cleaned && !action.hoverOnly ? groupByReason.get(translated) : undefined;
        return (
          <Button key={action.label} icon={action.icon} variant={action.primary ? 'primary' : action.danger ? 'danger' : undefined} disabled={busy || !!cleaned} title={translated || undefined} aria-describedby={group?.id} data-ai-guide={action.guideKey} data-ai-guide-label={action.guideKey ? uiText(action.guideLabel || action.label) : undefined} data-ai-sensitive={action.sensitive === true ? 'true' : action.sensitive === false ? 'false' : undefined} onClick={action.onClick}>{uiText(action.label)}</Button>
        );
      })}
    </div>
    {groupReasons
      ? groups.length > 0 && <div className="mist-col" data-action-reasons>{groups.map(group => <span key={group.id} id={group.id} className="mist-note">{group.labels.map(label => uiText(label)).join(labelSep)}{colon}{group.reason}</span>)}</div>
      : blocked.length > 0 && <div className="mist-col" data-action-reasons>{blocked.map(item => <span key={item.action.label} className="mist-note">{uiText(item.action.label)}{colon}{item.translated}</span>)}</div>}
  </div>;
}

/** A titled block inside a detail card. */
export function DetailBlock({ title, aside, children }: { title: React.ReactNode; aside?: React.ReactNode; children: React.ReactNode }) {
  return <section className="mist-col" data-detail-block>
    <div className="mist-row" data-detail-block-h><h3 className="mist-detail-block-title">{uiText(title)}</h3><span className="mist-spacer" />{aside}</div>
    {uiText(children)}
  </section>;
}

export const isoDay = (value: string) => (value || '').slice(0, 10);
export const todayIso = businessToday;
/** 应用业务时区（与服务端 BUSINESS_TIME_ZONE、platformBusinessDate、审批中心同口径）。 */
export const BUSINESS_TZ = 'Asia/Shanghai';
/** 时刻（ISO 时间戳）所在的业务日；纯日期原样返回。不能直接截取 UTC 字符串，否则北京时间 0–8 点会落到前一天。 */
export const businessDay = (value: string) => {
  const raw = value || '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw) || !/^\d{4}-\d{2}-\d{2}T/.test(raw)) return isoDay(raw);
  const at = new Date(raw); if (!Number.isFinite(at.getTime())) return isoDay(raw);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const get = (k: string) => parts.find(p => p.type === k)?.value || '';
  return get('year') + '-' + get('month') + '-' + get('day');
};
/** 完整时刻，按业务时区显示（操作记录等）。 */
export const businessWhen = (value: string) => { const at = new Date(value); return Number.isFinite(at.getTime()) ? at.toLocaleString(interfaceLocale(), { timeZone: BUSINESS_TZ }) : '—'; };
export const shortWhen = (value: string) => { const day = businessDay(value); return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day.slice(5).replace('-', '/') : '—'; };
/** 为金额文本的整数部分补千分位（兼容纯数字、"USD 73000.00" 及 "73000.00 USD" 形式），保留原有小数精度且不改写非法值。 */
export function formatDisplayAmount(value: string): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return value;
  const m = /^([A-Z]{3}\s+)?(-?\d+(?:\.\d+)?)(\s+[A-Z]{3})?$/.exec(trimmed);
  if (!m || (m[1] && m[3])) return value;
  const num = Number(m[2]);
  if (!Number.isFinite(num)) return value;
  const [intPart, fracPart] = m[2].split('.');
  const negative = intPart.startsWith('-');
  const digits = negative ? intPart.slice(1) : intPart;
  let formattedInt = '';
  for (let i = digits.length; i > 0; i -= 3) {
    const start = Math.max(0, i - 3);
    formattedInt = formattedInt ? `${digits.slice(start, i)},${formattedInt}` : digits.slice(start, i);
  }
  return `${m[1] || ''}${negative ? '-' : ''}${formattedInt}${fracPart !== undefined ? `.${fracPart}` : ''}${m[3] || ''}`;
}

/** Detailed specifications and history are available without dominating the current task. */
export function RecordDisclosure({title, children}: {title: string; children: React.ReactNode}) {
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  return <div className="mist-col"><div className="mist-row"><Button variant="quiet" icon={open ? ChevronUp : ChevronDown} aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>{uiText(title)}</Button></div>{open && <div id={id}>{children}</div>}</div>;
}

/** Shared client-side table pagination: resets to page 1 on filter/scope change and clamps down when rows shrink. */
export function useTablePagination(total: number, filterKey: string, pageSize = 20) {
  const [page, setPage] = React.useState(1);
  const size = Number.isFinite(pageSize) && pageSize >= 1 ? Math.floor(pageSize) : 20;
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  const pages = Math.max(1, Math.ceil(safeTotal / size));
  const prevKeyRef = React.useRef(filterKey);
  const currentPage = prevKeyRef.current !== filterKey ? 1 : Math.min(Math.max(1, page), pages);
  React.useEffect(() => {
    if (prevKeyRef.current !== filterKey) {
      prevKeyRef.current = filterKey;
      setPage(1);
    } else if (page > pages) {
      setPage(pages);
    } else if (page < 1) {
      setPage(1);
    }
  }, [filterKey, page, pages]);
  const start = (currentPage - 1) * size;
  return { page: currentPage, pages, start, end: currentPage * size, setPage };
}
