// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent, getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authMockHolder: { current: any } = {
  current: { isAuthenticated: false, isLoading: false, user: null },
};

vi.mock('../../../../services/authService', async importOriginal => {
  const orig = await importOriginal<typeof import('../../../../services/authService')>();
  return {
    ...orig,
    getAuthState: () => authMockHolder.current,
  };
});

import { Checkbox, MistRoot, ToastProvider, UploadZone } from '../../../../components/mist';
import { PayableDialogRecovery } from '../pages/PayableDialog';
import { SettlementSubmitDialog } from '../pages/FinanceSettlements';
import { costEvidenceRows } from '../pages/modules/CostEvidence';
import { buildPlatformReport } from '../pages/modules/DashboardPage';
import {
  beginBusinessRequest,
  listBusinessRequests,
  readBusinessRequest,
} from '../../../../services/businessRequestRecovery';
import { dashboardReadIdentity } from '../../../../services/dashboardTaskService';
import { financeContextIdentity } from '../../../../services/financeContextIdentity';
import { createEmailClientContext } from '../../../../services/emailClientContext';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { reviewedEnglish } from '../../../../services/locales/en-US-reviewed';

function emptyState() {
  let seq = 0;
  return createMistState(
    { id: () => `id-${++seq}`, now: '2026-10-15T08:00:00Z', actorName: '测试', actorId: 'u1' },
    'empty',
  );
}

describe('Wave X1 modal deadlock freedom, cross-tenant identity fences, Shanghai date accuracy, and UploadZone/Checkbox guards', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    localStorage.clear();
    sessionStorage.clear();
    authMockHolder.current = { isAuthenticated: false, isLoading: false, user: null };
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it('P0-1: SettlementSubmitDialog under PayableDialogRecovery allows recovery and closing when pending is active and not inFlight', async () => {
    const state = emptyState();
    const onClose = vi.fn();
    const recover = vi.fn();

    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <PayableDialogRecovery
              value={{
                pending: true,
                failure: '上一次操作结果待核对',
                busy: false,
                recover,
              }}
            >
              <SettlementSubmitDialog
                open
                state={state}
                busy={true}
                inFlight={false}
                canSettle
                failure=""
                onClose={onClose}
                execute={vi.fn()}
                onDone={vi.fn()}
              />
            </PayableDialogRecovery>
          </ToastProvider>
        </MistRoot>,
      );
    });

    const dlg = getByRole(document.body, 'dialog', { name: '提交结算' });
    const recoverBtn = getByRole(dlg, 'button', { name: '核对原操作结果' }) as HTMLButtonElement;
    const deferBtn = getByRole(dlg, 'button', { name: '稍后核对' }) as HTMLButtonElement;
    const closeBtn = getByRole(dlg, 'button', { name: '关闭' }) as HTMLButtonElement;

    expect(recoverBtn.disabled).toBe(false);
    expect(deferBtn.disabled).toBe(false);
    expect(closeBtn.disabled).toBe(false);
    expect(queryByRole(dlg, 'button', { name: '提交复核' })).toBeNull();

    await act(async () => { recoverBtn.click(); });
    expect(recover).toHaveBeenCalledTimes(1);

    await act(async () => { deferBtn.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('P1-2 & P1-6: CostEvidence preserves EUR pricing currency and Asia/Shanghai date; buildPlatformReport filters by Shanghai business date', () => {
    const state = emptyState();
    state.platform.pricing.push({
      id: 'price-eur-1',
      orderId: '',
      basis: '欧洲客户试算',
      currency: 'EUR',
      purchaseCostCny: 70,
      refundRate: 13,
      exchangeRate: 7.8,
      profitMargin: 20,
      commissionRate: 0,
      finalUnitPrice: 12.5,
      createdAt: '2026-10-01T16:30:00Z', // 2026-10-02 00:30 Asia/Shanghai
      actor: '业务员',
    } as any);

    const rows = costEvidenceRows(state);
    const eurRow = rows.find(r => r.id === 'pricing:price-eur-1');
    expect(eurRow).toBeTruthy();
    expect(eurRow?.currency).toBe('EUR');
    expect(eurRow?.code).toContain('2026-10-02');

    state.orders = [
      {
        id: 'ord-utc-boundary',
        code: 'SO-SH-01',
        type: 'garment',
        customerId: 'cust-1',
        customer: 'Demo Buyer',
        season: 'AW27',
        currency: 'EUR',
        amount: 500,
        due: '2026-12-01',
        state: '待审批',
        owner: '业务员',
        ownerId: 'u1',
        createdAt: '2026-10-01T16:30:00Z', // 2026-10-02 in Asia/Shanghai
      } as any,
    ];
    state.invoices = [];
    const oct1Only = buildPlatformReport(state, '2026-10-01', '2026-10-01');
    const oct2Only = buildPlatformReport(state, '2026-10-02', '2026-10-02');
    expect(oct1Only).toHaveLength(0);
    expect(oct2Only).toHaveLength(1);
    expect(oct2Only[0].currency).toBe('EUR');
    expect(oct2Only[0].amount).toBe(500);
  });

  it('P1-5: cross-tenant identity fences isolate Company A vs Company B for the same user under HttpOnly Cookie auth', () => {
    const baseUser = {
      id: 'user-same',
      displayName: 'Multi Co User',
      email: 'multi@example.test',
      roles: ['sales' as const],
      roleIds: ['sales'],
      permissions: ['orders:read', 'emails:read'],
      departmentIds: ['dept-1'],
      department: '业务一部',
    };

    authMockHolder.current = {
      isAuthenticated: true,
      isLoading: false,
      user: { ...baseUser, companyId: 'comp-a', platformCompany: undefined },
    };
    const recA = beginBusinessRequest('order:submit:1', { id: '1' }, 'https://saas.example.test/api');
    const dashA = dashboardReadIdentity();
    const finA = financeContextIdentity();
    const invalidated = vi.fn();
    const emailCtx = createEmailClientContext(() => 'inbox', invalidated);
    const emailKeyA = emailCtx.key();

    authMockHolder.current = {
      isAuthenticated: true,
      isLoading: false,
      user: { ...baseUser, companyId: 'comp-b', platformCompany: undefined },
    };
    expect(readBusinessRequest('order:submit:1', 'https://saas.example.test/api')).toBeNull();
    expect(listBusinessRequests('order:submit:', 'https://saas.example.test/api')).toEqual([]);
    const dashB = dashboardReadIdentity();
    const finB = financeContextIdentity();
    expect(dashB).not.toBe(dashA);
    expect(finB).not.toBe(finA);
    expect(emailCtx.currentIdentity()).toBe(false);
    emailCtx.take('list');
    expect(invalidated).toHaveBeenCalledTimes(1);
    expect(emailCtx.key()).not.toBe(emailKeyA);

    // Switching back to Company A restores Company A's pending recovery intent
    authMockHolder.current = {
      isAuthenticated: true,
      isLoading: false,
      user: { ...baseUser, companyId: 'comp-a', platformCompany: undefined },
    };
    expect(readBusinessRequest('order:submit:1', 'https://saas.example.test/api')).toEqual(recA);
    emailCtx.dispose();
  });

  it('P1-7 & P2-9: UploadZone onChange filters by accept, enforces multiple=false, ignores empty selection; Checkbox forwards aria-label', () => {
    const onFiles = vi.fn();
    const onCheck = vi.fn();
    act(() => {
      root.render(
        <MistRoot>
          <UploadZone accept=".pdf" multiple={false} onFiles={onFiles} />
          <Checkbox checked={false} aria-label="选择条目 A" preserveAriaLabel onChange={onCheck} />
        </MistRoot>,
      );
    });

    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    const badFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    const pdf1 = new File(['%PDF'], 'a.pdf', { type: 'application/pdf' });
    const pdf2 = new File(['%PDF'], 'b.pdf', { type: 'application/pdf' });

    // Empty selection does not invoke onFiles
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [] });
    fireEvent.change(fileInput);
    expect(onFiles).not.toHaveBeenCalled();

    // Disallowed extension is rejected with alert and does not invoke onFiles
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [badFile] });
    fireEvent.change(fileInput);
    expect(onFiles).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('此文件类型暂不支持');

    // Mixed valid + multiple files truncated to 1 when multiple=false
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [badFile, pdf1, pdf2] });
    fireEvent.change(fileInput);
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles).toHaveBeenCalledWith([pdf1]);

    // Checkbox forwards aria-label onto underlying checkbox input
    const cb = getByLabelText(host, '选择条目 A') as HTMLInputElement;
    expect(cb.type).toBe('checkbox');
    fireEvent.click(cb);
    expect(onCheck).toHaveBeenCalledWith(true);
  });

  it('includes all Wave X1 en-US reviewed locale entries', () => {
    const required = [
      '稍后核对',
      '币种不同，不自动换算',
      '未提出变更',
      '未选附件，人工登记依据',
      '未提出价格',
      '未额外说明',
      '未安排',
      '待提交',
      '抽检 {0}/{1}',
      '{0} 分/100 平方码',
      '批量（{0}）',
      '实际抽检数量（{0}）',
    ];
    for (const k of required) {
      expect(typeof reviewedEnglish[k], `missing en-US key: ${k}`).toBe('string');
      expect(reviewedEnglish[k].trim().length, `empty en-US key: ${k}`).toBeGreaterThan(0);
    }
  });
});
