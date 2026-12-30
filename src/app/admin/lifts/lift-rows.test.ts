// 自走車列表的顯示和搜尋：以出廠序號稱呼、車號放灰字，任一個都能搜尋；沒有車號的顯示「進場檢查中」（#75、#122、#265）。
import { describe, expect, it } from "vitest";
import type { Lift } from "@/reservation/types";
import {
  LIFT_DISPLAY_STATUS_HELP,
  filterLifts,
  liftActions,
  liftCodeText,
  liftDialogLockedAfter,
  liftDisplayStatus,
  liftMenuEntries,
  liftOptionLabel,
  liftStats,
  matchesLiftKeyword,
} from "./lift-rows";

const a01: Lift = { id: 1, siteId: 1, serialNumber: "SN-2026-0001", code: "A-01", name: "一號車", note: "停在 B1", status: "available" };
const pending: Lift = { id: 2, siteId: 1, serialNumber: "SN-2026-0002", code: null, name: "新車", note: "", status: "available" };

describe("自走車列表", () => {
  it("沒有車號的車顯示「進場檢查中」代替車號", () => {
    expect(liftCodeText(a01)).toBe("A-01");
    expect(liftCodeText(pending)).toBe("進場檢查中");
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

  it("搜尋「進場檢查中」找得到沒有車號的車；空白的關鍵字不篩選", () => {
    expect(matchesLiftKeyword(pending, "北廠", "進場檢查中")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "進場檢查中")).toBe(false);
    expect(matchesLiftKeyword(a01, "北廠", "  ")).toBe(true);
  });

  it("下拉選單的選項是「廠區 出廠序號（車號）」，沒有車號時括號裡寫「進場檢查中」；選單的搜尋用出廠序號或車號都找得到（#265）", () => {
    const lift: Lift = { ...a01, serialNumber: "19827", code: "3" };
    expect(liftOptionLabel(lift, "北部廠區")).toBe("北部廠區 19827（3）");
    expect(liftOptionLabel({ ...lift, code: null }, "北部廠區")).toBe("北部廠區 19827（進場檢查中）");
  });
});

describe("自走車的顯示狀態", () => {
  it("有車號、可預約 → 可預約", () => {
    expect(liftDisplayStatus({ status: "available", code: "A-01" })).toBe("available");
  });

  it("沒有車號、可預約 → 進場檢查中", () => {
    expect(liftDisplayStatus({ status: "available", code: null })).toBe("pending_check");
  });

  it("維修中優先於進場檢查中：沒有車號、維修中 → 維修中", () => {
    expect(liftDisplayStatus({ status: "maintenance", code: null })).toBe("maintenance");
    expect(liftDisplayStatus({ status: "maintenance", code: "A-01" })).toBe("maintenance");
  });

  it("已除役最優先：不論有沒有車號 → 已除役", () => {
    expect(liftDisplayStatus({ status: "retired", code: null })).toBe("retired");
    expect(liftDisplayStatus({ status: "retired", code: "A-01" })).toBe("retired");
  });

  it("四個顯示狀態的說明依序各一行", () => {
    expect(LIFT_DISPLAY_STATUS_HELP.map((h) => `${h.label}：${h.text}`)).toEqual([
      "可預約：已有車號，可以被預約。",
      "進場檢查中：剛進廠區或剛換廠區，還沒有車號，不能被預約；填上車號後自動變成可預約。",
      "維修中：由管理者設定，不能被預約或使用；解除後才能再被預約。",
      "已除役：永久不再使用，不能被預約；過去的預約紀錄會保留。",
    ]);
  });
});

describe("自走車的狀態統計", () => {
  const stats = (lifts: Lift[]) => liftStats(lifts).map((s) => `${s.label} ${s.value}`);

  it("統計依序是全部和四個顯示狀態，沒有車號的可預約車算進場檢查中", () => {
    const maintenance: Lift = { ...pending, id: 3, status: "maintenance" };
    const retired: Lift = { ...a01, id: 4, status: "retired" };
    const another: Lift = { ...a01, id: 5, code: "A-05" };
    expect(stats([a01, pending, maintenance, retired, another])).toEqual(["全部 4", "可預約 2", "進場檢查中 1", "維修中 1", "已除役 1"]);
  });

  it("「全部」只算未除役的車，附註「不含已除役」；其他項目沒有附註", () => {
    const retired: Lift = { ...a01, id: 4, status: "retired" };
    expect(liftStats([a01, retired]).map((s) => [s.label, s.value, s.note])).toEqual([
      ["全部", 1, "不含已除役"], ["可預約", 1, undefined], ["進場檢查中", 0, undefined], ["維修中", 0, undefined], ["已除役", 1, undefined],
    ]);
  });

  it("沒有車的狀態照樣列出，數字是 0", () => {
    expect(stats([])).toEqual(["全部 0", "可預約 0", "進場檢查中 0", "維修中 0", "已除役 0"]);
  });
});

describe("自走車列表的篩選", () => {
  const sites = [{ id: 2, name: "南廠" }, { id: 1, name: "北廠" }];
  const south: Lift = { id: 3, siteId: 2, serialNumber: "SN-2026-0003", code: "S-01", name: "南一", note: "", status: "maintenance" };
  const retired: Lift = { id: 4, siteId: 1, serialNumber: "SN-2026-0004", code: "A-02", name: "舊車", note: "", status: "retired" };
  const all = [a01, pending, south, retired];
  const ids = (l: Lift[]) => l.map((x) => x.id);

  it("狀態沒選、關鍵字空白時不列已除役的車，其他狀態都列出", () => {
    expect(ids(filterLifts(all, sites, { siteId: "all", statuses: [], keyword: "" })).sort()).toEqual([1, 2, 3]);
    expect(ids(filterLifts(all, sites, { siteId: "all", statuses: [], keyword: "  " })).sort()).toEqual([1, 2, 3]);
  });

  it("依廠區篩選", () => {
    expect(ids(filterLifts(all, sites, { siteId: 1, statuses: [], keyword: "" })).sort()).toEqual([1, 2]);
    expect(ids(filterLifts(all, sites, { siteId: 1, statuses: ["retired", "maintenance"], keyword: "" }))).toEqual([4]);
  });

  it("依狀態篩選，可以同時選好幾個狀態", () => {
    expect(ids(filterLifts(all, sites, { siteId: "all", statuses: ["available", "pending_check"], keyword: "" }))).toEqual([2, 1]);
    expect(ids(filterLifts(all, sites, { siteId: "all", statuses: ["retired"], keyword: "" }))).toEqual([4]);
    expect(ids(filterLifts(all, sites, { siteId: "all", statuses: ["retired", "maintenance"], keyword: "" }))).toEqual([3, 4]);
    expect(ids(filterLifts(all, sites, { siteId: "all", statuses: ["available", "maintenance"], keyword: "" }))).toEqual([3, 1]);
  });

  it("選「可預約」時不列出沒有車號的車；選「進場檢查中」只列出沒有車號、狀態是可預約的車", () => {
    const pendingInMaintenance: Lift = { ...pending, id: 5, status: "maintenance" };
    const pendingRetired: Lift = { ...pending, id: 6, status: "retired" };
    const withPending = [...all, pendingInMaintenance, pendingRetired];
    expect(ids(filterLifts(withPending, sites, { siteId: "all", statuses: ["available"], keyword: "" }))).toEqual([1]);
    expect(ids(filterLifts(withPending, sites, { siteId: "all", statuses: ["pending_check"], keyword: "" }))).toEqual([2]);
    expect(ids(filterLifts(withPending, sites, { siteId: "all", statuses: ["maintenance"], keyword: "" }))).toEqual([3, 5]);
  });

  it("用出廠序號搜尋時，同序號的車全部列出，已除役的顯示狀態是已除役", () => {
    const rentedAgain: Lift = { ...pending, id: 7, serialNumber: retired.serialNumber };
    const elsewhere: Lift = { ...south, id: 8, code: "S-02", serialNumber: retired.serialNumber };
    const found = filterLifts([...all, rentedAgain, elsewhere], sites, { siteId: "all", statuses: [], keyword: retired.serialNumber });
    expect(found.map((l) => [l.id, liftDisplayStatus(l)])).toEqual([[7, "pending_check"], [8, "maintenance"], [4, "retired"]]);
  });

  it("進場檢查中的車排最前面，不分廠區，越晚新增的越前面；其餘依廠區的順序", () => {
    const newest: Lift = { ...pending, id: 9 };
    const pendingSouth: Lift = { ...pending, id: 6, siteId: 2 };
    const lifts = [a01, pending, newest, south, pendingSouth];
    expect(ids(filterLifts(lifts, sites, { siteId: "all", statuses: [], keyword: "" }))).toEqual([9, 6, 2, 3, 1]);
  });

  it("沒有車號的維修中車不排到最前面，在自己廠區內依出廠序號排", () => {
    const pendingInMaintenance: Lift = { ...pending, id: 9, siteId: 2, status: "maintenance" };
    const lifts = [pendingInMaintenance, a01, pending, south];
    expect(ids(filterLifts(lifts, sites, { siteId: "all", statuses: [], keyword: "" }))).toEqual([2, 9, 3, 1]);
  });

  it("同廠區內依出廠序號自然排序，數字部分照數值比，不看車號（#265）", () => {
    const serials = ["1", "10", "2", "A10", "A2", "B-10", "B-9"];
    const lifts = serials.map((serialNumber, i): Lift => ({ ...a01, id: i + 1, serialNumber, code: `Z-${10 - i}` }));
    expect(filterLifts(lifts, sites, { siteId: "all", statuses: [], keyword: "" }).map((l) => l.serialNumber)).toEqual(["1", "2", "10", "A2", "A10", "B-9", "B-10"]);
  });

  it("同廠區出廠序號相同時，依新增順序排（#265）", () => {
    const later: Lift = { ...a01, id: 7, serialNumber: "19827", code: "1", status: "retired" };
    const earlier: Lift = { ...a01, id: 3, serialNumber: "19827", code: "9" };
    const lifts = [later, earlier];
    expect(ids(filterLifts(lifts, sites, { siteId: "all", statuses: ["available", "retired"], keyword: "" }))).toEqual([3, 7]);
  });

  it("已除役而且沒有車號的車不排到最前面，在自己廠區內依出廠序號排", () => {
    const retiredWithoutCode: Lift = { ...pending, id: 9, siteId: 2, serialNumber: "SN-2026-0000", status: "retired" };
    const lifts = [retiredWithoutCode, a01, pending, south];
    expect(ids(filterLifts(lifts, sites, { siteId: "all", statuses: ["available", "pending_check", "maintenance", "retired"], keyword: "" }))).toEqual([2, 9, 3, 1]);
  });

  it("廠區、狀態、關鍵字三者同時套用", () => {
    expect(ids(filterLifts(all, sites, { siteId: 1, statuses: ["pending_check"], keyword: "進場檢查中" }))).toEqual([2]);
    expect(ids(filterLifts(all, sites, { siteId: 1, statuses: [], keyword: "進場檢查中" }))).toEqual([2]);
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

  it("已除役的車只有編輯，沒有換廠區和狀態變更項目", () => {
    expect(liftActions({ status: "retired" })).toEqual([{ kind: "edit" }]);
  });
});

describe("手機卡片的「⋯」選單", () => {
  it("可用的車：編輯、換廠區、分隔線、設為維修中、除役", () => {
    expect(liftMenuEntries({ status: "available" })).toEqual([
      { kind: "edit" }, { kind: "move" }, { kind: "divider" }, { kind: "status", to: "maintenance" }, { kind: "status", to: "retired" },
    ]);
  });

  it("已除役的車只有編輯，沒有換廠區和分隔線", () => {
    expect(liftMenuEntries({ status: "retired" })).toEqual([{ kind: "edit" }]);
  });
});

describe("自走車異動處理後的對話框（#182）", () => {
  it("處理成功後繼續鎖住，完成畫面只能按「完成」關掉", () => {
    expect(liftDialogLockedAfter({ ok: true })).toBe(true);
    expect(liftDialogLockedAfter({ ok: true, status: "moved" })).toBe(true);
  });

  it("處理失敗時解開，可以關掉", () => {
    expect(liftDialogLockedAfter({ ok: false })).toBe(false);
  });

  it("換廠區還要確認時解開，因為什麼都還沒改", () => {
    expect(liftDialogLockedAfter({ ok: true, status: "needs_confirmation" })).toBe(false);
  });
});
