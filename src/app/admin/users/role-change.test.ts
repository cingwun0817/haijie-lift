// 使用者頁調整角色：確認框寫出從什麼改成什麼、還沒確認時那一列標示待確認、取消時的提示（#60）。
import { describe, expect, it } from "vitest";
import { ROLE_CHANGE_CANCELLED_MESSAGE, roleCellView, roleChangeConfirm } from "./role-change";

const ming = { name: "王小明", role: "manager" } as const;

describe("調整角色的確認框", () => {
  it("標題寫出要把誰從原本的角色改成什麼角色", () => {
    expect(roleChangeConfirm(ming, "user")?.title).toBe("把 王小明 從 管理者 改成 使用者？");
  });

  it("改成使用者時，說明他在平台上不能再管理任何資料", () => {
    expect(roleChangeConfirm(ming, "user")?.content).toBe("改成使用者後，他在平台上就不能再管理任何資料。");
  });

  it("改成最高管理者時，說明他能處理所有人、調整其他人的角色", () => {
    expect(roleChangeConfirm(ming, "super_manager")?.content).toBe("改成最高管理者後，他在平台上就能處理所有人、調整其他人的角色。");
  });

  it("改成管理者時，說明他能管理自走車、預約和角色為使用者的人", () => {
    expect(roleChangeConfirm({ name: "王小明", role: "user" }, "manager")?.content).toBe(
      "改成管理者後，他在平台上就能管理自走車、預約，以及角色為使用者的人。",
    );
  });

  it("確認和取消按鈕寫「確定調整」和「取消」", () => {
    expect(roleChangeConfirm(ming, "user")).toMatchObject({ okText: "確定調整", cancelText: "取消" });
  });

  it("選了和目前相同的角色，不用確認", () => {
    expect(roleChangeConfirm(ming, "manager")).toBeNull();
  });
});

describe("角色欄還沒確認時", () => {
  it("選單顯示選了的新角色，並標示待確認", () => {
    expect(roleCellView("manager", "user")).toEqual({ value: "user", pending: true });
  });

  it("沒有待確認的調整時，選單顯示目前的角色", () => {
    expect(roleCellView("manager", null)).toEqual({ value: "manager", pending: false });
  });

  it("待確認的角色和目前相同時，不標示待確認", () => {
    expect(roleCellView("manager", "manager")).toEqual({ value: "manager", pending: false });
  });
});

it("取消調整時提示「沒有調整角色」", () => {
  expect(ROLE_CHANGE_CANCELLED_MESSAGE).toBe("沒有調整角色");
});
