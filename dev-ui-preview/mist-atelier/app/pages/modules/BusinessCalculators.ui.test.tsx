// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getByRole } from '@testing-library/dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MistRoot } from '../../../../../components/mist';
import { BusinessCalculators } from './BusinessCalculators';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('W92-S9: filters invalid FX rates, avoids NaN CNY, and falls back to the first valid currency when selection becomes stale', () => {
  const renderCalc = (rates: Array<{ currency: string; month: string; rate: string }>) =>
    act(() => {
      root.render(
        <MistRoot>
          <BusinessCalculators rates={rates} />
        </MistRoot>,
      );
    });

  renderCalc([
    { currency: 'USD', month: '2026-09', rate: '7.10' },
    { currency: 'USD', month: '2026-10', rate: 'NaN' },
    { currency: 'EUR', month: '2026-10', rate: '7.80' },
    { currency: 'JPY', month: '2026-10', rate: '0' },
    { currency: 'GBP', month: '2026-10', rate: '-9.1' },
  ]);

  const currencySelect = getByRole(host, 'combobox', { name: '外币币种' }) as HTMLSelectElement;
  expect([...currencySelect.options].map(o => o.value)).toEqual(['USD', 'EUR']);

  act(() => {
    currencySelect.value = 'EUR';
    currencySelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const amount = getByRole(host, 'spinbutton', { name: '外币金额' }) as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amount, '100');
    amount.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.textContent).toContain('780.00 CNY');
  expect(host.textContent).not.toContain('NaN CNY');

  // Remove EUR so selected fxCurrency becomes stale -> falls back to USD (7.10)
  renderCalc([
    { currency: 'USD', month: '2026-09', rate: '7.10' },
    { currency: 'USD', month: '2026-10', rate: 'Infinity' },
  ]);
  expect((getByRole(host, 'combobox', { name: '外币币种' }) as HTMLSelectElement).value).toBe('USD');
  expect(host.textContent).toContain('710.00 CNY');
  expect(host.textContent).not.toContain('NaN CNY');

  // -0 normalizes to 0.00 CNY (never -0.00 CNY)
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amount, '-0');
    amount.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.textContent).not.toContain('-0.00 CNY');

  // All invalid rates hide the FX card cleanly
  renderCalc([{ currency: 'USD', month: '2026-10', rate: '0' }]);
  expect(host.textContent).not.toContain('汇率换算');
});
