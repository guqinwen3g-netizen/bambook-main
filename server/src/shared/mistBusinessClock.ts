/** Internal scenario metadata. Customer settings commands cannot enable or edit this field. */
export type MistBusinessClock = { mode: 'fixed'; at: string; timezone: 'Asia/Shanghai' };
const SHANGHAI_DAY_FORMAT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Business date only: the same Shanghai day on server and browser, independent of host timezone. */
export function mistBusinessDate(instant: string | Date): string {
 const parts = SHANGHAI_DAY_FORMAT.formatToParts(new Date(instant));
 const part = (key: string) => parts.find(value => value.type === key)!.value;
 return `${part('year')}-${part('month')}-${part('day')}`;
}
/** Plain calendar day (YYYY-MM-DD): exists in the Gregorian calendar. No timezone involved. */
export function isCalendarDay(value: unknown): value is string {
 if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
 const [y, m, d] = value.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d));
 return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
/** 业务时间下界：上海业务日 2000-01-01 00:00:00+08:00（= 1999-12-31T16:00:00.000Z）。 */
export const MIN_MIST_BUSINESS_TIMESTAMP = Date.UTC(1999, 11, 31, 16, 0, 0);
const STRICT_BUSINESS_INSTANT_RE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-](\d{2}):(\d{2}))?)?$/;
/**
 * 严格白名单解析业务时间，拦截 V8 `Date.parse` 的静默滚日、非标准前缀与异常时区偏移。
 * - 纯 `YYYY-MM-DD` 按 UTC 零点解析；无时区后缀的 `YYYY-MM-DD[T ]HH:mm...` 维持原 `Date.parse`（空格转 `T`）语义。
 * - 下界对齐上海业务日 `2000-01-01 00:00+08:00`（`1999-12-31T16:00:00.000Z`）。
 */
export function parseStrictBusinessInstant(value: unknown): number | null {
 if (typeof value !== 'string') return null;
 const match = STRICT_BUSINESS_INSTANT_RE.exec(value);
 if (!match) return null;
 const [, day, hh, mm, ss, , tz, tzH, tzM] = match;
 if (!isCalendarDay(day)) return null;
 if (hh !== undefined) {
  const hour = Number(hh), minute = Number(mm), second = ss === undefined ? 0 : Number(ss);
  if (hour > 23 || minute > 59 || second > 59) return null;
 }
 if (tz && tz !== 'Z') {
  const offsetHour = Number(tzH), offsetMinute = Number(tzM);
  if (offsetMinute > 59) return null;
  const totalMinutes = (tz[0] === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute);
  if (totalMinutes < -720 || totalMinutes > 840) return null;
 }
 const stamp = Date.parse(value.includes(' ') ? value.replace(' ', 'T') : value);
 return Number.isFinite(stamp) && stamp >= MIN_MIST_BUSINESS_TIMESTAMP ? stamp : null;
}
/** Calendar arithmetic on a plain day; the result is still a plain day, not an instant. */
export function shiftCalendarDay(day: string, days: number): string {
 const [y, m, d] = day.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d + days));
 return `${String(t.getUTCFullYear()).padStart(4, '0')}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}
export function mistBusinessInstant(state: {settings?: {businessClock?: MistBusinessClock}} | null | undefined, actual: string): string {
 const clock=state?.settings?.businessClock;
 if(clock?.mode!=='fixed'||clock.timezone!=='Asia/Shanghai'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(clock.at))return actual;
 const date=new Date(clock.at);
 return Number.isFinite(date.getTime())&&date.toISOString()===clock.at?clock.at:actual;
}

/** One-time alignment of this fictional scenario. Identifiers, money, files and real audit history are preserved. */
export function alignMistScenarioTime<T extends {settings: {businessClock?: MistBusinessClock}}>(state:T, fixedAt:string):T {
 const checked=mistBusinessInstant({settings:{businessClock:{mode:'fixed',at:fixedAt,timezone:'Asia/Shanghai'}}},'');
 if(!checked)throw new Error('Invalid fixed business instant');
 if(state.settings.businessClock?.at===fixedAt)return structuredClone(state);
 if(state.settings.businessClock)throw new Error('An aligned scenario must not be shifted twice');
 const next=structuredClone(state), targetDay=fixedAt.slice(0,10);
 // Original operating scene was anchored on October 19; closed January–September history remains historical.
 const deltaDays=(Date.parse(targetDay+'T00:00:00Z')-Date.parse('2026-10-19T00:00:00Z'))/86400000;
 const deltaInstant=Date.parse(fixedAt)-Date.parse('2026-10-19T23:59:59.999+08:00');
 const walk=(value:unknown,key=''):unknown=>{
  if(['events','files','email','businessClock','companyBaseline','demoSeed'].includes(key))return value;
  if(typeof value==='string'&&value>='2026-10-01'){
   if(/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value)))return shiftCalendarDay(value,deltaDays);
   if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)&&Number.isFinite(Date.parse(value)))return new Date(Date.parse(value)+deltaInstant).toISOString();
  }
  if(Array.isArray(value))return value.map(item=>walk(item,key));
  if(value&&typeof value==='object')for(const [child,item]of Object.entries(value))(value as Record<string,unknown>)[child]=walk(item,child);
  return value;
 };
 walk(next);next.settings.businessClock={mode:'fixed',at:fixedAt,timezone:'Asia/Shanghai'};return next;
}

/** 按既有最大序号续号（不按条数计，补零位数不同的旧号也能识别）。 */
export function nextSerialCode(head: string, codes: Iterable<string | undefined>, width = 4): string {
  let max = 0;
  for (const code of codes) {
    if (!code || !code.startsWith(head)) continue;
    const tail = code.slice(head.length);
    if (/^\d+$/.test(tail)) max = Math.max(max, Number(tail));
  }
  return head + String(max + 1).padStart(width, '0');
}

/** 业务年度编号：`PREFIX-YYYY-0001`，年份取上海业务日。 */
export function nextBusinessCode(prefix: string, codes: Iterable<string | undefined>, now: string, width = 4): string {
  return nextSerialCode(`${prefix}-${mistBusinessDate(now).slice(0, 4)}-`, codes, width);
}

/** 精简年度主单编号：`PREFIX-YY-001`（默认 3 位，年份取上海业务日后两位）。 */
export function nextYearCode(prefix: string, codes: Iterable<string | undefined>, now: string, width = 3): string {
  const yy = mistBusinessDate(now).slice(2, 4);
  return nextSerialCode(`${prefix}-${yy}-`, codes, width);
}

/** 月度高频流转编号：`PREFIX-YYMM-001`（默认 3 位，年月取上海业务日）。 */
export function nextMonthCode(prefix: string, codes: Iterable<string | undefined>, now: string, width = 3): string {
  const yymm = mistBusinessDate(now).slice(2, 7).replace('-', '');
  return nextSerialCode(`${prefix}-${yymm}-`, codes, width);
}

/** 日度资金流水编号：`PREFIX-YYMMDD-01`（默认 2 位，日期取上海业务日）。 */
export function nextDayCode(prefix: string, codes: Iterable<string | undefined>, now: string, width = 2): string {
  const yymmdd = mistBusinessDate(now).slice(2, 10).replace(/-/g, '');
  return nextSerialCode(`${prefix}-${yymmdd}-`, codes, width);
}
