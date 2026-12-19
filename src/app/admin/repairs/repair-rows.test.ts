import { describe, expect, it } from "vitest";
import { repairLiftLabel } from "./repair-rows";

const north = { id: 1, name: "北廠" };
const south = { id: 2, name: "南廠" };

describe("報修列表的自走車", () => {
  it("車子沒換過廠區時，顯示報修當時的廠區和車號，附上出廠序號", () => {
    expect(repairLiftLabel({ siteId: north.id, site: north }, { siteId: north.id, code: "A-01", serialNumber: "SN-1" }, north)).toEqual({
      label: "北廠 A-01",
      reportedAtSite: null,
      serialNumber: "SN-1",
    });
  });

  it("車子換過廠區時，顯示現在的廠區和車號，另外寫出報修當時的廠區；不會把當時的廠區和現在的車號拼在一起", () => {
    expect(repairLiftLabel({ siteId: north.id, site: north }, { siteId: south.id, code: "B-03", serialNumber: "SN-1" }, south)).toEqual({
      label: "南廠 B-03",
      reportedAtSite: "北廠",
      serialNumber: "SN-1",
    });
  });

  it("換過去還沒有車號時顯示「進場檢查中」", () => {
    expect(repairLiftLabel({ siteId: north.id, site: north }, { siteId: south.id, code: null, serialNumber: "SN-1" }, south).label).toBe("南廠 進場檢查中");
  });
});
