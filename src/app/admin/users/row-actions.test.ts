// 使用者頁每一列的操作：排列順序、哪些狀態有哪些按鈕、停用前的確認內容（#58）。
import { describe, expect, it } from "vitest";
import { userRowActions } from "./row-actions";

const pending = { name: "王小明", status: "pending", canManage: true, isSelf: false } as const;

describe("使用者列的操作", () => {
  it("待啟用的列，啟用和停用中間隔著編輯和分隔線，不會相鄰", () => {
    expect(userRowActions(pending).slots).toEqual(["activate", "edit", "divider", "disable"]);
  });

  it.each([
    ["已啟用", { ...pending, status: "active" }, ["edit", "divider", "disable"]],
    ["已停用", { ...pending, status: "disabled" }, ["activate", "edit"]],
    ["已啟用的自己（不能停用自己）", { ...pending, status: "active", isSelf: true }, ["edit"]],
    ["待啟用的自己", { ...pending, isSelf: true }, ["activate", "edit"]],
    ["無法處理的人", { ...pending, canManage: false }, []],
  ] as const)("%s的列，按鈕依同樣的順序排列", (_label, user, slots) => {
    expect(userRowActions(user).slots).toEqual(slots);
  });

  it("已停用的列，按鈕寫「重新啟用」，確認框說明停用時取消的預約不會恢復", () => {
    const confirm = userRowActions({ ...pending, status: "disabled" }).activateConfirm;
    expect(confirm?.label).toBe("重新啟用");
    expect(confirm?.title).toBe("重新啟用 王小明？");
    expect(confirm?.description).toContain("停用時取消的預約不會恢復");
  });

  it("待啟用的列，按鈕寫「啟用」", () => {
    const confirm = userRowActions(pending).activateConfirm;
    expect(confirm?.label).toBe("啟用");
    expect(confirm?.title).toBe("啟用 王小明？");
  });

  describe("停用前要先確認", () => {
    it("確認框寫出停用的是誰，並說明今天以後的預約會被取消", () => {
      const confirm = userRowActions({ ...pending, status: "active" }).disableConfirm;
      expect(confirm?.title).toBe("停用 王小明？");
      expect(confirm?.description).toContain("今天以後的預約會全部取消");
    });

    it("確認按鈕寫「停用」並用危險（紅色）樣式", () => {
      const confirm = userRowActions(pending).disableConfirm;
      expect(confirm?.okText).toBe("停用");
      expect(confirm?.danger).toBe(true);
    });

    it("沒有停用按鈕的列，也沒有停用的確認", () => {
      expect(userRowActions({ ...pending, status: "disabled" }).disableConfirm).toBeNull();
      expect(userRowActions({ ...pending, isSelf: true }).disableConfirm).toBeNull();
      expect(userRowActions({ ...pending, canManage: false }).disableConfirm).toBeNull();
    });
  });
});
