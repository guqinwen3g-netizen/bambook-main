// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataTable, Donut, MistRoot, sortTableRows, Sparkline, type DataTableSort } from '.';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('opens a row from the row itself but leaves in-row controls to their own handlers', () => {
  const open = vi.fn(), act1 = vi.fn();
  act(() => root.render(<MistRoot><DataTable ariaLabel="rows" rows={[{ id: 'a' }]} rowKey={r => r.id} onRowClick={open}
    columns={[{ key: 'id', header: 'ID', render: r => <span data-cell>{r.id}</span> }, { key: 'act', header: '', render: () => <button type="button" onClick={act1}>Act</button> }]} /></MistRoot>));
  const row = host.querySelector('[role="row"][data-clickable]') as HTMLElement;
  act(() => (host.querySelector('[data-cell]') as HTMLElement).click());
  expect(open).toHaveBeenCalledTimes(1);
  act(() => (host.querySelector('button') as HTMLElement).click());
  expect(act1).toHaveBeenCalledTimes(1); expect(open).toHaveBeenCalledTimes(1);
  act(() => { (host.querySelector('button') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(open).toHaveBeenCalledTimes(1);
  act(() => { row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(open).toHaveBeenCalledTimes(2);
});

it('exposes standard aria-sort state on sortable column headers and avoids observer thrash on unrelated parent renders', () => {
  let observed = 0, disconnected = 0;
  const OriginalRO = globalThis.ResizeObserver;
  class MockRO {
    observe() { observed++; }
    disconnect() { disconnected++; }
    unobserve() {}
  }
  (globalThis as any).ResizeObserver = MockRO;
  try {
    function Harness() {
      const [tick, setTick] = React.useState(0);
      return (
        <MistRoot>
          <button type="button" data-rerender onClick={() => setTick(t => t + 1)}>tick {tick}</button>
          <DataTable
            ariaLabel="orders"
            rows={[{ id: 'b', amount: 20 }, { id: 'a', amount: 10 }]}
            rowKey={r => r.id}
            columns={[
              { key: 'id', header: 'Code', render: r => r.id, sortValue: r => r.id },
              { key: 'amount', header: 'Amount', render: r => r.amount },
            ]}
          />
        </MistRoot>
      );
    }
    act(() => root.render(<Harness />));
    const headers = host.querySelectorAll<HTMLElement>('[role="columnheader"]');
    expect(headers[0].getAttribute('aria-sort')).toBe('none');
    expect(headers[1].getAttribute('aria-sort')).toBeNull();
    act(() => headers[0].click());
    expect(headers[0].getAttribute('aria-sort')).toBe('ascending');
    act(() => headers[0].click());
    expect(headers[0].getAttribute('aria-sort')).toBe('descending');
    act(() => headers[0].click());
    expect(headers[0].getAttribute('aria-sort')).toBe('none');

    const beforeObserve = observed, beforeDisconnect = disconnected;
    act(() => (host.querySelector('[data-rerender]') as HTMLButtonElement).click());
    act(() => (host.querySelector('[data-rerender]') as HTMLButtonElement).click());
    expect(observed).toBe(beforeObserve);
    expect(disconnected).toBe(beforeDisconnect);
  } finally {
    (globalThis as any).ResizeObserver = OriginalRO;
  }
});

it('activates clickable row on Space with preventDefault, without intercepting Space inside inner input/button/textarea', () => {
  const open = vi.fn();
  act(() =>
    root.render(
      <MistRoot>
        <DataTable
          ariaLabel="interactive"
          rows={[{ id: 'r1' }]}
          rowKey={r => r.id}
          onRowClick={open}
          columns={[
            {
              key: 'controls',
              header: 'Controls',
              render: () => (
                <div>
                  <input aria-label="name" />
                  <textarea aria-label="memo" />
                  <button type="button">Inline</button>
                </div>
              ),
            },
          ]}
        />
      </MistRoot>,
    ),
  );

  const row = host.querySelector('[role="row"][data-clickable]') as HTMLElement;
  for (const el of [
    host.querySelector('input') as HTMLElement,
    host.querySelector('textarea') as HTMLElement,
    host.querySelector('button') as HTMLElement,
  ]) {
    const evt = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    act(() => { el.dispatchEvent(evt); });
    expect(evt.defaultPrevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
  }

  const rowSpace = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
  act(() => { row.dispatchEvent(rowSpace); });
  expect(rowSpace.defaultPrevented).toBe(true);
  expect(open).toHaveBeenCalledTimes(1);
});

it('sorts strings naturally with zh-Hans-CN numeric collation and clears stale sort when columns change', () => {
  const rows = [
    { id: '1', code: 'ORD-10', name: '森马' },
    { id: '2', code: 'ORD-2', name: '安踏' },
    { id: '3', code: 'ORD-1', name: '波司登' },
  ];
  const fullCols = [
    { key: 'code', header: '编号', render: (r: typeof rows[number]) => r.code, sortValue: (r: typeof rows[number]) => r.code },
    { key: 'name', header: '客户', render: (r: typeof rows[number]) => r.name, sortValue: (r: typeof rows[number]) => r.name },
  ];
  const reducedCols = [
    { key: 'name', header: '客户', render: (r: typeof rows[number]) => r.name, sortValue: (r: typeof rows[number]) => r.name },
  ];

  function Harness({ compact }: { compact: boolean }) {
    return (
      <MistRoot>
        <DataTable ariaLabel="natural-sort" rows={rows} rowKey={r => r.id} columns={compact ? reducedCols : fullCols} />
      </MistRoot>
    );
  }

  act(() => root.render(<Harness compact={false} />));
  const codeHeader = host.querySelectorAll<HTMLElement>('[role="columnheader"]')[0];
  act(() => codeHeader.click());
  const firstColValues = () =>
    Array.from(host.querySelectorAll<HTMLElement>('[role="row"]:not(.mist-thead)')).map(
      row => row.querySelectorAll('[role="cell"]')[0]?.textContent,
    );
  expect(firstColValues()).toEqual(['ORD-1', 'ORD-2', 'ORD-10']);

  // Natural zh-Hans-CN sorting on Chinese column
  const nameHeader = host.querySelectorAll<HTMLElement>('[role="columnheader"]')[1];
  act(() => nameHeader.click());
  const expectedZh = ['安踏', '波司登', '森马'].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));
  const secondColValues = () =>
    Array.from(host.querySelectorAll<HTMLElement>('[role="row"]:not(.mist-thead)')).map(
      row => row.querySelectorAll('[role="cell"]')[1]?.textContent,
    );
  expect(secondColValues()).toEqual(expectedZh);

  // Switch back to sorting by 'code', then remove 'code' column -> sort resets cleanly
  act(() => codeHeader.click());
  expect(codeHeader.getAttribute('aria-sort')).toBe('ascending');
  act(() => root.render(<Harness compact={true} />));
  const remainingHeader = host.querySelectorAll<HTMLElement>('[role="columnheader"]')[0];
  expect(remainingHeader.getAttribute('aria-sort')).toBe('none');
  expect(firstColValues()).toEqual(['森马', '安踏', '波司登']);
});

it('W66 P2-19: clamps negative Donut values and filters non-finite Sparkline points', () => {
  act(() =>
    root.render(
      <MistRoot>
        <Donut
          centerLabel="完成"
          slices={[
            { label: '正常', value: 40, color: 'var(--mist-ok)' },
            { label: '负数', value: -10, color: 'var(--mist-bad)' },
          ]}
        />
        <Sparkline points={[10, Number.NaN, 20, Number.POSITIVE_INFINITY, 30]} />
      </MistRoot>,
    ),
  );
  const arcs = Array.from(host.querySelectorAll<SVGCircleElement>('.mist-donut circle[stroke-dasharray]'));
  expect(arcs).toHaveLength(2);
  for (const arc of arcs) {
    const dash = arc.getAttribute('stroke-dasharray') ?? '';
    expect(dash).not.toMatch(/-/);
    expect(dash).not.toMatch(/NaN/);
  }
  const sparkPaths = Array.from(host.querySelectorAll<SVGPathElement>('.mist-spark path'));
  expect(sparkPaths.length).toBeGreaterThan(0);
  for (const p of sparkPaths) {
    const d = p.getAttribute('d') ?? '';
    expect(d).not.toMatch(/NaN|Infinity/);
  }

  act(() => root.render(<MistRoot><Sparkline points={[Number.NaN, 1, Number.NEGATIVE_INFINITY]} /></MistRoot>));
  expect(host.querySelector('.mist-spark')).toBeNull();
});

it('W76 P1-5: uses data-selected instead of aria-selected, wraps loading and empty rows with role="cell", and keeps non-finite/null sort values at the bottom', () => {
  const rows: Array<{ id: string; score: number | null | undefined }> = [
    { id: 'nan', score: Number.NaN },
    { id: 'b', score: 20 },
    { id: 'inf', score: Number.POSITIVE_INFINITY },
    { id: 'nil', score: null },
    { id: 'a', score: 10 },
    { id: 'undef', score: undefined },
  ];
  const columns = [
    { key: 'id', header: '编号', render: (r: typeof rows[number]) => r.id },
    { key: 'score', header: '分值', render: (r: typeof rows[number]) => String(r.score ?? '—'), sortValue: (r: typeof rows[number]) => r.score },
  ];

  act(() => root.render(<MistRoot><DataTable ariaLabel="scores" rows={rows} rowKey={r => r.id} selectedKey="b" columns={columns} /></MistRoot>));
  const dataRows = Array.from(host.querySelectorAll<HTMLElement>('.mist-tr'));
  expect(dataRows.every(r => r.getAttribute('aria-selected') === null)).toBe(true);
  expect(host.querySelector('.mist-tr[data-selected="true"]')?.textContent).toContain('b');

  const sortHeader = host.querySelectorAll<HTMLElement>('[role="columnheader"]')[1];
  const ids = () => Array.from(host.querySelectorAll<HTMLElement>('.mist-tr')).map(r => r.querySelector('[role="cell"]')?.textContent);
  act(() => sortHeader.click());
  expect(ids()).toEqual(['a', 'b', 'nan', 'inf', 'nil', 'undef']);
  act(() => sortHeader.click());
  expect(ids()).toEqual(['b', 'a', 'nan', 'inf', 'nil', 'undef']);

  // Mobile sort selector & direction button stay in sync outside role="table"
  const sortGroup = host.querySelector('.mist-table-sort');
  expect(sortGroup).not.toBeNull();
  expect(host.querySelector('[role="table"] .mist-table-sort')).toBeNull();
  const sortSelect = host.querySelector<HTMLSelectElement>('.mist-table-sort-select')!;
  act(() => { sortSelect.value = ''; sortSelect.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(ids()[0]).toBe('nan');
  act(() => { sortSelect.value = 'score'; sortSelect.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(ids()).toEqual(['a', 'b', 'nan', 'inf', 'nil', 'undef']);
  const dirBtn = host.querySelector<HTMLButtonElement>('.mist-table-sort-dir')!;
  act(() => dirBtn.click());
  expect(ids()).toEqual(['b', 'a', 'nan', 'inf', 'nil', 'undef']);

  // Loading rows have role="cell" children
  act(() => root.render(<MistRoot><DataTable ariaLabel="scores" loading rows={rows} rowKey={r => r.id} columns={columns} /></MistRoot>));
  const skelRows = Array.from(host.querySelectorAll('[role="table"] .mist-tr[role="row"]'));
  expect(skelRows).toHaveLength(4);
  for (const r of skelRows) expect(r.querySelectorAll('[role="cell"]')).toHaveLength(2);

  // Empty state is wrapped in role="row" > role="cell"
  act(() => root.render(<MistRoot><DataTable ariaLabel="scores" rows={[]} rowKey={r => r.id} columns={columns} /></MistRoot>));
  const emptyRow = host.querySelector('[role="table"] .mist-tr-empty[role="row"]');
  expect(emptyRow?.querySelector('[role="cell"]')?.textContent).toContain('暂无数据');
});

it('W76 P1-4: stacks >=3 visible columns on <=760px viewport and recomputes fit() when content changes at identical width', () => {
  const originalMatchMedia = window.matchMedia;
  const originalRO = globalThis.ResizeObserver;
  let mobile = true;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('760px') ? mobile : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as typeof window.matchMedia;
  class MockRO {
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  (globalThis as any).ResizeObserver = MockRO;
  const clientWidthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 358 });
  try {
    const cols = [
      { key: 'a', header: '编号', render: (r: { id: string; text: string }) => r.id },
      { key: 'b', header: '内容', render: (r: { id: string; text: string }) => r.text },
      { key: 'c', header: '状态', render: () => '正常' },
    ];
    act(() => root.render(<MistRoot><DataTable ariaLabel="mobile-stack" rows={[{ id: '1', text: '短' }]} rowKey={r => r.id} columns={cols} /></MistRoot>));
    const table = host.querySelector<HTMLElement>('.mist-table')!;
    expect(table.dataset.fit).toBe('stack');

    // Switch to desktop and test content-change refit at identical clientWidth
    mobile = false;
    act(() => root.render(<MistRoot><DataTable ariaLabel="mobile-stack" rows={[{ id: '1', text: '短内容' }]} rowKey={r => r.id} columns={cols} /></MistRoot>));
    expect(table.dataset.fit).toBe('full');
  } finally {
    window.matchMedia = originalMatchMedia;
    (globalThis as any).ResizeObserver = originalRO;
    if (clientWidthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidthDesc);
    else delete (HTMLElement.prototype as any).clientWidth;
  }
});

it('W76 P1-14: renders em dash for non-finite Donut legend values', () => {
  act(() =>
    root.render(
      <MistRoot>
        <Donut
          centerLabel="完成"
          slices={[
            { label: '异常', value: Number.NaN, color: 'var(--mist-bad)' },
            { label: '无穷', value: Number.POSITIVE_INFINITY, color: 'var(--mist-warn)' },
            { label: '正常', value: 25, color: 'var(--mist-ok)' },
          ]}
        />
      </MistRoot>,
    ),
  );
  const values = Array.from(host.querySelectorAll('.mist-legend b')).map(b => b.textContent);
  expect(values).toEqual(['—', '—', '25']);
});

it('W76 P0-1/P1-4/P1-15: verifies mobile toast-region dodge selectors, mobile grid override removal, and accessible contrast tokens', () => {
  const patternsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/patterns.css'), 'utf8');
  const tokensCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/tokens.css'), 'utf8');

  expect(patternsCss).toContain('> .mist-toast-region > .mist-toast');
  expect(patternsCss).not.toMatch(/not\(:has\(> \.mist-dialog, > \.mist-drawer\)\)\s*>\s*\.mist-toast\s*\{/);
  expect(patternsCss).not.toContain('grid-template-columns: minmax(0, 1fr) auto !important;');
  expect(patternsCss).toContain('.mist-tr[data-selected="true"]');
  expect(patternsCss).not.toContain('.mist-tr[aria-selected="true"]');
  expect(patternsCss).toMatch(/\.mist-xz-time\s*\{[^}]*color:\s*var\(--mist-ink-3\)/);
  expect(patternsCss).toMatch(/\.mist-ai-cursor-tag\s*\{[^}]*var\(--mist-ai-ink\)/);
  expect(tokensCss).toContain('--mist-ink-3: rgba(14,26,33,.64);');
});

it('W78 S4: recomputes stack mode when fixed-width container crosses 760px and skips synchronous textContent reads on unrelated parent re-renders', () => {
  const originalMatchMedia = window.matchMedia;
  const originalRO = globalThis.ResizeObserver;
  const mediaListeners = new Set<() => void>();
  let mobile = false;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('760px') ? mobile : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: (_event: string, listener: () => void) => {
      if (query.includes('760px')) mediaListeners.add(listener);
    },
    removeEventListener: (_event: string, listener: () => void) => {
      if (query.includes('760px')) mediaListeners.delete(listener);
    },
    dispatchEvent: vi.fn(),
  })) as typeof window.matchMedia;
  class MockRO {
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  (globalThis as any).ResizeObserver = MockRO;
  const clientWidthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 500 });
  const textContentDesc = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
  let textContentReads = 0;
  const staticRows = [{ id: '1', label: '面料A' }];
  const staticCols = [
    { key: 'a', header: '编号', render: (r: { id: string; label: string }) => r.id },
    { key: 'b', header: '名称', render: (r: { id: string; label: string }) => r.label },
    { key: 'c', header: '状态', render: () => '正常' },
  ];
  function Parent({ tick }: { tick: number }) {
    return (
      <MistRoot>
        <span data-testid="tick">{tick}</span>
        <DataTable ariaLabel="fixed-width" rows={staticRows} rowKey={r => r.id} columns={staticCols} />
      </MistRoot>
    );
  }
  try {
    act(() => root.render(<Parent tick={0} />));
    const table = host.querySelector<HTMLElement>('.mist-table')!;
    expect(table.dataset.fit).toBe('full');

    // Crossing 760px via matchMedia change event recomputes stack mode even when clientWidth stays 500px
    mobile = true;
    act(() => { mediaListeners.forEach(fn => fn()); });
    expect(table.dataset.fit).toBe('stack');

    mobile = false;
    act(() => { mediaListeners.forEach(fn => fn()); });
    expect(table.dataset.fit).toBe('full');

    // Parent re-renders with identical rows/columns must NOT read table.textContent synchronously
    Object.defineProperty(table, 'textContent', {
      configurable: true,
      get() {
        textContentReads++;
        return textContentDesc?.get?.call(this) ?? '';
      },
    });
    act(() => root.render(<Parent tick={1} />));
    act(() => root.render(<Parent tick={2} />));
    expect(textContentReads).toBe(0);
    expect(host.querySelector('[data-testid="tick"]')?.textContent).toBe('2');
  } finally {
    window.matchMedia = originalMatchMedia;
    (globalThis as any).ResizeObserver = originalRO;
    if (clientWidthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidthDesc);
    else delete (HTMLElement.prototype as any).clientWidth;
  }
});

it('W102: toggles data-hidden-cols without stamping cells for <24 cols, supports >=24 fallback, samples overflow reads, and reuses translated headers & sortValue', async () => {
  const originalRO = globalThis.ResizeObserver;
  const originalMatchMedia = window.matchMedia;
  const offsetParentDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');
  const clientWidthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  const scrollWidthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
  let roCallback: (() => void) | null = null;
  class MockRO {
    constructor(cb: () => void) { roCallback = cb; }
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  (globalThis as any).ResizeObserver = MockRO;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as typeof window.matchMedia;

  let width = 800;
  let overflowWhileColCountAtLeast = 3;
  let scrollWidthReads = 0;
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return document.body; } });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return width; } });
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get() {
      scrollWidthReads++;
      const table = this.closest('.mist-table') as HTMLElement | null;
      const hiddenCount = (table?.getAttribute('data-hidden-cols')?.split(' ').filter(Boolean).length ?? 0)
        + (this.querySelectorAll('[data-fit-hidden]').length);
      const totalCols = this.querySelectorAll('[data-col]').length;
      return totalCols - hiddenCount >= overflowWhileColCountAtLeast ? width + 40 : width;
    },
  });

  try {
    // 1. Compact mode hides secondary cols from right to left via data-hidden-cols (zero cell data-fit-hidden)
    const rows = Array.from({ length: 80 }, (_, i) => ({ id: `r-${i}`, c1: `A${i}`, c2: `B${i}`, c3: `C${i}` }));
    const sortValueCalls = vi.fn((r: typeof rows[number]) => r.id);
    const cols = [
      { key: 'id', header: '编号', render: (r: typeof rows[number]) => r.id, sortValue: sortValueCalls },
      { key: 'c1', header: '名称', render: (r: typeof rows[number]) => r.c1 },
      { key: 'c2', header: '金额', render: (r: typeof rows[number]) => r.c2, hideOnMobile: true },
      { key: 'c3', header: '状态', render: (r: typeof rows[number]) => r.c3, hideOnMobile: true },
    ];
    overflowWhileColCountAtLeast = 4; // Hide only rightmost hideable col (index 3)
    scrollWidthReads = 0;
    act(() => root.render(<MistRoot><DataTable ariaLabel="compact-test" rows={rows} rowKey={r => r.id} columns={cols} /></MistRoot>));
    const table = host.querySelector<HTMLElement>('.mist-table')!;
    expect(table.dataset.fit).toBe('compact');
    expect(table.getAttribute('data-hidden-cols')).toBe('3');
    expect(table.querySelectorAll('[data-fit-hidden]')).toHaveLength(0);
    // Overflow check sampled rows instead of reading scrollWidth on all 81 rows per step
    expect(scrollWidthReads).toBeLessThan(81);

    // Expanding fits all columns again and clears data-hidden-cols
    overflowWhileColCountAtLeast = 99;
    width = 1200;
    act(() => { roCallback?.(); });
    expect(table.dataset.fit).toBe('full');
    expect(table.getAttribute('data-hidden-cols')).toBeNull();

    // Sort computes sortValue once per row (Schwartzian transform)
    sortValueCalls.mockClear();
    const idHeader = table.querySelectorAll<HTMLElement>('[role="columnheader"]')[0];
    act(() => idHeader.click());
    expect(sortValueCalls).toHaveBeenCalledTimes(rows.length);

    // 2. Fallback path for column indices >= 24 stamps data-fit-hidden only on those columns
    const wideCols = Array.from({ length: 26 }, (_, i) => ({
      key: `k${i}`,
      header: `列${i}`,
      render: () => `${i}`,
      hideOnMobile: i === 25,
    }));
    overflowWhileColCountAtLeast = 26;
    act(() => root.render(<MistRoot><DataTable ariaLabel="wide-test" rows={[{ id: 'w1' }]} rowKey={r => r.id} columns={wideCols} /></MistRoot>));
    const wideTable = host.querySelector<HTMLElement>('.mist-table')!;
    expect(wideTable.dataset.fit).toBe('compact');
    expect(wideTable.getAttribute('data-hidden-cols')).toBeNull();
    expect(wideTable.querySelectorAll('[data-col="25"][data-fit-hidden]')).toHaveLength(2); // header + 1 row

    // Removing 2 leading columns shifts k25 from index 25 -> 23 (< 24); no stale data-fit-hidden may remain
    const shrunkCols = wideCols.slice(2);
    overflowWhileColCountAtLeast = 24;
    act(() => root.render(<MistRoot><DataTable ariaLabel="wide-test" rows={[{ id: 'w1' }]} rowKey={r => r.id} columns={shrunkCols} /></MistRoot>));
    expect(wideTable.dataset.fit).toBe('compact');
    expect(wideTable.getAttribute('data-hidden-cols')).toBe('23');
    expect(wideTable.querySelectorAll('[data-fit-hidden]')).toHaveLength(0);

    // 3. Reuses uiText(header) instead of calling it once per cell data-label
    const langMod = await import('../../services/interfaceLanguage');
    const uiTextSpy = vi.spyOn(langMod, 'uiText');
    const reuseRows = Array.from({ length: 30 }, (_, i) => ({ id: `x-${i}` }));
    const reuseCols = [
      { key: 'id', header: '唯一表头标题', render: (r: typeof reuseRows[number]) => r.id },
      { key: 'val', header: '第二个表头', render: () => 'v' },
    ];
    act(() => root.render(<MistRoot><DataTable ariaLabel="reuse-test" rows={reuseRows} rowKey={r => r.id} columns={reuseCols} /></MistRoot>));
    const headerCalls = uiTextSpy.mock.calls.filter(call => call[0] === '唯一表头标题').length;
    expect(headerCalls).toBe(1);
    const cellLabels = Array.from(host.querySelectorAll('[role="cell"][data-col="0"]')).map(el => el.getAttribute('data-label'));
    expect(cellLabels.every(label => label === '唯一表头标题')).toBe(true);
    uiTextSpy.mockRestore();
  } finally {
    window.matchMedia = originalMatchMedia;
    (globalThis as any).ResizeObserver = originalRO;
    if (offsetParentDesc) Object.defineProperty(HTMLElement.prototype, 'offsetParent', offsetParentDesc);
    else delete (HTMLElement.prototype as any).offsetParent;
    if (clientWidthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidthDesc);
    else delete (HTMLElement.prototype as any).clientWidth;
    if (scrollWidthDesc) Object.defineProperty(HTMLElement.prototype, 'scrollWidth', scrollWidthDesc);
    else delete (HTMLElement.prototype as any).scrollWidth;
  }
});

it('W104: exports sortTableRows and supports controlled sort + sortRowsExternally without re-sorting page slices', () => {
  const dataset = [
    ...Array.from({ length: 21 }, (_, i) => ({ id: `r-${i + 1}`, name: `条目${i + 1}`, amount: 100 + i })),
    { id: 'r-22', name: '最大条目', amount: 999999 },
  ];
  const snapshot = dataset.map(r => r.id);
  const cols = [
    { key: 'name', header: '名称', render: (r: typeof dataset[number]) => r.name, sortValue: (r: typeof dataset[number]) => r.name },
    { key: 'amount', header: '金额', render: (r: typeof dataset[number]) => String(r.amount), sortValue: (r: typeof dataset[number]) => r.amount },
  ];

  // Pure helper: descending numeric, ZH_COLLATOR numeric text, missing values last, no mutation
  const descRows = sortTableRows(dataset, cols, { key: 'amount', dir: 'desc' });
  expect(descRows[0].id).toBe('r-22');
  expect(dataset.map(r => r.id)).toEqual(snapshot);

  const ascNames = sortTableRows([{ id: 'a', name: '第10项', amount: 1 }, { id: 'b', name: '第2项', amount: 2 }, { id: 'c', name: null as any, amount: 3 }], cols, { key: 'name', dir: 'asc' });
  expect(ascNames.map(r => r.id)).toEqual(['b', 'a', 'c']);

  const withMissing = sortTableRows([{ id: 'nan', name: 'x', amount: Number.NaN }, { id: 'ok', name: 'y', amount: 10 }], cols, { key: 'amount', dir: 'desc' });
  expect(withMissing.map(r => r.id)).toEqual(['ok', 'nan']);

  // Controlled pagination harness: sort full dataset first, then pass 20-row slice with sortRowsExternally
  const onPageReset = vi.fn();
  function PaginatedHarness() {
    const [sort, setSort] = React.useState<DataTableSort | null>(null);
    const [page, setPage] = React.useState(2);
    const sorted = React.useMemo(() => sortTableRows(dataset, cols, sort), [sort]);
    const slice = sorted.slice((page - 1) * 20, page * 20);
    return (
      <MistRoot>
        <div data-page>{page}</div>
        <DataTable
          ariaLabel="paged-orders"
          columns={cols}
          rows={slice}
          rowKey={r => r.id}
          sort={sort}
          onSortChange={next => { setSort(next); setPage(1); onPageReset(next); }}
          sortRowsExternally
        />
      </MistRoot>
    );
  }
  act(() => root.render(<PaginatedHarness />));
  const amountHeader = () => host.querySelectorAll<HTMLElement>('[role="columnheader"]')[1];
  const rowTexts = () => Array.from(host.querySelectorAll<HTMLElement>('[role="row"]')).slice(1).map(r => r.textContent || '');
  expect(host.querySelector('[data-page]')?.textContent).toBe('2');

  // First click -> asc (resets to page 1, smallest first)
  act(() => amountHeader().click());
  expect(host.querySelector('[data-page]')?.textContent).toBe('1');
  expect(amountHeader().getAttribute('aria-sort')).toBe('ascending');
  expect(rowTexts()[0]).toContain('100');

  // Second click -> desc (item 22 = 999999 floats from page 2 to page 1 row 1)
  act(() => amountHeader().click());
  expect(amountHeader().getAttribute('aria-sort')).toBe('descending');
  expect(rowTexts()[0]).toContain('999999');
  expect(onPageReset).toHaveBeenLastCalledWith({ key: 'amount', dir: 'desc' });

  // Third click -> null (desc -> null, controlled sort={null} must not fall back to internal state)
  act(() => amountHeader().click());
  expect(onPageReset).toHaveBeenLastCalledWith(null);
  expect(amountHeader().getAttribute('aria-sort')).toBe('none');
  expect(rowTexts()[0]).toContain('100');

  // Mobile sort selector & direction button go through onSortChange in controlled mode
  const sortSelect = () => host.querySelector<HTMLSelectElement>('.mist-table-sort-select')!;
  const dirBtn = () => host.querySelector<HTMLButtonElement>('.mist-table-sort-dir')!;
  act(() => {
    sortSelect().value = 'amount';
    sortSelect().dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(onPageReset).toHaveBeenLastCalledWith({ key: 'amount', dir: 'asc' });
  expect(amountHeader().getAttribute('aria-sort')).toBe('ascending');
  expect(rowTexts()[0]).toContain('100');
  act(() => { dirBtn().click(); });
  expect(onPageReset).toHaveBeenLastCalledWith({ key: 'amount', dir: 'desc' });
  expect(amountHeader().getAttribute('aria-sort')).toBe('descending');
  expect(rowTexts()[0]).toContain('999999');

  // External order is respected without internal re-sort when sortRowsExternally is true
  const customOrder = [dataset[5], dataset[0]];
  act(() => root.render(
    <MistRoot>
      <DataTable
        ariaLabel="external-only"
        columns={cols}
        rows={customOrder}
        rowKey={r => r.id}
        sort={{ key: 'amount', dir: 'asc' }}
        sortRowsExternally
      />
    </MistRoot>,
  ));
  expect(Array.from(host.querySelectorAll<HTMLElement>('[role="row"]')).slice(1).map(r => r.textContent)).toEqual([
    expect.stringContaining('105'),
    expect.stringContaining('100'),
  ]);
  expect(host.querySelectorAll<HTMLElement>('[role="columnheader"]')[1].getAttribute('aria-sort')).toBe('ascending');

  // Dynamic column removal invalidating controlled sort.key leaves mobile <select> value at ""
  act(() => root.render(
    <MistRoot>
      <DataTable
        ariaLabel="external-only"
        columns={[cols[0]]}
        rows={customOrder}
        rowKey={r => r.id}
        sort={{ key: 'amount', dir: 'asc' }}
        sortRowsExternally
      />
    </MistRoot>,
  ));
  expect(host.querySelector<HTMLSelectElement>('.mist-table-sort-select')!.value).toBe('');
  expect(host.querySelector('.mist-table-sort-dir')).toBeNull();
});
