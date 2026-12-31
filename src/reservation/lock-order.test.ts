import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, CommandResult, Lift, Reservation, Site, User } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

// 台灣時間 2026-12-13（日）早上 9 點
const now = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

/** 上鎖順序：廠區 → 自走車 → 使用者 → 預約 */
type Lock = [kind: "site" | "lift" | "user" | "reservation", id: number];
const RANK = { site: 0, lift: 1, user: 2, reservation: 3 };

let store: Store;
/** 別人的操作：直接用儲存，不記錄 */
let others: ReservationRules;
/** 要驗證的操作：記下每個交易的上鎖順序 */
let rules: ReservationRules;
/** 每個交易（包括撤回的）依序鎖住的列 */
let transactions: Lock[][];
/** 下一個交易開始前（上鎖計畫已經讀好）先發生的事；做完就清掉 */
let beforeNextTransaction: (() => Promise<unknown>) | null;

beforeEach(async () => {
  store = createMemoryStore();
  others = createReservationRules(store);
  transactions = [];
  beforeNextTransaction = null;
  rules = createReservationRules({
    ...store,
    async transaction(fn) {
      const meanwhile = beforeNextTransaction;
      beforeNextTransaction = null;
      await meanwhile?.();
      const locks: Lock[] = [];
      transactions.push(locks);
      return store.transaction((tx) =>
        fn({
          ...tx,
          sites: { ...tx.sites, lock: (id) => (locks.push(["site", id]), tx.sites.lock(id)) },
          lifts: { ...tx.lifts, lock: (id) => (locks.push(["lift", id]), tx.lifts.lock(id)) },
          users: { ...tx.users, lock: (id) => (locks.push(["user", id]), tx.users.lock(id)) },
          // 預約日的範圍鎖也算預約，編號記成 0
          reservations: {
            ...tx.reservations,
            lock: (id) => (locks.push(["reservation", id]), tx.reservations.lock(id)),
            lockActiveDaysForLift: (id, from) => (locks.push(["reservation", 0]), tx.reservations.lockActiveDaysForLift(id, from)),
            lockActiveDaysForUser: (id, from) => (locks.push(["reservation", 0]), tx.reservations.lockActiveDaysForUser(id, from)),
          },
        }),
      );
    },
  });
});

function must<T>(result: CommandResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const site = async (name: string): Promise<Site> => must(await others.commands.createSite(admin, { name }));
const lift = async (s: Site, code: string): Promise<Lift> =>
  must(await others.commands.createLift(admin, { siteId: s.id, serialNumber: testSerialNumber(), code, name: "車", note: "" }));
async function user(name: string, trade: "partition" | "public_works" = "partition"): Promise<User> {
  const registered = must(await others.commands.registerUser({ now }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade }));
  return must(await others.commands.activateUser(admin, registered.id));
}
const book = async (u: User, l: Lift, startDate: string, endDate = startDate): Promise<Reservation> =>
  must(await others.commands.adminReserve(admin, { userId: u.id, liftId: l.id, startDate, endDate }));

/** 每個交易都照順序上鎖，沒有回頭補鎖 */
function expectLockedInOrder() {
  for (const locks of transactions) {
    const sorted = [...locks].sort(([a, i], [b, j]) => RANK[a] - RANK[b] || i - j);
    expect(locks).toEqual(sorted);
  }
}

describe("讀好上鎖計畫之後別人剛好改了資料：重讀計畫重來，不回頭補鎖，結果以最新的資料為準", () => {
  it("設成維修中之前，別人的預約剛好改派到這台車：改派過來的預約也被連帶取消，只寫一筆操作紀錄", async () => {
    const north = await site("北廠");
    const [a, b] = [await lift(north, "A"), await lift(north, "B")];
    const r = await book(await user("王小明"), a, "2026-12-20");
    beforeNextTransaction = () => others.commands.reassignReservation(admin, r.id, b.id);

    const { cancelled } = must(await rules.commands.setLiftStatus(admin, b.id, "maintenance"));

    expect(cancelled.map((c) => c.reservation.id)).toEqual([r.id]);
    expect(await others.queries.listAuditLog({ action: "reservation.cancelled" })).toHaveLength(1);
    expect(await others.queries.listAuditLog({ action: "lift.maintenance_started" })).toHaveLength(1);
    expectLockedInOrder();
  });

  it("換廠區之前，這台車剛好多了一筆預約：新的預約也被連帶取消", async () => {
    const [north, south] = [await site("北廠"), await site("南廠")];
    const a = await lift(north, "A");
    const ming = await user("王小明");
    beforeNextTransaction = () => book(ming, a, "2026-12-20");

    const outcome = must(await rules.commands.moveLift(admin, a.id, { siteId: south.id, code: "A", confirmed: true }));

    expect(outcome.status === "moved" && outcome.cancelled.map((c) => c.reservation.userId)).toEqual([ming.id]);
    expectLockedInOrder();
  });

  it("停用使用者之前，他剛好多了一筆別台車的預約：新的預約也被連帶取消", async () => {
    const a = await lift(await site("北廠"), "A");
    const ming = await user("王小明");
    beforeNextTransaction = () => book(ming, a, "2026-12-20");

    const { cancelled } = must(await rules.commands.disableUser(admin, ming.id));

    expect(cancelled.map((c) => c.reservation.liftId)).toEqual([a.id]);
    expectLockedInOrder();
  });

  it("管理者取消之前，預約剛好改派到別的廠區的車：取消的是改派後的預約", async () => {
    const [north, south] = [await site("北廠"), await site("南廠")];
    const [a, b] = [await lift(north, "A"), await lift(south, "B")];
    const r = await book(await user("王小明"), a, "2026-12-20");
    beforeNextTransaction = () => others.commands.reassignReservation(admin, r.id, b.id);

    const { reservation } = must(await rules.commands.adminCancelReservation(admin, r.id));

    expect(reservation).toMatchObject({ status: "cancelled", liftId: b.id, siteId: south.id });
    expectLockedInOrder();
  });

  it("使用者帶著原本的車取消之前，預約剛好被改派：回報已被改派，預約仍有效", async () => {
    const north = await site("北廠");
    const [a, b] = [await lift(north, "A"), await lift(north, "B")];
    const ming = await user("王小明");
    const r = await book(ming, a, "2026-12-20");
    beforeNextTransaction = () => others.commands.reassignReservation(admin, r.id, b.id);

    const result = await rules.commands.cancelReservation({ actor: { type: "user", userId: ming.id }, now }, r.id, a.id);

    expect(result).toMatchObject({ ok: false, error: { code: "reservation_reassigned" } });
    expect(await store.reservations.findById(r.id)).toMatchObject({ status: "active", liftId: b.id });
    expectLockedInOrder();
  });

  it("提早結束之前，預約剛好改派到別台車：在新的車上提早結束", async () => {
    const north = await site("北廠");
    const [a, b] = [await lift(north, "A"), await lift(north, "B")];
    const ming = await user("王小明");
    const r = await book(ming, a, "2026-12-13", "2026-12-15");
    beforeNextTransaction = () => others.commands.reassignReservation(admin, r.id, b.id);

    const ended = must(await rules.commands.endReservationEarly({ actor: { type: "user", userId: ming.id }, now }, r.id));

    expect(ended).toMatchObject({ liftId: b.id, activeRange: { from: "2026-12-13", to: "2026-12-13" } });
    expectLockedInOrder();
  });

  it("改派之前，同一筆預約剛好先被改派到別台車：操作紀錄和推播的原本的車是先改派後的車", async () => {
    const north = await site("北廠");
    const [a, b, c] = [await lift(north, "A"), await lift(north, "B"), await lift(north, "C")];
    const r = await book(await user("王小明"), b, "2026-12-20");
    beforeNextTransaction = () => others.commands.reassignReservation(admin, r.id, a.id);

    const { reassigned } = must(await rules.commands.reassignReservation(admin, r.id, c.id));

    expect(reassigned.liftId).toBe(c.id);
    const [last] = await others.queries.listAuditLog({ action: "reservation.reassigned" });
    expect(last.summary).toMatchObject({ before: { liftId: a.id }, after: { liftId: c.id } });
    expectLockedInOrder();
  });

  it("預約之前，車子剛好換了廠區：預約記下新的廠區", async () => {
    const [north, south] = [await site("北廠"), await site("南廠")];
    const a = await lift(north, "A");
    const ming = await user("王小明");
    beforeNextTransaction = () => others.commands.moveLift(admin, a.id, { siteId: south.id, code: "A" });

    const r = must(await rules.commands.adminReserve(admin, { userId: ming.id, liftId: a.id, startDate: "2026-12-20", endDate: "2026-12-20" }));

    expect(r.siteId).toBe(south.id);
    expectLockedInOrder();
  });

  it("修正出廠序號之前，車子剛好換了廠區：以新的廠區檢查並修正", async () => {
    const [north, south] = [await site("北廠"), await site("南廠")];
    const a = await lift(north, "A");
    beforeNextTransaction = () => others.commands.moveLift(admin, a.id, { siteId: south.id, code: "A" });

    const corrected = must(await rules.commands.correctLiftSerialNumber(admin, a.id, "SN-NEW"));

    expect(corrected).toMatchObject({ siteId: south.id, serialNumber: "SN-NEW" });
    expectLockedInOrder();
  });

  it("回報未充電之前，車子剛好換了廠區：違規記下新的廠區", async () => {
    const [north, south] = [await site("北廠"), await site("南廠")];
    const a = await lift(north, "A");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await book(ming, a, "2026-12-12");
    beforeNextTransaction = () => others.commands.moveLift(admin, a.id, { siteId: south.id, code: "A" });

    const { violation } = must(
      await rules.commands.reportUncharged({ actor: { type: "user", userId: worker.id }, now }, { liftId: a.id, usageDate: "2026-12-12", userId: ming.id }),
    );

    expect(violation.siteId).toBe(south.id);
    expectLockedInOrder();
  });
});
