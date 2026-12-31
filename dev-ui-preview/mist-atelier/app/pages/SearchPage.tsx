import { isEnglishCatalogueLoaded, uiText, ui, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
/** 统一搜索结果页：与 ⌘K 共用记录源，只搜本公司，且只列当前账号能进入的页面中的记录。 */
import React from 'react';
import { Search } from 'lucide-react';
import { Banner, Button, Card, EmptyState, MistPage, PageHeader, Pagination, Tabs, TextInput, Toolbar } from '../../../../components/mist';
import { useNav } from '../nav';
import { useMistSession } from '../runtime/auth';
import { useMistWorkspace } from '../runtime/workspace';
import { rankSearchRecords, workspaceSearchRecords, type MistSearchHit } from '../runtime/search';
import { useTablePagination } from './modules/pageKit';
import { useImeEnterGuard } from './modules/useImeEnterGuard';
import type { View } from '../../../../types';

const PREVIEW = 8;
const PAGE_SIZE = 20;

function SearchResultGroupCard({ groupName, rows, full, filterKey, onExpand, onOpen }: {
  groupName: string;
  rows: MistSearchHit[];
  full: boolean;
  filterKey: string;
  onExpand: () => void;
  onOpen: (hit: MistSearchHit) => void;
}) {
  const { page, pages, start, end, setPage } = useTablePagination(rows.length, filterKey, PAGE_SIZE);
  const visible = full ? rows.slice(start, end) : rows.slice(0, PREVIEW);
  const groupLabel = uiText(groupName);
  return <section className="mist-section"><Card>
    <div className="mist-card-h"><b>{groupLabel}</b><span className="mist-note">{rows.length}{uiText(" 条")}</span></div>
    <div role="list" aria-label={groupLabel}>{visible.map(hit => <div key={`${hit.view}:${hit.id}`} role="listitem"><button type="button" className="mist-palette-it" style={{ width: '100%' }} onClick={() => onOpen(hit)}>
      <span>{hit.label}</span>{hit.hint && <>{' '}<small>{hit.hint}</small></>}
    </button></div>)}</div>
    {!full && rows.length > PREVIEW && <div className="mist-card-body"><Button variant="quiet" size="sm" onClick={onExpand}>{uiText("显示全部 ")}{rows.length}{uiText(" 条")}</Button></div>}
    {full && pages > 1 && <div className="mist-card-body" style={{ display: 'flex', justifyContent: 'flex-end' }}><Pagination page={page} pages={pages} onChange={setPage} /></div>}
  </Card></section>;
}

export function SearchPage() {
  const { route, go } = useNav(), session = useMistSession(), workspace = useMistWorkspace();
  const ime = useImeEnterGuard();
  const locale = useInterfaceLanguage();
  const enLoaded = locale === 'en-US' ? isEnglishCatalogueLoaded() : false;
  const query = route.section ?? '';
  const scopeKey = `${session.sessionKey ?? ''}\0${session.user?.id ?? ''}\0${workspace.workspace?.id ?? ''}`;
  const [draft, setDraft] = React.useState(query), [group, setGroup] = React.useState('all'), [expanded, setExpanded] = React.useState<string | null>(null);
  React.useEffect(() => { setDraft(query); setGroup('all'); setExpanded(null); }, [query, scopeKey]);
  const state = workspace.state;
  const hiddenSections = React.useMemo(() => new Set(workspace.workspace?.access?.hidden?.map(section => section.key) ?? []), [workspace.workspace?.access?.hidden]);
  const canCreateDevelopment = Boolean(session.hasPermission?.('products:write'));
  const canReadCustomers = typeof session.hasPermission === 'function' ? session.hasPermission('relations:read') : true;
  const canReadSuppliers = typeof session.hasPermission === 'function' ? session.hasPermission('suppliers:read') : true;
  const hits = React.useMemo(() => state ? rankSearchRecords(workspaceSearchRecords(state, view => session.canAccessView(view as View), { canCreateDevelopment, canReadCustomers, canReadSuppliers, hiddenSections }), query) : [], [state, query, session, canCreateDevelopment, canReadCustomers, canReadSuppliers, hiddenSections, locale, enLoaded]);
  const groups = [...new Set(hits.map(h => h.group))];
  const shown = group === 'all' ? groups : groups.filter(g => g === group);
  const submit = (e?: React.FormEvent) => { e?.preventDefault(); go('search', undefined, { section: draft.trim() || undefined }); };
  const open = (hit: MistSearchHit) => go(hit.view, hit.id, hit.target);
  return <MistPage>
    <PageHeader title={uiText("搜索结果")} />
    <form
      onSubmit={submit}
      onCompositionStart={ime.onCompositionStart}
      onCompositionEnd={ime.onCompositionEnd}
      onBlur={ime.onBlur}
      onKeyDown={event => {
        if (event.key === 'Enter' && ime.isImeEvent(event)) event.preventDefault();
      }}
    ><Toolbar right={<Button type="submit" variant="primary" icon={Search}>{uiText("搜索")}</Button>}>
      <TextInput data-search-page-input aria-label={uiText("搜索关键词")} icon={Search} maxLength={200} placeholder={uiText("名称、编号、客户、供应商… 多个词用空格分开")} value={draft} onChange={e => setDraft(e.target.value)} />
    </Toolbar></form>
    {!state ? <Banner tone="neutral" title={uiText("还没有打开公司")}>{uiText("进入一个公司后再搜索。")}</Banner>
      : !query.trim() ? <EmptyState icon={Search} title={uiText("输入关键词开始搜索")} />
      : !hits.length ? <EmptyState icon={Search} preserveTitle title={ui`没有找到「${query}」`} description={uiText("换个关键词或编号。")} />
      : <>
        <Tabs value={group} onChange={setGroup} options={[{ value: 'all', label: '全部', count: hits.length }, ...groups.map(g => ({ value: g, label: g, count: hits.filter(h => h.group === g).length }))]} />
        {shown.map(g => {
          const rows = hits.filter(h => h.group === g), full = group !== 'all' || expanded === g;
          return <SearchResultGroupCard key={g} groupName={g} rows={rows} full={full} filterKey={JSON.stringify([scopeKey, query, group, g, full])} onExpand={() => setExpanded(g)} onOpen={open} />;
        })}
      </>}
  </MistPage>;
}
