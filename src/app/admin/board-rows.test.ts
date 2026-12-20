// 車況表不能預約的格子：連續的同一種狀態只在第一格寫字，其餘只有淡色底（#145）。
import { describe, expect, it } from "vitest";
import { blockedCellLabel } from "./board-rows";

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
