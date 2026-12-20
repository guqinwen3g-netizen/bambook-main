// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getByRole } from '@testing-library/dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

it('W132: keeps numeric results and units non-wrapping with tabular-nums and uses 2x2 grid for carton volume summary', () => {
  act(() => {
    root.render(
      <MistRoot>
        <BusinessCalculators rates={[{ currency: 'USD', month: '2026-10', rate: '7.118' }]} />
      </MistRoot>,
    );
  });

  const summaries = [...host.querySelectorAll('.mist-calc-summary')] as HTMLElement[];
  expect(summaries.map(el => el.dataset.cols)).toEqual(['1', '1', '1', '1']);

  const setInput = (input: HTMLInputElement, value: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  const cartonCard = [...host.querySelectorAll('.mist-card')].find(el => el.textContent?.includes('装箱体积'))!;
  expect(cartonCard.textContent).not.toContain('外箱尺寸按厘米');
  const cartonInputs = [...cartonCard.querySelectorAll('input[type="number"]')] as HTMLInputElement[];
  expect(cartonInputs).toHaveLength(5);
  setInput(cartonInputs[0], '60');
  setInput(cartonInputs[1], '40');
  setInput(cartonInputs[2], '50');
  setInput(cartonInputs[3], '10');
  setInput(cartonInputs[4], '18.5');

  const cartonSummary = cartonCard.querySelector('.mist-calc-summary') as HTMLElement;
  expect(cartonSummary.dataset.cols).toBe('2');
  const cartonNums = [...cartonSummary.querySelectorAll('.mist-calc-num')] as HTMLElement[];
  expect(cartonNums.map(el => el.textContent)).toEqual(['0.1200 m³', '1.200 m³', '185.00 kg', '200.00 kg']);
  for (const el of cartonNums) {
    expect(el.style.whiteSpace).toBe('nowrap');
    expect(el.style.fontVariantNumeric).toBe('tabular-nums');
  }

  const gsmCard = [...host.querySelectorAll('.mist-card')].find(el => el.textContent?.includes('面料克重换算'))!;
  expect(gsmCard.textContent).not.toContain('33.906 g/m²');
  setInput(gsmCard.querySelector('input[type="number"]') as HTMLInputElement, '180');
  const gsmSummary = gsmCard.querySelector('.mist-calc-summary') as HTMLElement;
  expect(gsmSummary.dataset.cols).toBe('1');
  const gsmNums = [...gsmSummary.querySelectorAll('.mist-calc-num')] as HTMLElement[];
  expect(gsmNums.map(el => el.textContent)).toEqual(['180.0 g/m²', '5.31 oz/yd²']);
  for (const el of gsmNums) {
    expect(el.style.whiteSpace).toBe('nowrap');
    expect(el.style.fontVariantNumeric).toBe('tabular-nums');
  }

  const yarnInput = getByRole(host, 'spinbutton', { name: '纱线细度' }) as HTMLInputElement;
  setInput(yarnInput, '40');
  const yarnCard = yarnInput.closest('.mist-card')!;
  const yarnSummary = yarnCard.querySelector('.mist-calc-summary') as HTMLElement;
  expect(yarnSummary.dataset.cols).toBe('3');
  const yarnNums = [...yarnSummary.querySelectorAll('.mist-calc-num')] as HTMLElement[];
  expect(yarnNums.map(el => el.textContent)).toEqual(['67.7', '133', '14.8']);
  for (const el of yarnNums) {
    expect(el.style.whiteSpace).toBe('nowrap');
    expect(el.style.fontVariantNumeric).toBe('tabular-nums');
  }

  const fxInput = getByRole(host, 'spinbutton', { name: '外币金额' }) as HTMLInputElement;
  setInput(fxInput, '1000');
  const fxCard = fxInput.closest('.mist-card')!;
  const fxSummary = fxCard.querySelector('.mist-calc-summary') as HTMLElement;
  expect(fxSummary.dataset.cols).toBe('2');
  const fxNums = [...fxSummary.querySelectorAll('.mist-calc-num')] as HTMLElement[];
  expect(fxNums.map(el => el.textContent)).toEqual(['7,118.00 CNY']);
  expect(fxNums[0].style.whiteSpace).toBe('nowrap');
  expect(fxNums[0].style.fontVariantNumeric).toBe('tabular-nums');

  // Empty gross weight displays '—' without wrapping in .mist-calc-num
  setInput(cartonInputs[4], '');
  const grossCell = [...cartonSummary.querySelectorAll('.mist-sumbar > div')].find(el => el.textContent?.includes('总毛重'))!;
  expect(grossCell.querySelector('.mist-sumbar-big')?.textContent).toBe('—');
  expect(grossCell.querySelector('.mist-calc-num')).toBeNull();

  // Huge FX amount stays inside .mist-calc-num with nowrap and tabular-nums
  setInput(fxInput, '1000000');
  const hugeFxNums = [...fxSummary.querySelectorAll('.mist-calc-num')] as HTMLElement[];
  expect(hugeFxNums.map(el => el.textContent)).toEqual(['7,118,000.00 CNY']);
  expect(hugeFxNums[0].style.whiteSpace).toBe('nowrap');
  expect(hugeFxNums[0].style.fontVariantNumeric).toBe('tabular-nums');

  // Container query guard and desktop media boundary in patterns.css
  const css = readFileSync(resolve(process.cwd(), 'styles/mist/patterns.css'), 'utf8');
  expect(css).toContain('.mist-calc-summary .mist-sumbar > div { padding: 16px 18px; min-width: 0; container-type: inline-size; overflow: hidden; }');
  expect(css).toContain('.mist-calc-summary .mist-sumbar-big { font-size: clamp(14px, 10.5cqi, 26px); font-variant-numeric: tabular-nums; max-width: 100%; overflow-x: auto; }');
  expect(css).toContain('@media (min-width: 761px)');
});
