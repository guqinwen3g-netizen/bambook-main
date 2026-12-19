// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { OrderProductThumb } from './OrderProductThumb';

const store = vi.hoisted(() => ({ state: null as any }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => ({ state: store.state }) }));
vi.mock('../runtime/usePrivateImage', () => ({ usePrivateImageResource: () => ({ src: undefined, loading: false, error: null }) }));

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

it('uses the same fallback badge for product records without images as for orders without a product record', async () => {
  store.state.market.products.push(
    { id: 'p-fab', category: 'fabric', sku: 'FAB-01', name: 'Cotton Twill', unit: '米', currency: 'USD', refPrice: '', fileIds: [], status: 'active', createdAt: '2026-10-19T00:00:00Z', updatedAt: '2026-10-19T00:00:00Z' },
    { id: 'p-gmt', category: 'garment', sku: 'GMT-01', name: 'Coat', unit: '件', currency: 'USD', refPrice: '', fileIds: [], status: 'active', createdAt: '2026-10-19T00:00:00Z', updatedAt: '2026-10-19T00:00:00Z' },
  );
  setInterfaceLanguage('zh-CN');
  await act(async () => {
    root.render(
      <>
        <OrderProductThumb category="fabric" line={{ id: 'l1', orderId: 'o1', name: 'Twill', style: 'FAB-01', qty: 1, unit: '米', price: 1, img: 'fabric' } as any} />
        <OrderProductThumb category="garment" line={{ id: 'l2', orderId: 'o2', name: 'Coat', style: 'GMT-01', qty: 1, unit: '件', price: 1, img: 'coat' } as any} />
        <OrderProductThumb category="fabric" orderId="o-missing" />
      </>,
    );
  });
  const zhThumbs = [...host.querySelectorAll<HTMLElement>('.mist-product-thumb')];
  expect(zhThumbs.map(el => el.textContent)).toEqual(['面料', '成衣', '面料']);
  expect(zhThumbs.map(el => el.getAttribute('aria-label'))).toEqual(['面料暂无图片', '成衣暂无图片', '面料暂无图片']);

  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  const enThumbs = [...host.querySelectorAll<HTMLElement>('.mist-product-thumb')];
  expect(enThumbs.map(el => el.textContent)).toEqual(['FAB', 'GMT', 'FAB']);
  expect(enThumbs.every(el => el.hasAttribute('data-compact-label'))).toBe(true);
  expect(enThumbs.map(el => el.getAttribute('aria-label'))).toEqual(['No fabric image', 'No garment image', 'No fabric image']);
});
