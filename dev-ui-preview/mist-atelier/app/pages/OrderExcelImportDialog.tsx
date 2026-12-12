import React from 'react';
import { Download, ExternalLink, RotateCcw, Upload } from 'lucide-react';
import { ui, uiText } from '../../../../services/interfaceLanguage';
import {
  Banner,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Mono,
  Pill,
  Tabs,
  UploadZone,
  useToast,
  type Column,
} from '../../../../components/mist';
import { fmt } from '../data';
import { useNav } from '../nav';
import { useOptionalMistSession } from '../runtime/auth';
import { defaultMemberId, workspaceMembers } from '../runtime/members';
import { useMistWorkspace } from '../runtime/workspace';
import {
  downloadOrderImportTemplate,
  parseOrderImportRows,
  parseSpreadsheetMatrix,
  readBrowserSpreadsheetFile,
  type OrderImportParseResult,
  type ParsedOrderGroup,
  type ParsedOrderRow,
} from '../runtime/orderExcelImport';

type ImportExecutionRow = {
  groupKey: string;
  customerName: string;
  poNumber: string;
  type: 'garment' | 'fabric';
  lineCount: number;
  currency: string;
  totalAmount: number | null;
  status: 'success' | 'failed' | 'skipped';
  orderId?: string;
  error?: string;
};

export function OrderExcelImportDialog({
  open,
  onClose,
  defaultType,
  canWrite,
}: {
  open: boolean;
  onClose: () => void;
  defaultType: 'garment' | 'fabric';
  canWrite: boolean;
}) {
  const { go } = useNav();
  const toast = useToast();
  const workspace = useMistWorkspace();
  const session = useOptionalMistSession();
  const members = React.useMemo(
    () => workspaceMembers(workspace.workspace, workspace.state, session?.user),
    [workspace.workspace, workspace.state, session?.user],
  );
  const defaultOwnerId = React.useMemo(
    () => defaultMemberId(members, session?.user?.id),
    [members, session?.user?.id],
  );

  const [pickerKey, setPickerKey] = React.useState(0);
  const [fileName, setFileName] = React.useState('');
  const [readError, setReadError] = React.useState('');
  const [parsed, setParsed] = React.useState<OrderImportParseResult | null>(null);
  const [viewTab, setViewTab] = React.useState<'orders' | 'rows'>('orders');
  const [importing, setImporting] = React.useState(false);
  const [progress, setProgress] = React.useState<{ current: number; total: number; label: string } | null>(null);
  const [results, setResults] = React.useState<ImportExecutionRow[] | null>(null);

  const alive = React.useRef(true);
  const runningRef = React.useRef(false);
  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reset = React.useCallback(() => {
    setFileName('');
    setReadError('');
    setParsed(null);
    setViewTab('orders');
    setProgress(null);
    setResults(null);
    setPickerKey(k => k + 1);
  }, []);

  React.useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const handleFiles = async (files: File[]) => {
    const file = files[0];
    if (!file || !workspace.state || importing) return;
    setFileName(file.name);
    setReadError('');
    setResults(null);
    setProgress(null);
    try {
      const content = await readBrowserSpreadsheetFile(file);
      const matrix = parseSpreadsheetMatrix(content, file.name);
      const next = parseOrderImportRows(matrix, {
        state: workspace.state,
        members,
        defaultOwnerId,
        defaultType,
      });
      if (!alive.current) return;
      if (next.fatalError) {
        setParsed(null);
        setReadError(next.fatalError);
      } else {
        setParsed(next);
        setViewTab('orders');
      }
    } catch (problem) {
      if (!alive.current) return;
      setParsed(null);
      setReadError(problem instanceof Error ? problem.message : '文件解析失败，请确认格式为 .xlsx / .xls / .csv');
    } finally {
      if (alive.current) setPickerKey(k => k + 1);
    }
  };

  const runImport = async () => {
    if (!canWrite || !parsed || !parsed.validGroups.length || importing || runningRef.current || workspace.pending) {
      return;
    }
    const queue = parsed.validGroups;
    runningRef.current = true;
    setImporting(true);
    setResults(null);
    const out: ImportExecutionRow[] = [];

    try {
      for (let i = 0; i < queue.length; i++) {
        const group = queue[i];
        if (!alive.current) break;
        setProgress({
          current: i + 1,
          total: queue.length,
          label: group.poNumber ? `${group.customerName} · ${group.poNumber}` : group.customerName,
        });
        try {
          const receipt = await workspace.run({
            type: 'order.create',
            payload: group.payload!,
          });
          const orderId = receipt.result.orderId ?? receipt.result.id;
          out.push({
            groupKey: group.groupKey,
            customerName: group.customerName,
            poNumber: group.poNumber,
            type: group.type,
            lineCount: group.lineCount,
            currency: group.currency,
            totalAmount: group.totalAmount,
            status: 'success',
            orderId,
          });
        } catch (problem) {
          const msg = problem instanceof Error ? problem.message : '订单创建失败';
          out.push({
            groupKey: group.groupKey,
            customerName: group.customerName,
            poNumber: group.poNumber,
            type: group.type,
            lineCount: group.lineCount,
            currency: group.currency,
            totalAmount: group.totalAmount,
            status: 'failed',
            error: msg,
          });
          // 若服务端返回未确认挂起状态，暂停后续提交以避免连锁冲突
          if ((problem as { mistPendingCommand?: unknown })?.mistPendingCommand) {
            for (let j = i + 1; j < queue.length; j++) {
              const rest = queue[j];
              out.push({
                groupKey: rest.groupKey,
                customerName: rest.customerName,
                poNumber: rest.poNumber,
                type: rest.type,
                lineCount: rest.lineCount,
                currency: rest.currency,
                totalAmount: rest.totalAmount,
                status: 'skipped',
                error: '上一笔请求结果待核对，已暂停后续导入',
              });
            }
            break;
          }
        }
      }
      if (!alive.current) return;
      setResults(out);
      const okCount = out.filter(r => r.status === 'success').length;
      const failCount = out.length - okCount;
      if (okCount > 0 && failCount === 0) {
        toast(ui`已导入 ${okCount} 单订单草稿`);
      } else if (okCount > 0) {
        toast(ui`成功 ${okCount} 单，失败 ${failCount} 单`);
      }
    } finally {
      runningRef.current = false;
      if (alive.current) {
        setImporting(false);
        setProgress(null);
      }
    }
  };

  const duplicatePoCount = parsed?.groups.filter(g => g.duplicatePoOrderCodes.length > 0).length ?? 0;

  const orderColumns: Column<ParsedOrderGroup>[] = [
    {
      key: 'po',
      header: uiText('PO / 客户'),
      width: 'minmax(170px, 1.5fr)',
      render: g => (
        <div className="mist-col" style={{ gap: 2 }}>
          <Mono>{g.poNumber || '—'}</Mono>
          <span className="mist-cell-sub">{g.customerName}</span>
        </div>
      ),
    },
    {
      key: 'scope',
      header: uiText('板块 / 贸易'),
      width: '120px',
      render: g => (
        <div className="mist-col" style={{ gap: 2 }}>
          <span>{uiText(g.type === 'fabric' ? '面料' : '成衣')}</span>
          <span className="mist-cell-sub">{uiText(g.tradeScope === 'domestic' ? '国内贸易' : '外贸出口')}</span>
        </div>
      ),
    },
    {
      key: 'season',
      header: uiText('季节 / 交期'),
      width: '115px',
      render: g => (
        <div className="mist-col" style={{ gap: 2 }}>
          <span>{g.season || '—'}</span>
          <span className="mist-cell-sub">{g.due || '—'}</span>
        </div>
      ),
    },
    {
      key: 'lines',
      header: uiText('条目 / 数量'),
      width: '120px',
      align: 'right',
      render: g => (
        <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}>
          <span className="mist-num">{g.totalQtySummary}</span>
          <span className="mist-cell-sub">{ui`${g.lineCount} 个条目`}</span>
        </div>
      ),
    },
    {
      key: 'amount',
      header: uiText('金额'),
      width: '120px',
      align: 'right',
      render: g => (
        <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}>
          <span className="mist-num">{g.totalAmount !== null ? fmt(g.totalAmount, 2) : '—'}</span>
          <span className="mist-cell-sub">{g.currency || '—'}</span>
        </div>
      ),
    },
    {
      key: 'owner',
      header: uiText('负责人'),
      width: '84px',
      hideOnMobile: true,
      render: g => g.ownerName || '—',
    },
    {
      key: 'status',
      header: uiText('校验结果'),
      width: 'minmax(180px, 1.8fr)',
      render: g => (
        <div className="mist-col" style={{ gap: 4 }}>
          <div className="mist-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Pill tone={!g.valid ? 'bad' : g.warnings.length ? 'warn' : 'ok'}>
              {uiText(!g.valid ? '待修正' : g.duplicatePoOrderCodes.length ? '重复 PO' : '可导入')}
            </Pill>
            <span className="mist-cell-sub">{ui`第 ${g.rowNumbers.join('、')} 行`}</span>
          </div>
          {g.errors.map((err, idx) => (
            <span key={`e-${idx}`} className="mist-cell-sub mist-tone-bad">
              {err}
            </span>
          ))}
          {g.warnings.map((warn, idx) => (
            <span key={`w-${idx}`} className="mist-cell-sub mist-tone-warn">
              {warn}
            </span>
          ))}
        </div>
      ),
    },
  ];

  const rowColumns: Column<ParsedOrderRow>[] = [
    { key: 'row', header: uiText('行号'), width: '60px', render: r => <Mono>{r.rowNumber}</Mono> },
    { key: 'customer', header: uiText('客户'), width: '130px', render: r => r.customerName },
    { key: 'po', header: uiText('PO号'), width: '110px', render: r => <Mono>{r.poNumber || '—'}</Mono> },
    {
      key: 'item',
      header: uiText('品名 / 款号'),
      width: 'minmax(150px, 1.5fr)',
      render: r => (
        <div className="mist-col" style={{ gap: 2 }}>
          <span>{r.name || '—'}</span>
          <span className="mist-cell-sub">{r.style || '—'}</span>
        </div>
      ),
    },
    {
      key: 'qty',
      header: uiText('数量 / 单价'),
      width: '120px',
      align: 'right',
      render: r => (
        <div className="mist-col" style={{ gap: 2, alignItems: 'flex-end' }}>
          <span className="mist-num">{r.qty !== null ? `${r.qty} ${r.unit || ''}`.trim() : '—'}</span>
          <span className="mist-cell-sub">{r.price !== null ? fmt(r.price, 2) : '—'}</span>
        </div>
      ),
    },
    {
      key: 'check',
      header: uiText('状态'),
      width: 'minmax(170px, 1.6fr)',
      render: r =>
        r.errors.length ? (
          <span className="mist-cell-sub mist-tone-bad">{r.errors.join('；')}</span>
        ) : r.warnings.length ? (
          <span className="mist-cell-sub mist-tone-warn">{r.warnings.join('；')}</span>
        ) : (
          <Pill tone="ok">{uiText('通过')}</Pill>
        ),
    },
  ];

  const resultColumns: Column<ImportExecutionRow>[] = [
    {
      key: 'po',
      header: uiText('PO / 客户'),
      width: 'minmax(170px, 1.5fr)',
      render: r => (
        <div className="mist-col" style={{ gap: 2 }}>
          <Mono>{r.poNumber || '—'}</Mono>
          <span className="mist-cell-sub">{r.customerName}</span>
        </div>
      ),
    },
    {
      key: 'lines',
      header: uiText('条目数'),
      width: '80px',
      align: 'right',
      render: r => <span className="mist-num">{r.lineCount}</span>,
    },
    {
      key: 'amount',
      header: uiText('金额'),
      width: '120px',
      align: 'right',
      render: r => (
        <span className="mist-num">
          {r.totalAmount !== null ? `${fmt(r.totalAmount, 2)} ${r.currency}` : '—'}
        </span>
      ),
    },
    {
      key: 'status',
      header: uiText('结果'),
      width: 'minmax(180px, 1.8fr)',
      render: r => (
        <div className="mist-col" style={{ gap: 4 }}>
          <Pill tone={r.status === 'success' ? 'ok' : r.status === 'skipped' ? 'warn' : 'bad'}>
            {uiText(r.status === 'success' ? '已创建草稿' : r.status === 'skipped' ? '已暂停' : '失败')}
          </Pill>
          {r.error && <span className="mist-cell-sub mist-tone-bad">{r.error}</span>}
        </div>
      ),
    },
    {
      key: 'act',
      header: '',
      width: '96px',
      align: 'right',
      render: r =>
        r.orderId ? (
          <Button
            size="sm"
            variant="quiet"
            iconRight={ExternalLink}
            onClick={() => {
              onClose();
              go('orders/detail', r.orderId, { section: r.type });
            }}
          >
            {uiText('查看订单')}
          </Button>
        ) : null,
    },
  ];

  const okResultsCount = results?.filter(r => r.status === 'success').length ?? 0;
  const failResultsCount = results ? results.length - okResultsCount : 0;

  const footer = results ? (
    <>
      <Button variant="quiet" icon={RotateCcw} onClick={reset}>
        {uiText('继续导入')}
      </Button>
      <span className="mist-spacer" />
      <Button variant="primary" onClick={onClose}>
        {uiText('完成')}
      </Button>
    </>
  ) : (
    <>
      <Button
        variant="quiet"
        icon={Download}
        disabled={importing}
        onClick={() => downloadOrderImportTemplate({ defaultType })}
      >
        {uiText('下载标准模板')}
      </Button>
      <span className="mist-spacer" />
      <Button disabled={importing} onClick={onClose}>
        {uiText('取消')}
      </Button>
      <Button
        variant="primary"
        icon={Upload}
        loading={importing}
        disabled={!canWrite || !parsed || !parsed.validGroups.length || importing || !!workspace.pending}
        onClick={() => void runImport()}
      >
        {parsed && parsed.validGroups.length > 0
          ? ui`生成 ${parsed.validGroups.length} 单草稿订单`
          : uiText('开始导入')}
      </Button>
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!importing) onClose();
      }}
      title={uiText('批量导入订单')}
      width={920}
      footer={footer}
    >
      <div className="mist-col" style={{ gap: 12 }}>
        {!canWrite && (
          <Banner variant="notice" tone="neutral" title={uiText('只读')}>
            {uiText('当前账号没有订单写权限。')}
          </Banner>
        )}
        {workspace.pending && !importing && (
          <Banner variant="notice" tone="warn" title={uiText('存在待核对的操作')}>
            {uiText('请先核对上一笔请求结果后再批量导入。')}
          </Banner>
        )}
        {readError && <Banner tone="bad" title={uiText('表格无法解析')}>{readError}</Banner>}

        {!results && !parsed && (
          <UploadZone
            key={pickerKey}
            title={uiText('选择或拖入 .xlsx / .csv 订单明细表')}
            accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
            multiple={false}
            onFiles={files => void handleFiles(files)}
          />
        )}

        {progress && (
          <div className="mist-col" style={{ gap: 6 }} data-import-progress>
            <div className="mist-row" style={{ gap: 8 }}>
              <span>{ui`正在生成草稿 ${progress.current} / ${progress.total}`}</span>
              <span className="mist-muted">{progress.label}</span>
            </div>
            <div
              role="progressbar"
              aria-valuenow={progress.current}
              aria-valuemin={0}
              aria-valuemax={progress.total}
              style={{
                width: '100%',
                height: 6,
                background: 'var(--mist-surface-2)',
                borderRadius: 'var(--mist-r-pill)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${Math.round((progress.current / Math.max(1, progress.total)) * 100)}%`,
                  height: '100%',
                  background: 'var(--mist-accent)',
                  transition: 'width 160ms ease',
                }}
              />
            </div>
          </div>
        )}

        {parsed && !results && (
          <>
            <div className="mist-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Mono>{fileName}</Mono>
              <Pill tone="ok">{ui`可导入 ${parsed.validGroups.length} 单`}</Pill>
              {parsed.invalidGroups.length > 0 && (
                <Pill tone="bad">{ui`待修正 ${parsed.invalidGroups.length} 单`}</Pill>
              )}
              {duplicatePoCount > 0 && (
                <Pill tone="warn">{ui`重复 PO 提醒 ${duplicatePoCount} 单`}</Pill>
              )}
              <span className="mist-spacer" />
              <Button size="sm" variant="quiet" icon={RotateCcw} disabled={importing} onClick={reset}>
                {uiText('重新选择文件')}
              </Button>
            </div>

            {parsed.invalidGroups.length > 0 && parsed.validGroups.length > 0 && (
              <Banner variant="notice" tone="warn" title={uiText('部分订单含校验错误')}>
                {ui`导入时将自动跳过 ${parsed.invalidGroups.length} 单待修正记录，仅生成 ${parsed.validGroups.length} 单有效草稿。`}
              </Banner>
            )}

            <Tabs<'orders' | 'rows'>
              value={viewTab}
              onChange={setViewTab}
              options={[
                { value: 'orders', label: '按订单预览', count: parsed.groups.length },
                { value: 'rows', label: '逐行明细', count: parsed.rows.length },
              ]}
            />

            <div style={{ maxHeight: 360, overflow: 'auto' }}>
              {viewTab === 'orders' ? (
                <DataTable
                  ariaLabel={uiText('待导入订单预览')}
                  density="compact"
                  columns={orderColumns}
                  rows={parsed.groups}
                  rowKey={g => g.groupKey}
                  empty={<EmptyState compact title={uiText('没有待导入订单')} />}
                />
              ) : (
                <DataTable
                  ariaLabel={uiText('逐行校验明细')}
                  density="compact"
                  columns={rowColumns}
                  rows={parsed.rows}
                  rowKey={r => String(r.rowNumber)}
                  empty={<EmptyState compact title={uiText('没有明细行')} />}
                />
              )}
            </div>
          </>
        )}

        {results && (
          <>
            <Banner
              variant="status"
              tone={failResultsCount === 0 ? 'ok' : okResultsCount > 0 ? 'warn' : 'bad'}
              title={
                failResultsCount === 0
                  ? ui`全部导入完成（${okResultsCount} 单草稿）`
                  : ui`导入完成：成功 ${okResultsCount} 单，失败 ${failResultsCount} 单`
              }
            />
            <div style={{ maxHeight: 360, overflow: 'auto' }}>
              <DataTable
                ariaLabel={uiText('批量导入结果')}
                density="compact"
                columns={resultColumns}
                rows={results}
                rowKey={r => r.groupKey}
                empty={<EmptyState compact title={uiText('无导入结果')} />}
              />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
