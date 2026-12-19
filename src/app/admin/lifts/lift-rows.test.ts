// 自走車列表的顯示和搜尋：車號、出廠序號都列出，任一個都能搜尋；沒有車號的顯示「待查核」（#75）。
import { describe, expect, it } from "vitest";
import type { Lift } from "@/reservation/types";
import { liftCodeText, liftOptionLabel, matchesLiftKeyword } from "./lift-rows";

const a01: Lift = { id: 1, siteId: 1, serialNumber: "SN-2026-0001", code: "A-01", name: "一號車", note: "停在 B1", status: "available" };
const pending: Lift = { id: 2, siteId: 1, serialNumber: "SN-2026-0002", code: null, name: "新車", note: "", status: "available" };

describe("自走車列表", () => {
  it("沒有車號的車顯示「待查核」代替車號", () => {
    expect(liftCodeText(a01)).toBe("A-01");
    expect(liftCodeText(pending)).toBe("待查核");
  });

  it("可以用車號或出廠序號搜尋（不分大小寫、部分符合即可），也可以用廠區、名稱、備註", () => {
    expect(matchesLiftKeyword(a01, "北廠", "a-01")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "sn-2026-0001")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "0001")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "北廠")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "B1")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "0002")).toBe(false);
    expect(matchesLiftKeyword(pending, "北廠", "0002")).toBe(true);
  });

  it("搜尋「待查核」找得到沒有車號的車；空白的關鍵字不篩選", () => {
    expect(matchesLiftKeyword(pending, "北廠", "待查核")).toBe(true);
    expect(matchesLiftKeyword(a01, "北廠", "待查核")).toBe(false);
    expect(matchesLiftKeyword(a01, "北廠", "  ")).toBe(true);
  });

  it("下拉選單的選項同時寫出廠區、車號和出廠序號，選單的搜尋用車號或出廠序號都找得到", () => {
    expect(liftOptionLabel(a01, "北廠")).toBe("北廠 A-01（SN-2026-0001）");
    expect(liftOptionLabel(pending, "北廠")).toBe("北廠 待查核（SN-2026-0002）");
  });
});
