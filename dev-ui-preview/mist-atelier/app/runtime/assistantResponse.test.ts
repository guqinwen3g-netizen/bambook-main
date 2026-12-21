import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GUIDE_TARGET_KEY_RE,
  isValidAssistantResult,
  isValidAssistantSource,
  parseAssistantGuideSteps,
  VIEW_ALLOWED_PREFIXES,
} from './assistantResponse';

describe('isValidAssistantResult', () => {
  it('accepts all valid read-only assistant source views emitted by the backend', () => {
    const valid = {
      mode: 'read_only',
      text: '已核对相关记录。',
      revision: 5,
      sources: [
        { id: 'orders:o-1', entityId: 'o-1', label: 'SO-1', view: 'orders/detail' },
        { id: 'internalDeliveries:d-1', entityId: 'o-1', label: 'SO-1 · 面料A', view: 'orders/detail' },
        { id: 'quotations:q-1', entityId: 'q-1', label: 'QT-1', view: 'quotations' },
        { id: 'productions:p-1', entityId: 'p-1', label: 'PR-1', view: 'production-board' },
        { id: 'claims:clm-1', entityId: 'clm-1', label: 'CLM-1', view: 'claims' },
        { id: 'samples:s-1', entityId: 's-1', label: 'SMP-1', view: 'samples' },
        { id: 'payableBills:ap-1', entityId: 'ap-1', label: 'AP-1', view: 'payment-vouchers' },
        { id: 'paymentRequests:pr-1', entityId: 'pr-1', label: 'REQ-1', view: 'payment-vouchers' },
        { id: 'receipts:rc-1', entityId: 'rc-1', label: 'BR-1', view: 'payment-vouchers' },
        { id: 'emails:em-1', entityId: 'em-1', label: '确认邮件', view: 'emails' },
      ],
      guideSteps: [
        { target: 'orders.create', title: '新建销售订单', tip: '点击这里录入新订单草稿。' },
        { target: 'orders.bulk-import', title: '批量导入订单', tip: '上传模板一键批量建单。' },
      ],
    };
    expect(isValidAssistantResult(valid, [])).toBe(true);
    expect(parseAssistantGuideSteps(valid)).toEqual(valid.guideSteps);
  });

  it('rejects mismatched entityId, unknown views, or unrequested sources when sourceIds are pinned', () => {
    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [{ id: 'quotations:q-1', entityId: 'q-other', label: 'QT-1', view: 'quotations' }],
    }, [])).toBe(false);

    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [{ id: 'orders:o-2', entityId: 'o-2', label: 'SO-2', view: 'orders/detail' }],
    }, ['orders:o-1'])).toBe(false);

    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [{ id: 'unknown:x-1', entityId: 'x-1', label: 'X', view: 'unknown-view' }],
    }, [])).toBe(false);
  });

  it('rejects malformed or oversized guideSteps payloads while allowing omitted guideSteps', () => {
    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [],
      guideSteps: [{ target: 'bad key!', title: '标题', tip: '提示' }],
    }, [])).toBe(false);

    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [],
      guideSteps: [{ target: 'orders.create', title: '', tip: '提示' }],
    }, [])).toBe(false);

    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [],
      guideSteps: Array.from({ length: 10 }, (_, i) => ({ target: `step.${i}`, title: '步骤', tip: '说明' })),
    }, [])).toBe(true);

    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [],
      guideSteps: Array.from({ length: 11 }, (_, i) => ({ target: `step.${i}`, title: '步骤', tip: '说明' })),
    }, [])).toBe(false);

    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [],
      guideSteps: [{ target: 'orders.create', title: '建单', tip: '提示', view: 'bad view!' }],
    }, [])).toBe(false);

    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [],
      guideSteps: [{ target: 'orders.create', title: '建单', tip: '提示', inModal: 'yes' }],
    }, [])).toBe(false);
  });

  it('preserves view and inModal fields while filtering disallowed self-reference meta targets (keeping order-source.manual)', () => {
    const payload = {
      mode: 'read_only',
      text: '已定位业务步骤。',
      revision: 2,
      sources: [],
      guideSteps: [
        { target: 'home.manual', title: '查看使用手册', tip: '应被过滤' },
        { target: 'nav.manual', title: '使用手册', tip: '应被过滤' },
        { target: 'nav.assistant', title: '问小竹', tip: '应被过滤' },
        { target: 'topbar.help', title: '打开帮助', tip: '应被过滤' },
        { target: 'home.ask', title: '问小竹', tip: '应被过滤' },
        { target: 'orders.empty-manual', title: '空白手册', tip: '应被过滤' },
        { target: 'orders.create', title: '新建销售订单', tip: '点击建单', view: 'orders', inModal: true },
        { target: 'order-source.manual', title: '手工录入来源', tip: '按手工方式录入订单来源', view: 'orders/new' },
      ],
    };
    expect(isValidAssistantResult({ ...payload, guideSteps: payload.guideSteps.slice(0, 6) }, [])).toBe(true);
    expect(parseAssistantGuideSteps(payload)).toEqual([
      { target: 'orders.create', title: '新建销售订单', tip: '点击建单', view: 'orders', inModal: true },
      { target: 'order-source.manual', title: '手工录入来源', tip: '按手工方式录入订单来源', view: 'orders/new' },
    ]);

    // 全部步骤均为禁用元入口时返回空数组，前端不渲染引导按钮
    expect(
      parseAssistantGuideSteps({
        guideSteps: [
          { target: 'home.manual', title: '查手册', tip: '禁止自指' },
          { target: 'nav.assistant', title: '问小竹', tip: '禁止自指' },
        ],
      }),
    ).toEqual([]);
  });

  it('W151 P0-1: accepts all 6 newly aligned business source views and matches backend assistant.ts source definitions', () => {
    const sixNewSources = [
      { id: 'suppliers:sup-1', entityId: 'sup-1', label: '某面料厂', view: 'suppliers' },
      { id: 'products:prd-1', entityId: 'prd-1', label: 'SKU-1 府绸', view: 'products' },
      { id: 'shippingPlans:sp-1', entityId: 'sp-1', label: 'SP-1', view: 'shipments' },
      { id: 'qcTasks:qc-1', entityId: 'qc-1', label: 'QC-1', view: 'qc-workbench' },
      { id: 'stock:st-1', entityId: 'st-1', label: 'B-1 坯布', view: 'inventory' },
      { id: 'fabricCostStandards:fcs-1', entityId: 'fcs-1', label: '标准 v1', view: 'pricing' },
    ];
    for (const src of sixNewSources) {
      expect(isValidAssistantSource(src, []), `${src.view} (${src.id})`).toBe(true);
    }
    expect(isValidAssistantResult({
      mode: 'read_only',
      text: '已核对 6 类补充业务来源。',
      revision: 9,
      sources: sixNewSources,
    }, [])).toBe(true);

    // 直接核对后端 server/src/mist/assistant.ts 全部 source: { id: '<prefix>:' + ..., view: '<view>' }，防未来漂移
    const backendPath = path.resolve(__dirname, '../../../../server/src/mist/assistant.ts');
    const backendSrc = fs.readFileSync(backendPath, 'utf8');
    const sourcePattern = /source:\s*\{\s*id:\s*'([a-zA-Z0-9]+):'\s*\+[\s\S]{0,400}?view:\s*'([a-z0-9/_:-]+)'/g;
    const discovered = new Map<string, Set<string>>();
    for (const match of backendSrc.matchAll(sourcePattern)) {
      const [, prefix, view] = match;
      if (!discovered.has(view)) discovered.set(view, new Set());
      discovered.get(view)!.add(prefix);
    }
    expect(discovered.size).toBeGreaterThanOrEqual(18);
    for (const [view, prefixes] of discovered.entries()) {
      const allowed = VIEW_ALLOWED_PREFIXES[view];
      expect(allowed, `Missing view "${view}" in VIEW_ALLOWED_PREFIXES`).toBeDefined();
      for (const prefix of prefixes) {
        expect(allowed, `Missing prefix "${prefix}" for view "${view}"`).toContain(prefix);
      }
    }
    // 反向断言：确保 VIEW_ALLOWED_PREFIXES 与后端双向完全一致，无多余/过期 view 或 prefix
    for (const [view, allowed] of Object.entries(VIEW_ALLOWED_PREFIXES)) {
      const backendPrefixes = discovered.get(view);
      expect(backendPrefixes, `Extra view "${view}" in VIEW_ALLOWED_PREFIXES not emitted by backend`).toBeDefined();
      for (const prefix of allowed) {
        expect(backendPrefixes!.has(prefix), `Extra prefix "${prefix}" for view "${view}" not emitted by backend`).toBe(true);
      }
    }
  });

  it('W151 P0-2: aligns GUIDE_TARGET_KEY_RE with backend PAGE_TARGET_KEY_RE for multi-row field suffixes', () => {
    const backendPath = path.resolve(__dirname, '../../../../server/src/mist/assistant.ts');
    const backendSrc = fs.readFileSync(backendPath, 'utf8');
    const match = backendSrc.match(/const PAGE_TARGET_KEY_RE = (\/.*\/[a-z]*);/);
    expect(match, 'PAGE_TARGET_KEY_RE must exist in server/src/mist/assistant.ts').not.toBeNull();
    const backendLiteral = `/${GUIDE_TARGET_KEY_RE.source}/${GUIDE_TARGET_KEY_RE.flags}`;
    expect(backendLiteral).toBe(match![1]);

    // 正例：多行表单下标后缀 #1..#999
    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [],
      guideSteps: [
        { target: 'field:单价#2', title: '填写第 2 行单价', tip: '输入报价单价', action: 'fill', value: '18.5' },
        { target: 'field:unitPrice#100', title: '填写第 100 行', tip: '输入单价', action: 'fill', value: '9' },
      ],
    }, [])).toBe(true);

    // 负例：超界（4 位）、空下标、非 field 前缀（字符串拼接避免 mist:check no-hex 将 #1234 误判为颜色）
    for (const badTarget of [`field:单价${'#'}1234`, 'field:单价#', 'orders.create#2']) {
      expect(isValidAssistantResult({
        mode: 'read_only',
        text: 'ok',
        revision: 1,
        sources: [],
        guideSteps: [{ target: badTarget, title: '异常', tip: '应拒绝' }],
      }, []), `Should reject ${badTarget}`).toBe(false);
    }
  });

  it('Track B P0-6: preserves repeated parameterless click steps, allows 4000-char fill values, and truncates overlong title/tip instead of rejecting the reply', () => {
    const longBody = '尊敬的客户，请查收本批次样衣确认明细。'.repeat(120); // > 2000 chars, <= 4000
    const longTitle = '这是一个超过四十个字符限制的详细步骤标题用于验证截断而非整条拒绝回复的稳健性处理';
    const longTip = '这是一段超过一百二十个字符限制的提示说明文字，用来验证即使模型输出了较长的引导说明，前端也应当进行温和规范化与截断，而不是直接判定整条助手回复无效并丢弃全部内容与步骤。'.repeat(2);
    const payload = {
      mode: 'read_only' as const,
      text: '已为你准备好新建明细与邮件正文填写步骤。',
      revision: 3,
      sources: [],
      guideSteps: [
        { target: 'order-create.add-line', title: '添加第一条明细', tip: '新增订单行', action: 'click' as const },
        { target: 'order-create.add-line', title: '添加第二条明细', tip: '再次新增订单行', action: 'click' as const },
        { target: 'order-create.next', title: '进入第2步', tip: '继续下一步', action: 'click' as const },
        { target: 'order-create.next', title: '进入第3步', tip: '继续下一步', action: 'click' as const },
        { target: 'field:body', title: longTitle, tip: longTip, action: 'fill' as const, value: longBody },
      ],
    };

    expect(isValidAssistantResult(payload, [])).toBe(true);
    const parsed = parseAssistantGuideSteps(payload);
    expect(parsed).toHaveLength(5);
    expect(parsed.filter(s => s.target === 'order-create.add-line')).toHaveLength(2);
    expect(parsed.filter(s => s.target === 'order-create.next')).toHaveLength(2);
    expect(parsed[4]?.value).toBe(longBody);
    expect(parsed[4]?.title.length).toBeLessThanOrEqual(40);
    expect(parsed[4]?.tip.length).toBeLessThanOrEqual(120);

    // 超过 4000 字符的 fill 与超过 200 字符的非 fill 仍被拦截
    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [],
      guideSteps: [{ target: 'field:body', title: '超长', tip: '超长', action: 'fill', value: 'x'.repeat(4001) }],
    }, [])).toBe(false);
    expect(isValidAssistantResult({
      mode: 'read_only',
      text: 'ok',
      revision: 1,
      sources: [],
      guideSteps: [{ target: 'field:status', title: '超长选择', tip: '超长', action: 'select', value: 'x'.repeat(201) }],
    }, [])).toBe(false);
  });
});
