// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Mono, ObjectCell } from './primitives';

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
