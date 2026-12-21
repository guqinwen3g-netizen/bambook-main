import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { marked } from 'marked';
import { describe, expect, it } from 'vitest';
import { buildWiki, dedupeShowcaseFrames, preprocessWikiMarkdown, renderWikiMarkdown } from './wiki-build.mjs';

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
    const dirs = ['wiki/pages', 'wiki/sop', 'wiki/roles'];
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

describe('wiki-build full-site visual animation integration', () => {
  it('embeds interactive animation showcases in all 6 roles, all 21 chapters and all 5 SOPs with media start cards and zero leaks', () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-build-visual-'));
    try {
      buildWiki(['--out-dir', outDir]);
      const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
      expect(html.match(/data-lesson data-frames=/g)).toHaveLength(107);

      const dom = new JSDOM(html);
      const doc = dom.window.document;

      // 1. Start page upgrades all 107 course cards into 16:10 thumbnail media cards.
      const startCards = [...doc.querySelectorAll('#start .learning-card.lesson-media-card')];
      expect(startCards).toHaveLength(107);
      for (const card of startCards) {
        expect(card.querySelector('img')?.getAttribute('src')).toMatch(/^assets\/lessons\/[\w-]+\/[a-f0-9]{64}\/\d+\.webp$/);
        expect(card.querySelector('.lesson-media-badge')?.textContent).toBe('▶ 动画课');
      }

      // 2. All 6 role manuals have handoff flow + showcase + gallery, zero literal **, and static sidebar entries.
      const roleNavLinks = [...doc.querySelectorAll('nav.toc [data-role-nav] a.nav-item')].map(a => a.getAttribute('href'));
      expect(roleNavLinks).toEqual([
        '#role-sales',
        '#role-sales_manager',
        '#role-qc',
        '#role-logistics',
        '#role-finance',
        '#role-admin',
      ]);
      const roles = [...doc.querySelectorAll('.chapter.role-manual')];
      expect(roles).toHaveLength(6);
      for (const role of roles) {
        expect(role.querySelector('[data-role-flow]'), `${role.id} missing flow`).not.toBeNull();
        expect(role.querySelector('[data-lesson-showcase]'), `${role.id} missing showcase`).not.toBeNull();
        expect(role.querySelectorAll('[data-role-gallery] .lesson-media-card').length, `${role.id} gallery`).toBeGreaterThanOrEqual(2);
        expect(stripCode(role.querySelector('.role-body')?.innerHTML || ''), `${role.id} contains literal **`).not.toContain('**');
      }

      // 3. All wiki/pages/*.md reference chapters have an embedded animation showcase (0 text walls).
      const pageSlugs = fs
        .readdirSync(path.resolve(process.cwd(), 'wiki/pages'))
        .filter(name => name.endsWith('.md'))
        .map(name => name.replace(/\.md$/, ''));
      for (const slug of pageSlugs) {
        const chapter = doc.getElementById(slug);
        expect(chapter, `missing chapter #${slug}`).not.toBeNull();
        expect(chapter!.querySelectorAll('[data-showcase-pane]').length, `chapter #${slug} missing showcase`).toBeGreaterThanOrEqual(1);
      }

      // 4. All 5 text SOPs have an embedded animation showcase.
      const sopSections = [...doc.querySelectorAll('.chapter.sop-text')];
      expect(sopSections).toHaveLength(5);
      for (const sop of sopSections) {
        expect(sop.querySelectorAll('[data-showcase-pane]').length, `sop #${sop.id} missing showcase`).toBeGreaterThanOrEqual(1);
      }

      // 5. No duplicate IDs anywhere in the entire generated site.
      const allIds = [...doc.querySelectorAll('[id]')].map(el => el.id);
      expect(new Set(allIds).size).toBe(allIds.length);

      // 6. Updated AI SOPs and reading guide contain W48-W56 capabilities and zero forbidden strings.
      for (const id of ['sop-platform-ai', 'sop-agent-tasks', '00-阅读指引']) {
        const text = doc.getElementById(id)?.textContent || '';
        expect(text).not.toMatch(/qingyu|青屿/i);
        expect(text).not.toMatch(/\b[a-z][a-z0-9_]*:[a-z][a-z0-9_]*\b/);
      }
      expect(doc.getElementById('sop-platform-ai')?.textContent).toContain('极光指针');
      expect(doc.getElementById('sop-platform-ai')?.textContent).toContain('4 轮');
      expect(doc.getElementById('sop-agent-tasks')?.textContent).toContain('实时语音通话');
      expect(doc.getElementById('00-阅读指引')?.textContent).toContain('6 大核心岗位实战主页');
      expect(doc.getElementById('00-阅读指引')?.textContent).toContain('松开将文件带入小竹分析');
      expect(doc.getElementById('20-我的工作审批与日程')?.textContent).toContain('岗位快捷上手横条');
      expect(doc.getElementById('65-退料处置与财务核对')?.textContent).toContain('追偿决定');
      expect(doc.getElementById('65-退料处置与财务核对')?.textContent).toContain('撤回决定');
      expect(doc.getElementById('65-退料处置与财务核对')?.textContent).toContain('核对依据');
      expect(doc.getElementById('71-定价试算与市场参考')?.textContent).toContain('查询限额');

      // 7. Zero relative .md dead links across the entire generated HTML, and chapter 20 links to #sop-signatures-and-seals.
      const allHrefs = [...doc.querySelectorAll('a[href]')].map(a => a.getAttribute('href') || '');
      const relativeMdLinks = allHrefs.filter(href => !/^(?:https?:|mailto:|#)/i.test(href) && /\.md(?:$|[?#])/i.test(href));
      expect(relativeMdLinks, 'generated manual must have zero relative .md dead links').toEqual([]);
      const ch20Links = [...(doc.getElementById('20-我的工作审批与日程')?.querySelectorAll('a[href]') ?? [])].map(a => a.getAttribute('href'));
      expect(ch20Links).toContain('#sop-signatures-and-seals');
      expect(doc.getElementById('sop-signatures-and-seals')).not.toBeNull();

      // 8. Flagship UX upgrades: topbar theme toggle, back-to-top button, speed/zoom controls, and mobile collapsible role handoff flows.
      const themeToggle = doc.querySelector('.topbar button.theme-toggle[data-theme-toggle]');
      expect(themeToggle).not.toBeNull();
      expect(themeToggle?.getAttribute('aria-label')).toBe('切换浅色/深色主题');
      expect(themeToggle?.getAttribute('aria-pressed')).toBe('false');
      const backToTop = doc.querySelector('.topbar button.back-to-top[data-back-to-top]');
      expect(backToTop).not.toBeNull();
      expect(backToTop?.hasAttribute('hidden')).toBe(true);
      expect(doc.querySelectorAll('[data-lesson] .lesson-bar [data-speed]')).toHaveLength(107);
      expect(doc.querySelectorAll('[data-lesson] .lesson-bar [data-lightbox-open]')).toHaveLength(107);
      expect(doc.querySelectorAll('[data-lesson-showcase] .showcase-head [data-speed]').length).toBeGreaterThanOrEqual(32);
      expect(doc.querySelectorAll('[data-showcase-pane] [data-lightbox-open]').length).toBeGreaterThanOrEqual(32);
      expect(doc.querySelectorAll('.chapter.role-manual [data-role-flow-toggle]')).toHaveLength(6);

      // 9. Deduplicated showcase frames keep standalone lesson contract intact while removing duplicate inline JSON.
      const showcasePanes = [...doc.querySelectorAll('[data-showcase-pane]')];
      expect(showcasePanes.length).toBeGreaterThan(0);
      expect(doc.querySelectorAll('[data-showcase-pane][data-frames]')).toHaveLength(0);
      for (const pane of showcasePanes) {
        const refId = pane.getAttribute('data-lesson-id') || '';
        const owner = doc.getElementById(refId);
        expect(owner?.hasAttribute('data-lesson'), `showcase missing standalone lesson #${refId}`).toBe(true);
        expect(owner?.hasAttribute('data-frames'), `standalone lesson #${refId} missing data-frames`).toBe(true);
      }
      for (const btn of doc.querySelectorAll('[data-speed]')) {
        expect(btn.getAttribute('aria-label')).toBe('播放倍速 1x，点击切换');
      }

      dom.window.close();
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }, 45000);

  it('dedupeShowcaseFrames only removes byte-identical data-frames matching a standalone lesson', () => {
    const map = new Map([['tutorial-a', '[&quot;same&quot;]']]);
    const sameTag = '<div class="showcase-pane" data-showcase-pane="0" data-lesson-id="tutorial-a" data-frames="[&quot;same&quot;]" data-result="r.webp"></div>';
    const diffTag = '<div class="showcase-pane" data-showcase-pane="1" data-lesson-id="tutorial-a" data-frames="[&quot;diff&quot;]" data-result="r.webp"></div>';
    const unknownTag = '<div class="showcase-pane" data-showcase-pane="2" data-lesson-id="tutorial-b" data-frames="[&quot;same&quot;]" data-result="r.webp"></div>';
    const out = dedupeShowcaseFrames(`${sameTag}\n${diffTag}\n${unknownTag}`, map);
    expect(out).toContain('<div class="showcase-pane" data-showcase-pane="0" data-lesson-id="tutorial-a" data-result="r.webp"></div>');
    expect(out).toContain(diffTag);
    expect(out).toContain(unknownTag);
  });
});
