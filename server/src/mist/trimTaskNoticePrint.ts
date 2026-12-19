import { createHash } from 'node:crypto';
import { MistCommandError } from '../shared/mistWorkspace';
import { developmentNoticeTime } from '../shared/mistDevelopmentNotice';
import { type TrimNoticeSnapshot } from '../shared/mistGarmentTrimTasks';
import { buildServerDocument, esc, pageNumberCss } from '../templates/docPrintBase';
import { renderHtmlToPdf, type PdfRenderResult } from '../templates/pdf';
import type { MistFileInput } from './files';

export function renderTrimTaskNoticeHtml(snapshot: TrimNoticeSnapshot): string {
  const generated = developmentNoticeTime(snapshot.generatedAt);
  const generatedDate = generated === '—' ? '—' : generated.slice(0, 10);
  const issuerDetail = [snapshot.issuer.address, snapshot.issuer.phone].filter(Boolean).join(' · ');
  const facts = [
    ['开发案', [snapshot.devCode, snapshot.devName].filter(Boolean).join(' · ')],
    ['辅料任务', snapshot.taskCode],
    ['联系人', snapshot.contact],
    ['数量和单位', [snapshot.quantity, snapshot.unit].filter(Boolean).join(' ')],
    ['交期', snapshot.dueDate],
  ];
  const attachments = snapshot.attachments || [];
  const body = `
    <header class="doc-header">
      <div class="doc-title-block"><h1>${esc(snapshot.issuer.legalName)}</h1>${issuerDetail ? `<div class="issuer-detail">${esc(issuerDetail)}</div>` : ''}</div>
      <div class="doc-meta"><h2>${esc(snapshot.title)}</h2>
        <div class="doc-no">${esc(snapshot.noticeNo)}</div><div>致：${esc(snapshot.supplier)}</div><div>生成日期：${esc(generatedDate)}</div>
      </div>
    </header>
    <table class="doc-table"><tbody>${facts.filter(([, value]) => value).map(([label, value]) =>
      `<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>`).join('')}</tbody></table>
    <section class="doc-section"><h3 class="trim-section-title">开发要求</h3><div class="trim-requirements">${esc(snapshot.requirements)}</div></section>
    ${attachments.length ? `<section class="doc-section"><h3 class="trim-section-title">附件</h3><ol class="trim-attachments">${attachments.map(file => `<li>${esc(file.name)}</li>`).join('')}</ol></section>` : ''}
    <footer class="doc-footer">
      <div class="doc-signature"><div class="sig-label">制单</div><div class="sig-name">${esc(snapshot.generatedBy)}</div>${generated !== '—' ? `<div class="sig-time">${esc(generated)}（北京时间）</div>` : ''}</div>
      <div class="doc-signature"><div class="sig-label">供应商确认（签字 / 日期）</div><div class="sig-box"></div></div>
    </footer>
  `;
  return buildServerDocument(body, {
    extraStyles: `${pageNumberCss(snapshot.noticeNo)}body{padding:0;font-size:11px}.issuer-detail{font-size:10px;color:#4a5568;margin-top:4px;overflow-wrap:anywhere;word-break:break-word}.doc-meta h2{font-size:18px;font-weight:600;color:#1a202c;letter-spacing:1px}table.doc-table tbody th{width:25%;text-align:left;padding:8px 10px;border-bottom:1px solid #e2e8f0;color:#4a5568;font-weight:600;vertical-align:top;overflow-wrap:anywhere;word-break:break-word}.trim-section-title{font-weight:600;font-size:12px;margin-bottom:6px;border-left:3px solid #2c5282;padding-left:6px;color:#1a202c}.trim-requirements{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;line-height:1.6}ol,.trim-attachments{margin:0;padding-left:20px}li{overflow-wrap:anywhere;word-break:break-word;margin-bottom:2px}.doc-footer{margin-top:24px;padding-top:12px}.doc-signature .sig-label{margin-bottom:12px}.sig-time{font-size:10px;color:#4a5568;margin-top:4px}.sig-box{height:48px;border-bottom:1px solid #a0aec0}tr,.doc-footer{break-inside:avoid;page-break-inside:avoid}`,
  }).replace('<head>', () => '<head><title>' + esc(snapshot.title + ' ' + snapshot.noticeNo) + '</title>');
}

export async function buildTrimTaskNotice(
  snapshot: TrimNoticeSnapshot,
  render: (html: string) => Promise<PdfRenderResult> = html => renderHtmlToPdf(html, { format: 'A4' }),
): Promise<MistFileInput> {
  const html = renderTrimTaskNoticeHtml(snapshot);
  let output: PdfRenderResult;
  try {
    output = await render(html);
  } catch {
    throw new MistCommandError('TRIM_NOTICE_PDF_UNAVAILABLE', '辅料通知单生成失败，请重试', 422);
  }
  const bytes = Buffer.from(output.pdf);
  if (bytes.subarray(0, 5).toString() !== '%PDF-' || !bytes.subarray(-1024).includes('%%EOF') ||
      output.bytes !== bytes.length || output.sha !== createHash('sha256').update(bytes).digest('hex')) {
    throw new MistCommandError('TRIM_NOTICE_PDF_INVALID', '辅料通知单文件校验失败，请重试', 422);
  }
  return { name: snapshot.title + '-' + snapshot.noticeNo + '.pdf', mimeType: 'application/pdf', bytes };
}
