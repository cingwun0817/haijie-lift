import { describe, expect, it } from "vitest";
import { normalizePhone } from "./phone";

describe("電話格式檢查", () => {
  it("接受台灣的手機和市話，去掉空白、連字號和括號", () => {
    expect(normalizePhone("0912345678")).toBe("0912345678");
    expect(normalizePhone(" 0912-345-678 ")).toBe("0912345678");
    expect(normalizePhone("(02) 2345 6789")).toBe("0223456789");
    expect(normalizePhone("04-2345678")).toBe("042345678");
  });

  it("全形數字會轉成半形", () => {
    expect(normalizePhone("０９１２３４５６７８")).toBe("0912345678");
  });

  it("接受 +886 開頭的國際格式", () => {
    expect(normalizePhone("+886 912 345 678")).toBe("+886912345678");
  });

  it("拒絕太短、太長、有文字或不是 0 開頭的號碼", () => {
    for (const bad of ["", "12345", "091234", "09123456789", "912345678", "0912abc678", "王小明", "+1 415 555 0100"]) {
      expect(normalizePhone(bad)).toBeNull();
    }
  });
});
