// 補登的 Server Action 回傳給畫面的內容（#203）：這次 LINE 通知的結果，和補好的那段；讀不到那段（null）和沒有有效的日子（空陣列）分得出來。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addDaysToDate, taipeiDate } from "@/lib/taipei-time";
import { createLineAdapter, type LineAdapter } from "@/line/adapter";
import { createRecordingLineClient } from "@/line/client";
import { createMemoryStore } from "@/reservation/memory-store";
import { createReservationRules, type ReservationRules } from "@/reservation/rules";
import type { Store } from "@/reservation/store";
import { adminReserveAction } from "./actions";

const server = vi.hoisted(() => ({ app: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/app", () => ({ app: () => server.app }));
vi.mock("@/auth/session", () => ({ requireManager: async () => ({ context: { actor: { type: "admin", adminId: 1 } } }) }));

const today = taipeiDate(new Date());
let store: Store;
let rules: ReservationRules;
let line: LineAdapter;
let input: { userId: number; liftId: number; date: string };

beforeEach(async () => {
  store = createMemoryStore();
  rules = createReservationRules(store);
  line = createLineAdapter({ rules, client: createRecordingLineClient(), channelSecret: "s", now: () => new Date() });
  server.app = { rules, line };
  const site = await store.sites.insert({ name: "北廠", status: "active" });
  const lift = await store.lifts.insert({ siteId: site.id, serialNumber: "SN-1", code: "A-01", name: "一號車", note: "", status: "available" });
  const user = await store.users.insert({ lineUserId: "U-1", name: "王小明", status: "active", role: "user", note: "", phone: "0912345678", trade: "partition", createdAt: new Date() });
  input = { userId: user.id, liftId: lift.id, date: today };
});

describe("adminReserveAction", () => {
  it("有發送時回傳已發送和補好的那段；整段都是過去的日期時沒有發送結果", async () => {
    expect(await adminReserveAction(input)).toMatchObject({ ok: true, notification: "sent", segments: [{ activeFrom: today, activeTo: today, userName: "王小明" }] });

    const yesterday = addDaysToDate(today, -1);
    expect(await adminReserveAction({ ...input, date: yesterday })).toMatchObject({ ok: true, notification: null, segments: [{ activeFrom: yesterday }] });
  });

  it("補登成立但讀不到補好的那段時，segments 是 null，仍回傳發送結果", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = async () => {
      throw new Error("資料庫斷線");
    };
    server.app = { rules: { ...rules, queries: { ...rules.queries, reservationList: failing } }, line };

    expect(await adminReserveAction(input)).toEqual({ ok: true, notification: "sent", segments: null });
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it("補好的那段已經沒有有效的日子時，segments 是空陣列", async () => {
    // 補登成立之後、讀取之前，被別的管理者取消
    const cancelledMeanwhile: LineAdapter["deliverNotifications"] = async (notifications) => {
      const report = await line.deliverNotifications(notifications);
      const { rows } = await rules.queries.reservationList();
      await rules.commands.adminCancelReservation({ actor: { type: "admin", adminId: 1 }, now: new Date() }, rows[0].reservation.id);
      return report;
    };
    server.app = { rules, line: { ...line, deliverNotifications: cancelledMeanwhile } };

    expect(await adminReserveAction(input)).toEqual({ ok: true, notification: "sent", segments: [] });
  });
});
