// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CardHeader, KeyValue } from '../../../../components/mist/primitives';
import { LineCloseDialog } from './OrderLineClose';
import { OrderTerminationBanner } from './OrderTermination';
import { DownloadOriginal } from './modules/XiaozhuThread';
import { quoteLineMarginPercent, lineBelowMarginFloor } from '../../../../server/src/shared/mistQuotationMarginFloor';
import { ensureEnglishCatalogue, setInterfaceLanguage, ui, uiText } from '../../../../services/interfaceLanguage';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  setInterfaceLanguage('zh-CN');
  await act(async () => {
    root.unmount();
  });
  host.remove();
  document.body.innerHTML = '';
});

describe('Wave P1 前端财务口径对齐、并发双提交锁、实值保全与英文词库回归防护', () => {
  it('P1 #1: 报价毛利率与后端 quoteLineMarginPercent / lineBelowMarginFloor 两位精度和零成本口径完全一致', () => {
    // 100 / 85.04 => 真实毛利率 14.96%，不得四舍五入显示 15% 与 15% 底价线冲突
    expect(quoteLineMarginPercent('100', '85.04')).toBe('14.96');
    expect(lineBelowMarginFloor({ price: '100', cost: '85.04', marginFloor: { minMarginPercent: '15', version: 1 } } as any)).toBe(true);
    // 成本为 0 时返回 100.00 而非误判成本待核
    expect(quoteLineMarginPercent('100', '0')).toBe('100.00');
  });

  it('P1 #3: LineCloseDialog 具备同步双提交防重锁与未保存关闭保护', async () => {
    let resolveSubmit!: () => void;
    const onSubmit = vi.fn(() => new Promise<void>(resolve => { resolveSubmit = resolve; }));
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <LineCloseDialog
          open
          line={{ id: 'l1', style: 'ST-01', name: '标准成衣', qty: 100, unit: '件' } as any}
          status={{ departed: 98, min: 95, max: 105, text: '±5%', within: true } as any}
          onClose={onClose}
          onSubmit={onSubmit}
        />,
      );
    });

    const textarea = document.body.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, '已按实发数量完工');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const submitBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('确认结案')) as HTMLButtonElement;
    expect(submitBtn).toBeTruthy();

    // 同步连续双击只能触发一次 onSubmit
    await act(async () => {
      submitBtn.click();
      submitBtn.click();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSubmit();
      await Promise.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('P1 #2/#9/#10/#14: en-US 下 CardHeader/KeyValue/OrderTerminationBanner/DownloadOriginal 实值保全且新增词条完整', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');

    let resolveDl!: () => void;
    const onDownload = vi.fn(() => new Promise<void>(resolve => { resolveDl = resolve; }));

    await act(async () => {
      root.render(
        <>
          <CardHeader title="标准" preserveTitle sub="来源" preserveSub />
          <KeyValue items={[{ label: '标准', preserveLabel: true, value: '100' }]} />
          <div data-test-banner>
            <OrderTerminationBanner
              order={{
                id: 'o1',
                code: 'SO-1',
                governance: { status: 'void', termination: { kind: 'void', reason: '标准', by: 'u1', byName: '来源', at: '2026-10-08T08:00:00Z' } },
              } as any}
            />
          </div>
          <DownloadOriginal name="标准.xlsx" onDownload={onDownload} />
        </>,
      );
    });

    expect(host.querySelector('.mist-card-h .mist-h2')?.textContent).toBe('标准');
    expect(host.querySelector('.mist-card-sub')?.textContent).toBe('来源');
    expect(host.querySelector('.mist-kv dt')?.textContent).toBe('标准');
    const statusBanner = host.querySelector('[data-test-banner]');
    expect(statusBanner?.textContent).toContain('标准');
    expect(statusBanner?.textContent).toContain('来源');

    const dlBtn = host.querySelector('button[aria-label]') as HTMLButtonElement;
    expect(dlBtn.getAttribute('aria-label')).toContain('标准.xlsx');
    await act(async () => {
      dlBtn.click();
      dlBtn.click();
    });
    expect(onDownload).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveDl();
      await Promise.resolve();
    });

    // 新增 EN 词条与分号空格回归校验
    expect(uiText('不接受的部分在收货记录上转为拒收并登记退回；接受的须先变更合同数量，结算以合同金额为上限。')).not.toMatch(/[\u4e00-\u9fff]/);
    expect(ui`下限 ${'50 pcs'}（已完工 ${30} · 已排出运 ${20}）`).not.toMatch(/[\u4e00-\u9fff]/);
    expect(ui`已采满 ${10}/${10} ${'pcs'}`).not.toMatch(/[\u4e00-\u9fff]/);
    expect(ui`；${'Overdue'}；理由：${'OK'}`).toBe('; Overdue; Reason: OK');
  });
});
