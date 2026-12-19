import { expect, it } from 'vitest';
import { cartonVolumeFromCm, computeCartonEnd, expandCartonRange, parseRollPacking, previewCartonRange } from './PackingRangeDialog';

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

it('W13: validates prefix consistency in previewCartonRange and generates conserved full + tail cartons', () => {
  expect(previewCartonRange('A1', 'B10')).toEqual({ count: 0, error: '起止箱号须为同一前缀的数字' });
  expect(previewCartonRange('C010', 'C001')).toEqual({ count: 0, error: '结束箱号不能小于开始箱号' });
  expect(previewCartonRange('C001', 'C041')).toEqual({ count: 41 });

  const plan = computeCartonEnd('C001', 1000, 24)!;
  expect(plan).toEqual({ to: 'C041', count: 41, remainder: 16 });
  const rows = expandCartonRange({
    from: 'C001',
    to: plan.to,
    quantity: 24,
    netWeight: 12,
    grossWeight: 13.5,
    volume: 0.072,
    tailQuantity: plan.remainder,
  }, { lineId: 'l' });
  expect(rows).toHaveLength(42);
  expect(rows.reduce((sum, r) => sum + r.quantity, 0)).toBe(1000);
  const tail = rows.at(-1)!;
  expect(tail).toMatchObject({ carton: 'C042', quantity: 16, netWeight: 8, grossWeight: 9.5, volume: 0.072, note: '尾箱' });
});

it('W96 #19: guards non-finite/out-of-range packing numbers and handles huge carton numbers with BigInt', () => {
  // cartonVolumeFromCm overflow / invalid
  expect(cartonVolumeFromCm('1e150', '1e150', '1e150')).toBeNull();
  expect(cartonVolumeFromCm('Infinity', '40', '30')).toBeNull();
  expect(cartonVolumeFromCm('NaN', '40', '30')).toBeNull();
  expect(cartonVolumeFromCm('1e10', '1', '1')).toBeNull();

  // computeCartonEnd finite bounds & huge integer prefix safety
  expect(computeCartonEnd('C1', Infinity, 10)).toBeNull();
  expect(computeCartonEnd('C1', 100, Infinity)).toBeNull();
  expect(computeCartonEnd('C1', 1e12, 1e10)).toBeNull();
  expect(computeCartonEnd('C9007199254740993', 24, 12)).toEqual({ to: 'C9007199254740994', count: 2, remainder: 0 });

  // previewCartonRange BigInt safety
  expect(previewCartonRange('9007199254740993', '9007199254740994')).toEqual({ count: 2 });
  expect(previewCartonRange('999999999999999999999', '999999999999999999998')).toEqual({ count: 0, error: '结束箱号不能小于开始箱号' });

  // expandCartonRange BigInt + finite/bounds validation
  const bigRows = expandCartonRange({
    from: 'C9007199254740993',
    to: 'C9007199254740994',
    quantity: 10,
    netWeight: 5,
    grossWeight: 5.5,
    volume: 0.05,
  }, { lineId: 'l' });
  expect(bigRows.map(r => r.carton)).toEqual(['C9007199254740993', 'C9007199254740994']);

  expect(() => expandCartonRange({ from: '1', to: '1', quantity: Infinity, netWeight: 1, grossWeight: 1, volume: 0 }, { lineId: 'l' })).toThrow('每箱数量须大于零');
  expect(() => expandCartonRange({ from: '1', to: '1', quantity: 1e10, netWeight: 1, grossWeight: 1, volume: 0 }, { lineId: 'l' })).toThrow('每箱数量超出支持范围');
  expect(() => expandCartonRange({ from: '1', to: '1', quantity: 1, netWeight: Infinity, grossWeight: Infinity, volume: 0 }, { lineId: 'l' })).toThrow('每箱净重须大于零');
  expect(() => expandCartonRange({ from: '1', to: '1', quantity: 1, netWeight: 1, grossWeight: Infinity, volume: 0 }, { lineId: 'l' })).toThrow('毛重不能小于净重');
  expect(() => expandCartonRange({ from: '1', to: '1', quantity: 1, netWeight: 1, grossWeight: 1, volume: NaN }, { lineId: 'l' })).toThrow('每箱体积须为非负有效数字');
  expect(() => expandCartonRange({ from: '1', to: '1', quantity: 1, netWeight: 1, grossWeight: 1, volume: -0.1 }, { lineId: 'l' })).toThrow('每箱体积须为非负有效数字');
  expect(() => expandCartonRange({ from: '1', to: '1', quantity: 1, netWeight: 1, grossWeight: 1, volume: 0, tailQuantity: Infinity }, { lineId: 'l' })).toThrow('尾箱数量');

  // parseRollPacking finite/bounds
  expect(() => parseRollPacking('R1 Infinity 10 10', { lineId: 'l' })).toThrow('格式无效');
  expect(() => parseRollPacking('R1 10 1e10 1e10', { lineId: 'l' })).toThrow('格式无效');

  // R2: reject >24-digit carton numbers before BigInt conversion (DoS guard)
  const digits100 = '9'.repeat(100);
  expect(computeCartonEnd(`C${digits100}`, 24, 12)).toBeNull();
  expect(previewCartonRange(`C${digits100}`, `C${digits100}`)).toEqual({ count: 0, error: '箱号数字过长（最多 24 位）' });
  expect(() => expandCartonRange({ from: `C${digits100}`, to: `C${digits100}`, quantity: 10, netWeight: 5, grossWeight: 5.5, volume: 0.05 }, { lineId: 'l' })).toThrow('箱号数字过长（最多 24 位）');
});
