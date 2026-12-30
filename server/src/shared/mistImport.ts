/**
 * 基础资料批量导入：上线时把现有客户、供应商、产品档案一次录入全新公司。
 * 每一行按对应的单条保存命令执行（同样的校验、编码查重、负责人按账号核对）；
 * 整批要么全部导入，要么一行都不导入，并逐行列出不通过的原因。
 */
import { isCalendarDay } from './mistBusinessClock';
import { isServiceSupplier } from './mistSupplierStatus';
import { MistCommandError } from './mistWorkspacePure';
import type { MistMemberDirectoryEntry } from './mistAccounts';

const hasOwn = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);

export type MistImportKind = 'customer' | 'supplier' | 'product' | 'openingReceivable' | 'openingPayable';
export type MistImportRow = Record<string, string>;
export type MistImportField = { key: string; label: string; required?: boolean; hint?: string; example: string };

export const MIST_IMPORT_MAX_ROWS = 1000;
export const MIST_IMPORT_KIND_LABEL: Record<MistImportKind, string> = { customer: '客户', supplier: '供应商', product: '产品档案', openingReceivable: '期初应收', openingPayable: '期初应付' };

const contactFields: MistImportField[] = [
  { key: 'contactName', label: '联系人', example: 'Anna Berg' },
  { key: 'contactRole', label: '联系人岗位', example: 'Buyer' },
  { key: 'contactEmail', label: '联系人邮箱', example: 'anna@example.com' },
  { key: 'contactPhone', label: '联系人电话', example: '+46 8 123 456' },
];

export const MIST_IMPORT_FIELDS: Record<MistImportKind, MistImportField[]> = {
  customer: [
    { key: 'code', label: '客户编码', hint: '留空自动生成', example: '' },
    { key: 'name', label: '客户名称', required: true, example: 'Nordic Wear AB' },
    { key: 'country', label: '国家', example: '瑞典' },
    { key: 'city', label: '城市', example: '斯德哥尔摩' },
    { key: 'industry', label: '行业', example: '服装品牌' },
    { key: 'owner', label: '客户经理', hint: '填成员姓名；留空为导入人', example: '' },
    { key: 'grade', label: '等级', example: 'A' },
    { key: 'currency', label: '结算币种', required: true, hint: '三位字母，如 USD', example: 'USD' },
    { key: 'terms', label: '付款条款', example: 'T/T 30% 定金，70% 见提单副本' },
    { key: 'incoterm', label: '贸易术语', example: 'FOB' },
    { key: 'categories', label: '主要品类', example: '外套' },
    { key: 'since', label: '合作起始日', hint: 'YYYY-MM-DD', example: '2023-03-01' },
    { key: 'creditLimit', label: '信用额度', hint: '数字，留空为 0', example: '50000' },
    ...contactFields,
  ],
  supplier: [
    { key: 'code', label: '供应商编码', hint: '留空自动生成', example: '' },
    { key: 'name', label: '供应商名称', required: true, example: '江南成衣厂' },
    { key: 'type', label: '供应商类型', required: true, hint: '如 织造、印染、成衣、辅料', example: '成衣' },
    { key: 'country', label: '国家地区', example: '中国' },
    { key: 'address', label: '生产地址', example: '浙江省绍兴市' },
    { key: 'capabilities', label: '生产能力', example: '梭织外套、羽绒服' },
    { key: 'capacity', label: '月产能', hint: '数字', example: '20000' },
    { key: 'capacityUnit', label: '产能单位', example: '件/月' },
    { key: 'leadDays', label: '交付周期天', hint: '数字', example: '45' },
    { key: 'note', label: '备注', example: '' },
    ...contactFields,
  ],
  product: [
    { key: 'sku', label: '公司产品编码', required: true, example: 'FB-2026-001' },
    { key: 'name', label: '名称', required: true, example: '全棉府绸' },
    { key: 'category', label: '类别', required: true, hint: '成衣 / 面料 / 辅料', example: '面料' },
    { key: 'season', label: '季节', example: 'SS26' },
    { key: 'supplier', label: '供应商', hint: '填已导入的供应商编码或名称', example: 'SUP-001' },
    { key: 'supplierCode', label: '供应商货号', example: 'JN-8801' },
    { key: 'composition', label: '成分', example: '100% 棉' },
    { key: 'specification', label: '规格', example: '40x40 133x72 145cm' },
    { key: 'color', label: '颜色', example: '白' },
    { key: 'unit', label: '单位', required: true, example: '米' },
    { key: 'cost', label: '成本价', hint: '数字，留空为 0', example: '18.50' },
    { key: 'currency', label: '成本币种', hint: '留空为 CNY', example: 'CNY' },
    { key: 'refPrice', label: '参考售价', example: '3.20' },
    { key: 'note', label: '备注', example: '' },
  ],
  openingReceivable: [
    { key: 'customer', label: '客户', required: true, hint: '填已建档的客户编码或名称', example: 'CUS-2026-0001' },
    { key: 'reference', label: '原发票号', required: true, hint: '客户认得的原始发票/CI 号，不可重复', example: 'CI-2026-0815' },
    { key: 'issuedAt', label: '开票日期', required: true, hint: 'YYYY-MM-DD，不晚于今天', example: '2026-08-15' },
    { key: 'due', label: '到期日', required: true, hint: 'YYYY-MM-DD，不早于开票日期', example: '2026-10-14' },
    { key: 'currency', label: '币种', required: true, hint: '三位字母', example: 'USD' },
    { key: 'originalAmount', label: '票面金额', hint: '留空同未收余额', example: '48000' },
    { key: 'amount', label: '未收余额', required: true, hint: '截至启用日仍未收回的金额', example: '33600' },
    { key: 'note', label: '备注', example: '定金已收 30%' },
  ],
  openingPayable: [
    { key: 'supplier', label: '供应商', required: true, hint: '填已建档的供应商编码或名称', example: 'SUP-001' },
    { key: 'invoiceNo', label: '供应商发票号', required: true, hint: '同一供应商不可重复', example: '33012026-00881' },
    { key: 'invoiceDate', label: '发票日期', required: true, hint: 'YYYY-MM-DD，不晚于今天', example: '2026-09-05' },
    { key: 'due', label: '到期日', required: true, hint: 'YYYY-MM-DD，不早于发票日期', example: '2026-10-05' },
    { key: 'currency', label: '币种', required: true, hint: '三位字母', example: 'CNY' },
    { key: 'originalAmount', label: '价税合计', hint: '留空同未付余额', example: '113000' },
    { key: 'taxAmount', label: '税额', hint: '专票税额，留空为 0', example: '13000' },
    { key: 'amount', label: '未付余额', required: true, hint: '截至启用日仍未付的金额', example: '60000' },
    { key: 'note', label: '备注', example: '已付 53000' },
  ],
};

const CONTACT_HEADER_ALIASES: Record<string, readonly string[]> = {
  contactName: ['联系人', '联系人姓名', '主联系人', '对接人', 'contactname', 'contactperson', 'contact', 'attn', 'attention'],
  contactRole: ['联系人岗位', '联系人职位', '岗位', '职位', '职务', 'contactrole', 'contacttitle', 'role', 'position', 'title'],
  contactEmail: ['联系人邮箱', '邮箱', '电子邮箱', '电邮', 'contactemail', 'email', 'emailaddress', 'mail'],
  contactPhone: ['联系人电话', '联系电话', '电话', '手机', '手机号', '座机', 'contactphone', 'phone', 'phonenumber', 'telephone', 'tel', 'mobile'],
};

const MIST_IMPORT_HEADER_ALIASES: Record<MistImportKind, Record<string, readonly string[]>> = {
  customer: {
    code: ['客户编码', '客户编号', '客户代码', '编码', '编号', 'customercode', 'customerno', 'customerid', 'clientcode', 'buyercode', 'accountcode', 'accountno', 'code'],
    name: ['客户名称', '客户名', '客户', '买方', '买手', '公司名称', '名称', 'customername', 'customer', 'buyername', 'buyer', 'clientname', 'client', 'companyname', 'accountname', 'name'],
    country: ['国家', '国家地区', '国家/地区', '国别', 'country', 'countryregion', 'region'],
    city: ['城市', '所在城市', 'city', 'location'],
    industry: ['行业', '所属行业', '客户类型', 'industry', 'sector', 'business'],
    owner: ['客户经理', '负责人', '业务员', '跟单员', '跟单', '归属人', 'owner', 'ownername', 'accountmanager', 'salesrep', 'salesperson', 'sales', 'merchandiser'],
    grade: ['等级', '客户等级', '级别', '评级', 'grade', 'tier', 'level', 'rating'],
    currency: ['结算币种', '币种', '默认币种', '货币', '币别', 'currency', 'settlementcurrency', 'curr', 'ccy'],
    terms: ['付款条款', '付款方式', '结算方式', '账期', 'paymentterms', 'paymentterm', 'terms', 'term'],
    incoterm: ['贸易术语', '贸易条款', '价格条款', '交货条款', 'incoterm', 'incoterms', 'tradeterm', 'tradeterms'],
    categories: ['主要品类', '品类', '主营品类', '产品品类', 'categories', 'category', 'productcategories', 'productlines'],
    since: ['合作起始日', '合作日期', '起始日期', '建档日期', 'since', 'customersince', 'startdate', 'cooperationsince'],
    creditLimit: ['信用额度', '授信额度', '额度', 'creditlimit', 'credit'],
    ...CONTACT_HEADER_ALIASES,
  },
  supplier: {
    code: ['供应商编码', '供应商编号', '供应商代码', '工厂编码', '编码', '编号', 'suppliercode', 'supplierno', 'supplierid', 'vendorcode', 'vendorno', 'factorycode', 'code'],
    name: ['供应商名称', '供应商名', '供应商', '工厂名称', '工厂', '厂商', '名称', 'suppliername', 'supplier', 'vendorname', 'vendor', 'factoryname', 'factory', 'companyname', 'name'],
    type: ['供应商类型', '工厂类型', '类型', '分类', 'suppliertype', 'vendortype', 'factorytype', 'suppliercategory', 'vendorcategory', 'type', 'category'],
    country: ['国家地区', '国家/地区', '国家', '地区', '国别', 'country', 'countryregion', 'region'],
    address: ['生产地址', '工厂地址', '地址', '详细地址', 'address', 'factoryaddress', 'location'],
    capabilities: ['生产能力', '主营业务', '主营产品', '擅长品类', '能力', 'capabilities', 'capability', 'products', 'specialty'],
    capacity: ['月产能', '产能', '月产量', 'capacity', 'monthlycapacity'],
    capacityUnit: ['产能单位', '单位', 'capacityunit', 'unit', 'uom'],
    leadDays: ['交付周期天', '交付周期', '生产周期', '交货周期', '交期', '货期', 'leaddays', 'leadtime', 'leadtimedays', 'productiondays'],
    note: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'memo'],
    ...CONTACT_HEADER_ALIASES,
  },
  product: {
    sku: ['公司产品编码', '产品编码', '产品编号', '款号', '品号', '货号', '布号', '编码', '编号', 'sku', 'skucode', 'skuno', 'productcode', 'itemcode', 'itemno', 'style', 'styleno', 'stylenumber', 'stylecode', 'article', 'articleno', 'fabricno', 'code'],
    name: ['名称', '产品名称', '品名', '商品名称', '款式名称', '面料名称', '描述', 'name', 'productname', 'itemname', 'stylename', 'description', 'desc'],
    category: ['类别', '产品类别', '品类', '分类', '类型', 'category', 'productcategory', 'type', 'itemtype'],
    season: ['季节', '季度', '季别', 'season', 'seasoncode', 'collection'],
    supplier: ['供应商', '供应商名称', '工厂', 'supplier', 'suppliername', 'vendor', 'vendorname', 'factory'],
    supplierCode: ['供应商货号', '供应商编码', '供应商编号', '工厂货号', '厂号', '原厂编号', 'suppliercode', 'vendorsku', 'vendorstyle', 'supplieritemno', 'supplierref', 'factoryref', 'millcode', 'millno'],
    composition: ['成分', '成份', '材质', '面料成分', 'composition', 'content', 'material', 'fibercontent'],
    specification: ['规格', '规格型号', '克重门幅', '纱支密度', 'specification', 'spec', 'specs', 'construction'],
    color: ['颜色', '色号', '花色', 'color', 'colour', 'colorway', 'colorcode', 'shade'],
    unit: ['单位', '计量单位', 'unit', 'uom', 'unitofmeasure'],
    cost: ['成本价', '成本单价', '成本', '采购价', '进价', 'cost', 'unitcost', 'costprice', 'purchaseprice'],
    currency: ['成本币种', '币种', '货币', '币别', 'currency', 'costcurrency', 'curr', 'ccy'],
    refPrice: ['参考售价', '售价', '销售价', '单价', '参考价', '报价', 'fob价', 'refprice', 'unitprice', 'price', 'sellingprice', 'saleprice', 'fobprice', 'quoteprice'],
    note: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'memo'],
  },
  openingReceivable: {
    customer: ['客户', '客户名称', '客户编码', '买方', 'customer', 'customername', 'customercode', 'buyer', 'client'],
    reference: ['原发票号', '发票号', '发票编号', 'ci号', '单据号', 'reference', 'invoiceno', 'invoicenumber', 'invoice', 'ci', 'cino', 'ref', 'refno'],
    issuedAt: ['开票日期', '发票日期', '单据日期', 'issuedat', 'issuedate', 'invoicedate', 'billingdate', 'date'],
    due: ['到期日', '到期日期', '应收日期', '付款到期日', 'due', 'duedate', 'maturitydate', 'paymentdue'],
    currency: ['币种', '货币', '币别', 'currency', 'curr', 'ccy'],
    originalAmount: ['票面金额', '原币金额', '发票金额', '总金额', 'originalamount', 'invoiceamount', 'totalamount', 'grossamount'],
    amount: ['未收余额', '未收金额', '应收余额', '余额', '欠款金额', 'amount', 'balance', 'openbalance', 'outstanding', 'outstandingamount', 'unpaidamount', 'receivable'],
    note: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'memo'],
  },
  openingPayable: {
    supplier: ['供应商', '供应商名称', '供应商编码', '工厂', 'supplier', 'suppliername', 'suppliercode', 'vendor', 'vendorname', 'factory'],
    invoiceNo: ['供应商发票号', '发票号', '发票编号', '票号', 'invoiceno', 'invoicenumber', 'supplierinvoiceno', 'vendorinvoiceno', 'billno', 'invoice', 'refno'],
    invoiceDate: ['发票日期', '开票日期', '单据日期', 'invoicedate', 'issuedate', 'billdate', 'date'],
    due: ['到期日', '到期日期', '应付日期', '付款到期日', 'due', 'duedate', 'maturitydate', 'paymentdue'],
    currency: ['币种', '货币', '币别', 'currency', 'curr', 'ccy'],
    originalAmount: ['价税合计', '票面金额', '发票金额', '总金额', 'originalamount', 'invoiceamount', 'totalamount', 'grossamount'],
    taxAmount: ['税额', '增值税额', '进项税额', 'taxamount', 'tax', 'vat', 'vatamount'],
    amount: ['未付余额', '未付金额', '应付余额', '余额', '欠付金额', 'amount', 'balance', 'openbalance', 'outstanding', 'outstandingamount', 'unpaidamount', 'payable'],
    note: ['备注', '说明', 'note', 'notes', 'remark', 'remarks', 'memo'],
  },
};

function normalizeMistImportHeader(raw: string, stripParens: boolean): string {
  let s = String(raw ?? '').replace(/^\uFEFF/, '').replace(/[*＊]/g, '');
  if (stripParens) {
    const stripped = s.replace(/\([^()]{1,40}\)|（[^（）]{1,40}）/g, '');
    if (stripped.trim()) s = stripped;
  }
  return s
    .replace(/[$€£¥￥\s_\u3000()（）:：#./／,，&-]+/g, '')
    .trim()
    .toLowerCase();
}

const MIST_IMPORT_HEADER_INDEX: Record<MistImportKind, Map<string, { key: string; priority: number }>> = (() => {
  const index = Object.create(null) as Record<MistImportKind, Map<string, { key: string; priority: number }>>;
  for (const kind of Object.keys(MIST_IMPORT_FIELDS) as MistImportKind[]) {
    const map = new Map<string, { key: string; priority: number }>();
    const aliasesByField = MIST_IMPORT_HEADER_ALIASES[kind];
    for (const field of MIST_IMPORT_FIELDS[kind]) {
      const candidates = [field.label, field.key, ...(aliasesByField[field.key] ?? [])];
      candidates.forEach((candidate, priority) => {
        for (const norm of [normalizeMistImportHeader(candidate, false), normalizeMistImportHeader(candidate, true)]) {
          if (!norm) continue;
          const prev = map.get(norm);
          if (!prev || priority < prev.priority) {
            map.set(norm, { key: field.key, priority });
          }
        }
      });
    }
    index[kind] = map;
  }
  return index;
})();

/** 表头（中英文名、简写别名或字段键）→ 字段键与匹配优先级；大小写无关，忽略星号、货币符号与括号说明。 */
export function mistImportHeaderMatch(kind: MistImportKind, header: string): { key: string; priority: number } | undefined {
  if (!hasOwn(MIST_IMPORT_FIELDS, kind)) return undefined;
  const lookup = MIST_IMPORT_HEADER_INDEX[kind];
  const raw = String(header ?? '');
  const exact = normalizeMistImportHeader(raw, false);
  if (exact && lookup.has(exact)) return lookup.get(exact);
  const stripped = normalizeMistImportHeader(raw, true);
  if (stripped && lookup.has(stripped)) return lookup.get(stripped);
  return undefined;
}

/** 表头（中文名、英文别名或字段键）→ 字段键；忽略大小写、首尾空格、星号、货币符号与括号说明。 */
export function mistImportHeaderKey(kind: MistImportKind, header: string): string | undefined {
  return mistImportHeaderMatch(kind, header)?.key;
}

type Command = { type: string; payload: any };
type Ctx = { members?: MistMemberDirectoryEntry[]; actorId?: string; can?: (permission: string) => boolean };
type Market = { suppliers: Array<{ id: string; code: string; name: string }> };

export const text = (row: MistImportRow, key: string) => String(row[key] ?? '').trim();
function importFail(message: string): never {
  throw new MistCommandError('VALIDATION', message);
}
function num(value: string, label: string, integer = false): number {
  if (!value) return 0;
  if (!/^(?:[1-9]\d{0,2}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(value)) {
    importFail(`${label}须为${integer ? '非负整数' : '非负数字'}`);
  }
  const v = value.replace(/,/g, '');
  if (integer && !/^\d+$/.test(v)) importFail(`${label}须为非负整数`);
  const n = Number(v);
  if (!Number.isFinite(n) || (integer && !Number.isSafeInteger(n))) {
    importFail(`${label}须为${integer ? '非负整数' : '非负数字'}`);
  }
  return n;
}
export function mistImportDate(value: string, label: string): string {
  if (!value) return '';
  const v = value.replace(/[./]/g, '-').replace(/-(\d)(?=-|$)/g, '-0$1');
  if (!isCalendarDay(v)) importFail(`${label}须为 YYYY-MM-DD`);
  return v;
}
function owner(ctx: Ctx, value: string): string {
  if (!value) { if (!ctx.actorId) importFail('无法确定客户经理'); return ctx.actorId; }
  const members = ctx.members || [];
  const byId = members.find(m => m.id === value);
  if (byId) return byId.id;
  const named = members.filter(m => m.name === value);
  if (named.length === 1) return named[0].id;
  if (named.length > 1) importFail(`客户经理“${value}”有重名成员，请改填账号`);
  importFail(`客户经理“${value}”不是本公司成员`);
}
const CATEGORY: Record<string, 'garment' | 'fabric' | 'trimming'> = { 成衣: 'garment', 服装: 'garment', garment: 'garment', 面料: 'fabric', fabric: 'fabric', 辅料: 'trimming', trimming: 'trimming', trim: 'trimming' };

function contact(kind: 'customer' | 'supplier', row: MistImportRow): Omit<Command['payload'], 'parentId'> | null {
  const name = text(row, 'contactName'), email = text(row, 'contactEmail'), phone = text(row, 'contactPhone'), role = text(row, 'contactRole');
  if (!name) { if (email || phone || role) importFail('填写了联系方式但缺少联系人姓名'); return null; }
  return { kind, name, role, email, phone, primary: true };
}

/** 把一行导入资料转成单条保存命令（不执行）。 */
export function mistImportRowCommand(kind: MistImportKind, row: MistImportRow, ctx: Ctx, market: Market): { command: Command; contact: ReturnType<typeof contact> } {
  if (kind === 'customer') {
    return { command: { type: 'market.customer.create', payload: { input: {
      code: text(row, 'code'), name: text(row, 'name'), country: text(row, 'country'), city: text(row, 'city'), industry: text(row, 'industry'),
      ownerId: owner(ctx, text(row, 'owner')), grade: text(row, 'grade'), currency: text(row, 'currency').toUpperCase(), terms: text(row, 'terms'),
      incoterm: text(row, 'incoterm').toUpperCase(), categories: text(row, 'categories'), since: mistImportDate(text(row, 'since'), '合作起始日'), creditLimit: num(text(row, 'creditLimit'), '信用额度'),
    } } }, contact: contact('customer', row) };
  }
  if (kind === 'supplier') {
    const service=isServiceSupplier({type:text(row,'type')});
    return { command: { type: 'market.supplier.save', payload: { input: {
      code: text(row, 'code'), name: text(row, 'name'), type: text(row, 'type'), country: text(row, 'country'), address: text(row, 'address'),
      capabilities: text(row, 'capabilities'), capacity: service?0:num(text(row, 'capacity'), '月产能'), capacityUnit: service?'':text(row, 'capacityUnit'), leadDays: service?0:num(text(row, 'leadDays'), '交付周期天', true),
      note: text(row, 'note'), fileIds: [],
    } } }, contact: contact('supplier', row) };
  }
  if (kind !== 'product') {
    throw new MistCommandError('VALIDATION', '导入类型无效');
  }
  const categoryText = text(row, 'category');
  const lowerCategory = categoryText.toLowerCase();
  const category = hasOwn(CATEGORY, lowerCategory) ? CATEGORY[lowerCategory] : hasOwn(CATEGORY, categoryText) ? CATEGORY[categoryText] : undefined;
  if (!category) importFail('类别须为 成衣 / 面料 / 辅料');
  const supplierText = text(row, 'supplier');
  let supplierId = '';
  if (supplierText) {
    if (typeof ctx.can === 'function' && !ctx.can('suppliers:read')) {
      throw new MistCommandError('FORBIDDEN', '导入关联供应商需要供应商查看权限', 403);
    }
    const lower = supplierText.toLowerCase();
    let hit = market.suppliers.find(s => s.code.toLowerCase() === lower);
    if (!hit) {
      const named = market.suppliers.filter(s => s.name === supplierText);
      if (named.length > 1) importFail(`供应商“${supplierText}”有重名记录，请改填供应商编码`);
      hit = named[0];
    }
    if (!hit) importFail(`供应商“${supplierText}”不存在，请先导入供应商`);
    supplierId = hit.id;
  }
  const cost = text(row, 'cost').replace(/,/g, '') || '0', refPrice = text(row, 'refPrice').replace(/,/g, '');
  return { command: { type: 'market.product.save', payload: { input: {
    sku: text(row, 'sku'), name: text(row, 'name'), category, season: text(row, 'season').toUpperCase(), supplierId, supplierCode: text(row, 'supplierCode'),
    composition: text(row, 'composition'), specification: text(row, 'specification'), color: text(row, 'color'), unit: text(row, 'unit'),
    cost, currency: (text(row, 'currency') || 'CNY').toUpperCase(), ...(refPrice ? { refPrice } : {}), sourceDevId: '', sourceVersionId: '', fileIds: [], note: text(row, 'note'),
  } } }, contact: null };
}

export function mistImportPermission(kind: unknown): string {
  if (kind === 'customer') return 'relations:write';
  if (kind === 'openingReceivable' || kind === 'openingPayable') return 'invoices:write';
  if (kind === 'supplier') return 'suppliers:write';
  if (kind === 'product') return 'products:write';
  throw new Error('导入类型无效');
}

/** 逐行执行 handle；任何一行不通过则抛出汇总错误（调用方的事务不提交，整批不生效）。 */
export function mistImportEach(kind: MistImportKind, rows: unknown, handle: (row: MistImportRow) => void, fail: (message: string) => never) {
  if (!hasOwn(MIST_IMPORT_FIELDS, kind)) fail('导入类型无效');
  if (!Array.isArray(rows) || !rows.length) fail('导入文件没有数据行');
  if ((rows as unknown[]).length > MIST_IMPORT_MAX_ROWS) fail(`一次最多导入 ${MIST_IMPORT_MAX_ROWS} 行，请分批`);
  const problems: string[] = [];
  let imported = 0;
  function rowFail(msg: string): never {
    throw new MistCommandError('VALIDATION', msg);
  }
  (rows as unknown[]).forEach((raw, index) => {
    const declared = raw && typeof raw === 'object' ? Number((raw as Record<string, unknown>).__row) : NaN;
    const line = Number.isInteger(declared) && declared > 1 ? declared : index + 2;
    try {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) rowFail('行格式无效');
      const row = Object.fromEntries(Object.entries(raw as Record<string, unknown>).map(([k, v]) => {
        if (v == null) return [k, ''] as const;
        if (typeof v === 'string') return [k, v] as const;
        if (typeof v === 'number') {
          if (!Number.isFinite(v)) return rowFail(`列“${k}”值格式无效`);
          return [k, String(v)] as const;
        }
        if (typeof v === 'boolean') return [k, String(v)] as const;
        return rowFail(`列“${k}”值格式无效`);
      }));
      const missing = MIST_IMPORT_FIELDS[kind].filter(f => f.required && !(kind==='supplier' && isServiceSupplier({type:text(row,'type')}) && ['capacity','capacityUnit','leadDays'].includes(f.key)) && !text(row, f.key)).map(f => f.label);
      if (missing.length) rowFail(missing.join('、') + '未填写');
      handle(row);
      imported++;
    } catch (error) {
      if (error instanceof MistCommandError) {
        const detail = error.message;
        const linePrefix = `第 ${line} 行`;
        const formatted = detail.startsWith(linePrefix) ? detail : `${linePrefix}：${detail}`;
        if (error.code === 'FORBIDDEN' || error.code === 'UNAUTHORIZED' || error.code === 'LIMIT_EXCEEDED') {
          throw new MistCommandError(error.code, formatted, error.status);
        }
        problems.push(formatted);
      } else {
        problems.push(`第 ${line} 行：导入数据格式异常，请核对该行内容后重试`);
      }
    }
  });
  if (problems.length) fail(`导入未执行，共 ${problems.length} 行不通过（行号按表格计，第 1 行为表头）：\n${problems.slice(0, 30).join('\n')}${problems.length > 30 ? `\n……另有 ${problems.length - 30} 行` : ''}`);
  return { imported };
}

/** 客户 / 供应商 / 产品：每行按单条市场保存命令执行。run 执行单条市场命令并返回其结果。 */
export function mistImportRun(kind: MistImportKind, rows: unknown, ctx: Ctx, market: Market, run: (command: Command) => { id?: string; customerId?: string }, fail: (message: string) => never) {
  if (!['customer', 'supplier', 'product'].includes(kind)) fail('导入类型无效');
  return mistImportEach(kind, rows, row => {
    const { command, contact: person } = mistImportRowCommand(kind, row, ctx, market);
    const result = run(command);
    const parentId = kind === 'customer' ? result.customerId : result.id;
    if (person && parentId) run({ type: 'market.contact.save', payload: { ...person, parentId } });
  }, fail);
}
