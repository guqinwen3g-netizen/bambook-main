// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { createMistState } from '../../../../../server/src/shared/mistWorkspace';
import type { EmailMessage } from '../../../../../server/src/shared/mistEmail';
import { AssistantConversationProvider, useAssistantConversation } from '../../runtime/assistantConversation';

const seam = vi.hoisted(() => ({
  mail: vi.fn(),
  go: vi.fn(),
  session: {
    sessionKey: 'sess-mail',
    user: { id: 'u-mail', displayName: '邮件业务员' },
    hasPermission: (_scope: string) => true,
  },
  workspace: { id: 'ws-mail', revision: 4 },
  lastXiaozhuQuestion: '',
}));

vi.mock('../../runtime/workspace', () => ({
  useMistWorkspace: () => ({ mail: seam.mail, workspace: seam.workspace }),
}));
vi.mock('../../runtime/auth', () => ({
  useMistSession: () => seam.session,
}));
vi.mock('../../nav', () => ({
  useNav: () => ({ go: seam.go }),
}));
vi.mock('./XiaozhuLink', () => ({
  XiaozhuLink: ({ question }: { question: string }) => {
    seam.lastXiaozhuQuestion = question;
    return <span data-testid="xiaozhu-link">{question}</span>;
  },
}));

import { MailReviewPanel } from './MailReviewPanel';

let host: HTMLDivElement;
let root: Root;

function makeMessage(overrides: Partial<EmailMessage> = {}): EmailMessage {
  return {
    id: 'mail-1',
    accountId: 'acc-1',
    folder: 'inbox',
    source: 'imap',
    from: 'buyer@example.test',
    to: ['sales@example.test'],
    cc: [],
    subject: '2026 秋冬羊毛大衣报价确认',
    body: '请核对双面羊毛大衣 1,200 件及附件明细。',
    at: '2026-12-20T08:00:00Z',
    read: true,
    attachments: [{ id: 'att-1', name: 'PO-2026-明细.xlsx', size: 1200, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', omitted: false }],
    links: [],
    extracted: [],
    submissions: [],
    example: false,
    ...overrides,
  } as EmailMessage;
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  seam.mail.mockReset();
  seam.go.mockReset();
  seam.lastXiaozhuQuestion = '';
  seam.session = {
    sessionKey: 'sess-mail',
    user: { id: 'u-mail', displayName: '邮件业务员' },
    hasPermission: () => true,
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('W4-B MailReviewPanel UX, abort safety, retry, attachments & subject truncation', () => {
  it('passes AbortSignal on analyze, cancels via Cancel button, and auto-aborts on message switch or unmount', async () => {
    const signals: AbortSignal[] = [];
    seam.mail.mockImplementation((_action: unknown, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      return new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
      });
    });

    const state = createMistState({ id: () => 'id-1', now: '2026-12-20T00:00:00Z', actorName: '测试' }, 'empty');
    const msg1 = makeMessage({ id: 'mail-1' });
    const msg2 = makeMessage({ id: 'mail-2', subject: '第二封邮件' });
    const renderMsg = async (message: EmailMessage) => {
      await act(async () => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <AssistantConversationProvider scope="sess-mail:ws-mail">
                <MailReviewPanel message={message} state={state} can locked={false} exec={vi.fn()} onOpen={vi.fn()} />
              </AssistantConversationProvider>
            </ToastProvider>
          </MistRoot>,
        );
      });
    };

    await renderMsg(msg1);
    await act(async () => getByRole(host, 'button', { name: 'AI 整理' }).click());
    await act(async () => getByRole(document.body, 'button', { name: '开始整理' }).click());
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    // Click cancel button while analyzing -> aborts in-flight signal and leaves no failure notice
    const cancelBtn = getByRole(host, 'button', { name: '取消' });
    await act(async () => cancelBtn.click());
    expect(signals[0].aborted).toBe(true);
    expect(host.textContent).not.toContain('整理未完成');
    expect(queryByRole(host, 'button', { name: '取消' })).toBeNull();

    // Start analyzing again then switch to another message -> auto-aborts previous request
    await act(async () => getByRole(host, 'button', { name: 'AI 整理' }).click());
    await act(async () => getByRole(document.body, 'button', { name: '开始整理' }).click());
    expect(signals).toHaveLength(2);
    expect(signals[1].aborted).toBe(false);
    await renderMsg(msg2);
    expect(signals[1].aborted).toBe(true);

    // Start analyzing on msg2 then unmount -> auto-aborts
    await act(async () => getByRole(host, 'button', { name: 'AI 整理' }).click());
    await act(async () => getByRole(document.body, 'button', { name: '开始整理' }).click());
    expect(signals).toHaveLength(3);
    expect(signals[2].aborted).toBe(false);
    await act(async () => root.unmount());
    expect(signals[2].aborted).toBe(true);
    // Re-create root so afterEach unmount is clean
    root = createRoot(host);
  });

  it('offers FailureNotice retry, direct attachment check handoff to Xiaozhu, and truncates long subjects <= 80 chars in XiaozhuLink', async () => {
    let calls = 0;
    seam.mail.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) throw new Error('模型服务暂时繁忙');
      return { revision: 5 };
    });

    const longSubject = '长主题'.repeat(40); // 120 chars
    const msg = makeMessage({
      subject: longSubject,
      analysis: {
        id: 'an-1',
        at: '2026-12-20T08:05:00Z',
        actor: '邮件业务员',
        sourceHash: 'h1',
        category: '订单往来',
        summary: '已整理',
        fields: [],
        warnings: [],
        truncated: false,
        attachmentCount: 1,
      },
    });
    const state = createMistState({ id: () => 'id-2', now: '2026-12-20T00:00:00Z', actorName: '测试' }, 'empty');
    let latestQuestion = '';
    function Probe() {
      latestQuestion = useAssistantConversation('sess-mail:ws-mail', 'u-mail:ws-mail').question;
      return null;
    }

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <AssistantConversationProvider scope="sess-mail:ws-mail" storageScope="u-mail:ws-mail">
              <Probe />
              <MailReviewPanel message={msg} state={state} can locked={false} exec={vi.fn()} onOpen={vi.fn()} />
            </AssistantConversationProvider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    // 1) XiaozhuLink subject is truncated to <= 80 chars (79 + '…')
    const match = /「([^」]+)」/.exec(seam.lastXiaozhuQuestion);
    expect(match).toBeTruthy();
    expect(match![1].length).toBeLessThanOrEqual(80);
    expect(match![1].endsWith('…')).toBe(true);

    // 2) Direct attachment handoff button sets question with attachment name and navigates to fresh assistant drawer
    await act(async () => getByRole(host, 'button', { name: '交给小竹核对附件' }).click());
    expect(latestQuestion).toContain('PO-2026-明细.xlsx');
    expect(seam.go).toHaveBeenCalledWith('assistant', undefined, { section: 'drawer' });

    // 3) FailureNotice exposes retry button that re-invokes analyze
    await act(async () => getByRole(host, 'button', { name: '重新整理' }).click());
    await act(async () => getByRole(document.body, 'button', { name: '开始整理' }).click());
    expect(host.textContent).toContain('模型服务暂时繁忙');
    await act(async () => getByRole(host, 'button', { name: '重试' }).click());
    expect(calls).toBe(2);
    expect(host.textContent).not.toContain('模型服务暂时繁忙');
  });

  it('W4 Red Team P1-7 & P0-1: cancelAnalyze bumps generation so stale finally cannot unlock retry, and persisted=false marks ephemeral preview', async () => {
    let resolveFirst!: () => void;
    let resolveSecond!: (value: { persisted?: boolean }) => void;
    let callNum = 0;
    seam.mail = vi.fn((_action: any, opts?: { signal?: AbortSignal }) => {
      callNum += 1;
      if (callNum === 1) {
        return new Promise((resolve) => {
          resolveFirst = () => resolve({});
        });
      }
      return new Promise((resolve) => {
        resolveSecond = resolve;
      });
    });

    const msg = makeMessage({ id: 'm-race' });
    const state = createMistState({ id: () => 'id-3', now: '2026-12-20T00:00:00Z', actorName: '测试' }, 'empty');
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <AssistantConversationProvider scope="sess-mail:ws-mail" storageScope="u-mail:ws-mail">
              <MailReviewPanel message={msg} state={state} can locked={false} exec={vi.fn()} onOpen={vi.fn()} />
            </AssistantConversationProvider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    // Start #1 -> cancel -> immediately start #2 -> settle #1 late -> #2 must STILL be busy with cancel button visible
    await act(async () => getByRole(host, 'button', { name: 'AI 整理' }).click());
    await act(async () => getByRole(document.body, 'button', { name: '开始整理' }).click());
    await act(async () => getByRole(host, 'button', { name: '取消' }).click());
    await act(async () => getByRole(host, 'button', { name: 'AI 整理' }).click());
    await act(async () => getByRole(document.body, 'button', { name: '开始整理' }).click());
    await act(async () => { resolveFirst(); await Promise.resolve(); });
    expect(getByRole(host, 'button', { name: '取消' })).toBeTruthy();

    // Settle #2 with persisted=false -> ephemeral banner shown and 复核资料 disabled if analysis present
    await act(async () => { resolveSecond({ persisted: false }); await Promise.resolve(); });
    const msgWithAnalysis = makeMessage({
      id: 'm-race',
      analysis: {
        id: 'ep-1', at: '2026-12-20T08:05:00Z', actor: '业务员', sourceHash: 'h', category: '询价',
        summary: '已脱敏预览', fields: [], warnings: [], truncated: false, attachmentCount: 0,
      },
    });
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <AssistantConversationProvider scope="sess-mail:ws-mail" storageScope="u-mail:ws-mail">
              <MailReviewPanel message={msgWithAnalysis} state={state} can locked={false} exec={vi.fn()} onOpen={vi.fn()} />
            </AssistantConversationProvider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('脱敏只读预览');
    expect((getByRole(host, 'button', { name: '复核资料' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
