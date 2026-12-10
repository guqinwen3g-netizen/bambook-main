/**
 * secretPolicy.ts — 服务端密钥强度策略
 *
 * ## 为什么需要
 *
 * 原生产断言只校验「JWT_SECRET 有没有设」：
 *   `if (NODE_ENV === 'production' && !secret) throw ...`
 *
 * 这挡得住「忘了配」，挡不住**照抄模板**：
 * `server/.env.example` 里写的是 `JWT_SECRET="replace-with-a-long-random-secret"`，
 * 而这个 example 文件**是已跟踪、会随公开仓库发布的**。谁照抄一份不改，
 * 断言就会放行——于是整个系统的 JWT 签名密钥变成一个人人可查的常量，
 * 任何人都能给自己签一个任意 userId / roles 的 token，等于完全绕过登录。
 *
 * 同理，代码里的兜底默认值 `change-me-in-production-at-least-32-chars`
 * 也在公开仓库里（且被十几个测试文件引用），一旦被当成配置值写入 env，性质相同。
 *
 * 因此策略从「有没有」升级为「是不是已知公开值 / 是否过短」。
 */

import path from 'node:path';

/**
 * 已知会出现在公开仓库或模板里的密钥值。
 * 命中即**致命**：签名密钥已公开，任何人可伪造 token。
 */
export const KNOWN_PUBLIC_JWT_SECRETS: ReadonlySet<string> = new Set([
  'change-me-in-production-at-least-32-chars',
  'replace-with-a-long-random-secret',
  'replace-with-a-32-plus-char-random-secret',
  'replace-me',
  'secret',
  'changeme',
]);

/** 生产最低密钥长度（低于此值在生产为 fatal，非生产为 warn） */
export const MIN_RECOMMENDED_SECRET_LENGTH = 32;

export type SecretProblem = {
  level: 'fatal' | 'warn';
  message: string;
};

export type SecretPolicyOptions = {
  /** 显式覆盖生产判定；缺省读取 process.env.NODE_ENV === 'production'。 */
  production?: boolean;
};

/**
 * 评估一个 JWT 签名密钥是否可用。
 * 返回空数组 = 没问题。
 */
export function jwtSecretProblems(
  secret: string | undefined | null,
  options: SecretPolicyOptions = {},
): SecretProblem[] {
  const isProduction = options.production ?? process.env.NODE_ENV === 'production';
  const value = String(secret ?? '').trim();
  const problems: SecretProblem[] = [];

  if (!value) {
    // 保留英文原文：既有测试与运维检索都按 "JWT_SECRET is not configured" 匹配
    problems.push({ level: 'fatal', message: 'JWT_SECRET is not configured（未配置签名密钥）' });
    return problems;
  }

  if (KNOWN_PUBLIC_JWT_SECRETS.has(value)) {
    problems.push({
      level: 'fatal',
      message:
        'JWT_SECRET 仍是公开仓库/模板里的已知值（任何人都能查到，可伪造任意身份的 token）',
    });
  }

  if (value.length < MIN_RECOMMENDED_SECRET_LENGTH) {
    problems.push({
      level: isProduction ? 'fatal' : 'warn',
      message: isProduction
        ? `JWT_SECRET 长度 ${value.length} 低于生产最低要求 ${MIN_RECOMMENDED_SECRET_LENGTH} 位`
        : `JWT_SECRET 长度 ${value.length} 短于建议的 ${MIN_RECOMMENDED_SECRET_LENGTH}`,
    });
  }

  return problems;
}

export const hasFatalSecretProblem = (problems: SecretProblem[]): boolean =>
  problems.some((p) => p.level === 'fatal');

export type ProductionConfigProblem = {
  level: 'fatal' | 'warn';
  code: string;
  message: string;
};

export type ProductionConfigOptions = {
  /** 服务端代码根目录（用于识别目录是否误落在发布目录内部）。 */
  serverRoot?: string;
  /** 强制按生产口径评估（用于 production-init.ts 等运维脚本，即使未显式设 NODE_ENV=production）。 */
  forceProduction?: boolean;
  /** 是否要求 MIST_FILES_DIR 显式配置（production-init 为 true；standalone 未配且处于 release 目录时也为 fatal）。 */
  requireMistStorage?: boolean;
  /** 是否要求邮箱凭据密钥 MIST_MAIL_CREDENTIAL_KEY 必须配置（production-init 为 true）。 */
  requireMailCredentialKey?: boolean;
};

const TRUTHY_FLAG_RE = /^(1|true|yes|on)$/i;

export function isPathInsideDir(targetPath: string, parentDir: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function isReleaseDirectoryPath(targetPath: string): boolean {
  const normalized = targetPath.replace(/\\/g, '/');
  return /(?:^|\/)releases\/[^/]+(?:\/|$)/i.test(normalized)
    || /(?:^|\/)current\/server\/private(?:\/|$)/i.test(normalized);
}

/**
 * 校验生产持久化目录变量：
 * - 不能使用相对路径（cwd / release 切换会失联或写进发布目录）
 * - 不能落在发布目录（serverRoot 或 .../releases/...）内部（每次发版覆盖/丢失数据）
 */
export function validateProductionStoragePath(
  varName: string,
  rawValue: string | undefined,
  options: { serverRoot?: string; required?: boolean } = {},
): ProductionConfigProblem[] {
  const value = (rawValue ?? '').trim();
  const problems: ProductionConfigProblem[] = [];

  if (!value) {
    if (options.required) {
      problems.push({
        level: 'fatal',
        code: 'MISSING_STORAGE_DIR',
        message: `${varName} 未配置，生产环境必须显式指向发布目录之外的持久绝对路径`,
      });
    } else if (options.serverRoot && isReleaseDirectoryPath(options.serverRoot)) {
      problems.push({
        level: 'fatal',
        code: 'UNSAFE_STORAGE_PATH',
        message: `${varName} 未配置且当前运行于发布目录，默认目录将随发版被覆盖，请显式配置发布目录之外的绝对路径`,
      });
    } else {
      problems.push({
        level: 'warn',
        code: 'DEFAULT_STORAGE_DIR',
        message: `${varName} 未配置，将回退到默认目录；生产建议显式指向发布目录之外的绝对路径`,
      });
    }
    return problems;
  }

  if (!path.isAbsolute(value)) {
    problems.push({
      level: 'fatal',
      code: 'UNSAFE_STORAGE_PATH',
      message: `${varName} 不能使用相对路径，生产环境必须配置发布目录之外的绝对路径`,
    });
    return problems;
  }

  if ((options.serverRoot && isPathInsideDir(value, options.serverRoot)) || isReleaseDirectoryPath(value)) {
    problems.push({
      level: 'fatal',
      code: 'UNSAFE_STORAGE_PATH',
      message: `${varName} 不能位于发布目录之内，请指向独立的持久共享目录`,
    });
  }

  return problems;
}

/**
 * 统一的生产环境配置校验（standalone 启动 fail-fast 与 production-init 共用）。
 * 非生产环境（NODE_ENV !== 'production' 且未传 forceProduction）不阻断本地开发与测试。
 */
export function validateMistProductionConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: ProductionConfigOptions = {},
): ProductionConfigProblem[] {
  const isProduction = options.forceProduction === true || env.NODE_ENV === 'production';
  if (!isProduction) return [];

  const problems: ProductionConfigProblem[] = [];

  // 1. JWT_SECRET 强度与已知公开值检查
  for (const p of jwtSecretProblems(env.JWT_SECRET, { production: true })) {
    problems.push({
      level: p.level,
      code: 'INVALID_JWT_SECRET',
      message: p.message,
    });
  }

  // 2. 持久化目录检查（MIST_FILES_DIR 必检；其余目录只要显式配置即检相对路径/release 路径隐患）
  problems.push(
    ...validateProductionStoragePath('MIST_FILES_DIR', env.MIST_FILES_DIR, {
      serverRoot: options.serverRoot,
      required: options.requireMistStorage === true,
    }),
  );
  for (const dirVar of ['MIST_MAIL_CREDENTIAL_DIR', 'BAMBOOK_AI_SUBSCRIPTION_DIR', 'BAMBOOK_MARKET_DIR'] as const) {
    if (env[dirVar]?.trim()) {
      problems.push(
        ...validateProductionStoragePath(dirVar, env[dirVar], {
          serverRoot: options.serverRoot,
          required: false,
        }),
      );
    }
  }

  // 3. MIST_MAIL_CREDENTIAL_KEY 校验（production-init 强制要求配置；standalone 在配置时校验强度）
  const mailKey = (env.MIST_MAIL_CREDENTIAL_KEY ?? '').trim();
  if (!mailKey) {
    if (options.requireMailCredentialKey) {
      problems.push({
        level: 'fatal',
        code: 'MISSING_MAIL_CREDENTIAL_KEY',
        message: 'MIST_MAIL_CREDENTIAL_KEY 未配置（生产邮箱凭据加密要求至少 32 位随机密钥）',
      });
    }
  } else if (KNOWN_PUBLIC_JWT_SECRETS.has(mailKey) || mailKey.length < MIN_RECOMMENDED_SECRET_LENGTH) {
    problems.push({
      level: 'fatal',
      code: 'INVALID_MAIL_CREDENTIAL_KEY',
      message: `MIST_MAIL_CREDENTIAL_KEY 强度不足或为已知模板占位值（要求至少 ${MIN_RECOMMENDED_SECRET_LENGTH} 位随机密钥）`,
    });
  }

  // 4. 禁止在生产开启仅限开发的调试/降级开关
  const devPanel = (env.BAMBOOK_DEV_PANEL ?? '').trim();
  if (devPanel && !/^(0|false|no|off)$/i.test(devPanel)) {
    problems.push({
      level: 'fatal',
      code: 'DEV_FLAG_IN_PRODUCTION',
      message: 'BAMBOOK_DEV_PANEL 在生产环境必须关闭/未设置',
    });
  }
  if (TRUTHY_FLAG_RE.test((env.MIST_LOCAL_WORKSPACE ?? '').trim())) {
    problems.push({
      level: 'fatal',
      code: 'DEV_FLAG_IN_PRODUCTION',
      message: 'MIST_LOCAL_WORKSPACE=1 在生产环境禁止启用',
    });
  }
  if (TRUTHY_FLAG_RE.test((env.AUTH_ALLOW_DEV_EMAIL_FALLBACK ?? '').trim())) {
    problems.push({
      level: 'fatal',
      code: 'DEV_FLAG_IN_PRODUCTION',
      message: 'AUTH_ALLOW_DEV_EMAIL_FALLBACK 在生产环境禁止开启',
    });
  }
  if (TRUTHY_FLAG_RE.test((env.BAMBOOK_LOGIN_RATE_LIMIT_DISABLED ?? '').trim())) {
    problems.push({
      level: 'fatal',
      code: 'DEV_FLAG_IN_PRODUCTION',
      message: 'BAMBOOK_LOGIN_RATE_LIMIT_DISABLED 在生产环境禁止开启',
    });
  }

  return problems;
}

/**
 * 生产启动 fail-fast 入口：存在任意 fatal 项时抛出带稳定错误码的安全异常（绝不回显密钥内容）。
 */
export function assertMistProductionConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: ProductionConfigOptions = {},
): void {
  const problems = validateMistProductionConfig(env, options);
  const warnings = problems.filter((p) => p.level === 'warn');
  for (const w of warnings) {
    console.warn(`[SECURITY][${w.code}] ${w.message}`);
  }
  const fatals = problems.filter((p) => p.level === 'fatal');
  if (fatals.length > 0) {
    const err = new Error(
      `[SECURITY] 生产配置校验未通过：${fatals.map((f) => `[${f.code}] ${f.message}`).join('；')}`,
    ) as Error & { code: string; problems: ProductionConfigProblem[] };
    err.code = fatals.length === 1 ? fatals[0].code : 'INVALID_PRODUCTION_CONFIG';
    err.problems = fatals;
    throw err;
  }
}

/**
 * 报告问题，但**每个进程每种问题只报一次**——
 * createAuthService 在多处被调用，不去重会刷屏。
 */
const reported = new Set<string>();

export function reportSecretProblemsOnce(problems: SecretProblem[], scope = 'JWT_SECRET'): void {
  for (const problem of problems) {
    const key = `${scope}|${problem.level}|${problem.message}`;
    if (reported.has(key)) continue;
    reported.add(key);
    const log = problem.level === 'fatal' ? console.error : console.warn;
    log(`[SECURITY] ${scope}：${problem.message}`);
  }
}
