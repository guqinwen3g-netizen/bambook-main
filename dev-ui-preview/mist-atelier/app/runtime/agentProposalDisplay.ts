import type { AgentProposal } from '../../../../server/src/shared/mistAgentProposals';
import type { MistState } from '../../../../server/src/shared/mistWorkspace';
import { ui, uiText, uiUnit } from '../../../../services/interfaceLanguage';
import { orderAmounts } from '../pages/orderAmounts';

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
]);

const PROPOSAL_CATEGORY_LABELS: Record<string, string> = {
  'order.create': '订单草稿',
  'fulfillment.procurement.save': '采购草稿',
  'fulfillment.procurement.saveBatch': '合并采购草稿',
  'market.supplier.save': '供应商档案',
  'fulfillment.shippingPlans.save': '出运计划',
  'market.quotation.save': '报价草稿',
  'development.saveDraft': '开发草稿',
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

/** 为提议列表卡片与批量确认二次弹窗生成可区分的业务标题与去重副信息。 */
export function formatProposalDisplay(proposal: AgentProposal, state?: MistState | null): ProposalDisplay {
  const summaryLines = dedupeProposalSummary(proposal.summary);
  const fallbackTitle = summaryLines[0] ?? proposal.command.type;
  const { type, payload } = proposal.command;
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;

  let derivedTitle = '';

  if (type === 'order.create') {
    const customerId = str(p.customerId);
    const customerName = customerId ? state?.customers?.find(c => c.id === customerId)?.name || '' : '';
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
    const details = [
      customerName,
      poNumber ? `PO#${poNumber}` : '',
      amountAndCount,
    ].filter(Boolean);
    if (details.length) {
      derivedTitle = [uiText('创建订单草稿'), ...details].join(' · ');
    }
  } else if (type === 'fulfillment.procurement.save') {
    const supplierId = str(p.supplierId);
    const supplier = str(p.supplier) || (supplierId ? state?.market?.suppliers?.find(s => s.id === supplierId)?.name || '' : '');
    const description = str(p.description);
    const quantity = num(p.quantity);
    const unit = str(p.unit);
    const price = num(p.price);
    const currency = str(p.currency).toUpperCase();
    const qtyText = quantity !== null && quantity > 0
      ? `${formatQty(quantity)}${unit ? ` ${uiUnit(unit)}` : ''}`
      : '';
    const amountText = quantity !== null && quantity > 0 && price !== null && price > 0
      ? `${formatAmount(quantity * price)}${currency ? ` ${currency}` : ''}`
      : '';
    const details = [supplier, description, qtyText, amountText].filter(Boolean);
    if (details.length) {
      derivedTitle = [uiText('保存采购草稿'), ...details].join(' · ');
    }
  } else if (type === 'fulfillment.procurement.saveBatch') {
    const supplierId = str(p.supplierId);
    const supplier = str(p.supplier) || (supplierId ? state?.market?.suppliers?.find(s => s.id === supplierId)?.name || '' : '');
    const items = Array.isArray(p.items) ? p.items : Array.isArray(p.lines) ? p.lines : [];
    const currency = str(p.currency).toUpperCase();
    let total = 0;
    let hasValidAmount = false;
    for (const raw of items) {
      const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const q = num(item.quantity);
      const pr = num(item.price);
      if (q !== null && q > 0 && pr !== null && pr > 0) {
        total += q * pr;
        hasValidAmount = true;
      }
    }
    const groupCodeMatch = summaryLines.map(line => line.match(/\bCG-[A-Za-z0-9-]+/)?.[0]).find(Boolean);
    const heading = groupCodeMatch ? `${uiText('创建合并采购草稿')} ${groupCodeMatch}` : uiText('创建合并采购草稿');
    const countText = items.length > 0 ? ui`共 ${items.length} 项` : '';
    const amountText = hasValidAmount ? `${formatAmount(total)}${currency ? ` ${currency}` : ''}` : '';
    const details = [supplier, countText, amountText].filter(Boolean);
    if (details.length) {
      derivedTitle = [heading, ...details].join(' · ');
    }
  } else if (type === 'fulfillment.shippingPlans.save') {
    const targetDate = str(p.targetDate);
    const mode = p.mode === 'sea' ? uiText('海运') : p.mode === 'air' ? uiText('空运') : '';
    const consignee = str(p.consignee);
    const portOfDischarge = str(p.portOfDischarge);
    const lines = Array.isArray(p.lines) ? p.lines : [];
    const countSuffix = lines.length > 0 ? ui`（${lines.length} 项）` : '';
    const details = [consignee, portOfDischarge, mode, targetDate ? `${targetDate}${countSuffix}` : (lines.length > 0 ? ui`${lines.length} 项` : '')].filter(Boolean);
    if (details.length) {
      derivedTitle = [uiText('保存出运计划'), ...details].join(' · ');
    }
  } else if (type === 'market.supplier.save') {
    const input = (p.input && typeof p.input === 'object' ? p.input : p) as Record<string, unknown>;
    const name = str(input.name);
    const supplierType = str(input.type);
    const country = str(input.country);
    const defaultCurrency = str(input.defaultCurrency).toUpperCase();
    const details = [name, supplierType ? uiText(supplierType) : '', country, defaultCurrency].filter(Boolean);
    if (name && details.length) {
      derivedTitle = [uiText('保存供应商档案'), ...details].join(' · ');
    }
  } else if (type === 'market.quotation.save') {
    const input = (p.input && typeof p.input === 'object' ? p.input : p) as Record<string, unknown>;
    const customerId = str(input.customerId);
    const customerName = customerId ? state?.customers?.find(c => c.id === customerId)?.name || '' : '';
    const season = str(input.season);
    const currency = str(input.currency).toUpperCase();
    const lines = Array.isArray(input.lines) ? input.lines : [];
    const countText = lines.length > 0 ? ui`（${lines.length} 项）` : '';
    const details = [customerName, season, currency ? `${currency}${countText}` : countText.replace(/^（|）$/g, '')].filter(Boolean);
    if (details.length) {
      derivedTitle = [uiText('保存报价草稿'), ...details].join(' · ');
    }
  } else if (type === 'development.saveDraft') {
    const values = (p.values && typeof p.values === 'object' ? p.values : p) as Record<string, unknown>;
    const name = str(values.name);
    const style = str(values.style);
    const customer = str(values.customer);
    const season = str(values.season);
    const details = [name, style, customer, season].filter(Boolean);
    if (details.length) {
      derivedTitle = [uiText('保存开发草稿'), ...details].join(' · ');
    }
  }

  const title = derivedTitle || fallbackTitle;
  const redundantPattern = /^(创建订单|创建合并采购草稿|保存采购草稿|保存出运计划|保存供应商|保存报价草稿|保存开发草稿)/;
  const subtitleSource = derivedTitle
    ? summaryLines.filter(line => line !== title && !GENERIC_SUMMARY_TITLES.has(line) && !redundantPattern.test(line))
    : summaryLines.slice(1);
  const subtitleLines = subtitleSource.filter(line => line !== title).slice(0, 2);

  return { title, subtitleLines, summaryLines };
}
