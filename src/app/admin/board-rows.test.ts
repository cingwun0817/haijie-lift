// 車況表不能預約的格子：連續的同一種狀態只在第一格寫字，其餘只有淡色底（#145）。
import { describe, expect, it } from "vitest";
import { blockedCellLabel, boardTitle } from "./board-rows";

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
