// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { getByLabelText, getByRole, getAllByRole, queryByRole } from "@testing-library/dom";
import {
  createMistState,
  applyMistCommand,
  type MistContext,
} from "../../../../../server/src/shared/mistWorkspace";
import { MistRoot } from "../../../../../components/mist";
import { ensureEnglishCatalogue, setInterfaceLanguage } from "../../../../../services/interfaceLanguage";
import { PageNavigationGuardContext, usePageNavigationController } from "../../../../../components/mist/pageNavigation";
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
function field(name: string, value: string) {
  const e = getByLabelText(host, name) as HTMLInputElement;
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
async function click(name: string) {
  await act(async () =>
    getAllByRole(host, "button", { name, exact: true })[0].click(),
  );
}
async function fill() {
  field("适用规格", "软件验收 150cm");
  field("来源日期", "2026-10-14");
  field("来源供应商", bridge.w.state.market.suppliers[0].id);
  field("供应商成品单价", "10");
  field("来源交付与费用包含条件", "软件验收 FOB 包含加工包装，不含运输");
  field("成本来源依据", "软件验收，非真实成本");
  await click("下一步");
  field("目标百分比", "25");
  field("人工拟报价", "14");
  field("本次报价策略依据", "本次软件验收人工策略，不按客户体量固定加成");
}
beforeEach(() => {
  let n = 0;
  ctx = {
    id: () => `quote-cost-ui-${++n}`,
    now: "2026-10-14T08:00:00.000Z",
    actorName: "软件验收",
    actorId: "sales",
    authority: { supplier: {}, businessReviewerId: "reviewer" },
  };
  const state = createMistState(ctx, "demo");
  const quote = state.market.quotations.find((q) => q.code === "QT-26-005")!;
  quote.status = "Draft";
  quote.approval = null;
  quote.convertedOrderId = null;
  route = {
    view: "quotations",
    id: quote.id,
    section: "costing:" + quote.lines[0].id,
  };
  bridge.w = {
    state,
    workspace: { id: "space" },
    loading: false,
    saving: false,
    error: "",
    pending: null,
    refresh: vi.fn(),
    recover: vi.fn(),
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
});
it("enters exact line from quote detail and returns to exact quote", async () => {
  const line = q().lines[0];
  route.section = undefined;
  route.detail = "full";
  render();
  await click("条目核算");
  expect(go).toHaveBeenLastCalledWith("quotations", q().id, {
    section: "costing:" + line.id,
  });
  expect(host.textContent).toContain("报价条目核算");
  expect(host.querySelector('.mist-wizard')!.contains(document.activeElement)).toBe(true);
  await click("返回报价");
  expect(go).toHaveBeenLastCalledWith("quotations", q().id, { detail: "full" });
});
it('focuses a new costing opened after a fresh readonly snapshot load without changing that snapshot',async()=>{
  render();await fill();await click('下一步');await click('保存核算');const original=structuredClone(q().costingSnapshots),writes=bridge.w.run.mock.calls.length;
  act(()=>root.unmount());root=createRoot(host);render();expect(host.querySelector('.mist-wizard')).toBeNull();await click('新建核算');expect(host.querySelector('.mist-wizard')!.contains(document.activeElement)).toBe(true);expect(q().costingSnapshots).toEqual(original);expect(bridge.w.run).toHaveBeenCalledTimes(writes);
});
it("freezes sources without silently applying selling price, then exports only exact line snapshots", async () => {
  const original = structuredClone(q()),
    otherOrders = structuredClone(bridge.w.state.orders);
  render();
  await fill();
  await click("下一步");
  expect(host.textContent).toContain("12.50");
  expect(
    (
      getByLabelText(
        host,
        "我确认将人工拟报价写入这条报价行",
      ) as HTMLInputElement
    ).checked,
  ).toBe(false);
  await click("保存核算");
  expect(q().lines[0].price).toBe(original.lines[0].price);
  expect(q().lines[0].cost).toBe("10.0000");
  expect(q().costingSnapshots).toHaveLength(1);
  expect(bridge.w.state.orders).toEqual(otherOrders);
  expect(host.textContent).toContain("核算记录");
  await click("导出本条目核算");
  expect(bridge.csv.mock.calls[0][2]).toHaveLength(1);
});
it("distinguishes target gross margin and applies only manually selected quote price", async () => {
  render();
  await fill();
  field("利润计算方式", "margin");
  await click("下一步");
  expect(host.textContent).toContain("13.33");
  act(() =>
    (
      getByLabelText(
        host,
        "我确认将人工拟报价写入这条报价行",
      ) as HTMLInputElement
    ).click(),
  );
  await click("保存核算");
  expect(q().lines[0].price).toBe("14.00");
  expect(q().requiresApproval).toBe(true);
  expect(q().status).toBe("Draft");
});
it("supports manual professional breakdown without a supplier base and explicit quantities", async () => {
  render();
  field("核算路径", "breakdown");
  field("适用规格", "测试成衣/件");
  field("来源日期", "2026-10-14");
  field("来源交付与费用包含条件", "同币种，每件耗用");
  field("成本来源依据", "人工来源");
  await click("增加成本项");
  field("成本1类型", "fabric");
  field("成本1名称", "测试面料");
  field("成本1用量", "2");
  field("成本1单位", "米");
  field("成本1损耗", "10");
  field("成本1单价", "3");
  field("成本1依据", "软件验收");
  await click("下一步");
  field("目标百分比", "20");
  field("本次报价策略依据", "软件验收本次交易");
  await click("下一步");
  expect(host.textContent).toContain("6.6000");
  await click("保存核算");
  expect(q().costingSnapshots[0].input.mode).toBe("breakdown");
  expect(q().costingSnapshots[0].supplier).toBeNull();
});
it("rejects missing explicit figures and preserves draft", async () => {
  render();
  await fill();
  field("目标百分比", "");
  await click("下一步");
  expect(host.textContent).toContain("核算未完成");
  expect(bridge.w.run).not.toHaveBeenCalled();
  expect(
    (getByLabelText(host, "本次报价策略依据") as HTMLTextAreaElement).value,
  ).toContain("人工策略");
});
it("a different cost unit needs a unit conversion before it can be saved in the quote unit", async () => {
  render();
  field("成本计价单位", "公斤");
  // 缺单位换算时第 1 步不放行。
  field("适用规格", "软件验收 150cm");
  field("来源日期", "2026-10-14");
  field("来源供应商", bridge.w.state.market.suppliers[0].id);
  field("供应商成品单价", "10");
  field("来源交付与费用包含条件", "软件验收 FOB 包含加工包装，不含运输");
  field("成本来源依据", "软件验收，非真实成本");
  await click("下一步");
  expect(getByLabelText(host, "适用规格")).toBeTruthy();
  field("单位换算系数", "0.5");
  field("折算依据", "软件验收：每计价单位 0.5 公斤");
  await fill();
  await click("下一步");
  await click("保存核算");
  expect(q().costingSnapshots).toHaveLength(1);
  expect(q().costingSnapshots[0].input.conversion).toMatchObject({ unitFactor: "0.500000" });
  expect(q().lines[0].cost).toBe("5.0000");
});
it("does not treat incomplete receipt as success", async () => {
  bridge.w.run.mockResolvedValue({ result: { id: route.id } });
  render();
  await fill();
  await click("下一步");
  await click("保存核算");
  expect(host.textContent).toContain("回执缺少准确核算快照");
  expect(getByRole(host, "button", { name: "保存核算" })).toBeTruthy();
});
it("same-tick duplicate save is locked while the exact request is in flight", async () => {
  let resolve: any;
  bridge.w.run.mockImplementation(() => new Promise((r) => (resolve = r)));
  render();
  await fill();
  await click("下一步");
  const b = getByRole(host, "button", { name: "保存核算" });
  act(() => {
    b.click();
    b.click();
  });
  expect(bridge.w.run).toHaveBeenCalledTimes(1);
  await act(async () =>
    resolve({
      result: { id: route.id, lineId: q().lines[0].id, snapshotId: "test" },
    }),
  );
});
it("rejects optimistic stale commercial terms without rerunning or discarding input", async () => {
  render();
  await fill();
  await click("下一步");
  q().paymentTerms = "changed after draft";
  render();
  await click("保存核算");
  expect(host.textContent).toContain("已变化");
  expect(bridge.w.run).not.toHaveBeenCalled();
});
it("does not manufacture snapshots or another line for a missing exact target", () => {
  route.section = "costing:foreign";
  render();
  expect(host.textContent).toContain("未找到指定报价条目");
  expect(host.textContent).not.toContain("供应商成品单价");
  expect(bridge.w.run).not.toHaveBeenCalled();
});
it.each(['line','history'])('distinguishes an unread costing %s source from an absent record',kind=>{
 if(kind==='history')route.section='cost-history';bridge.w.state=null;bridge.w.error='读取失败';render();expect(host.textContent).toContain('报价资料未读取');expect(host.textContent).not.toContain('未找到指定报价条目');expect(host.textContent).not.toContain('本报价尚无核算历史');if(kind==='history')expect(host.textContent).toContain('报价核算历史');expect(bridge.w.run).not.toHaveBeenCalled();
});
it("keeps sent quote or unauthorized role read-only", () => {
  q().status = "Sent";
  render();
  expect(host.textContent).toContain("本版本只读");
  expect(host.querySelector("input")).toBeNull();
  q().status = "Draft";
  bridge.write = false;
  render();
  expect(host.textContent).toContain("没有报价写权限");
  expect(bridge.w.run).not.toHaveBeenCalled();
});
it("recovers original pending request, never repeats a save, and rejects unrelated receipt", async () => {
  bridge.w.pending = { requestId: "original" };
  bridge.w.recover.mockResolvedValue({
    result: { id: "other", snapshotId: "wrong", lineId: "wrong" },
  });
  render();
  expect(
    (getByRole(host, "button", { name: "下一步" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  await click("核对原请求");
  expect(bridge.w.recover).toHaveBeenCalledTimes(1);
  expect(bridge.w.run).not.toHaveBeenCalled();
  expect(host.textContent).toContain("不属于当前报价条目");
});
it("late response from another workspace cannot replace current draft", async () => {
  let reject: any;
  bridge.w.run.mockImplementation(() => new Promise((_, r) => (reject = r)));
  render();
  await fill();
  await click("下一步");
  act(() => getByRole(host, "button", { name: "保存核算" }).click());
  bridge.w.workspace = { id: "other-space" };
  render();
  expect(
    (getByLabelText(host, "成本来源依据") as HTMLTextAreaElement).value,
  ).toBe("");
  await act(async () => reject(Error("OLD RESPONSE")));
  expect(host.textContent).not.toContain("OLD RESPONSE");
  expect(host.textContent).not.toContain("核算记录");
});
it("copies immutable latest input into a new draft and never overwrites previous snapshot", async () => {
  render();
  await fill();
  await click("下一步");
  await click("保存核算");
  const first = structuredClone(q().costingSnapshots[0]);
  await click("新建核算");
  field("供应商成品单价", "20");
  await click("下一步");
  await click("下一步");
  await click("保存核算");
  expect(q().costingSnapshots).toHaveLength(2);
  expect(q().costingSnapshots[0]).toEqual(first);
  expect(q().costingSnapshots[1].result.cost).toBe("20.0000");
});

it("retains a read-only history route and stable line ids after ordinary quote editing", async () => {
  render();
  await fill();
  await click("下一步");
  await click("保存核算");
  const old = structuredClone(q().costingSnapshots[0]),
    quote = q();
  const changed = applyMistCommand(
    bridge.w.state,
    {
      type: "market.quotation.save",
      payload: {
        id: quote.id,
        input: {
          customerId: quote.customerId,
          currency: quote.currency,
          season: quote.season,
          validUntil: quote.validUntil,
          deliveryTerms: quote.deliveryTerms,
          paymentTerms: quote.paymentTerms,
          lines: quote.lines,
        },
      },
    },
    ctx,
  );
  bridge.w.state = changed.state;
  route.section = undefined;
  route.detail = "full";
  render();
  await click("查看全部核算历史");
  expect(go).toHaveBeenLastCalledWith("quotations", quote.id, {
    section: "cost-history",
  });
  expect(host.textContent).toContain("报价核算历史");
  const history=host.querySelector(`[data-cost-snapshot="${old.id}"]`);
  expect(history).not.toBeNull();expect(history!.textContent).toContain(old.target.line.style);expect(history!.textContent).toContain(old.result.cost);
  expect(host.querySelector("input")).toBeNull();
  expect(q().lines[0].id).toBe(old.lineId);
  expect(q().costingSnapshots[0]).toEqual(old);
});

it("manually confirms historical evidence without importing its price, then exports the frozen source", async () => {
  render();
  await fill();
  const select = getByLabelText(host, "本次历史依据") as HTMLSelectElement;
  const option = Array.from(select.options).find(
    (o) => o.value && o.textContent?.includes("QT-26-003"),
  )!;
  expect(option).toBeDefined();
  field("本次历史依据", option.value);
  await click("下一步");
  expect(host.textContent).toContain("请确认历史条件");
  field("采用理由与差异处理", "软件验收人工对照：数量规格不同，价格不直接沿用");
  const check = getByRole(host, "checkbox", {
    name: "我已人工核对历史条件及未知项，确认仅作为本次依据",
  });
  act(() => check.click());
  await click("下一步");
  expect(host.textContent).toContain("软件验收人工对照");
  await click("保存核算");
  const evidence = q().costingSnapshots?.at(-1)?.historyEvidence;
  expect(evidence?.source.quoteCode).toBe("QT-26-003");
  expect(q().lines[0].price).not.toBe("14.00");
  expect(host.textContent).toContain("人工确认的历史依据");
  await click("导出本条目核算");
  expect(JSON.stringify(bridge.csv.mock.calls)).toContain(
    "quote-history-evidence-v1",
  );
  await click("新建核算");
  await click("下一步");
  expect(
    (getByLabelText(host, "本次历史依据") as HTMLSelectElement).value,
  ).toBe("");
});
it("source changes after selection cannot be frozen silently", async () => {
  render();
  await fill();
  const select = getByLabelText(host, "本次历史依据") as HTMLSelectElement;
  const option = Array.from(select.options).find((o) => o.value)!;
  field("本次历史依据", option.value);
  field("采用理由与差异处理", "软件验收核对");
  act(() =>
    getByRole(host, "checkbox", {
      name: "我已人工核对历史条件及未知项，确认仅作为本次依据",
    }).click(),
  );
  const [qid] = JSON.parse(option.value);
  bridge.w.state.market.quotations.find(
    (x: any) => x.id === qid,
  ).responseEvidence = "new";
  render();
  expect(host.textContent).toContain("原历史依据已变化");
  await click("下一步");
  expect(host.textContent).toContain("请重新选择并核对历史依据");
  expect(bridge.w.run).not.toHaveBeenCalled();
});

it("separates line-only fees, requires ownership, freezes allocation and exports the full original inputs", async () => {
  render();
  await click("增加成本项");
  field("成本1计入范围", "per_line");
  field("成本1名称", "软件验收本行整笔运费");
  field("成本1用量", "1");
  field("成本1单位", "票");
  field("成本1单价", "100");
  field("成本1依据", "软件验收：仅本行承担，其他报价行不重复计入");
  act(() =>
    getByRole(host, "checkbox", {
      name: "已确认第1项不包含在供应商成品价中",
    }).click(),
  );
  field("适用规格", "软件验收 150cm");
  field("来源日期", "2026-10-14");
  field("来源供应商", bridge.w.state.market.suppliers[0].id);
  field("供应商成品单价", "10");
  field("来源交付与费用包含条件", "软件验收：包装已含，整笔运费未含");
  field("成本来源依据", "软件验收，不是真实成本");
  await click("下一步");
  expect(host.textContent).toContain("须确认整笔费用仅归属本报价行");
  act(() =>
    getByRole(host, "checkbox", {
      name: "已确认第1项整笔费用仅归属本报价行，未重复计入其他行",
    }).click(),
  );
  await fill();
  await click("下一步");
  expect(host.textContent).toContain("本报价行整笔费用分摊");
  await click("保存核算");
  const snap = q().costingSnapshots!.at(-1)!;
  expect(snap.modelVersion).toBe("quote-cost-line-allocation-v3");
  expect(snap.result.allocation).toEqual({
    quantity: "1200.0000",
    total: "100.0000",
    unitCost: "0.0833",
  });
  expect(snap.result.cost).toBe("10.0833");
  expect(snap.appliedPrice).toBe(false);
  await click("导出本条目核算");
  expect(JSON.stringify(bridge.csv.mock.calls)).toContain("lineAmount");
  expect(host.textContent).toContain("100.0000");
  expect(host.textContent).toContain("软件验收本行整笔运费");
  await click("新建核算");
  expect(
    (
      getByRole(host, "checkbox", {
        name: "已确认第1项整笔费用仅归属本报价行，未重复计入其他行",
      }) as HTMLInputElement
    ).checked,
  ).toBe(false);
  expect(
    (getByLabelText(host, "成本1计入范围") as HTMLSelectElement).value,
  ).toBe("per_line");
});
it("leaves the previous per-unit formula unchanged when the scope is omitted", async () => {
  render();
  await click("增加成本项");
  expect(
    (getByLabelText(host, "成本1计入范围") as HTMLSelectElement).value,
  ).toBe("per_unit");
  field("成本1名称", "软件验收每件包装");
  field("成本1用量", "1");
  field("成本1单位", "个");
  field("成本1单价", "2");
  field("成本1依据", "软件验收按件包装");
  act(() =>
    getByRole(host, "checkbox", {
      name: "已确认第1项不包含在供应商成品价中",
    }).click(),
  );
  await fill();
  await click("下一步");
  await click("保存核算");
  expect(q().costingSnapshots!.at(-1)!.modelVersion).toBe("quote-cost-v3");
  expect(q().costingSnapshots!.at(-1)!.result.cost).toBe("12.0000");
  expect(q().costingSnapshots!.at(-1)!.result.allocation).toBeUndefined();
});

it("unsaved guard stays inactive in readonly mode, allows clean/reverted edit exits, and blocks dirty back/cancel/navigation/beforeunload", async () => {
  const Page = MARKET_PAGES.quotations;
  let navAttempt: ((fn: () => void) => void) | undefined;
  function Guarded() {
    const nav = usePageNavigationController();
    navAttempt = nav.attempt;
    return (
      <MistRoot>
        <PageNavigationGuardContext.Provider value={nav.register}>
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
        </PageNavigationGuardContext.Provider>
      </MistRoot>
    );
  }
  const renderGuarded = () => act(() => root.render(<Guarded />));
  renderGuarded();

  // Initial clean editing state: beforeunload and back do not prompt
  const cleanUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(cleanUnload);
  expect(cleanUnload.defaultPrevented).toBe(false);
  const cleanNav = vi.fn();
  await act(async () => navAttempt!(cleanNav));
  expect(cleanNav).toHaveBeenCalledTimes(1);

  // Edit BOM component + FX rate then revert -> clean again
  await click("增加成本项");
  field("成本1名称", "临时包装");
  const dirtyUnload1 = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(dirtyUnload1);
  expect(dirtyUnload1.defaultPrevented).toBe(true);
  await click("移除此成本项");
  const revertedUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(revertedUnload);
  expect(revertedUnload.defaultPrevented).toBe(false);

  // Dirty via FX conversion -> blocks back() and in-app navigation, then stays on continue
  const origCurrency = (getByLabelText(host, "成本币种") as HTMLInputElement).value;
  field("成本币种", origCurrency === "USD" ? "CNY" : "USD");
  field("折算汇率", "7.2");
  field("折算依据", "中国银行牌价");
  await click("返回报价");
  let guardDlg = getByRole(document.body, "dialog", { name: "离开此页面？" });
  expect(go).not.toHaveBeenCalled();
  await act(async () => getByRole(guardDlg, "button", { name: "继续编辑" }).click());
  expect((getByLabelText(host, "折算汇率") as HTMLInputElement).value).toBe("7.2");

  const blockedNav = vi.fn();
  await act(async () => navAttempt!(blockedNav));
  expect(blockedNav).not.toHaveBeenCalled();
  guardDlg = getByRole(document.body, "dialog", { name: "离开此页面？" });
  await act(async () => getByRole(guardDlg, "button", { name: "继续编辑" }).click());

  // Revert currency back to quote currency -> clean and can save a real snapshot
  field("成本币种", origCurrency);
  const prevRun = bridge.w.run;
  bridge.w.run = vi.fn(async (command) => {
    const r = applyMistCommand(bridge.w.state, command, ctx);
    bridge.w.state = r.state;
    renderGuarded();
    return r;
  });
  await fill();
  await click("下一步");
  await click("保存核算");
  expect(queryByRole(document.body, "dialog", { name: "离开此页面？" })).toBeNull();
  expect(host.querySelector(".mist-wizard")).toBeNull();

  // Readonly snapshot mode: never guards
  const roUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(roUnload);
  expect(roUnload.defaultPrevented).toBe(false);

  // Enter editing from existing snapshot -> clean cancel exits immediately
  await click("新建核算");
  expect(host.querySelector(".mist-wizard")).not.toBeNull();
  await click("取消");
  expect(queryByRole(document.body, "dialog", { name: "离开此页面？" })).toBeNull();
  expect(host.querySelector(".mist-wizard")).toBeNull();

  // Enter editing again, modify strategy -> cancel prompts, discard returns to readonly mode
  await click("新建核算");
  await click("下一步");
  field("目标百分比", "35");
  await click("取消");
  guardDlg = getByRole(document.body, "dialog", { name: "离开此页面？" });
  await act(async () => getByRole(guardDlg, "button", { name: "放弃更改离开" }).click());
  expect(host.querySelector(".mist-wizard")).toBeNull();
  const afterDiscardUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(afterDiscardUnload);
  expect(afterDiscardUnload.defaultPrevented).toBe(false);
  bridge.w.run = prevRun;
});

it("restores unsaved guard when costing save fails and releases it on subsequent success", async () => {
  const Page = MARKET_PAGES.quotations;
  let navAttempt: ((fn: () => void) => void) | undefined;
  function Guarded() {
    const nav = usePageNavigationController();
    navAttempt = nav.attempt;
    return (
      <MistRoot>
        <PageNavigationGuardContext.Provider value={nav.register}>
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
        </PageNavigationGuardContext.Provider>
      </MistRoot>
    );
  }
  const renderGuarded = () => act(() => root.render(<Guarded />));
  renderGuarded();

  await fill();
  await click("下一步");

  // Save fails -> restore() keeps guard active
  bridge.w.run = vi.fn().mockRejectedValueOnce(new Error("核算保存失败，请重试"));
  await click("保存核算");
  expect(host.textContent).toContain("核算保存失败，请重试");
  const failUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(failUnload);
  expect(failUnload.defaultPrevented).toBe(true);
  const blockedNav = vi.fn();
  await act(async () => navAttempt!(blockedNav));
  expect(blockedNav).not.toHaveBeenCalled();
  await act(async () =>
    getByRole(getByRole(document.body, "dialog", { name: "离开此页面？" }), "button", { name: "继续编辑" }).click(),
  );

  // Save succeeds -> release() exits editing without prompting
  bridge.w.run = vi.fn(async (command) => {
    const r = applyMistCommand(bridge.w.state, command, ctx);
    bridge.w.state = r.state;
    renderGuarded();
    return r;
  });
  await click("保存核算");
  expect(host.querySelector(".mist-wizard")).toBeNull();
  expect(queryByRole(document.body, "dialog", { name: "离开此页面？" })).toBeNull();
  const okUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(okUnload);
  expect(okUnload.defaultPrevented).toBe(false);
  go.mockReset();
  await click("返回报价");
  expect(go).toHaveBeenCalledWith("quotations", q().id, { detail: "full" });
});

it("W27: hydrates target origin, draft fields and clean unsaved baseline after cold load (state=null -> loaded) so 3-step costing saves without deadlock", async () => {
  const loadedState = bridge.w.state;
  const targetQuote = loadedState.market.quotations.find((x: any) => x.id === route.id)!;
  const targetLine = targetQuote.lines[0];

  // 1) Cold start with state === null
  bridge.w = { ...bridge.w, state: null, loading: true };
  render();
  expect(host.textContent).toContain("正在读取准确条目");
  expect(host.querySelector(".mist-wizard")).toBeNull();

  // 2) Workspace finishes loading (same workspace id, route unchanged)
  bridge.w = { ...bridge.w, state: loadedState, loading: false };
  render();

  expect(host.querySelector(".mist-wizard")).not.toBeNull();
  expect((getByLabelText(host, "成本币种") as HTMLInputElement).value).toBe(targetQuote.currency);
  expect((getByLabelText(host, "成本计价单位") as HTMLInputElement).value).toBe(targetLine.unit);
  // Freshly hydrated form must be clean (no false unsaved prompt)
  const cleanUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(cleanUnload);
  expect(cleanUnload.defaultPrevented).toBe(false);

  // 3) Fill all 3 steps and save -> succeeds without hitting origin !== quotationCostingTarget deadlock
  await fill();
  await click("下一步");
  await click("保存核算");
  expect(host.textContent).not.toContain("报价条目或商业条件已变化");
  expect(bridge.w.run).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "market.quotation.costing.save",
      payload: expect.objectContaining({
        quotationId: targetQuote.id,
        lineId: targetLine.id,
        expectedTarget: expect.stringContaining(targetLine.id),
      }),
    }),
  );
  expect(q().costingSnapshots?.length).toBeGreaterThan(0);
  expect(host.querySelector(".mist-wizard")).toBeNull();
});

it("W27: preserves readonly snapshot view on cold load when snapshots exist and still blocks stale-target saves after hydration", async () => {
  // First create a real snapshot so the line has an existing snapshot
  render();
  await fill();
  await click("下一步");
  await click("保存核算");
  const stateWithSnapshot = bridge.w.state;
  expect(stateWithSnapshot.market.quotations.find((x: any) => x.id === route.id)!.costingSnapshots.length).toBe(1);

  // Remount cold with state=null -> loaded
  act(() => root.unmount());
  root = createRoot(host);
  bridge.w = { ...bridge.w, state: null, loading: true };
  render();
  expect(host.textContent).toContain("正在读取准确条目");

  bridge.w = { ...bridge.w, state: stateWithSnapshot, loading: false };
  render();
  // Must stay in readonly snapshot browsing mode (not stuck in blank edit mode)
  expect(host.querySelector(".mist-wizard")).toBeNull();
  expect(getByRole(host, "button", { name: "新建核算" })).toBeTruthy();

  // Start new costing, then simulate remote target change -> stale-target guard must still fire
  await click("新建核算");
  await fill();
  await click("下一步");
  const mutated = structuredClone(bridge.w.state);
  mutated.market.quotations.find((x: any) => x.id === route.id)!.lines[0].qty = "9999";
  bridge.w = { ...bridge.w, state: mutated };
  render();
  const callsBefore = bridge.w.run.mock.calls.length;
  await click("保存核算");
  expect(host.textContent).toContain("报价条目或商业条件已变化，请重新载入后核算");
  expect(bridge.w.run).toHaveBeenCalledTimes(callsBefore);
});

it("W68: renders step indicator cleanly without calling uiText on a number and guards null calculation fields", async () => {
  render();
  expect(host.textContent).toContain("第1/3步");
  await fill();
  expect(host.textContent).toContain("第2/3步");
  await click("下一步");
  expect(host.textContent).toContain("第3/3步");
  expect(host.textContent).not.toContain("undefined USD");
  expect(host.textContent).not.toContain("undefined%");

  // 退回第 2 步清空拟报价验证无效时不会出现 undefined USD / undefined%
  await click("上一步");
  field("目标百分比", "abc");
  expect(host.textContent).not.toContain("undefined USD");
  expect(host.textContent).not.toContain("undefined%");
});

it("W122: resets busy lock across route switches and workspace switches so buttons never stay permanently disabled", async () => {
  let resolve!: (v: any) => void;
  bridge.w.run.mockImplementation(() => new Promise((r) => (resolve = r)));
  render();
  await fill();
  await click("下一步");

  const originalRoute = { ...route };
  const saveBtn = () => getByRole(host, "button", { name: "保存核算" }) as HTMLButtonElement;
  expect(saveBtn().disabled).toBe(false);
  act(() => {
    saveBtn().click();
  });
  expect(saveBtn().disabled).toBe(true);

  // Switch away to cost-history while save is still in flight, then switch back to the exact costing route
  route = { ...originalRoute, section: "cost-history" };
  render();
  route = originalRoute;
  render();

  // After returning, form resets and buttons are NOT locked by stale route-draft busy state
  expect((getByRole(host, "button", { name: "下一步" }) as HTMLButtonElement).disabled).toBe(false);

  // Even after the old in-flight promise settles, nothing locks
  await act(async () =>
    resolve({
      result: { id: route.id, lineId: q().lines[0].id, snapshotId: "late-snap" },
    }),
  );
  expect((getByRole(host, "button", { name: "下一步" }) as HTMLButtonElement).disabled).toBe(false);

  // Workspace switch while save is still in flight also clears busy
  let resolveWs!: (v: any) => void;
  bridge.w.run.mockImplementation(() => new Promise((r) => (resolveWs = r)));
  await fill();
  await click("下一步");
  act(() => {
    saveBtn().click();
  });
  expect(saveBtn().disabled).toBe(true);
  bridge.w = { ...bridge.w, workspace: { id: "other-workspace" } };
  render();
  expect((getByRole(host, "button", { name: "下一步" }) as HTMLButtonElement).disabled).toBe(false);
  await act(async () => resolveWs({ result: { id: route.id, lineId: q().lines[0].id, snapshotId: "ws-snap" } }));
});

it("W122: stale T1 settling after W1 -> W2 -> W1 cannot unlock or overwrite active T2", async () => {
  const deferred = () => {
    let resolve!: (v: any) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<any>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const saveBtn = () => getByRole(host, "button", { name: "保存核算" }) as HTMLButtonElement;

  // Case A: stale T1 rejects after T2 starts on W1
  const t1 = deferred();
  const t2 = deferred();
  bridge.w.workspace = { id: "W1" };
  bridge.w.run.mockReturnValueOnce(t1.promise).mockReturnValueOnce(t2.promise);
  render();
  await fill();
  await click("下一步");
  act(() => saveBtn().click());
  expect(saveBtn().disabled).toBe(true);

  // W1 -> W2 -> W1
  bridge.w = { ...bridge.w, workspace: { id: "W2" } };
  render();
  bridge.w = { ...bridge.w, workspace: { id: "W1" } };
  render();
  await fill();
  await click("下一步");
  act(() => saveBtn().click());
  expect(saveBtn().disabled).toBe(true);

  // Old T1 rejects -> must NOT unlock T2, show old error, or affect wizard
  await act(async () => {
    t1.reject(new Error("OLD_T1_ERR"));
    await t1.promise.catch(() => {});
  });
  expect(saveBtn().disabled).toBe(true);
  expect(host.textContent).not.toContain("OLD_T1_ERR");
  expect(host.querySelector(".mist-wizard")).not.toBeNull();

  // T2 resolves -> completes cleanly and unlocks
  await act(async () => {
    t2.resolve({ result: { id: route.id, lineId: q().lines[0].id, snapshotId: "t2-snap" } });
  });
  expect(host.querySelector(".mist-wizard")).toBeNull();

  // Case B: stale T3 resolves after T4 starts on W1 -> must NOT exit editing or unlock T4
  const t3 = deferred();
  const t4 = deferred();
  bridge.w.run.mockReturnValueOnce(t3.promise).mockReturnValueOnce(t4.promise);
  await click("新建核算");
  await fill();
  await click("下一步");
  act(() => saveBtn().click());
  expect(saveBtn().disabled).toBe(true);

  bridge.w = { ...bridge.w, workspace: { id: "W2" } };
  render();
  bridge.w = { ...bridge.w, workspace: { id: "W1" } };
  render();
  await fill();
  await click("下一步");
  act(() => saveBtn().click());
  expect(saveBtn().disabled).toBe(true);

  await act(async () => {
    t3.resolve({ result: { id: route.id, lineId: q().lines[0].id, snapshotId: "t3-snap" } });
  });
  expect(host.querySelector(".mist-wizard")).not.toBeNull();
  expect(saveBtn().disabled).toBe(true);

  await act(async () => {
    t4.resolve({ result: { id: route.id, lineId: q().lines[0].id, snapshotId: "t4-snap" } });
  });
  expect(host.querySelector(".mist-wizard")).toBeNull();
});

it("W122: re-renders QuotationCostingPage and Snapshot immediately when switching to en-US", async () => {
  try {
    render();
    await click("增加成本项");
    field("成本1计入范围", "per_line");
    field("成本1名称", "本行运费");
    field("成本1用量", "1");
    field("成本1单位", "票");
    field("成本1单价", "100");
    field("成本1依据", "仅本行");
    act(() =>
      getByRole(host, "checkbox", {
        name: "已确认第1项不包含在供应商成品价中",
      }).click(),
    );
    act(() =>
      getByRole(host, "checkbox", {
        name: "已确认第1项整笔费用仅归属本报价行，未重复计入其他行",
      }).click(),
    );
    await fill();
    await click("下一步");
    await click("保存核算");
    expect(host.textContent).toContain("核算记录");
    expect(host.textContent).toContain("整笔合计");

    await act(async () => {
      setInterfaceLanguage("en-US");
      await ensureEnglishCatalogue();
    });

    // Live re-render without remounting translates both page and Snapshot
    expect(host.textContent).toContain("Quotation Entry Accounting");
    expect(host.textContent).toContain("Costing record");
    expect(host.textContent).toContain("Total sum");
    expect(host.textContent).toContain("÷ Quoted quantity for this line");
    expect(host.textContent).toContain("= Unit allocation");
    expect(host.textContent).toContain("Source Date / Validity");
    expect(host.textContent).toContain("Source Supplier");

    // Step indicator & wizard aria-label render cleanly in en-US with no Chinese step text
    await click("Create New Accounting");
    const wizard = host.querySelector(".mist-wizard")!;
    expect(wizard.getAttribute("aria-label")).toMatch(/^Step 1 · /);
    expect(wizard.getAttribute("aria-label")).not.toMatch(/第|步/);
    expect(host.textContent).toContain("Step 1/3");
    expect(host.textContent).not.toMatch(/第\d+\/3步/);
  } finally {
    act(() => {
      setInterfaceLanguage("zh-CN");
    });
    localStorage.removeItem("bambook.device.locale");
  }
});

it("W122 LocalePack: renders Snapshot, componentEvidence, conversion, and kinds in en-US with zero Chinese remnants", async () => {
  const HAS_ZH = /[\u4e00-\u9fff]/;
  try {
    const qObj = q();
    const line = qObj.lines[0];
    line.style = "ST-EN-1";
    line.name = "Wool Coat";
    qObj.deliveryTerms = "FOB Shanghai";
    qObj.paymentTerms = "T/T 30 days";
    ctx.actorName = "Alice";
    render();

    // Scenario A: supplier mode + per_line extra component + manual basis (no attachments)
    await click("增加成本项");
    field("成本1类型", "bank");
    field("成本1计入范围", "per_line");
    field("成本1名称", "Bank handling");
    field("成本1用量", "1");
    field("成本1单位", "票");
    field("成本1单价", "100");
    field("成本1依据", "Swift fee");
    act(() =>
      getByRole(host, "checkbox", {
        name: "已确认第1项不包含在供应商成品价中",
      }).click(),
    );
    act(() =>
      getByRole(host, "checkbox", {
        name: "已确认第1项整笔费用仅归属本报价行，未重复计入其他行",
      }).click(),
    );
    field("成本计价单位", "公斤");
    field("单位换算系数", "0.5");
    field("折算依据", "0.5 kg per pc");
    field("适用规格", "Spec 150cm");
    field("来源日期", "2026-10-14");
    field("来源供应商", bridge.w.state.market.suppliers[0].id);
    bridge.w.state.market.suppliers[0].name = "Supplier Alpha";
    field("供应商成品单价", "10");
    field("来源交付与费用包含条件", "FOB base excl. freight");
    field("成本来源依据", "Written quote");
    await click("下一步");
    field("目标百分比", "25");
    field("人工拟报价", "14");
    field("本次报价策略依据", "Target margin basis");
    await click("下一步");
    await click("保存核算");

    // Scenario B: breakdown mode + per_unit components covering yarn, weaving, cmt, packaging
    await click("新建核算");
    field("核算路径", "breakdown");
    field("成本计价单位", "件");
    const addDetailed = async (idx: number, kind: string, desc: string, qty: string, price: string, basis: string) => {
      await click("增加成本项");
      field(`成本${idx}类型`, kind);
      field(`成本${idx}名称`, desc);
      field(`成本${idx}用量`, qty);
      field(`成本${idx}单位`, "米");
      field(`成本${idx}损耗`, "5");
      field(`成本${idx}单价`, price);
      field(`成本${idx}依据`, basis);
    };
    await addDetailed(1, "yarn", "Merino yarn", "2", "3", "Mill sheet");
    await addDetailed(2, "weaving", "Twill weave", "1", "2", "Loom rate");
    await addDetailed(3, "cmt", "Cut sew", "1", "4", "CMT sheet");
    await addDetailed(4, "packaging", "Polybag", "1", "0.5", "Pack spec");
    field("适用规格", "Detailed spec");
    field("来源日期", "2026-10-14");
    field("来源交付与费用包含条件", "Same currency, per piece");
    field("成本来源依据", "Bottom-up sheet");
    await click("下一步");
    field("利润计算方式", "margin");
    field("目标百分比", "20");
    field("人工拟报价", "25");
    field("本次报价策略依据", "Detailed margin basis");
    await click("下一步");
    await click("保存核算");

    await act(async () => {
      setInterfaceLanguage("en-US");
      await ensureEnglishCatalogue();
    });

    const snaps = [...host.querySelectorAll("[data-cost-snapshot]")];
    expect(snaps).toHaveLength(2);
    const snapTexts = snaps.map((el) => el.textContent || "").join("\n");

    expect(snapTexts).toContain("Supplier finished-goods quote");
    expect(snapTexts).toContain("Detailed cost breakdown");
    expect(snapTexts).toContain("Suggested quote price");
    expect(snapTexts).toContain("Basis saved only; proposed price unchanged");
    expect(snapTexts).toContain("Target gross margin");
    expect(snapTexts).toContain("Supporting attachments");
    expect(snapTexts).toContain("No attachment selected; manual basis recorded");
    expect(snapTexts).toContain("Itemized breakdown; no finished-goods base price");
    expect(snapTexts).toContain("Breakdown mode; no supplier base quote");
    expect(snapTexts).toContain("Bank charges · Bank handling");
    expect(snapTexts).toContain("Yarn / raw material · Merino yarn");
    expect(snapTexts).toContain("Weaving · Twill weave");
    expect(snapTexts).toContain("CMT processing · Cut sew");
    expect(snapTexts).toContain("Packaging · Polybag");
    expect(snapTexts).toContain("Line total: 1.0000 shipments");
    expect(snapTexts).toContain("(FX ");
    expect(snapTexts).toContain("unit factor 0.500000; 0.5 kg per pc)");
    expect(snapTexts).toContain("allocated over");
    expect(snapTexts).toContain("unit cost");
    expect(snapTexts).toContain("Per pcs:");
    expect(snapTexts).toContain("loss 5.0000%");
    expect(HAS_ZH.test(snapTexts), `Unexpected Chinese in en-US Snapshots:\n${snapTexts}`).toBe(false);
  } finally {
    act(() => {
      setInterfaceLanguage("zh-CN");
    });
    localStorage.removeItem("bambook.device.locale");
  }
});

it("W124: renders non-empty shipments/pcs labels for CHARGE_UNITS and UNITS dropdowns in en-US", async () => {
  try {
    render();
    await click("增加成本项");
    await act(async () => {
      setInterfaceLanguage("en-US");
      await ensureEnglishCatalogue();
    });

    const unitSelect = () =>
      host.querySelector('select[aria-label="Cost 1 unit"]') as HTMLSelectElement;
    const scopeSelect = () =>
      host.querySelector('select[aria-label="Scope of cost 1 inclusion"]') as HTMLSelectElement;

    // Default per_unit uses UNITS: '个' must display 'pcs', never ''
    const unitOptions = [...unitSelect().options];
    const pcOption = unitOptions.find((o) => o.value === "个");
    expect(pcOption?.textContent).toBe("pcs");
    expect(unitOptions.filter((o) => o.value !== "").every((o) => o.textContent!.trim().length > 0)).toBe(true);

    // Switch scope to per_line -> uses CHARGE_UNITS: '票' must display 'shipments', never ''
    act(() => {
      scopeSelect().value = "per_line";
      scopeSelect().dispatchEvent(new Event("change", { bubbles: true }));
    });
    const chargeOptions = [...unitSelect().options];
    const shipmentOption = chargeOptions.find((o) => o.value === "票");
    expect(shipmentOption?.textContent).toBe("shipments");
    expect(chargeOptions.filter((o) => o.value !== "").every((o) => o.textContent!.trim().length > 0)).toBe(true);
  } finally {
    act(() => {
      setInterfaceLanguage("zh-CN");
    });
    localStorage.removeItem("bambook.device.locale");
  }
});

it("W147: dirty-locks expectedRevision (incl. 0), retains original on failure, re-syncs when reverted, and enforces monotonic/consumed", async () => {
  bridge.w.workspace = { id: "space-cost", revision: 0 };
  bridge.w.run
    .mockRejectedValueOnce(new Error("409 conflict"))
    .mockImplementationOnce(async (command: any) => {
      const r = applyMistCommand(bridge.w.state, command, ctx);
      bridge.w.state = r.state;
      return { requestId: "c1", revision: 3, result: r.result };
    })
    .mockImplementationOnce(async (command: any) => {
      const r = applyMistCommand(bridge.w.state, command, ctx);
      bridge.w.state = r.state;
      return { requestId: "c2", result: r.result };
    })
    .mockImplementationOnce(async (command: any) => {
      const r = applyMistCommand(bridge.w.state, command, ctx);
      bridge.w.state = r.state;
      return { requestId: "c3", revision: 4, result: r.result };
    })
    .mockImplementationOnce(async (command: any) => {
      const r = applyMistCommand(bridge.w.state, command, ctx);
      bridge.w.state = r.state;
      return { requestId: "c4", revision: 6, result: r.result };
    });

  // 1) Start clean at rev 0 -> edit makes form dirty and locks 0 -> background bump to 6 still sends 0
  render();
  await fill();
  bridge.w.workspace = { id: "space-cost", revision: 6 };
  render();
  await click("下一步");
  await click("保存核算");
  expect(bridge.w.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "market.quotation.costing.save" }),
    { expectedRevision: 0 },
  );
  // Failure keeps form dirty and retries with 0
  await click("保存核算");
  expect(bridge.w.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "market.quotation.costing.save" }),
    { expectedRevision: 0 },
  );

  // 2) Monotonic ack: receipt returned 3 while prop regresses to 1 -> next edit locks 3
  bridge.w.workspace = { id: "space-cost", revision: 1 };
  render();
  await click("新建核算");
  await fill();
  await click("下一步");
  await click("保存核算");
  expect(bridge.w.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "market.quotation.costing.save" }),
    { expectedRevision: 3 },
  );

  // 3) Previous save returned no revision -> consumed 3 suppresses stale <= 3 (single-arg call)
  bridge.w.workspace = { id: "space-cost", revision: 3 };
  render();
  await click("新建核算");
  await fill();
  await click("下一步");
  await click("保存核算");
  expect(bridge.w.run.mock.calls.at(-1)).toHaveLength(1);

  // 4) Revert-to-clean then bump strictly > 3 clears consumed and locks 5
  bridge.w.workspace = { id: "space-cost", revision: 3 };
  render();
  await click("新建核算");
  const origSpec = (getByLabelText(host, "适用规格") as HTMLInputElement).value;
  field("适用规格", "临时修改");
  field("适用规格", origSpec);
  bridge.w.workspace = { id: "space-cost", revision: 5 };
  render();
  await fill();
  await click("下一步");
  await click("保存核算");
  expect(bridge.w.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "market.quotation.costing.save" }),
    { expectedRevision: 5 },
  );
});

it("W147-R2: QuotationCostingPage accounts recover() receipt (incl. missing revision), keeps monotonic 12 vs 10, isolates A->B->A, and works in StrictMode", async () => {
  const Page = MARKET_PAGES.quotations;
  const renderStrict = () =>
    act(() =>
      root.render(
        <React.StrictMode>
          <MistRoot>
            <Nav.Provider value={{ route, go, theme: "light", toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
              <Page />
            </Nav.Provider>
          </MistRoot>
        </React.StrictMode>,
      ),
    );

  // 1) recover() omits receipt.revision -> marks pending.expectedRevision (7) as consumed -> next edit at stale 7 sends single-arg
  bridge.w.workspace = { id: "space-cost-r2", revision: 7 };
  bridge.w.pending = {
    workspaceId: "space-cost-r2",
    requestId: "pend-1",
    expectedRevision: 7,
    kind: "command",
    command: { type: "market.quotation.costing.save", payload: { quotationId: route.id, lineId: q().lines[0].id } },
  };
  bridge.w.recover = vi.fn().mockImplementationOnce(async () => {
    const r = applyMistCommand(bridge.w.state, {
      type: "market.quotation.costing.save",
      payload: {
        quotationId: route.id,
        lineId: q().lines[0].id,
        expectedTarget: (await import("../../../../../server/src/shared/mistQuotationCosting")).quotationCostingTarget(q(), q().lines[0]),
        input: {
          mode: "supplier",
          allocationQuantity: q().lines[0].qty,
          currency: q().currency,
          unit: q().lines[0].unit,
          sourceSpecification: "spec",
          supplierId: bridge.w.state.market.suppliers[0].id,
          supplierPrice: "10",
          sourceDate: "2026-10-14",
          sourceValidUntil: "",
          sourceTerms: "FOB",
          basis: "basis",
          fileIds: [],
          components: [],
          method: "markup",
          targetPercent: "25",
          strategyBasis: "strategy",
          proposedPrice: "14",
        },
        applyPrice: false,
      },
    }, ctx);
    bridge.w.state = r.state;
    bridge.w.pending = null;
    return { requestId: "pend-1", result: r.result };
  });
  renderStrict();
  await click("核对原请求");
  expect(bridge.w.recover).toHaveBeenCalledTimes(1);

  // Same stale revision 7 -> consumed suppresses expectedRevision (single-arg call)
  let resolveInFlight!: (v: unknown) => void;
  bridge.w.run
    .mockImplementationOnce(() => new Promise((res) => { resolveInFlight = res; }))
    .mockImplementationOnce(async (command: any) => {
      const r = applyMistCommand(bridge.w.state, command, ctx);
      bridge.w.state = r.state;
      return { requestId: "c-after", revision: 13, result: r.result };
    });
  await click("新建核算");
  await fill();
  await click("下一步");
  await click("保存核算");
  expect(bridge.w.run.mock.calls.at(-1)).toHaveLength(1);
  // In-flight workspace advances to 12 while stale receipt returns 10 -> must NOT regress below 12
  bridge.w.workspace = { id: "space-cost-r2", revision: 12 };
  renderStrict();
  await act(async () => {
    resolveInFlight({ requestId: "c-fly", revision: 10, result: { id: route.id, lineId: q().lines[0].id, snapshotId: "snap-fly" } });
  });

  // Next edit must send 12 (not regressed 10)
  await click("新建核算");
  await fill();
  await click("下一步");
  await click("保存核算");
  expect(bridge.w.run).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "market.quotation.costing.save" }),
    { expectedRevision: 12 },
  );

  // 2) A->B->A stale rejection must not surface on returned A
  let rejectLate!: (e: Error) => void;
  bridge.w.workspace = { id: "space-race-a", revision: 2 };
  bridge.w.run.mockImplementationOnce(() => new Promise((_, rej) => { rejectLate = rej; }));
  renderStrict();
  await click("新建核算");
  await fill();
  await click("下一步");
  await click("保存核算");
  bridge.w.workspace = { id: "space-race-b", revision: 5 };
  renderStrict();
  bridge.w.workspace = { id: "space-race-a", revision: 3 };
  renderStrict();
  await act(async () => { rejectLate(new Error("公司A迟到核算错误")); });
  expect(host.textContent).not.toContain("公司A迟到核算错误");
});

it("W178: preserves colliding supplier option label verbatim in en-US", async () => {
  const { uiText } = await import("../../../../../services/interfaceLanguage");
  const supplier = bridge.w.state.market.suppliers[0];
  supplier.name = "权限";
  try {
    await act(async () => {
      setInterfaceLanguage("en-US");
      await ensureEnglishCatalogue();
    });
    expect(uiText(`${supplier.code} · 权限`)).not.toBe(`${supplier.code} · 权限`);
    render();
    const option = [...host.querySelectorAll("option")].find(o => o.value === supplier.id)!;
    expect(option).toBeTruthy();
    expect(option.textContent).toBe(`${supplier.code} · 权限`);
  } finally {
    act(() => { setInterfaceLanguage("zh-CN"); });
    localStorage.removeItem("bambook.device.locale");
  }
});
