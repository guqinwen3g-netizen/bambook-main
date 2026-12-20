import { describe, expect, it } from 'vitest';
import {
  containsCredential,
  containsDisplayToken,
  createCredentialDeltaFilter,
  credentialTailHoldLength,
  redactCredentials,
  redactCredentialsDeep,
} from './redactCredentials';

describe('redactCredentials (P1-6)', () => {
  it('redacts bma1_/bmc1_/bmt1_, Bearer tokens (including JWT chars), and sk- keys', () => {
    const samples = [
      'bma1_abc123-XYZ_999',
      'bmc1_token_value_12345',
      'bmt1_task-secret_0001',
      'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc_def+12/34==',
      'bearer token_value_12345',
      'sk-proj-abc12345_XYZ',
      'sk-ant-api03-99999999',
    ];
    for (const token of samples) {
      expect(containsCredential(`prefix ${token} suffix`), token).toBe(true);
      expect(redactCredentials(`prefix ${token} suffix`), token).toBe('prefix <redacted> suffix');
    }
  });

  it('does not redact ordinary business codes or words', () => {
    const benign = [
      'SKU-5801',
      'SO-2026-001',
      'task-12345678',
      'risk-assessment-2026',
      'Bearer of good news',
      'sk-12',
    ];
    for (const text of benign) {
      expect(containsCredential(text), text).toBe(false);
      expect(redactCredentials(text), text).toBe(text);
    }
  });

  it('redacts deeply without mutating the source object', () => {
    const input = {
      snippet: 'Authorization: Bearer secret_token_123456',
      nested: [{ note: 'key sk-test-12345678 and bmt1_live_999' }],
      count: 3,
      flag: true,
    };
    const before = structuredClone(input);
    const out = redactCredentialsDeep(input);
    expect(input).toEqual(before);
    expect(out).toEqual({
      snippet: 'Authorization: <redacted>',
      nested: [{ note: 'key <redacted> and <redacted>' }],
      count: 3,
      flag: true,
    });
  });

  it('holds partial prefixes and redacts tokens split across arbitrary streaming chunks', () => {
    const emitted: string[] = [];
    const filter = createCredentialDeltaFilter(chunk => emitted.push(chunk));
    const source = '说明：令牌 bma1_secret_01 与 Bearer jwt.abc_def+12== 以及 sk-proj-99887766 均应脱敏。';
    for (let i = 0; i < source.length; i += 3) {
      filter.push(source.slice(i, i + 3));
    }
    filter.flush();
    const joined = emitted.join('');
    expect(joined).toBe('说明：令牌 <redacted> 与 <redacted> 以及 <redacted> 均应脱敏。');
    expect(joined).not.toMatch(/bma1_|secret_01|jwt\.abc|sk-proj-/);
    expect(credentialTailHoldLength('prefix sk-12')).toBeGreaterThan(0);
    expect(credentialTailHoldLength('normal Chinese text ')).toBe(0);
  });

  it('W88-Fix-A redacts bms1_/BMS1_ credentials (incl. streaming & object keys) and separates aft1. display tokens without false positives', () => {
    const taskSessions = [
      'bms1_00000000-0000-0000-0000-000000000000_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg',
      'BMS1_11111111-1111-1111-1111-111111111111_abcDEF_123-456',
      'BmS1_short_secret_value',
    ];
    for (const token of taskSessions) {
      expect(containsCredential(`prefix ${token} suffix`), token).toBe(true);
      expect(containsDisplayToken(`prefix ${token} suffix`), token).toBe(true);
      expect(redactCredentials(`prefix ${token} suffix`), token).toBe('prefix <redacted> suffix');
    }

    // Streaming split across arbitrary chunk sizes (1, 2, 3) must not leak bms1_ / BMS1_.
    for (const step of [1, 2, 3]) {
      const emitted: string[] = [];
      const filter = createCredentialDeltaFilter(chunk => emitted.push(chunk));
      const source = `会话 ${taskSessions[0]} 与 ${taskSessions[1]} 已隐藏。`;
      for (let i = 0; i < source.length; i += step) {
        filter.push(source.slice(i, i + step));
      }
      filter.flush();
      const joined = emitted.join('');
      expect(joined, `step=${step}`).toBe('会话 <redacted> 与 <redacted> 已隐藏。');
      expect(joined, `step=${step}`).not.toMatch(/bms1_|BMS1_/i);
    }
    expect(credentialTailHoldLength('end BMS1')).toBe(4);
    expect(credentialTailHoldLength('end bms1_abc')).toBe(8);

    // Keys containing credentials must also be redacted in redactCredentialsDeep.
    const keyed = {
      [taskSessions[0]]: 'value',
      nested: { 'bms1_inner_key_99': 'sk-proj-innersecret99' },
      normal: 'ok',
    };
    expect(redactCredentialsDeep(keyed)).toEqual({
      '<redacted>': 'value',
      nested: { '<redacted>': '<redacted>' },
      normal: 'ok',
    });

    // aft1. / AFT1. / aft1_ cursors are flagged for display text ONLY so bambook_file_text pagination keeps working.
    const cursors = [
      'aft1.eyJ2IjoxLCJwYWdlIjoxfQ',
      'AFT1.eyJ2IjoxLCJwYWdlIjoxfQ',
      'aft1_cursor_123',
      'AFT1_cursor_123',
    ];
    for (const cursor of cursors) {
      expect(containsDisplayToken(`cursor ${cursor} end`), cursor).toBe(true);
      expect(containsCredential(`cursor ${cursor} end`), cursor).toBe(false);
      expect(redactCredentials(`{"nextCursor":"${cursor}"}`), cursor).toBe(`{"nextCursor":"${cursor}"}`);
    }

    // W87-Fix-A precision guard: trade style codes and documentary terms must NOT be redacted or blocked.
    const tradeTerms = [
      'SK-20261107',
      'SK-PO2026001',
      'Bearer instrument',
      'Bearer document',
      '款号 SK-20261107 附 Bearer instrument 与 Bearer document 条款',
    ];
    for (const text of tradeTerms) {
      expect(containsCredential(text), text).toBe(false);
      expect(containsDisplayToken(text), text).toBe(false);
      expect(redactCredentials(text), text).toBe(text);
    }
  });

  it('W88-Fix-A R2 hardens redactCredentialsDeep against __proto__ pollution, key collisions, non-plain objects, and cycles', () => {
    // 1. __proto__ own property must not pollute prototypes while still redacting nested values.
    const protoInput = JSON.parse('{"__proto__":{"polluted":"bms1_proto_secret_123"},"ok":true}');
    const protoOut = redactCredentialsDeep(protoInput) as Record<string, unknown>;
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(protoOut)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(protoOut, '__proto__')?.value).toEqual({ polluted: '<redacted>' });
    expect(protoOut.ok).toBe(true);

    // 2. Multiple credential keys collapsing to <redacted> must not silently overwrite each other.
    const collisionInput = {
      'bms1_first_secret_1': 'v1',
      'bms1_second_secret_2': 'v2',
      'bms1_third_secret_3': 'v3',
    };
    expect(redactCredentialsDeep(collisionInput)).toEqual({
      '<redacted>': 'v1',
      '<redacted>#2': 'v2',
      '<redacted>#3': 'v3',
    });

    // 3. Non-plain objects (Date, Buffer, Uint8Array) pass through intact.
    const now = new Date('2026-12-19T16:00:00Z');
    const buf = Buffer.from('bms1_raw_bytes');
    const u8 = new Uint8Array([1, 2, 3]);
    const nonPlainOut = redactCredentialsDeep({ now, buf, u8, note: 'bms1_note_secret_1' });
    expect(nonPlainOut.now).toBe(now);
    expect(nonPlainOut.buf).toBe(buf);
    expect(nonPlainOut.u8).toBe(u8);
    expect(nonPlainOut.note).toBe('<redacted>');

    // 4. Circular references must terminate cleanly without leaking unredacted fields on back-edges.
    const cyclic: Record<string, unknown> = { secret: 'bms1_cycle_secret_99' };
    cyclic.self = cyclic;
    const cyclicOut = redactCredentialsDeep(cyclic);
    expect(cyclicOut.secret).toBe('<redacted>');
    expect(cyclicOut.self).toBe(cyclicOut);

    // 5. Using redactCredentialsDeep directly in Array.prototype.map must ignore index/array args.
    expect(['bms1_map_a', 'bms1_map_b'].map(redactCredentialsDeep)).toEqual(['<redacted>', '<redacted>']);
  });

  it('W163 redacts underscore-adjacent credentials and display tokens while sparing alphanumeric-adjacent and benign IDs', () => {
    const underscoreCases: Array<{ input: string; expected: string }> = [
      { input: 'COMP_bma1_fake_token_001', expected: 'COMP_<redacted>' },
      { input: 'env_bms1_fake_session_002', expected: 'env_<redacted>' },
      { input: 'VAR_bmc1_fake_cred_003', expected: 'VAR_<redacted>' },
      { input: 'TMP_bmt1_fake_task_004', expected: 'TMP_<redacted>' },
      { input: 'KEY_sk-proj-fakeAlphaNum99', expected: 'KEY_<redacted>' },
      { input: 'AUTH_Bearer fake.jwt_token+12/34==', expected: 'AUTH_<redacted>' },
    ];
    for (const { input, expected } of underscoreCases) {
      expect(containsCredential(input), input).toBe(true);
      expect(containsDisplayToken(input), input).toBe(true);
      expect(redactCredentials(input), input).toBe(expected);
      expect(redactCredentialsDeep({ [input]: input }), input).toEqual({ [expected]: expected });
    }

    // Display-only aft1 cursors adjacent to underscore are flagged for display without affecting redactCredentials.
    for (const cursor of ['prefix_aft1.fakeCursor123', 'prefix_AFT1_fakeCursor456']) {
      expect(containsDisplayToken(cursor), cursor).toBe(true);
      expect(containsCredential(cursor), cursor).toBe(false);
      expect(redactCredentials(cursor), cursor).toBe(cursor);
    }

    // Negative cases: alphanumeric-adjacent prefixes and ordinary identifiers must not match.
    const benign = [
      'foo1bma1_fake_token_001',
      'bar2bms1_fake_session_002',
      'baz9sk-proj-fakeAlphaNum99',
      'abc0Bearer fake.jwt_token+12==',
      'foo1aft1.fakeCursor123',
      'task-12345678',
      'disk-abc123456',
      'risk-abcdefgh',
    ];
    for (const text of benign) {
      expect(containsCredential(text), text).toBe(false);
      expect(containsDisplayToken(text), text).toBe(false);
      expect(redactCredentials(text), text).toBe(text);
    }

    expect(credentialTailHoldLength('COMP_bma1_fa')).toBe(7);
    expect(credentialTailHoldLength('env_bms1')).toBe(4);
    expect(credentialTailHoldLength('KEY_sk-pr')).toBe(5);
    expect(credentialTailHoldLength('foo1bma1_fa')).toBe(0);
    expect(credentialTailHoldLength('disk-abc123456')).toBe(0);

    // Streaming split across chunk sizes 1, 2, 3 must redact underscore-adjacent tokens without leaking fragments.
    const streamSource =
      'COMP_bma1_fake_001 | env_bms1_fake_002 | KEY_sk-proj-fakeAbc99 | AUTH_Bearer fake.jwt_123456== | foo1bma1_not_a_token | task-12345678 | disk-abc123456 | tail_bms1_fake_003';
    const expectedStream =
      'COMP_<redacted> | env_<redacted> | KEY_<redacted> | AUTH_<redacted> | foo1bma1_not_a_token | task-12345678 | disk-abc123456 | tail_<redacted>';
    for (const step of [1, 2, 3]) {
      const emitted: string[] = [];
      const filter = createCredentialDeltaFilter(chunk => emitted.push(chunk));
      for (let i = 0; i < streamSource.length; i += step) {
        filter.push(streamSource.slice(i, i + step));
      }
      filter.flush();
      const joined = emitted.join('');
      expect(joined, `step=${step}`).toBe(expectedStream);
      expect(joined, `step=${step}`).not.toMatch(/bma1_fake|bms1_fake|sk-proj-fake|fake\.jwt/);
    }
  });

  it('W163-R2 never splits inside a complete credential when tail regex hits _Bearer across streaming chunks', () => {
    const cases = [
      'bma1_Bearer is my token',
      'bms1_Bearer ',
      'sk-1234567_Bearer is my token',
      'sk-proj-1234_Bearer x',
      'prefix bma1_Bearer next_sk-proj-1234_Bearer end',
    ];
    for (const input of cases) {
      const expected = redactCredentials(input);
      expect(expected, input).toContain('<redacted>');
      for (const step of [1, 2, 3, input.length]) {
        const emitted: string[] = [];
        const filter = createCredentialDeltaFilter(chunk => emitted.push(chunk));
        for (let i = 0; i < input.length; i += step) {
          filter.push(input.slice(i, i + step));
        }
        filter.flush();
        expect(emitted.join(''), `${input} (step=${step})`).toBe(expected);
      }
    }

    // Alphanumeric-adjacent prefix before a fake token with _Bearer must still match full-string redaction.
    const benign = 'foo1bma1_Bearer is ok';
    for (const step of [1, 2, 3]) {
      const emitted: string[] = [];
      const filter = createCredentialDeltaFilter(chunk => emitted.push(chunk));
      for (let i = 0; i < benign.length; i += step) {
        filter.push(benign.slice(i, i + step));
      }
      filter.flush();
      expect(emitted.join(''), `benign step=${step}`).toBe(redactCredentials(benign));
    }
  });
});
