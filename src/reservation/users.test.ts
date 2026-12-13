import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { CommandContext } from "./types";

const joinedAt = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now: new Date("2026-12-13T10:00:00+08:00") };

let rules: ReservationRules;

beforeEach(() => {
  rules = createReservationRules(createMemoryStore());
});

async function register(lineUserId = "U0001", name = "王小明") {
  const result = await rules.commands.registerUser({ now: joinedAt }, { lineUserId, name });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

describe("首次加入", () => {
  it("留下名字後建立一位待啟用的使用者，綁定 LINE user ID", async () => {
    const result = await rules.commands.registerUser({ now: joinedAt }, { lineUserId: "U0001", name: " 王小明 " });

    expect(result).toEqual({
      ok: true,
      value: expect.objectContaining({ lineUserId: "U0001", name: "王小明", status: "pending", note: "", createdAt: joinedAt }),
      notifications: [],
    });
    expect(await rules.queries.findUserByLineUserId("U0001")).toEqual(
      expect.objectContaining({ name: "王小明", status: "pending" }),
    );
  });

  it("建立使用者會寫入操作紀錄，操作者是使用者本人", async () => {
    const user = await register();

    expect(await rules.queries.listAuditLog()).toEqual([
      expect.objectContaining({
        actor: { type: "user", userId: user.id },
        occurredAt: joinedAt,
        action: "user.registered",
        target: { type: "user", id: user.id },
        summary: { name: "王小明" },
      }),
    ]);
  });

  it("同一個 LINE user ID 不會重複建立", async () => {
    await register("U0001", "王小明");

    const result = await rules.commands.registerUser({ now: joinedAt }, { lineUserId: "U0001", name: "另一個名字" });

    expect(result).toEqual({
      ok: false,
      error: { code: "line_user_taken", message: "這個 LINE 帳號已經綁定一位使用者" },
    });
    expect(await rules.queries.listUsers()).toHaveLength(1);
    expect(await rules.queries.listAuditLog()).toHaveLength(1);
  });

  it("名字空白或超過 50 字時拒絕", async () => {
    expect(await rules.commands.registerUser({ now: joinedAt }, { lineUserId: "U1", name: "  " })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "名字不能空白" },
    });
    expect(await rules.commands.registerUser({ now: joinedAt }, { lineUserId: "U1", name: "名".repeat(51) })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "名字最多 50 個字" },
    });
    expect((await rules.commands.registerUser({ now: joinedAt }, { lineUserId: "U1", name: "名".repeat(50) })).ok).toBe(
      true,
    );
  });
});

describe("啟用使用者", () => {
  it("管理者啟用待啟用的使用者，產生一則給他本人的通知", async () => {
    const user = await register();

    const result = await rules.commands.activateUser(admin, user.id);

    expect(result).toEqual({
      ok: true,
      value: expect.objectContaining({ id: user.id, status: "active" }),
      notifications: [{ userId: user.id, kind: "user.activated" }],
    });
    expect(await rules.queries.findUser(user.id)).toEqual(expect.objectContaining({ status: "active" }));
  });

  it("啟用會寫入操作紀錄", async () => {
    const user = await register();

    await rules.commands.activateUser(admin, user.id);

    const [latest] = await rules.queries.listAuditLog();
    expect(latest).toEqual(
      expect.objectContaining({
        actor: { type: "admin", adminId: 1 },
        occurredAt: admin.now,
        action: "user.activated",
        target: { type: "user", id: user.id },
        summary: { name: "王小明", before: "pending", after: "active" },
      }),
    );
  });

  it("已經啟用的使用者不能再啟用一次，也不產生通知和操作紀錄", async () => {
    const user = await register();
    await rules.commands.activateUser(admin, user.id);

    const result = await rules.commands.activateUser(admin, user.id);

    expect(result).toEqual({
      ok: false,
      error: { code: "user_already_active", message: "這位使用者已經啟用" },
    });
    expect(await rules.queries.listAuditLog()).toHaveLength(2);
  });

  it("找不到使用者時失敗", async () => {
    expect(await rules.commands.activateUser(admin, 999)).toEqual({
      ok: false,
      error: { code: "user_not_found", message: "找不到這位使用者" },
    });
  });

  it("使用者不能啟用自己或別人", async () => {
    const user = await register();

    const result = await rules.commands.activateUser({ actor: { type: "user", userId: user.id }, now: admin.now }, user.id);

    expect(result).toEqual({ ok: false, error: { code: "forbidden", message: "只有管理者可以執行這個動作" } });
    expect(await rules.queries.findUser(user.id)).toEqual(expect.objectContaining({ status: "pending" }));
  });
});

describe("修改使用者", () => {
  it("管理者可以修改名字和備註，LINE 綁定與狀態不變", async () => {
    const user = await register();

    const result = await rules.commands.updateUser(admin, user.id, { name: " 王大明 ", note: " 早班 " });

    expect(result.ok).toBe(true);
    expect(await rules.queries.findUser(user.id)).toEqual({
      ...user,
      name: "王大明",
      note: "早班",
    });
  });

  it("修改會寫入操作紀錄，摘要包含變更前後", async () => {
    const user = await register();

    await rules.commands.updateUser(admin, user.id, { name: "王大明", note: "早班" });

    const [latest] = await rules.queries.listAuditLog();
    expect(latest).toEqual(
      expect.objectContaining({
        actor: { type: "admin", adminId: 1 },
        action: "user.updated",
        target: { type: "user", id: user.id },
        summary: { before: { name: "王小明", note: "" }, after: { name: "王大明", note: "早班" } },
      }),
    );
  });

  it("名字空白時拒絕；找不到使用者時失敗；使用者不能修改", async () => {
    const user = await register();

    expect(await rules.commands.updateUser(admin, user.id, { name: " ", note: "" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "名字不能空白" },
    });
    expect(await rules.commands.updateUser(admin, 999, { name: "x", note: "" })).toEqual({
      ok: false,
      error: { code: "user_not_found", message: "找不到這位使用者" },
    });
    expect(
      await rules.commands.updateUser({ actor: { type: "user", userId: user.id }, now: admin.now }, user.id, {
        name: "x",
        note: "",
      }),
    ).toEqual({ ok: false, error: { code: "forbidden", message: "只有管理者可以執行這個動作" } });
    expect(await rules.queries.listAuditLog()).toHaveLength(1);
  });
});

describe("使用者列表", () => {
  it("可以依狀態篩選，並計算待啟用人數", async () => {
    const a = await register("U1", "甲");
    await register("U2", "乙");
    await register("U3", "丙");
    await rules.commands.activateUser(admin, a.id);

    expect((await rules.queries.listUsers()).map((u) => u.name)).toEqual(["甲", "乙", "丙"]);
    expect((await rules.queries.listUsers({ status: "pending" })).map((u) => u.name)).toEqual(["乙", "丙"]);
    expect((await rules.queries.listUsers({ status: "active" })).map((u) => u.name)).toEqual(["甲"]);
    expect(await rules.queries.listUsers({ status: "disabled" })).toEqual([]);
    expect(await rules.queries.countUsersByStatus()).toEqual({ pending: 2, active: 1, disabled: 0 });
  });
});
