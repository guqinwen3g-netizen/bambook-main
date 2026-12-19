// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button, Mono, ObjectCell } from './primitives';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined, host: HTMLDivElement | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = undefined;
});

async function renderCell(node: React.ReactElement) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host;
}

describe('ObjectCell', () => {
  it('populates native title attributes on name and meta using plainText', async () => {
    const el = await renderCell(
      <ObjectCell
        name={<strong>Nordic Merino Knitwear Trading Co., Ltd.</strong>}
        meta={<><Mono>PO-2026-88412</Mono> · 100% Australian Wool</>}
      />,
    );
    const nameEl = el.querySelector('.mist-obj-name') as HTMLElement;
    const metaEl = el.querySelector('.mist-obj-meta') as HTMLElement;
    expect(nameEl.getAttribute('title')).toBe('Nordic Merino Knitwear Trading Co., Ltd.');
    expect(metaEl.getAttribute('title')).toBe('PO-2026-88412 · 100% Australian Wool');
  });

  it('omits empty title attributes and skips meta node when absent', async () => {
    const el = await renderCell(<ObjectCell name="   " />);
    const nameEl = el.querySelector('.mist-obj-name') as HTMLElement;
    expect(nameEl.hasAttribute('title')).toBe(false);
    expect(el.querySelector('.mist-obj-meta')).toBeNull();
  });
});

describe('Button', () => {
  it('natively disables the button while loading, preserves loading attributes, and prevents double clicks', async () => {
    const onClick = vi.fn();
    const el = await renderCell(<Button onClick={onClick}>提交</Button>);
    const btn = el.querySelector('button') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(btn.hasAttribute('data-loading')).toBe(false);
    expect(btn.hasAttribute('aria-busy')).toBe(false);

    await act(async () => btn.click());
    expect(onClick).toHaveBeenCalledTimes(1);

    await act(async () => root!.render(<Button loading onClick={onClick}>提交</Button>));
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute('data-loading')).toBe('true');
    expect(btn.getAttribute('aria-busy')).toBe('true');

    await act(async () => btn.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('blocks form submission via a loading submit button', async () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const el = await renderCell(
      <form onSubmit={onSubmit}>
        <Button type="submit" loading>保存</Button>
      </form>,
    );
    const btn = el.querySelector('button') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute('data-loading')).toBe('true');
    expect(btn.getAttribute('aria-busy')).toBe('true');

    await act(async () => btn.click());
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
