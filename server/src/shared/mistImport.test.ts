import { describe, expect, it } from 'vitest';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from './mistWorkspace';
import { MIST_DEMO_ACCOUNTS } from './mistAccounts';
import { mistImportEach, mistImportHeaderKey, mistImportRowCommand } from './mistImport';
import { MistCommandError } from './mistWorkspacePure';

function fixture() {
  let i = 0; const ctx = { id: () => `im-${++i}`, now: '2026-10-18T02:00:00Z', actorName: '周敏', actorId: 'demo-reviewer', can: () => true, members: MIST_DEMO_ACCOUNTS } as unknown as MistContext;
  let state = createMistState(ctx, 'empty');
  const run = (kind: string, rows: Array<Record<string, string>>) => { const r = applyMistCommand(state, { type: 'market.import', payload: { kind, rows } } as MistCommand, ctx); state = r.state; return r.result as { imported: number }; };
  return { run, get state() { return state as MistState & { market: any }; } };
}

describe('基础资料批量导入', () => {
  it('imports service providers without factory capacity fields',()=>{
    const f=fixture();f.run('supplier',[{code:'LOG-001',name:'浦江物流',type:'服务商',capabilities:'出口货运及报关',address:'上海'}]);
    expect(f.state.market.suppliers[0]).toMatchObject({type:'服务商',capabilities:'出口货运及报关',capacity:0,capacityUnit:'',leadDays:0});
  });
  it('权限按导入类型；表头可用中文名并忽略星号与括号说明', () => {
    expect(mistCommandPermission({ type: 'market.import', payload: { kind: 'customer', rows: [] } } as MistCommand)).toBe('relations:write');
    expect(mistCommandPermission({ type: 'market.import', payload: { kind: 'supplier', rows: [] } } as MistCommand)).toBe('suppliers:write');
    expect(mistCommandPermission({ type: 'market.import', payload: { kind: 'product', rows: [] } } as MistCommand)).toBe('products:write');
    expect(() => mistCommandPermission({ type: 'market.import', payload: { kind: 'order', rows: [] } } as MistCommand)).toThrow('导入类型无效');
    expect(mistImportHeaderKey('customer', '客户名称*')).toBe('name');
    expect(mistImportHeaderKey('customer', '信用额度（数字，留空为 0）')).toBe('creditLimit');
    expect(mistImportHeaderKey('customer', '无关列')).toBeUndefined();
  });
  it('客户：自动编码、客户经理按姓名、联系人一并建立', () => {
    const f = fixture();
    expect(f.run('customer', [
      { name: 'Nordic Wear AB', currency: 'usd', owner: '顾言', creditLimit: '50,000', since: '2023/3/1', incoterm: 'fob', contactName: 'Anna', contactEmail: 'anna@nordic.se' },
      { name: '博远纺织', currency: 'CNY', code: 'C-BY' },
    ])).toEqual({ imported: 2 });
    const [a, b] = f.state.customers;
    expect(a).toMatchObject({ name: 'Nordic Wear AB', currency: 'USD', owner: '顾言', ownerId: 'demo-sales', creditLimit: 50000, since: '2023-03-01', incoterm: 'FOB' });
    expect(a.code).toMatch(/^CUS-\d{4}$/);
    expect(b).toMatchObject({ code: 'C-BY', ownerId: 'demo-reviewer' });
    expect(f.state.contacts.find(c => c.customerId === a.id)).toMatchObject({ name: 'Anna', email: 'anna@nordic.se' });
  });
  it('任何一行不通过则整批不导入，并逐行列出原因（含文件内重复编码）', () => {
    const f = fixture();
    let message = '';
    try { f.run('customer', [
      { name: 'A', currency: 'USD', code: 'X1' },
      { name: '', currency: 'USD' },
      { name: 'B', currency: 'USD', code: 'X1' },
      { name: 'C', currency: 'USD', owner: '不存在的人' },
      { name: 'D', currency: 'USD', contactEmail: 'd@x.com' },
    ]); } catch (e) { message = (e as Error).message; }
    expect(message).toContain('共 4 行不通过');
    expect(message).toContain('第 3 行：客户名称未填写');
    expect(message).toContain('第 4 行：客户编码已存在');
    expect(message).toContain('第 5 行：客户经理“不存在的人”不是本公司成员');
    expect(message).toContain('第 6 行：填写了联系方式但缺少联系人姓名');
    expect(f.state.customers).toHaveLength(0);
  });
  it('供应商与产品：产品按供应商编码或名称关联，类别用中文', () => {
    const f = fixture();
    f.run('supplier', [{ code: 'SUP-001', name: '江南成衣厂', type: '成衣', capabilities: '梭织外套', capacity: '20000', capacityUnit: '件/月', leadDays: '45', contactName: '王厂长', contactPhone: '138' }]);
    const supplier = f.state.market.suppliers[0];
    expect(supplier).toMatchObject({ code: 'SUP-001', capacity: 20000, leadDays: 45, status: 'active' });
    expect(supplier.contacts[0]).toMatchObject({ name: '王厂长', primary: true });
    f.run('product', [
      { sku: 'FB-1', name: '府绸', category: '面料', unit: '米', supplier: 'sup-001', cost: '18.5' },
      { sku: 'TR-1', name: '纽扣', category: '辅料', unit: '粒', supplier: '江南成衣厂' },
    ]);
    expect(f.state.market.products.map((p: any) => [p.sku, p.category, p.supplierId, p.cost, p.currency]).sort()).toEqual([['FB-1', 'fabric', supplier.id, '18.5', 'CNY'], ['TR-1', 'trimming', supplier.id, '0', 'CNY']]);
    expect(() => f.run('product', [{ sku: 'X', name: 'x', category: '鞋', unit: '双' }])).toThrow('类别须为');
    expect(() => f.run('product', [{ sku: 'Y', name: 'y', category: '成衣', unit: '件', supplier: '无此厂' }])).toThrow('请先导入供应商');
    expect(() => f.run('supplier', [{ code: 'S2', name: 'n', type: 't', capabilities: 'c', capacityUnit: 'u', leadDays: '3' }])).not.toThrow();
  });
  it('空表与超量拒绝', () => {
    const f = fixture();
    expect(() => f.run('customer', [])).toThrow('没有数据行');
    expect(() => f.run('customer', Array.from({ length: 1001 }, () => ({ name: 'x', currency: 'USD' })))).toThrow('一次最多导入 1000 行');
  });
});

it('imports suppliers with only name and type and assigns unique codes',()=>{
 const f=fixture();f.run('supplier',[{name:'甲加工厂',type:'成衣加工'},{name:'乙服务商',type:'服务商'}]);
 expect(f.state.market.suppliers).toHaveLength(2);
 expect(new Set(f.state.market.suppliers.map((s:any)=>s.code)).size).toBe(2);
 for(const supplier of f.state.market.suppliers)expect(supplier.code).toMatch(/^SUP-000[12]$/);
});

it('W82-Fix-A P2-5 & P3-16: guards prototype keys, strict thousands/finite numbers, and rejects non-entity import kinds in mistImportRowCommand', () => {
  const f = fixture();
  for (const key of ['constructor', 'toString', '__proto__']) {
    expect(mistImportHeaderKey(key as any, 'name')).toBeUndefined();
    expect(() => mistImportEach(key as any, [{ name: 'x' }], () => {}, m => { throw new Error(m); })).toThrow('导入类型无效');
    expect(() => f.run('product', [{ sku: 'S-1', name: 'N', category: key, unit: '件' }])).toThrow('类别须为');
  }
  expect(() => f.run('customer', [{ name: 'BadComma', currency: 'USD', creditLimit: '1,2' }])).toThrow('信用额度须为非负数字');
  expect(() => f.run('customer', [{ name: 'TooBig', currency: 'USD', creditLimit: '9'.repeat(400) }])).toThrow('信用额度须为非负数字');
  expect(() => f.run('supplier', [{ name: 'BadLead', type: '成衣', leadDays: '1,2' }])).toThrow('交付周期天须为非负整数');
  for (const badKind of ['openingReceivable', 'openingPayable', 'unknown'] as const) {
    expect(() => mistImportRowCommand(badKind as any, {}, {}, { suppliers: [] })).toThrow(MistCommandError);
  }
});

it('W92-S8: rejects ambiguous duplicate supplier names and non-primitive cell values', () => {
  const f = fixture();
  f.run('supplier', [
    { code: 'DUP-1', name: '重名织造厂', type: '面料' },
    { code: 'DUP-2', name: '重名织造厂', type: '面料' },
  ]);
  expect(() => f.run('product', [{ sku: 'P-DUP', name: '坯布', category: '面料', unit: '米', supplier: '重名织造厂' }])).toThrow('有重名记录，请改填供应商编码');
  expect(() => f.run('product', [{ sku: 'P-OK', name: '坯布', category: '面料', unit: '米', supplier: 'DUP-2' }])).not.toThrow();
  const dup2 = f.state.market.suppliers.find((s: any) => s.code === 'DUP-2');
  expect(f.state.market.products[0].supplierId).toBe(dup2.id);

  expect(() => mistImportEach('customer', [{ name: { bad: 1 }, currency: 'USD' }], () => {}, m => { throw new Error(m); })).toThrow('列“name”值格式无效');
  expect(() => mistImportEach('customer', [{ name: ['x'], currency: 'USD' }], () => {}, m => { throw new Error(m); })).toThrow('列“name”值格式无效');
  expect(() => mistImportEach('customer', [{ name: 'A', currency: 'USD', creditLimit: Number.NaN }], () => {}, m => { throw new Error(m); })).toThrow('列“creditLimit”值格式无效');
  expect(() => mistImportEach('customer', [{ name: 'A', currency: 'USD', creditLimit: Number.POSITIVE_INFINITY }], () => {}, m => { throw new Error(m); })).toThrow('列“creditLimit”值格式无效');
});

it('W4-A P0-3: matches case-insensitive English/Chinese shorthand headers across all 5 base-data import kinds', () => {
  // customer
  expect(mistImportHeaderKey('customer', 'Customer Name')).toBe('name');
  expect(mistImportHeaderKey('customer', '客户')).toBe('name');
  expect(mistImportHeaderKey('customer', 'CURRENCY (ISO)')).toBe('currency');
  expect(mistImportHeaderKey('customer', '币种')).toBe('currency');
  expect(mistImportHeaderKey('customer', 'Account Manager')).toBe('owner');
  expect(mistImportHeaderKey('customer', 'Credit Limit ($)')).toBe('creditLimit');
  expect(mistImportHeaderKey('customer', 'E-mail')).toBe('contactEmail');
  // supplier
  expect(mistImportHeaderKey('supplier', 'Vendor Name*')).toBe('name');
  expect(mistImportHeaderKey('supplier', 'Factory Type')).toBe('type');
  expect(mistImportHeaderKey('supplier', 'Lead Time (Days)')).toBe('leadDays');
  // product
  expect(mistImportHeaderKey('product', 'SKU')).toBe('sku');
  expect(mistImportHeaderKey('product', '款号')).toBe('sku');
  expect(mistImportHeaderKey('product', 'Style Name')).toBe('name');
  expect(mistImportHeaderKey('product', 'Unit Cost ($)')).toBe('cost');
  expect(mistImportHeaderKey('product', 'Unit Price (USD)')).toBe('refPrice');
  expect(mistImportHeaderKey('product', 'UOM')).toBe('unit');
  expect(mistImportHeaderKey('product', 'Vendor Style')).toBe('supplierCode');
  // openingReceivable & openingPayable
  expect(mistImportHeaderKey('openingReceivable', 'Invoice No.')).toBe('reference');
  expect(mistImportHeaderKey('openingReceivable', 'Outstanding ($)')).toBe('amount');
  expect(mistImportHeaderKey('openingReceivable', 'Due Date')).toBe('due');
  expect(mistImportHeaderKey('openingPayable', 'Supplier Invoice No.')).toBe('invoiceNo');
  expect(mistImportHeaderKey('openingPayable', 'VAT')).toBe('taxAmount');
  expect(mistImportHeaderKey('openingPayable', 'Open Balance')).toBe('amount');
});
