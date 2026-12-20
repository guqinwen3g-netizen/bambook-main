import { describe, expect, it } from 'vitest';
import { View } from '../types';
import { COMPANY_HOME_VIEW, isDevelopingCompanyView, normalizeCompanyView } from './companyDelivery';
import { isAuthenticatedPublicView, getViewPermission } from './modulePermissions';
import { BAMBOOK_MODULES, getPrimaryNavigationModules } from '../components/moduleRegistry';
import { rankSearchRecords, workspaceSearchRecords } from '../dev-ui-preview/mist-atelier/app/runtime/search';
import { createMistState, type MistContext } from '../server/src/shared/mistWorkspace';

describe('User-approved company V1 delivery entries', () => {
  it.each([undefined, null, '', 'unknown', View.Dashboard, View.UiLab, View.Emails])('migrates retired or invalid saved entry %s to the company personal home', view => {
    expect(normalizeCompanyView(view)).toBe(View.Cockpit);
  });
  it('retains every required business destination and the three explicit placeholders', () => {
    for (const view of Object.values(View).filter(view => view !== View.Dashboard && view !== View.UiLab && view !== View.Emails)) expect(normalizeCompanyView(view)).toBe(view);
    expect(COMPANY_HOME_VIEW).toBe(View.Cockpit);
    expect(BAMBOOK_MODULES).toHaveLength(35);
  });
  it('makes home accessible to every authenticated account without granting the financial cockpit permission', () => {
    expect(isAuthenticatedPublicView(COMPANY_HOME_VIEW)).toBe(true);
    expect(getViewPermission(COMPANY_HOME_VIEW)).toBeUndefined();
    expect(getViewPermission(View.Invoices)).toBe('invoices:read');
  });
  it('keeps current MVP personal overview entries and reports in platform', () => {
    const modules = getPrimaryNavigationModules({ isAdmin: true, canAccessView: () => true });
    expect(getPrimaryNavigationModules({ isAdmin: false, canAccessView: view => view !== View.Emails }).some(module => module.view === View.Emails)).toBe(false);
    expect(modules.some(module => module.view === View.Dashboard)).toBe(false);
    expect(modules.find(module => module.view === COMPANY_HOME_VIEW)?.productLabel).toBe('我的工作');
    expect(modules.filter(module => module.nav.group === 'overview').map(module => module.view)).toEqual([View.Cockpit, View.Calendar, View.Emails]);
    expect(modules.find(module => module.view === View.Reports)?.nav.group).toBe('platform');
  });
  it('marks precisely the two requested development entries, with an actual pure placeholder', () => {
    for (const view of Object.values(View)) expect(isDevelopingCompanyView(view)).toBe(view === View.Assistant || view === View.DataCenter);
    const assistant = BAMBOOK_MODULES.find(module => module.view === View.Assistant)!;
    expect(assistant.productLabel).toBe('小竹');
    expect(assistant.entry.current).toBe('components/PlaceholderModule.tsx');
    const dataCenter = BAMBOOK_MODULES.find(module => module.view === View.DataCenter)!;
    expect(dataCenter.productLabel).toContain('开发中');
    expect(dataCenter.entry.current).toBe('components/PlaceholderModule.tsx');
  });
  it('keeps DataCenter knowledge and current MVP mail record search sealed', () => {
    let seq = 0;
    const context = { id: () => `cd-${++seq}`, now: '2026-10-15T00:00:00Z', actorName: 'A', actorId: 'a' } as unknown as MistContext;
    const state = createMistState(context, 'empty');
    state.orders = [{ id: 'original-order', code: 'MATCH PO', customerId: 'c1', customer: 'Customer', season: 'AW26', owner: 'A' } as any];
    (state as any).knowledge = [{ id: 'old-knowledge', title: 'MATCH record', content: 'MATCH', category: 'Policy' }];
    state.email = { ...state.email, messages: [{ id: 'deferred-mail', subject: 'MATCH mail', body: 'MATCH sender', from: { name: 'MATCH', address: 'match@example.invalid' } } as any] };
    const hits = rankSearchRecords(workspaceSearchRecords(state, () => true), 'MATCH');
    expect(hits.map(hit => hit.group)).toEqual(['订单']);
    expect(hits[0]).toMatchObject({ id: 'original-order', view: 'orders/detail', label: 'MATCH PO' });
    expect(workspaceSearchRecords(state, () => false)).toEqual([]);
  });
});
