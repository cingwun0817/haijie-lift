import { describe, expect, it } from "vitest";
import { isTrade, TRADE_LABEL, TRADES } from "./types";

describe("工種", () => {
  it("工種清單依序是隔間組裝、方管、灌漿、批土、工務", () => {
    expect(TRADES.map((t) => TRADE_LABEL[t])).toEqual(["隔間組裝", "方管", "灌漿", "批土", "工務"]);
  });

  it("工務的值是 public_works，是清單裡的工種", () => {
    expect(TRADES.at(-1)).toBe("public_works");
    expect(isTrade("public_works")).toBe(true);
  });
});
