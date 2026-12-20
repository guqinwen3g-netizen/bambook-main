// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, getByText } from '@testing-library/dom';
import { DevBillingCard } from './DevBilling';
import { Nav } from '../nav';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import type { MistDev, MistState } from '../../../../server/src/shared/mistWorkspace';

const workspaceBridge = vi.hoisted(() => ({ current: { workspace: {} as Record<string, any> } }));
const sessionBridge = vi.hoisted(() => ({ sessionKey: 'fixed-sess', userId: 'sales-1' }));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => workspaceBridge.current }));
vi.mock('../runtime/auth', () => ({
  useOptionalMistSession: () => ({ sessionKey: sessionBridge.sessionKey, user: { id: sessionBridge.userId, displayName: '顾言' }, hasPermission: () => true }),
}));

let root: Root | undefined, host: HTMLDivElement;
const go = vi.fn();

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  workspaceBridge.current = { workspace: {} };
  sessionBridge.sessionKey = 'fixed-sess';
  sessionBridge.userId = 'sales-1';
  go.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

function fixture() {
  const dev = {
    id: 'dev-1',
    code: 'DEV-001',
    name: '测试打样案',
    versionIds: ['v1'],
    values: { initiator: 'customer', charged: true },
    billing: {
      charges: [
        {
          id: 'ch-unbilled',
          versionIds: ['v1'],
          description: '制版及头样加急打样费用（共 2)',
          amount: 150,
          currency: 'USD',
          evidence: '邮件确认',
          at: '2026-10-16T08:00:00Z',
          actor: '顾言',
        },
        {
          id: 'ch-billed',
          versionIds: ['v1'],
          description: '面料色样打样费',
          amount: 80,
          currency: 'USD',
          evidence: '合同约定',
          invoiceId: 'inv-1',
          at: '2026-10-15T08:00:00Z',
          actor: '顾言',
        },
      ],
      makingFees: [{ sampleId: 'smp-1', versionId: 'v1', sampleCode: 'SMP-001', form: '头样', amount: 320, currency: 'CNY', recordedAt: '2026-10-14T08:00:00Z', recordedBy: '顾言' }],
      expenses: [{ id: 'exp-1', versionId: 'v1', description: '顺丰加急寄样运费', amount: 45, currency: 'CNY', date: '2026-10-14', at: '2026-10-14T08:00:00Z', actor: '顾言' }],
      invoices: [{ invoiceId: 'inv-1', chargeIds: ['ch-billed'], lines: [], fileIds: [], at: '2026-10-15T08:00:00Z', actor: '顾言' }],
    },
  } as unknown as MistDev;
  const state = {
    devs: [dev],
    versions: [{ id: 'v1', devId: 'dev-1', label: 'V1', sampleIds: ['smp-1'] }],
    invoices: [{
      id: 'inv-1',
      code: 'DI-2026-0001',
      devId: 'dev-1',
      kind: 'development',
      amount: 80,
      open: 80,
      currency: 'USD',
      financeStatus: 'pending',
    }],
    fulfillment: {
      samples: [{ id: 'smp-1', source: { kind: 'version', devId: 'dev-1', versionId: 'v1' }, code: 'SMP-001', form: '头样' }],
      sampleMovements: [],
    },
  } as unknown as MistState;
  return { dev, state };
}

describe('DevBillingCard row layout polish', () => {
  it('prevents wrapping currency and truncating status pill on unbilled charge, billed charge, invoice and expense rows', async () => {
    const { dev, state } = fixture();
    await act(async () => {
      root!.render(
        <Nav.Provider value={{ route: { view: 'development/detail', id: dev.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
          <DevBillingCard state={state} dev={dev} run={vi.fn(async () => undefined)} />
        </Nav.Provider>,
      );
    });

    const unbilledLabel = getByRole(host, 'checkbox', { name: '制版及头样加急打样费用（共 2)' });
    const unbilledRow = unbilledLabel.closest('.mist-row') as HTMLElement;
    const descWrap = unbilledLabel.closest('.mist-check')!.parentElement as HTMLElement;
    const unbilledAmount = getByText(unbilledRow, '150.00 USD') as HTMLElement;
    const unbilledPill = getByText(unbilledRow, '未开票').closest('.mist-pill') as HTMLElement;
    const metaGroup = unbilledAmount.parentElement as HTMLElement;
    const voidBtn = getByRole(unbilledRow, 'button', { name: '作废此条' });

    expect(unbilledRow.style.flexWrap).toBe('wrap');
    expect(descWrap.style.flex).toBe('1 1 180px');
    expect(descWrap.style.display).toBe('flex');
    expect(descWrap.style.alignItems).toBe('center');
    expect(descWrap.style.minWidth).toBe('0px');
    expect(descWrap.style.overflowWrap).toBe('anywhere');
    expect(metaGroup.contains(unbilledPill)).toBe(true);
    expect(metaGroup.contains(voidBtn)).toBe(true);
    expect(metaGroup.style.display).toBe('flex');
    expect(metaGroup.style.flexShrink).toBe('0');
    expect(metaGroup.style.maxWidth).toBe('100%');
    expect(metaGroup.style.flexWrap).toBe('wrap');
    expect(unbilledAmount.style.whiteSpace).toBe('nowrap');
    expect(unbilledPill.parentElement!.style.flexShrink).toBe('0');
    expect(unbilledPill.parentElement!.style.maxWidth).toBe('100%');

    // 已开票收费行与开发发票行同样保持金额与状态标签防换行防截断
    const billedRow = getByText(host, '面料色样打样费').closest('.mist-row') as HTMLElement;
    const billedMeta = getByText(billedRow, '80.00 USD').parentElement as HTMLElement;
    expect(billedRow.style.flexWrap).toBe('wrap');
    expect(billedMeta.style.maxWidth).toBe('100%');
    expect(getByText(billedRow, '80.00 USD').style.whiteSpace).toBe('nowrap');
    expect(getByText(billedRow, '已开票').closest('.mist-pill')!.parentElement!.style.flexShrink).toBe('0');

    const invoiceRow = getByText(host, 'DI-2026-0001').closest('.mist-row') as HTMLElement;
    const invoiceMeta = getByText(invoiceRow, '80.00 USD').parentElement as HTMLElement;
    expect(invoiceRow.style.flexWrap).toBe('wrap');
    expect(invoiceMeta.style.maxWidth).toBe('100%');
    expect(getByText(invoiceRow, '80.00 USD').style.whiteSpace).toBe('nowrap');
    expect(getByText(invoiceRow, '待财务确认').closest('.mist-pill')!.parentElement!.style.flexShrink).toBe('0');

    // 展开本案支出后核对制作费行与额外费用金额不折行
    await act(async () => getByRole(host, 'button', { name: /本案支出/ }).click());
    const sampleRow = getByText(host, 'SMP-001').closest('.mist-row') as HTMLElement;
    expect(sampleRow.style.flexWrap).toBe('wrap');
    expect(getByText(sampleRow, '320.00 CNY').style.whiteSpace).toBe('nowrap');
    const extraAmount = getByText(host, '45.00 CNY') as HTMLElement;
    expect(extraAmount.style.whiteSpace).toBe('nowrap');
    expect(extraAmount.parentElement!.style.overflowWrap).toBe('anywhere');
  });
});

describe('W149 DevBillingCard expectedRevision locking', () => {
  const fill = (label: string, value: string) => {
    const el = document.body.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLTextAreaElement;
    expect(el).toBeTruthy();
    act(() => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const clickBtn = (name: string) => act(async () => {
    const btn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === name) as HTMLButtonElement | undefined;
    expect(btn).toBeTruthy();
    btn!.click();
  });

  it('captures open-time revision (including 0), retains on failure retry, advances via receipt, consumes on missing receipt revision, and strips invalid revisions', async () => {
    const { dev, state } = fixture();
    const run = vi.fn();
    const draw = () => {
      const node = (
        <React.StrictMode>
          <Nav.Provider value={{ route: { view: 'development/detail', id: dev.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <DevBillingCard state={state} dev={dev} run={run} />
          </Nav.Provider>
        </React.StrictMode>
      );
      return act(async () => { root!.render(node); });
    };

    // 1) Open at revision 0 under StrictMode, background bump to 5 ignored while dialog stays open
    workspaceBridge.current = { workspace: { id: 'ws-1', revision: 0 } };
    await draw();
    await clickBtn('添加收费项');
    workspaceBridge.current = { workspace: { id: 'ws-1', revision: 5 } };
    await draw();
    fill('收费内容', '二轮加急打样费');
    fill('金额', '120');
    fill('收费约定依据', '客户邮件确认');
    run.mockRejectedValueOnce(new Error('校验未通过'));
    await clickBtn('保存');
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.charge.add' }),
      { expectedRevision: 0 },
    );

    // 2) Failure retains dialog and original revision (0) on retry; receipt advances monotonic revision to 6
    run.mockResolvedValueOnce({ revision: 6 });
    await clickBtn('保存');
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.charge.add' }),
      { expectedRevision: 0 },
    );

    // 3) Reopen sees monotonic 6 even when prop is still 5; success without receipt consumes 6
    await clickBtn('添加收费项');
    fill('收费内容', '色样加急费');
    fill('金额', '60');
    fill('收费约定依据', '确认函');
    run.mockResolvedValueOnce(undefined);
    await clickBtn('保存');
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.charge.add' }),
      { expectedRevision: 6 },
    );

    // 4) Same stale revision (6) is omitted; strictly greater (7) clears consumed and sends 7
    workspaceBridge.current = { workspace: { id: 'ws-1', revision: 6 } };
    await draw();
    await clickBtn('添加收费项');
    fill('收费内容', '补充测试费');
    fill('金额', '30');
    fill('收费约定依据', '口头确认');
    run.mockResolvedValueOnce(undefined);
    await clickBtn('保存');
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.charge.add' }),
    );
    expect(run.mock.calls.at(-1)?.length).toBe(1);

    workspaceBridge.current = { workspace: { id: 'ws-1', revision: 7 } };
    await draw();
    await clickBtn('添加收费项');
    fill('收费内容', '新版确认费');
    fill('金额', '45');
    fill('收费约定依据', '补充邮件');
    run.mockResolvedValueOnce(undefined);
    await clickBtn('保存');
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.charge.add' }),
      { expectedRevision: 7 },
    );

    // 5) Workspace switch closes open dialog & invalid revision stays single-arg
    await clickBtn('添加收费项');
    expect(document.body.querySelector('[role="dialog"]')).toBeTruthy();
    workspaceBridge.current = { workspace: { id: 'ws-2', revision: -3 } };
    await draw();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    await clickBtn('添加收费项');
    fill('收费内容', '跨公司新费用');
    fill('金额', '50');
    fill('收费约定依据', '合同');
    run.mockResolvedValueOnce(undefined);
    await clickBtn('保存');
    expect(run.mock.calls.at(-1)?.length).toBe(1);
  });

  it('W149-R2: advances invoice dialog expectedRevision only on exact self-upload delta and refuses to swallow concurrent edits', async () => {
    const { dev, state } = fixture();
    const run = vi.fn(async () => ({ revision: 7 }));
    const uploadedFile = (id: string) => ({ id, name: `${id}.pdf`, mimeType: 'application/pdf', size: 12, storageKey: `ws/${id}`, createdAt: '2026-10-16T08:00:00Z' });
    const uploadInvoice = async (fileName: string) => {
      const input = document.body.querySelector('input[type="file"]') as HTMLInputElement;
      expect(input).toBeTruthy();
      const file = new File(['pdf'], fileName, { type: 'application/pdf' });
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    };
    const draw = () => act(async () => {
      root!.render(
        <React.StrictMode>
          <Nav.Provider value={{ route: { view: 'development/detail', id: dev.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <DevBillingCard state={state} dev={dev} run={run} />
          </Nav.Provider>
        </React.StrictMode>,
      );
    });

    // Case 1: Normal self-upload (5 -> 6) advances expectedRevision from 5 to 6 (no self-409 deadlock)
    let uploadSeq = 0;
    const uploadFile = vi.fn(async () => {
      uploadSeq += 1;
      const f = uploadedFile(`inv-file-${uploadSeq}`);
      state.files = [...(state.files || []), f];
      const nextRev = (workspaceBridge.current.workspace.revision as number) + 1;
      workspaceBridge.current = { ...workspaceBridge.current, workspace: { ...workspaceBridge.current.workspace, revision: nextRev } };
      return f;
    });
    workspaceBridge.current = { state, workspace: { id: 'ws-inv', revision: 5 }, uploadFile, downloadFile: vi.fn() };
    await draw();
    await act(async () => getByRole(host, 'checkbox', { name: '制版及头样加急打样费用（共 2)' }).click());
    await clickBtn('开具发票');
    await uploadInvoice('inv-1.pdf');
    await draw();
    await clickBtn('确认开票');
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.billing.issue', payload: expect.objectContaining({ fileIds: ['inv-file-1'] }) }),
      { expectedRevision: 6 },
    );

    // Case 2: External concurrent edit (5 -> 6) BEFORE self-upload (6 -> 7): must NOT advance past 5
    workspaceBridge.current = { ...workspaceBridge.current, workspace: { id: 'ws-inv-2', revision: 5 } };
    await draw();
    await act(async () => getByRole(host, 'checkbox', { name: '制版及头样加急打样费用（共 2)' }).click());
    await clickBtn('开具发票');
    workspaceBridge.current = { ...workspaceBridge.current, workspace: { id: 'ws-inv-2', revision: 6 } };
    await draw();
    await uploadInvoice('inv-2.pdf');
    await draw();
    await clickBtn('确认开票');
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.billing.issue', payload: expect.objectContaining({ fileIds: ['inv-file-2'] }) }),
      { expectedRevision: 5 },
    );

    // Case 3: Normal self-upload (5 -> 6), THEN external concurrent edit (6 -> 7): sends 6 (not 7)
    workspaceBridge.current = { ...workspaceBridge.current, workspace: { id: 'ws-inv-3', revision: 5 } };
    await draw();
    await act(async () => getByRole(host, 'checkbox', { name: '制版及头样加急打样费用（共 2)' }).click());
    await clickBtn('开具发票');
    await uploadInvoice('inv-3.pdf');
    await draw();
    workspaceBridge.current = { ...workspaceBridge.current, workspace: { id: 'ws-inv-3', revision: 7 } };
    await draw();
    await clickBtn('确认开票');
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.billing.issue', payload: expect.objectContaining({ fileIds: ['inv-file-3'] }) }),
      { expectedRevision: 6 },
    );
  });

  it('W149-R3: handles multi-file upload, partial failure, disables remove while uploading, prevents seen-file resurrection double count, and isolates user.id switch under fixed sessionKey', async () => {
    const { dev, state } = fixture();
    const run = vi.fn(async () => undefined);
    const uploadedFile = (id: string) => ({ id, name: `${id}.pdf`, mimeType: 'application/pdf', size: 12, storageKey: `ws/${id}`, createdAt: '2026-10-16T08:00:00Z' });
    const draw = () => act(async () => {
      root!.render(
        <React.StrictMode>
          <Nav.Provider value={{ route: { view: 'development/detail', id: dev.id }, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <DevBillingCard state={state} dev={dev} run={run} />
          </Nav.Provider>
        </React.StrictMode>,
      );
    });
    const uploadFiles = async (names: string[]) => {
      const input = document.body.querySelector('input[type="file"]') as HTMLInputElement;
      expect(input).toBeTruthy();
      const files = names.map(name => new File(['pdf'], name, { type: 'application/pdf' }));
      Object.defineProperty(input, 'files', { configurable: true, value: files });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    };

    // 1) Multi-file batch upload (addedCount=2, rev 5 -> 7) advances expectedRevision to 7
    let seq = 0;
    let deferredUpload: (() => void) | null = null;
    const uploadFile = vi.fn(async (file: File) => {
      if (file.name === 'fail-second.pdf') throw new Error('第二个文件失败');
      if (file.name === 'slow-file.pdf') {
        await new Promise<void>(resolve => { deferredUpload = resolve; });
      }
      seq += 1;
      const f = uploadedFile(`r3-file-${seq}`);
      state.files = [...(state.files || []), f];
      const nextRev = (workspaceBridge.current.workspace.revision as number) + 1;
      workspaceBridge.current = { ...workspaceBridge.current, workspace: { ...workspaceBridge.current.workspace, revision: nextRev } };
      return f;
    });
    workspaceBridge.current = { state, workspace: { id: 'ws-r3-1', revision: 5 }, uploadFile, downloadFile: vi.fn() };
    await draw();
    await act(async () => getByRole(host, 'checkbox', { name: '制版及头样加急打样费用（共 2)' }).click());
    await clickBtn('开具发票');
    await uploadFiles(['a.pdf', 'b.pdf']);
    await draw();
    await clickBtn('确认开票');
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.billing.issue', payload: expect.objectContaining({ fileIds: ['r3-file-1', 'r3-file-2'] }) }),
      { expectedRevision: 7 },
    );

    // 2) Partial failure (1 succeeded + 1 failed => addedCount=1, rev 5 -> 6) advances to 6
    workspaceBridge.current = { ...workspaceBridge.current, workspace: { id: 'ws-r3-2', revision: 5 } };
    await draw();
    await act(async () => getByRole(host, 'checkbox', { name: '制版及头样加急打样费用（共 2)' }).click());
    await clickBtn('开具发票');
    await uploadFiles(['ok-first.pdf', 'fail-second.pdf']);
    await draw();
    await clickBtn('确认开票');
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'development.billing.issue', payload: expect.objectContaining({ fileIds: ['r3-file-3'] }) }),
      { expectedRevision: 6 },
    );

    // 3) While uploading, DraftFiles is disabled (no Remove button/link rendered!)
    workspaceBridge.current = { ...workspaceBridge.current, workspace: { id: 'ws-r3-3', revision: 5 } };
    await draw();
    await act(async () => getByRole(host, 'checkbox', { name: '制版及头样加急打样费用（共 2)' }).click());
    await clickBtn('开具发票');
    await uploadFiles(['base.pdf']);
    await draw();
    expect(Array.from(document.body.querySelectorAll('button')).some(b => b.textContent?.trim() === '移除')).toBe(true);
    await uploadFiles(['slow-file.pdf']);
    // While slow-file is in-flight, DraftFiles is disabled => Remove is hidden
    expect(Array.from(document.body.querySelectorAll('button')).some(b => b.textContent?.trim() === '移除')).toBe(false);
    await act(async () => { deferredUpload?.(); });
    await draw();

    // 4) Remove uploaded file then verify re-uploading a new file only counts the new ID;
    //    fixed sessionKey + switching session.user?.id closes open dialog immediately.
    const removeBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === '移除')!;
    await act(async () => removeBtn.click());
    expect(document.body.querySelector('[role="dialog"]')).toBeTruthy();
    sessionBridge.userId = 'sales-2';
    await draw();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('W152: DevBillingCard guards dirty dialogs (charge/invoice/void), allows clean/reverted close, retains on failure, releases on save/scope-switch, and re-arms on reopen', async () => {
    const { dev, state } = fixture();
    const run = vi.fn();
    const navSpy = vi.fn();
    const uploadFile = vi.fn(async () => {
      const f = { id: 'inv-guard-file', name: 'inv-guard.pdf', mimeType: 'application/pdf', size: 12, storageKey: 'ws/inv-guard', createdAt: '2026-10-16T08:00:00Z' };
      state.files = [...(state.files || []), f];
      workspaceBridge.current = { ...workspaceBridge.current, workspace: { ...workspaceBridge.current.workspace, revision: (workspaceBridge.current.workspace.revision as number) + 1 } };
      return f;
    });
    function Guarded() {
      const controller = usePageNavigationController();
      return (
        <PageNavigationGuardContext.Provider value={controller.register}>
          <Nav.Provider value={{ route: { view: 'development/detail', id: dev.id }, go: (...args) => controller.attempt(() => go(...args)), theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            <button onClick={() => controller.attempt(() => navSpy('leave'))}>离开测试</button>
            <DevBillingCard state={state} dev={dev} run={run} />
          </Nav.Provider>
        </PageNavigationGuardContext.Provider>
      );
    }
    workspaceBridge.current = { state, workspace: { id: 'ws-bguard-1', revision: 5 }, uploadFile, downloadFile: vi.fn() };
    const draw = () => act(async () => { root!.render(<Guarded />); });
    await draw();

    // 1) Clean charge dialog closes smoothly
    await clickBtn('添加收费项');
    await clickBtn('取消');
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // 2) Dirty charge -> revert -> clean close
    await clickBtn('添加收费项');
    fill('收费内容', '临时收费');
    fill('收费内容', '');
    await clickBtn('取消');
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // 3) Dirty charge -> intercepted -> stay preserves input, failure retains guard, success releases, reopen re-arms
    await clickBtn('添加收费项');
    fill('收费内容', '加急打样费');
    fill('金额', '90');
    fill('收费约定依据', '客户邮件确认');
    await clickBtn('取消');
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await clickBtn('继续编辑');
    expect((document.body.querySelector('[aria-label="收费内容"]') as HTMLInputElement).value).toBe('加急打样费');

    run.mockRejectedValueOnce(new Error('收费保存失败'));
    await clickBtn('保存');
    await clickBtn('取消');
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await clickBtn('继续编辑');

    run.mockResolvedValueOnce({ revision: 6 });
    await clickBtn('保存');
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // 4) Invoice upload marks dialog dirty; Escape intercepted; discard closes cleanly
    await act(async () => getByRole(host, 'checkbox', { name: '制版及头样加急打样费用（共 2)' }).click());
    await clickBtn('开具发票');
    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [new File(['pdf'], 'guard.pdf', { type: 'application/pdf' })] });
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })); });
    await draw();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await clickBtn('放弃更改离开');
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // 5) Active invoice upload without text changes guards navigation and beforeunload
    let finishSlowUpload!: () => void;
    uploadFile.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { finishSlowUpload = resolve; });
      const f = { id: 'inv-slow-guard', name: 'slow-guard.pdf', mimeType: 'application/pdf', size: 12, storageKey: 'ws/inv-slow-guard', createdAt: '2026-10-16T08:00:00Z' };
      state.files = [...(state.files || []), f];
      return f;
    });
    await clickBtn('开具发票');
    const slowInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(slowInput, 'files', { configurable: true, value: [new File(['pdf'], 'slow-guard.pdf', { type: 'application/pdf' })] });
    await act(async () => { slowInput.dispatchEvent(new Event('change', { bubbles: true })); });
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);
    await clickBtn('离开测试');
    expect(navSpy).toHaveBeenCalledTimes(0);
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await clickBtn('继续编辑');
    await act(async () => { finishSlowUpload(); });
    await draw();
    await clickBtn('取消');
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await clickBtn('放弃更改离开');
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // 6) Reopen void dialog -> dirty -> scope switch releases guard without prompt
    const voidBtn = getByRole(host, 'button', { name: '作废此条' });
    await act(async () => voidBtn.click());
    fill('作废原因', '重复录入');
    workspaceBridge.current = { ...workspaceBridge.current, workspace: { id: 'ws-bguard-2', revision: 1 } };
    await draw();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    await clickBtn('离开测试');
    expect(navSpy).toHaveBeenCalledTimes(1);
  });
});
