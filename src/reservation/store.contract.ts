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
    });

    describe("使用者", () => {
      const base = {
        lineUserId: "U0001",
        name: "王小明",
        status: "pending",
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
          action: "lift.created",
          target: { type: "lift", id: 7 },
          summary: { code: "A-01", nested: { n: 1 } },
        });
        const newer = await store.auditLog.append({
          occurredAt: new Date("2026-12-13T02:00:00.000Z"),
          actor: { type: "user", userId: 3 },
          action: "lift.updated",
          target: { type: "lift", id: 7 },
          summary: {},
        });

        expect(await store.auditLog.list()).toEqual([newer, older]);
        expect(older).toEqual({
          id: older.id,
          occurredAt: new Date("2026-12-13T01:00:00.000Z"),
          actor: { type: "admin", adminId: 1 },
          action: "lift.created",
          target: { type: "lift", id: 7 },
          summary: { code: "A-01", nested: { n: 1 } },
        });
      });

      it("同一時間的紀錄，後寫入的排在前面", async () => {
        const at = new Date("2026-12-13T01:00:00.000Z");
        const base = { occurredAt: at, actor: { type: "admin", adminId: 1 } as const, target: { type: "lift", id: 1 } as const, summary: {} };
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
