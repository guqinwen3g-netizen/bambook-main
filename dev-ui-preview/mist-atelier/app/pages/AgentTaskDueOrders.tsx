import React from 'react';
import { Button, DataTable, EmptyState, Mono, Pagination, TextLink, type Column } from '../../../../components/mist';
import { uiText } from '../../../../services/interfaceLanguage';
import { FailureNotice } from '../runtime/FailureNotice';
import { withRequestDeadline } from '../runtime/requestDeadline';
import { mistApiRequest } from '../runtime/workspace';

type DueOrder = { id: string; code: string; due: string; state: string };
type DueOrderPage = { items: DueOrder[]; total: number; revision: number; nextOffset?: number };
type PageRequest = { offset: number; revision?: number };
const FIRST_PAGE: PageRequest = { offset: 0 };
const PAGE_SIZE = 20;

export function AgentTaskDueOrders({ endpoint, count, onOpenOrder, onAccessChanged }: {
  endpoint: string;
  count: number;
  onOpenOrder: (id: string) => void;
  onAccessChanged: () => void;
}) {
  const regionId = React.useId();
  const [expanded, setExpanded] = React.useState(false);
  const [page, setPage] = React.useState<(DueOrderPage & { offset: number }) | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [failure, setFailure] = React.useState<{ title: string; request: PageRequest } | null>(null);
  const request = React.useRef<AbortController | null>(null);
  const closeRequest = React.useCallback(() => {
    const active = request.current;
    request.current = null;
    active?.abort();
  }, []);
  React.useEffect(() => closeRequest, [closeRequest]);

  const load = async (position: PageRequest) => {
    if (request.current) return;
    const abort = new AbortController();
    request.current = abort;
    setLoading(true);
    setFailure(null);
    const params = new URLSearchParams({ offset: String(position.offset) });
    if (position.revision !== undefined) params.set('revision', String(position.revision));
    try {
      const result: DueOrderPage = await withRequestDeadline(abort, 10_000, '订单清单读取失败', signal =>
        mistApiRequest(endpoint + '?' + params, { cache: 'no-store', signal }));
      if (request.current !== abort || abort.signal.aborted) return;
      if (position.revision !== undefined && result.revision !== position.revision) {
        setPage(null);
        setFailure({ title: '订单清单已更新', request: FIRST_PAGE });
      } else {
        setPage({ ...result, offset: position.offset });
      }
    } catch (error) {
      if (request.current !== abort) return;
      const status = Number((error as { status?: number })?.status);
      if ([401, 403, 404].includes(status)) {
        setPage(null);
        setExpanded(false);
        onAccessChanged();
      } else if (status === 409) {
        setPage(null);
        setFailure({ title: '订单清单已更新', request: FIRST_PAGE });
      } else {
        setFailure({ title: '订单清单读取失败', request: position });
      }
    } finally {
      if (request.current === abort) {
        request.current = null;
        setLoading(false);
      }
    }
  };

  const toggle = () => {
    if (expanded) {
      closeRequest();
      setExpanded(false);
      setPage(null);
      setLoading(false);
      setFailure(null);
    } else {
      setExpanded(true);
      void load(FIRST_PAGE);
    }
  };

  const columns: Column<DueOrder>[] = [
    { key: 'code', header: '订单', render: order => <TextLink onClick={() => onOpenOrder(order.id)}><Mono>{order.code}</Mono></TextLink> },
    { key: 'due', header: '交期', render: order => <Mono>{order.due || '—'}</Mono> },
    { key: 'state', header: '状态', render: order => uiText(order.state) },
  ];
  const pages = page ? Math.ceil(page.total / PAGE_SIZE) : 0;
  const currentPage = page ? Math.floor(page.offset / PAGE_SIZE) + 1 : 1;

  return <div className="mist-col">
    <div className="mist-row" data-wrap>
      <Button size="sm" aria-expanded={expanded} aria-controls={regionId} onClick={toggle}>
        {uiText(expanded ? '收起订单清单' : '查看订单清单')}
      </Button>
      <span className="mist-note">{count}</span>
    </div>
    {expanded && <div id={regionId} className="mist-col">
      {failure && <FailureNotice title={uiText(failure.title)} retry={() => void load(failure.request)} retryLabel="重新读取" />}
      {(loading || page) && <DataTable ariaLabel={uiText('订单清单')} density="compact" loading={loading}
        columns={columns} rows={page?.items ?? []} rowKey={order => order.id}
        empty={<EmptyState title={uiText('还没有订单')} compact />}
        footer={page && pages > 1 && <div className="mist-row">
          <Pagination page={currentPage} pages={pages} onChange={next => {
            const offset = next > currentPage ? page.nextOffset : Math.max(0, page.offset - PAGE_SIZE);
            if (offset !== undefined) void load({ offset, revision: page.revision });
          }} />
        </div>} />}
    </div>}
  </div>;
}
