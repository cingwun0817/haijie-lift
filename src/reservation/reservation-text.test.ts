import { describe, expect, it } from "vitest";
import type { LiftStatus } from "./types";
import { findLiftByLabel, formatReservationText, readReservationText } from "./reservation-text";

/** 比對用的車：serialNumber 是出廠序號；code 是車號，null 是進場檢查中 */
const lift = (id: number, siteName: string, serialNumber: string, code: string | null = "1", status: LiftStatus = "available") => ({
  id,
  siteName,
  serialNumber,
  code,
  status,
});
const day = { from: "2026-12-22", to: "2026-12-22" };
const threeDays = { from: "2026-12-22", to: "2026-12-24" };

describe("產生預約文字", () => {
  it("用「廠區＋出廠序號」稱呼車子；一段日期寫開始日和結束日，只有一天時只寫一個日期", () => {
    expect(formatReservationText({ siteName: "北部廠區", serialNumber: "19827" }, threeDays)).toBe("預約自走車 北部廠區 19827 2026/12/22–2026/12/24");
    expect(formatReservationText({ siteName: "北部廠區", serialNumber: "19827" }, day)).toBe("預約自走車 北部廠區 19827 2026/12/22");
  });
});

describe("解析預約文字", () => {
  it("產生的文字解析回同一台車和同一段日期，廠區名稱或出廠序號含有空白、日期時也一樣", () => {
    const lifts = [
      lift(1, "北部廠區", "19827"),
      lift(2, "北部 廠區", "19827"),
      lift(3, "北部廠區", "A 02"),
      lift(4, "北部廠區", "A  02"),
      lift(5, "北部廠區", "A"),
      lift(6, "2026 新廠", "2026/12/01"),
    ];
    for (const l of lifts) {
      for (const range of [day, threeDays]) {
        const read = readReservationText(formatReservationText(l, range));
        expect(read).toEqual({ endsWithDate: true, label: expect.any(String), range });
        expect(findLiftByLabel(lifts, (read as { label: string }).label)?.id).toBe(l.id);
      }
    }
  });

  it("對不到車，或「廠區＋出廠序號」對到不只一台時，找不到車", () => {
    const lifts = [lift(1, "北部 A", "02"), lift(2, "北部", "A 02")];

    expect(findLiftByLabel(lifts, "北部 A 02")).toBeNull();
    expect(findLiftByLabel(lifts, "北部 A 03")).toBeNull();
  });

  it("同廠區有一台已除役、一台未除役的同序號車時，對到未除役那台；只有已除役的車時找不到車", () => {
    const retired = lift(1, "北部廠區", "19827", "3", "retired");
    const active = lift(2, "北部廠區", "19827", "5");

    expect(findLiftByLabel([retired, active], "北部廠區 19827")?.id).toBe(2);
    expect(findLiftByLabel([active, retired], "北部廠區 19827")?.id).toBe(2);
    expect(findLiftByLabel([retired], "北部廠區 19827")).toBeNull();
  });

  it("維修中的車照樣對得到，能不能預約交給規則模組", () => {
    expect(findLiftByLabel([lift(1, "北部廠區", "19827", "3", "maintenance")], "北部廠區 19827")?.id).toBe(1);
  });

  it("對到進場檢查中（沒有車號）的車時找不到車", () => {
    expect(findLiftByLabel([lift(1, "北部廠區", "19827", null)], "北部廠區 19827")).toBeNull();
    expect(findLiftByLabel([lift(1, "北部廠區", "19827", null)], "北部廠區 進場檢查中")).toBeNull();
  });

  it("帶車號的舊預約文字（沒有車的出廠序號是那個車號）找不到車", () => {
    const lifts = [lift(1, "北部廠區", "19827", "3")];

    expect(findLiftByLabel(lifts, "北部廠區 3")).toBeNull();
  });

  it("手動改過的文字：頭尾空白、月日不補零、日期之間用別的連接號或空白，都看得懂", () => {
    for (const dates of ["2026/12/2-2026/12/4", "2026/12/02 ~ 2026/12/04", "2026/12/02～2026/12/04", "2026/12/02—2026/12/04"]) {
      expect(readReservationText(`  預約自走車 北部廠區 A-02 ${dates}\n`)).toEqual({
        endsWithDate: true,
        label: "北部廠區 A-02",
        range: { from: "2026-12-02", to: "2026-12-04" },
      });
    }
  });

  it("結尾像日期但看不懂時（不存在的日期、少了年份），仍然算結尾是日期，range 是 null", () => {
    for (const dates of ["2026/02/30", "2026/12/22–2026/13/01", "2026/12/22–12/24", "12/24", "2026-12-24"]) {
      expect(readReservationText(`預約自走車 北部廠區 A-02 ${dates}`)).toEqual(expect.objectContaining({ endsWithDate: true, range: null }));
    }
  });

  it.each([
    "2026/12/22–24",
    "2026/12/22（二）",
    "2026/12/22(二)–2026/12/24(週四)",
    "2026/12/22。",
    "２０２６／１２／２２",
    "12月24日",
    "12 月 22 日–24 日",
    "2026/12/222",
  ])("改過寫法的日期「%s」看不懂，但仍然算結尾是日期，不會被當成備註或故障描述", (dates) => {
    expect(readReservationText(`預約自走車 北部廠區 A-02 ${dates}`)).toEqual(expect.objectContaining({ endsWithDate: true, range: null }));
  });

  it("開頭不是「預約自走車」時是 null；結尾不是日期時 endsWithDate 是 false", () => {
    expect(readReservationText("我要預約自走車 北部廠區 A-02 2026/12/22")).toBeNull();
    expect(readReservationText("預約自走車 北部廠區 A-02")).toEqual({ endsWithDate: false });
    expect(readReservationText("預約自走車 北部廠區 A-02 2026/12/22 早上用")).toEqual({ endsWithDate: false });
  });
});
