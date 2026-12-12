import React from 'react';
import { Banner, Button, Dialog } from '../../../../components/mist';
import { uiText } from '../../../../services/interfaceLanguage';
import { GENERATED_EXPORT_EVENT, type GeneratedExportRequest } from './exportRequests';

const DEFAULT_EXPORT_ERROR = '导出未能开始，请重试';

function exportErrorDetail(err: unknown): string {
  if (err instanceof Error) return err.message.trim();
  if (typeof err === 'string') return err.trim();
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message.trim();
  }
  return '';
}

/** A pending export is discarded if the account, company, permission, or route changes. */
export function ExportConfirmHost({ scope }: { scope: string }) {
  const [pending, setPending] = React.useState<(GeneratedExportRequest & { scope: string }) | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<{ detail: string } | null>(null);
  const scopeRef = React.useRef(scope);
  const executing = React.useRef(false);
  const mountedRef = React.useRef(true);
  const runIdRef = React.useRef(0);
  scopeRef.current = scope;

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runIdRef.current += 1;
    };
  }, []);

  React.useLayoutEffect(() => {
    runIdRef.current += 1;
    executing.current = false;
    setBusy(false);
    setPending(null);
    setError(null);
  }, [scope]);

  React.useEffect(() => {
    const receive = (raw: Event) => {
      if (raw.defaultPrevented) return;
      const request = (raw as CustomEvent<GeneratedExportRequest>).detail;
      if (!request || typeof request.run !== 'function' || typeof request.filename !== 'string') return;
      raw.preventDefault();
      runIdRef.current += 1;
      executing.current = false;
      setBusy(false);
      setError(null);
      setPending({ ...request, scope: scopeRef.current });
    };
    document.addEventListener(GENERATED_EXPORT_EVENT, receive);
    return () => document.removeEventListener(GENERATED_EXPORT_EVENT, receive);
  }, []);

  const current = pending?.scope === scope ? pending : null;
  const dismiss = () => {
    if (executing.current || busy) return;
    setPending(null);
    setError(null);
  };
  const startExport = () => {
    if (!current || current.scope !== scopeRef.current || executing.current) return;
    executing.current = true;
    const runId = ++runIdRef.current;
    const activeScope = current.scope;
    setError(null);
    const isActive = () => mountedRef.current && runIdRef.current === runId && scopeRef.current === activeScope;
    const fail = (err: unknown) => {
      if (!isActive()) return;
      executing.current = false;
      setBusy(false);
      setError({ detail: exportErrorDetail(err) });
    };
    try {
      const done = current.run();
      if (done && typeof (done as PromiseLike<void>).then === 'function') {
        setBusy(true);
        void Promise.resolve(done).then(
          () => {
            if (!isActive()) return;
            setBusy(false);
            setError(null);
            setPending(null);
          },
          fail,
        );
      } else if (isActive()) {
        setBusy(false);
        setError(null);
        setPending(null);
      }
    } catch (err) {
      fail(err);
    }
  };

  return (
    <Dialog
      open={!!current}
      onClose={dismiss}
      title={uiText('确认导出')}
      footer={
        <>
          <Button disabled={busy} onClick={dismiss}>{uiText('取消')}</Button>
          <Button variant="primary" loading={busy} disabled={busy} onClick={startExport}>{uiText('导出')}</Button>
        </>
      }
    >
      {current && (
        <div className="mist-col" style={{ gap: 8 }}>
          <span>{current.filename}</span>
          <span>{current.rowCount} {uiText('条记录')}</span>
          {error && (
            <Banner tone="bad" title={uiText(DEFAULT_EXPORT_ERROR)}>
              {error.detail && error.detail !== DEFAULT_EXPORT_ERROR ? uiText(error.detail) : undefined}
            </Banner>
          )}
        </div>
      )}
    </Dialog>
  );
}
