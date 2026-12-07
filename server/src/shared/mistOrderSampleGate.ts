/** 订单条目样品门禁配置（单一真源）：驱动生产放行、发货门禁与工厂采购合同要求。 */
export type OrderLineSampleGate = {
  /** 面料条目：是否需要确认先锋样后放行大货（默认 true；false = 免先锋样，如翻单）。 */
  pioneerRequired?: boolean;
  /** 面料条目：是否需要确认匹头样后放行发货（默认 false；true = 发货前须确认匹头样）。 */
  headSampleRequired?: boolean;
  /** 成衣条目：是否需要确认产前样（PP 样）后放行开产（默认 true；false = 免产前样，如翻单）。 */
  ppRequired?: boolean;
  /** 样品要求或豁免说明（如“老客翻单免先锋样，仅交船样”）。 */
  note?: string;
};

export function normalizeOrderLineSampleGate(
  domain: 'garment' | 'fabric',
  raw: unknown,
): OrderLineSampleGate | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 200) : '';
  const out: OrderLineSampleGate = {};
  if (domain === 'fabric') {
    if (input.pioneerRequired === false) out.pioneerRequired = false;
    if (input.headSampleRequired === true) out.headSampleRequired = true;
  } else {
    if (input.ppRequired === false) out.ppRequired = false;
  }
  if (note) out.note = note;
  return Object.keys(out).length ? out : undefined;
}

/** 判定某订单条目对指定样品角色是否启用强门禁（船样始终必交）。 */
export function isOrderLineSampleRoleRequired(
  domain: 'garment' | 'fabric',
  gate: OrderLineSampleGate | undefined,
  role: 'pp' | 'pioneer' | 'head' | 'shipping',
): boolean {
  if (role === 'shipping') return true;
  if (domain === 'fabric') {
    if (role === 'pioneer') return gate?.pioneerRequired !== false;
    if (role === 'head') return gate?.headSampleRequired === true;
    return false;
  }
  if (role === 'pp') return gate?.ppRequired !== false;
  return false;
}

/** 面向订单审批、采购合同及工厂通知单的样品要求标准文案。 */
export function orderLineSampleGateSummary(
  domain: 'garment' | 'fabric',
  gate: OrderLineSampleGate | undefined,
): string {
  const parts: string[] = [];
  if (domain === 'fabric') {
    parts.push(gate?.pioneerRequired === false ? '大货前：免先锋样' : '大货前：需确认先锋样');
    parts.push(gate?.headSampleRequired ? '发货前：需确认匹头样、提交船样' : '发货前：需提交船样');
  } else {
    parts.push(gate?.ppRequired === false ? '开产前：免产前样' : '开产前：需确认产前样');
    parts.push('发货前：需提交船样');
  }
  if (gate?.note?.trim()) parts.push(`说明：${gate.note.trim()}`);
  return parts.join('；');
}

/** 订单详情条目卡片上的紧凑标签（仅标出非默认项，保持界面干净）。 */
export function orderLineSampleGateTags(
  domain: 'garment' | 'fabric',
  gate: OrderLineSampleGate | undefined,
): string[] {
  const tags: string[] = [];
  if (domain === 'fabric') {
    if (gate?.pioneerRequired === false) tags.push('免先锋样');
    if (gate?.headSampleRequired) tags.push('需匹头样');
  } else if (gate?.ppRequired === false) {
    tags.push('免产前样');
  }
  return tags;
}
