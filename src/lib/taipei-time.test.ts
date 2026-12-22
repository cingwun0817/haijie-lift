import { describe, expect, it } from "vitest";
import { formatShortRangeLabel, addDaysToDate, addMonthsToDate, formatMonthLabel, previousMonth, formatTaipeiDateTime, formatTaipeiDateTimeSeconds, formatTaipeiTime, taipeiDate, taipeiIsoString } from "./taipei-time";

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

  it("匯出用的日期時間到秒，例如 2026-12-15 14:03:22", () => {
    expect(formatTaipeiDateTimeSeconds(new Date("2026-12-15T06:03:22.999Z"))).toBe("2026-12-15 14:03:22");
    expect(formatTaipeiDateTimeSeconds(new Date("2026-12-31T16:00:05Z"))).toBe("2027-01-01 00:00:05");
  });

  it("日期加減月數；目標月份沒有那一天時取月底", () => {
    expect(addMonthsToDate("2026-12-15", -3)).toBe("2026-09-15");
    expect(addMonthsToDate("2026-02-15", -3)).toBe("2025-11-15");
    expect(addMonthsToDate("2026-05-31", -3)).toBe("2026-02-28");
    expect(addMonthsToDate("2028-05-31", -3)).toBe("2028-02-29");
    expect(addMonthsToDate("2026-11-30", 3)).toBe("2027-02-28");
  });

  it("上個月：1 月的上個月是去年 12 月；月份寫成年月，不補零", () => {
    expect(previousMonth("2026-12")).toBe("2026-11");
    expect(previousMonth("2027-01")).toBe("2026-12");
    expect(formatMonthLabel("2026-11")).toBe("2026 年 11 月");
    expect(formatMonthLabel("2027-01")).toBe("2027 年 1 月");
  });
});

describe("taipeiIsoString", () => {
  it("以台灣時區（+08:00）輸出 ISO 8601，到秒", () => {
    expect(taipeiIsoString(new Date("2026-12-16T03:40:00.123Z"))).toBe("2026-12-16T11:40:00+08:00");
  });

  it("UTC 跨日時用台灣的日期", () => {
    expect(taipeiIsoString(new Date("2026-12-31T16:05:09Z"))).toBe("2027-01-01T00:05:09+08:00");
  });
});

describe("列表用的一段日期（#186）", () => {
  const today = "2026-12-21";

  it("今年的日期只寫月日和星期", () => {
    expect(formatShortRangeLabel({ from: "2026-12-20", to: "2026-12-20" }, today)).toBe("12/20（日）");
    expect(formatShortRangeLabel({ from: "2026-12-20", to: "2026-12-25" }, today)).toBe("12/20（日）–12/25（五）");
  });

  it("不是今年的日期加上年份，跨年時只有不是今年的那一端加", () => {
    expect(formatShortRangeLabel({ from: "2025-12-20", to: "2025-12-20" }, today)).toBe("2025/12/20（六）");
    expect(formatShortRangeLabel({ from: "2026-12-30", to: "2027-01-02" }, today)).toBe("12/30（三）–2027/1/2（六）");
  });
});
