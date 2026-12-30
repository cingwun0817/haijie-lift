import { UniqueViolationError, type Admin, type Store } from "./store";
import { datesOf, summarizeReservation, type ReservationHeader } from "./reservation-days";
import { compareLiftCode, type AuditEntry, type AuditFilter, type Lift, type RegistrationDraft, type RepairReport, type ReservationDay, type ReservationNotification, type Site, type UnchargedFine, type UnchargedViolation, type User } from "./types";

type State = {
  sites: Site[];
  lifts: Lift[];
  users: User[];
  registrationDrafts: RegistrationDraft[];
  reservations: ReservationHeader[];
  reservationDays: ReservationDay[];
  reservationNotifications: ReservationNotification[];
  repairReports: RepairReport[];
  unchargedViolations: UnchargedViolation[];
  unchargedFines: UnchargedFine[];
  auditLog: AuditEntry[];
  admins: Admin[];
  nextId: { site: number; lift: number; user: number; reservation: number; notification: number; repair: number; uncharged: number; fine: number; audit: number; admin: number };
};

/** 依建立時間由新到舊、再依 id 由大到小排序 */
function byNewestFirst(a: ReservationHeader, b: ReservationHeader): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id;
}

/** 依開始日、再依 id 排序 */
function byStartThenId(a: ReservationHeader, b: ReservationHeader): number {
  return a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : a.id - b.id;
}

/** 依日期、再依自走車 id 排序 */
function byDateThenLift(a: ReservationDay, b: ReservationDay): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : a.liftId - b.liftId;
}

function newDay(header: ReservationHeader, date: string): ReservationDay {
  return {
    reservationId: header.id,
    date,
    liftId: header.liftId,
    siteId: header.siteId,
    userId: header.userId,
    status: "active",
    cancelReason: null,
    cancelledAt: null,
    cancelledBy: null,
  };
}

/** 以字碼比較（和 MariaDB 的 utf8mb4_bin 一致） */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 自走車和其他車的車號（同一廠區內，沒有車號的不衝突）重複時丟出唯一性錯誤；出廠序號可以重複 */
function checkLiftUnique(lifts: readonly Lift[], lift: Omit<Lift, "id">, exceptId: number | null): void {
  const others = lifts.filter((l) => l.id !== exceptId);
  if (lift.code !== null && others.some((l) => l.siteId === lift.siteId && l.code === lift.code)) {
    throw new UniqueViolationError("code");
  }
  // 和 MariaDB 的 uq_lifts_site_serial 一致：同一廠區未除役的車出廠序號不能重複，已除役的不算
  const active = (l: Pick<Lift, "status">) => l.status !== "retired";
  if (active(lift) && others.some((l) => active(l) && l.siteId === lift.siteId && l.serialNumber === lift.serialNumber)) {
    throw new UniqueViolationError("serialNumber");
  }
}

function cloneState(s: State): State {
  return structuredClone(s);
}

/** 記憶體版儲存，給單元測試使用。每次呼叫都是一份乾淨的資料。 */
export function createMemoryStore(): Store {
  let state: State = {
    sites: [],
    lifts: [],
    users: [],
    registrationDrafts: [],
    reservations: [],
    reservationDays: [],
    reservationNotifications: [],
    repairReports: [],
    unchargedViolations: [],
    unchargedFines: [],
    auditLog: [],
    admins: [],
    nextId: { site: 1, lift: 1, user: 1, reservation: 1, notification: 1, repair: 1, uncharged: 1, fine: 1, audit: 1, admin: 1 },
  };

  // 交易以快照實作；為了不讓一個交易的撤回蓋掉別人的寫入，
  // 交易彼此排隊執行，交易外的單筆操作也要等目前的交易結束。
  let lock: Promise<unknown> = Promise.resolve();
  function withLock<T>(run: () => Promise<T>): Promise<T> {
    const result = lock.then(run);
    lock = result.catch(() => {});
    return result;
  }

  /** 這筆預約的每一天（原本的物件，依日期排序） */
  function daysOf(id: number): ReservationDay[] {
    return state.reservationDays.filter((d) => d.reservationId === id).sort(byDateThenLift);
  }

  function reservationOf(header: ReservationHeader) {
    return structuredClone(summarizeReservation(header, daysOf(header.id)));
  }

  function activeDays(match: (d: ReservationDay) => boolean): ReservationDay[] {
    return state.reservationDays
      .filter((d) => d.status === "active" && match(d))
      .sort(byDateThenLift)
      .map((d) => structuredClone(d));
  }

  /** 這幾天這台車已有別筆預約的有效日子時丟出唯一性錯誤 */
  function checkLiftFree(liftId: number, days: readonly ReservationDay[], exceptId: number): void {
    const dates = new Set(days.filter((d) => d.status === "active").map((d) => d.date));
    const taken = state.reservationDays.some(
      (d) => d.reservationId !== exceptId && d.status === "active" && d.liftId === liftId && dates.has(d.date),
    );
    if (taken) throw new UniqueViolationError("liftDate");
  }

  // 交易內使用的儲存：直接操作資料，巢狀的 transaction 沿用同一個交易
  const inTx: Store = {
    transaction: (fn) => fn(inTx),

    sites: {
      async insert(input) {
        if (state.sites.some((s) => s.name === input.name)) throw new UniqueViolationError("siteName");
        const site: Site = { id: state.nextId.site++, ...input };
        state.sites.push(site);
        return { ...site };
      },
      async update(id, patch) {
        const site = state.sites.find((s) => s.id === id);
        if (!site) return null;
        if (patch.name !== undefined && state.sites.some((s) => s.id !== id && s.name === patch.name)) {
          throw new UniqueViolationError("siteName");
        }
        Object.assign(site, patch);
        return { ...site };
      },
      async findById(id) {
        const site = state.sites.find((s) => s.id === id);
        return site ? { ...site } : null;
      },
      // 交易本來就排隊執行，鎖住和一般讀取相同
      async lock(id) {
        const site = state.sites.find((s) => s.id === id);
        return site ? { ...site } : null;
      },
      async findByName(name) {
        const site = state.sites.find((s) => s.name === name);
        return site ? { ...site } : null;
      },
      async list() {
        return state.sites.map((s) => ({ ...s })).sort((a, b) => compare(a.name, b.name) || a.id - b.id);
      },
    },

    lifts: {
      async insert(input) {
        checkLiftUnique(state.lifts, input, null);
        const lift: Lift = { id: state.nextId.lift++, ...input };
        state.lifts.push(lift);
        return { ...lift };
      },
      async update(id, patch) {
        const lift = state.lifts.find((l) => l.id === id);
        if (!lift) return null;
        // 和 MariaDB 版一致：值是 undefined 的欄位維持原樣
        const changes = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
        checkLiftUnique(state.lifts, { ...lift, ...changes }, id);
        Object.assign(lift, changes);
        return { ...lift };
      },
      async findById(id) {
        const lift = state.lifts.find((l) => l.id === id);
        return lift ? { ...lift } : null;
      },
      // 交易本來就排隊執行，鎖住和一般讀取相同
      async lock(id) {
        const lift = state.lifts.find((l) => l.id === id);
        return lift ? { ...lift } : null;
      },
      async findByCode(siteId, code) {
        const lift = state.lifts.find((l) => l.siteId === siteId && l.code === code);
        return lift ? { ...lift } : null;
      },
      async listBySerialNumber(serialNumber) {
        return state.lifts
          .filter((l) => l.serialNumber === serialNumber)
          .map((l) => ({ ...l }))
          .sort((a, b) => a.id - b.id);
      },
      async list() {
        return state.lifts.map((l) => ({ ...l })).sort((a, b) => compareLiftCode(a.code, b.code) || a.id - b.id);
      },
    },

    users: {
      async insert(input) {
        if (state.users.some((u) => u.lineUserId === input.lineUserId)) {
          throw new UniqueViolationError("lineUserId");
        }
        const user: User = structuredClone({ id: state.nextId.user++, ...input, phone: input.phone ?? null, trade: input.trade ?? null });
        state.users.push(user);
        return structuredClone(user);
      },
      async update(id, patch) {
        const user = state.users.find((u) => u.id === id);
        if (!user) return null;
        // 和 MariaDB 版一致：值是 undefined 的欄位維持原樣
        Object.assign(user, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
        return structuredClone(user);
      },
      async findById(id) {
        const user = state.users.find((u) => u.id === id);
        return user ? structuredClone(user) : null;
      },
      async lock(id) {
        return inTx.users.findById(id);
      },
      async findByLineUserId(lineUserId) {
        const user = state.users.find((u) => u.lineUserId === lineUserId);
        return user ? structuredClone(user) : null;
      },
      async list() {
        return state.users.map((u) => structuredClone(u)).sort((a, b) => a.id - b.id);
      },
    },

    registrationDrafts: {
      async save(draft) {
        state.registrationDrafts = state.registrationDrafts.filter((d) => d.lineUserId !== draft.lineUserId);
        state.registrationDrafts.push(structuredClone(draft));
        return structuredClone(draft);
      },
      async findByLineUserId(lineUserId) {
        const draft = state.registrationDrafts.find((d) => d.lineUserId === lineUserId);
        return draft ? structuredClone(draft) : null;
      },
      async delete(lineUserId) {
        state.registrationDrafts = state.registrationDrafts.filter((d) => d.lineUserId !== lineUserId);
      },
    },

    reservations: {
      async insert(input) {
        const range = { from: input.startDate, to: input.endDate };
        const dates = datesOf(range);
        const taken = state.reservationDays.filter((d) => d.status === "active" && dates.includes(d.date));
        if (taken.some((d) => d.liftId === input.liftId)) throw new UniqueViolationError("liftDate");
        const header: ReservationHeader = structuredClone({
          id: state.nextId.reservation++,
          startDate: input.startDate,
          endDate: input.endDate,
          liftId: input.liftId,
          siteId: input.siteId,
          liftCode: input.liftCode,
          liftSerialNumber: input.liftSerialNumber,
          userId: input.userId,
          createdAt: input.createdAt,
          createdBy: input.createdBy,
          note: input.note ?? "",
          splitFromId: null,
        });
        state.reservations.push(header);
        for (const date of dates) state.reservationDays.push(newDay(header, date));
        return reservationOf(header);
      },
      async findById(id) {
        const header = state.reservations.find((x) => x.id === id);
        return header ? reservationOf(header) : null;
      },
      async lock(id) {
        return inTx.reservations.findById(id);
      },
      async days(id) {
        return daysOf(id).map((d) => structuredClone(d));
      },
      async cancelDays(id, range, { at, by, reason }) {
        const targets = daysOf(id).filter((d) => d.status === "active" && d.date >= range.from && d.date <= range.to);
        for (const d of targets) {
          Object.assign(d, structuredClone({ status: "cancelled", cancelReason: reason, cancelledAt: at, cancelledBy: by }));
        }
        return targets.map((d) => structuredClone(d));
      },
      async split(id, range, to, meta) {
        const header = state.reservations.find((x) => x.id === id);
        if (!header) return null;
        const moving = daysOf(id).filter((d) => d.date >= range.from && d.date <= range.to);
        if (moving.length === 0) return null;
        if (to.liftId !== header.liftId) checkLiftFree(to.liftId, moving, id);
        const created: ReservationHeader = structuredClone({
          id: state.nextId.reservation++,
          startDate: moving[0].date,
          endDate: moving[moving.length - 1].date,
          liftId: to.liftId,
          siteId: to.siteId,
          liftCode: to.liftCode,
          liftSerialNumber: to.liftSerialNumber,
          userId: header.userId,
          createdAt: meta.createdAt,
          createdBy: meta.createdBy,
          note: header.note,
          splitFromId: id,
        });
        state.reservations.push(created);
        for (const d of moving) Object.assign(d, { reservationId: created.id, liftId: to.liftId, siteId: to.siteId });
        const rest = daysOf(id);
        if (rest.length > 0) Object.assign(header, { startDate: rest[0].date, endDate: rest[rest.length - 1].date });
        return reservationOf(created);
      },
      async reassign(id, to) {
        const header = state.reservations.find((x) => x.id === id);
        if (!header) return null;
        const days = daysOf(id);
        if (!days.some((d) => d.status === "active")) return null;
        checkLiftFree(to.liftId, days, id);
        Object.assign(header, { liftId: to.liftId, siteId: to.siteId, liftCode: to.liftCode, liftSerialNumber: to.liftSerialNumber });
        for (const d of days) Object.assign(d, { liftId: to.liftId, siteId: to.siteId });
        return reservationOf(header);
      },
      async list(filter = {}) {
        const rows = state.reservations
          .filter(
            (r) =>
              (filter.from === undefined || r.endDate >= filter.from) &&
              (filter.to === undefined || r.startDate <= filter.to) &&
              (filter.liftId === undefined || r.liftId === filter.liftId) &&
              (filter.userId === undefined || r.userId === filter.userId) &&
              (filter.siteId === undefined || r.siteId === filter.siteId),
          )
          .sort(byNewestFirst)
          .map(reservationOf);
        return filter.limit === undefined ? rows : rows.slice(0, filter.limit);
      },
      async splitSources(ids) {
        const found = new Map<number, number | null>();
        const pending = [...ids];
        for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
          const header = state.reservations.find((r) => r.id === id);
          if (!header || found.has(id)) continue;
          found.set(id, header.splitFromId);
          if (header.splitFromId !== null) pending.push(header.splitFromId);
        }
        return [...found].map(([id, splitFromId]) => ({ id, splitFromId })).sort((a, b) => a.id - b.id);
      },
      async listActiveDays({ from, to }) {
        return activeDays((d) => d.date >= from && d.date <= to);
      },
      async listActiveForUser(userId, from) {
        const ids = new Set(activeDays((d) => d.userId === userId && d.date >= from).map((d) => d.reservationId));
        return state.reservations.filter((r) => ids.has(r.id)).sort(byStartThenId).map(reservationOf);
      },
      async lockActiveDaysForLift(liftId, from) {
        return activeDays((d) => d.liftId === liftId && d.date >= from);
      },
      async lockActiveDaysForUser(userId, from) {
        return activeDays((d) => d.userId === userId && d.date >= from);
      },
    },

    reservationNotifications: {
      async insert(notifications) {
        // 和 MariaDB 的外鍵一致：有任何一筆預約不存在時，全部不寫入
        const missing = notifications.find((n) => !state.reservations.some((r) => r.id === n.reservationId));
        if (missing) throw new Error(`預約 ${missing.reservationId} 不存在`);
        for (const n of notifications) state.reservationNotifications.push(structuredClone({ id: state.nextId.notification++, ...n }));
      },
      async latest(reservationIds) {
        const wanted = new Set(reservationIds);
        // 依 id 由小到大新增，所以後面的蓋掉前面的
        const last = new Map(state.reservationNotifications.filter((n) => wanted.has(n.reservationId)).map((n) => [n.reservationId, n]));
        return [...last.values()].sort((a, b) => a.reservationId - b.reservationId).map((n) => structuredClone(n));
      },
    },

    repairReports: {
      async insert(input) {
        const report: RepairReport = structuredClone({
          id: state.nextId.repair++,
          ...input,
          status: "open",
          resolution: "",
          resolvedAt: null,
          resolvedBy: null,
        });
        state.repairReports.push(report);
        return structuredClone(report);
      },
      async findById(id) {
        const report = state.repairReports.find((r) => r.id === id);
        return report ? structuredClone(report) : null;
      },
      async resolve(id, { at, by, resolution }) {
        const report = state.repairReports.find((r) => r.id === id && r.status === "open");
        if (!report) return null;
        Object.assign(report, structuredClone({ status: "resolved", resolution, resolvedAt: at, resolvedBy: by }));
        return structuredClone(report);
      },
      async list(filter = {}) {
        return state.repairReports
          .filter((r) => (filter.status === undefined || r.status === filter.status) && (filter.siteId === undefined || r.siteId === filter.siteId))
          .map((r) => structuredClone(r))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id);
      },
    },

    unchargedViolations: {
      async insert(input) {
        const taken = state.unchargedViolations.some(
          (v) => v.liftId === input.liftId && v.usageDate === input.usageDate && v.revokedAt === null,
        );
        if (taken) throw new UniqueViolationError("liftUsageDate");
        const violation: UnchargedViolation = structuredClone({
          id: state.nextId.uncharged++,
          ...input,
          revokedAt: null,
          revokedBy: null,
          revokeReason: null,
        });
        state.unchargedViolations.push(violation);
        return structuredClone(violation);
      },
      async findById(id) {
        const violation = state.unchargedViolations.find((v) => v.id === id);
        return violation ? structuredClone(violation) : null;
      },
      async revoke(id, { at, by, reason }) {
        const violation = state.unchargedViolations.find((v) => v.id === id && v.revokedAt === null);
        if (!violation) return null;
        Object.assign(violation, structuredClone({ revokedAt: at, revokedBy: by, revokeReason: reason }));
        return structuredClone(violation);
      },
      async list(filter = {}) {
        return state.unchargedViolations
          .filter(
            (v) =>
              (filter.liftId === undefined || v.liftId === filter.liftId) &&
              (filter.userId === undefined || v.userId === filter.userId) &&
              (filter.from === undefined || v.usageDate >= filter.from) &&
              (filter.to === undefined || v.usageDate <= filter.to) &&
              (filter.revoked === undefined || (v.revokedAt !== null) === filter.revoked),
          )
          .map((v) => structuredClone(v))
          .sort((a, b) => (a.usageDate < b.usageDate ? -1 : a.usageDate > b.usageDate ? 1 : a.id - b.id));
      },
    },

    unchargedFines: {
      async insert(input) {
        const taken = state.unchargedFines.some((f) => f.userId === input.userId && f.month === input.month && f.cancelledAt === null);
        if (taken) throw new UniqueViolationError("userMonth");
        const fine: UnchargedFine = structuredClone({
          id: state.nextId.fine++,
          ...input,
          cancelledAt: null,
          cancelledBy: null,
          cancelReason: null,
        });
        state.unchargedFines.push(fine);
        return structuredClone(fine);
      },
      async findById(id) {
        const fine = state.unchargedFines.find((f) => f.id === id);
        return fine ? structuredClone(fine) : null;
      },
      async cancel(id, { at, by, reason }) {
        const fine = state.unchargedFines.find((f) => f.id === id && f.cancelledAt === null);
        if (!fine) return null;
        Object.assign(fine, structuredClone({ cancelledAt: at, cancelledBy: by, cancelReason: reason }));
        return structuredClone(fine);
      },
      async list(filter = {}) {
        return state.unchargedFines
          .filter(
            (f) =>
              (filter.userId === undefined || f.userId === filter.userId) &&
              (filter.month === undefined || f.month === filter.month) &&
              (filter.cancelled === undefined || (f.cancelledAt !== null) === filter.cancelled),
          )
          .map((f) => structuredClone(f))
          .sort((a, b) => compare(a.month, b.month) || a.id - b.id);
      },
    },

    auditLog: {
      async append(input) {
        const entry: AuditEntry = structuredClone({ id: state.nextId.audit++, ...input });
        state.auditLog.push(entry);
        return structuredClone(entry);
      },
      async list(filter = {}) {
        const entries = state.auditLog
          .filter((e) => auditEntryMatches(e, filter))
          .map((e) => structuredClone(e))
          .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || b.id - a.id);
        return filter.limit === undefined ? entries : entries.slice(0, filter.limit);
      },
    },

    admins: {
      async insert(input) {
        if (state.admins.some((a) => a.username === input.username)) {
          throw new UniqueViolationError("username");
        }
        const admin: Admin = { id: state.nextId.admin++, ...input };
        state.admins.push(admin);
        return { ...admin };
      },
      async findByUsername(username) {
        const admin = state.admins.find((a) => a.username === username);
        return admin ? { ...admin } : null;
      },
      async count() {
        return state.admins.length;
      },
    },
  };

  function locked<R extends Record<string, (...args: never[]) => Promise<unknown>>>(repo: R): R {
    return Object.fromEntries(
      Object.entries(repo).map(([name, fn]) => [name, (...args: never[]) => withLock(() => fn(...args))]),
    ) as R;
  }

  return {
    transaction: (fn) =>
      withLock(async () => {
        const snapshot = cloneState(state);
        try {
          return await fn(inTx);
        } catch (err) {
          state = snapshot;
          throw err;
        }
      }),
    sites: locked(inTx.sites),
    lifts: locked(inTx.lifts),
    users: locked(inTx.users),
    registrationDrafts: locked(inTx.registrationDrafts),
    reservations: locked(inTx.reservations),
    reservationNotifications: locked(inTx.reservationNotifications),
    repairReports: locked(inTx.repairReports),
    unchargedViolations: locked(inTx.unchargedViolations),
    unchargedFines: locked(inTx.unchargedFines),
    auditLog: locked(inTx.auditLog),
    admins: locked(inTx.admins),
  };
}

/** 從操作紀錄的內容摘要讀出一個 id 欄位，例如 summary.siteId 或 summary.before.siteId */
function summaryId(summary: Record<string, unknown>, path: string[]): unknown {
  let value: unknown = summary;
  for (const key of path) {
    if (typeof value !== "object" || value === null) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** 記憶體版的操作紀錄篩選；條件的意思見 AuditFilter，MariaDB 版用 SQL 做同樣的事 */
function auditEntryMatches(e: AuditEntry, f: AuditFilter): boolean {
  if (f.since !== undefined && e.occurredAt < f.since) return false;
  if (f.until !== undefined && e.occurredAt >= f.until) return false;
  if (f.action !== undefined && e.action !== f.action) return false;
  if (f.actorRole !== undefined && e.actorRole !== f.actorRole) return false;
  if (f.channel !== undefined && e.channel !== f.channel) return false;
  if (f.reservationIds !== undefined && !(e.target.type === "reservation" && f.reservationIds.includes(e.target.id))) return false;
  if (f.userId !== undefined) {
    const isActor = e.actor.type === "user" && e.actor.userId === f.userId;
    const isTarget = e.target.type === "user" && e.target.id === f.userId;
    if (!isActor && !isTarget && summaryId(e.summary, ["userId"]) !== f.userId) return false;
  }
  if (f.liftId !== undefined) {
    const isTarget = e.target.type === "lift" && e.target.id === f.liftId;
    const inSummary = [["liftId"], ["before", "liftId"], ["after", "liftId"]].some(
      (path) => summaryId(e.summary, path) === f.liftId,
    );
    if (!isTarget && !inSummary) return false;
  }
  if (f.siteId !== undefined) {
    const isTarget = e.target.type === "site" && e.target.id === f.siteId;
    const inSummary = [["siteId"], ["before", "siteId"], ["after", "siteId"]].some(
      (path) => summaryId(e.summary, path) === f.siteId,
    );
    if (!isTarget && !inSummary) return false;
  }
  return true;
}
