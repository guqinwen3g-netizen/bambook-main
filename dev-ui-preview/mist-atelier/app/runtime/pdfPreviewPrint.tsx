import React from 'react';
import { Download, FileText, Printer } from 'lucide-react';
import { Banner, Button, Dialog } from '../../../../components/mist';
import { uiText, useInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { sanitizeExportFilename, trackPendingBlobUrl } from './exportRequests';

export type PdfPreviewOpenOptions = {
  /** Dialog heading and iframe accessible title. */
  title?: string;
  /** Suggested filename for fallback PDF download; sanitized before use. */
  filename?: string;
  /** Loads the PDF blob; executed after synchronous popup attempt. */
  loadBlob: () => Promise<Blob>;
  /** Optional guard checked after async load; aborts cleanly when false. */
  isCurrent?: () => boolean;
};

export type PdfPreviewDialogProps = {
  open: boolean;
  blobUrl: string;
  title?: string;
  filename?: string;
  onClose: () => void;
};

/** Ensure a PDF download filename is OS-safe and ends with `.pdf`. */
export function sanitizePdfDownloadFilename(raw?: string, fallback = 'document.pdf'): string {
  const safeFallback = sanitizeExportFilename(fallback, 'document.pdf');
  const candidate = sanitizeExportFilename(raw || '', safeFallback);
  if (/\.pdf$/i.test(candidate)) return candidate;
  return sanitizeExportFilename(`${candidate}.pdf`, safeFallback);
}

/** Ensure a loaded Blob carries `application/pdf` MIME type for preview/print. */
function asPdfBlob(blob: Blob): Blob {
  return blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
}

/** Trigger a clean download from an existing object URL without opening a popup window. */
export function triggerPdfBlobUrlDownload(blobUrl: string, filename?: string): string {
  const safeName = sanitizePdfDownloadFilename(filename);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = safeName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
  }
  return safeName;
}

/**
 * In-app PDF preview & print fallback dialog (Mist Atelier Flat Frost).
 * Automatically used when `window.open('', '_blank')` returns `null`
 * (e.g. Electron desktop `setWindowOpenHandler` denial or browser popup blocker).
 */
export function PdfPreviewDialog({ open, blobUrl, title, filename, onClose }: PdfPreviewDialogProps) {
  useInterfaceLanguage();
  const iframeRef = React.useRef<HTMLIFrameElement>(null);
  const [printError, setPrintError] = React.useState('');

  React.useEffect(() => {
    setPrintError('');
  }, [open, blobUrl]);

  const resolvedTitle = title?.trim() || filename?.trim() || '单据预览';
  const safeFilename = React.useMemo(
    () => sanitizePdfDownloadFilename(filename || title, 'document.pdf'),
    [filename, title],
  );

  const handlePrint = () => {
    setPrintError('');
    try {
      const targetWindow = iframeRef.current?.contentWindow;
      if (!targetWindow || typeof targetWindow.print !== 'function') {
        setPrintError('当前环境无法直接调起打印，请先下载 PDF 后打印');
        return;
      }
      targetWindow.focus?.();
      targetWindow.print();
    } catch {
      setPrintError('当前环境无法直接调起打印，请先下载 PDF 后打印');
    }
  };

  const handleDownload = () => {
    if (!blobUrl) return;
    triggerPdfBlobUrlDownload(blobUrl, safeFilename);
  };

  return (
    <Dialog
      open={open && !!blobUrl}
      onClose={onClose}
      icon={FileText}
      title={resolvedTitle}
      preserveTitle
      width={960}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {uiText('关闭')}
          </Button>
          <Button icon={Download} onClick={handleDownload}>
            {uiText('下载 PDF')}
          </Button>
          <Button variant="primary" icon={Printer} onClick={handlePrint}>
            {uiText('打印')}
          </Button>
        </>
      }
    >
      <div className="mist-col" style={{ gap: 10 }}>
        {printError && (
          <Banner tone="warn" title={uiText('无法直接打印')}>
            {uiText(printError)}
          </Banner>
        )}
        {blobUrl && (
          <iframe
            ref={iframeRef}
            src={blobUrl}
            title={resolvedTitle}
            data-pdf-preview-frame
            style={{
              width: '100%',
              height: 'min(72vh, 760px)',
              border:0,
              display: 'block',
              borderRadius: 'var(--mist-r-sm)',
              background: 'var(--mist-sunken)',
            }}
          />
        )}
      </div>
    </Dialog>
  );
}

type ActivePdfPreview = {
  blobUrl: string;
  title: string;
  filename: string;
};

/**
 * Unified PDF preview/print controller:
 * 1. Synchronously attempts `window.open('', '_blank')` inside the user click gesture;
 *    when allowed, loads the blob into the new tab to keep native browser preview/print.
 * 2. When blocked or denied (`null`, e.g. Electron desktop or popup blocker),
 *    falls back cleanly to an in-app `<PdfPreviewDialog>` with Print + Download PDF.
 * 3. Guarantees `URL.revokeObjectURL` on dialog close, replacement, reset, or unmount.
 */
export function usePdfPreviewPrint(resetKey?: string) {
  const [active, setActive] = React.useState<ActivePdfPreview | null>(null);
  const activeRef = React.useRef<ActivePdfPreview | null>(null);
  const popupDisposersRef = React.useRef<Set<() => void>>(new Set());
  const mountedRef = React.useRef(true);
  const seqRef = React.useRef(0);

  const revokePopupBlobs = React.useCallback(() => {
    for (const dispose of popupDisposersRef.current) {
      dispose();
    }
    popupDisposersRef.current.clear();
  }, []);

  const revokeActive = React.useCallback(() => {
    const current = activeRef.current;
    if (!current) return;
    activeRef.current = null;
    URL.revokeObjectURL(current.blobUrl);
  }, []);

  const close = React.useCallback(() => {
    seqRef.current += 1;
    revokeActive();
    if (mountedRef.current) setActive(null);
  }, [revokeActive]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
      revokeActive();
    };
  }, [revokeActive]);

  const previousResetKey = React.useRef(resetKey);
  React.useEffect(() => {
    if (previousResetKey.current === resetKey) return;
    previousResetKey.current = resetKey;
    revokePopupBlobs();
    close();
  }, [resetKey, revokePopupBlobs, close]);

  const open = React.useCallback(async (options: PdfPreviewOpenOptions): Promise<'window' | 'dialog' | 'aborted'> => {
    const seq = ++seqRef.current;
    // Must stay synchronous inside the click gesture before any await.
    let popup: Window | null = null;
    try {
      popup = window.open('', '_blank');
    } catch {
      popup = null;
    }

    const stillValid = () =>
      mountedRef.current && seqRef.current === seq && (options.isCurrent ? options.isCurrent() : true);

    try {
      const rawBlob = await options.loadBlob();
      const pdfBlob = asPdfBlob(rawBlob);
      if (!stillValid()) {
        try {
          popup?.close();
        } catch {
          // ignore popup close failure
        }
        return 'aborted';
      }

      const blobUrl = URL.createObjectURL(pdfBlob);
      if (popup && !popup.closed) {
        try {
          try {
            popup.opener = null;
          } catch {
            // ignore readonly opener
          }
          popup.location.href = blobUrl;
          let dispose: () => void = () => {};
          dispose = trackPendingBlobUrl(blobUrl, 60000, () => {
            popupDisposersRef.current.delete(dispose);
          });
          popupDisposersRef.current.add(dispose);
          return 'window';
        } catch {
          try {
            popup.close();
          } catch {
            // ignore popup close failure
          }
        }
      }

      revokeActive();
      const next: ActivePdfPreview = {
        blobUrl,
        title: options.title?.trim() || options.filename?.trim() || '单据预览',
        filename: sanitizePdfDownloadFilename(options.filename || options.title, 'document.pdf'),
      };
      activeRef.current = next;
      setActive(next);
      return 'dialog';
    } catch (cause) {
      try {
        popup?.close();
      } catch {
        // ignore popup close failure
      }
      throw cause;
    }
  }, [revokeActive]);

  const dialog = (
    <PdfPreviewDialog
      open={!!active}
      blobUrl={active?.blobUrl ?? ''}
      title={active?.title}
      filename={active?.filename}
      onClose={close}
    />
  );

  return { open, close, dialog, active };
}
