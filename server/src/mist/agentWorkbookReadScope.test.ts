import { expect, it } from 'vitest';
import type { AgentTaskQuestion } from '../shared/mistAgentTasks';
import type { TaskAttachment } from '../shared/mistTaskAttachments';
import { resolveMultiWorkbookReadScope } from './agentWorkbookReadScope';
import { requestedTaskAttachmentScope, retryAttachmentReadScope, scopedAttachmentTaskSteps, type PlatformTaskStep } from './platformTaskPlan';

const workbook = (id: string, name: string): TaskAttachment => ({
  id, name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 100,
});
const answered = (id: string, answer: string, attachmentIds?: string[]): AgentTaskQuestion => ({
  id, question: '请补文件', askedAt: '2026-11-30T00:00:00Z', answeredAt: '2026-11-30T00:01:00Z', answer, attachmentIds,
});
const quote = workbook('quote', '报价.xlsx'), cost = workbook('cost', '成本.xlsx');
const quoteClause = '请只读取 报价.xlsx 工作表「报价」第 2 行。';
const costClause = '请只读取 成本.xlsx 工作表「成本」第 4 行。';

it('leaves a single-workbook clause to the existing resolver', () => {
  expect(resolveMultiWorkbookReadScope([quote, cost], quoteClause)).toBeUndefined();
});

it('resolves two distinct initial scopes by exact file IDs and blocks an unselected workbook', () => {
  const extra = workbook('extra', '其他.xlsx');
  const result = resolveMultiWorkbookReadScope([cost, extra, quote], quoteClause + costClause)!;
  expect([...result.byFile]).toEqual([
    ['quote', { fileId: 'quote', worksheet: '报价', rows: [{ from: 2, to: 2 }] }],
    ['cost', { fileId: 'cost', worksheet: '成本', rows: [{ from: 4, to: 4 }] }],
  ]);
  expect([...result.blockedWorkbookIds]).toEqual(['extra']);
  expect(result.challenges).toEqual([]);
});

it('keeps original and subsequent workbook constraints independent', () => {
  const result = resolveMultiWorkbookReadScope([quote, cost], quoteClause, [answered('cost-question', costClause, [cost.id])])!;
  expect(result.challenges).toEqual([]);
  expect([...result.byFile.values()]).toEqual([
    { fileId: 'quote', worksheet: '报价', rows: [{ from: 2, to: 2 }] },
    { fileId: 'cost', worksheet: '成本', rows: [{ from: 4, to: 4 }] },
  ]);
});

it('retains the original same-name binding and recognises the post-answer full task label', () => {
  const later = workbook('updated', quote.name);
  const result = resolveMultiWorkbookReadScope([quote, later], quoteClause, [
    answered('latest', '请只读取 报价.xlsx(2) 工作表「成本」第 4 行。', [later.id]),
  ])!;
  expect(result.challenges).toEqual([]);
  expect([...result.byFile.values()]).toEqual([
    { fileId: 'quote', worksheet: '报价', rows: [{ from: 2, to: 2 }] },
    { fileId: 'updated', worksheet: '成本', rows: [{ from: 4, to: 4 }] },
  ]);
});

it('does not let a supplement select a workbook from a different source cohort', () => {
  const result = resolveMultiWorkbookReadScope([quote, cost], quoteClause, [
    answered('cost-question', quoteClause, [cost.id]),
  ])!;
  expect(result.challenges).toEqual([{ kind: 'file', key: 'answer:cost-question:0:file', sourceQuestionId: 'cost-question', clauseIndex: 0, candidateIds: [] }]);
  expect([...result.byFile.keys()]).toEqual([quote.id]);
  expect([...result.blockedWorkbookIds]).toEqual([cost.id]);
});

it('separates same-name file and worksheet challenges and ignores an unrelated legacy answer', () => {
  const alias = workbook('alias', quote.name);
  const attachments = [quote, alias, cost];
  const instructions = '请只读取 报价.xlsx 第 2 行。' + costClause;
  const unrelated = [{
    ...answered('legacy', '报价.xlsx（2）'),
    question: '请回复要核对的工作簿完整文件名，包括名称后显示的编号。',
  }];
  const fileChoice = resolveMultiWorkbookReadScope(attachments, instructions, unrelated)!;
  expect(fileChoice.challenges).toMatchObject([{ kind: 'file', key: 'original:0:file', candidateIds: ['quote', 'alias'] }]);
  expect([...fileChoice.blockedWorkbookIds]).toEqual(['quote', 'alias']);
  const choices = new Map([['original:0:file', alias.id]]);
  const sheetChoice = resolveMultiWorkbookReadScope(attachments, instructions, unrelated, [], choices)!;
  expect(sheetChoice.challenges).toMatchObject([{ kind: 'worksheet', key: 'original:0:worksheet:alias', fileId: alias.id }]);
  choices.set('original:0:worksheet:alias', '最终报价');
  const result = resolveMultiWorkbookReadScope(attachments, instructions, unrelated, [], choices)!;
  expect(result.challenges).toEqual([]);
  expect(result.byFile.get(alias.id)).toEqual({ fileId: alias.id, worksheet: '最终报价', rows: [{ from: 2, to: 2 }] });
  expect([...result.blockedWorkbookIds]).toEqual([quote.id]);
  const disappeared = resolveMultiWorkbookReadScope([quote, cost], instructions, unrelated, [], choices)!;
  expect(disappeared.challenges).toMatchObject([{ kind: 'file', candidateIds: [quote.id] }]);
  expect(disappeared.byFile.has(quote.id)).toBe(false);
});

it('uses global same-name labels to bind two exact initial scopes', () => {
  const alias = workbook('alias', quote.name);
  const instructions = '请只读取 报价.xlsx（1） 工作表「报价」第 2 行。请只读取 报价.xlsx（2） 工作表「成本」第 4 行。';
  const result = resolveMultiWorkbookReadScope([quote, alias], instructions)!;
  expect(result.challenges).toEqual([]);
  expect([...result.byFile.values()]).toEqual([
    { fileId: 'quote', worksheet: '报价', rows: [{ from: 2, to: 2 }] },
    { fileId: 'alias', worksheet: '成本', rows: [{ from: 4, to: 4 }] },
  ]);
});

it('intersects a deferred original requirement with the same supplement file', () => {
  const original = '收到原件后，请只读取 报价.xlsx 工作表「报价」第 2 至第 4 行。';
  const supplement = answered('quote-question', '请只读取 报价.xlsx 工作表「报价」第 3 至第 5 行。', [quote.id]);
  const result = resolveMultiWorkbookReadScope([quote], original, [supplement])!;
  expect(result.challenges).toEqual([]);
  expect(result.byFile.get(quote.id)).toEqual({ fileId: quote.id, worksheet: '报价', rows: [{ from: 3, to: 4 }] });
});

it.each([
  ['请只读取 报价.xlsx 工作表「报价」第 5 行。', 'disjoint_rows'],
  ['请只读取 报价.xlsx 工作表「内部」第 2 行。', 'different_worksheet'],
  ['请只读取 报价.xlsx 工作表「报价」第 4 至第 2 行。', 'invalid_rows'],
])('holds an impossible binding before reading any worksheet (%s)', (answer, reason) => {
  const original = '收到原件后，请只读取 报价.xlsx 工作表「报价」第 2 至第 4 行。';
  const result = resolveMultiWorkbookReadScope([quote], original, [answered('bound', answer, [quote.id])])!;
  expect(result.challenges).toMatchObject([{ kind: 'conflict', reason, sourceQuestionId: 'bound', fileId: quote.id }]);
  expect(result.byFile.size).toBe(0);
  expect([...result.blockedWorkbookIds]).toEqual([quote.id]);
});

it('keeps independent inherited retry bounds and never rebinds an excluded earlier original', () => {
  const alias = workbook('alias', quote.name);
  const inherited = [
    { fileId: quote.id, sheet: '报价', rows: [{ from: 2, to: 4 }] },
    { fileId: cost.id, sheet: '成本', rows: [{ from: 10, to: 12 }] },
  ];
  const direct = resolveMultiWorkbookReadScope([quote, cost], '', [], inherited)!;
  expect([...direct.byFile.keys()]).toEqual([quote.id, cost.id]);
  const mixed = resolveMultiWorkbookReadScope([quote, cost], costClause, [], [inherited[0]])!;
  expect([...mixed.byFile.keys()]).toEqual([quote.id, cost.id]);
  const conflicting = resolveMultiWorkbookReadScope([quote, cost], '', [], [
    ...inherited, { fileId: quote.id, sheet: '内部' },
  ])!;
  expect(conflicting.challenges).toMatchObject([{ kind: 'conflict', fileId: quote.id, reason: 'different_worksheet' }]);
  expect([...conflicting.byFile.keys()]).toEqual([cost.id]);
  const result = resolveMultiWorkbookReadScope([quote, alias, cost], quoteClause, [
    answered('new', '请只读取 报价.xlsx（2） 工作表「第二份」第 4 行。', [alias.id]),
  ], [{ fileId: quote.id, excluded: true }, inherited[1]])!;
  expect(result.challenges).toMatchObject([{ kind: 'file', key: 'original:0:file', candidateIds: [] }]);
  expect(result.byFile.has(quote.id)).toBe(false);
  expect(result.byFile.get(alias.id)).toEqual({ fileId: alias.id, worksheet: '第二份', rows: [{ from: 4, to: 4 }] });
  expect(result.byFile.get(cost.id)).toEqual({ fileId: cost.id, worksheet: '成本', rows: [{ from: 10, to: 12 }] });
});

it('resolves explicit English clauses and unions disjoint row items within a clause', () => {
  const first = workbook('one', 'quote.xlsx'), second = workbook('two', 'cost.xlsx');
  const result = resolveMultiWorkbookReadScope([first, second],
    'Only read quote.xlsx worksheet "Quote" rows 2 and 4. Read only worksheet "Cost" rows 3 to 5 in cost.xlsx.')!;
  expect(result.challenges).toEqual([]);
  expect([...result.byFile.values()]).toEqual([
    { fileId: 'one', worksheet: 'Quote', rows: [{ from: 2, to: 2 }, { from: 4, to: 4 }] },
    { fileId: 'two', worksheet: 'Cost', rows: [{ from: 3, to: 5 }] },
  ]);
});

const worksheetRead = (id: string, fileId: string, sheet: string, row: number): PlatformTaskStep => ({
  id, at: '2026-11-30T00:00:00Z', plan: { name: 'bambook_file_text', arguments: { fileId } },
  result: { kind: 'xlsx', file: { id: fileId }, worksheetScope: sheet, worksheetRowScope: [{ from: row, to: row }],
    sheets: [sheet], observedSheets: [sheet], text: id },
});

it('keeps only compatible per-file read receipts and inherits both exact scopes on retry', () => {
  const extra = workbook('extra', '其他.xlsx'), attachments = [quote, cost, extra];
  const answers = [answered('supplement', costClause, [cost.id])];
  const scope = requestedTaskAttachmentScope(attachments, quoteClause, answers);
  expect(scope.worksheet).toBeUndefined();
  expect(scope.multiWorkbook?.challenges).toEqual([]);
  expect(scope.allowedFiles).toBeUndefined();
  expect(scope.excludedFileIds).toBeUndefined();
  expect([...scope.multiWorkbook!.blockedWorkbookIds]).toEqual([extra.id]);
  const correctQuote = worksheetRead('quote-row', quote.id, '报价', 2);
  const correctCost = worksheetRead('cost-row', cost.id, '成本', 4);
  const reads = [
    correctQuote, worksheetRead('other-quote-sheet', quote.id, '内部', 2),
    worksheetRead('old-cost-row', cost.id, '成本', 9), worksheetRead('blocked', extra.id, '额外', 1), correctCost,
  ];
  expect(scopedAttachmentTaskSteps(reads, scope.pdfRanges, scope.worksheet, scope.allowedFiles, scope.excludedFileIds,
    scope.multiWorkbook)).toEqual([correctQuote, correctCost]);
  expect(retryAttachmentReadScope(quote, attachments, quoteClause, answers)).toEqual({
    fileId: quote.id, sheet: '报价', rows: [{ from: 2, to: 2 }],
  });
  expect(retryAttachmentReadScope(cost, attachments, quoteClause, answers)).toEqual({
    fileId: cost.id, sheet: '成本', rows: [{ from: 4, to: 4 }],
  });
  expect(retryAttachmentReadScope(extra, attachments, quoteClause, answers)).toEqual({ fileId: extra.id, excluded: true });
});

it('does not replace the legacy one-workbook scope correction with a multi-workbook challenge', () => {
  const source = '收到原件后，请只读取 报价.xlsx 工作表「报价」第 2 至第 4 行。';
  const answers = [answered('upload', '请只读取 报价.xlsx 工作表「报价」第 5 行。', [quote.id])];
  const scope = requestedTaskAttachmentScope([quote], source, answers);
  expect(scope.multiWorkbook).toBeUndefined();
  expect(scope.scopeCorrection).toEqual({
    sourceQuestionId: 'upload', fileId: quote.id, kind: 'worksheet', allowed: [{ from: 2, to: 4 }],
  });
});

const originalBoth = '请只读取 报价.xlsx 工作表「报价」第 2 至第 4 行。' + costClause;
const disjointQuote = '请只读取 报价.xlsx 工作表「报价」第 5 行。';
const bothUploaded = answered('both-source', disjointQuote + costClause, [quote.id, cost.id]);
const correction = { sourceQuestionId: bothUploaded.id, fileId: quote.id, kind: 'worksheet' as const };

it('narrows the original workbook bound with an exact supplemental correction and keeps the other workbook', () => {
  const waiting = requestedTaskAttachmentScope([quote, cost], originalBoth, [bothUploaded]);
  expect(waiting.scopeCorrection).toEqual({ ...correction, allowed: [{ from: 2, to: 4 }] });
  expect(waiting.multiWorkbook?.blockedWorkbookIds.has(quote.id)).toBe(true);
  const reply = { ...answered('corrected', '第 3 行'), attachmentScopeCorrection: correction };
  const resolved = requestedTaskAttachmentScope([quote, cost], originalBoth, [bothUploaded, reply]);
  expect(resolved.scopeCorrection).toBeUndefined();
  expect(resolved.multiWorkbook?.challenges).toEqual([]);
  expect([...resolved.multiWorkbook!.byFile.values()]).toEqual([
    { fileId: quote.id, worksheet: '报价', rows: [{ from: 3, to: 3 }] },
    { fileId: cost.id, worksheet: '成本', rows: [{ from: 4, to: 4 }] },
  ]);
  expect(retryAttachmentReadScope(quote, [quote, cost], originalBoth, [bothUploaded, reply])).toEqual({
    fileId: quote.id, sheet: '报价', rows: [{ from: 3, to: 3 }],
  });
});

it.each([
  ['第 5 行', correction],
  ['第 3 行', { ...correction, sourceQuestionId: 'different-upload' }],
  ['第 3 行', { ...correction, fileId: cost.id }],
  ['全部', correction],
])('keeps the workbook blocked for a bad supplemental correction (%s)', (answer, binding) => {
  const reply = { ...answered('incorrect', answer), attachmentScopeCorrection: binding };
  const scope = requestedTaskAttachmentScope([quote, cost], originalBoth, [bothUploaded, reply]);
  expect(scope.scopeCorrection).toEqual({ ...correction, allowed: [{ from: 2, to: 4 }] });
  expect(scope.multiWorkbook?.blockedWorkbookIds.has(quote.id)).toBe(true);
  expect(scope.multiWorkbook?.byFile.get(quote.id)).toBeUndefined();
  expect(scope.multiWorkbook?.byFile.get(cost.id)?.rows).toEqual([{ from: 4, to: 4 }]);
});

it('does not use one correction for multiple disjoint clauses in the same answer and file', () => {
  const ambiguous = { ...bothUploaded, answer: disjointQuote + '请只读取 报价.xlsx 工作表「报价」第 6 行。' };
  const reply = { ...answered('ambiguous-correction', '第 3 行'), attachmentScopeCorrection: correction };
  const scope = requestedTaskAttachmentScope([quote, cost], originalBoth, [ambiguous, reply]);
  expect(scope.scopeCorrection).toBeUndefined();
  expect(scope.multiWorkbook?.challenges).toHaveLength(2);
  expect(scope.multiWorkbook?.blockedWorkbookIds.has(quote.id)).toBe(true);
  expect([...scope.multiWorkbook!.byFile.keys()]).toEqual([cost.id]);
});

it.each([costClause, '请只读取 报价.xlsx 工作表「报价」。' + costClause])(
  'does not invent a prior row range from contradictory supplemental clauses (%s)', original => {
  const answer = answered('only-supplement', quoteClause + disjointQuote, [quote.id]);
  const scope = requestedTaskAttachmentScope([quote, cost], original, [answer]);
  expect(scope.scopeCorrection).toBeUndefined();
  expect(scope.multiWorkbook?.challenges).toMatchObject([{ fileId: quote.id, reason: 'disjoint_rows' }]);
  expect([...scope.multiWorkbook!.byFile.keys()]).toEqual([cost.id]);
});

it('fails closed when separate conflicting worksheet clauses had no legacy binding', () => {
  const scope = requestedTaskAttachmentScope([quote], quoteClause + '请只读取 报价.xlsx 工作表「内部」第 5 行。');
  expect(scope.worksheet).toBeUndefined();
  expect(scope.multiWorkbook?.challenges).toMatchObject([{ kind: 'conflict', fileId: quote.id, reason: 'different_worksheet' }]);
  expect([...scope.multiWorkbook!.blockedWorkbookIds]).toEqual([quote.id]);
  expect(scopedAttachmentTaskSteps([worksheetRead('old', quote.id, '报价', 2)], scope.pdfRanges, scope.worksheet,
    scope.allowedFiles, scope.excludedFileIds, scope.multiWorkbook)).toEqual([]);
});

it('keeps a missing independently named workbook visible as a challenge', () => {
  const instructions = quoteClause + '请只读取 未提供.xlsx 工作表「报价」第 5 行。';
  const scope = requestedTaskAttachmentScope([quote], instructions);
  expect(scope.worksheet).toBeUndefined();
  expect(scope.multiWorkbook?.challenges).toMatchObject([{ kind: 'file', key: 'original:1:file', candidateIds: [] }]);
  expect([...scope.multiWorkbook!.byFile.keys()]).toEqual([quote.id]);
});

it('honours global exclusions without treating a pending workbook choice as global exclusion', () => {
  const answers = [answered('new', costClause, [cost.id])];
  const limited = requestedTaskAttachmentScope([quote, cost], quoteClause + '不要读取其他附件。', answers);
  expect([...limited.allowedFiles!]).toEqual([quote.id]);
  expect([...limited.multiWorkbook!.byFile.keys()]).toEqual([quote.id]);
  expect([...limited.multiWorkbook!.blockedWorkbookIds]).toEqual([]);
  expect(retryAttachmentReadScope(cost, [quote, cost], quoteClause + '不要读取其他附件。', answers)).toEqual({
    fileId: cost.id, excluded: true,
  });
  const alias = workbook('alias', quote.name);
  const pending = requestedTaskAttachmentScope([quote, alias, cost], quoteClause + costClause + '不要读取其他附件。');
  expect(pending.multiWorkbook?.challenges).toMatchObject([{ kind: 'file', candidateIds: [quote.id, alias.id] }]);
  expect([...pending.allowedFiles!].sort()).toEqual([alias.id, cost.id, quote.id].sort());
  expect([...pending.multiWorkbook!.blockedWorkbookIds]).toEqual([quote.id, alias.id]);
  const none = requestedTaskAttachmentScope([quote, cost], quoteClause + costClause + '不要读取任何附件。');
  expect(none.multiWorkbook).toBeUndefined();
  expect(none.allowedFiles?.size).toBe(0);
});

it('keeps the PDF bound and explicitly resolved workbook choices independent', () => {
  const alias = workbook('alias', quote.name), pdf = { id: 'pdf', name: '说明.pdf', mimeType: 'application/pdf', size: 100 };
  const attachments = [quote, alias, cost, pdf];
  const instructions = quoteClause + costClause + '请只读取 说明.pdf 第 2 页。';
  const choices = new Map([['original:0:file', alias.id]]);
  const scope = requestedTaskAttachmentScope(attachments, instructions, [], [], choices);
  expect(scope.pdfRanges.get(pdf.id)).toEqual({ from: 2, to: 2 });
  expect(scope.multiWorkbook?.challenges).toEqual([]);
  expect(retryAttachmentReadScope(pdf, attachments, instructions, [], [], choices)).toEqual({
    fileId: pdf.id, pages: { from: 2, to: 2 },
  });
  expect(retryAttachmentReadScope(alias, attachments, instructions, [], [], choices)).toEqual({
    fileId: alias.id, sheet: '报价', rows: [{ from: 2, to: 2 }],
  });
  expect(retryAttachmentReadScope(quote, attachments, instructions, [], [], choices)).toEqual({ fileId: quote.id, excluded: true });
});
