import { expect, it } from 'vitest';
import { clearSessionAssistantDrafts, dropStoredSignatures } from './auth';

it('drops signature images from local recovery records but keeps the records', () => {
  const store = new Map<string, string>();
  const storage = { get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null, getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() } as Storage;
  storage.setItem('bambook.mist.pending:u1', JSON.stringify({ requestId: 'r1', command: { type: 'payable.settlement.confirm' }, signature: { svg: '<svg/>' } }));
  storage.setItem('bambook.mist.review-pending:u1', JSON.stringify({ requestId: 'r2', decision: 'approved', signature: { svg: '<svg/>' } }));
  storage.setItem('other', JSON.stringify({ signature: 'keep' }));
  dropStoredSignatures(storage);
  expect(JSON.parse(storage.getItem('bambook.mist.pending:u1')!)).toEqual({ requestId: 'r1', command: { type: 'payable.settlement.confirm' } });
  expect(JSON.parse(storage.getItem('bambook.mist.review-pending:u1')!)).toEqual({ requestId: 'r2', decision: 'approved' });
  expect(JSON.parse(storage.getItem('other')!)).toEqual({ signature: 'keep' });
});

it('clears sessionStorage assistant and submission drafts on logout while preserving unrelated keys', () => {
  const store = new Map<string, string>();
  const storage = { get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null, getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() } as Storage;
  storage.setItem('mist.assistant.conversation:u1:ws', '{"messages":[{"role":"user","content":"secret"}]}');
  storage.setItem('mist.xiaozhu.submissions:u1:ws', '[["fp",{}]]');
  storage.setItem('mist.xiaozhu.rule-submission:u1:ws', '{"requestId":"r1"}');
  storage.setItem('mist.xiaozhu.conversation:u1:ws', 'conv-1');
  storage.setItem('unrelated.key', 'keep-me');
  clearSessionAssistantDrafts(storage);
  expect(storage.getItem('mist.assistant.conversation:u1:ws')).toBeNull();
  expect(storage.getItem('mist.xiaozhu.submissions:u1:ws')).toBeNull();
  expect(storage.getItem('mist.xiaozhu.rule-submission:u1:ws')).toBeNull();
  expect(storage.getItem('mist.xiaozhu.conversation:u1:ws')).toBeNull();
  expect(storage.getItem('unrelated.key')).toBe('keep-me');
});
