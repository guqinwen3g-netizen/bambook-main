import fs from 'node:fs';
import path from 'node:path';
import { marked } from 'marked';
import { describe, expect, it } from 'vitest';
import { preprocessWikiMarkdown, renderWikiMarkdown } from './wiki-build.mjs';

const stripCode = (html: string) =>
  html.replace(/<pre>[\s\S]*?<\/pre>/g, '').replace(/<code>[\s\S]*?<\/code>/g, '');

describe('wiki-build CJK strong preprocessing (W30-V2)', () => {
  it('renders CJK fullwidth punctuation adjacent to ** as <strong> with zero literal asterisks', () => {
    const samples = [
      {
        input: '发生红冲更正、贷项抵扣或**售后贷项现金退款（及退款冲回）**时，凭证同步拆借。',
        expectedStrong: '<strong>售后贷项现金退款（及退款冲回）</strong>',
      },
      {
        input: '职能岗位可直接归属**「公司顶层」**，不强绑单一业务部门：',
        expectedStrong: '<strong>「公司顶层」</strong>',
      },
      {
        input: '生成正式**客户对账单（`SOA-YYYY-NNNN`）**共用同一套规则。',
        expectedStrong: '<strong>客户对账单（<code>SOA-YYYY-NNNN</code>）</strong>',
      },
      {
        input: '支持**成品面料直采**与**分段委外（买坯布送染厂）**两种履约路径。',
        expectedStrong: '<strong>分段委外（买坯布送染厂）</strong>',
      },
      {
        input: '提供**「查看订单」**与**「补齐 PO 附件与提审」**两个快捷入口。',
        expectedStrong: '<strong>「补齐 PO 附件与提审」</strong>',
      },
      {
        input: '同步向关联的**活跃出运计划（`planned`）**派发待办。',
        expectedStrong: '<strong>活跃出运计划（<code>planned</code>）</strong>',
      },
      {
        input: '对于「贸易范围」为**国内贸易（内销）**的订单，系统自动切换。',
        expectedStrong: '<strong>国内贸易（内销）</strong>',
      },
    ];

    for (const { input, expectedStrong } of samples) {
      const html = renderWikiMarkdown(input);
      expect(html).toContain(expectedStrong);
      expect(stripCode(html)).not.toContain('**');
    }
  });

  it('strictly preserves fenced code blocks, tilde fences, indented code blocks, inline code, links, tables, and English strong', () => {
    const md = [
      'Paragraph with **English bold** and `或**行内代码（不改）**时` plus ``双重`或**不改（也跳过）**时` ``.',
      '',
      '```md',
      '或**围栏代码块（绝不转换）**时',
      '归属**「公司顶层」**，',
      '```',
      '',
      '~~~text',
      '或**波浪线围栏（绝不转换）**时',
      '~~~',
      '',
      '    const sample = "或**缩进代码块（绝不转换）**时";',
      '',
      '| 列一 | 列二 |',
      '| --- | --- |',
      '| 或**表格内（正常加粗）**时 | **English** |',
      '',
      '查看 [链接说明](https://example.com/a**（b）**c) 与转义 \\**「不加粗」\\**。',
    ].join('\n');

    const processed = preprocessWikiMarkdown(md);
    expect(processed).toContain('`或**行内代码（不改）**时`');
    expect(processed).toContain('``双重`或**不改（也跳过）**时` ``');
    expect(processed).toContain('或**围栏代码块（绝不转换）**时');
    expect(processed).toContain('归属**「公司顶层」**，');
    expect(processed).toContain('或**波浪线围栏（绝不转换）**时');
    expect(processed).toContain('const sample = "或**缩进代码块（绝不转换）**时";');
    expect(processed).toContain('(https://example.com/a**（b）**c)');
    expect(processed).toContain('**English bold**');
    expect(processed).toContain('| 或<strong>表格内（正常加粗）</strong>时 | **English** |');

    const html = renderWikiMarkdown(md);
    expect(html).toContain('<strong>English bold</strong>');
    expect(html).toContain('<code>或**行内代码（不改）**时</code>');
    expect(html).toContain('<pre><code class="language-md">或**围栏代码块（绝不转换）**时\n归属**「公司顶层」**，\n</code></pre>');
    expect(html).toContain('<pre><code class="language-text">或**波浪线围栏（绝不转换）**时\n</code></pre>');
    expect(html).toContain('<pre><code>const sample = &quot;或**缩进代码块（绝不转换）**时&quot;;\n</code></pre>');
    expect(html).toContain('<div class="table-wrap"><table>');
    expect(html).toContain('<td>或<strong>表格内（正常加粗）</strong>时</td>');
    expect(html).toContain('<td><strong>English</strong></td>');
    expect(html).toContain('href="https://example.com/a**');
  });

  it('produces zero literal ** in prose across all wiki chapters and text SOPs without altering code/table/link/image counts', () => {
    marked.setOptions({ gfm: true, breaks: false });
    const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;
    const dirs = ['wiki/pages', 'wiki/sop'];
    let checkedFiles = 0;

    for (const dir of dirs) {
      const fullDir = path.resolve(process.cwd(), dir);
      if (!fs.existsSync(fullDir)) continue;
      for (const file of fs.readdirSync(fullDir).filter(name => name.endsWith('.md')).sort()) {
        checkedFiles++;
        const md = fs.readFileSync(path.join(fullDir, file), 'utf8');
        const rawHtml = marked.parse(md) as string;
        const renderedHtml = renderWikiMarkdown(md);
        expect(stripCode(renderedHtml), `${dir}/${file} still contains literal **`).not.toContain('**');
        expect(count(renderedHtml, /<pre>/g), `${dir}/${file} <pre> count`).toBe(count(rawHtml, /<pre>/g));
        expect(count(renderedHtml, /<code>/g), `${dir}/${file} <code> count`).toBe(count(rawHtml, /<code>/g));
        expect(count(renderedHtml, /<table>/g), `${dir}/${file} <table> count`).toBe(count(rawHtml, /<table>/g));
        expect(count(renderedHtml, /<img\b/g), `${dir}/${file} <img> count`).toBe(count(rawHtml, /<img\b/g));
        // Anchor links added by polish() have class="anchor", exclude those when comparing markdown links.
        const rawLinks = count(rawHtml, /<a\s/g);
        const renderedLinks = count(renderedHtml, /<a\s(?!class="anchor")/g);
        expect(renderedLinks, `${dir}/${file} <a> count`).toBe(rawLinks);
      }
    }

    expect(checkedFiles).toBeGreaterThanOrEqual(21);
  });
});
