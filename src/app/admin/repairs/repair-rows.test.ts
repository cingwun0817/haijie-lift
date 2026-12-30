import { describe, expect, it } from "vitest";
import { repairLiftLabel } from "./repair-rows";

const north = { id: 1, name: "北部廠區" };
const south = { id: 2, name: "南部廠區" };

describe("報修列表的自走車", () => {
  it("車子沒換過廠區時，稱呼是報修當時的廠區＋車子現在的出廠序號，灰字是車子現在的車號", () => {
    expect(repairLiftLabel({ siteId: north.id, site: north }, { siteId: north.id, code: "3", serialNumber: "19827" }, north)).toEqual({
      label: "北部廠區 19827",
      reportedAtSite: null,
      code: "3",
    });
  });

  it("車子換過廠區時，稱呼是現在的廠區＋出廠序號，另外寫出報修當時的廠區", () => {
    expect(repairLiftLabel({ siteId: north.id, site: north }, { siteId: south.id, code: "5", serialNumber: "19827" }, south)).toEqual({
      label: "南部廠區 19827",
      reportedAtSite: "北部廠區",
      code: "5",
    });
  });

  it("換過去還沒有車號時，稱呼仍是出廠序號，灰字的車號寫「進場檢查中」", () => {
    expect(repairLiftLabel({ siteId: north.id, site: north }, { siteId: south.id, code: null, serialNumber: "19827" }, south)).toMatchObject({
      label: "南部廠區 19827",
      code: "進場檢查中",
    });
  });

  it("修正過出廠序號的車，舊的報修也顯示車子現在的序號", () => {
    // 報修沒有記下當時的序號，傳進來的 lift 就是車子現在的資料
    expect(repairLiftLabel({ siteId: north.id, site: north }, { siteId: north.id, code: "3", serialNumber: "20311" }, north).label).toBe("北部廠區 20311");
  });
});
