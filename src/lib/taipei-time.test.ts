import { describe, expect, it } from "vitest";
import { addDaysToDate, formatTaipeiDateTime, formatTaipeiTime, taipeiDate } from "./taipei-time";

describe("台灣時間", () => {
  it("日期以 Asia/Taipei 計算，在 UTC 16:00 換日", () => {
    expect(taipeiDate(new Date("2026-12-13T15:59:59.999Z"))).toBe("2026-12-13");
    expect(taipeiDate(new Date("2026-12-13T16:00:00.000Z"))).toBe("2026-12-14");
  });

  it("日期加減天數，跨月跨年", () => {
    expect(addDaysToDate("2026-12-13", 14)).toBe("2026-12-27");
    expect(addDaysToDate("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("顯示用的日期時間，不受執行環境的語系影響", () => {
    const d = new Date("2026-12-13T01:05:00Z");
    expect(formatTaipeiDateTime(d)).toBe("2026/12/13 09:05");
    expect(formatTaipeiTime(d)).toBe("09:05");
  });
});
