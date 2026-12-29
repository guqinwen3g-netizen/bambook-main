/**
 * P1-4 inspection standards (backlog sup35 / sup36).
 * - Garment production: AQL single sampling, normal inspection, general level II (ISO 2859-1 / GB/T 2828.1).
 *   Defects are classified critical / major / minor; critical is zero-tolerance, major and minor use their own AQL.
 * - Fabric: four-point system (ASTM D5430), points per 100 square yards = points × 3600 ÷ (inspected yards × width inches);
 *   plus the lab results that decide acceptance (shade, shrinkage, colourfastness).
 * The reported conclusion must agree with the sampling outcome; a reject outcome cannot be filed as a pass.
 */
import { MistCommandError } from './mistWorkspacePure';

const fail = (message: string): never => { throw new MistCommandError('VALIDATION', message, 422); };
/** Development fabric facts retain measured values and original units, without a garment tolerance model. */
export function normalizeFabricQcMeasurements(input: unknown): Array<{property:string;actual:number;unit:string}> {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 200) return fail('面料实测最多支持200行');
  return input.map(row => {
    if (!row || typeof row.actual !== 'number' || !Number.isFinite(row.actual) || row.actual < 0) return fail('面料实测须为有限非负数');
    if (typeof row.property !== 'string' || !row.property.trim() || row.property.length > 120) return fail('实测项目未填写或格式无效');
    if (typeof row.unit !== 'string' || !row.unit.trim() || row.unit.length > 120) return fail('实测单位未填写或格式无效');
    return { property: row.property.trim(), actual: row.actual, unit: row.unit.trim() };
  });
}
// Lot size → sample size code letter, general inspection level II.
const LOT_LETTERS: Array<[number, string]> = [[8, 'A'], [15, 'B'], [25, 'C'], [50, 'D'], [90, 'E'], [150, 'F'], [280, 'G'], [500, 'H'], [1200, 'J'], [3200, 'K'], [10000, 'L'], [35000, 'M'], [150000, 'N'], [500000, 'P'], [Infinity, 'Q']];
const SAMPLE_SIZE: Record<string, number> = { A: 2, B: 3, C: 5, D: 8, E: 13, F: 20, G: 32, H: 50, J: 80, K: 125, L: 200, M: 315, N: 500, P: 800, Q: 1250, R: 2000 };
const LETTERS = Object.keys(SAMPLE_SIZE);
export const AQL_LEVELS = ['0.65', '1.0', '1.5', '2.5', '4.0', '6.5'] as const;
export type AqlLevel = typeof AQL_LEVELS[number];
/**
 * Master table II-A, single normal sampling (ISO 2859-1 / GB/T 2828.1). Each AQL column starts at the row holding 0/1
 * (FIRST_LETTER), followed by ↑ at offset 1 (back to row 0: 0/1), ↓ at offset 2 (down to row 3: 1/2), and then
 * 1/2, 2/3, 3/4, 5/6, 7/8, 10/11, 14/15, 21/22. Rows above the first plan carry ↓ (use row 0, 100% inspection when
 * that sample size reaches the lot); rows past 21/22 carry ↑ (use the last plan above).
 */
const AC_BY_ROW: number[] = [0, 0, 1, 1, 2, 3, 5, 7, 10, 14, 21];
const FIRST_LETTER: Record<AqlLevel, string> = { '0.65': 'F', '1.0': 'E', '1.5': 'D', '2.5': 'C', '4.0': 'B', '6.5': 'A' };

export type AqlPlan = { lotSize: number; letter: string; sampleSize: number; aql: AqlLevel; accept: number; reject: number };
/** Plan for one AQL read on a given code-letter row; bidirectional arrow cells resolve to the exact row and letter they point at. */
function planAtRow(letterIndex: number, lotSize: number, aql: AqlLevel): AqlPlan {
  const first = LETTERS.indexOf(FIRST_LETTER[aql]), lastRow = Math.min(AC_BY_ROW.length - 1, LETTERS.length - 1 - first);
  const raw = letterIndex - first;
  // raw <= 0: ↓ to row 0 (0/1); raw === 1: ↑ back to row 0 (0/1); raw === 2: ↓ to row 3 (1/2); raw > lastRow: ↑ to lastRow (21/22).
  const row = raw <= 1 ? 0 : raw === 2 ? Math.min(3, lastRow) : Math.min(raw, lastRow);
  const letter = LETTERS[first + row], accept = AC_BY_ROW[row];
  return { lotSize, letter, sampleSize: Math.min(SAMPLE_SIZE[letter], lotSize), aql, accept, reject: accept + 1 };
}
/** Single normal sampling plan for one AQL at general inspection level II. */
export function aqlPlan(lotSize: number, aql: AqlLevel): AqlPlan {
  if (!Number.isSafeInteger(lotSize) || lotSize < 2) fail('批量须为 2 以上的整数');
  if (!(AQL_LEVELS as readonly string[]).includes(aql)) fail('AQL 等级无效');
  return planAtRow(LETTERS.indexOf(LOT_LETTERS.find(([max]) => lotSize <= max)![1]), lotSize, aql);
}

export type AqlInspection = { lotSize: number; majorAql: AqlLevel; minorAql: AqlLevel; inspected: number; critical: number; major: number; minor: number; defects: string };
export type AqlOutcome = { letter: string; major: AqlPlan; minor: AqlPlan; sampleSize: number; result: 'pass' | 'reject'; reasons: string[] };
export function aqlOutcome(input: AqlInspection): AqlOutcome {
  const own = [aqlPlan(input.lotSize, input.majorAql), aqlPlan(input.lotSize, input.minorAql)];
  // One sample serves both classes: start from the larger code letter and resolve both AQLs with Table II-A arrows
  // until reaching a fixed point (handling downward arrow cascades when the larger row hits a ↓ cell on the other AQL).
  let letterIndex = Math.max(...own.map(plan => LETTERS.indexOf(plan.letter)));
  let major = planAtRow(letterIndex, input.lotSize, input.majorAql), minor = planAtRow(letterIndex, input.lotSize, input.minorAql);
  while (true) {
    const nextIndex = Math.max(letterIndex, LETTERS.indexOf(major.letter), LETTERS.indexOf(minor.letter));
    if (nextIndex === letterIndex) break;
    letterIndex = nextIndex;
    major = planAtRow(letterIndex, input.lotSize, input.majorAql);
    minor = planAtRow(letterIndex, input.lotSize, input.minorAql);
  }
  const letter = LETTERS[letterIndex], sampleSize = Math.max(major.sampleSize, minor.sampleSize), reasons: string[] = [];
  if (input.critical > 0) reasons.push(`致命缺陷 ${input.critical} 件（零容忍）`);
  if (input.major >= major.reject) reasons.push(`严重缺陷 ${input.major} 件 ≥ 拒收数 ${major.reject}`);
  if (input.minor >= minor.reject) reasons.push(`轻微缺陷 ${input.minor} 件 ≥ 拒收数 ${minor.reject}`);
  return { letter, major, minor, sampleSize, result: reasons.length ? 'reject' : 'pass', reasons };
}
const count = (value: unknown, label: string) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fail(`${label}须为非负整数`);
export function normalizeAql(input: unknown): AqlInspection {
  if (!input || typeof input !== 'object') return fail('AQL 抽样记录格式无效');
  const v = input as Record<string, unknown>;
  const row: AqlInspection = { lotSize: count(v.lotSize, '批量'), majorAql: v.majorAql as AqlLevel, minorAql: v.minorAql as AqlLevel, inspected: count(v.inspected, '实际抽检件数'), critical: count(v.critical, '致命缺陷'), major: count(v.major, '严重缺陷'), minor: count(v.minor, '轻微缺陷'), defects: typeof v.defects === 'string' ? v.defects.trim().slice(0, 2000) : '' };
  const outcome = aqlOutcome(row);
  if (row.inspected < outcome.sampleSize) fail(`按批量 ${row.lotSize} 须至少抽检 ${outcome.sampleSize} 件（实际 ${row.inspected} 件）`);
  if (row.inspected > row.lotSize) fail('抽检件数不能超过批量');
  if (row.critical + row.major + row.minor > 0 && !row.defects) fail('请写明缺陷内容与部位');
  return row;
}

/** Four-point system: each roll's inspected length and the points given (1–4 per defect, max 4 per linear yard). */
export type FabricRoll = { roll: string; dyeLot?: string; yards: number; points: number };
export type FabricLab = { shade?: string; shrinkageWarp?: number; shrinkageWeft?: number; colourfastness?: string };
export type FabricInspection = { widthInches: number; limit: number; rolls: FabricRoll[]; lab: FabricLab };
export type GarmentCheckStatus = 'pass' | 'fail' | 'na';
export type GarmentPackagingChecks = { packaging?: GarmentCheckStatus; labelling?: GarmentCheckStatus; needleDetection?: GarmentCheckStatus; note?: string };
export type FabricOutcome = { totalYards: number; totalPoints: number; pointsPer100: number; rejectedRolls: string[]; result: 'pass' | 'reject'; reasons: string[] };
const round2 = (n: number) => Math.round(n * 100) / 100;
export function pointsPer100(points: number, yards: number, widthInches: number): number {
  if (!Number.isFinite(points) || points < 0) fail('扣分须为非负有限数');
  if (!Number.isFinite(yards) || yards <= 0) fail('验布码数须为大于零的有限数');
  if (!Number.isFinite(widthInches) || widthInches <= 0) fail('有效门幅（英寸）须为大于零的有限数');
  const score = round2(points * 3600 / (yards * widthInches));
  if (!Number.isFinite(score)) fail('验布计分超出有效范围');
  return score;
}
export function fabricOutcome(input: FabricInspection): FabricOutcome {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Number.isFinite(input.widthInches) || input.widthInches <= 0) fail('有效门幅（英寸）须为大于零的有限数');
  if (!Number.isFinite(input.limit) || input.limit <= 0) fail('允收分数须为大于零的有限数');
  if (!Array.isArray(input.rolls) || !input.rolls.length) fail('请逐卷登记验布结果');
  for (const r of input.rolls) {
    if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.roll !== 'string') {
      fail('验布卷明细格式无效');
    }
    pointsPer100(r.points, r.yards, input.widthInches);
  }
  const rawTotalYards = input.rolls.reduce((n, r) => n + r.yards, 0);
  const totalYards = round2(rawTotalYards), totalPoints = input.rolls.reduce((n, r) => n + r.points, 0);
  const rejectedRolls = input.rolls.filter(r => pointsPer100(r.points, r.yards, input.widthInches) > input.limit).map(r => r.roll);
  const per100 = pointsPer100(totalPoints, rawTotalYards, input.widthInches), reasons: string[] = [];
  if (per100 > input.limit) reasons.push(`整批 ${per100} 分/100 平方码 > 允收 ${input.limit}`);
  if (rejectedRolls.length) reasons.push(`超分卷：${rejectedRolls.join('、')}`);
  return { totalYards, totalPoints, pointsPer100: per100, rejectedRolls, result: reasons.length ? 'reject' : 'pass', reasons };
}
const positive = (value: unknown, label: string, max = 1e6) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max ? value : fail(`${label}须为大于零的数`);
export function normalizeFabricInspection(input: unknown): FabricInspection {
  if (!input || typeof input !== 'object') return fail('验布记录格式无效');
  const v = input as Record<string, unknown>;
  if (!Array.isArray(v.rolls) || !v.rolls.length || v.rolls.length > 500) fail('请逐卷登记验布结果，最多 500 卷');
  const rolls = (v.rolls as unknown[]).map((raw, i) => {
    const r = (raw || {}) as Record<string, unknown>, yards = positive(r.yards, `第 ${i + 1} 卷验布码数`, 10000), points = count(r.points, `第 ${i + 1} 卷扣分`);
    if (points > Math.ceil(yards) * 4) fail(`第 ${i + 1} 卷扣分超过每码最多 4 分`);
    const roll = typeof r.roll === 'string' && r.roll.trim() ? r.roll.trim().slice(0, 60) : fail(`第 ${i + 1} 卷请填写卷号`);
    const dyeLot = typeof r.dyeLot === 'string' && r.dyeLot.trim() ? r.dyeLot.trim().slice(0, 60) : undefined;
    return { roll, ...(dyeLot ? { dyeLot } : {}), yards, points };
  });
  if (new Set(rolls.map(r => r.roll)).size !== rolls.length) fail('卷号不能重复');
  const lab = (v.lab || {}) as Record<string, unknown>, shrink = (value: unknown, label: string) => value === undefined || value === null || value === '' ? undefined : typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 30 ? value : fail(`${label}须在 ±30% 以内`);
  const textOf = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : undefined;
  return { widthInches: positive(v.widthInches, '有效门幅（英寸）', 200), limit: positive(v.limit, '允收分数', 100), rolls,
    lab: Object.fromEntries(Object.entries({ shade: textOf(lab.shade), shrinkageWarp: shrink(lab.shrinkageWarp, '经向缩率'), shrinkageWeft: shrink(lab.shrinkageWeft, '纬向缩率'), colourfastness: textOf(lab.colourfastness) }).filter(([, x]) => x !== undefined)) as FabricLab };
}
/** A filed conclusion cannot be better than what the recorded sampling shows. */
export function assertConclusionMatches(result: 'pass' | 'conditional' | 'reject', outcome: { result: 'pass' | 'reject'; reasons: string[] }): void {
  if (outcome.result === 'reject' && result !== 'reject') fail(`抽检结果不合格（${outcome.reasons.join('；')}），结论须为不通过；客户接受请走让步接收`);
}
const CHECK_VALUES: GarmentCheckStatus[] = ['pass', 'fail', 'na'];
export function normalizeGarmentChecks(input: unknown): GarmentPackagingChecks | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'object') return fail('成衣包装与标牌核查格式无效');
  const v = input as Record<string, unknown>;
  const pick = (raw: unknown, label: string): GarmentCheckStatus | undefined => {
    if (raw === undefined || raw === null || raw === '') return undefined;
    if (typeof raw === 'string' && CHECK_VALUES.includes(raw as GarmentCheckStatus)) return raw as GarmentCheckStatus;
    return fail(`${label}结论无效`);
  };
  const packaging = pick(v.packaging, '包装与唛头');
  const labelling = pick(v.labelling, '洗水标 / 吊牌');
  const needleDetection = pick(v.needleDetection, '检针 / 金属检测');
  const note = typeof v.note === 'string' && v.note.trim() ? v.note.trim().slice(0, 500) : undefined;
  if (!packaging && !labelling && !needleDetection && !note) return undefined;
  return { ...(packaging ? { packaging } : {}), ...(labelling ? { labelling } : {}), ...(needleDetection ? { needleDetection } : {}), ...(note ? { note } : {}) };
}
