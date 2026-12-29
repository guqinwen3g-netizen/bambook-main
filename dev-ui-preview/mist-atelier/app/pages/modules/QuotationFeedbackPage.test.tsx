// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { getByLabelText, getByRole, getAllByRole } from "@testing-library/dom";
import {
  createMistState,
  applyMistCommand,
  type MistContext,
} from "../../../../../server/src/shared/mistWorkspace";
import { MistRoot } from "../../../../../components/mist";
import { Nav } from "../../nav";
const bridge = vi.hoisted(() => ({
  w: null as any,
  write: true,
  csv: vi.fn(),
}));
vi.mock("../../runtime/workspace", () => ({
  useMistWorkspace: () => bridge.w,
}));
vi.mock("../../runtime/auth", () => {
  const session = () => ({
    user: { id: "sales" },
    hasPermission: () => bridge.write,
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession: session, useOptionalMistSession: session };
});
vi.mock("./ModuleWorkbench", async (importOriginal) => ({
  ...(await importOriginal<any>()),
  downloadModuleCsv: bridge.csv,
}));
import { MARKET_PAGES } from "./MarketPages";
import { QuotationFeedbackPage } from "./QuotationFeedbackPage";
import { ensureEnglishCatalogue, setInterfaceLanguage, uiUnit } from "../../../../../services/interfaceLanguage";
import { readDevice } from "../../../../../services/devicePreferences";
let host: HTMLElement, root: Root, route: any, ctx: MistContext;
const go = vi.fn();
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const q = () =>
  bridge.w.state.market.quotations.find((x: any) => x.id === route.id)!;
function render() {
  const Page = MARKET_PAGES.quotations;
  act(() =>
    root.render(
      <MistRoot>
        <Nav.Provider
          value={{
            route,
            go,
            theme: "light",
            toggleTheme: vi.fn(),
            openPalette: vi.fn(),
            openAI: vi.fn(),
          }}
        >
          <Page />
        </Nav.Provider>
      </MistRoot>,
    ),
  );
}
function field(label: string, value: string) {
  const e = getByLabelText(host, label) as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(
      e.tagName === "SELECT"
        ? HTMLSelectElement.prototype
        : e.tagName === "TEXTAREA"
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype,
      "value",
    )!.set!.call(e, value);
    e.dispatchEvent(
      new Event(e.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
    );
  });
}
async function click(label: string) {
  await act(async () =>
    getAllByRole(host, "button", { name: label, exact: true })[0].click(),
  );
}
async function facts(kind = "considering") {
  field("反馈类型", kind);
  field("反馈发生日期", "2026-10-14");
  field("反馈渠道", "视频会议");
  field("反馈人及身份", "软件验收采购，非真实客户反馈");
  field("反馈事实与来源", "软件验收：客户尚在核对项目，未说明原因");
  await click("下一步");
}
function reasons() {
  field("原因来源", "unknown");
  field("原因说明与已知范围", "客户未明确说明原因，不猜为价格");
  field("下一步动作", "软件验收人工继续核对，不自动创建任务");
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-14T08:00:00Z"));
  let n = 0;
  ctx = {
    id: () => `f-ui-${++n}`,
    now: "2026-10-14T08:00:00.000Z",
    actorId: "sales",
    actorName: "软件测试",
  };
  const state = createMistState(ctx, "demo"),
    quote = state.market.quotations.find((q) => q.code === "QT-26-005")!;
  route = { view: "quotations", id: quote.id, section: "feedback-new" };
  bridge.w = {
    state,
    workspace: { id: "space" },
    loading: false,
    saving: false,
    error: "",
    pending: null,
    recover: vi.fn(),
    refresh: vi.fn(),
    run: vi.fn(async (command) => {
      const r = applyMistCommand(bridge.w.state, command, ctx);
      bridge.w.state = r.state;
      render();
      return r;
    }),
  };
  bridge.write = true;
  bridge.csv.mockReset();
  go.mockReset().mockImplementation((view, id, extra) => {
    route = { view, id, ...extra };
    render();
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
it("opens feedback from exact quote and never backfills legacy response evidence", async () => {
  route.section = undefined;
  route.detail = "full";
  render();
  await click("查看客户反馈");
  expect(go).toHaveBeenLastCalledWith("quotations", q().id, {
    section: "feedback",
  });
  expect(host.textContent).toContain("尚无结构化客户反馈");
  await click("登记反馈");
  expect(host.querySelector('.mist-wizard')!.contains(document.activeElement)).toBe(true);
  expect((getByLabelText(host, "反馈类型") as HTMLSelectElement).value).toBe(
    "",
  );
  expect((getByLabelText(host, "反馈发生日期") as HTMLInputElement).value).toBe(
    "",
  );
  expect(bridge.w.run).not.toHaveBeenCalled();
});
it("saves unknown causes without changing prices, quote status, approvals, order or money", async () => {
  const original = structuredClone(q()),
    orders = structuredClone(bridge.w.state.orders),
    payments = structuredClone(bridge.w.state.payments);
  render();
  await facts();
  reasons();
  await click("下一步");
  await click("确认追加反馈");
  expect(route.section).toBe("feedback");
  expect(q().feedback).toHaveLength(1);
  expect(q().lines).toEqual(original.lines);
  expect(q().status).toBe(original.status);
  expect(q().approval).toEqual(original.approval);
  expect(bridge.w.state.orders).toEqual(orders);
  expect(bridge.w.state.payments).toEqual(payments);
  expect(host.textContent).toContain("客户未说明 / 原因未知");
  await click("导出本版反馈");
  expect(bridge.csv.mock.calls[0][2]).toHaveLength(1);
});
it("records explicit counteroffer conditions and keeps missing quantity distinct from zero", async () => {
  render();
  await facts("counteroffer");
  field("原因来源", "customer");
  act(() => (getByLabelText(host, "价格") as HTMLInputElement).click());
  field("原因说明与已知范围", "客户明确提出价格，不代表其他条件已接受");
  field("下一步动作", "人工复核后另出新版本");
  act(() =>
    (
      getByLabelText(
        host,
        "记录还价 · " + q().lines[0].style + " · " + q().lines[0].name,
      ) as HTMLInputElement
    ).click(),
  );
  field("条目1客户提出单价", "28.50");
  field("条目1变更条件", "须维持付款与数量条件");
  await click("下一步");
  expect(host.textContent).toContain("未提出数量");
  await click("确认追加反馈");
  expect(q().feedback[0].input.lines[0]).toMatchObject({
    price: "28.50",
    quantity: "",
  });
  expect(q().lines[0].price).toBe("29.80");
});
it("records business inference distinctly and requires a deliberate known cause", async () => {
  render();
  await facts("declined");
  field("原因来源", "business");
  field("原因说明与已知范围", "业务判断可能项目延期，非客户原话");
  field("下一步动作", "人工确认");
  await click("下一步");
  expect(host.textContent).toContain("请明确选择原因");
  act(() => (getByLabelText(host, "项目变化") as HTMLInputElement).click());
  await click("下一步");
  await click("确认追加反馈");
  expect(q().feedback[0].input.reasonOrigin).toBe("business");
  expect(host.textContent).toContain("业务判断（非客户原话）");
});
it("requires actual feedback type/date rather than defaults or future facts", async () => {
  render();
  await click("下一步");
  expect(host.textContent).toContain("请选择反馈类型");
  field("反馈类型", "considering");
  field("反馈发生日期", "2026-10-15");
  await click("下一步");
  expect(host.textContent).toContain("不能在未来");
  expect(bridge.w.run).not.toHaveBeenCalled();
});
it("adds correction instead of rewriting old evidence", async () => {
  render();
  await facts();
  reasons();
  await click("下一步");
  await click("确认追加反馈");
  const first = structuredClone(q().feedback[0]);
  await click("追加更正");
  field("反馈事实与来源", "客户补充软件测试原因");
  await click("下一步");
  expect(host.textContent).toContain("请填写更正原因");
  field("更正原因", "补录客户明确说明");
  await click("下一步");
  reasons();
  await click("下一步");
  await click("确认追加反馈");
  expect(q().feedback).toHaveLength(2);
  expect(q().feedback[0]).toEqual(first);
  expect(q().feedback[1].input.correctionOfId).toBe(first.id);
  expect(host.textContent).toContain("已有后续更正");
  expect(getAllByRole(host, "button", { name: "追加更正" })).toHaveLength(1);
});
it("blocks unsent or unauthorized writes but keeps feedback history readable", () => {
  q().status = "Draft";
  render();
  expect(host.textContent).toContain("尚未登记报价已发送");
  expect(host.querySelector("input")).toBeNull();
  q().status = "Sent";
  bridge.write = false;
  render();
  expect(host.textContent).toContain("只读查看");
  expect(bridge.w.run).not.toHaveBeenCalled();
});
it("does not fallback to another quote or correction record", () => {
  route.section = "feedback-correct:foreign";
  render();
  expect(host.textContent).toContain("未找到指定报价或被更正反馈");
  expect(host.querySelector("input")).toBeNull();
  route.id = "foreign-quote";
  route.section = "feedback-new";
  render();
  expect(bridge.w.run).not.toHaveBeenCalled();
});
it("retains complete draft on failure or incomplete receipt", async () => {
  bridge.w.run.mockResolvedValue({ result: { id: route.id } });
  render();
  await facts();
  reasons();
  await click("下一步");
  await click("确认追加反馈");
  expect(host.textContent).toContain("回执缺少准确反馈记录");
  await click("上一步");
  expect(
    (getByLabelText(host, "下一步动作") as HTMLTextAreaElement).value,
  ).toContain("人工继续核对");
});
it("locks same-tick double click and rejects stale quote target", async () => {
  let resolve: any;
  bridge.w.run.mockImplementation(() => new Promise((r) => (resolve = r)));
  render();
  await facts();
  reasons();
  await click("下一步");
  const b = getByRole(host, "button", { name: "确认追加反馈" });
  act(() => {
    b.click();
    b.click();
  });
  expect(bridge.w.run).toHaveBeenCalledTimes(1);
  await act(async () =>
    resolve({ result: { id: route.id, feedbackId: "saved" } }),
  );
});
it("refuses changed version conditions without sending a stale draft", async () => {
  render();
  await facts();
  reasons();
  await click("下一步");
  q().paymentTerms = "changed";
  render();
  await click("确认追加反馈");
  expect(host.textContent).toContain("已变化");
  expect(bridge.w.run).not.toHaveBeenCalled();
});
it("recovers only matching pending feedback requests and never sends a second command", async () => {
  bridge.w.pending = {
    command: {
      type: "market.quotation.feedback.add",
      payload: { quotationId: route.id },
    },
  };
  bridge.w.recover.mockResolvedValue({
    result: { id: route.id, feedbackId: "original" },
  });
  render();
  await click("核对原请求");
  expect(bridge.w.recover).toHaveBeenCalledTimes(1);
  expect(bridge.w.run).not.toHaveBeenCalled();
  expect(route.section).toBe("feedback");
});
it("does not recover an unrelated business request and reports null recovery without success", async () => {
  bridge.w.pending = {
    command: { type: "market.quotation.status", payload: { id: route.id } },
  };
  render();
  expect(host.textContent).toContain("请在原业务核对");
  expect(bridge.w.recover).not.toHaveBeenCalled();
  bridge.w.pending = {
    command: {
      type: "market.quotation.feedback.add",
      payload: { quotationId: route.id },
    },
  };
  bridge.w.recover.mockResolvedValue(undefined);
  render();
  await click("核对原请求");
  expect(host.textContent).toContain("原请求仍待核对");
  expect(route.section).toBe("feedback-new");
});
it("ignores late response after switching workspaces and resets draft", async () => {
  let reject: any;
  bridge.w.run.mockImplementation(() => new Promise((_, r) => (reject = r)));
  render();
  await facts();
  reasons();
  await click("下一步");
  act(() => getByRole(host, "button", { name: "确认追加反馈" }).click());
  bridge.w.workspace = { id: "other" };
  render();
  expect(
    (getByLabelText(host, "反馈事实与来源") as HTMLTextAreaElement).value,
  ).toBe("");
  await act(async () => reject(Error("OLD WORKSPACE")));
  expect(host.textContent).not.toContain("OLD WORKSPACE");
  expect(route.section).toBe("feedback-new");
});
it("retries a real read error rather than hiding it as empty data", async () => {
  bridge.w.error = "read failed";
  bridge.w.refresh.mockRejectedValue(Error("retry failed"));
  render();
  await click("重试读取");
  expect(host.textContent).toContain("retry failed");
});
it('does not classify an unread feedback source as missing or corrected',()=>{
 bridge.w.state=null;bridge.w.error='读取失败';render();expect(host.textContent).toContain('报价资料未读取');expect(host.textContent).not.toContain('未找到指定报价或被更正反馈');expect(bridge.w.run).not.toHaveBeenCalled();
});
it('W129: translates counteroffer line input aria-labels cleanly in en-US via ui template key', async () => {
  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  try {
    render();
    field("Feedback type", "counteroffer");
    field("Feedback occurrence date", "2026-10-14");
    field("Feedback Channel", "视频会议");
    field("Feedback person and identity", "QA buyer");
    field("Feedback Facts and Source", "Counteroffer fact");
    await click("Next");
    const lineCheckbox = [...host.querySelectorAll('input[type="checkbox"]')].find(
      (el) => el.closest('label')?.textContent?.includes(q().lines[0].style),
    ) as HTMLInputElement;
    expect(lineCheckbox).toBeTruthy();
    act(() => lineCheckbox.click());
    expect(host.querySelector('input[aria-label="Item 1 Customer Proposed Unit Price"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="Item 1 Customer Proposed Quantity"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="Item 1 Change conditions"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label^="条目1"]')).toBeNull();
  } finally {
    act(() => { setInterfaceLanguage('zh-CN'); });
    localStorage.removeItem('bambook.device.locale');
  }
});
it('W135: translates all 8 dynamic QuotationFeedbackPage i18n spots cleanly in en-US without leaking Chinese UI copy', async () => {
  const prevLocale = readDevice('locale');
  const prevRaw = localStorage.getItem('bambook.device.locale');
  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  try {
    render();
    const quote = q();
    const line = quote.lines[0];
    const expectedUnit = uiUnit(line.unit);
    expect(expectedUnit).toBeTruthy();
    expect(expectedUnit).not.toMatch(/[\u4e00-\u9fff]/);

    // #4 PageHeader eyebrow (q.code · V{revision})
    expect(host.textContent).toContain(`${quote.code} · V${quote.revision || 1}`);

    // #5 Step 1 wizard aria-label & #8 footer step text
    expect(host.querySelector('.mist-wizard')?.getAttribute('aria-label')).toBe(
      'Step 1 of 3 · Feedback Facts and Source',
    );
    expect(host.querySelector('.mist-form-footer')?.textContent).toContain('Step 1 of 3');
    expect(host.textContent).not.toMatch(/第\d+\/3步/);

    field("Feedback type", "counteroffer");
    field("Feedback occurrence date", "2026-10-14");
    field("Feedback Channel", "视频会议");
    field("Feedback person and identity", "QA buyer");
    field("Feedback Facts and Source", "Counteroffer fact");
    await click("Next");

    // #5 Step 2 wizard aria-label & #8 footer step text
    expect(host.querySelector('.mist-wizard')?.getAttribute('aria-label')).toBe(
      'Step 2 of 3 · Reason, counteroffer, and follow-up',
    );
    expect(host.querySelector('.mist-form-footer')?.textContent).toContain('Step 2 of 3');

    // #6 Counteroffer checkbox label
    const lineCheckbox = [...host.querySelectorAll('input[type="checkbox"]')].find(
      (el) => el.closest('label')?.textContent?.includes(line.style),
    ) as HTMLInputElement;
    expect(lineCheckbox).toBeTruthy();
    const checkboxLabel = lineCheckbox.closest('label')?.textContent?.trim() ?? '';
    expect(checkboxLabel).toBe(`Record counteroffer · ${line.style} · ${line.name}`);
    expect(checkboxLabel).not.toContain('记录还价');
    expect(checkboxLabel).not.toMatch(/  |\(\s*\)/);

    act(() => lineCheckbox.click());

    // #7 Counteroffer field labels using uiUnit
    const expectedPriceLabel = `Customer Proposed Unit Price ${quote.currency}/${expectedUnit}`;
    const expectedQtyLabel = `Customer Proposed Quantity ${expectedUnit}`;
    const expectedCondLabel = 'Entry Change Conditions';
    const fieldLabels = [...host.querySelectorAll('.mist-field-label')].map((el) => el.textContent?.trim() ?? '');
    for (const label of [expectedPriceLabel, expectedQtyLabel, expectedCondLabel]) {
      expect(fieldLabels).toContain(label);
      expect(label).not.toMatch(/[\u4e00-\u9fff]|  |\(\s*\)/);
    }

    field("Source of Reason", "customer");
    act(() => (getByLabelText(host, "Price") as HTMLInputElement).click());
    field("Reason Explanation and Known Scope", "Price counteroffer only");
    field("Next Actions", "Review and create new revision");
    field("Item 1 Customer Proposed Unit Price", "28.50");
    field("Item 1 Change conditions", "Keep payment terms");
    await click("Next");

    // #5 Step 3 wizard aria-label & #8 footer step text
    expect(host.querySelector('.mist-wizard')?.getAttribute('aria-label')).toBe(
      'Step 3 of 3 · Verify and add',
    );
    expect(host.querySelector('.mist-form-footer')?.textContent).toContain('Step 3 of 3');

    await click("Confirm additional feedback");
    expect(route.section).toBe("feedback");

    // #1 Record card header sub, #2 counteroffer section title, #3 counteroffer section description
    const headerSub = host.querySelector('.mist-card-sub')?.textContent?.trim() ?? '';
    expect(headerSub).toBe('2026-10-14 · QA buyer');
    expect(headerSub).not.toMatch(/[\u4e00-\u9fff]/);
    const sectionTitles = [...host.querySelectorAll('.mist-form-section-h .mist-h2')].map((el) => el.textContent?.trim() ?? '');
    expect(sectionTitles).toContain(`Counteroffer Item · ${line.style}`);
    expect(host.textContent).not.toContain('还价条目 ·');
    const sectionDescs = [...host.querySelectorAll('.mist-form-section-h p')].map((el) => el.textContent?.trim() ?? '');
    expect(sectionDescs).toContain(`${line.name} · ${line.specification}`);
  } finally {
    act(() => { setInterfaceLanguage(prevLocale); });
    if (prevRaw === null) localStorage.removeItem('bambook.device.locale');
  }
});
it('W135: omits dangling slash and trailing space when counteroffer line.unit is empty or whitespace in en-US', async () => {
  const prevLocale = readDevice('locale');
  const prevRaw = localStorage.getItem('bambook.device.locale');
  await act(async () => {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();
  });
  try {
    const quote = q();
    quote.lines[0].unit = '   ';
    const line = quote.lines[0];
    render();
    field("Feedback type", "counteroffer");
    field("Feedback occurrence date", "2026-10-14");
    field("Feedback Channel", "视频会议");
    field("Feedback person and identity", "QA buyer");
    field("Feedback Facts and Source", "Counteroffer fact");
    await click("Next");

    const lineCheckbox = [...host.querySelectorAll('input[type="checkbox"]')].find(
      (el) => el.closest('label')?.textContent?.includes(line.style),
    ) as HTMLInputElement;
    expect(lineCheckbox).toBeTruthy();
    const noteText = lineCheckbox.closest('.mist-card-body')?.querySelector('.mist-note')?.textContent ?? '';
    expect(noteText).toContain(`${line.qty} × ${line.price} ${quote.currency}`);
    expect(noteText).not.toMatch(/  /);

    act(() => lineCheckbox.click());
    const rawLabels = [...host.querySelectorAll('.mist-field-label')].map((el) => el.textContent ?? '');
    expect(rawLabels).toContain(`Customer Proposed Unit Price ${quote.currency}`);
    expect(rawLabels).toContain('Customer Proposed Quantity');
    expect(rawLabels.some((l) => l.startsWith('Customer Proposed Unit Price ') && l.endsWith('/'))).toBe(false);
    expect(rawLabels.some((l) => l.startsWith('Customer Proposed Quantity') && /\s$/.test(l))).toBe(false);

    // Also verify empty string line.unit === ''
    quote.lines[0].unit = '';
    render();
    const rawLabelsEmpty = [...host.querySelectorAll('.mist-field-label')].map((el) => el.textContent ?? '');
    expect(rawLabelsEmpty).toContain(`Customer Proposed Unit Price ${quote.currency}`);
    expect(rawLabelsEmpty).toContain('Customer Proposed Quantity');
  } finally {
    act(() => { setInterfaceLanguage(prevLocale); });
    if (prevRaw === null) localStorage.removeItem('bambook.device.locale');
  }
});

it("W147: dirty-locks expectedRevision (incl. 0), retains original on failure, re-syncs when reverted, and enforces monotonic/consumed", async () => {
  const renderDirect = () =>
    act(() =>
      root.render(
        <MistRoot>
          <Nav.Provider
            value={{
              route,
              go,
              theme: "light",
              toggleTheme: vi.fn(),
              openPalette: vi.fn(),
              openAI: vi.fn(),
            }}
          >
            <QuotationFeedbackPage />
          </Nav.Provider>
        </MistRoot>,
      ),
    );
  go.mockImplementation((view, id, extra) => {
    route = { view, id, ...extra };
    renderDirect();
  });
  bridge.w.workspace = { id: "space-fb", revision: 0 };
  bridge.w.run
    .mockRejectedValueOnce(new Error("409 conflict"))
    .mockImplementationOnce(async (command: any) => {
      const r = applyMistCommand(bridge.w.state, command, ctx);
      bridge.w.state = r.state;
      return { requestId: "f1", revision: 3, result: r.result };
    })
    .mockImplementationOnce(async (command: any) => {
      const r = applyMistCommand(bridge.w.state, command, ctx);
      bridge.w.state = r.state;
      return { requestId: "f2", result: r.result };
    })
    .mockImplementationOnce(async (command: any) => {
      const r = applyMistCommand(bridge.w.state, command, ctx);
      bridge.w.state = r.state;
      return { requestId: "f3", result: r.result };
    })
    .mockImplementationOnce(async (command: any) => {
      const r = applyMistCommand(bridge.w.state, command, ctx);
      bridge.w.state = r.state;
      return { requestId: "f4", revision: 6, result: r.result };
    });

  // 1) Start clean at rev 0 -> edit locks 0 -> background bump to 6 still sends 0
  renderDirect();
  await facts();
  bridge.w.workspace = { id: "space-fb", revision: 6 };
  renderDirect();
  reasons();
  await click("下一步");
  await click("确认追加反馈");
  expect(bridge.w.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "market.quotation.feedback.add" }),
    { expectedRevision: 0 },
  );
  // Failure keeps form dirty and retries with 0
  await click("确认追加反馈");
  expect(bridge.w.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "market.quotation.feedback.add" }),
    { expectedRevision: 0 },
  );

  // 2) Monotonic ack: receipt returned 3 while prop regresses to 1 -> next feedback locks 3
  route = { view: "quotations", id: route.id, section: "feedback-new" };
  bridge.w.workspace = { id: "space-fb", revision: 1 };
  renderDirect();
  await facts();
  reasons();
  await click("下一步");
  await click("确认追加反馈");
  expect(bridge.w.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "market.quotation.feedback.add" }),
    { expectedRevision: 3 },
  );

  // 3) Previous save returned no revision -> consumed 3 suppresses stale <= 3 (single-arg call)
  route = { view: "quotations", id: route.id, section: "feedback-new" };
  bridge.w.workspace = { id: "space-fb", revision: 3 };
  renderDirect();
  await facts();
  reasons();
  await click("下一步");
  await click("确认追加反馈");
  expect(bridge.w.run.mock.calls.at(-1)).toHaveLength(1);

  // 4) Revert-to-clean then bump strictly > 3 clears consumed and locks 5
  route = { view: "quotations", id: route.id, section: "feedback-new" };
  bridge.w.workspace = { id: "space-fb", revision: 3 };
  renderDirect();
  field("反馈人及身份", "临时");
  field("反馈人及身份", "");
  bridge.w.workspace = { id: "space-fb", revision: 5 };
  renderDirect();
  await facts();
  reasons();
  await click("下一步");
  await click("确认追加反馈");
  expect(bridge.w.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "market.quotation.feedback.add" }),
    { expectedRevision: 5 },
  );
});

it("W147-R2: QuotationFeedbackPage accounts recover() receipt (incl. missing revision), keeps monotonic 12 vs 10, isolates A->B->A, and works in StrictMode", async () => {
  const renderStrict = () =>
    act(() =>
      root.render(
        <React.StrictMode>
          <MistRoot>
            <Nav.Provider value={{ route, go, theme: "light", toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <QuotationFeedbackPage />
            </Nav.Provider>
          </MistRoot>
        </React.StrictMode>,
      ),
    );
  go.mockImplementation((view, id, extra) => {
    route = { view, id, ...extra };
    renderStrict();
  });

  // 1) recover() omits receipt.revision -> marks pending.expectedRevision (7) consumed -> next edit at stale 7 sends single-arg
  bridge.w.workspace = { id: "space-fb-r2", revision: 7 };
  bridge.w.pending = {
    workspaceId: "space-fb-r2",
    requestId: "fb-pend-1",
    expectedRevision: 7,
    kind: "command",
    command: { type: "market.quotation.feedback.add", payload: { quotationId: route.id } },
  };
  bridge.w.recover = vi.fn().mockImplementationOnce(async () => {
    bridge.w.pending = null;
    return { requestId: "fb-pend-1", result: { id: route.id, feedbackId: "fb-recovered" } };
  });
  renderStrict();
  await click("核对原请求");
  expect(bridge.w.recover).toHaveBeenCalledTimes(1);

  let resolveInFlight!: (v: unknown) => void;
  bridge.w.run
    .mockImplementationOnce(() => new Promise((res) => { resolveInFlight = res; }))
    .mockImplementationOnce(async (command: any) => {
      const r = applyMistCommand(bridge.w.state, command, ctx);
      bridge.w.state = r.state;
      return { requestId: "fb-after", revision: 13, result: r.result };
    });
  route = { view: "quotations", id: route.id, section: "feedback-new" };
  renderStrict();
  await facts();
  reasons();
  await click("下一步");
  await click("确认追加反馈");
  expect(bridge.w.run.mock.calls.at(-1)).toHaveLength(1);
  // In-flight workspace advances to 12 while stale receipt returns 10 -> must NOT regress below 12
  bridge.w.workspace = { id: "space-fb-r2", revision: 12 };
  renderStrict();
  await act(async () => {
    resolveInFlight({ requestId: "fb-fly", revision: 10, result: { id: route.id, feedbackId: "fb-fly-id" } });
  });

  // Next feedback must send 12 (not regressed 10)
  route = { view: "quotations", id: route.id, section: "feedback-new" };
  renderStrict();
  await facts();
  reasons();
  await click("下一步");
  await click("确认追加反馈");
  expect(bridge.w.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "market.quotation.feedback.add" }),
    { expectedRevision: 12 },
  );

  // 2) A->B->A stale rejection must not surface on returned A
  let rejectLate!: (e: Error) => void;
  bridge.w.workspace = { id: "space-fb-race-a", revision: 2 };
  bridge.w.run.mockImplementationOnce(() => new Promise((_, rej) => { rejectLate = rej; }));
  route = { view: "quotations", id: route.id, section: "feedback-new" };
  renderStrict();
  await facts();
  reasons();
  await click("下一步");
  await click("确认追加反馈");
  bridge.w.workspace = { id: "space-fb-race-b", revision: 5 };
  renderStrict();
  bridge.w.workspace = { id: "space-fb-race-a", revision: 3 };
  renderStrict();
  await act(async () => { rejectLate(new Error("公司A迟到反馈错误")); });
  expect(host.textContent).not.toContain("公司A迟到反馈错误");
});
