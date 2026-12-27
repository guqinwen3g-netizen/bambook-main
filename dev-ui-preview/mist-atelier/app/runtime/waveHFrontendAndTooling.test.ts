import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  collectBundleSecretLeaks,
  collectSecrets,
  parseEnvFile,
} from '../../../../scripts/check-bundle-secret-leak.mjs';
import {
  buildSafeOpenBitFunEnv,
  OpenBitFunRuntime,
} from '../../../../scripts/openbitfun-runtime.mjs';
import { parseMistReceiptCsv } from '../pages/FinancePage';

const tempDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Wave H tooling, Electron env isolation & bank receipt CSV hardening', () => {
  it('[H1 P1-3] check-bundle-secret-leak parses export/inline comments, reads .env.production & MIST_AI_CREDENTIAL_KEY, and scans .json/.webmanifest/.svg', async () => {
    const dir = await makeTempDir('waveh-secret-scan-');
    await mkdir(path.join(dir, 'server'), { recursive: true });
    await mkdir(path.join(dir, 'dist'), { recursive: true });

    const credKey = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
    const webhookSecret = 'https://hooks.example.invalid/services/T0000/B0000/SECRETTOKEN12345';
    await writeFile(
      path.join(dir, 'server', '.env.production'),
      [
        `export MIST_AI_CREDENTIAL_KEY=${credKey} # production master key`,
        `BAMBOOK_ALERT_WEBHOOK_URL="${webhookSecret}"`,
      ].join('\n'),
      'utf8',
    );

    const parsed = parseEnvFile(path.join(dir, 'server', '.env.production'));
    expect(parsed.MIST_AI_CREDENTIAL_KEY).toBe(credKey);
    expect(parsed.BAMBOOK_ALERT_WEBHOOK_URL).toBe(webhookSecret);

    const secrets = collectSecrets({ root: dir, env: {} });
    expect(secrets.some(s => s.key === 'MIST_AI_CREDENTIAL_KEY' && s.value === credKey)).toBe(true);
    expect(secrets.some(s => s.key === 'BAMBOOK_ALERT_WEBHOOK_URL' && s.value === webhookSecret)).toBe(true);

    await writeFile(path.join(dir, 'dist', 'manifest.webmanifest'), JSON.stringify({ note: credKey }), 'utf8');
    await writeFile(path.join(dir, 'dist', 'config.json'), JSON.stringify({ url: webhookSecret }), 'utf8');
    await writeFile(path.join(dir, 'dist', 'logo.svg'), `<svg>${credKey}</svg>`, 'utf8');

    const leaks = collectBundleSecretLeaks({ root: dir, dirs: ['dist'], env: {} });
    const leakedFiles = leaks.map(l => path.basename(l.file)).sort();
    expect(leakedFiles).toEqual(['config.json', 'logo.svg', 'manifest.webmanifest']);
  });

  it('[H1 P1-4] buildSafeOpenBitFunEnv strips host secrets and OpenBitFunRuntime.hasOwnedProcess() is false before start', () => {
    const sanitized = buildSafeOpenBitFunEnv({
      PATH: '/usr/bin',
      HOME: '/tmp/home',
      JWT_SECRET: 'super-secret-jwt-value',
      DATABASE_URL: 'postgres://secret',
      MIST_AI_CREDENTIAL_KEY: 'deadbeef',
    }, { OPENBITFUN_DEV_PORT: '1422' });

    expect(sanitized.PATH).toBe('/usr/bin');
    expect(sanitized.HOME).toBe('/tmp/home');
    expect(sanitized.OPENBITFUN_DEV_PORT).toBe('1422');
    expect(sanitized.JWT_SECRET).toBeUndefined();
    expect(sanitized.DATABASE_URL).toBeUndefined();
    expect(sanitized.MIST_AI_CREDENTIAL_KEY).toBeUndefined();

    const rt = new OpenBitFunRuntime({ bundleRoot: '/tmp/none', workspace: '/tmp/ws' });
    expect(rt.hasOwnedProcess()).toBe(false);
  });

  it('[H2 P2-2] parseMistReceiptCsv maps common domestic bank transaction serial columns to ref', () => {
    for (const col of ['交易流水号', '银行流水号', '流水号', '凭证号']) {
      const csv = `到账日期,付款方,到账金额,币种,${col}\n2026-12-20,Demo Co,1200.50,USD,TXN-998877\n`;
      const rows = parseMistReceiptCsv(csv);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ date: '2026-12-20', payer: 'Demo Co', amount: 1200.5, currency: 'USD', ref: 'TXN-998877' });
    }
  });
});
