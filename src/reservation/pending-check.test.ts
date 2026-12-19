import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { CommandContext, Lift, Site, User } from "./types";

// 台灣時間 2026-12-13（日）早上 9 點
const now = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

let rules: ReservationRules;
let north: Site;

beforeEach(async () => {
  rules = createReservationRules(createMemoryStore());
  const created = await rules.commands.createSite(admin, { name: "北廠" });
  if (!created.ok) throw new Error("setup failed");
  north = created.value;
});

async function lift(serialNumber: string, code: string | null): Promise<Lift> {
  const result = await rules.commands.createLift(admin, { siteId: north.id, serialNumber, code: code ?? "", name: "車", note: "" });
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

const PENDING_MESSAGE = "自走車 北廠 進場檢查中（出廠序號 SN-9）還沒有車號，進場檢查完才能預約";

describe("進場檢查中（還沒有車號）的自走車", () => {
  it("使用者不能預約，聊天室預約前的檢查也擋下", async () => {
    const pending = await lift("SN-9", null);
    const ming = await user("王小明");
    const input = { liftId: pending.id, startDate: "2026-12-14", endDate: "2026-12-15" };

    expect(await rules.commands.reserve(as(ming), input)).toEqual({ ok: false, error: { code: "lift_unavailable", message: PENDING_MESSAGE } });
    expect(await rules.queries.checkReserve(as(ming), input)).toEqual({ code: "lift_unavailable", message: PENDING_MESSAGE });
  });

  it("管理者也不能補登", async () => {
    const pending = await lift("SN-9", null);
    const ming = await user("王小明");

    expect(await rules.commands.adminReserve(admin, { userId: ming.id, liftId: pending.id, startDate: "2026-12-14", endDate: "2026-12-14" })).toEqual({
      ok: false,
      error: { code: "lift_unavailable", message: PENDING_MESSAGE },
    });
  });

  it("不能被改派過去（整段或其中幾天），原本的預約不變", async () => {
    const a01 = await lift("SN-1", "A-01");
    const pending = await lift("SN-9", null);
    const ming = await user("王小明");
    const reserved = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-16" });
    if (!reserved.ok) throw new Error("setup failed");

    expect(await rules.commands.reassignReservation(admin, reserved.value.id, pending.id)).toEqual({
      ok: false,
      error: { code: "lift_unavailable", message: PENDING_MESSAGE },
    });
    expect(await rules.commands.reassignReservation(admin, reserved.value.id, pending.id, { from: "2026-12-15", to: "2026-12-15" })).toEqual({
      ok: false,
      error: { code: "lift_unavailable", message: PENDING_MESSAGE },
    });
    expect((await rules.queries.myReservations(ming.id, now))[0].reservation).toMatchObject({ liftId: a01.id, activeDays: 3 });
  });

  it("給了車號以後就可以預約", async () => {
    const pending = await lift("SN-9", null);
    const ming = await user("王小明");
    await rules.commands.updateLift(admin, pending.id, { name: "車", note: "", code: "A-09" });

    const result = await rules.commands.reserve(as(ming), { liftId: pending.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    expect(result).toMatchObject({ ok: true, value: { liftCode: "A-09", liftSerialNumber: "SN-9" } });
  });

  it("選車卡片（整段都可以預約的車）和某天可預約的車不列出進場檢查中的車", async () => {
    const a01 = await lift("SN-1", "A-01");
    await lift("SN-9", null);

    const range = await rules.queries.availableLiftsForRange({ from: "2026-12-14", to: "2026-12-15" }, { siteId: north.id });
    expect(range.map((l) => l.lift.id)).toEqual([a01.id]);
    expect((await rules.queries.availableLifts("2026-12-14")).map((l) => l.id)).toEqual([a01.id]);
  });

  it("車況表仍然列出進場檢查中的車，每一格標示進場檢查中；排在同廠區有車號的車後面", async () => {
    const pending = await lift("SN-9", null);
    const a01 = await lift("SN-1", "A-01");

    const board = await rules.queries.board(now);

    expect(board.rows.map((r) => r.lift.id)).toEqual([a01.id, pending.id]);
    expect(new Set(board.rows[1].cells.map((c) => c.state))).toEqual(new Set(["pending_check"]));
    expect(new Set(board.rows[0].cells.map((c) => c.state))).toEqual(new Set(["available"]));
  });
});
