/**
 * 零 Node 依赖的 LLM JSON 输出提取纯函数模块（前后端同构，兼容浏览器与服务端）。
 *
 * 能力边界：
 *   1. 安全剥离闭合 `<think>...</think>` 推理块（含大小写与空白变体），不破坏 JSON 字符串内部字面量；
 *   2. 遇未闭合 `<think>` 块时仅截断未闭合推理段，绝不误吞其前已完成的合法 JSON，也绝不把未闭合推理文本当作有效结果或 JSON；
 *   3. 剥离 Markdown 代码围栏（```json ... ```）及无围栏前导/尾随说明语；
 *   4. 通过严格 JSON 字符串与转义状态机扫描，仅提取**唯一**顶层合法平衡 JSON 对象；
 *      若存在多个互不嵌套的顶层 JSON 对象、未闭合大括号、孤立右括号或顶层对象数组，一律保守返回 null。
 */

const THINK_TAG_PRESENT_RE = /<[ \t\r\n]{0,8}\/?[ \t\r\n]{0,8}think[ \t\r\n]{0,8}>/i;
const OPEN_THINK_AT_RE = /^<[ \t\r\n]{0,8}think[ \t\r\n]{0,8}>/i;
const CLOSE_THINK_AT_RE = /^<[ \t\r\n]{0,8}\/[ \t\r\n]{0,8}think[ \t\r\n]{0,8}>/i;
const CLOSE_THINK_SEARCH_RE = /<[ \t\r\n]{0,8}\/[ \t\r\n]{0,8}think[ \t\r\n]{0,8}>/gi;
const OPENING_FENCE_TAIL_RE = /```[ \t]{0,16}(?:json)?[ \t]*\r?\n?[ \t]*$/i;
const CLOSING_FENCE_HEAD_RE = /^[ \t]*\r?\n?[ \t]*```/;
const INLINE_BACKTICK_TAIL_RE = /`[ \t]*$/;
const INLINE_BACKTICK_HEAD_RE = /^[ \t]*`/;
const MAX_FAILED_CONTAINER_SCANS = 8;
const MAX_JSON_MODE_PREAMBLE_LEN = 200;
const MAX_JSON_MODE_EPILOGUE_LEN = 40;

export type StripThinkingResult = {
  text: string;
  hadThinking: boolean;
  hasUnclosedThink: boolean;
};

export type ExtractedJsonObjectDetail = {
  json: string;
  before: string;
  after: string;
  hadThinking: boolean;
  hadFence: boolean;
  inlineCode: boolean;
};

function isPlainJsonObject(candidate: string): boolean {
  try {
    const parsed: unknown = JSON.parse(candidate);
    return Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * 严格 JSON 字符串/转义状态机扫描平衡容器（`{...}` 或 `[...]`）。
 * 返回匹配的闭合字符之后一位索引；若未闭合返回 -1。
 */
function scanBalancedContainer(
  text: string,
  start: number,
  openChar: '{' | '[',
  closeChar: '}' | ']',
): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * 安全剥离模型输出中的 `<think>...</think>` 推理块：
 * - 合法 JSON 对象内部字符串中的 `<think>` / `</think>` 字面量完整保留；
 * - 所有闭合的 `<think>...</think>`（含大小写与空白变体，按非贪婪就近闭合）全部剥离；
 * - 遇到位于 JSON 之外的未闭合 `<think>`，丢弃从该 `<think>` 起至末尾的未完成推理段并标记 `hasUnclosedThink: true`，
 *   不破坏其前面已完整的 JSON，也防止把未闭合推理文本或推理内草稿 JSON 当作最终结果；
 * - 兼容服务端预填 `<think>` 后仅返回前导推理 + 孤立 `</think>` 的场景（仅当此前未出现 `{` / `}` 时剥离）。
 */
export function stripThinkingBlocks(raw: string): StripThinkingResult {
  if (typeof raw !== 'string' || !raw) {
    return { text: '', hadThinking: false, hasUnclosedThink: false };
  }
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  if (!THINK_TAG_PRESENT_RE.test(text)) {
    return { text, hadThinking: false, hasUnclosedThink: false };
  }

  let out = '';
  let hadThinking = false;
  let hasUnclosedThink = false;
  let sawBraceInOut = false;
  let failedBraceScans = 0;
  const lastCloseBrace = text.lastIndexOf('}');

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    // 位于推理块外部的合法平衡 JSON 对象原样保留，防止其字符串字面量里的 `<think>` 被误剥离。
    // 无论未闭合还是平衡的非 JSON 大括号，都计入 failedBraceScans，防止深层嵌套非 JSON `{...}` 退化为 O(n²)。
    if (ch === '{' && i < lastCloseBrace && failedBraceScans < MAX_FAILED_CONTAINER_SCANS) {
      const end = scanBalancedContainer(text, i, '{', '}');
      if (end !== -1) {
        const candidate = text.slice(i, end);
        if (isPlainJsonObject(candidate)) {
          out += candidate;
          sawBraceInOut = true;
          i = end;
          continue;
        }
      }
      failedBraceScans++;
    }

    if (ch === '<') {
      const head = text.slice(i, i + 32);
      const openMatch = OPEN_THINK_AT_RE.exec(head);
      if (openMatch) {
        hadThinking = true;
        const afterOpen = i + openMatch[0].length;
        CLOSE_THINK_SEARCH_RE.lastIndex = afterOpen;
        const closeMatch = CLOSE_THINK_SEARCH_RE.exec(text);
        if (!closeMatch) {
          hasUnclosedThink = true;
          break;
        }
        const nextIndex = closeMatch.index + closeMatch[0].length;
        if (out.length > 0 && !/\s$/.test(out) && nextIndex < text.length && !/^\s/.test(text[nextIndex])) {
          out += ' ';
        }
        i = nextIndex;
        continue;
      }

      const closeMatch = CLOSE_THINK_AT_RE.exec(head);
      if (closeMatch && !sawBraceInOut) {
        hadThinking = true;
        out = '';
        i += closeMatch[0].length;
        continue;
      }
    }

    if (ch === '{' || ch === '}') sawBraceInOut = true;
    out += ch;
    i++;
  }

  return { text: out, hadThinking, hasUnclosedThink };
}

/**
 * 从模型输出中提取唯一顶层合法平衡 JSON 对象，同时返回剥离 `<think>` 与代码围栏后的前后残留文本。
 * 遇到多个顶层 JSON 对象、未闭合 `{`、孤立 `}`、非合法 JSON 大括号块或顶层对象数组时保守返回 null。
 */
export function extractSingleJsonObjectDetail(raw: string): ExtractedJsonObjectDetail | null {
  if (typeof raw !== 'string') return null;
  const stripped = stripThinkingBlocks(raw);
  const cleaned = stripped.text;
  if (!cleaned.trim()) return null;

  let found: { start: number; end: number; json: string } | null = null;
  let failedBracketScans = 0;
  let nextNonWsIdx = 0;
  const lastCloseBracket = cleaned.lastIndexOf(']');

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === '[') {
      if (nextNonWsIdx <= i) {
        nextNonWsIdx = i + 1;
        while (nextNonWsIdx < cleaned.length && /\s/.test(cleaned[nextNonWsIdx])) nextNonWsIdx++;
      }
      const nextIsBrace = cleaned[nextNonWsIdx] === '{';
      if (i >= lastCloseBracket) {
        if (nextIsBrace) return null;
        continue;
      }
      if (!nextIsBrace && failedBracketScans >= MAX_FAILED_CONTAINER_SCANS) {
        continue;
      }
      const end = scanBalancedContainer(cleaned, i, '[', ']');
      if (end === -1) {
        failedBracketScans++;
        if (nextIsBrace) return null;
        continue;
      }
      const slice = cleaned.slice(i, end);
      try {
        const parsed: unknown = JSON.parse(slice);
        if (Array.isArray(parsed)) {
          // 顶层包含对象的 JSON 数组（如 [{...}]）一律拒绝，避免从数组中误抽取内部对象。
          if (parsed.some(item => Boolean(item) && typeof item === 'object')) return null;
          i = end - 1;
          continue;
        }
      } catch {
        // 普通中文/英文方括号标注（如 [说明]）或平衡非 JSON 嵌套方括号计入上限后忽略，防止 O(n²) 退化
      }
      failedBracketScans++;
      continue;
    }

    if (ch === '{') {
      const end = scanBalancedContainer(cleaned, i, '{', '}');
      if (end === -1) return null;
      const candidate = cleaned.slice(i, end);
      if (!isPlainJsonObject(candidate)) return null;
      if (found !== null) return null;
      found = { start: i, end, json: candidate };
      i = end - 1;
      continue;
    }

    if (ch === '}') {
      return null;
    }
  }

  if (!found) return null;

  let rawBefore = cleaned.slice(0, found.start);
  let rawAfter = cleaned.slice(found.end);
  let hadFence = false;

  const openFenceMatch = OPENING_FENCE_TAIL_RE.exec(rawBefore);
  const closeFenceMatch = CLOSING_FENCE_HEAD_RE.exec(rawAfter);
  if (openFenceMatch && closeFenceMatch) {
    hadFence = true;
    rawBefore = rawBefore.slice(0, rawBefore.length - openFenceMatch[0].length);
    rawAfter = rawAfter.slice(closeFenceMatch[0].length);
  } else if (openFenceMatch && !rawAfter.trim()) {
    hadFence = true;
    rawBefore = rawBefore.slice(0, rawBefore.length - openFenceMatch[0].length);
  }

  const inlineCode =
    !hadFence
    && INLINE_BACKTICK_TAIL_RE.test(rawBefore)
    && INLINE_BACKTICK_HEAD_RE.test(rawAfter);

  return {
    json: found.json,
    before: rawBefore.trim(),
    after: rawAfter.trim(),
    hadThinking: stripped.hadThinking,
    hadFence,
    inlineCode,
  };
}

/**
 * 提取唯一顶层合法平衡 JSON 对象字符串；不存在或存在多个顶层对象/畸形结构时返回 null。
 */
export function extractSingleJsonObject(raw: string): string | null {
  return extractSingleJsonObjectDetail(raw)?.json ?? null;
}

/**
 * 面向结构化 JSON 模式的通用清洗器：
 * - 若包含唯一合法平衡 JSON 对象，且非行内代码反引号包裹、外层无过长裸说明语（before <= 200, after <= 40）、
 *   不含工具名或疑似已核对/已完成尾注，则返回干净 JSON；
 * - 否则原样返回（交给下游安全校验器拒绝、降级或由纯手册快路径完整保留 Markdown 正文）。
 */
export function normalizeJsonModeText(raw: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return '';
  const detail = extractSingleJsonObjectDetail(trimmed);
  if (!detail) return trimmed;
  if (
    detail.inlineCode
    || detail.before.length > MAX_JSON_MODE_PREAMBLE_LEN
    || detail.after.length > MAX_JSON_MODE_EPILOGUE_LEN
    || /\bbambook_[a-z_]+\b/i.test(detail.before)
    || /\bbambook_[a-z_]+\b/i.test(detail.after)
    || /(?:verified|already|已核对|已完成|已确认)/i.test(detail.after)
  ) {
    return trimmed;
  }
  return detail.json;
}
