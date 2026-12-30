import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Lift, LiftStatus, Role, Site } from "./types";

const now = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

let store: Store;
let rules: ReservationRules;
let north: Site;
let south: Site;

beforeEach(async () => {
  store = createMemoryStore();
  rules = createReservationRules(store);
  north = await store.sites.insert({ name: "北廠", status: "active" });
  south = await store.sites.insert({ name: "南廠", status: "active" });
});

/** 北廠的一台車，設成指定的狀態；code 是 null 時是進場檢查中 */
async function lift(status: LiftStatus, code: string | null = "A-01"): Promise<Lift> {
  const created = await rules.commands.createLift(admin, {
    siteId: north.id,
    serialNumber: "SN-0001",
    code: code ?? "",
    name: "一號車",
    note: "停在 B1",
  });
  if (!created.ok) throw new Error(created.error.message);
  if (status === "available") return created.value;
  const changed = await rules.commands.setLiftStatus(admin, created.value.id, status);
  if (!changed.ok) throw new Error(changed.error.message);
  return changed.value.lift;
}

/** 平台上某個角色的使用者 */
async function onPlatform(role: Role): Promise<CommandContext> {
  const user = await store.users.insert({ lineUserId: `U-${role}`, name: role, status: "active", role, note: "", createdAt: now });
  return { actor: { type: "user", userId: user.id }, now, channel: "platform" };
}

/** 執行被擋下的指令：回傳 lift_retired 和說明，車子的所有欄位不變，也不寫操作紀錄 */
async function expectRetired(car: Lift, run: () => Promise<unknown>, message: string) {
  const logged = await rules.queries.listAuditLog();
  expect(await run()).toEqual({ ok: false, error: { code: "lift_retired", message } });
  expect(await rules.queries.findLift(car.id)).toEqual(car);
  expect(await rules.queries.listAuditLog()).toEqual(logged);
}

describe("已除役的車：換廠區", () => {
  it.each([{ confirmed: undefined }, { confirmed: true }])("不能換廠區，車和操作紀錄都不變（confirmed: $confirmed）", async ({ confirmed }) => {
    const car = await lift("retired");

    await expectRetired(
      car,
      () => rules.commands.moveLift(admin, car.id, { siteId: south.id, code: "S-01", confirmed }),
      "自走車 北廠 SN-0001 已除役，不能換廠區",
    );
  });

  it("還留著今天起的有效預約時，直接說明已除役，不會先要求確認", async () => {
    const car = await lift("available");
    const registered = await rules.commands.registerUser({ now }, { lineUserId: "U-ming", name: "王小明", phone: "0912345678", trade: "partition" });
    if (!registered.ok) throw new Error(registered.error.message);
    await rules.commands.activateUser(admin, registered.value.id);
    const reserved = await rules.commands.adminReserve(admin, {
      userId: registered.value.id, liftId: car.id, startDate: "2026-12-14", endDate: "2026-12-14",
    });
    if (!reserved.ok) throw new Error(reserved.error.message);
    // 除役的指令會取消預約，這裡直接把狀態寫進儲存，留下預約
    const retired = await store.lifts.update(car.id, { status: "retired" });

    await expectRetired(
      retired!,
      () => rules.commands.moveLift(admin, car.id, { siteId: south.id }),
      "自走車 北廠 SN-0001 已除役，不能換廠區",
    );
  });
});

describe("已除役的車：編輯", () => {
  it.each([
    { title: "名稱和車號跟目前相同", code: "A-01", input: { name: " 一號車 ", code: " A-01 " } },
    { title: "沒有給車號", code: "A-01", input: { name: "一號車" } },
    { title: "原本就沒有車號，送出空白的車號", code: null, input: { name: "一號車", code: "" } },
  ])("可以只改備註，寫入操作紀錄：$title", async ({ code, input }) => {
    const car = await lift("retired", code);

    const result = await rules.commands.updateLift(admin, car.id, { ...input, note: "已拆解" });

    expect(result).toEqual({ ok: true, value: { ...car, note: "已拆解" }, notifications: [] });
    expect(await rules.queries.findLift(car.id)).toEqual({ ...car, note: "已拆解" });
    expect((await rules.queries.listAuditLog())[0]).toMatchObject({
      action: "lift.updated",
      target: { type: "lift", id: car.id },
      summary: { before: { name: "一號車", note: "停在 B1" }, after: { name: "一號車", note: "已拆解" } },
    });
  });

  it.each([
    { title: "改名稱", code: "A-01", input: { name: "新名稱", code: "A-01" }, label: "北廠 SN-0001" },
    { title: "改車號", code: "A-01", input: { name: "一號車", code: "A-99" }, label: "北廠 SN-0001" },
    { title: "清空車號", code: "A-01", input: { name: "一號車", code: "" }, label: "北廠 SN-0001" },
    { title: "原本沒有車號，填上車號", code: null, input: { name: "一號車", code: "A-01" }, label: "北廠 SN-0001" },
  ])("不能改名稱和車號，一起送出的備註也不會存：$title", async ({ code, input, label }) => {
    const car = await lift("retired", code);

    await expectRetired(
      car,
      () => rules.commands.updateLift(admin, car.id, { ...input, note: "已拆解" }),
      `自走車 ${label} 已除役，只能改備註`,
    );
  });

  it.each([
    { title: "給相同的車號", input: { name: "一號車", note: "停在 B1", code: "A-01" } },
    { title: "沒有給車號", input: { name: "一號車", note: "停在 B1" } },
  ])("沒有改任何欄位時儲存成功，不寫操作紀錄：$title", async ({ input }) => {
    const car = await lift("retired");
    const logged = await rules.queries.listAuditLog();

    expect(await rules.commands.updateLift(admin, car.id, input)).toEqual({ ok: true, value: car, notifications: [] });
    expect(await rules.queries.listAuditLog()).toEqual(logged);
  });
});

describe("已除役的車：修正出廠序號", () => {
  it.each(["最高管理者", "系統管理員"])("%s也不能修正出廠序號", async (who) => {
    const ctx = who === "最高管理者" ? await onPlatform("super_manager") : admin;
    const car = await lift("retired");

    await expectRetired(
      car,
      () => rules.commands.correctLiftSerialNumber(ctx, car.id, "SN-9999"),
      "自走車 北廠 SN-0001 已除役，不能修正出廠序號",
    );
  });
});

describe("未除役的車不受影響", () => {
  it.each([
    { title: "可用", status: "available" as const, code: "A-01" },
    { title: "維修中", status: "maintenance" as const, code: "A-01" },
    { title: "進場檢查中", status: "available" as const, code: null },
  ])("$title 的車照樣可以編輯、修正出廠序號、換廠區", async ({ status, code }) => {
    const car = await lift(status, code);

    expect(await rules.commands.updateLift(admin, car.id, { name: "新名稱", note: "新備註", code: "A-02" })).toMatchObject({ ok: true });
    expect(await rules.commands.correctLiftSerialNumber(admin, car.id, "SN-9999")).toMatchObject({ ok: true });
    expect(await rules.commands.moveLift(admin, car.id, { siteId: south.id, code: "S-01" })).toMatchObject({ ok: true, value: { status: "moved" } });

    expect(await rules.queries.findLift(car.id)).toEqual({
      ...car, siteId: south.id, serialNumber: "SN-9999", code: "S-01", name: "新名稱", note: "新備註",
    });
  });
});
