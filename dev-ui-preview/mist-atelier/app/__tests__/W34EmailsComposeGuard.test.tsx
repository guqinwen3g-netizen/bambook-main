// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';

const store = vi.hoisted(() => ({
  state: null as MistState | null,
  loading: false,
  error: '',
  saving: false,
  pending: null as any,
  run: vi.fn(),
  refresh: vi.fn(),
  recover: vi.fn(),
  uploadFile: vi.fn(),
  downloadFile: vi.fn(),
  mail: vi.fn(),
  closeMailReview: vi.fn(),
}));

const session = vi.hoisted(() => ({ denied: new Set<string>() }));

vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => store }));
vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    user: { id: 'sales', displayName: '顾言' },
    sessionKey: 's',
    hasPermission: (p: string) => !session.denied.has(p),
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

import { EmailsPage } from '../pages/modules/EmailsPage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const go = vi.fn();
let idSeq = 0;
const ctx = { id: () => `id-${++idSeq}`, now: '2026-10-14T02:00:00Z', actorName: '顾言' } as any;

const transport = {
  imapHost: 'mail.sylway.cloud',
  imapPort: 993,
  imapSecure: true,
  smtpHost: 'mail.sylway.cloud',
  smtpPort: 587,
  smtpSecure: false,
  username: 'sales@sylway.cloud',
};

function dualMailboxState(): MistState {
  const s = createMistState(ctx, 'empty') as any;
  s.email.accounts = [
    {
      id: 'acc-a',
      address: 'sales@sylway.cloud',
      displayName: '业务个人邮箱',
      kind: 'personal',
      ownerName: '顾言',
      memberNames: [],
      aliases: [],
      signature: '',
      connection: 'connected',
      lastSyncAt: '2026-10-14T01:00:00Z',
      failedFolders: [],
      example: false,
      ownerId: 'sales',
      memberIds: [],
      transport,
      credentialSet: true,
      lastError: null,
      folders: [],
    },
    {
      id: 'acc-b',
      address: 'orders@sylway.cloud',
      displayName: '订单共享邮箱',
      kind: 'shared',
      ownerName: '管理员',
      memberNames: ['顾言'],
      aliases: [],
      signature: '',
      connection: 'connected',
      lastSyncAt: '2026-10-14T01:00:00Z',
      failedFolders: [],
      example: false,
      ownerId: 'admin',
      memberIds: ['sales'],
      transport: { ...transport, username: 'orders@sylway.cloud' },
      credentialSet: true,
      lastError: null,
      folders: [],
    },
  ];
  s.email.messages = [
    {
      id: 'mail-inbox-1',
      accountId: 'acc-a',
      folder: 'inbox',
      threadId: 't1',
      from: { name: '客户', address: 'buyer@partner.test' },
      to: [{ name: '顾言', address: 'sales@sylway.cloud' }],
      cc: [],
      subject: '秋季大衣报价确认',
      body: '请确认单价与交期',
      at: '2026-10-14T01:00:00Z',
      attachments: [],
      read: true,
      starred: true,
      important: false,
      category: { label: '', source: 'none', detail: '' },
      extracted: [],
      links: [],
      followUpTaskIds: [],
      submissions: [],
      example: false,
      remote: { folder: 'INBOX', uid: 7, uidValidity: 1 },
      messageId: '<m1@partner.test>',
    },
    {
      id: 'mail-sent-1',
      accountId: 'acc-b',
      folder: 'sent',
      threadId: 't2',
      from: { name: '订单组', address: 'orders@sylway.cloud' },
      to: [{ name: '客户', address: 'buyer@partner.test' }],
      cc: [],
      subject: '已发出PI通知',
      body: '附件为正式PI',
      at: '2026-10-14T00:30:00Z',
      attachments: [],
      read: true,
      starred: false,
      important: false,
      category: { label: '', source: 'none', detail: '' },
      extracted: [],
      links: [],
      followUpTaskIds: [],
      submissions: [],
      example: false,
      remote: { folder: 'Sent', uid: 9, uidValidity: 1 },
      messageId: '<m2@sylway.cloud>',
    },
  ];
  s.email.drafts = [
    {
      id: 'draft-1',
      accountId: 'acc-a',
      from: 'sales@sylway.cloud',
      to: 'buyer@partner.test',
      cc: '',
      bcc: '',
      subject: '草稿初始主题',
      body: '草稿初始正文',
      template: '',
      links: [],
      fileIds: [],
      createdAt: '2026-10-14T01:00:00Z',
      updatedAt: '2026-10-14T01:30:00Z',
      updatedBy: '顾言',
    },
  ];
  return s as MistState;
}

function Harness({ id }: { id?: string }) {
  const navGuard = usePageNavigationController();
  const wrappedGo = React.useCallback(
    (view: string, nextId?: string, target?: any, options?: any) => {
      navGuard.attempt(() => go(view, nextId, target, options));
    },
    [navGuard],
  );
  return (
    <MistRoot>
      <ToastProvider>
        <PageNavigationGuardContext.Provider value={navGuard.register}>
          <Nav.Provider
            value={{
              route: { view: 'emails', id },
              go: wrappedGo,
              theme: 'light',
              toggleTheme: vi.fn(),
              openPalette: vi.fn(),
              openAI: vi.fn(),
            }}
          >
            <EmailsPage />
          </Nav.Provider>
        </PageNavigationGuardContext.Provider>
      </ToastProvider>
    </MistRoot>
  );
}

function render(id?: string) {
  act(() => root.render(<Harness id={id} />));
}

const button = (label: string) =>
  [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

const navButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('.mist-mail-navitem')].find(b =>
    b.querySelector('.mist-mail-navlabel')?.textContent?.startsWith(label),
  )!;

async function click(node: HTMLElement) {
  await act(async () => {
    node.click();
  });
}

function typeField(label: string, value: string) {
  const el = document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

beforeEach(() => {
  session.denied = new Set();
  store.state = dualMailboxState();
  store.run.mockReset();
  store.run.mockResolvedValue({ result: {} });
  store.mail.mockReset();
  store.recover.mockReset();
  store.closeMailReview.mockReset();
  store.pending = null;
  store.saving = false;
  store.downloadFile.mockReset();
  go.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('W34 Track 1: EmailsPage compose navigation guard, composeKey refresh & cross-mailbox draft send', () => {
  it('guards left-nav folder, view and mailbox clicks when compose is dirty: cancel keeps compose & active highlight, confirm closes compose and switches view', async () => {
    render();
    expect(navButton('收件箱').getAttribute('data-active')).toBe('true');
    expect(navButton('全部邮箱').getAttribute('data-active')).toBe('true');

    await click(button('写邮件')!);
    expect(document.querySelector('.mist-mail-composer')).not.toBeNull();
    typeField('主题', '未保存的报价草稿');
    typeField('正文', '重要内容不能丢失');

    // 1. Click folder 已发送 -> opens unsaved dialog, highlight stays on 收件箱
    await click(navButton('已发送'));
    expect(document.body.textContent).toContain('离开此页面？');
    expect(navButton('收件箱').getAttribute('data-active')).toBe('true');
    expect(navButton('已发送').getAttribute('data-active')).toBeNull();

    // Cancel (继续编辑) -> stays in compose with content preserved & highlight unchanged
    await click(button('继续编辑')!);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('.mist-mail-composer')).not.toBeNull();
    expect((document.querySelector('[aria-label="主题"]') as HTMLInputElement).value).toBe('未保存的报价草稿');
    expect(navButton('收件箱').getAttribute('data-active')).toBe('true');
    expect(navButton('已发送').getAttribute('data-active')).toBeNull();

    // 2. Click view 星标 -> opens unsaved dialog, cancel keeps compose & highlight
    await click(navButton('星标'));
    expect(document.body.textContent).toContain('离开此页面？');
    expect(navButton('星标').getAttribute('data-active')).toBeNull();
    await click(button('继续编辑')!);
    expect(document.querySelector('.mist-mail-composer')).not.toBeNull();

    // 3. Click mailbox 订单共享邮箱 -> opens unsaved dialog, account highlight stays on 全部邮箱
    await click(navButton('订单共享邮箱'));
    expect(document.body.textContent).toContain('离开此页面？');
    expect(navButton('全部邮箱').getAttribute('data-active')).toBe('true');
    expect(navButton('订单共享邮箱').getAttribute('data-active')).toBeNull();
    await click(button('继续编辑')!);
    expect(document.querySelector('.mist-mail-composer')).not.toBeNull();

    // 4. Confirm leave to 已发送 -> closes compose and switches folder + highlight
    await click(navButton('已发送'));
    await click(button('放弃更改离开')!);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('.mist-mail-composer')).toBeNull();
    expect(navButton('已发送').getAttribute('data-active')).toBe('true');
    expect(navButton('收件箱').getAttribute('data-active')).toBeNull();
    expect(host.querySelector('.mist-mail-listtitle')?.textContent).toBe('已发送');
    expect(host.textContent).toContain('已发出PI通知');

    // 5. Dirty compose -> confirm leave via mailbox switch closes compose and filters to mailbox
    await click(button('写邮件')!);
    typeField('主题', '切邮箱测试');
    await click(navButton('订单共享邮箱'));
    expect(document.body.textContent).toContain('离开此页面？');
    await click(button('放弃更改离开')!);
    expect(document.querySelector('.mist-mail-composer')).toBeNull();
    expect(navButton('订单共享邮箱').getAttribute('data-active')).toBe('true');
    expect(navButton('全部邮箱').getAttribute('data-active')).toBeNull();
  });

  it('closes clean compose immediately on left-nav folder/mailbox clicks without showing a confirm dialog', async () => {
    render();
    await click(button('写邮件')!);
    expect(document.querySelector('.mist-mail-composer')).not.toBeNull();

    await click(navButton('草稿'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('.mist-mail-composer')).toBeNull();
    expect(navButton('草稿').getAttribute('data-active')).toBe('true');
    expect(host.textContent).toContain('草稿初始主题');

    await click(button('写邮件')!);
    await click(navButton('业务个人邮箱'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('.mist-mail-composer')).toBeNull();
    expect(navButton('业务个人邮箱').getAttribute('data-active')).toBe('true');
  });

  it('clears route.id once on confirmed left-nav exit from a routed reply without triggering a duplicate guard dialog', async () => {
    render('mail-inbox-1');
    await click(button('回复')!);
    typeField('正文', '追加回复内容');

    await click(navButton('已发送'));
    expect(document.body.textContent).toContain('离开此页面？');
    await click(button('继续编辑')!);
    expect(go).not.toHaveBeenCalled();

    await click(navButton('已发送'));
    await click(button('放弃更改离开')!);
    expect(document.querySelector('.mist-mail-composer')).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(navButton('已发送').getAttribute('data-active')).toBe('true');
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith('emails', undefined, undefined, { keepScroll: true });
  });

  it('routes editDraft and respond through openCompose to refresh composeKey with zero stale local form state', async () => {
    // 1. editDraft: open draft-1, mutate subject & expand CC, discard, then re-open draft-1 -> clean remount
    render('draft-1');
    await click(button('继续编辑')!);
    expect((document.querySelector('[aria-label="主题"]') as HTMLInputElement).value).toBe('草稿初始主题');
    typeField('主题', '脏数据残留测试');
    await click(button('抄送 / 密送')!);
    typeField('抄送', 'stale@partner.test');
    expect(document.querySelector('[aria-label="抄送"]')).not.toBeNull();

    await click(button('关闭')!);
    await click(button('放弃更改离开')!);
    expect(document.querySelector('.mist-mail-composer')).toBeNull();

    await click(button('继续编辑')!);
    expect((document.querySelector('[aria-label="主题"]') as HTMLInputElement).value).toBe('草稿初始主题');
    expect(document.querySelector('[aria-label="抄送"]')).toBeNull();
    // Clean state: left-nav click exits without dirty confirmation
    await click(navButton('收件箱'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('.mist-mail-composer')).toBeNull();

    // 2. respond: reply to mail-inbox-1, mutate body & expand CC, discard, then reply & forward again -> clean remount
    render('mail-inbox-1');
    await click(button('回复')!);
    expect((document.querySelector('[aria-label="主题"]') as HTMLInputElement).value).toBe('Re: 秋季大衣报价确认');
    await click(button('抄送 / 密送')!);
    typeField('抄送', 'leftover@partner.test');
    typeField('正文', '不应残留的回复草稿');

    await click(navButton('收件箱'));
    await click(button('放弃更改离开')!);
    expect(document.querySelector('.mist-mail-composer')).toBeNull();

    await click(host.querySelector<HTMLElement>('[data-mail-row="mail-inbox-1"]')!);
    await click(button('回复')!);
    expect((document.querySelector('[aria-label="正文"]') as HTMLTextAreaElement).value).not.toContain('不应残留的回复草稿');
    expect(document.querySelector('[aria-label="抄送"]')).toBeNull();
    await click(button('关闭')!);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('.mist-mail-composer')).toBeNull();

    await click(button('转发')!);
    expect((document.querySelector('[aria-label="主题"]') as HTMLInputElement).value).toBe('Fwd: 秋季大衣报价确认');
    expect((document.querySelector('[aria-label="收件人"]') as HTMLInputElement).value).toBe('');
  });

  it('switches sender mailbox while editing an existing draft and submits cross-mailbox direct send cleanly', async () => {
    store.mail.mockResolvedValueOnce({ send: { id: 'send-cross-1', status: 'sent' } });
    render('draft-1');
    await click(button('继续编辑')!);

    // Switch sender from acc-a to acc-b
    typeField('发件人', 'acc-b\norders@sylway.cloud');

    // Click Send -> verify confirmation dialog reflects acc-b
    const sendBtn = [...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === '发送').at(-1)!;
    await click(sendBtn);
    const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
    expect(dialog.textContent).toContain('确认发送');
    expect(dialog.textContent).toContain('订单共享邮箱 · orders@sylway.cloud');

    // Confirm send -> passes draftId + target accountId=acc-b and closes compose cleanly
    await click(button('确认发送')!);
    expect(store.mail).toHaveBeenCalledTimes(1);
    expect(store.mail.mock.calls[0][0]).toMatchObject({
      kind: 'send',
      draftId: 'draft-1',
      input: expect.objectContaining({
        accountId: 'acc-b',
        from: 'orders@sylway.cloud',
        to: 'buyer@partner.test',
        subject: '草稿初始主题',
      }),
    });
    expect(document.querySelector('.mist-mail-composer')).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
