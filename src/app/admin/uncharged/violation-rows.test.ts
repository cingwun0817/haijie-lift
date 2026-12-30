import { describe, expect, it } from "vitest";
import { violationLiftLabel } from "./violation-rows";

describe("未充電回報列表的自走車", () => {
  it("稱呼是回報當時的廠區＋車子現在的出廠序號，灰字的車號是回報當時的", () => {
    expect(violationLiftLabel({ siteName: "北部廠區", serialNumber: "19827", liftCode: "3" })).toEqual({
      lift: "北部廠區 19827",
      code: "3",
    });
  });
});
