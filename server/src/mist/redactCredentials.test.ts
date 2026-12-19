import { describe, expect, it } from 'vitest';
import {
  containsCredential,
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
});
