// 廠區列表每個廠區的操作：使用中、已停用各有哪些操作和順序，以及停用前的確認內容（#107）；還有自走車時確認框只說明原因、不能停用（#139）。
import { describe, expect, it } from "vitest";
import { siteActions } from "./site-actions";

const active = { name: "北區廠房", status: "active", lifts: 0 } as const;

describe("廠區的操作", () => {
  it("使用中的廠區依序是編輯、停用", () => {
    expect(siteActions(active).actions).toEqual(["edit", "disable"]);
  });

  it("已停用的廠區依序是編輯、重新啟用，沒有停用的確認內容", () => {
    const { actions, disableConfirm } = siteActions({ ...active, status: "disabled" });
    expect(actions).toEqual(["edit", "enable"]);
    expect(disableConfirm).toBeNull();
  });
});

describe("停用廠區前的確認內容", () => {
  it("沒有未除役的自走車時，說明停用後的影響和可以重新啟用，確認按鈕是危險樣式的「停用」", () => {
    expect(siteActions(active).disableConfirm).toEqual({
      title: "停用 北區廠房？",
      description: "停用後不能再把自走車放進這個廠區，之後可以重新啟用。",
      blocked: false,
      okText: "停用",
      danger: true,
    });
  });

  it("還有未除役的自走車時，只寫出台數和要先除役或換廠區，按鈕只有「知道了」、不能停用", () => {
    expect(siteActions({ ...active, lifts: 3 }).disableConfirm).toEqual({
      title: "還不能停用 北區廠房",
      description: "這個廠區還有 3 台未除役的自走車，要先除役或換到別的廠區才能停用。",
      blocked: true,
      okText: "知道了",
      danger: false,
    });
  });
});
