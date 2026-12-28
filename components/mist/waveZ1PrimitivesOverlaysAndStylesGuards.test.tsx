/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileText } from 'lucide-react';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../services/interfaceLanguage';
import { MistRoot } from './shell';
import { PageHeader } from './shell';
import { Button, Pill } from './primitives';
import { DataTable, StatCard } from './data';
import { HeroFocus, Kanban, SettingRow } from './patterns';
import { CommandPalette, Dropdown } from './overlays';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  setInterfaceLanguage('zh-CN');
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  document.body.innerHTML = '';
  setInterfaceLanguage('zh-CN');
});

describe('Wave Z1 Mist primitives, overlays, styles & manual script guards', () => {
  it('Z1-02 & Z1-11: unowned page Dropdown closes on CommandPalette focusin and never deadlocks Escape; palette options use tabIndex=-1', () => {
    const onClose = vi.fn();
    function Harness() {
      const [paletteOpen, setPaletteOpen] = React.useState(false);
      const [val, setVal] = React.useState('a');
      return (
        <MistRoot>
          <Dropdown label="筛选" value={val} onChange={setVal} options={[{ value: 'a', label: '选项一' }, { value: 'b', label: '选项二' }]} />
          <button type="button" data-testid="open-palette" onClick={() => setPaletteOpen(true)}>打开搜索</button>
          <CommandPalette
            open={paletteOpen}
            onClose={() => { onClose(); setPaletteOpen(false); }}
            items={[{ id: 'i1', group: '导航', label: '订单管理', run: () => {} }]}
          />
        </MistRoot>
      );
    }
    act(() => { root.render(<Harness />); });

    const chip = container.querySelector<HTMLButtonElement>('.mist-chip')!;
    act(() => { chip.click(); });
    expect(document.querySelector('.mist-menu')).not.toBeNull();

    const openBtn = container.querySelector<HTMLButtonElement>('[data-testid="open-palette"]')!;
    act(() => { openBtn.click(); });

    const palette = document.querySelector<HTMLElement>('.mist-palette')!;
    expect(palette).not.toBeNull();
    const input = palette.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    act(() => {
      input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    // Underlying unowned page dropdown closed cleanly when focus moved into modal
    expect(document.querySelector('.mist-menu')).toBeNull();

    // Z1-11: options keep tabIndex=-1
    const option = palette.querySelector<HTMLButtonElement>('[role="option"]')!;
    expect(option.tabIndex).toBe(-1);

    // Escape closes CommandPalette without deadlock
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Z1-03: clicking a disabled Button with title inside DataTable does not trigger onRowClick', () => {
    const onRowClick = vi.fn();
    act(() => {
      root.render(
        <MistRoot>
          <DataTable
            rows={[{ id: 'r1', name: 'Row 1' }]}
            rowKey={r => r.id}
            onRowClick={onRowClick}
            columns={[
              { key: 'name', header: '名称', render: r => r.name },
              { key: 'act', header: '操作', render: () => <Button disabled title="无权限操作">删除</Button> },
            ]}
          />
        </MistRoot>,
      );
    });
    const tipWrap = container.querySelector<HTMLElement>('.mist-tip-wrap')!;
    expect(tipWrap).not.toBeNull();
    // Z1-12: inner button receives localized tip title (not untranslated raw title)
    const innerBtn = tipWrap.querySelector<HTMLButtonElement>('button')!;
    expect(innerBtn.getAttribute('title')).toBe('无权限操作');

    act(() => {
      tipWrap.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('Z1-09, Z1-10, Z1-12 & Z1-13: Kanban/StatCard/Button/Pill/PageHeader/HeroFocus/SettingRow support i18n and preserve* flags', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    act(() => {
      root.render(
        <MistRoot>
          <PageHeader eyebrow="2026-12-28" preserveEyebrow title="SO-G-2026-001" preserveTitle description="订单管理" />
          <HeroFocus title="样品开发 A" preserveTitle description="原始说明" preserveDescription media={{ src: 'x.png', alt: '开发图' }} preserveMediaAlt />
          <SettingRow title="内部开发组" preserveTitle description="原始备注" preserveDescription control={<span>ok</span>} />
          <Pill preserveLabel>状态</Pill>
          <StatCard icon={FileText} label="订单管理" value={3} delta={{ text: '已完成', dir: 'up' }} />
          <StatCard icon={FileText} label="订单管理" value={5} onClick={() => {}} delta={{ text: 'CUSTOM-DELTA', dir: 'down' }} preserveDelta />
          <Button>保存</Button>
          <Kanban
            columns={[
              { id: 'c1', title: '待处理', color: 'var(--mist-accent)', items: [{ id: 'k1', label: 'A' }] },
              { id: 'c2', title: 'CUSTOM-COL', preserveTitle: true, color: 'var(--mist-ok)', items: [] },
            ]}
            itemKey={x => x.id}
            renderCard={x => <span>{x.label}</span>}
            onMove={() => {}}
          />
        </MistRoot>,
      );
    });

    expect(container.querySelector('.mist-eyebrow')?.textContent).toBe('2026-12-28');
    expect(container.querySelector('.mist-page-head h1')?.textContent).toBe('SO-G-2026-001');
    expect(container.querySelector('.mist-hero h2')?.textContent).toBe('样品开发 A');
    expect(container.querySelector('.mist-hero-desc')?.textContent).toBe('原始说明');
    expect(container.querySelector('.mist-hero-media')?.getAttribute('alt')).toBe('开发图');
    expect(container.querySelector('.mist-setting-row b')?.textContent).toBe('内部开发组');
    expect(container.querySelector('.mist-setting-row small')?.textContent).toBe('原始备注');
    expect(container.querySelector('.mist-pill-t')?.textContent).toBe('状态');

    // Z1-13: StatCard without onClick renders non-button Card (<article>); with onClick renders <button>
    const stats = container.querySelectorAll('.mist-stat');
    expect(stats[0].tagName).toBe('ARTICLE');
    expect(stats[1].tagName).toBe('BUTTON');
    expect(stats[0].querySelector('.mist-stat-delta')?.textContent).not.toBe('已完成');
    expect(stats[1].querySelector('.mist-stat-delta')?.textContent).toBe('CUSTOM-DELTA');

    // Z1-12: Button data-full-text uses translated en-US text
    const saveBtn = container.querySelector<HTMLButtonElement>('.mist-btn')!;
    expect(saveBtn.dataset.fullText).toBe(saveBtn.textContent?.trim());
    expect(saveBtn.dataset.fullText).not.toBe('保存');

    // Z1-09: Kanban translates non-preserved column title and keeps preserved title verbatim
    const kbCols = container.querySelectorAll<HTMLElement>('.mist-kb-col');
    expect(kbCols[0].getAttribute('aria-label')).not.toBe('待处理');
    expect(kbCols[1].getAttribute('aria-label')).toBe('CUSTOM-COL');
  });

  it('Z1-04, Z1-05, Z1-06, Z1-14 & Z1-15: CSS print/focus/sidebar visibility & manual lightbox modifier guards stay intact', () => {
    const patternsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/patterns.css'), 'utf8');
    const componentsCss = fs.readFileSync(path.resolve(__dirname, '../../styles/mist/components.css'), 'utf8');
    const wikiBuildJs = fs.readFileSync(path.resolve(__dirname, '../../scripts/wiki-build.mjs'), 'utf8');
    const manualLessonJs = fs.readFileSync(path.resolve(__dirname, '../../scripts/manual-lesson.mjs'), 'utf8');

    expect(patternsCss).toContain('.mist-nav-group[data-closed] .mist-nav-items > div { visibility: hidden; }');
    expect(patternsCss).toContain('.mist-app[data-collapsed] .mist-nav-group[data-closed] .mist-nav-items > div { visibility: visible; }');
    expect(patternsCss).toContain('--mist-on-media-2:');
    expect(patternsCss).toContain('.mist-drawer,');
    expect(patternsCss).toContain('.mist-dialog,');
    expect(componentsCss).toContain('.mist-composer:focus-within');
    expect(componentsCss).toContain('.mist-code input:focus-visible');
    expect(wikiBuildJs).toContain(':root,:root[data-theme=dark]{color-scheme:light;');
    expect(manualLessonJs).toContain('if (event.metaKey || event.ctrlKey || event.altKey) return;');
  });
});
