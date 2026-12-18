// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LayoutGrid } from 'lucide-react';
import { MistAppShell, MistSidebarPresentation, MistTopbar } from './shell';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../services/interfaceLanguage';

it('opens the mobile navigation from the topbar, closes it after navigating, and offers a back button on sub pages', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host), navigate = vi.fn(), back = vi.fn();
  try {
    act(() => root.render(<MistAppShell
      sidebar={<MistSidebarPresentation sections={[{ id: 'g', label: '我的事务', items: [{ id: 'cockpit', label: '我的工作', icon: LayoutGrid, count: 2 }] }]} activeId="cockpit" onNavigate={navigate} collapsed={false} onToggleCollapsed={() => {}} account={{ name: '顾言' }} />}
      topbar={() => <MistTopbar crumbs={[{ label: '订单履约' }, { label: '开发与寻样' }, { label: 'DEV-1' }]} onBack={back} backLabel="返回开发与寻样" />}>
      <p>内容</p>
    </MistAppShell>));
    const side = host.querySelector('.mist-side') as HTMLElement;
    expect(side.dataset.menuOpen).toBeUndefined();
    act(() => (host.querySelector('[aria-label="打开菜单"]') as HTMLButtonElement).click());
    expect(side.dataset.menuOpen).toBe('true');
    expect(host.querySelector('[aria-label="打开菜单"]')!.getAttribute('aria-expanded')).toBe('true');
    act(() => (host.querySelector('.mist-nav-item') as HTMLButtonElement).click());
    expect(navigate).toHaveBeenCalledWith('cockpit');
    expect(side.dataset.menuOpen).toBeUndefined();
    act(() => (host.querySelector('[aria-label="打开菜单"]') as HTMLButtonElement).click());
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(side.dataset.menuOpen).toBeUndefined();
    act(() => (host.querySelector('[aria-label="返回开发与寻样"]') as HTMLButtonElement).click());
    expect(back).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.mist-topbar')!.getAttribute('data-has-back')).toBe('true');
  } finally { act(() => root.unmount()); host.remove(); }
});

it('uses the brand mark as the mobile menu trigger and opens the menu with a left-edge swipe', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const mm = window.matchMedia; window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as any;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const touch = (type: 'touchstart' | 'touchend', x: number, y = 200) => {
    const e = new Event(type, { bubbles: true }) as any; const t = [{ clientX: x, clientY: y }];
    e.touches = type === 'touchstart' ? t : []; e.changedTouches = t; host.querySelector('.mist-app')!.dispatchEvent(e);
  };
  try {
    act(() => root.render(<MistAppShell
      sidebar={<MistSidebarPresentation sections={[{ id: 'g', label: '我的事务', items: [{ id: 'cockpit', label: '我的工作', icon: LayoutGrid }] }]} activeId="cockpit" onNavigate={() => {}} collapsed={false} onToggleCollapsed={() => {}} account={{ name: '顾言' }} />}
      topbar={() => <MistTopbar crumbs={[{ label: '我的工作' }]} />}><p>内容</p></MistAppShell>));
    const side = host.querySelector('.mist-side') as HTMLElement;
    expect(host.querySelector('[aria-label="打开菜单"] .mist-top-menu-mark')).toBeNull();
    expect(host.querySelector('[aria-label="打开菜单"] .mist-icon')).not.toBeNull();
    act(() => { touch('touchstart', 120); touch('touchend', 260); });
    expect(side.dataset.menuOpen).toBeUndefined();
    act(() => { touch('touchstart', 8); touch('touchend', 120); });
    expect(side.dataset.menuOpen).toBe('true');
    act(() => { touch('touchstart', 260); touch('touchend', 100); });
    expect(side.dataset.menuOpen).toBeUndefined();
  } finally { act(() => root.unmount()); host.remove(); window.matchMedia = mm; }
});

it('opens the organization menu in collapsed navigation and handles keyboard focus', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  function Example() {
    const [open, setOpen] = React.useState(false);
    return <MistSidebarPresentation sections={[]} activeId="account" onNavigate={() => {}} collapsed onToggleCollapsed={() => {}} account={{name:'Test'}} workspace={{symbol:'T',name:'Team',caption:'当前小组',expanded:open,onClick:()=>setOpen(value=>!value),disclosure:<><button role="menuitemradio" aria-checked="true">All</button><button role="menuitemradio">One</button></>}} />;
  }
  try {
    act(() => root.render(<Example/>));
    const trigger = host.querySelector<HTMLButtonElement>('.mist-ws')!;
    act(() => trigger.click());
    const panel = host.querySelector<HTMLElement>('#mist-organization')!;
    expect(panel.getAttribute('role')).toBe('menu');
    expect(document.activeElement?.textContent).toBe('All');
    act(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true})));
    expect(document.activeElement?.textContent).toBe('One');
    act(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
    expect(host.querySelector('#mist-organization')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  } finally { act(() => root.unmount()); host.remove(); }
});

it('closes a department-only menu with Escape even when it has no focusable items', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  function Example() {
    const [open, setOpen] = React.useState(false);
    return <MistSidebarPresentation sections={[]} activeId="account" onNavigate={()=>{}} collapsed={false} onToggleCollapsed={()=>{}} account={{name:'Test'}} workspace={{symbol:'D',name:'Department',expanded:open,onClick:()=>setOpen(value=>!value),disclosure:<p>No groups</p>}}/>;
  }
  try {
    act(()=>root.render(<Example/>));
    const trigger=host.querySelector<HTMLButtonElement>('.mist-ws')!;
    act(()=>{trigger.focus();trigger.click();});
    expect(host.querySelector('#mist-organization')).not.toBeNull();
    act(()=>trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
    expect(host.querySelector('#mist-organization')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  } finally { act(()=>root.unmount());host.remove(); }
});

it('exposes data-ai-guide on business nav items only and reveals collapsed sections or mobile drawer on mist:ai-guide-reveal', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const mm = window.matchMedia;
  window.matchMedia = ((q: string) => ({ matches: q.includes('760px'), media: q, addEventListener() {}, removeEventListener() {} })) as any;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(
      <MistAppShell
        sidebar={
          <MistSidebarPresentation
            sections={[
              {
                id: 'overview',
                label: '我的事务',
                items: [
                  { id: 'cockpit', label: '我的工作', icon: LayoutGrid },
                  { id: 'assistant', label: '问小竹', icon: LayoutGrid },
                  { id: 'manual', label: '使用手册', icon: LayoutGrid },
                ],
              },
              {
                id: 'fulfillment',
                label: '订单履约',
                defaultClosed: true,
                items: [
                  { id: 'customs', label: '外贸报关', icon: LayoutGrid },
                ],
              },
            ]}
            activeId="cockpit"
            onNavigate={() => {}}
            collapsed={false}
            onToggleCollapsed={() => {}}
            account={{ name: '顾言' }}
          />
        }
        topbar={() => <MistTopbar crumbs={[{ label: '我的工作' }]} />}
      >
        <p>内容</p>
      </MistAppShell>,
    ));

    // 业务菜单透传 nav.<id>；assistant 与 manual 严禁挂载任何引导锚点
    const cockpitNav = host.querySelector<HTMLElement>('[data-ai-guide="nav.cockpit"]');
    const customsNav = host.querySelector<HTMLElement>('[data-ai-guide="nav.customs"]');
    expect(cockpitNav?.dataset.aiGuideLabel).toBe('我的工作');
    expect(customsNav?.dataset.aiGuideLabel).toBe('外贸报关');
    expect(host.querySelector('[data-ai-guide="nav.assistant"]')).toBeNull();
    expect(host.querySelector('[data-ai-guide="nav.manual"]')).toBeNull();

    const groups = host.querySelectorAll<HTMLElement>('.mist-nav-group');
    const fulfillmentGroup = groups[1];
    const side = host.querySelector<HTMLElement>('.mist-side')!;
    expect(fulfillmentGroup.dataset.closed).toBe('true');
    expect(side.dataset.menuOpen).toBeUndefined();

    // 派发 mist:ai-guide-reveal 后，自动展开折叠分组并同步打开移动端抽屉
    act(() => {
      window.dispatchEvent(new CustomEvent('mist:ai-guide-reveal', { detail: { target: 'nav.customs' } }));
    });
    expect(fulfillmentGroup.dataset.closed).toBeUndefined();
    expect(side.dataset.menuOpen).toBe('true');
  } finally {
    act(() => root.unmount());
    host.remove();
    window.matchMedia = mm;
  }
});

it('invokes onPrefetch when hovering or focusing sidebar nav items', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const prefetch = vi.fn();
  try {
    act(() => root.render(
      <MistSidebarPresentation
        sections={[
          {
            id: 'fulfillment',
            label: '订单履约',
            items: [
              { id: 'orders', label: '订单管理', icon: LayoutGrid },
              { id: 'quotations', label: '报价管理', icon: LayoutGrid },
            ],
          },
        ]}
        activeId="orders"
        onNavigate={() => {}}
        onPrefetch={prefetch}
        collapsed={false}
        onToggleCollapsed={() => {}}
        account={{ name: '顾言' }}
      />,
    ));
    const items = host.querySelectorAll<HTMLButtonElement>('.mist-nav-item');
    expect(items).toHaveLength(2);
    act(() => {
      items[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(prefetch).toHaveBeenCalledWith('orders');
    act(() => {
      items[1].focus();
    });
    expect(prefetch).toHaveBeenCalledWith('quotations');
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it('W28: translates topbar back button and sidebar workspace caption aria-labels in en-US', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      setInterfaceLanguage('en-US');
      await ensureEnglishCatalogue();
    });
    act(() => root.render(
      <MistAppShell
        collapsed={false}
        sidebar={<MistSidebarPresentation
          sections={[{ id: 'g', label: '我的事务', items: [{ id: 'orders', label: '订单管理', icon: LayoutGrid }] }]}
          activeId="orders"
          onNavigate={() => {}}
          collapsed={false}
          onToggleCollapsed={() => {}}
          workspace={{ symbol: 'S', name: 'Sales Dept', caption: '当前部门', onClick: () => {} }}
          account={{ name: 'Alice' }}
        />}
        topbar={() => <MistTopbar crumbs={[{ label: '订单履约' }, { label: '订单管理' }, { label: 'SO-1' }]} onBack={() => {}} backLabel="返回订单管理" />}
      >
        <p>Body</p>
      </MistAppShell>,
    ));
    const backBtn = host.querySelector<HTMLButtonElement>('.mist-top-back')!;
    expect(backBtn.getAttribute('aria-label')).toBe('Back to Orders');
    expect(backBtn.getAttribute('title')).toBe('Back to Orders');
    expect(backBtn.getAttribute('aria-label')).not.toMatch(/[\u4e00-\u9fff]/);
    const wsBtn = host.querySelector<HTMLButtonElement>('.mist-ws')!;
    expect(wsBtn.getAttribute('aria-label')).toBe('Sales Dept · Current department');
    expect(wsBtn.getAttribute('aria-label')).not.toMatch(/[\u4e00-\u9fff]/);
  } finally {
    act(() => {
      setInterfaceLanguage('zh-CN');
      root.unmount();
    });
    localStorage.removeItem('bambook.device.locale');
    host.remove();
  }
});

it('W30: activates collapsed sidebar brand button via Space and Enter with preventDefault', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const toggle = vi.fn();
  try {
    act(() => root.render(
      <MistSidebarPresentation
        sections={[{ id: 'g', label: '我的事务', items: [{ id: 'cockpit', label: '我的工作', icon: LayoutGrid }] }]}
        activeId="cockpit"
        onNavigate={() => {}}
        collapsed={true}
        onToggleCollapsed={toggle}
        account={{ name: '顾言' }}
      />,
    ));
    const brand = host.querySelector<HTMLElement>('.mist-brand[role="button"]')!;
    expect(brand).not.toBeNull();
    expect(brand.tabIndex).toBe(0);
    expect(brand.getAttribute('aria-label')).toBe('展开导航');

    const spaceEvent = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    act(() => {
      brand.focus();
      brand.dispatchEvent(spaceEvent);
    });
    expect(spaceEvent.defaultPrevented).toBe(true);
    expect(toggle).toHaveBeenCalledTimes(1);

    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    act(() => {
      brand.dispatchEvent(enterEvent);
    });
    expect(enterEvent.defaultPrevented).toBe(true);
    expect(toggle).toHaveBeenCalledTimes(2);

    // 子按钮的 Space 冒泡不应被 .mist-brand 劫持
    const childClose = host.querySelector<HTMLButtonElement>('.mist-side-close')!;
    const childSpace = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    act(() => {
      childClose.focus();
      childClose.dispatchEvent(childSpace);
    });
    expect(childSpace.defaultPrevented).toBe(false);
    expect(toggle).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it('W30: traps Tab/Shift+Tab inside mobile navigation drawer, blocks canvas escape, and restores trigger focus on close', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(
      <MistAppShell
        sidebar={
          <MistSidebarPresentation
            sections={[
              {
                id: 'overview',
                label: '我的事务',
                items: [{ id: 'cockpit', label: '我的工作', icon: LayoutGrid }],
              },
              {
                id: 'closed-group',
                label: '已折叠组',
                defaultClosed: true,
                items: [{ id: 'hidden-item', label: '隐藏入口', icon: LayoutGrid }],
              },
            ]}
            activeId="cockpit"
            onNavigate={() => {}}
            onSearch={() => {}}
            collapsed={false}
            onToggleCollapsed={() => {}}
            account={{ name: '顾言' }}
          />
        }
        topbar={() => <MistTopbar crumbs={[{ label: '我的工作' }]} />}
      >
        <input aria-label="画布表单字段" />
      </MistAppShell>,
    ));

    const trigger = host.querySelector<HTMLButtonElement>('.mist-top-menu')!;
    const side = host.querySelector<HTMLElement>('.mist-side')!;
    const closeBtn = host.querySelector<HTMLButtonElement>('.mist-side-close')!;
    const accountBtn = host.querySelector<HTMLButtonElement>('.mist-me')!;
    const canvasInput = host.querySelector<HTMLInputElement>('[aria-label="画布表单字段"]')!;

    act(() => {
      trigger.focus();
      trigger.click();
    });
    expect(side.dataset.menuOpen).toBe('true');
    // 焦点移入侧栏内首个可见可聚焦元素（跳过桌面 .mist-side-toggle，落到 .mist-side-close）
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab 在首元素处循环到末元素 .mist-me
    const shiftTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    act(() => {
      closeBtn.dispatchEvent(shiftTab);
    });
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(accountBtn);

    // Tab 在末元素处循环回首元素 .mist-side-close
    const forwardTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => {
      accountBtn.dispatchEvent(forwardTab);
    });
    expect(forwardTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeBtn);

    // 焦点尝试穿透到底层画布表单时立即拉回侧栏内部
    act(() => {
      canvasInput.focus();
    });
    expect(side.contains(document.activeElement)).toBe(true);

    // Escape 关闭抽屉并将焦点归还至触发按钮 .mist-top-menu
    const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      document.activeElement!.dispatchEvent(escEvent);
    });
    expect(escEvent.defaultPrevented).toBe(true);
    expect(side.dataset.menuOpen).toBeUndefined();
    expect(document.activeElement).toBe(trigger);

    // 再次打开后通过点击关闭按钮收起，同样归还焦点给 .mist-top-menu
    act(() => {
      trigger.blur();
      trigger.click();
    });
    expect(side.dataset.menuOpen).toBe('true');
    expect(document.activeElement).toBe(closeBtn);
    act(() => {
      closeBtn.click();
    });
    expect(side.dataset.menuOpen).toBeUndefined();
    expect(document.activeElement).toBe(trigger);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it('W30: preserves organization popover Escape layering inside open mobile navigation drawer', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  function Example() {
    const [orgOpen, setOrgOpen] = React.useState(false);
    return (
      <MistAppShell
        sidebar={
          <MistSidebarPresentation
            sections={[{ id: 'g', label: '我的事务', items: [{ id: 'cockpit', label: '我的工作', icon: LayoutGrid }] }]}
            activeId="cockpit"
            onNavigate={() => {}}
            collapsed={false}
            onToggleCollapsed={() => {}}
            account={{ name: '顾言' }}
            workspace={{
              symbol: 'T',
              name: '一组',
              expanded: orgOpen,
              onClick: () => setOrgOpen(v => !v),
              disclosure: (
                <>
                  <button type="button" role="menuitemradio" aria-checked="true">全部</button>
                  <button type="button" role="menuitemradio">一组</button>
                </>
              ),
            }}
          />
        }
        topbar={() => <MistTopbar crumbs={[{ label: '我的工作' }]} />}
      >
        <p>内容</p>
      </MistAppShell>
    );
  }
  try {
    act(() => root.render(<Example />));
    const trigger = host.querySelector<HTMLButtonElement>('.mist-top-menu')!;
    const side = host.querySelector<HTMLElement>('.mist-side')!;
    const wsBtn = host.querySelector<HTMLButtonElement>('.mist-ws')!;

    act(() => {
      trigger.focus();
      trigger.click();
    });
    expect(side.dataset.menuOpen).toBe('true');

    // 在移动端抽屉内打开组织弹层，焦点留在弹层内不被抽屉抢回
    act(() => {
      wsBtn.click();
    });
    const orgPanel = host.querySelector<HTMLElement>('#mist-organization')!;
    expect(orgPanel).not.toBeNull();
    expect(orgPanel.contains(document.activeElement)).toBe(true);

    // 第一次按 Escape 只关闭组织弹层，移动端抽屉保持打开且焦点回到 .mist-ws
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('#mist-organization')).toBeNull();
    expect(side.dataset.menuOpen).toBe('true');
    expect(document.activeElement).toBe(wsBtn);

    // 第二次按 Escape 关闭移动端抽屉并归还焦点给 .mist-top-menu
    act(() => {
      wsBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(side.dataset.menuOpen).toBeUndefined();
    expect(document.activeElement).toBe(trigger);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it('W58: exempts .mist-ai-float focus from mobile sidebar drawer focus trap', () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(
      <>
        <MistAppShell
          sidebar={<MistSidebarPresentation sections={[{ id: 'g', label: '我的事务', items: [{ id: 'cockpit', label: '我的工作', icon: LayoutGrid }] }]} activeId="cockpit" onNavigate={() => {}} collapsed={false} onToggleCollapsed={() => {}} account={{ name: '顾言' }} />}
          topbar={() => <MistTopbar crumbs={[{ label: '我的工作' }]} />}
        >
          <p>内容</p>
        </MistAppShell>
        <div className="mist-ai-float">
          <textarea aria-label="小竹悬浮输入框" />
        </div>
      </>,
    ));
    const trigger = host.querySelector<HTMLButtonElement>('.mist-top-menu')!;
    const side = host.querySelector<HTMLElement>('.mist-side')!;
    const floatInput = host.querySelector<HTMLTextAreaElement>('[aria-label="小竹悬浮输入框"]')!;

    act(() => trigger.click());
    expect(side.dataset.menuOpen).toBe('true');

    // 焦点移入悬浮小竹，不被移动端侧栏 focusin 强行拉回
    act(() => {
      floatInput.focus();
      floatInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: side }));
    });
    expect(document.activeElement).toBe(floatInput);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
