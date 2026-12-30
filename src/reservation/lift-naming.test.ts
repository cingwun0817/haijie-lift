import { describe, expect, it } from "vitest";
import { compareNatural, liftSerialLabel } from "./types";

describe("廠區＋出廠序號的稱呼", () => {
  it("是「廠區 出廠序號」，例如「北部廠區 19827」", () => {
    expect(liftSerialLabel("北部廠區", "19827")).toBe("北部廠區 19827");
  });

  it("找不到廠區（名稱空白）時只寫出廠序號", () => {
    expect(liftSerialLabel("", "19827")).toBe("19827");
  });
});

describe("自然排序比較", () => {
  const sorted = (values: string[]) => [...values].sort(compareNatural);

  it("數字部分照數值比：2 在 10 前面", () => {
    expect(sorted(["10", "2", "19827", "1"])).toEqual(["1", "2", "10", "19827"]);
  });

  it("英數混合時數字部分照數值比：A2 在 A10 前面，前綴不同時照前綴", () => {
    expect(sorted(["A10", "B1", "A2", "A-01"])).toEqual(["A-01", "A2", "A10", "B1"]);
  });

  it("相同的值比較結果是 0", () => {
    expect(compareNatural("19827", "19827")).toBe(0);
  });
});
