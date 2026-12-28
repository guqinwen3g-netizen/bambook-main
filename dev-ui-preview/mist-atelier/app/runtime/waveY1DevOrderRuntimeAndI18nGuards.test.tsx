// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, getByText } from '@testing-library/dom';
import { MistRoot, PageHeader } from '../../../../components/mist';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { ToProductDialog } from '../pages/DevVersionLinks';
import { RoundRequirementsDialog } from '../pages/DevRounds';
import type { MistRound, MistVersion } from '../../../../server/src/shared/mistWorkspace';

let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  setInterfaceLanguage('zh-CN');
});

describe('Wave Y1 FE guards (deadlock-free writeLocked, unsaved guard, preserveDescription)', () => {
  it('ToProductDialog blocks submit under writeLocked without deadlocking Cancel', async () => {
    const onClose = vi.fn();
    const version = { id: 'v1', label: 'V1A', factory: 'F1', qc: { result: 'pass' } } as unknown as MistVersion;

    await act(async () => {
      root!.render(
        <MistRoot>
          <ToProductDialog open version={version} busy={false} writeLocked failure="" onClose={onClose} onSubmit={vi.fn()} />
        </MistRoot>,
      );
    });

    const dialog = getByRole(document.body, 'dialog');
    const submitBtn = getByRole(dialog, 'button', { name: '建立产品档案' }) as HTMLButtonElement;
    const cancelBtn = getByRole(dialog, 'button', { name: '取消' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    expect(cancelBtn.disabled).toBe(false);

    await act(async () => { cancelBtn.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ToProductDialog prompts unsaved guard when dirty and closed via Cancel', async () => {
    const onClose = vi.fn();
    const version = { id: 'v1', label: 'V1A', factory: 'F1', qc: { result: 'pass' } } as unknown as MistVersion;

    await act(async () => {
      root!.render(
        <MistRoot>
          <ToProductDialog open version={version} busy={false} writeLocked={false} failure="" onClose={onClose} onSubmit={vi.fn()} />
        </MistRoot>,
      );
    });

    const dialog = getByRole(document.body, 'dialog');
    const input = dialog.querySelector('input') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'New Garment');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const cancelBtn = getByRole(dialog, 'button', { name: '取消' }) as HTMLButtonElement;
    await act(async () => { cancelBtn.click(); });

    expect(onClose).not.toHaveBeenCalled();
    expect(getByText(document.body, '继续编辑')).toBeTruthy();
  });

  it('RoundRequirementsDialog disables submit on writeLocked while keeping Cancel active and translates validation label', async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
    const onClose = vi.fn();
    const round = { id: 'r1', number: 1, requirements: 'Initial spec' } as unknown as MistRound;

    await act(async () => {
      root!.render(
        <MistRoot>
          <RoundRequirementsDialog round={round} busy={false} writeLocked failure="" onClose={onClose} onSubmit={vi.fn()} />
        </MistRoot>,
      );
    });

    const dialog = getByRole(document.body, 'dialog');
    const cancelBtn = getByRole(dialog, 'button', { name: 'Cancel' }) as HTMLButtonElement;
    expect(cancelBtn.disabled).toBe(false);
    const buttons = [...dialog.querySelectorAll('button')];
    const primaryBtn = buttons.find(b => b.getAttribute('data-variant') === 'primary') as HTMLButtonElement;
    expect(primaryBtn.disabled).toBe(true);
    expect(primaryBtn.textContent).not.toMatch(/[\u4e00-\u9fff]/);

    await act(async () => { cancelBtn.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('PageHeader preserveDescription prevents dynamic customer names matching dictionary keys from being translated in en-US', async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();

    await act(async () => {
      root!.render(
        <MistRoot>
          <PageHeader title="订单管理" description="订单" preserveDescription />
        </MistRoot>,
      );
    });

    expect(getByRole(host, 'heading', { level: 1 }).textContent).toBe('Orders');
    expect(getByText(host, '订单')).toBeTruthy();
  });
});
