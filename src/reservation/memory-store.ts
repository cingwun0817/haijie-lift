import { UniqueViolationError, type Admin, type Store } from "./store";
import type { AuditEntry, AuditFilter, Lift, RegistrationDraft, RepairReport, Reservation, Site, User } from "./types";

type State = {
  sites: Site[];
  lifts: Lift[];
  users: User[];
  registrationDrafts: RegistrationDraft[];
  reservations: Reservation[];
  repairReports: RepairReport[];
  auditLog: AuditEntry[];
  admins: Admin[];
  nextId: { site: number; lift: number; user: number; reservation: number; repair: number; audit: number; admin: number };
};

/** 依日期、再依 id 排序 */
function byDateThenId(a: Reservation, b: Reservation): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id;
}

/** 以字碼比較（和 MariaDB 的 utf8mb4_bin 一致） */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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
    repairReports: [],
    auditLog: [],
    admins: [],
    nextId: { site: 1, lift: 1, user: 1, reservation: 1, repair: 1, audit: 1, admin: 1 },
  };

  // 交易以快照實作；為了不讓一個交易的撤回蓋掉別人的寫入，
  // 交易彼此排隊執行，交易外的單筆操作也要等目前的交易結束。
  let lock: Promise<unknown> = Promise.resolve();
  function withLock<T>(run: () => Promise<T>): Promise<T> {
    const result = lock.then(run);
    lock = result.catch(() => {});
    return result;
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
        if (state.lifts.some((l) => l.siteId === input.siteId && l.code === input.code)) {
          throw new UniqueViolationError("code");
        }
        const lift: Lift = { id: state.nextId.lift++, ...input };
        state.lifts.push(lift);
        return { ...lift };
      },
      async update(id, patch) {
        const lift = state.lifts.find((l) => l.id === id);
        if (!lift) return null;
        const next = { ...lift, ...patch };
        if (state.lifts.some((l) => l.id !== id && l.siteId === next.siteId && l.code === next.code)) {
          throw new UniqueViolationError("code");
        }
        Object.assign(lift, patch);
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
      async list() {
        return state.lifts.map((l) => ({ ...l })).sort((a, b) => compare(a.code, b.code) || a.id - b.id);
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
        const sameDay = state.reservations.filter((r) => r.status === "active" && r.date === input.date);
        if (sameDay.some((r) => r.liftId === input.liftId)) throw new UniqueViolationError("liftDate");
        if (sameDay.some((r) => r.userId === input.userId)) throw new UniqueViolationError("userDate");
        const reservation: Reservation = structuredClone({
          id: state.nextId.reservation++,
          ...input,
          note: input.note ?? "",
          status: "active",
          cancelledAt: null,
          cancelledBy: null,
        });
        state.reservations.push(reservation);
        return structuredClone(reservation);
      },
      async findById(id) {
        const r = state.reservations.find((x) => x.id === id);
        return r ? structuredClone(r) : null;
      },
      async lock(id) {
        return inTx.reservations.findById(id);
      },
      async cancel(id, { at, by }) {
        const r = state.reservations.find((x) => x.id === id && x.status === "active");
        if (!r) return null;
        Object.assign(r, structuredClone({ status: "cancelled", cancelledAt: at, cancelledBy: by }));
        return structuredClone(r);
      },
      async reassign(id, to) {
        const r = state.reservations.find((x) => x.id === id && x.status === "active");
        if (!r) return null;
        const taken = state.reservations.some(
          (x) => x.id !== id && x.status === "active" && x.date === r.date && x.liftId === to.liftId,
        );
        if (taken) throw new UniqueViolationError("liftDate");
        Object.assign(r, { liftId: to.liftId, siteId: to.siteId });
        return structuredClone(r);
      },
      async list(filter = {}) {
        const rows = state.reservations
          .filter(
            (r) =>
              (filter.from === undefined || r.date >= filter.from) &&
              (filter.to === undefined || r.date <= filter.to) &&
              (filter.liftId === undefined || r.liftId === filter.liftId) &&
              (filter.userId === undefined || r.userId === filter.userId) &&
              (filter.siteId === undefined || r.siteId === filter.siteId),
          )
          .map((r) => structuredClone(r))
          .sort(byDateThenId);
        return filter.limit === undefined ? rows : rows.slice(0, filter.limit);
      },
      async listActiveForUser(userId, from) {
        return state.reservations
          .filter((r) => r.status === "active" && r.userId === userId && r.date >= from)
          .map((r) => structuredClone(r))
          .sort(byDateThenId);
      },
      async lockActiveForUser(userId, from) {
        return inTx.reservations.listActiveForUser(userId, from);
      },
      async lockActiveForLift(liftId, from) {
        return state.reservations
          .filter((r) => r.status === "active" && r.liftId === liftId && r.date >= from)
          .map((r) => structuredClone(r))
          .sort(byDateThenId);
      },
      async listActive({ from, to }) {
        return state.reservations
          .filter((r) => r.status === "active" && r.date >= from && r.date <= to)
          .map((r) => structuredClone(r))
          .sort(byDateThenId);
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
    repairReports: locked(inTx.repairReports),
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
