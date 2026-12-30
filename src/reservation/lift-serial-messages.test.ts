import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { CommandContext, Lift, Site, User } from "./types";

// 規則模組的錯誤訊息（LINE 和平台共用）以「廠區＋出廠序號」稱呼自走車；車號重複的訊息照舊寫車號

// 台灣時間 2026-12-13（日）早上 9 點
const now = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };
const day = { startDate: "2026-12-14", endDate: "2026-12-14" };

let rules: ReservationRules;
let north: Site;
let south: Site;

beforeEach(async () => {
  rules = createReservationRules(createMemoryStore());
  north = await site("北部廠區");
  south = await site("南部廠區");
});

async function site(name: string): Promise<Site> {
  const result = await rules.commands.createSite(admin, { name });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

async function lift(serialNumber: string, code: string | undefined, at: Site = north): Promise<Lift> {
  const result = await rules.commands.createLift(admin, { siteId: at.id, serialNumber, code, name: "三號車", note: "" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

async function user(name: string): Promise<User> {
  const result = await rules.commands.registerUser({ now }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  const activated = await rules.commands.activateUser(admin, result.value.id);
  if (!activated.ok) throw new Error(`setup failed: ${activated.error.message}`);
  return activated.value;
}

const as = (u: User): CommandContext => ({ actor: { type: "user", userId: u.id }, now });

function errorOf(result: { ok: boolean; error?: { message: string } }): string {
  if (result.ok || !result.error) throw new Error("expected a rule error");
  return result.error.message;
}

describe("規則模組的錯誤訊息用出廠序號稱呼自走車", () => {
  it("已被預約、自己已經預約了", async () => {
    const l = await lift("19827", "3");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(as(ming), { liftId: l.id, ...day });

    expect(errorOf(await rules.commands.reserve(as(hua), { liftId: l.id, ...day }))).toBe(
      "自走車 北部廠區 19827 在 12/14（一）已被王小明預約，請改選別台或換日期",
    );
    expect(errorOf(await rules.commands.reserve(as(ming), { liftId: l.id, ...day }))).toBe("你在 12/14（一）已經預約了自走車 北部廠區 19827");
  });

  it("維修中不能預約、已經是維修中", async () => {
    const l = await lift("19827", "3");
    const ming = await user("王小明");
    await rules.commands.setLiftStatus(admin, l.id, "maintenance");

    expect(errorOf(await rules.commands.reserve(as(ming), { liftId: l.id, ...day }))).toBe("自走車 北部廠區 19827 維修中，不能預約");
    expect(errorOf(await rules.commands.setLiftStatus(admin, l.id, "maintenance"))).toBe("自走車 北部廠區 19827 已經是維修中");
  });

  it("已除役", async () => {
    const l = await lift("19827", "3");
    await rules.commands.setLiftStatus(admin, l.id, "retired");

    expect(errorOf(await rules.commands.moveLift(admin, l.id, { siteId: south.id }))).toBe("自走車 北部廠區 19827 已除役，不能換廠區");
  });

  it("進場檢查中（沒有車號）不能預約", async () => {
    const l = await lift("19827", undefined);
    const ming = await user("王小明");

    expect(errorOf(await rules.commands.reserve(as(ming), { liftId: l.id, ...day }))).toBe("自走車 北部廠區 19827 還沒有車號，進場檢查完才能預約");
  });

  it("已經是這台、已經在這個廠區", async () => {
    const l = await lift("19827", "3");
    const ming = await user("王小明");
    const reserved = await rules.commands.reserve(as(ming), { liftId: l.id, ...day });
    if (!reserved.ok) throw new Error("setup failed");

    expect(errorOf(await rules.commands.reassignReservation(admin, reserved.value.id, l.id))).toBe("這筆預約已經是自走車 北部廠區 19827，請選別台");
    expect(errorOf(await rules.commands.moveLift(admin, l.id, { siteId: north.id }))).toBe("自走車 北部廠區 19827 已經在北部廠區");
  });

  it("今天起還有預約不能改車號", async () => {
    const l = await lift("19827", "3");
    const ming = await user("王小明");
    await rules.commands.reserve(as(ming), { liftId: l.id, ...day });

    expect(errorOf(await rules.commands.updateLift(admin, l.id, { name: "三號車", note: "", code: "5" }))).toBe(
      "北部廠區 19827 今天起還有預約，不能改車號；等這些預約結束或取消後再改",
    );
  });

  it("停用廠區時列出還沒除役的車的出廠序號", async () => {
    await lift("19827", "3");
    await lift("20311", undefined);

    expect(errorOf(await rules.commands.disableSite(admin, north.id))).toBe(
      "廠區「北部廠區」還有 2 台未除役的自走車（19827、20311），請先除役或換到別的廠區",
    );
  });

  it("車號重複的訊息照舊寫車號", async () => {
    await lift("19827", "3");

    expect(errorOf(await rules.commands.createLift(admin, { siteId: north.id, serialNumber: "20311", code: "3", name: "四號車", note: "" }))).toBe(
      "北部廠區已經有車號「3」的自走車",
    );
  });
});
