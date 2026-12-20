import { describe, expect, it } from "vitest";
import { filterToggleLabel, type AuditFilterValues } from "./audit-log-rows";

const none: AuditFilterValues = {
  from: null,
  to: null,
  user: null,
  lift: null,
  site: null,
  action: null,
  role: null,
  channel: null,
};

describe("filterToggleLabel（手機的「篩選」按鈕，#144）", () => {
  it("沒有套用收進按鈕的篩選時只寫「篩選」", () => {
    expect(filterToggleLabel(none)).toBe("篩選");
  });

  it("有套用時寫出套用了幾個", () => {
    expect(filterToggleLabel({ ...none, user: 3, action: "reservation.created", channel: "chat" })).toBe("篩選（3）");
  });

  it("日期範圍直接顯示在畫面上，不算進按鈕的數量", () => {
    expect(filterToggleLabel({ ...none, from: "2026-12-01", to: "2026-12-20", role: "manager" })).toBe("篩選（1）");
  });
});
