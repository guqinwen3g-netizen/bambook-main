import { addToMap, addToMapRounded } from './numericMap';
import {isCalendarDay} from './mistBusinessClock';
import {fixedShipmentReceivableDueProblem,shipmentReceivableDueCondition} from './mistTradeTerms';
/**
 * P1-3 document generation. Builds frozen snapshots from current business records and applies the generate commands.
 *
 * - `fulfillment.documents.generate` (shipment documents, `customs:write`): creates or refreshes a draft of an own document
 *   type for one shipment (CI per order), fills number, title and content from the records, renders the PDF and attaches it.
 *   CI/PL drafts generated here are issued through the existing `fulfillment.documents.issue`, which keeps the receivable rule.
 * - `order.document.generate` (`orders:write`): proforma invoice or sales contract from the approved order snapshot.
 * - `market.lookbook.document` (`marketing:write`): PDF of a prepared lookbook from its product snapshots.
 * - `fulfillment.documents.bl` (`customs:write`): B/L facts on an external BL draft (number, release form, originals,
 *   SI link, draft confirmation and telex / seaway release).
 * Content always comes from the server; a payload carrying content is refused.
 */
import { MistCommandError, declaredLineAmountMinor, lineAmountMinor, mistMoneyMinor } from './mistWorkspacePure';
import type { MistCompanyProfile, MistContext, MistState, MistOrder, MistOrderLine } from './mistWorkspace';
import type { FulfillmentDocument, FulfillmentShipment } from './mistFulfillment';
import { mistBusinessDate as platformBusinessDate } from './mistBusinessClock';
import { customsItemsStale, draftCustomsDeclaration } from './mistCustomsDeclaration';
import { breakdownSummary, fabricSpecText, type OrderLineBreakdown } from './mistOrderBreakdown';
import {canonicalPackingSkus,countPackingPackages,packingSkuError,packingFabricColorError} from './mistPackingBreakdown';
import { readLetterOfCredits } from './mistLetterOfCredit';
import { replacementDeclaredUnitPrice } from './mistClaimReplacement';
import { amountInWords, generatedDocContent, generatedDocFingerprint, GENERATED_DOCUMENT_TEMPLATE_VERSION, issuerOf, money2, qtyText, type Bilingual, type GeneratedDocArtifact, type GeneratedDocRecord, type GeneratedDocSnapshot } from './mistGeneratedDocument';
import { DOCUMENT_TYPE_LABEL, isOwnDocumentType, PER_ORDER_TYPES, POST_DEPARTURE_TYPES, BL_KIND_LABEL, type BillOfLadingDetails, type BillOfLadingKind, type OwnDocumentType } from './mistDocumentTypes';
import { isDomesticOrder, isDomesticShipment } from './mistDomesticTrade';
import type { MarketLookbook } from './mistMarket';

export type DocumentGenerationCommand =
  | { type: 'fulfillment.documents.generate'; payload: { shipmentId: string; type: OwnDocumentType; orderId?: string; dueDate?: string; externalRef?: string } }
  | { type: 'fulfillment.documents.bl'; payload: { id: string; blNo: string; kind: BillOfLadingKind; originals: number; siDocumentId?: string; confirmDraft?: string; release?: string } }
  | { type: 'order.document.generate'; payload: { orderId: string; kind: 'PI' | 'SC'; sealId?: string; sealReason?: string } }
  | { type: 'market.lookbook.document'; payload: { id: string } };
export const DOCUMENT_GENERATION_COMMANDS = ['fulfillment.documents.generate', 'fulfillment.documents.bl', 'order.document.generate', 'market.lookbook.document'] as const;
export const GENERATING_COMMANDS: ReadonlySet<string> = new Set(['fulfillment.documents.generate', 'order.document.generate', 'market.lookbook.document']);
export const documentGenerationPermission = (command: DocumentGenerationCommand) => command.type === 'order.document.generate' ? 'orders:write' : command.type === 'market.lookbook.document' ? 'marketing:write' : 'customs:write';
export const ORDER_DOCUMENT_LABEL = { PI: { zh: '形式发票', en: 'PROFORMA INVOICE' }, SC: { zh: '销售合同', en: 'SALES CONTRACT' } } as const;
export type OrderDocumentRecord = GeneratedDocRecord & { orderKind: 'PI' | 'SC'; version: number };

const fail = (message: string, code = 'PRECONDITION'): never => { throw new MistCommandError(code, message); };
const text = (v: unknown, label: string, max = 2000) => typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : fail(`${label}未填写或格式无效`, 'VALIDATION');
const optionalExternalRef = (v: unknown): string | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string') return fail('外部/自编发票号未填写或格式无效', 'VALIDATION');
  if (v.length > 80) return fail('外部/自编发票号不能超过 80 字', 'VALIDATION');
  return v.trim();
};
const r4 = (n: number) => Math.round(n * 10000) / 10000, r2 = (n: number) => Math.round(n * 100) / 100;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
function toUnits4(n: number): bigint {
  if (!Number.isFinite(n)) fail('数量、重量或体积数值无效', 'VALIDATION');
  const s = n.toString();
  const fixed = /[eE]/.test(s) ? n.toFixed(8) : s;
  if (!/^-?\d+(?:\.\d+)?$/.test(fixed)) fail('数量、重量或体积数值超出支持范围', 'VALIDATION');
  const negative = fixed.startsWith('-');
  const unsigned = negative ? fixed.slice(1) : fixed;
  const [whole = '0', frac = ''] = unsigned.split('.');
  const padded = frac.padEnd(5, '0');
  const base = BigInt(whole) * BigInt(10000) + BigInt(padded.slice(0, 4));
  const rounded = Number(padded[4] || '0') >= 5 ? base + BigInt(1) : base;
  if (rounded > MAX_SAFE_BIGINT) fail('数量、重量或体积数值超出支持范围', 'VALIDATION');
  return negative ? -rounded : rounded;
}
function roundUnits4To2(u: bigint): bigint {
  const negative = u < BigInt(0);
  const abs = negative ? -u : u;
  const rounded = (abs + BigInt(50)) / BigInt(100);
  return negative ? -rounded : rounded;
}
const sumUnits4 = (values: number[]): bigint => values.reduce((acc, v) => acc + toUnits4(v), BigInt(0));
function fromUnits4(u: bigint): number {
  const abs = u < BigInt(0) ? -u : u;
  if (abs > MAX_SAFE_BIGINT) fail('数量、重量或体积汇总超出支持范围', 'VALIDATION');
  return Number(u) / 10000;
}
function fromUnits2(u: bigint): number {
  const abs = u < BigInt(0) ? -u : u;
  if (abs > MAX_SAFE_BIGINT) fail('重量汇总超出支持范围', 'VALIDATION');
  return Number(u) / 100;
}
const exact = (payload: unknown, keys: string[]) => { if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(k => !keys.includes(k))) fail('单据内容只能由服务端按业务记录生成', 'VALIDATION'); };
const EN_TITLE: Record<OwnDocumentType, string> = { CI: 'COMMERCIAL INVOICE', PL: 'PACKING LIST', SO: 'BOOKING REQUEST', SI: 'SHIPPING INSTRUCTIONS', DN: 'SHIPMENT NOTICE', SA: 'SHIPPING ADVICE', BC: "BENEFICIARY'S CERTIFICATE", DFT: 'BILL OF EXCHANGE', CD: 'EXPORT DECLARATION DRAFT', CDA: 'CUSTOMS POWER OF ATTORNEY' };
const ZH_TITLE: Record<OwnDocumentType, string> = { CI: '商业发票', PL: '装箱单', SO: '订舱委托书', SI: '提单补料', DN: '出货通知', SA: '装船通知', BC: '受益人证明', DFT: '汇票', CD: '报关单草稿', CDA: '报关委托书' };
const PREFIX: Record<OwnDocumentType, string> = { CI: 'CI', PL: 'PL', SO: 'SO', SI: 'SI', DN: 'DN', SA: 'SA', BC: 'BC', DFT: 'DFT', CD: 'CD', CDA: 'CDA' };
const MODE: Record<FulfillmentShipment['mode'], { readonly zh: string; readonly en: string }> = { sea: { zh: '海运', en: 'By sea' }, air: { zh: '空运', en: 'By air' }, land: { zh: '汽运 / 陆运', en: 'By land' }, domestic: { zh: '国内物流', en: 'Domestic delivery' } };

const lineOf = (root: MistState, id: string) => root.orderLines.find(l => l.id === id) as (MistOrderLine & { breakdown?: OrderLineBreakdown }) | undefined;
const shipmentOrders = (root: MistState, s: FulfillmentShipment) => [...new Set(s.lines.map(l => l.orderId))].map(id => root.orders.find(o => o.id === id)).filter(Boolean) as MistOrder[];
const shipmentLcs = (root: MistState, s: FulfillmentShipment) => {
  const lcEligibleOrderIds = new Set(
    shipmentOrders(root, s)
      .filter(order => order.governance?.contract?.paymentMethod === 'LC' && !order.replacementSource)
      .map(order => order.id),
  );
  if (!lcEligibleOrderIds.size) return [];
  return readLetterOfCredits(root).filter(lc => !lc.cancelled && lc.orderIds.some(orderId => lcEligibleOrderIds.has(orderId)));
};
const lcFor = (root: MistState, s: FulfillmentShipment) => {
  const credits = shipmentLcs(root, s);
  return credits.length === 1 ? credits[0] : undefined;
};
const lcForOrder = (root: MistState, order: MistOrder) => {
  if (order.governance?.contract?.paymentMethod !== 'LC' || order.replacementSource) return undefined;
  const credits = readLetterOfCredits(root).filter(credit => !credit.cancelled && credit.orderIds.includes(order.id));
  return credits.length === 1 ? credits[0] : undefined;
};
const packingOf = (root: MistState, s: FulfillmentShipment) => root.fulfillment.packing.filter(p => p.shipmentId === s.id);
function packingTotals(root: MistState, s: FulfillmentShipment, orderId?: string) {
  const lineIds=orderId?new Set(s.lines.filter(line=>line.orderId===orderId).map(line=>line.lineId)):null;
  const rows = packingOf(root, s).filter(row=>!lineIds||lineIds.has(row.lineId));
  return { packages: countPackingPackages(rows), net: fromUnits2(roundUnits4To2(sumUnits4(rows.map(r => r.netWeight)))), gross: fromUnits2(roundUnits4To2(sumUnits4(rows.map(r => r.grossWeight)))), volume: fromUnits4(sumUnits4(rows.map(r => r.volume))) };
}
/** Unit price for the CI of an order on this shipment: the order line price, or the reviewed declared value for a replacement. */
const unitPriceOf = (root: MistState, s: FulfillmentShipment, order: MistOrder, lineId: string) => order.replacementSource ? replacementDeclaredUnitPrice(root, s.id, order.id, lineId)! : lineOf(root, lineId)!.price;
const consigneeParty = (s: FulfillmentShipment) => ({ label: { zh: '收货人', en: 'Consignee' }, name: s.consignee, detail: '' });
const buyerParty = (root: MistState, s: FulfillmentShipment) => { const c = root.customers.find(x => x.id === s.customerId); return { label: { zh: '买方', en: 'Buyer' }, name: s.customer, detail: [c?.city, c?.country].filter(Boolean).join(', ') }; };
const transportFacts = (s: FulfillmentShipment) => [
  { label: { zh: '运输方式', en: 'Mode' }, value: MODE[s.mode].zh + ' / ' + MODE[s.mode].en },
  { label: { zh: '起运港', en: 'Port of loading' }, value: s.portOfLoading },
  { label: { zh: '目的港', en: 'Port of discharge' }, value: s.portOfDischarge },
  { label: { zh: '贸易术语', en: 'Incoterm' }, value: s.incoterm },
  ...(s.booking ? [{ label: { zh: '订舱号', en: 'Booking no.' }, value: s.booking }] : []),
  ...(s.plannedDate ? [{ label: { zh: '计划出运日', en: 'Planned date' }, value: s.plannedDate }] : []),
];
/** CI specifications describe this physical batch, never the full contract ratio.
 * Before complete detailed packing, keep only non-quantity fabric specifications. */
function shipmentLineDetail(root:MistState,s:FulfillmentShipment,source:FulfillmentShipment['lines'][number],line:MistOrderLine&{breakdown?:OrderLineBreakdown}){
  const spec=line.breakdown;if(!spec)return '';
  const rows=packingOf(root,s).filter(row=>row.lineId===source.lineId&&(row.productionId||'')===(source.productionId||''));
  const complete=rows.length>0&&r4(rows.reduce((sum,row)=>sum+row.quantity,0))===r4(source.quantity);
  if(spec.kind==='fabric'){
    if(!complete||rows.some(row=>packingFabricColorError(root,line.id,row.fabricColor)))return fabricSpecText(spec);
    const normalize=(value:string)=>value.normalize('NFC').trim().toLowerCase();
    const actual=spec.rows.map(color=>({color:color.color,quantity:r4(rows.filter(row=>normalize(row.fabricColor||'')===normalize(color.color)).reduce((sum,row)=>sum+row.quantity,0))})).filter(row=>row.quantity>0);
    return breakdownSummary({...spec,rows:actual},line.unit);
  }
  if(!complete||rows.some(row=>packingSkuError(root,line.id,row.quantity,row.assortment)))return '';
  const cells=canonicalPackingSkus(root,line.id,rows.flatMap(row=>row.assortment||[]));
  const colors=spec.rows.map(color=>{
    const sizes=spec.sizes.map(size=>({size,quantity:cells.filter(cell=>cell.color===color.color&&cell.size===size).reduce((sum,cell)=>sum+cell.quantity,0)})).filter(cell=>cell.quantity>0);
    return sizes.length?`${color.color}：${sizes.map(cell=>`${cell.size} ${qtyText(cell.quantity)}`).join(' / ')}`:'';
  }).filter(Boolean);
  return colors.join('；')+`（合计 ${qtyText(source.quantity)} ${line.unit}）`;
}
function goodsLines(root: MistState, s: FulfillmentShipment, orderId?: string) {
  return s.lines.filter(l => !orderId || l.orderId === orderId).map(l => {
    const line = lineOf(root, l.lineId), order = root.orders.find(o => o.id === l.orderId);
    if (!line || !order) return fail('出运明细的订单条目不可用');
    return { order, line, quantity: l.quantity, detail: shipmentLineDetail(root,s,l,line) };
  });
}
/** External goods names keep the identifier separate from specifications. */
const externalGoodsName = (line: Pick<MistOrderLine, 'name' | 'nameEn'>) => line.nameEn?.trim() ? `${line.nameEn.trim()} / ${line.name}` : line.name;
const normCurrency = (v?: string) => (v || '').trim().toUpperCase();
const normAccountNo = (v?: string) => (v || '').replace(/\s+/g, '');
const matchesProfileBank = (account: { bankName: string; accountNo: string }, profile?: MistCompanyProfile) =>
  Boolean(
    profile &&
    account.bankName.trim() &&
    account.bankName.trim() === (profile.bankName || '').trim() &&
    normAccountNo(account.accountNo) &&
    normAccountNo(account.accountNo) === normAccountNo(profile.bankAccount),
  );
type SellerBankDetails = { beneficiary: string; bankName: string; bankAddress: string; accountNo: string; swift: string };
/** Resolve seller remittance bank account for this document currency (active same-currency ledger account first, then currency-compatible companyProfile fallback). */
function sellerBankForCurrency(root: MistState, currency: string): SellerBankDetails | null {
  const profile = root.settings.companyProfile;
  const target = normCurrency(currency);
  const beneficiary = profile?.englishName?.trim() || profile?.legalName?.trim() || '';
  const allAccounts = root.bankAccounts || [];
  const active = allAccounts
    .filter(a => !a.closed && normCurrency(a.currency) === target)
    .sort((a, b) => a.code.localeCompare(b.code));
  if (active.length) {
    const preferred = active.find(a => matchesProfileBank(a, profile)) || active[0];
    const matchedProfile = matchesProfileBank(preferred, profile);
    const bankName = preferred.bankName.trim();
    const accountNo = preferred.accountNo.trim();
    if (!bankName && !accountNo) return null;
    return {
      beneficiary: beneficiary || preferred.name.trim(),
      bankName,
      bankAddress: matchedProfile ? (profile?.bankAddress?.trim() || '') : '',
      accountNo,
      swift: matchedProfile ? (profile?.swift?.trim() || '') : '',
    };
  }
  if (!profile) return null;
  const bankName = (profile.bankName || '').trim();
  const bankAddress = (profile.bankAddress || '').trim();
  const accountNo = (profile.bankAccount || '').trim();
  const swift = (profile.swift || '').trim();
  if (!bankName && !accountNo) return null;
  const profileCurrency = normCurrency(profile.defaultCurrency);
  if (profileCurrency) {
    if (profileCurrency !== target) return null;
  } else if (allAccounts.length > 0) {
    return null;
  }
  if (accountNo && allAccounts.some(a => a.closed && normCurrency(a.currency) === target && normAccountNo(a.accountNo) === normAccountNo(accountNo))) {
    return null;
  }
  return { beneficiary, bankName, bankAddress, accountNo, swift };
}
function sellerBankParagraph(bank: SellerBankDetails): { title: Bilingual; text: string } {
  const lines = [
    bank.beneficiary ? `收款人 / Beneficiary: ${bank.beneficiary}` : '',
    bank.bankName ? `开户行 / Bank: ${bank.bankName}` : '',
    bank.bankAddress ? `银行地址 / Bank address: ${bank.bankAddress}` : '',
    bank.accountNo ? `账号 / Account No.: ${bank.accountNo}` : '',
    bank.swift ? `SWIFT / BIC: ${bank.swift}` : '',
  ].filter(Boolean);
  return { title: { zh: '收款银行信息', en: 'Beneficiary bank details' }, text: lines.join('\n') };
}
export function declaredPriceText(price: number): string {
  return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}
function ciSnapshot(root: MistState, s: FulfillmentShipment, order: MistOrder, externalRef = '') {
  const lines = goodsLines(root, s, order.id);
  const rows = lines.map(g => {
    const price = unitPriceOf(root, s, order, g.line.id);
    const minor = order.replacementSource ? declaredLineAmountMinor(g.quantity, price) : lineAmountMinor(g.quantity, price);
    const priceLabel = order.replacementSource ? declaredPriceText(price) : money2(price);
    return { style: g.line.style, desc: externalGoodsName(g.line) + (g.detail ? '\n' + g.detail : ''), qty: `${qtyText(g.quantity)} ${g.line.unit}`, price: priceLabel, amount: money2(minor / 100), _minor: minor };
  });
  const totalMinor = rows.reduce((n, r) => n + r._minor, 0);
  if (!Number.isSafeInteger(totalMinor)) fail('金额超出支持范围', 'VALIDATION');
  const total = totalMinor / 100, pack = packingTotals(root, s, order.id);
  const contract = order.governance?.contract, creditOrder = contract?.paymentMethod === 'LC' && !order.replacementSource;
  const lc = lcForOrder(root, order);
  const payment = creditOrder
    ? lc ? lc.availableBy === 'sight' ? '即期信用证 / L/C at sight' : `远期信用证 / L/C usance · ${lc.usanceDays} days` : '按信用证条款付款 / Payment by letter of credit'
    : contract?.paymentMethod ? [contract.paymentMethod, contract.paymentNote].filter(Boolean).join(' · ') : '';
  const trimmedRef = externalRef.trim();
  return {
    parties: [buyerParty(root, s), consigneeParty(s)], total,
    facts: [
      ...(trimmedRef ? [{ label: { zh: '外部发票号', en: 'External invoice no.' }, value: trimmedRef }] : []),
      { label: { zh: '订单 / 合同号', en: 'Order / Contract' }, value: [order.code, order.governance?.contract.poNumber].filter(Boolean).join(' · ') }, ...transportFacts(s), { label: { zh: '币种', en: 'Currency' }, value: order.currency },
      ...(order.replacementSource ? [{ label: { zh: '货值用途', en: 'Value purpose' }, value: '免费补发，无需付款。仅供报关估值。 / Free replacement, no charge. Value for customs purposes only.' }] : []),
      ...(payment ? [{ label: { zh: '付款方式', en: 'Payment' }, value: payment }] : []),
      ...(lc ? [{ label: { zh: '信用证号', en: 'L/C no.' }, value: `${lc.lcNo} · ${lc.issuingBank}` }] : []),
      ...(pack.packages ? [{ label: { zh: s.domain === 'fabric' ? '卷 / 件数 / 毛净重' : '箱数 / 毛净重', en: 'Packages / Weights' }, value: `${pack.packages} · N.W. ${money2(pack.net)} kg · G.W. ${money2(pack.gross)} kg` }] : [])],
    table: { columns: [{ key: 'style', label: { zh: '款号', en: 'Style' } }, { key: 'desc', label: { zh: '品名 / 规格', en: 'Description' } }, { key: 'qty', label: { zh: '数量', en: 'Quantity' }, num: true }, { key: 'price', label: { zh: `单价 ${order.currency}`, en: 'Unit price' }, num: true }, { key: 'amount', label: { zh: `金额 ${order.currency}`, en: 'Amount' }, num: true }],
      rows: rows.map(({ _minor, ...r }) => r), totals: { amount: `${order.currency} ${money2(total)}` } },
    amountInWords: amountInWords(total, order.currency),
  };
}
/** 装箱单按行业惯例合并连续且内容完全相同的箱号段（如 1-100、CTN01-CTN03），数量与毛净重、体积按段合计；
 * 已含连字符/区间分隔符或层级子箱号（如 1-1、1-2、CTN1-1、1/1、1.1）不合并，避免拼接出畸变箱号段。 */
function cartonRanges<R extends { lineId: string; productionId?: string; carton: string; quantity: number; netWeight: number; grossWeight: number; volume: number }>(items: Array<{ row: R; detail: string }>) {
  const split = (label: string) => {
    const trimmed = label.trim();
    if (!trimmed || /[-–—~～/]/.test(trimmed)) return null;
    const m = trimmed.match(/^([^\d]*)(\d+)$/);
    if (!m) return null;
    const num = Number(m[2]);
    if (!Number.isSafeInteger(num)) return null;
    return { prefix: m[1], digits: m[2], num };
  };
  const out: Array<{ row: R; detail: string; first: string; last: string; count: number }> = [];
  for (const item of items) {
    const prev = out[out.length - 1], r = item.row, cur = split(r.carton), last = prev ? split(prev.last) : null;
    const padCompatible = Boolean(cur && last && !((cur.digits.startsWith('0') || last.digits.startsWith('0')) && cur.digits.length !== last.digits.length));
    if (prev && cur && last && padCompatible && cur.prefix === last.prefix && last.num + 1 === cur.num && prev.row.lineId === r.lineId && (prev.row.productionId || '') === (r.productionId || '') && prev.detail === item.detail
      && prev.row.quantity === r.quantity && prev.row.netWeight === r.netWeight && prev.row.grossWeight === r.grossWeight && prev.row.volume === r.volume) { prev.last = r.carton.trim(); prev.count += 1; continue; }
    out.push({ ...item, first: r.carton.trim(), last: r.carton.trim(), count: 1 });
  }
  return out;
}
function plSnapshot(root: MistState, s: FulfillmentShipment) {
  const rows = packingOf(root, s);
  if (!rows.length) fail('请先登记装箱分配');
  const pack = packingTotals(root, s), fabric = s.domain === 'fabric';
  return {
    parties: [buyerParty(root, s), consigneeParty(s)],
    facts: [...transportFacts(s), { label: { zh: fabric ? '件数' : '箱数', en: 'Packages' }, value: String(pack.packages) }],
    table: { columns: [{ key: 'carton', label: fabric ? { zh: '卷 / 包号', en: 'Roll / Bale' } : { zh: '箱号', en: 'Carton' } }, { key: 'style', label: { zh: '款号 / 品名', en: 'Style / Description' } }, { key: 'detail', label: { zh: fabric ? '颜色' : '分色分码', en: fabric ? 'Colour' : 'Assortment' } }, { key: 'qty', label: { zh: '数量', en: 'Quantity' }, num: true }, { key: 'nw', label: { zh: '净重 kg', en: 'N.W.' }, num: true }, { key: 'gw', label: { zh: '毛重 kg', en: 'G.W.' }, num: true }, { key: 'cbm', label: { zh: '体积 m³', en: 'CBM' }, num: true }],
      rows: cartonRanges(rows.map(r => ({ row: r, detail: r.fabricColor || (r.assortment || []).filter(a => a.quantity > 0).map(a => `${a.color} ${a.size}×${a.quantity}`).join(' / ') }))).map(({ row: r, detail, first, last, count }) => { const line = lineOf(root, r.lineId), unit = line?.unit || '', spec = fabric && line?.breakdown?.kind === 'fabric' ? fabricSpecText(line.breakdown) : '', cnt = BigInt(count), q = fromUnits4(toUnits4(r.quantity) * cnt), nw = fromUnits2(roundUnits4To2(toUnits4(r.netWeight) * cnt)), gw = fromUnits2(roundUnits4To2(toUnits4(r.grossWeight) * cnt)), cbm = fromUnits4(toUnits4(r.volume) * cnt); return { carton: count > 1 ? `${first}-${last}` : r.carton, style: `${line?.style || ''} ${line ? externalGoodsName(line) : ''}`.trim() + (spec ? '\n' + spec : ''), detail, qty: count > 1 ? `${qtyText(q)} ${unit} (${count} × ${qtyText(r.quantity)})` : `${qtyText(r.quantity)} ${unit}`, nw: money2(nw), gw: money2(gw), cbm: qtyText(cbm) }; }),
      totals: { qty: [...new Set(rows.map(r => lineOf(root, r.lineId)?.unit || ''))].map(u => `${qtyText(fromUnits4(sumUnits4(rows.filter(r => (lineOf(root, r.lineId)?.unit || '') === u).map(r => r.quantity))))} ${u}`).join(' / '), nw: money2(pack.net), gw: money2(pack.gross), cbm: qtyText(pack.volume) } },
  };
}
function cargoTable(root: MistState, s: FulfillmentShipment) {
  const pack = packingTotals(root, s);
  return { columns: [{ key: 'style', label: { zh: '款号', en: 'Style' } }, { key: 'desc', label: { zh: '品名', en: 'Description' } }, { key: 'qty', label: { zh: '数量', en: 'Quantity' }, num: true }],
    rows: goodsLines(root, s).map(g => ({ style: g.line.style, desc: externalGoodsName(g.line), qty: `${qtyText(g.quantity)} ${g.line.unit}` })),
    totals: pack.packages ? { desc: `${pack.packages} PKGS · N.W. ${money2(pack.net)} kg · G.W. ${money2(pack.gross)} kg · ${qtyText(pack.volume)} m³` } : undefined };
}
function shipmentDocContent(root: MistState, s: FulfillmentShipment, type: OwnDocumentType, order: MistOrder | undefined, dueDate: string, externalRef = ''): Pick<GeneratedDocSnapshot, 'parties' | 'facts' | 'table' | 'paragraphs' | 'amountInWords'> & { total?: number } {
  const c = root.settings.companyProfile!, lc = lcFor(root, s), forwarder = { label: { zh: '货代 / 承运人', en: 'Forwarder / Carrier' }, name: '', detail: '' };
  const shipper = { label: { zh: '发货人', en: 'Shipper' }, name: c.englishName || c.legalName, detail: c.englishAddress || c.address || '' };
  const bl = root.fulfillment.documents.find(d => d.shipmentId === s.id && d.type === 'BL' && d.status !== 'void') as (FulfillmentDocument & { bl?: BillOfLadingDetails }) | undefined;
  switch (type) {
    case 'CI': {
      const ci = ciSnapshot(root, s, order!, externalRef);
      const creditOrder = order!.governance?.contract?.paymentMethod === 'LC' && !order!.replacementSource;
      const sellerBank = !order!.replacementSource && !creditOrder && ci.total > 0 ? sellerBankForCurrency(root, order!.currency) : null;
      return {
        ...ci,
        paragraphs: [
          ...(dueDate ? [{ title: { zh: '付款期限', en: 'Payment due' }, text: dueDate }] : []),
          ...(sellerBank ? [sellerBankParagraph(sellerBank)] : []),
        ],
      };
    }
    case 'PL': return { ...plSnapshot(root, s), paragraphs: [] };
    case 'SO': return { parties: [shipper, forwarder], facts: [...transportFacts(s), { label: { zh: '收货人', en: 'Consignee' }, value: s.consignee }], table: cargoTable(root, s), paragraphs: [{ title: { zh: '订舱要求', en: 'Requirements' }, text: s.note || '请按上述货物与航线安排舱位并回传订舱确认。' }] };
    case 'SI': { if (shipmentLcs(root, s).length > 1) return fail('本票关联多张有效信用证，请拆票或核对唯一信用证后再生成单据'); return { parties: [shipper, consigneeParty(s)], facts: [...transportFacts(s), ...(lc ? [{ label: { zh: '信用证号', en: 'L/C no.' }, value: lc.lcNo }] : []), ...(bl?.bl ? [{ label: { zh: '提单类型 / 正本份数', en: 'B/L type / Originals' }, value: `${BL_KIND_LABEL[bl.bl.kind]} · ${bl.bl.originals}` }] : [])], table: cargoTable(root, s), paragraphs: [{ title: { zh: '通知人', en: 'Notify party' }, text: s.consignee }, ...(lc?.documentsRequired ? [{ title: { zh: '信用证单据要求', en: 'L/C documents required' }, text: lc.documentsRequired }] : [])] }; }
    case 'DN': return { parties: [buyerParty(root, s), consigneeParty(s)], facts: transportFacts(s), table: cargoTable(root, s), paragraphs: [{ text: `We are pleased to advise that the goods listed below are ready for shipment as ${s.code}.` }] };
    case 'SA': { if (shipmentLcs(root, s).length > 1) return fail('本票关联多张有效信用证，请拆票或核对唯一信用证后再生成单据'); const dep = s.departedAt ? platformBusinessDate(s.departedAt) : ''; return { parties: [buyerParty(root, s), consigneeParty(s)], facts: [...transportFacts(s), ...(dep ? [{ label: { zh: '实际离港', en: 'Departed' }, value: dep }] : []), ...(bl?.bl?.blNo ? [{ label: { zh: '提单号', en: 'B/L no.' }, value: bl.bl.blNo }] : []), ...(lc ? [{ label: { zh: '信用证号', en: 'L/C no.' }, value: lc.lcNo }] : [])], table: cargoTable(root, s), paragraphs: [{ text: `We hereby advise that the above goods have been shipped${dep ? ' on ' + dep : ''}.` }] }; }
    case 'BC': { const matchedLcs = shipmentLcs(root, s); if (matchedLcs.length > 1) return fail('本票关联多张有效信用证，请拆票或核对唯一信用证后再生成受益人证明'); if (!lc) return fail('本票没有对应的有效信用证，无需受益人证明'); return { parties: [{ label: { zh: '开证行', en: 'Issuing bank' }, name: lc.issuingBank, detail: '' }, { label: { zh: '受益人', en: 'Beneficiary' }, name: c.englishName || c.legalName, detail: c.englishAddress || '' }], facts: [{ label: { zh: '信用证号', en: 'L/C no.' }, value: lc.lcNo }, ...transportFacts(s)], paragraphs: [{ title: { zh: '证明', en: 'Certificate' }, text: `WE HEREBY CERTIFY THAT ONE SET OF NON-NEGOTIABLE SHIPPING DOCUMENTS FOR SHIPMENT ${s.code} HAS BEEN SENT TO THE APPLICANT ${s.customer.toUpperCase()} AS REQUIRED UNDER L/C ${lc.lcNo}.` }] }; }
    case 'DFT': {
      if (order!.governance?.contract.kind === 'internal' || order!.replacementSource) return fail('内部或免费补发订单不生成汇票');
      const ci = ciSnapshot(root, s, order!), ciDoc = root.fulfillment.documents.find(d => d.shipmentId === s.id && d.orderId === order!.id && d.type === 'CI' && d.status === 'issued');
      const dftLc = lcForOrder(root, order!);
      const usance = dftLc?.availableBy === 'usance' ? `AT ${dftLc.usanceDays} DAYS AFTER SIGHT` : 'AT SIGHT';
      return { parties: [{ label: { zh: '付款人', en: 'Drawee' }, name: dftLc ? dftLc.issuingBank : s.customer, detail: '' }, { label: { zh: '出票人', en: 'Drawer' }, name: c.englishName || c.legalName, detail: '' }],
        facts: [{ label: { zh: '金额', en: 'Amount' }, value: `${order!.currency} ${money2(ci.total)}` }, { label: { zh: '期限', en: 'Tenor' }, value: usance }, ...(dftLc ? [{ label: { zh: '信用证号', en: 'Drawn under L/C' }, value: `${dftLc.lcNo} · ${dftLc.issuingBank}` }] : []), ...(ciDoc ? [{ label: { zh: '发票号', en: 'Invoice no.' }, value: ciDoc.number }] : [])],
        paragraphs: [{ text: `${usance} OF THIS FIRST OF EXCHANGE (SECOND OF THE SAME TENOR AND DATE UNPAID) PAY TO THE ORDER OF ${(dftLc?.advisingBank || c.bankName || 'OURSELVES').toUpperCase()} THE SUM OF ${amountInWords(ci.total, order!.currency)}.` }], total: ci.total };
    }
    case 'CD': {
      const customs = root.fulfillment.customs.find(x => x.shipmentId === s.id);
      const usingSavedItems = !!customs?.items?.length;
      const draft = usingSavedItems ? null : draftCustomsDeclaration(root, s);
      const pack = packingTotals(root, s);
      // Saved declaration items include the broker's reviewed adjustments; the classification draft is only a fallback before items exist.
      const items = usingSavedItems ? customs!.items! : draft!.items;
      const amountTotalsByCurrency = new Map<string, number>();
      const qtyTotalsByUnit = new Map<string, number>();
      const itemMinors: number[] = [];
      for (const i of items) {
        const minor = mistMoneyMinor(r2(i.amount));
        itemMinors.push(minor);
        addToMap(amountTotalsByCurrency, i.currency, minor);
        const unit = i.unit || '';
        addToMapRounded(qtyTotalsByUnit, unit, i.quantity, 4);
      }
      const totalAmountText = [...amountTotalsByCurrency].map(([currency, minor]) => `${money2(minor / 100)} ${currency}`).join(' / ');
      const totalQtyText = [...qtyTotalsByUnit].map(([unit, q]) => `${qtyText(q)}${unit ? ' ' + unit : ''}`).join(' / ');
      const packages = usingSavedItems && customs!.packages !== undefined ? customs!.packages : pack.packages;
      const grossWeight = usingSavedItems && customs!.grossWeight !== undefined ? customs!.grossWeight : pack.gross;
      const netWeight = usingSavedItems && customs!.netWeight !== undefined ? customs!.netWeight : pack.net;
      // No port/country mapping or structured consignee address exists; use the customer country, never infer from free text.
      const destinationCountry = root.customers.find(x => x.id === s.customerId)?.country || '';
      return { parties: [{ label: { zh: '境内发货人', en: 'Exporter' }, name: c.legalName, detail: [c.customsCode && '海关编码 ' + c.customsCode, c.taxId && '税号 ' + c.taxId].filter(Boolean).join(' · ') }, { label: { zh: '境外收货人', en: 'Overseas consignee' }, name: s.consignee, detail: '' }],
        facts: [...transportFacts(s), ...(customs ? [
          { label: { zh: '监管方式', en: 'Trade mode' }, value: customs.tradeMode },
          { label: { zh: '原产国', en: 'Country of origin' }, value: customs.origin },
          { label: { zh: '申报单位 / 报关行', en: 'Customs broker' }, value: customs.broker },
          { label: { zh: '运抵国 / 最终目的国', en: 'Country of destination' }, value: destinationCountry },
        ] : []), { label: { zh: '件数 / 毛重 / 净重', en: 'Packages / G.W. / N.W.' }, value: `${packages} · ${money2(grossWeight)} kg · ${money2(netWeight)} kg` }],
        table: { columns: [{ key: 'no', label: { zh: '项号', en: 'No.' } }, { key: 'hs', label: { zh: '商品编号', en: 'HS code' } }, { key: 'name', label: { zh: '商品名称及规格型号', en: 'Description / elements' } }, { key: 'qty', label: { zh: '数量及单位', en: 'Quantity' }, num: true }, { key: 'price', label: { zh: '单价', en: 'Unit price' }, num: true }, { key: 'amount', label: { zh: '总价 / 币制', en: 'Amount' }, num: true }],
          // Declaration rows: legal primary, legal secondary, trade.
          // Keep the empty secondary row when it has no legal unit.
          rows: items.map((i, idx) => ({ no: String(i.no), hs: i.hsCode, name: `${i.declaredName}\n${i.elements}`, qty: [`${qtyText(i.legalQty)} ${i.legalUnit}`, i.secondUnit && i.secondQty !== null ? `${qtyText(i.secondQty)} ${i.secondUnit}` : '', `${qtyText(i.quantity)} ${i.unit}`].join('\n'), price: declaredPriceText(i.unitPrice), amount: `${money2(itemMinors[idx] / 100)} ${i.currency}` })),
          totals: { ...(totalQtyText ? { qty: totalQtyText } : {}), amount: totalAmountText } },
        paragraphs: draft?.blockers.length ? [{ title: { zh: '待补资料', en: 'Open items' }, text: draft.blockers.join('\n') }] : [] };
    }
    case 'CDA': return { parties: [{ label: { zh: '委托方', en: 'Principal' }, name: c.legalName, detail: [c.customsCode && '海关编码 ' + c.customsCode, c.taxId && '统一社会信用代码 ' + c.taxId].filter(Boolean).join(' · ') }, { label: { zh: '被委托方（报关企业）', en: 'Customs broker' }, name: root.fulfillment.customs.find(x => x.shipmentId === s.id)?.broker || '', detail: '' }],
      facts: [{ label: { zh: '出运', en: 'Shipment' }, value: s.code }, ...transportFacts(s)], table: cargoTable(root, s),
      paragraphs: [{ title: { zh: '委托事项', en: 'Scope' }, text: '现委托贵公司代理本票货物出口报关申报及相关手续。我公司保证所提供的资料真实、合法，与实际货物相符，并承担相应法律责任。' }] };
  }
}
/** Why this shipment document can’t be generated now; null when it can. */
export function documentGenerationBlocker(root: MistState, s: FulfillmentShipment | undefined, type: string, orderId?: string): string | null {
  if (!s) return '出运不存在';
  if (!isOwnDocumentType(type)) return '该类单据由外部机构签发，只能归档原件';
  if (!root.settings.companyProfile?.legalName) return '请先补全公司抬头';
  if (s.state === 'cancelled') return '出运已取消';
  if (isDomesticShipment(root, s)) return '纯内销发运不生成出口单据，请走国内含税开票';
  if (s.state === 'departed' && !POST_DEPARTURE_TYPES.includes(type)) return '出运已离港';
  if (type === 'SA' && s.state !== 'departed') return '离港后才能出装船通知';
  if (PER_ORDER_TYPES.includes(type) && (!orderId || !s.lines.some(l => l.orderId === orderId))) return '请选择本票的准确订单';
  const targetOrder = PER_ORDER_TYPES.includes(type) ? root.orders.find(o => o.id === orderId) : undefined;
  if (type === 'CI' && targetOrder?.governance?.contract.kind === 'internal') return '内部订单不生成销售发票';
  if (type === 'DFT' && (targetOrder?.governance?.contract.kind === 'internal' || targetOrder?.replacementSource)) return '内部或免费补发订单不生成汇票';
  if (type === 'PL' && !packingOf(root, s).length) return '请先登记装箱分配';
  const customs = type === 'CD' ? root.fulfillment.customs.find(c => c.shipmentId === s.id) : undefined;
  if (customs && customsItemsStale(root, customs)) return '报关商品项已过期，请先重新生成商品项';
  const matchedShipmentLcs = type === 'BC' || type === 'SI' || type === 'SA' ? shipmentLcs(root, s) : [];
  if (matchedShipmentLcs.length > 1) return type === 'BC' ? '本票关联多张有效信用证，请拆票或核对唯一信用证后再生成受益人证明' : '本票关联多张有效信用证，请拆票或核对唯一信用证后再生成单据';
  if (type === 'BC' && matchedShipmentLcs.length === 0) return '本票没有对应的有效信用证';
  if (type === 'DFT' && !root.fulfillment.documents.some(d => d.shipmentId === s.id && d.orderId === orderId && d.type === 'CI' && d.status === 'issued')) return '请先签发本订单 CI';
  const family = root.fulfillment.documents.filter(d => d.shipmentId === s.id && d.type === type && d.orderId === (PER_ORDER_TYPES.includes(type) ? orderId : ''));
  if (family.some(d => d.status === 'issued')) return '已有有效签发版本，请先作废再生成新版本';
  return null;
}
function nextNumber(root: MistState, s: FulfillmentShipment, type: OwnDocumentType, order?: MistOrder) {
  const family = root.fulfillment.documents.filter(d => d.shipmentId === s.id && d.type === type && d.orderId === (order && PER_ORDER_TYPES.includes(type) ? order.id : ''));
  const draft = family.find(d => d.status === 'draft');
  if (draft) return { number: draft.number, version: draft.version, draft };
  const ordersInShipment = order && PER_ORDER_TYPES.includes(type) ? shipmentOrders(root, s) : [];
  let orderSuffix = '';
  if (order && ordersInShipment.length > 1) {
    const lastSeg = order.code.split('-').pop() || order.code;
    const sameLastSeg = ordersInShipment.filter(item => (item.code.split('-').pop() || item.code) === lastSeg).length > 1;
    if (!sameLastSeg) {
      orderSuffix = '-' + lastSeg;
    } else {
      const yearAndSeq = order.code.replace(/^[A-Z]+-[A-Z]+-/, '');
      const sameYearAndSeq = ordersInShipment.filter(item => item.code.replace(/^[A-Z]+-[A-Z]+-/, '') === yearAndSeq).length > 1;
      orderSuffix = '-' + (sameYearAndSeq ? order.code : yearAndSeq);
    }
  }
  const base = `${PREFIX[type]}-${s.code.replace(/^[A-Z]+-/, '')}${orderSuffix}`;
  let version = Math.max(0, ...family.map(d => d.version)) + 1;
  const usedNumbers = new Set<string>([
    ...root.fulfillment.documents.filter(d => d.status !== 'void').map(d => d.number),
    ...(type === 'CI' ? root.invoices.filter(inv => !inv.voidedAt).map(inv => inv.code) : []),
  ]);
  let candidate = version > 1 ? `${base}-V${version}` : base;
  while (usedNumbers.has(candidate)) {
    version += 1;
    candidate = `${base}-V${version}`;
  }
  return { number: candidate, version, draft: undefined };
}
export function prepareShipmentDocumentSnapshot(root: MistState, payload: unknown, ctx: MistContext): { snapshot: GeneratedDocSnapshot; total?: number; externalRef?: string } {
  exact(payload, ['shipmentId', 'type', 'orderId', 'dueDate', 'externalRef']);
  const p = payload as { shipmentId: string; type: OwnDocumentType; orderId?: string; dueDate?: string; externalRef?: unknown };
  const s = root.fulfillment.shipments.find(x => x.id === p.shipmentId);
  const blocked = documentGenerationBlocker(root, s, p.type, p.orderId); if (blocked) fail(blocked, blocked === '出运不存在' ? 'NOT_FOUND' : 'PRECONDITION');
  if (!ctx.actorId) fail('缺少真实生成人');
  if (p.externalRef !== undefined && p.type !== 'CI') fail('仅商业发票支持外部/自编发票号', 'VALIDATION');
  const externalRef = p.type === 'CI' ? optionalExternalRef(p.externalRef) : undefined;
  const order = PER_ORDER_TYPES.includes(p.type) ? root.orders.find(o => o.id === p.orderId) : undefined;
  const condition=p.type==='CI'&&!order?.replacementSource?shipmentReceivableDueCondition(order?.governance?.contract):null;
  if(condition&&p.dueDate)fail(fixedShipmentReceivableDueProblem(condition),'VALIDATION');
  const due = p.type === 'CI' && !order?.replacementSource && !condition ? (isCalendarDay(p.dueDate) ? p.dueDate : fail('请填写应收到期日', 'VALIDATION')) : '';
  const { number, draft } = nextNumber(root, s!, p.type, order);
  const effectiveExternalRef = p.type === 'CI' ? (externalRef !== undefined ? externalRef : (draft?.externalRef?.trim() || '')) : '';
  const content = shipmentDocContent(root, s!, p.type, order, due, effectiveExternalRef);
  const { total, ...rest } = content;
  const snapshot: GeneratedDocSnapshot = { templateVersion: GENERATED_DOCUMENT_TEMPLATE_VERSION, kind: p.type, number, date: platformBusinessDate(ctx.now), title: { zh: ZH_TITLE[p.type], en: EN_TITLE[p.type] }, issuer: issuerOf(root.settings.companyProfile)!, signatures: [{ label: { zh: '授权签字及公司盖章', en: 'Authorized signature' }, name: root.settings.companyProfile!.englishName || root.settings.companyProfile!.legalName }], ...rest, paragraphs: rest.paragraphs || [], generatedAt: ctx.now, generatedBy: ctx.actorName, generatedById: ctx.actorId! };
  return { snapshot, total, ...(externalRef !== undefined ? { externalRef } : {}) };
}
/** Plain-text summary stored as the document content (search, review and history), derived from the same snapshot. */
const contentText = (s: GeneratedDocSnapshot) => [...s.facts.map(f => `${f.label.zh}：${f.value}`), ...(s.table ? s.table.rows.map(r => Object.values(r).filter(v => String(v ?? '').trim()).join(' · ')) : []), ...s.paragraphs.map(p => (p.title ? p.title.zh + '：' : '') + p.text), s.amountInWords || ''].filter(Boolean).join('\n').slice(0, 8000);


/** Any system-generated shipment draft must still match current source facts before issue.
 * Generation identity/date remain frozen; manually supplied originals keep their own review path. */
export function generatedDocumentIssueProblem(root:MistState,document:FulfillmentDocument):string {
  if(!isOwnDocumentType(document.type))return '';
  const active=((document as FulfillmentDocument&{generated?:GeneratedDocRecord[]}).generated||[]).filter(record=>document.fileIds.includes(record.fileId));
  if(!active.length)return '';
  const type=document.type,orderId=PER_ORDER_TYPES.includes(type)?document.orderId:undefined;
  const shipment=root.fulfillment.shipments.find(row=>row.id===document.shipmentId),blocked=documentGenerationBlocker(root,shipment,type,orderId);
  if(blocked)return blocked;
  const issuer=issuerOf(root.settings.companyProfile);if(!issuer)return '请先补全公司抬头';
  const order=PER_ORDER_TYPES.includes(type)?root.orders.find(o=>o.id===document.orderId):undefined;
  if(PER_ORDER_TYPES.includes(type)&&!order)return `${type}订单来源不可用，请重新核对`;
  const condition=type==='CI'&&!order?.replacementSource?shipmentReceivableDueCondition(order?.governance?.contract):null;
  const due=type==='CI'&&!order?.replacementSource&&!condition?document.dueDate||'':'';
  const effectiveExternalRef=type==='CI'?(document.externalRef?.trim()||''):'';
  try{
    const {total:_total,...parts}=shipmentDocContent(root,shipment!,type,order,due,effectiveExternalRef);
    for(const record of active){
      if(record.kind!==type||record.snapshot?.kind!==type)return `${type}原件记录异常，请重新生成${type}草稿`;
      const current:GeneratedDocSnapshot={
        templateVersion:record.snapshot.templateVersion,kind:type,number:document.number,date:record.snapshot.date,
        title:{zh:ZH_TITLE[type],en:EN_TITLE[type]},issuer,
        signatures:[{label:{zh:'授权签字及公司盖章',en:'Authorized signature'},name:issuer.englishName||issuer.legalName}],
        ...parts,paragraphs:parts.paragraphs||[],
        generatedAt:record.snapshot.generatedAt,generatedBy:record.snapshot.generatedBy,generatedById:record.snapshot.generatedById,
      };
      if(generatedDocFingerprint(generatedDocContent(current))!==generatedDocFingerprint(generatedDocContent(record.snapshot)))
        return type==='CD'?'报关资料已更新，请重新生成CD草稿':`业务资料已更新，请重新生成${type}草稿`;
    }
    return '';
  }catch(err){if(err instanceof MistCommandError)return `${type}来源不可用，请重新核对`;throw err;}
}
/** A generated CD must still describe the saved review and current source facts.
 * Kept for compatibility; prefer generatedDocumentIssueProblem for all own generated documents. */
export function cdDocumentIssueProblem(root:MistState,document:FulfillmentDocument):string {
  return document.type==='CD'?generatedDocumentIssueProblem(root,document):'';
}
/** The issue window binds the reviewed record and physical original, not the entire workspace. */
export function cdDocumentIssueBasis(root:MistState,document:FulfillmentDocument):string {
  return document.type==='CD'?generatedDocFingerprint({document,customs:root.fulfillment.customs.filter(row=>row.shipmentId===document.shipmentId)}):'';
}

export function prepareOrderDocumentSnapshot(root: MistState, payload: unknown, ctx: MistContext): GeneratedDocSnapshot {
  exact(payload, ['orderId', 'kind']);
  const p = payload as { orderId: string; kind: 'PI' | 'SC' };
  if (p.kind !== 'PI' && p.kind !== 'SC') fail('单据类型无效', 'VALIDATION');
  const order = root.orders.find(o => o.id === p.orderId) || fail('订单不存在', 'NOT_FOUND');
  const g = order.governance, snap = g?.approvedSnapshot;
  if (g?.status !== 'approved' || !snap) fail('订单审批通过后才能生成' + ORDER_DOCUMENT_LABEL[p.kind].zh);
  if (g?.cancellation?.status === 'pending') fail('订单取消审批中，不能生成' + ORDER_DOCUMENT_LABEL[p.kind].zh, 'PRECONDITION');
  if (snap!.contract.kind === 'internal' || order.replacementSource) fail('内部或补发订单不出具对客单据');
  if (isDomesticOrder(order)) fail('纯内销订单不生成外贸 PI/SC，请以国内销售合同为准');
  const issuer = issuerOf(root.settings.companyProfile) || fail('请先补全公司抬头');
  if (!ctx.actorId) fail('缺少真实生成人');
  const customer = root.customers.find(c => c.id === snap!.customerId), contract = snap!.contract;
  const rows = snap!.lines.map((l, i) => {
    const minor = lineAmountMinor(l.qty, l.price);
    return { no: String(i + 1), style: l.style, desc: externalGoodsName(l) + (l.breakdown ? '\n' + breakdownSummary(l.breakdown, l.unit) : ''), qty: `${qtyText(l.qty)} ${l.unit}`, price: money2(l.price), amount: money2(minor / 100), _minor: minor };
  });
  const totalMinor = rows.reduce((n, r) => n + r._minor, 0);
  if (!Number.isSafeInteger(totalMinor)) fail('金额超出支持范围', 'VALIDATION');
  const total = totalMinor / 100, count = ((order as MistOrder & { documents?: OrderDocumentRecord[] }).documents || []).filter(d => d.orderKind === p.kind).length;
  const overPercent = contract.overPercent === undefined || contract.overPercent === null ? 0 : contract.overPercent;
  const shortPercent = contract.shortPercent === undefined || contract.shortPercent === null ? 0 : contract.shortPercent;
  const tolerance = overPercent || shortPercent ? `+${overPercent}% / -${shortPercent}%` : '';
  const sellerBank = sellerBankForCurrency(root, snap!.currency);
  const terms = [
    { title: { zh: '交货期', en: 'Delivery' }, text: snap!.due },
    { title: { zh: '贸易术语 / 交货地点', en: 'Trade terms' }, text: [contract.incoterm, contract.deliveryPlace].filter(Boolean).join(' · ') },
    { title: { zh: '付款条件', en: 'Payment terms' }, text: [contract.paymentMethod === 'OTHER' ? '' : contract.paymentMethod, contract.depositPercent ? `${contract.depositPercent}% 预付 / deposit` : '', contract.paymentNote].filter(Boolean).join(' · ') },
    ...(sellerBank ? [sellerBankParagraph(sellerBank)] : []),
    ...(tolerance ? [{ title: { zh: '溢短装', en: 'Quantity tolerance' }, text: tolerance }] : []),
    ...(p.kind === 'SC' ? [{ title: { zh: '质量与检验', en: 'Quality & inspection' }, text: '按双方确认的样品与规格生产；出货前由卖方或买方指定机构检验。' }, { title: { zh: '不可抗力', en: 'Force majeure' }, text: '因战争、自然灾害等不可抗力导致不能履约或延迟交货的，卖方不负责任，但应及时通知买方。' }, { title: { zh: '争议解决', en: 'Disputes' }, text: '因本合同引起的争议由双方友好协商解决；协商不成的，适用中华人民共和国法律。' }] : [{ title: { zh: '有效期', en: 'Validity' }, text: '本形式发票自出具之日起 30 天内有效。' }]),
  ];
  return { templateVersion: GENERATED_DOCUMENT_TEMPLATE_VERSION, kind: p.kind, number: `${p.kind}-${order.code}${count ? '-V' + (count + 1) : ''}`, date: platformBusinessDate(ctx.now), title: ORDER_DOCUMENT_LABEL[p.kind], issuer: issuer!,
    parties: [{ label: p.kind === 'SC' ? { zh: '卖方', en: 'Seller' } : { zh: '出具方', en: 'Seller' }, name: issuer!.englishName || issuer!.legalName, detail: issuer!.englishAddress || issuer!.address }, { label: { zh: '买方', en: 'Buyer' }, name: snap!.customer, detail: [customer?.city, customer?.country].filter(Boolean).join(', ') }],
    facts: [{ label: { zh: '订单号', en: 'Order no.' }, value: order.code }, ...(contract.poNumber ? [{ label: { zh: '客户 PO', en: 'Customer PO' }, value: contract.poNumber }] : []), { label: { zh: '币种', en: 'Currency' }, value: snap!.currency }, ...(snap!.season ? [{ label: { zh: '季节', en: 'Season' }, value: snap!.season }] : [])],
    table: { columns: [{ key: 'no', label: { zh: '序号', en: 'No.' } }, { key: 'style', label: { zh: '款号', en: 'Style' } }, { key: 'desc', label: { zh: '品名 / 规格', en: 'Description' } }, { key: 'qty', label: { zh: '数量', en: 'Quantity' }, num: true }, { key: 'price', label: { zh: `单价 ${snap!.currency}`, en: 'Unit price' }, num: true }, { key: 'amount', label: { zh: `金额 ${snap!.currency}`, en: 'Amount' }, num: true }], rows: rows.map(({ _minor, ...r }) => r), totals: { amount: `${snap!.currency} ${money2(total)}` } },
    amountInWords: amountInWords(total, snap!.currency), paragraphs: terms,
    signatures: p.kind === 'SC' ? [{ label: { zh: '卖方签字盖章', en: 'The Seller' }, name: issuer!.englishName || issuer!.legalName }, { label: { zh: '买方签字盖章', en: 'The Buyer' }, name: snap!.customer }] : [{ label: { zh: '授权签字', en: 'Authorized signature' }, name: issuer!.englishName || issuer!.legalName }],
    generatedAt: ctx.now, generatedBy: ctx.actorName, generatedById: ctx.actorId! };
}
export function prepareLookbookSnapshot(root: MistState, payload: unknown, ctx: MistContext): GeneratedDocSnapshot {
  exact(payload, ['id']);
  const book = root.market.lookbooks.find(b => b.id === (payload as { id: string }).id) || fail('画册不存在', 'NOT_FOUND');
  if (book.status !== 'Prepared' || !book.snapshots.length) fail('请先准备画册');
  const issuer = issuerOf(root.settings.companyProfile) || fail('请先补全公司抬头');
  if (!ctx.actorId) fail('缺少真实生成人');
  const customer = root.customers.find(c => c.id === book.customerId), count = ((book as MarketLookbook & { documents?: GeneratedDocRecord[] }).documents || []).length;
  return { templateVersion: GENERATED_DOCUMENT_TEMPLATE_VERSION, kind: 'LOOKBOOK', number: `LB-${book.id.slice(0, 8).toUpperCase()}${count ? '-' + (count + 1) : ''}`, date: platformBusinessDate(ctx.now), title: { zh: book.name, en: 'LOOKBOOK' }, issuer: issuer!,
    parties: customer ? [{ label: { zh: '致', en: 'Prepared for' }, name: customer.name, detail: [customer.city, customer.country].filter(Boolean).join(', ') }] : [], facts: [],
    table: { columns: [...(book.snapshots.some(p => p.imageFileId) ? [{ key: 'image', label: { zh: '图片', en: 'Image' }, image: true }] : []), { key: 'sku', label: { zh: '货号', en: 'Item no.' } }, ...(book.snapshots.some(p => p.customerCode) ? [{ key: 'code', label: { zh: '客户款号', en: 'Your ref.' } }] : []), { key: 'name', label: { zh: '品名', en: 'Description' } }, ...(book.snapshots.some(p => p.composition || p.color) ? [{ key: 'material', label: { zh: '成分 / 颜色', en: 'Composition / Colour' } }] : []), { key: 'spec', label: { zh: '规格', en: 'Specification' } }],
      rows: book.snapshots.map(p => ({ ...(book.snapshots.some(q => q.imageFileId) ? { image: p.imageFileId || '' } : {}), sku: p.sku, ...(book.snapshots.some(q => q.customerCode) ? { code: p.customerCode || '' } : {}), name: p.name, ...(book.snapshots.some(q => q.composition || q.color) ? { material: [p.composition, p.color].filter(Boolean).join(' / ') } : {}), spec: p.specification })) },
    paragraphs: book.note ? [{ text: book.note }] : [], signatures: [], generatedAt: ctx.now, generatedBy: ctx.actorName, generatedById: ctx.actorId! };
}
export function prepareGeneratedSnapshot(root: MistState, command: { type: string; payload: unknown }, ctx: MistContext): GeneratedDocSnapshot {
  if (command.type === 'fulfillment.documents.generate') return prepareShipmentDocumentSnapshot(root, command.payload, ctx).snapshot;
  if (command.type === 'order.document.generate') return prepareOrderDocumentSnapshot(root, command.payload, ctx);
  if (command.type === 'market.lookbook.document') return prepareLookbookSnapshot(root, command.payload, ctx);
  return fail('未知单据', 'VALIDATION');
}
function bound(root: MistState, snapshot: GeneratedDocSnapshot, ctx: MistContext): GeneratedDocArtifact {
  const artifact = (ctx as MistContext & { generatedDocument?: GeneratedDocArtifact }).generatedDocument;
  if (!artifact || artifact.record.number !== snapshot.number || artifact.record.kind !== snapshot.kind || artifact.record.snapshotFingerprint !== generatedDocFingerprint(snapshot) || generatedDocFingerprint(artifact.record.snapshot) !== artifact.record.snapshotFingerprint || artifact.record.fileId !== artifact.file.id) fail('单据须由服务端按业务记录生成');
  if (root.files.some(f => f.id === artifact!.file.id)) fail('单据已归档', 'CONFLICT');
  root.files.push(structuredClone(artifact!.file) as MistState['files'][number]);
  return artifact!;
}
const event = (root: MistState, ctx: MistContext, entityType: string, entityId: string, text: string, fileIds: string[] = []) => root.events.unshift({ id: ctx.id(), entityType, entityId, actor: ctx.actorName, at: ctx.now, text, fileIds });

export function applyDocumentGeneration(root: MistState, command: DocumentGenerationCommand, ctx: MistContext): { id: string; fileId?: string; documentId?: string } {
  if (!command || typeof command.type !== 'string' || !command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) {
    throw new MistCommandError('VALIDATION', '请求参数格式无效');
  }
  if (command.type === 'fulfillment.documents.generate') {
    const { snapshot, externalRef } = prepareShipmentDocumentSnapshot(root, command.payload, ctx), p = command.payload;
    const s = root.fulfillment.shipments.find(x => x.id === p.shipmentId)!, order = PER_ORDER_TYPES.includes(p.type) ? root.orders.find(o => o.id === p.orderId) : undefined;
    const { version, draft } = nextNumber(root, s, p.type, order);
    if (!draft && root.fulfillment.documents.length >= 20000) fail('单据台账已达上限（最多 20000 条），请联系管理员归档后再建', 'LIMIT_EXCEEDED');
    if (draft && ((draft as FulfillmentDocument & { generated?: GeneratedDocRecord[] }).generated?.length || 0) >= 100) fail('该单据草稿重新生成次数已达上限（最多 100 次），请直接下载已有文件或新建单据', 'LIMIT_EXCEEDED');
    const artifact = bound(root, snapshot, ctx);
    // A regenerated draft replaces its own earlier generated file; files uploaded by people stay attached.
    const generatedIds = new Set(((draft as FulfillmentDocument & { generated?: GeneratedDocRecord[] })?.generated || []).map(g => g.fileId));
    const row:FulfillmentDocument = draft || { id: ctx.id(), shipmentId: s.id, orderId: order?.id || '', type: p.type, number: snapshot.number, version, title: '', dueDate: '', content: '', fileIds: [], status: 'draft' as const, createdAt: ctx.now, actor: ctx.actorName };
    Object.assign(row, { title: `${ZH_TITLE[p.type]} ${s.code}${order ? ' · ' + order.code : ''}`, dueDate: p.type === 'CI' && !order?.replacementSource ? (shipmentReceivableDueCondition(order?.governance?.contract)?'':p.dueDate||'') : row.dueDate, content: contentText(snapshot), fileIds: [...row.fileIds.filter(id => !generatedIds.has(id)), artifact.file.id] });
    if (p.type === 'CI' && externalRef !== undefined) {
      if (externalRef) row.externalRef = externalRef;
      else delete row.externalRef;
    }
    const dueCondition=p.type==='CI'&&!order?.replacementSource?shipmentReceivableDueCondition(order?.governance?.contract):null;
    if(dueCondition)row.receivableDueCondition=dueCondition;else delete row.receivableDueCondition;
    (row as FulfillmentDocument & { generated?: GeneratedDocRecord[] }).generated = [...((row as FulfillmentDocument & { generated?: GeneratedDocRecord[] }).generated || []), structuredClone(artifact.record)];
    if (!draft) root.fulfillment.documents.push(row as FulfillmentDocument);
    event(root, ctx, 'document', row.id, `生成${DOCUMENT_TYPE_LABEL[p.type]} ${snapshot.number}`, [artifact.file.id]);
    return { id: row.id, documentId: row.id, fileId: artifact.file.id };
  }
  if (command.type === 'order.document.generate') {
    const snapshot = prepareOrderDocumentSnapshot(root, command.payload, ctx);
    const order = root.orders.find(o => o.id === command.payload.orderId)! as MistOrder & { documents?: OrderDocumentRecord[] };
    const prior = (order.documents || []).filter(d => d.orderKind === command.payload.kind).at(-1);
    // 同内容再次生成只允许为未盖章的上一份补盖印章（见 mistSeals）。
    if (prior && (!(ctx as MistContext & { sealStamp?: unknown }).sealStamp || (prior as OrderDocumentRecord & { sealUseId?: string }).sealUseId) && generatedDocFingerprint(generatedDocContent(prior.snapshot)) === generatedDocFingerprint(generatedDocContent({ ...snapshot, number: prior.number }))) fail('订单内容未变化，可直接下载上一份' + ORDER_DOCUMENT_LABEL[command.payload.kind].zh, 'CONFLICT');
    if ((order.documents?.length || 0) >= 100) fail('该订单单据记录已达上限（最多 100 份），请直接下载已有单据', 'LIMIT_EXCEEDED');
    const artifact = bound(root, snapshot, ctx);
    order.documents = [...(order.documents || []), { ...structuredClone(artifact.record), orderKind: command.payload.kind, version: (order.documents || []).filter(d => d.orderKind === command.payload.kind).length + 1 }];
    event(root, ctx, 'order', order.id, `生成${ORDER_DOCUMENT_LABEL[command.payload.kind].zh} ${snapshot.number}`, [artifact.file.id]);
    return { id: order.id, fileId: artifact.file.id };
  }
  if (command.type === 'market.lookbook.document') {
    const snapshot = prepareLookbookSnapshot(root, command.payload, ctx);
    const book = root.market.lookbooks.find(b => b.id === command.payload.id)!;
    if ((book.documents?.length || 0) >= 100) fail('该画册 PDF 生成记录已达上限（最多 100 份），请直接下载已有文件', 'LIMIT_EXCEEDED');
    const artifact = bound(root, snapshot, ctx);
    book.documents = [...(book.documents || []), structuredClone(artifact.record)];
    book.currentDocumentId = artifact.record.id;
    book.fileIds = [...new Set([...book.fileIds, artifact.file.id])];
    event(root, ctx, 'lookbook', book.id, `生成画册 PDF ${snapshot.number}`, [artifact.file.id]);
    return { id: book.id, fileId: artifact.file.id };
  }
  // B/L details: shipping instructions sent, draft B/L checked, then originals or telex / seaway release recorded.
  const p = command.payload, d = root.fulfillment.documents.find(x => x.id === p.id) as (FulfillmentDocument & { bl?: BillOfLadingDetails }) | undefined;
  if (!d || d.type !== 'BL') return fail('提单不存在', 'NOT_FOUND');
  if (d.status === 'void') fail('已作废提单不能修改');
  const shipment = root.fulfillment.shipments.find(x => x.id === d.shipmentId);
  if (!shipment) return fail('出运不存在', 'NOT_FOUND');
  if (shipment.state === 'cancelled') fail('已取消出运的提单不能修改');
  if (isDomesticShipment(root, shipment)) fail('纯内销发运不适用出口单据', 'PRECONDITION');
  if (!['original', 'telex', 'seaway'].includes(p.kind)) fail('请选择提单类型', 'VALIDATION');
  const originals = p.kind === 'original' ? (Number.isInteger(p.originals) && p.originals >= 1 && p.originals <= 6 ? p.originals : fail('正本份数须为 1–6', 'VALIDATION')) : 0;
  if (p.siDocumentId !== undefined && p.siDocumentId !== '' && !root.fulfillment.documents.some(x => x.id === p.siDocumentId && x.type === 'SI' && x.shipmentId === d.shipmentId && x.status !== 'void')) fail('补料须为本票有效提单补料单', 'VALIDATION');
  if (p.kind === 'original' && (p.release !== undefined || d.bl?.released)) fail('正本提单按正本交付，不登记电放', 'VALIDATION');
  const confirmDraft = p.confirmDraft !== undefined ? text(p.confirmDraft, '草稿核对依据') : undefined;
  const release = p.release !== undefined ? text(p.release, p.kind === 'telex' ? '电放依据' : '放货依据') : undefined;
  if (confirmDraft !== undefined && d.bl?.draftConfirmed) fail('提单草稿核对记录已归档，不能覆写', 'CONFLICT');
  if (release !== undefined && d.bl?.released) fail('提单放货记录已归档，不能覆写', 'CONFLICT');
  if ((d.status === 'issued' || d.bl?.released) && p.siDocumentId !== undefined && (p.siDocumentId || '') !== (d.bl?.siDocumentId || ''))
    fail('已归档或已放货提单不能修改或清空补料关联', 'CONFLICT');
  if (release !== undefined && !(d.bl?.draftConfirmed || confirmDraft !== undefined)) fail('请先核对提单草稿');
  const blNo = text(p.blNo, '提单号', 60);
  if (d.status === 'issued' || d.bl?.released) {
    if (!d.bl ? blNo !== d.number : blNo !== d.bl.blNo || p.kind !== d.bl.kind || originals !== d.bl.originals)
      fail(d.status === 'issued' ? '已归档提单不能修改提单号、提单类型或正本份数，请作废后重新归档' : '已放货提单不能修改提单号、提单类型或正本份数');
  }
  d.bl = { ...(d.bl || {}), blNo, kind: p.kind, originals, ...(p.siDocumentId ? { siDocumentId: p.siDocumentId } : {}), updatedAt: ctx.now, updatedBy: ctx.actorName } as BillOfLadingDetails;
  if (p.siDocumentId === '') delete d.bl.siDocumentId;
  if (confirmDraft !== undefined) d.bl.draftConfirmed = { at: ctx.now, actor: ctx.actorName, evidence: confirmDraft };
  if (release !== undefined) d.bl.released = { at: ctx.now, actor: ctx.actorName, evidence: release };
  if (d.status === 'draft' && d.number !== blNo) d.number = blNo;
  event(root, ctx, 'document', d.id, release !== undefined ? `提单 ${blNo} 已${BL_KIND_LABEL[p.kind]}放货` : confirmDraft !== undefined ? `提单 ${blNo} 草稿已核对` : `登记提单 ${blNo}（${BL_KIND_LABEL[p.kind]}${originals ? ` · 正本 ${originals} 份` : ''}）`);
  return { id: d.id };
}
