import type { AgentProposal } from '../../../../server/src/shared/mistAgentProposals';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { ui, uiText, uiUnit } from '../../../../services/interfaceLanguage';
import { orderAmounts } from '../pages/orderAmounts';
import { collectHiddenTextTokens, maskSupplierLocation, replaceHiddenCounterpartyNames } from './riskPrivacy';
import { hiddenSideContactData } from '../pages/ConfirmationEmailPicker';

/** 对提议 summary 行按 trim 后精确去重，保持首次出现顺序并忽略空白行。 */
export function dedupeProposalSummary(summary: readonly string[] | undefined): string[] {
  if (!Array.isArray(summary)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of summary) {
    if (typeof raw !== 'string') continue;
    const text = raw.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}

function formatAmount(value: number): string {
  if (!Number.isFinite(value)) return '';
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded)
    ? rounded.toLocaleString('en-US', { maximumFractionDigits: 0 })
    : rounded.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatQty(value: number): string {
  if (!Number.isFinite(value)) return '';
  const rounded = Math.round(value * 10000) / 10000;
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function num(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

export type ProposalDisplay = {
  title: string;
  subtitleLines: string[];
  summaryLines: string[];
};

const GENERIC_SUMMARY_TITLES = new Set([
  '创建订单',
  '创建订单草稿',
  '保存采购草稿',
  '创建合并采购草稿',
  '保存出运计划',
  '保存供应商档案',
  '新增供应商',
  '保存报价草稿',
  '保存开发草稿',
  '创建开发案',
]);

const PROPOSAL_CATEGORY_LABELS: Record<string, string> = {
  'order.create': '订单草稿',
  'fulfillment.procurement.save': '采购草稿',
  'fulfillment.procurement.saveBatch': '合并采购草稿',
  'market.supplier.save': '供应商档案',
  'fulfillment.shippingPlans.save': '出运计划',
  'market.quotation.save': '报价草稿',
  'development.saveDraft': '开发草稿',
  'development.submit': '创建开发案',
};

export type ProposalGroupSummary = {
  type: string;
  label: string;
  count: number;
};

/** 返回提议所属业务类型的简短中文标签，供批量确认按类型计数展示。 */
export function proposalCategoryLabel(commandType: string): string {
  return uiText(
    Object.prototype.hasOwnProperty.call(PROPOSAL_CATEGORY_LABELS, commandType)
      ? PROPOSAL_CATEGORY_LABELS[commandType]
      : '其他提议',
  );
}

/** 按命令类型汇总提议数量，保持首次出现顺序。 */
export function summarizeProposalGroups(proposals: readonly Pick<AgentProposal, 'command'>[]): ProposalGroupSummary[] {
  const counts = new Map<string, ProposalGroupSummary>();
  for (const proposal of proposals) {
    const type = proposal.command.type;
    const existing = counts.get(type);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(type, { type, label: proposalCategoryLabel(type), count: 1 });
    }
  }
  return [...counts.values()];
}

export type ProposalDisplayVisibility = {
  canReadCustomers?: boolean;
  canReadSuppliers?: boolean;
  canReadProcurementPrice?: boolean;
  canReadEmails?: boolean;
  canReadCost?: boolean;
  canReadFabricCost?: boolean;
  canReadBomCost?: boolean;
  canReadProfit?: boolean;
  canReadCompanyBank?: boolean;
  canReadSupplierBank?: boolean;
};

/** 为提议列表卡片与批量确认二次弹窗生成可区分的业务标题与去重副信息。 */
export function formatProposalDisplay(
  proposal: AgentProposal,
  state?: MistState | null,
  visibility?: ProposalDisplayVisibility,
): ProposalDisplay {
  const canReadCustomers = visibility?.canReadCustomers !== false;
  const canReadSuppliers = visibility?.canReadSuppliers !== false;
  const canReadProcurementPrice = visibility?.canReadProcurementPrice !== false;
  const canReadEmails = visibility?.canReadEmails !== false;
  const canReadCost = visibility?.canReadCost !== false;
  const canReadFabricCost = visibility?.canReadFabricCost ?? canReadCost;
  const canReadBomCost = visibility?.canReadBomCost ?? canReadCost;
  const canReadProfit = visibility?.canReadProfit !== false;
  const canReadCompanyBank = visibility?.canReadCompanyBank !== false;
  const canReadSupplierBank = visibility?.canReadSupplierBank !== false;
  const summaryLines = dedupeProposalSummary(proposal.summary);
  const { type, payload } = proposal.command;
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const maskedLabel = uiText('已隐藏');
  const hiddenLiterals: string[] = collectHiddenTextTokens(
    state,
    { canReadCustomers, canReadSuppliers },
    hiddenSideContactData(state, canReadCustomers, canReadSuppliers).hiddenTerms,
  );
  const trackHidden = (raw: string) => {
    const clean = raw.trim();
    if (clean && !hiddenLiterals.includes(clean)) {
      hiddenLiterals.push(clean);
      hiddenLiterals.sort((a, b) => b.length - a.length);
    }
  };
  const redactLine = (line: string): string => {
    if (!line || !hiddenLiterals.length) return line;
    return replaceHiddenCounterpartyNames(line, hiddenLiterals, maskedLabel);
  };

  let derivedTitle = '';
  let suppressSummarySubtitles = false;

  if (type === 'order.create') {
    const customerId = str(p.customerId);
    const rawCustomerName = customerId ? state?.customers?.find(c => c.id === customerId)?.name || '' : '';
    if (!canReadCustomers && rawCustomerName) trackHidden(rawCustomerName);
    const customerName = canReadCustomers ? rawCustomerName : '';
    const governance = (p.governance && typeof p.governance === 'object' ? p.governance : {}) as Record<string, unknown>;
    const poNumber = str(governance.poNumber) || str(p.poNumber);
    const lines = Array.isArray(p.lines) ? p.lines : [];
    const currency = str(p.currency).toUpperCase();
    const amounts = lines.length
      ? orderAmounts(lines.map(line => {
          const item = (line && typeof line === 'object' ? line : {}) as Record<string, unknown>;
          return { qty: Number(item.qty), price: Number(item.price) };
        }))
      : { total: null };
    const amountText = amounts.total !== null
      ? `${formatAmount(amounts.total)}${currency ? ` ${currency}` : ''}`
      : '';
    const countSuffix = lines.length > 0 ? ui`（${lines.length} 项）` : '';
    const amountAndCount = amountText ? `${amountText}${countSuffix}` : (lines.length > 0 ? ui`${lines.length} 项` : '');
    const internalSupply = governance.internalSupply && typeof governance.internalSupply === 'object' ? governance.internalSupply as Record<string, unknown> : null;
    const hasInternalMarkup = Boolean(internalSupply && (internalSupply.markupPercent !== undefined || governance.kind === 'internal'));
    if (!canReadCustomers || (!canReadProfit && hasInternalMarkup)) suppressSummarySubtitles = true;
    const details = [
      customerName,
      poNumber ? `PO#${redactLine(poNumber)}` : '',
      amountAndCount,
    ].filter(Boolean);
    if (details.length) {
      derivedTitle = [uiText('创建订单草稿'), ...details].join(' · ');
    } else if (!canReadCustomers || (!canReadProfit && hasInternalMarkup)) {
      derivedTitle = uiText('创建订单草稿');
    }
  } else if (type === 'fulfillment.procurement.save') {
    const supplierId = str(p.supplierId);
    const rawSupplier = str(p.supplier) || (supplierId ? state?.market?.suppliers?.find(s => s.id === supplierId)?.name || '' : '');
    if (!canReadSuppliers && rawSupplier) trackHidden(rawSupplier);
    const supplier = canReadSuppliers ? rawSupplier : '';
    const description = redactLine(str(p.description));
    const quantity = num(p.quantity);
    const unit = str(p.unit);
    const price = num(p.price);
    const currency = str(p.currency).toUpperCase();
    const qtyText = quantity !== null && quantity > 0
      ? `${formatQty(quantity)}${unit ? ` ${uiUnit(unit)}` : ''}`
      : '';
    const amountText = canReadProcurementPrice && quantity !== null && quantity > 0 && price !== null && price > 0
      ? `${formatAmount(quantity * price)}${currency ? ` ${currency}` : ''}`
      : '';
    if (!canReadProcurementPrice || !canReadSuppliers) suppressSummarySubtitles = true;
    const details = [supplier, description, qtyText, amountText].filter(Boolean);
    if (details.length) {
      derivedTitle = [uiText('保存采购草稿'), ...details].join(' · ');
    } else if (!canReadSuppliers || !canReadProcurementPrice) {
      derivedTitle = uiText('保存采购草稿');
    }
  } else if (type === 'fulfillment.procurement.saveBatch') {
    const supplierId = str(p.supplierId);
    const rawSupplier = str(p.supplier) || (supplierId ? state?.market?.suppliers?.find(s => s.id === supplierId)?.name || '' : '');
    if (!canReadSuppliers && rawSupplier) trackHidden(rawSupplier);
    const supplier = canReadSuppliers ? rawSupplier : '';
    const items = Array.isArray(p.items) ? p.items : Array.isArray(p.lines) ? p.lines : [];
    const currency = str(p.currency).toUpperCase();
    let total = 0;
    let hasValidAmount = false;
    if (canReadProcurementPrice) {
      for (const raw of items) {
        const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const q = num(item.quantity);
        const pr = num(item.price);
        if (q !== null && q > 0 && pr !== null && pr > 0) {
          total += q * pr;
          hasValidAmount = true;
        }
      }
    }
    if (!canReadProcurementPrice || !canReadSuppliers) suppressSummarySubtitles = true;
    const groupCodeMatch = summaryLines.map(line => line.match(/\bCG-[A-Za-z0-9-]+/)?.[0]).find(Boolean);
    const heading = groupCodeMatch ? `${uiText('创建合并采购草稿')} ${groupCodeMatch}` : uiText('创建合并采购草稿');
    const countText = items.length > 0 ? ui`共 ${items.length} 项` : '';
    const amountText = canReadProcurementPrice && hasValidAmount ? `${formatAmount(total)}${currency ? ` ${currency}` : ''}` : '';
    const details = [supplier, countText, amountText].filter(Boolean);
    if (details.length) {
      derivedTitle = [heading, ...details].join(' · ');
    } else if (!canReadSuppliers || !canReadProcurementPrice) {
      derivedTitle = heading;
    }
  } else if (type === 'fulfillment.shippingPlans.save') {
    const targetDate = str(p.targetDate);
    const mode = p.mode === 'sea' ? uiText('海运') : p.mode === 'air' ? uiText('空运') : '';
    const rawConsignee = str(p.consignee);
    if (!canReadCustomers && rawConsignee) trackHidden(rawConsignee);
    if (!canReadCustomers || !canReadSuppliers) suppressSummarySubtitles = true;
    const consignee = canReadCustomers ? redactLine(rawConsignee) : '';
    const rawPortOfDischarge = str(p.portOfDischarge);
    const portOfDischarge = redactLine(maskSupplierLocation(rawPortOfDischarge, state, canReadSuppliers));
    const lines = Array.isArray(p.lines) ? p.lines : [];
    const countSuffix = lines.length > 0 ? ui`（${lines.length} 项）` : '';
    const details = [consignee, portOfDischarge, mode, targetDate ? `${targetDate}${countSuffix}` : (lines.length > 0 ? ui`${lines.length} 项` : '')].filter(Boolean);
    if (details.length) {
      derivedTitle = [uiText('保存出运计划'), ...details].join(' · ');
    } else if (!canReadCustomers || !canReadSuppliers) {
      derivedTitle = uiText('保存出运计划');
    }
  } else if (type === 'market.supplier.save') {
    const input = (p.input && typeof p.input === 'object' ? p.input : p) as Record<string, unknown>;
    const rawName = str(input.name);
    if (!canReadSuppliers && rawName) trackHidden(rawName);
    const name = canReadSuppliers ? rawName : '';
    const supplierType = str(input.type);
    const country = str(input.country);
    const defaultCurrency = str(input.defaultCurrency).toUpperCase();
    const details = [name, supplierType ? uiText(supplierType) : '', country, defaultCurrency].filter(Boolean);
    if (!canReadSuppliers) {
      suppressSummarySubtitles = true;
      derivedTitle = [uiText('保存供应商档案'), supplierType ? uiText(supplierType) : ''].filter(Boolean).join(' · ');
    } else if (name && details.length) {
      derivedTitle = [uiText('保存供应商档案'), ...details].join(' · ');
    }
  } else if (type === 'market.quotation.save') {
    const input = (p.input && typeof p.input === 'object' ? p.input : p) as Record<string, unknown>;
    const customerId = str(input.customerId);
    const rawCustomerName = customerId ? state?.customers?.find(c => c.id === customerId)?.name || '' : '';
    if (!canReadCustomers && rawCustomerName) trackHidden(rawCustomerName);
    if (!canReadCustomers || !canReadCost || !canReadProfit) suppressSummarySubtitles = true;
    const customerName = canReadCustomers ? rawCustomerName : '';
    const season = redactLine(str(input.season));
    const currency = str(input.currency).toUpperCase();
    const lines = Array.isArray(input.lines) ? input.lines : [];
    const countText = lines.length > 0 ? ui`（${lines.length} 项）` : '';
    const details = [customerName, season, currency ? `${currency}${countText}` : countText.replace(/^（|）$/g, '')].filter(Boolean);
    if (details.length) {
      derivedTitle = [uiText('保存报价草稿'), ...details].join(' · ');
    } else if (!canReadCustomers || !canReadCost || !canReadProfit) {
      derivedTitle = uiText('保存报价草稿');
    }
  } else if (type === 'development.saveDraft' || type === 'development.submit') {
    const values = (p.values && typeof p.values === 'object' ? p.values : p) as Record<string, unknown>;
    const name = str(values.name);
    const style = str(values.style);
    const rawCustomer = str(values.customer);
    const resolvedCustomerName = rawCustomer
      ? (state?.customers?.find(c => c.id === rawCustomer)?.name || rawCustomer)
      : '';
    if (!canReadCustomers) {
      if (rawCustomer) trackHidden(rawCustomer);
      if (resolvedCustomerName) trackHidden(resolvedCustomerName);
    }
    if (!canReadSuppliers) {
      const trackSupRef = (raw: string) => {
        if (!raw) return;
        trackHidden(raw);
        const found = state?.market?.suppliers?.find(s => s.id === raw)?.name;
        if (found) trackHidden(found);
      };
      trackSupRef(str(values.factory));
      if (Array.isArray(values.factories)) {
        for (const f of values.factories) {
          if (typeof f === 'string') trackSupRef(f);
          else if (f && typeof f === 'object') {
            trackSupRef(str((f as Record<string, unknown>).id));
            trackSupRef(str((f as Record<string, unknown>).name));
            trackSupRef(str((f as Record<string, unknown>).factory));
          }
        }
      }
      if (Array.isArray(values.stages)) {
        for (const st of values.stages) {
          if (st && typeof st === 'object') {
            trackSupRef(str((st as Record<string, unknown>).factoryId));
            trackSupRef(str((st as Record<string, unknown>).factory));
          }
        }
      }
    }
    if (!canReadCustomers || !canReadSuppliers) suppressSummarySubtitles = true;
    const customer = canReadCustomers ? redactLine(resolvedCustomerName) : '';
    const season = redactLine(str(values.season));
    const details = [redactLine(name), redactLine(style), customer, season].filter(Boolean);
    const devHeading = uiText(type === 'development.submit' ? '创建开发案' : '保存开发草稿');
    if (details.length) {
      derivedTitle = [devHeading, ...details].join(' · ');
    } else if (!canReadCustomers || !canReadSuppliers) {
      derivedTitle = devHeading;
    }
  } else if (type.startsWith('finance.account.') && !canReadCompanyBank) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('维护公司银行账户');
  } else if (type === 'settings.update' && !canReadCompanyBank && p.companyProfile && typeof p.companyProfile === 'object' && ['bankName', 'bankAccount', 'swift', 'bankAddress'].some(k => (p.companyProfile as Record<string, unknown>)[k] !== undefined)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('维护公司银行账户');
  } else if (type.startsWith('market.supplier.bank.') && (!canReadSuppliers || !canReadSupplierBank)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('维护供应商银行账户');
  } else if ((type.startsWith('customer.') || type.startsWith('market.customer.') || type.startsWith('crm.')) && !canReadCustomers) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('维护客户档案');
  } else if (type.startsWith('order.') && (!canReadCustomers || (!canReadProfit && type === 'order.governance.saveDraft'))) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理订单业务');
  } else if (type.startsWith('market.marginFloor.') && (!canReadProfit || !canReadFabricCost)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('维护报价底线');
  } else if (type.startsWith('market.quotation.') && (!canReadCustomers || !canReadCost || !canReadProfit)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理报价业务');
  } else if ((type.startsWith('platform.bom.') || type.startsWith('bom.')) && (!canReadBomCost || !canReadProfit)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理成本与核价业务');
  } else if ((type.startsWith('pricing.') || type === 'fabric.cost.save' || type.startsWith('platform.pricing.') || type.startsWith('platform.pricingParams.') || type.startsWith('platform.fabricCost.')) && (!canReadFabricCost || !canReadProfit)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理成本与核价业务');
  } else if ((type.startsWith('market.lead.') || type.startsWith('market.lookbook.')) && !canReadCustomers) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理营销业务');
  } else if (type.startsWith('development.') && (!canReadCustomers || !canReadSuppliers)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理开发业务');
  } else if (type.startsWith('fulfillment.shipments.') && (!canReadCustomers || !canReadSuppliers)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理出运业务');
  } else if ((type.startsWith('fulfillment.qc.') || type.startsWith('production.')) && (!canReadSuppliers || !canReadCustomers)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText(type.startsWith('production.') ? '办理生产业务' : '办理质检业务');
  } else if (type.startsWith('sample.request.') && !canReadCustomers) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理索样申请');
  } else if ((type.startsWith('market.supplier.') || type.startsWith('supplier.')) && !canReadSuppliers) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('维护供应商档案');
  } else if (type.startsWith('market.product.') && (!canReadCost || !canReadSuppliers || !canReadCustomers)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('维护产品档案');
  } else if (type.startsWith('rfq.') && (!canReadSuppliers || !canReadProcurementPrice)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理采购询价');
  } else if (type.startsWith('payable.') && (!canReadSuppliers || !canReadProcurementPrice || !canReadSupplierBank)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理供应商应付');
  } else if (type.startsWith('fulfillment.procurement.') && (!canReadSuppliers || !canReadProcurementPrice || !canReadCustomers)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理采购业务');
  } else if ((type.startsWith('finance.') || type.startsWith('invoice.')) && (!canReadCustomers || !canReadSuppliers)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理财务业务');
  } else if (type.startsWith('email.') && (!canReadEmails || !canReadCustomers || !canReadSuppliers)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('办理邮件业务');
  } else if (type.startsWith('market.relation.') && (!canReadCustomers || !canReadSuppliers)) {
    suppressSummarySubtitles = true;
    derivedTitle = uiText('维护往来关系档案');
  }

  const sanitizedSummaryLines = summaryLines.map(redactLine);
  const fallbackTitle = redactLine(sanitizedSummaryLines[0] ?? proposal.command.type);
  const title = derivedTitle ? redactLine(derivedTitle) : fallbackTitle;
  const redundantPattern = /^(创建订单|创建合并采购草稿|保存采购草稿|保存出运计划|保存供应商|保存报价草稿|保存开发草稿|创建开发案)/;
  const subtitleSource = suppressSummarySubtitles
    ? []
    : derivedTitle
      ? sanitizedSummaryLines.filter(line => line !== title && !GENERIC_SUMMARY_TITLES.has(line) && !redundantPattern.test(line))
      : sanitizedSummaryLines.slice(1);
  const subtitleLines = subtitleSource.filter(line => line !== title).slice(0, 2);

  return { title, subtitleLines, summaryLines: suppressSummarySubtitles ? [] : sanitizedSummaryLines };
}
