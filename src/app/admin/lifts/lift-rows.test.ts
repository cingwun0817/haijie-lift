// 自走車列表的顯示和搜尋：車號、出廠序號都列出，任一個都能搜尋；沒有車號的顯示「待查核」（#75）。
import { describe, expect, it } from "vitest";
import type { Lift } from "@/reservation/types";
import { filterLifts, liftActions, liftCodeText, liftMenuEntries, liftOptionLabel, liftsOnPage, matchesLiftKeyword } from "./lift-rows";

const a01: Lift = { id: 1, siteId: 1, serialNumber: "SN-2026-0001", code: "A-01", name: "一號車", note: "停在 B1", status: "available" };
const pending: Lift = { id: 2, siteId: 1, serialNumber: "SN-2026-0002", code: null, name: "新車", note: "", status: "available" };

describe("自走車列表", () => {
  it("沒有車號的車顯示「待查核」代替車號", () => {
    expect(liftCodeText(a01)).toBe("A-01");
    expect(liftCodeText(pending)).toBe("待查核");
  });

  it("可以用車號或出廠序號搜尋（不分大小寫、部分符合即可），也可以用廠區、名稱、備註", () => {
    expect(matchesLiftKeyword(a01, "北廠", "a-01")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "sn-2026-0001")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "0001")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "北廠")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "B1")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "0002")).toBe(false);
    expect(matchesLiftKeyword(pending, "北廠", "0002")).toBe(true);
  });

  it("搜尋「待查核」找得到沒有車號的車；空白的關鍵字不篩選", () => {
    expect(matchesLiftKeyword(pending, "北廠", "待查核")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "待查核")).toBe(false);
    expect(matchesLiftKeyword(a01, "北廠", "  ")).toBe(true);
  });

  it("下拉選單的選項同時寫出廠區、車號和出廠序號，選單的搜尋用車號或出廠序號都找得到", () => {
    expect(liftOptionLabel(a01, "北廠")).toBe("北廠 A-01（SN-2026-0001）");
    expect(liftOptionLabel(pending, "北廠")).toBe("北廠 待查核（SN-2026-0002）");
  });
});

describe("自走車列表的篩選", () => {
  const sites = [{ id: 2, name: "南廠" }, { id: 1, name: "北廠" }];
  const south: Lift = { id: 3, siteId: 2, serialNumber: "SN-2026-0003", code: "S-01", name: "南一", note: "", status: "maintenance" };
  const retired: Lift = { id: 4, siteId: 1, serialNumber: "SN-2026-0004", code: "A-02", name: "舊車", note: "", status: "retired" };
  const all = [a01, pending, south, retired];
  const ids = (l: Lift[]) => l.map((x) => x.id);

  it("廠區、狀態都是「全部」、關鍵字空白時不篩選，依廠區的順序排列", () => {
    expect(ids(filterLifts(all, sites, { siteId: "all", statuses: [], keyword: "" }))).toEqual([3, 1, 2, 4]);
  });

  it("依廠區篩選", () => {
    expect(ids(filterLifts(all, sites, { siteId: 1, statuses: [], keyword: "" }))).toEqual([1, 2, 4]);
  });

  it("依狀態篩選，可以同時選好幾個狀態", () => {
    expect(ids(filterLifts(all, sites, { siteId: "all", statuses: ["available"], keyword: "" }))).toEqual([1, 2]);
    expect(ids(filterLifts(all, sites, { siteId: "all", statuses: ["retired"], keyword: "" }))).toEqual([4]);
    expect(ids(filterLifts(all, sites, { siteId: "all", statuses: ["available", "maintenance"], keyword: "" }))).toEqual([3, 1, 2]);
  });

  it("廠區、狀態、關鍵字三者同時套用", () => {
    expect(ids(filterLifts(all, sites, { siteId: 1, statuses: ["available"], keyword: "待查核" }))).toEqual([2]);
    expect(ids(filterLifts(all, sites, { siteId: 2, statuses: ["available"], keyword: "" }))).toEqual([]);
  });
});

describe("自走車的操作項目", () => {
  it("可用的車：編輯、換廠區、設為維修中、除役", () => {
    expect(liftActions({ status: "available" })).toEqual([
      { kind: "edit" }, { kind: "move" }, { kind: "status", to: "maintenance" }, { kind: "status", to: "retired" },
    ]);
  });

  it("維修中的車：編輯、換廠區、解除維修中（改回可用）、除役", () => {
    expect(liftActions({ status: "maintenance" })).toEqual([
      { kind: "edit" }, { kind: "move" }, { kind: "status", to: "available" }, { kind: "status", to: "retired" },
    ]);
  });

  it("已除役的車只有編輯、換廠區，沒有狀態變更項目", () => {
    expect(liftActions({ status: "retired" })).toEqual([{ kind: "edit" }, { kind: "move" }]);
  });
});

describe("手機卡片的「⋯」選單", () => {
  it("可用的車：編輯、換廠區、分隔線、設為維修中、除役", () => {
    expect(liftMenuEntries({ status: "available" })).toEqual([
      { kind: "edit" }, { kind: "move" }, { kind: "divider" }, { kind: "status", to: "maintenance" }, { kind: "status", to: "retired" },
    ]);
  });

  it("已除役的車只有編輯、換廠區，沒有分隔線", () => {
    expect(liftMenuEntries({ status: "retired" })).toEqual([{ kind: "edit" }, { kind: "move" }]);
  });
});

describe("卡片清單的分頁", () => {
  const items = Array.from({ length: 45 }, (_, i) => i + 1);

  it("每頁 20 台，第 3 頁是剩下的 5 台", () => {
    expect(liftsOnPage(items, 1)).toEqual(items.slice(0, 20));
    expect(liftsOnPage(items, 3)).toEqual([41, 42, 43, 44, 45]);
  });

  it("頁碼超過最後一頁時（例如車變少了）顯示最後一頁", () => {
    expect(liftsOnPage(items, 9)).toEqual([41, 42, 43, 44, 45]);
    expect(liftsOnPage([], 2)).toEqual([]);
  });
});
