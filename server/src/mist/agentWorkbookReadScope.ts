import type { AgentTaskQuestion } from '../shared/mistAgentTasks';
import { taskWorkbookChoices, type TaskAttachment } from '../shared/mistTaskAttachments';
import { splitTaskRequest } from '../shared/mistTaskHistoryText';
import type { PdfPageRange } from './agentFileWindow';
import type { TaskAttachmentReadScope } from './platformTaskPlan';

export type WorkbookReadBound = { fileId: string; worksheet: string; rows?: readonly PdfPageRange[] };
type ChallengeBinding = { key: string; sourceQuestionId?: string; clauseIndex: number };
type WorkbookScopeConflict = 'invalid_rows' | 'multiple_worksheets' | 'multiple_workbooks' | 'different_worksheet' | 'disjoint_rows';
export type WorkbookReadChallenge = ChallengeBinding & (
  | { kind: 'file'; candidateIds: readonly string[] }
  | { kind: 'worksheet'; fileId: string }
  | { kind: 'conflict'; reason: WorkbookScopeConflict; fileId?: string; priorBound?: WorkbookReadBound; canCorrectRows?: true }
);
export type MultiWorkbookReadScope = {
  byFile: ReadonlyMap<string, WorkbookReadBound>;
  candidateWorkbookIds: ReadonlySet<string>;
  originalWorkbookIds: ReadonlySet<string>;
  blockedWorkbookIds: ReadonlySet<string>;
  challenges: readonly WorkbookReadChallenge[];
};

type WorkbookChoice = ReturnType<typeof taskWorkbookChoices>[number];
type Clause = { sourceQuestionId?: string; clauseIndex: number; tokens: string[]; unknownWorkbook: boolean; worksheet?: string; rows?: readonly PdfPageRange[]; conflict?: WorkbookScopeConflict };
type Cohort = { sourceQuestionId?: string; text: string; files: WorkbookChoice[] };

const ONLY_READ_ZH = /^(?:(?:本次|这次|请)[ \t]*){0,2}(?:只|仅)[ \t]*(?:读取|阅读|核对|查看|检查|读|看)/u;
const ONLY_READ_EN = /^(?:please[ \t]+)?(?:only[ \t]+(?:read|check|review|inspect)|(?:read|check|review|inspect)[ \t]+only)\b/i;
const WORKSHEET_ZH = /(?:工作表[ \t]*[「“"]([^」”"\n]{1,31})[」”"]|[「“]([^」”\n]{1,31})[」”][ \t]*工作表|工作表[ \t]*[：:][ \t]*([^，,\n]{1,31})(?=[，,]|$))/gu;
const WORKSHEET_EN = /\bworksheet[ \t]+["“']([^"”'\n]{1,31})["”']/gi;
const WORKBOOK_NAME = /\.xlsx(?:[（(]|\b)/i;
const SHEET_WORD = /工作表|\bworksheet\b/i;
const ROW_WORD = /第[ \t]*\d[^。；\n]{0,40}行|\brows?[ \t]+\d/i;
const normalizeLabel = (value: string) => value.replace(/(\.xlsx)\((\d+)\)/gi, '$1（$2）');
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const validSheet = (value: string | undefined): value is string =>
  !!value?.trim() && value === value.trim() && value.length <= 31 && !/[\r\n]/.test(value);

function mergeRows(ranges: readonly PdfPageRange[]): PdfPageRange[] {
  const merged: PdfPageRange[] = [];
  for (const range of [...ranges].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const previous = merged.at(-1);
    if (previous && range.from <= previous.to + 1) previous.to = Math.max(previous.to, range.to);
    else merged.push({ ...range });
  }
  return merged;
}

function readRows(text: string, english: boolean): { rows?: readonly PdfPageRange[]; invalid?: true } {
  const marker = (english ? /\brows?[ \t]+\d/i : /第[ \t]*\d/u).exec(text);
  if (!marker) return {};
  const first = english
    ? /^rows?[ \t]+(\d+)(?:[ \t]*(?:to|[-–—])[ \t]*(\d+))?\b/i
    : /^第[ \t]*(\d+)(?:[ \t]*(?:行[ \t]*)?(?:至|到|[-–—])[ \t]*第?[ \t]*(\d+))?(?:[ \t]*行|(?=[ \t]*(?:、|，|,|和|与|及|以及)[ \t]*(?:第[ \t]*)?\d+[^。；\n]{0,28}行))/u;
  const item = english
    ? /^[ \t]*(?:,[ \t]*(?:and[ \t]+)?|and[ \t]+)(?:rows?[ \t]+)?(\d+)(?:[ \t]*(?:to|[-–—])[ \t]*(\d+))?\b/i
    : /^[ \t]*(?:、|和|及|与|，|,)[ \t]*(?:第[ \t]*)?(\d+)(?:[ \t]*(?:行[ \t]*)?(?:至|到|[-–—])[ \t]*第?[ \t]*(\d+))?(?:[ \t]*行|(?=[ \t]*(?:、|，|,|和|与|及|以及)[ \t]*(?:第[ \t]*)?\d+[^。；\n]{0,28}行))/u;
  let rest = text.slice(marker.index);
  const start = first.exec(rest);
  if (!start) return { invalid: true };
  const rangeOf = (match: RegExpExecArray) => ({ from: Number(match[1]), to: Number(match[2] ?? match[1]) });
  const ranges = [rangeOf(start)];
  rest = rest.slice(start[0].length);
  for (let next = item.exec(rest); next; next = item.exec(rest)) {
    ranges.push(rangeOf(next));
    rest = rest.slice(next[0].length);
  }
  if (ranges.some(({ from, to }) => !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || from > to || to > 1_048_576)
    || /^[ \t]*(?:至|到|和|与|及|或|[、，,–—/-]|and\b|or\b|to\b|through\b)[ \t]*(?:第[ \t]*|rows?[ \t]+)?\d/i.test(rest)) return { invalid: true };
  return { rows: mergeRows(ranges) };
}

function workbookClauses(cohort: Cohort, aliases: RegExp): Clause[] {
  const request = splitTaskRequest(cohort.text)
    .replace(/(^|[。；;，,\n])[ \t]*收到(?:原件|附件|文件)?后[ \t]*[，,]?[ \t]*/gu, '$1');
  return request.split(/[。！？；;!?\n]|\.(?=\s|$)/u).flatMap((value, clauseIndex) => {
    const text = value.trim(), english = ONLY_READ_EN.test(text);
    if (!english && !ONLY_READ_ZH.test(text)) return [];
    if (!SHEET_WORD.test(text) && !(ROW_WORD.test(text) && (WORKBOOK_NAME.test(text) || cohort.files.length))) return [];
    const names = english ? [...text.matchAll(WORKSHEET_EN)].map(match => match[1])
      : [...text.matchAll(WORKSHEET_ZH)].map(match => match[1] ?? match[2] ?? match[3]);
    const sheets = [...new Set(names.map(name => name.trim()))];
    const { tokens, unknown, remainder } = namedWorkbookTokens(text.replace(english ? WORKSHEET_EN : WORKSHEET_ZH, ' '), aliases);
    const { rows, invalid } = readRows(remainder, english);
    const conflict = sheets.length > 1 ? 'multiple_worksheets' : invalid ? 'invalid_rows' : undefined;
    return [{ sourceQuestionId: cohort.sourceQuestionId, clauseIndex, tokens, unknownWorkbook: unknown,
      worksheet: sheets[0], rows, conflict } satisfies Clause];
  });
}

function namedWorkbookTokens(text: string, aliases: RegExp) {
  const found = new Set<string>();
  const rest = normalizeLabel(text).replace(aliases, token => {
    found.add(token);
    return ' ';
  });
  return { tokens: [...found], unknown: WORKBOOK_NAME.test(rest), remainder: rest };
}

function intersectRows(left?: readonly PdfPageRange[], right?: readonly PdfPageRange[]): readonly PdfPageRange[] | undefined {
  if (!left || !right) return left ?? right;
  return mergeRows(left.flatMap(a => right.flatMap(b => {
    const from = Math.max(a.from, b.from), to = Math.min(a.to, b.to);
    return from <= to ? [{ from, to }] : [];
  })));
}

/** Opt in only for multiple supported clauses or distinct inherited workbook bounds. */
export function resolveMultiWorkbookReadScope(
  attachments: readonly TaskAttachment[],
  instructions: string,
  questions: readonly AgentTaskQuestion[] = [],
  inherited: readonly TaskAttachmentReadScope[] = [],
  choices: ReadonlyMap<string, string> = new Map(),
  rowCorrections?: ReadonlyMap<string, readonly PdfPageRange[]>,
): MultiWorkbookReadScope | undefined {
  const workbooks = taskWorkbookChoices(attachments);
  if (!workbooks.length) return;
  const candidateWorkbookIds = new Set(workbooks.map(choice => choice.file.id));
  const inheritedSheets = inherited.filter(scope => 'sheet' in scope && candidateWorkbookIds.has(scope.fileId));
  const excluded = new Set(inherited.filter(scope => 'excluded' in scope).map(scope => scope.fileId));
  const answers = questions.filter(question => question.answeredAt && question.attachmentIds?.length);
  const supplementalIds = new Set(answers.flatMap(question => question.attachmentIds!));
  const original: Cohort = { text: instructions, files: workbooks.filter(choice => !supplementalIds.has(choice.file.id)) };
  const cohorts: Cohort[] = [original, ...answers.map(question => ({
    sourceQuestionId: question.id, text: question.answer ?? '',
    files: workbooks.filter(choice => question.attachmentIds!.includes(choice.file.id)),
  }))];
  const aliases = [...new Set(workbooks.flatMap(({ file, label }) => [file.name, label]))]
    .sort((a, b) => b.length - a.length).map(escapeRegex);
  const pattern = new RegExp('(?<![\\w./-])(?:' + aliases.join('|') + ')(?![\\w./-]|[（(]\\d+)', 'gu');
  const clauses = cohorts.flatMap(cohort => workbookClauses(cohort, pattern));
  const inheritedIds = new Set(inheritedSheets.map(scope => scope.fileId));
  const namesNewWorkbook = inheritedIds.size > 0 && clauses.some(clause => {
    const matching = workbooks.filter(({ file, label }) => clause.tokens.includes(file.name) || clause.tokens.includes(label));
    return matching.length === 1 && !inheritedIds.has(matching[0].file.id);
  });
  if (clauses.length < 2 && inheritedIds.size < 2 && !namesNewWorkbook) return;

  const byFile = new Map<string, WorkbookReadBound>();
  const rowBoundSource = new Map<string, string | undefined>();
  const originalWorkbookIds = new Set<string>();
  const held = new Set(excluded);
  const challenges: WorkbookReadChallenge[] = [];
  const bindWorkbook = (bound: WorkbookReadBound, binding: ChallengeBinding) => {
    const previous = byFile.get(bound.fileId);
    const rows = intersectRows(previous?.rows, bound.rows);
    const reason = previous && previous.worksheet !== bound.worksheet ? 'different_worksheet'
      : rows?.length === 0 ? 'disjoint_rows' : undefined;
    if (reason) {
      const allowed = previous?.rows;
      const canCorrectRows = reason === 'disjoint_rows' && binding.sourceQuestionId && allowed?.length
        && rowBoundSource.get(bound.fileId) !== binding.sourceQuestionId;
      const correction = canCorrectRows ? rowCorrections?.get(binding.key) : undefined;
      if (correction?.length && allowed && correction.every(({ from, to }) =>
        Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 1 && from <= to
        && allowed.some(range => from >= range.from && to <= range.to))) {
        byFile.set(bound.fileId, { ...bound, rows: mergeRows(correction) });
        return;
      }
      challenges.push({ ...binding, kind: 'conflict', fileId: bound.fileId, reason, priorBound: previous,
        ...(canCorrectRows ? { canCorrectRows: true } : {}) });
      held.add(bound.fileId);
    } else {
      if (rows?.length && !previous?.rows) rowBoundSource.set(bound.fileId, binding.sourceQuestionId);
      byFile.set(bound.fileId, { ...bound, rows });
    }
  };
  for (const [index, scope] of inheritedSheets.entries()) if ('sheet' in scope && !excluded.has(scope.fileId)) {
    bindWorkbook({ fileId: scope.fileId, worksheet: scope.sheet, rows: scope.rows }, {
      key: 'inherited:' + index + ':conflict:' + scope.fileId, clauseIndex: index,
    });
  }

  for (const clause of clauses) {
    const { sourceQuestionId, clauseIndex, tokens, unknownWorkbook } = clause;
    const binding = { sourceQuestionId, clauseIndex };
    const key = (stage: string) => (sourceQuestionId ? 'answer:' + sourceQuestionId : 'original') + ':' + clauseIndex + ':' + stage;
    const sourceCohorts = sourceQuestionId ? cohorts.filter(cohort => cohort.sourceQuestionId === sourceQuestionId) : cohorts;
    const matched = sourceCohorts.map(cohort => cohort.files.filter(({ file, label }) =>
      !tokens.length || tokens.includes(file.name) || tokens.includes(label)));
    // A deferred original can use its first later supplier. A supplement cannot bind another cohort's files.
    const firstMatches = matched.find(group => group.length) ?? [];
    const candidates = unknownWorkbook ? [] : firstMatches.filter(choice => !excluded.has(choice.file.id));
    const ids = candidates.map(choice => choice.file.id);
    const possible = tokens.length > 1 ? matched.flat()
      : unknownWorkbook && !tokens.length ? [] : firstMatches;
    const clauseConflict = clause.conflict ?? (tokens.length > 1 ? 'multiple_workbooks' : undefined);
    if (clauseConflict) {
      challenges.push({ ...binding, key: key('conflict'), kind: 'conflict', reason: clauseConflict,
        ...(ids.length === 1 ? { fileId: ids[0] } : {}) });
      for (const choice of possible) held.add(choice.file.id);
      continue;
    }
    const fileChoice = choices.get(key('file'));
    const fileId = fileChoice !== undefined ? (ids.includes(fileChoice) ? fileChoice : undefined)
      : ids.length === 1 ? ids[0] : undefined;
    if (!fileId) {
      challenges.push({ ...binding, key: key('file'), kind: 'file', candidateIds: ids });
      for (const choice of possible) held.add(choice.file.id);
      continue;
    }
    if (!sourceQuestionId) originalWorkbookIds.add(fileId);
    const worksheetKey = key('worksheet:' + fileId);
    const worksheet = clause.worksheet ?? choices.get(worksheetKey);
    if (!validSheet(worksheet)) {
      challenges.push({ ...binding, key: worksheetKey, kind: 'worksheet', fileId });
      held.add(fileId);
      continue;
    }
    bindWorkbook({ fileId, worksheet, rows: clause.rows }, { ...binding, key: key('conflict:' + fileId) });
  }
  for (const id of held) byFile.delete(id);
  return { byFile, candidateWorkbookIds, originalWorkbookIds, blockedWorkbookIds: new Set([...candidateWorkbookIds].filter(id => !byFile.has(id))), challenges };
}
