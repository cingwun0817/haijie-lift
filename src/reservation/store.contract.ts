import { beforeEach, describe, expect, it } from "vitest";
import { UniqueViolationError, type Store } from "./store";
import type { AuditEntry } from "./types";

/**
 * 儲存介面的共用測試。記憶體版與 MariaDB 版都要跑這一組，確認行為一致。
 * makeStore 每次都要回傳一份乾淨的儲存。
 */
export function describeStoreContract(name: string, makeStore: () => Promise<Store>) {
  /** 每台車不同的出廠序號 */
  let serials = 0;
  const sn = () => `SN-${++serials}`;
  /** 預約記下的自走車：測試裡車號和出廠序號由 id 推得，只用來確認原樣存取 */
  const onLift = (liftId: number, siteId: number) => ({ liftId, siteId, liftCode: `L${liftId}`, liftSerialNumber: `SN-L${liftId}` });

  describe(`儲存介面：${name}`, () => {
    let store: Store;

    beforeEach(async () => {
      store = await makeStore();
    });

    describe("廠區", () => {
      it("新增後可以用 id 和名稱找到", async () => {
        const site = await store.sites.insert({ name: "北廠", status: "active" });

        expect(await store.sites.findById(site.id)).toEqual({ id: site.id, name: "北廠", status: "active" });
        expect(await store.sites.findByName("北廠")).toEqual(site);
        expect(await store.sites.findById(site.id + 1000)).toBeNull();
        expect(await store.sites.findByName("南廠")).toBeNull();
      });

      it("在交易中鎖住並讀取一個廠區；找不到時回傳 null", async () => {
        const site = await store.sites.insert({ name: "北廠", status: "disabled" });

        const locked = await store.transaction(async (tx) => [await tx.sites.lock(site.id), await tx.sites.lock(site.id + 1000)]);

        expect(locked).toEqual([site, null]);
      });

      it("名稱重複時丟出唯一性錯誤；改名成別的廠區的名稱也一樣", async () => {
        await store.sites.insert({ name: "北廠", status: "active" });
        const south = await store.sites.insert({ name: "南廠", status: "active" });

        await expect(store.sites.insert({ name: "北廠", status: "disabled" })).rejects.toEqual(
          new UniqueViolationError("siteName"),
        );
        await expect(store.sites.update(south.id, { name: "北廠" })).rejects.toEqual(new UniqueViolationError("siteName"));
        expect((await store.sites.list()).map((s) => s.name)).toEqual(["北廠", "南廠"]);
      });

      it("列表依名稱排序", async () => {
        await store.sites.insert({ name: "B 廠", status: "active" });
        await store.sites.insert({ name: "A 廠", status: "disabled" });

        expect((await store.sites.list()).map((s) => s.name)).toEqual(["A 廠", "B 廠"]);
      });

      it("更新只改指定欄位；找不到時回傳 null", async () => {
        const site = await store.sites.insert({ name: "北廠", status: "active" });

        expect(await store.sites.update(site.id, { status: "disabled" })).toEqual({ ...site, status: "disabled" });
        expect(await store.sites.update(site.id, { name: "北廠二期" })).toEqual({ ...site, name: "北廠二期", status: "disabled" });
        expect(await store.sites.update(site.id + 1000, { name: "x" })).toBeNull();
      });
    });

    describe("自走車", () => {
      let north: number, south: number;

      beforeEach(async () => {
        north = (await store.sites.insert({ name: "北廠", status: "active" })).id;
        south = (await store.sites.insert({ name: "南廠", status: "active" })).id;
      });

      it("新增後可以用 id 和廠區＋編號找到", async () => {
        const lift = await store.lifts.insert({ siteId: north, serialNumber: sn(), code: "A-01", name: "一號車", note: "n", status: "available" });

        expect(await store.lifts.findById(lift.id)).toEqual({
          id: lift.id,
          siteId: north,
          serialNumber: lift.serialNumber,
          code: "A-01",
          name: "一號車",
          note: "n",
          status: "available",
        });
        expect(await store.lifts.findByCode(north, "A-01")).toEqual(lift);
        expect(await store.lifts.findByCode(south, "A-01")).toBeNull();
        expect(await store.lifts.findById(lift.id + 1000)).toBeNull();
        expect(await store.lifts.findByCode(north, "nope")).toBeNull();
      });

      it("列表依編號、再依 id 排序", async () => {
        const b02 = await store.lifts.insert({ siteId: north, serialNumber: sn(), code: "B-02", name: "b", note: "", status: "available" });
        const southA01 = await store.lifts.insert({ siteId: south, serialNumber: sn(), code: "A-01", name: "a", note: "", status: "available" });
        const a01 = await store.lifts.insert({ siteId: north, serialNumber: sn(), code: "A-01", name: "a", note: "", status: "maintenance" });

        expect((await store.lifts.list()).map((l) => l.id)).toEqual([southA01.id, a01.id, b02.id]);
      });

      it("同一廠區內編號重複時丟出唯一性錯誤；不同廠區可以有相同的編號", async () => {
        await store.lifts.insert({ siteId: north, serialNumber: sn(), code: "A-01", name: "a", note: "", status: "available" });

        await expect(
          store.lifts.insert({ siteId: north, serialNumber: sn(), code: "A-01", name: "b", note: "", status: "available" }),
        ).rejects.toEqual(new UniqueViolationError("code"));
        await store.lifts.insert({ siteId: south, serialNumber: sn(), code: "A-01", name: "c", note: "", status: "available" });
        expect(await store.lifts.list()).toHaveLength(2);
      });

      it("編號區分大小寫", async () => {
        await store.lifts.insert({ siteId: north, serialNumber: sn(), code: "a-01", name: "a", note: "", status: "available" });
        await store.lifts.insert({ siteId: north, serialNumber: sn(), code: "A-01", name: "a", note: "", status: "available" });

        expect(await store.lifts.list()).toHaveLength(2);
      });

      it("更新只改指定欄位；找不到時回傳 null", async () => {
        const lift = await store.lifts.insert({ siteId: north, serialNumber: sn(), code: "A-01", name: "a", note: "x", status: "available" });

        expect(await store.lifts.update(lift.id, { note: "y" })).toEqual({ ...lift, note: "y" });
        expect(await store.lifts.findById(lift.id)).toEqual({ ...lift, note: "y" });
        expect(await store.lifts.update(lift.id + 1000, { note: "z" })).toBeNull();
      });

      it("在交易中鎖住並讀取一台自走車；找不到時回傳 null", async () => {
        const lift = await store.lifts.insert({ siteId: north, serialNumber: sn(), code: "A-01", name: "a", note: "", status: "maintenance" });

        const locked = await store.transaction(async (tx) => [await tx.lifts.lock(lift.id), await tx.lifts.lock(lift.id + 1000)]);

        expect(locked).toEqual([lift, null]);
      });

      it("可以換廠區；新廠區已有同編號的車時丟出唯一性錯誤，不做任何修改", async () => {
        const lift = await store.lifts.insert({ siteId: north, serialNumber: sn(), code: "A-01", name: "a", note: "", status: "available" });
        const b01 = await store.lifts.insert({ siteId: north, serialNumber: sn(), code: "B-01", name: "b", note: "", status: "available" });
        await store.lifts.insert({ siteId: south, serialNumber: sn(), code: "B-01", name: "c", note: "", status: "available" });

        expect(await store.lifts.update(lift.id, { siteId: south })).toEqual({ ...lift, siteId: south });
        await expect(store.lifts.update(b01.id, { siteId: south })).rejects.toEqual(new UniqueViolationError("code"));
        expect(await store.lifts.findById(b01.id)).toEqual(b01);
      });

      it("出廠序號在別的廠區、或只和已除役的車重複時存得進去；依出廠序號找車時依 id 全部列出，包括已除役的；區分大小寫", async () => {
        const retired = await store.lifts.insert({ siteId: north, serialNumber: "SN-001", code: "B-01", name: "a", note: "", status: "retired" });
        const inUse = await store.lifts.insert({ siteId: north, serialNumber: "SN-001", code: "A-01", name: "b", note: "", status: "available" });
        const elsewhere = await store.lifts.insert({ siteId: south, serialNumber: "SN-001", code: null, name: "c", note: "", status: "available" });
        const otherCase = await store.lifts.insert({ siteId: north, serialNumber: "sn-001", code: "A-02", name: "d", note: "", status: "available" });

        expect(await store.lifts.listBySerialNumber("SN-001")).toEqual([retired, inUse, elsewhere]);
        expect(await store.lifts.listBySerialNumber("sn-001")).toEqual([otherCase]);
      });

      it("同一廠區兩台未除役的車出廠序號重複時丟出出廠序號的唯一性錯誤（維修中、進場檢查中也算），不做任何修改", async () => {
        const a = await store.lifts.insert({ siteId: north, serialNumber: "SN-001", code: null, name: "a", note: "", status: "maintenance" });
        const b = await store.lifts.insert({ siteId: north, serialNumber: "SN-002", code: "A-02", name: "b", note: "", status: "available" });
        const c = await store.lifts.insert({ siteId: south, serialNumber: "SN-001", code: "S-01", name: "c", note: "", status: "available" });

        await expect(
          store.lifts.insert({ siteId: north, serialNumber: "SN-001", code: "A-03", name: "d", note: "", status: "available" }),
        ).rejects.toEqual(new UniqueViolationError("serialNumber"));
        await expect(store.lifts.update(b.id, { serialNumber: "SN-001" })).rejects.toEqual(new UniqueViolationError("serialNumber"));
        await expect(store.lifts.update(c.id, { siteId: north })).rejects.toEqual(new UniqueViolationError("serialNumber"));
        expect(await store.lifts.list()).toEqual([b, c, a]);
      });

      it("車號重複和出廠序號重複分得出來", async () => {
        await store.lifts.insert({ siteId: north, serialNumber: "SN-001", code: "A-01", name: "a", note: "", status: "available" });

        await expect(
          store.lifts.insert({ siteId: north, serialNumber: "SN-002", code: "A-01", name: "b", note: "", status: "available" }),
        ).rejects.toEqual(new UniqueViolationError("code"));
        await expect(
          store.lifts.insert({ siteId: north, serialNumber: "SN-001", code: "A-02", name: "b", note: "", status: "available" }),
        ).rejects.toEqual(new UniqueViolationError("serialNumber"));
      });

      it("除役後，同一廠區可以再放進同序號的車；可以把出廠序號修改成和已除役的車相同", async () => {
        const old = await store.lifts.insert({ siteId: north, serialNumber: "SN-001", code: "A-01", name: "a", note: "", status: "available" });
        await store.lifts.update(old.id, { status: "retired" });
        const again = await store.lifts.insert({ siteId: north, serialNumber: "SN-001", code: "A-02", name: "b", note: "", status: "available" });
        const other = await store.lifts.insert({ siteId: north, serialNumber: "SN-002", code: "A-03", name: "c", note: "", status: "available" });
        await store.lifts.update(again.id, { status: "retired" });

        expect(await store.lifts.update(other.id, { serialNumber: "SN-001" })).toEqual({ ...other, serialNumber: "SN-001" });
        expect((await store.lifts.listBySerialNumber("SN-001")).map((l) => l.id)).toEqual([old.id, again.id, other.id]);
      });

      it("車號可以空著（進場檢查中）；同一廠區兩台都沒有車號不衝突；列表裡沒有車號的排在最後", async () => {
        const pending1 = await store.lifts.insert({ siteId: north, serialNumber: "SN-001", code: null, name: "a", note: "", status: "available" });
        const pending2 = await store.lifts.insert({ siteId: north, serialNumber: "SN-002", code: null, name: "b", note: "", status: "available" });
        const coded = await store.lifts.insert({ siteId: north, serialNumber: "SN-003", code: "Z-99", name: "c", note: "", status: "available" });

        expect(pending1.code).toBeNull();
        expect(await store.lifts.findById(pending2.id)).toEqual({ ...pending2, code: null });
        expect((await store.lifts.list()).map((l) => l.id)).toEqual([coded.id, pending1.id, pending2.id]);
      });

      it("換廠區時可以同時清空車號，或改成新的車號；新的車號和新廠區的車重複時丟出唯一性錯誤", async () => {
        const lift = await store.lifts.insert({ siteId: north, serialNumber: "SN-001", code: "A-01", name: "a", note: "", status: "available" });
        await store.lifts.insert({ siteId: south, serialNumber: "SN-002", code: "S-01", name: "b", note: "", status: "available" });

        expect(await store.lifts.update(lift.id, { siteId: south, code: null })).toEqual({ ...lift, siteId: south, code: null });
        await expect(store.lifts.update(lift.id, { code: "S-01" })).rejects.toEqual(new UniqueViolationError("code"));
        expect(await store.lifts.update(lift.id, { siteId: north, code: "N-07" })).toEqual({ ...lift, siteId: north, code: "N-07" });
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

        // 沒有給電話和工種時是 null（電話和工種出現之前加入的使用者）
        expect(await store.users.findById(user.id)).toEqual({ id: user.id, ...base, phone: null, trade: null });
        expect(await store.users.findByLineUserId("U0001")).toEqual(user);
        expect(await store.users.findById(user.id + 1000)).toBeNull();
        expect(await store.users.findByLineUserId("U9999")).toBeNull();
      });

      it("在交易中鎖住並讀取一位使用者；找不到時回傳 null", async () => {
        const user = await store.users.insert(base);

        const locked = await store.transaction(async (tx) => [await tx.users.lock(user.id), await tx.users.lock(user.id + 1000)]);

        expect(locked).toEqual([{ ...user, phone: null, trade: null }, null]);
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

      it("電話和工種原樣存取；可以更新，也可以清成 null；undefined 的欄位維持原樣", async () => {
        const user = await store.users.insert({ ...base, phone: "0912345678", trade: "grouting" });

        expect(await store.users.findById(user.id)).toEqual({ ...user, phone: "0912345678", trade: "grouting" });
        expect(await store.users.update(user.id, { phone: "+886223456789", trade: undefined })).toEqual({
          ...user,
          phone: "+886223456789",
        });
        expect(await store.users.update(user.id, { phone: null, trade: null })).toEqual({ ...user, phone: null, trade: null });
        expect(await store.users.findByLineUserId("U0001")).toEqual({ ...user, phone: null, trade: null });
      });
    });

    describe("首次加入的草稿", () => {
      const at = new Date("2026-12-13T01:00:00.000Z");

      it("儲存後可以用 LINE user ID 找到；再存一次時整份覆寫", async () => {
        await store.registrationDrafts.save({ lineUserId: "U1", name: "王小明", phone: null, updatedAt: at });
        const later = new Date("2026-12-13T01:05:00.000Z");
        const saved = await store.registrationDrafts.save({ lineUserId: "U1", name: "王小明", phone: "0912345678", updatedAt: later });

        expect(saved).toEqual({ lineUserId: "U1", name: "王小明", phone: "0912345678", updatedAt: later });
        expect(await store.registrationDrafts.findByLineUserId("U1")).toEqual(saved);
        expect(await store.registrationDrafts.findByLineUserId("u1")).toBeNull();
        expect(await store.registrationDrafts.findByLineUserId("U2")).toBeNull();
      });

      it("刪除後找不到；沒有草稿時刪除不會出錯", async () => {
        await store.registrationDrafts.save({ lineUserId: "U1", name: "a", phone: null, updatedAt: at });
        await store.registrationDrafts.save({ lineUserId: "U2", name: "b", phone: null, updatedAt: at });

        await store.registrationDrafts.delete("U1");
        await store.registrationDrafts.delete("U9");

        expect(await store.registrationDrafts.findByLineUserId("U1")).toBeNull();
        expect(await store.registrationDrafts.findByLineUserId("U2")).toEqual(expect.objectContaining({ name: "b" }));
      });

      it("交易失敗時，交易內的草稿刪除一併撤回", async () => {
        await store.registrationDrafts.save({ lineUserId: "U1", name: "a", phone: null, updatedAt: at });

        await expect(
          store.transaction(async (tx) => {
            await tx.registrationDrafts.delete("U1");
            throw new Error("boom");
          }),
        ).rejects.toThrow("boom");

        expect(await store.registrationDrafts.findByLineUserId("U1")).toEqual(expect.objectContaining({ name: "a" }));
      });
    });

    describe("預約", () => {
      const createdAt = new Date("2026-12-13T01:00:00.000Z");
      const at = new Date("2026-12-13T05:00:00.000Z");
      let site: number, lift1: number, lift2: number, user1: number, user2: number;
      const base = (liftId: number, userId: number, startDate: string, endDate = startDate) => ({
        startDate,
        endDate,
        ...onLift(liftId, site),
        userId,
        createdAt,
        createdBy: { type: "user" as const, userId },
      });
      const day = (r: { id: number; liftId: number; siteId: number; userId: number }, date: string) => ({
        reservationId: r.id,
        date,
        liftId: r.liftId,
        siteId: r.siteId,
        userId: r.userId,
        status: "active" as const,
        cancelReason: null,
        cancelledAt: null,
        cancelledBy: null,
      });
      const dates = (days: { date: string }[]) => days.map((d) => d.date);

      beforeEach(async () => {
        site = (await store.sites.insert({ name: "北廠", status: "active" })).id;
        lift1 = (await store.lifts.insert({ siteId: site, serialNumber: sn(), code: "A-01", name: "a", note: "", status: "available" })).id;
        lift2 = (await store.lifts.insert({ siteId: site, serialNumber: sn(), code: "B-01", name: "b", note: "", status: "available" })).id;
        const u = { name: "u", status: "active", role: "user", note: "", createdAt } as const;
        user1 = (await store.users.insert({ ...u, lineUserId: "U1" })).id;
        user2 = (await store.users.insert({ ...u, lineUserId: "U2" })).id;
      });

      it("預約記下當時的車號和出廠序號；之後車子換車號、出廠序號也不影響", async () => {
        const r = await store.reservations.insert({ ...base(lift1, user1, "2026-12-14"), liftCode: "A-01", liftSerialNumber: "SN-A01" });
        await store.lifts.update(lift1, { code: "A-99", serialNumber: "SN-NEW" });

        expect(await store.reservations.findById(r.id)).toMatchObject({ liftCode: "A-01", liftSerialNumber: "SN-A01" });
        expect((await store.reservations.list())[0]).toMatchObject({ liftCode: "A-01", liftSerialNumber: "SN-A01" });
      });

      it("新增一段日期後是有效預約，原樣讀回，範圍裡每一天都有一列有效的預約日", async () => {
        const r = await store.reservations.insert(base(lift1, user2, "2026-12-14", "2026-12-16"));

        expect(r).toEqual({
          id: r.id,
          ...base(lift1, user2, "2026-12-14", "2026-12-16"),
          status: "active",
          activeRange: { from: "2026-12-14", to: "2026-12-16" },
          activeDays: 3,
          endedEarly: false,
          note: "",
          splitFromId: null,
          cancelledAt: null,
          cancelledBy: null,
        });
        expect(await store.reservations.findById(r.id)).toEqual(r);
        expect(await store.reservations.findById(r.id + 1000)).toBeNull();
        expect(await store.reservations.days(r.id)).toEqual([
          day(r, "2026-12-14"),
          day(r, "2026-12-15"),
          day(r, "2026-12-16"),
        ]);
      });

      it("只有一天的預約：開始日和結束日相同", async () => {
        const r = await store.reservations.insert(base(lift1, user1, "2026-12-14"));

        expect(r.activeDays).toBe(1);
        expect(dates(await store.reservations.days(r.id))).toEqual(["2026-12-14"]);
      });

      it("預約的備註原樣存入讀回；取消後仍保留", async () => {
        const r = await store.reservations.insert({ ...base(lift1, user1, "2026-12-14"), note: "早上 7 點到場 🚧" });

        expect(r.note).toBe("早上 7 點到場 🚧");
        expect((await store.reservations.listActiveForUser(user1, "2026-12-13")).map((x) => x.note)).toEqual(["早上 7 點到場 🚧"]);
        await store.reservations.cancelDays(r.id, { from: "2026-12-14", to: "2026-12-14" }, { at, by: { type: "user", userId: user1 }, reason: "user_cancelled" });
        expect((await store.reservations.findById(r.id))?.note).toBe("早上 7 點到場 🚧");
      });

      it("列出日期範圍內（含頭尾）的有效預約日，依日期再依自走車排序", async () => {
        const a = await store.reservations.insert(base(lift2, user1, "2026-12-13", "2026-12-15"));
        const b = await store.reservations.insert(base(lift1, user2, "2026-12-15", "2026-12-17"));

        expect(await store.reservations.listActiveDays({ from: "2026-12-14", to: "2026-12-16" })).toEqual([
          day(a, "2026-12-14"),
          day(b, "2026-12-15"),
          day(a, "2026-12-15"),
          day(b, "2026-12-16"),
        ]);
      });

      it("範圍裡任何一天同一台自走車已有有效預約日時整筆不成立，什麼都沒有寫入", async () => {
        await store.reservations.insert(base(lift1, user1, "2026-12-16"));

        await expect(store.reservations.insert(base(lift1, user2, "2026-12-14", "2026-12-18"))).rejects.toEqual(
          new UniqueViolationError("liftDate"),
        );
        expect(await store.reservations.list({ userId: user2 })).toEqual([]);
        expect(dates(await store.reservations.listActiveDays({ from: "2026-12-14", to: "2026-12-18" }))).toEqual(["2026-12-16"]);
      });

      it("同一位使用者在重疊的日子可以預約別台自走車", async () => {
        const a = await store.reservations.insert(base(lift1, user1, "2026-12-18"));
        const b = await store.reservations.insert(base(lift2, user1, "2026-12-14", "2026-12-18"));

        expect(await store.reservations.listActiveDays({ from: "2026-12-18", to: "2026-12-18" })).toEqual([
          day(a, "2026-12-18"),
          day(b, "2026-12-18"),
        ]);
      });

      it("同一位使用者對同一台自走車已經預約的日子不能再預約一次", async () => {
        await store.reservations.insert(base(lift1, user1, "2026-12-18"));

        await expect(store.reservations.insert(base(lift1, user1, "2026-12-17", "2026-12-18"))).rejects.toEqual(
          new UniqueViolationError("liftDate"),
        );
        expect((await store.reservations.list({ userId: user1 })).length).toBe(1);
      });

      it("建立者可以是管理者", async () => {
        const r = await store.reservations.insert({ ...base(lift1, user1, "2026-12-14"), createdBy: { type: "admin", adminId: 9 } });

        expect((await store.reservations.findById(r.id))?.createdBy).toEqual({ type: "admin", adminId: 9 });
      });

      it("取消其中幾天：記下原因、時間和操作者，回傳被取消的日子；有效範圍和天數跟著改變", async () => {
        const r = await store.reservations.insert(base(lift1, user1, "2026-12-14", "2026-12-17"));

        const cancelled = await store.reservations.cancelDays(
          r.id,
          { from: "2026-12-16", to: "2026-12-20" },
          { at, by: { type: "admin", adminId: 3 }, reason: "maintenance" },
        );

        const done = { status: "cancelled", cancelReason: "maintenance", cancelledAt: at, cancelledBy: { type: "admin", adminId: 3 } };
        expect(cancelled).toEqual([{ ...day(r, "2026-12-16"), ...done }, { ...day(r, "2026-12-17"), ...done }]);
        expect(await store.reservations.findById(r.id)).toEqual({
          ...r,
          activeRange: { from: "2026-12-14", to: "2026-12-15" },
          activeDays: 2,
        });
        expect(dates(await store.reservations.listActiveDays({ from: "2026-12-14", to: "2026-12-17" }))).toEqual([
          "2026-12-14",
          "2026-12-15",
        ]);
      });

      it("有日子因提早結束而取消時，預約標示為提早結束過；其他原因取消不算", async () => {
        const r = await store.reservations.insert(base(lift1, user1, "2026-12-14", "2026-12-17"));
        await store.reservations.cancelDays(r.id, { from: "2026-12-17", to: "2026-12-17" }, { at, by: { type: "admin", adminId: 3 }, reason: "manager_cancelled" });
        expect((await store.reservations.findById(r.id))?.endedEarly).toBe(false);

        await store.reservations.cancelDays(r.id, { from: "2026-12-15", to: "2026-12-16" }, { at, by: { type: "user", userId: user1 }, reason: "ended_early" });

        expect(await store.reservations.findById(r.id)).toEqual(expect.objectContaining({ endedEarly: true, activeDays: 1 }));
        expect((await store.reservations.list({ userId: user1 }))[0].endedEarly).toBe(true);
      });

      it("每一天都取消後預約是已取消，記下最後一次取消的時間和操作者；已經取消的日子不會再取消", async () => {
        const r = await store.reservations.insert(base(lift1, user1, "2026-12-14", "2026-12-15"));
        const later = new Date("2026-12-13T09:00:00.000Z");
        await store.reservations.cancelDays(r.id, { from: "2026-12-15", to: "2026-12-15" }, { at, by: { type: "admin", adminId: 3 }, reason: "manager_cancelled" });

        const second = await store.reservations.cancelDays(
          r.id,
          { from: "2026-12-14", to: "2026-12-15" },
          { at: later, by: { type: "user", userId: user1 }, reason: "user_cancelled" },
        );

        expect(dates(second)).toEqual(["2026-12-14"]);
        expect(await store.reservations.findById(r.id)).toEqual({
          ...r,
          status: "cancelled",
          activeRange: null,
          activeDays: 0,
          cancelledAt: later,
          cancelledBy: { type: "user", userId: user1 },
        });
        expect(
          await store.reservations.cancelDays(r.id, { from: "2026-12-14", to: "2026-12-15" }, { at, by: { type: "admin", adminId: 1 }, reason: "manager_cancelled" }),
        ).toEqual([]);
        expect((await store.reservations.days(r.id)).map((d) => d.cancelReason)).toEqual(["user_cancelled", "manager_cancelled"]);
      });

      it("取消的日子不參與唯一性約束：同一天同一台自走車、同一位使用者可以再預約", async () => {
        const by = { type: "user" as const, userId: user1 };
        const first = await store.reservations.insert(base(lift1, user1, "2026-12-14", "2026-12-15"));
        await store.reservations.cancelDays(first.id, { from: "2026-12-15", to: "2026-12-15" }, { at, by, reason: "ended_early" });
        const second = await store.reservations.insert(base(lift1, user2, "2026-12-15"));
        await store.reservations.cancelDays(second.id, { from: "2026-12-15", to: "2026-12-15" }, { at, by, reason: "user_cancelled" });

        const third = await store.reservations.insert(base(lift2, user1, "2026-12-15"));

        expect(await store.reservations.listActiveDays({ from: "2026-12-15", to: "2026-12-15" })).toEqual([day(third, "2026-12-15")]);
      });

      it("列出某位使用者某天以後還有有效日子的預約，依開始日排序", async () => {
        const ongoing = await store.reservations.insert(base(lift1, user1, "2026-12-10", "2026-12-13"));
        const later = await store.reservations.insert(base(lift2, user1, "2026-12-16", "2026-12-17"));
        await store.reservations.insert(base(lift1, user1, "2026-12-01", "2026-12-09"));
        await store.reservations.insert(base(lift2, user2, "2026-12-14"));
        const ended = await store.reservations.insert(base(lift1, user1, "2026-12-14", "2026-12-15"));
        await store.reservations.cancelDays(ended.id, { from: "2026-12-14", to: "2026-12-15" }, { at, by: { type: "user", userId: user1 }, reason: "user_cancelled" });

        expect(await store.reservations.listActiveForUser(user1, "2026-12-13")).toEqual([ongoing, later]);
      });

      it("列出並鎖住某台自走車、某位使用者某天以後的有效預約日，依日期排序", async () => {
        const a = await store.reservations.insert(base(lift1, user1, "2026-12-12", "2026-12-14"));
        const b = await store.reservations.insert(base(lift1, user2, "2026-12-16"));
        const c = await store.reservations.insert(base(lift2, user1, "2026-12-15"));
        await store.reservations.cancelDays(a.id, { from: "2026-12-14", to: "2026-12-14" }, { at, by: { type: "user", userId: user1 }, reason: "ended_early" });

        const [forLift, forUser] = await store.transaction(async (tx) => [
          await tx.reservations.lockActiveDaysForLift(lift1, "2026-12-13"),
          await tx.reservations.lockActiveDaysForUser(user1, "2026-12-13"),
        ]);

        expect(forLift).toEqual([day(a, "2026-12-13"), day(b, "2026-12-16")]);
        expect(forUser).toEqual([day(a, "2026-12-13"), day(c, "2026-12-15")]);
      });

      it("在交易中鎖住並讀取一筆預約（已取消的也讀得到）；找不到時回傳 null", async () => {
        const active = await store.reservations.insert({ ...base(lift1, user1, "2026-12-14"), note: "備註" });
        const other = await store.reservations.insert(base(lift2, user2, "2026-12-14"));
        await store.reservations.cancelDays(other.id, { from: "2026-12-14", to: "2026-12-14" }, { at, by: { type: "user", userId: user2 }, reason: "user_cancelled" });
        const cancelled = await store.reservations.findById(other.id);

        const locked = await store.transaction(async (tx) => [
          await tx.reservations.lock(active.id),
          await tx.reservations.lock(other.id),
          await tx.reservations.lock(active.id + 1000),
        ]);

        expect(locked).toEqual([active, cancelled, null]);
      });

      it("整筆改派到別的廠區的車：預約和每一天都改成那台車和廠區，其他欄位不變", async () => {
        const south = (await store.sites.insert({ name: "南廠", status: "active" })).id;
        const lift3 = (await store.lifts.insert({ siteId: south, serialNumber: sn(), code: "C-01", name: "c", note: "", status: "available" })).id;
        const r = await store.reservations.insert({ ...base(lift1, user1, "2026-12-14", "2026-12-15"), note: "備註" });

        const moved = await store.reservations.reassign(r.id, onLift(lift3, south));

        expect(moved).toEqual({ ...r, liftId: lift3, siteId: south, liftCode: `L${lift3}`, liftSerialNumber: `SN-L${lift3}` });
        expect(await store.reservations.findById(r.id)).toEqual(moved);
        expect((await store.reservations.days(r.id)).map((d) => [d.liftId, d.siteId])).toEqual([
          [lift3, south],
          [lift3, south],
        ]);
      });

      it("整筆改派時那台車任何一天已有有效預約日就丟出唯一性錯誤，不做任何修改；找不到或已取消時回傳 null", async () => {
        const r = await store.reservations.insert(base(lift1, user1, "2026-12-14", "2026-12-15"));
        await store.reservations.insert(base(lift2, user2, "2026-12-15"));

        await expect(store.reservations.reassign(r.id, onLift(lift2, site))).rejects.toMatchObject({ field: "liftDate" });
        expect(await store.reservations.findById(r.id)).toEqual(r);
        expect(dates(await store.reservations.days(r.id))).toEqual(["2026-12-14", "2026-12-15"]);
        expect((await store.reservations.days(r.id)).every((d) => d.liftId === lift1)).toBe(true);

        await store.reservations.cancelDays(r.id, { from: "2026-12-14", to: "2026-12-15" }, { at, by: { type: "admin", adminId: 1 }, reason: "manager_cancelled" });
        expect(await store.reservations.reassign(r.id, onLift(lift2, site))).toBeNull();
        expect(await store.reservations.reassign(r.id + 1000, onLift(lift2, site))).toBeNull();
      });

      it("拆段：範圍裡的日子搬到新的預約（同一位使用者、沿用備註、記下從哪一筆拆出來），原本這筆縮成剩下的日子", async () => {
        const r = await store.reservations.insert({ ...base(lift1, user1, "2026-12-14", "2026-12-18"), note: "備註" });
        const by = { type: "admin" as const, adminId: 2 };

        const tail = await store.reservations.split(r.id, { from: "2026-12-17", to: "2026-12-18" }, onLift(lift1, site), { createdAt: at, createdBy: by });

        expect(tail).toEqual({
          id: tail?.id,
          startDate: "2026-12-17",
          endDate: "2026-12-18",
          liftId: lift1,
          siteId: site,
          liftCode: `L${lift1}`,
          liftSerialNumber: `SN-L${lift1}`,
          userId: user1,
          status: "active",
          activeRange: { from: "2026-12-17", to: "2026-12-18" },
          activeDays: 2,
          endedEarly: false,
          createdAt: at,
          createdBy: by,
          note: "備註",
          splitFromId: r.id,
          cancelledAt: null,
          cancelledBy: null,
        });
        expect(await store.reservations.findById(r.id)).toEqual({
          ...r,
          endDate: "2026-12-16",
          activeRange: { from: "2026-12-14", to: "2026-12-16" },
          activeDays: 3,
        });
        expect(dates(await store.reservations.days(tail!.id))).toEqual(["2026-12-17", "2026-12-18"]);
      });

      it("拆段到別的廠區的車：搬過去的日子記成那台車和廠區；那幾天那台車有人預約時丟出唯一性錯誤，不做任何修改", async () => {
        const south = (await store.sites.insert({ name: "南廠", status: "active" })).id;
        const lift3 = (await store.lifts.insert({ siteId: south, serialNumber: sn(), code: "C-01", name: "c", note: "", status: "available" })).id;
        const r = await store.reservations.insert(base(lift1, user1, "2026-12-14", "2026-12-18"));
        await store.reservations.insert(base(lift2, user2, "2026-12-16"));
        const meta = { createdAt: at, createdBy: { type: "admin" as const, adminId: 2 } };

        await expect(store.reservations.split(r.id, { from: "2026-12-15", to: "2026-12-16" }, onLift(lift2, site), meta)).rejects.toMatchObject({
          field: "liftDate",
        });
        expect(await store.reservations.findById(r.id)).toEqual(r);
        expect(await store.reservations.list({ userId: user1 })).toEqual([r]);

        const moved = await store.reservations.split(r.id, { from: "2026-12-15", to: "2026-12-16" }, onLift(lift3, south), meta);

        expect(moved).toMatchObject({
          startDate: "2026-12-15",
          endDate: "2026-12-16",
          liftId: lift3,
          siteId: south,
          liftCode: `L${lift3}`,
          liftSerialNumber: `SN-L${lift3}`,
          splitFromId: r.id,
        });
        expect((await store.reservations.days(moved!.id)).map((d) => [d.date, d.liftId, d.siteId])).toEqual([
          ["2026-12-15", lift3, south],
          ["2026-12-16", lift3, south],
        ]);
        expect(dates(await store.reservations.days(r.id))).toEqual(["2026-12-14", "2026-12-17", "2026-12-18"]);
      });

      it("拆段來源：列出這些預約和一路往上的來源，每筆只列一次、依 id 排序；找不到的不列，空的清單沒有結果", async () => {
        const meta = { createdAt: at, createdBy: { type: "admin" as const, adminId: 2 } };
        const root = await store.reservations.insert(base(lift1, user1, "2026-12-14", "2026-12-18"));
        const child = await store.reservations.split(root.id, { from: "2026-12-16", to: "2026-12-18" }, onLift(lift1, site), meta);
        const grandchild = await store.reservations.split(child!.id, { from: "2026-12-18", to: "2026-12-18" }, onLift(lift1, site), meta);
        const sibling = await store.reservations.split(root.id, { from: "2026-12-15", to: "2026-12-15" }, onLift(lift1, site), meta);
        await store.reservations.insert(base(lift2, user2, "2026-12-14"));

        expect(await store.reservations.splitSources([sibling!.id, grandchild!.id, root.id + 1000])).toEqual([
          { id: root.id, splitFromId: null },
          { id: child!.id, splitFromId: root.id },
          { id: grandchild!.id, splitFromId: child!.id },
          { id: sibling!.id, splitFromId: root.id },
        ]);
        expect(await store.reservations.splitSources([root.id])).toEqual([{ id: root.id, splitFromId: null }]);
        expect(await store.reservations.splitSources([])).toEqual([]);
      });

      it("拆段時找不到這筆或範圍裡沒有日子時回傳 null", async () => {
        const r = await store.reservations.insert(base(lift1, user1, "2026-12-14"));
        const meta = { createdAt: at, createdBy: { type: "admin" as const, adminId: 2 } };

        expect(await store.reservations.split(r.id, { from: "2026-12-20", to: "2026-12-21" }, onLift(lift1, site), meta)).toBeNull();
        expect(await store.reservations.split(r.id + 1000, { from: "2026-12-14", to: "2026-12-14" }, onLift(lift1, site), meta)).toBeNull();
        expect(await store.reservations.list()).toEqual([r]);
      });

      it("依條件列出預約（含已取消），日期範圍有重疊就列出，依建立時間由新到舊、再依 id 由大到小排序；限制筆數時照這個順序截斷", async () => {
        const south = (await store.sites.insert({ name: "南廠", status: "active" })).id;
        const hoursLater = (h: number) => new Date(createdAt.getTime() + h * 3_600_000);
        // 開始日最晚，但最新建立
        const late = await store.reservations.insert({ ...base(lift1, user1, "2026-12-16", "2026-12-18"), createdAt: hoursLater(2) });
        const early = await store.reservations.insert(base(lift2, user2, "2026-12-12", "2026-12-14"));
        // 和 early 同時建立，id 比較大
        const southDay = await store.reservations.insert({ ...base(lift2, user1, "2026-12-15"), siteId: south });
        const cancelled = await store.reservations.insert({ ...base(lift1, user2, "2026-12-15"), createdAt: hoursLater(1) });
        await store.reservations.cancelDays(cancelled.id, { from: "2026-12-15", to: "2026-12-15" }, { at, by: { type: "user", userId: user2 }, reason: "user_cancelled" });
        const ids = async (filter: Parameters<Store["reservations"]["list"]>[0]) => (await store.reservations.list(filter)).map((r) => r.id);

        expect(await ids(undefined)).toEqual([late.id, cancelled.id, southDay.id, early.id]);
        expect(await ids({ from: "2026-12-14", to: "2026-12-15" })).toEqual([cancelled.id, southDay.id, early.id]);
        expect(await ids({ from: "2026-12-17" })).toEqual([late.id]);
        expect(await ids({ to: "2026-12-13" })).toEqual([early.id]);
        expect(await ids({ liftId: lift1 })).toEqual([late.id, cancelled.id]);
        expect(await ids({ userId: user1 })).toEqual([late.id, southDay.id]);
        expect(await ids({ siteId: south })).toEqual([southDay.id]);
        expect(await ids({ siteId: site, userId: user2 })).toEqual([cancelled.id, early.id]);
        expect(await ids({ limit: 2 })).toEqual([late.id, cancelled.id]);
        expect(await ids({ limit: 3 })).toEqual([late.id, cancelled.id, southDay.id]);
      });

      it("預約記下的廠區不隨自走車換廠區而改變", async () => {
        const r = await store.reservations.insert(base(lift1, user1, "2026-12-14"));
        const south = (await store.sites.insert({ name: "南廠", status: "active" })).id;

        await store.lifts.update(lift1, { siteId: south });

        expect((await store.reservations.findById(r.id))?.siteId).toBe(site);
        expect((await store.reservations.days(r.id))[0].siteId).toBe(site);
      });

      it("交易撤回時，預約和它的日子也一起撤回", async () => {
        await expect(
          store.transaction(async (tx) => {
            await tx.reservations.insert(base(lift1, user1, "2026-12-14", "2026-12-15"));
            throw new Error("boom");
          }),
        ).rejects.toThrow("boom");

        expect(await store.reservations.list()).toEqual([]);
        expect(await store.reservations.listActiveDays({ from: "2026-12-14", to: "2026-12-15" })).toEqual([]);
      });
    });

    describe("交易", () => {
      /** 交易內建立一個廠區給自走車使用；交易撤回時也一起撤回 */
      async function siteOf(tx: Store): Promise<number> {
        return (await tx.sites.insert({ name: `廠區 ${Math.random()}`, status: "active" })).id;
      }

      it("成功時保留寫入並回傳結果", async () => {
        const result = await store.transaction(async (tx) => {
          await tx.lifts.insert({ siteId: await siteOf(tx), serialNumber: sn(), code: "A-01", name: "a", note: "", status: "available" });
          return "done";
        });

        expect(result).toBe("done");
        expect(await store.lifts.list()).toHaveLength(1);
      });

      it("丟出錯誤時撤回交易內的所有寫入", async () => {
        await expect(
          store.transaction(async (tx) => {
            const lift = await tx.lifts.insert({ siteId: await siteOf(tx), serialNumber: sn(), code: "A-01", name: "a", note: "", status: "available" });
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
        expect(await store.sites.list()).toEqual([]);
        expect(await store.auditLog.list()).toEqual([]);
      });

      it("同時進行的交易中，一個失敗不會撤回另一個的寫入", async () => {
        let releaseFailing!: () => void;
        const failingMayThrow = new Promise<void>((r) => (releaseFailing = r));

        const failing = store.transaction(async (tx) => {
          await tx.lifts.insert({ siteId: await siteOf(tx), serialNumber: sn(), code: "FAIL", name: "x", note: "", status: "available" });
          await failingMayThrow;
          throw new Error("boom");
        });
        const succeeding = store.transaction(async (tx) => {
          await tx.lifts.insert({ siteId: await siteOf(tx), serialNumber: sn(), code: "OK", name: "y", note: "", status: "available" });
        });
        // 讓成功的交易有機會先完成，再讓失敗的交易丟出錯誤
        setTimeout(releaseFailing, 20);

        await expect(failing).rejects.toThrow("boom");
        await succeeding;
        expect((await store.lifts.list()).map((l) => l.code)).toEqual(["OK"]);
      });
    });

    describe("LINE 通知紀錄", () => {
      const at = (iso: string) => new Date(iso);
      let first: number, second: number, third: number;

      beforeEach(async () => {
        const siteId = (await store.sites.insert({ name: "北廠", status: "active" })).id;
        const lift = await store.lifts.insert({ siteId, serialNumber: sn(), code: "A-01", name: "a", note: "", status: "available" });
        const user = await store.users.insert({ lineUserId: "U1", name: "王小明", status: "active", role: "user", note: "", createdAt: at("2026-12-20T01:00:00.000Z") });
        const insert = async (date: string) =>
          (
            await store.reservations.insert({
              ...onLift(lift.id, siteId),
              startDate: date,
              endDate: date,
              userId: user.id,
              createdAt: at("2026-12-20T01:00:00.000Z"),
              createdBy: { type: "user", userId: user.id },
            })
          ).id;
        first = await insert("2026-12-24");
        second = await insert("2026-12-25");
        third = await insert("2026-12-26");
      });

      it("新增後可以取得每筆預約的紀錄，依預約 id 排序；沒有紀錄的預約不在結果裡", async () => {
        const occurredAt = at("2026-12-21T06:30:00.123Z");
        await store.reservationNotifications.insert([
          { reservationId: second, event: "reassigned", result: "failed", occurredAt },
          { reservationId: first, event: "cancelled", result: "skipped_self", occurredAt },
        ]);

        expect(await store.reservationNotifications.latest([third, second, first])).toEqual([
          { id: expect.any(Number), reservationId: first, event: "cancelled", result: "skipped_self", occurredAt },
          { id: expect.any(Number), reservationId: second, event: "reassigned", result: "failed", occurredAt },
        ]);
      });

      it("同一筆預約有好幾次時只取最後新增的一次，不看時間；沒有問到的預約不回傳", async () => {
        const later = at("2026-12-21T07:00:00.000Z");
        const earlier = at("2026-12-21T06:00:00.000Z");
        await store.reservationNotifications.insert([{ reservationId: first, event: "reassigned", result: "sent", occurredAt: later }]);
        await store.reservationNotifications.insert([{ reservationId: second, event: "reassigned", result: "sent", occurredAt: later }]);
        await store.reservationNotifications.insert([{ reservationId: first, event: "cancelled", result: "failed", occurredAt: earlier }]);

        expect(await store.reservationNotifications.latest([first])).toEqual([
          { id: expect.any(Number), reservationId: first, event: "cancelled", result: "failed", occurredAt: earlier },
        ]);
      });

      it("「預約成功」（補登）的紀錄可以新增和讀取", async () => {
        const occurredAt = at("2026-12-22T06:30:00.000Z");
        await store.reservationNotifications.insert([
          { reservationId: first, event: "reserved", result: "sent", occurredAt },
          { reservationId: second, event: "reserved", result: "failed", occurredAt },
        ]);

        expect(await store.reservationNotifications.latest([first, second])).toEqual([
          { id: expect.any(Number), reservationId: first, event: "reserved", result: "sent", occurredAt },
          { id: expect.any(Number), reservationId: second, event: "reserved", result: "failed", occurredAt },
        ]);
      });

      it("空的清單：新增不做任何事，查詢回傳空陣列", async () => {
        await store.reservationNotifications.insert([]);

        expect(await store.reservationNotifications.latest([])).toEqual([]);
        expect(await store.reservationNotifications.latest([first])).toEqual([]);
      });

      it("其中一筆預約不存在時丟出錯誤，全部不寫入", async () => {
        const occurredAt = at("2026-12-21T06:30:00.000Z");

        await expect(
          store.reservationNotifications.insert([
            { reservationId: first, event: "cancelled", result: "sent", occurredAt },
            { reservationId: third + 1000, event: "cancelled", result: "sent", occurredAt },
          ]),
        ).rejects.toThrow();
        expect(await store.reservationNotifications.latest([first])).toEqual([]);
      });
    });

    describe("報修", () => {
      let siteId: number, liftId: number, userId: number;
      const at = new Date("2026-12-13T01:00:00.000Z");
      const later = new Date("2026-12-13T02:00:00.000Z");

      beforeEach(async () => {
        siteId = (await store.sites.insert({ name: "北廠", status: "active" })).id;
        liftId = (await store.lifts.insert({ siteId, serialNumber: sn(), code: "A-01", name: "一號車", note: "", status: "available" })).id;
        userId = (await store.users.insert({ lineUserId: "U1", name: "王小明", status: "active", role: "user", note: "", createdAt: at })).id;
      });

      it("新增的報修是待處理，可以用 id 找到", async () => {
        const report = await store.repairReports.insert({ liftId, siteId, reporterId: userId, description: "煞車沒反應", createdAt: at });

        const expected = {
          id: report.id,
          liftId,
          siteId,
          reporterId: userId,
          description: "煞車沒反應",
          status: "open",
          createdAt: at,
          resolution: "",
          resolvedAt: null,
          resolvedBy: null,
        };
        expect(report).toEqual(expected);
        expect(await store.repairReports.findById(report.id)).toEqual(expected);
        expect(await store.repairReports.findById(report.id + 1000)).toBeNull();
      });

      it("標記為已處理時記下處理說明、時間和操作者；已經處理過或找不到時回傳 null，不做任何修改", async () => {
        const report = await store.repairReports.insert({ liftId, siteId, reporterId: userId, description: "異音", createdAt: at });

        const resolved = await store.repairReports.resolve(report.id, { at: later, by: { type: "admin", adminId: 1 }, resolution: "已上油" });

        expect(resolved).toEqual({ ...report, status: "resolved", resolution: "已上油", resolvedAt: later, resolvedBy: { type: "admin", adminId: 1 } });
        expect(await store.repairReports.resolve(report.id, { at: later, by: { type: "user", userId }, resolution: "x" })).toBeNull();
        expect(await store.repairReports.findById(report.id)).toEqual(resolved);
        expect(await store.repairReports.resolve(report.id + 1000, { at: later, by: { type: "user", userId }, resolution: "" })).toBeNull();
      });

      it("列表依報修時間由新到舊、同時間依 id 由大到小；可以依狀態和廠區篩選", async () => {
        const south = (await store.sites.insert({ name: "南廠", status: "active" })).id;
        const s01 = (await store.lifts.insert({ siteId: south, serialNumber: sn(), code: "S-01", name: "南廠車", note: "", status: "available" })).id;
        const r1 = await store.repairReports.insert({ liftId, siteId, reporterId: userId, description: "1", createdAt: at });
        const r2 = await store.repairReports.insert({ liftId, siteId, reporterId: userId, description: "2", createdAt: at });
        const r3 = await store.repairReports.insert({ liftId: s01, siteId: south, reporterId: userId, description: "3", createdAt: later });
        await store.repairReports.resolve(r1.id, { at: later, by: { type: "user", userId }, resolution: "" });

        expect((await store.repairReports.list()).map((r) => r.id)).toEqual([r3.id, r2.id, r1.id]);
        expect((await store.repairReports.list({ status: "open" })).map((r) => r.id)).toEqual([r3.id, r2.id]);
        expect((await store.repairReports.list({ siteId })).map((r) => r.id)).toEqual([r2.id, r1.id]);
        expect((await store.repairReports.list({ status: "resolved", siteId })).map((r) => r.id)).toEqual([r1.id]);
        expect(await store.repairReports.list({ status: "resolved", siteId: south })).toEqual([]);
      });

      it("交易丟出錯誤時，報修的新增和處理都撤回", async () => {
        const report = await store.repairReports.insert({ liftId, siteId, reporterId: userId, description: "異音", createdAt: at });

        await expect(
          store.transaction(async (tx) => {
            await tx.repairReports.insert({ liftId, siteId, reporterId: userId, description: "另一筆", createdAt: at });
            await tx.repairReports.resolve(report.id, { at: later, by: { type: "user", userId }, resolution: "" });
            throw new Error("boom");
          }),
        ).rejects.toThrow("boom");

        expect(await store.repairReports.list()).toEqual([report]);
      });
    });

    describe("未充電違規", () => {
      let siteId: number, liftId: number, userId: number, reporterId: number;
      const at = new Date("2026-12-20T01:00:00.000Z");
      const v = (patch: Partial<{ liftId: number; usageDate: string; userId: number }> = {}) => ({
        liftId,
        siteId,
        liftCode: "A-01",
        usageDate: "2026-12-19",
        userId,
        reporterId,
        reportedAt: at,
        ...patch,
      });

      beforeEach(async () => {
        siteId = (await store.sites.insert({ name: "北廠", status: "active" })).id;
        liftId = (await store.lifts.insert({ siteId, serialNumber: sn(), code: "A-01", name: "一號車", note: "", status: "available" })).id;
        userId = (await store.users.insert({ lineUserId: "U1", name: "王小明", status: "active", role: "user", note: "", createdAt: at })).id;
        reporterId = (await store.users.insert({ lineUserId: "U2", name: "陳工務", status: "active", role: "user", note: "", createdAt: at })).id;
      });

      it("新增的違規未撤銷，記下車、回報當時的廠區和車號、使用日、使用者、回報人和回報時間，可以用 id 找到", async () => {
        const violation = await store.unchargedViolations.insert(v());

        const expected = { id: violation.id, ...v(), revokedAt: null, revokedBy: null, revokeReason: null };
        expect(violation).toEqual(expected);
        expect(await store.unchargedViolations.findById(violation.id)).toEqual(expected);
        expect(await store.unchargedViolations.findById(violation.id + 1000)).toBeNull();
      });

      it("同一台車、同一個使用日已有未撤銷的違規時丟出唯一性錯誤，什麼都沒有寫入；別的日子或別台車不影響", async () => {
        const first = await store.unchargedViolations.insert(v());
        const other = (await store.lifts.insert({ siteId, serialNumber: sn(), code: "A-02", name: "二號車", note: "", status: "available" })).id;

        await expect(store.unchargedViolations.insert(v({ userId: reporterId }))).rejects.toEqual(new UniqueViolationError("liftUsageDate"));
        const nextDay = await store.unchargedViolations.insert(v({ usageDate: "2026-12-20" }));
        const otherLift = await store.unchargedViolations.insert(v({ liftId: other }));

        expect((await store.unchargedViolations.list()).map((x) => x.id)).toEqual([first.id, otherLift.id, nextDay.id]);
      });

      it("兩個交易同時新增同一台車、同一個使用日：只有一筆成立", async () => {
        const results = await Promise.allSettled([
          store.transaction((tx) => tx.unchargedViolations.insert(v())),
          store.transaction((tx) => tx.unchargedViolations.insert(v({ userId: reporterId }))),
        ]);

        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(results.find((r) => r.status === "rejected")).toEqual({ status: "rejected", reason: new UniqueViolationError("liftUsageDate") });
        expect(await store.unchargedViolations.list()).toHaveLength(1);
      });

      it("列表依使用日、再依 id 排序；可以依車、使用者、使用日範圍和是否撤銷篩選", async () => {
        const other = (await store.lifts.insert({ siteId, serialNumber: sn(), code: "A-02", name: "二號車", note: "", status: "available" })).id;
        const d18 = await store.unchargedViolations.insert(v({ usageDate: "2026-12-18" }));
        const d19b = await store.unchargedViolations.insert(v({ liftId: other, userId: reporterId }));
        const d19 = await store.unchargedViolations.insert(v());
        const nov = await store.unchargedViolations.insert(v({ usageDate: "2026-11-30" }));

        expect((await store.unchargedViolations.list()).map((x) => x.id)).toEqual([nov.id, d18.id, d19b.id, d19.id]);
        expect((await store.unchargedViolations.list({ liftId })).map((x) => x.id)).toEqual([nov.id, d18.id, d19.id]);
        expect((await store.unchargedViolations.list({ userId: reporterId })).map((x) => x.id)).toEqual([d19b.id]);
        expect((await store.unchargedViolations.list({ from: "2026-12-01", to: "2026-12-18" })).map((x) => x.id)).toEqual([d18.id]);
        expect((await store.unchargedViolations.list({ revoked: false, from: "2026-12-19" })).map((x) => x.id)).toEqual([d19b.id, d19.id]);
        expect(await store.unchargedViolations.list({ revoked: true })).toEqual([]);
      });

      it("撤銷：記下撤銷的時間、人和原因；已撤銷或找不到時回傳 null、不做修改；撤銷後同一台車、同一個使用日可以再新增", async () => {
        const first = await store.unchargedViolations.insert(v());
        const later = new Date("2026-12-20T10:00:00+08:00");
        const by = { type: "user", userId: reporterId } as const;

        const revoked = await store.unchargedViolations.revoke(first.id, { at, by: { type: "admin", adminId: 1 }, reason: "記錯了" });
        const expected = { ...first, revokedAt: at, revokedBy: { type: "admin", adminId: 1 }, revokeReason: "記錯了" };
        expect(revoked).toEqual(expected);
        expect(await store.unchargedViolations.findById(first.id)).toEqual(expected);
        expect(await store.unchargedViolations.revoke(first.id, { at: later, by, reason: "再撤一次" })).toBeNull();
        expect(await store.unchargedViolations.revoke(first.id + 1000, { at: later, by, reason: "x" })).toBeNull();
        expect(await store.unchargedViolations.findById(first.id)).toEqual(expected);

        const again = await store.unchargedViolations.insert(v({ userId: reporterId }));
        expect((await store.unchargedViolations.list({ revoked: false })).map((x) => x.id)).toEqual([again.id]);
        expect((await store.unchargedViolations.list({ revoked: true })).map((x) => x.id)).toEqual([first.id]);
        expect((await store.unchargedViolations.revoke(again.id, { at: later, by, reason: "又記錯了" }))?.revokedBy).toEqual(by);
      });

      it("兩個交易同時撤銷同一筆：只有一次成功", async () => {
        const first = await store.unchargedViolations.insert(v());
        const results = await Promise.all([
          store.transaction((tx) => tx.unchargedViolations.revoke(first.id, { at, by: { type: "admin", adminId: 1 }, reason: "甲" })),
          store.transaction((tx) => tx.unchargedViolations.revoke(first.id, { at, by: { type: "admin", adminId: 1 }, reason: "乙" })),
        ]);

        expect(results.filter((r) => r !== null)).toHaveLength(1);
      });

      it("交易丟出錯誤時，新增的違規撤回", async () => {
        await expect(
          store.transaction(async (tx) => {
            await tx.unchargedViolations.insert(v());
            throw new Error("boom");
          }),
        ).rejects.toThrow("boom");

        expect(await store.unchargedViolations.list()).toEqual([]);
      });
    });

    describe("罰款收訖", () => {
      let userId: number, otherId: number;
      const at = new Date("2026-12-20T01:00:00.000Z");
      const later = new Date("2026-12-20T02:00:00.000Z");
      const admin = { type: "admin", adminId: 1 } as const;
      const f = (patch: Partial<{ userId: number; month: string; note: string }> = {}) => ({
        userId,
        month: "2026-12",
        note: "現金收訖",
        markedAt: at,
        markedBy: admin,
        ...patch,
      });

      beforeEach(async () => {
        userId = (await store.users.insert({ lineUserId: "U1", name: "王小明", status: "active", role: "user", note: "", createdAt: at })).id;
        otherId = (await store.users.insert({ lineUserId: "U2", name: "李小華", status: "active", role: "user", note: "", createdAt: at })).id;
      });

      it("新增的標記是有效的，記下使用者、月份、備註、標記的人和時間，可以用 id 找到", async () => {
        const fine = await store.unchargedFines.insert(f());

        const expected = { id: fine.id, ...f(), cancelledAt: null, cancelledBy: null, cancelReason: null };
        expect(fine).toEqual(expected);
        expect(await store.unchargedFines.findById(fine.id)).toEqual(expected);
        expect(await store.unchargedFines.findById(fine.id + 1000)).toBeNull();
      });

      it("同一位使用者同一個月已有有效的標記時丟出唯一性錯誤，什麼都沒有寫入；別的月份或別人不影響", async () => {
        const first = await store.unchargedFines.insert(f());

        await expect(store.unchargedFines.insert(f({ note: "又按了一次" }))).rejects.toEqual(new UniqueViolationError("userMonth"));
        const nov = await store.unchargedFines.insert(f({ month: "2026-11" }));
        const other = await store.unchargedFines.insert(f({ userId: otherId }));

        expect((await store.unchargedFines.list()).map((x) => x.id)).toEqual([nov.id, first.id, other.id]);
      });

      it("兩個交易同時標記同一位使用者同一個月：只有一筆成立", async () => {
        const results = await Promise.allSettled([
          store.transaction((tx) => tx.unchargedFines.insert(f())),
          store.transaction((tx) => tx.unchargedFines.insert(f({ note: "乙" }))),
        ]);

        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(results.find((r) => r.status === "rejected")).toEqual({ status: "rejected", reason: new UniqueViolationError("userMonth") });
        expect(await store.unchargedFines.list()).toHaveLength(1);
      });

      it("列表依月份、再依 id 排序；可以依使用者、月份和是否取消篩選", async () => {
        const dec = await store.unchargedFines.insert(f());
        const otherDec = await store.unchargedFines.insert(f({ userId: otherId }));
        const nov = await store.unchargedFines.insert(f({ month: "2026-11" }));
        await store.unchargedFines.cancel(nov.id, { at: later, by: admin, reason: "按錯了" });

        expect((await store.unchargedFines.list({ userId })).map((x) => x.id)).toEqual([nov.id, dec.id]);
        expect((await store.unchargedFines.list({ month: "2026-12" })).map((x) => x.id)).toEqual([dec.id, otherDec.id]);
        expect((await store.unchargedFines.list({ cancelled: false })).map((x) => x.id)).toEqual([dec.id, otherDec.id]);
        expect((await store.unchargedFines.list({ cancelled: true })).map((x) => x.id)).toEqual([nov.id]);
        expect(await store.unchargedFines.list({ month: "2026-10" })).toEqual([]);
      });

      it("取消：記下取消的時間、人和原因；已取消或找不到時回傳 null、不做修改；取消後同一位使用者同一個月可以再標記", async () => {
        const first = await store.unchargedFines.insert(f());
        const by = { type: "user", userId: otherId } as const;

        const cancelled = await store.unchargedFines.cancel(first.id, { at: later, by, reason: "按錯人了" });
        const expected = { ...first, cancelledAt: later, cancelledBy: by, cancelReason: "按錯人了" };
        expect(cancelled).toEqual(expected);
        expect(await store.unchargedFines.findById(first.id)).toEqual(expected);
        expect(await store.unchargedFines.cancel(first.id, { at: later, by: admin, reason: "再取消一次" })).toBeNull();
        expect(await store.unchargedFines.cancel(first.id + 1000, { at: later, by: admin, reason: "x" })).toBeNull();
        expect(await store.unchargedFines.findById(first.id)).toEqual(expected);

        const again = await store.unchargedFines.insert(f({ note: "" }));
        expect((await store.unchargedFines.list({ cancelled: false })).map((x) => x.id)).toEqual([again.id]);
      });

      it("兩個交易同時取消同一筆：只有一次成功", async () => {
        const first = await store.unchargedFines.insert(f());
        const results = await Promise.all([
          store.transaction((tx) => tx.unchargedFines.cancel(first.id, { at, by: admin, reason: "甲" })),
          store.transaction((tx) => tx.unchargedFines.cancel(first.id, { at, by: admin, reason: "乙" })),
        ]);

        expect(results.filter((r) => r !== null)).toHaveLength(1);
      });

      it("交易丟出錯誤時，新增的標記撤回", async () => {
        await expect(
          store.transaction(async (tx) => {
            await tx.unchargedFines.insert(f());
            throw new Error("boom");
          }),
        ).rejects.toThrow("boom");

        expect(await store.unchargedFines.list()).toEqual([]);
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

      it("只能新增和查詢：沒有修改或刪除操作紀錄的方法", () => {
        expect(Object.keys(store.auditLog).sort()).toEqual(["append", "list"]);
      });

      describe("篩選", () => {
        const at = (iso: string) => new Date(iso);
        let ids: Record<string, number>;

        beforeEach(async () => {
          const add = async (key: string, entry: Parameters<Store["auditLog"]["append"]>[0]) => {
            ids[key] = (await store.auditLog.append(entry)).id;
          };
          ids = {};
          // 系統管理員在平台新增北廠（site 1）的自走車 7
          await add("liftCreated", {
            occurredAt: at("2026-12-10T01:00:00.000Z"),
            actor: { type: "admin", adminId: 1 },
            actorRole: "system_admin",
            channel: "platform",
            action: "lift.created",
            target: { type: "lift", id: 7 },
            summary: { siteId: 1, siteName: "北廠", code: "A-01", name: "一號車", note: "" },
          });
          // 使用者 3 在聊天室預約自走車 7（北廠）
          await add("reserved", {
            occurredAt: at("2026-12-11T01:00:00.000Z"),
            actor: { type: "user", userId: 3 },
            actorRole: "user",
            channel: "chat",
            action: "reservation.created",
            target: { type: "reservation", id: 20 },
            summary: { date: "2026-12-14", liftId: 7, liftCode: "A-01", siteId: 1, siteName: "北廠", userId: 3, userName: "王小明" },
          });
          // 管理者 4 在平台替使用者 3 取消預約
          await add("cancelled", {
            occurredAt: at("2026-12-12T01:00:00.000Z"),
            actor: { type: "user", userId: 4 },
            actorRole: "manager",
            channel: "platform",
            action: "reservation.cancelled",
            target: { type: "reservation", id: 20 },
            summary: { date: "2026-12-14", liftId: 7, liftCode: "A-01", siteId: 1, siteName: "北廠", userId: 3, userName: "王小明" },
          });
          // 管理者 4 停用使用者 3（使用者相關的動作不屬於任何廠區）
          await add("userDisabled", {
            occurredAt: at("2026-12-12T02:00:00.000Z"),
            actor: { type: "user", userId: 4 },
            actorRole: "manager",
            channel: "platform",
            action: "user.disabled",
            target: { type: "user", id: 3 },
            summary: { name: "王小明", before: "active", after: "disabled", cancelledReservationIds: [] },
          });
          // 最高管理者 5 把自走車 8 從北廠（1）換到南廠（2）
          await add("moved", {
            occurredAt: at("2026-12-13T01:00:00.000Z"),
            actor: { type: "user", userId: 5 },
            actorRole: "super_manager",
            channel: "platform",
            action: "lift.moved",
            target: { type: "lift", id: 8 },
            summary: { code: "B-01", before: { siteId: 1, siteName: "北廠" }, after: { siteId: 2, siteName: "南廠" } },
          });
          // 系統管理員改了南廠（2）的名稱
          await add("siteUpdated", {
            occurredAt: at("2026-12-14T01:00:00.000Z"),
            actor: { type: "admin", adminId: 1 },
            actorRole: "system_admin",
            channel: "platform",
            action: "site.updated",
            target: { type: "site", id: 2 },
            summary: { before: { name: "南廠" }, after: { name: "南區廠" } },
          });
          // 使用者 6 在聊天室報修南廠（2）的自走車 8
          await add("repair", {
            occurredAt: at("2026-12-15T01:00:00.000Z"),
            actor: { type: "user", userId: 6 },
            actorRole: "user",
            channel: "chat",
            action: "repair.reported",
            target: { type: "repair", id: 30 },
            summary: { liftId: 8, liftCode: "B-01", siteId: 2, siteName: "南廠", userId: 6, userName: "李大華", description: "異音" },
          });
        });

        const listed = async (filter: Parameters<Store["auditLog"]["list"]>[0]) =>
          (await store.auditLog.list(filter)).map((e) => Object.keys(ids).find((k) => ids[k] === e.id));

        it("沒有條件時列出全部，由新到舊", async () => {
          expect(await listed({})).toEqual(["repair", "siteUpdated", "moved", "userDisabled", "cancelled", "reserved", "liftCreated"]);
        });

        it("依發生時間範圍：起點含、終點不含", async () => {
          expect(await listed({ since: at("2026-12-12T01:00:00.000Z"), until: at("2026-12-13T01:00:00.000Z") })).toEqual([
            "userDisabled",
            "cancelled",
          ]);
          expect(await listed({ since: at("2026-12-14T01:00:00.000Z") })).toEqual(["repair", "siteUpdated"]);
          expect(await listed({ until: at("2026-12-11T01:00:00.000Z") })).toEqual(["liftCreated"]);
        });

        it("依使用者：他是操作者，或操作對象是他的帳號或他的預約", async () => {
          expect(await listed({ userId: 3 })).toEqual(["userDisabled", "cancelled", "reserved"]);
          expect(await listed({ userId: 4 })).toEqual(["userDisabled", "cancelled"]);
          expect(await listed({ userId: 6 })).toEqual(["repair"]);
          expect(await listed({ userId: 99 })).toEqual([]);
        });

        it("依自走車：對這台車的操作，以及這台車的預約和報修", async () => {
          expect(await listed({ liftId: 7 })).toEqual(["cancelled", "reserved", "liftCreated"]);
          expect(await listed({ liftId: 8 })).toEqual(["repair", "moved"]);
        });

        it("依自走車：改派同時屬於原本和新的自走車", async () => {
          await store.auditLog.append({
            occurredAt: at("2026-12-16T01:00:00.000Z"),
            actor: { type: "user", userId: 4 },
            actorRole: "manager",
            channel: "platform",
            action: "reservation.reassigned",
            target: { type: "reservation", id: 21 },
            summary: {
              date: "2026-12-20",
              liftId: 9,
              siteId: 2,
              userId: 3,
              before: { liftId: 7, liftCode: "A-01", siteId: 1, siteName: "北廠" },
              after: { liftId: 9, liftCode: "C-01", siteId: 2, siteName: "南廠" },
            },
          });
          const actionsOf = async (liftId: number) => (await store.auditLog.list({ liftId })).map((e) => e.action);

          expect(await actionsOf(7)).toEqual(["reservation.reassigned", "reservation.cancelled", "reservation.created", "lift.created"]);
          expect(await actionsOf(9)).toEqual(["reservation.reassigned"]);
          expect(await actionsOf(8)).toEqual(["repair.reported", "lift.moved"]);
        });

        it("依廠區：對這個廠區的操作，以及這個廠區的自走車、預約和報修；換廠區同時屬於原本和新的廠區", async () => {
          expect(await listed({ siteId: 1 })).toEqual(["moved", "cancelled", "reserved", "liftCreated"]);
          expect(await listed({ siteId: 2 })).toEqual(["repair", "siteUpdated", "moved"]);
          expect(await listed({ siteId: 3 })).toEqual([]);
        });

        it("依動作類型、當時的角色、操作管道", async () => {
          expect(await listed({ action: "reservation.cancelled" })).toEqual(["cancelled"]);
          expect(await listed({ actorRole: "system_admin" })).toEqual(["siteUpdated", "liftCreated"]);
          expect(await listed({ actorRole: "manager" })).toEqual(["userDisabled", "cancelled"]);
          expect(await listed({ channel: "chat" })).toEqual(["repair", "reserved"]);
          expect(await listed({ channel: "platform" })).toEqual(["siteUpdated", "moved", "userDisabled", "cancelled", "liftCreated"]);
        });

        it("多個條件要全部符合", async () => {
          expect(await listed({ siteId: 1, channel: "platform", since: at("2026-12-12T00:00:00.000Z") })).toEqual(["moved", "cancelled"]);
          expect(await listed({ userId: 3, action: "reservation.created" })).toEqual(["reserved"]);
          expect(await listed({ liftId: 7, actorRole: "super_manager" })).toEqual([]);
        });

        it("依預約：只列出操作對象是這些預約的紀錄；空的清單沒有紀錄", async () => {
          const append = (target: AuditEntry["target"]) =>
            store.auditLog.append({
              occurredAt: at("2026-12-16T01:00:00.000Z"),
              actor: { type: "admin", adminId: 1 },
              actorRole: "system_admin",
              channel: "platform",
              action: target.type === "reservation" ? "reservation.reassigned" : "lift.updated",
              target,
              summary: {},
            });
          const first = await append({ type: "reservation", id: 9001 });
          await append({ type: "reservation", id: 9002 });
          await append({ type: "lift", id: 9001 });
          const third = await append({ type: "reservation", id: 9003 });
          const idsOf = async (reservationIds: number[]) => (await store.auditLog.list({ reservationIds })).map((e) => e.id);

          expect(await idsOf([9001, 9003])).toEqual([third.id, first.id]);
          expect(await idsOf([9999])).toEqual([]);
          expect(await idsOf([])).toEqual([]);
        });

        it("limit 只取最新的幾筆", async () => {
          expect(await listed({ limit: 2 })).toEqual(["repair", "siteUpdated"]);
          expect(await listed({ siteId: 1, limit: 1 })).toEqual(["moved"]);
        });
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
