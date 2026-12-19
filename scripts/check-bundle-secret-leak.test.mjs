import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_BUNDLE_DIRS,
  SERVER_SECRET_KEYS,
  expandSecretValues,
  collectSecrets,
  collectBundleSecretLeaks,
  parseCliArgs,
} from './check-bundle-secret-leak.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bambook-secret-leak-test-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('SERVER_SECRET_KEYS includes standard SMTP, LLM, and DB secret names', () => {
  for (const name of [
    'BAMBOOK_SDK_KEY',
    'BAMBOOK_API_KEY',
    'BAMBOOK_AGENT_API_KEY_MAP',
    'JWT_SECRET',
    'MIST_MAIL_CREDENTIAL_KEY',
    'DATABASE_URL',
    'DB_PASSWORD',
    'SMTP_PASS',
    'RESEND_API_KEY',
    'ARK_API_KEY',
    'BAMBOOK_LLM_BACKUP_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
  ]) {
    assert.ok(SERVER_SECRET_KEYS.includes(name), `missing ${name}`);
  }
});

test('expandSecretValues splits JSON object, JSON array, and CSV key=userId entries without leaking raw names in labels', () => {
  const keyA = 'synth_agent_key_alpha_0001';
  const keyB = 'synth_agent_key_beta_0002';

  const jsonObj = expandSecretValues(
    'BAMBOOK_AGENT_API_KEY_MAP',
    JSON.stringify({ botA: keyA, [keyB]: 'usr_demo_01' }),
  );
  const jsonVals = jsonObj.map((e) => e.value);
  assert.ok(jsonVals.includes(keyA));
  assert.ok(jsonVals.includes(keyB));
  for (const entry of jsonObj) {
    assert.ok(!entry.key.includes(keyA), 'entry.key must not echo secret value');
    assert.ok(!entry.key.includes(keyB), 'entry.key must not echo secret key');
  }

  const jsonArr = expandSecretValues(
    'BAMBOOK_AGENT_API_KEY_MAP',
    JSON.stringify([keyA, 'short']),
  );
  assert.ok(jsonArr.some((e) => e.value === keyA));
  assert.ok(!jsonArr.some((e) => e.value === 'short'));

  const csv = expandSecretValues(
    'BAMBOOK_AGENT_API_KEY_MAP',
    `${keyA}=usr_demo_01, ${keyB}=usr_demo_02`,
  );
  assert.ok(csv.some((e) => e.value === keyA));
  assert.ok(csv.some((e) => e.value === keyB));
  assert.ok(!csv.some((e) => e.value === 'usr_demo_01'));

  const invalidJson = expandSecretValues('BAMBOOK_AGENT_API_KEY_MAP', '{"broken_json_1234567890"');
  assert.equal(invalidJson.length, 1);
  assert.equal(invalidJson[0].value, '{"broken_json_1234567890"');
});

test('collectSecrets and collectBundleSecretLeaks catch individual JSON map keys and SMTP/LLM/DB secrets from .env and .env.local', () => {
  const keyA = 'synth_map_key_alpha_123456';
  const keyB = 'synth_map_key_beta_987654';
  const smtpPass = 'synth_smtp_pass_000011112222';
  const dbUrl = 'postgresql://demo_user:synth_db_pw_33334444@127.0.0.1:5432/demo_db';
  const llmKey = 'synth_llm_api_key_555566667777';

  withTempDir((root) => {
    fs.mkdirSync(path.join(root, 'server'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });

    fs.writeFileSync(
      path.join(root, 'server', '.env.local'),
      [
        `BAMBOOK_AGENT_API_KEY_MAP='${JSON.stringify({ botA: keyA, botB: keyB })}'`,
        `SMTP_PASS="${smtpPass}"`,
      ].join('\n'),
    );
    fs.writeFileSync(
      path.join(root, 'server', '.env'),
      [
        `DATABASE_URL="${dbUrl}"`,
        `OPENAI_API_KEY="${llmKey}"`,
      ].join('\n'),
    );

    const secrets = collectSecrets({ root, env: {} });
    const values = secrets.map((s) => s.value);
    assert.ok(values.includes(keyA));
    assert.ok(values.includes(keyB));
    assert.ok(values.includes(smtpPass));
    assert.ok(values.includes(dbUrl));
    assert.ok(values.includes(llmKey));

    // Bundle contains only ONE individual key from the JSON map plus SMTP/LLM/DB leaks
    fs.writeFileSync(
      path.join(root, 'dist', 'app.js'),
      `window.__cfg = { a: "${keyB}", s: "${smtpPass}", d: "${dbUrl}", l: "${llmKey}" };`,
    );
    const leaks = collectBundleSecretLeaks({ root, dirs: ['dist'], env: {} });
    assert.equal(leaks.length, 4);
    const leakedKeys = leaks.map((l) => l.secretKey);
    assert.ok(leakedKeys.some((k) => k.startsWith('BAMBOOK_AGENT_API_KEY_MAP[')));
    assert.ok(leakedKeys.includes('SMTP_PASS'));
    assert.ok(leakedKeys.includes('DATABASE_URL'));
    assert.ok(leakedKeys.includes('OPENAI_API_KEY'));
    for (const leak of leaks) {
      assert.ok(!leak.masked.includes(keyB));
      assert.ok(!leak.masked.includes(smtpPass));
      assert.ok(!leak.masked.includes(dbUrl));
      assert.ok(!leak.masked.includes(llmKey));
    }

    // Direct caller-supplied secrets with raw JSON map must also catch individual key values
    const directLeaks = collectBundleSecretLeaks({
      root,
      dirs: ['dist'],
      secrets: [{ key: 'BAMBOOK_AGENT_API_KEY_MAP', value: JSON.stringify({ botA: keyA, botB: keyB }), source: 'direct' }],
    });
    assert.equal(directLeaks.length, 1);
    assert.equal(directLeaks[0].source, 'direct');
  });
});

test('parseCliArgs handles defaults, repeatable --dir, and rejects invalid arguments', () => {
  assert.deepEqual(parseCliArgs([]), {
    quiet: false,
    dirs: DEFAULT_BUNDLE_DIRS,
    explicitDirs: false,
  });

  assert.deepEqual(parseCliArgs(['--quiet', '--dir', 'dist', '--dir=out']), {
    quiet: true,
    dirs: ['dist', 'out'],
    explicitDirs: true,
  });

  const invalidCases = [
    ['--unknown'],
    ['-q'],
    ['dist'],
    ['--quiet', 'extra'],
    ['--dir'],
    ['--dir', ''],
    ['--dir', '   '],
    ['--dir', '-q'],
    ['--dir', '--quiet'],
    ['--dir='],
    ['--dir=   '],
    ['--dir=-q'],
    ['--dir=--quiet'],
  ];
  for (const argv of invalidCases) {
    assert.throws(() => parseCliArgs(argv), `expected parseCliArgs(${JSON.stringify(argv)}) to throw`);
  }
});

test('CLI fails closed with exit 2 on invalid flags or missing/non-dir --dir and scopes cleanly to --dir dist', () => {
  const secret = 'synth_cli_out_only_secret_99887766';
  withTempDir((root) => {
    const scriptsDir = path.join(root, 'scripts');
    const libDir = path.join(scriptsDir, 'lib');
    fs.mkdirSync(libDir, { recursive: true });
    fs.copyFileSync(path.join(HERE, 'check-bundle-secret-leak.mjs'), path.join(scriptsDir, 'check-bundle-secret-leak.mjs'));
    fs.copyFileSync(path.join(HERE, 'lib', 'acceptance-selfcheck.mjs'), path.join(libDir, 'acceptance-selfcheck.mjs'));

    const runCli = (args) =>
      spawnSync(process.execPath, [path.join(scriptsDir, 'check-bundle-secret-leak.mjs'), ...args], {
        cwd: root,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '' },
      });

    // Invalid CLI flags / positional args / dash-prefixed --dir values => exit 2
    for (const args of [['--bogus'], ['-q'], ['dist'], ['--dir', '-q'], ['--dir', '--quiet'], ['--dir=--quiet']]) {
      const res = runCli(args);
      assert.equal(res.status, 2, `args=${JSON.stringify(args)} stdout=${res.stdout} stderr=${res.stderr}`);
    }

    // Default scan with neither dist/ nor out/ present stays exit 0
    assert.equal(runCli(['--quiet']).status, 0);

    // Explicit --dir pointing to missing path or regular file => fail closed with exit 2
    const missingRes = runCli(['--quiet', '--dir', 'missing-dir']);
    assert.equal(missingRes.status, 2, missingRes.stderr);
    fs.writeFileSync(path.join(root, 'not-a-dir.js'), 'console.log(1);');
    const fileRes = runCli(['--quiet', '--dir', 'not-a-dir.js']);
    assert.equal(fileRes.status, 2, fileRes.stderr);

    // Clean dist/ + secret-bearing out/: --dir dist passes (0), default scan fails (1)
    fs.mkdirSync(path.join(root, 'server'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(root, 'out'), { recursive: true });
    fs.writeFileSync(path.join(root, 'server', '.env.local'), `SMTP_PASS="${secret}"\n`);
    fs.writeFileSync(path.join(root, 'dist', 'app.js'), 'console.log("clean");');
    fs.writeFileSync(path.join(root, 'out', 'stale.js'), `window.__s = "${secret}";`);

    const scopedRes = runCli(['--quiet', '--dir', 'dist']);
    assert.equal(scopedRes.status, 0, scopedRes.stderr);

    const defaultRes = runCli(['--quiet']);
    assert.equal(defaultRes.status, 1, defaultRes.stderr);
    assert.ok(!defaultRes.stderr.includes(secret), 'secret must not be echoed verbatim');
  });
});
