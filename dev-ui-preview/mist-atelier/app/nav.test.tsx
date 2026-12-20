// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { readMistRoute } from './nav';

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('readMistRoute (W179 URL aliases & prototype safety)', () => {
  it('defaults missing or blank view to cockpit', () => {
    window.history.replaceState(null, '', '/');
    expect(readMistRoute().view).toBe('cockpit');

    window.history.replaceState(null, '', '/?view=%20%20');
    expect(readMistRoute().view).toBe('cockpit');
  });

  it('normalizes AGENT_NAVIGATE_VIEW_ALIASES on direct URL open', () => {
    const cases: Array<[string, string]> = [
      ['documents', 'document-center'],
      ['document', 'document-center'],
      ['tools', 'business-tools'],
      ['home', 'cockpit'],
      ['cost-accounting', 'bom'],
      ['orders/create', 'orders/new'],
      ['development/create', 'development/new'],
      ['/documents/', 'document-center'],
      ['Orders/Create', 'orders/new'],
    ];
    for (const [raw, expected] of cases) {
      window.history.replaceState(null, '', `/?view=${encodeURIComponent(raw)}`);
      expect(readMistRoute().view, raw).toBe(expected);
    }
  });

  it('leaves legacy settings routes untouched to preserve platformOnly and personal section semantics', () => {
    for (const view of ['settings', 'system-settings', 'workspace-settings', 'admin-panel', 'account-settings']) {
      window.history.replaceState(null, '', `/?view=${view}&section=profile`);
      const route = readMistRoute();
      expect(route.view).toBe(view);
      expect(route.section).toBe('profile');
    }
  });

  it('extracts :section only when query section is absent and preserves id/detail', () => {
    window.history.replaceState(null, '', '/?view=documents:letterhead&id=DOC-1&detail=full');
    expect(readMistRoute()).toMatchObject({
      view: 'document-center',
      section: 'letterhead',
      id: 'DOC-1',
      detail: 'full',
    });

    window.history.replaceState(null, '', '/?view=documents:letterhead&section=packing&id=DOC-1');
    expect(readMistRoute()).toMatchObject({
      view: 'document-center',
      section: 'packing',
      id: 'DOC-1',
    });
  });

  it('matches saved history.state.mistRoute against both raw and normalized views', () => {
    const sourcePosition = { view: 'crm' as const, scope: 'all', customerId: 'c-1', tab: 'overview' };

    window.history.replaceState(
      { mistRoute: { view: 'document-center', section: 'letterhead', sourcePosition } },
      '',
      '/?view=documents:letterhead',
    );
    expect(readMistRoute()).toMatchObject({ view: 'document-center', section: 'letterhead', sourcePosition });

    window.history.replaceState(
      { mistRoute: { view: 'documents', section: 'letterhead', sourcePosition } },
      '',
      '/?view=documents:letterhead',
    );
    expect(readMistRoute()).toMatchObject({ view: 'document-center', section: 'letterhead', sourcePosition });

    window.history.replaceState(
      { mistRoute: { view: 'documents', section: 'packing', sourcePosition } },
      '',
      '/?view=documents:letterhead',
    );
    expect(readMistRoute().sourcePosition).toBeUndefined();
  });

  it('keeps prototype property names and invalid URLs as plain non-aliased strings', () => {
    const cases: Array<[string, string]> = [
      ['constructor', 'constructor'],
      ['__proto__', '__proto__'],
      ['toString', 'tostring'],
      ['valueOf', 'valueof'],
      ['hasOwnProperty', 'hasownproperty'],
      ['constructor/foo', 'constructor/foo'],
      ['https://evil.example', 'https://evil.example'],
    ];
    for (const [raw, expected] of cases) {
      window.history.replaceState(null, '', `/?view=${encodeURIComponent(raw)}`);
      const route = readMistRoute();
      expect(typeof route.view).toBe('string');
      expect(route.view).toBe(expected);
    }
  });
});
