import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import * as contract from '../shared/mistWorkspace';
import { projectState } from './access';
import { extractFileText } from './agentFileText';
import { extractOfficeText } from './agentOfficeText';
import { MistPrivateFiles, validateFileInput } from './files';
import { MistRepository } from './repository';
import { ImapSimpleSession, imapSmtpTransport } from './mail/transport';
import { MistMailStateWorker } from './mail/stateWorker';
import { observeMailState } from './mail/stateProtocol';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';

const ctx = { id: randomUUID, now: '2026-12-28T04:00:00.000Z', actorName: 'tester', actorId: 'owner' };

describe('Wave F1: Mail, Calendar, Task, Privacy & Extractor Guards', () => {
  it('P0-1 & P1-11: hides sensitive attachments on shared mailbox drafts/sends (even after purge) and masks shared attachment names', () => {
    const state = contract.createMistState(ctx, 'empty');
    state.files.push(
      { id: 'f-draft-cost', name: '内部成本核算单USD12.5-毛利18%.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'ws/f-draft-cost', createdAt: ctx.now, sha256: 'a'.repeat(64) },
      { id: 'f-send-bank', name: '银行水单6222021234567890123.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'ws/f-send-bank', createdAt: ctx.now, sha256: 'b'.repeat(64) },
      { id: 'f-msg-cost', name: '单件成本USD15.8-毛利22%.pdf', mimeType: 'application/pdf', size: 140, storageKey: 'ws/f-msg-cost', createdAt: ctx.now, sha256: 'c'.repeat(64) },
      { id: 'f-normal', name: 'packing-list.pdf', mimeType: 'application/pdf', size: 160, storageKey: 'ws/f-normal', createdAt: ctx.now, sha256: 'd'.repeat(64) },
    );
    state.email.accounts.push({
      id: 'shared-1', name: '公用业务箱', address: 'sales@example.test', kind: 'shared',
      ownerId: 'owner', memberIds: ['owner', 'staff'], aliases: [], folders: [], connection: 'connected',
    } as any);
    state.email.drafts.push({
      id: 'd-1', accountId: 'shared-1', from: 'sales@example.test', to: [], cc: [], bcc: [],
      subject: '成本草稿', body: '毛利 18%', template: '', links: [], fileIds: ['f-draft-cost'], updatedAt: ctx.now,
    } as any);
    state.email.sends.push({
      id: 's-1', accountId: 'shared-1', from: 'sales@example.test', to: [], cc: [], bcc: [],
      subject: '付款水单', body: '已打款水单', status: 'sent', links: [], fileIds: ['f-send-bank'], at: ctx.now,
    } as any);
    state.email.messages.push({
      id: 'm-1', accountId: 'shared-1', folder: 'inbox', read: false, starred: false,
      from: { name: 'A', address: 'a@example.test' }, to: [], cc: [],
      subject: '报价讨论', body: '详见附件', at: ctx.now,
      attachments: [
        { id: 'att-1', name: '单件成本USD15.8-毛利22%.pdf', size: 140, contentType: 'application/pdf', fileId: 'f-msg-cost' },
        { id: 'att-2', name: 'packing-list.pdf', size: 160, contentType: 'application/pdf', fileId: 'f-normal' },
      ],
    } as any);

    const lowActor = { ...testActor('staff'), roles: [], permissions: ['emails:read'], authorizationLoaded: true as const };
    const projected = projectState(state, lowActor, () => contract.createMistState(ctx, 'empty'), 'owner').state;
    const visibleIds = projected.files.map(f => f.id);
    expect(visibleIds).toContain('f-normal');
    expect(visibleIds).not.toContain('f-draft-cost');
    expect(visibleIds).not.toContain('f-send-bank');
    expect(visibleIds).not.toContain('f-msg-cost');
    // Shared message attachment name must be masked so raw cost/margin figures do not leak.
    const msgAttName = projected.email.messages[0].attachments[0].name;
    expect(msgAttName).not.toContain('15.8');
    expect(msgAttName).not.toContain('22%');
  });

  it('P0-2, P0-3 & P0-4: strips market.marginFloors, profit/procurement notifications, and payable bill classify tax-base events', () => {
    const state = contract.createMistState(ctx, 'empty');
    state.market.marginFloors = [{ id: 'mf-1', version: 1, minMarginPercent: 18.5, reason: '底线利润', setAt: ctx.now, setBy: '老板' } as any];
    state.events.push(
      { id: 'ev-mf', entityType: 'pricing', entityId: 'mf-1', actor: '老板', at: ctx.now, text: '设置最低毛利率 V1：18.5% · 旺季底线', fileIds: [] },
      { id: 'ev-bill', entityType: 'payable', entityId: 'bill-1', actor: '财务', at: ctx.now, text: '核对票种：增值税专票 · 13% 进项税额 6500 元', fileIds: [] },
    );
    state.notifications.push(
      { id: 'n-q', recipientIds: ['staff'], title: '报价审批驳回：毛利率 14.2% 低于底线 18.5%', detail: '请提价至毛利 20%', at: ctx.now, readAt: null, target: { view: 'quotations', id: 'q-1' } },
      { id: 'n-p', recipientIds: ['staff'], title: '采购合同退回供应商：扣款 USD 1,250.00，运费 CNY 800', detail: '单价 45.50 变更至 42.00', at: ctx.now, readAt: null, target: { view: 'orders/detail', id: 'o-1' } },
    );

    const reader = {
      ...testActor('staff'),
      roles: [],
      permissions: ['quotations:read', 'orders:read', 'procurement:read', 'invoices:read', 'vouchers:read'],
      authorizationLoaded: true as const,
    };
    const projected = projectState(state, reader, () => contract.createMistState(ctx, 'empty'), 'owner').state;

    expect(projected.market.marginFloors).toEqual([]);
    expect(projected.events.find(e => e.id === 'ev-mf')).toBeUndefined();
    const pricingReader = { ...reader, permissions: [...reader.permissions, 'pricing:read'] };
    const projectedWithPricing = projectState(state, pricingReader, () => contract.createMistState(ctx, 'empty'), 'owner').state;
    const pricingEvent = projectedWithPricing.events.find(e => e.id === 'ev-mf')!;
    expect(pricingEvent.text).not.toContain('18.5%');
    const billEvent = projected.events.find(e => e.id === 'ev-bill')!;
    expect(billEvent.text).toBe('核对票种：增值税专票');
    expect(billEvent.text).not.toContain('6500');
    const qNotice = projected.notifications.find(n => n.id === 'n-q')!;
    expect(qNotice.title).not.toContain('14.2%');
    expect(qNotice.detail).not.toContain('20%');
    const pNotice = projected.notifications.find(n => n.id === 'n-p')!;
    expect(pNotice.title).not.toContain('1,250');
    expect(pNotice.title).not.toContain('800');
    expect(pNotice.detail).not.toContain('45.50');
  });

  it('P0-5, P0-6, P1-9 & P2-13: blocks IMAP CRLF injection, binds this in stateWorker, uses EXAMINE for read-only open, and avoids imap-simple close crash', async () => {
    const state = contract.createMistState(ctx, 'empty');
    expect(() =>
      contract.applyMistCommand(state, {
        type: 'email.account.save',
        payload: {
          input: {
            displayName: 'Bad', address: 'a@example.test', kind: 'personal', signature: '', aliases: [],
            transport: { imapHost: 'imap.example.test', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.test', smtpPort: 465, smtpSecure: true, username: 'user\r\nA02 LOGOUT' },
          },
        },
      } as any, ctx),
    ).toThrow(/换行|控制字符/);

    await expect(
      imapSmtpTransport.imap(
        { imapHost: '1.2.3.4', imapPort: 993, imapSecure: true, smtpHost: '1.2.3.4', smtpPort: 465, smtpSecure: true },
        { username: 'ok', password: 'secret\r\nINJECTED' },
        false,
      ),
    ).rejects.toMatchObject({ code: 'MAIL_AUTH_FAILED' });

    // Real ImapSimpleSession class instance: open(path, false) must call imap.openBox(path, true, cb), close(false) must call imap.end(), and metadata/move must preserve `this`.
    const openBoxSpy = vi.fn((_path: string, _readOnly: boolean, cb: any) => cb(null, { uidvalidity: 7, uidnext: 10 }));
    const endSpy = vi.fn();
    const connEndSpy = vi.fn();
    const listeners = new Map<string, Array<(...args: any[]) => void>>();
    const mockImap = {
      openBox: openBoxSpy,
      end: endSpy,
      destroy: vi.fn(),
      serverSupports: () => true,
      addFlags: (_uid: number, _flag: string, cb: any) => cb(null),
      fetch: () => {
        const fetchListeners: Record<string, Array<(...args: any[]) => void>> = {};
        const emitter = {
          on: (ev: string, fn: any) => { (fetchListeners[ev] ||= []).push(fn); return emitter; },
          once: (ev: string, fn: any) => { (fetchListeners[ev] ||= []).push(fn); return emitter; },
        };
        queueMicrotask(() => {
          for (const fn of fetchListeners.message || []) {
            fn({ once: (ev: string, cb: any) => { if (ev === 'attributes') cb({ uid: 42, flags: ['\\Seen'] }); } });
          }
          for (const fn of fetchListeners.end || []) fn();
        });
        return emitter;
      },
      once: (ev: string, fn: any) => { (listeners.get(ev) || listeners.set(ev, []).get(ev)!).push(fn); },
      removeListener: () => undefined,
    };
    const realSession = new ImapSimpleSession({
      imap: mockImap,
      getBoxes: async () => ({ INBOX: { attribs: [] } }),
      openBox: vi.fn(),
      end: connEndSpy,
    });

    await realSession.open('INBOX', false);
    expect(openBoxSpy).toHaveBeenCalledWith('INBOX', true, expect.any(Function));

    // Verify MistMailStateWorker works with a real ImapSimpleSession class instance (previously threw TypeError on unbound metadataFn).
    const job: any = {
      id: 'job-1', workspaceId: randomUUID(), accountId: 'acc-1', messageId: 'msg-1', source: 1, sourceHash: 'h',
      operation: { kind: 'flag', flag: 'read', value: true },
      authority: { userId: 'owner', companyId: null },
      version: 1,
    };
    const fakeRepo: any = {
      claimMailState: vi.fn(async () => ({ job, actor: { userId: 'owner' } })),
      assertMailSync: vi.fn(async () => undefined),
      planMailState: vi.fn(async (j: any, attempt: any) => ({ ...j, attempt })),
      rememberMailState: vi.fn(async () => undefined),
      executeMail: vi.fn(async () => undefined),
      failMailState: vi.fn(async () => { throw new Error('Should not failMailState on real ImapSimpleSession'); }),
    };
    const fakeMail: any = {
      openStateSession: vi.fn(async () => ({
        session: realSession,
        state: {
          email: {
            accounts: [],
            messages: [{ id: 'msg-1', accountId: 'acc-1', folder: 'inbox', source: 1, remote: { folder: 'INBOX', uid: 42, uidValidity: 7 } }],
          },
        },
      })),
    };
    const worker = new MistMailStateWorker(fakeRepo, fakeMail);
    await (worker as any).perform(job, new AbortController().signal);
    expect(fakeRepo.executeMail).toHaveBeenCalledTimes(1);
    expect(endSpy).toHaveBeenCalledTimes(1);
    expect(connEndSpy).not.toHaveBeenCalled();

    // P2-15: observeMailState stops immediately once session.destroyed becomes true.
    const destroyedSession: any = {
      destroyed: false,
      open: vi.fn(async () => { destroyedSession.destroyed = true; throw new Error('transient'); }),
      metadata: vi.fn(async () => []),
      fetch: vi.fn(async () => []),
      folders: vi.fn(async () => []),
      uidsAfter: vi.fn(async () => []),
      close: vi.fn(async () => undefined),
    };
    await observeMailState(
      destroyedSession,
      [
        { id: 'm1', remote: { folder: 'INBOX', uid: 1, uidValidity: 1 } } as any,
        { id: 'm2', remote: { folder: 'Sent', uid: 2, uidValidity: 1 } } as any,
      ],
      [{ remote: 'INBOX', folder: 'inbox' }, { remote: 'Sent', folder: 'sent' }],
      0,
      async () => undefined,
    );
    expect(destroyedSession.open).toHaveBeenCalledTimes(1);
  });

  it('P1-7 & P1-8: preserves email calendar targets, blocks low-priv edits/deletes on email calendar items, rejects malformed targets & cross-mailbox task reassignment', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'wave-f1-cal-'));
    try {
      const db = new MemoryMistDatabase();
      const auth = testAuthority();
      auth.users.set('owner', { active: true, permissions: ['emails:read', 'emails:write', 'orders:read', 'orders:write'] });
      auth.users.set('reader', { active: true, permissions: ['emails:read', 'orders:read'] });
      auth.users.set('outsider', { active: true, permissions: ['emails:read', 'emails:write'] });
      const repo = new MistRepository(db, contract, new MistPrivateFiles(dir), auth.authorize, () => new Date(ctx.now));
      const ws = await repo.create({ ...testActor('owner'), roles: [], authorizationLoaded: true }, { name: 'CalGuard', seed: 'empty' });
      const st = db.workspaces.get(ws.id).state;
      st.memberIds = ['reader', 'outsider'];
      st.email.accounts.push({ id: 'shared-1', name: '共享箱', address: 's@example.test', kind: 'shared', ownerId: 'owner', memberIds: ['owner', 'reader'], aliases: [], folders: [], connection: 'connected' });
      st.email.messages.push({ id: 'em-1', accountId: 'shared-1', folder: 'inbox', read: false, starred: false, from: { name: 'A', address: 'a@example.test' }, to: [], cc: [], subject: '密', body: '密', at: ctx.now, attachments: [] });
      st.calendar.push({ id: 'cal-em', title: '邮件跟进', date: '2026-12-28', time: '10:00', note: '', target: { view: 'emails', id: 'em-1' } });
      st.tasks.push({ id: 'task-em', title: '跟进邮件', due: '2026-12-29', done: false, kind: 'email-follow-up', target: { view: 'emails', id: 'em-1' }, assigneeIds: ['owner'] });

      const readerActor = { ...testActor('reader'), roles: [], authorizationLoaded: true as const };
      const ownerActor = { ...testActor('owner'), roles: [], authorizationLoaded: true as const };

      // emails:read-only member cannot edit/strip target or delete an email calendar item
      await expect(repo.execute(readerActor, ws.id, {
        requestId: 'cal-strip-1', expectedRevision: 0,
        command: { type: 'calendar.save', payload: { id: 'cal-em', title: '脱敏逃逸', date: '2026-12-28', time: '10:00', note: '' } } as any,
      })).rejects.toMatchObject({ status: 403 });
      await expect(repo.execute(readerActor, ws.id, {
        requestId: 'cal-del-1', expectedRevision: 0,
        command: { type: 'calendar.delete', payload: { id: 'cal-em' } } as any,
      })).rejects.toMatchObject({ status: 403 });

      // Even emails:write owner editing without `target` preserves old.target (never escapes mailbox isolation)
      await repo.execute(ownerActor, ws.id, {
        requestId: 'cal-edit-keep', expectedRevision: 0,
        command: { type: 'calendar.save', payload: { id: 'cal-em', title: '更新标题', date: '2026-12-28', time: '11:00', note: 'ok' } } as any,
      });
      expect(db.workspaces.get(ws.id).state.calendar.find((c: any) => c.id === 'cal-em').target).toEqual({ view: 'emails', id: 'em-1' });

      // Malformed non-object target rejected with 422
      await expect(repo.execute(ownerActor, ws.id, {
        requestId: 'cal-bad-target', expectedRevision: 1,
        command: { type: 'calendar.save', payload: { title: 'Bad', date: '2026-12-28', time: '11:00', note: '', target: 'payables' } } as any,
      })).rejects.toMatchObject({ status: 422 });

      // Reassigning email-follow-up task to someone without access to that mailbox fails 422
      await expect(repo.execute(ownerActor, ws.id, {
        requestId: 'task-orphan', expectedRevision: 1,
        command: { type: 'task.save', payload: { id: 'task-em', title: '跟进邮件', due: '2026-12-30', assigneeId: 'outsider' } } as any,
      })).rejects.toMatchObject({ status: 422 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('P1-10, P2-12 & P2-16: handles binary .txt without OOM, \u0130 HTML tags, out-of-range Excel serial dates, and >60 Chinese char multipart filenames', async () => {
    // P1-10: binary buffer disguised as .txt fails fast without huge regex match arrays
    const garbage = Buffer.alloc(512 * 1024, 0xff);
    const res = await extractFileText({ name: 'fake.txt', mimeType: 'text/plain' }, garbage, 4000);
    expect(res.kind).toBe('unreadable');

    // P2-16: HTML table containing Turkish dotted capital I (\u0130) preserves skip-tag offsets
    const htmlXls = Buffer.from(`<table><tr><td>\u0130stanbul</td><td><style>body{color:red}</style>OK</td></tr></table>`, 'utf8');
    const htmlRes = await extractFileText({ name: 'report.xls', mimeType: 'text/html' }, htmlXls, 4000);
    expect(htmlRes.kind).toBe('xlsx');
    expect(htmlRes.text).toContain('OK');
    expect(htmlRes.text).not.toContain('color:red');

    // P2-12: .xlsx date-styled cell containing a 12-digit barcode number falls back to raw value instead of RangeError
    const zip = zipSync({
      'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
      'xl/styles.xml': strToU8('<styleSheet><cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>'),
      'xl/worksheets/sheet1.xml': strToU8('<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>202612270001</v></c><c r="B1" s="0"><v>46019</v></c></row></sheetData></worksheet>'),
    });
    const office = await extractOfficeText('xlsx', Buffer.from(zip), 4000);
    expect(office.text).toContain('202612270001');
    expect(office.text).toContain('2025-12-28');

    // P2-16: 80 Chinese characters encoded as latin1 multipart filename (240 bytes raw, 80 UTF-8 chars <= 180) must pass validateFileInput
    const chineseName = `${'面料工艺单'.repeat(16)}.pdf`; // 84 chars
    const latin1Raw = Buffer.from(chineseName, 'utf8').toString('latin1');
    expect(latin1Raw.length).toBeGreaterThan(180);
    const meta = validateFileInput({ bytes: Buffer.from('ok'), name: latin1Raw, mimeType: 'application/pdf', multipartFilename: true });
    expect(meta.size).toBe(2);
  });
});
