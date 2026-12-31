import { describe, expect, it } from "vitest";
import { revokeDelivery, revokeHint, revokeNotice } from "./revoke-text";

describe("撤銷未充電違規後的提示", () => {
  const notice = (report: { delivered: number; failed: number }) => revokeNotice("李小華", revokeDelivery(report));

  it("推播送出時寫已通知", () => {
    expect(notice({ delivered: 1, failed: 0 })).toEqual({ type: "success", text: "已撤銷，已通知 李小華" });
  });

  it("推播失敗時寫通知失敗", () => {
    expect(notice({ delivered: 0, failed: 1 })).toEqual({ type: "warning", text: "已撤銷，但通知 李小華 失敗" });
  });

  it("當事人已停用、沒有推播要送時，不寫已通知，說明不會收到通知", () => {
    expect(notice({ delivered: 0, failed: 0 })).toEqual({ type: "success", text: "已撤銷，李小華已停用，不會收到通知" });
  });
});

describe("撤銷未充電違規的表單說明", () => {
  it("當事人沒有停用時寫會通知當事人", () => {
    expect(revokeHint(false)).toBe("撤銷不能復原，會通知當事人");
  });

  it("當事人已停用時不寫會通知，說明不會收到通知", () => {
    expect(revokeHint(true)).toBe("撤銷不能復原；當事人已停用，不會收到通知");
  });
});
