// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveGuideElement } from '../../../../components/mist/AiGuideOverlay';
import {
  MAX_CONTINUATION_ROUNDS,
  MAX_FORM_GUIDE_TARGETS,
  MAX_GUIDE_TARGETS,
  scanVisibleGuideTargets,
} from './aiGuide';
import { UiAgentExecutor, isSensitiveElement } from './uiAgentExecutor';

function setBox(el: HTMLElement, width = 120, height = 32) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: 10,
      y: 10,
      left: 10,
      top: 10,
      right: 10 + width,
      bottom: 10 + height,
      width,
      height,
      toJSON: () => ({}),
    }),
  });
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Global DOM coverage & safety guardrails for UI-Agent', () => {
  it('scans DataTable inline row action buttons with row context prefix and preserves exact DOM occurrence #N after intent prioritization', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';
    const table = document.createElement('div');
    table.className = 'mist-table';
    table.setAttribute('role', 'table');

    const rowButtonsByIndex: HTMLButtonElement[] = [];
    for (let i = 1; i <= 12; i += 1) {
      const row = document.createElement('div');
      row.className = 'mist-tr';
      row.setAttribute('role', 'row');
      setBox(row, 800, 44);

      const cellCode = document.createElement('span');
      cellCode.setAttribute('role', 'cell');
      cellCode.textContent = `SO-26-${String(i).padStart(3, '0')} 示例客户`;

      const cellAct = document.createElement('span');
      cellAct.setAttribute('role', 'cell');
      const viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.textContent = '查看付款';
      setBox(viewBtn, 72, 28);
      rowButtonsByIndex.push(viewBtn);

      const settleBtn = document.createElement('button');
      settleBtn.type = 'button';
      settleBtn.textContent = '核销';
      setBox(settleBtn, 56, 28);

      cellAct.append(viewBtn, settleBtn);
      row.append(cellCode, cellAct);
      table.append(row);
    }

    canvas.append(table);
    root.append(canvas);
    document.body.append(root);

    const targets = scanVisibleGuideTargets(root, '帮我查看付款 SO-26-009');
    const target9 = targets.find(t => t.label.includes('SO-26-009') && t.label.includes('查看付款'));
    expect(target9).toBeDefined();
    expect(target9?.key).toBe('field:查看付款#9');
    // 精准反查必须命中第 9 行的 DOM 按钮，绝不误点第 1 行
    const resolved = resolveGuideElement(target9!.key, root);
    expect(resolved).toBe(rowButtonsByIndex[8]);
    // 纯只读「查看付款」不应因含「付款」二字误触敏感门禁
    expect(isSensitiveElement(rowButtonsByIndex[8])).toBe(false);
  });

  it('covers default/quiet card body buttons & links while keeping compound write buttons behind confirm_gate', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';
    const cardBody = document.createElement('div');
    cardBody.className = 'mist-card-body';

    const manageBtn = document.createElement('button');
    manageBtn.type = 'button';
    manageBtn.textContent = '管理模板';
    setBox(manageBtn, 88, 30);

    const viewReceiptBtn = document.createElement('button');
    viewReceiptBtn.type = 'button';
    viewReceiptBtn.textContent = '查看核销票据';
    setBox(viewReceiptBtn, 110, 30);

    const compoundWriteBtn = document.createElement('button');
    compoundWriteBtn.type = 'button';
    compoundWriteBtn.textContent = '查看并确认提交';
    setBox(compoundWriteBtn, 120, 30);

    const detailLink = document.createElement('a');
    detailLink.href = '#detail-1';
    detailLink.textContent = '关联单据链接';
    setBox(detailLink, 100, 24);

    cardBody.append(manageBtn, viewReceiptBtn, compoundWriteBtn, detailLink);
    canvas.append(cardBody);
    root.append(canvas);
    document.body.append(root);

    const targets = scanVisibleGuideTargets(root);
    const labels = targets.map(t => t.label);
    expect(labels).toContain('管理模板');
    expect(labels).toContain('查看核销票据');
    expect(labels).toContain('查看并确认提交');
    expect(labels).toContain('关联单据链接');

    expect(resolveGuideElement('field:管理模板', root)).toBe(manageBtn);
    expect(resolveGuideElement('field:关联单据链接', root)).toBe(detailLink);
    expect(isSensitiveElement(viewReceiptBtn)).toBe(false);
    expect(isSensitiveElement(compoundWriteBtn)).toBe(true);

    // Phase 4: compound write-verb evasion variants must all remain behind confirm_gate
    for (const evasionLabel of ['查看后直接删除', '查看且确认提交', '查看然后付款', '前往删除订单', '去处理作废单据']) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = evasionLabel;
      expect(isSensitiveElement(btn), evasionLabel).toBe(true);
    }
    const navPayBtn = document.createElement('button');
    navPayBtn.type = 'button';
    navPayBtn.textContent = '前往付款与收款';
    expect(isSensitiveElement(navPayBtn)).toBe(false);
  });

  it('scans & resolves Portal ActionMenu [role="menuitem"] and blocks dangerous menu items via confirm_gate in select flow', async () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.setAttribute('aria-label', '更多操作');
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.dataset.aiGuideOptions = '复制单据\n作废订单';
    setBox(trigger, 32, 32);

    const onDuplicate = vi.fn();
    const onVoid = vi.fn();
    let portalMenu: HTMLDivElement | null = null;

    trigger.addEventListener('click', () => {
      if (portalMenu) return;
      portalMenu = document.createElement('div');
      portalMenu.id = 'portal-action-menu-1';
      portalMenu.className = 'mist-menu mist-action-menu';
      portalMenu.setAttribute('role', 'menu');
      portalMenu.style.position = 'fixed';
      setBox(portalMenu, 160, 80);

      const dupItem = document.createElement('button');
      dupItem.type = 'button';
      dupItem.setAttribute('role', 'menuitem');
      dupItem.textContent = '复制单据';
      setBox(dupItem, 150, 32);
      dupItem.addEventListener('click', () => {
        onDuplicate();
        portalMenu?.remove();
        portalMenu = null;
        trigger.setAttribute('aria-expanded', 'false');
      });

      const voidItem = document.createElement('button');
      voidItem.type = 'button';
      voidItem.setAttribute('role', 'menuitem');
      voidItem.dataset.tone = 'bad';
      voidItem.textContent = '作废订单';
      setBox(voidItem, 150, 32);
      voidItem.addEventListener('click', () => {
        onVoid();
      });

      portalMenu.append(dupItem, voidItem);
      // Portal 挂载在 document.body（.mist-root 外部）
      document.body.append(portalMenu);
      trigger.setAttribute('aria-expanded', 'true');
      trigger.setAttribute('aria-controls', portalMenu.id);
    });

    canvas.append(trigger);
    root.append(canvas);
    document.body.append(root);

    // 1. 先点开菜单，验证扫描器与定位器能识别 document.body Portal 内的 menuitem 且标记危险项 sensitive: true
    trigger.click();
    const openTargets = scanVisibleGuideTargets(root);
    const dupTarget = openTargets.find(t => t.label === '复制单据');
    const voidTarget = openTargets.find(t => t.label === '作废订单');
    expect(dupTarget).toBeDefined();
    expect(voidTarget).toBeDefined();
    expect(voidTarget?.sensitive).toBe(true);
    expect(resolveGuideElement(dupTarget!.key, root)?.textContent).toBe('复制单据');
    expect(resolveGuideElement(voidTarget!.key, root)?.textContent).toBe('作废订单');

    // 2. 通过 UiAgentExecutor select 尝试选危险项「作废订单」：必须停在 confirm_gate，绝不自动点击 onVoid！
    const states: Array<{ status: string; safetyDowngraded?: boolean }> = [];
    await new Promise<void>(resolveDone => {
      const dangerExec = new UiAgentExecutor({
        getRoot: () => root,
        stepDelayMs: 0,
        waitTimeoutMs: 200,
        onStateChange: st => {
          states.push({ status: st.status, safetyDowngraded: st.safetyDowngraded });
          if (st.status === 'waiting_confirm') {
            dangerExec.stop();
            resolveDone();
          } else if (st.status === 'completed' || st.status === 'error') {
            resolveDone();
          }
        },
      });
      dangerExec.start([
        { target: 'field:更多操作', title: '作废订单', tip: '尝试选危险项', action: 'select', value: '作废订单' },
      ]);
    });
    expect(onVoid).not.toHaveBeenCalled();
    expect(states.some(s => s.status === 'waiting_confirm' && s.safetyDowngraded === true)).toBe(true);

    // 3. 通过 UiAgentExecutor select 选安全项「复制单据」：允许顺利点击
    await new Promise<void>(resolveDone => {
      const safeExec = new UiAgentExecutor({
        getRoot: () => root,
        stepDelayMs: 0,
        waitTimeoutMs: 200,
        onStateChange: st => {
          if (st.status === 'completed' || st.status === 'error' || st.status === 'waiting_confirm') {
            resolveDone();
          }
        },
      });
      safeExec.start([
        { target: 'field:更多操作', title: '复制单据', tip: '复制当前单据', action: 'select', value: '复制单据' },
      ]);
    });
    expect(onDuplicate).toHaveBeenCalledTimes(1);
  });

  it('supports Slider input[type="range"] scanning and execution', async () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '100';
    slider.step = '1';
    slider.value = '20';
    slider.setAttribute('aria-label', '提示音量');
    setBox(slider, 180, 24);
    root.append(slider);
    document.body.append(root);

    const targets = scanVisibleGuideTargets(root);
    const sliderTarget = targets.find(t => t.label === '提示音量');
    expect(sliderTarget).toBeDefined();
    expect(sliderTarget?.kind).toBe('input');

    await new Promise<void>(resolveDone => {
      const exec = new UiAgentExecutor({
        getRoot: () => root,
        stepDelayMs: 0,
        onStateChange: st => {
          if (st.status === 'completed' || st.status === 'error' || st.status === 'waiting_confirm') {
            resolveDone();
          }
        },
      });
      exec.start([{ target: sliderTarget!.key, title: '调高音量', tip: '设为 75', action: 'fill', value: '75' }]);
    });
    expect(slider.value).toBe('75');
  });

  it('enforces FE/BE target cap parity, continuation headroom, and key modal-opener sensitivity annotations', () => {
    const repoRoot = resolve(__dirname, '../../../..');
    const assistantSrc = readFileSync(resolve(repoRoot, 'server/src/mist/assistant.ts'), 'utf8');
    const serverCapMatch = /const\s+MAX_PAGE_TARGETS\s*=\s*(\d+)/.exec(assistantSrc);
    expect(serverCapMatch).not.toBeNull();
    expect(Number(serverCapMatch![1])).toBe(MAX_FORM_GUIDE_TARGETS);
    expect(MAX_GUIDE_TARGETS).toBeLessThanOrEqual(MAX_FORM_GUIDE_TARGETS);
    expect(MAX_CONTINUATION_ROUNDS).toBeGreaterThanOrEqual(6);

    const overlaySrc = readFileSync(resolve(repoRoot, 'components/mist/AiGuideOverlay.tsx'), 'utf8');
    const guideSrc = readFileSync(resolve(repoRoot, 'dev-ui-preview/mist-atelier/app/runtime/aiGuide.ts'), 'utf8');
    for (const selectorToken of ['[role="menuitem"]', '[role="menuitemradio"]', 'a[href]', '[role="row"][data-clickable="true"]']) {
      expect(overlaySrc).toContain(selectorToken);
      expect(guideSrc).toContain(selectorToken);
    }

    const orderDetailSrc = readFileSync(resolve(repoRoot, 'dev-ui-preview/mist-atelier/app/pages/OrderDetailPage.tsx'), 'utf8');
    expect(orderDetailSrc).toContain('data-ai-guide="order-detail.approval"');
    const devDetailSrc = readFileSync(resolve(repoRoot, 'dev-ui-preview/mist-atelier/app/pages/DevDetailPage.tsx'), 'utf8');
    expect(devDetailSrc).toMatch(/data-ai-guide="dev-detail\.sample"[^>]*data-ai-sensitive="false"/);
    const payablesSrc = readFileSync(resolve(repoRoot, 'dev-ui-preview/mist-atelier/app/pages/FinancePayables.tsx'), 'utf8');
    for (const key of [
      'finance.payables.register-bill',
      'finance.payables.import-opening',
      'finance.payables.register-plan',
      'finance.payables.submit-settlement',
      'finance.payables.request-payment',
    ]) {
      expect(payablesSrc).toMatch(new RegExp(`data-ai-guide="${key.replace(/\./g, '\\.')}"[^>]*data-ai-sensitive="false"`));
    }
  });

  it('scans Portaled .mist-form-dock FormFooter buttons (including unannotated submit buttons) alongside .mist-canvas full-page forms', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';
    const wizard = document.createElement('div');
    wizard.className = 'mist-wizard';
    setBox(wizard, 760, 480);

    const nameInput = document.createElement('input');
    nameInput.setAttribute('aria-label', '客户名称');
    setBox(nameInput, 260, 34);
    wizard.append(nameInput);
    canvas.append(wizard);

    const formDock = document.createElement('div');
    formDock.className = 'mist-form-dock';
    const footer = document.createElement('div');
    footer.className = 'mist-form-footer';
    const submitBtn = document.createElement('button');
    submitBtn.type = 'button';
    submitBtn.dataset.variant = 'primary';
    submitBtn.dataset.aiSensitive = 'true';
    submitBtn.textContent = '创建客户档案';
    setBox(submitBtn, 120, 36);
    footer.append(submitBtn);
    formDock.append(footer);

    root.append(canvas, formDock);
    document.body.append(root);

    const targets = scanVisibleGuideTargets(root);
    const submitTarget = targets.find(t => t.label === '创建客户档案');
    expect(submitTarget).toBeDefined();
    expect(submitTarget?.sensitive).toBe(true);
    expect(resolveGuideElement(submitTarget!.key, root)).toBe(submitBtn);
  });
});
