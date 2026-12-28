import english from './en-US.json';
import { reviewedEnglish } from './en-US-reviewed';

export type EnglishPattern = {
  expression: RegExp;
  value: string;
  slots: number[];
  anchor?: string;
  literals?: string[];
  prefix?: string;
  suffix?: string;
};
export type EnglishBundle = { catalogue: Record<string, string>; patterns: EnglishPattern[] };

let compiled: EnglishBundle | null = null;

/**
 * Explicit `ui\`...\`` template keys kept in `catalogue` for tagged-template
 * lookups, but excluded from `patterns` so `uiText(...)` never uses them as
 * overly broad fallback regexes that hijack unrelated Chinese copy.
 */
export const TEMPLATE_ONLY_PATTERN_KEYS: ReadonlySet<string> = new Set([
  '请填写{0}',
  '{0}无效',
  '{0}金额',
  '{0}：{1}',
  '{0}权限',
  '已转 {0}',
  '{0} 张',
  '{0} 份',
  '确认{0}',
  '{0} 家',
  '{0} 条',
  '{0} 天',
  '{0} 个',
  '{0} 笔',
  '{0} 项',
  '{0} 人',
  '{0}受阻',
  '每{0}',
  '条目{0}{1}',
  '成本{0}{1}',
  '{0} 单',
  '{0} 年',
  '{0} 秒',
  '{0} 章',
  '{0} 倍',
  '致 {0}',
  '{0}格式不正确',
  // W163 template-hijack guards (kept in catalogue for explicit ui`` calls)
  '{0}邮件',
  '{0}规格',
  '{0}的订单',
  '新建{0}',
  '客户 {0}',
  '适用{0}',
  '选择{0}',
  '{0}不能超过{1}字',
  '{0}成分',
  '订单 {0}{1}',
  '{0} 至 {1}',
  '{0}列表',
  '没有可关联的{0}',
  '{0}为空',
  '{0}倾向',
  '{0}经手人',
  '{0}同步失败',
  '寄出数量{0}',
  '入账本币金额{0}',
  '联系人 {0}',
  '放行 {0}',
  '{0} 张发票',
  '批量导入{0}',
  '还没有{0}',
  '还没有{0}{1}',
  '{0} · 待放行',
  '{0} 报价条目',
  '{0}供应商 {1}',
  '{0}{1} 数量',
  // Additional broad patterns verified as ui``-only in full scan
  '发送{0}',
  '添加{0}',
  '返回{0}',
  '默认{0}',
  '{0}审批人',
  '订单 {0}',
  '来源订单 {0}',
  '{0} 数量',
  // W163 CalendarPage / TeamBoard template keys (avoid new hijack vectors)
  '{0} 项安排',
  '另有 {0} 条。',
  '{0} 督办',
  '本周 · 统计到 {0}',
  '由 {0} 于 {1}',
  '客户 · {0}',
  '供应商 · {0}',
  '报价 · {0}',
  '出运 · {0} · {1}',
  // W165-166 Finance / Claims template keys (avoid new hijack vectors)
  '分配合计不能超过未对应金额 {0}。',
  '{0} 已补登对应到账',
  '{0} 已冲回，原记录保留',
  '另有 {0} 待批',
  '关闭案件 {0}',
  // W169 WCAG Label-in-Name void pattern
  '作废此条 {0}',
  // W172 ReportSchedules validation template
  '邮箱格式无效：{0}',
  // W175 AdminAccounts enable-account template
  '{0} 可以再次登录，岗位与部门保持不变。',
  // Wave 6A anti-hijack guards & ui``-only templates
  '{0}须为非负整数',
  'MOQ（{0}）',
  '报价（每{0}）',
  '{0}%（HS {1}）',
  '仅显示前 {0} 行、{1} 列，完整内容请下载原件。',
  '{0} 公差 —',
  '选择合同 {0}',
  '条目 {0} 品名',
  '条目 {0} 款号 / 品号',
  '条目 {0} 英文品名',
  '条目 {0} 数量',
  '条目 {0} 单价',
  '条目 {0} 条目交期',
  '条目 {0} 条目备注',
  '实收 {0} · 拒收 {1} {2}',
  '帮我核对邮件「{0}」的附件{1}内容。',
  '尺码 {0} 需填写实际检查件数和检查依据',
  '已填写 AQL 抽样或缺陷记录，请补全{0}',
  '确认退回将清除当前 {0} 条草稿装箱',
  '条目已全部排完 · {0} · {1}',
  '已定位条目 · {0} · {1}',
  '关联计划：{0}',
  '颜色 {0}',
  '尺码 {0}',
  '已付预付 {0} {1} 选择让工厂退款，待退回 {2}，到账后由财务登记。',
  '已付预付 {0} {1} 选择让工厂退款，已全部退回。',
  '已付预付 {0} {1} 选择转抵到 {2}，待财务办理。',
  '已付预付 {0} {1} 选择转抵到 {2}，已处理。',
  '已付预付选择转抵到 {0}，待财务办理。',
  '已付预付选择转抵到 {0}，已处理。',
  '{0}：{1}。修订草稿后重新提交。',
  '供应商承诺 {0}；已回交 {1} / {2} {3}。',
  '供应商承诺 {0}；已交付 {1} / {2} {3}。',
  '尚差 {0}',
]);

/** Build and cache the English dictionary + interpolation regex table on first demand. */
export function getEnglishBundle(): EnglishBundle {
  if (compiled) return compiled;
  const catalogue: Record<string, string> = Object.assign(Object.create(null), english, reviewedEnglish);
  const patterns: EnglishPattern[] = Object.entries(catalogue)
    .filter(([key]) => /\{\d+\}/.test(key) && !/\{\d+\}\{\d+\}/.test(key) && !TEMPLATE_ONLY_PATTERN_KEYS.has(key))
    .sort(([a], [b]) => b.replace(/\{\d+\}/g, '').length - a.replace(/\{\d+\}/g, '').length)
    .map(([key, value]) => {
      const slots: number[] = [];
      const literals: string[] = [];
      let anchor = '';
      const parts = key.split(/(\{\d+\})/);
      const prefix = parts[0] && !/^\{\d+\}$/.test(parts[0]) ? parts[0] : '';
      const lastPart = parts[parts.length - 1];
      const suffix = lastPart && !/^\{\d+\}$/.test(lastPart) ? lastPart : '';
      const expression = parts.map(part => {
        if (/^\{\d+\}$/.test(part)) { slots.push(Number(part.slice(1, -1))); return '([\\s\\S]*?)'; }
        if (part.length > 0) {
          literals.push(part);
          if (part.length > anchor.length) anchor = part;
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }).join('');
      return { expression: new RegExp('^' + expression + '$'), value, slots, anchor, literals, prefix, suffix };
    });
  compiled = { catalogue, patterns };
  return compiled;
}
