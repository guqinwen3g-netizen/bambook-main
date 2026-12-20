import { describe, expect, it } from 'vitest';
import { bankruptcyActionLabel, creditTriggerTypeLabel } from './creditService';

const PROTO_KEYS = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'] as const;

describe('creditService label helpers', () => {
  it('maps known trigger types and falls back cleanly for unknown or prototype keys', () => {
    expect(creditTriggerTypeLabel('payment_allocate')).toBe('收款核销');
    expect(creditTriggerTypeLabel('credit_freeze')).toBe('信用冻结');
    expect(creditTriggerTypeLabel(undefined)).toBe('—');
    expect(creditTriggerTypeLabel(null)).toBe('—');
    expect(creditTriggerTypeLabel('custom_trigger')).toBe('custom_trigger');
    for (const key of PROTO_KEYS) {
      expect(creditTriggerTypeLabel(key)).toBe(key);
    }
  });

  it('maps known bankruptcy actions and falls back cleanly for unknown or prototype keys', () => {
    expect(bankruptcyActionLabel('declare')).toBe('宣告破产');
    expect(bankruptcyActionLabel('recover')).toBe('部分回款');
    expect(bankruptcyActionLabel(undefined)).toBe('—');
    expect(bankruptcyActionLabel(null)).toBe('—');
    expect(bankruptcyActionLabel('custom_action')).toBe('custom_action');
    for (const key of PROTO_KEYS) {
      expect(bankruptcyActionLabel(key)).toBe(key);
    }
  });
});
