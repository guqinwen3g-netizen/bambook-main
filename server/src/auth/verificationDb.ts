/**
 * verificationDb.ts — 验证码落库版 VerificationStore（B5-1 持久化）。
 *
 * 与 createVerificationStore（内存版）接口/语义等价（cooldown、每小时限次、
 * 尝试上限、TTL、sha256 哈希），但状态存 `UserVerificationCode` 表：
 *   - 后端重启不丢码（此前重启 = 全部验证码失效，注册流程断）；
 *   - 多实例部署可用（进程内存 Map 在多实例下互不相通）。
 * 同邮箱同用途仅一条活跃码（@@unique([email,purpose])，重发即覆盖）——与内存版「键覆盖」一致。
 */
import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { VerificationPurpose, VerificationStore, IssueResult, VerifyResult } from './verification';

export interface DbVerificationStoreOptions {
  prisma: PrismaClient;
  codeTtlMs?: number;
  cooldownMs?: number;
  maxPerHour?: number;
  maxAttempts?: number;
  /** 进程内滑动窗口最大跟踪键数（防内存泄漏，默认 10000）。 */
  maxTrackedKeys?: number;
  /** 注入时钟（测试用）。 */
  now?: () => number;
}

const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_MAX_TRACKED_KEYS = 10_000;

function hashCode(code: string): string {
  return crypto.createHash('sha256').update(code).digest('hex');
}

function hashesEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateCode(): string {
  const buf = crypto.randomBytes(4);
  const num = buf.readUInt32BE(0) % 1_000_000;
  return num.toString().padStart(6, '0');
}

export function createDbVerificationStore(options: DbVerificationStoreOptions): VerificationStore {
  const prisma = options.prisma;
  const codeTtlMs = options.codeTtlMs ?? 10 * 60 * 1000;
  const cooldownMs = options.cooldownMs ?? 60 * 1000;
  const maxPerHour = Math.max(1, Math.floor(options.maxPerHour ?? 5));
  const maxAttempts = options.maxAttempts ?? 5;
  const maxTrackedKeys = Math.max(1, Math.floor(options.maxTrackedKeys ?? DEFAULT_MAX_TRACKED_KEYS));
  const clock = options.now ?? (() => Date.now());

  // UserVerificationCode 有 @@unique([email, purpose]) 约束，每次重发 upsert 覆盖同一行，
  // 单靠 prisma.count() 永远 <= 1；因此用有界内存滑动窗口记录同邮箱同用途 1 小时内的发送时间，
  // 并结合库内现有行的 issuedAt，在单机运行期与重启后首条记录下均保证每小时上限与冷却生效。
  const hourlyHistory = new Map<string, number[]>();

  const historyKey = (mail: string, purpose: VerificationPurpose) => `${purpose}:${mail}`;

  function pruneHistory(key: string, at: number): number[] {
    const existing = hourlyHistory.get(key);
    if (!existing) return [];
    const kept = existing.filter((ts) => at - ts < HOUR_MS);
    if (kept.length === 0) hourlyHistory.delete(key);
    else hourlyHistory.set(key, kept);
    return kept;
  }

  function evictHistoryIfNeeded(at: number, protectKey: string): void {
    if (hourlyHistory.size <= maxTrackedKeys) return;
    for (const [k, list] of hourlyHistory) {
      if (k === protectKey) continue;
      if (list.length === 0 || at - list[list.length - 1] >= HOUR_MS) {
        hourlyHistory.delete(k);
      }
    }
    if (hourlyHistory.size <= maxTrackedKeys) return;
    for (const k of hourlyHistory.keys()) {
      if (hourlyHistory.size <= maxTrackedKeys) break;
      if (k === protectKey) continue;
      hourlyHistory.delete(k);
    }
  }

  async function loadActive(email: string, purpose: VerificationPurpose) {
    return prisma.userVerificationCode.findUnique({
      where: { email_purpose: { email: email.toLowerCase(), purpose } },
    });
  }

  return {
    async issueCode(email, purpose): Promise<IssueResult> {
      const mail = email.toLowerCase();
      const now = clock();
      const k = historyKey(mail, purpose);
      const existing = await loadActive(mail, purpose);
      let recentTimestamps = pruneHistory(k, now);

      // 若进程刚重启导致内存窗口为空，但库内已有 1 小时内发送记录，将其纳入窗口计数
      if (recentTimestamps.length === 0 && existing && now - existing.issuedAt.getTime() < HOUR_MS) {
        recentTimestamps = [existing.issuedAt.getTime()];
        hourlyHistory.set(k, recentTimestamps);
      }

      const dbIssuedAt = existing ? existing.issuedAt.getTime() : 0;
      const memIssuedAt = recentTimestamps.length > 0 ? recentTimestamps[recentTimestamps.length - 1] : 0;
      const lastIssuedAt = Math.max(dbIssuedAt, memIssuedAt);

      if (lastIssuedAt > 0 && now - lastIssuedAt < cooldownMs) {
        const retryAfterMs = cooldownMs - (now - lastIssuedAt);
        return {
          ok: false,
          error: 'COOLDOWN',
          message: `验证码已发送，请 ${Math.ceil(retryAfterMs / 1000)} 秒后再试。`,
          retryAfterMs,
        };
      }

      if (recentTimestamps.length >= maxPerHour) {
        const oldest = recentTimestamps[0];
        const retryAfterMs = oldest !== undefined ? Math.max(oldest + HOUR_MS - now, 1000) : HOUR_MS;
        return {
          ok: false,
          error: 'RATE_LIMITED',
          message: `已达每小时最多 ${maxPerHour} 次发送上限，请稍后再试。`,
          retryAfterMs,
        };
      }

      const code = generateCode();
      const issuedAtDate = new Date(now);
      const expiresAtDate = new Date(now + codeTtlMs);
      // upsert：同邮箱同用途覆盖（语义=旧码立即作废）
      await prisma.userVerificationCode.upsert({
        where: { email_purpose: { email: mail, purpose } },
        create: {
          id: `vcode__${now.toString(36)}${crypto.randomBytes(3).toString('hex')}`,
          email: mail,
          purpose,
          codeHash: hashCode(code),
          issuedAt: issuedAtDate,
          expiresAt: expiresAtDate,
        },
        update: {
          codeHash: hashCode(code),
          issuedAt: issuedAtDate,
          expiresAt: expiresAtDate,
          attempts: 0,
          consumedAt: null,
        },
      });

      const nextHistory = [...recentTimestamps, now].slice(-maxPerHour);
      hourlyHistory.delete(k);
      hourlyHistory.set(k, nextHistory);
      evictHistoryIfNeeded(now, k);

      return { ok: true, code, expiresAt: expiresAtDate, cooldownMs };
    },

    async verifyCode(email, code, purpose): Promise<VerifyResult> {
      const mail = email.toLowerCase();
      const now = clock();
      const entry = await loadActive(mail, purpose);
      if (!entry || entry.consumedAt) {
        return { ok: false, error: 'CODE_NOT_FOUND', message: '请先发送验证码。' };
      }
      // 惰性清理：过期/耗尽尝试即删行（表保持小）
      if (entry.expiresAt.getTime() < now) {
        await prisma.userVerificationCode.delete({ where: { id: entry.id } }).catch(() => {});
        return { ok: false, error: 'CODE_EXPIRED', message: '验证码已过期，请重新发送。' };
      }
      if (entry.attempts >= maxAttempts) {
        await prisma.userVerificationCode.delete({ where: { id: entry.id } }).catch(() => {});
        return { ok: false, error: 'TOO_MANY_ATTEMPTS', message: '验证码错误次数过多，请重新发送。' };
      }
      const expectedHash = hashCode(code.trim());
      const ok = hashesEqual(entry.codeHash, expectedHash);
      if (!ok) {
        await prisma.userVerificationCode.update({
          where: { id: entry.id },
          data: { attempts: { increment: 1 } },
        }).catch(() => {});
        return { ok: false, error: 'CODE_MISMATCH', message: `验证码错误（剩余 ${Math.max(0, maxAttempts - entry.attempts - 1)} 次机会）。` };
      }

      // 原子一次性消费：以精确条件 deleteMany 并严格校验 count === 1，彻底阻断并发重放 TOCTOU。
      const consumeWhere = {
        id: entry.id,
        email: mail,
        purpose,
        codeHash: expectedHash,
        consumedAt: null,
        expiresAt: { gte: new Date(now) },
        attempts: { lt: maxAttempts },
      };
      const consumed = typeof (prisma.userVerificationCode as any).deleteMany === 'function'
        ? await prisma.userVerificationCode.deleteMany({ where: consumeWhere })
        : await prisma.userVerificationCode
            .delete({ where: { id: entry.id } })
            .then(() => ({ count: 1 }))
            .catch(() => ({ count: 0 }));

      if (!consumed || consumed.count !== 1) {
        return { ok: false, error: 'CODE_NOT_FOUND', message: '验证码无效或已使用，请重新发送。' };
      }
      return { ok: true };
    },

    async hasActiveCode(email, purpose): Promise<boolean> {
      const entry = await loadActive(email.toLowerCase(), purpose);
      return !!entry && !entry.consumedAt && entry.expiresAt.getTime() > clock();
    },
  };
}
