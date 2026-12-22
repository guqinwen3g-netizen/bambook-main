// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { organizationApi } from '../runtime/organization';
import {
  SetupChecklist,
  clearNoOpeningBalanceMemory,
  hasConfiguredBusinessDepartment,
  hasOpeningLedgerRecords,
  readNoOpeningBalanceConfirmed,
  setupItems,
  writeNoOpeningBalanceConfirmed,
} from './SetupChecklist';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('SetupChecklist permission filtering and department onboarding', () => {
  let host: HTMLDivElement | undefined;
  let root: Root | undefined;

  beforeEach(() => {
    localStorage.clear();
    clearNoOpeningBalanceMemory();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    host?.remove();
    host = undefined;
    localStorage.clear();
    clearNoOpeningBalanceMemory();
  });

  const emptyState = () => {
    const state = createMistState({ id: () => 'id', now: '2026-11-30T00:00:00Z', actorName: '张岚' }, 'empty');
    state.members = [{ id: 'admin-1', name: '张岚', role: '管理员' } as any];
    return state;
  };

  it('hides inaccessible business links from a pure company administrator and guides department setup', () => {
    const pureAdminViews = new Set(['cockpit', 'calendar', 'hr', 'settings', 'admin-panel']);
    const items = setupItems(emptyState(), undefined, view => pureAdminViews.has(view));
    const ids = items.map(i => i.id);
    expect(ids).toEqual(['profile', 'departments', 'accounts', 'groups']);
    expect(ids).not.toContain('mail');
    expect(ids).not.toContain('bank');
    expect(ids).not.toContain('opening');
  });

  it('includes mail, bank and opening-balance items when the administrator has business view access', () => {
    const items = setupItems(emptyState(), undefined, () => true);
    expect(items.map(i => i.id)).toEqual(['profile', 'departments', 'accounts', 'groups', 'mail', 'bank', 'opening']);
  });

  it('judges department setup from actual org departments instead of members > 1', () => {
    // 2 members but only root company node -> NOT done (no longer fooled by members > 1)
    const multiMember = emptyState();
    multiMember.members = [
      { id: 'admin-1', name: '张岚', role: '管理员' } as any,
      { id: 'fin-1', name: '李会计', role: '财务' } as any,
    ];
    const onlyRoot = setupItems(multiMember, { id: 'ws-1' }, () => true, {
      departments: [{ id: 'root', parentId: null, status: 'active', businessAttributes: [] }],
    });
    expect(onlyRoot.find(i => i.id === 'departments')?.done).toBe(false);

    // Without org data passed, members > 1 still does NOT falsely mark departments done
    const degraded = setupItems(multiMember, { id: 'ws-1' }, () => true);
    expect(degraded.find(i => i.id === 'departments')?.done).toBe(false);

    // Solo founder (1 member) with an active non-root business department configured -> DONE
    const soloWithDept = setupItems(emptyState(), { id: 'ws-1' }, () => true, {
      departments: [
        { id: 'root', parentId: null, status: 'active', businessAttributes: [] },
        { id: 'dept-garment', parentId: 'root', status: 'active', businessAttributes: ['garment_business'] },
      ],
    });
    expect(soloWithDept.find(i => i.id === 'departments')?.done).toBe(true);

    // Retired non-root department does NOT count
    expect(hasConfiguredBusinessDepartment([
      { id: 'root', parentId: null, status: 'active' },
      { id: 'dept-old', parentId: 'root', status: 'retired', businessAttributes: ['fabric_business'] },
    ])).toBe(false);

    // Non-root department from admin directory without businessAttributes field still counts as created
    expect(hasConfiguredBusinessDepartment([
      { id: 'root', parentId: null, status: 'active' },
      { id: 'dept-sales', parentId: 'root', status: 'active' },
    ])).toBe(true);

    // Non-root department carrying empty businessAttributes array is not yet configured
    expect(hasConfiguredBusinessDepartment([
      { id: 'root', parentId: null, status: 'active', businessAttributes: [] },
      { id: 'dept-unconfigured', parentId: 'root', status: 'active', businessAttributes: [] },
    ])).toBe(false);
  });

  it('clears the opening-balance item when no-historical-opening-balance is confirmed per user and workspace', () => {
    const state = emptyState();
    expect(setupItems(state, { id: 'ws-a' }, () => true, { userId: 'u-a' }).find(i => i.id === 'opening')?.done).toBe(false);

    writeNoOpeningBalanceConfirmed('ws-a', true, 'u-a');
    expect(readNoOpeningBalanceConfirmed('ws-a', 'u-a')).toBe(true);
    expect(readNoOpeningBalanceConfirmed('ws-b', 'u-a')).toBe(false);
    expect(readNoOpeningBalanceConfirmed('ws-a', 'u-b')).toBe(false);
    expect(readNoOpeningBalanceConfirmed('ws-a')).toBe(false);

    expect(setupItems(state, { id: 'ws-a' }, () => true, { userId: 'u-a' }).find(i => i.id === 'opening')?.done).toBe(true);
    expect(setupItems(state, { id: 'ws-b' }, () => true, { userId: 'u-a' }).find(i => i.id === 'opening')?.done).toBe(false);
    expect(setupItems(state, { id: 'ws-a' }, () => true, { userId: 'u-b' }).find(i => i.id === 'opening')?.done).toBe(false);
  });

  it('falls back to in-memory map when localStorage.setItem throws and clears memory on logout', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(writeNoOpeningBalanceConfirmed('ws-quota', true, 'u-a')).toBe(false);
    expect(localStorage.getItem('bambook.mist.no-opening-balance:u-a:ws-quota')).toBeNull();
    expect(readNoOpeningBalanceConfirmed('ws-quota', 'u-a')).toBe(true);
    expect(readNoOpeningBalanceConfirmed('ws-quota', 'u-b')).toBe(false);

    clearNoOpeningBalanceMemory();
    expect(readNoOpeningBalanceConfirmed('ws-quota', 'u-a')).toBe(false);
  });

  it('loads org departments and reacts live to no-opening-balance confirmation in rendered SetupChecklist', async () => {
    const state = emptyState();
    state.settings.companyProfile = { legalName: '雾织', englishName: '', address: '上海', englishAddress: '', phone: '', email: '', taxId: '', customsCode: '', bankName: '', bankAccount: '', swift: '', defaultCurrency: 'USD' };
    state.members = [{ id: 'a', name: '张岚' } as any, { id: 'b', name: '沈禾' } as any];
    state.memberGroups = [{ userId: 'a', groups: ['garment'] } as any];
    state.email = { ...state.email, accounts: [{ id: 'm1' } as any] };
    state.bankAccounts = [{ id: 'b1' } as any];

    vi.spyOn(organizationApi, 'personnel').mockResolvedValue({
      personnel: [],
      departments: [
        { id: 'root', name: '总公司', parentId: null, status: 'active', businessAttributes: [] },
        { id: 'd1', name: '成衣一部', parentId: 'root', status: 'active', businessAttributes: ['garment_business'] },
      ],
      jobs: [],
      positionNames: {},
    });

    const go = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MistRoot>
          <SetupChecklist state={state} workspace={{ id: 'ws-clean' }} userId="u-clean" canAdmin canAccessView={() => true} go={go} />
        </MistRoot>,
      );
    });
    await act(async () => { await Promise.resolve(); });

    // Only opening-balance remains (departments resolved from org API!)
    expect(host.textContent).toContain('开户清单 · 还剩 1 项');
    expect(host.textContent).toContain('导入期初应收与应付');
    expect(host.textContent).not.toContain('建立业务部门并配置业务属性');

    // Confirm no historical opening balance -> checklist disappears completely!
    await act(async () => {
      writeNoOpeningBalanceConfirmed('ws-clean', true, 'u-clean');
    });
    expect(host.textContent).toBe('');
  });

  it('routes member business group setup directly to settings access section and respects view ACL', async () => {
    const state = emptyState();
    const items = setupItems(state, { id: 'ws-groups' }, () => true);
    const groupsItem = items.find(i => i.id === 'groups');
    expect(groupsItem?.go).toEqual(['settings', undefined, { section: 'access' }]);

    // Without settings view access, both profile and groups are filtered out consistently.
    const withoutSettings = setupItems(state, { id: 'ws-groups' }, view => view !== 'settings');
    expect(withoutSettings.map(i => i.id)).not.toContain('groups');
    expect(withoutSettings.map(i => i.id)).not.toContain('profile');

    const go = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MistRoot>
          <SetupChecklist
            state={state}
            workspace={{ id: 'ws-groups' }}
            canAdmin
            canAccessView={() => true}
            go={go}
            departments={[{ id: 'root', parentId: null, status: 'active', businessAttributes: [] }]}
          />
        </MistRoot>,
      );
    });

    const groupButton = host.querySelector('button[aria-label*="设置成员业务分组"]') as HTMLButtonElement | null;
    expect(groupButton).toBeTruthy();
    await act(async () => {
      groupButton!.click();
    });
    expect(go).toHaveBeenCalledWith('settings', undefined, { section: 'access' });
  });

  it('W126: shares hasOpeningLedgerRecords with DataCenter so receipts or payable payments complete opening checklist item', () => {
    const base = emptyState();
    expect(hasOpeningLedgerRecords(null)).toBe(false);
    expect(hasOpeningLedgerRecords(base)).toBe(false);
    expect(setupItems(base, { id: 'ws-open' }, () => true).find(i => i.id === 'opening')?.done).toBe(false);

    const withReceipt = emptyState();
    withReceipt.receipts.push({ id: 'rc-1', code: 'RC-1', accountId: '' } as any);
    expect(hasOpeningLedgerRecords(withReceipt)).toBe(true);
    expect(setupItems(withReceipt, { id: 'ws-open' }, () => true).find(i => i.id === 'opening')?.done).toBe(true);

    const withSupplierPayment = emptyState();
    withSupplierPayment.payables = { bills: [], payments: [{ id: 'sp-1', code: 'SP-1' }], allocations: [] } as any;
    expect(hasOpeningLedgerRecords(withSupplierPayment)).toBe(true);
    expect(setupItems(withSupplierPayment, { id: 'ws-open' }, () => true).find(i => i.id === 'opening')?.done).toBe(true);
  });

  it('prefers server state.settings.onboarding flags over localStorage for noOpeningBalance and soloAdmin', () => {
    const state = emptyState();
    // Cross-device: localStorage empty, server says true -> done
    state.settings.onboarding = { noOpeningBalance: true, soloAdmin: true };
    const itemsServerTrue = setupItems(state, { id: 'ws-srv' }, () => true, { userId: 'u-srv' });
    expect(itemsServerTrue.find(i => i.id === 'opening')?.done).toBe(true);
    expect(itemsServerTrue.find(i => i.id === 'accounts')?.done).toBe(true);

    // Explicit server false overrides stale localStorage '1'
    writeNoOpeningBalanceConfirmed('ws-srv', true, 'u-srv');
    state.settings.onboarding = { noOpeningBalance: false, soloAdmin: false };
    const itemsServerFalse = setupItems(state, { id: 'ws-srv' }, () => true, { userId: 'u-srv' });
    expect(itemsServerFalse.find(i => i.id === 'opening')?.done).toBe(false);
    expect(itemsServerFalse.find(i => i.id === 'accounts')?.done).toBe(false);
  });

  it('persists noOpeningBalance and soloAdmin via settings.update with busy lock and error banner on failure', async () => {
    const state = emptyState();
    const go = vi.fn();
    let rejectRun: ((err: Error) => void) | undefined;
    let resolveRun: (() => void) | undefined;
    const run = vi.fn(() => new Promise<void>((res, rej) => { resolveRun = res; rejectRun = rej; }));

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MistRoot>
          <SetupChecklist
            state={state}
            workspace={{ id: 'ws-persist', revision: 7 }}
            userId="u-admin"
            canAdmin
            canAccessView={() => true}
            go={go}
            departments={[{ id: 'root', parentId: null, status: 'active', businessAttributes: [] }]}
            run={run}
          />
        </MistRoot>,
      );
    });

    const buttons = () => [...host!.querySelectorAll('button')];
    const soloBtn = buttons().find(b => b.textContent?.trim() === '暂仅本人使用')!;
    const noOpenBtn = buttons().find(b => b.textContent?.trim() === '无历史未结旧账')!;
    expect(soloBtn).toBeTruthy();
    expect(noOpenBtn).toBeTruthy();

    // First click triggers save and locks both buttons; double-click does not fire twice.
    await act(async () => {
      soloBtn.click();
      soloBtn.click();
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(
      { type: 'settings.update', payload: { onboarding: { soloAdmin: true } } },
      { expectedRevision: 7 },
    );
    expect(go).not.toHaveBeenCalled();
    expect(noOpenBtn.disabled).toBe(true);

    // Reject save -> error banner shown, NOT pretending saved.
    await act(async () => {
      rejectRun!(new Error('权限不足，无法保存'));
    });
    expect(host.textContent).toContain('保存未完成');
    expect(host.textContent).toContain('权限不足，无法保存');

    // Retry noOpeningBalance -> fails without writing localStorage
    await act(async () => {
      buttons().find(b => b.textContent?.trim() === '无历史未结旧账')!.click();
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith(
      { type: 'settings.update', payload: { onboarding: { noOpeningBalance: true } } },
      { expectedRevision: 7 },
    );
    await act(async () => {
      rejectRun!(new Error('网络中断'));
    });
    expect(readNoOpeningBalanceConfirmed('ws-persist', 'u-admin')).toBe(false);
    expect(host.textContent).toContain('网络中断');

    // Succeed -> clears error banner and mirrors localStorage
    await act(async () => {
      buttons().find(b => b.textContent?.trim() === '无历史未结旧账')!.click();
    });
    await act(async () => {
      resolveRun!();
    });
    expect(readNoOpeningBalanceConfirmed('ws-persist', 'u-admin')).toBe(true);
    expect(host.textContent).not.toContain('保存未完成');
  });

  it('hides solo button when multiple members exist and hides no-opening button when ledger scope is incomplete', async () => {
    const state = emptyState();
    state.members = [
      { id: 'a', name: '张岚' } as any,
      { id: 'b', name: '沈禾' } as any,
    ];
    const run = vi.fn().mockResolvedValue({});
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <MistRoot>
          <SetupChecklist
            state={state}
            workspace={{ id: 'ws-multi', access: { hidden: [{ key: 'payables' }] } }}
            userId="u-admin"
            canAdmin
            canAccessView={() => true}
            go={vi.fn()}
            departments={[{ id: 'root', parentId: null, status: 'active', businessAttributes: [] }]}
            run={run}
          />
        </MistRoot>,
      );
    });
    const labels = [...host.querySelectorAll('button')].map(b => b.textContent?.trim());
    expect(labels).not.toContain('暂仅本人使用');
    expect(labels).not.toContain('无历史未结旧账');
  });
});
