import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, missingProfileField, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Trade, UserStatus } from "./types";

const joinedAt = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now: new Date("2026-12-13T10:00:00+08:00") };

let store: Store;
let rules: ReservationRules;

beforeEach(() => {
  store = createMemoryStore();
  rules = createReservationRules(store);
});

const PHONE = "0912345678";

async function register(lineUserId = "U0001", name = "王小明") {
  const result = await rules.commands.registerUser({ now: joinedAt }, { lineUserId, name, phone: PHONE, trade: "partition" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

describe("首次加入", () => {
  const input = { lineUserId: "U0001", name: " 王小明 ", phone: "0912-345-678", trade: "grouting" } as const;

  it("名字、電話、工種都填完後建立一位待啟用的使用者，綁定 LINE user ID", async () => {
    const result = await rules.commands.registerUser({ now: joinedAt }, input);

    expect(result).toEqual({
      ok: true,
      value: expect.objectContaining({
        lineUserId: "U0001",
        name: "王小明",
        phone: "0912345678",
        trade: "grouting",
        status: "pending",
        note: "",
        createdAt: joinedAt,
      }),
      notifications: [],
    });
    expect(await rules.queries.findUserByLineUserId("U0001")).toEqual(
      expect.objectContaining({ name: "王小明", phone: "0912345678", trade: "grouting", status: "pending" }),
    );
  });

  it("建立使用者會寫入操作紀錄，操作者是使用者本人，摘要包含電話和工種", async () => {
    const user = await register();

    expect(await rules.queries.listAuditLog()).toEqual([
      expect.objectContaining({
        actor: { type: "user", userId: user.id },
        occurredAt: joinedAt,
        action: "user.registered",
        target: { type: "user", id: user.id },
        summary: { name: "王小明", phone: PHONE, trade: "partition" },
      }),
    ]);
  });

  it("同一個 LINE user ID 不會重複建立", async () => {
    await register("U0001", "王小明");

    const result = await rules.commands.registerUser({ now: joinedAt }, { ...input, name: "另一個名字" });

    expect(result).toEqual({
      ok: false,
      error: { code: "line_user_taken", message: "這個 LINE 帳號已經綁定一位使用者" },
    });
    expect(await rules.queries.listUsers()).toHaveLength(1);
    expect(await rules.queries.listAuditLog()).toHaveLength(1);
  });

  it("名字空白或超過 50 字時拒絕", async () => {
    expect(await rules.commands.registerUser({ now: joinedAt }, { ...input, lineUserId: "U1", name: "  " })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "名字不能空白" },
    });
    expect(
      await rules.commands.registerUser({ now: joinedAt }, { ...input, lineUserId: "U1", name: "名".repeat(51) }),
    ).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "名字最多 50 個字" },
    });
    expect(
      (await rules.commands.registerUser({ now: joinedAt }, { ...input, lineUserId: "U1", name: "名".repeat(50) })).ok,
    ).toBe(true);
  });

  it("電話格式不對或工種不在清單裡時拒絕，不建立使用者", async () => {
    expect(await rules.commands.registerUser({ now: joinedAt }, { ...input, phone: "12345" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "電話格式不正確，請輸入像 0912345678 的號碼" },
    });
    expect(await rules.commands.registerUser({ now: joinedAt }, { ...input, phone: " " })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "電話不能空白" },
    });
    expect(
      await rules.commands.registerUser({ now: joinedAt }, { ...input, trade: "welding" as unknown as Trade }),
    ).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "請從清單中選擇工種" },
    });
    expect(await rules.queries.listUsers()).toEqual([]);
  });

  it("建立使用者後刪除填到一半的草稿", async () => {
    await rules.commands.saveRegistrationName({ now: joinedAt }, { lineUserId: "U0001", name: "王小明" });
    await rules.commands.saveRegistrationPhone({ now: joinedAt }, { lineUserId: "U0001", phone: PHONE });

    await rules.commands.registerUser({ now: joinedAt }, input);

    expect(await rules.queries.findRegistrationDraft("U0001")).toBeNull();
  });
});

describe("首次加入：填到一半的草稿", () => {
  it("先存名字，再存電話；這時還沒有建立使用者", async () => {
    const named = await rules.commands.saveRegistrationName({ now: joinedAt }, { lineUserId: "U0001", name: " 王小明 " });
    expect(named).toEqual({
      ok: true,
      value: { lineUserId: "U0001", name: "王小明", phone: null, updatedAt: joinedAt },
      notifications: [],
    });

    const later = new Date(joinedAt.getTime() + 60_000);
    const phoned = await rules.commands.saveRegistrationPhone({ now: later }, { lineUserId: "U0001", phone: "０９１２ ３４５ ６７８" });
    expect(phoned).toEqual({
      ok: true,
      value: { lineUserId: "U0001", name: "王小明", phone: "0912345678", updatedAt: later },
      notifications: [],
    });
    expect(await rules.queries.findRegistrationDraft("U0001")).toEqual(phoned.ok && phoned.value);
    expect(await rules.queries.listUsers()).toEqual([]);
    expect(await rules.queries.listAuditLog()).toEqual([]);
  });

  it("名字不合格時不存草稿", async () => {
    expect(await rules.commands.saveRegistrationName({ now: joinedAt }, { lineUserId: "U0001", name: " " })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "名字不能空白" },
    });
    expect(await rules.queries.findRegistrationDraft("U0001")).toBeNull();
  });

  it("還沒留名字就存電話，或電話格式不對時拒絕，草稿不變", async () => {
    expect(await rules.commands.saveRegistrationPhone({ now: joinedAt }, { lineUserId: "U0001", phone: PHONE })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "請先回覆你的名字" },
    });

    await rules.commands.saveRegistrationName({ now: joinedAt }, { lineUserId: "U0001", name: "王小明" });
    expect(await rules.commands.saveRegistrationPhone({ now: joinedAt }, { lineUserId: "U0001", phone: "abc" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "電話格式不正確，請輸入像 0912345678 的號碼" },
    });
    expect(await rules.queries.findRegistrationDraft("U0001")).toEqual(expect.objectContaining({ phone: null }));
  });

  it("已經是使用者的 LINE 帳號不能再存草稿", async () => {
    await register("U0001");

    expect(await rules.commands.saveRegistrationName({ now: joinedAt }, { lineUserId: "U0001", name: "王小明" })).toEqual({
      ok: false,
      error: { code: "line_user_taken", message: "這個 LINE 帳號已經綁定一位使用者" },
    });
  });
});

describe("補填電話和工種", () => {
  /** 電話和工種出現之前加入的使用者 */
  async function legacyUser(status: UserStatus = "active") {
    return store.users.insert({ lineUserId: "U-old", name: "老鳥", status, role: "user", note: "", createdAt: joinedAt });
  }
  const as = (userId: number): CommandContext => ({ actor: { type: "user", userId }, now: admin.now });

  it("既有的使用者沒有電話和工種，缺的欄位依序是電話、工種", async () => {
    const user = await legacyUser();

    expect(user).toEqual(expect.objectContaining({ phone: null, trade: null }));
    expect(missingProfileField(user)).toBe("phone");
    expect(missingProfileField({ phone: PHONE, trade: null })).toBe("trade");
    expect(missingProfileField({ phone: PHONE, trade: "putty" })).toBeNull();
  });

  it("使用者自己補填電話、再補填工種，各寫入一筆操作紀錄", async () => {
    const user = await legacyUser();

    const phoned = await rules.commands.fillProfile(as(user.id), { phone: "02-2345-6789" });
    expect(phoned).toEqual({ ok: true, value: { ...user, phone: "0223456789" }, notifications: [] });
    const traded = await rules.commands.fillProfile(as(user.id), { trade: "square_tube" });
    expect(traded).toEqual({ ok: true, value: { ...user, phone: "0223456789", trade: "square_tube" }, notifications: [] });

    expect(await rules.queries.listAuditLog()).toEqual([
      expect.objectContaining({
        actor: { type: "user", userId: user.id },
        action: "user.updated",
        summary: { before: { trade: null }, after: { trade: "square_tube" } },
      }),
      expect.objectContaining({
        actor: { type: "user", userId: user.id },
        action: "user.updated",
        summary: { before: { phone: null }, after: { phone: "0223456789" } },
      }),
    ]);
  });

  it("已經填過的資料不能由使用者自己改；格式不對時拒絕", async () => {
    const user = await legacyUser();
    await rules.commands.fillProfile(as(user.id), { phone: PHONE });

    expect(await rules.commands.fillProfile(as(user.id), { phone: "0987654321" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "電話已經填過了，如需修改請聯絡管理者" },
    });
    expect(await rules.commands.fillProfile(as(user.id), { trade: "x" as unknown as Trade })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "請從清單中選擇工種" },
    });
    expect(await rules.queries.findUser(user.id)).toEqual(expect.objectContaining({ phone: PHONE, trade: null }));
  });

  it("已停用的使用者不能補填；管理者不能用這個指令", async () => {
    const disabled = await legacyUser("disabled");

    expect(await rules.commands.fillProfile(as(disabled.id), { phone: PHONE })).toEqual({
      ok: false,
      error: { code: "user_not_active", message: "你的帳號已停用，如有需要請聯絡管理者" },
    });
    expect(await rules.commands.fillProfile(admin, { phone: PHONE })).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有使用者可以補填自己的資料" },
    });
    expect(await rules.queries.listAuditLog()).toEqual([]);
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
        summary: {
          before: { name: "王小明", note: "", phone: PHONE, trade: "partition" },
          after: { name: "王大明", note: "早班", phone: PHONE, trade: "partition" },
        },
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

describe("管理者修改電話和工種", () => {
  it("可以修改電話和工種，電話會整理成只有數字，並寫入操作紀錄", async () => {
    const user = await register();

    const result = await rules.commands.updateUser(admin, user.id, {
      name: "王小明",
      note: "",
      phone: "(04) 2345-678",
      trade: "putty",
    });

    expect(result).toEqual({ ok: true, value: { ...user, phone: "042345678", trade: "putty" }, notifications: [] });
    const [latest] = await rules.queries.listAuditLog();
    expect(latest).toEqual(
      expect.objectContaining({
        actor: { type: "admin", adminId: 1 },
        action: "user.updated",
        summary: {
          before: { name: "王小明", note: "", phone: PHONE, trade: "partition" },
          after: { name: "王小明", note: "", phone: "042345678", trade: "putty" },
        },
      }),
    );
  });

  it("可以把工種改成工務，並寫入修改使用者資料的操作紀錄", async () => {
    const user = await register();

    const result = await rules.commands.updateUser(admin, user.id, { name: "王小明", note: "", phone: PHONE, trade: "public_works" });

    expect(result).toEqual({ ok: true, value: { ...user, trade: "public_works" }, notifications: [] });
    const [latest] = await rules.queries.listAuditLog();
    expect(latest).toEqual(
      expect.objectContaining({
        actor: { type: "admin", adminId: 1 },
        action: "user.updated",
        target: { type: "user", id: user.id },
        summary: {
          before: { name: "王小明", note: "", phone: PHONE, trade: "partition" },
          after: { name: "王小明", note: "", phone: PHONE, trade: "public_works" },
        },
      }),
    );
  });

  it.each([["工務"], ["public-works"], ["PUBLIC_WORKS"], [""]])("平台送出不在清單裡的工種值「%s」時擋下（只收 public_works 這類內部值，不收顯示名稱或寫法不同的值），資料不變", async (trade) => {
    const user = await register();

    expect(await rules.commands.updateUser(admin, user.id, { name: "王小明", note: "", trade: trade as Trade })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "請從清單中選擇工種" },
    });
    expect(await rules.queries.findUser(user.id)).toEqual(user);
  });

  it("電話留空、工種給 null 時清除；沒有給時維持原樣", async () => {
    const user = await register();

    await rules.commands.updateUser(admin, user.id, { name: "王小明", note: "a" });
    expect(await rules.queries.findUser(user.id)).toEqual(expect.objectContaining({ phone: PHONE, trade: "partition" }));

    await rules.commands.updateUser(admin, user.id, { name: "王小明", note: "", phone: " ", trade: null });
    expect(await rules.queries.findUser(user.id)).toEqual(expect.objectContaining({ phone: null, trade: null }));
  });

  it("電話格式不對或工種不在清單裡時拒絕，資料不變", async () => {
    const user = await register();

    expect(await rules.commands.updateUser(admin, user.id, { name: "王小明", note: "", phone: "0912" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "電話格式不正確，請輸入像 0912345678 的號碼" },
    });
    expect(
      await rules.commands.updateUser(admin, user.id, { name: "王小明", note: "", trade: "x" as unknown as Trade }),
    ).toEqual({ ok: false, error: { code: "invalid_input", message: "請從清單中選擇工種" } });
    expect(await rules.queries.findUser(user.id)).toEqual(user);
  });
});

describe("修改使用者時沒有改變的欄位", () => {
  const input = { name: "王小明", note: "早班" };
  const unchanged = { name: "王小明", note: "早班", phone: PHONE, trade: "partition" };

  async function saved() {
    const user = await register();
    const updated = await store.users.update(user.id, { note: "早班" });
    if (!updated) throw new Error("setup failed");
    return updated;
  }

  it.each([
    { title: "給相同的電話和工種", raw: { ...input, phone: PHONE, trade: "partition" as Trade } },
    { title: "沒有給電話和工種", raw: input },
    { title: "只多了頭尾空白", raw: { name: " 王小明 ", note: " 早班 ", phone: ` ${PHONE} ` } },
    { title: "電話寫法不同，整理後相同", raw: { ...input, phone: "0912-345-678" } },
  ])("全部相同時儲存成功、回傳目前的資料，不寫操作紀錄：$title", async ({ raw }) => {
    const user = await saved();
    const logged = await rules.queries.listAuditLog();

    expect(await rules.commands.updateUser(admin, user.id, raw)).toEqual({ ok: true, value: user, notifications: [] });
    expect(await rules.queries.listAuditLog()).toEqual(logged);
  });

  it("原本就沒有電話和工種，再清除一次也不寫操作紀錄", async () => {
    const user = await saved();
    const cleared = await store.users.update(user.id, { phone: null, trade: null });
    const logged = await rules.queries.listAuditLog();

    expect(await rules.commands.updateUser(admin, user.id, { ...input, phone: "", trade: null })).toEqual({
      ok: true,
      value: cleared,
      notifications: [],
    });
    expect(await rules.queries.listAuditLog()).toEqual(logged);
  });

  it.each([
    { title: "改名字", change: { name: "王大明" }, after: { ...unchanged, name: "王大明" } },
    { title: "改備註", change: { note: "" }, after: { ...unchanged, note: "" } },
    { title: "改電話", change: { phone: "0987654321" }, after: { ...unchanged, phone: "0987654321" } },
    { title: "改工種", change: { trade: "putty" as Trade }, after: { ...unchanged, trade: "putty" } },
    { title: "清除電話", change: { phone: "" }, after: { ...unchanged, phone: null } },
    { title: "清除工種", change: { trade: null }, after: { ...unchanged, trade: null } },
  ])("只有一個欄位改變時照樣寫一筆，摘要格式不變：$title", async ({ change, after }) => {
    const user = await saved();
    const logged = await rules.queries.listAuditLog();

    expect((await rules.commands.updateUser(admin, user.id, { ...input, ...change })).ok).toBe(true);

    const [latest, ...rest] = await rules.queries.listAuditLog();
    expect(rest).toEqual(logged);
    expect(latest).toMatchObject({ action: "user.updated", target: { type: "user", id: user.id } });
    expect(latest.summary).toEqual({ before: unchanged, after });
  });

  it("沒有權限的人用相同的值儲存，仍然被拒絕", async () => {
    const user = await saved();

    expect(await rules.commands.updateUser({ actor: { type: "user", userId: user.id }, now: admin.now }, user.id, input)).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有管理者可以執行這個動作" },
    });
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
