import { describe, expect, it } from "vitest";
import { findLiftByLabel, formatReservationText, readReservationText } from "./reservation-text";

const lift = (id: number, siteName: string, code: string | null) => ({ id, siteName, code });
const day = { from: "2026-12-22", to: "2026-12-22" };
const threeDays = { from: "2026-12-22", to: "2026-12-24" };

describe("產生預約文字", () => {
  it("一段日期寫開始日和結束日，只有一天時只寫一個日期", () => {
    expect(formatReservationText({ siteName: "北部廠區", code: "A-02" }, threeDays)).toBe("預約自走車 北部廠區 A-02 2026/12/22–2026/12/24");
    expect(formatReservationText({ siteName: "北部廠區", code: "A-02" }, day)).toBe("預約自走車 北部廠區 A-02 2026/12/22");
  });
});

describe("解析預約文字", () => {
  it("產生的文字解析回同一台車和同一段日期，廠區名稱或車號含有空白、日期時也一樣", () => {
    const lifts = [
      lift(1, "北部廠區", "A-02"),
      lift(2, "北部 廠區", "A-02"),
      lift(3, "北部廠區", "A 02"),
      lift(4, "北部廠區", "A  02"),
      lift(5, "北部廠區", "A"),
      lift(6, "2026 新廠", "2026/12/01"),
      lift(7, "北部廠區", null),
    ];
    for (const l of lifts.filter((x) => x.code !== null)) {
      for (const range of [day, threeDays]) {
        const read = readReservationText(formatReservationText({ siteName: l.siteName, code: l.code! }, range));
        expect(read).toEqual({ endsWithDate: true, label: expect.any(String), range });
        expect(findLiftByLabel(lifts, (read as { label: string }).label)?.id).toBe(l.id);
      }
    }
  });

  it("對不到車，或「廠區＋車號」對到不只一台時，找不到車", () => {
    const lifts = [lift(1, "北部 A", "02"), lift(2, "北部", "A 02")];

    expect(findLiftByLabel(lifts, "北部 A 02")).toBeNull();
    expect(findLiftByLabel(lifts, "北部 A 03")).toBeNull();
    expect(findLiftByLabel([lift(1, "北部", null)], "北部 進場檢查中")).toBeNull();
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
