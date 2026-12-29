// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { linkRecords } from '../runtime/xiaozhuRecords';
import { platformMoney } from './modules/platformShared';
import { PayingAccountField, AdvanceRequestDialog, BackfillDialog, PlanLinkDialog } from './FinancePayments';
import { BillLinkDialog, DeductionDialog, PrepaymentMoveDialog } from './FinanceCloseout';
import { OrderBreakdownEditor } from './OrderBreakdownEditor';
import { QuotationCostAdvisor } from './modules/QuotationCostAdvisor';
import { BusinessToolsPage } from './modules/BusinessToolsPage';

const mocks = vi.hoisted(() => ({
  recheck: vi.fn(),
  workspace: {
    state: null as any,
    workspace: { id: 'ws-ay1', revision: 1, name: 'Demo Co', ownerId: 'u-1', access: { role: 'owner' } },
    loading: false,
    saving: false,
    error: '',
    pending: null as any,
    pendingCreate: null as any,
    run: vi.fn(),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
    readFile: vi.fn(),
    fileUrl: vi.fn((f: any) => `/api/files/${f.id}`),
    refresh: vi.fn(),
    recover: vi.fn(),
  },
  session: {
    sessionKey: 'u-1:ws-ay1',
    user: { id: 'u-1', displayName: 'User One', roleIds: ['role-sales'], roles: ['sales'] },
    hasPermission: vi.fn(() => true),
    canAccessView: vi.fn(() => true),
  },
}));

vi.mock('../runtime/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime/auth')>();
  return {
    ...actual,
    requestMistAuthRecheck: mocks.recheck,
    useMistSession: () => mocks.session,
    useOptionalMistSession: () => mocks.session,
  };
});

vi.mock('../runtime/workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime/workspace')>();
  return {
    ...actual,
    useMistWorkspace: () => mocks.workspace,
  };
});

vi.mock('../nav', () => ({
  useNav: () => ({ go: vi.fn(), route: { view: 'tools' } }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const st = createMistState(
    {
      id: (() => { let n = 0; return () => `ay1-${++n}`; })(),
      now: '2026-10-15T08:00:00.000Z',
      actorId: 'u-1',
      actorName: 'User One',
      members: [{ id: 'u-1', name: 'User One', active: true, groups: ['fabric', 'garment'] }],
    },
    'empty',
  );
  st.bankAccounts = [
    { id: 'ba-1', code: 'BA-1', name: 'Main USD', bankName: 'Demo Bank', accountNo: '622200001234', currency: 'USD', openingBalance: 1000, openingDate: '2026-01-01', closed: false } as any,
  ];
  mocks.workspace.state = st;
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Wave AY1 frontend recovery, masking, dialog locks, PDF/AI timeouts, precision & markdown guards', () => {
  it('AY1-04: FinanceCloseout and FinancePayments dialogs + PayingAccountField disable all inputs when busy or disallowed', async () => {
    const st = mocks.workspace.state;
    st.fulfillment.purchases.push({
      id: 'po-1',
      code: 'PO-1',
      supplierId: 'sup-1',
      supplier: 'Factory',
      currency: 'USD',
      quantity: 100,
      unit: '米',
      price: 10,
      description: 'Fabric',
      state: 'approved',
    } as any);

    const common = {
      state: st,
      busy: true,
      allowed: true,
      failure: '',
      onClose: vi.fn(),
      execute: vi.fn(),
      onDone: vi.fn(),
    };

    const bill: any = {
      id: 'b-1',
      code: 'AP-1',
      invoiceNo: 'INV-1',
      supplierId: 'sup-1',
      supplier: 'Factory',
      currency: 'USD',
      amount: 100,
      open: 100,
      lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', amount: 100 }],
    };
    const settlement: any = { id: 'st-1', code: 'SET-1', purchaseId: 'po-1', purchaseCode: 'PO-1', supplier: 'Factory', currency: 'USD', net: 100, state: 'confirmed' };
    const plan: any = { id: 'pl-1', code: 'PL-1', stage: 'prepayment', purchaseId: 'po-1', purchaseCode: 'PO-1', currency: 'USD', available: 50 };
    const payment: any = { id: 'sp-1', code: 'PAY-1', supplierId: 'sup-1', supplier: 'Factory', currency: 'USD', amount: 50 };

    await act(async () => {
      root.render(
        <div>
          <PayingAccountField state={st} currency="USD" date="2026-10-15" value="" disabled onChange={vi.fn()} />
          <BillLinkDialog {...common} bill={bill} />
          <DeductionDialog {...common} bill={bill} />
          <PrepaymentMoveDialog {...common} kind="refund" purchaseId="po-1" />
          <AdvanceRequestDialog {...common} settlement={settlement} />
          <BackfillDialog {...common} plan={plan} />
          <PlanLinkDialog {...common} payment={payment} />
        </div>,
      );
    });

    const fieldsets = document.querySelectorAll('fieldset.mist-form-lock.mist-col');
    expect(fieldsets.length).toBe(6);
    for (const fsEl of fieldsets) {
      expect((fsEl as HTMLFieldSetElement).disabled).toBe(true);
    }
    const payingSelect = host.querySelector('select[aria-label="付款账户"]') as HTMLSelectElement | null;
    expect(payingSelect?.disabled).toBe(true);
  });

  it('AY1-08: platformMoney returns dash for non-finite numbers and BusinessToolsPage guards overflow to Infinity', async () => {
    expect(platformMoney(Number.NaN)).toBe('—');
    expect(platformMoney(Number.POSITIVE_INFINITY)).toBe('—');
    expect(platformMoney(Number.NEGATIVE_INFINITY)).toBe('—');
    expect(platformMoney(12.345, 2)).toBe('12.35');

    await act(async () => {
      root.render(<BusinessToolsPage />);
    });

    const input = host.querySelector('input[aria-label="原始长度"]') as HTMLInputElement;
    const toSelect = host.querySelector('select[aria-label="目标单位"]') as HTMLSelectElement;
    expect(input).toBeTruthy();
    expect(toSelect).toBeTruthy();

    await act(async () => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setVal.call(input, '1e308');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const setSel = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setSel.call(toSelect, 'cm');
      toSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(host.textContent).not.toContain('∞');
    expect(host.textContent).toContain('数值超出计算范围');
  });

  it('AY1-09: QuotationCostAdvisor sends X-Bambook-Locale, triggers 401 auth recheck, and times out stalled status probe', async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')), { once: true });
      });
    });

    const baseProps = {
      workspaceId: 'ws-ay1',
      revision: 1,
      sessionKey: 'u-1:ws-ay1',
      quotationId: 'q-1',
      lineId: 'l-1',
      currency: 'USD',
      permitted: true,
      hasSensitiveCost: true,
      hasSensitiveProfit: true,
      input: {
        cost: '10',
        costCurrency: 'USD',
        quoteCurrency: 'USD',
        exchangeRate: '1',
        method: 'margin_floor' as const,
        targetPercent: '20',
        strategyBasis: 'test',
        proposedPrice: '12.5',
      },
      onApplyAdvice: vi.fn(),
    };

    await act(async () => {
      root.render(<QuotationCostAdvisor {...baseProps} />);
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const firstHeaders = (fetchSpy.mock.calls[0][1]?.headers ?? {}) as Record<string, string>;
    expect(firstHeaders['X-Bambook-Locale']).toBeTruthy();

    // Advance past 15s status timeout -> shows timeout error rather than hanging forever
    await act(async () => {
      vi.advanceTimersByTime(15_500);
      await Promise.resolve();
    });
    expect(host.textContent).toContain('模型状态读取超时');

    // 401 response triggers requestMistAuthRecheck
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: '登录已过期' } }), { status: 401, headers: { 'Content-Type': 'application/json' } }),
    );
    await act(async () => {
      root.render(<QuotationCostAdvisor {...baseProps} sessionKey="u-1:ws-ay1:2" />);
      await Promise.resolve();
    });
    expect(mocks.recheck).toHaveBeenCalledTimes(1);
  });

  it('AY1-10: OrderBreakdownEditor ignores NaN, Infinity, and negative inputs in fabric width & weight', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <OrderBreakdownEditor
          lineIndex={0}
          unit="米"
          value={{ kind: 'fabric', width: 150, weight: 220, composition: '100% Cotton', rows: [{ color: 'White', quantity: 100 }] }}
          onChange={onChange}
        />,
      );
    });

    const widthInput = host.querySelector('input[aria-label*="门幅"]') as HTMLInputElement;
    const weightInput = host.querySelector('input[aria-label*="克重"]') as HTMLInputElement;
    expect(widthInput).toBeTruthy();
    expect(weightInput).toBeTruthy();

    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setVal.call(widthInput, '-15');
      widthInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ width: 150 }));

    await act(async () => {
      weightInput.type = 'text';
      setVal.call(weightInput, '1e309');
      weightInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ weight: 220 }));
  });

  it('AY1-12: linkRecords escapes brackets in matched record labels and skips tilde fenced code blocks', () => {
    const index = [
      { id: 'c-1', text: 'Acme [OEM] Co', view: 'crm' },
      { id: 'o-1', text: 'SO-26-001', view: 'orders/detail' },
    ];
    const input = [
      '客户 Acme [OEM] Co 下单 SO-26-001。',
      '~~~text',
      'SO-26-001 不应在波浪线代码块里被改写',
      '~~~',
      '代码块外 SO-26-001 恢复链接。',
    ].join('\n');

    const linked = linkRecords(input, index);
    expect(linked).toContain('[Acme \\[OEM\\] Co](bambook://r/0)');
    expect(linked).toContain('~~~text\nSO-26-001 不应在波浪线代码块里被改写\n~~~');
    expect(linked).toContain('代码块外 [SO-26-001](bambook://r/1) 恢复链接。');
  });

  it('AY1-05, AY1-02, AY1-06 & AY1-11: verifies build-single worktreeHash/single-chunk, OrderDetailPage masking, AdminAccounts catalog lock & EmailsPage template lock contracts', () => {
    const buildSingle = fs.readFileSync(path.resolve('dev-ui-preview/mist-atelier/app/build-single.mjs'), 'utf8');
    const viteCfg = fs.readFileSync(path.resolve('dev-ui-preview/mist-atelier/app/vite.config.ts'), 'utf8');
    expect(buildSingle).toContain('worktreeHash');
    expect(buildSingle).toContain("MIST_SINGLE_FILE: '1'");
    expect(buildSingle).toContain('entrySrc');
    expect(viteCfg).toContain('inlineDynamicImports: true');

    const orderDetail = fs.readFileSync(path.resolve('dev-ui-preview/mist-atelier/app/pages/OrderDetailPage.tsx'), 'utf8');
    expect(orderDetail).toContain("const hideTrialSensitive=!canViewProfit||!canReadFabricCost||Boolean(trial.profitMasked)||Boolean(trial.costMasked);");
    expect(orderDetail).toContain("typeof trial.refundRate!=='number'||typeof trial.exchangeRate!=='number'");
    expect(orderDetail).toContain("typeof trial.commissionRate!=='number'");

    const adminAccounts = fs.readFileSync(path.resolve('dev-ui-preview/mist-atelier/app/pages/modules/AdminAccounts.tsx'), 'utf8');
    expect(adminAccounts).toContain('disabled={busy || !catalog}');
    expect(adminAccounts).toContain("disabled={busy || (draft?.mode === 'create' && !catalog)}");

    const emailsPage = fs.readFileSync(path.resolve('dev-ui-preview/mist-atelier/app/pages/modules/EmailsPage.tsx'), 'utf8');
    expect(emailsPage).toContain('if (locked || savingDraft || isUploading) return;');
  });
});
