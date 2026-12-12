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
