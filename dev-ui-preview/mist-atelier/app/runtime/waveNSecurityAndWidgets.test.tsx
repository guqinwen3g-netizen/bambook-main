// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertSafeZipContainer, ZipSafetyError } from '../../../../components/mist/zipSafety';
import { DateInput } from '../../../../components/mist/DateInput';
import { parseOrderImportRows, type OrderImportContext } from './orderExcelImport';
import { mistDailyDigest, visibleMistNotifications } from './notificationPreferences';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';

const mocks = vi.hoisted(() => ({
  docxRenderAsync: vi.fn(),
  nav: { route: { view: 'account-access' }, go: vi.fn() },
  accountApi: { requestRecovery: vi.fn(), complete: vi.fn() },
}));

vi.mock('docx-preview', () => ({ renderAsync: mocks.docxRenderAsync }));
vi.mock('pdfjs-dist', () => ({ getDocument: vi.fn(), GlobalWorkerOptions: { workerSrc: '' } }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/assets/pdf.worker.mjs' }));
vi.mock('../nav', () => ({ useNav: () => mocks.nav }));
vi.mock('./accountAccess', () => ({ accountAccessApi: mocks.accountApi }));

import { FilePreview } from '../../../../components/mist/filePreview';
import { AccountAccessPage } from '../pages/AccountAccessPage';

let host: HTMLDivElement;
let root: Root;

const flush = async (times = 6) => {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
};

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  sessionStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  document.body.innerHTML = '';
});

describe('Wave N1 安全与核心前端控件回归防护', () => {
  it('N1 P0-1: zipSafety 拦截前导垃圾字节绕过 ZIP 预检，仍放行 OLE2 .xls 与纯文本 CSV', () => {
    const eocd = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
    const prependedZip = new Uint8Array(64 + eocd.length);
    prependedZip.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // GIF89a 前导字节 + 尾部 EOCD
    prependedZip.set(eocd, 64);

    expect(() => assertSafeZipContainer(prependedZip)).toThrow(ZipSafetyError);

    const ole2Header = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    expect(() => assertSafeZipContainer(ole2Header)).not.toThrow();

    const csvBytes = new TextEncoder().encode('客户名/编号,PO号\n示例客户,PO-01\n');
    expect(() => assertSafeZipContainer(csvBytes)).not.toThrow();
  });

  it('N1 P0-2: DocxView 使用 ShadowRoot 隔离样式并剥离 :host / :host-context / ::slotted', async () => {
    mocks.docxRenderAsync.mockImplementation(async (_blob: Blob, container: HTMLElement) => {
      container.innerHTML = [
        '<style>:host { display: none !important; } :host-context(.mist-shell) { opacity: 0; } ::slotted(*) { color: red; } p { color: inherit; }</style>',
        '<p>安全工艺正文</p>',
      ].join('');
    });

    const minimalEmptyZip = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
    const blob = new Blob([minimalEmptyZip], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });

    await act(async () => {
      root.render(
        <FilePreview
          files={[{ id: 'docx-n1', name: '样式隔离.docx' }]}
          index={0}
          onIndex={() => {}}
          onClose={() => {}}
          load={async () => blob}
        />,
      );
    });
    await flush();

    const hostEl = document.querySelector('.mist-viewer-docx > div:last-child') as HTMLElement | null;
    expect(hostEl).not.toBeNull();
    const isolatedRoot = hostEl?.['shadowRoot' as const] ?? null;
    expect(isolatedRoot).not.toBeNull();
    // 宿主轻 DOM 中不能直接挂载 DOCX 样式或正文
    expect(hostEl?.querySelector('style')).toBeNull();
    expect(isolatedRoot!.textContent).toContain('安全工艺正文');
    const styleText = Array.from(isolatedRoot!.querySelectorAll('style'))
      .map(s => s.textContent || '')
      .join('\n');
    expect(styleText).not.toMatch(/:host\b/i);
    expect(styleText).not.toMatch(/:host-context\s*\(/i);
    expect(styleText).not.toMatch(/::slotted\s*\(/i);
  });

  it('N1 P0-3: ImageView 与 MediaView 严禁为 text/html / xhtml 活跃文档创建同源 blob: URL', async () => {
    const createUrlSpy = vi.fn(() => 'blob:https://bambook.example/evil');
    const revokeUrlSpy = vi.fn();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createUrlSpy;
    URL.revokeObjectURL = revokeUrlSpy;

    try {
      const htmlBlob = new Blob(['<html><script>window.__xss=1</script></html>'], { type: 'text/html' });
      await act(async () => {
        root.render(
          <FilePreview
            files={[{ id: 'img-html', name: '伪装图片', mimeType: 'image/png' }]}
            index={0}
            onIndex={() => {}}
            onClose={() => {}}
            load={async () => htmlBlob}
          />,
        );
      });
      await flush();
      expect(createUrlSpy).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain('图片格式不受支持');

      const xhtmlBlob = new Blob(['<html xmlns="http://www.w3.org/1999/xhtml"><script>window.__xss=1</script></html>'], {
        type: 'application/xhtml+xml',
      });
      await act(async () => {
        root.render(
          <FilePreview
            files={[{ id: 'vid-xhtml', name: '伪装视频', mimeType: 'video/mp4' }]}
            index={0}
            onIndex={() => {}}
            onClose={() => {}}
            load={async () => xhtmlBlob}
          />,
        );
      });
      await flush();
      expect(createUrlSpy).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain('视频格式不受支持');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('N1 P1-4: orderExcelImport 拦截单价币种符号与订单币种冲突，并将行级 RMB 归一为 CNY', () => {
    const mctx: MistContext = {
      id: () => 'n1-ord-1',
      actorId: 'u-1',
      actorName: '林晓',
      now: '2026-12-27T02:00:00.000Z',
      members: [{ id: 'u-1', name: '林晓', active: true, groups: ['fabric', 'garment'] }],
    };
    const state = createMistState(mctx, 'empty');
    state.customers = [{
      id: 'c1', code: 'C01', name: '示例客户A', country: '美国', city: '纽约', industry: '服装品牌',
      owner: '林晓', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'T/T', incoterm: 'FOB',
      categories: '面料', creditLimit: 50000, since: '2025-01-01',
    }];
    const ctx: OrderImportContext = {
      state,
      members: [{ id: 'u-1', name: '林晓', groups: ['fabric', 'garment'], owner: true }],
      defaultOwnerId: 'u-1',
      defaultType: 'fabric',
    };

    const conflictMatrix: unknown[][] = [
      ['客户名/编号', 'PO号', '业务板块', '贸易类型', '季度', '币种', '交期', '品名', '款号/品号', '数量', '单位', '单价'],
      ['示例客户A', 'PO-CUR-01', '面料', '外贸出口', 'AW26', 'USD', '2027-02-15', '精纺毛料', 'SKU-1', '100', '米', '¥88.00'],
      ['示例客户A', 'PO-CUR-02', '面料', '外贸出口', 'AW26', 'USD', '2027-02-15', '精纺毛料', 'SKU-2', '100', '米', '€19.99'],
      ['示例客户A', 'PO-CUR-03', '面料', '国内贸易', 'AW26', 'RMB', '2027-02-15', '精纺毛料', 'SKU-3', '100', '米', '￥35.50'],
    ];

    const parsed = parseOrderImportRows(conflictMatrix, ctx);
    expect(parsed.fatalError).toBe('');
    expect(parsed.rows[0].errors.some(e => e.includes('币种'))).toBe(true);
    expect(parsed.rows[1].errors.some(e => e.includes('币种'))).toBe(true);
    expect(parsed.rows[2].errors).toEqual([]);
    expect(parsed.validGroups).toHaveLength(1);
    expect(parsed.validGroups[0].poNumber).toBe('PO-CUR-03');
    expect(parsed.validGroups[0].currency).toBe('CNY');
  });

  it('N1 P1-6: notificationPreferences 容忍浮点残差发票未核销金额、空 target 与重复通知 ID', () => {
    const mockState = {
      settings: {
        notifications: { digest: true, qc: true, shipping: true, suggestions: true },
      },
      tasks: [
        { id: 't1', title: '空目标异常待办', done: false, due: '2026-12-27', target: undefined },
      ],
      fulfillment: { qcTasks: [], shipments: [] },
      invoices: [
        { id: 'inv-1', state: 'sent', currency: 'USD', open: 19.990000000000002 },
        { id: 'inv-2', state: 'partial', currency: 'USD', open: 10.01 },
      ],
      notifications: [
        { id: 'n-dup', at: '2026-12-27T10:00:00Z', title: '重复提醒', detail: 'A', target: { view: 'orders' } },
        { id: 'n-bad', at: '2026-12-27T11:00:00Z', title: '无目标提醒', detail: 'B', target: undefined },
      ],
      customers: [],
      orders: [],
      products: [],
    } as unknown as MistState;

    const digest = mistDailyDigest(mockState, '2026-12-27', () => true);
    const usdReceivable = digest.find(item => item.id === 'receivable:USD');
    expect(usdReceivable).toBeDefined();
    expect(usdReceivable?.detail).toContain('30.00 USD');

    const personal = [
      { id: 'n-dup', at: '2026-12-27T10:00:00Z', title: '重复提醒', detail: 'A', target: { view: 'orders' } },
    ] as any[];
    const list = visibleMistNotifications(mockState, () => true, personal);
    expect(list.map(item => item.id)).toEqual(['n-dup']);
  });

  it('N1 P2-14: DateInput 带秒级 min/max 时不误禁用确定按钮，且非零秒 min 向上取整至下一分钟', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <DateInput
          type="time"
          min="09:00:00"
          max="18:30:59"
          defaultValue="09:00"
          onChange={onChange}
        />,
      );
    });
    const trigger = host.querySelector('.mist-date-trigger') as HTMLButtonElement;
    await act(async () => {
      trigger.click();
    });
    const applyBtn = document.body.querySelector('[data-date-apply]') as HTMLButtonElement;
    expect(applyBtn).not.toBeNull();
    expect(applyBtn.disabled).toBe(false);

    // min="09:00:30" 时 09:00 早于下界必须禁用，09:01 合法
    await act(async () => {
      root.render(
        <DateInput
          type="time"
          min="09:00:30"
          max="18:30:00"
          defaultValue="09:00"
          onChange={onChange}
        />,
      );
    });
    const applyAfterHalfMin = document.body.querySelector('[data-date-apply]') as HTMLButtonElement;
    expect(applyAfterHalfMin.disabled).toBe(true);
    const timeEntry = document.body.querySelector('[data-time-entry]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(timeEntry, '09:01');
      timeEntry.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect((document.body.querySelector('[data-date-apply]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('N1 P1-9: AccountAccessPage 缺省 email 参数标记链接失效，且在途提交切 URL 后不锁死新提交', async () => {
    mocks.nav.route.view = 'account-access';
    history.replaceState({}, '', '/?view=account-access&kind=recovery#valid-token-without-email');
    await act(async () => {
      root.render(<AccountAccessPage />);
    });
    expect(host.textContent).toContain('链接已失效');
    expect(host.querySelector('input')).toBeNull();

    // 重新挂载有效链接，发起 pending 提交期间通过 popstate 切到新链接，应立即解除忙状态并允许提交
    let resolveFirst!: (v: any) => void;
    mocks.accountApi.complete
      .mockImplementationOnce(() => new Promise(r => { resolveFirst = r; }))
      .mockResolvedValueOnce({ platform: false });

    history.replaceState({}, '', '/?view=account-access&kind=recovery&email=first@example.invalid#tok-a');
    await act(async () => {
      root.unmount();
    });
    root = createRoot(host);
    await act(async () => {
      root.render(<AccountAccessPage />);
    });
    const fill = (label: string, val: string) => {
      const el = host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => {
      fill('新密码', 'CorrectPassword42!');
      fill('确认新密码', 'CorrectPassword42!');
    });
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(mocks.accountApi.complete).toHaveBeenCalledTimes(1);

    // URL 切换至第二个链接
    history.replaceState({}, '', '/?view=account-access&kind=recovery&email=second@example.invalid#tok-b');
    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect((host.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(false);

    await act(async () => {
      fill('新密码', 'SecondPassword42!');
      fill('确认新密码', 'SecondPassword42!');
    });
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(mocks.accountApi.complete).toHaveBeenCalledTimes(2);
    expect(mocks.accountApi.complete).toHaveBeenLastCalledWith(
      expect.objectContaining({ email: 'second@example.invalid', token: 'tok-b' }),
    );
    await act(async () => {
      resolveFirst({ platform: false });
    });
  });
});
