import { addToRecord } from '../shared/numericMap';
import { quotationNeedsApproval } from '../shared/mistMarket';
import {projectGarmentMaterials} from '../shared/mistGarmentMaterials';
import {projectTrimCatalog} from '../shared/mistTrimCatalog';
import { projectManualSampleLinks } from '../shared/mistManualSample';
import {sanitizeDevelopmentReferenceState} from './developmentReferenceAccess';
import {heldShipmentRelease} from '../shared/mistRelationHold';
import {projectOrderFlowEvents} from '../shared/mistOrderFlow';
import { projectTeamReports } from './teamReportAccess';
import {financialMaterialCostBasis,type InternalFabricCostBasis} from '../shared/mistInternalFabric';
import {financialClaimCostBasis,type OrderClaimCostBasis} from '../shared/mistClaimCost';
import {MistCommandError} from '../shared/mistWorkspace';
import type { TokenPayload } from '../auth/service';
import { hasScope } from '../auth/permissionService';
import type { PermissionScope } from '../_shared/rolePermissionMatrix';
import { emailVisibleScope } from '../shared/mistEmail';
import { applyDataScope, scopedHiddenFiles, scopedMaterialDeliveryFileIds, scopedVisibility, visibleApprovalEntityIds, writableScopeCustomers, type MistDataScope } from '../shared/mistDataScope';
import type { MistCalendarEvent, MistState, MistShipmentReleaseGate, MistTask, MistWorkspaceMember, MistWorkspaceMemberLog, MistWorkspaceAccess as SharedAccess } from '../shared/mistWorkspace';
import { MIST_BUSINESS_GROUPS, MIST_BUSINESS_GROUP_LABEL, type MistOwnedObject } from '../shared/mistAccounts';
import { accountHandovers, type MistAccountHandover } from '../shared/mistHandover';
import { COMPANY_MAINTAIN_SCOPE, LINE_SUPERVISOR_SCOPE } from './companyLibrary';
import { PERMISSION_SCOPES } from '../_shared/rolePermissionMatrix';
import { projectSeals } from '../shared/mistSeals';
import { currentCrmCalendar } from '../shared/mistCrmCalendar';
import { billHasHistoricalVatSpecial, fileMaintainer, hasTaxAmount, restrictedSensitiveFiles, type FilePrivacyContext } from './filePrivacy';
import { sanitizeFabricReviewReason } from '../shared/mistFabricCosting';
import type { MistReviewTask } from '../shared/mistReview';
/**
 * 公司访问与读投影。
 * - 成员资格只决定"能不能进这家公司"，看到哪些业务数据仍由账号自身现有岗位的读权限决定；
 * - 所有者同样按自身读权限投影（全权限账号看到完整数据）。
 * 不新增任何权限点，只引用岗位矩阵里已有的读权限。
 */
export type MistMemberRecord = MistWorkspaceMember;
export type MistMemberLog = MistWorkspaceMemberLog;
export type MistWorkspaceAccess = SharedAccess;
type Section = { key: string; label: string; permissions: PermissionScope[]; paths: string[][]; entityTypes: string[]; views: string[] };
export const MIST_READ_SECTIONS: Section[] = [
  { key: 'receivables', label: '应收票据', permissions: ['invoices:read'], paths: [['invoices'], ['platform', 'invoiceDrafts'], ['customerStatements'], ['partialStatements']], entityTypes: ['invoice', 'customerStatement'], views: ['invoices'] },
  { key: 'receipts', label: '收款与核销', permissions: ['invoices:read', 'vouchers:read'], paths: [['receipts'], ['partialReceipts'], ['allocations'], ['financeReversals'], ['periodCloses']], entityTypes: ['finance', 'receipt'], views: ['receipts', 'payment-vouchers'] },
  { key: 'payments', label: '付款记录', permissions: ['vouchers:read'], paths: [['payments']], entityTypes: ['payment'], views: [] },
  { key: 'payables', label: '供应商票据与应付', permissions: ['invoices:read', 'vouchers:read'], paths: [['payables'], ['partialPayableBills']], entityTypes: ['payable'], views: ['payables'] },
  { key: 'orderCosts', label: '订单费用与分摊', permissions: ['invoices:read', 'vouchers:read'], paths: [['orderCosts'], ['partialExpenses']], entityTypes: [], views: [] },
  // 公司银行账户与余额只给登记收付款的财务；业务员的财务只读只到本人应收/应付。
  { key: 'bankAccounts', label: '公司银行账户', permissions: ['vouchers:write'], paths: [['bankAccounts']], entityTypes: ['bankAccount'], views: [] },
  { key: 'treasury', label: '锁汇结汇', permissions: ['vouchers:read'], paths: [['fxRecords'], ['fxRevaluations']], entityTypes: ['fx'], views: [] },
  // 月末汇率是公开牌价（人民银行中间价等），报表折算用，不按财务权限隐藏。
  { key: 'fxPeriodRates', label: '月末汇率', permissions: [], paths: [['fxPeriodRates']], entityTypes: [], views: [] },
  { key: 'exportRebate', label: '出口退税', permissions: ['tax:read'], paths: [['exportRebate']], entityTypes: ['rebate'], views: [] },
  { key: 'funding', label: '订单资金归属', permissions: ['finance:read', 'invoices:read', 'vouchers:read'], paths: [['orderFunding']], entityTypes: ['orderFunding'], views: ['funding'] },
  { key: 'relations', label: '客户与联系人', permissions: ['relations:read'], paths: [['customers'], ['contacts'], ['market', 'relations']], entityTypes: ['customer', 'relation'], views: ['customers', 'relations'] },
  { key: 'teamReports', label: '团队周报存档', permissions: ['relations:admin'], paths: [['teamReports']], entityTypes: [], views: [] },
  { key: 'reportSchedules', label: '报表订阅', permissions: ['reports:read'], paths: [['reportSchedules']], entityTypes: ['reportSchedule'], views: [] },
  { key: 'memberHandovers', label: '成员交接记录', permissions: ['relations:read'], paths: [['memberHandovers']], entityTypes: [], views: [] },
  { key: 'crm', label: '客户跟进', permissions: ['crm:read'], paths: [['crm']], entityTypes: ['crm'], views: ['crm'] },
  { key: 'email', label: '邮件', permissions: ['emails:read'], paths: [['email']], entityTypes: ['email'], views: ['emails'] },
  { key: 'quotations', label: '报价', permissions: ['quotations:read'], paths: [['market', 'quotations']], entityTypes: ['quotation'], views: ['quotations'] },
  { key: 'products', label: '开发与产品', permissions: ['products:read'], paths: [['devs'], ['versions'], ['rounds'], ['drafts'], ['fabrics'], ['market', 'products'], ['fulfillment', 'samples'], ['fulfillment', 'sampleMovements'], ['sampleRequests']], entityTypes: ['development', 'fabric', 'product', 'sample', 'sampleRequest'], views: ['development', 'development/detail', 'development/list', 'development/new', 'fabric-sourcing', 'products', 'samples'] },
  { key: 'suppliers', label: '供应商档案', permissions: ['suppliers:read'], paths: [['market', 'suppliers']], entityTypes: ['supplier'], views: ['suppliers'] },
  { key: 'seasons', label: '季节与市场参考', permissions: ['seasons:read'], paths: [['market', 'seasons'], ['market', 'trends'], ['market', 'shows']], entityTypes: ['season', 'trend', 'show'], views: ['seasons', 'trends', 'shows'] },
  { key: 'marketing', label: '营销', permissions: ['marketing:read'], paths: [['market', 'campaigns'], ['market', 'leads'], ['market', 'lookbooks']], entityTypes: ['campaign', 'lead', 'lookbook'], views: ['marketing'] },
  { key: 'claims', label: '售后案件与贷项', permissions: ['aftersales:read'], paths: [['platform', 'claims'], ['platform', 'credits'], ['platform', 'creditApplications'], ['platform', 'claimGoods']], entityTypes: ['claim', 'credit'], views: ['claims'] },
  { key: 'bom', label: '成本核算', permissions: ['bom:read'], paths: [['platform', 'boms']], entityTypes: ['bom'], views: ['bom'] },
  { key: 'pricing', label: '定价记录', permissions: ['pricing:read'], paths: [['platform', 'pricing'], ['platform', 'pricingParams'], ['platform', 'fabricCostMaterials'], ['platform', 'fabricCostStandards'], ['platform', 'fabricCostSnapshots'], ['market', 'marginFloors']], entityTypes: ['pricing'], views: ['pricing'] },
  { key: 'risks', label: '风险台账', permissions: ['risk:read'], paths: [['platform', 'risks']], entityTypes: ['risk'], views: ['risks'] },
  { key: 'employees', label: '员工档案', permissions: ['hr:read'], paths: [['platform', 'employees']], entityTypes: ['employee'], views: ['hr'] },
  { key: 'assistant', label: '助手草稿', permissions: ['ai:chat'], paths: [['platform', 'assistantDrafts']], entityTypes: ['assistant'], views: ['assistant'] },
  { key: 'procurement', label: '采购合同与收货', permissions: ['procurement:read'], paths: [['fulfillment', 'purchases'], ['fulfillment', 'receipts'], ['rfqs']], entityTypes: ['procurement', 'purchase', 'rfq'], views: ['procurement'] },
  { key: 'qc', label: '质检工作台', permissions: ['qc:read'], paths: [['fulfillment', 'qcTasks'], ['fulfillment', 'qcReports']], entityTypes: ['qc'], views: ['qc-workbench'] },
  { key: 'inventory', label: '库存', permissions: ['inventory:read'], paths: [['fulfillment', 'warehouses'], ['fulfillment', 'returnReceipts'], ['fulfillment', 'receivedRecords'], ['fulfillment', 'stock'], ['fulfillment', 'stockMovements'], ['fulfillment', 'stockCounts'], ['fulfillment', 'stockTransfers']], entityTypes: ['inventory', 'stock'], views: ['inventory'] },
  { key: 'shipments', label: '出运与装箱', permissions: ['shipments:read'], paths: [['fulfillment', 'shipments'], ['fulfillment', 'packing'], ['fulfillment', 'shippingTerms'], ['fulfillment', 'shippingPlans']], entityTypes: ['shipment', 'packing', 'shippingPlan'], views: ['shipments', 'shipping', 'packing'] },
  { key: 'customs', label: '报关与单证', permissions: ['customs:read'], paths: [['fulfillment', 'customs'], ['fulfillment', 'customsClassifications'], ['fulfillment', 'documents'], ['letterOfCredits'], ['partialLettersOfCredit']], entityTypes: ['customs', 'document', 'letterOfCredit'], views: ['customs', 'document-center', 'documents'] },
  { key: 'orders', label: '订单', permissions: ['orders:read'], paths: [['orders'], ['orderLines'], ['internalFabricAllocations'], ['internalDeliveries']], entityTypes: ['order'], views: ['orders', 'orders/detail', 'orders/list', 'orders/new'] },
  { key: 'production', label: '生产', permissions: ['production:read'], paths: [['productions'], ['fulfillment', 'productionFacts']], entityTypes: ['production'], views: ['production-board'] },
];
/** 退税文字里的金额（应退 / 核准 / 到账 X CNY）；历史事件已入库，只能在读投影时脱敏。 */
const REBATE_EVENT_AMOUNT = /-?\d[\d,]*(?:\.\d+)?\s*CNY/g;
export const TAX_BASE_MASKED_TEXT = '已隐藏';
/**
 * 不持有 sensitive:tax_base 时统一的文字脱敏规则：退税事件、预演事件、提议说明、错误提示里的人民币金额替换为“已隐藏”。
 * 只对退税命令（rebate.*）及其事件使用；payable.* 事件不含税额（已核对 mistPayables / mistOrderCost / mistOpeningBalance），不纳入。
 */
export const maskTaxBaseText = (text: string) => text.replace(REBATE_EVENT_AMOUNT, TAX_BASE_MASKED_TEXT);
export const isTaxBaseCommand = (type?: string) => typeof type === 'string' && type.startsWith('rebate.');
/** 采购单价与询价报价文字脱敏（H2）：无采购写权限且无 reports:admin 的只读岗位（如 QC）在事件、审批备注、预演与提议说明里不露出明文单价或合同金额。 */
const PROCUREMENT_PRICE_SYMBOL = '(?:CAD\\s*\\$|[¥￥$€£])';
const PROCUREMENT_CURRENCY_CODE = '(?:USD|CNY|RMB|EUR|GBP|HKD|JPY|AUD|SGD|CHF|KRW|TWD|INR|VND|THB|MYR|IDR|PHP|BRL|MXN|AED|SAR|ZAR|NZD|SEK|NOK|DKK|PLN|CZK|HUF)';
const PROCUREMENT_CHINESE_CURRENCY = '(?:人民币|美金|美元|欧元|英镑|港币|日元)';
const PROCUREMENT_PREFIX_CURRENCY = `(?:${PROCUREMENT_CURRENCY_CODE}(?![A-Za-z])|${PROCUREMENT_CHINESE_CURRENCY})`;
const PROCUREMENT_PRICE_PREFIX = `(?:${PROCUREMENT_PRICE_SYMBOL}\\s*|(?<![A-Za-z])${PROCUREMENT_PREFIX_CURRENCY}(?:\\s*[:：]\\s*|\\s+|(?=\\d)))`;
const PROCUREMENT_PRICE_UNIT = `(?:${PROCUREMENT_CURRENCY_CODE}(?![A-Za-z])|${PROCUREMENT_CHINESE_CURRENCY}|元)`;
const PROCUREMENT_PRICE_NUM = '-?\\d[\\d,]*(?:\\.\\d+)?';
const PROCUREMENT_PRICE_PER = '(?:\\/[^\\s，。；、（）,;()\\[\\]]+)?';
const PROCUREMENT_CAD_UNIT_PRICE = `(?<![A-Za-z])CAD(?![A-Za-z])(?:\\s*[:：]\\s*|\\s+|(?=\\d))-?\\d[\\d,]*(?:\\.\\d+)?\\/[^\\s，。；、（）,;()\\[\\]]+`;
const PROCUREMENT_PRICE_PREFIX_TEXT = new RegExp(
  `单价\\s*(?:[:：]\\s*)?(?:${PROCUREMENT_PRICE_PREFIX})?${PROCUREMENT_PRICE_NUM}(?:\\s*→\\s*(?:${PROCUREMENT_PRICE_PREFIX})?${PROCUREMENT_PRICE_NUM})?(?:\\s*${PROCUREMENT_PRICE_UNIT}${PROCUREMENT_PRICE_PER}|${PROCUREMENT_PRICE_PER})|`
  + `(?:-?${PROCUREMENT_PRICE_SYMBOL}|${PROCUREMENT_PRICE_SYMBOL}-?)\\s*\\d[\\d,]*(?:\\.\\d+)?${PROCUREMENT_PRICE_PER}|`
  + `${PROCUREMENT_CAD_UNIT_PRICE}|`
  + `(?<![A-Za-z0-9])-?${PROCUREMENT_PREFIX_CURRENCY}(?:\\s*[:：]\\s*|\\s+|(?=\\d))-?\\d[\\d,]*(?:\\.\\d+)?${PROCUREMENT_PRICE_PER}`,
  'gi',
);
const PROCUREMENT_PRICE_SUFFIX_TEXT = new RegExp(
  `(?<![A-Za-z0-9-])${PROCUREMENT_PRICE_NUM}\\s*${PROCUREMENT_PRICE_UNIT}${PROCUREMENT_PRICE_PER}`,
  'gi',
);
const TAX_AMOUNT_PREFIX_CUR = `(?:${PROCUREMENT_PRICE_SYMBOL}\\s*|(?<![A-Za-z])${PROCUREMENT_PREFIX_CURRENCY}(?:\\s*[:：]\\s*|\\s+|(?=\\d)))`;
const TAX_AMOUNT_VALUE = `(?:${TAX_AMOUNT_PREFIX_CUR})?-?\\d[\\d,]*(?:\\.\\d+)?(?:\\s*${PROCUREMENT_PRICE_UNIT}|\\s*%)?`;
const BILL_TAX_BASE_TEXT = new RegExp(
  `(?:专票|增值税|进项税|销项税)\\s*(?:[:：]\\s*)?\\d+(?:\\.\\d+)?\\s*%|`
  + `(?:(?:进项|增值|销项)?税额|进项税|销项税|增值税|不含税(?:金额|价)?|未税(?:金额|价)?|计税(?:金额|依据))\\s*(?:[:：]\\s*)?${TAX_AMOUNT_VALUE}|`
  + `税率\\s*(?:[:：]\\s*)?\\d+(?:\\.\\d+)?\\s*%|`
  + `(?<![A-Za-z])(?:tax\\s+rate)(?:\\s*[:：]\\s*|\\s+)\\d+(?:\\.\\d+)?\\s*%|`
  + `(?<![A-Za-z])(?:input\\s+tax|tax\\s+amount|vat|tax)(?:\\s*[:：]\\s*|\\s+)${TAX_AMOUNT_VALUE}|`
  + `(?<![A-Za-z0-9-])\\d+(?:\\.\\d+)?\\s*%\\s*(?:专票|税率|增值税|vat|tax)(?![A-Za-z])`,
  'gi',
);
const maskBillTaxBaseText = (text: string) => text.replace(BILL_TAX_BASE_TEXT, TAX_BASE_MASKED_TEXT);
export const maskSupplierAccountNo = (accountNo: string) => {
  const compact = typeof accountNo === 'string' ? accountNo.replace(/\s+/g, '') : '';
  if (!compact) return '';
  if (/^\*+$/.test(compact)) return '****';
  return compact.length <= 4 ? '****' : `****${compact.slice(-4)}`;
};
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_INLINE_RE = /(?<![0-9a-fA-F])[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![0-9a-fA-F])/g;
const ACCOUNT_TOKEN_REGEX = /([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})|(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?)|(?<![A-Za-z0-9*-])([A-Za-z]{2}\d{2}(?:[ -](?!\d{4}-\d{2}-\d{2})[A-Za-z0-9]{2,4}){3,7}|[A-Za-z]{2}\d{2}[A-Za-z0-9]{10,30})(?![A-Za-z0-9*-])|(?<![A-Za-z0-9*-])([Aa][Cc](?:[Cc][Tt]|[Cc])?-[A-Za-z0-9]{6,})(?![A-Za-z0-9*-])|(?<![A-Za-z0-9*-])(\d{6,})(?![A-Za-z0-9*-])|(?<![A-Za-z0-9*-])(\d{2,6}(?:[ -](?!\d{4}-\d{2}-\d{2})\d{2,6}){1,6})(?![A-Za-z0-9*-])/g;
const maskAccountNumbersInText = (text: string) => text.replace(
  ACCOUNT_TOKEN_REGEX,
  (match, uuidToken?: string, isoDateTime?: string, iban?: string, acCode?: string, longDigits?: string, groupedDigits?: string) => {
    if (uuidToken || isoDateTime) return match;
    if (iban) {
      const compact = iban.replace(/[\s-]+/g, '');
      const digitCount = (compact.match(/\d/g) || []).length;
      return digitCount >= 6 ? `****${compact.slice(-4)}` : match;
    }
    if (acCode) {
      return `****${acCode.slice(-4)}`;
    }
    if (groupedDigits) {
      const digits = groupedDigits.replace(/[\s-]+/g, '');
      return digits.length >= 8 ? `****${digits.slice(-4)}` : match;
    }
    const raw = longDigits || match;
    const digits = raw.replace(/[\s-]/g, '');
    return digits.length >= 6 ? `****${digits.slice(-4)}` : match;
  },
);
const SWIFT_OR_BIC_INLINE_RE = /(?<![A-Za-z0-9])(?:SWIFT(?:\s*\/\s*BIC|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]+|BIC(?:\s*\/\s*SWIFT|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]{6,15}(?![A-Za-z0-9-]))/gi;
const SWIFT_OR_BIC_DOT_RE = /(?<!\s)\s*·\s*(?:SWIFT(?:\s*\/\s*BIC|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]+|BIC(?:\s*\/\s*SWIFT|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]{6,15}(?![A-Za-z0-9-]))/gi;
const SWIFT_OR_BIC_SEG_RE = /^(?:SWIFT(?:\s*\/\s*BIC|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]+|BIC(?:\s*\/\s*SWIFT|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]{6,15})$/i;
const SWIFT_OR_BIC_TRAILING_RE = /(?<![A-Za-z0-9])(?:SWIFT(?:\s*\/\s*BIC|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]+|BIC(?:\s*\/\s*SWIFT|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]{6,15})$/i;
const maskSupplierBankSwiftAndAccountHints = (text: string, accountNo?: string, swift?: string) => {
  let out = text.includes('·') ? text.replace(SWIFT_OR_BIC_DOT_RE, '') : text;
  out = out.replace(SWIFT_OR_BIC_INLINE_RE, 'SWIFT 已隐藏');
  if (typeof swift === 'string') {
    const trimmedSwift = swift.trim();
    if (trimmedSwift.length >= 6) {
      if (out.includes('·')) out = out.replace(new RegExp(`(?<!\\s)\\s*·\\s*${escapeRegExp(trimmedSwift)}(?![A-Za-z0-9])`, 'gi'), '');
      out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(trimmedSwift)}(?![A-Za-z0-9])`, 'gi'), '已隐藏');
    }
  }
  if (typeof accountNo === 'string') {
    const compact = accountNo.replace(/[\s-]+/g, '');
    if (compact.length >= 6 && !/^\*+$/.test(compact) && !/^\*+[^*]{1,4}$/.test(compact)) {
      const flex = compact.split('').map(escapeRegExp).join('[\\s-]*');
      out = out.replace(new RegExp(`(?<![A-Za-z0-9*-])${flex}(?![A-Za-z0-9-])`, 'g'), maskSupplierAccountNo(compact));
    } else if (compact.length >= 4 && compact.length < 6 && !/^\*+$/.test(compact) && !/^\*+[^*]{1,4}$/.test(compact)) {
      const flex = compact.split('').map(escapeRegExp).join('[\\s-]*');
      out = out.replace(new RegExp(`((?:账号|账户|尾号|account(?:\\s*no\\.?)?|acct)[:：\\s]+)${flex}(?![A-Za-z0-9-])`, 'gi'), `$1${maskSupplierAccountNo(compact)}`);
    }
  }
  return out;
};
export const maskSupplierBankSummary = (text: string, accountNo?: string, swift?: string) =>
  maskAccountNumbersInText(maskSupplierBankSwiftAndAccountHints(text, accountNo, swift));
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
function redactNonPlainObject(value: object): string {
  if (value instanceof Date) {
    try {
      const ms = Date.prototype.getTime.call(value);
      return Number.isFinite(ms) ? Date.prototype.toISOString.call(value) : '[InvalidDate]';
    } catch {
      return '[RedactedObject]';
    }
  }
  return '[RedactedObject]';
}
export function collectPureSupplierRelationIds(state: { market?: { relations?: ReadonlyArray<{ id: string; customerId?: string | null; supplierId?: string | null; category?: string | null }> } } | null | undefined): Set<string> {
  return new Set(
    (state?.market?.relations ?? [])
      .filter(rel => !rel.customerId && (Boolean(rel.supplierId) || rel.category === 'Supplier'))
      .map(rel => rel.id),
  );
}
const SUPPLIER_RISK_SIGNAL_RE = /^(?:cert-expired:|cert-expiring:|cert-missing:|over-loss:|supplier-paused:|supplier-blocked:|supplier-)/;
const CUSTOMER_RISK_SIGNAL_RE = /^(?:customer-|credit-over:|credit-overlimit:|credit-overdue:|customer-frozen:|customer-paused:)/;
export function isPureSupplierRisk(
  risk: { source?: { kind?: string; id?: string; label?: string }; signalKey?: string } | null | undefined,
  pureSupplierRelationIds?: ReadonlySet<string> | null,
): boolean {
  if (!risk) return false;
  return risk.source?.kind === 'supplier'
    || (risk.source?.kind === 'relation' && (!risk.source.id ? risk.source.label === '已隐藏' : Boolean(pureSupplierRelationIds?.has(risk.source.id))))
    || (typeof risk.signalKey === 'string' && (
      SUPPLIER_RISK_SIGNAL_RE.test(risk.signalKey)
      || Boolean(pureSupplierRelationIds?.has(risk.signalKey.split(':')[1] || ''))
    ));
}

export function collectPureCustomerRelationIds(state: { market?: { relations?: ReadonlyArray<{ id: string; customerId?: string | null; supplierId?: string | null; category?: string | null }> } } | null | undefined): Set<string> {
  return new Set(
    (state?.market?.relations ?? [])
      .filter(rel => !rel.supplierId && (Boolean(rel.customerId) || rel.category === 'Customer'))
      .map(rel => rel.id),
  );
}
export function isPureCustomerRisk(
  risk: { source?: { kind?: string; id?: string; label?: string }; signalKey?: string } | null | undefined,
  pureCustomerRelationIds?: ReadonlySet<string> | null,
): boolean {
  if (!risk) return false;
  return risk.source?.kind === 'customer'
    || (risk.source?.kind === 'relation' && (!risk.source.id ? risk.source.label === '已隐藏' : Boolean(pureCustomerRelationIds?.has(risk.source.id))))
    || (typeof risk.signalKey === 'string' && (
      CUSTOMER_RISK_SIGNAL_RE.test(risk.signalKey)
      || Boolean(pureCustomerRelationIds?.has(risk.signalKey.split(':')[1] || ''))
    ));
}

export const MAX_PROPOSAL_UNWRAP_DEPTH = 8;
const MAX_MASK_RECURSION_DEPTH = 64;
const MAX_MASK_NODE_VISITS = 20000;
type MaskVisitBudget = { count: number };
export type UnwrappedProposalCommand = {
  targetType: string;
  targetPayload?: Record<string, unknown>;
  tooDeep: boolean;
  invalid: boolean;
};
/** 递归解包 agent.proposal.create（有深度上限与环/非普通对象校验，异常一律 fail-closed）。 */
export function unwrapProposalCommand(type: unknown, payload: unknown, maxDepth = MAX_PROPOSAL_UNWRAP_DEPTH): UnwrappedProposalCommand {
  if (typeof type !== 'string') return { targetType: '', tooDeep: false, invalid: true };
  if (type !== 'agent.proposal.create') {
    if (payload === undefined) return { targetType: type, tooDeep: false, invalid: false };
    if (!isPlainObject(payload)) return { targetType: type, tooDeep: false, invalid: true };
    return { targetType: type, targetPayload: payload, tooDeep: false, invalid: false };
  }
  if (!isPlainObject(payload)) return { targetType: '', tooDeep: false, invalid: true };
  const seen = new WeakSet<object>();
  seen.add(payload);
  let cursorType: string = type;
  let cursorPayload: unknown = payload;
  let depth = 0;
  while (cursorType === 'agent.proposal.create') {
    if (depth >= maxDepth) return { targetType: '', tooDeep: true, invalid: true };
    if (!isPlainObject(cursorPayload)) return { targetType: '', tooDeep: false, invalid: true };
    const cmd = cursorPayload.command;
    if (!isPlainObject(cmd) || seen.has(cmd)) return { targetType: '', tooDeep: false, invalid: true };
    seen.add(cmd);
    if (typeof cmd.type !== 'string') return { targetType: '', tooDeep: false, invalid: true };
    const nextType = cmd.type;
    const nextPayload = cmd.payload;
    depth++;
    if (nextType === 'agent.proposal.create') {
      if (!isPlainObject(nextPayload) || seen.has(nextPayload)) return { targetType: '', tooDeep: false, invalid: true };
      seen.add(nextPayload);
    }
    cursorType = nextType;
    cursorPayload = nextPayload;
  }
  if (cursorPayload === undefined) return { targetType: cursorType, tooDeep: false, invalid: false };
  if (!isPlainObject(cursorPayload)) return { targetType: '', tooDeep: false, invalid: true };
  return { targetType: cursorType, targetPayload: cursorPayload, tooDeep: false, invalid: false };
}
function maskProposalSummary(summary: unknown, maskText: (text: string) => string, maskOther: (value: unknown) => unknown): unknown[] {
  if (Array.isArray(summary)) {
    return summary.map(item => {
      if (item === summary) return '[Circular]';
      return typeof item === 'string' ? maskText(item) : maskOther(item);
    });
  }
  if (typeof summary === 'string') return [maskText(summary)];
  return [];
}
const normalizeSupplierBankKey = (key: string) => key.toLowerCase().replace(/[_-]/g, '');
const SUPPLIER_BANK_ACCOUNT_KEYS = new Set(['accountno', 'iban', 'bankaccount', 'beneficiaryaccount', 'payeeaccount']);
const SUPPLIER_BANK_DROP_KEYS = new Set(['swift', 'bic', 'swiftcode']);
function collectSupplierBankHints(root: unknown): { accountNos: string[]; swifts: string[] } {
  const accountNos = new Set<string>();
  const swifts = new Set<string>();
  const seen = new WeakSet<object>();
  const walk = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || depth >= MAX_MASK_RECURSION_DEPTH || seen.has(value)) return;
    if (Array.isArray(value)) {
      seen.add(value);
      for (const item of value) walk(item, depth + 1);
      return;
    }
    if (!isPlainObject(value)) return;
    seen.add(value);
    for (const [key, item] of Object.entries(value)) {
      const norm = normalizeSupplierBankKey(key);
      if (SUPPLIER_BANK_ACCOUNT_KEYS.has(norm) && (typeof item === 'string' || typeof item === 'number')) {
        const text = String(item).trim();
        if (text) accountNos.add(text);
      } else if (SUPPLIER_BANK_DROP_KEYS.has(norm) && typeof item === 'string' && item.trim()) {
        swifts.add(item);
      }
      walk(item, depth + 1);
    }
  };
  walk(root, 0);
  return { accountNos: [...accountNos], swifts: [...swifts] };
}
const LABELED_BANK_ACCOUNT_RE = /((?:收款账号|付款账号|银行账号|开户账号|Bank\s+Account(?:\s+No\.?)?|Account\s+No\.?|Beneficiary\s+Account(?:\s+No\.?)?|Payee\s+Account(?:\s+No\.?)?)\s*[:：]\s*)([A-Za-z0-9]{2,}(?:[\s-](?!(?:19|20)\d{2}-\d{2}-\d{2}\b)(?!(?:USD|CNY|RMB|EUR|GBP|HKD|JPY|AUD|CAD|SGD|SWIFT|BIC)\b)(?=[A-Za-z0-9]*\d)[A-Za-z0-9]+)*)(?![A-Za-z0-9])/gi;
export function collectCompanyBankMaskHints(state: MistState): { accountNos: string[]; swifts: string[] } {
  const accountNos = new Set<string>();
  const swifts = new Set<string>();
  for (const acc of state.bankAccounts || []) {
    if (acc.accountNo?.trim()) accountNos.add(acc.accountNo.trim());
    const swift = (acc as { swift?: string }).swift;
    if (typeof swift === 'string' && swift.trim()) swifts.add(swift.trim());
  }
  if (state.settings?.companyProfile?.bankAccount?.trim()) accountNos.add(state.settings.companyProfile.bankAccount.trim());
  if (state.settings?.companyProfile?.swift?.trim()) swifts.add(state.settings.companyProfile.swift.trim());
  for (const credit of state.platform?.credits || []) {
    for (const pv of credit.printVersions || []) {
      const issuer = (pv as any)?.snapshot?.issuer;
      if (typeof issuer?.bankAccount === 'string' && issuer.bankAccount.trim()) accountNos.add(issuer.bankAccount.trim());
      if (typeof issuer?.swift === 'string' && issuer.swift.trim()) swifts.add(issuer.swift.trim());
    }
  }
  for (const st of state.customerStatements || []) {
    for (const sec of (st as any)?.snapshot?.sections || []) {
      const remits = Array.isArray(sec?.remit) ? sec.remit : (sec?.remit && typeof sec.remit === 'object' ? [sec.remit] : []);
      for (const r of remits) {
        if (typeof r?.accountNo === 'string' && r.accountNo.trim()) accountNos.add(r.accountNo.trim());
        if (typeof r?.iban === 'string' && r.iban.trim()) accountNos.add(r.iban.trim());
        if (typeof r?.swift === 'string' && r.swift.trim()) swifts.add(r.swift.trim());
      }
    }
  }
  return { accountNos: [...accountNos], swifts: [...swifts] };
}
export function collectSupplierBankMaskHints(state: MistState): { accountNos: string[]; swifts: string[] } {
  const accountNos = new Set<string>();
  const swifts = new Set<string>();
  for (const sup of state.market?.suppliers || []) {
    for (const acc of (sup as { bankAccounts?: Array<Record<string, unknown>> }).bankAccounts || []) {
      if (typeof acc?.accountNo === 'string' && acc.accountNo.trim()) accountNos.add(acc.accountNo.trim());
      if (typeof acc?.iban === 'string' && acc.iban.trim()) accountNos.add(acc.iban.trim());
      if (typeof acc?.swift === 'string' && acc.swift.trim()) swifts.add(acc.swift.trim());
    }
  }
  for (const req of state.payables?.requests || []) {
    const payee = (req as { payee?: Record<string, unknown> }).payee;
    if (typeof payee?.accountNo === 'string' && payee.accountNo.trim()) accountNos.add(payee.accountNo.trim());
    if (typeof payee?.iban === 'string' && payee.iban.trim()) accountNos.add(payee.iban.trim());
    if (typeof payee?.swift === 'string' && payee.swift.trim()) swifts.add(payee.swift.trim());
  }
  return { accountNos: [...accountNos], swifts: [...swifts] };
}
/** 人类非 Agent 模式下剔除本公司与供应商共享的银行账号/SWIFT（如共享开户行 SWIFT），防止误掩码本公司合法可见银行信息。 */
export function filterSupplierBankHintsForHuman(
  supplierHints: { accountNos?: readonly string[]; swifts?: readonly string[] } | null | undefined,
  companyHints: { accountNos?: readonly string[]; swifts?: readonly string[] } | null | undefined,
): { accountNos: string[]; swifts: string[] } {
  const allowedAcc = new Set((companyHints?.accountNos ?? []).map(s => (typeof s === 'string' ? s.replace(/[\s-]+/g, '').toUpperCase() : '')).filter(Boolean));
  const allowedSw = new Set((companyHints?.swifts ?? []).map(s => (typeof s === 'string' ? s.trim().toUpperCase() : '')).filter(Boolean));
  return {
    accountNos: [...new Set((supplierHints?.accountNos ?? []).filter((a): a is string => typeof a === 'string' && Boolean(a.trim())))]
      .filter(a => !allowedAcc.has(a.replace(/[\s-]+/g, '').toUpperCase())),
    swifts: [...new Set((supplierHints?.swifts ?? []).filter((s): s is string => typeof s === 'string' && Boolean(s.trim())))]
      .filter(s => !allowedSw.has(s.trim().toUpperCase())),
  };
}
function maskAccountNumbersPreserving(text: string, preservedAccountNos: readonly string[]): string {
  const normalized = [...new Set(preservedAccountNos.map(a => (typeof a === 'string' ? a.replace(/[\s-]+/g, '') : '')).filter(c => c.length >= 6))]
    .sort((a, b) => b.length - a.length);
  if (!normalized.length) return maskAccountNumbersInText(text);
  const saved: string[] = [];
  let protectedText = text;
  for (const compact of normalized) {
    const flex = compact.split('').map(escapeRegExp).join('[\\s-]*');
    protectedText = protectedText.replace(new RegExp(`(?<![A-Za-z0-9*-])${flex}(?![A-Za-z0-9-])`, 'gi'), match => {
      const idx = saved.push(match) - 1;
      return `\u0000COACC_${idx}\u0000`;
    });
  }
  const masked = maskAccountNumbersInText(protectedText);
  return saved.length
    ? masked.replace(/\u0000COACC_(\d+)\u0000/g, (_m, rawIdx: string) => saved[Number(rawIdx)] ?? '')
    : masked;
}
export function maskKnownBankHintsOnly(text: string, accountNos: readonly string[], swifts: readonly string[]): string {
  let out = text;
  for (const swift of swifts) {
    const trimmedSwift = typeof swift === 'string' ? swift.trim() : '';
    if (trimmedSwift.length >= 6) {
      if (out.includes('·')) out = out.replace(new RegExp(`(?<!\\s)\\s*·\\s*${escapeRegExp(trimmedSwift)}(?![A-Za-z0-9])`, 'gi'), '');
      out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(trimmedSwift)}(?![A-Za-z0-9])`, 'gi'), '已隐藏');
    }
  }
  for (const accountNo of accountNos) {
    if (typeof accountNo !== 'string') continue;
    const compact = accountNo.replace(/[\s-]+/g, '');
    if (compact.length >= 6 && !/^\*+$/.test(compact) && !/^\*+[^*]{1,4}$/.test(compact)) {
      const flex = compact.split('').map(escapeRegExp).join('[\\s-]*');
      out = out.replace(new RegExp(`(?<![A-Za-z0-9*-])${flex}(?![A-Za-z0-9-])`, 'gi'), maskSupplierAccountNo(compact));
    } else if (compact.length >= 4 && compact.length < 6 && !/^\*+$/.test(compact) && !/^\*+[^*]{1,4}$/.test(compact)) {
      const flex = compact.split('').map(escapeRegExp).join('[\\s-]*');
      out = out.replace(new RegExp(`((?:账号|账户|尾号|account(?:\\s*no\\.?)?|acct)[:：\\s]+)${flex}(?![A-Za-z0-9-])`, 'gi'), `$1${maskSupplierAccountNo(compact)}`);
    }
  }
  return out;
}
const EXPLICIT_BANK_ACCOUNT_LABEL_RE = /((?:(?:收款|付款|退款|汇款|打款|转账|结算|结汇|外币|银行|开户|公司|对公)账[号户]|(?:Bank|Beneficiary|Payee|Refund)\s+Account(?:\s+No\.?)?|Account\s+No\.?)\s*(?:[:：#]\s*|\s+))([A-Za-z0-9]{2,}(?:[\s-](?!(?:19|20)\d{2}-\d{2}-\d{2}\b)(?!(?:USD|CNY|RMB|EUR|GBP|HKD|JPY|AUD|CAD|SGD|SWIFT|BIC)\b)(?=[A-Za-z0-9]*\d)[A-Za-z0-9]+)*)(?![A-Za-z0-9])/gi;
const EXPLICIT_BARE_ACCOUNT_DIGITS_RE = /((?:(?<![\u4e00-\u9fff])账[号户]|\bAccount)\s*(?:[:：#]\s*|\s+))(\d+(?:[\s-](?!(?:19|20)\d{2}-\d{2}-\d{2}\b)\d+)*)(?![A-Za-z0-9])/gi;
const EXPLICIT_IBAN_LABEL_RE = /(\bIBAN\s*(?:[:：#]\s*|\s+))([A-Za-z]{2}\d{2}(?:[\s-](?!(?:SWIFT|BIC|USD|CNY|RMB|EUR|GBP|HKD)\b)[A-Za-z]{4})?[A-Za-z0-9]*(?:[\s-](?!(?:19|20)\d{2}-\d{2}-\d{2}\b)(?!(?:USD|CNY|RMB|EUR|GBP|HKD|JPY|AUD|CAD|SGD|SWIFT|BIC)\b)(?=[A-Za-z0-9]*\d)[A-Za-z0-9]+)*)(?![A-Za-z0-9])/gi;
export function maskLabeledBankAccounts(text: string, allowedAccountNos: readonly string[] = []): string {
  if (typeof text !== 'string' || !text) return text;
  const allowed = new Set(
    allowedAccountNos
      .map(s => (typeof s === 'string' ? s.replace(/[\s-]+/g, '').toUpperCase() : ''))
      .filter(Boolean),
  );
  const makeMask = (minLen: number, maxLen: number) => (match: string, prefix: string, value: string): string => {
    const trimmed = value.trim();
    if (!trimmed || /^\*+[^*]{0,4}$/.test(trimmed) || trimmed === '已隐藏') return match;
    if (!/\d/.test(trimmed)) return match;
    const compact = trimmed.replace(/[\s-]+/g, '').toUpperCase();
    if (compact.length < minLen || compact.length > maxLen) return match;
    if (allowed.has(compact)) return match;
    if (allowed.size > 0 && /\s/.test(trimmed)) {
      const parts = trimmed.split(/\s+/);
      let acc = '';
      for (let i = 0; i < parts.length - 1; i++) {
        acc += parts[i].replace(/-/g, '').toUpperCase();
        if (allowed.has(acc)) return match;
      }
    }
    return `${prefix}${maskSupplierAccountNo(trimmed)}`;
  };
  return text
    .replace(LABELED_BANK_ACCOUNT_RE, makeMask(4, 36))
    .replace(EXPLICIT_BANK_ACCOUNT_LABEL_RE, makeMask(6, 36))
    .replace(EXPLICIT_BARE_ACCOUNT_DIGITS_RE, makeMask(8, 36))
    .replace(EXPLICIT_IBAN_LABEL_RE, makeMask(12, 34));
}
const EXPLICIT_SWIFT_LABEL_RE = /(\b(?:SWIFT(?:\s*\/\s*BIC)?|BIC)\s*(?:code|码|号)?\s*)([:：#]\s*|\s+)([A-Za-z]{4}[A-Za-z]{2}[A-Za-z0-9]{2,5})(?![A-Za-z0-9])/gi;
export function maskExplicitSwiftLabels(text: string, allowedSwifts: readonly string[] = []): string {
  if (typeof text !== 'string' || !text) return text;
  const allowed = new Set(allowedSwifts.map(s => (typeof s === 'string' ? s.trim().toUpperCase() : '')).filter(Boolean));
  return text.replace(EXPLICIT_SWIFT_LABEL_RE, (match, label: string, sep: string, code: string) => {
    const hasExplicitPunct = /[:：#]/.test(sep);
    const isAllUpper = code === code.toUpperCase();
    const hasDigit = /\d/.test(code);
    // 仅空格分隔且全小写/首字母大写无数字（如 "by SWIFT transfer" / "SWIFT document"）为正常英文短语，不误杀。
    if (!hasExplicitPunct && !isAllUpper && !hasDigit) return match;
    return allowed.has(code.toUpperCase()) ? match : `${label}${sep}已隐藏`;
  });
}
function maskSupplierBankTargetedWithHints(text: string, accountNos: string[], swifts: string[]): string {
  const count = Math.max(1, accountNos.length, swifts.length);
  let out = text;
  for (let i = 0; i < count; i++) out = maskSupplierBankSwiftAndAccountHints(out, accountNos[i], swifts[i]);
  return out.replace(LABELED_BANK_ACCOUNT_RE, (_m, prefix: string, value: string) => {
    const trimmed = value.trim();
    if (!trimmed || /^\*+[^*]{0,4}$/.test(trimmed) || trimmed === '已隐藏') return _m;
    return `${prefix}${maskSupplierAccountNo(trimmed)}`;
  });
}
export function maskSupplierBankTextWithHints(text: string, accountNos: string[], swifts: string[]): string {
  return maskAccountNumbersInText(maskSupplierBankTargetedWithHints(text, accountNos, swifts));
}
type SupplierBankMaskContext = {
  accountNos: string[];
  swifts: string[];
  activeDepth: WeakMap<object, number>;
  memo: WeakMap<object, unknown>;
  memoCmd: WeakMap<object, unknown>;
};
function maskSupplierBankPayload(
  value: unknown,
  rawAccountNo?: string | string[],
  rawSwift?: string | string[],
  seen?: WeakSet<object>,
  budget: MaskVisitBudget = { count: 0 },
  preserveCompanyHints?: { accountNos: string[]; swifts: string[] },
): unknown {
  const accountNos = Array.isArray(rawAccountNo) ? rawAccountNo : (typeof rawAccountNo === 'string' && rawAccountNo ? [rawAccountNo] : []);
  const swifts = Array.isArray(rawSwift) ? rawSwift : (typeof rawSwift === 'string' && rawSwift ? [rawSwift] : []);
  const ctx: SupplierBankMaskContext = {
    accountNos,
    swifts,
    activeDepth: new WeakMap(),
    memo: new WeakMap(),
    memoCmd: new WeakMap(),
  };
  if (seen) void seen;
  const walk = (node: unknown, depth: number, preserveCommandType: boolean): { value: unknown; minBackEdge: number; hitLimit: boolean } => {
    if (typeof node === 'string') {
      if (preserveCompanyHints) {
        let masked = maskKnownBankHintsOnly(node, ctx.accountNos, ctx.swifts);
        masked = maskLabeledBankAccounts(
          maskExplicitSwiftLabels(masked, preserveCompanyHints.swifts),
          preserveCompanyHints.accountNos,
        );
        masked = maskAccountNumbersPreserving(masked, preserveCompanyHints.accountNos);
        return { value: masked, minBackEdge: Infinity, hitLimit: false };
      }
      const masked = maskLabeledBankAccounts(
        maskExplicitSwiftLabels(maskSupplierBankTextWithHints(node, ctx.accountNos, ctx.swifts)),
      );
      return { value: masked, minBackEdge: Infinity, hitLimit: false };
    }
    if (!node || typeof node !== 'object') return { value: node, minBackEdge: Infinity, hitLimit: false };
    if (!Array.isArray(node) && !isPlainObject(node)) return { value: redactNonPlainObject(node), minBackEdge: Infinity, hitLimit: false };
    if (++budget.count > MAX_MASK_NODE_VISITS) return { value: '[RedactedObject]', minBackEdge: Infinity, hitLimit: true };
    if (seen?.has(node)) return { value: '[Circular]', minBackEdge: -1, hitLimit: false };
    const existingDepth = ctx.activeDepth.get(node);
    if (existingDepth !== undefined) return { value: '[Circular]', minBackEdge: existingDepth, hitLimit: false };
    if (depth >= MAX_MASK_RECURSION_DEPTH) return { value: '[RedactedObject]', minBackEdge: Infinity, hitLimit: true };
    const cache = preserveCommandType ? ctx.memoCmd : ctx.memo;
    if (cache.has(node)) return { value: cache.get(node), minBackEdge: Infinity, hitLimit: false };
    ctx.activeDepth.set(node, depth);
    let minBackEdge = Infinity;
    let hitLimit = false;
    try {
      let out: unknown;
      if (Array.isArray(node)) {
        out = node.map(item => {
          const child = walk(item, depth + 1, false);
          if (child.minBackEdge < minBackEdge) minBackEdge = child.minBackEdge;
          if (child.hitLimit) hitLimit = true;
          return child.value;
        });
      } else {
        const entries: Array<[string, unknown]> = [];
        for (const [key, item] of Object.entries(node)) {
          const norm = normalizeSupplierBankKey(key);
          if (SUPPLIER_BANK_DROP_KEYS.has(norm)) continue;
          if (SUPPLIER_BANK_ACCOUNT_KEYS.has(norm) && (typeof item === 'string' || typeof item === 'number')) {
            entries.push([key, maskSupplierAccountNo(String(item))]);
            continue;
          }
          if (preserveCommandType && key === 'type' && typeof item === 'string') {
            entries.push([key, item]);
            continue;
          }
          const child = walk(item, depth + 1, key === 'command');
          if (child.minBackEdge < minBackEdge) minBackEdge = child.minBackEdge;
          if (child.hitLimit) hitLimit = true;
          entries.push([key, child.value]);
        }
        out = Object.fromEntries(entries);
      }
      if (minBackEdge >= depth && !hitLimit) cache.set(node, out);
      return { value: out, minBackEdge, hitLimit };
    } finally {
      ctx.activeDepth.delete(node);
    }
  };
  const res = walk(value, 0, false);
  return budget.count > MAX_MASK_NODE_VISITS ? '[RedactedObject]' : res.value;
}
const isSupplierBankOrPayableCommand = (type?: string) =>
  typeof type === 'string' && (
    type.startsWith('market.supplier.bank.')
    || type.startsWith('payable.request.')
    || type.startsWith('payable.payment.')
    || type.startsWith('finance.account.')
  );
export const maskSupplierPayeeSnapshot = (value: string, payee?: { accountName?: string; bankName?: string; accountNo?: string; swift?: string }) => {
  const noteMatch = /(（[^（）]*）|\([^()]*\))\s*$/.exec(value);
  const note = noteMatch ? noteMatch[0] : '';
  const body = noteMatch ? value.slice(0, noteMatch.index) : value;
  const acctCompact = typeof payee?.accountNo === 'string' ? payee.accountNo.replace(/\s+/g, '') : '';
  const swiftCompact = typeof payee?.swift === 'string' ? payee.swift.replace(/\s+/g, '') : '';
  if (!body.includes('·')) {
    const trimmed = body.trim(), compact = trimmed.replace(/\s+/g, '');
    if (acctCompact && compact === acctCompact) return maskSupplierAccountNo(trimmed) + note;
    let cleaned = body.replace(SWIFT_OR_BIC_INLINE_RE, 'SWIFT 已隐藏');
    if (swiftCompact.length >= 6) {
      cleaned = cleaned.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(swiftCompact)}(?![A-Za-z0-9])`, 'gi'), '已隐藏');
    }
    if (acctCompact.length >= 4 && !/^\*+$/.test(acctCompact) && !/^\*+[^*]{1,4}$/.test(acctCompact)) {
      const flex = acctCompact.replace(/-/g, '').split('').map(escapeRegExp).join('[\\s-]*');
      cleaned = cleaned.replace(new RegExp(`(?<![A-Za-z0-9*-])${flex}(?![A-Za-z0-9-])`, 'g'), maskSupplierAccountNo(acctCompact));
    }
    return maskAccountNumbersInText(cleaned) + note;
  }
  const rawSegments = body.split(/(?<!\s)\s*·\s*/);
  const outSegments: string[] = [];
  const nonSwiftIndices: number[] = [];
  for (const rawSeg of rawSegments) {
    const seg = rawSeg.trim();
    if (!seg) continue;
    if (SWIFT_OR_BIC_SEG_RE.test(seg) || (swiftCompact && seg.toUpperCase() === swiftCompact.toUpperCase())) {
      continue;
    }
    const trailingSwift = SWIFT_OR_BIC_TRAILING_RE.exec(seg);
    if (trailingSwift && trailingSwift.index > 0) {
      nonSwiftIndices.push(outSegments.length);
      outSegments.push(seg.slice(0, trailingSwift.index).trim());
      continue;
    }
    nonSwiftIndices.push(outSegments.length);
    outSegments.push(seg);
  }
  if (nonSwiftIndices.length) {
    let targetIdx = -1;
    if (acctCompact) {
      for (let i = nonSwiftIndices.length - 1; i >= 0; i--) {
        const segIdx = nonSwiftIndices[i];
        if (outSegments[segIdx].replace(/\s+/g, '') === acctCompact) { targetIdx = segIdx; break; }
      }
    }
    if (targetIdx < 0) {
      const lastIdx = nonSwiftIndices[nonSwiftIndices.length - 1];
      const lastSeg = outSegments[lastIdx];
      if (nonSwiftIndices.length >= 2 && (/[0-9*]/.test(lastSeg) || !acctCompact)) {
        targetIdx = lastIdx;
      }
    }
    if (targetIdx >= 0) {
      outSegments[targetIdx] = maskSupplierAccountNo(outSegments[targetIdx]);
    }
  }
  return outSegments.join(' · ') + note;
};
export const PROCUREMENT_PRICE_MASKED_TEXT = '已隐藏';
export const ALLOWED_QUOTE_APPROVAL_DETAIL_LABELS = new Set(['报价', '客户', '金额', '贸易与付款', '有效期', '低于 MOQ']);
const QUOTE_COST_TEXT = /(?:参考成本|单位成本|单件成本|采购成本|核算成本|目标(?:销售)?毛利(?:率)?|成本加成(?:率)?|净利润(?:率)?|净利(?:率)?|毛利率|毛利额|毛利|利润率|利润|加价(?:率)?|加成(?:率)?|底价(?:线)?|底线|成本|(?<![A-Za-z-])(?:gross\s+profit|net\s+profit|unit\s+cost|margin(?:\s+floor)?|markup|profit|cost)(?![A-Za-z-]))(?:\s*(?:[:：=(（]|<=|>=|≤|≥|<|>|小于|大于|仅剩|偏低|偏高|已降至|已涨至|降至|涨至|调整为|为|是|低于|高于|不足|不到|约|仅|只有|(?<![A-Za-z])(?:below|under|above|is|at|of)(?![A-Za-z]))){0,4}\s*(?:(?:RMB|CNY|USD|EUR|GBP|HKD|JPY|¥|￥|\$|€|£)\s*)?[+\-~≈]?\d[\d,]*(?:\.\d+)?(?:\s*(?:%|RMB|CNY|USD|EUR|GBP|HKD|JPY|元|块|美元|欧元|人民币)|(?!(?:\d|[.,]\d))(?!\s+(?:exhibition|fair|show|season|event|campaign|collection|trip|pcs|pieces|units|sets|meters|metres|yards)\b))/gi;
const EXPLICIT_PROCUREMENT_PRICE_TEXT = /(?:采购(?:单)?价|采购金额|采购总额|采购合同\s*\S+\s*金额|合同金额|质量扣款|扣款金额|出厂(?:单)?价|加工(?:单)?价|加工费|工厂(?:报)?价|供应商(?:报)?价|进货(?:单)?价|进价|坯布(?:单)?价|单价|(?<![A-Za-z-])(?:purchase\s+(?:unit\s+)?price|factory\s+price|supplier\s+(?:unit\s+)?price|procurement\s+price|ex-factory\s+price|unit\s+price)(?![A-Za-z-]))(?:\s*(?:[:：=(（]|<=|>=|≤|≥|<|>|为|是|约|调整为|降至|涨至|已登记|本次|(?<![A-Za-z])(?:is|at|of)(?![A-Za-z]))){0,3}\s*(?:(?:RMB|CNY|USD|EUR|GBP|HKD|JPY|AED|CAD|AUD|SGD|CHF|KRW|¥|￥|\$|€|£)\s*)?[+\-~≈]?\d[\d,]*(?:\.\d+)?(?:\s*(?:RMB|CNY|USD|EUR|GBP|HKD|JPY|AED|CAD|AUD|SGD|CHF|KRW|元|块|美元|欧元|人民币))?(?:\s*\/\s*[\u4e00-\u9fa5A-Za-z]{1,6})?/gi;
export const canReadProcurementPrice = (actor: TokenPayload) => hasScope(actor, 'procurement:write') || hasScope(actor, 'reports:admin');
export const canReadProductCost = (actor: TokenPayload) => canReadProcurementPrice(actor) || hasScope(actor, 'pricing:read') || hasScope(actor, 'sensitive:cost');
export const canReadProductSourcePrice = (actor: TokenPayload) => hasScope(actor, 'suppliers:read') && canReadProductCost(actor);
export const canReadQuotationCost = (actor: TokenPayload) => hasScope(actor, 'pricing:read') || hasScope(actor, 'reports:admin') || hasScope(actor, 'quotations:approve') || hasScope(actor, 'sensitive:cost');
export const canReadBomCost = (actor: TokenPayload) => hasScope(actor, 'sensitive:cost' as PermissionScope) || hasScope(actor, 'bom:write') || hasScope(actor, 'bom:admin') || hasScope(actor, 'reports:admin');
export const canReadFabricCost = (actor: TokenPayload) => hasScope(actor, 'sensitive:cost' as PermissionScope) || hasScope(actor, 'pricing:admin' as PermissionScope);
export const canReadSupplierBank = (actor: TokenPayload) => hasScope(actor, 'invoices:write') || hasScope(actor, 'vouchers:read') || hasScope(actor, 'vouchers:write');
export const isProcurementPriceCommand = (type?: string) => typeof type === 'string' && (type.startsWith('fulfillment.procurement.') || type.startsWith('rfq.') || type === 'sourcing.purchase.transfer' || type === 'fulfillment.stock.receiveOther' || type === 'fabric.answer' || type === 'fulfillment.qc.dispose' || type === 'fulfillment.inventory.quarantine.recovery' || type === 'fulfillment.inventory.quarantine.recovery.revoke' || type === 'fulfillment.inventory.quarantine.noRecovery');
export const isQuotationCostCommand = (type?: string) => typeof type === 'string' && (type.startsWith('market.quotation.') || type === 'market.marginFloor.set' || type.startsWith('platform.pricing.') || type === 'platform.pricingParams.set');
export const isBomCostCommand = (type?: string) => type === 'platform.bom.save';
export const isProductCostCommand = (type?: string) => type === 'market.product.save' || type === 'market.import';
export const isProductSourcePriceCommand = (type?: string) => type === 'market.product.source.save' || type === 'market.product.source.remove';
export const isFabricCostCommand = (type?: string) => typeof type === 'string' && type.startsWith('platform.fabricCost.');
export const isSharedEmailSensitiveCommand = (type?: string) =>
  type === 'email.draft.save'
  || type === 'email.followUp'
  || type === 'email.server.send.begin'
  || type === 'email.template.save'
  || type === 'email.extraction.review'
  || type === 'email.extraction.resolve'
  || type === 'email.submitExtraction'
  || type === 'email.server.analysis';
const INTERNAL_SUPPLY_MARKUP_TEXT = /(?:内部(?:供料)?(?:加成|加价)(?:率|比例)?|markupPercent|internal\s+markup)\s*(?:[:：=]|为|是|调整为|至|→)?\s*-?\d+(?:\.\d+)?\s*%?/gi;
const isInternalSupplyMarkupCommand = (type?: string) => type === 'order.create' || type === 'order.governance.saveDraft';
export function hasExplicitInternalSupplyMarkup(command?: { type?: unknown; payload?: unknown }): boolean {
  if (!command || typeof command.type !== 'string' || !isPlainObject(command.payload)) return false;
  if (command.type === 'order.create') {
    const gov = command.payload.governance;
    const supply = isPlainObject(gov) ? gov.internalSupply : undefined;
    return isPlainObject(supply) && Object.prototype.hasOwnProperty.call(supply, 'markupPercent') && supply.markupPercent !== undefined;
  }
  if (command.type === 'order.governance.saveDraft') {
    const input = command.payload.input;
    const supply = isPlainObject(input) ? input.internalSupply : undefined;
    return isPlainObject(supply) && Object.prototype.hasOwnProperty.call(supply, 'markupPercent') && supply.markupPercent !== undefined;
  }
  return false;
}
export function maskInternalSupplyMarkupInput(type: string, payload: Record<string, unknown>): Record<string, unknown> {
  if (!isPlainObject(payload)) return {};
  const unwrapped = unwrapProposalCommand(type, payload);
  const isInvalidType = typeof type !== 'string' || !type.trim();
  const isProposalWrapper = type === 'agent.proposal.create';
  const failClosed = unwrapped.tooDeep || unwrapped.invalid || isInvalidType;
  if (!isInternalSupplyMarkupCommand(unwrapped.targetType) && !(failClosed && (isProposalWrapper || isInvalidType))) return payload;
  const masked = stripInternalSupplyMarkupValue(payload);
  return isPlainObject(masked) ? masked : {};
}
export const maskInternalSupplyMarkupText = (text: string) => text.replace(INTERNAL_SUPPLY_MARKUP_TEXT, PROCUREMENT_PRICE_MASKED_TEXT);
function stripInternalSupplyMarkupFromContract<T>(contract: T): T {
  if (!isPlainObject(contract)) return contract;
  const supply = contract.internalSupply;
  if (!isPlainObject(supply) || !Object.prototype.hasOwnProperty.call(supply, 'markupPercent')) return contract;
  const { markupPercent, ...safeSupply } = supply;
  const nextSupply = markupPercent !== undefined ? { ...safeSupply, markupMasked: true } : safeSupply;
  return { ...contract, internalSupply: nextSupply } as T;
}
function stripInternalSupplyMarkupValue(value: unknown, insideInternalSupply = false, budget: MaskVisitBudget = { count: 0 }, seen?: WeakSet<object>): unknown {
  const activeDepth = new WeakMap<object, number>();
  const walk = (node: unknown, depth: number, inSupply: boolean): { value: unknown; changed: boolean } => {
    if (typeof node === 'string') {
      const next = maskInternalSupplyMarkupText(node);
      return { value: next, changed: next !== node };
    }
    if (!node || typeof node !== 'object') return { value: node, changed: false };
    if (!Array.isArray(node) && !isPlainObject(node)) return { value: redactNonPlainObject(node), changed: true };
    if (++budget.count > MAX_MASK_NODE_VISITS) return { value: '[RedactedObject]', changed: true };
    if (seen?.has(node)) return { value: '[Circular]', changed: true };
    if (activeDepth.has(node)) return { value: '[Circular]', changed: true };
    if (depth >= MAX_MASK_RECURSION_DEPTH) return { value: '[RedactedObject]', changed: true };
    activeDepth.set(node, depth);
    try {
      if (Array.isArray(node)) {
        let changed = false;
        const out = node.map(item => {
          const child = walk(item, depth + 1, inSupply);
          if (child.changed) changed = true;
          return child.value;
        });
        return { value: changed ? out : node, changed };
      }
      let changed = false;
      const entries: Array<[string, unknown]> = [];
      for (const [key, item] of Object.entries(node)) {
        if (inSupply && key === 'markupPercent') {
          changed = true;
          continue;
        }
        const child = walk(item, depth + 1, inSupply || key === 'internalSupply');
        if (child.changed) changed = true;
        entries.push([key, child.value]);
      }
      return { value: changed ? Object.fromEntries(entries) : node, changed };
    } finally {
      activeDepth.delete(node);
    }
  };
  return walk(value, 0, insideInternalSupply).value;
}
/**
 * 掩码内部供料加成率（sensitive:profit）。只改投影副本，不动原状态。
 * 覆盖 order.governance.{contract,approvedSnapshot.contract,changeDraft.contract,rounds[].snapshot.contract}.internalSupply
 * 与 agentProposals[] 中 order.create / order.governance.saveDraft（含 agent.proposal.create 包装链）的 payload 与 summary。
 */
export function maskInternalSupplyMarkup(next: MistState) {
  if (next.orders?.length) {
    let ordersChanged = false;
    const projectedOrders = next.orders.map(order => {
      const gov = order.governance;
      if (!gov) return order;
      const nextContract = stripInternalSupplyMarkupFromContract(gov.contract);
      const nextApprovedSnapshot = gov.approvedSnapshot
        ? (() => {
            const c = stripInternalSupplyMarkupFromContract(gov.approvedSnapshot.contract);
            return c !== gov.approvedSnapshot.contract ? { ...gov.approvedSnapshot, contract: c } : gov.approvedSnapshot;
          })()
        : gov.approvedSnapshot;
      const nextChangeDraft = gov.changeDraft
        ? (() => {
            const c = stripInternalSupplyMarkupFromContract(gov.changeDraft.contract);
            return c !== gov.changeDraft.contract ? { ...gov.changeDraft, contract: c } : gov.changeDraft;
          })()
        : gov.changeDraft;
      let roundsChanged = false;
      const nextRounds = gov.rounds?.length
        ? gov.rounds.map(round => {
            if (!round.snapshot) return round;
            const c = stripInternalSupplyMarkupFromContract(round.snapshot.contract);
            if (c === round.snapshot.contract) return round;
            roundsChanged = true;
            return { ...round, snapshot: { ...round.snapshot, contract: c } };
          })
        : gov.rounds;
      if (
        nextContract === gov.contract
        && nextApprovedSnapshot === gov.approvedSnapshot
        && nextChangeDraft === gov.changeDraft
        && !roundsChanged
      ) {
        return order;
      }
      ordersChanged = true;
      return {
        ...order,
        governance: {
          ...gov,
          contract: nextContract,
          ...(gov.approvedSnapshot ? { approvedSnapshot: nextApprovedSnapshot } : {}),
          ...(gov.changeDraft ? { changeDraft: nextChangeDraft } : {}),
          ...(roundsChanged ? { rounds: nextRounds } : {}),
        },
      };
    });
    if (ordersChanged) next.orders = projectedOrders;
  }
  if (next.agentProposals?.length) {
    let proposalsChanged = false;
    const projectedProposals = next.agentProposals.map(p => {
      if (p.command === undefined) return p;
      if (!isPlainObject(p.command)) {
        proposalsChanged = true;
        return {
          ...p,
          summary: maskProposalSummary(p.summary, maskInternalSupplyMarkupText, item => stripInternalSupplyMarkupValue(item)) as typeof p.summary,
          command: { type: '', payload: {} },
        };
      }
      const rawType = p.command.type;
      const cmdType = typeof rawType === 'string' ? rawType : '';
      const rawPayload = p.command.payload;
      const unwrapped = unwrapProposalCommand(rawType, rawPayload);
      const isInvalidType = typeof rawType !== 'string' || !rawType.trim();
      const isProposalWrapper = cmdType === 'agent.proposal.create';
      const failClosed = unwrapped.tooDeep || unwrapped.invalid || isInvalidType;
      const isTarget = isInternalSupplyMarkupCommand(unwrapped.targetType);
      if (!isTarget && !(failClosed && (isProposalWrapper || isInvalidType))) return p;
      const safeSummary = maskProposalSummary(
        p.summary,
        maskInternalSupplyMarkupText,
        item => stripInternalSupplyMarkupValue(item),
      ) as typeof p.summary;
      const maskedPayload = isPlainObject(rawPayload)
        ? stripInternalSupplyMarkupValue(rawPayload)
        : {};
      const summaryMalformed = p.summary !== undefined && !Array.isArray(p.summary) && typeof p.summary !== 'string';
      const summaryChanged = summaryMalformed || (Array.isArray(p.summary)
        ? (safeSummary.length !== p.summary.length || safeSummary.some((item, index) => item !== p.summary[index]))
        : typeof p.summary === 'string'
          ? (safeSummary.length !== 1 || safeSummary[0] !== p.summary)
          : false);
      if (!summaryChanged && !isInvalidType && maskedPayload === rawPayload) return p;
      proposalsChanged = true;
      return {
        ...p,
        summary: safeSummary,
        command: {
          type: cmdType,
          payload: isPlainObject(maskedPayload) ? maskedPayload : {},
        },
      };
    });
    if (proposalsChanged) next.agentProposals = projectedProposals;
  }
}
export const maskProcurementPriceText = (text: string) => {
  if (!text || UUID_EXACT_RE.test(text)) return text;
  const savedUuids: string[] = [];
  const shielded = text.includes('-')
    ? text.replace(UUID_INLINE_RE, m => {
        const idx = savedUuids.push(m) - 1;
        return `\u0000UUID${idx}\u0000`;
      })
    : text;
  const masked = shielded
    .replace(PROCUREMENT_PRICE_PREFIX_TEXT, PROCUREMENT_PRICE_MASKED_TEXT)
    .replace(PROCUREMENT_PRICE_SUFFIX_TEXT, PROCUREMENT_PRICE_MASKED_TEXT)
    .replace(/×\s*-?\d[\d,]*(?:\.\d+)?\s*=\s*已隐藏/g, `= ${PROCUREMENT_PRICE_MASKED_TEXT}`)
    .replace(/-?\d[\d,]*(?:\.\d+)?\s*→\s*已隐藏/g, PROCUREMENT_PRICE_MASKED_TEXT);
  return savedUuids.length ? masked.replace(/\u0000UUID(\d+)\u0000/g, (_m, i) => savedUuids[Number(i)] ?? '') : masked;
};
export const maskExplicitProcurementPriceText = (text: string) =>
  text.replace(EXPLICIT_PROCUREMENT_PRICE_TEXT, PROCUREMENT_PRICE_MASKED_TEXT);
export const maskExplicitQuotationCostText = (text: string) =>
  text.replace(QUOTE_COST_TEXT, PROCUREMENT_PRICE_MASKED_TEXT);
export const maskQuotationCostText = (text: string) => maskProcurementPriceText(text).replace(QUOTE_COST_TEXT, PROCUREMENT_PRICE_MASKED_TEXT);
const PROCUREMENT_PRICE_KEYS = new Set(['price', 'prepaid', 'unitPrice', 'unitCost', 'targetPrice', 'amount', 'total']);
const PROCUREMENT_RETURN_PRICE_KEYS = new Set([...PROCUREMENT_PRICE_KEYS, 'freight', 'deduction']);
type ProcurementMaskContext = {
  hiddenKeys: Set<string>;
  activeDepth: WeakMap<object, number>;
  memo: WeakMap<object, unknown>;
  memoCmd: WeakMap<object, unknown>;
};
function stripProcurementPriceValue(
  value: unknown,
  hiddenKeys: Set<string>,
  seen?: WeakSet<object>,
  preserveCommandType = false,
  budget: MaskVisitBudget = { count: 0 },
): unknown {
  const ctx: ProcurementMaskContext = {
    hiddenKeys,
    activeDepth: new WeakMap(),
    memo: new WeakMap(),
    memoCmd: new WeakMap(),
  };
  const walk = (node: unknown, depth: number, keepCmdType: boolean): { value: unknown; minBackEdge: number; hitLimit: boolean } => {
    if (typeof node === 'string') return { value: maskProcurementPriceText(node), minBackEdge: Infinity, hitLimit: false };
    if (!node || typeof node !== 'object') return { value: node, minBackEdge: Infinity, hitLimit: false };
    if (!Array.isArray(node) && !isPlainObject(node)) return { value: redactNonPlainObject(node), minBackEdge: Infinity, hitLimit: false };
    if (++budget.count > MAX_MASK_NODE_VISITS) return { value: '[RedactedObject]', minBackEdge: Infinity, hitLimit: true };
    if (seen?.has(node)) return { value: '[Circular]', minBackEdge: -1, hitLimit: false };
    const existingDepth = ctx.activeDepth.get(node);
    if (existingDepth !== undefined) return { value: '[Circular]', minBackEdge: existingDepth, hitLimit: false };
    if (depth >= MAX_MASK_RECURSION_DEPTH) return { value: '[RedactedObject]', minBackEdge: Infinity, hitLimit: true };
    const cache = keepCmdType ? ctx.memoCmd : ctx.memo;
    if (cache.has(node)) return { value: cache.get(node), minBackEdge: Infinity, hitLimit: false };
    ctx.activeDepth.set(node, depth);
    let minBackEdge = Infinity;
    let hitLimit = false;
    try {
      let out: unknown;
      if (Array.isArray(node)) {
        out = node.map(item => {
          const child = walk(item, depth + 1, false);
          if (child.minBackEdge < minBackEdge) minBackEdge = child.minBackEdge;
          if (child.hitLimit) hitLimit = true;
          return child.value;
        });
      } else {
        const entries: Array<[string, unknown]> = [];
        for (const [key, item] of Object.entries(node)) {
          if (ctx.hiddenKeys.has(key)) continue;
          if (keepCmdType && key === 'type' && typeof item === 'string') {
            entries.push([key, item]);
            continue;
          }
          const child = walk(item, depth + 1, key === 'command');
          if (child.minBackEdge < minBackEdge) minBackEdge = child.minBackEdge;
          if (child.hitLimit) hitLimit = true;
          entries.push([key, child.value]);
        }
        out = Object.fromEntries(entries);
      }
      if (minBackEdge >= depth && !hitLimit) cache.set(node, out);
      return { value: out, minBackEdge, hitLimit };
    } finally {
      ctx.activeDepth.delete(node);
    }
  };
  const res = walk(value, 0, preserveCommandType);
  return budget.count > MAX_MASK_NODE_VISITS ? '[RedactedObject]' : res.value;
}
export function maskProcurementPriceInput(type: string, payload: Record<string, unknown>, depth = 0, seen: WeakSet<object> = new WeakSet(), budget: MaskVisitBudget = { count: 0 }): Record<string, unknown> {
  if (typeof type !== 'string') {
    return stripProcurementPriceValue(payload, PROCUREMENT_RETURN_PRICE_KEYS, seen, false, budget) as Record<string, unknown>;
  }
  if (type === 'agent.proposal.create') {
    if (depth >= MAX_PROPOSAL_UNWRAP_DEPTH || !isPlainObject(payload)) {
      return stripProcurementPriceValue(payload, PROCUREMENT_RETURN_PRICE_KEYS, seen, false, budget) as Record<string, unknown>;
    }
    const unwrapped = unwrapProposalCommand(type, payload, MAX_PROPOSAL_UNWRAP_DEPTH - depth);
    const failClosed = unwrapped.tooDeep || unwrapped.invalid;
    if (!failClosed && !isProcurementPriceCommand(unwrapped.targetType)) return payload;
    const hiddenKeys = !failClosed && unwrapped.targetType === 'fulfillment.procurement.return'
      ? PROCUREMENT_RETURN_PRICE_KEYS
      : (failClosed ? PROCUREMENT_RETURN_PRICE_KEYS : PROCUREMENT_PRICE_KEYS);
    if (seen.has(payload)) return '[Circular]' as unknown as Record<string, unknown>;
    seen.add(payload);
    try {
      const out = Object.fromEntries(
        Object.entries(payload).flatMap(([k, item]): Array<[string, unknown]> => {
          if (hiddenKeys.has(k)) return [];
          if (k === 'command' && isPlainObject(item)) {
            const innerType = typeof item.type === 'string' ? item.type : '';
            const maskedInner = Object.fromEntries(
              Object.entries(item).flatMap(([ik, iv]): Array<[string, unknown]> => {
                if (ik === 'type' && typeof iv === 'string') return [[ik, iv]];
                if (ik === 'payload' && isPlainObject(iv)) {
                  if (innerType === 'agent.proposal.create') {
                    if (seen.has(iv)) return [[ik, '[Circular]']];
                    const nextMasked = failClosed
                      ? stripProcurementPriceValue(iv, hiddenKeys, seen, false, budget)
                      : maskProcurementPriceInput(innerType, iv, depth + 1, seen, budget);
                    return [[ik, nextMasked]];
                  }
                  return [[ik, stripProcurementPriceValue(iv, hiddenKeys, seen, false, budget)]];
                }
                if (hiddenKeys.has(ik)) return [];
                return [[ik, stripProcurementPriceValue(iv, hiddenKeys, seen, false, budget)]];
              }),
            );
            return [[k, maskedInner]];
          }
          return [[k, stripProcurementPriceValue(item, hiddenKeys, seen, false, budget)]];
        }),
      );
      return budget.count > MAX_MASK_NODE_VISITS ? '[RedactedObject]' as unknown as Record<string, unknown> : out;
    } finally {
      seen.delete(payload);
    }
  }
  if (!isProcurementPriceCommand(type)) return payload;
  const hiddenKeys = type === 'fulfillment.procurement.return' ? PROCUREMENT_RETURN_PRICE_KEYS : PROCUREMENT_PRICE_KEYS;
  return stripProcurementPriceValue(payload, hiddenKeys, seen, false, budget) as Record<string, unknown>;
}
const QUOTATION_COST_DROP_KEYS_BASE = new Set(['cost', 'unitCost', 'marginFloor', 'pricingTrialId', 'costingSnapshots', 'costingRefs', 'pricingTrialRefs', 'costingSnapshotIds']);
const QUOTATION_COSTING_DROP_KEYS = new Set([
  ...QUOTATION_COST_DROP_KEYS_BASE,
  'supplierPrice', 'unitPrice', 'approvalCost', 'suggestedPrice', 'suggestedQuotePrice', 'unitDifference',
  'targetPercent', 'marginPercent', 'minMarginPercent', 'components', 'basis', 'strategyBasis', 'sourceTerms',
  'conversion', 'historyReference', 'fileIds',
]);
const QUOTATION_COSTING_UNKNOWN_DROP_KEYS = new Set([
  ...QUOTATION_COST_DROP_KEYS_BASE,
  'supplierPrice', 'unitPrice', 'approvalCost', 'suggestedPrice', 'suggestedQuotePrice', 'unitDifference',
  'targetPercent', 'marginPercent', 'minMarginPercent', 'strategyBasis', 'sourceTerms', 'historyReference',
]);
const QUOTATION_MARGIN_FLOOR_DROP_KEYS = new Set([...QUOTATION_COST_DROP_KEYS_BASE, 'minMarginPercent']);
const QUOTATION_PROFIT_DROP_KEYS = new Set([
  'targetPercent', 'marginPercent', 'profitMargin', 'markupPercent',
  'marginFloor', 'minMarginPercent', 'strategyBasis', 'pricingTrialId', 'pricingTrialRefs',
  'deviationReason', 'profitAmount', 'commissionAmount',
]);
const PRICING_PARAMS_PROFIT_DROP_KEYS = new Set([...QUOTATION_PROFIT_DROP_KEYS, 'reason']);
const PRICING_FABRIC_COST_DROP_KEYS = new Set(['purchaseCostCny', 'netUsdCost', 'commissionAmount']);
const PRICING_COUPLED_DROP_KEYS = new Set(['purchaseCostCny', 'netUsdCost', 'commissionAmount', 'profitAmount', 'profitMargin', 'deviationReason']);
const BOM_COST_DROP_KEYS = new Set(['unitCost', 'labor', 'overhead', 'total']);
const QUOTATION_PROFIT_TEXT_RE = /(?:(?:最低|目标)(?:销售)?毛利(?:率)?|成本加成(?:率)?|净利润(?:率)?|净利(?:率)?|毛利率|毛利额|毛利|利润率|利润|加价(?:率)?|加成(?:率)?|底价(?:线)?|底线|(?<![A-Za-z-])(?:gross\s+profit|net\s+profit|margin(?:\s+floor)?|markup|profit)(?![A-Za-z-]))(?:\s*V\d+)?(?:\s*(?:[:：=(（]|<=|>=|≤|≥|<|>|小于|大于|仅剩|偏低|偏高|已降至|已涨至|降至|涨至|调整为|为|是|低于|高于|不足|不到|约|仅|只有|(?<![A-Za-z])(?:below|under|above|is|at|of)(?![A-Za-z]))){0,4}\s*(?:(?:RMB|CNY|USD|EUR|GBP|HKD|JPY|¥|￥|\$|€|£)\s*)?[+\-~≈]?\d[\d,]*(?:\.\d+)?(?:\s*(?:%|RMB|CNY|USD|EUR|GBP|HKD|JPY|元|块|美元|欧元|人民币))?/gi;
const PRICING_STANDARD_DEVIATION_RE = /((?:低于|高于)(?:成衣|面料)?标准)\s*[+\-~≈]?\d[\d,]*(?:\.\d+)?%/g;
export function maskQuotationProfitText(text: string): string {
  return text
    .replace(QUOTATION_PROFIT_TEXT_RE, '[保密利润已隐藏]')
    .replace(PRICING_STANDARD_DEVIATION_RE, '$1 [保密利润已隐藏]');
}
export function projectBomRecord<T extends { lines?: Array<{ unitCost: number }>; labor?: number; overhead?: number; total?: number }>(bom: T, actor?: TokenPayload): T {
  if (actor && canReadBomCost(actor)) return bom;
  if (!bom || typeof bom !== 'object') return bom;
  return {
    ...bom,
    labor: 0,
    overhead: 0,
    total: 0,
    costMasked: true,
    ...(Array.isArray(bom.lines)
      ? { lines: bom.lines.map(l => (l && typeof l === 'object' ? { ...l, unitCost: 0 } : l)) }
      : {}),
  };
}
export function isAgentPrincipalLike(actor: TokenPayload | null | undefined): boolean {
  if (!actor) return false;
  const a = actor as {
    actorKind?: unknown;
    agentSessionId?: unknown;
    agentLease?: unknown;
    agentServiceLease?: unknown;
    agentTaskLease?: unknown;
  };
  return Boolean(a.actorKind === 'agent' || a.agentSessionId || a.agentLease || a.agentServiceLease || a.agentTaskLease);
}
export function shouldMaskSharedMailForActor(actor: TokenPayload): boolean {
  const isAgent = isAgentPrincipalLike(actor);
  return (
    !canReadQuotationCost(actor)
    || !canReadFabricCost(actor)
    || !canReadProcurementPrice(actor)
    || !hasScope(actor, 'sensitive:profit' as PermissionScope)
    || !canReadSupplierBank(actor)
    || isAgent
    || !hasScope(actor, 'sensitive:tax_base' as PermissionScope)
  );
}
const SHARED_MAIL_TAX_BASE_TEXT = /(?:应退(?:税额|金额)?|核准退税|退税(?:额|金额|基数|到账)|计税(?:金额|基数|依据)|进项税(?:额)?|销项税(?:额)?|专票税额|增值税(?:额)?|税额)\s*(?:[:：=]|为|是)?\s*(?:(?:CNY|RMB|¥|￥)\s*)?-?\d[\d,]*(?:\.\d+)?(?:\s*(?:CNY|RMB|元))?/gi;
export const maskExplicitTaxBaseText = (text: string) => maskBillTaxBaseText(text).replace(SHARED_MAIL_TAX_BASE_TEXT, TAX_BASE_MASKED_TEXT);
export function maskSharedMailProseForActor(value: string, actor: TokenPayload, opts?: { skipGenericBankNumberMask?: boolean }): string {
  if (typeof value !== 'string' || !value) return value;
  const isAgent = isAgentPrincipalLike(actor);
  let out = value;
  if (!canReadQuotationCost(actor)) out = maskExplicitQuotationCostText(out);
  if (!canReadFabricCost(actor)) out = maskExplicitFabricCostText(out);
  if (!canReadProcurementPrice(actor)) out = maskExplicitProcurementPriceText(out);
  if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) {
    out = maskInternalSupplyMarkupText(maskQuotationProfitText(out));
  }
  if ((!canReadSupplierBank(actor) || isAgent) && !opts?.skipGenericBankNumberMask) {
    out = maskSupplierBankSummary(out);
  }
  if (!hasScope(actor, 'sensitive:tax_base' as PermissionScope)) {
    out = maskExplicitTaxBaseText(out);
  }
  return out;
}
export function maskSharedMailStructuredForActor(value: string, actor: TokenPayload, opts?: { skipGenericBankNumberMask?: boolean }): string {
  if (typeof value !== 'string' || !value) return value;
  const isAgent = isAgentPrincipalLike(actor);
  const missingQuoteCost = !canReadQuotationCost(actor);
  const missingProcPrice = !canReadProcurementPrice(actor);
  let out = value;
  if (missingQuoteCost && missingProcPrice) out = maskQuotationCostText(out);
  else if (missingQuoteCost) out = maskExplicitQuotationCostText(out);
  else if (missingProcPrice) out = maskProcurementPriceText(out);
  if (!canReadFabricCost(actor)) out = maskExplicitFabricCostText(out);
  if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) {
    out = maskInternalSupplyMarkupText(maskQuotationProfitText(out));
  }
  if ((!canReadSupplierBank(actor) || isAgent) && !opts?.skipGenericBankNumberMask) {
    out = maskSupplierBankSummary(out);
  }
  if (!hasScope(actor, 'sensitive:tax_base' as PermissionScope)) {
    out = maskExplicitTaxBaseText(out);
  }
  return out;
}
export function sanitizeQuotationFeedbackInputProfit(input: any) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const out: any = { ...input };
  for (const key of ['evidence', 'reasonDetail', 'requestedTerms', 'correctionReason', 'nextAction'] as const) {
    if (typeof out[key] === 'string' && out[key]) out[key] = maskQuotationProfitText(out[key]);
  }
  if (Array.isArray(out.lines)) {
    out.lines = out.lines.map((fbLine: any) =>
      fbLine && typeof fbLine === 'object' && typeof fbLine.conditions === 'string' && fbLine.conditions
        ? { ...fbLine, conditions: maskQuotationProfitText(fbLine.conditions) }
        : fbLine,
    );
  }
  return out;
}
export function sanitizeFabricReviewReasonForMask(reason: string): string {
  if (typeof reason !== 'string' || !reason) return reason;
  return maskFabricCostText(sanitizeFabricReviewReason(reason));
}
export function sanitizeApprovalFabricDetails<T extends { details?: Array<{ label: string; value: string }> }>(approval: T): T {
  if (!approval || typeof approval !== 'object' || Array.isArray(approval) || !Array.isArray(approval.details)) return approval;
  return {
    ...approval,
    details: approval.details.map(d => {
      if (d.label === '需人工复核' && typeof d.value === 'string') {
        const matched = /^(第 \d+ 行 · [^：]+：)([\s\S]+)$/.exec(d.value);
        return {
          ...d,
          value: matched
            ? matched[1] + matched[2].split('；').map(sanitizeFabricReviewReasonForMask).join('；')
            : d.value.split('；').map(sanitizeFabricReviewReasonForMask).join('；'),
        };
      }
      if (d.label.startsWith('定价试算') && typeof d.value === 'string') {
        return { ...d, value: sanitizePricingTrialFabricDetail(d.value) };
      }
      return d;
    }),
  };
}
export function isSensitiveMarginApprovalDetail(detail: any): boolean {
  const label = typeof detail?.label === 'string' ? detail.label : '';
  return (
    label === '适用最低毛利率'
    || label === '低于最低毛利率'
    || label.startsWith('条目毛利率')
    || label.startsWith('定价试算')
    || /毛利|利润率|成本加成|净成本|profit\s*margin|margin\s*floor|markup/i.test(label)
  );
}
export function stripApprovalMarginDetails<T>(approval: T, options?: { maskExplicitCost?: boolean; maskAllCost?: boolean }): T {
  if (!approval || typeof approval !== 'object' || Array.isArray(approval)) return approval;
  const { pricingTrialRefs, ...base } = approval as Record<string, any>;
  const maskAllCost = Boolean(options?.maskAllCost);
  const maskCost = Boolean(maskAllCost || options?.maskExplicitCost || (Array.isArray(pricingTrialRefs) && pricingTrialRefs.length > 0));
  const maskDetailText = (label: string, value: string) => {
    if (maskAllCost && (label === '核算依据' || label === '核算快照')) {
      return maskQuotationCostText(maskQuotationProfitText(value));
    }
    return maskCost ? maskExplicitQuotationCostText(maskQuotationProfitText(value)) : maskQuotationProfitText(value);
  };
  const maskProse = (value: string) =>
    maskAllCost
      ? maskQuotationCostText(maskQuotationProfitText(value))
      : (maskCost ? maskExplicitQuotationCostText(maskQuotationProfitText(value)) : maskQuotationProfitText(value));
  let next: Record<string, any> = base;
  if (Array.isArray(base.details)) {
    next = {
      ...next,
      details: base.details
        .filter((d: any) => !isSensitiveMarginApprovalDetail(d))
        .map((detail: any) => {
          if (!detail || typeof detail !== 'object') return detail;
          const label = typeof detail.label === 'string' ? detail.label : '';
          const value = typeof detail.value === 'string' ? detail.value : '';
          if (!value) return detail;
          const masked = maskDetailText(label, value);
          return masked !== value ? { ...detail, value: masked } : detail;
        }),
    };
  }
  if (typeof base.note === 'string' && base.note) {
    next = { ...next, note: maskProse(base.note) };
  }
  if (typeof base.reason === 'string' && base.reason) {
    next = { ...next, reason: maskProse(base.reason) };
  }
  return next as T;
}
const PRICING_STRATEGY_CONTEXT_RE = /(?:定价试算|定价标准参数|最低毛利率|面料核价|成本加成|毛利率|净成本|佣金|保密标准)/u;
const maskPricingStrategyProse = (text: string): string =>
  text.replace(/([;；]\s*(?:偏离)?(?:理由|原因)\s*[:：])[\s\S]*$/u, '$1已隐藏');
const maskExplicitPricingStrategyProse = (text: string): string => {
  const out = text.replace(/(偏离理由\s*[:：])[\s\S]*$/u, '$1已隐藏');
  return PRICING_STRATEGY_CONTEXT_RE.test(out) ? maskPricingStrategyProse(out) : out;
};

const sanitizePricingTrialFabricDetail = (value: string): string => {
  const parts = value.split('；');
  const out: string[] = [];
  let section: 'none' | 'review' | 'basis' | 'deviation' = 'none';
  for (const part of parts) {
    // 依据/偏离理由位于末尾自由文本区，一旦进入禁止被后续文本中伪造的结构化前缀逃逸；仅允许从 basis 切到 deviation。
    if (section === 'basis' || section === 'deviation') {
      if (section === 'basis' && part.startsWith('偏离理由：')) {
        section = 'deviation';
        out.push('偏离理由：已隐藏');
      }
      continue;
    }
    if (part.startsWith('净成本 ')) {
      section = 'none';
      out.push('净成本 已隐藏');
      continue;
    }
    if (part.startsWith('成本加成 ')) {
      section = 'none';
      out.push('成本加成 已隐藏');
      continue;
    }
    if (part.startsWith('佣金 ')) {
      section = 'none';
      out.push('佣金 已隐藏');
      continue;
    }
    const paramsPrefix = /^(?:成衣|面料)标准参数\s+V\d+：/.exec(part);
    if (paramsPrefix) {
      section = 'none';
      out.push(`${paramsPrefix[0]}已隐藏`);
      continue;
    }
    if (part.startsWith('依据：')) {
      section = 'basis';
      out.push('依据：已隐藏');
      continue;
    }
    if (part.startsWith('偏离理由：')) {
      section = 'deviation';
      out.push('偏离理由：已隐藏');
      continue;
    }
    if (part.startsWith('需人工复核：')) {
      section = 'review';
      out.push('需人工复核：' + sanitizeFabricReviewReasonForMask(part.slice('需人工复核：'.length)));
      continue;
    }
    if (section === 'review') {
      out.push(sanitizeFabricReviewReasonForMask(part));
      continue;
    }
    out.push(part);
  }
  return out.join('；');
};

const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g;
const ASCII_TOKEN_NAME_RE = /^[A-Za-z0-9_-]+$/;

export function replaceKnownPartyNames(value: string, names: readonly string[]): string {
  if (typeof value !== 'string' || !value) return value;
  const unique = [...new Set(names.map(n => (typeof n === 'string' ? n.trim() : '')).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  if (!unique.length) return value;
  const patterns = unique.map(name => {
    const escaped = name.replace(REGEX_META_RE, '\\$&');
    if (!ASCII_TOKEN_NAME_RE.test(name)) return escaped;
    return name.length >= 4
      ? `(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`
      : `(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`;
  });
  return value.replace(new RegExp(patterns.join('|'), 'gi'), PROCUREMENT_PRICE_MASKED_TEXT);
}
function replaceKnownSupplierNames(value: string, names: readonly string[]): string {
  if (typeof value !== 'string' || !value) return value;
  return replaceKnownPartyNames(maskSupplierPrivacyText(value), names);
}

/** 基于原始未投影状态提取当前主体无权知悉的客户名/供应商名词表（双身份主体持有任一侧权限时豁免保留可见侧名称）。 */
export function collectHiddenPartyNamesForActor(
  state: MistState,
  actor: TokenPayload,
): { customerNames: string[]; supplierNames: string[] } {
  const canReadCustomers = hasScope(actor, 'relations:read');
  const canReadSuppliers = hasScope(actor, 'suppliers:read');
  if (canReadCustomers && canReadSuppliers) return { customerNames: [], supplierNames: [] };

  const visibleSupplierLower = new Set<string>();
  const visibleCustomerLower = new Set<string>();
  const addLower = (set: Set<string>, raw: unknown) => {
    if (typeof raw !== 'string') return;
    const t = raw.trim();
    if (t.length >= 2 && t !== '已隐藏') set.add(t.toLowerCase());
  };
  if (canReadSuppliers) {
    for (const s of state.market?.suppliers || []) addLower(visibleSupplierLower, s?.name);
    for (const r of state.market?.relations || []) {
      if (!r?.supplierId && r?.category !== 'Supplier') continue;
      addLower(visibleSupplierLower, r.name);
      addLower(visibleSupplierLower, (r as any).englishName);
      for (const a of r.aliases || []) addLower(visibleSupplierLower, a);
      addLower(visibleSupplierLower, r.supplierRelationSource?.supplierName);
      for (const a of r.supplierRelationSource?.relation?.aliases || []) addLower(visibleSupplierLower, a);
    }
  }
  if (canReadCustomers) {
    for (const c of state.customers || []) addLower(visibleCustomerLower, c?.name);
    for (const r of state.market?.relations || []) {
      if (!r?.customerId && r?.category !== 'Customer') continue;
      addLower(visibleCustomerLower, r.name);
      addLower(visibleCustomerLower, (r as any).englishName);
      for (const a of r.aliases || []) addLower(visibleCustomerLower, a);
      for (const a of r.supplierRelationSource?.customerAliases || []) addLower(visibleCustomerLower, a);
    }
  }

  const GENERIC_PARTY_STOPWORDS = new Set(['公司', '本公司', '内部', '自有', '公司库存']);
  const customerSet = new Set<string>();
  const supplierSet = new Set<string>();
  const addCustomer = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const t = raw.trim();
    if (t.length < 2 || t === '已隐藏' || GENERIC_PARTY_STOPWORDS.has(t) || visibleSupplierLower.has(t.toLowerCase())) return;
    customerSet.add(t);
  };
  const addSupplier = (raw: unknown, minLen = 2) => {
    if (typeof raw !== 'string') return;
    const t = raw.trim();
    if (t.length < minLen || t === '已隐藏' || GENERIC_PARTY_STOPWORDS.has(t) || visibleCustomerLower.has(t.toLowerCase())) return;
    supplierSet.add(t);
  };

  if (!canReadCustomers) {
    for (const c of state.customers || []) addCustomer(c?.name);
    for (const r of state.market?.relations || []) {
      if (!r?.customerId && r?.category !== 'Customer') continue;
      if (!canReadSuppliers || !r.supplierId) {
        addCustomer(r.name);
        addCustomer((r as any).englishName);
        for (const a of r.aliases || []) addCustomer(a);
      }
      for (const a of r.supplierRelationSource?.customerAliases || []) addCustomer(a);
    }
    for (const o of state.orders || []) {
      if (o?.governance?.contract?.kind !== 'internal') addCustomer(o?.customer);
    }
    for (const sr of state.sampleRequests || []) {
      addCustomer(sr?.customer);
      addCustomer(sr?.recipient);
    }
    for (const st of state.fulfillment?.shippingTerms || []) addCustomer(st?.consignee);
    for (const sh of state.fulfillment?.shipments || []) {
      addCustomer(sh?.customer);
      addCustomer((sh as any)?.consignee);
    }
    for (const sp of (state.fulfillment as any)?.shippingPlans || []) {
      addCustomer(sp?.customer);
      addCustomer(sp?.consignee);
    }
    for (const d of state.devs || []) addCustomer(d?.customer);
    for (const q of state.market?.quotations || []) addCustomer((q as any)?.customer);
    for (const inv of state.invoices || []) addCustomer(inv?.customer);
    for (const lc of state.letterOfCredits || []) addCustomer(lc?.customer);
    for (const cs of state.customerStatements || []) addCustomer((cs as any)?.customer);
    for (const cr of state.platform?.credits || []) addCustomer((cr as any)?.customer);
    for (const rc of state.receipts || []) addCustomer(rc?.payer);
    for (const lead of state.market?.leads || []) {
      addCustomer(lead?.company);
      addCustomer(lead?.name);
    }
    for (const op of state.crm?.opportunities || []) addCustomer((op as any)?.customer);
    for (const stk of (state.fulfillment as any)?.stock || []) {
      if (stk?.ownership === 'Transferred' || stk?.ownerCustomerId) addCustomer(stk?.owner);
    }
    for (const stk of (state.fulfillment as any)?.stockTransferred || []) {
      if (stk?.ownership === 'Transferred' || stk?.ownerCustomerId) addCustomer(stk?.owner);
    }
  }
  if (!canReadSuppliers) {
    for (const s of state.market?.suppliers || []) {
      addSupplier(s?.name);
      addSupplier(s?.address, 6);
    }
    for (const r of state.market?.relations || []) {
      if (!r?.supplierId && r?.category !== 'Supplier') continue;
      if (!canReadCustomers || !r.customerId) {
        addSupplier(r.name);
        addSupplier((r as any).englishName);
        for (const a of r.aliases || []) addSupplier(a);
      }
      addSupplier(r.supplierRelationSource?.supplierName);
      for (const a of r.supplierRelationSource?.relation?.aliases || []) addSupplier(a);
    }
    for (const p of state.fulfillment?.purchases || []) {
      addSupplier(p?.supplier);
      addSupplier(p?.transferredTo?.supplier);
      addSupplier(p?.transferredFrom?.supplier);
    }
    for (const prod of state.productions || []) addSupplier(prod?.factory);
    for (const ver of state.versions || []) {
      addSupplier(ver?.factory);
      for (const st of ver?.stages || []) addSupplier(st?.factory);
    }
    for (const rfq of state.rfqs || []) {
      for (const q of rfq?.quotes || []) {
        addSupplier(q?.supplier);
        addSupplier((q as any)?.supplierName);
      }
      addSupplier((rfq?.award as { supplier?: string } | undefined)?.supplier);
    }
    for (const fab of state.fabrics || []) {
      addSupplier((fab as any)?.supplier);
      for (const c of fab?.candidates || []) addSupplier(c?.supplier);
    }
    for (const d of state.devs || []) {
      addSupplier(d?.factory);
      for (const t of d?.trimTasks || []) addSupplier(t?.supplierName);
    }
    for (const t of state.fulfillment?.qcTasks || []) {
      addSupplier(t?.factory);
      for (const disp of (t as any)?.dispositions || []) addSupplier(disp?.factory);
    }
    for (const c of state.fulfillment?.customs || []) addSupplier((c as any)?.broker);
    for (const w of state.fulfillment?.warehouses || []) {
      if (w && (w.custodian === 'supplier' || Boolean(w.supplierId))) {
        addSupplier(w.name);
        addSupplier(w.address, 6);
      }
    }
    for (const exp of state.orderCosts?.expenses || []) addSupplier(exp?.vendor);
    for (const reb of state.exportRebate?.claims || []) {
      for (const l of reb?.lines || []) addSupplier(l?.supplier);
    }
    for (const list of [
      state.payables?.bills,
      state.payables?.settlements,
      state.payables?.requests,
      state.payables?.payments,
      state.payables?.plans,
      state.payables?.deductions,
      state.payables?.prepaymentMoves,
      (state.payables as any)?.reversals,
    ]) {
      for (const x of list || []) {
        addSupplier((x as any)?.supplier);
        addSupplier((x as any)?.supplierName);
      }
    }
    for (const claim of state.platform?.claims || []) {
      const coord = (claim as any)?.coordination;
      for (const n of coord?.notices || []) {
        addSupplier(n?.supplier);
        addSupplier(n?.supplierName);
        addSupplier(n?.factory);
        addSupplier(n?.factoryChannel);
      }
      for (const rec of coord?.recoveries || []) {
        addSupplier(rec?.supplier);
        addSupplier(rec?.supplierName);
        addSupplier(rec?.factory);
      }
    }
    for (const cg of (state.platform as any)?.claimGoods || []) {
      for (const rd of cg?.repairDispatches || []) {
        addSupplier(rd?.factory);
        addSupplier(rd?.supplier);
        addSupplier(rd?.supplierName);
      }
      for (const rp of cg?.repairs || []) {
        addSupplier(rp?.factory);
        addSupplier(rp?.supplier);
        addSupplier(rp?.supplierName);
      }
    }
  }
  return {
    customerNames: [...customerSet].sort((a, b) => b.length - a.length),
    supplierNames: [...supplierSet].sort((a, b) => b.length - a.length),
  };
}

const KNOWN_REVIEW_PREFIXES: ReadonlyArray<readonly [string, MistReviewTask['kind']]> = [
  ['procurement-amendment:', 'procurementAmendment'],
  ['procurement-amend:', 'procurementAmendment'],
  ['procurement:', 'procurement'],
  ['production-intake:', 'productionIntake'],
  ['qc-concession:', 'qcConcession'],
  ['stock-count:', 'stockCount'],
  ['order-overship:', 'order'],
  ['order-cancel:', 'order'],
  ['order-close:', 'order'],
  ['quotation:', 'quotation'],
  ['payment:', 'payment'],
  ['order:', 'order'],
  ['claim:', 'claim'],
  ['risk:', 'risk'],
];

function resolveReviewTargetMeta(
  rawState: MistState,
  reviewId: string,
  kind: MistReviewTask['kind'] | null,
  entityId: string | undefined,
): { kind: MistReviewTask['kind'] | null; entityId: string | undefined; supplierNames: string[] } {
  const safeReviewId = typeof reviewId === 'string' ? reviewId : '';
  const matchedPrefix = KNOWN_REVIEW_PREFIXES.find(([prefix]) => safeReviewId.startsWith(prefix));
  let resolvedKind: MistReviewTask['kind'] | null = kind ?? matchedPrefix?.[1] ?? (
    (rawState.market?.quotations || []).some(q => q.approval?.id === safeReviewId || (q.approvalHistory || []).some(h => h.id === safeReviewId))
      ? 'quotation'
      : null
  );
  let resolvedEntityId = entityId ?? (
    matchedPrefix
      ? safeReviewId.slice(matchedPrefix[0].length)
      : (safeReviewId || undefined)
  );
  if (!resolvedKind && resolvedEntityId) {
    const bareId = resolvedEntityId;
    if ((rawState.payables?.requests || []).some(r => r.id === bareId)) {
      resolvedKind = 'payment';
    } else if ((rawState.fulfillment?.purchases || []).some(p => p.id === bareId)) {
      resolvedKind = 'procurement';
    } else if ((rawState.fulfillment?.purchases || []).some(p => (p.amendments || []).some(a => a.id === bareId))) {
      resolvedKind = 'procurementAmendment';
    } else if ((rawState.market?.quotations || []).some(q => q.id === bareId || q.approval?.id === bareId || (q.approvalHistory || []).some(h => h.id === bareId))) {
      resolvedKind = 'quotation';
    } else if ((rawState.platform?.claims || []).some(c => c.id === bareId || (c.dispositions || []).some((d: any) => d?.id === bareId))) {
      resolvedKind = 'claim';
    } else if ((rawState.platform?.risks || []).some(r => r.id === bareId || ((r as any).escalations || []).some((e: any) => e?.id === bareId))) {
      resolvedKind = 'risk';
    } else if ((rawState.fulfillment?.qcTasks || []).some(t => (t.dispositions || []).some((d: any) => d?.id === bareId))) {
      resolvedKind = 'qcConcession';
    } else if ((rawState.fulfillment?.productionFacts || []).some(f => ((f as any).intakes || []).some((r: any) => r?.id === bareId))) {
      resolvedKind = 'productionIntake';
    } else if (((rawState.fulfillment as any)?.stockCounts || []).some((sc: any) => sc?.id === bareId)) {
      resolvedKind = 'stockCount';
    } else {
      const orderId = bareId.split('#')[0];
      if (orderId && (rawState.orders || []).some(o => o.id === orderId)) {
        resolvedKind = 'order';
        resolvedEntityId = orderId;
      } else {
        const roundOrder = (rawState.orders || []).find(
          o => (o.governance?.rounds || []).some(r => r?.id === bareId) || (o.governance as any)?.cancellation?.id === bareId,
        );
        const lineOrder = !roundOrder
          ? (rawState.orderLines || []).find(
              l => (l as any)?.closure?.id === bareId
                || ((l as any)?.closureHistory || []).some((c: any) => c?.id === bareId)
                || ((l as any)?.overShips || []).some((os: any) => os?.id === bareId),
            )
          : undefined;
        const resolvedOid = roundOrder?.id || lineOrder?.orderId;
        if (resolvedOid) {
          resolvedKind = 'order';
          resolvedEntityId = resolvedOid;
        }
      }
    }
  } else if (resolvedKind === 'order' && resolvedEntityId) {
    if (resolvedEntityId.includes('#')) {
      resolvedEntityId = resolvedEntityId.split('#')[0];
    }
    if (!(rawState.orders || []).some(o => o.id === resolvedEntityId)) {
      const subId = resolvedEntityId;
      const roundOrder = (rawState.orders || []).find(
        o => (o.governance?.rounds || []).some(r => r?.id === subId) || (o.governance as any)?.cancellation?.id === subId,
      );
      const lineOrder = !roundOrder
        ? (rawState.orderLines || []).find(
            l => (l as any)?.closure?.id === subId
              || ((l as any)?.closureHistory || []).some((c: any) => c?.id === subId)
              || ((l as any)?.overShips || []).some((os: any) => os?.id === subId),
          )
        : undefined;
      if (roundOrder?.id || lineOrder?.orderId) {
        resolvedEntityId = roundOrder?.id || lineOrder?.orderId;
      }
    }
  }
  const names = new Set<string>();
  const addName = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) names.add(value.trim());
  };
  const addPurchaseSuppliers = (purchase: MistState['fulfillment']['purchases'][number] | undefined) => {
    if (!purchase) return;
    addName(purchase.supplier);
    for (const rev of purchase.revisionHistory || []) addName(rev?.snapshot?.supplier);
  };
  const collectOrderSuppliers = (oid: string) => {
    if (!oid) return;
    const suppliersById = new Map((rawState.market?.suppliers || []).map(s => [s.id, s.name]));
    for (const prod of rawState.productions || []) {
      if (prod.orderId === oid) addName(prod.factory);
    }
    const orderPoIds = new Set<string>();
    for (const po of rawState.fulfillment?.purchases || []) {
      if (po.orderId === oid) {
        orderPoIds.add(po.id);
        addPurchaseSuppliers(po);
      }
    }
    for (const qt of rawState.fulfillment?.qcTasks || []) {
      if (qt.source?.kind === 'orderLine' && qt.source.orderId === oid) addName(qt.factory);
    }
    for (const rfq of rawState.rfqs || []) {
      if (rfq.orderId !== oid) continue;
      for (const sid of rfq.supplierIds || []) addName(suppliersById.get(sid));
      for (const q of rfq.quotes || []) addName((q as any)?.supplierName || (q as any)?.supplier);
    }
    for (const req of rawState.payables?.requests || []) {
      if ((req as any)?.orderId === oid || (req.purchaseId && orderPoIds.has(req.purchaseId))) addName(req.supplier);
    }
  };
  if (resolvedKind === 'payment' && resolvedEntityId) {
    const req = rawState.payables?.requests?.find(r => r.id === resolvedEntityId);
    addName(req?.supplier);
  } else if (resolvedKind === 'procurement' && resolvedEntityId) {
    const purchase = rawState.fulfillment?.purchases?.find(p => p.id === resolvedEntityId);
    addPurchaseSuppliers(purchase);
    if (purchase?.groupId) {
      for (const peer of rawState.fulfillment?.purchases || []) {
        if (peer.groupId === purchase.groupId) addPurchaseSuppliers(peer);
      }
    }
  } else if (resolvedKind === 'procurementAmendment' && resolvedEntityId) {
    const parent = rawState.fulfillment?.purchases?.find(p => (p.amendments || []).some(a => a.id === resolvedEntityId));
    addPurchaseSuppliers(parent);
  } else if (resolvedKind === 'qcConcession' && resolvedEntityId) {
    const qcTask = rawState.fulfillment?.qcTasks?.find(t => (t.dispositions || []).some((d: any) => d?.id === resolvedEntityId));
    addName(qcTask?.factory);
  } else if (resolvedKind === 'productionIntake' && resolvedEntityId) {
    for (const fact of rawState.fulfillment?.productionFacts || []) {
      const round = ((fact as any).intakes || []).find((r: any) => r?.id === resolvedEntityId);
      if (round) {
        addName((fact as any).factory);
        addName(round?.scope?.factory);
        break;
      }
    }
  } else if (resolvedKind === 'order' && resolvedEntityId) {
    collectOrderSuppliers(resolvedEntityId);
  } else if (resolvedKind === 'risk') {
    const risk = (rawState.platform?.risks || []).find(
      r => r.id === resolvedEntityId || (r.escalations || []).some(e => e?.id === resolvedEntityId || 'risk:' + e?.id === reviewId),
    );
    if (risk) {
      if (risk.source?.kind === 'supplier') {
        addName(risk.source.label);
        const sup = (rawState.market?.suppliers || []).find(s => s.id === risk.source!.id);
        addName(sup?.name);
        for (const po of rawState.fulfillment?.purchases || []) {
          if (po.supplierId === risk.source.id) addPurchaseSuppliers(po);
        }
      } else if (risk.source?.kind === 'relation') {
        const rel = (rawState.market?.relations || []).find(r => r.id === risk.source!.id);
        if (rel && !rel.customerId && (rel.supplierId || rel.category === 'Supplier')) {
          addName(rel.name);
          for (const alias of rel.aliases || []) addName(alias);
          if (rel.supplierId) {
            const sup = (rawState.market?.suppliers || []).find(s => s.id === rel.supplierId);
            addName(sup?.name);
          }
        } else if (rel && rel.customerId && rel.supplierRelationSource) {
          addName(rel.supplierRelationSource.supplierName);
          for (const alias of rel.supplierRelationSource.relation?.aliases || []) addName(alias);
        }
      } else if (risk.source?.kind === 'production') {
        const prod = (rawState.productions || []).find(p => p.id === risk.source!.id);
        addName(prod?.factory);
        if (prod?.orderId) collectOrderSuppliers(prod.orderId);
      } else if (risk.source?.kind === 'invoice') {
        const inv = (rawState.invoices || []).find(i => i.id === risk.source!.id);
        if (inv?.orderId) collectOrderSuppliers(inv.orderId);
      }
      const riskOrderId = risk.orderId || (risk.source?.kind === 'order' ? risk.source.id : '');
      if (riskOrderId) collectOrderSuppliers(riskOrderId);
    }
  } else if (resolvedKind === 'claim' && resolvedEntityId) {
    const claim = (rawState.platform?.claims || []).find(
      c => c.id === resolvedEntityId || (c.dispositions || []).some((d: any) => d?.id === resolvedEntityId),
    );
    if (claim) {
      if (claim.orderId) collectOrderSuppliers(claim.orderId);
      for (const n of claim.coordination?.notices || []) addName(n?.supplierName);
      for (const r of claim.coordination?.recoveries || []) addName(r?.supplierName);
      const suppliersById = new Map((rawState.market?.suppliers || []).map(s => [s.id, s.name]));
      for (const g of ((rawState.platform as any)?.claimGoods || []) as any[]) {
        if (!g || g.claimId !== claim.id) continue;
        for (const rep of g.repairs || []) {
          addName(rep?.supplierName);
          addName(rep?.factory);
          if (rep?.supplierId) addName(suppliersById.get(rep.supplierId));
        }
        for (const disp of g.repairDispatches || []) {
          addName(disp?.supplierName);
          addName(disp?.factory);
          if (disp?.supplierId) addName(suppliersById.get(disp.supplierId));
        }
      }
    }
  } else if (resolvedKind === 'stockCount' && resolvedEntityId) {
    const sc = ((rawState.fulfillment as any)?.stockCounts || []).find((x: any) => x?.id === resolvedEntityId);
    if (sc) {
      const warehousesById = new Map(((rawState.fulfillment as any)?.warehouses || []).map((w: any) => [w.id, w]));
      const suppliersById = new Map((rawState.market?.suppliers || []).map(s => [s.id, s.name]));
      const addWh = (wid: unknown) => {
        if (typeof wid !== 'string' || !wid) return;
        const wh: any = warehousesById.get(wid);
        if (wh && (wh.custodian === 'supplier' || Boolean(wh.supplierId))) {
          addName(wh.name);
          if (wh.supplierId) addName(suppliersById.get(wh.supplierId));
        }
      };
      addWh(sc.warehouseId);
      const stockById = new Map((rawState.fulfillment?.stock || []).map(st => [st.id, st]));
      for (const line of sc.lines || []) {
        const st: any = line?.stockId ? stockById.get(line.stockId) : undefined;
        if (!st) continue;
        addWh(st.warehouseId);
        if (st.supplierId) addName(suppliersById.get(st.supplierId));
        addName(st.supplier);
      }
    }
  } else if (resolvedKind === 'quotation' && resolvedEntityId) {
    const quote = (rawState.market?.quotations || []).find(
      q => q.id === resolvedEntityId || q.approval?.id === resolvedEntityId || (q.approvalHistory || []).some(h => h.id === resolvedEntityId),
    );
    if (quote) {
      const suppliersById = new Map((rawState.market?.suppliers || []).map(s => [s.id, s.name]));
      for (const line of quote.lines || []) {
        const sid = (line as any)?.supplierId;
        if (typeof sid === 'string' && sid) addName(suppliersById.get(sid));
        addName((line as any)?.supplierName || (line as any)?.supplier);
      }
    }
  }
  return {
    kind: resolvedKind,
    entityId: resolvedEntityId,
    supplierNames: [...names].sort((a, b) => b.length - a.length),
  };
}

export function redactClaimApprovalSnapshotJson(
  raw: string,
  redactText: (s: string) => string,
  hideCustomer: boolean,
): string {
  if (typeof raw !== 'string' || !raw) return raw;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return redactText(raw);
    const walk = (node: unknown): unknown => {
      if (typeof node === 'string') return redactText(node);
      if (Array.isArray(node)) return node.map(walk);
      if (!node || typeof node !== 'object') return node;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (hideCustomer && (k === 'customer' || k === 'customerName')) {
          out[k] = typeof v === 'string' && v ? PROCUREMENT_PRICE_MASKED_TEXT : v;
        } else if (hideCustomer && k === 'customerId') {
          out[k] = '';
        } else {
          out[k] = walk(v);
        }
      }
      return out;
    };
    return JSON.stringify(walk(parsed));
  } catch {
    return redactText(raw);
  }
}

export function projectReviewTask(rawState: MistState, task: MistReviewTask, actor: TokenPayload, scope?: MistDataScope | null): MistReviewTask {
  let title = task.title;
  let details = Array.isArray(task.details) ? task.details.map(d => ({ ...d })) : [];
  let decision = task.decision ? { ...task.decision } : undefined;
  const isAgent = (actor as { actorKind?: unknown }).actorKind === 'agent';

  if (task.kind === 'quotation') {
    const rawQuotesById = new Map((rawState.market?.quotations ?? []).map(q => [q.id, q]));
    const rawQuote = rawQuotesById.get(task.entityId);
    const rawQuoteHasTrial = Boolean(
      rawQuote?.lines?.some(l => Boolean(l.pricingTrialId))
      || (Array.isArray(rawQuote?.approval?.pricingTrialRefs) && rawQuote!.approval!.pricingTrialRefs.length > 0)
      || (Array.isArray(rawQuote?.approvalHistory) && rawQuote!.approvalHistory.some(a => Array.isArray(a.pricingTrialRefs) && a.pricingTrialRefs.length > 0)),
    );
    if (scope) {
      const visible = scopedVisibility(rawState, { ...scope, actorId: actor.userId });
      const visibleQuotes = visible.get('market.quotations') ?? new Set<string>();
      const maskedSnapshotIds = new Set<string>();
      for (const snap of rawQuote?.costingSnapshots || []) {
        const src = (snap as any)?.historyEvidence?.source;
        if (!src || typeof src !== 'object') continue;
        const srcQuote = typeof src.quotationId === 'string' ? rawQuotesById.get(src.quotationId) : undefined;
        const srcOk = Boolean(srcQuote && visibleQuotes.has(srcQuote.id) && (!src.customerId || src.customerId === srcQuote.customerId));
        if (!srcOk) {
          if (typeof snap.id === 'string' && snap.id) maskedSnapshotIds.add(snap.id);
        }
      }
      if (maskedSnapshotIds.size > 0) {
        details = details.filter(d => {
          if (d.label !== '人工历史依据' || typeof d.value !== 'string') return true;
          for (const sid of maskedSnapshotIds) {
            if (d.value.startsWith(`${sid}; `) || d.value.startsWith(`${sid};`)) return false;
          }
          return true;
        });
      }
    }
    if (!canReadQuotationCost(actor)) {
      details = details.filter(d => ALLOWED_QUOTE_APPROVAL_DETAIL_LABELS.has(d.label));
      if (decision?.note) decision.note = maskQuotationCostText(decision.note);
    } else if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) {
      const maskProfitAndTrialCost = (s: string) => (rawQuoteHasTrial ? maskExplicitQuotationCostText(maskQuotationProfitText(s)) : maskQuotationProfitText(s));
      details = details
        .filter(d => !isSensitiveMarginApprovalDetail(d))
        .map(d => {
          const value = typeof d.value === 'string' ? maskProfitAndTrialCost(d.value) : d.value;
          return { ...d, value };
        });
      if (!canReadFabricCost(actor)) {
        details = sanitizeApprovalFabricDetails({ details }).details!;
      }
      if (decision?.note) decision.note = maskProfitAndTrialCost(decision.note);
    } else if (!canReadFabricCost(actor)) {
      details = sanitizeApprovalFabricDetails({ details }).details!;
    }
  } else if (task.kind === 'payment') {
    const rawReq = rawState.payables?.requests?.find(r => r.id === task.entityId);
    const rawPayee = rawReq?.payee;
    if (!canReadSupplierBank(actor) || isAgent) {
      details = details.map(d => {
        if (typeof d.value !== 'string') return d;
        if (d.label === '收款账户' || AGENT_BANK_SNAPSHOT_LABEL_RE.test(d.label)) {
          let masked = maskSupplierPayeeSnapshot(d.value, rawPayee);
          masked = masked.replace(AGENT_SWIFT_OR_BIC_REPLACE_RE, (_m, sPrefix, bPrefix) => `${sPrefix || bPrefix}****`);
          if (/SWIFT|\bBIC\b/i.test(d.label) && !masked.includes('****') && !masked.includes('已隐藏') && masked.trim() && /^[A-Za-z0-9\s-]+$/.test(masked.trim())) {
            masked = '****';
          }
          return { ...d, value: masked };
        }
        return { ...d, value: maskSupplierBankSummary(d.value, rawPayee?.accountNo, rawPayee?.swift) };
      });
      if (decision?.note) {
        decision.note = maskSupplierBankSummary(decision.note, rawPayee?.accountNo, rawPayee?.swift);
      }
    }
    if (!hasScope(actor, 'suppliers:read')) {
      const supplierNames = [
        ...new Set(
          [
            rawReq?.supplier,
            ...details.filter(d => d.label === '供应商' && typeof d.value === 'string').map(d => d.value),
          ]
            .map(v => (typeof v === 'string' ? v.trim() : ''))
            .filter(Boolean),
        ),
      ].sort((a, b) => b.length - a.length);
      title = replaceKnownSupplierNames(title, supplierNames);
      details = details.map(d => {
        if (d.label === '供应商') return { ...d, value: PROCUREMENT_PRICE_MASKED_TEXT };
        if (typeof d.value !== 'string') return d;
        return { ...d, value: replaceKnownSupplierNames(d.value, supplierNames) };
      });
      if (decision?.note) decision.note = replaceKnownSupplierNames(decision.note, supplierNames);
    }
    if (!canReadProcurementPrice(actor)) {
      details = details.map(d => {
        if (typeof d.value !== 'string') return d;
        if (d.label === '收款账户' || AGENT_BANK_SNAPSHOT_LABEL_RE.test(d.label)) return d;
        return { ...d, value: maskExplicitProcurementPriceText(d.value) };
      });
      if (decision?.note) decision.note = maskExplicitProcurementPriceText(decision.note);
    }
  } else if (task.kind === 'order') {
    const order = rawState.orders?.find(o => o.id === task.entityId);
    const round = order?.governance?.rounds?.find(r => 'order:' + r.id === task.id);
    const confirmationEmailIds = round?.snapshot?.contract?.confirmationEmailIds || [];
    if (confirmationEmailIds.length) {
      const canReadMail = hasScope(actor, 'emails:read');
      const isAgentActor = (actor as { actorKind?: unknown }).actorKind === 'agent';
      const scope = canReadMail && rawState.email ? emailVisibleScope(rawState.email, actor.userId) : null;
      const sharedAccIds = new Set(
        (scope?.accounts || [])
          .filter(a => isAgentActor || a.kind === 'shared' || !a.ownerId || a.ownerId !== actor.userId)
          .map(a => a.id),
      );
      const msgById = new Map((rawState.email?.messages || []).map(m => [m.id, m]));
      let emailIdx = 0;
      details = details.map(d => {
        if (d.label !== '确认邮件' && !/^确认邮件 \d+$/.test(d.label)) return d;
        const emailId = confirmationEmailIds[emailIdx++];
        if (!emailId || !scope || !scope.entityIds.has(emailId)) {
          return { ...d, value: '已关联确认邮件（当前不可查看）' };
        }
        const msg = msgById.get(emailId);
        if (msg && sharedAccIds.has(msg.accountId) && shouldMaskSharedMailForActor(actor) && typeof d.value === 'string') {
          return { ...d, value: maskSharedMailProseForActor(d.value, actor) };
        }
        return d;
      });
    }
    if (!hasScope(actor, 'suppliers:read')) {
      const resolvedMeta = resolveReviewTargetMeta(rawState, task.id, task.kind, task.entityId);
      const supplierNames = [
        ...new Set(
          [
            ...resolvedMeta.supplierNames,
            ...details.filter(d => (d.label === '供应商' || d.label === '工厂') && typeof d.value === 'string').map(d => d.value),
          ]
            .map(v => (typeof v === 'string' ? v.trim() : ''))
            .filter(Boolean),
        ),
      ].sort((a, b) => b.length - a.length);
      title = replaceKnownSupplierNames(title, supplierNames);
      details = details.map(d => {
        if (d.label === '供应商' || d.label === '工厂') return { ...d, value: PROCUREMENT_PRICE_MASKED_TEXT };
        if (typeof d.value !== 'string') return d;
        return { ...d, value: replaceKnownSupplierNames(d.value, supplierNames) };
      });
      if (decision?.note) decision.note = replaceKnownSupplierNames(decision.note, supplierNames);
    }
    if (!canReadProcurementPrice(actor)) {
      title = maskExplicitProcurementPriceText(title);
      details = details.map(d => (typeof d.value === 'string' ? { ...d, value: maskExplicitProcurementPriceText(d.value) } : d));
      if (decision?.note) decision.note = maskExplicitProcurementPriceText(decision.note);
    }
    if (!canReadQuotationCost(actor)) {
      title = maskExplicitQuotationCostText(title);
      details = details.map(d => (typeof d.value === 'string' ? { ...d, value: maskExplicitQuotationCostText(d.value) } : d));
      if (decision?.note) decision.note = maskExplicitQuotationCostText(decision.note);
    }
    if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) {
      const maskOrderProfit = (s: string) => maskInternalSupplyMarkupText(maskQuotationProfitText(s));
      title = maskOrderProfit(title);
      details = details.filter(d => !isSensitiveMarginApprovalDetail(d)).map(d => (typeof d.value === 'string' ? { ...d, value: maskOrderProfit(d.value) } : d));
      if (decision?.note) decision.note = maskOrderProfit(decision.note);
    }
  } else if (task.kind === 'procurement' || task.kind === 'procurementAmendment') {
    if (task.kind === 'procurement') {
      const primary = rawState.fulfillment?.purchases?.find(p => p.id === task.entityId);
      const groupMembers = primary?.groupId
        ? (rawState.fulfillment?.purchases || []).filter(p => p.groupId === primary.groupId && p.state !== 'cancelled')
        : (primary ? [primary] : []);
      const groupOrderIds = [...new Set(groupMembers.map(p => p.orderId).filter(Boolean))];
      const visibleOrders = scope ? (scopedVisibility(rawState, { ...scope, actorId: actor.userId }).get('orders') ?? new Set<string>()) : null;
      const canReadOrderRef = hasScope(actor, 'orders:read') && (
        !visibleOrders || (groupOrderIds.length > 0 && groupOrderIds.every(oid => visibleOrders.has(oid)))
      );
      if (!canReadOrderRef) {
        details = details.filter(d => d.label !== '当前订单售价参考');
      }
    }
    if (!hasScope(actor, 'suppliers:read')) {
      const resolvedMeta = resolveReviewTargetMeta(rawState, task.id, task.kind, task.entityId);
      const supplierNames = [
        ...new Set(
          [
            ...resolvedMeta.supplierNames,
            ...details.filter(d => d.label === '供应商' && typeof d.value === 'string').map(d => d.value),
          ]
            .map(v => (typeof v === 'string' ? v.trim() : ''))
            .filter(Boolean),
        ),
      ].sort((a, b) => b.length - a.length);
      title = replaceKnownSupplierNames(title, supplierNames);
      details = details.map(d => {
        if (d.label === '供应商') return { ...d, value: PROCUREMENT_PRICE_MASKED_TEXT };
        if (typeof d.value !== 'string') return d;
        return { ...d, value: replaceKnownSupplierNames(d.value, supplierNames) };
      });
      if (decision?.note) decision.note = replaceKnownSupplierNames(decision.note, supplierNames);
    }
    if (!canReadProcurementPrice(actor)) {
      details = details.map(d => {
        if (typeof d.value !== 'string') return d;
        if (d.label === '金额' || d.label === '合并总金额' || d.label === '合同金额') {
          return { ...d, value: PROCUREMENT_PRICE_MASKED_TEXT };
        }
        if (d.label.startsWith('明细 ')) {
          const stripped = d.value.replace(/\s*×\s*-?\d[\d,]*(?:\.\d+)?\s*=\s*-?\d[\d,]*(?:\.\d+)?(?:\s*[A-Z]{3})?/g, ` · ${PROCUREMENT_PRICE_MASKED_TEXT}`);
          return { ...d, value: maskProcurementPriceText(stripped) };
        }
        return { ...d, value: maskProcurementPriceText(d.value) };
      });
      if (decision?.note) decision.note = maskProcurementPriceText(decision.note);
    }
  } else if (task.kind === 'qcConcession' || task.kind === 'productionIntake') {
    if (!hasScope(actor, 'suppliers:read')) {
      const resolvedMeta = resolveReviewTargetMeta(rawState, task.id, task.kind, task.entityId);
      const factoryNames = [
        ...new Set(
          [
            ...resolvedMeta.supplierNames,
            ...details.filter(d => (d.label === '工厂' || d.label === '供应商') && typeof d.value === 'string').map(d => d.value),
          ]
            .map(v => (typeof v === 'string' ? v.trim() : ''))
            .filter(Boolean),
        ),
      ].sort((a, b) => b.length - a.length);
      title = replaceKnownSupplierNames(title, factoryNames);
      details = details.map(d => {
        if (d.label === '工厂' || d.label === '供应商') return { ...d, value: PROCUREMENT_PRICE_MASKED_TEXT };
        if (typeof d.value !== 'string') return d;
        return { ...d, value: replaceKnownSupplierNames(d.value, factoryNames) };
      });
      if (decision?.note) decision.note = replaceKnownSupplierNames(decision.note, factoryNames);
    }
    if (!canReadProcurementPrice(actor)) {
      title = maskExplicitProcurementPriceText(title);
      details = details.map(d => (typeof d.value === 'string' ? { ...d, value: maskExplicitProcurementPriceText(d.value) } : d));
      if (decision?.note) decision.note = maskExplicitProcurementPriceText(decision.note);
    }
    if (!canReadQuotationCost(actor)) {
      title = maskExplicitQuotationCostText(title);
      details = details.map(d => (typeof d.value === 'string' ? { ...d, value: maskExplicitQuotationCostText(d.value) } : d));
      if (decision?.note) decision.note = maskExplicitQuotationCostText(decision.note);
    }
    if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) {
      const maskOrderProfit = (s: string) => maskInternalSupplyMarkupText(maskQuotationProfitText(s));
      title = maskOrderProfit(title);
      details = details.filter(d => !isSensitiveMarginApprovalDetail(d)).map(d => (typeof d.value === 'string' ? { ...d, value: maskOrderProfit(d.value) } : d));
      if (decision?.note) decision.note = maskOrderProfit(decision.note);
    }
  } else if (task.kind === 'risk') {
    const risk = (rawState.platform?.risks || []).find(
      r => r.id === task.target?.id || (r.escalations || []).some(e => e?.id === task.entityId || 'risk:' + e?.id === task.id),
    );
    const isSupplierSource = risk?.source?.kind === 'supplier' || (
      risk?.source?.kind === 'relation' && Boolean((rawState.market?.relations || []).find(rel => rel.id === risk.source!.id && !rel.customerId && (rel.supplierId || rel.category === 'Supplier')))
    );
    const isCustomerSource = risk?.source?.kind === 'customer' || (
      risk?.source?.kind === 'relation' && Boolean((rawState.market?.relations || []).find(rel => rel.id === risk.source!.id && !rel.supplierId && (rel.customerId || rel.category === 'Customer')))
    );
    if (!hasScope(actor, 'suppliers:read')) {
      const resolvedMeta = resolveReviewTargetMeta(rawState, task.id, task.kind, task.entityId);
      const supplierNames = [
        ...new Set(
          [
            ...resolvedMeta.supplierNames,
            ...details.filter(d => (d.label === '供应商' || d.label === '工厂' || (isSupplierSource && d.label === '来源')) && typeof d.value === 'string').map(d => d.value),
          ]
            .map(v => (typeof v === 'string' ? v.trim() : ''))
            .filter(Boolean),
        ),
      ].sort((a, b) => b.length - a.length);
      title = replaceKnownSupplierNames(title, supplierNames);
      details = details.map(d => {
        if (d.label === '供应商' || d.label === '工厂' || (isSupplierSource && d.label === '来源')) {
          return { ...d, value: PROCUREMENT_PRICE_MASKED_TEXT };
        }
        if (typeof d.value !== 'string') return d;
        return { ...d, value: replaceKnownSupplierNames(d.value, supplierNames) };
      });
      if (decision?.note) decision.note = replaceKnownSupplierNames(decision.note, supplierNames);
    }
    if (!hasScope(actor, 'relations:read')) {
      const activeSupNames = hasScope(actor, 'suppliers:read')
        ? new Set(
            [
              ...(rawState.market?.suppliers || []).map(s => s?.name),
              ...(rawState.market?.relations || []).filter(rel => Boolean(rel.supplierId) || rel.category === 'Supplier').flatMap(rel => [rel.name, ...(rel.aliases || [])]),
            ]
              .map(v => (typeof v === 'string' ? v.trim() : ''))
              .filter(Boolean),
          )
        : new Set<string>();
      const customerNames = [
        ...new Set(
          [
            ...(rawState.customers || []).map(c => c?.name),
            ...(rawState.market?.relations || [])
              .filter(rel => Boolean(rel.customerId) || rel.category === 'Customer')
              .flatMap(rel => [rel.name, ...(rel.supplierRelationSource ? rel.supplierRelationSource.customerAliases : (rel.aliases || []))]),
            ...(rawState.orders || []).map(o => o?.customer),
            ...(rawState.invoices || []).map(i => i?.customer),
            ...(isCustomerSource && typeof risk?.source?.label === 'string' ? [risk.source.label] : []),
            ...details.filter(d => (d.label === '客户' || d.label === '客户名称' || (isCustomerSource && d.label === '来源')) && typeof d.value === 'string').map(d => d.value),
          ]
            .map(v => (typeof v === 'string' ? v.trim() : ''))
            .filter(v => Boolean(v) && !activeSupNames.has(v)),
        ),
      ].sort((a, b) => b.length - a.length);
      title = replaceKnownPartyNames(title, customerNames);
      details = details.map(d => {
        if (d.label === '客户' || d.label === '客户名称' || (isCustomerSource && d.label === '来源')) {
          return { ...d, value: PROCUREMENT_PRICE_MASKED_TEXT };
        }
        if (typeof d.value !== 'string') return d;
        return { ...d, value: replaceKnownPartyNames(d.value, customerNames) };
      });
      if (decision?.note) decision.note = replaceKnownPartyNames(decision.note, customerNames);
    }
    if (!canReadProcurementPrice(actor)) {
      const maskRiskProcPrice = (s: string) =>
        maskProcurementPriceText(s).replace(/建议扣款\s*(?:[A-Z]{3}\s*)?-?\d[\d,]*(?:\.\d+)?(?:\s*[A-Z]{3})?/g, `建议扣款 ${PROCUREMENT_PRICE_MASKED_TEXT}`);
      title = maskRiskProcPrice(title);
      details = details.map(d => (typeof d.value === 'string' ? { ...d, value: maskRiskProcPrice(d.value) } : d));
      if (decision?.note) decision.note = maskRiskProcPrice(decision.note);
    }
    if (!canReadQuotationCost(actor)) {
      title = maskQuotationCostText(title);
      details = details.map(d => (typeof d.value === 'string' ? { ...d, value: maskQuotationCostText(d.value) } : d));
      if (decision?.note) decision.note = maskQuotationCostText(decision.note);
    }
    if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) {
      title = maskQuotationProfitText(title);
      details = details.filter(d => !isSensitiveMarginApprovalDetail(d)).map(d => (typeof d.value === 'string' ? { ...d, value: maskQuotationProfitText(d.value) } : d));
      if (decision?.note) decision.note = maskQuotationProfitText(decision.note);
    }
  }

  // CW2-02: 跨全部 10 类 MistReviewTask['kind']（含 claim / stockCount）统一执行客户/供应商/银行与 SWIFT 及显式成本/利润/采购价/计税兜底闭环脱敏。
  const hideCustomer = !hasScope(actor, 'relations:read');
  const hideSupplier = !hasScope(actor, 'suppliers:read');
  const hideCompanyBank = isAgent;
  const hideSupplierBank = isAgent || !canReadSupplierBank(actor);
  const hideReviewCommercial = (task.kind === 'claim' || task.kind === 'stockCount') && (
    !canReadProcurementPrice(actor)
    || !canReadQuotationCost(actor)
    || !canReadFabricCost(actor)
    || !hasScope(actor, 'sensitive:profit' as PermissionScope)
    || !hasScope(actor, 'sensitive:tax_base' as PermissionScope)
  );
  if (hideCustomer || hideSupplier || hideCompanyBank || hideSupplierBank || hideReviewCommercial) {
    const hiddenParties = collectHiddenPartyNamesForActor(rawState, actor);
    const resolvedMeta = (hideSupplier && (task.kind === 'claim' || task.kind === 'stockCount' || task.kind === 'quotation'))
      ? resolveReviewTargetMeta(rawState, task.id, task.kind, task.entityId)
      : null;
    const allHiddenSuppliers = hideSupplier
      ? [...new Set([...hiddenParties.supplierNames, ...(resolvedMeta?.supplierNames ?? [])])].sort((a, b) => b.length - a.length)
      : [];
    const companyBankHints = (hideCompanyBank || hideSupplierBank) ? collectCompanyBankMaskHints(rawState) : null;
    const supplierBankHints = hideSupplierBank ? collectSupplierBankMaskHints(rawState) : null;
    const isInternalOrderTask = task.kind === 'order'
      && rawState.orders?.find(o => o.id === task.entityId)?.governance?.contract?.kind === 'internal';
    const isSupplierStockCountWh = hideSupplier && task.kind === 'stockCount' && (() => {
      const sc = ((rawState.fulfillment as any)?.stockCounts || []).find((x: any) => x?.id === task.entityId);
      if (!sc?.warehouseId) return false;
      const wh: any = ((rawState.fulfillment as any)?.warehouses || []).find((w: any) => w.id === sc.warehouseId);
      return Boolean(wh && (wh.custodian === 'supplier' || wh.supplierId));
    })();
    const redactReviewFreeText = (raw: string, skipBank = false): string => {
      if (typeof raw !== 'string' || !raw) return raw;
      let out = raw;
      if (hideCustomer && hiddenParties.customerNames.length) {
        out = replaceKnownPartyNames(out, hiddenParties.customerNames);
      }
      if (hideSupplier && allHiddenSuppliers.length) {
        out = replaceKnownSupplierNames(out, allHiddenSuppliers);
      }
      if (!skipBank) {
        if (hideCompanyBank) {
          const allAcc = [...(companyBankHints?.accountNos ?? []), ...(supplierBankHints?.accountNos ?? [])];
          const allSw = [...(companyBankHints?.swifts ?? []), ...(supplierBankHints?.swifts ?? [])];
          if (allAcc.length || allSw.length) out = maskSupplierBankTextWithHints(out, allAcc, allSw);
          out = maskSupplierBankSummary(out);
        } else if (hideSupplierBank) {
          if (supplierBankHints && (supplierBankHints.accountNos.length || supplierBankHints.swifts.length)) {
            out = maskKnownBankHintsOnly(out, supplierBankHints.accountNos, supplierBankHints.swifts);
          }
          out = maskLabeledBankAccounts(
            maskExplicitSwiftLabels(out, companyBankHints?.swifts ?? []),
            companyBankHints?.accountNos ?? [],
          );
        }
      }
      if (hideReviewCommercial) {
        if (!canReadProcurementPrice(actor)) out = maskExplicitProcurementPriceText(out);
        if (!canReadQuotationCost(actor)) out = maskExplicitQuotationCostText(out);
        if (!canReadFabricCost(actor)) out = maskExplicitFabricCostText(out);
        if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) out = maskInternalSupplyMarkupText(maskQuotationProfitText(out));
        if (!hasScope(actor, 'sensitive:tax_base' as PermissionScope)) out = maskTaxBaseText(maskExplicitTaxBaseText(out));
      }
      return out;
    };
    if (typeof title === 'string' && title) title = redactReviewFreeText(title);
    details = details.map(d => {
      if (typeof d.value !== 'string') return d;
      if (hideCustomer && !isInternalOrderTask && (d.label === '客户' || d.label === '客户名称' || d.label === '收货人' || d.label === '付款人')) {
        return { ...d, value: PROCUREMENT_PRICE_MASKED_TEXT };
      }
      if (hideSupplier && (d.label === '供应商' || d.label === '工厂' || d.label === '托管方' || d.label === '托管仓库' || (isSupplierStockCountWh && d.label === '仓库'))) {
        return { ...d, value: PROCUREMENT_PRICE_MASKED_TEXT };
      }
      const skipBank = task.kind === 'payment' && (d.label === '收款账户' || AGENT_BANK_SNAPSHOT_LABEL_RE.test(d.label));
      return { ...d, value: redactReviewFreeText(d.value, skipBank) };
    });
    if (decision?.note) decision.note = redactReviewFreeText(decision.note);
  }

  return {
    ...task,
    title,
    details,
    ...(decision ? { decision } : {}),
  };
}

function maskReviewTextForActor(
  rawState: MistState,
  reviewId: string,
  kind: MistReviewTask['kind'] | null,
  entityId: string | undefined,
  text: string,
  actor: TokenPayload,
): string {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  const isAgent = (actor as { actorKind?: unknown }).actorKind === 'agent';
  const resolved = resolveReviewTargetMeta(rawState, reviewId, kind, entityId);
  const inferredKind = resolved.kind;
  const inferredEntityId = resolved.entityId;
  const hideCustomer = !hasScope(actor, 'relations:read');
  const hideSupplier = !hasScope(actor, 'suppliers:read');
  const hiddenParties = (hideCustomer || hideSupplier) ? collectHiddenPartyNamesForActor(rawState, actor) : null;
  if (!canReadSupplierBank(actor) || isAgent) {
    const rawPayee = inferredKind === 'payment' && inferredEntityId
      ? rawState.payables?.requests?.find(r => r.id === inferredEntityId)?.payee
      : undefined;
    const companyBankHints = collectCompanyBankMaskHints(rawState);
    const supplierBankHints = collectSupplierBankMaskHints(rawState);
    if (isAgent) {
      const allAcc = [...companyBankHints.accountNos, ...supplierBankHints.accountNos, ...(rawPayee?.accountNo ? [rawPayee.accountNo] : [])];
      const allSw = [...companyBankHints.swifts, ...supplierBankHints.swifts, ...(rawPayee?.swift ? [rawPayee.swift] : [])];
      if (allAcc.length || allSw.length) out = maskSupplierBankTextWithHints(out, allAcc, allSw);
      out = maskSupplierBankSummary(out, rawPayee?.accountNo, rawPayee?.swift);
    } else {
      const supAcc = [...supplierBankHints.accountNos, ...(rawPayee?.accountNo ? [rawPayee.accountNo] : [])];
      const supSw = [...supplierBankHints.swifts, ...(rawPayee?.swift ? [rawPayee.swift] : [])];
      if (supAcc.length || supSw.length) out = maskKnownBankHintsOnly(out, supAcc, supSw);
      out = maskLabeledBankAccounts(maskExplicitSwiftLabels(out, companyBankHints.swifts), companyBankHints.accountNos);
    }
  }
  if (!canReadProcurementPrice(actor)) {
    const maskRiskProcPrice = (s: string) =>
      maskProcurementPriceText(s).replace(/建议扣款\s*(?:[A-Z]{3}\s*)?-?\d[\d,]*(?:\.\d+)?(?:\s*[A-Z]{3})?/g, `建议扣款 ${PROCUREMENT_PRICE_MASKED_TEXT}`);
    out = inferredKind === 'risk'
      ? maskRiskProcPrice(out)
      : inferredKind === 'procurement' || inferredKind === 'procurementAmendment'
        ? maskProcurementPriceText(out)
        : maskExplicitProcurementPriceText(out);
  }
  if (!canReadQuotationCost(actor)) {
    out = inferredKind === 'quotation' || inferredKind === 'risk'
      ? maskQuotationCostText(out)
      : maskExplicitQuotationCostText(out);
  }
  if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) {
    out = maskInternalSupplyMarkupText(maskQuotationProfitText(out));
  }
  if (!hasScope(actor, 'sensitive:tax_base' as PermissionScope)) {
    out = maskExplicitTaxBaseText(out);
  }
  if (!canReadFabricCost(actor)) {
    const rawStandardSupplierNames = [
      ...new Set(
        (rawState.platform?.fabricCostStandards || [])
          .map(s => (typeof s?.supplierName === 'string' ? s.supplierName.trim() : ''))
          .filter(Boolean),
      ),
    ].sort((a, b) => b.length - a.length);
    out = maskFabricCostStandardText(maskFabricCostText(out), '[保密标准已隐藏]', rawStandardSupplierNames);
  }
  if (hideSupplier) {
    const supNames = [...new Set([...resolved.supplierNames, ...(hiddenParties?.supplierNames ?? [])])].sort((a, b) => b.length - a.length);
    out = replaceKnownSupplierNames(out, supNames);
  }
  if (hideCustomer && hiddenParties?.customerNames.length) {
    out = replaceKnownPartyNames(out, hiddenParties.customerNames);
  }
  return out;
}

function maskFabricCostStandardText(
  text: string,
  placeholder = '[保密标准已隐藏]',
  rawSupplierNames?: readonly string[],
): string {
  let out = text
    .replace(/(?:核价标准「[^」]+」|（标准\s+[^）]+）)/g, placeholder)
    .replace(/((?:新增|更新|启用|停用)面料核价标准\s+).+?(\s+V\d+)/g, `$1[保密标准已隐藏]$2`);
  if (rawSupplierNames?.length) {
    for (const name of rawSupplierNames) {
      if (name && out.includes(name)) out = out.split(name).join('[保密标准已隐藏]');
    }
  }
  return out;
}

const RECEIPT_TAX_BASE_DROP_KEYS = new Set([
  'taxAmount',
  'taxRate',
  'taxBase',
  'taxable',
  'rebate',
  'rebateAmount',
  'exportRebateAmount',
  'expected',
  'inputTaxCap',
  'billTotalTaxable',
  'billAllocations',
  'taxLimited',
]);

type RiskProjectionContext = {
  hideRiskSuppliers: boolean;
  hideRiskCustomers: boolean;
  hideRiskProfit: boolean;
  activeCustomerNames: Set<string>;
  activeSupplierNames: Set<string>;
  pureSupplierRelationIds: Set<string>;
  pureCustomerRelationIds: Set<string>;
  maskRiskText: (
    riskId: string,
    text: string,
    extraSupplierNames?: readonly string[],
    extraCustomerNames?: readonly string[],
  ) => string;
};

export function buildRiskProjectionContext(state: MistState, actor: TokenPayload): RiskProjectionContext | null {
  const hideRiskSuppliers = !hasScope(actor, 'suppliers:read');
  const hideRiskCustomers = !hasScope(actor, 'relations:read');
  const hideRiskProcPrice = !canReadProcurementPrice(actor);
  const hideRiskQuoteCost = !canReadQuotationCost(actor);
  const hideRiskProfit = !hasScope(actor, 'sensitive:profit' as PermissionScope);
  const hideRiskTaxBase = !hasScope(actor, 'sensitive:tax_base' as PermissionScope);
  const hideRiskFabricCost = !canReadFabricCost(actor);
  if (!hideRiskSuppliers && !hideRiskCustomers && !hideRiskProcPrice && !hideRiskQuoteCost && !hideRiskProfit && !hideRiskTaxBase && !hideRiskFabricCost) {
    return null;
  }
  const activeCustomerNames = !hideRiskCustomers
    ? new Set(
        [
          ...(state.customers || []).map(c => c?.name),
          ...(state.market?.relations || [])
            .filter(rel => Boolean(rel.customerId))
            .flatMap(rel => [rel.name, ...(rel.supplierRelationSource ? rel.supplierRelationSource.customerAliases : (rel.aliases || []))]),
        ]
          .map(v => (typeof v === 'string' ? v.trim().toLowerCase() : ''))
          .filter(Boolean),
      )
    : new Set<string>();
  const activeSupplierNames = !hideRiskSuppliers
    ? new Set(
        [
          ...(state.market?.suppliers || []).flatMap(s => [s?.name, typeof s?.address === 'string' && s.address.trim().length >= 6 ? s.address : '']),
          ...(state.market?.relations || [])
            .filter(rel => Boolean(rel.supplierId) || rel.category === 'Supplier')
            .flatMap(rel => [rel.name, ...(rel.aliases || [])]),
        ]
          .map(v => (typeof v === 'string' ? v.trim().toLowerCase() : ''))
          .filter(Boolean),
      )
    : new Set<string>();
  const pureSupplierRelationIds = collectPureSupplierRelationIds(state);
  const pureCustomerRelationIds = collectPureCustomerRelationIds(state);
  const pureSupplierNames = hideRiskSuppliers
    ? [
        ...new Set(
          [
            ...(state.market?.suppliers || []).flatMap(s => [s?.name, typeof s?.address === 'string' && s.address.trim().length >= 6 ? s.address : '']),
            ...(state.market?.relations || [])
              .filter(rel => !rel.customerId && (rel.supplierId || rel.category === 'Supplier'))
              .flatMap(rel => [rel.name, ...(rel.aliases || [])]),
            ...(state.market?.relations || [])
              .filter(rel => Boolean(rel.customerId && rel.supplierRelationSource))
              .flatMap(rel => [rel.supplierRelationSource!.supplierName, ...(rel.supplierRelationSource!.relation?.aliases || [])]),
            ...(state.fulfillment?.warehouses || [])
              .filter(w => Boolean(w && (w.custodian === 'supplier' || w.supplierId)))
              .flatMap(w => [w.name, typeof w.address === 'string' && w.address.trim().length >= 6 ? w.address : '']),
            ...(state.fulfillment?.purchases || []).flatMap(p => [
              p?.supplier,
              p?.transferredTo?.supplier,
              p?.transferredFrom?.supplier,
              p?.stageTerms?.deliverToSupplier,
              ...(p?.revisionHistory || []).map(rev => rev?.snapshot?.supplier),
            ]),
            ...(state.fulfillment?.receipts || []).flatMap(rc => [rc?.materialDelivery?.supplier, (rc?.materialDelivery as any)?.supplierName]),
            ...(state.fulfillment?.stockMovements || []).flatMap(mv => [mv?.materialDelivery?.supplier, (mv?.materialDelivery as any)?.supplierName]),
            ...(state.productions || []).map(p => p?.factory),
            ...(state.fulfillment?.qcTasks || []).flatMap(t => [t?.factory, ...(t?.dispositions || []).map((d: any) => d?.factory)]),
            ...(state.rfqs || []).flatMap(r => [...(r?.quotes || []).flatMap((q: any) => [q?.supplier, q?.supplierName]), (r?.award as any)?.supplier]),
            ...(state.fabrics || []).flatMap(fs => [(fs as any)?.supplier, ...((fs as any)?.candidates || []).map((c: any) => c?.supplier)]),
          ]
            .map(v => (typeof v === 'string' ? v.trim() : ''))
            .filter(v => Boolean(v) && !activeCustomerNames.has(v.toLowerCase())),
        ),
      ].sort((a, b) => b.length - a.length)
    : [];
  const pureCustomerNames = hideRiskCustomers
    ? [
        ...new Set(
          [
            ...(state.customers || []).map(c => c?.name),
            ...(state.market?.relations || [])
              .filter(rel => !rel.supplierId && (rel.customerId || rel.category === 'Customer'))
              .flatMap(rel => [rel.name, ...(rel.aliases || [])]),
            ...(state.market?.relations || [])
              .filter(rel => Boolean(rel.customerId && rel.supplierId))
              .flatMap(rel => [rel.name, ...(rel.supplierRelationSource ? rel.supplierRelationSource.customerAliases : (rel.aliases || []))]),
            ...(state.orders || []).map(o => o?.customer),
            ...(state.invoices || []).map(i => i?.customer),
          ]
            .map(v => (typeof v === 'string' ? v.trim() : ''))
            .filter(v => Boolean(v) && !activeSupplierNames.has(v.toLowerCase())),
        ),
      ].sort((a, b) => b.length - a.length)
    : [];
  const maskRiskText = (
    riskId: string,
    text: string,
    extraSupplierNames: readonly string[] = [],
    extraCustomerNames: readonly string[] = [],
  ): string => {
    if (typeof text !== 'string' || !text) return text;
    let out = maskReviewTextForActor(state, riskId, 'risk', riskId || undefined, text, actor);
    if (hideRiskSuppliers && (extraSupplierNames.length > 0 || pureSupplierNames.length > 0)) {
      const merged = extraSupplierNames.length > 0
        ? [...new Set([...extraSupplierNames, ...pureSupplierNames])].sort((a, b) => b.length - a.length)
        : pureSupplierNames;
      out = replaceKnownSupplierNames(out, merged);
    }
    if (hideRiskCustomers && (extraCustomerNames.length > 0 || pureCustomerNames.length > 0)) {
      const merged = extraCustomerNames.length > 0
        ? [...new Set([...extraCustomerNames, ...pureCustomerNames])].sort((a, b) => b.length - a.length)
        : pureCustomerNames;
      out = replaceKnownPartyNames(out, merged);
    }
    return out;
  };
  return {
    hideRiskSuppliers,
    hideRiskCustomers,
    hideRiskProfit,
    activeCustomerNames,
    activeSupplierNames,
    pureSupplierRelationIds,
    pureCustomerRelationIds,
    maskRiskText,
  };
}

export function projectRiskRowWithContext<T extends Record<string, any>>(
  state: MistState,
  r: T,
  ctx: RiskProjectionContext,
): T {
  const {
    hideRiskSuppliers,
    hideRiskCustomers,
    hideRiskProfit,
    activeCustomerNames,
    activeSupplierNames,
    pureSupplierRelationIds,
    pureCustomerRelationIds,
    maskRiskText,
  } = ctx;
  const rawRel = r.source?.kind === 'relation'
    ? (state.market?.relations || []).find(rel => rel.id === r.source!.id)
    : undefined;
  const isPureSupplierRelation = Boolean(rawRel && !rawRel.customerId && (rawRel.supplierId || rawRel.category === 'Supplier'));
  const isPureCustomerRelation = Boolean(rawRel && !rawRel.supplierId && (rawRel.customerId || rawRel.category === 'Customer'));
  const isSupplierSource = Boolean(r.source?.kind === 'supplier' || isPureSupplierRelation);
  const isCustomerSource = Boolean(r.source?.kind === 'customer' || isPureCustomerRelation);
  const snapshotSupplierNames = hideRiskSuppliers
    ? [
        ...new Set(
          [
            ...(r.source?.kind === 'supplier' && typeof r.source.label === 'string' ? [r.source.label] : []),
            ...(isPureSupplierRelation && typeof r.source?.label === 'string' ? [r.source.label] : []),
            ...(rawRel?.customerId && rawRel.supplierRelationSource
              ? [rawRel.supplierRelationSource.supplierName, ...(rawRel.supplierRelationSource.relation?.aliases || [])]
              : []),
            ...(Array.isArray(r.escalations) ? r.escalations : []).flatMap((esc: any) =>
              (Array.isArray(esc?.snapshot) ? esc.snapshot : [])
                .filter((d: any) => (d?.label === '供应商' || d?.label === '工厂' || (isSupplierSource && d?.label === '来源')) && typeof d?.value === 'string')
                .map((d: any) => d.value),
            ),
          ]
            .map(v => (typeof v === 'string' ? v.trim() : ''))
            .filter(v => Boolean(v) && !activeCustomerNames.has(v.toLowerCase())),
        ),
      ].sort((a, b) => b.length - a.length)
    : [];
  const snapshotCustomerNames = hideRiskCustomers
    ? [
        ...new Set(
          [
            ...(r.source?.kind === 'customer' && typeof r.source.label === 'string' ? [r.source.label] : []),
            ...(isPureCustomerRelation && typeof r.source?.label === 'string' ? [r.source.label] : []),
            ...(Array.isArray(r.escalations) ? r.escalations : []).flatMap((esc: any) =>
              (Array.isArray(esc?.snapshot) ? esc.snapshot : [])
                .filter((d: any) => (d?.label === '客户' || d?.label === '客户名称' || (isCustomerSource && d?.label === '来源')) && typeof d?.value === 'string')
                .map((d: any) => d.value),
            ),
          ]
            .map(v => (typeof v === 'string' ? v.trim() : ''))
            .filter(v => Boolean(v) && !activeSupplierNames.has(v.toLowerCase())),
        ),
      ].sort((a, b) => b.length - a.length)
    : [];
  const redact = (val: string) => maskRiskText(typeof r.id === 'string' ? r.id : '', val, snapshotSupplierNames, snapshotCustomerNames);
  const projectDetailRows = (rows: any[]) =>
    rows
      .filter(d => !hideRiskProfit || !isSensitiveMarginApprovalDetail(d))
      .map(d => {
        if (!d || typeof d !== 'object') return d;
        if (hideRiskSuppliers && (d.label === '供应商' || d.label === '工厂' || (isSupplierSource && d.label === '来源'))) {
          return { ...d, value: PROCUREMENT_PRICE_MASKED_TEXT };
        }
        if (hideRiskCustomers && (d.label === '客户' || d.label === '客户名称' || (isCustomerSource && d.label === '来源'))) {
          return { ...d, value: PROCUREMENT_PRICE_MASKED_TEXT };
        }
        return typeof d.value === 'string' ? { ...d, value: redact(d.value) } : d;
      });
  const hideSource = (hideRiskSuppliers && isSupplierSource) || (hideRiskCustomers && isCustomerSource);
  const nextSource = r.source && typeof r.source === 'object'
    ? (hideSource
        ? { ...r.source, id: '', label: PROCUREMENT_PRICE_MASKED_TEXT }
        : { ...r.source, ...(typeof r.source.label === 'string' ? { label: redact(r.source.label) } : {}) })
    : undefined;
  const shouldClearSignalKey =
    (hideRiskSuppliers && Boolean(
      isSupplierSource
      || (typeof r.signalKey === 'string' && (
        SUPPLIER_RISK_SIGNAL_RE.test(r.signalKey)
        || pureSupplierRelationIds.has(r.signalKey.split(':')[1] || '')
      )),
    ))
    || (hideRiskCustomers && Boolean(
      isCustomerSource
      || (typeof r.signalKey === 'string' && (
        CUSTOMER_RISK_SIGNAL_RE.test(r.signalKey)
        || pureCustomerRelationIds.has(r.signalKey.split(':')[1] || '')
      )),
    ));
  const nextEscalations = Array.isArray(r.escalations) && r.escalations.length > 0
    ? r.escalations.map((esc: any) => !esc || typeof esc !== 'object' ? esc : ({
        ...esc,
        ...(typeof esc.reason === 'string' ? { reason: redact(esc.reason) } : {}),
        ...(typeof esc.decisionNote === 'string' ? { decisionNote: redact(esc.decisionNote) } : {}),
        ...(Array.isArray(esc.snapshot) ? { snapshot: projectDetailRows(esc.snapshot) } : {}),
      }))
    : r.escalations;
  const projectSubReview = (obj: any) => {
    if (!obj || typeof obj !== 'object') return obj;
    return {
      ...obj,
      ...(typeof obj.title === 'string' ? { title: redact(obj.title) } : {}),
      ...(typeof obj.reason === 'string' ? { reason: redact(obj.reason) } : {}),
      ...(typeof obj.note === 'string' ? { note: redact(obj.note) } : {}),
      ...(typeof obj.decisionNote === 'string' ? { decisionNote: redact(obj.decisionNote) } : {}),
      ...(obj.decision && typeof obj.decision === 'object' && typeof obj.decision.note === 'string'
        ? { decision: { ...obj.decision, note: redact(obj.decision.note) } }
        : {}),
      ...(Array.isArray(obj.details) ? { details: projectDetailRows(obj.details) } : {}),
      ...(Array.isArray(obj.snapshot) ? { snapshot: projectDetailRows(obj.snapshot) } : {}),
    };
  };
  return {
    ...r,
    ...(typeof r.title === 'string' ? { title: redact(r.title) } : {}),
    ...(typeof r.basis === 'string' ? { basis: redact(r.basis) } : {}),
    ...(typeof r.resolution === 'string' ? { resolution: redact(r.resolution) } : {}),
    ...(typeof r.plan === 'string' ? { plan: redact(r.plan) } : {}),
    ...(nextSource ? { source: nextSource } : {}),
    ...(shouldClearSignalKey ? { signalKey: '' } : {}),
    ...(r.release && typeof r.release === 'object'
      ? { release: { ...r.release, ...(typeof r.release.note === 'string' ? { note: redact(r.release.note) } : {}) } }
      : {}),
    ...(r.decision && typeof r.decision === 'object' && typeof r.decision.note === 'string'
      ? { decision: { ...r.decision, note: redact(r.decision.note) } }
      : {}),
    ...(r.approval && typeof r.approval === 'object' ? { approval: projectSubReview(r.approval) } : {}),
    ...(r.review && typeof r.review === 'object' ? { review: projectSubReview(r.review) } : {}),
    ...(nextEscalations ? { escalations: nextEscalations } : {}),
  };
}

export function projectRiskRowForActor<T extends Record<string, any>>(
  state: MistState,
  row: T,
  actor: TokenPayload,
): T {
  const ctx = buildRiskProjectionContext(state, actor);
  if (!ctx) return row;
  return projectRiskRowWithContext(state, row, ctx);
}

export function projectReviewEscalation<T extends { reason: string }>(
  rawState: MistState,
  task: MistReviewTask,
  escalation: T,
  actor: TokenPayload,
): T {
  return {
    ...escalation,
    reason: maskReviewTextForActor(rawState, task.id, task.kind, task.entityId, escalation.reason, actor),
  };
}
export function maskCommandOutputResult(
  actor: TokenPayload,
  commandType: string | undefined,
  result: unknown,
  options?: { state?: MistState },
): unknown {
  if (!result || typeof result !== 'object') {
    return typeof result === 'string' ? maskCommandOutputText(actor, commandType, result, options) : result;
  }
  const isAgent = isAgentPrincipalLike(actor);
  const isUnknownType = !commandType;
  const isProposalWrapper = commandType === 'agent.proposal.create';
  const dropFabricCost = !canReadFabricCost(actor) && (isFabricCostCommand(commandType) || isProposalWrapper || isUnknownType);
  const dropPricingSaveCoupled = (commandType === 'platform.pricing.save' || isProposalWrapper || isUnknownType) && (!canReadFabricCost(actor) || !hasScope(actor, 'sensitive:profit' as PermissionScope));
  const dropQuotationCost = !canReadQuotationCost(actor) && (isQuotationCostCommand(commandType) || isProposalWrapper || isUnknownType);
  const dropQuotationProfit = !hasScope(actor, 'sensitive:profit' as PermissionScope) && (isQuotationCostCommand(commandType) || isProposalWrapper || isUnknownType);
  const dropInternalMarkup = !hasScope(actor, 'sensitive:profit' as PermissionScope) && (isInternalSupplyMarkupCommand(commandType) || isProposalWrapper || isUnknownType);
  const dropProcurementPrice = !canReadProcurementPrice(actor) && (isProcurementPriceCommand(commandType) || isProposalWrapper || isUnknownType);
  const dropBomCost = !canReadBomCost(actor) && (isBomCostCommand(commandType) || isProposalWrapper || isUnknownType);
  const dropProductCost = !canReadProductCost(actor) && (isProductCostCommand(commandType) || isProposalWrapper || isUnknownType);
  const dropProductSource = !canReadProductSourcePrice(actor) && (isProductSourcePriceCommand(commandType) || isProposalWrapper || isUnknownType);
  const dropSupplierPrivacy = !hasScope(actor, 'suppliers:read') && (isSupplierPrivacyCommand(commandType) || isProposalWrapper || isUnknownType);
  const dropTaxBase = !hasScope(actor, 'sensitive:tax_base' as PermissionScope) && (
    isTaxBaseCommand(commandType)
    || Boolean(commandType?.startsWith('payable.bill.'))
    || isProposalWrapper
    || isUnknownType
  );
  const maskBank = (!canReadSupplierBank(actor) || isAgent) && (
    isSupplierBankOrPayableCommand(commandType)
    || (isAgent && commandType === 'settings.update')
    || isProposalWrapper
    || isUnknownType
  );
  const bankHints = maskBank ? collectSupplierBankHints(result) : { accountNos: [], swifts: [] };
  const walk = (node: unknown, depth: number): unknown => {
    if (depth > 8) {
      if (typeof node === 'string') {
        if (UUID_EXACT_RE.test(node)) return node;
        const masked = maskCommandOutputText(actor, commandType, node, options);
        return maskBank ? maskSupplierBankTextWithHints(masked, bankHints.accountNos, bankHints.swifts) : masked;
      }
      if (node && typeof node === 'object') return '[RedactedObject]';
      return node;
    }
    if (typeof node === 'string') {
      if (UUID_EXACT_RE.test(node)) return node;
      const masked = maskCommandOutputText(actor, commandType, node, options);
      return maskBank ? maskSupplierBankTextWithHints(masked, bankHints.accountNos, bankHints.swifts) : masked;
    }
    if (Array.isArray(node)) return node.map(item => walk(item, depth + 1));
    if (!isPlainObject(node)) return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (dropFabricCost && (isUnknownType ? FABRIC_COST_MATERIAL_DROP_KEYS.has(k) || k === 'supplierQuoteCny' || k === 'feePerMeter' : FABRIC_COST_STRICT_DROP_KEYS.has(k))) continue;
      if (dropQuotationCost && (isQuotationCostCommand(commandType) || isProposalWrapper ? QUOTATION_COSTING_DROP_KEYS : (isUnknownType ? QUOTATION_COSTING_UNKNOWN_DROP_KEYS : QUOTATION_COST_DROP_KEYS_BASE)).has(k)) continue;
      if (dropPricingSaveCoupled && PRICING_COUPLED_DROP_KEYS.has(k)) continue;
      if (dropQuotationCost && (commandType === 'platform.pricing.save' || isProposalWrapper || isUnknownType) && PRICING_FABRIC_COST_DROP_KEYS.has(k)) continue;
      if (dropQuotationProfit && (commandType === 'platform.pricingParams.set' || isProposalWrapper ? PRICING_PARAMS_PROFIT_DROP_KEYS : QUOTATION_PROFIT_DROP_KEYS).has(k)) continue;
      if (dropInternalMarkup && k === 'markupPercent') continue;
      if (dropProcurementPrice && (commandType === 'fulfillment.procurement.return' || isProposalWrapper ? PROCUREMENT_RETURN_PRICE_KEYS : PROCUREMENT_PRICE_KEYS).has(k)) continue;
      if (dropBomCost && (isUnknownType ? k === 'unitCost' || k === 'labor' || k === 'overhead' : BOM_COST_DROP_KEYS.has(k))) continue;
      if (dropProductCost && PRODUCT_COST_DROP_KEYS.has(k)) continue;
      if (dropProductSource && PRODUCT_SOURCE_PRICE_DROP_KEYS.has(k)) continue;
      if (dropSupplierPrivacy && (SUPPLIER_PRIVACY_DROP_KEYS.has(k) || (k === 'person' && (commandType === 'sample.move' || commandType === 'fulfillment.samples.move' || isProposalWrapper || isUnknownType) && node.kind === 'returnFactory'))) continue;
      if (dropTaxBase && RECEIPT_TAX_BASE_DROP_KEYS.has(k)) continue;
      if (maskBank) {
        const norm = normalizeSupplierBankKey(k);
        if (SUPPLIER_BANK_DROP_KEYS.has(norm)) continue;
        if (AGENT_BANK_ACCOUNT_KEYS.has(norm) && (typeof v === 'string' || typeof v === 'number')) {
          out[k] = maskSupplierAccountNo(String(v));
          continue;
        }
      }
      out[k] = walk(v, depth + 1);
    }
    return out;
  };
  return walk(result, 0);
}
const PRODUCT_COST_DROP_KEYS = new Set(['cost']);
const PRODUCT_SOURCE_PRICE_DROP_KEYS = new Set(['price', 'quoteTerms', 'previousTerms', 'newTerms', 'unitPrice', 'cost', 'from', 'to']);
const FABRIC_COST_MATERIAL_DROP_KEYS = new Set(['pricePerKg', 'currency', 'note']);
const FABRIC_COST_STANDARD_DROP_KEYS = new Set([
  'supplierName', 'supplierId', 'note', 'orderTiers', 'baseFeeMatrix', 'weightRules', 'specialBlendAddons',
  'weavingFeePerMeter', 'dyeingFeePerMeter', 'finishingFeePerMeter', 'feePerMeter', 'fee', 'selvedgeTextFee', 'pricePerKg',
]);
const FABRIC_COST_SNAPSHOT_DROP_KEYS = new Set(['note', 'backingMaterialPrice', 'finishAddonBackingPrices', 'overridePricePerKg', 'pricePerKg']);
const FABRIC_COST_TEXT_RE = /(?:(?:工费|加工费|织造费|染整费|整理费|原料单价|纱价|坯布价|单米工费|每米工费|边字费)\s*[:：=]?\s*(?:[A-Z]{3}\s*)?[+-]?\d+(?:,\d{3})*(?:\.\d+)?(?:\s*(?:元|CNY|USD|EUR|%|\/米|\/kg|\/公斤))?)/gi;
export function maskExplicitFabricCostText(text: string): string {
  return maskFabricCostStandardText(text.replace(FABRIC_COST_TEXT_RE, '[保密核价已隐藏]'));
}
export function maskFabricCostText(text: string): string {
  return maskQuotationCostText(text.replace(FABRIC_COST_TEXT_RE, '[保密核价已隐藏]'));
}
const FABRIC_COST_STRICT_DROP_KEYS = new Set([
  ...FABRIC_COST_MATERIAL_DROP_KEYS,
  ...FABRIC_COST_STANDARD_DROP_KEYS,
  ...FABRIC_COST_SNAPSHOT_DROP_KEYS,
  'supplierQuoteCny', 'feePerMeter', 'price', 'unitPrice', 'cost',
]);
const AGENT_BANK_ACCOUNT_KEYS = new Set([...SUPPLIER_BANK_ACCOUNT_KEYS, 'accountnumber']);
const AGENT_BANK_SNAPSHOT_LABEL_RE = /账户|账号|收款|银行|SWIFT|\bBIC\b|IBAN|Bank\s+Account|Account\s+No/i;
const AGENT_SWIFT_OR_BIC_REPLACE_RE = /(?<![A-Za-z0-9])(SWIFT(?:\s*\/\s*BIC|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+))(?:已隐藏|[A-Za-z0-9-]+)|(?<![A-Za-z0-9])(BIC(?:\s*\/\s*SWIFT|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+))(?:已隐藏|[A-Za-z0-9-]{6,15}(?![A-Za-z0-9-]))/gi;
const COMMAND_OUTPUT_BANK_GATE_RE = /(?<![A-Za-z0-9])(?:SWIFT(?:\s*\/\s*BIC|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]+|BIC(?:\s*\/\s*SWIFT|\s+CODE|\s*-\s*CODE)?(?:\s*[:：]\s*|\s+)[A-Za-z0-9-]{6,15}(?![A-Za-z0-9-]))|银行账号|收款账户|IBAN/i;

function stripKeysAndMaskText(
  value: unknown,
  hiddenKeys: ReadonlySet<string>,
  maskText: (text: string, key?: string) => string,
  options?: {
    preserveCommandType?: boolean;
    preserveKeys?: ReadonlySet<string>;
    keepEmptyHiddenValues?: boolean;
    transformEntry?: (key: string, item: unknown) => { handled: true; value: unknown } | { handled: false };
    seen?: WeakSet<object>;
    budget?: MaskVisitBudget;
  },
): unknown {
  const budget = options?.budget ?? { count: 0 };
  const activeDepth = new WeakMap<object, number>();
  const walk = (node: unknown, depth: number, keepCmdType: boolean, key?: string): unknown => {
    if (typeof node === 'string') return maskText(node, key);
    if (!node || typeof node !== 'object') return node;
    if (!Array.isArray(node) && !isPlainObject(node)) return redactNonPlainObject(node);
    if (++budget.count > MAX_MASK_NODE_VISITS) return '[RedactedObject]';
    if (options?.seen?.has(node)) return '[Circular]';
    if (activeDepth.has(node)) return '[Circular]';
    if (depth >= MAX_MASK_RECURSION_DEPTH) return '[RedactedObject]';
    activeDepth.set(node, depth);
    try {
      if (Array.isArray(node)) {
        return node.map(item => walk(item, depth + 1, false, key));
      }
      const entries: Array<[string, unknown]> = [];
      for (const [k, item] of Object.entries(node)) {
        if (hiddenKeys.has(k)) {
          if (options?.keepEmptyHiddenValues && (item === '' || item === null || item === undefined)) {
            entries.push([k, item]);
          }
          continue;
        }
        if (keepCmdType && k === 'type' && typeof item === 'string') {
          entries.push([k, item]);
          continue;
        }
        if (options?.preserveKeys?.has(k) && typeof item === 'string') {
          entries.push([k, item]);
          continue;
        }
        if (options?.transformEntry) {
          const transformed = options.transformEntry(k, item);
          if (transformed.handled) {
            entries.push([k, transformed.value]);
            continue;
          }
        }
        entries.push([k, walk(item, depth + 1, k === 'command', k)]);
      }
      return Object.fromEntries(entries);
    } finally {
      activeDepth.delete(node);
    }
  };
  const res = walk(value, 0, Boolean(options?.preserveCommandType), undefined);
  return budget.count > MAX_MASK_NODE_VISITS ? '[RedactedObject]' : res;
}

function maskProposalAwareInput(
  type: string,
  payload: Record<string, unknown>,
  matches: (targetType: string) => boolean,
  maskTarget: (targetType: string, value: unknown, failClosed: boolean, seen: WeakSet<object>, budget: MaskVisitBudget) => unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
  budget: MaskVisitBudget = { count: 0 },
): Record<string, unknown> {
  if (typeof type !== 'string') {
    const out = maskTarget('', payload, true, seen, budget);
    return isPlainObject(out) ? out : (out as Record<string, unknown>);
  }
  if (!isPlainObject(payload)) {
    if (type === 'agent.proposal.create' || matches(type)) {
      return maskTarget(type, payload, type === 'agent.proposal.create', seen, budget) as Record<string, unknown>;
    }
    return payload;
  }
  if (type === 'agent.proposal.create') {
    if (depth >= MAX_PROPOSAL_UNWRAP_DEPTH) {
      return maskTarget('', payload, true, seen, budget) as Record<string, unknown>;
    }
    const unwrapped = unwrapProposalCommand(type, payload, MAX_PROPOSAL_UNWRAP_DEPTH - depth);
    const failClosed = unwrapped.tooDeep || unwrapped.invalid || !unwrapped.targetType.trim();
    if (!failClosed && !matches(unwrapped.targetType)) return payload;
    if (seen.has(payload)) return '[Circular]' as unknown as Record<string, unknown>;
    seen.add(payload);
    try {
      const targetType = failClosed ? '' : unwrapped.targetType;
      const maskSiblingEntry = (k: string, item: unknown): Array<[string, unknown]> => {
        const wrapped = maskTarget(targetType, { [k]: item }, failClosed, seen, budget);
        if (isPlainObject(wrapped)) {
          return Object.prototype.hasOwnProperty.call(wrapped, k) ? [[k, wrapped[k]]] : [];
        }
        return [[k, wrapped]];
      };
      const out = Object.fromEntries(
        Object.entries(payload).flatMap(([k, item]): Array<[string, unknown]> => {
          if (k === 'command' && isPlainObject(item)) {
            const innerType = typeof item.type === 'string' ? item.type : '';
            const maskedInner = Object.fromEntries(
              Object.entries(item).flatMap(([ik, iv]): Array<[string, unknown]> => {
                if (ik === 'type' && typeof iv === 'string') return [[ik, iv]];
                if (ik === 'payload' && isPlainObject(iv)) {
                  if (innerType === 'agent.proposal.create') {
                    if (seen.has(iv)) return [[ik, '[Circular]']];
                    const nextMasked = failClosed
                      ? maskTarget('', iv, true, seen, budget)
                      : maskProposalAwareInput(innerType, iv, matches, maskTarget, depth + 1, seen, budget);
                    return [[ik, nextMasked]];
                  }
                  return [[ik, maskTarget(targetType, iv, failClosed, seen, budget)]];
                }
                return maskSiblingEntry(ik, iv);
              }),
            );
            return [[k, maskedInner]];
          }
          return maskSiblingEntry(k, item);
        }),
      );
      return budget.count > MAX_MASK_NODE_VISITS ? ('[RedactedObject]' as unknown as Record<string, unknown>) : out;
    } finally {
      seen.delete(payload);
    }
  }
  if (!matches(type)) return payload;
  return maskTarget(type, payload, false, seen, budget) as Record<string, unknown>;
}

export function maskQuotationCostInput(type: string, payload: Record<string, unknown>): Record<string, unknown> {
  return maskProposalAwareInput(
    type,
    payload,
    isQuotationCostCommand,
    (targetType, value, failClosed, seen, budget) => {
      const strict = failClosed || targetType === 'market.quotation.costing.save';
      const hiddenKeys = strict
        ? QUOTATION_COSTING_DROP_KEYS
        : targetType === 'market.marginFloor.set'
          ? QUOTATION_MARGIN_FLOOR_DROP_KEYS
          : QUOTATION_COST_DROP_KEYS_BASE;
      const useFullTextMask = strict
        || targetType === 'market.quotation.feedback.add'
        || targetType === 'market.marginFloor.set'
        || targetType === 'market.quotation.decide';
      const maskText = (text: string) => (useFullTextMask ? maskQuotationCostText(text) : maskExplicitQuotationCostText(text));
      return stripKeysAndMaskText(value, hiddenKeys, maskText, { preserveCommandType: true, keepEmptyHiddenValues: !strict, seen, budget });
    },
  );
}

export function maskQuotationProfitInput(type: string, payload: Record<string, unknown>): Record<string, unknown> {
  return maskProposalAwareInput(
    type,
    payload,
    isQuotationCostCommand,
    (targetType, value, failClosed, seen, budget) =>
      stripKeysAndMaskText(
        value,
        targetType === 'platform.pricingParams.set' || failClosed ? PRICING_PARAMS_PROFIT_DROP_KEYS : QUOTATION_PROFIT_DROP_KEYS,
        maskQuotationProfitText,
        {
          preserveCommandType: true,
          keepEmptyHiddenValues: !failClosed,
          seen,
          budget,
        },
      ),
  );
}

export function maskPricingFabricCostInput(type: string, payload: Record<string, unknown>): Record<string, unknown> {
  return maskProposalAwareInput(
    type,
    payload,
    targetType => targetType === 'platform.pricing.save',
    (_targetType, value, failClosed, seen, budget) =>
      stripKeysAndMaskText(value, PRICING_FABRIC_COST_DROP_KEYS, failClosed ? maskQuotationCostText : maskExplicitQuotationCostText, {
        preserveCommandType: true,
        keepEmptyHiddenValues: !failClosed,
        seen,
        budget,
      }),
  );
}

export function maskBomCostInput(type: string, payload: Record<string, unknown>): Record<string, unknown> {
  return maskProposalAwareInput(
    type,
    payload,
    isBomCostCommand,
    (_targetType, value, failClosed, seen, budget) =>
      stripKeysAndMaskText(value, BOM_COST_DROP_KEYS, failClosed ? maskQuotationCostText : maskExplicitQuotationCostText, {
        preserveCommandType: true,
        keepEmptyHiddenValues: !failClosed,
        seen,
        budget,
      }),
  );
}

function isProductCostImportPayload(targetType: string, targetPayload: unknown): boolean {
  if (targetType === 'market.product.save') return true;
  if (targetType !== 'market.import') return false;
  if (!isPlainObject(targetPayload)) return true;
  return typeof targetPayload.kind !== 'string' || targetPayload.kind === 'product';
}

export function maskProductCostInput(type: string, payload: Record<string, unknown>): Record<string, unknown> {
  const unwrapped = unwrapProposalCommand(type, payload);
  if (!unwrapped.tooDeep && !unwrapped.invalid && unwrapped.targetType === 'market.import') {
    if (!isProductCostImportPayload(unwrapped.targetType, unwrapped.targetPayload)) return payload;
  }
  return maskProposalAwareInput(
    type,
    payload,
    isProductCostCommand,
    (_targetType, value, failClosed, seen, budget) =>
      stripKeysAndMaskText(
        value,
        PRODUCT_COST_DROP_KEYS,
        text => (failClosed ? maskQuotationCostText(text) : maskExplicitQuotationCostText(text)),
        { preserveCommandType: true, keepEmptyHiddenValues: !failClosed, seen, budget },
      ),
  );
}

export function maskProductSourcePriceInput(type: string, payload: Record<string, unknown>): Record<string, unknown> {
  return maskProposalAwareInput(
    type,
    payload,
    isProductSourcePriceCommand,
    (_targetType, value, failClosed, seen, budget) =>
      stripKeysAndMaskText(value, PRODUCT_SOURCE_PRICE_DROP_KEYS, maskProcurementPriceText, {
        preserveCommandType: true,
        keepEmptyHiddenValues: !failClosed,
        seen,
        budget,
      }),
  );
}

export function maskFabricCostInput(
  type: string,
  payload: Record<string, unknown>,
  options?: { canSeeSupplierQuote?: boolean },
): Record<string, unknown> {
  return maskProposalAwareInput(
    type,
    payload,
    isFabricCostCommand,
    (targetType, value, failClosed, seen, budget) => {
      if (!failClosed && (targetType === 'platform.fabricCost.material.delete' || targetType === 'platform.fabricCost.standard.status')) {
        return value;
      }
      if (failClosed) {
        return stripKeysAndMaskText(value, FABRIC_COST_STRICT_DROP_KEYS, maskFabricCostText, {
          preserveCommandType: true,
          seen,
          budget,
        });
      }
      if (targetType === 'platform.fabricCost.material.save') {
        return stripKeysAndMaskText(value, FABRIC_COST_MATERIAL_DROP_KEYS, maskFabricCostText, {
          preserveCommandType: true,
          seen,
          budget,
        });
      }
      if (targetType === 'platform.fabricCost.standard.save') {
        return stripKeysAndMaskText(value, FABRIC_COST_STANDARD_DROP_KEYS, maskFabricCostText, {
          preserveCommandType: true,
          seen,
          budget,
          transformEntry: (key, item) => {
            if (key === 'seriesAddons' && Array.isArray(item)) {
              return {
                handled: true,
                value: item.map(a => (isPlainObject(a)
                  ? {
                      ...(typeof a.id === 'string' ? { id: a.id } : {}),
                      ...(typeof a.name === 'string' ? { name: maskFabricCostText(a.name) } : {}),
                    }
                  : stripKeysAndMaskText(a, FABRIC_COST_STRICT_DROP_KEYS, maskFabricCostText, { preserveCommandType: true, seen, budget }))),
              };
            }
            if (key === 'finishAddons' && Array.isArray(item)) {
              return {
                handled: true,
                value: item.map(a => (isPlainObject(a)
                  ? {
                      ...(typeof a.id === 'string' ? { id: a.id } : {}),
                      ...(typeof a.name === 'string' ? { name: maskFabricCostText(a.name) } : {}),
                      ...(a.requiresBackingMaterialPrice ? { requiresBackingMaterialPrice: true } : {}),
                    }
                  : stripKeysAndMaskText(a, FABRIC_COST_STRICT_DROP_KEYS, maskFabricCostText, { preserveCommandType: true, seen, budget }))),
              };
            }
            return { handled: false };
          },
        });
      }
      if (targetType === 'platform.fabricCost.snapshot.save') {
        const dropKeys = options?.canSeeSupplierQuote
          ? FABRIC_COST_SNAPSHOT_DROP_KEYS
          : new Set([...FABRIC_COST_SNAPSHOT_DROP_KEYS, 'supplierQuoteCny']);
        return stripKeysAndMaskText(value, dropKeys, maskFabricCostText, {
          preserveCommandType: true,
          seen,
          budget,
          transformEntry: (key, item) => {
            if (key === 'customSpecialAddons' && Array.isArray(item)) {
              return {
                handled: true,
                value: item.map(a => (isPlainObject(a)
                  ? { ...(typeof a.name === 'string' ? { name: maskFabricCostText(a.name) } : {}) }
                  : stripKeysAndMaskText(a, FABRIC_COST_STRICT_DROP_KEYS, maskFabricCostText, { preserveCommandType: true, seen, budget }))),
              };
            }
            return { handled: false };
          },
        });
      }
      return stripKeysAndMaskText(value, FABRIC_COST_STRICT_DROP_KEYS, maskFabricCostText, {
        preserveCommandType: true,
        seen,
        budget,
      });
    },
  );
}

export function maskSupplierBankInput(
  type: string,
  payload: Record<string, unknown>,
  includeCompanySettings = false,
  options?: { state?: MistState },
): Record<string, unknown> {
  const stateSupHints = options?.state ? collectSupplierBankMaskHints(options.state) : null;
  const companyHintsAll = options?.state ? collectCompanyBankMaskHints(options.state) : undefined;
  const companyHints = !includeCompanySettings ? companyHintsAll : undefined;
  const mergeHints = (base: { accountNos: string[]; swifts: string[] }) => {
    const combined = {
      accountNos: [...new Set([
        ...base.accountNos,
        ...(stateSupHints?.accountNos ?? []),
        ...(includeCompanySettings ? (companyHintsAll?.accountNos ?? []) : []),
      ])],
      swifts: [...new Set([
        ...base.swifts,
        ...(stateSupHints?.swifts ?? []),
        ...(includeCompanySettings ? (companyHintsAll?.swifts ?? []) : []),
      ])],
    };
    return includeCompanySettings ? combined : filterSupplierBankHintsForHuman(combined, companyHints);
  };
  if (typeof type !== 'string') {
    const hints = mergeHints(collectSupplierBankHints(payload));
    return maskSupplierBankPayload(payload, hints.accountNos, hints.swifts, undefined, { count: 0 }, companyHints) as Record<string, unknown>;
  }
  const unwrapped = unwrapProposalCommand(type, payload);
  const failClosed = unwrapped.tooDeep || unwrapped.invalid || !type.trim();
  const isBank = isSupplierBankOrPayableCommand(unwrapped.targetType)
    || (includeCompanySettings && unwrapped.targetType === 'settings.update');
  const COMPANY_PROFILE_BANK_KEYS = new Set(['bankAccount', 'bankName', 'swift', 'bankAddress']);
  const maskNonBankProseDeep = (
    root: Record<string, unknown>,
    redactString: (raw: string) => string,
    skipCompanyProfileBankKeys: boolean,
  ): Record<string, unknown> => {
    const budget: MaskVisitBudget = { count: 0 };
    const active = new WeakSet<object>();
    const walk = (node: unknown, depth: number, inCompanyProfile: boolean): unknown => {
      if (typeof node === 'string') return node ? redactString(node) : node;
      if (!node || typeof node !== 'object') return node;
      if (!Array.isArray(node) && !isPlainObject(node)) return redactNonPlainObject(node);
      if (++budget.count > MAX_MASK_NODE_VISITS) return '[RedactedObject]';
      if (active.has(node)) return '[Circular]';
      if (depth >= MAX_MASK_RECURSION_DEPTH) return '[RedactedObject]';
      active.add(node);
      try {
        if (Array.isArray(node)) {
          let changed = false;
          const mapped = node.map(item => {
            const nextItem = walk(item, depth + 1, false);
            if (nextItem !== item) changed = true;
            return nextItem;
          });
          return changed ? mapped : node;
        }
        let changed = false;
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node)) {
          if (k === 'type' && typeof v === 'string') {
            out[k] = v;
            continue;
          }
          if (skipCompanyProfileBankKeys && inCompanyProfile && COMPANY_PROFILE_BANK_KEYS.has(k)) {
            out[k] = v;
            continue;
          }
          const nextV = walk(v, depth + 1, k === 'companyProfile');
          if (nextV !== v) changed = true;
          out[k] = nextV;
        }
        return changed ? out : node;
      } finally {
        active.delete(node);
      }
    };
    const res = walk(root, 0, false);
    return isPlainObject(res) ? res : root;
  };
  if (!isBank && !(failClosed && (type === 'agent.proposal.create' || !type.trim()))) {
    if (!options?.state && !includeCompanySettings) return payload;
    const hints = mergeHints({ accountNos: [], swifts: [] });
    const redactProse = (raw: string) => {
      if (includeCompanySettings) {
        return maskLabeledBankAccounts(
          maskExplicitSwiftLabels(maskKnownBankHintsOnly(raw, hints.accountNos, hints.swifts)),
        );
      }
      return maskLabeledBankAccounts(
        maskExplicitSwiftLabels(
          maskKnownBankHintsOnly(raw, hints.accountNos, hints.swifts),
          companyHints?.swifts ?? [],
        ),
        companyHints?.accountNos ?? [],
      );
    };
    return maskNonBankProseDeep(payload, redactProse, !includeCompanySettings && unwrapped.targetType === 'settings.update');
  }
  const hints = mergeHints(collectSupplierBankHints(payload));
  return maskSupplierBankPayload(payload, hints.accountNos, hints.swifts, undefined, { count: 0 }, companyHints) as Record<string, unknown>;
}

export type SharedMailMaskContext = {
  personalAccountIds: ReadonlySet<string>;
  sharedAccountIds: ReadonlySet<string>;
  messageAccountById: ReadonlyMap<string, string>;
  draftAccountById: ReadonlyMap<string, string>;
};

function buildSharedMailMaskContext(state: MistState | undefined, actorId: string, isAgent = false): SharedMailMaskContext | undefined {
  const email = state?.email;
  if (!email) return undefined;
  const personalAccountIds = new Set<string>();
  const sharedAccountIds = new Set<string>();
  for (const acc of email.accounts || []) {
    if (!isAgent && acc.kind === 'personal' && acc.ownerId && acc.ownerId === actorId) personalAccountIds.add(acc.id);
    else sharedAccountIds.add(acc.id);
  }
  const messageAccountById = new Map<string, string>();
  for (const m of email.messages || []) {
    if (typeof m.id === 'string' && typeof m.accountId === 'string') messageAccountById.set(m.id, m.accountId);
  }
  const draftAccountById = new Map<string, string>();
  for (const d of email.drafts || []) {
    if (typeof d.id === 'string' && typeof d.accountId === 'string') draftAccountById.set(d.id, d.accountId);
  }
  return { personalAccountIds, sharedAccountIds, messageAccountById, draftAccountById };
}

function isTargetSharedEmail(targetType: string, targetPayload: Record<string, unknown> | undefined, ctx?: SharedMailMaskContext): boolean {
  if (targetType === 'email.template.save') return true;
  if (!ctx) return true; // fail-closed without mailbox ownership proof
  let accountId: string | undefined;
  if (targetType === 'email.draft.save' || targetType === 'email.server.send.begin') {
    const input = isPlainObject(targetPayload?.input) ? targetPayload.input : undefined;
    if (typeof input?.accountId === 'string' && input.accountId) accountId = input.accountId;
    else if (typeof targetPayload?.accountId === 'string' && targetPayload.accountId) accountId = targetPayload.accountId;
    else if (typeof targetPayload?.draftId === 'string') accountId = ctx.draftAccountById.get(targetPayload.draftId);
    else if (typeof targetPayload?.id === 'string') accountId = ctx.draftAccountById.get(targetPayload.id) ?? ctx.messageAccountById.get(targetPayload.id);
    else if (typeof targetPayload?.messageId === 'string') accountId = ctx.messageAccountById.get(targetPayload.messageId);
  } else {
    const msgId = typeof targetPayload?.id === 'string' ? targetPayload.id : (typeof targetPayload?.messageId === 'string' ? targetPayload.messageId : undefined);
    if (msgId) accountId = ctx.messageAccountById.get(msgId);
    else if (typeof targetPayload?.accountId === 'string' && targetPayload.accountId) accountId = targetPayload.accountId;
  }
  if (accountId && ctx.personalAccountIds.has(accountId)) return false;
  return true;
}

const EMAIL_PRESERVE_STRING_KEYS = new Set(['id', 'accountId', 'messageId', 'taskId', 'analysisId', 'replyToId', 'template', 'outcome', 'kind', 'entityId']);

export function maskSharedMailCostInput(
  type: string,
  payload: Record<string, unknown>,
  actor: TokenPayload,
  sharedMailCtx?: SharedMailMaskContext,
): Record<string, unknown> {
  if (!shouldMaskSharedMailForActor(actor)) return payload;
  const maskStructured = (text: string) => maskSharedMailStructuredForActor(text, actor);
  const maskProse = (text: string) => maskSharedMailProseForActor(text, actor);
  const unwrapped = unwrapProposalCommand(type, payload);
  if (!unwrapped.tooDeep && !unwrapped.invalid && isSharedEmailSensitiveCommand(unwrapped.targetType)) {
    if (!isTargetSharedEmail(unwrapped.targetType, unwrapped.targetPayload, sharedMailCtx)) return payload;
  }
  return maskProposalAwareInput(
    type,
    payload,
    isSharedEmailSensitiveCommand,
    (targetType, value, failClosed, seen, budget) => {
      const maskText = !failClosed && (targetType === 'email.draft.save' || targetType === 'email.followUp' || targetType === 'email.server.send.begin' || targetType === 'email.template.save') ? maskProse : maskStructured;
      return stripKeysAndMaskText(value, new Set(), maskText, {
        preserveCommandType: true,
        preserveKeys: EMAIL_PRESERVE_STRING_KEYS,
        seen,
        budget,
      });
    },
  );
}

/** 面向 Agent/MCP 读取的银行账号（末 4 位）与 SWIFT（****）统一脱敏，与 agentRead.ts 一致。 */
export function maskAgentBankValue(value: unknown, keyHint?: string, budget: MaskVisitBudget = { count: 0 }): unknown {
  const hints = collectSupplierBankHints(value);
  const maskFreeText = (text: string, label?: string): string => {
    const sensitiveLabel = Boolean(label && AGENT_BANK_SNAPSHOT_LABEL_RE.test(label));
    if (sensitiveLabel) {
      let out = maskSupplierPayeeSnapshot(text, { accountNo: hints.accountNos[0], swift: hints.swifts[0] });
      out = out.replace(AGENT_SWIFT_OR_BIC_REPLACE_RE, (_m, sPrefix, bPrefix) => `${sPrefix || bPrefix}****`);
      if (/SWIFT|\bBIC\b/i.test(label!) && !out.includes('****') && out.trim() && /^[A-Za-z0-9\s-]+$/.test(out.trim())) {
        return '****';
      }
      return out;
    }
    let out = text;
    if (COMMAND_OUTPUT_BANK_GATE_RE.test(out)) {
      out = out.replace(AGENT_SWIFT_OR_BIC_REPLACE_RE, (_m, sPrefix, bPrefix) => `${sPrefix || bPrefix}****`);
    }
    for (const sw of hints.swifts) {
      const trimmed = sw.trim();
      if (trimmed.length >= 6) {
        out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(trimmed)}(?![A-Za-z0-9])`, 'gi'), '****');
      }
    }
    for (const acc of hints.accountNos) {
      const compact = acc.replace(/[\s-]+/g, '');
      if (compact.length >= 6 && !/^\*+$/.test(compact) && !/^\*+[^*]{1,4}$/.test(compact)) {
        const flex = compact.split('').map(escapeRegExp).join('[\\s-]*');
        out = out.replace(new RegExp(`(?<![A-Za-z0-9*-])${flex}(?![A-Za-z0-9-])`, 'g'), maskSupplierAccountNo(compact));
      }
    }
    if (/(?:银行账号|收款账户|付款账户|IBAN|account\s*no)/i.test(out)) {
      out = maskAccountNumbersInText(out);
    }
    return out;
  };
  if (typeof value === 'string' && keyHint) {
    const norm = normalizeSupplierBankKey(keyHint);
    if (AGENT_BANK_ACCOUNT_KEYS.has(norm)) return maskSupplierAccountNo(value);
    if (SUPPLIER_BANK_DROP_KEYS.has(norm)) return value.trim() ? '****' : '';
    return maskFreeText(value, keyHint);
  }
  const activeDepth = new WeakMap<object, number>();
  const walk = (node: unknown, depth: number, keepCmdType: boolean): unknown => {
    if (typeof node === 'string') return maskFreeText(node);
    if (!node || typeof node !== 'object') return node;
    if (!Array.isArray(node) && !isPlainObject(node)) return redactNonPlainObject(node);
    if (++budget.count > MAX_MASK_NODE_VISITS) return '[RedactedObject]';
    if (activeDepth.has(node)) return '[Circular]';
    if (depth >= MAX_MASK_RECURSION_DEPTH) return '[RedactedObject]';
    activeDepth.set(node, depth);
    try {
      if (Array.isArray(node)) {
        return node.map(item => walk(item, depth + 1, false));
      }
      const isHistoricalBank = (node.state === 'replaced' || node.state === 'disabled') && ('accountNo' in node || 'swift' in node);
      if (typeof node.label === 'string' && typeof node.value === 'string' && Object.keys(node).length <= 3) {
        return { ...node, value: maskFreeText(node.value, node.label) };
      }
      const entries: Array<[string, unknown]> = [];
      for (const [k, item] of Object.entries(node)) {
        const norm = normalizeSupplierBankKey(k);
        if (SUPPLIER_BANK_DROP_KEYS.has(norm)) {
          if (isHistoricalBank) continue;
          if (typeof item === 'string') {
            entries.push([k, item.trim() ? '****' : '']);
          }
          continue;
        }
        if (AGENT_BANK_ACCOUNT_KEYS.has(norm) && (typeof item === 'string' || typeof item === 'number')) {
          const text = String(item);
          entries.push([k, isHistoricalBank ? (text.trim() ? '****' : '') : maskSupplierAccountNo(text)]);
          continue;
        }
        if (keepCmdType && k === 'type' && typeof item === 'string') {
          entries.push([k, item]);
          continue;
        }
        entries.push([k, walk(item, depth + 1, k === 'command')]);
      }
      return Object.fromEntries(entries);
    } finally {
      activeDepth.delete(node);
    }
  };
  const res = walk(value, 0, false);
  return budget.count > MAX_MASK_NODE_VISITS ? '[RedactedObject]' : res;
}

const SUPPLIER_PRIVACY_DROP_KEYS = new Set([
  'supplierId', 'supplierIds', 'supplier', 'supplierName', 'contact',
  'factory', 'factoryId', 'factories', 'vendor',
  'deliverToSupplierId', 'deliverToSupplier',
  'factoryChannel', 'factoryResponse', 'payee',
  'offerSupplierId', 'manufacturerName', 'manufacturerRelationId',
]);
const SUPPLIER_PRIVACY_RETURN_FACTORY_DROP_KEYS = new Set([...SUPPLIER_PRIVACY_DROP_KEYS, 'person']);
const isSupplierPrivacyCommand = (type?: string): boolean => Boolean(
  type && (
    type === 'fabric.confirm'
    || type === 'fabric.answer'
    || type === 'market.quotation.costing.save'
    || type.startsWith('rfq.')
    || type === 'sourcing.purchase.transfer'
    || type.startsWith('development.trimTask.')
    || type.startsWith('development.material.')
    || type === 'development.create'
    || type === 'development.submit'
    || type === 'development.update'
    || type === 'development.notice.generate'
    || type === 'development.stage.handover'
    || type === 'development.task.end'
    || type === 'development.task.reopen'
    || type === 'development.recordSample'
    || type === 'development.close'
    || type === 'development.revise'
    || type === 'development.draft.save'
    || type === 'development.saveDraft'
    || type === 'development.round.create'
    || type === 'development.incoming.receive'
    || type === 'development.incoming.dispatch'
    || type === 'development.incoming.return'
    || type === 'development.reference.dispatch'
    || type === 'development.reference.return'
    || type.startsWith('market.product.source.')
    || type === 'platform.claim.notify'
    || type === 'platform.claim.verify'
    || type.startsWith('platform.claim.recovery.')
    || type === 'fulfillment.claimInventory.repair.dispatch'
    || type === 'fulfillment.claimInventory.repair.return'
    || type === 'fulfillment.claimInventory.repair.record'
    || type === 'fulfillment.claimInventory.warehouse.save'
    || type.startsWith('fulfillment.procurement.')
    || type.startsWith('fulfillment.qc.')
    || type.startsWith('fulfillment.warehouse.')
    || type.startsWith('cost.expense.')
    || type.startsWith('payable.')
    || type.startsWith('market.supplier.')
    || type === 'market.relation.linkSupplier'
    || type === 'market.relation.linkCustomer'
    || type === 'market.relation.unlinkSupplier'
    || type === 'sample.move'
    || type === 'fulfillment.samples.move'
  ),
);
function maskSupplierPrivacyText(text: string): string {
  if (typeof text !== 'string' || !text) return text;
  return text
    .replace(/确认寻样答复：采用\s+[^\n]+/g, '确认寻样答复')
    .replace(/(询价\s+\S+\s+定标\s+)[^：\n]+/g, `$1${PROCUREMENT_PRICE_MASKED_TEXT}`)
    .replace(/(?:所选候选|候选)?供应商「[^」]+」/g, `供应商「${PROCUREMENT_PRICE_MASKED_TEXT}」`);
}
function maskSupplierPrivacyInput(
  type: string,
  payload: Record<string, unknown>,
  actor?: TokenPayload,
  state?: MistState,
): Record<string, unknown> {
  const hiddenSupplierNames = state && actor ? collectHiddenPartyNamesForActor(state, actor).supplierNames : [];
  const maskSupText = (s: string) => {
    const base = maskSupplierPrivacyText(s);
    return hiddenSupplierNames.length ? replaceKnownPartyNames(base, hiddenSupplierNames) : base;
  };
  let out = maskProposalAwareInput(
    type,
    payload,
    isSupplierPrivacyCommand,
    (targetType, value, failClosed, seen, budget) => {
      const valueObj = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
      const inputObj = valueObj?.input && typeof valueObj.input === 'object' && !Array.isArray(valueObj.input)
        ? (valueObj.input as Record<string, unknown>)
        : null;
      const isReturnFactoryMove = (targetType === 'sample.move' || targetType === 'fulfillment.samples.move')
        && Boolean(valueObj?.kind === 'returnFactory' || inputObj?.kind === 'returnFactory');
      const keys = isReturnFactoryMove ? SUPPLIER_PRIVACY_RETURN_FACTORY_DROP_KEYS : SUPPLIER_PRIVACY_DROP_KEYS;
      return stripKeysAndMaskText(value, keys, maskSupText, {
        preserveCommandType: true,
        keepEmptyHiddenValues: !failClosed,
        seen,
        budget,
      });
    },
  );
  if (hiddenSupplierNames.length > 0 && out === payload) {
    out = stripKeysAndMaskText(out, new Set(), maskSupText, {
      preserveCommandType: true,
    }) as Record<string, unknown>;
  }
  return out;
}

const CUSTOMER_PRIVACY_CORE_DROP_KEYS = new Set([
  'customer', 'customerId', 'customerName', 'consignee', 'payer',
  'customerEmail', 'customerPhone', 'customerAddress', 'buyerName', 'buyerEmail',
]);
const CUSTOMER_PRIVACY_DELIVERY_DROP_KEYS = new Set([
  ...CUSTOMER_PRIVACY_CORE_DROP_KEYS, 'recipient', 'address',
]);
const isCustomerPrivacyCommand = (type?: string) => Boolean(
  typeof type === 'string' && (
    type.startsWith('market.customer.')
    || type.startsWith('crm.')
    || type.startsWith('market.lead.')
    || type.startsWith('market.lookbook.')
    || type.startsWith('market.quotation.')
    || type.startsWith('order.')
    || type.startsWith('fulfillment.shipment.')
    || type.startsWith('fulfillment.shippingPlan.')
    || type.startsWith('fulfillment.shippingTerms.')
    || type.startsWith('fulfillment.sampleRequest.')
    || type.startsWith('sample.request.')
    || type.startsWith('invoice.')
    || type.startsWith('receipt.')
    || type.startsWith('finance.')
    || type.startsWith('platform.claim.')
    || type.startsWith('platform.credit.')
    || type.startsWith('development.')
    || type === 'market.relation.linkCustomer'
    || type.startsWith('market.contact.')
  ),
);
const isCustomerDeliveryPrivacyCommand = (type?: string) => Boolean(
  typeof type === 'string' && (
    type.startsWith('market.customer.')
    || type.startsWith('market.lead.')
    || type.startsWith('fulfillment.shipment.')
    || type.startsWith('fulfillment.sampleRequest.')
    || type.startsWith('sample.request.')
  ),
);
function maskCustomerPrivacyInput(
  type: string,
  payload: Record<string, unknown>,
  actor: TokenPayload,
  state?: MistState,
): Record<string, unknown> {
  const hiddenCustomerNames = state ? collectHiddenPartyNamesForActor(state, actor).customerNames : [];
  const maskCustText = (s: string) => (hiddenCustomerNames.length ? replaceKnownPartyNames(s, hiddenCustomerNames) : s);
  let out = maskProposalAwareInput(
    type,
    payload,
    isCustomerPrivacyCommand,
    (targetType, value, failClosed, seen, budget) => {
      const keys = (failClosed || isCustomerDeliveryPrivacyCommand(targetType))
        ? CUSTOMER_PRIVACY_DELIVERY_DROP_KEYS
        : CUSTOMER_PRIVACY_CORE_DROP_KEYS;
      return stripKeysAndMaskText(value, keys, maskCustText, {
        preserveCommandType: true,
        keepEmptyHiddenValues: !failClosed,
        seen,
        budget,
      });
    },
  );
  if (hiddenCustomerNames.length > 0 && out === payload) {
    out = stripKeysAndMaskText(out, new Set(), maskCustText, {
      preserveCommandType: true,
    }) as Record<string, unknown>;
  }
  return out;
}

/** 统一敏感命令输入掩码入口：覆盖计税依据、采购单价、内部供料加成、报价成本、产品成本/来源价、面料核价、客户/供应商隐私、银行账户与共享邮箱。 */
export function maskSensitiveCommandInput(
  actor: TokenPayload,
  type: string,
  payload: Record<string, unknown>,
  options?: { state?: MistState; sharedMailCtx?: SharedMailMaskContext },
): Record<string, unknown> {
  let out = payload;
  if (!hasScope(actor, 'sensitive:tax_base' as PermissionScope)) out = maskTaxBaseInput(type, out);
  if (!canReadProcurementPrice(actor)) out = maskProcurementPriceInput(type, out);
  if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) {
    out = maskInternalSupplyMarkupInput(type, out);
    out = maskQuotationProfitInput(type, out);
  }
  if (!canReadQuotationCost(actor)) out = maskQuotationCostInput(type, out);
  if (!canReadProductCost(actor)) out = maskProductCostInput(type, out);
  if (!canReadProductSourcePrice(actor)) out = maskProductSourcePriceInput(type, out);
  if (!canReadBomCost(actor)) out = maskBomCostInput(type, out);
  if (!canReadFabricCost(actor)) {
    out = maskFabricCostInput(type, out, { canSeeSupplierQuote: hasScope(actor, 'suppliers:read') });
    out = maskPricingFabricCostInput(type, out);
  }
  if (!hasScope(actor, 'relations:read')) {
    out = maskCustomerPrivacyInput(type, out, actor, options?.state);
  }
  if (!hasScope(actor, 'suppliers:read')) {
    out = maskSupplierPrivacyInput(type, out, actor, options?.state);
  }
  const isAgent = isAgentPrincipalLike(actor);
  if (!canReadSupplierBank(actor) || isAgent) out = maskSupplierBankInput(type, out, isAgent, { state: options?.state });
  if (shouldMaskSharedMailForActor(actor)) {
    const ctx = options?.sharedMailCtx ?? buildSharedMailMaskContext(options?.state, actor.userId, isAgent);
    out = maskSharedMailCostInput(type, out, actor, ctx);
  }
  return out;
}

/** 统一命令输出/预演事件/报错文本脱敏入口，按 actor 缺失权限依次掩码计税依据、采购单价、报价成本、内部加成率、往来方隐私与银行账户。 */
export function maskCommandOutputText(
  actor: TokenPayload,
  commandType: string | undefined,
  text: string,
  options?: { state?: MistState },
): string {
  if (typeof text !== 'string' || !text || UUID_EXACT_RE.test(text)) return text;
  let out = text;
  const isAgent = isAgentPrincipalLike(actor);
  if (!hasScope(actor, 'sensitive:tax_base' as PermissionScope)) {
    if (isTaxBaseCommand(commandType)) out = maskTaxBaseText(out);
    else if (commandType?.startsWith('payable.bill.')) out = maskBillTaxBaseText(out);
    else if (!commandType || commandType === 'agent.proposal.create') out = maskExplicitTaxBaseText(maskBillTaxBaseText(out));
  }
  if (!canReadProcurementPrice(actor)) {
    if (
      isProcurementPriceCommand(commandType)
      || commandType?.startsWith('fulfillment.inventory.')
      || commandType?.startsWith('fulfillment.stock.')
      || commandType?.startsWith('market.product.source.')
      || commandType === 'agent.proposal.create'
    ) {
      out = maskProcurementPriceText(out);
    } else {
      out = maskExplicitProcurementPriceText(out);
    }
  }
  if (!canReadQuotationCost(actor)) {
    out = maskExplicitQuotationCostText(out);
  }
  if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) {
    out = maskInternalSupplyMarkupText(out);
    if (isQuotationCostCommand(commandType) || commandType === 'agent.proposal.create' || !commandType) {
      out = maskQuotationProfitText(out);
    }
    if (commandType?.startsWith('platform.pricing') || commandType === 'market.marginFloor.set') {
      out = maskPricingStrategyProse(out);
    } else if (commandType === 'agent.proposal.create' || !commandType) {
      out = maskExplicitPricingStrategyProse(out);
    }
  }
  if (!canReadFabricCost(actor)) {
    if (isFabricCostCommand(commandType)) {
      out = maskPricingStrategyProse(maskFabricCostStandardText(maskFabricCostText(out), '[保密标准已隐藏]'));
    } else if (commandType === 'agent.proposal.create') {
      out = maskExplicitPricingStrategyProse(maskFabricCostStandardText(maskFabricCostText(out), '[保密标准已隐藏]'));
    } else if (!commandType) {
      out = maskExplicitPricingStrategyProse(maskExplicitFabricCostText(out));
    }
  }
  if (!hasScope(actor, 'suppliers:read')) {
    if (isSupplierPrivacyCommand(commandType) || commandType === 'agent.proposal.create' || !commandType) {
      out = maskSupplierPrivacyText(out);
    }
  }
  if (options?.state && (!hasScope(actor, 'relations:read') || !hasScope(actor, 'suppliers:read'))) {
    const hiddenParties = collectHiddenPartyNamesForActor(options.state, actor);
    const hiddenNames = [
      ...(!hasScope(actor, 'relations:read') ? hiddenParties.customerNames : []),
      ...(!hasScope(actor, 'suppliers:read') ? hiddenParties.supplierNames : []),
    ];
    if (hiddenNames.length) out = replaceKnownPartyNames(out, hiddenNames);
  }
  if (!canReadSupplierBank(actor) || isAgent) {
    if (
      isSupplierBankOrPayableCommand(commandType)
      || (isAgent && commandType === 'settings.update')
      || !commandType
      || commandType === 'agent.proposal.create'
      || COMMAND_OUTPUT_BANK_GATE_RE.test(out)
    ) {
      if (isAgent) {
        if (options?.state) {
          const supHints = collectSupplierBankMaskHints(options.state);
          const coHints = collectCompanyBankMaskHints(options.state);
          out = maskSupplierBankTextWithHints(
            out,
            [...supHints.accountNos, ...coHints.accountNos],
            [...supHints.swifts, ...coHints.swifts],
          );
        }
        out = maskSupplierBankSummary(out);
      } else if (options?.state) {
        const coHints = collectCompanyBankMaskHints(options.state);
        const supHints = filterSupplierBankHintsForHuman(collectSupplierBankMaskHints(options.state), coHints);
        if (supHints.accountNos.length || supHints.swifts.length) {
          out = maskKnownBankHintsOnly(out, supHints.accountNos, supHints.swifts);
        }
        const labeledStep = maskLabeledBankAccounts(maskExplicitSwiftLabels(out, coHints.swifts), coHints.accountNos);
        out = isSupplierBankOrPayableCommand(commandType)
          ? maskAccountNumbersPreserving(labeledStep, coHints.accountNos)
          : labeledStep;
      } else if (isSupplierBankOrPayableCommand(commandType)) {
        out = maskSupplierBankSummary(out);
      } else {
        out = maskLabeledBankAccounts(maskExplicitSwiftLabels(out));
      }
    }
  }
  if ((isSharedEmailSensitiveCommand(commandType) || commandType === 'agent.proposal.create' || !commandType) && shouldMaskSharedMailForActor(actor)) {
    out = maskSharedMailProseForActor(out, actor, { skipGenericBankNumberMask: !isAgent });
  }
  return out;
}

function maskAdditionalSensitiveProposals(next: MistState, actor: TokenPayload, sourceState: MistState) {
  if (!next.agentProposals?.length) return;
  const needQuoteCost = !canReadQuotationCost(actor);
  const needQuoteProfit = !hasScope(actor, 'sensitive:profit' as PermissionScope);
  const needProductCost = !canReadProductCost(actor);
  const needProductSource = !canReadProductSourcePrice(actor);
  const needBomCost = !canReadBomCost(actor);
  const needFabricCost = !canReadFabricCost(actor);
  const needSupplierPrivacy = !hasScope(actor, 'suppliers:read');
  const needCustomerPrivacy = !hasScope(actor, 'relations:read');
  const needSharedMail = shouldMaskSharedMailForActor(actor);
  if (!needQuoteCost && !needQuoteProfit && !needProductCost && !needProductSource && !needBomCost && !needFabricCost && !needSupplierPrivacy && !needCustomerPrivacy && !needSharedMail) return;
  const isAgentActor = isAgentPrincipalLike(actor);
  const sharedMailCtx = needSharedMail ? buildSharedMailMaskContext(sourceState, actor.userId, isAgentActor) : undefined;
  const canSeeSupplierQuote = hasScope(actor, 'suppliers:read');
  const partyNames = (needSupplierPrivacy || needCustomerPrivacy) ? collectHiddenPartyNamesForActor(sourceState, actor) : null;
  const hiddenSupplierNames = needSupplierPrivacy ? (partyNames?.supplierNames ?? []) : [];
  const hiddenCustomerNames = needCustomerPrivacy ? (partyNames?.customerNames ?? []) : [];

  let changed = false;
  const projected = next.agentProposals.map(p => {
    if (p.command === undefined) return p;
    if (!isPlainObject(p.command)) {
      changed = true;
      const safeSummary = maskProposalSummary(
        p.summary,
        text => maskQuotationCostText(text),
        item => stripKeysAndMaskText(item, QUOTATION_COSTING_DROP_KEYS, maskQuotationCostText),
      ) as typeof p.summary;
      return { ...p, summary: safeSummary, command: { type: '', payload: {} } };
    }
    const rawType = p.command.type;
    const cmdType = typeof rawType === 'string' ? rawType : '';
    const rawPayload = p.command.payload;
    const unwrapped = unwrapProposalCommand(rawType, rawPayload);
    const isInvalidType = typeof rawType !== 'string' || !rawType.trim();
    const isProposalWrapper = cmdType === 'agent.proposal.create';
    const failClosed = unwrapped.tooDeep || unwrapped.invalid || isInvalidType;
    const targetType = unwrapped.targetType;

    const hitQuote = needQuoteCost && (isQuotationCostCommand(targetType) || (failClosed && (isProposalWrapper || isInvalidType)));
    const hitQuoteProfit = needQuoteProfit && (isQuotationCostCommand(targetType) || (failClosed && (isProposalWrapper || isInvalidType)));
    const hitProdCost = needProductCost && (isProductCostImportPayload(targetType, unwrapped.targetPayload) || (failClosed && (isProposalWrapper || isInvalidType)));
    const hitProdSrc = needProductSource && (isProductSourcePriceCommand(targetType) || (failClosed && (isProposalWrapper || isInvalidType)));
    const hitBom = needBomCost && (isBomCostCommand(targetType) || (failClosed && (isProposalWrapper || isInvalidType)));
    const hitFabric = needFabricCost && (isFabricCostCommand(targetType) || (failClosed && (isProposalWrapper || isInvalidType)));
    const hitPricingFabric = needFabricCost && (targetType === 'platform.pricing.save' || (failClosed && (isProposalWrapper || isInvalidType)));
    const hitSupplier = needSupplierPrivacy && (isSupplierPrivacyCommand(targetType) || (failClosed && (isProposalWrapper || isInvalidType)) || hiddenSupplierNames.length > 0);
    const hitCustomer = needCustomerPrivacy && (isCustomerPrivacyCommand(targetType) || (failClosed && (isProposalWrapper || isInvalidType)) || hiddenCustomerNames.length > 0);
    const hitSharedMail = needSharedMail && (
      (failClosed && (isProposalWrapper || isInvalidType))
      || (isSharedEmailSensitiveCommand(targetType) && isTargetSharedEmail(targetType, unwrapped.targetPayload, sharedMailCtx))
    );

    if (!hitQuote && !hitQuoteProfit && !hitProdCost && !hitProdSrc && !hitBom && !hitFabric && !hitPricingFabric && !hitSupplier && !hitCustomer && !hitSharedMail) return p;

    let maskedPayload: unknown = isPlainObject(rawPayload) ? rawPayload : {};
    let safeSummary = p.summary;

    const applySummaryMask = (maskText: (s: string) => string, maskOther: (v: unknown) => unknown) => {
      safeSummary = maskProposalSummary(safeSummary, maskText, maskOther) as typeof p.summary;
    };

    if (hitQuote) {
      const useFullText = failClosed
        || targetType === 'market.quotation.costing.save'
        || targetType === 'market.quotation.feedback.add'
        || targetType === 'market.marginFloor.set'
        || targetType === 'market.quotation.decide';
      const fn = useFullText ? maskQuotationCostText : maskExplicitQuotationCostText;
      applySummaryMask(fn, item => stripKeysAndMaskText(item, QUOTATION_COSTING_DROP_KEYS, fn));
      if (isPlainObject(maskedPayload)) maskedPayload = maskQuotationCostInput(cmdType, maskedPayload);
    }
    if (hitQuoteProfit) {
      const profitKeys = targetType === 'platform.pricingParams.set' || failClosed ? PRICING_PARAMS_PROFIT_DROP_KEYS : QUOTATION_PROFIT_DROP_KEYS;
      applySummaryMask(maskQuotationProfitText, item => stripKeysAndMaskText(item, profitKeys, maskQuotationProfitText));
      if (isPlainObject(maskedPayload)) maskedPayload = maskQuotationProfitInput(cmdType, maskedPayload);
    }
    if (hitProdCost) {
      const fn = failClosed ? maskQuotationCostText : maskExplicitQuotationCostText;
      applySummaryMask(fn, item => stripKeysAndMaskText(item, PRODUCT_COST_DROP_KEYS, fn));
      if (isPlainObject(maskedPayload)) maskedPayload = maskProductCostInput(cmdType, maskedPayload);
    }
    if (hitProdSrc) {
      applySummaryMask(maskProcurementPriceText, item => stripKeysAndMaskText(item, PRODUCT_SOURCE_PRICE_DROP_KEYS, maskProcurementPriceText));
      if (isPlainObject(maskedPayload)) maskedPayload = maskProductSourcePriceInput(cmdType, maskedPayload);
    }
    if (hitBom) {
      const fn = failClosed ? maskQuotationCostText : maskExplicitQuotationCostText;
      applySummaryMask(fn, item => stripKeysAndMaskText(item, BOM_COST_DROP_KEYS, fn));
      if (isPlainObject(maskedPayload)) maskedPayload = maskBomCostInput(cmdType, maskedPayload);
    }
    if (hitFabric) {
      applySummaryMask(maskFabricCostText, item => stripKeysAndMaskText(item, FABRIC_COST_STRICT_DROP_KEYS, maskFabricCostText));
      if (isPlainObject(maskedPayload)) maskedPayload = maskFabricCostInput(cmdType, maskedPayload, { canSeeSupplierQuote });
    }
    if (hitPricingFabric) {
      const fn = failClosed ? maskQuotationCostText : maskExplicitQuotationCostText;
      applySummaryMask(fn, item => stripKeysAndMaskText(item, PRICING_FABRIC_COST_DROP_KEYS, fn));
      if (isPlainObject(maskedPayload)) maskedPayload = maskPricingFabricCostInput(cmdType, maskedPayload);
    }
    if (hitSupplier) {
      const supTextFn = (s: string) => {
        const base = maskSupplierPrivacyText(s);
        return hiddenSupplierNames.length ? replaceKnownPartyNames(base, hiddenSupplierNames) : base;
      };
      applySummaryMask(supTextFn, item => stripKeysAndMaskText(item, SUPPLIER_PRIVACY_DROP_KEYS, supTextFn));
      if (isPlainObject(maskedPayload)) maskedPayload = maskSupplierPrivacyInput(cmdType, maskedPayload, actor, sourceState);
    }
    if (hitCustomer) {
      const custTextFn = (s: string) => (hiddenCustomerNames.length ? replaceKnownPartyNames(s, hiddenCustomerNames) : s);
      const custDropKeys = (failClosed || isCustomerDeliveryPrivacyCommand(targetType))
        ? CUSTOMER_PRIVACY_DELIVERY_DROP_KEYS
        : CUSTOMER_PRIVACY_CORE_DROP_KEYS;
      applySummaryMask(custTextFn, item => stripKeysAndMaskText(item, custDropKeys, custTextFn));
      if (isPlainObject(maskedPayload)) maskedPayload = maskCustomerPrivacyInput(cmdType, maskedPayload, actor, sourceState);
    }
    if (hitSharedMail) {
      const fn = (!failClosed && (targetType === 'email.draft.save' || targetType === 'email.followUp' || targetType === 'email.server.send.begin'))
        ? (text: string) => maskSharedMailProseForActor(text, actor)
        : (text: string) => maskSharedMailStructuredForActor(text, actor);
      applySummaryMask(fn, item => stripKeysAndMaskText(item, new Set(), fn, { preserveKeys: EMAIL_PRESERVE_STRING_KEYS }));
      if (isPlainObject(maskedPayload)) maskedPayload = maskSharedMailCostInput(cmdType, maskedPayload, actor, sharedMailCtx);
    }

    changed = true;
    return {
      ...p,
      summary: safeSummary,
      command: {
        type: cmdType,
        payload: isPlainObject(maskedPayload) ? maskedPayload : {},
      },
    };
  });
  if (changed) next.agentProposals = projected;
}
/** 命令输入里属于计税依据的字段：专票税额、税率；退税核准额与到账勾稽额。 */
const TAX_INPUT_KEYS = new Set(['taxAmount', 'taxRate']);
const MAX_TAX_BASE_UNWRAP_DEPTH = MAX_PROPOSAL_UNWRAP_DEPTH;
type TaxBaseMaskMode = 'rebate' | 'rebate-claim' | 'bill' | 'tax-keys' | 'strict';
function resolveTaxBaseMaskMode(type: string): TaxBaseMaskMode {
  if (type.startsWith('rebate.claim.')) return 'rebate-claim';
  if (isTaxBaseCommand(type)) return 'rebate';
  if (type.startsWith('payable.bill.')) return 'bill';
  return 'tax-keys';
}
function stripTaxBaseValue(value: unknown, mode: TaxBaseMaskMode, key?: string, seen?: WeakSet<object>, budget: MaskVisitBudget = { count: 0 }): unknown {
  const activeDepth = new WeakMap<object, number>();
  const memo = new WeakMap<object, unknown>();
  const maskStr = (text: string, k?: string) => {
    if (mode === 'strict') return maskTaxBaseText(maskBillTaxBaseText(text));
    if (mode === 'rebate' || mode === 'rebate-claim') return maskTaxBaseText(text);
    if (mode === 'bill' && k !== 'invoiceNo') return maskBillTaxBaseText(text);
    return text;
  };
  const dropAmount = mode === 'rebate-claim' || mode === 'strict';
  const walk = (node: unknown, depth: number, k?: string): { value: unknown; minBackEdge: number; hitLimit: boolean } => {
    if (typeof node === 'string') return { value: maskStr(node, k), minBackEdge: Infinity, hitLimit: false };
    if (!node || typeof node !== 'object') return { value: node, minBackEdge: Infinity, hitLimit: false };
    if (!Array.isArray(node) && !isPlainObject(node)) return { value: redactNonPlainObject(node), minBackEdge: Infinity, hitLimit: false };
    if (++budget.count > MAX_MASK_NODE_VISITS) return { value: '[RedactedObject]', minBackEdge: Infinity, hitLimit: true };
    if (seen?.has(node)) return { value: '[Circular]', minBackEdge: -1, hitLimit: false };
    const existingDepth = activeDepth.get(node);
    if (existingDepth !== undefined) return { value: '[Circular]', minBackEdge: existingDepth, hitLimit: false };
    if (depth >= MAX_MASK_RECURSION_DEPTH) return { value: '[RedactedObject]', minBackEdge: Infinity, hitLimit: true };
    if (memo.has(node)) return { value: memo.get(node), minBackEdge: Infinity, hitLimit: false };
    activeDepth.set(node, depth);
    let minBackEdge = Infinity;
    let hitLimit = false;
    try {
      let out: unknown;
      if (Array.isArray(node)) {
        out = node.map(item => {
          const child = walk(item, depth + 1, undefined);
          if (child.minBackEdge < minBackEdge) minBackEdge = child.minBackEdge;
          if (child.hitLimit) hitLimit = true;
          return child.value;
        });
      } else {
        const entries: Array<[string, unknown]> = [];
        for (const [ek, item] of Object.entries(node)) {
          if (TAX_INPUT_KEYS.has(ek) || (dropAmount && (ek === 'amount' || ek === 'receiptId'))) continue;
          const child = walk(item, depth + 1, ek);
          if (child.minBackEdge < minBackEdge) minBackEdge = child.minBackEdge;
          if (child.hitLimit) hitLimit = true;
          entries.push([ek, child.value]);
        }
        out = Object.fromEntries(entries);
      }
      if (minBackEdge >= depth && !hitLimit) memo.set(node, out);
      return { value: out, minBackEdge, hitLimit };
    } finally {
      activeDepth.delete(node);
    }
  };
  const res = walk(value, 0, key);
  return budget.count > MAX_MASK_NODE_VISITS ? '[RedactedObject]' : res.value;
}
function unwrapProposalTaxBaseMode(payload: Record<string, unknown>, depth: number): TaxBaseMaskMode {
  const unwrapped = unwrapProposalCommand('agent.proposal.create', payload, MAX_TAX_BASE_UNWRAP_DEPTH - depth);
  if (unwrapped.tooDeep || unwrapped.invalid) return 'strict';
  return resolveTaxBaseMaskMode(unwrapped.targetType);
}
export function maskTaxBaseInput(type: string, payload: Record<string, unknown>, depth = 0, seen: WeakSet<object> = new WeakSet(), budget: MaskVisitBudget = { count: 0 }): Record<string, unknown> {
  if (typeof type !== 'string') {
    return stripTaxBaseValue(payload, 'strict', undefined, seen, budget) as Record<string, unknown>;
  }
  if (!isPlainObject(payload)) {
    return stripTaxBaseValue(payload, type === 'agent.proposal.create' ? 'strict' : resolveTaxBaseMaskMode(type), undefined, seen, budget) as Record<string, unknown>;
  }
  if (type === 'agent.proposal.create') {
    if (depth >= MAX_TAX_BASE_UNWRAP_DEPTH) return stripTaxBaseValue(payload, 'strict', undefined, seen, budget) as Record<string, unknown>;
    if (seen.has(payload)) return '[Circular]' as unknown as Record<string, unknown>;
    const outerMode = unwrapProposalTaxBaseMode(payload, depth);
    const dropOuterAmount = outerMode === 'rebate-claim' || outerMode === 'strict';
    seen.add(payload);
    try {
      const out = Object.fromEntries(
        Object.entries(payload).flatMap(([k, item]): Array<[string, unknown]> => {
          if (k === 'command' && isPlainObject(item)) {
            const innerType = typeof item.type === 'string' ? item.type : '';
            const maskedInner = Object.fromEntries(
              Object.entries(item).flatMap(([ik, iv]): Array<[string, unknown]> => {
                if (ik === 'type' && typeof iv === 'string') return [[ik, iv]];
                if (ik === 'payload' && isPlainObject(iv)) {
                  if (innerType === 'agent.proposal.create' && seen.has(iv)) return [[ik, '[Circular]']];
                  return [[ik, outerMode === 'strict' ? stripTaxBaseValue(iv, 'strict', undefined, seen, budget) : maskTaxBaseInput(innerType, iv, depth + 1, seen, budget)]];
                }
                if (TAX_INPUT_KEYS.has(ik) || (dropOuterAmount && (ik === 'amount' || ik === 'receiptId'))) return [];
                return [[ik, stripTaxBaseValue(iv, outerMode, ik, seen, budget)]];
              }),
            );
            return [[k, maskedInner]];
          }
          if (TAX_INPUT_KEYS.has(k) || (dropOuterAmount && (k === 'amount' || k === 'receiptId'))) return [];
          return [[k, stripTaxBaseValue(item, outerMode, undefined, seen, budget)]];
        }),
      );
      return budget.count > MAX_MASK_NODE_VISITS ? '[RedactedObject]' as unknown as Record<string, unknown> : out;
    } finally {
      seen.delete(payload);
    }
  }
  return stripTaxBaseValue(payload, resolveTaxBaseMaskMode(type), undefined, seen, budget) as Record<string, unknown>;
}
/** 被退税到账勾稽占用的到账流水：金额即国库退税到账额。 */
export function rebateReceiptIds(state: MistState): Set<string> {
  return new Set((state.exportRebate?.claims || []).flatMap(claim => (claim.receipts || []).filter(r => !r.reversed).map(r => r.receiptId)));
}
/**
 * 掩码退税计税依据（sensitive:tax_base）。只改投影副本，不动原状态。
 * - 供应商票据：保留价税合计（付款需要），税额置 0、税率清空，避免用价税合计 × 税率还原税额；
 * - 退税申报：计税金额、应退、核准、到账勾稽金额与明细置 0；
 * - 退税事件文字中的金额替换为“已隐藏”（覆盖已入库的历史事件）；
 * - 被退税勾稽占用的银行到账流水整笔不下发（其金额就是退税到账额）。
 */
export function maskTaxBase(next: MistState) {
  if (next.payables?.bills?.length) next.payables = { ...next.payables, bills: next.payables.bills.map(b => {
    const taxDocument = b.invoiceType === 'vat-special' || hasTaxAmount(b.taxAmount) || billHasHistoricalVatSpecial(b);
    return { ...b, taxAmount: 0, taxRate: '', taxMasked: true,
      // 财务票据自由备注及税务核对原因不能直接恢复被隐藏的税额；业务条款仍在来源合同/结算中。
      ...(taxDocument ? { note: '', ...(b.voided ? { voided: { ...b.voided, reason: '' } } : {}),
        ...(b.invoiceTypeHistory ? { invoiceTypeHistory: b.invoiceTypeHistory.map(entry => ({ ...entry, reason: '' })) } : {}) } : {}) };
  }) };
  const rebate = next.exportRebate;
  const refundReceipts = rebateReceiptIds(next);
  if (rebate?.claims?.length) next.exportRebate = { ...rebate, claims: rebate.claims.map(({ billAllocations: _billAllocations, ...c }) => ({ ...c, taxable: 0, expected: 0, taxMasked: true, note: '',
    ...(c.approved ? { approved: { ...c.approved, amount: 0, reason: '' } } : {}),
    ...(c.withdrawn ? { withdrawn: { ...c.withdrawn, reason: '' } } : {}),
    ...(c.settled ? { settled: { ...c.settled, reason: '' } } : {}),
    // 去掉到账流水 id：否则可凭 id 经资金归属等命令的提示拿到到账金额；勾稽编号与日期保留。
    receipts: (c.receipts || []).map(({ receiptId: _receipt, ...r }) => ({ ...r, receiptId: '', amount: 0, ...(r.reversed ? { reversed: { ...r.reversed, reason: '' } } : {}) })),
    lines: (c.lines || []).map(({ parts: _parts, inputTaxCap: _cap, excluded: _excluded, taxLimited: _limited, billTotalTaxable: _billTotal, ...l }) => ({ ...l, taxable: 0, rebate: 0 })) })) };
  if (next.events?.some(e => e.entityType === 'rebate' || e.entityType === 'payable')) {
    next.events = next.events.map(e => {
      if (e.entityType === 'rebate') return { ...e, text: maskTaxBaseText(e.text) };
      if (e.entityType === 'payable') {
        const stripped = e.text.startsWith('核对票种：') ? e.text.replace(/\s*·\s*[\s\S]*$/, '') : e.text;
        return { ...e, text: maskBillTaxBaseText(stripped) };
      }
      return e;
    });
  }
  if (next.notifications?.length) {
    next.notifications = next.notifications.map(n => {
      const view = (n.target as { view?: string } | undefined)?.view || '';
      const isTaxView = view === 'payment-vouchers' || view === 'payables' || view === 'customs' || view === 'rebates';
      const titleMasked = maskExplicitTaxBaseText(n.title);
      const detailMasked = typeof n.detail === 'string' ? maskExplicitTaxBaseText(n.detail) : n.detail;
      if (!isTaxView && titleMasked === n.title && detailMasked === n.detail) return n;
      return {
        ...n,
        title: titleMasked,
        ...(typeof detailMasked === 'string' ? { detail: detailMasked } : {}),
      };
    });
  }
  // Agent 提议待执行命令参数均须剥离计税依据字段（taxAmount/taxRate）；退税提议说明与文本同步脱敏；应付票据提议说明按最小破坏原则脱敏税额/税率/未税口径（只改投影副本，不动原状态）。
  if (next.agentProposals?.length) next.agentProposals = next.agentProposals.map(p => {
    const cmd = isPlainObject(p.command) ? p.command : undefined;
    const rawType = cmd?.type;
    const cmdType = typeof rawType === 'string' ? rawType : '';
    const rawPayload = cmd?.payload;
    const hasPayload = isPlainObject(rawPayload);
    const malformedCommand = p.command !== undefined && !cmd;
    const isMissingOrInvalidType = typeof rawType !== 'string' || !rawType.trim();
    const unwrapped = cmd
      ? unwrapProposalCommand(rawType, rawPayload)
      : { targetType: '', tooDeep: false, invalid: malformedCommand };
    const mode: TaxBaseMaskMode = (unwrapped.tooDeep || unwrapped.invalid || isMissingOrInvalidType)
      ? 'strict'
      : resolveTaxBaseMaskMode(unwrapped.targetType);
    const maskSummary = mode !== 'tax-keys';
    const safeSummary = maskSummary
      ? maskProposalSummary(
        p.summary,
        text => stripTaxBaseValue(text, mode) as string,
        item => stripTaxBaseValue(item, mode),
      ) as typeof p.summary
      : p.summary;
    const maskedPayload = cmd && hasPayload
      ? (mode === 'strict' ? stripTaxBaseValue(rawPayload, 'strict') : maskTaxBaseInput(cmdType, rawPayload))
      : {};
    return {
      ...p,
      ...(maskSummary ? { summary: safeSummary } : {}),
      ...(cmd ? {
        command: {
          type: cmdType,
          payload: isPlainObject(maskedPayload) ? maskedPayload : {},
        },
      } : (malformedCommand ? { command: { type: '', payload: {} } } : {})),
    };
  });
  if (refundReceipts.size) {
    if (next.receipts?.some(r => refundReceipts.has(r.id))) next.receipts = next.receipts.filter(r => !refundReceipts.has(r.id));
    if (next.partialReceipts?.some(r => refundReceipts.has(r.id))) next.partialReceipts = next.partialReceipts.filter(r => !refundReceipts.has(r.id));
  }
}
export const memberIds = (state: MistState): string[] => Array.isArray(state.memberIds) ? state.memberIds.filter((id: unknown) => typeof id === 'string') : [];
export const members = (state: MistState): MistMemberRecord[] => Array.isArray(state.members) ? state.members : [];
export const isOwner = (row: { ownerId: string }, actor: TokenPayload) => row.ownerId === actor.userId;
export const isMember = (row: { state: MistState }, actor: TokenPayload) => memberIds(row.state).includes(actor.userId);
export function hiddenSections(actor: TokenPayload) { return MIST_READ_SECTIONS.filter(section => section.permissions.some(scope => !hasScope(actor, scope))); }
/** 无权限点命令仅限个人提醒、本人授权清理及当前直管审批人提级；命令仍由仓储与领域层核对归属，不能修改公司设置。 */
export const MEMBER_PERSONAL_COMMANDS = ['notification.read', 'notification.readAll', 'review.escalate', 'task.complete', 'calendar.save', 'calendar.delete', 'task.save', 'agent.proposal.reject', 'agent.task.cancel'];
/** 不对应单个数据集合的独立页面视图及其所需读权限（null 表示所有已登录成员可见，如个人审批/通知/搜索与首页个人待办）。 */
const TARGET_VIEW_PERMISSIONS: Record<string, PermissionScope | null> = {
  cockpit: null,
  approvals: null,
  notifications: null,
  search: null,
  dashboard: 'dashboard:read',
  reports: 'reports:read',
  calendar: 'orders:read',
  'business-tools': 'tools:execute',
  'data-center': 'knowledge:read',
  mes: 'procurement:read',
};
/** 读取与提醒动作使用同一来源边界；未知路由不能绕过受限账号的读投影。 */
function targetVisibility(actor: TokenPayload, hidden: Section[]) {
  const deniedViews = new Set(hidden.flatMap(section => section.views)), knownViews = new Set(MIST_READ_SECTIONS.flatMap(section => section.views));
  if (hidden.some(section => ['receivables', 'receipts', 'payments', 'payables', 'funding'].includes(section.key))) deniedViews.add('finance');
  knownViews.add('finance');
  for (const [view, scope] of Object.entries(TARGET_VIEW_PERMISSIONS)) {
    knownViews.add(view);
    if (scope && !hasScope(actor, scope)) deniedViews.add(view);
  }
  if (!hidden.length) return (target?: { view?: string }) => !target?.view || !deniedViews.has(target.view);
  return (target?: { view?: string }) => !target?.view || knownViews.has(target.view) && !deniedViews.has(target.view);
}
export function canReadTarget(actor: TokenPayload, target?: { view?: string }) {
  return targetVisibility(actor, hiddenSections(actor))(target);
}
/** 私人日程（有 ownerId）只给本人与参与人；旧日程没有 ownerId 视为公司共享。与前端 calendarVisibleTo 同一规则，服务端为准。 */
export const calendarVisibleTo = (event: Pick<MistCalendarEvent, 'ownerId' | 'participants'>, actorId: string) =>
  !event.ownerId || event.ownerId === actorId || !!event.participants?.some(person => person?.id === actorId);
/**
 * 调度他人待办的依据：业务线主管权限 relations:admin（LINE_SUPERVISOR_SCOPE）。
 * 它是现有「主管团队视角 / 督办 team.nudge / 客户交接」所用的权限点（mistTeam.ts、mistHandover.ts），
 * 与“给成员派待办、跟进成员在手事项”最贴近；users:write 只管公司设置与成员授权，不作为调度依据。
 */
export const TASK_DISPATCH_SCOPE = LINE_SUPERVISOR_SCOPE;
const WRITE_SCOPES = new Set(Object.keys(PERMISSION_SCOPES));
/** 目标页面对应的写入权限：取该页面读取分区的每个读权限的同模块写权限；未登记的页面或无对应写权限时返回 null（失败关闭）。 */
function targetWriteScopes(target?: { view?: string }): string[] | null {
  const section = target?.view ? MIST_READ_SECTIONS.find(item => item.views.includes(target.view!)) : undefined;
  if (!section || !section.permissions.length) return null;
  const scopes = section.permissions.map(scope => scope.replace(/:read$/, ':write'));
  return scopes.every(scope => scope.endsWith(':write') && WRITE_SCOPES.has(scope)) ? scopes : null;
}
/**
 * 修改已有待办（task.complete、带 id 的 task.save）的办理资格；可见性须先由调用方按读投影核对（不可见一律 404）。
 * (a) 在指派人中；(b) 没有指派人的公共待办：持有该待办的岗位权限，或待办无岗位权限时对来源页面有写入权限；(c) 有调度他人待办的主管权限。
 */
export function canHandleTask(actor: TokenPayload, task: Pick<MistTask, 'assigneeIds' | 'permission' | 'target'>) {
  const assignees = Array.isArray(task.assigneeIds) ? task.assigneeIds : [];
  if (assignees.includes(actor.userId)) return true;
  if (hasScope(actor, TASK_DISPATCH_SCOPE as PermissionScope)) return true;
  // 标了岗位权限的事项属于该岗位（与前端 isMyMistTask 一致）：有指派人时岗位持有人同样可以办理，例如工厂补偿交财务核对。
  // 只读权限只决定能否看到，不能作为办理依据（例如内部交付待办标的是 orders:read）。
  const duty = task.permission && !task.permission.endsWith(':read') ? task.permission : undefined;
  if (duty && hasScope(actor, duty as PermissionScope)) return true;
  if (assignees.length) return false;
  if (task.permission) return !!duty && hasScope(actor, duty as PermissionScope);
  const scopes = targetWriteScopes(task.target);
  return !!scopes && scopes.every(scope => hasScope(actor, scope as PermissionScope));
}
type HandoverObjectKind = MistOwnedObject['kind'] | 'risk' | 'fabricCostSnapshot' | 'sampleRequest' | 'shippingPlan' | 'sharedMailbox' | 'lead' | 'qcTask';
const OWNED_KIND_BY_ROLE: Record<string, HandoverObjectKind> = {
  客户负责人: 'customer',
  订单负责人: 'order',
  开发负责人: 'development',
  寻样负责人: 'fabric',
  商机负责人: 'opportunity',
  内部面料接收人: 'internalReceiver',
  风险负责人: 'risk',
  面料核价快照: 'fabricCostSnapshot',
  索样申请人: 'sampleRequest',
  出运计划负责人: 'shippingPlan',
  共享邮箱管理权: 'sharedMailbox',
  市场线索: 'lead',
  'QC 任务': 'qcTask',
};
for (const group of MIST_BUSINESS_GROUPS) OWNED_KIND_BY_ROLE[`${MIST_BUSINESS_GROUP_LABEL[group]}经手人`] = 'supplier';
/** 当前投影里可见对象的交接清单文字（与 mistHandover 产出格式一致，但不限负责人）；交接记录只存文字，按文字精确匹配。 */
function visibleOwnedTexts(state: MistState) {
  const out = new Set<string>();
  for (const c of state.customers || []) out.add(`客户负责人 ${c.code} · ${c.name}`);
  for (const o of state.orders || []) {
    out.add(`订单负责人 ${o.code} · ${o.customer}`);
    out.add(`内部面料接收人 ${o.code} · ${o.customer}`);
  }
  for (const d of state.devs || []) out.add(`开发负责人 ${d.code} · ${d.name}`);
  for (const f of state.fabrics || []) out.add(`寻样负责人 ${f.code} · ${f.name}`);
  for (const o of state.crm?.opportunities || []) out.add(`商机负责人 ${o.title}`);
  for (const s of state.market?.suppliers || []) for (const group of MIST_BUSINESS_GROUPS) out.add(`${MIST_BUSINESS_GROUP_LABEL[group]}经手人 ${s.code} · ${s.name}`);
  for (const r of state.platform?.risks || []) out.add(`风险负责人 ${r.title}`);
  for (const s of state.platform?.fabricCostSnapshots || []) out.add(`面料核价快照 ${s.code}${s.fabricName ? ` · ${s.fabricName}` : ''}`);
  for (const r of state.sampleRequests || []) out.add(`索样申请人 ${r.code} · ${r.customer}`);
  for (const p of state.fulfillment?.shippingPlans || []) out.add(`出运计划负责人 ${p.code} · ${p.customer}`);
  for (const a of state.email?.accounts || []) if (!a.example && a.kind === 'shared') out.add(`共享邮箱管理权 ${a.displayName} (${a.address})`);
  for (const l of state.market?.leads || []) out.add(`市场线索 ${l.company || l.name}`);
  for (const t of state.fulfillment?.qcTasks || []) out.add(`QC 任务 ${t.code}`);
  return out;
}
/**
 * 成员交接档案（handover.account）的读取边界：
 * - 能办理成员交接的账号（公司库为公司维护权限 users:write，本机空间为所有者，与仓储层 null 权限命令的门禁一致）或没有行级范围的账号：完整记录；
 * - 其余账号：只看本人作为交出人或接手人的记录，清单只保留本人当前投影中可见的对象，数量按保留的对象重算，不暴露被隐藏的数量；
 * - 工作区活动里的“成员交接”事件改为中性文本（只留交出人→接手人）。选择改写而不是删除：同事仍能看到负责人变动这一事实（名字本就在成员目录中），
 *   但数量与原因属于交接档案内容，不随公司活动广播；
 * - “接手业务”待办标题含数量汇总，只给接手人本人。
 */
function projectMemberHandovers(next: MistState, actor: TokenPayload) {
  const handovers = accountHandovers(next);
  const visibleTexts = handovers.some(row => row.fromId === actor.userId || row.toId === actor.userId) ? visibleOwnedTexts(next) : new Set<string>();
  const records = handovers.filter(row => row.fromId === actor.userId || row.toId === actor.userId).map((row): MistAccountHandover => {
    const objects = (row.objects || []).filter(text => visibleTexts.has(text)), counts: Partial<Record<HandoverObjectKind, number>> = {};
    for (const text of objects) {
      const kind = text.startsWith('QC 任务 ')
        ? OWNED_KIND_BY_ROLE['QC 任务']
        : (() => {
            const space = text.indexOf(' ');
            return space > 0 ? OWNED_KIND_BY_ROLE[text.slice(0, space)] : undefined;
          })();
      if (kind) addToRecord(counts, kind, 1);
    }
    return { ...row, objects, counts: counts as MistAccountHandover['counts'] };
  });
  if (handovers.length) (next as MistState & { memberHandovers?: MistAccountHandover[] }).memberHandovers = records;
  next.events = (next.events || []).map(event => {
    if (event.entityType === 'workspace' && event.text.startsWith('成员交接：')) {
      const names = /^成员交接：([^；]*)；/.exec(event.text)?.[1];
      return { ...event, text: names ? `成员交接：${names}` : '成员交接' };
    }
    // 对象自身的“成员交接 · 负责人/共享邮箱管理权：甲→乙：原因”事件（供应商、面料寻样、共享邮箱不按行裁剪）：保留负责人变动，去掉原因。
    const object = /^(成员交接 · (?:负责人|共享邮箱管理权)：[^：]*)：/.exec(event.text) || /^(内部交付接收人：[^：]*)：/.exec(event.text);
    return object ? { ...event, text: object[1] } : event;
  });
  next.tasks = (next.tasks || []).filter(task => task.kind !== 'account-handover' || task.assigneeIds?.includes(actor.userId));
  const handoverVisibleTaskIds = new Set(next.tasks.map(task => task.id));
  next.events = (next.events || []).filter(event => event.entityType !== 'task' || handoverVisibleTaskIds.has(event.entityId));
}
function projectCustomerHandovers(next: MistState, actor: TokenPayload, ownerId?: string) {
  if (hasScope(actor, 'relations:admin') || (!!ownerId && ownerId === actor.userId)) return;
  if (!Array.isArray(next.customers) || !next.customers.some(c => Array.isArray((c as any).handovers) && (c as any).handovers.length > 0)) return;
  const visibleOrderCodes = new Set((next.orders || []).map(o => o.code));
  const visibleOppTitles = new Set((next.crm?.opportunities || []).map(o => o.title));
  const manager = canManageMemberHandover(actor, ownerId);
  next.customers = next.customers.map(c => {
    const raw = (c as any).handovers as Array<{ id: string; at: string; actor: string; fromId: string; from: string; toId: string; to: string; reason: string; orders: string[]; opportunities: string[]; tasks: number }> | undefined;
    if (!Array.isArray(raw) || !raw.length) return c;
    const pruned = raw.map(h => {
      const participant = manager || h.fromId === actor.userId || h.toId === actor.userId;
      return {
        ...h,
        reason: participant ? h.reason : '',
        orders: (h.orders || []).filter(code => visibleOrderCodes.has(code)),
        opportunities: (h.opportunities || []).filter(title => visibleOppTitles.has(title)),
        tasks: participant ? h.tasks : 0,
      };
    });
    return { ...c, handovers: pruned } as typeof c;
  });
}
const canManageMemberHandover = (actor: TokenPayload, ownerId?: string) => hasScope(actor, COMPANY_MAINTAIN_SCOPE as PermissionScope) || !!ownerId && ownerId === actor.userId;
/** Derive from the full company state before risk masking; expose no risk or credit details. */
export function projectShipmentReleaseGates(full:MistState,visible:MistState,actor:TokenPayload,workspaceCompanyId?:string|null):Record<string,MistShipmentReleaseGate>|undefined {
  if(!workspaceCompanyId||actor.companyId!==workspaceCompanyId||!hasScope(actor,'shipments:read'))return undefined;
  // Shipment reading already grants its source reference packet, not full order/financial reading.
  const sourceOrders=new Set((full.orders||[]).map(row=>row.id)),sourceLines=new Map((full.orderLines||[]).map(row=>[row.id,row]));
  const result:Record<string,MistShipmentReleaseGate>={};
  for(const shipment of visible.fulfillment?.shipments||[]){
    const original=(full.fulfillment?.shipments||[]).find(row=>row.id===shipment.id);
    if(!original||original.customerId!==shipment.customerId||shipment.hiddenCount||!shipment.lines.length||original.lines.length!==shipment.lines.length)continue;
    const complete=original.lines.every(line=>shipment.lines.some(row=>row.orderId===line.orderId&&row.lineId===line.lineId&&row.productionId===line.productionId&&row.quantity===line.quantity)&&sourceOrders.has(line.orderId)&&sourceLines.get(line.lineId)?.orderId===line.orderId);
    if(!complete)continue;
    const gate=heldShipmentRelease(full,original.customerId);
    result[shipment.id]={held:!!gate.held,unusedAuthorized:!!gate.risk};
  }
  return Object.keys(result).length?result:undefined;
}

/** 按账号自身读权限裁剪状态；被隐藏的数据结构用空公司的同名结构替换，保证页面结构完整。 */
export function projectState(state: MistState, actor: TokenPayload, empty: () => MistState, ownerId?: string, scope?: MistDataScope, privacy?: FilePrivacyContext, reportWorkspaceId?: string): { state: MistState; hidden: Section[];costMaterialBasis?:InternalFabricCostBasis[] | null;costClaimBasis?:OrderClaimCostBasis[]|null } {
  const calendarState = { ...state, calendar: currentCrmCalendar(state) };
  const hidden = hiddenSections(actor), next: MistState = scope ? applyDataScope(calendarState, scope, actor.userId) : calendarState;
  // Legacy company activity had no recipients. Keep it in events, never broadcast it to accounts.
  next.notifications = (next.notifications || []).filter(item => item.recipientIds?.includes(actor.userId)).map(item => {
    const {readBy, ...notification} = item;
    return {...notification, recipientIds: [actor.userId], readAt: readBy?.[actor.userId] ?? null};
  });
  // 私人日程只给本人与参与人，不论账号权限多大或有无行级范围（日程原文不进入他人的任何读投影、预演和命令可见性校验）。
  next.calendar = (next.calendar || []).filter(item => calendarVisibleTo(item, actor.userId));
  // 个人待办只给本人，督办待办仅给被督办人、督办人或主管（relations:admin），不论账号权限多大或有无行级范围；
  // 关联 task 事件同步按过滤后待办白名单收敛，防止全权限/跨岗位账号看到他人个人待办或私密督办评语。
  const isSupervisionVisible = (task: MistState['tasks'][number]) =>
    !!task.assigneeIds?.includes(actor.userId)
    || (task as { nudge?: { byId?: string } }).nudge?.byId === actor.userId
    || hasScope(actor, 'relations:admin');
  next.tasks = (next.tasks || []).filter(task => {
    if (task.kind === 'personal') return !!task.assigneeIds?.includes(actor.userId);
    if (task.kind === 'supervision') return isSupervisionVisible(task);
    return true;
  });
  const personalVisibleTaskIds = new Set(next.tasks.map(task => task.id));
  const canAdminRelations = hasScope(actor, 'relations:admin');
  const rawSupervisionTasks = (state.tasks || []).filter(task => task.kind === 'supervision');
  next.events = (next.events || []).filter(event => {
    if (event.entityType === 'task') return personalVisibleTaskIds.has(event.entityId);
    if (event.supervisionTaskId) return personalVisibleTaskIds.has(event.supervisionTaskId);
    if (!canAdminRelations && typeof event.text === 'string' && event.text.startsWith('督办 ')) {
      const matched = rawSupervisionTasks.filter(t => {
        const nudgeAt = (t as { nudge?: { at?: string } }).nudge?.at;
        return t.target?.id === event.entityId && (!nudgeAt || nudgeAt === event.at);
      });
      if (matched.length > 0) return matched.some(t => personalVisibleTaskIds.has(t.id));
      const actorName = (actor.displayName || '').trim();
      if (!actorName) return false;
      return event.actor === actorName || event.text.startsWith(`督办 ${actorName}：`);
    }
    return true;
  });
  // Account balances require the complete company ledger; a row-scoped projection cannot compute them safely.
  if (scope && !hidden.some(section => section.key === 'bankAccounts')) hidden.push(MIST_READ_SECTIONS.find(section => section.key === 'bankAccounts')!);
  // 无 sensitive:tax_base 时退税到账流水不下发；账户余额须完整流水，同时隐藏公司银行账户。
  // 须基于未裁剪的原 state 计算退税到账流水集合，防止后续 applyDataScope 或缺少 tax:read 清空 next.exportRebate 后漏滤。
  const taxBaseHidden = !hasScope(actor, 'sensitive:tax_base' as PermissionScope);
  const originalRebateReceiptIds = taxBaseHidden ? rebateReceiptIds(state) : new Set<string>();
  if (taxBaseHidden && !hidden.some(section => section.key === 'bankAccounts')) {
    if (originalRebateReceiptIds.size > 0 && (state.receipts || []).some(r => originalRebateReceiptIds.has(r.id))) {
      hidden.push(MIST_READ_SECTIONS.find(section => section.key === 'bankAccounts')!);
    }
  }
  // Financial read metadata belongs to the response envelope, never to restorable business state.
  delete (next as MistState&{costMaterialBasis?:unknown}).costMaterialBasis;
  delete (next as MistState&{costClaimBasis?:unknown}).costClaimBasis;
  // 审批提级记录（含提级原因明文）仅经受权限裁剪的 /api/mist/reviews 下发，不进入工作区读投影。
  delete next.reviewEscalations;
  // Group scope conditions and notes may reference company-wide business; match the management API's permission boundary.
  // Agent 提议含待执行命令，只给提议所属账号本人。
  if (next.agentProposals) next.agentProposals = next.agentProposals.filter(proposal => proposal.ownerId === actor.userId);
  // Order-linked drafts require orders:read and visibility of that order; unlinked drafts remain personal to the author.
  if (next.platform?.assistantDrafts) {
    const canReadOrdersForDraft = hasScope(actor, 'orders:read');
    const visibleOrderIdsForDraft = canReadOrdersForDraft ? new Set((next.orders || []).map(o => o.id)) : new Set<string>();
    next.platform = {
      ...next.platform,
      assistantDrafts: next.platform.assistantDrafts.filter(draft =>
        draft.orderId
          ? (canReadOrdersForDraft && visibleOrderIdsForDraft.has(draft.orderId))
          : (!draft.ownerId || draft.ownerId === actor.userId),
      ),
    };
  }

  // fin63：报表订阅只给订阅人本人（收件人与发送节奏属个人安排）；事件文本含收件人邮箱，仅本人或具备 reports:admin 者可见（无 reports:admin 的普通 admin 不可见）。
  if (next.reportSchedules) {
    const ownSchedules = new Set(next.reportSchedules.filter(row => row.ownerId === actor.userId).map(row => row.id));
    next.reportSchedules = next.reportSchedules.filter(row => row.ownerId === actor.userId);
    const canSeeAllReportSchedules = actor.userId === ownerId || hasScope(actor, 'reports:admin' as PermissionScope);
    if (!canSeeAllReportSchedules && next.events) {
      next.events = next.events.filter(event => event.entityType !== 'reportSchedule' || ownSchedules.has(event.entityId));
    }
  }
  if (!hasScope(actor, 'hr:write')) {
    delete next.teamScopes;
    next.events = (next.events || []).filter(event => event.entityType !== 'teamScope');
  } else if (scope && next.teamScopes?.length) {
    const allowedTeamIds = scope.managedTeamIds !== undefined ? new Set(scope.managedTeamIds) : null;
    const visibleForScopes = scopedVisibility(state, scope, false);
    const allowedCustomers = writableScopeCustomers(state, scope, visibleForScopes);
    const kindToCollection: Record<string, string> = {
      opportunity: 'crm.opportunities',
      development: 'devs',
      quotation: 'market.quotations',
      order: 'orders',
    };
    const keepCondition = (cond: { customerId?: string }) =>
      Boolean(typeof cond?.customerId === 'string' && cond.customerId.trim() && allowedCustomers.has(cond.customerId.trim()));
    const keepRef = (ref: { kind?: string; id?: string }) => {
      const col = typeof ref?.kind === 'string' ? kindToCollection[ref.kind] : undefined;
      return Boolean(col && typeof ref?.id === 'string' && visibleForScopes.get(col as any)?.has(ref.id));
    };
    next.teamScopes = next.teamScopes
      .filter(ts => !allowedTeamIds || allowedTeamIds.has(ts.teamId))
      .map(ts => {
        const conditions = (ts.conditions || []).filter(keepCondition);
        const picks = (ts.picks || []).filter(keepRef);
        const exclusions = (ts.exclusions || []).filter(keepRef);
        // 受限账号下历史日志可能残留曾临时挂接后又移出的隐藏客户/单据明文，统一清空历史防止侧漏。
        return {
          ...ts,
          conditions,
          picks,
          exclusions,
          history: [],
        };
      });
  }
  const rawBankAccountIds = new Set((state.bankAccounts || []).map(a => a.id));
  const rawFxRecordIds = new Set((state.fxRecords || []).map(r => r.id));
  const hiddenKeys = new Set(hidden.map(s => s.key));
  if (hidden.length) {
    const blank = empty();
    for (const section of hidden) for (const path of section.paths) {
      const [root, child] = path;
      if (child) (next as any)[root] = { ...(next as any)[root], [child]: structuredClone((blank as any)[root]?.[child] ?? []) };
      else (next as any)[root] = structuredClone((blank as any)[root] ?? []);
    }
    const deniedTypes = new Set(hidden.flatMap(s => s.entityTypes)), allowedTypes = new Set(MIST_READ_SECTIONS.flatMap(s => s.entityTypes));
    const visibleTarget = targetVisibility(actor, hidden);
    next.tasks = (next.tasks || []).filter(task => visibleTarget(task.target));
    next.notifications = (next.notifications || []).filter(item => visibleTarget(item.target));
    next.calendar = (next.calendar || []).filter(item => visibleTarget(item.target));
    const visibleTaskIds = new Set(next.tasks.map(task => task.id));
    const visibleApprovals = visibleApprovalEntityIds(next);
    next.events = (next.events || []).filter(event => {
      if (hiddenKeys.has('bankAccounts') && (
        event.entityType === 'bankAccount'
        || (event.entityType === 'finance' && (rawBankAccountIds.has(event.entityId) || /^(?:登记|修改|恢复)银行账户\s|^银行账户\s/.test(event.text || '')))
      )) return false;
      if (hiddenKeys.has('treasury') && (
        event.entityType === 'fx'
        || (event.entityType === 'finance' && (rawFxRecordIds.has(event.entityId) || /^(?:登记(?:锁汇|结汇)|结汇\s|冲回(?:锁汇|结汇)\s)/.test(event.text || '')))
      )) return false;
      return event.entityType === 'workspace'
        || (event.entityType === 'task' && visibleTaskIds.has(event.entityId))
        || (event.entityType === 'approval' && visibleApprovals.has(event.entityId))
        || (allowedTypes.has(event.entityType) && !deniedTypes.has(event.entityType));
    });
  } else {
    const visibleTarget = targetVisibility(actor, hidden);
    next.tasks = (next.tasks || []).filter(task => visibleTarget(task.target));
    next.notifications = (next.notifications || []).filter(item => visibleTarget(item.target));
    next.calendar = (next.calendar || []).filter(item => visibleTarget(item.target));
    const visibleTaskIds = new Set(next.tasks.map(task => task.id));
    const visibleApprovals = visibleApprovalEntityIds(next);
    next.events = (next.events || []).filter(event =>
      (event.entityType !== 'task' || visibleTaskIds.has(event.entityId))
      && (event.entityType !== 'approval' || visibleApprovals.has(event.entityId)),
    );
  }
  // 季节复盘快照聚合全公司订单数与原币营收；无全公司经营报表管理与订单查看权（或处于受限行级数据范围）时脱敏订单数与营收金额，绝不污染原状态。
  const canReadCompanySeasonReview = !scope && hasScope(actor, 'reports:admin' as PermissionScope) && hasScope(actor, 'orders:read' as PermissionScope);
  if (!canReadCompanySeasonReview && next.market?.seasons?.some(season => season.review)) {
    next.market = {
      ...next.market,
      seasons: next.market.seasons.map(season => season.review
        ? { ...season, review: { ...season.review, orderCount: 0, amounts: [] } }
        : season),
    };
  }
  sanitizeDevelopmentReferenceState(next);
  // Warehouse-only readers still need the outcome required to dispose their own visible lot.
  // Expose only an action, not the hidden QC task, report, opinion or attachments.
  if (!hidden.some(section => section.key === 'inventory') && next.fulfillment) {
    next.fulfillment = {...next.fulfillment, stockMovements:(next.fulfillment.stockMovements || []).map(row => {
      const {quarantineAction:_stale, ...safe} = row;
      if (!row.quarantinedQuantity || row.quarantineDisposition || !hasScope(actor,'inventory:write')) return safe;
      const task = (state.fulfillment?.qcTasks || []).find(task => task.id === row.quarantineTaskId && task.kind === 'quarantine' && task.quarantine?.returnId === row.id);
      const report = task && (state.fulfillment?.qcReports || []).find(report => report.id === task.reportIds.at(-1) && report.taskId === task.id);
      const action = task?.state === 'blocked' && report?.result === 'reject' ? 'dispose' : task?.state === 'reported' && report?.result === 'pass' ? 'release' : undefined;
      return action ? {...safe,quarantineAction:action} : safe;
    })};
  }
  // 敏感字段 sensitive:tax_base：退税计税金额与供应商专票税额只给持码人；其余人按 0 返回并标 taxMasked，界面显示“已隐藏”。
  if (!hasScope(actor, 'sensitive:tax_base' as PermissionScope)) maskTaxBase(next);
  if (originalRebateReceiptIds.size > 0) {
    if (next.receipts?.some(r => originalRebateReceiptIds.has(r.id))) next.receipts = next.receipts.filter(r => !originalRebateReceiptIds.has(r.id));
    if (next.partialReceipts?.some(r => originalRebateReceiptIds.has(r.id))) next.partialReceipts = next.partialReceipts.filter(r => !originalRebateReceiptIds.has(r.id));
  }
  // 敏感字段 sensitive:profit：内部供料加成率（markupPercent）只给持码人；其余人从订单治理快照与提议命令中剥离，不改原状态。
  if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) maskInternalSupplyMarkup(next);
  // 2026-12-09/10 H2 服务端读侧掩码：无采购写权限且无 reports:admin 的只读岗位（如 QC）在 API/MCP 层即脱敏采购单价、合同快照、询价报价及关联事件/提议，防止绕过界面读取。
  if (!canReadProcurementPrice(actor)) {
    if (next.fulfillment?.purchases?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        purchases: next.fulfillment.purchases.map(p => ({
          ...p,
          price: 0,
          priceMasked: true,
          ...(p.terms ? { terms: maskProcurementPriceText(p.terms) } : {}),
          ...(p.note ? { note: maskProcurementPriceText(p.note) } : {}),
          ...(p.cancellation ? { cancellation: { ...p.cancellation, prepaid: 0, ...(p.cancellation.reason ? { reason: maskProcurementPriceText(p.cancellation.reason) } : {}) } } : {}),
          ...(p.transferredTo ? { transferredTo: { ...p.transferredTo, ...(p.transferredTo.reason ? { reason: maskProcurementPriceText(p.transferredTo.reason) } : {}) } } : {}),
          ...(p.transferredFrom ? { transferredFrom: { ...p.transferredFrom, ...(p.transferredFrom.reason ? { reason: maskProcurementPriceText(p.transferredFrom.reason) } : {}) } } : {}),
          ...(p.dueChanges?.length ? { dueChanges: p.dueChanges.map(d => ({ ...d, ...(d.reason ? { reason: maskProcurementPriceText(d.reason) } : {}) })) } : {}),
          ...(p.warehouseTransfers?.length ? { warehouseTransfers: p.warehouseTransfers.map(t => ({ ...t, ...(t.evidence ? { evidence: maskProcurementPriceText(t.evidence) } : {}) })) } : {}),
          ...(p.decision?.note ? { decision: { ...p.decision, note: maskProcurementPriceText(p.decision.note) } } : {}),
          ...(p.offlineSend?.evidence ? { offlineSend: { ...p.offlineSend, evidence: maskProcurementPriceText(p.offlineSend.evidence) } } : {}),
          ...(p.supplierConfirmation?.evidence ? { supplierConfirmation: { ...p.supplierConfirmation, evidence: maskProcurementPriceText(p.supplierConfirmation.evidence) } } : {}),
          ...(p.revisionHistory?.length ? {
            revisionHistory: p.revisionHistory.map(rev => ({
              ...rev,
              snapshot: {
                ...rev.snapshot,
                price: 0,
                ...(rev.snapshot.terms ? { terms: maskProcurementPriceText(rev.snapshot.terms) } : {}),
                ...(rev.snapshot.note ? { note: maskProcurementPriceText(rev.snapshot.note) } : {}),
              },
              ...(rev.decision?.note ? { decision: { ...rev.decision, note: maskProcurementPriceText(rev.decision.note) } } : {}),
            })),
          } : {}),
          ...(p.amendments?.length ? {
            amendments: p.amendments.map(a => ({
              ...a,
              from: { ...a.from, price: 0 },
              to: { ...a.to, price: 0 },
              ...(a.reason ? { reason: maskProcurementPriceText(a.reason) } : {}),
              ...(a.evidence ? { evidence: maskProcurementPriceText(a.evidence) } : {}),
              ...(a.decision?.note ? { decision: { ...a.decision, note: maskProcurementPriceText(a.decision.note) } } : {}),
            })),
          } : {}),
          ...(p.documents?.length ? {
            documents: p.documents.map(doc => ({
              ...doc,
              fileName: '',
              sha256: '',
              bytes: 0,
              snapshotFingerprint: '',
              snapshot: doc.snapshot ? {
                ...doc.snapshot,
                total: '0',
                contract: doc.snapshot.contract ? {
                  ...doc.snapshot.contract,
                  price: 0,
                  ...(doc.snapshot.contract.terms ? { terms: maskProcurementPriceText(doc.snapshot.contract.terms) } : {}),
                  ...(doc.snapshot.contract.note ? { note: maskProcurementPriceText(doc.snapshot.contract.note) } : {}),
                } : doc.snapshot.contract,
                ...(doc.snapshot.lines?.length ? { lines: doc.snapshot.lines.map(l => ({ ...l, price: 0, amount: '0', ...(l.note ? { note: maskProcurementPriceText(l.note) } : {}) })) } : {}),
              } : doc.snapshot,
            })),
          } : {}),
        })) as typeof next.fulfillment.purchases,
      };
    }
    if (next.fulfillment?.receipts?.some(r => r.returns?.length)) {
      next.fulfillment = {
        ...next.fulfillment,
        receipts: next.fulfillment.receipts.map(r => r.returns?.length ? {
          ...r,
          returns: r.returns.map(({ freight: _freight, deduction: _deduction, ...ret }) => ({
            ...ret,
            ...(ret.evidence ? { evidence: maskProcurementPriceText(ret.evidence) } : {}),
            ...(ret.reversed?.reason ? { reversed: { ...ret.reversed, reason: maskProcurementPriceText(ret.reversed.reason) } } : {}),
          })),
        } : r),
      };
    }
    const otherReceiptStockIds = new Set<string>();
    if (next.fulfillment?.stock?.some(s => s.otherReceipt)) {
      next.fulfillment = {
        ...next.fulfillment,
        stock: next.fulfillment.stock.map(s => {
          if (!s.otherReceipt) return s;
          otherReceiptStockIds.add(s.id);
          const { unitCost: _unitCost, ...restOther } = s.otherReceipt;
          return {
            ...s,
            otherReceipt: {
              ...restOther,
              costMasked: true,
              ...(restOther.source ? { source: maskProcurementPriceText(restOther.source) } : {}),
              ...(restOther.evidence ? { evidence: maskProcurementPriceText(restOther.evidence) } : {}),
            },
          };
        }),
      };
    }
    const needsMovementPriceMask = (m: NonNullable<MistState['fulfillment']['stockMovements']>[number]) =>
      Boolean(
        ((otherReceiptStockIds.has(m.stockId) || m.kind === 'receive' || m.kind === 'return' || m.kind === 'reject' || m.kind === 'scrap') && typeof m.note === 'string' && m.note)
        || m.quarantineDisposition,
      );
    if (next.fulfillment?.stockMovements?.some(needsMovementPriceMask)) {
      next.fulfillment = {
        ...next.fulfillment,
        stockMovements: next.fulfillment.stockMovements.map(m => {
          if (!needsMovementPriceMask(m)) return m;
          const qd = m.quarantineDisposition;
          const nextQd = qd ? {
            ...qd,
            ...(qd.evidence ? { evidence: maskProcurementPriceText(qd.evidence) } : {}),
            ...(qd.recoveryDecision ? {
              recoveryDecision: {
                ...qd.recoveryDecision,
                amount: 0,
                amountMasked: true,
                ...(qd.recoveryDecision.reason ? { reason: maskProcurementPriceText(qd.recoveryDecision.reason) } : {}),
              },
            } : {}),
            ...(qd.recoveryHistory?.length ? {
              recoveryHistory: qd.recoveryHistory.map(h => ({
                ...h,
                amount: 0,
                amountMasked: true,
                ...(h.reason ? { reason: maskProcurementPriceText(h.reason) } : {}),
                ...(h.revokeReason ? { revokeReason: maskProcurementPriceText(h.revokeReason) } : {}),
              })),
            } : {}),
            ...(qd.noRecoveryDecision ? {
              noRecoveryDecision: {
                ...qd.noRecoveryDecision,
                ...(qd.noRecoveryDecision.evidence ? { evidence: maskProcurementPriceText(qd.noRecoveryDecision.evidence) } : {}),
              },
            } : {}),
            ...(qd.noRecoveryHistory?.length ? {
              noRecoveryHistory: qd.noRecoveryHistory.map(h => ({
                ...h,
                ...(h.evidence ? { evidence: maskProcurementPriceText(h.evidence) } : {}),
                ...(h.reason ? { reason: maskProcurementPriceText(h.reason) } : {}),
              })),
            } : {}),
          } : undefined;
          const maskNote = (otherReceiptStockIds.has(m.stockId) || m.kind === 'receive' || m.kind === 'return' || m.kind === 'reject' || m.kind === 'scrap') && typeof m.note === 'string' && m.note;
          return {
            ...m,
            ...(maskNote ? { note: maskProcurementPriceText(m.note) } : {}),
            ...(nextQd ? { quarantineDisposition: nextQd } : {}),
          };
        }),
      };
    }
    if (next.rfqs?.length) {
      next.rfqs = next.rfqs.map(r => ({
        ...r,
        priceMasked: true,
        ...(r.note ? { note: maskProcurementPriceText(r.note) } : {}),
        ...(r.cancelled ? { cancelled: { ...r.cancelled, ...(r.cancelled.reason ? { reason: maskProcurementPriceText(r.cancelled.reason) } : {}) } } : {}),
        quotes: (r.quotes || []).map(q => ({
          ...q,
          price: 0,
          ...(q.declineReason ? { declineReason: maskProcurementPriceText(q.declineReason) } : {}),
          ...(q.terms ? { terms: maskProcurementPriceText(q.terms) } : {}),
          ...(q.note ? { note: maskProcurementPriceText(q.note) } : {}),
        })),
        ...(r.award ? { award: { ...r.award, ...(r.award.price !== undefined ? { price: 0 } : {}), ...(r.award.reason ? { reason: maskProcurementPriceText(r.award.reason) } : {}) } } : {}),
        ...(r.changes?.length ? { changes: r.changes.map(c => ({ ...c, ...(c.note ? { note: maskProcurementPriceText(c.note) } : {}) })) } : {}),
      })) as typeof next.rfqs;
    }
    if (next.fabrics?.length) {
      next.fabrics = next.fabrics.map(f => ({
        ...f,
        ...(f.answer ? { answer: maskProcurementPriceText(f.answer) } : {}),
        ...(f.sub ? { sub: maskProcurementPriceText(f.sub) } : {}),
        ...(f.candidates?.length ? {
          candidates: f.candidates.map(c => ({
            ...c,
            price: '',
            priceMasked: true,
            ...(c.note ? { note: maskProcurementPriceText(c.note) } : {}),
          })),
        } : {}),
      }));
    }
    if (next.fulfillment?.qcTasks?.some(t => t.dispositions?.some(d => d.kind === 'chargeback'))) {
      next.fulfillment = {
        ...next.fulfillment,
        qcTasks: next.fulfillment.qcTasks.map(t => (
          t.dispositions?.some(d => d.kind === 'chargeback')
            ? {
                ...t,
                dispositions: t.dispositions.map(d => (
                  d.kind === 'chargeback'
                    ? {
                        ...d,
                        amount: 0,
                        amountMasked: true,
                        ...(d.note ? { note: maskProcurementPriceText(d.note) } : {}),
                      }
                    : d
                )),
              }
            : t
        )),
      };
    }
    const isProcurementPriceEvent = (e: MistState['events'][number]) =>
      e.entityType === 'procurement' || e.entityType === 'purchase' || e.entityType === 'rfq' || e.entityType === 'product' || e.entityType === 'inventory' || e.entityType === 'stock' || e.entityType === 'fabric' || (e.entityType === 'development' && e.text.includes('询价')) || (e.entityType === 'qc' && /扣款/.test(e.text));
    if (next.events?.some(isProcurementPriceEvent)) {
      next.events = next.events.map(e => isProcurementPriceEvent(e) ? { ...e, text: maskProcurementPriceText(e.text) } : e);
    }
    const isProcurementPriceNotice = (n: MistState['notifications'][number]) => {
      const view = (n.target as { view?: string } | undefined)?.view || '';
      return view === 'procurement' || view === 'orders/detail' || view === 'inventory' || view === 'qc-workbench'
        || view === 'fabric-sourcing' || view === 'development/detail' || view === 'products'
        || view === 'payment-vouchers' || view === 'payables'
        || /采购|委外|合同变更|退回供应商|供应商报价|询价|确认结算|退回结算|付款申请|预付抵扣|确认扣款/.test(n.title);
    };
    if (next.notifications?.some(isProcurementPriceNotice)) {
      next.notifications = next.notifications.map(n => isProcurementPriceNotice(n)
        ? { ...n, title: maskProcurementPriceText(n.title), ...(n.detail ? { detail: maskProcurementPriceText(n.detail) } : {}) }
        : n);
    }
    if (next.agentProposals?.length) {
      let changed = false;
      const projectedProposals = next.agentProposals.map(p => {
        if (p.command === undefined) return p;
        if (!isPlainObject(p.command)) {
          changed = true;
          return {
            ...p,
            summary: maskProposalSummary(p.summary, maskProcurementPriceText, item => stripProcurementPriceValue(item, PROCUREMENT_RETURN_PRICE_KEYS)) as typeof p.summary,
            command: { type: '', payload: {} },
          };
        }
        const rawType = p.command.type;
        const cmdType = typeof rawType === 'string' ? rawType : '';
        const rawPayload = p.command.payload;
        const unwrapped = unwrapProposalCommand(rawType, rawPayload);
        const isInvalidType = typeof rawType !== 'string' || !rawType.trim();
        const isProposalWrapper = cmdType === 'agent.proposal.create';
        const failClosed = unwrapped.tooDeep || unwrapped.invalid || isInvalidType;
        const isProc = isProcurementPriceCommand(unwrapped.targetType);
        if (!isProc && !(failClosed && (isProposalWrapper || isInvalidType))) return p;
        changed = true;
        const hiddenKeys = !failClosed && unwrapped.targetType === 'fulfillment.procurement.return'
          ? PROCUREMENT_RETURN_PRICE_KEYS
          : (failClosed ? PROCUREMENT_RETURN_PRICE_KEYS : PROCUREMENT_PRICE_KEYS);
        const safeSummary = maskProposalSummary(
          p.summary,
          maskProcurementPriceText,
          item => stripProcurementPriceValue(item, hiddenKeys),
        ) as typeof p.summary;
        const maskedPayload = isPlainObject(rawPayload)
          ? (failClosed ? stripProcurementPriceValue(rawPayload, PROCUREMENT_RETURN_PRICE_KEYS) : maskProcurementPriceInput(cmdType, rawPayload))
          : {};
        return {
          ...p,
          summary: safeSummary,
          command: {
            type: cmdType,
            payload: isPlainObject(maskedPayload) ? maskedPayload : {},
          },
        };
      });
      if (changed) next.agentProposals = projectedProposals;
    }
  }
  // 面料寻样候选与成衣辅料开发供应商目录隔离：无 suppliers:read 时遮蔽供应商标识、名称、联系人及通知单快照，并脱敏 fabric.confirm 事件中的供应商名称。
  if (!hasScope(actor, 'suppliers:read')) {
    if (next.fabrics?.some(f => f.candidates?.length)) {
      next.fabrics = next.fabrics.map(f => f.candidates?.length ? {
        ...f,
        candidates: f.candidates.map(c => ({
          ...c,
          supplierId: '',
          supplier: PROCUREMENT_PRICE_MASKED_TEXT,
          supplierMasked: true,
        })),
      } : f);
    }
    if (next.devs?.some(d => d.trimTasks?.length)) {
      next.devs = next.devs.map(d => d.trimTasks?.length ? {
        ...d,
        trimTasks: d.trimTasks.map(task => ({
          ...task,
          supplierId: '',
          supplierName: PROCUREMENT_PRICE_MASKED_TEXT,
          contact: '',
          fileIds: [],
          supplierMasked: true,
          ...(task.confirmed ? { confirmed: { ...task.confirmed, fileIds: [] } } : {}),
          notices: (task.notices || []).map(notice => ({
            ...notice,
            fileId: '',
            snapshot: {
              ...notice.snapshot,
              supplier: PROCUREMENT_PRICE_MASKED_TEXT,
              contact: '',
              attachments: [],
            },
          })),
        })),
      } : d);
    }
    if (next.events?.some(e =>
      (e.entityType === 'fabric' && e.text.startsWith('确认寻样答复：采用 '))
      || (e.entityType === 'development' && /^询价\s+\S+\s+定标\s+/.test(e.text))
    )) {
      next.events = next.events.map(e => {
        if (e.entityType === 'fabric' && e.text.startsWith('确认寻样答复：采用 ')) {
          return { ...e, text: '确认寻样答复' };
        }
        if (e.entityType === 'development' && /^询价\s+\S+\s+定标\s+/.test(e.text)) {
          return { ...e, text: e.text.replace(/^(询价\s+\S+\s+定标\s+)[^：]+/, `$1${PROCUREMENT_PRICE_MASKED_TEXT}`) };
        }
        return e;
      });
    }
    if (next.market?.relations?.length) {
      const hiddenSupplierRelationIds = new Set<string>();
      const hiddenSupplierIds = new Set<string>();
      const dualRelationIds = new Set<string>();
      const filteredRelations: typeof next.market.relations = [];
      for (const r of next.market.relations) {
        const hasSupplier = Boolean(r.supplierId) || r.category === 'Supplier';
        if (!hasSupplier) {
          filteredRelations.push(r);
          continue;
        }
        if (!r.customerId) {
          hiddenSupplierRelationIds.add(r.id);
          if (r.supplierId) hiddenSupplierIds.add(r.supplierId);
          for (const mid of r.mergedRelationIds || []) hiddenSupplierRelationIds.add(mid);
          continue;
        }
        dualRelationIds.add(r.id);
        if (r.supplierId) hiddenSupplierIds.add(r.supplierId);
        const origin = r.supplierRelationSource;
        const src = origin?.relation;
        if (src?.id) hiddenSupplierRelationIds.add(src.id);
        for (const mid of src?.mergedRelationIds || []) hiddenSupplierRelationIds.add(mid);
        const custAliases = new Set(origin?.customerAliases || []);
        const srcAliases = new Set(src?.aliases || []);
        const nextAliases = origin
          ? (r.aliases || []).filter(a => custAliases.has(a) || (!srcAliases.has(a) && a !== origin.supplierName))
          : (r.aliases || []);
        const custFiles = new Set(origin?.customerFileIds || []);
        const srcFiles = new Set(src?.fileIds || []);
        const nextFileIds = origin
          ? (r.fileIds || []).filter(fid => custFiles.has(fid) || !srcFiles.has(fid))
          : (r.fileIds || []);
        const custScreenings = new Set(origin?.customerScreeningIds || []);
        const srcScreenings = new Set((src?.screenings || []).map(s => s.id));
        const nextScreenings = origin && r.screenings
          ? r.screenings.filter(s => custScreenings.has(s.id) || !srcScreenings.has(s.id))
          : r.screenings;
        const srcHoldKeys = new Set(src?.holdHistoryKeys || []);
        let nextHoldHistory = r.holdHistory;
        let nextHoldHistoryKeys = r.holdHistoryKeys;
        if (origin && srcHoldKeys.size && Array.isArray(r.holdHistory) && Array.isArray(r.holdHistoryKeys) && r.holdHistory.length === r.holdHistoryKeys.length) {
          const keptH: typeof r.holdHistory = [];
          const keptK: string[] = [];
          for (let idx = 0; idx < r.holdHistory.length; idx++) {
            if (!srcHoldKeys.has(r.holdHistoryKeys[idx])) {
              keptH.push(r.holdHistory[idx]);
              keptK.push(r.holdHistoryKeys[idx]);
            }
          }
          nextHoldHistory = keptH.length ? keptH : undefined;
          nextHoldHistoryKeys = keptK.length ? keptK : undefined;
        }
        const { supplierRelationSource: _dropSrc, mergedRelationIds: _dropMerged, ...restRel } = r;
        filteredRelations.push({
          ...restRel,
          supplierId: '',
          aliases: nextAliases,
          fileIds: nextFileIds,
          ...(nextScreenings ? { screenings: nextScreenings } : {}),
          ...(nextHoldHistory !== undefined ? { holdHistory: nextHoldHistory } : {}),
          ...(nextHoldHistoryKeys !== undefined ? { holdHistoryKeys: nextHoldHistoryKeys } : {}),
        });
      }
      next.market = { ...next.market, relations: filteredRelations };
      if (next.events?.length && (hiddenSupplierRelationIds.size || hiddenSupplierIds.size || dualRelationIds.size)) {
        next.events = next.events.filter(e => {
          if (e.entityType !== 'relation') return true;
          if (hiddenSupplierRelationIds.has(e.entityId) || hiddenSupplierIds.has(e.entityId)) return false;
          if (dualRelationIds.has(e.entityId) && typeof e.text === 'string' && /^(?:关联供应商身份|撤销关联供应商身份)|拆出为独立供应商关系档案/.test(e.text)) {
            return false;
          }
          return true;
        });
      }
    }
    // BQ2-01 & BQ2-02：无 suppliers:read 时脱敏索赔协同/返修寄厂（claims[].coordination、claimGoods[]）、出口退税行供应商（exportRebate.claims[].lines[].supplier）、供应商托管仓（fulfillment.warehouses[]）及库存/流水/关联事件/通知/待办。
    const activeCustNameSet = new Set(
      [
        ...(state.customers || []).map(c => c?.name),
        ...(state.market?.relations || [])
          .filter(rel => Boolean(rel.customerId))
          .flatMap(rel => [rel.name, ...(rel.supplierRelationSource ? rel.supplierRelationSource.customerAliases : (rel.aliases || []))]),
      ]
        .map(v => (typeof v === 'string' ? v.trim() : ''))
        .filter(Boolean),
    );
    const allSupplierNames = [
      ...new Set(
        [
          ...(state.market?.suppliers || []).flatMap(s => [s?.name, typeof s?.address === 'string' && s.address.trim().length >= 6 ? s.address : '']),
          ...(state.market?.relations || [])
            .filter(rel => !rel.customerId && (rel.supplierId || rel.category === 'Supplier'))
            .flatMap(rel => [rel.name, ...(rel.aliases || [])]),
          ...(state.market?.relations || [])
            .filter(rel => Boolean(rel.customerId && rel.supplierRelationSource))
            .flatMap(rel => [rel.supplierRelationSource!.supplierName, ...(rel.supplierRelationSource!.relation?.aliases || [])]),
          ...(state.platform?.claims || []).flatMap(c => [
            ...(c.coordination?.notices || []).map(n => n?.supplierName),
            ...(c.coordination?.recoveries || []).map(r => r?.supplierName),
          ]),
          ...(state.platform?.claimGoods || []).flatMap(g => [
            ...(g.repairDispatches || []).map(d => d?.supplierName),
            ...(g.repairs || []).map(r => r?.supplierName),
          ]),
          ...(state.exportRebate?.claims || []).flatMap(c => (c.lines || []).map(l => l?.supplier)),
          ...(state.fulfillment?.warehouses || [])
            .filter(w => w.custodian === 'supplier' || Boolean(w.supplierId))
            .flatMap(w => [w?.name, typeof w?.address === 'string' && w.address.trim().length >= 6 ? w.address : '']),
          ...(state.versions || []).flatMap(v => [
            v?.factory,
            ...(v?.stages || []).map(st => st?.factory),
            ...(v?.notices || []).map(n => n?.snapshot?.factory),
          ]),
          ...(state.devs || []).flatMap(d => [
            d?.factory && d.factory !== '待定' ? d.factory : '',
            ...(d?.values?.factories || []),
            ...(d?.trimTasks || []).map(t => t?.supplierName),
            ...(((d?.closure as any)?.taskResolutions as Array<{ factory?: string }> | undefined) || []).map(tr => tr?.factory),
          ]),
          ...(state.fabrics || []).flatMap(f => (f?.candidates || []).map(c => c?.supplier)),
          ...(state.fulfillment?.purchases || []).flatMap(p => [
            p?.supplier,
            p?.transferredTo?.supplier,
            p?.transferredFrom?.supplier,
            ...(p?.revisionHistory || []).map(rev => rev?.snapshot?.supplier),
          ]),
          ...(state.fulfillment?.receipts || []).flatMap(rc => [rc?.materialDelivery?.supplier, (rc?.materialDelivery as any)?.supplierName]),
          ...(state.fulfillment?.stockMovements || []).flatMap(mv => [mv?.materialDelivery?.supplier, (mv?.materialDelivery as any)?.supplierName]),
          ...(state.rfqs || []).flatMap(r => [
            ...(r?.quotes || []).flatMap((q: any) => [q?.supplier, q?.supplierName]),
            (r?.award as any)?.supplier,
          ]),
          ...(state.productions || []).map(p => p?.factory),
          ...(state.fulfillment?.productionFacts || []).flatMap((f: any) => [
            f?.factory,
            ...(f?.intakes || []).map((it: any) => it?.scope?.factory),
          ]),
          ...(state.fulfillment?.qcTasks || []).flatMap(t => [
            t?.factory,
            ...(t?.dispositions || []).map((d: any) => d?.factory),
          ]),
          ...(state.payables?.bills || []).map(b => b?.supplier),
          ...(state.payables?.settlements || []).map(s => s?.supplier),
          ...(state.payables?.requests || []).flatMap(r => [r?.supplier, r?.payee?.accountName]),
          ...(state.payables?.payments || []).map(p => p?.supplier),
          ...(state.payables?.plans || []).map(p => p?.supplier),
          ...(state.payables?.deductions || []).map(d => d?.supplier),
          ...(state.payables?.prepaymentMoves || []).map(m => m?.supplier),
          ...(state.fulfillment?.customs || []).map(c => c?.broker),
          ...(((state as any).payments as Array<Record<string, any>> | undefined) || []).flatMap(p => [p?.supplier, p?.payee]),
        ]
          .map(v => (typeof v === 'string' ? v.trim() : ''))
          .filter(v => Boolean(v) && !activeCustNameSet.has(v)),
      ),
    ].sort((a, b) => b.length - a.length);
    const redactSupStr = (val: string | undefined) => (typeof val === 'string' && val ? replaceKnownSupplierNames(val, allSupplierNames) : val);
    if (next.versions?.length) {
      next.versions = next.versions.map(v => ({
        ...v,
        factoryId: '',
        factory: v.factory ? PROCUREMENT_PRICE_MASKED_TEXT : '',
        ...(Array.isArray(v.stages)
          ? {
              stages: v.stages.map(st => ({
                process: st.process,
                factoryId: '',
                factory: st.factory ? PROCUREMENT_PRICE_MASKED_TEXT : '',
              })),
            }
          : {}),
        ...(Array.isArray(v.stageHandovers)
          ? {
              stageHandovers: v.stageHandovers.map(h => (
                typeof h.note === 'string' ? { ...h, note: redactSupStr(h.note)! } : h
              )),
            }
          : {}),
        ...(Array.isArray(v.notices)
          ? {
              notices: v.notices.map(n => ({
                ...n,
                fileId: '',
                ...(n.snapshot
                  ? {
                      snapshot: {
                        ...n.snapshot,
                        factory: PROCUREMENT_PRICE_MASKED_TEXT,
                        ...(typeof n.snapshot.stageChain === 'string' ? { stageChain: redactSupStr(n.snapshot.stageChain) } : {}),
                      },
                    }
                  : {}),
              })),
            }
          : {}),
      }));
    }
    if (next.rounds?.length) {
      next.rounds = next.rounds.map(r => ({
        ...r,
        factories: [],
        ...('factoryIds' in r ? { factoryIds: [] } : {}),
        ...(Array.isArray(r.stages)
          ? {
              stages: r.stages.map(st => ({
                process: st.process,
                factoryId: '',
              })),
            }
          : {}),
      }));
    }
    if (next.devs?.length) {
      next.devs = next.devs.map(d => {
        const { factoryLetters: _dropLetters, ...restDev } = d;
        return {
          ...restDev,
          ...(d.factory && d.factory !== '待定' ? { factory: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
          ...(d.values && (d.values.factories?.length || d.values.stages?.length)
            ? {
                values: {
                  ...d.values,
                  ...(Array.isArray(d.values.factories) ? { factories: [] } : {}),
                  ...(Array.isArray(d.values.stages)
                    ? {
                        stages: d.values.stages.map(st => ({
                          process: st.process,
                          factoryId: '',
                        })),
                      }
                    : {}),
                },
              }
            : {}),
          ...((d.closure as any)?.taskResolutions?.length
            ? {
                closure: {
                  ...d.closure!,
                  taskResolutions: ((d.closure as any).taskResolutions as Array<Record<string, any>>).map(tr => ({
                    ...tr,
                    factoryId: '',
                    factory: tr.factory ? PROCUREMENT_PRICE_MASKED_TEXT : '',
                    ...(typeof tr.reason === 'string' ? { reason: redactSupStr(tr.reason) } : {}),
                  })),
                } as typeof d.closure,
              }
            : {}),
        };
      });
    }
    if (next.events?.some(e => Boolean((e as any).developmentTaskLifecycle?.factoryId))) {
      next.events = next.events.map(e => (
        (e as any).developmentTaskLifecycle?.factoryId
          ? {
              ...e,
              developmentTaskLifecycle: {
                ...(e as any).developmentTaskLifecycle,
                factoryId: '',
              },
            }
          : e
      ));
    }
    if (next.fulfillment?.purchases?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        purchases: next.fulfillment.purchases.map(p => ({
          ...p,
          supplier: PROCUREMENT_PRICE_MASKED_TEXT,
          ...(typeof p.description === 'string' ? { description: redactSupStr(p.description)! } : {}),
          ...(typeof p.destination === 'string' ? { destination: redactSupStr(p.destination)! } : {}),
          ...(typeof p.terms === 'string' ? { terms: redactSupStr(p.terms)! } : {}),
          ...(typeof p.note === 'string' ? { note: redactSupStr(p.note)! } : {}),
          ...(p.stageTerms && (p.stageTerms.deliverToSupplierId || p.stageTerms.deliverToSupplier)
            ? {
                stageTerms: {
                  ...p.stageTerms,
                  ...(p.stageTerms.deliverToSupplierId ? { deliverToSupplierId: '' } : {}),
                  ...(p.stageTerms.deliverToSupplier ? { deliverToSupplier: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                },
              }
            : {}),
          ...(p.decision && typeof p.decision.note === 'string'
            ? { decision: { ...p.decision, note: redactSupStr(p.decision.note)! } }
            : {}),
          ...(p.cancellation && typeof p.cancellation.reason === 'string'
            ? { cancellation: { ...p.cancellation, reason: redactSupStr(p.cancellation.reason)! } }
            : {}),
          ...(p.transferredTo
            ? {
                transferredTo: {
                  ...p.transferredTo,
                  supplier: PROCUREMENT_PRICE_MASKED_TEXT,
                  ...(typeof p.transferredTo.reason === 'string' ? { reason: redactSupStr(p.transferredTo.reason)! } : {}),
                },
              }
            : {}),
          ...(p.transferredFrom
            ? {
                transferredFrom: {
                  ...p.transferredFrom,
                  supplier: PROCUREMENT_PRICE_MASKED_TEXT,
                  ...(typeof p.transferredFrom.reason === 'string' ? { reason: redactSupStr(p.transferredFrom.reason)! } : {}),
                },
              }
            : {}),
          ...(p.dueChanges?.length
            ? {
                dueChanges: p.dueChanges.map(dc => ({
                  ...dc,
                  ...(typeof dc.reason === 'string' ? { reason: redactSupStr(dc.reason)! } : {}),
                })),
              }
            : {}),
          ...(p.offlineSend
            ? {
                offlineSend: {
                  ...p.offlineSend,
                  ...(typeof p.offlineSend.evidence === 'string' ? { evidence: redactSupStr(p.offlineSend.evidence)! } : {}),
                },
              }
            : {}),
          ...(p.supplierConfirmation
            ? {
                supplierConfirmation: {
                  ...p.supplierConfirmation,
                  ...(typeof p.supplierConfirmation.evidence === 'string' ? { evidence: redactSupStr(p.supplierConfirmation.evidence)! } : {}),
                },
              }
            : {}),
          ...(p.revisionHistory?.length
            ? {
                revisionHistory: p.revisionHistory.map(rev => {
                  const revAny = rev as unknown as Record<string, unknown>;
                  return {
                    ...rev,
                    ...(typeof revAny.note === 'string' ? { note: redactSupStr(revAny.note)! } : {}),
                    ...(typeof revAny.evidence === 'string' ? { evidence: redactSupStr(revAny.evidence)! } : {}),
                    ...(typeof revAny.reason === 'string' ? { reason: redactSupStr(revAny.reason)! } : {}),
                    ...(rev.snapshot
                      ? {
                          snapshot: {
                            ...rev.snapshot,
                            supplier: PROCUREMENT_PRICE_MASKED_TEXT,
                            ...(typeof rev.snapshot.description === 'string' ? { description: redactSupStr(rev.snapshot.description)! } : {}),
                            ...(typeof rev.snapshot.destination === 'string' ? { destination: redactSupStr(rev.snapshot.destination)! } : {}),
                            ...(typeof rev.snapshot.terms === 'string' ? { terms: redactSupStr(rev.snapshot.terms)! } : {}),
                            ...(typeof rev.snapshot.note === 'string' ? { note: redactSupStr(rev.snapshot.note)! } : {}),
                            ...(rev.snapshot.stageTerms && (rev.snapshot.stageTerms.deliverToSupplierId || rev.snapshot.stageTerms.deliverToSupplier)
                              ? {
                                  stageTerms: {
                                    ...rev.snapshot.stageTerms,
                                    ...(rev.snapshot.stageTerms.deliverToSupplierId ? { deliverToSupplierId: '' } : {}),
                                    ...(rev.snapshot.stageTerms.deliverToSupplier ? { deliverToSupplier: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                                  },
                                }
                              : {}),
                          },
                        }
                      : {}),
                  };
                }),
              }
            : {}),
          ...(p.amendments?.length
            ? {
                amendments: p.amendments.map(am => {
                  const amAny = am as unknown as Record<string, unknown>;
                  return {
                    ...am,
                    ...(typeof am.reason === 'string' ? { reason: redactSupStr(am.reason)! } : {}),
                    ...(typeof am.evidence === 'string' ? { evidence: redactSupStr(am.evidence)! } : {}),
                    ...(am.decision && typeof am.decision.note === 'string'
                      ? { decision: { ...am.decision, note: redactSupStr(am.decision.note)! } }
                      : {}),
                    ...(typeof amAny.note === 'string' ? { note: redactSupStr(amAny.note)! } : {}),
                  };
                }),
              }
            : {}),
          ...(p.documents?.length
            ? {
                documents: p.documents.map(doc => ({
                  ...doc,
                  ...(typeof doc.fileName === 'string' && doc.fileName
                    ? { fileName: `${(p.code || (doc as any).number || 'PO').trim()}${typeof doc.revision === 'number' && Number.isFinite(doc.revision) && doc.revision > 0 ? `-V${doc.revision}` : ''}.pdf` }
                    : {}),
                  ...(doc.snapshot
                    ? {
                        snapshot: {
                          ...doc.snapshot,
                          ...(doc.snapshot.supplier
                            ? {
                                supplier: {
                                  ...doc.snapshot.supplier,
                                  name: PROCUREMENT_PRICE_MASKED_TEXT,
                                  code: '',
                                  contact: '',
                                  phone: '',
                                  email: '',
                                  address: '',
                                },
                              }
                            : {}),
                          ...(doc.snapshot.contract
                            ? {
                                contract: {
                                  ...doc.snapshot.contract,
                                  supplierId: '',
                                  supplier: PROCUREMENT_PRICE_MASKED_TEXT,
                                  ...(typeof doc.snapshot.contract.description === 'string' ? { description: redactSupStr(doc.snapshot.contract.description)! } : {}),
                                  ...(typeof doc.snapshot.contract.destination === 'string' ? { destination: redactSupStr(doc.snapshot.contract.destination)! } : {}),
                                  ...(typeof doc.snapshot.contract.terms === 'string' ? { terms: redactSupStr(doc.snapshot.contract.terms)! } : {}),
                                  ...(typeof doc.snapshot.contract.note === 'string' ? { note: redactSupStr(doc.snapshot.contract.note)! } : {}),
                                  ...(doc.snapshot.contract.stageTerms && (doc.snapshot.contract.stageTerms.deliverToSupplierId || doc.snapshot.contract.stageTerms.deliverToSupplier)
                                    ? {
                                        stageTerms: {
                                          ...doc.snapshot.contract.stageTerms,
                                          ...(doc.snapshot.contract.stageTerms.deliverToSupplierId ? { deliverToSupplierId: '' } : {}),
                                          ...(doc.snapshot.contract.stageTerms.deliverToSupplier ? { deliverToSupplier: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                                        },
                                      }
                                    : {}),
                                },
                              }
                            : {}),
                          ...(Array.isArray(doc.snapshot.lines)
                            ? {
                                lines: doc.snapshot.lines.map(ln => ({
                                  ...ln,
                                  ...(typeof ln.description === 'string' ? { description: redactSupStr(ln.description)! } : {}),
                                  ...(typeof ln.note === 'string' ? { note: redactSupStr(ln.note)! } : {}),
                                  ...(typeof ln.stageTerms === 'string' ? { stageTerms: redactSupStr(ln.stageTerms)! } : {}),
                                })),
                              }
                            : {}),
                        },
                      }
                    : {}),
                })),
              }
            : {}),
        })),
      };
    }
    if (next.rfqs?.length) {
      next.rfqs = next.rfqs.map(r => ({
        ...r,
        supplierIds: [],
        ...(r.quotes?.length
          ? {
              quotes: r.quotes.map(q => ({
                ...q,
                supplierId: '',
                ...(typeof (q as any).supplier === 'string' ? { supplier: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                ...(typeof (q as any).supplierName === 'string' ? { supplierName: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                ...(typeof q.note === 'string' ? { note: redactSupStr(q.note)! } : {}),
              })),
            }
          : {}),
        ...(r.award
          ? {
              award: {
                ...r.award,
                supplierId: '',
                ...(typeof (r.award as any).supplier === 'string' ? { supplier: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                ...(typeof r.award.reason === 'string' ? { reason: redactSupStr(r.award.reason)! } : {}),
              },
            }
          : {}),
      }));
    }
    if (next.productions?.length) {
      next.productions = next.productions.map(prod => ({
        ...prod,
        factory: PROCUREMENT_PRICE_MASKED_TEXT,
        ...('supplierId' in prod ? { supplierId: '' } : {}),
        ...('factoryId' in prod ? { factoryId: '' } : {}),
        ...(typeof prod.risk === 'string' ? { risk: redactSupStr(prod.risk)! } : {}),
        ...(typeof (prod as any).note === 'string' ? { note: redactSupStr((prod as any).note)! } : {}),
        ...(prod.closed && typeof prod.closed.reason === 'string'
          ? { closed: { ...prod.closed, reason: redactSupStr(prod.closed.reason)! } }
          : {}),
      }));
    }
    const maskMaterialDelivery = <T extends Record<string, any> | undefined>(md: T): T => {
      if (!md || typeof md !== 'object') return md;
      return {
        ...md,
        supplierId: '',
        ...(typeof md.supplier === 'string' ? { supplier: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
        ...(typeof md.supplierName === 'string' ? { supplierName: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
        ...(md.confirmation && typeof md.confirmation.evidence === 'string'
          ? { confirmation: { ...md.confirmation, evidence: redactSupStr(md.confirmation.evidence)! } }
          : {}),
        ...(Array.isArray(md.receivingChecks)
          ? {
              receivingChecks: md.receivingChecks.map((chk: any) => (
                typeof chk?.evidence === 'string' ? { ...chk, evidence: redactSupStr(chk.evidence)! } : chk
              )),
            }
          : {}),
      };
    };
    if (next.fulfillment?.receipts?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        receipts: next.fulfillment.receipts.map(rc => ({
          ...rc,
          ...(rc.destination === 'supplier' ? { location: PROCUREMENT_PRICE_MASKED_TEXT } : (typeof rc.location === 'string' ? { location: redactSupStr(rc.location)! } : {})),
          ...(typeof rc.evidence === 'string' ? { evidence: redactSupStr(rc.evidence)! } : {}),
          ...(rc.materialDelivery ? { materialDelivery: maskMaterialDelivery(rc.materialDelivery) } : {}),
        })),
      };
    }
    if (next.fulfillment?.stockMovements?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        stockMovements: next.fulfillment.stockMovements.map(mv => ({
          ...mv,
          ...(typeof mv.location === 'string' ? { location: redactSupStr(mv.location)! } : {}),
          ...(typeof mv.note === 'string' ? { note: redactSupStr(mv.note)! } : {}),
          ...(mv.materialDelivery ? { materialDelivery: maskMaterialDelivery(mv.materialDelivery) } : {}),
        })),
      };
    }
    if (next.fulfillment?.customs?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        customs: next.fulfillment.customs.map(c => ({
          ...c,
          ...(typeof c.broker === 'string' && c.broker ? { broker: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
          ...(typeof c.note === 'string' && c.note ? { note: redactSupStr(c.note)! } : {}),
          ...(typeof c.evidence === 'string' && c.evidence ? { evidence: redactSupStr(c.evidence)! } : {}),
          ...(Array.isArray(c.amendments) && c.amendments.length
            ? {
                amendments: c.amendments.map(am => (
                  typeof am.reason === 'string' && am.reason ? { ...am, reason: redactSupStr(am.reason)! } : am
                )),
              }
            : {}),
        })),
      };
    }
    if (next.drafts?.length) {
      next.drafts = next.drafts.map(draft => {
        if (!draft?.values || typeof draft.values !== 'object') return draft;
        const vals = draft.values as Record<string, any>;
        const nextValues: Record<string, any> = {
          ...vals,
          ...(Array.isArray(vals.factories) ? { factories: [] } : {}),
          ...(typeof vals.factory === 'string' && vals.factory ? { factory: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
          ...(typeof vals.factoryId === 'string' ? { factoryId: '' } : {}),
          ...(typeof vals.supplier === 'string' && vals.supplier ? { supplier: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
          ...(typeof vals.supplierId === 'string' ? { supplierId: '' } : {}),
          ...(Array.isArray(vals.stages)
            ? {
                stages: vals.stages.map((st: any) =>
                  !st || typeof st !== 'object'
                    ? st
                    : {
                        ...st,
                        ...('factoryId' in st ? { factoryId: '' } : {}),
                        ...(typeof st.factory === 'string' && st.factory ? { factory: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                        ...('supplierId' in st ? { supplierId: '' } : {}),
                        ...(typeof st.supplier === 'string' && st.supplier ? { supplier: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                      },
                ),
              }
            : {}),
        };
        return { ...draft, values: nextValues as any };
      });
    }
    if (next.fulfillment?.samples?.length) {
      const cleanSamplePlanNode = (node: any): any => {
        if (Array.isArray(node)) return node.map(cleanSamplePlanNode);
        if (!node || typeof node !== 'object') return typeof node === 'string' ? redactSupStr(node) : node;
        const copy: Record<string, any> = {};
        for (const [k, v] of Object.entries(node)) {
          if (k === 'supplierId' || k === 'factoryId') copy[k] = '';
          else if ((k === 'supplier' || k === 'factory' || k === 'supplierName' || k === 'factoryName') && typeof v === 'string' && v) copy[k] = PROCUREMENT_PRICE_MASKED_TEXT;
          else copy[k] = cleanSamplePlanNode(v);
        }
        return copy;
      };
      next.fulfillment = {
        ...next.fulfillment,
        samples: next.fulfillment.samples.map(smp => {
          let out: any = smp;
          if (out.manualLinks && typeof out.manualLinks === 'object' && 'supplierId' in out.manualLinks) {
            out = { ...out, manualLinks: { ...out.manualLinks, supplierId: '' } };
          }
          if (out.incoming && typeof out.incoming === 'object' && out.incoming.providerKind === 'supplier') {
            out = {
              ...out,
              incoming: {
                ...out.incoming,
                ...('providerId' in out.incoming ? { providerId: '' } : {}),
                providerName: out.incoming.providerName ? PROCUREMENT_PRICE_MASKED_TEXT : '',
                contact: '',
              },
            };
          }
          const rawPlan = out.materialPlan;
          if (Array.isArray(rawPlan) || (rawPlan && typeof rawPlan === 'object')) {
            out = { ...out, materialPlan: cleanSamplePlanNode(rawPlan) };
          } else if (typeof rawPlan === 'string' && rawPlan) {
            let maskedPlan: string;
            try {
              const parsed = JSON.parse(rawPlan);
              maskedPlan = parsed && typeof parsed === 'object' ? JSON.stringify(cleanSamplePlanNode(parsed)) : redactSupStr(rawPlan)!;
            } catch {
              maskedPlan = redactSupStr(rawPlan)!;
            }
            out = { ...out, materialPlan: maskedPlan };
          }
          if (allSupplierNames.length > 0) {
            if (typeof out.location === 'string' && out.location) {
              out = { ...out, location: redactSupStr(out.location)! };
            }
            if (typeof out.note === 'string' && out.note) {
              out = { ...out, note: redactSupStr(out.note)! };
            }
            if (Array.isArray(out.positions)) {
              out = {
                ...out,
                positions: out.positions.map((pos: any) => (
                  typeof pos?.location === 'string' ? { ...pos, location: redactSupStr(pos.location)! } : pos
                )),
              };
            }
          }
          return out;
        }),
      };
    }
    if (next.fulfillment?.productionFacts?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        productionFacts: next.fulfillment.productionFacts.map((fact: any) => ({
          ...fact,
          ...(typeof fact.factory === 'string' ? { factory: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
          ...('supplierId' in fact ? { supplierId: '' } : {}),
          ...('factoryId' in fact ? { factoryId: '' } : {}),
          ...(fact.release && typeof fact.release.note === 'string'
            ? { release: { ...fact.release, note: redactSupStr(fact.release.note) } }
            : {}),
          ...(fact.completion && typeof fact.completion.evidence === 'string'
            ? { completion: { ...fact.completion, evidence: redactSupStr(fact.completion.evidence) } }
            : {}),
          ...(Array.isArray(fact.observations)
            ? {
                observations: fact.observations.map((obs: any) => ({
                  ...obs,
                  ...(typeof obs?.sourceName === 'string' ? { sourceName: redactSupStr(obs.sourceName) } : {}),
                  ...(typeof obs?.evidence === 'string' ? { evidence: redactSupStr(obs.evidence) } : {}),
                })),
              }
            : {}),
          ...(Array.isArray(fact.intakes)
            ? {
                intakes: fact.intakes.map((it: any) => ({
                  ...it,
                  ...(it?.scope && typeof it.scope === 'object'
                    ? { scope: { ...it.scope, ...(typeof it.scope.factory === 'string' ? { factory: PROCUREMENT_PRICE_MASKED_TEXT } : {}) } }
                    : {}),
                  ...(it?.snapshot && typeof it.snapshot === 'object'
                    ? {
                        snapshot: {
                          ...it.snapshot,
                          ...(typeof it.snapshot.sourceName === 'string' ? { sourceName: redactSupStr(it.snapshot.sourceName) } : {}),
                          ...(typeof it.snapshot.evidence === 'string' ? { evidence: redactSupStr(it.snapshot.evidence) } : {}),
                        },
                      }
                    : {}),
                })),
              }
            : {}),
        })),
      };
    }
    if (next.market?.quotations?.some(q => q.costingSnapshots?.length)) {
      next.market = {
        ...next.market,
        quotations: next.market.quotations.map(q => (
          q.costingSnapshots?.length
            ? {
                ...q,
                costingSnapshots: q.costingSnapshots.map(s => {
                  const ownSupName = typeof s.supplier?.name === 'string' && s.supplier.name.trim().length >= 2 ? s.supplier.name.trim() : '';
                  const redactSnap = (raw: unknown): string | undefined => {
                    if (typeof raw !== 'string') return undefined;
                    let out = redactSupStr(raw) ?? raw;
                    if (ownSupName) out = replaceKnownPartyNames(out, [ownSupName]);
                    return out;
                  };
                  const rawInput = s.input as Record<string, any> | undefined;
                  let nextInput: any = s.input;
                  if (rawInput && typeof rawInput === 'object') {
                    const { supplierId: _sid, ...restInput } = rawInput;
                    nextInput = {
                      ...restInput,
                      ...(typeof restInput.basis === 'string' ? { basis: redactSnap(restInput.basis) } : {}),
                      ...(typeof restInput.sourceTerms === 'string' ? { sourceTerms: redactSnap(restInput.sourceTerms) } : {}),
                      ...(typeof restInput.strategyBasis === 'string' ? { strategyBasis: redactSnap(restInput.strategyBasis) } : {}),
                      ...(typeof restInput.sourceSpecification === 'string' ? { sourceSpecification: redactSnap(restInput.sourceSpecification) } : {}),
                      ...(restInput.conversion && typeof restInput.conversion === 'object' && typeof restInput.conversion.basis === 'string'
                        ? { conversion: { ...restInput.conversion, basis: redactSnap(restInput.conversion.basis) } }
                        : {}),
                      ...(Array.isArray(restInput.components)
                        ? {
                            components: restInput.components.map((c: any) => !c || typeof c !== 'object' ? c : {
                              ...c,
                              ...(typeof c.description === 'string' ? { description: redactSnap(c.description) } : {}),
                              ...(typeof c.basis === 'string' ? { basis: redactSnap(c.basis) } : {}),
                            }),
                          }
                        : {}),
                    };
                  }
                  const rawResult = s.result as Record<string, any> | undefined;
                  const nextResult = rawResult && typeof rawResult === 'object' && Array.isArray(rawResult.components)
                    ? {
                        ...rawResult,
                        components: rawResult.components.map((c: any) => !c || typeof c !== 'object' ? c : {
                          ...c,
                          ...(typeof c.description === 'string' ? { description: redactSnap(c.description) } : {}),
                          ...(typeof c.basis === 'string' ? { basis: redactSnap(c.basis) } : {}),
                        }),
                      }
                    : s.result;
                  const rawTarget = (s as any).target as Record<string, any> | undefined;
                  const nextTarget = rawTarget && typeof rawTarget === 'object'
                    ? {
                        ...rawTarget,
                        ...(typeof rawTarget.deliveryTerms === 'string' ? { deliveryTerms: redactSnap(rawTarget.deliveryTerms) } : {}),
                        ...(typeof rawTarget.paymentTerms === 'string' ? { paymentTerms: redactSnap(rawTarget.paymentTerms) } : {}),
                        ...(rawTarget.line && typeof rawTarget.line === 'object'
                          ? {
                              line: {
                                ...rawTarget.line,
                                ...(typeof rawTarget.line.name === 'string' ? { name: redactSnap(rawTarget.line.name) } : {}),
                                ...(typeof rawTarget.line.specification === 'string' ? { specification: redactSnap(rawTarget.line.specification) } : {}),
                              },
                            }
                          : {}),
                      }
                    : (s as any).target;
                  const rawHist = s.historyEvidence as Record<string, any> | undefined;
                  const nextHist = rawHist && typeof rawHist === 'object'
                    ? {
                        ...rawHist,
                        ...(typeof rawHist.reason === 'string' ? { reason: redactSnap(rawHist.reason) } : {}),
                        ...(rawHist.source && typeof rawHist.source === 'object'
                          ? {
                              source: {
                                ...rawHist.source,
                                ...(typeof rawHist.source.deliveryTerms === 'string' ? { deliveryTerms: redactSnap(rawHist.source.deliveryTerms) } : {}),
                                ...(typeof rawHist.source.paymentTerms === 'string' ? { paymentTerms: redactSnap(rawHist.source.paymentTerms) } : {}),
                                ...(typeof rawHist.source.deliveryEvidence === 'string' ? { deliveryEvidence: redactSnap(rawHist.source.deliveryEvidence) } : {}),
                                ...(typeof rawHist.source.responseEvidence === 'string' ? { responseEvidence: redactSnap(rawHist.source.responseEvidence) } : {}),
                                ...(rawHist.source.line && typeof rawHist.source.line === 'object'
                                  ? {
                                      line: {
                                        ...rawHist.source.line,
                                        ...(typeof rawHist.source.line.name === 'string' ? { name: redactSnap(rawHist.source.line.name) } : {}),
                                        ...(typeof rawHist.source.line.specification === 'string' ? { specification: redactSnap(rawHist.source.line.specification) } : {}),
                                        ...(rawHist.source.line.skipped && typeof rawHist.source.line.skipped === 'object' && typeof rawHist.source.line.skipped.reason === 'string'
                                          ? { skipped: { ...rawHist.source.line.skipped, reason: redactSnap(rawHist.source.line.skipped.reason) } }
                                          : {}),
                                      },
                                    }
                                  : {}),
                                ...(rawHist.source.costing && typeof rawHist.source.costing === 'object' && typeof rawHist.source.costing.basis === 'string'
                                  ? { costing: { ...rawHist.source.costing, basis: redactSnap(rawHist.source.costing.basis) } }
                                  : {}),
                                ...(Array.isArray(rawHist.source.feedback)
                                  ? {
                                      feedback: rawHist.source.feedback.map((fb: any) => !fb || typeof fb !== 'object' ? fb : {
                                        ...fb,
                                        ...(fb.input && typeof fb.input === 'object'
                                          ? {
                                              input: {
                                                ...fb.input,
                                                ...(typeof fb.input.evidence === 'string' ? { evidence: redactSnap(fb.input.evidence) } : {}),
                                                ...(typeof fb.input.reasonDetail === 'string' ? { reasonDetail: redactSnap(fb.input.reasonDetail) } : {}),
                                                ...(typeof fb.input.requestedTerms === 'string' ? { requestedTerms: redactSnap(fb.input.requestedTerms) } : {}),
                                                ...(typeof fb.input.correctionReason === 'string' ? { correctionReason: redactSnap(fb.input.correctionReason) } : {}),
                                                ...(typeof fb.input.nextAction === 'string' ? { nextAction: redactSnap(fb.input.nextAction) } : {}),
                                                ...(Array.isArray(fb.input.lines)
                                                  ? {
                                                      lines: fb.input.lines.map((fl: any) => fl && typeof fl === 'object' && typeof fl.conditions === 'string'
                                                        ? { ...fl, conditions: redactSnap(fl.conditions) }
                                                        : fl),
                                                    }
                                                  : {}),
                                              },
                                            }
                                          : {}),
                                        ...(fb.target && typeof fb.target === 'object' && Array.isArray(fb.target.lines)
                                          ? {
                                              target: {
                                                ...fb.target,
                                                lines: fb.target.lines.map((tl: any) => !tl || typeof tl !== 'object' ? tl : {
                                                  ...tl,
                                                  ...(typeof tl.name === 'string' ? { name: redactSnap(tl.name) } : {}),
                                                  ...(typeof tl.specification === 'string' ? { specification: redactSnap(tl.specification) } : {}),
                                                }),
                                              },
                                            }
                                          : {}),
                                      }),
                                    }
                                  : {}),
                              },
                            }
                          : {}),
                      }
                    : s.historyEvidence;
                  const nextFiles = Array.isArray(s.files)
                    ? s.files.map((f: any) => f && typeof f === 'object' && typeof f.name === 'string' ? { ...f, name: redactSnap(f.name) } : f)
                    : s.files;
                  return {
                    ...s,
                    supplier: null,
                    input: nextInput as typeof s.input,
                    result: nextResult as typeof s.result,
                    ...((s as any).target !== undefined ? { target: nextTarget } : {}),
                    ...(s.historyEvidence !== undefined ? { historyEvidence: nextHist as typeof s.historyEvidence } : {}),
                    ...(s.files !== undefined ? { files: nextFiles as typeof s.files } : {}),
                  };
                }),
              }
            : q
        )),
      };
    }
    const maskQcReportRecord = (rep: any, redact: (raw: unknown) => string | undefined) => ({
      ...rep,
      ...(typeof rep?.location === 'string' ? { location: redact(rep.location) } : {}),
      ...(typeof rep?.report === 'string' ? { report: redact(rep.report) } : {}),
      ...(typeof rep?.opinion === 'string' ? { opinion: redact(rep.opinion) } : {}),
      ...(typeof rep?.summary === 'string' ? { summary: redact(rep.summary) } : {}),
      ...(typeof rep?.note === 'string' ? { note: redact(rep.note) } : {}),
      ...(rep?.aql && typeof rep.aql === 'object' && typeof rep.aql.defects === 'string'
        ? { aql: { ...rep.aql, defects: redact(rep.aql.defects) } }
        : {}),
      ...(rep?.garmentChecks && typeof rep.garmentChecks === 'object' && typeof rep.garmentChecks.note === 'string'
        ? { garmentChecks: { ...rep.garmentChecks, note: redact(rep.garmentChecks.note) } }
        : {}),
      ...(rep?.fabricInspection && typeof rep.fabricInspection === 'object' && rep.fabricInspection.lab && typeof rep.fabricInspection.lab === 'object'
        ? {
            fabricInspection: {
              ...rep.fabricInspection,
              lab: {
                ...rep.fabricInspection.lab,
                ...(typeof rep.fabricInspection.lab.shade === 'string' ? { shade: redact(rep.fabricInspection.lab.shade) } : {}),
                ...(typeof rep.fabricInspection.lab.colourfastness === 'string' ? { colourfastness: redact(rep.fabricInspection.lab.colourfastness) } : {}),
              },
            },
          }
        : {}),
      ...(Array.isArray(rep?.sizeChecks)
        ? {
            sizeChecks: rep.sizeChecks.map((sc: any) => !sc || typeof sc !== 'object' ? sc : {
              ...sc,
              ...(typeof sc.evidence === 'string' ? { evidence: redact(sc.evidence) } : {}),
            }),
          }
        : {}),
      ...(Array.isArray(rep?.defects)
        ? {
            defects: rep.defects.map((df: any) => !df || typeof df !== 'object' ? df : {
              ...df,
              ...(typeof df.location === 'string' ? { location: redact(df.location) } : {}),
              ...(typeof df.note === 'string' ? { note: redact(df.note) } : {}),
              ...(typeof df.description === 'string' ? { description: redact(df.description) } : {}),
            }),
          }
        : {}),
    });
    if (next.fulfillment?.qcTasks?.length || next.fulfillment?.qcReports?.length) {
      const taskFactoriesById = new Map<string, string[]>();
      for (const rawTask of state.fulfillment?.qcTasks || []) {
        if (!rawTask?.id) continue;
        const factories: string[] = [];
        if (typeof rawTask.factory === 'string' && rawTask.factory.trim().length >= 2) factories.push(rawTask.factory.trim());
        for (const d of rawTask.dispositions || []) {
          if (typeof (d as any)?.factory === 'string' && (d as any).factory.trim().length >= 2) factories.push((d as any).factory.trim());
        }
        if (factories.length) taskFactoriesById.set(rawTask.id, [...new Set(factories)]);
      }
      next.fulfillment = {
        ...next.fulfillment,
        ...(next.fulfillment.qcTasks?.length
          ? {
              qcTasks: next.fulfillment.qcTasks.map(t => {
                const taskFactories = taskFactoriesById.get(t.id) || [];
                const redactTask = (raw: unknown): string | undefined => {
                  if (typeof raw !== 'string') return undefined;
                  let out = redactSupStr(raw) ?? raw;
                  if (taskFactories.length) out = replaceKnownPartyNames(out, taskFactories);
                  return out;
                };
                return {
                  ...t,
                  factory: PROCUREMENT_PRICE_MASKED_TEXT,
                  ...('contact' in t && typeof (t as any).contact === 'string' ? { contact: '' } : {}),
                  ...('location' in t && typeof (t as any).location === 'string' ? { location: redactTask((t as any).location) } : {}),
                  ...((t as any).businessConfirmation && typeof (t as any).businessConfirmation === 'object' && typeof (t as any).businessConfirmation.note === 'string'
                    ? { businessConfirmation: { ...(t as any).businessConfirmation, note: redactTask((t as any).businessConfirmation.note) } }
                    : {}),
                  ...((t as any).businessContinued && typeof (t as any).businessContinued === 'object' && typeof (t as any).businessContinued.note === 'string'
                    ? { businessContinued: { ...(t as any).businessContinued, note: redactTask((t as any).businessContinued.note) } }
                    : {}),
                  ...(Array.isArray((t as any).businessHistory)
                    ? {
                        businessHistory: (t as any).businessHistory.map((h: any) => !h || typeof h !== 'object' ? h : {
                          ...h,
                          ...(h.confirmation && typeof h.confirmation === 'object' && typeof h.confirmation.note === 'string'
                            ? { confirmation: { ...h.confirmation, note: redactTask(h.confirmation.note) } }
                            : {}),
                          ...(h.continued && typeof h.continued === 'object' && typeof h.continued.note === 'string'
                            ? { continued: { ...h.continued, note: redactTask(h.continued.note) } }
                            : {}),
                        }),
                      }
                    : {}),
                  ...(t.dispositions?.length
                    ? {
                        dispositions: t.dispositions.map(d => ({
                          ...d,
                          ...(typeof (d as any).factory === 'string' ? { factory: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                          ...(typeof d.note === 'string' ? { note: redactTask(d.note)! } : {}),
                        })),
                      }
                    : {}),
                };
              }),
            }
          : {}),
        ...(next.fulfillment.qcReports?.length
          ? {
              qcReports: next.fulfillment.qcReports.map((rep: any) => {
                const linkedFactories = typeof rep?.taskId === 'string' ? (taskFactoriesById.get(rep.taskId) || []) : [];
                const redactRep = (raw: unknown): string | undefined => {
                  if (typeof raw !== 'string') return undefined;
                  let out = redactSupStr(raw) ?? raw;
                  if (linkedFactories.length) out = replaceKnownPartyNames(out, linkedFactories);
                  return out;
                };
                return maskQcReportRecord(rep, redactRep);
              }),
            }
          : {}),
      };
    }
    if (next.payables) {
      next.payables = {
        ...next.payables,
        ...(next.payables.bills?.length
          ? {
              bills: next.payables.bills.map(b => ({
                ...b,
                supplier: PROCUREMENT_PRICE_MASKED_TEXT,
                ...(typeof b.note === 'string' ? { note: redactSupStr(b.note)! } : {}),
                ...(typeof (b as any).reason === 'string' ? { reason: redactSupStr((b as any).reason)! } : {}),
                ...((b as any).voided && typeof (b as any).voided === 'object' && typeof (b as any).voided.reason === 'string'
                  ? { voided: { ...(b as any).voided, reason: redactSupStr((b as any).voided.reason)! } }
                  : {}),
                ...((b as any).reversed && typeof (b as any).reversed === 'object' && typeof (b as any).reversed.reason === 'string'
                  ? { reversed: { ...(b as any).reversed, reason: redactSupStr((b as any).reversed.reason)! } }
                  : {}),
                ...(Array.isArray((b as any).invoiceTypeHistory)
                  ? {
                      invoiceTypeHistory: (b as any).invoiceTypeHistory.map((h: any) =>
                        h && typeof h === 'object' && typeof h.reason === 'string'
                          ? { ...h, reason: redactSupStr(h.reason)! }
                          : h,
                      ),
                    }
                  : {}),
              })),
            }
          : {}),
        ...(next.payables.settlements?.length
          ? {
              settlements: next.payables.settlements.map(s => ({
                ...s,
                supplier: PROCUREMENT_PRICE_MASKED_TEXT,
                ...(typeof s.note === 'string' ? { note: redactSupStr(s.note) } : {}),
                ...((s as any).confirmation && typeof (s as any).confirmation === 'object' && typeof (s as any).confirmation.note === 'string'
                  ? { confirmation: { ...(s as any).confirmation, note: redactSupStr((s as any).confirmation.note)! } }
                  : {}),
                ...((s as any).reversed && typeof (s as any).reversed === 'object' && typeof (s as any).reversed.reason === 'string'
                  ? { reversed: { ...(s as any).reversed, reason: redactSupStr((s as any).reversed.reason)! } }
                  : {}),
              })),
            }
          : {}),
        ...(next.payables.requests?.length
          ? {
              requests: next.payables.requests.map(r => ({
                ...r,
                supplier: PROCUREMENT_PRICE_MASKED_TEXT,
                ...(r.payee ? { payee: { ...r.payee, accountName: PROCUREMENT_PRICE_MASKED_TEXT } } : {}),
                ...(Array.isArray(r.snapshot)
                  ? {
                      snapshot: r.snapshot.map(entry => {
                        if (!entry || typeof entry.value !== 'string') return entry;
                        if (entry.label === '供应商') return { ...entry, value: PROCUREMENT_PRICE_MASKED_TEXT };
                        return { ...entry, value: redactSupStr(entry.value)! };
                      }),
                    }
                  : {}),
                ...(typeof r.reason === 'string' ? { reason: redactSupStr(r.reason)! } : {}),
                ...(typeof (r as any).note === 'string' ? { note: redactSupStr((r as any).note)! } : {}),
                ...((r as any).decision && typeof (r as any).decision === 'object' && typeof (r as any).decision.note === 'string'
                  ? { decision: { ...(r as any).decision, note: redactSupStr((r as any).decision.note)! } }
                  : {}),
                ...((r as any).reversed && typeof (r as any).reversed === 'object' && typeof (r as any).reversed.reason === 'string'
                  ? { reversed: { ...(r as any).reversed, reason: redactSupStr((r as any).reversed.reason)! } }
                  : {}),
                ...((r as any).cancelled && typeof (r as any).cancelled === 'object' && typeof (r as any).cancelled.reason === 'string'
                  ? { cancelled: { ...(r as any).cancelled, reason: redactSupStr((r as any).cancelled.reason)! } }
                  : {}),
                ...(Array.isArray((r as any).approvals)
                  ? {
                      approvals: (r as any).approvals.map((a: any) =>
                        a && typeof a === 'object' && typeof a.note === 'string'
                          ? { ...a, note: redactSupStr(a.note)! }
                          : a,
                      ),
                    }
                  : {}),
              })),
            }
          : {}),
        ...(next.payables.payments?.length
          ? {
              payments: next.payables.payments.map(p => ({
                ...p,
                supplier: PROCUREMENT_PRICE_MASKED_TEXT,
                ...(typeof p.note === 'string' ? { note: redactSupStr(p.note) } : {}),
                ...(typeof (p as any).reason === 'string' ? { reason: redactSupStr((p as any).reason)! } : {}),
                ...((p as any).reversed && typeof (p as any).reversed === 'object' && typeof (p as any).reversed.reason === 'string'
                  ? { reversed: { ...(p as any).reversed, reason: redactSupStr((p as any).reversed.reason)! } }
                  : {}),
              })),
            }
          : {}),
        ...(next.payables.plans?.length
          ? {
              plans: next.payables.plans.map(p => ({
                ...p,
                supplier: PROCUREMENT_PRICE_MASKED_TEXT,
                ...(typeof p.note === 'string' ? { note: redactSupStr(p.note) } : {}),
                ...(typeof (p as any).reason === 'string' ? { reason: redactSupStr((p as any).reason)! } : {}),
              })),
            }
          : {}),
        ...(next.payables.deductions?.length
          ? {
              deductions: next.payables.deductions.map(d => ({
                ...d,
                supplier: PROCUREMENT_PRICE_MASKED_TEXT,
                ...(typeof d.note === 'string' ? { note: redactSupStr(d.note)! } : {}),
                ...(typeof (d as any).reason === 'string' ? { reason: redactSupStr((d as any).reason)! } : {}),
                ...(d.reversed && typeof d.reversed.reason === 'string'
                  ? { reversed: { ...d.reversed, reason: redactSupStr(d.reversed.reason)! } }
                  : {}),
              })),
            }
          : {}),
        ...(next.payables.prepaymentMoves?.length
          ? {
              prepaymentMoves: next.payables.prepaymentMoves.map(m => ({
                ...m,
                supplier: PROCUREMENT_PRICE_MASKED_TEXT,
                ...(typeof m.reason === 'string' ? { reason: redactSupStr(m.reason)! } : {}),
                ...(typeof (m as any).note === 'string' ? { note: redactSupStr((m as any).note)! } : {}),
                ...(m.reversed && typeof m.reversed.reason === 'string'
                  ? { reversed: { ...m.reversed, reason: redactSupStr(m.reversed.reason)! } }
                  : {}),
              })),
            }
          : {}),
      };
    }
    if (Array.isArray(next.partialPayableBills) && next.partialPayableBills.length > 0) {
      next.partialPayableBills = next.partialPayableBills.map(b => ({
        ...b,
        supplier: PROCUREMENT_PRICE_MASKED_TEXT,
      }));
    }
    if (next.orderCosts?.expenses?.length) {
      next.orderCosts = {
        ...next.orderCosts,
        expenses: next.orderCosts.expenses.map(exp => ({
          ...exp,
          ...(typeof exp.vendor === 'string' && exp.vendor ? { vendor: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
          ...(typeof exp.ref === 'string' ? { ref: redactSupStr(exp.ref)! } : {}),
          ...(typeof exp.note === 'string' ? { note: redactSupStr(exp.note)! } : {}),
          ...(exp.voided && typeof exp.voided.reason === 'string'
            ? { voided: { ...exp.voided, reason: redactSupStr(exp.voided.reason)! } }
            : {}),
        })),
      };
    }
    if (Array.isArray((next as any).payments) && ((next as any).payments as Array<Record<string, any>>).length > 0) {
      (next as any).payments = ((next as any).payments as Array<Record<string, any>>).map(p => ({
        ...p,
        ...('supplierId' in p ? { supplierId: '' } : {}),
        ...(typeof p.supplier === 'string' ? { supplier: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
        ...(typeof p.payee === 'string' ? { payee: redactSupStr(p.payee) } : {}),
        ...(typeof p.ref === 'string' ? { ref: redactSupStr(p.ref) } : {}),
        ...(typeof p.note === 'string' ? { note: redactSupStr(p.note) } : {}),
      }));
    }
    if (Array.isArray(next.receipts) && next.receipts.length > 0) {
      next.receipts = next.receipts.map(r => ({
        ...r,
        ...(typeof r.payer === 'string' ? { payer: redactSupStr(r.payer)! } : {}),
        ...(typeof r.ref === 'string' ? { ref: redactSupStr(r.ref)! } : {}),
      }));
    }
    if (Array.isArray(next.partialReceipts) && next.partialReceipts.length > 0) {
      next.partialReceipts = next.partialReceipts.map(r => ({
        ...r,
        ...(typeof r.payer === 'string' ? { payer: redactSupStr(r.payer)! } : {}),
        ...(typeof (r as any).ref === 'string' ? { ref: redactSupStr((r as any).ref)! } : {}),
      }));
    }
    if (next.platform?.claims?.length) {
      next.platform = {
        ...next.platform,
        claims: next.platform.claims.map(c => {
          const coord = c.coordination;
          return {
            ...c,
            ...(typeof c.problem === 'string' ? { problem: redactSupStr(c.problem)! } : {}),
            ...(Array.isArray(c.dispositions) && c.dispositions.length > 0
              ? {
                  dispositions: c.dispositions.map(d => (
                    typeof d.basis === 'string' ? { ...d, basis: redactSupStr(d.basis)! } : d
                  )),
                }
              : {}),
            ...(coord && (coord.notices?.length || coord.verifications?.length || coord.recoveries?.length)
              ? {
                  coordination: {
                    ...coord,
                    notices: (coord.notices || []).map(n => ({
                      ...n,
                      supplierId: '',
                      supplierName: PROCUREMENT_PRICE_MASKED_TEXT,
                      ...(Array.isArray((n as { fileIds?: unknown }).fileIds) ? { fileIds: [] } : {}),
                      ...(typeof n.factoryChannel === 'string' && n.factoryChannel ? { factoryChannel: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                      ...(typeof n.note === 'string' ? { note: redactSupStr(n.note)! } : {}),
                      ...(typeof n.factoryNote === 'string' ? { factoryNote: redactSupStr(n.factoryNote) } : {}),
                      ...(typeof n.internalNote === 'string' ? { internalNote: redactSupStr(n.internalNote) } : {}),
                    })),
                    verifications: (coord.verifications || []).map(v => ({
                      ...v,
                      ...(typeof v.factoryResponse === 'string' ? { factoryResponse: redactSupStr(v.factoryResponse)! } : {}),
                      ...(typeof v.scope === 'string' ? { scope: redactSupStr(v.scope)! } : {}),
                      ...(typeof v.mitigation === 'string' ? { mitigation: redactSupStr(v.mitigation)! } : {}),
                    })),
                    recoveries: (coord.recoveries || []).map(r => ({
                      ...r,
                      supplierId: '',
                      supplierName: PROCUREMENT_PRICE_MASKED_TEXT,
                      ...(Array.isArray((r as { fileIds?: unknown }).fileIds) ? { fileIds: [] } : {}),
                      ...(typeof r.basis === 'string' ? { basis: redactSupStr(r.basis)! } : {}),
                      ...(typeof r.agreedNote === 'string' ? { agreedNote: redactSupStr(r.agreedNote) } : {}),
                      ...(typeof r.waiveReason === 'string' ? { waiveReason: redactSupStr(r.waiveReason) } : {}),
                      ...(typeof r.settledRef === 'string' ? { settledRef: redactSupStr(r.settledRef) } : {}),
                      ...(Array.isArray(r.settlements)
                        ? {
                            settlements: r.settlements.map(st => ({
                              ...st,
                              ...(Array.isArray((st as { fileIds?: unknown }).fileIds) ? { fileIds: [] } : {}),
                              ...(typeof st.payerBasis === 'string' ? { payerBasis: redactSupStr(st.payerBasis) } : {}),
                              ...(typeof st.reference === 'string' ? { reference: redactSupStr(st.reference) } : {}),
                              ...(st.reversed && typeof st.reversed.reason === 'string'
                                ? { reversed: { ...st.reversed, reason: redactSupStr(st.reversed.reason)! } }
                                : {}),
                            })),
                          }
                        : {}),
                      ...(Array.isArray(r.events)
                        ? { events: r.events.map(ev => (typeof ev?.note === 'string' ? { ...ev, note: redactSupStr(ev.note)! } : ev)) }
                        : {}),
                    })),
                  },
                }
              : {}),
          };
        }),
      };
    }
    if (next.platform?.claimGoods?.some(g => g.repairDispatches?.length || g.repairs?.length || g.events?.length)) {
      next.platform = {
        ...next.platform,
        claimGoods: next.platform.claimGoods.map(g => {
          if (!g.repairDispatches?.length && !g.repairs?.length && !g.events?.length) return g;
          return {
            ...g,
            ...(Array.isArray(g.repairDispatches)
              ? {
                  repairDispatches: g.repairDispatches.map(d => ({
                    ...d,
                    supplierId: '',
                    supplierName: PROCUREMENT_PRICE_MASKED_TEXT,
                    ...(Array.isArray(d.fileIds) ? { fileIds: [] } : {}),
                    ...(typeof d.warehouseName === 'string' ? { warehouseName: redactSupStr(d.warehouseName)! } : {}),
                    ...(typeof (d as { originWarehouseName?: unknown }).originWarehouseName === 'string' ? { originWarehouseName: redactSupStr((d as { originWarehouseName: string }).originWarehouseName)! } : {}),
                    ...(typeof (d as { originLocation?: unknown }).originLocation === 'string' ? { originLocation: redactSupStr((d as { originLocation: string }).originLocation)! } : {}),
                    ...(typeof d.address === 'string' ? { address: redactSupStr(d.address)! } : {}),
                    ...(typeof d.recipient === 'string' ? { recipient: redactSupStr(d.recipient)! } : {}),
                    ...(typeof d.basis === 'string' ? { basis: redactSupStr(d.basis)! } : {}),
                    ...(typeof (d as { location?: unknown }).location === 'string' ? { location: redactSupStr((d as { location: string }).location)! } : {}),
                    ...(typeof (d as { reference?: unknown }).reference === 'string' ? { reference: redactSupStr((d as { reference: string }).reference)! } : {}),
                    ...(d.returned
                      ? {
                          returned: {
                            ...d.returned,
                            ...(Array.isArray(d.returned.fileIds) ? { fileIds: [] } : {}),
                            ...(typeof d.returned.warehouseName === 'string' ? { warehouseName: redactSupStr(d.returned.warehouseName)! } : {}),
                            ...(typeof d.returned.recipient === 'string' ? { recipient: redactSupStr(d.returned.recipient)! } : {}),
                            ...(typeof d.returned.basis === 'string' ? { basis: redactSupStr(d.returned.basis)! } : {}),
                            ...(typeof (d.returned as { location?: unknown }).location === 'string' ? { location: redactSupStr((d.returned as { location: string }).location)! } : {}),
                            ...(typeof (d.returned as { reference?: unknown }).reference === 'string' ? { reference: redactSupStr((d.returned as { reference: string }).reference)! } : {}),
                          },
                        }
                      : {}),
                  })),
                }
              : {}),
            ...(Array.isArray(g.repairs)
              ? {
                  repairs: g.repairs.map(r => ({
                    ...r,
                    supplierId: '',
                    supplierName: PROCUREMENT_PRICE_MASKED_TEXT,
                    ...(Array.isArray(r.fileIds) ? { fileIds: [] } : {}),
                    ...(typeof r.place === 'string' ? { place: redactSupStr(r.place)! } : {}),
                    ...(typeof r.technician === 'string' ? { technician: redactSupStr(r.technician)! } : {}),
                    ...(typeof r.basis === 'string' ? { basis: redactSupStr(r.basis)! } : {}),
                    ...(r.qc
                      ? {
                          qc: {
                            ...r.qc,
                            ...(typeof r.qc.basis === 'string' ? { basis: redactSupStr(r.qc.basis)! } : {}),
                          },
                        }
                      : {}),
                  })),
                }
              : {}),
            ...(Array.isArray(g.events)
              ? {
                  events: g.events.map(ev => (
                    typeof ev?.basis === 'string' ? { ...ev, basis: redactSupStr(ev.basis)! } : ev
                  )),
                }
              : {}),
          };
        }),
      };
    }
    if (next.exportRebate?.claims?.some(c => c.lines?.length)) {
      next.exportRebate = {
        ...next.exportRebate,
        claims: next.exportRebate.claims.map(c => (
          c.lines?.length
            ? { ...c, lines: c.lines.map(l => ({ ...l, supplier: PROCUREMENT_PRICE_MASKED_TEXT })) }
            : c
        )),
      };
    }
    if (next.fulfillment?.warehouses?.some(w => w.custodian === 'supplier' || Boolean(w.supplierId))) {
      next.fulfillment = {
        ...next.fulfillment,
        warehouses: next.fulfillment.warehouses.map(w => (
          w.custodian === 'supplier' || Boolean(w.supplierId)
            ? {
                ...w,
                supplierId: '',
                ...(typeof w.name === 'string' && w.name.trim() ? { name: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                ...(typeof w.address === 'string' && w.address.trim() ? { address: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
              }
            : w
        )),
      };
    }
    if (allSupplierNames.length > 0 && next.fulfillment) {
      let nextFulfillment = next.fulfillment;
      if (nextFulfillment.stock?.length) {
        nextFulfillment = {
          ...nextFulfillment,
          stock: nextFulfillment.stock.map(st => ({
            ...st,
            ...(typeof st.location === 'string' ? { location: redactSupStr(st.location)! } : {}),
            ...(typeof (st as { note?: string }).note === 'string' ? { note: redactSupStr((st as { note?: string }).note)! } : {}),
            ...(st.otherReceipt && typeof st.otherReceipt === 'object'
              ? {
                  otherReceipt: {
                    ...st.otherReceipt,
                    ...(typeof st.otherReceipt.source === 'string' ? { source: redactSupStr(st.otherReceipt.source)! } : {}),
                    ...(typeof st.otherReceipt.evidence === 'string' ? { evidence: redactSupStr(st.otherReceipt.evidence)! } : {}),
                  },
                }
              : {}),
            ...(Array.isArray(st.positions)
              ? {
                  positions: st.positions.map(pos => (
                    typeof pos?.location === 'string' ? { ...pos, location: redactSupStr(pos.location)! } : pos
                  )),
                }
              : {}),
          })),
        };
      }
      if (nextFulfillment.stockMovements?.length) {
        nextFulfillment = {
          ...nextFulfillment,
          stockMovements: nextFulfillment.stockMovements.map(mv => {
            const qd = mv.quarantineDisposition;
            const cleanQd: typeof qd = qd && typeof qd === 'object'
              ? {
                  ...qd,
                  ...(typeof qd.evidence === 'string' ? { evidence: redactSupStr(qd.evidence)! } : {}),
                  ...(qd.recoveryDecision && typeof qd.recoveryDecision === 'object' && typeof qd.recoveryDecision.reason === 'string'
                    ? { recoveryDecision: { ...qd.recoveryDecision, reason: redactSupStr(qd.recoveryDecision.reason)! } }
                    : {}),
                  ...(Array.isArray(qd.recoveryHistory)
                    ? {
                        recoveryHistory: qd.recoveryHistory.map(item => (
                          item && typeof item === 'object'
                            ? {
                                ...item,
                                ...(typeof item.reason === 'string' ? { reason: redactSupStr(item.reason)! } : {}),
                                ...(typeof item.revokeReason === 'string' ? { revokeReason: redactSupStr(item.revokeReason)! } : {}),
                              }
                            : item
                        )),
                      }
                    : {}),
                  ...(Array.isArray(qd.financeReviews)
                    ? {
                        financeReviews: qd.financeReviews.map(fr => (
                          fr && typeof fr === 'object'
                            ? {
                                ...fr,
                                ...(typeof fr.evidence === 'string' ? { evidence: redactSupStr(fr.evidence)! } : {}),
                                ...(fr.reversed && typeof fr.reversed === 'object' && typeof fr.reversed.reason === 'string'
                                  ? { reversed: { ...fr.reversed, reason: redactSupStr(fr.reversed.reason)! } }
                                  : {}),
                                ...(typeof (fr as { note?: string }).note === 'string' ? { note: redactSupStr((fr as { note?: string }).note)! } : {}),
                              }
                            : fr
                        )),
                      }
                    : {}),
                }
              : undefined;
            return {
              ...mv,
              ...(typeof mv.location === 'string' ? { location: redactSupStr(mv.location)! } : {}),
              ...(typeof (mv as { sourceLocation?: string }).sourceLocation === 'string'
                ? { sourceLocation: redactSupStr((mv as { sourceLocation?: string }).sourceLocation)! }
                : {}),
              ...(typeof mv.person === 'string' ? { person: redactSupStr(mv.person)! } : {}),
              ...(typeof mv.note === 'string' ? { note: redactSupStr(mv.note)! } : {}),
              ...(cleanQd !== undefined ? { quarantineDisposition: cleanQd } : {}),
            };
          }),
        };
      }
      if ((nextFulfillment as { stockTransfers?: Array<Record<string, any>> }).stockTransfers?.length) {
        nextFulfillment = {
          ...nextFulfillment,
          stockTransfers: (nextFulfillment as { stockTransfers: Array<Record<string, any>> }).stockTransfers.map(tr => ({
            ...tr,
            ...(typeof tr.fromLocation === 'string' ? { fromLocation: redactSupStr(tr.fromLocation) } : {}),
            ...(typeof tr.toLocation === 'string' ? { toLocation: redactSupStr(tr.toLocation) } : {}),
            ...(typeof tr.note === 'string' ? { note: redactSupStr(tr.note) } : {}),
          })),
        } as typeof nextFulfillment;
      }
      if ((nextFulfillment as { stockCounts?: Array<Record<string, any>> }).stockCounts?.length) {
        nextFulfillment = {
          ...nextFulfillment,
          stockCounts: (nextFulfillment as { stockCounts: Array<Record<string, any>> }).stockCounts.map(cnt => ({
            ...cnt,
            ...(typeof cnt.location === 'string' ? { location: redactSupStr(cnt.location) } : {}),
            ...(typeof cnt.note === 'string' ? { note: redactSupStr(cnt.note) } : {}),
            ...(cnt.decision && typeof cnt.decision === 'object' && typeof cnt.decision.note === 'string'
              ? { decision: { ...cnt.decision, note: redactSupStr(cnt.decision.note) } }
              : {}),
            ...(Array.isArray(cnt.lines)
              ? {
                  lines: cnt.lines.map((ln: Record<string, any>) => (
                    typeof ln?.location === 'string' ? { ...ln, location: redactSupStr(ln.location) } : ln
                  )),
                }
              : {}),
          })),
        } as typeof nextFulfillment;
      }
      next.fulfillment = nextFulfillment;
    }
    if (allSupplierNames.length > 0) {
      const claimRebateInvEntityTypes = new Set(['claim', 'claimGoods', 'inventory', 'stock', 'rebate', 'procurement', 'rfq', 'production', 'qc', 'payable', 'development', 'sample', 'cost']);
      if (next.events?.some(e => claimRebateInvEntityTypes.has(e.entityType) && typeof e.text === 'string' && Boolean(e.text))) {
        next.events = next.events.map(e => (
          claimRebateInvEntityTypes.has(e.entityType) && typeof e.text === 'string' && e.text
            ? { ...e, text: replaceKnownSupplierNames(e.text, allSupplierNames) }
            : e
        ));
      }
      const claimRebateInvViews = new Set(['claims', 'inventory', 'rebates', 'procurement', 'production-board', 'qc-workbench', 'payment-vouchers', 'development', 'development/detail', 'samples', 'costs']);
      if (next.notifications?.some(n => claimRebateInvViews.has(String((n.target as { view?: string } | undefined)?.view || '')))) {
        next.notifications = next.notifications.map(n => {
          const view = String((n.target as { view?: string } | undefined)?.view || '');
          if (!claimRebateInvViews.has(view)) return n;
          return {
            ...n,
            title: replaceKnownSupplierNames(n.title, allSupplierNames),
            ...(typeof n.detail === 'string' ? { detail: replaceKnownSupplierNames(n.detail, allSupplierNames) } : {}),
          };
        });
      }
      const claimInvTaskViews = new Set(['claims', 'inventory', 'procurement', 'production-board', 'qc-workbench', 'payment-vouchers', 'development', 'development/detail', 'samples', 'costs']);
      if (next.tasks?.some(t => claimInvTaskViews.has(String((t.target as { view?: string } | undefined)?.view || '')))) {
        next.tasks = next.tasks.map(t => (
          claimInvTaskViews.has(String((t.target as { view?: string } | undefined)?.view || ''))
            ? {
                ...t,
                title: replaceKnownSupplierNames(t.title, allSupplierNames),
                ...(typeof t.note === 'string' ? { note: replaceKnownSupplierNames(t.note, allSupplierNames) } : {}),
              }
            : t
        ));
      }
    }
  }
  // BQ2-02 / MB-01：敏感采购/询价/面料/扣款/应付原件 fileId/fileIds 剥离严格与 filePrivacy.ts 门禁对齐（不局限在 !suppliers:read 内，同步覆盖持 suppliers:read 的 QC 与受限 Agent）。
  {
    const noSupRead = !hasScope(actor, 'suppliers:read');
    const isAgentOrig = isAgentPrincipalLike(actor);
    const canProcPrice = canReadProcurementPrice(actor);
    const canBank = canReadSupplierBank(actor);
    if (!canProcPrice) {
      if (next.fulfillment?.purchases?.length) {
        next.fulfillment = {
          ...next.fulfillment,
          purchases: next.fulfillment.purchases.map(p => ({
            ...p,
            fileIds: [],
            ...(p.offlineSend ? { offlineSend: { ...p.offlineSend, fileIds: [] } } : {}),
            ...(p.supplierConfirmation ? { supplierConfirmation: { ...p.supplierConfirmation, fileIds: [] } } : {}),
            ...(p.revisionHistory?.length
              ? { revisionHistory: p.revisionHistory.map(rev => ({ ...rev, snapshot: { ...rev.snapshot, fileIds: [] } })) }
              : {}),
            ...(p.amendments?.length
              ? { amendments: p.amendments.map(a => ({ ...a, fileIds: [] })) }
              : {}),
            ...(p.documents?.length
              ? {
                  documents: p.documents.map(doc => ({
                    ...doc,
                    fileId: '',
                    snapshot: doc.snapshot?.contract
                      ? { ...doc.snapshot, contract: { ...doc.snapshot.contract, fileIds: [] } }
                      : doc.snapshot,
                  })),
                }
              : {}),
          })),
        };
      }
      if (next.rfqs?.some(r => r.quotes?.some(q => q.fileIds?.length))) {
        next.rfqs = next.rfqs.map(r => (
          r.quotes?.some(q => q.fileIds?.length)
            ? { ...r, quotes: r.quotes.map(q => (q.fileIds?.length ? { ...q, fileIds: [] } : q)) }
            : r
        ));
      }
      if (next.fabrics?.some(f => f.fileIds?.length)) {
        next.fabrics = next.fabrics.map(f => (f.fileIds?.length ? { ...f, fileIds: [] } : f));
      }
      if (next.fulfillment?.qcTasks?.some(t => t.dispositions?.some(d => d.kind === 'chargeback' && d.fileIds?.length))) {
        next.fulfillment = {
          ...next.fulfillment,
          qcTasks: next.fulfillment.qcTasks.map(t => (
            t.dispositions?.some(d => d.kind === 'chargeback' && d.fileIds?.length)
              ? {
                  ...t,
                  dispositions: t.dispositions.map(d => (
                    d.kind === 'chargeback' && d.fileIds?.length ? { ...d, fileIds: [] } : d
                  )),
                }
              : t
          )),
        };
      }
    }
    if (next.payables) {
      const canTaxBase = hasScope(actor, 'sensitive:tax_base' as PermissionScope);
      const stripBills = isAgentOrig || (!canProcPrice && !canBank && !hasScope(actor, 'invoices:reconcile') && !canTaxBase);
      const stripTaxBillFiles = !stripBills && !canTaxBase && Boolean(next.payables.bills?.some(b =>
        b.invoiceType === 'vat-special' || hasTaxAmount(b.taxAmount) || billHasHistoricalVatSpecial(b),
      ));
      const stripSettlements = isAgentOrig || (!canProcPrice && !canBank && !hasScope(actor, 'invoices:reconcile'));
      const stripRequests = isAgentOrig || !(canBank || hasScope(actor, 'finance:payment_request:create' as PermissionScope) || hasScope(actor, 'finance:payment_request:approve' as PermissionScope));
      const stripPayments = isAgentOrig || !canBank;
      if (stripBills || stripTaxBillFiles || stripSettlements || stripRequests || stripPayments) {
        next.payables = {
          ...next.payables,
          ...(stripBills && next.payables.bills?.length
            ? {
                bills: next.payables.bills.map(b => ({
                  ...b,
                  fileIds: [],
                  ...(b.invoiceTypeHistory?.length
                    ? { invoiceTypeHistory: b.invoiceTypeHistory.map(h => ({ ...h, fileIds: [] })) }
                    : {}),
                })),
              }
            : stripTaxBillFiles && next.payables.bills?.length
              ? {
                  bills: next.payables.bills.map(b => (
                    b.invoiceType === 'vat-special' || hasTaxAmount(b.taxAmount) || billHasHistoricalVatSpecial(b)
                      ? {
                          ...b,
                          fileIds: [],
                          ...(b.invoiceTypeHistory?.length
                            ? { invoiceTypeHistory: b.invoiceTypeHistory.map(h => ({ ...h, fileIds: [] })) }
                            : {}),
                        }
                      : b
                  )),
                }
              : {}),
          ...(stripSettlements && next.payables.settlements?.length
            ? {
                settlements: next.payables.settlements.map(s => ({
                  ...s,
                  fileIds: [],
                  ...(s.confirmation?.deductionFileIds?.length
                    ? { confirmation: { ...s.confirmation, deductionFileIds: [] } }
                    : {}),
                })),
              }
            : {}),
          ...(stripRequests && next.payables.requests?.length
            ? { requests: next.payables.requests.map(r => (r.fileIds?.length ? { ...r, fileIds: [] } : r)) }
            : {}),
          ...(stripPayments && next.payables.payments?.length
            ? { payments: next.payables.payments.map(p => (p.fileIds?.length ? { ...p, fileIds: [] } : p)) }
            : {}),
        };
      }
    }
    if ((isAgentOrig || !hasScope(actor, 'invoices:read') || !hasScope(actor, 'relations:read')) && next.customerStatements?.length) {
      next.customerStatements = next.customerStatements.map(st => (st.fileId ? { ...st, fileId: '' } : st));
    }
    if ((isAgentOrig || !hasScope(actor, 'sensitive:tax_base' as PermissionScope)) && next.exportRebate?.claims?.some(c => c.fileIds?.length)) {
      next.exportRebate = {
        ...next.exportRebate,
        claims: next.exportRebate.claims.map(c => (c.fileIds?.length ? { ...c, fileIds: [] } : c)),
      };
    }
    if ((isAgentOrig || !hasScope(actor, 'customs:read') || !hasScope(actor, 'relations:read')) && next.letterOfCredits?.some(lc => lc.fileIds?.length)) {
      next.letterOfCredits = next.letterOfCredits.map(lc => (lc.fileIds?.length ? { ...lc, fileIds: [] } : lc));
    }
    if ((isAgentOrig || !hasScope(actor, 'aftersales:read') || !hasScope(actor, 'relations:read')) && next.platform?.credits?.some(c => c.printVersions?.some(v => Boolean(v.fileId)))) {
      next.platform = {
        ...next.platform,
        credits: next.platform.credits.map(c => (
          c.printVersions?.some(v => Boolean(v.fileId))
            ? { ...c, printVersions: c.printVersions.map(v => (v.fileId ? { ...v, fileId: '' } : v)) }
            : c
        )),
      };
    }
    if (!hasScope(actor, 'relations:read')) {
      const internalOrderIdsForFiles = new Set((state.orders || []).filter(o => o?.governance?.contract?.kind === 'internal').map(o => o.id));
      const internalShipmentIdsForFiles = new Set(
        (state.fulfillment?.shipments || [])
          .filter(sh => sh?.lines?.length && sh.lines.every(l => l?.orderId && internalOrderIdsForFiles.has(l.orderId)))
          .map(sh => sh.id),
      );
      if (next.fulfillment?.shipments?.some(sh => !internalShipmentIdsForFiles.has(sh.id) && (sh.fileIds?.length || sh.delivered?.fileIds?.length || sh.reversedDeliveries?.some(r => r.fileIds?.length)))) {
        next.fulfillment = {
          ...next.fulfillment,
          shipments: next.fulfillment.shipments.map(sh => {
            if (internalShipmentIdsForFiles.has(sh.id)) return sh;
            return {
              ...sh,
              ...(sh.fileIds?.length ? { fileIds: [] } : {}),
              ...(sh.delivered?.fileIds?.length ? { delivered: { ...sh.delivered, fileIds: [] } } : {}),
              ...(sh.reversedDeliveries?.some(r => r.fileIds?.length)
                ? { reversedDeliveries: sh.reversedDeliveries.map(r => (r.fileIds?.length ? { ...r, fileIds: [] } : r)) }
                : {}),
            };
          }),
        };
      }
      if (next.platform?.credits?.length) {
        next.platform = {
          ...next.platform,
          credits: next.platform.credits.map(cr => {
            const svs = (cr as { sourceVersions?: Array<{ orderId?: string; lines?: Array<{ reviewFileIds?: string[] }> }> }).sourceVersions;
            if (svs?.length && svs.every(sv => sv?.orderId && internalOrderIdsForFiles.has(sv.orderId))) return cr;
            const hasSvReviewFiles = Boolean(svs?.some(sv => sv?.lines?.some(ln => ln?.reviewFileIds?.length)));
            const hasPvReviewFiles = Boolean(cr.printVersions?.some(pv => (pv.snapshot as { sourceLines?: Array<{ reviewFileIds?: string[] }> } | undefined)?.sourceLines?.some(ln => ln?.reviewFileIds?.length)));
            if (!hasSvReviewFiles && !hasPvReviewFiles) return cr;
            return {
              ...cr,
              ...(hasSvReviewFiles && svs
                ? {
                    sourceVersions: svs.map(sv => (
                      sv?.lines?.some(ln => ln?.reviewFileIds?.length)
                        ? { ...sv, lines: sv.lines.map(ln => (ln?.reviewFileIds?.length ? { ...ln, reviewFileIds: [] } : ln)) }
                        : sv
                    )),
                  }
                : {}),
              ...(hasPvReviewFiles && cr.printVersions
                ? {
                    printVersions: cr.printVersions.map(pv => {
                      const srcLines = (pv.snapshot as { sourceLines?: Array<{ reviewFileIds?: string[] }> } | undefined)?.sourceLines;
                      if (!srcLines?.some(ln => ln?.reviewFileIds?.length)) return pv;
                      return {
                        ...pv,
                        snapshot: {
                          ...pv.snapshot,
                          sourceLines: srcLines.map(ln => (ln?.reviewFileIds?.length ? { ...ln, reviewFileIds: [] } : ln)),
                        },
                      };
                    }),
                  }
                : {}),
            } as typeof cr;
          }),
        };
      }
    }
  }
  // 供应商与公司收款账户脱敏：无开票写或凭证读写权限、或 Agent 身份时仅保留账号末 4 位并移除 SWIFT（同步覆盖付款申请冻结账户、公司银行账户/抬头及审批/提议快照）。
  const isAgentPrincipal = isAgentPrincipalLike(actor);
  const supplierBankVisible = canReadSupplierBank(actor) && !isAgentPrincipal;
  const sharedMailBankAccountHints: string[] = [];
  const sharedMailBankSwiftHints: string[] = [];
  if (isAgentPrincipal) {
    const companyHints = collectCompanyBankMaskHints(state);
    const companyAccountNos = companyHints.accountNos;
    const companySwifts = companyHints.swifts;
    sharedMailBankAccountHints.push(...companyAccountNos);
    sharedMailBankSwiftHints.push(...companySwifts);
    if (next.bankAccounts?.length) {
      next.bankAccounts = next.bankAccounts.map(acc => {
        const rec = acc as typeof acc & { swift?: string };
        return {
          ...acc,
          accountNo: maskSupplierAccountNo(acc.accountNo),
          ...('swift' in rec ? { swift: '' } : {}),
        };
      });
    }
    if (next.settings?.companyProfile && (next.settings.companyProfile.bankAccount || next.settings.companyProfile.swift)) {
      next.settings = {
        ...next.settings,
        companyProfile: {
          ...next.settings.companyProfile,
          ...(next.settings.companyProfile.bankAccount ? { bankAccount: maskSupplierAccountNo(next.settings.companyProfile.bankAccount) } : {}),
          swift: '',
        },
      };
    }
    if (next.customerStatements?.length) {
      next.customerStatements = next.customerStatements.map(st => {
        if (!st.snapshot?.sections?.some(sec => sec.remit?.length)) return st;
        return {
          ...st,
          snapshot: {
            ...st.snapshot,
            sections: st.snapshot.sections.map(sec => sec.remit?.length ? {
              ...sec,
              remit: sec.remit.map(r => ({
                ...r,
                accountNo: maskSupplierAccountNo(r.accountNo),
                swift: '',
              })),
            } : sec),
          },
        };
      });
    }
    if (next.platform?.credits?.some(c => c.printVersions?.some(v => v.snapshot?.issuer?.bankAccount || v.snapshot?.issuer?.swift))) {
      next.platform = {
        ...next.platform,
        credits: next.platform.credits.map(c => c.printVersions?.some(v => v.snapshot?.issuer?.bankAccount || v.snapshot?.issuer?.swift) ? {
          ...c,
          printVersions: c.printVersions.map(v => (v.snapshot?.issuer?.bankAccount || v.snapshot?.issuer?.swift) ? {
            ...v,
            snapshot: {
              ...v.snapshot,
              issuer: {
                ...v.snapshot.issuer,
                ...(v.snapshot.issuer.bankAccount ? { bankAccount: maskSupplierAccountNo(v.snapshot.issuer.bankAccount) } : {}),
                swift: '',
              },
            },
          } : v),
        } : c),
      };
    }
    const maskDocParagraphs = <T extends { snapshot?: { paragraphs?: Array<{ title?: any; text: string }> } }>(doc: T): T => {
      if (!doc?.snapshot?.paragraphs?.length) return doc;
      return {
        ...doc,
        snapshot: {
          ...doc.snapshot,
          paragraphs: doc.snapshot.paragraphs.map(para => (
            typeof para?.text === 'string'
              ? { ...para, text: maskSupplierBankTextWithHints(para.text, companyAccountNos, companySwifts) }
              : para
          )),
        },
      };
    };
    const ordersWithDocs = next.orders as Array<(typeof next.orders)[number] & { documents?: Array<{ snapshot?: { paragraphs?: Array<{ title?: any; text: string }> } }> }> | undefined;
    if (ordersWithDocs?.some(o => o.documents?.some(d => d.snapshot?.paragraphs?.length))) {
      next.orders = ordersWithDocs.map(o => o.documents?.some(d => d.snapshot?.paragraphs?.length) ? {
        ...o,
        documents: o.documents.map(maskDocParagraphs),
      } : o);
    }
    if (next.fulfillment?.documents?.some(d => typeof d.content === 'string' || d.generated?.some(g => g.snapshot?.paragraphs?.length))) {
      next.fulfillment = {
        ...next.fulfillment,
        documents: next.fulfillment.documents.map(d => (typeof d.content === 'string' || d.generated?.some(g => g.snapshot?.paragraphs?.length)) ? {
          ...d,
          ...(typeof d.content === 'string' ? { content: maskSupplierBankTextWithHints(d.content, companyAccountNos, companySwifts) } : {}),
          ...(d.generated?.some(g => g.snapshot?.paragraphs?.length) ? { generated: d.generated.map(maskDocParagraphs) } : {}),
        } : d),
      };
    }
    if (next.events?.some(ev => (ev.entityType === 'settings' || ev.entityType === 'bankAccount' || ev.entityType === 'payable') && typeof ev.text === 'string')) {
      next.events = next.events.map(ev => (ev.entityType === 'settings' || ev.entityType === 'bankAccount' || ev.entityType === 'payable') && typeof ev.text === 'string'
        ? { ...ev, text: maskSupplierBankTextWithHints(ev.text, companyAccountNos, companySwifts) }
        : ev);
    }
    if (next.notifications?.length) {
      next.notifications = next.notifications.map(n => {
        const nextTitle = maskSupplierBankTextWithHints(n.title, companyAccountNos, companySwifts);
        const nextDetail = typeof n.detail === 'string' ? maskSupplierBankTextWithHints(n.detail, companyAccountNos, companySwifts) : n.detail;
        if (nextTitle === n.title && nextDetail === n.detail) return n;
        return { ...n, title: nextTitle, ...(typeof nextDetail === 'string' ? { detail: nextDetail } : {}) };
      });
    }
    if (next.email?.templates?.length) {
      next.email = {
        ...next.email,
        templates: next.email.templates.map(t => ({
          ...t,
          ...(typeof t.subject === 'string' ? { subject: maskSupplierBankTextWithHints(t.subject, companyAccountNos, companySwifts) } : {}),
          ...(typeof t.body === 'string' ? { body: maskSupplierBankTextWithHints(t.body, companyAccountNos, companySwifts) } : {}),
        })),
      };
    }
  }
  if (!supplierBankVisible) {
    const rawSupplierAccountNos = (state.market?.suppliers || [])
      .flatMap(s => (s.bankAccounts || []).map(b => b.accountNo))
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
    const rawSupplierSwifts = (state.market?.suppliers || [])
      .flatMap(s => (s.bankAccounts || []).map(b => b.swift))
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
    const compHintsForSupBlock = !isAgentPrincipal ? collectCompanyBankMaskHints(state) : null;
    const humanSupHints = !isAgentPrincipal
      ? filterSupplierBankHintsForHuman({ accountNos: rawSupplierAccountNos, swifts: rawSupplierSwifts }, compHintsForSupBlock)
      : { accountNos: rawSupplierAccountNos, swifts: rawSupplierSwifts };
    const supplierAccountNos = humanSupHints.accountNos;
    const supplierSwifts = humanSupHints.swifts;
    sharedMailBankAccountHints.push(...supplierAccountNos);
    sharedMailBankSwiftHints.push(...supplierSwifts);
    if (next.market?.suppliers?.some(s => s.bankAccounts?.length)) {
      next.market = {
        ...next.market,
        suppliers: next.market.suppliers.map(s => s.bankAccounts?.length ? {
          ...s,
          bankAccounts: s.bankAccounts.map(({ swift: _swift, disableReason: _disableReason, ...bank }) => ({
            ...bank,
            verification: '',
            accountNo: maskSupplierAccountNo(bank.accountNo),
          })),
        } : s),
      };
    }
    if (next.events?.some(ev => (ev.entityType === 'supplier' && typeof ev.text === 'string' && ev.text.includes('收款账户')) || ((ev.entityType === 'payable' || ev.entityType === 'bankAccount') && typeof ev.text === 'string'))) {
      next.events = next.events.map(ev => {
        if (ev.entityType === 'supplier' && typeof ev.text === 'string' && ev.text.includes('收款账户')) {
          const stripped = ev.text.replace(/[;；]\s*(?:核实|原因)\s*[:：][\s\S]*$/, '');
          return { ...ev, text: maskSupplierBankTextWithHints(stripped, supplierAccountNos, supplierSwifts) };
        }
        if ((ev.entityType === 'payable' || ev.entityType === 'bankAccount') && typeof ev.text === 'string') {
          return { ...ev, text: maskSupplierBankTextWithHints(ev.text, supplierAccountNos, supplierSwifts) };
        }
        return ev;
      });
    }
    if (next.notifications?.length) {
      const maskNoticeBank = (raw: string): string => {
        if (isAgentPrincipal) return maskSupplierBankTextWithHints(raw, supplierAccountNos, supplierSwifts);
        const step1 = maskKnownBankHintsOnly(raw, supplierAccountNos, supplierSwifts);
        const step2 = maskLabeledBankAccounts(
          maskExplicitSwiftLabels(step1, compHintsForSupBlock?.swifts ?? []),
          compHintsForSupBlock?.accountNos ?? [],
        );
        return maskAccountNumbersPreserving(step2, compHintsForSupBlock?.accountNos ?? []);
      };
      next.notifications = next.notifications.map(n => {
        const nextTitle = maskNoticeBank(n.title);
        const nextDetail = typeof n.detail === 'string' ? maskNoticeBank(n.detail) : n.detail;
        if (nextTitle === n.title && nextDetail === n.detail) return n;
        return { ...n, title: nextTitle, ...(typeof nextDetail === 'string' ? { detail: nextDetail } : {}) };
      });
    }
    // 防御性脱敏边界：projectState 在 !vouchers:read 时已清空 payables，此处与 market.suppliers.bankAccounts 门禁保持严格对齐。
    if (next.payables?.requests?.length) {
      next.payables = {
        ...next.payables,
        requests: next.payables.requests.map(r => {
          const rawPayee = r.payee;
          const acctHints = rawPayee?.accountNo ? [...supplierAccountNos, rawPayee.accountNo] : supplierAccountNos;
          const swiftHints = rawPayee?.swift ? [...supplierSwifts, rawPayee.swift] : supplierSwifts;
          const maskReqText = (val: string) => maskSupplierBankTextWithHints(maskSupplierBankSummary(val, rawPayee?.accountNo, rawPayee?.swift), acctHints, swiftHints);
          const maskedPayee = rawPayee ? (({ swift: _swift, ...rest }) => ({ ...rest, accountNo: maskSupplierAccountNo(rawPayee.accountNo) }))(rawPayee) : undefined;
          const maskedSnapshot = Array.isArray(r.snapshot)
            ? r.snapshot.map(entry => {
                if (!entry || typeof entry.value !== 'string') return entry;
                const label = typeof entry.label === 'string' ? entry.label : '';
                if (label === '收款账户' || AGENT_BANK_SNAPSHOT_LABEL_RE.test(label)) {
                  let masked = maskSupplierPayeeSnapshot(entry.value, rawPayee);
                  masked = masked.replace(AGENT_SWIFT_OR_BIC_REPLACE_RE, (_m, sPrefix, bPrefix) => `${sPrefix || bPrefix}****`);
                  if (/SWIFT|\bBIC\b/i.test(label) && !masked.includes('****') && !masked.includes('已隐藏') && masked.trim() && /^[A-Za-z0-9\s-]+$/.test(masked.trim())) {
                    masked = '****';
                  }
                  return { ...entry, value: masked };
                }
                const isFreeTextSnapshot = label === '申请说明' || label === '未收票原因' || label === '备注' || label === '说明';
                const maskedValue = (isFreeTextSnapshot || COMMAND_OUTPUT_BANK_GATE_RE.test(entry.value))
                  ? maskReqText(entry.value)
                  : maskSupplierBankTargetedWithHints(entry.value, acctHints, swiftHints);
                return maskedValue !== entry.value ? { ...entry, value: maskedValue } : entry;
              })
            : r.snapshot;
          const maskedReason = typeof r.reason === 'string' ? maskReqText(r.reason) : r.reason;
          const reqRec = r as Record<string, any>;
          const maskedPurpose = typeof reqRec.purpose === 'string' ? maskReqText(reqRec.purpose) : reqRec.purpose;
          const maskedNote = typeof reqRec.note === 'string' ? maskReqText(reqRec.note) : reqRec.note;
          const maskedDecision = r.decision && typeof r.decision.note === 'string'
            ? { ...r.decision, note: maskReqText(r.decision.note) }
            : r.decision;
          const maskedApprovals = Array.isArray(r.approvals)
            ? r.approvals.map(a => a && typeof a.note === 'string' ? { ...a, note: maskReqText(a.note) } : a)
            : r.approvals;
          const maskedCancelled = r.cancelled && typeof r.cancelled.reason === 'string'
            ? { ...r.cancelled, reason: maskReqText(r.cancelled.reason) }
            : r.cancelled;
          const maskedReversed = reqRec.reversed && typeof reqRec.reversed === 'object' && typeof reqRec.reversed.reason === 'string'
            ? { ...reqRec.reversed, reason: maskReqText(reqRec.reversed.reason) }
            : reqRec.reversed;
          return {
            ...r,
            ...(rawPayee ? { payee: maskedPayee } : {}),
            ...(maskedSnapshot ? { snapshot: maskedSnapshot } : {}),
            ...(maskedReason !== r.reason ? { reason: maskedReason } : {}),
            ...(maskedPurpose !== reqRec.purpose ? { purpose: maskedPurpose } : {}),
            ...(maskedNote !== reqRec.note ? { note: maskedNote } : {}),
            ...(maskedDecision !== r.decision ? { decision: maskedDecision } : {}),
            ...(maskedApprovals !== r.approvals ? { approvals: maskedApprovals } : {}),
            ...(maskedCancelled !== r.cancelled ? { cancelled: maskedCancelled } : {}),
            ...(maskedReversed !== reqRec.reversed ? { reversed: maskedReversed } : {}),
          };
        }),
      };
    }
    if (next.agentProposals?.length) {
      let changed = false;
      const projectedProposals = next.agentProposals.map(p => {
        if (p.command === undefined) return p;
        if (!isPlainObject(p.command)) {
          changed = true;
          return {
            ...p,
            summary: maskProposalSummary(p.summary, line => maskSupplierBankSummary(line), item => maskSupplierBankPayload(item)) as typeof p.summary,
            command: { type: '', payload: {} },
          };
        }
        const rawType = p.command.type;
        const cmdType = typeof rawType === 'string' ? rawType : '';
        const rawPayload = p.command.payload;
        const unwrapped = unwrapProposalCommand(rawType, rawPayload);
        const isInvalidType = typeof rawType !== 'string' || !rawType.trim();
        const isProposalWrapper = cmdType === 'agent.proposal.create';
        const failClosed = unwrapped.tooDeep || unwrapped.invalid || isInvalidType;
        const isBankCmd = isSupplierBankOrPayableCommand(unwrapped.targetType)
          || (isAgentPrincipal && unwrapped.targetType === 'settings.update');
        if (!isBankCmd && !(failClosed && (isProposalWrapper || isInvalidType))) return p;
        changed = true;
        const hints = collectSupplierBankHints(isPlainObject(rawPayload) ? rawPayload : undefined);
        const maskLine = (line: string) => maskSupplierBankTextWithHints(line, hints.accountNos, hints.swifts);
        const safeSummary = maskProposalSummary(
          p.summary,
          maskLine,
          item => maskSupplierBankPayload(item, hints.accountNos, hints.swifts),
        ) as typeof p.summary;
        const maskedPayload = isPlainObject(rawPayload)
          ? maskSupplierBankPayload(rawPayload, hints.accountNos, hints.swifts)
          : {};
        return {
          ...p,
          summary: safeSummary,
          command: {
            type: cmdType,
            payload: isPlainObject(maskedPayload) ? maskedPayload : {},
          },
        };
      });
      if (changed) next.agentProposals = projectedProposals;
    }
  }
  // Warehouse readers without payable access must not receive financial review evidence.
  if(hidden.some(section=>section.key==='payables') && next.fulfillment?.stockMovements){
    next.fulfillment={...next.fulfillment,stockMovements:next.fulfillment.stockMovements.map(row=>{
      if(!row.quarantineDisposition?.financeReviews)return row;
      const {financeReviews:_private,...disposition}=row.quarantineDisposition;
      return {...row,quarantineDisposition:disposition};
    })};
  }
  // 邮箱按用户 ID 隔离：个人邮箱只给本人，共享邮箱给本人与授权成员；不可见邮箱的邮件、草稿、发送记录、处理记录、跟进来源与派生 CRM/动态一并移除，附件随引用隐藏。
  // email 动态、派生 crm.followUps 及指向 emails 的待办/通知/日程统一采用白名单 fail-closed，堵死 email.purge 或无 emails:read 时的历史私密内容跨账号泄漏。
  const rawEmailTaskToMsgId = new Map<string, string>();
  for (const t of state.tasks || []) {
    if (t.target?.view === 'emails' && typeof t.target.id === 'string' && t.target.id) {
      rawEmailTaskToMsgId.set(t.id, t.target.id);
    }
  }
  const rawEmailMsgAccountById = new Map<string, string>();
  for (const m of state.email?.messages || []) {
    rawEmailMsgAccountById.set(m.id, m.accountId);
  }
  const emailSectionVisible = Boolean(next.email && !hidden.some(section => section.key === 'email'));
  const emailScope = emailSectionVisible && next.email ? emailVisibleScope(next.email, actor.userId) : null;
  const personalAccountIds = new Set(
    (emailScope?.accounts || [])
      .filter(a => !isAgentPrincipal && a.kind === 'personal' && Boolean(a.ownerId) && a.ownerId === actor.userId)
      .map(a => a.id),
  );
  const isSharedOrOrphanMailAccount = (accountId?: string) => isAgentPrincipal || !accountId || !personalAccountIds.has(accountId);
  const shouldMaskSharedMail = shouldMaskSharedMailForActor(actor);
  const sharedMailEntityIds = new Set<string>();
  if (emailScope) {
    for (const m of emailScope.messages) if (isSharedOrOrphanMailAccount(m.accountId)) sharedMailEntityIds.add(m.id);
    for (const d of emailScope.drafts) if (isSharedOrOrphanMailAccount(d.accountId)) sharedMailEntityIds.add(d.id);
    for (const s of emailScope.sends) if (isSharedOrOrphanMailAccount(s.accountId)) sharedMailEntityIds.add(s.id);
  }
  const hasSharedMailBankHints = sharedMailBankAccountHints.length > 0 || sharedMailBankSwiftHints.length > 0;
  const applySharedMailBankHints = (text: string) =>
    hasSharedMailBankHints ? maskSupplierBankTextWithHints(text, sharedMailBankAccountHints, sharedMailBankSwiftHints) : text;
  const maskStructuredSharedText = (value: unknown): unknown =>
    typeof value === 'string' ? applySharedMailBankHints(maskSharedMailStructuredForActor(value, actor)) : value;
  const maskProseSharedText = (value: unknown): unknown =>
    typeof value === 'string' ? applySharedMailBankHints(maskSharedMailProseForActor(value, actor)) : value;

  if (emailSectionVisible && next.email && emailScope) {
    const maskReview = <T extends NonNullable<MistState['email']>['messages'][number]['extractionReview']>(review: T): T => {
      if (!review) return review;
      return {
        ...review,
        ...(Array.isArray(review.fields) ? {
          fields: review.fields.map(f => ({
            ...f,
            value: maskStructuredSharedText(f.value) as string,
            quote: maskStructuredSharedText(f.quote) as string,
          })),
        } : {}),
        ...(typeof review.note === 'string' ? { note: maskStructuredSharedText(review.note) as string } : {}),
      };
    };
    const projectedMessages = shouldMaskSharedMail
      ? emailScope.messages.map(m => {
        if (!isSharedOrOrphanMailAccount(m.accountId)) return m;
        let contentMasked = false;
        const maskProseTracked = (val: string): string => {
          const out = maskProseSharedText(val) as string;
          if (out !== val) contentMasked = true;
          return out;
        };
        const maskStructTracked = (val: string): string => {
          const out = maskStructuredSharedText(val) as string;
          if (out !== val) contentMasked = true;
          return out;
        };
        const maskReviewTracked = (review: any) => {
          if (!review || typeof review !== 'object') return review;
          return {
            ...review,
            ...(Array.isArray(review.fields) ? {
              fields: review.fields.map((f: any) => ({
                ...f,
                value: maskStructTracked(f.value),
                quote: maskStructTracked(f.quote),
              })),
            } : {}),
            ...(typeof review.note === 'string' ? { note: maskStructTracked(review.note) } : {}),
          };
        };
        const nextSubject = typeof m.subject === 'string' ? maskProseTracked(m.subject) : m.subject;
        const nextBody = typeof m.body === 'string' ? maskProseTracked(m.body) : m.body;
        const nextAttachments = Array.isArray(m.attachments) && m.attachments.length > 0
          ? m.attachments.map(att => (
              typeof att?.name === 'string'
                ? { ...att, name: maskStructTracked(att.name) }
                : att
            ))
          : undefined;
        const nextAnalysis = m.analysis
          ? {
              ...m.analysis,
              summary: maskStructTracked(m.analysis.summary),
              fields: (m.analysis.fields || []).map(f => ({
                ...f,
                value: maskStructTracked(f.value),
                quote: maskStructTracked(f.quote),
              })),
              warnings: (m.analysis.warnings || []).map(w => maskStructTracked(w)),
            }
          : undefined;
        const nextExtractionReview = m.extractionReview ? maskReviewTracked(m.extractionReview) : undefined;
        const nextExtracted = Array.isArray(m.extracted) && m.extracted.length > 0
          ? m.extracted.map(item => ({
              ...item,
              value: maskStructTracked(item.value),
            }))
          : undefined;
        const nextSubmissions = Array.isArray(m.submissions) && m.submissions.some(s => !!s.review || !!s.resolution?.note)
          ? m.submissions.map(s => ({
              ...s,
              ...(s.review ? { review: maskReviewTracked(s.review) } : {}),
              ...(s.resolution?.note ? { resolution: { ...s.resolution, note: maskStructTracked(s.resolution.note) } } : {}),
            }))
          : undefined;
        return {
          ...m,
          ...(typeof m.subject === 'string' ? { subject: nextSubject } : {}),
          ...(typeof m.body === 'string' ? { body: nextBody } : {}),
          ...(contentMasked ? { contentMasked: true } : {}),
          ...(nextAttachments ? { attachments: nextAttachments } : {}),
          ...(nextAnalysis ? { analysis: nextAnalysis } : {}),
          ...(nextExtractionReview ? { extractionReview: nextExtractionReview } : {}),
          ...(nextExtracted ? { extracted: nextExtracted } : {}),
          ...(nextSubmissions ? { submissions: nextSubmissions } : {}),
        };
      })
      : emailScope.messages;
    const projectedDrafts = shouldMaskSharedMail
      ? emailScope.drafts.map(d => {
          if (!isSharedOrOrphanMailAccount(d.accountId)) return d;
          const nextSubject = typeof d.subject === 'string' ? (maskProseSharedText(d.subject) as string) : d.subject;
          const nextBody = typeof d.body === 'string' ? (maskProseSharedText(d.body) as string) : d.body;
          const contentMasked = nextSubject !== d.subject || nextBody !== d.body;
          return {
            ...d,
            ...(typeof d.subject === 'string' ? { subject: nextSubject } : {}),
            ...(typeof d.body === 'string' ? { body: nextBody } : {}),
            ...(contentMasked ? { contentMasked: true } : {}),
          };
        })
      : emailScope.drafts;
    const projectedSends = shouldMaskSharedMail
      ? emailScope.sends.map(s => isSharedOrOrphanMailAccount(s.accountId)
        ? {
            ...s,
            ...(typeof s.subject === 'string' ? { subject: maskProseSharedText(s.subject) as string } : {}),
            ...(typeof s.body === 'string' ? { body: maskProseSharedText(s.body) as string } : {}),
            ...(Array.isArray(s.attempts) ? {
              attempts: s.attempts.map(a => a && typeof a.message === 'string' ? { ...a, message: maskProseSharedText(a.message) as string } : a),
            } : {}),
            ...(Array.isArray(s.recipients) ? {
              recipients: s.recipients.map(r => r && typeof r.reply === 'string' ? { ...r, reply: maskProseSharedText(r.reply) as string } : r),
            } : {}),
          }
        : s)
      : emailScope.sends;
    const projectedTemplates = (shouldMaskSharedMailForActor(actor) || isAgentPrincipal) && Array.isArray(next.email.templates)
      ? next.email.templates.map(t => {
          const nextSubject = typeof t.subject === 'string' ? (maskProseSharedText(t.subject) as string) : t.subject;
          const nextBody = typeof t.body === 'string' ? (maskProseSharedText(t.body) as string) : t.body;
          const contentMasked = nextSubject !== t.subject || nextBody !== t.body;
          return {
            ...t,
            ...(typeof t.subject === 'string' ? { subject: nextSubject } : {}),
            ...(typeof t.body === 'string' ? { body: nextBody } : {}),
            ...(contentMasked ? { contentMasked: true } : {}),
          };
        })
      : next.email.templates;
    const allowedEmailEventIds = new Set<string>([...emailScope.entityIds, ...(projectedTemplates || []).map(t => t.id)]);
    next.email = { ...next.email, accounts: emailScope.accounts, messages: projectedMessages, drafts: projectedDrafts, sends: projectedSends, templates: projectedTemplates };
    const allowed = (target?: { view?: string; id?: string }) => !(target?.view === 'emails' && target.id && !emailScope.entityIds.has(target.id));
    next.tasks = (next.tasks || []).filter(task => allowed(task.target));
    next.notifications = (next.notifications || []).filter(item => allowed(item.target as { view?: string; id?: string } | undefined));
    next.calendar = (next.calendar || []).filter(item => allowed(item.target));
    const keptTaskIds = new Set(next.tasks.map(task => task.id));
    next.events = (next.events || []).filter(event => event.entityType !== 'task' || keptTaskIds.has(event.entityId));
    next.events = (next.events || []).filter(event => event.entityType !== 'email' || allowedEmailEventIds.has(event.entityId));
    if (shouldMaskSharedMail) {
      const sharedMailTaskIds = new Set<string>();
      next.tasks = next.tasks.map(task => {
        if (task.target?.view === 'emails' && task.target.id && sharedMailEntityIds.has(task.target.id)) {
          sharedMailTaskIds.add(task.id);
          return {
            ...task,
            title: maskProseSharedText(task.title) as string,
            ...(typeof task.note === 'string' ? { note: maskProseSharedText(task.note) as string } : {}),
          };
        }
        return task;
      });
      next.calendar = next.calendar.map(item => (
        item.target?.view === 'emails' && item.target.id && sharedMailEntityIds.has(item.target.id)
          ? {
              ...item,
              title: maskProseSharedText(item.title) as string,
              ...(typeof item.note === 'string' ? { note: maskProseSharedText(item.note) as string } : {}),
            }
          : item
      ));
      next.notifications = next.notifications.map(item => {
        const t = item.target as { view?: string; id?: string } | undefined;
        if (t?.view === 'emails' && t.id && sharedMailEntityIds.has(t.id)) {
          return {
            ...item,
            title: maskProseSharedText(item.title) as string,
            ...(typeof item.detail === 'string' ? { detail: maskProseSharedText(item.detail) as string } : {}),
          };
        }
        return item;
      });
      next.events = next.events.map(ev => {
        if (
          (ev.entityType === 'email' && sharedMailEntityIds.has(ev.entityId))
          || (ev.entityType === 'task' && sharedMailTaskIds.has(ev.entityId))
        ) {
          return { ...ev, text: maskProseSharedText(ev.text) as string };
        }
        return ev;
      });
    }
  }
  // 无论 emails 分区是否隐藏，都按原邮件归属裁剪/脱敏由邮件派生的 CRM 跟进与业务动态，防止他人个人邮箱或共享邮箱敏感内容经 crm.followUps / events 旁路泄漏。
  if (next.crm?.followUps?.length) {
    next.crm = {
      ...next.crm,
      followUps: next.crm.followUps.flatMap(f => {
        const srcEmailId = f.sourceEmailId || (f.nextTaskId ? rawEmailTaskToMsgId.get(f.nextTaskId) : undefined);
        if (!srcEmailId) return [f];
        if (!emailScope || !emailScope.entityIds.has(srcEmailId)) return [];
        const accId = f.sourceEmailAccountId || rawEmailMsgAccountById.get(srcEmailId);
        if (shouldMaskSharedMail && isSharedOrOrphanMailAccount(accId)) {
          return [{ ...f, content: maskProseSharedText(f.content) as string }];
        }
        return [f];
      }),
    };
  }
  if (next.events?.length) {
    next.events = next.events.flatMap(ev => {
      if (ev.sourceEmailId) {
        if (!emailScope || !emailScope.entityIds.has(ev.sourceEmailId)) return [];
        const accId = ev.sourceEmailAccountId || rawEmailMsgAccountById.get(ev.sourceEmailId);
        if (shouldMaskSharedMail && isSharedOrOrphanMailAccount(accId)) {
          return [{ ...ev, text: maskProseSharedText(ev.text) as string }];
        }
        return [ev];
      }
      if (/^邮件资料(?:提交到[^：]+)?：/.test(ev.text)) {
        if (!emailScope) return [];
        if (shouldMaskSharedMail) return [{ ...ev, text: maskProseSharedText(ev.text) as string }];
      }
      return [ev];
    });
  }
  // 在分区隐藏与邮箱按用户裁剪之后执行：交接清单只按本账号最终可见的对象（含共享邮箱）过滤。
  if ((scope || ownerId || hidden.length > 0) && !canManageMemberHandover(actor, ownerId)) projectMemberHandovers(next, actor);
  projectCustomerHandovers(next, actor, ownerId);
  next.events = projectOrderFlowEvents(next.events || [], next.orders || []);
  // 产品成本、供应来源报价与保密供应商隔离：无采购写/报表管理/定价查看/敏感成本权限时屏蔽 cost；无 suppliers:read 或上述权限时同步屏蔽报价条款；无 suppliers:read 时同时剥离产品及历史上的供应商标识并脱敏 product 供应来源事件中的供应商名称。
  const productCostVisible = canReadProductCost(actor);
  const productSourcePriceVisible = canReadProductSourcePrice(actor);
  const productSupplierVisible = hasScope(actor, 'suppliers:read');
  if ((!productCostVisible || !productSourcePriceVisible || !productSupplierVisible) && next.market?.products?.length) {
    next.market = {
      ...next.market,
      products: next.market.products.map(p => ({
        ...p,
        ...(!productCostVisible ? { cost: '', costMasked: true, ...(/[1-9]/.test(String(p.cost ?? '')) && Number(p.cost) > 0 ? { hasApprovedCost: true } : {}) } : {}),
        ...(!productSupplierVisible ? { supplierId: '', supplierCode: '', supplierMasked: true } : {}),
        ...((!productSourcePriceVisible || !productSupplierVisible) && p.sources?.length ? {
          sources: p.sources.map(rawSrc => {
            const { quoteTerms: _terms, ...srcRest } = rawSrc;
            const base = !productSourcePriceVisible ? srcRest : rawSrc;
            return {
              ...base,
              ...(!productSourcePriceVisible ? {
                price: '',
                priceMasked: true,
                ...(rawSrc.note ? { note: maskProcurementPriceText(rawSrc.note) } : {}),
              } : {}),
              ...(!productSupplierVisible ? {
                supplierId: '',
                supplierCode: '',
                supplierMasked: true,
              } : {}),
            };
          }),
        } : {}),
        ...((!productSourcePriceVisible || !productSupplierVisible) && p.priceHistory?.length ? {
          priceHistory: p.priceHistory.map(rawH => {
            const { previousTerms: _prev, newTerms: _nextTerms, ...hRest } = rawH;
            const base = !productSourcePriceVisible ? hRest : rawH;
            return {
              ...base,
              ...(!productSourcePriceVisible ? {
                from: rawH.from ? PROCUREMENT_PRICE_MASKED_TEXT : '',
                to: rawH.to ? PROCUREMENT_PRICE_MASKED_TEXT : '',
                ...(rawH.note ? { note: maskProcurementPriceText(rawH.note) } : {}),
              } : {}),
              ...(!productSupplierVisible ? {
                supplierId: '',
                supplierMasked: true,
              } : {}),
            };
          }),
        } : {}),
      })) as typeof next.market.products,
    };
  }
  if ((!productSourcePriceVisible || !productSupplierVisible) && next.events?.some(e => e.entityType === 'product')) {
    next.events = next.events.map(e => {
      if (e.entityType !== 'product') return e;
      let text = e.text;
      if (!productSupplierVisible) {
        text = text.replace(/^(登记|更新|移除)供应来源 .+?(?=：|$)/, `$1供应来源 ${PROCUREMENT_PRICE_MASKED_TEXT}`);
      }
      if (!productSourcePriceVisible) {
        text = maskProcurementPriceText(text);
      }
      return { ...e, text };
    });
  }
  // 报价成本、核算快照与审批成本详情脱敏：仅向持有 pricing:read / reports:admin / quotations:approve / sensitive:cost 之一者开放；保留 requiresApproval 等状态所需最小字段。
  const quotationCostVisible = canReadQuotationCost(actor);
  if (!quotationCostVisible && next.market?.quotations?.length) {
    const maskApproval = (approval: NonNullable<MistState['market']['quotations'][number]['approval']>, quoteFileIds: Set<string>) => {
      const { costingRefs: _costingRefs, pricingTrialRefs: _trialRefs, ...rest } = approval;
      return {
        ...rest,
        ...(rest.note ? { note: maskQuotationCostText(rest.note) } : {}),
        details: (rest.details || []).filter(d => ALLOWED_QUOTE_APPROVAL_DETAIL_LABELS.has(d.label)),
        fileIds: (rest.fileIds || []).filter(id => quoteFileIds.has(id)),
      };
    };
    const safeNeedsApproval = (q: MistState['market']['quotations'][number]) => {
      if (q.requiresApproval === true) return true;
      try { return quotationNeedsApproval(q); } catch { return false; }
    };
    next.market = {
      ...next.market,
      quotations: next.market.quotations.map(q => {
        const quoteFileIds = new Set(q.fileIds || []);
        return {
          ...q,
          ...(q.note ? { note: maskExplicitQuotationCostText(q.note) } : {}),
          ...(q.deliveryEvidence ? { deliveryEvidence: maskExplicitQuotationCostText(q.deliveryEvidence) } : {}),
          ...(q.responseEvidence ? { responseEvidence: maskExplicitQuotationCostText(q.responseEvidence) } : {}),
          requiresApproval: safeNeedsApproval(q),
          costMasked: true,
          lines: (q.lines || []).map(({ marginFloor: _mf, pricingTrialId: _pt, ...l }) => ({
            ...l,
            cost: '',
            costMasked: true,
            ...(l.skipped?.reason ? { skipped: { ...l.skipped, reason: maskExplicitQuotationCostText(l.skipped.reason) } } : {}),
          })),
          ...(q.costingSnapshots !== undefined ? { costingSnapshots: [] } : {}),
          ...(q.approval ? { approval: maskApproval(q.approval, quoteFileIds) } : {}),
          ...(q.approvalHistory?.length ? { approvalHistory: q.approvalHistory.map(a => maskApproval(a, quoteFileIds)) } : {}),
          ...(q.feedback?.length ? {
            feedback: q.feedback.map(fb => ({
              ...fb,
              input: fb.input ? {
                ...fb.input,
                ...(fb.input.evidence ? { evidence: maskQuotationCostText(fb.input.evidence) } : {}),
                ...(fb.input.reasonDetail ? { reasonDetail: maskQuotationCostText(fb.input.reasonDetail) } : {}),
                ...(fb.input.requestedTerms ? { requestedTerms: maskQuotationCostText(fb.input.requestedTerms) } : {}),
                ...(fb.input.correctionReason ? { correctionReason: maskQuotationCostText(fb.input.correctionReason) } : {}),
                ...(fb.input.nextAction ? { nextAction: maskQuotationCostText(fb.input.nextAction) } : {}),
                ...(Array.isArray(fb.input.lines) ? {
                  lines: fb.input.lines.map(fl => (
                    fl && typeof fl.conditions === 'string' && fl.conditions
                      ? { ...fl, conditions: maskQuotationCostText(fl.conditions) }
                      : fl
                  )),
                } : {}),
              } : fb.input,
              ...(fb.target ? {
                target: {
                  ...fb.target,
                  lines: (fb.target.lines || []).map(({ marginFloor: _mf, pricingTrialId: _pt, ...l }) => ({ ...l, cost: '', costMasked: true })),
                  costingSnapshotIds: [],
                },
              } : {}),
            })),
          } : {}),
        };
      }),
    };
  }
  if (!quotationCostVisible && next.events?.some(e => e.entityType === 'quotation')) {
    next.events = next.events.map(e => e.entityType === 'quotation' ? { ...e, text: maskExplicitQuotationCostText(e.text) } : e);
  }
  const isQuotationCostNotice = (n: MistState['notifications'][number]) => {
    const view = (n.target as { view?: string } | undefined)?.view || '';
    return view === 'quotations' || view === 'pricing';
  };
  if (!quotationCostVisible && next.notifications?.some(isQuotationCostNotice)) {
    next.notifications = next.notifications.map(n => isQuotationCostNotice(n)
      ? { ...n, title: maskQuotationCostText(n.title), ...(n.detail ? { detail: maskQuotationCostText(n.detail) } : {}) }
      : n);
  }
  if (!hasScope(actor, 'relations:read')) {
    const canReadDevCustomer = hasScope(actor, 'products:read');
    if (next.customerStatements?.length) {
      next.customerStatements = next.customerStatements.map(st => ({
        ...st,
        ...('customerId' in st ? { customerId: '' } : {}),
        ...(typeof (st as any).customer === 'string' && (st as any).customer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
        fileName: st.statementNo ? `${st.statementNo}.pdf` : PROCUREMENT_PRICE_MASKED_TEXT,
        ...(st.snapshot?.customer
          ? {
              snapshot: {
                ...st.snapshot,
                customer: {
                  ...st.snapshot.customer,
                  name: PROCUREMENT_PRICE_MASKED_TEXT,
                  code: '',
                  city: '',
                  country: '',
                  terms: '',
                },
              },
            }
          : {}),
      }));
    }
    if (Array.isArray((next as any).partialStatements) && (next as any).partialStatements.length) {
      (next as any).partialStatements = (next as any).partialStatements.map((st: any) => ({
        ...st,
        ...('customerId' in st ? { customerId: '' } : {}),
        ...(typeof st?.customer === 'string' && st.customer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
        ...(typeof st?.fileName === 'string' ? { fileName: st?.statementNo ? `${st.statementNo}.pdf` : PROCUREMENT_PRICE_MASKED_TEXT } : {}),
      }));
    }
    if (next.letterOfCredits?.length) {
      next.letterOfCredits = next.letterOfCredits.map(lc => ({
        ...lc,
        ...(lc.customer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
        ...('customerId' in lc ? { customerId: '' } : {}),
      }));
    }
    if (next.partialLettersOfCredit?.length) {
      next.partialLettersOfCredit = next.partialLettersOfCredit.map(lc => ({
        ...lc,
        ...(lc.customer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
        ...('customerId' in lc ? { customerId: '' } : {}),
      }));
    }
    if (next.platform?.credits?.length) {
      next.platform = {
        ...next.platform,
        credits: next.platform.credits.map(c => ({
          ...c,
          ...(typeof (c as any).customer === 'string' && (c as any).customer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
          ...('customerId' in c ? { customerId: '' } : {}),
          ...(c.sourceVersions?.length
            ? {
                sourceVersions: c.sourceVersions.map(sv => ({
                  ...sv,
                  ...(typeof (sv as any).customerName === 'string' ? { customerName: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                })),
              }
            : {}),
          ...(c.printVersions?.length
            ? {
                printVersions: c.printVersions.map(v => ({
                  ...v,
                  fileName: c.code ? `${c.code}-v${v.version}.pdf` : PROCUREMENT_PRICE_MASKED_TEXT,
                  ...(v.snapshot?.customer
                    ? {
                        snapshot: {
                          ...v.snapshot,
                          customer: {
                            ...v.snapshot.customer,
                            name: PROCUREMENT_PRICE_MASKED_TEXT,
                            city: '',
                            country: '',
                          },
                        },
                      }
                    : {}),
                })),
              }
            : {}),
        })),
      };
    }
    if (!canReadDevCustomer && next.drafts?.length) {
      next.drafts = next.drafts.map(draft => {
        if (!draft?.values || typeof draft.values !== 'object') return draft;
        const vals = draft.values as Record<string, any>;
        const hasCustomer = typeof vals.customer === 'string' && Boolean(vals.customer);
        const hasCustomerId = typeof vals.customerId === 'string' && Boolean(vals.customerId);
        if (!hasCustomer && !hasCustomerId) return draft;
        return {
          ...draft,
          values: {
            ...vals,
            ...(hasCustomer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
            ...(hasCustomerId ? { customerId: '' } : {}),
          } as any,
        };
      });
    }
    if (next.fulfillment?.stock?.length || next.fulfillment?.receivedRecords?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        ...(next.fulfillment.stock?.length
          ? {
              stock: next.fulfillment.stock.map(st => (
                st.ownership === 'Transferred' || st.ownerCustomerId
                  ? { ...st, owner: '客户货权', ...('ownerCustomerId' in st ? { ownerCustomerId: '' } : {}) }
                  : st
              )),
            }
          : {}),
        ...(next.fulfillment.receivedRecords?.length
          ? {
              receivedRecords: next.fulfillment.receivedRecords.map(rec => {
                const hasSrcCustomer = Boolean(rec.source && typeof rec.source === 'object' && 'customerId' in rec.source && (rec.source as any).customerId);
                if (!rec.ownerCustomerId && !hasSrcCustomer) return rec;
                return {
                  ...rec,
                  ...(rec.ownerCustomerId ? { ownerCustomerId: '' } : {}),
                  ...(hasSrcCustomer ? { source: { ...(rec.source as any), customerId: '' } } : {}),
                };
              }),
            }
          : {}),
      };
    }
    if (next.fulfillment?.samples?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        samples: next.fulfillment.samples.map(smp => {
          let out: any = smp;
          if (out.manualLinks && typeof out.manualLinks === 'object' && 'customerId' in out.manualLinks) {
            out = { ...out, manualLinks: { ...out.manualLinks, customerId: '' } };
          }
          if (!canReadDevCustomer && out.incoming && typeof out.incoming === 'object' && out.incoming.providerKind !== 'supplier') {
            out = {
              ...out,
              incoming: {
                ...out.incoming,
                ...('providerId' in out.incoming ? { providerId: '' } : {}),
                providerName: out.incoming.providerName ? PROCUREMENT_PRICE_MASKED_TEXT : '',
                contact: '',
              },
            };
          }
          return out;
        }),
      };
    }
  }
  if (!hasScope(actor, 'relations:read') && next.market?.quotations?.some(q => q.costingSnapshots?.some(s => Boolean(s.historyEvidence?.source?.customerNameAtCapture)))) {
    next.market = {
      ...next.market,
      quotations: next.market.quotations.map(q => (
        q.costingSnapshots?.some(s => Boolean(s.historyEvidence?.source?.customerNameAtCapture))
          ? {
              ...q,
              costingSnapshots: q.costingSnapshots.map(s => (
                s.historyEvidence?.source?.customerNameAtCapture
                  ? {
                      ...s,
                      historyEvidence: {
                        ...s.historyEvidence,
                        source: { ...s.historyEvidence.source, customerNameAtCapture: '' },
                      },
                    }
                  : s
              )),
            }
          : q
      )),
    };
  }
  // 无 sensitive:profit 时与 agentRead 对齐：清空底线毛利率表、脱敏定价/报价动态与通知，并剥离报价审批定价试算引用、毛利详情、条目 marginFloor、核算快照毛利/加成字段与反馈 marginFloor。
  if (!hasScope(actor, 'sensitive:profit' as PermissionScope)) {
    if (next.market) {
      if (next.market.marginFloors?.length) next.market = { ...next.market, marginFloors: [] };
      const stripLineMarginFloor = <T extends Record<string, any>>(line: T): T => {
        if (!line || typeof line !== 'object') return line;
        const copy: any = { ...line };
        delete copy.marginFloor;
        if (copy.skipped && typeof copy.skipped === 'object' && typeof copy.skipped.reason === 'string' && copy.skipped.reason) {
          copy.skipped = { ...copy.skipped, reason: maskQuotationProfitText(copy.skipped.reason) };
        }
        // 通道 A2：经 platform.pricing.apply 写入的报价行 cost 即为试算 netUsdCost，缺少 sensitive:profit 时须脱敏防联立反推毛利率。
        if (copy.pricingTrialId || copy.costFromPricingTrial) {
          delete copy.pricingTrialId;
          delete copy.costFromPricingTrial;
          copy.cost = '';
          copy.costMasked = true;
        }
        return copy as T;
      };
      const sanitizeFeedbackInputProfit = sanitizeQuotationFeedbackInputProfit;
      const sanitizeHistoryEvidenceProfit = (ev: any) => {
        if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return ev;
        const out: any = { ...ev };
        if (typeof out.reason === 'string' && out.reason) out.reason = maskQuotationProfitText(out.reason);
        if (out.source && typeof out.source === 'object' && !Array.isArray(out.source)) {
          const src: any = { ...out.source };
          const rawHistQuote = typeof src.quotationId === 'string'
            ? state.market?.quotations?.find(q => q.id === src.quotationId)
            : undefined;
          const rawHistLine = typeof src.lineId === 'string'
            ? rawHistQuote?.lines?.find(l => l.id === src.lineId)
            : undefined;
          const lineTrialSensitive = Boolean(
            src.line?.pricingTrialId
            || src.line?.costFromPricingTrial
            || rawHistLine?.pricingTrialId
            || (typeof src.quotationId === 'string' && !rawHistLine),
          );
          if (src.line && typeof src.line === 'object') {
            const stripped = stripLineMarginFloor(src.line);
            if (lineTrialSensitive) {
              delete stripped.pricingTrialId;
              delete stripped.costFromPricingTrial;
              stripped.cost = '';
              stripped.costMasked = true;
            }
            src.line = stripped;
          }
          if (typeof src.deliveryEvidence === 'string' && src.deliveryEvidence) src.deliveryEvidence = maskQuotationProfitText(src.deliveryEvidence);
          if (typeof src.responseEvidence === 'string' && src.responseEvidence) src.responseEvidence = maskQuotationProfitText(src.responseEvidence);
          if (lineTrialSensitive) {
            src.costing = null;
          } else if (src.costing && typeof src.costing === 'object') {
            const c: any = { ...src.costing };
            delete c.targetPercent;
            delete c.marginPercent;
            delete c.profitMargin;
            delete c.markupPercent;
            delete c.method;
            delete c.unitDifference;
            delete c.suggestedPrice;
            delete c.suggestedQuotePrice;
            if (typeof c.basis === 'string' && c.basis) c.basis = maskQuotationProfitText(c.basis);
            if (typeof c.strategyBasis === 'string' && c.strategyBasis) c.strategyBasis = maskQuotationProfitText(c.strategyBasis);
            src.costing = c;
          }
          if (Array.isArray(src.feedback)) {
            src.feedback = src.feedback.map((entry: any) => {
              if (!entry || typeof entry !== 'object') return entry;
              const maskedInput = entry.input ? sanitizeFeedbackInputProfit(entry.input) : entry.input;
              return entry.target && typeof entry.target === 'object' && Array.isArray(entry.target.lines)
                ? {
                    ...entry,
                    ...(maskedInput !== undefined ? { input: maskedInput } : {}),
                    target: {
                      ...entry.target,
                      lines: entry.target.lines.map((fbLine: any) => {
                        const stripped = stripLineMarginFloor(fbLine);
                        const rawFbLine = typeof fbLine?.id === 'string'
                          ? rawHistQuote?.lines?.find(l => l.id === fbLine.id)
                          : undefined;
                        if (rawFbLine?.pricingTrialId || (typeof src.quotationId === 'string' && !rawFbLine)) {
                          delete stripped.pricingTrialId;
                          delete stripped.costFromPricingTrial;
                          stripped.cost = '';
                          stripped.costMasked = true;
                        }
                        return stripped;
                      }),
                    },
                  }
                : maskedInput !== entry.input ? { ...entry, input: maskedInput } : entry;
            });
          }
          out.source = src;
        }
        return out;
      };
      const stripCostingSnapshotProfit = (snapshot: any) => {
        if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return snapshot;
        const out: any = { ...snapshot };
        if (snapshot.input && typeof snapshot.input === 'object' && !Array.isArray(snapshot.input)) {
          const { targetPercent: _tp, method: _method, ...restInput } = snapshot.input;
          out.input = {
            ...restInput,
            ...(typeof restInput.basis === 'string' && restInput.basis
              ? { basis: maskQuotationProfitText(restInput.basis) }
              : {}),
            ...(typeof restInput.strategyBasis === 'string' && restInput.strategyBasis
              ? { strategyBasis: maskQuotationProfitText(restInput.strategyBasis) }
              : {}),
            ...(restInput.conversion && typeof restInput.conversion === 'object' && !Array.isArray(restInput.conversion) && typeof restInput.conversion.basis === 'string' && restInput.conversion.basis
              ? { conversion: { ...restInput.conversion, basis: maskQuotationProfitText(restInput.conversion.basis) } }
              : {}),
          };
        }
        if (snapshot.result && typeof snapshot.result === 'object' && !Array.isArray(snapshot.result)) {
          const {
            marginPercent: _mp,
            profitMargin: _pm,
            markupPercent: _mk,
            targetPercent: _rtp,
            unitDifference: _ud,
            suggestedPrice: _sp,
            suggestedQuotePrice: _sqp,
            ...restResult
          } = snapshot.result;
          out.result = restResult;
        }
        if (snapshot.target && typeof snapshot.target === 'object' && snapshot.target.line) {
          out.target = { ...snapshot.target, line: stripLineMarginFloor(snapshot.target.line) };
        }
        if (snapshot.historyEvidence) {
          out.historyEvidence = sanitizeHistoryEvidenceProfit(snapshot.historyEvidence);
        }
        return out;
      };
      if (next.market.quotations?.length) {
        const rawQuotesById = new Map((state.market?.quotations || []).map(q => [q.id, q]));
        next.market = {
          ...next.market,
          quotations: next.market.quotations.map(q => {
            const rawQ = rawQuotesById.get(q.id);
            const hasTrialCost = Boolean(
              rawQ?.lines?.some(l => Boolean(l.pricingTrialId))
              || q.lines?.some(l => Boolean((l as any).pricingTrialId || (l as any).costFromPricingTrial))
              || (Array.isArray(rawQ?.approval?.pricingTrialRefs) && rawQ!.approval!.pricingTrialRefs.length > 0),
            );
            const stripOpts = hasTrialCost ? { maskExplicitCost: true } : undefined;
            return {
              ...q,
              ...(typeof q.note === 'string' && q.note ? { note: maskQuotationProfitText(q.note) } : {}),
              ...(typeof q.deliveryEvidence === 'string' && q.deliveryEvidence ? { deliveryEvidence: maskQuotationProfitText(q.deliveryEvidence) } : {}),
              ...(typeof q.responseEvidence === 'string' && q.responseEvidence ? { responseEvidence: maskQuotationProfitText(q.responseEvidence) } : {}),
              ...(Array.isArray(q.lines) ? { lines: q.lines.map(stripLineMarginFloor) } : {}),
              ...(Array.isArray(q.costingSnapshots) ? { costingSnapshots: q.costingSnapshots.map(stripCostingSnapshotProfit) } : {}),
              ...(Array.isArray(q.feedback)
                ? {
                    feedback: q.feedback.map(entry => {
                      if (!entry || typeof entry !== 'object') return entry;
                      const maskedInput = entry.input ? sanitizeFeedbackInputProfit(entry.input) : entry.input;
                      return entry.target && typeof entry.target === 'object' && Array.isArray(entry.target.lines)
                        ? { ...entry, ...(maskedInput !== undefined ? { input: maskedInput } : {}), target: { ...entry.target, lines: entry.target.lines.map(stripLineMarginFloor) } }
                        : maskedInput !== entry.input ? { ...entry, input: maskedInput } : entry;
                    }),
                  }
                : {}),
              ...(q.approval ? { approval: stripApprovalMarginDetails(q.approval, stripOpts) } : {}),
              ...(Array.isArray(q.approvalHistory) ? { approvalHistory: q.approvalHistory.map(a => stripApprovalMarginDetails(a, stripOpts)) } : {}),
            };
          }),
        };
      }
    }
    if (next.platform) {
      const maskPricingCost = !canReadFabricCost(actor);
      if (next.platform.pricingParams?.length) {
        next.platform = {
          ...next.platform,
          pricingParams: next.platform.pricingParams.map(param => {
            const { profitMargin: _pm, reason: _reason, ...rest } = param;
            return { ...rest, profitMasked: true };
          }),
        };
      }
      if (next.platform.pricing?.length) {
        next.platform = {
          ...next.platform,
          pricing: next.platform.pricing.map(trial => {
            const {
              profitMargin: _pm,
              profitAmount: _pa,
              commissionAmount: _ca,
              deviationReason: _dr,
              purchaseCostCny: _pc,
              netUsdCost: _nc,
              fabricCostSnapshotId: _fcs,
              refundRate: _rr,
              exchangeRate: _er,
              commissionRate: _cr,
              params,
              ...rest
            } = trial;
            const maskedParams = params ? (({ profitMargin: _ppm, ...pRest }) => ({ ...pRest, profitMasked: true }))(params) : undefined;
            // 定价方程闭式求解防侧信道：缺少 sensitive:profit 时一并剥离 fabricCostSnapshotId / refundRate / exchangeRate / commissionRate 及成本/利润字段。
            const maskedBasis = typeof rest.basis === 'string'
              ? maskExplicitQuotationCostText(maskQuotationProfitText(rest.basis))
              : rest.basis;
            return {
              ...rest,
              basis: maskedBasis,
              profitMasked: true,
              costMasked: true,
              ...(maskedParams ? { params: maskedParams } : {}),
            };
          }),
        };
      }
    }
    if (next.events?.some(e => e.entityType === 'pricing' || e.entityType === 'quotation')) {
      next.events = next.events.map(e => (e.entityType === 'pricing' || e.entityType === 'quotation')
        ? { ...e, text: e.entityType === 'pricing' ? maskPricingStrategyProse(maskQuotationProfitText(e.text)) : maskQuotationProfitText(e.text) }
        : e);
    }
    if (next.notifications?.some(n => { const view = (n.target as { view?: string } | undefined)?.view; return view === 'quotations' || view === 'pricing'; })) {
      next.notifications = next.notifications.map(n => {
        const view = (n.target as { view?: string } | undefined)?.view;
        return view === 'quotations' || view === 'pricing'
          ? {
              ...n,
              title: view === 'pricing' ? maskPricingStrategyProse(maskQuotationProfitText(n.title)) : maskQuotationProfitText(n.title),
              ...(n.detail ? { detail: view === 'pricing' ? maskPricingStrategyProse(maskQuotationProfitText(n.detail)) : maskQuotationProfitText(n.detail) } : {}),
            }
          : n;
      });
    }
  }
  // BOM 成本脱敏：仅对无 sensitive:cost 且无 bom:write / bom:admin / reports:admin 的只读岗位（如后勤）掩码单位成本、人工与总成本。
  if (!canReadBomCost(actor) && next.platform?.boms?.length) {
    next.platform = {
      ...next.platform,
      boms: next.platform.boms.map(b => projectBomRecord(b, actor)),
    };
  }
  // 面料工艺核价目录与快照脱敏：无 sensitive:cost 且无 pricing:admin 时屏蔽原料单价、工厂名/备注、工费矩阵与用毛率，保留目录最小标识与快照对外建议价。
  if (!canReadFabricCost(actor) && next.platform) {
    if (next.platform.pricing?.length) {
      next.platform = {
        ...next.platform,
        pricing: next.platform.pricing.map(trial => {
          if (trial.costMasked && trial.profitMasked) return trial;
          const {
            purchaseCostCny: _pc,
            netUsdCost: _nc,
            commissionAmount: _ca,
            profitAmount: _pa,
            profitMargin: _pm,
            deviationReason: _dr,
            fabricCostSnapshotId: _fcs,
            refundRate: _rr,
            exchangeRate: _er,
            commissionRate: _cr,
            params,
            ...rest
          } = trial;
          const maskedParams = params ? (({ profitMargin: _ppm, ...pRest }) => ({ ...pRest, profitMasked: true }))(params) : undefined;
          return {
            ...rest,
            basis: typeof rest.basis === 'string' ? maskExplicitQuotationCostText(maskQuotationProfitText(rest.basis)) : rest.basis,
            costMasked: true,
            profitMasked: true,
            ...(maskedParams ? { params: maskedParams } : {}),
          };
        }),
      };
    }
    const canSeeSupplierQuote = hasScope(actor, 'suppliers:read');
    const hasStandards = Boolean(next.platform.fabricCostStandards?.length);
    const hasMaterials = Boolean(next.platform.fabricCostMaterials?.length);
    const hasSnapshots = Boolean(next.platform.fabricCostSnapshots?.length);
    if (hasStandards || hasMaterials || hasSnapshots) {
      next.platform = {
        ...next.platform,
        ...(hasStandards ? {
          fabricCostStandards: next.platform.fabricCostStandards!.map(row => ({
            id: row.id,
            version: row.version,
            active: Boolean(row.active),
            effectiveFrom: row.effectiveFrom,
            supplierName: '',
            orderTiers: [],
            baseFeeMatrix: { primaryFiberThreshold: 0, primaryFiberKeys: [], yarnCountTiers: [] },
            weightRules: { baseMinGsm: 0, baseMaxGsm: 0, heavyTiers: [] },
            seriesAddons: Array.isArray(row.seriesAddons)
              ? row.seriesAddons.filter(a => a && typeof a.id === 'string').map(a => ({ id: a.id, name: a.name, feePerMeter: 0 }))
              : [],
            specialBlendAddons: [],
            finishAddons: Array.isArray(row.finishAddons)
              ? row.finishAddons.filter(a => a && typeof a.id === 'string').map(a => ({
                  id: a.id,
                  name: a.name,
                  kind: a.kind,
                  ...(a.requiresBackingMaterialPrice ? { requiresBackingMaterialPrice: true } : {}),
                }))
              : [],
            updatedAt: row.updatedAt,
            updatedBy: '',
            costCatalogRedacted: true,
          })),
        } : {}),
        ...(hasMaterials ? {
          fabricCostMaterials: next.platform.fabricCostMaterials!.map(row => ({
            id: row.id,
            name: row.name,
            ...(row.spec ? { spec: row.spec } : {}),
            fiberKey: row.fiberKey,
            ...(typeof row.isSpecialFiber === 'boolean' ? { isSpecialFiber: row.isSpecialFiber } : {}),
            pricePerKg: 0,
            currency: 'CNY' as const,
            updatedAt: row.updatedAt,
            updatedBy: '',
            costCatalogRedacted: true,
          })),
        } : {}),
        ...(hasSnapshots ? {
          fabricCostSnapshots: next.platform.fabricCostSnapshots!.map(row => {
            const rawInput = row.input;
            const maskedInput = rawInput
              ? (() => {
                  const {
                    backingMaterialPrice: _b,
                    finishAddonBackingPrices: _fb,
                    compositions,
                    customSpecialAddons,
                    supplierQuoteCny,
                    ...rest
                  } = rawInput;
                  return {
                    ...rest,
                    ...(canSeeSupplierQuote && supplierQuoteCny !== undefined ? { supplierQuoteCny } : {}),
                    compositions: Array.isArray(compositions)
                      ? compositions.map(({ overridePricePerKg: _o, ...cr }) => cr)
                      : [],
                    ...(Array.isArray(customSpecialAddons)
                      ? { customSpecialAddons: customSpecialAddons.map(a => ({ name: typeof a.name === 'string' ? maskFabricCostText(a.name) : a.name, feePerMeter: 0 })) }
                      : {}),
                  };
                })()
              : rawInput;
            const { supplierId: _sid, note: _note, ...meta } = row;
            const res = row.result;
            const maskedResult = res
              ? {
                  standardId: res.standardId,
                  standardName: '',
                  standardVersion: res.standardVersion,
                  primaryFiberRatioPercent: 0,
                  baseFeeTierKind: 'high' as const,
                  rawMaterialLines: [],
                  rawMaterialCostCny: 0,
                  baseProcessingFee: 0,
                  orderTierAdjustment: 0,
                  weightAdjustment: 0,
                  selvedgeFee: 0,
                  seriesFee: 0,
                  specialBlendFee: 0,
                  specialBlendDetails: [],
                  fixedFinishFees: [],
                  fixedFinishTotal: 0,
                  customSpecialFees: [],
                  customSpecialTotal: 0,
                  totalProcessingFeeCny: 0,
                  baseExFactoryPriceCny: 0,
                  percentFinishFees: [],
                  percentFinishTotal: 0,
                  finalExFactoryPriceCnyExact: res.finalExFactoryPriceCny,
                  finalExFactoryPriceCny: res.finalExFactoryPriceCny,
                  matchedOrderTier: { id: '', label: '', processingAdjustment: 0, normalYieldFactor: 0 },
                  matchedYarnTier: { inputYarnCount: 0, matchedYarnCount: 0, exactMatch: true, cappedAtMax: false, tierKind: 'high' as const, fee: 0 },
                  notices: [],
                  needsManualReview: Boolean(res.needsManualReview),
                  reviewReasons: Array.isArray(res.reviewReasons) ? res.reviewReasons.map(sanitizeFabricReviewReasonForMask) : [],
                  ...(canSeeSupplierQuote && res.quoteComparison !== undefined ? { quoteComparison: res.quoteComparison } : {}),
                  costBreakdownMasked: true,
                }
              : res;
            return {
              ...meta,
              standardName: '',
              input: maskedInput,
              result: maskedResult,
            };
          }),
        } : {}),
      };
    }
    if (next.events?.some(e => e.entityType === 'pricing')) {
      const rawStandardIds = new Set((state.platform?.fabricCostStandards || []).map(s => s.id));
      const rawStandardSupplierNames = [...new Set(
        (state.platform?.fabricCostStandards || [])
          .map(s => (s.supplierName || '').trim())
          .filter(Boolean),
      )].sort((a, b) => b.length - a.length);
      next.events = next.events.map(e => (
        e.entityType === 'pricing'
          ? {
              ...e,
              text: maskPricingStrategyProse(maskFabricCostStandardText(
                maskFabricCostText(e.text),
                '（保密标准已隐藏）',
                rawStandardIds.has(e.entityId) || e.text.includes('面料核价标准') ? rawStandardSupplierNames : undefined,
              )),
            }
          : e
      ));
    }
    if (next.notifications?.some(n => (n.target as { view?: string } | undefined)?.view === 'pricing')) {
      next.notifications = next.notifications.map(n => (
        (n.target as { view?: string } | undefined)?.view === 'pricing'
          ? {
              ...n,
              title: maskPricingStrategyProse(maskFabricCostStandardText(maskFabricCostText(n.title), '（保密标准已隐藏）')),
              ...(n.detail ? { detail: maskPricingStrategyProse(maskFabricCostStandardText(maskFabricCostText(n.detail), '（保密标准已隐藏）')) } : {}),
            }
          : n
      ));
    }
    if (next.market?.quotations?.length) {
      next.market = {
        ...next.market,
        quotations: next.market.quotations.map(q => ({
          ...q,
          ...(q.approval ? { approval: sanitizeApprovalFabricDetails(q.approval) } : {}),
          ...(Array.isArray(q.approvalHistory) && q.approvalHistory.length
            ? { approvalHistory: q.approvalHistory.map(sanitizeApprovalFabricDetails) }
            : {}),
        })),
      };
    }
  } else if (!hasScope(actor, 'suppliers:read') && next.platform) {
    // 具备核价成本查看权限但无 suppliers:read 时，保留核价标准/快照成本口径（兼容 W58/W151/W174/W36），但剥离供应商档案外键 supplierId。
    const hasStandards = Boolean(next.platform.fabricCostStandards?.some(row => Boolean(row.supplierId)));
    const hasSnapshots = Boolean(next.platform.fabricCostSnapshots?.some(row => Boolean(row.supplierId)));
    if (hasStandards || hasSnapshots) {
      next.platform = {
        ...next.platform,
        ...(hasStandards
          ? {
              fabricCostStandards: next.platform.fabricCostStandards!.map(row => {
                if (!row.supplierId) return row;
                const { supplierId: _sid, ...rest } = row;
                return rest;
              }),
            }
          : {}),
        ...(hasSnapshots
          ? {
              fabricCostSnapshots: next.platform.fabricCostSnapshots!.map(row => {
                if (!row.supplierId) return row;
                const { supplierId: _sid, ...meta } = row;
                return meta;
              }),
            }
          : {}),
      };
    }
  }
  // 审批提级通知（target.view === 'approvals'）与同源审批事件（entityType === 'approval'）统一按审批类型与 actor 敏感权限/Agent 身份脱敏，避免绕过 listReviews 暴露银行账号、利润或采购价。
  if (next.notifications?.some(n => (n.target as { view?: string } | undefined)?.view === 'approvals')) {
    next.notifications = next.notifications.map(n => {
      const target = n.target as { view?: string; id?: string } | undefined;
      if (target?.view !== 'approvals') return n;
      const reviewId = typeof target.id === 'string' ? target.id : '';
      return {
        ...n,
        title: maskReviewTextForActor(state, reviewId, null, undefined, n.title, actor),
        ...(n.detail ? { detail: maskReviewTextForActor(state, reviewId, null, undefined, n.detail, actor) } : {}),
      };
    });
  }
  if (next.events?.some(e => e.entityType === 'approval' && typeof e.text === 'string')) {
    next.events = next.events.map(e => (
      e.entityType === 'approval' && typeof e.text === 'string'
        ? { ...e, text: maskReviewTextForActor(state, e.entityId || '', null, undefined, e.text, actor) }
        : e
    ));
  }
  // BP2-01 / CI2-04 / CN2-05：风险台账（platform.risks）、风险事件（entityType === 'risk'）与风险通知（target.view === 'risks'）读侧投影脱敏，与 projectReviewTask('risk') 及 agentRead 保持完全同口径。
  const riskMaskCtx = buildRiskProjectionContext(state, actor);
  if (riskMaskCtx) {
    if (next.platform?.risks?.length) {
      next.platform = {
        ...next.platform,
        risks: next.platform.risks.map(r => projectRiskRowWithContext(state, r, riskMaskCtx)),
      };
    }
    if (next.notifications?.some(n => (n.target as { view?: string } | undefined)?.view === 'risks')) {
      next.notifications = next.notifications.map(n => {
        const target = n.target as { view?: string; id?: string } | undefined;
        if (target?.view !== 'risks') return n;
        const riskId = typeof target.id === 'string' ? target.id : '';
        return {
          ...n,
          title: riskMaskCtx.maskRiskText(riskId, n.title),
          ...(n.detail ? { detail: riskMaskCtx.maskRiskText(riskId, n.detail) } : {}),
        };
      });
    }
    if (next.events?.some(e => e.entityType === 'risk' && typeof e.text === 'string')) {
      next.events = next.events.map(e => (
        e.entityType === 'risk' && typeof e.text === 'string'
          ? { ...e, text: riskMaskCtx.maskRiskText(e.entityId || '', e.text) }
          : e
      ));
    }
  }
  // 统一补齐报价成本、产品成本/来源价、面料核价与共享邮箱提议脱敏（递归解包 + fail-closed）。
  maskAdditionalSensitiveProposals(next, actor, state);
  const restrictedFiles = new Set(scopedHiddenFiles(next));
  // 印章图片只给公司管理员（本机空间为所有者）与该章用印人，Agent 一律不给；用印与签字记录按所涉业务记录裁剪（见 mistSeals）。
  const maintainer = fileMaintainer(actor, ownerId);
  projectTrimCatalog(next, { hideSupplierTerms: !productSourcePriceVisible, hideSupplierIdentity: !hasScope(actor, 'suppliers:read') });
  projectGarmentMaterials(next, { hideSupplierOffers: !productSourcePriceVisible, hideSupplierIdentity: !hasScope(actor, 'suppliers:read') });
  for (const id of projectSeals(state, next, actor.userId, maintainer, isAgentPrincipalLike(actor))) restrictedFiles.add(id);
  // Re-uploading identical bytes does not remove an existing source restriction.
  for (const id of restrictedSensitiveFiles(state, actor, ownerId, privacy)) restrictedFiles.add(id);
  if (restrictedFiles.size > 0 && next.payables?.requests?.some(r => r.fileIds?.some(fid => restrictedFiles.has(fid)))) {
    next.payables = {
      ...next.payables,
      requests: next.payables.requests.map(r => (
        r.fileIds?.some(fid => restrictedFiles.has(fid))
          ? { ...r, fileIds: r.fileIds.filter(fid => !restrictedFiles.has(fid)) }
          : r
      )),
    };
  }
  const handoffFiles=scope&&hasScope(actor,'orders:read')&&hasScope(actor,'orders:write')?scopedMaterialDeliveryFileIds(state,scope,actor.userId):new Set<string>();
  next.files = visibleFiles(state, next, actor.userId, ownerId,handoffFiles).filter(file => !restrictedFiles.has(file.id));
  if (!hasScope(actor, 'relations:read') && next.files.length > 0) {
    const safeDocFileNameById = new Map<string, string>();
    for (const st of state.customerStatements || []) {
      if (st?.fileId) safeDocFileNameById.set(st.fileId, st.statementNo ? `${st.statementNo}.pdf` : PROCUREMENT_PRICE_MASKED_TEXT);
    }
    for (const c of state.platform?.credits || []) {
      for (const v of c?.printVersions || []) {
        if (v?.fileId) safeDocFileNameById.set(v.fileId, c.code ? `${c.code}-v${v.version}.pdf` : PROCUREMENT_PRICE_MASKED_TEXT);
      }
    }
    for (const lc of state.letterOfCredits || []) {
      (lc?.fileIds || []).forEach((fid, idx) => {
        if (fid) safeDocFileNameById.set(fid, lc.code ? `${lc.code}-${idx + 1}.pdf` : PROCUREMENT_PRICE_MASKED_TEXT);
      });
    }
    if (safeDocFileNameById.size > 0) {
      next.files = next.files.map(file => {
        const safeName = safeDocFileNameById.get(file.id);
        return safeName && file.name !== safeName ? { ...file, name: safeName } : file;
      });
    }
  }
  if (!hasScope(actor, 'suppliers:read') && next.files.length > 0) {
    const safePoFileNameById = new Map<string, string>();
    for (const po of state.fulfillment?.purchases || []) {
      for (const doc of po?.documents || []) {
        if (doc?.fileId) safePoFileNameById.set(doc.fileId, `${(po.code || (doc as any).number || 'PO').trim()}.pdf`);
      }
    }
    if (safePoFileNameById.size > 0) {
      next.files = next.files.map(file => {
        const safeName = safePoFileNameById.get(file.id);
        return safeName && file.name !== safeName ? { ...file, name: safeName } : file;
      });
    }
  }
  if (shouldMaskSharedMail && emailScope && next.files.length > 0) {
    const sharedMailFileIds = new Set<string>();
    for (const m of emailScope.messages) {
      if (!isSharedOrOrphanMailAccount(m.accountId)) continue;
      for (const att of m.attachments || []) if (att?.fileId) sharedMailFileIds.add(att.fileId);
    }
    for (const d of emailScope.drafts) {
      if (!isSharedOrOrphanMailAccount(d.accountId)) continue;
      for (const fid of d.fileIds || []) if (fid) sharedMailFileIds.add(fid);
    }
    for (const s of emailScope.sends) {
      if (!isSharedOrOrphanMailAccount(s.accountId)) continue;
      for (const fid of s.fileIds || []) if (fid) sharedMailFileIds.add(fid);
    }
    if (sharedMailFileIds.size > 0) {
      const nonMailRefs = referencedFiles({ ...next, email: undefined, files: [] } as unknown as MistState, new Set(sharedMailFileIds));
      next.files = next.files.map(file => {
        if (!sharedMailFileIds.has(file.id) || nonMailRefs.has(file.id) || typeof file.name !== 'string') return file;
        const maskedName = maskStructuredSharedText(file.name) as string;
        return maskedName === file.name ? file : { ...file, name: maskedName };
      });
    }
  }
  sanitizeDevelopmentReferenceState(next);
  const costVisible=hasScope(actor,'reports:admin')&&!hidden.some(s=>['orders','procurement','receivables','payables'].includes(s.key));
  let costClaimBasis:OrderClaimCostBasis[]|null=null;
  if(costVisible)try{costClaimBasis=financialClaimCostBasis(state,new Set((next.orders??[]).map(order=>order.id)));}catch(error){if(!(error instanceof MistCommandError))throw error;}
  if ('teamReports' in state) (next as MistState & {teamReports?:import('../shared/mistTeam').TeamWeeklyArchiveView[]}).teamReports = projectTeamReports(state,next,actor,scope,reportWorkspaceId);
  // Invoice readers need the payment anchor date, not unrestricted transport or POD evidence.
  const hasDeliveryAcceptanceInvoice = (next.invoices || []).some(inv => inv.receivableDueCondition?.kind === 'deliveryAcceptance');
  const ciDocsById = hasDeliveryAcceptanceInvoice
    ? new Map((state.fulfillment?.documents || []).filter(d => d.type === 'CI').map(d => [d.id, d]))
    : null;
  const shipmentsById = hasDeliveryAcceptanceInvoice
    ? new Map((state.fulfillment?.shipments || []).map(s => [s.id, s]))
    : null;
  next.invoices=(next.invoices||[]).map(invoice=>{
    const {receivableDueSource:_untrusted,...safe}=invoice;if(invoice.receivableDueCondition?.kind!=='deliveryAcceptance')return safe;
    const rawDoc = invoice.sourceDocumentId ? ciDocsById?.get(invoice.sourceDocumentId) : undefined;
    const document = rawDoc && rawDoc.invoiceId === invoice.id && rawDoc.orderId === invoice.orderId ? rawDoc : undefined;
    const shipment = document?.shipmentId ? shipmentsById?.get(document.shipmentId) : undefined;
    const condition = document?.receivableDueCondition;
    const sourceCurrent=!invoice.voidedAt&&document?.status==='issued'&&!!shipment&&condition?.kind===invoice.receivableDueCondition.kind&&condition.days===invoice.receivableDueCondition.days&&condition.terms===invoice.receivableDueCondition.terms;
    return {...safe,receivableDueSource:{sourceCurrent,...(sourceCurrent?{shipmentId:shipment!.id,...(shipment!.delivered?{deliveryAt:shipment!.delivered.at}:{})}:{})}};
  });
  // Product-only readers can return the same physical sample without receiving inventory/receipt identities.
  if(Array.isArray(next.fulfillment?.sampleMovements))next.fulfillment.sampleMovements=next.fulfillment.sampleMovements.map(movement=>{
    const {commercialReturn:_untrusted,...safe}=movement;
    if(!safe.commercialLoan||hasScope(actor,'inventory:read'))return safe;
    const {commercialLoan,...publicMovement}=safe;
    return {...publicMovement,commercialReturn:{location:commercialLoan.sampleLocation,quantity:commercialLoan.quantity,unit:commercialLoan.unit}};
  });
  // BP2-04：无 suppliers:read 时脱敏样品流转（incomingTransfer / referenceTransfer / returnFactory）、开发案寄厂杂费与开票申请快照（devs[].billing）及开发寄厂事件/通知中的供应商身份。
  if (!hasScope(actor, 'suppliers:read')) {
    const activeCustNames = new Set(
      [
        ...(state.customers || []).map(c => c?.name),
        ...(state.market?.relations || [])
          .filter(rel => Boolean(rel.customerId))
          .flatMap(rel => [rel.name, ...(rel.supplierRelationSource ? rel.supplierRelationSource.customerAliases : (rel.aliases || []))]),
      ]
        .map(v => (typeof v === 'string' ? v.trim() : ''))
        .filter(Boolean),
    );
    const devSupplierNames = [
      ...new Set(
        [
          ...(state.market?.suppliers || []).flatMap(s => [s?.name, typeof s?.address === 'string' && s.address.trim().length >= 6 ? s.address : '']),
          ...(state.fulfillment?.sampleMovements || []).flatMap(m => [
            m?.incomingTransfer?.supplierName,
            m?.referenceTransfer?.supplierName,
            m?.kind === 'returnFactory' ? m.person : undefined,
          ]),
          ...(state.market?.relations || [])
            .filter(rel => !rel.customerId && (rel.supplierId || rel.category === 'Supplier'))
            .flatMap(rel => [rel.name, ...(rel.aliases || [])]),
          ...(state.market?.relations || [])
            .filter(rel => Boolean(rel.customerId && rel.supplierRelationSource))
            .flatMap(rel => [rel.supplierRelationSource!.supplierName, ...(rel.supplierRelationSource!.relation?.aliases || [])]),
        ]
          .map(v => (typeof v === 'string' ? v.trim() : ''))
          .filter(v => Boolean(v) && !activeCustNames.has(v)),
      ),
    ].sort((a, b) => b.length - a.length);
    if (Array.isArray(next.fulfillment?.sampleMovements) && next.fulfillment.sampleMovements.some(m => m.incomingTransfer || m.referenceTransfer || m.kind === 'returnFactory' || (devSupplierNames.length > 0 && (typeof m.sourceLocation === 'string' || typeof m.commercialReturn?.location === 'string' || typeof m.commercialLoan?.sampleLocation === 'string')))) {
      next.fulfillment = {
        ...next.fulfillment,
        sampleMovements: next.fulfillment.sampleMovements.map(movement => {
          const hasTransfer = Boolean(movement.incomingTransfer || movement.referenceTransfer || movement.kind === 'returnFactory');
          const hasLoc = devSupplierNames.length > 0 && (typeof movement.sourceLocation === 'string' || typeof movement.commercialReturn?.location === 'string' || typeof movement.commercialLoan?.sampleLocation === 'string');
          if (!hasTransfer && !hasLoc) return movement;
          const transferNames = [
            movement.incomingTransfer?.supplierName,
            movement.referenceTransfer?.supplierName,
            ...(movement.kind === 'returnFactory' && typeof movement.person === 'string' ? [movement.person] : []),
            ...devSupplierNames,
          ].filter((v): v is string => typeof v === 'string' && Boolean(v.trim()) && !activeCustNames.has(v.trim()));
          const sortedNames = [...new Set(transferNames.map(v => v.trim()))].sort((a, b) => b.length - a.length);
          const maskTransfer = <T extends { supplierId: string; supplierName: string; delivery?: { recipient?: string; address?: string; evidence?: string } }>(tr: T): T => ({
            ...tr,
            supplierId: '',
            supplierName: PROCUREMENT_PRICE_MASKED_TEXT,
            ...(tr.delivery
              ? {
                  delivery: {
                    ...tr.delivery,
                    ...(typeof tr.delivery.recipient === 'string' ? { recipient: replaceKnownSupplierNames(tr.delivery.recipient, sortedNames) } : {}),
                    ...(typeof tr.delivery.address === 'string' ? { address: replaceKnownSupplierNames(tr.delivery.address, sortedNames) } : {}),
                    ...(typeof tr.delivery.evidence === 'string' ? { evidence: replaceKnownSupplierNames(tr.delivery.evidence, sortedNames) } : {}),
                  },
                }
              : {}),
          });
          return {
            ...movement,
            ...(typeof movement.person === 'string'
              ? { person: replaceKnownSupplierNames(movement.person, sortedNames) }
              : {}),
            ...(typeof movement.location === 'string' ? { location: replaceKnownSupplierNames(movement.location, sortedNames) } : {}),
            ...(typeof movement.sourceLocation === 'string' ? { sourceLocation: replaceKnownSupplierNames(movement.sourceLocation, sortedNames) } : {}),
            ...(movement.commercialReturn && typeof movement.commercialReturn.location === 'string'
              ? { commercialReturn: { ...movement.commercialReturn, location: replaceKnownSupplierNames(movement.commercialReturn.location, sortedNames) } }
              : {}),
            ...(movement.commercialLoan && typeof movement.commercialLoan.sampleLocation === 'string'
              ? { commercialLoan: { ...movement.commercialLoan, sampleLocation: replaceKnownSupplierNames(movement.commercialLoan.sampleLocation, sortedNames) } }
              : {}),
            ...(typeof (movement as { destination?: unknown }).destination === 'string'
              ? { destination: replaceKnownSupplierNames((movement as { destination: string }).destination, sortedNames) }
              : {}),
            ...(typeof movement.note === 'string' ? { note: replaceKnownSupplierNames(movement.note, sortedNames) } : {}),
            ...(movement.incomingTransfer ? { incomingTransfer: maskTransfer(movement.incomingTransfer) } : {}),
            ...(movement.referenceTransfer ? { referenceTransfer: maskTransfer(movement.referenceTransfer) } : {}),
          };
        }),
      };
    }
    if (
      Array.isArray(next.devs)
      && devSupplierNames.length > 0
      && next.devs.some(d => d.billing?.expenses?.length || d.billing?.charges?.length || d.billing?.invoices?.length || d.billing?.request?.lines?.length || d.billing?.requestHistory?.length)
    ) {
      const maskBillingReq = <T extends { lines?: Array<{ label?: string }>; reason?: string }>(req: T): T => ({
        ...req,
        ...(typeof req.reason === 'string' ? { reason: replaceKnownSupplierNames(req.reason, devSupplierNames) } : {}),
        ...(Array.isArray(req.lines) && req.lines.length > 0
          ? {
              lines: req.lines.map(line => (
                typeof line.label === 'string'
                  ? { ...line, label: replaceKnownSupplierNames(line.label, devSupplierNames) }
                  : line
              )),
            }
          : {}),
      });
      next.devs = next.devs.map(d => (
        d.billing && (d.billing.expenses?.length || d.billing.charges?.length || d.billing.invoices?.length || d.billing.request?.lines?.length || d.billing.requestHistory?.length)
          ? {
              ...d,
              billing: {
                ...d.billing,
                ...(Array.isArray(d.billing.expenses)
                  ? {
                      expenses: d.billing.expenses.map(exp => (
                        typeof exp.description === 'string'
                          ? { ...exp, description: replaceKnownSupplierNames(exp.description, devSupplierNames) }
                          : exp
                      )),
                    }
                  : {}),
                ...(Array.isArray(d.billing.charges)
                  ? {
                      charges: d.billing.charges.map(ch => ({
                        ...ch,
                        ...(typeof ch.description === 'string' ? { description: replaceKnownSupplierNames(ch.description, devSupplierNames) } : {}),
                        ...(typeof ch.evidence === 'string' ? { evidence: replaceKnownSupplierNames(ch.evidence, devSupplierNames) } : {}),
                        ...(ch.voided && typeof ch.voided.reason === 'string'
                          ? { voided: { ...ch.voided, reason: replaceKnownSupplierNames(ch.voided.reason, devSupplierNames) } }
                          : {}),
                      })),
                    }
                  : {}),
                ...(Array.isArray(d.billing.invoices)
                  ? {
                      invoices: d.billing.invoices.map(inv => ({
                        ...inv,
                        ...(Array.isArray(inv.lines)
                          ? {
                              lines: inv.lines.map(ln => ({
                                ...ln,
                                ...(typeof ln.description === 'string' ? { description: replaceKnownSupplierNames(ln.description, devSupplierNames) } : {}),
                                ...(typeof ln.evidence === 'string' ? { evidence: replaceKnownSupplierNames(ln.evidence, devSupplierNames) } : {}),
                              })),
                            }
                          : {}),
                      })),
                    }
                  : {}),
                ...(d.billing.request ? { request: maskBillingReq(d.billing.request) } : {}),
                ...(Array.isArray(d.billing.requestHistory)
                  ? { requestHistory: d.billing.requestHistory.map(maskBillingReq) }
                  : {}),
              },
            }
          : d
      ));
    }
    if (devSupplierNames.length > 0) {
      const isDevDispatchProse = (s: string | undefined) => typeof s === 'string' && /(?:来样寄厂|参考实物寄厂|参考实物归还|原样退回|退还工厂)/.test(s);
      if (next.events?.some(e => (e.entityType === 'development' || e.entityType === 'sample') && isDevDispatchProse(e.text))) {
        next.events = next.events.map(e => (
          (e.entityType === 'development' || e.entityType === 'sample') && isDevDispatchProse(e.text)
            ? { ...e, text: replaceKnownSupplierNames(e.text, devSupplierNames) }
            : e
        ));
      }
      if (next.notifications?.some(n => {
        const view = String((n.target as { view?: string } | undefined)?.view || '');
        return (view === 'development' || view === 'development/detail' || view === 'samples') && (isDevDispatchProse(n.title) || isDevDispatchProse(n.detail));
      })) {
        next.notifications = next.notifications.map(n => {
          const view = String((n.target as { view?: string } | undefined)?.view || '');
          if (view !== 'development' && view !== 'development/detail' && view !== 'samples') return n;
          if (!isDevDispatchProse(n.title) && !isDevDispatchProse(n.detail)) return n;
          return {
            ...n,
            title: replaceKnownSupplierNames(n.title, devSupplierNames),
            ...(typeof n.detail === 'string' ? { detail: replaceKnownSupplierNames(n.detail, devSupplierNames) } : {}),
          };
        });
      }
    }
  }
  // CQ2-02: 基于原始 state 对 sampleRequests / shippingTerms / allocations / financeReversals / fulfillment.documents / tasks 执行权威跨权脱敏投影。
  const cq2HiddenParties = collectHiddenPartyNamesForActor(state, actor);
  const cq2HideCust = !hasScope(actor, 'relations:read');
  const cq2HideSup = !hasScope(actor, 'suppliers:read');
  const cq2HideCompanyBank = isAgentPrincipal;
  const cq2HideSupplierBank = !supplierBankVisible;
  const cq2CompanyBankHints = (cq2HideCompanyBank || cq2HideSupplierBank) ? collectCompanyBankMaskHints(state) : null;
  const cq2SupplierBankHints = cq2HideSupplierBank ? collectSupplierBankMaskHints(state) : null;
  const cq2HumanSupplierBankHints = !cq2HideCompanyBank && cq2HideSupplierBank && cq2SupplierBankHints
    ? filterSupplierBankHintsForHuman(cq2SupplierBankHints, cq2CompanyBankHints)
    : null;
  const cq2MergedAgentBankHints = cq2HideCompanyBank
    ? {
      accountNos: [...new Set([...(cq2CompanyBankHints?.accountNos || []), ...(cq2SupplierBankHints?.accountNos || [])])],
      swifts: [...new Set([...(cq2CompanyBankHints?.swifts || []), ...(cq2SupplierBankHints?.swifts || [])])],
    }
    : null;
  const cq2RedactText = (val: string, withBank = false): string => {
    let out = val;
    if (cq2HiddenParties.customerNames.length) out = replaceKnownPartyNames(out, cq2HiddenParties.customerNames);
    if (cq2HiddenParties.supplierNames.length) out = replaceKnownPartyNames(out, cq2HiddenParties.supplierNames);
    if (withBank) {
      if (cq2HideCompanyBank) {
        if (cq2MergedAgentBankHints && (cq2MergedAgentBankHints.accountNos.length || cq2MergedAgentBankHints.swifts.length)) {
          out = maskSupplierBankTextWithHints(out, cq2MergedAgentBankHints.accountNos, cq2MergedAgentBankHints.swifts);
        }
        out = maskSupplierBankSummary(out);
      } else if (cq2HideSupplierBank && cq2HumanSupplierBankHints) {
        out = maskLabeledBankAccounts(
          maskExplicitSwiftLabels(
            maskKnownBankHintsOnly(out, cq2HumanSupplierBankHints.accountNos, cq2HumanSupplierBankHints.swifts),
            cq2CompanyBankHints?.swifts ?? [],
          ),
          cq2CompanyBankHints?.accountNos ?? [],
        );
      }
    }
    return out;
  };
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.sampleRequests?.length) {
    next.sampleRequests = next.sampleRequests.map(sr => ({
      ...sr,
      ...(cq2HideCust ? {
        customer: sr.customer ? '已隐藏' : sr.customer,
        customerId: '',
        recipient: sr.recipient ? '已隐藏' : sr.recipient,
        address: sr.address ? '已隐藏' : sr.address,
      } : {}),
      ...(typeof sr.description === 'string' && sr.description ? { description: cq2RedactText(sr.description, true) } : {}),
      ...(typeof sr.note === 'string' && sr.note ? { note: cq2RedactText(sr.note, true) } : {}),
      ...(Array.isArray(sr.shipments) ? {
        shipments: sr.shipments.map(sh => {
          const rec = sh as Record<string, any>;
          return {
            ...sh,
            ...(cq2HideCust && 'recipient' in rec ? { recipient: rec.recipient ? '已隐藏' : rec.recipient } : {}),
            ...(cq2HideCust && 'address' in rec ? { address: rec.address ? '已隐藏' : rec.address } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
          };
        }),
      } : {}),
    }));
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.fulfillment?.shippingTerms?.length) {
    next.fulfillment = {
      ...next.fulfillment,
      shippingTerms: next.fulfillment.shippingTerms.map(st => ({
        ...st,
        ...(cq2HideCust && typeof st.consignee === 'string' && st.consignee ? { consignee: '已隐藏' } : {}),
        ...(typeof st.evidence === 'string' && st.evidence ? { evidence: cq2RedactText(st.evidence, true) } : {}),
        ...(typeof (st as { note?: string }).note === 'string' && (st as { note?: string }).note ? { note: cq2RedactText((st as { note?: string }).note!, true) } : {}),
      })),
    };
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.allocations?.length) {
    next.allocations = next.allocations.map(al => {
      const rec = al as Record<string, any>;
      return {
        ...al,
        ...(cq2HideCust && typeof rec.customer === 'string' && rec.customer ? { customer: '已隐藏' } : {}),
        ...(cq2HideCust && 'customerId' in rec ? { customerId: '' } : {}),
        ...(typeof al.payerBasis === 'string' && al.payerBasis ? { payerBasis: cq2RedactText(al.payerBasis, true) } : {}),
        ...(typeof al.rateBasis === 'string' && al.rateBasis ? { rateBasis: cq2RedactText(al.rateBasis, true) } : {}),
      };
    });
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.financeReversals?.length) {
    next.financeReversals = next.financeReversals.map(rv => {
      const rec = rv as Record<string, any>;
      return {
        ...rv,
        ...(typeof rv.reason === 'string' && rv.reason ? { reason: cq2RedactText(rv.reason, true) } : {}),
        ...(rec.allocation && typeof rec.allocation === 'object' ? {
          allocation: {
            ...rec.allocation,
            ...(typeof rec.allocation.payerBasis === 'string' && rec.allocation.payerBasis ? { payerBasis: cq2RedactText(rec.allocation.payerBasis, true) } : {}),
            ...(typeof rec.allocation.rateBasis === 'string' && rec.allocation.rateBasis ? { rateBasis: cq2RedactText(rec.allocation.rateBasis, true) } : {}),
          },
        } : {}),
      };
    });
  }
  const projectGeneratedDocRecord = <T extends Record<string, any>>(
    g: T,
    fallbackNumber?: string,
    opts?: { maskFileNameForCustomer?: boolean; maskRowCustomerCode?: boolean; clearFileId?: boolean },
  ): T => {
    const snap = g.snapshot as Record<string, any> | undefined;
    const redactBilingual = (b: any) => (
      b && typeof b === 'object'
        ? {
            ...b,
            ...(typeof b.zh === 'string' && b.zh ? { zh: cq2RedactText(b.zh, true) } : {}),
            ...(typeof b.en === 'string' && b.en ? { en: cq2RedactText(b.en, true) } : {}),
          }
        : b
    );
    const nextSnap = snap ? {
      ...snap,
      ...(snap.title ? { title: redactBilingual(snap.title) } : {}),
      ...(Array.isArray(snap.paragraphs) ? {
        paragraphs: snap.paragraphs.map((para: any) => (
          para && typeof para === 'object'
            ? {
                ...para,
                ...(para.title ? { title: redactBilingual(para.title) } : {}),
                ...(typeof para.text === 'string' ? { text: cq2RedactText(para.text, true) } : {}),
              }
            : para
        )),
      } : {}),
      ...(Array.isArray(snap.parties) ? {
        parties: snap.parties.map((party: any) => ({
          ...party,
          ...(typeof party?.name === 'string' && party.name ? { name: cq2RedactText(party.name, true) } : {}),
          ...(typeof party?.detail === 'string' && party.detail ? { detail: cq2RedactText(party.detail, true) } : {}),
        })),
      } : {}),
      ...(Array.isArray(snap.facts) ? {
        facts: snap.facts.map((fact: any) => (
          typeof fact?.value === 'string' && fact.value ? { ...fact, value: cq2RedactText(fact.value, true) } : fact
        )),
      } : {}),
      ...(Array.isArray(snap.signatures) ? {
        signatures: snap.signatures.map((sig: any) => (
          typeof sig?.name === 'string' && sig.name ? { ...sig, name: cq2RedactText(sig.name, true) } : sig
        )),
      } : {}),
      ...(snap.table && (Array.isArray(snap.table.rows) || Array.isArray(snap.table.totals)) ? {
        table: {
          ...snap.table,
          ...(Array.isArray(snap.table.rows) ? {
            rows: snap.table.rows.map((row: any) => {
              if (Array.isArray(row)) {
                return row.map((cell: any) => (typeof cell === 'string' && cell ? cq2RedactText(cell, true) : cell));
              }
              if (row && typeof row === 'object') {
                const nextRow: Record<string, unknown> = { ...row };
                for (const [k, v] of Object.entries(row)) {
                  if (opts?.maskRowCustomerCode && cq2HideCust && k === 'code' && typeof v === 'string' && v) {
                    nextRow[k] = '已隐藏';
                  } else if (typeof v === 'string' && v) {
                    nextRow[k] = cq2RedactText(v, true);
                  }
                }
                return nextRow;
              }
              return row;
            }),
          } : {}),
          ...(Array.isArray(snap.table.totals) ? {
            totals: snap.table.totals.map((tot: any) => (
              tot && typeof tot === 'object'
                ? {
                    ...tot,
                    ...(tot.label ? { label: redactBilingual(tot.label) } : {}),
                    ...(typeof tot.value === 'string' && tot.value ? { value: cq2RedactText(tot.value, true) } : {}),
                  }
                : tot
            )),
          } : {}),
        },
      } : {}),
    } : undefined;
    const hideCustFileName = opts?.maskFileNameForCustomer ?? cq2HideCust;
    return {
      ...g,
      ...(opts?.clearFileId && 'fileId' in g ? { fileId: '' } : {}),
      ...(typeof g.fileName === 'string'
        ? (hideCustFileName
          ? { fileName: `${g.number || fallbackNumber || g.kind || 'DOC'}.pdf` }
          : (cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank)
            ? { fileName: cq2RedactText(g.fileName, true) }
            : {})
        : {}),
      ...(nextSnap ? { snapshot: nextSnap } : {}),
    };
  };
  const ct2InternalOrderIds = cq2HideCust
    ? new Set((state.orders || []).filter(o => o?.governance?.contract?.kind === 'internal').map(o => o.id))
    : null;
  const ct2InternalShipmentIds = cq2HideCust && ct2InternalOrderIds
    ? new Set(
        (state.fulfillment?.shipments || [])
          .filter(sh => sh?.lines?.length && sh.lines.every(l => l?.orderId && ct2InternalOrderIds.has(l.orderId)))
          .map(sh => sh.id),
      )
    : null;
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.fulfillment?.documents?.length) {
    next.fulfillment = {
      ...next.fulfillment,
      documents: next.fulfillment.documents.map(doc => {
        const isInternalDoc = Boolean(
          ct2InternalOrderIds && (
            (doc.orderId && ct2InternalOrderIds.has(doc.orderId) && (!doc.shipmentId || ct2InternalShipmentIds?.has(doc.shipmentId)))
            || (!doc.orderId && doc.shipmentId && ct2InternalShipmentIds?.has(doc.shipmentId))
          ),
        );
        const rawBl = (doc as Record<string, any>).bl;
        const nextBl = rawBl && typeof rawBl === 'object' ? {
          ...rawBl,
          ...(rawBl.draftConfirmed && typeof rawBl.draftConfirmed.evidence === 'string' && rawBl.draftConfirmed.evidence
            ? { draftConfirmed: { ...rawBl.draftConfirmed, evidence: cq2RedactText(rawBl.draftConfirmed.evidence, true) } }
            : {}),
          ...(rawBl.released && typeof rawBl.released.evidence === 'string' && rawBl.released.evidence
            ? { released: { ...rawBl.released, evidence: cq2RedactText(rawBl.released.evidence, true) } }
            : {}),
        } : undefined;
        return {
          ...doc,
          ...(cq2HideCust && !isInternalDoc && Array.isArray(doc.fileIds) ? { fileIds: [] } : {}),
          ...(typeof doc.title === 'string' && doc.title ? { title: cq2RedactText(doc.title, true) } : {}),
          ...(typeof doc.content === 'string' && doc.content ? { content: cq2RedactText(doc.content, true) } : {}),
          ...(typeof doc.externalRef === 'string' && doc.externalRef ? { externalRef: cq2RedactText(doc.externalRef, true) } : {}),
          ...(doc.externalIssue ? {
            externalIssue: {
              ...doc.externalIssue,
              ...(typeof doc.externalIssue.issuer === 'string' && doc.externalIssue.issuer ? { issuer: cq2RedactText(doc.externalIssue.issuer, true) } : {}),
              ...(typeof (doc.externalIssue as { evidence?: string }).evidence === 'string' && (doc.externalIssue as { evidence?: string }).evidence
                ? { evidence: cq2RedactText((doc.externalIssue as { evidence?: string }).evidence!, true) }
                : {}),
            },
          } : {}),
          ...(nextBl ? { bl: nextBl } : {}),
          ...(doc.financeRejection && typeof doc.financeRejection.reason === 'string' && doc.financeRejection.reason
            ? { financeRejection: { ...doc.financeRejection, reason: cq2RedactText(doc.financeRejection.reason, true) } }
            : {}),
          ...(Array.isArray(doc.generated) ? {
            generated: doc.generated.map(g => projectGeneratedDocRecord(g, doc.number, { clearFileId: cq2HideCust && !isInternalDoc, maskFileNameForCustomer: cq2HideCust && !isInternalDoc })),
          } : {}),
        };
      }),
    };
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.orders?.some(o => Array.isArray((o as any).documents) && (o as any).documents.length > 0)) {
    next.orders = next.orders.map(o => {
      const docs = (o as any).documents;
      if (!Array.isArray(docs) || !docs.length) return o;
      const isInternalOrder = o.governance?.contract?.kind === 'internal';
      return {
        ...o,
        documents: docs.map((g: any) => projectGeneratedDocRecord(g, o.code, { maskFileNameForCustomer: cq2HideCust && !isInternalOrder, clearFileId: cq2HideCust && !isInternalOrder })),
      } as typeof o;
    });
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.market?.quotations?.some(q => Array.isArray((q as any).documents) && (q as any).documents.length > 0)) {
    next.market = {
      ...next.market,
      quotations: next.market.quotations.map(q => {
        const docs = (q as any).documents;
        if (!Array.isArray(docs) || !docs.length) return q;
        return {
          ...q,
          documents: docs.map((d: any) => {
            const snap = d?.snapshot && typeof d.snapshot === 'object' ? d.snapshot : undefined;
            const nextSnap = snap
              ? {
                  ...snap,
                  ...(snap.customer && typeof snap.customer === 'object'
                    ? {
                        customer: cq2HideCust
                          ? { id: '', name: '已隐藏', country: '', city: '' }
                          : {
                              ...snap.customer,
                              ...(typeof snap.customer.name === 'string' && snap.customer.name ? { name: cq2RedactText(snap.customer.name, true) } : {}),
                              ...(typeof snap.customer.city === 'string' && snap.customer.city ? { city: cq2RedactText(snap.customer.city, true) } : {}),
                            },
                      }
                    : {}),
                  ...(typeof snap.note === 'string' && snap.note ? { note: cq2RedactText(snap.note, true) } : {}),
                  ...(typeof snap.deliveryTerms === 'string' && snap.deliveryTerms ? { deliveryTerms: cq2RedactText(snap.deliveryTerms, true) } : {}),
                  ...(typeof snap.paymentTerms === 'string' && snap.paymentTerms ? { paymentTerms: cq2RedactText(snap.paymentTerms, true) } : {}),
                  ...(Array.isArray(snap.lines)
                    ? {
                        lines: snap.lines.map((line: any) => (
                          line && typeof line === 'object'
                            ? {
                                ...line,
                                ...(typeof line.name === 'string' && line.name ? { name: cq2RedactText(line.name, true) } : {}),
                                ...(typeof line.style === 'string' && line.style ? { style: cq2RedactText(line.style, true) } : {}),
                                ...(typeof line.specification === 'string' && line.specification ? { specification: cq2RedactText(line.specification, true) } : {}),
                                ...(Array.isArray(line.specs)
                                  ? {
                                      specs: line.specs.map((sp: any) => (
                                        sp && typeof sp === 'object' && typeof sp.value === 'string' && sp.value
                                          ? { ...sp, value: cq2RedactText(sp.value, true) }
                                          : sp
                                      )),
                                    }
                                  : {}),
                              }
                            : line
                        )),
                      }
                    : {}),
                }
              : undefined;
            return {
              ...d,
              ...(cq2HideCust && 'fileId' in d ? { fileId: '' } : {}),
              ...(typeof d?.fileName === 'string'
                ? { fileName: cq2HideCust ? `${q.code || d.code || 'QUOT'}-v${d.revision ?? d.version ?? 1}.pdf` : cq2RedactText(d.fileName, true) }
                : {}),
              ...(nextSnap ? { snapshot: nextSnap } : {}),
            };
          }),
        } as typeof q;
      }),
    };
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.market?.lookbooks?.length) {
    next.market = {
      ...next.market,
      lookbooks: next.market.lookbooks.map(lb => {
        const hasTargetCustomer = Boolean(lb.customerId);
        return {
          ...lb,
          ...(cq2HideCust && hasTargetCustomer ? { customerId: '', ...(Array.isArray(lb.fileIds) ? { fileIds: [] } : {}) } : {}),
          ...(typeof lb.name === 'string' && lb.name ? { name: cq2RedactText(lb.name, true) } : {}),
          ...(typeof lb.note === 'string' && lb.note ? { note: cq2RedactText(lb.note, true) } : {}),
          ...(Array.isArray(lb.snapshots) ? {
            snapshots: lb.snapshots.map(sn => ({
              ...sn,
              ...(typeof sn.name === 'string' && sn.name ? { name: cq2RedactText(sn.name, true) } : {}),
              ...(typeof sn.specification === 'string' && sn.specification ? { specification: cq2RedactText(sn.specification, true) } : {}),
              ...(typeof sn.composition === 'string' && sn.composition ? { composition: cq2RedactText(sn.composition, true) } : {}),
              ...(typeof sn.color === 'string' && sn.color ? { color: cq2RedactText(sn.color, true) } : {}),
              ...(typeof sn.customerCode === 'string' && sn.customerCode ? { customerCode: cq2HideCust ? '已隐藏' : cq2RedactText(sn.customerCode, true) } : {}),
            })),
          } : {}),
          ...(Array.isArray(lb.documents) ? {
            documents: lb.documents.map(g => projectGeneratedDocRecord(g, lb.id, { maskRowCustomerCode: true, maskFileNameForCustomer: cq2HideCust && hasTargetCustomer, clearFileId: cq2HideCust && hasTargetCustomer })),
          } : {}),
        };
      }),
    };
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.drafts?.length) {
    const hideDraftCustomer = cq2HideCust && (!hasScope(actor, 'products:read') || isAgentPrincipalLike(actor));
    next.drafts = next.drafts.map(draft => {
      if (!draft?.values || typeof draft.values !== 'object') return draft;
      const vals = draft.values as Record<string, any>;
      return {
        ...draft,
        values: {
          ...vals,
          ...(hideDraftCustomer && typeof vals.customer === 'string' && vals.customer ? { customer: '已隐藏' } : {}),
          ...(hideDraftCustomer && 'customerId' in vals ? { customerId: '' } : {}),
          ...(typeof vals.name === 'string' && vals.name ? { name: cq2RedactText(vals.name, true) } : {}),
          ...(typeof vals.style === 'string' && vals.style ? { style: cq2RedactText(vals.style, true) } : {}),
          ...(typeof vals.goal === 'string' && vals.goal ? { goal: cq2RedactText(vals.goal, true) } : {}),
          ...(typeof vals.fabric === 'string' && vals.fabric ? { fabric: cq2RedactText(vals.fabric, true) } : {}),
          ...(typeof vals.note === 'string' && vals.note ? { note: cq2RedactText(vals.note, true) } : {}),
          ...(typeof vals.request === 'string' && vals.request ? { request: cq2RedactText(vals.request, true) } : {}),
          ...(typeof vals.requestNote === 'string' && vals.requestNote ? { requestNote: cq2RedactText(vals.requestNote, true) } : {}),
          ...(typeof vals.description === 'string' && vals.description ? { description: cq2RedactText(vals.description, true) } : {}),
          ...(typeof vals.requester === 'string' && vals.requester ? { requester: cq2RedactText(vals.requester, true) } : {}),
          ...(typeof vals.color === 'string' && vals.color ? { color: cq2RedactText(vals.color, true) } : {}),
        } as any,
      };
    });
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.rounds?.length) {
    next.rounds = next.rounds.map(r => (
      typeof r.requirements === 'string' && r.requirements
        ? { ...r, requirements: cq2RedactText(r.requirements, true) }
        : r
    ));
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.platform) {
    let platformPatch: Partial<typeof next.platform> | null = null;
    if (next.platform.boms?.length) {
      platformPatch = {
        ...(platformPatch ?? {}),
        boms: next.platform.boms.map(b => ({
          ...b,
          ...(typeof b.description === 'string' && b.description ? { description: cq2RedactText(b.description, true) } : {}),
          ...(Array.isArray(b.lines)
            ? {
                lines: b.lines.map(l => (
                  l && typeof l.description === 'string' && l.description
                    ? { ...l, description: cq2RedactText(l.description, true) }
                    : l
                )),
              }
            : {}),
        })),
      };
    }
    if (next.platform.fabricCostStandards?.length) {
      platformPatch = {
        ...(platformPatch ?? {}),
        fabricCostStandards: next.platform.fabricCostStandards.map(std => ({
          ...std,
          ...(typeof (std as any).note === 'string' && (std as any).note ? { note: cq2RedactText((std as any).note, true) } : {}),
          ...(Array.isArray(std.seriesAddons)
            ? {
                seriesAddons: std.seriesAddons.map(a => (
                  a && typeof a.name === 'string' && a.name
                    ? { ...a, name: cq2RedactText(a.name, true) }
                    : a
                )),
              }
            : {}),
          ...(Array.isArray(std.finishAddons)
            ? {
                finishAddons: std.finishAddons.map(a => (
                  a && typeof a.name === 'string' && a.name
                    ? { ...a, name: cq2RedactText(a.name, true) }
                    : a
                )),
              }
            : {}),
          ...(Array.isArray((std as any).specialBlendAddons)
            ? {
                specialBlendAddons: (std as any).specialBlendAddons.map((a: any) => (
                  a && typeof a.name === 'string' && a.name
                    ? { ...a, name: cq2RedactText(a.name, true) }
                    : a
                )),
              }
            : {}),
        })),
      };
    }
    if (next.platform.fabricCostMaterials?.length) {
      platformPatch = {
        ...(platformPatch ?? {}),
        fabricCostMaterials: next.platform.fabricCostMaterials.map(mat => ({
          ...mat,
          ...(typeof mat.name === 'string' && mat.name ? { name: cq2RedactText(mat.name, true) } : {}),
          ...(typeof mat.spec === 'string' && mat.spec ? { spec: cq2RedactText(mat.spec, true) } : {}),
        })),
      };
    }
    if (next.platform.fabricCostSnapshots?.length) {
      platformPatch = {
        ...(platformPatch ?? {}),
        fabricCostSnapshots: next.platform.fabricCostSnapshots.map(snap => ({
          ...snap,
          ...(typeof snap.fabricName === 'string' && snap.fabricName ? { fabricName: cq2RedactText(snap.fabricName, true) } : {}),
          ...(typeof snap.note === 'string' && snap.note ? { note: cq2RedactText(snap.note, true) } : {}),
          ...(snap.input && (Array.isArray(snap.input.customSpecialAddons) || Array.isArray(snap.input.compositions))
            ? {
                input: {
                  ...snap.input,
                  ...(Array.isArray(snap.input.customSpecialAddons)
                    ? {
                        customSpecialAddons: snap.input.customSpecialAddons.map(a => (
                          a && typeof a.name === 'string' && a.name
                            ? { ...a, name: cq2RedactText(a.name, true) }
                            : a
                        )),
                      }
                    : {}),
                  ...(Array.isArray(snap.input.compositions)
                    ? {
                        compositions: snap.input.compositions.map(comp => (
                          comp && typeof (comp as any).label === 'string' && (comp as any).label
                            ? { ...comp, label: cq2RedactText((comp as any).label, true) }
                            : comp
                        )),
                      }
                    : {}),
                },
              }
            : {}),
          ...(snap.result && typeof snap.result === 'object'
            ? {
                result: {
                  ...snap.result,
                  ...(typeof (snap.result as any).seriesAddonName === 'string' && (snap.result as any).seriesAddonName ? { seriesAddonName: cq2RedactText((snap.result as any).seriesAddonName, true) } : {}),
                  ...(Array.isArray(snap.result.rawMaterialLines) ? { rawMaterialLines: snap.result.rawMaterialLines.map((l: any) => l && typeof l.label === 'string' && l.label ? { ...l, label: cq2RedactText(l.label, true) } : l) } : {}),
                  ...(Array.isArray((snap.result as any).specialBlendDetails) ? { specialBlendDetails: (snap.result as any).specialBlendDetails.map((f: any) => f && typeof f.name === 'string' && f.name ? { ...f, name: cq2RedactText(f.name, true) } : f) } : {}),
                  ...(Array.isArray((snap.result as any).finishDetails) ? { finishDetails: (snap.result as any).finishDetails.map((f: any) => f && typeof f.name === 'string' && f.name ? { ...f, name: cq2RedactText(f.name, true) } : f) } : {}),
                  ...(Array.isArray((snap.result as any).fixedFinishFees) ? { fixedFinishFees: (snap.result as any).fixedFinishFees.map((f: any) => f && typeof f.name === 'string' && f.name ? { ...f, name: cq2RedactText(f.name, true) } : f) } : {}),
                  ...(Array.isArray((snap.result as any).percentFinishFees) ? { percentFinishFees: (snap.result as any).percentFinishFees.map((f: any) => f && typeof f.name === 'string' && f.name ? { ...f, name: cq2RedactText(f.name, true) } : f) } : {}),
                  ...(Array.isArray((snap.result as any).customSpecialFees) ? { customSpecialFees: (snap.result as any).customSpecialFees.map((f: any) => f && typeof f.name === 'string' && f.name ? { ...f, name: cq2RedactText(f.name, true) } : f) } : {}),
                  ...((snap.result as any).matchedOrderTier && typeof (snap.result as any).matchedOrderTier.label === 'string' && (snap.result as any).matchedOrderTier.label
                    ? { matchedOrderTier: { ...(snap.result as any).matchedOrderTier, label: cq2RedactText((snap.result as any).matchedOrderTier.label, true) } }
                    : {}),
                  ...(Array.isArray((snap.result as any).notices) ? { notices: (snap.result as any).notices.map((n: any) => (typeof n === 'string' && n ? cq2RedactText(n, true) : n)) } : {}),
                  ...(Array.isArray(snap.result.reviewReasons) ? { reviewReasons: snap.result.reviewReasons.map(r => (typeof r === 'string' && r ? cq2RedactText(r, true) : r)) } : {}),
                  ...((snap.result as any).quoteComparison && typeof (snap.result as any).quoteComparison.message === 'string' && (snap.result as any).quoteComparison.message
                    ? { quoteComparison: { ...(snap.result as any).quoteComparison, message: cq2RedactText((snap.result as any).quoteComparison.message, true) } }
                    : {}),
                },
              }
            : {}),
        })),
      };
    }
    if (platformPatch) {
      next.platform = { ...next.platform, ...platformPatch };
    }
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.orderFunding?.assignments?.length) {
    next.orderFunding = {
      ...next.orderFunding,
      assignments: next.orderFunding.assignments.map(a => (
        typeof a.note === 'string' && a.note
          ? { ...a, note: cq2RedactText(a.note, true) }
          : a
      )),
    };
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.fxRevaluations?.length) {
    next.fxRevaluations = next.fxRevaluations.map(rv => ({
      ...rv,
      ...(typeof rv.note === 'string' && rv.note ? { note: cq2RedactText(rv.note, true) } : {}),
      ...(rv.voided && typeof rv.voided.reason === 'string' && rv.voided.reason
        ? { voided: { ...rv.voided, reason: cq2RedactText(rv.voided.reason, true) } }
        : {}),
    }));
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.sealUses?.length) {
    next.sealUses = next.sealUses.map(use => {
      const rec = use as Record<string, any>;
      return {
        ...use,
        ...(typeof rec.reason === 'string' && rec.reason ? { reason: cq2RedactText(rec.reason, true) } : {}),
        ...(typeof rec.sealName === 'string' && rec.sealName ? { sealName: cq2RedactText(rec.sealName, true) } : {}),
        ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
      };
    });
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.seals?.length) {
    next.seals = next.seals.map(seal => {
      const rec = seal as Record<string, any>;
      return {
        ...seal,
        ...(typeof rec.name === 'string' && rec.name ? { name: cq2RedactText(rec.name, true) } : {}),
        ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
        ...(typeof rec.description === 'string' && rec.description ? { description: cq2RedactText(rec.description, true) } : {}),
        ...(typeof rec.custodian === 'string' && rec.custodian ? { custodian: cq2RedactText(rec.custodian, true) } : {}),
        ...(typeof rec.remark === 'string' && rec.remark ? { remark: cq2RedactText(rec.remark, true) } : {}),
      };
    });
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.crm) {
    const nextFollowUps = Array.isArray(next.crm.followUps) && next.crm.followUps.length
      ? next.crm.followUps.map(fu => {
          const rec = fu as Record<string, any>;
          return {
            ...fu,
            ...(cq2HideCust ? {
              customerId: '',
              ...(typeof rec.contact === 'string' && rec.contact ? { contact: '已隐藏' } : {}),
            } : {}),
            ...(typeof rec.content === 'string' && rec.content ? { content: cq2RedactText(rec.content, true) } : {}),
            ...(rec.voided && typeof rec.voided === 'object' && typeof rec.voided.reason === 'string' && rec.voided.reason
              ? { voided: { ...rec.voided, reason: cq2RedactText(rec.voided.reason, true) } }
              : {}),
            ...(typeof rec.summary === 'string' && rec.summary ? { summary: cq2RedactText(rec.summary, true) } : {}),
            ...(typeof rec.nextAction === 'string' && rec.nextAction ? { nextAction: cq2RedactText(rec.nextAction, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.subject === 'string' && rec.subject ? { subject: cq2RedactText(rec.subject, true) } : {}),
          };
        })
      : next.crm.followUps;
    const nextOpportunities = Array.isArray(next.crm.opportunities) && next.crm.opportunities.length
      ? next.crm.opportunities.map(op => {
          const rec = op as Record<string, any>;
          return {
            ...op,
            ...(cq2HideCust ? {
              customerId: '',
              ...(typeof rec.customer === 'string' && rec.customer ? { customer: '已隐藏' } : {}),
            } : {}),
            ...(typeof rec.title === 'string' && rec.title ? { title: cq2RedactText(rec.title, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.lossReason === 'string' && rec.lossReason ? { lossReason: cq2RedactText(rec.lossReason, true) } : {}),
            ...(typeof rec.lostReason === 'string' && rec.lostReason ? { lostReason: cq2RedactText(rec.lostReason, true) } : {}),
            ...(Array.isArray(rec.history) ? {
              history: rec.history.map((h: any) =>
                h && typeof h === 'object' && typeof h.note === 'string' && h.note
                  ? { ...h, note: cq2RedactText(h.note, true) }
                  : h,
              ),
            } : {}),
          };
        })
      : next.crm.opportunities;
    next.crm = {
      ...next.crm,
      followUps: nextFollowUps,
      opportunities: nextOpportunities,
    };
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.market?.leads?.length) {
    next.market = {
      ...next.market,
      leads: next.market.leads.map(lead => {
        const hasBoundCustomer = Boolean(lead.customerId);
        return {
          ...lead,
          ...(cq2HideCust ? {
            customerId: '',
            ...(lead.name ? { name: '已隐藏' } : {}),
            ...(lead.company ? { company: '已隐藏' } : {}),
            ...(lead.email ? { email: '已隐藏' } : {}),
            ...(lead.phone ? { phone: '已隐藏' } : {}),
            ...(hasBoundCustomer && Array.isArray(lead.fileIds) ? { fileIds: [] } : {}),
          } : {
            ...(lead.name ? { name: cq2RedactText(lead.name, true) } : {}),
            ...(lead.company ? { company: cq2RedactText(lead.company, true) } : {}),
          }),
          ...(lead.demand ? { demand: cq2RedactText(lead.demand, true) } : {}),
          ...(lead.note ? { note: cq2RedactText(lead.note, true) } : {}),
          ...(Array.isArray(lead.followUps) ? {
            followUps: lead.followUps.map(fu => ({
              ...fu,
              ...(typeof fu.note === 'string' && fu.note ? { note: cq2RedactText(fu.note, true) } : {}),
            })),
          } : {}),
        };
      }),
    };
  }
  if ((cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) && next.devs?.some(d => d.trimTasks?.length)) {
    next.devs = next.devs.map(d => (
      d.trimTasks?.length
        ? {
            ...d,
            trimTasks: d.trimTasks.map(task => ({
              ...task,
              ...(typeof task.requirements === 'string' && task.requirements ? { requirements: cq2RedactText(task.requirements, true) } : {}),
              ...(typeof task.contact === 'string' && task.contact ? { contact: cq2RedactText(task.contact, true) } : {}),
              ...(typeof task.supplierName === 'string' && task.supplierName && task.supplierName !== PROCUREMENT_PRICE_MASKED_TEXT ? { supplierName: cq2RedactText(task.supplierName, true) } : {}),
              ...(task.confirmed ? {
                confirmed: {
                  ...task.confirmed,
                  ...(typeof task.confirmed.name === 'string' && task.confirmed.name ? { name: cq2RedactText(task.confirmed.name, true) } : {}),
                  ...(typeof task.confirmed.specification === 'string' && task.confirmed.specification ? { specification: cq2RedactText(task.confirmed.specification, true) } : {}),
                  ...(typeof task.confirmed.color === 'string' && task.confirmed.color ? { color: cq2RedactText(task.confirmed.color, true) } : {}),
                },
              } : {}),
              ...(Array.isArray(task.notices) ? {
                notices: task.notices.map(notice => ({
                  ...notice,
                  ...(notice.snapshot ? {
                    snapshot: {
                      ...notice.snapshot,
                      ...(typeof notice.snapshot.devName === 'string' && notice.snapshot.devName ? { devName: cq2RedactText(notice.snapshot.devName, true) } : {}),
                      ...(typeof notice.snapshot.requirements === 'string' && notice.snapshot.requirements ? { requirements: cq2RedactText(notice.snapshot.requirements, true) } : {}),
                      ...(typeof notice.snapshot.contact === 'string' && notice.snapshot.contact ? { contact: cq2RedactText(notice.snapshot.contact, true) } : {}),
                      ...(typeof notice.snapshot.supplier === 'string' && notice.snapshot.supplier && notice.snapshot.supplier !== PROCUREMENT_PRICE_MASKED_TEXT ? { supplier: cq2RedactText(notice.snapshot.supplier, true) } : {}),
                    },
                  } : {}),
                })),
              } : {}),
            })),
          }
        : d
    ));
  }
  if (cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank) {
    const redactLcRecord = <T extends Record<string, any>>(lc: T): T => ({
      ...lc,
      ...(typeof lc.lcNo === 'string' && lc.lcNo ? { lcNo: cq2RedactText(lc.lcNo, true) } : {}),
      ...(typeof lc.note === 'string' && lc.note ? { note: cq2RedactText(lc.note, true) } : {}),
      ...(typeof lc.documentsRequired === 'string' && lc.documentsRequired ? { documentsRequired: cq2RedactText(lc.documentsRequired, true) } : {}),
      ...(typeof lc.expiryPlace === 'string' && lc.expiryPlace ? { expiryPlace: cq2RedactText(lc.expiryPlace, true) } : {}),
      ...(typeof lc.issuingBank === 'string' && lc.issuingBank ? { issuingBank: cq2RedactText(lc.issuingBank, true) } : {}),
      ...(typeof lc.advisingBank === 'string' && lc.advisingBank ? { advisingBank: cq2RedactText(lc.advisingBank, true) } : {}),
      ...(lc.cancelled && typeof lc.cancelled === 'object' && typeof lc.cancelled.reason === 'string' && lc.cancelled.reason
        ? { cancelled: { ...lc.cancelled, reason: cq2RedactText(lc.cancelled.reason, true) } }
        : {}),
      ...(Array.isArray(lc.amendments)
        ? {
            amendments: lc.amendments.map((am: any) => (!am || typeof am !== 'object' ? am : {
              ...am,
              ...(typeof am.note === 'string' && am.note ? { note: cq2RedactText(am.note, true) } : {}),
              ...(Array.isArray(am.changes)
                ? {
                    changes: am.changes.map((ch: any) => (!ch || typeof ch !== 'object' ? ch : {
                      ...ch,
                      ...(typeof ch.from === 'string' && ch.from ? { from: cq2RedactText(ch.from, true) } : {}),
                      ...(typeof ch.to === 'string' && ch.to ? { to: cq2RedactText(ch.to, true) } : {}),
                    })),
                  }
                : {}),
            })),
          }
        : {}),
      ...(Array.isArray(lc.presentations)
        ? {
            presentations: lc.presentations.map((pr: any) => (!pr || typeof pr !== 'object' ? pr : {
              ...pr,
              ...(typeof pr.documents === 'string' && pr.documents ? { documents: cq2RedactText(pr.documents, true) } : {}),
              ...(typeof pr.discrepancies === 'string' && pr.discrepancies ? { discrepancies: cq2RedactText(pr.discrepancies, true) } : {}),
              ...(typeof pr.resultNote === 'string' && pr.resultNote ? { resultNote: cq2RedactText(pr.resultNote, true) } : {}),
              ...(pr.discrepancyAction && typeof pr.discrepancyAction === 'object' && typeof pr.discrepancyAction.note === 'string' && pr.discrepancyAction.note
                ? { discrepancyAction: { ...pr.discrepancyAction, note: cq2RedactText(pr.discrepancyAction.note, true) } }
                : {}),
              ...(Array.isArray(pr.history)
                ? {
                    history: pr.history.map((h: any) => (
                      h && typeof h === 'object' && typeof h.note === 'string' && h.note
                        ? { ...h, note: cq2RedactText(h.note, true) }
                        : h
                    )),
                  }
                : {}),
            })),
          }
        : {}),
    });
    if (next.letterOfCredits?.length) {
      next.letterOfCredits = next.letterOfCredits.map(redactLcRecord);
    }
    if (next.partialLettersOfCredit?.length) {
      next.partialLettersOfCredit = next.partialLettersOfCredit.map(redactLcRecord);
    }
    if (next.fxRecords?.length) {
      next.fxRecords = next.fxRecords.map(fx => ({
        ...fx,
        ...(typeof fx.ref === 'string' && fx.ref ? { ref: cq2RedactText(fx.ref, true) } : {}),
        ...(typeof fx.note === 'string' && fx.note ? { note: cq2RedactText(fx.note, true) } : {}),
        ...(typeof fx.bankName === 'string' && fx.bankName ? { bankName: cq2RedactText(fx.bankName, true) } : {}),
        ...(fx.reversed && typeof fx.reversed.reason === 'string' && fx.reversed.reason
          ? { reversed: { ...fx.reversed, reason: cq2RedactText(fx.reversed.reason, true) } }
          : {}),
      }));
    }
    if (next.orderCosts?.expenses?.length) {
      next.orderCosts = {
        ...next.orderCosts,
        expenses: next.orderCosts.expenses.map(exp => ({
          ...exp,
          ...(typeof exp.vendor === 'string' && exp.vendor && exp.vendor !== PROCUREMENT_PRICE_MASKED_TEXT ? { vendor: cq2RedactText(exp.vendor, true) } : {}),
          ...(typeof exp.ref === 'string' && exp.ref ? { ref: cq2RedactText(exp.ref, true) } : {}),
          ...(typeof exp.note === 'string' && exp.note ? { note: cq2RedactText(exp.note, true) } : {}),
          ...(exp.voided && typeof exp.voided.reason === 'string' && exp.voided.reason
            ? { voided: { ...exp.voided, reason: cq2RedactText(exp.voided.reason, true) } }
            : {}),
        })),
      };
    }
    if (Array.isArray((next as any).payments) && ((next as any).payments as Array<Record<string, any>>).length > 0) {
      (next as any).payments = ((next as any).payments as Array<Record<string, any>>).map(p => ({
        ...p,
        ...(typeof p.payee === 'string' && p.payee && p.payee !== PROCUREMENT_PRICE_MASKED_TEXT ? { payee: cq2RedactText(p.payee, true) } : {}),
        ...(typeof p.ref === 'string' && p.ref ? { ref: cq2RedactText(p.ref, true) } : {}),
        ...(typeof p.note === 'string' && p.note ? { note: cq2RedactText(p.note, true) } : {}),
      }));
    }
    if (next.bankAccounts?.length) {
      next.bankAccounts = next.bankAccounts.map(acc => {
        const rec = acc as typeof acc & { swift?: string };
        return {
          ...acc,
          ...(typeof acc.name === 'string' && acc.name ? { name: cq2RedactText(acc.name, true) } : {}),
          ...(typeof acc.bankName === 'string' && acc.bankName ? { bankName: cq2RedactText(acc.bankName, true) } : {}),
          ...(acc.closed && typeof acc.closed.reason === 'string' && acc.closed.reason
            ? { closed: { ...acc.closed, reason: cq2RedactText(acc.closed.reason, true) } }
            : {}),
          ...(cq2HideCompanyBank && 'swift' in rec ? { swift: '' } : {}),
        };
      });
    }
    if (next.exportRebate?.claims?.length) {
      next.exportRebate = {
        ...next.exportRebate,
        claims: next.exportRebate.claims.map(cl => ({
          ...cl,
          ...(typeof cl.batchRef === 'string' && cl.batchRef ? { batchRef: cq2RedactText(cl.batchRef, true) } : {}),
          ...(typeof cl.note === 'string' && cl.note ? { note: cq2RedactText(cl.note, true) } : {}),
          ...(cl.approved && typeof cl.approved === 'object' && typeof cl.approved.reason === 'string' && cl.approved.reason
            ? { approved: { ...cl.approved, reason: cq2RedactText(cl.approved.reason, true) } }
            : {}),
          ...(cl.withdrawn && typeof cl.withdrawn.reason === 'string' && cl.withdrawn.reason
            ? { withdrawn: { ...cl.withdrawn, reason: cq2RedactText(cl.withdrawn.reason, true) } }
            : {}),
          ...(cl.settled && typeof cl.settled.reason === 'string' && cl.settled.reason
            ? { settled: { ...cl.settled, reason: cq2RedactText(cl.settled.reason, true) } }
            : {}),
          ...(Array.isArray(cl.receipts)
            ? {
                receipts: cl.receipts.map(r => (
                  r?.reversed && typeof r.reversed.reason === 'string' && r.reversed.reason
                    ? { ...r, reversed: { ...r.reversed, reason: cq2RedactText(r.reversed.reason, true) } }
                    : r
                )),
              }
            : {}),
        })),
      };
    }
    if (next.orders?.length) {
      const redactOrderContract = (ct: any) => !ct || typeof ct !== 'object' ? ct : {
        ...ct,
        ...(typeof ct.poNumber === 'string' && ct.poNumber ? { poNumber: cq2RedactText(ct.poNumber, true) } : {}),
        ...(typeof ct.paymentNote === 'string' && ct.paymentNote ? { paymentNote: cq2RedactText(ct.paymentNote, true) } : {}),
        ...(typeof ct.deliveryPlace === 'string' && ct.deliveryPlace ? { deliveryPlace: cq2RedactText(ct.deliveryPlace, true) } : {}),
        ...(typeof ct.quantityBasisNote === 'string' && ct.quantityBasisNote ? { quantityBasisNote: cq2RedactText(ct.quantityBasisNote, true) } : {}),
        ...(typeof ct.internalPurpose === 'string' && ct.internalPurpose ? { internalPurpose: cq2RedactText(ct.internalPurpose, true) } : {}),
        ...(typeof ct.receiver === 'string' && ct.receiver ? { receiver: cq2RedactText(ct.receiver, true) } : {}),
      };
      const redactOrderSnapLines = (lines: any[]) => lines.map((ln: any) => !ln || typeof ln !== 'object' ? ln : {
        ...ln,
        ...(typeof ln.name === 'string' && ln.name ? { name: cq2RedactText(ln.name, true) } : {}),
        ...(typeof ln.style === 'string' && ln.style ? { style: cq2RedactText(ln.style, true) } : {}),
        ...(typeof ln.nameEn === 'string' && ln.nameEn ? { nameEn: cq2RedactText(ln.nameEn, true) } : {}),
        ...(typeof ln.note === 'string' && ln.note ? { note: cq2RedactText(ln.note, true) } : {}),
      });
      const redactOrderSnapshot = (sn: any, maskCust: boolean) => !sn || typeof sn !== 'object' ? sn : {
        ...sn,
        ...(maskCust ? {
          ...(typeof sn.customer === 'string' && sn.customer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
          ...('customerId' in sn ? { customerId: '' } : {}),
        } : {}),
        ...(typeof sn.season === 'string' && sn.season ? { season: cq2RedactText(sn.season, true) } : {}),
        ...(sn.contract ? { contract: redactOrderContract(sn.contract) } : {}),
        ...(Array.isArray(sn.lines) ? { lines: redactOrderSnapLines(sn.lines) } : {}),
      };
      next.orders = next.orders.map(o => {
        const isInternalOrder = o.governance?.contract?.kind === 'internal';
        const maskOrderCust = cq2HideCust && !isInternalOrder;
        const gov = o.governance as Record<string, any> | undefined;
        return {
          ...o,
          ...(maskOrderCust ? {
            ...(typeof o.customer === 'string' && o.customer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
            ...('customerId' in o ? { customerId: '' } : {}),
          } : {}),
          ...(typeof o.season === 'string' && o.season ? { season: cq2RedactText(o.season, true) } : {}),
          ...(Array.isArray(o.checklist) ? {
            checklist: o.checklist.map((item: any) => !item || typeof item !== 'object' ? item : {
              ...item,
              ...(typeof item.label === 'string' && item.label ? { label: cq2RedactText(item.label, true) } : {}),
              ...(typeof item.note === 'string' && item.note ? { note: cq2RedactText(item.note, true) } : {}),
            }),
          } : {}),
          ...(gov ? {
            governance: {
              ...gov,
              ...(gov.contract ? { contract: redactOrderContract(gov.contract) } : {}),
              ...(gov.approvedSnapshot ? { approvedSnapshot: redactOrderSnapshot(gov.approvedSnapshot, maskOrderCust) } : {}),
              ...(gov.changeDraft && typeof gov.changeDraft === 'object' ? {
                changeDraft: {
                  ...gov.changeDraft,
                  ...(typeof gov.changeDraft.reason === 'string' && gov.changeDraft.reason ? { reason: cq2RedactText(gov.changeDraft.reason, true) } : {}),
                  ...(gov.changeDraft.contract ? { contract: redactOrderContract(gov.changeDraft.contract) } : {}),
                  ...(gov.changeDraft.orderPatch && typeof gov.changeDraft.orderPatch === 'object' && typeof gov.changeDraft.orderPatch.season === 'string' && gov.changeDraft.orderPatch.season
                    ? { orderPatch: { ...gov.changeDraft.orderPatch, season: cq2RedactText(gov.changeDraft.orderPatch.season, true) } }
                    : {}),
                  ...(Array.isArray(gov.changeDraft.lines) ? { lines: redactOrderSnapLines(gov.changeDraft.lines) } : {}),
                },
              } : {}),
              ...(Array.isArray(gov.rounds) ? {
                rounds: gov.rounds.map((rd: any) => !rd || typeof rd !== 'object' ? rd : {
                  ...rd,
                  ...(typeof rd.note === 'string' && rd.note ? { note: cq2RedactText(rd.note, true) } : {}),
                  ...(typeof rd.reason === 'string' && rd.reason ? { reason: cq2RedactText(rd.reason, true) } : {}),
                  ...(rd.snapshot ? { snapshot: redactOrderSnapshot(rd.snapshot, maskOrderCust) } : {}),
                }),
              } : {}),
              ...(gov.cancellation && typeof gov.cancellation === 'object'
                ? {
                    cancellation: {
                      ...gov.cancellation,
                      ...(typeof gov.cancellation.reason === 'string' && gov.cancellation.reason ? { reason: cq2RedactText(gov.cancellation.reason, true) } : {}),
                      ...(typeof gov.cancellation.note === 'string' && gov.cancellation.note ? { note: cq2RedactText(gov.cancellation.note, true) } : {}),
                    },
                  }
                : {}),
              ...(gov.termination && typeof gov.termination === 'object' && typeof gov.termination.reason === 'string' && gov.termination.reason
                ? { termination: { ...gov.termination, reason: cq2RedactText(gov.termination.reason, true) } }
                : {}),
            },
          } : {}),
        } as typeof o;
      });
    }
    if (next.invoices?.length) {
      next.invoices = next.invoices.map(inv => {
        const rec = inv as Record<string, any>;
        return {
          ...inv,
          ...(cq2HideCust ? {
            ...(typeof inv.customer === 'string' && inv.customer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
            ...('customerId' in inv ? { customerId: '' } : {}),
          } : {}),
          ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
          ...(typeof rec.externalRef === 'string' && rec.externalRef ? { externalRef: cq2RedactText(rec.externalRef, true) } : {}),
          ...(typeof rec.voidReason === 'string' && rec.voidReason ? { voidReason: cq2RedactText(rec.voidReason, true) } : {}),
          ...(typeof rec.financeRejectReason === 'string' && rec.financeRejectReason ? { financeRejectReason: cq2RedactText(rec.financeRejectReason, true) } : {}),
          ...(typeof rec.domesticNote === 'string' && rec.domesticNote ? { domesticNote: cq2RedactText(rec.domesticNote, true) } : {}),
          ...(rec.opening && typeof rec.opening === 'object' && typeof rec.opening.note === 'string' && rec.opening.note
            ? { opening: { ...rec.opening, note: cq2RedactText(rec.opening.note, true) } }
            : {}),
          ...(rec.dueConfirmation && typeof rec.dueConfirmation === 'object'
            ? {
                dueConfirmation: {
                  ...rec.dueConfirmation,
                  ...(typeof rec.dueConfirmation.basis === 'string' && rec.dueConfirmation.basis ? { basis: cq2RedactText(rec.dueConfirmation.basis, true) } : {}),
                  ...(typeof rec.dueConfirmation.reason === 'string' && rec.dueConfirmation.reason ? { reason: cq2RedactText(rec.dueConfirmation.reason, true) } : {}),
                },
              }
            : {}),
          ...(Array.isArray(rec.dueHistory)
            ? {
                dueHistory: rec.dueHistory.map((dh: any) => !dh || typeof dh !== 'object' ? dh : {
                  ...dh,
                  ...(typeof dh.basis === 'string' && dh.basis ? { basis: cq2RedactText(dh.basis, true) } : {}),
                  ...(typeof dh.reason === 'string' && dh.reason ? { reason: cq2RedactText(dh.reason, true) } : {}),
                  ...(typeof dh.replacementReason === 'string' && dh.replacementReason ? { replacementReason: cq2RedactText(dh.replacementReason, true) } : {}),
                }),
              }
            : {}),
          ...(rec.voided && typeof rec.voided === 'object' && typeof rec.voided.reason === 'string' && rec.voided.reason
            ? { voided: { ...rec.voided, reason: cq2RedactText(rec.voided.reason, true) } }
            : {}),
          ...(Array.isArray(rec.bankCharges) ? {
            bankCharges: rec.bankCharges.map((bc: any) => !bc || typeof bc !== 'object' ? bc : {
              ...bc,
              ...(typeof bc.reason === 'string' && bc.reason ? { reason: cq2RedactText(bc.reason, true) } : {}),
              ...(bc.reversed && typeof bc.reversed === 'object' && typeof bc.reversed.reason === 'string' && bc.reversed.reason
                ? { reversed: { ...bc.reversed, reason: cq2RedactText(bc.reversed.reason, true) } }
                : {}),
            }),
          } : {}),
          ...(Array.isArray(rec.writeoffs) ? {
            writeoffs: rec.writeoffs.map((wo: any) => !wo || typeof wo !== 'object' ? wo : {
              ...wo,
              ...(typeof wo.reason === 'string' && wo.reason ? { reason: cq2RedactText(wo.reason, true) } : {}),
              ...(wo.reversed && typeof wo.reversed === 'object' && typeof wo.reversed.reason === 'string' && wo.reversed.reason
                ? { reversed: { ...wo.reversed, reason: cq2RedactText(wo.reversed.reason, true) } }
                : {}),
            }),
          } : {}),
        };
      });
    }
    if (next.fulfillment?.shipments?.length) {
      const redactShipReturn = (rt: any) => !rt || typeof rt !== 'object' ? rt : {
        ...rt,
        ...(typeof rt.reason === 'string' && rt.reason ? { reason: cq2RedactText(rt.reason, true) } : {}),
        ...(typeof rt.evidence === 'string' && rt.evidence ? { evidence: cq2RedactText(rt.evidence, true) } : {}),
        ...(typeof rt.note === 'string' && rt.note ? { note: cq2RedactText(rt.note, true) } : {}),
      };
      const redactFactoryHandover = (fh: any) => !fh || typeof fh !== 'object' ? fh : {
        ...fh,
        ...(cq2HideSup && typeof fh.factory === 'string' && fh.factory ? { factory: PROCUREMENT_PRICE_MASKED_TEXT } : typeof fh.factory === 'string' && fh.factory ? { factory: cq2RedactText(fh.factory, true) } : {}),
        ...(typeof fh.evidence === 'string' && fh.evidence ? { evidence: cq2RedactText(fh.evidence, true) } : {}),
        ...(typeof fh.note === 'string' && fh.note ? { note: cq2RedactText(fh.note, true) } : {}),
        ...(fh.reversed && typeof fh.reversed === 'object' && typeof fh.reversed.evidence === 'string' && fh.reversed.evidence
          ? { reversed: { ...fh.reversed, evidence: cq2RedactText(fh.reversed.evidence, true) } }
          : {}),
      };
      next.fulfillment = {
        ...next.fulfillment,
        shipments: next.fulfillment.shipments.map(sh => {
          const isInternalShip = Boolean(ct2InternalShipmentIds?.has(sh.id));
          const maskShipCust = cq2HideCust && !isInternalShip;
          return {
            ...sh,
            ...(maskShipCust ? {
              ...(typeof sh.customer === 'string' && sh.customer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
              ...('customerId' in sh ? { customerId: '' } : {}),
              ...(typeof sh.consignee === 'string' && sh.consignee ? { consignee: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
            } : (typeof sh.consignee === 'string' && sh.consignee ? { consignee: cq2RedactText(sh.consignee, true) } : {})),
            ...(typeof sh.portOfLoading === 'string' && sh.portOfLoading ? { portOfLoading: cq2RedactText(sh.portOfLoading, true) } : {}),
            ...(typeof sh.portOfDischarge === 'string' && sh.portOfDischarge ? { portOfDischarge: cq2RedactText(sh.portOfDischarge, true) } : {}),
            ...(typeof sh.booking === 'string' && sh.booking ? { booking: cq2RedactText(sh.booking, true) } : {}),
            ...(typeof sh.note === 'string' && sh.note ? { note: cq2RedactText(sh.note, true) } : {}),
            ...(typeof sh.departureEvidence === 'string' && sh.departureEvidence ? { departureEvidence: cq2RedactText(sh.departureEvidence, true) } : {}),
            ...(typeof sh.cancelReason === 'string' && sh.cancelReason ? { cancelReason: cq2RedactText(sh.cancelReason, true) } : {}),
            ...(sh.packingDetailEvidence && typeof sh.packingDetailEvidence.evidence === 'string' && sh.packingDetailEvidence.evidence
              ? { packingDetailEvidence: { ...sh.packingDetailEvidence, evidence: cq2RedactText(sh.packingDetailEvidence.evidence, true) } }
              : {}),
            ...(sh.delivered ? {
              delivered: {
                ...sh.delivered,
                ...(typeof sh.delivered.receiver === 'string' && sh.delivered.receiver
                  ? { receiver: maskShipCust ? PROCUREMENT_PRICE_MASKED_TEXT : cq2RedactText(sh.delivered.receiver, true) }
                  : {}),
                ...(typeof sh.delivered.evidence === 'string' && sh.delivered.evidence ? { evidence: cq2RedactText(sh.delivered.evidence, true) } : {}),
              },
            } : {}),
            ...(Array.isArray(sh.reversedDeliveries) ? {
              reversedDeliveries: sh.reversedDeliveries.map(rd => ({
                ...rd,
                ...(typeof rd.receiver === 'string' && rd.receiver
                  ? { receiver: maskShipCust ? PROCUREMENT_PRICE_MASKED_TEXT : cq2RedactText(rd.receiver, true) }
                  : {}),
                ...(typeof rd.evidence === 'string' && rd.evidence ? { evidence: cq2RedactText(rd.evidence, true) } : {}),
                ...(typeof rd.reason === 'string' && rd.reason ? { reason: cq2RedactText(rd.reason, true) } : {}),
              })),
            } : {}),
            ...(sh.arrival && typeof sh.arrival.evidence === 'string' && sh.arrival.evidence
              ? { arrival: { ...sh.arrival, evidence: cq2RedactText(sh.arrival.evidence, true) } }
              : {}),
            ...(Array.isArray(sh.reversedArrivals) ? {
              reversedArrivals: sh.reversedArrivals.map(ra => ({
                ...ra,
                ...(typeof ra.evidence === 'string' && ra.evidence ? { evidence: cq2RedactText(ra.evidence, true) } : {}),
                ...(typeof ra.reason === 'string' && ra.reason ? { reason: cq2RedactText(ra.reason, true) } : {}),
              })),
            } : {}),
            ...(sh.returned ? { returned: redactShipReturn(sh.returned) } : {}),
            ...(Array.isArray(sh.returnHistory) ? { returnHistory: sh.returnHistory.map(redactShipReturn) } : {}),
            ...(sh.factoryHandover ? { factoryHandover: redactFactoryHandover(sh.factoryHandover) } : {}),
            ...(Array.isArray(sh.factoryHandoverHistory) ? { factoryHandoverHistory: sh.factoryHandoverHistory.map(redactFactoryHandover) } : {}),
            ...(sh.transport ? {
              transport: {
                ...sh.transport,
                ...(cq2HideSup ? {
                  ...(typeof sh.transport.forwarder === 'string' && sh.transport.forwarder ? { forwarder: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
                  ...('forwarderRelationId' in sh.transport ? { forwarderRelationId: '' } : {}),
                } : (typeof sh.transport.forwarder === 'string' && sh.transport.forwarder ? { forwarder: cq2RedactText(sh.transport.forwarder, true) } : {})),
                ...(typeof sh.transport.mainMark === 'string' && sh.transport.mainMark ? { mainMark: cq2RedactText(sh.transport.mainMark, true) } : {}),
                ...(typeof sh.transport.sideMark === 'string' && sh.transport.sideMark ? { sideMark: cq2RedactText(sh.transport.sideMark, true) } : {}),
                ...(typeof sh.transport.vessel === 'string' && sh.transport.vessel ? { vessel: cq2RedactText(sh.transport.vessel, true) } : {}),
                ...(typeof sh.transport.voyage === 'string' && sh.transport.voyage ? { voyage: cq2RedactText(sh.transport.voyage, true) } : {}),
              },
            } : {}),
            ...(Array.isArray(sh.documentDispatches) ? {
              documentDispatches: sh.documentDispatches.map(dd => ({
                ...dd,
                ...(typeof dd.recipient === 'string' && dd.recipient
                  ? { recipient: maskShipCust ? PROCUREMENT_PRICE_MASKED_TEXT : cq2RedactText(dd.recipient, true) }
                  : {}),
                ...(typeof dd.channel === 'string' && dd.channel ? { channel: cq2RedactText(dd.channel, true) } : {}),
                ...(typeof dd.evidence === 'string' && dd.evidence ? { evidence: cq2RedactText(dd.evidence, true) } : {}),
              })),
            } : {}),
            ...(Array.isArray(sh.bookingChanges) ? {
              bookingChanges: sh.bookingChanges.map(bc => ({
                ...bc,
                ...(typeof bc.from === 'string' && bc.from ? { from: cq2RedactText(bc.from, true) } : {}),
                ...(typeof bc.to === 'string' && bc.to ? { to: cq2RedactText(bc.to, true) } : {}),
                ...(typeof bc.reason === 'string' && bc.reason ? { reason: cq2RedactText(bc.reason, true) } : {}),
              })),
            } : {}),
            ...(Array.isArray((sh as any).warehouseIssues) ? {
              warehouseIssues: ((sh as any).warehouseIssues as any[]).map(wi => !wi || typeof wi !== 'object' ? wi : {
                ...wi,
                ...(typeof wi.evidence === 'string' && wi.evidence ? { evidence: cq2RedactText(wi.evidence, true) } : {}),
                ...(wi.reversed && typeof wi.reversed === 'object' && typeof wi.reversed.evidence === 'string' && wi.reversed.evidence
                  ? { reversed: { ...wi.reversed, evidence: cq2RedactText(wi.reversed.evidence, true) } }
                  : {}),
              }),
            } : {}),
          };
        }),
      };
    }
    if (next.fulfillment?.shippingPlans?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        shippingPlans: next.fulfillment.shippingPlans.map(sp => {
          const rec = sp as Record<string, any>;
          return {
            ...sp,
            ...(cq2HideCust ? {
              ...(typeof rec.customer === 'string' && rec.customer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
              ...('customerId' in rec ? { customerId: '' } : {}),
              ...(typeof rec.consignee === 'string' && rec.consignee ? { consignee: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
            } : (typeof rec.consignee === 'string' && rec.consignee ? { consignee: cq2RedactText(rec.consignee, true) } : {})),
            ...(typeof rec.portOfLoading === 'string' && rec.portOfLoading ? { portOfLoading: cq2RedactText(rec.portOfLoading, true) } : {}),
            ...(typeof rec.portOfDischarge === 'string' && rec.portOfDischarge ? { portOfDischarge: cq2RedactText(rec.portOfDischarge, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.cancelReason === 'string' && rec.cancelReason ? { cancelReason: cq2RedactText(rec.cancelReason, true) } : {}),
            ...(Array.isArray(rec.lines) ? {
              lines: rec.lines.map((ln: any) => ln && typeof ln === 'object' && typeof ln.note === 'string' && ln.note ? { ...ln, note: cq2RedactText(ln.note, true) } : ln),
            } : {}),
          };
        }),
      };
    }
    if (next.fulfillment?.packing?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        packing: next.fulfillment.packing.map(pk => ({
          ...pk,
          ...(typeof pk.note === 'string' && pk.note ? { note: cq2RedactText(pk.note, true) } : {}),
          ...(typeof pk.carton === 'string' && pk.carton ? { carton: cq2RedactText(pk.carton, true) } : {}),
          ...(typeof pk.fabricColor === 'string' && pk.fabricColor ? { fabricColor: cq2RedactText(pk.fabricColor, true) } : {}),
        })),
      };
    }
    if (next.platform?.claims?.length) {
      const redactGoodsSource = (gs: any) => !gs || typeof gs !== 'object' ? gs : {
        ...gs,
        ...(cq2HideCust && 'customerId' in gs ? { customerId: '' } : {}),
        ...(typeof gs.name === 'string' && gs.name ? { name: cq2RedactText(gs.name, true) } : {}),
        ...(typeof gs.style === 'string' && gs.style ? { style: cq2RedactText(gs.style, true) } : {}),
      };
      next.platform = {
        ...next.platform,
        claims: next.platform.claims.map(c => {
          const rec = c as Record<string, any>;
          const coord = c.coordination;
          return {
            ...c,
            ...(cq2HideCust ? {
              ...(typeof rec.customer === 'string' && rec.customer ? { customer: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
              ...('customerId' in rec ? { customerId: '' } : {}),
              ...(typeof rec.contact === 'string' && rec.contact ? { contact: PROCUREMENT_PRICE_MASKED_TEXT } : {}),
            } : {}),
            ...(typeof c.problem === 'string' && c.problem ? { problem: cq2RedactText(c.problem, true) } : {}),
            ...(typeof c.cancelReason === 'string' && c.cancelReason ? { cancelReason: cq2RedactText(c.cancelReason, true) } : {}),
            ...(Array.isArray(c.dispositions) && c.dispositions.length > 0 ? {
              dispositions: c.dispositions.map(d => ({
                ...d,
                ...(typeof d.basis === 'string' && d.basis ? { basis: cq2RedactText(d.basis, true) } : {}),
                ...(typeof d.decisionNote === 'string' && d.decisionNote ? { decisionNote: cq2RedactText(d.decisionNote, true) } : {}),
                ...(typeof d.cancelReason === 'string' && d.cancelReason ? { cancelReason: cq2RedactText(d.cancelReason, true) } : {}),
                ...(typeof d.snapshot === 'string' && d.snapshot
                  ? { snapshot: redactClaimApprovalSnapshotJson(d.snapshot, s => cq2RedactText(s, true), cq2HideCust) }
                  : {}),
                ...(d.goodsSource ? { goodsSource: redactGoodsSource(d.goodsSource) } : {}),
              })),
            } : {}),
            ...(coord && (coord.notices?.length || coord.verifications?.length || coord.recoveries?.length) ? {
              coordination: {
                ...coord,
                notices: (coord.notices || []).map(n => ({
                  ...n,
                  ...(!cq2HideSup && typeof n.factoryChannel === 'string' && n.factoryChannel ? { factoryChannel: cq2RedactText(n.factoryChannel, true) } : {}),
                  ...(typeof n.note === 'string' && n.note ? { note: cq2RedactText(n.note, true) } : {}),
                  ...(typeof n.factoryNote === 'string' && n.factoryNote ? { factoryNote: cq2RedactText(n.factoryNote, true) } : {}),
                  ...(typeof n.internalNote === 'string' && n.internalNote ? { internalNote: cq2RedactText(n.internalNote, true) } : {}),
                })),
                verifications: (coord.verifications || []).map(v => ({
                  ...v,
                  ...(typeof v.factoryResponse === 'string' && v.factoryResponse ? { factoryResponse: cq2RedactText(v.factoryResponse, true) } : {}),
                  ...(typeof v.scope === 'string' && v.scope ? { scope: cq2RedactText(v.scope, true) } : {}),
                  ...(typeof v.mitigation === 'string' && v.mitigation ? { mitigation: cq2RedactText(v.mitigation, true) } : {}),
                })),
                recoveries: (coord.recoveries || []).map(r => ({
                  ...r,
                  ...(typeof r.basis === 'string' && r.basis ? { basis: cq2RedactText(r.basis, true) } : {}),
                  ...(typeof r.agreedNote === 'string' && r.agreedNote ? { agreedNote: cq2RedactText(r.agreedNote, true) } : {}),
                  ...(typeof r.waiveReason === 'string' && r.waiveReason ? { waiveReason: cq2RedactText(r.waiveReason, true) } : {}),
                  ...(typeof r.settledRef === 'string' && r.settledRef ? { settledRef: cq2RedactText(r.settledRef, true) } : {}),
                  ...(Array.isArray(r.settlements) ? {
                    settlements: r.settlements.map(st => ({
                      ...st,
                      ...(typeof st.payerBasis === 'string' && st.payerBasis ? { payerBasis: cq2RedactText(st.payerBasis, true) } : {}),
                      ...(typeof st.reference === 'string' && st.reference ? { reference: cq2RedactText(st.reference, true) } : {}),
                      ...(st.reversed && typeof st.reversed.reason === 'string' && st.reversed.reason
                        ? { reversed: { ...st.reversed, reason: cq2RedactText(st.reversed.reason, true) } }
                        : {}),
                    })),
                  } : {}),
                  ...(Array.isArray(r.events) ? {
                    events: r.events.map(ev => typeof ev.note === 'string' && ev.note ? { ...ev, note: cq2RedactText(ev.note, true) } : ev),
                  } : {}),
                })),
              },
            } : {}),
          };
        }),
      };
    }
    if (next.platform?.credits?.length) {
      const redactCreditSourceLine = (ln: any) => !ln || typeof ln !== 'object' ? ln : {
        ...ln,
        ...(typeof ln.basis === 'string' && ln.basis ? { basis: cq2RedactText(ln.basis, true) } : {}),
        ...(typeof ln.decisionNote === 'string' && ln.decisionNote ? { decisionNote: cq2RedactText(ln.decisionNote, true) } : {}),
        ...(typeof ln.approvalSnapshot === 'string' && ln.approvalSnapshot
          ? { approvalSnapshot: redactClaimApprovalSnapshotJson(ln.approvalSnapshot, s => cq2RedactText(s, true), cq2HideCust) }
          : {}),
        ...(ln.goodsSource && typeof ln.goodsSource === 'object' ? {
          goodsSource: {
            ...ln.goodsSource,
            ...(cq2HideCust && 'customerId' in ln.goodsSource ? { customerId: '' } : {}),
            ...(typeof ln.goodsSource.name === 'string' && ln.goodsSource.name ? { name: cq2RedactText(ln.goodsSource.name, true) } : {}),
            ...(typeof ln.goodsSource.style === 'string' && ln.goodsSource.style ? { style: cq2RedactText(ln.goodsSource.style, true) } : {}),
          },
        } : {}),
      };
      next.platform = {
        ...next.platform,
        credits: next.platform.credits.map(cr => ({
          ...cr,
          ...(Array.isArray(cr.sourceVersions) ? {
            sourceVersions: cr.sourceVersions.map(sv => ({
              ...sv,
              ...(typeof sv.reason === 'string' && sv.reason ? { reason: cq2RedactText(sv.reason, true) } : {}),
              ...(Array.isArray(sv.lines) ? { lines: sv.lines.map(redactCreditSourceLine) } : {}),
            })),
          } : {}),
          ...(Array.isArray(cr.printVersions) ? {
            printVersions: cr.printVersions.map(pv => {
              const snap = pv.snapshot as Record<string, any> | undefined;
              if (!snap || typeof snap !== 'object') return pv;
              return {
                ...pv,
                snapshot: {
                  ...snap,
                  ...(snap.correction && typeof snap.correction === 'object' && typeof snap.correction.reason === 'string' && snap.correction.reason
                    ? { correction: { ...snap.correction, reason: cq2RedactText(snap.correction.reason, true) } }
                    : {}),
                  ...(Array.isArray(snap.sourceLines) ? { sourceLines: snap.sourceLines.map(redactCreditSourceLine) } : {}),
                },
              } as typeof pv;
            }),
          } : {}),
        })),
      };
    }
    if (next.receipts?.length) {
      next.receipts = next.receipts.map(r => {
        const rec = r as Record<string, any>;
        return {
          ...r,
          ...(typeof r.payer === 'string' && r.payer
            ? { payer: cq2HideCust ? PROCUREMENT_PRICE_MASKED_TEXT : cq2RedactText(r.payer, true) }
            : {}),
          ...(typeof r.ref === 'string' && r.ref ? { ref: cq2RedactText(r.ref, true) } : {}),
          ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
        };
      });
    }
    if (next.partialReceipts?.length) {
      next.partialReceipts = next.partialReceipts.map(r => {
        const rec = r as Record<string, any>;
        return {
          ...r,
          ...(typeof r.payer === 'string' && r.payer
            ? { payer: cq2HideCust ? PROCUREMENT_PRICE_MASKED_TEXT : cq2RedactText(r.payer, true) }
            : {}),
          ...(typeof rec.ref === 'string' && rec.ref ? { ref: cq2RedactText(rec.ref, true) } : {}),
          ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
        };
      });
    }
    if (next.orderLines?.length) {
      next.orderLines = next.orderLines.map(ln => {
        const rec = ln as Record<string, any>;
        return {
          ...ln,
          ...(typeof ln.style === 'string' && ln.style ? { style: cq2RedactText(ln.style, true) } : {}),
          ...(typeof ln.name === 'string' && ln.name ? { name: cq2RedactText(ln.name, true) } : {}),
          ...(typeof rec.specification === 'string' && rec.specification ? { specification: cq2RedactText(rec.specification, true) } : {}),
          ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
          ...(rec.closure && typeof rec.closure === 'object' ? {
            closure: {
              ...rec.closure,
              ...(typeof rec.closure.reason === 'string' && rec.closure.reason ? { reason: cq2RedactText(rec.closure.reason, true) } : {}),
              ...(typeof rec.closure.note === 'string' && rec.closure.note ? { note: cq2RedactText(rec.closure.note, true) } : {}),
            },
          } : {}),
          ...(Array.isArray(rec.closures) ? {
            closures: rec.closures.map((cl: any) => !cl || typeof cl !== 'object' ? cl : {
              ...cl,
              ...(typeof cl.reason === 'string' && cl.reason ? { reason: cq2RedactText(cl.reason, true) } : {}),
              ...(typeof cl.note === 'string' && cl.note ? { note: cq2RedactText(cl.note, true) } : {}),
            }),
          } : {}),
          ...(Array.isArray(rec.overShips) ? {
            overShips: rec.overShips.map((os: any) => !os || typeof os !== 'object' ? os : {
              ...os,
              ...(typeof os.reason === 'string' && os.reason ? { reason: cq2RedactText(os.reason, true) } : {}),
              ...(typeof os.note === 'string' && os.note ? { note: cq2RedactText(os.note, true) } : {}),
            }),
          } : {}),
        };
      });
    }
    if (next.internalDeliveries?.length) {
      next.internalDeliveries = next.internalDeliveries.map(d => ({
        ...d,
        ...(typeof d.style === 'string' && d.style ? { style: cq2RedactText(d.style, true) } : {}),
        ...(typeof d.lineName === 'string' && d.lineName ? { lineName: cq2RedactText(d.lineName, true) } : {}),
        ...(typeof d.location === 'string' && d.location
          ? { location: cq2HideSup && d.source?.kind === 'receipt' ? PROCUREMENT_PRICE_MASKED_TEXT : cq2RedactText(d.location, true) }
          : {}),
        ...(d.created && typeof d.created.evidence === 'string' && d.created.evidence
          ? { created: { ...d.created, evidence: cq2RedactText(d.created.evidence, true) } }
          : {}),
        ...(Array.isArray(d.checks) ? {
          checks: d.checks.map(ck => ({
            ...ck,
            ...(typeof ck.evidence === 'string' && ck.evidence ? { evidence: cq2RedactText(ck.evidence, true) } : {}),
            ...(ck.reversed && typeof ck.reversed.evidence === 'string' && ck.reversed.evidence
              ? { reversed: { ...ck.reversed, evidence: cq2RedactText(ck.reversed.evidence, true) } }
              : {}),
          })),
        } : {}),
        ...(Array.isArray(d.returns) ? {
          returns: d.returns.map(rt => (
            typeof rt.evidence === 'string' && rt.evidence ? { ...rt, evidence: cq2RedactText(rt.evidence, true) } : rt
          )),
        } : {}),
        ...(d.cancelled && typeof d.cancelled.evidence === 'string' && d.cancelled.evidence
          ? { cancelled: { ...d.cancelled, evidence: cq2RedactText(d.cancelled.evidence, true) } }
          : {}),
      }));
    }
    if (next.productions?.length) {
      next.productions = next.productions.map(prod => {
        const rec = prod as Record<string, any>;
        return {
          ...prod,
          ...(typeof prod.name === 'string' && prod.name ? { name: cq2RedactText(prod.name, true) } : {}),
          ...(typeof prod.risk === 'string' && prod.risk ? { risk: cq2RedactText(prod.risk, true) } : {}),
          ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
          ...(prod.closed && typeof prod.closed.reason === 'string' && prod.closed.reason
            ? { closed: { ...prod.closed, reason: cq2RedactText(prod.closed.reason, true) } }
            : {}),
        };
      });
    }
    if (next.fulfillment?.receipts?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        receipts: next.fulfillment.receipts.map(rc => {
          const rec = rc as Record<string, any>;
          return {
            ...rc,
            ...(typeof rc.location === 'string' && rc.location ? { location: cq2RedactText(rc.location, true) } : {}),
            ...(typeof rc.evidence === 'string' && rc.evidence ? { evidence: cq2RedactText(rc.evidence, true) } : {}),
            ...(rec.reversed && typeof rec.reversed.reason === 'string' && rec.reversed.reason
              ? { reversed: { ...rec.reversed, reason: cq2RedactText(rec.reversed.reason, true) } }
              : {}),
            ...(Array.isArray(rec.returns) ? {
              returns: rec.returns.map((rt: any) => rt && typeof rt.evidence === 'string' && rt.evidence ? { ...rt, evidence: cq2RedactText(rt.evidence, true) } : rt),
            } : {}),
            ...(Array.isArray(rec.postReceiptRejections) ? {
              postReceiptRejections: rec.postReceiptRejections.map((pr: any) => !pr || typeof pr !== 'object' ? pr : {
                ...pr,
                ...(typeof pr.location === 'string' && pr.location ? { location: cq2RedactText(pr.location, true) } : {}),
                ...(typeof pr.evidence === 'string' && pr.evidence ? { evidence: cq2RedactText(pr.evidence, true) } : {}),
              }),
            } : {}),
            ...(rc.materialDelivery ? {
              materialDelivery: {
                ...rc.materialDelivery,
                ...(rc.materialDelivery.confirmation && typeof rc.materialDelivery.confirmation.evidence === 'string' && rc.materialDelivery.confirmation.evidence
                  ? { confirmation: { ...rc.materialDelivery.confirmation, evidence: cq2RedactText(rc.materialDelivery.confirmation.evidence, true) } }
                  : {}),
                ...(Array.isArray(rc.materialDelivery.receivingChecks) ? {
                  receivingChecks: rc.materialDelivery.receivingChecks.map((ck: any) => (
                    ck && typeof ck.evidence === 'string' && ck.evidence ? { ...ck, evidence: cq2RedactText(ck.evidence, true) } : ck
                  )),
                } : {}),
              },
            } : {}),
          };
        }),
      };
    }
    if (next.fulfillment?.customs?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        customs: next.fulfillment.customs.map(c => {
          const rec = c as Record<string, any>;
          return {
            ...c,
            ...(typeof c.origin === 'string' && c.origin ? { origin: cq2RedactText(c.origin, true) } : {}),
            ...(typeof c.tradeMode === 'string' && c.tradeMode ? { tradeMode: cq2RedactText(c.tradeMode, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.evidence === 'string' && rec.evidence ? { evidence: cq2RedactText(rec.evidence, true) } : {}),
            ...(Array.isArray(rec.amendments) ? {
              amendments: rec.amendments.map((am: any) => !am || typeof am !== 'object' ? am : {
                ...am,
                ...(typeof am.reason === 'string' && am.reason ? { reason: cq2RedactText(am.reason, true) } : {}),
                ...(typeof am.note === 'string' && am.note ? { note: cq2RedactText(am.note, true) } : {}),
                ...(typeof am.evidence === 'string' && am.evidence ? { evidence: cq2RedactText(am.evidence, true) } : {}),
              }),
            } : {}),
          };
        }),
      };
    }
    if (next.fulfillment?.stock?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        stock: next.fulfillment.stock.map(st => {
          const rec = st as Record<string, any>;
          return {
            ...st,
            ...(typeof st.name === 'string' && st.name ? { name: cq2RedactText(st.name, true) } : {}),
            ...(typeof st.location === 'string' && st.location ? { location: cq2RedactText(st.location, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(Array.isArray(rec.positions) ? {
              positions: rec.positions.map((pos: any) => pos && typeof pos.location === 'string' && pos.location ? { ...pos, location: cq2RedactText(pos.location, true) } : pos),
            } : {}),
            ...(rec.otherReceipt && typeof rec.otherReceipt === 'object' ? {
              otherReceipt: {
                ...rec.otherReceipt,
                ...(typeof rec.otherReceipt.source === 'string' && rec.otherReceipt.source ? { source: cq2RedactText(rec.otherReceipt.source, true) } : {}),
                ...(typeof rec.otherReceipt.evidence === 'string' && rec.otherReceipt.evidence ? { evidence: cq2RedactText(rec.otherReceipt.evidence, true) } : {}),
              },
            } : {}),
          };
        }),
      };
    }
    if (next.fulfillment?.stockMovements?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        stockMovements: next.fulfillment.stockMovements.map(mv => {
          const rec = mv as Record<string, any>;
          return {
            ...mv,
            ...(typeof rec.location === 'string' && rec.location ? { location: cq2RedactText(rec.location, true) } : {}),
            ...(typeof rec.sourceLocation === 'string' && rec.sourceLocation ? { sourceLocation: cq2RedactText(rec.sourceLocation, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(rec.quarantineDisposition && typeof rec.quarantineDisposition === 'object' ? {
              quarantineDisposition: {
                ...rec.quarantineDisposition,
                ...(typeof rec.quarantineDisposition.evidence === 'string' && rec.quarantineDisposition.evidence
                  ? { evidence: cq2RedactText(rec.quarantineDisposition.evidence, true) }
                  : {}),
                ...(rec.quarantineDisposition.recoveryDecision && typeof rec.quarantineDisposition.recoveryDecision.reason === 'string' && rec.quarantineDisposition.recoveryDecision.reason
                  ? { recoveryDecision: { ...rec.quarantineDisposition.recoveryDecision, reason: cq2RedactText(rec.quarantineDisposition.recoveryDecision.reason, true) } }
                  : {}),
                ...(Array.isArray(rec.quarantineDisposition.recoveryHistory) ? {
                  recoveryHistory: rec.quarantineDisposition.recoveryHistory.map((h: any) => !h || typeof h !== 'object' ? h : {
                    ...h,
                    ...(typeof h.reason === 'string' && h.reason ? { reason: cq2RedactText(h.reason, true) } : {}),
                    ...(typeof h.revokeReason === 'string' && h.revokeReason ? { revokeReason: cq2RedactText(h.revokeReason, true) } : {}),
                  }),
                } : {}),
                ...(Array.isArray(rec.quarantineDisposition.financeReviews) ? {
                  financeReviews: rec.quarantineDisposition.financeReviews.map((fr: any) => !fr || typeof fr !== 'object' ? fr : {
                    ...fr,
                    ...(typeof fr.evidence === 'string' && fr.evidence ? { evidence: cq2RedactText(fr.evidence, true) } : {}),
                    ...(typeof fr.note === 'string' && fr.note ? { note: cq2RedactText(fr.note, true) } : {}),
                    ...(fr.reversed && typeof fr.reversed.reason === 'string' && fr.reversed.reason
                      ? { reversed: { ...fr.reversed, reason: cq2RedactText(fr.reversed.reason, true) } }
                      : {}),
                  }),
                } : {}),
              },
            } : {}),
          };
        }),
      };
    }
    if (next.fulfillment?.stockTransfers?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        stockTransfers: next.fulfillment.stockTransfers.map(tr => {
          const rec = tr as Record<string, any>;
          return {
            ...tr,
            ...(typeof rec.fromLocation === 'string' && rec.fromLocation ? { fromLocation: cq2RedactText(rec.fromLocation, true) } : {}),
            ...(typeof rec.toLocation === 'string' && rec.toLocation ? { toLocation: cq2RedactText(rec.toLocation, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
          };
        }),
      };
    }
    if (next.fulfillment?.stockCounts?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        stockCounts: next.fulfillment.stockCounts.map(sc => {
          const rec = sc as Record<string, any>;
          return {
            ...sc,
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(Array.isArray(rec.lines) ? {
              lines: rec.lines.map((ln: any) => ln && typeof ln.location === 'string' && ln.location ? { ...ln, location: cq2RedactText(ln.location, true) } : ln),
            } : {}),
            ...(rec.decision && typeof rec.decision.note === 'string' && rec.decision.note
              ? { decision: { ...rec.decision, note: cq2RedactText(rec.decision.note, true) } }
              : {}),
          };
        }),
      };
    }
    if (next.platform?.claimGoods?.length) {
      next.platform = {
        ...next.platform,
        claimGoods: next.platform.claimGoods.map(g => {
          const rec = g as Record<string, any>;
          return {
            ...g,
            ...(typeof rec.name === 'string' && rec.name ? { name: cq2RedactText(rec.name, true) } : {}),
            ...(typeof rec.style === 'string' && rec.style ? { style: cq2RedactText(rec.style, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.location === 'string' && rec.location ? { location: cq2RedactText(rec.location, true) } : {}),
            ...(Array.isArray(g.repairDispatches) ? {
              repairDispatches: g.repairDispatches.map(d => {
                const dRec = d as Record<string, any>;
                return {
                  ...d,
                  ...(typeof d.warehouseName === 'string' && d.warehouseName ? { warehouseName: cq2RedactText(d.warehouseName, true) } : {}),
                  ...(typeof dRec.originWarehouseName === 'string' && dRec.originWarehouseName ? { originWarehouseName: cq2RedactText(dRec.originWarehouseName, true) } : {}),
                  ...(typeof dRec.originLocation === 'string' && dRec.originLocation ? { originLocation: cq2RedactText(dRec.originLocation, true) } : {}),
                  ...(typeof d.address === 'string' && d.address ? { address: cq2RedactText(d.address, true) } : {}),
                  ...(typeof d.recipient === 'string' && d.recipient ? { recipient: cq2RedactText(d.recipient, true) } : {}),
                  ...(typeof d.basis === 'string' && d.basis ? { basis: cq2RedactText(d.basis, true) } : {}),
                  ...(typeof dRec.location === 'string' && dRec.location ? { location: cq2RedactText(dRec.location, true) } : {}),
                  ...(typeof dRec.reference === 'string' && dRec.reference ? { reference: cq2RedactText(dRec.reference, true) } : {}),
                  ...(d.returned ? {
                    returned: {
                      ...d.returned,
                      ...(typeof d.returned.warehouseName === 'string' && d.returned.warehouseName ? { warehouseName: cq2RedactText(d.returned.warehouseName, true) } : {}),
                      ...(typeof d.returned.recipient === 'string' && d.returned.recipient ? { recipient: cq2RedactText(d.returned.recipient, true) } : {}),
                      ...(typeof d.returned.basis === 'string' && d.returned.basis ? { basis: cq2RedactText(d.returned.basis, true) } : {}),
                      ...(typeof (d.returned as any).location === 'string' && (d.returned as any).location ? { location: cq2RedactText((d.returned as any).location, true) } : {}),
                      ...(typeof (d.returned as any).reference === 'string' && (d.returned as any).reference ? { reference: cq2RedactText((d.returned as any).reference, true) } : {}),
                    },
                  } : {}),
                };
              }),
            } : {}),
            ...(Array.isArray(g.repairs) ? {
              repairs: g.repairs.map((rp: any) => !rp || typeof rp !== 'object' ? rp : {
                ...rp,
                ...(typeof rp.note === 'string' && rp.note ? { note: cq2RedactText(rp.note, true) } : {}),
                ...(typeof rp.reason === 'string' && rp.reason ? { reason: cq2RedactText(rp.reason, true) } : {}),
                ...(typeof rp.basis === 'string' && rp.basis ? { basis: cq2RedactText(rp.basis, true) } : {}),
                ...(typeof rp.evidence === 'string' && rp.evidence ? { evidence: cq2RedactText(rp.evidence, true) } : {}),
              }),
            } : {}),
            ...(Array.isArray(g.events) ? {
              events: g.events.map((ev: any) => !ev || typeof ev !== 'object' ? ev : {
                ...ev,
                ...(typeof ev.note === 'string' && ev.note ? { note: cq2RedactText(ev.note, true) } : {}),
                ...(typeof ev.text === 'string' && ev.text ? { text: cq2RedactText(ev.text, true) } : {}),
              }),
            } : {}),
          };
        }),
      };
    }
    if (next.email) {
      const cq2PersonalAccountIds = new Set(
        (state.email?.accounts || [])
          .filter(acc => !isAgentPrincipal && acc.kind === 'personal' && Boolean(acc.ownerId) && acc.ownerId === actor.userId)
          .map(acc => acc.id),
      );
      const isCq2SharedAccount = (accountId?: string) => !accountId || !cq2PersonalAccountIds.has(accountId);
      const redactEmailReview = (review: any) => !review || typeof review !== 'object' ? review : {
        ...review,
        ...(Array.isArray(review.fields) ? {
          fields: review.fields.map((f: any) => !f || typeof f !== 'object' ? f : {
            ...f,
            ...(typeof f.value === 'string' && f.value ? { value: cq2RedactText(f.value, true) } : {}),
            ...(typeof f.quote === 'string' && f.quote ? { quote: cq2RedactText(f.quote, true) } : {}),
          }),
        } : {}),
        ...(typeof review.note === 'string' && review.note ? { note: cq2RedactText(review.note, true) } : {}),
      };
      next.email = {
        ...next.email,
        ...(Array.isArray(next.email.messages) && next.email.messages.length ? {
          messages: next.email.messages.map(m => {
            if (!isCq2SharedAccount(m.accountId)) return m;
            const nextSubject = typeof m.subject === 'string' && m.subject ? cq2RedactText(m.subject, true) : m.subject;
            const nextBody = typeof m.body === 'string' && m.body ? cq2RedactText(m.body, true) : m.body;
            return {
              ...m,
              subject: nextSubject,
              body: nextBody,
              ...(nextSubject !== m.subject || nextBody !== m.body ? { contentMasked: true } : {}),
              ...(Array.isArray(m.attachments) && m.attachments.length ? {
                attachments: m.attachments.map(att => typeof att?.name === 'string' && att.name ? { ...att, name: cq2RedactText(att.name, true) } : att),
              } : {}),
              ...(m.analysis ? {
                analysis: {
                  ...m.analysis,
                  ...(typeof m.analysis.summary === 'string' && m.analysis.summary ? { summary: cq2RedactText(m.analysis.summary, true) } : {}),
                  fields: (m.analysis.fields || []).map(f => ({
                    ...f,
                    ...(typeof f.value === 'string' && f.value ? { value: cq2RedactText(f.value, true) } : {}),
                    ...(typeof f.quote === 'string' && f.quote ? { quote: cq2RedactText(f.quote, true) } : {}),
                  })),
                  warnings: (m.analysis.warnings || []).map(w => typeof w === 'string' && w ? cq2RedactText(w, true) : w),
                },
              } : {}),
              ...(m.extractionReview ? { extractionReview: redactEmailReview(m.extractionReview) } : {}),
              ...(Array.isArray(m.extracted) && m.extracted.length ? {
                extracted: m.extracted.map(item => typeof item?.value === 'string' && item.value ? { ...item, value: cq2RedactText(item.value, true) } : item),
              } : {}),
              ...(Array.isArray(m.submissions) && m.submissions.length ? {
                submissions: m.submissions.map(sub => ({
                  ...sub,
                  ...(sub.review ? { review: redactEmailReview(sub.review) } : {}),
                  ...(sub.resolution && typeof sub.resolution.note === 'string' && sub.resolution.note
                    ? { resolution: { ...sub.resolution, note: cq2RedactText(sub.resolution.note, true) } }
                    : {}),
                })),
              } : {}),
            };
          }),
        } : {}),
        ...(Array.isArray(next.email.drafts) && next.email.drafts.length ? {
          drafts: next.email.drafts.map(d => {
            if (!isCq2SharedAccount(d.accountId)) return d;
            const nextSubject = typeof d.subject === 'string' && d.subject ? cq2RedactText(d.subject, true) : d.subject;
            const nextBody = typeof d.body === 'string' && d.body ? cq2RedactText(d.body, true) : d.body;
            return {
              ...d,
              subject: nextSubject,
              body: nextBody,
              ...(nextSubject !== d.subject || nextBody !== d.body ? { contentMasked: true } : {}),
            };
          }),
        } : {}),
        ...(Array.isArray(next.email.sends) && next.email.sends.length ? {
          sends: next.email.sends.map(s => {
            if (!isCq2SharedAccount(s.accountId)) return s;
            return {
              ...s,
              ...(typeof s.subject === 'string' && s.subject ? { subject: cq2RedactText(s.subject, true) } : {}),
              ...(typeof s.body === 'string' && s.body ? { body: cq2RedactText(s.body, true) } : {}),
              ...(Array.isArray(s.attempts) ? {
                attempts: s.attempts.map(a => a && typeof a.message === 'string' && a.message ? { ...a, message: cq2RedactText(a.message, true) } : a),
              } : {}),
              ...(Array.isArray(s.recipients) ? {
                recipients: s.recipients.map(r => r && typeof r.reply === 'string' && r.reply ? { ...r, reply: cq2RedactText(r.reply, true) } : r),
              } : {}),
            };
          }),
        } : {}),
        ...(Array.isArray(next.email.templates) && next.email.templates.length ? {
          templates: next.email.templates.map(t => {
            const nextSubject = typeof t.subject === 'string' && t.subject ? cq2RedactText(t.subject, true) : t.subject;
            const nextBody = typeof t.body === 'string' && t.body ? cq2RedactText(t.body, true) : t.body;
            return {
              ...t,
              subject: nextSubject,
              body: nextBody,
              ...(nextSubject !== t.subject || nextBody !== t.body ? { contentMasked: true } : {}),
            };
          }),
        } : {}),
      };
    }
    if (next.devs?.length) {
      const redactDevBillingReq = (req: any) => !req || typeof req !== 'object' ? req : {
        ...req,
        ...(typeof req.reason === 'string' && req.reason ? { reason: cq2RedactText(req.reason, true) } : {}),
        ...(Array.isArray(req.lines) ? {
          lines: req.lines.map((ln: any) => !ln || typeof ln !== 'object' ? ln : {
            ...ln,
            ...(typeof ln.label === 'string' && ln.label ? { label: cq2RedactText(ln.label, true) } : {}),
            ...(typeof ln.description === 'string' && ln.description ? { description: cq2RedactText(ln.description, true) } : {}),
            ...(typeof ln.evidence === 'string' && ln.evidence ? { evidence: cq2RedactText(ln.evidence, true) } : {}),
          }),
        } : {}),
      };
      next.devs = next.devs.map(d => {
        const rec = d as Record<string, any>;
        const vals = rec.values && typeof rec.values === 'object' ? rec.values : null;
        const billing = rec.billing && typeof rec.billing === 'object' ? rec.billing : null;
        return {
          ...d,
          ...(cq2HideCust && 'customerId' in rec ? { customerId: '' } : {}),
          ...(cq2HideCust && typeof rec.customer === 'string' && rec.customer ? { customer: '已隐藏' } : {}),
          ...(typeof rec.name === 'string' && rec.name ? { name: cq2RedactText(rec.name, true) } : {}),
          ...(typeof rec.style === 'string' && rec.style ? { style: cq2RedactText(rec.style, true) } : {}),
          ...(typeof rec.goal === 'string' && rec.goal ? { goal: cq2RedactText(rec.goal, true) } : {}),
          ...(typeof rec.fabric === 'string' && rec.fabric ? { fabric: cq2RedactText(rec.fabric, true) } : {}),
          ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
          ...(vals ? {
            values: {
              ...vals,
              ...(cq2HideCust && 'customerId' in vals ? { customerId: '' } : {}),
              ...(cq2HideCust && typeof vals.customer === 'string' && vals.customer ? { customer: '已隐藏' } : {}),
              ...(cq2HideCust && typeof vals.customerName === 'string' && vals.customerName ? { customerName: '已隐藏' } : {}),
              ...(cq2HideCust && typeof vals.customerCode === 'string' && vals.customerCode ? { customerCode: '' } : {}),
              ...(typeof vals.name === 'string' && vals.name ? { name: cq2RedactText(vals.name, true) } : {}),
              ...(typeof vals.style === 'string' && vals.style ? { style: cq2RedactText(vals.style, true) } : {}),
              ...(typeof vals.fabric === 'string' && vals.fabric ? { fabric: cq2RedactText(vals.fabric, true) } : {}),
              ...(typeof vals.goal === 'string' && vals.goal ? { goal: cq2RedactText(vals.goal, true) } : {}),
              ...(typeof vals.requestNote === 'string' && vals.requestNote ? { requestNote: cq2RedactText(vals.requestNote, true) } : {}),
              ...(typeof vals.note === 'string' && vals.note ? { note: cq2RedactText(vals.note, true) } : {}),
            },
          } : {}),
          ...(billing ? {
            billing: {
              ...billing,
              ...(Array.isArray(billing.expenses) ? {
                expenses: billing.expenses.map((exp: any) => !exp || typeof exp !== 'object' ? exp : {
                  ...exp,
                  ...(typeof exp.description === 'string' && exp.description ? { description: cq2RedactText(exp.description, true) } : {}),
                  ...(typeof exp.payee === 'string' && exp.payee ? { payee: cq2RedactText(exp.payee, true) } : {}),
                  ...(typeof exp.label === 'string' && exp.label ? { label: cq2RedactText(exp.label, true) } : {}),
                  ...(typeof exp.note === 'string' && exp.note ? { note: cq2RedactText(exp.note, true) } : {}),
                }),
              } : {}),
              ...(Array.isArray(billing.charges) ? {
                charges: billing.charges.map((ch: any) => !ch || typeof ch !== 'object' ? ch : {
                  ...ch,
                  ...(typeof ch.description === 'string' && ch.description ? { description: cq2RedactText(ch.description, true) } : {}),
                  ...(typeof ch.evidence === 'string' && ch.evidence ? { evidence: cq2RedactText(ch.evidence, true) } : {}),
                  ...(ch.voided && typeof ch.voided === 'object' && typeof ch.voided.reason === 'string' && ch.voided.reason
                    ? { voided: { ...ch.voided, reason: cq2RedactText(ch.voided.reason, true) } }
                    : {}),
                }),
              } : {}),
              ...(Array.isArray(billing.invoices) ? {
                invoices: billing.invoices.map((inv: any) => !inv || typeof inv !== 'object' ? inv : {
                  ...inv,
                  ...(Array.isArray(inv.lines) ? {
                    lines: inv.lines.map((ln: any) => !ln || typeof ln !== 'object' ? ln : {
                      ...ln,
                      ...(typeof ln.description === 'string' && ln.description ? { description: cq2RedactText(ln.description, true) } : {}),
                      ...(typeof ln.evidence === 'string' && ln.evidence ? { evidence: cq2RedactText(ln.evidence, true) } : {}),
                    }),
                  } : {}),
                }),
              } : {}),
              ...(billing.request ? { request: redactDevBillingReq(billing.request) } : {}),
              ...(Array.isArray(billing.requestHistory) ? { requestHistory: billing.requestHistory.map(redactDevBillingReq) } : {}),
            },
          } : {}),
          ...(rec.closure && typeof rec.closure === 'object' && Array.isArray(rec.closure.taskResolutions) ? {
            closure: {
              ...rec.closure,
              taskResolutions: rec.closure.taskResolutions.map((tr: any) => !tr || typeof tr !== 'object' ? tr : {
                ...tr,
                ...(typeof tr.reason === 'string' && tr.reason ? { reason: cq2RedactText(tr.reason, true) } : {}),
              }),
            },
          } : {}),
        };
      });
    }
    if (next.versions?.length) {
      next.versions = next.versions.map(v => {
        const rec = v as Record<string, any>;
        return {
          ...v,
          ...(typeof rec.fabric === 'string' && rec.fabric ? { fabric: cq2RedactText(rec.fabric, true) } : {}),
          ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
          ...(rec.minor && typeof rec.minor === 'object' && typeof rec.minor.change === 'string' && rec.minor.change
            ? { minor: { ...rec.minor, change: cq2RedactText(rec.minor.change, true) } }
            : {}),
          ...(rec.qc && typeof rec.qc === 'object' ? {
            qc: {
              ...rec.qc,
              ...(typeof rec.qc.opinion === 'string' && rec.qc.opinion ? { opinion: cq2RedactText(rec.qc.opinion, true) } : {}),
              ...(typeof rec.qc.report === 'string' && rec.qc.report ? { report: cq2RedactText(rec.qc.report, true) } : {}),
            },
          } : {}),
          ...(rec.qcDecision && typeof rec.qcDecision === 'object' && typeof rec.qcDecision.note === 'string' && rec.qcDecision.note
            ? { qcDecision: { ...rec.qcDecision, note: cq2RedactText(rec.qcDecision.note, true) } }
            : {}),
          ...(Array.isArray(rec.qcHistory) ? {
            qcHistory: rec.qcHistory.map((h: any) => !h || typeof h !== 'object' ? h : {
              ...h,
              ...(typeof h.opinion === 'string' && h.opinion ? { opinion: cq2RedactText(h.opinion, true) } : {}),
              ...(typeof h.report === 'string' && h.report ? { report: cq2RedactText(h.report, true) } : {}),
              ...(h.decision && typeof h.decision === 'object' && typeof h.decision.note === 'string' && h.decision.note
                ? { decision: { ...h.decision, note: cq2RedactText(h.decision.note, true) } }
                : {}),
            }),
          } : {}),
          ...(Array.isArray(rec.confirmations) ? {
            confirmations: rec.confirmations.map((c: any) => !c || typeof c !== 'object' ? c : {
              ...c,
              ...(typeof c.confirmer === 'string' && c.confirmer ? { confirmer: cq2RedactText(c.confirmer, true) } : {}),
              ...(typeof c.organization === 'string' && c.organization ? { organization: cq2RedactText(c.organization, true) } : {}),
              ...(typeof c.basis === 'string' && c.basis ? { basis: cq2RedactText(c.basis, true) } : {}),
              ...(typeof c.originalText === 'string' && c.originalText ? { originalText: cq2RedactText(c.originalText, true) } : {}),
            }),
          } : {}),
          ...(Array.isArray(rec.stageHandovers) ? {
            stageHandovers: rec.stageHandovers.map((h: any) => !h || typeof h !== 'object' ? h : {
              ...h,
              ...(typeof h.note === 'string' && h.note ? { note: cq2RedactText(h.note, true) } : {}),
            }),
          } : {}),
        };
      });
    }
    if (next.market?.products?.length) {
      next.market = {
        ...next.market,
        products: next.market.products.map(p => {
          const rec = p as Record<string, any>;
          return {
            ...p,
            ...(typeof rec.name === 'string' && rec.name ? { name: cq2RedactText(rec.name, true) } : {}),
            ...(typeof rec.nameEn === 'string' && rec.nameEn ? { nameEn: cq2RedactText(rec.nameEn, true) } : {}),
            ...(typeof rec.composition === 'string' && rec.composition ? { composition: cq2RedactText(rec.composition, true) } : {}),
            ...(typeof rec.specification === 'string' && rec.specification ? { specification: cq2RedactText(rec.specification, true) } : {}),
            ...(typeof rec.color === 'string' && rec.color ? { color: cq2RedactText(rec.color, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(cq2HideCust && Array.isArray(rec.customerCodes) ? { customerCodes: [] } : {}),
            ...(Array.isArray(rec.sources) ? {
              sources: rec.sources.map((src: any) => !src || typeof src !== 'object' ? src : {
                ...src,
                ...(typeof src.note === 'string' && src.note ? { note: cq2RedactText(src.note, true) } : {}),
              }),
            } : {}),
            ...(Array.isArray(rec.priceHistory) ? {
              priceHistory: rec.priceHistory.map((h: any) => !h || typeof h !== 'object' ? h : {
                ...h,
                ...(typeof h.note === 'string' && h.note ? { note: cq2RedactText(h.note, true) } : {}),
              }),
            } : {}),
          };
        }),
      };
    }
    if (next.fulfillment?.samples?.length) {
      const cleanPlanNode = (node: unknown): unknown => {
        if (typeof node === 'string') return node ? cq2RedactText(node, true) : node;
        if (Array.isArray(node)) return node.map(cleanPlanNode);
        if (!node || typeof node !== 'object') return node;
        const copy: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          if (cq2HideSup && (k === 'supplierId' || k === 'factoryId')) copy[k] = '';
          else if (cq2HideSup && (k === 'supplier' || k === 'factory' || k === 'supplierName' || k === 'factoryName') && typeof v === 'string' && v) copy[k] = '已隐藏';
          else if (cq2HideCust && k === 'customerId') copy[k] = '';
          else if (cq2HideCust && (k === 'customer' || k === 'customerName') && typeof v === 'string' && v) copy[k] = '已隐藏';
          else copy[k] = cleanPlanNode(v);
        }
        return copy;
      };
      next.fulfillment = {
        ...next.fulfillment,
        samples: next.fulfillment.samples.map(s => {
          const rec = s as Record<string, any>;
          let maskedMaterialPlan = rec.materialPlan;
          if (rec.materialPlan) {
            if (Array.isArray(rec.materialPlan) || typeof rec.materialPlan === 'object') {
              maskedMaterialPlan = cleanPlanNode(rec.materialPlan);
            } else if (typeof rec.materialPlan === 'string') {
              try {
                const parsed = JSON.parse(rec.materialPlan);
                maskedMaterialPlan = parsed && typeof parsed === 'object' ? JSON.stringify(cleanPlanNode(parsed)) : cq2RedactText(rec.materialPlan, true);
              } catch {
                maskedMaterialPlan = cq2HideSup ? '已隐藏' : cq2RedactText(rec.materialPlan, true);
              }
            }
          }
          return {
            ...s,
            ...(typeof rec.name === 'string' && rec.name ? { name: cq2RedactText(rec.name, true) } : {}),
            ...(typeof rec.location === 'string' && rec.location ? { location: cq2RedactText(rec.location, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(rec.materialPlan ? { materialPlan: maskedMaterialPlan } : {}),
            ...(Array.isArray(rec.positions) ? {
              positions: rec.positions.map((pos: any) => pos && typeof pos === 'object' && typeof pos.location === 'string' && pos.location
                ? { ...pos, location: cq2RedactText(pos.location, true) }
                : pos),
            } : {}),
          };
        }),
      };
    }
    if (next.fulfillment?.customsClassifications?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        customsClassifications: next.fulfillment.customsClassifications.map(c => {
          const rec = c as Record<string, any>;
          return {
            ...c,
            ...(typeof rec.declaredName === 'string' && rec.declaredName ? { declaredName: cq2RedactText(rec.declaredName, true) } : {}),
            ...(typeof rec.description === 'string' && rec.description ? { description: cq2RedactText(rec.description, true) } : {}),
            ...(typeof rec.specification === 'string' && rec.specification ? { specification: cq2RedactText(rec.specification, true) } : {}),
            ...(Array.isArray(c.elements) ? { elements: c.elements.map(el => (typeof el === 'string' && el ? cq2RedactText(el, true) : el)) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.remarks === 'string' && rec.remarks ? { remarks: cq2RedactText(rec.remarks, true) } : {}),
            ...(c.voided && typeof c.voided.reason === 'string' && c.voided.reason ? { voided: { ...c.voided, reason: cq2RedactText(c.voided.reason, true) } } : {}),
          };
        }),
      };
    }
    if (next.fulfillment?.receivedRecords?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        receivedRecords: next.fulfillment.receivedRecords.map(rr => {
          const rec = rr as Record<string, any>;
          return {
            ...rr,
            ...(typeof rec.location === 'string' && rec.location ? { location: cq2RedactText(rec.location, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(rec.disposal && typeof rec.disposal === 'object' ? {
              disposal: {
                ...rec.disposal,
                ...(typeof rec.disposal.reason === 'string' && rec.disposal.reason ? { reason: cq2RedactText(rec.disposal.reason, true) } : {}),
                ...(typeof rec.disposal.evidence === 'string' && rec.disposal.evidence ? { evidence: cq2RedactText(rec.disposal.evidence, true) } : {}),
                ...(typeof rec.disposal.note === 'string' && rec.disposal.note ? { note: cq2RedactText(rec.disposal.note, true) } : {}),
              },
            } : {}),
          };
        }),
      };
    }
    if (next.platform?.invoiceDrafts?.length) {
      next.platform = {
        ...next.platform,
        invoiceDrafts: next.platform.invoiceDrafts.map(d => {
          const rec = d as Record<string, any>;
          return {
            ...d,
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.reason === 'string' && rec.reason ? { reason: cq2RedactText(rec.reason, true) } : {}),
          };
        }),
      };
    }
    if (next.platform?.pricing?.length) {
      next.platform = {
        ...next.platform,
        pricing: next.platform.pricing.map(pr => {
          const rec = pr as Record<string, any>;
          return {
            ...pr,
            ...(typeof rec.name === 'string' && rec.name ? { name: cq2RedactText(rec.name, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.basis === 'string' && rec.basis ? { basis: cq2RedactText(rec.basis, true) } : {}),
            ...(typeof rec.strategyBasis === 'string' && rec.strategyBasis ? { strategyBasis: cq2RedactText(rec.strategyBasis, true) } : {}),
            ...(typeof rec.deviationReason === 'string' && rec.deviationReason ? { deviationReason: cq2RedactText(rec.deviationReason, true) } : {}),
            ...(typeof rec.reason === 'string' && rec.reason ? { reason: cq2RedactText(rec.reason, true) } : {}),
          };
        }),
      };
    }
    if (next.periodCloses?.length) {
      next.periodCloses = next.periodCloses.map(pc => {
        const rec = pc as Record<string, any>;
        return {
          ...pc,
          ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
          ...(typeof rec.reason === 'string' && rec.reason ? { reason: cq2RedactText(rec.reason, true) } : {}),
          ...(typeof rec.reopenReason === 'string' && rec.reopenReason ? { reopenReason: cq2RedactText(rec.reopenReason, true) } : {}),
          ...(rec.reopened && typeof rec.reopened === 'object' && typeof rec.reopened.reason === 'string' && rec.reopened.reason
            ? { reopened: { ...rec.reopened, reason: cq2RedactText(rec.reopened.reason, true) } }
            : {}),
        };
      });
    }
    if (next.payables?.bills?.length) {
      next.payables = {
        ...next.payables,
        bills: next.payables.bills.map(b => {
          const rec = b as Record<string, any>;
          return {
            ...b,
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.reason === 'string' && rec.reason ? { reason: cq2RedactText(rec.reason, true) } : {}),
            ...(rec.voided && typeof rec.voided === 'object' && typeof rec.voided.reason === 'string' && rec.voided.reason
              ? { voided: { ...rec.voided, reason: cq2RedactText(rec.voided.reason, true) } }
              : {}),
            ...(rec.reversed && typeof rec.reversed === 'object' && typeof rec.reversed.reason === 'string' && rec.reversed.reason
              ? { reversed: { ...rec.reversed, reason: cq2RedactText(rec.reversed.reason, true) } }
              : {}),
            ...(Array.isArray(rec.invoiceTypeHistory) ? {
              invoiceTypeHistory: rec.invoiceTypeHistory.map((entry: any) => !entry || typeof entry !== 'object' ? entry : {
                ...entry,
                ...(typeof entry.reason === 'string' && entry.reason ? { reason: cq2RedactText(entry.reason, true) } : {}),
              }),
            } : {}),
          };
        }),
      };
    }
    const redactPayableItem = <T extends Record<string, any>>(item: T): T => {
      if (!item || typeof item !== 'object') return item;
      const out: Record<string, any> = { ...item };
      for (const field of ['note', 'reason', 'ref', 'memo', 'description', 'bankRef', 'rejectionReason', 'payee'] as const) {
        if (typeof out[field] === 'string' && out[field] && out[field] !== PROCUREMENT_PRICE_MASKED_TEXT) {
          out[field] = cq2RedactText(out[field], true);
        }
      }
      if (out.payee && typeof out.payee === 'object') {
        const pObj: Record<string, any> = { ...out.payee };
        for (const pf of ['accountName', 'bankName', 'branch', 'note', 'remark'] as const) {
          if (typeof pObj[pf] === 'string' && pObj[pf] && pObj[pf] !== PROCUREMENT_PRICE_MASKED_TEXT) {
            pObj[pf] = cq2RedactText(pObj[pf], true);
          }
        }
        out.payee = pObj;
      }
      if (out.voided && typeof out.voided === 'object' && typeof out.voided.reason === 'string' && out.voided.reason) {
        out.voided = { ...out.voided, reason: cq2RedactText(out.voided.reason, true) };
      }
      if (out.reversed && typeof out.reversed === 'object' && typeof out.reversed.reason === 'string' && out.reversed.reason) {
        out.reversed = { ...out.reversed, reason: cq2RedactText(out.reversed.reason, true) };
      }
      if (out.approval && typeof out.approval === 'object' && typeof out.approval.note === 'string' && out.approval.note) {
        out.approval = { ...out.approval, note: cq2RedactText(out.approval.note, true) };
      }
      return out as T;
    };
    if (next.payables) {
      let payablesPatch: Partial<typeof next.payables> | null = null;
      for (const slice of ['allocations', 'requests', 'payments', 'settlements', 'plans', 'deductions', 'prepaymentMoves', 'reversals'] as const) {
        const list = (next.payables as any)[slice];
        if (Array.isArray(list) && list.length) {
          payablesPatch = { ...(payablesPatch ?? {}), [slice]: list.map(redactPayableItem) };
        }
      }
      if (payablesPatch) next.payables = { ...next.payables, ...payablesPatch };
    }
    if (next.customers?.length) {
      next.customers = next.customers.map(c => {
        const rec = c as Record<string, any>;
        return {
          ...c,
          ...(typeof rec.name === 'string' && rec.name && rec.name !== PROCUREMENT_PRICE_MASKED_TEXT ? { name: cq2RedactText(rec.name, true) } : {}),
          ...(typeof rec.address === 'string' && rec.address ? { address: cq2RedactText(rec.address, true) } : {}),
          ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
          ...(typeof rec.terms === 'string' && rec.terms ? { terms: cq2RedactText(rec.terms, true) } : {}),
          ...(typeof rec.incoterm === 'string' && rec.incoterm ? { incoterm: cq2RedactText(rec.incoterm, true) } : {}),
          ...(typeof rec.remark === 'string' && rec.remark ? { remark: cq2RedactText(rec.remark, true) } : {}),
          ...(typeof rec.billingAddress === 'string' && rec.billingAddress ? { billingAddress: cq2RedactText(rec.billingAddress, true) } : {}),
          ...(typeof rec.shippingAddress === 'string' && rec.shippingAddress ? { shippingAddress: cq2RedactText(rec.shippingAddress, true) } : {}),
          ...(typeof rec.bankInfo === 'string' && rec.bankInfo ? { bankInfo: cq2RedactText(rec.bankInfo, true) } : {}),
        };
      });
    }
    if (next.contacts?.length) {
      next.contacts = next.contacts.map(ct => {
        const rec = ct as Record<string, any>;
        return {
          ...ct,
          ...(typeof rec.name === 'string' && rec.name && rec.name !== PROCUREMENT_PRICE_MASKED_TEXT ? { name: cq2RedactText(rec.name, true) } : {}),
          ...(typeof rec.role === 'string' && rec.role ? { role: cq2RedactText(rec.role, true) } : {}),
          ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
          ...(typeof rec.remark === 'string' && rec.remark ? { remark: cq2RedactText(rec.remark, true) } : {}),
          ...(typeof rec.department === 'string' && rec.department ? { department: cq2RedactText(rec.department, true) } : {}),
          ...(typeof rec.address === 'string' && rec.address ? { address: cq2RedactText(rec.address, true) } : {}),
        };
      });
    }
    if (next.market?.relations?.length) {
      next.market = {
        ...next.market,
        relations: next.market.relations.map(rel => {
          const rec = rel as Record<string, any>;
          return {
            ...rel,
            ...(typeof rec.name === 'string' && rec.name && rec.name !== PROCUREMENT_PRICE_MASKED_TEXT ? { name: cq2RedactText(rec.name, true) } : {}),
            ...(typeof rec.englishName === 'string' && rec.englishName && rec.englishName !== PROCUREMENT_PRICE_MASKED_TEXT ? { englishName: cq2RedactText(rec.englishName, true) } : {}),
            ...(typeof rec.address === 'string' && rec.address && rec.address !== PROCUREMENT_PRICE_MASKED_TEXT ? { address: cq2RedactText(rec.address, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.remark === 'string' && rec.remark ? { remark: cq2RedactText(rec.remark, true) } : {}),
            ...(Array.isArray(rec.aliases) ? { aliases: rec.aliases.map((a: any) => (typeof a === 'string' && a && a !== PROCUREMENT_PRICE_MASKED_TEXT ? cq2RedactText(a, true) : a)) } : {}),
            ...(Array.isArray(rec.contacts) ? {
              contacts: rec.contacts.map((ct: any) => (!ct || typeof ct !== 'object' ? ct : {
                ...ct,
                ...(typeof ct.name === 'string' && ct.name && ct.name !== PROCUREMENT_PRICE_MASKED_TEXT ? { name: cq2RedactText(ct.name, true) } : {}),
                ...(typeof ct.role === 'string' && ct.role ? { role: cq2RedactText(ct.role, true) } : {}),
                ...(typeof ct.note === 'string' && ct.note ? { note: cq2RedactText(ct.note, true) } : {}),
              })),
            } : {}),
          };
        }),
      };
    }
    if (next.market?.suppliers?.length) {
      next.market = {
        ...next.market,
        suppliers: next.market.suppliers.map(sup => {
          const rec = sup as Record<string, any>;
          return {
            ...sup,
            ...(typeof rec.name === 'string' && rec.name && rec.name !== PROCUREMENT_PRICE_MASKED_TEXT ? { name: cq2RedactText(rec.name, true) } : {}),
            ...(typeof rec.address === 'string' && rec.address && rec.address !== PROCUREMENT_PRICE_MASKED_TEXT ? { address: cq2RedactText(rec.address, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.remark === 'string' && rec.remark ? { remark: cq2RedactText(rec.remark, true) } : {}),
            ...(typeof rec.summary === 'string' && rec.summary ? { summary: cq2RedactText(rec.summary, true) } : {}),
            ...(typeof rec.contact === 'string' && rec.contact && rec.contact !== PROCUREMENT_PRICE_MASKED_TEXT ? { contact: cq2RedactText(rec.contact, true) } : {}),
            ...(Array.isArray(rec.contacts) ? {
              contacts: rec.contacts.map((ct: any) => (!ct || typeof ct !== 'object' ? ct : {
                ...ct,
                ...(typeof ct.name === 'string' && ct.name && ct.name !== PROCUREMENT_PRICE_MASKED_TEXT ? { name: cq2RedactText(ct.name, true) } : {}),
                ...(typeof ct.role === 'string' && ct.role ? { role: cq2RedactText(ct.role, true) } : {}),
                ...(typeof ct.note === 'string' && ct.note ? { note: cq2RedactText(ct.note, true) } : {}),
              })),
            } : {}),
            ...(Array.isArray(rec.bankAccounts) ? {
              bankAccounts: rec.bankAccounts.map((acc: any) => (!acc || typeof acc !== 'object' ? acc : {
                ...acc,
                ...(typeof acc.bankName === 'string' && acc.bankName ? { bankName: cq2RedactText(acc.bankName, true) } : {}),
                ...(typeof acc.branch === 'string' && acc.branch ? { branch: cq2RedactText(acc.branch, true) } : {}),
                ...(typeof acc.accountName === 'string' && acc.accountName ? { accountName: cq2RedactText(acc.accountName, true) } : {}),
                ...(typeof acc.note === 'string' && acc.note ? { note: cq2RedactText(acc.note, true) } : {}),
              })),
            } : {}),
          };
        }),
      };
    }
    if (next.reportSchedules?.length) {
      next.reportSchedules = next.reportSchedules.map(rs => {
        const rec = rs as Record<string, any>;
        return {
          ...rs,
          ...(typeof rec.name === 'string' && rec.name ? { name: cq2RedactText(rec.name, true) } : {}),
          ...(typeof rec.title === 'string' && rec.title ? { title: cq2RedactText(rec.title, true) } : {}),
          ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
          ...(typeof rec.subject === 'string' && rec.subject ? { subject: cq2RedactText(rec.subject, true) } : {}),
          ...(typeof rec.description === 'string' && rec.description ? { description: cq2RedactText(rec.description, true) } : {}),
          ...(Array.isArray(rec.recipients) ? { recipients: rec.recipients.map((r: any) => (typeof r === 'string' && r ? cq2RedactText(r, true) : r)) } : {}),
        };
      });
    }
    if (next.exportRebate?.rates?.length) {
      next.exportRebate = {
        ...next.exportRebate,
        rates: next.exportRebate.rates.map(rt => {
          const rec = rt as Record<string, any>;
          return {
            ...rt,
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.name === 'string' && rec.name ? { name: cq2RedactText(rec.name, true) } : {}),
            ...(typeof rec.description === 'string' && rec.description ? { description: cq2RedactText(rec.description, true) } : {}),
            ...(typeof rec.remark === 'string' && rec.remark ? { remark: cq2RedactText(rec.remark, true) } : {}),
            ...(typeof rec.category === 'string' && rec.category ? { category: cq2RedactText(rec.category, true) } : {}),
          };
        }),
      };
    }
    if (next.fulfillment?.warehouses?.length) {
      next.fulfillment = {
        ...next.fulfillment,
        warehouses: next.fulfillment.warehouses.map(wh => {
          const rec = wh as Record<string, any>;
          return {
            ...wh,
            ...(typeof rec.name === 'string' && rec.name && rec.name !== PROCUREMENT_PRICE_MASKED_TEXT ? { name: cq2RedactText(rec.name, true) } : {}),
            ...(typeof rec.address === 'string' && rec.address && rec.address !== PROCUREMENT_PRICE_MASKED_TEXT ? { address: cq2RedactText(rec.address, true) } : {}),
            ...(typeof rec.note === 'string' && rec.note ? { note: cq2RedactText(rec.note, true) } : {}),
            ...(typeof rec.contact === 'string' && rec.contact ? { contact: cq2RedactText(rec.contact, true) } : {}),
            ...(typeof rec.remark === 'string' && rec.remark ? { remark: cq2RedactText(rec.remark, true) } : {}),
          };
        }),
      };
    }
  }
  if (next.tasks?.length || next.platform?.assistantDrafts?.length || next.notifications?.length || next.calendar?.length || next.events?.length) {
    const cq2HideProfit = !hasScope(actor, 'sensitive:profit' as PermissionScope);
    const cq2HideQuoteCost = !canReadQuotationCost(actor);
    const cq2HideFabCost = !canReadFabricCost(actor);
    const cq2HideProcPrice = !canReadProcurementPrice(actor);
    const cq2HideTaxBase = !hasScope(actor, 'sensitive:tax_base' as PermissionScope);
    if (cq2HideCust || cq2HideSup || cq2HideCompanyBank || cq2HideSupplierBank || cq2HideProfit || cq2HideQuoteCost || cq2HideFabCost || cq2HideProcPrice || cq2HideTaxBase) {
      const REBATE_PROSE_HINT_RE = /退税|计税依据|应退税|export\s*rebate|tax\s*rebate/i;
      const isRebateTarget = (target: unknown): boolean => {
        if (!target || typeof target !== 'object') return false;
        const t = target as { view?: unknown; section?: unknown };
        return t.view === 'tax-rebate' || t.section === 'rebate';
      };
      const redactTaskLine = (raw: string, isRebateContext = false): string => {
        let out = cq2RedactText(raw, true);
        if (cq2HideProfit) out = maskInternalSupplyMarkupText(maskQuotationProfitText(out));
        if (cq2HideQuoteCost) out = maskExplicitQuotationCostText(out);
        if (cq2HideFabCost) out = maskExplicitFabricCostText(out);
        if (cq2HideProcPrice) out = maskExplicitProcurementPriceText(out);
        if (cq2HideTaxBase) {
          out = maskExplicitTaxBaseText(out);
          if (isRebateContext || REBATE_PROSE_HINT_RE.test(raw)) out = maskTaxBaseText(out);
        }
        return out;
      };
      if (next.tasks?.length) {
        next.tasks = next.tasks.map(t => {
          const reb = isRebateTarget((t as { target?: unknown }).target);
          const nextTitle = typeof t.title === 'string' && t.title ? redactTaskLine(t.title, reb) : t.title;
          const nextNote = typeof t.note === 'string' && t.note ? redactTaskLine(t.note, reb) : t.note;
          if (nextTitle === t.title && nextNote === t.note) return t;
          return { ...t, title: nextTitle, ...(nextNote !== undefined ? { note: nextNote } : {}) };
        });
      }
      if (next.platform?.assistantDrafts?.length) {
        next.platform = {
          ...next.platform,
          assistantDrafts: next.platform.assistantDrafts.map(d => ({
            ...d,
            ...(typeof d.title === 'string' && d.title ? { title: redactTaskLine(d.title) } : {}),
            ...(typeof d.content === 'string' && d.content ? { content: redactTaskLine(d.content) } : {}),
          })),
        };
      }
      if (next.notifications?.length) {
        next.notifications = next.notifications.map(n => {
          const reb = isRebateTarget((n as { target?: unknown }).target);
          const nextTitle = typeof n.title === 'string' && n.title ? redactTaskLine(n.title, reb) : n.title;
          const nextDetail = typeof n.detail === 'string' && n.detail ? redactTaskLine(n.detail, reb) : n.detail;
          if (nextTitle === n.title && nextDetail === n.detail) return n;
          return { ...n, title: nextTitle, ...(nextDetail !== undefined ? { detail: nextDetail } : {}) };
        });
      }
      if (next.calendar?.length) {
        next.calendar = next.calendar.map(ev => {
          const reb = isRebateTarget((ev as { target?: unknown }).target);
          const nextTitle = typeof ev.title === 'string' && ev.title ? redactTaskLine(ev.title, reb) : ev.title;
          const nextNote = typeof ev.note === 'string' && ev.note ? redactTaskLine(ev.note, reb) : ev.note;
          if (nextTitle === ev.title && nextNote === ev.note) return ev;
          return { ...ev, title: nextTitle, ...(nextNote !== undefined ? { note: nextNote } : {}) };
        });
      }
      if (next.events?.length) {
        next.events = next.events.map(e => {
          if (typeof e.text !== 'string' || !e.text) return e;
          const nextText = redactTaskLine(e.text, e.entityType === 'rebate');
          return nextText === e.text ? e : { ...e, text: nextText };
        });
      }
    }
  }
  return { state: projectManualSampleLinks(next), hidden,...(costVisible?{costMaterialBasis:scope ? null : financialMaterialCostBasis(state),costClaimBasis}:{}) };
}
/** 精确匹配附件 ID，匹配完所需 ID 就停止遍历。 */
function referencedFiles(state: MistState, remaining: Set<string>): Set<string> {
  const found = new Set<string>();
  if (!remaining.size) return found;
  const walk = (value: unknown): boolean => {
    if (typeof value === 'string') {
      if (!remaining.delete(value)) return false;
      found.add(value);
      return remaining.size === 0;
    }
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (walk(value[i])) return true;
      }
      return false;
    }
    const obj = value as Record<string, unknown>;
    for (const k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k) && walk(obj[k])) return true;
    }
    return false;
  };
  const root = state as unknown as Record<string, unknown>;
  for (const key in root) {
    if (key !== 'files' && Object.prototype.hasOwnProperty.call(root, key) && walk(root[key])) break;
  }
  return found;
}
/** 已引用附件须有可见来源；尚未引用的附件只给上传人/公司所有者。 */
function visibleFiles(full: MistState, projected: MistState, actorId: string, ownerId?: string, extra: ReadonlySet<string> = new Set()) {
  const files = full.files || [];
  const visible = referencedFiles(projected, new Set((projected.files || []).map(file => file.id)));
  const owned = (file: MistState['files'][number]) => actorId === ownerId || file.uploadedBy === actorId;
  // Hidden references only need checking for files that could be visible as unattached.
  const candidates = new Set<string>();
  for (const file of files) {
    if (!visible.has(file.id) && !extra.has(file.id) && owned(file)) candidates.add(file.id);
  }
  const referenced = referencedFiles(full, candidates);
  return files.filter(file => visible.has(file.id) || extra.has(file.id) || (owned(file) && !referenced.has(file.id)));
}
export function canReadFile(state: MistState, actor: TokenPayload, fileId: string, empty: () => MistState, ownerId?: string, scope?: MistDataScope, privacy?: FilePrivacyContext, reportWorkspaceId?: string) {
  return projectState(state, actor, empty, ownerId, scope, privacy, reportWorkspaceId).state.files.some(file => file.id === fileId);
}
