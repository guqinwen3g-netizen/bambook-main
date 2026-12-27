// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, PasswordInput, Field, AiGuideOverlay } from '../../../../components/mist';
import { scanVisibleGuideTargets } from './aiGuide';
import { isSensitiveElement, setReactControlValue, UiAgentExecutor } from './uiAgentExecutor';
import { businessInputInstant } from './businessClock';

let host: HTMLDivElement;
let root: Root | null = null;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host.remove();
});

describe('Wave M1 frontend AI, password security, overlay & clock regression guards', () => {
  it('[M1 P0-1] marks PasswordInput reveal button ignored by UI-Agent, blocks filling even when revealed as text, and never leaks Chinese secret field values', async () => {
    await act(async () => {
      root!.render(
        <MistRoot>
          <div className="mist-canvas">
            <Field label="登录密码">
              <PasswordInput value="SuperSecret#123" onChange={() => {}} />
            </Field>
            <Field label="接口密钥">
              <input type="text" value="sk-live-secret-value" onChange={() => {}} />
            </Field>
          </div>
        </MistRoot>,
      );
    });

    const revealBtn = host.querySelector<HTMLButtonElement>('button.mist-input-reveal')!;
    const pwdInput = host.querySelector<HTMLInputElement>('input[data-password-input="true"]')!;
    expect(revealBtn.getAttribute('data-ai-guide-ignore')).toBe('true');
    expect(isSensitiveElement(revealBtn)).toBe(true);

    // Toggle reveal to type="text" — UI-Agent must STILL block filling it and never leak its value
    await act(async () => { revealBtn.click(); });
    expect(pwdInput.type).toBe('text');
    expect(setReactControlValue(pwdInput, 'hacked')).toBe(false);

    const secretInput = host.querySelectorAll<HTMLInputElement>('input')[1]!;
    expect(setReactControlValue(secretInput, 'hacked')).toBe(false);

    const targets = scanVisibleGuideTargets();
    expect(JSON.stringify(targets)).not.toContain('SuperSecret#123');
    expect(JSON.stringify(targets)).not.toContain('sk-live-secret-value');
    expect(targets.some(t => t.label === '显示密码' || t.label === '隐藏密码')).toBe(false);
  });

  it('[M1 P1-2] AiGuideOverlay waiting_confirm does not prematurely fire on click of downgraded select/input, only on change or explicit confirm_gate button', async () => {
    vi.useFakeTimers();
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 20, top: 100, width: 140, height: 36, right: 160, bottom: 136, x: 20, y: 100, toJSON: () => ({}),
    });
    try {
      const onConfirmGateComplete = vi.fn();
      await act(async () => {
        root!.render(
          <MistRoot>
            <div className="mist-canvas">
              <select data-ai-guide="test.select" aria-label="类别" defaultValue="a">
                <option value="a">A</option>
                <option value="b">B</option>
              </select>
            </div>
            <AiGuideOverlay
              steps={[{ target: 'test.select', title: '选择类别', tip: '未找到匹配选项，请手动选择', action: 'highlight' }]}
              activeIndex={0}
              agentMode
              agentStatus="waiting_confirm"
              onClose={() => {}}
              onConfirmGateComplete={onConfirmGateComplete}
            />
          </MistRoot>,
        );
      });

      const selectEl = host.querySelector<HTMLSelectElement>('select[data-ai-guide="test.select"]')!;

      // User clicks <select> to open dropdown — must NOT advance gate
      await act(async () => {
        selectEl.click();
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(onConfirmGateComplete).not.toHaveBeenCalled();

      // Once user actually chooses an option (change event), gate advances cleanly
      await act(async () => {
        selectEl.value = 'b';
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(onConfirmGateComplete).toHaveBeenCalledTimes(1);
    } finally {
      rectSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('[M1 P1-6] UiAgentExecutor degrades disabled inner checkbox cleanly and suppresses continueAfterMount on unmatched select', async () => {
    const label = document.createElement('label');
    label.className = 'mist-check';
    label.setAttribute('data-ai-guide', 'opt.agree');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.disabled = true;
    cb.title = '需主管审批后勾选';
    label.appendChild(cb);
    const select = document.createElement('select');
    select.setAttribute('data-ai-guide', 'opt.country');
    const opt = document.createElement('option');
    opt.value = 'CN';
    opt.textContent = '中国';
    select.appendChild(opt);
    host.appendChild(label);
    host.appendChild(select);
    for (const el of [label, cb, select]) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left: 10, top: 10, width: 100, height: 32, right: 110, bottom: 42, x: 10, y: 10, toJSON: () => ({}),
      });
    }

    const states: any[] = [];
    const exec = new UiAgentExecutor({
      stepDelayMs: 0,
      onStateChange: s => states.push(s),
    });
    const run1 = exec.start([{ target: 'opt.agree', title: '勾选', tip: '勾选', action: 'fill', value: 'true', continueAfterMount: true }]);
    await new Promise(r => setTimeout(r, 30));
    expect(states.some(s => s.status === 'waiting_confirm' && String(s.statusText).includes('需主管审批后勾选'))).toBe(true);
    expect(states.some(s => s.status === 'error')).toBe(false);
    exec.advanceFromConfirmGate();
    await run1;
    expect(states.at(-1)?.shouldContinueAfterMount).toBe(false);

    states.length = 0;
    const run2 = exec.start([{ target: 'opt.country', title: '国家', tip: '选国家', action: 'select', value: '不存在的国家', continueAfterMount: true }]);
    await new Promise(r => setTimeout(r, 30));
    expect(states.some(s => s.status === 'waiting_confirm')).toBe(true);
    exec.advanceFromConfirmGate();
    await run2;
    expect(states.at(-1)?.shouldContinueAfterMount).toBe(false);
  });

  it('[M1 P1-10] businessInputInstant parses seconds in Asia/Shanghai (+08:00) and throws clear Error on blank/invalid input', () => {
    expect(businessInputInstant('2026-10-20T08:30')).toBe('2026-10-20T00:30:00.000Z');
    expect(businessInputInstant('2026-10-20T08:30:45')).toBe('2026-10-20T00:30:45.000Z');
    expect(businessInputInstant('2026-10-20T08:30:45.250')).toBe('2026-10-20T00:30:45.250Z');
    expect(() => businessInputInstant('')).toThrow('日期时间不能为空');
    expect(() => businessInputInstant('not-a-date')).toThrow('日期时间格式无效');
  });
});
