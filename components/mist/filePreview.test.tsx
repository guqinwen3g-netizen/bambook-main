// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
const pdfMock = vi.hoisted(() => ({ getDocument: vi.fn(), options: { workerSrc: '' } }));
const docxMock = vi.hoisted(() => ({ renderAsync: vi.fn() }));
const xlsxReadCalls = vi.hoisted(() => [] as Array<{ data: unknown; opts: any }>);
vi.mock('xlsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('xlsx')>();
  const wrappedRead: typeof actual.read = (data, opts) => {
    xlsxReadCalls.push({ data, opts });
    return actual.read(data, opts);
  };
  return {
    ...actual,
    read: wrappedRead,
    default: { ...actual, read: wrappedRead },
  };
});
vi.mock('pdfjs-dist', () => ({ getDocument: pdfMock.getDocument, GlobalWorkerOptions: pdfMock.options }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/assets/pdf.worker.mjs' }));
vi.mock('docx-preview', () => ({ renderAsync: docxMock.renderAsync }));
import { FilePreview, decodePreviewTextBytes, previewKind, formatFileSize, type PreviewFile } from './filePreview';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../services/interfaceLanguage';

let host: HTMLDivElement, root: Root;
beforeEach(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.append(host); root = createRoot(host); (URL as any).createObjectURL ??= () => 'blob:mock'; (URL as any).revokeObjectURL ??= () => {}; });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };
function mount(files: PreviewFile[], load: (f: PreviewFile) => Promise<Blob>, extra: { onDownload?: (f: PreviewFile) => void; initialPdfPage?:number } = {}) {
  let index = 0; const onClose = vi.fn();
  const render = () => act(() => root.render(<FilePreview files={files} index={index} onIndex={i => { index = i; render(); }} onClose={onClose} load={load} onDownload={extra.onDownload} initialPdfPage={extra.initialPdfPage} />));
  render(); return { onClose, get index() { return index; } };
}
const btn = (label: string) => [...document.body.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === label || b.textContent?.trim() === label) as HTMLButtonElement;

describe('附件预览类型', () => {
  it('按扩展名与 MIME 判断可预览格式，旧版 Word / PPT 给出原因', () => {
    expect(previewKind({ id: '1', name: '合同.PDF' }).kind).toBe('pdf');
    expect(previewKind({ id: '1', name: '照片.jpeg' }).kind).toBe('image');
    expect(previewKind({ id: '1', name: '工艺单.docx' }).kind).toBe('docx');
    expect(previewKind({ id: '1', name: '尺码表.xls' }).kind).toBe('sheet');
    expect(previewKind({ id: '1', name: '明细.csv' }).kind).toBe('sheet');
    expect(previewKind({ id: '1', name: 'note.txt' }).kind).toBe('text');
    expect(previewKind({ id: '1', name: '验货.mp4' }).kind).toBe('video');
    expect(previewKind({ id: '1', name: 'scan', mimeType: 'application/pdf' }).kind).toBe('pdf');
    const doc = previewKind({ id: '1', name: '旧合同.doc' }); expect(doc.kind).toBe('unsupported'); expect(doc.reason).toContain('.docx');
    expect(previewKind({ id: '1', name: 'IMG_1.HEIC', mimeType: 'image/heic' }).kind).toBe('unsupported');
    expect(formatFileSize(2.5 * 1024 * 1024)).toBe('2.5 MB');
  });
});

it.each([[22,21], [90,22], [-6,0], [1.5,0], [undefined,0]])('positions a requested PDF page once (%s)',async(initialPdfPage,pageOffset)=>{
  const mockWidth=vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(640);
  const canvas=vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
  const layout=vi.spyOn(HTMLElement.prototype,'offsetTop','get').mockImplementation(function(this:HTMLElement){
    return this.classList.contains('mist-viewer-page')?[...this.parentElement!.children].indexOf(this)*100:0;
  });
  const bounds=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
    if(!this.classList.contains('mist-viewer-page'))return new DOMRect(0,77,640,800);
    return new DOMRect(0,77+(this.offsetTop-this.parentElement!.scrollTop)*0.98,620,90);
  });
  try {
    const pdfPage={getViewport:({scale}: {scale:number})=>({width:600*scale,height:850*scale}),render:()=>({promise:Promise.resolve(),cancel:vi.fn()})};
    pdfMock.getDocument.mockReturnValue({promise:Promise.resolve({numPages:23,getPage:vi.fn(async()=>pdfPage),destroy:vi.fn(async()=>{})})});
    const blob=new Blob(['%PDF-1.4'],{type:'application/pdf'});(blob as any).arrayBuffer??=async()=>new ArrayBuffer(0);
    mount([{id:'pdf',name:'验货报告.pdf'}],async()=>blob,{initialPdfPage});
    await flush();
    const scroll=document.querySelector<HTMLElement>('.mist-viewer-pages')!;
    expect(scroll.scrollTop).toBe(Number(pageOffset)*100);
    scroll.scrollTop=1234;
    await act(async()=>btn('放大').click());
    await flush();
    expect(scroll.scrollTop).toBe(1234);
  } finally { bounds.mockRestore();layout.mockRestore();canvas.mockRestore();mockWidth.mockRestore(); }
});

it.each(['wheel', 'touch', 'keyboard', 'scrollbar'])('keeps the requested page aligned during lazy layout until %s navigation', async (input) => {
  const pdfPage = (height: number) => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: height * scale }) });
  const pendingFirst = Promise.withResolvers<ReturnType<typeof pdfPage>>();
  const pendingSecond = Promise.withResolvers<ReturnType<typeof pdfPage>>();
  let firstReads = 0;
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640);
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const layout = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function(this: HTMLElement) {
    if (!this.classList.contains('mist-viewer-page')) return 0;
    const siblings = [...this.parentElement!.children] as HTMLElement[];
    return siblings.slice(0, siblings.indexOf(this)).reduce((sum, page) => sum + Number.parseFloat(page.style.height), 0);
  });
  try {
    pdfMock.getDocument.mockReturnValue({ promise: Promise.resolve({
      numPages: 4,
      getPage: vi.fn(async (page: number) => {
        if (page === 2) return pendingSecond.promise;
        if (page === 1 && ++firstReads > 1) return pendingFirst.promise;
        return pdfPage(300);
      }),
      destroy: vi.fn(async () => {}),
    }) });
    const blob = new Blob(['%PDF-1.4'], { type: 'application/pdf' });
    (blob as any).arrayBuffer ??= async () => new ArrayBuffer(0);
    mount([{ id: 'pdf', name: '验货报告.pdf' }], async () => blob, { initialPdfPage: 3 });
    await flush();
    const pane = document.querySelector<HTMLElement>('.mist-viewer-pages')!;
    expect(pane.scrollTop).toBe(600);
    await act(async () => { pendingSecond.resolve(pdfPage(700)); });
    await act(async () => { await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve())); });
    expect(pane.scrollTop).toBe(1000);
    await act(async () => {
      if (input === 'wheel') pane.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
      if (input === 'touch') pane.dispatchEvent(new Event('touchstart', { bubbles: true }));
      if (input === 'keyboard') pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }));
      pane.scrollTop = 450;
      if (input === 'scrollbar') pane.dispatchEvent(new Event('scroll'));
      pendingFirst.resolve(pdfPage(500));
    });
    await act(async () => { await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve())); });
    expect(pane.scrollTop).toBe(450);
    await act(async () => btn('放大').click());
    await flush();
    expect(pane.scrollTop).toBe(450);
  } finally { layout.mockRestore(); canvas.mockRestore(); width.mockRestore(); }
});

describe('附件预览浮层', () => {
  it('图片：加载后显示图片，可缩放与旋转，下载走调用方', async () => {
    const load = vi.fn(async () => new Blob(['x'], { type: 'image/png' })), onDownload = vi.fn();
    mount([{ id: 'a', name: '面料照片.png', mimeType: 'image/png', size: 2048 }], load, { onDownload });
    await flush();
    const dialog = document.querySelector('[data-file-preview="a"]')!;
    expect(dialog.getAttribute('role')).toBe('dialog'); expect(dialog.textContent).toContain('面料照片.png'); expect(dialog.textContent).toContain('图片 · 2.0 KB');
    expect(dialog.querySelector('img')!.getAttribute('alt')).toBe('面料照片.png');
    expect(btn('放大')).toBeTruthy(); expect(btn('旋转')).toBeTruthy();
    await act(async () => btn('下载').click()); expect(onDownload).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
  });
  it('多个附件：左右切换并显示序号；已读过的不重复读取', async () => {
    const load = vi.fn(async (f: PreviewFile) => new Blob([f.id === 'b' ? '第二个文本' : 'x'], { type: 'text/plain' }));
    const files = [{ id: 'a', name: 'a.png' }, { id: 'b', name: 'b.txt' }];
    const view = mount(files, load); await flush();
    expect(document.body.textContent).toContain('1 / 2');
    await act(async () => btn('下一个附件').click()); await flush();
    expect(view.index).toBe(1); expect(document.querySelector('.mist-viewer-text')!.textContent).toBe('第二个文本');
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))); await flush();
    expect(view.index).toBe(0); expect(load).toHaveBeenCalledTimes(2);
  });
  it('Excel：显示工作表切换和单元格，行列号齐全', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['尺码', '胸围'], ['M', 104]]), '尺寸表');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['物料', '用量'], ['主唛', 1]]), '辅料');
    const bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    const blob = new Blob([bytes]); (blob as any).arrayBuffer ??= async () => bytes;
    mount([{ id: 's', name: '尺寸表.xlsx' }], async () => blob); await flush();
    const table = document.querySelector('table.mist-viewer-table')!;
    expect(table.textContent).toContain('胸围'); expect(table.textContent).toContain('104'); expect(table.querySelector('thead')!.textContent).toBe('AB');
    const tab = [...document.querySelectorAll('[role="tab"]')].find(t => t.textContent === '辅料') as HTMLButtonElement;
    await act(async () => tab.click());
    expect(document.querySelector('table.mist-viewer-table')!.textContent).toContain('主唛');
  });
  it('不支持的格式不读取原件，说明原因并提供下载', async () => {
    const load = vi.fn(), onDownload = vi.fn();
    mount([{ id: 'd', name: '旧合同.doc' }], load, { onDownload }); await flush();
    expect(load).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('此格式暂不支持在线预览'); expect(document.body.textContent).toContain('另存为 .docx');
    await act(async () => btn('下载原件').click()); expect(onDownload).toHaveBeenCalled();
  });
  it('读取失败时显示原因，不留在加载状态', async () => {
    mount([{ id: 'e', name: '报告.pdf' }], async () => { throw new Error('附件读取失败'); }); await flush();
    expect(document.body.textContent).toContain('预览未能打开'); expect(document.body.textContent).toContain('附件读取失败');
  });
  it('retries the same original in the open preview after a temporary read failure', async () => {
    const file = { id: 'report', name: '原件.png' };
    const load = vi.fn(async () => new Blob(['image'], { type: 'image/png' }));
    load.mockRejectedValueOnce(new Error('附件读取失败'));
    const view = mount([file], load);
    await flush();
    const dialog = document.querySelector('[data-file-preview="report"]')!;
    await act(async () => btn('重试').click());
    await flush();
    expect(load.mock.calls.map(([calledFile]) => calledFile)).toEqual([file, file]);
    expect(load.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(load.mock.calls[1]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(document.querySelector('[data-file-preview="report"]')).toBe(dialog);
    expect(dialog.querySelector('img')?.alt).toBe(file.name);
    expect(view.onClose).not.toHaveBeenCalled();
  });
  it('关闭按钮回调 onClose', async () => {
    const view = mount([{ id: 'a', name: 'a.png' }], async () => new Blob(['x'])); await flush();
    await act(async () => btn('关闭').click()); expect(view.onClose).toHaveBeenCalled();
  });
});


it.each([['UnknownErrorException','预览加载失败，请刷新后重试'],['InvalidPDFException','PDF 无法解析，文件可能已损坏']])('distinguishes PDF loading errors (%s) from invalid original files',async(name,message)=>{
  pdfMock.options.workerSrc='';pdfMock.getDocument.mockImplementation(()=>({promise:Promise.reject(Object.assign(new Error('load failed'),{name}))}));
  mount([{id:'pdf',name:'purchase.pdf',mimeType:'application/pdf'}],async()=>new Blob(['%PDF-1.4'],{type:'application/pdf'}));
  await flush();expect(document.body.textContent).toContain(message);
  expect(pdfMock.options.workerSrc).toBe('/assets/pdf.worker.mjs?module=1');
  if(name==='UnknownErrorException')expect(document.body.textContent).not.toContain('文件可能已损坏');
});

describe('DocxView 同源 XSS 防护与离屏净化', () => {
  const xssCall = `${'al'}ert(1)`;

  beforeEach(() => {
    docxMock.renderAsync.mockReset();
  });

  it('必传 renderAltChunks: false，离屏渲染并彻底剥离危险标签/属性/URL/CSS，保留安全链接与光栅图片', async () => {
    const safePng = 'data:image/png;base64,iVBORw0KGgo=';
    const safeJpeg = 'data:image/jpeg;base64,/9j/4AAQ';
    const evilSvgData = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9MS8+';
    let containerWasDetached: boolean | null = null;

    docxMock.renderAsync.mockImplementation(async (_blob: Blob, container: HTMLElement) => {
      containerWasDetached = !container.isConnected;
      container.innerHTML = [
        `<style>@import url("https://evil.example/inject.css"); .docx p { margin: 0pt; } .e1 { width: expression(${xssCall}); background: url(javascript:${xssCall}); } .e2 { background: url("https://evil.example/track.png"); } .e3 { background: url("${evilSvgData}"); } .ok-bg { --bullet: url(${safePng}); }</style>`,
        `<style>@\\69mport url("https://evil.example/escaped.css");</style>`,
        `<style>.esc { background: \\75rl("https://evil.example/escaped.png"); }</style>`,
        `<style>@namespace x "/\\/**/\\*"; @\\69mport "https://evil.example/pwn.css"; p { content: "*\\/**/\\/"; }</style>`,
        `<style>p { content: "/*"; } @\\69mport "https://evil.example/pwn2.css"; p { content: "*/"; }</style>`,
        `<style>.a\\" { color: black; } @\\69mport "https://evil.example/pwn3.css"; .b\\" { color: black; }</style>`,
        `<style>a { background: url(http://evil.example/*); } @\\69mport "https://evil.example/pwn4.css"; /* */</style>`,
        `<style>@im\\70\r\nort "https://evil.example/crlf.css";</style>`,
        `<style>@im\\70\fort "https://evil.example/ff.css";</style>`,
        `<style>.crlf { background: u\\72\r\nl("https://evil.example/crlf.png"); }</style>`,
        `<iframe srcdoc="<script>${xssCall}</script>"></iframe>`,
        `<script>${xssCall}</script>`,
        `<frame src="https://evil.example/f"></frame>`,
        `<frameset></frameset>`,
        `<object data="javascript:${xssCall}"></object>`,
        `<embed src="javascript:${xssCall}" />`,
        `<applet code="Evil.class"></applet>`,
        `<form action="https://evil.example/steal"><input name="localName" /><input name="remove" /><input name="attributes" /><button formaction="javascript:${xssCall}">submit</button></form>`,
        `<meta http-equiv="refresh" content="0;url=javascript:${xssCall}" />`,
        `<base href="https://evil.example/" />`,
        `<link rel="stylesheet" href="https://evil.example/x.css" />`,
        `<svg><script>${xssCall}</script><foreignObject><div>hidden-evil</div></foreignObject><a href="https://evil.example/svg" xlink:href="javascript:${xssCall}">svg-a</a><image href="https://evil.example/svg-track.png" xlink:href="${evilSvgData}" /><rect id="svg-evil-rect" width="100" height="50" fill="url(https://evil.example/track.svg#x)" filter="url(https://evil.example/f.svg#y)" stroke="\\75rl(https://evil.example/s.svg#z)" clip-path="image-set('https://evil.example/c.png' 1x)" mask="url(https://evil.example/m.svg#m)" cursor="url(https://evil.example/cur.png), auto" /><rect id="svg-safe-rect" width="20" height="20" fill="transparent" /></svg>`,
        `<math xmlns="http://www.w3.org/1998/Math/MathML"><mrow href="javascript:${xssCall}">x</mrow></math>`,
        `<div id="attr-host" srcdoc="<script>${xssCall}</script>" action="https://evil.example/a" formaction="javascript:${xssCall}" OnClick="${xssCall}" style="width:expression(${xssCall}); background:url(javascript:${xssCall}); color:black">正文内容</div>`,
        `<a id="bad-js" href="javascript:${xssCall}" onclick="${xssCall}" target="_blank">坏链接</a>`,
        `<a id="bad-vb" href="vbscript:msgbox(1)">VBS坏链接</a>`,
        `<a id="bad-data-html" href="data:text/html,&lt;script&gt;${xssCall}&lt;/script&gt;">HTML数据链接</a>`,
        `<a id="bad-tab-js" href="java&#x09;script:${xssCall}">制表符坏链接</a>`,
        `<a id="bad-rel" href="/api/admin/delete">相对路径链接</a>`,
        `<a id="ok-https" href="https://example.com/spec?v=1">安全链接</a>`,
        `<a id="ok-mailto" href="mailto:qa@example.com">邮件链接</a>`,
        `<a id="ok-anchor" href="#section-1" target="_blank" rel="opener">章节锚点</a>`,
        `<img id="ok-png" src="${safePng}" onerror="${xssCall}" ONLOAD="${xssCall}" alt="工艺图" />`,
        `<img id="ok-jpg" src="${safeJpeg}" alt="实拍图" />`,
        `<img id="bad-svg" src="${evilSvgData}" onerror="${xssCall}" />`,
        `<img id="bad-js-img" src="javascript:${xssCall}" />`,
        `<img id="bad-track" src="https://evil.example/pixel.png" srcset="https://evil.example/pixel2.png 2x" />`,
      ].join('');
    });

    const minimalEmptyZip = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
    const blob = new Blob([minimalEmptyZip], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    mount([{ id: 'doc-1', name: '工艺说明.docx' }], async () => blob);
    await flush();

    expect(docxMock.renderAsync).toHaveBeenCalledTimes(1);
    const [, passedContainer, , options] = docxMock.renderAsync.mock.calls[0];
    expect(containerWasDetached).toBe(true);
    expect(options).toEqual(expect.objectContaining({
      renderAltChunks: false,
      useBase64URL: true,
      experimental: false,
    }));

    const docxHostEl = document.querySelector('.mist-viewer-docx > div:last-child')!;
    expect(docxHostEl).not.toBe(passedContainer);
    const docxHost: ParentNode = docxHostEl.shadowRoot ?? docxHostEl;

    // 危险元素全部剥离
    for (const selector of ['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'meta', 'base', 'link', 'foreignObject', 'foreignobject']) {
      expect(docxHost.querySelector(selector), `不应残留 ${selector}`).toBeNull();
    }
    expect(docxHost.textContent).not.toContain('hidden-evil');
    expect(docxHost.textContent).toContain('正文内容');

    // 所有节点不含 on*、srcdoc、action、formaction、xlink:href
    for (const el of docxHost.querySelectorAll('*')) {
      for (const attr of Array.from(el.attributes)) {
        const lower = attr.name.toLowerCase();
        expect(lower.startsWith('on'), `不应残留事件属性 ${attr.name}`).toBe(false);
        expect(['srcdoc', 'action', 'formaction', 'xlink:href', 'srcset']).not.toContain(lower);
      }
    }

    // SVG / MathML URL 属性与 SVG presentation 外链属性剥离
    expect(docxHost.querySelector('svg a')?.getAttribute('href')).toBeNull();
    expect(docxHost.querySelector('svg image')?.getAttribute('href')).toBeNull();
    expect(docxHost.querySelector('mrow')?.getAttribute('href')).toBeNull();
    const evilRect = docxHost.querySelector('#svg-evil-rect')!;
    for (const attr of ['fill', 'filter', 'stroke', 'clip-path', 'mask', 'cursor']) {
      expect(evilRect.getAttribute(attr), `SVG ${attr} 含外链 url/image-set 必须剥离`).toBeNull();
    }
    expect(evilRect.getAttribute('width')).toBe('100');
    expect(docxHost.querySelector('#svg-safe-rect')?.getAttribute('fill')).toBe('transparent');

    // 链接校验：恶意链接剥离，安全链接保留并强制安全打开属性
    expect(docxHost.querySelector('#bad-js')?.getAttribute('href')).toBeNull();
    expect(docxHost.querySelector('#bad-js')?.getAttribute('target')).toBeNull();
    expect(docxHost.querySelector('#bad-vb')?.getAttribute('href')).toBeNull();
    expect(docxHost.querySelector('#bad-data-html')?.getAttribute('href')).toBeNull();
    expect(docxHost.querySelector('#bad-tab-js')?.getAttribute('href')).toBeNull();
    expect(docxHost.querySelector('#bad-rel')?.getAttribute('href')).toBeNull();

    const okHttps = docxHost.querySelector('#ok-https')!;
    expect(okHttps.getAttribute('href')).toBe('https://example.com/spec?v=1');
    expect(okHttps.getAttribute('target')).toBe('_blank');
    expect(okHttps.getAttribute('rel')).toBe('noopener noreferrer');

    const okMailto = docxHost.querySelector('#ok-mailto')!;
    expect(okMailto.getAttribute('href')).toBe('mailto:qa@example.com');
    expect(okMailto.getAttribute('target')).toBe('_blank');
    expect(okMailto.getAttribute('rel')).toBe('noopener noreferrer');

    const okAnchor = docxHost.querySelector('#ok-anchor')!;
    expect(okAnchor.getAttribute('href')).toBe('#section-1');
    expect(okAnchor.getAttribute('target')).toBeNull();

    // 图片校验：仅放行安全光栅 base64，剥离 SVG/javascript/外链追踪像素
    expect(docxHost.querySelector('#ok-png')?.getAttribute('src')).toBe(safePng);
    expect(docxHost.querySelector('#ok-jpg')?.getAttribute('src')).toBe(safeJpeg);
    expect(docxHost.querySelector('#bad-svg')?.getAttribute('src')).toBeNull();
    expect(docxHost.querySelector('#bad-js-img')?.getAttribute('src')).toBeNull();
    expect(docxHost.querySelector('#bad-track')?.getAttribute('src')).toBeNull();

    // 样式净化：剥离 @import / expression / javascript: / 外链 / SVG data URL / CSS 转义绕过，保留合法规则与安全光栅 url
    const styles = Array.from(docxHost.querySelectorAll('style'));
    expect(styles).toHaveLength(1);
    const css = styles[0].textContent || '';
    expect(css).not.toMatch(/@import/i);
    expect(css).not.toMatch(/expression\s*\(/i);
    expect(css).not.toMatch(/javascript:/i);
    expect(css).not.toContain('evil.example');
    expect(css).not.toContain('image/svg+xml');
    expect(css).toContain('.docx p { margin: 0pt; }');
    expect(css).toContain(`url("${safePng}")`);

    const inlineStyle = docxHost.querySelector('#attr-host')?.getAttribute('style') || '';
    expect(inlineStyle).not.toMatch(/expression|javascript:/i);
    expect(inlineStyle).toContain('color:black');
  });

  it('卸载后延迟完成的 renderAsync 不得将节点挂入已失效容器', async () => {
    const pending = Promise.withResolvers<void>();
    docxMock.renderAsync.mockImplementation(async (_blob: Blob, container: HTMLElement) => {
      await pending.promise;
      container.innerHTML = '<p>晚到内容</p>';
    });
    const minimalEmptyZip = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
    const blob = new Blob([minimalEmptyZip]);
    mount([{ id: 'doc-cancel', name: '延迟文档.docx' }], async () => blob);
    await flush();
    act(() => root.unmount());
    await act(async () => { pending.resolve(); });
    await flush();
    expect(document.body.textContent).not.toContain('晚到内容');
  });

  it('截断或损坏的 ZIP 魔数 DOCX 在调用 docx-preview 前即被预检拦截', async () => {
    const blob = new Blob(['PK\x03\x04'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    mount([{ id: 'doc-bad-zip', name: '损坏文档.docx' }], async () => blob);
    await flush();
    expect(docxMock.renderAsync).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('文档压缩结构不完整');
  });
});

describe('useObjectUrl StrictMode 生命周期与零泄漏', () => {
  function spyObjectUrls() {
    let seq = 0;
    const created: string[] = [];
    const revoked = new Set<string>();
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const next = `blob:strict-${++seq}`;
      created.push(next);
      return next;
    });
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => {
      revoked.add(u);
    });
    return {
      created,
      revoked,
      createSpy,
      revokeSpy,
      restore: () => { createSpy.mockRestore(); revokeSpy.mockRestore(); },
    };
  }

  it.each([
    { kind: 'image', file: { id: 'img-sm', name: '面料.png', mimeType: 'image/png' }, selector: 'img' },
    { kind: 'video', file: { id: 'vid-sm', name: '验货.mp4', mimeType: 'video/mp4' }, selector: 'video' },
    { kind: 'audio', file: { id: 'aud-sm', name: '备注.mp3', mimeType: 'audio/mpeg' }, selector: 'audio' },
  ])('StrictMode 下 $kind 预览持有活的未吊销 blob URL，不渲染空 src，卸载零泄漏', async ({ file, selector }) => {
    const tracker = spyObjectUrls();
    const observedEmptySrc: string[] = [];
    const observer = new MutationObserver(() => {
      for (const node of document.body.querySelectorAll('img, video, audio')) {
        const src = node.getAttribute('src');
        if (src === null || src === '') observedEmptySrc.push(node.tagName);
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });

    try {
      const blob = new Blob(['binary-payload'], { type: file.mimeType });
      act(() => {
        root.render(
          <React.StrictMode>
            <FilePreview files={[file]} index={0} onIndex={() => {}} onClose={() => {}} load={async () => blob} />
          </React.StrictMode>
        );
      });
      await flush();

      const el = document.querySelector(selector);
      expect(el).not.toBeNull();
      const liveSrc = el!.getAttribute('src') || '';
      expect(liveSrc).toMatch(/^blob:strict-\d+$/);
      // 关键断言：最终 DOM 拿到的必须是活 URL（绝非 StrictMode 首次卸载已吊销的旧 URL）
      expect(tracker.revoked.has(liveSrc)).toBe(false);
      // StrictMode 双次挂卸载：先前创建的旧 URL 必须已精确吊销，仅留当前活 URL
      expect(tracker.created.length).toBeGreaterThanOrEqual(2);
      for (const oldUrl of tracker.created.filter(u => u !== liveSrc)) {
        expect(tracker.revoked.has(oldUrl)).toBe(true);
      }
      expect(tracker.createSpy.mock.calls.length - tracker.revokeSpy.mock.calls.length).toBe(1);
      // 加载过渡期渲染 Loading，绝不把空 src 传给 img/video/audio
      expect(observedEmptySrc).toEqual([]);

      // 卸载后所有创建的 blob URL 必须 1:1 全部吊销（零泄漏）
      act(() => root.unmount());
      expect(tracker.revokeSpy).toHaveBeenCalledTimes(tracker.createSpy.mock.calls.length);
      expect(tracker.created.every(u => tracker.revoked.has(u))).toBe(true);
    } finally {
      observer.disconnect();
      tracker.restore();
    }
  });
});

describe('SVG 离线净化安全预览（data:image/svg+xml;base64，严禁同源 blob:）', () => {
  const xssCall = `${'al'}ert(1)`;
  const safePng = 'data:image/png;base64,iVBORw0KGgo=';
  const evilSvgData = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9MS8+';

  function decodeSvgDataUrl(src: string): string {
    expect(src).toMatch(/^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/);
    const b64 = src.slice('data:image/svg+xml;base64,'.length);
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
  }

  it('合法 .svg 经 application/octet-stream 返回时安全渲染为 data:image/svg+xml;base64 且不创建同源 blob: URL', async () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL');
    try {
      const rawSvg = [
        '<svg viewBox="0 0 120 40" width="120" height="40">',
        '<defs><linearGradient id="grad1"><stop offset="0%" stop-color="navy"/><stop offset="100%" stop-color="teal"/></linearGradient></defs>',
        '<rect width="120" height="40" fill="url(#grad1)"/>',
        '<text x="8" y="24">洗水唛 · 100% 棉</text>',
        `<image x="0" y="0" width="10" height="10" href="${safePng}"/>`,
        '</svg>',
      ].join('');
      const blob = new Blob([rawSvg], { type: 'application/octet-stream' });
      const onDownload = vi.fn();
      mount([{ id: 'svg-ok', name: '洗水唛.svg', mimeType: 'application/octet-stream', size: rawSvg.length }], async () => blob, { onDownload });
      await flush();

      expect(createSpy).not.toHaveBeenCalled();
      const img = document.querySelector<HTMLImageElement>('[data-file-preview="svg-ok"] img');
      expect(img).not.toBeNull();
      expect(img!.getAttribute('alt')).toBe('洗水唛.svg');
      const src = img!.getAttribute('src') || '';
      expect(src.startsWith('blob:')).toBe(false);
      const decoded = decodeSvgDataUrl(src);
      expect(decoded).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(decoded).toContain('viewBox="0 0 120 40"');
      expect(decoded).toContain('fill="url(#grad1)"');
      expect(decoded).toContain('洗水唛 · 100% 棉');
      expect(decoded).toContain(`href="${safePng}"`);
      expect(btn('放大')).toBeTruthy();
      expect(btn('旋转')).toBeTruthy();
    } finally {
      createSpy.mockRestore();
    }
  });

  it('无 .svg 扩展名但 MIME 或 Blob 为 image/svg+xml 时仍强制走离线净化，绝不创建 blob: URL', async () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL');
    try {
      const payload = `<svg xmlns="http://www.w3.org/2000/svg" onload="${xssCall}"><script>${xssCall}</script><rect width="20" height="20" fill="green"/></svg>`;
      mount(
        [{ id: 'svg-mime', name: 'disguised.png', mimeType: 'image/png' }],
        async () => new Blob([payload], { type: 'image/svg+xml; charset=utf-8' }),
      );
      await flush();

      expect(createSpy).not.toHaveBeenCalled();
      const img = document.querySelector<HTMLImageElement>('[data-file-preview="svg-mime"] img');
      expect(img).not.toBeNull();
      const decoded = decodeSvgDataUrl(img!.getAttribute('src') || '');
      expect(decoded).not.toContain('script');
      expect(decoded).not.toContain('onload');
      expect(decoded).toContain('fill="green"');
    } finally {
      createSpy.mockRestore();
    }
  });

  it('彻底剥离脚本/外联/事件/foreignObject/use/feImage/a/SMIL/危险样式与处理指令，保留安全矢量内容', async () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL');
    try {
      const hostileSvg = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<?xml-stylesheet type="text/css" href="https://evil.example/pi.css"?>',
        `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:html="http://www.w3.org/1999/xhtml" viewBox="0 0 100 100" onload="${xssCall}" ONCLICK="${xssCall}">`,
        '<?xml-stylesheet type="text/css" href="https://evil.example/inner-pi.css"?>',
        `<style>@import url("https://evil.example/a.css"); .bad { background: url(https://evil.example/bg.png); width: expression(${xssCall}); } .good { fill: url(#g1); stroke: navy; }</style>`,
        `<style>@namespace x "/\\/**/\\*"; @\\69mport "https://evil.example/pwn.css";</style>`,
        `<style>@im\\70\r\nort "https://evil.example/crlf.css";</style>`,
        `<script>${xssCall}</script>`,
        `<html:script>${xssCall}</html:script>`,
        `<foreignObject><html:div>hidden-foreign</html:div></foreignObject>`,
        '<use href="https://evil.example/sprite.svg#x"/>',
        '<use xlink:href="#g1"/>',
        '<feImage href="https://evil.example/fe.png"/>',
        `<a href="javascript:${xssCall}"><text>evil-link</text></a>`,
        '<iframe src="https://evil.example/f"/>',
        `<object data="javascript:${xssCall}"/>`,
        `<embed src="javascript:${xssCall}"/>`,
        '<form action="https://evil.example/post"/>',
        '<meta http-equiv="refresh" content="0;url=https://evil.example"/>',
        '<base href="https://evil.example/"/>',
        '<link rel="stylesheet" href="https://evil.example/l.css"/>',
        `<animate attributeName="href" values="javascript:${xssCall}"/>`,
        '<animateTransform attributeName="transform" type="rotate" from="0" to="360"/>',
        '<animateMotion path="M0,0 L10,10"/>',
        `<set attributeName="onmouseover" to="${xssCall}"/>`,
        '<discard begin="0s"/>',
        `<image id="bad-img-ext" href="https://evil.example/track.png" width="10" height="10"/>`,
        `<image id="bad-img-svg" xlink:href="${evilSvgData}" width="10" height="10"/>`,
        `<image id="ok-img-png" xlink:href="${safePng}" width="10" height="10"/>`,
        `<rect id="evil-attrs" width="40" height="20" ONLOAD="${xssCall}" fill="url(https://evil.example/track.svg#x)" stroke="\\75rl(https://evil.example/s.svg#z)" filter="url(//evil.example/f#1)" clip-path="image-set('https://evil.example/c.png' 1x)" mask="url(https://evil.example/m#1)" cursor="url(https://evil.example/cur.png), auto" style="background:url(https://evil.example/inline.png); color:navy"/>`,
        `<defs><linearGradient id="g1"><stop offset="0%" stop-color="blue"/></linearGradient></defs>`,
        '<rect id="safe-rect" width="20" height="20" fill="url(#g1)"/>',
        '</svg>',
      ].join('');

      mount([{ id: 'svg-hostile', name: 'logo.svg' }], async () => new Blob([hostileSvg], { type: 'application/octet-stream' }));
      await flush();

      expect(createSpy).not.toHaveBeenCalled();
      const img = document.querySelector<HTMLImageElement>('[data-file-preview="svg-hostile"] img');
      expect(img).not.toBeNull();
      const decoded = decodeSvgDataUrl(img!.getAttribute('src') || '');

      expect(decoded).not.toContain('evil.example');
      expect(decoded).not.toContain('xml-stylesheet');
      expect(decoded).not.toContain('hidden-foreign');
      expect(decoded).not.toContain('evil-link');
      expect(decoded).not.toContain('xlink:href');
      expect(decoded).not.toMatch(/<script\b/i);

      const reparsed = new DOMParser().parseFromString(decoded, 'image/svg+xml');
      expect(reparsed.getElementsByTagName('parsererror').length).toBe(0);
      expect(reparsed.documentElement.localName).toBe('svg');
      expect(reparsed.documentElement.namespaceURI).toBe('http://www.w3.org/2000/svg');

      for (const forbidden of [
        'script', 'foreignObject', 'use', 'feImage', 'a', 'iframe', 'object', 'embed',
        'form', 'meta', 'base', 'link', 'animate', 'animateTransform', 'animateMotion', 'set', 'discard',
      ]) {
        expect(reparsed.getElementsByTagNameNS('*', forbidden).length, `不应残留 ${forbidden}`).toBe(0);
      }

      for (const el of Array.from(reparsed.querySelectorAll('*'))) {
        for (const attr of Array.from(el.attributes)) {
          expect(attr.name.toLowerCase().startsWith('on'), `不应残留事件属性 ${attr.name}`).toBe(false);
        }
      }

      const evilRect = reparsed.getElementById('evil-attrs')!;
      expect(evilRect).not.toBeNull();
      for (const attr of ['fill', 'stroke', 'filter', 'clip-path', 'mask', 'cursor']) {
        expect(evilRect.getAttribute(attr), `SVG ${attr} 外链/危险值必须剥离`).toBeNull();
      }
      expect(evilRect.getAttribute('style')).toContain('color:navy');
      expect(evilRect.getAttribute('style')).not.toContain('evil.example');

      expect(reparsed.getElementById('bad-img-ext')?.getAttribute('href')).toBeNull();
      expect(reparsed.getElementById('bad-img-svg')?.getAttribute('href')).toBeNull();
      expect(reparsed.getElementById('ok-img-png')?.getAttribute('href')).toBe(safePng);
      expect(reparsed.getElementById('safe-rect')?.getAttribute('fill')).toBe('url(#g1)');

      const styles = Array.from(reparsed.getElementsByTagName('style'));
      expect(styles).toHaveLength(1);
      expect(styles[0].textContent).toContain('fill: url(#g1)');
      expect(styles[0].textContent).not.toMatch(/@import|expression|evil\.example/i);
    } finally {
      createSpy.mockRestore();
    }
  });

  it.each([
    ['DOCTYPE 声明', '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['ENTITY 实体膨胀', '<!doctype svg [<!ENTITY lol "lol"><!entity lol2 "&lol;&lol;">]><svg xmlns="http://www.w3.org/2000/svg"><text>&lol2;</text></svg>'],
    ['损坏 XML', '<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>'],
    ['非 svg 根节点', '<html><body>not svg</body></html>'],
    ['伪造 XHTML 命名空间 svg 根', '<svg xmlns="http://www.w3.org/1999/xhtml"><rect width="10" height="10"/></svg>'],
  ])('拒绝 %s，给出清晰失败回退与下载入口，不创建 blob: URL', async (_label, payload) => {
    const createSpy = vi.spyOn(URL, 'createObjectURL');
    const onDownload = vi.fn();
    try {
      mount([{ id: 'svg-bad', name: 'bad.svg' }], async () => new Blob([payload], { type: 'application/octet-stream' }), { onDownload });
      await flush();

      expect(createSpy).not.toHaveBeenCalled();
      expect(document.querySelector('[data-file-preview="svg-bad"] img')).toBeNull();
      expect(document.body.textContent).toContain('预览未能打开');
      await act(async () => btn('下载原件').click());
      expect(onDownload).toHaveBeenCalledTimes(1);
    } finally {
      createSpy.mockRestore();
    }
  });

  it('超过 2 MiB 的 SVG（元数据 size 或实际 Blob 大小）拒绝在线解析并提供下载提示', async () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL');
    try {
      const loadMeta = vi.fn(async () => new Blob(['<svg/>']));
      const onDownload = vi.fn();
      mount([{ id: 'svg-meta-big', name: 'huge.svg', size: 2 * 1024 * 1024 + 1 }], loadMeta, { onDownload });
      await flush();

      expect(loadMeta).not.toHaveBeenCalled();
      expect(createSpy).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain('2 MB');
      expect(document.querySelector('[data-file-preview="svg-meta-big"] img')).toBeNull();
      await act(async () => btn('下载原件').click());
      expect(onDownload).toHaveBeenCalledTimes(1);

      act(() => root.unmount());
      host.remove();
      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);

      const bigBlob = new Blob([`<svg xmlns="http://www.w3.org/2000/svg"><text>${'a'.repeat(2 * 1024 * 1024 + 16)}</text></svg>`], { type: 'application/octet-stream' });
      mount([{ id: 'svg-blob-big', name: 'huge-blob.svg' }], async () => bigBlob, { onDownload });
      await flush();

      expect(createSpy).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain('2 MB');
      expect(document.querySelector('[data-file-preview="svg-blob-big"] img')).toBeNull();
    } finally {
      createSpy.mockRestore();
    }
  });

  it('StrictMode 下 .svg 预览输出 data:image/svg+xml;base64，无空 src 且零 blob: URL', async () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL');
    const observedEmptySrc: string[] = [];
    const observer = new MutationObserver(() => {
      for (const node of document.body.querySelectorAll('img')) {
        const src = node.getAttribute('src');
        if (src === null || src === '') observedEmptySrc.push(node.tagName);
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });

    try {
      const blob = new Blob(['<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="blue"/></svg>'], { type: 'application/octet-stream' });
      act(() => {
        root.render(
          <React.StrictMode>
            <FilePreview files={[{ id: 'svg-sm', name: 'icon.svg' }]} index={0} onIndex={() => {}} onClose={() => {}} load={async () => blob} />
          </React.StrictMode>,
        );
      });
      await flush();

      expect(createSpy).not.toHaveBeenCalled();
      expect(observedEmptySrc).toEqual([]);
      const img = document.querySelector<HTMLImageElement>('[data-file-preview="svg-sm"] img');
      expect(img).not.toBeNull();
      expect(img!.getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/);
    } finally {
      observer.disconnect();
      createSpy.mockRestore();
    }
  });
});

describe('GB18030/GBK 中文解码回退与超大 Excel sheetRows 防卡死', () => {
  // "银行水单,付款方,金额\r\n中国银行,博远纺织,59999.90\r\n" 的真实 GB18030/GBK 字节流
  const GB_CSV_BYTES = new Uint8Array([
    0xd2, 0xf8, 0xd0, 0xd0, 0xcb, 0xae, 0xb5, 0xa5, 0x2c, // 银行水单,
    0xb8, 0xb6, 0xbf, 0xee, 0xb7, 0xbd, 0x2c,             // 付款方,
    0xbd, 0xf0, 0xb6, 0xee, 0x0d, 0x0a,                   // 金额\r\n
    0xd6, 0xd0, 0xb9, 0xfa, 0xd2, 0xf8, 0xd0, 0xd0, 0x2c, // 中国银行,
    0xb2, 0xa9, 0xd4, 0xb6, 0xb7, 0xc4, 0xd6, 0xaf, 0x2c, // 博远纺织,
    0x35, 0x39, 0x39, 0x39, 0x39, 0x2e, 0x39, 0x30, 0x0d, 0x0a, // 59999.90\r\n
  ]);

  // "银行水单\t付款方\n中国银行\t博远纺织\n" 的真实 GB18030/GBK 字节流
  const GB_TSV_BYTES = new Uint8Array([
    0xd2, 0xf8, 0xd0, 0xd0, 0xcb, 0xae, 0xb5, 0xa5, 0x09, // 银行水单\t
    0xb8, 0xb6, 0xbf, 0xee, 0xb7, 0xbd, 0x0a,             // 付款方\n
    0xd6, 0xd0, 0xb9, 0xfa, 0xd2, 0xf8, 0xd0, 0xd0, 0x09, // 中国银行\t
    0xb2, 0xa9, 0xd4, 0xb6, 0xb7, 0xc4, 0xd6, 0xaf, 0x0a, // 博远纺织\n
  ]);

  function makeBinaryBlob(bytes: Uint8Array, type = 'application/octet-stream'): Blob {
    const blob = new Blob([bytes as unknown as BlobPart], { type });
    (blob as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return blob;
  }

  async function makePatchedDimensionXlsx(aoa: unknown[][], dimensionRef: string): Promise<Uint8Array> {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '报价单');
    const raw = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const zip = await JSZip.loadAsync(raw);
    const sheetXml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    expect(sheetXml).toMatch(/<dimension ref="[^"]+"\/>/);
    zip.file('xl/worksheets/sheet1.xml', sheetXml.replace(/<dimension ref="[^"]+"\/>/, `<dimension ref="${dimensionRef}"/>`));
    return zip.generateAsync({ type: 'uint8array' });
  }

  it('decodePreviewTextBytes 严格遵循 UTF-8(BOM) → GB18030 → GBK → 非严格 UTF-8 回退顺序，并保护 2MB 截断边界', () => {
    const utf8Text = '银行水单：博远纺织';
    const utf8Bytes = new TextEncoder().encode(utf8Text);
    const utf8BomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8Bytes]);
    expect(decodePreviewTextBytes(utf8Bytes)).toBe(utf8Text);
    expect(decodePreviewTextBytes(utf8BomBytes)).toBe(utf8Text);

    // 合法 UTF-8 中自带字面量 U+FFFD 时不误判回退 GB18030
    const literalReplacement = '含字面替换符\uFFFD正文';
    expect(decodePreviewTextBytes(new TextEncoder().encode(literalReplacement))).toBe(literalReplacement);

    // 真实 GB18030/GBK 字节流被非严格 UTF-8 解出乱码，但经 decodePreviewTextBytes 零乱码还原
    expect(new TextDecoder('utf-8').decode(GB_CSV_BYTES)).toContain('\uFFFD');
    expect(decodePreviewTextBytes(GB_CSV_BYTES)).toBe('银行水单,付款方,金额\r\n中国银行,博远纺织,59999.90\r\n');

    // GB18030 4 字节扩展汉字（㐀 = 81 39 EE 39）无乱码
    expect(decodePreviewTextBytes(new Uint8Array([0x81, 0x39, 0xee, 0x39]))).toBe('㐀');

    // 当运行环境不支持 gb18030 时精准回退 gbk；两者均不支持时回退非严格 utf-8 不抛错
    const OriginalTextDecoder = globalThis.TextDecoder;
    const gbkFallbackSpy = vi.spyOn(globalThis, 'TextDecoder').mockImplementation(function (label?: string, options?: TextDecoderOptions) {
      if (label?.toLowerCase() === 'gb18030') throw new RangeError('no gb18030');
      return new OriginalTextDecoder(label, options);
    } as any);
    try {
      expect(decodePreviewTextBytes(GB_CSV_BYTES)).toBe('银行水单,付款方,金额\r\n中国银行,博远纺织,59999.90\r\n');
    } finally {
      gbkFallbackSpy.mockRestore();
    }

    const noGbSpy = vi.spyOn(globalThis, 'TextDecoder').mockImplementation(function (label?: string, options?: TextDecoderOptions) {
      if (label && label.toLowerCase() !== 'utf-8') throw new RangeError('unsupported');
      return new OriginalTextDecoder('utf-8', options);
    } as any);
    try {
      expect(() => decodePreviewTextBytes(GB_CSV_BYTES)).not.toThrow();
    } finally {
      noGbSpy.mockRestore();
    }

    // stream: true 用于 2MB 截断场景：UTF-8 多字节字符被拦腰截断时不误回退成 GB18030 乱码
    const cutMidUtf8 = utf8Bytes.slice(0, 5); // "银"(3B) + "行"前2B
    expect(decodePreviewTextBytes(cutMidUtf8, { stream: true })).toBe('银');
    expect(decodePreviewTextBytes(cutMidUtf8, { stream: true })).not.toContain('\uFFFD');
  });

  it('SheetView 预览 GB18030/GBK .csv / .tsv 与 UTF-8 BOM .csv 零乱码', async () => {
    mount([{ id: 'gb-csv', name: '银行水单.csv', mimeType: 'text/csv' }], async () => makeBinaryBlob(GB_CSV_BYTES, 'text/csv'));
    await flush();
    const csvTable = document.querySelector('table.mist-viewer-table')!;
    expect(csvTable).not.toBeNull();
    expect(csvTable.textContent).toContain('银行水单');
    expect(csvTable.textContent).toContain('付款方');
    expect(csvTable.textContent).toContain('中国银行');
    expect(csvTable.textContent).toContain('博远纺织');
    expect(csvTable.textContent).toContain('59999.90');
    expect(csvTable.textContent).not.toContain('\uFFFD');

    act(() => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    mount([{ id: 'gb-tsv', name: '对账明细.tsv' }], async () => makeBinaryBlob(GB_TSV_BYTES, 'text/tab-separated-values'));
    await flush();
    const tsvTable = document.querySelector('table.mist-viewer-table')!;
    expect(tsvTable).not.toBeNull();
    expect(tsvTable.querySelector('thead')!.textContent).toBe('AB');
    expect(tsvTable.textContent).toContain('银行水单');
    expect(tsvTable.textContent).toContain('博远纺织');
    expect(tsvTable.textContent).not.toContain('\uFFFD');

    act(() => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    const bomCsv = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('品名,数量\n全棉府绸,200\n')]);
    mount([{ id: 'bom-csv', name: 'bom.csv' }], async () => makeBinaryBlob(bomCsv, 'text/csv'));
    await flush();
    const firstCell = document.querySelector('table.mist-viewer-table tbody tr td')!;
    expect(firstCell.textContent).toBe('品名');
  });

  it('TextView 预览 GB18030/GBK .txt 零乱码，且超过 2MB 的 UTF-8 中文文本截断时不误乱码', async () => {
    mount([{ id: 'gb-txt', name: '回单备注.txt', mimeType: 'text/plain' }], async () => makeBinaryBlob(GB_CSV_BYTES, 'text/plain'));
    await flush();
    const pre = document.querySelector('.mist-viewer-text')!;
    expect(pre).not.toBeNull();
    expect(pre.textContent).toContain('银行水单,付款方,金额');
    expect(pre.textContent).toContain('中国银行,博远纺织,59999.90');
    expect(pre.textContent).not.toContain('\uFFFD');

    act(() => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    // 构造略大于 2MB 且恰好在 2*1024*1024 字节处拦腰截断一个 3 字节中文字符的合法 UTF-8 Blob
    const unit = new TextEncoder().encode('中'); // 3 bytes; 2*1024*1024 % 3 === 2，必截断在第 2 字节
    const totalChars = Math.ceil((2 * 1024 * 1024 + 6) / 3);
    const hugeUtf8 = new TextEncoder().encode('中'.repeat(totalChars));
    expect(hugeUtf8.byteLength).toBeGreaterThan(2 * 1024 * 1024);
    expect((2 * 1024 * 1024) % unit.byteLength).toBe(2);
    const bigBlob = new Blob([hugeUtf8 as unknown as BlobPart], { type: 'text/plain' });
    const origSlice = bigBlob.slice.bind(bigBlob);
    (bigBlob as any).slice = (start?: number, end?: number, contentType?: string) => {
      const sliced = origSlice(start, end, contentType);
      const sub = hugeUtf8.subarray(start ?? 0, end ?? hugeUtf8.byteLength);
      (sliced as any).arrayBuffer = async () => sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength);
      return sliced;
    };
    mount([{ id: 'big-utf8', name: '长日志.log' }], async () => bigBlob);
    await flush();
    const bigPre = document.querySelector('.mist-viewer-text')!;
    expect(document.body.textContent).toContain('仅显示前 2 MB');
    expect(bigPre.textContent!.startsWith('中中中中中')).toBe(true);
    expect(bigPre.textContent).not.toContain('\uFFFD');
  });

  it('SheetView 预览 !ref=A1:Z1048576 百万行空格式 Excel 时传 sheetRows 截断不展开全表，并准确展示截断提示', async () => {
    const hugeRefBytes = await makePatchedDimensionXlsx(
      [['品名', '金额'], ['全棉府绸', '59999.90']],
      'A1:Z1048576',
    );
    xlsxReadCalls.length = 0;
    const start = performance.now();
    mount([{ id: 'huge-ref', name: '空格式百万行.xlsx' }], async () => makeBinaryBlob(hugeRefBytes));
    await flush();
    const elapsed = performance.now() - start;

    expect(xlsxReadCalls.length).toBe(1);
    expect(xlsxReadCalls[0].data).toBeInstanceOf(Uint8Array);
    expect(xlsxReadCalls[0].opts).toEqual(expect.objectContaining({
      type: 'array',
      cellDates: false,
      sheetRows: 1001,
    }));
    expect(elapsed).toBeLessThan(3000);
    expect(document.body.textContent).toContain('仅显示前 1000 行、60 列，完整内容请下载原件。');
    const table = document.querySelector('table.mist-viewer-table')!;
    expect(table).not.toBeNull();
    expect(table.querySelectorAll('tbody tr').length).toBe(2);
    expect(table.textContent).toContain('全棉府绸');
    expect(table.textContent).toContain('59999.90');
  });

  it('SheetView 预览超过 1000 行密表仅渲染前 1000 行并提示截断；超大列 !ref=A1:XFD500 截断到 60 列；原生日期不提前 1 天', async () => {
    // 1. 1005 行密表 -> 仅渲染 1000 行并显示截断提示
    const denseAoA = Array.from({ length: 1005 }, (_, i) => [`行${i + 1}`, i + 1]);
    const denseWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(denseWb, XLSX.utils.aoa_to_sheet(denseAoA), '明细');
    const denseBytes = new Uint8Array(XLSX.write(denseWb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
    mount([{ id: 'dense-1005', name: '密表.xlsx' }], async () => makeBinaryBlob(denseBytes));
    await flush();
    expect(document.body.textContent).toContain('仅显示前 1000 行、60 列，完整内容请下载原件。');
    expect(document.querySelectorAll('table.mist-viewer-table tbody tr').length).toBe(1000);

    act(() => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    // 2. 超宽 !ref=A1:XFD500 -> 防止展开 16384 列，准确提示截断
    const wideBytes = await makePatchedDimensionXlsx([['首列', '次列'], ['A', 'B']], 'A1:XFD500');
    mount([{ id: 'wide-ref', name: '超宽表.xlsx' }], async () => makeBinaryBlob(wideBytes));
    await flush();
    expect(document.body.textContent).toContain('仅显示前 1000 行、60 列，完整内容请下载原件。');
    const wideHeaders = document.querySelectorAll('table.mist-viewer-table thead th[scope="col"]');
    expect(wideHeaders.length).toBeLessThanOrEqual(60);

    act(() => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    // 3. 原生日期序列号 46249 在 TZ=Asia/Shanghai 下展示 2026-08-15 且小表无截断提示
    const dateWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(dateWb, {
      '!ref': 'A1:B2',
      A1: { t: 's', v: '开票日期' },
      B1: { t: 's', v: '金额' },
      A2: { t: 'n', v: 46249, z: 'yyyy-mm-dd' },
      B2: { t: 'n', v: 59999.899999999994 },
    }, '发票');
    const dateBytes = new Uint8Array(XLSX.write(dateWb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
    mount([{ id: 'date-ok', name: '发票.xlsx' }], async () => makeBinaryBlob(dateBytes));
    await flush();
    expect(document.body.textContent).not.toContain('仅显示前 1000 行');
    const dateTable = document.querySelector('table.mist-viewer-table')!;
    expect(dateTable.textContent).toContain('2026-08-15');
    expect(dateTable.textContent).not.toContain('2026-08-14');
  });
});

describe('W70 filePreview a11y & locale safety', () => {
  it('supports roving tabIndex and Arrow/Home/End on Excel sheet tabs without switching files', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['A']]), 'S1');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['B']]), 'S2');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['C']]), 'S3');
    const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
    const blob = new Blob([bytes]);
    (blob as any).arrayBuffer ??= async () => bytes;
    const onIndex = vi.fn();
    function Wrap() {
      return <FilePreview files={[{ id: 's', name: 'sheet.xlsx' }, { id: 't', name: 'other.txt' }]} index={0} onIndex={onIndex} onClose={() => {}} load={async () => blob} />;
    }
    act(() => root.render(<Wrap />));
    await flush();
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]')];
    expect(tabs.map(t => t.tabIndex)).toEqual([0, -1, -1]);
    await act(async () => {
      tabs[0].focus();
      tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs.map(t => t.tabIndex)).toEqual([-1, 0, -1]);
    expect(onIndex).not.toHaveBeenCalled();
    await act(async () => {
      tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(tabs[2]);
    await act(async () => {
      tabs[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(tabs[0]);
    expect(onIndex).not.toHaveBeenCalled();
  });

  it('keeps raw filenames and sheet names untranslated under en-US locale', async () => {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    try {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['X']]), '工作表');
      const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
      const blob = new Blob([bytes]);
      (blob as any).arrayBuffer ??= async () => bytes;
      mount([{ id: 'raw', name: '重试.xlsx' }], async () => blob);
      await flush();
      expect(document.querySelector('.mist-viewer-title .mist-h2')?.getAttribute('title')).toBe('重试.xlsx');
      expect(document.querySelector('table.mist-viewer-table')?.getAttribute('aria-label')).toBe('工作表');

      act(() => root.unmount());
      host.remove();
      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
      mount([{ id: 'img', name: '重试.png' }], async () => new Blob(['img'], { type: 'image/png' }));
      await flush();
      expect(document.querySelector('.mist-viewer-image img')?.getAttribute('alt')).toBe('重试.png');
    } finally {
      await act(async () => {
        setInterfaceLanguage('zh-CN');
      });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('recomputes ImageView fitScale on window resize and gives PdfPage role="img"', async () => {
    mount([{ id: 'img', name: 'pic.png' }], async () => new Blob(['img'], { type: 'image/png' }));
    await flush();
    const box = document.querySelector<HTMLDivElement>('.mist-viewer-image')!;
    const img = box.querySelector<HTMLImageElement>('img')!;
    let boxW = 432, boxH = 432;
    Object.defineProperty(box, 'clientWidth', { configurable: true, get: () => boxW });
    Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => boxH });
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 800 });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 400 });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      img.dispatchEvent(new Event('load'));
    });
    expect(img.style.width).toBe('400px');
    boxW = 232; boxH = 232;
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(img.style.width).toBe('200px');

    act(() => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    pdfMock.options.workerSrc = '/assets/pdf.worker.mjs?module=1';
    pdfMock.getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 150 * scale }), render: () => ({ cancel() {}, promise: Promise.resolve() }) }),
        destroy: async () => {},
      }),
    });
    mount([{ id: 'pdf-role', name: 'doc.pdf', mimeType: 'application/pdf' }], async () => new Blob(['%PDF-1.4'], { type: 'application/pdf' }));
    await flush();
    const page = document.querySelector<HTMLElement>('.mist-viewer-page')!;
    expect(page.getAttribute('role')).toBe('img');
    expect(page.getAttribute('aria-label')).toContain('1');
  });

  it('W169: translates built-in preview errors in en-US while keeping external Error.message verbatim', async () => {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    try {
      // Built-in SVG oversize error must translate in en-US
      mount(
        [{ id: 'svg-big', name: 'huge.svg', mimeType: 'image/svg+xml', size: 3 * 1024 * 1024 }],
        async () => new Blob(['<svg/>'], { type: 'image/svg+xml' }),
      );
      await flush();
      expect(document.body.textContent).toContain('SVG file exceeds 2 MB. Download the original to view');
      expect(document.body.textContent).not.toContain('SVG 文件超过 2 MB，请下载原件查看');

      // External Error.message matching a dictionary key ('关闭') must NOT be translated
      act(() => root.unmount());
      host.remove();
      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
      mount(
        [{ id: 'ext-err', name: 'doc.txt', mimeType: 'text/plain' }],
        async () => { throw new Error('关闭'); },
        { onDownload: async () => { throw new Error('关闭'); } },
      );
      await flush();
      expect(document.querySelector('.mist-viewer-stage .mist-empty')?.textContent).toContain('关闭');
      expect(document.querySelector('.mist-viewer-stage .mist-empty')?.textContent).not.toContain('Close');

      const downloadBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.mist-viewer-tools button'))
        .find(btn => /download/i.test(btn.textContent ?? ''))!;
      await act(async () => { downloadBtn.click(); });
      await flush();
      expect(document.querySelector('.mist-viewer-note .mist-banner')?.textContent).toContain('关闭');
      expect(document.querySelector('.mist-viewer-note .mist-banner')?.textContent).not.toContain('Close');
    } finally {
      await act(async () => {
        setInterfaceLanguage('zh-CN');
      });
      localStorage.removeItem('bambook.device.locale');
    }
  });
});
