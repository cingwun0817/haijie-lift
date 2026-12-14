import { beforeEach, describe, expect, it } from "vitest";
import { UniqueViolationError, type Store } from "./store";

/**
 * 儲存介面的共用測試。記憶體版與 MariaDB 版都要跑這一組，確認行為一致。
 * makeStore 每次都要回傳一份乾淨的儲存。
 */
export function describeStoreContract(name: string, makeStore: () => Promise<Store>) {
  describe(`儲存介面：${name}`, () => {
    let store: Store;

    beforeEach(async () => {
      store = await makeStore();
    });

    describe("自走車", () => {
      it("新增後可以用 id 和編號找到", async () => {
        const lift = await store.lifts.insert({ code: "A-01", name: "一號車", note: "n", status: "available" });

        expect(await store.lifts.findById(lift.id)).toEqual({
          id: lift.id,
          code: "A-01",
          name: "一號車",
          note: "n",
          status: "available",
        });
        expect(await store.lifts.findByCode("A-01")).toEqual(lift);
        expect(await store.lifts.findById(lift.id + 1000)).toBeNull();
        expect(await store.lifts.findByCode("nope")).toBeNull();
      });

      it("列表依編號排序", async () => {
        await store.lifts.insert({ code: "B-02", name: "b", note: "", status: "available" });
        await store.lifts.insert({ code: "A-01", name: "a", note: "", status: "maintenance" });

        expect((await store.lifts.list()).map((l) => l.code)).toEqual(["A-01", "B-02"]);
      });

      it("編號重複時丟出唯一性錯誤", async () => {
        await store.lifts.insert({ code: "A-01", name: "a", note: "", status: "available" });

        await expect(
          store.lifts.insert({ code: "A-01", name: "b", note: "", status: "available" }),
        ).rejects.toBeInstanceOf(UniqueViolationError);
        expect(await store.lifts.list()).toHaveLength(1);
      });

      it("更新只改指定欄位；找不到時回傳 null", async () => {
        const lift = await store.lifts.insert({ code: "A-01", name: "a", note: "x", status: "available" });

        expect(await store.lifts.update(lift.id, { note: "y" })).toEqual({ ...lift, note: "y" });
        expect(await store.lifts.findById(lift.id)).toEqual({ ...lift, note: "y" });
        expect(await store.lifts.update(lift.id + 1000, { note: "z" })).toBeNull();
      });

      it("在交易中鎖住並讀取一台自走車；找不到時回傳 null", async () => {
        const lift = await store.lifts.insert({ code: "A-01", name: "a", note: "", status: "maintenance" });

        const locked = await store.transaction(async (tx) => [await tx.lifts.lock(lift.id), await tx.lifts.lock(lift.id + 1000)]);

        expect(locked).toEqual([lift, null]);
      });
    });

    describe("使用者", () => {
      const base = {
        lineUserId: "U0001",
        name: "王小明",
        status: "pending",
        role: "user",
        note: "",
        createdAt: new Date("2026-12-13T01:00:00.000Z"),
      } as const;

      it("新增後可以用 id 和 LINE user ID 找到", async () => {
        const user = await store.users.insert(base);

        expect(await store.users.findById(user.id)).toEqual({ id: user.id, ...base });
        expect(await store.users.findByLineUserId("U0001")).toEqual(user);
        expect(await store.users.findById(user.id + 1000)).toBeNull();
        expect(await store.users.findByLineUserId("U9999")).toBeNull();
      });

      it("LINE user ID 重複時丟出唯一性錯誤", async () => {
        await store.users.insert(base);

        await expect(store.users.insert({ ...base, name: "另一位" })).rejects.toBeInstanceOf(UniqueViolationError);
        expect(await store.users.list()).toHaveLength(1);
      });

      it("LINE user ID 區分大小寫", async () => {
        await store.users.insert({ ...base, lineUserId: "Uabc" });
        await store.users.insert({ ...base, lineUserId: "UABC" });

        expect(await store.users.list()).toHaveLength(2);
      });

      it("列表依 id 排序", async () => {
        const a = await store.users.insert({ ...base, lineUserId: "U1" });
        const b = await store.users.insert({ ...base, lineUserId: "U2", status: "active" });

        expect((await store.users.list()).map((u) => u.id)).toEqual([a.id, b.id]);
      });

      it("更新只改指定欄位；找不到時回傳 null", async () => {
        const user = await store.users.insert(base);

        expect(await store.users.update(user.id, { status: "active" })).toEqual({ ...user, status: "active" });
        expect(await store.users.update(user.id, { name: "王大明", note: "早班" })).toEqual({
          ...user,
          status: "active",
          name: "王大明",
          note: "早班",
        });
        expect(await store.users.update(user.id + 1000, { note: "z" })).toBeNull();
      });

      it("角色原樣讀回，可以更新", async () => {
        const boss = await store.users.insert({ ...base, lineUserId: "U2", role: "super_manager" });
        expect(await store.users.findById(boss.id)).toEqual({ ...boss, role: "super_manager" });

        const user = await store.users.insert(base);
        expect(await store.users.update(user.id, { role: "manager" })).toEqual({ ...user, role: "manager" });
        expect((await store.users.findById(user.id))?.role).toBe("manager");
      });
    });

    describe("預約", () => {
      const createdAt = new Date("2026-12-13T01:00:00.000Z");
      let lift1: number, lift2: number, user1: number, user2: number;
      const base = (liftId: number, userId: number, date: string) => ({
        date,
        liftId,
        userId,
        createdAt,
        createdBy: { type: "user" as const, userId },
      });

      beforeEach(async () => {
        lift1 = (await store.lifts.insert({ code: "A-01", name: "a", note: "", status: "available" })).id;
        lift2 = (await store.lifts.insert({ code: "B-01", name: "b", note: "", status: "available" })).id;
        const u = { name: "u", status: "active", role: "user", note: "", createdAt } as const;
        user1 = (await store.users.insert({ ...u, lineUserId: "U1" })).id;
        user2 = (await store.users.insert({ ...u, lineUserId: "U2" })).id;
      });

      it("新增後是有效預約，原樣讀回", async () => {
        const r = await store.reservations.insert(base(lift1, user2, "2026-12-14"));

        expect(r).toEqual({
          id: r.id,
          status: "active",
          cancelledAt: null,
          cancelledBy: null,
          ...base(lift1, user2, "2026-12-14"),
        });
        expect(await store.reservations.findById(r.id)).toEqual(r);
        expect(await store.reservations.findById(r.id + 1000)).toBeNull();
        expect(await store.reservations.listActive({ from: "2026-12-14", to: "2026-12-14" })).toEqual([r]);
      });

      it("列出日期範圍內（含頭尾）的有效預約，依日期再依 id 排序", async () => {
        const d16 = await store.reservations.insert(base(lift1, user1, "2026-12-16"));
        const d14a = await store.reservations.insert(base(lift1, user2, "2026-12-14"));
        const d14b = await store.reservations.insert(base(lift2, user1, "2026-12-14"));
        await store.reservations.insert(base(lift1, user1, "2026-12-13"));
        await store.reservations.insert(base(lift1, user1, "2026-12-17"));

        expect(await store.reservations.listActive({ from: "2026-12-14", to: "2026-12-16" })).toEqual([d14a, d14b, d16]);
      });

      it("同一天同一台自走車只能有一筆有效預約", async () => {
        await store.reservations.insert(base(lift1, user1, "2026-12-14"));

        await expect(store.reservations.insert(base(lift1, user2, "2026-12-14"))).rejects.toEqual(
          new UniqueViolationError("liftDate"),
        );
        expect(await store.reservations.listActive({ from: "2026-12-14", to: "2026-12-14" })).toHaveLength(1);
      });

      it("同一天同一位使用者只能有一筆有效預約", async () => {
        await store.reservations.insert(base(lift1, user1, "2026-12-14"));

        await expect(store.reservations.insert(base(lift2, user1, "2026-12-14"))).rejects.toEqual(
          new UniqueViolationError("userDate"),
        );
      });

      it("建立者可以是管理者", async () => {
        const r = await store.reservations.insert({
          ...base(lift1, user1, "2026-12-14"),
          createdBy: { type: "admin", adminId: 9 },
        });

        expect(await store.reservations.listActive({ from: "2026-12-14", to: "2026-12-14" })).toEqual([r]);
      });

      it("取消後標示為已取消，記下時間和操作者；不再出現在有效預約中，但仍然找得到", async () => {
        const r = await store.reservations.insert(base(lift1, user1, "2026-12-14"));
        const at = new Date("2026-12-13T05:00:00.000Z");

        const cancelled = await store.reservations.cancel(r.id, { at, by: { type: "admin", adminId: 3 } });

        expect(cancelled).toEqual({ ...r, status: "cancelled", cancelledAt: at, cancelledBy: { type: "admin", adminId: 3 } });
        expect(await store.reservations.findById(r.id)).toEqual(cancelled);
        expect(await store.reservations.listActive({ from: "2026-12-14", to: "2026-12-14" })).toEqual([]);
      });

      it("取消找不到或已經取消的預約時回傳 null，不做任何修改", async () => {
        const r = await store.reservations.insert(base(lift1, user1, "2026-12-14"));
        const first = await store.reservations.cancel(r.id, { at: createdAt, by: { type: "user", userId: user1 } });

        expect(
          await store.reservations.cancel(r.id, { at: new Date("2026-12-13T09:00:00Z"), by: { type: "admin", adminId: 1 } }),
        ).toBeNull();
        expect(await store.reservations.findById(r.id)).toEqual(first);
        expect(await store.reservations.cancel(r.id + 1000, { at: createdAt, by: { type: "admin", adminId: 1 } })).toBeNull();
      });

      it("已取消的預約不參與唯一性約束：同一天同一台自走車、同一位使用者可以再預約，取消多次也不衝突", async () => {
        const by = { type: "user" as const, userId: user1 };
        const first = await store.reservations.insert(base(lift1, user1, "2026-12-14"));
        await store.reservations.cancel(first.id, { at: createdAt, by });
        const second = await store.reservations.insert(base(lift1, user1, "2026-12-14"));
        await store.reservations.cancel(second.id, { at: createdAt, by });

        const third = await store.reservations.insert(base(lift1, user2, "2026-12-14"));

        expect(await store.reservations.listActive({ from: "2026-12-14", to: "2026-12-14" })).toEqual([third]);
      });

      it("列出某位使用者某天以後的有效預約，依日期排序", async () => {
        const d16 = await store.reservations.insert(base(lift1, user1, "2026-12-16"));
        const d14 = await store.reservations.insert(base(lift2, user1, "2026-12-14"));
        await store.reservations.insert(base(lift1, user1, "2026-12-12"));
        await store.reservations.insert(base(lift2, user2, "2026-12-15"));
        const cancelled = await store.reservations.insert(base(lift1, user1, "2026-12-15"));
        await store.reservations.cancel(cancelled.id, { at: createdAt, by: { type: "user", userId: user1 } });

        expect(await store.reservations.listActiveForUser(user1, "2026-12-13")).toEqual([d14, d16]);
      });

      it("列出並鎖住某台自走車某天以後的有效預約，依日期再依 id 排序", async () => {
        const d16 = await store.reservations.insert(base(lift1, user1, "2026-12-16"));
        const d14 = await store.reservations.insert(base(lift1, user2, "2026-12-14"));
        await store.reservations.insert(base(lift1, user1, "2026-12-12"));
        await store.reservations.insert(base(lift2, user2, "2026-12-15"));
        const cancelled = await store.reservations.insert(base(lift1, user1, "2026-12-15"));
        await store.reservations.cancel(cancelled.id, { at: createdAt, by: { type: "user", userId: user1 } });

        const locked = await store.transaction((tx) => tx.reservations.lockActiveForLift(lift1, "2026-12-13"));

        expect(locked).toEqual([d14, d16]);
      });

      it("交易撤回時，預約也一起撤回", async () => {
        await expect(
          store.transaction(async (tx) => {
            await tx.reservations.insert(base(lift1, user1, "2026-12-14"));
            throw new Error("boom");
          }),
        ).rejects.toThrow("boom");

        expect(await store.reservations.listActive({ from: "2026-12-14", to: "2026-12-14" })).toEqual([]);
      });
    });

    describe("交易", () => {
      it("成功時保留寫入並回傳結果", async () => {
        const result = await store.transaction(async (tx) => {
          await tx.lifts.insert({ code: "A-01", name: "a", note: "", status: "available" });
          return "done";
        });

        expect(result).toBe("done");
        expect(await store.lifts.list()).toHaveLength(1);
      });

      it("丟出錯誤時撤回交易內的所有寫入", async () => {
        await expect(
          store.transaction(async (tx) => {
            const lift = await tx.lifts.insert({ code: "A-01", name: "a", note: "", status: "available" });
            await tx.auditLog.append({
              occurredAt: new Date("2026-12-13T01:00:00Z"),
              actor: { type: "admin", adminId: 1 },
              actorRole: "system_admin",
              channel: "platform",
              action: "lift.created",
              target: { type: "lift", id: lift.id },
              summary: {},
            });
            throw new Error("boom");
          }),
        ).rejects.toThrow("boom");

        expect(await store.lifts.list()).toEqual([]);
        expect(await store.auditLog.list()).toEqual([]);
      });

      it("同時進行的交易中，一個失敗不會撤回另一個的寫入", async () => {
        let releaseFailing!: () => void;
        const failingMayThrow = new Promise<void>((r) => (releaseFailing = r));

        const failing = store.transaction(async (tx) => {
          await tx.lifts.insert({ code: "FAIL", name: "x", note: "", status: "available" });
          await failingMayThrow;
          throw new Error("boom");
        });
        const succeeding = store.transaction(async (tx) => {
          await tx.lifts.insert({ code: "OK", name: "y", note: "", status: "available" });
        });
        // 讓成功的交易有機會先完成，再讓失敗的交易丟出錯誤
        setTimeout(releaseFailing, 20);

        await expect(failing).rejects.toThrow("boom");
        await succeeding;
        expect((await store.lifts.list()).map((l) => l.code)).toEqual(["OK"]);
      });
    });

    describe("操作紀錄", () => {
      it("寫入的內容原樣讀回，依時間由新到舊排列", async () => {
        const older = await store.auditLog.append({
          occurredAt: new Date("2026-12-13T01:00:00.000Z"),
          actor: { type: "admin", adminId: 1 },
          actorRole: "system_admin",
          channel: "platform",
          action: "lift.created",
          target: { type: "lift", id: 7 },
          summary: { code: "A-01", nested: { n: 1 } },
        });
        const newer = await store.auditLog.append({
          occurredAt: new Date("2026-12-13T02:00:00.000Z"),
          actor: { type: "user", userId: 3 },
          actorRole: "manager",
          channel: "chat",
          action: "lift.updated",
          target: { type: "lift", id: 7 },
          summary: {},
        });

        expect(await store.auditLog.list()).toEqual([newer, older]);
        expect(older).toEqual({
          id: older.id,
          occurredAt: new Date("2026-12-13T01:00:00.000Z"),
          actor: { type: "admin", adminId: 1 },
          actorRole: "system_admin",
          channel: "platform",
          action: "lift.created",
          target: { type: "lift", id: 7 },
          summary: { code: "A-01", nested: { n: 1 } },
        });
        expect(newer).toMatchObject({ actorRole: "manager", channel: "chat" });
      });

      it("同一時間的紀錄，後寫入的排在前面", async () => {
        const at = new Date("2026-12-13T01:00:00.000Z");
        const base = { occurredAt: at, actor: { type: "admin", adminId: 1 } as const, actorRole: "system_admin" as const, channel: "platform" as const, target: { type: "lift", id: 1 } as const, summary: {} };
        const first = await store.auditLog.append({ ...base, action: "lift.created" });
        const second = await store.auditLog.append({ ...base, action: "lift.updated" });

        expect((await store.auditLog.list()).map((e) => e.id)).toEqual([second.id, first.id]);
      });
    });

    describe("管理者", () => {
      it("新增後可以用帳號找到，並計算數量", async () => {
        expect(await store.admins.count()).toBe(0);
        const admin = await store.admins.insert({ username: "boss", passwordHash: "h" });

        expect(await store.admins.findByUsername("boss")).toEqual({ id: admin.id, username: "boss", passwordHash: "h" });
        expect(await store.admins.findByUsername("nobody")).toBeNull();
        expect(await store.admins.count()).toBe(1);
      });

      it("帳號重複時丟出唯一性錯誤", async () => {
        await store.admins.insert({ username: "boss", passwordHash: "h" });

        await expect(store.admins.insert({ username: "boss", passwordHash: "h2" })).rejects.toBeInstanceOf(
          UniqueViolationError,
        );
      });
    });
  });
}
