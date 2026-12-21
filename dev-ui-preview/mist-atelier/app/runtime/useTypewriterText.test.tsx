// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTypewriterText } from './useTypewriterText';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({
  text,
  animate,
  streaming,
  instant,
  onRender,
}: {
  text: string;
  animate: boolean;
  streaming?: boolean;
  instant?: boolean;
  onRender?: (value: { displayed: string; typing: boolean }) => void;
}) {
  const value = useTypewriterText(text, { animate, streaming, instant });
  onRender?.(value);
  return <div data-typing={value.typing ? 'true' : 'false'}>{value.displayed}</div>;
}

function hasLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function createManualRafController() {
  let nextId = 1;
  let now = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  const canceledIds: number[] = [];

  const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  const cafSpy = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id: number) => {
    canceledIds.push(id);
    callbacks.delete(id);
  });

  const step = (dtMs: number) => {
    now += dtMs;
    const pending = [...callbacks.entries()];
    callbacks.clear();
    act(() => {
      for (const [, cb] of pending) {
        cb(now);
      }
    });
  };

  const restore = () => {
    rafSpy.mockRestore();
    cafSpy.mockRestore();
  };

  return {
    get now() { return now; },
    get pendingCount() { return callbacks.size; },
    canceledIds,
    rafSpy,
    cafSpy,
    step,
    restore,
  };
}

describe('useTypewriterText', () => {
  let host: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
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
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const advanceFrames = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      act(() => { vi.advanceTimersByTime(16); });
    }
  };

  it('reveals text smoothly frame-by-frame when animate=true and instant=false, then clears typing', () => {
    const sample = '已为你核对订单进度：共 3 票待出运。';
    act(() => { root!.render(<Harness text={sample} animate streaming={false} instant={false} />); });
    const el = host.firstElementChild as HTMLElement;
    expect(el.textContent).toBe('');
    expect(el.dataset.typing).toBe('true');

    advanceFrames(1);
    expect(el.textContent!.length).toBeGreaterThan(0);
    expect(el.textContent!.length).toBeLessThan(sample.length);
    expect(el.dataset.typing).toBe('true');

    advanceFrames(15);
    expect(el.textContent).toBe(sample);
    expect(el.dataset.typing).toBe('false');
  });

  it('shows historical completed text immediately without replaying animation when animate=false', () => {
    const history = '这是一条历史已完成的回复，不应重播打字动画。';
    act(() => { root!.render(<Harness text={history} animate={false} streaming={false} instant={false} />); });
    const el = host.firstElementChild as HTMLElement;
    expect(el.textContent).toBe(history);
    expect(el.dataset.typing).toBe('false');
  });

  it('keeps typing cursor active while streaming=true even after catching up to current chunk', () => {
    act(() => { root!.render(<Harness text="第一段" animate streaming instant={false} />); });
    advanceFrames(4);
    const el = host.firstElementChild as HTMLElement;
    expect(el.textContent).toBe('第一段');
    expect(el.dataset.typing).toBe('true');

    act(() => { root!.render(<Harness text="第一段，第二段完成。" animate streaming={false} instant={false} />); });
    advanceFrames(10);
    expect(el.textContent).toBe('第一段，第二段完成。');
    expect(el.dataset.typing).toBe('false');
  });

  it('never resets progress to 0 during streaming append and does not churn rAF per chunk', () => {
    const raf = createManualRafController();
    const seenLengths: number[] = [];
    const onRender = ({ displayed }: { displayed: string; typing: boolean }) => {
      seenLengths.push(displayed.length);
    };

    const chunk1 = '你好，正在为你核对';
    const chunk2 = `${chunk1}本月出运订单清单，`;
    const chunk3 = `${chunk2}请稍候查看结果。`;

    act(() => { root!.render(<Harness text={chunk1} animate streaming instant={false} onRender={onRender} />); });
    raf.step(16);
    const afterFirstTick = host.firstElementChild!.textContent!.length;
    expect(afterFirstTick).toBeGreaterThan(0);

    // 连续在节流窗口内追加新 chunk：不能重置回 0，也不能取消正在运行的 rAF
    const cancelsBefore = raf.canceledIds.length;
    act(() => { root!.render(<Harness text={chunk2} animate streaming instant={false} onRender={onRender} />); });
    expect(host.firstElementChild!.textContent!.length).toBe(afterFirstTick);
    expect(raf.canceledIds.length).toBe(cancelsBefore);

    raf.step(8); // elapsed=8ms < 16ms，节流跳过
    expect(host.firstElementChild!.textContent!.length).toBe(afterFirstTick);

    raf.step(8); // elapsed=16ms，60fps 推进
    const afterSecondTick = host.firstElementChild!.textContent!.length;
    expect(afterSecondTick).toBeGreaterThan(afterFirstTick);

    act(() => { root!.render(<Harness text={chunk3} animate streaming={false} instant={false} onRender={onRender} />); });
    expect(host.firstElementChild!.textContent!.length).toBe(afterSecondTick);
    expect(raf.canceledIds.length).toBe(cancelsBefore);

    // 确认整个过程中长度单调不减，从未归零（仅挂载首帧为 0）
    for (let i = 1; i < seenLengths.length; i++) {
      expect(seenLengths[i]).toBeGreaterThanOrEqual(seenLengths[i - 1]);
    }
    expect(seenLengths.slice(1).every(len => len > 0)).toBe(true);

    for (let i = 0; i < 20; i++) raf.step(16);
    expect(host.firstElementChild!.textContent).toBe(chunk3);
    expect((host.firstElementChild as HTMLElement).dataset.typing).toBe('false');
    raf.restore();
  });

  it('cancels pending rAF cleanly on unmount without leaking timers', () => {
    const raf = createManualRafController();
    act(() => { root!.render(<Harness text="这是一段尚未播放完成的较长流式文本内容。" animate streaming instant={false} />); });
    expect(raf.pendingCount).toBe(1);

    act(() => {
      root!.unmount();
      root = null;
    });

    expect(raf.pendingCount).toBe(0);
    expect(raf.canceledIds.length).toBe(1);
    raf.restore();
  });

  it('handles dynamic animate toggles without replaying already visible text', () => {
    const raf = createManualRafController();
    const text = '这是一段足够长的测试文案用于验证动态切换动画开关的表现。';
    const el = () => host.firstElementChild as HTMLElement;

    act(() => { root!.render(<Harness text={text} animate streaming={false} instant={false} />); });
    raf.step(16);
    expect(el().textContent!.length).toBeGreaterThan(0);
    expect(el().textContent!.length).toBeLessThan(text.length);
    expect(raf.pendingCount).toBe(1);

    // animate: true -> false 立即显示全文并取消 rAF
    act(() => { root!.render(<Harness text={text} animate={false} streaming={false} instant={false} />); });
    expect(el().textContent).toBe(text);
    expect(el().dataset.typing).toBe('false');
    expect(raf.pendingCount).toBe(0);

    // animate: false -> true 不回退重播已展示文本；继续追加新内容时才播放增量
    act(() => { root!.render(<Harness text={text} animate streaming={false} instant={false} />); });
    expect(el().textContent).toBe(text);
    expect(el().dataset.typing).toBe('false');

    const extended = `${text}新增段落。`;
    act(() => { root!.render(<Harness text={extended} animate streaming={false} instant={false} />); });
    expect(el().textContent).toBe(text);
    expect(el().dataset.typing).toBe('true');

    for (let i = 0; i < 6; i++) raf.step(16);
    expect(el().textContent).toBe(extended);
    expect(el().dataset.typing).toBe('false');
    raf.restore();
  });

  it('never tears surrogate pairs, ZWJ emoji sequences, skin tones, or country flags', () => {
    const raf = createManualRafController();
    const sample = '进度😀🎉🚀 家庭👨‍👩‍👧‍👦 开发👩‍💻 点赞👍🏽 国旗🇨🇳🇺🇸 完成';
    const snapshots: string[] = [];

    act(() => { root!.render(<Harness text={sample} animate streaming={false} instant={false} />); });
    snapshots.push(host.firstElementChild!.textContent!);

    for (let i = 0; i < 30 && snapshots[snapshots.length - 1] !== sample; i++) {
      raf.step(16);
      snapshots.push(host.firstElementChild!.textContent!);
    }

    expect(snapshots[snapshots.length - 1]).toBe(sample);
    for (const snap of snapshots) {
      expect(hasLoneSurrogate(snap)).toBe(false);
      // 不应以孤立的 ZWJ 结尾
      expect(snap.endsWith('\u200d')).toBe(false);
    }

    // 确认组合 emoji 是整体出现而非半截撕裂
    for (const cluster of ['😀', '🎉', '🚀', '👨‍👩‍👧‍👦', '👩‍💻', '👍🏽', '🇨🇳', '🇺🇸']) {
      const idx = sample.indexOf(cluster);
      expect(idx).toBeGreaterThanOrEqual(0);
      for (const snap of snapshots) {
        if (snap.length > idx && snap.length < idx + cluster.length) {
          throw new Error(`Cluster ${cluster} was torn in snapshot: ${JSON.stringify(snap)}`);
        }
      }
    }

    // 极端连续 ZWJ 文本也不应卡死
    const pathological = `a${'\u200d'.repeat(200)}b`;
    act(() => { root!.render(<Harness text={pathological} animate streaming={false} instant={false} />); });
    for (let i = 0; i < 20; i++) raf.step(32);
    expect(host.firstElementChild!.textContent).toBe(pathological);
    raf.restore();
  });

  it('keeps reveal speed consistent between 60Hz and 120Hz and throttles commits to >=16ms (60fps)', () => {
    const sample = '这是一段用于对比 60Hz 与 120Hz 刷新率下打字机推进速度与节流频次的足够长文本，重复多次以便观察完整窗口。'.repeat(12);

    const measure = (frameMs: number, totalMs: number) => {
      const raf = createManualRafController();
      const snapshots: string[] = [];
      const hostEl = document.createElement('div');
      document.body.appendChild(hostEl);
      const localRoot = createRoot(hostEl);

      act(() => {
        localRoot.render(
          <Harness
            text={sample}
            animate
            streaming={false}
            instant={false}
            onRender={({ displayed }) => snapshots.push(displayed)}
          />,
        );
      });

      const frames = Math.floor(totalMs / frameMs);
      for (let i = 0; i < frames; i++) {
        raf.step(frameMs);
      }
      const resultLen = hostEl.firstElementChild!.textContent!.length;
      // 去掉首次挂载和可能的 React 无变化重复，统计实际内容变更次数
      const commits = snapshots.filter((v, idx) => idx > 0 && v !== snapshots[idx - 1]).length;

      act(() => localRoot.unmount());
      hostEl.remove();
      raf.restore();
      return { resultLen, commits };
    };

    const hz60 = measure(16, 480);
    const hz120 = measure(8, 480);

    // >=16ms (60fps) 节流：480ms 内提交次数最多约 30 次（120Hz 下绝不是 60 次）
    expect(hz60.commits).toBeLessThanOrEqual(30);
    expect(hz120.commits).toBeLessThanOrEqual(30);
    // 120Hz 与 60Hz 推进字数几乎一致（差异远小于 15%，绝不是翻倍）
    expect(Math.abs(hz120.resultLen - hz60.resultLen)).toBeLessThanOrEqual(Math.ceil(hz60.resultLen * 0.15));
  });

  it('caps dt after a background tab pause so long text does not jump to completion in one frame', () => {
    const raf = createManualRafController();
    const longText = '测试切回后台标签页后的 dt 上限保护。'.repeat(20);

    act(() => { root!.render(<Harness text={longText} animate streaming={false} instant={false} />); });
    raf.step(16);
    const first = host.firstElementChild!.textContent!.length;
    expect(first).toBeGreaterThan(0);

    // 模拟后台停留 10 秒后切回
    raf.step(10_000);
    const afterResume = host.firstElementChild!.textContent!.length;
    expect(afterResume).toBeGreaterThan(first);
    expect(afterResume).toBeLessThan(longText.length);
    raf.restore();
  });

  it('converges quickly on 2500+ char text without stalling or blocking', () => {
    const raf = createManualRafController();
    const large = `${'业务汇报：已完成面料采购、打样确认、大货排产与质检核对，准备出运。'.repeat(80)}完结`;
    expect(large.length).toBeGreaterThan(2500);

    act(() => { root!.render(<Harness text={large} animate streaming={false} instant={false} />); });
    let ticks = 0;
    while (host.firstElementChild!.textContent !== large && ticks < 150) {
      raf.step(16);
      ticks++;
    }

    expect(host.firstElementChild!.textContent).toBe(large);
    expect((host.firstElementChild as HTMLElement).dataset.typing).toBe('false');
    // 150 * 16ms = 2.4s 内收敛
    expect(ticks).toBeLessThanOrEqual(150);
    raf.restore();
  });

  it('safely shrinks displayed text and avoids flashing new suffix or old prefix on unkeyed message switch', () => {
    const raf = createManualRafController();
    const el = () => host.firstElementChild as HTMLElement;

    // 先播放完整消息
    const original = '订单状态：待发货方案A';
    act(() => { root!.render(<Harness text={original} animate streaming={false} instant={false} />); });
    for (let i = 0; i < 12; i++) raf.step(16);
    expect(el().textContent).toBe(original);

    // 同实例变短：立即安全回退
    act(() => { root!.render(<Harness text="订单状态：" animate streaming={false} instant={false} />); });
    expect(el().textContent).toBe('订单状态：');
    expect(el().dataset.typing).toBe('false');

    // 同开头不同内容：在切换首帧收窄到共同前缀，不闪现新尾缀后回退
    const msgA = '订单状态：待发货方案A';
    act(() => { root!.render(<Harness text={msgA} animate streaming={false} instant={false} />); });
    for (let i = 0; i < 12; i++) raf.step(16);
    expect(el().textContent).toBe(msgA);

    const rendersAfterSwitch: string[] = [];
    const msgB = '订单状态：待发货方案B';
    act(() => {
      root!.render(
        <Harness
          text={msgB}
          animate
          streaming={false}
          instant={false}
          onRender={({ displayed }) => rendersAfterSwitch.push(displayed)}
        />,
      );
    });
    expect(rendersAfterSwitch[0]).toBe('订单状态：待发货方案');
    expect(el().textContent).toBe('订单状态：待发货方案');
    raf.step(16);
    expect(el().textContent).toBe(msgB);

    // 完全不同开头且包含高/低代理项共享高代理项的 emoji（😀 vs 😂）
    act(() => { root!.render(<Harness text="😀旧消息" animate streaming={false} instant={false} />); });
    for (let i = 0; i < 8; i++) raf.step(16);
    expect(el().textContent).toBe('😀旧消息');

    act(() => { root!.render(<Harness text="😂新消息" animate streaming={false} instant={false} />); });
    expect(el().textContent).toBe('');
    expect(hasLoneSurrogate(el().textContent!)).toBe(false);
    raf.step(16);
    expect(hasLoneSurrogate(el().textContent!)).toBe(false);
    raf.restore();
  });

  it('W2-B: stays clean under React.StrictMode and catches up snappily at 60fps', () => {
    const raf = createManualRafController();
    const text = '正在为你核对订单明细与出运计划，共 3 条待确认事项。';
    const el = () => host.firstElementChild as HTMLElement;

    act(() => {
      root!.render(
        <React.StrictMode>
          <Harness text={text} animate streaming={false} instant={false} />
        </React.StrictMode>,
      );
    });

    // 首帧 16ms 立即起播（backlog=26 -> >=420 cps，至少推进 6 个字符）
    raf.step(16);
    expect(el().textContent!.length).toBeGreaterThanOrEqual(4);
    expect(el().textContent!.length).toBeLessThan(text.length);

    // 10 帧（160ms）内快速流畅收敛完成
    for (let i = 0; i < 10 && el().textContent !== text; i++) raf.step(16);
    expect(el().textContent).toBe(text);
    expect(el().dataset.typing).toBe('false');
    expect(raf.pendingCount).toBe(0);
    raf.restore();
  });

  it('W3-A P1-2: adapts MIN_TICK_MS from 16ms (<=800 chars) to 33ms (>800 chars) to halve heavy Markdown re-renders', () => {
    const raf = createManualRafController();
    const shortText = '短文本六十帧顺滑输出测试。'.repeat(20); // 260 chars <= 800
    const longText = '长回复自适应降帧三十帧防掉帧测试。'.repeat(60); // 1020 chars > 800
    expect(shortText.length).toBeLessThanOrEqual(800);
    expect(longText.length).toBeGreaterThan(800);

    // 1) Short text commits on 16ms interval
    act(() => { root!.render(<Harness text={shortText} animate streaming={false} instant={false} />); });
    raf.step(16);
    const shortAfter1 = host.firstElementChild!.textContent!.length;
    expect(shortAfter1).toBeGreaterThan(0);
    raf.step(16);
    expect(host.firstElementChild!.textContent!.length).toBeGreaterThan(shortAfter1);

    // 2) Long text (> 800 chars) skips 16ms & 32ms ticks and commits at >= 33ms
    const longHost = document.createElement('div');
    document.body.appendChild(longHost);
    const longRoot = createRoot(longHost);
    act(() => { longRoot.render(<Harness text={longText} animate streaming={false} instant={false} />); });
    raf.step(16);
    const longAfter1 = longHost.firstElementChild!.textContent!.length;
    expect(longAfter1).toBeGreaterThan(0);
    raf.step(16); // elapsed = 16ms < 33ms -> skipped
    expect(longHost.firstElementChild!.textContent!.length).toBe(longAfter1);
    raf.step(16); // elapsed = 32ms < 33ms -> skipped
    expect(longHost.firstElementChild!.textContent!.length).toBe(longAfter1);
    raf.step(1); // elapsed = 33ms -> commits!
    expect(longHost.firstElementChild!.textContent!.length).toBeGreaterThan(longAfter1);

    act(() => longRoot.unmount());
    longHost.remove();
    raf.restore();
  });
});
