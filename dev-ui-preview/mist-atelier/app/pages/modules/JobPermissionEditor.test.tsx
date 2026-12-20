// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { MistRoot } from '../../../../../components/mist';
import { PERMISSION_SCOPES } from '../../../../../lib/rolePermissionMatrix';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';
import { JobPermissionEditor, jobSummary } from './JobPermissionEditor';
it('tells administrators that label-only approval codes do not decide who approves', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    act(() => root.render(<MistRoot><JobPermissionEditor value={[]} onChange={() => {}} catalog={Object.keys(PERMISSION_SCOPES)} /></MistRoot>));
    const orders = host.querySelector('[data-approval-label-only="orders"]')?.textContent || '';
    expect(orders).toContain('该权限不控制审批人，审批人由审批规则决定');
    expect(host.querySelector('[data-approval-label-only="shipments"]')).not.toBeNull();
    expect(host.querySelector('[data-approval-label-only="procurement"]')).toBeNull();
  } finally { act(() => root.unmount()); host.remove(); }
});

it('W123-S12: translates jobSummary counts and department gate names without trailing-space dead keys', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const zhSummary = jobSummary(['procurement:read', 'procurement:write', 'procurement:approve', 'crm:read', 'orders:read']);
  expect(zhSummary).toContain('审批 1');
  expect(zhSummary).toContain('查看 2');

  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    await ensureEnglishCatalogue();
    act(() => setInterfaceLanguage('en-US'));
    const enSummary = jobSummary(['procurement:read', 'procurement:write', 'procurement:approve', 'crm:read', 'orders:read']);
    expect(enSummary).toContain('Approval 1');
    expect(enSummary).toContain('View 2');
    expect(enSummary).not.toContain('审批');
    expect(enSummary).not.toContain('查看');

    act(() => root.render(<MistRoot><JobPermissionEditor value={['orders:write', 'invoices:write']} onChange={() => {}} catalog={Object.keys(PERMISSION_SCOPES)} /></MistRoot>));
    const ordersSeg = host.querySelector('[aria-label="Orders permissions"]');
    expect(ordersSeg).not.toBeNull();
    expect(host.querySelector('[aria-label="订单 permissions"]')).toBeNull();
    expect(host.textContent).toContain('Requires department with "Finance"');
    expect(host.textContent).not.toContain('with "财务"');
  } finally {
    act(() => root.unmount());
    host.remove();
    act(() => setInterfaceLanguage('zh-CN'));
    localStorage.removeItem('bambook.device.locale');
  }
});
