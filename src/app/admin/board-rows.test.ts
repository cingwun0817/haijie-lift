// 車況表不能預約的格子：連續的同一種狀態只在第一格寫字，其餘只有淡色底（#145）。
import { describe, expect, it } from "vitest";
import { createMemoryStore } from "@/reservation/memory-store";
import { createReservationRules } from "@/reservation/rules";
import type { CommandContext, CommandResult } from "@/reservation/types";
import { blockedCellLabel, boardTitle, cellDialogTitle, reservedElsewhereLabel, reservedTodayCount, siteFilterOptions, withSiteHeaders } from "./board-rows";

describe("車況表不能預約的格子", () => {
  it("整排維修中時，只有第一格寫「維修中」", () => {
    const states = ["maintenance", "maintenance", "maintenance"] as const;
    expect(states.map((_, i) => blockedCellLabel(states, i))).toEqual(["維修中", null, null]);
  });

  it("整排進場檢查中時，只有第一格寫「進場檢查中」", () => {
    const states = ["pending_check", "pending_check", "pending_check"] as const;
    expect(states.map((_, i) => blockedCellLabel(states, i))).toEqual(["進場檢查中", null, null]);
  });

  it("進場檢查中的車中間還有預約時，預約後面的第一格再寫一次", () => {
    const states = ["pending_check", "reserved", "pending_check", "pending_check"] as const;
    expect(states.map((_, i) => blockedCellLabel(states, i))).toEqual(["進場檢查中", null, "進場檢查中", null]);
  });

  it("可預約和已被預約的格子不寫不能預約的狀態", () => {
    const states = ["available", "reserved"] as const;
    expect(states.map((_, i) => blockedCellLabel(states, i))).toEqual([null, null]);
  });
});

describe("車況表同一段有過去和今天", () => {
  it("過去的空格不寫狀態，「維修中」「進場檢查中」寫在今天那一格", () => {
    const maintenance = ["empty", "reserved", "empty", "maintenance", "maintenance"] as const;
    expect(maintenance.map((_, i) => blockedCellLabel(maintenance, i))).toEqual([null, null, null, "維修中", null]);
    const pending = ["empty", "pending_check", "pending_check"] as const;
    expect(pending.map((_, i) => blockedCellLabel(pending, i))).toEqual([null, "進場檢查中", null]);
  });
});

describe("車況表的標題", () => {
  it("都是今年的日期時不寫年份", () => {
    expect(boardTitle(["2026-12-09", "2026-12-10", "2026-12-22"], "2026-12-23")).toBe("12/9（三）–12/22（二）");
  });

  it("不是今年的日期加上年份", () => {
    expect(boardTitle(["2026-12-23", "2027-01-05"], "2026-12-23")).toBe("12/23（三）–2027/1/5（二）");
    expect(boardTitle(["2025-12-23", "2026-01-05"], "2026-12-23")).toBe("2025/12/23（二）–1/5（一）");
  });
});

describe("車況表格子的對話框標題（#266）", () => {
  const lift = { siteName: "北部廠區", serialNumber: "19827" };

  it("補登空格子：「補登：日期 廠區＋出廠序號」", () => {
    expect(cellDialogTitle("reserve", "2026-12-22", lift, "2026-12-20")).toBe("補登：12/22（二） 北部廠區 19827");
  });

  it("管理有預約的格子：「預約：日期 廠區＋出廠序號」；不是今年的日期加上年份", () => {
    expect(cellDialogTitle("manage", "2027-01-05", lift, "2026-12-20")).toBe("預約：2027/1/5（二） 北部廠區 19827");
  });
});

describe("車況表上換過廠區的車", () => {
  it("在別的廠區已預約的格子寫出實際的廠區名稱", () => {
    expect(reservedElsewhereLabel("A 廠")).toBe("在 A 廠已預約");
    expect(reservedElsewhereLabel("北廠")).toBe("在北廠已預約");
    expect(reservedElsewhereLabel("廠區 B")).toBe("在廠區 B 已預約");
  });

  it("今天已預約幾台只算列在現在廠區的車", () => {
    const row = (current: boolean, ...states: ("reserved" | "available" | "empty")[]) => ({ current, cells: states.map((state) => ({ state })) });
    const rows = [row(true, "available", "reserved"), row(true, "reserved", "available"), row(false, "reserved", "empty")];
    expect(reservedTodayCount(rows, 1)).toEqual({ reserved: 1, total: 2 });
    expect(reservedTodayCount(rows, -1)).toBeNull();
  });

  it("今天已預約幾台和廠區標題的台數不算已除役的車", async () => {
    const now = new Date("2026-12-13T09:00:00+08:00");
    const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };
    const { commands, queries } = createReservationRules(createMemoryStore());
    const ok = <T,>(result: CommandResult<T>): T => {
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    };
    const site = ok(await commands.createSite(admin, { name: "北廠" }));
    const registered = ok(await commands.registerUser({ now }, { lineUserId: "U-1", name: "王小明", phone: "0912345678", trade: "partition" }));
    const user = ok(await commands.activateUser(admin, registered.id));
    const lifts = [];
    for (const code of ["A-01", "A-02", "A-03"]) {
      const lift = ok(await commands.createLift(admin, { siteId: site.id, serialNumber: `SN-${code}`, code, name: "車", note: "" }));
      lifts.push(lift);
      // A-03 今天沒有預約
      const endDate = code === "A-03" ? "2026-12-12" : "2026-12-13";
      ok(await commands.adminReserve(admin, { userId: user.id, liftId: lift.id, startDate: "2026-12-12", endDate }));
    }
    ok(await commands.setLiftStatus(admin, lifts[1].id, "retired"));

    const board = await queries.board(now, { startDate: "2026-12-10" });

    expect(board.rows.map((r) => r.code)).toEqual(["A-01", "A-02", "A-03"]);
    expect(reservedTodayCount(board.rows, board.dates.indexOf("2026-12-13"))).toEqual({ reserved: 1, total: 2 });
    const rows = withSiteHeaders(board.rows.map((r) => ({ current: r.current, lift: { id: r.lift.id, siteId: r.site.id, siteName: r.site.name } })));
    expect(rows.flatMap((r) => (r.kind === "site" ? [r.count] : []))).toEqual([2]);
  });

  it("廠區標題的台數不算以前在那裡的車", () => {
    const row = (id: number, siteId: number, siteName: string, current: boolean) => ({ lift: { id, siteId, siteName }, current });
    const rows = withSiteHeaders([row(1, 1, "北廠", true), row(2, 1, "北廠", false), row(2, 2, "南廠", true), row(3, 3, "舊廠", false)]);
    expect(rows.flatMap((r) => (r.kind === "site" ? [[r.siteName, r.count]] : []))).toEqual([["北廠", 1], ["南廠", 1], ["舊廠", 0]]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });

  it("廠區篩選的選項不含已停用的廠區", () => {
    const sites = [
      { id: 1, name: "北廠", status: "active" as const },
      { id: 2, name: "南廠", status: "disabled" as const },
    ];
    expect(siteFilterOptions(sites)).toEqual([{ id: 1, name: "北廠" }]);
  });
});
