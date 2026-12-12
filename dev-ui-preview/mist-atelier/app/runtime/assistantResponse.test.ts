import { describe, expect, it } from 'vitest';
import { isValidAssistantResult, parseAssistantGuideSteps } from './assistantResponse';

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
      guideSteps: Array.from({ length: 7 }, (_, i) => ({ target: `step.${i}`, title: '步骤', tip: '说明' })),
    }, [])).toBe(false);
  });
});
