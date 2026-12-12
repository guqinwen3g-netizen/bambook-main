// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { OrderProductThumb } from './OrderProductThumb';

const store = vi.hoisted(() => ({ state: null as any }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => ({ state: store.state }) }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;

beforeEach(() => {
  store.state = createMistState({ id: () => 'id-1', now: '2026-10-19T00:00:00Z', actorName: 'owner' }, 'empty');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    setInterfaceLanguage('zh-CN');
    root.unmount();
  });
  localStorage.removeItem('bambook.device.locale');
  host.remove();
});

it('renders concise non-breaking FAB/GMT badges in en-US and keeps Chinese labels in zh-CN', async () => {
  setInterfaceLanguage('zh-CN');
  await act(async () => {
    root.render(
      <>
        <OrderProductThumb category="fabric" orderId="o-fab" />
        <OrderProductThumb category="garment" orderId="o-gmt" />
      </>,
    );
  });
  const zhThumbs = [...host.querySelectorAll<HTMLElement>('.mist-product-thumb')];
  expect(zhThumbs.map(el => el.textContent)).toEqual(['面料', '成衣']);
  expect(zhThumbs.map(el => el.getAttribute('aria-label'))).toEqual(['面料暂无图片', '成衣暂无图片']);
  expect(zhThumbs.every(el => !el.hasAttribute('data-compact-label'))).toBe(true);

  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  const enThumbs = [...host.querySelectorAll<HTMLElement>('.mist-product-thumb')];
  expect(enThumbs.map(el => el.textContent)).toEqual(['FAB', 'GMT']);
  expect(enThumbs.every(el => el.hasAttribute('data-compact-label'))).toBe(true);
  expect(enThumbs.map(el => el.getAttribute('title'))).toEqual(['Fabric', 'Garment']);
  expect(enThumbs.map(el => el.getAttribute('aria-label'))).toEqual(['No fabric image', 'No garment image']);
});
