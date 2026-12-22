import { describe, expect, it } from "vitest";
import { canStillReserve, isUserDateDisabled } from "./available-lifts-input";

// 今天 2026-12-22，開始日最遠到 30 天後
const startWindow = { from: "2026-12-22", to: "2027-01-21" };
const enabled = (date: string, other: string | null) => !isUserDateDisabled(date, other, startWindow);

describe("使用者選日期時可以點的日子", () => {
  it("選開始日：今天到 30 天後", () => {
    expect(["2026-12-21", "2026-12-22", "2027-01-21", "2027-01-22"].map((d) => enabled(d, null))).toEqual([false, true, true, false]);
  });

  it("選結束日：開始日起最長 14 天，可以超過 30 天後", () => {
    expect(["2027-01-20", "2027-02-02", "2027-02-03"].map((d) => enabled(d, "2027-01-20"))).toEqual([true, true, false]);
  });

  it("先選了結束日時，開始日不能早於今天，也不能超過 30 天後", () => {
    expect(["2026-12-21", "2026-12-22"].map((d) => enabled(d, "2026-12-25"))).toEqual([false, true]);
    expect(["2027-01-21", "2027-01-22"].map((d) => enabled(d, "2027-01-25"))).toEqual([true, false]);
  });
});

describe("確認面板要不要繼續開著（#228）", () => {
  const range = { from: "2026-12-26", to: "2026-12-28" };
  const target = { liftId: 1, range };

  it.each([
    ["日期沒變、車還可以預約時繼續開著", { range: { ...range }, lifts: [{ liftId: 1 }, { liftId: 2 }] }, true],
    ["車已經不能預約時收起", { range, lifts: [{ liftId: 2 }] }, false],
    ["日期變了時收起，即使車在新的日期也可以預約", { range: { from: "2026-12-24", to: "2026-12-24" }, lifts: [{ liftId: 1 }] }, false],
    ["只有結束日變了也收起", { range: { ...range, to: "2026-12-27" }, lifts: [{ liftId: 1 }] }, false],
  ])("%s", (_, view, expected) => {
    expect(canStillReserve(target, view)).toBe(expected);
  });
});
