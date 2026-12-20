import { describe, expect, it } from 'vitest';
import { agentAuditChanges, createAgentCommandAudit, publicCommandReceiptResult, redactAgentAuditValue } from './agentAudit';

describe('Agent audit evidence', () => {
  it('tracks fields by literal record IDs and distinguishes deletion, absence and null', () => {
    const before = { lines: [{ id: 'a', qty: 2, note: null }, { id: 'b', qty: 1 }], label: null };
    const after = { lines: [{ id: 'a', qty: 3, note: 'approved' }, { id: 'c', qty: 5 }], extra: null };
    const changes = agentAuditChanges(before, after);
    expect(changes).toContainEqual({ path: ['k:lines', 'i:a', 'k:qty'], operation: 'replace', before: 2, after: 3 });
    expect(changes).toContainEqual({ path: ['k:lines', 'i:b'], operation: 'remove', before: { id: 'b', qty: 1 }, beforeIndex: 1 });
    expect(changes).toContainEqual({ path: ['k:extra'], operation: 'add', after: null });
    expect(changes).toContainEqual({ path: ['k:label'], operation: 'remove', before: null });
    expect(changes).toContainEqual({ path: ['k:lines', 'i:c'], operation: 'add', after: { id: 'c', qty: 5 }, afterIndex: 1 });
    expect(changes.some(change => change.operation === 'reorder')).toBe(false);
    expect(agentAuditChanges({ a: { b: 1, c: 2 } }, { a: { c: 2, b: 1 } })).toEqual([]);
  });

  it('keeps event appends proportional to the new event, while preserving actual reordering', () => {
    const events = Array.from({ length: 2000 }, (_, index) => ({ id: 'event-' + index, text: 'existing event' }));
    const appended = agentAuditChanges({ events }, { events: [...events, { id: 'new-event', text: 'new' }] });
    expect(appended).toEqual([{ path: ['k:events', 'i:new-event'], operation: 'add', after: { id: 'new-event', text: 'new' }, afterIndex: 2000 }]);
    expect(JSON.stringify(appended).length).toBeLessThan(300);
    expect(agentAuditChanges({ rows: [{ id: 'a' }, { id: 'b' }] }, { rows: [{ id: 'b' }, { id: 'a' }] })).toEqual([{ path: ['k:rows'], operation: 'reorder', before: ['a', 'b'], after: ['b', 'a'] }]);
  });

  it('records credential changes without retaining either old or new secrets, including nested commands', () => {
    const before = { credentials: { api_key: 'old-key' }, smtpPassword: 'old-password', image: 'data:image/png;base64,b2xk' };
    const after = { credentials: { api_key: 'new-key' }, smtpPassword: 'new-password', image: 'data:image/png;base64,bmV3' };
    const changes = agentAuditChanges(before, after), text = JSON.stringify(changes);
    for (const value of ['old-key', 'new-key', 'old-password', 'new-password', 'b2xk', 'bmV3']) expect(text).not.toContain(value);
    expect(changes).toContainEqual({ path: ['k:smtpPassword'], operation: 'replace', before: '[redacted]', after: '[redacted]' });
    expect(redactAgentAuditValue({ command: { payload: { access_token: 'token', headers: { Authorization: 'Bearer value' } } }, amount: 125 })).toEqual({ command: { payload: { access_token: '[redacted]', headers: { Authorization: '[redacted]' } } }, amount: 125 });
    expect(redactAgentAuditValue({ private_key: 'private', headers: { 'x-bambook-delegation': 'signed token' } })).toEqual({ private_key: '[redacted]', headers: { 'x-bambook-delegation': '[redacted]' } });
  });

  it('keeps the original request, actual revision interval and immutable source evidence without mutating inputs', () => {
    const before = { total: 1 }, after = { total: 2 };
    const audit = createAgentCommandAudit({ workspaceId: 'w', requestId: 'request', at: '2026-10-31T08:00:00Z', actor: { id: 'user', name: 'User' }, source: 'agent', agentSessionId: 'session', phase: 'executed', command: { type: 'record.save', payload: { apiKey: 'private', amount: 2 } }, requestedRevision: 0, baseRevision: 2, committedRevision: 3, before, after });
    expect(audit).toMatchObject({ schemaVersion: 1, agentSessionId: 'session', requestedRevision: 0, baseRevision: 2, committedRevision: 3, command: { payload: { apiKey: '[redacted]', amount: 2 } } });
    expect(audit.changes).toEqual([{ path: ['k:total'], operation: 'replace', before: 1, after: 2 }]);
    expect(before).toEqual({ total: 1 }); expect(after).toEqual({ total: 2 });
  });

  it('preserves existing public receipt fields and removes only internal audit evidence', () => {
    const stored = { revision: 4, result: { id: 'business' }, expectedRevision: 3, __agentAudit: { command: 'private' } };
    expect(publicCommandReceiptResult(stored)).toEqual({ revision: 4, result: { id: 'business' }, expectedRevision: 3 });
    expect(stored.__agentAudit).toEqual({ command: 'private' });
  });

  it('W155 MaskUnify: guards redactAgentAuditValue against circular references, non-plain objects, invalid dates and preserves DAG shared refs', () => {
    class SecretClass {
      apiKey = 'super-secret';
      toJSON() { return { apiKey: 'super-secret' }; }
    }
    const shared = { amount: 42, token: 'hidden' };
    const nullProto = Object.create(null);
    nullProto.note = 'ok';
    nullProto.password = 'pw';

    const circularObj: Record<string, unknown> = { ok: 1, apiKey: 'secret-1' };
    circularObj.self = circularObj;
    const circularArr: unknown[] = ['a'];
    circularArr.push(circularArr);

    const out = redactAgentAuditValue({
      when: new Date('2026-12-20T00:00:00Z'),
      badDate: new Date('invalid'),
      map: new Map([['k', 'v']]),
      set: new Set(['x']),
      cls: new SecretClass(),
      nullProto,
      circularObj,
      circularArr,
      first: shared,
      second: shared,
    });

    expect(out).toEqual({
      when: '2026-12-20T00:00:00.000Z',
      badDate: '[InvalidDate]',
      map: '[RedactedObject]',
      set: '[RedactedObject]',
      cls: '[RedactedObject]',
      nullProto: { note: 'ok', password: '[redacted]' },
      circularObj: { ok: 1, apiKey: '[redacted]', self: '[Circular]' },
      circularArr: ['a', '[Circular]'],
      first: { amount: 42, token: '[redacted]' },
      second: { amount: 42, token: '[redacted]' },
    });

    // W155 Neon red-team: fake Date prototype, 30-layer diamond DAG (no 2^30 blowup), 100-layer nesting depth cap
    const fakeDate = Object.create(Date.prototype);
    expect(redactAgentAuditValue({ fakeDate })).toEqual({ fakeDate: '[RedactedObject]' });

    let dag: any = { ok: 1, secret: 'top-secret' };
    for (let i = 0; i < 30; i++) dag = { a: dag, b: dag };
    const t0 = performance.now();
    const redactedDag = redactAgentAuditValue(dag);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(redactedDag.a).toBe(redactedDag.b);

    let deep: any = { secret: 'hidden' };
    for (let i = 0; i < 100; i++) deep = { next: deep };
    const redactedDeep = redactAgentAuditValue(deep);
    let cur: any = redactedDeep;
    for (let i = 0; i < 64; i++) cur = cur.next;
    expect(cur).toBe('[RedactedObject]');

    // Secret key referencing already-memoized shared object must still be redacted
    const sharedObj = { label: 'visible' };
    expect(redactAgentAuditValue({ ok: sharedObj, apiKey: sharedObj })).toEqual({ ok: { label: 'visible' }, apiKey: '[redacted]' });
  });

  it('W158 MaskHardening: enforces global node visit budget on adversarial diamond DAGs and honors external seen WeakSet', () => {
    // P2-1: 20-layer diamond DAG with back-edge to root
    const backRoot: Record<string, unknown> = { secret: 'back-edge-secret', token: 'back-token' };
    let backNode: Record<string, unknown> = { leaf: backRoot, password: 'back-password' };
    for (let i = 0; i < 20; i++) backNode = { a: backNode, b: backNode };
    backRoot.child = backNode;

    // P2-1: 20-layer diamond DAG with 70-layer deep chain at bottom
    let deepTail: Record<string, unknown> = { secret: 'deep-tail-secret', apiKey: 'deep-key' };
    for (let i = 0; i < 70; i++) deepTail = { next: deepTail };
    let tailNode: Record<string, unknown> = { tail: deepTail, token: 'tail-token' };
    for (let i = 0; i < 20; i++) tailNode = { a: tailNode, b: tailNode };

    const t0 = performance.now();
    const outBack = redactAgentAuditValue(backRoot);
    const outTail = redactAgentAuditValue(tailNode);
    expect(performance.now() - t0).toBeLessThan(200);

    expect(outBack).toBe('[RedactedObject]');
    expect(outTail).toBe('[RedactedObject]');
    expect(JSON.stringify([outBack, outTail])).not.toMatch(/back-edge-secret|back-token|back-password|deep-tail-secret|deep-key|tail-token/);

    // P2-2: honors external seen WeakSet while preserving secret redaction and non-memoization of affected ancestors
    const preSeen = new WeakSet<object>();
    const marked = { leaked: 'should-not-appear' };
    preSeen.add(marked);
    const sharedWithMarked = { ref: marked, apiKey: 'hidden-key', label: 'ok' };
    expect(redactAgentAuditValue(marked, '', preSeen)).toBe('[Circular]');
    expect(redactAgentAuditValue({ direct: marked, apiKey: marked, a: sharedWithMarked, b: sharedWithMarked }, '', preSeen)).toEqual({
      direct: '[Circular]',
      apiKey: '[redacted]',
      a: { ref: '[Circular]', apiKey: '[redacted]', label: 'ok' },
      b: { ref: '[Circular]', apiKey: '[redacted]', label: 'ok' },
    });
  });
});
