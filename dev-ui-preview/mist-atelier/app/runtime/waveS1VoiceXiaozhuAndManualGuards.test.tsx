import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { manualNavigationRuntime } from '../../../../scripts/manual-navigation.mjs';
import { lessonRuntime, renderLesson, loadCapture } from '../../../../scripts/manual-lesson.mjs';

describe('Wave S1 语音采集/状态机与离线手册运行时防护', () => {
  it('S1-5: voiceCapture.worklet.js 支持 stop 消息安全停机并防无效采样率死循环', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'public/voiceCapture.worklet.js'), 'utf8');
    let ProcessorCtor: any;
    const fn = new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', src);
    class FakeAudioWorkletProcessor {
      port = { onmessage: null as ((ev: any) => void) | null, postMessage: vi.fn() };
    }
    fn(FakeAudioWorkletProcessor, (_name: string, ctor: any) => { ProcessorCtor = ctor; }, 0);
    const proc = new ProcessorCtor();
    // sampleRate = 0 => step = 0，应立即返回 true 而不陷入 while 死循环
    expect(proc.process([[new Float32Array(128)]])).toBe(true);
    // 收到 stop 消息后应返回 false 终止 worklet 处理
    proc.port.onmessage?.({ data: 'stop' });
    expect(proc.process([[new Float32Array(128)]])).toBe(false);
  });

  it('S1-9: manual-navigation.mjs 搜索态点击当前同 Hash 导航项可退出搜索并清高亮，且 IME Enter 不误触发搜索', () => {
    vi.useFakeTimers();
    const dom = new JSDOM(
      '<input id="q"><details class="mobile-nav" open><a class="nav-item" href="#role-sales" data-target="role-sales">业务员</a></details>'
      + '<main id="content"><section id="start" class="chapter">首页</section>'
      + '<section id="role-sales" class="chapter">业务员 核对结算</section>'
      + '<section id="role-finance" class="chapter">财务 核对结算</section></main>',
      { runScripts: 'outside-only', url: 'https://manual.example/#role-sales' },
    );
    try {
      dom.window.scrollTo = vi.fn();
      dom.window.eval(manualNavigationRuntime);
      const doc = dom.window.document;
      const query = doc.getElementById('q') as HTMLInputElement;
      // IME 组词期 Enter 不提前触发全量搜索
      query.value = '核对结算';
      const imeEv = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
      Object.defineProperty(imeEv, 'isComposing', { value: true });
      query.dispatchEvent(imeEv);
      expect(doc.querySelectorAll('mark.manual-search-hit').length).toBe(0);

      // 正式触发搜索并展开双章节与高亮
      query.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect((doc.getElementById('role-finance') as HTMLElement).hidden).toBe(false);
      expect(doc.querySelectorAll('mark.manual-search-hit').length).toBeGreaterThan(0);

      // 点击指向当前同 hash (#role-sales) 的导航链接：退出搜索态并清空高亮
      (doc.querySelector('.mobile-nav .nav-item') as HTMLAnchorElement).click();
      expect(query.value).toBe('');
      expect((doc.getElementById('role-finance') as HTMLElement).hidden).toBe(true);
      expect(doc.querySelectorAll('mark.manual-search-hit').length).toBe(0);
    } finally {
      dom.window.close();
      vi.useRealTimers();
    }
  });

  it('S1-10 & S1-11: manual-lesson.mjs 暂停期零空转定时器，且全屏灯箱首尾步禁用按钮后正向 Tab 焦点仍锁定灯箱内', async () => {
    vi.useFakeTimers();
    const wikiDir = path.resolve(process.cwd(), 'wiki');
    const lessonsDir = path.join(wikiDir, 'lessons');
    const settlement = fs.readdirSync(lessonsDir)
      .filter(f => f.endsWith('.json'))
      .map(f => JSON.parse(fs.readFileSync(path.join(lessonsDir, f), 'utf8')))
      .find(l => l.id === 'tutorial-settlement');
    const html = renderLesson(settlement, loadCapture(wikiDir, settlement));
    const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
    Object.defineProperties(dom.window.HTMLImageElement.prototype, {
      complete: { configurable: true, get: () => true },
      naturalWidth: { configurable: true, get: () => 2880 },
    });
    try {
      dom.window.eval(lessonRuntime);
      const doc = dom.window.document;
      const play = doc.querySelector('[data-play]') as HTMLButtonElement;
      play.click();
      await vi.advanceTimersByTimeAsync(400);
      // 暂停后最多让当前在途分片收尾，此后暂停期保持零空转定时器
      play.click();
      expect(play.textContent).toBe('▶ 继续');
      await vi.advanceTimersByTimeAsync(60);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(2000);
      expect(vi.getTimerCount()).toBe(0);

      // 恢复后可继续推进
      play.click();
      expect(play.textContent).toBe('❚❚ 暂停');
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      // 打开灯箱并切到末页（nextBtn 禁用），若此时焦点跌落 body，正向 Tab 仍应回到灯箱首个可聚焦元素
      const zoom = doc.querySelector('[data-lightbox-open]') as HTMLButtonElement;
      zoom.click();
      const lightbox = doc.querySelector('.lesson-lightbox') as HTMLElement;
      expect(lightbox.hidden).toBe(false);
      const nextBtn = lightbox.querySelector('[data-lightbox-next]') as HTMLButtonElement;
      while (!nextBtn.disabled) {
        nextBtn.focus();
        nextBtn.click();
      }
      expect(lightbox.contains(doc.activeElement)).toBe(true);
      // 模拟浏览器将焦点移回 body 后按正向 Tab
      (doc.body as HTMLElement).focus();
      doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      expect(lightbox.contains(doc.activeElement)).toBe(true);
    } finally {
      dom.window.close();
      vi.useRealTimers();
    }
  });
});
