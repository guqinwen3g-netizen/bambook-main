// @vitest-environment jsdom
import React,{act} from 'react';import {createRoot,type Root} from 'react-dom/client';import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import * as xiaozhuRecords from '../../runtime/xiaozhuRecords';
import {splitStreamingMarkdownBlocks,XiaozhuMarkdown} from './XiaozhuMarkdown';
it('opens an explicit source link at the exact version and leaves foreign protocols inert',async()=>{
 (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;const host=document.createElement('div'),root=createRoot(host),open=vi.fn();document.body.append(host);
 try{await act(async()=>root.render(<XiaozhuMarkdown text={'[来源版本](bambook://open?view=development/detail&id=dev&versionId=old)\n[不可信](bambook://other?view=crm&id=private)\n[脚本](javascript:alert)\n![附件图片](https://example.invalid/track)'} index={[]} onOpen={open}/>));const buttons=host.querySelectorAll('button');expect(buttons).toHaveLength(1);await act(async()=>buttons[0].click());expect(open).toHaveBeenCalledWith('development/detail','dev',{versionId:'old'});expect(host.querySelectorAll('a')).toHaveLength(0);expect(host.querySelectorAll('img')).toHaveLength(0);
 }finally{await act(async()=>root.unmount());host.remove();}
});

it('opens exact report filenames from this task and leaves ambiguous, embedded and supplied links untouched', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'), root = createRoot(host), open = vi.fn(), preview = vi.fn();
  document.body.append(host);
  const attachments = [
    { id: 'pdf', name: 'mixed-scan-qc.pdf', mimeType: 'application/pdf', size: 1200 },
    { id: 'sheet', name: 'SO-1001.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 800 },
    { id: 'image', name: 'sample-tag.png', mimeType: 'image/png', size: 400 },
    { id: 'first-duplicate', name: '重复报价.xlsx', mimeType: 'application/octet-stream', size: 300 },
    { id: 'second-duplicate', name: '重复报价.xlsx', mimeType: 'application/octet-stream', size: 500 },
  ];
  const text = [
    '订单 SO-1001，查看 mixed-scan-qc.pdf、**SO-1001.xlsx** 和 sample-tag.png.',
    '重复报价.xlsx、example-mixed-scan-qc.pdf、dir/mixed-scan-qc.pdf、sample-tag.png.bak、未授权.pdf',
    '`mixed-scan-qc.pdf` [sample-tag.png](https://example.invalid/source) [伪造原件](bambook://task-attachment)',
    '```\nSO-1001.xlsx\n```',
  ].join('\n\n');
  const index = [{ text: 'SO-1001', view: 'orders/detail', id: 'order-1' }];
  try {
    await act(async () => root.render(<XiaozhuMarkdown text={text} index={index} onOpen={open} attachments={attachments} onOpenAttachment={preview} />));
    const buttons = [...host.querySelectorAll('button')];
    expect(buttons.map(button => button.textContent)).toEqual(['SO-1001', 'mixed-scan-qc.pdf', 'SO-1001.xlsx', 'sample-tag.png']);
    await act(async () => buttons.forEach(button => button.click()));
    expect(open).toHaveBeenCalledExactlyOnceWith('orders/detail', 'order-1');
    expect(preview.mock.calls).toEqual(attachments.slice(0, 3).map(file => [file]));
    expect([...host.querySelectorAll('code')].map(code => code.textContent?.trim())).toEqual(['mixed-scan-qc.pdf', 'SO-1001.xlsx']);
    expect(host.querySelector('a')?.getAttribute('href')).toBe('https://example.invalid/source');
    const pdf = buttons[1];
    pdf.focus();
    await act(async () => root.render(<XiaozhuMarkdown text={text} index={index} onOpen={open} attachments={attachments} onOpenAttachment={file => preview(file)} />));
    expect(host.querySelectorAll('button')[1]).toBe(pdf);
    expect(document.activeElement).toBe(pdf);
    await act(async () => root.render(<XiaozhuMarkdown text={text} index={index} onOpen={open} onOpenAttachment={preview} />));
    expect([...host.querySelectorAll('button')].some(button => button.textContent === 'mixed-scan-qc.pdf')).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('rejects malformed bambook://r/ record indices strictly', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'), root = createRoot(host), open = vi.fn();
  document.body.append(host);
  const index = [{ text: 'SO-1001', view: 'orders/detail', id: 'order-1' }];
  const text = '[空](bambook://r/) [空格](bambook://r/%200%20) [后缀](bambook://r/0abc) [负](bambook://r/-1) [合法](bambook://r/0)';
  try {
    await act(async () => root.render(<XiaozhuMarkdown text={text} index={index} onOpen={open} />));
    const buttons = [...host.querySelectorAll('button')];
    expect(buttons.map(b => b.textContent)).toEqual(['合法']);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

describe('W3-A P1-2: XiaozhuMarkdown O(N) block-level streaming', () => {
  let host: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    host.remove();
    vi.restoreAllMocks();
  });

  it('splits safe paragraph boundaries while preserving unclosed code fences and GFM tables intact', () => {
    expect(splitStreamingMarkdownBlocks('第一段结论。\n\n第二段明细。\n\n第三段输入中')).toEqual({
      frozenBlocks: ['第一段结论。', '第二段明细。'],
      tailBlock: '第三段输入中',
    });

    const openFence = '说明段落。\n\n```ts\nconst a = 1;\n\nconst b = 2;\n';
    expect(splitStreamingMarkdownBlocks(openFence)).toEqual({
      frozenBlocks: ['说明段落。'],
      tailBlock: '```ts\nconst a = 1;\n\nconst b = 2;\n',
    });

    const closedFence = '~~~json\n{"a": 1}\n\n{"b": 2}\n~~~\n\n后续总结';
    expect(splitStreamingMarkdownBlocks(closedFence)).toEqual({
      frozenBlocks: ['~~~json\n{"a": 1}\n\n{"b": 2}\n~~~'],
      tailBlock: '后续总结',
    });

    const activeTable = '| 订单 | 金额 |\n| --- | --- |\n| SO-1001 | 100 |';
    expect(splitStreamingMarkdownBlocks(activeTable)).toEqual({
      frozenBlocks: [],
      tailBlock: activeTable,
    });
    const closedTable = `${activeTable}\n\n汇总说明`;
    expect(splitStreamingMarkdownBlocks(closedTable)).toEqual({
      frozenBlocks: [activeTable],
      tailBlock: '汇总说明',
    });
  });

  it('memoizes frozen blocks and linkRecords across streaming deltas and keeps direct children under .mist-xz-md', () => {
    const linkSpy = vi.spyOn(xiaozhuRecords, 'linkRecords');
    const index: xiaozhuRecords.RecordRef[] = [{ text: 'SO-1001', view: 'orders/detail', id: 'o1' }];
    const onOpen = vi.fn();

    const base = '第一段核对 SO-1001。\n\n第二段明细完成。\n\n';
    act(() => {
      root!.render(<XiaozhuMarkdown text={`${base}第三段A`} index={index} onOpen={onOpen} streaming />);
    });
    expect(linkSpy).toHaveBeenCalledTimes(3);
    const mdRoot = host.querySelector('.mist-xz-md')!;
    expect(mdRoot.getAttribute('data-streaming')).toBe('true');
    const firstParagraph = mdRoot.children[0];
    expect(firstParagraph.tagName).toBe('P');

    linkSpy.mockClear();
    for (const suffix of ['B', 'BC', 'BCD', 'BCDE']) {
      act(() => {
        root!.render(
          <XiaozhuMarkdown
            text={`${base}第三段${suffix}`}
            index={index}
            onOpen={(view, id, target) => onOpen(view, id, target)}
            streaming
          />,
        );
      });
    }
    expect(linkSpy).toHaveBeenCalledTimes(4);
    expect(host.querySelector('.mist-xz-md')!.children[0]).toBe(firstParagraph);

    const refBtn = host.querySelector('button.mist-xz-ref') as HTMLButtonElement;
    expect(refBtn).toBeTruthy();
    act(() => { refBtn.click(); });
    expect(onOpen).toHaveBeenCalledWith('orders/detail', 'o1', undefined);

    act(() => {
      root!.render(<XiaozhuMarkdown text={`${base}第三段BCDE`} index={index} onOpen={onOpen} streaming={false} />);
    });
    expect(host.querySelector('.mist-xz-md')?.getAttribute('data-streaming')).toBeNull();
    expect(host.textContent).toContain('第三段BCDE');
  });

  it('Red Team W3-A P1-5: preserves indented/blockquote fences, loose lists, and reference links during streaming', () => {
    // Indented fence inside list
    const indentedFence = '1. 第一步\n\n    ```json\n    {\n\n      "a": 1\n    }\n    ```\n\n2. 第二步';
    const r1 = splitStreamingMarkdownBlocks(indentedFence);
    expect(r1.frozenBlocks).toEqual([]);
    expect(r1.tailBlock).toBe(indentedFence);

    // Blockquote fence with blank line inside
    const quotedFence = '> ```ts\n> const a = 1;\n>\n> const b = 2;\n> ```\n\n后续段落';
    const r2 = splitStreamingMarkdownBlocks(quotedFence);
    expect(r2.frozenBlocks).toEqual(['> ```ts\n> const a = 1;\n>\n> const b = 2;\n> ```']);
    expect(r2.tailBlock).toBe('后续段落');

    // Reference link definition falls back to single block so link stays clickable
    const refLink = '详见[规则说明][1]。\n\n补充。\n\n[1]: https://example.com';
    const r3 = splitStreamingMarkdownBlocks(refLink);
    expect(r3.frozenBlocks).toEqual([]);
    expect(r3.tailBlock).toBe(refLink);
  });
});
