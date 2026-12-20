import { describe, expect, it } from 'vitest';
import { labelForLinkKind } from './entityLinksService';

describe('labelForLinkKind', () => {
  it('maps known link kinds and returns raw string for unknown or prototype keys', () => {
    expect(labelForLinkKind('orderedBy')).toBe('下单客户');
    expect(labelForLinkKind('outsourcedTo')).toBe('外协加工厂');
    expect(labelForLinkKind('customLink')).toBe('customLink');
    for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(labelForLinkKind(key)).toBe(key);
    }
  });
});
