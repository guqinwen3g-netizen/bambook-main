import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailTransport } from '../../shared/mistEmail';

const connect = vi.hoisted(() => vi.fn());
vi.mock('imap-simple', () => ({ default: { connect } }));
import { imapSmtpTransport, MAIL_FETCH_BATCH_BYTES, MAIL_FETCH_MAX_BYTES, MAIL_SEARCH_MAX_UIDS, retryPreDataConnect } from './transport';

const config = { imapHost: 'mail.example.test', imapPort: 993, imapSecure: true } as EmailTransport;
function connection(sizes: Record<number, number>, chunks = 1) {
  const calls: Array<{ ids: number[]; options: any }> = [];
  const destroy = vi.fn(), end = vi.fn();
  const imap = { destroy, fetch(ids: number[], options: any) {
    calls.push({ ids, options });
    const fetch = new EventEmitter();
    queueMicrotask(() => {
      for (const uid of ids) {
        if (!(uid in sizes)) continue;
        const message = new EventEmitter(); fetch.emit('message', message);
        if (!options.size) {
          const stream = new EventEmitter(); message.emit('body', stream);
          const chunk = Buffer.alloc(1024 * 1024, 'x');
          for (let index = 0; index < chunks; index++) stream.emit('data', chunk);
        }
        message.emit('attributes', { uid, size: sizes[uid], flags: [] });
        message.emit('end');
      }
      fetch.emit('end');
    });
    return fetch;
  } };
  connect.mockResolvedValue({ imap, end });
  return { calls, destroy, end };
}
beforeEach(() => connect.mockReset());
describe('IMAP raw receive resource budget', () => {
  it('does not treat an incomplete metadata response as a deleted message', async () => {
    const imap={fetch:()=>{const f=new EventEmitter();queueMicrotask(()=>{f.emit('message',new EventEmitter());f.emit('end');});return f;}};
    connect.mockResolvedValue({imap});const session=await imapSmtpTransport.imap(config,{password:'test'} as any,false);
    await expect(session.metadata!([1])).rejects.toMatchObject({code:'MAIL_STATE_METADATA_INVALID'});
  });
  it('rejects control characters before issuing a Message-ID search', async () => {
    const search=vi.fn();connect.mockResolvedValue({imap:{search}});const session=await imapSmtpTransport.imap(config,{password:'test'} as any,false);
    await expect(session.searchMessageId!('mail\r\nUID MOVE')).rejects.toMatchObject({code:'MAIL_STATE_AMBIGUOUS'});expect(search).not.toHaveBeenCalled();
    await expect(session.hasMessageId('mail\r\nUID MOVE')).rejects.toMatchObject({code:'MAIL_STATE_AMBIGUOUS'});
    await expect(session.hasMessageId('mail\0id')).rejects.toMatchObject({code:'MAIL_STATE_AMBIGUOUS'});
    await expect(session.hasMessageId('')).rejects.toMatchObject({code:'MAIL_STATE_AMBIGUOUS'});
    await expect(session.hasMessageId('a'.repeat(301))).rejects.toMatchObject({code:'MAIL_STATE_AMBIGUOUS'});
    expect(search).not.toHaveBeenCalled();
  });
  it('refuses unsafe fallback when MOVE is not advertised', async () => {
    const imap = Object.assign(new EventEmitter(), { serverSupports: () => false, move: vi.fn() });
    connect.mockResolvedValue({ imap });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await expect(session.move!(1,'Archive')).rejects.toMatchObject({code:'MAIL_MOVE_UNSUPPORTED'});
    expect(imap.move).not.toHaveBeenCalled();
  });
  it('rejects a disconnected MOVE whose callback never arrives instead of leaving it pending', async () => {
    const imap = Object.assign(new EventEmitter(), { serverSupports: () => true, move: () => queueMicrotask(() => imap.emit('end')) });
    connect.mockResolvedValue({ imap });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await expect(session.move!(1,'Archive')).rejects.toMatchObject({code:'ECONNRESET'});
    expect(imap.listenerCount('end')).toBe(0);expect(imap.listenerCount('close')).toBe(0);
  });
  it('returns an omitted placeholder for an oversized advertised message without fetching its body', async () => {
    const f = connection({ 1: MAIL_FETCH_MAX_BYTES + 1 });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    const rows = await session.fetch([1]);
    expect(rows).toEqual([expect.objectContaining({ uid: 1, raw: Buffer.alloc(0), size: MAIL_FETCH_MAX_BYTES + 1, omitted: expect.stringContaining('64MiB') })]);
    expect(f.calls).toEqual([{ ids: [1], options: { size: true, markSeen: false } }]);
  });
  it('interleaves oversized placeholders without skipping unfetched normal UIDs', async () => {
    const f = connection({ 1: MAIL_FETCH_MAX_BYTES + 10, 2: 1024 });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    const rows = await session.fetch([1, 2]);
    expect(rows.map(r => r.uid)).toEqual([1, 2]);
    expect(rows[0].omitted).toContain('64MiB');
    expect(rows[1].omitted).toBeUndefined();
    expect(f.calls[1].ids).toEqual([2]);
  });
  it('fetches only a bounded UID prefix and leaves later messages for the next run', async () => {
    const f = connection({ 1: 40 * 1024 * 1024, 2: 40 * 1024 * 1024, 3: MAIL_FETCH_MAX_BYTES + 1 });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    expect((await session.fetch([1, 2, 3])).map(row => row.uid)).toEqual([1]);
    expect(f.calls[1].ids).toEqual([1]);
  });
  it('enforces actual stream bytes even when a server advertises a false size, destroys socket and returns omitted placeholder', async () => {
    const f = connection({ 1: 1 }, 65);
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    const rows = await session.fetch([1]);
    expect(rows).toEqual([expect.objectContaining({ uid: 1, raw: Buffer.alloc(0), omitted: expect.stringContaining('64MiB') })]);
    expect(f.destroy).toHaveBeenCalledOnce();
  });
  it('splits multi-message fetch batches at 24MiB while still allowing a legitimate single 34MiB message (25MiB attachment base64)', async () => {
    expect(MAIL_FETCH_BATCH_BYTES).toBe(24 * 1024 * 1024);
    const f1 = connection({ 1: 10 * 1024 * 1024, 2: 10 * 1024 * 1024, 3: 10 * 1024 * 1024 });
    const session1 = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    expect((await session1.fetch([1, 2, 3])).map(row => row.uid)).toEqual([1, 2]);
    expect(f1.calls[1].ids).toEqual([1, 2]);

    const f2 = connection({ 1: 34 * 1024 * 1024, 2: 1024 }, 34);
    const session2 = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    const rows2 = await session2.fetch([1, 2]);
    expect(rows2).toHaveLength(1);
    expect(rows2[0].uid).toBe(1);
    expect(rows2[0].omitted).toBeUndefined();
    expect(rows2[0].raw.length).toBe(34 * 1024 * 1024);
    expect(f2.calls[1].ids).toEqual([1]);

    const f3 = connection({ 1: 1024, 2: 1024 }, 13);
    const session3 = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await expect(session3.fetch([1, 2])).rejects.toMatchObject({ code: 'MAIL_MESSAGE_TOO_LARGE', liedSize: true });
    expect(f3.destroy).toHaveBeenCalledOnce();
  });
  it('rejects all disconnected IMAP operations cleanly and removes listeners', async () => {
    const makeImap = () => Object.assign(new EventEmitter(), {
      search: () => queueMicrotask(() => imap.emit('end')),
      fetch: () => { const f = new EventEmitter(); queueMicrotask(() => imap.emit('close')); return f; },
      destroy: vi.fn(),
    });
    let imap = makeImap();
    connect.mockResolvedValue({
      imap,
      getBoxes: () => new Promise(() => queueMicrotask(() => imap.emit('end'))),
      openBox: () => new Promise(() => queueMicrotask(() => imap.emit('close'))),
      append: () => new Promise(() => queueMicrotask(() => imap.emit('end'))),
    });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await expect(session.folders()).rejects.toMatchObject({ code: 'ECONNRESET' });
    await expect(session.open('INBOX')).rejects.toMatchObject({ code: 'ECONNRESET' });
    await expect(session.uidsAfter(0)).rejects.toMatchObject({ code: 'ECONNRESET' });
    await expect(session.hasMessageId('<a@b>')).rejects.toMatchObject({ code: 'ECONNRESET' });
    await expect(session.metadata!([1])).rejects.toMatchObject({ code: 'ECONNRESET' });
    await expect(session.append('Sent', Buffer.from('x'))).rejects.toMatchObject({ code: 'ECONNRESET' });
    await expect(session.fetch([1])).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(imap.listenerCount('end')).toBe(0);
    expect(imap.listenerCount('close')).toBe(0);
    expect(imap.listenerCount('error')).toBe(0);
  });
  it('retries transient pre-DATA connect failures and never retries send-stage or auth failures', async () => {
    let attempts = 0;
    const ok = await retryPreDataConnect(async () => {
      attempts++;
      if (attempts < 3) throw Object.assign(new Error('reset'), { code: 'ECONNRESET', mailStage: 'connect' });
      return 'connected';
    }, { requirePreDataStage: true, delaysMs: [1, 1] });
    expect(ok).toBe('connected');
    expect(attempts).toBe(3);

    let sendAttempts = 0;
    await expect(retryPreDataConnect(async () => {
      sendAttempts++;
      throw Object.assign(new Error('dropped during DATA'), { code: 'ECONNRESET', mailStage: 'send' });
    }, { requirePreDataStage: true, delaysMs: [1, 1] })).rejects.toMatchObject({ mailStage: 'send' });
    expect(sendAttempts).toBe(1);

    let authAttempts = 0;
    await expect(retryPreDataConnect(async () => {
      authAttempts++;
      throw Object.assign(new Error('bad password'), { code: 'EAUTH', mailStage: 'connect' });
    }, { requirePreDataStage: true, delaysMs: [1, 1] })).rejects.toMatchObject({ code: 'EAUTH' });
    expect(authAttempts).toBe(1);
  });
  it('skips concurrently deleted UIDs but rejects missing size metadata for an existing UID', async () => {
    connection({ 2: Number.NaN });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await expect(session.fetch([1, 2])).rejects.toMatchObject({ code: 'MAIL_MESSAGE_SIZE_UNKNOWN', missingSize: true, uid: 2 });
  });
  it('marks incomplete IMAP size metadata as missingSize: false so service does not skip healthy mail', async () => {
    const imap = {
      fetch() {
        const f = new EventEmitter();
        queueMicrotask(() => {
          f.emit('message', new EventEmitter());
          f.emit('end');
        });
        return f;
      },
    };
    connect.mockResolvedValue({ imap });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await expect(session.fetch([1])).rejects.toMatchObject({ code: 'MAIL_MESSAGE_SIZE_UNKNOWN', missingSize: false });
  });
  it('emits an empty_body omitted placeholder only when expectedSize === 0, and rejects unexpected empty bodies when expectedSize > 0', async () => {
    const f0 = connection({ 1: 0, 2: 0 }, 0);
    const session0 = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    const rows = await session0.fetch([1, 2]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      uid: 1,
      raw: Buffer.alloc(0),
      size: 0,
      omittedReason: 'empty_body',
      omitted: expect.stringContaining('未返回邮件正文'),
    });
    expect(rows[1]).toMatchObject({ uid: 2, size: 0, omittedReason: 'empty_body' });
    expect(f0.calls).toHaveLength(2);

    const fPos = connection({ 1: 120 }, 0);
    const sessionPos = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await expect(sessionPos.fetch([1])).rejects.toMatchObject({
      code: 'MAIL_EMPTY_BODY_UNEXPECTED',
      uid: 1,
      expectedSize: 120,
    });
    expect(fPos.destroy).toHaveBeenCalledOnce();
  });
  it('W115: keeps body stream error listener attached until after empty-body check triggers destroy', async () => {
    let activeStream: EventEmitter | null = null;
    const destroy = vi.fn(() => {
      activeStream?.emit('error', Object.assign(new Error('late reset'), { code: 'ECONNRESET' }));
    });
    const imap = {
      destroy,
      fetch(ids: number[], options: any) {
        const fetch = new EventEmitter();
        queueMicrotask(() => {
          const message = new EventEmitter();
          fetch.emit('message', message);
          if (options.size) {
            message.emit('attributes', { uid: ids[0], size: 120, flags: [] });
            message.emit('end');
            fetch.emit('end');
            return;
          }
          const stream = new EventEmitter();
          activeStream = stream;
          message.emit('attributes', { uid: ids[0], flags: [] });
          message.emit('body', stream);
          message.emit('end');
        });
        return fetch;
      },
    };
    connect.mockResolvedValue({ imap });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await expect(session.fetch([1])).rejects.toMatchObject({
      code: 'MAIL_EMPTY_BODY_UNEXPECTED',
      uid: 1,
      expectedSize: 120,
    });
    expect(destroy).toHaveBeenCalledOnce();
  });
  it('W115-Fix: keeps body stream error listener attached for async error emitted after empty-body done()', async () => {
    let activeStream: EventEmitter | null = null;
    const destroy = vi.fn(() => {
      queueMicrotask(() => {
        activeStream?.emit('error', Object.assign(new Error('async late reset'), { code: 'ECONNRESET' }));
      });
    });
    const imap = {
      destroy,
      fetch(ids: number[], options: any) {
        const fetch = new EventEmitter();
        queueMicrotask(() => {
          const message = new EventEmitter();
          fetch.emit('message', message);
          if (options.size) {
            message.emit('attributes', { uid: ids[0], size: 120, flags: [] });
            message.emit('end');
            fetch.emit('end');
            return;
          }
          const stream = new EventEmitter();
          activeStream = stream;
          message.emit('attributes', { uid: ids[0], flags: [] });
          message.emit('body', stream);
          message.emit('end');
        });
        return fetch;
      },
    };
    connect.mockResolvedValue({ imap });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await expect(session.fetch([1])).rejects.toMatchObject({
      code: 'MAIL_EMPTY_BODY_UNEXPECTED',
      uid: 1,
      expectedSize: 120,
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(destroy).toHaveBeenCalledOnce();
  });
  it('force-closes a cancelled connection instead of waiting for protocol logout', async () => {
    const f = connection({});
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await session.close(true);
    expect(f.destroy).toHaveBeenCalledOnce(); expect(f.end).not.toHaveBeenCalled();
  });
  it('destroys socket and rejects when an IMAP body stream emits an error', async () => {
    const destroy = vi.fn();
    const imap = {
      destroy,
      fetch(ids: number[], options: any) {
        const fetch = new EventEmitter();
        queueMicrotask(() => {
          const message = new EventEmitter();
          fetch.emit('message', message);
          if (options.size) {
            message.emit('attributes', { uid: ids[0], size: 100, flags: [] });
            message.emit('end');
            fetch.emit('end');
            return;
          }
          const stream = new EventEmitter();
          message.emit('body', stream);
          stream.emit('error', Object.assign(new Error('stream broken'), { code: 'ECONNRESET' }));
        });
        return fetch;
      },
    };
    connect.mockResolvedValue({ imap });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await expect(session.fetch([1])).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(destroy).toHaveBeenCalledOnce();
  });
  it('caps uidsAfter in ascending order from the oldest UIDs without skipping older mail', async () => {
    const rawUids = Array.from({ length: MAIL_SEARCH_MAX_UIDS + 120 }, (_, i) => i + 10).reverse();
    rawUids.push(5, 10, NaN, -1, 1.5);
    const search = vi.fn((_criteria: any, cb: (err: Error | null, uids: number[]) => void) => {
      queueMicrotask(() => cb(null, rawUids));
    });
    connect.mockResolvedValue({ imap: { search } });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    const result = await session.uidsAfter(9);
    expect(result).toHaveLength(MAIL_SEARCH_MAX_UIDS);
    expect(result[0]).toBe(10);
    expect(result[result.length - 1]).toBe(10 + MAIL_SEARCH_MAX_UIDS - 1);
    for (let i = 1; i < result.length; i++) {
      expect(result[i]).toBeGreaterThan(result[i - 1]);
    }
  });
  it('caps searchMessageId in ascending order and handles non-array results in hasMessageId', async () => {
    const ids = Array.from({ length: MAIL_SEARCH_MAX_UIDS + 25 }, (_, i) => i + 1).reverse();
    const search = vi.fn((_criteria: any, cb: (err: Error | null, uids: any) => void) => {
      queueMicrotask(() => cb(null, ids));
    });
    connect.mockResolvedValue({ imap: { search } });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    const found = await session.searchMessageId!('<msg@example.test>');
    expect(found).toHaveLength(MAIL_SEARCH_MAX_UIDS);
    expect(found[0]).toBe(1);
    expect(found[found.length - 1]).toBe(MAIL_SEARCH_MAX_UIDS);

    search.mockImplementationOnce((_criteria: any, cb: (err: Error | null, uids: any) => void) => queueMicrotask(() => cb(null, null)));
    expect(await session.hasMessageId('<msg@example.test>')).toBe(false);
    search.mockImplementationOnce((_criteria: any, cb: (err: Error | null, uids: any) => void) => queueMicrotask(() => cb(null, [42])));
    expect(await session.hasMessageId('<msg@example.test>')).toBe(true);
  });
  it('attaches body listener once and cleans up stream listeners on completion', async () => {
    const streams: EventEmitter[] = [];
    const messages: EventEmitter[] = [];
    const imap = {
      destroy: vi.fn(),
      fetch(ids: number[], options: any) {
        const fetch = new EventEmitter();
        queueMicrotask(() => {
          const message = new EventEmitter();
          messages.push(message);
          fetch.emit('message', message);
          if (options.size) {
            message.emit('attributes', { uid: ids[0], size: 5, flags: [] });
          } else {
            const s1 = new EventEmitter();
            const s2 = new EventEmitter();
            streams.push(s1, s2);
            message.emit('body', s1);
            s1.emit('data', Buffer.from('hello'));
            // A second unexpected body event must not duplicate payload or attach lingering listeners.
            message.emit('body', s2);
            s2.emit('data', Buffer.from('dup'));
            message.emit('attributes', { uid: ids[0], size: 5, flags: [] });
          }
          message.emit('end');
          fetch.emit('end');
        });
        return fetch;
      },
    };
    connect.mockResolvedValue({ imap });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    const rows = await session.fetch([1]);
    expect(rows).toHaveLength(1);
    expect(rows[0].raw.toString('utf8')).toBe('hello');
    expect(streams[0].listenerCount('data')).toBe(0);
    expect(streams[0].listenerCount('error')).toBe(0);
    expect(streams[0].listenerCount('end')).toBe(0);
    expect(streams[0].listenerCount('close')).toBe(0);
    expect(streams[1].listenerCount('data')).toBe(0);
    expect(messages[1].listenerCount('body')).toBe(0);
  });
  it('W173: marks session.destroyed after oversized single fetch destroy and force close', async () => {
    const f = connection({ 1: 1 }, 65);
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    expect(session.destroyed).toBe(false);
    const rows = await session.fetch([1]);
    expect(rows[0].omittedReason).toBe('oversized');
    expect(f.destroy).toHaveBeenCalledOnce();
    expect(session.destroyed).toBe(true);

    const f2 = connection({ 1: 10 }, 1);
    const session2 = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    expect(session2.destroyed).toBe(false);
    await session2.close(true);
    expect(f2.destroy).toHaveBeenCalledOnce();
    expect(session2.destroyed).toBe(true);
  });
  it('W173: rejects invalid afterUid cursor before calling imap.search', async () => {
    const search = vi.fn();
    connect.mockResolvedValue({ imap: { search } });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    await expect(session.uidsAfter(-1)).rejects.toMatchObject({ code: 'MAIL_INVALID_UID' });
    await expect(session.uidsAfter(1.5)).rejects.toMatchObject({ code: 'MAIL_INVALID_UID' });
    await expect(session.uidsAfter(Number.NaN)).rejects.toMatchObject({ code: 'MAIL_INVALID_UID' });
    await expect(session.uidsAfter(0xffffffff)).rejects.toMatchObject({ code: 'MAIL_INVALID_UID' });
    expect(search).not.toHaveBeenCalled();
  });
  it('W173 R2: marks session.destroyed when connection drops mid-operation with ECONNRESET', async () => {
    const imap = Object.assign(new EventEmitter(), {
      fetch: () => { const f = new EventEmitter(); queueMicrotask(() => imap.emit('end')); return f; },
      destroy: vi.fn(),
    });
    connect.mockResolvedValue({ imap });
    const session = await imapSmtpTransport.imap(config, { password: 'test' } as any, false);
    expect(session.destroyed).toBe(false);
    await expect(session.fetch([1])).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(session.destroyed).toBe(true);
  });
  it('W174: removes untagged parser listener on both PREAUTH failure and encrypted ready', async () => {
    const parsers: EventEmitter[] = [];
    let emitMode: 'preauth' | 'ready' = 'preauth';
    class FakeImap extends EventEmitter {
      _sock: { encrypted: boolean; destroy: ReturnType<typeof vi.fn> } = { encrypted: false, destroy: vi.fn() };
      _parser = new EventEmitter();
      _enqueue = vi.fn();
      serverSupports = vi.fn(() => false);
      destroy = vi.fn();
      connect() {
        parsers.push(this._parser);
        queueMicrotask(() => {
          if (emitMode === 'preauth') {
            this._parser.emit('untagged', { type: 'preauth' });
          } else {
            this._sock.encrypted = true;
            this.emit('ready');
          }
        });
      }
    }
    class FakeImapSimple extends EventEmitter {
      constructor(public imap: any) { super(); }
    }
    vi.resetModules();
    vi.doMock('imap', () => ({ default: FakeImap }));
    vi.doMock('imap-simple', () => ({ default: { connect, ImapSimple: FakeImapSimple } }));
    try {
      const { imapSmtpTransport: freshTransport } = await import('./transport');
      const starttlsConfig = { imapHost: 'mail.example.test', imapPort: 143, imapSecure: false } as EmailTransport;
      emitMode = 'preauth';
      await expect(freshTransport.imap(starttlsConfig, { username: 'u@example.test', password: 'pw' }, false)).rejects.toMatchObject({ code: 'MAIL_TLS_REQUIRED' });
      expect(parsers).toHaveLength(1);
      expect(parsers[0].listenerCount('untagged')).toBe(0);

      emitMode = 'ready';
      const session = await freshTransport.imap(starttlsConfig, { username: 'u@example.test', password: 'pw' }, false);
      expect(parsers).toHaveLength(2);
      expect(parsers[1].listenerCount('untagged')).toBe(0);
      await session.close(true).catch(() => undefined);
    } finally {
      vi.doUnmock('imap');
      vi.doUnmock('imap-simple');
      vi.resetModules();
    }
  });

  it('Wave 6 P1-6: IMAPS (imapSecure=true) 绑定 AbortSignal，abort 时立即销毁底层 socket 并拒绝 ETIMEDOUT', async () => {
    const instances: any[] = [];
    class FakeImplicitImap extends EventEmitter {
      _sock = { encrypted: true, destroy: vi.fn() };
      _parser = new EventEmitter();
      destroy = vi.fn();
      connect() {
        instances.push(this);
        // 永不 emit ready，模拟远端黑洞挂死
      }
    }
    class FakeImapSimple extends EventEmitter {
      constructor(public imap: any) { super(); }
    }
    vi.resetModules();
    vi.doMock('imap', () => ({ default: FakeImplicitImap }));
    vi.doMock('imap-simple', () => ({ default: { connect, ImapSimple: FakeImapSimple } }));
    try {
      const { imapSmtpTransport: freshTransport } = await import('./transport');
      const ac = new AbortController();
      const pending = freshTransport.imap(
        { imapHost: 'imap.mock.test', imapPort: 993, imapSecure: true } as EmailTransport,
        { username: 'u@mock.test', password: 'pw' },
        false,
        ac.signal,
      );
      for (let i = 0; i < 40 && instances.length === 0; i++) await new Promise(r => setTimeout(r, 5));
      expect(instances).toHaveLength(1);
      ac.abort();
      await expect(pending).rejects.toMatchObject({ code: 'ETIMEDOUT' });
      expect(instances[0]._sock.destroy).toHaveBeenCalled();
      expect(instances[0].destroy).toHaveBeenCalled();
    } finally {
      vi.doUnmock('imap');
      vi.doUnmock('imap-simple');
      vi.resetModules();
    }
  });
});
