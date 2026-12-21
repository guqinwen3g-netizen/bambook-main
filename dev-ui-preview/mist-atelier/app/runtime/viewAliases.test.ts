import { describe, expect, it } from 'vitest';
import { buildPages } from '../pageRegistry';
import {
  AGENT_NAVIGATE_VIEW_ALIASES,
  GUIDE_LEGACY_VIEW_ALIASES,
  VIEW_EQUIVALENCE_ALIASES,
  normalizeCompareViewPath,
  normalizeGuideAliasBase,
  resolveAgentNavigateTarget,
  resolveCanonicalViewAlias,
  splitViewAndSection,
} from './viewAliases';

const REGISTERED_ROUTES = new Set(Object.keys(buildPages(false)));

describe('viewAliases registry invariants', () => {
  it('maps every alias target to a valid registered canonical route with zero cycles or overlaps', () => {
    const navKeys = new Set(Object.keys(AGENT_NAVIGATE_VIEW_ALIASES));
    const legacyKeys = new Set(Object.keys(GUIDE_LEGACY_VIEW_ALIASES));
    const allKeys = new Set(Object.keys(VIEW_EQUIVALENCE_ALIASES));

    // No non-registered alias key may shadow a registered route.
    for (const key of navKeys) {
      expect(REGISTERED_ROUTES.has(key), `nav alias "${key}" shadows a registered route`).toBe(false);
    }

    // Legacy settings aliases must stay disjoint from nav aliases and point to registered routes.
    for (const key of legacyKeys) {
      expect(navKeys.has(key), `legacy alias "${key}" duplicates nav alias`).toBe(false);
      expect(REGISTERED_ROUTES.has(key), `legacy alias "${key}" should correspond to a registered legacy route`).toBe(true);
    }

    // Every target must be a real registered route and must not be an alias key (no cycles / chains).
    for (const [alias, target] of Object.entries(VIEW_EQUIVALENCE_ALIASES)) {
      expect(REGISTERED_ROUTES.has(target), `alias "${alias}" targets unregistered route "${target}"`).toBe(true);
      expect(allKeys.has(target), `alias "${alias}" -> "${target}" chains or cycles into another alias`).toBe(false);
    }
  });

  it('normalizes reversed aliases, cost-accounting, and module aliases consistently', () => {
    expect(resolveAgentNavigateTarget('home')).toEqual({ view: 'cockpit' });
    expect(resolveAgentNavigateTarget('documents')).toEqual({ view: 'document-center' });
    expect(resolveAgentNavigateTarget('document')).toEqual({ view: 'document-center' });
    expect(resolveAgentNavigateTarget('tools')).toEqual({ view: 'business-tools' });
    expect(resolveAgentNavigateTarget('cost-accounting')).toEqual({ view: 'bom' });
    expect(resolveAgentNavigateTarget('cost')).toEqual({ view: 'bom' });
    expect(resolveAgentNavigateTarget('costing')).toEqual({ view: 'bom' });

    expect(resolveCanonicalViewAlias('home')).toBe('cockpit');
    expect(resolveCanonicalViewAlias('documents')).toBe('document-center');
    expect(resolveCanonicalViewAlias('tools')).toBe('business-tools');
    expect(resolveCanonicalViewAlias('cost-accounting')).toBe('bom');
    expect(resolveCanonicalViewAlias('production')).toBe('production-board');
    expect(resolveCanonicalViewAlias('qc')).toBe('qc-workbench');
    expect(resolveCanonicalViewAlias('shipping-plans')).toBe('shipments');
    expect(resolveCanonicalViewAlias('fabric-costing')).toBe('pricing');
    expect(resolveCanonicalViewAlias('finance')).toBe('payment-vouchers');
    expect(resolveCanonicalViewAlias('customers')).toBe('crm');
    expect(resolveCanonicalViewAlias('warehouse')).toBe('inventory');
    expect(resolveCanonicalViewAlias('rebate')).toBe('customs');
    expect(resolveCanonicalViewAlias('lc')).toBe('customs');
    expect(resolveCanonicalViewAlias('mail')).toBe('emails');
    expect(resolveCanonicalViewAlias('organization')).toBe('hr');
    expect(resolveCanonicalViewAlias('order-create')).toBe('orders/new');
    expect(resolveCanonicalViewAlias('orders/create')).toBe('orders/new');
    expect(resolveCanonicalViewAlias('development/create')).toBe('development/new');

    // Equivalence helpers also collapse registered legacy settings routes.
    expect(normalizeCompareViewPath('settings:profile')).toBe('company-settings');
    expect(normalizeCompareViewPath('system-settings')).toBe('company-settings');
    expect(normalizeCompareViewPath('workspace-settings')).toBe('company-settings');
    expect(normalizeCompareViewPath('admin-panel:roles')).toBe('company-settings');
    expect(normalizeCompareViewPath('account-settings')).toBe('account');
    expect(normalizeGuideAliasBase('')).toBe('cockpit');
    expect(normalizeGuideAliasBase('home')).toBe('cockpit');
    expect(normalizeGuideAliasBase('documents')).toBe('document-center');
    expect(normalizeGuideAliasBase('tools')).toBe('business-tools');
    expect(normalizeGuideAliasBase('cost-accounting')).toBe('bom');
    expect(normalizeGuideAliasBase('settings')).toBe('company-settings');
  });

  it('preserves registered legacy settings routes during navigation so platform/section dispatch stays intact', () => {
    expect(resolveAgentNavigateTarget('settings')).toEqual({ view: 'settings' });
    expect(resolveAgentNavigateTarget('system-settings')).toEqual({ view: 'system-settings' });
    expect(resolveAgentNavigateTarget('workspace-settings')).toEqual({ view: 'workspace-settings' });
    expect(resolveAgentNavigateTarget('admin-panel:roles')).toEqual({ view: 'admin-panel', section: 'roles' });
    expect(resolveAgentNavigateTarget('account-settings:security')).toEqual({ view: 'account-settings', section: 'security' });
  });

  it('preserves foo/bar sub-routes and :section suffixes with case/whitespace/trailing-slash hygiene', () => {
    expect(splitViewAndSection('')).toBeNull();
    expect(splitViewAndSection('   ')).toBeNull();
    expect(splitViewAndSection(':plans')).toBeNull();
    expect(splitViewAndSection('///')).toBeNull();

    expect(resolveAgentNavigateTarget('  DOCUMENTS/archive/ : issued  ')).toEqual({
      view: 'document-center/archive',
      section: 'issued',
    });
    expect(resolveAgentNavigateTarget('ORDERS/CREATE/:step2')).toEqual({
      view: 'orders/new',
      section: 'step2',
    });
    expect(resolveAgentNavigateTarget('orders/ORD-100:lines')).toEqual({
      view: 'orders/ORD-100',
      section: 'lines',
    });
    expect(resolveAgentNavigateTarget('cost-accounting:orders')).toEqual({
      view: 'bom',
      section: 'orders',
    });
    expect(resolveCanonicalViewAlias('HOME:Today')).toBe('cockpit:Today');
    expect(resolveCanonicalViewAlias('tools/calc/:metric')).toBe('business-tools/calc:metric');

    expect(normalizeCompareViewPath('  DOCUMENTS/Archive/ : issued ')).toBe('document-center/archive');
    expect(normalizeCompareViewPath('ORDERS/CREATE/')).toBe('orders/new');
    expect(normalizeCompareViewPath('orders/detail:items')).toBe('orders/detail');
    expect(normalizeCompareViewPath(':plans')).toBe('');
  });

  it('guards against Object.prototype keys without crashing or leaking inherited properties', () => {
    const protoKeys = ['constructor', '__proto__', 'toString', 'valueOf', 'constructor/foo', '__proto__/bar'];
    for (const key of protoKeys) {
      const expectedLower = key.toLowerCase();
      expect(normalizeGuideAliasBase(key), `normalizeGuideAliasBase(${key})`).toBe(expectedLower);
      expect(normalizeCompareViewPath(key), `normalizeCompareViewPath(${key})`).toBe(expectedLower);
      const segments = key.split('/');
      const expectedNavView = [segments[0].toLowerCase(), ...segments.slice(1)].join('/');
      expect(resolveAgentNavigateTarget(key), `resolveAgentNavigateTarget(${key})`).toEqual({ view: expectedNavView });
    }
  });

  it('rejects protocol URLs, strips leading/trailing slashes, and strips :section in normalizeGuideAliasBase', () => {
    expect(splitViewAndSection('https://evil.com')).toBeNull();
    expect(splitViewAndSection('http://evil.com/orders')).toBeNull();
    expect(splitViewAndSection('javascript://comment')).toBeNull();
    expect(splitViewAndSection('///')).toBeNull();
    expect(resolveAgentNavigateTarget('https://evil.com')).toBeNull();
    expect(resolveAgentNavigateTarget('orders:https://evil.com')).toBeNull();
    expect(normalizeCompareViewPath('https://evil.com')).toBe('');
    expect(normalizeGuideAliasBase('https://evil.com')).toBe('cockpit');

    expect(splitViewAndSection('/home')).toEqual({ view: 'home' });
    expect(splitViewAndSection('//orders')).toEqual({ view: 'orders' });
    expect(resolveAgentNavigateTarget('/home')).toEqual({ view: 'cockpit' });
    expect(resolveAgentNavigateTarget('//orders')).toEqual({ view: 'orders' });
    expect(resolveAgentNavigateTarget('//documents/archive/')).toEqual({ view: 'document-center/archive' });
    expect(normalizeCompareViewPath('/DOCUMENTS/')).toBe('document-center');
    expect(normalizeGuideAliasBase('/home')).toBe('cockpit');

    expect(normalizeGuideAliasBase(':plans')).toBe('cockpit');
    expect(normalizeGuideAliasBase('orders/ORD-100:lines')).toBe('orders/ord-100');
  });

  it('Track B P1-6: resolves newly added high-frequency singular/domain aliases to canonical routes', () => {
    expect(resolveAgentNavigateTarget('order')).toEqual({ view: 'orders' });
    expect(resolveAgentNavigateTarget('approval')).toEqual({ view: 'approvals' });
    expect(resolveAgentNavigateTarget('notification')).toEqual({ view: 'notifications' });
    expect(resolveAgentNavigateTarget('campaign')).toEqual({ view: 'marketing' });
    expect(resolveAgentNavigateTarget('campaigns')).toEqual({ view: 'marketing' });
    expect(resolveAgentNavigateTarget('schedule')).toEqual({ view: 'calendar' });
    expect(resolveAgentNavigateTarget('processing-history')).toEqual({ view: 'mes' });
    expect(resolveAgentNavigateTarget('payables')).toEqual({ view: 'payment-vouchers' });
    expect(resolveAgentNavigateTarget('receipts')).toEqual({ view: 'payment-vouchers' });
    expect(resolveAgentNavigateTarget('payments')).toEqual({ view: 'payment-vouchers' });
    expect(resolveAgentNavigateTarget('company')).toEqual({ view: 'company-settings' });
    expect(resolveAgentNavigateTarget('overview')).toEqual({ view: 'dashboard' });
    expect(resolveAgentNavigateTarget('import')).toEqual({ view: 'data-center' });
  });

  it('W3-B: resolves all expanded singular/plural and domain aliases cleanly', () => {
    const cases: Array<[string, string]> = [
      ['customer', 'crm'],
      ['lead', 'marketing'],
      ['leads', 'marketing'],
      ['supplier', 'suppliers'],
      ['vendor', 'suppliers'],
      ['vendors', 'suppliers'],
      ['product', 'products'],
      ['sample', 'samples'],
      ['season', 'seasons'],
      ['show', 'seasons'],
      ['shows', 'seasons'],
      ['quote', 'quotations'],
      ['quotes', 'quotations'],
      ['quotation', 'quotations'],
      ['dev', 'development'],
      ['development-detail', 'development/detail'],
      ['dev-create', 'development/new'],
      ['purchase', 'procurement'],
      ['po', 'procurement'],
      ['shipment', 'shipments'],
      ['shipping', 'shipments'],
      ['stock', 'inventory'],
      ['invoice', 'invoices'],
      ['payment', 'payment-vouchers'],
      ['settlement', 'payment-vouchers'],
      ['settlements', 'payment-vouchers'],
      ['claim', 'claims'],
      ['risk', 'risks'],
      ['report', 'reports'],
      ['email', 'emails'],
      ['email-compose', 'emails'],
      ['inbox', 'emails'],
      ['lookbook', 'marketing'],
      ['lookbooks', 'marketing'],
      ['catalog', 'marketing'],
      ['company-profile', 'company-settings'],
      ['roles', 'company-settings'],
      ['seals', 'company-settings'],
      ['fabric-rolls', 'inventory'],
      ['data-import', 'data-center'],
      ['profile', 'account'],
    ];
    for (const [alias, expected] of cases) {
      expect(resolveAgentNavigateTarget(alias), alias).toEqual({ view: expected });
      expect(resolveCanonicalViewAlias(alias), alias).toBe(expected);
    }
  });
});
