// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DetailBody, DetailSurface, useTablePagination } from './pageKit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Snapshot = ReturnType<typeof useTablePagination>;

function mountHook(initial: { total: number; filterKey: string; pageSize?: number }, strict = false) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const snapshots: Snapshot[] = [];
  let latest!: Snapshot;

  function Harness(props: { total: number; filterKey: string; pageSize?: number }) {
    const result = useTablePagination(props.total, props.filterKey, props.pageSize);
    snapshots.push(result);
    latest = result;
    return <span data-page={result.page} data-pages={result.pages} data-start={result.start} data-end={result.end} />;
  }

  const render = (props: { total: number; filterKey: string; pageSize?: number }) => {
    const node = <Harness {...props} />;
    act(() => root.render(strict ? <React.StrictMode>{node}</React.StrictMode> : node));
  };

  render(initial);
  return {
    root,
    host,
    snapshots,
    latest: () => latest,
    render,
  };
}

let active: { root: Root; host: HTMLElement } | null = null;
beforeEach(() => { active = null; });
afterEach(() => {
  if (active) {
    act(() => active!.root.unmount());
    active.host.remove();
    active = null;
  }
});

describe('useTablePagination', () => {
  it('returns page 1 on the very first render when filterKey changes', () => {
    const mounted = mountHook({ total: 50, filterKey: 'k1', pageSize: 10 });
    active = mounted;
    act(() => mounted.latest().setPage(3));
    expect(mounted.latest()).toMatchObject({ page: 3, pages: 5, start: 20, end: 30 });

    mounted.snapshots.length = 0;
    mounted.render({ total: 50, filterKey: 'k2', pageSize: 10 });
    expect(mounted.snapshots[0]).toMatchObject({ page: 1, pages: 5, start: 0, end: 10 });
    expect(mounted.latest()).toMatchObject({ page: 1, pages: 5, start: 0, end: 10 });
  });

  it('clamps internal page state when total shrinks and keeps it when total grows back', () => {
    const mounted = mountHook({ total: 30, filterKey: 'k1', pageSize: 10 });
    active = mounted;
    act(() => mounted.latest().setPage(3));
    expect(mounted.latest().page).toBe(3);

    mounted.render({ total: 15, filterKey: 'k1', pageSize: 10 });
    expect(mounted.latest()).toMatchObject({ page: 2, pages: 2, start: 10, end: 20 });

    mounted.render({ total: 30, filterKey: 'k1', pageSize: 10 });
    expect(mounted.latest()).toMatchObject({ page: 2, pages: 3, start: 10, end: 20 });
  });

  it('clamps out-of-range page numbers below 1 back to 1', () => {
    const mounted = mountHook({ total: 30, filterKey: 'k1', pageSize: 10 });
    active = mounted;
    act(() => mounted.latest().setPage(0));
    expect(mounted.latest()).toMatchObject({ page: 1, pages: 3, start: 0, end: 10 });
  });

  it('is idempotent under React.StrictMode double rendering', () => {
    const mounted = mountHook({ total: 50, filterKey: 'k1', pageSize: 10 }, true);
    active = mounted;
    act(() => mounted.latest().setPage(4));
    expect(mounted.latest()).toMatchObject({ page: 4, pages: 5, start: 30, end: 40 });

    mounted.snapshots.length = 0;
    mounted.render({ total: 25, filterKey: 'k2', pageSize: 10 });
    expect(mounted.snapshots.every(s => s.page === 1)).toBe(true);
    expect(mounted.latest()).toMatchObject({ page: 1, pages: 3, start: 0, end: 10 });

    mounted.render({ total: 50, filterKey: 'k2', pageSize: 10 });
    expect(mounted.latest()).toMatchObject({ page: 1, pages: 5, start: 0, end: 10 });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'falls back to default pageSize 20 when pageSize is %s',
    badSize => {
      const mounted = mountHook({ total: 45, filterKey: 'k', pageSize: badSize });
      active = mounted;
      expect(mounted.latest()).toMatchObject({ page: 1, pages: 3, start: 0, end: 20 });
      expect(Number.isFinite(mounted.latest().pages)).toBe(true);
      expect(Number.isFinite(mounted.latest().start)).toBe(true);
      expect(Number.isFinite(mounted.latest().end)).toBe(true);
    },
  );

  it('floors fractional pageSize and sanitizes negative/NaN/infinite totals', () => {
    const fractional = mountHook({ total: 5, filterKey: 'k', pageSize: 2.9 });
    active = fractional;
    expect(fractional.latest()).toMatchObject({ page: 1, pages: 3, start: 0, end: 2 });
    act(() => fractional.root.unmount());
    fractional.host.remove();
    active = null;

    for (const badTotal of [-5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const mounted = mountHook({ total: badTotal, filterKey: 'k', pageSize: 10 });
      active = mounted;
      expect(mounted.latest()).toMatchObject({ page: 1, pages: 1, start: 0, end: 10 });
      act(() => mounted.root.unmount());
      mounted.host.remove();
      active = null;
    }
  });
});

describe('DetailBody bottom clearance', () => {
  it.each(['card', 'drawer'] as const)('applies default 84px paddingBottom and 96px scrollMarginBottom on %s surface', surface => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    active = { root, host };
    act(() => root.render(
      <DetailSurface.Provider value={surface}>
        <DetailBody data-testid="body" heading={<h2>Title</h2>}><span>Content</span></DetailBody>
      </DetailSurface.Provider>,
    ));
    const el = host.querySelector('[data-testid="body"]') as HTMLElement;
    expect(el.className).toBe(surface === 'drawer' ? 'mist-col' : 'mist-preview-b');
    expect(el.style.paddingBottom).toBe('84px');
    expect(el.style.scrollMarginBottom).toBe('96px');
  });

  it('merges caller style so explicit overrides win while unspecified defaults stay intact', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    active = { root, host };
    act(() => root.render(
      <>
        <DetailBody data-testid="partial" style={{ paddingBottom: 24, marginTop: 8 }}><span>A</span></DetailBody>
        <DetailBody data-testid="override-all" style={{ paddingBottom: 0, scrollMarginBottom: 16 }}><span>B</span></DetailBody>
      </>,
    ));
    const partial = host.querySelector('[data-testid="partial"]') as HTMLElement;
    expect(partial.style.paddingBottom).toBe('24px');
    expect(partial.style.scrollMarginBottom).toBe('96px');
    expect(partial.style.marginTop).toBe('8px');

    const overrideAll = host.querySelector('[data-testid="override-all"]') as HTMLElement;
    expect(overrideAll.style.paddingBottom).toBe('0px');
    expect(overrideAll.style.scrollMarginBottom).toBe('16px');
  });
});
