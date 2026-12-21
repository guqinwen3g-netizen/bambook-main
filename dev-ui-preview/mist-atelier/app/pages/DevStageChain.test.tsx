// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { DevStageChainCard, DevStageChainEditor } from './DevStageChain';
import type { MistVersion } from '../data';
import type { DevStagePlan } from '../../../../server/src/shared/mistDevStages';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host.remove();
  act(() => setInterfaceLanguage('zh-CN'));
  localStorage.removeItem('bambook.device.locale');
});

describe('DevStageChain W5-C regression', () => {
  it('preserves factory names in en-US Select options and keeps stable row DOM keys across reorder', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');

    function Harness() {
      const [rows, setRows] = React.useState<DevStagePlan[]>([
        { factoryId: 'f1', process: '织造' },
        { factoryId: 'f2', process: '染整' },
      ]);
      return (
        <MistRoot>
          <ToastProvider>
            <DevStageChainEditor
              state={null}
              value={rows}
              options={[
                { id: 'f1', name: '保存' },
                { id: 'f2', name: '状态' },
              ]}
              onChange={setRows}
            />
          </ToastProvider>
        </MistRoot>
      );
    }

    await act(async () => root!.render(<Harness />));
    const firstSelect = host.querySelectorAll('select')[0] as HTMLSelectElement;
    const optionTexts = [...firstSelect.options].map(o => o.textContent || '');
    expect(optionTexts).toContain('保存');
    expect(optionTexts).not.toContain('Save');

    // Reordering rows keeps the DOM node identity attached to the moved row rather than bare index
    const initialRows = [...host.querySelectorAll<HTMLElement>('[data-stage]')];
    expect(initialRows).toHaveLength(2);
    const firstRowNode = initialRows[0];
    const secondRowNode = initialRows[1];
    const moveDownBtn = firstRowNode.querySelectorAll('button')[1] as HTMLButtonElement;
    await act(async () => moveDownBtn.click());
    const afterRows = [...host.querySelectorAll<HTMLElement>('[data-stage]')];
    expect(afterRows[0]).toBe(secondRowNode);
    expect(afterRows[1]).toBe(firstRowNode);
  });

  it('guards DevStageChainCard.save against double-submit and stale resolution across version switch', async () => {
    const makeVersion = (id: string): MistVersion => ({
      id,
      devId: 'dev-1',
      label: id,
      factory: '染整厂',
      sample: '—',
      confirmations: [],
      stages: [
        { factoryId: 'f1', factory: '织布厂', process: '织造' },
        { factoryId: 'f2', factory: '染整厂', process: '染整' },
      ],
      stageHandovers: [],
    } as any);

    let rejectFirst!: (err: Error) => void;
    const onHandover = vi.fn(() => new Promise<void>((_res, rej) => { rejectFirst = rej; }));
    const onHandoverClose = vi.fn();

    const renderCard = (version: MistVersion) =>
      act(async () => root!.render(
        <MistRoot>
          <ToastProvider>
            <DevStageChainCard
              version={version}
              today="2026-10-15"
              canWrite
              busy={false}
              onHandover={onHandover}
              onHandoverClose={onHandoverClose}
            />
          </ToastProvider>
        </MistRoot>,
      ));

    await renderCard(makeVersion('v1'));
    await act(async () => getByRole(host, 'button', { name: '登记 织布厂 交接' }).click());

    const setVal = (label: string, val: string) => {
      const el = host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLTextAreaElement;
      act(() => {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    setVal('交接数量', '120');
    setVal('交接依据', '送货单 DN-01');

    // Double-click Save -> only invokes onHandover once thanks to busyRef
    const saveBtn = getByRole(host, 'button', { name: '保存交接' });
    await act(async () => {
      saveBtn.click();
      saveBtn.click();
    });
    expect(onHandover).toHaveBeenCalledTimes(1);

    // Switch to v2 while v1 handover is still in flight -> v1 rejection must not pollute v2
    await renderCard(makeVersion('v2'));
    await act(async () => {
      rejectFirst(new Error('旧版本v1交接失败'));
      await Promise.resolve();
    });
    expect(host.textContent).not.toContain('旧版本v1交接失败');
  });
});
