// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { mistWorkQueue } from '../runtime/workQueue';
import { useFilePreview } from '../runtime/files';
import { Nav } from '../nav';
import { DevTaskEndDialog } from './DevTaskLifecycle';

const seam = vi.hoisted(() => ({
  workspace: {
    id: 'ws-ac1',
    revision: 5,
    developmentTaskClosePlans: {} as Record<string, any>,
  } as any,
  state: null as MistState | null,
  loading: false,
  saving: false,
  pending: null as any,
  error: '',
  run: vi.fn(async () => ({ result: { id: 'ok' } })),
  recover: vi.fn(async () => ({ result: { id: 'ok' } })),
  refresh: vi.fn(async () => {}),
  dismissError: vi.fn(),
  readFile: vi.fn(async () => new Blob(['hi'])),
  downloadFile: vi.fn(async () => {}),
  session: {
    sessionKey: 'sess-1',
    user: { id: 'u-1', displayName: 'Tester', companyId: 'co-1' },
    hasPermission: vi.fn(() => true),
    canAccessView: vi.fn(() => true),
  },
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => seam,
  useOptionalMistWorkspace: () => seam,
}));

vi.mock('../runtime/auth', () => ({
  useMistSession: () => seam.session,
  useOptionalMistSession: () => seam.session,
}));

let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  seam.workspace = { id: 'ws-ac1', revision: 5, developmentTaskClosePlans: {} };
  seam.state = createMistState({ id: () => '', now: '2026-12-28T04:00:00Z', actorName: '测试' }, 'empty');
  seam.loading = false;
  seam.saving = false;
  seam.pending = null;
  seam.error = '';
  seam.run.mockReset().mockResolvedValue({ result: { id: 'ok' } });
  seam.session.sessionKey = 'sess-1';
  seam.session.hasPermission.mockReturnValue(true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('Wave AC1 Frontend Shell Resilience, FilePreview Scope Isolation & DevTaskLifecycle Lock Guards', () => {
  it('AC1-01 P0: mistWorkQueue does not crash the workspace shell on malformed receipt.remaining or NaN advance balance', () => {
    const state = seam.state!;
    state.receipts.push(
      { id: 'r-bad', code: 'RC-BAD', payer: 'BadPayer', currency: 'USD', amount: 100, remaining: 12.3456, state: 'unmatched', date: '2026-12-28' } as any,
      { id: 'r-nan', code: 'RC-NAN', payer: 'NanPayer', currency: 'USD', amount: 100, remaining: Number.NaN, state: 'unmatched', date: '2026-12-28' } as any,
      { id: 'r-ok', code: 'RC-OK', payer: 'GoodPayer', currency: 'USD', amount: 200, remaining: 200, state: 'unmatched', date: '2026-12-28' } as any,
    );

    const items = mistWorkQueue(state, {
      canRead: () => true,
      can: () => true,
      me: 'u-1',
      today: '2026-12-28',
      now: '2026-12-28T04:00:00Z',
    });

    expect(items.some(item => item.id === 'receipt:r-ok')).toBe(true);
    expect(items.some(item => item.id === 'receipt:r-bad')).toBe(false);
    expect(items.some(item => item.id === 'receipt:r-nan')).toBe(false);
  });

  it('AC1-07 P1: useFilePreview closes open preview immediately when workspace.id or sessionKey changes on the same route', () => {
    const sampleFile: any = { id: 'f-secret', name: 'companyA-contract.pdf', mime: 'application/pdf', size: 1024 };
    function Harness() {
      const preview = useFilePreview();
      return (
        <div>
          <button type="button" onClick={() => preview.open(sampleFile)}>OpenPreview</button>
          {preview.node ? <div data-testid="preview-open">OPEN</div> : <div data-testid="preview-closed">CLOSED</div>}
        </div>
      );
    }
    const navCtx: any = {
      route: { view: 'orders/detail', id: 'ord-1' },
      go: vi.fn(),
      back: vi.fn(),
    };
    const renderApp = () => act(() => root!.render(
      <MistRoot><ToastProvider><Nav.Provider value={navCtx}><Harness /></Nav.Provider></ToastProvider></MistRoot>,
    ));

    renderApp();
    act(() => { fireEvent.click(getByRole(host, 'button', { name: 'OpenPreview' })); });
    expect(host.querySelector('[data-testid="preview-open"]')).not.toBeNull();

    // Switch company workspace on same route -> preview MUST close
    seam.workspace = { ...seam.workspace, id: 'ws-company-b' };
    renderApp();
    expect(host.querySelector('[data-testid="preview-open"]')).toBeNull();

    // Reopen, then switch sessionKey (same workspace, relogin) -> preview MUST close
    act(() => { fireEvent.click(getByRole(host, 'button', { name: 'OpenPreview' })); });
    expect(host.querySelector('[data-testid="preview-open"]')).not.toBeNull();
    seam.session = { ...seam.session, sessionKey: 'sess-2' };
    renderApp();
    expect(host.querySelector('[data-testid="preview-open"]')).toBeNull();
  });

  it('AC1-06 P1: DevTaskEndDialog resets lock token on target switch so slow prior request cannot deadlock or unlock new submit', async () => {
    let resolveFirst!: (v: any) => void;
    seam.run.mockImplementationOnce(() => new Promise(res => { resolveFirst = res; }));
    const onClose = vi.fn();
    const state = seam.state!;
    const devA: any = { id: 'dev-a', code: 'DEV-A', name: 'Coat A', versionIds: ['v-a'] };
    const devB: any = { id: 'dev-b', code: 'DEV-B', name: 'Coat B', versionIds: ['v-b'] };
    const verA: any = { id: 'v-a', devId: 'dev-a', label: 'V1', factory: 'F1' };
    const verB: any = { id: 'v-b', devId: 'dev-b', label: 'V1', factory: 'F2' };
    state.devs.push(devA, devB);
    state.versions.push(verA, verB);
    seam.workspace.developmentTaskClosePlans = {
      'dev-a': { tasks: [{ versionId: 'v-a', label: 'V1', factory: 'F1', canComplete: true, qcCount: 0, originalLoanCount: 0 }], followups: { qcCount: 0, originalLoanCount: 0, financialPending: false } },
      'dev-b': { tasks: [{ versionId: 'v-b', label: 'V1', factory: 'F2', canComplete: true, qcCount: 0, originalLoanCount: 0 }], followups: { qcCount: 0, originalLoanCount: 0, financialPending: false } },
    };

    const renderDlg = (dev: any, version: any) => act(() => root!.render(
      <MistRoot><ToastProvider><Nav.Provider value={{ route: { view: 'development/detail', id: dev.id }, go: vi.fn(), back: vi.fn() } as any}><DevTaskEndDialog open mode="task" state={state} dev={dev} version={version} onClose={onClose} /></Nav.Provider></ToastProvider></MistRoot>,
    ));

    renderDlg(devA, verA);
    const selectA = document.body.querySelector('select[aria-label="结束方式"]') as HTMLSelectElement;
    const areaA = document.body.querySelector('textarea[aria-label="处理原因"]') as HTMLTextAreaElement;
    act(() => {
      fireEvent.change(selectA, { target: { value: 'terminated' } });
      fireEvent.change(areaA, { target: { value: '终止A' } });
    });
    act(() => { fireEvent.click(getByRole(document.body, 'button', { name: '确认结束任务' })); });
    expect(seam.run).toHaveBeenCalledTimes(1);

    // Switch dialog to devB while devA request is still in-flight -> 返回 must NOT be deadlocked by devA's lock!
    renderDlg(devB, verB);
    act(() => { fireEvent.click(getByRole(document.body, 'button', { name: '返回' })); });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Resolve stale devA request cleanly without throwing or triggering extra close
    await act(async () => { resolveFirst({ result: { id: 'dev-a' } }); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
