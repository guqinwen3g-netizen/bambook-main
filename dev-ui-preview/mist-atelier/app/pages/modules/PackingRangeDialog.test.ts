import { expect, it } from 'vitest';
import { cartonVolumeFromCm, computeCartonEnd, expandCartonRange, parseRollPacking } from './PackingRangeDialog';

it('expands a carton range keeping prefix, zero padding, and optional uniform assortment', () => {
  const rows = expandCartonRange({ from: 'C001', to: 'C050', quantity: 24, netWeight: 8.5, grossWeight: 9.2, volume: 0.06 }, { lineId: 'l', productionId: 'p' });
  expect(rows).toHaveLength(50);
  expect(rows[0]).toEqual({ lineId: 'l', productionId: 'p', carton: 'C001', quantity: 24, netWeight: 8.5, grossWeight: 9.2, volume: 0.06, note: '' });
  expect(rows.at(-1)!.carton).toBe('C050');
  const assorted = expandCartonRange({
    from: 'C01',
    to: 'C03',
    quantity: 10,
    netWeight: 5,
    grossWeight: 5.5,
    volume: 0.072,
    assortment: [{ color: '炭黑', size: 'M', quantity: 4 }, { color: '炭黑', size: 'L', quantity: 6 }],
  }, { lineId: 'l' });
  expect(assorted).toHaveLength(3);
  expect(assorted[2].assortment).toEqual([{ color: '炭黑', size: 'M', quantity: 4 }, { color: '炭黑', size: 'L', quantity: 6 }]);
  expect(() => expandCartonRange({
    from: '1',
    to: '2',
    quantity: 10,
    netWeight: 5,
    grossWeight: 5.5,
    volume: 0.072,
    assortment: [{ color: '炭黑', size: 'M', quantity: 4 }],
  }, { lineId: 'l' })).toThrow('每箱分色分码合计');
  expect(() => expandCartonRange({ from: 'A1', to: 'B3', quantity: 1, netWeight: 1, grossWeight: 1, volume: 0 }, { lineId: 'l' })).toThrow('同一前缀');
  expect(() => expandCartonRange({ from: '5', to: '1', quantity: 1, netWeight: 1, grossWeight: 1, volume: 0 }, { lineId: 'l' })).toThrow('不能小于');
  expect(() => expandCartonRange({ from: '1', to: '3', quantity: 1, netWeight: 0, grossWeight: 0, volume: 0 }, { lineId: 'l' })).toThrow('净重须大于零');
  expect(() => expandCartonRange({ from: '1', to: '2', quantity: 1, netWeight: 2, grossWeight: 1, volume: 0 }, { lineId: 'l' })).toThrow('毛重');
});

it('computes CBM from cm carton dimensions and derives end carton from planned quantity', () => {
  expect(cartonVolumeFromCm('60', '40', '30')).toBe(0.072);
  expect(cartonVolumeFromCm('58', '38', '38')).toBe(0.0838);
  expect(cartonVolumeFromCm('60', '', '30')).toBeNull();
  expect(computeCartonEnd('C001', 240, 24)).toEqual({ to: 'C010', count: 10, remainder: 0 });
  expect(computeCartonEnd('1', 250, 24)).toEqual({ to: '10', count: 10, remainder: 10 });
  expect(computeCartonEnd('1', 10, 24)).toBeNull();
});

it('parses a fabric roll packing list with optional uniform fabric color', () => {
  const rows = parseRollPacking('R1 120.5 30 31\nR2\t100,25,26,0.2\n', { lineId: 'l' });
  expect(rows.map(r => [r.carton, r.quantity, r.netWeight, r.grossWeight, r.volume])).toEqual([['R1', 120.5, 30, 31, 0], ['R2', 100, 25, 26, 0.2]]);
  const colored = parseRollPacking('R1 100 25 26\n', { lineId: 'l' }, '藏青');
  expect(colored[0].fabricColor).toBe('藏青');
  expect(() => parseRollPacking('R1 10 1 1\nR1 5 1 1', { lineId: 'l' })).toThrow('重复');
  expect(() => parseRollPacking('R1 x', { lineId: 'l' })).toThrow('第 1 行');
  expect(() => parseRollPacking('R1 50', { lineId: 'l' })).toThrow('第 1 行缺少净重');
  expect(() => parseRollPacking('R1 50 0 0', { lineId: 'l' })).toThrow('第 1 行缺少净重');
});
