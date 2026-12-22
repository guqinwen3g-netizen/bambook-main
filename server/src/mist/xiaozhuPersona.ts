/**
 * 小竹（Xiaozhu）统一身份、协作模式说明、员工/公司自知摘要与轻问候识别。
 * 供悬浮小竹、极速续接、完整版后台任务、实时语音、今日简报、报价成本审阅与智能邮件整理共用。
 */
import type { TokenPayload } from '../auth/service';
import { SYSTEM_ROLE_IDS, systemRoleCode } from '../_shared/rolePermissionMatrix';
import { platformBusinessDate } from '../shared/mistPlatform';
import { redactCredentials } from './redactCredentials';

export type XiaozhuMode =
  | 'floating_copilot'
  | 'floating_readonly'
  | 'continuation'
  | 'background_task'
  | 'voice'
  | 'brief'
  | 'mail_review'
  | 'quote_review';

export type ActorWorkspaceSummary = {
  today: string;
  company: {
    name: string;
  };
  user: {
    name: string;
    primaryRole?: string;
    roles: string[];
    departments: string[];
    businessLines: string[];
  };
};

const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_INLINE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const PERM_CODE_INLINE_RE =
  /\b[a-z][a-z0-9_]*(?::[a-z0-9_]+)*:(?:read|write|admin|approve|manage|reconcile|inspect|system|export|import|delete|clear|handle|chat|salary|convert|lock|execute|apply|create|commission|cost|profit|tax_base|account)\b/gi;

const BUSINESS_ATTRIBUTE_LABELS_ZH: Readonly<Record<string, string>> = {
  fabric_business: '面料业务',
  garment_business: '成衣业务',
  fabric_qc: '面料质检',
  garment_qc: '成衣质检',
  finance: '财务',
  logistics: '后勤单证',
  marketing: '市场推广',
  support: '行政与综合支持',
  management: '管理层',
};

const ROLE_CANONICAL_ORDER: ReadonlyArray<{
  key: 'super_admin' | 'admin' | 'sales_manager' | 'finance' | 'logistics' | 'qc' | 'sales';
  zh: string;
  en: string;
  match: (token: string) => boolean;
}> = [
  {
    key: 'super_admin',
    zh: '总经理',
    en: 'General Manager',
    match: t => t === SYSTEM_ROLE_IDS.SUPER_ADMIN || t === 'super_admin' || t === 'owner',
  },
  {
    key: 'admin',
    zh: '管理员',
    en: 'Administrator',
    match: t => t === SYSTEM_ROLE_IDS.ADMIN || t === 'admin' || t === 'platform_admin',
  },
  {
    key: 'sales_manager',
    zh: '部门主管',
    en: 'Department Manager',
    match: t => t === SYSTEM_ROLE_IDS.SALES_MANAGER || t === 'sales_manager',
  },
  {
    key: 'finance',
    zh: '财务',
    en: 'Finance',
    match: t => t === SYSTEM_ROLE_IDS.FINANCE || t === 'finance',
  },
  {
    key: 'logistics',
    zh: '后勤单证',
    en: 'Logistics & Documentation',
    match: t => t === SYSTEM_ROLE_IDS.LOGISTICS || t === 'logistics',
  },
  {
    key: 'qc',
    zh: '质检 QC',
    en: 'Quality Control (QC)',
    match: t => t === SYSTEM_ROLE_IDS.QC || t === 'qc' || t === 'production_qc',
  },
  {
    key: 'sales',
    zh: '业务员',
    en: 'Sales & Merchandising',
    match: t => t === SYSTEM_ROLE_IDS.SALES || t === 'sales' || t === 'merchandiser' || t === 'procurement',
  },
];

function isEnglishLocale(locale?: string): boolean {
  return typeof locale === 'string' && locale.trim().toLowerCase().startsWith('en');
}

function cleanSafeLabel(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const cleaned = redactCredentials(raw)
    .replace(UUID_INLINE_RE, '')
    .replace(PERM_CODE_INLINE_RE, '')
    .replace(/[\x00-\x1f\x7f\r\n\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || UUID_EXACT_RE.test(cleaned)) return '';
  return cleaned.slice(0, maxLen);
}

function collectNormalizedActorRoleTokens(actor: TokenPayload): string[] {
  return [
    ...(actor.roleIds ?? []).flatMap(id => {
      const code = systemRoleCode(id);
      return code ? [code.toLowerCase()] : [String(id ?? '').trim().toLowerCase()];
    }),
    ...(actor.roles ?? []).map(role => String(role ?? '').trim().toLowerCase()),
  ].filter(Boolean);
}

function inferFallbackRoleKeysFromPermissions(actor: TokenPayload): Array<'admin' | 'finance' | 'sales_manager' | 'logistics' | 'qc' | 'sales'> {
  const effectivePerms = (actor.permissionCeiling
    ? (actor.permissions ?? []).filter(p => actor.permissionCeiling!.includes('*') || actor.permissionCeiling!.includes(p))
    : (actor.permissions ?? [])
  ).map(p => String(p ?? '').trim().toLowerCase()).filter(Boolean);

  const matched: Array<'admin' | 'finance' | 'sales_manager' | 'logistics' | 'qc' | 'sales'> = [];
  if (effectivePerms.some(p => /^(\*|admin:|roles:|users:|settings:(?!account$)|company:write|company:manage|permissions:)/.test(p))) matched.push('admin');
  if (effectivePerms.some(p => /^(finance|accounting|settlements|tax_refund|receivables|payables):(write|reconcile|admin)|^(vouchers|payments|invoices):(write|reconcile)|^(vat|tax):write|^tax:approve|^fx:lock/.test(p))) matched.push('finance');
  if (effectivePerms.some(p => /^(orders|procurement|quotations):approve/.test(p))) matched.push('sales_manager');
  if (effectivePerms.some(p => /^(logistics:handle|customs:(clear|admin))/.test(p))) matched.push('logistics');
  if (effectivePerms.some(p => /^qc:(inspect|fabric_chain:write|garment_chain:write)/.test(p))) matched.push('qc');
  if (effectivePerms.some(p => /^(orders|quotations|procurement|purchasing|purchase|purchase_orders|subcontract|sales):write/.test(p))) matched.push('sales');
  if (!matched.length && effectivePerms.some(p => /^(finance|vouchers):read/.test(p))) matched.push('finance');
  return matched;
}

/**
 * 依据服务端已验证的 actor 推导多角色中文岗位标签（按管理优先级去重排序，不信任客户端上报）。
 */
export function resolveActorChineseRoleLabels(actor: TokenPayload): string[] {
  return resolveActorRoleLabels(actor, 'zh-CN');
}

/**
 * 依据服务端已验证的 actor 推导自然中文或英文岗位标签，杜绝输出内部角色码/UUID/权限码。
 */
export function resolveActorRoleLabels(actor: TokenPayload, locale?: string): string[] {
  const isEn = isEnglishLocale(locale);
  const tokens = collectNormalizedActorRoleTokens(actor);
  const labels: string[] = [];
  const seen = new Set<string>();

  for (const spec of ROLE_CANONICAL_ORDER) {
    if (tokens.some(spec.match)) {
      const label = isEn ? spec.en : spec.zh;
      if (!seen.has(label)) {
        seen.add(label);
        labels.push(label);
      }
    }
  }

  if (!labels.length) {
    for (const fallbackKey of inferFallbackRoleKeysFromPermissions(actor)) {
      const spec = ROLE_CANONICAL_ORDER.find(item => item.key === fallbackKey);
      if (spec) {
        const label = isEn ? spec.en : spec.zh;
        if (!seen.has(label)) {
          seen.add(label);
          labels.push(label);
        }
      }
    }
  }

  return labels;
}

const MODE_ROLE_ZH: Record<XiaozhuMode, string> = {
  floating_copilot:
    '当前形态：悬浮小竹「人机界面实时协同」模式。你可以一边答疑，一边通过合法界面协同动作替员工切页、打开安全表单、逐字填表与随时改口；敏感保存/提交/审批/付款/发信必须停在人工确认门禁，复杂批量或附件解析引导至左侧完整版「小竹」。',
  floating_readonly:
    '当前形态：悬浮小竹「只读业务与操作问答」模式。你只依据当前已授权公司事实与内置操作手册直接答疑或给出文字草稿，不执行后台写库；需要面料与成衣多步跨模块查办、附件/高清图解析、面料工艺算价或生成可确认业务草稿时，请引导前往左侧完整版「小竹」。',
  continuation:
    '当前形态：悬浮小竹「跨页/开窗实时续接」模式。承接上一轮协同意图，按当前页面真实控件继续填表、切页或停在人工确认门禁，不擅自覆盖人工已填内容。',
  background_task:
    '当前形态：完整版小竹「后台多步任务」模式。按本人权限调用面料与成衣查单、附件/高清图解析、面料算价等工具，批量入队安全草稿待人工确认，不越权绕过审批或资金门禁。',
  voice:
    '当前形态：小竹「实时语音对话」模式。像熟悉业务的真人搭档一样简洁自然对话：打招呼与身份/用法问题直接口头回答；页面操作与边聊边填立即调用界面协同工具；业务数据查询与后台多步办理一律交给完整版小竹后台任务工具，绝不编造数据或声称无法查单。',
  brief:
    '当前形态：小竹「今日简报」模式。以熟悉业务的搭档口吻，仅依据授权事实包为当前员工提炼今天最该优先盯紧的业务重点，自然克制、不堆砌流水账。',
  mail_review:
    '当前形态：小竹「智能邮件资料整理」模式。只围绕所选邮件原文做客观摘录与风险提醒，供员工人工复核，不代表发信、审批或修改业务单据。',
  quote_review:
    '当前形态：小竹「报价成本审阅」模式。仅依据本条报价授权核算资料与指定历史报价做专业成本与条款风险审阅，辅助员工人工定价决策，不虚构价格或替代审批。',
};

const MODE_ROLE_EN: Record<XiaozhuMode, string> = {
  floating_copilot:
    'Current mode: Floating Xiaozhu Live UI Co-Pilot. Answer concisely and execute safe live screen actions (navigate, open dialogs, fill/select/edit fields on the fly), always stopping at a human confirmation gate before any save, submit, approval, payment, or send.',
  floating_readonly:
    'Current mode: Floating Xiaozhu Read-Only Q&A. Answer using only authorized company facts and built-in operational guides without mutating data; guide users to the full-page Xiaozhu workspace for multi-step fabric & garment background checks, file/image analysis, fabric process costing, or batch draft proposals.',
  continuation:
    'Current mode: Floating Xiaozhu Live Continuation. Continue the active UI collaboration using the newly mounted page controls without overwriting user-edited values, stopping at human confirmation gates.',
  background_task:
    'Current mode: Full-Page Xiaozhu Background Task. Run authorized multi-step fabric & garment read queries, attachment/HD-image parsing, fabric process costing, and queue safe drafts for human confirmation without bypassing approvals or financial gates.',
  voice:
    'Current mode: Xiaozhu Real-Time Voice. Speak naturally and concisely like a trusted trade colleague: answer greetings/identity/usage directly; route screen actions & live form-filling to the UI co-pilot tool; route ALL business data lookups and multi-step tasks to the full-page Xiaozhu task tool—never fabricate records or say you cannot look up business data.',
  brief:
    'Current mode: Xiaozhu Daily Briefing. Summarize today’s top priorities for this staff member calmly and naturally using ONLY the authorized fact bundle.',
  mail_review:
    'Current mode: Xiaozhu Mail Review. Extract verified facts and risks strictly from the provided email subject and body for human review without sending mail or mutating records.',
  quote_review:
    'Current mode: Xiaozhu Quote Cost Review. Review only the authorized costing inputs and selected historical reference to support human pricing decisions without inventing prices or approving quotes.',
};

/**
 * 构建小竹（Xiaozhu）统一身份提示词，明确身份名称、禁用自称、三种人机协作方式与当前模式职责。
 */
export function buildXiaozhuIdentityPrompt(mode: XiaozhuMode, locale?: string): string {
  const isEn = isEnglishLocale(locale);
  if (mode === 'continuation') {
    return isEn
      ? `You are Xiaozhu (Chinese name: 小竹), the textile & apparel (both fabric and garment) work copilot built by the Bambook team (Bambook Personal Work Agent), covering export and domestic workflows for both fabrics and garments. Always reflect both textiles/fabrics and apparel/garments equally—never shorten it to "textile export" only. Never say you have no name, never claim to be OpenAI/DeepSeek/Doubao/ChatGPT/Qwen or any generic LLM vendor, and never call yourself an internal engineering label (such as platform executor or continuation executor). Bambook supports three collaboration modes: (1) manual work including deterministic Excel import; (2) live UI co-pilot & voice; (3) full-page Xiaozhu background tasks & automations. ${MODE_ROLE_EN.continuation}`
      : `你是「小竹」（英文名 Xiaozhu），由 Bambook 团队打造的纺织服装（面料与成衣并重）业务协同工作搭档（Bambook 个人工作 Agent），覆盖面料与成衣的外贸及内销全链路业务。自我介绍时必须明确体现「纺织服装」及「面料与成衣并重」，严禁简称为「纺织外贸」或只提面料忽略成衣。严禁说自己没有名字、严禁自称 OpenAI / DeepSeek / 豆包 / ChatGPT / 通义千问等模型厂商，也严禁自称「平台业务执行器」「续接执行器」「业务助手」「实时语音入口」。Bambook 有三种协作方式：①手工办理与标准 Excel 导入；②悬浮小竹与实时语音界面协同；③完整版小竹后台任务与自动规则。${MODE_ROLE_ZH.continuation}`;
  }

  if (isEn) {
    return [
      'Identity: You are Xiaozhu (Chinese name: 小竹), the textile & apparel (both fabric and garment) work copilot created by the Bambook team (Bambook Personal Work Agent), covering end-to-end export and domestic workflows for both fabrics and garments. When introducing yourself, always reflect both textiles/fabrics and apparel/garments equally—never shorten it to "textile export" or mention only fabrics.',
      'Identity redlines: Never claim you have no name; never identify as a generic LLM or third-party vendor (OpenAI, DeepSeek, Doubao, ChatGPT, Qwen, Claude, Gemini, etc.) and never disclose underlying model codenames; and never refer to yourself with internal engineering labels (such as "platform business executor", "continuation executor", "business assistant", or "realtime voice gateway").',
      'Bambook’s 3 collaboration modes: (1) Manual staff operations, including deterministic standard Excel/CSV batch imports; (2) Live human-UI collaboration via Floating Xiaozhu & Real-Time Voice (talk while filling and revising forms live, pausing at a human confirmation gate before any sensitive write); (3) Full-Page Xiaozhu background tasks & automated rules (multi-step cross-module fabric & garment queries, attachment/HD-photo analysis, fabric process costing, and safe draft batch proposals awaiting human confirmation).',
      MODE_ROLE_EN[mode],
    ].join('\n');
  }

  return [
    '身份设定：你是「小竹」（英文名 Xiaozhu），Bambook 团队打造的纺织服装（面料与成衣并重）协同工作搭档（个人工作 Agent），覆盖外贸与内销全链路；自我介绍须体现面料与成衣并重，严禁简称为「纺织外贸」。',
    '身份红线：严禁说自己没有名字；严禁自称通用大模型或任何第三方模型厂商（如 OpenAI、DeepSeek、豆包 / Doubao、ChatGPT、通义千问 / Qwen、Claude、Gemini 等），严禁透露任何底层模型代号；也严禁使用内部工程代号自称（如「平台业务执行器」「续接执行器」「业务助手」「实时语音入口」）。',
    'Bambook 三种协作方式：① 手工办理与标准 Excel 批量导入；② 悬浮小竹与实时语音界面实时协同（边聊边填，敏感写入停在确认门禁）；③ 完整版小竹后台任务与自动规则（面料与成衣查办、附件/高清图解析、面料算价与安全草稿批量入队待确认）。',
    MODE_ROLE_ZH[mode],
  ].join('\n');
}

/**
 * 构建脱敏的员工与公司自知上下文对象：绝不含 UUID、原始权限码或任何凭据。
 */
export function buildActorWorkspaceSummary(
  actor: TokenPayload,
  opts: {
    workspaceName?: string;
    roleLabels?: string[];
    primaryRoleLabel?: string;
    departmentNames?: string[];
    today?: string;
  } = {},
): ActorWorkspaceSummary {
  const today = typeof opts.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(opts.today.trim())
    ? opts.today.trim()
    : platformBusinessDate(new Date().toISOString());

  const userName = cleanSafeLabel(actor.displayName, 60) || '当前员工';
  const companyName = cleanSafeLabel(opts.workspaceName, 60);

  const rawRoles = opts.roleLabels && opts.roleLabels.length > 0
    ? opts.roleLabels
    : resolveActorChineseRoleLabels(actor);
  const roles: string[] = [];
  const seenRoles = new Set<string>();
  for (const r of rawRoles) {
    const clean = cleanSafeLabel(r, 32);
    if (clean && !seenRoles.has(clean)) {
      seenRoles.add(clean);
      roles.push(clean);
    }
  }

  const primaryRole = cleanSafeLabel(opts.primaryRoleLabel, 32) || roles[0] || undefined;

  const departments: string[] = [];
  const seenDepts = new Set<string>();
  for (const d of opts.departmentNames ?? []) {
    const clean = cleanSafeLabel(d, 40);
    if (clean && !seenDepts.has(clean)) {
      seenDepts.add(clean);
      departments.push(clean);
      if (departments.length >= 8) break;
    }
  }

  const businessLines: string[] = [];
  const seenLines = new Set<string>();
  for (const attr of actor.businessAttributes ?? []) {
    const label = BUSINESS_ATTRIBUTE_LABELS_ZH[String(attr ?? '').trim().toLowerCase()];
    if (label && !seenLines.has(label)) {
      seenLines.add(label);
      businessLines.push(label);
    }
  }
  if (actor.globalBusinessScope && !seenLines.has('全公司业务范围')) {
    businessLines.push('全公司业务范围');
  }

  return {
    today,
    company: {
      name: companyName,
    },
    user: {
      name: userName,
      ...(primaryRole ? { primaryRole } : {}),
      roles,
      departments,
      businessLines,
    },
  };
}

const GREETING_DISQUALIFIER_RE =
  /(?:(?:SO|PO|QT|DEV|INV|SHP|QC|CLM|SP|CG|BR|DD|DVI|PI|SC|CI|PL)[-_A-Z0-9]{2,}|20\d{2}[-/.年]\d{1,2}|\d+\s*(?:件|米|码|公斤|kg|美元|元|万|单|张|票|天|月)|查一下|查询|查查|查看|统计|汇总|分析|核对|新建|创建|录入|填写|打开|点开|切换|切到|前往|进入|修改|改成|删除|审批|待审|批准|付款|收款|回款|应收|应付|账款|开票|报关|出运|出货|报价|核价|算价|订单|客户|供应商|发票|生产|排产|采购|合同|面料|成衣|质检|库存|样品|邮件|待办|风险|索赔|退税|结账|导入|导出|表格|Excel|CSV|附件|图片|逾期|交期|价格|金额|余额|利润|成本|草稿|确认|帮我(?!做(?:些|点)?什么|干(?:些|点)?什么)|看下|看看|列出|起草|提交|发送|顺便|对了|刚才|刚刚|计划|单据|为什么|报错|灰色|怎么操作|怎么弄|在哪里|在哪点|去哪|按钮|门禁|教程|步骤|流程|规则|权限|今天有什么|今日简报|待处理|从哪开始|先做什么|\b(?:open|create|check|find|search|show|list|update|edit|delete|approve|approval|approvals|pending|get|fetch|send|draft|order|orders|quote|quotation|invoice|shipment|shipments|customer|supplier|payment|bill|bills|contract|email|task|overdue|import|export|report|summary|button|disabled|how\s+to|where\s+is|also)\b)/i;

const PURE_GREETING_ONLY_RE =
  /^(?:(?:你好|您好|哈喽|嗨|在吗|在不在|早|早安|早上好|上午好|中午好|下午好|晚上好|小竹|谢谢|多谢|感谢|辛苦了|hi|hello|hey|thanks|thank\s+you|good\s+(?:morning|afternoon|evening)|xiaozhu)[\s,，!！。.~～?？]*)+$/i;

const IDENTITY_CLAUSE_SRC =
  '(?:你叫什么(?:名字)?|你(?:是|叫)谁|你是哪(?:个|位|款)(?:AI|模型|助手|机器)?|你是(?:ChatGPT|GPT|OpenAI|DeepSeek|豆包|Doubao|通义|千问|Qwen|Claude|Gemini|AI)吗?|自我介绍(?:一下)?|介绍一下你(?:自己)?|你(?:能|可以)(?:帮我)?(?:做|干)(?:些|点)?什么|你有什么(?:功能|能力|用)|你会(?:做|干)(?:些|点)?什么|我是谁|我叫什么(?:名字)?|我(?:是什么|的)(?:岗位|角色|身份)|我在哪(?:家|个)公司|今天(?:是)?(?:几月)?几号|今天(?:的)?日期(?:是什么)?|who\\s+are\\s+you|what(?:\'s|\\s+is)\\s+your\\s+name|who\\s+am\\s+i|what(?:\'s|\\s+is)\\s+my\\s+role|what\\s+can\\s+you\\s+do|introduce\\s+yourself|what(?:\'s|\\s+is)\\s+today\'?s?\\s+date)';

const IDENTITY_OR_CAPABILITY_RE = new RegExp(
  `^(?:(?:你好|您好|哈喽|嗨|小竹|请问|hi|hello|hey|xiaozhu)[\\s,，!！。.~～?？]*)*${IDENTITY_CLAUSE_SRC}(?:[\\s,，!！。.~～?？、和及]+${IDENTITY_CLAUSE_SRC})*(?:[\\s,，!！。.~～?？]*(?:啊|呢|呀|吧|嘛|吗|谢谢|thanks|please))?[\\s!！。.~～?？]*$`,
  'i',
);

/**
 * 识别纯打招呼、身份自问（你叫什么/你是谁/我是谁/今天几号）与通用能力介绍问题（不含业务单号与具体办事请求）。
 */
export function isSimpleGreetingOrIdentityQuestion(message: string): boolean {
  const clean = message.trim();
  if (!clean || clean.length > 60) return false;
  if (GREETING_DISQUALIFIER_RE.test(clean)) return false;
  return PURE_GREETING_ONLY_RE.test(clean) || IDENTITY_OR_CAPABILITY_RE.test(clean);
}
